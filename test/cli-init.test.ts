import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GATEKEEPER_SERVER_KEY, loadUpstreamsFile, runInit } from "../src/cli/init.js";

test("mcp-gatekeeper init supports dry-run, backs up mcp.json, exports upstreams, and is idempotent", async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "mcp-gatekeeper-init-"));
  const configPath = path.join(tmpDir, "mcp.json");
  const outPath = path.join(tmpDir, "upstreams.json");

  t.after(() => rm(tmpDir, { recursive: true, force: true }));

  const originalConfig = {
    mcpServers: {
      filesystem: {
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
        env: { NODE_ENV: "production" },
      },
      "remote-docs": {
        url: "https://mcp.example.com/mcp",
        headers: { "X-Custom": "1" },
      },
    },
    unrelatedKey: true,
  };
  await writeFile(configPath, `${JSON.stringify(originalConfig, null, 2)}\n`, "utf8");

  // 1. Dry-run previews servers without touching disk
  const preview = await runInit({ configPath, outPath, dryRun: true });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.backupPath, null);
  assert.equal(preview.importedServers.length, 2);
  assert.deepEqual(await loadUpstreamsFile(outPath), []);

  // 2. Real init backs up original, writes upstreams.json, and rewrites mcp.json cleanly
  const applied = await runInit({
    configPath,
    outPath,
    gatewayUrl: "http://127.0.0.1:3000/mcp",
  });
  assert.equal(applied.dryRun, false);
  assert.ok(applied.backupPath !== null);
  assert.equal(applied.importedServers.length, 2);

  // Backup matches original exactly
  const backupRaw = JSON.parse(await readFile(applied.backupPath, "utf8"));
  assert.deepEqual(backupRaw, originalConfig);

  // Exported upstreams load back with both stdio and streamable-http transports
  const loaded = await loadUpstreamsFile(outPath);
  assert.equal(loaded.length, 2);
  const fsServer = loaded.find((s) => s.name === "filesystem");
  const remoteServer = loaded.find((s) => s.name === "remote-docs");
  assert.equal(fsServer?.transport, "stdio");
  assert.equal(remoteServer?.transport, "streamable-http");

  // Updated mcp.json routes through mcp-gatekeeper and preserves unrelated keys
  const rewritten = JSON.parse(await readFile(configPath, "utf8")) as {
    mcpServers: Record<string, { url?: string }>;
    unrelatedKey: boolean;
  };
  assert.equal(rewritten.unrelatedKey, true);
  assert.deepEqual(Object.keys(rewritten.mcpServers), [GATEKEEPER_SERVER_KEY]);
  assert.equal(rewritten.mcpServers[GATEKEEPER_SERVER_KEY]?.url, "http://127.0.0.1:3000/mcp");

  // 3. Second run is idempotent: skips mcp-gatekeeper and creates no new backup
  const secondRun = await runInit({ configPath, outPath });
  assert.equal(secondRun.importedServers.length, 0);
  assert.equal(secondRun.backupPath, null);
  assert.deepEqual(secondRun.skippedServers, [GATEKEEPER_SERVER_KEY]);
});
