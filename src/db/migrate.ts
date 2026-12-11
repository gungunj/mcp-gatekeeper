import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { loadConfig, type AppConfig } from "../config.js";

const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../migrations",
);

/**
 * Apply pending SQL files in `migrations/` in lexical order.
 * Uses a dedicated connection with `multipleStatements: true` so the main app pool keeps it disabled.
 */
export async function runMigrations(mysqlConfig: AppConfig["mysql"]): Promise<string[]> {
  const conn = await mysql.createConnection({
    host: mysqlConfig.host,
    port: mysqlConfig.port,
    user: mysqlConfig.user,
    password: mysqlConfig.password,
    database: mysqlConfig.database,
    allowPublicKeyRetrieval: mysqlConfig.allowPublicKeyRetrieval,
    multipleStatements: true,
  });

  try {
    await conn.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(255) NOT NULL PRIMARY KEY,
        applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    const [rows] = await conn.query<mysql.RowDataPacket[]>(
      "SELECT version FROM schema_migrations",
    );
    const applied = new Set(rows.map((row) => String(row.version)));

    const files = (await readdir(MIGRATIONS_DIR))
      .filter((file) => file.endsWith(".sql"))
      .sort();

    const newlyApplied: string[] = [];
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      await conn.query(sql);
      await conn.query("INSERT INTO schema_migrations (version) VALUES (?)", [file]);
      newlyApplied.push(file);
    }

    return newlyApplied;
  } finally {
    await conn.end();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const config = loadConfig();
  runMigrations(config.mysql)
    .then((applied) => {
      if (applied.length === 0) {
        console.log("Database schema is up to date (0 new migrations).");
      } else {
        console.log(`Applied ${applied.length} migration(s): ${applied.join(", ")}`);
      }
    })
    .catch((err) => {
      console.error("Database migration failed:", err);
      process.exit(1);
    });
}
