import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const ROOT_DIR = path.resolve(process.env.MCP_READONLY_ROOT || process.cwd());

const server = new Server(
  {
    name: "mcp-gatekeeper-readonly-upstream",
    version: "0.1.0",
  },
  {
    capabilities: {
      tools: {},
    },
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "system_info",
      description: "Return basic read-only runtime information from the upstream MCP server.",
      inputSchema: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "echo_delayed",
      description: "Echo a message back after an optional delay (useful for slow-tool testing).",
      inputSchema: {
        type: "object",
        properties: {
          message: { type: "string" },
          delayMs: { type: "number", minimum: 0, maximum: 5000 },
        },
        required: ["message"],
      },
    },
    {
      name: "read_workspace_file",
      description: "Read a UTF-8 text file inside the configured read-only workspace root.",
      inputSchema: {
        type: "object",
        properties: {
          relativePath: { type: "string" },
        },
        required: ["relativePath"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: rawArgs } = request.params;
  const args = (rawArgs ?? {}) as Record<string, unknown>;

  if (name === "system_info") {
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            server: "mcp-gatekeeper-readonly-upstream",
            nodeVersion: process.version,
            platform: process.platform,
            rootDir: ROOT_DIR,
          }),
        },
      ],
    };
  }

  if (name === "echo_delayed") {
    const message = typeof args.message === "string" ? args.message : "";
    const delayMs =
      typeof args.delayMs === "number" && Number.isFinite(args.delayMs)
        ? Math.min(5000, Math.max(0, args.delayMs))
        : 0;

    if (delayMs > 0) {
      await delay(delayMs);
    }

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ message, delayMs }),
        },
      ],
    };
  }

  if (name === "read_workspace_file") {
    const relativePath = typeof args.relativePath === "string" ? args.relativePath.trim() : "";
    if (!relativePath) {
      return {
        isError: true,
        content: [{ type: "text", text: "relativePath is required" }],
      };
    }

    const resolved = path.resolve(ROOT_DIR, relativePath);
    const rel = path.relative(ROOT_DIR, resolved);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      return {
        isError: true,
        content: [{ type: "text", text: `Path traversal denied: ${relativePath}` }],
      };
    }

    try {
      const content = await readFile(resolved, "utf8");
      return {
        content: [{ type: "text", text: content }],
      };
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: err instanceof Error ? err.message : String(err),
          },
        ],
      };
    }
  }

  return {
    isError: true,
    content: [{ type: "text", text: `Unknown tool: ${name}` }],
  };
});

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Read-only MCP server failed:", err);
  process.exit(1);
});
