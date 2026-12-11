import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";

declare module "fastify" {
  interface FastifyRequest {
    traceId: string;
  }
}

/**
 * Attach end-to-end X-Trace-Id propagation:
 * - Reuses caller's X-Trace-Id (when <= 64 chars) or mints a UUID.
 * - Binds traceId to Fastify's structured request logger.
 * - Echoes X-Trace-Id on every HTTP response.
 */
export function registerTraceHooks(app: FastifyInstance): void {
  app.addHook("onRequest", async (request) => {
    const raw = request.headers["x-trace-id"];
    const incoming =
      typeof raw === "string"
        ? raw.trim()
        : Array.isArray(raw) && typeof raw[0] === "string"
          ? raw[0].trim()
          : "";

    const traceId = incoming.length > 0 && incoming.length <= 64 ? incoming : randomUUID();
    request.traceId = traceId;
    request.log = request.log.child({ traceId });
  });

  app.addHook("onSend", async (request, reply, payload) => {
    if (request.traceId) {
      reply.header("x-trace-id", request.traceId);
    }
    return payload;
  });
}
