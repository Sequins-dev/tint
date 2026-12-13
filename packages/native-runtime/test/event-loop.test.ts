import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  OrdinaryObject,
  ScriptPropertyKey,
} from "@tint/js-runtime/objects";
import { bindHostRecordViews } from "../../js-runtime/test/ordinary-object-host-record-views.ts";
bindHostRecordViews();
const {
  callObjectValue,
  createCallableObject,
  getProperty,
  getPrototype,
  hasProperty,
  ownKeys,
  preventExtensions,
  programRealmCore,
  scriptPropertyKeyOrder,
  viewObjectValue,
  wellKnownSymbol,
} = await import("@tint/js-runtime/objects");
const { createJobQueue, drainJobs, enqueueJob } =
  await import("@tint/js-runtime/jobs");
const { createEventLoop } = await import("../src/event-loop.ts");
const { installNodeEventLoopGlobals } =
  await import("../src/node/event-loop-globals.ts");
const { schedulingFunction, setProcessWarningEmitter } =
  await import("../src/node/scheduling.ts");

function fixture() {
  let now = 0;
  const pollTimeouts: number[] = [];
  const microtasks = createJobQueue<undefined>();
  let onPoll: (() => void) | undefined;
  const loop = createEventLoop({
    now: () => now,
    poll: (timeout) => {
      assert(Number.isFinite(timeout));
      pollTimeouts.push(timeout);
      if (onPoll === undefined) now += timeout;
      else onPoll();
    },
    drainMicrotasks: () => {
      drainJobs(microtasks, (job) => job());
    },
  });
  return {
    loop,
    pollTimeouts,
    microtask: (callback: () => void) =>
      enqueueJob(microtasks, callback, undefined),
    advance: (duration: number) => {
      now += duration;
    },
    onPoll: (callback: (() => void) | undefined) => {
      onPoll = callback;
    },
  };
}

test("the application realm installs standard Node scheduling globals and unref timeout hook", () => {
  const { loop, pollTimeouts } = fixture();
  const core = programRealmCore();
  installNodeEventLoopGlobals(loop, core.object, core.realm, core.hooks);
  assert.equal(hasProperty(core.object, "process"), false, "process");
  for (const name of [
    "setTimeout",
    "clearTimeout",
    "setInterval",
    "clearInterval",
    "setImmediate",
    "clearImmediate",
    "queueMicrotask",
  ])
    assert.equal(hasProperty(core.object, name), true, name);
  assert.equal(typeof core.realm.scheduleUnrefTimeout, "function");
  let fired = false;
  core.realm.scheduleUnrefTimeout!(60_000, () => {
    fired = true;
  });
  loop.run("callback");
  assert.equal(fired, false);
  assert.deepEqual(pollTimeouts, []);
});

for (const entry of ["callback", "microtask"] as const)
  test("event loop checkpoints after " + entry + " entry", () => {
    const { loop, microtask, pollTimeouts } = fixture();
    const trace: string[] = [];
    loop.nextTick(() => {
      trace.push("tick");
      loop.nextTick(() => trace.push("tick from tick"));
      microtask(() => trace.push("microtask from tick"));
    });
    microtask(() => {
      trace.push("promise");
      loop.nextTick(() => trace.push("tick from promise"));
    });
    microtask(() => trace.push("microtask"));

    loop.run(entry);
    assert.deepEqual(
      trace,
      entry === "callback"
        ? [
            "tick",
            "tick from tick",
            "promise",
            "microtask",
            "microtask from tick",
            "tick from promise",
          ]
        : [
            "promise",
            "microtask",
            "tick",
            "tick from promise",
            "tick from tick",
            "microtask from tick",
          ],
    );
    assert.deepEqual(pollTimeouts, []);
  });

test("ready I/O, the check phase and close run before timers", () => {
  const { loop, microtask, pollTimeouts, onPoll } = fixture();
  const trace: string[] = [];
  const reading = loop.retain();
  onPoll(() => {
    loop.enqueueIO(() => {
      reading.close();
      trace.push("io");
      loop.setTimeout(() => trace.push("timer"), 0);
      loop.setImmediate(() => {
        trace.push("immediate");
        loop.nextTick(() => trace.push("immediate tick"));
        microtask(() => trace.push("immediate microtask"));
        loop.setImmediate(() => trace.push("nested immediate"));
      });
      loop.setImmediate(() => trace.push("second immediate"));
      loop.enqueueClose(() => trace.push("close"));
    });
    onPoll(undefined);
  });
  // A referenced timer bounds poll while the read is pending.
  const limit = loop.setTimeout(() => assert.fail("read did not close"), 10);
  loop.enqueuePending(() => {
    trace.push("pending");
    loop.clearTimeout(limit);
    loop.setTimeout(() => trace.push("guard"), 3);
  });
  loop.run("callback");
  assert.deepEqual(trace, [
    "pending",
    "io",
    "immediate",
    "immediate tick",
    "immediate microtask",
    "second immediate",
    "close",
    "nested immediate",
    "timer",
    "guard",
  ]);
  assert.deepEqual(pollTimeouts, [3, 0, 1, 2]);
});

