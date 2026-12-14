import assert from "node:assert/strict";
import { test } from "node:test";
import { createReactorEventLoop } from "../src/event-loop-reactor.ts";

test("synchronous and immediate-only turns never allocate a reactor", () => {
  const runtime = createReactorEventLoop({
    createReactor: () => assert.fail("opened an idle reactor"),
    now: () => 0,
    drainMicrotasks: () => {},
    onWake: () => {},
  });
  let calls = 0;
  runtime.loop.run("callback");
  runtime.loop.setImmediate(() => calls++);
  runtime.loop.run("callback");
  runtime.close();
  assert.equal(calls, 1);
});

test("closing an old registration discards stale readiness after fd reuse", () => {
  let poll: (emit: (token: number, mask: number) => void) => void;
  const tokens = new Map<number, number>();
  const execution: string[] = [];
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 99,
      register: (fd, token) => tokens.set(fd, token),
      unregister: (fd) => tokens.delete(fd),
      poll: (_ms, emit) => poll(emit),
      close: () => execution.push("close"),
    }),
    now: () => 0,
    drainMicrotasks: () => {},
    onWake: () => execution.push("wake"),
  });
  const first = runtime.watchReadable(7, () => assert.fail("stale callback"));
  assert.throws(() => runtime.watchReadable(7, () => {}), /already watched/);
  const stale = tokens.get(7)!;
  first.close();
  const current = runtime.watchReadable(7, () => {
    execution.push("read");
    current.close();
  });
  poll = (emit) => {
    emit(stale, 1);
    emit(0, 1);
    emit(tokens.get(7)!, 1);
    emit(tokens.get(7)!, 1);
  };
  assert.equal(runtime.wakeTarget(), 99);
  runtime.loop.run("callback");
  runtime.close();
  runtime.close();
  assert.deepEqual(execution, ["wake", "read", "close"]);
  assert.equal(tokens.size, 0);
});

test("a stop request during a blocked poll prevents dispatching ready turns", () => {
  let stop = false;
  let token = 0;
  let polls = 0;
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 99,
      register: (_fd, id) => (token = id),
      unregister: () => {},
      poll: (timeout, emit) => {
        assert.equal(timeout, Infinity);
        assert.equal(++polls, 1);
        stop = true;
        emit(token, 1);
      },
      close: () => {},
    }),
    now: () => 0,
    drainMicrotasks: () => {},
    onWake: () => {},
    stopRequested: () => stop,
  });
  runtime.watchReadable(7, () => assert.fail("ran after the stop request"));
  runtime.loop.run("callback");
  runtime.close();
  assert.equal(polls, 1);
});

function idleFixture(step: number) {
  let clock = 0;
  const timeouts: number[] = [];
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 1,
      register: () => {},
      unregister: () => {},
      poll: (timeout) => {
        timeouts.push(timeout);
        if (timeout !== 0) watch.close();
      },
      close: () => {},
    }),
    now: () => (clock += step),
    drainMicrotasks: () => {},
    onWake: () => {},
  });
  const watch = runtime.watchReadable(5, () => assert.fail("no readiness"));
  return { runtime, timeouts, watch, clock: () => clock };
}

test("an idle source that finds work skips the blocking poll and defers descriptor checks", () => {
  const f = idleFixture(0.001);
  const calls: string[] = [];
  let queued = 3;
  let armed = false;
  const stop = f.runtime.pollWhileIdle({
    arm: () => {
      calls.push("arm");
      armed = true;
      return true;
    },
    ready: () => armed && queued > 0,
    settle: () => {
      calls.push("settle");
      armed = false;
      if (queued === 0) return false;
      f.runtime.loop.enqueueIO(() => {
        calls.push("deliver");
        if (--queued === 0) {
          stop();
          f.watch.close();
        }
      });
      return true;
    },
  });
  f.runtime.loop.run("callback");
  f.runtime.close();
  assert.deepEqual(calls, [
    "arm",
    "settle",
    "deliver",
    "arm",
    "settle",
    "deliver",
    "arm",
    "settle",
    "deliver",
  ]);
  // Every turn found work within one readiness interval: no system poll.
  assert.deepEqual(f.timeouts, []);
});

