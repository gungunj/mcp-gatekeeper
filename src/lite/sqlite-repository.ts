import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DependencyCheckResult } from "../db/mysql.js";
import { computeJobRequestHash } from "../jobs/hash.js";
import type {
  OutboxEventRecord,
  OutboxStatus,
  OutboxStore,
} from "../outbox/dispatcher.js";
import {
  ApprovalAlreadyDecidedError,
  ApprovalNotFoundError,
  IdempotencyConflictError,
  type ApprovalRecord,
  type ApprovalStatus,
  type AuditLogRecord,
  type AuditOutcome,
  type ClaimJobParams,
  type CompleteJobParams,
  type CreateAuditLogInput,
  type CreateJobInput,
  type CreateJobResult,
  type DecideApprovalParams,
  type DecideApprovalResult,
  type FailJobOutcome,
  type FailJobParams,
  type JobRecord,
  type JobRepository,
  type JobStatus,
  type JobWithApproval,
  type RenewLeaseParams,
  type TenantMetricsSummary,
  type UpsertPolicyRuleInput,
} from "../jobs/repository.js";
import type { PolicyAction, StoredPolicyRule } from "../policy/tool-policy.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_APPROVAL_TTL_MS = 1_800_000;

interface SqliteJobRow {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  request_hash: string;
  server_name: string;
  tool_name: string;
  arguments_json: string;
  trace_id: string | null;
  status: JobStatus;
  timeout_ms: number;
  queued_at: string | null;
  available_at: string;
  lease_owner: string | null;
  lease_expires_at: string | null;
  fence_token: number;
  attempt_count: number;
  max_attempts: number;
  result_json: string | null;
  artifact_uri: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

interface SqliteApprovalRow {
  id: string;
  job_id: string;
  tenant_id: string;
  policy_rule: string;
  status: ApprovalStatus;
  decided_by: string | null;
  decision_reason: string | null;
  decided_at: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

function nowIso(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

function mapJobRow(row: SqliteJobRow): JobRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    serverName: row.server_name,
    toolName: row.tool_name,
    arguments: JSON.parse(row.arguments_json) as Record<string, unknown>,
    traceId: row.trace_id,
    status: row.status,
    timeoutMs: Number(row.timeout_ms),
    queuedAt: row.queued_at,
    availableAt: row.available_at,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at,
    fenceToken: Number(row.fence_token),
    attemptCount: Number(row.attempt_count),
    maxAttempts: Number(row.max_attempts),
    resultJson: row.result_json,
    artifactUri: row.artifact_uri,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapApprovalRow(row: SqliteApprovalRow): ApprovalRecord {
  return {
    id: row.id,
    jobId: row.job_id,
    tenantId: row.tenant_id,
    policyRule: row.policy_rule,
    status: row.status,
    decidedBy: row.decided_by,
    decisionReason: row.decision_reason,
    decidedAt: row.decided_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const msg = "message" in err && typeof err.message === "string" ? err.message : "";
  return msg.includes("UNIQUE constraint failed");
}

/**
 * Zero-dependency SQLite JobRepository backed by Node's built-in `node:sqlite`.
 * Auto-initializes schema on startup so users can run MCP-Gatekeeper without Docker/MySQL.
 */
export class SqliteJobRepository implements JobRepository {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mcp_jobs (
        id TEXT NOT NULL PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        server_name TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        arguments_json TEXT NOT NULL,
        trace_id TEXT NULL,
        status TEXT NOT NULL,
        timeout_ms INTEGER NOT NULL DEFAULT 30000,
        queued_at TEXT NULL,
        available_at TEXT NOT NULL,
        lease_owner TEXT NULL,
        lease_expires_at TEXT NULL,
        fence_token INTEGER NOT NULL DEFAULT 0,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        result_json TEXT NULL,
        artifact_uri TEXT NULL,
        error_message TEXT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS idx_sqlite_claim_queued ON mcp_jobs (status, available_at, id);
      CREATE INDEX IF NOT EXISTS idx_sqlite_claim_expired ON mcp_jobs (status, lease_expires_at, id);

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT NOT NULL PRIMARY KEY,
        job_id TEXT NOT NULL UNIQUE,
        tenant_id TEXT NOT NULL,
        policy_rule TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        decided_by TEXT NULL,
        decision_reason TEXT NULL,
        decided_at TEXT NULL,
        expires_at TEXT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sqlite_approvals_tenant ON approvals (tenant_id, status, created_at);

      CREATE TABLE IF NOT EXISTS outbox_events (
        id TEXT NOT NULL PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        aggregate_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        attempt_count INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        next_attempt_at TEXT NOT NULL,
        last_error TEXT NULL,
        delivered_at TEXT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS policy_rules (
        id TEXT NOT NULL PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        server_name TEXT NOT NULL,
        tool_pattern TEXT NOT NULL,
        action TEXT NOT NULL DEFAULT 'REQUIRE_APPROVAL',
        policy_rule TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, server_name, tool_pattern)
      );
      CREATE INDEX IF NOT EXISTS idx_sqlite_policy_tenant ON policy_rules (tenant_id, created_at);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT NOT NULL PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        actor TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        action TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        outcome TEXT NOT NULL,
        trace_id TEXT NULL,
        details_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sqlite_audit_tenant ON audit_logs (tenant_id, created_at);
    `);
  }

  async ping(): Promise<DependencyCheckResult> {
    const startedAt = performance.now();
    try {
      this.db.prepare("SELECT 1").get();
      return { ok: true, latencyMs: Math.round(performance.now() - startedAt) };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - startedAt),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  close(): void {
    this.db.close();
  }

  async createIdempotent(input: CreateJobInput): Promise<CreateJobResult> {
    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const requireApproval = input.requireApproval ?? false;
    const policyRule = requireApproval ? input.policyRule?.trim() || "manual_approval" : null;
    const traceId = input.traceId?.trim() || null;

    const requestHash = computeJobRequestHash({
      serverName: input.serverName,
      toolName: input.toolName,
      arguments: input.arguments,
      timeoutMs,
      maxAttempts,
      requireApproval,
      policyRule,
    });

    const jobId = randomUUID();
    const initialStatus: JobStatus = requireApproval ? "PENDING_APPROVAL" : "QUEUED";
    const ts = nowIso();

    let duplicateHit = false;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `INSERT INTO mcp_jobs (
             id, tenant_id, idempotency_key, request_hash,
             server_name, tool_name, arguments_json, trace_id,
             status, timeout_ms, queued_at, available_at, max_attempts,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          jobId,
          input.tenantId,
          input.idempotencyKey,
          requestHash,
          input.serverName,
          input.toolName,
          JSON.stringify(input.arguments),
          traceId,
          initialStatus,
          timeoutMs,
          initialStatus === "QUEUED" ? ts : null,
          ts,
          maxAttempts,
          ts,
          ts,
        );

      if (requireApproval) {
        const approvalId = randomUUID();
        const expiresAt = nowIso(Math.max(1, Math.round(input.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS)));
        this.db
          .prepare(
            `INSERT INTO approvals (id, job_id, tenant_id, policy_rule, status, expires_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
          )
          .run(approvalId, jobId, input.tenantId, policyRule!, expiresAt, ts, ts);

        this.db
          .prepare(
            `INSERT INTO outbox_events (
               id, tenant_id, event_type, aggregate_id, payload_json,
               status, next_attempt_at, created_at, updated_at
             ) VALUES (?, ?, 'approval.requested', ?, ?, 'PENDING', ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            input.tenantId,
            approvalId,
            JSON.stringify({
              event: "approval.requested",
              approvalId,
              jobId,
              tenantId: input.tenantId,
              serverName: input.serverName,
              toolName: input.toolName,
              arguments: input.arguments,
              policyRule,
              traceId,
            }),
            ts,
            ts,
            ts,
          );
      }

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      if (isUniqueConstraintError(err)) {
        duplicateHit = true;
      } else {
        throw err;
      }
    }

    if (!duplicateHit) {
      const createdRecord = await this.getById(input.tenantId, jobId);
      if (!createdRecord) throw new Error(`Inserted job ${jobId} could not be read back`);
      return { created: true, ...createdRecord };
    }

    const existing = this.getByIdempotencyKeySync(input.tenantId, input.idempotencyKey);
    if (!existing) {
      throw new Error(`Duplicate idempotency key "${input.idempotencyKey}" not found on re-read`);
    }
    if (existing.job.requestHash !== requestHash) {
      throw new IdempotencyConflictError({
        existingJobId: existing.job.id,
        tenantId: input.tenantId,
        idempotencyKey: input.idempotencyKey,
      });
    }
    return { created: false, ...existing };
  }

  async getById(tenantId: string, jobId: string): Promise<JobWithApproval | null> {
    const jobRow = this.db
      .prepare(`SELECT * FROM mcp_jobs WHERE id = ? AND tenant_id = ? LIMIT 1`)
      .get(jobId, tenantId) as SqliteJobRow | undefined;
    if (!jobRow) return null;

    const approvalRow = this.db
      .prepare(`SELECT * FROM approvals WHERE job_id = ? AND tenant_id = ? LIMIT 1`)
      .get(jobRow.id, tenantId) as SqliteApprovalRow | undefined;

    return {
      job: mapJobRow(jobRow),
      approval: approvalRow ? mapApprovalRow(approvalRow) : null,
    };
  }

  async claimNextJob(params: ClaimJobParams): Promise<JobRecord | null> {
    const now = nowIso();
    const leaseExpiresAt = nowIso(Math.max(1, Math.round(params.leaseMs)));

    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (let i = 0; i < 20; i++) {
        const candidate = this.selectClaimableRowSync(now, params.tenantId);
        if (!candidate) {
          this.db.exec("COMMIT");
          return null;
        }

        if (candidate.status === "RUNNING" && candidate.attempt_count >= candidate.max_attempts) {
          this.db
            .prepare(
              `UPDATE mcp_jobs
               SET status = 'FAILED', lease_owner = NULL, lease_expires_at = NULL,
                   fence_token = fence_token + 1,
                   error_message = 'Job lease expired after reaching max_attempts',
                   updated_at = ?
               WHERE id = ? AND status = 'RUNNING' AND fence_token = ?`,
            )
            .run(now, candidate.id, candidate.fence_token);
          continue;
        }

        this.db
          .prepare(
            `UPDATE mcp_jobs
             SET status = 'RUNNING',
                 lease_owner = ?,
                 lease_expires_at = ?,
                 fence_token = fence_token + 1,
                 attempt_count = attempt_count + 1,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(params.workerId, leaseExpiresAt, now, candidate.id);

        const updated = this.db
          .prepare(`SELECT * FROM mcp_jobs WHERE id = ? LIMIT 1`)
          .get(candidate.id) as SqliteJobRow | undefined;
        this.db.exec("COMMIT");
        return updated ? mapJobRow(updated) : null;
      }

      this.db.exec("COMMIT");
      return null;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  async renewLease(params: RenewLeaseParams): Promise<boolean> {
    const now = nowIso();
    const leaseExpiresAt = nowIso(Math.max(1, Math.round(params.leaseMs)));
    const info = this.db
      .prepare(
        `UPDATE mcp_jobs
         SET lease_expires_at = ?, updated_at = ?
         WHERE id = ? AND status = 'RUNNING' AND fence_token = ?`,
      )
      .run(leaseExpiresAt, now, params.jobId, params.fenceToken);
    return Number(info.changes) === 1;
  }

  async completeJob(params: CompleteJobParams): Promise<boolean> {
    const info = this.db
      .prepare(
        `UPDATE mcp_jobs
         SET status = 'SUCCEEDED', result_json = ?, artifact_uri = ?,
             error_message = NULL, lease_owner = NULL, lease_expires_at = NULL,
             updated_at = ?
         WHERE id = ? AND status = 'RUNNING' AND fence_token = ?`,
      )
      .run(
        params.resultJson,
        params.artifactUri ?? null,
        nowIso(),
        params.jobId,
        params.fenceToken,
      );
    return Number(info.changes) === 1;
  }

  async failJob(params: FailJobParams): Promise<FailJobOutcome> {
    const retryable = params.retryable ?? true;
    const retryDelayMs = Math.max(0, Math.round(params.retryDelayMs ?? 1000));
    const now = nowIso();

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(
          `SELECT attempt_count, max_attempts FROM mcp_jobs
           WHERE id = ? AND status = 'RUNNING' AND fence_token = ? LIMIT 1`,
        )
        .get(params.jobId, params.fenceToken) as
        | { attempt_count: number; max_attempts: number }
        | undefined;

      if (!row) {
        this.db.exec("COMMIT");
        return "STALE";
      }

      const shouldRequeue = retryable && row.attempt_count < row.max_attempts;
      if (shouldRequeue) {
        this.db
          .prepare(
            `UPDATE mcp_jobs
             SET status = 'QUEUED', available_at = ?, error_message = ?,
                 lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
             WHERE id = ? AND status = 'RUNNING' AND fence_token = ?`,
          )
          .run(nowIso(retryDelayMs), params.errorMessage, now, params.jobId, params.fenceToken);
      } else {
        this.db
          .prepare(
            `UPDATE mcp_jobs
             SET status = 'FAILED', error_message = ?,
                 lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
             WHERE id = ? AND status = 'RUNNING' AND fence_token = ?`,
          )
          .run(params.errorMessage, now, params.jobId, params.fenceToken);
      }

      this.db.exec("COMMIT");
      return shouldRequeue ? "REQUEUED" : "FAILED";
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  async listApprovals(tenantId: string, status?: ApprovalStatus): Promise<ApprovalRecord[]> {
    const rows = (
      status
        ? this.db
            .prepare(
              `SELECT * FROM approvals WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC LIMIT 100`,
            )
            .all(tenantId, status)
        : this.db
            .prepare(`SELECT * FROM approvals WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`)
            .all(tenantId)
    ) as unknown as SqliteApprovalRow[];
    return rows.map(mapApprovalRow);
  }

  async getApprovalById(tenantId: string, approvalId: string): Promise<ApprovalRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM approvals WHERE id = ? AND tenant_id = ? LIMIT 1`)
      .get(approvalId, tenantId) as SqliteApprovalRow | undefined;
    return row ? mapApprovalRow(row) : null;
  }

  async decideApproval(params: DecideApprovalParams): Promise<DecideApprovalResult> {
    const reason = params.reason?.trim() || null;
    const ts = nowIso();

    this.db.exec("BEGIN IMMEDIATE");
    let txActive = true;
    try {
      const approvalRow = this.db
        .prepare(`SELECT * FROM approvals WHERE id = ? AND tenant_id = ? LIMIT 1`)
        .get(params.approvalId, params.tenantId) as SqliteApprovalRow | undefined;

      if (!approvalRow) {
        throw new ApprovalNotFoundError(params.approvalId);
      }
      if (approvalRow.status !== "PENDING") {
        throw new ApprovalAlreadyDecidedError(params.approvalId, approvalRow.status);
      }
      if (approvalRow.expires_at !== null && approvalRow.expires_at <= ts) {
        this.markApprovalExpiredSync(approvalRow, ts);
        this.db.exec("COMMIT");
        txActive = false;
        throw new ApprovalAlreadyDecidedError(params.approvalId, "EXPIRED");
      }

      const updateInfo = this.db
        .prepare(
          `UPDATE approvals
           SET status = ?, decided_by = ?, decision_reason = ?, decided_at = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ? AND status = 'PENDING'`,
        )
        .run(
          params.decision,
          params.decidedBy,
          reason,
          ts,
          ts,
          params.approvalId,
          params.tenantId,
        );

      if (Number(updateInfo.changes) !== 1) {
        throw new ApprovalAlreadyDecidedError(params.approvalId, approvalRow.status);
      }

      if (params.decision === "APPROVED") {
        this.db
          .prepare(
            `UPDATE mcp_jobs
             SET status = 'QUEUED', queued_at = ?, available_at = ?, updated_at = ?
             WHERE id = ? AND tenant_id = ? AND status = 'PENDING_APPROVAL'`,
          )
          .run(ts, ts, ts, approvalRow.job_id, params.tenantId);
      } else {
        this.db
          .prepare(
            `UPDATE mcp_jobs
             SET status = 'REJECTED', error_message = ?, updated_at = ?
             WHERE id = ? AND tenant_id = ? AND status = 'PENDING_APPROVAL'`,
          )
          .run(
            reason || `Rejected by ${params.decidedBy}`,
            ts,
            approvalRow.job_id,
            params.tenantId,
          );
      }

      this.db
        .prepare(
          `INSERT INTO outbox_events (
             id, tenant_id, event_type, aggregate_id, payload_json,
             status, next_attempt_at, created_at, updated_at
           ) VALUES (?, ?, 'approval.decided', ?, ?, 'PENDING', ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          params.tenantId,
          params.approvalId,
          JSON.stringify({
            event: "approval.decided",
            approvalId: params.approvalId,
            jobId: approvalRow.job_id,
            tenantId: params.tenantId,
            decision: params.decision,
            decidedBy: params.decidedBy,
            reason,
          }),
          ts,
          ts,
          ts,
        );

      const updatedApproval = this.db
        .prepare(`SELECT * FROM approvals WHERE id = ? LIMIT 1`)
        .get(params.approvalId) as unknown as SqliteApprovalRow;
      const updatedJob = this.db
        .prepare(`SELECT * FROM mcp_jobs WHERE id = ? LIMIT 1`)
        .get(approvalRow.job_id) as unknown as SqliteJobRow;

      this.db.exec("COMMIT");
      txActive = false;
      return {
        approval: mapApprovalRow(updatedApproval),
        job: mapJobRow(updatedJob),
      };
    } catch (err) {
      if (txActive) {
        this.db.exec("ROLLBACK");
      }
      throw err;
    }
  }

  async expirePendingApprovals(limit = 20): Promise<number> {
    const safeLimit = Math.min(100, Math.max(1, Math.round(limit)));
    const ts = nowIso();

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const expiredRows = this.db
        .prepare(
          `SELECT * FROM approvals
           WHERE status = 'PENDING' AND expires_at IS NOT NULL AND expires_at <= ?
           ORDER BY expires_at ASC, id ASC
           LIMIT ?`,
        )
        .all(ts, safeLimit) as unknown as SqliteApprovalRow[];

      for (const row of expiredRows) {
        this.markApprovalExpiredSync(row, ts);
      }

      this.db.exec("COMMIT");
      return expiredRows.length;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private markApprovalExpiredSync(approvalRow: SqliteApprovalRow, ts: string): void {
    const expiryReason = "Approval expired before decision";
    this.db
      .prepare(
        `UPDATE approvals
         SET status = 'EXPIRED', decided_by = 'system:expiry', decision_reason = ?,
             decided_at = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ? AND status = 'PENDING'`,
      )
      .run(expiryReason, ts, ts, approvalRow.id, approvalRow.tenant_id);

    this.db
      .prepare(
        `UPDATE mcp_jobs
         SET status = 'CANCELLED', error_message = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ? AND status = 'PENDING_APPROVAL'`,
      )
      .run(expiryReason, ts, approvalRow.job_id, approvalRow.tenant_id);

    this.db
      .prepare(
        `INSERT INTO outbox_events (
           id, tenant_id, event_type, aggregate_id, payload_json,
           status, next_attempt_at, created_at, updated_at
         ) VALUES (?, ?, 'approval.expired', ?, ?, 'PENDING', ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        approvalRow.tenant_id,
        approvalRow.id,
        JSON.stringify({
          event: "approval.expired",
          approvalId: approvalRow.id,
          jobId: approvalRow.job_id,
          tenantId: approvalRow.tenant_id,
          reason: expiryReason,
        }),
        ts,
        ts,
        ts,
      );
  }

  async getTenantMetrics(tenantId: string): Promise<TenantMetricsSummary> {
    const jobCounts = this.db
      .prepare(`SELECT status, COUNT(*) AS cnt FROM mcp_jobs WHERE tenant_id = ? GROUP BY status`)
      .all(tenantId) as Array<{ status: string; cnt: number }>;
    const approvalCounts = this.db
      .prepare(`SELECT status, COUNT(*) AS cnt FROM approvals WHERE tenant_id = ? GROUP BY status`)
      .all(tenantId) as Array<{ status: string; cnt: number }>;
    const outboxCounts = this.db
      .prepare(
        `SELECT status, COUNT(*) AS cnt FROM outbox_events WHERE tenant_id = ? GROUP BY status`,
      )
      .all(tenantId) as Array<{ status: string; cnt: number }>;
    const artifactRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM mcp_jobs WHERE tenant_id = ? AND artifact_uri IS NOT NULL`,
      )
      .get(tenantId) as { cnt: number } | undefined;
    const recentRows = this.db
      .prepare(
        `SELECT id, server_name, tool_name, status, attempt_count, artifact_uri, trace_id, created_at
         FROM mcp_jobs
         WHERE tenant_id = ?
         ORDER BY created_at DESC
         LIMIT 20`,
      )
      .all(tenantId) as unknown as SqliteJobRow[];

    const toMap = (rows: Array<{ status: string; cnt: number }>) => {
      const out: Record<string, number> = {};
      for (const row of rows) out[row.status] = Number(row.cnt);
      return out;
    };

    return {
      jobsByStatus: toMap(jobCounts),
      approvalsByStatus: toMap(approvalCounts),
      outboxByStatus: toMap(outboxCounts),
      artifactsOffloaded: Number(artifactRow?.cnt ?? 0),
      recentJobs: recentRows.map((row) => ({
        id: row.id,
        serverName: row.server_name,
        toolName: row.tool_name,
        status: row.status,
        attemptCount: Number(row.attempt_count),
        artifactUri: row.artifact_uri,
        traceId: row.trace_id,
        createdAt: row.created_at,
      })),
    };
  }

  async listPolicyRules(tenantId: string): Promise<StoredPolicyRule[]> {
    const rows = this.db
      .prepare(`SELECT * FROM policy_rules WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 200`)
      .all(tenantId) as Array<{
      id: string;
      tenant_id: string;
      server_name: string;
      tool_pattern: string;
      action: PolicyAction;
      policy_rule: string;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      tenantId: row.tenant_id,
      serverName: row.server_name,
      toolPattern: row.tool_pattern,
      action: row.action,
      policyRule: row.policy_rule,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  async upsertPolicyRule(input: UpsertPolicyRuleInput): Promise<StoredPolicyRule> {
    const id = randomUUID();
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO policy_rules (id, tenant_id, server_name, tool_pattern, action, policy_rule, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, server_name, tool_pattern) DO UPDATE SET
           action = excluded.action,
           policy_rule = excluded.policy_rule,
           updated_at = excluded.updated_at`,
      )
      .run(id, input.tenantId, input.serverName, input.toolPattern, input.action, input.policyRule, ts, ts);

    const row = this.db
      .prepare(
        `SELECT * FROM policy_rules WHERE tenant_id = ? AND server_name = ? AND tool_pattern = ? LIMIT 1`,
      )
      .get(input.tenantId, input.serverName, input.toolPattern) as unknown as {
      id: string;
      tenant_id: string;
      server_name: string;
      tool_pattern: string;
      action: PolicyAction;
      policy_rule: string;
      created_at: string;
      updated_at: string;
    };

    return {
      id: row.id,
      tenantId: row.tenant_id,
      serverName: row.server_name,
      toolPattern: row.tool_pattern,
      action: row.action,
      policyRule: row.policy_rule,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async deletePolicyRule(tenantId: string, ruleId: string): Promise<boolean> {
    const info = this.db
      .prepare(`DELETE FROM policy_rules WHERE id = ? AND tenant_id = ?`)
      .run(ruleId, tenantId);
    return Number(info.changes) === 1;
  }

  async recordAuditLog(input: CreateAuditLogInput): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO audit_logs (
           id, tenant_id, actor, actor_role, action,
           resource_type, resource_id, outcome, trace_id, details_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        input.tenantId,
        input.actor,
        input.actorRole,
        input.action,
        input.resourceType,
        input.resourceId,
        input.outcome,
        input.traceId ?? null,
        JSON.stringify(input.details ?? {}),
        nowIso(),
      );
  }

  async listAuditLogs(
    tenantId: string,
    options: { action?: string; limit?: number } = {},
  ): Promise<AuditLogRecord[]> {
    const limit = Math.min(200, Math.max(1, Math.round(options.limit ?? 50)));
    const action = options.action?.trim();
    const rows = (
      action
        ? this.db
            .prepare(
              `SELECT * FROM audit_logs WHERE tenant_id = ? AND action = ? ORDER BY created_at DESC LIMIT ?`,
            )
            .all(tenantId, action, limit)
        : this.db
            .prepare(
              `SELECT * FROM audit_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`,
            )
            .all(tenantId, limit)
    ) as Array<{
      id: string;
      tenant_id: string;
      actor: string;
      actor_role: string;
      action: string;
      resource_type: string;
      resource_id: string;
      outcome: AuditOutcome;
      trace_id: string | null;
      details_json: string;
      created_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      tenantId: row.tenant_id,
      actor: row.actor,
      actorRole: row.actor_role,
      action: row.action,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      outcome: row.outcome,
      traceId: row.trace_id,
      details: JSON.parse(row.details_json) as Record<string, unknown>,
      createdAt: row.created_at,
    }));
  }

  private getByIdempotencyKeySync(
    tenantId: string,
    idempotencyKey: string,
  ): JobWithApproval | null {
    const jobRow = this.db
      .prepare(`SELECT * FROM mcp_jobs WHERE tenant_id = ? AND idempotency_key = ? LIMIT 1`)
      .get(tenantId, idempotencyKey) as SqliteJobRow | undefined;
    if (!jobRow) return null;

    const approvalRow = this.db
      .prepare(`SELECT * FROM approvals WHERE job_id = ? AND tenant_id = ? LIMIT 1`)
      .get(jobRow.id, tenantId) as SqliteApprovalRow | undefined;

    return {
      job: mapJobRow(jobRow),
      approval: approvalRow ? mapApprovalRow(approvalRow) : null,
    };
  }

  private selectClaimableRowSync(now: string, tenantId?: string): SqliteJobRow | undefined {
    const tenantClause = tenantId ? "AND tenant_id = ?" : "";
    const queued = (
      tenantId
        ? this.db
            .prepare(
              `SELECT * FROM mcp_jobs
               WHERE status = 'QUEUED' AND available_at <= ? ${tenantClause}
               ORDER BY available_at ASC, id ASC LIMIT 1`,
            )
            .get(now, tenantId)
        : this.db
            .prepare(
              `SELECT * FROM mcp_jobs
               WHERE status = 'QUEUED' AND available_at <= ?
               ORDER BY available_at ASC, id ASC LIMIT 1`,
            )
            .get(now)
    ) as SqliteJobRow | undefined;
    if (queued) return queued;

    return (
      tenantId
        ? this.db
            .prepare(
              `SELECT * FROM mcp_jobs
               WHERE status = 'RUNNING' AND lease_expires_at <= ? ${tenantClause}
               ORDER BY lease_expires_at ASC, id ASC LIMIT 1`,
            )
            .get(now, tenantId)
        : this.db
            .prepare(
              `SELECT * FROM mcp_jobs
               WHERE status = 'RUNNING' AND lease_expires_at <= ?
               ORDER BY lease_expires_at ASC, id ASC LIMIT 1`,
            )
            .get(now)
    ) as SqliteJobRow | undefined;
  }

  /**
   * Expose an `OutboxStore` adapter backed by this SQLite database so Lite Mode
   * can reliably dispatch Slack / Feishu / DingTalk / generic approval webhooks.
   */
  asOutboxStore(): OutboxStore {
    interface SqliteOutboxRow {
      id: string;
      tenant_id: string;
      event_type: string;
      aggregate_id: string;
      payload_json: string;
      status: OutboxStatus;
      attempt_count: number;
      max_attempts: number;
      last_error: string | null;
    }

    return {
      claimNextEvent: async ({ tenantId, claimLeaseMs }): Promise<OutboxEventRecord | null> => {
        this.db.exec("BEGIN IMMEDIATE");
        try {
          const nowIso = new Date().toISOString();
          const row = (
            tenantId
              ? this.db
                  .prepare(
                    `SELECT id, tenant_id, event_type, aggregate_id, payload_json,
                            status, attempt_count, max_attempts, last_error
                     FROM outbox_events
                     WHERE status = 'PENDING' AND next_attempt_at <= ? AND tenant_id = ?
                     ORDER BY next_attempt_at ASC, id ASC
                     LIMIT 1`,
                  )
                  .get(nowIso, tenantId)
              : this.db
                  .prepare(
                    `SELECT id, tenant_id, event_type, aggregate_id, payload_json,
                            status, attempt_count, max_attempts, last_error
                     FROM outbox_events
                     WHERE status = 'PENDING' AND next_attempt_at <= ?
                     ORDER BY next_attempt_at ASC, id ASC
                     LIMIT 1`,
                  )
                  .get(nowIso)
          ) as SqliteOutboxRow | undefined;

          if (!row) {
            this.db.exec("COMMIT");
            return null;
          }

          const leaseUntil = new Date(Date.now() + Math.max(1_000, claimLeaseMs)).toISOString();
          this.db
            .prepare(
              `UPDATE outbox_events
               SET attempt_count = attempt_count + 1,
                   next_attempt_at = ?,
                   updated_at = ?
               WHERE id = ?`,
            )
            .run(leaseUntil, nowIso, row.id);

          this.db.exec("COMMIT");

          let payload: Record<string, unknown> = {};
          try {
            const parsed = JSON.parse(row.payload_json) as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              payload = parsed as Record<string, unknown>;
            }
          } catch {
            // keep empty payload
          }

          return {
            id: row.id,
            tenantId: row.tenant_id,
            eventType: row.event_type,
            aggregateId: row.aggregate_id,
            payload,
            status: row.status,
            attemptCount: Number(row.attempt_count) + 1,
            maxAttempts: Number(row.max_attempts),
            lastError: row.last_error,
          };
        } catch (err) {
          this.db.exec("ROLLBACK");
          throw err;
        }
      },

      markDelivered: async (eventId: string) => {
        const nowIso = new Date().toISOString();
        this.db
          .prepare(
            `UPDATE outbox_events
             SET status = 'DELIVERED', delivered_at = ?, last_error = NULL, updated_at = ?
             WHERE id = ?`,
          )
          .run(nowIso, nowIso, eventId);
      },

      markRetry: async (eventId: string, delayMs: number, errorMessage: string) => {
        const nowIso = new Date().toISOString();
        const nextIso = new Date(Date.now() + Math.max(0, Math.round(delayMs))).toISOString();
        this.db
          .prepare(
            `UPDATE outbox_events
             SET status = 'PENDING', next_attempt_at = ?, last_error = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(nextIso, errorMessage, nowIso, eventId);
      },

      markFailed: async (eventId: string, errorMessage: string) => {
        const nowIso = new Date().toISOString();
        this.db
          .prepare(
            `UPDATE outbox_events
             SET status = 'FAILED', last_error = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(errorMessage, nowIso, eventId);
      },
    };
  }
}
