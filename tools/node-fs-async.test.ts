import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  m3p2FsAsyncSource,
  m3p2FsBlockingPoolSource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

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

test("async fs blocking-pool concurrency, non-blocking timers, and AbortSignal match Node", () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-fs-pool-oracle-"));
  try {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(m3p2FsBlockingPoolSource) +
          "\nconsole.log('fs-blocking-pool=' + await run());",
        dir,
      ],
      { encoding: "utf8", timeout: 30000 },
    );
    assert.equal(result.status, 0, result.stdout + "\n" + result.stderr);
    assert.match(result.stdout, /fs-blocking-pool=42/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native async fs offloads to blocking pool without stalling event loop (LLDB)", () => {
  runNodeCoreSuiteCase("m3p2-fs-blocking-pool");
});
