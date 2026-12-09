import Fastify, { type FastifyInstance } from "fastify";
import type { DependencyCheckResult } from "./db/mysql.js";

export interface HealthDependencies {
  pingMysql: () => Promise<DependencyCheckResult>;
  pingRedis: () => Promise<DependencyCheckResult>;
}

/**
 * Build the Fastify application instance with injected dependency probes.
 */
export function buildApp(deps: HealthDependencies): FastifyInstance {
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

  return app;
}
