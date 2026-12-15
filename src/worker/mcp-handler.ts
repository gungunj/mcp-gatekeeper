import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  truncateHeadTail6040,
  type ArtifactStore,
} from "../artifacts/store.js";
import { UpstreamNotFoundError, type UpstreamMcpRegistry } from "../mcp/upstream.js";
import type { GenAiTracer } from "../observability/otel.js";
import type { PrometheusMetricsCollector } from "../observability/prometheus.js";
import type { FlightRecorderStore } from "../recorder/store.js";
import { CircuitOpenError, type CircuitBreakerRegistry } from "../resilience/circuit-breaker.js";
import { scrubCallToolResultDlp, scrubTextDlp } from "../security/dlp.js";
import type { JobHandler } from "./worker.js";

export interface ArtifactOffloadOptions {
  store: ArtifactStore;
  maxInlineChars: number;
}

export interface McpHandlerTelemetry {
  prometheus?: PrometheusMetricsCollector;
  tracer?: GenAiTracer;
  flightRecorder?: FlightRecorderStore;
}

function scrubArgsForRecording(args: Record<string, unknown>): {
  safeArgs: Record<string, unknown>;
  requestChars: number;
  redactions: number;
} {
  const raw = JSON.stringify(args ?? {});
  const scrubbed = scrubTextDlp(raw);
  if (scrubbed.redactedCount === 0) {
    return { safeArgs: args ?? {}, requestChars: raw.length, redactions: 0 };
  }
  try {
    return {
      safeArgs: JSON.parse(scrubbed.text) as Record<string, unknown>,
      requestChars: raw.length,
      redactions: scrubbed.redactedCount,
    };
  } catch {
    return {
      safeArgs: { _redacted: scrubbed.text },
      requestChars: raw.length,
      redactions: scrubbed.redactedCount,
    };
  }
}

export class NonRetryableJobError extends Error {
  readonly retryable = false;

  constructor(message: string) {
    super(message);
    this.name = "NonRetryableJobError";
  }
}

function extractMcpErrorText(content: unknown): string {
  if (!Array.isArray(content)) return "Upstream MCP tool returned an error";
  const parts = content
    .map((item) => {
      if (item && typeof item === "object" && "text" in item && typeof item.text === "string") {
        return item.text;
      }
      return null;
    })
    .filter((text): text is string => Boolean(text));
  return parts.length > 0 ? parts.join("\n") : "Upstream MCP tool returned an error";
}

function buildTruncatedCallToolResult(
  result: CallToolResult,
  maxInlineChars: number,
  artifactUri: string,
  savedBytes: number,
): Record<string, unknown> {
  const blocks = Array.isArray(result.content) ? result.content : [];
  const textBlocksCount = blocks.filter(
    (b) => b && typeof b === "object" && b.type === "text" && typeof b.text === "string",
  ).length;

  let totalOriginal = 0;
  let totalKept = 0;
  let totalOmitted = 0;

  if (textBlocksCount > 0) {
    const perBlockBudget = Math.max(20, Math.floor(maxInlineChars / textBlocksCount));
    const truncatedContent = blocks.map((block) => {
      if (
        block &&
        typeof block === "object" &&
        block.type === "text" &&
        typeof block.text === "string"
      ) {
        const res = truncateHeadTail6040(block.text, perBlockBudget, artifactUri);
        totalOriginal += res.originalChars;
        totalKept += res.keptChars;
        totalOmitted += res.omittedChars;
        return { ...block, text: res.text };
      }
      return block;
    });

    return {
      ...result,
      content: truncatedContent,
      _meta: {
        ...(result._meta ?? {}),
        truncated: true,
        artifactUri,
        originalChars: totalOriginal,
        keptChars: totalKept,
        omittedChars: totalOmitted,
        savedBytes,
      },
    };
  }

  const fallbackText = truncateHeadTail6040(
    JSON.stringify(result),
    maxInlineChars,
    artifactUri,
  );
  return {
    content: [{ type: "text", text: fallbackText.text }],
    _meta: {
      ...(result._meta ?? {}),
      truncated: true,
      artifactUri,
      originalChars: fallbackText.originalChars,
      keptChars: fallbackText.keptChars,
      omittedChars: fallbackText.omittedChars,
      savedBytes,
    },
  };
}

/**
 * Create a JobWorker handler that dispatches jobs to registered upstream MCP servers,
 * optionally guarded by per-server circuit breakers and 60/40 oversized output offloading.
 */
