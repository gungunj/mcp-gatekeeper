import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ArtifactStore } from "../artifacts/store.js";
import type { JwtAuthService } from "../auth/jwt.js";
import { createRequireAuthPreHandler } from "../auth/middleware.js";
import {
  IdempotencyConflictError,
  type JobRecord,
  type JobRepository,
} from "../jobs/repository.js";
import type { UpstreamMcpRegistry } from "../mcp/upstream.js";
import { ToolPolicyEngine } from "../policy/tool-policy.js";
import {
  createTenantRateLimitPreHandler,
  type RateLimiter,
} from "../ratelimit/token-bucket.js";
import type { FlightRecorderStore } from "../recorder/store.js";
import { inspectToolArguments } from "../security/arg-inspector.js";
import { scrubTextDlp } from "../security/dlp.js";
import type { JobWakeupNotifier } from "../worker/wakeup.js";

const DEFAULT_WAIT_MS = 5_000;
const MAX_WAIT_MS = 30_000;
const DEFAULT_PROGRESS_INTERVAL_MS = 1_000;
const POLL_STEP_MS = 30;
const TOOL_DELIMITER = "__";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readHeader(request: FastifyRequest, name: string): string | null {
  const raw = request.headers[name];
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(raw) && raw.length > 0) {
    const trimmed = raw[0]?.trim() ?? "";
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function parseBoundedMs(raw: unknown, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === null) return fallback;
  const parsed = typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function isTerminalStatus(status: JobRecord["status"]): boolean {
  return (
    status === "SUCCEEDED" ||
    status === "FAILED" ||
    status === "REJECTED" ||
    status === "CANCELLED"
  );
}

function splitNamespacedTool(
  rawName: string,
  explicitServerName?: string,
): { serverName: string; toolName: string } | null {
  if (explicitServerName && explicitServerName.trim().length > 0) {
    const toolName = rawName.trim();
    return toolName ? { serverName: explicitServerName.trim(), toolName } : null;
  }

  const idx = rawName.indexOf(TOOL_DELIMITER);
  if (idx <= 0 || idx >= rawName.length - TOOL_DELIMITER.length) {
    return null;
  }
  return {
    serverName: rawName.slice(0, idx),
    toolName: rawName.slice(idx + TOOL_DELIMITER.length),
  };
}

function jsonRpcResult(id: string | number | null, result: unknown) {
  return { jsonrpc: "2.0" as const, id, result };
}

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: Record<string, unknown>,
) {
  return {
    jsonrpc: "2.0" as const,
    id,
    error: { code, message, ...(data ? { data } : {}) },
  };
}

function buildTerminalRpcPayload(id: string | number | null, job: JobRecord) {
  if (job.status === "SUCCEEDED" && job.resultJson) {
    try {
      const parsed = JSON.parse(job.resultJson) as Record<string, unknown>;
      return jsonRpcResult(id, {
        ...parsed,
        _meta: {
          ...(isPlainObject(parsed._meta) ? parsed._meta : {}),
          jobId: job.id,
          status: job.status,
        },
      });
    } catch {
      return jsonRpcResult(id, {
        content: [{ type: "text", text: job.resultJson }],
        _meta: { jobId: job.id, status: job.status },
      });
    }
  }

  return jsonRpcError(
    id,
    -32000,
    job.errorMessage || `Job finished with status ${job.status}`,
    { jobId: job.id, status: job.status },
  );
}

function buildAsyncHandoffPayload(
  id: string | number | null,
  job: JobRecord,
  approvalId?: string | null,
) {
  const approvalRequired = job.status === "PENDING_APPROVAL";
  const handoff = {
    async: true,
    approvalRequired,
    jobId: job.id,
    ...(approvalId ? { approvalId } : {}),
    status: job.status,
    resumeUrl: `/mcp/jobs/${job.id}/events`,
  };
  return jsonRpcResult(id, {
    content: [
      {
        type: "text",
        text: JSON.stringify(handoff),
      },
    ],
    _meta: handoff,
  });
}

