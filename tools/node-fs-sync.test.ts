import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { m3p1FsSyncSource, runNodeCoreSuiteCase } from "./node-core-suite.ts";

test("the synchronous filesystem fixture matches Node", () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-fs-sync-oracle-"));
  try {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(m3p1FsSyncSource) +
          "\nconsole.log('fixture=' + await run());",
        dir,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /fixture=42/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native synchronous filesystem calls share the ESM surface", () => {
  runNodeCoreSuiteCase("m3p1-node-fs-sync");
});

test("native fs.openSync sets FD_CLOEXEC and opendirSync yields sorted entries", () => {
  runNodeCoreSuiteCase("m3p1-fs-cloexec-fcntl");
});
