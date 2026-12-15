import { randomUUID } from "node:crypto";
import { UpstreamMcpRegistry } from "../mcp/upstream.js";
import { scrubCallToolResultDlp, scrubTextDlp } from "../security/dlp.js";
import type {
  FlightRecorderStore,
  FlightRecording,
  RecordingScopeFilter,
} from "./store.js";

export class RecordingNotFoundError extends Error {
  constructor(idOrPrefix: string) {
    super(`Flight recording "${idOrPrefix}" not found`);
    this.name = "RecordingNotFoundError";
  }
}

export interface ReplayOptions {
  overrideArgs?: Record<string, unknown>;
  timeoutMs?: number;
  scope?: RecordingScopeFilter;
  /** Optional live gateway registry used to replay gateway-captured recordings (`command === "gateway"`). */
  upstreamRegistry?: Pick<UpstreamMcpRegistry, "callTool">;
}

export interface ReplayResult {
  original: FlightRecording;
  replayed: FlightRecording;
  changed: boolean;
}

/**
 * Re-executes a recorded MCP tool call against its original stdio server command
 * (optionally with edited arguments) and persists the replay as a linked recording.
 */
export async function replayRecording(
  store: FlightRecorderStore,
  idOrPrefix: string,
  options: ReplayOptions = {},
): Promise<ReplayResult> {
  const original = store.getById(idOrPrefix, options.scope);
  if (!original) {
    throw new RecordingNotFoundError(idOrPrefix);
  }

  const effectiveArgs = options.overrideArgs ?? original.arguments;
  const reqJson = JSON.stringify(effectiveArgs);
  const scrubbedReq = scrubTextDlp(reqJson);
  let safeArgs = effectiveArgs;
  if (scrubbedReq.redactedCount > 0) {
    try {
      safeArgs = JSON.parse(scrubbedReq.text) as Record<string, unknown>;
    } catch {
      safeArgs = { _redacted: scrubbedReq.text };
    }
  }

  const useGatewayRegistry =
    original.command === "gateway" && options.upstreamRegistry !== undefined;
  const ephemeralRegistry = useGatewayRegistry
    ? null
    : new UpstreamMcpRegistry([
        {
          name: original.serverName,
          transport: "stdio",
          command: original.command,
          args: original.args,
          cwd: original.cwd,
        },
      ]);
  const targetRegistry = useGatewayRegistry ? options.upstreamRegistry! : ephemeralRegistry!;

  const startedAt = Date.now();
  try {
    const rawResult = await targetRegistry.callTool({
      serverName: original.serverName,
      toolName: original.toolName,
      arguments: effectiveArgs,
      timeoutMs: options.timeoutMs ?? 15_000,
    });
    const durationMs = Date.now() - startedAt;
    const scrubbedResp = scrubCallToolResultDlp(rawResult);
    const respStr = JSON.stringify(scrubbedResp.result);
    const isErr = Boolean(rawResult.isError);

    const replayed = store.record({
      tenantId: original.tenantId,
      sessionId: `replay-${randomUUID().slice(0, 8)}`,
      serverName: original.serverName,
      command: original.command,
      args: original.args,
      cwd: original.cwd,
      method: original.method,
      toolName: original.toolName,
      arguments: safeArgs,
      response: scrubbedResp.result,
      status: isErr ? "ERROR" : "OK",
      errorMessage: isErr ? "Replayed tool returned isError=true" : null,
      durationMs,
      requestChars: reqJson.length,
      responseChars: respStr.length,
      dlpRedactions: scrubbedReq.redactedCount + scrubbedResp.redactedCount,
      replayOfId: original.id,
    });

    const changed = JSON.stringify(original.response) !== JSON.stringify(replayed.response);
    return { original, replayed, changed };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const message = err instanceof Error ? err.message : String(err);
    const replayed = store.record({
      tenantId: original.tenantId,
      sessionId: `replay-${randomUUID().slice(0, 8)}`,
      serverName: original.serverName,
      command: original.command,
      args: original.args,
      cwd: original.cwd,
      method: original.method,
      toolName: original.toolName,
      arguments: safeArgs,
      response: null,
      status: "ERROR",
      errorMessage: message,
      durationMs,
      requestChars: reqJson.length,
      responseChars: 0,
      dlpRedactions: scrubbedReq.redactedCount,
      replayOfId: original.id,
    });
    return { original, replayed, changed: true };
  } finally {
    if (ephemeralRegistry) {
      await ephemeralRegistry.closeAll();
    }
  }
}
