# MCP-Gatekeeper

**MCP tool call proxy and security gateway — record, replay, approve high-risk calls, and automatically compress oversized outputs.**

**English** | [简体中文](./README.zh-CN.md)

[![CI](https://github.com/gungunj/mcp-gatekeeper/actions/workflows/ci.yml/badge.svg)](https://github.com/gungunj/mcp-gatekeeper/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22-339933.svg)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/Tests-63%20passing-brightgreen.svg)](#benchmark-traffic-replay-eval)

![MCP-Gatekeeper Live Demo](./docs/demo.gif)

---

## Why MCP-Gatekeeper?

Most MCP security tools stop at **pre-run static linting** (scanning `mcp.json` for secrets or unpinned `@latest`). Once an AI agent is running, real failures happen **at runtime**:

1. **Silent destructive calls**: Read-only tools should finish in milliseconds, while `drop_table`, `delete_customer`, `write_config`, or `deploy_service` need human approval — without locking you into a specific UI.
2. **Oversized outputs & schema bloat**: Loading 50+ tool schemas wastes tokens on every turn, and a single 50KB log or lockfile dump wipes out Prompt Cache hits.
3. **Crashes and retries cause duplicate side effects**: Long-running MCP calls drop mid-flight, workers OOM, or clients retry — risking double-writes and black-box failures with no replay trail.

| Capability | Direct MCP | Static Linter | **MCP-Gatekeeper** |
| :--- | :---: | :---: | :---: |
| **Runtime approval** on high-risk tools (`drop_*`, `delete_*`, `deploy_*`) | ❌ | ❌ | ✅ Pause execution + headless approval (Webhook / IM / REST / UI) |
| **Context & schema token savings** | ❌ | ❌ | ✅ Meta-Tool compression (**-95% schema tokens**) + output truncation & on-demand search (**-77.9% output tokens**) |
| **Flight Recorder & debugging** | ❌ | ❌ | ✅ Record every call, live `top` monitor, edit-args `replay`, DLP-sanitized `export` |
| **Deep inspection & output DLP** | ❌ | ❌ | ✅ Hard-block SSRF/RCE (`403`), escalate destructive SQL, scrub AWS/JWT/PEM secrets |
| **Crash-safe execution & isolation** | ❌ | ❌ | ✅ Idempotent execution, disconnect resume, multi-tenant RBAC, rate limit & circuit breaker |
| **Observability & dynamic upstreams** | ❌ | ❌ | ✅ Immutable audit logs, Prometheus + OTel GenAI traces, hot-managed `/api/upstreams` |

---

## Quickstart

Choose the workflow that fits your setup:

- **Path A — Local CLI (Individual / IDE)**: Wrap existing Claude Code or Cursor stdio MCP servers for `doctor` audits, call recording/replay, and `--compact` schema compression.
- **Path B — Full Gateway (Lite / Production)**: Run the HTTP/SSE MCP proxy with high-risk approval workflows, multi-tenant RBAC, and the Web Console.

### Prerequisites & Setup

Requires **Node.js >= 22** and **pnpm**:

```bash
git clone https://github.com/gungunj/mcp-gatekeeper.git
cd mcp-gatekeeper
pnpm install
pnpm run build

# Optional: expose `mcp-gatekeeper` globally (otherwise run `node dist/cli.js ...`)
pnpm link --global
```

### Path A: Local CLI (Doctor, Flight Recorder & Schema Compression)

Audit your existing Claude Code / Cursor `mcp.json` for plaintext secrets, unpinned `@latest` packages, and Context Token Tax:

```bash
mcp-gatekeeper doctor                   # Security & Context Token Tax grade card
mcp-gatekeeper doctor --live            # Probe live MCP servers for exact tool schema tokens
```

Wrap any stdio MCP server (100% passive recording by default; add `--compact` to collapse 50+ tools into 2 Meta-Tools, saving up to **95% schema tokens/turn**):

```bash
# Wrap a single MCP server
mcp-gatekeeper wrap --name fs --compact -- npx -y @modelcontextprotocol/server-filesystem /your/repo

# Optional wrap flags: --truncate <chars>, --guard (SSRF/RCE block), --loop-limit <n>
mcp-gatekeeper top                      # Live terminal monitor (htop for MCP)
mcp-gatekeeper logs                     # Inspect call timeline & token usage
mcp-gatekeeper replay <id> --args '{}'  # Re-run any recorded call with edited args
mcp-gatekeeper export <id> --format md  # Export DLP-sanitized bug report (md | json)
mcp-gatekeeper ui                       # Open local Flight Recorder & Firewall console
```

Or scan and wrap your existing `mcp.json` safely with automatic backup:

```bash
mcp-gatekeeper init --dry-run
mcp-gatekeeper init --config /path/to/mcp.json
```

### Path B: Full Gateway (Local Lite Mode — Zero Docker / MySQL / Redis)

Runs out of the box on Node 22's built-in `node:sqlite` and an in-memory wakeup bus:

```bash
pnpm run start:lite
```

In a second terminal, run the 6-step end-to-end walkthrough (Health → JWT → SSE read-only call → Context bloat offload & on-demand artifact fetch → High-risk `drop_table` intercept & REST approval → `/api/metrics`):

```bash
pnpm run demo
```

Open the built-in zero-dependency console at **`http://127.0.0.1:3000/dashboard`**, or launch the standalone **Next.js Console** (`http://127.0.0.1:3001`) below.

---

## Web Console (Next.js Standalone Dashboard)

MCP-Gatekeeper includes a standalone **Next.js 15 (App Router + Tailwind CSS v4)** operations console in [`web/`](./web). Built-in runtime BFF proxy routes (`/api/[...path]`, `/mcp`, `/health`, and unbuffered SSE streaming at `/api/events/stream`) let a single build point to any `GATEWAY_API_URL` at runtime.

![MCP-Gatekeeper Next.js Dashboard — Approvals & Circuit Breakers](./docs/dashboard-overview.png)

<details>
<summary>More screenshots: Interactive MCP Playground</summary>

![MCP-Gatekeeper Next.js Dashboard — MCP Playground](./docs/dashboard-playground.png)

</details>

- **6 Operational Modules**: Approvals & Circuit Breakers, Flight Recorder & Replay Inspector, MCP Playground (5 built-in security/policy presets + `Ctrl/⌘ + Enter`), Jobs & FTS5 Artifact Search, Dynamic Hot-Reload Policies, and Immutable Audit & OTel GenAI Traces.
- **UX Highlights**: Live SSE status indicator, collapsible JWT session panel, clickable KPI cards with warning states, dark/light theme toggle, and non-blocking toast notifications.

```bash
# Development (proxies to http://127.0.0.1:3000 by default)
pnpm --dir web install
pnpm web:dev

# Production standalone server (build once, set GATEWAY_API_URL at runtime)
pnpm web:build
GATEWAY_API_URL=http://127.0.0.1:3000 pnpm web:start
```

> A zero-dependency fallback console remains embedded in the Fastify gateway at `GET /dashboard`.

---

## Architecture & Engineering Guarantees

```text
[Claude Code / Cursor / Custom Agent / CLI]
                  │  MCP Streamable HTTP / SSE (progress keepalive + async job_id handoff)
                  ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  MCP-Gatekeeper Core (Headless API-First — 100% functional without UI)  │
│  ├─ Data Plane    : Policy · Context bloat offload & FTS5 · DLP & Logs  │
│  ├─ Control Plane : High-risk pause (PENDING_APPROVAL, frozen timer)    │
│  ├─ Approval API  : POST /api/approvals/:id/decision (JWT + RBAC/IDOR)  │
│  ├─ Reliable Queue: SKIP LOCKED + Lease Heartbeat + Fence Token         │
│  └─ Resilience    : Transactional Outbox HMAC · Lua Rate Limit · CB     │
└────────────────────────┬────────────────────────────────────────────────┘
                         │                 ▲
                         ▼                 │ REST API / SSE
        [Upstream MCP Servers]       [Slack / Feishu / DingTalk / curl / UI]
      (stdio or Streamable HTTP)
```

- **Crash-safe execution**: Canonical SHA-256 `Idempotency-Key` (`201` / `200` / `409`), MySQL `FOR UPDATE SKIP LOCKED` job claiming, lease heartbeats, and monotonic `fence_token` fencing prevent duplicate side effects across worker crashes.
- **Headless human-in-the-loop**: High-risk calls pause in `PENDING_APPROVAL` with a frozen execution timer; approval notifications are delivered via Transactional Outbox with HMAC signatures to Slack, Feishu, DingTalk, or custom webhooks.
- **Context bloat protection**: Oversized tool outputs are truncated (60/40 head-tail) and offloaded to the Artifact Store with SQLite FTS5 line-level search (`gatekeeper__search_artifact`) for on-demand retrieval.
- **Multi-tenant security & resilience**: Rotating dual JWTs with Redis `jti` revocation, RBAC (`agent` / `approver` / `admin`) preventing self-approval, tenant IDOR guards (`404`), Redis+Lua token bucket rate limiting, and per-upstream 3-state circuit breakers.

---

## Benchmark: Traffic Replay Eval

Run `pnpm run eval` to replay **20 sanitized MCP traffic cases × 3 trials** covering read-only tools, context bloat protection (oversized output truncation + on-demand retrieval), high-risk mutation blocks, and path-traversal attacks:

| Metric | Measured Result |
| :--- | :--- |
| Automated Test Suite (`pnpm test`) | **63 / 63 passing** (SQLite Lite + MySQL 8 & Redis 7) |
| `pass@1` | **100.0%** |
| `pass^3` (all 3 trials consistent) | **100.0%** |
| Local read-only MCP latency | `p50 = 0.27ms`, `p95 = 11.18ms` |
| Context bloat protection (truncation + on-demand retrieval) | `103,767 -> 22,905 chars` (**77.93% / ~20,216 tokens saved**) |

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
| **Upstreams** | `GET/POST /api/upstreams`, `DELETE /:name`, `POST /:name/probe` | Dynamic runtime registration, probing, and removal of upstream MCP servers |
| **Recordings** | `GET /api/recordings`, `/:id`, `POST /:id/replay`, `GET /:id/export` | Flight Recorder timeline, argument-override replay, and DLP-sanitized export |
| **Artifacts** | `GET /api/artifacts/:id`, `/search?q=...` | Full offloaded output & SQLite FTS5 line-level search (`gatekeeper__search_artifact`) |
| **Audit Logs** | `GET /api/audit-logs` | Tenant-scoped immutable security & RBAC audit trail |
| **Observability** | `GET /metrics`, `/api/metrics`, `/api/traces`, `/dashboard` | Prometheus 0.0.4, OTel GenAI spans (OTLP export), tenant stats & built-in fallback UI |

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

- [x] **M0 — Foundation**: Fastify + TypeScript ESM, bounded pools, `/health`, graceful shutdown
- [x] **M1 — Reliable Execution**: Canonical SHA-256 idempotency, MySQL `SKIP LOCKED` + lease heartbeat + `fence_token`, Redis wakeup
- [x] **M2 — MCP Proxy & Auth**: Built-in read-only MCP server, `/mcp` Streamable HTTP/SSE proxy + disconnect resume, rotating JWT + IDOR isolation
- [x] **M3 — Approvals & Resilience**: High-risk pause (frozen timer), Transactional Outbox HMAC webhooks, REST approval API, `X-Trace-Id`, Redis+Lua rate limit, 3-state circuit breaker
- [x] **M4 — Context & Eval**: Context bloat protection (oversized output truncation + on-demand Artifact/FTS5 retrieval), 20-case replay eval (`pass@1` / `pass^3`), `/api/metrics`, zero-config SQLite mode, Docker & GitHub Actions CI
- [x] **v0.3 — Flight Recorder, CLI & Console**: `doctor` audit, `wrap --compact` Meta-Tool compression, `top`/`logs`/`replay`/`export` CLI, RBAC + immutable audit logs + output DLP, dynamic `/api/upstreams`, standalone Next.js 15 Dashboard

---

## License

[MIT](./LICENSE) © 2026 gungunj
