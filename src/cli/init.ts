import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { UpstreamServerConfig } from "../mcp/upstream.js";

export interface InitOptions {
  configPath?: string;
  outPath?: string;
  gatewayUrl?: string;
  dryRun?: boolean;
  keepOriginals?: boolean;
}

export interface InitResult {
  configPath: string;
  outPath: string;
  backupPath: string | null;
  importedServers: UpstreamServerConfig[];
  skippedServers: string[];
  dryRun: boolean;
}

interface RawMcpServerEntry {
  command?: unknown;
  args?: unknown;
  env?: unknown;
  cwd?: unknown;
  url?: unknown;
  headers?: unknown;
}

interface RawMcpConfigFile {
  mcpServers?: Record<string, RawMcpServerEntry>;
  [key: string]: unknown;
}

export const DEFAULT_UPSTREAMS_PATH = ".gatekeeper/upstreams.json";
export const GATEKEEPER_SERVER_KEY = "mcp-gatekeeper";

export function getCandidateMcpConfigPaths(cwd = process.cwd()): string[] {
  const home = os.homedir();
  const platform = process.platform;
  const claudeDesktopPath =
    platform === "darwin"
      ? path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")
      : platform === "win32"
        ? path.join(
            process.env.APPDATA || path.join(home, "AppData", "Roaming"),
            "Claude",
            "claude_desktop_config.json",
          )
        : path.join(home, ".config", "Claude", "claude_desktop_config.json");

  return [
    path.join(cwd, ".mcp.json"),
    path.join(cwd, ".cursor", "mcp.json"),
    path.join(cwd, ".vscode", "mcp.json"),
    path.join(home, ".cursor", "mcp.json"),
    path.join(home, ".claude.json"),
    claudeDesktopPath,
    path.join(home, ".codeium", "windsurf", "mcp_config.json"),
  ];
}

function parseRawEntry(name: string, entry: RawMcpServerEntry): UpstreamServerConfig | null {
  if (!entry || typeof entry !== "object") return null;

  if (typeof entry.command === "string" && entry.command.trim().length > 0) {
    const args = Array.isArray(entry.args)
      ? entry.args.filter((a): a is string => typeof a === "string")
      : undefined;
    const env =
      entry.env && typeof entry.env === "object" && !Array.isArray(entry.env)
        ? Object.fromEntries(
            Object.entries(entry.env as Record<string, unknown>).filter(
              (pair): pair is [string, string] => typeof pair[1] === "string",
            ),
          )
        : undefined;
    const cwd = typeof entry.cwd === "string" && entry.cwd.trim() ? entry.cwd.trim() : undefined;

    return {
      name,
      transport: "stdio",
      command: entry.command.trim(),
      ...(args ? { args } : {}),
      ...(env ? { env } : {}),
      ...(cwd ? { cwd } : {}),
    };
  }

  if (typeof entry.url === "string" && entry.url.trim().length > 0) {
    const headers =
      entry.headers && typeof entry.headers === "object" && !Array.isArray(entry.headers)
        ? Object.fromEntries(
            Object.entries(entry.headers as Record<string, unknown>).filter(
              (pair): pair is [string, string] => typeof pair[1] === "string",
            ),
          )
        : undefined;

    return {
      name,
      transport: "streamable-http",
      url: entry.url.trim(),
      ...(headers ? { headers } : {}),
    };
  }

  return null;
}

async function resolveTargetConfigPath(explicitPath?: string): Promise<string> {
  if (explicitPath) {
    return path.resolve(explicitPath);
  }

  for (const candidate of getCandidateMcpConfigPaths()) {
    try {
      await readFile(candidate, "utf8");
      return candidate;
    } catch {
      // Try next candidate
    }
  }

  throw new Error(
    `No mcp.json found in default locations. Pass --config <path/to/mcp.json> explicitly.`,
  );
}

/**
 * Load persisted upstream MCP server definitions from `.gatekeeper/upstreams.json` if present.
 */
export async function loadUpstreamsFile(
  filePath = DEFAULT_UPSTREAMS_PATH,
): Promise<UpstreamServerConfig[]> {
  try {
    const raw = await readFile(path.resolve(filePath), "utf8");
    const parsed = JSON.parse(raw) as { servers?: unknown };
    if (!Array.isArray(parsed.servers)) return [];
    return parsed.servers.filter(
      (item): item is UpstreamServerConfig =>
        Boolean(item && typeof item === "object" && "name" in item && "transport" in item),
    );
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return [];
    }
    throw err;
  }
}

/**
 * Scan an existing Claude Code / Cursor `mcp.json`, export its upstream servers into
 * `.gatekeeper/upstreams.json`, back up the original file, and route it through MCP-Gatekeeper.
 */
export async function runInit(options: InitOptions = {}): Promise<InitResult> {
  const configPath = await resolveTargetConfigPath(options.configPath);
  const outPath = path.resolve(options.outPath ?? DEFAULT_UPSTREAMS_PATH);
  const gatewayUrl = options.gatewayUrl?.trim() || "http://127.0.0.1:3000/mcp";
  const dryRun = options.dryRun ?? false;
  const keepOriginals = options.keepOriginals ?? false;

  const rawText = await readFile(configPath, "utf8");
  const parsed = JSON.parse(rawText) as RawMcpConfigFile;
  const rawServers = parsed.mcpServers ?? {};

  const importedServers: UpstreamServerConfig[] = [];
  const skippedServers: string[] = [];

  for (const [name, entry] of Object.entries(rawServers)) {
    if (name === GATEKEEPER_SERVER_KEY) {
      skippedServers.push(name);
      continue;
    }
    const converted = parseRawEntry(name, entry);
    if (converted) {
      importedServers.push(converted);
    } else {
      skippedServers.push(name);
    }
  }

  if (dryRun || importedServers.length === 0) {
    return {
      configPath,
      outPath,
      backupPath: null,
      importedServers,
      skippedServers,
      dryRun,
    };
  }

  // Merge with any existing upstreams file so repeated init calls across multiple editors accumulate cleanly.
  const existing = await loadUpstreamsFile(outPath);
  const mergedMap = new Map<string, UpstreamServerConfig>();
  for (const srv of existing) mergedMap.set(srv.name, srv);
  for (const srv of importedServers) mergedMap.set(srv.name, srv);

  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(
    outPath,
    `${JSON.stringify({ servers: Array.from(mergedMap.values()) }, null, 2)}\n`,
    "utf8",
  );

  // Create a timestamped backup before modifying the user's editor config.
  const backupPath = `${configPath}.bak.${Date.now()}`;
  await copyFile(configPath, backupPath);

  const nextMcpServers: Record<string, RawMcpServerEntry> = keepOriginals
    ? { ...rawServers }
    : {};
  nextMcpServers[GATEKEEPER_SERVER_KEY] = {
    url: gatewayUrl,
    headers: {
      Authorization: "Bearer <RUN_POST_/api/auth/token_OR_OPEN_/dashboard>",
    },
  };

  const updatedConfig: RawMcpConfigFile = {
    ...parsed,
    mcpServers: nextMcpServers,
  };
  await writeFile(configPath, `${JSON.stringify(updatedConfig, null, 2)}\n`, "utf8");

  return {
    configPath,
    outPath,
    backupPath,
    importedServers,
    skippedServers,
    dryRun: false,
  };
}
