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

export interface UpstreamRouteOptions {
  /** Allow RFC1918 private network URLs (cloud metadata & link-local are always blocked). */
  allowPrivateUrls?: boolean;
}

const VALID_SERVER_NAME = /^[a-zA-Z0-9._-]{1,64}$/;
const UNSAFE_COMMAND_CHARS = /[\r\n\0]/;

const ALWAYS_BLOCKED_HOSTS = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "169.254.169.254",
  "169.254.170.2",
  "100.100.100.200",
  "0.0.0.0",
  "::",
  "fd00:ec2::254",
]);

function normalizeHostname(raw: string): string {
  const lower = raw.trim().toLowerCase().replace(/\.$/, "");
  if (lower.startsWith("[") && lower.endsWith("]")) {
    return lower.slice(1, -1);
  }
  return lower;
}

function extractMappedIpv4(hostname: string): string | null {
  const dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(hostname);
  if (dotted) return dotted[1]!;
  // Node's URL parser normalizes `::ffff:169.254.169.254` to `::ffff:a9fe:a9fe`
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(hostname);
  if (!hex) return null;
  const hi = Number.parseInt(hex[1]!, 16);
  const lo = Number.parseInt(hex[2]!, 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isLinkLocalOrMetadataIpv4(ip: string): boolean {
  return ip.startsWith("169.254.") || ip === "100.100.100.200" || ip === "0.0.0.0";
}

function isPrivateRfc1918Ipv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/**
 * Validate an upstream Streamable HTTP URL against SSRF targets.
 * Returns an error message string if rejected, or null if valid.
 */
export function validateUpstreamHttpUrl(
  url: string,
  options: UpstreamRouteOptions = {},
): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "url must be a valid URL";
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "url must use http:// or https://";
  }
  if (parsed.username || parsed.password) {
    return "url must not contain embedded credentials (use headers instead)";
  }

  const host = normalizeHostname(parsed.hostname);
  const mappedIpv4 = extractMappedIpv4(host);
  const effectiveIp = mappedIpv4 ?? host;

  if (
    ALWAYS_BLOCKED_HOSTS.has(host) ||
    ALWAYS_BLOCKED_HOSTS.has(effectiveIp) ||
    isLinkLocalOrMetadataIpv4(effectiveIp) ||
    /^fe[89ab][0-9a-f]:/i.test(host)
  ) {
    return `url host "${host}" is blocked by SSRF protection (cloud metadata / link-local)`;
  }

  if (!options.allowPrivateUrls) {
    const isUniqueLocalIpv6 = /^f[cd][0-9a-f]{2}:/i.test(host);
    if (isPrivateRfc1918Ipv4(effectiveIp) || isUniqueLocalIpv6) {
      return `url host "${host}" is a private network address (set ALLOW_PRIVATE_UPSTREAM_URLS=true to allow)`;
    }
  }

  return null;
}

function isStringRecord(val: unknown): val is Record<string, string> {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  return Object.values(val).every((v) => typeof v === "string");
}

function parseUpstreamBody(
  body: RegisterUpstreamBody,
  options: UpstreamRouteOptions = {},
): UpstreamServerConfig | string {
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
    if (UNSAFE_COMMAND_CHARS.test(command)) {
      return "command contains illegal control characters";
    }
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
    const urlError = validateUpstreamHttpUrl(url, options);
    if (urlError) return urlError;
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
  options: UpstreamRouteOptions = {},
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
      const parsed = parseUpstreamBody(request.body ?? {}, options);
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
