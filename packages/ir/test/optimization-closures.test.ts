import { test } from "node:test";
import assert from "node:assert/strict";
import {
  verify,
  type FunctionIR,
  type Instruction,
  type ModuleIR,
  type RecordLayout,
} from "@tint/ir/scalar";
import {
  devirtualizeClosureCalls,
  optimizeModule,
  pruneDeadRecordReads,
  type OptimizationRemark,
} from "@tint/ir/optimization";
import { forwardClosureEnvironments } from "../src/optimization/closure-environments.ts";
import { threadRecordGuardsInFunction } from "../src/optimization/unallocated-records.ts";

const span = { start: 0, end: 0 };
/** `run(n)` creates a closure over a one-field environment record holding
 * `n`, stores it in a slot and calls it through that slot with 1. The
 * closure returns its argument plus the captured value. */
function closureModule(secondTarget: boolean = false): ModuleIR {
  const run: FunctionIR = {
    id: 0,
    name: "run",
    exported: true,
    parameters: [0],
    slots: ["number", "reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
          { kind: "function-new", id: 2, target: 1, environment: 1, ...span },
          { kind: "store", slot: 1, value: 2, ...span },
          ...(secondTarget
            ? [
                { kind: "function-new" as const, id: 6, target: 2, ...span },
                { kind: "store" as const, slot: 1, value: 6, ...span },
              ]
            : []),
          { kind: "load", id: 3, slot: 1, ...span },
          { kind: "constant", id: 4, value: 1, ...span },
          {
            kind: "call-indirect",
            id: 5,
            target: 1,
            callee: 3,
            arguments: [4],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 5, ...span },
      },
    ],
  };
  const captured: FunctionIR = {
    id: 1,
    name: "captured",
    exported: false,
    parameters: [0],
    slots: ["number", "number"],
    returnType: "number",
    closureEnvironment: 0,
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "closure-environment", id: 0, ...span }],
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
        instructions: [
          { kind: "load", id: 1, slot: 0, ...span },
          { kind: "load", id: 2, slot: 1, ...span },
          { kind: "binary", id: 3, operator: "+", left: 1, right: 2, ...span },
        ],
        terminator: { kind: "return", value: 3, ...span },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
    ],
  };
  const plain: FunctionIR = {
    id: 2,
    name: "plain",
    exported: false,
    parameters: [0],
    slots: ["number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        terminator: { kind: "return", value: 0, ...span },
      },
    ],
  };
  return {
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "number", mutable: false }],
      },
    ],
    functions: [run, captured, plain],
  };
}

test("indirect calls of a known closure become direct calls of an environment-passing twin", () => {
  const input = closureModule();
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const result = devirtualizeClosureCalls(input, 1000);
  assert.ok(result);
  assert.equal(result.rewritten, 1);
  assert.ok(verify(result.module).ok, JSON.stringify(verify(result.module)));
  const twin = result.module.functions[3]!;
  assert.equal(twin.name, "captured$direct");
  assert.equal(twin.closureEnvironment, undefined);
  assert.deepEqual(twin.parameters, [0, 2]);
  assert.deepEqual(twin.blocks[0]!.instructions[0], {
    kind: "load",
    id: 0,
    slot: 2,
    ...span,
  });
  const call = result.module.functions[0]!.blocks[0]!.instructions.find(
    (op) => op.kind === "call",
  );
  assert.ok(call?.kind === "call");
  assert.equal(call.target, 3);
  assert.equal(call.arguments.length, 2);
  // The original closure body stays for other (escaping) uses.
  assert.equal(result.module.functions[1], input.functions[1]);
});

test("slots that may hold closures of different functions keep indirect calls", () => {
  const input = closureModule(true);
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const result = devirtualizeClosureCalls(input, 1000);
  assert.ok(result);
  assert.equal(result.rewritten, 0);
  assert.equal(result.module, input);
});

test("devirtualized closures inline through the ordinary optimizer", () => {
  const optimized = optimizeModule(closureModule(), 20000000, {
    devirtualizeClosures: true,
  });
  assert.ok(verify(optimized.module).ok);
  const pass = optimized.passes.find((p) => p.pass === "devirtualize-closures");
  assert.equal(pass?.rewritten, 1);
  const run = optimized.module.functions[0]!;
  assert.ok(
    !run.blocks.some((block) =>
      block.instructions.some(
        (op) => op.kind === "call-indirect" || op.kind === "call",
      ),
    ),
    "the closure body is inlined into its caller",
  );
});

test("devirtualization is an explicit closed-program option", () => {
  const optimized = optimizeModule(closureModule());
  assert.ok(!optimized.passes.some((p) => p.pass === "devirtualize-closures"));
});

/** closureModule with the closure copied from slot 1 to slot 2 (as an
 * inlined factory's result reaches its caller's variable) and called
 * through slot 2. */
function slotCopyModule(): ModuleIR {
  const base = closureModule();
  const run = base.functions[0]!;
  const block = run.blocks[0]!;
  return {
    ...base,
    functions: [
      {
        ...run,
        slots: ["number", "reference", "reference"],
        blocks: [
          {
            ...block,
            instructions: block.instructions.flatMap((op) =>
              op.kind === "load" && op.slot === 1
                ? [
                    { kind: "load" as const, id: 7, slot: 1, ...span },
                    { kind: "store" as const, slot: 2, value: 7, ...span },
                    { kind: "load" as const, id: 3, slot: 2, ...span },
                  ]
                : [op],
            ),
          },
        ],
      },
      ...base.functions.slice(1),
    ],
  };
}

test("closures copied between slots devirtualize, and a later run reuses the twin", () => {
  const input = slotCopyModule();
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const first = devirtualizeClosureCalls(input, 1000);
  assert.ok(first);
  assert.equal(first.rewritten, 1);
  assert.ok(verify(first.module).ok, JSON.stringify(verify(first.module)));
  // The pass runs again after inlining: a new indirect call of the same
  // closure targets the existing twin instead of building another.
  const run = first.module.functions[0]!;
  const block = run.blocks[0]!;
  const again: ModuleIR = {
    ...first.module,
    functions: [
      {
        ...run,
        blocks: [
          {
            ...block,
            instructions: [
              ...block.instructions,
              { kind: "load", id: 20, slot: 2, ...span },
              { kind: "constant", id: 21, value: 2, ...span },
              {
                kind: "call-indirect",
                id: 22,
                target: 1,
                callee: 20,
                arguments: [21],
                ...span,
              },
            ],
          },
        ],
      },
      ...first.module.functions.slice(1),
    ],
  };
  assert.ok(verify(again).ok, JSON.stringify(verify(again)));
  const second = devirtualizeClosureCalls(again, 1000);
  assert.ok(second);
  assert.equal(second.rewritten, 1);
  assert.equal(
    second.module.functions.length,
    first.module.functions.length,
    "no second twin",
  );
  assert.ok(verify(second.module).ok, JSON.stringify(verify(second.module)));
  const calls = second.module.functions[0]!.blocks[0]!.instructions.filter(
    (op) => op.kind === "call",
  );
  assert.deepEqual(
    calls.map((op) => (op.kind === "call" ? op.target : -1)),
    [3, 3],
  );
});

test("a closure whose result shape differs from the call's stays indirect", () => {
  // The call expects a number (its witness, captured, returns one) but the
  // known closure is a void function.
  const base = closureModule();
  const sink: FunctionIR = {
    id: 3,
    name: "sink",
    exported: false,
    parameters: [0],
    slots: ["number"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...span },
      },
    ],
  };
  const run = base.functions[0]!;
  const block = run.blocks[0]!;
  const input: ModuleIR = {
    ...base,
    functions: [
      {
        ...run,
        blocks: [
          {
            ...block,
            instructions: block.instructions.map((op) =>
              op.kind === "function-new"
                ? {
                    kind: "function-new" as const,
                    id: op.id,
                    target: 3,
                    ...span,
                  }
                : op,
            ),
          },
        ],
      },
      ...base.functions.slice(1),
      sink,
    ],
  };
  const result = devirtualizeClosureCalls(input, 1000);
  assert.ok(result);
  assert.equal(result.rewritten, 0);
});

test("a closure factory inlines, and its closure then devirtualizes and inlines", () => {
  // run(n) = make(n)(1), where make(n) returns a closure of `captured` over
  // an environment holding n.
  const base = closureModule();
  const make: FunctionIR = {
    id: 3,
    name: "make",
    exported: false,
    parameters: [0],
    slots: ["number"],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
          { kind: "function-new", id: 2, target: 1, environment: 1, ...span },
        ],
        terminator: { kind: "return", value: 2, ...span },
      },
    ],
  };
  const run: FunctionIR = {
    id: 0,
    name: "run",
    exported: true,
    parameters: [0],
    slots: ["number", "reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "call", id: 1, target: 3, arguments: [0], ...span },
          { kind: "store", slot: 1, value: 1, ...span },
          { kind: "load", id: 3, slot: 1, ...span },
          { kind: "constant", id: 4, value: 1, ...span },
          {
            kind: "call-indirect",
            id: 5,
            target: 1,
            callee: 3,
            arguments: [4],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 5, ...span },
      },
    ],
  };
  const input: ModuleIR = {
    ...base,
    functions: [run, ...base.functions.slice(1), make],
  };
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const optimized = optimizeModule(input, 20000000, {
    devirtualizeClosures: true,
  });
  assert.ok(verify(optimized.module).ok);
  const passes = optimized.passes.filter(
    (p) => p.pass === "devirtualize-closures",
  );
  assert.ok(passes.length >= 2, "devirtualization runs again after inlining");
  assert.equal(
    passes.reduce((sum, p) => sum + p.rewritten, 0),
    1,
  );
  const body = optimized.module.functions[0]!;
  assert.ok(
    !body.blocks.some((b) =>
      b.instructions.some(
        (op) => op.kind === "call-indirect" || op.kind === "call",
      ),
    ),
    "factory and closure are inlined into run",
  );
});

test("a callee calling a closure parameter inlines, and the cloned call devirtualizes", () => {
  // run(n) = apply(closure, 1), where apply(f, x) = f(x): the indirect call
  // clones into run, where the closure is known.
  const base = closureModule();
  const apply: FunctionIR = {
    id: 3,
    name: "apply",
    exported: false,
    parameters: [0, 1],
    slots: ["reference", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "load", id: 1, slot: 1, ...span },
          {
            kind: "call-indirect",
            id: 2,
            target: 1,
            callee: 0,
            arguments: [1],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 2, ...span },
      },
    ],
  };
  const run: FunctionIR = {
    id: 0,
    name: "run",
    exported: true,
    parameters: [0],
    slots: ["number", "reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
          { kind: "function-new", id: 2, target: 1, environment: 1, ...span },
          { kind: "constant", id: 4, value: 1, ...span },
          { kind: "call", id: 5, target: 3, arguments: [2, 4], ...span },
        ],
        terminator: { kind: "return", value: 5, ...span },
      },
    ],
  };
  const input: ModuleIR = {
    ...base,
    functions: [run, ...base.functions.slice(1), apply],
  };
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const optimized = optimizeModule(input, 20000000, {
    devirtualizeClosures: true,
  });
  assert.ok(verify(optimized.module).ok);
  const body = optimized.module.functions[0]!;
  assert.ok(
    !body.blocks.some((b) =>
      b.instructions.some(
        (op) => op.kind === "call-indirect" || op.kind === "call",
      ),
    ),
    "apply and the closure are inlined into run",
  );
});

test("exhausted devirtualization reports no partial result", () => {
  assert.equal(devirtualizeClosureCalls(closureModule(), 2), undefined);
});

/** `run(n)` stores a closure of `captured` in a cell box (record 1), reads it
 * back through the box and calls it: the box field is written only with that
 * closure, so the call devirtualizes. With `conflicting`, the box is also
 * written with a closure of `plain`, and the call stays indirect. */
function boxedModule(conflicting: boolean): ModuleIR {
  const base = closureModule();
  const run: FunctionIR = {
    id: 0,
    name: "run",
    exported: true,
    parameters: [0],
    slots: ["number", "reference", "reference", "reference", "reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
          { kind: "function-new", id: 2, target: 1, environment: 1, ...span },
          { kind: "store", slot: 1, value: 2, ...span },
          {
            kind: "record-new",
            id: 3,
            record: 1,
            arguments: [undefined],
            ...span,
          },
          { kind: "store", slot: 2, value: 3, ...span },
          { kind: "load", id: 4, slot: 2, ...span },
        ],
        terminator: {
          kind: "record-cell",
          object: 4,
          record: 1,
          field: 0,
          operation: "initialize",
          slot: 1,
          consequent: conflicting ? 4 : 1,
          alternate: 2,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "load", id: 5, slot: 2, ...span }],
        terminator: {
          kind: "record-cell",
          object: 5,
          record: 1,
          field: 0,
          operation: "read",
          slot: 3,
          consequent: 3,
          alternate: 2,
          ...span,
        },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 6, slot: 3, ...span },
          { kind: "constant", id: 7, value: 1, ...span },
          {
            kind: "call-indirect",
            id: 8,
            target: 1,
            callee: 6,
            arguments: [7],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 8, ...span },
      },
      {
        id: 4,
        instructions: [
          { kind: "function-new", id: 9, target: 2, ...span },
          { kind: "store", slot: 4, value: 9, ...span },
          { kind: "load", id: 10, slot: 2, ...span },
        ],
        terminator: {
          kind: "record-cell",
          object: 10,
          record: 1,
          field: 0,
          operation: "write",
          slot: 4,
          consequent: 1,
          alternate: 2,
          ...span,
        },
      },
    ],
  };
  const blocks = conflicting ? run.blocks : run.blocks.slice(0, 4);
  return {
    records: [
      ...(base.records ?? []),
      {
        byteLength: 32,
        fields: [
          { offset: 24, type: "reference", mutable: true, stateOffset: 16 },
        ],
      },
    ],
    functions: [{ ...run, blocks }, base.functions[1]!, base.functions[2]!],
  };
}

test("closures read back from cell boxes written only with them devirtualize", () => {
  const input = boxedModule(false);
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const result = devirtualizeClosureCalls(input, 10000, true);
  assert.ok(result);
  assert.equal(result.rewritten, 1);
  assert.ok(verify(result.module).ok, JSON.stringify(verify(result.module)));
  // Without closed records (foreign code may write fields), nothing changes.
  const open = devirtualizeClosureCalls(input, 10000);
  assert.ok(open);
  assert.equal(open.rewritten, 0);
  const conflicting = boxedModule(true);
  assert.ok(verify(conflicting).ok, JSON.stringify(verify(conflicting)));
  const kept = devirtualizeClosureCalls(conflicting, 10000, true);
  assert.ok(kept);
  assert.equal(kept.rewritten, 0);
});

/** `run` creates a closure in one block, copies it (from its slot, in a later
 * block) into an immutable environment-style record field, reads the field
 * back and calls it: a function declaration captured by value. With
 * `conflicting`, the slot may also hold a closure of `plain`. */
