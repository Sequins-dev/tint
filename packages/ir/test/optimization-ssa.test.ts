import assert from "node:assert/strict";
import test from "node:test";
import { foldSSAConstants } from "../src/optimization/ssa.ts";
import { unboundedWork } from "../src/optimization/budget.ts";
import { verify, type FunctionIR } from "@tint/ir/scalar";
const s = { start: 0, end: 0 };
function diamond(left: number, right: number): FunctionIR {
  return {
    id: 0,
    name: "join",
    exported: true,
    parameters: [0],
    slots: ["boolean", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...s }],
        terminator: {
          kind: "branch",
          condition: 0,
          consequent: 1,
          alternate: 2,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [
          { kind: "constant", id: 1, value: left, ...s },
          { kind: "store", slot: 1, value: 1, ...s },
        ],
        terminator: { kind: "jump", target: 3, ...s },
      },
      {
        id: 2,
        instructions: [
          { kind: "constant", id: 2, value: right, ...s },
          { kind: "store", slot: 1, value: 2, ...s },
        ],
        terminator: { kind: "jump", target: 3, ...s },
      },
      {
        id: 3,
        instructions: [{ kind: "load", id: 3, slot: 1, ...s }],
        terminator: { kind: "return", value: 3, ...s },
      },
    ],
  };
}
test("folds equal constants across a branch join", () => {
  const result = foldSSAConstants(diamond(4, 4), 10000)!;
  assert.ok(result.rewritten > 0);
  assert.deepEqual(verify({ functions: [result.fn] }), { ok: true });
  assert.ok(
    result.fn.blocks[3]!.instructions.some(
      (op) => op.kind === "constant" && op.value === 4,
    ),
  );
});
test("joins preserve differing values and signed zero", () => {
  for (const pair of [
    [4, 5],
    [0, -0],
  ]) {
    const fn = diamond(pair[0]!, pair[1]!);
    const result = foldSSAConstants(fn, 10000)!;
    assert.equal(result.rewritten, 0);
    assert.equal(result.fn, fn);
  }
});
test("incomplete analysis does not publish transient constants", () => {
  assert.equal(foldSSAConstants(diamond(4, 4), 1), undefined);
});
test("unbounded SSA skips settled joins on a later predecessor visit", () => {
  const source = diamond(4, 5);
  const fn: FunctionIR = {
    ...source,
    slots: ["boolean", "number", "number"],
    parameters: [0, 2],
    blocks: [
      source.blocks[0]!,
      {
        ...source.blocks[1]!,
        instructions: [
          { kind: "load", id: 1, slot: 2, ...s },
          { kind: "store", slot: 1, value: 1, ...s },
        ],
      },
      {
        id: 2,
        instructions: [],
        terminator: { kind: "jump", target: 4, ...s },
      },
      source.blocks[3]!,
      { ...source.blocks[2]!, id: 4 },
    ],
  };
  assert.deepEqual(verify({ functions: [fn] }), { ok: true });
  const bounded = foldSSAConstants(fn, 10000)!;
  const unbounded = foldSSAConstants(fn, unboundedWork)!;
  assert.equal(unbounded.fn, bounded.fn);
  assert.equal(unbounded.rewritten, bounded.rewritten);
  assert.equal(bounded.visited - unbounded.visited, 2);
});
test("conditional reachability excludes an untaken incoming value", () => {
  const fn = diamond(4, 5);
  const result = foldSSAConstants(
    {
      ...fn,
      blocks: fn.blocks.map((b) =>
        b.id === 0
          ? {
              ...b,
              instructions: [{ kind: "constant", id: 0, value: true, ...s }],
            }
          : b,
      ),
    },
    10000,
  )!;
  assert.ok(
    result.fn.blocks[3]!.instructions.some(
      (op) => op.kind === "constant" && op.value === 4,
    ),
  );
  assert.deepEqual(verify({ functions: [result.fn] }), { ok: true });
});
import { optimizeModule } from "../src/optimization/index.ts";
test("standard optimization pipeline folds cross-block constants", () => {
  const result = optimizeModule({ functions: [diamond(7, 7)] });
  assert.equal(result.budgetExhausted, false);
  assert.ok(
    result.passes.some((p) => p.pass === "ssa-constants" && p.rewritten > 0),
  );
  assert.deepEqual(verify(result.module), { ok: true });
});
test("an expensive SSA candidate cannot starve the remaining optimization passes", () => {
  const fn: FunctionIR = {
    id: 0,
    name: "large",
    exported: true,
    parameters: [],
    slots: Array(200000).fill("number"),
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 1, ...s },
          { kind: "constant", id: 1, value: 2, ...s },
          { kind: "binary", id: 2, operator: "+", left: 0, right: 1, ...s },
        ],
        terminator: { kind: "return", value: 2, ...s },
      },
    ],
  };
  const blocks = Array.from({ length: 100 }, (_, id) =>
    id === 0
      ? {
          ...fn.blocks[0]!,
          instructions: [
            ...fn.blocks[0]!.instructions,
            { kind: "store" as const, slot: 0, value: 2, ...s },
          ],
          terminator: { kind: "jump" as const, target: 1, ...s },
        }
      : id === 99
        ? {
            id,
            instructions: [{ kind: "load" as const, id: 3, slot: 0, ...s }],
            terminator: { kind: "return" as const, value: 3, ...s },
          }
        : {
            id,
            instructions: [],
            terminator: { kind: "jump" as const, target: id + 1, ...s },
          },
  );
  const result = optimizeModule({ functions: [{ ...fn, blocks }] });
  assert.equal(result.budgetExhausted, false);
  assert.ok(result.passes.some((p) => p.pass === "inline-small-functions"));
  assert.ok(
    result.passes.some(
      (p) => p.pass === "remove-dead-scalars" && p.rewritten > 0,
    ),
  );
});
test("settling a formerly known constant to unknown clears it while empty unknown joins stay untouched", () => {
  // Block 0 branches to b1 (stores constant 10) and b2 (stores unknown param),
  // both jumping to join b3, which then joins with b4 (stores unknown param) at b5.
  const fn: FunctionIR = {
    id: 0,
    name: "settleUnknown",
    exported: true,
    parameters: [0, 1],
    slots: ["boolean", "number", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...s }],
        terminator: {
          kind: "branch",
          condition: 0,
          consequent: 1,
          alternate: 2,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [
          { kind: "constant", id: 1, value: 10, ...s },
          { kind: "store", slot: 2, value: 1, ...s },
        ],
        terminator: { kind: "jump", target: 3, ...s },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 2, slot: 1, ...s },
          { kind: "store", slot: 2, value: 2, ...s },
        ],
        terminator: { kind: "jump", target: 3, ...s },
      },
      {
        id: 3,
        instructions: [{ kind: "load", id: 3, slot: 2, ...s }],
        terminator: { kind: "return", value: 3, ...s },
      },
    ],
  };
  assert.deepEqual(verify({ functions: [fn] }), { ok: true });
  const result = foldSSAConstants(fn, 10000)!;
  assert.equal(result.rewritten, 0);
  assert.equal(result.fn, fn);
});

