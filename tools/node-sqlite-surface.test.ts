import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m3p4SqliteSurfaceSource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

const nodeMajor = Number(process.versions.node.split(".")[0]);

test("SQLite URI paths, StatementSync lifecycle, and DatabaseSync surface match Node", async () => {
  const js = stripTypeScriptTypes(m3p4SqliteSurfaceSource);
  const fixture = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(node26: boolean, isNative: boolean): number };
  assert.equal(fixture.run(nodeMajor >= 26, false), 42);
});

test("SQLite URI paths, StatementSync lifecycle, and DatabaseSync surface run natively under LLDB", () => {
  runNodeCoreSuiteCase("m3p4-sqlite-surface", [], {
    expectedStatus: 42,
    runs: 1,
  });
});