test("an idle source checks descriptors once a readiness interval passes", () => {
  // Each clock read advances 0.3 ms, so every other turn is a millisecond
  // past the last descriptor check.
  const f = idleFixture(0.3);
  let queued = 4;
  const stop = f.runtime.pollWhileIdle({
    arm: () => true,
    ready: () => true,
    settle: () => {
      f.runtime.loop.enqueueIO(() => {
        if (--queued === 0) {
          stop();
          f.watch.close();
        }
      });
      return true;
    },
  });
  f.runtime.loop.run("callback");
  f.runtime.close();
  assert.equal(queued, 0);
  assert.deepEqual(f.timeouts, [0, 0]);
});

test("an idle source that stays empty settles and the loop blocks for the full timeout", () => {
  const f = idleFixture(0.004);
  const calls: string[] = [];
  let readies = 0;
  f.runtime.pollWhileIdle({
    arm: () => {
      calls.push("arm");
      return true;
    },
    ready: () => {
      readies++;
      return false;
    },
    settle: () => {
      calls.push("settle");
      return false;
    },
  });
  // A source that does not arm takes no part in the spin.
  f.runtime.pollWhileIdle({
    arm: () => false,
    ready: () => assert.fail("polled an unarmed source"),
    settle: () => false,
  });
  f.runtime.loop.run("callback");
  f.runtime.close();
  assert.deepEqual(calls, ["arm", "settle"]);
  assert.deepEqual(f.timeouts, [Infinity]);
  // The spin is bounded: about 0.05 ms of polling at 0.004 ms per check.
  assert.ok(readies >= 5 && readies <= 13, String(readies));
});

test("an idle spin counts against the next timer's timeout", () => {
  let clock = 0;
  const timeouts: number[] = [];
  let spun = 0;
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 1,
      register: () => {},
      unregister: () => {},
      poll: (timeout) => {
        timeouts.push(timeout);
        clock += timeout;
      },
      close: () => {},
    }),
    now: () => clock,
    drainMicrotasks: () => {},
    onWake: () => {},
  });
  const stop = runtime.pollWhileIdle({
    arm: () => true,
    ready: () => {
      spun++;
      clock += 0.001;
      return false;
    },
    settle: () => false,
  });
  let fired = false;
  runtime.loop.setTimeout(() => {
    fired = true;
    stop();
  }, 1);
  runtime.loop.run("callback");
  runtime.close();
  assert.ok(fired);
  // About 0.05 ms of polling, then the rest of the millisecond blocked.
  assert.ok(spun >= 45 && spun <= 51, String(spun));
  assert.equal(timeouts.length, 1);
  assert.ok(Math.abs(timeouts[0]! - 0.95) < 0.003, String(timeouts[0]));
});

test("a changed descriptor interest discards queued events from the old generation", () => {
  let token = 0;
  let interest = 0;
  let old = 0;
  let polled = 0;
  const events: number[] = [];
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 99,
      register: (_fd, generation, mask = 1) => {
        token = generation;
        interest = mask;
      },
      unregister: () => {},
      poll: (_wait, emit) => {
        if (polled++ === 0) {
          emit(token, 1);
          emit(token, 1);
        } else {
          emit(old, 8);
          emit(token, 2);
        }
      },
      close: () => {},
    }),
    now: () => 0,
    drainMicrotasks: () => {},
    onWake: () => {},
  });
  const watch = runtime.watchFD(7, 1, (mask) => {
    events.push(mask);
    if (mask === 1) {
      old = token;
      watch.update(2);
      assert.notEqual(token, old);
      assert.equal(interest, 2);
    } else watch.close();
  });
  runtime.loop.run("callback");
  assert.deepEqual(events, [1, 2]);
  runtime.close();
});

