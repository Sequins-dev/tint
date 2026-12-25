import { test } from "node:test";
import assert from "node:assert/strict";
import {
  verify,
  type ModuleIR,
  type FunctionIR,
  type Instruction,
} from "@tint/ir/scalar";
import {
  optimizeModule,
  runFunctionLocalCleanup,
} from "../src/optimization/index.ts";
const span = { start: 2, end: 7 };
function module(
  instructions: readonly Instruction[],
  result: number,
): ModuleIR {
  return {
    functions: [
      {
        id: 0,
        name: "run",
        exported: true,
        parameters: [],
        slots: ["number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions,
            terminator: { kind: "return", value: result, ...span },
          },
        ],
      },
    ],
  };
}
test("constant folding and local propagation preserve IDs and spans", () => {
  const input = module(
    [
      { kind: "constant", id: 0, value: 6, ...span },
      { kind: "store", slot: 0, value: 0, ...span },
      { kind: "load", id: 1, slot: 0, ...span },
      { kind: "constant", id: 2, value: 7, ...span },
      { kind: "binary", id: 3, operator: "*", left: 1, right: 2, ...span },
    ],
    3,
  );
  assert.ok(verify(input).ok);
  const result = optimizeModule(input);
  assert.equal(result.budgetExhausted, false);
  assert.equal(result.passes[0]?.rewritten, 2);
  assert.ok(verify(result.module).ok);
  assert.deepEqual(
    result.module.functions[0]?.blocks[0]?.instructions.find(
      (op) => "id" in op && op.id === 3,
    ),
    {
      kind: "constant",
      id: 3,
      value: 42,
      ...span,
    },
  );
  assert.equal(input.functions[0]?.blocks[0]?.instructions[4]?.kind, "binary");
  assert.equal(optimizeModule(result.module).passes[0]?.rewritten, 0);
});
test("folding preserves signed zero, NaN, infinities and JavaScript bitwise conversion", () => {
  const cases: [number, string, number, number][] = [
    [-0, "*", 3, -0],
    [0, "/", 0, NaN],
    [1, "/", 0, Infinity],
    [-5, "%", 2, -1],
    [4294967295, ">>>", 0, 4294967295],
    [4294967295, "|", 0, -1],
    [1, "<<", 33, 2],
    [0.1, "+", 0.2, 0.1 + 0.2],
    [Infinity, "-", Infinity, NaN],
  ];
  for (const [left, operator, right, want] of cases) {
    const input = module(
      [
        { kind: "constant", id: 0, value: left, ...span },
        { kind: "constant", id: 1, value: right, ...span },
        { kind: "binary", id: 2, operator, left: 0, right: 1, ...span },
      ],
      2,
    );
    const output = optimizeModule(input).module;
    assert.ok(verify(output).ok);
    const op = output.functions[0]?.blocks[0]?.instructions.find(
      (op) => "id" in op && op.id === 2,
    );
    assert.ok(op?.kind === "constant");
    assert.ok(Object.is(op.value, want), operator);
  }
});
test("budget exhaustion returns the original module without partial rewrites", () => {
  const input = module(
    [
      { kind: "constant", id: 0, value: 1, ...span },
      { kind: "unary", id: 1, operator: "-", operand: 0, ...span },
    ],
    1,
  );
  const output = optimizeModule(input, 1);
  assert.equal(output.module, input);
  assert.equal(output.budgetExhausted, true);
  assert.equal(output.passes[0]?.visited, 1);
  assert.equal(output.passes[0]?.rewritten, 0);
});

