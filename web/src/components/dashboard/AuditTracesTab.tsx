"use client";

import React from "react";
import {
  Card,
  CardHeader,
  CardTitle,
  CopyableId,
  EmptyRow,
  StatusBadge,
  TableShell,
  Td,
  Th,
} from "@/components/ui/primitives";
import type { AuditLogRecord, OtelSpanRecord } from "@/lib/api";
import { formatRelativeTime } from "@/lib/utils";

interface Props {
  token: string;
  auditLogs: AuditLogRecord[];
  auditError: string | null;
  spans: OtelSpanRecord[];
  onCopy: (text: string, label?: string) => void;
}

export function AuditTracesTab({ token, auditLogs, auditError, spans, onCopy }: Props) {
  const maxDur = Math.max(50, ...spans.map((s) => s.durationMs || 1));

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>
            Immutable Audit Log
            <span className="text-xs font-normal text-[var(--muted)]">(Approver / Admin)</span>
          </CardTitle>
        </CardHeader>
        <TableShell>
          <thead>
            <tr>
              <Th>Time</Th>
              <Th>Action</Th>
              <Th>Actor</Th>
              <Th>Role</Th>
              <Th>Resource</Th>
              <Th>Outcome</Th>
            </tr>
          </thead>
          <tbody>
            {!token ? (
              <EmptyRow colSpan={6}>Connect as approver/admin to view audit logs</EmptyRow>
            ) : auditError ? (
              <EmptyRow colSpan={6}>{auditError}</EmptyRow>
            ) : auditLogs.length === 0 ? (
              <EmptyRow colSpan={6}>No audit entries yet</EmptyRow>
            ) : (
              auditLogs.map((l, idx) => {
                const t = formatRelativeTime(l.createdAt);
                return (
                  <tr key={l.id || `${l.createdAt}-${idx}`} className="hover:bg-[var(--card-hover)]">
                    <Td>
                      <span title={t.full} className="text-xs text-[var(--muted)]">
                        {t.rel}
                      </span>
                    </Td>
                    <Td className="font-mono text-xs">{l.action}</Td>
                    <Td className="text-xs">{l.actor}</Td>
                    <Td>
                      <StatusBadge status={l.actorRole} />
                    </Td>
                    <Td className="font-mono text-xs">
                      {l.resourceType}:{l.resourceId || "-"}
                    </Td>
                    <Td>
                      <StatusBadge status={l.outcome} />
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
          <CardTitle>OpenTelemetry GenAI Tool Spans</CardTitle>
        </CardHeader>
        <TableShell>
          <thead>
            <tr>
              <Th>Span</Th>
              <Th>Tool</Th>
              <Th>Status</Th>
              <Th>Latency</Th>
              <Th>Trace ID</Th>
            </tr>
          </thead>
          <tbody>
            {!token ? (
              <EmptyRow colSpan={5}>Connect to load OTel spans</EmptyRow>
            ) : spans.length === 0 ? (
              <EmptyRow colSpan={5}>No GenAI spans recorded yet</EmptyRow>
            ) : (
              spans.map((s, idx) => {
                const pct = Math.min(100, Math.max(4, Math.round(((s.durationMs || 1) / maxDur) * 100)));
                const tool = String((s.attributes && s.attributes["gen_ai.tool.name"]) || "-");
                return (
                  <tr key={`${s.traceId || "span"}-${idx}`} className="hover:bg-[var(--card-hover)]">
                    <Td className="font-mono text-xs">{s.name}</Td>
                    <Td className="font-mono text-xs">{tool}</Td>
                    <Td>
                      <StatusBadge status={s.status} />
                    </Td>
                    <Td>
                      <div className="flex items-center gap-2">
                        <span className="inline-block h-1.5 w-28 overflow-hidden rounded-full border border-[var(--border)] bg-[var(--surface)]">
                          <span
                            className="block h-full rounded-full bg-gradient-to-r from-[var(--accent)] to-indigo-400"
                            style={{ width: `${pct}%` }}
                          />
                        </span>
                        <span className="font-mono text-xs">{s.durationMs} ms</span>
                      </div>
                    </Td>
                    <Td>
                      <CopyableId value={s.traceId} label="Trace ID" onCopy={onCopy} />
                    </Td>
                  </tr>
                );
              })
            )}
          </tbody>
        </TableShell>
      </Card>
    </div>
  );
}
