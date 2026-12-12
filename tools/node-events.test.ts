import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { runNativeSuiteCase } from "./native-suite-runner.ts";
import {
  m1p3EventsSource,
  m1p3PolymorphicThisSource,
  m1p3TypedEventsHelper,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

const noImportWebGlobalsSource = `
if (typeof setImmediate !== "function" || typeof clearImmediate !== "function") {
  throw new Error("missing setImmediate/clearImmediate globals");
}
const webStreamGlobalEntries: readonly [string, unknown][] = [
  ["ReadableStream", globalThis.ReadableStream],
  ["ReadableStreamDefaultReader", globalThis.ReadableStreamDefaultReader],
  [
    "ReadableStreamDefaultController",
    globalThis.ReadableStreamDefaultController,
  ],
  ["ReadableByteStreamController", globalThis.ReadableByteStreamController],
  ["ReadableStreamBYOBReader", globalThis.ReadableStreamBYOBReader],
  ["ReadableStreamBYOBRequest", globalThis.ReadableStreamBYOBRequest],
  ["WritableStream", globalThis.WritableStream],
  ["WritableStreamDefaultWriter", globalThis.WritableStreamDefaultWriter],
  [
    "WritableStreamDefaultController",
    globalThis.WritableStreamDefaultController,
  ],
  ["TransformStream", globalThis.TransformStream],
  [
    "TransformStreamDefaultController",
    globalThis.TransformStreamDefaultController,
  ],
  ["ByteLengthQueuingStrategy", globalThis.ByteLengthQueuingStrategy],
  ["CountQueuingStrategy", globalThis.CountQueuingStrategy],
  ["TextEncoderStream", globalThis.TextEncoderStream],
  ["TextDecoderStream", globalThis.TextDecoderStream],
  ["CompressionStream", globalThis.CompressionStream],
  ["DecompressionStream", globalThis.DecompressionStream],
];
for (const [name, value] of webStreamGlobalEntries) {
  if (typeof value !== "function") {
    throw new Error("missing Web Streams global: " + name);
  }
}
if (
  typeof ReadableStream !== "function" ||
  typeof ReadableStreamDefaultReader !== "function" ||
  typeof ReadableStreamDefaultController !== "function" ||
  typeof ReadableByteStreamController !== "function" ||
  typeof ReadableStreamBYOBReader !== "function" ||
  typeof ReadableStreamBYOBRequest !== "function" ||
  typeof WritableStream !== "function" ||
  typeof WritableStreamDefaultWriter !== "function" ||
  typeof WritableStreamDefaultController !== "function" ||
  typeof TransformStream !== "function" ||
  typeof TransformStreamDefaultController !== "function" ||
  typeof CountQueuingStrategy !== "function" ||
  typeof ByteLengthQueuingStrategy !== "function" ||
  typeof TextEncoderStream !== "function" ||
  typeof TextDecoderStream !== "function" ||
  typeof CompressionStream !== "function" ||
  typeof DecompressionStream !== "function"
) {
  throw new Error("missing Web Streams globals");
}
if (typeof AbortSignal.timeout !== "function") {
  throw new Error("missing AbortSignal.timeout");
}

let canceledRan = false;
const cancelled = setImmediate(() => { canceledRan = true; });
clearImmediate(cancelled);
const immediateValue = await new Promise((resolve) => {
  setImmediate((v) => resolve(v), 19);
});
if (canceledRan || immediateValue !== 19) {
  throw new Error("setImmediate/clearImmediate mismatch");
}

const stream = new ReadableStream({
  start(c) { c.enqueue("a"); c.enqueue("b"); c.close(); },
});
const chunks = [];
for await (const chunk of stream) chunks.push(chunk);
if (chunks.join("") !== "ab") {
  throw new Error("ReadableStream read mismatch");
}

// Codec & compression streams round-trip without imports.
const codecPipeline = new ReadableStream({
  start(c) {
    c.enqueue("hello web globals");
    c.close();
  },
})
  .pipeThrough(new TextEncoderStream())
  .pipeThrough(new CompressionStream("gzip"))
  .pipeThrough(new DecompressionStream("gzip"))
  .pipeThrough(new TextDecoderStream());
let decoded = "";
for await (const part of codecPipeline) decoded += part;
if (decoded !== "hello web globals") {
  throw new Error("Web codec/compression stream round-trip mismatch: " + decoded);
}

// BYOB byte stream round-trip without imports.
let sawByteController = false;
let sawBYOBRequest = false;
const byteStream = new ReadableStream({
  type: "bytes",
  pull(controller) {
    sawByteController = controller instanceof ReadableByteStreamController;
    const req = controller.byobRequest;
    sawBYOBRequest = req instanceof ReadableStreamBYOBRequest;
    if (req !== null && req.view !== null) {
      req.view[0] = 72;
      req.view[1] = 105;
      req.respond(2);
    }
    controller.close();
  },
});
const byobReader = byteStream.getReader({ mode: "byob" });
if (!(byobReader instanceof ReadableStreamBYOBReader)) {
  throw new Error("expected ReadableStreamBYOBReader instance");
}
const byobResult = await byobReader.read(new Uint8Array(2));
if (
  !sawByteController ||
  !sawBYOBRequest ||
  byobResult.done !== false ||
  byobResult.value === undefined ||
  byobResult.value[0] !== 72 ||
  byobResult.value[1] !== 105
) {
  throw new Error("BYOB byte stream read mismatch");
}
const byobDone = await byobReader.read(new Uint8Array(2));
if (byobDone.done !== true) {
  throw new Error("expected BYOB byte stream completion");
}

// Verify writable and configurable attributes on newly registered globals without escaping globalThis.
const savedCompression = globalThis.CompressionStream;
globalThis.CompressionStream = 123;
if (globalThis.CompressionStream !== 123) {
  throw new Error("expected globalThis.CompressionStream to be writable");
}
if (!delete globalThis.CompressionStream) {
  throw new Error("expected globalThis.CompressionStream to be configurable");
}
if ("CompressionStream" in globalThis) {
  throw new Error("expected deleted globalThis.CompressionStream to be absent");
}
globalThis.CompressionStream = savedCompression;

// Unref'd timeout must not keep the event loop alive on exit.
const longTimeout = AbortSignal.timeout(60000);
if (longTimeout.aborted) {
  throw new Error("unexpected immediate abort");
}
export const ok = 42;
`;

const typedPolymorphicThisSource = `
class Base {
  total: number = 0;
  add(n: number): this {
    const self: this = this;
    self.total = self.total + n;
    return self;
  }
  get self(): this {
    return this;
  }
}
class Derived extends Base {
  extra: number = 2;
  bump(): this {
    this.extra = this.extra + 1;
    return this;
  }
  override add(n: number): this {
    super.add(n);
    return this;
  }
}
export function run(): number {
  const d: Derived = new Derived().add(19).bump().add(20).self;
  return d.total + d.extra;
}
`;

test("events fixture matches Node", async () => {
  const helper =
    "data:text/javascript," +
    encodeURIComponent(stripTypeScriptTypes(m1p3TypedEventsHelper));
  const js = stripTypeScriptTypes(
    m1p3EventsSource.replace("./typed.ts", helper),
  );
  const fixture = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as {
    run(): Promise<number>;
  };
  assert.equal(await fixture.run(), 42);
});

test("no-import Web globals fixture matches Node", async () => {
  const js = stripTypeScriptTypes(noImportWebGlobalsSource);
  const fixture = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as {
    ok: number;
  };
  assert.equal(fixture.ok, 42);
});

test("node:events and Web event globals share a native realm", () => {
  runNodeCoreSuiteCase("m1p3-events");
});

test("ambient setImmediate, Web Streams, and unref'd AbortSignal.timeout work without imports", () => {
  let general: readonly string[] | undefined;
  const binary = prepareHostedFixture(
    noImportWebGlobalsSource,
    "node-no-import-web-globals",
    [],
    [],
    [],
    [],
    {
      nodeEventLoop: true,
      optimization: "none",
      managedBytes: 67108864,
      allocationCapacity: 524288,
      onGeneralFallback(modules) {
        general = modules;
      },
    },
  );
  assert.ok(general !== undefined);
  assert.ok(
    general.includes("packages/native-runtime/src/node/stream-web.ts"),
    "expected Web Streams prelude to be included",
  );
  assert.ok(
    !general.includes("packages/native-runtime/src/node/web-network.ts"),
    "expected web-network.ts to stay excluded when no network globals are used",
  );
  assert.ok(
    !general.includes("packages/native-runtime/src/node/console.ts"),
    "expected console.ts to stay excluded when console is not referenced",
  );
  const started = Date.now();
  const results = runNativeSuiteCase(binary, [], {
    cleanup: true,
    expectedStatus: 0,
  });
  if (results.length > 0) {
    const elapsedMs = Date.now() - started;
    assert.ok(
      elapsedMs < 15_000,
      `expected unref'd AbortSignal.timeout(60000) not to hold event loop open (took ${elapsedMs}ms)`,
    );
  }
});

test("polymorphic this annotations on EventEmitter and Readable subclasses match Node and run natively", async () => {
  const js = stripTypeScriptTypes(m1p3PolymorphicThisSource);
  const fixture = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): number };
  assert.equal(fixture.run(), 42);

  runNodeCoreSuiteCase("m1p3-polymorphic-this", [], {
    expectedStatus: 42,
    runs: 1,
  });
});

