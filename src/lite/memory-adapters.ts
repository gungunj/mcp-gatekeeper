import { EventEmitter } from "node:events";
import type { TokenRevocationStore } from "../auth/revocation.js";
import type { RateLimitDecision, RateLimiter } from "../ratelimit/token-bucket.js";
import type {
  JobWakeupNotifier,
  JobWakeupSubscriber,
  JobWakeupSubscription,
} from "../worker/wakeup.js";

/**
 * In-memory JTI blacklist with automatic expiry for zero-dependency single-node mode.
 */
export class InMemoryTokenRevocationStore implements TokenRevocationStore {
  private readonly revokedUntil = new Map<string, number>();

  async revoke(jti: string, ttlSeconds: number): Promise<void> {
    const expiresAt = Date.now() + Math.max(1, Math.ceil(ttlSeconds)) * 1000;
    this.revokedUntil.set(jti, expiresAt);
  }

  async revokeIfAbsent(jti: string, ttlSeconds: number): Promise<boolean> {
    if (await this.isRevoked(jti)) {
      return false;
    }
    await this.revoke(jti, ttlSeconds);
    return true;
  }

  async isRevoked(jti: string): Promise<boolean> {
    const expiresAt = this.revokedUntil.get(jti);
    if (expiresAt === undefined) return false;
    if (Date.now() >= expiresAt) {
      this.revokedUntil.delete(jti);
      return false;
    }
    return true;
  }
}

/**
 * In-process EventEmitter wakeup bus replacing Redis Pub/Sub in single-node lite mode.
 */
export class InMemoryJobWakeupBus implements JobWakeupNotifier, JobWakeupSubscriber {
  private readonly emitter = new EventEmitter();

  async notify(jobId: string): Promise<void> {
    this.emitter.emit("wakeup", jobId);
  }

  async subscribe(onWakeup: () => void): Promise<JobWakeupSubscription> {
    const listener = () => onWakeup();
    this.emitter.on("wakeup", listener);
    return {
      close: async () => {
        this.emitter.off("wakeup", listener);
      },
    };
  }
}

interface BucketState {
  tokens: number;
  lastRefillMs: number;
}

/**
 * In-memory per-tenant token bucket limiter for zero-dependency single-node mode.
 */
export class InMemoryTokenBucketLimiter implements RateLimiter {
  private readonly buckets = new Map<string, BucketState>();

  constructor(
    private readonly capacity: number,
    private readonly refillPerSec: number,
  ) {}

  async consume(key: string, cost = 1): Promise<RateLimitDecision> {
    const nowMs = Date.now();
    const existing = this.buckets.get(key);

    let tokens = this.capacity;
    if (existing) {
      const elapsedSec = Math.max(0, nowMs - existing.lastRefillMs) / 1000;
      tokens = Math.min(this.capacity, existing.tokens + elapsedSec * this.refillPerSec);
    }

    let allowed = false;
    let retryAfterMs = 0;
    if (tokens >= cost) {
      tokens -= cost;
      allowed = true;
    } else {
      retryAfterMs = Math.ceil(((cost - tokens) / this.refillPerSec) * 1000);
    }

    this.buckets.set(key, { tokens, lastRefillMs: nowMs });

    return {
      allowed,
      limit: this.capacity,
      remaining: Math.max(0, Math.floor(tokens)),
      retryAfterMs,
    };
  }
}