function copiedModule(conflicting: boolean): ModuleIR {
  const base = closureModule();
  const run: FunctionIR = {
    id: 0,
    name: "run",
    exported: true,
    parameters: [0],
    slots: ["number", "reference", "reference", "reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
          { kind: "function-new", id: 2, target: 1, environment: 1, ...span },
          { kind: "store", slot: 1, value: 2, ...span },
          ...(conflicting
            ? [
                { kind: "function-new" as const, id: 11, target: 2, ...span },
                { kind: "store" as const, slot: 1, value: 11, ...span },
              ]
            : []),
        ],
        terminator: { kind: "jump", target: 1, ...span },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 3, slot: 1, ...span },
          { kind: "record-new", id: 4, record: 1, arguments: [3], ...span },
          { kind: "store", slot: 2, value: 4, ...span },
          { kind: "load", id: 5, slot: 2, ...span },
        ],
        terminator: {
          kind: "record",
          object: 5,
          record: 1,
          field: 0,
          operation: "read",
          slot: 3,
          consequent: 2,
          alternate: 3,
          ...span,
        },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 6, slot: 3, ...span },
          { kind: "constant", id: 7, value: 1, ...span },
          {
            kind: "call-indirect",
            id: 8,
            target: 1,
            callee: 6,
            arguments: [7],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 8, ...span },
      },
      { id: 3, instructions: [], terminator: { kind: "trap", ...span } },
    ],
  };
  return {
    records: [
      ...(base.records ?? []),
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "reference", mutable: false }],
      },
    ],
    functions: [run, base.functions[1]!, base.functions[2]!],
  };
}

test("closures copied into environment fields from slots devirtualize", () => {
  const input = copiedModule(false);
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const result = devirtualizeClosureCalls(input, 10000, true);
  assert.ok(result);
  assert.equal(result.rewritten, 1);
  assert.ok(verify(result.module).ok, JSON.stringify(verify(result.module)));
  const conflicting = copiedModule(true);
  assert.ok(verify(conflicting).ok, JSON.stringify(verify(conflicting)));
  const kept = devirtualizeClosureCalls(conflicting, 10000, true);
  assert.ok(kept);
  assert.equal(kept.rewritten, 0);
});

/** `run()` creates a closure of `method`, a function with a receiver, and
 * calls it through a slot with a receiver (or without one). The method tests
 * its receiver as class methods do on entry. */
function methodModule(receiver: boolean): ModuleIR {
  const run: FunctionIR = {
    id: 0,
    name: "run",
    exported: true,
    parameters: [],
    slots: ["reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "function-new", id: 0, target: 1, ...span },
          { kind: "store", slot: 0, value: 0, ...span },
          { kind: "load", id: 1, slot: 0, ...span },
          { kind: "general-none", id: 2, ...span },
          { kind: "constant", id: 3, value: 41, ...span },
          {
            kind: "call-indirect",
            id: 4,
            target: 1,
            callee: 1,
            ...(receiver ? { receiver: 2 } : {}),
            arguments: [3],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 4, ...span },
      },
    ],
  };
  const method: FunctionIR = {
    id: 1,
    name: "method",
    exported: false,
    parameters: [0],
    slots: ["number", "general"],
    receiverSlot: 1,
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 1, ...span },
          { kind: "general-is", id: 1, value: 0, type: "object", ...span },
        ],
        terminator: {
          kind: "branch",
          condition: 1,
          consequent: 1,
          alternate: 2,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "load", id: 2, slot: 0, ...span }],
        terminator: { kind: "return", value: 2, ...span },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 3, slot: 0, ...span },
          { kind: "constant", id: 4, value: 1, ...span },
          { kind: "binary", id: 5, operator: "+", left: 3, right: 4, ...span },
        ],
        terminator: { kind: "return", value: 5, ...span },
      },
    ],
  };
  return { functions: [run, method] };
}

test("method calls with receivers become direct calls of a receiver-passing twin", () => {
  const input = methodModule(true);
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const result = devirtualizeClosureCalls(input, 1000);
  assert.ok(result);
  assert.equal(result.rewritten, 1);
  assert.ok(verify(result.module).ok, JSON.stringify(verify(result.module)));
  const twin = result.module.functions[2]!;
  assert.equal(twin.name, "method$direct");
  assert.equal(twin.receiverSlot, undefined);
  assert.deepEqual(twin.parameters, [0, 1]);
  const call = result.module.functions[0]!.blocks[0]!.instructions.find(
    (op) => op.kind === "call",
  );
  assert.ok(call?.kind === "call");
  assert.equal(call.target, 2);
  assert.deepEqual(call.arguments, [3, 2]);
  // The twin (receiver test included) inlines into its caller.
  const optimized = optimizeModule(input, 20000000, {
    devirtualizeClosures: true,
  });
  assert.ok(verify(optimized.module).ok);
  assert.ok(
    !optimized.module.functions[0]!.blocks.some((block) =>
      block.instructions.some(
        (op) => op.kind === "call-indirect" || op.kind === "call",
      ),
    ),
  );
});

test("calls without a receiver keep methods indirect", () => {
  const input = methodModule(false);
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const result = devirtualizeClosureCalls(input, 1000);
  assert.ok(result);
  assert.equal(result.rewritten, 0);
});

test("closure environment with a reference cell field is scalar replaced and promoted out of a loop", () => {
  // Record 0: cell { value: number } (cell-backed field 0).
  // Record 1: closure env { step: number, countCell: reference }.
  // run(step): allocates countCell, initializes it to 0, allocates env { step,
  // countCell }, builds closure, calls it 8 times in a loop and returns sum.
  const run: FunctionIR = {
    id: 0,
    name: "run",
    exported: true,
    parameters: [0],
    slots: ["number", "reference", "reference", "number", "number", "number"],
    // 0: step, 1: countCell, 2: closure, 3: i, 4: sum, 5: initZero
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 1, value: 0, ...span },
          { kind: "record-new", id: 0, record: 0, arguments: [1], ...span },
          { kind: "store", slot: 1, value: 0, ...span },
          { kind: "store", slot: 5, value: 1, ...span },
        ],
        terminator: {
          kind: "record-cell",
          object: 0,
          record: 0,
          field: 0,
          operation: "initialize",
          slot: 5,
          consequent: 1,
          alternate: 5,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 2, slot: 0, ...span },
          { kind: "load", id: 3, slot: 1, ...span },
          { kind: "record-new", id: 4, record: 1, arguments: [2, 3], ...span },
          { kind: "function-new", id: 5, target: 1, environment: 4, ...span },
          { kind: "store", slot: 2, value: 5, ...span },
          { kind: "constant", id: 6, value: 0, ...span },
          { kind: "store", slot: 3, value: 6, ...span },
          { kind: "store", slot: 4, value: 6, ...span },
        ],
        terminator: { kind: "jump", target: 2, ...span },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 7, slot: 3, ...span },
          { kind: "constant", id: 8, value: 8, ...span },
          { kind: "binary", id: 9, operator: "<", left: 7, right: 8, ...span },
        ],
        terminator: {
          kind: "branch",
          condition: 9,
          consequent: 3,
          alternate: 4,
          ...span,
        },
      },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 10, slot: 2, ...span },
          {
            kind: "call-indirect",
            id: 11,
            target: 1,
            callee: 10,
            arguments: [],
            ...span,
          },
          { kind: "load", id: 12, slot: 4, ...span },
          {
            kind: "binary",
            id: 13,
            operator: "+",
            left: 12,
            right: 11,
            ...span,
          },
          { kind: "store", slot: 4, value: 13, ...span },
          { kind: "load", id: 14, slot: 3, ...span },
          { kind: "constant", id: 15, value: 1, ...span },
          {
            kind: "binary",
            id: 16,
            operator: "+",
            left: 14,
            right: 15,
            ...span,
          },
          { kind: "store", slot: 3, value: 16, ...span },
        ],
        terminator: { kind: "jump", target: 2, ...span },
      },
      {
        id: 4,
        instructions: [{ kind: "load", id: 17, slot: 4, ...span }],
        terminator: { kind: "return", value: 17, ...span },
      },
      { id: 5, instructions: [], terminator: { kind: "trap", ...span } },
    ],
  };
  const stepClosure: FunctionIR = {
    id: 1,
    name: "next",
    exported: false,
    parameters: [],
    slots: ["number", "reference", "number"],
    returnType: "number",
    closureEnvironment: 1,
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "closure-environment", id: 0, ...span }],
        terminator: {
          kind: "record",
          object: 0,
          record: 1,
          field: 0,
          operation: "read",
          slot: 0,
          consequent: 1,
          alternate: 4,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "closure-environment", id: 1, ...span }],
        terminator: {
          kind: "record",
          object: 1,
          record: 1,
          field: 1,
          operation: "read",
          slot: 1,
          consequent: 2,
          alternate: 4,
          ...span,
        },
      },
      {
        id: 2,
        instructions: [{ kind: "load", id: 2, slot: 1, ...span }],
        terminator: {
          kind: "record-cell",
          object: 2,
          record: 0,
          field: 0,
          operation: "read",
          slot: 2,
          consequent: 3,
          alternate: 4,
          ...span,
        },
      },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 3, slot: 2, ...span },
          { kind: "load", id: 4, slot: 0, ...span },
          { kind: "binary", id: 5, operator: "+", left: 3, right: 4, ...span },
          { kind: "store", slot: 2, value: 5, ...span },
          { kind: "load", id: 6, slot: 1, ...span },
        ],
        terminator: {
          kind: "record-cell",
          object: 6,
          record: 0,
          field: 0,
          operation: "write",
          slot: 2,
          consequent: 5,
          alternate: 4,
          ...span,
        },
      },
      { id: 4, instructions: [], terminator: { kind: "trap", ...span } },
      {
        id: 5,
        instructions: [{ kind: "load", id: 7, slot: 2, ...span }],
        terminator: { kind: "return", value: 7, ...span },
      },
    ],
  };
  const input: ModuleIR = {
    records: [
      {
        byteLength: 24,
        fields: [{ offset: 8, type: "number", mutable: true, stateOffset: 16 }],
      },
      {
        byteLength: 24,
        fields: [
          { offset: 8, type: "number", mutable: false },
          { offset: 16, type: "reference", mutable: false },
        ],
      },
    ],
    functions: [run, stepClosure],
  };
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const optimized = optimizeModule(input, 20000000, {
    devirtualizeClosures: true,
    closedCalls: true,
  });
  assert.ok(
    verify(optimized.module).ok,
    JSON.stringify(verify(optimized.module)),
  );
  const out = optimized.module.functions[0]!;
  // Closure environment record 1 is scalar-replaced (no record-new of record 1).
  assert.ok(
    !out.blocks.some((b) =>
      b.instructions.some((op) => op.kind === "record-new" && op.record === 1),
    ),
    "closure environment with reference field must be scalar-replaced",
  );
  // Both the closure environment (record 1) and the non-escaping count cell
  // (record 0) are scalar-replaced, leaving zero record-cell terminators.
  assert.ok(
    !out.blocks.some((b) =>
      b.instructions.some((op) => op.kind === "record-new" && op.record === 0),
    ),
    "non-escaping record-cell must be scalar-replaced",
  );
  assert.ok(
    !out.blocks.some((b) => b.terminator.kind === "record-cell"),
    "scalar-replaced record-cell leaves no record-cell terminators",
  );
});

test("large devirtualized closures become forwarding thunks to their direct twin", () => {
  // Build a 20-block closure (>= 16-block thunk threshold) that captures an
  // environment record and returns its argument plus the captured field.
  const blocks: FunctionIR["blocks"][number][] = [
    {
      id: 0,
      instructions: [{ kind: "closure-environment", id: 0, ...span }],
      terminator: {
        kind: "record",
        object: 0,
        record: 0,
        field: 0,
        operation: "read",
        slot: 1,
        consequent: 1,
        alternate: 19,
        ...span,
      },
    },
  ];
  for (let b = 1; b < 18; b++)
    blocks.push({
      id: b,
      instructions: [],
      terminator: { kind: "jump", target: b + 1, ...span },
    });
  blocks.push({
    id: 18,
    instructions: [
      { kind: "load", id: 1, slot: 0, ...span },
      { kind: "load", id: 2, slot: 1, ...span },
      { kind: "binary", id: 3, operator: "+", left: 1, right: 2, ...span },
    ],
    terminator: { kind: "return", value: 3, ...span },
  });
  blocks.push({
    id: 19,
    instructions: [],
    terminator: { kind: "trap", ...span },
  });

  const base = closureModule();
  const largeCaptured: FunctionIR = {
    ...base.functions[1]!,
    blocks,
  };
  const input: ModuleIR = {
    ...base,
    functions: [base.functions[0]!, largeCaptured, base.functions[2]!],
  };
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));

  const result = devirtualizeClosureCalls(input, 10000);
  assert.ok(result);
  assert.equal(result.rewritten, 1);
  assert.ok(verify(result.module).ok, JSON.stringify(verify(result.module)));

  const thunk = result.module.functions[1]!;
  const twin = result.module.functions[3]!;
  assert.equal(twin.name, "captured$direct");
  assert.equal(twin.blocks.length, 20);
  assert.equal(thunk.blocks.length, 1);
  assert.equal(thunk.closureEnvironment, 0);
  const forward = thunk.blocks[0]!.instructions.find(
    (op) => op.kind === "call",
  );
  assert.ok(forward?.kind === "call");
  assert.equal(forward.target, twin.id);
  assert.equal(forward.arguments.length, 2);
});

test("direct same-block function-environment(function-new) forwards the environment and eliminates dead closures", () => {
  const envConsumer: FunctionIR = {
    id: 0,
    name: "envConsumer",
    exported: true,
    parameters: [0],
    slots: ["number", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
          { kind: "function-new", id: 2, target: 1, environment: 1, ...span },
          { kind: "function-environment", id: 3, callee: 2, ...span },
          { kind: "reference-value", id: 4, value: 3, ...span },
        ],
        terminator: {
          kind: "record",
          object: 4,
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
        instructions: [{ kind: "load", id: 5, slot: 1, ...span }],
        terminator: { kind: "return", value: 5, ...span },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
    ],
  };
  const base = closureModule();
  const input: ModuleIR = {
    ...base,
    functions: [envConsumer, base.functions[1]!],
  };
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));

  const forwarded = forwardClosureEnvironments(envConsumer, 10000);
  assert.ok(forwarded);
  assert.equal(forwarded.rewritten, 2);
  assert.ok(
    verify({
      ...base,
      functions: [forwarded.fn, base.functions[1]!],
    }).ok,
  );
  const block0 = forwarded.fn.blocks[0]!;
  assert.ok(
    !block0.instructions.some((op) => op.kind === "function-environment"),
    "direct function-environment is rewritten",
  );
  assert.equal(block0.terminator.kind, "record");
  assert.equal(
    block0.terminator.object,
    1,
    "record read uses the environment record directly",
  );

  // Through the full optimizer, the dead function-new (and env record) disappear.
  const optimized = optimizeModule(input, 20000000);
  assert.ok(
    verify(optimized.module).ok,
    JSON.stringify(verify(optimized.module)),
  );
  const out = optimized.module.functions[0]!;
  assert.ok(
    !out.blocks.some((b) =>
      b.instructions.some(
        (op) =>
          op.kind === "function-new" || op.kind === "function-environment",
      ),
    ),
    "dead closure allocation is removed after direct environment forwarding",
  );
});

