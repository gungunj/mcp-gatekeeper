import { buildApp } from "./app.js";
import { LocalFileArtifactStore } from "./artifacts/store.js";
import { JwtAuthService } from "./auth/jwt.js";
import { RedisTokenRevocationStore, type TokenRevocationStore } from "./auth/revocation.js";
import { DEFAULT_UPSTREAMS_PATH, loadUpstreamsFile } from "./cli/init.js";
import { loadConfig, type AppConfig } from "./config.js";
import { createMysqlPool, pingMysql, type DependencyCheckResult } from "./db/mysql.js";
import { createRedisClient, pingRedis } from "./db/redis.js";
import { MysqlJobRepository, type JobRepository } from "./jobs/repository.js";
import {
  InMemoryJobWakeupBus,
  InMemoryTokenBucketLimiter,
  InMemoryTokenRevocationStore,
} from "./lite/memory-adapters.js";
import { SqliteJobRepository } from "./lite/sqlite-repository.js";
import { toRegistryUpstreamConfig } from "./mcp/upstream-config.js";
import {
  UpstreamMcpRegistry,
  createBuiltinReadonlyServerConfig,
} from "./mcp/upstream.js";
import { GenAiTracer } from "./observability/otel.js";
import { PrometheusMetricsCollector } from "./observability/prometheus.js";
import { OutboxWebhookDispatcher } from "./outbox/dispatcher.js";
import { ToolPolicyEngine } from "./policy/tool-policy.js";
import { RedisTokenBucketLimiter, type RateLimiter } from "./ratelimit/token-bucket.js";
import { DEFAULT_FLIGHT_DB_PATH, FlightRecorderStore } from "./recorder/store.js";
import { CircuitBreakerRegistry } from "./resilience/circuit-breaker.js";
import { ApprovalExpirySweeper } from "./worker/approval-expiry.js";
import { createMcpJobHandler } from "./worker/mcp-handler.js";
import {
  RedisJobWakeupNotifier,
  RedisJobWakeupSubscriber,
  type JobWakeupNotifier,
  type JobWakeupSubscriber,
} from "./worker/wakeup.js";
import { JobWorker } from "./worker/worker.js";

