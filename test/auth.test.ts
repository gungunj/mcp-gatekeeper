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

const config = loadConfig();
const mysqlPool = createMysqlPool(config.mysql);
const redisClient = createRedisClient(config.redisUrl);
const authService = new JwtAuthService(
  config.auth,
  new RedisTokenRevocationStore(redisClient, "mcp_gatekeeper:test:auth_revoked:"),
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

function createTestApp() {
  return buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository,
  });
}

async function cleanupTenant(tenantId: string): Promise<void> {
  await mysqlPool.execute("DELETE FROM approvals WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM mcp_jobs WHERE tenant_id = ?", [tenantId]);
}

test("POST /api/auth/token issues access + refresh pair and rejects refresh token on /api/jobs", async (t) => {
  const tenantId = `auth-t-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantId);
  });

  const tokenRes = await app.inject({
    method: "POST",
    url: "/api/auth/token",
    payload: { tenantId, subject: "agent-01" },
  });
  assert.equal(tokenRes.statusCode, 200);
  const pair = tokenRes.json();
  assert.equal(pair.tokenType, "Bearer");
  assert.ok(typeof pair.accessToken === "string" && pair.accessToken.length > 0);
  assert.ok(typeof pair.refreshToken === "string" && pair.refreshToken.length > 0);

  // Using refreshToken as Bearer access token must be rejected with WRONG_TOKEN_TYPE
  const wrongTypeRes = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      authorization: `Bearer ${pair.refreshToken}`,
      "idempotency-key": "auth-wrong-type",
    },
    payload: { serverName: "fs", toolName: "read" },
  });
  assert.equal(wrongTypeRes.statusCode, 401);
  assert.equal(wrongTypeRes.json().error, "WRONG_TOKEN_TYPE");

  // Valid accessToken succeeds
  const okRes = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      authorization: `Bearer ${pair.accessToken}`,
      "idempotency-key": "auth-ok-1",
    },
    payload: { serverName: "fs", toolName: "read" },
  });
  assert.equal(okRes.statusCode, 201);
  assert.equal(okRes.json().job.tenantId, tenantId);
});

test("POST /api/auth/refresh rotates refresh token and revokes the old one in Redis", async (t) => {
  const tenantId = `auth-t-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  t.after(() => app.close());

  const initialRes = await app.inject({
    method: "POST",
    url: "/api/auth/token",
    payload: { tenantId, subject: "agent-rotate" },
  });
  const initialPair = initialRes.json();

  // First refresh succeeds and returns a new token pair
  const refreshRes = await app.inject({
    method: "POST",
    url: "/api/auth/refresh",
    payload: { refreshToken: initialPair.refreshToken },
  });
  assert.equal(refreshRes.statusCode, 200);
  const rotatedPair = refreshRes.json();
  assert.notEqual(rotatedPair.refreshToken, initialPair.refreshToken);

  // Reusing the old refresh token is blocked by Redis blacklist
  const replayRes = await app.inject({
    method: "POST",
    url: "/api/auth/refresh",
    payload: { refreshToken: initialPair.refreshToken },
  });
  assert.equal(replayRes.statusCode, 401);
  assert.equal(replayRes.json().error, "TOKEN_REVOKED");
});

test("POST /api/auth/revoke immediately invalidates an active access token via Redis", async (t) => {
  const tenantId = `auth-t-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  t.after(() => app.close());

  const pair = (
    await app.inject({
      method: "POST",
      url: "/api/auth/token",
      payload: { tenantId, subject: "agent-revoke" },
    })
  ).json();

  const revokeRes = await app.inject({
    method: "POST",
    url: "/api/auth/revoke",
    headers: { authorization: `Bearer ${pair.accessToken}` },
    payload: { refreshToken: pair.refreshToken },
  });
  assert.equal(revokeRes.statusCode, 200);
  assert.equal(revokeRes.json().revoked, true);

  // Revoked access token is immediately rejected
  const blockedRes = await app.inject({
    method: "GET",
    url: `/api/jobs/${randomUUID()}`,
    headers: { authorization: `Bearer ${pair.accessToken}` },
  });
  assert.equal(blockedRes.statusCode, 401);
  assert.equal(blockedRes.json().error, "TOKEN_REVOKED");

  // Revoked refresh token is also rejected
  const blockedRefresh = await app.inject({
    method: "POST",
    url: "/api/auth/refresh",
    payload: { refreshToken: pair.refreshToken },
  });
  assert.equal(blockedRefresh.statusCode, 401);
  assert.equal(blockedRefresh.json().error, "TOKEN_REVOKED");
});

test("IDOR protection ignores spoofed X-Tenant-Id headers and enforces JWT tenant_id claim", async (t) => {
  const victimTenant = `victim-${randomUUID().slice(0, 8)}`;
  const attackerTenant = `attacker-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  t.after(async () => {
    await app.close();
    await cleanupTenant(victimTenant);
    await cleanupTenant(attackerTenant);
  });

  const victimPair = await authService.issueTokenPair({
    tenantId: victimTenant,
    subject: "victim-agent",
  });
  const attackerPair = await authService.issueTokenPair({
    tenantId: attackerTenant,
    subject: "attacker-agent",
  });

  const victimJobRes = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      authorization: `Bearer ${victimPair.accessToken}`,
      "idempotency-key": "victim-secret-job",
    },
    payload: { serverName: "db", toolName: "read_secret" },
  });
  assert.equal(victimJobRes.statusCode, 201);
  const victimJobId = victimJobRes.json().job.id;

  // Attacker sends their own valid JWT + spoofed X-Tenant-Id of victim -> must get 404
  const idorRead = await app.inject({
    method: "GET",
    url: `/api/jobs/${victimJobId}`,
    headers: {
      authorization: `Bearer ${attackerPair.accessToken}`,
      "x-tenant-id": victimTenant,
    },
  });
  assert.equal(idorRead.statusCode, 404);
});
