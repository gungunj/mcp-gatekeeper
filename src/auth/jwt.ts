import { randomUUID, timingSafeEqual } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { AppConfig } from "../config.js";
import type { TokenRevocationStore } from "./revocation.js";

export type TokenKind = "access" | "refresh";
export type UserRole = "agent" | "approver" | "admin";

const VALID_ROLES = new Set<UserRole>(["agent", "approver", "admin"]);

export function isValidUserRole(value: unknown): value is UserRole {
  return typeof value === "string" && VALID_ROLES.has(value as UserRole);
}

export interface AuthClaims {
  tenantId: string;
  subject: string;
  role: UserRole;
  jti: string;
  tokenType: TokenKind;
  exp: number;
  iat: number;
}

export interface TokenPair {
  tokenType: "Bearer";
  role: UserRole;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  refreshExpiresIn: number;
}

export class AuthError extends Error {
  readonly code: "INVALID_TOKEN" | "TOKEN_REVOKED" | "WRONG_TOKEN_TYPE";

  constructor(code: "INVALID_TOKEN" | "TOKEN_REVOKED" | "WRONG_TOKEN_TYPE", message: string) {
    super(message);
    this.name = "AuthError";
    this.code = code;
  }
}

export class JwtAuthService {
  private readonly secretKey: Uint8Array;
  private readonly issuer: string;
  private readonly accessTokenTtlSec: number;
  private readonly refreshTokenTtlSec: number;
  private readonly tokenIssueApiKey: Buffer;

  constructor(
    config: AppConfig["auth"],
    private readonly revocationStore: TokenRevocationStore,
  ) {
    this.secretKey = new TextEncoder().encode(config.jwtSecret);
    this.issuer = config.jwtIssuer;
    this.accessTokenTtlSec = config.accessTokenTtlSec;
    this.refreshTokenTtlSec = config.refreshTokenTtlSec;
    this.tokenIssueApiKey = Buffer.from(config.tokenIssueApiKey, "utf8");
  }

  /**
   * Constant-time check of the bootstrap credential required to mint tokens
   * (`config.auth.tokenIssueApiKey`). Callers must not use a plain `===`
   * comparison here: that leaks the key through response timing.
   *
   * Fails closed when no expected key is configured, and rejects before
   * `timingSafeEqual` can throw on mismatched buffer lengths (length itself
   * is not secret, so the early return is safe).
   */
  verifyTokenIssueApiKey(candidate: string | null | undefined): boolean {
    if (this.tokenIssueApiKey.length === 0) return false;
    if (typeof candidate !== "string" || candidate.length === 0) return false;
    const provided = Buffer.from(candidate, "utf8");
    if (provided.length !== this.tokenIssueApiKey.length) return false;
    return timingSafeEqual(provided, this.tokenIssueApiKey);
  }

  async issueTokenPair(params: {
    tenantId: string;
    subject: string;
    role?: UserRole;
  }): Promise<TokenPair> {
    const role: UserRole = params.role ?? "agent";
    const [accessToken, refreshToken] = await Promise.all([
      this.signToken({
        tenantId: params.tenantId,
        subject: params.subject,
        role,
        tokenType: "access",
        ttlSec: this.accessTokenTtlSec,
      }),
      this.signToken({
        tenantId: params.tenantId,
        subject: params.subject,
        role,
        tokenType: "refresh",
        ttlSec: this.refreshTokenTtlSec,
      }),
    ]);

    return {
      tokenType: "Bearer",
      role,
      accessToken,
      refreshToken,
      expiresIn: this.accessTokenTtlSec,
      refreshExpiresIn: this.refreshTokenTtlSec,
    };
  }

  async verifyToken(token: string, expectedType: TokenKind): Promise<AuthClaims> {
    let payload: Record<string, unknown>;
    try {
      const verified = await jwtVerify(token, this.secretKey, {
        issuer: this.issuer,
        algorithms: ["HS256"],
      });
      payload = verified.payload as Record<string, unknown>;
    } catch {
      throw new AuthError("INVALID_TOKEN", "Token is invalid or expired");
    }

    const tenantId = typeof payload.tenant_id === "string" ? payload.tenant_id : "";
    const subject = typeof payload.sub === "string" ? payload.sub : "";
    const role: UserRole = isValidUserRole(payload.role) ? payload.role : "agent";
    const jti = typeof payload.jti === "string" ? payload.jti : "";
    const tokenType = payload.token_type;
    const exp = typeof payload.exp === "number" ? payload.exp : 0;
    const iat = typeof payload.iat === "number" ? payload.iat : 0;

    if (!tenantId || !subject || !jti || (tokenType !== "access" && tokenType !== "refresh")) {
      throw new AuthError("INVALID_TOKEN", "Token is missing required claims");
    }

    if (tokenType !== expectedType) {
      throw new AuthError("WRONG_TOKEN_TYPE", `Expected ${expectedType} token`);
    }

    const revoked = await this.revocationStore.isRevoked(jti);
    if (revoked) {
      throw new AuthError("TOKEN_REVOKED", "Token has been revoked");
    }

    return {
      tenantId,
      subject,
      role,
      jti,
      tokenType,
      exp,
      iat,
    };
  }

  /**
   * Rotate a refresh token: verify it, atomically consume its jti, and issue a fresh pair.
   *
   * The jti is consumed with a conditional Redis write (`SET NX EX`) *before*
   * the new pair is minted. That closes the verify-then-revoke TOCTOU window:
   * of two concurrent refreshes with the same token exactly one wins the NX
   * write, and every other attempt fails with `TOKEN_REVOKED` instead of also
   * receiving a valid token pair.
   */
  async refreshTokenPair(refreshToken: string): Promise<TokenPair> {
    const claims = await this.verifyToken(refreshToken, "refresh");
    const remainingSec = Math.max(1, claims.exp - Math.floor(Date.now() / 1000));
    const consumed = await this.revocationStore.revokeIfAbsent(claims.jti, remainingSec);
    if (!consumed) {
      throw new AuthError("TOKEN_REVOKED", "Refresh token has already been used or revoked");
    }
    return this.issueTokenPair({
      tenantId: claims.tenantId,
      subject: claims.subject,
      role: claims.role,
    });
  }

  /**
   * Revoke any valid access or refresh token by recording its jti until exp.
   */
  async revokeToken(token: string): Promise<void> {
    let payload: Record<string, unknown>;
    try {
      const verified = await jwtVerify(token, this.secretKey, {
        issuer: this.issuer,
        algorithms: ["HS256"],
      });
      payload = verified.payload as Record<string, unknown>;
    } catch {
      throw new AuthError("INVALID_TOKEN", "Token is invalid or expired");
    }

    const jti = typeof payload.jti === "string" ? payload.jti : "";
    const exp = typeof payload.exp === "number" ? payload.exp : 0;
    if (!jti || !exp) {
      throw new AuthError("INVALID_TOKEN", "Token is missing jti or exp");
    }

    const remainingSec = Math.max(1, exp - Math.floor(Date.now() / 1000));
    await this.revocationStore.revoke(jti, remainingSec);
  }

  private async signToken(params: {
    tenantId: string;
    subject: string;
    role: UserRole;
    tokenType: TokenKind;
    ttlSec: number;
  }): Promise<string> {
    return new SignJWT({
      tenant_id: params.tenantId,
      role: params.role,
      token_type: params.tokenType,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(this.issuer)
      .setSubject(params.subject)
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime(`${params.ttlSec}s`)
      .sign(this.secretKey);
  }
}
