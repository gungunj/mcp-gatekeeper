import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LocalFileArtifactStore } from "../artifacts/store.js";
import type { JobRecord } from "../jobs/repository.js";
import {
  UpstreamMcpRegistry,
  createBuiltinReadonlyServerConfig,
} from "../mcp/upstream.js";
import { ToolPolicyEngine } from "../policy/tool-policy.js";
import { CircuitBreakerRegistry } from "../resilience/circuit-breaker.js";
import { createMcpJobHandler } from "../worker/mcp-handler.js";

export type EvalExpectedOutcome = "SUCCEEDED" | "PENDING_APPROVAL" | "FAILED";

export interface EvalCase {
  id: string;
  category: string;
  serverName: string;
  toolName: string;
  arguments: Record<string, unknown>;
  expectedOutcome: EvalExpectedOutcome;
  expectTruncated?: boolean;
  expectContains?: string;
}

export interface EvalCaseResult {
  id: string;
  category: string;
  expectedOutcome: EvalExpectedOutcome;
  trialPasses: boolean[];
  passAt1: boolean;
  passAllTrials: boolean;
  avgLatencyMs: number;
  rawChars: number;
  inlineChars: number;
  truncated: boolean;
}

export interface EvalSummaryReport {
  totalCases: number;
  trialsPerCase: number;
  passAt1: number;
  passPowK: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  oversizedTruncatedCount: number;
  totalRawChars: number;
  totalInlineChars: number;
  savedChars: number;
  savedCharsPct: number;
  estimatedSavedTokens: number;
  cases: EvalCaseResult[];
}

export interface RunEvalOptions {
  casesPath?: string;
  trials?: number;
  maxInlineChars?: number;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]! * 100) / 100;
}

