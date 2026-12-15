"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Archive,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  FileSearch,
  KeyRound,
  Moon,
  PlugZap,
  Radio,
  RefreshCw,
  ScrollText,
  Server,
  ShieldCheck,
  Sliders,
  Sun,
  Terminal,
  XCircle,
} from "lucide-react";
import { ApprovalsBreakersTab } from "@/components/dashboard/ApprovalsBreakersTab";
import { AuditTracesTab } from "@/components/dashboard/AuditTracesTab";
import { FlightRecorderTab } from "@/components/dashboard/FlightRecorderTab";
import { JobsArtifactsTab } from "@/components/dashboard/JobsArtifactsTab";
import { PlaygroundTab } from "@/components/dashboard/PlaygroundTab";
import { PoliciesTab } from "@/components/dashboard/PoliciesTab";
import { UpstreamsTab } from "@/components/dashboard/UpstreamsTab";
import {
  Button,
  Input,
  Select,
  ToastStack,
  type ToastItem,
} from "@/components/ui/primitives";
import {
  apiRequest,
  type ApprovalRecord,
  type AuditLogRecord,
  type MetricsResponse,
  type OtelSpanRecord,
  type PolicyRuleRecord,
  type RecordingRecord,
  type RecordingStats,
  type UpstreamRecord,
} from "@/lib/api";
import { cn } from "@/lib/utils";

type TabId = "overview" | "recorder" | "playground" | "jobs" | "upstreams" | "policies" | "audit";

const TABS: { id: TabId; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "overview", label: "Approvals & Breakers", icon: ShieldCheck },
  { id: "recorder", label: "Flight Recorder", icon: Radio },
  { id: "playground", label: "MCP Playground", icon: Terminal },
  { id: "jobs", label: "Jobs & FTS5 Search", icon: FileSearch },
  { id: "upstreams", label: "Upstreams", icon: Server },
  { id: "policies", label: "Dynamic Policies", icon: Sliders },
  { id: "audit", label: "Audit & OTel Traces", icon: ScrollText },
];

const VALID_TABS = new Set<string>(TABS.map((t) => t.id));