test("host effects and unknown stores invalidate local facts", () => {
  for (const barrier of [
    [
      {
        kind: "host-call",
        id: 1,
        operation: "argument-count",
        arguments: [],
        ...span,
      },
    ],
    [
      {
        kind: "host-call",
        id: 1,
        operation: "argument-count",
        arguments: [],
        ...span,
      },
      { kind: "store", slot: 0, value: 1, ...span },
    ],
  ] satisfies Instruction[][]) {
    const input = module(
      [
        { kind: "constant", id: 0, value: 42, ...span },
        { kind: "store", slot: 0, value: 0, ...span },
        ...barrier,
        { kind: "load", id: 2, slot: 0, ...span },
        { kind: "unary", id: 3, operator: "-", operand: 0, ...span },
        { kind: "store", slot: 0, value: 3, ...span },
      ],
      2,
    );
    assert.ok(verify(input).ok);
    const output = optimizeModule(input).module;
    assert.ok(verify(output).ok);
    const instructions = output.functions[0]!.blocks[0]!.instructions;
    if (barrier.length === 1) {
      assert.equal(
        instructions.find((op) => "id" in op && op.id === 2)?.kind,
        "load",
      );
      // Nothing reads the last store, so it and its operand are gone; the
      // call may read the first one.
      assert.deepEqual(
        instructions.filter((op) => op.kind === "store").map((op) => op.value),
        [0],
      );
      assert.ok(!instructions.some((op) => "id" in op && op.id === 3));
    } else {
      // The post-call store establishes a new snapshot, not the old constant.
      assert.equal(instructions.length, 1);
      assert.equal(instructions[0]?.kind, "host-call");
      assert.deepEqual(output.functions[0]!.blocks[0]!.terminator, {
        kind: "return",
        value: 1,
        ...span,
      });
    }
  }
});

test("SSA slot facts cross control-flow boundaries", () => {
  const base = module(
    [
      { kind: "constant", id: 0, value: 42, ...span },
      { kind: "store", slot: 0, value: 0, ...span },
    ],
    0,
  );
  const fn = base.functions[0]!;
  const input: ModuleIR = {
    functions: [
      {
        ...fn,
        blocks: [
          {
            ...fn.blocks[0]!,
            terminator: { kind: "jump", target: 1, ...span },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 1, slot: 0, ...span }],
            terminator: { kind: "return", value: 1, ...span },
          },
        ],
      },
    ],
  };
  assert.ok(verify(input).ok);
  const output = optimizeModule(input).module;
  assert.deepEqual(verify(output), { ok: true });
  // Straight-line blocks may be merged afterwards; the reload still sees 42.
  assert.ok(
    output.functions[0]!.blocks.some((block) =>
      block.instructions.some(
        (op) => op.kind === "constant" && op.value === 42,
      ),
    ),
  );
});

test("invalid budgets fail explicitly", () => {
  const input = module([{ kind: "constant", id: 0, value: 1, ...span }], 0);
  for (const budget of [-1, 0.5, NaN, Infinity])
    assert.throws(
      () => optimizeModule(input, budget),
      /INVALID_OPTIMIZATION_BUDGET/,
    );
});

test("dead scalar chains disappear but effectful instructions and their operands survive", () => {
  const input = module(
    [
      { kind: "constant", id: 0, value: 6, ...span },
      { kind: "constant", id: 1, value: 7, ...span },
      { kind: "binary", id: 2, operator: "*", left: 0, right: 1, ...span },
      { kind: "host-call", id: 3, operation: "close", arguments: [0], ...span },
      { kind: "constant", id: 4, value: 99, ...span },
      { kind: "unary", id: 5, operator: "-", operand: 4, ...span },
    ],
    2,
  );
  const output = optimizeModule(input);
  assert.ok(verify(output.module).ok);
  assert.deepEqual(output.module.functions[0]!.blocks[0]!.instructions, [
    input.functions[0]!.blocks[0]!.instructions[0],
    { kind: "constant", id: 2, value: 42, ...span },
    input.functions[0]!.blocks[0]!.instructions[3],
  ]);
  assert.equal(
    output.passes.find((p) => p.pass === "remove-dead-scalars")?.rewritten,
    3,
  );
});

