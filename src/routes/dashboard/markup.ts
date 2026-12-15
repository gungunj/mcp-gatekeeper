export const DASHBOARD_HEAD_PREFIX = `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>MCP-Gatekeeper Dashboard</title>
  <style>
`;
export const DASHBOARD_MARKUP_MIDDLE = `
  </style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <div class="brand-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
            <path d="M9 12l2 2 4-4"/>
          </svg>
        </div>
        <div>
          <h1>MCP-Gatekeeper Dashboard</h1>
          <div class="sub">Approvals · Flight Recorder · MCP Playground · FTS5 Artifacts · Dynamic Policies · Audit &amp; OTel</div>
        </div>
      </div>

      <div class="topbar-actions">
        <div class="status-chip" id="statusChip" title="Connection status">
          <span id="liveDot" class="live-dot"></span>
          <span id="statusText">Not authenticated</span>
        </div>
        <button id="authToggleBtn" class="sec sm">Connection</button>
        <button id="refreshBtn" class="sec sm" title="Refresh all views">Refresh</button>
        <button id="sseToggleBtn" class="sec sm" title="Toggle live SSE updates">SSE: Off</button>
        <button id="themeToggleBtn" class="sec sm icon-btn" title="Toggle light/dark theme" aria-label="Toggle theme">☀</button>
      </div>
    </div>
  </header>

  <main class="wrap">
    <!-- Collapsible Connection Bar -->
    <section id="authPanel" class="auth-panel">
      <div class="card-header" style="margin-bottom:10px">
        <h2>Session Authentication (JWT Bootstrap)</h2>
        <div class="row" style="margin-bottom:0">
          <button id="disconnectBtn" class="sec sm hidden">Disconnect</button>
        </div>
      </div>
      <div class="auth-grid">
        <div class="field">
          <label for="tenantId">Tenant ID</label>
          <input id="tenantId" placeholder="demo-tenant" value="demo-tenant" />
        </div>
        <div class="field">
          <label for="subject">Subject</label>
          <input id="subject" placeholder="admin" value="admin" />
        </div>
        <div class="field">
          <label for="role">Role</label>
          <select id="role">
            <option value="admin">admin</option>
            <option value="approver">approver</option>
            <option value="agent">agent</option>
          </select>
        </div>
        <div class="field">
          <label for="apiKey">X-API-Key</label>
          <div class="input-group">
            <input id="apiKey" type="password" placeholder="X-API-Key" value="dev-bootstrap-key-change-me" />
            <button type="button" id="toggleApiKeyBtn" class="input-eye" title="Show/Hide API key">Show</button>
          </div>
        </div>
        <div class="field">
          <label>&nbsp;</label>
          <button id="loginBtn">Mint JWT &amp; Connect</button>
        </div>
      </div>
    </section>

    <!-- KPI Cards -->
    <section class="kpi-grid">
      <div class="kpi-card" id="kpiCardPending" onclick="activateTab('overview')">
        <div class="kpi-top">
          <span>Pending Approvals</span>
          <span class="kpi-icon warn" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
          </span>
        </div>
        <div id="kpiPending" class="kpi-val">-</div>
        <div class="kpi-foot">Human-in-the-loop queue</div>
      </div>

      <div class="kpi-card" onclick="activateTab('jobs')">
        <div class="kpi-top">
          <span>Succeeded Jobs</span>
          <span class="kpi-icon ok" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
          </span>
        </div>
        <div id="kpiSucceeded" class="kpi-val">-</div>
        <div class="kpi-foot">Completed MCP tool executions</div>
      </div>

      <div class="kpi-card" onclick="activateTab('jobs')">
        <div class="kpi-top">
          <span>Failed / Rejected / Expired</span>
          <span class="kpi-icon err" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
          </span>
        </div>
        <div id="kpiFailed" class="kpi-val">-</div>
        <div class="kpi-foot">Blocked or errored executions</div>
      </div>

      <div class="kpi-card" onclick="activateTab('jobs')">
        <div class="kpi-top">
          <span>60/40 Artifacts Offloaded</span>
          <span class="kpi-icon" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          </span>
        </div>
        <div id="kpiArtifacts" class="kpi-val">-</div>
        <div class="kpi-foot">Compressed &amp; FTS5-indexed payloads</div>
      </div>
    </section>

    <!-- Navigation Tabs -->
    <div class="tabs-bar">
      <nav class="tabs" id="tabNav" role="tablist">
        <button class="tab-btn active" data-tab="overview">Approvals &amp; Breakers <span id="badgePending" class="badge hidden">0</span></button>
        <button class="tab-btn" data-tab="recorder">Flight Recorder <span id="badgeRecorder" class="badge hidden">0</span></button>
        <button class="tab-btn" data-tab="playground">MCP Playground</button>
        <button class="tab-btn" data-tab="jobs">Jobs &amp; FTS5 Search <span id="badgeJobs" class="badge hidden">0</span></button>
        <button class="tab-btn" data-tab="policies">Dynamic Policies <span id="badgePolicies" class="badge hidden">0</span></button>
        <button class="tab-btn" data-tab="audit">Audit &amp; OTel Traces</button>
      </nav>
      <div class="sub" id="lastUpdated">Idle</div>
    </div>

    <!-- Tab 1: Approvals & Circuit Breakers -->
    <div id="tab-overview" class="tab-pane active">
      <section class="card">
        <div class="card-header">
          <h2>Pending Approval Queue</h2>
          <div class="row" style="margin-bottom:0">
            <input id="approvalReason" style="min-width:220px" placeholder="Optional decision reason..." />
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Approval ID</th><th>Job ID</th><th>Policy Rule</th><th>Created</th><th>Action</th></tr></thead>
            <tbody id="approvalsBody"><tr><td colspan="5" class="empty-cell">Connect to load pending approvals</td></tr></tbody>
          </table>
        </div>
      </section>

      <section class="card">
        <div class="card-header">
          <h2>Registered Upstreams &amp; Circuit Breakers</h2>
          <div id="upstreamsSummary" class="sub">Upstreams: -</div>
        </div>
        <div class="row">
          <input id="upName" placeholder="Name (e.g. billing-mcp)" />
          <select id="upTransport">
            <option value="streamable-http">streamable-http</option>
            <option value="stdio">stdio</option>
          </select>
          <input id="upTarget" style="min-width:260px; flex:1" placeholder="URL (https://...) or stdio command" />
          <button id="addUpstreamBtn">+ Register Upstream</button>
        </div>
        <div class="table-wrap" style="margin-bottom:14px">
          <table>
            <thead><tr><th>Name</th><th>Transport</th><th>Target</th><th>Status</th><th>Action</th></tr></thead>
            <tbody id="upstreamsBody"><tr><td colspan="5" class="empty-cell">Connect to load registered upstreams</td></tr></tbody>
          </table>
        </div>
        <div id="breakersGrid" class="breaker-grid"></div>
        <details>
          <summary>Raw circuit breaker snapshot (JSON)</summary>
          <pre id="breakersPre">{}</pre>
        </details>
      </section>
    </div>

    <!-- Tab 2: MCP Flight Recorder -->
    <div id="tab-recorder" class="tab-pane">
      <section class="card">
        <div class="card-header">
          <h2>MCP Flight Recorder <span class="sub" style="font-weight:400">(Live timeline from <code class="mono">mcp-gatekeeper wrap</code>)</span></h2>
        </div>
        <div id="recStatsBar" class="stats-strip">
          <span class="stat-chip">Connect to load recordings</span>
        </div>
        <div class="row">
          <input id="recSearch" style="min-width:260px; flex:1" placeholder="Search tool, server, args, error... (Press Enter)" />
          <select id="recStatus">
            <option value="">All statuses</option>
            <option value="OK">OK</option>
            <option value="ERROR">ERROR</option>
            <option value="BLOCKED">BLOCKED</option>
            <option value="LOOP_DETECTED">LOOP_DETECTED</option>
          </select>
          <button id="recFilterBtn">Filter</button>
          <button id="recResetBtn" class="sec">Reset</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>ID</th><th>Server / Tool</th><th>Status</th><th>Latency</th><th>Tokens</th><th>Flags</th><th>Actions</th></tr></thead>
            <tbody id="recordingsBody"><tr><td colspan="7" class="empty-cell">Connect to load Flight Recorder timeline</td></tr></tbody>
          </table>
        </div>
      </section>

      <section id="recInspector" class="card hidden">
        <div class="card-header">
          <h2 id="recInspectorTitle">Recording Inspector</h2>
          <div class="row" style="margin-bottom:0">
            <button id="recFormatBtn" class="sec sm">Format JSON</button>
            <button id="recReplayBtn" class="ok sm">Replay with Edited Args</button>
            <button id="recCopyMdBtn" class="sec sm">Copy Sanitized Markdown</button>
            <button id="recCloseBtn" class="sec sm">Close</button>
          </div>
        </div>
        <div class="sub" style="margin-bottom:6px">Arguments (edit JSON to debug &amp; replay):</div>
        <textarea id="recArgsEditor" rows="5">{}</textarea>
        <div class="sub" style="margin-top:12px">Response / Replay Output (DLP-Sanitized):</div>
        <pre id="recRespOutput">{}</pre>
      </section>
    </div>

    <!-- Tab 3: Interactive MCP Playground -->
    <div id="tab-playground" class="tab-pane">
      <section class="card">
        <div class="card-header">
          <h2>MCP Playground <span class="sub" style="font-weight:400">(Live <code class="mono">POST /mcp tools/call</code>)</span></h2>
          <div class="sub">Shortcut: <span class="kbd">Ctrl/⌘ + Enter</span> to send</div>
        </div>
        <div class="preset-row">
          <button class="sec sm preset-btn" data-preset="readonly" onclick="applyPreset('readonly')">1. Read-Only (system_info)</button>
          <button class="sec sm preset-btn" data-preset="oversized" onclick="applyPreset('oversized')">2. Oversized 60/40 (large_payload)</button>
          <button class="warn sm preset-btn" data-preset="highrisk" onclick="applyPreset('highrisk')">3. High-Risk (drop_table &rarr; 202)</button>
          <button class="warn sm preset-btn" data-preset="sqli" onclick="applyPreset('sqli')">4. Destructive SQL (run_sql &rarr; 202)</button>
          <button class="err sm preset-btn" data-preset="ssrf" onclick="applyPreset('ssrf')">5. SSRF Attack (169.254.169.254 &rarr; 403)</button>
        </div>
        <div class="row">
          <input id="pgTool" style="min-width:260px; flex:1" value="readonly-local__system_info" placeholder="server__tool" />
          <input id="pgIdem" style="min-width:200px" placeholder="Idempotency-Key (auto if blank)" />
          <button id="pgRunBtn">Send tools/call</button>
          <button id="pgFormatBtn" class="sec sm">Format JSON</button>
          <span id="pgStatusBadge" class="pill hidden">-</span>
          <span id="pgLatency" class="sub hidden"></span>
        </div>
        <textarea id="pgArgs" rows="5">{}</textarea>
        <div class="row" style="margin-top:10px; margin-bottom:0">
          <span class="sub">Response</span>
          <span class="spacer"></span>
          <button id="pgCopyBtn" class="sec sm">Copy</button>
          <button id="pgClearBtn" class="sec sm">Clear</button>
        </div>
        <pre id="pgOutput">// Response will appear here</pre>
      </section>
    </div>

    <!-- Tab 4: Jobs & FTS5 Artifact Search -->
    <div id="tab-jobs" class="tab-pane">
      <section class="card">
        <div class="card-header">
          <h2>Recent Jobs &amp; Offloaded Artifacts</h2>
          <div class="row" style="margin-bottom:0">
            <input id="jobsSearch" placeholder="Filter tool or trace..." style="min-width:190px" />
            <select id="jobsStatusFilter">
              <option value="">All statuses</option>
              <option value="SUCCEEDED">SUCCEEDED</option>
              <option value="PENDING_APPROVAL">PENDING_APPROVAL</option>
              <option value="QUEUED">QUEUED</option>
              <option value="RUNNING">RUNNING</option>
              <option value="FAILED">FAILED</option>
              <option value="REJECTED">REJECTED</option>
              <option value="EXPIRED">EXPIRED</option>
            </select>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Job ID</th><th>Tool</th><th>Status</th><th>Attempts</th><th>Trace ID</th><th>Artifact</th></tr></thead>
            <tbody id="jobsBody"><tr><td colspan="6" class="empty-cell">Connect to load recent jobs</td></tr></tbody>
          </table>
        </div>
      </section>

      <section id="artifactSearchPanel" class="card">
        <div class="card-header">
          <h2>FTS5 Line-Level Artifact Search</h2>
          <button id="copySearchBtn" class="sec sm">Copy Results</button>
        </div>
        <div class="row">
          <input id="searchArtifactId" style="min-width:280px; flex:1" placeholder="Artifact ID (click Search FTS5 on a job above)" />
          <input id="searchQuery" style="min-width:220px; flex:1" placeholder="Keyword (e.g. ERROR or line 42)" />
          <button id="runArtifactSearchBtn">Search FTS5</button>
        </div>
        <pre id="artifactSearchOutput">// Matches will appear here</pre>
      </section>

      <section id="artifactPanel" class="card hidden">
        <div class="card-header">
          <h2>Full Artifact Payload</h2>
          <div class="row" style="margin-bottom:0">
            <button id="copyArtifactBtn" class="sec sm">Copy</button>
            <button id="closeArtifact" class="sec sm">Close</button>
          </div>
        </div>
        <pre id="artifactContent"></pre>
      </section>
    </div>

    <!-- Tab 5: Dynamic Policies -->
    <div id="tab-policies" class="tab-pane">
      <section class="card">
        <div class="card-header">
          <h2>Dynamic Policy Rules <span class="sub" style="font-weight:400">(Hot-Reload, Admin Only)</span></h2>
        </div>
        <div class="row">
          <input id="polServer" placeholder="Server (e.g. * or prod-db)" value="*" />
          <input id="polPattern" style="min-width:200px; flex:1" placeholder="Tool pattern (e.g. send_*)" />
          <select id="polAction">
            <option value="REQUIRE_APPROVAL">REQUIRE_APPROVAL</option>
            <option value="ALLOW">ALLOW</option>
          </select>
          <input id="polName" placeholder="Rule label (optional)" />
          <button id="addPolicyBtn">+ Add Rule</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Server</th><th>Pattern</th><th>Action</th><th>Rule</th><th>Delete</th></tr></thead>
            <tbody id="policiesBody"><tr><td colspan="5" class="empty-cell">Connect to load dynamic policies</td></tr></tbody>
          </table>
        </div>
      </section>
    </div>

    <!-- Tab 6: Audit Logs & OTel Traces -->
    <div id="tab-audit" class="tab-pane">
      <section class="card">
        <div class="card-header">
          <h2>Immutable Audit Log <span class="sub" style="font-weight:400">(Approver / Admin)</span></h2>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Time</th><th>Action</th><th>Actor</th><th>Role</th><th>Resource</th><th>Outcome</th></tr></thead>
            <tbody id="auditBody"><tr><td colspan="6" class="empty-cell">Connect as approver/admin to view audit logs</td></tr></tbody>
          </table>
        </div>
      </section>

      <section class="card">
        <div class="card-header">
          <h2>OpenTelemetry GenAI Tool Spans</h2>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Span</th><th>Tool</th><th>Status</th><th>Latency</th><th>Trace ID</th></tr></thead>
            <tbody id="tracesBody"><tr><td colspan="5" class="empty-cell">Connect to load OTel spans</td></tr></tbody>
          </table>
        </div>
      </section>
    </div>
  </main>

  <div id="toastStack" class="toast-stack" aria-live="polite"></div>

  <script>
`;
export const DASHBOARD_TAIL = `
  </script>
</body>
</html>`;
