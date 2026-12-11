import { UpstreamNotFoundError, type UpstreamMcpRegistry } from "../mcp/upstream.js";
import type { JobHandler } from "./worker.js";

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

/**
 * Create a JobWorker handler that dispatches jobs to registered upstream MCP servers.
 */
export function createMcpJobHandler(registry: UpstreamMcpRegistry): JobHandler {
  return async (job, { signal }) => {
    try {
      const result = await registry.callTool({
        serverName: job.serverName,
        toolName: job.toolName,
        arguments: job.arguments,
        signal,
        timeoutMs: job.timeoutMs,
      });

      if (result.isError) {
        throw new NonRetryableJobError(extractMcpErrorText(result.content));
      }

      return {
        resultJson: JSON.stringify(result),
      };
    } catch (err) {
      if (err instanceof UpstreamNotFoundError) {
        throw new NonRetryableJobError(err.message);
      }
      throw err;
    }
  };
}
