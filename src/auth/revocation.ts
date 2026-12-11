import type { Redis } from "ioredis";

export interface TokenRevocationStore {
  revoke(jti: string, ttlSeconds: number): Promise<void>;
  /**
   * Atomically revoke a JTI only if it is not already revoked.
   *
   * Backed by `SET key 1 EX ttl NX`: returns true when this caller won the
   * conditional write (first use), false when the JTI was already
   * revoked/consumed (replay of a rotated refresh token or a concurrent use).
   */
  revokeIfAbsent(jti: string, ttlSeconds: number): Promise<boolean>;
  isRevoked(jti: string): Promise<boolean>;
}

const DEFAULT_KEY_PREFIX = "mcp_gatekeeper:auth:revoked:";

/**
 * Redis-backed JTI blacklist. Each revoked token ID expires automatically when its JWT exp passes.
 */
export class RedisTokenRevocationStore implements TokenRevocationStore {
  constructor(
    private readonly redis: Redis,
    private readonly keyPrefix = DEFAULT_KEY_PREFIX,
  ) {}

  async revoke(jti: string, ttlSeconds: number): Promise<void> {
    const safeTtl = this.normalizeTtl(ttlSeconds);
    await this.ensureConnected();
    await this.redis.set(`${this.keyPrefix}${jti}`, "1", "EX", safeTtl);
  }

  async revokeIfAbsent(jti: string, ttlSeconds: number): Promise<boolean> {
    const safeTtl = this.normalizeTtl(ttlSeconds);
    await this.ensureConnected();
    const result = await this.redis.set(`${this.keyPrefix}${jti}`, "1", "EX", safeTtl, "NX");
    return result === "OK";
  }

  async isRevoked(jti: string): Promise<boolean> {
    await this.ensureConnected();
    const exists = await this.redis.exists(`${this.keyPrefix}${jti}`);
    return exists === 1;
  }

  private normalizeTtl(ttlSeconds: number): number {
    return Math.max(1, Math.ceil(ttlSeconds));
  }

  private async ensureConnected(): Promise<void> {
    if (this.redis.status === "wait") {
      await this.redis.connect();
    }
  }
}
