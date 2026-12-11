import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runNodeCoreSuiteCase } from "./node-core-suite.ts";
import { m3p5CryptoZlibParitySource } from "./node-crypto-zlib-parity-fixture.ts";

test("crypto and zlib parity matches Node", () => {
  const nodeBin =
    process.env.NODE26 ??
    (existsSync("/opt/homebrew/bin/node")
      ? "/opt/homebrew/bin/node"
      : process.execPath);
  const result = spawnSync(
    nodeBin,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(m3p5CryptoZlibParitySource) +
        '\nconsole.log("fixture=" + await run());',
    ],
    { encoding: "utf8", env: { ...process.env, TZ: "UTC" }, timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /fixture=42/);
});

test("crypto and zlib parity + async offloading runs natively", () => {
  runNodeCoreSuiteCase("m3p5-crypto-zlib-parity");
});