test("a retained handle with no timers waits for readiness without a deadline", () => {
  const timeouts: number[] = [];
  const loop = createEventLoop({
    now: () => 0,
    poll: (timeout) => {
      timeouts.push(timeout);
      reading.close();
    },
    drainMicrotasks: () => {},
  });
  const reading = loop.retain();
  loop.run("callback");
  assert.deepEqual(timeouts, [Infinity]);
});

for (const deadline of [2 ** 31 - 1, 2 ** 31, 2 ** 31 + 0.5])
  test("internal deadlines survive capped polls at " + deadline, () => {
    const timerLimit = 2 ** 31 - 1;
    let now = 0;
    const timeouts: number[] = [];
    const loop = createEventLoop({
      now: () => now,
      poll: (timeout) => {
        assert(timeouts.length < 2, "the deadline must not poll in 1 ms steps");
        timeouts.push(timeout);
        now += Math.min(timerLimit, Math.ceil(timeout));
      },
      drainMicrotasks: () => {},
    });
    let completedAt = -1;
    loop.scheduleDeadline(() => (completedAt = now), deadline);
    loop.run("callback");
    assert.equal(completedAt, Math.ceil(deadline));
    assert.deepEqual(
      timeouts,
      deadline <= timerLimit ? [deadline] : [deadline, deadline - timerLimit],
    );
  });

test("public timeouts retain Node's out-of-range delay handling", () => {
  const { loop, pollTimeouts } = fixture();
  loop.setTimeout(() => {}, 2 ** 31);
  loop.run("callback");
  assert.deepEqual(pollTimeouts, [1]);
});

test("timer order is stable and an overdue interval runs once per timers pass", () => {
  const { loop, advance, pollTimeouts } = fixture();
  const trace: string[] = [];
  const interval = loop.setInterval(() => {
    trace.push("interval");
    if (trace.length === 1) advance(10);
    else loop.clearTimeout(interval);
  }, 2.9);
  loop.setTimeout(() => trace.push("same deadline"), 2);
  loop.setTimeout(() => trace.push("later deadline"), 5);

  loop.run("callback");
  assert.deepEqual(trace, [
    "interval",
    "same deadline",
    "interval",
    "later deadline",
  ]);
  assert.deepEqual(pollTimeouts, [2, 0]);
});

test("clear and ref state do not leave empty handles keeping the loop alive", () => {
  const { loop, pollTimeouts } = fixture();
  const timer = loop.setTimeout(() => assert.fail("timer ran"), 500);
  const immediate = loop.setImmediate(() => assert.fail("immediate ran"));
  const cancelled = loop.setInterval(() => assert.fail("interval ran"), 1);
  const handle = loop.retain();
  assert.equal(timer.unref(), timer);
  assert.equal(immediate.unref(), immediate);
  assert.equal(immediate.hasRef(), false);
  loop.clearInterval(cancelled);
  cancelled.ref();
  handle.unref();
  loop.run("callback");
  assert.deepEqual(pollTimeouts, []);
  assert.equal(timer.ref(), timer);
  assert.equal(timer.hasRef(), true);
  loop.clearTimeout(timer);
  loop.clearImmediate(immediate);
  assert.equal(immediate.ref().hasRef(), false);
  handle.close();
  loop.run("callback");
  assert.deepEqual(pollTimeouts, []);
});

test("a throwing callback is consumed and an aborted pass preserves subsequent work", () => {
  const { loop } = fixture();
  let calls = 0;
  const failure = new Error("callback failed");
  loop.setImmediate(() => {
    throw failure;
  });
  loop.setImmediate(() => calls++);
  assert.throws(
    () => loop.run("callback"),
    (thrown) => thrown === failure,
  );
  assert.equal(calls, 0);
  loop.run("callback");
  assert.equal(calls, 1);
});

test("the entry checkpoint defers host turns until the current job has finished", () => {
  const { loop, microtask } = fixture();
  let calls = 0;
  loop.setImmediate(() => calls++);
  microtask(() => {
    assert.throws(() => loop.run("callback"), /EVENT_LOOP_REENTRANCY/);
    assert.equal(calls, 0);
  });
  loop.checkpoint("microtask");
  assert.equal(calls, 0);
  loop.run("callback");
  assert.equal(calls, 1);
});

