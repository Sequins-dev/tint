// Shared `argv`-dispatched `node-net-suite` binary for the M4 Node networking
// and Web networking suites (`m4p1-*`, `m4p2-*`, `m4p3-*`, `m4p4-*`).
//
// Each case module stays a plain standard ESM module loaded lazily via
// `await import(...)` based on `argv[1]`, and runs in its own isolated native
// process under LLDB. Across test files sharing `TINT_FIXTURE_CACHE_DIRECTORY`
// (and co-located on the same CI shard), the networking image compiles once
// and is reused from the cache.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { gzipSync } from "node:zlib";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import {
  generalRunDispatcher,
  nodeProcessModule,
  parseFixtureModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";

const nodeModules = "packages/native-runtime/src/node/";

function nodeBuiltinDeps(
  builtins: readonly string[],
): readonly [string, string][] {
  return builtins.map((builtin): [string, string] => [
    "node:" + builtin,
    nodeModules +
      (builtin === "crypto"
        ? "crypto-streams"
        : builtin === "dns/promises"
          ? "dns-promises"
          : builtin) +
      ".ts",
  ]);
}

const pem = (name: string): string =>
  JSON.stringify(
    readFileSync(
      new URL("./fixtures/node-tls/" + name + ".pem", import.meta.url),
      "utf8",
    ),
  );

export const m4p1DnsSource = `
import dns, { lookup, setDefaultResultOrder, getDefaultResultOrder } from "node:dns";
import promises, { lookup as lookupAsync, lookupService } from "node:dns/promises";
export async function run(): Promise<number> {
  if (dns.promises !== promises || (await import("node:dns")).lookup !== lookup) return 1;
  const resolver = new promises.Resolver();
  resolver.setServers(["127.0.0.1:5533", "[::1]:5533"]);
  if (resolver.getServers().join(",") !== "127.0.0.1:5533,[::1]:5533") return 6;
  setDefaultResultOrder("ipv4first");
  if (getDefaultResultOrder() !== "ipv4first") return 2;
  const hosts = await lookupAsync("localhost", { all: true, family: 4 });
  if (!hosts.some(host => host.address === "127.0.0.1" && host.family === 4)) return 3;
  const family: number = await new Promise((resolve, reject) => lookup("::1", (error, _address, version) => {
    if (error) reject(error);
    else resolve(version);
  }));
  if (family !== 6) return 4;
  const service = await lookupService("127.0.0.1", 80);
  if (!service.hostname || !service.service) return 5;
  return 42;
}
`;

export const m4p1NetSource = `
import net, { createServer, connect, isIP } from "node:net";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { argv, pid } from "node:process";
async function testAddress(options): Promise<boolean> {
  const server = createServer({allowHalfOpen: true}, socket => {
    let received = 0;
    socket.on("data", chunk => { received += chunk.length; });
    socket.on("end", () => socket.end(String(received)));
  });
  server.listen(options);
  await once(server, "listening");
  const addr = server.address();
  const part = Buffer.alloc(16384, 1);
  const highWaterMark = part.length;
  const client = typeof addr === "string"
    ? connect({ path: addr, highWaterMark })
    : connect({ port: addr.port, host: addr.address, highWaterMark });
  const done = once(client, "close");
  client.setEncoding("utf8");
  let response = "";
  client.on("data", chunk => { response += chunk; });
  const connected = once(client, "connect");
  // A write at the high water mark while connecting must stay queued.
  // After connect, writes may complete synchronously within the OS send buffer.
  const pressured = !client.write(part);
  if (pressured) await Promise.all([connected, once(client, "drain")]);
  else await connected;
  for (let n = 1; n < 96; n++) {
    if (!client.write(part)) await once(client, "drain");
  }
  client.end();
  await done;
  const closed = once(server, "close");
  server.close();
  await closed;
  return pressured && response === String(part.length * 96);
}
export async function run(): Promise<number> {
  if (net.connect !== connect) throw new Error("connect export identity");
  if (isIP("::1") !== 6 || isIP("127.0.0.1") !== 4 || isIP("01.2.3.4") !== 0) throw new Error("IP classification");
  if (!await testAddress({ port: 0, host: "127.0.0.1" })) return 2;
  if (!await testAddress({ port: 0, host: "::1" })) return 3;
  const path = argv[2] ?? ("/tmp/tint-net-" + pid + "-" + Math.random().toString(16).slice(2));
  if (!await testAddress({path})) return 4;
  const owner = createServer();
  owner.listen(0, "127.0.0.1");
  await once(owner, "listening");
  const endpoint = owner.address();
  const duplicate = createServer();
  const occupied = new Promise(resolve => duplicate.once("error", resolve));
  duplicate.listen(endpoint.port, endpoint.address);
  if ((await occupied).code !== "EADDRINUSE") return 5;
  const closed = once(owner, "close");
  owner.close();
  await closed;
  const refused = new Promise(resolve => connect(endpoint.port, endpoint.address).once("error", resolve));
  if ((await refused).code !== "ECONNREFUSED") return 6;
  // Right-sized TCP read chunks (no 64 KiB backing pinning) + scratch isolation + timeout refresh.
  let smallPeer;
  const acceptedSmall = new Promise(resolve => { smallPeer = resolve; });
  const smallServer = createServer(socket => smallPeer(socket));
  smallServer.listen(0, "127.0.0.1");
  await once(smallServer, "listening");
  const smallEndpoint = smallServer.address();
  const smallClient = connect(smallEndpoint.port, smallEndpoint.address);
  const smallClientClosed = once(smallClient, "close");
  await once(smallClient, "connect");
  const peer = await acceptedSmall;
  let timeouts = 0;
  smallClient.setTimeout(80, () => { timeouts++; });
  const chunk1Promise = once(smallClient, "data");
  peer.write("hi!");
  const [chunk1] = await chunk1Promise;
  if (!Buffer.isBuffer(chunk1) || chunk1.length !== 3 || chunk1.buffer.byteLength !== 3 || chunk1.toString() !== "hi!") return 7;
  chunk1[0] = 0x58;
  await new Promise(resolve => setTimeout(resolve, 35));
  const chunk2Promise = once(smallClient, "data");
  peer.write("ok");
  const [chunk2] = await chunk2Promise;
  if (!Buffer.isBuffer(chunk2) || chunk2.length !== 2 || chunk2.buffer.byteLength !== 2 || chunk2.toString() !== "ok") return 8;
  if (timeouts !== 0) return 9;
  await new Promise(resolve => setTimeout(resolve, 130));
  if (timeouts !== 1) return 10;
  let disabledFires = 0;
  smallClient.setTimeout(35, () => { disabledFires++; });
  smallClient.setTimeout(0);
  await new Promise(resolve => setTimeout(resolve, 75));
  if (disabledFires !== 0) return 11;
  smallClient.destroy();
  peer.destroy();
  await smallClientClosed;
  const smallServerClosed = once(smallServer, "close");
  smallServer.close();
  await smallServerClosed;
  const unreferenced = createServer().unref().listen(0, "127.0.0.1");
  await once(unreferenced, "listening");
  return 42;
}
`;

