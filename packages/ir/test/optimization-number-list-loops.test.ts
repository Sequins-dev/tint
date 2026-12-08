import assert from "node:assert/strict";
import { test } from "node:test";
import {
  blockSuccessors,
  naturalLoops,
  verify,
  type FunctionIR,
  type Instruction,
  type ModuleIR,
} from "@tint/ir/scalar";
import { hoistNumberListLoops } from "@tint/ir/optimization";

const span = { start: 0, end: 0 };

function numberListModule(options: {
  readonly mutateInLoop?: boolean;
  readonly readAfterStep?: boolean;
}): ModuleIR {
  const records = [
    {
      byteLength: 40,
      fields: [
        { offset: 16, type: "number" as const, mutable: true },
        { offset: 24, type: "optional-reference" as const, mutable: true },
        { offset: 32, type: "optional-reference" as const, mutable: true },
      ],
    },
  ];
  const lengthFn: FunctionIR = {
    id: 0,
    name: "lengthNumberList",
    exported: false,
    parameters: [0],
    slots: ["reference", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 0,
          record: 0,
          field: 0,
          operation: "read",
          slot: 1,
          consequent: 1,
          alternate: 2,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "load", id: 1, slot: 1, ...span }],
        terminator: { kind: "return", value: 1, ...span },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
    ],
  };
  const readFn: FunctionIR = {
    id: 1,
    name: "readNumberList",
    exported: false,
    parameters: [0, 1],
    slots: [
      "reference",
      "number",
      "optional-reference",
      "optional-reference",
      "number",
      "optional-number",
    ],
    returnType: "optional-number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 0,
          record: 0,
          field: 2,
          operation: "read",
          slot: 2,
          consequent: 1,
          alternate: 8,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "load", id: 1, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 1,
          record: 0,
          field: 1,
          operation: "read",
          slot: 3,
          consequent: 2,
          alternate: 8,
          ...span,
        },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 2, slot: 2, ...span },
          { kind: "reference-none", id: 3, ...span },
          {
            kind: "binary",
            id: 4,
            operator: "===",
            left: 2,
            right: 3,
            ...span,
          },
        ],
        terminator: {
          kind: "branch",
          condition: 4,
          consequent: 3,
          alternate: 7,
          ...span,
        },
      },
      {
        id: 3,
        instructions: [{ kind: "load", id: 5, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 5,
          record: 0,
          field: 0,
          operation: "read",
          slot: 4,
          consequent: 4,
          alternate: 8,
          ...span,
        },
      },
      {
        id: 4,
        instructions: [
          { kind: "load", id: 6, slot: 1, ...span },
          { kind: "load", id: 7, slot: 4, ...span },
          { kind: "binary", id: 8, operator: "<", left: 6, right: 7, ...span },
        ],
        terminator: {
          kind: "branch",
          condition: 8,
          consequent: 5,
          alternate: 7,
          ...span,
        },
      },
      {
        id: 5,
        instructions: [
          { kind: "load", id: 9, slot: 3, ...span },
          { kind: "reference-none", id: 10, ...span },
          {
            kind: "binary",
            id: 11,
            operator: "!==",
            left: 9,
            right: 10,
            ...span,
          },
        ],
        terminator: {
          kind: "branch",
          condition: 11,
          consequent: 6,
          alternate: 7,
          ...span,
        },
      },
      {
        id: 6,
        instructions: [
          { kind: "load", id: 12, slot: 3, ...span },
          {
            kind: "reference-value",
            id: 13,
            value: 12,
            type: "Float64Array",
            ...span,
          },
          { kind: "load", id: 14, slot: 1, ...span },
          { kind: "array-read", id: 15, array: 13, index: 14, ...span },
        ],
        terminator: { kind: "return", value: 15, ...span },
      },
      {
        id: 7,
        instructions: [{ kind: "undefined", id: 16, ...span }],
        terminator: { kind: "return", value: 16, ...span },
      },
      { id: 8, instructions: [], terminator: { kind: "trap", ...span } },
    ],
  };
  const mutateFn: FunctionIR = {
    id: 2,
    name: "mutateNumberList",
    exported: false,
    parameters: [0],
    slots: ["reference", "number"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...span },
          { kind: "store", slot: 1, value: 0, ...span },
          { kind: "load", id: 1, slot: 0, ...span },
        ],
        terminator: {
          kind: "record",
          object: 1,
          record: 0,
          field: 0,
          operation: "write",
          slot: 1,
          consequent: 1,
          alternate: 2,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...span },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
    ],
  };

  // sum(list): for (let i = 0; i < uint32(lengthNumberList(list)); i++) sum += readNumberList(list, i) ?? 0
  const bodyInstructions: FunctionIR["blocks"][number]["instructions"] =
    options.readAfterStep === true
      ? [
          { kind: "load", id: 10, slot: 1, ...span },
          { kind: "constant", id: 11, value: 1, ...span },
          {
            kind: "binary",
            id: 12,
            operator: "+",
            left: 10,
            right: 11,
            ...span,
          },
          { kind: "store", slot: 1, value: 12, ...span },
          { kind: "load", id: 13, slot: 0, ...span },
          { kind: "load", id: 14, slot: 1, ...span },
          { kind: "call", id: 15, target: 1, arguments: [13, 14], ...span },
          { kind: "constant", id: 16, value: 0, ...span },
          {
            kind: "optional-value-or",
            id: 17,
            value: 15,
            fallback: 16,
            ...span,
          },
          { kind: "load", id: 18, slot: 2, ...span },
          {
            kind: "binary",
            id: 19,
            operator: "+",
            left: 18,
            right: 17,
            ...span,
          },
          { kind: "store", slot: 2, value: 19, ...span },
        ]
      : [
          { kind: "load", id: 10, slot: 0, ...span },
          { kind: "load", id: 11, slot: 1, ...span },
          { kind: "call", id: 12, target: 1, arguments: [10, 11], ...span },
          ...(options.mutateInLoop === true
            ? [
                {
                  kind: "call" as const,
                  id: undefined,
                  target: 2,
                  arguments: [10],
                  ...span,
                },
              ]
            : []),
          { kind: "constant", id: 13, value: 0, ...span },
          {
            kind: "optional-value-or",
            id: 14,
            value: 12,
            fallback: 13,
            ...span,
          },
          { kind: "load", id: 15, slot: 2, ...span },
          {
            kind: "binary",
            id: 16,
            operator: "+",
            left: 15,
            right: 14,
            ...span,
          },
          { kind: "store", slot: 2, value: 16, ...span },
          { kind: "constant", id: 17, value: 1, ...span },
          {
            kind: "binary",
            id: 18,
            operator: "+",
            left: 11,
            right: 17,
            ...span,
          },
          { kind: "store", slot: 1, value: 18, ...span },
        ];

  const sumFn: FunctionIR = {
    id: 3,
    name: "sum",
    exported: true,
    parameters: [0],
    slots: ["reference", "number", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...span },
          { kind: "store", slot: 1, value: 0, ...span },
          { kind: "store", slot: 2, value: 0, ...span },
        ],
        terminator: { kind: "jump", target: 1, ...span },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 1, slot: 0, ...span },
          { kind: "call", id: 2, target: 0, arguments: [1], ...span },
          { kind: "unary", id: 3, operator: "uint32", operand: 2, ...span },
          { kind: "load", id: 4, slot: 1, ...span },
          { kind: "binary", id: 5, operator: "<", left: 4, right: 3, ...span },
        ],
        terminator: {
          kind: "branch",
          condition: 5,
          consequent: 2,
          alternate: 3,
          ...span,
        },
      },
      {
        id: 2,
        instructions: bodyInstructions,
        terminator: { kind: "jump", target: 1, ...span },
      },
      {
        id: 3,
        instructions: [{ kind: "load", id: 20, slot: 2, ...span }],
        terminator: { kind: "return", value: 20, ...span },
      },
    ],
  };

  return { records, functions: [lengthFn, readFn, mutateFn, sumFn] };
}