test("a budget exhausted by the second pass preserves the completed first pass", () => {
  const input = module(
    [
      { kind: "constant", id: 0, value: 2, ...span },
      { kind: "unary", id: 1, operator: "-", operand: 0, ...span },
    ],
    1,
  );
  const result = optimizeModule(input, 3);
  assert.notEqual(result.module, input);
  assert.equal(result.budgetExhausted, true);
  assert.equal(
    result.passes.reduce((sum, p) => sum + p.visited, 0),
    3,
  );
  assert.equal(result.passes[0]?.rewritten, 1);
  assert.equal(result.passes[1]?.rewritten, 0);
  assert.deepEqual(result.module.functions[0]!.blocks[0]!.instructions[1], {
    kind: "constant",
    id: 1,
    value: -2,
    ...span,
  });
  assert.ok(verify(result.module).ok);
  assert.equal(input.functions[0]!.blocks[0]!.instructions[1]!.kind, "unary");
});

test("stores to unread private slots disappear while allocation effects remain", () => {
  const input: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "allocate",
        exported: true,
        parameters: [],
        slots: ["Uint8Array"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 3000, ...span },
              {
                kind: "array-new",
                id: 1,
                type: "Uint8Array",
                length: 0,
                ...span,
              },
              { kind: "store", slot: 0, value: 1, ...span },
              { kind: "constant", id: 2, value: 42, ...span },
            ],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
    ],
  };
  assert.ok(verify(input).ok);
  const result = optimizeModule(input);
  assert.ok(verify(result.module).ok);
  const instructions = result.module.functions[0]!.blocks[0]!.instructions;
  assert.ok(instructions.some((op) => op.kind === "array-new"));
  assert.ok(!instructions.some((op) => op.kind === "store"));
});

test("every exhausted phase retains completed phase statistics and valid IR", () => {
  const input = module(
    [
      { kind: "constant", id: 0, value: 6, ...span },
      { kind: "store", slot: 0, value: 0, ...span },
      { kind: "load", id: 1, slot: 0, ...span },
      { kind: "constant", id: 2, value: 7, ...span },
      { kind: "binary", id: 3, operator: "*", left: 1, right: 2, ...span },
    ],
    3,
  );
  const full = optimizeModule(input);
  let budget = 0;
  for (let phase = 0; phase < full.passes.length; phase++) {
    const limited = optimizeModule(input, budget);
    assert.equal(limited.budgetExhausted, true);
    assert.ok(verify(limited.module).ok);
    assert.deepEqual(
      limited.passes.slice(0, phase),
      full.passes.slice(0, phase),
    );
    assert.equal(limited.passes[phase]?.rewritten, 0);
    assert.equal(
      limited.passes.reduce((n, p) => n + p.visited, 0),
      budget,
    );
    if (phase > 0) assert.notEqual(limited.module, input);
    budget += full.passes[phase]!.visited;
  }
});

test("a second bounded inlining round exposes leaf wrappers and preserves its completed checkpoint", () => {
  const input: ModuleIR = {
    functions: [0, 1, 2].map((id): FunctionIR => ({
      id,
      name: "nested" + id,
      exported: id === 0,
      parameters: [0],
      slots: ["number"],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions:
            id === 2
              ? [
                  { kind: "load", id: 0, slot: 0, ...span },
                  { kind: "unary", id: 1, operator: "-", operand: 0, ...span },
                ]
              : [
                  { kind: "load", id: 0, slot: 0, ...span },
                  {
                    kind: "call",
                    id: 1,
                    target: id + 1,
                    arguments: [0],
                    ...span,
                  },
                ],
          terminator: { kind: "return", value: 1, ...span },
        },
      ],
    })),
  };
  assert.deepEqual(verify(input), { ok: true });
  const result = optimizeModule(input, 10000000, { inlining: "guarded" });
  assert.deepEqual(verify(result.module), { ok: true });
  assert.ok(
    !result.module.functions[0]!.blocks.some((b) =>
      b.instructions.some((op) => op.kind === "call"),
    ),
  );
  const rounds = result.passes.filter(
    (p) => p.pass === "inline-small-functions",
  );
  assert.equal(rounds.length, 2);
  const firstInline = result.passes.findIndex(
    (p) => p.pass === "inline-small-functions",
  );
  const beforeLast = result.passes
    .slice(0, firstInline + 1)
    .reduce((n, p) => n + p.visited, 0);
  const limited = optimizeModule(input, beforeLast, { inlining: "guarded" });
  assert.equal(limited.budgetExhausted, true);
  assert.deepEqual(verify(limited.module), { ok: true });
  assert.ok(
    limited.module.functions[0]!.blocks.some((b) =>
      b.instructions.some((op) => op.kind === "call"),
    ),
  );
  assert.ok(
    !limited.module.functions[1]!.blocks.some((b) =>
      b.instructions.some((op) => op.kind === "call"),
    ),
  );
});

