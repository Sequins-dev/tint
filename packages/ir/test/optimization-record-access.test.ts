import assert from "node:assert/strict";
import test from "node:test";
import { lowerProvenRecordReads } from "../src/optimization/record-access.ts";
import { optimizeModule } from "../src/optimization/index.ts";
import { verify, type ModuleIR } from "@tint/ir/scalar";
const s = { start: 0, end: 0 };
test("separates proven field reads from fallible record terminators", () => {
  const module: ModuleIR = {
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "number", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "record",
        exported: true,
        parameters: [],
        slots: ["number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 42, ...s },
              { kind: "record-new", id: 1, record: 0, arguments: [0], ...s },
            ],
            terminator: {
              kind: "record",
              object: 1,
              record: 0,
              field: 0,
              operation: "read",
              slot: 0,
              consequent: 1,
              alternate: 2,
              ...s,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 2, slot: 0, ...s }],
            terminator: { kind: "return", value: 2, ...s },
          },
          { id: 2, instructions: [], terminator: { kind: "trap", ...s } },
        ],
      },
    ],
  };
  const result = lowerProvenRecordReads(module, 10000)!;
  assert.ok(result);
  assert.equal(result.rewritten, 1);
  assert.ok(
    result.module.functions[0]!.blocks[0]!.instructions.some(
      (op) => op.kind === "record-read",
    ),
  );
  assert.deepEqual(verify(result.module), { ok: true });
  assert.equal(lowerProvenRecordReads(module, 0), undefined);
});
test("verified direct reads preserve layout knowledge through long access chains", () => {
  const blocks: import("@tint/ir/scalar").Block[] = Array.from(
    { length: 42 },
    (_, id) =>
      id === 41
        ? { id, instructions: [], terminator: { kind: "trap", ...s } }
        : id === 40
          ? {
              id,
              instructions: [{ kind: "load", id: 40, slot: 1, ...s }],
              terminator: { kind: "return", value: 40, ...s },
            }
          : {
              id,
              instructions: [{ kind: "load", id, slot: 0, ...s }],
              terminator: {
                kind: "record",
                object: id,
                record: 0,
                field: 0,
                operation: "read",
                slot: 1,
                consequent: id + 1,
                alternate: 41,
                ...s,
              },
            },
  );
  const module: ModuleIR = {
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "number", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "chain",
        exported: true,
        parameters: [0],
        slots: ["reference", "number"],
        returnType: "number",
        entry: 0,
        blocks,
      },
    ],
  };
  assert.deepEqual(verify(module), { ok: true });
  const result = lowerProvenRecordReads(module, 100000)!;
  assert.equal(result.rewritten, 39);
  assert.deepEqual(verify(result.module), { ok: true });
  const reverse = (id: number) => blocks.length - 1 - id;
  const reversed: ModuleIR = {
    ...module,
    functions: [
      {
        ...module.functions[0]!,
        entry: reverse(0),
        blocks: blocks
          .map((b) => ({
            ...b,
            id: reverse(b.id),
            terminator:
              b.terminator.kind === "record"
                ? {
                    ...b.terminator,
                    consequent: reverse(b.terminator.consequent),
                    alternate: reverse(b.terminator.alternate),
                  }
                : b.terminator,
          }))
          .reverse(),
      },
    ],
  };
  assert.deepEqual(verify(reversed), { ok: true });
  assert.deepEqual(verify(lowerProvenRecordReads(reversed, 100000)!.module), {
    ok: true,
  });
});

