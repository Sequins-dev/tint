export const m2p1NodeTestCancellationTapSource = `
import assert from "node:assert/strict";
import { test, describe, it, before } from "node:test";
import { setTimeout } from "node:timers";

export async function run(): Promise<number> {
  test("pass-with-diag", (t) => {
    t.diagnostic("single line");
    t.diagnostic("line1\\nline2");
  });

  test("skip-with-reason", { skip: "not needed" }, () => {});

  test("todo-failing", { todo: "known issue" }, () => {
    throw new Error("todo failure");
  });

  test("multiline-assert", () => {
    assert.strictEqual("a\\nb", "a\\nc");
  });

  test("multiline-error", () => {
    throw new Error("boom\\nnot ok 99 - fake\\n1..1\\nBail out! nope");
  });

  test("timeout-case", { timeout: 20 }, async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });

  const controller = new AbortController();
  test("abort-case", { signal: controller.signal }, async () => {
    setTimeout(() => controller.abort(), 10);
    await new Promise((resolve) => setTimeout(resolve, 200));
  });

  describe("before-fails", () => {
    before(() => {
      throw new Error("before boom");
    });
    it("a", () => {});
    describe("nested", () => {
      it("b", () => {});
    });
  });

  describe("describe-throws", () => {
    it("first", () => {});
    throw new Error("describe body boom");
  });

  return 0;
}
`;

export const m2p1NodeTestRootAfterFailsSource = `
import { test, after } from "node:test";

export async function run(): Promise<number> {
  test("ok-before-root-after", () => {});

  after(() => {
    throw new Error("root after boom\\nnot ok 99 - fake");
  });

  return 0;
}
`;

export const m2p1NodeTestOnlySource = `
import { test, describe, it } from "node:test";

export async function run(): Promise<number> {
  test("a", () => {
    throw new Error("a should be omitted");
  });

  test.only("b", () => {});

  describe("s", () => {
    it("c", () => {
      throw new Error("c should be omitted");
    });
    it.only("d", () => {});
  });

  describe.only("s-all", () => {
    it("s1", () => {});
    it("s2", () => {});
  });

  test("e", { only: true }, async (t) => {
    await t.test("sub1", () => {});
    await t.test("sub2", () => {});
  });

  test("f", { only: true }, async (t) => {
    t.runOnly(true);
    await t.test("sub-omitted", () => {
      throw new Error("sub-omitted should be omitted");
    });
    await t.test("sub-only", { only: true }, () => {});
    t.runOnly(false);
    await t.test("sub-after-false", () => {});
  });

  return 0;
}
`;

export const m2p1NodeTestPlanSource = `
import { test } from "node:test";

export async function run(): Promise<number> {
  test("plan-option-pass", { plan: 2 }, (t) => {
    t.assert.ok(true);
    t.assert.ok(true);
  });

  test("plan-option-fail", { plan: 2 }, (t) => {
    t.assert.ok(true);
  });

  test("plan-method-fail", (t) => {
    t.plan(2);
    t.assert.ok(true);
  });

  test("plan-option-and-method", { plan: 1 }, (t) => {
    t.plan(1);
  });

  return 0;
}
`;

export const m2p1NodeTestOptionValidationSource = `
import assert from "node:assert/strict";
import { test } from "node:test";

export async function run(): Promise<number> {
  assert.throws(
    () => test("bad-plan-type", { plan: "2" as unknown as number }, () => {}),
    { code: "ERR_INVALID_ARG_TYPE" },
  );
  assert.throws(
    () => test("bad-plan-neg", { plan: -1 }, () => {}),
    { code: "ERR_OUT_OF_RANGE" },
  );
  assert.throws(
    () => test("bad-plan-float", { plan: 1.5 }, () => {}),
    { code: "ERR_OUT_OF_RANGE" },
  );
  assert.throws(
    () => test("bad-plan-u32", { plan: 0x100000000 }, () => {}),
    { code: "ERR_OUT_OF_RANGE" },
  );
  assert.throws(
    () => test("bad-ef-empty", { expectFailure: {} }, () => {}),
    { code: "ERR_INVALID_ARG_VALUE" },
  );
  assert.throws(
    () =>
      test(
        "bad-ef-null",
        { expectFailure: null as unknown as boolean },
        () => {},
      ),
    { code: "ERR_INVALID_ARG_TYPE" },
  );

  test("validation-ok", () => {});
  return 0;
}
`;