test("inlined scalar bodies receive constant and copy cleanup", () => {
  const input: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "caller",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 21, ...span },
              { kind: "call", id: 1, target: 1, arguments: [0], ...span },
            ],
            terminator: { kind: "return", value: 1, ...span },
          },
        ],
      },
      {
        id: 1,
        name: "double",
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
    ],
  };
  assert.ok(verify(input).ok);
  const output = optimizeModule(input);
  assert.ok(verify(output.module).ok, JSON.stringify(verify(output.module)));
  const caller = output.module.functions[0]!;
  assert.ok(
    caller.blocks
      .flatMap((b) => b.instructions)
      .every((op) => op.kind === "constant"),
  );
  assert.ok(
    caller.blocks
      .flatMap((b) => b.instructions)
      .some((op) => op.kind === "constant" && op.value === 42),
  );
});

test("square-root folding preserves signed zero and exceptional numeric results", () => {
  for (const value of [
    -0,
    0,
    -1,
    NaN,
    Infinity,
    -Infinity,
    2,
    Number.MIN_VALUE,
    Number.MAX_VALUE,
  ]) {
    const input = module(
      [
        { kind: "constant", id: 0, value, ...span },
        { kind: "unary", id: 1, operator: "sqrt", operand: 0, ...span },
      ],
      1,
    );
    assert.ok(verify(input).ok);
    const output = optimizeModule(input).module;
    assert.ok(verify(output).ok);
    const folded = output.functions[0]?.blocks[0]?.instructions.find(
      (op) => "id" in op && op.id === 1,
    );
    assert.ok(folded?.kind === "constant");
    assert.ok(Object.is(folded.value, Math.sqrt(value)), String(value));
  }
});

test("fround and f16round unary operations fold across finite, signed zero, subnormal and non-finite inputs", () => {
  for (const [operator, expected] of [
    ["fround", (v: number) => Math.fround(v)],
    ["f16round", (v: number) => Math.f16round(v)],
  ] as const) {
    for (const value of [
      0,
      -0,
      1.337,
      -65504,
      6.103515625e-5,
      5.960464477539063e-8,
      Infinity,
      -Infinity,
      NaN,
    ]) {
      const input = module(
        [
          { kind: "constant", id: 0, value, ...span },
          { kind: "unary", id: 1, operator, operand: 0, ...span },
        ],
        1,
      );
      assert.ok(verify(input).ok);
      const output = optimizeModule(input).module;
      assert.ok(verify(output).ok);
      const folded = output.functions[0]?.blocks[0]?.instructions.find(
        (op) => "id" in op && op.id === 1,
      );
      assert.ok(folded?.kind === "constant");
      assert.ok(
        Object.is(folded.value, expected(value)),
        `${operator}(${value})`,
      );
    }
  }
});

