import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";

const mixed = `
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

const typed = `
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

const untyped = stripTypeScriptTypes(typed);
const fixtures: readonly [string, string][] = [
  ["mixed", mixed],
  ["typed", typed],
  ["untyped", untyped],
];
for (const [name, source] of fixtures) {
  test("HTTP " + name + " loopback matches Node", () => {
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
    assert.match(result.stdout, /^fixture=42$/m);
  });

  test("HTTP " + name + " loopback runs natively", () => {
    const modules = "packages/native-runtime/src/node/";
    verifyHostedFixture(
      source,
      "m4p2-http-" + name,
      [
        ["node:http", modules + "http.ts"],
        ["node:net", modules + "net.ts"],
        ["node:events", modules + "events.ts"],
        ["node:buffer", modules + "buffer.ts"],
      ],
      [],
      [],
      [],
      {
        nodeEventLoop: true,
        managedBytes: 134217728,
        allocationCapacity: 1048576,
      },
    );
  });
}
