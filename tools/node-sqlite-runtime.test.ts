import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m3p4MixedSource,
  m3p4TypedSource,
  m3p4UntypedSource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

for (const [name, source] of [
  ["typed", m3p4TypedSource],
  ["untyped", m3p4UntypedSource],
  ["mixed", m3p4MixedSource],
] as const)
  test("SQLite matches Node for " + name + " callers", () => {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        // The Node 24 bootstrap host accepts a comment-only statement.
        stripTypeScriptTypes(source) +
          '\nconsole.log(run(Number(process.versions.node.split(".")[0]) >= 26));',
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^42\s*$/);
  });

for (const [name, caseName] of [
  ["typed", "m3p4-typed"],
  ["untyped", "m3p4-untyped"],
] as const)
  test("native SQLite binds exact integers for " + name + " callers", () => {
    runNodeCoreSuiteCase(caseName);
  });

test("native SQLite uses the ESM API", () => {
  runNodeCoreSuiteCase("m3p4-node-sqlite");
});
