import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { decodeJwt } from "jose";
import { buildApp } from "../src/app.js";
import { JwtAuthService } from "../src/auth/jwt.js";
import { RedisTokenRevocationStore } from "../src/auth/revocation.js";
import { loadConfig } from "../src/config.js";
import { runMigrations } from "../src/db/migrate.js";
import { createMysqlPool, pingMysql } from "../src/db/mysql.js";
import { createRedisClient, pingRedis } from "../src/db/redis.js";
import { MysqlJobRepository } from "../src/jobs/repository.js";

const config = loadConfig();
const TOKEN_ISSUE_API_KEY = config.auth.tokenIssueApiKey;
const mysqlPool = createMysqlPool(config.mysql);
const redisClient = createRedisClient(config.redisUrl);
const revocationKeyPrefix = "mcp_gatekeeper:test:auth_revoked:";
const authService = new JwtAuthService(
  config.auth,
  new RedisTokenRevocationStore(redisClient, revocationKeyPrefix),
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

type TestApp = ReturnType<typeof createTestApp>;

async function cleanupTenant(tenantId: string): Promise<void> {
  await mysqlPool.execute("DELETE FROM approvals WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM mcp_jobs WHERE tenant_id = ?", [tenantId]);
}

/** Mint a token pair through the gated endpoint using the configured bootstrap key. */
async function issuePair(app: TestApp, tenantId: string, subject: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/token",
    headers: { "x-api-key": TOKEN_ISSUE_API_KEY },
    payload: { tenantId, subject },
  });
  assert.equal(res.statusCode, 200, `token issuance failed: ${res.body}`);
  return res.json();
}

/** Build a same-length but guaranteed-different API key to exercise timingSafeEqual's mismatch path. */
function wrongApiKeySameLength(key: string): string {
  const first = key[0] === "x" ? "y" : "x";
  return first + key.slice(1);
}

test("POST /api/auth/token is gated by X-API-Key: missing/wrong -> 401, correct -> 200", async (t) => {
  const tenantId = `auth-t-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  t.after(() => app.close());

  const payload = { tenantId, subject: "agent-gate" };

  const missingRes = await app.inject({ method: "POST", url: "/api/auth/token", payload });
  assert.equal(missingRes.statusCode, 401);
  assert.equal(missingRes.json().error, "UNAUTHORIZED");
  assert.equal(missingRes.json().accessToken, undefined);

  const wrongSameLengthRes = await app.inject({
    method: "POST",
    url: "/api/auth/token",
    headers: { "x-api-key": wrongApiKeySameLength(TOKEN_ISSUE_API_KEY) },
    payload,
  });
  assert.equal(wrongSameLengthRes.statusCode, 401);
  assert.equal(wrongSameLengthRes.json().error, "UNAUTHORIZED");

  const wrongLengthRes = await app.inject({
    method: "POST",
    url: "/api/auth/token",
    headers: { "x-api-key": "short-key" },
    payload,
  });
  assert.equal(wrongLengthRes.statusCode, 401);
  assert.equal(wrongLengthRes.json().error, "UNAUTHORIZED");

  // The gate runs before body validation: unauthenticated callers do not get 400s.
  const malformedNoKeyRes = await app.inject({
    method: "POST",
    url: "/api/auth/token",
    payload: {},
  });
  assert.equal(malformedNoKeyRes.statusCode, 401);

  // Correct key still issues a pair, and token responses must not be cached.
  const okRes = await app.inject({
    method: "POST",
    url: "/api/auth/token",
    headers: { "x-api-key": TOKEN_ISSUE_API_KEY },
    payload,
  });
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.headers["cache-control"], "no-store");
  assert.equal(okRes.headers.pragma, "no-cache");
  const pair = okRes.json();
  assert.equal(pair.tokenType, "Bearer");
  assert.ok(typeof pair.accessToken === "string" && pair.accessToken.length > 0);
  assert.ok(typeof pair.refreshToken === "string" && pair.refreshToken.length > 0);
});

test("POST /api/auth/token issues access + refresh pair and rejects refresh token on /api/jobs", async (t) => {
  const tenantId = `auth-t-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantId);
  });

  const pair = await issuePair(app, tenantId, "agent-01");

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

  const initialPair = await issuePair(app, tenantId, "agent-rotate");

  // First refresh succeeds and returns a new token pair
  const refreshRes = await app.inject({
    method: "POST",
    url: "/api/auth/refresh",
    payload: { refreshToken: initialPair.refreshToken },
  });
  assert.equal(refreshRes.statusCode, 200);
  assert.equal(refreshRes.headers["cache-control"], "no-store");
  assert.equal(refreshRes.headers.pragma, "no-cache");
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

