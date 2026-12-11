import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { buildApp } from "../src/app.js";
import { JwtAuthService } from "../src/auth/jwt.js";
import { RedisTokenRevocationStore } from "../src/auth/revocation.js";
import { loadConfig } from "../src/config.js";
import { runMigrations } from "../src/db/migrate.js";
import { createMysqlPool, pingMysql } from "../src/db/mysql.js";
import { createRedisClient, pingRedis } from "../src/db/redis.js";
import { MysqlJobRepository } from "../src/jobs/repository.js";
import { RedisJobWakeupNotifier, RedisJobWakeupSubscriber } from "../src/worker/wakeup.js";
import { JobWorker } from "../src/worker/worker.js";

const config = loadConfig();
const mysqlPool = createMysqlPool(config.mysql);
const redisClient = createRedisClient(config.redisUrl);
const jobRepository = new MysqlJobRepository(mysqlPool);

test.before(async () => {
  await runMigrations(config.mysql);
});

test.after(async () => {
  await mysqlPool.end();
  if (redisClient.status !== "end") {
    await redisClient.quit().catch(() => {
      redisClient.disconnect();
    });
  }
});

async function cleanupTenant(tenantId: string): Promise<void> {
  await mysqlPool.execute("DELETE FROM approvals WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM mcp_jobs WHERE tenant_id = ?", [tenantId]);
}

test("Concurrent workers claim distinct jobs via SKIP LOCKED with zero overlap", async (t) => {
  const tenantId = `worker-t-${randomUUID().slice(0, 8)}`;
  t.after(() => cleanupTenant(tenantId));

  const createdIds: string[] = [];
  for (let i = 0; i < 6; i++) {
    const res = await jobRepository.createIdempotent({
      tenantId,
      idempotencyKey: `job-${i}`,
      serverName: "fs",
      toolName: "read",
      arguments: { index: i },
    });
    createdIds.push(res.job.id);
  }

  const claimed = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      jobRepository.claimNextJob({
        workerId: `worker-${i}`,
        leaseMs: 10_000,
        tenantId,
      }),
    ),
  );

  const claimedIds = claimed.filter((j) => j !== null).map((j) => j.id);
  assert.equal(claimedIds.length, 6);
  assert.equal(new Set(claimedIds).size, 6);
  assert.deepEqual(claimedIds.sort(), createdIds.sort());

  // Queue is now empty for this tenant
  const extra = await jobRepository.claimNextJob({
    workerId: "worker-extra",
    leaseMs: 10_000,
    tenantId,
  });
  assert.equal(extra, null);
});

test("Expired lease is recovered by another worker and stale fence_token writes are rejected", async (t) => {
  const tenantId = `worker-t-${randomUUID().slice(0, 8)}`;
  t.after(() => cleanupTenant(tenantId));

  const created = await jobRepository.createIdempotent({
    tenantId,
    idempotencyKey: "crash-recovery-1",
    serverName: "github",
    toolName: "sync",
    arguments: { repo: "demo" },
    maxAttempts: 3,
  });

  // Worker A claims with a short lease and freezes without renewing
  const claimA = await jobRepository.claimNextJob({
    workerId: "worker-a",
    leaseMs: 120,
    tenantId,
  });
  assert.ok(claimA !== null);
  assert.equal(claimA.id, created.job.id);
  assert.equal(claimA.fenceToken, 1);
  assert.equal(claimA.attemptCount, 1);

  await delay(180);

  // Worker B takes over after lease expiry
  const claimB = await jobRepository.claimNextJob({
    workerId: "worker-b",
    leaseMs: 5_000,
    tenantId,
  });
  assert.ok(claimB !== null);
  assert.equal(claimB.id, created.job.id);
  assert.equal(claimB.leaseOwner, "worker-b");
  assert.equal(claimB.fenceToken, 2);
  assert.equal(claimB.attemptCount, 2);

  // Stale Worker A wakes up: renewLease and completeJob must both be rejected
  const staleRenew = await jobRepository.renewLease({
    jobId: claimA.id,
    fenceToken: claimA.fenceToken,
    leaseMs: 5_000,
  });
  assert.equal(staleRenew, false);

  const staleComplete = await jobRepository.completeJob({
    jobId: claimA.id,
    fenceToken: claimA.fenceToken,
    resultJson: JSON.stringify({ from: "stale-worker-a" }),
  });
  assert.equal(staleComplete, false);

  // Current Worker B completes cleanly with fenceToken = 2
  const validComplete = await jobRepository.completeJob({
    jobId: claimB.id,
    fenceToken: claimB.fenceToken,
    resultJson: JSON.stringify({ from: "worker-b" }),
  });
  assert.equal(validComplete, true);

  const finalState = await jobRepository.getById(tenantId, created.job.id);
  assert.ok(finalState !== null);
  assert.equal(finalState.job.status, "SUCCEEDED");
  assert.equal(finalState.job.resultJson, JSON.stringify({ from: "worker-b" }));
});

