import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runNodeCoreSuiteCase } from "./node-core-suite.ts";
import { m3p6FsParitySource } from "./node-fs-parity-fixture.ts";

test("the fs parity and hot-path fixture matches Node", () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-fs-parity-oracle-"));
  try {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(m3p6FsParitySource) +
          "\nconsole.log('fixture=' + await run());",
        dir,
      ],
      { encoding: "utf8", timeout: 20000 },
    );
    assert.equal(result.status, 0, result.stdout + "\n" + result.stderr);
    assert.match(result.stdout, /fixture=42/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native node:fs parity and hot-path semantics match Node 26 (LLDB)", () => {
  runNodeCoreSuiteCase("m3p6-node-fs-parity");
});
