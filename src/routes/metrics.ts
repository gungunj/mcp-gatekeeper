import type { FastifyInstance } from "fastify";
import type { JwtAuthService } from "../auth/jwt.js";
import { createRequireAuthPreHandler } from "../auth/middleware.js";
import type { JobRepository } from "../jobs/repository.js";
import type { UpstreamMcpRegistry } from "../mcp/upstream.js";
import type { GenAiTracer } from "../observability/otel.js";
import type { PrometheusMetricsCollector } from "../observability/prometheus.js";
import type { CircuitBreakerRegistry } from "../resilience/circuit-breaker.js";

export interface MetricsRouteDeps {
  authService: JwtAuthService;
  jobRepository: JobRepository;
  circuitBreakers?: CircuitBreakerRegistry;
  upstreamRegistry?: UpstreamMcpRegistry;
  genAiTracer?: GenAiTracer;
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

  app.get<{ Querystring: { limit?: string } }>(
    "/api/traces",
    { preHandler: requireAuth },
    async (request, reply) => {
      const tenantId = request.auth!.tenantId;
      const parsedLimit = Number.parseInt(request.query.limit ?? "50", 10);
      const limit = Number.isFinite(parsedLimit) ? parsedLimit : 50;
      const spans = deps.genAiTracer ? deps.genAiTracer.listTenantSpans(tenantId, limit) : [];

      return reply.code(200).send({
        tenantId,
        count: spans.length,
        spans,
      });
    },
  );
}

export function registerPrometheusEndpoint(
  app: FastifyInstance,
  collector: PrometheusMetricsCollector,
  circuitBreakers?: CircuitBreakerRegistry,
): void {
  app.get("/metrics", async (_request, reply) => {
    const text = collector.renderText(circuitBreakers);
    return reply
      .code(200)
      .header("content-type", "text/plain; version=0.0.4; charset=utf-8")
      .send(text);
  });
}
