import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";

test("GET /health returns 200 when MySQL and Redis are healthy", async (t) => {
  const app = buildApp({
    pingMysql: async () => ({ ok: true, latencyMs: 2 }),
    pingRedis: async () => ({ ok: true, latencyMs: 1 }),
  });
  t.after(() => app.close());

  const response = await app.inject({
    method: "GET",
    url: "/health",
  });

  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.service, "mcp-gatekeeper");
  assert.equal(body.status, "ok");
  assert.equal(body.checks.mysql.ok, true);
  assert.equal(body.checks.redis.ok, true);
  assert.ok(typeof body.timestamp === "string");
});

test("GET /health returns 503 when a backing dependency fails", async (t) => {
  const app = buildApp({
    pingMysql: async () => ({ ok: false, latencyMs: 5, error: "ECONNREFUSED" }),
    pingRedis: async () => ({ ok: true, latencyMs: 1 }),
  });
  t.after(() => app.close());

  const response = await app.inject({
    method: "GET",
    url: "/health",
  });

  assert.equal(response.statusCode, 503);
  const body = response.json();
  assert.equal(body.service, "mcp-gatekeeper");
  assert.equal(body.status, "degraded");
  assert.equal(body.checks.mysql.ok, false);
  assert.equal(body.checks.mysql.error, "ECONNREFUSED");
  assert.equal(body.checks.redis.ok, true);
});
