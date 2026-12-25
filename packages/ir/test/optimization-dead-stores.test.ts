import assert from "node:assert/strict";
import test from "node:test";
import {
  verify,
  type Block,
  type FunctionIR,
  type Instruction,
} from "@tint/ir/scalar";
import { removeDeadStores } from "../src/optimization/dead-stores.ts";
import { specializeGeneralLoops } from "../src/optimization/general-loops.ts";
import {
  nestInputs,
  probe,
  randomNests,
  run,
  s,
  slowAdd,
} from "./general-functions.ts";

function stores(fn: FunctionIR, slot?: number): number {
  let count = 0;
  for (const block of fn.blocks)
    for (const op of block.instructions)
      if (op.kind === "store" && (slot === undefined || op.slot === slot))
        count++;
  return count;
}
function numbers(blocks: readonly Block[], slots: number): FunctionIR {
  return {
    id: 0,
    name: "f",
    exported: true,
    parameters: [0],
    slots: Array.from({ length: slots }, () => "number" as const),
    returnType: "number",
    entry: 0,
    blocks,
  };
}
const constant = (id: number, value: number): Instruction => ({
  kind: "constant",
  id,
  value,
  ...s,
});
const store = (slot: number, value: number): Instruction => ({
  kind: "store",
  slot,
  value,
  ...s,
});
const load = (id: number, slot: number): Instruction => ({
  kind: "load",
  id,
  slot,
  ...s,
});

test("a store another store replaces before any read goes", () => {
  const fn = numbers(
    [
      {
        id: 0,
        instructions: [constant(0, 1), store(1, 0)],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 1,
        instructions: [constant(1, 2), store(1, 1), load(2, 1)],
        terminator: { kind: "return", value: 2, ...s },
      },
    ],
    2,
  );
  const result = removeDeadStores(fn, 1000)!;
  assert.equal(result.removed, 1);
  assert.equal(result.fn.blocks[0]!.instructions.length, 1);
  assert.equal(stores(result.fn, 1), 1);
});

test("removing a store's reload kills the store it read", () => {
  const fn = numbers(
    [
      {
        id: 0,
        instructions: [constant(0, 1), store(1, 0)],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 1,
        instructions: [load(1, 1), store(2, 1), load(2, 0)],
        terminator: { kind: "return", value: 2, ...s },
      },
    ],
    3,
  );
  const result = removeDeadStores(fn, 1000)!;
  assert.equal(stores(result.fn), 0);
  assert.equal(result.removed, 3);
});

test("a handler observes every store its block makes", () => {
  const blocks: Block[] = [
    {
      id: 0,
      instructions: [
        constant(0, 1),
        store(1, 0),
        {
          kind: "call",
          id: undefined,
          target: 1,
          arguments: [],
          ...s,
        } as Instruction,
        constant(1, 2),
        store(1, 1),
      ],
      terminator: { kind: "jump", target: 2, ...s },
      exception: { target: 1, slot: 2 },
    },
    {
      id: 1,
      instructions: [load(2, 1)],
      terminator: { kind: "return", value: 2, ...s },
    },
    {
      id: 2,
      instructions: [load(3, 0)],
      terminator: { kind: "return", value: 3, ...s },
    },
  ];
  const fn = numbers(blocks, 3);
  assert.equal(removeDeadStores(fn, 1000)!.fn, fn);
  const { exception, ...plain } = blocks[0]!;
  assert.ok(exception !== undefined);
  const unguarded = numbers([plain, blocks[1]!, blocks[2]!], 3);
  assert.equal(stores(removeDeadStores(unguarded, 1000)!.fn), 0);
});

test("a guarded read replaces its slot on the consequent edge only", () => {
  const read = (alternate: Instruction[], value: number): FunctionIR => ({
    ...numbers(
      [
        {
          id: 0,
          instructions: [constant(0, 1), store(1, 0), load(1, 2)],
          terminator: {
            kind: "record",
            object: 1,
            record: 0,
            field: 0,
            operation: "read",
            slot: 1,
            consequent: 1,
            alternate: 2,
            ...s,
          },
        },
        {
          id: 1,
          instructions: [load(2, 1)],
          terminator: { kind: "return", value: 2, ...s },
        },
        {
          id: 2,
          instructions: alternate,
          terminator: { kind: "return", value, ...s },
        },
      ],
      3,
    ),
    parameters: [0, 2],
    slots: ["number", "number", "reference"],
  });
  const dead = read([load(3, 0)], 3),
    needed = read([load(3, 1)], 3);
  assert.equal(stores(removeDeadStores(dead, 1000)!.fn), 0);
  assert.equal(stores(removeDeadStores(needed, 1000)!.fn), 1);
});

test("random loop nests keep their results, specialized or not", () => {
  const next = randomNests();
  let removed = 0;
  for (let round = 0; round < 400; round++) {
    const fn = next();
    for (const body of [fn, specializeGeneralLoops(fn, 10_000_000)!.fn]) {
      const result = removeDeadStores(body, 10_000_000)!;
      removed += result.removed;
      const checked = verify({ functions: [result.fn, slowAdd, probe] });
      assert.ok(checked.ok, JSON.stringify(checked));
      for (const inputs of nestInputs) {
        const before = run(fn, inputs),
          after = run(result.fn, inputs);
        assert.ok(Object.is(after.result, before.result), "round " + round);
        assert.deepEqual(after.calls, before.calls, "round " + round);
      }
    }
  }
  assert.ok(removed > 400, "removed " + removed);
});

test("an exhausted budget discards the rewrite", () => {
  const fn = randomNests()();
  assert.equal(removeDeadStores(fn, 1), undefined);
});
