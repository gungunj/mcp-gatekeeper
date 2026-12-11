import { Redis } from "ioredis";

export const JOB_WAKEUP_CHANNEL = "mcp_gatekeeper:jobs:wakeup";

export interface JobWakeupNotifier {
  notify(jobId: string): Promise<void>;
}

export interface JobWakeupSubscription {
  close(): Promise<void>;
}

export interface JobWakeupSubscriber {
  subscribe(onWakeup: () => void): Promise<JobWakeupSubscription>;
}

/**
 * Best-effort Redis Pub/Sub publisher. Failures never block job submission because
 * MySQL is the source of truth and workers always fall back to polling.
 */
export class RedisJobWakeupNotifier implements JobWakeupNotifier {
  constructor(
    private readonly redis: Redis,
    private readonly channel = JOB_WAKEUP_CHANNEL,
  ) {}

  async notify(jobId: string): Promise<void> {
    try {
      if (this.redis.status === "wait") {
        await this.redis.connect();
      }
      await this.redis.publish(this.channel, jobId);
    } catch {
      // Intentionally ignored: worker polling guarantees eventual pickup.
    }
  }
}

/**
 * Dedicated Redis Pub/Sub subscriber for waking idle workers immediately on new jobs.
 */
export class RedisJobWakeupSubscriber implements JobWakeupSubscriber {
  constructor(
    private readonly redisUrl: string,
    private readonly channel = JOB_WAKEUP_CHANNEL,
  ) {}

  async subscribe(onWakeup: () => void): Promise<JobWakeupSubscription> {
    const sub = new Redis(this.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: null,
      connectTimeout: 3000,
    });

    sub.on("message", (receivedChannel) => {
      if (receivedChannel === this.channel) {
        onWakeup();
      }
    });

    await sub.connect();
    await sub.subscribe(this.channel);

    return {
      close: async () => {
        try {
          if (sub.status !== "end") {
            await sub.unsubscribe(this.channel).catch(() => {});
            await sub.quit().catch(() => {
              sub.disconnect();
            });
          }
        } catch {
          sub.disconnect();
        }
      },
    };
  }
}
