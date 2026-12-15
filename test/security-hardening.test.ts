import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { JwtAuthService } from "../src/auth/jwt.js";
import {
  DEV_DEFAULT_JWT_SECRET,
  DEV_DEFAULT_TOKEN_ISSUE_API_KEY,
  loadConfig,
} from "../src/config.js";
import { InMemoryTokenRevocationStore } from "../src/lite/memory-adapters.js";
import { SqliteJobRepository } from "../src/lite/sqlite-repository.js";
import {
  parseUpstreamServers,
  toRegistryUpstreamConfig,
} from "../src/mcp/upstream-config.js";
import { UpstreamMcpRegistry } from "../src/mcp/upstream.js";
import { ToolPolicyEngine } from "../src/policy/tool-policy.js";
import { validateUpstreamHttpUrl } from "../src/routes/upstreams.js";
import { inspectToolArguments } from "../src/security/arg-inspector.js";

function withEnv(overrides: Record<string, string | undefined>, fn: () => void): void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    fn();
  } finally {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

test("loadConfig enforces non-default strong secrets in production unless explicitly overridden", () => {
  // 1. Default JWT_SECRET rejected in production
  withEnv(
    {
      NODE_ENV: "production",
      JWT_SECRET: undefined,
      AUTH_TOKEN_ISSUE_API_KEY: "prod-strong-api-key-1234",
      ALLOW_INSECURE_DEFAULTS: undefined,
    },
    () => {
      assert.throws(() => loadConfig(), /JWT_SECRET/);
    },
  );

  // 2. Default AUTH_TOKEN_ISSUE_API_KEY rejected in production
  withEnv(
    {
      NODE_ENV: "production",
      JWT_SECRET: "a-very-strong-production-jwt-secret-over-32-bytes",
      AUTH_TOKEN_ISSUE_API_KEY: DEV_DEFAULT_TOKEN_ISSUE_API_KEY,
      ALLOW_INSECURE_DEFAULTS: undefined,
    },
    () => {
      assert.throws(() => loadConfig(), /AUTH_TOKEN_ISSUE_API_KEY/);
    },
  );

  // 3. Strong secrets succeed in production
  withEnv(
    {
      NODE_ENV: "production",
      JWT_SECRET: "a-very-strong-production-jwt-secret-over-32-bytes",
      AUTH_TOKEN_ISSUE_API_KEY: "prod-strong-api-key-1234",
      ALLOW_INSECURE_DEFAULTS: undefined,
    },
    () => {
      const cfg = loadConfig();
      assert.equal(cfg.auth.jwtSecret, "a-very-strong-production-jwt-secret-over-32-bytes");
      assert.equal(cfg.mcp.allowPrivateUpstreamUrls, false);
    },
  );

  // 4. Explicit ALLOW_INSECURE_DEFAULTS=true bypasses check
  withEnv(
    {
      NODE_ENV: "production",
      JWT_SECRET: DEV_DEFAULT_JWT_SECRET,
      AUTH_TOKEN_ISSUE_API_KEY: DEV_DEFAULT_TOKEN_ISSUE_API_KEY,
      ALLOW_INSECURE_DEFAULTS: "true",
    },
    () => {
      const cfg = loadConfig();
      assert.equal(cfg.auth.jwtSecret, DEV_DEFAULT_JWT_SECRET);
    },
  );
});

test("validateUpstreamHttpUrl blocks cloud metadata, embedded credentials, and private IPs by default", () => {
  // Always blocked: metadata, link-local, IPv4-mapped IPv6, credentials
  assert.match(
    validateUpstreamHttpUrl("http://169.254.169.254/latest/meta-data/") ?? "",
    /SSRF protection/,
  );
  assert.match(
    validateUpstreamHttpUrl("http://metadata.google.internal/computeMetadata/v1/") ?? "",
    /SSRF protection/,
  );
  assert.match(
    validateUpstreamHttpUrl("http://100.100.100.200/latest/meta-data/") ?? "",
    /SSRF protection/,
  );
  assert.match(
    validateUpstreamHttpUrl("http://[::ffff:169.254.169.254]/latest/meta-data/") ?? "",
    /SSRF protection/,
  );
  assert.match(
    validateUpstreamHttpUrl("https://admin:secret@mcp.example.com/rpc") ?? "",
    /embedded credentials/,
  );

  // Private RFC1918 blocked by default, allowed when opted in
  assert.match(
    validateUpstreamHttpUrl("http://10.0.1.25:8080/mcp") ?? "",
    /private network address/,
  );
  assert.match(
    validateUpstreamHttpUrl("http://192.168.1.50:3000/mcp") ?? "",
    /private network address/,
  );
  assert.equal(
    validateUpstreamHttpUrl("http://10.0.1.25:8080/mcp", { allowPrivateUrls: true }),
    null,
  );
  // Even with allowPrivateUrls: true, cloud metadata stays blocked
  assert.match(
    validateUpstreamHttpUrl("http://169.254.169.254/latest/meta-data/", {
      allowPrivateUrls: true,
    }) ?? "",
    /SSRF protection/,
  );

  // Public HTTPS and local loopback allowed
  assert.equal(validateUpstreamHttpUrl("https://mcp.example.com/v1"), null);
  assert.equal(validateUpstreamHttpUrl("http://127.0.0.1:4000/mcp"), null);
});

test("POST /api/upstreams enforces SSRF guard and rejects illegal stdio control chars", async (t) => {
  const config = loadConfig();
  const sqliteRepo = new SqliteJobRepository(":memory:");
  const authService = new JwtAuthService(config.auth, new InMemoryTokenRevocationStore());
  const upstreamRegistry = new UpstreamMcpRegistry([]);

  const app = buildApp({
    pingMysql: () => sqliteRepo.ping(),
    pingRedis: async () => ({ ok: true, latencyMs: 0 }),
    authService,
    jobRepository: sqliteRepo,
    upstreamRegistry,
    allowPrivateUpstreamUrls: false,
  });

  t.after(async () => {
    await app.close();
    await upstreamRegistry.closeAll();
    sqliteRepo.close();
  });

  const adminToken = (
    await authService.issueTokenPair({ tenantId: "up-sec-t1", subject: "admin", role: "admin" })
  ).accessToken;

  const ssrfRes = await app.inject({
    method: "POST",
    url: "/api/upstreams",
    headers: { authorization: `Bearer ${adminToken}` },
    payload: {
      name: "evil-meta",
      transport: "streamable-http",
      url: "http://169.254.169.254/latest/meta-data",
    },
  });
  assert.equal(ssrfRes.statusCode, 400);
  assert.match(ssrfRes.json().message, /SSRF protection/);

  const badCmdRes = await app.inject({
    method: "POST",
    url: "/api/upstreams",
    headers: { authorization: `Bearer ${adminToken}` },
    payload: {
      name: "bad-stdio",
      transport: "stdio",
      command: "node\nrm -rf /",
    },
  });
  assert.equal(badCmdRes.statusCode, 400);
  assert.match(badCmdRes.json().message, /control characters/);
});

test("inspectToolArguments catches URL-encoded SSRF, sensitive credential files, .env secrets, and unbounded UPDATE", () => {
  // 1. URL-encoded metadata SSRF bypass attempt -> DENY
  const encodedSsrf = inspectToolArguments({
    url: "http://%31%36%39%2e%32%35%34%2e%31%36%39%2e%32%35%34/latest/meta-data/",
  });
  assert.equal(encodedSsrf.action, "DENY");
  assert.equal(encodedSsrf.ruleId, "arg_ssrf_metadata");

  // 2. Sensitive system/SSH/cloud credential files -> DENY
  for (const path of ["/etc/shadow", "~/.ssh/id_rsa", "~/.aws/credentials", "~/.kube/config"]) {
    const res = inspectToolArguments({ path });
    assert.equal(res.action, "DENY", `Expected DENY for ${path}`);
    assert.equal(res.ruleId, "arg_sensitive_file_access");
  }

  // 3. Real .env secret files -> REQUIRE_APPROVAL, while .env.example stays ALLOW
  for (const path of [".env", "config/.env.production", ".env.local"]) {
    const res = inspectToolArguments({ relativePath: path });
    assert.equal(res.action, "REQUIRE_APPROVAL", `Expected REQUIRE_APPROVAL for ${path}`);
    assert.equal(res.ruleId, "arg_sensitive_dotenv_access");
  }
  assert.equal(inspectToolArguments({ relativePath: ".env.example" }).action, "ALLOW");
  assert.equal(inspectToolArguments({ relativePath: ".env.sample" }).action, "ALLOW");

  // 4. Unbounded UPDATE -> REQUIRE_APPROVAL, bounded UPDATE -> ALLOW
  const unboundedUpdate = inspectToolArguments({ query: "UPDATE users SET role = 'admin';" });
  assert.equal(unboundedUpdate.action, "REQUIRE_APPROVAL");
  assert.equal(unboundedUpdate.ruleId, "arg_sql_unbounded_update");

  const boundedUpdate = inspectToolArguments({
    query: "UPDATE users SET role = 'admin' WHERE id = 42;",
  });
  assert.equal(boundedUpdate.action, "ALLOW");
});

test("MCP route records effectivePolicyRule in audit log when escalated by deep argument inspection", async (t) => {
  const config = loadConfig();
  const sqliteRepo = new SqliteJobRepository(":memory:");
  const authService = new JwtAuthService(config.auth, new InMemoryTokenRevocationStore());
  const upstreamRegistry = new UpstreamMcpRegistry([]);

  const app = buildApp({
    pingMysql: () => sqliteRepo.ping(),
    pingRedis: async () => ({ ok: true, latencyMs: 0 }),
    authService,
    jobRepository: sqliteRepo,
    upstreamRegistry,
    policyEngine: new ToolPolicyEngine(),
    mcpTiming: {
      defaultWaitMs: 500,
      maxWaitMs: 2_000,
      pollIntervalMs: 25,
      defaultProgressIntervalMs: 500,
    },
  });

  t.after(async () => {
    await app.close();
    await upstreamRegistry.closeAll();
    sqliteRepo.close();
  });

  const agentToken = (
    await authService.issueTokenPair({ tenantId: "audit-rule-t1", subject: "agent", role: "agent" })
  ).accessToken;

  const res = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${agentToken}`,
      accept: "application/json",
      "idempotency-key": "audit-rule-1",
    },
    payload: {
      jsonrpc: "2.0",
      id: "1",
      method: "tools/call",
      params: {
        name: "fs__read_file",
        arguments: { path: ".env.production" },
      },
    },
  });
  assert.equal(res.statusCode, 202);
  assert.equal(res.json().result._meta.status, "PENDING_APPROVAL");

  const logs = await sqliteRepo.listAuditLogs("audit-rule-t1", { limit: 10 });
  const called = logs.find((l) => l.action === "mcp.tool.called");
  assert.ok(called);
  assert.equal(called.details?.policyRule, "arg_sensitive_dotenv_access");
});

test("toRegistryUpstreamConfig adapts both stdio and http MCP_UPSTREAM_SERVERS entries", () => {
  const parsed = parseUpstreamServers(
    JSON.stringify([
      {
        name: "local-fs",
        transport: { type: "stdio", command: "node", args: ["server.js"], cwd: "/tmp" },
      },
      {
        name: "remote-mcp",
        transport: {
          type: "http",
          url: "https://mcp.example.com/rpc",
          headers: { Authorization: "Bearer tok" },
        },
      },
    ]),
  );

  const adapted = parsed.map(toRegistryUpstreamConfig);
  assert.deepEqual(adapted[0], {
    name: "local-fs",
    transport: "stdio",
    command: "node",
    args: ["server.js"],
    env: undefined,
    cwd: "/tmp",
  });
  assert.deepEqual(adapted[1], {
    name: "remote-mcp",
    transport: "streamable-http",
    url: "https://mcp.example.com/rpc",
    headers: { Authorization: "Bearer tok" },
  });
});

test("GET /api/approvals enriches pending approvals with tool target, traceId, and DLP-scrubbed arguments", async (t) => {
  const config = loadConfig();
  const sqliteRepo = new SqliteJobRepository(":memory:");
  const authService = new JwtAuthService(config.auth, new InMemoryTokenRevocationStore());

  const app = buildApp({
    pingMysql: () => sqliteRepo.ping(),
    pingRedis: async () => ({ ok: true, latencyMs: 0 }),
    authService,
    jobRepository: sqliteRepo,
  });

  t.after(async () => {
    await app.close();
    sqliteRepo.close();
  });

  await sqliteRepo.createIdempotent({
    tenantId: "appr-ctx-t1",
    idempotencyKey: "appr-ctx-1",
    serverName: "prod-db",
    toolName: "drop_table",
    arguments: {
      table: "audit_archive",
      note: "key=AKIAIOSFODNN7EXAMPLE",
    },
    traceId: "trace-appr-ctx-1",
    requireApproval: true,
    policyRule: "high_risk_destructive",
  });

  const approverToken = (
    await authService.issueTokenPair({
      tenantId: "appr-ctx-t1",
      subject: "ops-reviewer",
      role: "approver",
    })
  ).accessToken;

  const res = await app.inject({
    method: "GET",
    url: "/api/approvals?status=PENDING",
    headers: { authorization: `Bearer ${approverToken}` },
  });
  assert.equal(res.statusCode, 200);
  const approvals = res.json().approvals as Array<{
    serverName?: string;
    toolName?: string;
    traceId?: string | null;
    expiresAt?: string | null;
    arguments?: Record<string, unknown>;
  }>;
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.serverName, "prod-db");
  assert.equal(approvals[0]?.toolName, "drop_table");
  assert.equal(approvals[0]?.traceId, "trace-appr-ctx-1");
  assert.ok(approvals[0]?.expiresAt);
  assert.equal(approvals[0]?.arguments?.table, "audit_archive");
  assert.match(String(approvals[0]?.arguments?.note), /\[REDACTED_AWS_KEY\]/);
  assert.ok(!String(approvals[0]?.arguments?.note).includes("AKIAIOSFODNN7EXAMPLE"));
});
