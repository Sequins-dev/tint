import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import * as nodePerfHooks from "node:perf_hooks";
import { test } from "node:test";
import { installNodeScheduling } from "../packages/native-runtime/src/node/scheduling.ts";
import {
  m2p3ObservabilitySource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";
import {
  m4p4DiagnosticsChannelsSource,
  runNodeNetSuiteCase,
} from "./node-net-suite.ts";

interface PerfHooksSurface {
  performance: {
    mark(
      name: string,
      options?: { detail?: unknown; startTime?: number },
    ): nodePerfHooks.PerformanceMark;
    measure(
      name: string,
      options?: { start?: string | number; end?: string | number },
    ): nodePerfHooks.PerformanceMeasure;
    clearMarks(name?: string): void;
    clearMeasures(name?: string): void;
    clearResourceTimings(name?: string): void;
    getEntries(): readonly nodePerfHooks.PerformanceEntry[];
    getEntriesByType(type: string): readonly nodePerfHooks.PerformanceEntry[];
  };
  PerformanceObserver: typeof nodePerfHooks.PerformanceObserver;
}

async function verifySelectiveTimelineClear(
  surface: PerfHooksSurface,
  flushDelivery: () => Promise<void>,
): Promise<void> {
  const { performance, PerformanceObserver } = surface;
  performance.clearMarks();
  performance.clearMeasures();
  performance.clearResourceTimings();

  // Interleaved marks and measures with start-time ties.
  const keptMarks: nodePerfHooks.PerformanceEntry[] = [];
  const keptMeasures: nodePerfHooks.PerformanceEntry[] = [];
  for (let i = 0; i < 6; i++) {
    const startTime = Math.floor(i / 2); // intentional start-time ties
    performance.mark("discard", { startTime });
    const keptMark = performance.mark("keep-mark-" + i, { startTime });
    const keptMeasure = performance.measure("keep-measure-" + i, {
      start: startTime,
      end: startTime + 1,
    });
    performance.measure("drop-measure", {
      start: startTime,
      end: startTime + 2,
    });
    keptMarks.push(keptMark);
    keptMeasures.push(keptMeasure);
  }

  // Unmatched clears must leave every entry intact with identical object identity.
  const beforeUnmatched = performance.getEntries();
  performance.clearMarks("missing-mark");
  performance.clearMeasures("missing-measure");
  performance.clearResourceTimings("missing-resource");
  const afterUnmatched = performance.getEntries();
  assert.equal(afterUnmatched.length, beforeUnmatched.length);
  for (let i = 0; i < beforeUnmatched.length; i++)
    assert.equal(afterUnmatched[i], beforeUnmatched[i]);

  // Name coercion runs once up front; symbol & reserved mark names throw without mutating.
  let markCoercions = 0;
  performance.clearMarks({
    toString() {
      markCoercions++;
      return "discard";
    },
  } as unknown as string);
  assert.equal(markCoercions, 1);
  assert.throws(
    () => performance.clearMarks(Symbol("mark") as unknown as string),
    TypeError,
  );
  assert.throws(
    () => performance.clearMeasures(Symbol("measure") as unknown as string),
    TypeError,
  );
  assert.throws(
    () =>
      performance.clearResourceTimings(Symbol("resource") as unknown as string),
    TypeError,
  );
  assert.throws(
    () => performance.clearMarks("nodeStart"),
    (error: unknown) =>
      error instanceof TypeError &&
      (error as { code?: string }).code === "ERR_INVALID_ARG_VALUE",
  );

  // Verify surviving marks, measures, identity, tie order, and mark timestamp lookup.
  const survivingMarks = performance.getEntriesByType("mark");
  assert.equal(survivingMarks.length, keptMarks.length);
  for (let i = 0; i < keptMarks.length; i++)
    assert.equal(survivingMarks[i], keptMarks[i]);
  assert.throws(
    () => performance.measure("after-clear", { start: "discard", end: 10 }),
    (error: unknown) =>
      error instanceof DOMException && error.name === "SyntaxError",
  );
  const fromKept = performance.measure("from-kept", {
    start: "keep-mark-4",
    end: 10,
  });
  assert.equal(fromKept.startTime, 2);
  assert.equal(fromKept.duration, 8);
  keptMeasures.push(fromKept);

  // Selective measure clear with coerced name preserves marks and surviving measures.
  let measureCoercions = 0;
  performance.clearMeasures({
    toString() {
      measureCoercions++;
      return "drop-measure";
    },
  } as unknown as string);
  assert.equal(measureCoercions, 1);
  const survivingMeasures = performance.getEntriesByType("measure");
  assert.equal(survivingMeasures.length, keptMeasures.length);
  for (let i = 0; i < keptMeasures.length; i++)
    assert.equal(survivingMeasures[i], keptMeasures[i]);

  // Entries already queued to an observer survive a subsequent clear before delivery.
  const delivered: nodePerfHooks.PerformanceEntry[] = [];
  const observer = new PerformanceObserver((list) => {
    delivered.push(...list.getEntries());
  });
  observer.observe({ entryTypes: ["mark", "measure"] });
  const queuedMark = performance.mark("queued-mark", { startTime: 5 });
  const queuedMeasure = performance.measure("queued-measure", {
    start: 5,
    end: 7,
  });
  performance.clearMarks("queued-mark");
  performance.clearMeasures("queued-measure");
  await flushDelivery();
  observer.disconnect();
  assert.equal(delivered.length, 2);
  assert.equal(delivered[0], queuedMark);
  assert.equal(delivered[1], queuedMeasure);

  // Clear-all marks leaves measures intact; clear-all measures empties the timeline.
  performance.clearMarks();
  assert.equal(performance.getEntriesByType("mark").length, 0);
  const remainingMeasures = performance.getEntriesByType("measure");
  assert.equal(remainingMeasures.length, keptMeasures.length);
  for (let i = 0; i < keptMeasures.length; i++)
    assert.equal(remainingMeasures[i], keptMeasures[i]);
  performance.clearMeasures();
  performance.clearResourceTimings();
  assert.equal(performance.getEntries().length, 0);

  // Forward traversal order for user-modified entry accessors matches Node.
  const first = performance.mark("first", { startTime: 1 });
  const second = performance.mark("second", { startTime: 2 });
  const visited: string[] = [];
  Object.defineProperty(first, "name", {
    get() {
      visited.push("first");
      return "first";
    },
  });
  Object.defineProperty(second, "name", {
    get() {
      visited.push("second");
      return "second";
    },
  });
  performance.clearMarks("first");
  assert.deepEqual(visited, ["first", "second"]);
  assert.deepEqual(performance.getEntries(), [second]);
  performance.clearMarks();
}

test("perf_hooks selective timeline clear matches Node semantics", async () => {
  const immediates: Array<() => void> = [];
  let nowMs = 100;
  installNodeScheduling({
    watchFD: () => undefined,
    getAsyncContext: () => undefined,
    setAsyncContext: () => undefined,
    monotonicTime: () => ++nowMs,
    idleTime: () => 0,
    nextTick: (callback: () => void) => queueMicrotask(callback),
    setImmediate: (callback: () => void) => {
      immediates.push(callback);
      return immediates.length;
    },
    clearImmediate: () => undefined,
    nextAsyncId: undefined,
    executionAsyncId: undefined,
    triggerAsyncId: undefined,
    executionAsyncResource: undefined,
    setAsyncExecution: undefined,
    setAsyncHooks: undefined,
    fatalAsyncHookError: undefined,
  });
  const tintPerfHooks =
    await import("../packages/native-runtime/src/node/perf-hooks.ts");
  await verifySelectiveTimelineClear(
    tintPerfHooks as unknown as PerfHooksSurface,
    async () => {
      while (immediates.length > 0) {
        const next = immediates.shift();
        next?.();
      }
    },
  );
  await verifySelectiveTimelineClear(
    nodePerfHooks as unknown as PerfHooksSurface,
    () => new Promise<void>((resolve) => setImmediate(resolve)),
  );
});

test("async_hooks createHook non-reentrancy and fatal error handling", async () => {
  let asyncContext: unknown = undefined;
  let nextId = 2;
  let execId = 0;
  let trigId = 0;
  let execRes: unknown = undefined;
  let fatalReceived: unknown = undefined;
  installNodeScheduling({
    watchFD: () => undefined,
    getAsyncContext: () => asyncContext,
    setAsyncContext: (value: unknown) => {
      asyncContext = value;
    },
    monotonicTime: () => 0,
    idleTime: () => 0,
    nextTick: (callback: () => void) => queueMicrotask(callback),
    setImmediate: () => 1,
    clearImmediate: () => undefined,
    nextAsyncId: () => nextId++,
    executionAsyncId: () => execId,
    triggerAsyncId: () => trigId,
    executionAsyncResource: () => {
      if (execRes === undefined) execRes = {};
      return execRes;
    },
    setAsyncExecution: (id: number, trigger: number, resource: unknown) => {
      execId = id;
      trigId = trigger;
      execRes = resource;
    },
    setAsyncHooks: () => undefined,
    fatalAsyncHookError: (error: unknown) => {
      fatalReceived = error;
      throw { fatal: error };
    },
  });
  const tintAsyncHooks =
    await import("../packages/native-runtime/src/node/async-hooks.ts");

  // Non-reentrancy: creating another AsyncResource inside init must not re-enter init
  const seenTypes: string[] = [];
  const nonReentrant = tintAsyncHooks
    .createHook({
      init(_id, type) {
        seenTypes.push(type);
        if (type === "Outer") {
          new tintAsyncHooks.AsyncResource("Inner");
        }
      },
    })
    .enable();
  new tintAsyncHooks.AsyncResource("Outer");
  nonReentrant.disable();
  assert.deepEqual(seenTypes, ["Outer"]);

  // Throwing hook callback routes to fatalAsyncHookError (not swallowed)
  const boom = new Error("fatal-hook-boom");
  const throwing = tintAsyncHooks
    .createHook({
      init() {
        throw boom;
      },
    })
    .enable();
  const originalError = console.error;
  const originalWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = (() => true) as typeof process.stderr.write;
  console.error = () => undefined;
  try {
    assert.throws(
      () => new tintAsyncHooks.AsyncResource("Boom"),
      (err: unknown) =>
        typeof err === "object" &&
        err !== null &&
        (err as { fatal?: unknown }).fatal === boom,
    );
    assert.equal(fatalReceived, boom);
  } finally {
    process.stderr.write = originalWrite;
    console.error = originalError;
    throwing.disable();
  }
});

test("observability semantics match Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(m2p3ObservabilitySource) +
        "\nconsole.log('fixture=' + await run());",
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /fixture=42/);
});

test("observability modules share context across native scheduler boundaries", () => {
  runNodeCoreSuiteCase("m2p3-node-observability");
});

test("built-in diagnostics channels match Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(m4p4DiagnosticsChannelsSource) +
        "\nconsole.log('fixture=' + await run());",
    ],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /fixture=42/);
});

test("built-in diagnostics channels publish natively", () => {
  runNodeNetSuiteCase("m4p4-diagnostics-channels");
});
