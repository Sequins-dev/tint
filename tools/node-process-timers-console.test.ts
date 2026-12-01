import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m1p6ProcessTimersConsoleSource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

test("process, timers and console fixture matches Node", async () => {
  const module = (await import(
    "data:text/javascript," +
      encodeURIComponent(stripTypeScriptTypes(m1p6ProcessTimersConsoleSource))
  )) as { run(tint: boolean): Promise<number> };
  assert.equal(await module.run(false), 42);
});

test("process, timers and console share the native realm and event loop", () => {
  runNodeCoreSuiteCase("m1p6-process-timers-console");
});
