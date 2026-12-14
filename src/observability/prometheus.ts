import type { FastifyInstance } from "fastify";
import type { CircuitBreakerRegistry, CircuitState } from "../resilience/circuit-breaker.js";

const DEFAULT_DURATION_BUCKETS_MS = [5, 15, 50, 150, 500, 1500, 5000];

interface HistogramSeries {
  buckets: number[];
  sum: number;
  count: number;
}

function escapeLabelValue(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("\n", "\\n").replaceAll('"', '\\"');
}

function formatLabels(labels: Record<string, string>): string {
  const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return "";
  return `{${entries.map(([k, v]) => `${k}="${escapeLabelValue(v)}"`).join(",")}}`;
}

function stateToGauge(state: CircuitState): number {
  if (state === "CLOSED") return 0;
  if (state === "HALF_OPEN") return 1;
  return 2;
}

/**
 * Lightweight zero-dependency Prometheus Exposition Format 0.0.4 metrics collector.
 */
export class PrometheusMetricsCollector {
  private readonly httpRequests = new Map<string, number>();
  private readonly httpDuration = new Map<string, HistogramSeries>();
  private readonly toolCalls = new Map<string, number>();
  private readonly toolDuration = new Map<string, HistogramSeries>();
  private artifactSavedCharsTotal = 0;

  recordHttpRequest(params: {
    method: string;
    route: string;
    statusCode: number;
    durationMs: number;
  }): void {
    const counterKey = formatLabels({
      method: params.method.toUpperCase(),
      route: params.route,
      status_code: String(params.statusCode),
    });
    this.httpRequests.set(counterKey, (this.httpRequests.get(counterKey) ?? 0) + 1);

    const histKey = formatLabels({
      method: params.method.toUpperCase(),
      route: params.route,
    });
    this.observeHistogram(this.httpDuration, histKey, params.durationMs);
  }

  recordToolCall(params: {
    serverName: string;
    toolName: string;
    outcome: "succeeded" | "failed" | "circuit_open";
    durationMs: number;
    savedChars?: number;
  }): void {
    const counterKey = formatLabels({
      server: params.serverName,
      tool: params.toolName,
      outcome: params.outcome,
    });
    this.toolCalls.set(counterKey, (this.toolCalls.get(counterKey) ?? 0) + 1);

    const histKey = formatLabels({
      server: params.serverName,
      tool: params.toolName,
    });
    this.observeHistogram(this.toolDuration, histKey, params.durationMs);

    if (params.savedChars && params.savedChars > 0) {
      this.artifactSavedCharsTotal += params.savedChars;
    }
  }

  renderText(circuitBreakers?: CircuitBreakerRegistry): string {
    const lines: string[] = [];

    lines.push("# HELP mcp_gatekeeper_http_requests_total Total HTTP requests handled by the gateway.");
    lines.push("# TYPE mcp_gatekeeper_http_requests_total counter");
    for (const [labels, count] of this.httpRequests.entries()) {
      lines.push(`mcp_gatekeeper_http_requests_total${labels} ${count}`);
    }

    lines.push("# HELP mcp_gatekeeper_http_request_duration_ms HTTP request duration in milliseconds.");
    lines.push("# TYPE mcp_gatekeeper_http_request_duration_ms histogram");
    this.renderHistogram(lines, "mcp_gatekeeper_http_request_duration_ms", this.httpDuration);

    lines.push("# HELP mcp_gatekeeper_mcp_tool_calls_total Total upstream MCP tool executions by outcome.");
    lines.push("# TYPE mcp_gatekeeper_mcp_tool_calls_total counter");
    for (const [labels, count] of this.toolCalls.entries()) {
      lines.push(`mcp_gatekeeper_mcp_tool_calls_total${labels} ${count}`);
    }

    lines.push("# HELP mcp_gatekeeper_mcp_tool_duration_ms Upstream MCP tool execution latency in milliseconds.");
    lines.push("# TYPE mcp_gatekeeper_mcp_tool_duration_ms histogram");
    this.renderHistogram(lines, "mcp_gatekeeper_mcp_tool_duration_ms", this.toolDuration);

    lines.push("# HELP mcp_gatekeeper_artifact_saved_chars_total Characters saved from LLM context via 60/40 offload.");
    lines.push("# TYPE mcp_gatekeeper_artifact_saved_chars_total counter");
    lines.push(`mcp_gatekeeper_artifact_saved_chars_total ${this.artifactSavedCharsTotal}`);

    lines.push("# HELP mcp_gatekeeper_circuit_breaker_state Circuit breaker state per upstream (0=CLOSED, 1=HALF_OPEN, 2=OPEN).");
    lines.push("# TYPE mcp_gatekeeper_circuit_breaker_state gauge");
    if (circuitBreakers) {
      const snapshots = circuitBreakers.getAllSnapshots();
      for (const [server, snap] of Object.entries(snapshots)) {
        lines.push(
          `mcp_gatekeeper_circuit_breaker_state${formatLabels({ server })} ${stateToGauge(snap.state)}`,
        );
      }
    }

    return `${lines.join("\n")}\n`;
  }

  private observeHistogram(
    store: Map<string, HistogramSeries>,
    key: string,
    valueMs: number,
  ): void {
    let series = store.get(key);
    if (!series) {
      series = {
        buckets: new Array(DEFAULT_DURATION_BUCKETS_MS.length).fill(0) as number[],
        sum: 0,
        count: 0,
      };
      store.set(key, series);
    }

    for (let i = 0; i < DEFAULT_DURATION_BUCKETS_MS.length; i++) {
      if (valueMs <= DEFAULT_DURATION_BUCKETS_MS[i]!) {
        series.buckets[i] = (series.buckets[i] ?? 0) + 1;
      }
    }
    series.sum += Math.max(0, valueMs);
    series.count += 1;
  }

  private renderHistogram(
    lines: string[],
    metricName: string,
    store: Map<string, HistogramSeries>,
  ): void {
    for (const [rawLabels, series] of store.entries()) {
      const inner = rawLabels.startsWith("{") && rawLabels.endsWith("}")
        ? rawLabels.slice(1, -1)
        : "";
      for (let i = 0; i < DEFAULT_DURATION_BUCKETS_MS.length; i++) {
        const le = String(DEFAULT_DURATION_BUCKETS_MS[i]!);
        const bucketLabels = inner ? `{${inner},le="${le}"}` : `{le="${le}"}`;
        lines.push(`${metricName}_bucket${bucketLabels} ${series.buckets[i] ?? 0}`);
      }
      const infLabels = inner ? `{${inner},le="+Inf"}` : `{le="+Inf"}`;
      lines.push(`${metricName}_bucket${infLabels} ${series.count}`);
      lines.push(`${metricName}_sum${rawLabels} ${Math.round(series.sum * 100) / 100}`);
      lines.push(`${metricName}_count${rawLabels} ${series.count}`);
    }
  }
}

declare module "fastify" {
  interface FastifyRequest {
    _promStartMs?: number;
  }
}

export function registerPrometheusHooks(
  app: FastifyInstance,
  collector: PrometheusMetricsCollector,
): void {
  app.addHook("onRequest", async (request) => {
    request._promStartMs = performance.now();
  });

  app.addHook("onResponse", async (request, reply) => {
    const route = request.routeOptions?.url || request.url.split("?")[0] || "unknown";
    if (route === "/metrics") return;
    const durationMs =
      request._promStartMs !== undefined ? performance.now() - request._promStartMs : 0;
    collector.recordHttpRequest({
      method: request.method,
      route,
      statusCode: reply.statusCode,
      durationMs,
    });
  });
}
