import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type mysql from "mysql2/promise";
import { buildApp } from "../src/app.js";
import { JwtAuthService } from "../src/auth/jwt.js";
import { RedisTokenRevocationStore } from "../src/auth/revocation.js";
import { loadConfig } from "../src/config.js";
import { runMigrations } from "../src/db/migrate.js";
import { createMysqlPool, pingMysql } from "../src/db/mysql.js";
import { createRedisClient, pingRedis } from "../src/db/redis.js";
import { ApprovalAlreadyDecidedError, MysqlJobRepository } from "../src/jobs/repository.js";
import { SqliteJobRepository } from "../src/lite/sqlite-repository.js";
import { ApprovalExpirySweeper } from "../src/worker/approval-expiry.js";

const config = loadConfig();
const mysqlPool = createMysqlPool(config.mysql);
const redisClient = createRedisClient(config.redisUrl);
const authService = new JwtAuthService(
  config.auth,
  new RedisTokenRevocationStore(redisClient, "mcp_gatekeeper:test:exp_revoked:"),
);
const mysqlRepo = new MysqlJobRepository(mysqlPool);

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

test("MySQL ApprovalExpirySweeper expires overdue approvals, cancels jobs, and writes approval.expired outbox event", async (t) => {
  const tenantId = `exp-t-${randomUUID().slice(0, 8)}`;
  t.after(() => cleanupTenant(tenantId));

  const created = await mysqlRepo.createIdempotent({
    tenantId,
    idempotencyKey: "exp-mysql-1",
    serverName: "prod-db",
    toolName: "drop_table",
    arguments: { table: "old_logs" },
    requireApproval: true,
    policyRule: "high_risk_destructive",
    approvalTtlMs: 80,
  });
  assert.ok(created.approval?.expiresAt !== null);

  await delay(140);

  const sweeper = new ApprovalExpirySweeper({ repository: mysqlRepo });
  const expiredCount = await sweeper.sweepOnce();
  assert.ok(expiredCount >= 1);

  const state = await mysqlRepo.getById(tenantId, created.job.id);
  assert.equal(state?.approval?.status, "EXPIRED");
  assert.equal(state?.approval?.decidedBy, "system:expiry");
  assert.equal(state?.job.status, "CANCELLED");

  // Worker must never claim a cancelled job
  const claimed = await mysqlRepo.claimNextJob({
    workerId: "w-exp",
    leaseMs: 5_000,
    tenantId,
  });
  assert.equal(claimed, null);

  // Outbox recorded approval.expired event
  const [outboxRows] = await mysqlPool.query<mysql.RowDataPacket[]>(
    `SELECT event_type FROM outbox_events WHERE tenant_id = ? AND event_type = 'approval.expired'`,
    [tenantId],
  );
  assert.equal(outboxRows.length, 1);
});

test("MySQL POST /api/approvals/:id/decision blocks late approval inline with 409 EXPIRED even before sweeper runs", async (t) => {
  const tenantId = `exp-t-${randomUUID().slice(0, 8)}`;
  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository: mysqlRepo,
  });
  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantId);
  });

  const created = await mysqlRepo.createIdempotent({
    tenantId,
    idempotencyKey: "exp-inline-1",
    serverName: "prod-db",
    toolName: "delete_records",
    arguments: { all: true },
    requireApproval: true,
    policyRule: "high_risk_destructive",
    approvalTtlMs: 80,
  });

  await delay(140);

  const token = (
    await authService.issueTokenPair({ tenantId, subject: "late-reviewer", role: "approver" })
  ).accessToken;

  const lateApprove = await app.inject({
    method: "POST",
    url: `/api/approvals/${created.approval!.id}/decision`,
    headers: { authorization: `Bearer ${token}` },
    payload: { decision: "APPROVED", reason: "Oops, approving 3 days late" },
  });

  assert.equal(lateApprove.statusCode, 409);
  assert.equal(lateApprove.json().error, "APPROVAL_ALREADY_DECIDED");
  assert.equal(lateApprove.json().currentStatus, "EXPIRED");

  const finalState = await mysqlRepo.getById(tenantId, created.job.id);
  assert.equal(finalState?.approval?.status, "EXPIRED");
  assert.equal(finalState?.job.status, "CANCELLED");
});

test("SQLite Lite mode supports both background sweeper expiry and inline lazy expiry guard", async (t) => {
  const sqliteRepo = new SqliteJobRepository(":memory:");
  t.after(() => sqliteRepo.close());

  // 1. Background sweeper expiry
  const a = await sqliteRepo.createIdempotent({
    tenantId: "lite-exp",
    idempotencyKey: "lite-exp-1",
    serverName: "prod-db",
    toolName: "drop_table",
    arguments: {},
    requireApproval: true,
    policyRule: "high_risk_destructive",
    approvalTtlMs: 60,
  });

  // 2. Inline lazy expiry on late decision
  const b = await sqliteRepo.createIdempotent({
    tenantId: "lite-exp",
    idempotencyKey: "lite-exp-2",
    serverName: "prod-db",
    toolName: "delete_all",
    arguments: {},
    requireApproval: true,
    policyRule: "high_risk_destructive",
    approvalTtlMs: 60,
  });

  await delay(110);

  await assert.rejects(
    () =>
      sqliteRepo.decideApproval({
        tenantId: "lite-exp",
        approvalId: b.approval!.id,
        decision: "APPROVED",
        decidedBy: "late-reviewer",
      }),
    (err: unknown) => err instanceof ApprovalAlreadyDecidedError && err.currentStatus === "EXPIRED",
  );

  const expiredBySweeper = await sqliteRepo.expirePendingApprovals(10);
  assert.equal(expiredBySweeper, 1);

  const stateA = await sqliteRepo.getById("lite-exp", a.job.id);
  const stateB = await sqliteRepo.getById("lite-exp", b.job.id);
  assert.equal(stateA?.approval?.status, "EXPIRED");
  assert.equal(stateA?.job.status, "CANCELLED");
  assert.equal(stateB?.approval?.status, "EXPIRED");
  assert.equal(stateB?.job.status, "CANCELLED");
});
