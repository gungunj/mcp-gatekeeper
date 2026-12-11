import Fastify, { type FastifyInstance } from "fastify";
import type { DependencyCheckResult } from "./db/mysql.js";
import type { JobRepository } from "./jobs/repository.js";
import { registerJobRoutes } from "./routes/jobs.js";
import type { JobWakeupNotifier } from "./worker/wakeup.js";

export interface HealthDependencies {
  pingMysql: () => Promise<DependencyCheckResult>;
  pingRedis: () => Promise<DependencyCheckResult>;
}

export interface AppDependencies extends HealthDependencies {
  jobRepository?: JobRepository;
  wakeupNotifier?: JobWakeupNotifier;
}

/**
 * Build the Fastify application instance with injected dependencies.
 */
export function buildApp(deps: AppDependencies): FastifyInstance {
  const app = Fastify({ logger: true });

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

  if (deps.jobRepository) {
    registerJobRoutes(app, deps.jobRepository, deps.wakeupNotifier);
  }

  return app;
}
