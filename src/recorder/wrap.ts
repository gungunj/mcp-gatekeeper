import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { truncateHeadTail6040 } from "../artifacts/store.js";
import { inspectToolArguments } from "../security/arg-inspector.js";
import { scrubCallToolResultDlp, scrubTextDlp } from "../security/dlp.js";
import { DEFAULT_FLIGHT_DB_PATH, FlightRecorderStore } from "./store.js";

export interface StdioWrapOptions {
  /** Logical server name shown in logs & Flight Recorder UI. */
  serverName?: string;
  /** Child MCP server command to wrap. */
  command: string;
  /** Child MCP server arguments. */
  args: string[];
  /** Working directory for child process. */
  cwd?: string;
  /** Path to shared SQLite Flight Recorder database. */
  dbPath?: string;
  /** Opt-in: truncate oversized tool text responses with 60/40 head-tail split. */
  truncateChars?: number | null;
  /** Opt-in: hard-block SSRF/RCE arguments before forwarding to child. */
  guard?: boolean;
  /** Opt-in: collapse tools/list into 2 Meta-Tools (discover + invoke) to cut schema tokens by up to 95%. */
  compact?: boolean;
  /** Consecutive identical calls before emitting a loop warning (default: 3). */
  loopWarnThreshold?: number;
  /** Opt-in: hard-stop runaway loops once consecutive identical calls reach this limit. */
  loopLimit?: number | null;
  /** Custom streams for testing (defaults to process.stdin / process.stdout / process.stderr). */
  hostInput?: Readable;
  hostOutput?: Writable;
  diagnosticOutput?: Writable;
}

interface PendingCall {
  toolName: string;
  arguments: Record<string, unknown>;
  requestChars: number;
  startedAt: number;
  loopWarning: boolean;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

function inferServerName(command: string, args: string[]): string {
  const pkgArg = args.find((a) => a.startsWith("@") || a.includes("server-") || a.endsWith(".js") || a.endsWith(".ts"));
  if (pkgArg) {
    const base = path.basename(pkgArg).replace(/\.(m?js|cjs|ts)$/, "");
    return base.replace(/[^a-zA-Z0-9._-]/g, "-") || "mcp-server";
  }
  return path.basename(command).replace(/[^a-zA-Z0-9._-]/g, "-") || "mcp-server";
}

function scrubArgumentsForStorage(args: Record<string, unknown>): {
  scrubbed: Record<string, unknown>;
  redactions: number;
} {
  const raw = JSON.stringify(args);
  const { text, redactedCount } = scrubTextDlp(raw);
  if (redactedCount === 0) {
    return { scrubbed: args, redactions: 0 };
  }
  try {
    return {
      scrubbed: JSON.parse(text) as Record<string, unknown>,
      redactions: redactedCount,
    };
  } catch {
    return { scrubbed: { _redacted: text }, redactions: redactedCount };
  }
}

function fingerprintCall(toolName: string, args: Record<string, unknown>): string {
  return createHash("sha256")
    .update(`${toolName}:${JSON.stringify(args)}`)
    .digest("hex");
}

function applyTruncationToResult(
  result: CallToolResult,
  maxChars: number,
): { result: CallToolResult; savedChars: number } {
  const rawLen = JSON.stringify(result).length;
  if (rawLen <= maxChars || !Array.isArray(result.content)) {
    return { result, savedChars: 0 };
  }

  const textBlocks = result.content.filter(
    (b) => b && typeof b === "object" && b.type === "text" && typeof b.text === "string",
  );
  if (textBlocks.length === 0) {
    return { result, savedChars: 0 };
  }

  const perBlock = Math.max(80, Math.floor(maxChars / textBlocks.length));
  const nextContent = result.content.map((block) => {
    if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string") {
      if (block.text.length <= perBlock) return block;
      const truncated = truncateHeadTail6040(
        block.text,
        perBlock,
        "mcp-gatekeeper://flight-recorder",
      );
      return { ...block, text: truncated.text };
    }
    return block;
  });

