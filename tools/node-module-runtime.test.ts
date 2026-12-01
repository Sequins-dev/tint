import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m2p4NodeModuleSource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

test("module utilities and hook ordering match Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(m2p4NodeModuleSource) +
        "\nconsole.log('fixture=' + await run());",
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /fixture=42/);
});

test("native ESM hooks share the captured graph and canonical module identities", () => {
  runNodeCoreSuiteCase("m2p4-node-module");
});
