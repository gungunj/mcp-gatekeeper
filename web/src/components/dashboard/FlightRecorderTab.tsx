"use client";

import React, { useRef, useState } from "react";
import { Braces, Copy, Play, RotateCcw, Search, X } from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  CodeBlock,
  CopyableId,
  EmptyRow,
  Input,
  Select,
  StatusBadge,
  TableShell,
  Td,
  Textarea,
  Th,
} from "@/components/ui/primitives";
import { apiRequest, type RecordingRecord, type RecordingStats } from "@/lib/api";

interface Props {
  token: string;
  recordings: RecordingRecord[];
  stats: RecordingStats | null;
  search: string;
  statusFilter: string;
  onSearchChange: (v: string) => void;
  onStatusFilterChange: (v: string) => void;
  onReload: (override?: { search?: string; status?: string }) => Promise<void>;
  onCopy: (text: string, label?: string) => void;
  onToast: (message: string, kind?: "info" | "ok" | "warn" | "err") => void;
}

export function FlightRecorderTab({
  token,
  recordings,
  stats,
  search,
  statusFilter,
  onSearchChange,
  onStatusFilterChange,
  onReload,
  onCopy,
  onToast,
}: Props) {
  const [activeRec, setActiveRec] = useState<RecordingRecord | null>(null);
  const [argsEditor, setArgsEditor] = useState("{}");
  const [respOutput, setRespOutput] = useState("{}");
  const [replaying, setReplaying] = useState(false);
  const inspectorRef = useRef<HTMLDivElement | null>(null);

  function openInspector(rec: RecordingRecord) {
    setActiveRec(rec);
    setArgsEditor(JSON.stringify(rec.arguments || {}, null, 2));
    setRespOutput(JSON.stringify(rec.response ?? { error: rec.errorMessage }, null, 2));
    setTimeout(() => inspectorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 50);
  }

  function formatArgs() {
    try {
      setArgsEditor(JSON.stringify(JSON.parse(argsEditor || "{}"), null, 2));
      onToast("Formatted JSON", "ok");
    } catch (err) {
      onToast(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`, "err");
    }
  }

  async function replay() {
    if (!activeRec) return;
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(argsEditor || "{}") as Record<string, unknown>;
    } catch (err) {
      onToast(`Invalid JSON arguments: ${err instanceof Error ? err.message : String(err)}`, "err");
      return;
    }
    setReplaying(true);
    try {
      const res = await apiRequest<{
        changed: boolean;
        replayed: RecordingRecord;
      }>(`/api/recordings/${encodeURIComponent(activeRec.id)}/replay`, token, {
        method: "POST",
        body: JSON.stringify({ arguments: parsed }),
      });
      setRespOutput(
        `// Replayed -> ${res.replayed.id.slice(0, 8)} (${res.replayed.status}, ${res.replayed.durationMs}ms, changed=${res.changed})\n` +
          JSON.stringify(res.replayed.response ?? { error: res.replayed.errorMessage }, null, 2),
      );
      onToast(`Replayed (${res.replayed.status}, ${res.replayed.durationMs}ms)`, "ok");
      await onReload();
    } catch (err) {
      onToast(`Replay failed: ${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      setReplaying(false);
    }
  }

  async function copyMarkdown() {
    if (!activeRec) return;
    try {
      const res = await fetch(
        `/api/recordings/${encodeURIComponent(activeRec.id)}/export?format=md`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      const md = await res.text();
      setRespOutput(md);
      onCopy(md, "sanitized Markdown");
    } catch (err) {
      onToast(`Export failed: ${err instanceof Error ? err.message : String(err)}`, "err");
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>
            MCP Flight Recorder
            <span className="text-xs font-normal text-[var(--muted)]">
              (Live timeline from <code className="font-mono">mcp-gatekeeper wrap</code>)
            </span>
          </CardTitle>
        </CardHeader>

        <div className="mb-3.5 flex flex-wrap gap-2">
          {!stats ? (
            <span className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--muted)]">
              Connect to load recordings
            </span>
          ) : (
            <>
              <StatChip label="Calls" value={stats.totalCalls} />
              <StatChip label="Errors" value={stats.errorCount} />
              <StatChip label="Blocked" value={stats.blockedCount} />
              <StatChip label="Avg Latency" value={`${stats.avgDurationMs} ms`} />
              <StatChip
                label="Est Tokens"
                value={`~${stats.totalEstTokens} (saved ~${stats.estSavedTokens})`}
              />
              <StatChip label="DLP Redactions" value={stats.totalDlpRedactions} />
            </>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void onReload();
          }}
          className="mb-3.5 flex flex-wrap items-center gap-2"
        >
          <Input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search tool, server, args, error... (Press Enter)"
            className="min-w-[260px] flex-1"
          />
          <Select value={statusFilter} onChange={(e) => onStatusFilterChange(e.target.value)}>
            <option value="">All statuses</option>
            <option value="OK">OK</option>
            <option value="ERROR">ERROR</option>
            <option value="BLOCKED">BLOCKED</option>
            <option value="LOOP_DETECTED">LOOP_DETECTED</option>
          </Select>
          <Button type="submit" disabled={!token}>
            <Search className="h-3.5 w-3.5" /> Filter
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              onSearchChange("");
              onStatusFilterChange("");
              void onReload({ search: "", status: "" });
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" /> Reset
          </Button>
        </form>

        <TableShell>
          <thead>
            <tr>
              <Th>ID</Th>
              <Th>Server / Tool</Th>
              <Th>Status</Th>
              <Th>Latency</Th>
              <Th>Tokens</Th>
              <Th>Flags</Th>
              <Th>Actions</Th>
            </tr>
          </thead>
          <tbody>
            {!token ? (
              <EmptyRow colSpan={7}>Connect to load Flight Recorder timeline</EmptyRow>
            ) : recordings.length === 0 ? (
              <EmptyRow colSpan={7}>
                No recordings yet. Wrap an MCP server with:{" "}
                <code className="font-mono">mcp-gatekeeper wrap -- &lt;cmd&gt;</code>
              </EmptyRow>
            ) : (
              recordings.map((r) => {
                const flags = [
                  r.loopWarning ? "LOOP" : "",
                  r.savedChars > 0 ? `-${r.savedChars}c` : "",
                  r.dlpRedactions > 0 ? `DLP:${r.dlpRedactions}` : "",
                  r.replayOfId ? "REPLAY" : "",
                ]
                  .filter(Boolean)
                  .join(" ");
                const selected = activeRec?.id === r.id;
                return (
                  <tr
                    key={r.id}
                    className={
                      selected ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--card-hover)]"
                    }
                  >
                    <Td>
                      <CopyableId value={r.id} label="Recording ID" onCopy={onCopy} />
                    </Td>
                    <Td className="font-mono text-xs">
                      {r.serverName}__{r.toolName}
                    </Td>
                    <Td>
                      <StatusBadge status={r.status} />
                    </Td>
                    <Td className="font-mono text-xs">{r.durationMs} ms</Td>
                    <Td className="font-mono text-xs">~{r.estTokens}</Td>
                    <Td className="font-mono text-xs text-[var(--muted)]">{flags || "-"}</Td>
                    <Td>
                      <Button size="sm" variant="secondary" onClick={() => openInspector(r)}>
                        Inspect / Replay
                      </Button>
                    </Td>
                  </tr>
                );
              })
            )}
          </tbody>
        </TableShell>
      </Card>

      {activeRec && (
        <div ref={inspectorRef}>
          <Card>
            <CardHeader>
              <CardTitle>
                {activeRec.serverName}__{activeRec.toolName} ({activeRec.id.slice(0, 8)})
              </CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" onClick={formatArgs}>
                  <Braces className="h-3.5 w-3.5" /> Format JSON
                </Button>
                <Button
                  size="sm"
                  variant="success"
                  disabled={replaying}
                  onClick={() => void replay()}
                >
                  <Play className="h-3.5 w-3.5" />{" "}
                  {replaying ? "Replaying..." : "Replay with Edited Args"}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => void copyMarkdown()}>
                  <Copy className="h-3.5 w-3.5" /> Copy Sanitized Markdown
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setActiveRec(null)}>
                  <X className="h-3.5 w-3.5" /> Close
                </Button>
              </div>
            </CardHeader>
            <div className="mb-1.5 text-xs text-[var(--muted)]">
              Arguments (edit JSON to debug &amp; replay):
            </div>
            <Textarea
              rows={5}
              value={argsEditor}
              onChange={(e) => setArgsEditor(e.target.value)}
            />
            <div className="mt-3 text-xs text-[var(--muted)]">
              Response / Replay Output (DLP-Sanitized):
            </div>
            <CodeBlock>{respOutput}</CodeBlock>
          </Card>
        </div>
      )}
    </div>
  );
}

function StatChip({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--muted)]">
      {label} <strong className="font-semibold text-[var(--text)]">{value}</strong>
    </span>
  );
}
