import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HpackDecoder,
  encodeHpack,
} from "../packages/native-runtime/src/node/http2-hpack.ts";
import { registerNodeLoopbackFixture } from "./node-loopback-fixture.ts";
import { m4p4Http2Source } from "./node-net-suite.ts";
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

registerNodeLoopbackFixture("http2", "m4p4-http2", m4p4Http2Source);
