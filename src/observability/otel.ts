import { randomBytes } from "node:crypto";

export interface GenAiSpan {
  traceId: string;
  spanId: string;
  name: string;
  tenantId: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  durationMs: number;
  status: "OK" | "ERROR";
  errorMessage?: string;
  attributes: Record<string, string | number | boolean>;
}

export type OtlpSendFn = (endpoint: string, payload: Record<string, unknown>) => Promise<void>;

export interface GenAiTracerOptions {
  serviceName?: string;
  otlpEndpoint?: string | null;
  maxBufferedSpans?: number;
  sendOtlp?: OtlpSendFn;
}

function toHexTraceId(seed?: string | null): string {
  if (seed) {
    const hexOnly = seed.replace(/[^a-fA-F0-9]/g, "").toLowerCase();
    if (hexOnly.length >= 32) return hexOnly.slice(0, 32);
  }
  return randomBytes(16).toString("hex");
}

function toOtlpAttributes(attrs: Record<string, string | number | boolean>) {
  return Object.entries(attrs).map(([key, value]) => {
    if (typeof value === "boolean") {
      return { key, value: { boolValue: value } };
    }
    if (typeof value === "number") {
      return Number.isInteger(value)
        ? { key, value: { intValue: String(value) } }
        : { key, value: { doubleValue: value } };
    }
    return { key, value: { stringValue: value } };
  });
}

/**
 * Lightweight OpenTelemetry GenAI Semantic Conventions tracer with in-memory tenant-scoped
 * ring buffer and optional OTLP/HTTP JSON export (compatible with Jaeger, Tempo, and Langfuse).
 */
export class GenAiTracer {
  private readonly serviceName: string;
  private readonly otlpEndpoint: string | null;
  private readonly maxBufferedSpans: number;
  private readonly sendOtlp?: OtlpSendFn;
  private readonly spans: GenAiSpan[] = [];

  constructor(options: GenAiTracerOptions = {}) {
    this.serviceName = options.serviceName ?? "mcp-gatekeeper";
    this.otlpEndpoint = options.otlpEndpoint?.trim() || null;
    this.maxBufferedSpans = Math.max(10, options.maxBufferedSpans ?? 200);
    this.sendOtlp = options.sendOtlp;
  }

  recordToolSpan(params: {
    tenantId: string;
    jobId: string;
    serverName: string;
    toolName: string;
    traceId?: string | null;
    startedAtMs: number;
    endedAtMs: number;
    status: "OK" | "ERROR";
    errorMessage?: string;
    offloaded?: boolean;
    savedChars?: number;
  }): GenAiSpan {
    const span: GenAiSpan = {
      traceId: toHexTraceId(params.traceId),
      spanId: randomBytes(8).toString("hex"),
      name: `execute_tool ${params.serverName}__${params.toolName}`,
      tenantId: params.tenantId,
      startTimeUnixNano: `${Math.round(params.startedAtMs * 1_000_000)}`,
      endTimeUnixNano: `${Math.round(params.endedAtMs * 1_000_000)}`,
      durationMs: Math.round((params.endedAtMs - params.startedAtMs) * 100) / 100,
      status: params.status,
      ...(params.errorMessage ? { errorMessage: params.errorMessage } : {}),
      attributes: {
        "gen_ai.system": "mcp",
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": params.toolName,
        "mcp.server.name": params.serverName,
        "mcp.job.id": params.jobId,
        "mcp.tenant.id": params.tenantId,
        "mcp.artifact.offloaded": Boolean(params.offloaded),
        ...(params.savedChars ? { "mcp.artifact.saved_chars": params.savedChars } : {}),
      },
    };

    this.spans.unshift(span);
    if (this.spans.length > this.maxBufferedSpans) {
      this.spans.length = this.maxBufferedSpans;
    }

    if (this.otlpEndpoint) {
      void this.exportSpan(span);
    }

    return span;
  }

  listTenantSpans(tenantId: string, limit = 50): GenAiSpan[] {
    const safeLimit = Math.min(200, Math.max(1, limit));
    return this.spans.filter((s) => s.tenantId === tenantId).slice(0, safeLimit);
  }

  buildOtlpPayload(span: GenAiSpan): Record<string, unknown> {
    return {
      resourceSpans: [
        {
          resource: {
            attributes: toOtlpAttributes({
              "service.name": this.serviceName,
            }),
          },
          scopeSpans: [
            {
              scope: {
                name: "mcp-gatekeeper.genai",
                version: "0.1.0",
              },
              spans: [
                {
                  traceId: span.traceId,
                  spanId: span.spanId,
                  name: span.name,
                  kind: 3, // SPAN_KIND_CLIENT
                  startTimeUnixNano: span.startTimeUnixNano,
                  endTimeUnixNano: span.endTimeUnixNano,
                  attributes: toOtlpAttributes(span.attributes),
                  status: {
                    code: span.status === "OK" ? 1 : 2,
                    ...(span.errorMessage ? { message: span.errorMessage } : {}),
                  },
                },
              ],
            },
          ],
        },
      ],
    };
  }

  private async exportSpan(span: GenAiSpan): Promise<void> {
    if (!this.otlpEndpoint) return;
    const url = this.otlpEndpoint.endsWith("/v1/traces")
      ? this.otlpEndpoint
      : `${this.otlpEndpoint.replace(/\/+$/, "")}/v1/traces`;
    const payload = this.buildOtlpPayload(span);

    try {
      if (this.sendOtlp) {
        await this.sendOtlp(url, payload);
      } else {
        await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(3_000),
        });
      }
    } catch {
      // Best-effort telemetry export must never impact tool execution.
    }
  }
}