test("checkpointWithin runs a callback's checkpoint between the events it delivers", () => {
  const order: string[] = [];
  const microtasks: (() => void)[] = [];
  const loop = createEventLoop({
    drainMicrotasks: (): void => {
      while (microtasks.length > 0) microtasks.shift()?.();
    },
    poll: (): void => {},
    now: (): number => 0,
  });
  assert.throws(() => loop.checkpointWithin());
  loop.enqueueIO((): void => {
    for (const name of ["first", "second"]) {
      order.push(name);
      microtasks.push((): void => {
        order.push("after " + name);
      });
      if (name === "first") loop.checkpointWithin();
    }
  });
  loop.run("callback");
  assert.deepEqual(order, ["first", "after first", "second", "after second"]);
});

test("refreshTimerRecord sifts in place, re-arms from callbacks and stays inert after close", () => {
  const { loop, advance } = fixture();
  const trace: string[] = [];
  let secondCount = 0;
  let firstRecord = loop.scheduleTimeoutTag(
    (tag) => {
      trace.push("tag:" + tag);
    },
    1,
    5,
  );
  const secondRecord = loop.scheduleTimeoutTag(
    (tag) => {
      secondCount++;
      trace.push("tag:" + tag);
      if (secondCount === 1) {
        // Refresh from inside its own callback re-arms the same record.
        assert.equal(loop.refreshTimerRecord(secondRecord), true);
      }
    },
    2,
    10,
  );
  const thirdRecord = loop.scheduleTimeoutTag(
    (tag) => {
      trace.push("tag:" + tag);
    },
    3,
    12,
  );
  // Advance to t=4 and refresh firstRecord (delay 5 -> deadline 9), sifting down.
  advance(4);
  assert.equal(loop.refreshTimerRecord(firstRecord), true);
  // Advance to t=6 and refresh firstRecord again (delay 5 -> deadline 11), now after secondRecord (10).
  advance(2);
  assert.equal(loop.refreshTimerRecord(firstRecord), true);
  // Close thirdRecord and verify refresh stays inert.
  loop.closeTimerRecord(thirdRecord);
  assert.equal(loop.refreshTimerRecord(thirdRecord), false);

  loop.run("callback");
  assert.deepEqual(trace, ["tag:2", "tag:1", "tag:2"]);

  // Releasing a firing timer while scheduling a replacement inside the callback must not alias.
  const fired: number[] = [];
  let inner: ReturnType<typeof loop.scheduleTimeoutTag> | undefined;
  const outer = loop.scheduleTimeoutTag(
    () => {
      fired.push(1);
      loop.releaseTimerRecord(outer);
      inner = loop.scheduleTimeoutTag(
        () => {
          fired.push(2);
        },
        99,
        1,
      );
    },
    10,
    1,
  );
  loop.run("callback");
  assert.deepEqual(fired, [1, 2]);
  assert(inner !== undefined);
  assert.notEqual(inner, outer);
});

