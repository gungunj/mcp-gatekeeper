import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { JwtAuthService } from "../src/auth/jwt.js";
import { RedisTokenRevocationStore } from "../src/auth/revocation.js";
import { loadConfig } from "../src/config.js";
import { runMigrations } from "../src/db/migrate.js";
import { createMysqlPool, pingMysql } from "../src/db/mysql.js";
import { createRedisClient, pingRedis } from "../src/db/redis.js";
import { MysqlJobRepository } from "../src/jobs/repository.js";
import {
  UpstreamMcpRegistry,
  createBuiltinReadonlyServerConfig,
} from "../src/mcp/upstream.js";
import { createMcpJobHandler } from "../src/worker/mcp-handler.js";
import { RedisJobWakeupNotifier, RedisJobWakeupSubscriber } from "../src/worker/wakeup.js";
import { JobWorker } from "../src/worker/worker.js";

const config = loadConfig();
const mysqlPool = createMysqlPool(config.mysql);
const redisClient = createRedisClient(config.redisUrl);
const authService = new JwtAuthService(
  config.auth,
  new RedisTokenRevocationStore(redisClient, "mcp_gatekeeper:test:proxy_revoked:"),
);
const jobRepository = new MysqlJobRepository(mysqlPool);
const upstreamRegistry = new UpstreamMcpRegistry([
  createBuiltinReadonlyServerConfig("readonly-local", process.cwd()),
]);

test.before(async () => {
  await runMigrations(config.mysql);
});

test.after(async () => {
  await upstreamRegistry.closeAll();
  await mysqlPool.end();
  if (redisClient.status !== "end") {
    await redisClient.quit().catch(() => {
      redisClient.disconnect();
    });
  }
});

async function cleanupTenant(tenantId: string): Promise<void> {
  await mysqlPool.execute("DELETE FROM audit_logs WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM approvals WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM mcp_jobs WHERE tenant_id = ?", [tenantId]);
}

interface ParsedSseEvent {
  id: string;
  event: string;
  data: Record<string, unknown>;
}

function parseSseBody(raw: string): ParsedSseEvent[] {
  return raw
    .trim()
    .split(/\n\n+/)
    .filter((chunk) => chunk.trim().length > 0)
    .map((chunk) => {
      let id = "";
      let event = "";
      let dataStr = "";
      for (const line of chunk.split("\n")) {
        if (line.startsWith("id: ")) id = line.slice(4);
        else if (line.startsWith("event: ")) event = line.slice(7);
        else if (line.startsWith("data: ")) dataStr += line.slice(6);
      }
      return { id, event, data: JSON.parse(dataStr) as Record<string, unknown> };
    });
}

test("POST /mcp enforces JWT auth and serves initialize + namespaced tools/list", async (t) => {
  const tenantId = `proxy-t-${randomUUID().slice(0, 8)}`;
  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository,
    upstreamRegistry,
  });
  t.after(() => app.close());

  const unauthRes = await app.inject({
    method: "POST",
    url: "/mcp",
    payload: { jsonrpc: "2.0", id: 1, method: "initialize" },
  });
  assert.equal(unauthRes.statusCode, 401);

  const pair = await authService.issueTokenPair({ tenantId, subject: "mcp-client" });

  const initRes = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${pair.accessToken}` },
    payload: { jsonrpc: "2.0", id: 1, method: "initialize" },
  });
  assert.equal(initRes.statusCode, 200);
  assert.equal(initRes.json().result.serverInfo.name, "mcp-gatekeeper");

  const listRes = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${pair.accessToken}` },
    payload: { jsonrpc: "2.0", id: 2, method: "tools/list" },
  });
  assert.equal(listRes.statusCode, 200);
  const toolNames = (listRes.json().result.tools as Array<{ name: string }>)
    .map((tool) => tool.name)
    .sort();
  assert.deepEqual(toolNames, [
    "readonly-local__echo_delayed",
    "readonly-local__read_workspace_file",
    "readonly-local__system_info",
  ]);
});