test("unused embedded strings and value packing disappear while opaque operands remain", () => {
  const input = module(
    [
      { kind: "constant", id: 0, value: 1, ...span },
      { kind: "general-wrap", id: 1, value: 0, ...span },
      { kind: "string-literal", id: 2, value: "use strict", ...span },
      { kind: "general-null", id: 3, ...span },
      { kind: "general-none", id: 4, ...span },
      {
        kind: "host-call",
        id: 5,
        operation: "random-word",
        arguments: [],
        ...span,
      },
      { kind: "general-wrap", id: 6, value: 5, ...span },
      { kind: "constant", id: 7, value: 42, ...span },
    ],
    7,
  );
  assert.ok(verify(input).ok);
  const optimized = optimizeModule(input).module;
  assert.ok(verify(optimized).ok);
  const instructions = optimized.functions[0]!.blocks.flatMap(
    (block) => block.instructions,
  );
  assert.deepEqual(
    instructions.map((op) => op.kind),
    ["host-call", "constant"],
  );
});

test("equality of present optionals compares payloads; absent never equals present", () => {
  const input: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "same",
        exported: true,
        parameters: [0],
        slots: ["number"],
        returnType: "boolean",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "optional-wrap", id: 1, value: 0, ...span },
              { kind: "constant", id: 2, value: 0, ...span },
              { kind: "optional-wrap", id: 3, value: 2, ...span },
              {
                kind: "binary",
                id: 4,
                operator: "!==",
                left: 1,
                right: 3,
                ...span,
              },
              { kind: "undefined", id: 5, ...span },
              {
                kind: "binary",
                id: 6,
                operator: "===",
                left: 5,
                right: 1,
                ...span,
              },
              { kind: "unary", id: 7, operator: "!", operand: 6, ...span },
              {
                kind: "binary",
                id: 8,
                operator: "===",
                left: 4,
                right: 7,
                ...span,
              },
            ],
            terminator: { kind: "return", value: 8, ...span },
          },
        ],
      },
    ],
  };
  assert.deepEqual(verify(input), { ok: true });
  const result = optimizeModule(input);
  assert.deepEqual(verify(result.module), { ok: true });
  const ops = result.module.functions[0]!.blocks[0]!.instructions;
  // The wraps and the presence comparison fold away entirely.
  assert.ok(!ops.some((op) => op.kind === "optional-wrap"));
  assert.ok(!ops.some((op) => op.kind === "undefined"));
  const comparison = ops.find((op) => op.kind === "binary" && op.id === 4);
  assert.ok(comparison !== undefined && comparison.kind === "binary");
  assert.equal(comparison.left, 0);
  assert.equal(comparison.right, 2);
});

test("an optional compared with a wrapped number selects NaN when absent", () => {
  const input: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "equals",
        exported: true,
        parameters: [0, 1],
        slots: ["optional-number", "number"],
        returnType: "boolean",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              { kind: "optional-wrap", id: 2, value: 1, ...span },
              {
                kind: "binary",
                id: 3,
                operator: "===",
                left: 0,
                right: 2,
                ...span,
              },
            ],
            terminator: { kind: "return", value: 3, ...span },
          },
        ],
      },
    ],
  };
  assert.deepEqual(verify(input), { ok: true });
  const result = optimizeModule(input);
  assert.deepEqual(verify(result.module), { ok: true });
  const ops = result.module.functions[0]!.blocks[0]!.instructions;
  assert.ok(!ops.some((op) => op.kind === "optional-wrap"));
  const select = ops.find((op) => op.kind === "optional-value-or");
  assert.ok(select !== undefined && select.kind === "optional-value-or");
  const fallback = ops.find(
    (op) => op.kind === "constant" && "id" in op && op.id === select.fallback,
  );
  assert.ok(
    fallback !== undefined &&
      fallback.kind === "constant" &&
      Number.isNaN(fallback.value),
  );
  const comparison = ops.find((op) => op.kind === "binary" && op.id === 3);
  assert.ok(comparison !== undefined && comparison.kind === "binary");
  assert.equal(comparison.left, select.id);
  assert.equal(comparison.right, 1);
});

