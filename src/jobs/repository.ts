import { randomUUID } from "node:crypto";
import type mysql from "mysql2/promise";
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

export interface JobRepository {
  createIdempotent(input: CreateJobInput): Promise<CreateJobResult>;
  getById(tenantId: string, jobId: string): Promise<JobWithApproval | null>;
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

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 3;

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
        await conn.execute(
          `INSERT INTO approvals (id, job_id, tenant_id, policy_rule, status)
           VALUES (?, ?, ?, ?, 'PENDING')`,
          [approvalId, jobId, input.tenantId, policyRule],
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
}
