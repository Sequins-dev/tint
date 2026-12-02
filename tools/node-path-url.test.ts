import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m1p4PathSource,
  m1p4UrlSource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

for (const [name, source] of [
  ["path", m1p4PathSource],
  ["url", m1p4UrlSource],
] as const) {
  test(name + " matches Node", async () => {
    const fixture = (await import(
      "data:text/javascript," + encodeURIComponent(stripTypeScriptTypes(source))
    )) as { run(node26: boolean): number };
    // The bootstrap Node 24 differs on a few namespace and IDNA edges.
    assert.equal(
      fixture.run(Number(process.versions.node.split(".")[0]) >= 26),
      42,
    );
  });
}

test("path and URL run with one native ESM and global identity", () => {
  runNodeCoreSuiteCase("m1p4-path-url");
});
