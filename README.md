# MCP-Gatekeeper

**Cut MCP tool schema tokens by up to 95%, audit leaked secrets in 10 seconds, and record/replay every MCP call — in one `npx` command.**

**English** | [简体中文](./README.zh-CN.md)

[![CI](https://github.com/gungunj/mcp-gatekeeper/actions/workflows/ci.yml/badge.svg)](https://github.com/gungunj/mcp-gatekeeper/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22-339933.svg)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/Tests-passing-brightgreen.svg)](#benchmark-traffic-replay-eval)

![MCP-Gatekeeper Live Demo](./docs/demo.gif)

---

## Try It in 10 Seconds (Zero Install)

Audit your existing **Claude Code, Claude Desktop, Cursor, Windsurf, or VS Code** MCP config for Context Token Tax and plaintext secrets:

```bash
# 1. Scan your IDE MCP config & see how much you spend on tool schemas every turn
npx mcp-gatekeeper doctor

# 2. One-command fix: auto-back up config, enable --compact (-95% schema tokens) & --guard
npx mcp-gatekeeper doctor --fix --dry-run
npx mcp-gatekeeper doctor --fix
```

Example terminal Grade Card:

```text
====================================================================
  MCP-Gatekeeper Doctor   |   Grade: D (42/100)
====================================================================
  Config       : ~/.cursor/mcp.json
  MCP Servers  : 5 total (0 guarded)
  Tool Schemas : 60 tools (estimated; add --live for exact)
  Context Tax  : ~13,200 tokens/turn -> ~380 with --compact (-97.1%)
  Est. Spend   : ~$178.20/mo on tool schemas (save ~$173.07/mo with --compact)

  Findings (7):
  [CRITICAL] (github) Plaintext credential(s) in mcp.json: GITHUB_PERSONAL_ACCESS_TOKEN
             Fix: Move secrets to environment variables (${VAR})
  [HIGH    ] (filesystem) Unpinned npx package (@latest) risks silent supply-chain updates
             Fix: Pin an explicit package version (e.g. @1.2.3) or wrap with --guard
  [MEDIUM  ] (*) High MCP Context Tax: ~13,200 tokens/turn spent on tool schemas alone
             Fix: Enable --compact Meta-Tool mode (-97.1%)

  One-Command Fix (auto-backs up your config first):
    npx mcp-gatekeeper doctor --fix --dry-run
    npx mcp-gatekeeper doctor --fix
====================================================================
```

---

## Why MCP-Gatekeeper?

Connecting 5+ MCP servers to Claude Code or Cursor creates three painful runtime problems that static linters never solve:

1. **Silent Token Burn**: Loading 50–100 MCP tool schemas wastes **10,000+ input tokens on every single turn**, and one 50KB file/log dump blows away Prompt Cache hits.
2. **Black-Box Failures & Runaway Loops**: When an agent burns tokens in a tool loop or fails mid-call, you have no live visibility, no replay trail, and no safe way to share a bug report without leaking API keys.
3. **Unchecked Destructive Calls**: Read-only tools should run in milliseconds, while `drop_table`, `delete_customer`, `deploy_service`, or SSRF/RCE payloads need hard blocks or human approval.

| Capability | Direct MCP | Static Linter | **MCP-Gatekeeper** |
| :--- | :---: | :---: | :---: |
| **Schema & output token savings** | ❌ | ❌ | ✅ `--compact` Meta-Tools (**-95% schema tokens**) + 60/40 truncation & FTS5 search (**-77.9% output tokens**) |
| **Flight Recorder & live debugging** | ❌ | ❌ | ✅ Record every call (SQLite WAL), live `top`, edit-args `replay`, DLP-sanitized `export` |
| **Runtime firewall & output DLP** | ❌ | ❌ | ✅ Hard-block SSRF/RCE/SSH keys (`403`), escalate destructive SQL/`.env`, scrub AWS/JWT/PEM secrets |
| **Human-in-the-loop approval** | ❌ | ❌ | ✅ Pause high-risk calls + inspect DLP-scrubbed args + approve via Slack/Feishu/DingTalk/REST/UI |
| **Crash-safe multi-tenant gateway** | ❌ | ❌ | ✅ Idempotent execution, disconnect resume, RBAC, rate limit, circuit breaker & OTel GenAI traces |

---

## Local CLI Workflow (Individual / AI IDE)

Wrap any stdio MCP server directly or let `doctor --fix` do it automatically:

```bash
# Wrap a single MCP server with schema compression + SSRF/RCE firewall + runaway loop brake
npx mcp-gatekeeper wrap --name fs --compact --guard --loop-limit 5 -- \
  npx -y @modelcontextprotocol/server-filesystem /your/repo

npx mcp-gatekeeper top                      # Live terminal monitor (htop for MCP)
npx mcp-gatekeeper logs                     # Inspect call timeline & token usage
npx mcp-gatekeeper replay <id> --args '{}'  # Re-run any recorded call with edited args
npx mcp-gatekeeper export <id> --format md  # Export DLP-sanitized bug report (md | json)
npx mcp-gatekeeper ui                       # Launch unified Next.js Web Console on :3000/dashboard
```

---

## Unified Web Console (Single Process, Zero BFF)

Run `npx mcp-gatekeeper ui` (or `pnpm run start:lite`) and open **`http://127.0.0.1:3000/dashboard`**. The **Next.js 15 (App Router + Tailwind CSS v4)** console in [`web/`](./web) is statically exported and hosted directly by Fastify — **one process, zero BFF proxy, zero duplicate UI**.

![MCP-Gatekeeper Next.js Dashboard — Approvals & Circuit Breakers](./docs/dashboard-overview.png)

<details>
<summary>More screenshots: Interactive MCP Playground</summary>

![MCP-Gatekeeper Next.js Dashboard — MCP Playground](./docs/dashboard-playground.png)

</details>

- **7 Operational Modules**: Approvals & Circuit Breakers (with DLP-scrubbed argument preview & expiry countdown), Flight Recorder & Live Replay, MCP Playground (5 built-in presets + `Ctrl/⌘ + Enter`), Jobs & FTS5 Artifact Search, Dynamic Upstreams (Hot-Register & Probe), Dynamic Hot-Reload Policies, and Immutable Audit & OTel GenAI Traces.

---

## Team & Production Gateway (HTTP/SSE Proxy + Approvals)

Need a shared MCP firewall for your team with high-risk human approvals, Slack/Feishu/DingTalk notifications, RBAC, and crash-safe execution?

### Zero-Config Lite Mode (SQLite WAL — No Docker / MySQL / Redis)

```bash
git clone https://github.com/gungunj/mcp-gatekeeper.git
cd mcp-gatekeeper
pnpm install && pnpm --dir web install && pnpm run build:all
pnpm run start:lite
```

In a second terminal, run the 6-step end-to-end walkthrough (Health → JWT → SSE read-only call → 60/40 offload & FTS5 search → `drop_table` approval intercept → `/api/metrics`):

```bash
pnpm run demo
```

### Production Mode (MySQL 8 + Redis 7 / Single-Container Docker)

```bash
cp .env.example .env
docker compose --profile full up -d --build
```

- **Crash-safe execution**: Canonical SHA-256 `Idempotency-Key` (`201`/`200`/`409`), MySQL `FOR UPDATE SKIP LOCKED`, lease heartbeats, and monotonic `fence_token`.
- **Headless approvals**: High-risk calls pause in `PENDING_APPROVAL` (frozen timer); Transactional Outbox delivers HMAC-signed cards to Slack, Feishu, DingTalk, or custom webhooks (supported in both MySQL and SQLite Lite modes).
- **Security & isolation**: Production fail-fast secret guard, rotating dual JWTs with `jti` revocation, RBAC (`agent`/`approver`/`admin`), tenant IDOR guards (`404`), URL-decoding deep argument inspection, upstream SSRF guard, and runtime output DLP.

---

## Benchmark: Traffic Replay Eval

Run `pnpm run eval` to replay **20 sanitized MCP traffic cases × 3 trials**:

| Metric | Measured Result |
| :--- | :--- |
| `pass@1` | **100.0%** |
| `pass^3` (all 3 trials consistent) | **100.0%** |
| Local read-only MCP latency | `p50 = 0.27ms`, `p95 = 11.18ms` |
| Schema compression (`--compact`) | **Up to -95% schema tokens/turn** |
| Output bloat protection (60/40 + FTS5) | `103,767 -> 22,905 chars` (**-77.93% / ~20,216 tokens saved**) |

---

## API Surface

| Area | Endpoint | Purpose |
| :--- | :--- | :--- |
| **Health** | `GET /health` | Concurrent DB & cache probe with latency |
| **Auth** | `POST /api/auth/token`, `/refresh`, `/revoke` | `X-API-Key` gated dual JWT, refresh rotation, `jti` revocation |
| **MCP Proxy** | `POST /mcp`, `GET /mcp/jobs/:id/events` | Streamable HTTP/SSE proxy with `Last-Event-ID` disconnect resume |
| **Jobs** | `POST /api/jobs`, `GET /api/jobs/:id` | Canonical SHA-256 `Idempotency-Key` submission (`201`/`200`/`409`) |
| **Approvals** | `GET /api/approvals`, `POST /:id/decision` | Tool context + DLP-scrubbed args preview, expiry guard & double-click `409` |
| **Policies** | `GET/POST/DELETE /api/policies` | Per-tenant hot-reload `REQUIRE_APPROVAL` / `ALLOW` rules |
| **Upstreams** | `GET/POST /api/upstreams`, `DELETE /:name`, `POST /:name/probe` | Dynamic runtime registration (SSRF-guarded), probing, and removal |
| **Recordings** | `GET /api/recordings`, `/:id`, `POST /:id/replay`, `GET /:id/export` | Tenant-isolated Flight Recorder timeline, live replay & DLP export |
| **Artifacts** | `GET /api/artifacts/:id`, `/search?q=...` | Full offloaded output & SQLite FTS5 line-level search (`gatekeeper__search_artifact`) |
| **Observability** | `GET /metrics`, `/api/metrics`, `/api/traces`, `/api/audit-logs`, `/dashboard` | Prometheus 0.0.4, OTel GenAI spans, immutable audit trail & unified Web Console |

---

## License

[MIT](./LICENSE) © 2026 gungunj
