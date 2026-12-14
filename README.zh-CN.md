# MCP-Gatekeeper

**MCP 工具调用代理与安全网关 — 录制、回放、审批高危操作，并自动压缩超长输出。**

[English](./README.md) | **简体中文**

[![CI](https://github.com/gungunj/mcp-gatekeeper/actions/workflows/ci.yml/badge.svg)](https://github.com/gungunj/mcp-gatekeeper/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22-339933.svg)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/Tests-63%20passing-brightgreen.svg)](#实测流量回放-eval)

![MCP-Gatekeeper 演示](./docs/demo.gif)

---

## 为什么需要 MCP-Gatekeeper？

现有的 MCP 安全工具大多停留在**运行前静态检查**（扫描 `mcp.json` 明文密钥或 `@latest`）。但当 AI Agent 跑起来后，真正的事故发生在**运行时**：

1. **高危操作无声执行**：只读工具应该毫秒级放行，而 `drop_table`、`delete_customer`、`write_config`、`deploy_service` 这类破坏性写/删操作必须挂起等待人工审批，且不能强绑定某一种前端 UI。
2. **上下文膨胀与 Schema 烧 Token**：加载几十个工具定义每轮都在消耗 Schema Token，一次 50KB 的日志或 lockfile 输出更是会直接打穿 Prompt Cache。
3. **崩溃重试导致重复写入，且难以排障**：长耗时 MCP 调用断线、Worker OOM 或客户端重试容易引发重复副作用；出了问题又没有调用录制和改参重放手段。

| 能力维度 | 直连 MCP Server | 静态配置 Linter | **MCP-Gatekeeper** |
| :--- | :---: | :---: | :---: |
| **高危工具运行时审批**（`drop_*` / `delete_*` / `deploy_*`） | ❌ | ❌ | ✅ 挂起执行 + Headless 审批（Webhook / IM / REST / 控制台） |
| **上下文与 Schema 省 Token** | ❌ | ❌ | ✅ Meta-Tool 压缩（**省 95% Schema Token**）+ 大输出截断与按需检索（**省 77.9% 输出 Token**） |
| **调用录制与排障（Flight Recorder）** | ❌ | ❌ | ✅ 全量录制、终端 `top` 实时监控、改参 `replay`、DLP 脱敏 `export` |
| **参数深度检查与输出 DLP 脱敏** | ❌ | ❌ | ✅ SSRF/RCE 硬拦截（`403`）、破坏性 SQL 升级审批、自动擦除 AWS/JWT/PEM 密钥 |
| **防重放与多租户隔离** | ❌ | ❌ | ✅ 幂等执行、断线续传、多租户 RBAC、限流与熔断 |
| **可观测与动态上游管理** | ❌ | ❌ | ✅ 不可变审计日志、Prometheus + OTel GenAI、`/api/upstreams` 热管理 |

---

## 快速上手

根据使用场景选择对应路径：

- **路径 A — 本地 CLI（个人 / IDE 零侵入套壳）**：直接包裹 Claude Code / Cursor 现有的 stdio MCP Server，使用 `doctor` 体检、调用录制回放和 `--compact` Schema 压缩。
- **路径 B — 完整网关模式（单机 Lite / 生产高可用）**：启动 HTTP/SSE MCP 代理网关，开启高危审批流、多租户 RBAC 与 Web 控制台。

### 环境准备

需要 **Node.js >= 22** 与 **pnpm**：

```bash
git clone https://github.com/gungunj/mcp-gatekeeper.git
cd mcp-gatekeeper
pnpm install
pnpm run build

# 可选：全局链接 `mcp-gatekeeper` 命令（否则可直接运行 `node dist/cli.js ...`）
pnpm link --global
```

### 路径 A：本地 CLI（配置体检、录制回放与 Schema 压缩）

一条命令扫描本机 Claude Code / Cursor 的 `mcp.json`，输出安全评分卡（明文密钥 / `@latest` 风险 / HTTP 传输）与每轮对话的 Context Token 账单：

```bash
mcp-gatekeeper doctor                   # 1 秒输出安全 & Context Token 体检评分卡
mcp-gatekeeper doctor --live            # 真实探测上游 MCP 计算精确工具 Schema Token
```

零侵入包裹任意 stdio MCP Server（默认 100% 透传录制；加上 `--compact` 可把几十个工具压缩为 2 个 Meta-Tool，**每轮省 95% Schema Token**）：

```bash
# 包裹单个 MCP Server
mcp-gatekeeper wrap --name fs --compact -- npx -y @modelcontextprotocol/server-filesystem /your/repo

# 可选参数：--truncate <chars>（超长输出截断）、--guard（SSRF/RCE 拦截）、--loop-limit <n>（死循环熔断）
mcp-gatekeeper top                      # 终端实时监控（htop for MCP）
mcp-gatekeeper logs                     # 查看调用时间线与 Token 消耗
mcp-gatekeeper replay <id> --args '{}'  # 改参重放任意历史调用
mcp-gatekeeper export <id> --format md  # 导出 DLP 脱敏后的排障报告（md | json）
mcp-gatekeeper ui                       # 拉起本地可视化回放与审批控制台
```

也可以自动扫描并接管现有 `mcp.json`（自动备份原配置）：

```bash
mcp-gatekeeper init --dry-run
mcp-gatekeeper init --config /path/to/mcp.json
```

### 路径 B：完整网关（本地单机模式 — 无需 Docker / MySQL / Redis）

使用 Node 22 内置 `node:sqlite` + 内存唤醒总线，一条命令跑起完整网关与控制台：

```bash
pnpm run start:lite
```

在第二个终端运行 6 步全链路演示（健康检查 → JWT 签发 → SSE 只读调用 → 上下文防膨胀落盘与按需检索 → 高危 `drop_table` 拦截与 REST 审批 → `/api/metrics`）：

```bash
pnpm run demo
```

浏览器打开内置零依赖控制台 **`http://127.0.0.1:3000/dashboard`**，或启动下方独立的 **Next.js 控制台**（`http://127.0.0.1:3001`）。

---

## Web 控制台（Next.js Standalone Dashboard）

项目在 [`web/`](./web) 目录下提供独立的 **Next.js 15（App Router + Tailwind CSS v4）** 运维控制台，内置运行时 BFF 代理路由（`/api/[...path]`、`/mcp`、`/health` 以及零缓冲的 `/api/events/stream` SSE 流式转发），支持一次构建并通过 `GATEWAY_API_URL` 指向任意网关实例。

![MCP-Gatekeeper Next.js 控制台 — 审批队列与熔断器总览](./docs/dashboard-overview.png)

<details>
<summary>展开查看更多截图：交互式 MCP Playground</summary>

![MCP-Gatekeeper Next.js 控制台 — MCP Playground](./docs/dashboard-playground.png)

</details>

- **六大运维模块**：Approvals & Circuit Breakers（待审批队列与熔断器卡片）、Flight Recorder（录制时间线与改参重放）、MCP Playground（5 组安全/风控预设 + `Ctrl/⌘ + Enter` 快捷发送）、Jobs & FTS5 Search（任务筛选与行级全文检索）、Dynamic Policies（热重载策略）、Audit & OTel Traces（不可变审计日志与耗时分布）。
- **交互体验**：实时 SSE 状态脉动指示、可折叠 JWT 会话面板、可点击 KPI 警示卡片、亮/暗主题切换与非阻塞 Toast 提示。

```bash
# 本地开发（默认代理至 http://127.0.0.1:3000）
pnpm --dir web install
pnpm web:dev

# 生产 Standalone 启动（一次构建，运行时通过 GATEWAY_API_URL 指定网关）
pnpm web:build
GATEWAY_API_URL=http://127.0.0.1:3000 pnpm web:start
```

> Fastify 网关内置的零依赖兜底控制台仍保留在 `GET /dashboard`。

---

## 架构与工程可靠性保障

```text
[Claude Code / Cursor / Custom Agent / CLI]
                  │  MCP Streamable HTTP / SSE（短等待 SSE 保活，长任务返回 job_id）
                  ▼
┌──────────────────────────────────────────────────────────────────────┐
│  MCP-Gatekeeper Core（Headless API-First，无前端亦可 100% 完整运行）  │
│  ├─ 数据面：策略路由 · 上下文防膨胀（截断+FTS5检索） · DLP 与录制     │
│  ├─ 控制面：高危工具落库 PENDING_APPROVAL · 冻结执行计时              │
│  ├─ 审批 API：POST /api/approvals/:id/decision（JWT + RBAC/IDOR）    │
│  ├─ 执行队列：SKIP LOCKED + Lease Heartbeat + Fence Token            │
│  └─ 治理与通知：Transactional Outbox HMAC · Lua 限流 · 三态熔断器     │
└────────────────────────┬─────────────────────────────────────────────┘
                         │             ▲
                         ▼             │ REST API / SSE
        [Upstream MCP Servers]    [Slack / 飞书 / 钉钉 / curl / 控制台]
      (stdio 或 Streamable HTTP)
```

- **崩溃安全与防重复执行**：基于规范化 SHA-256 `Idempotency-Key`（`201` / `200` / `409`）、MySQL `FOR UPDATE SKIP LOCKED` 抢占、租约心跳与单调递增 `fence_token`，避免 Worker 崩溃或客户端重试造成重复写入。
- **Headless 人工审批闭环**：高危工具落库 `PENDING_APPROVAL` 并冻结执行超时计时；通过 Transactional Outbox + HMAC 签名将审批通知推送至 Slack、飞书、钉钉或自定义 Webhook。
- **上下文防膨胀**：超长工具输出自动执行 60/40 头尾截断并落盘 Artifact Store，配合 SQLite FTS5 行级全文检索（`gatekeeper__search_artifact`）按需拉取，兼顾 Prompt Cache 命中率与信息完整度。
- **多租户安全与韧性**：双 JWT 轮换 + Redis `jti` 黑名单注销、RBAC（`agent` / `approver` / `admin`）防止 Agent 自审批、租户 IDOR 隔离（`404`）、Redis+Lua 令牌桶限流与按上游隔离的三态熔断器。

---

## 实测流量回放 Eval

运行 `pnpm run eval`，使用内置 20 条脱敏流量（只读工具、上下文防膨胀大输出截断与按需检索、高危策略拦截、路径穿越防御）执行 `3` 轮回放：

| 指标 | 实测结果 |
| :--- | :--- |
| 自动化测试套件（`pnpm test`） | **63 / 63 全部通过**（含 SQLite Lite、Doctor、Meta-Tool、Flight Recorder 与真实 MySQL 8 / Redis 7） |
| `pass@1` | **100.0%** |
| `pass^3`（3 轮结果完全一致） | **100.0%** |
| 本地只读 MCP 延迟 | `p50 = 0.27ms`，`p95 = 11.18ms` |
| 上下文防膨胀（大输出截断 + 按需检索） | `103,767 -> 22,905 chars`（节省 **77.93% / ~20,216 tokens**） |

---

## API 一览

| 模块 | 接口 | 说明 |
| :--- | :--- | :--- |
| **健康检查** | `GET /health` | 并发探测数据库与缓存连通性及延迟 |
| **身份认证** | `POST /api/auth/token`, `/refresh`, `/revoke` | `X-API-Key` 签发双 JWT、Refresh 轮换、Redis `jti` 黑名单注销 |
| **MCP 代理** | `POST /mcp` | JSON-RPC 2.0（`initialize` / `tools/list` / `tools/call`），支持 SSE 进度与异步交接 |
| **SSE 续传** | `GET /mcp/jobs/:id/events` | 租户隔离的断线重连流，支持 `Last-Event-ID` |
| **任务队列** | `POST /api/jobs`, `GET /api/jobs/:id` | 规范化 SHA-256 `Idempotency-Key` 幂等提交（`201` / `200` / `409`） |
| **审批决策** | `GET /api/approvals`, `POST /api/approvals/:id/decision` | Headless `APPROVED` / `REJECTED` 审批，防重复点击 `409` 与跨租户 IDOR `404` |
| **策略管理** | `GET/POST/DELETE /api/policies` | 按租户热更新 `REQUIRE_APPROVAL` / `ALLOW` 规则（无需重启） |
| **动态上游** | `GET/POST /api/upstreams`, `DELETE /:name`, `POST /:name/probe` | 运行时动态注册、连通性探测与注销上游 MCP Server |
| **调用录制** | `GET /api/recordings`, `/:id`, `POST /:id/replay`, `GET /:id/export` | Flight Recorder 时间线、改参重放与 DLP 脱敏报告导出 |
| **Artifact 检索** | `GET /api/artifacts/:id`, `/search?q=...` | 查看完整落盘输出与 SQLite FTS5 行级检索（`gatekeeper__search_artifact`） |
| **审计日志** | `GET /api/audit-logs` | 按租户隔离的不可变安全与 RBAC 审计流水 |
| **可观测性** | `GET /metrics`, `/api/metrics`, `/api/traces`, `/dashboard` | Prometheus 0.0.4、OTel GenAI Span（支持 OTLP 导出）、租户统计与内置兜底界面 |

---

## 生产高可用模式（MySQL 8 + Redis 7 / Docker）

适用于多 Worker 高可用部署（启用 `FOR UPDATE SKIP LOCKED`、Redis Pub/Sub 唤醒、Lua 令牌桶与 Transactional Outbox Webhook）：

```bash
cp .env.example .env
docker compose up -d --wait
pnpm db:migrate
pnpm dev
```

或一条命令容器化拉起完整栈（MySQL + Redis + Gateway + Next.js Dashboard 3001 端口）：

```bash
docker compose --profile full up -d --build
```

---

## 里程碑进度

- [x] **M0 — 基础框架**：Fastify + TypeScript ESM、有界连接池、`/health`、优雅退出
- [x] **M1 — 可靠执行**：规范化 SHA-256 幂等、MySQL `SKIP LOCKED` + 租约心跳 + `fence_token`、Redis 唤醒
- [x] **M2 — MCP 代理与鉴权**：内置只读 MCP Server、`/mcp` Streamable HTTP/SSE 代理与断线续传、双 JWT 轮换与 IDOR 隔离
- [x] **M3 — 审批与韧性**：高危挂起（冻结计时）、Transactional Outbox HMAC Webhook、REST 审批 API、`X-Trace-Id`、Redis+Lua 限流、三态熔断器
- [x] **M4 — 上下文与评测**：上下文防膨胀（大输出截断 + 按需 Artifact/FTS5 检索）、20 条脱敏流量回放评测（`pass@1` / `pass^3`）、`/api/metrics`、零配置 SQLite 模式、Docker 与 GitHub Actions CI
- [x] **v0.3 — Flight Recorder、CLI 与控制台**：`doctor` 体检、`wrap --compact` Meta-Tool 压缩、`top`/`logs`/`replay`/`export` CLI、RBAC + 不可变审计日志 + 输出 DLP、`/api/upstreams` 动态上游管理、独立 Next.js 15 Dashboard

---

## License

[MIT](./LICENSE) © 2026 gungunj