export const m4p1TypedSource = `
import { lookup } from "node:dns/promises";
export async function run(): Promise<number> {
  const host: string = "::1";
  const answer: { address: string; family: number } = await lookup(host, 6);
  return answer.family === 6 && answer.address === host ? 42 : 2;
}
`;

export const m4p2HttpMixedSource = `
import http, { Agent, createServer, get, request, validateHeaderName, validateHeaderValue } from "node:http";
import { connect } from "node:net";
import { once } from "node:events";
import { Buffer } from "node:buffer";

async function wire(port: number, request: string): Promise<string> {
  const socket = connect({ host: "127.0.0.1", port });
  socket.setEncoding("utf8");
  let output = "";
  socket.on("data", chunk => { output += chunk; });
  const ended = once(socket, "end");
  socket.write(request);
  await ended;
  return output;
}

export async function run(): Promise<number> {
  if (http.request !== request || (await import("node:http")).Agent !== Agent) return 1;
  let code = "";
  try { validateHeaderName("bad name"); } catch (error) { code = error.code; }
  if (code !== "ERR_INVALID_HTTP_TOKEN") return 2;
  try { validateHeaderValue("x", "line\\r\\n"); } catch (error) { code = error.code; }
  if (code !== "ERR_INVALID_CHAR") return 3;
  const server = createServer((req, res) => {
    if (req.url === "/headers") res.end(req.headers["x-value"] + "|" + req.headers.cookie);
    else if (req.url === "/head") { res.setHeader("Content-Length", "99"); res.end("ignored"); }
    else if (req.url === "/empty") { res.statusCode = 204; res.end("ignored"); }
    else {
      let size = 0;
      req.on("data", chunk => { size += chunk.length; });
      req.on("end", () => {
        res.setHeader("Set-Cookie", ["a=1", "b=2"]);
        res.setHeader("Trailer", "X-Size");
        res.writeEarlyHints({ link: "</style.css>; rel=preload; as=style" });
        res.write("hello");
        res.addTrailers({ "X-Size": String(size) });
        res.end(" world");
      });
    }
  });
  server.on("checkContinue", (req, res) => {
    res.writeContinue();
    server.emit("request", req, res);
  });
  server.on("upgrade", (req, socket, head) => {
    socket.end("HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: tint\\r\\n\\r\\n" + head.toString());
  });
  server.on("connect", (req, socket, head) => {
    socket.end("HTTP/1.1 200 Connection Established\\r\\n\\r\\n" + req.url + head.toString());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port: number = server.address().port;
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const options = { host: "127.0.0.1", port, agent };
  const aborter = new AbortController();
  const aborted = request({ ...options, signal: aborter.signal });
  const abortion = once(aborted, "error");
  aborter.abort("test");
  if ((await abortion)[0].code !== "ABORT_ERR") return 4;
  const req = request({ ...options, method: "POST", headers: { Expect: "100-continue" } });
  const response = once(req, "response");
  const continuing = once(req, "continue");
  const information: number[] = [];
  req.on("information", info => { information.push(info.statusCode); });
  req.flushHeaders();
  await continuing;
  const part = Buffer.alloc(32768, 65);
  for (let index = 0; index < 8; index++) {
    if (!req.write(part)) await once(req, "drain");
  }
  req.end();
  const [message] = await response;
  let data = "";
  message.setEncoding("utf8");
  for await (const chunk of message) data += chunk;
  if (data !== "hello world" || message.trailers["x-size"] !== String(part.length * 8)) return 5;
  if (message.headers["set-cookie"].join(";") !== "a=1;b=2" || information.join(",") !== "100,103") return 6;
  const first = req.socket;
  for (const [path, method, status] of [["/head", "HEAD", 200], ["/empty", "GET", 204]]) {
    const next = get({ ...options, path, method });
    const [value] = await once(next, "response");
    let bytes = 0;
    for await (const chunk of value) bytes += chunk.length;
    if (next.socket !== first || !next.reusedSocket || value.statusCode !== status || bytes !== 0) return 7;
  }
  const upgraded = request({ ...options, headers: { Connection: "Upgrade", Upgrade: "tint" } });
  const handoff = once(upgraded, "upgrade");
  upgraded.end();
  const [switching, socket] = await handoff;
  if (switching.statusCode !== 101) return 8;
  socket.destroy();
  const tunnel = request({ ...options, method: "CONNECT", path: "local:80" });
  const tunnelReady = once(tunnel, "connect");
  tunnel.end();
  const [established, tunneled] = await tunnelReady;
  if (established.statusCode !== 200) return 9;
  tunneled.destroy();
  const bad = await wire(port, "GET / HTTP/1.1\\r\\nHost: localhost\\r\\nBad Header: x\\r\\n\\r\\n");
  if (!bad.startsWith("HTTP/1.1 400")) return 10;
  const ambiguous = await wire(port, "POST / HTTP/1.1\\r\\nHost: localhost\\r\\nTransfer-Encoding: chunked\\r\\nContent-Length: 0\\r\\n\\r\\n");
  if (!ambiguous.startsWith("HTTP/1.1 400")) return 11;
  const pipelined = await wire(port,
    "GET /headers HTTP/1.1\\r\\nHost: localhost\\r\\nX-Value: first\\r\\nx-value: second\\r\\nCookie: a=1\\r\\nCookie: b=2\\r\\n\\r\\n" +
    "GET /empty HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n");
  const valueAt = pipelined.indexOf("first, second|a=1; b=2");
  if (valueAt < 0 || pipelined.indexOf("HTTP/1.1 204") < valueAt) return 12;
  const oversized = await wire(port, "GET / HTTP/1.1\\r\\nHost: localhost\\r\\nX-Large: " + "a".repeat(20000) + "\\r\\n\\r\\n");
  if (!oversized.startsWith("HTTP/1.1 431")) return 13;
  agent.destroy();
  const closed = once(server, "close");
  server.close();
  await closed;
  return 42;
}
`;

