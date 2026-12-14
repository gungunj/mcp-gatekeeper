import type { JobRepository } from "../jobs/repository.js";

export interface ApprovalExpirySweeperOptions {
  repository: Pick<JobRepository, "expirePendingApprovals">;
  scanIntervalMs?: number;
  batchSize?: number;
  onError?: (err: unknown) => void;
}

/**
 * Periodically scans for expired PENDING approvals, transitioning them to EXPIRED
 * and cancelling their frozen PENDING_APPROVAL jobs atomically.
 */
export class ApprovalExpirySweeper {
  private readonly repository: Pick<JobRepository, "expirePendingApprovals">;
  private readonly scanIntervalMs: number;
  private readonly batchSize: number;
  private readonly onError?: (err: unknown) => void;

  private running = false;
  private loopPromise: Promise<void> | null = null;
  private sleepAbort: (() => void) | null = null;

  constructor(options: ApprovalExpirySweeperOptions) {
    this.repository = options.repository;
    this.scanIntervalMs = Math.max(50, options.scanIntervalMs ?? 10_000);
    this.batchSize = Math.max(1, options.batchSize ?? 20);
    this.onError = options.onError;
  }

  async sweepOnce(): Promise<number> {
    return this.repository.expirePendingApprovals(this.batchSize);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loopPromise = this.runLoop();
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.sleepAbort?.();
    if (this.loopPromise) {
      await this.loopPromise;
      this.loopPromise = null;
    }
  }

  private async runLoop(): Promise<void> {
    while (this.running) {
      try {
        const expired = await this.sweepOnce();
        if (expired >= this.batchSize) {
          continue;
        }
      } catch (err) {
        this.onError?.(err);
      }

      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.sleepAbort = null;
          resolve();
        }, this.scanIntervalMs);
        this.sleepAbort = () => {
          clearTimeout(timer);
          this.sleepAbort = null;
          resolve();
        };
      });
    }
  }
}
