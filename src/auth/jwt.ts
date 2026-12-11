import { randomUUID } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { AppConfig } from "../config.js";
import type { TokenRevocationStore } from "./revocation.js";

export type TokenKind = "access" | "refresh";

export interface AuthClaims {
  tenantId: string;
  subject: string;
  jti: string;
  tokenType: TokenKind;
  exp: number;
  iat: number;
}

export interface TokenPair {
  tokenType: "Bearer";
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

  constructor(
    config: AppConfig["auth"],
    private readonly revocationStore: TokenRevocationStore,
  ) {
    this.secretKey = new TextEncoder().encode(config.jwtSecret);
    this.issuer = config.jwtIssuer;
    this.accessTokenTtlSec = config.accessTokenTtlSec;
    this.refreshTokenTtlSec = config.refreshTokenTtlSec;
  }

  async issueTokenPair(params: { tenantId: string; subject: string }): Promise<TokenPair> {
    const [accessToken, refreshToken] = await Promise.all([
      this.signToken({
        tenantId: params.tenantId,
        subject: params.subject,
        tokenType: "access",
        ttlSec: this.accessTokenTtlSec,
      }),
      this.signToken({
        tenantId: params.tenantId,
        subject: params.subject,
        tokenType: "refresh",
        ttlSec: this.refreshTokenTtlSec,
      }),
    ]);

    return {
      tokenType: "Bearer",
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
      jti,
      tokenType,
      exp,
      iat,
    };
  }

  /**
   * Rotate a refresh token: verify it, revoke its jti immediately, and issue a fresh pair.
   */
  async refreshTokenPair(refreshToken: string): Promise<TokenPair> {
    const claims = await this.verifyToken(refreshToken, "refresh");
    await this.revokeClaims(claims);
    return this.issueTokenPair({
      tenantId: claims.tenantId,
      subject: claims.subject,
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

  private async revokeClaims(claims: AuthClaims): Promise<void> {
    const remainingSec = Math.max(1, claims.exp - Math.floor(Date.now() / 1000));
    await this.revocationStore.revoke(claims.jti, remainingSec);
  }

  private async signToken(params: {
    tenantId: string;
    subject: string;
    tokenType: TokenKind;
    ttlSec: number;
  }): Promise<string> {
    return new SignJWT({
      tenant_id: params.tenantId,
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
