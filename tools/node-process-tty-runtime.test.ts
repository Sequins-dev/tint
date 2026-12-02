import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m3p3ProcessTtySource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

test("process and terminal fixture matches Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(m3p3ProcessTtySource) +
        "\nconsole.log(await run());",
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^42\s*$/);
});

test("native process and terminal modules share streams and POSIX status", () => {
  runNodeCoreSuiteCase("m3p3-node-process-tty");
});