export function DashboardShell() {
  // Auth state
  const [tenantId, setTenantId] = useState("demo-tenant");
  const [subject, setSubject] = useState("admin");
  const [role, setRole] = useState<"admin" | "approver" | "agent">("admin");
  const [apiKey, setApiKey] = useState("dev-bootstrap-key-change-me");
  const [showKey, setShowKey] = useState(false);
  const [token, setToken] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [authOpen, setAuthOpen] = useState(true);
  const [statusLabel, setStatusLabel] = useState("Not authenticated");

  // UI state
  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [sseLive, setSseLive] = useState(false);
  const [lastUpdated, setLastUpdated] = useState("Idle");
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Data state
  const [metrics, setMetrics] = useState<MetricsResponse | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [policies, setPolicies] = useState<PolicyRuleRecord[]>([]);
  const [upstreams, setUpstreams] = useState<UpstreamRecord[]>([]);
  const [recordings, setRecordings] = useState<RecordingRecord[]>([]);
  const [recStats, setRecStats] = useState<RecordingStats | null>(null);
  const [recSearch, setRecSearch] = useState("");
  const [recStatus, setRecStatus] = useState("");
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [spans, setSpans] = useState<OtelSpanRecord[]>([]);

  const sseAbortRef = useRef<AbortController | null>(null);
  const toastIdRef = useRef(1);
  const recFilterRef = useRef({ search: "", status: "" });
  recFilterRef.current = { search: recSearch, status: recStatus };

  const pushToast = useCallback((message: string, kind: ToastItem["kind"] = "info") => {
    const id = toastIdRef.current++;
    setToasts((prev) => [...prev, { id, message, kind }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const copyText = useCallback(
    async (text: string, label?: string) => {
      try {
        if (navigator.clipboard) await navigator.clipboard.writeText(text);
        pushToast(`Copied ${label || "to clipboard"}`, "ok");
      } catch {
        pushToast("Copy failed", "err");
      }
    },
    [pushToast],
  );

  // Init theme, saved non-secret session fields, and URL hash
  useEffect(() => {
    try {
      const savedTheme = localStorage.getItem("gk_theme");
      if (savedTheme === "light" || savedTheme === "dark") {
        setTheme(savedTheme);
        document.documentElement.setAttribute("data-theme", savedTheme);
      }
      const t = sessionStorage.getItem("gk_tenant");
      const s = sessionStorage.getItem("gk_subject");
      const r = sessionStorage.getItem("gk_role");
      if (t) setTenantId(t);
      if (s) setSubject(s);
      if (r === "admin" || r === "approver" || r === "agent") setRole(r);
    } catch {
      // ignore storage errors
    }

    const hash = window.location.hash.replace(/^#/, "");
    if (VALID_TABS.has(hash)) {
      setActiveTab(hash as TabId);
    }
  }, []);

  function switchTab(tab: TabId) {
    setActiveTab(tab);
    if (window.location.hash !== `#${tab}`) {
      window.history.replaceState(null, "", `#${tab}`);
    }
  }

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("gk_theme", next);
    } catch {
      // ignore
    }
  }

  const loadRecordings = useCallback(
    async (authToken: string, override?: { search?: string; status?: string }) => {
      if (!authToken) return;
      const q = (override?.search ?? recFilterRef.current.search).trim();
      const st = override?.status ?? recFilterRef.current.status;
      const params = new URLSearchParams({ limit: "50" });
      if (q) params.set("search", q);
      if (st) params.set("status", st);
      const res = await apiRequest<{
        recordings: RecordingRecord[];
        stats: RecordingStats;
      }>(`/api/recordings?${params.toString()}`, authToken);
      setRecordings(res.recordings || []);
      setRecStats(res.stats || null);
    },
    [],
  );

  const refreshAll = useCallback(
    async (authToken?: string) => {
      const tk = authToken ?? token;
      if (!tk) return;

      const [m, appr, pol, tr] = await Promise.all([
        apiRequest<MetricsResponse>("/api/metrics", tk),
        apiRequest<{ approvals: ApprovalRecord[] }>("/api/approvals?status=PENDING", tk),
        apiRequest<{ rules: PolicyRuleRecord[] }>("/api/policies", tk),
        apiRequest<{ spans: OtelSpanRecord[] }>("/api/traces?limit=30", tk),
      ]);

      setMetrics(m);
      setApprovals(appr.approvals || []);
      setPolicies(pol.rules || []);
      setSpans(tr.spans || []);

      try {
        const upRes = await apiRequest<{ upstreams: UpstreamRecord[] }>("/api/upstreams", tk);
        setUpstreams(upRes.upstreams || []);
      } catch {
        // optional route
      }

      try {
        await loadRecordings(tk);
      } catch {
        // optional route
      }

      try {
        const auditRes = await apiRequest<{ logs: AuditLogRecord[] }>("/api/audit-logs?limit=40", tk);
        setAuditLogs(auditRes.logs || []);
        setAuditError(null);
      } catch (err) {
        setAuditLogs([]);
        setAuditError(err instanceof Error ? err.message : String(err));
      }

      setLastUpdated(`Updated ${new Date().toLocaleTimeString()}`);
    },
    [token, loadRecordings],
  );

  const stopSse = useCallback(() => {
    if (sseAbortRef.current) {
      sseAbortRef.current.abort();
      sseAbortRef.current = null;
    }
    setSseLive(false);
  }, []);

  const startSse = useCallback(
    async (authToken?: string) => {
      stopSse();
      const tk = authToken ?? token;
      if (!tk) return;
      const ctrl = new AbortController();
      sseAbortRef.current = ctrl;
      setSseLive(true);
      try {
        const res = await fetch("/api/events/stream?intervalMs=2000", {
          headers: { authorization: `Bearer ${tk}` },
          signal: ctrl.signal,
        });
        if (!res.ok || !res.body) throw new Error("SSE stream failed");
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          if (buffer.includes("event: snapshot")) {
            buffer = "";
            await refreshAll(tk);
          }
        }
      } catch {
        // stream closed or aborted
      } finally {
        if (sseAbortRef.current === ctrl) {
          sseAbortRef.current = null;
          setSseLive(false);
        }
      }
    },
    [stopSse, token, refreshAll],
  );

  useEffect(() => {
    return () => stopSse();
  }, [stopSse]);

  async function connectSession(e?: React.FormEvent) {
    e?.preventDefault();
    setConnecting(true);
    try {
      const pair = await apiRequest<{ accessToken: string }>("/api/auth/token", "", {
        method: "POST",
        headers: { "x-api-key": apiKey.trim() },
        body: JSON.stringify({
          tenantId: tenantId.trim(),
          subject: subject.trim(),
          role,
        }),
      });
      const tk = pair.accessToken;
      setToken(tk);
      try {
        sessionStorage.setItem("gk_tenant", tenantId.trim());
        sessionStorage.setItem("gk_subject", subject.trim());
        sessionStorage.setItem("gk_role", role);
      } catch {
        // ignore
      }
      setStatusLabel(`${tenantId.trim()} · ${subject.trim()} (${role})`);
      setAuthOpen(false);
      await refreshAll(tk);
      void startSse(tk);
      pushToast(`Connected as ${subject.trim()} (${role})`, "ok");
    } catch (err) {
      setStatusLabel("Auth failed");
      pushToast(`Auth failed: ${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      setConnecting(false);
    }
  }

  function disconnectSession() {
    stopSse();
    setToken("");
    setStatusLabel("Not authenticated");
    setAuthOpen(true);
    pushToast("Disconnected session", "info");
  }

  const pendingCount = metrics?.approvalsByStatus?.PENDING ?? 0;
  const succeededCount = metrics?.jobsByStatus?.SUCCEEDED ?? 0;
  const failedCount =
    (metrics?.jobsByStatus?.FAILED ?? 0) +
    (metrics?.jobsByStatus?.REJECTED ?? 0) +
    (metrics?.jobsByStatus?.EXPIRED ?? 0);
  const artifactsCount = metrics?.artifactsOffloaded ?? 0;
  const recentJobs = metrics?.recentJobs ?? [];

  const tabBadges: Partial<Record<TabId, { count: number; warn?: boolean }>> = {
    overview: { count: pendingCount, warn: true },
    recorder: { count: recStats?.totalCalls ?? 0 },
    jobs: { count: recentJobs.length },
    upstreams: { count: upstreams.length },
    policies: { count: policies.length },
  };

  return (
    <div className="min-h-screen">
      {/* Sticky Topbar */}
      <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--topbar-bg)] backdrop-blur-md">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-3 px-5 py-3">
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-sky-600 to-sky-400 text-white shadow-md shadow-sky-500/25">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h1 className="m-0 text-[16px] font-bold tracking-tight leading-tight">
                MCP-Gatekeeper Dashboard
              </h1>
              <p className="m-0 text-xs text-[var(--muted)]">
                Approvals · Flight Recorder · MCP Playground · FTS5 Artifacts · Dynamic Policies · Audit &amp; OTel
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex max-w-[300px] items-center gap-2 truncate rounded-full border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs text-[var(--text-secondary)]"
              title={statusLabel}
            >
              <span
                className={cn(
                  "h-2 w-2 shrink-0 rounded-full bg-[var(--muted)]",
                  token && !sseLive && "bg-[var(--accent)]",
                  sseLive && "bg-[var(--ok)] live-pulse",
                )}
              />
              <span className="truncate">{statusLabel}</span>
            </div>

            <Button size="sm" variant="secondary" onClick={() => setAuthOpen((v) => !v)}>
              <KeyRound className="h-3.5 w-3.5" /> Connection
            </Button>

            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                if (!token) {
                  pushToast("Connect first to refresh data", "warn");
                  return;
                }
                try {
                  await refreshAll();
                  pushToast("Refreshed", "info");
                } catch (err) {
                  pushToast(`Refresh failed: ${err instanceof Error ? err.message : String(err)}`, "err");
                }
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>

            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                if (sseLive) stopSse();
                else void startSse();
              }}
            >
              <Activity className="h-3.5 w-3.5" /> {sseLive ? "SSE: Live" : "SSE: Off"}
            </Button>

            <Button
              size="icon"
              variant="secondary"
              aria-label="Toggle theme"
              title="Toggle light/dark theme"
              onClick={toggleTheme}
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-[1280px] px-5 pt-5 pb-16">
        {/* Collapsible Session Connection Panel */}
        {authOpen && (
          <section className="mb-5 rounded-xl border border-[var(--border-strong)] bg-[var(--card)] p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="m-0 flex items-center gap-2 text-sm font-semibold">
                <PlugZap className="h-4 w-4 text-[var(--accent)]" />
                Session Authentication (JWT Bootstrap)
              </h2>
              {token && (
                <Button size="sm" variant="secondary" onClick={disconnectSession}>
                  Disconnect
                </Button>
              )}
            </div>

            <form
              onSubmit={(e) => void connectSession(e)}
              className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end"
            >
              <label className="flex flex-col gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                  Tenant ID
                </span>
                <Input value={tenantId} onChange={(e) => setTenantId(e.target.value)} />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                  Subject
                </span>
                <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                  Role
                </span>
                <Select
                  value={role}
                  onChange={(e) => setRole(e.target.value as "admin" | "approver" | "agent")}
                >
                  <option value="admin">admin</option>
                  <option value="approver">approver</option>
                  <option value="agent">agent</option>
                </Select>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                  X-API-Key
                </span>
                <div className="relative flex items-center">
                  <Input
                    type={showKey ? "text" : "password"}
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    className="w-full pr-9"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="absolute right-2 cursor-pointer border-none bg-transparent p-1 text-[var(--muted)] hover:text-[var(--text)]"
                    aria-label="Toggle API key visibility"
                  >
                    {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </label>

              <Button type="submit" disabled={connecting} className="w-full">
                {connecting ? "Connecting..." : "Mint JWT & Connect"}
              </Button>
            </form>
          </section>
        )}

        {/* KPI Cards */}
        <section className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <KpiCard
            title="Pending Approvals"
            value={metrics ? pendingCount : "-"}
            foot="Human-in-the-loop queue"
            tone="warn"
            highlight={pendingCount > 0}
            icon={<Clock className="h-4 w-4" />}
            onClick={() => switchTab("overview")}
          />
          <KpiCard
            title="Succeeded Jobs"
            value={metrics ? succeededCount : "-"}
            foot="Completed MCP tool executions"
            tone="ok"
            icon={<CheckCircle2 className="h-4 w-4" />}
            onClick={() => switchTab("jobs")}
          />
          <KpiCard
            title="Failed / Rejected / Expired"
            value={metrics ? failedCount : "-"}
            foot="Blocked or errored executions"
            tone="err"
            icon={<XCircle className="h-4 w-4" />}
            onClick={() => switchTab("jobs")}
          />
          <KpiCard
            title="60/40 Artifacts Offloaded"
            value={metrics ? artifactsCount : "-"}
            foot="Compressed & FTS5-indexed payloads"
            tone="accent"
            icon={<Archive className="h-4 w-4" />}
            onClick={() => switchTab("jobs")}
          />
        </section>

        {/* Navigation Tabs */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-2.5">
          <nav className="flex flex-wrap gap-1.5" role="tablist">
            {TABS.map((t) => {
              const Icon = t.icon;
              const badge = tabBadges[t.id];
              const isActive = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => switchTab(t.id)}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-[13px] font-semibold transition-all",
                    isActive
                      ? "border-sky-400/35 bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "border-transparent bg-transparent text-[var(--muted)] hover:bg-[var(--card)] hover:text-[var(--text)]",
                  )}
                >
                  <Icon className="h-4 w-4" />
                  <span>{t.label}</span>
                  {badge && badge.count > 0 && (
                    <span
                      className={cn(
                        "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full border px-1.5 text-[11px] font-bold",
                        badge.warn
                          ? "border-amber-500/35 bg-[var(--warn-bg)] text-[var(--warn-text)]"
                          : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]",
                      )}
                    >
                      {badge.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
          <span className="text-xs text-[var(--muted)]">{lastUpdated}</span>
        </div>

        {/* Tab Content */}
        {activeTab === "overview" && (
          <ApprovalsBreakersTab
            token={token}
            approvals={approvals}
            upstreams={upstreams}
            upstreamNames={metrics?.upstreamServers ?? []}
            circuitBreakers={metrics?.circuitBreakers ?? {}}
            onRefresh={() => refreshAll()}
            onCopy={(text, label) => void copyText(text, label)}
            onToast={pushToast}
          />
        )}

        {activeTab === "recorder" && (
          <FlightRecorderTab
            token={token}
            recordings={recordings}
            stats={recStats}
            search={recSearch}
            statusFilter={recStatus}
            onSearchChange={setRecSearch}
            onStatusFilterChange={setRecStatus}
            onReload={(override) => loadRecordings(token, override)}
            onCopy={(text, label) => void copyText(text, label)}
            onToast={pushToast}
          />
        )}

        {activeTab === "playground" && (
          <PlaygroundTab
            token={token}
            onRequireAuth={() => setAuthOpen(true)}
            onRefresh={() => refreshAll()}
            onCopy={(text, label) => void copyText(text, label)}
            onToast={pushToast}
          />
        )}

        {activeTab === "jobs" && (
          <JobsArtifactsTab
            token={token}
            jobs={recentJobs}
            onCopy={(text, label) => void copyText(text, label)}
            onToast={pushToast}
          />
        )}

        {activeTab === "upstreams" && (
          <UpstreamsTab
            token={token}
            upstreams={upstreams}
            onRefresh={() => refreshAll()}
            onCopy={(text, label) => void copyText(text, label)}
            onToast={pushToast}
          />
        )}

        {activeTab === "policies" && (
          <PoliciesTab
            token={token}
            rules={policies}
            onRefresh={() => refreshAll()}
            onToast={pushToast}
          />
        )}

        {activeTab === "audit" && (
          <AuditTracesTab
            token={token}
            auditLogs={auditLogs}
            auditError={auditError}
            spans={spans}
            onCopy={(text, label) => void copyText(text, label)}
          />
        )}
      </main>

      <ToastStack items={toasts} />
    </div>
  );
}

function KpiCard({
  title,
  value,
  foot,
  tone,
  highlight,
  icon,
  onClick,
}: {
  title: string;
  value: React.ReactNode;
  foot: string;
  tone: "warn" | "ok" | "err" | "accent";
  highlight?: boolean;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  const iconTone: Record<typeof tone, string> = {
    warn: "bg-[var(--warn-bg)] text-[var(--warn)]",
    ok: "bg-[var(--ok-bg)] text-[var(--ok)]",
    err: "bg-[var(--err-bg)] text-[var(--err)]",
    accent: "bg-[var(--accent-soft)] text-[var(--accent)]",
  };
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "cursor-pointer rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:border-[var(--border-strong)] hover:bg-[var(--card-hover)]",
        highlight && "border-amber-500/50 ring-1 ring-amber-500/20",
      )}
    >
      <div className="flex items-center justify-between text-xs font-medium text-[var(--muted)]">
        <span>{title}</span>
        <span className={cn("grid h-7 w-7 place-items-center rounded-lg", iconTone[tone])}>
          {icon}
        </span>
      </div>
      <div className="mt-2 text-3xl font-bold tracking-tight text-[var(--text)]">{value}</div>
      <div className="mt-1 text-[11.5px] text-[var(--muted)]">{foot}</div>
    </button>
  );
}
