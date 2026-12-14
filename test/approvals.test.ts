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
import { MysqlJobRepository } from "../src/jobs/repository.js";
import {
  UpstreamMcpRegistry,
  createBuiltinReadonlyServerConfig,
} from "../src/mcp/upstream.js";
import {
  OutboxWebhookDispatcher,
  computeWebhookSignature,
  type OutboxEventRecord,
} from "../src/outbox/dispatcher.js";
import { ToolPolicyEngine } from "../src/policy/tool-policy.js";
import { createMcpJobHandler } from "../src/worker/mcp-handler.js";
import { RedisJobWakeupNotifier, RedisJobWakeupSubscriber } from "../src/worker/wakeup.js";
import { JobWorker } from "../src/worker/worker.js";

const config = loadConfig();
const mysqlPool = createMysqlPool(config.mysql);
const redisClient = createRedisClient(config.redisUrl);
const authService = new JwtAuthService(
  config.auth,
  new RedisTokenRevocationStore(redisClient, "mcp_gatekeeper:test:approvals_revoked:"),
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
  await mysqlPool.execute("DELETE FROM outbox_events WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM approvals WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM mcp_jobs WHERE tenant_id = ?", [tenantId]);
}

async function waitForJobStatus(
  tenantId: string,
  jobId: string,
  expected: string,
  timeoutMs = 5_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await jobRepository.getById(tenantId, jobId);
    if (state?.job.status === expected) return state.job;
    await delay(30);
  }
  throw new Error(`Job ${jobId} did not reach ${expected} within ${timeoutMs}ms`);
}

test("ToolPolicyEngine pauses high-risk mutations and lets read-only tools pass", () => {
  const engine = new ToolPolicyEngine();
  assert.deepEqual(engine.evaluate("prod-db", "drop_table"), {
    requireApproval: true,
    policyRule: "high_risk_destructive",
  });
  assert.deepEqual(engine.evaluate("github", "create_pr"), {
    requireApproval: true,
    policyRule: "high_risk_mutation",
  });
  assert.deepEqual(engine.evaluate("readonly-local", "read_workspace_file"), {
    requireApproval: false,
    policyRule: null,
  });
});

