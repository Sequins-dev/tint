import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  HpackDecoder,
  encodeHpack,
} from "../packages/native-runtime/src/node/http2-hpack.ts";
import { verifyHostedFixture } from "./hosted-fixture.ts";
import { Buffer } from "node:buffer";

test("HPACK decodes RFC 7541 Huffman and dynamic table vectors", () => {
  const decoder = new HpackDecoder();
  const first = Buffer.from("828684418cf1e3c2e5f23a6ba0ab90f4ff", "hex");
  const second = Buffer.from("828684be5886a8eb10649cbf", "hex");
  const fields = [
    [":method", "GET"],
    [":scheme", "http"],
    [":path", "/"],
    [":authority", "www.example.com"],
  ];
  assert.deepEqual(decoder.decode(first), fields);
  assert.deepEqual(decoder.decode(second), [
    ...fields,
    ["cache-control", "no-cache"],
  ]);
  assert.deepEqual(
    decoder.decode(encodeHpack([["authorization", "example"]])),
    [["authorization", "example"]],
  );
});
const credential = (name: string): string =>
  JSON.stringify(
    readFileSync(
      new URL("./fixtures/node-tls/" + name + ".pem", import.meta.url),
      "utf8",
    ),
  );

const http2 = `
import http2, { connect, createServer, createSecureServer } from "node:http2";
import { once } from "node:events";
export async function run(): Promise<number> {
  if (http2.connect !== connect) return 1;
  if (!(await roundtrip(false))) return 2;
  return (await roundtrip(true)) ? 42 : 3;
}
async function roundtrip(secure: boolean): Promise<boolean> {
  const key: string = ${credential("server-key")};
  const cert: string = ${credential("server")};
  const ca: string = ${credential("ca")};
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

const web = `
import { createServer } from "node:http";
import { once } from "node:events";
export async function run() {
  const values = new Headers([["X-A", " first "], ["x-a", "second"]]);
  values.append("set-cookie", "a=1");
  values.append("Set-Cookie", "b=2");
  if (values.get("x-a") !== "first, second" || values.getSetCookie().length !== 2) return 1;
  const server = createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(303, { location: "/answer" });
      res.end();
    } else if (req.url === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end("id: 7\\r\\ndata: first\\r\\ndata: second\\r\\n\\r\\n");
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
    const reason = new Error("cancel");
    try { await fetch(base, { signal: AbortSignal.abort(reason) }); return 5; }
    catch (error) { if (error !== reason) return 6; }
    stage = "eventsource";
    events = new EventSource(base + "/events");
    const message = await new Promise(resolve => { events.onmessage = resolve; });
    events.close();
    if (message.data !== "first\\nsecond" || message.lastEventId !== "7" || events.readyState !== EventSource.CLOSED) return 7;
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

const websocket = `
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
  const socket = new WebSocket(endpoint);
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

const cases = [
  ["http2", http2, ["http2", "events"]],
  ["fetch and EventSource", web, ["http", "events"]],
  ["WebSocket", websocket, ["http", "events", "crypto", "buffer"]],
] as const;
for (const [name, source, imports] of cases) {
  test(name + " matches Node on loopback", () => {
    const out = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--experimental-eventsource",
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(source) +
          '\nconsole.log("fixture=" + await run());',
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(out.status, 0, out.stderr + out.stdout);
    assert.match(out.stdout, /^fixture=42$/m);
  });
  test(name + " runs natively on loopback", () => {
    verifyHostedFixture(
      source,
      "m4p4-" + imports[0] + (name === "WebSocket" ? "-ws" : ""),
      imports.map((entry) => [
        "node:" + entry,
        "packages/native-runtime/src/node/" +
          (entry === "crypto" ? "crypto-streams" : entry) +
          ".ts",
      ]),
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
