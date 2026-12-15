export interface CircuitSnapshot {
  state: "CLOSED" | "OPEN" | "HALF_OPEN";
  consecutiveFailures: number;
  openedAt: number | null;
}

export interface JobRecord {
  id: string;
  serverName: string;
  toolName: string;
  status: string;
  attemptCount: number;
  traceId?: string | null;
  artifactUri?: string | null;
  createdAt?: string;
}

export interface MetricsResponse {
  service: string;
  tenantId: string;
  timestamp: string;
  upstreamServers: string[];
  circuitBreakers: Record<string, CircuitSnapshot>;
  jobsByStatus: Record<string, number>;
  approvalsByStatus: Record<string, number>;
  outboxByStatus?: Record<string, number>;
  artifactsOffloaded: number;
  recentJobs: JobRecord[];
}

export interface ApprovalRecord {
  id: string;
  jobId: string;
  policyRule: string;
  status: string;
  expiresAt?: string | null;
  createdAt: string;
  serverName?: string;
  toolName?: string;
  arguments?: Record<string, unknown>;
  traceId?: string | null;
}

export interface PolicyRuleRecord {
  id: string;
  serverName: string;
  toolPattern: string;
  action: "ALLOW" | "REQUIRE_APPROVAL";
  policyRule: string;
}

export interface UpstreamRecord {
  name: string;
  transport: "streamable-http" | "stdio";
  target: string;
  connected: boolean;
}

export interface UpstreamProbeResponse {
  serverName: string;
  ok: boolean;
  latencyMs: number;
  toolCount: number;
  tools: string[];
  error?: string;
}

export interface RecordingRecord {
  id: string;
  serverName: string;
  toolName: string;
  status: "OK" | "ERROR" | "BLOCKED" | "LOOP_DETECTED";
  durationMs: number;
  estTokens: number;
  savedChars: number;
  dlpRedactions: number;
  loopWarning?: boolean;
  replayOfId?: string | null;
  arguments?: Record<string, unknown>;
  response?: unknown;
  errorMessage?: string;
  createdAt?: string;
}

export interface RecordingStats {
  totalCalls: number;
  errorCount: number;
  blockedCount: number;
  avgDurationMs: number;
  totalEstTokens: number;
  estSavedTokens: number;
  totalDlpRedactions: number;
}

export interface AuditLogRecord {
  id?: string;
  createdAt: string;
  action: string;
  actor: string;
  actorRole: string;
  resourceType: string;
  resourceId?: string | null;
  outcome: string;
}

export interface OtelSpanRecord {
  name: string;
  status: string;
  durationMs: number;
  traceId?: string;
  attributes?: Record<string, unknown>;
}

export async function apiRequest<T>(
  path: string,
  token: string,
  opts: RequestInit = {},
): Promise<T> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(opts.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  const res = await fetch(path, { ...opts, headers });
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // keep raw text
  }
  if (!res.ok) {
    const errObj = data as { message?: string; error?: { message?: string } } | null;
    throw new Error(errObj?.message || errObj?.error?.message || `HTTP ${res.status}`);
  }
  return data as T;
}
