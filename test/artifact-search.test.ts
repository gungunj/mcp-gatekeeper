import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { LocalFileArtifactStore } from "../src/artifacts/store.js";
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
import { createMcpJobHandler } from "../src/worker/mcp-handler.js";
import { JobWorker } from "../src/worker/worker.js";

test("FTS5 artifact search recalls buried middle lines via REST and gatekeeper__search_artifact MCP tool with tenant isolation", async (t) => {
  const config = loadConfig();
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "mcp-gatekeeper-fts-"));
  const sqliteRepo = new SqliteJobRepository(":memory:");
  const wakeupBus = new InMemoryJobWakeupBus();
  const authService = new JwtAuthService(config.auth, new InMemoryTokenRevocationStore());
  const artifactStore = new LocalFileArtifactStore(tmpDir);
  const upstreamRegistry = new UpstreamMcpRegistry([
    createBuiltinReadonlyServerConfig("readonly-local", process.cwd()),
  ]);

  // Build a 240-line log where the critical error is buried right in the middle (line 120)
  const lines = Array.from({ length: 240 }, (_, i) => {
    const lineNo = i + 1;
    if (lineNo === 119) return "INFO [119] Connecting to primary shard-7...";
    if (lineNo === 120) return "ERROR [120] FATAL_MIDDLE_NEEDLE: ECONNREFUSED on shard-7 (连接超时)";
    if (lineNo === 121) return "WARN [121] Retrying shard-7 after backoff";
    return `INFO [${lineNo}] Normal background log line padding ${"x".repeat(40)}`;
  });
  const hugeLog = lines.join("\n");

  const fakeRegistry = {
    listServerNames: () => ["logs-upstream"],
    callTool: async () => ({
      content: [{ type: "text" as const, text: hugeLog }],
    }),
  };

  const worker = new JobWorker({
    workerId: "worker-fts-test",
    repository: sqliteRepo,
    handler: createMcpJobHandler(fakeRegistry, undefined, {
      store: artifactStore,
      maxInlineChars: 600,
    }),
  });

  const app = buildApp({
    pingMysql: () => sqliteRepo.ping(),
    pingRedis: async () => ({ ok: true, latencyMs: 0 }),
    authService,
    jobRepository: sqliteRepo,
    wakeupNotifier: wakeupBus,
    upstreamRegistry,
    artifactStore,
  });

  t.after(async () => {
    await upstreamRegistry.closeAll();
    await app.close();
    artifactStore.close();
    sqliteRepo.close();
    await rm(tmpDir, { recursive: true, force: true });
  });

  const tenantA = "fts-tenant-a";
  const tenantB = "fts-tenant-b";
  const tokenA = (await authService.issueTokenPair({ tenantId: tenantA, subject: "agent-a" }))
    .accessToken;
  const tokenB = (await authService.issueTokenPair({ tenantId: tenantB, subject: "agent-b" }))
    .accessToken;

  // 1. Run oversized job -> 60/40 truncation drops line 120, full payload indexed in FTS5
  const created = await sqliteRepo.createIdempotent({
    tenantId: tenantA,
    idempotencyKey: "fts-big-log-1",
    serverName: "logs-upstream",
    toolName: "tail_logs",
    arguments: {},
  });
  assert.equal(await worker.runOnce(), true);

  const jobState = await sqliteRepo.getById(tenantA, created.job.id);
  assert.equal(jobState?.job.status, "SUCCEEDED");
  assert.equal(jobState?.job.artifactUri, `/api/artifacts/${created.job.id}`);
  // Confirm the needle was indeed truncated out of the inline 60/40 response
  assert.ok(!jobState!.job.resultJson!.includes("FATAL_MIDDLE_NEEDLE"));
  assert.match(jobState!.job.resultJson!, /gatekeeper__search_artifact/);

  // 2. REST search recalls line 120 + context lines 119 & 121
  const restSearch = await app.inject({
    method: "GET",
    url: `/api/artifacts/${created.job.id}/search?q=ECONNREFUSED&context=1`,
    headers: { authorization: `Bearer ${tokenA}` },
  });
  assert.equal(restSearch.statusCode, 200);
  const restBody = restSearch.json() as {
    totalLines: number;
    matches: Array<{ lineNo: number; line: string; context: Array<{ lineNo: number; text: string }> }>;
  };
  assert.equal(restBody.totalLines, 240);
  assert.equal(restBody.matches.length, 1);
  assert.equal(restBody.matches[0]?.lineNo, 120);
  assert.match(restBody.matches[0]?.line ?? "", /FATAL_MIDDLE_NEEDLE/);
  assert.deepEqual(
    restBody.matches[0]?.context.map((c) => c.lineNo),
    [119, 120, 121],
  );

  // 3. CJK substring fallback works seamlessly
  const cjkSearch = await app.inject({
    method: "GET",
    url: `/api/artifacts/${created.job.id}/search?q=${encodeURIComponent("连接超时")}`,
    headers: { authorization: `Bearer ${tokenA}` },
  });
  assert.equal(cjkSearch.statusCode, 200);
  assert.equal(cjkSearch.json().matches[0]?.lineNo, 120);

  // 4. Cross-tenant REST search returns 404 (IDOR protection)
  const crossRest = await app.inject({
    method: "GET",
    url: `/api/artifacts/${created.job.id}/search?q=ECONNREFUSED`,
    headers: { authorization: `Bearer ${tokenB}` },
  });
  assert.equal(crossRest.statusCode, 404);

  // 5. MCP tools/list advertises gatekeeper__search_artifact and tools/call recalls line 120
  const listRes = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });
  assert.equal(listRes.statusCode, 200);
  const toolNames = (listRes.json().result.tools as Array<{ name: string }>).map((x) => x.name);
  assert.ok(toolNames.includes("gatekeeper__search_artifact"));

  const mcpSearchRes = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "gatekeeper__search_artifact",
        arguments: {
          artifactId: jobState!.job.artifactUri,
          query: "FATAL_MIDDLE_NEEDLE",
          contextLines: 1,
        },
      },
    },
  });
  assert.equal(mcpSearchRes.statusCode, 200);
  const mcpPayload = JSON.parse(mcpSearchRes.json().result.content[0].text) as {
    matches: Array<{ lineNo: number; line: string }>;
  };
  assert.equal(mcpPayload.matches.length, 1);
  assert.equal(mcpPayload.matches[0]?.lineNo, 120);
  // Response is tiny compared to the original 14KB+ log
  assert.ok(mcpSearchRes.body.length < 1_000);

  // 6. Cross-tenant MCP tool call cannot read Tenant A's artifact
  const crossMcp = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${tokenB}` },
    payload: {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "gatekeeper__search_artifact",
        arguments: { artifactId: created.job.id, query: "ECONNREFUSED" },
      },
    },
  });
  assert.equal(crossMcp.statusCode, 200);
  assert.equal(crossMcp.json().result.isError, true);
});
