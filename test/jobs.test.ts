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
  new RedisTokenRevocationStore(redisClient, "mcp_gatekeeper:test:jobs_revoked:"),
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

async function authHeaderFor(tenantId: string): Promise<Record<string, string>> {
  const pair = await authService.issueTokenPair({ tenantId, subject: "test-agent" });
  return { authorization: `Bearer ${pair.accessToken}` };
}

async function cleanupTenant(tenantId: string): Promise<void> {
  await mysqlPool.execute("DELETE FROM approvals WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM mcp_jobs WHERE tenant_id = ?", [tenantId]);
}

test("POST /api/jobs creates a QUEUED job and GET /api/jobs/:id retrieves it", async (t) => {
  const tenantId = `tenant-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  const auth = await authHeaderFor(tenantId);
  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantId);
  });

  const createRes = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      ...auth,
      "idempotency-key": "req-001",
      "x-trace-id": "trace-abc",
    },
    payload: {
      serverName: "fs-readonly",
      toolName: "read_file",
      arguments: { path: "/etc/hosts", encoding: "utf8" },
    },
  });

  assert.equal(createRes.statusCode, 201);
  const createdBody = createRes.json();
  assert.equal(createdBody.created, true);
  assert.equal(createdBody.job.tenantId, tenantId);
  assert.equal(createdBody.job.status, "QUEUED");
  assert.equal(createdBody.job.traceId, "trace-abc");
  assert.ok(createdBody.job.queuedAt !== null);
  assert.equal(createdBody.approval, null);

  const getRes = await app.inject({
    method: "GET",
    url: `/api/jobs/${createdBody.job.id}`,
    headers: auth,
  });

  assert.equal(getRes.statusCode, 200);
  const fetched = getRes.json();
  assert.equal(fetched.job.id, createdBody.job.id);
  assert.deepEqual(fetched.job.arguments, { path: "/etc/hosts", encoding: "utf8" });
});

test("POST /api/jobs is idempotent for same key + equivalent payload and returns 409 on payload diff", async (t) => {
  const tenantId = `tenant-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  const auth = await authHeaderFor(tenantId);
  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantId);
  });

  const firstRes = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      ...auth,
      "idempotency-key": "req-dup-001",
    },
    payload: {
      serverName: "github",
      toolName: "list_prs",
      arguments: { repo: "mcp-gatekeeper", state: "open" },
    },
  });
  assert.equal(firstRes.statusCode, 201);
  const firstBody = firstRes.json();

  // Reordered keys should hit idempotency cleanly (200 OK)
  const retryRes = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      ...auth,
      "idempotency-key": "req-dup-001",
    },
    payload: {
      serverName: "github",
      toolName: "list_prs",
      arguments: { state: "open", repo: "mcp-gatekeeper" },
    },
  });
  assert.equal(retryRes.statusCode, 200);
  const retryBody = retryRes.json();
  assert.equal(retryBody.created, false);
  assert.equal(retryBody.job.id, firstBody.job.id);

  // Modified arguments with the same idempotency key must fail with 409
  const conflictRes = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      ...auth,
      "idempotency-key": "req-dup-001",
    },
    payload: {
      serverName: "github",
      toolName: "list_prs",
      arguments: { repo: "mcp-gatekeeper", state: "closed" },
    },
  });
  assert.equal(conflictRes.statusCode, 409);
  const conflictBody = conflictRes.json();
  assert.equal(conflictBody.error, "IDEMPOTENCY_CONFLICT");
  assert.equal(conflictBody.existingJobId, firstBody.job.id);
});

test("POST /api/jobs handles concurrent identical submissions with exactly one created row", async (t) => {
  const tenantId = `tenant-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  const auth = await authHeaderFor(tenantId);
  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantId);
  });

  const responses = await Promise.all(
    Array.from({ length: 5 }, () =>
      app.inject({
        method: "POST",
        url: "/api/jobs",
        headers: {
          ...auth,
          "idempotency-key": "req-concurrent-001",
        },
        payload: {
          serverName: "db-readonly",
          toolName: "query_stats",
          arguments: { table: "orders" },
        },
      }),
    ),
  );

  const statusCodes = responses.map((r) => r.statusCode).sort();
  assert.deepEqual(statusCodes, [200, 200, 200, 200, 201]);

  const jobIds = new Set(responses.map((r) => r.json().job.id));
  assert.equal(jobIds.size, 1);
});

test("POST /api/jobs with requireApproval=true creates PENDING_APPROVAL job and PENDING approval atomically", async (t) => {
  const tenantId = `tenant-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  const auth = await authHeaderFor(tenantId);
  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantId);
  });

  const res = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      ...auth,
      "idempotency-key": "req-approval-001",
    },
    payload: {
      serverName: "prod-db",
      toolName: "drop_table",
      arguments: { table: "temp_logs" },
      requireApproval: true,
      policyRule: "destructive_ddl",
    },
  });

  assert.equal(res.statusCode, 201);
  const body = res.json();
  assert.equal(body.created, true);
  assert.equal(body.job.status, "PENDING_APPROVAL");
  assert.equal(body.job.queuedAt, null);
  assert.ok(body.approval !== null);
  assert.equal(body.approval.jobId, body.job.id);
  assert.equal(body.approval.status, "PENDING");
  assert.equal(body.approval.policyRule, "destructive_ddl");
});

test("Tenant isolation prevents cross-tenant job reads and scopes idempotency keys per tenant", async (t) => {
  const tenantA = `tenant-a-${randomUUID().slice(0, 8)}`;
  const tenantB = `tenant-b-${randomUUID().slice(0, 8)}`;
  const app = createTestApp();
  const authA = await authHeaderFor(tenantA);
  const authB = await authHeaderFor(tenantB);
  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantA);
    await cleanupTenant(tenantB);
  });

  const resA = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      ...authA,
      "idempotency-key": "shared-key",
    },
    payload: {
      serverName: "github",
      toolName: "get_repo",
      arguments: { name: "a" },
    },
  });
  assert.equal(resA.statusCode, 201);
  const jobAId = resA.json().job.id;

  // Tenant B cannot read Tenant A's job
  const crossRead = await app.inject({
    method: "GET",
    url: `/api/jobs/${jobAId}`,
    headers: authB,
  });
  assert.equal(crossRead.statusCode, 404);

  // Tenant B can independently use the same Idempotency-Key
  const resB = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      ...authB,
      "idempotency-key": "shared-key",
    },
    payload: {
      serverName: "github",
      toolName: "get_repo",
      arguments: { name: "b" },
    },
  });
  assert.equal(resB.statusCode, 201);
  assert.notEqual(resB.json().job.id, jobAId);
});

test("POST /api/jobs rejects unauthenticated requests with 401 and invalid bodies with 400", async (t) => {
  const app = createTestApp();
  const auth = await authHeaderFor("t1");
  t.after(() => app.close());

  const missingAuth = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: { "idempotency-key": "k1" },
    payload: { serverName: "s", toolName: "t" },
  });
  assert.equal(missingAuth.statusCode, 401);

  const missingKey = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: auth,
    payload: { serverName: "s", toolName: "t" },
  });
  assert.equal(missingKey.statusCode, 400);

  const invalidArgs = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: { ...auth, "idempotency-key": "k1" },
    payload: { serverName: "s", toolName: "t", arguments: ["not-an-object"] },
  });
  assert.equal(invalidArgs.statusCode, 400);
});