test("constant folding handles sparse high value IDs with exact invalidation and block isolation", () => {
  const baseId = 2_500_000;
  const blocks: FunctionIR["blocks"][number][] = [
    {
      id: 0,
      instructions: [
        // Known zero-length array stored to slot 1, loaded and folded.
        { kind: "constant", id: baseId, value: 0, ...span },
        {
          kind: "array-new",
          id: baseId + 1,
          type: "Float64Array",
          length: baseId,
          ...span,
        },
        { kind: "store", slot: 1, value: baseId + 1, ...span },
        { kind: "load", id: baseId + 2, slot: 1, ...span },
        { kind: "array-length", id: baseId + 3, array: baseId + 2, ...span },
        // Overwriting slot 1 with an unknown-length parameter array must invalidate.
        { kind: "load", id: baseId + 4, slot: 0, ...span },
        { kind: "store", slot: 1, value: baseId + 4, ...span },
        { kind: "load", id: baseId + 5, slot: 1, ...span },
        { kind: "array-length", id: baseId + 6, array: baseId + 5, ...span },
        // Known constant and string stored to slots 2 and 3, then invalidated by unknown stores.
        { kind: "constant", id: baseId + 7, value: 10, ...span },
        { kind: "store", slot: 2, value: baseId + 7, ...span },
        { kind: "load", id: baseId + 8, slot: 2, ...span },
        { kind: "store", slot: 2, value: baseId + 6, ...span },
        { kind: "load", id: baseId + 9, slot: 2, ...span },
        { kind: "string-literal", id: baseId + 10, value: "hi", ...span },
        { kind: "store", slot: 3, value: baseId + 10, ...span },
        { kind: "load", id: baseId + 11, slot: 3, ...span },
        {
          kind: "string-length",
          id: baseId + 12,
          string: baseId + 11,
          ...span,
        },
        { kind: "load", id: baseId + 13, slot: 4, ...span },
        { kind: "store", slot: 3, value: baseId + 13, ...span },
        { kind: "load", id: baseId + 14, slot: 3, ...span },
        {
          kind: "string-length",
          id: baseId + 15,
          string: baseId + 14,
          ...span,
        },
        // Known constant in slot 2 invalidated across an effect barrier.
        { kind: "store", slot: 2, value: baseId + 7, ...span },
        {
          kind: "host-call",
          id: baseId + 16,
          operation: "argument-count",
          arguments: [],
          ...span,
        },
        { kind: "load", id: baseId + 17, slot: 2, ...span },
        // Re-store known constant so block 1 tests that block-local facts do not leak.
        { kind: "store", slot: 2, value: baseId + 7, ...span },
        {
          kind: "binary",
          id: baseId + 18,
          operator: "+",
          left: baseId + 3,
          right: baseId + 8,
          ...span,
        },
        {
          kind: "binary",
          id: baseId + 19,
          operator: "+",
          left: baseId + 18,
          right: baseId + 9,
          ...span,
        },
        {
          kind: "binary",
          id: baseId + 20,
          operator: "+",
          left: baseId + 19,
          right: baseId + 12,
          ...span,
        },
        {
          kind: "binary",
          id: baseId + 21,
          operator: "+",
          left: baseId + 20,
          right: baseId + 15,
          ...span,
        },
        {
          kind: "binary",
          id: baseId + 22,
          operator: "+",
          left: baseId + 21,
          right: baseId + 17,
          ...span,
        },
        { kind: "store", slot: 5, value: baseId + 22, ...span },
      ],
      terminator: { kind: "jump", target: 1, ...span },
    },
  ];
  // Add many sparse blocks to verify bounded work and zero cross-block fact leakage.
  const sparseBlocks = 256;
  let nextId = baseId + 100;
  for (let b = 1; b <= sparseBlocks; b++) {
    const loadId = nextId++;
    const accId = nextId++;
    const sumId = nextId++;
    blocks.push({
      id: b,
      instructions: [
        { kind: "load", id: loadId, slot: 2, ...span },
        { kind: "load", id: accId, slot: 5, ...span },
        {
          kind: "binary",
          id: sumId,
          operator: "+",
          left: accId,
          right: loadId,
          ...span,
        },
        { kind: "store", slot: 5, value: sumId, ...span },
      ],
      terminator:
        b < sparseBlocks
          ? { kind: "jump", target: b + 1, ...span }
          : { kind: "return", value: sumId, ...span },
    });
  }
  const input: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "sparseFold",
        exported: true,
        parameters: [0, 4],
        slots: [
          "Float64Array",
          "Float64Array",
          "number",
          "string",
          "string",
          "number",
        ],
        returnType: "number",
        entry: 0,
        blocks,
      },
    ],
  };
  assert.deepEqual(verify(input), { ok: true });
  const result = optimizeModule(input, 100000, { passLimit: 1 });
  assert.equal(result.budgetExhausted, false);
  assert.deepEqual(verify(result.module), { ok: true });
  const ops0 = result.module.functions[0]!.blocks[0]!.instructions;
  // Known zero-length array-length folds to 0.
  assert.deepEqual(ops0[4], {
    kind: "constant",
    id: baseId + 3,
    value: 0,
    ...span,
  });
  // Overwritten array slot does NOT fold.
  assert.equal(ops0[8]?.kind, "array-length");
  // First load of slot 2 folds to 10; after unknown store it does NOT fold.
  assert.deepEqual(ops0[11], {
    kind: "constant",
    id: baseId + 8,
    value: 10,
    ...span,
  });
  assert.equal(ops0[13]?.kind, "load");
  // First string load/length folds; after unknown string store it does NOT fold.
  assert.deepEqual(ops0[16], {
    kind: "string-literal",
    id: baseId + 11,
    value: "hi",
    ...span,
  });
  assert.deepEqual(ops0[17], {
    kind: "constant",
    id: baseId + 12,
    value: 2,
    ...span,
  });
  assert.equal(ops0[20]?.kind, "load");
  assert.equal(ops0[21]?.kind, "string-length");
  // Load after host-call barrier does NOT fold.
  assert.equal(ops0[24]?.kind, "load");
  // 0 + 10 folds to 10.
  assert.deepEqual(ops0[26], {
    kind: "constant",
    id: baseId + 18,
    value: 10,
    ...span,
  });
  // Block 1 load of slot 2 must NOT inherit block 0's local slot fact.
  const ops1 = result.module.functions[0]!.blocks[1]!.instructions;
  assert.equal(ops1[0]?.kind, "load");
});

