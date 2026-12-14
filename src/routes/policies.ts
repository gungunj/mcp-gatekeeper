import type { FastifyInstance } from "fastify";
import type { JwtAuthService } from "../auth/jwt.js";
import {
  createRequireAuthPreHandler,
  createRequireRolePreHandler,
} from "../auth/middleware.js";
import type { JobRepository } from "../jobs/repository.js";
import { ToolPolicyEngine, type PolicyAction } from "../policy/tool-policy.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function registerPolicyRoutes(
  app: FastifyInstance,
  jobRepository: JobRepository,
  authService: JwtAuthService,
  policyEngine?: ToolPolicyEngine,
): void {
  const requireAuth = createRequireAuthPreHandler(authService);
  const requireAdmin = createRequireRolePreHandler(
    ["admin"],
    async ({ request, requiredRoles }) => {
      const auth = request.auth;
      if (!auth) return;
      await jobRepository.recordAuditLog({
        tenantId: auth.tenantId,
        actor: auth.subject,
        actorRole: auth.role,
        action: "rbac.denied",
        resourceType: "policy_rule",
        resourceId: (request.params as { id?: string })?.id ?? "upsert",
        outcome: "DENY",
        traceId: request.traceId,
        details: { requiredRoles, method: request.method, path: request.url },
      });
    },
  );
  const engine = policyEngine ?? new ToolPolicyEngine();

  app.get("/api/policies", { preHandler: requireAuth }, async (request, reply) => {
    const tenantId = request.auth!.tenantId;
    const rules = await jobRepository.listPolicyRules(tenantId);
    return reply.code(200).send({
      rules,
      defaultRules: engine.getDefaultRules(),
    });
  });

  app.post("/api/policies", { preHandler: [requireAuth, requireAdmin] }, async (request, reply) => {
    const tenantId = request.auth!.tenantId;
    if (!isPlainObject(request.body)) {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: "Request body must be a JSON object",
      });
    }

    const serverName =
      typeof request.body.serverName === "string" ? request.body.serverName.trim() : "";
    const toolPattern =
      typeof request.body.toolPattern === "string" ? request.body.toolPattern.trim() : "";
    const rawAction =
      typeof request.body.action === "string"
        ? request.body.action.trim().toUpperCase()
        : "REQUIRE_APPROVAL";
    const policyRule =
      typeof request.body.policyRule === "string" && request.body.policyRule.trim()
        ? request.body.policyRule.trim()
        : rawAction === "ALLOW"
          ? "tenant_allow_override"
          : "tenant_custom_approval";

    if (!serverName || serverName.length > 128) {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: 'serverName is required (e.g. "prod-db" or "*") and must be <= 128 chars',
      });
    }
    if (!toolPattern || toolPattern.length > 128) {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: 'toolPattern is required (e.g. "drop_*" or "send_email") and must be <= 128 chars',
      });
    }
    if (rawAction !== "REQUIRE_APPROVAL" && rawAction !== "ALLOW") {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: 'action must be "REQUIRE_APPROVAL" or "ALLOW"',
      });
    }
    if (policyRule.length > 128) {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: "policyRule must be <= 128 chars",
      });
    }

    const saved = await jobRepository.upsertPolicyRule({
      tenantId,
      serverName,
      toolPattern,
      action: rawAction as PolicyAction,
      policyRule,
    });

    await jobRepository.recordAuditLog({
      tenantId,
      actor: request.auth!.subject,
      actorRole: request.auth!.role,
      action: "policy.upserted",
      resourceType: "policy_rule",
      resourceId: saved.id,
      outcome: "ALLOW",
      traceId: request.traceId,
      details: { serverName, toolPattern, action: rawAction, policyRule },
    });

    return reply.code(201).send({ rule: saved });
  });

  app.delete<{ Params: { id: string } }>(
    "/api/policies/:id",
    { preHandler: [requireAuth, requireAdmin] },
    async (request, reply) => {
      const tenantId = request.auth!.tenantId;
      const ruleId = request.params.id?.trim();

      if (!ruleId || ruleId.length > 36) {
        return reply.code(400).send({
          error: "VALIDATION_ERROR",
          message: "Invalid policy rule id",
        });
      }

      const deleted = await jobRepository.deletePolicyRule(tenantId, ruleId);
      if (!deleted) {
        return reply.code(404).send({
          error: "POLICY_NOT_FOUND",
          message: `Policy rule "${ruleId}" not found`,
        });
      }

      await jobRepository.recordAuditLog({
        tenantId,
        actor: request.auth!.subject,
        actorRole: request.auth!.role,
        action: "policy.deleted",
        resourceType: "policy_rule",
        resourceId: ruleId,
        outcome: "ALLOW",
        traceId: request.traceId,
      });

      return reply.code(200).send({ deleted: true });
    },
  );
}