test("direct function-environment on a stateless function-new without environment stays intact", () => {
  const stateless: FunctionIR = {
    id: 0,
    name: "stateless",
    exported: true,
    parameters: [],
    slots: ["optional-reference"],
    returnType: "optional-reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "function-new", id: 0, target: 1, ...span },
          { kind: "function-environment", id: 1, callee: 0, ...span },
          { kind: "store", slot: 0, value: 1, ...span },
          { kind: "load", id: 2, slot: 0, ...span },
        ],
        terminator: { kind: "return", value: 2, ...span },
      },
    ],
  };
  const base = closureModule();
  const input: ModuleIR = {
    functions: [stateless, { ...base.functions[2]!, id: 1 }],
  };
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const forwarded = forwardClosureEnvironments(stateless, 10000);
  assert.ok(forwarded);
  assert.equal(forwarded.rewritten, 0);
  assert.equal(forwarded.fn, stateless);
});

test("typed functions without scriptEntry devirtualize closures read from immutable record fields", () => {
  // Record 0 holds a single immutable closure reference (like a class
  // constructor-state slot storing a private method). Neither function is a
  // scriptEntry, so typed programs must still propagate and devirtualize it.
  const run: FunctionIR = {
    id: 0,
    name: "run",
    exported: true,
    parameters: [0],
    slots: ["number", "reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "function-new", id: 0, target: 1, ...span },
          { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
          { kind: "store", slot: 1, value: 1, ...span },
          { kind: "load", id: 2, slot: 1, ...span },
          {
            kind: "record-read",
            id: 3,
            object: 2,
            record: 0,
            field: 0,
            ...span,
          },
          { kind: "load", id: 4, slot: 0, ...span },
          {
            kind: "call-indirect",
            id: 5,
            target: 1,
            callee: 3,
            arguments: [4],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 5, ...span },
      },
    ],
  };
  const helper: FunctionIR = {
    id: 1,
    name: "privateMethod",
    exported: false,
    parameters: [0],
    slots: ["number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "constant", id: 1, value: 3, ...span },
          { kind: "binary", id: 2, operator: "*", left: 0, right: 1, ...span },
        ],
        terminator: { kind: "return", value: 2, ...span },
      },
    ],
  };
  const input: ModuleIR = {
    records: [
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "reference", mutable: false }],
      },
    ],
    functions: [run, helper],
  };
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const result = devirtualizeClosureCalls(input, 10000, true);
  assert.ok(result);
  assert.equal(result.rewritten, 1);
  assert.ok(verify(result.module).ok, JSON.stringify(verify(result.module)));
  const call = result.module.functions[0]!.blocks[0]!.instructions.find(
    (op) => op.kind === "call",
  );
  assert.ok(call?.kind === "call");
  assert.equal(call.target, 1);
});

test("exported closures with verified env layouts drop dead env reads on $direct twins", () => {
  const input: ModuleIR = {
    records: [
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "reference", mutable: false }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "child",
        exported: true,
        closureEnvironment: 0,
        parameters: [0],
        slots: ["number", "reference", "reference"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "closure-environment", id: 0, ...span },
              { kind: "store", slot: 2, value: 0, ...span },
              { kind: "load", id: 1, slot: 2, ...span },
            ],
            terminator: {
              kind: "record",
              object: 1,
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
            instructions: [{ kind: "load", id: 2, slot: 0, ...span }],
            terminator: { kind: "return", value: 2, ...span },
          },
          { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
        ],
      },
      {
        id: 1,
        name: "caller",
        exported: true,
        parameters: [0],
        slots: ["reference"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
              {
                kind: "function-new",
                id: 2,
                target: 0,
                environment: 1,
                ...span,
              },
              { kind: "constant", id: 3, value: 7, ...span },
              {
                kind: "call-indirect",
                id: 4,
                target: 0,
                callee: 2,
                arguments: [3],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 4, ...span },
          },
        ],
      },
    ],
  };
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const res = devirtualizeClosureCalls(input, 10000, true);
  assert.ok(res);
  assert.equal(res.rewritten, 1);
  assert.ok(verify(res.module).ok, JSON.stringify(verify(res.module)));
  const twin = res.module.functions[2];
  assert.ok(twin && twin.name === "child$direct");
  assert.deepEqual(twin.parameters, [0]);
  assert.equal(twin.blocks[0]?.terminator.kind, "jump");
  const callerCall = res.module.functions[1]!.blocks[0]!.instructions.find(
    (op) => op.kind === "call",
  );
  assert.ok(callerCall?.kind === "call");
  assert.deepEqual(callerCall.arguments, [3]);
});

test("direct-only internal helper propagates closure parameters into closed record fields", () => {
  const input: ModuleIR = {
    records: [
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "reference", mutable: false }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "leaf",
        exported: false,
        parameters: [0],
        slots: ["number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
            terminator: { kind: "return", value: 0, ...span },
          },
        ],
      },
      {
        id: 1,
        name: "pack",
        exported: false,
        parameters: [0],
        slots: ["reference"],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
            ],
            terminator: { kind: "return", value: 1, ...span },
          },
        ],
      },
      {
        id: 2,
        name: "main",
        exported: true,
        parameters: [],
        slots: ["reference", "reference"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "function-new", id: 0, target: 0, ...span },
              { kind: "call", id: 1, target: 1, arguments: [0], ...span },
              { kind: "store", slot: 0, value: 1, ...span },
              { kind: "load", id: 2, slot: 0, ...span },
            ],
            terminator: {
              kind: "record",
              object: 2,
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
            instructions: [
              { kind: "load", id: 3, slot: 1, ...span },
              { kind: "constant", id: 4, value: 42, ...span },
              {
                kind: "call-indirect",
                id: 5,
                target: 0,
                callee: 3,
                arguments: [4],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 5, ...span },
          },
          { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
        ],
      },
    ],
  };
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const res = devirtualizeClosureCalls(input, 10000, true);
  assert.ok(res);
  assert.equal(res.rewritten, 1);
  assert.ok(verify(res.module).ok, JSON.stringify(verify(res.module)));
  const call = res.module.functions[2]!.blocks[1]!.instructions.find(
    (op) => op.kind === "call",
  );
  assert.ok(call?.kind === "call" && call.target === 0);
});

test("round-scoped slot-fact reuse preserves multi-round propagation, exact budget exhaustion, and open-record filtering", () => {
  const input: ModuleIR = {
    records: [
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "reference", mutable: false }],
      },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "reference", mutable: false }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "leaf",
        exported: false,
        parameters: [0],
        slots: ["number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
            terminator: { kind: "return", value: 0, ...span },
          },
        ],
      },
      {
        id: 1,
        name: "relay",
        exported: false,
        parameters: [0],
        slots: ["reference"],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
            terminator: { kind: "return", value: 0, ...span },
          },
        ],
      },
      {
        // Participates in all three round consumers: directCallers,
        // activeRecordWriters, and closureReturners.
        id: 2,
        name: "hub",
        exported: true,
        parameters: [],
        slots: ["reference", "reference", "reference"],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "function-new", id: 0, target: 0, ...span },
              { kind: "call", id: 1, target: 1, arguments: [0], ...span },
              { kind: "store", slot: 0, value: 1, ...span },
              { kind: "load", id: 2, slot: 0, ...span },
              { kind: "record-new", id: 3, record: 0, arguments: [2], ...span },
              { kind: "store", slot: 1, value: 3, ...span },
              { kind: "record-new", id: 4, record: 1, arguments: [2], ...span },
              { kind: "store", slot: 2, value: 4, ...span },
              { kind: "load", id: 5, slot: 0, ...span },
            ],
            terminator: { kind: "return", value: 5, ...span },
          },
        ],
      },
      {
        id: 3,
        name: "main",
        exported: true,
        parameters: [0, 1],
        slots: ["reference", "reference", "reference", "reference"],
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
              slot: 2,
              consequent: 1,
              alternate: 3,
              ...span,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 1, slot: 1, ...span }],
            terminator: {
              kind: "record",
              object: 1,
              record: 1,
              field: 0,
              operation: "read",
              slot: 3,
              consequent: 2,
              alternate: 3,
              ...span,
            },
          },
          {
            id: 2,
            instructions: [
              { kind: "call", id: 2, target: 2, arguments: [], ...span },
              { kind: "load", id: 3, slot: 2, ...span },
              { kind: "load", id: 4, slot: 3, ...span },
              { kind: "constant", id: 5, value: 10, ...span },
              {
                kind: "call-indirect",
                id: 6,
                target: 0,
                callee: 2,
                arguments: [5],
                ...span,
              },
              {
                kind: "call-indirect",
                id: 7,
                target: 0,
                callee: 3,
                arguments: [6],
                ...span,
              },
              {
                kind: "call-indirect",
                id: 8,
                target: 0,
                callee: 4,
                arguments: [7],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 8, ...span },
          },
          { id: 3, instructions: [], terminator: { kind: "trap", ...span } },
        ],
      },
    ],
  };
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const full = devirtualizeClosureCalls(input, 100000, true);
  assert.ok(full);
  assert.equal(full.rewritten, 3);
  assert.ok(verify(full.module).ok, JSON.stringify(verify(full.module)));

  // Every budget below full.visited must exhaust cleanly; exact full.visited succeeds identically.
  for (let b = 0; b < full.visited; b++) {
    assert.equal(
      devirtualizeClosureCalls(input, b, true),
      undefined,
      `expected exhaustion at budget ${b} < ${full.visited}`,
    );
  }
  const exact = devirtualizeClosureCalls(input, full.visited, true);
  assert.ok(exact);
  assert.equal(exact.visited, full.visited);
  assert.equal(exact.rewritten, full.rewritten);
  assert.deepEqual(exact.module, full.module);

  // Marking record 1 open keeps its read indirect while closed record 0 and hub return still devirtualize.
  const partial = devirtualizeClosureCalls(
    input,
    100000,
    true,
    undefined,
    new Set([1]),
  );
  assert.ok(partial);
  assert.equal(partial.rewritten, 2);
  const remainingIndirect =
    partial.module.functions[3]!.blocks[2]!.instructions.filter(
      (op) => op.kind === "call-indirect",
    );
  assert.equal(remainingIndirect.length, 1);
});

test("allocation-free bodies retain direct-call usage while mixed live and dead closure store chains stay exact", () => {
  // fn 0: leaf target invoked via callback parameter.
  const leaf: FunctionIR = {
    id: 0,
    name: "leaf",
    exported: false,
    parameters: [0],
    slots: ["number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "constant", id: 1, value: 3, ...span },
          { kind: "binary", id: 2, operator: "+", left: 0, right: 1, ...span },
        ],
        terminator: { kind: "return", value: 2, ...span },
      },
    ],
  };
  // fn 1: internal helper that takes a closure parameter and invokes it.
  // Devirtualizing fn 1's indirect call requires directCalledTarget[1] === 1
  // (populated by allocation-free fn 3) and usedFnNewTarget[1] === 0
  // (despite dead store chain of function-new 1 in fn 4).
  const helperDirectOnly: FunctionIR = {
    id: 1,
    name: "helper_direct_only",
    exported: false,
    parameters: [0, 1],
    slots: ["reference", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "load", id: 1, slot: 1, ...span },
          {
            kind: "call-indirect",
            id: 2,
            target: 0,
            callee: 0,
            arguments: [1],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 2, ...span },
      },
    ],
  };
  // fn 2: internal helper that is ALSO live-captured via a multi-hop store
  // chain in fn 4 (usedFnNewTarget[2] === 1), so its indirect parameter call
  // must stay indirect (an unknown external caller could invoke the closure).
  const helperLiveCaptured: FunctionIR = {
    id: 2,
    name: "helper_live_captured",
    exported: false,
    parameters: [0, 1],
    slots: ["reference", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "load", id: 1, slot: 1, ...span },
          {
            kind: "call-indirect",
            id: 2,
            target: 0,
            callee: 0,
            arguments: [1],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 2, ...span },
      },
    ],
  };
  // fn 3: allocation-free exported body (zero function-new) with multi-hop
  // slot copies and direct calls to fn 1 and fn 2 passing the closure returned
  // by fn 5. Skipping fn 3's closure liveness scan must still record its
  // direct calls to fn 1 and fn 2.
  const allocFreeCaller: FunctionIR = {
    id: 3,
    name: "alloc_free_caller",
    exported: true,
    parameters: [0],
    slots: ["number", "reference", "reference", "number", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "call", id: 0, target: 5, arguments: [], ...span },
          { kind: "store", slot: 1, value: 0, ...span },
          { kind: "load", id: 1, slot: 1, ...span },
          { kind: "store", slot: 2, value: 1, ...span },
          { kind: "load", id: 2, slot: 2, ...span },
          { kind: "load", id: 3, slot: 0, ...span },
          { kind: "call", id: 4, target: 1, arguments: [2, 3], ...span },
          { kind: "store", slot: 3, value: 4, ...span },
          { kind: "load", id: 5, slot: 2, ...span },
          { kind: "call", id: 6, target: 2, arguments: [5, 3], ...span },
          { kind: "store", slot: 4, value: 6, ...span },
          { kind: "load", id: 7, slot: 3, ...span },
          { kind: "load", id: 8, slot: 4, ...span },
          { kind: "binary", id: 9, operator: "+", left: 7, right: 8, ...span },
        ],
        terminator: { kind: "return", value: 9, ...span },
      },
    ],
  };
  // fn 4: mixed body with BOTH a dead store chain for `function-new 1` (never
  // read by any live use -> must NOT set usedFnNewTarget[1]) AND a live
  // two-hop store chain for `function-new 2` (returned -> MUST set
  // usedFnNewTarget[2]).
  const mixedProducer: FunctionIR = {
    id: 4,
    name: "mixed_producer",
    exported: true,
    parameters: [],
    slots: ["reference", "reference", "reference", "reference"],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          // Dead chain for fn 1: slot 0 -> load -> slot 1 (unread)
          { kind: "function-new", id: 0, target: 1, ...span },
          { kind: "store", slot: 0, value: 0, ...span },
          { kind: "load", id: 1, slot: 0, ...span },
          { kind: "store", slot: 1, value: 1, ...span },
          // Live chain for fn 2: slot 2 -> load -> slot 3 -> load -> return
          { kind: "function-new", id: 2, target: 2, ...span },
          { kind: "store", slot: 2, value: 2, ...span },
          { kind: "load", id: 3, slot: 2, ...span },
          { kind: "store", slot: 3, value: 3, ...span },
          { kind: "load", id: 4, slot: 3, ...span },
        ],
        terminator: { kind: "return", value: 4, ...span },
      },
    ],
  };
  // fn 5: closed factory returning `function-new 0` (leaf).
  const leafFactory: FunctionIR = {
    id: 5,
    name: "leaf_factory",
    exported: false,
    parameters: [],
    slots: [],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "function-new", id: 0, target: 0, ...span }],
        terminator: { kind: "return", value: 0, ...span },
      },
    ],
  };

  const input: ModuleIR = {
    records: [],
    functions: [
      leaf,
      helperDirectOnly,
      helperLiveCaptured,
      allocFreeCaller,
      mixedProducer,
      leafFactory,
    ],
  };
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));

  const full = devirtualizeClosureCalls(input, 100000, true);
  assert.ok(full);
  // fn 1 devirtualizes (direct-only internal despite dead closure chain in fn 4
  // and direct call from allocation-free fn 3); fn 2 stays indirect because its
  // closure escapes through the live store chain in fn 4.
  assert.equal(full.rewritten, 1);
  assert.ok(verify(full.module).ok, JSON.stringify(verify(full.module)));
  const fn1DirectCalls =
    full.module.functions[1]!.blocks[0]!.instructions.filter(
      (op) => op.kind === "call" && op.target === 0,
    );
  const fn2IndirectCalls =
    full.module.functions[2]!.blocks[0]!.instructions.filter(
      (op) => op.kind === "call-indirect",
    );
  assert.equal(fn1DirectCalls.length, 1);
  assert.equal(fn2IndirectCalls.length, 1);

  // Exact budget accounting preserved.
  assert.equal(
    devirtualizeClosureCalls(input, full.visited - 1, true),
    undefined,
  );
  const exact = devirtualizeClosureCalls(input, full.visited, true);
  assert.ok(exact);
  assert.equal(exact.visited, full.visited);
  assert.deepEqual(exact.module, full.module);
});

