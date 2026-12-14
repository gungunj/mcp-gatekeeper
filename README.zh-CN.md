# MCP-Gatekeeper

[English](./README.md) | **简体中文**

**MCP 工具调用代理与安全网关 — 录制、回放、审批高危操作，并自动压缩超长输出**

[![CI](https://github.com/gungunj/mcp-gatekeeper/actions/workflows/ci.yml/badge.svg)](https://github.com/gungunj/mcp-gatekeeper/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22-339933.svg)](https://nodejs.org/)

![MCP-Gatekeeper 演示](./docs/demo.gif)

---

## 为什么需要 MCP-Gatekeeper？

现有的 MCP 安全工具多停留在**运行前静态检查**（扫描 `mcp.json` 密钥或 `@latest`）。但当 AI Agent 真正跑起来后，生产环境的事故全部发生在**运行时**：

| 能力维度 | 直连 MCP Server | 静态配置 Linter | **MCP-Gatekeeper** |
| :--- | :---: | :---: | :---: |
| 运行时拦截高危写/删工具（`drop_*` / `delete_*` / `deploy_*`） | ❌ | ❌ | ✅ 挂起审批 + 冻结执行计时 |
| Headless 审批（Webhook / IM 机器人 / REST API / 可选控制台） | ❌ | ❌ | ✅ Transactional Outbox + HMAC |
| 进程崩溃 / 断线重连防重复写入 | ❌ | ❌ | ✅ 幂等键 + `SKIP LOCKED` + `fence_token` |
| 超长工具输出防撑爆上下文 & 保 Prefix Cache | ❌ | ❌ | ✅ 60/40 截断落盘 Artifact（**实测省 77.9% Token**） |
| 多租户安全隔离 & 限流熔断 | ❌ | ❌ | ✅ JWT 双 Token 轮换 + RBAC 角色隔离（防 Agent 自审批）+ 令牌桶 + 三态熔断 |
| 参数深度检查 & 运行时输出 DLP 脱敏 | ❌ | ❌ | ✅ SSRF/RCE 硬拦截（`403`）、通用工具内破坏性 SQL 升级审批、自动擦除 AWS/JWT/PEM 密钥 |
| 审计日志、可观测与动态上游管理 | ❌ | ❌ | ✅ 不可变 `audit_logs`、Prometheus + OTel GenAI、Slack/飞书/钉钉 Webhook、`/api/upstreams` 热管理 |

---

## 快速上手：配置体检与调用录制（`doctor` / `wrap --compact` / `top`）

一条命令扫描本机 Claude Code / Cursor 的 `mcp.json`，直接给出**安全评分卡（明文密钥 / `@latest` 供应链风险 / HTTP 传输）**与**每轮对话白烧的 Context Token 账单**：

```bash
mcp-gatekeeper doctor                   # 1 秒出安全 & Context Token 体检评分卡
mcp-gatekeeper doctor --live            # 真实探测上游 MCP 计算精确工具 Schema Token
```

零侵入包裹任意 stdio MCP Server（默认 100% 原样透传；加 `--compact` 把几十个工具压缩成 2 个 Meta-Tool，**省 95% Schema Token**）：

```bash
mcp-gatekeeper wrap --name fs --compact -- npx -y @modelcontextprotocol/server-filesystem /your/repo

mcp-gatekeeper top                      # 终端实时监控（htop for MCP）
mcp-gatekeeper logs                     # 查看调用时间线与 Token 账单
mcp-gatekeeper replay <id> --args '{}'  # 改参一键真实重放排障
mcp-gatekeeper export <id> --format md  # 导出 DLP 脱敏后的排障报告
mcp-gatekeeper ui                       # 一键拉起本地可视化回放与审批控制台
```

## 本地单机模式（无需 Docker / MySQL / Redis）

使用 Node 22 内置 `node:sqlite` + 内存唤醒，一条命令直接跑起完整网关与控制台：

```bash
pnpm install
pnpm run start:lite
# 另开终端跑一键 6 步全链路演示：
pnpm run demo
```

浏览器打开内置零依赖控制台：`http://127.0.0.1:3000/dashboard`，或启动下方独立的 **Next.js 控制台**（`http://127.0.0.1:3001`）。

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

# 生产 Standalone 启动（支持运行时通过 GATEWAY_API_URL 指定网关）
pnpm web:build
GATEWAY_API_URL=http://127.0.0.1:3000 pnpm web:start
```

> Fastify 网关内置的零依赖兜底控制台仍保留在 `GET /dashboard`。

---

## 架构总览

```text
[Claude Code / Cursor / Custom Agent / CLI]
                  │  MCP Streamable HTTP / SSE（短等待 SSE 保活，长任务返回 job_id）
                  ▼
┌──────────────────────────────────────────────────────────────────────┐
│  MCP-Gatekeeper Core（Headless API-First，无前端亦可 100% 完整运行）  │
│  ├─ 数据面：工具策略路由 · 60/40 输出截断落盘 Artifact · 流量脱敏录制  │
│  ├─ 控制面：高危工具落库 PENDING_APPROVAL · 冻结执行计时              │
│  ├─ 审批 API：POST /api/approvals/:id/decision（JWT 双 Token + IDOR） │
│  ├─ 执行队列：SKIP LOCKED + Lease Fencing 异步执行慢 MCP 工具         │
│  └─ 治理与通知：Transactional Outbox HMAC Webhook · 令牌桶 · 熔断器   │
└────────────────────────┬─────────────────────────────────────────────┘
                         │             ▲
                         ▼             │ REST API / SSE
      [Upstream MCP Servers]      [Optional Gateway Dashboard / IM Bot]
```

---

## 实测流量回放 Eval（`pnpm run eval`）

内置 20 条脱敏流量（只读工具、超长文件 60/40 落盘、高危策略拦截、路径穿越防御）执行 `3` 轮回放：

| 指标 | 实测结果 |
| :--- | :--- |
| 自动化测试套件 | **63/63 全部通过**（含 Doctor、Meta-Tool 压缩、Flight Recorder 与真实 MySQL/Redis） |
| `pass@1` / `pass^3`（20 用例 × 3 轮） | **100.0% / 100.0%** |
| 本地只读 MCP 延迟 | `p50 = 0.27ms`，`p95 = 11.18ms` |
| 60/40 超长落盘上下文压缩 | `103,767 -> 22,905 chars`（节省 **77.93% / ~20,216 tokens**） |

---

## 生产高可用模式（MySQL 8 + Redis 7 / Docker）

```bash
cp .env.example .env
docker compose up -d --wait
pnpm db:migrate
pnpm dev
# 或一键容器化拉起完整栈（MySQL + Redis + Gateway + Next.js Dashboard 3001 端口）：
docker compose --profile full up -d --build
```

---

## License

[MIT](./LICENSE) © 2026 gungunj