test("optimized proven reads leave neither their success branch nor its condition", () => {
  const module: ModuleIR = {
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "number", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "record",
        exported: true,
        parameters: [0],
        slots: ["number", "number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...s },
              { kind: "record-new", id: 1, record: 0, arguments: [0], ...s },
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
              ...s,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 2, slot: 1, ...s }],
            terminator: { kind: "return", value: 2, ...s },
          },
          { id: 2, instructions: [], terminator: { kind: "trap", ...s } },
        ],
      },
    ],
  };
  const optimized = optimizeModule(module, 1000000).module;
  assert.deepEqual(verify(optimized), { ok: true });
  const fn = optimized.functions[0];
  assert.ok(fn);
  // The constant true that guarded the lowered read folds into a jump
  // before the sweep, so it is removed rather than materialized.
  for (const block of fn.blocks) {
    assert.ok(block);
    assert.notEqual(block.terminator.kind, "branch");
    for (const op of block.instructions)
      assert.ok(op?.kind !== "constant" || op.value !== true, op?.kind);
  }
});
test("reads stay checked where the verifier's budget would not prove them", () => {
  // `receivers` objects checked up front, read again (checked) after 100 000
  // straight-line instructions. Lowering proves the reads with its own
  // budget; past the verifier's, it keeps them checked and counts the
  // fallback, so the module stays verifiable.
  function build(receivers: number): ModuleIR {
    const fillerBlocks = 100,
      fillerSize = 1000,
      blocks: ModuleIR["functions"][number]["blocks"][number][] = [],
      slots: ModuleIR["functions"][number]["slots"][number][] = ["number"],
      parameters: number[] = [];
    for (let r = 0; r < receivers; r++) {
      slots.push("reference");
      parameters.push(r + 1);
    }
    const reads = receivers + fillerBlocks,
      done = reads + receivers,
      trap = done + 1;
    for (let r = 0; r < receivers; r++)
      blocks.push({
        id: r,
        instructions: [{ kind: "load", id: r, slot: r + 1, ...s }],
        terminator: {
          kind: "record",
          object: r,
          record: 0,
          field: 0,
          operation: "read",
          slot: 0,
          consequent: r + 1,
          alternate: trap,
          ...s,
        },
      });
    let id = receivers;
    for (let b = 0; b < fillerBlocks; b++) {
      const instructions: ModuleIR["functions"][number]["blocks"][number]["instructions"][number][] =
        [];
      for (let i = 0; i < fillerSize; i++)
        instructions.push({ kind: "constant", id: id++, value: i, ...s });
      blocks.push({
        id: receivers + b,
        instructions,
        terminator: { kind: "jump", target: receivers + b + 1, ...s },
      });
    }
    for (let r = 0; r < receivers; r++) {
      const loaded = id++;
      blocks.push({
        id: reads + r,
        instructions: [{ kind: "load", id: loaded, slot: r + 1, ...s }],
        terminator: {
          kind: "record",
          object: loaded,
          record: 0,
          field: 0,
          operation: "read",
          slot: 0,
          consequent: reads + r + 1,
          alternate: trap,
          ...s,
        },
      });
    }
    blocks.push({
      id: done,
      instructions: [{ kind: "load", id: id++, slot: 0, ...s }],
      terminator: { kind: "return", value: id - 1, ...s },
    });
    blocks.push({
      id: trap,
      instructions: [],
      terminator: { kind: "trap", ...s },
    });
    return {
      records: [
        {
          byteLength: 32,
          fields: [{ offset: 16, type: "number", mutable: true }],
        },
      ],
      functions: [
        {
          id: 0,
          name: "large",
          exported: true,
          parameters,
          slots,
          returnType: "number",
          entry: 0,
          blocks,
        },
      ],
    };
  }
  // Two receivers fit the verifier's budget: every read lowers.
  const small = lowerProvenRecordReads(build(2), 1e9);
  assert.ok(small);
  assert.equal(small.fallbacks, 0);
  assert.ok(small.rewritten >= 2);
  assert.ok(verify(small.module).ok);
  // Twenty do not: the function keeps its checked reads.
  const input = build(20),
    large = lowerProvenRecordReads(input, 1e9);
  assert.ok(large);
  assert.equal(large.fallbacks, 1);
  assert.equal(large.rewritten, 0);
  assert.equal(large.module, input);
  assert.ok(verify(large.module).ok);
});

test("proven fixed record writes redirect unreachable slow alternates to a trap block", () => {
  const module: ModuleIR = {
    records: [
      {
        byteLength: 24,
        fields: [{ offset: 8, type: "number", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "writeProven",
        exported: true,
        parameters: [0],
        slots: ["number", "reference"],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...s },
              { kind: "record-new", id: 1, record: 0, arguments: [0], ...s },
              { kind: "store", slot: 1, value: 1, ...s },
            ],
            terminator: {
              kind: "record",
              object: 1,
              record: 0,
              field: 0,
              operation: "write",
              slot: 0,
              consequent: 1,
              alternate: 2,
              ...s,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 2, slot: 1, ...s }],
            terminator: { kind: "return", value: 2, ...s },
          },
          {
            id: 2,
            instructions: [
              { kind: "constant", id: 3, value: 99, ...s },
              { kind: "record-new", id: 4, record: 0, arguments: [3], ...s },
            ],
            terminator: { kind: "return", value: 4, ...s },
          },
        ],
      },
    ],
  };
  const optimized = optimizeModule(module, 1000000).module;
  assert.deepEqual(verify(optimized), { ok: true });
  const fn = optimized.functions[0];
  assert.ok(fn);
  for (const block of fn.blocks) {
    assert.ok(block);
    for (const op of block.instructions)
      assert.ok(op === undefined || op.kind !== "constant" || op.value !== 99);
  }
  const writeBlock = fn.blocks.find((b) => b?.terminator.kind === "record");
  assert.ok(writeBlock && writeBlock.terminator.kind === "record");
  const alt = fn.blocks[writeBlock.terminator.alternate];
  assert.equal(alt?.terminator.kind, "trap");
  assert.equal(alt?.instructions.length, 0);
});

