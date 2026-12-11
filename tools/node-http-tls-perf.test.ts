import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m4p4HttpTlsPerfSource,
  runNodeNetSuiteCase,
} from "./node-net-suite.ts";

test("HTTP/1, HTTP/2, net, and TLS hot-path regressions match Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(m4p4HttpTlsPerfSource) +
        '\nconsole.log("fixture=" + await run());',
    ],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /^fixture=42$/m);
});

test("HTTP/1, HTTP/2, net, and TLS hot-path regressions run natively", () => {
  runNodeNetSuiteCase("m4p4-http-tls-perf", {
    runs: 1,
    expectedStatus: 42,
  });
});