export async function startGateway(overrideConfig?: AppConfig): Promise<void> {
  const config = overrideConfig ?? loadConfig();
  const extraUpstreams = await loadUpstreamsFile(
    process.env.UPSTREAMS_CONFIG_PATH || DEFAULT_UPSTREAMS_PATH,
  );
  const upstreamRegistry = new UpstreamMcpRegistry([
    createBuiltinReadonlyServerConfig(),
    ...extraUpstreams,
    ...config.mcp.upstreamServers.map(toRegistryUpstreamConfig),
  ]);
  const policyEngine = new ToolPolicyEngine();
  const artifactStore = new LocalFileArtifactStore(config.artifact.dir);
  const flightRecorderStore = new FlightRecorderStore(
    process.env.FLIGHT_DB_PATH || DEFAULT_FLIGHT_DB_PATH,
  );
  const prometheusMetrics = new PrometheusMetricsCollector();
  const genAiTracer = new GenAiTracer({
    otlpEndpoint: config.observability.otlpEndpoint,
  });
  const circuitBreakers = new CircuitBreakerRegistry({
    failureThreshold: config.circuitBreaker.failureThreshold,
    resetTimeoutMs: config.circuitBreaker.resetTimeoutMs,
  });

  let jobRepository: JobRepository;
  let revocationStore: TokenRevocationStore;
  let wakeupNotifier: JobWakeupNotifier;
  let wakeupSubscriber: JobWakeupSubscriber;
  let rateLimiter: RateLimiter;
  let checkPrimaryDb: () => Promise<DependencyCheckResult>;
  let checkCache: () => Promise<DependencyCheckResult>;
  let cleanupResources: () => Promise<void>;

  if (config.storageMode === "sqlite") {
    const sqliteRepo = new SqliteJobRepository(config.sqlitePath);
    const memoryBus = new InMemoryJobWakeupBus();
    const outboxDispatcher = new OutboxWebhookDispatcher({
      store: sqliteRepo.asOutboxStore(),
      webhookUrl: config.webhook.approvalUrl,
      webhookFormat: config.webhook.format,
      signingSecret: config.webhook.signingSecret,
      timeoutMs: config.webhook.timeoutMs,
    });
    outboxDispatcher.start();

    jobRepository = sqliteRepo;
    revocationStore = new InMemoryTokenRevocationStore();
    wakeupNotifier = memoryBus;
    wakeupSubscriber = memoryBus;
    rateLimiter = new InMemoryTokenBucketLimiter(
      config.rateLimit.capacity,
      config.rateLimit.refillPerSec,
    );
    checkPrimaryDb = () => sqliteRepo.ping();
    checkCache = async () => ({ ok: true, latencyMs: 0 });
    cleanupResources = async () => {
      await outboxDispatcher.stop();
      sqliteRepo.close();
    };
  } else {
    const mysqlPool = createMysqlPool(config.mysql);
    const redisClient = createRedisClient(config.redisUrl);
    const outboxDispatcher = new OutboxWebhookDispatcher({
      pool: mysqlPool,
      webhookUrl: config.webhook.approvalUrl,
      webhookFormat: config.webhook.format,
      signingSecret: config.webhook.signingSecret,
      timeoutMs: config.webhook.timeoutMs,
    });
    outboxDispatcher.start();

    jobRepository = new MysqlJobRepository(mysqlPool);
    revocationStore = new RedisTokenRevocationStore(redisClient);
    wakeupNotifier = new RedisJobWakeupNotifier(redisClient);
    wakeupSubscriber = new RedisJobWakeupSubscriber(config.redisUrl);
    rateLimiter = new RedisTokenBucketLimiter({
      redis: redisClient,
      capacity: config.rateLimit.capacity,
      refillPerSec: config.rateLimit.refillPerSec,
      failOpen: config.rateLimit.failOpen,
    });
    checkPrimaryDb = () => pingMysql(mysqlPool);
    checkCache = () => pingRedis(redisClient);
    cleanupResources = async () => {
      await outboxDispatcher.stop();
      await mysqlPool.end();
      if (redisClient.status !== "end") {
        await redisClient.quit().catch(() => {
          redisClient.disconnect();
        });
      }
    };
  }

  const authService = new JwtAuthService(config.auth, revocationStore);
  const worker = new JobWorker({
    repository: jobRepository,
    handler: createMcpJobHandler(
      upstreamRegistry,
      circuitBreakers,
      {
        store: artifactStore,
        maxInlineChars: config.artifact.maxInlineChars,
      },
      {
        prometheus: prometheusMetrics,
        tracer: genAiTracer,
        flightRecorder: flightRecorderStore,
      },
    ),
    wakeupSubscriber,
  });
  const approvalExpirySweeper = new ApprovalExpirySweeper({
    repository: jobRepository,
    scanIntervalMs: config.approval.expiryScanIntervalMs,
  });

  const app = buildApp({
    pingMysql: checkPrimaryDb,
    pingRedis: checkCache,
    authService,
    jobRepository,
    wakeupNotifier,
    upstreamRegistry,
    policyEngine,
    rateLimiter,
    artifactStore,
    circuitBreakers,
    prometheusMetrics,
    genAiTracer,
    flightRecorderStore,
    mcpTiming: {
      defaultWaitMs: config.mcp.shortWaitMs,
      maxWaitMs: config.mcp.maxWaitMs,
      pollIntervalMs: config.mcp.waitPollIntervalMs,
      defaultProgressIntervalMs: config.mcp.keepAliveMs,
    },
    allowPrivateUpstreamUrls: config.mcp.allowPrivateUpstreamUrls,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, "Shutting down MCP-Gatekeeper gracefully");
    try {
      await approvalExpirySweeper.stop();
      await worker.stop();
      await upstreamRegistry.closeAll();
      await app.close();
      artifactStore.close();
      flightRecorderStore.close();
      await cleanupResources();
      process.exit(0);
    } catch (err) {
      app.log.error(err, "Error during graceful shutdown");
      process.exit(1);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  approvalExpirySweeper.start();
  await worker.start();
  await app.listen({ port: config.port, host: config.host });

  if (config.storageMode === "sqlite") {
    console.log(
      `\nMCP-Gatekeeper running in Zero-Config SQLite mode (${config.sqlitePath})\n` +
        `  Dashboard : http://${config.host}:${config.port}/dashboard\n` +
        `  Recorder  : http://${config.host}:${config.port}/dashboard#recorder\n` +
        `  MCP Proxy : http://${config.host}:${config.port}/mcp\n` +
        `  Health    : http://${config.host}:${config.port}/health\n` +
        `  Dev Key   : ${config.auth.tokenIssueApiKey}\n`,
    );
  }
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith("/index.ts") || process.argv[1].endsWith("/index.js"));

if (isDirectRun) {
  startGateway().catch((err) => {
    console.error("Failed to start MCP-Gatekeeper:", err);
    process.exit(1);
  });
}
