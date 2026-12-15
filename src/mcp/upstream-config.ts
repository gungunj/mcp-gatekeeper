import type { UpstreamServerConfig as RegistryUpstreamServerConfig } from "./upstream.js";

/**
 * Configuration parsing and read-only policy for upstream MCP servers (M2-2).
 *
 * Upstreams are declared as a JSON array in `MCP_UPSTREAM_SERVERS`, e.g.:
 *
 * ```json
 * [
 *   {
 *     "name": "demo",
 *     "transport": {
 *       "type": "stdio",
 *       "command": "node",
 *       "args": ["test/fixtures/upstream-echo-server.mjs"]
 *     }
 *   }
 * ]
 * ```
 *
 * The gateway is read-only by default: only tools whose upstream
 * `annotations.readOnlyHint === true` are proxied. `allowWriteTools: true` is an
 * explicit operator opt-out, and `allowedTools` narrows the exposed surface.
 */

export interface StdioUpstreamTransportConfig {
  type: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface HttpUpstreamTransportConfig {
  type: "http";
  url: string;
  headers?: Record<string, string>;
}

export type UpstreamTransportConfig =
  | StdioUpstreamTransportConfig
  | HttpUpstreamTransportConfig;

export interface UpstreamServerConfig {
  /** Logical server name, used as the tool namespace on `/mcp`. */
  name: string;
  transport: UpstreamTransportConfig;
  /** Optional allowlist of upstream tool names/patterns; empty = all permitted. */
  allowedTools: string[];
  /** Explicitly allow tools that are not annotated `readOnlyHint: true`. */
  allowWriteTools: boolean;
  startupTimeoutMs: number;
  requestTimeoutMs: number;
}

const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_NAME_LENGTH = 64;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function optionalStringArray(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    return undefined;
  }
  return value as string[];
}

function optionalPositiveInt(value: unknown, fallback: number, field: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid ${field}: must be a positive integer`);
  }
  return value;
}

function parseTransport(
  serverName: string,
  raw: unknown,
): UpstreamTransportConfig {
  const transport = asRecord(raw);
  if (!transport) {
    throw new Error(`Upstream "${serverName}" is missing a transport object`);
  }

  const type = transport.type;
  if (type === "stdio") {
    const command = optionalString(transport.command);
    if (!command) {
      throw new Error(`Upstream "${serverName}" stdio transport requires "command"`);
    }
    const env = asRecord(transport.env);
    if (transport.env !== undefined && !env) {
      throw new Error(`Upstream "${serverName}" transport.env must be an object`);
    }
    const envStrings: Record<string, string> | undefined = env
      ? Object.fromEntries(
          Object.entries(env).map(([key, value]) => {
            if (typeof value !== "string") {
              throw new Error(
                `Upstream "${serverName}" transport.env.${key} must be a string`,
              );
            }
            return [key, value];
          }),
        )
      : undefined;

    return {
      type: "stdio",
      command,
      args: optionalStringArray(transport.args),
      env: envStrings,
      cwd: optionalString(transport.cwd),
    };
  }

  if (type === "http") {
    const url = optionalString(transport.url);
    if (!url || !/^https?:\/\//i.test(url)) {
      throw new Error(
        `Upstream "${serverName}" http transport requires an http(s) "url"`,
      );
    }
    const headers = asRecord(transport.headers);
    if (transport.headers !== undefined && !headers) {
      throw new Error(`Upstream "${serverName}" transport.headers must be an object`);
    }
    return {
      type: "http",
      url,
      headers: headers
        ? Object.fromEntries(
            Object.entries(headers).map(([key, value]) => {
              if (typeof value !== "string") {
                throw new Error(
                  `Upstream "${serverName}" transport.headers.${key} must be a string`,
                );
              }
              return [key, value];
            }),
          )
        : undefined,
    };
  }

  throw new Error(
    `Upstream "${serverName}" transport.type must be "stdio" or "http"`,
  );
}

function parseServer(raw: unknown, index: number): UpstreamServerConfig {
  const server = asRecord(raw);
  if (!server) {
    throw new Error(`MCP_UPSTREAM_SERVERS[${index}] must be an object`);
  }

  const name = optionalString(server.name);
  if (!name || name.length > MAX_NAME_LENGTH || !/^[a-zA-Z0-9_-]+$/.test(name)) {
    throw new Error(
      `MCP_UPSTREAM_SERVERS[${index}].name must match /^[a-zA-Z0-9_-]{1,64}$/`,
    );
  }

  return {
    name,
    transport: parseTransport(name, server.transport),
    allowedTools: optionalStringArray(server.allowedTools) ?? [],
    allowWriteTools: server.allowWriteTools === true,
    startupTimeoutMs: optionalPositiveInt(
      server.startupTimeoutMs,
      DEFAULT_STARTUP_TIMEOUT_MS,
      "startupTimeoutMs",
    ),
    requestTimeoutMs: optionalPositiveInt(
      server.requestTimeoutMs,
      DEFAULT_REQUEST_TIMEOUT_MS,
      "requestTimeoutMs",
    ),
  };
}

/**
 * Parse and validate the upstream server configuration. Throws on invalid
 * configuration so the gateway fails fast at boot instead of at first call.
 */
export function parseUpstreamServers(
  raw: string | undefined,
): UpstreamServerConfig[] {
  const trimmed = raw?.trim();
  if (!trimmed) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("MCP_UPSTREAM_SERVERS must be valid JSON");
  }

  if (!Array.isArray(parsed)) {
    throw new Error("MCP_UPSTREAM_SERVERS must be a JSON array");
  }

  const servers = parsed.map((item, index) => parseServer(item, index));
  const seen = new Set<string>();
  for (const server of servers) {
    if (seen.has(server.name)) {
      throw new Error(`Duplicate MCP upstream server name "${server.name}"`);
    }
    seen.add(server.name);
  }
  return servers;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function matchesAllowlist(patterns: string[], toolName: string): boolean {
  if (patterns.length === 0) return true;
  return patterns.some((pattern) =>
    pattern.includes("*") ? globToRegExp(pattern).test(toolName) : pattern === toolName,
  );
}

/**
 * Read-only policy gate for an upstream tool.
 *
 * 1. `allowedTools`, when non-empty, must contain the tool name (or `*` glob).
 * 2. Unless `allowWriteTools` is set, the upstream tool must be annotated with
 *    `readOnlyHint: true`.
 */
export function isToolPermitted(
  server: UpstreamServerConfig,
  tool: { name: string; annotations?: Record<string, unknown> },
): boolean {
  if (!matchesAllowlist(server.allowedTools, tool.name)) return false;
  if (server.allowWriteTools) return true;
  return tool.annotations?.readOnlyHint === true;
}

/** Build the namespaced tool name exposed on `/mcp`. */
export function buildGatewayToolName(serverName: string, toolName: string): string {
  const sanitized = `${serverName}__${toolName}`
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 64);
  return sanitized.length > 0 ? sanitized : "tool";
}

/**
 * Adapt a parsed `MCP_UPSTREAM_SERVERS` entry into the flat shape consumed by `UpstreamMcpRegistry`.
 */
export function toRegistryUpstreamConfig(
  server: UpstreamServerConfig,
): RegistryUpstreamServerConfig {
  if (server.transport.type === "stdio") {
    return {
      name: server.name,
      transport: "stdio",
      command: server.transport.command,
      args: server.transport.args,
      env: server.transport.env,
      cwd: server.transport.cwd,
    };
  }
  return {
    name: server.name,
    transport: "streamable-http",
    url: server.transport.url,
    headers: server.transport.headers,
  };
}