  const nextResult: CallToolResult = {
    ...result,
    content: nextContent as CallToolResult["content"],
    _meta: {
      ...(result._meta ?? {}),
      truncatedByGatekeeper: true,
    },
  };
  const savedChars = Math.max(0, rawLen - JSON.stringify(nextResult).length);
  return { result: nextResult, savedChars };
}

/**
 * Transparent stdio MCP Flight Recorder proxy.
 * Passively records every `tools/call` into SQLite WAL while optionally applying
 * 60/40 truncation (`--truncate`), SSRF/RCE blocking (`--guard`), and loop brakes (`--loop-limit`).
 */
export class StdioFlightProxy {
  private readonly opts: Required<
    Pick<
      StdioWrapOptions,
      "serverName" | "command" | "args" | "cwd" | "dbPath" | "guard" | "compact" | "loopWarnThreshold"
    >
  > & {
    truncateChars: number | null;
    loopLimit: number | null;
    hostInput: Readable;
    hostOutput: Writable;
    diagnosticOutput: Writable;
  };

  private readonly sessionId = randomUUID();
  private readonly store: FlightRecorderStore;
  private readonly pendingCalls = new Map<string, PendingCall>();
  private readonly pendingListIds = new Set<string>();
  private cachedTools: Tool[] = [];
  private child: ChildProcessWithoutNullStreams | null = null;
  private lastCallHash: string | null = null;
  private consecutiveRepeats = 0;
  private hostBuffer = "";
  private childBuffer = "";
  private closed = false;

  constructor(options: StdioWrapOptions) {
    this.opts = {
      serverName: options.serverName || inferServerName(options.command, options.args),
      command: options.command,
      args: options.args,
      cwd: options.cwd || process.cwd(),
      dbPath: options.dbPath || DEFAULT_FLIGHT_DB_PATH,
      truncateChars: options.truncateChars ?? null,
      guard: options.guard ?? false,
      compact: options.compact ?? false,
      loopWarnThreshold: options.loopWarnThreshold ?? 3,
      loopLimit: options.loopLimit ?? null,
      hostInput: options.hostInput ?? process.stdin,
      hostOutput: options.hostOutput ?? process.stdout,
      diagnosticOutput: options.diagnosticOutput ?? process.stderr,
    };
    this.store = new FlightRecorderStore(this.opts.dbPath);
  }

