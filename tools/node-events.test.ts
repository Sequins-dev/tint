import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { runNativeSuiteCase } from "./native-suite-runner.ts";
import {
  m1p3EventsSource,
  m1p3TypedEventsHelper,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

const polymorphicThisNodeSource = `
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";

class Counting extends EventEmitter {
  calls = 0;
  override on(
    name: string | symbol,
    listener: (...args: unknown[]) => unknown,
  ): this {
    this.calls++;
    super.on(name, listener);
    return this;
  }
}

class TagReadable extends Readable {
  enc = "";
  override setEncoding(encoding: string): this {
    this.enc = encoding;
    super.setEncoding(encoding as BufferEncoding);
    return this;
  }
}

let sum = 0;
const emitter = new Counting()
  .on("tick", (v: unknown) => { sum += Number(v); })
  .on("tick", (v: unknown) => { sum += Number(v) * 2; });
emitter.emit("tick", 5);
if (emitter.calls !== 2 || sum !== 15) {
  throw new Error("Counting EventEmitter mismatch: " + emitter.calls + "/" + sum);
}

const r = new TagReadable({ read() {} }).setEncoding("utf8");
if (r.enc !== "utf8") {
  throw new Error("TagReadable setEncoding mismatch: " + r.enc);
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

const missingPathExportSource = `
import { doesNotExist } from "node:path";
console.log(doesNotExist);
`;

const noImportWebGlobalsSource = `
if (typeof setImmediate !== "function" || typeof clearImmediate !== "function") {
  throw new Error("missing setImmediate/clearImmediate globals");
}
if (typeof ReadableStream !== "function" || typeof WritableStream !== "function" ||
    typeof TransformStream !== "function" || typeof CountQueuingStrategy !== "function" ||
    typeof ByteLengthQueuingStrategy !== "function") {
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

// Unref'd timeout must not keep the event loop alive on exit.
const longTimeout = AbortSignal.timeout(60000);
if (longTimeout.aborted) {
  throw new Error("unexpected immediate abort");
}
export const ok = 42;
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
  const started = Date.now();
  runNativeSuiteCase(binary, [], { cleanup: true, expectedStatus: 0 });
  const elapsedMs = Date.now() - started;
  assert.ok(
    elapsedMs < 15_000,
    `expected unref'd AbortSignal.timeout(60000) not to hold event loop open (took ${elapsedMs}ms)`,
  );
});

test("polymorphic this annotations on EventEmitter and Readable subclasses match Node and run natively", async () => {
  const js = stripTypeScriptTypes(polymorphicThisNodeSource);
  const fixture = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { ok: number };
  assert.equal(fixture.ok, 42);

  const binary = prepareHostedFixture(
    polymorphicThisNodeSource,
    "node-polymorphic-this-events-stream",
    [
      ["node:events", "packages/native-runtime/src/node/events.ts"],
      ["node:stream", "packages/native-runtime/src/node/stream.ts"],
    ],
    [],
    [],
    [],
    {
      nodeEventLoop: true,
      managedBytes: 67108864,
      allocationCapacity: 524288,
    },
  );
  runNativeSuiteCase(binary, [], { cleanup: true, expectedStatus: 0, runs: 1 });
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
  const binary = prepareHostedFixture(
    missingPathExportSource,
    "missing-node-path-export",
    [["node:path", "packages/native-runtime/src/node/path.ts"]],
    [],
    [],
    [],
    {
      managedBytes: 67108864,
      allocationCapacity: 524288,
    },
  );
  const results = runNativeSuiteCase(binary, [], {
    cleanup: true,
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
