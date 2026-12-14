import { createHmac } from "node:crypto";
import type mysql from "mysql2/promise";
import { formatWebhookPayload, type WebhookFormat } from "./webhook-formatters.js";

export type OutboxStatus = "PENDING" | "DELIVERED" | "FAILED";

export interface OutboxEventRecord {
  id: string;
  tenantId: string;
  eventType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  status: OutboxStatus;
  attemptCount: number;
  maxAttempts: number;
  lastError: string | null;
}

interface OutboxRow extends mysql.RowDataPacket {
  id: string;
  tenant_id: string;
  event_type: string;
  aggregate_id: string;
  payload_json: unknown;
  status: OutboxStatus;
  attempt_count: number;
  max_attempts: number;
  last_error: string | null;
}

export type OutboxDeliverFn = (
  event: OutboxEventRecord,
  headers: Record<string, string>,
  rawBody: string,
) => Promise<void>;

export interface OutboxDispatcherOptions {
  pool: mysql.Pool;
  webhookUrl?: string | null;
  webhookFormat?: WebhookFormat;
  signingSecret?: string | null;
  timeoutMs?: number;
  pollIntervalMs?: number;
  baseRetryDelayMs?: number;
  tenantId?: string;
  deliver?: OutboxDeliverFn;
  onError?: (err: unknown) => void;
}

function parsePayload(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") return JSON.parse(raw) as Record<string, unknown>;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function mapOutboxRow(row: OutboxRow): OutboxEventRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    eventType: row.event_type,
    aggregateId: row.aggregate_id,
    payload: parsePayload(row.payload_json),
    status: row.status,
    attemptCount: Number(row.attempt_count),
    maxAttempts: Number(row.max_attempts),
    lastError: row.last_error,
  };
}

export function computeWebhookSignature(secret: string, rawBody: string): string {
  const digest = createHmac("sha256", secret).update(rawBody).digest("hex");
  return `sha256=${digest}`;
}

/**
 * Polls `outbox_events` with SKIP LOCKED and delivers Webhook notifications reliably
 * with HMAC signatures and exponential backoff retries.
 */
export class OutboxWebhookDispatcher {
  private readonly pool: mysql.Pool;
  private readonly webhookUrl: string | null;
  private readonly webhookFormat: WebhookFormat;
  private readonly signingSecret: string | null;
  private readonly timeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly baseRetryDelayMs: number;
  private readonly tenantId?: string;
  private readonly deliverFn?: OutboxDeliverFn;
  private readonly onError?: (err: unknown) => void;

  private running = false;
  private loopPromise: Promise<void> | null = null;
  private sleepAbort: (() => void) | null = null;

  constructor(options: OutboxDispatcherOptions) {
    this.pool = options.pool;
    this.webhookUrl = options.webhookUrl ?? null;
    this.webhookFormat = options.webhookFormat ?? "generic";
    this.signingSecret = options.signingSecret ?? null;
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? 1_000;
    this.tenantId = options.tenantId;
    this.deliverFn = options.deliver;
    this.onError = options.onError;
  }

  /**
   * Claim and attempt delivery of at most one pending outbox event.
   */
  async processOnce(): Promise<boolean> {
    if (!this.deliverFn && !this.webhookUrl) {
      return false;
    }

    const event = await this.claimNextEvent();
    if (!event) return false;

    const formattedPayload = formatWebhookPayload(this.webhookFormat, event);
    const rawBody = JSON.stringify(formattedPayload);
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-gatekeeper-event": event.eventType,
      "x-gatekeeper-delivery": event.id,
      "x-gatekeeper-tenant": event.tenantId,
    };
    if (typeof event.payload.traceId === "string" && event.payload.traceId.trim().length > 0) {
      headers["x-trace-id"] = event.payload.traceId.trim();
    }
    if (this.signingSecret) {
      headers["x-gatekeeper-signature"] = computeWebhookSignature(this.signingSecret, rawBody);
    }

    try {
      if (this.deliverFn) {
        await this.deliverFn(event, headers, rawBody);
      } else {
        const response = await fetch(this.webhookUrl!, {
          method: "POST",
          headers,
          body: rawBody,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!response.ok) {
          throw new Error(`Webhook HTTP ${response.status} ${response.statusText}`);
        }
      }

      await this.pool.execute(
        `UPDATE outbox_events
         SET status = 'DELIVERED', delivered_at = NOW(3), last_error = NULL
         WHERE id = ?`,
        [event.id],
      );
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      if (event.attemptCount < event.maxAttempts) {
        const delayMs = this.baseRetryDelayMs * Math.pow(2, Math.max(0, event.attemptCount - 1));
        await this.pool.execute(
          `UPDATE outbox_events
           SET status = 'PENDING',
               next_attempt_at = DATE_ADD(NOW(3), INTERVAL ? MICROSECOND),
               last_error = ?
           WHERE id = ?`,
          [Math.round(delayMs) * 1000, errorMessage, event.id],
        );
      } else {
        await this.pool.execute(
          `UPDATE outbox_events
           SET status = 'FAILED', last_error = ?
           WHERE id = ?`,
          [errorMessage, event.id],
        );
      }
    }

    return true;
  }

  start(): void {
    if (this.running) return;
    if (!this.deliverFn && !this.webhookUrl) return;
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
        const processed = await this.processOnce();
        if (processed) continue;
      } catch (err) {
        this.onError?.(err);
      }

      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.sleepAbort = null;
          resolve();
        }, this.pollIntervalMs);
        this.sleepAbort = () => {
          clearTimeout(timer);
          this.sleepAbort = null;
          resolve();
        };
      });
    }
  }

  private async claimNextEvent(): Promise<OutboxEventRecord | null> {
    const claimLeaseMicros = (this.timeoutMs + 5_000) * 1000;
    const conn = await this.pool.getConnection();

    try {
      await conn.beginTransaction();

      const tenantClause = this.tenantId ? "AND tenant_id = ?" : "";
      const params = this.tenantId ? [this.tenantId] : [];

      const [rows] = await conn.query<OutboxRow[]>(
        `SELECT * FROM outbox_events
         WHERE status = 'PENDING' AND next_attempt_at <= NOW(3) ${tenantClause}
         ORDER BY next_attempt_at ASC, id ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        params,
      );
      const row = rows[0];
      if (!row) {
        await conn.commit();
        return null;
      }

      await conn.execute(
        `UPDATE outbox_events
         SET attempt_count = attempt_count + 1,
             next_attempt_at = DATE_ADD(NOW(3), INTERVAL ? MICROSECOND)
         WHERE id = ?`,
        [claimLeaseMicros, row.id],
      );

      const [updated] = await conn.query<OutboxRow[]>(
        `SELECT * FROM outbox_events WHERE id = ? LIMIT 1`,
        [row.id],
      );
      await conn.commit();

      return updated[0] ? mapOutboxRow(updated[0]) : null;
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  }
}
