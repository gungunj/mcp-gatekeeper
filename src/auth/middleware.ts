import type { FastifyReply, FastifyRequest } from "fastify";
import { AuthError, type AuthClaims, type JwtAuthService, type UserRole } from "./jwt.js";

declare module "fastify" {
  interface FastifyRequest {
    auth?: AuthClaims;
  }
}

export function extractBearerToken(request: FastifyRequest): string | null {
  const raw = request.headers.authorization;
  if (typeof raw !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

/**
 * Fastify preHandler enforcing verified Bearer access JWTs.
 * Populates `request.auth` so downstream handlers never trust client-supplied tenant headers.
 */
export function createRequireAuthPreHandler(authService: JwtAuthService) {
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const token = extractBearerToken(request);
    if (!token) {
      return reply.code(401).send({
        error: "UNAUTHORIZED",
        message: "Missing or malformed Authorization Bearer token",
      });
    }

    try {
      request.auth = await authService.verifyToken(token, "access");
    } catch (err) {
      if (err instanceof AuthError) {
        return reply.code(401).send({
          error: err.code,
          message: err.message,
        });
      }
      throw err;
    }
  };
}

export type RbacDeniedHook = (params: {
  request: FastifyRequest;
  requiredRoles: UserRole[];
}) => Promise<void> | void;

/**
 * Fastify preHandler enforcing RBAC role separation (e.g., preventing an `agent`
 * token from self-approving its own high-risk tool calls or mutating policies).
 */
export function createRequireRolePreHandler(
  allowedRoles: UserRole[],
  onDenied?: RbacDeniedHook,
) {
  const allowedSet = new Set<UserRole>(allowedRoles);
  return async function requireRole(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const auth = request.auth;
    if (!auth) {
      return reply.code(401).send({
        error: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }

    if (!allowedSet.has(auth.role)) {
      await onDenied?.({ request, requiredRoles: allowedRoles });
      return reply.code(403).send({
        error: "FORBIDDEN",
        message: `Role "${auth.role}" is not permitted; requires one of: ${allowedRoles.join(", ")}`,
      });
    }
  };
}
