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
import { CircuitBreakerRegistry } from "../src/resilience/circuit-breaker.js";

const config = loadConfig();
const mysqlPool = createMysqlPool(config.mysql);
const redisClient = createRedisClient(config.redisUrl);
const authService = new JwtAuthService(
  config.auth,
  new RedisTokenRevocationStore(redisClient, "mcp_gatekeeper:test:metrics_revoked:"),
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

test("GET /api/metrics returns tenant-isolated job/approval/outbox counts and circuit breaker state", async (t) => {
  const tenantA = `met-a-${randomUUID().slice(0, 8)}`;
  const tenantB = `met-b-${randomUUID().slice(0, 8)}`;
  const breakers = new CircuitBreakerRegistry({ failureThreshold: 2 });
  breakers.get("readonly-local");

  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository,
    circuitBreakers: breakers,
  });

  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantA);
    await cleanupTenant(tenantB);
  });

  // Unauthenticated request is rejected
  const unauth = await app.inject({ method: "GET", url: "/api/metrics" });
  assert.equal(unauth.statusCode, 401);

  await jobRepository.createIdempotent({
    tenantId: tenantA,
    idempotencyKey: "m-1",
    serverName: "readonly-local",
    toolName: "system_info",
    arguments: {},
  });
  await jobRepository.createIdempotent({
    tenantId: tenantA,
    idempotencyKey: "m-2",
    serverName: "prod-db",
    toolName: "drop_table",
    arguments: { table: "tmp" },
    requireApproval: true,
    policyRule: "high_risk_destructive",
  });

  const tokenA = (await authService.issueTokenPair({ tenantId: tenantA, subject: "ops-a" }))
    .accessToken;
  const tokenB = (await authService.issueTokenPair({ tenantId: tenantB, subject: "ops-b" }))
    .accessToken;

  const resA = await app.inject({
    method: "GET",
    url: "/api/metrics",
    headers: { authorization: `Bearer ${tokenA}` },
  });
  assert.equal(resA.statusCode, 200);
  const bodyA = resA.json();
  assert.equal(bodyA.tenantId, tenantA);
  assert.equal(bodyA.jobsByStatus.QUEUED, 1);
  assert.equal(bodyA.jobsByStatus.PENDING_APPROVAL, 1);
  assert.equal(bodyA.approvalsByStatus.PENDING, 1);
  assert.equal(bodyA.outboxByStatus.PENDING, 1);
  assert.equal(bodyA.recentJobs.length, 2);
  assert.equal(bodyA.circuitBreakers["readonly-local"].state, "CLOSED");

  // Tenant B sees zero jobs from Tenant A
  const resB = await app.inject({
    method: "GET",
    url: "/api/metrics",
    headers: { authorization: `Bearer ${tokenB}` },
  });
  assert.equal(resB.statusCode, 200);
  assert.deepEqual(resB.json().jobsByStatus, {});
  assert.equal(resB.json().recentJobs.length, 0);
});

test("GET /dashboard serves the multi-tab interactive console UI", async (t) => {
  const app = buildApp({
    pingMysql: async () => ({ ok: true, latencyMs: 1 }),
    pingRedis: async () => ({ ok: true, latencyMs: 1 }),
  });
  t.after(() => app.close());

  const res = await app.inject({ method: "GET", url: "/dashboard" });
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers["content-type"]), /text\/html/);
  assert.match(res.body, /MCP-Gatekeeper Dashboard/);
  assert.match(res.body, /MCP Playground/);
  assert.match(res.body, /FTS5 Line-Level Artifact Search/);
  assert.match(res.body, /Immutable Audit Log/);
  assert.match(res.body, /\/api\/events\/stream/);
});

test("GET /api/events/stream enforces JWT auth and emits tenant-isolated SSE snapshot", async (t) => {
  const tenantId = `sse-${randomUUID().slice(0, 8)}`;
  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository,
  });

  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantId);
  });

  const unauth = await app.inject({ method: "GET", url: "/api/events/stream?once=1" });
  assert.equal(unauth.statusCode, 401);

  const token = (await authService.issueTokenPair({ tenantId, subject: "ops-sse" })).accessToken;
  const res = await app.inject({
    method: "GET",
    url: "/api/events/stream?once=1",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers["content-type"]), /text\/event-stream/);
  assert.match(res.body, /event: snapshot/);
  assert.match(res.body, new RegExp(`"tenantId":"${tenantId}"`));
});
