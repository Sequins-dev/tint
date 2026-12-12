import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { registerNodeLoopbackFixture } from "./node-loopback-fixture.ts";
import {
  m4p4DiagnosticsChannelsSource,
  m4p4WebFormDataTypedSource,
  m4p4WebNetworkSource,
  runNodeNetSuiteCase,
} from "./node-net-suite.ts";

registerNodeLoopbackFixture(
  "fetch and EventSource",
  "m4p4-http",
  m4p4WebNetworkSource,
  ["--experimental-eventsource"],
);

registerNodeLoopbackFixture(
  "typed FormData fetch body",
  "m4p4-http-formdata-typed",
  m4p4WebFormDataTypedSource,
);

test("built-in diagnostics channels match Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(m4p4DiagnosticsChannelsSource) +
        "\nconsole.log('fixture=' + await run());",
    ],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /fixture=42/);
});

test("built-in diagnostics channels publish natively", () => {
  runNodeNetSuiteCase("m4p4-diagnostics-channels");
});