test("Timeout and Immediate handles share prototypes, preserve tags under freeze, and support refresh", () => {
  const { loop } = fixture();
  const core = programRealmCore();
  installNodeEventLoopGlobals(loop, core.object, core.realm, core.hooks);

  type Obj = OrdinaryObject<ScriptPropertyKey, unknown>;
  const invoke = (fn: unknown, receiver: unknown, args: unknown[]): unknown => {
    const res = callObjectValue(fn, receiver, args, core.object);
    assert.equal(res.error, "none");
    return res.value;
  };
  const get = (obj: Obj, key: ScriptPropertyKey): unknown =>
    getProperty<ScriptPropertyKey, unknown>(obj, key, obj, core.hooks);
  const setTimeoutFn = get(core.object, "setTimeout");
  const clearTimeoutFn = get(core.object, "clearTimeout");
  const setImmediateFn = schedulingFunction("setImmediate");
  const clearImmediateFn = schedulingFunction("clearImmediate");

  const trace: string[] = [];
  const makeCallback = (
    body: (receiver: unknown, args: readonly unknown[]) => unknown,
  ): Obj =>
    createCallableObject<ScriptPropertyKey, unknown>(
      core.realm.functionPrototype,
      body,
      core.realm.executionContext,
    );
  const noop = makeCallback(() => undefined);

  const t1 = viewObjectValue(
    invoke(setTimeoutFn, undefined, [noop, 50]),
    core.object,
  );
  const t2 = viewObjectValue(
    invoke(setTimeoutFn, undefined, [noop, 60]),
    core.object,
  );
  assert(t1 !== undefined && t2 !== undefined);
  // Shared Timeout prototype, zero own enumerable properties, constructor.name === "Timeout".
  const proto1 = getPrototype(t1);
  const proto2 = getPrototype(t2);
  assert(proto1 !== undefined);
  assert.equal(proto1, proto2);
  assert.deepEqual(
    ownKeys<ScriptPropertyKey, unknown>(t1, scriptPropertyKeyOrder),
    [],
  );
  const ctor = viewObjectValue(get(t1, "constructor"), core.object);
  assert(ctor !== undefined);
  assert.equal(get(ctor, "name"), "Timeout");
  assert.equal(get(ctor, "prototype"), proto1);
  assert.equal(get(t1, "refresh"), get(t2, "refresh"));

  // Numeric coercion (+t) returns distinct positive integer IDs and survives clear.
  const toPrim = wellKnownSymbol(core.realm.symbolRegistry, "toPrimitive");
  const id1 = invoke(get(t1, toPrim), t1, ["number"]);
  const id2 = invoke(get(t2, toPrim), t2, ["number"]);
  assert.equal(typeof id1, "number");
  assert.equal(typeof id2, "number");
  assert(Number(id1) > 0 && Number(id2) > Number(id1));

  // Freezing / preventing extensions preserves internalFlags host tag.
  assert.equal(preventExtensions(t1), true);
  assert.equal(invoke(get(t1, "hasRef"), t1, []), true);
  assert.equal(invoke(get(t1, "unref"), t1, []), t1);
  assert.equal(invoke(get(t1, "hasRef"), t1, []), false);
  assert.equal(invoke(get(t1, "ref"), t1, []), t1);
  assert.equal(invoke(get(t1, "hasRef"), t1, []), true);

  // Clear t1 by handle, clear t2 by string numeric ID.
  invoke(clearTimeoutFn, undefined, [t1]);
  invoke(clearTimeoutFn, undefined, [String(id2)]);
  // +t1 stays stable after clear, and hasRef() stays true for a reffed Timeout.
  assert.equal(invoke(get(t1, toPrim), t1, ["number"]), id1);
  assert.equal(invoke(get(t1, "hasRef"), t1, []), true);
  assert.equal(invoke(get(t1, "unref"), t1, []), t1);
  assert.equal(invoke(get(t1, "hasRef"), t1, []), false);

  // A timeout cleared by a guessed numeric id (without calling +t first) is cancelled.
  const t3 = viewObjectValue(
    invoke(setTimeoutFn, undefined, [
      makeCallback(() => trace.push("should-not-fire")),
      50,
    ]),
    core.object,
  );
  assert(t3 !== undefined);
  invoke(clearTimeoutFn, undefined, [Number(id2) + 1]);

  // Refresh after firing re-arms with original arguments; clear after firing makes refresh inert.
  let fireCount = 0;
  const firing = viewObjectValue(
    invoke(setTimeoutFn, undefined, [
      makeCallback((_r, args) => {
        fireCount++;
        trace.push("fire:" + String(args[0]) + ":" + fireCount);
      }),
      2,
      "payload",
    ]),
    core.object,
  );
  assert(firing !== undefined);
  loop.run("callback");
  assert.deepEqual(trace, ["fire:payload:1"]);
  invoke(get(firing, "refresh"), firing, []);
  loop.run("callback");
  assert.deepEqual(trace, ["fire:payload:1", "fire:payload:2"]);
  invoke(clearTimeoutFn, undefined, [firing]);
  invoke(get(firing, "refresh"), firing, []);
  loop.run("callback");
  assert.deepEqual(trace, ["fire:payload:1", "fire:payload:2"]);

  // Immediate prototype parity and cross-kind clear isolation.
  const im1 = viewObjectValue(
    invoke(setImmediateFn, undefined, [noop]),
    core.object,
  );
  const im2 = viewObjectValue(
    invoke(setImmediateFn, undefined, [noop]),
    core.object,
  );
  assert(im1 !== undefined && im2 !== undefined);
  assert.equal(getPrototype(im1), getPrototype(im2));
  assert.notEqual(getPrototype(im1), proto1);
  assert.deepEqual(
    ownKeys<ScriptPropertyKey, unknown>(im1, scriptPropertyKeyOrder),
    [],
  );
  const imCtor = viewObjectValue(get(im1, "constructor"), core.object);
  assert(imCtor !== undefined);
  assert.equal(get(imCtor, "name"), "Immediate");
  assert.equal(get(imCtor, "prototype"), getPrototype(im1));

  // clearTimeout must not clear an Immediate; Symbol.dispose clears it.
  invoke(clearTimeoutFn, undefined, [im1]);
  assert.equal(invoke(get(im1, "hasRef"), im1, []), true);
  const dispose = wellKnownSymbol(core.realm.symbolRegistry, "dispose");
  invoke(get(im1, dispose), im1, []);
  assert.equal(invoke(get(im1, "hasRef"), im1, []), false);
  invoke(clearImmediateFn, undefined, [im2]);
  assert.equal(invoke(get(im2, "hasRef"), im2, []), false);

  loop.run("callback");
  assert.deepEqual(trace, ["fire:payload:1", "fire:payload:2"]);
});

