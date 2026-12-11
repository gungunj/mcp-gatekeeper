import { createHash } from "node:crypto";

export interface JobHashInput {
  serverName: string;
  toolName: string;
  arguments: Record<string, unknown>;
  timeoutMs: number;
  maxAttempts: number;
  requireApproval: boolean;
  policyRule: string | null;
}

/**
 * Serialize a JSON-compatible value deterministically by sorting object keys recursively.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    const items = value.map((item) => (item === undefined ? "null" : canonicalizeJson(item)));
    return `[${items.join(",")}]`;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries: string[] = [];

  for (const key of keys) {
    const propValue = record[key];
    if (propValue === undefined) continue;
    entries.push(`${JSON.stringify(key)}:${canonicalizeJson(propValue)}`);
  }

  return `{${entries.join(",")}}`;
}

/**
 * Compute a deterministic 64-char hex SHA-256 digest for idempotency conflict detection.
 */
export function computeJobRequestHash(input: JobHashInput): string {
  const canonical = canonicalizeJson(input);
  return createHash("sha256").update(canonical).digest("hex");
}
