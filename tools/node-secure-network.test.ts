import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m4p3HttpsSource,
  m4p3TlsSource,
  m4p3TlsVerificationParitySource,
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

const tlsParityEntry = `${m4p3TlsVerificationParitySource}
import process from "node:process";
process.exitCode = await run();
`;

function tlsOracle() {
  return spawnSync(
    process.env.NODE26 ?? process.execPath,
    ["--input-type=module", "-e", tlsParityEntry],
    { encoding: "utf8", timeout: 15000 },
  );
}

test("TLS verification, peer certificates and EOF match Node", () => {
  const reference = tlsOracle();
  assert.equal(reference.status, 42, reference.stderr);
  const result = JSON.parse(reference.stdout);
  assert.equal(
    result.untrusted.failure.code,
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  );
  assert.equal(result.mismatch.failure.code, "ERR_TLS_CERT_ALTNAME_INVALID");
  assert.equal(
    result.alpn.failure.code,
    "ERR_SSL_TLSV1_ALERT_NO_APPLICATION_PROTOCOL",
  );
  assert.deepEqual(result.eof.events, [
    "connect",
    "ready",
    "secureConnect",
    "end",
    "close:false",
  ]);
  assert.equal(result.eof.data, "payload");
  assert.equal(result.body, "close-delimited body");
  assert.equal(result.early.failure.code, "ECONNRESET");
  assert.equal(result.selfSigned.failure.code, "DEPTH_ZERO_SELF_SIGNED_CERT");
  assert.deepEqual(result.rsaTrusted.peer.subject.OU, ["One", "Two"]);
  assert.equal(result.rsaTrusted.peer.exponent, "0x10001");
  assert.deepEqual(result.rsaTrusted.peer.infoAccess["OCSP - URI"], [
    "http://ocsp.example.test",
  ]);
  assert.equal(result.rsaTrusted.root.cycle, true);
  assert.deepEqual(result.roots, { populated: true, frozen: true });
});

test("TLS verification, peer certificates and EOF run natively", () => {
  const [result] = runNodeNetSuiteCase("m4p3-tls-verification-parity", {
    runs: 1,
  });
  if (result === undefined) return;
  const reference = tlsOracle();
  assert.equal(reference.status, 42, reference.stderr);
  const expected = JSON.parse(reference.stdout);
  // The CI bootstrap Node may predate this Node 26 verification hint.
  const hint =
    "; if the root CA is installed locally, try running Node.js with --use-system-ca";
  for (const failure of [
    expected.untrusted.failure,
    expected.selfSigned.failure,
  ]) {
    if (!failure.message.endsWith(hint)) failure.message += hint;
  }
  // The OpenSSL error prefix embeds its source path and line number.
  const actual = JSON.parse(result.stdout);
  assert.match(
    actual.alpn.failure.message,
    /tlsv1 alert no application protocol/i,
  );
  actual.alpn.failure.message = expected.alpn.failure.message;
  assert.deepEqual(actual, expected);
});