export const m2p1NodeTestExpectFailurePassSource = `
import { test, it, expectFailure } from "node:test";

export async function run(): Promise<number> {
  test("ef-true", { expectFailure: true }, () => {
    throw new Error("boom");
  });

  test("ef-label", { expectFailure: "known bug" }, () => {
    throw new Error("boom");
  });

  test("ef-obj-label", { expectFailure: { label: "issue #1" } }, () => {
    throw new Error("boom");
  });

  test("ef-match-regex", { expectFailure: { match: /boom/ } }, () => {
    throw new Error("boom");
  });

  test(
    "ef-match-fn",
    {
      expectFailure: {
        match: (err: unknown) => err instanceof Error && err.message === "boom",
      },
    },
    () => {
      throw new Error("boom");
    },
  );

  test("ef-match-class", { expectFailure: { match: TypeError } }, () => {
    throw new TypeError("bad");
  });

  test(
    "ef-match-obj",
    { expectFailure: { match: { code: "ERR_FOO", message: /foo/ } } },
    () => {
      throw Object.assign(new Error("foo bar"), { code: "ERR_FOO" });
    },
  );

  test.expectFailure("ef-method-test", () => {
    throw new Error("boom");
  });

  it.expectFailure("ef-method-it", () => {
    throw new Error("boom");
  });

  expectFailure("ef-named-export", () => {
    throw new Error("boom");
  });

  return 0;
}
`;

export const m2p1NodeTestExpectFailureFailSource = `
import { test, it, describe } from "node:test";

export async function run(): Promise<number> {
  test("ef-passes-true", { expectFailure: true }, () => {});

  test("ef-passes-label", { expectFailure: "known bug" }, () => {});

  test("ef-match-regex-mismatch", { expectFailure: { match: /other/ } }, () => {
    throw new Error("boom");
  });

  test("ef-match-fn-mismatch", { expectFailure: { match: () => false } }, () => {
    throw new Error("boom");
  });

  test(
    "ef-match-class-mismatch",
    { expectFailure: { match: TypeError } },
    () => {
      throw new RangeError("bad");
    },
  );

  test(
    "ef-match-obj-mismatch",
    { expectFailure: { match: { code: "ERR_BAR" } } },
    () => {
      throw Object.assign(new Error("foo bar"), { code: "ERR_FOO" });
    },
  );

  describe.expectFailure("ef-describe-throws", () => {
    it("inner-fail", () => {
      throw new Error("inner");
    });
  });

  return 0;
}
`;