test("polymorphic this chaining compiles on the typed path and runs natively", () => {
  let fellBack = false;
  const binary = prepareHostedFixture(
    typedPolymorphicThisSource,
    "typed-polymorphic-this",
    [],
    [],
    [],
    [],
    {
      requireTyped: true,
      managedBytes: 67108864,
      allocationCapacity: 1048576,
      onGeneralFallback() {
        fellBack = true;
      },
    },
  );
  assert.equal(fellBack, false);
  runNativeSuiteCase(binary, [], {
    cleanup: true,
    expectedStatus: 42,
    runs: 1,
  });
});

test("missing named export from node:path reports descriptive SyntaxError on stderr and exits 1", () => {
  const results = runNodeCoreSuiteCase("m1p4-missing-node-path-export", [], {
    expectedStatus: 1,
    runs: 1,
  });
  for (const res of results) {
    assert.equal(res.kind, "exited");
    if (res.kind === "exited") {
      assert.match(
        res.stderr,
        /SyntaxError: The requested module 'node:path' does not provide an export named 'doesNotExist'/,
      );
    }
  }
});

const noImportConsoleTypedSource = `
class Box {
  value: number;
  constructor(value: number) {
    this.value = value;
  }
}

const methods: readonly string[] = [
  "log",
  "error",
  "warn",
  "info",
  "debug",
  "table",
  "time",
  "timeLog",
  "timeEnd",
  "dir",
  "dirxml",
  "trace",
  "group",
  "groupCollapsed",
  "groupEnd",
  "count",
  "countReset",
  "assert",
  "clear",
];
for (const name of methods) {
  if (typeof (console as unknown as Record<string, unknown>)[name] !== "function") {
    throw new Error("missing console method: " + name);
  }
}
if (typeof (console as unknown as Record<string, unknown>)["Console"] !== "function") {
  throw new Error("missing console.Console");
}

console.log("objs", { a: 1 }, [1, 2], new Map<number, number>([[1, 2]]), new Box(7));
console.log("%s", 1);
console.log("%s %d %i %f %j %o %O %c %%", "hi", 3.5, 4.9, 2.25, { k: 1 }, { p: 2 }, { q: 3 }, "color:red");
console.info("info-out", { i: 1 });
console.debug("debug-out", [3, 4]);
console.warn("warn-err", { w: 2 });
console.error("err-out", "%s=%d", "e", 9);
console.trace("trace-msg", 42);
console.table([{ a: 1, b: "x" }, { a: 2, b: "y" }]);
console.time("t1");
console.timeLog("t1", "mid");
console.timeEnd("t1");
console.group("G1");
console.log("in-g1");
console.groupCollapsed("G2");
console.log("in-g2");
console.groupEnd();
console.groupEnd();
console.log("after-g");
console.count("c1");
console.count("c1");
console.countReset("c1");
console.count("c1");
console.assert(true, "never");
console.assert(false, "x %s", "y");
console.dir({ a: { b: { c: 1 } } }, { depth: 0 });
`;

