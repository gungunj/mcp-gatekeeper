"use client";

import React, { useMemo, useRef, useState } from "react";
import { Copy, Eye, Search, X } from "lucide-react";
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
import { apiRequest, type JobRecord } from "@/lib/api";

interface Props {
  token: string;
  jobs: JobRecord[];
  onCopy: (text: string, label?: string) => void;
  onToast: (message: string, kind?: "info" | "ok" | "warn" | "err") => void;
}

export function JobsArtifactsTab({ token, jobs, onCopy, onToast }: Props) {
  const [filterText, setFilterText] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [searchArtifactId, setSearchArtifactId] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOutput, setSearchOutput] = useState("// Matches will appear here");
  const [artifactContent, setArtifactContent] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const artifactPanelRef = useRef<HTMLDivElement | null>(null);

  const filteredJobs = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return jobs.filter((j) => {
      if (statusFilter && j.status !== statusFilter) return false;
      if (q) {
        const hay = `${j.id} ${j.serverName}__${j.toolName} ${j.traceId || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [jobs, filterText, statusFilter]);

  async function viewArtifact(uri: string) {
    try {
      const data = await apiRequest<unknown>(uri, token);
      setArtifactContent(typeof data === "string" ? data : JSON.stringify(data, null, 2));
      setTimeout(
        () => artifactPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }),
        50,
      );
    } catch (err) {
      onToast(`Failed to load artifact: ${err instanceof Error ? err.message : String(err)}`, "err");
    }
  }

  async function runSearch(e: React.FormEvent) {
    e.preventDefault();
    const id = searchArtifactId.trim();
    const q = searchQuery.trim();
    if (!id || !q) {
      onToast("Enter both Artifact ID and search keyword", "warn");
      return;
    }
    try {
      const res = await apiRequest<unknown>(
        `/api/artifacts/${encodeURIComponent(id)}/search?q=${encodeURIComponent(q)}&context=1`,
        token,
      );
      setSearchOutput(JSON.stringify(res, null, 2));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setSearchOutput(`Search failed: ${msg}`);
      onToast(`Search failed: ${msg}`, "err");
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Recent Jobs &amp; Offloaded Artifacts</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filter tool or trace..."
              className="min-w-[190px]"
            />
            <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">All statuses</option>
              <option value="SUCCEEDED">SUCCEEDED</option>
              <option value="PENDING_APPROVAL">PENDING_APPROVAL</option>
              <option value="QUEUED">QUEUED</option>
              <option value="RUNNING">RUNNING</option>
              <option value="FAILED">FAILED</option>
              <option value="REJECTED">REJECTED</option>
              <option value="EXPIRED">EXPIRED</option>
            </Select>
          </div>
        </CardHeader>

        <TableShell>
          <thead>
            <tr>
              <Th>Job ID</Th>
              <Th>Tool</Th>
              <Th>Status</Th>
              <Th>Attempts</Th>
              <Th>Trace ID</Th>
              <Th>Artifact</Th>
            </tr>
          </thead>
          <tbody>
            {!token ? (
              <EmptyRow colSpan={6}>Connect to load recent jobs</EmptyRow>
            ) : filteredJobs.length === 0 ? (
              <EmptyRow colSpan={6}>No matching jobs</EmptyRow>
            ) : (
              filteredJobs.map((j) => {
                const artId = j.artifactUri ? j.artifactUri.split("/").pop() || "" : "";
                return (
                  <tr key={j.id} className="hover:bg-[var(--card-hover)]">
                    <Td>
                      <CopyableId value={j.id} label="Job ID" onCopy={onCopy} />
                    </Td>
                    <Td className="font-mono text-xs">
                      {j.serverName}__{j.toolName}
                    </Td>
                    <Td>
                      <StatusBadge status={j.status} />
                    </Td>
                    <Td className="font-mono text-xs">{j.attemptCount}</Td>
                    <Td>
                      <CopyableId value={j.traceId} label="Trace ID" onCopy={onCopy} />
                    </Td>
                    <Td>
                      {j.artifactUri ? (
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => void viewArtifact(j.artifactUri!)}
                          >
                            <Eye className="h-3.5 w-3.5" /> View
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setSearchArtifactId(artId);
                              searchInputRef.current?.focus();
                            }}
                          >
                            <Search className="h-3.5 w-3.5" /> Search FTS5
                          </Button>
                        </div>
                      ) : (
                        <span className="text-xs text-[var(--muted)]">-</span>
                      )}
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
          <CardTitle>FTS5 Line-Level Artifact Search</CardTitle>
          <Button size="sm" variant="secondary" onClick={() => onCopy(searchOutput, "search output")}>
            <Copy className="h-3.5 w-3.5" /> Copy Results
          </Button>
        </CardHeader>
        <form onSubmit={(e) => void runSearch(e)} className="mb-2 flex flex-wrap items-center gap-2">
          <Input
            value={searchArtifactId}
            onChange={(e) => setSearchArtifactId(e.target.value)}
            placeholder="Artifact ID (click Search FTS5 on a job above)"
            className="min-w-[260px] flex-1 font-mono text-xs"
          />
          <Input
            ref={searchInputRef}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Keyword (e.g. ERROR or line 42)"
            className="min-w-[220px] flex-1"
          />
          <Button type="submit" disabled={!token}>
            <Search className="h-3.5 w-3.5" /> Search FTS5
          </Button>
        </form>
        <CodeBlock>{searchOutput}</CodeBlock>
      </Card>

      {artifactContent !== null && (
        <div ref={artifactPanelRef}>
          <Card>
            <CardHeader>
              <CardTitle>Full Artifact Payload</CardTitle>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => onCopy(artifactContent, "artifact")}
                >
                  <Copy className="h-3.5 w-3.5" /> Copy
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setArtifactContent(null)}>
                  <X className="h-3.5 w-3.5" /> Close
                </Button>
              </div>
            </CardHeader>
            <CodeBlock>{artifactContent}</CodeBlock>
          </Card>
        </div>
      )}
    </div>
  );
}
