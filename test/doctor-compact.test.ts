import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { formatDoctorReport, runDoctor } from "../src/cli/doctor.js";
import { createBuiltinReadonlyServerConfig } from "../src/mcp/upstream.js";
import { FlightRecorderStore } from "../src/recorder/store.js";
import { StdioFlightProxy } from "../src/recorder/wrap.js";

function createRpcHarness(output: PassThrough) {
  let buffer = "";
  const waiters = new Map<number, (msg: Record<string, unknown>) => void>();

  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    buffer += chunk;
    let idx = buffer.indexOf("\n");
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) {
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          if (typeof parsed.id === "number" && waiters.has(parsed.id)) {
            const resolve = waiters.get(parsed.id)!;
            waiters.delete(parsed.id);
            resolve(parsed);
          }
        } catch {
          // ignore non-json
        }
      }
      idx = buffer.indexOf("\n");
    }
  });

  return {
    send(input: PassThrough, msg: Record<string, unknown>): Promise<Record<string, unknown>> {
      const id = msg.id as number;
      const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(id);
          reject(new Error(`Timeout waiting for JSON-RPC id=${id}`));
        }, 10_000);
        waiters.set(id, (res) => {
          clearTimeout(timer);
          resolve(res);
        });
      });
      input.write(`${JSON.stringify(msg)}\n`);
      return promise;
    },
  };
}

test("mcp-gatekeeper doctor detects plaintext secrets, unpinned npx, HTTP URLs, and Context Token Tax", async (t) => {
  const cfgPath = path.join(os.tmpdir(), `mcp-doctor-${randomUUID().slice(0, 8)}.json`);
  t.after(() => rmSync(cfgPath, { force: true }));

  const builtin = createBuiltinReadonlyServerConfig("readonly-local");
  writeFileSync(
    cfgPath,
    JSON.stringify({
      mcpServers: {
        "risky-npx": {
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-github@latest"],
          env: {
            GITHUB_TOKEN: "ghp_1234567890abcdefghijklmnopqrstuv1234",
          },
        },
        "remote-http": {
          url: "http://mcp.internal.example.com/mcp",
        },
        "live-local": {
          command: builtin.command,
          args: builtin.args,
        },
      },
    }),
    "utf8",
  );

  // 1. Static audit (instant)
  const report = await runDoctor({ configPath: cfgPath, live: false });
  assert.equal(report.serverCount, 3);
  assert.equal(report.wrappedCount, 0);
  assert.ok(report.score < 70);
  assert.ok(report.estTokenSavingsPct > 80);

  const codes = report.findings.map((f) => f.code);
  assert.ok(codes.includes("PLAINTEXT_SECRET"));
  assert.ok(codes.includes("UNPINNED_NPX"));
  assert.ok(codes.includes("INSECURE_HTTP"));
  assert.ok(codes.includes("CONTEXT_TOKEN_TAX"));

  const rendered = formatDoctorReport(report);
  assert.match(rendered, /MCP-Gatekeeper Doctor/);
  assert.match(rendered, /Context Tax/);
  assert.match(rendered, /--compact/);
});

test("StdioFlightProxy --compact collapses tools/list into 2 Meta-Tools, discovers matching schemas, and invokes real tool", async (t) => {
  const dbPath = path.join(os.tmpdir(), `mcp-compact-${randomUUID().slice(0, 8)}.db`);
  t.after(() => {
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  });

  const builtin = createBuiltinReadonlyServerConfig("readonly-local");
  const hostInput = new PassThrough();
  const hostOutput = new PassThrough();
  const diagOutput = new PassThrough();

  const proxy = new StdioFlightProxy({
    serverName: "readonly-local",
    command: builtin.command,
    args: builtin.args ?? [],
    dbPath,
    compact: true,
    hostInput,
    hostOutput,
    diagnosticOutput: diagOutput,
  });

  const exitPromise = proxy.start();
  t.after(async () => {
    hostInput.end();
    proxy.stop();
    await exitPromise.catch(() => {});
  });

  const rpc = createRpcHarness(hostOutput);

  // 1. Initialize
  await rpc.send(hostInput, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "compact-test", version: "1.0.0" },
    },
  });

  // 2. tools/list returns ONLY 2 Meta-Tools instead of all upstream tools
  const listRes = await rpc.send(hostInput, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
    params: {},
  });
  const tools = (listRes.result as { tools: Array<{ name: string }> }).tools;
  assert.equal(tools.length, 2);
  assert.deepEqual(
    tools.map((t) => t.name),
    ["gatekeeper_discover_tools", "gatekeeper_invoke_tool"],
  );

  // 3. Discover matching tool schema on demand
  const discRes = await rpc.send(hostInput, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "gatekeeper_discover_tools",
      arguments: { query: "echo", limit: 3 },
    },
  });
  const discText = (discRes.result as { content: Array<{ text: string }> }).content[0]!.text;
  const discParsed = JSON.parse(discText) as {
    totalAvailableTools: number;
    matchedCount: number;
    tools: Array<{ name: string }>;
  };
  assert.equal(discParsed.totalAvailableTools, 3);
  assert.equal(discParsed.matchedCount, 1);
  assert.equal(discParsed.tools[0]!.name, "echo_delayed");

  // 4. Invoke real tool via gatekeeper_invoke_tool & verify Flight Recorder logged the REAL tool name
  const callRes = await rpc.send(hostInput, {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: {
      name: "gatekeeper_invoke_tool",
      arguments: {
        name: "echo_delayed",
        arguments: { message: "compact-works", delayMs: 5 },
      },
    },
  });
  assert.match(JSON.stringify(callRes.result), /compact-works/);

  hostInput.end();
  proxy.stop();
  await exitPromise;

  const store = new FlightRecorderStore(dbPath);
  t.after(() => store.close());
  const recordings = store.list({ limit: 10 });
  assert.equal(recordings.length, 1);
  assert.equal(recordings[0]!.toolName, "echo_delayed");
  assert.equal(recordings[0]!.status, "OK");
});
