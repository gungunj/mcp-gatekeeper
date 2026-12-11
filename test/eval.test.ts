import assert from "node:assert/strict";
import test from "node:test";
import { redactSensitiveData } from "../src/eval/redact.js";
import { runTrafficEval } from "../src/eval/runner.js";

test("redactSensitiveData masks secret keys, Bearer tokens, JWTs, API keys, and DB URLs", () => {
  const input = {
    password: "super-secret-password",
    nested: {
      apiKey: "plain-key",
      note: "Auth: Bearer abc.def.ghi and sk-live_1234567890abcdef and mysql://root:s3cr3t@127.0.0.1:3307/db",
      jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMSJ9.signature1234567890",
      safeField: "hello-world",
    },
  };

  const redacted = redactSensitiveData(input) as {
    password: string;
    nested: {
      apiKey: string;
      note: string;
      jwt: string;
      safeField: string;
    };
  };

  assert.equal(redacted.password, "[REDACTED]");
  assert.equal(redacted.nested.apiKey, "[REDACTED]");
  assert.equal(redacted.nested.safeField, "hello-world");
  assert.equal(redacted.nested.jwt, "[REDACTED_JWT]");
  assert.ok(!redacted.nested.note.includes("abc.def.ghi"));
  assert.ok(!redacted.nested.note.includes("1234567890abcdef"));
  assert.ok(!redacted.nested.note.includes("s3cr3t"));
  assert.match(redacted.nested.note, /Bearer \[REDACTED\]/);
  assert.match(redacted.nested.note, /sk-\[REDACTED\]/);
  assert.match(redacted.nested.note, /mysql:\/\/root:\[REDACTED\]@127\.0\.0\.1:3307\/db/);
});

test("20-case traffic replay eval achieves 100% pass@1 and pass^3 with measurable 60/40 token savings", async () => {
  const report = await runTrafficEval({ trials: 3, maxInlineChars: 4_000 });

  assert.equal(report.totalCases, 20);
  assert.equal(report.trialsPerCase, 3);
  assert.equal(report.passAt1, 1);
  assert.equal(report.passPowK, 1);
  assert.ok(report.oversizedTruncatedCount >= 4);
  assert.ok(report.savedChars > 10_000, `Expected substantial char savings, got ${report.savedChars}`);
  assert.ok(report.estimatedSavedTokens > 2_500);
  assert.ok(report.savedCharsPct > 50);
});
