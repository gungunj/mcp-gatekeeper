import { Redis } from "ioredis";
import type { DependencyCheckResult } from "./mysql.js";

/**
 * Create an ioredis client configured for non-blocking health probes and wakeups.
 */
export function createRedisClient(redisUrl: string): Redis {
  return new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    enableReadyCheck: true,
  });
}

/**
 * Probe Redis connectivity via PING.
 */
export async function pingRedis(redis: Redis): Promise<DependencyCheckResult> {
  const startedAt = performance.now();
  try {
    if (redis.status === "wait") {
      await redis.connect();
    }
    const reply = await redis.ping();
    return {
      ok: reply === "PONG",
      latencyMs: Math.round(performance.now() - startedAt),
      ...(reply === "PONG" ? {} : { error: `Unexpected PING reply: ${reply}` }),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - startedAt),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
