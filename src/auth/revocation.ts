import type { Redis } from "ioredis";

export interface TokenRevocationStore {
  revoke(jti: string, ttlSeconds: number): Promise<void>;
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
    const safeTtl = Math.max(1, Math.ceil(ttlSeconds));
    if (this.redis.status === "wait") {
      await this.redis.connect();
    }
    await this.redis.set(`${this.keyPrefix}${jti}`, "1", "EX", safeTtl);
  }

  async isRevoked(jti: string): Promise<boolean> {
    if (this.redis.status === "wait") {
      await this.redis.connect();
    }
    const exists = await this.redis.exists(`${this.keyPrefix}${jti}`);
    return exists === 1;
  }
}
