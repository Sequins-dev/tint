import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runNodeCoreSuiteCase } from "./node-core-suite.ts";
import { m3p5CryptoZlibParitySource } from "./node-crypto-zlib-parity-fixture.ts";

test("crypto and zlib parity matches Node", () => {
  const candidates = new Set<string>([process.execPath]);
  const node26 = process.env.NODE26 ?? "/opt/homebrew/opt/node@26/bin/node";
  if (existsSync(node26)) candidates.add(node26);
  const script =
    stripTypeScriptTypes(m3p5CryptoZlibParitySource) +
    '\nconsole.log("fixture=" + await run());';
  for (const nodeBin of candidates) {
    const result = spawnSync(nodeBin, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      env: { ...process.env, TZ: "UTC" },
      timeout: 30000,
    });
    assert.equal(result.status, 0, `${nodeBin}: ${result.stderr}`);
    assert.match(result.stdout, /fixture=42/);
  }
});

test("crypto and zlib parity + async offloading runs natively", () => {
  runNodeCoreSuiteCase("m3p5-crypto-zlib-parity");
});
