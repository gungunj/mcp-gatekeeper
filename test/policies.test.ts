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
import { InMemoryTokenRevocationStore } from "../src/lite/memory-adapters.js";
import { SqliteJobRepository } from "../src/lite/sqlite-repository.js";
import {
  UpstreamMcpRegistry,
  createBuiltinReadonlyServerConfig,
} from "../src/mcp/upstream.js";
import { ToolPolicyEngine } from "../src/policy/tool-policy.js";

const config = loadConfig();
const mysqlPool = createMysqlPool(config.mysql);
const redisClient = createRedisClient(config.redisUrl);
const authService = new JwtAuthService(
  config.auth,
  new RedisTokenRevocationStore(redisClient, "mcp_gatekeeper:test:pol_revoked:"),
);
const mysqlRepo = new MysqlJobRepository(mysqlPool);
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
  await mysqlPool.execute("DELETE FROM policy_rules WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM outbox_events WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM approvals WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM mcp_jobs WHERE tenant_id = ?", [tenantId]);
}

test("Dynamic policy CRUD hot-reloads on /mcp (block, ALLOW override, delete, and tenant isolation)", async (t) => {
  const tenantA = `pol-a-${randomUUID().slice(0, 8)}`;
  const tenantB = `pol-b-${randomUUID().slice(0, 8)}`;

  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository: mysqlRepo,
    upstreamRegistry,
    policyEngine: new ToolPolicyEngine(),
  });

  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantA);
    await cleanupTenant(tenantB);
  });

  const tokenA = (
    await authService.issueTokenPair({ tenantId: tenantA, subject: "admin-a", role: "admin" })
  ).accessToken;
  const tokenB = (
    await authService.issueTokenPair({ tenantId: tenantB, subject: "admin-b", role: "admin" })
  ).accessToken;

  // 1. Add hot-reload REQUIRE_APPROVAL rule for Tenant A on readonly-local:system_info
  const createRule = await app.inject({
    method: "POST",
    url: "/api/policies",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: {
      serverName: "readonly-local",
      toolPattern: "system_info",
      action: "REQUIRE_APPROVAL",
      policyRule: "freeze_sysinfo_for_audit",
    },
  });
  assert.equal(createRule.statusCode, 201);
  const blockRuleId = createRule.json().rule.id as string;

  // Tenant A's next /mcp call is immediately paused (zero restart!)
  const blockedCallA = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${tokenA}`,
      accept: "application/json",
      "idempotency-key": "pol-a-sysinfo-1",
      "x-mcp-wait-ms": "0",
    },
    payload: {
      jsonrpc: "2.0",
      id: "a1",
      method: "tools/call",
      params: { name: "readonly-local__system_info", arguments: {} },
    },
  });
  assert.equal(blockedCallA.statusCode, 202);
  assert.equal(blockedCallA.json().result._meta.status, "PENDING_APPROVAL");

  // Tenant B is unaffected -> goes straight to QUEUED
  const normalCallB = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${tokenB}`,
      accept: "application/json",
      "idempotency-key": "pol-b-sysinfo-1",
      "x-mcp-wait-ms": "0",
    },
    payload: {
      jsonrpc: "2.0",
      id: "b1",
      method: "tools/call",
      params: { name: "readonly-local__system_info", arguments: {} },
    },
  });
  assert.equal(normalCallB.statusCode, 202);
  assert.equal(normalCallB.json().result._meta.status, "QUEUED");

  // 2. Add ALLOW override for prod-db:write_safe_note (overrides default write_* rule)
  const allowRule = await app.inject({
    method: "POST",
    url: "/api/policies",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: {
      serverName: "prod-db",
      toolPattern: "write_safe_note",
      action: "ALLOW",
      policyRule: "safe_note_whitelist",
    },
  });
  assert.equal(allowRule.statusCode, 201);

  const allowedWriteA = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${tokenA}`,
      accept: "application/json",
      "idempotency-key": "pol-a-write-safe",
      "x-mcp-wait-ms": "0",
    },
    payload: {
      jsonrpc: "2.0",
      id: "a2",
      method: "tools/call",
      params: { name: "prod-db__write_safe_note", arguments: { note: "ok" } },
    },
  });
  assert.equal(allowedWriteA.statusCode, 202);
  assert.equal(allowedWriteA.json().result._meta.status, "QUEUED");

  // 3. Cross-tenant delete returns 404 (IDOR protection)
  const crossDelete = await app.inject({
    method: "DELETE",
    url: `/api/policies/${blockRuleId}`,
    headers: { authorization: `Bearer ${tokenB}` },
  });
  assert.equal(crossDelete.statusCode, 404);

  // 4. Tenant A deletes the custom block rule -> readonly-local:system_info unblocks immediately
  const delRes = await app.inject({
    method: "DELETE",
    url: `/api/policies/${blockRuleId}`,
    headers: { authorization: `Bearer ${tokenA}` },
  });
  assert.equal(delRes.statusCode, 200);
  assert.equal(delRes.json().deleted, true);

  const unblockedCallA = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${tokenA}`,
      accept: "application/json",
      "idempotency-key": "pol-a-sysinfo-2",
      "x-mcp-wait-ms": "0",
    },
    payload: {
      jsonrpc: "2.0",
      id: "a3",
      method: "tools/call",
      params: { name: "readonly-local__system_info", arguments: {} },
    },
  });
  assert.equal(unblockedCallA.statusCode, 202);
  assert.equal(unblockedCallA.json().result._meta.status, "QUEUED");
});

test("SQLite Lite mode supports dynamic policy upsert, listing, and deletion", async (t) => {
  const sqliteRepo = new SqliteJobRepository(":memory:");
  const liteAuth = new JwtAuthService(config.auth, new InMemoryTokenRevocationStore());
  const app = buildApp({
    pingMysql: () => sqliteRepo.ping(),
    pingRedis: async () => ({ ok: true, latencyMs: 0 }),
    authService: liteAuth,
    jobRepository: sqliteRepo,
  });

  t.after(async () => {
    await app.close();
    sqliteRepo.close();
  });

  const token = (
    await liteAuth.issueTokenPair({ tenantId: "lite-pol", subject: "dev", role: "admin" })
  ).accessToken;

  const created = await app.inject({
    method: "POST",
    url: "/api/policies",
    headers: { authorization: `Bearer ${token}` },
    payload: { serverName: "*", toolPattern: "send_*", action: "REQUIRE_APPROVAL" },
  });
  assert.equal(created.statusCode, 201);
  const ruleId = created.json().rule.id as string;

  const listed = await app.inject({
    method: "GET",
    url: "/api/policies",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json().rules.length, 1);
  assert.ok(listed.json().defaultRules.length >= 5);

  const deleted = await app.inject({
    method: "DELETE",
    url: `/api/policies/${ruleId}`,
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(deleted.statusCode, 200);
});
