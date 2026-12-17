import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import { runNativeSuiteCase } from "./native-suite-runner.ts";

const runtime = "packages/native-runtime/src/node/";

const eventLoopAndAlsSource = `
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import process from "node:process";

function eq(actual: unknown, expected: unknown, label: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(
      label + ": expected " + String(expected) + ", got " + String(actual),
    );
  }
}

function traceEq(
  actual: readonly string[],
  expected: readonly string[],
  label: string,
): void {
  const a = actual.join(",");
  const e = expected.join(",");
  if (a !== e) {
    throw new Error(label + ": expected [" + e + "], got [" + a + "]");
  }
}

async function testNextTickVsMicrotaskOrdering(): Promise<void> {
  const trace: string[] = [];
  // Run inside a macrotask turn (setImmediate) so we observe Node's canonical
  // post-macrotask checkpoint: nextTick queue drains before microtasks.
  await new Promise<void>((resolve) => {
    setImmediate(() => {
      Promise.resolve().then(() => {
        trace.push("promise-1");
        process.nextTick(() => {
          trace.push("nextTick-from-promise");
        });
      });
      queueMicrotask(() => {
        trace.push("microtask-1");
      });
      process.nextTick(() => {
        trace.push("nextTick-1");
        process.nextTick(() => {
          trace.push("nextTick-nested");
        });
      });
      process.nextTick(() => {
        trace.push("nextTick-2");
      });
      setTimeout(() => {
        trace.push("timeout-0");
        resolve();
      }, 0);
      trace.push("sync");
    });
  });
  traceEq(
    trace,
    [
      "sync",
      "nextTick-1",
      "nextTick-2",
      "nextTick-nested",
      "promise-1",
      "microtask-1",
      "nextTick-from-promise",
      "timeout-0",
    ],
    "nextTick vs microtask vs timer phase order",
  );
}

async function testImmediateBeforeTimeoutInsideIo(): Promise<void> {
  const trace: string[] = [];
  await new Promise<void>((resolve, reject) => {
    fs.stat(".", (err) => {
      if (err) {
        reject(err);
        return;
      }
      let remaining = 2;
      const done = () => {
        remaining -= 1;
        if (remaining === 0) resolve();
      };
      setTimeout(() => {
        trace.push("io-timeout");
        done();
      }, 0);
      setImmediate(() => {
        trace.push("io-immediate");
        done();
      });
    });
  });
  traceEq(
    trace,
    ["io-immediate", "io-timeout"],
    "setImmediate fires before setTimeout(0) inside I/O callback",
  );
}

async function testNestedSetImmediateTurnOrder(): Promise<void> {
  const trace: string[] = [];
  await new Promise<void>((resolve) => {
    setImmediate(() => {
      trace.push("imm-1");
      setImmediate(() => {
        trace.push("imm-1-nested");
        resolve();
      });
    });
    setImmediate(() => {
      trace.push("imm-2");
    });
  });
  traceEq(
    trace,
    ["imm-1", "imm-2", "imm-1-nested"],
    "nested setImmediate runs on next check turn",
  );
}

function testTimerRefUnref(): void {
  const t = setTimeout(() => {}, 5000);
  eq(t.hasRef(), true, "new timer hasRef");
  t.unref();
  eq(t.hasRef(), false, "unref timer hasRef");
  t.ref();
  eq(t.hasRef(), true, "ref timer hasRef");
  clearTimeout(t);
}

async function testAsyncLocalStoragePropagation(): Promise<void> {
  const als = new AsyncLocalStorage<string>();
  eq(als.getStore(), undefined, "initial store is undefined");

  // 1. Nested run + exit restoration
  const nestedOut = als.run("outer", () => {
    eq(als.getStore(), "outer", "outer store");
    const inner = als.run("inner", () => {
      eq(als.getStore(), "inner", "inner store");
      const exited = als.exit(() => als.getStore());
      eq(exited, undefined, "store inside exit()");
      eq(als.getStore(), "inner", "store restored after exit()");
      return "ok-inner";
    });
    eq(als.getStore(), "outer", "outer restored after inner run()");
    return inner;
  });
  eq(nestedOut, "ok-inner", "nested return value");
  eq(als.getStore(), undefined, "store undefined after outer run()");

  // 2. Concurrent async propagation across nextTick, microtask, Promise, setTimeout, setImmediate, fs, fsp, EventEmitter
  const runFlow = (tag: string): Promise<string[]> =>
    als.run(tag, async () => {
      const seen: string[] = [];
      seen.push(String(als.getStore()));
      await new Promise<void>((resolve) => {
        process.nextTick(() => {
          seen.push(String(als.getStore()));
          resolve();
        });
      });
      await new Promise<void>((resolve) => {
        queueMicrotask(() => {
          seen.push(String(als.getStore()));
          resolve();
        });
      });
      await Promise.resolve();
      seen.push(String(als.getStore()));
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          seen.push(String(als.getStore()));
          resolve();
        }, 5);
      });
      await new Promise<void>((resolve) => {
        setImmediate(() => {
          seen.push(String(als.getStore()));
          resolve();
        });
      });
      await new Promise<void>((resolve, reject) => {
        fs.stat(".", (err) => {
          if (err) reject(err);
          else {
            seen.push(String(als.getStore()));
            resolve();
          }
        });
      });
      await fsp.stat(".");
      seen.push(String(als.getStore()));
      const ee = new EventEmitter();
      ee.on("ping", () => {
        seen.push(String(als.getStore()));
      });
      ee.emit("ping");
      return seen;
    });

  const [flowA, flowB] = await Promise.all([runFlow("req-A"), runFlow("req-B")]);
  traceEq(
    flowA,
    ["req-A", "req-A", "req-A", "req-A", "req-A", "req-A", "req-A", "req-A", "req-A"],
    "ALS concurrent flow A",
  );
  traceEq(
    flowB,
    ["req-B", "req-B", "req-B", "req-B", "req-B", "req-B", "req-B", "req-B", "req-B"],
    "ALS concurrent flow B",
  );

  // 3. AsyncLocalStorage.snapshot()
  const snap = als.run("snap-ctx", () => AsyncLocalStorage.snapshot());
  const snapResult = als.run("other-ctx", () =>
    snap(() => String(als.getStore())),
  );
  eq(snapResult, "snap-ctx", "AsyncLocalStorage.snapshot() restores captured store");

  // 4. enterWith() scoped to a child async context
  const enterResult = await new Promise<string>((resolve) => {
    setImmediate(() => {
      als.enterWith("entered-ctx");
      eq(als.getStore(), "entered-ctx", "enterWith immediate store");
      Promise.resolve().then(() => {
        resolve(String(als.getStore()));
      });
    });
  });
  eq(enterResult, "entered-ctx", "enterWith propagates into microtask");
}

export async function run(): Promise<number> {
  await testNextTickVsMicrotaskOrdering();
  await testImmediateBeforeTimeoutInsideIo();
  await testNestedSetImmediateTurnOrder();
  testTimerRefUnref();
  await testAsyncLocalStoragePropagation();
  return 42;
}
`;

test("event loop phase ordering and AsyncLocalStorage match Node.js oracle", async () => {
  const js = stripTypeScriptTypes(eventLoopAndAlsSource);
  const mod = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): Promise<number> };
  assert.equal(await mod.run(), 42);
});

test("event loop phase ordering and AsyncLocalStorage match natively under LLDB", () => {
  const binary = sharedFixtureImage(
    "node-event-loop-als-parity",
    [eventLoopAndAlsSource],
    () =>
      prepareHostedFixture(
        eventLoopAndAlsSource,
        "node-event-loop-als-parity",
        [
          ["node:async_hooks", runtime + "async-hooks.ts"],
          ["node:events", runtime + "events.ts"],
          ["node:fs", runtime + "fs.ts"],
          ["node:fs/promises", runtime + "fs-promises.ts"],
          ["node:process", runtime + "process-stdio.ts"],
        ],
        [],
        [],
        [],
        {
          nodeEventLoop: true,
          optimization: "none",
          managedBytes: 134217728,
          allocationCapacity: 1048576,
        },
      ),
  );
  runNativeSuiteCase(binary, [], {
    cleanup: false,
    expectedStatus: 42,
  });
});
