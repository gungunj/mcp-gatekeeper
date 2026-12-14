import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { buildApp } from "../src/app.js";
import { LocalFileArtifactStore } from "../src/artifacts/store.js";
import { JwtAuthService } from "../src/auth/jwt.js";
import { loadConfig } from "../src/config.js";
import {
  InMemoryJobWakeupBus,
  InMemoryTokenBucketLimiter,
  InMemoryTokenRevocationStore,
} from "../src/lite/memory-adapters.js";
import { SqliteJobRepository } from "../src/lite/sqlite-repository.js";
import {
  UpstreamMcpRegistry,
  createBuiltinReadonlyServerConfig,
} from "../src/mcp/upstream.js";
import { ToolPolicyEngine } from "../src/policy/tool-policy.js";
import { CircuitBreakerRegistry } from "../src/resilience/circuit-breaker.js";
import { createMcpJobHandler } from "../src/worker/mcp-handler.js";
import { JobWorker } from "../src/worker/worker.js";

test("Zero-config SQLite + in-memory mode runs full MCP gateway without MySQL or Redis", async (t) => {
  const config = loadConfig();
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "mcp-gatekeeper-lite-"));
  const sqliteRepo = new SqliteJobRepository(":memory:");
  const wakeupBus = new InMemoryJobWakeupBus();
  const revocationStore = new InMemoryTokenRevocationStore();
  const rateLimiter = new InMemoryTokenBucketLimiter(20, 20);
  const authService = new JwtAuthService(config.auth, revocationStore);
  const artifactStore = new LocalFileArtifactStore(tmpDir);
  const upstreamRegistry = new UpstreamMcpRegistry([
    createBuiltinReadonlyServerConfig("readonly-local", process.cwd()),
  ]);
  const circuitBreakers = new CircuitBreakerRegistry();
  const policyEngine = new ToolPolicyEngine([
    {
      serverName: "readonly-local",
      toolPattern: "echo_delayed",
      policyRule: "lite_high_risk",
    },
  ]);

  const worker = new JobWorker({
    workerId: "worker-lite-1",
    repository: sqliteRepo,
    wakeupSubscriber: wakeupBus,
    pollIntervalMs: 10_000,
    handler: createMcpJobHandler(upstreamRegistry, circuitBreakers, {
      store: artifactStore,
      maxInlineChars: 300,
    }),
  });

  const app = buildApp({
    pingMysql: () => sqliteRepo.ping(),
    pingRedis: async () => ({ ok: true, latencyMs: 0 }),
    authService,
    jobRepository: sqliteRepo,
    wakeupNotifier: wakeupBus,
    upstreamRegistry,
    policyEngine,
    rateLimiter,
    artifactStore,
    circuitBreakers,
  });

  t.after(async () => {
    await worker.stop();
    await upstreamRegistry.closeAll();
    await app.close();
    sqliteRepo.close();
    await rm(tmpDir, { recursive: true, force: true });
  });

  await worker.start();

  // 1. Health check is 200 OK
  const healthRes = await app.inject({ method: "GET", url: "/health" });
  assert.equal(healthRes.statusCode, 200);

  // 2. Mint JWT via X-API-Key
  const tokenRes = await app.inject({
    method: "POST",
    url: "/api/auth/token",
    headers: { "x-api-key": config.auth.tokenIssueApiKey },
    payload: { tenantId: "lite-tenant", subject: "local-dev", role: "admin" },
  });
  assert.equal(tokenRes.statusCode, 200);
  const accessToken = tokenRes.json().accessToken as string;

  // 3. Oversized read-only MCP call -> 60/40 offload + artifact read
  const readRes = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json",
      "idempotency-key": "lite-read-1",
      "x-mcp-wait-ms": "3000",
    },
    payload: {
      jsonrpc: "2.0",
      id: "r1",
      method: "tools/call",
      params: {
        name: "readonly-local__read_workspace_file",
        arguments: { relativePath: "package.json" },
      },
    },
  });
  assert.equal(readRes.statusCode, 200);
  const readMeta = readRes.json().result._meta as {
    truncated: boolean;
    artifactUri: string;
    status: string;
  };
  assert.equal(readMeta.status, "SUCCEEDED");
  assert.equal(readMeta.truncated, true);
  assert.ok(readMeta.artifactUri.startsWith("/api/artifacts/"));

  const artRes = await app.inject({
    method: "GET",
    url: readMeta.artifactUri,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(artRes.statusCode, 200);
  const fullArt = artRes.json() as { content: Array<{ text: string }> };
  assert.match(fullArt.content[0]?.text ?? "", /"mcp-gatekeeper"/);

  // 4. High-risk tool -> PENDING_APPROVAL -> Approve -> Worker wakes immediately -> SUCCEEDED
  const highRiskRes = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json",
      "idempotency-key": "lite-hr-1",
    },
    payload: {
      jsonrpc: "2.0",
      id: "hr1",
      method: "tools/call",
      params: {
        name: "readonly-local__echo_delayed",
        arguments: { message: "approved-in-sqlite-mode", delayMs: 10 },
      },
    },
  });
  assert.equal(highRiskRes.statusCode, 202);
  const hrMeta = highRiskRes.json().result._meta as {
    approvalRequired: boolean;
    approvalId: string;
    jobId: string;
  };
  assert.equal(hrMeta.approvalRequired, true);

  const approveRes = await app.inject({
    method: "POST",
    url: `/api/approvals/${hrMeta.approvalId}/decision`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { decision: "APPROVED", reason: "Approved locally" },
  });
  assert.equal(approveRes.statusCode, 200);

  // Double-click decision returns 409
  const dupApprove = await app.inject({
    method: "POST",
    url: `/api/approvals/${hrMeta.approvalId}/decision`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { decision: "REJECTED" },
  });
  assert.equal(dupApprove.statusCode, 409);

  // Wait briefly for in-memory wakeup + worker execution
  let finalStatus = "";
  for (let i = 0; i < 40; i++) {
    const state = await sqliteRepo.getById("lite-tenant", hrMeta.jobId);
    if (state?.job.status === "SUCCEEDED") {
      finalStatus = state.job.status;
      break;
    }
    await delay(25);
  }
  assert.equal(finalStatus, "SUCCEEDED");

  // 5. Metrics reflect all jobs and offloaded artifact
  const metricsRes = await app.inject({
    method: "GET",
    url: "/api/metrics",
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(metricsRes.statusCode, 200);
  assert.equal(metricsRes.json().jobsByStatus.SUCCEEDED, 2);
  assert.equal(metricsRes.json().artifactsOffloaded, 1);
});
