"use client";

import React, { useState } from "react";
import { Braces, Copy, Eraser, Send } from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  CodeBlock,
  Input,
  StatusBadge,
  Textarea,
} from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

type PresetKey = "readonly" | "oversized" | "highrisk" | "sqli" | "ssrf";

const PRESETS: Record<
  PresetKey,
  {
    label: string;
    variant: "secondary" | "warning" | "danger";
    tool: string;
    args: Record<string, unknown>;
  }
> = {
  readonly: {
    label: "1. Read-Only (system_info)",
    variant: "secondary",
    tool: "readonly-local__system_info",
    args: {},
  },
  oversized: {
    label: "2. Oversized 60/40 (large_payload)",
    variant: "secondary",
    tool: "readonly-local__read_workspace_file",
    args: { relativePath: "README.md" },
  },
  highrisk: {
    label: "3. High-Risk (drop_table → 202)",
    variant: "warning",
    tool: "prod-db__drop_table",
    args: { table: "users_backup" },
  },
  sqli: {
    label: "4. Destructive SQL (run_sql → 202)",
    variant: "warning",
    tool: "prod-db__run_sql",
    args: { query: "DROP TABLE audit_logs;" },
  },
  ssrf: {
    label: "5. SSRF Attack (169.254.169.254 → 403)",
    variant: "danger",
    tool: "web__fetch_url",
    args: { url: "http://169.254.169.254/latest/meta-data/" },
  },
};

interface Props {
  token: string;
  onRequireAuth: () => void;
  onRefresh: () => Promise<void>;
  onCopy: (text: string, label?: string) => void;
  onToast: (message: string, kind?: "info" | "ok" | "warn" | "err") => void;
}

export function PlaygroundTab({
  token,
  onRequireAuth,
  onRefresh,
  onCopy,
  onToast,
}: Props) {
  const [activePreset, setActivePreset] = useState<PresetKey | null>(null);
  const [tool, setTool] = useState("readonly-local__system_info");
  const [idemKey, setIdemKey] = useState("");
  const [argsText, setArgsText] = useState("{}");
  const [output, setOutput] = useState("// Response will appear here");
  const [httpStatus, setHttpStatus] = useState<number | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [sending, setSending] = useState(false);

  function applyPreset(key: PresetKey) {
    const p = PRESETS[key];
    setActivePreset(key);
    setTool(p.tool);
    setArgsText(JSON.stringify(p.args, null, 2));
    setIdemKey(`pg-${key}-${Date.now()}`);
  }

  function formatJson() {
    try {
      setArgsText(JSON.stringify(JSON.parse(argsText || "{}"), null, 2));
      onToast("Formatted JSON", "ok");
    } catch (err) {
      onToast(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`, "err");
    }
  }

  async function sendCall() {
    if (!token) {
      onToast("Connect with a JWT first", "warn");
      onRequireAuth();
      return;
    }
    let parsedArgs: Record<string, unknown> = {};
    try {
      parsedArgs = JSON.parse(argsText || "{}") as Record<string, unknown>;
    } catch (err) {
      onToast(`Invalid JSON arguments: ${err instanceof Error ? err.message : String(err)}`, "err");
      return;
    }

    setSending(true);
    const t0 = performance.now();
    try {
      const res = await fetch("/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
          "idempotency-key": idemKey.trim() || `pg-${Date.now()}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: tool.trim(), arguments: parsedArgs },
        }),
      });
      setLatencyMs(Math.round(performance.now() - t0));
      setHttpStatus(res.status);
      const text = await res.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // raw text
      }
      setOutput(typeof parsed === "string" ? parsed : JSON.stringify(parsed, null, 2));
      await onRefresh();
    } catch (err) {
      onToast(`Request failed: ${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      setSending(false);
    }
  }

  const badgeTone =
    httpStatus === 200 ? "SUCCEEDED" : httpStatus === 202 ? "PENDING_APPROVAL" : "FAILED";

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          MCP Playground
          <span className="text-xs font-normal text-[var(--muted)]">
            (Live <code className="font-mono">POST /mcp tools/call</code>)
          </span>
        </CardTitle>
        <span className="text-xs text-[var(--muted)]">
          Shortcut:{" "}
          <kbd className="rounded border border-[var(--border-strong)] bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[11px]">
            Ctrl/⌘ + Enter
          </kbd>
        </span>
      </CardHeader>

      <div className="mb-3.5 flex flex-wrap gap-2">
        {(Object.keys(PRESETS) as PresetKey[]).map((key) => {
          const p = PRESETS[key];
          return (
            <Button
              key={key}
              size="sm"
              variant={p.variant}
              onClick={() => applyPreset(key)}
              className={cn(activePreset === key && "ring-2 ring-[var(--accent)]")}
            >
              {p.label}
            </Button>
          );
        })}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input
          value={tool}
          onChange={(e) => setTool(e.target.value)}
          placeholder="server__tool"
          className="min-w-[260px] flex-1 font-mono text-xs"
        />
        <Input
          value={idemKey}
          onChange={(e) => setIdemKey(e.target.value)}
          placeholder="Idempotency-Key (auto if blank)"
          className="min-w-[260px] font-mono text-xs"
        />
        <Button disabled={sending} onClick={() => void sendCall()}>
          <Send className="h-3.5 w-3.5" /> {sending ? "Sending..." : "Send tools/call"}
        </Button>
        <Button size="sm" variant="secondary" onClick={formatJson}>
          <Braces className="h-3.5 w-3.5" /> Format JSON
        </Button>
        {httpStatus !== null && (
          <StatusBadge status={badgeTone} className="uppercase" />
        )}
        {httpStatus !== null && (
          <span className="font-mono text-xs text-[var(--muted)]">
            HTTP {httpStatus} · {latencyMs} ms
          </span>
        )}
      </div>

      <Textarea
        rows={5}
        value={argsText}
        onChange={(e) => setArgsText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            void sendCall();
          }
        }}
      />

      <div className="mt-3 flex items-center justify-between">
        <span className="text-xs text-[var(--muted)]">Response</span>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => onCopy(output, "response")}>
            <Copy className="h-3.5 w-3.5" /> Copy
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setOutput("// Response will appear here");
              setHttpStatus(null);
              setLatencyMs(null);
            }}
          >
            <Eraser className="h-3.5 w-3.5" /> Clear
          </Button>
        </div>
      </div>

      <CodeBlock>{output}</CodeBlock>
    </Card>
  );
}
