# MCP-Gatekeeper

**一条 `npx` 命令：将 MCP 工具 Schema Token 压缩高达 95%、10 秒扫出明文密钥风险，并支持全链路调用录制与回放。**

[English](./README.md) | **简体中文**

[![CI](https://github.com/gungunj/mcp-gatekeeper/actions/workflows/ci.yml/badge.svg)](https://github.com/gungunj/mcp-gatekeeper/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22-339933.svg)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/Tests-passing-brightgreen.svg)](#benchmark-流量回放评测)

![MCP-Gatekeeper Live Demo](./docs/demo.gif)

---

## 10 秒零安装体验

自动扫描你本机的 **Claude Code、Claude Desktop、Cursor、Windsurf 或 VS Code** MCP 配置，算出每轮多烧了多少 Token / 美元，并检测明文密钥泄露：

```bash
# 1. 一键体检本机 MCP 配置（生成安全评分 + Token 浪费账单）
npx mcp-gatekeeper doctor

# 2. 一键修复：自动备份原配置，开启 --compact（省 95% Schema Token）与 --guard 防护
npx mcp-gatekeeper doctor --fix --dry-run
npx mcp-gatekeeper doctor --fix
```

终端体检卡示例：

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

## 为什么需要 MCP-Gatekeeper？

在 Claude Code / Cursor 里挂上 5 个以上 MCP Server 后，静态检查工具无法解决三个真实的运行时痛点：

1. **隐形 Token 账单**：50–100 个工具 Schema 每轮对话白白吃掉 **10,000+ 输入 Token**；工具一旦吐出 50KB 日志或锁文件，Prompt Cache 直接失效。
2. **黑盒排错与死循环**：Agent 陷入工具死循环或中途报错时，没有实时监控、无法编辑参数重放，导出的日志还容易夹带明文 API Key。
3. **高危操作无拦截**：只读查询应毫秒级放行，而 `drop_table`、`delete_customer`、`deploy_service` 或 SSRF/RCE 注入必须硬拦截或进入人工审批。

| 能力对比 | 直连 MCP | 静态 Linter | **MCP-Gatekeeper** |
| :--- | :---: | :---: | :---: |
| **Schema 与输出 Token 压缩** | ❌ | ❌ | ✅ `--compact` Meta-Tool（**省 95% Schema Token**）+ 60/40 裁剪与 FTS5 按需检索（**省 77.9% 输出 Token**） |
| **飞行记录仪（Flight Recorder）** | ❌ | ❌ | ✅ SQLite WAL 全量录制、实时 `top` 监控、改参 `replay` 重放、DLP 脱敏 `export` |
| **运行时防火墙与输出 DLP** | ❌ | ❌ | ✅ 硬拦截 SSRF/RCE/SSH 私钥（`403`）、破坏性 SQL/`.env` 升级审批、输出自动抹除 AWS/JWT/PEM 密钥 |
| **无头人工审批（Human-in-the-Loop）** | ❌ | ❌ | ✅ 高危调用暂停并展示脱敏参数与过期倒计时，支持 Slack/飞书/钉钉/REST/UI 审批 |
| **防重放多租户生产网关** | ❌ | ❌ | ✅ 幂等执行、断线续传、RBAC、限流熔断与 OTel GenAI 链路追踪 |

---

## 个人开发者 CLI 工作流

除了 `doctor --fix` 一键接管，也可以单独包裹任意 stdio MCP Server：

```bash
# 包裹单个 MCP Server，开启 Schema 压缩 + SSRF/RCE 防护 + 死循环熔断
npx mcp-gatekeeper wrap --name fs --compact --guard --loop-limit 5 -- \
  npx -y @modelcontextprotocol/server-filesystem /your/repo

npx mcp-gatekeeper top                      # 终端实时监控（MCP 版 htop）
npx mcp-gatekeeper logs                     # 查看调用时间线与 Token 消耗
npx mcp-gatekeeper replay <id> --args '{}'  # 修改参数重放任意历史调用
npx mcp-gatekeeper export <id> --format md  # 导出 DLP 脱敏后的 Bug 报告（md | json）
npx mcp-gatekeeper ui                       # 启动单进程 Next.js 控制台（:3000/dashboard）
```

---

## 统一 Web 控制台（单进程零 BFF）

运行 `npx mcp-gatekeeper ui`（或 `pnpm run start:lite`），直接打开 **`http://127.0.0.1:3000/dashboard`**。位于 [`web/`](./web) 的 **Next.js 15（App Router + Tailwind CSS v4）** 控制台通过静态导出由 Fastify 网关直接托管——**单进程、零 BFF 转发、零双端维护**。

![MCP-Gatekeeper Next.js Dashboard — Approvals & Circuit Breakers](./docs/dashboard-overview.png)

<details>
<summary>更多截图：交互式 MCP Playground</summary>

![MCP-Gatekeeper Next.js Dashboard — MCP Playground](./docs/dashboard-playground.png)

</details>

- **7 大运维模块**：审批队列与熔断器（直接展示目标工具、DLP 脱敏参数与过期倒计时）、Flight Recorder 与在线 Replay、MCP Playground（5 组内置预设 + `Ctrl/⌘ + Enter`）、任务与 FTS5 产物检索、动态 Upstreams（热注册与 Probe 探测）、动态热更新策略、不可变审计日志与 OTel 链路。

---

## 团队与生产网关（HTTP/SSE 代理 + 审批流）

### 零依赖 Lite Mode（SQLite WAL — 无需 Docker / MySQL / Redis）

```bash
git clone https://github.com/gungunj/mcp-gatekeeper.git
cd mcp-gatekeeper
pnpm install && pnpm --dir web install && pnpm run build:all
pnpm run start:lite
```

另开终端运行 6 步端到端演示（健康检查 → JWT → SSE 只读调用 → 60/40 裁剪与 FTS5 检索 → `drop_table` 高危拦截与审批 → `/api/metrics`）：

```bash
pnpm run demo
```

### 生产高可用模式（MySQL 8 + Redis 7 / 单容器 Docker）

```bash
cp .env.example .env
docker compose --profile full up -d --build
```

- **崩溃安全执行**：规范化 SHA-256 `Idempotency-Key`（`201`/`200`/`409`）、MySQL `FOR UPDATE SKIP LOCKED`、租约续期与单调递增 `fence_token`。
- **无头审批推送**：高危调用暂停在 `PENDING_APPROVAL`（执行计时冻结），MySQL 与 SQLite Lite 模式均支持通过 Transactional Outbox 向 Slack / 飞书 / 钉钉或自定义 Webhook 推送带 HMAC 签名的审批卡片。
- **纵深安全隔离**：生产模式默认密钥 Fail-Fast 拦截、双 JWT 轮换与 `jti` 吊销、RBAC（`agent`/`approver`/`admin`）、租户 IDOR 隔离（`404`）、反编码绕过参数检测、上游注册 SSRF 防护与输出 DLP 脱敏。

---

## Benchmark：流量回放评测

运行 `pnpm run eval` 回放 **20 个脱敏 MCP 真实流量用例 × 3 轮**：

| 指标 | 实测结果 |
| :--- | :--- |
| `pass@1` | **100.0%** |
| `pass^3`（3 轮全部一致） | **100.0%** |
| 本地只读 MCP 代理延迟 | `p50 = 0.27ms`，`p95 = 11.18ms` |
| Schema 压缩（`--compact`） | **单轮最高节省 95% Schema Token** |
| 超长输出保护（60/40 + FTS5） | `103,767 -> 22,905 chars`（**节省 77.93% / 约 20,216 Tokens**） |

---

## License

[MIT](./LICENSE) © 2026 gungunj
