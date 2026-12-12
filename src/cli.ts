#!/usr/bin/env node
import { startGateway } from "./index.js";

// Zero-config CLI defaults to built-in SQLite mode unless user explicitly opts into MySQL.
if (!process.env.STORAGE_MODE && !process.argv.includes("--mysql")) {
  process.env.STORAGE_MODE = "sqlite";
}

startGateway().catch((err) => {
  console.error("Failed to start MCP-Gatekeeper:", err);
  process.exit(1);
});