export const m4p2HttpTypedSource = `
import { createServer, get, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";

export async function run(): Promise<number> {
  const server = createServer((req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(req.url === "/" ? 200 : 404, { "Content-Type": "text/plain" });
    res.end("hello");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (addr === null || typeof addr === "string") return 2;
  const result: number = await new Promise((resolve: (value: number) => void) => {
    get("http://127.0.0.1:" + addr.port, { agent: false }, (message: IncomingMessage): void => {
      message.resume();
      message.on("end", (): void => { resolve(message.statusCode ?? 0); });
    });
  });
  const closed = once(server, "close");
  server.close();
  await closed;
  return result === 200 ? 42 : 3;
}
`;

export const m4p2HttpUntypedSource = stripTypeScriptTypes(m4p2HttpTypedSource);

export const m4p3UdpSource = `
import dgram, { createSocket } from "node:dgram";
import { once } from "node:events";
export async function run(): Promise<number> {
  if (dgram.createSocket !== createSocket) return 1;
  const server = createSocket("udp4");
  const client = createSocket("udp4");
  const listening = once(server, "listening");
  server.bind(0, "127.0.0.1");
  await listening;
  const endpoint = server.address();
  const connected = once(client, "connect");
  client.connect(endpoint.port, endpoint.address);
  await connected;
  if (client.remoteAddress().port !== endpoint.port) return 2;
  const received = once(server, "message");
  client.send("hello");
  const [message, peer] = await received;
  if (message.toString() !== "hello" || message.buffer.byteLength !== 5 || peer.port !== client.address().port || peer.size !== 5) return 3;
  // Mutating a delivered datagram must not corrupt subsequent receives.
  message[0] = 0x58;
  const secondPromise = once(server, "message");
  client.send("world");
  const [second] = await secondPromise;
  if (second.toString() !== "world" || second.buffer.byteLength !== 5) return 7;
  const emptyPromise = once(server, "message");
  client.send("");
  const [empty] = await emptyPromise;
  if (empty.length !== 0 || empty.buffer.byteLength !== 0) return 8;
  if (client.getSendBufferSize() <= 0 || server.getRecvBufferSize() <= 0) return 4;
  client.disconnect();
  try { client.remoteAddress(); return 5; }
  catch (error) { if (error.code !== "ERR_SOCKET_DGRAM_NOT_CONNECTED") return 6; }
  const closed = Promise.all([once(server, "close"), once(client, "close")]);
  server.close();
  client.close();
  await closed;
  return 42;
}
`;

