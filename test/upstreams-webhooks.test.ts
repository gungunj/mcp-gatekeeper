import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { JwtAuthService } from "../src/auth/jwt.js";
import { loadConfig } from "../src/config.js";
import { runMigrations } from "../src/db/migrate.js";
import { createMysqlPool, pingMysql } from "../src/db/mysql.js";
import { MysqlJobRepository } from "../src/jobs/repository.js";
import { InMemoryTokenRevocationStore } from "../src/lite/memory-adapters.js";
import {
  UpstreamMcpRegistry,
  createBuiltinReadonlyServerConfig,
} from "../src/mcp/upstream.js";
import {
  OutboxWebhookDispatcher,
  computeWebhookSignature,
  type OutboxEventRecord,
} from "../src/outbox/dispatcher.js";
import { formatWebhookPayload } from "../src/outbox/webhook-formatters.js";

const config = loadConfig();
const mysqlPool = createMysqlPool(config.mysql);
const jobRepository = new MysqlJobRepository(mysqlPool);
const authService = new JwtAuthService(config.auth, new InMemoryTokenRevocationStore());

test.before(async () => {
  await runMigrations(config.mysql);
});

test.after(async () => {
  await mysqlPool.end();
});

async function cleanupTenant(tenantId: string): Promise<void> {
  await mysqlPool.execute("DELETE FROM audit_logs WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM outbox_events WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM approvals WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM mcp_jobs WHERE tenant_id = ?", [tenantId]);
}

test("formatWebhookPayload produces valid Slack Block Kit, Feishu Card, and DingTalk Markdown payloads", () => {
  const sampleEvent: OutboxEventRecord = {
    id: "evt-1",
    tenantId: "tenant-ops",
    eventType: "approval.requested",
    aggregateId: "appr-123",
    payload: {
      approvalId: "appr-123",
      jobId: "job-456",
      serverName: "prod-db",
      toolName: "drop_table",
      policyRule: "high_risk_destructive",
      traceId: "trace-xyz",
    },
    status: "PENDING",
    attemptCount: 1,
    maxAttempts: 5,
    lastError: null,
  };

  assert.deepEqual(formatWebhookPayload("generic", sampleEvent), sampleEvent.payload);

  const slack = formatWebhookPayload("slack", sampleEvent) as {
    text: string;
    blocks: Array<{ type: string }>;
  };
  assert.match(slack.text, /prod-db__drop_table/);
  assert.equal(slack.blocks[0]?.type, "header");
  assert.equal(slack.blocks[1]?.type, "section");

  const feishu = formatWebhookPayload("feishu", sampleEvent) as {
    msg_type: string;
    card: { header: { template: string }; elements: Array<{ content: string }> };
  };
  assert.equal(feishu.msg_type, "interactive");
  assert.equal(feishu.card.header.template, "orange");
  assert.match(feishu.card.elements[0]!.content, /prod-db__drop_table/);

  const dingtalk = formatWebhookPayload("dingtalk", sampleEvent) as {
    msgtype: string;
    markdown: { title: string; text: string };
  };
  assert.equal(dingtalk.msgtype, "markdown");
  assert.match(dingtalk.markdown.text, /high_risk_destructive/);
});

test("OutboxWebhookDispatcher delivers Slack-formatted payload with valid HMAC signature", async (t) => {
  const tenantId = `wh-slack-${randomUUID().slice(0, 8)}`;
  t.after(() => cleanupTenant(tenantId));

  await jobRepository.createIdempotent({
    tenantId,
    idempotencyKey: "slack-1",
    serverName: "prod-db",
    toolName: "drop_table",
    arguments: { table: "old_logs" },
    requireApproval: true,
    policyRule: "high_risk_destructive",
  });

  const secret = "slack-hmac-secret";
  let capturedBody = "";
  let capturedSig = "";

  const dispatcher = new OutboxWebhookDispatcher({
    pool: mysqlPool,
    tenantId,
    webhookFormat: "slack",
    signingSecret: secret,
    deliver: async (_event, headers, rawBody) => {
      capturedBody = rawBody;
      capturedSig = headers["x-gatekeeper-signature"] ?? "";
    },
  });

  const processed = await dispatcher.processOnce();
  assert.equal(processed, true);
  assert.equal(capturedSig, computeWebhookSignature(secret, capturedBody));
  const parsed = JSON.parse(capturedBody) as { text: string; blocks: unknown[] };
  assert.match(parsed.text, /Approval Required/);
  assert.ok(Array.isArray(parsed.blocks));
});

test("Dynamic upstream management API enforces RBAC, probes live stdio MCP server, and writes audit logs", async (t) => {
  const tenantId = `up-${randomUUID().slice(0, 8)}`;
  const upstreamRegistry = new UpstreamMcpRegistry([]);
  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: async () => ({ ok: true, latencyMs: 0 }),
    authService,
    jobRepository,
    upstreamRegistry,
  });

  t.after(async () => {
    await app.close();
    await upstreamRegistry.closeAll();
    await cleanupTenant(tenantId);
  });

  const agentToken = (
    await authService.issueTokenPair({ tenantId, subject: "bot-1", role: "agent" })
  ).accessToken;
  const adminToken = (
    await authService.issueTokenPair({ tenantId, subject: "admin-1", role: "admin" })
  ).accessToken;

  const builtinCfg = createBuiltinReadonlyServerConfig("dyn-readonly");

  // 1. Agent is forbidden from registering upstreams (403)
  const denied = await app.inject({
    method: "POST",
    url: "/api/upstreams",
    headers: { authorization: `Bearer ${agentToken}` },
    payload: builtinCfg,
  });
  assert.equal(denied.statusCode, 403);

  // 2. Admin registers the stdio upstream dynamically
  const created = await app.inject({
    method: "POST",
    url: "/api/upstreams",
    headers: { authorization: `Bearer ${adminToken}` },
    payload: builtinCfg,
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().upstream.name, "dyn-readonly");

  // 3. Probe connects and discovers tools from the dynamically registered server
  const probe = await app.inject({
    method: "POST",
    url: "/api/upstreams/dyn-readonly/probe",
    headers: { authorization: `Bearer ${adminToken}` },
  });
  assert.equal(probe.statusCode, 200);
  assert.equal(probe.json().ok, true);
  assert.ok(probe.json().toolCount >= 3);

  // 4. List returns the server (now connected: true)
  const listed = await app.inject({
    method: "GET",
    url: "/api/upstreams",
    headers: { authorization: `Bearer ${agentToken}` },
  });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json().count, 1);
  assert.equal(listed.json().upstreams[0].connected, true);

  // 5. Admin deletes the upstream
  const deleted = await app.inject({
    method: "DELETE",
    url: "/api/upstreams/dyn-readonly",
    headers: { authorization: `Bearer ${adminToken}` },
  });
  assert.equal(deleted.statusCode, 200);
  assert.equal(deleted.json().deleted, true);

  // 6. Audit logs captured registration + unregistration
  const logs = await jobRepository.listAuditLogs(tenantId, { limit: 20 });
  const actions = logs.map((l) => l.action);
  assert.ok(actions.includes("upstream.registered"));
  assert.ok(actions.includes("upstream.unregistered"));
});