test("lazy materialization folds parameters, unary and binary ops while adapting untouched predecessor edges and preserving spans", () => {
  // Predecessors b1 and b2 remain untouched (only constants and stores) while
  // join b3 folds one block parameter (slot 1 -> 6), keeps another live (slot 2),
  // and folds unary + binary instructions derived from the folded parameter.
  const fn: FunctionIR = {
    id: 0,
    name: "mixedFold",
    exported: true,
    parameters: [0, 3],
    slots: ["boolean", "number", "number", "number"],
    returnType: "number",
    entry: 0,
    debug: {
      source: "mixed.ts",
      start: 0,
      end: 50,
      variables: [],
      slots: [],
      values: [],
      inlineSites: [
        { callee: "p", source: "mixed.ts", start: 1, end: 2 },
        { callee: "u", source: "mixed.ts", start: 3, end: 4 },
        { callee: "b", source: "mixed.ts", start: 5, end: 6 },
      ],
    },
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, start: 1, end: 2 }],
        terminator: {
          kind: "branch",
          condition: 0,
          consequent: 1,
          alternate: 2,
          start: 3,
          end: 4,
        },
      },
      {
        id: 1,
        instructions: [
          { kind: "constant", id: 1, value: 6, start: 10, end: 11 },
          { kind: "store", slot: 1, value: 1, start: 12, end: 13 },
          { kind: "load", id: 2, slot: 3, start: 14, end: 15 },
          { kind: "store", slot: 2, value: 2, start: 16, end: 17 },
        ],
        terminator: { kind: "jump", target: 3, start: 18, end: 19 },
      },
      {
        id: 2,
        instructions: [
          { kind: "constant", id: 3, value: 6, start: 20, end: 21 },
          { kind: "store", slot: 1, value: 3, start: 22, end: 23 },
          { kind: "constant", id: 4, value: 9, start: 24, end: 25 },
          { kind: "store", slot: 2, value: 4, start: 26, end: 27 },
        ],
        terminator: { kind: "jump", target: 3, start: 28, end: 29 },
      },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 5, slot: 1, start: 30, end: 31 },
          { kind: "load", id: 6, slot: 2, start: 32, end: 33, inline: 0 },
          {
            kind: "unary",
            id: 7,
            operator: "-",
            operand: 5,
            start: 34,
            end: 35,
            inline: 1,
          },
          {
            kind: "binary",
            id: 8,
            operator: "+",
            left: 7,
            right: 5,
            start: 36,
            end: 37,
            inline: 2,
          },
          {
            kind: "binary",
            id: 9,
            operator: "+",
            left: 8,
            right: 6,
            start: 38,
            end: 39,
          },
        ],
        terminator: { kind: "return", value: 9, start: 40, end: 41 },
      },
    ],
  };
  assert.deepEqual(verify({ functions: [fn] }), { ok: true });
  const result = foldSSAConstants(fn, 10000)!;
  assert.equal(result.rewritten, 3);
  assert.deepEqual(verify({ functions: [result.fn] }), { ok: true });
  const join = result.fn.blocks[3]!;
  // Folded parameter constant inherits the join's first remaining instruction's
  // span/inline, while folded unary (-6) and binary (-6 + 6 = 0) keep theirs.
  const foldedParam = join.instructions.find(
    (op) => op.kind === "constant" && op.value === 6,
  );
  const foldedUnary = join.instructions.find(
    (op) => op.kind === "constant" && op.value === -6,
  );
  const foldedBinary = join.instructions.find(
    (op) => op.kind === "constant" && op.value === 0 && 1 / op.value > 0,
  );
  assert.ok(foldedParam !== undefined);
  assert.equal(foldedParam.start, 34);
  assert.equal(foldedParam.end, 35);
  assert.equal(foldedParam.inline, 1);
  assert.ok(foldedUnary !== undefined);
  assert.equal(foldedUnary.start, 34);
  assert.equal(foldedUnary.end, 35);
  assert.equal(foldedUnary.inline, 1);
  assert.ok(foldedBinary !== undefined);
  assert.equal(foldedBinary.start, 36);
  assert.equal(foldedBinary.end, 37);
  assert.equal(foldedBinary.inline, 2);
  // Untouched predecessors must carry only the surviving non-constant edge copy
  // (one store per predecessor; the folded parameter's edge argument is removed).
  for (const predId of [1, 2]) {
    const pred = result.fn.blocks[predId]!;
    const stores = pred.instructions.filter((op) => op.kind === "store");
    assert.equal(stores.length, 1);
  }
});

test("joins equate NaN payloads and distinguish signed zero under lazy materialization", () => {
  const nanFn = diamond(Number.NaN, 0 / 0);
  const nanResult = foldSSAConstants(nanFn, 10000)!;
  assert.equal(nanResult.rewritten, 1);
  assert.deepEqual(verify({ functions: [nanResult.fn] }), { ok: true });
  assert.ok(
    nanResult.fn.blocks[3]!.instructions.some(
      (op) =>
        op.kind === "constant" &&
        typeof op.value === "number" &&
        Number.isNaN(op.value),
    ),
  );
  const negZeroFn = diamond(-0, -0);
  const negZeroResult = foldSSAConstants(negZeroFn, 10000)!;
  assert.equal(negZeroResult.rewritten, 1);
  assert.ok(
    negZeroResult.fn.blocks[3]!.instructions.some(
      (op) =>
        op.kind === "constant" &&
        typeof op.value === "number" &&
        Object.is(op.value, -0),
    ),
  );
});
