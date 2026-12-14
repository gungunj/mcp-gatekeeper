import { scrubTextDlp } from "../security/dlp.js";
import type { FlightRecording } from "./store.js";

export type ExportFormat = "md" | "json";

/**
 * Export a Flight Recording as a sanitized, shareable Markdown bug report or JSON bundle.
 * Always runs a final DLP scrub pass so credentials can never leak into issue trackers.
 */
export function exportRecording(rec: FlightRecording, format: ExportFormat = "md"): string {
  if (format === "json") {
    const raw = JSON.stringify(
      {
        schema: "mcp-gatekeeper.flight-recording.v1",
        exportedAt: new Date().toISOString(),
        recording: rec,
      },
      null,
      2,
    );
    return scrubTextDlp(raw).text;
  }

  const cmdLine = [rec.command, ...rec.args].join(" ");
  const lines = [
    `# MCP Flight Recording — \`${rec.serverName}__${rec.toolName}\``,
    "",
    "| Field | Value |",
    "| :--- | :--- |",
    `| **Recording ID** | \`${rec.id}\` |`,
    `| **Server / Tool** | \`${rec.serverName}\` / \`${rec.toolName}\` |`,
    `| **Status** | \`${rec.status}\` |`,
    `| **Duration** | ${rec.durationMs} ms |`,
    `| **Est. Tokens** | ~${rec.estTokens} (saved chars: ${rec.savedChars}) |`,
    `| **DLP Redactions** | ${rec.dlpRedactions} |`,
    `| **Loop Warning** | ${rec.loopWarning ? "YES" : "no"} |`,
    `| **Timestamp** | ${rec.createdAt} |`,
    "",
    "## Repro Command",
    "```bash",
    `mcp-gatekeeper replay ${rec.id.slice(0, 8)}`,
    `# Wrapped server: ${cmdLine}`,
    "```",
    "",
    "## Arguments (DLP-Sanitized)",
    "```json",
    JSON.stringify(rec.arguments, null, 2),
    "```",
  ];

  if (rec.errorMessage) {
    lines.push("", "## Error", "```text", rec.errorMessage, "```");
  }

  lines.push(
    "",
    "## Response (DLP-Sanitized)",
    "```json",
    JSON.stringify(rec.response ?? null, null, 2),
    "```",
    "",
  );

  return scrubTextDlp(lines.join("\n")).text;
}