test("compact typed-array timers preserve FIFO ordering with legacy timers, refresh, interval and ref/unref", () => {
  const { loop } = fixture();
  const order: string[] = [];
  const dispatch = (tag: number): void => {
    order.push("c:" + tag);
  };
  loop.setTimeout(() => order.push("l:1"), 5);
  const c1 = loop.scheduleCompactTimeout(dispatch, 1, 5);
  loop.setTimeout(() => order.push("l:2"), 5);
  const c2 = loop.scheduleCompactTimeout(dispatch, 2, 5);
  const c3 = loop.scheduleCompactTimeout(dispatch, 3, 2);
  const cancelled = loop.scheduleCompactTimeout(dispatch, 99, 1);
  loop.releaseCompactTimer(cancelled);
  assert.equal(loop.isCompactTimerInHeap(cancelled), false);
  assert.equal(loop.isCompactTimerInHeap(c1), true);
  assert.equal(loop.isCompactTimerInHeap(c2), true);
  let ticks = 0;
  let intervalId = 0;
  intervalId = loop.scheduleCompactInterval(
    () => {
      ticks++;
      order.push("iv:" + ticks);
      if (ticks === 2) loop.releaseCompactTimer(intervalId);
    },
    0,
    3,
  );
  const unreffed = loop.scheduleCompactTimeout(dispatch, 100, 500);
  loop.unrefCompactTimer(unreffed);
  loop.run("callback");
  assert.deepEqual(order, ["c:3", "iv:1", "l:1", "c:1", "l:2", "c:2", "iv:2"]);
  assert.equal(loop.refreshCompactTimer(c1), true);
  loop.run("callback");
  assert.deepEqual(order, [
    "c:3",
    "iv:1",
    "l:1",
    "c:1",
    "l:2",
    "c:2",
    "iv:2",
    "c:1",
  ]);
  loop.releaseCompactTimer(c1);
  loop.releaseCompactTimer(c2);
  loop.releaseCompactTimer(c3);
  loop.releaseCompactTimer(unreffed);
  assert.equal(loop.refreshCompactTimer(c1), false);
});

test("checkpoint runs processRejections after ticks and microtasks drain and loops if handlers enqueue work", () => {
  const trace: string[] = [];
  let pending = true;
  const microtasks: (() => void)[] = [];
  const loop = createEventLoop({
    now: () => 0,
    poll: () => {},
    drainMicrotasks: () => {
      while (microtasks.length > 0) {
        const fn = microtasks.shift();
        fn?.();
      }
    },
    processRejections: () => {
      if (!pending) return false;
      pending = false;
      trace.push("rejections");
      loop.nextTick(() => trace.push("tick-from-rejection"));
      microtasks.push(() => trace.push("microtask-from-rejection"));
      return true;
    },
  });
  loop.nextTick(() => trace.push("initial-tick"));
  microtasks.push(() => trace.push("initial-microtask"));
  loop.checkpoint("callback");
  assert.deepEqual(trace, [
    "initial-tick",
    "initial-microtask",
    "rejections",
    "tick-from-rejection",
    "microtask-from-rejection",
  ]);
});

test("onIdle runs only before blocking polls and deducts its elapsed time from finite waits", () => {
  let time = 0;
  const idleTimeouts: number[] = [];
  const pollTimeouts: number[] = [];
  const loop = createEventLoop({
    now: () => time,
    drainMicrotasks: () => {},
    onIdle: (timeout) => {
      idleTimeouts.push(timeout);
      // Simulate 10ms spent in an idle collection.
      time += 10;
    },
    poll: (timeout) => {
      pollTimeouts.push(timeout);
      if (timeout !== Infinity) time += timeout;
    },
  });
  // An immediate callback forces a non-blocking poll (timeout === 0): onIdle must not run.
  let fired = 0;
  loop.setImmediate(() => {
    fired++;
    loop.setTimeout(() => {
      fired++;
    }, 50);
  });
  loop.run("callback");
  assert.equal(fired, 2);
  assert.deepEqual(idleTimeouts, [50]);
  assert.deepEqual(pollTimeouts, [0, 40]);
});

