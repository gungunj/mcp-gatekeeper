import type { FastifyInstance } from "fastify";
import type { JwtAuthService } from "../auth/jwt.js";
import {
  createRequireAuthPreHandler,
  createRequireRolePreHandler,
} from "../auth/middleware.js";
import type { JobRepository } from "../jobs/repository.js";

export function registerAuditRoutes(
  app: FastifyInstance,
  jobRepository: JobRepository,
  authService: JwtAuthService,
): void {
  const requireAuth = createRequireAuthPreHandler(authService);
  const requireAuditor = createRequireRolePreHandler(["approver", "admin"], async ({ request, requiredRoles }) => {
    const auth = request.auth;
    if (!auth) return;
    await jobRepository.recordAuditLog({
      tenantId: auth.tenantId,
      actor: auth.subject,
      actorRole: auth.role,
      action: "rbac.denied",
      resourceType: "audit_logs",
      resourceId: "list",
      outcome: "DENY",
      traceId: request.traceId,
      details: { requiredRoles, path: request.url },
    });
  });

  app.get<{ Querystring: { action?: string; limit?: string } }>(
    "/api/audit-logs",
    { preHandler: [requireAuth, requireAuditor] },
    async (request, reply) => {
      const tenantId = request.auth!.tenantId;
      const parsedLimit = Number.parseInt(request.query.limit ?? "50", 10);
      const limit = Number.isFinite(parsedLimit) ? parsedLimit : 50;
      const logs = await jobRepository.listAuditLogs(tenantId, {
        action: request.query.action,
        limit,
      });

      return reply.code(200).send({
        tenantId,
        count: logs.length,
        logs,
      });
    },
  );
}