export const m4p3TlsSource = `
import tls, { createServer, connect, createSecureContext } from "node:tls";
import { connect as tcp } from "node:net";
import { once } from "node:events";
const ca: string = ${pem("ca")};
const cert: string = ${pem("server")};
const key: string = ${pem("server-key")};
const clientCert: string = ${pem("client")};
const clientKey: string = ${pem("client-key")};
export async function run(): Promise<number> {
  if (tls.createServer !== createServer || (await import("node:tls")).connect !== connect) return 1;
  const secureContext = createSecureContext({ key, cert, ca });
  let sni = "";
  let peer = "";
  const server = createServer({
    key, cert, ca, requestCert: true, rejectUnauthorized: true,
    ALPNProtocols: ["http/1.1", "tint"],
    SNICallback(name, callback) { sni = name; callback(null, secureContext); },
  }, socket => {
    peer = socket.getPeerCertificate().subject.CN;
    if (socket.authorized && socket.alpnProtocol === "http/1.1") socket.end("hello");
    else socket.end("invalid");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port: number = server.address().port;
  const transport = tcp(port, "127.0.0.1");
  await once(transport, "connect");
  const client = connect({ socket: transport, servername: "localhost", ca,
    cert: clientCert, key: clientKey, ALPNProtocols: ["tint", "http/1.1"] });
  const done = once(client, "close");
  let data = "";
  client.setEncoding("utf8");
  client.on("data", chunk => { data += chunk; });
  await once(client, "secureConnect");
  if (!client.authorized || client.alpnProtocol !== "http/1.1" ||
    client.getPeerCertificate().subject.CN !== "tint-server" || !client.getProtocol()) return 2;
  await done;
  if (data !== "hello" || sni !== "localhost" || peer !== "tint-client") return 3;
  const untrusted = connect({ host: "127.0.0.1", port, servername: "localhost", cert: clientCert, key: clientKey });
  const [problem] = await once(untrusted, "error");
  if (!["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"].includes(problem.code)) return 4;
  const closed = once(server, "close");
  server.close();
  await closed;
  return 42;
}
`;

export const m4p3HttpsSource = `
import https, { Agent, createServer, get, request } from "node:https";
import { once } from "node:events";
const ca: string = ${pem("ca")};
const cert: string = ${pem("server")};
const key: string = ${pem("server-key")};
export async function run(): Promise<number> {
  if (https.Agent !== Agent) return 1;
  const server = createServer({ key, cert }, (req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      res.setHeader("Trailer", "X-Method");
      res.write(req.method + ":");
      res.addTrailers({ "X-Method": req.method });
      res.end(body);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const agent = new Agent({ keepAlive: true, ca });
  const options = { host: "127.0.0.1", port: address.port, agent };
  const first = get(options);
  const [response] = await once(first, "response");
  let body = "";
  for await (const chunk of response) body += chunk.toString();
  if (body !== "GET:" || response.trailers["x-method"] !== "GET") return 2;
  const second = request({ ...options, method: "POST" });
  const incoming = once(second, "response");
  second.write("hel");
  second.end("lo");
  const [out] = await incoming;
  let text = "";
  for await (const chunk of out) text += chunk.toString();
  if (!second.reusedSocket || first.socket !== second.socket || text !== "POST:hello") return 3;
  const aborter = new AbortController();
  const canceled = request({ ...options, signal: aborter.signal });
  const error = once(canceled, "error");
  aborter.abort();
  if ((await error)[0].code !== "ABORT_ERR") return 4;
  agent.destroy();
  const closed = once(server, "close");
  server.close();
  await closed;
  return 42;
}
`;

export const m4p4Http2Source = `
import http2, { connect, createServer, createSecureServer } from "node:http2";
import { once } from "node:events";
export async function run(): Promise<number> {
  if (http2.connect !== connect) return 1;
  if (!(await roundtrip(false))) return 2;
  return (await roundtrip(true)) ? 42 : 3;
}
async function roundtrip(secure: boolean): Promise<boolean> {
  const key: string = ${pem("server-key")};
  const cert: string = ${pem("server")};
  const ca: string = ${pem("ca")};
  const server = secure ? createSecureServer({key,cert}) : createServer();
  server.on("stream", (stream, headers) => {
    stream.respond({ ":status": 201, "x-path": headers[":path"] });
    stream.end(headers[":path"] === "/first" ? "a".repeat(90000) : "result");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = (secure ? "https" : "http") + "://127.0.0.1:" + server.address().port;
  const session = connect(endpoint, secure ? {ca,servername:"localhost"} : {});
  const a = session.request({ ":path": "/first" });
  const b = session.request({ ":path": "/second" });
  async function check(stream, path: string): Promise<boolean> {
    const [headers] = await once(stream, "response");
    let body = "";
    for await (const chunk of stream) body += chunk.toString();
    return headers[":status"] === 201 && headers["x-path"] === path && body === (path === "/first" ? "a".repeat(90000) : "result");
  }
  const results = await Promise.all([check(a, "/first"), check(b, "/second")]);
  const closed = once(session, "close");
  session.close();
  await closed;
  const stopped = once(server, "close");
  server.close();
  await stopped;
  return results.every(Boolean);
}
`;

