import type { FastifyInstance } from "fastify";
import type { JwtAuthService } from "../auth/jwt.js";
import {
  createRequireAuthPreHandler,
  createRequireRolePreHandler,
} from "../auth/middleware.js";
import type { UpstreamMcpRegistry } from "../mcp/upstream.js";
import { exportRecording } from "../recorder/export.js";
import { RecordingNotFoundError, replayRecording } from "../recorder/replay.js";
import type { FlightRecorderStore, RecordingStatus } from "../recorder/store.js";

/**
 * Flight Recorder REST API (`/api/recordings`) for browsing, replaying,
 * and exporting DLP-sanitized MCP call traces captured by `mcp-gatekeeper wrap` or the gateway.
 */
export function registerRecordingRoutes(
  app: FastifyInstance,
  store: FlightRecorderStore,
  authService: JwtAuthService,
  upstreamRegistry?: UpstreamMcpRegistry,
): void {
  const requireAuth = createRequireAuthPreHandler(authService);
  const requireApproverOrAdmin = createRequireRolePreHandler(["approver", "admin"]);

  app.get<{
    Querystring: {
      server?: string;
      tool?: string;
      status?: string;
      search?: string;
      limit?: string;
    };
  }>("/api/recordings", { preHandler: requireAuth }, async (request, reply) => {
    const scope = { tenantId: request.auth!.tenantId, includeLocal: true };
    const parsedLimit = Number.parseInt(request.query.limit ?? "50", 10);
    const limit = Number.isFinite(parsedLimit) ? parsedLimit : 50;
    const status = request.query.status?.trim() as RecordingStatus | undefined;

    const recordings = store.list({
      ...scope,
      serverName: request.query.server?.trim() || undefined,
      toolName: request.query.tool?.trim() || undefined,
      status: status || undefined,
      search: request.query.search?.trim() || undefined,
      limit,
    });

    return reply.code(200).send({
      stats: store.getStats(scope),
      count: recordings.length,
      recordings,
    });
  });

  app.get<{ Params: { id: string } }>(
    "/api/recordings/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const scope = { tenantId: request.auth!.tenantId, includeLocal: true };
      const rec = store.getById(request.params.id, scope);
      if (!rec) {
        return reply.code(404).send({
          error: "RECORDING_NOT_FOUND",
          message: `Flight recording "${request.params.id}" not found`,
        });
      }
      return reply.code(200).send({ recording: rec });
    },
  );

  app.post<{
    Params: { id: string };
    Body: { arguments?: Record<string, unknown> };
  }>(
    "/api/recordings/:id/replay",
    { preHandler: [requireAuth, requireApproverOrAdmin] },
    async (request, reply) => {
      const scope = { tenantId: request.auth!.tenantId, includeLocal: true };
      try {
        const overrideArgs =
          request.body &&
          typeof request.body === "object" &&
          request.body.arguments &&
          typeof request.body.arguments === "object" &&
          !Array.isArray(request.body.arguments)
            ? request.body.arguments
            : undefined;

        const result = await replayRecording(store, request.params.id, {
          overrideArgs,
          scope,
          upstreamRegistry,
        });
        return reply.code(200).send(result);
      } catch (err) {
        if (err instanceof RecordingNotFoundError) {
          return reply.code(404).send({
            error: "RECORDING_NOT_FOUND",
            message: err.message,
          });
        }
        throw err;
      }
    },
  );

  app.get<{
    Params: { id: string };
    Querystring: { format?: string };
  }>("/api/recordings/:id/export", { preHandler: requireAuth }, async (request, reply) => {
    const scope = { tenantId: request.auth!.tenantId, includeLocal: true };
    const rec = store.getById(request.params.id, scope);
    if (!rec) {
      return reply.code(404).send({
        error: "RECORDING_NOT_FOUND",
        message: `Flight recording "${request.params.id}" not found`,
      });
    }
    const format = request.query.format?.toLowerCase() === "json" ? "json" : "md";
    const body = exportRecording(rec, format);
    const contentType =
      format === "json"
        ? "application/json; charset=utf-8"
        : "text/markdown; charset=utf-8";
    return reply.code(200).header("content-type", contentType).send(body);
  });
}