test("post-prune devirtualization turns inherited calls direct after dead shadow arms drop", () => {
  function buildModule(options: {
    readonly writeShadow: boolean;
    readonly mutatePrototype: boolean;
  }): ModuleIR {
    // record 0: prototype with method field 0
    // record 1: instance with optional own shadow field 0 (presenceOffset=16) and prototype pointer field 1
    const records: NonNullable<ModuleIR["records"]> = [
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "reference", mutable: true }],
      },
      {
        byteLength: 32,
        fields: [
          {
            offset: 8,
            type: "optional-reference",
            mutable: true,
            presenceOffset: 16,
          },
          { offset: 24, type: "reference", mutable: false },
        ],
      },
    ];
    // fn 0: inherited method body (x) => x + 7
    const inheritedMethod: FunctionIR = {
      id: 0,
      name: "inherited_method",
      exported: false,
      parameters: [0],
      slots: ["number"],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { kind: "load", id: 0, slot: 0, ...span },
            { kind: "constant", id: 1, value: 7, ...span },
            {
              kind: "binary",
              id: 2,
              operator: "+",
              left: 0,
              right: 1,
              ...span,
            },
          ],
          terminator: { kind: "return", value: 2, ...span },
        },
      ],
    };
    // fn 1: alternative override body (x) => x + 99
    const overrideMethod: FunctionIR = {
      id: 1,
      name: "override_method",
      exported: false,
      parameters: [0],
      slots: ["number"],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { kind: "load", id: 0, slot: 0, ...span },
            { kind: "constant", id: 1, value: 99, ...span },
            {
              kind: "binary",
              id: 2,
              operator: "+",
              left: 0,
              right: 1,
              ...span,
            },
          ],
          terminator: { kind: "return", value: 2, ...span },
        },
      ],
    };
    // fn 2: helper that receives an instance, checks own shadow field 0 via
    // record-has, otherwise reads prototype field 0 into the same callee slot,
    // and calls it via call-indirect.
    const dispatch: FunctionIR = {
      id: 2,
      name: "dispatch",
      exported: true,
      parameters: [0, 1],
      slots: [
        "reference",
        "number",
        "reference",
        "optional-reference",
        "reference",
      ],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
          terminator: {
            kind: "record",
            object: 0,
            record: 1,
            field: 1,
            operation: "read",
            slot: 2,
            consequent: 1,
            alternate: 6,
            ...span,
          },
        },
        {
          id: 1,
          instructions: [
            { kind: "load", id: 1, slot: 0, ...span },
            {
              kind: "record-has",
              id: 2,
              object: 1,
              record: 1,
              field: 0,
              ...span,
            },
          ],
          terminator: {
            kind: "branch",
            condition: 2,
            consequent: 2,
            alternate: 3,
            ...span,
          },
        },
        {
          id: 2,
          instructions: [{ kind: "load", id: 3, slot: 0, ...span }],
          terminator: {
            kind: "record",
            object: 3,
            record: 1,
            field: 0,
            operation: "read",
            slot: 3,
            consequent: 4,
            alternate: 6,
            ...span,
          },
        },
        {
          id: 3,
          instructions: [{ kind: "load", id: 4, slot: 2, ...span }],
          terminator: {
            kind: "record",
            object: 4,
            record: 0,
            field: 0,
            operation: "read",
            slot: 4,
            consequent: 5,
            alternate: 6,
            ...span,
          },
        },
        {
          id: 4,
          instructions: [
            { kind: "load", id: 5, slot: 3, ...span },
            { kind: "reference-value", id: 6, value: 5, ...span },
            { kind: "store", slot: 4, value: 6, ...span },
          ],
          terminator: { kind: "jump", target: 5, ...span },
        },
        {
          id: 5,
          instructions: [
            { kind: "load", id: 7, slot: 4, ...span },
            { kind: "load", id: 8, slot: 1, ...span },
            {
              kind: "call-indirect",
              id: 9,
              target: 0,
              callee: 7,
              arguments: [8],
              ...span,
            },
          ],
          terminator: { kind: "return", value: 9, ...span },
        },
        {
          id: 6,
          instructions: [],
          terminator: { kind: "trap", ...span },
        },
      ],
    };
    // fn 3: allocates prototype (record 0) and instance (record 1), optionally
    // writing the shadow field or mutating the prototype field, then calls dispatch.
    const setupBlocks: FunctionIR["blocks"] = [
      {
        id: 0,
        instructions: [
          { kind: "function-new", id: 0, target: 0, ...span },
          { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
          { kind: "store", slot: 1, value: 1, ...span },
          {
            kind: "record-new",
            id: 3,
            record: 1,
            arguments: [undefined, 1],
            ...span,
          },
          { kind: "store", slot: 2, value: 3, ...span },
          ...(options.writeShadow
            ? [
                { kind: "function-new" as const, id: 4, target: 1, ...span },
                {
                  kind: "reference-wrap" as const,
                  id: 5,
                  value: 4,
                  ...span,
                },
                { kind: "store" as const, slot: 3, value: 5, ...span },
              ]
            : options.mutatePrototype
              ? [
                  { kind: "function-new" as const, id: 4, target: 1, ...span },
                  { kind: "store" as const, slot: 4, value: 4, ...span },
                ]
              : []),
        ],
        terminator: options.writeShadow
          ? {
              kind: "record",
              object: 3,
              record: 1,
              field: 0,
              operation: "write",
              slot: 3,
              consequent: 1,
              alternate: 2,
              ...span,
            }
          : options.mutatePrototype
            ? {
                kind: "record",
                object: 1,
                record: 0,
                field: 0,
                operation: "write",
                slot: 4,
                consequent: 1,
                alternate: 2,
                ...span,
              }
            : { kind: "jump", target: 1, ...span },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 6, slot: 2, ...span },
          { kind: "load", id: 7, slot: 0, ...span },
          { kind: "call", id: 8, target: 2, arguments: [6, 7], ...span },
        ],
        terminator: { kind: "return", value: 8, ...span },
      },
      ...(options.writeShadow || options.mutatePrototype
        ? [
            {
              id: 2,
              instructions: [],
              terminator: { kind: "trap" as const, ...span },
            },
          ]
        : []),
    ];
    const setup: FunctionIR = {
      id: 3,
      name: "setup",
      exported: true,
      parameters: [0],
      slots: [
        "number",
        "reference",
        "reference",
        "optional-reference",
        "reference",
      ],
      returnType: "number",
      entry: 0,
      blocks: setupBlocks,
    };
    return {
      records,
      functions: [inheritedMethod, overrideMethod, dispatch, setup],
    };
  }

  // Case 1: shadow field never written and prototype never mutated ->
  // prune-unallocated-records removes the dead shadow arm, and post-prune
  // devirtualization turns the call-indirect into a direct call (and inlines it).
  const cleanInput = buildModule({
    writeShadow: false,
    mutatePrototype: false,
  });
  assert.ok(verify(cleanInput).ok, JSON.stringify(verify(cleanInput)));
  const cleanOpt = optimizeModule(cleanInput, 100000, {
    closedRecords: true,
    devirtualizeClosures: true,
  });
  assert.ok(
    verify(cleanOpt.module).ok,
    JSON.stringify(verify(cleanOpt.module)),
  );
  const cleanDispatch = cleanOpt.module.functions.find(
    (fn) => fn.name === "dispatch",
  );
  assert.ok(cleanDispatch);
  const cleanIndirects = cleanDispatch.blocks.flatMap((b) =>
    b.instructions.filter((op) => op.kind === "call-indirect"),
  );
  assert.equal(cleanIndirects.length, 0);

  // Case 2: shadow field is written somewhere in the module -> call stays indirect.
  const shadowInput = buildModule({
    writeShadow: true,
    mutatePrototype: false,
  });
  assert.ok(verify(shadowInput).ok, JSON.stringify(verify(shadowInput)));
  const shadowOpt = optimizeModule(shadowInput, 100000, {
    closedRecords: true,
    devirtualizeClosures: true,
  });
  assert.ok(
    verify(shadowOpt.module).ok,
    JSON.stringify(verify(shadowOpt.module)),
  );
  const shadowDispatch = shadowOpt.module.functions.find(
    (fn) => fn.name === "dispatch",
  );
  assert.ok(shadowDispatch);
  const shadowIndirects = shadowDispatch.blocks.flatMap((b) =>
    b.instructions.filter((op) => op.kind === "call-indirect"),
  );
  assert.equal(shadowIndirects.length, 1);

  // Case 3: prototype method field is mutated -> call stays indirect.
  const protoInput = buildModule({
    writeShadow: false,
    mutatePrototype: true,
  });
  assert.ok(verify(protoInput).ok, JSON.stringify(verify(protoInput)));
  const protoOpt = optimizeModule(protoInput, 100000, {
    closedRecords: true,
    devirtualizeClosures: true,
  });
  assert.ok(
    verify(protoOpt.module).ok,
    JSON.stringify(verify(protoOpt.module)),
  );
  const protoDispatch = protoOpt.module.functions.find(
    (fn) => fn.name === "dispatch",
  );
  assert.ok(protoDispatch);
  const protoIndirects = protoDispatch.blocks.flatMap((b) =>
    b.instructions.filter((op) => op.kind === "call-indirect"),
  );
  assert.equal(protoIndirects.length, 1);
});

test("cross-epoch slot-fact reuse handles field, param, return invalidation, open records, and exact budgets", () => {
  // fn 0: leaf target (no env)
  const leaf: FunctionIR = {
    id: 0,
    name: "leaf",
    exported: false,
    parameters: [0],
    slots: ["number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        terminator: { kind: "return", value: 0, ...span },
      },
    ],
  };
  // fn 1: factory returning function-new 0 (return fact published in epoch 1)
  const factory: FunctionIR = {
    id: 1,
    name: "factory",
    exported: false,
    parameters: [],
    slots: ["reference"],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "function-new", id: 0, target: 0, ...span },
          { kind: "store", slot: 0, value: 0, ...span },
          { kind: "load", id: 1, slot: 0, ...span },
        ],
        terminator: { kind: "return", value: 1, ...span },
      },
    ],
  };
  // fn 2: calls factory() (return dependency -> invalidated in epoch 1), passes
  // the returned closure to direct-only helper (fn 3)
  const producer: FunctionIR = {
    id: 2,
    name: "producer",
    exported: true,
    parameters: [],
    slots: ["reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "call", id: 0, target: 1, arguments: [], ...span },
          { kind: "store", slot: 0, value: 0, ...span },
          { kind: "load", id: 1, slot: 0, ...span },
          { kind: "call", id: 2, target: 3, arguments: [1], ...span },
        ],
        terminator: { kind: "return", value: 2, ...span },
      },
    ],
  };
  // fn 3: direct-only internal; param 0 becomes known via producer (param dependency
  // -> invalidated in epoch 2), writes param 0 into rec0.f0 (so consumer is in
  // activeRecordWriters), calls param 0 indirectly, and reads rec0.f0 (field
  // dependency -> invalidated in epoch 3) to call it indirectly too.
  const consumer: FunctionIR = {
    id: 3,
    name: "consumer",
    exported: false,
    parameters: [0],
    slots: ["reference", "reference", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "constant", id: 1, value: 7, ...span },
          {
            kind: "call-indirect",
            id: 2,
            target: 0,
            callee: 0,
            arguments: [1],
            ...span,
          },
          { kind: "store", slot: 2, value: 2, ...span },
          { kind: "record-new", id: 3, record: 0, arguments: [0], ...span },
        ],
        terminator: {
          kind: "record",
          object: 3,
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
        instructions: [
          { kind: "load", id: 4, slot: 1, ...span },
          { kind: "load", id: 5, slot: 2, ...span },
          {
            kind: "call-indirect",
            id: 6,
            target: 0,
            callee: 4,
            arguments: [5],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 6, ...span },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
    ],
  };
  // fn 4: unchanged across all epochs (reads only rec1.f0 which is never written)
  const unchangedReader: FunctionIR = {
    id: 4,
    name: "unchanged_reader",
    exported: true,
    parameters: [0],
    slots: ["reference", "reference"],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 0,
          record: 1,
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
  const input: ModuleIR = {
    records: [
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "reference", mutable: false }],
      },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "reference", mutable: false }],
      },
    ],
    functions: [leaf, factory, producer, consumer, unchangedReader],
  };
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));

  const full = devirtualizeClosureCalls(input, 100000, true);
  assert.ok(full);
  assert.equal(full.rewritten, 2);
  assert.ok(verify(full.module).ok, JSON.stringify(verify(full.module)));

  // Exact budget boundary across cached and recomputed epochs: every budget
  // below full.visited must reject cleanly.
  for (let b = Math.max(0, full.visited - 25); b < full.visited; b++)
    assert.equal(devirtualizeClosureCalls(input, b, true), undefined);
  const exact = devirtualizeClosureCalls(input, full.visited, true);
  assert.ok(exact);
  assert.equal(exact.visited, full.visited);
  assert.deepEqual(exact.module, full.module);

  // When record 0 is open, only the direct parameter call devirtualizes (1 rewrite)
  // while the open record-read stays indirect.
  const openRes = devirtualizeClosureCalls(
    input,
    100000,
    true,
    undefined,
    new Set([0]),
  );
  assert.ok(openRes);
  assert.equal(openRes.rewritten, 1);
  assert.ok(verify(openRes.module).ok, JSON.stringify(verify(openRes.module)));
});

