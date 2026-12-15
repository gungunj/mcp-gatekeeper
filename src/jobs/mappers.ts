import type { PolicyAction, StoredPolicyRule } from "../policy/tool-policy.js";
import { scrubTextDlp } from "../security/dlp.js";
import type {
  ApprovalRecord,
  ApprovalStatus,
  AuditLogRecord,
  AuditOutcome,
  JobRecord,
  JobStatus,
} from "./types.js";

export interface JobRowData {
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

export interface ApprovalRowData {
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
  server_name?: string | null;
  tool_name?: string | null;
  arguments_json?: unknown;
  trace_id?: string | null;
}

export interface PolicyRuleRowData {
  id: string;
  tenant_id: string;
  server_name: string;
  tool_pattern: string;
  action: PolicyAction;
  policy_rule: string;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface AuditLogRowData {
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

export function toIsoString(value: Date | string | null): string | null {
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString();
  // Preserve already-ISO strings without unnecessary re-parsing overhead
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value) && value.endsWith("Z")) {
    return value;
  }
  return new Date(value).toISOString();
}

export function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return {};
    } catch {
      return {};
    }
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

export function mapJobRow(row: JobRowData): JobRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    serverName: row.server_name,
    toolName: row.tool_name,
    arguments: parseJsonObject(row.arguments_json),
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

function scrubArgumentsPreview(raw: unknown): Record<string, unknown> {
  const parsed = parseJsonObject(raw);
  const serialized = JSON.stringify(parsed);
  const scrubbed = scrubTextDlp(serialized);
  if (scrubbed.redactedCount === 0) return parsed;
  try {
    const safe = JSON.parse(scrubbed.text) as unknown;
    if (safe && typeof safe === "object" && !Array.isArray(safe)) {
      return safe as Record<string, unknown>;
    }
  } catch {
    // fallback below
  }
  return { _redacted: scrubbed.text };
}

export function mapApprovalRow(row: ApprovalRowData): ApprovalRecord {
  const record: ApprovalRecord = {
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
  if (row.server_name) record.serverName = row.server_name;
  if (row.tool_name) record.toolName = row.tool_name;
  if (row.arguments_json !== undefined) {
    record.arguments = scrubArgumentsPreview(row.arguments_json);
  }
  if (row.trace_id !== undefined) record.traceId = row.trace_id;
  return record;
}

export function mapPolicyRuleRow(row: PolicyRuleRowData): StoredPolicyRule {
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

export function mapAuditLogRow(row: AuditLogRowData): AuditLogRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    actor: row.actor,
    actorRole: row.actor_role,
    action: row.action,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    outcome: row.outcome,
    traceId: row.trace_id,
    details: parseJsonObject(row.details_json),
    createdAt: toIsoString(row.created_at)!,
  };
}