test("Full headless approval loop: /mcp pauses -> Outbox Webhook -> REST approve -> Worker executes -> 409 on double decision", async (t) => {
  const tenantId = `appr-t-${randomUUID().slice(0, 8)}`;
  const otherTenant = `appr-other-${randomUUID().slice(0, 8)}`;
  const channel = `mcp_gatekeeper:test:appr_loop:${randomUUID().slice(0, 8)}`;
  const webhookSecret = "test-webhook-secret";

  const policyEngine = new ToolPolicyEngine([
    {
      serverName: "readonly-local",
      toolPattern: "echo_delayed",
      policyRule: "high_risk_demo",
    },
  ]);

  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository,
    upstreamRegistry,
    wakeupNotifier: new RedisJobWakeupNotifier(redisClient, channel),
    policyEngine,
  });

  const worker = new JobWorker({
    workerId: "worker-appr-e2e",
    repository: jobRepository,
    handler: createMcpJobHandler(upstreamRegistry),
    wakeupSubscriber: new RedisJobWakeupSubscriber(config.redisUrl, channel),
    pollIntervalMs: 10_000,
    tenantId,
  });

  const delivered: Array<{
    event: OutboxEventRecord;
    headers: Record<string, string>;
    rawBody: string;
  }> = [];

  const dispatcher = new OutboxWebhookDispatcher({
    pool: mysqlPool,
    signingSecret: webhookSecret,
    tenantId,
    deliver: async (event, headers, rawBody) => {
      delivered.push({ event, headers, rawBody });
    },
  });

  t.after(async () => {
    await worker.stop();
    await app.close();
    await cleanupTenant(tenantId);
  });

  await worker.start();
  const agentToken = (await authService.issueTokenPair({ tenantId, subject: "agent-1", role: "agent" }))
    .accessToken;
  const reviewerToken = (
    await authService.issueTokenPair({ tenantId, subject: "reviewer-alice", role: "approver" })
  ).accessToken;
  const otherToken = (
    await authService.issueTokenPair({
      tenantId: otherTenant,
      subject: "other-reviewer",
      role: "approver",
    })
  ).accessToken;

  // 1. High-risk MCP call pauses immediately with PENDING_APPROVAL and frozen queuedAt
  const callRes = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${agentToken}`,
      accept: "application/json",
      "idempotency-key": "appr-call-1",
    },
    payload: {
      jsonrpc: "2.0",
      id: "high-risk-1",
      method: "tools/call",
      params: {
        name: "readonly-local__echo_delayed",
        arguments: { message: "approved-payload", delayMs: 20 },
      },
    },
  });

  assert.equal(callRes.statusCode, 202);
  const meta = callRes.json().result._meta as {
    approvalRequired: boolean;
    jobId: string;
    approvalId: string;
    status: string;
  };
  assert.equal(meta.approvalRequired, true);
  assert.equal(meta.status, "PENDING_APPROVAL");
  assert.ok(typeof meta.approvalId === "string");

  const pausedJob = await jobRepository.getById(tenantId, meta.jobId);
  assert.equal(pausedJob?.job.status, "PENDING_APPROVAL");
  assert.equal(pausedJob?.job.queuedAt, null);

  // 2. Outbox dispatcher delivers approval.requested with valid HMAC signature
  assert.equal(await dispatcher.processOnce(), true);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0]!.event.eventType, "approval.requested");
  assert.equal(
    delivered[0]!.headers["x-gatekeeper-signature"],
    computeWebhookSignature(webhookSecret, delivered[0]!.rawBody),
  );

  // 3. List pending approvals (tenant-scoped) & block cross-tenant approval (IDOR)
  const listRes = await app.inject({
    method: "GET",
    url: "/api/approvals?status=PENDING",
    headers: { authorization: `Bearer ${reviewerToken}` },
  });
  assert.equal(listRes.statusCode, 200);
  assert.equal(listRes.json().approvals.length, 1);
  assert.equal(listRes.json().approvals[0].id, meta.approvalId);

  const crossTenantDecision = await app.inject({
    method: "POST",
    url: `/api/approvals/${meta.approvalId}/decision`,
    headers: { authorization: `Bearer ${otherToken}` },
    payload: { decision: "APPROVED" },
  });
  assert.equal(crossTenantDecision.statusCode, 404);

  // 4. Reviewer approves -> unfreezes queuedAt, wakes worker, executes real MCP tool
  const approveRes = await app.inject({
    method: "POST",
    url: `/api/approvals/${meta.approvalId}/decision`,
    headers: { authorization: `Bearer ${reviewerToken}` },
    payload: { decision: "APPROVED", reason: "Looks safe" },
  });
  assert.equal(approveRes.statusCode, 200);
  assert.equal(approveRes.json().approval.status, "APPROVED");
  assert.equal(approveRes.json().approval.decidedBy, "reviewer-alice");
  assert.ok(approveRes.json().job.queuedAt !== null);

  // 5. Double-click protection: second decision returns 409 Conflict
  const doubleDecision = await app.inject({
    method: "POST",
    url: `/api/approvals/${meta.approvalId}/decision`,
    headers: { authorization: `Bearer ${reviewerToken}` },
    payload: { decision: "REJECTED" },
  });
  assert.equal(doubleDecision.statusCode, 409);
  assert.equal(doubleDecision.json().error, "APPROVAL_ALREADY_DECIDED");

  // 6. Worker completes the newly unblocked job
  const completedJob = await waitForJobStatus(tenantId, meta.jobId, "SUCCEEDED");
  assert.match(completedJob.resultJson ?? "", /approved-payload/);
});

test("Rejected approval transitions job to REJECTED and worker never runs it", async (t) => {
  const tenantId = `appr-t-${randomUUID().slice(0, 8)}`;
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

  const reviewerToken = (
    await authService.issueTokenPair({ tenantId, subject: "sec-ops", role: "approver" })
  ).accessToken;

  const created = await jobRepository.createIdempotent({
    tenantId,
    idempotencyKey: "reject-me-1",
    serverName: "prod-db",
    toolName: "drop_table",
    arguments: { table: "users" },
    requireApproval: true,
    policyRule: "high_risk_destructive",
  });
  assert.ok(created.approval !== null);

  const rejectRes = await app.inject({
    method: "POST",
    url: `/api/approvals/${created.approval.id}/decision`,
    headers: { authorization: `Bearer ${reviewerToken}` },
    payload: { decision: "REJECTED", reason: "Too risky in prod" },
  });
  assert.equal(rejectRes.statusCode, 200);
  assert.equal(rejectRes.json().approval.status, "REJECTED");
  assert.equal(rejectRes.json().job.status, "REJECTED");
  assert.equal(rejectRes.json().job.errorMessage, "Too risky in prod");

  // Worker must not claim a rejected job
  const claimed = await jobRepository.claimNextJob({
    workerId: "worker-check",
    leaseMs: 5_000,
    tenantId,
  });
  assert.equal(claimed, null);
});

test("OutboxWebhookDispatcher retries transient failures and marks DELIVERED on recovery", async (t) => {
  const tenantId = `appr-t-${randomUUID().slice(0, 8)}`;
  t.after(() => cleanupTenant(tenantId));

  await jobRepository.createIdempotent({
    tenantId,
    idempotencyKey: "outbox-retry-1",
    serverName: "prod-db",
    toolName: "delete_records",
    arguments: { count: 10 },
    requireApproval: true,
    policyRule: "high_risk_destructive",
  });

  let attempts = 0;
  const dispatcher = new OutboxWebhookDispatcher({
    pool: mysqlPool,
    tenantId,
    baseRetryDelayMs: 50,
    deliver: async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("Simulated webhook 503");
      }
    },
  });

  // Attempt 1 fails -> stays PENDING with last_error recorded
  assert.equal(await dispatcher.processOnce(), true);
  assert.equal(attempts, 1);

  const [afterFirst] = await mysqlPool.query<mysql.RowDataPacket[]>(
    "SELECT status, attempt_count, last_error FROM outbox_events WHERE tenant_id = ?",
    [tenantId],
  );
  assert.equal(afterFirst[0]?.status, "PENDING");
  assert.equal(Number(afterFirst[0]?.attempt_count), 1);
  assert.match(String(afterFirst[0]?.last_error), /503/);

  // Wait past 50ms backoff -> attempt 2 succeeds -> DELIVERED
  await delay(80);
  assert.equal(await dispatcher.processOnce(), true);
  assert.equal(attempts, 2);

  const [afterSecond] = await mysqlPool.query<mysql.RowDataPacket[]>(
    "SELECT status, attempt_count, delivered_at FROM outbox_events WHERE tenant_id = ?",
    [tenantId],
  );
  assert.equal(afterSecond[0]?.status, "DELIVERED");
  assert.equal(Number(afterSecond[0]?.attempt_count), 2);
  assert.ok(afterSecond[0]?.delivered_at !== null);
});