export function createMcpJobHandler(
  registry: Pick<UpstreamMcpRegistry, "callTool" | "listServerNames">,
  circuitBreakers?: CircuitBreakerRegistry,
  artifactOptions?: ArtifactOffloadOptions,
  telemetry?: McpHandlerTelemetry,
): JobHandler {
  return async (job, { signal }) => {
    const startedAtMs = Date.now();
    const startedPerf = performance.now();

    if (!registry.listServerNames().includes(job.serverName)) {
      const err = new NonRetryableJobError(new UpstreamNotFoundError(job.serverName).message);
      const durationMs = performance.now() - startedPerf;
      telemetry?.prometheus?.recordToolCall({
        serverName: job.serverName,
        toolName: job.toolName,
        outcome: "failed",
        durationMs,
      });
      telemetry?.tracer?.recordToolSpan({
        tenantId: job.tenantId,
        jobId: job.id,
        serverName: job.serverName,
        toolName: job.toolName,
        traceId: job.traceId,
        startedAtMs,
        endedAtMs: Date.now(),
        status: "ERROR",
        errorMessage: err.message,
      });
      throw err;
    }

    const invoke = () =>
      registry.callTool({
        serverName: job.serverName,
        toolName: job.toolName,
        arguments: job.arguments,
        signal,
        timeoutMs: job.timeoutMs,
      });

    try {
      // Only transport/timeout exceptions trip the circuit breaker; tool business errors (isError) do not.
      const result = circuitBreakers
        ? await circuitBreakers.execute(job.serverName, invoke)
        : await invoke();

      if (result.isError) {
        throw new NonRetryableJobError(extractMcpErrorText(result.content));
      }

      // Runtime Output DLP: scrub secrets/credentials before persisting or returning to LLM
      const dlpScrubbed = scrubCallToolResultDlp(result);
      const safeResult = dlpScrubbed.result;

      const rawResultJson = JSON.stringify(safeResult);
      let finalResultJson = rawResultJson;
      let artifactUri: string | null = null;
      let savedChars = 0;

      if (artifactOptions && rawResultJson.length > artifactOptions.maxInlineChars) {
        const saved = await artifactOptions.store.save({
          tenantId: job.tenantId,
          jobId: job.id,
          content: rawResultJson,
        });
        const truncatedResult = buildTruncatedCallToolResult(
          safeResult,
          artifactOptions.maxInlineChars,
          saved.artifactUri,
          saved.bytes,
        );
        finalResultJson = JSON.stringify(truncatedResult);
        artifactUri = saved.artifactUri;
        savedChars = Math.max(0, rawResultJson.length - finalResultJson.length);
      }

      const durationMs = performance.now() - startedPerf;
      telemetry?.prometheus?.recordToolCall({
        serverName: job.serverName,
        toolName: job.toolName,
        outcome: "succeeded",
        durationMs,
        savedChars,
      });
      telemetry?.tracer?.recordToolSpan({
        tenantId: job.tenantId,
        jobId: job.id,
        serverName: job.serverName,
        toolName: job.toolName,
        traceId: job.traceId,
        startedAtMs,
        endedAtMs: Date.now(),
        status: "OK",
        offloaded: artifactUri !== null,
        savedChars,
      });

      if (telemetry?.flightRecorder) {
        try {
          const req = scrubArgsForRecording(job.arguments);
          telemetry.flightRecorder.record({
            tenantId: job.tenantId,
            sessionId: job.traceId || `job-${job.id.slice(0, 8)}`,
            serverName: job.serverName,
            command: "gateway",
            args: [],
            cwd: process.cwd(),
            method: "tools/call",
            toolName: job.toolName,
            arguments: req.safeArgs,
            response: JSON.parse(finalResultJson) as unknown,
            status: "OK",
            durationMs,
            requestChars: req.requestChars,
            responseChars: finalResultJson.length,
            savedChars,
            dlpRedactions: req.redactions + dlpScrubbed.redactedCount,
          });
        } catch {
          // Best-effort recording: never fail the tool execution path
        }
      }

      return {
        resultJson: finalResultJson,
        artifactUri,
      };
    } catch (err) {
      const durationMs = performance.now() - startedPerf;
      const outcome = err instanceof CircuitOpenError ? "circuit_open" : "failed";
      const message = err instanceof Error ? err.message : String(err);

      telemetry?.prometheus?.recordToolCall({
        serverName: job.serverName,
        toolName: job.toolName,
        outcome,
        durationMs,
      });
      telemetry?.tracer?.recordToolSpan({
        tenantId: job.tenantId,
        jobId: job.id,
        serverName: job.serverName,
        toolName: job.toolName,
        traceId: job.traceId,
        startedAtMs,
        endedAtMs: Date.now(),
        status: "ERROR",
        errorMessage: message,
      });

      if (telemetry?.flightRecorder) {
        try {
          const req = scrubArgsForRecording(job.arguments);
          telemetry.flightRecorder.record({
            tenantId: job.tenantId,
            sessionId: job.traceId || `job-${job.id.slice(0, 8)}`,
            serverName: job.serverName,
            command: "gateway",
            args: [],
            cwd: process.cwd(),
            method: "tools/call",
            toolName: job.toolName,
            arguments: req.safeArgs,
            response: null,
            status: "ERROR",
            errorMessage: message,
            durationMs,
            requestChars: req.requestChars,
            responseChars: 0,
            dlpRedactions: req.redactions,
          });
        } catch {
          // Best-effort recording
        }
      }

      if (err instanceof UpstreamNotFoundError) {
        throw new NonRetryableJobError(err.message);
      }
      throw err;
    }
  };
}
