import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface ArtifactSearchMatch {
  lineNo: number;
  line: string;
  context: Array<{ lineNo: number; text: string }>;
}

export interface ArtifactSearchResult {
  artifactId: string;
  query: string;
  totalLines: number;
  matches: ArtifactSearchMatch[];
}

export interface SearchArtifactIndexParams {
  tenantId: string;
  artifactId: string;
  query: string;
  limit?: number;
  contextLines?: number;
}

/**
 * Extract human-readable text lines from a stored MCP CallToolResult JSON artifact.
 */
export function extractIndexableText(rawContent: string): string {
  try {
    const parsed = JSON.parse(rawContent) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    if (Array.isArray(parsed.content)) {
      const texts = parsed.content
        .filter((item) => item && item.type === "text" && typeof item.text === "string")
        .map((item) => item.text as string);
      if (texts.length > 0) {
        return texts.join("\n");
      }
    }
  } catch {
    // Not JSON or not a CallToolResult: index raw text as-is.
  }
  return rawContent;
}

/**
 * Escape arbitrary user query text into safe quoted FTS5 terms so punctuation never throws.
 */
function buildSafeFtsQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .map((t) => t.replaceAll('"', "").trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"`).join(" ");
}

/**
 * Local SQLite FTS5 line-level search index for offloaded MCP artifacts.
 * Enables agents to recall exact lines from oversized outputs without pulling 50KB into context.
 */
export class ArtifactFtsIndex {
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
      CREATE TABLE IF NOT EXISTS artifact_lines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id TEXT NOT NULL,
        artifact_id TEXT NOT NULL,
        line_no INTEGER NOT NULL,
        line_text TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_artifact_lines_lookup
        ON artifact_lines (tenant_id, artifact_id, line_no);

      CREATE VIRTUAL TABLE IF NOT EXISTS artifact_lines_fts USING fts5(
        line_text,
        content='artifact_lines',
        content_rowid='id',
        tokenize='porter unicode61'
      );
    `);
  }

  indexArtifact(params: { tenantId: string; artifactId: string; content: string }): number {
    const text = extractIndexableText(params.content);
    const lines = text.split(/\r?\n/);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      // Remove any existing lines for this artifact cleanly before re-indexing
      const existingRows = this.db
        .prepare(`SELECT id, line_text FROM artifact_lines WHERE tenant_id = ? AND artifact_id = ?`)
        .all(params.tenantId, params.artifactId) as Array<{ id: number; line_text: string }>;

      if (existingRows.length > 0) {
        const deleteFts = this.db.prepare(
          `INSERT INTO artifact_lines_fts(artifact_lines_fts, rowid, line_text) VALUES('delete', ?, ?)`,
        );
        for (const row of existingRows) {
          deleteFts.run(row.id, row.line_text);
        }
        this.db
          .prepare(`DELETE FROM artifact_lines WHERE tenant_id = ? AND artifact_id = ?`)
          .run(params.tenantId, params.artifactId);
      }

      const insertLine = this.db.prepare(
        `INSERT INTO artifact_lines (tenant_id, artifact_id, line_no, line_text)
         VALUES (?, ?, ?, ?)`,
      );
      const insertFts = this.db.prepare(
        `INSERT INTO artifact_lines_fts (rowid, line_text) VALUES (?, ?)`,
      );

      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i] ?? "";
        const info = insertLine.run(params.tenantId, params.artifactId, i + 1, lineText);
        insertFts.run(Number(info.lastInsertRowid), lineText);
      }

      this.db.exec("COMMIT");
      return lines.length;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  search(params: SearchArtifactIndexParams): ArtifactSearchResult {
    const limit = Math.min(50, Math.max(1, Math.round(params.limit ?? 10)));
    const contextLines = Math.min(5, Math.max(0, Math.round(params.contextLines ?? 1)));
    const trimmedQuery = params.query.trim();

    const countRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM artifact_lines WHERE tenant_id = ? AND artifact_id = ?`,
      )
      .get(params.tenantId, params.artifactId) as { cnt: number } | undefined;
    const totalLines = Number(countRow?.cnt ?? 0);

    if (totalLines === 0 || !trimmedQuery) {
      return {
        artifactId: params.artifactId,
        query: trimmedQuery,
        totalLines,
        matches: [],
      };
    }

    let matchedRows: Array<{ line_no: number; line_text: string }> = [];
    const safeFtsQuery = buildSafeFtsQuery(trimmedQuery);

    if (safeFtsQuery) {
      try {
        matchedRows = this.db
          .prepare(
            `SELECT l.line_no, l.line_text
             FROM artifact_lines_fts f
             JOIN artifact_lines l ON l.id = f.rowid
             WHERE f.artifact_lines_fts MATCH ?
               AND l.tenant_id = ?
               AND l.artifact_id = ?
             ORDER BY bm25(artifact_lines_fts), l.line_no ASC
             LIMIT ?`,
          )
          .all(safeFtsQuery, params.tenantId, params.artifactId, limit) as Array<{
          line_no: number;
          line_text: string;
        }>;
      } catch {
        matchedRows = [];
      }
    }

    // Substring fallback for CJK characters, symbols, or partial identifiers not split by word tokenizer
    if (matchedRows.length === 0) {
      matchedRows = this.db
        .prepare(
          `SELECT line_no, line_text
           FROM artifact_lines
           WHERE tenant_id = ? AND artifact_id = ?
             AND LOWER(line_text) LIKE ?
           ORDER BY line_no ASC
           LIMIT ?`,
        )
        .all(
          params.tenantId,
          params.artifactId,
          `%${trimmedQuery.toLowerCase()}%`,
          limit,
        ) as Array<{ line_no: number; line_text: string }>;
    }

    const fetchContext = this.db.prepare(
      `SELECT line_no, line_text
       FROM artifact_lines
       WHERE tenant_id = ? AND artifact_id = ?
         AND line_no BETWEEN ? AND ?
       ORDER BY line_no ASC`,
    );

    const matches: ArtifactSearchMatch[] = matchedRows.map((row) => {
      const ctxRows = fetchContext.all(
        params.tenantId,
        params.artifactId,
        Math.max(1, row.line_no - contextLines),
        row.line_no + contextLines,
      ) as Array<{ line_no: number; line_text: string }>;

      return {
        lineNo: Number(row.line_no),
        line: row.line_text,
        context: ctxRows.map((c) => ({
          lineNo: Number(c.line_no),
          text: c.line_text,
        })),
      };
    });

    return {
      artifactId: params.artifactId,
      query: trimmedQuery,
      totalLines,
      matches,
    };
  }

  close(): void {
    this.db.close();
  }
}
