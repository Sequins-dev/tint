import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m4p2HttpAlsKeepAliveSource,
  m4p2HttpMixedSource,
  m4p2HttpTypedSource,
  m4p2HttpUntypedSource,
  runNodeNetSuiteCase,
  type NodeNetSuiteCaseName,
} from "./node-net-suite.ts";

const fixtures: readonly [string, NodeNetSuiteCaseName, string][] = [
  ["mixed", "m4p2-http-mixed", m4p2HttpMixedSource],
  ["typed", "m4p2-http-typed", m4p2HttpTypedSource],
  ["untyped", "m4p2-http-untyped", m4p2HttpUntypedSource],
];
for (const [name, caseName, source] of fixtures) {
  test("HTTP " + name + " loopback matches Node", () => {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(source) +
          '\nconsole.log("fixture=" + await run());',
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^fixture=42$/m);
  });

  test("HTTP " + name + " loopback runs natively", () => {
    runNodeNetSuiteCase(caseName);
  });
}

test("HTTP/HTTPS/fetch keep-alive AsyncLocalStorage isolation matches Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(m4p2HttpAlsKeepAliveSource) +
        '\nconsole.log("fixture=" + await run());',
    ],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^fixture=42$/m);
});

test("HTTP/HTTPS/fetch keep-alive AsyncLocalStorage isolation runs natively", () => {
  runNodeNetSuiteCase("m4p2-http-als-keepalive");
});
