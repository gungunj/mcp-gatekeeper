import mysql from "mysql2/promise";
import type { AppConfig } from "../config.js";

export interface DependencyCheckResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

/**
 * Create a bounded MySQL connection pool for the gateway and worker runtime.
 */
export function createMysqlPool(config: AppConfig["mysql"]): mysql.Pool {
  return mysql.createPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    connectionLimit: config.connectionLimit,
    allowPublicKeyRetrieval: config.allowPublicKeyRetrieval,
    waitForConnections: true,
    queueLimit: 50,
    connectTimeout: 5000,
  });
}

/**
 * Probe MySQL connectivity via a lightweight SELECT 1 query.
 */
export async function pingMysql(pool: mysql.Pool): Promise<DependencyCheckResult> {
  const startedAt = performance.now();
  try {
    await pool.query("SELECT 1");
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - startedAt),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - startedAt),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
