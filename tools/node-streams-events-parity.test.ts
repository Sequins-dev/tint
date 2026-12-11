import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runNodeCoreSuiteCase } from "./node-core-suite.ts";
import { m1p8StreamsEventsParitySource } from "./node-streams-events-parity-fixture.ts";

test("streams & events parity fixture matches Node", async () => {
  const js = stripTypeScriptTypes(m1p8StreamsEventsParitySource);
  const fixture = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): Promise<number> };
  assert.equal(await fixture.run(), 42);
});

test("streams & events parity fixture runs natively under LLDB", () => {
  runNodeCoreSuiteCase("m1p8-streams-events-parity", [], {
    expectedStatus: 42,
    runs: 1,
  });
});
