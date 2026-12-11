import type { FastifyReply, FastifyRequest } from "fastify";
import type { Redis } from "ioredis";

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterMs: number;
}

export interface RateLimiter {
  consume(key: string, cost?: number): Promise<RateLimitDecision>;
}

export interface RedisTokenBucketOptions {
  redis: Redis;
  capacity: number;
  refillPerSec: number;
  keyPrefix?: string;
  failOpen?: boolean;
}

const TOKEN_BUCKET_LUA = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill_per_sec = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])

local time_parts = redis.call("TIME")
local now_ms = (tonumber(time_parts[1]) * 1000) + math.floor(tonumber(time_parts[2]) / 1000)

local data = redis.call("HMGET", key, "tokens", "last_refill_ms")
local tokens = tonumber(data[1])
local last_refill_ms = tonumber(data[2])

if tokens == nil or last_refill_ms == nil then
  tokens = capacity
  last_refill_ms = now_ms
else
  local elapsed_ms = math.max(0, now_ms - last_refill_ms)
  local refilled = (elapsed_ms / 1000.0) * refill_per_sec
  tokens = math.min(capacity, tokens + refilled)
  last_refill_ms = now_ms
end

local allowed = 0
local retry_after_ms = 0

if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retry_after_ms = math.ceil(((cost - tokens) / refill_per_sec) * 1000)
end

local ttl_ms = math.max(1000, math.ceil((capacity / refill_per_sec) * 2000))
redis.call("HSET", key, "tokens", tostring(tokens), "last_refill_ms", tostring(last_refill_ms))
redis.call("PEXPIRE", key, ttl_ms)

return { allowed, math.floor(tokens), retry_after_ms }
`;

/**
 * Atomic per-key token bucket rate limiter backed by Redis + Lua.
 * Uses Redis server TIME so multiple gateway instances share one clock.
 */
export class RedisTokenBucketLimiter implements RateLimiter {
  private readonly redis: Redis;
  private readonly capacity: number;
  private readonly refillPerSec: number;
  private readonly keyPrefix: string;
  private readonly failOpen: boolean;

  constructor(options: RedisTokenBucketOptions) {
    this.redis = options.redis;
    this.capacity = options.capacity;
    this.refillPerSec = options.refillPerSec;
    this.keyPrefix = options.keyPrefix ?? "mcp_gatekeeper:rl:";
    this.failOpen = options.failOpen ?? true;
  }

  async consume(key: string, cost = 1): Promise<RateLimitDecision> {
    try {
      if (this.redis.status === "wait") {
        await this.redis.connect();
      }
      const result = (await this.redis.eval(
        TOKEN_BUCKET_LUA,
        1,
        `${this.keyPrefix}${key}`,
        this.capacity,
        this.refillPerSec,
        cost,
      )) as [number, number, number];

      return {
        allowed: Number(result[0]) === 1,
        limit: this.capacity,
        remaining: Math.max(0, Number(result[1])),
        retryAfterMs: Math.max(0, Number(result[2])),
      };
    } catch (err) {
      if (this.failOpen) {
        return {
          allowed: true,
          limit: this.capacity,
          remaining: this.capacity,
          retryAfterMs: 0,
        };
      }
      throw err;
    }
  }
}

/**
 * Fastify preHandler enforcing per-tenant token bucket limits after JWT authentication.
 */
export function createTenantRateLimitPreHandler(rateLimiter: RateLimiter) {
  return async function enforceTenantRateLimit(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const tenantId = request.auth?.tenantId;
    if (!tenantId) return;

    const decision = await rateLimiter.consume(tenantId, 1);
    reply.header("x-ratelimit-limit", String(decision.limit));
    reply.header("x-ratelimit-remaining", String(decision.remaining));

    if (!decision.allowed) {
      const retryAfterSec = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
      reply.header("retry-after", String(retryAfterSec));
      return reply.code(429).send({
        error: "RATE_LIMITED",
        message: "Tenant rate limit exceeded",
        retryAfterMs: decision.retryAfterMs,
      });
    }
  };
}