export const m2p1NodeTestContextSurfaceSource = `
import assert from "node:assert/strict";
import test, {
  assert as testAssert,
  describe,
  it,
  before,
  after,
  afterEach,
} from "node:test";

export async function run(): Promise<number> {
  const assertSameRef = test.assert === testAssert;
  assert.strictEqual(test.assert.register, testAssert.register);
  assert.strictEqual(typeof testAssert.register, "function");
  assert.throws(
    () => testAssert.register(123 as unknown as string, () => {}),
    { code: "ERR_INVALID_ARG_TYPE" },
  );
  assert.throws(
    () => testAssert.register("bad", "not-fn" as unknown as () => void),
    { code: "ERR_INVALID_ARG_TYPE" },
  );
  testAssert.register("isPositive", (value: number) => {
    assert.ok(value > 0, "expected positive");
    return value * 2;
  });

  const hookLog: string[] = [];

  describe("outer", (sc) => {
    assert.strictEqual(sc.name, "outer");
    assert.strictEqual(sc.fullName, "outer");
    assert.ok(sc.signal instanceof AbortSignal);
    assert.ok(
      sc.filePath === undefined ||
        (typeof sc.filePath === "string" && sc.filePath.length > 0),
    );
    // SuiteContext must not expose TestContext-only members.
    for (const forbidden of [
      "test",
      "plan",
      "assert",
      "mock",
      "waitFor",
      "runOnly",
      "skip",
      "todo",
      "before",
      "after",
      "beforeEach",
      "afterEach",
      "error",
    ]) {
      assert.strictEqual(
        Reflect.get(sc, forbidden),
        undefined,
        "SuiteContext should not expose " + forbidden,
      );
    }
    if (typeof sc.diagnostic === "function") {
      sc.diagnostic(
        "suite-meta:" +
          String(Reflect.get(sc, "attempt")) +
          ":" +
          String(Reflect.get(sc, "passed")) +
          ":" +
          typeof sc.filePath +
          ":assertSame=" +
          String(assertSameRef),
      );
    }

    before((bc) => {
      assert.strictEqual(bc.name, "outer");
      assert.strictEqual(bc.fullName, "outer");
      assert.strictEqual(Reflect.get(bc, "test"), undefined);
      hookLog.push("before:" + bc.fullName);
    });

    afterEach((t) => {
      const err = t.error as
        | { code?: unknown; failureType?: unknown; message?: unknown }
        | null;
      hookLog.push(
        "afterEach:" +
          t.fullName +
          ":passed=" +
          String(t.passed) +
          ":err=" +
          (err === null
            ? "null"
            : String(err.code) + ":" + String(err.failureType) + ":" + String(err.message)),
      );
    });

    after((ac) => {
      assert.strictEqual(ac.name, "outer");
      assert.strictEqual(ac.fullName, "outer");
      assert.strictEqual(Reflect.get(ac, "test"), undefined);
      if (typeof ac.diagnostic === "function") {
        ac.diagnostic("hooks:" + hookLog.join("|"));
      }
    });

    it("passing-test", async (t) => {
      assert.strictEqual(t.name, "passing-test");
      assert.strictEqual(t.fullName, "outer > passing-test");
      assert.strictEqual(t.filePath, sc.filePath);
      assert.strictEqual(t.attempt, 0);
      assert.strictEqual(t.passed, false);
      assert.strictEqual(t.error, null);
      t.after((at) => {
        assert.strictEqual(at.passed, true);
        assert.strictEqual(at.error, null);
        hookLog.push("t.after:" + at.name + ":passed=" + String(at.passed));
      });
      await t.test("nested-sub", (st) => {
        assert.strictEqual(st.name, "nested-sub");
        assert.strictEqual(st.fullName, "outer > passing-test > nested-sub");
        assert.strictEqual(st.filePath, t.filePath);
        assert.strictEqual(st.attempt, 0);
        assert.strictEqual(st.passed, false);
        assert.strictEqual(st.error, null);
      });
    });

    it("failing-test", (t) => {
      t.after((at) => {
        assert.strictEqual(at.passed, false);
        assert.ok(at.error instanceof Error);
        assert.strictEqual(Reflect.get(at.error, "code"), "ERR_TEST_FAILURE");
        assert.strictEqual(
          Reflect.get(at.error, "failureType"),
          "testCodeFailure",
        );
        hookLog.push("t.after:" + at.name + ":passed=" + String(at.passed));
      });
      throw new Error("boom-fail");
    });

    describe("inner", (isc) => {
      assert.strictEqual(isc.name, "inner");
      assert.strictEqual(isc.fullName, "outer > inner");
      assert.strictEqual(isc.filePath, sc.filePath);
      it("deep", (t) => {
        assert.strictEqual(t.fullName, "outer > inner > deep");
      });
    });
  });

  test("waitfor-and-custom-assert", { plan: 1 }, async (t) => {
    assert.strictEqual(t.fullName, "waitfor-and-custom-assert");
    const customFn = Reflect.get(t.assert, "isPositive") as (
      n: number,
    ) => number;
    assert.strictEqual(customFn(21), 42);

    assert.strictEqual(await t.waitFor(() => 42), 42);
    assert.strictEqual(await t.waitFor(() => false), false);

    let syncTries = 0;
    const syncRes = await t.waitFor(
      () => {
        syncTries++;
        if (syncTries < 3) throw new Error("sync-retry-" + syncTries);
        return "ok-" + syncTries;
      },
      { interval: 5, timeout: 500 },
    );
    assert.strictEqual(syncRes, "ok-3");

    let asyncTries = 0;
    const asyncRes = await t.waitFor(
      async () => {
        asyncTries++;
        if (asyncTries < 2) throw new Error("async-retry");
        return "async-ok";
      },
      { interval: 5, timeout: 500 },
    );
    assert.strictEqual(asyncRes, "async-ok");

    await assert.rejects(
      () =>
        t.waitFor(
          () => {
            throw new Error("still-failing");
          },
          { interval: 5, timeout: 25 },
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.strictEqual(err.message, "waitFor() timed out");
        const cause = Reflect.get(err, "cause");
        assert.ok(cause instanceof Error);
        assert.strictEqual(cause.message, "still-failing");
        return true;
      },
    );

    assert.throws(
      () => t.waitFor("bad" as unknown as () => unknown),
      { code: "ERR_INVALID_ARG_TYPE" },
    );
    assert.throws(
      () =>
        t.waitFor(
          () => 1,
          "bad" as unknown as { interval?: number; timeout?: number },
        ),
      { code: "ERR_INVALID_ARG_TYPE" },
    );
    assert.throws(
      () => t.waitFor(() => 1, { interval: "5" as unknown as number }),
      { code: "ERR_INVALID_ARG_TYPE" },
    );
    assert.throws(
      () => t.waitFor(() => 1, { interval: -1 }),
      { code: "ERR_OUT_OF_RANGE" },
    );
    assert.throws(
      () => t.waitFor(() => 1, { timeout: "5" as unknown as number }),
      { code: "ERR_INVALID_ARG_TYPE" },
    );
    assert.throws(
      () => t.waitFor(() => 1, { timeout: -1 }),
      { code: "ERR_OUT_OF_RANGE" },
    );
  });

  return 0;
}
`;

