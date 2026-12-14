import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

export interface StdioUpstreamServerConfig {
  name: string;
  transport: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface StreamableHttpUpstreamServerConfig {
  name: string;
  transport: "streamable-http";
  url: string;
  headers?: Record<string, string>;
}

export type UpstreamServerConfig = StdioUpstreamServerConfig | StreamableHttpUpstreamServerConfig;

export interface UpstreamServerSummary {
  name: string;
  transport: "stdio" | "streamable-http";
  target: string;
  connected: boolean;
}

export interface UpstreamProbeResult {
  serverName: string;
  ok: boolean;
  latencyMs: number;
  toolCount: number;
  tools: string[];
  error?: string;
}

export interface CallUpstreamToolParams {
  serverName: string;
  toolName: string;
  arguments: Record<string, unknown>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export class UpstreamNotFoundError extends Error {
  constructor(serverName: string) {
    super(`Upstream MCP server "${serverName}" is not registered`);
    this.name = "UpstreamNotFoundError";
  }
}

interface ActiveConnection {
  client: Client;
  transport: StdioClientTransport | StreamableHTTPClientTransport;
}

/**
 * Create config for the built-in read-only MCP server (works in both tsx dev/test and compiled dist).
 */
export function createBuiltinReadonlyServerConfig(
  name = "readonly-local",
  rootDir = process.cwd(),
): StdioUpstreamServerConfig {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);
  const isTsRuntime = currentFile.endsWith(".ts");

  if (isTsRuntime) {
    const tsxBin = path.resolve(currentDir, "../../node_modules/.bin/tsx");
    const serverEntry = path.resolve(currentDir, "./readonly-server.ts");
    return {
      name,
      transport: "stdio",
      command: tsxBin,
      args: [serverEntry],
      env: { MCP_READONLY_ROOT: rootDir },
    };
  }

  const serverEntry = path.resolve(currentDir, "./readonly-server.js");
  return {
    name,
    transport: "stdio",
    command: process.execPath,
    args: [serverEntry],
    env: { MCP_READONLY_ROOT: rootDir },
  };
}

/**
 * Manages lazy, deduplicated connections to upstream MCP servers (stdio & Streamable HTTP).
 */
export class UpstreamMcpRegistry {
  private readonly configs = new Map<string, UpstreamServerConfig>();
  private readonly connections = new Map<string, ActiveConnection>();
  private readonly connecting = new Map<string, Promise<ActiveConnection>>();

  constructor(initialServers: UpstreamServerConfig[] = []) {
    for (const server of initialServers) {
      this.register(server);
    }
  }

  register(config: UpstreamServerConfig): void {
    this.configs.set(config.name, config);
  }

  async unregister(serverName: string): Promise<boolean> {
    const existed = this.configs.delete(serverName);
    this.connecting.delete(serverName);
    const active = this.connections.get(serverName);
    if (active) {
      this.connections.delete(serverName);
      await active.client.close().catch(() => {});
      await active.transport.close().catch(() => {});
    }
    return existed;
  }

  listServerNames(): string[] {
    return Array.from(this.configs.keys());
  }

  listConfigs(): UpstreamServerSummary[] {
    return Array.from(this.configs.values()).map((cfg) => ({
      name: cfg.name,
      transport: cfg.transport,
      target:
        cfg.transport === "stdio"
          ? [cfg.command, ...(cfg.args ?? [])].join(" ")
          : cfg.url,
      connected: this.connections.has(cfg.name),
    }));
  }

  async probeServer(serverName: string): Promise<UpstreamProbeResult> {
    if (!this.configs.has(serverName)) {
      throw new UpstreamNotFoundError(serverName);
    }
    const startedAt = Date.now();
    try {
      const tools = await this.listTools(serverName);
      return {
        serverName,
        ok: true,
        latencyMs: Date.now() - startedAt,
        toolCount: tools.length,
        tools: tools.map((t) => t.name),
      };
    } catch (err) {
      return {
        serverName,
        ok: false,
        latencyMs: Date.now() - startedAt,
        toolCount: 0,
        tools: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async listTools(serverName: string): Promise<Tool[]> {
    const conn = await this.getConnection(serverName);
    const result = await conn.client.listTools();
    return result.tools;
  }

  async callTool(params: CallUpstreamToolParams): Promise<CallToolResult> {
    const conn = await this.getConnection(params.serverName);
    const result = await conn.client.callTool(
      {
        name: params.toolName,
        arguments: params.arguments,
      },
      undefined,
      {
        signal: params.signal,
        timeout: params.timeoutMs,
      },
    );
    return result as CallToolResult;
  }

  async closeAll(): Promise<void> {
    const active = Array.from(this.connections.values());
    this.connections.clear();
    this.connecting.clear();

    await Promise.allSettled(
      active.map(async ({ client, transport }) => {
        await client.close().catch(() => {});
        await transport.close().catch(() => {});
      }),
    );
  }

  private async getConnection(serverName: string): Promise<ActiveConnection> {
    const existing = this.connections.get(serverName);
    if (existing) return existing;

    const inflight = this.connecting.get(serverName);
    if (inflight) return inflight;

    const config = this.configs.get(serverName);
    if (!config) {
      throw new UpstreamNotFoundError(serverName);
    }

    const connectPromise = this.openConnection(config)
      .then((conn) => {
        this.connections.set(serverName, conn);
        this.connecting.delete(serverName);
        return conn;
      })
      .catch((err) => {
        this.connecting.delete(serverName);
        throw err;
      });

    this.connecting.set(serverName, connectPromise);
    return connectPromise;
  }

  private async openConnection(config: UpstreamServerConfig): Promise<ActiveConnection> {
    const client = new Client(
      {
        name: "mcp-gatekeeper-gateway",
        version: "0.1.0",
      },
      {
        capabilities: {},
      },
    );

    const transport =
      config.transport === "stdio"
        ? new StdioClientTransport({
            command: config.command,
            args: config.args,
            cwd: config.cwd,
            env: {
              ...cleanProcessEnv(),
              ...(config.env ?? {}),
            },
          })
        : new StreamableHTTPClientTransport(new URL(config.url), {
            requestInit: config.headers ? { headers: config.headers } : undefined,
          });

    await client.connect(transport);
    return { client, transport };
  }
}

function cleanProcessEnv(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") {
      result[key] = value;
    }
  }
  return result;
}