const auditGzip = Array.from(gzipSync("Tint audit"));
// Two RFC 1952 gzip members transmitted in separate HTTP chunks so chunk 1
// flushes decoded text immediately before chunk 2 is written.
const streamedGzip = {
  first: Array.from(gzipSync("first-gzip-chunk-")),
  second: Array.from(gzipSync("second-gzip-chunk")),
};
const badCrcGzip = auditGzip.slice();
badCrcGzip[badCrcGzip.length - 5] =
  (badCrcGzip[badCrcGzip.length - 5] ?? 0) ^ 0xff;

export const m4p4WebNetworkSource = `
import { createServer } from "node:http";
import { once } from "node:events";
import { Buffer } from "node:buffer";
export async function run() {
  const values = new Headers([["X-A", " first "], ["x-a", "second"]]);
  values.append("set-cookie", "a=1");
  values.append("Set-Cookie", "b=2");
  if (values.get("x-a") !== "first, second" || values.getSetCookie().length !== 2) return 1;
  const auditGzip = Buffer.from(${JSON.stringify(auditGzip)});
  const chunk1 = Buffer.from(${JSON.stringify(streamedGzip.first)});
  const chunk2 = Buffer.from(${JSON.stringify(streamedGzip.second)});
  const badCrcGzip = Buffer.from(${JSON.stringify(badCrcGzip)});
  let releaseStreamChunk2 = null;
  let cancelClosed = false;
  let cancelClosedResolve = null;
  const cancelClosedPromise = new Promise(resolve => { cancelClosedResolve = resolve; });
  const server = createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(303, { location: "/answer" });
      res.end();
    } else if (req.url === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end("id: 7\\r\\ndata: first\\r\\ndata: second\\r\\n\\r\\n");
    } else if (req.url === "/echo-big") {
      const parts = [];
      req.on("data", chunk => parts.push(chunk));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(Buffer.concat(parts));
      });
    } else if (req.url === "/gzip") {
      res.writeHead(200, { "content-encoding": "gzip", "content-length": String(auditGzip.length) });
      res.end(auditGzip);
    } else if (req.url === "/xgzip") {
      res.writeHead(200, { "content-encoding": "X-GZip", "content-length": String(auditGzip.length) });
      res.end(auditGzip);
    } else if (req.url === "/gzip-stream") {
      res.writeHead(200, { "content-encoding": "gzip" });
      res.write(chunk1);
      releaseStreamChunk2 = () => {
        res.end(chunk2);
      };
    } else if (req.url === "/gzip-clone") {
      res.writeHead(200, { "content-encoding": "gzip" });
      res.write(chunk1);
      setTimeout(() => res.end(chunk2), 15);
    } else if (req.url === "/gzip-204") {
      res.writeHead(204, { "content-encoding": "gzip" });
      res.end();
    } else if (req.url === "/gzip-empty") {
      res.writeHead(200, { "content-encoding": "gzip", "content-length": "0" });
      res.end();
    } else if (req.url === "/gzip-unknown") {
      res.writeHead(200, { "content-encoding": "custom-coding" });
      res.end("wire-body");
    } else if (req.url === "/gzip-truncated") {
      res.writeHead(200, { "content-encoding": "gzip", "content-length": String(auditGzip.length) });
      res.write(auditGzip.subarray(0, 12));
      setTimeout(() => res.socket.destroy(), 15);
    } else if (req.url === "/gzip-corrupt") {
      res.writeHead(200, { "content-encoding": "gzip" });
      res.end("not-actually-gzip");
    } else if (req.url === "/gzip-badcrc") {
      res.writeHead(200, { "content-encoding": "gzip", "content-length": String(badCrcGzip.length) });
      res.end(badCrcGzip);
    } else if (req.url === "/gzip-cancel") {
      res.writeHead(200, { "content-encoding": "gzip" });
      res.write(chunk1);
      const onDisconnect = () => {
        if (cancelClosed) return;
        cancelClosed = true;
        cancelClosedResolve?.();
        if (!res.destroyed) res.destroy();
      };
      res.once("close", onDisconnect);
      req.socket.once("end", onDisconnect);
    } else {
      res.end(req.method + " " + req.headers["x-a"]);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  let stage = "request";
  let events;
  try {
    const request = new Request(base + "/redirect", { method: "POST", headers: values, body: "payload" });
    stage = "fetch";
    const forwarded = new Request(request);
    if (!request.bodyUsed || forwarded.bodyUsed || forwarded.body === request.body) return 8;
    const reply = await fetch(forwarded);
    if (!reply.ok || !reply.redirected || !reply.url.endsWith("/answer")) return 2;
    stage = "clone";
    const clone = reply.clone();
    if (await clone.text() !== "GET first, second" || await reply.text() !== "GET first, second" || !reply.bodyUsed) return 3;
    stage = "response";
    const synthetic = Response.json({ answer: 42 });
    if ((await synthetic.json()).answer !== 42) return 4;
    stage = "large-body";
    async function checkEchoBig() {
      const bigPayload = new Uint8Array(4 * 1024 * 1024);
      bigPayload[0] = 17;
      bigPayload[2 * 1024 * 1024] = 99;
      bigPayload[bigPayload.length - 1] = 203;
      const echoed = await fetch(base + "/echo-big", { method: "POST", body: bigPayload });
      const echoedBytes = new Uint8Array(await echoed.arrayBuffer());
      return echoedBytes.length === bigPayload.length && echoedBytes[0] === 17 && echoedBytes[2 * 1024 * 1024] === 99 && echoedBytes[echoedBytes.length - 1] === 203;
    }
    if (!(await checkEchoBig())) return 9;
    async function checkResponse16() {
      const response16 = new Response(new Uint8Array(16 * 1024 * 1024).fill(97));
      const response16Buf = new Uint8Array(await response16.arrayBuffer());
      return response16Buf.length === 16 * 1024 * 1024 && response16Buf[0] === 97 && response16Buf[response16Buf.length - 1] === 97;
    }
    if (!(await checkResponse16())) return 10;
    async function checkBigJson() {
      const bigText = JSON.stringify({ pad: "x".repeat(512 * 1024), ok: 42 });
      const parsedBig = await new Response(bigText).json();
      return parsedBig.ok === 42 && parsedBig.pad.length === 512 * 1024;
    }
    if (!(await checkBigJson())) return 11;
    stage = "blob-and-clone";
    async function checkBlobAndClone() {
      const src = new Uint8Array([1, 2, 3, 4, 5, 6]);
      const blob = new Blob([src], { type: "application/octet-stream" });
      src[0] = 99;
      const b1 = await blob.bytes();
      if (b1.length !== 6 || b1[0] !== 1) return false;
      b1[1] = 88;
      const b2 = new Uint8Array(await blob.arrayBuffer());
      if (b2.byteLength !== 6 || b2[1] !== 2) return false;
      const slice1 = blob.slice(1, 4, "TEXT/Plain");
      if (slice1.type !== "text/plain" || slice1.size !== 3) return false;
      if ((await slice1.bytes()).join(",") !== "2,3,4") return false;
      if ((await blob.slice(-2).bytes()).join(",") !== "5,6") return false;
      if ((await blob.slice(4, 2).bytes()).length !== 0) return false;
      if ((await slice1.slice(1, 3).bytes()).join(",") !== "3,4") return false;
      const composite = new Blob([blob.slice(0, 2), "AB", blob.slice(4, 6)]);
      if ((await composite.slice(1, 5).bytes()).join(",") !== "2,65,66,5") return false;
      if (await new Blob(["hello ", "world"]).slice(3, 8).text() !== "lo wo") return false;
      const reader = blob.stream().getReader();
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        part.value[0] = 77;
      }
      if ((await blob.bytes())[0] !== 1) return false;
      const subSrc = new Uint8Array([10, 20, 30, 40]);
      const subResp = new Response(subSrc.subarray(1, 3));
      subSrc[1] = 0;
      const subAb = await subResp.arrayBuffer();
      if (subAb.byteLength !== 2 || new Uint8Array(subAb).join(",") !== "20,30") return false;
      const big = new Uint8Array(150000);
      for (let i = 0; i < big.length; i++) big[i] = i & 255;
      const orig = new Response(new Blob([big]));
      const cloned = orig.clone();
      const [c1, c2] = await Promise.all([orig.bytes(), cloned.bytes()]);
      if (c1.length !== big.length || c2.length !== big.length) return false;
      c1[0] = 123;
      if (c2[0] !== 0) return false;
      const orig2 = new Response(new Blob([big]));
      const cloned2 = orig2.clone();
      const cancelPromise = orig2.body.cancel();
      const kept = await cloned2.bytes();
      await cancelPromise;
      return kept.length === big.length && kept[1234] === (1234 & 255);
    }
    if (!(await checkBlobAndClone())) return 12;
    const reason = new Error("cancel");
    try { await fetch(base, { signal: AbortSignal.abort(reason) }); return 5; }
    catch (error) { if (error !== reason) return 6; }
    stage = "eventsource";
    events = new EventSource(base + "/events");
    const message = await new Promise(resolve => { events.onmessage = resolve; });
    events.close();
    if (message.data !== "first\\nsecond" || message.lastEventId !== "7" || events.readyState !== EventSource.CLOSED) return 7;

    stage = "gzip-basic";
    const gz = await fetch(base + "/gzip");
    if (gz.headers.get("content-encoding") !== "gzip" || gz.bodyUsed) return 12;
    if (await gz.text() !== "Tint audit" || !gz.bodyUsed) return 13;

    stage = "gzip-xgzip";
    const xgz = await fetch(base + "/xgzip");
    if (xgz.headers.get("content-encoding") !== "X-GZip") return 14;
    if (await xgz.text() !== "Tint audit") return 15;

    stage = "gzip-stream-two-chunks";
    const streamed = await fetch(base + "/gzip-stream");
    if (streamed.headers.get("content-encoding") !== "gzip") return 16;
    const reader = streamed.body.getReader();
    const decoder = new TextDecoder();
    const firstRead = await reader.read();
    if (firstRead.done || decoder.decode(firstRead.value, { stream: true }) !== "first-gzip-chunk-") return 17;
    if (typeof releaseStreamChunk2 !== "function") return 18;
    releaseStreamChunk2();
    let rest = "";
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      rest += decoder.decode(next.value, { stream: true });
    }
    rest += decoder.decode();
    reader.releaseLock();
    if (rest !== "second-gzip-chunk") return 19;

    stage = "gzip-clone-after-headers";
    const clonable = await fetch(base + "/gzip-clone");
    const cloned = clonable.clone();
    if (clonable.bodyUsed || cloned.bodyUsed) return 20;
    const [aText, bText] = await Promise.all([clonable.text(), cloned.text()]);
    if (aText !== "first-gzip-chunk-second-gzip-chunk" || bText !== aText || !clonable.bodyUsed || !cloned.bodyUsed) return 21;

    stage = "gzip-bodiless-and-unknown";
    const noContent = await fetch(base + "/gzip-204");
    if (noContent.status !== 204 || noContent.body !== null || (await noContent.bytes()).length !== 0) return 22;
    const headResp = await fetch(base + "/gzip", { method: "HEAD" });
    if (headResp.headers.get("content-encoding") !== "gzip" || headResp.body !== null) return 23;
    const empty200 = await fetch(base + "/gzip-empty");
    if ((await empty200.bytes()).length !== 0) return 24;
    const unknown = await fetch(base + "/gzip-unknown");
    if (unknown.headers.get("content-encoding") !== "custom-coding" || await unknown.text() !== "wire-body") return 25;

    stage = "gzip-errors";
    for (const badPath of ["/gzip-truncated", "/gzip-corrupt", "/gzip-badcrc"]) {
      const badResp = await fetch(base + badPath);
      let failed = false;
      try { await badResp.text(); } catch (error) { failed = error instanceof TypeError; }
      if (!failed) return 26;
    }

    stage = "gzip-cancel";
    const cancelResp = await fetch(base + "/gzip-cancel");
    const cancelReader = cancelResp.body.getReader();
    const cancelFirst = await cancelReader.read();
    if (cancelFirst.done || new TextDecoder().decode(cancelFirst.value) !== "first-gzip-chunk-") return 27;
    await cancelReader.cancel("stop");
    cancelReader.releaseLock();
    await cancelClosedPromise;
    if (!cancelClosed) return 28;

    return 42;
  } catch (error) {
    console.error(stage, error instanceof Error ? error.message : String(error));
    return 90;
  } finally {
    events?.close();
    const stopped = once(server, "close");
    server.close();
    server.closeAllConnections();
    await stopped;
  }
}
`;

