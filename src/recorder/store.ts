import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const DEFAULT_FLIGHT_DB_PATH = ".gatekeeper/flight-recorder.db";
export const LOCAL_FLIGHT_TENANT_ID = "local";

export type RecordingStatus = "OK" | "ERROR" | "BLOCKED" | "LOOP_DETECTED";

export interface FlightRecording {
  id: string;
  tenantId: string;
  sessionId: string;
  serverName: string;
  command: string;
  args: string[];
  cwd: string;
  method: string;
  toolName: string;
  arguments: Record<string, unknown>;
  response: unknown;
  status: RecordingStatus;
  errorMessage: string | null;
  durationMs: number;
  requestChars: number;
  responseChars: number;
  savedChars: number;
  estTokens: number;
  dlpRedactions: number;
  loopWarning: boolean;
  replayOfId: string | null;
  createdAt: string;
}

export interface CreateRecordingInput {
  tenantId?: string;
  sessionId: string;
  serverName: string;
  command: string;
  args: string[];
  cwd: string;
  method?: string;
  toolName: string;
  arguments: Record<string, unknown>;
  response?: unknown;
  status: RecordingStatus;
  errorMessage?: string | null;
  durationMs: number;
  requestChars: number;
  responseChars: number;
  savedChars?: number;
  estTokens?: number;
  dlpRedactions?: number;
  loopWarning?: boolean;
  replayOfId?: string | null;
}

export interface ListRecordingsFilter {
  tenantId?: string;
  /** When true alongside tenantId, also include local CLI `wrap` recordings (`tenant_id = 'local'`). */
  includeLocal?: boolean;
  serverName?: string;
  toolName?: string;
  status?: RecordingStatus;
  search?: string;
  limit?: number;
}

export interface RecordingScopeFilter {
  tenantId?: string;
  includeLocal?: boolean;
}

export interface FlightRecorderStats {
  totalCalls: number;
  errorCount: number;
  blockedCount: number;
  loopWarnings: number;
  avgDurationMs: number;
  totalEstTokens: number;
  totalSavedChars: number;
  estSavedTokens: number;
  totalDlpRedactions: number;
  topTools: Array<{ serverName: string; toolName: string; count: number; avgDurationMs: number }>;
}

