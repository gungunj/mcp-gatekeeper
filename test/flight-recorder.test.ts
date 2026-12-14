import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { JwtAuthService } from "../src/auth/jwt.js";
import { loadConfig } from "../src/config.js";
import { InMemoryTokenRevocationStore } from "../src/lite/memory-adapters.js";
import { createBuiltinReadonlyServerConfig } from "../src/mcp/upstream.js";
import { exportRecording } from "../src/recorder/export.js";
import { replayRecording } from "../src/recorder/replay.js";
import { FlightRecorderStore } from "../src/recorder/store.js";
import { StdioFlightProxy } from "../src/recorder/wrap.js";

function createRpcHarness(output: PassThrough) {
  let buffer = "";
  const waiters = new Map<number, (msg: Record<string, unknown>) => void>();

  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    buffer += chunk;
    let idx = buffer.indexOf("\n");
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) {
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          if (typeof parsed.id === "number" && waiters.has(parsed.id)) {
            const resolve = waiters.get(parsed.id)!;
            waiters.delete(parsed.id);
            resolve(parsed);
          }
        } catch {
          // ignore non-json
        }
      }
      idx = buffer.indexOf("\n");
    }
  });

  return {
    send(input: PassThrough, msg: Record<string, unknown>): Promise<Record<string, unknown>> {
      const id = msg.id as number;
      const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(id);
          reject(new Error(`Timeout waiting for JSON-RPC id=${id}`));
        }, 10_000);
        waiters.set(id, (res) => {
          clearTimeout(timer);
          resolve(res);
        });
      });
      input.write(`${JSON.stringify(msg)}\n`);
      return promise;
    },
  };
}

test("StdioFlightProxy transparently records MCP calls, enforces opt-in guard/truncation/loop-limit, and writes SQLite WAL", async (t) => {
  const dbPath = path.join(os.tmpdir(), `mcp-flight-${randomUUID().slice(0, 8)}.db`);
  t.after(() => {
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  });

  const builtin = createBuiltinReadonlyServerConfig("readonly-local");
  const hostInput = new PassThrough();
  const hostOutput = new PassThrough();
  const diagOutput = new PassThrough();

  const proxy = new StdioFlightProxy({
    serverName: "readonly-local",
    command: builtin.command,
    args: builtin.args ?? [],
    dbPath,
    guard: true,
    truncateChars: 600,
    loopWarnThreshold: 2,
    loopLimit: 3,
    hostInput,
    hostOutput,
    diagnosticOutput: diagOutput,
  });

  const exitPromise = proxy.start();
  t.after(async () => {
    hostInput.end();
    proxy.stop();
    await exitPromise.catch(() => {});
  });
  const rpc = createRpcHarness(hostOutput);

  // 1. Initialize MCP session
  const initRes = await rpc.send(hostInput, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    },
  });
  assert.ok(initRes.result);

  // 2. Normal read-only call
  const infoRes = await rpc.send(hostInput, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "system_info", arguments: {} },
  });
  assert.ok(infoRes.result);

  // 3. Oversized call truncated via --truncate 600
  const bigRes = await rpc.send(hostInput, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "read_workspace_file", arguments: { relativePath: "README.md" } },
  });
  const bigResult = bigRes.result as { _meta?: { truncatedByGatekeeper?: boolean } };
  assert.equal(bigResult._meta?.truncatedByGatekeeper, true);

  // 4. SSRF blocked via --guard (-32003)
  const ssrfRes = await rpc.send(hostInput, {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: {
      name: "fetch_url",
      arguments: { url: "http://169.254.169.254/latest/meta-data/" },
    },
  });
  assert.equal((ssrfRes.error as { code?: number })?.code, -32003);

  // 5. Runaway loop: 2nd identical call warns, 3rd is blocked (-32004)
  await rpc.send(hostInput, {
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "system_info", arguments: { ping: 1 } },
  });
  await rpc.send(hostInput, {
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { name: "system_info", arguments: { ping: 1 } },
  });
  const loopBlocked = await rpc.send(hostInput, {
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name: "system_info", arguments: { ping: 1 } },
  });
  assert.equal((loopBlocked.error as { code?: number })?.code, -32004);

  hostInput.end();
  proxy.stop();
  await exitPromise;

  // Verify SQLite recordings + stats
  const store = new FlightRecorderStore(dbPath);
  t.after(() => store.close());

  const list = store.list({ limit: 20 });
  assert.equal(list.length, 6);

  const blocked = list.find((r) => r.status === "BLOCKED");
  assert.ok(blocked);
  assert.equal(blocked.toolName, "fetch_url");

  const looped = list.find((r) => r.status === "LOOP_DETECTED");
  assert.ok(looped);
  assert.equal(looped.loopWarning, true);

  const bigRec = list.find((r) => r.toolName === "read_workspace_file");
  assert.ok(bigRec);
  assert.ok(bigRec.savedChars > 0);

  // Prefix lookup works
  const byPrefix = store.getById(bigRec.id.slice(0, 8));
  assert.equal(byPrefix?.id, bigRec.id);

  const stats = store.getStats();
  assert.equal(stats.totalCalls, 6);
  assert.equal(stats.blockedCount, 2);
  assert.ok(stats.totalSavedChars > 0);
});

