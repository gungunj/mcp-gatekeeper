import type { FastifyInstance } from "fastify";
import type { ArtifactStore } from "../artifacts/store.js";
import type { JwtAuthService } from "../auth/jwt.js";
import { createRequireAuthPreHandler } from "../auth/middleware.js";

function parseOptionalInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function registerArtifactRoutes(
  app: FastifyInstance,
  artifactStore: ArtifactStore,
  authService: JwtAuthService,
): void {
  const requireAuth = createRequireAuthPreHandler(authService);

  app.get<{ Params: { id: string } }>(
    "/api/artifacts/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const tenantId = request.auth!.tenantId;
      const artifactId = request.params.id?.trim();

      if (!artifactId || artifactId.length > 128) {
        return reply.code(400).send({
          error: "VALIDATION_ERROR",
          message: "Invalid artifact id",
        });
      }

      const content = await artifactStore.read({ tenantId, artifactId });
      if (content === null) {
        return reply.code(404).send({
          error: "ARTIFACT_NOT_FOUND",
          message: `Artifact "${artifactId}" not found`,
        });
      }

      return reply.code(200).header("content-type", "application/json; charset=utf-8").send(content);
    },
  );

  app.get<{
    Params: { id: string };
    Querystring: { q?: string; limit?: string; context?: string };
  }>(
    "/api/artifacts/:id/search",
    { preHandler: requireAuth },
    async (request, reply) => {
      if (!artifactStore.search) {
        return reply.code(501).send({
          error: "SEARCH_NOT_SUPPORTED",
          message: "Configured artifact store does not support FTS5 search",
        });
      }

      const tenantId = request.auth!.tenantId;
      const artifactId = request.params.id?.trim();
      const query = request.query.q?.trim() ?? "";

      if (!artifactId || artifactId.length > 128) {
        return reply.code(400).send({
          error: "VALIDATION_ERROR",
          message: "Invalid artifact id",
        });
      }
      if (!query || query.length > 256) {
        return reply.code(400).send({
          error: "VALIDATION_ERROR",
          message: "Query parameter q is required and must be <= 256 chars",
        });
      }

      const limit = parseOptionalInt(request.query.limit, 10, 1, 50);
      const contextLines = parseOptionalInt(request.query.context, 1, 0, 5);

      const result = await artifactStore.search({
        tenantId,
        artifactId,
        query,
        limit,
        contextLines,
      });

      if (result === null) {
        return reply.code(404).send({
          error: "ARTIFACT_NOT_FOUND",
          message: `Artifact "${artifactId}" not found`,
        });
      }

      return reply.code(200).send(result);
    },
  );
}
