import { randomUUID } from "node:crypto";
import type mysql from "mysql2/promise";
import type { StoredPolicyRule } from "../policy/tool-policy.js";
import { computeJobRequestHash } from "./hash.js";
import {
  mapApprovalRow,
  mapAuditLogRow,
  mapJobRow,
  mapPolicyRuleRow,
  toIsoString,
  type ApprovalRowData,
  type AuditLogRowData,
  type JobRowData,
  type PolicyRuleRowData,
} from "./mappers.js";
import {
  ApprovalAlreadyDecidedError,
  ApprovalNotFoundError,
  DEFAULT_APPROVAL_TTL_MS,
  DEFAULT_JOB_MAX_ATTEMPTS,
  DEFAULT_JOB_TIMEOUT_MS,
  IdempotencyConflictError,
  type ApprovalRecord,
  type ApprovalStatus,
  type AuditLogRecord,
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
} from "./types.js";

export * from "./types.js";

type JobRow = JobRowData & mysql.RowDataPacket;
type ApprovalRow = ApprovalRowData & mysql.RowDataPacket;
type PolicyRuleRow = PolicyRuleRowData & mysql.RowDataPacket;
type AuditLogRow = AuditLogRowData & mysql.RowDataPacket;

const DEFAULT_TIMEOUT_MS = DEFAULT_JOB_TIMEOUT_MS;
const DEFAULT_MAX_ATTEMPTS = DEFAULT_JOB_MAX_ATTEMPTS;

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
          `SELECT a.*, j.server_name, j.tool_name, j.arguments_json, j.trace_id
           FROM approvals a
           LEFT JOIN mcp_jobs j ON j.id = a.job_id AND j.tenant_id = a.tenant_id
           WHERE a.tenant_id = ? AND a.status = ?
           ORDER BY a.created_at DESC
           LIMIT 100`,
          [tenantId, status],
        )
      : await this.pool.query<ApprovalRow[]>(
          `SELECT a.*, j.server_name, j.tool_name, j.arguments_json, j.trace_id
           FROM approvals a
           LEFT JOIN mcp_jobs j ON j.id = a.job_id AND j.tenant_id = a.tenant_id
           WHERE a.tenant_id = ?
           ORDER BY a.created_at DESC
           LIMIT 100`,
          [tenantId],
        );
    return rows.map(mapApprovalRow);
  }

  async getApprovalById(tenantId: string, approvalId: string): Promise<ApprovalRecord | null> {
    const [rows] = await this.pool.query<ApprovalRow[]>(
      `SELECT a.*, j.server_name, j.tool_name, j.arguments_json, j.trace_id
       FROM approvals a
       LEFT JOIN mcp_jobs j ON j.id = a.job_id AND j.tenant_id = a.tenant_id
       WHERE a.id = ? AND a.tenant_id = ?
       LIMIT 1`,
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
    return rows.map(mapPolicyRuleRow);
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
    return mapPolicyRuleRow(rows[0]!);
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

    return rows.map(mapAuditLogRow);
  }
}
