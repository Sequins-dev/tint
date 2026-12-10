import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  dnsLookupAsyncSource,
  m4p1DnsSource,
  m4p1NetSource,
  m4p1TypedSource,
  runNodeNetSuiteCase,
  type NodeNetSuiteCaseName,
} from "./node-net-suite.ts";

for (const [name, caseName, source] of [
  ["typed", "m4p1-typed", m4p1TypedSource],
  ["dns async lookup", "dns-lookup-async", dnsLookupAsyncSource],
  ["dns", "m4p1-dns", m4p1DnsSource],
  ["net", "m4p1-net", m4p1NetSource],
] satisfies [string, NodeNetSuiteCaseName, string][]) {
  test(name + " matches Node on loopback", () => {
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
  test(name + " runs natively on loopback", () => {
    runNodeNetSuiteCase(caseName);
  });
}