test("local cleanup preserves unchanged predecessor/successor block identity and no-op function identity", () => {
  const fn: FunctionIR = {
    id: 0,
    name: "middleChange",
    exported: true,
    parameters: [0, 1],
    slots: ["number", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          {
            kind: "host-call",
            id: 0,
            operation: "argument-count",
            arguments: [],
            ...span,
          },
        ],
        terminator: { kind: "jump", target: 1, ...span },
      },
      {
        id: 1,
        instructions: [
          {
            kind: "host-call",
            id: 1,
            operation: "argument-count",
            arguments: [],
            ...span,
          },
          { kind: "store", slot: 1, value: 1, ...span },
          { kind: "constant", id: 2, value: 99, ...span },
          {
            kind: "host-call",
            id: 3,
            operation: "argument-count",
            arguments: [],
            ...span,
          },
        ],
        terminator: { kind: "jump", target: 2, ...span },
      },
      {
        id: 2,
        instructions: [{ kind: "load", id: 4, slot: 0, ...span }],
        terminator: { kind: "return", value: 4, ...span },
      },
    ],
  };
  assert.deepEqual(verify({ functions: [fn] }), { ok: true });
  const cleaned = runFunctionLocalCleanup(fn, 1000, undefined);
  assert.ok(cleaned !== undefined);
  assert.equal(cleaned.rewritten, 2);
  assert.deepEqual(verify({ functions: [cleaned.fn] }), { ok: true });
  assert.equal(cleaned.fn.blocks[0], fn.blocks[0]);
  assert.notEqual(cleaned.fn.blocks[1], fn.blocks[1]);
  assert.deepEqual(cleaned.fn.blocks[1]!.instructions, [
    fn.blocks[1]!.instructions[0],
    fn.blocks[1]!.instructions[3],
  ]);
  assert.equal(cleaned.fn.blocks[2], fn.blocks[2]);
  const noop = runFunctionLocalCleanup(cleaned.fn, 1000, undefined);
  assert.ok(noop !== undefined);
  assert.equal(noop.rewritten, 0);
  assert.equal(noop.fn, cleaned.fn);
});