test("process exit and signal watches use separate namespaces from fd watches", () => {
  const registered: Array<{ id: number; token: number; mask: number }> = [];
  const unregistered: Array<{ id: number; mask: number }> = [];
  const fired: string[] = [];
  let polled = 0;
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 99,
      register: (id, token, mask) => {
        registered.push({ id, token, mask });
      },
      unregister: (id, mask) => {
        unregistered.push({ id, mask });
      },
      poll: (_wait, emit) => {
        if (polled++ === 0) {
          for (const entry of registered) emit(entry.token, entry.mask);
        }
      },
      close: () => {},
    }),
    now: () => 0,
    drainMicrotasks: () => {},
    onWake: () => {},
  });
  // Register an fd, a pid, and a signal all with the same numeric identifier (7).
  const fdWatch = runtime.watchFD(7, 1, (mask) => {
    fired.push("fd:" + String(mask));
    fdWatch.close();
  });
  const procWatch = runtime.watchFD(7, 32, (mask) => {
    fired.push("proc:" + String(mask));
    procWatch.close();
  });
  const sigWatch = runtime.watchFD(7, 64, (mask) => {
    fired.push("sig:" + String(mask));
    sigWatch.close();
  });
  assert.throws(() => runtime.watchFD(7, 32, () => {}), /already watched/);
  assert.throws(() => runtime.watchFD(7, 64, () => {}), /already watched/);
  runtime.loop.run("callback");
  runtime.close();
  assert.deepEqual(fired, ["fd:1", "proc:32", "sig:64"]);
  assert.deepEqual(unregistered, [
    { id: 7, mask: 1 },
    { id: 7, mask: 32 },
    { id: 7, mask: 64 },
  ]);
});

test("reactor onIdle fires for waits >= 50ms and skips short timer polls", () => {
  let time = 0;
  let idleCount = 0;
  const pollWaits: number[] = [];
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 1,
      register: () => {},
      unregister: () => {},
      poll: (wait) => {
        pollWaits.push(wait);
        if (wait !== Infinity) time += wait;
      },
      close: () => {},
    }),
    now: () => time,
    drainMicrotasks: () => {},
    onWake: () => {},
    onIdle: () => {
      idleCount++;
      time += 5;
    },
  });
  // Short 5ms and 35ms timers: must not trigger onIdle.
  runtime.loop.setTimeout(() => {
    runtime.loop.setTimeout(() => {
      // Long 50ms timer: must trigger onIdle and deduct the 5ms spent in onIdle.
      runtime.loop.setTimeout(() => {}, 50);
    }, 35);
  }, 5);
  runtime.loop.run("callback");
  runtime.close();
  assert.equal(idleCount, 1);
  assert.deepEqual(pollWaits, [5, 35, 45]);
});

test("reactor skips onIdle when a watched descriptor is already ready", () => {
  let time = 0;
  let idleCount = 0;
  let registeredToken = 0;
  let delivered = false;
  const pollWaits: number[] = [];
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 1,
      register: (_fd, token) => {
        registeredToken = token;
      },
      unregister: () => {},
      poll: (wait, publish) => {
        pollWaits.push(wait);
        if (!delivered && wait === 0 && registeredToken !== 0) {
          delivered = true;
          publish(registeredToken, 1);
          return;
        }
        if (wait !== Infinity) time += wait;
      },
      close: () => {},
    }),
    now: () => time,
    drainMicrotasks: () => {},
    onWake: () => {},
    onIdle: () => {
      idleCount++;
    },
  });
  let fired = 0;
  const watch = runtime.watchReadable(9, () => {
    fired++;
    watch.close();
  });
  const timer = runtime.loop.setTimeout(() => {}, 150);
  runtime.loop.setImmediate(() => {
    // Keep timer armed until the readable callback closes the watch.
  });
  watch.ref();
  runtime.loop.run("callback");
  timer.close();
  runtime.close();
  assert.equal(fired, 1);
  assert.equal(idleCount, 1);
  // First poll probes non-blockingly (0) and dispatches the ready fd without
  // running onIdle; second poll (after watch closes) sleeps 150ms and runs onIdle.
  assert.deepEqual(pollWaits, [0, 150]);
});

