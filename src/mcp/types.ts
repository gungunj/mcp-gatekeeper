/**
 * Shared MCP contracts between the upstream client layer (M2-2) and the
 * Streamable HTTP / SSE proxy entry (M2-3).
 *
 * Keeping these interfaces transport-agnostic lets the /mcp gateway and the
 * JobWorker be tested with fake registries while production uses the official
 * `@modelcontextprotocol/sdk` client.
 */

/** A tool discovered from an upstream MCP server, normalized for the gateway. */
export interface UpstreamToolDefinition {
  /** Logical upstream server name from configuration. */
  serverName: string;
  /** Original tool name advertised by the upstream server. */
  toolName: string;
  /** Namespaced name exposed on `/mcp`, e.g. `demo__echo`. */
  gatewayName: string;
  description?: string;
  /** JSON Schema for the tool input, passed through verbatim. */
  inputSchema: Record<string, unknown>;
  /** Whether the upstream tool is safe to run without approval. */
  readOnly: boolean;
  annotations?: Record<string, unknown>;
}

export interface UpstreamCallToolParams {
  serverName: string;
  toolName: string;
  arguments?: Record<string, unknown>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * Normalized subset of an MCP `tools/call` result that is persisted in
 * `mcp_jobs.result_json` and replayed to `/mcp` clients later.
 */
export interface UpstreamToolResult {
  /** MCP content blocks (text / image / resource links / embedded resources). */
  content: Array<Record<string, unknown>>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/**
 * Registry of upstream MCP servers. `OfficialMcpClientRegistry` implements this
 * on top of the official SDK client; tests can substitute an in-memory fake.
 */
export interface McpUpstreamRegistry {
  /** Discover tools from every configured upstream (cached, lazy connect). */
  listTools(): Promise<UpstreamToolDefinition[]>;
  /** Resolve a namespaced gateway tool name. */
  getTool(gatewayName: string): Promise<UpstreamToolDefinition | null>;
  /** Execute a real upstream `tools/call`. */
  callTool(params: UpstreamCallToolParams): Promise<UpstreamToolResult>;
  /** Close transports and child processes. */
  close(): Promise<void>;
}

/** Envelope stored by the worker handler for proxied MCP tool calls. */
export interface McpJobResultEnvelope {
  kind: "mcp.tool_result";
  serverName: string;
  toolName: string;
  durationMs: number;
  result: UpstreamToolResult;
}

/** Runtime knobs for the `/mcp` proxy entry. */
export interface McpProxyConfig {
  /** How long a tools/call waits inline for a result before returning a job id. */
  shortWaitMs: number;
  /** Job-status poll interval while waiting inline. */
  waitPollIntervalMs: number;
  /** SSE keep-alive comment interval for POST/GET Streamable HTTP streams. */
  keepAliveMs: number;
  /** Upper bound for `gatekeeper_job_wait`. */
  maxWaitMs: number;
}

/** Builtin gateway tools always exposed on `/mcp` in addition to upstream tools. */
export const GATEKEEPER_JOB_GET_TOOL = "gatekeeper_job_get";
export const GATEKEEPER_JOB_WAIT_TOOL = "gatekeeper_job_wait";