test("local cleanup exhausts finite budgets identically across unread-store and dead-scalar scans", () => {
  const fn: FunctionIR = {
    id: 0,
    name: "budgetedCleanup",
    exported: true,
    parameters: [0, 1],
    slots: ["number", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          {
            kind: "host-call",
            id: 0,
            operation: "argument-count",
            arguments: [],
            ...span,
          },
        ],
        terminator: { kind: "jump", target: 1, ...span },
      },
      {
        id: 1,
        instructions: [
          {
            kind: "host-call",
            id: 1,
            operation: "argument-count",
            arguments: [],
            ...span,
          },
          { kind: "store", slot: 1, value: 1, ...span },
          { kind: "constant", id: 2, value: 99, ...span },
          {
            kind: "host-call",
            id: 3,
            operation: "argument-count",
            arguments: [],
            ...span,
          },
        ],
        terminator: { kind: "jump", target: 2, ...span },
      },
      {
        id: 2,
        instructions: [{ kind: "load", id: 4, slot: 0, ...span }],
        terminator: { kind: "return", value: 4, ...span },
      },
    ],
  };
  const full = runFunctionLocalCleanup(fn, 1000, undefined);
  assert.ok(full !== undefined);
  assert.ok(full.visited > 0);
  for (let budget = 0; budget < full.visited; budget++) {
    assert.equal(
      runFunctionLocalCleanup(fn, budget, undefined),
      undefined,
      `budget ${budget}`,
    );
  }
  const exact = runFunctionLocalCleanup(fn, full.visited, undefined);
  assert.ok(exact !== undefined);
  assert.equal(exact.rewritten, full.rewritten);
  assert.equal(exact.visited, full.visited);
});

test("removed unread store preserves debug value bindings including preceding value ID", () => {
  const fn: FunctionIR = {
    id: 0,
    name: "debugUnreadStore",
    exported: true,
    parameters: [0, 1],
    slots: ["number", "number"],
    returnType: "number",
    entry: 0,
    debug: {
      variables: [
        { name: "a", ...span, parameter: true },
        { name: "b", ...span, parameter: true },
      ],
      slots: [{ slot: 1, variable: 1 }],
      values: [],
      inlineSites: [],
    },
    blocks: [
      {
        id: 0,
        instructions: [
          {
            kind: "host-call",
            id: 0,
            operation: "argument-count",
            arguments: [],
            ...span,
          },
        ],
        terminator: { kind: "jump", target: 1, ...span },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 1, slot: 0, ...span },
          { kind: "store", slot: 1, value: 1, ...span },
          {
            kind: "host-call",
            id: 2,
            operation: "argument-count",
            arguments: [],
            ...span,
          },
          { kind: "store", slot: 1, value: 1, ...span },
          {
            kind: "binary",
            id: 3,
            operator: "+",
            left: 1,
            right: 2,
            ...span,
          },
        ],
        terminator: { kind: "return", value: 3, ...span },
      },
    ],
  };
  assert.deepEqual(verify({ functions: [fn] }), { ok: true });
  const cleaned = runFunctionLocalCleanup(fn, 1000, undefined);
  assert.ok(cleaned !== undefined);
  assert.equal(cleaned.rewritten, 2);
  assert.deepEqual(verify({ functions: [cleaned.fn] }), { ok: true });
  assert.equal(cleaned.fn.blocks[0], fn.blocks[0]);
  assert.deepEqual(cleaned.fn.debug?.values, [
    { variable: 1, value: 1, after: -1 },
    { variable: 1, value: 1, after: 2 },
  ]);
});
