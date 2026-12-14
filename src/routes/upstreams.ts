import type { FastifyInstance } from "fastify";
import type { JwtAuthService } from "../auth/jwt.js";
import {
  createRequireAuthPreHandler,
  createRequireRolePreHandler,
} from "../auth/middleware.js";
import type { JobRepository } from "../jobs/repository.js";
import {
  UpstreamNotFoundError,
  type UpstreamMcpRegistry,
  type UpstreamServerConfig,
} from "../mcp/upstream.js";

interface RegisterUpstreamBody {
  name?: unknown;
  transport?: unknown;
  command?: unknown;
  args?: unknown;
  env?: unknown;
  cwd?: unknown;
  url?: unknown;
  headers?: unknown;
}

const VALID_SERVER_NAME = /^[a-zA-Z0-9._-]{1,64}$/;

function isStringRecord(val: unknown): val is Record<string, string> {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  return Object.values(val).every((v) => typeof v === "string");
}

function parseUpstreamBody(body: RegisterUpstreamBody): UpstreamServerConfig | string {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!VALID_SERVER_NAME.test(name)) {
    return "name must match /^[a-zA-Z0-9._-]{1,64}$/";
  }
  if (name === "gatekeeper" || name.startsWith("gatekeeper_")) {
    return "name 'gatekeeper' is reserved for built-in gateway tools";
  }

  if (body.transport === "stdio") {
    const command = typeof body.command === "string" ? body.command.trim() : "";
    if (!command) return "command is required for stdio transport";
    const args = Array.isArray(body.args)
      ? body.args.filter((a): a is string => typeof a === "string")
      : undefined;
    const env = isStringRecord(body.env) ? body.env : undefined;
    const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : undefined;
    return { name, transport: "stdio", command, args, env, cwd };
  }

  if (body.transport === "streamable-http") {
    const url = typeof body.url === "string" ? body.url.trim() : "";
    if (!url) return "url is required for streamable-http transport";
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return "url must use http:// or https://";
      }
    } catch {
      return "url must be a valid URL";
    }
    const headers = isStringRecord(body.headers) ? body.headers : undefined;
    return { name, transport: "streamable-http", url, headers };
  }

  return "transport must be 'stdio' or 'streamable-http'";
}

/**
 * Dynamic Upstream MCP Server Management API (`/api/upstreams`).
 * Allows admins to register, probe, and unregister upstream MCP servers at runtime.
 */
export function registerUpstreamRoutes(
  app: FastifyInstance,
  upstreamRegistry: UpstreamMcpRegistry,
  authService: JwtAuthService,
  jobRepository?: JobRepository,
): void {
  const requireAuth = createRequireAuthPreHandler(authService);
  const onRbacDenied = jobRepository
    ? async ({
        request,
        requiredRoles,
      }: {
        request: Parameters<typeof requireAuth>[0];
        requiredRoles: string[];
      }) => {
        if (!request.auth) return;
        await jobRepository.recordAuditLog({
          tenantId: request.auth.tenantId,
          actor: request.auth.subject,
          actorRole: request.auth.role,
          action: "rbac.denied",
          resourceType: "upstream",
          resourceId: request.url,
          outcome: "DENY",
          traceId: request.traceId,
          details: { requiredRoles },
        });
      }
    : undefined;
  const requireAdmin = createRequireRolePreHandler(["admin"], onRbacDenied);
  const requireApproverOrAdmin = createRequireRolePreHandler(["approver", "admin"], onRbacDenied);

  app.get("/api/upstreams", { preHandler: requireAuth }, async (_request, reply) => {
    const upstreams = upstreamRegistry.listConfigs();
    return reply.code(200).send({ count: upstreams.length, upstreams });
  });

  app.post<{ Body: RegisterUpstreamBody }>(
    "/api/upstreams",
    { preHandler: [requireAuth, requireAdmin] },
    async (request, reply) => {
      const parsed = parseUpstreamBody(request.body ?? {});
      if (typeof parsed === "string") {
        return reply.code(400).send({ error: "BAD_REQUEST", message: parsed });
      }

      upstreamRegistry.register(parsed);

      if (jobRepository) {
        await jobRepository.recordAuditLog({
          tenantId: request.auth!.tenantId,
          actor: request.auth!.subject,
          actorRole: request.auth!.role,
          action: "upstream.registered",
          resourceType: "upstream",
          resourceId: parsed.name,
          outcome: "ALLOW",
          traceId: request.traceId,
          details: { transport: parsed.transport },
        });
      }

      const summary = upstreamRegistry.listConfigs().find((c) => c.name === parsed.name);
      return reply.code(201).send({ upstream: summary });
    },
  );

  app.delete<{ Params: { name: string } }>(
    "/api/upstreams/:name",
    { preHandler: [requireAuth, requireAdmin] },
    async (request, reply) => {
      const removed = await upstreamRegistry.unregister(request.params.name);
      if (!removed) {
        return reply.code(404).send({
          error: "UPSTREAM_NOT_FOUND",
          message: `Upstream "${request.params.name}" is not registered`,
        });
      }

      if (jobRepository) {
        await jobRepository.recordAuditLog({
          tenantId: request.auth!.tenantId,
          actor: request.auth!.subject,
          actorRole: request.auth!.role,
          action: "upstream.unregistered",
          resourceType: "upstream",
          resourceId: request.params.name,
          outcome: "ALLOW",
          traceId: request.traceId,
        });
      }

      return reply.code(200).send({ deleted: true, name: request.params.name });
    },
  );

  app.post<{ Params: { name: string } }>(
    "/api/upstreams/:name/probe",
    { preHandler: [requireAuth, requireApproverOrAdmin] },
    async (request, reply) => {
      try {
        const result = await upstreamRegistry.probeServer(request.params.name);
        return reply.code(200).send(result);
      } catch (err) {
        if (err instanceof UpstreamNotFoundError) {
          return reply.code(404).send({
            error: "UPSTREAM_NOT_FOUND",
            message: err.message,
          });
        }
        throw err;
      }
    },
  );
}