test("cross-epoch slot-fact cache invalidates on environment change with same target and handles zero rewrites", () => {
  // fn 0: closure with closureEnvironment = 0 that reads env field 0
  const envClosure: FunctionIR = {
    id: 0,
    name: "env_closure",
    exported: false,
    parameters: [0],
    slots: ["number", "number"],
    returnType: "number",
    closureEnvironment: 0,
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "closure-environment", id: 0, ...span }],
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
        instructions: [
          { kind: "load", id: 1, slot: 0, ...span },
          { kind: "load", id: 2, slot: 1, ...span },
          { kind: "binary", id: 3, operator: "+", left: 1, right: 2, ...span },
        ],
        terminator: { kind: "return", value: 3, ...span },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
    ],
  };
  // fn 1: builds env record + closure with environment and stores into rec1.f0
  const envBuilder: FunctionIR = {
    id: 1,
    name: "env_builder",
    exported: true,
    parameters: [0],
    slots: ["number", "reference"],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
          { kind: "function-new", id: 2, target: 0, environment: 1, ...span },
          { kind: "store", slot: 1, value: 2, ...span },
          { kind: "load", id: 3, slot: 1, ...span },
          { kind: "record-new", id: 4, record: 1, arguments: [3], ...span },
        ],
        terminator: { kind: "return", value: 4, ...span },
      },
    ],
  };
  // fn 2: reads rec1.f0 (unknown in epoch 0, { target: 0, environment: true } in epoch 1)
  // AND calls helper (fn 3) passing an env-bearing closure read from rec1.f0
  const relay: FunctionIR = {
    id: 2,
    name: "relay",
    exported: true,
    parameters: [0],
    slots: ["reference", "reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 0,
          record: 1,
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
        instructions: [
          { kind: "load", id: 1, slot: 1, ...span },
          { kind: "call", id: 2, target: 3, arguments: [1], ...span },
        ],
        terminator: { kind: "return", value: 2, ...span },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
    ],
  };
  // fn 3: direct-only internal calling param 0 indirectly.
  const invoker: FunctionIR = {
    id: 3,
    name: "invoker",
    exported: false,
    parameters: [0],
    slots: ["reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "constant", id: 1, value: 5, ...span },
          {
            kind: "call-indirect",
            id: 2,
            target: 0,
            callee: 0,
            arguments: [1],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 2, ...span },
      },
    ],
  };
  const input: ModuleIR = {
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "number", mutable: false }],
      },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "reference", mutable: false }],
      },
    ],
    functions: [envClosure, envBuilder, relay, invoker],
  };
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const res = devirtualizeClosureCalls(input, 100000, true);
  assert.ok(res);
  assert.equal(res.rewritten, 1);
  assert.ok(verify(res.module).ok, JSON.stringify(verify(res.module)));
  // The rewritten call in invoker must pass the extracted closure environment (2 args).
  const directCall = res.module.functions[3]!.blocks[0]!.instructions.find(
    (op) => op.kind === "call",
  );
  assert.ok(directCall?.kind === "call");
  assert.equal(directCall.arguments.length, 2);

  // Zero-rewrite multi-epoch reuse: keep envBuilder + an exported reader with
  // an unrewritable indirect call on an unknown parameter so propagation and
  // the final rewrite scan both execute while rewriting zero calls.
  const zeroInput: ModuleIR = {
    records: input.records ?? [],
    functions: [
      envClosure,
      envBuilder,
      {
        id: 2,
        name: "pure_reader",
        exported: true,
        parameters: [0, 1],
        slots: ["reference", "reference", "reference"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
            terminator: {
              kind: "record",
              object: 0,
              record: 1,
              field: 0,
              operation: "read",
              slot: 2,
              consequent: 1,
              alternate: 2,
              ...span,
            },
          },
          {
            id: 1,
            instructions: [
              { kind: "load", id: 1, slot: 1, ...span },
              { kind: "constant", id: 2, value: 5, ...span },
              {
                kind: "call-indirect",
                id: 3,
                target: 0,
                callee: 1,
                arguments: [2],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 3, ...span },
          },
          { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
        ],
      },
    ],
  };
  assert.ok(verify(zeroInput).ok, JSON.stringify(verify(zeroInput)));
  const zeroRes = devirtualizeClosureCalls(zeroInput, 100000, true);
  assert.ok(zeroRes);
  assert.equal(zeroRes.rewritten, 0);
  assert.equal(zeroRes.module, zeroInput);
  assert.ok(zeroRes.visited > 0);
  assert.equal(
    devirtualizeClosureCalls(zeroInput, zeroRes.visited - 1, true),
    undefined,
  );
});

/** Builds a module with a non-inlinable higher-order loop helper `foldBig(n, cb)`
 * called with 3 distinct lambdas (optionally with captured environments, exported,
 * escaping via `function-new`, or an extra unknown call site). */
function closureSpecModule(
  options: {
    readonly exportedCallee?: boolean;
    readonly escapeCallee?: boolean;
    readonly withEnv?: boolean;
    readonly unknownCaller?: boolean;
    readonly selfRecursive?: "unchanged" | "changed";
  } = {},
): ModuleIR {
  const makeEnvLambda = (id: number, name: string, mul: number): FunctionIR =>
    options.withEnv === true
      ? {
          id,
          name,
          exported: false,
          parameters: [0, 1],
          slots: ["number", "number", "number"],
          returnType: "number",
          closureEnvironment: 0,
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [{ kind: "closure-environment", id: 0, ...span }],
              terminator: {
                kind: "record",
                object: 0,
                record: 0,
                field: 0,
                operation: "read",
                slot: 2,
                consequent: 1,
                alternate: 2,
                ...span,
              },
            },
            {
              id: 1,
              instructions: [
                { kind: "load", id: 1, slot: 0, ...span },
                { kind: "load", id: 2, slot: 1, ...span },
                { kind: "load", id: 3, slot: 2, ...span },
                { kind: "constant", id: 4, value: mul, ...span },
                {
                  kind: "binary",
                  id: 5,
                  operator: "*",
                  left: 2,
                  right: 4,
                  ...span,
                },
                {
                  kind: "binary",
                  id: 6,
                  operator: "+",
                  left: 1,
                  right: 5,
                  ...span,
                },
                {
                  kind: "binary",
                  id: 7,
                  operator: "+",
                  left: 6,
                  right: 3,
                  ...span,
                },
              ],
              terminator: { kind: "return", value: 7, ...span },
            },
            { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
          ],
        }
      : {
          id,
          name,
          exported: false,
          parameters: [0, 1],
          slots: ["number", "number"],
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...span },
                { kind: "load", id: 1, slot: 1, ...span },
                { kind: "constant", id: 2, value: mul, ...span },
                {
                  kind: "binary",
                  id: 3,
                  operator: "*",
                  left: 1,
                  right: 2,
                  ...span,
                },
                {
                  kind: "binary",
                  id: 4,
                  operator: "+",
                  left: 0,
                  right: 3,
                  ...span,
                },
              ],
              terminator: { kind: "return", value: 4, ...span },
            },
          ],
        };

  const cb0 = makeEnvLambda(0, "cb0", 1);
  const cb1 = makeEnvLambda(1, "cb1", 2);
  const cb2 = makeEnvLambda(2, "cb2", 3);

  // Callee (id 3): either loop-based foldBig (with >64 instructions so the
  // inliner does not inline foldBig itself) or a self-recursive helper.
  let callee: FunctionIR;
  if (options.selfRecursive !== undefined) {
    // foldRec(n, cb): if (n <= 0) return 0; return cb(foldRec(n - 1, nextCb), n)
    const isUnchanged = options.selfRecursive === "unchanged";
    callee = {
      id: 3,
      name: "foldRec",
      exported: options.exportedCallee === true,
      parameters: [0, 1],
      slots: ["number", "reference"],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { kind: "load", id: 0, slot: 0, ...span },
            { kind: "constant", id: 1, value: 0, ...span },
            {
              kind: "binary",
              id: 2,
              operator: "<=",
              left: 0,
              right: 1,
              ...span,
            },
          ],
          terminator: {
            kind: "branch",
            condition: 2,
            consequent: 1,
            alternate: 2,
            ...span,
          },
        },
        {
          id: 1,
          instructions: [{ kind: "constant", id: 3, value: 0, ...span }],
          terminator: { kind: "return", value: 3, ...span },
        },
        {
          id: 2,
          instructions: [
            { kind: "load", id: 4, slot: 0, ...span },
            { kind: "constant", id: 5, value: 1, ...span },
            {
              kind: "binary",
              id: 6,
              operator: "-",
              left: 4,
              right: 5,
              ...span,
            },
            ...(isUnchanged
              ? [{ kind: "load" as const, id: 7, slot: 1, ...span }]
              : [{ kind: "function-new" as const, id: 7, target: 0, ...span }]),
            { kind: "call", id: 8, target: 3, arguments: [6, 7], ...span },
            { kind: "load", id: 9, slot: 1, ...span },
            {
              kind: "call-indirect",
              id: 10,
              target: 0,
              callee: 9,
              arguments: [8, 4],
              ...span,
            },
          ],
          terminator: { kind: "return", value: 10, ...span },
        },
      ],
    };
  } else {
    // Non-trivial body (>70 instructions) so foldBig itself exceeds inline limit.
    const padInsts: Instruction[] = [];
    let padId = 100;
    for (let k = 0; k < 20; k++) {
      const a = padId++,
        b = padId++,
        c = padId++;
      padInsts.push(
        { kind: "load", id: a, slot: 3, ...span },
        { kind: "constant", id: b, value: 1, ...span },
        { kind: "binary", id: c, operator: "^", left: a, right: b, ...span },
        { kind: "store", slot: 3, value: c, ...span },
      );
    }
    callee = {
      id: 3,
      name: "foldBig",
      exported: options.exportedCallee === true,
      parameters: [0, 1],
      slots: ["number", "reference", "number", "number"],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { kind: "constant", id: 0, value: 0, ...span },
            { kind: "store", slot: 2, value: 0, ...span },
            { kind: "store", slot: 3, value: 0, ...span },
          ],
          terminator: { kind: "jump", target: 1, ...span },
        },
        {
          id: 1,
          instructions: [
            { kind: "load", id: 1, slot: 2, ...span },
            { kind: "load", id: 2, slot: 0, ...span },
            {
              kind: "binary",
              id: 3,
              operator: "<",
              left: 1,
              right: 2,
              ...span,
            },
          ],
          terminator: {
            kind: "branch",
            condition: 3,
            consequent: 2,
            alternate: 3,
            ...span,
          },
        },
        {
          id: 2,
          instructions: [
            { kind: "load", id: 4, slot: 1, ...span },
            { kind: "load", id: 5, slot: 3, ...span },
            { kind: "load", id: 6, slot: 2, ...span },
            {
              kind: "call-indirect",
              id: 7,
              target: 0,
              callee: 4,
              arguments: [5, 6],
              ...span,
            },
            { kind: "store", slot: 3, value: 7, ...span },
            ...padInsts,
            { kind: "load", id: 8, slot: 2, ...span },
            { kind: "constant", id: 9, value: 1, ...span },
            {
              kind: "binary",
              id: 10,
              operator: "+",
              left: 8,
              right: 9,
              ...span,
            },
            { kind: "store", slot: 2, value: 10, ...span },
          ],
          terminator: { kind: "jump", target: 1, ...span },
        },
        {
          id: 3,
          instructions: [{ kind: "load", id: 11, slot: 3, ...span }],
          terminator: { kind: "return", value: 11, ...span },
        },
      ],
    };
  }

  let nextId = 0;
  const mainInsts: Instruction[] = [];
  const nId = nextId++;
  mainInsts.push({ kind: "load", id: nId, slot: 0, ...span });
  const envVal = options.withEnv === true ? nextId++ : undefined;
  if (envVal !== undefined) {
    mainInsts.push({
      kind: "record-new",
      id: envVal,
      record: 0,
      arguments: [nId],
      ...span,
    });
  }
  const results: number[] = [];
  for (const target of [0, 1, 2]) {
    const fnVal = nextId++;
    const callVal = nextId++;
    mainInsts.push(
      envVal !== undefined
        ? {
            kind: "function-new",
            id: fnVal,
            target,
            environment: envVal,
            ...span,
          }
        : { kind: "function-new", id: fnVal, target, ...span },
      {
        kind: "call",
        id: callVal,
        target: 3,
        arguments: [nId, fnVal],
        ...span,
      },
    );
    results.push(callVal);
  }
  if (options.escapeCallee === true) {
    const escId = nextId++;
    const holderId = nextId++;
    mainInsts.push(
      { kind: "function-new", id: escId, target: 3, ...span },
      {
        kind: "record-new",
        id: holderId,
        record: 1,
        arguments: [escId],
        ...span,
      },
      { kind: "store", slot: 2, value: holderId, ...span },
    );
  }
  if (options.unknownCaller === true) {
    const unknownCb = nextId++;
    const unknownCall = nextId++;
    mainInsts.push(
      { kind: "load", id: unknownCb, slot: 1, ...span },
      {
        kind: "call",
        id: unknownCall,
        target: 3,
        arguments: [nId, unknownCb],
        ...span,
      },
    );
    results.push(unknownCall);
  }
  let acc = results[0]!;
  for (let i = 1; i < results.length; i++) {
    const sum = nextId++;
    mainInsts.push({
      kind: "binary",
      id: sum,
      operator: "+",
      left: acc,
      right: results[i]!,
      ...span,
    });
    acc = sum;
  }
  const mainFn: FunctionIR = {
    id: 4,
    name: "main",
    exported: true,
    parameters: options.unknownCaller === true ? [0, 1] : [0],
    slots: ["number", "reference", "reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: mainInsts,
        terminator: { kind: "return", value: acc, ...span },
      },
    ],
  };

  return {
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "number", mutable: false }],
      },
      {
        byteLength: 24,
        fields: [{ offset: 16, type: "reference", mutable: false }],
      },
    ],
    functions: [cb0, cb1, cb2, callee, mainFn],
  };
}

test("closure-argument specialization clones hot callees per distinct lambda and inlines them", () => {
  const input = closureSpecModule();
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const res = devirtualizeClosureCalls(input, 1000000, true);
  assert.ok(res);
  assert.equal(res.specialized, 3);
  assert.equal(res.skipped ?? 0, 0);
  assert.equal(res.rewritten, 6);
  assert.ok(verify(res.module).ok, JSON.stringify(verify(res.module)));
  const clones = res.module.functions.filter((f) => f.name.includes("$spec$"));
  assert.equal(clones.length, 3);
  for (const clone of clones) {
    const ops = clone.blocks.flatMap((b) => b.instructions);
    assert.ok(!ops.some((op) => op.kind === "call-indirect"));
    assert.ok(ops.some((op) => op.kind === "call"));
  }
  // Full optimizeModule inlines the callbacks inside the clones into scalar ops.
  const optimized = optimizeModule(input, 20000000, {
    devirtualizeClosures: true,
    closedRecords: true,
  });
  assert.ok(
    verify(optimized.module).ok,
    JSON.stringify(verify(optimized.module)),
  );
  const mainFn = optimized.module.functions.find((f) => f.name === "main")!;
  const liveTargets = new Set(
    mainFn.blocks
      .flatMap((b) => b.instructions)
      .filter((op) => op.kind === "call")
      .map((op) => (op.kind === "call" ? op.target : -1)),
  );
  for (const targetId of liveTargets) {
    const targetFn = optimized.module.functions[targetId]!;
    const ops = targetFn.blocks.flatMap((b) => b.instructions);
    assert.ok(
      !ops.some((op) => op.kind === "call-indirect" || op.kind === "call"),
      `specialized clone ${targetFn.name} should have inlined callback body`,
    );
  }
});

test("closure-argument specialization handles environment-carrying closures via $direct twins", () => {
  const input = closureSpecModule({ withEnv: true });
  assert.ok(verify(input).ok, JSON.stringify(verify(input)));
  const res = devirtualizeClosureCalls(input, 1000000, true);
  assert.ok(res);
  assert.equal(res.specialized, 3);
  assert.equal(res.rewritten, 6);
  assert.ok(verify(res.module).ok, JSON.stringify(verify(res.module)));
  const clones = res.module.functions.filter((f) => f.name.includes("$spec$"));
  assert.equal(clones.length, 3);
  const directTwins = res.module.functions.filter((f) =>
    f.name.endsWith("$direct"),
  );
  assert.equal(directTwins.length, 3);
  for (const clone of clones) {
    const directCalls = clone.blocks
      .flatMap((b) => b.instructions)
      .filter((op) => op.kind === "call");
    assert.equal(directCalls.length, 1);
    assert.equal(
      directCalls[0]!.kind === "call" ? directCalls[0]!.arguments.length : 0,
      3,
      "env-carrying $direct twin call passes extracted closure environment",
    );
  }
});

