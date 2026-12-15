import "dotenv/config";
import {
  parseUpstreamServers,
  type UpstreamServerConfig,
} from "./mcp/upstream-config.js";
import type { WebhookFormat } from "./outbox/webhook-formatters.js";

export type StorageMode = "mysql" | "sqlite";

export const DEV_DEFAULT_JWT_SECRET = "mcp-gatekeeper-dev-secret-change-in-prod-32b";
export const DEV_DEFAULT_TOKEN_ISSUE_API_KEY = "dev-bootstrap-key-change-me";

export interface AppConfig {
  port: number;
  host: string;
  storageMode: StorageMode;
  sqlitePath: string;
  mysql: {
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
    connectionLimit: number;
    allowPublicKeyRetrieval: boolean;
  };
  redisUrl: string;
  mcp: {
    /** Upstream MCP servers exposed read-only through the `/mcp` proxy. */
    upstreamServers: UpstreamServerConfig[];
    /** Inline wait budget before a tools/call turns into an async job id. */
    shortWaitMs: number;
    /** Job-status poll interval while waiting inline. */
    waitPollIntervalMs: number;
    /** SSE keep-alive comment interval for Streamable HTTP streams. */
    keepAliveMs: number;
    /** Upper bound for the `gatekeeper_job_wait` tool. */
    maxWaitMs: number;
    /** Allow registering private RFC1918 upstream HTTP URLs (metadata IPs are always blocked). */
    allowPrivateUpstreamUrls: boolean;
  };
  auth: {
    jwtSecret: string;
    jwtIssuer: string;
    accessTokenTtlSec: number;
    refreshTokenTtlSec: number;
    /**
     * Bootstrap credential required by `POST /api/auth/token` so that clients
     * cannot mint access tokens for arbitrary tenant ids (which would defeat
     * tenant isolation). Dev-only default; always override in production.
     */
    tokenIssueApiKey: string;
  };
  webhook: {
    approvalUrl: string | null;
    format: WebhookFormat;
    signingSecret: string | null;
    timeoutMs: number;
  };
  rateLimit: {
    capacity: number;
    refillPerSec: number;
    failOpen: boolean;
  };
  circuitBreaker: {
    failureThreshold: number;
    resetTimeoutMs: number;
  };
  artifact: {
    dir: string;
    maxInlineChars: number;
  };
  approval: {
    defaultTtlMs: number;
    expiryScanIntervalMs: number;
  };
  observability: {
    otlpEndpoint: string | null;
  };
}

function parseIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer for ${name}: ${raw}`);
  }
  return parsed;
}

function parseBoolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  throw new Error(`Invalid boolean for ${name}: ${raw}`);
}

function parseWebhookFormat(raw: string | undefined): WebhookFormat {
  const normalized = (raw || "generic").trim().toLowerCase();
  if (
    normalized === "generic" ||
    normalized === "slack" ||
    normalized === "feishu" ||
    normalized === "dingtalk"
  ) {
    return normalized;
  }
  throw new Error(
    `Invalid APPROVAL_WEBHOOK_FORMAT: ${normalized} (expected generic|slack|feishu|dingtalk)`,
  );
}

/**
 * Load runtime configuration from environment variables with local dev defaults.
 */
export function loadConfig(): AppConfig {
  const mysqlHost = process.env.MYSQL_HOST || "127.0.0.1";
  const isLocalMysql =
    mysqlHost === "127.0.0.1" || mysqlHost === "localhost" || mysqlHost === "::1";

  const rawStorageMode = (process.env.STORAGE_MODE || "mysql").trim().toLowerCase();
  if (rawStorageMode !== "mysql" && rawStorageMode !== "sqlite") {
    throw new Error(`Invalid STORAGE_MODE: ${rawStorageMode} (expected "mysql" or "sqlite")`);
  }

  const jwtSecret = process.env.JWT_SECRET || DEV_DEFAULT_JWT_SECRET;
  const tokenIssueApiKey =
    process.env.AUTH_TOKEN_ISSUE_API_KEY || DEV_DEFAULT_TOKEN_ISSUE_API_KEY;
  const isProduction = process.env.NODE_ENV?.trim().toLowerCase() === "production";
  const allowInsecureDefaults = parseBoolEnv("ALLOW_INSECURE_DEFAULTS", false);

  if (isProduction && !allowInsecureDefaults) {
    if (jwtSecret === DEV_DEFAULT_JWT_SECRET || jwtSecret.length < 32) {
      throw new Error(
        "Refusing to start in production with default or weak JWT_SECRET (must be >= 32 characters; set ALLOW_INSECURE_DEFAULTS=true to override)",
      );
    }
    if (tokenIssueApiKey === DEV_DEFAULT_TOKEN_ISSUE_API_KEY || tokenIssueApiKey.length < 16) {
      throw new Error(
        "Refusing to start in production with default or weak AUTH_TOKEN_ISSUE_API_KEY (must be >= 16 characters; set ALLOW_INSECURE_DEFAULTS=true to override)",
      );
    }
  }

  return {
    port: parseIntEnv("PORT", 3000),
    host: process.env.HOST || "127.0.0.1",
    storageMode: rawStorageMode,
    sqlitePath: process.env.SQLITE_PATH?.trim() || ".gatekeeper/gatekeeper.db",
    mysql: {
      host: mysqlHost,
      port: parseIntEnv("MYSQL_PORT", 3306),
      user: process.env.MYSQL_USER || "gatekeeper",
      password: process.env.MYSQL_PASSWORD || "gatekeeper_dev",
      database: process.env.MYSQL_DATABASE || "mcp_gatekeeper",
      connectionLimit: parseIntEnv("MYSQL_CONNECTION_LIMIT", 10),
      allowPublicKeyRetrieval: parseBoolEnv(
        "MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL",
        isLocalMysql,
      ),
    },
    redisUrl: process.env.REDIS_URL || "redis://127.0.0.1:6379",
    mcp: {
      upstreamServers: parseUpstreamServers(process.env.MCP_UPSTREAM_SERVERS),
      shortWaitMs: parseIntEnv("MCP_SHORT_WAIT_MS", 2_500),
      waitPollIntervalMs: parseIntEnv("MCP_WAIT_POLL_MS", 100),
      keepAliveMs: parseIntEnv("MCP_SSE_KEEPALIVE_MS", 15_000),
      maxWaitMs: parseIntEnv("MCP_MAX_WAIT_MS", 30_000),
      allowPrivateUpstreamUrls: parseBoolEnv("ALLOW_PRIVATE_UPSTREAM_URLS", false),
    },
    auth: {
      jwtSecret,
      jwtIssuer: process.env.JWT_ISSUER || "mcp-gatekeeper",
      accessTokenTtlSec: parseIntEnv("JWT_ACCESS_TTL_SEC", 900),
      refreshTokenTtlSec: parseIntEnv("JWT_REFRESH_TTL_SEC", 604_800),
      tokenIssueApiKey,
    },
    webhook: {
      approvalUrl: process.env.APPROVAL_WEBHOOK_URL?.trim() || null,
      format: parseWebhookFormat(process.env.APPROVAL_WEBHOOK_FORMAT),
      signingSecret: process.env.APPROVAL_WEBHOOK_SECRET?.trim() || null,
      timeoutMs: parseIntEnv("APPROVAL_WEBHOOK_TIMEOUT_MS", 5_000),
    },
    rateLimit: {
      capacity: parseIntEnv("RATE_LIMIT_CAPACITY", 60),
      refillPerSec: parseIntEnv("RATE_LIMIT_REFILL_PER_SEC", 10),
      failOpen: parseBoolEnv("RATE_LIMIT_FAIL_OPEN", true),
    },
    circuitBreaker: {
      failureThreshold: parseIntEnv("CB_FAILURE_THRESHOLD", 5),
      resetTimeoutMs: parseIntEnv("CB_RESET_TIMEOUT_MS", 30_000),
    },
    artifact: {
      dir: process.env.ARTIFACT_DIR?.trim() || ".artifacts",
      maxInlineChars: parseIntEnv("ARTIFACT_MAX_INLINE_CHARS", 4_000),
    },
    approval: {
      defaultTtlMs: parseIntEnv("APPROVAL_TTL_MS", 1_800_000),
      expiryScanIntervalMs: parseIntEnv("APPROVAL_EXPIRY_SCAN_INTERVAL_MS", 10_000),
    },
    observability: {
      otlpEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() || null,
    },
  };
}
