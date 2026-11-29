import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";

const source = `
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import diagnostics, { channel, tracingChannel } from "node:diagnostics_channel";
import { nextTick } from "node:process";
import { setImmediate } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";

function expect(actual, expected) {
  if (!Object.is(actual, expected))
    throw new Error("Expected " + String(expected) + ", got " + String(actual));
}
export async function run(): Promise<number> {
  const clock = performance;
  const perfName = "node:" + "perf_hooks";
  const perf = await import(perfName);
  expect(perf.performance, clock);
  expect(perf.Performance, Performance);
  expect(perf.PerformanceEntry, PerformanceEntry);
  expect(perf.PerformanceMark, PerformanceMark);
  expect(perf.PerformanceMeasure, PerformanceMeasure);
  expect(perf.PerformanceObserver, PerformanceObserver);
  expect((await import(perfName)).performance, clock);
  const storage: AsyncLocalStorage<string> = new AsyncLocalStorage();
  const other = new AsyncLocalStorage({ defaultValue: "default" });
  const checks: string[] = [];
  let settle;
  const pending = new Promise<void>((resolve) => { settle = resolve; });
  const outside = pending.then(() => expect(storage.getStore(), undefined));
  const inside = storage.run("inside", async () => {
    await pending;
    expect(storage.getStore(), "inside");
    await Promise.all([
      new Promise<void>((resolve) => queueMicrotask(() => {
        checks.push("microtask"); expect(storage.getStore(), "inside"); resolve();
      })),
      new Promise<void>((resolve) => nextTick(() => {
        checks.push("tick"); expect(storage.getStore(), "inside"); resolve();
      })),
      new Promise<void>((resolve) => setImmediate(() => {
        checks.push("immediate"); expect(storage.getStore(), "inside"); resolve();
      })),
      new Promise<void>((resolve) => {
        const handle = setInterval(() => {
          clearInterval(handle);
          checks.push("interval"); expect(storage.getStore(), "inside"); resolve();
        }, 1);
      }),
      delay(2).then(() => expect(storage.getStore(), "inside"))
    ]);
  });
  storage.run("resolver", () => settle());
  await Promise.all([outside, inside]);
  expect(checks.length, 4);
  const bound = storage.run("snapshot", () => AsyncLocalStorage.bind(() => storage.getStore()));
  const resource = storage.run("resource", () => new AsyncResource("work", { triggerAsyncId: 99 }));
  expect(bound(), "snapshot");
  expect(resource.bind(() => storage.getStore())(), "resource");
  expect(resource.triggerAsyncId(), 99);
  expect(resource.asyncId() > 0, true);
  expect(resource.emitDestroy(), resource);
  expect(resource.runInAsyncScope(() => new AsyncResource("nested")).triggerAsyncId(), resource.asyncId());
  expect((await import("node:async_hooks")).AsyncLocalStorage, AsyncLocalStorage);
  storage.run("disabled", () => {
    const restore = AsyncLocalStorage.snapshot();
    storage.disable();
    expect(restore(() => storage.getStore()), undefined);
  });
  expect(other.getStore(), "default");
  storage.run("outer", () => {
    storage.enterWith("inner");
    expect(storage.exit(() => storage.getStore()), undefined);
    expect(storage.getStore(), "inner");
  });
  expect(storage.getStore(), undefined);

  expect(channel, diagnostics.channel);
  expect((await import("node:diagnostics_channel")).channel, channel);
  const work = channel("tint-work");
  expect(work, channel("tint-work"));
  work.bindStore(storage, (value) => value.label);
  const seen: string[] = [];
  const listener = (_value, name) => seen.push(name + ":" + storage.getStore());
  work.subscribe(listener);
  expect(await work.runStores({ label: "task" }, async () => {
    await delay(1);
    return storage.getStore();
  }), "task");
  expect(seen.join(","), "tint-work:task");
  expect(work.unsubscribe(listener), true);
  expect(work.unbindStore(storage), true);
  const trace = tracingChannel("tint-trace");
  const order: string[] = [];
  trace.subscribe({
    start: () => order.push("start"),
    end: () => order.push("end"),
    asyncStart: (event) => order.push("result:" + event.result),
    asyncEnd: () => order.push("done"),
  });
  expect(await trace.tracePromise(async () => 42), 42);
  expect(order.join(","), "start,end,result:42,done");
  order.length = 0;
  trace.traceCallback((callback) => callback(null, 7), -1, {}, null,
    (_error, value) => order.push("callback:" + value));
  expect(order.join(","), "start,result:7,callback:7,done,end");
  const broken = new Error("broken");
  let failure;
  trace.error.subscribe((event) => { failure = event.error; });
  try { await trace.tracePromise(async () => { throw broken; }); } catch (error) { expect(error, broken); }
  expect(failure, broken);

  expect(clock.timeOrigin > 0 && clock.now() >= 0, true);
  const entries = new Promise<string>((resolve) => {
    const observer = new PerformanceObserver((list, current) => {
      current.disconnect();
      resolve(list.getEntries().map((entry) => entry.entryType + ":" + entry.name).join(","));
    });
    observer.observe({ entryTypes: ["mark", "measure", "function"] });
  });
  const detail = { value: 1 };
  const mark = clock.mark("start", { startTime: 0, detail });
  expect(mark instanceof PerformanceMark, true);
  detail.value = 2;
  expect(mark.detail.value, 1);
  const measure = clock.measure("whole", { start: "start", end: 1 });
  expect(measure.duration, 1);
  expect(clock.getEntriesByType("mark")[0], mark);
  expect(clock.getEntriesByName("whole")[0], measure);
  expect(perf.timerify(function plus(value) { return value + 1; })(41), 42);
  expect(await entries, "mark:start,measure:whole,function:plus");
  clock.clearMarks("start");
  clock.clearMeasures();
  clock.clearResourceTimings();
  expect(clock.getEntries().length, 0);
  try { clock.mark("bad", {startTime: -1}); return 3; } catch (error) { expect(error.code, "ERR_PERFORMANCE_INVALID_TIMESTAMP"); }
  try { clock.measure("missing", "absent"); return 4; } catch (error) { expect(error.name, "SyntaxError"); }
  const utilization = clock.eventLoopUtilization();
  await delay(10);
  const elapsed = clock.eventLoopUtilization(utilization);
  expect(elapsed.idle > 0 && elapsed.utilization >= 0 && elapsed.utilization <= 1, true);
  return 42;
}
`;

test("observability semantics match Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(source) + "\nconsole.log('fixture=' + await run());",
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /fixture=42/);
});

test("observability modules share context across native scheduler boundaries", () => {
  verifyHostedFixture(
    source,
    "m2p3-node-observability",
    [
      ["node:async_hooks", "packages/native-runtime/src/node/async-hooks.ts"],
      [
        "node:diagnostics_channel",
        "packages/native-runtime/src/node/diagnostics-channel.ts",
      ],
      ["node:process", "packages/native-runtime/src/node/process.ts"],
      ["node:timers", "packages/native-runtime/src/node/timers.ts"],
      [
        "node:timers/promises",
        "packages/native-runtime/src/node/timers-promises.ts",
      ],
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