test("concurrent refresh with the same token succeeds exactly once (atomic NX consumption)", async (t) => {
  const tenantId = `auth-t-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  t.after(() => app.close());

  const pair = await issuePair(app, tenantId, "agent-concurrent-refresh");

  // Fire two refreshes for the same refresh token at once: the old
  // verify-then-revoke flow could let both succeed; SET NX must allow only one.
  const [first, second] = await Promise.all([
    app.inject({
      method: "POST",
      url: "/api/auth/refresh",
      payload: { refreshToken: pair.refreshToken },
    }),
    app.inject({
      method: "POST",
      url: "/api/auth/refresh",
      payload: { refreshToken: pair.refreshToken },
    }),
  ]);

  const statuses = [first.statusCode, second.statusCode].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 401]);

  const winner = first.statusCode === 200 ? first : second;
  const loser = first.statusCode === 200 ? second : first;
  assert.equal(loser.json().error, "TOKEN_REVOKED");
  assert.equal(winner.headers["cache-control"], "no-store");

  const rotatedPair = winner.json();
  assert.notEqual(rotatedPair.refreshToken, pair.refreshToken);

  // The winner's rotated token remains usable; the consumed token never is.
  const followUpRes = await app.inject({
    method: "POST",
    url: "/api/auth/refresh",
    payload: { refreshToken: rotatedPair.refreshToken },
  });
  assert.equal(followUpRes.statusCode, 200);

  const replayRes = await app.inject({
    method: "POST",
    url: "/api/auth/refresh",
    payload: { refreshToken: pair.refreshToken },
  });
  assert.equal(replayRes.statusCode, 401);
  assert.equal(replayRes.json().error, "TOKEN_REVOKED");
});

test("POST /api/auth/revoke immediately invalidates an active access token via Redis", async (t) => {
  const tenantId = `auth-t-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  t.after(() => app.close());

  const pair = await issuePair(app, tenantId, "agent-revoke");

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

test("revoked access token jti is in the Redis blacklist with a TTL bounded by the access TTL", async (t) => {
  const tenantId = `auth-t-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  t.after(() => app.close());

  const pair = await issuePair(app, tenantId, "agent-revoke-ttl");
  const claims = decodeJwt(pair.accessToken);
  const jti = claims.jti;
  assert.ok(typeof jti === "string" && jti.length > 0);

  const revokeRes = await app.inject({
    method: "POST",
    url: "/api/auth/revoke",
    headers: { authorization: `Bearer ${pair.accessToken}` },
  });
  assert.equal(revokeRes.statusCode, 200);

  if (redisClient.status === "wait") {
    await redisClient.connect();
  }
  const blacklistKey = `${revocationKeyPrefix}${jti}`;
  assert.equal(await redisClient.exists(blacklistKey), 1, "expected revoked jti key in Redis");

  const ttl = await redisClient.ttl(blacklistKey);
  assert.ok(
    ttl >= 1 && ttl <= config.auth.accessTokenTtlSec,
    `expected TTL in 1..${config.auth.accessTokenTtlSec}s, got ${ttl}`,
  );

  // ...and the blacklisted token is actually enforced by the auth middleware.
  const blockedRes = await app.inject({
    method: "GET",
    url: `/api/jobs/${randomUUID()}`,
    headers: { authorization: `Bearer ${pair.accessToken}` },
  });
  assert.equal(blockedRes.statusCode, 401);
  assert.equal(blockedRes.json().error, "TOKEN_REVOKED");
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
