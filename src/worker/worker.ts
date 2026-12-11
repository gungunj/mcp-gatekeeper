import { randomUUID } from "node:crypto";
import type { JobRecord, JobRepository } from "../jobs/repository.js";
import type { JobWakeupSubscriber, JobWakeupSubscription } from "./wakeup.js";

export interface JobExecutionResult {
  resultJson: string;
  artifactUri?: string | null;
}

export type JobHandler = (
  job: JobRecord,
  context: { signal: AbortSignal },
) => Promise<JobExecutionResult>;

export interface JobWorkerOptions {
  workerId?: string;
  repository: JobRepository;
  handler: JobHandler;
  wakeupSubscriber?: JobWakeupSubscriber;
  leaseMs?: number;
  heartbeatIntervalMs?: number;
  pollIntervalMs?: number;
  retryDelayMs?: number;
  tenantId?: string;
  onError?: (err: unknown) => void;
}

export class JobWorker {
  readonly workerId: string;
  private readonly repository: JobRepository;
  private readonly handler: JobHandler;
  private readonly wakeupSubscriber?: JobWakeupSubscriber;
  private readonly leaseMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly pollIntervalMs: number;
  private readonly retryDelayMs: number;
  private readonly tenantId?: string;
  private readonly onError?: (err: unknown) => void;

  private running = false;
  private loopPromise: Promise<void> | null = null;
  private wakeupSub: JobWakeupSubscription | null = null;
  private wakeResolver: (() => void) | null = null;
  private pendingWake = false;

  constructor(options: JobWorkerOptions) {
    this.workerId = options.workerId ?? `worker-${randomUUID().slice(0, 8)}`;
    this.repository = options.repository;
    this.handler = options.handler;
    this.wakeupSubscriber = options.wakeupSubscriber;
    this.leaseMs = options.leaseMs ?? 30_000;
    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? Math.max(50, Math.floor(this.leaseMs / 3));
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    this.retryDelayMs = options.retryDelayMs ?? 1_000;
    this.tenantId = options.tenantId;
    this.onError = options.onError;
  }

  /**
   * Claim and process at most one job. Returns true if a job was claimed.
   */
  async runOnce(): Promise<boolean> {
    const job = await this.repository.claimNextJob({
      workerId: this.workerId,
      leaseMs: this.leaseMs,
      tenantId: this.tenantId,
    });
    if (!job) return false;

    await this.executeJob(job);
    return true;
  }

  /**
   * Start the worker loop with optional Redis Pub/Sub wakeups and polling fallback.
   */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    if (this.wakeupSubscriber) {
      this.wakeupSub = await this.wakeupSubscriber.subscribe(() => {
        this.triggerWake();
      });
    }

    this.loopPromise = this.runLoop();
  }

  /**
   * Stop claiming new jobs, wait for any in-flight job to settle, and close subscriptions.
   */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.triggerWake();

    if (this.wakeupSub) {
      await this.wakeupSub.close();
      this.wakeupSub = null;
    }

    if (this.loopPromise) {
      await this.loopPromise;
      this.loopPromise = null;
    }
  }

  private triggerWake(): void {
    if (this.wakeResolver) {
      const resolve = this.wakeResolver;
      this.wakeResolver = null;
      resolve();
    } else {
      this.pendingWake = true;
    }
  }

  private async waitForNextTick(): Promise<void> {
    if (!this.running) return;
    if (this.pendingWake) {
      this.pendingWake = false;
      return;
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.wakeResolver = null;
        resolve();
      }, this.pollIntervalMs);

      this.wakeResolver = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  private async runLoop(): Promise<void> {
    while (this.running) {
      try {
        const processed = await this.runOnce();
        if (processed) {
          // Immediately check for another ready job before sleeping.
          continue;
        }
      } catch (err) {
        this.onError?.(err);
      }

      await this.waitForNextTick();
    }
  }

  private async executeJob(job: JobRecord): Promise<void> {
    const controller = new AbortController();
    let leaseLost = false;
    let renewing = false;

    const timeoutTimer = setTimeout(() => {
      controller.abort(new Error(`Job timed out after ${job.timeoutMs}ms`));
    }, job.timeoutMs);

    const heartbeatTimer = setInterval(() => {
      if (renewing || leaseLost || controller.signal.aborted) return;
      renewing = true;
      void this.repository
        .renewLease({
          jobId: job.id,
          fenceToken: job.fenceToken,
          leaseMs: this.leaseMs,
        })
        .then((renewed) => {
          if (!renewed) {
            leaseLost = true;
            controller.abort(new Error("Job lease lost to another worker"));
          }
        })
        .catch((err) => {
          this.onError?.(err);
        })
        .finally(() => {
          renewing = false;
        });
    }, this.heartbeatIntervalMs);

    try {
      const output = await this.handler(job, { signal: controller.signal });
      if (leaseLost) return;

      await this.repository.completeJob({
        jobId: job.id,
        fenceToken: job.fenceToken,
        resultJson: output.resultJson,
        artifactUri: output.artifactUri ?? null,
      });
    } catch (err) {
      if (leaseLost) return;

      const message = err instanceof Error ? err.message : String(err);
      const retryable =
        err && typeof err === "object" && "retryable" in err && err.retryable === false
          ? false
          : true;

      await this.repository.failJob({
        jobId: job.id,
        fenceToken: job.fenceToken,
        errorMessage: message,
        retryable,
        retryDelayMs: this.retryDelayMs,
      });
    } finally {
      clearInterval(heartbeatTimer);
      clearTimeout(timeoutTimer);
    }
  }
}
