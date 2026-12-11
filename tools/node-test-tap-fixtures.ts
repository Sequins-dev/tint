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
