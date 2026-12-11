import type { FastifyInstance } from "fastify";
import type { JwtAuthService } from "../auth/jwt.js";
import { createRequireAuthPreHandler } from "../auth/middleware.js";
import type { JobRepository } from "../jobs/repository.js";
import type { UpstreamMcpRegistry } from "../mcp/upstream.js";
import type { CircuitBreakerRegistry } from "../resilience/circuit-breaker.js";

export interface MetricsRouteDeps {
  authService: JwtAuthService;
  jobRepository: JobRepository;
  circuitBreakers?: CircuitBreakerRegistry;
  upstreamRegistry?: UpstreamMcpRegistry;
}

export function registerMetricsRoutes(app: FastifyInstance, deps: MetricsRouteDeps): void {
  const requireAuth = createRequireAuthPreHandler(deps.authService);

  app.get("/api/metrics", { preHandler: requireAuth }, async (request, reply) => {
    const tenantId = request.auth!.tenantId;
    const summary = await deps.jobRepository.getTenantMetrics(tenantId);

    return reply.code(200).send({
      service: "mcp-gatekeeper",
      tenantId,
      timestamp: new Date().toISOString(),
      upstreamServers: deps.upstreamRegistry ? deps.upstreamRegistry.listServerNames() : [],
      circuitBreakers: deps.circuitBreakers ? deps.circuitBreakers.getAllSnapshots() : {},
      ...summary,
    });
  });
}
