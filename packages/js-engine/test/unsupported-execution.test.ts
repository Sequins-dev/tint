import assert from "node:assert/strict";
import test from "node:test";
import { bindHostRecordViews } from "../../js-runtime/test/ordinary-object-host-record-views.ts";
import { createLoweredRealm } from "./lowered-node-host.ts";

bindHostRecordViews();

test("unsupported execution bypasses try/catch while still running finally", () => {
  const host = createLoweredRealm();
  const outcome = host.run(`
    try {
      new Function("return 1");
      print("AFTER_UNSUPPORTED");
    } catch (e) {
      print("CAUGHT:" + typeof e);
    } finally {
      print("FINALLY");
    }
    print("AFTER_TRY");
  `);
  assert.equal(outcome, "unsupported");
  assert.deepEqual(host.printed, ["FINALLY"]);
});

test("unsupported execution inside async functions and Promise.try is uncatchable", () => {
  const asyncHost = createLoweredRealm();
  const asyncOutcome = asyncHost.run(`
    async function f() {
      try {
        new Function("return 1");
      } catch (e) {
        print("INNER_CAUGHT");
      }
    }
    f().catch(() => print("PROMISE_CAUGHT"));
  `);
  assert.equal(asyncOutcome, "unsupported");
  assert.deepEqual(asyncHost.printed, []);

  const tryHost = createLoweredRealm();
  const tryOutcome = tryHost.run(`
    Promise.try(() => new Function("return 1")).catch(() => print("TRY_CAUGHT"));
  `);
  assert.equal(tryOutcome, "unsupported");
  assert.deepEqual(tryHost.printed, []);
});

test("unsupported execution inside Promise.allSettled job marks realm unsupported without running handlers", () => {
  const host = createLoweredRealm();
  const setup = host.run(`
    Promise.allSettled([
      Promise.resolve().then(() => new Function("return 1")),
    ]).then(() => print("ALL_SETTLED_RAN"));
  `);
  assert.equal(setup, "none");
  host.drain();
  assert.deepEqual(host.printed, []);
  assert.equal(host.run("1"), "unsupported");
});

test("unsupported execution inside iterator.return() during abrupt completion escapes iteratorClose", () => {
  const host = createLoweredRealm();
  const outcome = host.run(`
    const iterable = {
      [Symbol.iterator]() {
        return {
          next() { return { value: 1, done: false }; },
          return() {
            print("RETURN_CALLED");
            new Function("return 1");
            return { value: undefined, done: true };
          },
        };
      },
    };
    try {
      for (const x of iterable) {
        throw new Error("boom");
      }
    } catch (e) {
      print("OUTER_CAUGHT:" + (e && e.message));
    }
  `);
  assert.equal(outcome, "unsupported");
  assert.deepEqual(host.printed, ["RETURN_CALLED"]);
});
