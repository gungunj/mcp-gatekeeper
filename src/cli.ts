#!/usr/bin/env node
import { runInit } from "./cli/init.js";
import { startGateway } from "./index.js";

function readFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function printHelp(): void {
  console.log(
    `MCP-Gatekeeper — The runtime firewall for MCP\n\n` +
      `Usage:\n` +
      `  mcp-gatekeeper [start] [--mysql]          Start gateway (defaults to zero-config SQLite mode)\n` +
      `  mcp-gatekeeper init [options]             Scan mcp.json, back it up, and wrap upstreams\n\n` +
      `Init options:\n` +
      `  --config <path>     Path to Claude Code / Cursor mcp.json\n` +
      `  --out <path>        Upstreams output file (default: .gatekeeper/upstreams.json)\n` +
      `  --url <url>         Gateway MCP URL (default: http://127.0.0.1:3000/mcp)\n` +
      `  --dry-run           Preview discovered servers without modifying any file\n` +
      `  --keep-originals    Keep original mcpServers entries alongside mcp-gatekeeper\n`,
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const subcommand = args[0];

  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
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
