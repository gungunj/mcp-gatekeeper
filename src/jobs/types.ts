import type { PolicyAction, StoredPolicyRule } from "../policy/tool-policy.js";

export const DEFAULT_JOB_TIMEOUT_MS = 30_000;
export const DEFAULT_JOB_MAX_ATTEMPTS = 3;
export const DEFAULT_APPROVAL_TTL_MS = 1_800_000;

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
  /** Enriched from joined `mcp_jobs` for human-in-the-loop decision context. */
  serverName?: string;
  toolName?: string;
  /** DLP-scrubbed tool arguments preview for safe operator review. */
  arguments?: Record<string, unknown>;
  traceId?: string | null;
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
