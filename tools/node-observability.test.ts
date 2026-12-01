import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m2p3ObservabilitySource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

test("observability semantics match Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(m2p3ObservabilitySource) +
        "\nconsole.log('fixture=' + await run());",
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /fixture=42/);
});

test("observability modules share context across native scheduler boundaries", () => {
  runNodeCoreSuiteCase("m2p3-node-observability");
});