interface RecordingRow {
  id: string;
  tenant_id: string | null;
  session_id: string;
  server_name: string;
  command: string;
  args_json: string;
  cwd: string;
  method: string;
  tool_name: string;
  arguments_json: string;
  response_json: string | null;
  status: RecordingStatus;
  error_message: string | null;
  duration_ms: number;
  request_chars: number;
  response_chars: number;
  saved_chars: number;
  est_tokens: number;
  dlp_redactions: number;
  loop_warning: number;
  replay_of_id: string | null;
  created_at: string;
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapRow(row: RecordingRow): FlightRecording {
  return {
    id: row.id,
    tenantId: row.tenant_id || LOCAL_FLIGHT_TENANT_ID,
    sessionId: row.session_id,
    serverName: row.server_name,
    command: row.command,
    args: safeParseJson<string[]>(row.args_json, []),
    cwd: row.cwd,
    method: row.method,
    toolName: row.tool_name,
    arguments: safeParseJson<Record<string, unknown>>(row.arguments_json, {}),
    response: safeParseJson<unknown>(row.response_json, null),
    status: row.status,
    errorMessage: row.error_message,
    durationMs: Number(row.duration_ms),
    requestChars: Number(row.request_chars),
    responseChars: Number(row.response_chars),
    savedChars: Number(row.saved_chars),
    estTokens: Number(row.est_tokens),
    dlpRedactions: Number(row.dlp_redactions),
    loopWarning: Number(row.loop_warning) === 1,
    replayOfId: row.replay_of_id,
    createdAt: row.created_at,
  };
}

/**
 * Shared SQLite WAL store for the MCP Flight Recorder.
 * Safe for concurrent writes from multiple `mcp-gatekeeper wrap` processes.
 */
export class FlightRecorderStore {
  private readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath = DEFAULT_FLIGHT_DB_PATH) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS flight_recordings (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'local',
        session_id TEXT NOT NULL,
        server_name TEXT NOT NULL,
        command TEXT NOT NULL,
        args_json TEXT NOT NULL,
        cwd TEXT NOT NULL,
        method TEXT NOT NULL DEFAULT 'tools/call',
        tool_name TEXT NOT NULL,
        arguments_json TEXT NOT NULL,
        response_json TEXT,
        status TEXT NOT NULL,
        error_message TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        request_chars INTEGER NOT NULL DEFAULT 0,
        response_chars INTEGER NOT NULL DEFAULT 0,
        saved_chars INTEGER NOT NULL DEFAULT 0,
        est_tokens INTEGER NOT NULL DEFAULT 0,
        dlp_redactions INTEGER NOT NULL DEFAULT 0,
        loop_warning INTEGER NOT NULL DEFAULT 0,
        replay_of_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_fr_created ON flight_recordings (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_fr_server ON flight_recordings (server_name, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_fr_tool ON flight_recordings (tool_name, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_fr_status ON flight_recordings (status, created_at DESC);
    `);

    // Idempotent schema migration for pre-existing databases without tenant_id
    const cols = this.db
      .prepare(`PRAGMA table_info(flight_recordings)`)
      .all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "tenant_id")) {
      this.db.exec(
        `ALTER TABLE flight_recordings ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'local';`,
      );
    }
    this.db.exec(
      `CREATE INDEX IF NOT EXISTS idx_fr_tenant ON flight_recordings (tenant_id, created_at DESC);`,
    );
  }

  private buildScopeClause(
    scope?: RecordingScopeFilter,
  ): { clause: string | null; params: string[] } {
    if (!scope?.tenantId) return { clause: null, params: [] };
    if (scope.includeLocal && scope.tenantId !== LOCAL_FLIGHT_TENANT_ID) {
      return {
        clause: "(tenant_id = ? OR tenant_id = ?)",
        params: [scope.tenantId, LOCAL_FLIGHT_TENANT_ID],
      };
    }
    return { clause: "tenant_id = ?", params: [scope.tenantId] };
  }

  record(input: CreateRecordingInput): FlightRecording {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const tenantId = input.tenantId?.trim() || LOCAL_FLIGHT_TENANT_ID;
    const estTokens =
      input.estTokens ?? Math.ceil((input.requestChars + input.responseChars) / 4);

    this.db
      .prepare(
        `INSERT INTO flight_recordings (
           id, tenant_id, session_id, server_name, command, args_json, cwd, method, tool_name,
           arguments_json, response_json, status, error_message,
           duration_ms, request_chars, response_chars, saved_chars, est_tokens,
           dlp_redactions, loop_warning, replay_of_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        tenantId,
        input.sessionId,
        input.serverName,
        input.command,
        JSON.stringify(input.args),
        input.cwd,
        input.method ?? "tools/call",
        input.toolName,
        JSON.stringify(input.arguments ?? {}),
        input.response !== undefined ? JSON.stringify(input.response) : null,
        input.status,
        input.errorMessage ?? null,
        Math.max(0, Math.round(input.durationMs)),
        Math.max(0, Math.round(input.requestChars)),
        Math.max(0, Math.round(input.responseChars)),
        Math.max(0, Math.round(input.savedChars ?? 0)),
        Math.max(0, Math.round(estTokens)),
        Math.max(0, Math.round(input.dlpRedactions ?? 0)),
        input.loopWarning ? 1 : 0,
        input.replayOfId ?? null,
        createdAt,
      );

    return this.getById(id)!;
  }

  getById(idOrPrefix: string, scope?: RecordingScopeFilter): FlightRecording | null {
    const trimmed = idOrPrefix.trim();
    if (!trimmed) return null;

    const scopeSql = this.buildScopeClause(scope);
    const scopeSuffix = scopeSql.clause ? ` AND ${scopeSql.clause}` : "";

    const exact = this.db
      .prepare(`SELECT * FROM flight_recordings WHERE id = ?${scopeSuffix} LIMIT 1`)
      .get(trimmed, ...scopeSql.params) as RecordingRow | undefined;
    if (exact) return mapRow(exact);

    // Allow short-prefix lookup (e.g., first 8 chars from CLI logs)
    const rows = this.db
      .prepare(
        `SELECT * FROM flight_recordings WHERE id LIKE ?${scopeSuffix} ORDER BY created_at DESC LIMIT 2`,
      )
      .all(`${trimmed}%`, ...scopeSql.params) as unknown as RecordingRow[];
    if (rows.length === 1) return mapRow(rows[0]!);
    return null;
  }

  list(filter: ListRecordingsFilter = {}): FlightRecording[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    const scopeSql = this.buildScopeClause(filter);
    if (scopeSql.clause) {
      clauses.push(scopeSql.clause);
      params.push(...scopeSql.params);
    }

    if (filter.serverName) {
      clauses.push("server_name = ?");
      params.push(filter.serverName);
    }
    if (filter.toolName) {
      clauses.push("tool_name LIKE ?");
      params.push(`%${filter.toolName}%`);
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.search) {
      clauses.push(
        "(tool_name LIKE ? OR server_name LIKE ? OR arguments_json LIKE ? OR response_json LIKE ? OR error_message LIKE ?)",
      );
      const pattern = `%${filter.search}%`;
      params.push(pattern, pattern, pattern, pattern, pattern);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(filter.limit ?? 50, 500));
    params.push(limit);

    const rows = this.db
      .prepare(
        `SELECT * FROM flight_recordings ${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params) as unknown as RecordingRow[];

    return rows.map(mapRow);
  }

  getStats(scope?: RecordingScopeFilter): FlightRecorderStats {
    const scopeSql = this.buildScopeClause(scope);
    const where = scopeSql.clause ? `WHERE ${scopeSql.clause}` : "";

    const agg = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total_calls,
           SUM(CASE WHEN status = 'ERROR' THEN 1 ELSE 0 END) AS error_count,
           SUM(CASE WHEN status IN ('BLOCKED', 'LOOP_DETECTED') THEN 1 ELSE 0 END) AS blocked_count,
           SUM(CASE WHEN loop_warning = 1 THEN 1 ELSE 0 END) AS loop_warnings,
           AVG(duration_ms) AS avg_duration_ms,
           SUM(est_tokens) AS total_est_tokens,
           SUM(saved_chars) AS total_saved_chars,
           SUM(dlp_redactions) AS total_dlp_redactions
         FROM flight_recordings ${where}`,
      )
      .get(...scopeSql.params) as {
      total_calls: number;
      error_count: number | null;
      blocked_count: number | null;
      loop_warnings: number | null;
      avg_duration_ms: number | null;
      total_est_tokens: number | null;
      total_saved_chars: number | null;
      total_dlp_redactions: number | null;
    };

    const topRows = this.db
      .prepare(
        `SELECT server_name, tool_name, COUNT(*) AS cnt, AVG(duration_ms) AS avg_ms
         FROM flight_recordings ${where}
         GROUP BY server_name, tool_name
         ORDER BY cnt DESC
         LIMIT 8`,
      )
      .all(...scopeSql.params) as Array<{
      server_name: string;
      tool_name: string;
      cnt: number;
      avg_ms: number;
    }>;

    const totalSavedChars = Number(agg.total_saved_chars ?? 0);
    return {
      totalCalls: Number(agg.total_calls ?? 0),
      errorCount: Number(agg.error_count ?? 0),
      blockedCount: Number(agg.blocked_count ?? 0),
      loopWarnings: Number(agg.loop_warnings ?? 0),
      avgDurationMs: Math.round(Number(agg.avg_duration_ms ?? 0)),
      totalEstTokens: Number(agg.total_est_tokens ?? 0),
      totalSavedChars,
      estSavedTokens: Math.round(totalSavedChars / 4),
      totalDlpRedactions: Number(agg.total_dlp_redactions ?? 0),
      topTools: topRows.map((r) => ({
        serverName: r.server_name,
        toolName: r.tool_name,
        count: Number(r.cnt),
        avgDurationMs: Math.round(Number(r.avg_ms)),
      })),
    };
  }

  close(): void {
    this.db.close();
  }
}