test("closure-argument specialization retargets invariant self-recursion and skips mutating recursion", () => {
  const unchanged = closureSpecModule({ selfRecursive: "unchanged" });
  assert.ok(verify(unchanged).ok, JSON.stringify(verify(unchanged)));
  const resOk = devirtualizeClosureCalls(unchanged, 1000000, true);
  assert.ok(resOk);
  assert.equal(resOk.specialized, 3);
  assert.ok(verify(resOk.module).ok, JSON.stringify(verify(resOk.module)));
  for (const clone of resOk.module.functions.filter((f) =>
    f.name.includes("$spec$"),
  )) {
    const calls = clone.blocks
      .flatMap((b) => b.instructions)
      .filter((op) => op.kind === "call");
    assert.ok(
      calls.some((op) => op.kind === "call" && op.target === clone.id),
      "recursive call in clone should target clone itself",
    );
    assert.ok(
      !clone.blocks.some((b) =>
        b.instructions.some((op) => op.kind === "call-indirect"),
      ),
    );
  }

  const changed = closureSpecModule({ selfRecursive: "changed" });
  assert.ok(verify(changed).ok, JSON.stringify(verify(changed)));
  const resSkip = devirtualizeClosureCalls(changed, 1000000, true);
  assert.ok(resSkip);
  assert.equal(resSkip.specialized ?? 0, 0);
});

test("closure-argument specialization keeps generic callee for unknown callers and honors negative cases and budgets", () => {
  // Mixed known + unknown call sites: known sites specialize, unknown site keeps original.
  const mixed = closureSpecModule({ unknownCaller: true });
  assert.ok(verify(mixed).ok, JSON.stringify(verify(mixed)));
  const mixedRes = devirtualizeClosureCalls(mixed, 1000000, true);
  assert.ok(mixedRes);
  assert.equal(mixedRes.specialized, 3);
  assert.ok(
    verify(mixedRes.module).ok,
    JSON.stringify(verify(mixedRes.module)),
  );
  const mainCalls =
    mixedRes.module.functions[4]!.blocks[0]!.instructions.filter(
      (op) => op.kind === "call",
    );
  assert.equal(mainCalls.length, 4);
  assert.equal(
    mainCalls[3]!.kind === "call" ? mainCalls[3]!.target : -1,
    3,
    "unknown call site must still target original generic callee",
  );

  // Exported callee (when closedCalls is false) stays unspecialized.
  const exported = closureSpecModule({ exportedCallee: true });
  assert.ok(verify(exported).ok, JSON.stringify(verify(exported)));
  const expRes = devirtualizeClosureCalls(
    exported,
    1000000,
    true,
    undefined,
    undefined,
    false,
  );
  assert.ok(expRes);
  assert.equal(expRes.specialized ?? 0, 0);
  assert.equal(expRes.rewritten, 0);

  // Escaping callee (used as function-new target) stays unspecialized.
  const escaped = closureSpecModule({ escapeCallee: true });
  assert.ok(verify(escaped).ok, JSON.stringify(verify(escaped)));
  const escRes = devirtualizeClosureCalls(
    escaped,
    1000000,
    true,
    undefined,
    undefined,
    true,
  );
  assert.ok(escRes);
  assert.equal(escRes.specialized ?? 0, 0);

  // Per-callee clone budget limit reports skipped count and missed remark.
  const remarksPerCallee: { outcome: string; message: string }[] = [];
  const capped = devirtualizeClosureCalls(
    closureSpecModule(),
    1000000,
    true,
    (r) => remarksPerCallee.push(r),
    undefined,
    false,
    { maxClonesPerCallee: 2 },
  );
  assert.ok(capped);
  assert.equal(capped.specialized, 2);
  assert.equal(capped.skipped, 1);
  assert.ok(verify(capped.module).ok, JSON.stringify(verify(capped.module)));
  assert.ok(
    remarksPerCallee.some(
      (r) =>
        r.outcome === "missed" && r.message.includes("per-callee clone limit"),
    ),
  );

  // Module-growth budget limit reports skipped count and missed remark.
  const remarksGrowth: { outcome: string; message: string }[] = [];
  const growthCapped = devirtualizeClosureCalls(
    closureSpecModule(),
    1000000,
    true,
    (r) => remarksGrowth.push(r),
    undefined,
    false,
    { maxClonedInstructions: 120 },
  );
  assert.ok(growthCapped);
  assert.equal(growthCapped.specialized, 1);
  assert.equal(growthCapped.skipped, 2);
  assert.ok(
    remarksGrowth.some(
      (r) =>
        r.outcome === "missed" &&
        r.message.includes("module instruction growth budget"),
    ),
  );
});

test("devirtualizeClosureCalls devirtualizes and specializes known shorter-arity targets at prefixArity calls", () => {
  // fn 0: witness (number, number) -> number
  // fn 1: shorter target dbl(x: number) -> number
  // fn 2: HOF applyTwice(cb, x, i) calling cb(x, i) twice with prefixArity: true
  // fn 3: entry calling applyTwice(dbl, 5, 99) AND calling dbl directly via local closure
  const mod: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "witness",
        exported: false,
        parameters: [0, 1],
        slots: ["number", "number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [],
            terminator: { kind: "trap", ...span },
          },
        ],
      },
      {
        id: 1,
        name: "dbl",
        exported: false,
        parameters: [0],
        slots: ["number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "constant", id: 1, value: 2, ...span },
              {
                kind: "binary",
                id: 2,
                operator: "*",
                left: 0,
                right: 1,
                ...span,
              },
            ],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
      {
        id: 2,
        name: "applyTwice",
        exported: false,
        parameters: [0, 1, 2],
        slots: ["reference", "number", "number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              { kind: "load", id: 2, slot: 2, ...span },
              {
                kind: "call-indirect",
                prefixArity: true,
                id: 3,
                target: 0,
                callee: 0,
                arguments: [1, 2],
                ...span,
              },
              { kind: "load", id: 4, slot: 0, ...span },
              {
                kind: "call-indirect",
                prefixArity: true,
                id: 5,
                target: 0,
                callee: 4,
                arguments: [3, 2],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 5, ...span },
          },
        ],
      },
      {
        id: 3,
        name: "entry",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "function-new", id: 0, target: 1, ...span },
              { kind: "constant", id: 1, value: 5, ...span },
              { kind: "constant", id: 2, value: 99, ...span },
              { kind: "call", id: 3, target: 2, arguments: [0, 1, 2], ...span },
              {
                kind: "call-indirect",
                prefixArity: true,
                id: 4,
                target: 0,
                callee: 0,
                arguments: [3, 2],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 4, ...span },
          },
        ],
      },
    ],
  };
  assert.ok(verify(mod).ok, JSON.stringify(verify(mod)));
  const result = devirtualizeClosureCalls(mod, 100000, true);
  assert.ok(result);
  assert.ok(verify(result.module).ok, JSON.stringify(verify(result.module)));
  assert.equal(result.rewritten, 3);
  const directCalls = result.module.functions
    .flatMap((fn) => fn.blocks.flatMap((b) => b.instructions))
    .filter((op) => op.kind === "call" && op.target === 1);
  assert.equal(directCalls.length, 3);
  for (const call of directCalls) {
    assert.equal(call.kind, "call");
    if (call.kind === "call") assert.equal(call.arguments.length, 1);
  }
});

test("devirtualizeClosureCalls uses $direct$ref for proven reference receivers and keeps $direct for foreign receivers", () => {
  // Record 0: instance { value: number }.
  const records: NonNullable<ModuleIR["records"]> = [
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "number", mutable: false }],
    },
  ];
  // fn 0: method(k: number): number with receiverSlot=1:general and
  // receiverReference unboxing diamond into slot 2:optional-reference.
  const method: FunctionIR = {
    id: 0,
    name: "method",
    exported: false,
    parameters: [0],
    receiverSlot: 1,
    slots: ["number", "general", "optional-reference", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 1, ...span },
          { kind: "general-is", id: 1, value: 0, type: "object", ...span },
        ],
        terminator: {
          kind: "branch",
          condition: 1,
          consequent: 1,
          alternate: 2,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 2, slot: 1, ...span },
          {
            kind: "general-value",
            id: 3,
            value: 2,
            type: "reference",
            ...span,
          },
          { kind: "reference-wrap", id: 4, value: 3, ...span },
          { kind: "store", slot: 2, value: 4, ...span },
        ],
        terminator: { kind: "jump", target: 3, ...span },
      },
      {
        id: 2,
        instructions: [
          { kind: "reference-none", id: 5, ...span },
          { kind: "store", slot: 2, value: 5, ...span },
        ],
        terminator: { kind: "jump", target: 3, ...span },
      },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 6, slot: 2, ...span },
          { kind: "reference-value", id: 7, value: 6, ...span },
        ],
        terminator: {
          kind: "record",
          object: 7,
          record: 0,
          field: 0,
          operation: "read",
          slot: 3,
          consequent: 4,
          alternate: 5,
          ...span,
        },
      },
      {
        id: 4,
        instructions: [
          { kind: "load", id: 8, slot: 3, ...span },
          { kind: "load", id: 9, slot: 0, ...span },
          { kind: "binary", id: 10, operator: "*", left: 8, right: 9, ...span },
        ],
        terminator: { kind: "return", value: 10, ...span },
      },
      {
        id: 5,
        instructions: [],
        terminator: { kind: "trap", ...span },
      },
    ],
  };
  // fn 1: calls method with general-wrap(ref) -> $direct$ref passing raw ref.
  const callRef: FunctionIR = {
    id: 1,
    name: "callRef",
    exported: true,
    parameters: [0],
    slots: ["reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "function-new", id: 0, target: 0, ...span },
          { kind: "load", id: 1, slot: 0, ...span },
          { kind: "general-wrap", id: 2, value: 1, ...span },
          { kind: "constant", id: 3, value: 2, ...span },
          {
            kind: "call-indirect",
            id: 4,
            target: 0,
            callee: 0,
            receiver: 2,
            arguments: [3],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 4, ...span },
      },
    ],
  };
  // fn 2: calls method with a foreign general receiver -> $direct taking general.
  const callForeign: FunctionIR = {
    id: 2,
    name: "callForeign",
    exported: true,
    parameters: [0],
    slots: ["general"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "function-new", id: 0, target: 0, ...span },
          { kind: "load", id: 1, slot: 0, ...span },
          { kind: "constant", id: 2, value: 2, ...span },
          {
            kind: "call-indirect",
            id: 3,
            target: 0,
            callee: 0,
            receiver: 1,
            arguments: [2],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 3, ...span },
      },
    ],
  };
  const mod: ModuleIR = { records, functions: [method, callRef, callForeign] };
  assert.ok(verify(mod).ok, JSON.stringify(verify(mod)));
  const result = devirtualizeClosureCalls(mod, 100000, true);
  assert.ok(result);
  assert.ok(verify(result.module).ok, JSON.stringify(verify(result.module)));
  const refTwin = result.module.functions.find(
    (f) => f.name === "method$direct$ref",
  );
  const genTwin = result.module.functions.find(
    (f) => f.name === "method$direct",
  );
  assert.ok(refTwin, "expected $direct$ref twin");
  assert.ok(genTwin, "expected $direct general twin");
  assert.equal(refTwin.slots[refTwin.parameters[1]!], "reference");
  assert.equal(genTwin.slots[genTwin.parameters[1]!], "general");
  // $direct$ref folded general-is, general-value, reference-wrap, reference-none,
  // and reference-value completely.
  for (const b of refTwin.blocks) {
    for (const op of b.instructions) {
      assert.notEqual(op.kind, "general-is");
      assert.notEqual(op.kind, "general-value");
      assert.notEqual(op.kind, "reference-wrap");
      assert.notEqual(op.kind, "reference-none");
      assert.notEqual(op.kind, "reference-value");
    }
  }
  const refCall = result.module.functions[1]!.blocks[0]!.instructions.find(
    (op) => op.kind === "call",
  );
  assert.ok(refCall?.kind === "call");
  assert.equal(refCall.target, refTwin.id);
  // Raw reference (id 1) passed directly instead of general-wrap (id 2).
  assert.deepEqual(refCall.arguments, [3, 1]);
  const foreignCall = result.module.functions[2]!.blocks[0]!.instructions.find(
    (op) => op.kind === "call",
  );
  assert.ok(foreignCall?.kind === "call");
  assert.equal(foreignCall.target, genTwin.id);
  assert.deepEqual(foreignCall.arguments, [2, 1]);
});

test("devirtualizeClosureCalls tail-merges hierarchy arms resolving to the same direct twin", () => {
  // Record 0: Base.prototype { scaled: reference }
  // Record 1: SubA { proto: reference }
  // Record 2: SubB { proto: reference }
  const records: NonNullable<ModuleIR["records"]> = [
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "reference", mutable: false }],
    },
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "reference", mutable: false }],
    },
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "reference", mutable: false }],
    },
  ];
  const scaled: FunctionIR = {
    id: 0,
    name: "scaled",
    exported: false,
    parameters: [0],
    receiverSlot: 1,
    slots: ["number", "general"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        terminator: { kind: "return", value: 0, ...span },
      },
    ],
  };
  const init: FunctionIR = {
    id: 1,
    name: "init",
    exported: true,
    parameters: [],
    slots: [],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "function-new", id: 0, target: 0, ...span },
          { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
          { kind: "record-new", id: 2, record: 1, arguments: [1], ...span },
          { kind: "record-new", id: 3, record: 2, arguments: [1], ...span },
        ],
        terminator: { kind: "return", value: 2, ...span },
      },
    ],
  };
  // run(s): checks SubA -> proto -> scaled (b3), else SubB -> proto -> scaled (b6),
  // both calling the same target with (2, general-wrap(s)) and jumping to b7.
  const run: FunctionIR = {
    id: 2,
    name: "run",
    exported: true,
    parameters: [0],
    slots: [
      "reference",
      "reference",
      "reference",
      "reference",
      "reference",
      "number",
    ],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 0,
          record: 1,
          field: 0,
          operation: "read",
          slot: 1,
          consequent: 1,
          alternate: 4,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "load", id: 1, slot: 1, ...span }],
        terminator: {
          kind: "record",
          object: 1,
          record: 0,
          field: 0,
          operation: "read",
          slot: 2,
          consequent: 2,
          alternate: 3,
          ...span,
        },
      },
      {
        id: 2,
        instructions: [
          { kind: "constant", id: 2, value: 2, ...span },
          { kind: "load", id: 3, slot: 0, ...span },
          { kind: "general-wrap", id: 4, value: 3, ...span },
          { kind: "load", id: 5, slot: 2, ...span },
          {
            kind: "call-indirect",
            id: 6,
            target: 0,
            callee: 5,
            receiver: 4,
            arguments: [2],
            ...span,
          },
          { kind: "store", slot: 5, value: 6, ...span },
        ],
        terminator: { kind: "jump", target: 7, ...span },
      },
      {
        id: 3,
        instructions: [],
        terminator: { kind: "trap", ...span },
      },
      {
        id: 4,
        instructions: [{ kind: "load", id: 7, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 7,
          record: 2,
          field: 0,
          operation: "read",
          slot: 3,
          consequent: 5,
          alternate: 8,
          ...span,
        },
      },
      {
        id: 5,
        instructions: [{ kind: "load", id: 8, slot: 3, ...span }],
        terminator: {
          kind: "record",
          object: 8,
          record: 0,
          field: 0,
          operation: "read",
          slot: 4,
          consequent: 6,
          alternate: 8,
          ...span,
        },
      },
      {
        id: 6,
        instructions: [
          { kind: "constant", id: 9, value: 2, ...span },
          { kind: "load", id: 10, slot: 0, ...span },
          { kind: "general-wrap", id: 11, value: 10, ...span },
          { kind: "load", id: 12, slot: 4, ...span },
          {
            kind: "call-indirect",
            id: 13,
            target: 0,
            callee: 12,
            receiver: 11,
            arguments: [9],
            ...span,
          },
          { kind: "store", slot: 5, value: 13, ...span },
        ],
        terminator: { kind: "jump", target: 7, ...span },
      },
      {
        id: 7,
        instructions: [{ kind: "load", id: 14, slot: 5, ...span }],
        terminator: { kind: "return", value: 14, ...span },
      },
      {
        id: 8,
        instructions: [],
        terminator: { kind: "trap", ...span },
      },
    ],
  };
  const mod: ModuleIR = { records, functions: [scaled, init, run] };
  assert.ok(verify(mod).ok, JSON.stringify(verify(mod)));
  const result = devirtualizeClosureCalls(mod, 100000, true);
  assert.ok(result);
  assert.ok(verify(result.module).ok, JSON.stringify(verify(result.module)));
  const refTwin = result.module.functions.find(
    (f) => f.name === "scaled$direct$ref",
  );
  assert.ok(refTwin);
  const runCalls = result.module.functions[2]!.blocks.flatMap((b) =>
    b.instructions.filter((op) => op.kind === "call"),
  );
  // Both SubA and SubB arms tail-merged into a single call site.
  assert.equal(runCalls.length, 1);
  assert.equal(runCalls[0]?.kind === "call" && runCalls[0].target, refTwin.id);
});

