import Fastify, { type FastifyInstance } from "fastify";
import type { ArtifactStore } from "./artifacts/store.js";
import type { JwtAuthService } from "./auth/jwt.js";
import type { DependencyCheckResult } from "./db/mysql.js";
import type { JobRepository } from "./jobs/repository.js";
import type { UpstreamMcpRegistry } from "./mcp/upstream.js";
import type { GenAiTracer } from "./observability/otel.js";
import {
  PrometheusMetricsCollector,
  registerPrometheusHooks,
} from "./observability/prometheus.js";
import { registerTraceHooks } from "./observability/trace.js";
import type { ToolPolicyEngine } from "./policy/tool-policy.js";
import type { RateLimiter } from "./ratelimit/token-bucket.js";
import type { FlightRecorderStore } from "./recorder/store.js";
import type { CircuitBreakerRegistry } from "./resilience/circuit-breaker.js";
import { registerApprovalRoutes } from "./routes/approvals.js";
import { registerArtifactRoutes } from "./routes/artifacts.js";
import { registerAuditRoutes } from "./routes/audit.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerDashboardRoute } from "./routes/dashboard.js";
import { registerJobRoutes } from "./routes/jobs.js";
import { registerMcpRoutes } from "./routes/mcp.js";
import { registerMetricsRoutes, registerPrometheusEndpoint } from "./routes/metrics.js";
import { registerPolicyRoutes } from "./routes/policies.js";
import { registerRecordingRoutes } from "./routes/recordings.js";
import { registerUpstreamRoutes } from "./routes/upstreams.js";
import type { JobWakeupNotifier } from "./worker/wakeup.js";

export interface HealthDependencies {
  pingMysql: () => Promise<DependencyCheckResult>;
  pingRedis: () => Promise<DependencyCheckResult>;
}

export interface McpTimingConfig {
  defaultWaitMs?: number;
  maxWaitMs?: number;
  pollIntervalMs?: number;
  defaultProgressIntervalMs?: number;
}

export interface AppDependencies extends HealthDependencies {
  authService?: JwtAuthService;
  jobRepository?: JobRepository;
  wakeupNotifier?: JobWakeupNotifier;
  upstreamRegistry?: UpstreamMcpRegistry;
  policyEngine?: ToolPolicyEngine;
  rateLimiter?: RateLimiter;
  artifactStore?: ArtifactStore;
  circuitBreakers?: CircuitBreakerRegistry;
  prometheusMetrics?: PrometheusMetricsCollector;
  genAiTracer?: GenAiTracer;
  flightRecorderStore?: FlightRecorderStore;
  mcpTiming?: McpTimingConfig;
  allowPrivateUpstreamUrls?: boolean;
}

/**
 * Build the Fastify application instance with injected dependencies.
 */
export function buildApp(deps: AppDependencies): FastifyInstance {
  const app = Fastify({ logger: true });
  const prometheus = deps.prometheusMetrics ?? new PrometheusMetricsCollector();
  registerTraceHooks(app);
  registerPrometheusHooks(app, prometheus);
  registerPrometheusEndpoint(app, prometheus, deps.circuitBreakers);

  app.get("/health", async (_request, reply) => {
    const [mysqlCheck, redisCheck] = await Promise.all([
      deps.pingMysql(),
      deps.pingRedis(),
    ]);

    const healthy = mysqlCheck.ok && redisCheck.ok;
    const statusCode = healthy ? 200 : 503;

    return reply.code(statusCode).send({
      service: "mcp-gatekeeper",
      status: healthy ? "ok" : "degraded",
      checks: {
        mysql: mysqlCheck,
        redis: redisCheck,
      },
      timestamp: new Date().toISOString(),
    });
  });

  if (deps.authService) {
    registerAuthRoutes(app, deps.authService);
  }

  if (deps.jobRepository) {
    if (!deps.authService) {
      throw new Error("authService is required when jobRepository routes are enabled");
    }
    registerJobRoutes(
      app,
      deps.jobRepository,
      deps.authService,
      deps.wakeupNotifier,
      deps.rateLimiter,
    );
    registerApprovalRoutes(app, deps.jobRepository, deps.authService, deps.wakeupNotifier);
    registerAuditRoutes(app, deps.jobRepository, deps.authService);
    registerPolicyRoutes(app, deps.jobRepository, deps.authService, deps.policyEngine);
    registerMetricsRoutes(app, {
      authService: deps.authService,
      jobRepository: deps.jobRepository,
      circuitBreakers: deps.circuitBreakers,
      upstreamRegistry: deps.upstreamRegistry,
      genAiTracer: deps.genAiTracer,
    });
  }

  if (deps.upstreamRegistry) {
    if (!deps.authService || !deps.jobRepository) {
      throw new Error(
        "authService and jobRepository are required when upstreamRegistry MCP routes are enabled",
      );
    }
    registerMcpRoutes(app, {
      authService: deps.authService,
      jobRepository: deps.jobRepository,
      upstreamRegistry: deps.upstreamRegistry,
      wakeupNotifier: deps.wakeupNotifier,
      policyEngine: deps.policyEngine,
      rateLimiter: deps.rateLimiter,
      artifactStore: deps.artifactStore,
      flightRecorderStore: deps.flightRecorderStore,
      ...deps.mcpTiming,
    });
    registerUpstreamRoutes(app, deps.upstreamRegistry, deps.authService, deps.jobRepository, {
      allowPrivateUrls: deps.allowPrivateUpstreamUrls,
    });
  }

  if (deps.artifactStore) {
    if (!deps.authService) {
      throw new Error("authService is required when artifactStore routes are enabled");
    }
    registerArtifactRoutes(app, deps.artifactStore, deps.authService);
  }

  if (deps.flightRecorderStore && deps.authService) {
    registerRecordingRoutes(
      app,
      deps.flightRecorderStore,
      deps.authService,
      deps.upstreamRegistry,
    );
  }

  registerDashboardRoute(app);

  return app;
}
