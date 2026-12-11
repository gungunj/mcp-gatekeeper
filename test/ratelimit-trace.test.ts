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
import { OutboxWebhookDispatcher } from "../src/outbox/dispatcher.js";
import { RedisTokenBucketLimiter } from "../src/ratelimit/token-bucket.js";

const config = loadConfig();
const mysqlPool = createMysqlPool(config.mysql);
const redisClient = createRedisClient(config.redisUrl);
const authService = new JwtAuthService(
  config.auth,
  new RedisTokenRevocationStore(redisClient, "mcp_gatekeeper:test:rl_revoked:"),
);
const jobRepository = new MysqlJobRepository(mysqlPool);

test.before(async () => {
  await runMigrations(config.mysql);
});

test.after(async () => {
  await mysqlPool.end();
  if (redisClient.status !== "end") {
    await redisClient.quit().catch(() => {
      redisClient.disconnect();
    });
  }
});

async function cleanupTenant(tenantId: string): Promise<void> {
  await mysqlPool.execute("DELETE FROM outbox_events WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM approvals WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM mcp_jobs WHERE tenant_id = ?", [tenantId]);
}

test("X-Trace-Id is auto-generated or preserved end-to-end across HTTP, MySQL job, and Outbox Webhook", async (t) => {
  const tenantId = `trace-t-${randomUUID().slice(0, 8)}`;
  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository,
  });

  const deliveredHeaders: Array<Record<string, string>> = [];
  const dispatcher = new OutboxWebhookDispatcher({
    pool: mysqlPool,
    tenantId,
    deliver: async (_event, headers) => {
      deliveredHeaders.push(headers);
    },
  });

  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantId);
  });

  const token = (await authService.issueTokenPair({ tenantId, subject: "trace-agent" }))
    .accessToken;

  // 1. Auto-generated X-Trace-Id when caller omits it
  const autoRes = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      authorization: `Bearer ${token}`,
      "idempotency-key": "trace-auto-1",
    },
    payload: { serverName: "fs", toolName: "read" },
  });
  assert.equal(autoRes.statusCode, 201);
  const autoTraceId = String(autoRes.headers["x-trace-id"] ?? "");
  assert.ok(autoTraceId.length > 0);
  assert.equal(autoRes.json().job.traceId, autoTraceId);

  // 2. Caller-provided X-Trace-Id flows into response, DB, and Outbox Webhook header
  const customTraceId = `tr-${randomUUID().slice(0, 12)}`;
  const customRes = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      authorization: `Bearer ${token}`,
      "idempotency-key": "trace-custom-1",
      "x-trace-id": customTraceId,
    },
    payload: {
      serverName: "prod-db",
      toolName: "drop_table",
      requireApproval: true,
      policyRule: "high_risk_destructive",
    },
  });
  assert.equal(customRes.statusCode, 201);
  assert.equal(customRes.headers["x-trace-id"], customTraceId);
  assert.equal(customRes.json().job.traceId, customTraceId);

  assert.equal(await dispatcher.processOnce(), true);
  assert.equal(deliveredHeaders[0]?.["x-trace-id"], customTraceId);
});

test("Redis+Lua token bucket enforces burst limit (429 + Retry-After), refills over time, and isolates tenants", async (t) => {
  const tenantA = `rl-a-${randomUUID().slice(0, 8)}`;
  const tenantB = `rl-b-${randomUUID().slice(0, 8)}`;
  const keyPrefix = `mcp_gatekeeper:test:rl:${randomUUID().slice(0, 8)}:`;

  const rateLimiter = new RedisTokenBucketLimiter({
    redis: redisClient,
    capacity: 3,
    refillPerSec: 4, // 1 token every 250ms
    keyPrefix,
    failOpen: false,
  });

  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository,
    rateLimiter,
  });

  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantA);
    await cleanupTenant(tenantB);
  });

  const tokenA = (await authService.issueTokenPair({ tenantId: tenantA, subject: "a" }))
    .accessToken;
  const tokenB = (await authService.issueTokenPair({ tenantId: tenantB, subject: "b" }))
    .accessToken;

  // Burst of 3 requests succeeds for Tenant A
  for (let i = 0; i < 3; i++) {
    const res = await app.inject({
      method: "POST",
      url: "/api/jobs",
      headers: {
        authorization: `Bearer ${tokenA}`,
        "idempotency-key": `rl-a-${i}`,
      },
      payload: { serverName: "fs", toolName: "read" },
    });
    assert.equal(res.statusCode, 201);
    assert.equal(res.headers["x-ratelimit-limit"], "3");
  }

  // 4th immediate request for Tenant A is throttled with 429 + Retry-After
  const limited = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      authorization: `Bearer ${tokenA}`,
      "idempotency-key": "rl-a-blocked",
    },
    payload: { serverName: "fs", toolName: "read" },
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().error, "RATE_LIMITED");
  assert.ok(Number(limited.headers["retry-after"]) >= 1);

  // Tenant B has its own bucket and is completely unaffected
  const tenantBRes = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      authorization: `Bearer ${tokenB}`,
      "idempotency-key": "rl-b-0",
    },
    payload: { serverName: "fs", toolName: "read" },
  });
  assert.equal(tenantBRes.statusCode, 201);

  // Wait > 250ms for 1 token to refill -> Tenant A succeeds again
  await delay(320);
  const recovered = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      authorization: `Bearer ${tokenA}`,
      "idempotency-key": "rl-a-recovered",
    },
    payload: { serverName: "fs", toolName: "read" },
  });
  assert.equal(recovered.statusCode, 201);
});
