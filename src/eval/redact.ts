import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

const SENSITIVE_KEY_PATTERN =
  /^(password|passwd|secret|token|access_token|refresh_token|authorization|api_?key|cookie|set-cookie|credential|private_?key)$/i;

const SENSITIVE_VALUE_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, replacement: "Bearer [REDACTED]" },
  { pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replacement: "[REDACTED_JWT]" },
  { pattern: /\b(sk|pk|ghp|gho|xoxb|xoxp)-[A-Za-z0-9_-]{12,}\b/g, replacement: "$1-[REDACTED]" },
  { pattern: /((?:mysql|postgres|postgresql|redis|mongodb):\/\/[^:\s/]+:)[^@\s/]+(@)/gi, replacement: "$1[REDACTED]$2" },
];

export function redactString(input: string): string {
  let out = input;
  for (const { pattern, replacement } of SENSITIVE_VALUE_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * Recursively redact sensitive keys and credential patterns before recording traffic samples.
 */
export function redactSensitiveData(value: unknown): unknown {
  if (typeof value === "string") {
    return redactString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitiveData(v);
      }
    }
    return out;
  }
  return value;
}

export interface RecordedTrafficSample {
  timestamp: string;
  tenantId: string;
  serverName: string;
  toolName: string;
  arguments: Record<string, unknown>;
  status: string;
  originalChars: number;
  inlineChars: number;
  truncated: boolean;
  latencyMs: number;
}

/**
 * Appends redacted MCP traffic samples to a JSONL file for offline replay evaluation.
 */
export class JsonlTrafficRecorder {
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
  }

  async record(sample: RecordedTrafficSample): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const sanitized = {
      ...sample,
      arguments: redactSensitiveData(sample.arguments),
    };
    await appendFile(this.filePath, `${JSON.stringify(sanitized)}\n`, "utf8");
  }
}
