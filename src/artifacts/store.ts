import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ArtifactFtsIndex, type ArtifactSearchResult } from "./fts-index.js";

export type { ArtifactSearchMatch, ArtifactSearchResult } from "./fts-index.js";

export interface TruncationResult {
  truncated: boolean;
  text: string;
  originalChars: number;
  keptChars: number;
  omittedChars: number;
}

export interface SaveArtifactParams {
  tenantId: string;
  jobId: string;
  content: string;
}

export interface SaveArtifactResult {
  artifactId: string;
  artifactUri: string;
  bytes: number;
}

export interface ReadArtifactParams {
  tenantId: string;
  artifactId: string;
}

export interface SearchArtifactParams {
  tenantId: string;
  artifactId: string;
  query: string;
  limit?: number;
  contextLines?: number;
}

export interface ArtifactStore {
  save(params: SaveArtifactParams): Promise<SaveArtifactResult>;
  read(params: ReadArtifactParams): Promise<string | null>;
  search?(params: SearchArtifactParams): Promise<ArtifactSearchResult | null>;
  close?(): void;
}

const SAFE_SEGMENT = /^[a-zA-Z0-9_-]{1,128}$/;

function assertSafeSegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (!SAFE_SEGMENT.test(trimmed)) {
    throw new Error(`Invalid ${label} for artifact storage`);
  }
  return trimmed;
}

/**
 * Keep the first 60% and last 40% of an oversized output, inserting a compact pointer
 * to the persisted full artifact and FTS5 search handle so context windows stay lean.
 */
export function truncateHeadTail6040(
  text: string,
  maxChars: number,
  artifactUri: string,
): TruncationResult {
  const originalChars = text.length;
  if (originalChars <= maxChars) {
    return {
      truncated: false,
      text,
      originalChars,
      keptChars: originalChars,
      omittedChars: 0,
    };
  }

  const headChars = Math.floor(maxChars * 0.6);
  const tailChars = Math.max(0, maxChars - headChars);
  const omittedChars = originalChars - headChars - tailChars;

  const head = text.slice(0, headChars);
  const tail = tailChars > 0 ? text.slice(originalChars - tailChars) : "";
  const marker =
    `\n\n...[truncated ${omittedChars} chars; full output saved to ${artifactUri} ` +
    `(search via gatekeeper__search_artifact or GET ${artifactUri}/search?q=...)]...\n\n`;

  return {
    truncated: true,
    text: `${head}${marker}${tail}`,
    originalChars,
    keptChars: headChars + tailChars,
    omittedChars,
  };
}

/**
 * Local filesystem ArtifactStore partitioned by tenant directory, paired with
 * an automatic SQLite FTS5 line-level index for fast on-demand snippet recall.
 */
export class LocalFileArtifactStore implements ArtifactStore {
  private readonly baseDir: string;
  private ftsIndex: ArtifactFtsIndex | null = null;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  private getFtsIndex(): ArtifactFtsIndex {
    if (!this.ftsIndex) {
      this.ftsIndex = new ArtifactFtsIndex(path.join(this.baseDir, "fts-index.db"));
    }
    return this.ftsIndex;
  }

  async save(params: SaveArtifactParams): Promise<SaveArtifactResult> {
    const tenantSegment = assertSafeSegment(params.tenantId, "tenantId");
    const artifactId = assertSafeSegment(params.jobId, "jobId");

    const tenantDir = path.join(this.baseDir, tenantSegment);
    await mkdir(tenantDir, { recursive: true });

    const filePath = path.join(tenantDir, `${artifactId}.json`);
    const bytes = Buffer.byteLength(params.content, "utf8");
    await writeFile(filePath, params.content, "utf8");

    this.getFtsIndex().indexArtifact({
      tenantId: tenantSegment,
      artifactId,
      content: params.content,
    });

    return {
      artifactId,
      artifactUri: `/api/artifacts/${artifactId}`,
      bytes,
    };
  }

  async read(params: ReadArtifactParams): Promise<string | null> {
    let tenantSegment: string;
    let artifactId: string;
    try {
      tenantSegment = assertSafeSegment(params.tenantId, "tenantId");
      artifactId = assertSafeSegment(params.artifactId, "artifactId");
    } catch {
      return null;
    }

    const filePath = path.join(this.baseDir, tenantSegment, `${artifactId}.json`);
    try {
      return await readFile(filePath, "utf8");
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        return null;
      }
      throw err;
    }
  }

  async search(params: SearchArtifactParams): Promise<ArtifactSearchResult | null> {
    let tenantSegment: string;
    let artifactId: string;
    try {
      tenantSegment = assertSafeSegment(params.tenantId, "tenantId");
      artifactId = assertSafeSegment(params.artifactId, "artifactId");
    } catch {
      return null;
    }

    // Enforce tenant ownership: if the artifact file doesn't exist under this tenant, return null (404).
    const existing = await this.read({ tenantId: tenantSegment, artifactId });
    if (existing === null) {
      return null;
    }

    const index = this.getFtsIndex();
    let result = index.search({
      tenantId: tenantSegment,
      artifactId,
      query: params.query,
      limit: params.limit,
      contextLines: params.contextLines,
    });

    // Lazy backfill if an artifact existed on disk before FTS5 indexing was enabled
    if (result.totalLines === 0 && existing.length > 0) {
      index.indexArtifact({ tenantId: tenantSegment, artifactId, content: existing });
      result = index.search({
        tenantId: tenantSegment,
        artifactId,
        query: params.query,
        limit: params.limit,
        contextLines: params.contextLines,
      });
    }

    return result;
  }

  close(): void {
    this.ftsIndex?.close();
    this.ftsIndex = null;
  }
}
