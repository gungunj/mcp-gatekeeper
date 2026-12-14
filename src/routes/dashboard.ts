import type { FastifyInstance } from "fastify";

const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>MCP-Gatekeeper Console</title>
  <style>
    :root { --bg:#0b1120; --card:#131c31; --border:#24324d; --muted:#94a3b8; --text:#f8fafc; --ok:#22c55e; --warn:#f59e0b; --err:#ef4444; --accent:#38bdf8; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; background:var(--bg); color:var(--text); }
    .wrap { max-width:1200px; margin:0 auto; padding:20px 24px 48px; }
    header { display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:16px; }
    h1 { margin:0; font-size:22px; display:flex; align-items:center; gap:10px; }
    h2 { margin:0 0 12px; font-size:15px; }
    .sub { color:var(--muted); font-size:13px; }
    .bar, .card { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:16px; margin-bottom:16px; }
    .bar { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
    input, select, textarea, button { padding:8px 11px; border-radius:6px; border:1px solid #334155; background:#0b1120; color:var(--text); font-size:13px; font-family:inherit; }
    textarea { width:100%; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; resize:vertical; }
    button { background:var(--accent); color:#082f49; border:none; font-weight:600; cursor:pointer; }
    button:hover { opacity:0.92; }
    button.sec { background:#1e293b; color:var(--text); border:1px solid #334155; }
    button.ok { background:var(--ok); color:#052e16; }
    button.err { background:var(--err); color:#fff; }
    button.warn { background:var(--warn); color:#451a03; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:12px; margin-bottom:16px; }
    .kpi { font-size:26px; font-weight:700; margin-top:6px; }
    .tabs { display:flex; gap:6px; flex-wrap:wrap; border-bottom:1px solid var(--border); margin-bottom:16px; padding-bottom:10px; }
    .tab-btn { background:transparent; color:var(--muted); border:1px solid transparent; padding:8px 14px; border-radius:8px; font-weight:600; }
    .tab-btn.active { background:#1e293b; color:var(--accent); border-color:#334155; }
    .tab-pane { display:none; }
    .tab-pane.active { display:block; }
    table { width:100%; border-collapse:collapse; font-size:13px; }
    th, td { text-align:left; padding:8px 10px; border-bottom:1px solid #1e293b; vertical-align:top; }
    th { color:var(--muted); font-weight:600; }
    .pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; background:#334155; }
    .pill.SUCCEEDED, .pill.APPROVED, .pill.CLOSED, .pill.ALLOW, .pill.ALLOWED, .pill.OK { background:#14532d; color:#86efac; }
    .pill.PENDING_APPROVAL, .pill.PENDING, .pill.HALF_OPEN, .pill.QUEUED, .pill.RUNNING { background:#78350f; color:#fde68a; }
    .pill.FAILED, .pill.REJECTED, .pill.EXPIRED, .pill.OPEN, .pill.DENY, .pill.DENIED, .pill.ERROR, .pill.BLOCKED, .pill.LOOP_DETECTED { background:#7f1d1d; color:#fca5a5; }
    .live-dot { display:inline-block; width:8px; height:8px; border-radius:50%; background:#475569; margin-right:6px; }
    .live-dot.on { background:var(--ok); box-shadow:0 0 8px var(--ok); }
    pre { background:#020617; padding:12px; border-radius:8px; overflow:auto; max-height:360px; font-size:12px; margin:8px 0 0; border:1px solid #1e293b; }
    .preset-row { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px; }
    .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-bottom:10px; }
    .bar-track { width:120px; height:8px; background:#1e293b; border-radius:999px; overflow:hidden; display:inline-block; vertical-align:middle; margin-right:6px; }
    .bar-fill { height:100%; background:var(--accent); }
    .hidden { display:none; }
    .mono { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>MCP-Gatekeeper Dashboard</h1>
        <div class="sub">Interactive Console · Approvals · MCP Playground · FTS5 Artifacts · Dynamic Policies · Audit &amp; OTel</div>
      </div>
      <div class="sub">
        <span id="liveDot" class="live-dot"></span>
        <span id="statusText">Not authenticated</span>
      </div>
    </header>

    <section class="bar">
      <input id="tenantId" placeholder="Tenant ID" value="demo-tenant" />
      <input id="subject" placeholder="Subject" value="admin" />
      <select id="role">
        <option value="admin">role: admin</option>
        <option value="approver">role: approver</option>
        <option value="agent">role: agent</option>
      </select>
      <input id="apiKey" type="password" placeholder="X-API-Key" value="dev-bootstrap-key-change-me" />
      <button id="loginBtn">Mint JWT &amp; Connect</button>
      <button id="refreshBtn" class="sec">Refresh</button>
      <button id="sseToggleBtn" class="sec">SSE: Off</button>
    </section>

    <section class="grid">
      <div class="card"><div class="sub">Pending Approvals</div><div id="kpiPending" class="kpi">-</div></div>
      <div class="card"><div class="sub">Succeeded Jobs</div><div id="kpiSucceeded" class="kpi">-</div></div>
      <div class="card"><div class="sub">Failed / Rejected / Expired</div><div id="kpiFailed" class="kpi">-</div></div>
      <div class="card"><div class="sub">60/40 Artifacts Offloaded</div><div id="kpiArtifacts" class="kpi">-</div></div>
    </section>

    <nav class="tabs" id="tabNav">
      <button class="tab-btn active" data-tab="overview">Approvals &amp; Breakers</button>
      <button class="tab-btn" data-tab="recorder">Flight Recorder</button>
      <button class="tab-btn" data-tab="playground">MCP Playground</button>
      <button class="tab-btn" data-tab="jobs">Jobs &amp; FTS5 Search</button>
      <button class="tab-btn" data-tab="policies">Dynamic Policies</button>
      <button class="tab-btn" data-tab="audit">Audit &amp; OTel Traces</button>
    </nav>

    <!-- Tab 1: Approvals & Circuit Breakers -->
    <div id="tab-overview" class="tab-pane active">
      <section class="card">
        <h2>Pending Approval Queue</h2>
        <table>
          <thead><tr><th>Approval ID</th><th>Job ID</th><th>Policy Rule</th><th>Created</th><th>Action</th></tr></thead>
          <tbody id="approvalsBody"><tr><td colspan="5" class="sub">Connect to load approvals</td></tr></tbody>
        </table>
      </section>
      <section class="card">
        <h2>Circuit Breakers &amp; Registered Upstreams</h2>
        <div id="upstreamsSummary" class="sub" style="margin-bottom:8px">Upstreams: -</div>
        <div class="row">
          <input id="upName" placeholder="Name (e.g. billing-mcp)" />
          <select id="upTransport">
            <option value="streamable-http">streamable-http</option>
            <option value="stdio">stdio</option>
          </select>
          <input id="upTarget" style="min-width:260px" placeholder="URL (https://...) or stdio command" />
          <button id="addUpstreamBtn">+ Register Upstream</button>
        </div>
        <table style="margin-bottom:12px">
          <thead><tr><th>Name</th><th>Transport</th><th>Target</th><th>Connected</th><th>Action</th></tr></thead>
          <tbody id="upstreamsBody"><tr><td colspan="5" class="sub">Connect to load upstreams</td></tr></tbody>
        </table>
        <pre id="breakersPre">{}</pre>
      </section>
    </div>

    <!-- Tab 1.5: MCP Flight Recorder -->
    <div id="tab-recorder" class="tab-pane">
      <section class="card">
        <h2>MCP Flight Recorder (Live Timeline from <code>mcp-gatekeeper wrap</code>)</h2>
        <div id="recStatsBar" class="sub" style="margin-bottom:12px">Connect to load recordings</div>
        <div class="row">
          <input id="recSearch" style="min-width:240px" placeholder="Search tool, server, args, error..." />
          <select id="recStatus">
            <option value="">All statuses</option>
            <option value="OK">OK</option>
            <option value="ERROR">ERROR</option>
            <option value="BLOCKED">BLOCKED</option>
            <option value="LOOP_DETECTED">LOOP_DETECTED</option>
          </select>
          <button id="recFilterBtn">Filter</button>
        </div>
        <table>
          <thead><tr><th>ID</th><th>Server / Tool</th><th>Status</th><th>Latency</th><th>Tokens</th><th>Flags</th><th>Actions</th></tr></thead>
          <tbody id="recordingsBody"><tr><td colspan="7" class="sub">Connect to load Flight Recorder timeline</td></tr></tbody>
        </table>
      </section>

      <section id="recInspector" class="card hidden">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
          <h2 id="recInspectorTitle" style="margin:0">Recording Inspector</h2>
          <div style="display:flex;gap:8px">
            <button id="recReplayBtn" class="ok">Replay with Edited Args</button>
            <button id="recCopyMdBtn" class="sec">Copy Sanitized Markdown</button>
            <button id="recCloseBtn" class="sec">Close</button>
          </div>
        </div>
        <div class="sub" style="margin-bottom:6px">Arguments (edit JSON to debug &amp; replay):</div>
        <textarea id="recArgsEditor" rows="4">{}</textarea>
        <div class="sub" style="margin-top:10px">Response / Replay Output (DLP-Sanitized):</div>
        <pre id="recRespOutput">{}</pre>
      </section>
    </div>

    <!-- Tab 2: Interactive MCP Playground -->
    <div id="tab-playground" class="tab-pane">
      <section class="card">
        <h2>MCP Playground (Live POST /mcp tools/call)</h2>
        <div class="preset-row">
          <button class="sec" onclick="applyPreset('readonly')">1. Read-Only (system_info)</button>
          <button class="sec" onclick="applyPreset('oversized')">2. Oversized 60/40 (large_payload)</button>
          <button class="warn" onclick="applyPreset('highrisk')">3. High-Risk (drop_table &rarr; 202)</button>
          <button class="warn" onclick="applyPreset('sqli')">4. Destructive SQL (run_sql &rarr; 202)</button>
          <button class="err" onclick="applyPreset('ssrf')">5. SSRF Attack (169.254.169.254 &rarr; 403)</button>
        </div>
        <div class="row">
          <input id="pgTool" style="min-width:260px" value="readonly-local__system_info" placeholder="server__tool" />
          <input id="pgIdem" style="min-width:200px" placeholder="Idempotency-Key (auto if blank)" />
          <button id="pgRunBtn">Send tools/call</button>
          <span id="pgStatusBadge" class="pill hidden">-</span>
        </div>
        <textarea id="pgArgs" rows="4">{}</textarea>
        <pre id="pgOutput">// Response will appear here</pre>
      </section>
    </div>

    <!-- Tab 3: Jobs & FTS5 Artifact Search -->
    <div id="tab-jobs" class="tab-pane">
      <section class="card">
        <h2>Recent Jobs &amp; Offloaded Artifacts</h2>
        <table>
          <thead><tr><th>Job ID</th><th>Tool</th><th>Status</th><th>Attempts</th><th>Trace ID</th><th>Artifact</th></tr></thead>
          <tbody id="jobsBody"><tr><td colspan="6" class="sub">Connect to load jobs</td></tr></tbody>
        </table>
      </section>

      <section id="artifactSearchPanel" class="card">
        <h2>FTS5 Line-Level Artifact Search</h2>
        <div class="row">
          <input id="searchArtifactId" style="min-width:280px" placeholder="Artifact ID (click Search FTS5 on a job above)" />
          <input id="searchQuery" style="min-width:220px" placeholder="Keyword (e.g. ERROR or line 42)" />
          <button id="runArtifactSearchBtn">Search FTS5</button>
        </div>
        <pre id="artifactSearchOutput">// Matches will appear here</pre>
      </section>

      <section id="artifactPanel" class="card hidden">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <h2 style="margin:0">Full Artifact Payload</h2>
          <button id="closeArtifact" class="sec">Close</button>
        </div>
        <pre id="artifactContent"></pre>
      </section>
    </div>

    <!-- Tab 4: Dynamic Policies -->
    <div id="tab-policies" class="tab-pane">
      <section class="card">
        <h2>Dynamic Policy Rules (Hot-Reload, Admin Only)</h2>
        <div class="row">
          <input id="polServer" placeholder="Server (e.g. * or prod-db)" value="*" />
          <input id="polPattern" placeholder="Tool pattern (e.g. send_*)" />
          <select id="polAction">
            <option value="REQUIRE_APPROVAL">REQUIRE_APPROVAL</option>
            <option value="ALLOW">ALLOW</option>
          </select>
          <input id="polName" placeholder="Rule label (optional)" />
          <button id="addPolicyBtn">+ Add Rule</button>
        </div>
        <table>
          <thead><tr><th>Server</th><th>Pattern</th><th>Action</th><th>Rule</th><th>Delete</th></tr></thead>
          <tbody id="policiesBody"><tr><td colspan="5" class="sub">Connect to load policies</td></tr></tbody>
        </table>
      </section>
    </div>

    <!-- Tab 5: Audit Logs & OTel Traces -->
    <div id="tab-audit" class="tab-pane">
      <section class="card">
        <h2>Immutable Audit Log (Approver / Admin)</h2>
        <table>
          <thead><tr><th>Time</th><th>Action</th><th>Actor</th><th>Role</th><th>Resource</th><th>Outcome</th></tr></thead>
          <tbody id="auditBody"><tr><td colspan="6" class="sub">Connect as approver/admin to view audit logs</td></tr></tbody>
        </table>
      </section>
      <section class="card">
        <h2>OpenTelemetry GenAI Tool Spans</h2>
        <table>
          <thead><tr><th>Span</th><th>Tool</th><th>Status</th><th>Latency</th><th>Trace ID</th></tr></thead>
          <tbody id="tracesBody"><tr><td colspan="5" class="sub">Connect to load OTel spans</td></tr></tbody>
        </table>
      </section>
    </div>
  </div>

  <script>
    let accessToken = "";
    let sseAbort = null;
    let recordingsCache = [];
    let activeRecordingId = null;

    function esc(v) {
      return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
    }

    function activateTab(tabName) {
      document.querySelectorAll(".tab-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.tab === tabName);
      });
      document.querySelectorAll(".tab-pane").forEach((p) => {
        p.classList.toggle("active", p.id === "tab-" + tabName);
      });
    }

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.onclick = () => activateTab(btn.dataset.tab);
    });
    if (window.location.hash === "#recorder") activateTab("recorder");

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

    async function refresh() {
      if (!accessToken) return;
      const [metrics, approvalsRes, policiesRes, tracesRes] = await Promise.all([
        api("/api/metrics"),
        api("/api/approvals?status=PENDING"),
        api("/api/policies"),
        api("/api/traces?limit=30"),
      ]);

      document.getElementById("kpiPending").textContent = metrics.approvalsByStatus.PENDING || 0;
      document.getElementById("kpiSucceeded").textContent = metrics.jobsByStatus.SUCCEEDED || 0;
      document.getElementById("kpiFailed").textContent =
        (metrics.jobsByStatus.FAILED || 0) + (metrics.jobsByStatus.REJECTED || 0) + (metrics.jobsByStatus.EXPIRED || 0);
      document.getElementById("kpiArtifacts").textContent = metrics.artifactsOffloaded || 0;
      document.getElementById("upstreamsSummary").textContent =
        "Upstreams: " + ((metrics.upstreamServers || []).join(", ") || "none");
      document.getElementById("breakersPre").textContent = JSON.stringify(metrics.circuitBreakers, null, 2);

      const approvals = approvalsRes.approvals || [];
      document.getElementById("approvalsBody").innerHTML = approvals.length
        ? approvals.map((a) =>
            "<tr><td class='mono'>" + esc(a.id.slice(0, 8)) + "</td><td class='mono'>" + esc(a.jobId.slice(0, 8)) +
            "</td><td>" + esc(a.policyRule) + "</td><td>" + esc(a.createdAt) + "</td><td>" +
            "<button class='ok' onclick=\\"decide('" + esc(a.id) + "','APPROVED')\\">Approve</button> " +
            "<button class='err' onclick=\\"decide('" + esc(a.id) + "','REJECTED')\\">Reject</button>" +
            "</td></tr>"
          ).join("")
        : "<tr><td colspan='5' class='sub'>No pending approvals</td></tr>";

      const jobs = metrics.recentJobs || [];
      document.getElementById("jobsBody").innerHTML = jobs.length
        ? jobs.map((j) => {
            const artId = j.artifactUri ? j.artifactUri.split("/").pop() : "";
            return "<tr><td class='mono'>" + esc(j.id.slice(0, 8)) + "</td><td class='mono'>" +
              esc(j.serverName + "__" + j.toolName) +
              "</td><td><span class='pill " + esc(j.status) + "'>" + esc(j.status) + "</span></td><td>" +
              esc(j.attemptCount) + "</td><td class='mono'>" + esc(j.traceId || "-") + "</td><td>" +
              (j.artifactUri
                ? "<button class='sec' onclick=\\"viewArtifact('" + esc(j.artifactUri) + "')\\">View</button> " +
                  "<button class='sec' onclick=\\"selectArtifactForSearch('" + esc(artId) + "')\\">Search FTS5</button>"
                : "-") +
              "</td></tr>";
          }).join("")
        : "<tr><td colspan='6' class='sub'>No jobs yet</td></tr>";

      const rules = policiesRes.rules || [];
      document.getElementById("policiesBody").innerHTML = rules.length
        ? rules.map((r) =>
            "<tr><td class='mono'>" + esc(r.serverName) + "</td><td class='mono'>" + esc(r.toolPattern) +
            "</td><td><span class='pill " + (r.action === "ALLOW" ? "APPROVED" : "PENDING") + "'>" + esc(r.action) +
            "</span></td><td>" + esc(r.policyRule) + "</td><td>" +
            "<button class='err' onclick=\\"deletePolicy('" + esc(r.id) + "')\\">Delete</button>" +
            "</td></tr>"
          ).join("")
        : "<tr><td colspan='5' class='sub'>No custom tenant rules (using built-in defaults)</td></tr>";

      const spans = tracesRes.spans || [];
      document.getElementById("tracesBody").innerHTML = spans.length
        ? spans.map((s) => {
            const pct = Math.min(100, Math.max(4, Math.round((s.durationMs || 1) / 5)));
            const tool = (s.attributes && s.attributes["gen_ai.tool.name"]) || "-";
            return "<tr><td class='mono'>" + esc(s.name) + "</td><td class='mono'>" + esc(tool) +
              "</td><td><span class='pill " + esc(s.status) + "'>" + esc(s.status) + "</span></td><td>" +
              "<span class='bar-track'><span class='bar-fill' style='width:" + pct + "%'></span></span>" +
              esc(s.durationMs) + " ms</td><td class='mono'>" + esc((s.traceId || "").slice(0, 12)) + "</td></tr>";
          }).join("")
        : "<tr><td colspan='5' class='sub'>No GenAI spans recorded yet</td></tr>";

      // Audit logs require approver/admin; degrade gracefully for agent tokens
      try {
        const upRes = await api("/api/upstreams");
        const ups = upRes.upstreams || [];
        document.getElementById("upstreamsBody").innerHTML = ups.length
          ? ups.map((u) =>
              "<tr><td class='mono'>" + esc(u.name) + "</td><td>" + esc(u.transport) +
              "</td><td class='mono'>" + esc(u.target) + "</td><td>" + (u.connected ? "yes" : "lazy") +
              "</td><td><button class='sec' onclick=\\"probeUpstream('" + esc(u.name) + "')\\">Probe</button> " +
              "<button class='err' onclick=\\"deleteUpstream('" + esc(u.name) + "')\\">Delete</button></td></tr>"
            ).join("")
          : "<tr><td colspan='5' class='sub'>No upstream MCP servers registered</td></tr>";
      } catch {}

      try {
        await loadRecordings();
      } catch {}

      try {
        const auditRes = await api("/api/audit-logs?limit=40");
        const logs = auditRes.logs || [];
        document.getElementById("auditBody").innerHTML = logs.length
          ? logs.map((l) =>
              "<tr><td class='mono'>" + esc(l.createdAt) + "</td><td class='mono'>" + esc(l.action) +
              "</td><td>" + esc(l.actor) + "</td><td>" + esc(l.actorRole) +
              "</td><td class='mono'>" + esc(l.resourceType + ":" + (l.resourceId || "-")) +
              "</td><td><span class='pill " + esc(l.outcome) + "'>" + esc(l.outcome) + "</span></td></tr>"
            ).join("")
          : "<tr><td colspan='6' class='sub'>No audit entries yet</td></tr>";
      } catch (err) {
        document.getElementById("auditBody").innerHTML =
          "<tr><td colspan='6' class='sub'>" + esc(err.message) + "</td></tr>";
      }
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
      document.getElementById("recStatsBar").textContent =
        "Calls: " + (s.totalCalls || 0) +
        " · Errors: " + (s.errorCount || 0) +
        " · Blocked: " + (s.blockedCount || 0) +
        " · Avg: " + (s.avgDurationMs || 0) + "ms" +
        " · Est Tokens: ~" + (s.totalEstTokens || 0) +
        " (Saved ~" + (s.estSavedTokens || 0) + ")" +
        " · DLP Redactions: " + (s.totalDlpRedactions || 0);

      document.getElementById("recordingsBody").innerHTML = recordingsCache.length
        ? recordingsCache.map((r) => {
            const flags = [
              r.loopWarning ? "LOOP" : "",
              r.savedChars > 0 ? ("-" + r.savedChars + "c") : "",
              r.dlpRedactions > 0 ? ("DLP:" + r.dlpRedactions) : "",
              r.replayOfId ? "REPLAY" : "",
            ].filter(Boolean).join(" ");
            return "<tr><td class='mono'>" + esc(r.id.slice(0, 8)) + "</td><td class='mono'>" +
              esc(r.serverName + "__" + r.toolName) +
              "</td><td><span class='pill " + esc(r.status) + "'>" + esc(r.status) + "</span></td><td>" +
              esc(r.durationMs) + " ms</td><td>~" + esc(r.estTokens) + "</td><td class='mono'>" +
              esc(flags || "-") + "</td><td>" +
              "<button class='sec' onclick=\\"inspectRecording('" + esc(r.id) + "')\\">Inspect / Replay</button>" +
              "</td></tr>";
          }).join("")
        : "<tr><td colspan='7' class='sub'>No recordings yet. Wrap an MCP server with: mcp-gatekeeper wrap -- &lt;cmd&gt;</td></tr>";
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
      document.getElementById("recInspector").classList.remove("hidden");
    };

    document.getElementById("recFilterBtn").onclick = () => void loadRecordings();
    document.getElementById("recCloseBtn").onclick = () => {
      document.getElementById("recInspector").classList.add("hidden");
    };
    document.getElementById("recReplayBtn").onclick = async () => {
      if (!activeRecordingId) return;
      let args = {};
      try {
        args = JSON.parse(document.getElementById("recArgsEditor").value || "{}");
      } catch (e) {
        alert("Invalid JSON arguments: " + e.message);
        return;
      }
      try {
        const res = await api("/api/recordings/" + encodeURIComponent(activeRecordingId) + "/replay", {
          method: "POST",
          body: JSON.stringify({ arguments: args }),
        });
        document.getElementById("recRespOutput").textContent =
          "// Replayed -> " + res.replayed.id.slice(0, 8) + " (" + res.replayed.status + ", " +
          res.replayed.durationMs + "ms, changed=" + res.changed + ")\\n" +
          JSON.stringify(res.replayed.response ?? { error: res.replayed.errorMessage }, null, 2);
        await loadRecordings();
      } catch (err) {
        alert("Replay failed: " + err.message);
      }
    };
    document.getElementById("recCopyMdBtn").onclick = async () => {
      if (!activeRecordingId) return;
      const res = await fetch("/api/recordings/" + encodeURIComponent(activeRecordingId) + "/export?format=md", {
        headers: { authorization: "Bearer " + accessToken },
      });
      const md = await res.text();
      if (navigator.clipboard) await navigator.clipboard.writeText(md);
      document.getElementById("recRespOutput").textContent = md;
    };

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
      document.getElementById("pgTool").value = p.tool;
      document.getElementById("pgArgs").value = JSON.stringify(p.args, null, 2);
      document.getElementById("pgIdem").value = "pg-" + kind + "-" + Date.now();
    };

    document.getElementById("pgRunBtn").onclick = async () => {
      if (!accessToken) {
        document.getElementById("pgOutput").textContent = "Connect with a JWT first.";
        return;
      }
      const tool = document.getElementById("pgTool").value.trim();
      const idem = document.getElementById("pgIdem").value.trim() || ("pg-" + Date.now());
      let args = {};
      try {
        args = JSON.parse(document.getElementById("pgArgs").value || "{}");
      } catch (e) {
        document.getElementById("pgOutput").textContent = "Invalid JSON arguments: " + e.message;
        return;
      }
      const res = await fetch("/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + accessToken,
          "idempotency-key": idem,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
      });
      const text = await res.text();
      let parsed = text;
      try { parsed = JSON.parse(text); } catch {}
      const badge = document.getElementById("pgStatusBadge");
      badge.classList.remove("hidden", "SUCCEEDED", "PENDING_APPROVAL", "FAILED");
      badge.classList.add(res.status === 200 ? "SUCCEEDED" : res.status === 202 ? "PENDING_APPROVAL" : "FAILED");
      badge.textContent = "HTTP " + res.status;
      document.getElementById("pgOutput").textContent =
        typeof parsed === "string" ? parsed : JSON.stringify(parsed, null, 2);
      await refresh();
    };

    window.selectArtifactForSearch = (artifactId) => {
      document.getElementById("searchArtifactId").value = artifactId;
      document.getElementById("searchQuery").focus();
    };

    document.getElementById("runArtifactSearchBtn").onclick = async () => {
      const id = document.getElementById("searchArtifactId").value.trim();
      const q = document.getElementById("searchQuery").value.trim();
      if (!id || !q) return;
      try {
        const res = await api("/api/artifacts/" + encodeURIComponent(id) + "/search?q=" + encodeURIComponent(q) + "&context=1");
        document.getElementById("artifactSearchOutput").textContent = JSON.stringify(res, null, 2);
      } catch (err) {
        document.getElementById("artifactSearchOutput").textContent = "Search failed: " + err.message;
      }
    };

    window.deletePolicy = async (id) => {
      try {
        await api("/api/policies/" + id, { method: "DELETE" });
        await refresh();
      } catch (err) {
        alert(err.message);
      }
    };

    window.probeUpstream = async (name) => {
      try {
        const res = await api("/api/upstreams/" + encodeURIComponent(name) + "/probe", { method: "POST" });
        alert(res.ok ? ("OK (" + res.latencyMs + "ms): " + res.toolCount + " tools [" + res.tools.join(", ") + "]") : ("Probe failed: " + res.error));
        await refresh();
      } catch (err) {
        alert(err.message);
      }
    };

    window.deleteUpstream = async (name) => {
      try {
        await api("/api/upstreams/" + encodeURIComponent(name), { method: "DELETE" });
        await refresh();
      } catch (err) {
        alert(err.message);
      }
    };

    document.getElementById("addUpstreamBtn").onclick = async () => {
      const name = document.getElementById("upName").value.trim();
      const transport = document.getElementById("upTransport").value;
      const target = document.getElementById("upTarget").value.trim();
      if (!name || !target) return;
      const body = transport === "streamable-http"
        ? { name, transport, url: target }
        : { name, transport, command: target };
      try {
        await api("/api/upstreams", { method: "POST", body: JSON.stringify(body) });
        document.getElementById("upName").value = "";
        document.getElementById("upTarget").value = "";
        await refresh();
      } catch (err) {
        alert(err.message);
      }
    };

    document.getElementById("addPolicyBtn").onclick = async () => {
      const serverName = document.getElementById("polServer").value.trim() || "*";
      const toolPattern = document.getElementById("polPattern").value.trim();
      const action = document.getElementById("polAction").value;
      const policyRule = document.getElementById("polName").value.trim();
      if (!toolPattern) return;
      try {
        await api("/api/policies", {
          method: "POST",
          body: JSON.stringify({ serverName, toolPattern, action, ...(policyRule ? { policyRule } : {}) }),
        });
        document.getElementById("polPattern").value = "";
        await refresh();
      } catch (err) {
        alert(err.message);
      }
    };

    window.decide = async (id, decision) => {
      try {
        await api("/api/approvals/" + id + "/decision", {
          method: "POST",
          body: JSON.stringify({ decision, reason: "Decided via Dashboard" }),
        });
        await refresh();
      } catch (err) {
        alert(err.message);
      }
    };

    window.viewArtifact = async (uri) => {
      const data = await api(uri);
      document.getElementById("artifactContent").textContent =
        typeof data === "string" ? data : JSON.stringify(data, null, 2);
      document.getElementById("artifactPanel").classList.remove("hidden");
    };

    document.getElementById("closeArtifact").onclick = () => {
      document.getElementById("artifactPanel").classList.add("hidden");
    };

    document.getElementById("sseToggleBtn").onclick = () => {
      if (sseAbort) stopSse();
      else void startSse();
    };

    document.getElementById("loginBtn").onclick = async () => {
      const tenantId = document.getElementById("tenantId").value.trim();
      const subject = document.getElementById("subject").value.trim();
      const role = document.getElementById("role").value;
      const apiKey = document.getElementById("apiKey").value.trim();
      try {
        const pair = await api("/api/auth/token", {
          method: "POST",
          headers: { "x-api-key": apiKey },
          body: JSON.stringify({ tenantId, subject, role }),
        });
        accessToken = pair.accessToken;
        document.getElementById("statusText").textContent =
          "Connected: " + tenantId + " (" + subject + " · " + role + ")";
        await refresh();
        void startSse();
      } catch (err) {
        document.getElementById("statusText").textContent = "Auth failed: " + err.message;
      }
    };

    document.getElementById("refreshBtn").onclick = () => refresh();
  </script>
</body>
</html>`;

/**
 * Serves the optional API-first Gateway Dashboard UI at GET /dashboard.
 */
export function registerDashboardRoute(app: FastifyInstance): void {
  app.get("/dashboard", async (_request, reply) => {
    return reply.code(200).header("content-type", "text/html; charset=utf-8").send(DASHBOARD_HTML);
  });
}
