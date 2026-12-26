import assert from "node:assert/strict";
import test from "node:test";
import { naturalLoops, verify, type FunctionIR } from "@tint/ir/scalar";
import { localizeLoopSlots } from "../src/optimization/loop-locals.ts";
import { Builder, repeat, run, slowAdd } from "./general-functions.ts";

/** General slots accessed inside loops. */
function loopSlots(fn: FunctionIR): Set<number> {
  const slots = new Set<number>();
  for (const loop of naturalLoops(fn, 1_000_000)!.loops)
    for (const id of loop.body)
      for (const op of fn.blocks[id]!.instructions)
        if (
          (op.kind === "load" || op.kind === "store") &&
          fn.slots[op.slot] === "general"
        )
          slots.add(op.slot);
  return slots;
}
/** Nested counted loops moving `x` through `y`; `slow` adds a call. */
function nest(slow: boolean): FunctionIR {
  const b = new Builder(),
    x = b.slot(),
    y = b.slot(),
    unused = b.slot();
  b.literal(y, 1);
  b.literal(unused, 2);
  repeat(b, 3, () =>
    repeat(b, 2, () => {
      b.store(y, b.load(x));
      if (slow) b.store(y, b.call(slowAdd, [x, y]));
      b.store(x, b.load(y));
      b.store(unused, b.load(x));
    }),
  );
  const value = b.load(y);
  b.blocks[b.at]!.term = { kind: "return", value, start: 0, end: 0 };
  return b.finish([x]);
}

test("a loop nest that never collects gets slots of its own", () => {
  const fn = nest(false),
    result = localizeLoopSlots(fn, 1_000_000)!;
  assert.equal(result.localized, 1);
  for (const slot of loopSlots(result.fn))
    assert.ok(slot >= fn.slots.length, "shared slot " + slot);
  const checked = verify({ functions: [result.fn, slowAdd] });
  assert.ok(checked.ok, JSON.stringify(checked));
  assert.equal(run(result.fn, [7]).result, 7);
  // Only `y` is read after the nest; the entry copies only `x`.
  const outside = result.fn.blocks
    .slice(fn.blocks.length)
    .map((block) =>
      block.instructions.flatMap((op) => (op.kind === "store" ? op.slot : [])),
    );
  assert.equal(outside.length, 2);
  assert.ok(outside.some((slots) => slots.length === 1 && slots[0] === 1));
});

test("a loop that calls keeps the shared slots", () => {
  const fn = nest(true),
    result = localizeLoopSlots(fn, 1_000_000)!;
  assert.equal(result.localized, 0);
  assert.equal(result.fn, fn);
});

test("an exhausted budget discards the rewrite", () => {
  assert.equal(localizeLoopSlots(nest(false), 1), undefined);
});
