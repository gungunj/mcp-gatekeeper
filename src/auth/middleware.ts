import type { FastifyReply, FastifyRequest } from "fastify";
import { AuthError, type AuthClaims, type JwtAuthService } from "./jwt.js";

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
