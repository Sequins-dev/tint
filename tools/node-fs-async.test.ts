import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { m3p2FsAsyncSource, runNodeCoreSuiteCase } from "./node-core-suite.ts";

test("the asynchronous filesystem fixture matches Node", () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-fs-async-oracle-"));
  try {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(m3p2FsAsyncSource) +
          "\nconsole.log('fixture=' + await run());",
        dir,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /fixture=42/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native async filesystem preserves identity, context, and descriptor lifetime", () => {
  runNodeCoreSuiteCase("m3p2-node-fs-async");
});