test("timer delay warnings and ERR_INVALID_ARG_TYPE messages match Node 26", () => {
  const { loop } = fixture();
  const core = programRealmCore();
  installNodeEventLoopGlobals(loop, core.object, core.realm, core.hooks);

  type Obj = OrdinaryObject<ScriptPropertyKey, unknown>;
  const get = (obj: Obj, key: ScriptPropertyKey): unknown =>
    getProperty<ScriptPropertyKey, unknown>(obj, key, obj, core.hooks);
  const makeCallback = (
    body: (receiver: unknown, args: readonly unknown[]) => unknown,
  ): Obj =>
    createCallableObject<ScriptPropertyKey, unknown>(
      core.realm.functionPrototype,
      body,
      core.realm.executionContext,
    );
  const noop = makeCallback(() => undefined);

  const setTimeoutFn = get(core.object, "setTimeout");
  const clearTimeoutFn = get(core.object, "clearTimeout");
  const setIntervalFn = get(core.object, "setInterval");
  const clearIntervalFn = get(core.object, "clearInterval");
  const setImmediateFn = get(core.object, "setImmediate");
  const queueMicrotaskFn = get(core.object, "queueMicrotask");

  // Without a warning emitter installed, unusual delays clamp silently.
  const silent = callObjectValue(
    setTimeoutFn,
    undefined,
    [noop, 2147483648],
    core.object,
  );
  assert.equal(silent.error, "none");
  callObjectValue(clearTimeoutFn, undefined, [silent.value], core.object);

  // Install warning emitter and verify exact names, messages, and deduplication.
  const warnings: { name: string; message: string }[] = [];
  setProcessWarningEmitter(
    makeCallback((_r, args) => {
      warnings.push({
        message: String(args[0]),
        name: String(args[1]),
      });
      return undefined;
    }),
  );

  for (const delay of [
    NaN,
    NaN,
    "abc",
    -5,
    -2,
    -Infinity,
    2147483648,
    2147483647.9,
    Infinity,
    0,
    -0,
    undefined,
    null,
    0.5,
    2147483647,
  ]) {
    const res = callObjectValue(
      setTimeoutFn,
      undefined,
      [noop, delay],
      core.object,
    );
    assert.equal(res.error, "none");
    callObjectValue(clearTimeoutFn, undefined, [res.value], core.object);
  }
  const iv = callObjectValue(
    setIntervalFn,
    undefined,
    [noop, 2147483649],
    core.object,
  );
  assert.equal(iv.error, "none");
  callObjectValue(clearIntervalFn, undefined, [iv.value], core.object);

  assert.deepEqual(warnings, [
    {
      name: "TimeoutNaNWarning",
      message: "NaN is not a number.\nTimeout duration was set to 1.",
    },
    {
      name: "TimeoutNegativeWarning",
      message: "-5 is a negative number.\nTimeout duration was set to 1.",
    },
    {
      name: "TimeoutOverflowWarning",
      message:
        "2147483648 does not fit into a 32-bit signed integer.\nTimeout duration was set to 1.",
    },
    {
      name: "TimeoutOverflowWarning",
      message:
        "2147483647.9 does not fit into a 32-bit signed integer.\nTimeout duration was set to 1.",
    },
    {
      name: "TimeoutOverflowWarning",
      message:
        "Infinity does not fit into a 32-bit signed integer.\nTimeout duration was set to 1.",
    },
    {
      name: "TimeoutOverflowWarning",
      message:
        "2147483649 does not fit into a 32-bit signed integer.\nTimeout duration was set to 1.",
    },
  ]);

  // Verify ERR_INVALID_ARG_TYPE messages across scheduling globals.
  const badValues: [unknown, string][] = [
    ["x", "type string ('x')"],
    [42, "type number (42)"],
    [null, "null"],
    [undefined, "undefined"],
    [true, "type boolean (true)"],
  ];
  for (const fn of [
    setTimeoutFn,
    setIntervalFn,
    setImmediateFn,
    queueMicrotaskFn,
  ]) {
    for (const [val, expectedReceived] of badValues) {
      let thrown: unknown = undefined;
      let didThrow = false;
      try {
        const res = callObjectValue(fn, undefined, [val], core.object);
        assert.equal(res.error, "throw");
        didThrow = true;
        thrown = res.value;
      } catch (err) {
        didThrow = true;
        thrown = err;
      }
      assert.equal(didThrow, true);
      const errObj = viewObjectValue(thrown, core.object);
      assert(errObj !== undefined);
      assert.equal(get(errObj, "code"), "ERR_INVALID_ARG_TYPE");
      assert.equal(
        get(errObj, "message"),
        'The "callback" argument must be of type function. Received ' +
          expectedReceived,
      );
    }
  }
});