test("pruneDeadRecordReads drops dead prototype-link and method-field reads while keeping instance guards and open records", () => {
  // Record 0: Base.proto { method: reference }
  // Record 1: Sub.proto { parent: reference }
  // Record 2: Sub { proto: reference, value: number }
  // Record 3: Other { proto: reference, value: number }
  const records: NonNullable<ModuleIR["records"]> = [
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "reference", mutable: true }],
    },
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "reference", mutable: false }],
    },
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "number", mutable: false },
      ],
    },
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "number", mutable: false },
      ],
    },
  ];
  const fn0: FunctionIR = {
    id: 0,
    name: "m",
    exported: false,
    parameters: [],
    slots: [],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "constant", id: 0, value: 1, ...span }],
        terminator: { kind: "return", value: 0, ...span },
      },
    ],
  };
  // Dead unreachable define helper taking an unknown param: must not poison
  // closed-world field layouts for reachable allocations.
  const deadDefine: FunctionIR = {
    id: 1,
    name: "deadDefine",
    exported: false,
    parameters: [0],
    slots: ["reference"],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "record-new", id: 1, record: 1, arguments: [0], ...span },
        ],
        terminator: { kind: "return", value: 1, ...span },
      },
    ],
  };
  const init: FunctionIR = {
    id: 2,
    name: "init",
    exported: true,
    parameters: [],
    slots: [],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "function-new", id: 0, target: 0, ...span },
          { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
          { kind: "record-new", id: 2, record: 1, arguments: [1], ...span },
          { kind: "constant", id: 3, value: 42, ...span },
          { kind: "record-new", id: 4, record: 2, arguments: [2, 3], ...span },
          { kind: "record-new", id: 5, record: 3, arguments: [2, 3], ...span },
        ],
        terminator: { kind: "return", value: 4, ...span },
      },
    ],
  };
  // dispatch(obj): checks obj is Sub (r2 -> proto slot 1), reads r1.f0 -> slot 2,
  // reads r0.f0 -> slot 3 (dead!), returns 7; else checks Other (r3) -> returns 9.
  const dispatch: FunctionIR = {
    id: 3,
    name: "dispatch",
    exported: true,
    parameters: [0],
    slots: ["reference", "reference", "reference", "reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 0,
          record: 2,
          field: 0,
          operation: "read",
          slot: 1,
          consequent: 1,
          alternate: 4,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "load", id: 1, slot: 1, ...span }],
        terminator: {
          kind: "record",
          object: 1,
          record: 1,
          field: 0,
          operation: "read",
          slot: 2,
          consequent: 2,
          alternate: 6,
          ...span,
        },
      },
      {
        id: 2,
        instructions: [{ kind: "load", id: 2, slot: 2, ...span }],
        terminator: {
          kind: "record",
          object: 2,
          record: 0,
          field: 0,
          operation: "read",
          slot: 3,
          consequent: 3,
          alternate: 6,
          ...span,
        },
      },
      {
        id: 3,
        instructions: [{ kind: "constant", id: 3, value: 7, ...span }],
        terminator: { kind: "return", value: 3, ...span },
      },
      {
        id: 4,
        instructions: [{ kind: "load", id: 4, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 4,
          record: 3,
          field: 0,
          operation: "read",
          slot: 1,
          consequent: 5,
          alternate: 6,
          ...span,
        },
      },
      {
        id: 5,
        instructions: [{ kind: "constant", id: 5, value: 9, ...span }],
        terminator: { kind: "return", value: 5, ...span },
      },
      {
        id: 6,
        instructions: [],
        terminator: { kind: "trap", ...span },
      },
    ],
  };
  const mod: ModuleIR = {
    records,
    functions: [fn0, deadDefine, init, dispatch],
  };
  assert.ok(verify(mod).ok, JSON.stringify(verify(mod)));

  const pruned = pruneDeadRecordReads(
    mod,
    100000,
    undefined,
    undefined,
    [2, 3],
  );
  assert.ok(pruned);
  assert.equal(pruned.rewritten, 2);
  assert.ok(verify(pruned.module).ok, JSON.stringify(verify(pruned.module)));
  const remainingRecordTerms = pruned.module.functions[3]!.blocks.map(
    (b) => b.terminator,
  ).filter((t) => t.kind === "record");
  // Both prototype-link (r1) and method-field (r0) reads dropped; instance
  // guards for polymorphic Sub (r2) and Other (r3) remain.
  assert.deepEqual(
    remainingRecordTerms.map((t) => t.record),
    [2, 3],
  );

  // With record 1 open, neither r1 nor r0 (derived from r1.f0) may be dropped.
  const openPruned = pruneDeadRecordReads(mod, 100000, undefined, new Set([1]));
  assert.ok(openPruned);
  assert.equal(openPruned.rewritten, 0);
});

test("post-prune dead-read removal and inline round inlines shrunken $direct$ref twin and threads duplicate guards", () => {
  // Models a concrete-base class hierarchy where `scaled` starts with dead
  // own-override `record-has` branches that keep it above the inline budget
  // until `prune-unallocated-records` + `pruneDeadRecordReads` shrink it, then
  // the post-prune inline round inlines `scaled$direct$ref` into `run` and
  // threads the duplicate instance-descriptor checks.
  const records: NonNullable<ModuleIR["records"]> = [
    // r0: Base.proto { area, scaled }
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "reference", mutable: false },
      ],
    },
    // r1: Sub.proto { area, parent }
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "reference", mutable: false },
      ],
    },
    // r2: Base instance { ownShadow (optional), proto }
    {
      byteLength: 32,
      fields: [
        {
          offset: 8,
          type: "optional-reference",
          mutable: true,
          presenceOffset: 16,
        },
        { offset: 24, type: "reference", mutable: false },
      ],
    },
    // r3: Sub instance { ownShadow (optional), proto, r: number }
    {
      byteLength: 40,
      fields: [
        {
          offset: 8,
          type: "optional-reference",
          mutable: true,
          presenceOffset: 16,
        },
        { offset: 24, type: "reference", mutable: false },
        { offset: 32, type: "number", mutable: false },
      ],
    },
  ];
  // fn 0: Base.area() -> 0
  const baseArea: FunctionIR = {
    id: 0,
    name: "baseArea",
    exported: false,
    parameters: [],
    receiverSlot: 0,
    slots: ["general"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "constant", id: 0, value: 0, ...span }],
        terminator: { kind: "return", value: 0, ...span },
      },
    ],
  };
  // fn 1: Sub.area() -> this.r
  const subArea: FunctionIR = {
    id: 1,
    name: "subArea",
    exported: false,
    parameters: [],
    receiverSlot: 0,
    slots: ["general", "optional-reference", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "general-is", id: 1, value: 0, type: "object", ...span },
        ],
        terminator: {
          kind: "branch",
          condition: 1,
          consequent: 1,
          alternate: 2,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 2, slot: 0, ...span },
          {
            kind: "general-value",
            id: 3,
            value: 2,
            type: "reference",
            ...span,
          },
          { kind: "reference-wrap", id: 4, value: 3, ...span },
          { kind: "store", slot: 1, value: 4, ...span },
        ],
        terminator: { kind: "jump", target: 3, ...span },
      },
      {
        id: 2,
        instructions: [
          { kind: "reference-none", id: 5, ...span },
          { kind: "store", slot: 1, value: 5, ...span },
        ],
        terminator: { kind: "jump", target: 3, ...span },
      },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 6, slot: 1, ...span },
          { kind: "reference-value", id: 7, value: 6, ...span },
        ],
        terminator: {
          kind: "record",
          object: 7,
          record: 3,
          field: 2,
          operation: "read",
          slot: 2,
          consequent: 4,
          alternate: 5,
          ...span,
        },
      },
      {
        id: 4,
        instructions: [{ kind: "load", id: 8, slot: 2, ...span }],
        terminator: { kind: "return", value: 8, ...span },
      },
      {
        id: 5,
        instructions: [],
        terminator: { kind: "trap", ...span },
      },
    ],
  };
  // fn 2: Base.scaled(k) with receiverReference unboxing and Base/Sub dispatch.
  const scaled: FunctionIR = {
    id: 2,
    name: "scaled",
    exported: false,
    parameters: [0],
    receiverSlot: 1,
    slots: [
      "number",
      "general",
      "optional-reference",
      "reference",
      "reference",
      "reference",
      "reference",
      "number",
    ],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 1, ...span },
          { kind: "general-is", id: 1, value: 0, type: "object", ...span },
        ],
        terminator: {
          kind: "branch",
          condition: 1,
          consequent: 1,
          alternate: 2,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 2, slot: 1, ...span },
          {
            kind: "general-value",
            id: 3,
            value: 2,
            type: "reference",
            ...span,
          },
          { kind: "reference-wrap", id: 4, value: 3, ...span },
          { kind: "store", slot: 2, value: 4, ...span },
        ],
        terminator: { kind: "jump", target: 3, ...span },
      },
      {
        id: 2,
        instructions: [
          { kind: "reference-none", id: 5, ...span },
          { kind: "store", slot: 2, value: 5, ...span },
        ],
        terminator: { kind: "jump", target: 3, ...span },
      },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 6, slot: 2, ...span },
          { kind: "reference-value", id: 7, value: 6, ...span },
        ],
        terminator: {
          kind: "record",
          object: 7,
          record: 2,
          field: 1,
          operation: "read",
          slot: 3,
          consequent: 4,
          alternate: 6,
          ...span,
        },
      },
      {
        id: 4,
        instructions: [{ kind: "load", id: 8, slot: 3, ...span }],
        terminator: {
          kind: "record",
          object: 8,
          record: 0,
          field: 0,
          operation: "read",
          slot: 4,
          consequent: 5,
          alternate: 10,
          ...span,
        },
      },
      {
        id: 5,
        instructions: [
          { kind: "load", id: 9, slot: 2, ...span },
          { kind: "reference-value", id: 10, value: 9, ...span },
          { kind: "general-wrap", id: 11, value: 10, ...span },
          { kind: "load", id: 12, slot: 4, ...span },
          {
            kind: "call-indirect",
            id: 13,
            target: 0,
            callee: 12,
            receiver: 11,
            arguments: [],
            ...span,
          },
          { kind: "store", slot: 7, value: 13, ...span },
        ],
        terminator: { kind: "jump", target: 9, ...span },
      },
      {
        id: 6,
        instructions: [
          { kind: "load", id: 14, slot: 2, ...span },
          { kind: "reference-value", id: 15, value: 14, ...span },
        ],
        terminator: {
          kind: "record",
          object: 15,
          record: 3,
          field: 1,
          operation: "read",
          slot: 5,
          consequent: 7,
          alternate: 10,
          ...span,
        },
      },
      {
        id: 7,
        instructions: [{ kind: "load", id: 16, slot: 5, ...span }],
        terminator: {
          kind: "record",
          object: 16,
          record: 1,
          field: 0,
          operation: "read",
          slot: 6,
          consequent: 8,
          alternate: 10,
          ...span,
        },
      },
      {
        id: 8,
        instructions: [
          { kind: "load", id: 17, slot: 2, ...span },
          { kind: "reference-value", id: 18, value: 17, ...span },
          { kind: "general-wrap", id: 19, value: 18, ...span },
          { kind: "load", id: 20, slot: 6, ...span },
          {
            kind: "call-indirect",
            id: 21,
            target: 0,
            callee: 20,
            receiver: 19,
            arguments: [],
            ...span,
          },
          { kind: "store", slot: 7, value: 21, ...span },
        ],
        terminator: { kind: "jump", target: 9, ...span },
      },
      {
        id: 9,
        instructions: [
          { kind: "load", id: 22, slot: 7, ...span },
          { kind: "load", id: 23, slot: 0, ...span },
          {
            kind: "binary",
            id: 24,
            operator: "*",
            left: 22,
            right: 23,
            ...span,
          },
        ],
        terminator: { kind: "return", value: 24, ...span },
      },
      {
        id: 10,
        instructions: [],
        terminator: { kind: "trap", ...span },
      },
    ],
  };
  // fn 3: init() allocates Base.proto, Sub.proto, Base, Sub.
  const init: FunctionIR = {
    id: 3,
    name: "init",
    exported: true,
    parameters: [],
    slots: [],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "function-new", id: 0, target: 0, ...span },
          { kind: "function-new", id: 1, target: 1, ...span },
          { kind: "function-new", id: 2, target: 2, ...span },
          { kind: "record-new", id: 3, record: 0, arguments: [0, 2], ...span },
          { kind: "record-new", id: 4, record: 1, arguments: [1, 3], ...span },
          {
            kind: "record-new",
            id: 5,
            record: 2,
            arguments: [undefined, 3],
            ...span,
          },
          { kind: "constant", id: 6, value: 5, ...span },
          {
            kind: "record-new",
            id: 7,
            record: 3,
            arguments: [undefined, 4, 6],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 7, ...span },
      },
    ],
  };
  // fn 4: run(s) dispatches s.scaled(2) across Base (r2) and Sub (r3) with
  // never-written ownShadow `record-has` checks.
  const run: FunctionIR = {
    id: 4,
    name: "run",
    exported: true,
    parameters: [0],
    slots: [
      "reference",
      "reference",
      "reference",
      "reference",
      "reference",
      "reference",
      "optional-reference",
      "number",
    ],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 0,
          record: 2,
          field: 1,
          operation: "read",
          slot: 1,
          consequent: 1,
          alternate: 5,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 1, slot: 0, ...span },
          {
            kind: "record-has",
            id: 2,
            object: 1,
            record: 2,
            field: 0,
            ...span,
          },
        ],
        terminator: {
          kind: "branch",
          condition: 2,
          consequent: 2,
          alternate: 3,
          ...span,
        },
      },
      {
        id: 2,
        instructions: [{ kind: "load", id: 3, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 3,
          record: 2,
          field: 0,
          operation: "read",
          slot: 6,
          consequent: 11,
          alternate: 13,
          ...span,
        },
      },
      {
        id: 3,
        instructions: [{ kind: "load", id: 4, slot: 1, ...span }],
        terminator: {
          kind: "record",
          object: 4,
          record: 0,
          field: 1,
          operation: "read",
          slot: 2,
          consequent: 4,
          alternate: 13,
          ...span,
        },
      },
      {
        id: 4,
        instructions: [
          { kind: "constant", id: 5, value: 2, ...span },
          { kind: "load", id: 6, slot: 0, ...span },
          { kind: "general-wrap", id: 7, value: 6, ...span },
          { kind: "load", id: 8, slot: 2, ...span },
          {
            kind: "call-indirect",
            id: 9,
            target: 2,
            callee: 8,
            receiver: 7,
            arguments: [5],
            ...span,
          },
          { kind: "store", slot: 7, value: 9, ...span },
        ],
        terminator: { kind: "jump", target: 12, ...span },
      },
      {
        id: 5,
        instructions: [{ kind: "load", id: 10, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 10,
          record: 3,
          field: 1,
          operation: "read",
          slot: 3,
          consequent: 6,
          alternate: 13,
          ...span,
        },
      },
      {
        id: 6,
        instructions: [
          { kind: "load", id: 11, slot: 0, ...span },
          {
            kind: "record-has",
            id: 12,
            object: 11,
            record: 3,
            field: 0,
            ...span,
          },
        ],
        terminator: {
          kind: "branch",
          condition: 12,
          consequent: 7,
          alternate: 8,
          ...span,
        },
      },
      {
        id: 7,
        instructions: [{ kind: "load", id: 13, slot: 0, ...span }],
        terminator: {
          kind: "record",
          object: 13,
          record: 3,
          field: 0,
          operation: "read",
          slot: 6,
          consequent: 11,
          alternate: 13,
          ...span,
        },
      },
      {
        id: 8,
        instructions: [{ kind: "load", id: 14, slot: 3, ...span }],
        terminator: {
          kind: "record",
          object: 14,
          record: 1,
          field: 1,
          operation: "read",
          slot: 4,
          consequent: 9,
          alternate: 13,
          ...span,
        },
      },
      {
        id: 9,
        instructions: [{ kind: "load", id: 15, slot: 4, ...span }],
        terminator: {
          kind: "record",
          object: 15,
          record: 0,
          field: 1,
          operation: "read",
          slot: 5,
          consequent: 10,
          alternate: 13,
          ...span,
        },
      },
      {
        id: 10,
        instructions: [
          { kind: "constant", id: 16, value: 2, ...span },
          { kind: "load", id: 17, slot: 0, ...span },
          { kind: "general-wrap", id: 18, value: 17, ...span },
          { kind: "load", id: 19, slot: 5, ...span },
          {
            kind: "call-indirect",
            id: 20,
            target: 2,
            callee: 19,
            receiver: 18,
            arguments: [16],
            ...span,
          },
          { kind: "store", slot: 7, value: 20, ...span },
        ],
        terminator: { kind: "jump", target: 12, ...span },
      },
      {
        id: 11,
        instructions: [
          { kind: "constant", id: 21, value: 2, ...span },
          { kind: "load", id: 22, slot: 0, ...span },
          { kind: "general-wrap", id: 23, value: 22, ...span },
          { kind: "load", id: 24, slot: 6, ...span },
          { kind: "reference-value", id: 25, value: 24, ...span },
          {
            kind: "call-indirect",
            id: 26,
            target: 2,
            callee: 25,
            receiver: 23,
            arguments: [21],
            ...span,
          },
          { kind: "store", slot: 7, value: 26, ...span },
        ],
        terminator: { kind: "jump", target: 12, ...span },
      },
      {
        id: 12,
        instructions: [{ kind: "load", id: 27, slot: 7, ...span }],
        terminator: { kind: "return", value: 27, ...span },
      },
      {
        id: 13,
        instructions: [],
        terminator: { kind: "trap", ...span },
      },
    ],
  };
  const mod: ModuleIR = {
    records,
    functions: [baseArea, subArea, scaled, init, run],
  };
  assert.ok(verify(mod).ok, JSON.stringify(verify(mod)));
  const remarks: OptimizationRemark[] = [];
  const optimized = optimizeModule(mod, 20000000, {
    devirtualizeClosures: true,
    closedRecords: true,
    observer: { remark: (r) => remarks.push(r) },
  });
  assert.ok(
    verify(optimized.module).ok,
    JSON.stringify(verify(optimized.module)),
  );
  const optRun = optimized.module.functions[4]!;
  // Zero calls, zero call-indirect, zero general-wrap, zero prototype reads
  // (r0, r1) remain in `run`.
  for (const b of optRun.blocks) {
    for (const op of b.instructions) {
      assert.notEqual(op.kind, "call");
      assert.notEqual(op.kind, "call-indirect");
      assert.notEqual(op.kind, "general-wrap");
    }
    if (b.terminator.kind === "record") {
      assert.ok(
        b.terminator.record === 2 || b.terminator.record === 3,
        "only instance-descriptor guards should remain, saw r" +
          String(b.terminator.record),
      );
    }
  }
  // Inline remark confirms `scaled$direct$ref` was inlined into `run`.
  assert.ok(
    remarks.some(
      (r) =>
        r.pass === "inline-small-functions" &&
        r.outcome === "applied" &&
        r.function === "run" &&
        r.message.includes("scaled$direct$ref"),
    ),
    "expected inline remark for scaled$direct$ref into run",
  );
  // Instance guards threaded past the duplicate inner dispatch (only 2 record
  // terminators left: one for Base r2, one for Sub r3).
  const recordGuards = optRun.blocks.filter(
    (b) => b.terminator.kind === "record",
  );
  assert.equal(recordGuards.length, 2);
});

