import type { FastifyInstance } from "fastify";
import type { JwtAuthService } from "../auth/jwt.js";
import {
  createRequireAuthPreHandler,
  createRequireRolePreHandler,
} from "../auth/middleware.js";
import {
  ApprovalAlreadyDecidedError,
  ApprovalNotFoundError,
  type ApprovalStatus,
  type JobRepository,
} from "../jobs/repository.js";
import type { JobWakeupNotifier } from "../worker/wakeup.js";

const VALID_STATUSES = new Set<ApprovalStatus>(["PENDING", "APPROVED", "REJECTED", "EXPIRED"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function registerApprovalRoutes(
  app: FastifyInstance,
  jobRepository: JobRepository,
  authService: JwtAuthService,
  wakeupNotifier?: JobWakeupNotifier,
): void {
  const requireAuth = createRequireAuthPreHandler(authService);
  const requireApprover = createRequireRolePreHandler(
    ["approver", "admin"],
    async ({ request, requiredRoles }) => {
      const auth = request.auth;
      if (!auth) return;
      await jobRepository.recordAuditLog({
        tenantId: auth.tenantId,
        actor: auth.subject,
        actorRole: auth.role,
        action: "rbac.denied",
        resourceType: "approval",
        resourceId: (request.params as { id?: string })?.id ?? "list",
        outcome: "DENY",
        traceId: request.traceId,
        details: { requiredRoles, method: request.method, path: request.url },
      });
    },
  );

  app.get<{ Querystring: { status?: string } }>(
    "/api/approvals",
    { preHandler: [requireAuth, requireApprover] },
    async (request, reply) => {
      const tenantId = request.auth!.tenantId;
      const rawStatus = request.query.status?.trim().toUpperCase();

      let status: ApprovalStatus | undefined;
      if (rawStatus) {
        if (!VALID_STATUSES.has(rawStatus as ApprovalStatus)) {
          return reply.code(400).send({
            error: "VALIDATION_ERROR",
            message: "status must be one of PENDING, APPROVED, REJECTED, EXPIRED",
          });
        }
        status = rawStatus as ApprovalStatus;
      }

      const approvals = await jobRepository.listApprovals(tenantId, status);
      return reply.code(200).send({ approvals });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/approvals/:id/decision",
    { preHandler: [requireAuth, requireApprover] },
    async (request, reply) => {
      const tenantId = request.auth!.tenantId;
      const decidedBy = request.auth!.subject;
      const approvalId = request.params.id?.trim();

      if (!approvalId || approvalId.length > 36) {
        return reply.code(400).send({
          error: "VALIDATION_ERROR",
          message: "Invalid approval id",
        });
      }

      if (!isPlainObject(request.body)) {
        return reply.code(400).send({
          error: "VALIDATION_ERROR",
          message: "Request body must be a JSON object",
        });
      }

      const rawDecision =
        typeof request.body.decision === "string"
          ? request.body.decision.trim().toUpperCase()
          : "";
      if (rawDecision !== "APPROVED" && rawDecision !== "REJECTED") {
        return reply.code(400).send({
          error: "VALIDATION_ERROR",
          message: 'decision must be "APPROVED" or "REJECTED"',
        });
      }

      let reason: string | null = null;
      if (request.body.reason !== undefined && request.body.reason !== null) {
        if (typeof request.body.reason !== "string" || request.body.reason.trim().length > 512) {
          return reply.code(400).send({
            error: "VALIDATION_ERROR",
            message: "reason must be a string <= 512 chars",
          });
        }
        reason = request.body.reason.trim() || null;
      }

      try {
        const result = await jobRepository.decideApproval({
          tenantId,
          approvalId,
          decision: rawDecision,
          decidedBy,
          reason,
        });

        if (rawDecision === "APPROVED" && result.job.status === "QUEUED" && wakeupNotifier) {
          await wakeupNotifier.notify(result.job.id);
        }

        await jobRepository.recordAuditLog({
          tenantId,
          actor: decidedBy,
          actorRole: request.auth!.role,
          action: "approval.decided",
          resourceType: "approval",
          resourceId: approvalId,
          outcome: rawDecision,
          traceId: request.traceId,
          details: { jobId: result.job.id, reason },
        });

        return reply.code(200).send(result);
      } catch (err) {
        if (err instanceof ApprovalNotFoundError) {
          return reply.code(404).send({
            error: "APPROVAL_NOT_FOUND",
            message: err.message,
          });
        }
        if (err instanceof ApprovalAlreadyDecidedError) {
          return reply.code(409).send({
            error: "APPROVAL_ALREADY_DECIDED",
            message: err.message,
            currentStatus: err.currentStatus,
          });
        }
        throw err;
      }
    },
  );
}
