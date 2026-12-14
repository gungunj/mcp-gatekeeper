import { randomUUID } from "node:crypto";
import type mysql from "mysql2/promise";
import type { PolicyAction, StoredPolicyRule } from "../policy/tool-policy.js";
import { computeJobRequestHash } from "./hash.js";

export type JobStatus =
  | "QUEUED"
  | "PENDING_APPROVAL"
  | "RUNNING"
  | "SUCCEEDED"
  | "FAILED"
  | "REJECTED"
  | "CANCELLED";

export type ApprovalStatus = "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED";

export interface JobRecord {
  id: string;
  tenantId: string;
  idempotencyKey: string;
  requestHash: string;
  serverName: string;
  toolName: string;
  arguments: Record<string, unknown>;
  traceId: string | null;
  status: JobStatus;
  timeoutMs: number;
  queuedAt: string | null;
  availableAt: string;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  fenceToken: number;
  attemptCount: number;
  maxAttempts: number;
  resultJson: string | null;
  artifactUri: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalRecord {
  id: string;
  jobId: string;
  tenantId: string;
  policyRule: string;
  status: ApprovalStatus;
  decidedBy: string | null;
  decisionReason: string | null;
  decidedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateJobInput {
  tenantId: string;
  idempotencyKey: string;
  serverName: string;
  toolName: string;
  arguments: Record<string, unknown>;
  traceId?: string | null;
  timeoutMs?: number;
  maxAttempts?: number;
  requireApproval?: boolean;
  policyRule?: string | null;
  approvalTtlMs?: number;
}

export interface JobWithApproval {
  job: JobRecord;
  approval: ApprovalRecord | null;
}

export interface CreateJobResult extends JobWithApproval {
  created: boolean;
}

export class IdempotencyConflictError extends Error {
  readonly existingJobId: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;

  constructor(params: { existingJobId: string; tenantId: string; idempotencyKey: string }) {
    super(
      `Idempotency key "${params.idempotencyKey}" was already used with a different request payload`,
    );
    this.name = "IdempotencyConflictError";
    this.existingJobId = params.existingJobId;
    this.tenantId = params.tenantId;
    this.idempotencyKey = params.idempotencyKey;
  }
}

export class ApprovalNotFoundError extends Error {
  constructor(approvalId: string) {
    super(`Approval "${approvalId}" not found`);
    this.name = "ApprovalNotFoundError";
  }
}

export class ApprovalAlreadyDecidedError extends Error {
  readonly currentStatus: ApprovalStatus;

  constructor(approvalId: string, currentStatus: ApprovalStatus) {
    super(`Approval "${approvalId}" is already ${currentStatus}`);
    this.name = "ApprovalAlreadyDecidedError";
    this.currentStatus = currentStatus;
  }
}

export interface DecideApprovalParams {
  tenantId: string;
  approvalId: string;
  decision: "APPROVED" | "REJECTED";
  decidedBy: string;
  reason?: string | null;
}

export interface DecideApprovalResult {
  approval: ApprovalRecord;
  job: JobRecord;
}

export interface TenantMetricsSummary {
  jobsByStatus: Record<string, number>;
  approvalsByStatus: Record<string, number>;
  outboxByStatus: Record<string, number>;
  artifactsOffloaded: number;
  recentJobs: Array<{
    id: string;
    serverName: string;
    toolName: string;
    status: JobStatus;
    attemptCount: number;
    artifactUri: string | null;
    traceId: string | null;
    createdAt: string;
  }>;
}

export interface ClaimJobParams {
  workerId: string;
  leaseMs: number;
  tenantId?: string;
}

export interface RenewLeaseParams {
  jobId: string;
  fenceToken: number;
  leaseMs: number;
}

export interface CompleteJobParams {
  jobId: string;
  fenceToken: number;
  resultJson: string;
  artifactUri?: string | null;
}

export interface FailJobParams {
  jobId: string;
  fenceToken: number;
  errorMessage: string;
  retryable?: boolean;
  retryDelayMs?: number;
}

export type FailJobOutcome = "REQUEUED" | "FAILED" | "STALE";

export interface UpsertPolicyRuleInput {
  tenantId: string;
  serverName: string;
  toolPattern: string;
  action: PolicyAction;
  policyRule: string;
}

export type AuditOutcome =
  | "ALLOW"
  | "DENY"
  | "PAUSED"
  | "APPROVED"
  | "REJECTED"
  | "EXPIRED"
  | "ERROR";

export interface AuditLogRecord {
  id: string;
  tenantId: string;
  actor: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string;
  outcome: AuditOutcome;
  traceId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface CreateAuditLogInput {
  tenantId: string;
  actor: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string;
  outcome: AuditOutcome;
  traceId?: string | null;
  details?: Record<string, unknown>;
}

export interface JobRepository {
  createIdempotent(input: CreateJobInput): Promise<CreateJobResult>;
  getById(tenantId: string, jobId: string): Promise<JobWithApproval | null>;
  claimNextJob(params: ClaimJobParams): Promise<JobRecord | null>;
  renewLease(params: RenewLeaseParams): Promise<boolean>;
  completeJob(params: CompleteJobParams): Promise<boolean>;
  failJob(params: FailJobParams): Promise<FailJobOutcome>;
  listApprovals(tenantId: string, status?: ApprovalStatus): Promise<ApprovalRecord[]>;
  getApprovalById(tenantId: string, approvalId: string): Promise<ApprovalRecord | null>;
  decideApproval(params: DecideApprovalParams): Promise<DecideApprovalResult>;
  expirePendingApprovals(limit?: number): Promise<number>;
  getTenantMetrics(tenantId: string): Promise<TenantMetricsSummary>;
  listPolicyRules(tenantId: string): Promise<StoredPolicyRule[]>;
  upsertPolicyRule(input: UpsertPolicyRuleInput): Promise<StoredPolicyRule>;
  deletePolicyRule(tenantId: string, ruleId: string): Promise<boolean>;
  recordAuditLog(input: CreateAuditLogInput): Promise<void>;
  listAuditLogs(
    tenantId: string,
    options?: { action?: string; limit?: number },
  ): Promise<AuditLogRecord[]>;
}

interface JobRow extends mysql.RowDataPacket {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  request_hash: string;
  server_name: string;
  tool_name: string;
  arguments_json: unknown;
  trace_id: string | null;
  status: JobStatus;
  timeout_ms: number;
  queued_at: Date | string | null;
  available_at: Date | string;
  lease_owner: string | null;
  lease_expires_at: Date | string | null;
  fence_token: number | string;
  attempt_count: number;
  max_attempts: number;
  result_json: string | null;
  artifact_uri: string | null;
  error_message: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ApprovalRow extends mysql.RowDataPacket {
  id: string;
  job_id: string;
  tenant_id: string;
  policy_rule: string;
  status: ApprovalStatus;
  decided_by: string | null;
  decision_reason: string | null;
  decided_at: Date | string | null;
  expires_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface PolicyRuleRow extends mysql.RowDataPacket {
  id: string;
  tenant_id: string;
  server_name: string;
  tool_pattern: string;
  action: PolicyAction;
  policy_rule: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface AuditLogRow extends mysql.RowDataPacket {
  id: string;
  tenant_id: string;
  actor: string;
  actor_role: string;
  action: string;
  resource_type: string;
  resource_id: string;
  outcome: AuditOutcome;
  trace_id: string | null;
  details_json: unknown;
  created_at: Date | string;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_APPROVAL_TTL_MS = 1_800_000;

function toIsoString(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function parseArgumentsJson(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    return JSON.parse(raw) as Record<string, unknown>;
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function mapJobRow(row: JobRow): JobRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    serverName: row.server_name,
    toolName: row.tool_name,
    arguments: parseArgumentsJson(row.arguments_json),
    traceId: row.trace_id,
    status: row.status,
    timeoutMs: Number(row.timeout_ms),
    queuedAt: toIsoString(row.queued_at),
    availableAt: toIsoString(row.available_at)!,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: toIsoString(row.lease_expires_at),
    fenceToken: Number(row.fence_token),
    attemptCount: Number(row.attempt_count),
    maxAttempts: Number(row.max_attempts),
    resultJson: row.result_json,
    artifactUri: row.artifact_uri,
    errorMessage: row.error_message,
    createdAt: toIsoString(row.created_at)!,
    updatedAt: toIsoString(row.updated_at)!,
  };
}

function mapApprovalRow(row: ApprovalRow): ApprovalRecord {
  return {
    id: row.id,
    jobId: row.job_id,
    tenantId: row.tenant_id,
    policyRule: row.policy_rule,
    status: row.status,
    decidedBy: row.decided_by,
    decisionReason: row.decision_reason,
    decidedAt: toIsoString(row.decided_at),
    expiresAt: toIsoString(row.expires_at),
    createdAt: toIsoString(row.created_at)!,
    updatedAt: toIsoString(row.updated_at)!,
  };
}

function isDuplicateEntryError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const mysqlErr = err as { code?: string; errno?: number };
  return mysqlErr.code === "ER_DUP_ENTRY" || mysqlErr.errno === 1062;
}

export class MysqlJobRepository implements JobRepository {
  constructor(private readonly pool: mysql.Pool) {}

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

    const conn = await this.pool.getConnection();
    let duplicateHit = false;

    try {
      await conn.beginTransaction();

      await conn.execute(
        `INSERT INTO mcp_jobs (
           id, tenant_id, idempotency_key, request_hash,
           server_name, tool_name, arguments_json, trace_id,
           status, timeout_ms, queued_at, max_attempts
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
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
          initialStatus === "QUEUED" ? new Date() : null,
          maxAttempts,
        ],
      );

      if (requireApproval) {
        const approvalId = randomUUID();
        const approvalTtlMicros =
          Math.max(1, Math.round(input.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS)) * 1000;
        await conn.execute(
          `INSERT INTO approvals (id, job_id, tenant_id, policy_rule, status, expires_at)
           VALUES (?, ?, ?, ?, 'PENDING', DATE_ADD(NOW(3), INTERVAL ? MICROSECOND))`,
          [approvalId, jobId, input.tenantId, policyRule, approvalTtlMicros],
        );

        const outboxId = randomUUID();
        await conn.execute(
          `INSERT INTO outbox_events (id, tenant_id, event_type, aggregate_id, payload_json, status)
           VALUES (?, ?, 'approval.requested', ?, ?, 'PENDING')`,
          [
            outboxId,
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
          ],
        );
      }

      await conn.commit();
    } catch (err) {
      await conn.rollback().catch(() => {});
      if (isDuplicateEntryError(err)) {
        duplicateHit = true;
      } else {
        throw err;
      }
    } finally {
      conn.release();
    }

    if (!duplicateHit) {
      const createdRecord = await this.getById(input.tenantId, jobId);
      if (!createdRecord) {
        throw new Error(`Inserted job ${jobId} could not be read back`);
      }
      return {
        created: true,
        ...createdRecord,
      };
    }

    // Query outside the rolled-back transaction so MySQL REPEATABLE READ sees committed rows.
    const existing = await this.getByIdempotencyKey(input.tenantId, input.idempotencyKey);
    if (!existing) {
      throw new Error(
        `Duplicate idempotency key "${input.idempotencyKey}" for tenant "${input.tenantId}" was not found on re-read`,
      );
    }

    if (existing.job.requestHash !== requestHash) {
      throw new IdempotencyConflictError({
        existingJobId: existing.job.id,
        tenantId: input.tenantId,
        idempotencyKey: input.idempotencyKey,
      });
    }

    return {
      created: false,
      ...existing,
    };
  }

  async getById(tenantId: string, jobId: string): Promise<JobWithApproval | null> {
    const [jobRows] = await this.pool.query<JobRow[]>(
      `SELECT * FROM mcp_jobs WHERE id = ? AND tenant_id = ? LIMIT 1`,
      [jobId, tenantId],
    );
    const jobRow = jobRows[0];
    if (!jobRow) return null;

    const approval = await this.getApprovalByJobId(tenantId, jobRow.id);
    return {
      job: mapJobRow(jobRow),
      approval,
    };
  }

  async claimNextJob(params: ClaimJobParams): Promise<JobRecord | null> {
    const leaseMicros = Math.max(1, Math.round(params.leaseMs)) * 1000;
    const conn = await this.pool.getConnection();

    try {
      await conn.beginTransaction();

      // Bounded loop so expired jobs that already exhausted max_attempts are dead-lettered cleanly.
      for (let i = 0; i < 20; i++) {
        const candidate = await this.selectClaimableRow(conn, params.tenantId);
        if (!candidate) {
          await conn.commit();
          return null;
        }

        if (candidate.status === "RUNNING" && candidate.attempt_count >= candidate.max_attempts) {
          await conn.execute(
            `UPDATE mcp_jobs
             SET status = 'FAILED',
                 lease_owner = NULL,
                 lease_expires_at = NULL,
                 fence_token = fence_token + 1,
                 error_message = 'Job lease expired after reaching max_attempts'
             WHERE id = ? AND status = 'RUNNING' AND fence_token = ?`,
            [candidate.id, candidate.fence_token],
          );
          continue;
        }

        await conn.execute(
          `UPDATE mcp_jobs
           SET status = 'RUNNING',
               lease_owner = ?,
               lease_expires_at = DATE_ADD(NOW(3), INTERVAL ? MICROSECOND),
               fence_token = fence_token + 1,
               attempt_count = attempt_count + 1
           WHERE id = ?`,
          [params.workerId, leaseMicros, candidate.id],
        );

        const [updatedRows] = await conn.query<JobRow[]>(
          `SELECT * FROM mcp_jobs WHERE id = ? LIMIT 1`,
          [candidate.id],
        );
        await conn.commit();

        const updated = updatedRows[0];
        return updated ? mapJobRow(updated) : null;
      }

      await conn.commit();
      return null;
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  }

  async renewLease(params: RenewLeaseParams): Promise<boolean> {
    const leaseMicros = Math.max(1, Math.round(params.leaseMs)) * 1000;
    const [result] = await this.pool.execute<mysql.ResultSetHeader>(
      `UPDATE mcp_jobs
       SET lease_expires_at = DATE_ADD(NOW(3), INTERVAL ? MICROSECOND)
       WHERE id = ? AND status = 'RUNNING' AND fence_token = ?`,
      [leaseMicros, params.jobId, params.fenceToken],
    );
    return result.affectedRows === 1;
  }

  async completeJob(params: CompleteJobParams): Promise<boolean> {
    const [result] = await this.pool.execute<mysql.ResultSetHeader>(
      `UPDATE mcp_jobs
       SET status = 'SUCCEEDED',
           result_json = ?,
           artifact_uri = ?,
           error_message = NULL,
           lease_owner = NULL,
           lease_expires_at = NULL
       WHERE id = ? AND status = 'RUNNING' AND fence_token = ?`,
      [params.resultJson, params.artifactUri ?? null, params.jobId, params.fenceToken],
    );
    return result.affectedRows === 1;
  }

  async failJob(params: FailJobParams): Promise<FailJobOutcome> {
    const retryable = params.retryable ?? true;
    const retryDelayMicros = Math.max(0, Math.round(params.retryDelayMs ?? 1000)) * 1000;
    const conn = await this.pool.getConnection();

    try {
      await conn.beginTransaction();

      const [rows] = await conn.query<JobRow[]>(
        `SELECT attempt_count, max_attempts
         FROM mcp_jobs
         WHERE id = ? AND status = 'RUNNING' AND fence_token = ?
         LIMIT 1
         FOR UPDATE`,
        [params.jobId, params.fenceToken],
      );

      const row = rows[0];
      if (!row) {
        await conn.commit();
        return "STALE";
      }

      const shouldRequeue = retryable && row.attempt_count < row.max_attempts;
      if (shouldRequeue) {
        await conn.execute(
          `UPDATE mcp_jobs
           SET status = 'QUEUED',
               available_at = DATE_ADD(NOW(3), INTERVAL ? MICROSECOND),
               error_message = ?,
               lease_owner = NULL,
               lease_expires_at = NULL
           WHERE id = ? AND status = 'RUNNING' AND fence_token = ?`,
          [retryDelayMicros, params.errorMessage, params.jobId, params.fenceToken],
        );
      } else {
        await conn.execute(
          `UPDATE mcp_jobs
           SET status = 'FAILED',
               error_message = ?,
               lease_owner = NULL,
               lease_expires_at = NULL
           WHERE id = ? AND status = 'RUNNING' AND fence_token = ?`,
          [params.errorMessage, params.jobId, params.fenceToken],
        );
      }

      await conn.commit();
      return shouldRequeue ? "REQUEUED" : "FAILED";
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  }

  private async selectClaimableRow(
    conn: mysql.PoolConnection,
    tenantId?: string,
  ): Promise<JobRow | null> {
    const tenantClause = tenantId ? "AND tenant_id = ?" : "";
    const queryParams = tenantId ? [tenantId] : [];

    // 1. Prefer normal queued jobs (hits idx_claim_queued)
    const [queuedRows] = await conn.query<JobRow[]>(
      `SELECT * FROM mcp_jobs
       WHERE status = 'QUEUED' AND available_at <= NOW(3) ${tenantClause}
       ORDER BY available_at ASC, id ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
      queryParams,
    );
    if (queuedRows[0]) return queuedRows[0];

    // 2. Recover expired running jobs (hits idx_claim_expired)
    const [expiredRows] = await conn.query<JobRow[]>(
      `SELECT * FROM mcp_jobs
       WHERE status = 'RUNNING' AND lease_expires_at <= NOW(3) ${tenantClause}
       ORDER BY lease_expires_at ASC, id ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
      queryParams,
    );
    return expiredRows[0] ?? null;
  }

  private async getByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<JobWithApproval | null> {
    const [jobRows] = await this.pool.query<JobRow[]>(
      `SELECT * FROM mcp_jobs WHERE tenant_id = ? AND idempotency_key = ? LIMIT 1`,
      [tenantId, idempotencyKey],
    );
    const jobRow = jobRows[0];
    if (!jobRow) return null;

    const approval = await this.getApprovalByJobId(tenantId, jobRow.id);
    return {
      job: mapJobRow(jobRow),
      approval,
    };
  }

  private async getApprovalByJobId(
    tenantId: string,
    jobId: string,
  ): Promise<ApprovalRecord | null> {
    const [rows] = await this.pool.query<ApprovalRow[]>(
      `SELECT * FROM approvals WHERE job_id = ? AND tenant_id = ? LIMIT 1`,
      [jobId, tenantId],
    );
    const row = rows[0];
    return row ? mapApprovalRow(row) : null;
  }

  async listApprovals(tenantId: string, status?: ApprovalStatus): Promise<ApprovalRecord[]> {
    const [rows] = status
      ? await this.pool.query<ApprovalRow[]>(
          `SELECT * FROM approvals WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC LIMIT 100`,
          [tenantId, status],
        )
      : await this.pool.query<ApprovalRow[]>(
          `SELECT * FROM approvals WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`,
          [tenantId],
        );
    return rows.map(mapApprovalRow);
  }

  async getApprovalById(tenantId: string, approvalId: string): Promise<ApprovalRecord | null> {
    const [rows] = await this.pool.query<ApprovalRow[]>(
      `SELECT * FROM approvals WHERE id = ? AND tenant_id = ? LIMIT 1`,
      [approvalId, tenantId],
    );
    const row = rows[0];
    return row ? mapApprovalRow(row) : null;
  }

  async decideApproval(params: DecideApprovalParams): Promise<DecideApprovalResult> {
    const conn = await this.pool.getConnection();
    const reason = params.reason?.trim() || null;

    try {
      await conn.beginTransaction();

      const [approvalRows] = await conn.query<ApprovalRow[]>(
        `SELECT *, (expires_at IS NOT NULL AND expires_at <= NOW(3)) AS is_expired
         FROM approvals
         WHERE id = ? AND tenant_id = ?
         LIMIT 1
         FOR UPDATE`,
        [params.approvalId, params.tenantId],
      );
      const approvalRow = approvalRows[0] as (ApprovalRow & { is_expired?: number }) | undefined;
      if (!approvalRow) {
        throw new ApprovalNotFoundError(params.approvalId);
      }
      if (approvalRow.status !== "PENDING") {
        throw new ApprovalAlreadyDecidedError(params.approvalId, approvalRow.status);
      }

      // Lazy inline expiry guard: even before the background sweeper runs, never approve an expired request.
      if (Number(approvalRow.is_expired) === 1) {
        await this.markApprovalExpiredInTx(conn, approvalRow);
        await conn.commit();
        throw new ApprovalAlreadyDecidedError(params.approvalId, "EXPIRED");
      }

      const [approvalUpdate] = await conn.execute<mysql.ResultSetHeader>(
        `UPDATE approvals
         SET status = ?, decided_by = ?, decision_reason = ?, decided_at = NOW(3)
         WHERE id = ? AND tenant_id = ? AND status = 'PENDING'`,
        [params.decision, params.decidedBy, reason, params.approvalId, params.tenantId],
      );
      if (approvalUpdate.affectedRows !== 1) {
        throw new ApprovalAlreadyDecidedError(params.approvalId, approvalRow.status);
      }

      if (params.decision === "APPROVED") {
        // Unfreeze execution timer: queued_at is stamped only once human approval passes.
        await conn.execute(
          `UPDATE mcp_jobs
           SET status = 'QUEUED', queued_at = NOW(3), available_at = NOW(3)
           WHERE id = ? AND tenant_id = ? AND status = 'PENDING_APPROVAL'`,
          [approvalRow.job_id, params.tenantId],
        );
      } else {
        await conn.execute(
          `UPDATE mcp_jobs
           SET status = 'REJECTED', error_message = ?
           WHERE id = ? AND tenant_id = ? AND status = 'PENDING_APPROVAL'`,
          [reason || `Rejected by ${params.decidedBy}`, approvalRow.job_id, params.tenantId],
        );
      }

      const outboxId = randomUUID();
      await conn.execute(
        `INSERT INTO outbox_events (id, tenant_id, event_type, aggregate_id, payload_json, status)
         VALUES (?, ?, 'approval.decided', ?, ?, 'PENDING')`,
        [
          outboxId,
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
        ],
      );

      const [updatedApprovals] = await conn.query<ApprovalRow[]>(
        `SELECT * FROM approvals WHERE id = ? LIMIT 1`,
        [params.approvalId],
      );
      const [updatedJobs] = await conn.query<JobRow[]>(
        `SELECT * FROM mcp_jobs WHERE id = ? LIMIT 1`,
        [approvalRow.job_id],
      );

      await conn.commit();

      return {
        approval: mapApprovalRow(updatedApprovals[0]!),
        job: mapJobRow(updatedJobs[0]!),
      };
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  }

  async expirePendingApprovals(limit = 20): Promise<number> {
    const safeLimit = Math.min(100, Math.max(1, Math.round(limit)));
    const conn = await this.pool.getConnection();

    try {
      await conn.beginTransaction();

      const [expiredRows] = await conn.query<ApprovalRow[]>(
        `SELECT * FROM approvals
         WHERE status = 'PENDING' AND expires_at IS NOT NULL AND expires_at <= NOW(3)
         ORDER BY expires_at ASC, id ASC
         LIMIT ?
         FOR UPDATE SKIP LOCKED`,
        [safeLimit],
      );

      for (const row of expiredRows) {
        await this.markApprovalExpiredInTx(conn, row);
      }

      await conn.commit();
      return expiredRows.length;
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  }

  private async markApprovalExpiredInTx(
    conn: mysql.PoolConnection,
    approvalRow: ApprovalRow,
  ): Promise<void> {
    const expiryReason = "Approval expired before decision";
    await conn.execute(
      `UPDATE approvals
       SET status = 'EXPIRED', decided_by = 'system:expiry', decision_reason = ?, decided_at = NOW(3)
       WHERE id = ? AND tenant_id = ? AND status = 'PENDING'`,
      [expiryReason, approvalRow.id, approvalRow.tenant_id],
    );

    await conn.execute(
      `UPDATE mcp_jobs
       SET status = 'CANCELLED', error_message = ?
       WHERE id = ? AND tenant_id = ? AND status = 'PENDING_APPROVAL'`,
      [expiryReason, approvalRow.job_id, approvalRow.tenant_id],
    );

    await conn.execute(
      `INSERT INTO outbox_events (id, tenant_id, event_type, aggregate_id, payload_json, status)
       VALUES (?, ?, 'approval.expired', ?, ?, 'PENDING')`,
      [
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
      ],
    );
  }

  async getTenantMetrics(tenantId: string): Promise<TenantMetricsSummary> {
    const [jobCounts] = await this.pool.query<mysql.RowDataPacket[]>(
      `SELECT status, COUNT(*) AS cnt FROM mcp_jobs WHERE tenant_id = ? GROUP BY status`,
      [tenantId],
    );
    const [approvalCounts] = await this.pool.query<mysql.RowDataPacket[]>(
      `SELECT status, COUNT(*) AS cnt FROM approvals WHERE tenant_id = ? GROUP BY status`,
      [tenantId],
    );
    const [outboxCounts] = await this.pool.query<mysql.RowDataPacket[]>(
      `SELECT status, COUNT(*) AS cnt FROM outbox_events WHERE tenant_id = ? GROUP BY status`,
      [tenantId],
    );
    const [artifactCountRows] = await this.pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM mcp_jobs WHERE tenant_id = ? AND artifact_uri IS NOT NULL`,
      [tenantId],
    );
    const [recentRows] = await this.pool.query<JobRow[]>(
      `SELECT id, server_name, tool_name, status, attempt_count, artifact_uri, trace_id, created_at
       FROM mcp_jobs
       WHERE tenant_id = ?
       ORDER BY created_at DESC
       LIMIT 20`,
      [tenantId],
    );

    const toMap = (rows: mysql.RowDataPacket[]) => {
      const result: Record<string, number> = {};
      for (const row of rows) {
        result[String(row.status)] = Number(row.cnt);
      }
      return result;
    };

    return {
      jobsByStatus: toMap(jobCounts),
      approvalsByStatus: toMap(approvalCounts),
      outboxByStatus: toMap(outboxCounts),
      artifactsOffloaded: Number(artifactCountRows[0]?.cnt ?? 0),
      recentJobs: recentRows.map((row) => ({
        id: row.id,
        serverName: row.server_name,
        toolName: row.tool_name,
        status: row.status,
        attemptCount: Number(row.attempt_count),
        artifactUri: row.artifact_uri,
        traceId: row.trace_id,
        createdAt: toIsoString(row.created_at)!,
      })),
    };
  }

  async listPolicyRules(tenantId: string): Promise<StoredPolicyRule[]> {
    const [rows] = await this.pool.query<PolicyRuleRow[]>(
      `SELECT * FROM policy_rules WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 200`,
      [tenantId],
    );
    return rows.map((row) => ({
      id: row.id,
      tenantId: row.tenant_id,
      serverName: row.server_name,
      toolPattern: row.tool_pattern,
      action: row.action,
      policyRule: row.policy_rule,
      createdAt: toIsoString(row.created_at)!,
      updatedAt: toIsoString(row.updated_at)!,
    }));
  }

  async upsertPolicyRule(input: UpsertPolicyRuleInput): Promise<StoredPolicyRule> {
    const id = randomUUID();
    await this.pool.execute(
      `INSERT INTO policy_rules (id, tenant_id, server_name, tool_pattern, action, policy_rule)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         action = VALUES(action),
         policy_rule = VALUES(policy_rule),
         updated_at = CURRENT_TIMESTAMP(3)`,
      [id, input.tenantId, input.serverName, input.toolPattern, input.action, input.policyRule],
    );

    const [rows] = await this.pool.query<PolicyRuleRow[]>(
      `SELECT * FROM policy_rules
       WHERE tenant_id = ? AND server_name = ? AND tool_pattern = ?
       LIMIT 1`,
      [input.tenantId, input.serverName, input.toolPattern],
    );
    const row = rows[0]!;
    return {
      id: row.id,
      tenantId: row.tenant_id,
      serverName: row.server_name,
      toolPattern: row.tool_pattern,
      action: row.action,
      policyRule: row.policy_rule,
      createdAt: toIsoString(row.created_at)!,
      updatedAt: toIsoString(row.updated_at)!,
    };
  }

  async deletePolicyRule(tenantId: string, ruleId: string): Promise<boolean> {
    const [result] = await this.pool.execute<mysql.ResultSetHeader>(
      `DELETE FROM policy_rules WHERE id = ? AND tenant_id = ?`,
      [ruleId, tenantId],
    );
    return result.affectedRows === 1;
  }

  async recordAuditLog(input: CreateAuditLogInput): Promise<void> {
    await this.pool.execute(
      `INSERT INTO audit_logs (
         id, tenant_id, actor, actor_role, action,
         resource_type, resource_id, outcome, trace_id, details_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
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
      ],
    );
  }

  async listAuditLogs(
    tenantId: string,
    options: { action?: string; limit?: number } = {},
  ): Promise<AuditLogRecord[]> {
    const limit = Math.min(200, Math.max(1, Math.round(options.limit ?? 50)));
    const action = options.action?.trim();
    const [rows] = action
      ? await this.pool.query<AuditLogRow[]>(
          `SELECT * FROM audit_logs WHERE tenant_id = ? AND action = ? ORDER BY created_at DESC LIMIT ?`,
          [tenantId, action, limit],
        )
      : await this.pool.query<AuditLogRow[]>(
          `SELECT * FROM audit_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`,
          [tenantId, limit],
        );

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
      details: parseArgumentsJson(row.details_json),
      createdAt: toIsoString(row.created_at)!,
    }));
  }
}
