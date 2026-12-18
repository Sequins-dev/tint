import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runNodeCoreSuiteCase } from "./node-core-suite.ts";
import { m1p8ErrorCodesParitySource } from "./node-error-codes-parity-fixture.ts";

test("Node.js error codes match Node.js oracle", async () => {
  const js = stripTypeScriptTypes(m1p8ErrorCodesParitySource);
  const mod = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): Promise<number> };
  assert.equal(await mod.run(), 42);
});

test("Node.js error codes match natively under LLDB", () => {
  runNodeCoreSuiteCase("m3p6-error-codes-parity", [], {
    expectedStatus: 42,
    runs: 1,
  });
});
