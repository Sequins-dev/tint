import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  HpackDecoder,
  encodeHpack,
} from "../packages/native-runtime/src/node/http2-hpack.ts";
import { registerNodeLoopbackFixture } from "./node-loopback-fixture.ts";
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

registerNodeLoopbackFixture("http2", "m4p4-http2", http2, ["http2", "events"]);
