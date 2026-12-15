import { access, copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  UpstreamMcpRegistry,
  type UpstreamServerConfig,
} from "../mcp/upstream.js";
import { ToolPolicyEngine } from "../policy/tool-policy.js";
import { scrubTextDlp } from "../security/dlp.js";
import { GATEKEEPER_SERVER_KEY, getCandidateMcpConfigPaths } from "./init.js";

export type FindingSeverity = "CRITICAL" | "HIGH" | "MEDIUM" | "INFO";

export interface DoctorFinding {
  severity: FindingSeverity;
  server: string;
  code: string;
  message: string;
  fix: string;
}

export interface DoctorServerAudit {
  name: string;
  transport: "stdio" | "streamable-http";
  wrapped: boolean;
  liveProbed: boolean;
  toolCount: number;
  highRiskTools: string[];
  estSchemaTokens: number;
  probeError?: string;
}

export interface DoctorReport {
  configPath: string;
  score: number;
  grade: "A+" | "A" | "B" | "C" | "D" | "F";
  serverCount: number;
  wrappedCount: number;
  totalTools: number;
  liveMode: boolean;
  estTokensPerTurn: number;
  compactTokensPerTurn: number;
  estTokenSavingsPct: number;
  /** Estimated monthly input token cost for schemas alone (assumes 4,500 turns/mo @ $3/1M tokens). */
  estMonthlyCostUsd: number;
  estMonthlySavingsUsd: number;
  servers: DoctorServerAudit[];
  findings: DoctorFinding[];
}

export interface DoctorFixOptions {
  configPath?: string;
  dryRun?: boolean;
  /** Wrapper executable command (defaults to `npx` with `-y mcp-gatekeeper`). */
  useGlobalBinary?: boolean;
  guard?: boolean;
  compact?: boolean;
}

export interface DoctorFixResult {
  configPath: string;
  backupPath: string | null;
  wrappedServers: string[];
  skippedServers: string[];
  dryRun: boolean;
}

export interface DoctorOptions {
  configPath?: string;
  live?: boolean;
  probeTimeoutMs?: number;
}

interface RawMcpServerEntry {
  command?: unknown;
  args?: unknown;
  env?: unknown;
  cwd?: unknown;
  url?: unknown;
  headers?: unknown;
}

const COMPACT_META_TOOL_TOKENS = 380;
const ESTIMATED_TOOLS_PER_SERVER = 12;
const ESTIMATED_TOKENS_PER_TOOL = 220;
const ASSUMED_TURNS_PER_MONTH = 4_500; // ~150 turns/day for an active AI IDE developer
const INPUT_COST_USD_PER_MILLION_TOKENS = 3.0; // Claude Sonnet-tier input token price
const SECRET_KEY_PATTERN = /(key|token|secret|password|passwd|auth|credential)/i;

interface ParsedMcpConfig {
  root: Record<string, unknown>;
  serversKey: "mcpServers" | "servers";
  servers: Record<string, RawMcpServerEntry>;
}

function parseMcpConfigDocument(rawContent: string): ParsedMcpConfig {
  const parsed = JSON.parse(rawContent) as Record<string, unknown>;
  if (parsed.mcpServers && typeof parsed.mcpServers === "object" && !Array.isArray(parsed.mcpServers)) {
    return {
      root: parsed,
      serversKey: "mcpServers",
      servers: parsed.mcpServers as Record<string, RawMcpServerEntry>,
    };
  }
  if (parsed.servers && typeof parsed.servers === "object" && !Array.isArray(parsed.servers)) {
    return {
      root: parsed,
      serversKey: "servers",
      servers: parsed.servers as Record<string, RawMcpServerEntry>,
    };
  }
  return { root: parsed, serversKey: "mcpServers", servers: {} };
}

