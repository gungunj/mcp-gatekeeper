import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { LocalFileArtifactStore, truncateHeadTail6040 } from "../src/artifacts/store.js";
import { JwtAuthService } from "../src/auth/jwt.js";
import { RedisTokenRevocationStore } from "../src/auth/revocation.js";
import { loadConfig } from "../src/config.js";
import { runMigrations } from "../src/db/migrate.js";
import { createMysqlPool, pingMysql } from "../src/db/mysql.js";
import { createRedisClient, pingRedis } from "../src/db/redis.js";
import { MysqlJobRepository } from "../src/jobs/repository.js";
import { createMcpJobHandler } from "../src/worker/mcp-handler.js";
import { JobWorker } from "../src/worker/worker.js";

const config = loadConfig();
const mysqlPool = createMysqlPool(config.mysql);
const redisClient = createRedisClient(config.redisUrl);
const authService = new JwtAuthService(
  config.auth,
  new RedisTokenRevocationStore(redisClient, "mcp_gatekeeper:test:art_revoked:"),
);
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
  await mysqlPool.execute("DELETE FROM outbox_events WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM approvals WHERE tenant_id = ?", [tenantId]);
  await mysqlPool.execute("DELETE FROM mcp_jobs WHERE tenant_id = ?", [tenantId]);
}

test("truncateHeadTail6040 keeps short text intact and slices oversized text 60% head + 40% tail", () => {
  const short = truncateHeadTail6040("hello world", 100, "/api/artifacts/job-1");
  assert.equal(short.truncated, false);
  assert.equal(short.text, "hello world");
  assert.equal(short.omittedChars, 0);

  const headPart = "H".repeat(600);
  const middlePart = "M".repeat(2000);
  const tailPart = "T".repeat(400);
  const oversized = `${headPart}${middlePart}${tailPart}`;

  const sliced = truncateHeadTail6040(oversized, 1000, "/api/artifacts/job-2");
  assert.equal(sliced.truncated, true);
  assert.equal(sliced.originalChars, 3000);
  assert.equal(sliced.keptChars, 1000);
  assert.equal(sliced.omittedChars, 2000);
  assert.ok(sliced.text.startsWith(headPart));
  assert.ok(sliced.text.endsWith(tailPart));
  assert.match(sliced.text, /truncated 2000 chars; full output saved to \/api\/artifacts\/job-2/);
});

test("Oversized MCP output offloads to ArtifactStore, truncates 60/40 in MySQL, and enforces tenant isolation on GET /api/artifacts/:id", async (t) => {
  const tenantA = `art-a-${randomUUID().slice(0, 8)}`;
  const tenantB = `art-b-${randomUUID().slice(0, 8)}`;
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "mcp-gatekeeper-art-"));
  const artifactStore = new LocalFileArtifactStore(tmpDir);

  const hugeText = `BEGIN_LOG_${"X".repeat(1200)}_END_LOG`;
  const fakeRegistry = {
    listServerNames: () => ["logs-server"],
    callTool: async (params: { toolName: string }) => ({
      content: [
        {
          type: "text" as const,
          text: params.toolName === "big_log" ? hugeText : "small-ok",
        },
      ],
    }),
  };

  const worker = new JobWorker({
    workerId: "worker-art-test",
    repository: jobRepository,
    tenantId: tenantA,
    handler: createMcpJobHandler(fakeRegistry, undefined, {
      store: artifactStore,
      maxInlineChars: 200,
    }),
  });

  const app = buildApp({
    pingMysql: () => pingMysql(mysqlPool),
    pingRedis: () => pingRedis(redisClient),
    authService,
    jobRepository,
    artifactStore,
  });

  t.after(async () => {
    await app.close();
    await cleanupTenant(tenantA);
    await rm(tmpDir, { recursive: true, force: true });
  });

  // 1. Small output stays inline with artifactUri = null
  const smallJob = await jobRepository.createIdempotent({
    tenantId: tenantA,
    idempotencyKey: "art-small-1",
    serverName: "logs-server",
    toolName: "small_log",
    arguments: {},
  });
  assert.equal(await worker.runOnce(), true);
  const smallState = await jobRepository.getById(tenantA, smallJob.job.id);
  assert.equal(smallState?.job.status, "SUCCEEDED");
  assert.equal(smallState?.job.artifactUri, null);
  assert.match(smallState?.job.resultJson ?? "", /small-ok/);

  // 2. Oversized output offloads to disk + truncates 60/40 in DB
  const bigJob = await jobRepository.createIdempotent({
    tenantId: tenantA,
    idempotencyKey: "art-big-1",
    serverName: "logs-server",
    toolName: "big_log",
    arguments: {},
  });
  assert.equal(await worker.runOnce(), true);

  const bigState = await jobRepository.getById(tenantA, bigJob.job.id);
  assert.equal(bigState?.job.status, "SUCCEEDED");
  assert.equal(bigState?.job.artifactUri, `/api/artifacts/${bigJob.job.id}`);

  const inlineResult = JSON.parse(bigState!.job.resultJson!) as {
    content: Array<{ text: string }>;
    _meta: { truncated: boolean; artifactUri: string; originalChars: number };
  };
  assert.equal(inlineResult._meta.truncated, true);
  assert.equal(inlineResult._meta.artifactUri, `/api/artifacts/${bigJob.job.id}`);
  assert.ok(inlineResult.content[0]!.text.startsWith("BEGIN_LOG_"));
  assert.ok(inlineResult.content[0]!.text.endsWith("_END_LOG"));
  assert.ok(inlineResult.content[0]!.text.length < hugeText.length);

  // 3. Owner tenant fetches the complete original artifact
  const tokenA = (await authService.issueTokenPair({ tenantId: tenantA, subject: "u-a" }))
    .accessToken;
  const tokenB = (await authService.issueTokenPair({ tenantId: tenantB, subject: "u-b" }))
    .accessToken;

  const fetchRes = await app.inject({
    method: "GET",
    url: bigState!.job.artifactUri!,
    headers: { authorization: `Bearer ${tokenA}` },
  });
  assert.equal(fetchRes.statusCode, 200);
  const fullPayload = fetchRes.json() as { content: Array<{ text: string }> };
  assert.equal(fullPayload.content[0]?.text, hugeText);

  // 4. Cross-tenant read returns 404 (IDOR protection)
  const crossRes = await app.inject({
    method: "GET",
    url: bigState!.job.artifactUri!,
    headers: { authorization: `Bearer ${tokenB}` },
  });
  assert.equal(crossRes.statusCode, 404);
});
