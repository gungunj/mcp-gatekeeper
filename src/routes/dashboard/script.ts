export const DASHBOARD_CLIENT_SCRIPT = `    let accessToken = "";
    let sseAbort = null;
    let recordingsCache = [];
    let jobsCache = [];
    let activeRecordingId = null;

    function esc(v) {
      return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
    }

    function toast(message, kind = "info") {
      const stack = document.getElementById("toastStack");
      const el = document.createElement("div");
      el.className = "toast " + kind;
      el.innerHTML = "<span>" + esc(message) + "</span>";
      stack.appendChild(el);
      setTimeout(() => {
        el.style.opacity = "0";
        el.style.transition = "opacity 0.2s";
        setTimeout(() => el.remove(), 220);
      }, 3600);
    }

    window.copyText = async (text, label) => {
      try {
        if (navigator.clipboard) await navigator.clipboard.writeText(text);
        toast("Copied " + (label || "to clipboard"), "ok");
      } catch {
        toast("Copy failed", "err");
      }
    };

    function formatTime(iso) {
      if (!iso) return "-";
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return esc(iso);
      const diffSec = Math.round((Date.now() - d.getTime()) / 1000);
      let rel = "";
      if (diffSec < 5) rel = "just now";
      else if (diffSec < 60) rel = diffSec + "s ago";
      else if (diffSec < 3600) rel = Math.floor(diffSec / 60) + "m ago";
      else if (diffSec < 86400) rel = Math.floor(diffSec / 3600) + "h ago";
      else rel = d.toLocaleDateString();
      return "<span title='" + esc(d.toLocaleString() + " (" + iso + ")") + "'>" + esc(rel) + "</span>";
    }

    function shortId(id, label) {
      if (!id) return "-";
      const s = String(id);
      return "<span class='mono copyable' title='Click to copy: " + esc(s) + "' onclick=\\"copyText('" + esc(s) + "','" + esc(label || "ID") + "')\\">" + esc(s.slice(0, 8)) + "</span>";
    }

    function setBadge(id, count, isWarn) {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = String(count);
      el.classList.toggle("hidden", !count);
      el.classList.toggle("warn", Boolean(isWarn && count > 0));
    }

    // Theme handling
    function applyTheme(theme) {
      document.documentElement.setAttribute("data-theme", theme);
      document.getElementById("themeToggleBtn").textContent = theme === "dark" ? "☀" : "☾";
      try { localStorage.setItem("gk_theme", theme); } catch {}
    }
    (() => {
      try {
        const saved = localStorage.getItem("gk_theme");
        if (saved === "light" || saved === "dark") applyTheme(saved);
      } catch {}
    })();
    document.getElementById("themeToggleBtn").onclick = () => {
      const curr = document.documentElement.getAttribute("data-theme") || "dark";
      applyTheme(curr === "dark" ? "light" : "dark");
    };

    // Restore non-secret connection fields from sessionStorage
    (() => {
      try {
        const t = sessionStorage.getItem("gk_tenant");
        const s = sessionStorage.getItem("gk_subject");
        const r = sessionStorage.getItem("gk_role");
        if (t) document.getElementById("tenantId").value = t;
        if (s) document.getElementById("subject").value = s;
        if (r) document.getElementById("role").value = r;
      } catch {}
    })();

    // Tabs + URL hash sync
    const VALID_TABS = new Set(["overview", "recorder", "playground", "jobs", "policies", "audit"]);
    window.activateTab = (tabName) => {
      if (!VALID_TABS.has(tabName)) tabName = "overview";
      document.querySelectorAll(".tab-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.tab === tabName);
      });
      document.querySelectorAll(".tab-pane").forEach((p) => {
        p.classList.toggle("active", p.id === "tab-" + tabName);
      });
      if (window.location.hash !== "#" + tabName) {
        history.replaceState(null, "", "#" + tabName);
      }
    };
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.onclick = () => activateTab(btn.dataset.tab);
    });
    const initHash = window.location.hash.replace(/^#/, "");
    if (VALID_TABS.has(initHash)) activateTab(initHash);

    // Toggle API key visibility & Auth panel
    document.getElementById("toggleApiKeyBtn").onclick = () => {
      const inp = document.getElementById("apiKey");
      const btn = document.getElementById("toggleApiKeyBtn");
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      btn.textContent = show ? "Hide" : "Show";
    };
    document.getElementById("authToggleBtn").onclick = () => {
      document.getElementById("authPanel").classList.toggle("collapsed");
    };
    document.getElementById("disconnectBtn").onclick = () => {
      stopSse();
      accessToken = "";
      document.getElementById("liveDot").classList.remove("connected", "on");
      document.getElementById("statusText").textContent = "Not authenticated";
      document.getElementById("disconnectBtn").classList.add("hidden");
      document.getElementById("authPanel").classList.remove("collapsed");
      toast("Disconnected session", "info");
    };

    async function api(path, opts = {}) {
      const headers = Object.assign({ "content-type": "application/json" }, opts.headers || {});
      if (accessToken) headers.authorization = "Bearer " + accessToken;
      const res = await fetch(path, Object.assign({}, opts, { headers }));
      const text = await res.text();
      let data = text;
      try { data = JSON.parse(text); } catch {}
      if (!res.ok) throw new Error((data && (data.message || data.error?.message)) || ("HTTP " + res.status));
      return data;
    }

    function renderJobsTable() {
      const q = document.getElementById("jobsSearch").value.trim().toLowerCase();
      const st = document.getElementById("jobsStatusFilter").value;
      const filtered = jobsCache.filter((j) => {
        if (st && j.status !== st) return false;
        if (q) {
          const hay = (j.id + " " + j.serverName + "__" + j.toolName + " " + (j.traceId || "")).toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      document.getElementById("jobsBody").innerHTML = filtered.length
        ? filtered.map((j) => {
            const artId = j.artifactUri ? j.artifactUri.split("/").pop() : "";
            return "<tr><td>" + shortId(j.id, "Job ID") + "</td><td class='mono'>" +
              esc(j.serverName + "__" + j.toolName) +
              "</td><td><span class='pill " + esc(j.status) + "'>" + esc(j.status) + "</span></td><td>" +
              esc(j.attemptCount) + "</td><td>" + (j.traceId ? shortId(j.traceId, "Trace ID") : "-") + "</td><td>" +
              (j.artifactUri
                ? "<button class='sec sm' onclick=\\"viewArtifact('" + esc(j.artifactUri) + "')\\">View</button> " +
                  "<button class='sec sm' onclick=\\"selectArtifactForSearch('" + esc(artId) + "')\\">Search FTS5</button>"
                : "<span class='sub'>-</span>") +
              "</td></tr>";
          }).join("")
        : "<tr><td colspan='6' class='empty-cell'>No matching jobs</td></tr>";
    }
    document.getElementById("jobsSearch").oninput = renderJobsTable;
    document.getElementById("jobsStatusFilter").onchange = renderJobsTable;

    function renderCircuitBreakers(breakers) {
      const entries = Object.entries(breakers || {});
      document.getElementById("breakersPre").textContent = JSON.stringify(breakers || {}, null, 2);
      const grid = document.getElementById("breakersGrid");
      if (!entries.length) {
        grid.innerHTML = "<div class='sub'>No circuit breaker activity recorded yet.</div>";
        return;
      }
      grid.innerHTML = entries.map(([name, snap]) => {
        const state = (snap && snap.state) || "CLOSED";
        const fails = (snap && snap.consecutiveFailures) || 0;
        const opened = snap && snap.openedAt ? new Date(snap.openedAt).toLocaleTimeString() : "never";
        return "<div class='breaker-card'>" +
          "<div class='breaker-head'><span class='mono' style='font-weight:650'>" + esc(name) + "</span>" +
          "<span class='pill " + esc(state) + "'>" + esc(state) + "</span></div>" +
          "<div class='breaker-meta'><span>Failures: <strong>" + esc(fails) + "</strong></span>" +
          "<span>Opened: " + esc(opened) + "</span></div></div>";
      }).join("");
    }

    async function refresh() {
      if (!accessToken) return;
      const [metrics, approvalsRes, policiesRes, tracesRes] = await Promise.all([
        api("/api/metrics"),
        api("/api/approvals?status=PENDING"),
        api("/api/policies"),
        api("/api/traces?limit=30"),
      ]);

      const pendingCount = metrics.approvalsByStatus.PENDING || 0;
      document.getElementById("kpiPending").textContent = pendingCount;
      document.getElementById("kpiCardPending").classList.toggle("alert-warn", pendingCount > 0);
      setBadge("badgePending", pendingCount, true);

      document.getElementById("kpiSucceeded").textContent = metrics.jobsByStatus.SUCCEEDED || 0;
      document.getElementById("kpiFailed").textContent =
        (metrics.jobsByStatus.FAILED || 0) + (metrics.jobsByStatus.REJECTED || 0) + (metrics.jobsByStatus.EXPIRED || 0);
      document.getElementById("kpiArtifacts").textContent = metrics.artifactsOffloaded || 0;

      document.getElementById("upstreamsSummary").textContent =
        "Upstreams (" + (metrics.upstreamServers || []).length + "): " + ((metrics.upstreamServers || []).join(", ") || "none");
      renderCircuitBreakers(metrics.circuitBreakers);

      const approvals = approvalsRes.approvals || [];
      document.getElementById("approvalsBody").innerHTML = approvals.length
        ? approvals.map((a) =>
            "<tr><td>" + shortId(a.id, "Approval ID") + "</td><td>" + shortId(a.jobId, "Job ID") +
            "</td><td><span class='pill REQUIRE_APPROVAL'>" + esc(a.policyRule) + "</span></td><td>" + formatTime(a.createdAt) + "</td><td>" +
            "<button class='ok sm' onclick=\\"decide('" + esc(a.id) + "','APPROVED')\\">Approve</button> " +
            "<button class='err sm' onclick=\\"decide('" + esc(a.id) + "','REJECTED')\\">Reject</button>" +
            "</td></tr>"
          ).join("")
        : "<tr><td colspan='5' class='empty-cell'>No pending approvals</td></tr>";

      jobsCache = metrics.recentJobs || [];
      setBadge("badgeJobs", jobsCache.length, false);
      renderJobsTable();

      const rules = policiesRes.rules || [];
      setBadge("badgePolicies", rules.length, false);
      document.getElementById("policiesBody").innerHTML = rules.length
        ? rules.map((r) =>
            "<tr><td class='mono'>" + esc(r.serverName) + "</td><td class='mono'>" + esc(r.toolPattern) +
            "</td><td><span class='pill " + (r.action === "ALLOW" ? "APPROVED" : "PENDING") + "'>" + esc(r.action) +
            "</span></td><td>" + esc(r.policyRule) + "</td><td>" +
            "<button class='err sm' onclick=\\"deletePolicy('" + esc(r.id) + "')\\">Delete</button>" +
            "</td></tr>"
          ).join("")
        : "<tr><td colspan='5' class='empty-cell'>No custom tenant rules (using built-in defaults)</td></tr>";

      const spans = tracesRes.spans || [];
      const maxDur = Math.max(50, ...spans.map((s) => s.durationMs || 1));
      document.getElementById("tracesBody").innerHTML = spans.length
        ? spans.map((s) => {
            const pct = Math.min(100, Math.max(4, Math.round(((s.durationMs || 1) / maxDur) * 100)));
            const tool = (s.attributes && s.attributes["gen_ai.tool.name"]) || "-";
            return "<tr><td class='mono'>" + esc(s.name) + "</td><td class='mono'>" + esc(tool) +
              "</td><td><span class='pill " + esc(s.status) + "'>" + esc(s.status) + "</span></td><td>" +
              "<span class='bar-track'><span class='bar-fill' style='width:" + pct + "%'></span></span>" +
              "<span class='mono'>" + esc(s.durationMs) + " ms</span></td><td>" +
              (s.traceId ? shortId(s.traceId, "Trace ID") : "-") + "</td></tr>";
          }).join("")
        : "<tr><td colspan='5' class='empty-cell'>No GenAI spans recorded yet</td></tr>";

      try {
        const upRes = await api("/api/upstreams");
        const ups = upRes.upstreams || [];
        document.getElementById("upstreamsBody").innerHTML = ups.length
          ? ups.map((u) =>
              "<tr><td class='mono' style='font-weight:600'>" + esc(u.name) + "</td><td><span class='pill'>" + esc(u.transport) + "</span></td>" +
              "<td class='mono'>" + esc(u.target) + "</td><td><span class='pill " + (u.connected ? "OK" : "PENDING") + "'>" + (u.connected ? "connected" : "lazy") + "</span></td>" +
              "<td><button class='sec sm' onclick=\\"probeUpstream('" + esc(u.name) + "')\\">Probe</button> " +
              "<button class='err sm' onclick=\\"deleteUpstream('" + esc(u.name) + "')\\">Delete</button></td></tr>"
            ).join("")
          : "<tr><td colspan='5' class='empty-cell'>No upstream MCP servers registered</td></tr>";
      } catch {}

      try { await loadRecordings(); } catch {}

      try {
        const auditRes = await api("/api/audit-logs?limit=40");
        const logs = auditRes.logs || [];
        document.getElementById("auditBody").innerHTML = logs.length
          ? logs.map((l) =>
              "<tr><td>" + formatTime(l.createdAt) + "</td><td class='mono'>" + esc(l.action) +
              "</td><td>" + esc(l.actor) + "</td><td><span class='pill'>" + esc(l.actorRole) + "</span></td>" +
              "<td class='mono'>" + esc(l.resourceType + ":" + (l.resourceId || "-")) +
              "</td><td><span class='pill " + esc(l.outcome) + "'>" + esc(l.outcome) + "</span></td></tr>"
            ).join("")
          : "<tr><td colspan='6' class='empty-cell'>No audit entries yet</td></tr>";
      } catch (err) {
        document.getElementById("auditBody").innerHTML =
          "<tr><td colspan='6' class='empty-cell'>" + esc(err.message) + "</td></tr>";
      }

      document.getElementById("lastUpdated").textContent = "Updated " + new Date().toLocaleTimeString();
    }

    function stopSse() {
      if (sseAbort) {
        sseAbort.abort();
        sseAbort = null;
      }
      document.getElementById("liveDot").classList.remove("on");
      document.getElementById("sseToggleBtn").textContent = "SSE: Off";
    }

    async function startSse() {
      stopSse();
      if (!accessToken) return;
      sseAbort = new AbortController();
      document.getElementById("liveDot").classList.add("on");
      document.getElementById("sseToggleBtn").textContent = "SSE: Live";
      try {
        const res = await fetch("/api/events/stream?intervalMs=2000", {
          headers: { authorization: "Bearer " + accessToken },
          signal: sseAbort.signal,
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
            await refresh();
          }
        }
      } catch {
        stopSse();
      }
    }

    async function loadRecordings() {
      if (!accessToken) return;
      const q = document.getElementById("recSearch").value.trim();
      const st = document.getElementById("recStatus").value;
      const params = new URLSearchParams({ limit: "50" });
      if (q) params.set("search", q);
      if (st) params.set("status", st);
      const res = await api("/api/recordings?" + params.toString());
      recordingsCache = res.recordings || [];
      const s = res.stats || {};
      setBadge("badgeRecorder", s.totalCalls || 0, false);

      document.getElementById("recStatsBar").innerHTML =
        "<span class='stat-chip'>Calls <strong>" + esc(s.totalCalls || 0) + "</strong></span>" +
        "<span class='stat-chip'>Errors <strong>" + esc(s.errorCount || 0) + "</strong></span>" +
        "<span class='stat-chip'>Blocked <strong>" + esc(s.blockedCount || 0) + "</strong></span>" +
        "<span class='stat-chip'>Avg Latency <strong>" + esc(s.avgDurationMs || 0) + " ms</strong></span>" +
        "<span class='stat-chip'>Est Tokens <strong>~" + esc(s.totalEstTokens || 0) + "</strong> (saved ~" + esc(s.estSavedTokens || 0) + ")</span>" +
        "<span class='stat-chip'>DLP Redactions <strong>" + esc(s.totalDlpRedactions || 0) + "</strong></span>";

      document.getElementById("recordingsBody").innerHTML = recordingsCache.length
        ? recordingsCache.map((r) => {
            const flags = [
              r.loopWarning ? "LOOP" : "",
              r.savedChars > 0 ? ("-" + r.savedChars + "c") : "",
              r.dlpRedactions > 0 ? ("DLP:" + r.dlpRedactions) : "",
              r.replayOfId ? "REPLAY" : "",
            ].filter(Boolean).join(" ");
            const selClass = r.id === activeRecordingId ? " class='selected'" : "";
            return "<tr" + selClass + "><td>" + shortId(r.id, "Recording ID") + "</td><td class='mono'>" +
              esc(r.serverName + "__" + r.toolName) +
              "</td><td><span class='pill " + esc(r.status) + "'>" + esc(r.status) + "</span></td><td class='mono'>" +
              esc(r.durationMs) + " ms</td><td class='mono'>~" + esc(r.estTokens) + "</td><td class='mono'>" +
              esc(flags || "-") + "</td><td>" +
              "<button class='sec sm' onclick=\\"inspectRecording('" + esc(r.id) + "')\\">Inspect / Replay</button>" +
              "</td></tr>";
          }).join("")
        : "<tr><td colspan='7' class='empty-cell'>No recordings yet. Wrap an MCP server with: <code class='mono'>mcp-gatekeeper wrap -- &lt;cmd&gt;</code></td></tr>";
    }

    window.inspectRecording = (id) => {
      const rec = recordingsCache.find((r) => r.id === id);
      if (!rec) return;
      activeRecordingId = rec.id;
      document.getElementById("recInspectorTitle").textContent =
        rec.serverName + "__" + rec.toolName + " (" + rec.id.slice(0, 8) + ")";
      document.getElementById("recArgsEditor").value = JSON.stringify(rec.arguments || {}, null, 2);
      document.getElementById("recRespOutput").textContent =
        JSON.stringify(rec.response ?? { error: rec.errorMessage }, null, 2);
      const panel = document.getElementById("recInspector");
      panel.classList.remove("hidden");
      panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
      void loadRecordings();
    };

    document.getElementById("recFilterBtn").onclick = () => void loadRecordings();
    document.getElementById("recResetBtn").onclick = () => {
      document.getElementById("recSearch").value = "";
      document.getElementById("recStatus").value = "";
      void loadRecordings();
    };
    document.getElementById("recSearch").onkeydown = (e) => {
      if (e.key === "Enter") void loadRecordings();
    };
    document.getElementById("recCloseBtn").onclick = () => {
      activeRecordingId = null;
      document.getElementById("recInspector").classList.add("hidden");
    };
    document.getElementById("recFormatBtn").onclick = () => {
      const el = document.getElementById("recArgsEditor");
      try {
        el.value = JSON.stringify(JSON.parse(el.value || "{}"), null, 2);
        toast("Formatted JSON", "ok");
      } catch (e) {
        toast("Invalid JSON: " + e.message, "err");
      }
    };
    document.getElementById("recReplayBtn").onclick = async () => {
      if (!activeRecordingId) return;
      let args = {};
      try {
        args = JSON.parse(document.getElementById("recArgsEditor").value || "{}");
      } catch (e) {
        toast("Invalid JSON arguments: " + e.message, "err");
        return;
      }
      const btn = document.getElementById("recReplayBtn");
      btn.disabled = true;
      btn.textContent = "Replaying...";
      try {
        const res = await api("/api/recordings/" + encodeURIComponent(activeRecordingId) + "/replay", {
          method: "POST",
          body: JSON.stringify({ arguments: args }),
        });
        document.getElementById("recRespOutput").textContent =
          "// Replayed -> " + res.replayed.id.slice(0, 8) + " (" + res.replayed.status + ", " +
          res.replayed.durationMs + "ms, changed=" + res.changed + ")\\n" +
          JSON.stringify(res.replayed.response ?? { error: res.replayed.errorMessage }, null, 2);
        toast("Replayed (" + res.replayed.status + ", " + res.replayed.durationMs + "ms)", "ok");
        await loadRecordings();
      } catch (err) {
        toast("Replay failed: " + err.message, "err");
      } finally {
        btn.disabled = false;
        btn.textContent = "Replay with Edited Args";
      }
    };
    document.getElementById("recCopyMdBtn").onclick = async () => {
      if (!activeRecordingId) return;
      try {
        const res = await fetch("/api/recordings/" + encodeURIComponent(activeRecordingId) + "/export?format=md", {
          headers: { authorization: "Bearer " + accessToken },
        });
        const md = await res.text();
        if (navigator.clipboard) await navigator.clipboard.writeText(md);
        document.getElementById("recRespOutput").textContent = md;
        toast("Copied sanitized Markdown", "ok");
      } catch (err) {
        toast("Export failed: " + err.message, "err");
      }
    };

    // MCP Playground
    window.applyPreset = (kind) => {
      const presets = {
        readonly: { tool: "readonly-local__system_info", args: {} },
        oversized: { tool: "readonly-local__read_workspace_file", args: { relativePath: "README.md" } },
        highrisk: { tool: "prod-db__drop_table", args: { table: "users_backup" } },
        sqli: { tool: "prod-db__run_sql", args: { query: "DROP TABLE audit_logs;" } },
        ssrf: { tool: "web__fetch_url", args: { url: "http://169.254.169.254/latest/meta-data/" } },
      };
      const p = presets[kind];
      if (!p) return;
      document.querySelectorAll(".preset-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.preset === kind);
      });
      document.getElementById("pgTool").value = p.tool;
      document.getElementById("pgArgs").value = JSON.stringify(p.args, null, 2);
      document.getElementById("pgIdem").value = "pg-" + kind + "-" + Date.now();
    };

    async function runPlayground() {
      if (!accessToken) {
        toast("Connect with a JWT first", "warn");
        document.getElementById("authPanel").classList.remove("collapsed");
        return;
      }
      const tool = document.getElementById("pgTool").value.trim();
      const idem = document.getElementById("pgIdem").value.trim() || ("pg-" + Date.now());
      let args = {};
      try {
        args = JSON.parse(document.getElementById("pgArgs").value || "{}");
      } catch (e) {
        toast("Invalid JSON arguments: " + e.message, "err");
        return;
      }
      const btn = document.getElementById("pgRunBtn");
      btn.disabled = true;
      btn.textContent = "Sending...";
      const t0 = performance.now();
      try {
        const res = await fetch("/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer " + accessToken,
            "idempotency-key": idem,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
        });
        const elapsed = Math.round(performance.now() - t0);
        const text = await res.text();
        let parsed = text;
        try { parsed = JSON.parse(text); } catch {}
        const badge = document.getElementById("pgStatusBadge");
        badge.classList.remove("hidden", "SUCCEEDED", "PENDING_APPROVAL", "FAILED");
        badge.classList.add(res.status === 200 ? "SUCCEEDED" : res.status === 202 ? "PENDING_APPROVAL" : "FAILED");
        badge.textContent = "HTTP " + res.status;
        const lat = document.getElementById("pgLatency");
        lat.classList.remove("hidden");
        lat.textContent = elapsed + " ms";
        document.getElementById("pgOutput").textContent =
          typeof parsed === "string" ? parsed : JSON.stringify(parsed, null, 2);
        await refresh();
      } catch (err) {
        toast("Request failed: " + err.message, "err");
      } finally {
        btn.disabled = false;
        btn.textContent = "Send tools/call";
      }
    }
    document.getElementById("pgRunBtn").onclick = runPlayground;
    document.getElementById("pgArgs").onkeydown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void runPlayground();
    };
    document.getElementById("pgFormatBtn").onclick = () => {
      const el = document.getElementById("pgArgs");
      try {
        el.value = JSON.stringify(JSON.parse(el.value || "{}"), null, 2);
        toast("Formatted JSON", "ok");
      } catch (e) {
        toast("Invalid JSON: " + e.message, "err");
      }
    };
    document.getElementById("pgCopyBtn").onclick = () => {
      void copyText(document.getElementById("pgOutput").textContent, "response");
    };
    document.getElementById("pgClearBtn").onclick = () => {
      document.getElementById("pgOutput").textContent = "// Response will appear here";
      document.getElementById("pgStatusBadge").classList.add("hidden");
      document.getElementById("pgLatency").classList.add("hidden");
    };

    // FTS5 Artifact search & viewer
    window.selectArtifactForSearch = (artifactId) => {
      document.getElementById("searchArtifactId").value = artifactId;
      document.getElementById("searchQuery").focus();
      document.getElementById("artifactSearchPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
    };

    async function runArtifactSearch() {
      const id = document.getElementById("searchArtifactId").value.trim();
      const q = document.getElementById("searchQuery").value.trim();
      if (!id || !q) {
        toast("Enter both Artifact ID and search keyword", "warn");
        return;
      }
      try {
        const res = await api("/api/artifacts/" + encodeURIComponent(id) + "/search?q=" + encodeURIComponent(q) + "&context=1");
        document.getElementById("artifactSearchOutput").textContent = JSON.stringify(res, null, 2);
      } catch (err) {
        document.getElementById("artifactSearchOutput").textContent = "Search failed: " + err.message;
        toast("Search failed: " + err.message, "err");
      }
    }
    document.getElementById("runArtifactSearchBtn").onclick = runArtifactSearch;
    document.getElementById("searchQuery").onkeydown = (e) => {
      if (e.key === "Enter") void runArtifactSearch();
    };
    document.getElementById("copySearchBtn").onclick = () => {
      void copyText(document.getElementById("artifactSearchOutput").textContent, "search output");
    };
    document.getElementById("copyArtifactBtn").onclick = () => {
      void copyText(document.getElementById("artifactContent").textContent, "artifact");
    };

    // Policies
    window.deletePolicy = async (id) => {
      try {
        await api("/api/policies/" + id, { method: "DELETE" });
        toast("Policy rule deleted", "ok");
        await refresh();
      } catch (err) {
        toast(err.message, "err");
      }
    };

    document.getElementById("addPolicyBtn").onclick = async () => {
      const serverName = document.getElementById("polServer").value.trim() || "*";
      const toolPattern = document.getElementById("polPattern").value.trim();
      const action = document.getElementById("polAction").value;
      const policyRule = document.getElementById("polName").value.trim();
      if (!toolPattern) {
        toast("Tool pattern is required", "warn");
        return;
      }
      try {
        await api("/api/policies", {
          method: "POST",
          body: JSON.stringify({ serverName, toolPattern, action, ...(policyRule ? { policyRule } : {}) }),
        });
        document.getElementById("polPattern").value = "";
        document.getElementById("polName").value = "";
        toast("Policy rule added", "ok");
        await refresh();
      } catch (err) {
        toast(err.message, "err");
      }
    };

    // Upstreams
    window.probeUpstream = async (name) => {
      try {
        const res = await api("/api/upstreams/" + encodeURIComponent(name) + "/probe", { method: "POST" });
        if (res.ok) {
          toast("Probe OK (" + res.latencyMs + "ms): " + res.toolCount + " tools", "ok");
        } else {
          toast("Probe failed: " + res.error, "err");
        }
        await refresh();
      } catch (err) {
        toast(err.message, "err");
      }
    };

    window.deleteUpstream = async (name) => {
      try {
        await api("/api/upstreams/" + encodeURIComponent(name), { method: "DELETE" });
        toast("Upstream removed: " + name, "ok");
        await refresh();
      } catch (err) {
        toast(err.message, "err");
      }
    };

    document.getElementById("addUpstreamBtn").onclick = async () => {
      const name = document.getElementById("upName").value.trim();
      const transport = document.getElementById("upTransport").value;
      const target = document.getElementById("upTarget").value.trim();
      if (!name || !target) {
        toast("Upstream name and target are required", "warn");
        return;
      }
      const body = transport === "streamable-http"
        ? { name, transport, url: target }
        : { name, transport, command: target };
      try {
        await api("/api/upstreams", { method: "POST", body: JSON.stringify(body) });
        document.getElementById("upName").value = "";
        document.getElementById("upTarget").value = "";
        toast("Registered upstream: " + name, "ok");
        await refresh();
      } catch (err) {
        toast(err.message, "err");
      }
    };

    // Approvals
    window.decide = async (id, decision) => {
      const customReason = document.getElementById("approvalReason").value.trim();
      try {
        await api("/api/approvals/" + id + "/decision", {
          method: "POST",
          body: JSON.stringify({ decision, reason: customReason || "Decided via Dashboard" }),
        });
        toast("Approval " + decision.toLowerCase(), decision === "APPROVED" ? "ok" : "warn");
        await refresh();
      } catch (err) {
        toast(err.message, "err");
      }
    };

    window.viewArtifact = async (uri) => {
      try {
        const data = await api(uri);
        document.getElementById("artifactContent").textContent =
          typeof data === "string" ? data : JSON.stringify(data, null, 2);
        const panel = document.getElementById("artifactPanel");
        panel.classList.remove("hidden");
        panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } catch (err) {
        toast("Failed to load artifact: " + err.message, "err");
      }
    };

    document.getElementById("closeArtifact").onclick = () => {
      document.getElementById("artifactPanel").classList.add("hidden");
    };

    document.getElementById("sseToggleBtn").onclick = () => {
      if (sseAbort) stopSse();
      else void startSse();
    };

    async function connectSession() {
      const tenantId = document.getElementById("tenantId").value.trim();
      const subject = document.getElementById("subject").value.trim();
      const role = document.getElementById("role").value;
      const apiKey = document.getElementById("apiKey").value.trim();
      const btn = document.getElementById("loginBtn");
      btn.disabled = true;
      btn.textContent = "Connecting...";
      try {
        const pair = await api("/api/auth/token", {
          method: "POST",
          headers: { "x-api-key": apiKey },
          body: JSON.stringify({ tenantId, subject, role }),
        });
        accessToken = pair.accessToken;
        try {
          sessionStorage.setItem("gk_tenant", tenantId);
          sessionStorage.setItem("gk_subject", subject);
          sessionStorage.setItem("gk_role", role);
        } catch {}
        document.getElementById("liveDot").classList.add("connected");
        document.getElementById("statusText").textContent =
          tenantId + " · " + subject + " (" + role + ")";
        document.getElementById("disconnectBtn").classList.remove("hidden");
        document.getElementById("authPanel").classList.add("collapsed");
        await refresh();
        void startSse();
        toast("Connected as " + subject + " (" + role + ")", "ok");
      } catch (err) {
        document.getElementById("statusText").textContent = "Auth failed";
        toast("Auth failed: " + err.message, "err");
      } finally {
        btn.disabled = false;
        btn.textContent = "Mint JWT & Connect";
      }
    }
    document.getElementById("loginBtn").onclick = connectSession;
    document.getElementById("apiKey").onkeydown = (e) => {
      if (e.key === "Enter") void connectSession();
    };

    document.getElementById("refreshBtn").onclick = async () => {
      if (!accessToken) {
        toast("Connect first to refresh data", "warn");
        return;
      }
      try {
        await refresh();
        toast("Refreshed", "info");
      } catch (err) {
        toast("Refresh failed: " + err.message, "err");
      }
    };`;
