import { buildApp } from "./app.js";
import { JwtAuthService } from "./auth/jwt.js";
import { RedisTokenRevocationStore } from "./auth/revocation.js";
import { loadConfig } from "./config.js";
import { createMysqlPool, pingMysql } from "./db/mysql.js";
import { createRedisClient, pingRedis } from "./db/redis.js";
import { MysqlJobRepository } from "./jobs/repository.js";
import {
  UpstreamMcpRegistry,
  createBuiltinReadonlyServerConfig,
} from "./mcp/upstream.js";
import { createMcpJobHandler } from "./worker/mcp-handler.js";
import { RedisJobWakeupNotifier, RedisJobWakeupSubscriber } from "./worker/wakeup.js";
import { JobWorker } from "./worker/worker.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const mysqlPool = createMysqlPool(config.mysql);
  const redisClient = createRedisClient(config.redisUrl);
  const revocationStore = new RedisTokenRevocationStore(redisClient);
  const authService = new JwtAuthService(config.auth, revocationStore);
  const jobRepository = new MysqlJobRepository(mysqlPool);
  const wakeupNotifier = new RedisJobWakeupNotifier(redisClient);
  const upstreamRegistry = new UpstreamMcpRegistry([createBuiltinReadonlyServerConfig()]);

  const worker = new JobWorker({
    repository: jobRepository,
    handler: createMcpJobHandler(upstreamRegistry),
    wakeupSubscriber: new RedisJobWakeupSubscriber(config.redisUrl),
  });

  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository,
    wakeupNotifier,
    upstreamRegistry,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, "Shutting down MCP-Gatekeeper gracefully");
    try {
      await worker.stop();
      await upstreamRegistry.closeAll();
      await app.close();
      await mysqlPool.end();
      if (redisClient.status !== "end") {
        await redisClient.quit().catch(() => {
          redisClient.disconnect();
        });
      }
      process.exit(0);
    } catch (err) {
      app.log.error(err, "Error during graceful shutdown");
      process.exit(1);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await worker.start();
  await app.listen({ port: config.port, host: config.host });
}

main().catch((err) => {
  console.error("Failed to start MCP-Gatekeeper:", err);
  process.exit(1);
});