test("replayRecording re-executes live stdio tool with optional arg overrides and exportRecording scrubs secrets", async (t) => {
  const dbPath = path.join(os.tmpdir(), `mcp-replay-${randomUUID().slice(0, 8)}.db`);
  t.after(() => {
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  });

  const builtin = createBuiltinReadonlyServerConfig("readonly-local");
  const store = new FlightRecorderStore(dbPath);
  t.after(() => store.close());

  const original = store.record({
    sessionId: "sess-1",
    serverName: "readonly-local",
    command: builtin.command,
    args: builtin.args ?? [],
    cwd: process.cwd(),
    toolName: "echo_delayed",
    arguments: { message: "hello-v1", delayMs: 5 },
    response: { content: [{ type: "text", text: "hello-v1" }] },
    status: "OK",
    durationMs: 10,
    requestChars: 40,
    responseChars: 40,
  });

  // 1. Replay with modified arguments
  const result = await replayRecording(store, original.id.slice(0, 8), {
    overrideArgs: { message: "hello-v2-debug", delayMs: 5 },
  });
  assert.equal(result.replayed.status, "OK");
  assert.equal(result.replayed.replayOfId, original.id);
  assert.equal(result.changed, true);
  assert.match(JSON.stringify(result.replayed.response), /hello-v2-debug/);

  // 2. Sanitized Markdown & JSON export scrubs any raw secret before sharing
  const leaky = store.record({
    sessionId: "sess-2",
    serverName: "prod-api",
    command: "node",
    args: ["server.js"],
    cwd: process.cwd(),
    toolName: "debug_env",
    arguments: { token: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig1234567890" },
    response: { text: "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE" },
    status: "OK",
    durationMs: 5,
    requestChars: 80,
    responseChars: 40,
  });

  const md = exportRecording(leaky, "md");
  assert.match(md, /# MCP Flight Recording/);
  assert.match(md, /mcp-gatekeeper replay/);
  assert.doesNotMatch(md, /AKIAIOSFODNN7EXAMPLE/);
  assert.doesNotMatch(md, /eyJhbGciOiJIUzI1NiJ9/);

  const jsonExport = exportRecording(leaky, "json");
  assert.match(jsonExport, /mcp-gatekeeper\.flight-recording\.v1/);
  assert.doesNotMatch(jsonExport, /AKIAIOSFODNN7EXAMPLE/);
});

test("Flight Recorder REST API lists recordings, enforces RBAC on replay, and exports sanitized Markdown", async (t) => {
  const dbPath = path.join(os.tmpdir(), `mcp-rec-api-${randomUUID().slice(0, 8)}.db`);
  const store = new FlightRecorderStore(dbPath);
  const authService = new JwtAuthService(loadConfig().auth, new InMemoryTokenRevocationStore());
  const app = buildApp({
    pingMysql: async () => ({ ok: true, latencyMs: 0 }),
    pingRedis: async () => ({ ok: true, latencyMs: 0 }),
    authService,
    flightRecorderStore: store,
  });

  t.after(async () => {
    await app.close();
    store.close();
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  });

  const builtin = createBuiltinReadonlyServerConfig("readonly-local");
  const rec = store.record({
    sessionId: "api-sess",
    serverName: "readonly-local",
    command: builtin.command,
    args: builtin.args ?? [],
    cwd: process.cwd(),
    toolName: "echo_delayed",
    arguments: { message: "orig", delayMs: 5 },
    response: { content: [{ type: "text", text: "orig" }] },
    status: "OK",
    durationMs: 12,
    requestChars: 30,
    responseChars: 30,
  });

  const agentToken = (
    await authService.issueTokenPair({ tenantId: "local", subject: "bot", role: "agent" })
  ).accessToken;
  const adminToken = (
    await authService.issueTokenPair({ tenantId: "local", subject: "dev", role: "admin" })
  ).accessToken;

  // 1. List recordings
  const listed = await app.inject({
    method: "GET",
    url: "/api/recordings",
    headers: { authorization: `Bearer ${agentToken}` },
  });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json().count, 1);

  // 2. Agent cannot trigger live replay (403)
  const denied = await app.inject({
    method: "POST",
    url: `/api/recordings/${rec.id}/replay`,
    headers: { authorization: `Bearer ${agentToken}` },
    payload: { arguments: { message: "hack", delayMs: 5 } },
  });
  assert.equal(denied.statusCode, 403);

  // 3. Admin triggers live replay with edited args
  const replayed = await app.inject({
    method: "POST",
    url: `/api/recordings/${rec.id}/replay`,
    headers: { authorization: `Bearer ${adminToken}` },
    payload: { arguments: { message: "from-ui-replay", delayMs: 5 } },
  });
  assert.equal(replayed.statusCode, 200);
  assert.equal(replayed.json().replayed.status, "OK");
  assert.match(JSON.stringify(replayed.json().replayed.response), /from-ui-replay/);

  // 4. Export Markdown
  const exported = await app.inject({
    method: "GET",
    url: `/api/recordings/${rec.id}/export?format=md`,
    headers: { authorization: `Bearer ${agentToken}` },
  });
  assert.equal(exported.statusCode, 200);
  assert.match(String(exported.headers["content-type"]), /text\/markdown/);
  assert.match(exported.body, /# MCP Flight Recording/);
});