test("perf-hooks histograms, nodeTiming, resource timing, and timerify match Node 26", async () => {
  let clockMs = 1000;
  let idleMs = 10;
  let loopStartMs = -1;
  let loopCount = 0;
  const immediates: Array<() => void> = [];
  const { installNodeScheduling, installNodeTimingScheduling } =
    await import("../src/node/scheduling.ts");
  installNodeScheduling({
    watchFD: () => undefined,
    getAsyncContext: () => undefined,
    setAsyncContext: () => undefined,
    monotonicTime: () => clockMs,
    idleTime: () => idleMs,
    nextTick: (cb: () => void) => queueMicrotask(cb),
    setImmediate: (cb: () => void) => {
      immediates.push(cb);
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
  installNodeTimingScheduling((id: number) => {
    switch (id) {
      case 0:
        return 1000;
      case 1:
        return 1002;
      case 2:
        return 1005;
      case 3:
        return 1010;
      case 4:
        return 1015;
      case 5:
        return loopStartMs;
      case 6:
        return -1;
      case 7:
        return loopCount;
      case 8:
        return 0;
      case 9:
        return 0;
    }
    return 0;
  }, undefined);
  const ph = await import("../src/node/perf-hooks.ts");

  // Fixed-set HDR histogram values match Node 26 hdrhistogram_c exactly
  const h = ph.createHistogram({ lowest: 1, highest: 1000000, figures: 3 });
  assert.equal(h.count, 0);
  assert.equal(h.min, 0);
  assert.equal(h.max, 0);
  assert.equal(h.mean, 0);
  assert.equal(h.stddev, 0);
  assert.equal(h.percentile(50), 0);
  assert.deepEqual([...h.percentiles.entries()], [[100, 0]]);

  for (const v of [
    1, 2, 3, 5, 10, 50, 100, 500, 1000, 5000, 10000, 50000, 100000,
  ]) {
    h.record(v);
  }
  assert.equal(h.count, 13);
  assert.equal(h.countBigInt, 13n);
  assert.equal(h.min, 1);
  assert.equal(h.max, 100031);
  assert.equal(h.mean, 12821.307692307691);
  assert.ok(Math.abs(h.stddev - 28405.50536667311) < 1e-6);
  assert.equal(h.percentile(10), 1);
  assert.equal(h.percentile(50), 100);
  assert.equal(h.percentile(90), 50015);
  assert.equal(h.percentile(99), 100031);
  assert.equal(h.percentile(100), 100031);
  assert.deepEqual(
    [...h.percentiles.entries()],
    [
      [0, 1],
      [50, 100],
      [75, 5000],
      [87.5, 49984],
      [93.75, 99968],
      [100, 99968],
    ],
  );

  // Exceeds and export/import round-trip
  h.record(2000000);
  assert.equal(h.exceeds, 1);
  assert.equal(h.count, 13);
  const imported = ph.importHistogram(h.export());
  assert.equal(imported.count, 13);
  assert.equal(imported.exceeds, 1);
  assert.equal(imported.max, 100031);
  assert.equal(imported.percentile(50), 100);

  // Validation errors
  assert.throws(() => ph.createHistogram({ lowest: 0 }), {
    code: "ERR_OUT_OF_RANGE",
  });
  assert.throws(() => ph.createHistogram({ lowest: 10, highest: 19 }), {
    code: "ERR_OUT_OF_RANGE",
  });
  assert.throws(() => ph.createHistogram({ figures: 6 }), {
    code: "ERR_OUT_OF_RANGE",
  });
  assert.throws(() => h.percentile(0), { code: "ERR_OUT_OF_RANGE" });
  assert.throws(() => h.percentile(101), { code: "ERR_OUT_OF_RANGE" });
  assert.throws(
    () =>
      ph.timerify(() => 1, {
        histogram: { record() {} } as unknown as ReturnType<
          typeof ph.createHistogram
        >,
      }),
    { code: "ERR_INVALID_ARG_TYPE" },
  );

  // SlidingWindowHistogram
  const sw = ph.createSlidingWindowHistogram({ chunks: 2, recordsPerChunk: 2 });
  sw.record(10);
  sw.record(20);
  sw.record(30);
  sw.record(40);
  let snap = sw.snapshot();
  assert.equal(snap.count, 4);
  assert.equal(snap.min, 10);
  assert.equal(snap.max, 40);
  sw.record(100);
  snap = sw.snapshot();
  assert.equal(snap.count, 3);
  assert.equal(snap.min, 30);
  assert.equal(snap.max, 100);

  // nodeTiming & ELU before and after loopStart
  assert.equal(ph.performance.nodeTiming.name, "node");
  assert.equal(ph.performance.nodeTiming.entryType, "node");
  assert.equal(ph.performance.nodeTiming.loopStart, -1);
  assert.deepEqual(ph.eventLoopUtilization(), {
    idle: 0,
    active: 0,
    utilization: 0,
  });
  const bootMeasure = ph.performance.measure(
    "boot",
    "nodeStart",
    "bootstrapComplete",
  );
  assert.equal(bootMeasure.startTime, 2);
  assert.equal(bootMeasure.duration, 13);

  loopStartMs = 1020;
  loopCount = 1;
  clockMs = 1050;
  idleMs = 20;
  assert.equal(ph.performance.nodeTiming.loopStart, 20);
  assert.equal(ph.performance.nodeTiming.uvMetricsInfo.loopCount, 1);
  const elu = ph.eventLoopUtilization();
  assert.equal(elu.idle, 10);
  assert.equal(elu.active, 20);

  // Resource timing buffer full
  ph.performance.clearResourceTimings();
  ph.performance.setResourceTimingBufferSize(1);
  let fullCount = 0;
  ph.performance.onresourcetimingbufferfull = () => {
    fullCount++;
    if (fullCount === 1) ph.performance.clearResourceTimings();
  };
  ph.performance.markResourceTiming(
    { startTime: 1, endTime: 2, encodedBodySize: 10, decodedBodySize: 10 },
    "http://one",
    "fetch",
    globalThis,
    "",
    {},
    200,
  );
  ph.performance.markResourceTiming(
    { startTime: 3, endTime: 4, encodedBodySize: 20, decodedBodySize: 20 },
    "http://two",
    "fetch",
    globalThis,
    "",
    {},
    200,
  );
  assert.equal(ph.performance.getEntriesByType("resource").length, 1);
  while (immediates.length > 0) immediates.shift()?.();
  assert.equal(fullCount, 1);
  assert.equal(ph.performance.getEntriesByType("resource").length, 1);
  assert.equal(
    ph.performance.getEntriesByType("resource")[0]?.name,
    "http://two",
  );
  ph.performance.onresourcetimingbufferfull = null;
  ph.performance.clearResourceTimings();
  ph.performance.setResourceTimingBufferSize(250);
  ph.performance.clearMeasures();
});

test("installNodeEventLoopGlobals computes fractional timeOrigin and drains GC trace ring", async () => {
  const abi = await import("@tint/abi/host");
  const { createReactorEventLoop } =
    await import("../src/event-loop-reactor.ts");
  const { drainPendingGcEntries } =
    await import("../src/node/event-loop-globals.ts");
  const { schedulingFunction } = await import("../src/node/scheduling.ts");
  const { programRealmCore } = await import("@tint/js-runtime/objects");

  let nowMs = 500.25;
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 0,
      register() {},
      unregister() {},
      poll() {},
      close() {},
    }),
    now: () => nowMs,
    startTime: 485.125,
    drainMicrotasks() {},
    onWake() {},
  });
  const core = programRealmCore();
  core.realm.wallClockMilliseconds = () => 1700000000123.75;

  const page = new Map<number, number>();
  const gcTrace = {
    domain: () => 4096,
    readWord: (_addr: number, _len: number, offset: number) =>
      page.get(offset) ?? 0,
    writeWord: (_addr: number, _len: number, offset: number, value: number) => {
      page.set(offset, value);
      return 0;
    },
  };

  installNodeEventLoopGlobals(
    runtime.loop,
    core.object,
    core.realm,
    core.hooks,
    runtime,
    gcTrace,
  );

  // timingMetric(10) returns high-resolution fractional wall-clock timeOrigin
  const { callObjectValue, createCallableObject } =
    await import("@tint/js-runtime/objects");
  const timingMetric = schedulingFunction("timingMetric");
  const wallOriginRes = callObjectValue(
    timingMetric,
    undefined,
    [10],
    core.object,
  );
  assert.equal(wallOriginRes.error, "none");
  const wallOrigin = wallOriginRes.value as number;
  assert.equal(wallOrigin, 1700000000123.75 - (500.25 - 485.125));
  assert.equal(Number.isInteger(wallOrigin), false);

  // GC observer activation toggles identity page flag and drains ring buffer
  const setGcObserver = schedulingFunction("setGcObserver");
  const seen: Array<[number, number, number, number]> = [];
  const onEntry = createCallableObject(
    core.realm.functionPrototype,
    (_recv, args) => {
      seen.push([
        Number(args[0]),
        Number(args[1]),
        Number(args[2]),
        Number(args[3]),
      ]);
      return undefined;
    },
    core.realm.executionContext,
  );
  assert.equal(
    callObjectValue(setGcObserver, undefined, [true, onEntry], core.object)
      .error,
    "none",
  );
  assert.equal(page.get(abi.nativeIdentityGcObserverActiveOffset), 1);

  // Simulate two GC records written by the collector
  const slot0 = abi.nativeIdentityGcRingOffset;
  page.set(slot0, 505250);
  page.set(slot0 + 8, 1250);
  page.set(slot0 + 16, 1);
  page.set(slot0 + 24, 0);
  const slot1 = slot0 + abi.nativeIdentityGcRecordBytes;
  page.set(slot1, 510500);
  page.set(slot1 + 8, 3500);
  page.set(slot1 + 16, 4);
  page.set(slot1 + 24, 64);
  page.set(abi.nativeIdentityGcWriteSeqOffset, 2);

  drainPendingGcEntries();
  assert.deepEqual(seen, [
    [505.25, 1.25, 1, 0],
    [510.5, 3.5, 4, 64],
  ]);

  // Second drain with no new GC records is a no-op
  drainPendingGcEntries();
  assert.equal(seen.length, 2);

  assert.equal(
    callObjectValue(setGcObserver, undefined, [false], core.object).error,
    "none",
  );
  assert.equal(page.get(abi.nativeIdentityGcObserverActiveOffset), 0);
  runtime.close();
});
