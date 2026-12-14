#!/usr/bin/env node
import { formatDoctorReport, runDoctor } from "./cli/doctor.js";
import { runInit } from "./cli/init.js";
import { startGateway } from "./index.js";
import { exportRecording } from "./recorder/export.js";
import { replayRecording } from "./recorder/replay.js";
import {
  DEFAULT_FLIGHT_DB_PATH,
  FlightRecorderStore,
  type RecordingStatus,
} from "./recorder/store.js";
import { StdioFlightProxy } from "./recorder/wrap.js";

function readFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function readIntFlag(args: string[], flag: string): number | undefined {
  const raw = readFlagValue(args, flag);
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer for ${flag}: ${raw}`);
  }
  return parsed;
}

function printHelp(): void {
  console.log(
    `MCP-Gatekeeper — MCP Flight Recorder & Runtime Firewall\n\n` +
      `Usage:\n` +
      `  mcp-gatekeeper doctor [--config <path>] [--live]  Audit mcp.json security & Context Token Tax\n` +
      `  mcp-gatekeeper wrap [opts] -- <cmd> [args]        Wrap any stdio MCP server & record every call\n` +
      `  mcp-gatekeeper top [--db <path>]                  Live terminal monitor (htop for MCP)\n` +
      `  mcp-gatekeeper logs [opts]                        List recorded MCP calls from Flight Recorder\n` +
      `  mcp-gatekeeper replay <id> [--args '{}']          Replay a recorded call (optionally editing args)\n` +
      `  mcp-gatekeeper export <id> [--format md]          Export a DLP-sanitized bug report (md|json)\n` +
      `  mcp-gatekeeper ui [--port 3000]                   Launch local Flight Recorder & Firewall console\n` +
      `  mcp-gatekeeper [start] [--mysql]                  Start full gateway (defaults to SQLite mode)\n` +
      `  mcp-gatekeeper init [opts]                        Scan mcp.json, back it up, and wrap upstreams\n\n` +
      `Wrap options:\n` +
      `  --name <server>       Logical server name in recordings\n` +
      `  --db <path>           Flight Recorder SQLite path (default: ${DEFAULT_FLIGHT_DB_PATH})\n` +
      `  --compact             Collapse tools/list into 2 Meta-Tools (saves up to 95% schema tokens)\n` +
      `  --truncate <chars>    Opt-in 60/40 truncation for oversized tool outputs\n` +
      `  --guard               Opt-in SSRF/RCE hard block before forwarding to child\n` +
      `  --loop-limit <n>      Opt-in hard brake after N identical consecutive calls\n`,
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const subcommand = args[0];

  if (!subcommand || args.includes("--help") || args.includes("-h")) {
    if (subcommand === "doctor") {
    const report = await runDoctor({
      configPath: readFlagValue(args, "--config"),
      live: args.includes("--live"),
    });
    if (args.includes("--json")) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatDoctorReport(report));
    }
    return;
  }

  if (subcommand === "top") {
    const dbPath =
      readFlagValue(args, "--db") || process.env.FLIGHT_DB_PATH || DEFAULT_FLIGHT_DB_PATH;
    const intervalMs = Math.max(300, readIntFlag(args, "--interval") ?? 1000);
    const store = new FlightRecorderStore(dbPath);
    const render = () => {
      const stats = store.getStats();
      const recent = store.list({ limit: 12 });
      process.stdout.write("\x1Bc");
      console.log(
        `MCP-Gatekeeper TOP (${dbPath})  ·  Press Ctrl+C to exit\n` +
          `Calls: ${stats.totalCalls} | Errors: ${stats.errorCount} | Blocked: ${stats.blockedCount} | ` +
          `Avg: ${stats.avgDurationMs}ms | Est Tokens: ~${stats.totalEstTokens} (Saved ~${stats.estSavedTokens}) | DLP: ${stats.totalDlpRedactions}\n`,
      );
      if (recent.length === 0) {
        console.log("Waiting for MCP traffic... Wrap a server with: mcp-gatekeeper wrap -- <cmd>");
        return;
      }
      console.log("ID        STATUS         LATENCY   TOKENS   SERVER__TOOL");
      console.log("-".repeat(76));
      for (const r of recent) {
        console.log(
          `${r.id.slice(0, 8)}  ${r.status.padEnd(13)}  ${String(r.durationMs + "ms").padStart(7)}  ` +
            `~${String(r.estTokens).padStart(6)}   ${r.serverName}__${r.toolName}` +
            (r.loopWarning ? " [LOOP]" : ""),
        );
      }
    };
    render();
    const timer = setInterval(render, intervalMs);
    await new Promise<void>((resolve) => {
      const stop = () => {
        clearInterval(timer);
        store.close();
        resolve();
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    });
    return;
  }

  if (subcommand === "wrap") {
      // Allow child command's own --help after `--`
      const sep = args.indexOf("--");
      if (sep === -1 || args.indexOf("--help") < sep) {
        printHelp();
        return;
      }
    } else if (args.includes("--help") || args.includes("-h")) {
      printHelp();
      return;
    }
  }

  if (subcommand === "doctor") {
    const report = await runDoctor({
      configPath: readFlagValue(args, "--config"),
      live: args.includes("--live"),
    });
    if (args.includes("--json")) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatDoctorReport(report));
    }
    return;
  }

  if (subcommand === "top") {
    const dbPath =
      readFlagValue(args, "--db") || process.env.FLIGHT_DB_PATH || DEFAULT_FLIGHT_DB_PATH;
    const intervalMs = Math.max(300, readIntFlag(args, "--interval") ?? 1000);
    const store = new FlightRecorderStore(dbPath);
    const render = () => {
      const stats = store.getStats();
      const recent = store.list({ limit: 12 });
      process.stdout.write("\x1Bc");
      console.log(
        `MCP-Gatekeeper TOP (${dbPath})  ·  Press Ctrl+C to exit\n` +
          `Calls: ${stats.totalCalls} | Errors: ${stats.errorCount} | Blocked: ${stats.blockedCount} | ` +
          `Avg: ${stats.avgDurationMs}ms | Est Tokens: ~${stats.totalEstTokens} (Saved ~${stats.estSavedTokens}) | DLP: ${stats.totalDlpRedactions}\n`,
      );
      if (recent.length === 0) {
        console.log("Waiting for MCP traffic... Wrap a server with: mcp-gatekeeper wrap -- <cmd>");
        return;
      }
      console.log("ID        STATUS         LATENCY   TOKENS   SERVER__TOOL");
      console.log("-".repeat(76));
      for (const r of recent) {
        console.log(
          `${r.id.slice(0, 8)}  ${r.status.padEnd(13)}  ${String(r.durationMs + "ms").padStart(7)}  ` +
            `~${String(r.estTokens).padStart(6)}   ${r.serverName}__${r.toolName}` +
            (r.loopWarning ? " [LOOP]" : ""),
        );
      }
    };
    render();
    const timer = setInterval(render, intervalMs);
    await new Promise<void>((resolve) => {
      const stop = () => {
        clearInterval(timer);
        store.close();
        resolve();
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    });
    return;
  }

  if (subcommand === "wrap") {
    const sep = args.indexOf("--");
    if (sep === -1 || sep === args.length - 1) {
      throw new Error(
        `Usage: mcp-gatekeeper wrap [--name <name>] [--truncate <chars>] [--guard] -- <command> [args...]`,
      );
    }
    const wrapFlags = args.slice(1, sep);
    const childCmd = args[sep + 1]!;
    const childArgs = args.slice(sep + 2);

    const proxy = new StdioFlightProxy({
      serverName: readFlagValue(wrapFlags, "--name"),
      command: childCmd,
      args: childArgs,
      dbPath: readFlagValue(wrapFlags, "--db") || process.env.FLIGHT_DB_PATH || DEFAULT_FLIGHT_DB_PATH,
      compact: wrapFlags.includes("--compact"),
      truncateChars: readIntFlag(wrapFlags, "--truncate") ?? null,
      guard: wrapFlags.includes("--guard"),
      loopLimit: readIntFlag(wrapFlags, "--loop-limit") ?? null,
    });

    process.on("SIGINT", () => proxy.stop());
    process.on("SIGTERM", () => proxy.stop());

    const exitCode = await proxy.start();
    process.exit(exitCode);
  }

  if (subcommand === "logs") {
    const dbPath =
      readFlagValue(args, "--db") || process.env.FLIGHT_DB_PATH || DEFAULT_FLIGHT_DB_PATH;
    const store = new FlightRecorderStore(dbPath);
    try {
      const records = store.list({
        serverName: readFlagValue(args, "--server"),
        toolName: readFlagValue(args, "--tool"),
        status: readFlagValue(args, "--status") as RecordingStatus | undefined,
        search: readFlagValue(args, "--search"),
        limit: readIntFlag(args, "--limit") ?? 25,
      });

      if (args.includes("--json")) {
        console.log(JSON.stringify(records, null, 2));
        return;
      }

      const stats = store.getStats();
      console.log(
        `MCP Flight Recorder (${dbPath}) — ${stats.totalCalls} calls | ` +
          `${stats.errorCount} errors | ${stats.blockedCount} blocked | ~${stats.totalEstTokens} tokens (saved ~${stats.estSavedTokens})\n`,
      );
      if (records.length === 0) {
        console.log("No recordings yet. Wrap an MCP server with: mcp-gatekeeper wrap -- <cmd>");
        return;
      }
      for (const r of records) {
        const flags = [
          r.loopWarning ? "LOOP" : "",
          r.savedChars > 0 ? `-${r.savedChars}c` : "",
          r.dlpRedactions > 0 ? `DLP:${r.dlpRedactions}` : "",
          r.replayOfId ? "REPLAY" : "",
        ]
          .filter(Boolean)
          .join(" ");
        console.log(
          `${r.id.slice(0, 8)}  ${r.status.padEnd(13)}  ${String(r.durationMs + "ms").padStart(6)}  ` +
            `~${String(r.estTokens).padStart(5)}tok  ${r.serverName}__${r.toolName}` +
            (flags ? `  [${flags}]` : ""),
        );
      }
    } finally {
      store.close();
    }
    return;
  }

  if (subcommand === "replay") {
    const targetId = args[1];
    if (!targetId) {
      throw new Error("Usage: mcp-gatekeeper replay <recording-id> [--args '{\"key\":\"val\"}']");
    }
    const dbPath =
      readFlagValue(args, "--db") || process.env.FLIGHT_DB_PATH || DEFAULT_FLIGHT_DB_PATH;
    const rawArgs = readFlagValue(args, "--args");
    const overrideArgs = rawArgs ? (JSON.parse(rawArgs) as Record<string, unknown>) : undefined;

    const store = new FlightRecorderStore(dbPath);
    try {
      const result = await replayRecording(store, targetId, { overrideArgs });
      console.log(
        `Replayed ${result.original.id.slice(0, 8)} -> ${result.replayed.id.slice(0, 8)} ` +
          `(${result.replayed.status}, ${result.replayed.durationMs}ms, changed=${result.changed})`,
      );
      console.log(JSON.stringify(result.replayed.response ?? result.replayed.errorMessage, null, 2));
    } finally {
      store.close();
    }
    return;
  }

  if (subcommand === "export") {
    const targetId = args[1];
    if (!targetId) {
      throw new Error("Usage: mcp-gatekeeper export <recording-id> [--format md|json]");
    }
    const dbPath =
      readFlagValue(args, "--db") || process.env.FLIGHT_DB_PATH || DEFAULT_FLIGHT_DB_PATH;
    const format = (readFlagValue(args, "--format") || "md").toLowerCase() === "json" ? "json" : "md";

    const store = new FlightRecorderStore(dbPath);
    try {
      const rec = store.getById(targetId);
      if (!rec) {
        throw new Error(`Flight recording "${targetId}" not found in ${dbPath}`);
      }
      console.log(exportRecording(rec, format));
    } finally {
      store.close();
    }
    return;
  }

  if (subcommand === "init") {
    const result = await runInit({
      configPath: readFlagValue(args, "--config"),
      outPath: readFlagValue(args, "--out"),
      gatewayUrl: readFlagValue(args, "--url"),
      dryRun: args.includes("--dry-run"),
      keepOriginals: args.includes("--keep-originals"),
    });

    if (result.dryRun) {
      console.log(`[dry-run] Scanned ${result.configPath}`);
      console.log(
        `  Would import (${result.importedServers.length}): ${
          result.importedServers.map((s) => `${s.name} (${s.transport})`).join(", ") || "none"
        }`,
      );
      return;
    }

    if (result.importedServers.length === 0) {
      console.log(`No new upstream MCP servers to import from ${result.configPath}.`);
      return;
    }

    console.log(
      `MCP-Gatekeeper init complete!\n` +
        `  Imported  : ${result.importedServers.map((s) => `${s.name} (${s.transport})`).join(", ")}\n` +
        `  Upstreams : ${result.outPath}\n` +
        `  Backup    : ${result.backupPath}\n` +
        `  Updated   : ${result.configPath}\n\n` +
        `Next: run "mcp-gatekeeper" (or "pnpm run start:lite") to start the firewall.\n`,
    );
    return;
  }

  if (subcommand === "ui") {
    const port = readFlagValue(args, "--port");
    if (port) process.env.PORT = port;
    const dbPath = readFlagValue(args, "--db");
    if (dbPath) process.env.FLIGHT_DB_PATH = dbPath;
    process.env.STORAGE_MODE = "sqlite";
    await startGateway();
    return;
  }

  // Zero-config CLI defaults to built-in SQLite mode unless user explicitly opts into MySQL.
  if (!process.env.STORAGE_MODE && !args.includes("--mysql")) {
    process.env.STORAGE_MODE = "sqlite";
  }

  await startGateway();
}

main().catch((err) => {
  console.error("MCP-Gatekeeper error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