export const m4p4WebsocketSource = `
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { Buffer } from "node:buffer";
export async function run(): Promise<number> {
  const server = createServer();
  server.on("upgrade", (req, socket) => {
    const key = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + key + "\\r\\n\\r\\n");
    socket.write(Buffer.from([0x81, 2, 104, 105]));
    socket.on("data", bytes => {
      if ((bytes[0] & 15) === 8) socket.end(Buffer.from([0x88, 2, 3, 232]));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = "ws://127.0.0.1:" + server.address().port;
  const socket = new globalThis.WebSocket(endpoint);
  let greeting: string = "";
  socket.onmessage = event => {
    greeting = String(event.data);
    socket.close(1000);
  };
  const closed: CloseEvent = await new Promise(resolve => { socket.onclose = resolve; });
  const stopped = once(server, "close");
  server.close();
  await stopped;
  return greeting === "hi" && closed.code === 1000 && closed.wasClean ? 42 : 1;
}
`;

export type NodeNetSuiteCaseName =
  | "m4p1-typed"
  | "m4p1-dns"
  | "m4p1-net"
  | "m4p2-http-mixed"
  | "m4p2-http-typed"
  | "m4p2-http-untyped"
  | "m4p3-udp"
  | "m4p3-tls"
  | "m4p3-https"
  | "m4p4-http2"
  | "m4p4-http"
  | "m4p4-http-ws";

