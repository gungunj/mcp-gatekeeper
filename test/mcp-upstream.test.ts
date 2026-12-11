import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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
  new RedisTokenRevocationStore(redisClient, "mcp_gatekeeper:test:mcp_revoked:"),
);
const jobRepository = new MysqlJobRepository(mysqlPool);
const registry = new UpstreamMcpRegistry([
  createBuiltinReadonlyServerConfig("readonly-local", process.cwd()),
]);

test.before(async () => {
  await runMigrations(config.mysql);
});

test.after(async () => {
  await registry.closeAll();
  await mysqlPool.end();
  if (redisClient.status !== "end") {
    await redisClient.quit().catch(() => {
      redisClient.disconnect();
    });
  }
});

async function cleanupTenant(tenantId: string): Promise<void> {
  await mysqlPool.execute("DELETE FROM approvals WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM mcp_jobs WHERE tenant_id = ?", [tenantId]);
}

async function waitForTerminalJob(tenantId: string, jobId: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await jobRepository.getById(tenantId, jobId);
    if (state && (state.job.status === "SUCCEEDED" || state.job.status === "FAILED")) {
      return state.job;
    }
    await delay(30);
  }
  throw new Error(`Job ${jobId} did not finish within ${timeoutMs}ms`);
}

test("UpstreamMcpRegistry discovers real tools from built-in read-only MCP server", async () => {
  const tools = await registry.listTools("readonly-local");
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["echo_delayed", "read_workspace_file", "system_info"]);
});

test("End-to-end: JWT POST /api/jobs -> Redis wakeup -> JobWorker -> real MCP server tool", async (t) => {
  const tenantId = `mcp-t-${randomUUID().slice(0, 8)}`;
  const channel = `mcp_gatekeeper:test:mcp_e2e:${randomUUID().slice(0, 8)}`;

  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository,
    wakeupNotifier: new RedisJobWakeupNotifier(redisClient, channel),
  });

  const worker = new JobWorker({
    workerId: "worker-mcp-e2e",
    repository: jobRepository,
    handler: createMcpJobHandler(registry),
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
  const pair = await authService.issueTokenPair({ tenantId, subject: "mcp-agent" });

  // 1. Read workspace package.json via real MCP tool
  const submitRes = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      authorization: `Bearer ${pair.accessToken}`,
      "idempotency-key": "mcp-read-pkg",
    },
    payload: {
      serverName: "readonly-local",
      toolName: "read_workspace_file",
      arguments: { relativePath: "package.json" },
    },
  });
  assert.equal(submitRes.statusCode, 201);
  const jobId = submitRes.json().job.id as string;

  const finished = await waitForTerminalJob(tenantId, jobId);
  assert.equal(finished.status, "SUCCEEDED");
  assert.ok(finished.resultJson !== null);

  const parsedResult = JSON.parse(finished.resultJson) as {
    content: Array<{ type: string; text: string }>;
  };
  assert.match(parsedResult.content[0]?.text ?? "", /"name": "mcp-gatekeeper"/);

  // 2. Slow tool echo_delayed completes cleanly
  const slowRes = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      authorization: `Bearer ${pair.accessToken}`,
      "idempotency-key": "mcp-echo-slow",
    },
    payload: {
      serverName: "readonly-local",
      toolName: "echo_delayed",
      arguments: { message: "hello-mcp", delayMs: 200 },
    },
  });
  assert.equal(slowRes.statusCode, 201);
  const slowFinished = await waitForTerminalJob(tenantId, slowRes.json().job.id as string);
  assert.equal(slowFinished.status, "SUCCEEDED");
  assert.match(slowFinished.resultJson ?? "", /hello-mcp/);
});

test("MCP tool errors (path traversal & unknown server) fail immediately without retry loops", async (t) => {
  const tenantId = `mcp-t-${randomUUID().slice(0, 8)}`;
  const worker = new JobWorker({
    workerId: "worker-mcp-err",
    repository: jobRepository,
    handler: createMcpJobHandler(registry),
    tenantId,
  });

  t.after(() => cleanupTenant(tenantId));

  const traversalJob = await jobRepository.createIdempotent({
    tenantId,
    idempotencyKey: "mcp-traversal-1",
    serverName: "readonly-local",
    toolName: "read_workspace_file",
    arguments: { relativePath: "../../etc/passwd" },
    maxAttempts: 3,
  });

  const unknownServerJob = await jobRepository.createIdempotent({
    tenantId,
    idempotencyKey: "mcp-unknown-server-1",
    serverName: "does-not-exist",
    toolName: "ping",
    arguments: {},
    maxAttempts: 3,
  });

  assert.equal(await worker.runOnce(), true);
  assert.equal(await worker.runOnce(), true);

  const traversalState = await jobRepository.getById(tenantId, traversalJob.job.id);
  assert.equal(traversalState?.job.status, "FAILED");
  assert.equal(traversalState?.job.attemptCount, 1);
  assert.match(traversalState?.job.errorMessage ?? "", /Path traversal denied/);

  const unknownState = await jobRepository.getById(tenantId, unknownServerJob.job.id);
  assert.equal(unknownState?.job.status, "FAILED");
  assert.equal(unknownState?.job.attemptCount, 1);
  assert.match(unknownState?.job.errorMessage ?? "", /not registered/);
});
