import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { LocalFileArtifactStore } from "../src/artifacts/store.js";
import { JwtAuthService } from "../src/auth/jwt.js";
import { loadConfig } from "../src/config.js";
import { InMemoryTokenRevocationStore } from "../src/lite/memory-adapters.js";
import { SqliteJobRepository } from "../src/lite/sqlite-repository.js";
import { GenAiTracer } from "../src/observability/otel.js";
import { PrometheusMetricsCollector } from "../src/observability/prometheus.js";
import { CircuitBreakerRegistry } from "../src/resilience/circuit-breaker.js";
import { createMcpJobHandler } from "../src/worker/mcp-handler.js";
import { JobWorker } from "../src/worker/worker.js";

test("Prometheus /metrics, tenant-isolated /api/traces, and OTLP/HTTP GenAI span export work end-to-end", async (t) => {
  const config = loadConfig();
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "mcp-gatekeeper-obs-"));
  const sqliteRepo = new SqliteJobRepository(":memory:");
  const authService = new JwtAuthService(config.auth, new InMemoryTokenRevocationStore());
  const artifactStore = new LocalFileArtifactStore(tmpDir);
  const prometheusMetrics = new PrometheusMetricsCollector();
  const circuitBreakers = new CircuitBreakerRegistry();

  const exportedOtlp: Array<{ endpoint: string; payload: Record<string, unknown> }> = [];
  const genAiTracer = new GenAiTracer({
    serviceName: "mcp-gatekeeper-test",
    otlpEndpoint: "http://otel-collector:4318",
    sendOtlp: async (endpoint, payload) => {
      exportedOtlp.push({ endpoint, payload });
    },
  });

  const fakeRegistry = {
    listServerNames: () => ["obs-upstream"],
    callTool: async () => ({
      content: [{ type: "text" as const, text: `LOG_START_${"A".repeat(1500)}_LOG_END` }],
    }),
  };

  const worker = new JobWorker({
    workerId: "worker-obs",
    repository: sqliteRepo,
    handler: createMcpJobHandler(
      fakeRegistry,
      circuitBreakers,
      { store: artifactStore, maxInlineChars: 200 },
      { prometheus: prometheusMetrics, tracer: genAiTracer },
    ),
  });

  const app = buildApp({
    pingMysql: () => sqliteRepo.ping(),
    pingRedis: async () => ({ ok: true, latencyMs: 0 }),
    authService,
    jobRepository: sqliteRepo,
    artifactStore,
    circuitBreakers,
    prometheusMetrics,
    genAiTracer,
  });

  t.after(async () => {
    await app.close();
    artifactStore.close();
    sqliteRepo.close();
    await rm(tmpDir, { recursive: true, force: true });
  });

  // Trigger an HTTP request so HTTP metrics populate
  const healthRes = await app.inject({ method: "GET", url: "/health" });
  assert.equal(healthRes.statusCode, 200);

  // Run one oversized job -> records Prometheus tool metrics + saved chars + OTel GenAI span + OTLP export
  await sqliteRepo.createIdempotent({
    tenantId: "obs-tenant-a",
    idempotencyKey: "obs-job-1",
    serverName: "obs-upstream",
    toolName: "dump_logs",
    arguments: {},
    traceId: "0123456789abcdef0123456789abcdef",
  });
  assert.equal(await worker.runOnce(), true);

  // 1. Standard Prometheus text exposition at GET /metrics
  const promRes = await app.inject({ method: "GET", url: "/metrics" });
  assert.equal(promRes.statusCode, 200);
  assert.match(String(promRes.headers["content-type"]), /text\/plain; version=0\.0\.4/);
  assert.match(promRes.body, /mcp_gatekeeper_http_requests_total\{method="GET",route="\/health",status_code="200"\} 1/);
  assert.match(promRes.body, /mcp_gatekeeper_http_request_duration_ms_bucket\{/);
  assert.match(promRes.body, /mcp_gatekeeper_mcp_tool_calls_total\{outcome="succeeded",server="obs-upstream",tool="dump_logs"\} 1/);
  assert.match(promRes.body, /mcp_gatekeeper_artifact_saved_chars_total [1-9]\d*/);
  assert.match(promRes.body, /mcp_gatekeeper_circuit_breaker_state\{server="obs-upstream"\} 0/);

  // 2. GET /api/traces requires JWT and enforces strict tenant isolation
  const unauthTraces = await app.inject({ method: "GET", url: "/api/traces" });
  assert.equal(unauthTraces.statusCode, 401);

  const tokenA = (await authService.issueTokenPair({ tenantId: "obs-tenant-a", subject: "ops" }))
    .accessToken;
  const tokenB = (await authService.issueTokenPair({ tenantId: "obs-tenant-b", subject: "ops" }))
    .accessToken;

  const tracesA = await app.inject({
    method: "GET",
    url: "/api/traces",
    headers: { authorization: `Bearer ${tokenA}` },
  });
  assert.equal(tracesA.statusCode, 200);
  assert.equal(tracesA.json().count, 1);
  const span = tracesA.json().spans[0];
  assert.equal(span.traceId, "0123456789abcdef0123456789abcdef");
  assert.equal(span.status, "OK");
  assert.equal(span.attributes["gen_ai.operation.name"], "execute_tool");
  assert.equal(span.attributes["gen_ai.tool.name"], "dump_logs");
  assert.equal(span.attributes["mcp.artifact.offloaded"], true);
  assert.ok(span.attributes["mcp.artifact.saved_chars"] > 500);

  const tracesB = await app.inject({
    method: "GET",
    url: "/api/traces",
    headers: { authorization: `Bearer ${tokenB}` },
  });
  assert.equal(tracesB.statusCode, 200);
  assert.equal(tracesB.json().count, 0);

  // 3. OTLP/HTTP JSON exporter posted valid resourceSpans to /v1/traces
  assert.equal(exportedOtlp.length, 1);
  assert.equal(exportedOtlp[0]?.endpoint, "http://otel-collector:4318/v1/traces");
  assert.ok(Array.isArray(exportedOtlp[0]?.payload.resourceSpans));
});