function writeSseFrame(
  reply: FastifyReply,
  seq: number,
  event: string,
  payload: unknown,
): void {
  if (reply.raw.writableEnded) return;
  reply.raw.write(`id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

async function waitForJobWithProgress(params: {
  jobRepository: JobRepository;
  tenantId: string;
  jobId: string;
  waitMs: number;
  pollIntervalMs: number;
  progressIntervalMs: number;
  isClosed: () => boolean;
  onProgress?: (job: JobRecord, elapsedMs: number) => void;
}): Promise<JobRecord | null> {
  const startedAt = Date.now();
  const deadline = startedAt + params.waitMs;
  let lastProgressAt = startedAt;
  let latest: JobRecord | null = null;

  while (!params.isClosed()) {
    const record = await params.jobRepository.getById(params.tenantId, params.jobId);
    if (!record) return null;
    latest = record.job;

    if (isTerminalStatus(latest.status)) {
      return latest;
    }

    const now = Date.now();
    if (now >= deadline) {
      return latest;
    }

    if (params.onProgress && now - lastProgressAt >= params.progressIntervalMs) {
      lastProgressAt = now;
      params.onProgress(latest, now - startedAt);
    }

    await delay(Math.min(params.pollIntervalMs, Math.max(1, deadline - Date.now())));
  }

  return latest;
}

export interface McpProxyRouteDeps {
  authService: JwtAuthService;
  jobRepository: JobRepository;
  upstreamRegistry: UpstreamMcpRegistry;
  wakeupNotifier?: JobWakeupNotifier;
  policyEngine?: ToolPolicyEngine;
  rateLimiter?: RateLimiter;
  artifactStore?: ArtifactStore;
  flightRecorderStore?: FlightRecorderStore;
  defaultWaitMs?: number;
  maxWaitMs?: number;
  pollIntervalMs?: number;
  defaultProgressIntervalMs?: number;
}

export function registerMcpRoutes(app: FastifyInstance, deps: McpProxyRouteDeps): void {
  const requireAuth = createRequireAuthPreHandler(deps.authService);
  const mcpPreHandlers = deps.rateLimiter
    ? [requireAuth, createTenantRateLimitPreHandler(deps.rateLimiter)]
    : [requireAuth];
  const policyEngine = deps.policyEngine ?? new ToolPolicyEngine();
  const maxWaitMs = deps.maxWaitMs ?? MAX_WAIT_MS;
  const defaultWaitMs = Math.min(maxWaitMs, deps.defaultWaitMs ?? DEFAULT_WAIT_MS);
  const pollIntervalMs = Math.max(10, deps.pollIntervalMs ?? POLL_STEP_MS);
  const defaultProgressMs = deps.defaultProgressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS;
  const maxProgressMs = Math.max(10_000, defaultProgressMs);

  app.post("/mcp", { preHandler: mcpPreHandlers }, async (request, reply) => {
    if (!isPlainObject(request.body) || request.body.jsonrpc !== "2.0") {
      return reply.code(400).send(jsonRpcError(null, -32600, "Invalid JSON-RPC 2.0 request"));
    }

    const rpc = request.body as unknown as JsonRpcRequest;
    const rpcId = rpc.id ?? null;

    if (typeof rpc.method !== "string" || rpc.method.trim().length === 0) {
      return reply.code(400).send(jsonRpcError(rpcId, -32600, "Missing JSON-RPC method"));
    }

    if (rpc.method === "notifications/initialized") {
      return reply.code(202).send();
    }

    if (rpc.method === "ping") {
      return reply.code(200).send(jsonRpcResult(rpcId, {}));
    }

    if (rpc.method === "initialize") {
      return reply.code(200).send(
        jsonRpcResult(rpcId, {
          protocolVersion: "2025-03-26",
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: "mcp-gatekeeper",
            version: "0.3.0",
          },
        }),
      );
    }

    if (rpc.method === "tools/list") {
      const filterServer =
        isPlainObject(rpc.params) && typeof rpc.params.serverName === "string"
          ? rpc.params.serverName.trim()
          : null;

      const serverNames = filterServer
        ? [filterServer]
        : deps.upstreamRegistry.listServerNames();

      const aggregated: Array<Record<string, unknown>> = [];
      for (const serverName of serverNames) {
        const tools = await deps.upstreamRegistry.listTools(serverName);
        for (const tool of tools) {
          aggregated.push({
            ...tool,
            name: `${serverName}${TOOL_DELIMITER}${tool.name}`,
          });
        }
      }

      if (!filterServer && deps.artifactStore?.search) {
        aggregated.push({
          name: "gatekeeper__search_artifact",
          description:
            "Search lines inside an offloaded 60/40 truncated artifact using SQLite FTS5 without loading the full payload into context.",
          inputSchema: {
            type: "object",
            properties: {
              artifactId: {
                type: "string",
                description: "Artifact ID (or /api/artifacts/<id> URI) returned in _meta.artifactUri",
              },
              query: {
                type: "string",
                description: "Keywords or substring to search for inside the artifact",
              },
              limit: { type: "number", minimum: 1, maximum: 50 },
              contextLines: { type: "number", minimum: 0, maximum: 5 },
            },
            required: ["artifactId", "query"],
          },
        });
      }

      return reply.code(200).send(jsonRpcResult(rpcId, { tools: aggregated }));
    }

    if (rpc.method === "tools/call") {
      const tenantId = request.auth!.tenantId;
      const params = isPlainObject(rpc.params) ? rpc.params : {};
      const rawName = typeof params.name === "string" ? params.name : "";

      // Built-in low-latency FTS5 artifact search tool (strictly tenant-isolated via JWT)
      if (rawName === "gatekeeper__search_artifact" && deps.artifactStore?.search) {
        const toolArgs = isPlainObject(params.arguments) ? params.arguments : {};
        const rawArtifactId =
          typeof toolArgs.artifactId === "string" ? toolArgs.artifactId.trim() : "";
        const artifactId = rawArtifactId.replace(/^\/api\/artifacts\//, "");
        const query = typeof toolArgs.query === "string" ? toolArgs.query.trim() : "";
        const limit =
          typeof toolArgs.limit === "number" && Number.isFinite(toolArgs.limit)
            ? toolArgs.limit
            : 10;
        const contextLines =
          typeof toolArgs.contextLines === "number" && Number.isFinite(toolArgs.contextLines)
            ? toolArgs.contextLines
            : 1;

        if (!artifactId || !query) {
          return reply
            .code(400)
            .send(jsonRpcError(rpcId, -32602, "artifactId and query are required"));
        }

        const searchResult = await deps.artifactStore.search({
          tenantId,
          artifactId,
          query,
          limit,
          contextLines,
        });

        if (searchResult === null) {
          return reply
            .code(200)
            .send(
              jsonRpcResult(rpcId, {
                isError: true,
                content: [{ type: "text", text: `Artifact "${artifactId}" not found` }],
              }),
            );
        }

        return reply.code(200).send(
          jsonRpcResult(rpcId, {
            content: [{ type: "text", text: JSON.stringify(searchResult) }],
            _meta: {
              artifactId: searchResult.artifactId,
              totalLines: searchResult.totalLines,
              matchCount: searchResult.matches.length,
            },
          }),
        );
      }
      const explicitServer =
        typeof params.serverName === "string" ? params.serverName : undefined;
      const parsedTarget = splitNamespacedTool(rawName, explicitServer);

      if (!parsedTarget) {
        return reply
          .code(400)
          .send(
            jsonRpcError(
              rpcId,
              -32602,
              `Tool name must be "<serverName>${TOOL_DELIMITER}<toolName>" or specify params.serverName`,
            ),
          );
      }

      const toolArgs = isPlainObject(params.arguments) ? params.arguments : {};
      const meta = isPlainObject(params._meta) ? params._meta : {};

      const idempotencyKey =
        readHeader(request, "idempotency-key") ||
        (typeof meta.idempotencyKey === "string" && meta.idempotencyKey.trim()) ||
        `mcp-${randomUUID()}`;

      const waitMs = parseBoundedMs(
        readHeader(request, "x-mcp-wait-ms") ?? meta.waitMs,
        defaultWaitMs,
        0,
        maxWaitMs,
      );
      const progressIntervalMs = parseBoundedMs(
        readHeader(request, "x-mcp-progress-interval-ms") ?? meta.progressIntervalMs,
        defaultProgressMs,
        20,
        maxProgressMs,
      );

      // Deep argument inspection: blocks SSRF/RCE immediately or escalates destructive SQL to approval
      const argInspection = inspectToolArguments(toolArgs);
      if (argInspection.action === "DENY") {
        await deps.jobRepository.recordAuditLog({
          tenantId,
          actor: request.auth!.subject,
          actorRole: request.auth!.role,
          action: "security.blocked",
          resourceType: "mcp_tool",
          resourceId: `${parsedTarget.serverName}__${parsedTarget.toolName}`,
          outcome: "DENY",
          traceId: request.traceId,
          details: {
            ruleId: argInspection.ruleId,
            reason: argInspection.reason,
            matchedPath: argInspection.matchedPath,
          },
        });
        if (deps.flightRecorderStore) {
          try {
            const rawArgs = JSON.stringify(toolArgs);
            const scrubbed = scrubTextDlp(rawArgs);
            let safeArgs: Record<string, unknown> = toolArgs;
            if (scrubbed.redactedCount > 0) {
              try {
                safeArgs = JSON.parse(scrubbed.text) as Record<string, unknown>;
              } catch {
                safeArgs = { _redacted: scrubbed.text };
              }
            }
            deps.flightRecorderStore.record({
              tenantId,
              sessionId: readHeader(request, "x-trace-id") ?? request.traceId,
              serverName: parsedTarget.serverName,
              command: "gateway",
              args: [],
              cwd: process.cwd(),
              method: "tools/call",
              toolName: parsedTarget.toolName,
              arguments: safeArgs,
              response: null,
              status: "BLOCKED",
              errorMessage: `${argInspection.ruleId}: ${argInspection.reason}`,
              durationMs: 0,
              requestChars: rawArgs.length,
              responseChars: 0,
              dlpRedactions: scrubbed.redactedCount,
            });
          } catch {
            // Best-effort recording
          }
        }
        return reply.code(403).send(
          jsonRpcError(rpcId, -32003, argInspection.reason || "Blocked by argument security policy", {
            ruleId: argInspection.ruleId,
            matchedPath: argInspection.matchedPath,
          }),
        );
      }

      const tenantRules = await deps.jobRepository.listPolicyRules(tenantId);
      const policy = policyEngine.evaluate(
        parsedTarget.serverName,
        parsedTarget.toolName,
        tenantRules,
      );
      const requireApproval =
        policy.requireApproval || argInspection.action === "REQUIRE_APPROVAL";
      const effectivePolicyRule =
        policy.requireApproval
          ? policy.policyRule
          : argInspection.action === "REQUIRE_APPROVAL"
            ? argInspection.ruleId
            : policy.policyRule;

      let job: JobRecord;
      let approvalId: string | null = null;
      try {
        const created = await deps.jobRepository.createIdempotent({
          tenantId,
          idempotencyKey,
          serverName: parsedTarget.serverName,
          toolName: parsedTarget.toolName,
          arguments: toolArgs,
          traceId: readHeader(request, "x-trace-id") ?? request.traceId,
          requireApproval,
          policyRule: effectivePolicyRule,
        });
        job = created.job;
        approvalId = created.approval?.id ?? null;
        if (created.created && job.status === "QUEUED" && deps.wakeupNotifier) {
          await deps.wakeupNotifier.notify(job.id);
        }
        if (created.created) {
          await deps.jobRepository.recordAuditLog({
            tenantId,
            actor: request.auth!.subject,
            actorRole: request.auth!.role,
            action: "mcp.tool.called",
            resourceType: "job",
            resourceId: job.id,
            outcome: job.status === "PENDING_APPROVAL" ? "PAUSED" : "ALLOW",
            traceId: request.traceId,
            details: {
              serverName: parsedTarget.serverName,
              toolName: parsedTarget.toolName,
              policyRule: effectivePolicyRule,
              approvalId,
            },
          });
        }
      } catch (err) {
        if (err instanceof IdempotencyConflictError) {
          return reply.code(409).send(
            jsonRpcError(rpcId, -32009, err.message, {
              existingJobId: err.existingJobId,
            }),
          );
        }
        throw err;
      }

      const accept = (readHeader(request, "accept") ?? "").toLowerCase();
      const wantsSse = accept.includes("text/event-stream");
      const effectiveWaitMs = job.status === "PENDING_APPROVAL" ? 0 : waitMs;

      if (!wantsSse) {
        const latest =
          effectiveWaitMs > 0
            ? await waitForJobWithProgress({
                jobRepository: deps.jobRepository,
                tenantId,
                jobId: job.id,
                waitMs: effectiveWaitMs,
                pollIntervalMs,
                progressIntervalMs,
                isClosed: () => false,
              })
            : job;

        const current = latest ?? job;
        if (isTerminalStatus(current.status)) {
          return reply.code(200).send(buildTerminalRpcPayload(rpcId, current));
        }
        return reply.code(202).send(buildAsyncHandoffPayload(rpcId, current, approvalId));
      }

      // Streamable HTTP SSE mode: emit progress keepalives and either final result or async job handoff
      let closed = false;
      request.raw.on("close", () => {
        closed = true;
      });

      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-MCP-Job-Id": job.id,
      });

      let seq = 1;
      try {
        writeSseFrame(reply, seq++, "message", {
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: {
            progressToken: job.id,
            jobId: job.id,
            status: job.status,
            elapsedMs: 0,
          },
        });

        const latest =
          effectiveWaitMs > 0
            ? await waitForJobWithProgress({
                jobRepository: deps.jobRepository,
                tenantId,
                jobId: job.id,
                waitMs: effectiveWaitMs,
                pollIntervalMs,
                progressIntervalMs,
                isClosed: () => closed,
                onProgress: (progressJob, elapsedMs) => {
                  writeSseFrame(reply, seq++, "message", {
                    jsonrpc: "2.0",
                    method: "notifications/progress",
                    params: {
                      progressToken: progressJob.id,
                      jobId: progressJob.id,
                      status: progressJob.status,
                      elapsedMs,
                    },
                  });
                },
              })
            : job;

        if (!closed) {
          const current = latest ?? job;
          const finalPayload = isTerminalStatus(current.status)
            ? buildTerminalRpcPayload(rpcId, current)
            : buildAsyncHandoffPayload(rpcId, current, approvalId);
          writeSseFrame(reply, seq++, "message", finalPayload);
        }
      } finally {
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
      }
      return;
    }

    return reply.code(400).send(jsonRpcError(rpcId, -32601, `Method not found: ${rpc.method}`));
  });

  /**
   * Disconnect-resume SSE endpoint: lets clients reconnect by job_id (tenant-scoped via JWT)
   * and receive progress updates plus the final MCP result.
   */
  app.get<{ Params: { id: string } }>(
    "/mcp/jobs/:id/events",
    { preHandler: requireAuth },
    async (request, reply) => {
      const tenantId = request.auth!.tenantId;
      const jobId = request.params.id?.trim();
      if (!jobId || jobId.length > 36) {
        return reply.code(400).send({ error: "VALIDATION_ERROR", message: "Invalid job id" });
      }

      const initial = await deps.jobRepository.getById(tenantId, jobId);
      if (!initial) {
        return reply.code(404).send({ error: "JOB_NOT_FOUND", message: `Job "${jobId}" not found` });
      }

      const waitMs = parseBoundedMs(
        readHeader(request, "x-mcp-wait-ms"),
        defaultWaitMs,
        0,
        maxWaitMs,
      );
      const progressIntervalMs = parseBoundedMs(
        readHeader(request, "x-mcp-progress-interval-ms"),
        defaultProgressMs,
        20,
        maxProgressMs,
      );
      const lastEventId = Number.parseInt(readHeader(request, "last-event-id") ?? "0", 10);
      let seq = Number.isFinite(lastEventId) && lastEventId > 0 ? lastEventId + 1 : 1;

      let closed = false;
      request.raw.on("close", () => {
        closed = true;
      });

      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-MCP-Job-Id": jobId,
      });

      try {
        const current = initial.job;
        if (isTerminalStatus(current.status)) {
          writeSseFrame(reply, seq++, "message", buildTerminalRpcPayload(jobId, current));
          return;
        }

        writeSseFrame(reply, seq++, "message", {
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: {
            progressToken: current.id,
            jobId: current.id,
            status: current.status,
            elapsedMs: 0,
          },
        });

        const latest = await waitForJobWithProgress({
          jobRepository: deps.jobRepository,
          tenantId,
          jobId,
          waitMs,
          pollIntervalMs,
          progressIntervalMs,
          isClosed: () => closed,
          onProgress: (progressJob, elapsedMs) => {
            writeSseFrame(reply, seq++, "message", {
              jsonrpc: "2.0",
              method: "notifications/progress",
              params: {
                progressToken: progressJob.id,
                jobId: progressJob.id,
                status: progressJob.status,
                elapsedMs,
              },
            });
          },
        });

        if (!closed && latest) {
          const finalPayload = isTerminalStatus(latest.status)
            ? buildTerminalRpcPayload(jobId, latest)
            : buildAsyncHandoffPayload(jobId, latest);
          writeSseFrame(reply, seq++, "message", finalPayload);
        }
      } finally {
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
      }
    },
  );
}
