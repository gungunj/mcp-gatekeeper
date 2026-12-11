import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  IdempotencyConflictError,
  type CreateJobInput,
  type JobRepository,
} from "../jobs/repository.js";
import type { JobWakeupNotifier } from "../worker/wakeup.js";

function readSingleHeader(request: FastifyRequest, name: string): string | null {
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

/**
 * M1 tenant extraction boundary. M2 will replace this with verified JWT claims.
 */
function extractTenantId(request: FastifyRequest): string | null {
  const tenantId = readSingleHeader(request, "x-tenant-id");
  if (!tenantId || tenantId.length > 64) {
    return null;
  }
  return tenantId;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseCreateJobBody(
  request: FastifyRequest,
  tenantId: string,
): { ok: true; value: CreateJobInput } | { ok: false; message: string } {
  if (!isPlainObject(request.body)) {
    return { ok: false, message: "Request body must be a JSON object" };
  }

  const body = request.body;
  const headerKey = readSingleHeader(request, "idempotency-key");
  const bodyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : null;
  const idempotencyKey = headerKey || bodyKey;

  if (!idempotencyKey || idempotencyKey.length > 128) {
    return {
      ok: false,
      message: "Idempotency-Key header (or body.idempotencyKey) is required and must be <= 128 chars",
    };
  }

  const serverName = typeof body.serverName === "string" ? body.serverName.trim() : "";
  if (!serverName || serverName.length > 128) {
    return { ok: false, message: "serverName is required and must be <= 128 chars" };
  }

  const toolName = typeof body.toolName === "string" ? body.toolName.trim() : "";
  if (!toolName || toolName.length > 128) {
    return { ok: false, message: "toolName is required and must be <= 128 chars" };
  }

  let toolArgs: Record<string, unknown> = {};
  if (body.arguments !== undefined) {
    if (!isPlainObject(body.arguments)) {
      return { ok: false, message: "arguments must be a JSON object" };
    }
    toolArgs = body.arguments;
  }

  let timeoutMs: number | undefined;
  if (body.timeoutMs !== undefined) {
    if (
      typeof body.timeoutMs !== "number" ||
      !Number.isInteger(body.timeoutMs) ||
      body.timeoutMs <= 0 ||
      body.timeoutMs > 3_600_000
    ) {
      return { ok: false, message: "timeoutMs must be an integer between 1 and 3600000" };
    }
    timeoutMs = body.timeoutMs;
  }

  let maxAttempts: number | undefined;
  if (body.maxAttempts !== undefined) {
    if (
      typeof body.maxAttempts !== "number" ||
      !Number.isInteger(body.maxAttempts) ||
      body.maxAttempts <= 0 ||
      body.maxAttempts > 20
    ) {
      return { ok: false, message: "maxAttempts must be an integer between 1 and 20" };
    }
    maxAttempts = body.maxAttempts;
  }

  let requireApproval: boolean | undefined;
  if (body.requireApproval !== undefined) {
    if (typeof body.requireApproval !== "boolean") {
      return { ok: false, message: "requireApproval must be a boolean" };
    }
    requireApproval = body.requireApproval;
  }

  let policyRule: string | null | undefined;
  if (body.policyRule !== undefined && body.policyRule !== null) {
    if (typeof body.policyRule !== "string" || body.policyRule.trim().length > 128) {
      return { ok: false, message: "policyRule must be a string <= 128 chars" };
    }
    policyRule = body.policyRule.trim();
  }

  let traceId = readSingleHeader(request, "x-trace-id");
  if (body.traceId !== undefined && body.traceId !== null) {
    if (typeof body.traceId !== "string" || body.traceId.trim().length > 64) {
      return { ok: false, message: "traceId must be a string <= 64 chars" };
    }
    traceId = body.traceId.trim() || traceId;
  } else if (traceId && traceId.length > 64) {
    return { ok: false, message: "X-Trace-Id header must be <= 64 chars" };
  }

  return {
    ok: true,
    value: {
      tenantId,
      idempotencyKey,
      serverName,
      toolName,
      arguments: toolArgs,
      traceId,
      timeoutMs,
      maxAttempts,
      requireApproval,
      policyRule,
    },
  };
}

export function registerJobRoutes(
  app: FastifyInstance,
  jobRepository: JobRepository,
  wakeupNotifier?: JobWakeupNotifier,
): void {
  app.post("/api/jobs", async (request, reply) => {
    const tenantId = extractTenantId(request);
    if (!tenantId) {
      return reply.code(400).send({
        error: "INVALID_TENANT",
        message: "X-Tenant-Id header is required and must be <= 64 chars",
      });
    }

    const parsed = parseCreateJobBody(request, tenantId);
    if (!parsed.ok) {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: parsed.message,
      });
    }

    try {
      const result = await jobRepository.createIdempotent(parsed.value);
      if (result.created && result.job.status === "QUEUED" && wakeupNotifier) {
        await wakeupNotifier.notify(result.job.id);
      }
      return reply.code(result.created ? 201 : 200).send(result);
    } catch (err) {
      if (err instanceof IdempotencyConflictError) {
        return reply.code(409).send({
          error: "IDEMPOTENCY_CONFLICT",
          message: err.message,
          existingJobId: err.existingJobId,
        });
      }
      throw err;
    }
  });

  app.get<{ Params: { id: string } }>("/api/jobs/:id", async (request, reply) => {
    const tenantId = extractTenantId(request);
    if (!tenantId) {
      return reply.code(400).send({
        error: "INVALID_TENANT",
        message: "X-Tenant-Id header is required and must be <= 64 chars",
      });
    }

    const jobId = request.params.id?.trim();
    if (!jobId || jobId.length > 36) {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        message: "Invalid job id",
      });
    }

    const record = await jobRepository.getById(tenantId, jobId);
    if (!record) {
      return reply.code(404).send({
        error: "JOB_NOT_FOUND",
        message: `Job "${jobId}" not found`,
      });
    }

    return reply.code(200).send(record);
  });
}
