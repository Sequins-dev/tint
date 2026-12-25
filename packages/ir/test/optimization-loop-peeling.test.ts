import assert from "node:assert/strict";
import test from "node:test";
import {
  naturalLoops,
  verify,
  type Block,
  type FunctionIR,
  type Instruction,
  type ModuleIR,
  type Terminator,
} from "@tint/ir/scalar";
import { specializeGeneralLoops } from "../src/optimization/general-loops.ts";
import { peelInvariantTests } from "../src/optimization/loop-peeling.ts";
import {
  Builder,
  nestInputs,
  probe,
  randomNests,
  repeat,
  run,
  s,
  slowAdd,
} from "./general-functions.ts";

const moduleOf = (fn: FunctionIR): ModuleIR => ({
  functions: [fn, slowAdd, probe],
});
function peel(fn: FunctionIR): { fn: FunctionIR; peeled: number } {
  const result = peelInvariantTests(fn, moduleOf(fn), 10_000_000);
  assert.ok(result !== undefined);
  const checked = verify(moduleOf(result.fn));
  assert.ok(checked.ok, JSON.stringify(checked));
  return result;
}

test("invariant tests run once, with their exits in place", () => {
  const b = new Builder(),
    x = b.slot(),
    y = b.slot(),
    sum = b.slot("number"),
    out = b.block();
  b.store(sum, b.op({ kind: "constant", id: b.next, value: 0, ...s }));
  repeat(b, 50, () => {
    for (const slot of [x, y]) {
      const next = b.block();
      b.number(slot, next, out);
      b.at = next;
    }
    const total = b.load(sum),
      term = b.unwrap(x);
    b.store(
      sum,
      b.op({
        kind: "binary",
        id: b.next,
        operator: "+",
        left: total,
        right: term,
        ...s,
      }),
    );
  });
  const leave = (): void => {
    const total = b.load(sum),
      value = b.op({ kind: "general-wrap", id: b.next, value: total, ...s });
    b.blocks[b.at]!.term = { kind: "return", value, ...s };
  };
  leave();
  b.at = out;
  leave();
  const fn = b.finish([x, y]),
    fast = peel(fn);
  assert.equal(fast.peeled, 1);
  assert.equal(run(fn, [2, 1]).tests, 100);
  assert.deepEqual(run(fast.fn, [2, 1]), { result: 100, calls: [], tests: 2 });
  assert.equal(run(fast.fn, [2, "s"]).result, 0);
  assert.equal(run(fast.fn, ["s", 2]).result, 0);
});

for (const escapes of [false, true])
  test(
    "random loop nests keep their results" +
      (escapes ? " and early exits" : " and slow calls"),
    () => {
      const next = randomNests(escapes);
      let peeled = 0;
      for (let round = 0; round < 700; round++) {
        const fn = next();
        for (const body of [fn, specializeGeneralLoops(fn, 10_000_000)!.fn]) {
          const fast = peel(body);
          peeled += fast.peeled;
          for (const inputs of nestInputs) {
            const before = run(fn, inputs),
              after = run(fast.fn, inputs);
            assert.ok(Object.is(after.result, before.result), "round " + round);
            assert.deepEqual(after.calls, before.calls, "round " + round);
          }
        }
      }
      assert.ok(peeled > (escapes ? 300 : 0), "peeled " + peeled);
    },
  );

/** A counted loop that checks two fields of record 0 in slot 1 each time,
 * then runs `extra`. */
function fieldLoop(
  extra: (object: number) => {
    ops: Instruction[];
    term?: Partial<Terminator>;
  },
): { fn: FunctionIR; module: ModuleIR } {
  const read = (field: number, slot: number, next: number): Block => ({
    id: next - 1,
    instructions: [{ kind: "load", id: next * 10, slot: 1, ...s }],
    terminator: {
      kind: "record",
      object: next * 10,
      record: 0,
      field,
      operation: "read",
      slot,
      consequent: next,
      alternate: 6,
      ...s,
    },
  });
  const added = extra(100);
  const fn: FunctionIR = {
    id: 0,
    name: "f",
    exported: true,
    parameters: [0, 1],
    slots: ["number", "reference", "number", "number", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...s },
          { kind: "store", slot: 2, value: 0, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 1, slot: 2, ...s },
          { kind: "load", id: 2, slot: 0, ...s },
          {
            kind: "binary",
            id: 3,
            operator: "<",
            left: 1,
            right: 2,
            ...s,
          },
        ],
        terminator: {
          kind: "branch",
          condition: 3,
          consequent: 2,
          alternate: 5,
          ...s,
        },
      },
      read(0, 3, 3),
      read(1, 4, 4),
      {
        id: 4,
        instructions: [
          { kind: "load", id: 4, slot: 3, ...s },
          { kind: "load", id: 5, slot: 4, ...s },
          { kind: "load", id: 6, slot: 2, ...s },
          {
            kind: "binary",
            id: 7,
            operator: "+",
            left: 6,
            right: 4,
            ...s,
          },
          {
            kind: "binary",
            id: 8,
            operator: "+",
            left: 7,
            right: 5,
            ...s,
          },
          { kind: "store", slot: 2, value: 8, ...s },
          { kind: "load", id: 100, slot: 1, ...s },
          ...added.ops,
        ],
        terminator: {
          kind: "jump",
          target: 1,
          ...s,
          ...added.term,
        } as Terminator,
      },
      {
        id: 5,
        instructions: [{ kind: "load", id: 9, slot: 2, ...s }],
        terminator: { kind: "return", value: 9, ...s },
      },
      { id: 6, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };
  const field = { type: "number", offset: 8, mutable: true } as const;
  return {
    fn,
    module: {
      functions: [fn],
      records: [
        {
          id: 0,
          size: 32,
          fields: [field, { ...field, offset: 16 }],
        },
      ],
    } as unknown as ModuleIR,
  };
}
function remainingReads(fn: FunctionIR): number {
  let count = 0;
  const forest = naturalLoops(fn, 1_000_000)!;
  for (const loop of forest.loops)
    for (const id of loop.body)
      if (fn.blocks[id]!.terminator.kind === "record") count++;
  return count;
}

test("checked reads of unwritten fields leave the loop", () => {
  const { fn, module } = fieldLoop(() => ({ ops: [] }));
  const result = peelInvariantTests(fn, module, 1_000_000)!;
  assert.equal(result.peeled, 1);
  assert.equal(remainingReads(result.fn), 0);
});

test("a write to a field keeps its reads in the loop", () => {
  const { fn, module } = fieldLoop(() => ({
    ops: [],
    term: {
      kind: "record",
      object: 100,
      record: 0,
      field: 1,
      operation: "write",
      slot: 2,
      consequent: 1,
      alternate: 6,
    },
  }));
  // Only field 0 is unwritten: one test does not pay for the copy.
  assert.equal(peelInvariantTests(fn, module, 1_000_000)!.peeled, 0);
});

test("a call keeps every checked read in the loop", () => {
  const { fn, module } = fieldLoop(() => ({
    ops: [
      {
        kind: "call",
        id: undefined,
        target: 1,
        arguments: [],
        ...s,
      } as Instruction,
    ],
  }));
  assert.equal(peelInvariantTests(fn, module, 1_000_000)!.peeled, 0);
});