test("incremental reactor update issues one change per read -> read|write -> read transition with a stable token", () => {
  const ops: string[] = [];
  let activeToken = 0;
  let step = 0;
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 99,
      register: (fd, token, interest) => {
        activeToken = token;
        ops.push(`register(${fd},${token},${interest})`);
      },
      unregister: (fd, interest) => {
        ops.push(`unregister(${fd},${interest})`);
      },
      update: (fd, token, previous, next) => {
        ops.push(`update(${fd},${token},${previous}->${next})`);
      },
      poll: (_wait, emit) => {
        step++;
        if (step === 1) emit(activeToken, 1);
        else if (step === 2) emit(activeToken, 2);
        else if (step === 3) emit(activeToken, 1);
      },
      close: () => {},
    }),
    now: () => 0,
    drainMicrotasks: () => {},
    onWake: () => {},
  });
  const watch = runtime.watchFD(7, 1, (mask) => {
    if (step === 1) {
      assert.equal(mask, 1);
      watch.update(3);
    } else if (step === 2) {
      assert.equal(mask, 2);
      watch.update(1);
    } else {
      assert.equal(mask, 1);
      watch.close();
    }
  });
  assert.equal(watch.hasRef(), true);
  watch.unref();
  assert.equal(watch.hasRef(), false);
  watch.ref();
  assert.equal(watch.hasRef(), true);
  runtime.loop.run("callback");
  runtime.close();
  assert.deepEqual(ops, [
    `register(7,${activeToken},1)`,
    `update(7,${activeToken},1->3)`,
    `update(7,${activeToken},3->1)`,
    "unregister(7,1)",
  ]);
});

test("same-turn interest flips coalesce before poll and close unregisters the installed mask", () => {
  const ops: string[] = [];
  let token = 0;
  let polls = 0;
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 99,
      register: (fd, id, interest) => {
        token = id;
        ops.push(`register(${fd},${id},${interest})`);
      },
      unregister: (fd, interest) => {
        ops.push(`unregister(${fd},${interest})`);
      },
      update: (fd, id, previous, next) => {
        ops.push(`update(${fd},${id},${previous}->${next})`);
      },
      poll: (_wait, emit) => {
        polls++;
        if (polls === 1) emit(token, 1);
        else if (polls === 2) emit(token, 1);
      },
      close: () => {},
    }),
    now: () => 0,
    drainMicrotasks: () => {},
    onWake: () => {},
  });
  // Zero-initial watch updated and closed before poll does no kernel ops.
  const transient = runtime.watchFD(9, 0, () => {});
  transient.update(1);
  transient.close();

  const watch = runtime.watchFD(7, 1, () => {
    if (polls === 1) {
      // Flip read -> read|write -> read within one turn: net delta is zero.
      watch.update(3);
      watch.update(1);
    } else {
      // Queue an update to 3, then close before poll: must unregister installed mask (1).
      watch.update(3);
      watch.close();
    }
  });
  runtime.loop.run("callback");
  runtime.close();
  assert.deepEqual(ops, [`register(7,${token},1)`, "unregister(7,1)"]);
});

test("incremental reactor preserves stale-token filtering on fd reuse and keeps valid queued events", () => {
  let currentToken = 0;
  let staleToken = 0;
  let polls = 0;
  const delivered: number[] = [];
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 99,
      register: (_fd, token) => {
        currentToken = token;
      },
      unregister: () => {},
      update: () => {},
      poll: (_wait, emit) => {
        polls++;
        if (polls === 1) {
          emit(staleToken, 1);
          emit(currentToken, 1);
          emit(currentToken, 1);
          emit(currentToken, 2);
        }
      },
      close: () => {},
    }),
    now: () => 0,
    drainMicrotasks: () => {},
    onWake: () => {},
  });
  const first = runtime.watchFD(7, 1, () => assert.fail("stale fd callback"));
  staleToken = currentToken;
  first.close();

  const second = runtime.watchFD(7, 3, (mask) => {
    delivered.push(mask);
    if (mask === 1) {
      // Drop read interest; second queued read (1) must be skipped, while
      // queued write (2) for the same stable token still fires.
      second.update(2);
    } else if (mask === 2) {
      second.close();
    }
  });
  assert.notEqual(currentToken, staleToken);
  runtime.loop.run("callback");
  runtime.close();
  assert.deepEqual(delivered, [1, 2]);
});

