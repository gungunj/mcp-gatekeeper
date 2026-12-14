"use client";

import React, { useState } from "react";
import { Check, Plus, Radio, Trash2, X } from "lucide-react";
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
  Th,
} from "@/components/ui/primitives";
import {
  apiRequest,
  type ApprovalRecord,
  type CircuitSnapshot,
  type UpstreamRecord,
} from "@/lib/api";
import { formatRelativeTime, formatTimeFromEpoch } from "@/lib/utils";

interface Props {
  token: string;
  approvals: ApprovalRecord[];
  upstreams: UpstreamRecord[];
  upstreamNames: string[];
  circuitBreakers: Record<string, CircuitSnapshot>;
  onRefresh: () => Promise<void>;
  onCopy: (text: string, label?: string) => void;
  onToast: (message: string, kind?: "info" | "ok" | "warn" | "err") => void;
}

export function ApprovalsBreakersTab({
  token,
  approvals,
  upstreams,
  upstreamNames,
  circuitBreakers,
  onRefresh,
  onCopy,
  onToast,
}: Props) {
  const [reason, setReason] = useState("");
  const [upName, setUpName] = useState("");
  const [upTransport, setUpTransport] = useState<"streamable-http" | "stdio">("streamable-http");
  const [upTarget, setUpTarget] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  async function decide(id: string, decision: "APPROVED" | "REJECTED") {
    setBusyId(id);
    try {
      await apiRequest(`/api/approvals/${encodeURIComponent(id)}/decision`, token, {
        method: "POST",
        body: JSON.stringify({
          decision,
          reason: reason.trim() || "Decided via Dashboard",
        }),
      });
      onToast(`Approval ${decision.toLowerCase()}`, decision === "APPROVED" ? "ok" : "warn");
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), "err");
    } finally {
      setBusyId(null);
    }
  }

  async function addUpstream(e: React.FormEvent) {
    e.preventDefault();
    const name = upName.trim();
    const target = upTarget.trim();
    if (!name || !target) {
      onToast("Upstream name and target are required", "warn");
      return;
    }
    const body =
      upTransport === "streamable-http"
        ? { name, transport: upTransport, url: target }
        : { name, transport: upTransport, command: target };
    try {
      await apiRequest("/api/upstreams", token, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setUpName("");
      setUpTarget("");
      onToast(`Registered upstream: ${name}`, "ok");
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), "err");
    }
  }

  async function probeUpstream(name: string) {
    setBusyId(`probe:${name}`);
    try {
      const res = await apiRequest<{
        ok: boolean;
        latencyMs?: number;
        toolCount?: number;
        error?: string;
      }>(`/api/upstreams/${encodeURIComponent(name)}/probe`, token, { method: "POST" });
      if (res.ok) {
        onToast(`Probe OK (${res.latencyMs}ms): ${res.toolCount} tools`, "ok");
      } else {
        onToast(`Probe failed: ${res.error}`, "err");
      }
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), "err");
    } finally {
      setBusyId(null);
    }
  }

  async function deleteUpstream(name: string) {
    try {
      await apiRequest(`/api/upstreams/${encodeURIComponent(name)}`, token, { method: "DELETE" });
      onToast(`Upstream removed: ${name}`, "ok");
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), "err");
    }
  }

  const breakerEntries = Object.entries(circuitBreakers || {});

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Pending Approval Queue</CardTitle>
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Optional decision reason..."
            className="min-w-[230px]"
          />
        </CardHeader>
        <TableShell>
          <thead>
            <tr>
              <Th>Approval ID</Th>
              <Th>Job ID</Th>
              <Th>Policy Rule</Th>
              <Th>Created</Th>
              <Th>Action</Th>
            </tr>
          </thead>
          <tbody>
            {!token ? (
              <EmptyRow colSpan={5}>Connect to load pending approvals</EmptyRow>
            ) : approvals.length === 0 ? (
              <EmptyRow colSpan={5}>No pending approvals</EmptyRow>
            ) : (
              approvals.map((a) => {
                const t = formatRelativeTime(a.createdAt);
                return (
                  <tr key={a.id} className="hover:bg-[var(--card-hover)]">
                    <Td>
                      <CopyableId value={a.id} label="Approval ID" onCopy={onCopy} />
                    </Td>
                    <Td>
                      <CopyableId value={a.jobId} label="Job ID" onCopy={onCopy} />
                    </Td>
                    <Td>
                      <StatusBadge status={a.policyRule} />
                    </Td>
                    <Td>
                      <span title={t.full} className="text-xs text-[var(--muted)]">
                        {t.rel}
                      </span>
                    </Td>
                    <Td>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="success"
                          disabled={busyId === a.id}
                          onClick={() => void decide(a.id, "APPROVED")}
                        >
                          <Check className="h-3.5 w-3.5" /> Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={busyId === a.id}
                          onClick={() => void decide(a.id, "REJECTED")}
                        >
                          <X className="h-3.5 w-3.5" /> Reject
                        </Button>
                      </div>
                    </Td>
                  </tr>
                );
              })
            )}
          </tbody>
        </TableShell>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Registered Upstreams &amp; Circuit Breakers</CardTitle>
          <span className="text-xs text-[var(--muted)]">
            Upstreams ({upstreamNames.length}): {upstreamNames.join(", ") || "none"}
          </span>
        </CardHeader>

        <form onSubmit={(e) => void addUpstream(e)} className="mb-3.5 flex flex-wrap items-center gap-2">
          <Input
            value={upName}
            onChange={(e) => setUpName(e.target.value)}
            placeholder="Name (e.g. billing-mcp)"
            className="w-48"
          />
          <Select
            value={upTransport}
            onChange={(e) => setUpTransport(e.target.value as "streamable-http" | "stdio")}
          >
            <option value="streamable-http">streamable-http</option>
            <option value="stdio">stdio</option>
          </Select>
          <Input
            value={upTarget}
            onChange={(e) => setUpTarget(e.target.value)}
            placeholder="URL (https://...) or stdio command"
            className="min-w-[260px] flex-1"
          />
          <Button type="submit" disabled={!token}>
            <Plus className="h-4 w-4" /> Register Upstream
          </Button>
        </form>

        <TableShell className="mb-4">
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Transport</Th>
              <Th>Target</Th>
              <Th>Status</Th>
              <Th>Action</Th>
            </tr>
          </thead>
          <tbody>
            {!token ? (
              <EmptyRow colSpan={5}>Connect to load registered upstreams</EmptyRow>
            ) : upstreams.length === 0 ? (
              <EmptyRow colSpan={5}>No upstream MCP servers registered</EmptyRow>
            ) : (
              upstreams.map((u) => (
                <tr key={u.name} className="hover:bg-[var(--card-hover)]">
                  <Td className="font-mono text-xs font-semibold">{u.name}</Td>
                  <Td>
                    <StatusBadge status={u.transport} />
                  </Td>
                  <Td className="font-mono text-xs text-[var(--text-secondary)]">{u.target}</Td>
                  <Td>
                    <StatusBadge status={u.connected ? "CONNECTED" : "LAZY"} />
                  </Td>
                  <Td>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busyId === `probe:${u.name}`}
                        onClick={() => void probeUpstream(u.name)}
                      >
                        <Radio className="h-3.5 w-3.5" /> Probe
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => void deleteUpstream(u.name)}
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Delete
                      </Button>
                    </div>
                  </Td>
                </tr>
              ))
            )}
          </tbody>
        </TableShell>

        {breakerEntries.length === 0 ? (
          <div className="text-xs text-[var(--muted)]">
            No circuit breaker activity recorded yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {breakerEntries.map(([name, snap]) => (
              <div
                key={name}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5"
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-xs font-semibold">{name}</span>
                  <StatusBadge status={snap.state} />
                </div>
                <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                  <span>
                    Failures: <strong className="text-[var(--text)]">{snap.consecutiveFailures}</strong>
                  </span>
                  <span>Opened: {formatTimeFromEpoch(snap.openedAt)}</span>
                </div>
              </div>
            ))}
          </div>
        )}

        <details className="mt-3">
          <summary className="cursor-pointer select-none text-xs text-[var(--muted)] hover:text-[var(--text)]">
            Raw circuit breaker snapshot (JSON)
          </summary>
          <CodeBlock>{JSON.stringify(circuitBreakers || {}, null, 2)}</CodeBlock>
        </details>
      </Card>
    </div>
  );
}
