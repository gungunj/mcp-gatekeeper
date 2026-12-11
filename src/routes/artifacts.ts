import type { FastifyInstance } from "fastify";
import type { ArtifactStore } from "../artifacts/store.js";
import type { JwtAuthService } from "../auth/jwt.js";
import { createRequireAuthPreHandler } from "../auth/middleware.js";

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
}
