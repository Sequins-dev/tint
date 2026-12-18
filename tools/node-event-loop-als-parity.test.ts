import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runNodeCoreSuiteCase } from "./node-core-suite.ts";
import { m1p8EventLoopAlsParitySource } from "./node-event-loop-als-parity-fixture.ts";

test("event loop phase ordering and AsyncLocalStorage match Node.js oracle", async () => {
  const js = stripTypeScriptTypes(m1p8EventLoopAlsParitySource);
  const mod = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): Promise<number> };
  assert.equal(await mod.run(), 42);
});

test("event loop phase ordering and AsyncLocalStorage match natively under LLDB", () => {
  runNodeCoreSuiteCase("m1p8-event-loop-als-parity", [], {
    expectedStatus: 42,
    runs: 1,
  });
});
