import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m3p5CompressionSource,
  m3p5CryptoSource,
  m3p5StdioSource,
  runNodeCoreSuiteCase,
  type NodeCoreSuiteCaseName,
} from "./node-core-suite.ts";

for (const [name, caseName, source] of [
  ["compression", "m3p5-compression", m3p5CompressionSource],
  ["stdio", "m3p5-stdio", m3p5StdioSource],
  ["crypto", "m3p5-crypto", m3p5CryptoSource],
  ["crypto (typed caller)", "m3p5-crypto-typed", m3p5CryptoSource],
] satisfies [string, NodeCoreSuiteCaseName, string][]) {
  test(name + " matches Node", () => {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(source) +
          '\nconsole.log("fixture=" + await run());',
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /fixture=42/);
  });
  test(name + " runs natively", () => {
    runNodeCoreSuiteCase(caseName);
  });
}