const noImportConsoleUntypedSource = `
class Box {
  constructor(value) {
    this.value = value;
  }
}

const c: any = console;
const methods = [
  "log",
  "error",
  "warn",
  "info",
  "debug",
  "table",
  "time",
  "timeLog",
  "timeEnd",
  "dir",
  "dirxml",
  "trace",
  "group",
  "groupCollapsed",
  "groupEnd",
  "count",
  "countReset",
  "assert",
  "clear",
];
for (const name of methods) {
  if (typeof c[name] !== "function") {
    throw new Error("missing console method: " + name);
  }
}
if (typeof c.Console !== "function") {
  throw new Error("missing console.Console");
}

c.log("objs", { a: 1 }, [1, 2], new Map([[1, 2]]), new Box(7));
c.log("%s", 1);
c.log("%s %d %i %f %j %o %O %c %%", "hi", 3.5, 4.9, 2.25, { k: 1 }, { p: 2 }, { q: 3 }, "color:red");
c.info("info-out", { i: 1 });
c.debug("debug-out", [3, 4]);
c.warn("warn-err", { w: 2 });
c.error("err-out", "%s=%d", "e", 9);
c.trace("trace-msg", 42);
c.table([{ a: 1, b: "x" }, { a: 2, b: "y" }]);
c.time("t1");
c.timeLog("t1", "mid");
c.timeEnd("t1");
c.group("G1");
c.log("in-g1");
c.groupCollapsed("G2");
c.log("in-g2");
c.groupEnd();
c.groupEnd();
c.log("after-g");
c.count("c1");
c.count("c1");
c.countReset("c1");
c.count("c1");
c.assert(true, "never");
c.assert(false, "x %s", "y");
c.dir({ a: { b: { c: 1 } } }, { depth: 0 });
`;

