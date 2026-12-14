import type { FastifyInstance } from "fastify";

const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>MCP-Gatekeeper Dashboard</title>
  <style>
    :root { --bg:#0f172a; --card:#1e293b; --muted:#94a3b8; --text:#f8fafc; --ok:#22c55e; --warn:#f59e0b; --err:#ef4444; --accent:#38bdf8; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; background:var(--bg); color:var(--text); }
    .wrap { max-width:1120px; margin:0 auto; padding:24px; }
    header { display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:20px; }
    h1 { margin:0; font-size:22px; }
    .sub { color:var(--muted); font-size:13px; }
    .bar, .card { background:var(--card); border:1px solid #334155; border-radius:10px; padding:16px; margin-bottom:16px; }
    .bar { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
    input, button { padding:8px 12px; border-radius:6px; border:1px solid #475569; background:#0f172a; color:var(--text); font-size:13px; }
    button { background:var(--accent); color:#0f172a; border:none; font-weight:600; cursor:pointer; }
    button.sec { background:#334155; color:var(--text); }
    button.ok { background:var(--ok); color:#052e16; }
    button.err { background:var(--err); color:#fff; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:12px; margin-bottom:16px; }
    .kpi { font-size:26px; font-weight:700; margin-top:6px; }
    table { width:100%; border-collapse:collapse; font-size:13px; }
    th, td { text-align:left; padding:8px 10px; border-bottom:1px solid #334155; }
    th { color:var(--muted); font-weight:600; }
    .pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; background:#334155; }
    .pill.SUCCEEDED, .pill.APPROVED, .pill.CLOSED { background:#14532d; color:#86efac; }
    .pill.PENDING_APPROVAL, .pill.PENDING, .pill.HALF_OPEN { background:#78350f; color:#fde68a; }
    .pill.FAILED, .pill.REJECTED, .pill.OPEN { background:#7f1d1d; color:#fca5a5; }
    pre { background:#020617; padding:12px; border-radius:8px; overflow:auto; max-height:320px; font-size:12px; }
    .hidden { display:none; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>MCP-Gatekeeper Dashboard</h1>
        <div class="sub">Optional API-First Console · Approvals · Jobs · Circuit Breakers · Artifacts</div>
      </div>
      <div id="statusText" class="sub">Not authenticated</div>
    </header>

    <section class="bar">
      <input id="tenantId" placeholder="Tenant ID (e.g. demo-tenant)" value="demo-tenant" />
      <input id="subject" placeholder="Reviewer subject" value="admin" />
      <input id="apiKey" type="password" placeholder="X-API-Key" value="dev-bootstrap-key-change-me" />
      <button id="loginBtn">Mint JWT &amp; Connect</button>
      <button id="refreshBtn" class="sec">Refresh</button>
    </section>

    <section class="grid">
      <div class="card"><div class="sub">Pending Approvals</div><div id="kpiPending" class="kpi">-</div></div>
      <div class="card"><div class="sub">Succeeded Jobs</div><div id="kpiSucceeded" class="kpi">-</div></div>
      <div class="card"><div class="sub">Failed / Rejected</div><div id="kpiFailed" class="kpi">-</div></div>
      <div class="card"><div class="sub">60/40 Artifacts Offloaded</div><div id="kpiArtifacts" class="kpi">-</div></div>
    </section>

    <section class="card">
      <h2 style="margin-top:0;font-size:16px">Pending Approval Queue</h2>
      <table>
        <thead><tr><th>Approval ID</th><th>Job ID</th><th>Policy Rule</th><th>Created</th><th>Action</th></tr></thead>
        <tbody id="approvalsBody"><tr><td colspan="5" class="sub">Connect to load approvals</td></tr></tbody>
      </table>
    </section>

    <section class="card">
      <h2 style="margin-top:0;font-size:16px">Recent Jobs &amp; Artifacts</h2>
      <table>
        <thead><tr><th>Job ID</th><th>Tool</th><th>Status</th><th>Attempts</th><th>Trace ID</th><th>Artifact</th></tr></thead>
        <tbody id="jobsBody"><tr><td colspan="6" class="sub">Connect to load jobs</td></tr></tbody>
      </table>
    </section>

    <section id="artifactPanel" class="card hidden">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <h2 style="margin:0;font-size:16px">Full Artifact Payload</h2>
        <button id="closeArtifact" class="sec">Close</button>
      </div>
      <pre id="artifactContent"></pre>
    </section>

    <section class="card">
      <h2 style="margin-top:0;font-size:16px">Dynamic Policy Rules (Hot-Reload)</h2>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        <input id="polServer" placeholder="Server (e.g. * or prod-db)" value="*" />
        <input id="polPattern" placeholder="Tool pattern (e.g. send_*)" />
        <select id="polAction" style="padding:8px 10px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:13px">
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

    <section class="card">
      <h2 style="margin-top:0;font-size:16px">Circuit Breakers</h2>
      <pre id="breakersPre">{}</pre>
    </section>
  </div>

  <script>
    let accessToken = "";

    async function api(path, opts = {}) {
      const headers = Object.assign({ "content-type": "application/json" }, opts.headers || {});
      if (accessToken) headers.authorization = "Bearer " + accessToken;
      const res = await fetch(path, Object.assign({}, opts, { headers }));
      const text = await res.text();
      let data = text;
      try { data = JSON.parse(text); } catch {}
      if (!res.ok) throw new Error((data && data.message) || res.statusText);
      return data;
    }

    async function refresh() {
      if (!accessToken) return;
      const [metrics, approvalsRes, policiesRes] = await Promise.all([
        api("/api/metrics"),
        api("/api/approvals?status=PENDING"),
        api("/api/policies"),
      ]);

      document.getElementById("kpiPending").textContent = metrics.approvalsByStatus.PENDING || 0;
      document.getElementById("kpiSucceeded").textContent = metrics.jobsByStatus.SUCCEEDED || 0;
      document.getElementById("kpiFailed").textContent =
        (metrics.jobsByStatus.FAILED || 0) + (metrics.jobsByStatus.REJECTED || 0);
      document.getElementById("kpiArtifacts").textContent = metrics.artifactsOffloaded || 0;
      document.getElementById("breakersPre").textContent = JSON.stringify(metrics.circuitBreakers, null, 2);

      const approvalsBody = document.getElementById("approvalsBody");
      const approvals = approvalsRes.approvals || [];
      approvalsBody.innerHTML = approvals.length
        ? approvals.map((a) =>
            "<tr><td>" + a.id.slice(0, 8) + "</td><td>" + a.jobId.slice(0, 8) + "</td><td>" +
            a.policyRule + "</td><td>" + a.createdAt + "</td><td>" +
            "<button class='ok' onclick=\\"decide('" + a.id + "','APPROVED')\\">Approve</button> " +
            "<button class='err' onclick=\\"decide('" + a.id + "','REJECTED')\\">Reject</button>" +
            "</td></tr>"
          ).join("")
        : "<tr><td colspan='5' class='sub'>No pending approvals</td></tr>";

      const jobsBody = document.getElementById("jobsBody");
      const jobs = metrics.recentJobs || [];
      jobsBody.innerHTML = jobs.length
        ? jobs.map((j) =>
            "<tr><td>" + j.id.slice(0, 8) + "</td><td>" + j.serverName + "__" + j.toolName +
            "</td><td><span class='pill " + j.status + "'>" + j.status + "</span></td><td>" +
            j.attemptCount + "</td><td>" + (j.traceId || "-") + "</td><td>" +
            (j.artifactUri ? "<button class='sec' onclick=\\"viewArtifact('" + j.artifactUri + "')\\">View Full</button>" : "-") +
            "</td></tr>"
          ).join("")
        : "<tr><td colspan='6' class='sub'>No jobs yet</td></tr>";

      const policiesBody = document.getElementById("policiesBody");
      const rules = policiesRes.rules || [];
      policiesBody.innerHTML = rules.length
        ? rules.map((r) =>
            "<tr><td>" + r.serverName + "</td><td>" + r.toolPattern +
            "</td><td><span class='pill " + (r.action === "ALLOW" ? "APPROVED" : "PENDING") + "'>" + r.action +
            "</span></td><td>" + r.policyRule + "</td><td>" +
            "<button class='err' onclick=\\"deletePolicy('" + r.id + "')\\">Delete</button>" +
            "</td></tr>"
          ).join("")
        : "<tr><td colspan='5' class='sub'>No custom tenant rules (using built-in defaults)</td></tr>";
    }

    window.deletePolicy = async (id) => {
      await api("/api/policies/" + id, { method: "DELETE" });
      await refresh();
    };

    document.getElementById("addPolicyBtn").onclick = async () => {
      const serverName = document.getElementById("polServer").value.trim() || "*";
      const toolPattern = document.getElementById("polPattern").value.trim();
      const action = document.getElementById("polAction").value;
      const policyRule = document.getElementById("polName").value.trim();
      if (!toolPattern) return;
      await api("/api/policies", {
        method: "POST",
        body: JSON.stringify({ serverName, toolPattern, action, ...(policyRule ? { policyRule } : {}) }),
      });
      document.getElementById("polPattern").value = "";
      await refresh();
    };

    window.decide = async (id, decision) => {
      await api("/api/approvals/" + id + "/decision", {
        method: "POST",
        body: JSON.stringify({ decision, reason: "Decided via Dashboard" }),
      });
      await refresh();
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

    document.getElementById("loginBtn").onclick = async () => {
      const tenantId = document.getElementById("tenantId").value.trim();
      const subject = document.getElementById("subject").value.trim();
      const apiKey = document.getElementById("apiKey").value.trim();
      try {
        const pair = await api("/api/auth/token", {
          method: "POST",
          headers: { "x-api-key": apiKey },
          body: JSON.stringify({ tenantId, subject, role: "admin" }),
        });
        accessToken = pair.accessToken;
        document.getElementById("statusText").textContent = "Connected as " + tenantId + " (" + subject + ")";
        await refresh();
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
