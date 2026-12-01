import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m4p3HttpsSource,
  m4p3TlsSource,
  m4p3UdpSource,
  runNodeNetSuiteCase,
  type NodeNetSuiteCaseName,
} from "./node-net-suite.ts";

const fixtures: readonly [string, NodeNetSuiteCaseName, string][] = [
  ["udp", "m4p3-udp", m4p3UdpSource],
  ["tls", "m4p3-tls", m4p3TlsSource],
  ["https", "m4p3-https", m4p3HttpsSource],
];
for (const [name, caseName, source] of fixtures) {
  test(name + " loopback matches Node", () => {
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
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /^fixture=42$/m);
  });

  test(name + " loopback runs natively", () => {
    runNodeNetSuiteCase(caseName);
  });
}
