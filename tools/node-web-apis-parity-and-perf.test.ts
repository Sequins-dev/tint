import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m4p4WebApisParitySource,
  runNodeNetSuiteCase,
} from "./node-net-suite.ts";

test("Web APIs & streams parity fixture matches Node", () => {
  const out = spawnSync(
    process.execPath,
    [
      "--experimental-eventsource",
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(m4p4WebApisParitySource) +
        '\nconsole.log("fixture=" + await run(true));',
    ],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(out.status, 0, out.stderr + out.stdout);
  assert.match(out.stdout, /^fixture=42$/m);
});

test("Web APIs & streams parity fixture runs natively under LLDB", () => {
  runNodeNetSuiteCase("m4p4-web-apis-parity", {
    expectedStatus: 42,
    runs: 1,
  });
});