const netCases: readonly {
  readonly name: NodeNetSuiteCaseName;
  readonly specifier: string;
  readonly id: string;
  readonly text: string;
  readonly deps: readonly [string, string][];
}[] = [
  {
    name: "m4p1-typed",
    specifier: "./m4p1-typed.ts",
    id: "fixture:m4p1-typed",
    text: m4p1TypedSource,
    deps: nodeBuiltinDeps(["dns/promises"]),
  },
  {
    name: "m4p1-dns",
    specifier: "./m4p1-dns.ts",
    id: "fixture:m4p1-dns",
    text: stripTypeScriptTypes(m4p1DnsSource),
    deps: nodeBuiltinDeps(["dns", "dns/promises"]),
  },
  {
    name: "m4p1-net",
    specifier: "./m4p1-net.ts",
    id: "fixture:m4p1-net",
    text: m4p1NetSource,
    deps: [
      ...nodeBuiltinDeps(["net", "buffer", "events"]),
      ["node:process", nodeProcessModule],
    ],
  },
  {
    name: "m4p2-http-mixed",
    specifier: "./m4p2-http-mixed.ts",
    id: "fixture:m4p2-http-mixed",
    text: m4p2HttpMixedSource,
    deps: nodeBuiltinDeps(["http", "net", "events", "buffer"]),
  },
  {
    name: "m4p2-http-typed",
    specifier: "./m4p2-http-typed.ts",
    id: "fixture:m4p2-http-typed",
    text: m4p2HttpTypedSource,
    deps: nodeBuiltinDeps(["http", "net", "events", "buffer"]),
  },
  {
    name: "m4p2-http-untyped",
    specifier: "./m4p2-http-untyped.ts",
    id: "fixture:m4p2-http-untyped",
    text: m4p2HttpUntypedSource,
    deps: nodeBuiltinDeps(["http", "net", "events", "buffer"]),
  },
  {
    name: "m4p3-udp",
    specifier: "./m4p3-udp.ts",
    id: "fixture:m4p3-udp",
    text: stripTypeScriptTypes(m4p3UdpSource),
    deps: nodeBuiltinDeps(["dgram", "events"]),
  },
  {
    name: "m4p3-tls",
    specifier: "./m4p3-tls.ts",
    id: "fixture:m4p3-tls",
    text: m4p3TlsSource,
    deps: nodeBuiltinDeps(["tls", "events", "net"]),
  },
  {
    name: "m4p3-https",
    specifier: "./m4p3-https.ts",
    id: "fixture:m4p3-https",
    text: m4p3HttpsSource,
    deps: nodeBuiltinDeps(["https", "events"]),
  },
  {
    name: "m4p4-http2",
    specifier: "./m4p4-http2.ts",
    id: "fixture:m4p4-http2",
    text: m4p4Http2Source,
    deps: nodeBuiltinDeps(["http2", "events"]),
  },
  {
    name: "m4p4-http",
    specifier: "./m4p4-http.ts",
    id: "fixture:m4p4-http",
    text: m4p4WebNetworkSource,
    deps: nodeBuiltinDeps(["http", "events", "buffer"]),
  },
  {
    name: "m4p4-http-ws",
    specifier: "./m4p4-http-ws.ts",
    id: "fixture:m4p4-http-ws",
    text: m4p4WebsocketSource,
    deps: nodeBuiltinDeps(["http", "events", "crypto", "buffer"]),
  },
];

