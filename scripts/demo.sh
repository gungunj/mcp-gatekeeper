#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:3000}"
API_KEY="${AUTH_TOKEN_ISSUE_API_KEY:-dev-bootstrap-key-change-me}"
TENANT_ID="${DEMO_TENANT_ID:-demo-tenant-$(date +%s)}"
TRACE_ID="demo-trace-$(date +%s)"

json_get() {
  node -e '
    const data = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const expr = process.argv[1].split(".");
    let cur = data;
    for (const key of expr) cur = cur?.[key];
    process.stdout.write(cur === undefined || cur === null ? "" : String(cur));
  ' "$1"
}

echo "=== [1/6] Health Check ==="
curl -fsS "${BASE_URL}/health"
echo -e "\n"

echo "=== [2/6] Mint Tenant JWT (tenant=${TENANT_ID}) ==="
TOKEN_JSON=$(curl -fsS -X POST "${BASE_URL}/api/auth/token" \
  -H "Content-Type: application/json" \
  -H "X-API-Key: ${API_KEY}" \
  -d "{\"tenantId\":\"${TENANT_ID}\",\"subject\":\"demo-operator\",\"role\":\"admin\"}")
ACCESS_TOKEN=$(echo "${TOKEN_JSON}" | json_get "accessToken")
echo "Minted Bearer access token (${#ACCESS_TOKEN} chars)."
echo ""

echo "=== [3/6] MCP tools/call (Read-only via Streamable HTTP SSE) ==="
curl -fsS -N -X POST "${BASE_URL}/mcp" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "Idempotency-Key: demo-readonly-1" \
  -H "X-Trace-Id: ${TRACE_ID}" \
  -d '{"jsonrpc":"2.0","id":"ro-1","method":"tools/call","params":{"name":"readonly-local__system_info","arguments":{}}}'
echo ""

echo "=== [4/6] Oversized Output -> 60/40 Truncation + Artifact Offload ==="
BIG_JSON=$(curl -fsS -X POST "${BASE_URL}/mcp" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -H "Idempotency-Key: demo-big-1" \
  -H "X-Trace-Id: ${TRACE_ID}" \
  -d '{"jsonrpc":"2.0","id":"big-1","method":"tools/call","params":{"name":"readonly-local__read_workspace_file","arguments":{"relativePath":"pnpm-lock.yaml"}}}')
ARTIFACT_URI=$(echo "${BIG_JSON}" | json_get "result._meta.artifactUri")
ORIG_CHARS=$(echo "${BIG_JSON}" | json_get "result._meta.originalChars")
OMITTED_CHARS=$(echo "${BIG_JSON}" | json_get "result._meta.omittedChars")
echo "Truncated inline response: originalChars=${ORIG_CHARS}, omittedChars=${OMITTED_CHARS}, artifactUri=${ARTIFACT_URI}"
ARTIFACT_BYTES=$(curl -fsS "${BASE_URL}${ARTIFACT_URI}" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}" | wc -c | tr -d ' ')
echo "Fetched full original artifact via GET ${ARTIFACT_URI}: ${ARTIFACT_BYTES} bytes."
echo ""

echo "=== [5/6] High-Risk Tool -> PENDING_APPROVAL -> Headless REST Decision ==="
HIGH_RISK_JSON=$(curl -fsS -X POST "${BASE_URL}/mcp" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -H "Idempotency-Key: demo-highrisk-1" \
  -H "X-Trace-Id: ${TRACE_ID}" \
  -d '{"jsonrpc":"2.0","id":"hr-1","method":"tools/call","params":{"name":"prod-db__drop_table","arguments":{"table":"orders_archive"}}}')
APPROVAL_ID=$(echo "${HIGH_RISK_JSON}" | json_get "result._meta.approvalId")
HIGH_RISK_STATUS=$(echo "${HIGH_RISK_JSON}" | json_get "result._meta.status")
echo "Intercepted high-risk call: status=${HIGH_RISK_STATUS}, approvalId=${APPROVAL_ID}"

DECISION_JSON=$(curl -fsS -X POST "${BASE_URL}/api/approvals/${APPROVAL_ID}/decision" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"decision":"REJECTED","reason":"Blocked in live demo"}')
FINAL_JOB_STATUS=$(echo "${DECISION_JSON}" | json_get "job.status")
echo "Submitted REST decision -> job status is now: ${FINAL_JOB_STATUS}"
echo ""

echo "=== [6/6] Tenant Observability Snapshot (/api/metrics) ==="
curl -fsS "${BASE_URL}/api/metrics" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}"
echo -e "\n\nDemo complete! Open ${BASE_URL}/dashboard in your browser to inspect the console."
