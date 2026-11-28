import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";

const source = `
import test, { test as namedTest, describe, suite, it, before, after, beforeEach, afterEach, mock, skip, todo, only } from "node:test";
import { setImmediate } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
export async function run(): Promise<number> {
  if (test !== namedTest || test !== it || test.describe !== describe || suite !== describe ||
      test.mock !== mock || test.it !== it || test.skip !== skip || test.todo !== todo ||
      test.only !== only || (await import("node:test")).test !== test) return 1;
  const trace: string[] = [];
  let correct = false;
  before(function (root) { assert.equal(root.name, "<root>"); });
  await test("parent", async function (t) {
    assert.equal(this, t);
    t.before(() => trace.push("before"));
    t.after(() => trace.push("after"));
    t.beforeEach(() => trace.push("beforeEach"));
    t.afterEach(() => trace.push("afterEach"));
    t.plan(2);
    const original = { step(value: number): number {return value + 1;} };
    const spy = t.mock.method(original, "step", function (value: number): number {return value * 2;});
    t.assert.strictEqual(original.step(4), 8);
    assert.equal(spy.mock.callCount(), 1);
    assert.deepEqual(spy.mock.calls[0].arguments, [4]);
    assert.equal(spy.mock.calls[0].this, original);
    t.mock.restoreAll();
    assert.equal(original.step(4), 5);
    await t.test("child", async (child) => {
      trace.push("child");
      await Promise.resolve();
      child.diagnostic("child note");
      trace.push("settled");
    });
    correct = !t.signal.aborted;
  });
  if (!correct || trace.join(",") !== "before,beforeEach,child,settled,afterEach,after") return 2;
  const calls: string[] = [];
  suite("suite", () => {
    before(() => calls.push("before"));
    beforeEach(() => calls.push("each"));
    afterEach(() => calls.push("afterEach"));
    after(() => calls.push("after"));
    it("async", (_t, done) => { setImmediate(() => {calls.push("it"); done();}); });
    it.skip("skip", () => {calls.push("wrong");});
    it.todo("todo", () => {calls.push("todo");});
  });
  await test("barrier", () => {});
  if (calls.join(",") !== "before,each,it,afterEach,each,todo,afterEach,after") return 3;
  const tracer = mock.fn((value: number) => value + 1, (value: number) => value - 1, {times: 1});
  if (tracer(8) !== 7 || tracer(8) !== 9 || tracer.mock.callCount() !== 2) return 4;
  mock.reset();
  let expired = false;
  await test.todo("timeout", {timeout:10}, async (t) => {
    t.signal.addEventListener("abort", () => {expired = true;}, {once:true});
    await delay(1000, 0, {signal:t.signal});
  });
  if (!expired) return 5;
  const statuses = [];
  await test("markers and children", (t) => {
    return t.test("marked todo", (child) => {
      child.todo("expected failure");
      throw new Error("known");
    }).then(() => t.test("marked skip", (child) => {
      child.skip("irrelevant");
      statuses.push("skip body");
    }));
  });
  await test("wait for plan", (t) => {
    t.plan(1, { wait: 100 });
    setImmediate(() => {
      statuses.push("plan");
      t.assert.strictEqual(1, 1);
    });
  });
  const controller = new AbortController();
  await test.todo("abort", { signal: controller.signal }, (t) => {
    return new Promise<void>((resolve) => {
      t.signal.addEventListener("abort", () => {
        statuses.push(t.signal.reason.name);
        resolve();
      });
      controller.abort(new Error("stop"));
    });
  });
  if (statuses.join(",") !== "skip body,plan,AbortError") return 6;
  const unawaited: string[] = [];
  await test("unawaited subtests", (t) => {
    unawaited.push("before");
    void t.test("sync child", () => unawaited.push("sync"));
    unawaited.push("after");
    void t.test("async child", async () => {
      await Promise.resolve();
      unawaited.push("async");
    });
  });
  if (unawaited.join(",") !== "before,sync,after,async") return 7;
  after(function (root) { assert.equal(root.name, "<root>"); });
  await test("root cleanup", (t) => {
    if (typeof t.assert.callCount === "function") {
      t.assert.callCount(tracer, 2);
      t.assert.lastCalledWith(tracer, 8);
    }
  });
  return 42;
}
`;

test("runner lifecycle and mock behavior match Node", () => {
  const node = process.env.NODE26 ?? process.execPath;
  const result = spawnSync(
    node,
    [
      "--input-type=module",
      "--test-reporter=tap",
      "-e",
      stripTypeScriptTypes(source) + "\nconsole.log('fixture=' + await run());",
    ],
    {
      encoding: "utf8",
      timeout: 10000,
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /fixture=42/);
  assert.match(result.stdout, /marked todo.*expected failure/);
  assert.match(result.stdout, /marked skip.*irrelevant/);
});

test("native tests share ESM identities and the isolate scheduler", () => {
  const compiled: { general?: readonly string[] } = {};
  verifyHostedFixture(
    source,
    "m2p1-node-test",
    [
      ["node:test", "packages/native-runtime/src/node/test.ts"],
      [
        "node:assert/strict",
        "packages/native-runtime/src/node/assert-strict.ts",
      ],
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
      onGeneralFallback(modules) {
        compiled.general = modules;
      },
    },
  );
  assert.ok(
    compiled.general?.includes("packages/native-runtime/src/node/test.ts"),
  );
});
