import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { JwtAuthService } from "../src/auth/jwt.js";
import { loadConfig } from "../src/config.js";
import { InMemoryTokenRevocationStore } from "../src/lite/memory-adapters.js";
import { SqliteJobRepository } from "../src/lite/sqlite-repository.js";
import {
  UpstreamMcpRegistry,
  createBuiltinReadonlyServerConfig,
} from "../src/mcp/upstream.js";
import { ToolPolicyEngine } from "../src/policy/tool-policy.js";

test("RBAC prevents agent self-approval and policy tampering while recording full tenant-isolated audit trail", async (t) => {
  const config = loadConfig();
  const sqliteRepo = new SqliteJobRepository(":memory:");
  const authService = new JwtAuthService(config.auth, new InMemoryTokenRevocationStore());
  const upstreamRegistry = new UpstreamMcpRegistry([
    createBuiltinReadonlyServerConfig("readonly-local", process.cwd()),
  ]);

  const app = buildApp({
    pingMysql: () => sqliteRepo.ping(),
    pingRedis: async () => ({ ok: true, latencyMs: 0 }),
    authService,
    jobRepository: sqliteRepo,
    upstreamRegistry,
    policyEngine: new ToolPolicyEngine(),
  });

  t.after(async () => {
    await upstreamRegistry.closeAll();
    await app.close();
    sqliteRepo.close();
  });

  // 1. Default token minting issues least-privilege "agent" role
  const agentPairRes = await app.inject({
    method: "POST",
    url: "/api/auth/token",
    headers: { "x-api-key": config.auth.tokenIssueApiKey },
    payload: { tenantId: "rbac-t1", subject: "coding-agent" },
  });
  assert.equal(agentPairRes.statusCode, 200);
  assert.equal(agentPairRes.json().role, "agent");
  const agentToken = agentPairRes.json().accessToken as string;

  const approverPair = await authService.issueTokenPair({
    tenantId: "rbac-t1",
    subject: "sec-approver",
    role: "approver",
  });
  const adminPair = await authService.issueTokenPair({
    tenantId: "rbac-t1",
    subject: "tenant-admin",
    role: "admin",
  });
  const otherAdminPair = await authService.issueTokenPair({
    tenantId: "rbac-t2",
    subject: "other-admin",
    role: "admin",
  });

  // Refresh rotation preserves role claim
  const rotatedApprover = await authService.refreshTokenPair(approverPair.refreshToken);
  assert.equal(rotatedApprover.role, "approver");

  // 2. Agent calls high-risk tool -> PAUSED (PENDING_APPROVAL)
  const highRisk = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${agentToken}`,
      accept: "application/json",
      "idempotency-key": "rbac-drop-1",
    },
    payload: {
      jsonrpc: "2.0",
      id: "1",
      method: "tools/call",
      params: { name: "prod-db__drop_table", arguments: { table: "users" } },
    },
  });
  assert.equal(highRisk.statusCode, 202);
  const approvalId = highRisk.json().result._meta.approvalId as string;

  // 3. Agent attempts to self-approve -> 403 FORBIDDEN (and logged to audit_logs!)
  const selfApprove = await app.inject({
    method: "POST",
    url: `/api/approvals/${approvalId}/decision`,
    headers: { authorization: `Bearer ${agentToken}` },
    payload: { decision: "APPROVED", reason: "Trust me" },
  });
  assert.equal(selfApprove.statusCode, 403);
  assert.equal(selfApprove.json().error, "FORBIDDEN");

  // Agent also cannot mutate policies or read audit logs
  const agentPolicy = await app.inject({
    method: "POST",
    url: "/api/policies",
    headers: { authorization: `Bearer ${agentToken}` },
    payload: { serverName: "prod-db", toolPattern: "drop_*", action: "ALLOW" },
  });
  assert.equal(agentPolicy.statusCode, 403);

  const agentAudit = await app.inject({
    method: "GET",
    url: "/api/audit-logs",
    headers: { authorization: `Bearer ${agentToken}` },
  });
  assert.equal(agentAudit.statusCode, 403);

  // 4. Approver can reject the approval (200), but still cannot mutate policies (403)
  const approverReject = await app.inject({
    method: "POST",
    url: `/api/approvals/${approvalId}/decision`,
    headers: { authorization: `Bearer ${rotatedApprover.accessToken}` },
    payload: { decision: "REJECTED", reason: "Not allowed in prod" },
  });
  assert.equal(approverReject.statusCode, 200);

  const approverPolicy = await app.inject({
    method: "POST",
    url: "/api/policies",
    headers: { authorization: `Bearer ${rotatedApprover.accessToken}` },
    payload: { serverName: "*", toolPattern: "send_*", action: "REQUIRE_APPROVAL" },
  });
  assert.equal(approverPolicy.statusCode, 403);

  // 5. Admin can mutate policies (201) and inspect full tenant audit log
  const adminPolicy = await app.inject({
    method: "POST",
    url: "/api/policies",
    headers: { authorization: `Bearer ${adminPair.accessToken}` },
    payload: { serverName: "*", toolPattern: "send_*", action: "REQUIRE_APPROVAL" },
  });
  assert.equal(adminPolicy.statusCode, 201);

  const auditRes = await app.inject({
    method: "GET",
    url: "/api/audit-logs",
    headers: { authorization: `Bearer ${adminPair.accessToken}` },
  });
  assert.equal(auditRes.statusCode, 200);
  const actions = (auditRes.json().logs as Array<{ action: string }>).map((l) => l.action);
  assert.ok(actions.includes("mcp.tool.called"));
  assert.ok(actions.includes("rbac.denied"));
  assert.ok(actions.includes("approval.decided"));
  assert.ok(actions.includes("policy.upserted"));

  // Cross-tenant admin sees zero logs from rbac-t1
  const otherAuditRes = await app.inject({
    method: "GET",
    url: "/api/audit-logs",
    headers: { authorization: `Bearer ${otherAdminPair.accessToken}` },
  });
  assert.equal(otherAuditRes.statusCode, 200);
  assert.equal(otherAuditRes.json().count, 0);
});
