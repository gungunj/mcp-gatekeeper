# MCP-Gatekeeper

**MCP tool call proxy and security gateway — record, replay, approve high-risk calls, and automatically compress oversized outputs.**

**English** | [简体中文](./README.zh-CN.md)

[![CI](https://github.com/gungunj/mcp-gatekeeper/actions/workflows/ci.yml/badge.svg)](https://github.com/gungunj/mcp-gatekeeper/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22-339933.svg)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/Tests-63%20passing-brightgreen.svg)](#benchmark--traffic-replay-eval)

![MCP-Gatekeeper Live Demo](./docs/demo.gif)

---

## Why MCP-Gatekeeper?

Most MCP security tools stop at **pre-run static linting** (scanning `mcp.json` for secrets or unpinned `@latest`). Once an AI agent is live in production, the real incidents happen **at runtime**:

1. **Silent destructive tool calls**: Read-only tools should execute in milliseconds, but `drop_table`, `delete_customer`, `write_config`, or `deploy_service` must pause for human approval — without locking you into a specific UI.
2. **Crashes and disconnects cause duplicate side effects**: Long-running MCP calls drop mid-flight, workers OOM, or clients retry — risking connection pool exhaustion and double-writes.
3. **Oversized tool outputs blow up Context Windows & Prompt Caching**: A single 50KB log or lockfile dump wipes out prefix cache hits and wastes thousands of tokens.

| Capability | Direct MCP | Static Config Linter | **MCP-Gatekeeper** |
| :--- | :---: | :---: | :---: |
| Runtime pause on high-risk tools (`drop_*`, `delete_*`, `deploy_*`) | ❌ | ❌ | ✅ Frozen timeout + `PENDING_APPROVAL` |
| Headless approval (Webhook / Slack / IM Bot / REST / Dashboard) | ❌ | ❌ | ✅ Transactional Outbox + HMAC signing |
| Crash-safe execution without double-writes | ❌ | ❌ | ✅ Idempotency key + `SKIP LOCKED` + `fence_token` |
| Oversized output context & Prompt Cache protection | ❌ | ❌ | ✅ 60/40 head-tail truncation + Artifact store (**-77.9% tokens**) |
| Multi-tenant isolation, rate limiting & circuit breaking | ❌ | ❌ | ✅ Rotating JWT + RBAC (`agent`/`approver`/`admin`) + Lua rate limit + 3-state CB |
| Deep argument inspection & runtime output DLP | ❌ | ❌ | ✅ Hard-block SSRF/RCE (`403`), escalate destructive SQL, scrub AWS/JWT/PEM secrets |
| Real-time observability & dynamic upstream management | ❌ | ❌ | ✅ Immutable Audit Logs, Prometheus + OTel GenAI, Slack/Feishu/DingTalk webhooks, `/api/upstreams` |

---

## Quickstart: Config Doctor, Call Recording & Schema Compression

Audit your existing Claude Code / Cursor `mcp.json` for **plaintext secrets, unpinned `@latest` packages, and Context Window Token Tax** in 1 second:

```bash
mcp-gatekeeper doctor                   # Instant security & Context Token Tax grade card
mcp-gatekeeper doctor --live            # Probe live MCP servers for exact tool schema tokens
```

Wrap **any** existing stdio MCP server with zero config — passively record every tool call, or add `--compact` to collapse 50+ tools into 2 Meta-Tools (saving up to **95% schema tokens/turn**):

```bash
# Wrap any MCP server directly in mcp.json (100% passive by default):
mcp-gatekeeper wrap --name fs --compact -- npx -y @modelcontextprotocol/server-filesystem /your/repo

# Optional flags: --compact (Meta-Tool compression), --truncate 4000, --guard (SSRF/RCE), --loop-limit 5
mcp-gatekeeper top                      # Live terminal monitor (htop for MCP)
mcp-gatekeeper logs                     # Inspect call timeline & token bill
mcp-gatekeeper replay <id> --args '{}'  # Re-run any call with edited args
mcp-gatekeeper export <id> --format md  # Export DLP-sanitized bug report
mcp-gatekeeper ui                       # Open Flight Recorder & Firewall console
```

## Local Lite Mode (Zero Docker / MySQL / Redis)

Runs out of the box using Node 22's built-in `node:sqlite` + in-memory wakeup bus:

```bash
git clone https://github.com/gungunj/mcp-gatekeeper.git
cd mcp-gatekeeper
pnpm install
pnpm run start:lite
```

In a second terminal, run the 6-step live walkthrough (Health → JWT → SSE read-only call → 60/40 offload & full artifact fetch → High-risk `drop_table` intercept & REST decision → `/api/metrics`):

```bash
pnpm run demo
```

Then open the built-in zero-dependency console at **`http://127.0.0.1:3000/dashboard`**, or launch the standalone **Next.js Console** (`http://127.0.0.1:3001`) described below.

Want to wrap your existing Claude Code / Cursor `mcp.json` safely (with automatic backup)?

```bash
pnpm run build
node dist/cli.js init --dry-run
node dist/cli.js init --config /path/to/mcp.json
```

---

## Web Console (Next.js Standalone Dashboard)

MCP-Gatekeeper ships with a standalone **Next.js 15 (App Router + Tailwind CSS v4)** operations console in [`web/`](./web), backed by runtime BFF proxy route handlers (`/api/[...path]`, `/mcp`, `/health`, and unbuffered SSE streaming at `/api/events/stream`) so a single build can point to any `GATEWAY_API_URL` at runtime.

![MCP-Gatekeeper Next.js Dashboard — Approvals & Circuit Breakers](./docs/dashboard-overview.png)

<details>
<summary>More screenshots: Interactive MCP Playground</summary>

![MCP-Gatekeeper Next.js Dashboard — MCP Playground](./docs/dashboard-playground.png)

</details>

- **6 Operational Modules**: Approvals & Circuit Breakers, Flight Recorder & Replay Inspector, MCP Playground (5 built-in security/policy presets + `Ctrl/⌘ + Enter`), Jobs & FTS5 Artifact Search, Dynamic Hot-Reload Policies, and Immutable Audit & OTel GenAI Traces.
- **UX Highlights**: Live SSE status indicator, collapsible JWT session panel, clickable KPI cards with warning highlights, dark/light theme toggle, and non-blocking toast notifications.

```bash
# Development (proxies to http://127.0.0.1:3000 by default)
pnpm --dir web install
pnpm web:dev

# Production standalone server (build once, configure GATEWAY_API_URL at runtime)
pnpm web:build
GATEWAY_API_URL=http://127.0.0.1:3000 pnpm web:start
```

> A zero-dependency fallback console also remains embedded in the Fastify gateway at `GET /dashboard`.

---

## Architecture

```text
[Claude Code / Cursor / Custom Agent / CLI]
                  │  MCP Streamable HTTP / SSE (progress keepalive + async job_id handoff)
                  ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  MCP-Gatekeeper Core (Headless API-First — 100% functional without UI)  │
│  ├─ Data Plane    : Policy routing · 60/40 Artifact offload · Redaction │
│  ├─ Control Plane : High-risk pause (PENDING_APPROVAL, frozen timer)    │
│  ├─ Approval API  : POST /api/approvals/:id/decision (JWT + IDOR guard) │
│  ├─ Reliable Queue: SKIP LOCKED + Lease Heartbeat + Fence Token         │
│  └─ Resilience    : Transactional Outbox HMAC · Lua Rate Limit · CB     │
└────────────────────────┬────────────────────────────────────────────────┘
                         │                 ▲
                         ▼                 │ REST API / SSE
        [Upstream MCP Servers]       [Slack / IM Bot / curl / Dashboard]
      (stdio or Streamable HTTP)
```

---

## Benchmark: Traffic Replay Eval (`pnpm run eval`)

Replaying **20 sanitized MCP traffic cases × 3 trials** across read-only tools, oversized 60/40 file offloads, high-risk mutation blocks, and path-traversal attacks:

| Metric | Measured Result |
| :--- | :--- |
| Automated Test Suite (`pnpm test`) | **63 / 63 passing** (SQLite Lite + real MySQL 8 & Redis 7) |
| `pass@1` | **100.0%** |
| `pass^3` (all 3 trials consistent) | **100.0%** |
| Local read-only MCP latency | `p50 = 0.27ms`, `p95 = 11.18ms` |
| 60/40 Artifact offload savings | `103,767 -> 22,905 chars` (**77.93% / ~20,216 tokens saved**) |

---

## API Surface

| Area | Endpoint | Purpose |
| :--- | :--- | :--- |
| **Health** | `GET /health` | Concurrent DB & cache probe with latency |
| **Auth** | `POST /api/auth/token`, `/refresh`, `/revoke` | `X-API-Key` gated dual JWT, refresh rotation, Redis `jti` blacklist |
| **MCP Proxy** | `POST /mcp` | JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`) with SSE progress & async handoff |
| **SSE Resume** | `GET /mcp/jobs/:id/events` | Tenant-isolated disconnect resume supporting `Last-Event-ID` |
| **Jobs** | `POST /api/jobs`, `GET /api/jobs/:id` | Canonical SHA-256 `Idempotency-Key` submission (`201` / `200` / `409`) |
| **Approvals** | `GET /api/approvals`, `POST /api/approvals/:id/decision` | Headless `APPROVED` / `REJECTED` decision with double-click `409` & IDOR `404` |
| **Policies** | `GET/POST/DELETE /api/policies` | Per-tenant hot-reload `REQUIRE_APPROVAL` / `ALLOW` rules (zero restart) |
| **Artifacts** | `GET /api/artifacts/:id`, `/search?q=...` | Full offloaded output & SQLite FTS5 line-level search (`gatekeeper__search_artifact`) |
| **Observability** | `GET /metrics`, `/api/metrics`, `/api/traces`, `/dashboard` | Prometheus 0.0.4, OTel GenAI spans (OTLP export), tenant stats & optional web UI |

---

## Production Mode (MySQL 8 + Redis 7 / Docker)

For multi-worker HA deployments with `FOR UPDATE SKIP LOCKED`, Redis Pub/Sub wakeups, Lua token buckets, and Transactional Outbox webhooks:

```bash
cp .env.example .env
docker compose up -d --wait
pnpm db:migrate
pnpm dev
```

Or run the entire containerized stack (MySQL + Redis + Gateway + Next.js Dashboard on port `3001`) in one command:

```bash
docker compose --profile full up -d --build
```

---

## Roadmap Status

- [x] **M0**: Fastify + TypeScript ESM foundation, bounded pools, `/health`, graceful shutdown
- [x] **M1**: Canonical SHA-256 idempotency, MySQL `SKIP LOCKED` + lease heartbeat + `fence_token`, Redis wakeup
- [x] **M2**: Built-in real read-only MCP server, `/mcp` Streamable HTTP/SSE proxy + disconnect resume, rotating JWT + IDOR isolation
- [x] **M3**: High-risk pause (frozen timer), Transactional Outbox HMAC webhooks, REST approval API, `X-Trace-Id`, Redis+Lua token bucket, 3-state circuit breaker
- [x] **M4**: 60/40 head-tail truncation + Artifact store, redacted 20-case replay eval (`pass@1 / pass^3`), `/api/metrics`, optional `/dashboard`, zero-config SQLite mode, Docker & GitHub Actions CI

---

## License

[MIT](./LICENSE) © 2026 gungunj