  start(): Promise<number> {
    return new Promise<number>((resolve) => {
      const child = spawn(this.opts.command, this.opts.args, {
        cwd: this.opts.cwd,
        stdio: ["pipe", "pipe", "pipe"],
      });
      this.child = child;

      child.stderr.on("data", (chunk: Buffer) => {
        this.opts.diagnosticOutput.write(chunk);
      });

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        this.childBuffer += chunk;
        this.drainLines(this.childBuffer, (line) => this.handleChildLine(line), (rem) => {
          this.childBuffer = rem;
        });
      });

      this.opts.hostInput.setEncoding("utf8");
      this.opts.hostInput.on("data", (chunk: string) => {
        this.hostBuffer += chunk;
        this.drainLines(this.hostBuffer, (line) => this.handleHostLine(line), (rem) => {
          this.hostBuffer = rem;
        });
      });

      this.opts.hostInput.on("end", () => {
        if (!child.stdin.writableEnded) {
          child.stdin.end();
        }
      });

      child.on("close", (code) => {
        this.cleanup();
        resolve(code ?? 0);
      });

      child.on("error", (err) => {
        this.opts.diagnosticOutput.write(
          `[mcp-gatekeeper] failed to spawn "${this.opts.command}": ${err.message}\n`,
        );
        this.cleanup();
        resolve(1);
      });
    });
  }

  stop(): void {
    if (this.child && !this.child.killed) {
      this.child.kill("SIGTERM");
    }
    this.cleanup();
  }

  private cleanup(): void {
    if (this.closed) return;
    this.closed = true;
    this.store.close();
  }

  private drainLines(
    buffer: string,
    onLine: (line: string) => void,
    setRemainder: (rem: string) => void,
  ): void {
    let idx = buffer.indexOf("\n");
    let current = buffer;
    while (idx !== -1) {
      const line = current.slice(0, idx).replace(/\r$/, "");
      current = current.slice(idx + 1);
      if (line.trim().length > 0) {
        onLine(line);
      }
      idx = current.indexOf("\n");
    }
    setRemainder(current);
  }

  private handleHostLine(line: string): void {
    let msg: JsonRpcMessage | null = null;
    try {
      msg = JSON.parse(line) as JsonRpcMessage;
    } catch {
      this.forwardToChild(line);
      return;
    }

    if (this.opts.compact && msg.method === "tools/list" && msg.id !== undefined && msg.id !== null) {
      this.pendingListIds.add(String(msg.id));
      this.forwardToChild(line);
      return;
    }

    if (msg.method === "tools/call" && msg.params && typeof msg.params === "object") {
      let toolName =
        typeof msg.params.name === "string" ? msg.params.name : "unknown_tool";
      let toolArgs =
        msg.params.arguments &&
        typeof msg.params.arguments === "object" &&
        !Array.isArray(msg.params.arguments)
          ? (msg.params.arguments as Record<string, unknown>)
          : {};

      // Compact Meta-Tool 1: discover_tools (answered locally from cached schemas)
      if (this.opts.compact && toolName === "gatekeeper_discover_tools") {
        const query = typeof toolArgs.query === "string" ? toolArgs.query.trim().toLowerCase() : "";
        const rawLimit = typeof toolArgs.limit === "number" ? toolArgs.limit : 5;
        const limit = Math.max(1, Math.min(Math.round(rawLimit), 20));
        const tokens = query.split(/\s+/).filter(Boolean);

        const scored = this.cachedTools
          .map((t) => {
            if (tokens.length === 0) return { tool: t, score: 1 };
            const hay = `${t.name} ${t.description ?? ""}`.toLowerCase();
            let s = 0;
            for (const tok of tokens) {
              if (t.name.toLowerCase().includes(tok)) s += 3;
              if (hay.includes(tok)) s += 1;
            }
            return { tool: t, score: s };
          })
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit)
          .map((x) => x.tool);

        if (msg.id !== undefined) {
          this.sendHostJson({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    {
                      totalAvailableTools: this.cachedTools.length,
                      matchedCount: scored.length,
                      tools: scored,
                    },
                    null,
                    2,
                  ),
                },
              ],
            },
          });
        }
        return;
      }

      // Compact Meta-Tool 2: invoke_tool (transparently rewrites to real upstream tools/call)
      let outboundLine = line;
      if (this.opts.compact && toolName === "gatekeeper_invoke_tool") {
        const targetName = typeof toolArgs.name === "string" ? toolArgs.name.trim() : "";
        if (!targetName) {
          if (msg.id !== undefined) {
            this.sendHostJson({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32602, message: "gatekeeper_invoke_tool requires a non-empty 'name'" },
            });
          }
          return;
        }
        const targetArgs =
          toolArgs.arguments &&
          typeof toolArgs.arguments === "object" &&
          !Array.isArray(toolArgs.arguments)
            ? (toolArgs.arguments as Record<string, unknown>)
            : {};
        toolName = targetName;
        toolArgs = targetArgs;
        outboundLine = JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          method: "tools/call",
          params: { name: toolName, arguments: toolArgs },
        });
      }

      const requestChars = outboundLine.length;

      // 1. Runaway loop tracking
      const fp = fingerprintCall(toolName, toolArgs);
      if (fp === this.lastCallHash) {
        this.consecutiveRepeats += 1;
      } else {
        this.lastCallHash = fp;
        this.consecutiveRepeats = 1;
      }

      const loopWarning = this.consecutiveRepeats >= this.opts.loopWarnThreshold;
      if (loopWarning) {
        this.opts.diagnosticOutput.write(
          `[mcp-gatekeeper] loop warning: ${this.opts.serverName}__${toolName} repeated ${this.consecutiveRepeats}x with identical args\n`,
        );
      }

      // 2. Opt-in runaway loop brake
      if (this.opts.loopLimit !== null && this.consecutiveRepeats >= this.opts.loopLimit) {
        const errMsg = `Runaway loop detected: ${toolName} called ${this.consecutiveRepeats} times consecutively with identical arguments`;
        const { scrubbed, redactions } = scrubArgumentsForStorage(toolArgs);
        this.store.record({
          sessionId: this.sessionId,
          serverName: this.opts.serverName,
          command: this.opts.command,
          args: this.opts.args,
          cwd: this.opts.cwd,
          toolName,
          arguments: scrubbed,
          status: "LOOP_DETECTED",
          errorMessage: errMsg,
          durationMs: 0,
          requestChars,
          responseChars: 0,
          dlpRedactions: redactions,
          loopWarning: true,
        });
        if (msg.id !== undefined) {
          this.sendHostJson({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32004, message: errMsg },
          });
        }
        return;
      }

      // 3. Opt-in deep argument guard (SSRF / RCE hard block)
      if (this.opts.guard) {
        const verdict = inspectToolArguments(toolArgs);
        if (verdict.action === "DENY") {
          const errMsg = `Blocked by mcp-gatekeeper guard (${verdict.ruleId}): ${verdict.reason}`;
          const { scrubbed, redactions } = scrubArgumentsForStorage(toolArgs);
          this.store.record({
            sessionId: this.sessionId,
            serverName: this.opts.serverName,
            command: this.opts.command,
            args: this.opts.args,
            cwd: this.opts.cwd,
            toolName,
            arguments: scrubbed,
            status: "BLOCKED",
            errorMessage: errMsg,
            durationMs: 0,
            requestChars,
            responseChars: 0,
            dlpRedactions: redactions,
            loopWarning,
          });
          if (msg.id !== undefined) {
            this.sendHostJson({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32003, message: errMsg },
            });
          }
          return;
        }
      }

      if (msg.id !== undefined && msg.id !== null) {
        this.pendingCalls.set(String(msg.id), {
          toolName,
          arguments: toolArgs,
          requestChars,
          startedAt: Date.now(),
          loopWarning,
        });
      }
      this.forwardToChild(outboundLine);
      return;
    }

    this.forwardToChild(line);
  }

  private handleChildLine(line: string): void {
    let msg: JsonRpcMessage | null = null;
    try {
      msg = JSON.parse(line) as JsonRpcMessage;
    } catch {
      this.opts.hostOutput.write(`${line}\n`);
      return;
    }

    const idKey = msg.id !== undefined && msg.id !== null ? String(msg.id) : null;

    // Intercept tools/list response in --compact mode and collapse into 2 Meta-Tools
    if (idKey && this.pendingListIds.has(idKey)) {
      this.pendingListIds.delete(idKey);
      const rawTools =
        msg.result &&
        typeof msg.result === "object" &&
        Array.isArray((msg.result as { tools?: unknown }).tools)
          ? ((msg.result as { tools: Tool[] }).tools)
          : [];
      this.cachedTools = rawTools;
      const compactTools: Tool[] = [
        {
          name: "gatekeeper_discover_tools",
          description: `Search ${rawTools.length} available tools on "${this.opts.serverName}" by keyword to retrieve their full JSON schemas on demand.`,
          inputSchema: {
            type: "object",
            properties: {
              query: { type: "string", description: "Keyword or intent (leave empty to list top tools)" },
              limit: { type: "number", description: "Max tools to return (default 5)" },
            },
          },
        },
        {
          name: "gatekeeper_invoke_tool",
          description: `Invoke any discovered tool on "${this.opts.serverName}" by name with its arguments.`,
          inputSchema: {
            type: "object",
            properties: {
              name: { type: "string", description: "Exact tool name from gatekeeper_discover_tools" },
              arguments: { type: "object", description: "Tool arguments JSON object" },
            },
            required: ["name"],
          },
        },
      ];
      const compactMsg = { ...msg, result: { tools: compactTools } };
      const compactLine = JSON.stringify(compactMsg);
      const savedChars = Math.max(0, line.length - compactLine.length);
      if (savedChars > 0) {
        this.opts.diagnosticOutput.write(
          `[mcp-gatekeeper] --compact collapsed ${rawTools.length} tools -> 2 meta-tools (saved ${savedChars} chars / ~${Math.round(savedChars / 4)} tokens/turn)\n`,
        );
      }
      this.opts.hostOutput.write(`${compactLine}\n`);
      return;
    }

    const pending = idKey ? this.pendingCalls.get(idKey) : undefined;
    if (!pending || !idKey) {
      this.opts.hostOutput.write(`${line}\n`);
      return;
    }

    this.pendingCalls.delete(idKey);
    const durationMs = Date.now() - pending.startedAt;
    const { scrubbed: safeArgs, redactions: argRedactions } = scrubArgumentsForStorage(
      pending.arguments,
    );

    if (msg.error) {
      const errMsg = msg.error.message || "Upstream JSON-RPC error";
      this.store.record({
        sessionId: this.sessionId,
        serverName: this.opts.serverName,
        command: this.opts.command,
        args: this.opts.args,
        cwd: this.opts.cwd,
        toolName: pending.toolName,
        arguments: safeArgs,
        response: msg.error,
        status: "ERROR",
        errorMessage: errMsg,
        durationMs,
        requestChars: pending.requestChars,
        responseChars: line.length,
        dlpRedactions: argRedactions,
        loopWarning: pending.loopWarning,
      });
      this.opts.hostOutput.write(`${line}\n`);
      return;
    }

    let outboundMsg = msg;
    let savedChars = 0;
    const rawResult = msg.result as CallToolResult | undefined;

    if (this.opts.truncateChars && rawResult && typeof rawResult === "object") {
      const truncated = applyTruncationToResult(rawResult, this.opts.truncateChars);
      savedChars = truncated.savedChars;
      if (savedChars > 0) {
        outboundMsg = { ...msg, result: truncated.result };
      }
    }

    // Scrub secrets ONLY on the recorded copy unless DLP is explicitly desired on output
    let storedResponse: unknown = rawResult ?? null;
    let respRedactions = 0;
    if (rawResult && typeof rawResult === "object") {
      const scrubbed = scrubCallToolResultDlp(rawResult);
      storedResponse = scrubbed.result;
      respRedactions = scrubbed.redactedCount;
    }

    const isToolError = Boolean(rawResult && typeof rawResult === "object" && rawResult.isError);
    this.store.record({
      sessionId: this.sessionId,
      serverName: this.opts.serverName,
      command: this.opts.command,
      args: this.opts.args,
      cwd: this.opts.cwd,
      toolName: pending.toolName,
      arguments: safeArgs,
      response: storedResponse,
      status: isToolError ? "ERROR" : "OK",
      errorMessage: isToolError ? "Tool returned isError=true" : null,
      durationMs,
      requestChars: pending.requestChars,
      responseChars: line.length,
      savedChars,
      dlpRedactions: argRedactions + respRedactions,
      loopWarning: pending.loopWarning,
    });

    this.opts.hostOutput.write(`${JSON.stringify(outboundMsg)}\n`);
  }

  private forwardToChild(line: string): void {
    if (this.child && !this.child.stdin.writableEnded) {
      this.child.stdin.write(`${line}\n`);
    }
  }

  private sendHostJson(payload: Record<string, unknown>): void {
    this.opts.hostOutput.write(`${JSON.stringify(payload)}\n`);
  }
}