function estimateMonthlyUsd(tokensPerTurn: number): number {
  const monthlyTokens = tokensPerTurn * ASSUMED_TURNS_PER_MONTH;
  return Number(((monthlyTokens / 1_000_000) * INPUT_COST_USD_PER_MILLION_TOKENS).toFixed(2));
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function resolveConfigPath(explicit?: string): Promise<string> {
  if (explicit) return path.resolve(explicit);
  for (const candidate of getCandidateMcpConfigPaths()) {
    if (await fileExists(candidate)) return candidate;
  }
  throw new Error(
    `No mcp.json found in standard locations (${getCandidateMcpConfigPaths().join(", ")}). Pass --config <path>.`,
  );
}

function isWrappedByGatekeeper(name: string, entry: RawMcpServerEntry): boolean {
  if (name === GATEKEEPER_SERVER_KEY) return true;
  const cmd = typeof entry.command === "string" ? entry.command : "";
  const baseCmd = path.basename(cmd);
  const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
  if (baseCmd === "mcp-gatekeeper" || baseCmd === "mcp-gatekeeper.js") return true;
  if (
    args.some(
      (a) =>
        a === "mcp-gatekeeper" ||
        a.endsWith("/mcp-gatekeeper") ||
        a.endsWith("/dist/cli.js") ||
        a.endsWith("/src/cli.ts"),
    )
  ) {
    return true;
  }
  return false;
}

function toUpstreamConfig(name: string, entry: RawMcpServerEntry): UpstreamServerConfig | null {
  if (typeof entry.command === "string" && entry.command.trim()) {
    const args = Array.isArray(entry.args)
      ? entry.args.filter((a): a is string => typeof a === "string")
      : undefined;
    const env =
      entry.env && typeof entry.env === "object" && !Array.isArray(entry.env)
        ? Object.fromEntries(
            Object.entries(entry.env as Record<string, unknown>).filter(
              (p): p is [string, string] => typeof p[1] === "string",
            ),
          )
        : undefined;
    const cwd = typeof entry.cwd === "string" && entry.cwd.trim() ? entry.cwd.trim() : undefined;
    return { name, transport: "stdio", command: entry.command.trim(), args, env, cwd };
  }
  if (typeof entry.url === "string" && entry.url.trim()) {
    const headers =
      entry.headers && typeof entry.headers === "object" && !Array.isArray(entry.headers)
        ? Object.fromEntries(
            Object.entries(entry.headers as Record<string, unknown>).filter(
              (p): p is [string, string] => typeof p[1] === "string",
            ),
          )
        : undefined;
    return { name, transport: "streamable-http", url: entry.url.trim(), headers };
  }
  return null;
}

function computeGrade(score: number): DoctorReport["grade"] {
  if (score >= 95) return "A+";
  if (score >= 85) return "A";
  if (score >= 70) return "B";
  if (score >= 55) return "C";
  if (score >= 40) return "D";
  return "F";
}

/**
 * Audit a Claude Code / Cursor `mcp.json` configuration for runtime security risks
 * (plaintext secrets, unpinned @latest packages, unguarded destructive tools)
 * and Context Window Token Tax.
 */
export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorReport> {
  const configPath = await resolveConfigPath(options.configPath);
  const rawContent = await readFile(configPath, "utf8");
  const { servers: mcpServers } = parseMcpConfigDocument(rawContent);

  const findings: DoctorFinding[] = [];
  const servers: DoctorServerAudit[] = [];
  const policyEngine = new ToolPolicyEngine();
  const liveMode = Boolean(options.live);

  let score = 100;
  let wrappedCount = 0;

  for (const [name, entry] of Object.entries(mcpServers)) {
    if (!entry || typeof entry !== "object") continue;

    const wrapped = isWrappedByGatekeeper(name, entry);
    if (wrapped) wrappedCount += 1;

    const cfg = toUpstreamConfig(name, entry);
    const transport: "stdio" | "streamable-http" = cfg?.transport ?? "stdio";

    // 1. Check plaintext secrets in env / headers
    const secretMap: Record<string, unknown> = {
      ...(entry.env && typeof entry.env === "object" ? (entry.env as Record<string, unknown>) : {}),
      ...(entry.headers && typeof entry.headers === "object"
        ? (entry.headers as Record<string, unknown>)
        : {}),
    };
    const leakedKeys: string[] = [];
    for (const [k, v] of Object.entries(secretMap)) {
      if (typeof v !== "string" || !v.trim()) continue;
      if (v.startsWith("${") || v.startsWith("$")) continue; // env interpolation is safe
      const dlpHit = scrubTextDlp(v).redactedCount > 0;
      const looksLikeSecret = SECRET_KEY_PATTERN.test(k) && v.length >= 12;
      if (dlpHit || looksLikeSecret) {
        leakedKeys.push(k);
      }
    }
    if (leakedKeys.length > 0) {
      score -= 20;
      findings.push({
        severity: "CRITICAL",
        server: name,
        code: "PLAINTEXT_SECRET",
        message: `Plaintext credential(s) in mcp.json: ${leakedKeys.join(", ")}`,
        fix: `Move secrets to environment variables (\${VAR}) and avoid committing mcp.json`,
      });
    }

    // 2. Check unpinned npx @latest supply-chain risk
    if (cfg?.transport === "stdio") {
      const cmdLine = [cfg.command, ...(cfg.args ?? [])].join(" ");
      const usesNpx = /(^|\s)npx(\s|$)/.test(cmdLine);
      const hasLatest = /@latest(\s|$)/.test(cmdLine);
      const hasPinnedVersion = /@[0-9]+\.[0-9]+/.test(cmdLine);
      if (usesNpx && (hasLatest || !hasPinnedVersion)) {
        score -= 10;
        findings.push({
          severity: "HIGH",
          server: name,
          code: "UNPINNED_NPX",
          message: `Unpinned npx package (${hasLatest ? "@latest" : "no version pin"}) risks silent supply-chain updates`,
          fix: `Pin an explicit package version (e.g. @1.2.3) or wrap with mcp-gatekeeper --guard`,
        });
      }
    }

    // 3. Check unencrypted remote HTTP URL
    if (cfg?.transport === "streamable-http") {
      try {
        const u = new URL(cfg.url);
        const isLocal = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1";
        if (u.protocol === "http:" && !isLocal) {
          score -= 15;
          findings.push({
            severity: "HIGH",
            server: name,
            code: "INSECURE_HTTP",
            message: `Remote MCP server uses unencrypted HTTP (${u.origin})`,
            fix: `Switch to HTTPS to protect tool payloads and Bearer tokens in transit`,
          });
        }
      } catch {
        // ignore invalid URL
      }
    }

    // 4. Unguarded server check
    if (!wrapped) {
      score -= 8;
      findings.push({
        severity: "MEDIUM",
        server: name,
        code: "UNGUARDED_SERVER",
        message: `Direct MCP connection has no flight recording, DLP scrubbing, or loop brake`,
        fix: `Wrap with: mcp-gatekeeper wrap --name ${name} --compact -- <original command>`,
      });
    }

    // 5. Tool count & Context Token Tax (live probe or static estimate)
    let toolCount = wrapped ? 2 : ESTIMATED_TOOLS_PER_SERVER;
    let estSchemaTokens = wrapped
      ? COMPACT_META_TOOL_TOKENS
      : ESTIMATED_TOOLS_PER_SERVER * ESTIMATED_TOKENS_PER_TOOL;
    const highRiskTools: string[] = [];
    let liveProbed = false;
    let probeError: string | undefined;

    if (liveMode && cfg) {
      const reg = new UpstreamMcpRegistry([cfg]);
      try {
        const tools = await Promise.race([
          reg.listTools(name),
          new Promise<never>((_, reject) =>
            setTimeout(
              () => reject(new Error("Probe timed out")),
              options.probeTimeoutMs ?? 5_000,
            ),
          ),
        ]);
        liveProbed = true;
        toolCount = tools.length;
        const schemaChars = JSON.stringify(tools).length;
        estSchemaTokens = Math.ceil(schemaChars / 4);

        for (const t of tools) {
          const decision = policyEngine.evaluate(name, t.name);
          if (decision.requireApproval) {
            highRiskTools.push(t.name);
          }
        }
        if (highRiskTools.length > 0 && !wrapped) {
          score -= 12;
          findings.push({
            severity: "HIGH",
            server: name,
            code: "UNGUARDED_HIGH_RISK_TOOLS",
            message: `${highRiskTools.length} destructive/mutating tool(s) exposed without human approval: ${highRiskTools.slice(0, 5).join(", ")}`,
            fix: `Route through mcp-gatekeeper gateway to pause high-risk calls for human approval`,
          });
        }
      } catch (err) {
        probeError = err instanceof Error ? err.message : String(err);
      } finally {
        await reg.closeAll();
      }
    }

    servers.push({
      name,
      transport,
      wrapped,
      liveProbed,
      toolCount,
      highRiskTools,
      estSchemaTokens,
      ...(probeError ? { probeError } : {}),
    });
  }

  const totalTools = servers.reduce((acc, s) => acc + s.toolCount, 0);
  const estTokensPerTurn = servers.reduce((acc, s) => acc + s.estSchemaTokens, 0);
  const compactTokensPerTurn = servers.length > 0 ? COMPACT_META_TOOL_TOKENS : 0;
  const estTokenSavingsPct =
    estTokensPerTurn > compactTokensPerTurn
      ? Number((((estTokensPerTurn - compactTokensPerTurn) / estTokensPerTurn) * 100).toFixed(1))
      : 0;

  if (estTokensPerTurn >= 4_000 && wrappedCount < servers.length) {
    score -= 10;
    findings.push({
      severity: "MEDIUM",
      server: "*",
      code: "CONTEXT_TOKEN_TAX",
      message: `High MCP Context Tax: ~${estTokensPerTurn.toLocaleString()} tokens/turn spent on tool schemas alone`,
      fix: `Enable --compact Meta-Tool mode to compress schemas to ~${compactTokensPerTurn} tokens/turn (-${estTokenSavingsPct}%)`,
    });
  }

  const clampedScore = Math.max(0, Math.min(100, score));
  const estMonthlyCostUsd = estimateMonthlyUsd(estTokensPerTurn);
  const estMonthlySavingsUsd =
    estTokensPerTurn > compactTokensPerTurn
      ? Number(Math.max(0, estMonthlyCostUsd - estimateMonthlyUsd(compactTokensPerTurn)).toFixed(2))
      : 0;

  return {
    configPath,
    score: clampedScore,
    grade: computeGrade(clampedScore),
    serverCount: servers.length,
    wrappedCount,
    totalTools,
    liveMode,
    estTokensPerTurn,
    compactTokensPerTurn,
    estTokenSavingsPct,
    estMonthlyCostUsd,
    estMonthlySavingsUsd,
    servers,
    findings,
  };
}

/**
 * Safely wrap all unguarded stdio MCP servers in an editor config with
 * `mcp-gatekeeper wrap --compact --guard`, creating a timestamped backup first.
 */
export async function fixDoctorConfig(options: DoctorFixOptions = {}): Promise<DoctorFixResult> {
  const configPath = await resolveConfigPath(options.configPath);
  const dryRun = Boolean(options.dryRun);
  const enableCompact = options.compact ?? true;
  const enableGuard = options.guard ?? true;
  const useGlobalBinary = Boolean(options.useGlobalBinary);

  const rawContent = await readFile(configPath, "utf8");
  const doc = parseMcpConfigDocument(rawContent);
  const wrappedServers: string[] = [];
  const skippedServers: string[] = [];
  const nextServers: Record<string, RawMcpServerEntry> = {};

  for (const [name, entry] of Object.entries(doc.servers)) {
    if (!entry || typeof entry !== "object") {
      nextServers[name] = entry;
      skippedServers.push(name);
      continue;
    }

    if (isWrappedByGatekeeper(name, entry) || typeof entry.command !== "string" || !entry.command.trim()) {
      nextServers[name] = entry;
      skippedServers.push(name);
      continue;
    }

    const origCmd = entry.command.trim();
    const origArgs = Array.isArray(entry.args)
      ? entry.args.filter((a): a is string => typeof a === "string")
      : [];

    const wrapFlags = ["wrap", "--name", name];
    if (enableCompact) wrapFlags.push("--compact");
    if (enableGuard) wrapFlags.push("--guard");

    const nextEntry: RawMcpServerEntry = {
      ...entry,
      command: useGlobalBinary ? "mcp-gatekeeper" : "npx",
      args: useGlobalBinary
        ? [...wrapFlags, "--", origCmd, ...origArgs]
        : ["-y", "mcp-gatekeeper", ...wrapFlags, "--", origCmd, ...origArgs],
    };
    nextServers[name] = nextEntry;
    wrappedServers.push(name);
  }

  if (dryRun || wrappedServers.length === 0) {
    return {
      configPath,
      backupPath: null,
      wrappedServers,
      skippedServers,
      dryRun,
    };
  }

  const backupPath = `${configPath}.bak.${Date.now()}`;
  await copyFile(configPath, backupPath);

  const updatedDoc = {
    ...doc.root,
    [doc.serversKey]: nextServers,
  };
  await writeFile(configPath, `${JSON.stringify(updatedDoc, null, 2)}\n`, "utf8");

  return {
    configPath,
    backupPath,
    wrappedServers,
    skippedServers,
    dryRun: false,
  };
}

/**
 * Render a screenshot-friendly terminal Grade Card for `mcp-gatekeeper doctor`.
 */
export function formatDoctorReport(report: DoctorReport): string {
  const bar = "=".repeat(68);
  const lines: string[] = [
    bar,
    `  MCP-Gatekeeper Doctor   |   Grade: ${report.grade} (${report.score}/100)`,
    bar,
    `  Config       : ${report.configPath}`,
    `  MCP Servers  : ${report.serverCount} total (${report.wrappedCount} guarded)`,
    `  Tool Schemas : ${report.totalTools} tools (${report.liveMode ? "live probed" : "estimated; add --live for exact"})`,
    `  Context Tax  : ~${report.estTokensPerTurn.toLocaleString()} tokens/turn` +
      (report.estTokenSavingsPct > 0
        ? ` -> ~${report.compactTokensPerTurn} with --compact (-${report.estTokenSavingsPct}%)`
        : ""),
    `  Est. Spend   : ~$${report.estMonthlyCostUsd.toFixed(2)}/mo on tool schemas` +
      (report.estMonthlySavingsUsd > 0
        ? ` (save ~$${report.estMonthlySavingsUsd.toFixed(2)}/mo with --compact)`
        : ""),
    "",
  ];

  if (report.findings.length === 0) {
    lines.push("  All checks passed! Your MCP setup is guarded and token-efficient.");
  } else {
    lines.push(`  Findings (${report.findings.length}):`);
    for (const f of report.findings) {
      lines.push(`  [${f.severity.padEnd(8)}] (${f.server}) ${f.message}`);
      lines.push(`             Fix: ${f.fix}`);
    }
  }

  lines.push(
    "",
    "  One-Command Fix (auto-backs up your config first):",
    "    npx mcp-gatekeeper doctor --fix --dry-run",
    "    npx mcp-gatekeeper doctor --fix",
    bar,
  );
  return lines.join("\n");
}