test("general-record-is and record-has narrow subsequent reads and fold redundant non-optional record-has", () => {
  const module: ModuleIR = {
    records: [
      {
        byteLength: 32,
        fields: [
          { offset: 8, type: "number", mutable: true },
          {
            offset: 16,
            presenceOffset: 24,
            type: "optional-number",
            mutable: true,
          },
        ],
      },
    ],
    functions: [
      {
        id: 0,
        name: "brandAndRead",
        exported: true,
        parameters: [0],
        slots: ["general", "number", "boolean"],
        returnType: "boolean",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...s },
              {
                kind: "general-record-is",
                id: 1,
                value: 0,
                record: 0,
                ...s,
              },
            ],
            terminator: {
              kind: "branch",
              condition: 1,
              consequent: 1,
              alternate: 3,
              ...s,
            },
          },
          {
            id: 1,
            instructions: [
              { kind: "load", id: 2, slot: 0, ...s },
              {
                kind: "general-value",
                id: 3,
                value: 2,
                type: "reference",
                ...s,
              },
            ],
            terminator: {
              kind: "record",
              object: 3,
              record: 0,
              field: 0,
              operation: "read",
              slot: 1,
              consequent: 2,
              alternate: 3,
              ...s,
            },
          },
          {
            id: 2,
            instructions: [
              { kind: "load", id: 4, slot: 0, ...s },
              {
                kind: "general-value",
                id: 5,
                value: 4,
                type: "reference",
                ...s,
              },
              {
                kind: "record-has",
                id: 6,
                object: 5,
                record: 0,
                field: 0,
                ...s,
              },
              {
                kind: "record-has",
                id: 7,
                object: 5,
                record: 0,
                field: 1,
                ...s,
              },
              {
                kind: "binary",
                id: 8,
                operator: "===",
                left: 6,
                right: 7,
                ...s,
              },
            ],
            terminator: { kind: "return", value: 8, ...s },
          },
          {
            id: 3,
            instructions: [{ kind: "constant", id: 9, value: false, ...s }],
            terminator: { kind: "return", value: 9, ...s },
          },
        ],
      },
    ],
  };
  assert.deepEqual(verify(module), { ok: true });
  const lowered = lowerProvenRecordReads(module, 100000);
  assert.ok(lowered);
  assert.ok(lowered.rewritten >= 2);
  assert.deepEqual(verify(lowered.module), { ok: true });
  const fn = lowered.module.functions[0]!;
  // Field 0 read lowered to record-read; field 0 record-has folded to constant true;
  // optional field 1 record-has (presenceOffset !== undefined) must NOT fold.
  assert.ok(
    fn.blocks.some((b) =>
      b.instructions.some((op) => op.kind === "record-read" && op.field === 0),
    ),
  );
  assert.ok(
    !fn.blocks.some((b) =>
      b.instructions.some((op) => op.kind === "record-has" && op.field === 0),
    ),
  );
  assert.ok(
    fn.blocks.some((b) =>
      b.instructions.some((op) => op.kind === "record-has" && op.field === 1),
    ),
  );
});

