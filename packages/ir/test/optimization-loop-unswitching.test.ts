import assert from "node:assert/strict";
import test from "node:test";
import {
  naturalLoops,
  verify,
  type FunctionIR,
  type ModuleIR,
} from "@tint/ir/scalar";
import { unswitchLoops } from "../src/optimization/loop-unswitching.ts";
import {
  Builder,
  probe,
  repeat,
  run,
  s,
  slowAdd,
} from "./general-functions.ts";

function unswitched(fn: FunctionIR): {
  readonly fn: FunctionIR;
  readonly count: number;
} {
  const module = (body: FunctionIR): ModuleIR => ({
    functions: [body, slowAdd, probe],
  });
  const before = verify(module(fn));
  assert.ok(before.ok, JSON.stringify(before));
  const result = unswitchLoops(fn, 1_000_000);
  assert.ok(result !== undefined);
  const after = verify(module(result.fn));
  assert.ok(after.ok, JSON.stringify(after));
  return { fn: result.fn, count: result.unswitched };
}

/** Adds 1 to a total for a string parameter and 3 for others, twice an
 * iteration, testing the parameter each time. */
function dispatch(options: {
  readonly writes?: boolean;
  readonly calls?: boolean;
}): FunctionIR {
  const b = new Builder(),
    x = b.slot(),
    total = b.slot("number"),
    constant = (value: number) =>
      b.op({ kind: "constant", id: b.next, value, ...s }),
    add = (value: number) => {
      const left = b.load(total),
        right = constant(value);
      b.store(
        total,
        b.op({ kind: "binary", id: b.next, operator: "+", left, right, ...s }),
      );
    };
  b.store(total, constant(0));
  repeat(b, 6, () => {
    for (let round = 0; round < 2; round++) {
      const text = b.block(),
        other = b.block(),
        join = b.block(),
        value = b.load(x);
      b.branch(
        b.op({ kind: "general-is", id: b.next, value, type: "string", ...s }),
        text,
        other,
      );
      b.at = text;
      add(1);
      b.jump(join);
      b.at = other;
      add(3);
      b.jump(join);
      b.at = join;
    }
    if (options.writes === true) b.literal(x, "text");
    if (options.calls === true) b.call(slowAdd, [x, x]);
  });
  const value = b.load(total),
    result = b.op({ kind: "general-wrap", id: b.next, value, ...s });
  b.blocks[b.at]!.term = { kind: "return", value: result, ...s };
  return b.finish([x]);
}

/** Type tests inside the loops of `fn`. */
function testsInLoops(fn: FunctionIR): number {
  const forest = naturalLoops(fn, 1_000_000);
  assert.ok(forest !== undefined);
  let tests = 0;
  for (const loop of forest.loops)
    for (const id of loop!.body) {
      const block = fn.blocks[id]!,
        term = block.terminator;
      for (const op of block.instructions)
        if (
          op.kind === "general-is" &&
          term.kind === "branch" &&
          term.condition === op.id
        )
          tests++;
    }
  return tests;
}

test("a loop that tells an invariant type becomes one for each outcome", () => {
  const fn = dispatch({}),
    fast = unswitched(fn);
  assert.equal(testsInLoops(fn), 2);
  assert.equal(fast.count, 1);
  assert.equal(naturalLoops(fast.fn, 1_000_000)?.loops.length, 2);
  assert.equal(testsInLoops(fast.fn), 0);
  assert.equal(run(fast.fn, ["text"]).result, 12);
  for (const value of [1, null, undefined, true])
    assert.equal(run(fast.fn, [value]).result, 36);
});

test("loops that write the value or run other code are left alone", () => {
  for (const options of [{ writes: true }, { calls: true }]) {
    const fn = dispatch(options),
      result = unswitched(fn);
    assert.equal(result.count, 0);
    assert.equal(result.fn, fn);
  }
});
