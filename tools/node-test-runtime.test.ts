import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m2p1NodeTestParentFinishedSource,
  m2p1NodeTestSource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

function runNodeScript(source: string) {
  const node = process.env.NODE26 ?? process.execPath;
  return spawnSync(
    node,
    [
      "--input-type=module",
      "--test-reporter=tap",
      "-e",
      stripTypeScriptTypes(source) + "\nconsole.log('fixture=' + await run());",
    ],
    {
      encoding: "utf8",
      timeout: 10000,
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    },
  );
}

test("runner lifecycle and mock behavior match Node", () => {
  const result = runNodeScript(m2p1NodeTestSource);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /fixture=42/);
  assert.match(result.stdout, /marked todo.*expected failure/);
  assert.match(result.stdout, /marked skip.*irrelevant/);
  assert.match(
    result.stdout,
    /# Subtest: async-suite\n\s+# Subtest: late-it\n\s+ok 1 - late-it\b/,
  );
  assert.match(
    result.stdout,
    /# Subtest: outer-helper\n\s+# Subtest: nested-via-top-level\n\s+ok 1 - nested-via-top-level\b[\s\S]*?# Subtest: second-via-top-level\n\s+ok 2 - second-via-top-level\b/,
  );
  assert.match(
    result.stdout,
    /# Subtest: unawaited-top-level-outer\n\s+# Subtest: unawaited-top-level-child\n\s+ok 1 - unawaited-top-level-child\b/,
  );
  const major = Number(process.versions.node.split(".")[0]);
  if (major >= 26 && process.env.NODE26 === undefined)
    assert.match(result.stdout, /hasGetTestContext=true/);
});

test("registering after parent finished fails in Node", () => {
  const result = runNodeScript(m2p1NodeTestParentFinishedSource);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /fixture=42/);
  assert.match(result.stdout, /not ok \d+ - after-test-finished/);
  assert.match(result.stdout, /not ok \d+ - after-ctx-finished/);
  assert.match(result.stdout, /not ok \d+ - after-suite-finished/);
  assert.match(result.stdout, /parentAlreadyFinished/);
});

test("native tests share ESM identities and the isolate scheduler", () => {
  const [result] = runNodeCoreSuiteCase("m2p1-node-test");
  assert.ok(result !== undefined);
  assert.match(result.stdout, /hasGetTestContext=true/);
  assert.match(
    result.stdout,
    /# Subtest: async-suite\n\s+ok 1 - late-it\n\s+1\.\.1\nok \d+ - async-suite/,
  );
  assert.match(
    result.stdout,
    /# Subtest: outer-helper\n\s+ok 1 - nested-via-top-level\n\s+ok 2 - second-via-top-level\n\s+1\.\.2\nok \d+ - outer-helper/,
  );
  assert.match(
    result.stdout,
    /# Subtest: unawaited-top-level-outer\n\s+ok 1 - unawaited-top-level-child\n\s+1\.\.1\nok \d+ - unawaited-top-level-outer/,
  );
});

test("native tests report parentAlreadyFinished instead of re-rooting", () => {
  const [result] = runNodeCoreSuiteCase("m2p1-node-test-parent-finished");
  assert.ok(result !== undefined);
  assert.match(result.stdout, /not ok \d+ - after-test-finished/);
  assert.match(result.stdout, /not ok \d+ - after-ctx-finished/);
  assert.match(result.stdout, /not ok \d+ - after-suite-finished/);
  assert.match(
    result.stdout,
    /test could not be started because its parent finished/,
  );
});
