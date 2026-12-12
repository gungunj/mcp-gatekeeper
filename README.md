# MCP-Gatekeeper

**Headless API-First MCP 运行时安全执行网关（Webhook 审批 · 可强杀断点恢复 · 60/40 输出落盘 · 流量回放 Eval）**

A headless, API-first runtime security and reliable execution gateway for Model Context Protocol (MCP) tools — built with **Node.js / TypeScript (Fastify + `mysql2` + `ioredis`)** + **React / TypeScript** + **MySQL 8 / Redis 7**.

---

## Why MCP-Gatekeeper? (vs. Pre-Run Config Linters)

现有的 MCP 安全工具多停留在**运行前静态检查**（例如扫描本地 `mcp.json` 中的明文密钥、危险命令行或 `@latest` 未锁定版本）。但当 AI Agent 真正跑起来之后，生产环境真正的风险发生在**运行时**：

1. **高危写/删操作失控**：只读工具应毫秒级放行，但删库、提 PR、改配置、发消息等高危 MCP 工具不能由模型静默直连执行，也不能强绑定某一个 Web 页面（Agent 可能是 CLI、IDE 或后台任务）。
2. **慢工具与进程崩溃导致重复写入**：长耗时 MCP 调用在中途断连、OOM 或 Worker 重启时，极易引发连接池占满、并发抢占撞车或外部写操作重放。
3. **超大工具输出撑爆上下文与缓存**：一次返回几万字符的搜索/日志输出会瞬间击穿 Context Window 并破坏 Prefix Prompt Caching。

**MCP-Gatekeeper** 站在运行时数据面与控制面上，提供可落库、可审计、可恢复、可接入任意审批端（REST API / Webhook / 可选控制台）的 MCP 执行闸门。

---

## Architecture

```text
[Claude Code / Cursor / Custom Agent / CLI]
                  │  MCP Streamable HTTP / SSE（短等待 SSE 保活，长任务返回 job_id）
                  ▼
┌──────────────────────────────────────────────────────────────────────┐
│  MCP-Gatekeeper Core（Headless API-First，无前端亦可 100% 完整运行）  │
│  ├─ 数据面：工具白名单路由 · 60/40 输出截断落盘 Artifact · 流量录制    │
│  ├─ 控制面：高危工具落 MySQL (PENDING_APPROVAL) · 冻结执行计时         │
│  ├─ 审批 API：POST /api/approvals/:id/decision（JWT 双 Token + IDOR） │
│  ├─ 执行队列：MySQL SKIP LOCKED + Lease Fencing 异步执行慢 MCP 工具   │
│  └─ 通知扩展：挂起事件触发 Webhook（可接 IM 机器人 / curl / 外部工作流）│
└────────────────────────┬─────────────────────────────────────────────┘
                         │             ▲
                         ▼             │ REST API / SSE（官方默认客户端）
      [Upstream MCP Servers]      [Optional React Gateway Dashboard]
     （GitHub / DB / FS 等）        规则策略 · 审批队列 · Trace/Cache · Eval
```

---

## Core Design Highlights & Roadmap

M0 ~ M4 全量里程碑均已实现并通过 **42 项单元/集成测试**与 **20 条流量回放评测**：

