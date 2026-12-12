import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m1p8StreamCoverageParitySource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

test("stream coverage & sync pump parity fixture matches Node", async () => {
  const js = stripTypeScriptTypes(m1p8StreamCoverageParitySource);
  const fixture = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): Promise<number> };
  assert.equal(await fixture.run(), 42);
});

// Node 24 diverges from current WHATWG Streams + WebIDL async_sequence and
// ECMAScript AsyncFromSyncIteratorPrototype.return on two ReadableStream.from()
// edge cases: it does not adopt promise-valued chunks from custom async
// iterators, and its sync-iterator return() wrapper does not reject non-object
// results. Node 26+ and Tint both enforce the spec behavior.
const nodeMajor = Number(process.versions.node.split(".")[0]);
const fromModes =
  nodeMajor >= 26
    ? [
        "from",
        "from-spec",
        "tee",
        "bytes",
        "bytes-tee",
        "codec",
        "compression",
        "compression-spec",
      ]
    : ["from", "tee", "bytes", "bytes-tee", "codec", "compression"];

for (const mode of fromModes) {
  test("ReadableStream " + mode + " parity fixture matches Node", async () => {
    const js = stripTypeScriptTypes(m1p8StreamCoverageParitySource);
    const fixture = (await import(
      "data:text/javascript," + encodeURIComponent(js)
    )) as { run(mode: string): Promise<number> };
    assert.equal(await fixture.run(mode), 42);
  });
}

test("stream coverage & sync pump parity fixture runs natively under LLDB", () => {
  runNodeCoreSuiteCase("m1p8-stream-coverage-parity", [], {
    expectedStatus: 42,
    runs: 1,
  });
  runNodeCoreSuiteCase("m1p8-stream-coverage-parity", ["from"], { runs: 1 });
  runNodeCoreSuiteCase("m1p8-stream-coverage-parity", ["from-spec"], {
    runs: 1,
  });
  runNodeCoreSuiteCase("m1p8-stream-coverage-parity", ["tee"], { runs: 1 });
  runNodeCoreSuiteCase("m1p8-stream-coverage-parity", ["bytes"], { runs: 1 });
  runNodeCoreSuiteCase("m1p8-stream-coverage-parity", ["bytes-tee"], {
    runs: 1,
  });
  runNodeCoreSuiteCase("m1p8-stream-coverage-parity", ["codec"], { runs: 1 });
  runNodeCoreSuiteCase("m1p8-stream-coverage-parity", ["compression"], {
    runs: 1,
  });
  runNodeCoreSuiteCase("m1p8-stream-coverage-parity", ["compression-spec"], {
    runs: 1,
  });
});