test("POST /mcp streams SSE progress keepalives and final MCP result for short tools", async (t) => {
  const tenantId = `proxy-t-${randomUUID().slice(0, 8)}`;
  const channel = `mcp_gatekeeper:test:proxy_sse:${randomUUID().slice(0, 8)}`;

  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository,
    upstreamRegistry,
    wakeupNotifier: new RedisJobWakeupNotifier(redisClient, channel),
  });

  const worker = new JobWorker({
    workerId: "worker-proxy-sse",
    repository: jobRepository,
    handler: createMcpJobHandler(upstreamRegistry),
    wakeupSubscriber: new RedisJobWakeupSubscriber(config.redisUrl, channel),
    pollIntervalMs: 10_000,
    tenantId,
  });

  t.after(async () => {
    await worker.stop();
    await app.close();
    await cleanupTenant(tenantId);
  });

  await worker.start();
  const pair = await authService.issueTokenPair({ tenantId, subject: "sse-agent" });

  const res = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${pair.accessToken}`,
      accept: "application/json, text/event-stream",
      "idempotency-key": "sse-short-1",
      "x-mcp-wait-ms": "3000",
      "x-mcp-progress-interval-ms": "60",
    },
    payload: {
      jsonrpc: "2.0",
      id: "call-1",
      method: "tools/call",
      params: {
        name: "readonly-local__echo_delayed",
        arguments: { message: "sse-keepalive-ok", delayMs: 180 },
      },
    },
  });

  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers["content-type"]), /text\/event-stream/);
  assert.ok(typeof res.headers["x-mcp-job-id"] === "string");

  const events = parseSseBody(res.body);
  assert.ok(events.length >= 2, `Expected progress + result SSE frames, got ${events.length}`);

  const progressEvents = events.filter((e) => e.data.method === "notifications/progress");
  assert.ok(progressEvents.length >= 1);

  const finalEvent = events[events.length - 1]!;
  assert.equal(finalEvent.data.id, "call-1");
  const result = finalEvent.data.result as {
    content: Array<{ text: string }>;
    _meta: { jobId: string; status: string };
  };
  assert.equal(result._meta.status, "SUCCEEDED");
  assert.match(result.content[0]?.text ?? "", /sse-keepalive-ok/);
});

test("Slow MCP call hands off async job_id and supports tenant-isolated SSE disconnect resume", async (t) => {
  const tenantId = `proxy-t-${randomUUID().slice(0, 8)}`;
  const otherTenant = `proxy-other-${randomUUID().slice(0, 8)}`;
  const channel = `mcp_gatekeeper:test:proxy_resume:${randomUUID().slice(0, 8)}`;

  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository,
    upstreamRegistry,
    wakeupNotifier: new RedisJobWakeupNotifier(redisClient, channel),
  });

  const worker = new JobWorker({
    workerId: "worker-proxy-resume",
    repository: jobRepository,
    handler: createMcpJobHandler(upstreamRegistry),
    wakeupSubscriber: new RedisJobWakeupSubscriber(config.redisUrl, channel),
    pollIntervalMs: 200,
    tenantId,
  });

  t.after(async () => {
    await worker.stop();
    await app.close();
    await cleanupTenant(tenantId);
  });

  await worker.start();
  const pair = await authService.issueTokenPair({ tenantId, subject: "resume-agent" });
  const otherPair = await authService.issueTokenPair({
    tenantId: otherTenant,
    subject: "other-agent",
  });

  // Short wait window forces async handoff with job_id + resumeUrl
  const callRes = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${pair.accessToken}`,
      accept: "application/json",
      "idempotency-key": "sse-slow-resume-1",
      "x-mcp-wait-ms": "60",
    },
    payload: {
      jsonrpc: "2.0",
      id: "call-slow",
      method: "tools/call",
      params: {
        name: "readonly-local__echo_delayed",
        arguments: { message: "resumed-after-disconnect", delayMs: 300 },
      },
    },
  });

  assert.equal(callRes.statusCode, 202);
  const meta = callRes.json().result._meta as {
    async: boolean;
    jobId: string;
    resumeUrl: string;
  };
  assert.equal(meta.async, true);
  assert.equal(meta.resumeUrl, `/mcp/jobs/${meta.jobId}/events`);

  // Cross-tenant resume attempt must be blocked (404 IDOR protection)
  const crossResume = await app.inject({
    method: "GET",
    url: meta.resumeUrl,
    headers: { authorization: `Bearer ${otherPair.accessToken}` },
  });
  assert.equal(crossResume.statusCode, 404);

  // Legitimate tenant resumes over SSE with Last-Event-ID and receives final result
  const resumeRes = await app.inject({
    method: "GET",
    url: meta.resumeUrl,
    headers: {
      authorization: `Bearer ${pair.accessToken}`,
      "last-event-id": "2",
      "x-mcp-wait-ms": "3000",
      "x-mcp-progress-interval-ms": "50",
    },
  });

  assert.equal(resumeRes.statusCode, 200);
  assert.match(String(resumeRes.headers["content-type"]), /text\/event-stream/);

  const resumedEvents = parseSseBody(resumeRes.body);
  assert.ok(resumedEvents.length >= 1);
  assert.equal(Number(resumedEvents[0]!.id), 3);

  const finalEvent = resumedEvents[resumedEvents.length - 1]!;
  const result = finalEvent.data.result as {
    content: Array<{ text: string }>;
    _meta: { jobId: string; status: string };
  };
  assert.equal(result._meta.jobId, meta.jobId);
  assert.equal(result._meta.status, "SUCCEEDED");
  assert.match(result.content[0]?.text ?? "", /resumed-after-disconnect/);
});