test("hoistNumberListLoops versions read-only counted NumberList loops with unchecked Float64Array reads", () => {
  const module = numberListModule({});
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const result = hoistNumberListLoops(module, 1000000);
  assert.ok(result);
  assert.equal(result.rewritten, 1);
  assert.ok(verify(result.module).ok, JSON.stringify(verify(result.module)));
  const sumFn = result.module.functions[3]!;
  const ops = sumFn.blocks.flatMap((b) => b.instructions.map((op) => op.kind));
  assert.ok(ops.includes("array-element"));
  // The hot loop header no longer calls lengthNumberList (only the cold copy keeps it).
  const headerCalls = sumFn.blocks[1]!.instructions.filter(
    (op) => op.kind === "call",
  );
  assert.equal(headerCalls.length, 0);
});

test("hoistNumberListLoops declines loops that may mutate the NumberList header or read after stepping", () => {
  for (const options of [{ mutateInLoop: true }, { readAfterStep: true }]) {
    const module = numberListModule(options);
    assert.ok(verify(module).ok, JSON.stringify(verify(module)));
    const result = hoistNumberListLoops(module, 1000000);
    assert.ok(result);
    assert.equal(result.rewritten, 0);
  }
});

/** Builds a multi-list loop module reading `listCount` NumberList parameters
 * (2 or 3) indexed by the same counter bounded by param 0's length. */