- [x] **M0 · 基础设施与健康探测骨架**：Fastify + TypeScript ESM 工程、Docker Compose（MySQL 8 + Redis 7）、有界连接池、`/health` 并发依赖探测、`SIGINT`/`SIGTERM` 优雅退出。
- [x] **M1 · 幂等提交与可强杀断点恢复队列**：`mcp_jobs` / `approvals` DDL（`tenant_id + idempotency_key` 唯一约束）、`FOR UPDATE SKIP LOCKED` 多 Worker 事务领取、Lease Fencing 条件更新与 `ioredis` 任务唤醒。
- [x] **M2 · MCP Streamable HTTP / SSE 代理与鉴权**：内置真实只读 MCP Server、`/mcp` 短等待 SSE Progress 保活与 `/mcp/jobs/:id/events` 断线续接、JWT 双 Token 轮换 + Redis 主动吊销、服务端 IDOR 租户隔离校验。
- [x] **M3 · Headless 审批闭环与容错治理**：高危工具挂起（`queued_at = NULL` 冻结执行计时）+ Transactional Outbox HMAC Webhook 投递 + REST 审批恢复、全链路 `X-Trace-Id` 透传、Redis+Lua 原子令牌桶限流与上游三态熔断器。
- [x] **M4 · 60/40 上下文落盘、可观测面板与流量回放 Eval**：超长输出 60% 头 + 40% 尾截断并落盘租户隔离 Artifact、`/api/metrics` 指标聚合、20 条脱敏流量回放 `pass@1 / pass^3` 与上下文降本评测，以及可选 API-First Gateway Dashboard（`/dashboard`）。

---

## Traffic Replay Eval Benchmark (`pnpm run eval`)

在内置 20 条脱敏流量（只读工具、超长文件 60/40 落盘、高危写/删拦截、路径穿越与未知上游防御）上执行 `3` 轮回放的实测结果：

| 指标 | 实测结果 |
| :--- | :--- |
| 用例数 × 回放轮次 | `20 cases × 3 trials` |
| `pass@1` | **100.0%** |
| `pass^3`（3 轮全通一致性） | **100.0%** |
| 延迟分布（本地只读 MCP） | `p50 = 0.27ms`，`p95 = 11.18ms` |
| 60/40 超长落盘上下文压缩 | `103,767 -> 22,905 chars`（节省 **77.93% / ~20,216 tokens**） |

---

## API Overview

| 分类 | 接口 | 说明 |
| :--- | :--- | :--- |
| **健康探测** | `GET /health` | 并发探测 MySQL 与 Redis 连通性及延迟 |
| **鉴权** | `POST /api/auth/token` / `refresh` / `revoke` | `X-API-Key` 签发双 Token、Refresh 轮换、Redis `jti` 主动吊销 |
| **MCP 代理** | `POST /mcp` | JSON-RPC 2.0（`initialize` / `tools/list` / `tools/call`），支持 SSE 保活与异步 `job_id` 交接 |
| **断线续接** | `GET /mcp/jobs/:id/events` | 支持 `Last-Event-ID` 的租户隔离 SSE 续接流 |
| **任务队列** | `POST /api/jobs` · `GET /api/jobs/:id` | `Idempotency-Key` 幂等提交（防重 / 改参 `409`）与状态查询 |
| **Headless 审批** | `GET /api/approvals` · `POST /api/approvals/:id/decision` | 审批队列查询与 `APPROVED / REJECTED` 裁决（防双击 `409`、防 IDOR `404`） |
| **Artifact** | `GET /api/artifacts/:id` | 租户隔离拉取被 60/40 截断落盘的完整原始输出 |
| **可观测 & UI** | `GET /api/metrics` · `GET /dashboard` | 租户级任务/审批/Outbox/熔断器实时汇总与可选 Web 控制台 |

---

## Quick Start (60s Local Walkthrough)

### Prerequisites
- Node.js `>= 20`（当前测试环境：`v22`）
- `pnpm` `>= 9`
- Docker & Docker Compose

### 1. Prepare environment, start MySQL + Redis & migrate schema
```bash
cp .env.example .env
docker compose up -d --wait
pnpm install
pnpm db:migrate
```

### 2. Verify typecheck, full test suite (42 tests) & 20-case eval
```bash
pnpm run typecheck
pnpm test
pnpm run eval
```

### 3. Start the gateway & run the 1-command live demo
```bash
# 终端 1：启动网关与内置只读 MCP Worker
pnpm dev

# 终端 2：一键跑通 JWT -> SSE 只读 -> 60/40 落盘拉原文 -> 高危拦截审批 -> Metrics
pnpm run demo
```

启动后也可在浏览器打开可选控制台：`http://127.0.0.1:3000/dashboard`。

---

## License

[MIT](./LICENSE) © 2026 gungunj