export const m2p1NodeTestMockSurfaceSource = `
import assert from "node:assert/strict";
import { test } from "node:test";

export async function run(): Promise<number> {
  test("mock-getter-setter", (t) => {
    const obj = {
      _v: 10,
      get val(): number {
        return this._v;
      },
      set val(x: number) {
        this._v = x;
      },
    };

    const g = t.mock.getter(obj, "val", function (this: typeof obj) {
      return this._v * 2;
    });
    assert.strictEqual(obj.val, 20);
    assert.strictEqual(g.mock.callCount(), 1);
    assert.strictEqual(g.mock.calls[0]?.result, 20);
    assert.strictEqual(g.mock.calls[0]?.this, obj);
    // Setter must still work while getter is mocked.
    obj.val = 15;
    assert.strictEqual(obj._v, 15);
    assert.strictEqual(obj.val, 30);
    g.mock.restore();
    assert.strictEqual(obj.val, 15);

    const s = t.mock.setter(obj, "val", function (this: typeof obj, x: number) {
      this._v = x + 100;
    });
    obj.val = 5;
    assert.strictEqual(obj._v, 105);
    assert.strictEqual(s.mock.callCount(), 1);
    assert.deepStrictEqual(s.mock.calls[0]?.arguments, [5]);
    s.mock.restore();
    obj.val = 7;
    assert.strictEqual(obj._v, 7);

    // mock.method with { getter: true, times: 1 }
    const gm = t.mock.method(
      obj,
      "val",
      () => 999,
      { getter: true, times: 1 },
    );
    assert.strictEqual(obj.val, 999);
    assert.strictEqual(obj.val, 7);
    assert.strictEqual(gm.mock.callCount(), 1);

    // mock.method with { setter: true } spy mode
    const sm = t.mock.method(obj, "val", { setter: true });
    obj.val = 12;
    assert.strictEqual(obj._v, 12);
    assert.strictEqual(sm.mock.callCount(), 1);
    assert.deepStrictEqual(sm.mock.calls[0]?.arguments, [12]);
    sm.mock.restore();

    // mock.getter spy mode and { times: 1 }
    const gSpy = t.mock.getter(obj, "val", { times: 1 });
    assert.strictEqual(obj.val, 12);
    assert.strictEqual(obj.val, 12);
    assert.strictEqual(gSpy.mock.callCount(), 1);

    // Prototype accessor mock and restore
    class Base {
      _x = 3;
      get x(): number {
        return this._x;
      }
      set x(v: number) {
        this._x = v;
      }
    }
    const inst = new Base();
    const pg = t.mock.getter(inst, "x", () => 77);
    assert.strictEqual(inst.x, 77);
    pg.mock.restore();
    assert.strictEqual(inst.x, 3);

    // Invalid combinations
    assert.throws(
      () =>
        t.mock.method(
          obj,
          "val",
          (() => 1) as unknown as () => number,
          { getter: true, setter: true } as unknown as { getter: true },
        ),
      { code: "ERR_INVALID_ARG_VALUE" },
    );
    const plain = { d: 1 };
    assert.throws(
      () => t.mock.getter(plain, "d", () => 2),
      { code: "ERR_INVALID_ARG_VALUE" },
    );
  });

  test("mock-property", (t) => {
    const target = { a: 1, b: 2 };
    const pm = t.mock.property(target, "a", 42);
    assert.strictEqual(target.a, 42);
    target.a = 99;
    assert.strictEqual(target.a, 99);
    assert.strictEqual(pm.mock.accessCount(), 3);
    assert.deepStrictEqual(
      pm.mock.accesses.map((entry) => [entry.type, entry.value]),
      [
        ["get", 42],
        ["set", 99],
        ["get", 99],
      ],
    );
    assert.ok(pm.mock.accesses[0]?.stack instanceof Error);

    pm.mock.mockImplementation(100);
    assert.strictEqual(target.a, 100);
    pm.mock.mockImplementationOnce(200);
    assert.strictEqual(target.a, 200);
    assert.strictEqual(target.a, 100);
    pm.mock.resetAccesses();
    assert.strictEqual(pm.mock.accessCount(), 0);
    pm.mock.restore();
    assert.strictEqual(target.a, 1);
    const restoredDesc = Object.getOwnPropertyDescriptor(target, "a");
    assert.strictEqual(restoredDesc?.value, 1);
    assert.strictEqual(restoredDesc?.writable, true);

    // 2-arg spy mode preserves current value
    const spyTarget = { k: "orig" };
    const pmSpy = t.mock.property(spyTarget, "k");
    assert.strictEqual(spyTarget.k, "orig");
    assert.strictEqual(pmSpy.mock.accessCount(), 1);
    pmSpy.mock.restore();

    // Inherited-only property throws ERR_INVALID_ARG_VALUE (own property required)
    const proto = { inherited: "base" };
    const child = Object.create(proto) as { inherited: string };
    assert.throws(() => t.mock.property(child, "inherited", "override"), {
      code: "ERR_INVALID_ARG_VALUE",
    });

    // restoreAll restores property mocks too
    const allTarget = { p: 1 };
    t.mock.property(allTarget, "p", 2);
    assert.strictEqual(allTarget.p, 2);
    t.mock.restoreAll();
    assert.strictEqual(allTarget.p, 1);

    // Non-existent property throws ERR_INVALID_ARG_VALUE
    assert.throws(
      () => t.mock.property({} as { missing: number }, "missing", 1),
      { code: "ERR_INVALID_ARG_VALUE" },
    );

    // Non-configurable property throws TypeError
    const ncTarget: { nc?: number } = {};
    Object.defineProperty(ncTarget, "nc", {
      value: 1,
      configurable: false,
      writable: true,
    });
    assert.throws(() => t.mock.property(ncTarget, "nc", 2), TypeError);
  });

  test("mock-timers-surface", (t) => {
    let mode = "unknown";
    try {
      const timers = t.mock.timers;
      assert.ok(timers !== undefined && typeof timers === "object");
      mode = "object";
    } catch (err) {
      assert.ok(err instanceof Error);
      assert.strictEqual(
        Reflect.get(err, "code"),
        "ERR_METHOD_NOT_IMPLEMENTED",
      );
      mode = "not-implemented";
    }
    t.diagnostic("timers-mode:" + mode);
  });

  return 0;
}
`;