test("reactor tracks timing milestones and uvMetrics across loop execution", () => {
  let clock = 100;
  let token = 0;
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 1,
      register: (_fd, assigned) => {
        token = assigned;
      },
      unregister: () => {},
      poll: (_wait, emit) => {
        clock += 5;
        if (token !== 0) {
          emit(token, 1);
          token = 0;
        }
      },
      close: () => {},
    }),
    now: () => clock,
    drainMicrotasks: () => {},
    onWake: () => {},
  });

  const beforeEnv = runtime.timingMilestones();
  assert.equal(beforeEnv.timeOriginMonotonic, 100);
  assert.equal(beforeEnv.nodeStart, 100);
  assert.equal(beforeEnv.v8Start, 100);
  assert.equal(beforeEnv.environment, -1);
  assert.equal(beforeEnv.bootstrapComplete, -1);
  assert.equal(beforeEnv.loopStart, -1);
  assert.equal(beforeEnv.loopExit, -1);
  assert.deepEqual(runtime.uvMetrics(), {
    loopCount: 0,
    events: 0,
    eventsWaiting: 0,
  });

  clock = 105;
  runtime.markEnvironment();
  clock = 110;
  runtime.markBootstrapComplete();
  let inLoopMetrics = { loopCount: 0, events: 0, eventsWaiting: 0 };
  let inLoopStart = -1;
  let inLoopExit = 0;

  const watch = runtime.watchFD(12, 1, () => {
    inLoopMetrics = runtime.uvMetrics();
    const m = runtime.timingMilestones();
    inLoopStart = m.loopStart;
    inLoopExit = m.loopExit;
    watch.close();
  });

  clock = 120;
  runtime.loop.run("callback");
  const after = runtime.timingMilestones();
  assert.equal(inLoopStart, 120);
  assert.equal(inLoopExit, -1);
  assert.equal(inLoopMetrics.loopCount, 1);
  assert.equal(inLoopMetrics.events, 1);
  assert.equal(inLoopMetrics.eventsWaiting, 0);
  assert.equal(after.environment, 105);
  assert.equal(after.bootstrapComplete, 110);
  assert.equal(after.loopStart, 120);
  assert.ok(after.loopExit >= 125);
  runtime.close();
});

test("batched readiness events dispatch in order across multiple watches and turns", () => {
  const tokens = new Map<number, number>();
  const delivered: string[] = [];
  let turn = 0;
  const runtime = createReactorEventLoop({
    createReactor: () => ({
      control: 1,
      register: (fd, token) => tokens.set(fd, token),
      unregister: (fd) => tokens.delete(fd),
      poll: (_timeout, publish) => {
        turn++;
        const t1 = tokens.get(10);
        const t2 = tokens.get(11);
        if (turn === 1) {
          if (t1 !== undefined) publish(t1, 1);
          if (t2 !== undefined) publish(t2, 2);
          if (t1 !== undefined) publish(t1, 1);
        } else {
          if (t2 !== undefined) publish(t2, 2);
        }
      },
      close: () => {},
    }),
    now: () => turn,
    drainMicrotasks: () => {},
    onWake: () => {},
  });
  let fd10Count = 0;
  const w1 = runtime.watchFD(10, 1, (mask) => {
    delivered.push("fd10:" + mask);
    if (++fd10Count === 2) w1.close();
  });
  const w2 = runtime.watchFD(11, 2, (mask) => {
    delivered.push("fd11:" + mask);
    if (turn >= 2) w2.close();
  });
  runtime.loop.run("callback");
  runtime.close();
  assert.deepEqual(delivered, ["fd10:1", "fd11:2", "fd10:1", "fd11:2"]);
});
