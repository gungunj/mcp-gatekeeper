import assert from "node:assert/strict";
import test from "node:test";
import { canonicalizeJson, computeJobRequestHash } from "../src/jobs/hash.js";

test("canonicalizeJson produces identical output regardless of nested key order", () => {
  const a = { z: 1, a: { d: true, b: [3, { y: "hi", x: null }] }, ignored: undefined };
  const b = { a: { b: [3, { x: null, y: "hi" }], d: true }, z: 1 };

  assert.equal(canonicalizeJson(a), canonicalizeJson(b));
});

test("computeJobRequestHash stays stable across reordered arguments and changes on value diff", () => {
  const base = {
    serverName: "github",
    toolName: "create_issue",
    arguments: { title: "Bug", labels: ["p1", "backend"], meta: { a: 1, b: 2 } },
    timeoutMs: 30_000,
    maxAttempts: 3,
    requireApproval: false,
    policyRule: null,
  };

  const reordered = {
    ...base,
    arguments: { meta: { b: 2, a: 1 }, labels: ["p1", "backend"], title: "Bug" },
  };

  const modified = {
    ...base,
    arguments: { ...base.arguments, title: "Different Bug" },
  };

  assert.equal(computeJobRequestHash(base), computeJobRequestHash(reordered));
  assert.notEqual(computeJobRequestHash(base), computeJobRequestHash(modified));
});