function multiNumberListModule(options: {
  readonly listCount: 2 | 3;
  readonly mutateSecond?: boolean;
  readonly overwriteSecondSlot?: boolean;
  readonly secondReadAfterStep?: boolean;
}): ModuleIR {
  const base = numberListModule({});
  const [lengthFn, readFn, mutateFn] = base.functions;
  // Slots: 0..listCount-1 are lists, listCount is i, listCount+1 is sum.
  const iSlot = options.listCount;
  const sumSlot = options.listCount + 1;
  const slots: ("reference" | "number")[] = [];
  const parameters: number[] = [];
  for (let k = 0; k < options.listCount; k++) {
    slots.push("reference");
    parameters.push(k);
  }
  slots.push("number", "number");
  let nextId = 10;
  const body: Instruction[] = [];
  const readSumIds: number[] = [];
  const emitRead = (listSlot: number): number => {
    const listId = nextId++,
      idxId = nextId++,
      callId = nextId++,
      zeroId = nextId++,
      valId = nextId++;
    body.push(
      { kind: "load", id: listId, slot: listSlot, ...span },
      { kind: "load", id: idxId, slot: iSlot, ...span },
      {
        kind: "call",
        id: callId,
        target: 1,
        arguments: [listId, idxId],
        ...span,
      },
      { kind: "constant", id: zeroId, value: 0, ...span },
      {
        kind: "optional-value-or",
        id: valId,
        value: callId,
        fallback: zeroId,
        ...span,
      },
    );
    return valId;
  };
  readSumIds.push(emitRead(0));
  if (options.secondReadAfterStep !== true) {
    for (let k = 1; k < options.listCount; k++) readSumIds.push(emitRead(k));
  }
  if (options.mutateSecond === true) {
    const list1 = nextId++;
    body.push(
      { kind: "load", id: list1, slot: 1, ...span },
      { kind: "call", id: undefined, target: 2, arguments: [list1], ...span },
    );
  }
  if (options.overwriteSecondSlot === true) {
    const list0 = nextId++;
    body.push(
      { kind: "load", id: list0, slot: 0, ...span },
      { kind: "store", slot: 1, value: list0, ...span },
    );
  }
  const idxBeforeStep = nextId++,
    oneId = nextId++,
    nextIdx = nextId++;
  body.push(
    { kind: "load", id: idxBeforeStep, slot: iSlot, ...span },
    { kind: "constant", id: oneId, value: 1, ...span },
    {
      kind: "binary",
      id: nextIdx,
      operator: "+",
      left: idxBeforeStep,
      right: oneId,
      ...span,
    },
    { kind: "store", slot: iSlot, value: nextIdx, ...span },
  );
  if (options.secondReadAfterStep === true) {
    for (let k = 1; k < options.listCount; k++) readSumIds.push(emitRead(k));
  }
  let acc = nextId++;
  body.push({ kind: "load", id: acc, slot: sumSlot, ...span });
  for (const valId of readSumIds) {
    const added = nextId++;
    body.push({
      kind: "binary",
      id: added,
      operator: "+",
      left: acc,
      right: valId,
      ...span,
    });
    acc = added;
  }
  body.push({ kind: "store", slot: sumSlot, value: acc, ...span });

  const fn: FunctionIR = {
    id: 3,
    name: "multiSum",
    exported: true,
    parameters,
    slots,
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...span },
          { kind: "store", slot: iSlot, value: 0, ...span },
          { kind: "store", slot: sumSlot, value: 0, ...span },
        ],
        terminator: { kind: "jump", target: 1, ...span },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 1, slot: 0, ...span },
          { kind: "call", id: 2, target: 0, arguments: [1], ...span },
          { kind: "unary", id: 3, operator: "uint32", operand: 2, ...span },
          { kind: "load", id: 4, slot: iSlot, ...span },
          { kind: "binary", id: 5, operator: "<", left: 4, right: 3, ...span },
        ],
        terminator: {
          kind: "branch",
          condition: 5,
          consequent: 2,
          alternate: 3,
          ...span,
        },
      },
      {
        id: 2,
        instructions: body,
        terminator: { kind: "jump", target: 1, ...span },
      },
      {
        id: 3,
        instructions: [{ kind: "load", id: nextId++, slot: sumSlot, ...span }],
        terminator: { kind: "return", value: nextId - 1, ...span },
      },
    ],
  };
  return {
    records: base.records ?? [],
    functions: [lengthFn!, readFn!, mutateFn!, fn],
  };
}