test("global-cell with cellRecord proves Descriptor layout for direct record-read and dataflow guards", () => {
  const s = { start: 0, end: 0 };
  const module: ModuleIR = {
    records: [
      // 0: EnvironmentScope
      {
        byteLength: 32,
        fields: [
          { type: "optional-reference", offset: 8, mutable: true },
          { type: "optional-reference", offset: 16, mutable: true },
          { type: "reference", offset: 24, mutable: false },
        ],
      },
      // 1: GlobalEnvironment
      {
        byteLength: 24,
        fields: [
          { type: "number", offset: 8, mutable: true },
          { type: "reference", offset: 16, mutable: false },
        ],
      },
      // 2: OrdinaryObject (global.object)
      {
        byteLength: 16,
        fields: [{ type: "number", offset: 8, mutable: true }],
      },
      // 3: GlobalIdentifierCache
      {
        byteLength: 40,
        fields: [
          { type: "optional-reference", offset: 8, mutable: true },
          { type: "number", offset: 16, mutable: true },
          { type: "number", offset: 24, mutable: true },
          { type: "optional-reference", offset: 32, mutable: true },
        ],
      },
      // 4: Descriptor (cellRecord)
      {
        byteLength: 24,
        fields: [{ type: "general", offset: 8, mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "readGlobalCell",
        exported: true,
        parameters: [0, 1],
        slots: ["reference", "reference", "optional-reference", "general"],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...s },
              { kind: "load", id: 1, slot: 1, ...s },
              {
                kind: "global-cell",
                id: 2,
                scope: 0,
                cache: 1,
                scopeRecord: 0,
                declarativeField: 0,
                objectField: 1,
                globalField: 2,
                globalRecord: 1,
                lexicalEpochField: 0,
                globalObjectField: 1,
                globalObjectRecord: 2,
                propertyEpochField: 0,
                cacheRecord: 3,
                cacheGlobalField: 0,
                cacheLexicalEpochField: 1,
                cacheObjectEpochField: 2,
                cacheCellField: 3,
                cellRecord: 4,
                ...s,
              },
              { kind: "store", slot: 2, value: 2, ...s },
              { kind: "reference-none", id: 3, ...s },
              {
                kind: "binary",
                id: 8,
                operator: "!==",
                left: 2,
                right: 3,
                ...s,
              },
            ],
            terminator: {
              kind: "branch",
              condition: 8,
              consequent: 1,
              alternate: 3,
              ...s,
            },
          },
          {
            id: 1,
            instructions: [
              { kind: "load", id: 4, slot: 2, ...s },
              { kind: "reference-value", id: 5, value: 4, ...s },
            ],
            terminator: {
              kind: "record",
              object: 5,
              record: 4,
              field: 0,
              operation: "read",
              slot: 3,
              consequent: 2,
              alternate: 3,
              ...s,
            },
          },
          {
            id: 2,
            instructions: [{ kind: "load", id: 6, slot: 3, ...s }],
            terminator: { kind: "return", value: 6, ...s },
          },
          {
            id: 3,
            instructions: [{ kind: "general-none", id: 7, ...s }],
            terminator: { kind: "return", value: 7, ...s },
          },
        ],
      },
    ],
  };
  assert.deepEqual(verify(module), { ok: true });
  const lowered = lowerProvenRecordReads(module, 100000);
  assert.ok(lowered);
  assert.equal(lowered.rewritten, 1);
  assert.deepEqual(verify(lowered.module), { ok: true });
  const fn = lowered.module.functions[0]!;
  assert.ok(
    fn.blocks.some((b) =>
      b.instructions.some(
        (op) => op.kind === "record-read" && op.record === 4 && op.field === 0,
      ),
    ),
  );
  assert.ok(!fn.blocks.some((b) => b.terminator.kind === "record"));
});

