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

  app.get<{ Querystring: { intervalMs?: string; once?: string } }>(
    "/api/events/stream",
    { preHandler: requireAuth },
    async (request, reply) => {
      const tenantId = request.auth!.tenantId;
      const parsedInterval = Number.parseInt(request.query.intervalMs ?? "2000", 10);
      const intervalMs = Math.max(
        200,
        Math.min(Number.isFinite(parsedInterval) ? parsedInterval : 2000, 15_000),
      );
      const once = request.query.once === "1" || request.query.once === "true";

      const buildPayload = async (): Promise<string> => {
        const summary = await deps.jobRepository.getTenantMetrics(tenantId);
        return JSON.stringify({
          tenantId,
          timestamp: new Date().toISOString(),
          jobsByStatus: summary.jobsByStatus,
          approvalsByStatus: summary.approvalsByStatus,
          artifactsOffloaded: summary.artifactsOffloaded,
          latestJobId: summary.recentJobs[0]?.id ?? null,
        });
      };

      if (once) {
        const data = await buildPayload();
        return reply
          .code(200)
          .header("content-type", "text/event-stream; charset=utf-8")
          .header("cache-control", "no-cache")
          .send(`event: snapshot\ndata: ${data}\n\n`);
      }

      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });

      let closed = false;
      let lastSignature = "";

      const pushIfChanged = async (force: boolean): Promise<void> => {
        if (closed || reply.raw.writableEnded) {
          return;
        }
        try {
          const summary = await deps.jobRepository.getTenantMetrics(tenantId);
          const signature = JSON.stringify({
            j: summary.jobsByStatus,
            a: summary.approvalsByStatus,
            f: summary.artifactsOffloaded,
            l: summary.recentJobs[0]?.id ?? null,
            s: summary.recentJobs[0]?.status ?? null,
          });
          if (force || signature !== lastSignature) {
            lastSignature = signature;
            const payload = JSON.stringify({
              tenantId,
              timestamp: new Date().toISOString(),
              jobsByStatus: summary.jobsByStatus,
              approvalsByStatus: summary.approvalsByStatus,
              artifactsOffloaded: summary.artifactsOffloaded,
              latestJobId: summary.recentJobs[0]?.id ?? null,
            });
            reply.raw.write(`event: snapshot\ndata: ${payload}\n\n`);
          } else {
            reply.raw.write(": ping\n\n");
          }
        } catch {
          // Ignore transient poll errors while client stays connected
        }
      };

      await pushIfChanged(true);
      const timer = setInterval(() => {
        void pushIfChanged(false);
      }, intervalMs);

      request.raw.on("close", () => {
        closed = true;
        clearInterval(timer);
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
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