test("hoistNumberListLoops hoists two-list and three-list dense reads into unchecked array-element loads", () => {
  for (const listCount of [2, 3] as const) {
    const module = multiNumberListModule({ listCount });
    assert.ok(verify(module).ok, JSON.stringify(verify(module)));
    const result = hoistNumberListLoops(module, 1000000);
    assert.ok(result);
    assert.equal(result.rewritten, listCount);
    assert.ok(verify(result.module).ok, JSON.stringify(verify(result.module)));
    const fn = result.module.functions[3]!;
    const hotBody = fn.blocks[2]!;
    const elementReads = hotBody.instructions.filter(
      (op) => op.kind === "array-element",
    );
    const bodyCalls = hotBody.instructions.filter((op) => op.kind === "call");
    assert.equal(
      elementReads.length,
      listCount,
      `expected ${listCount} unchecked array-element reads in hot body`,
    );
    assert.equal(
      bodyCalls.length,
      0,
      "hot body should have no readNumberList calls",
    );
    // Cold copy preserves the checked calls for shorter/holey secondary lists.
    const coldCalls = fn.blocks
      .slice(4)
      .flatMap((b) => b.instructions)
      .filter((op) => op.kind === "call" && op.target === 1);
    assert.equal(coldCalls.length, listCount);
  }
});

test("hoistNumberListLoops excludes mutated, overwritten, or post-step secondary lists safely", () => {
  // Mutating a NumberList header inside the loop disqualifies hoisting completely.
  const mutated = multiNumberListModule({ listCount: 2, mutateSecond: true });
  assert.ok(verify(mutated).ok, JSON.stringify(verify(mutated)));
  const mutatedRes = hoistNumberListLoops(mutated, 1000000);
  assert.ok(mutatedRes);
  assert.equal(mutatedRes.rewritten, 0);

  // Overwriting the secondary slot or reading it after the counter step keeps
  // the secondary read checked while still hoisting the primary list.
  for (const opts of [
    { listCount: 2 as const, overwriteSecondSlot: true },
    { listCount: 2 as const, secondReadAfterStep: true },
  ]) {
    const module = multiNumberListModule(opts);
    assert.ok(verify(module).ok, JSON.stringify(verify(module)));
    const result = hoistNumberListLoops(module, 1000000);
    assert.ok(result);
    assert.equal(result.rewritten, 1);
    assert.ok(verify(result.module).ok, JSON.stringify(verify(result.module)));
    const hotBody = result.module.functions[3]!.blocks[2]!;
    assert.equal(
      hotBody.instructions.filter((op) => op.kind === "array-element").length,
      1,
    );
    assert.equal(
      hotBody.instructions.filter((op) => op.kind === "call" && op.target === 1)
        .length,
      1,
    );
  }
});

