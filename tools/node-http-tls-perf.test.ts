import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import {
  parseFixtureModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";

const pem = (name: string): string =>
  JSON.stringify(
    readFileSync(
      new URL("./fixtures/node-tls/" + name + ".pem", import.meta.url),
      "utf8",
    ),
  );

const nodeModules = "packages/native-runtime/src/node/";
function nodeBuiltinDeps(
  builtins: readonly string[],
): readonly [string, string][] {
  return builtins.map((builtin): [string, string] => [
    "node:" + builtin,
    nodeModules + builtin + ".ts",
  ]);
}

const regressionSource = `
import http from "node:http";
import https from "node:https";
import http2 from "node:http2";
import net from "node:net";
import tls from "node:tls";
import { once } from "node:events";
import { Buffer } from "node:buffer";

const CA: string = ${pem("ca")};
const CERT: string = ${pem("server")};
const KEY: string = ${pem("server-key")};

async function testFragmentedHttp1(): Promise<number> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      res.end(
        req.method + "|" + req.url + "|" + req.headers["x-split"] + "|" + body + "|" + (req.trailers["x-end"] ?? ""),
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;

  // 1. Send request head + chunked body + trailers in tiny segments straddling CRLF boundaries
  const wire =
    "POST /frag HTTP/1.1\\r\\nHost: localhost\\r\\nX-Split: val-1\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n" +
    "5;ext=1\\r\\nhello\\r\\n6\\r\\n world\\r\\n0\\r\\nX-End: ok\\r\\n\\r\\n";
  const sock = net.connect(port, "127.0.0.1");
  await once(sock, "connect");
  let resp = "";
  sock.setEncoding("utf8");
  sock.on("data", (d) => { resp += d; });
  const closed1 = once(sock, "close");
  for (let i = 0; i < wire.length; i += 3) {
    sock.write(wire.slice(i, i + 3));
    await new Promise((r) => setTimeout(r, 1));
  }
  sock.end();
  await closed1;
  if (!resp.endsWith("POST|/frag|val-1|hello world|ok")) return 10;

  // 2. Fragmented oversized header triggers 431 across multi-chunk scan
  const sock2 = net.connect(port, "127.0.0.1");
  await once(sock2, "connect");
  let resp2 = "";
  let sock2Err: (Error & { code?: string }) | undefined;
  sock2.setEncoding("utf8");
  sock2.on("data", (d) => { resp2 += d; });
  // Closing a server socket after rejecting an oversized header while unread
  // bytes remain in flight legitimately triggers TCP RST (ECONNRESET/EPIPE).
  sock2.on("error", (err: Error & { code?: string }) => {
    if (err.code !== "ECONNRESET" && err.code !== "EPIPE") sock2Err = err;
  });
  const closed2 = new Promise<void>((resolve) => {
    sock2.once("close", () => resolve());
  });
  sock2.write("GET / HTTP/1.1\\r\\nHost: localhost\\r\\nX-Big: ");
  const pad = "a".repeat(4096);
  for (let i = 0; i < 5; i++) {
    if (sock2.destroyed || resp2.length > 0) break;
    sock2.write(pad);
    await new Promise((r) => setTimeout(r, 2));
  }
  await closed2;
  if (sock2Err !== undefined) throw sock2Err;
  if (!resp2.startsWith("HTTP/1.1 431")) return 11;

  const closed = once(server, "close");
  server.close();
  await closed;
  return 0;
}

async function testServerTimeoutSweep(): Promise<number> {
  let clientErrCode = "";
  const server = http.createServer(
    { headersTimeout: 70, requestTimeout: 160, connectionsCheckingInterval: 25 },
    (req, res) => {
      req.resume();
      req.on("end", () => res.end("done"));
    },
  );
  server.on("clientError", (err: Error & { code?: string }, socket) => {
    clientErrCode = String(err.code ?? "");
    if (!socket.destroyed)
      socket.end("HTTP/1.1 408 Request Timeout\\r\\nConnection: close\\r\\n\\r\\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;

  // 1. Stall during headers -> 408
  const c1 = net.connect(port, "127.0.0.1");
  await once(c1, "connect");
  let out1 = "";
  c1.setEncoding("utf8");
  c1.on("data", (d) => { out1 += d; });
  const close1 = once(c1, "close");
  c1.write("GET /slow-head HTTP/1.1\\r\\n");
  await close1;
  if (!out1.startsWith("HTTP/1.1 408") || clientErrCode !== "ERR_HTTP_REQUEST_TIMEOUT")
    return 20;

  // 2. Stall during request body -> 408
  clientErrCode = "";
  const c2 = net.connect(port, "127.0.0.1");
  await once(c2, "connect");
  let out2 = "";
  c2.setEncoding("utf8");
  c2.on("data", (d) => { out2 += d; });
  const close2 = once(c2, "close");
  c2.write("POST /slow-body HTTP/1.1\\r\\nHost: localhost\\r\\nContent-Length: 100\\r\\n\\r\\n12345");
  await close2;
  if (!out2.startsWith("HTTP/1.1 408") || clientErrCode !== "ERR_HTTP_REQUEST_TIMEOUT")
    return 21;

  const closed = once(server, "close");
  server.close();
  await closed;

  // 3. Disabled timeouts (0) do not fire
  const serverOff = http.createServer(
    { headersTimeout: 0, requestTimeout: 0, connectionsCheckingInterval: 20 },
    (_req, res) => res.end("ok"),
  );
  serverOff.listen(0, "127.0.0.1");
  await once(serverOff, "listening");
  const portOff = (serverOff.address() as { port: number }).port;
  const c3 = net.connect(portOff, "127.0.0.1");
  await once(c3, "connect");
  let out3 = "";
  c3.setEncoding("utf8");
  c3.on("data", (d) => { out3 += d; });
  const close3 = once(c3, "close");
  c3.write("GET / HTTP/1.1\\r\\n");
  await new Promise((r) => setTimeout(r, 70));
  c3.write("Host: localhost\\r\\nConnection: close\\r\\n\\r\\n");
  await close3;
  if (!out3.endsWith("ok")) return 22;

  const closedOff = once(serverOff, "close");
  serverOff.close();
  await closedOff;
  return 0;
}

async function testNetWritevAndTimeoutShorten(): Promise<number> {
  const received: Buffer[] = [];
  const server = net.createServer((socket) => {
    socket.on("data", (d) => received.push(d));
    socket.on("end", () => socket.end("ACK"));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;

  const client = net.connect(port, "127.0.0.1");
  await once(client, "connect");

  // Coalesced small corked batch
  client.cork();
  client.write(Buffer.from("HEAD:"));
  client.write(Buffer.from("MIDDLE:"));
  client.write(Buffer.from("TAIL\\n"));
  client.uncork();

  // Zero-copy large corked batch (> 72 KiB)
  const big = Buffer.alloc(131072, 0x41);
  client.cork();
  client.write(Buffer.from("BIG:"));
  client.write(big);
  client.write(Buffer.from(":END"));
  client.uncork();

  // Shorten timeout after arming a long one and disabling
  let fired = 0;
  client.setTimeout(5000, () => { fired++; });
  client.setTimeout(0);
  client.setTimeout(50, () => { fired++; });
  await new Promise((r) => setTimeout(r, 110));
  if (fired === 0) return 30;
  client.setTimeout(0);

  client.end();
  let ack = "";
  client.setEncoding("utf8");
  for await (const c of client) ack += c;
  if (ack !== "ACK") return 31;

  const full = Buffer.concat(received);
  const expected = Buffer.concat([
    Buffer.from("HEAD:MIDDLE:TAIL\\nBIG:"),
    big,
    Buffer.from(":END"),
  ]);
  if (!full.equals(expected)) return 32;

  const closed = once(server, "close");
  server.close();
  await closed;
  return 0;
}

async function testHttp2LargeWindowAndTls(): Promise<number> {
  const payload = Buffer.alloc(262144); // 256 KiB (> 4x initial 64 KiB window)
  for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff;

  for (const secure of [false, true]) {
    const server = secure
      ? http2.createSecureServer({ key: KEY, cert: CERT })
      : http2.createServer();
    server.on("stream", (stream) => {
      stream.respond({ ":status": 200 });
      stream.end(payload);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as { port: number }).port;
    const session = http2.connect(
      (secure ? "https" : "http") + "://127.0.0.1:" + port,
      secure ? { ca: CA, servername: "localhost" } : {},
    );
    await once(session, "connect");
    const stream = session.request({ ":path": "/large" });
    await once(stream, "response");
    const parts: Buffer[] = [];
    for await (const c of stream) parts.push(c);
    const got = Buffer.concat(parts);
    if (!got.equals(payload)) return secure ? 41 : 40;
    const sc = once(session, "close");
    session.close();
    await sc;
    const srvClosed = once(server, "close");
    server.close();
    await srvClosed;
  }
  return 0;
}

async function testTlsContextCacheAndWritev(): Promise<number> {
  // 1. Default trust store reused across repeated createSecureContext() calls
  for (let i = 0; i < 20; i++) {
    const ctx = tls.createSecureContext();
    if (!ctx) return 50;
  }

  // 2. https.Agent.getName() policy digest consistency & isolation
  const agent = new https.Agent({ ca: CA });
  const n1 = agent.getName({ host: "127.0.0.1", port: 443 });
  const n2 = agent.getName({ host: "127.0.0.1", port: 443 });
  const n3 = agent.getName({ host: "127.0.0.1", port: 443, rejectUnauthorized: false });
  const n4 = agent.getName({ host: "127.0.0.1", port: 443, servername: "other.example" });
  if (n1 !== n2 || n1 === n3 || n1 === n4 || n1.includes("BEGIN CERTIFICATE"))
    return 51;

  // 3. TLSSocket corked _writev (both small and > 64 KiB)
  const big = Buffer.alloc(98304, 0x5a);
  const tlsChunks: Buffer[] = [];
  const tlsSrv = tls.createServer({ key: KEY, cert: CERT }, (socket) => {
    socket.on("data", (d) => tlsChunks.push(d));
    socket.on("end", () => socket.end("OK"));
  });
  tlsSrv.listen(0, "127.0.0.1");
  await once(tlsSrv, "listening");
  const tlsPort = (tlsSrv.address() as { port: number }).port;
  const tlsClient = tls.connect({
    host: "127.0.0.1",
    port: tlsPort,
    servername: "localhost",
    ca: CA,
  });
  await once(tlsClient, "secureConnect");
  tlsClient.cork();
  tlsClient.write(Buffer.from("TLS-PRE:"));
  tlsClient.write(big);
  tlsClient.write(Buffer.from(":TLS-POST"));
  tlsClient.uncork();
  tlsClient.end();
  let tlsReply = "";
  tlsClient.setEncoding("utf8");
  for await (const c of tlsClient) tlsReply += c;
  if (tlsReply !== "OK") return 52;
  const tlsGot = Buffer.concat(tlsChunks);
  const tlsExpected = Buffer.concat([
    Buffer.from("TLS-PRE:"),
    big,
    Buffer.from(":TLS-POST"),
  ]);
  if (!tlsGot.equals(tlsExpected)) return 53;
  const tlsClosed = once(tlsSrv, "close");
  tlsSrv.close();
  await tlsClosed;

  // 4. HTTPS agent: false with string CA and Buffer CA + pooled Agent with Buffer CA
  const httpsSrv = https.createServer({ key: KEY, cert: CERT }, (_req, res) => {
    res.end("secure-ok");
  });
  httpsSrv.listen(0, "127.0.0.1");
  await once(httpsSrv, "listening");
  const httpsPort = (httpsSrv.address() as { port: number }).port;
  const caBuf = Buffer.from(CA);
  for (const caOpt of [CA, CA, caBuf]) {
    const req = https.get({
      host: "127.0.0.1",
      port: httpsPort,
      servername: "localhost",
      ca: caOpt,
      agent: false,
    });
    const [res] = await once(req, "response");
    let text = "";
    res.setEncoding("utf8");
    for await (const c of res) text += c;
    if (text !== "secure-ok") return 54;
  }
  const bufAgent = new https.Agent({ keepAlive: true, ca: caBuf, servername: "localhost" });
  for (let i = 0; i < 3; i++) {
    const req = https.get({ host: "127.0.0.1", port: httpsPort, agent: bufAgent });
    const [res] = await once(req, "response");
    let text = "";
    res.setEncoding("utf8");
    for await (const c of res) text += c;
    if (text !== "secure-ok") return 55;
  }
  bufAgent.destroy();
  const httpsClosed = once(httpsSrv, "close");
  httpsSrv.close();
  await httpsClosed;
  return 0;
}

export async function run(): Promise<number> {
  const r1 = await testFragmentedHttp1();
  if (r1 !== 0) return r1;
  const r2 = await testServerTimeoutSweep();
  if (r2 !== 0) return r2;
  const r3 = await testNetWritevAndTimeoutShorten();
  if (r3 !== 0) return r3;
  const r4 = await testHttp2LargeWindowAndTls();
  if (r4 !== 0) return r4;
  const r5 = await testTlsContextCacheAndWritev();
  if (r5 !== 0) return r5;
  return 42;
}
`;

test("HTTP/1, HTTP/2, net, and TLS hot-path regressions match Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(regressionSource) +
        '\nconsole.log("fixture=" + await run());',
    ],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /^fixture=42$/m);
});

test("HTTP/1, HTTP/2, net, and TLS hot-path regressions run natively", () => {
  const entry = `import process from "node:process";\nimport { run } from "./regression.ts";\nprocess.exitCode = await run();\n`;
  const binary = prepareHostedFixture(
    entry,
    "node-http-tls-perf",
    [
      ["node:process", nodeModules + "process.ts"],
      ["./regression.ts", "fixture:http-tls-perf"],
    ],
    [
      parseFixtureModule(
        "fixture:http-tls-perf",
        regressionSource,
        nodeBuiltinDeps([
          "http",
          "https",
          "http2",
          "net",
          "tls",
          "events",
          "buffer",
        ]),
      ),
    ],
    [],
    [],
    {
      nodeEventLoop: true,
      managedBytes: 134217728,
      allocationCapacity: 1048576,
    },
  );
  runNativeSuiteCase(binary, [], {
    runs: 1,
    expectedStatus: 42,
    cleanup: true,
  });
});
