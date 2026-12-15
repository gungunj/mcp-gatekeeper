export const DASHBOARD_CSS = `    :root, [data-theme="dark"] {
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
    }`;