function normalizeConsoleOutput(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/^\s+at\s/.test(line))
    .join("\n")
    .replace(/(t1: )\d+(?:\.\d+)?(?:ms|s)/g, "$1<time>");
}

test("global console works without importing node:console in typed and untyped programs", () => {
  for (const [label, source] of [
    ["node-no-import-console-typed", noImportConsoleTypedSource],
    ["node-no-import-console-untyped", noImportConsoleUntypedSource],
  ] as const) {
    const js = stripTypeScriptTypes(source);
    const nodeRun = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", js],
      { encoding: "utf8" },
    );
    assert.equal(
      nodeRun.status,
      0,
      `${label} Node oracle failed: ${nodeRun.stderr}`,
    );

    let general: readonly string[] | undefined;
    const binary = prepareHostedFixture(source, label, [], [], [], [], {
      nodeEventLoop: true,
      optimization: "none",
      managedBytes: 67108864,
      allocationCapacity: 524288,
      onGeneralFallback(modules) {
        general = modules;
      },
    });
    assert.ok(general !== undefined, `${label}: expected general fallback`);
    assert.ok(
      general.includes("packages/native-runtime/src/node/console.ts"),
      `${label}: expected console.ts prelude to be included`,
    );
    assert.ok(
      !general.includes("packages/native-runtime/src/node/web-network.ts"),
      `${label}: expected web-network.ts to stay excluded`,
    );
    assert.ok(
      !general.includes("packages/native-runtime/src/node/stream-web.ts"),
      `${label}: expected stream-web.ts to stay excluded`,
    );
    const results = runNativeSuiteCase(binary, [], {
      cleanup: true,
      expectedStatus: 0,
      runs: 1,
    });
    for (const res of results) {
      assert.equal(res.kind, "exited");
      if (res.kind === "exited") {
        assert.equal(
          normalizeConsoleOutput(res.stdout),
          normalizeConsoleOutput(nodeRun.stdout),
          `${label}: stdout mismatch vs Node`,
        );
        assert.equal(
          normalizeConsoleOutput(res.stderr),
          normalizeConsoleOutput(nodeRun.stderr),
          `${label}: stderr mismatch vs Node`,
        );
      }
    }
  }
});
