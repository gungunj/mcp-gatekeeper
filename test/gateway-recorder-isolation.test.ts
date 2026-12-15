import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { JwtAuthService } from "../src/auth/jwt.js";
import { loadConfig } from "../src/config.js";
import {
  InMemoryJobWakeupBus,
  InMemoryTokenRevocationStore,
} from "../src/lite/memory-adapters.js";
import { SqliteJobRepository } from "../src/lite/sqlite-repository.js";
import {
  UpstreamMcpRegistry,
  createBuiltinReadonlyServerConfig,
} from "../src/mcp/upstream.js";
import { ToolPolicyEngine } from "../src/policy/tool-policy.js";
import { FlightRecorderStore } from "../src/recorder/store.js";
import { createMcpJobHandler } from "../src/worker/mcp-handler.js";
import { JobWorker } from "../src/worker/worker.js";

test("Gateway /mcp executions and 403 blocks auto-record into Flight Recorder with tenant isolation and live replay", async (t) => {
  const config = loadConfig();
  const sqliteRepo = new SqliteJobRepository(":memory:");
  const recorder = new FlightRecorderStore(":memory:");
  const wakeupBus = new InMemoryJobWakeupBus();
  const authService = new JwtAuthService(config.auth, new InMemoryTokenRevocationStore());
  const upstreamRegistry = new UpstreamMcpRegistry([
    createBuiltinReadonlyServerConfig("readonly-local", process.cwd()),
  ]);

  const worker = new JobWorker({
    workerId: "worker-rec-test",
    repository: sqliteRepo,
    handler: createMcpJobHandler(upstreamRegistry, undefined, undefined, {
      flightRecorder: recorder,
    }),
    wakeupSubscriber: wakeupBus,
  });

  const app = buildApp({
    pingMysql: () => sqliteRepo.ping(),
    pingRedis: async () => ({ ok: true, latencyMs: 0 }),
    authService,
    jobRepository: sqliteRepo,
    wakeupNotifier: wakeupBus,
    upstreamRegistry,
    policyEngine: new ToolPolicyEngine(),
    flightRecorderStore: recorder,
  });

  await worker.start();

  t.after(async () => {
    await worker.stop();
    await app.close();
    await upstreamRegistry.closeAll();
    recorder.close();
    sqliteRepo.close();
  });

  const tenantAToken = (
    await authService.issueTokenPair({ tenantId: "tenant-alpha", subject: "admin-a", role: "admin" })
  ).accessToken;
  const tenantBToken = (
    await authService.issueTokenPair({ tenantId: "tenant-beta", subject: "admin-b", role: "admin" })
  ).accessToken;

  // Seed one local CLI wrap recording (should remain visible to tenants alongside their own records)
  const localRec = recorder.record({
    sessionId: "cli-local-1",
    serverName: "local-cli",
    command: "node",
    args: ["server.js"],
    cwd: process.cwd(),
    toolName: "ping",
    arguments: {},
    response: { ok: true },
    status: "OK",
    durationMs: 5,
    requestChars: 2,
    responseChars: 11,
  });

  // 1. Tenant A invokes a live MCP tool via Gateway -> auto-recorded under tenant-alpha
  const okRes = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${tenantAToken}`,
      accept: "application/json",
      "idempotency-key": "gw-rec-ok-1",
    },
    payload: {
      jsonrpc: "2.0",
      id: "1",
      method: "tools/call",
      params: { name: "readonly-local__system_info", arguments: {} },
    },
  });
  assert.equal(okRes.statusCode, 200);

  // 2. Tenant A triggers a 403 SSRF block -> auto-recorded as BLOCKED under tenant-alpha
  const blockedRes = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${tenantAToken}`,
      "idempotency-key": "gw-rec-block-1",
    },
    payload: {
      jsonrpc: "2.0",
      id: "2",
      method: "tools/call",
      params: {
        name: "net__fetch",
        arguments: { url: "http://169.254.169.254/latest/meta-data/" },
      },
    },
  });
  assert.equal(blockedRes.statusCode, 403);

  // 3. Tenant A sees its 2 gateway recordings + 1 local CLI recording
  const listA = await app.inject({
    method: "GET",
    url: "/api/recordings",
    headers: { authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(listA.statusCode, 200);
  const recsA = listA.json().recordings as Array<{
    id: string;
    tenantId: string;
    toolName: string;
    status: string;
  }>;
  assert.equal(recsA.length, 3);
  const okRecA = recsA.find((r) => r.toolName === "system_info");
  const blockedRecA = recsA.find((r) => r.status === "BLOCKED");
  assert.ok(okRecA);
  assert.equal(okRecA.tenantId, "tenant-alpha");
  assert.ok(blockedRecA);
  assert.equal(blockedRecA.tenantId, "tenant-alpha");

  // 4. Tenant B cannot see Tenant A's recordings in list, detail, export, or replay (404 IDOR guard)
  const listB = await app.inject({
    method: "GET",
    url: "/api/recordings",
    headers: { authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(listB.statusCode, 200);
  const recsB = listB.json().recordings as Array<{ id: string }>;
  assert.equal(recsB.length, 1);
  assert.equal(recsB[0]?.id, localRec.id);

  const getB = await app.inject({
    method: "GET",
    url: `/api/recordings/${okRecA.id}`,
    headers: { authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(getB.statusCode, 404);

  const exportB = await app.inject({
    method: "GET",
    url: `/api/recordings/${okRecA.id}/export?format=json`,
    headers: { authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(exportB.statusCode, 404);

  const replayB = await app.inject({
    method: "POST",
    url: `/api/recordings/${okRecA.id}/replay`,
    headers: { authorization: `Bearer ${tenantBToken}` },
    payload: {},
  });
  assert.equal(replayB.statusCode, 404);

  // 5. Tenant A can replay its gateway-captured recording directly through the live UpstreamMcpRegistry
  const replayA = await app.inject({
    method: "POST",
    url: `/api/recordings/${okRecA.id}/replay`,
    headers: { authorization: `Bearer ${tenantAToken}` },
    payload: {},
  });
  assert.equal(replayA.statusCode, 200);
  const replayBody = replayA.json() as {
    replayed: { status: string; tenantId: string; replayOfId: string };
  };
  assert.equal(replayBody.replayed.status, "OK");
  assert.equal(replayBody.replayed.tenantId, "tenant-alpha");
  assert.equal(replayBody.replayed.replayOfId, okRecA.id);
});