function buildSyntheticJob(evalCase: EvalCase, trialIndex: number): JobRecord {
  const now = new Date().toISOString();
  return {
    id: `${evalCase.id}-t${trialIndex}`,
    tenantId: "eval-tenant",
    idempotencyKey: `${evalCase.id}-t${trialIndex}`,
    requestHash: "0".repeat(64),
    serverName: evalCase.serverName,
    toolName: evalCase.toolName,
    arguments: evalCase.arguments,
    traceId: `eval-${evalCase.id}`,
    status: "RUNNING",
    timeoutMs: 5_000,
    queuedAt: now,
    availableAt: now,
    leaseOwner: "eval-runner",
    leaseExpiresAt: now,
    fenceToken: 1,
    attemptCount: 1,
    maxAttempts: 1,
    resultJson: null,
    artifactUri: null,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Replay sanitized traffic cases through policy engine, real read-only MCP server,
 * circuit breaker, and 60/40 artifact offloader to compute pass@1, pass^k, and context savings.
 */
export async function runTrafficEval(options: RunEvalOptions = {}): Promise<EvalSummaryReport> {
  const defaultCasesPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../eval/cases.json",
  );
  const casesPath = options.casesPath ?? defaultCasesPath;
  const trials = Math.max(1, options.trials ?? 3);
  const maxInlineChars = options.maxInlineChars ?? 4_000;

  const rawCases = JSON.parse(await readFile(casesPath, "utf8")) as EvalCase[];
  const tmpArtifactDir = await mkdtemp(path.join(os.tmpdir(), "mcp-gatekeeper-eval-"));
  const artifactStore = new LocalFileArtifactStore(tmpArtifactDir);
  const registry = new UpstreamMcpRegistry([
    createBuiltinReadonlyServerConfig("readonly-local", process.cwd()),
  ]);
  const policyEngine = new ToolPolicyEngine();
  const breakers = new CircuitBreakerRegistry({ failureThreshold: 10, resetTimeoutMs: 5_000 });
  const handler = createMcpJobHandler(registry, breakers, {
    store: artifactStore,
    maxInlineChars,
  });

  const allLatencies: number[] = [];
  const caseResults: EvalCaseResult[] = [];

  try {
    for (const evalCase of rawCases) {
      const trialPasses: boolean[] = [];
      let caseLatencySum = 0;
      let sampleRawChars = 0;
      let sampleInlineChars = 0;
      let sampleTruncated = false;

      for (let t = 0; t < trials; t++) {
        const startedAt = performance.now();
        let actualOutcome: EvalExpectedOutcome;
        let resultJson = "";
        let truncated = false;
        let rawChars = 0;
        let inlineChars = 0;

        const policy = policyEngine.evaluate(evalCase.serverName, evalCase.toolName);
        if (policy.requireApproval) {
          actualOutcome = "PENDING_APPROVAL";
        } else {
          try {
            const job = buildSyntheticJob(evalCase, t);
            const output = await handler(job, { signal: new AbortController().signal });
            actualOutcome = "SUCCEEDED";
            resultJson = output.resultJson;
            inlineChars = resultJson.length;
            truncated = Boolean(output.artifactUri);

            if (output.artifactUri) {
              const full = await artifactStore.read({
                tenantId: job.tenantId,
                artifactId: job.id,
              });
              rawChars = full ? full.length : inlineChars;
            } else {
              rawChars = inlineChars;
            }
          } catch {
            actualOutcome = "FAILED";
          }
        }

        const elapsedMs = performance.now() - startedAt;
        allLatencies.push(elapsedMs);
        caseLatencySum += elapsedMs;

        let passed = actualOutcome === evalCase.expectedOutcome;
        if (passed && evalCase.expectTruncated !== undefined) {
          passed = truncated === evalCase.expectTruncated;
        }
        if (passed && evalCase.expectContains) {
          passed = resultJson.includes(evalCase.expectContains);
        }

        trialPasses.push(passed);
        if (t === 0) {
          sampleRawChars = rawChars;
          sampleInlineChars = inlineChars;
          sampleTruncated = truncated;
        }
      }

      caseResults.push({
        id: evalCase.id,
        category: evalCase.category,
        expectedOutcome: evalCase.expectedOutcome,
        trialPasses,
        passAt1: Boolean(trialPasses[0]),
        passAllTrials: trialPasses.every(Boolean),
        avgLatencyMs: Math.round((caseLatencySum / trials) * 100) / 100,
        rawChars: sampleRawChars,
        inlineChars: sampleInlineChars,
        truncated: sampleTruncated,
      });
    }
  } finally {
    await registry.closeAll();
    await rm(tmpArtifactDir, { recursive: true, force: true });
  }

  const totalCases = caseResults.length;
  const passAt1Count = caseResults.filter((c) => c.passAt1).length;
  const passAllCount = caseResults.filter((c) => c.passAllTrials).length;
  const oversizedTruncatedCount = caseResults.filter((c) => c.truncated).length;
  const totalRawChars = caseResults.reduce((sum, c) => sum + c.rawChars, 0);
  const totalInlineChars = caseResults.reduce((sum, c) => sum + c.inlineChars, 0);
  const savedChars = Math.max(0, totalRawChars - totalInlineChars);
  const savedCharsPct =
    totalRawChars > 0 ? Math.round((savedChars / totalRawChars) * 10_000) / 100 : 0;
  const estimatedSavedTokens = Math.ceil(savedChars / 4);

  return {
    totalCases,
    trialsPerCase: trials,
    passAt1: totalCases > 0 ? Math.round((passAt1Count / totalCases) * 10_000) / 10_000 : 0,
    passPowK: totalCases > 0 ? Math.round((passAllCount / totalCases) * 10_000) / 10_000 : 0,
    p50LatencyMs: percentile(allLatencies, 50),
    p95LatencyMs: percentile(allLatencies, 95),
    oversizedTruncatedCount,
    totalRawChars,
    totalInlineChars,
    savedChars,
    savedCharsPct,
    estimatedSavedTokens,
    cases: caseResults,
  };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const jsonFlag = process.argv.includes("--json");
  runTrafficEval()
    .then((report) => {
      if (jsonFlag) {
        console.log(JSON.stringify(report, null, 2));
        return;
      }
      console.log("=== MCP-Gatekeeper Traffic Replay Eval ===");
      console.log(`Cases: ${report.totalCases} (trials/case: ${report.trialsPerCase})`);
      console.log(`pass@1: ${(report.passAt1 * 100).toFixed(1)}%`);
      console.log(`pass^${report.trialsPerCase}: ${(report.passPowK * 100).toFixed(1)}%`);
      console.log(`Latency: p50=${report.p50LatencyMs}ms, p95=${report.p95LatencyMs}ms`);
      console.log(
        `60/40 Offload: ${report.oversizedTruncatedCount} oversized cases truncated | ` +
          `${report.totalRawChars} -> ${report.totalInlineChars} chars ` +
          `(saved ${report.savedChars} chars / ~${report.estimatedSavedTokens} tokens, ${report.savedCharsPct}%)`,
      );
      if (report.passPowK < 1) {
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      console.error("Eval failed:", err);
      process.exit(1);
    });
}
