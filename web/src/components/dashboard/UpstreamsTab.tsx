"use client";

import React, { useState } from "react";
import { Plus, Radio, Trash2, Wrench } from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  EmptyRow,
  Input,
  Select,
  StatusBadge,
  TableShell,
  Td,
  Th,
} from "@/components/ui/primitives";
import {
  apiRequest,
  type UpstreamProbeResponse,
  type UpstreamRecord,
} from "@/lib/api";

interface Props {
  token: string;
  upstreams: UpstreamRecord[];
  onRefresh: () => Promise<void>;
  onCopy: (text: string, label?: string) => void;
  onToast: (message: string, kind?: "info" | "ok" | "warn" | "err") => void;
}

export function UpstreamsTab({ token, upstreams, onRefresh, onCopy, onToast }: Props) {
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<"streamable-http" | "stdio">("streamable-http");
  const [url, setUrl] = useState("");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [cwd, setCwd] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [probingName, setProbingName] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<Record<string, UpstreamProbeResponse>>({});

  async function registerUpstream(e: React.FormEvent) {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      onToast("Server name is required", "warn");
      return;
    }

    const payload: Record<string, unknown> = {
      name: trimmedName,
      transport,
    };

    if (transport === "streamable-http") {
      if (!url.trim()) {
        onToast("Upstream HTTP URL is required", "warn");
        return;
      }
      payload.url = url.trim();
    } else {
      if (!command.trim()) {
        onToast("Stdio command is required", "warn");
        return;
      }
      payload.command = command.trim();
      const parsedArgs = argsText
        .trim()
        .split(/\s+/)
        .filter((s) => s.length > 0);
      if (parsedArgs.length > 0) payload.args = parsedArgs;
      if (cwd.trim()) payload.cwd = cwd.trim();
    }

    setSubmitting(true);
    try {
      await apiRequest("/api/upstreams", token, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setName("");
      setUrl("");
      setCommand("");
      setArgsText("");
      setCwd("");
      onToast(`Registered upstream "${trimmedName}"`, "ok");
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), "err");
    } finally {
      setSubmitting(false);
    }
  }

  async function probeUpstream(serverName: string) {
    setProbingName(serverName);
    try {
      const res = await apiRequest<UpstreamProbeResponse>(
        `/api/upstreams/${encodeURIComponent(serverName)}/probe`,
        token,
        { method: "POST" },
      );
      setProbeResults((prev) => ({ ...prev, [serverName]: res }));
      if (res.ok) {
        onToast(`Probe OK: ${serverName} (${res.toolCount} tools, ${res.latencyMs}ms)`, "ok");
      } else {
        onToast(`Probe failed for ${serverName}: ${res.error || "unreachable"}`, "err");
      }
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), "err");
    } finally {
      setProbingName(null);
    }
  }

  async function deleteUpstream(serverName: string) {
    try {
      await apiRequest(`/api/upstreams/${encodeURIComponent(serverName)}`, token, {
        method: "DELETE",
      });
      setProbeResults((prev) => {
        const next = { ...prev };
        delete next[serverName];
        return next;
      });
      onToast(`Unregistered upstream "${serverName}"`, "ok");
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), "err");
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>
            Dynamic Upstream MCP Servers
            <span className="text-xs font-normal text-[var(--muted)]">
              (Runtime Hot-Attach · SSRF Guarded · Admin Only)
            </span>
          </CardTitle>
        </CardHeader>

        <form onSubmit={(e) => void registerUpstream(e)} className="mb-4 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Server name (e.g. github-mcp)"
              className="w-48 font-mono text-xs"
            />
            <Select
              value={transport}
              onChange={(e) => setTransport(e.target.value as "streamable-http" | "stdio")}
            >
              <option value="streamable-http">streamable-http</option>
              <option value="stdio">stdio</option>
            </Select>

            {transport === "streamable-http" ? (
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://mcp.example.com/rpc"
                className="min-w-[260px] flex-1 font-mono text-xs"
              />
            ) : (
              <>
                <Input
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="Command (e.g. npx)"
                  className="w-40 font-mono text-xs"
                />
                <Input
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                  placeholder="Args (space-separated, e.g. -y @modelcontextprotocol/server-memory)"
                  className="min-w-[220px] flex-1 font-mono text-xs"
                />
                <Input
                  value={cwd}
                  onChange={(e) => setCwd(e.target.value)}
                  placeholder="cwd (optional)"
                  className="w-40 font-mono text-xs"
                />
              </>
            )}

            <Button type="submit" disabled={!token || submitting}>
              <Plus className="h-4 w-4" /> {submitting ? "Registering..." : "Register"}
            </Button>
          </div>
        </form>

        <TableShell>
          <thead>
            <tr>
              <Th>Server</Th>
              <Th>Transport</Th>
              <Th>Target</Th>
              <Th>Connection</Th>
              <Th>Actions</Th>
            </tr>
          </thead>
          <tbody>
            {!token ? (
              <EmptyRow colSpan={5}>Connect to manage upstream MCP servers</EmptyRow>
            ) : upstreams.length === 0 ? (
              <EmptyRow colSpan={5}>No upstream MCP servers registered</EmptyRow>
            ) : (
              upstreams.map((u) => {
                const probe = probeResults[u.name];
                return (
                  <React.Fragment key={u.name}>
                    <tr className="hover:bg-[var(--card-hover)]">
                      <Td className="font-mono text-xs font-semibold">{u.name}</Td>
                      <Td className="font-mono text-xs text-[var(--muted)]">{u.transport}</Td>
                      <Td className="max-w-[360px] truncate font-mono text-xs" title={u.target}>
                        {u.target}
                      </Td>
                      <Td>
                        <StatusBadge status={u.connected ? "OK" : "PENDING"} />
                      </Td>
                      <Td>
                        <div className="flex items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={probingName === u.name}
                            onClick={() => void probeUpstream(u.name)}
                          >
                            <Radio className="h-3.5 w-3.5" />
                            {probingName === u.name ? "Probing..." : "Probe"}
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => void deleteUpstream(u.name)}
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Remove
                          </Button>
                        </div>
                      </Td>
                    </tr>
                    {probe && (
                      <tr className="bg-[var(--surface)]/50">
                        <Td colSpan={5} className="py-2.5">
                          {probe.ok ? (
                            <div className="space-y-1.5">
                              <div className="flex items-center gap-2 text-xs text-[var(--muted)]">
                                <Wrench className="h-3.5 w-3.5 text-[var(--ok)]" />
                                <span>
                                  Discovered <strong className="text-[var(--text)]">{probe.toolCount}</strong>{" "}
                                  tools in <strong className="text-[var(--text)]">{probe.latencyMs}ms</strong>{" "}
                                  (click to copy namespaced tool name):
                                </span>
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {probe.tools.map((tool) => {
                                  const fullName = `${u.name}__${tool}`;
                                  return (
                                    <button
                                      key={tool}
                                      type="button"
                                      onClick={() => onCopy(fullName, fullName)}
                                      className="cursor-pointer rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                    >
                                      {fullName}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ) : (
                            <div className="text-xs text-[var(--err-text)]">
                              Probe failed ({probe.latencyMs}ms): {probe.error || "Unknown error"}
                            </div>
                          )}
                        </Td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </TableShell>
      </Card>
    </div>
  );
}
