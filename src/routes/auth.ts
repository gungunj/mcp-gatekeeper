import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  AuthError,
  isValidUserRole,
  type JwtAuthService,
  type UserRole,
} from "../auth/jwt.js";
import { extractBearerToken } from "../auth/middleware.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Read the bootstrap credential used to gate token minting.
 * Duplicate/array-valued headers are rejected (treated as missing).
 */
function readApiKeyHeader(request: FastifyRequest): string | null {
  const raw = request.headers["x-api-key"];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Token responses carry bearer credentials, so they must never be cached by
 * browsers, proxies, or the fetch cache.
 */
function applyNoStoreHeaders(reply: FastifyReply): void {
  reply.header("Cache-Control", "no-store");
  reply.header("Pragma", "no-cache");
}

export function registerAuthRoutes(app: FastifyInstance, authService: JwtAuthService): void {
  app.post("/api/auth/token", async (request, reply) => {
    // Gate token minting behind the bootstrap API key. Without this, anyone
    // could request tokens for an arbitrary tenantId and defeat tenant isolation.
    if (!authService.verifyTokenIssueApiKey(readApiKeyHeader(request))) {
      return reply.code(401).send({
        error: "UNAUTHORIZED",
        message: "Missing or invalid X-API-Key",
      });
    }

    if (!isPlainObject(request.body)) {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: "Request body must be a JSON object",
      });
    }

    const tenantId = typeof request.body.tenantId === "string" ? request.body.tenantId.trim() : "";
    const subject = typeof request.body.subject === "string" ? request.body.subject.trim() : "";

    if (!tenantId || tenantId.length > 64) {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: "tenantId is required and must be <= 64 chars",
      });
    }
    if (!subject || subject.length > 128) {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: "subject is required and must be <= 128 chars",
      });
    }

    let role: UserRole = "agent";
    if (request.body.role !== undefined) {
      if (!isValidUserRole(request.body.role)) {
        return reply.code(400).send({
          error: "VALIDATION_ERROR",
          message: 'role must be one of "agent", "approver", or "admin"',
        });
      }
      role = request.body.role;
    }

    const pair = await authService.issueTokenPair({ tenantId, subject, role });
    applyNoStoreHeaders(reply);
    return reply.code(200).send(pair);
  });

  app.post("/api/auth/refresh", async (request, reply) => {
    if (!isPlainObject(request.body) || typeof request.body.refreshToken !== "string") {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: "refreshToken is required",
      });
    }

    const refreshToken = request.body.refreshToken.trim();
    if (!refreshToken) {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: "refreshToken is required",
      });
    }

    try {
      const pair = await authService.refreshTokenPair(refreshToken);
      applyNoStoreHeaders(reply);
      return reply.code(200).send(pair);
    } catch (err) {
      if (err instanceof AuthError) {
        return reply.code(401).send({
          error: err.code,
          message: err.message,
        });
      }
      throw err;
    }
  });

  app.post("/api/auth/revoke", async (request, reply) => {
    const bearerToken = extractBearerToken(request);
    const bodyToken =
      isPlainObject(request.body) && typeof request.body.token === "string"
        ? request.body.token.trim()
        : null;
    const bodyRefreshToken =
      isPlainObject(request.body) && typeof request.body.refreshToken === "string"
        ? request.body.refreshToken.trim()
        : null;

    const tokensToRevoke = [bearerToken, bodyToken, bodyRefreshToken].filter(
      (t): t is string => Boolean(t && t.length > 0),
    );

    if (tokensToRevoke.length === 0) {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: "Provide an Authorization Bearer token or body.token / body.refreshToken to revoke",
      });
    }

    try {
      for (const token of new Set(tokensToRevoke)) {
        await authService.revokeToken(token);
      }
      return reply.code(200).send({ revoked: true });
    } catch (err) {
      if (err instanceof AuthError) {
        return reply.code(401).send({
          error: err.code,
          message: err.message,
        });
      }
      throw err;
    }
  });
}