test("threadRecordGuardsInFunction does not thread when record read overwrites its own object slot", () => {
  const records: NonNullable<ModuleIR["records"]> = [
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "reference", mutable: false }],
    },
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "number", mutable: false }],
    },
  ];
  const fn: FunctionIR = {
    id: 0,
    name: "walk",
    exported: true,
    parameters: [0],
    slots: ["reference", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        // Overwrites slot 0 with r0.f0 (a different record, r1!) on consequent.
        terminator: {
          kind: "record",
          object: 0,
          record: 0,
          field: 0,
          operation: "read",
          slot: 0,
          consequent: 1,
          alternate: 3,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "load", id: 1, slot: 0, ...span }],
        // Tests the newly loaded child in slot 0 against r1: must NOT be skipped.
        terminator: {
          kind: "record",
          object: 1,
          record: 1,
          field: 0,
          operation: "read",
          slot: 1,
          consequent: 2,
          alternate: 3,
          ...span,
        },
      },
      {
        id: 2,
        instructions: [{ kind: "load", id: 2, slot: 1, ...span }],
        terminator: { kind: "return", value: 2, ...span },
      },
      {
        id: 3,
        instructions: [{ kind: "constant", id: 3, value: -1, ...span }],
        terminator: { kind: "return", value: 3, ...span },
      },
    ],
  };
  const mod: ModuleIR = { records, functions: [fn] };
  assert.ok(verify(mod).ok, JSON.stringify(verify(mod)));
  const threaded = threadRecordGuardsInFunction(fn, records, 10000);
  assert.ok(threaded !== undefined);
  assert.equal(threaded.rewritten, 0);
  const b0 = threaded.fn.blocks[0]!;
  assert.equal(b0.terminator.kind, "record");
  assert.equal(b0.terminator.consequent, 1);
});

test("pruneDeadRecordReads scans non-exported worker functions so polymorphic writes stay unknown", () => {
  const records: NonNullable<ModuleIR["records"]> = [
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "number", mutable: false }],
    },
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "number", mutable: false }],
    },
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "reference", mutable: false }],
    },
  ];
  // Main exported function only constructs r2 with r0 in f0.
  const mainFn: FunctionIR = {
    id: 0,
    name: "main",
    exported: true,
    parameters: [0],
    slots: ["reference", "reference", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 1, ...span },
          { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
          { kind: "record-new", id: 2, record: 2, arguments: [1], ...span },
          { kind: "load", id: 3, slot: 0, ...span },
        ],
        terminator: {
          kind: "record",
          object: 3,
          record: 2,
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
        instructions: [{ kind: "load", id: 4, slot: 1, ...span }],
        // If r2.f0 were wrongly proven to be r0, this dead read of r0 would be dropped.
        terminator: {
          kind: "record",
          object: 4,
          record: 0,
          field: 0,
          operation: "read",
          slot: 2,
          consequent: 2,
          alternate: 3,
          ...span,
        },
      },
      {
        id: 2,
        instructions: [{ kind: "constant", id: 5, value: 0, ...span }],
        terminator: { kind: "return", value: 5, ...span },
      },
      {
        id: 3,
        instructions: [{ kind: "constant", id: 6, value: 1, ...span }],
        terminator: { kind: "return", value: 6, ...span },
      },
    ],
  };
  // Non-exported worker entrypoint constructs r2 with r1 in f0.
  const workerFn: FunctionIR = {
    id: 1,
    name: "workerEntry",
    exported: false,
    parameters: [],
    slots: ["reference"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 2, ...span },
          { kind: "record-new", id: 1, record: 1, arguments: [0], ...span },
          { kind: "record-new", id: 2, record: 2, arguments: [1], ...span },
          { kind: "store", slot: 0, value: 2, ...span },
        ],
        terminator: { kind: "return", value: undefined, ...span },
      },
    ],
  };
  const mod: ModuleIR = { records, functions: [mainFn, workerFn] };
  assert.ok(verify(mod).ok, JSON.stringify(verify(mod)));
  const pruned = pruneDeadRecordReads(mod, 100000);
  assert.ok(pruned !== undefined);
  assert.equal(pruned.rewritten, 0);
  assert.equal(
    pruned.module.functions[0]!.blocks[1]!.terminator.kind,
    "record",
  );
});

test("devirtualizeClosures tracks optional-reference record fields initialized to reference-none", () => {
  const span = { start: 0, end: 1 };
  const records: RecordLayout[] = [
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "optional-reference", mutable: true }],
    },
  ];
  const hookFn: FunctionIR = {
    id: 0,
    name: "hookImpl",
    exported: false,
    parameters: [0],
    slots: ["number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "constant", id: 1, value: 1, ...span },
          { kind: "binary", id: 2, operator: "+", left: 0, right: 1, ...span },
        ],
        terminator: { kind: "return", value: 2, ...span },
      },
    ],
  };
  const makeAgent: FunctionIR = {
    id: 1,
    name: "makeAgent",
    exported: false,
    parameters: [],
    slots: [],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "reference-none", id: 0, ...span },
          { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
        ],
        terminator: { kind: "return", value: 1, ...span },
      },
    ],
  };
  const mainFn: FunctionIR = {
    id: 2,
    name: "main",
    exported: true,
    parameters: [0],
    slots: ["number", "reference", "optional-reference", "reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "call", id: 0, target: 1, arguments: [], ...span },
          { kind: "store", slot: 1, value: 0, ...span },
          { kind: "function-new", id: 1, target: 0, ...span },
          { kind: "reference-wrap", id: 2, value: 1, ...span },
          { kind: "store", slot: 2, value: 2, ...span },
        ],
        terminator: {
          kind: "record",
          operation: "write",
          object: 0,
          record: 0,
          field: 0,
          slot: 2,
          consequent: 1,
          alternate: 4,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "load", id: 3, slot: 1, ...span }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 3,
          record: 0,
          field: 0,
          slot: 2,
          consequent: 2,
          alternate: 4,
          ...span,
        },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 4, slot: 2, ...span },
          { kind: "reference-none", id: 5, ...span },
          {
            kind: "binary",
            id: 6,
            operator: "!==",
            left: 4,
            right: 5,
            ...span,
          },
        ],
        terminator: {
          kind: "branch",
          condition: 6,
          consequent: 3,
          alternate: 4,
          ...span,
        },
      },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 7, slot: 2, ...span },
          { kind: "reference-value", id: 8, value: 7, ...span },
          { kind: "load", id: 9, slot: 0, ...span },
          {
            kind: "call-indirect",
            id: 10,
            callee: 8,
            target: 0,
            arguments: [9],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 10, ...span },
      },
      {
        id: 4,
        instructions: [],
        terminator: { kind: "trap", ...span },
      },
    ],
  };
  const mod: ModuleIR = { records, functions: [hookFn, makeAgent, mainFn] };
  assert.ok(verify(mod).ok, JSON.stringify(verify(mod)));
  const optimized = optimizeModule(mod, 20000000, {
    devirtualizeClosures: true,
    closedRecords: true,
  });
  assert.ok(
    verify(optimized.module).ok,
    JSON.stringify(verify(optimized.module)),
  );
  const optMain = optimized.module.functions[2]!;
  for (const b of optMain.blocks) {
    for (const op of b.instructions) {
      assert.notEqual(
        op.kind,
        "call-indirect",
        "optional-reference field hook should devirtualize",
      );
    }
  }
});

test("devirtualizeClosures devirtualizes discardResult calls to non-void targets", () => {
  const targetFn: FunctionIR = {
    id: 0,
    name: "nonVoidTarget",
    exported: false,
    parameters: [0],
    slots: ["number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
        terminator: { kind: "return", value: 0, ...span },
      },
    ],
  };
  const voidWitness: FunctionIR = {
    id: 1,
    name: "voidWitness",
    exported: false,
    parameters: [0],
    slots: ["number"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...span },
      },
    ],
  };
  const callerFn: FunctionIR = {
    id: 2,
    name: "caller",
    exported: true,
    parameters: [0],
    slots: ["number"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "function-new", id: 0, target: 0, ...span },
          { kind: "load", id: 1, slot: 0, ...span },
          {
            kind: "call-indirect",
            id: undefined,
            callee: 0,
            target: 1,
            arguments: [1],
            discardResult: true,
            ...span,
          },
        ],
        terminator: { kind: "return", value: undefined, ...span },
      },
    ],
  };
  const mod: ModuleIR = { functions: [targetFn, voidWitness, callerFn] };
  assert.ok(verify(mod).ok, JSON.stringify(verify(mod)));
  const res = devirtualizeClosureCalls(mod, 100000, true);
  assert.ok(res !== undefined && res.rewritten === 1);
  assert.ok(verify(res.module).ok, JSON.stringify(verify(res.module)));
  const optCaller = res.module.functions[2]!;
  assert.ok(
    optCaller.blocks.every((b) =>
      b.instructions.every((op) => op.kind !== "call-indirect"),
    ),
  );
});
