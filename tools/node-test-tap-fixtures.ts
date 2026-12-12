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
