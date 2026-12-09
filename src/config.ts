import "dotenv/config";

export interface AppConfig {
  port: number;
  host: string;
  mysql: {
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
    connectionLimit: number;
  };
  redisUrl: string;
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

/**
 * Load runtime configuration from environment variables with local dev defaults.
 */
export function loadConfig(): AppConfig {
  return {
    port: parseIntEnv("PORT", 3000),
    host: process.env.HOST || "127.0.0.1",
    mysql: {
      host: process.env.MYSQL_HOST || "127.0.0.1",
      port: parseIntEnv("MYSQL_PORT", 3306),
      user: process.env.MYSQL_USER || "gatekeeper",
      password: process.env.MYSQL_PASSWORD || "gatekeeper_dev",
      database: process.env.MYSQL_DATABASE || "mcp_gatekeeper",
      connectionLimit: parseIntEnv("MYSQL_CONNECTION_LIMIT", 10),
    },
    redisUrl: process.env.REDIS_URL || "redis://127.0.0.1:6379",
  };
}
