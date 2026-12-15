import assert from "node:assert/strict";
import test from "node:test";
import { SqliteJobRepository } from "../src/lite/sqlite-repository.js";
import {
  OutboxWebhookDispatcher,
  computeWebhookSignature,
} from "../src/outbox/dispatcher.js";

test("SQLite Lite Mode OutboxWebhookDispatcher delivers Feishu approval card with HMAC signature", async (t) => {
  const repo = new SqliteJobRepository(":memory:");
  t.after(() => repo.close());

  await repo.createIdempotent({
    tenantId: "lite-wh-t1",
    idempotencyKey: "wh-job-1",
    serverName: "prod-db",
    toolName: "drop_table",
    arguments: { table: "legacy_sessions" },
    traceId: "trace-lite-001",
    requireApproval: true,
    policyRule: "high_risk_destructive",
  });

  const secret = "lite-mode-hmac-secret";
  let capturedBody = "";
  let capturedHeaders: Record<string, string> = {};

  const dispatcher = new OutboxWebhookDispatcher({
    store: repo.asOutboxStore(),
    tenantId: "lite-wh-t1",
    webhookFormat: "feishu",
    signingSecret: secret,
    deliver: async (_event, headers, rawBody) => {
      capturedHeaders = headers;
      capturedBody = rawBody;
    },
  });

  assert.equal(await dispatcher.processOnce(), true);
  assert.equal(await dispatcher.processOnce(), false);

  assert.equal(capturedHeaders["x-gatekeeper-event"], "approval.requested");
  assert.equal(capturedHeaders["x-gatekeeper-tenant"], "lite-wh-t1");
  assert.equal(capturedHeaders["x-trace-id"], "trace-lite-001");
  assert.equal(
    capturedHeaders["x-gatekeeper-signature"],
    computeWebhookSignature(secret, capturedBody),
  );

  const card = JSON.parse(capturedBody) as {
    msg_type: string;
    card: { header: { template: string }; elements: Array<{ content: string }> };
  };
  assert.equal(card.msg_type, "interactive");
  assert.equal(card.card.header.template, "orange");
  assert.match(card.card.elements[0]!.content, /prod-db__drop_table/);

  const metrics = await repo.getTenantMetrics("lite-wh-t1");
  assert.equal(metrics.outboxByStatus.DELIVERED, 1);
  assert.equal(metrics.outboxByStatus.PENDING ?? 0, 0);
});

test("SQLite OutboxWebhookDispatcher retries transient failures and marks permanent failures as FAILED", async (t) => {
  const repo = new SqliteJobRepository(":memory:");
  t.after(() => repo.close());

  await repo.createIdempotent({
    tenantId: "lite-retry-t1",
    idempotencyKey: "wh-retry-1",
    serverName: "k8s",
    toolName: "deploy_service",
    arguments: { service: "api" },
    requireApproval: true,
    policyRule: "high_risk_deploy",
  });

  let attempts = 0;
  const retryDispatcher = new OutboxWebhookDispatcher({
    store: repo.asOutboxStore(),
    tenantId: "lite-retry-t1",
    baseRetryDelayMs: 0,
    deliver: async () => {
      attempts++;
      if (attempts === 1) {
        throw new Error("Transient 503");
      }
    },
  });

  // Attempt 1 fails -> rescheduled as PENDING (delay=0ms)
  assert.equal(await retryDispatcher.processOnce(), true);
  let metrics = await repo.getTenantMetrics("lite-retry-t1");
  assert.equal(metrics.outboxByStatus.PENDING, 1);

  // Attempt 2 succeeds -> DELIVERED
  assert.equal(await retryDispatcher.processOnce(), true);
  metrics = await repo.getTenantMetrics("lite-retry-t1");
  assert.equal(metrics.outboxByStatus.DELIVERED, 1);
  assert.equal(attempts, 2);

  // Exhaust all 5 attempts on a second event -> FAILED
  await repo.createIdempotent({
    tenantId: "lite-retry-t1",
    idempotencyKey: "wh-fail-2",
    serverName: "k8s",
    toolName: "delete_namespace",
    arguments: { ns: "prod" },
    requireApproval: true,
    policyRule: "high_risk_delete",
  });

  const failDispatcher = new OutboxWebhookDispatcher({
    store: repo.asOutboxStore(),
    tenantId: "lite-retry-t1",
    baseRetryDelayMs: 0,
    deliver: async () => {
      throw new Error("Permanent 500");
    },
  });

  for (let i = 0; i < 5; i++) {
    assert.equal(await failDispatcher.processOnce(), true);
  }
  assert.equal(await failDispatcher.processOnce(), false);

  metrics = await repo.getTenantMetrics("lite-retry-t1");
  assert.equal(metrics.outboxByStatus.FAILED, 1);
});