test("dead proven record writes overwritten before observation are dropped, while observed or interrupted writes stay", () => {
  const s = { start: 0, end: 0 };
  const record = {
    byteLength: 32,
    fields: [
      {
        type: "optional-reference" as const,
        offset: 8,
        mutable: true,
        presenceOffset: 24,
      },
      {
        type: "optional-number" as const,
        offset: 16,
        mutable: true,
        presenceOffset: 25,
      },
    ],
  };

  // Case 1: record-new -> write field 0 (undefined) -> write field 1 (v) -> write field 0 (head).
  // The first write to field 0 is dead and replaced with a jump.
  const deadInit: ModuleIR = {
    records: [record],
    functions: [
      {
        id: 0,
        name: "deadInit",
        exported: true,
        parameters: [0, 1],
        slots: [
          "optional-reference",
          "optional-number",
          "reference",
          "optional-reference",
        ],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              {
                kind: "record-new",
                id: 0,
                record: 0,
                arguments: [undefined, undefined],
                ...s,
              },
              { kind: "store", slot: 2, value: 0, ...s },
              { kind: "reference-none", id: 1, ...s },
              { kind: "store", slot: 3, value: 1, ...s },
              { kind: "load", id: 2, slot: 2, ...s },
            ],
            terminator: {
              kind: "record",
              record: 0,
              field: 0,
              object: 2,
              operation: "write",
              slot: 3,
              consequent: 1,
              alternate: 4,
              ...s,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 3, slot: 2, ...s }],
            terminator: {
              kind: "record",
              record: 0,
              field: 1,
              object: 3,
              operation: "write",
              slot: 1,
              consequent: 2,
              alternate: 4,
              ...s,
            },
          },
          {
            id: 2,
            instructions: [{ kind: "load", id: 4, slot: 2, ...s }],
            terminator: {
              kind: "record",
              record: 0,
              field: 0,
              object: 4,
              operation: "write",
              slot: 0,
              consequent: 3,
              alternate: 4,
              ...s,
            },
          },
          {
            id: 3,
            instructions: [{ kind: "load", id: 5, slot: 2, ...s }],
            terminator: { kind: "return", value: 5, ...s },
          },
          {
            id: 4,
            instructions: [],
            terminator: { kind: "trap", ...s },
          },
        ],
      },
    ],
  };
  assert.deepEqual(verify(deadInit), { ok: true });
  const loweredDead = lowerProvenRecordReads(deadInit, 100000);
  assert.ok(loweredDead);
  assert.deepEqual(verify(loweredDead.module), { ok: true });
  const deadWrites = loweredDead.module.functions[0]!.blocks.filter(
    (b) =>
      b.terminator.kind === "record" &&
      b.terminator.operation === "write" &&
      b.terminator.field === 0,
  );
  assert.equal(deadWrites.length, 1, "first dead write to field 0 is removed");
  assert.equal(deadWrites[0]!.terminator.kind, "record");
  if (deadWrites[0]!.terminator.kind === "record") {
    assert.equal(deadWrites[0]!.terminator.slot, 0, "second write stays");
  }

  // Case 2: intervening record-has on field 0 observes presence -> keep first write!
  const observedByHas: ModuleIR = {
    records: [record],
    functions: [
      {
        id: 0,
        name: "observedByHas",
        exported: true,
        parameters: [0],
        slots: [
          "optional-reference",
          "reference",
          "optional-reference",
          "boolean",
        ],
        returnType: "boolean",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              {
                kind: "record-new",
                id: 0,
                record: 0,
                arguments: [undefined, undefined],
                ...s,
              },
              { kind: "store", slot: 1, value: 0, ...s },
              { kind: "reference-none", id: 1, ...s },
              { kind: "store", slot: 2, value: 1, ...s },
              { kind: "load", id: 2, slot: 1, ...s },
            ],
            terminator: {
              kind: "record",
              record: 0,
              field: 0,
              object: 2,
              operation: "write",
              slot: 2,
              consequent: 1,
              alternate: 3,
              ...s,
            },
          },
          {
            id: 1,
            instructions: [
              { kind: "load", id: 3, slot: 1, ...s },
              {
                kind: "record-has",
                id: 4,
                record: 0,
                field: 0,
                object: 3,
                ...s,
              },
              { kind: "store", slot: 3, value: 4, ...s },
            ],
            terminator: {
              kind: "record",
              record: 0,
              field: 0,
              object: 3,
              operation: "write",
              slot: 0,
              consequent: 2,
              alternate: 3,
              ...s,
            },
          },
          {
            id: 2,
            instructions: [{ kind: "load", id: 5, slot: 3, ...s }],
            terminator: { kind: "return", value: 5, ...s },
          },
          {
            id: 3,
            instructions: [],
            terminator: { kind: "trap", ...s },
          },
        ],
      },
    ],
  };
  assert.deepEqual(verify(observedByHas), { ok: true });
  const loweredHas = lowerProvenRecordReads(observedByHas, 100000);
  assert.ok(loweredHas);
  assert.deepEqual(verify(loweredHas.module), { ok: true });
  const keptWrites = loweredHas.module.functions[0]!.blocks.filter(
    (b) =>
      b.terminator.kind === "record" &&
      b.terminator.operation === "write" &&
      b.terminator.field === 0,
  );
  assert.equal(
    keptWrites.length,
    2,
    "intervening record-has keeps both writes",
  );
});