const netCoreCases = netCases.filter(
  (entry) =>
    entry.name !== "m4p4-http2" &&
    entry.name !== "m4p4-http" &&
    entry.name !== "m4p4-http-ws",
);
const netWebCases = netCases.filter(
  (entry) =>
    entry.name === "m4p4-http2" ||
    entry.name === "m4p4-http" ||
    entry.name === "m4p4-http-ws",
);

function buildNetSuiteImage(
  suiteName: "node-net-core-suite" | "node-net-web-suite",
  cases: typeof netCases,
): string {
  const dispatcher = generalRunDispatcher(cases);
  return sharedFixtureImage(
    suiteName,
    [dispatcher, ...cases.map((entry) => entry.text)],
    () =>
      prepareHostedFixture(
        dispatcher,
        suiteName,
        [
          ["node:process", nodeProcessModule],
          ...cases.map(({ specifier, id }): [string, string] => [
            specifier,
            id,
          ]),
        ],
        cases.map(({ id, text, deps }) => parseFixtureModule(id, text, deps)),
        [],
        [],
        {
          nodeEventLoop: true,
          managedBytes: 134217728,
          allocationCapacity: 1048576,
        },
      ),
  );
}

/** Run one M4 networking case natively in its own isolated LLDB process using
 * its shared cached suite binary (`node-net-core-suite` for M4.P1–P3 or
 * `node-net-web-suite` for M4.P4). */
export function runNodeNetSuiteCase(caseName: NodeNetSuiteCaseName): void {
  const isWeb =
    caseName === "m4p4-http2" ||
    caseName === "m4p4-http" ||
    caseName === "m4p4-http-ws";
  const binary = isWeb
    ? buildNetSuiteImage("node-net-web-suite", netWebCases)
    : buildNetSuiteImage("node-net-core-suite", netCoreCases);
  const extraArgs =
    caseName === "m4p1-net" ? ["/tmp/tint-net-" + randomUUID()] : [];
  runNativeSuiteCase(binary, [caseName, ...extraArgs], { cleanup: true });
}
