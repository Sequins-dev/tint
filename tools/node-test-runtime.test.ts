import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { m2p1NodeTestSource, runNodeCoreSuiteCase } from "./node-core-suite.ts";

test("runner lifecycle and mock behavior match Node", () => {
  const node = process.env.NODE26 ?? process.execPath;
  const result = spawnSync(
    node,
    [
      "--input-type=module",
      "--test-reporter=tap",
      "-e",
      stripTypeScriptTypes(m2p1NodeTestSource) +
        "\nconsole.log('fixture=' + await run());",
    ],
    {
      encoding: "utf8",
      timeout: 10000,
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /fixture=42/);
  assert.match(result.stdout, /marked todo.*expected failure/);
  assert.match(result.stdout, /marked skip.*irrelevant/);
});

test("native tests share ESM identities and the isolate scheduler", () => {
  runNodeCoreSuiteCase("m2p1-node-test");
});
