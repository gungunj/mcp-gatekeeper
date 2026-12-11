import assert from "node:assert/strict";
import test from "node:test";
import type { JobRecord } from "../src/jobs/repository.js";
import {
  CircuitBreaker,
  CircuitBreakerRegistry,
  CircuitOpenError,
} from "../src/resilience/circuit-breaker.js";
import { NonRetryableJobError, createMcpJobHandler } from "../src/worker/mcp-handler.js";

function makeFakeJob(overrides: Partial<JobRecord> = {}): JobRecord {
  const now = new Date().toISOString();
  return {
    id: "job-1",
    tenantId: "tenant-1",
    idempotencyKey: "k-1",
    requestHash: "0".repeat(64),
    serverName: "flaky-upstream",
    toolName: "query",
    arguments: {},
    traceId: null,
    status: "RUNNING",
    timeoutMs: 5_000,
    queuedAt: now,
    availableAt: now,
    leaseOwner: "worker-1",
    leaseExpiresAt: now,
    fenceToken: 1,
    attemptCount: 1,
    maxAttempts: 3,
    resultJson: null,
    artifactUri: null,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test("CircuitBreaker transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED and re-opens on probe failure", async () => {
  let clock = 1_000;
  const breaker = new CircuitBreaker("upstream-a", {
    failureThreshold: 2,
    resetTimeoutMs: 500,
    now: () => clock,
  });

  // 1. Two consecutive failures trip the circuit to OPEN
  await assert.rejects(() => breaker.execute(async () => Promise.reject(new Error("timeout 1"))));
  assert.equal(breaker.getSnapshot().state, "CLOSED");

  await assert.rejects(() => breaker.execute(async () => Promise.reject(new Error("timeout 2"))));
  assert.equal(breaker.getSnapshot().state, "OPEN");

  // 2. While OPEN, calls fast-fail without invoking upstream
  let calledWhileOpen = false;
  await assert.rejects(
    () =>
      breaker.execute(async () => {
        calledWhileOpen = true;
        return "ok";
      }),
    (err: unknown) => err instanceof CircuitOpenError && err.serverName === "upstream-a",
  );
  assert.equal(calledWhileOpen, false);

  // 3. After cooldown, transitions to HALF_OPEN; failed probe immediately re-opens
  clock += 500;
  assert.equal(breaker.getSnapshot().state, "HALF_OPEN");
  await assert.rejects(() => breaker.execute(async () => Promise.reject(new Error("still down"))));
  assert.equal(breaker.getSnapshot().state, "OPEN");

  // 4. After another cooldown, successful probe closes the circuit cleanly
  clock += 500;
  const res = await breaker.execute(async () => "recovered");
  assert.equal(res, "recovered");
  assert.equal(breaker.getSnapshot().state, "CLOSED");
  assert.equal(breaker.getSnapshot().consecutiveFailures, 0);
});

test("createMcpJobHandler trips breaker on transport failures but ignores tool business errors (isError)", async () => {
  let clock = 10_000;
  let transportCalls = 0;
  let mode: "business_error" | "transport_error" | "ok" = "business_error";

  const fakeRegistry = {
    listServerNames: () => ["flaky-upstream"],
    callTool: async () => {
      transportCalls += 1;
      if (mode === "business_error") {
        return {
          isError: true,
          content: [{ type: "text" as const, text: "Invalid argument" }],
        };
      }
      if (mode === "transport_error") {
        throw new Error("ECONNRESET");
      }
      return {
        content: [{ type: "text" as const, text: "healthy" }],
      };
    },
  };

  const breakers = new CircuitBreakerRegistry({
    failureThreshold: 2,
    resetTimeoutMs: 1_000,
    now: () => clock,
  });

  const handler = createMcpJobHandler(fakeRegistry, breakers);
  const signal = new AbortController().signal;

  // Business errors (isError: true) are non-retryable and must NOT trip the breaker
  for (let i = 0; i < 3; i++) {
    await assert.rejects(
      () => handler(makeFakeJob(), { signal }),
      (err: unknown) => err instanceof NonRetryableJobError,
    );
  }
  assert.equal(breakers.get("flaky-upstream").getSnapshot().state, "CLOSED");

  // Two transport errors trip the breaker
  mode = "transport_error";
  await assert.rejects(() => handler(makeFakeJob(), { signal }), /ECONNRESET/);
  await assert.rejects(() => handler(makeFakeJob(), { signal }), /ECONNRESET/);
  assert.equal(breakers.get("flaky-upstream").getSnapshot().state, "OPEN");

  // Next call fast-fails with CircuitOpenError without hitting upstream
  const callsBeforeFastFail = transportCalls;
  await assert.rejects(
    () => handler(makeFakeJob(), { signal }),
    (err: unknown) => err instanceof CircuitOpenError,
  );
  assert.equal(transportCalls, callsBeforeFastFail);

  // After cooldown + upstream recovery, probe succeeds and closes the breaker
  clock += 1_000;
  mode = "ok";
  const output = await handler(makeFakeJob(), { signal });
  assert.match(output.resultJson, /healthy/);
  assert.equal(breakers.get("flaky-upstream").getSnapshot().state, "CLOSED");
});
