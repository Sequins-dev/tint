import assert from "node:assert/strict";
import test from "node:test";
import { verify, type FunctionIR, type ModuleIR } from "@tint/ir/scalar";
import { splitIntegerSums } from "../src/optimization/integer-sums.ts";
import { Builder, repeat, run, s } from "./general-functions.ts";

const numbers = [
  0,
  -0,
  3,
  -7,
  0.5,
  -2.75,
  2147483647,
  -2147483648,
  2147483648,
  4294967295,
  1e15,
  1e300,
  NaN,
  Infinity,
  -Infinity,
];

function split(fn: FunctionIR): {
  readonly fn: FunctionIR;
  readonly count: number;
} {
  const module = (body: FunctionIR): ModuleIR => ({
    functions: [{ ...body, id: 0 }],
  });
  const before = verify(module(fn));
  assert.ok(before.ok, JSON.stringify(before));
  const result = splitIntegerSums(fn, module(fn), 1_000_000);
  assert.ok(result !== undefined);
  const after = verify(module(result.fn));
  assert.ok(after.ok, JSON.stringify(after));
  return { fn: result.fn, count: result.split };
}

/** `total = start; repeat 9: total = (left operator right) | 0`, where one
 * operand is the total and the other the parameter; returns the total plus
 * the last value the rest of the block kept from before the sum. */
function accumulate(
  operator: "+" | "-",
  totalFirst: boolean,
  start: number,
  wrap: "|" | ">>>" = "|",
): FunctionIR {
  const b = new Builder(),
    x = b.slot("number"),
    total = b.slot("number"),
    kept = b.slot("number"),
    constant = (value: number) =>
      b.op({ kind: "constant", id: b.next, value, ...s }),
    binary = (operator: string, left: number, right: number) =>
      b.op({ kind: "binary", id: b.next, operator, left, right, ...s });
  b.store(total, constant(start));
  b.store(kept, constant(0));
  repeat(b, 9, () => {
    const added = b.load(x),
      before = b.load(total),
      sum = totalFirst
        ? binary(operator, before, added)
        : binary(operator, added, before);
    b.store(total, binary(wrap, sum, constant(0)));
    // Values from ahead of the split are still read behind it.
    b.store(kept, binary("+", before, constant(0.25)));
  });
  const result = binary("+", b.load(total), b.load(kept));
  b.blocks[b.at]!.term = { kind: "return", value: result, ...s };
  return { ...b.finish([x]), returnType: "number" };
}

test("integer totals keep their value whatever number is added", () => {
  for (const operator of ["+", "-"] as const)
    for (const totalFirst of [true, false])
      for (const start of [0, 5, -2147483648, 2147483647]) {
        const fn = accumulate(operator, totalFirst, start),
          fast = split(fn);
        assert.equal(fast.count, 1);
        for (const x of numbers)
          assert.ok(
            Object.is(run(fast.fn, [x]).result, run(fn, [x]).result),
            [operator, totalFirst, start, x].join(" "),
          );
      }
});

test("the new slots that hold integers are recorded as such", () => {
  const fn = accumulate("+", true, 0),
    known = split({ ...fn, integerSlots: [1] }).fn,
    unknown = split(fn).fn;
  // The converted operand and the total; and, when known, the original total slot.
  assert.equal(unknown.integerSlots?.length, 2);
  assert.equal(known.integerSlots?.length, 3);
  for (const slot of known.integerSlots ?? [])
    assert.equal(known.slots[slot], "number");
});

test("sums that are not signed totals of a loop stay as they are", () => {
  assert.equal(split(accumulate("+", true, 0, ">>>")).count, 0);
  // -0 and fractions start as doubles.
  assert.equal(split(accumulate("+", true, -0)).count, 0);
  assert.equal(split(accumulate("+", true, 0.5)).count, 0);
});