test("Expired job that already reached max_attempts is marked FAILED instead of retried", async (t) => {
  const tenantId = `worker-t-${randomUUID().slice(0, 8)}`;
  t.after(() => cleanupTenant(tenantId));

  const created = await jobRepository.createIdempotent({
    tenantId,
    idempotencyKey: "dead-letter-1",
    serverName: "prod-db",
    toolName: "write_once",
    arguments: { id: 42 },
    maxAttempts: 1,
  });

  const claimA = await jobRepository.claimNextJob({
    workerId: "worker-a",
    leaseMs: 100,
    tenantId,
  });
  assert.ok(claimA !== null);
  assert.equal(claimA.attemptCount, 1);

  await delay(160);

  const claimB = await jobRepository.claimNextJob({
    workerId: "worker-b",
    leaseMs: 5_000,
    tenantId,
  });
  assert.equal(claimB, null);

  const finalState = await jobRepository.getById(tenantId, created.job.id);
  assert.ok(finalState !== null);
  assert.equal(finalState.job.status, "FAILED");
  assert.match(finalState.job.errorMessage ?? "", /max_attempts/);
});

test("JobWorker heartbeat renews lease so slow jobs are not stolen mid-flight", async (t) => {
  const tenantId = `worker-t-${randomUUID().slice(0, 8)}`;
  t.after(() => cleanupTenant(tenantId));

  const created = await jobRepository.createIdempotent({
    tenantId,
    idempotencyKey: "slow-job-1",
    serverName: "analytics",
    toolName: "aggregate",
    arguments: { days: 7 },
    timeoutMs: 5_000,
  });

  const worker = new JobWorker({
    workerId: "worker-slow",
    repository: jobRepository,
    leaseMs: 200,
    heartbeatIntervalMs: 60,
    tenantId,
    handler: async (_job, { signal }) => {
      await delay(360, undefined, { signal });
      return { resultJson: JSON.stringify({ ok: true }) };
    },
  });

  const runPromise = worker.runOnce();

  // Wait past the initial 200ms lease; heartbeat should have renewed it.
  await delay(240);
  const stolen = await jobRepository.claimNextJob({
    workerId: "worker-thief",
    leaseMs: 5_000,
    tenantId,
  });
  assert.equal(stolen, null);

  const processed = await runPromise;
  assert.equal(processed, true);

  const finalState = await jobRepository.getById(tenantId, created.job.id);
  assert.ok(finalState !== null);
  assert.equal(finalState.job.status, "SUCCEEDED");
  assert.equal(finalState.job.attemptCount, 1);
});

test("Redis Pub/Sub wakes an idle JobWorker immediately upon POST /api/jobs", async (t) => {
  const tenantId = `worker-t-${randomUUID().slice(0, 8)}`;
  const channel = `mcp_gatekeeper:test:wakeup:${randomUUID().slice(0, 8)}`;

  const notifier = new RedisJobWakeupNotifier(redisClient, channel);
  const subscriber = new RedisJobWakeupSubscriber(config.redisUrl, channel);
  const authService = new JwtAuthService(
    config.auth,
    new RedisTokenRevocationStore(redisClient, "mcp_gatekeeper:test:worker_revoked:"),
  );

  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository,
    wakeupNotifier: notifier,
  });

  const pair = await authService.issueTokenPair({ tenantId, subject: "worker-test-agent" });

  let completedResolver: ((jobId: string) => void) | null = null;
  const completedPromise = new Promise<string>((resolve) => {
    completedResolver = resolve;
  });

  const worker = new JobWorker({
    workerId: "worker-redis-wake",
    repository: jobRepository,
    wakeupSubscriber: subscriber,
    // Very long poll interval proves pickup came from Redis wakeup, not polling.
    pollIntervalMs: 30_000,
    tenantId,
    handler: async (job) => {
      completedResolver?.(job.id);
      return { resultJson: JSON.stringify({ echoed: job.arguments }) };
    },
  });

  t.after(async () => {
    await worker.stop();
    await app.close();
    await cleanupTenant(tenantId);
  });

  await worker.start();

  const startedAt = performance.now();
  const res = await app.inject({
    method: "POST",
    url: "/api/jobs",
    headers: {
      authorization: `Bearer ${pair.accessToken}`,
      "idempotency-key": "redis-wake-1",
    },
    payload: {
      serverName: "echo",
      toolName: "ping",
      arguments: { hello: "redis" },
    },
  });

  assert.equal(res.statusCode, 201);
  const jobId = res.json().job.id as string;

  const completedJobId = await Promise.race([
    completedPromise,
    delay(2_000).then(() => {
      throw new Error("Worker was not woken up by Redis Pub/Sub within 2000ms");
    }),
  ]);
  const elapsedMs = performance.now() - startedAt;

  assert.equal(completedJobId, jobId);
  assert.ok(elapsedMs < 2_000, `Expected fast Redis wakeup, took ${elapsedMs}ms`);

  // Wait briefly for completeJob DB write to finish
  for (let i = 0; i < 20; i++) {
    const state = await jobRepository.getById(tenantId, jobId);
    if (state?.job.status === "SUCCEEDED") break;
    await delay(25);
  }

  const finalState = await jobRepository.getById(tenantId, jobId);
  assert.equal(finalState?.job.status, "SUCCEEDED");
});
