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

当前版本为 **`v0.1.0`（Foundation Skeleton）**，按里程碑逐步演进（未勾选模块尚未实现，严禁虚标）：

- [x] **M0 · 基础设施与健康探测骨架（`v0.1.0`）**：Fastify + TypeScript ESM 工程、Docker Compose（MySQL 8 + Redis 7）、有界连接池、`/health` 并发依赖探测、`SIGINT`/`SIGTERM` 优雅退出与单元测试。
- [x] **M1 · 幂等提交与可强杀断点恢复队列**：`mcp_jobs` / `approvals` DDL（`tenant_id + idempotency_key` 唯一约束）、`FOR UPDATE SKIP LOCKED` 多 Worker 事务领取、Lease Fencing 条件更新与 `ioredis` 任务唤醒。
- [x] **M2 · MCP Streamable HTTP / SSE 代理与鉴权**：接入真实只读 MCP Server、短等待 SSE Progress 保活与断线续接、JWT 双 Token + Redis 主动吊销、服务端 IDOR 租户隔离校验。
- [ ] **M3 · Headless 审批闭环与容错治理**：高危工具挂起（冻结总计时器）+ Webhook 触发 + REST 审批恢复、全链路 `trace_id` 透传、Redis+Lua 令牌桶限流、熔断降级与 Transactional Outbox。
- [ ] **M4 · 60/40 上下文落盘、可观测面板与流量回放 Eval**：超长输出 60% 头 + 40% 尾截断并落盘 Artifact、OTel GenAI / Langfuse 透视、20 条脱敏流量回放 `pass@1 / pass^3` 与 Prompt Cache 降本评测，以及可选 React Gateway Dashboard。

---

## Quick Start (30s Local Setup)

### Prerequisites
- Node.js `>= 20`（当前测试环境：`v22`）
- `pnpm` `>= 9`
- Docker & Docker Compose

### 1. Prepare environment & start MySQL + Redis
```bash
cp .env.example .env
docker compose up -d
```

### 2. Install dependencies & run typecheck / tests
```bash
pnpm install
pnpm run typecheck
pnpm test
```

### 3. Start the gateway & verify `/health`
```bash
pnpm dev
# 在另一个终端验证：
curl -i http://127.0.0.1:3000/health
```

期望返回 `HTTP/1.1 200 OK`：
```json
{
  "service": "mcp-gatekeeper",
  "status": "ok",
  "checks": {
    "mysql": { "ok": true, "latencyMs": 3 },
    "redis": { "ok": true, "latencyMs": 1 }
  },
  "timestamp": "2026-12-09T08:50:00.000Z"
}
```

---

## License

[MIT](./LICENSE) © 2026 gungunj
