import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { runNativeSuiteCase } from "./native-suite-runner.ts";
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

function credential(name: string): string {
  return readFileSync(
    new URL("./fixtures/node-tls/" + name + ".pem", import.meta.url),
    "utf8",
  );
}

const tlsParitySource = String.raw`
import { once } from "node:events";
import { get } from "node:https";
import { createServer as tcpServer } from "node:net";
import { connect, createServer, createSecureContext, rootCertificates, TLSSocket } from "node:tls";

const ca = ${JSON.stringify(credential("ca"))};
const cert = ${JSON.stringify(credential("server"))};
const key = ${JSON.stringify(credential("server-key"))};
const rsaCert = ${JSON.stringify(credential("selfsigned-rsa"))};
const rsaKey = ${JSON.stringify(credential("selfsigned-rsa-key"))};
const host = "127.0.0.1";
const servername = "localhost";

async function listening(server) {
  server.listen(0, host);
  await once(server, "listening");
  return server.address().port;
}

async function close(server) {
  const closed = once(server, "close");
  server.close();
  await closed;
}

async function inspect(port, options, inspectCertificate = false) {
  const socket = connect({ host, port, servername, ...options });
  const events = [];
  let peer = null;
  let root = null;
  let failure = null;
  let data = "";
  socket.on("connect", () => events.push("connect"));
  socket.on("ready", () => events.push("ready"));
  socket.on("secureConnect", () => {
    events.push("secureConnect");
    if (!inspectCertificate) return;
    const info = socket.getPeerCertificate();
    const chain = socket.getPeerCertificate(true);
    const issuer = chain.issuerCertificate;
    peer = {
      keys: Object.keys(info).sort(),
      subject: info.subject,
      issuer: info.issuer,
      valid_from: info.valid_from,
      valid_to: info.valid_to,
      serialNumber: info.serialNumber,
      fingerprint: info.fingerprint,
      fingerprint256: info.fingerprint256,
      fingerprint512: info.fingerprint512,
      ca: info.ca,
      modulus: info.modulus,
      exponent: info.exponent,
      infoAccess: info.infoAccess,
      bits: info.bits,
      asn1Curve: info.asn1Curve,
      nistCurve: info.nistCurve,
      pubkey: info.pubkey?.toString("hex"),
      ext_key_usage: info.ext_key_usage,
      raw: info.raw.toString("hex"),
    };
    root = {
      fingerprint256: issuer?.fingerprint256 ?? null,
      ca: issuer?.ca ?? null,
      cycle: issuer !== undefined && issuer.issuerCertificate === issuer,
    };
  });
  socket.on("data", (chunk) => { data += chunk.toString(); });
  socket.on("end", () => events.push("end"));
  socket.on("error", (err) => {
    failure = {
      code: err.code,
      message: err.message,
      reason: err.reason ?? null,
      host: err.host ?? null,
    };
  });
  await new Promise(resolve => socket.once("close", hadError => {
    events.push("close:" + hadError);
    resolve(undefined);
  }));
  return { events, data, failure, peer, root, destroyed: socket.getPeerCertificate() === null };
}

export async function run() {
  const tls = createServer({ cert, key, ALPNProtocols: ["h2"] }, socket => {
    socket.on("error", () => {});
    socket.end("payload");
  });
  tls.on("tlsClientError", () => {});
  const port = await listening(tls);
  const untrusted = await inspect(port, {});
  const mismatch = await inspect(port, { ca, servername: "wrong.example" });
  const alpn = await inspect(port, { ca, ALPNProtocols: ["http/1.1"] });
  const trusted = await inspect(port, { ca: [...rootCertificates, ca] }, true);
  await close(tls);

  const rsa = createServer({ cert: rsaCert, key: rsaKey }, socket => {
    socket.on("error", () => {});
    socket.end();
  });
  rsa.on("tlsClientError", () => {});
  const rsaPort = await listening(rsa);
  const selfSigned = await inspect(rsaPort, {});
  const rsaTrusted = await inspect(rsaPort, { ca: rsaCert }, true);
  await close(rsa);


  const context = createSecureContext({ cert, key });
  const abrupt = tcpServer(raw => {
    const socket = new TLSSocket(raw, { isServer: true, secureContext: context });
    socket.on("error", () => {});
    socket.once("secure", () => socket.write("payload", () => raw.destroy()));
  });
  const eof = await inspect(await listening(abrupt), { ca });
  await close(abrupt);

  const http = tcpServer(raw => {
    const socket = new TLSSocket(raw, { isServer: true, secureContext: context });
    socket.on("error", () => {});
    socket.once("data", () => {
      socket.write("HTTP/1.0 200 OK\r\nConnection: close\r\n\r\nclose-delimited body", () => raw.destroy());
    });
  });
  const httpPort = await listening(http);
  const body = await new Promise(resolve => {
    const request = get({ host, port: httpPort, servername, ca, agent: false }, response => {
      let body = "";
      response.on("data", chunk => { body += chunk.toString(); });
      response.on("end", () => resolve(body));
      response.on("error", err => resolve(err.code));
    });
    request.on("error", err => resolve(err.code));
  });
  await close(http);

  const tcp = tcpServer(socket => { socket.resume(); socket.end(); });
  const early = await inspect(await listening(tcp), { ca });
  await close(tcp);
  console.log(JSON.stringify({
    untrusted, mismatch, alpn, trusted, selfSigned, rsaTrusted, eof, body, early,
    roots: { populated: rootCertificates.length > 100, frozen: Object.isFrozen(rootCertificates) },
  }));
  return 42;
}
`;

const tlsParityEntry = `${tlsParitySource}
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
  const runtime = "packages/native-runtime/src/node/";
  // The hosted fixture invokes the exported run() itself.
  const binary = prepareHostedFixture(
    tlsParitySource,
    "node-tls-verification-parity",
    [
      ["node:events", runtime + "events.ts"],
      ["node:https", runtime + "https.ts"],
      ["node:net", runtime + "net.ts"],
      ["node:process", runtime + "process.ts"],
      ["node:tls", runtime + "tls.ts"],
    ],
    [],
    [],
    [],
    {
      nodeEventLoop: true,
      managedBytes: 134217728,
      allocationCapacity: 2097152,
    },
  );
  const [result] = runNativeSuiteCase(binary, [], { cleanup: true, runs: 1 });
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