test("naturalLoops handles sparse/reordered IDs, duplicate targets with exception edges, loopless bodies, irreducible cycles, and exact budgets", () => {
  // 1. Loopless dense body with exception edge (returns empty forest before predecessor map).
  const loopless: FunctionIR = {
    id: 0,
    name: "loopless",
    exported: true,
    parameters: [0],
    slots: ["boolean", "reference"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        exception: { target: 2, slot: 1 },
        terminator: {
          kind: "branch",
          condition: 0,
          consequent: 1,
          alternate: 1,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...span },
      },
      {
        id: 2,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...span },
      },
    ],
  };
  const looplessFull = naturalLoops(loopless, 1000);
  assert.ok(looplessFull);
  assert.deepEqual(looplessFull.loops, []);
  for (let b = 0; b < looplessFull.visited; b++)
    assert.equal(naturalLoops(loopless, b), undefined);
  assert.deepEqual(naturalLoops(loopless, looplessFull.visited), looplessFull);

  // 2. Sparse & reordered block IDs with self-loop, unreachable block, and
  // duplicate normal targets + exception edge back to header.
  const sparse: FunctionIR = {
    id: 1,
    name: "sparse_and_dup_edges",
    exported: true,
    parameters: [0],
    slots: ["boolean", "number", "reference"],
    returnType: "void",
    entry: 10,
    blocks: [
      {
        id: 25,
        instructions: [
          { kind: "load", id: 1, slot: 0, ...span },
          { kind: "constant", id: 2, value: 1, ...span },
          { kind: "store", slot: 1, value: 2, ...span },
        ],
        exception: { target: 3, slot: 2 },
        terminator: {
          kind: "branch",
          condition: 1,
          consequent: 3,
          alternate: 3,
          ...span,
        },
      },
      {
        id: 10,
        instructions: [],
        terminator: { kind: "jump", target: 3, ...span },
      },
      {
        id: 3,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        terminator: {
          kind: "branch",
          condition: 0,
          consequent: 25,
          alternate: 40,
          ...span,
        },
      },
      {
        id: 40,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...span },
      },
      {
        id: 99,
        instructions: [],
        terminator: { kind: "jump", target: 99, ...span },
      },
    ],
  };
  // Verify blockSuccessors keeps normal edges (including duplicates) before exception edge.
  assert.deepEqual(blockSuccessors(sparse.blocks[0]!), [3, 3, 3]);
  const sparseFull = naturalLoops(sparse, 1000);
  assert.ok(sparseFull);
  assert.equal(sparseFull.loops.length, 1);
  const loop = sparseFull.loops[0]!;
  assert.equal(loop.header, 3);
  assert.deepEqual(
    [...loop.body].sort((a, b) => a - b),
    [3, 25],
  );
  // Two duplicate normal back-edges + one exception back-edge from block 25 to header 3.
  assert.deepEqual(loop.latches, [25, 25, 25]);
  assert.deepEqual(
    [...loop.writes].sort((a, b) => a - b),
    [1, 2],
  );
  for (let b = 0; b < sparseFull.visited; b++)
    assert.equal(naturalLoops(sparse, b), undefined);
  assert.deepEqual(naturalLoops(sparse, sparseFull.visited), sparseFull);

  // 3. Dense self-loop + irreducible two-entry cycle.
  const irreducible: FunctionIR = {
    id: 2,
    name: "irreducible",
    exported: true,
    parameters: [0],
    slots: ["boolean"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        terminator: {
          kind: "branch",
          condition: 0,
          consequent: 1,
          alternate: 2,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "load", id: 1, slot: 0, ...span }],
        terminator: {
          kind: "branch",
          condition: 1,
          consequent: 2,
          alternate: 1,
          ...span,
        },
      },
      {
        id: 2,
        instructions: [{ kind: "load", id: 2, slot: 0, ...span }],
        terminator: {
          kind: "branch",
          condition: 2,
          consequent: 1,
          alternate: 3,
          ...span,
        },
      },
      {
        id: 3,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...span },
      },
    ],
  };
  const irrFull = naturalLoops(irreducible, 1000);
  assert.ok(irrFull);
  assert.equal(irrFull.loops.length, 1);
  assert.equal(irrFull.loops[0]!.header, 1);
  assert.deepEqual(
    [...irrFull.loops[0]!.body].sort((a, b) => a - b),
    [0, 1, 2],
  );
  assert.deepEqual(irrFull.loops[0]!.latches, [2, 1]);
  for (let b = 0; b < irrFull.visited; b++)
    assert.equal(naturalLoops(irreducible, b), undefined);
  assert.deepEqual(naturalLoops(irreducible, irrFull.visited), irrFull);
});
