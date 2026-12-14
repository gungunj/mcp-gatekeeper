import type { FastifyInstance } from "fastify";

const DASHBOARD_HTML = `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>MCP-Gatekeeper Dashboard</title>
  <style>
    :root, [data-theme="dark"] {
      --bg: #080c14;
      --bg-elevated: #0f1623;
      --card: #111927;
      --card-hover: #162033;
      --surface: #0b111d;
      --border: rgba(148, 163, 184, 0.14);
      --border-strong: rgba(148, 163, 184, 0.26);
      --text: #f1f5f9;
      --text-secondary: #cbd5e1;
      --muted: #8494ad;
      --accent: #38bdf8;
      --accent-soft: rgba(56, 189, 248, 0.14);
      --accent-fg: #082f49;
      --ok: #22c55e;
      --ok-bg: rgba(34, 197, 94, 0.14);
      --ok-text: #86efac;
      --warn: #f59e0b;
      --warn-bg: rgba(245, 158, 11, 0.15);
      --warn-text: #fde68a;
      --err: #ef4444;
      --err-bg: rgba(239, 68, 68, 0.15);
      --err-text: #fca5a5;
      --code-bg: #060911;
      --shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
      --topbar-bg: rgba(8, 12, 20, 0.82);
    }

    [data-theme="light"] {
      --bg: #f4f6fa;
      --bg-elevated: #ffffff;
      --card: #ffffff;
      --card-hover: #f8fafc;
      --surface: #f1f5f9;
      --border: rgba(15, 23, 42, 0.1);
      --border-strong: rgba(15, 23, 42, 0.2);
      --text: #0f172a;
      --text-secondary: #334155;
      --muted: #64748b;
      --accent: #0284c7;
      --accent-soft: rgba(2, 132, 199, 0.12);
      --accent-fg: #ffffff;
      --ok: #16a34a;
      --ok-bg: rgba(22, 163, 74, 0.12);
      --ok-text: #15803d;
      --warn: #d97706;
      --warn-bg: rgba(217, 119, 6, 0.14);
      --warn-text: #b45309;
      --err: #dc2626;
      --err-bg: rgba(220, 38, 38, 0.12);
      --err-text: #b91c1c;
      --code-bg: #0f172a;
      --shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
      --topbar-bg: rgba(244, 246, 250, 0.85);
    }

    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }

    /* Ambient top glow in dark mode */
    [data-theme="dark"] body::before {
      content: "";
      position: fixed;
      inset: 0 0 auto 0;
      height: 280px;
      background: radial-gradient(60% 100% at 50% 0%, rgba(56, 189, 248, 0.12), transparent 70%);
      pointer-events: none;
      z-index: 0;
    }

    .topbar {
      position: sticky;
      top: 0;
      z-index: 40;
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      background: var(--topbar-bg);
      border-bottom: 1px solid var(--border);
    }
    .topbar-inner {
      max-width: 1280px;
      margin: 0 auto;
      padding: 12px 24px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .brand-icon {
      width: 34px;
      height: 34px;
      border-radius: 9px;
      background: linear-gradient(135deg, #0284c7, #38bdf8);
      display: grid;
      place-items: center;
      color: #fff;
      box-shadow: 0 4px 14px rgba(56, 189, 248, 0.35);
      flex-shrink: 0;
    }
    .brand h1 {
      margin: 0;
      font-size: 16px;
      font-weight: 700;
      letter-spacing: -0.01em;
      line-height: 1.2;
    }
    .brand .sub {
      font-size: 12px;
      color: var(--muted);
      margin-top: 1px;
    }
    .topbar-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .status-chip {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      border-radius: 999px;
      background: var(--card);
      border: 1px solid var(--border);
      font-size: 12px;
      color: var(--text-secondary);
      max-width: 320px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .live-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--muted);
      flex-shrink: 0;
    }
    .live-dot.connected {
      background: var(--accent);
    }
    .live-dot.on {
      background: var(--ok);
      box-shadow: 0 0 0 3px var(--ok-bg);
      animation: pulse 2s infinite;
    }
    @keyframes pulse {
      0%, 100% { box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.5); }
      50% { box-shadow: 0 0 0 5px rgba(34, 197, 94, 0); }
    }

    .wrap {
      position: relative;
      z-index: 1;
      max-width: 1280px;
      margin: 0 auto;
      padding: 20px 24px 64px;
    }

    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 18px 20px;
      margin-bottom: 16px;
      box-shadow: var(--shadow);
    }
    .card-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }
    .card-header h2 {
      margin: 0;
      font-size: 15px;
      font-weight: 650;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    h2 {
      margin: 0 0 12px;
      font-size: 15px;
      font-weight: 650;
    }
    .sub {
      color: var(--muted);
      font-size: 12.5px;
    }

    /* Auth connection panel */
    .auth-panel {
      background: var(--card);
      border: 1px solid var(--border-strong);
      border-radius: 12px;
      padding: 16px 18px;
      margin-bottom: 18px;
      box-shadow: var(--shadow);
    }
    .auth-panel.collapsed {
      display: none;
    }
    .auth-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 10px;
      align-items: end;
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .field label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted);
    }
    .input-group {
      position: relative;
      display: flex;
      align-items: center;
    }
    .input-group input {
      width: 100%;
      padding-right: 36px;
    }
    .input-eye {
      position: absolute;
      right: 6px;
      background: transparent;
      border: none;
      color: var(--muted);
      padding: 4px 6px;
      cursor: pointer;
      font-size: 12px;
    }
    .input-eye:hover { color: var(--text); }

    /* Form controls & buttons */
    input, select, textarea, button {
      padding: 8px 11px;
      border-radius: 8px;
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--text);
      font-size: 13px;
      font-family: inherit;
      transition: border-color 0.15s ease, background-color 0.15s ease, opacity 0.15s ease, transform 0.08s ease;
    }
    input:focus, select:focus, textarea:focus {
      outline: none;
      border-color: var(--accent);
      box-shadow: 0 0 0 3px var(--accent-soft);
    }
    textarea {
      width: 100%;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12.5px;
      line-height: 1.5;
      resize: vertical;
    }
    button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      background: var(--accent);
      color: var(--accent-fg);
      border: 1px solid transparent;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
    }
    button:hover:not(:disabled) { opacity: 0.9; }
    button:active:not(:disabled) { transform: translateY(1px); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    button.sec {
      background: var(--surface);
      color: var(--text);
      border-color: var(--border-strong);
    }
    button.sec:hover:not(:disabled) { background: var(--card-hover); border-color: var(--accent); }
    button.ghost {
      background: transparent;
      color: var(--text-secondary);
      border-color: transparent;
    }
    button.ghost:hover:not(:disabled) { background: var(--surface); color: var(--text); }
    button.ok { background: var(--ok); color: #052e16; }
    button.err { background: var(--err); color: #fff; }
    button.warn { background: var(--warn); color: #451a03; }
    button.sm { padding: 5px 9px; font-size: 12px; border-radius: 6px; }
    button.icon-btn { padding: 7px 9px; }

    /* KPI Grid */
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 12px;
      margin-bottom: 18px;
    }
    .kpi-card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 15px 18px;
      cursor: pointer;
      position: relative;
      overflow: hidden;
      transition: border-color 0.15s ease, transform 0.15s ease, background-color 0.15s ease;
    }
    .kpi-card:hover {
      border-color: var(--border-strong);
      background: var(--card-hover);
      transform: translateY(-1px);
    }
    .kpi-card.alert-warn {
      border-color: rgba(245, 158, 11, 0.5);
      box-shadow: inset 0 0 0 1px rgba(245, 158, 11, 0.15);
    }
    .kpi-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      color: var(--muted);
      font-size: 12px;
      font-weight: 500;
    }
    .kpi-icon {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      display: grid;
      place-items: center;
      background: var(--surface);
      color: var(--accent);
    }
    .kpi-icon.warn { background: var(--warn-bg); color: var(--warn); }
    .kpi-icon.ok { background: var(--ok-bg); color: var(--ok); }
    .kpi-icon.err { background: var(--err-bg); color: var(--err); }
    .kpi-val {
      font-size: 28px;
      font-weight: 750;
      letter-spacing: -0.02em;
      margin-top: 8px;
      line-height: 1.1;
    }
    .kpi-foot {
      margin-top: 6px;
      font-size: 11.5px;
      color: var(--muted);
    }

    /* Tabs */
    .tabs-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      border-bottom: 1px solid var(--border);
      margin-bottom: 18px;
      padding-bottom: 10px;
    }
    .tabs {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    .tab-btn {
      background: transparent;
      color: var(--muted);
      border: 1px solid transparent;
      padding: 8px 13px;
      border-radius: 8px;
      font-weight: 600;
      font-size: 13px;
    }
    .tab-btn:hover {
      background: var(--card);
      color: var(--text);
    }
    .tab-btn.active {
      background: var(--accent-soft);
      color: var(--accent);
      border-color: rgba(56, 189, 248, 0.3);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 18px;
      height: 18px;
      padding: 0 5px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      background: var(--surface);
      color: var(--text-secondary);
      border: 1px solid var(--border);
    }
    .badge.warn {
      background: var(--warn-bg);
      color: var(--warn-text);
      border-color: rgba(245, 158, 11, 0.35);
    }
    .tab-pane { display: none; animation: fadeIn 0.16s ease; }
    .tab-pane.active { display: block; }
    @keyframes fadeIn {
      from { opacity: 0; transform: translateY(3px); }
      to { opacity: 1; transform: translateY(0); }
    }

    /* Tables */
    .table-wrap {
      width: 100%;
      overflow-x: auto;
      border: 1px solid var(--border);
      border-radius: 10px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }
    th, td {
      text-align: left;
      padding: 10px 12px;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }
    tbody tr:last-child td { border-bottom: none; }
    tbody tr:hover { background: var(--card-hover); }
    tbody tr.selected { background: var(--accent-soft); }
    th {
      color: var(--muted);
      font-weight: 600;
      font-size: 11.5px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      background: var(--surface);
      white-space: nowrap;
    }

    /* Status pills */
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 650;
      letter-spacing: 0.02em;
      background: var(--surface);
      color: var(--text-secondary);
      border: 1px solid var(--border);
      white-space: nowrap;
    }
    .pill.SUCCEEDED, .pill.APPROVED, .pill.CLOSED, .pill.ALLOW, .pill.ALLOWED, .pill.OK {
      background: var(--ok-bg);
      color: var(--ok-text);
      border-color: rgba(34, 197, 94, 0.28);
    }
    .pill.PENDING_APPROVAL, .pill.PENDING, .pill.HALF_OPEN, .pill.QUEUED, .pill.RUNNING, .pill.REQUIRE_APPROVAL {
      background: var(--warn-bg);
      color: var(--warn-text);
      border-color: rgba(245, 158, 11, 0.32);
    }
    .pill.FAILED, .pill.REJECTED, .pill.EXPIRED, .pill.OPEN, .pill.DENY, .pill.DENIED, .pill.ERROR, .pill.BLOCKED, .pill.LOOP_DETECTED {
      background: var(--err-bg);
      color: var(--err-text);
      border-color: rgba(239, 68, 68, 0.32);
    }

    /* Code / pre blocks */
    pre {
      background: var(--code-bg);
      color: #e2e8f0;
      padding: 13px 14px;
      border-radius: 9px;
      overflow: auto;
      max-height: 400px;
      font-size: 12px;
      line-height: 1.55;
      margin: 8px 0 0;
      border: 1px solid var(--border);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    .mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12px;
    }
    .copyable {
      cursor: pointer;
      border-bottom: 1px dashed var(--border-strong);
      transition: color 0.12s;
    }
    .copyable:hover { color: var(--accent); border-bottom-color: var(--accent); }

    /* Layout helpers */
    .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 12px; }
    .preset-row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 14px; }
    .preset-btn.active {
      border-color: var(--accent);
      box-shadow: 0 0 0 2px var(--accent-soft);
    }
    .spacer { flex: 1; }
    .hidden { display: none !important; }

    /* Stats chips */
    .stats-strip {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }
    .stat-chip {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 6px 11px;
      font-size: 12px;
      color: var(--muted);
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .stat-chip strong {
      color: var(--text);
      font-weight: 700;
    }

    /* Circuit breaker grid */
    .breaker-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 10px;
      margin-top: 12px;
    }
    .breaker-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
    }
    .breaker-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 8px;
    }
    .breaker-meta {
      font-size: 12px;
      color: var(--muted);
      display: flex;
      justify-content: space-between;
    }

    /* Latency bar */
    .bar-track {
      width: 110px;
      height: 7px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 999px;
      overflow: hidden;
      display: inline-block;
      vertical-align: middle;
      margin-right: 8px;
    }
    .bar-fill {
      height: 100%;
      background: linear-gradient(90deg, var(--accent), #818cf8);
      border-radius: 999px;
    }

    /* Details toggle */
    details { margin-top: 12px; }
    details summary {
      cursor: pointer;
      font-size: 12px;
      color: var(--muted);
      user-select: none;
    }
    details summary:hover { color: var(--text); }

    /* Empty state */
    .empty-cell {
      text-align: center;
      padding: 28px 16px !important;
      color: var(--muted);
      font-size: 13px;
    }

    /* Toast notifications */
    .toast-stack {
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 100;
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-width: 380px;
    }
    .toast {
      background: var(--bg-elevated);
      color: var(--text);
      border: 1px solid var(--border-strong);
      border-left: 3px solid var(--accent);
      border-radius: 10px;
      padding: 10px 14px;
      font-size: 13px;
      box-shadow: var(--shadow);
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
      animation: slideIn 0.2s ease;
    }
    .toast.ok { border-left-color: var(--ok); }
    .toast.err { border-left-color: var(--err); }
    .toast.warn { border-left-color: var(--warn); }
    @keyframes slideIn {
      from { opacity: 0; transform: translateY(10px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .kbd {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      padding: 1px 5px;
      border-radius: 4px;
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--muted);
    }

    @media (max-width: 720px) {
      .topbar-inner, .wrap { padding-left: 14px; padding-right: 14px; }
      .status-chip { max-width: 100%; }
    }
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
    let accessToken = "";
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
    };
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
