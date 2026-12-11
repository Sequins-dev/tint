import test from "node:test";
import assert from "node:assert/strict";
import type {
  FunctionIR,
  ModuleIR,
  RecordLayout,
  ScalarType,
} from "@tint/ir/scalar";
import { emitModule } from "../src/aarch64/scalar/index.ts";
import { planBarrierElision } from "../src/scalar/barrier-elision.ts";
import { encode, type Instruction } from "../src/aarch64/isa.ts";

const span = { start: 0, end: 0 };

const nodeRecord: RecordLayout = {
  byteLength: 32,
  fields: [
    {
      type: "optional-reference",
      offset: 8,
      mutable: true,
      presenceOffset: 24,
    },
    { type: "optional-number", offset: 16, mutable: true, presenceOffset: 25 },
  ],
};

function hasRememberHelper(module: ModuleIR): boolean {
  const emitted = emitModule(module, {
    maxByteLength: 0xffffffff,
    debugSpans: false,
    linearAllocation: true,
    generationalBarriers: true,
  });
  assert.ok(emitted.ok, JSON.stringify(emitted));
  return emitted.value.helpers.some((h) => h.kind === "remember-object");
}

function codeWords(module: ModuleIR): number[] {
  const emitted = emitModule(module, {
    maxByteLength: 0xffffffff,
    debugSpans: false,
    linearAllocation: true,
    generationalBarriers: true,
  });
  assert.ok(emitted.ok, JSON.stringify(emitted));
  const code = emitted.value.code,
    words: number[] = [];
  for (let off = 0; off + 4 <= code.length; off += 4)
    words.push(
      (code[off]! |
        (code[off + 1]! << 8) |
        (code[off + 2]! << 16) |
        (code[off + 3]! << 24)) >>>
        0,
    );
  return words;
}

function encodeWord(instruction: Instruction): number {
  const encoded = encode(instruction);
  assert.ok(encoded.ok);
  return encoded.value;
}

test("value-based barrier elision skips remember-object for null, undefined, and image string literals", () => {
  const record: RecordLayout = {
    byteLength: 40,
    fields: [
      { type: "optional-reference", offset: 8, mutable: true },
      { type: "general", offset: 16, mutable: true },
      { type: "string", offset: 32, mutable: true },
    ],
  };
  const makeModule = (
    field: number,
    slotType: "optional-reference" | "general" | "string",
    initOp:
      | { kind: "reference-none"; id: number }
      | { kind: "general-none"; id: number }
      | { kind: "general-null"; id: number }
      | { kind: "string-literal"; id: number; value: string },
  ): ModuleIR => ({
    records: [record],
    functions: [
      {
        id: 0,
        name: "writeConst",
        exported: true,
        parameters: [0],
        slots: ["reference", slotType],
        returnType: "void",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { ...initOp, ...span },
              { kind: "store", slot: 1, value: initOp.id, ...span },
            ],
            terminator: {
              kind: "record",
              record: 0,
              field,
              object: 0,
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
          {
            id: 2,
            instructions: [],
            terminator: { kind: "trap", ...span },
          },
        ],
      },
    ],
  });

  assert.equal(
    hasRememberHelper(
      makeModule(0, "optional-reference", { kind: "reference-none", id: 1 }),
    ),
    false,
  );
  assert.equal(
    hasRememberHelper(
      makeModule(1, "general", { kind: "general-none", id: 1 }),
    ),
    false,
  );
  assert.equal(
    hasRememberHelper(
      makeModule(1, "general", { kind: "general-null", id: 1 }),
    ),
    false,
  );
  assert.equal(
    hasRememberHelper(
      makeModule(2, "string", { kind: "string-literal", id: 1, value: "ok" }),
    ),
    false,
  );
});

test("fresh-object barrier elision omits barrier after record-new with no safepoint, and keeps it after allocation or join", () => {
  // Fresh record-new -> immediate write of parameter reference: elided.
  const freshModule: ModuleIR = {
    records: [nodeRecord],
    functions: [
      {
        id: 0,
        name: "freshWrite",
        exported: true,
        parameters: [0],
        slots: ["optional-reference", "reference"],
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
                ...span,
              },
              { kind: "store", slot: 1, value: 0, ...span },
            ],
            terminator: { kind: "jump", target: 1, ...span },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 1, slot: 1, ...span }],
            terminator: {
              kind: "record",
              record: 0,
              field: 0,
              object: 1,
              operation: "write",
              slot: 0,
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
            instructions: [],
            terminator: { kind: "trap", ...span },
          },
        ],
      },
    ],
  };
  assert.equal(hasRememberHelper(freshModule), false);

  // Intervening record-new kills freshness of the first object -> barrier kept!
  const killedByAlloc: ModuleIR = {
    records: [nodeRecord],
    functions: [
      {
        id: 0,
        name: "killedWrite",
        exported: true,
        parameters: [0],
        slots: ["optional-reference", "reference", "reference"],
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
                ...span,
              },
              { kind: "store", slot: 1, value: 0, ...span },
              // Second allocation may run minor GC and promote slot 1 to old!
              {
                kind: "record-new",
                id: 1,
                record: 0,
                arguments: [undefined, undefined],
                ...span,
              },
              { kind: "store", slot: 2, value: 1, ...span },
              { kind: "load", id: 2, slot: 1, ...span },
            ],
            terminator: {
              kind: "record",
              record: 0,
              field: 0,
              object: 2,
              operation: "write",
              slot: 0,
              consequent: 1,
              alternate: 2,
              ...span,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 3, slot: 1, ...span }],
            terminator: { kind: "return", value: 3, ...span },
          },
          {
            id: 2,
            instructions: [],
            terminator: { kind: "trap", ...span },
          },
        ],
      },
    ],
  };
  assert.equal(hasRememberHelper(killedByAlloc), true);

  // CFG join of fresh record-new and parameter reference -> barrier kept!
  const joinModule: ModuleIR = {
    records: [nodeRecord],
    functions: [
      {
        id: 0,
        name: "joinWrite",
        exported: true,
        parameters: [0, 1, 2],
        slots: ["boolean", "reference", "optional-reference", "reference"],
        returnType: "reference",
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
            instructions: [
              {
                kind: "record-new",
                id: 1,
                record: 0,
                arguments: [undefined, undefined],
                ...span,
              },
              { kind: "store", slot: 3, value: 1, ...span },
            ],
            terminator: { kind: "jump", target: 3, ...span },
          },
          {
            id: 2,
            instructions: [
              { kind: "load", id: 2, slot: 1, ...span },
              { kind: "store", slot: 3, value: 2, ...span },
            ],
            terminator: { kind: "jump", target: 3, ...span },
          },
          {
            id: 3,
            instructions: [{ kind: "load", id: 3, slot: 3, ...span }],
            terminator: {
              kind: "record",
              record: 0,
              field: 0,
              object: 3,
              operation: "write",
              slot: 2,
              consequent: 4,
              alternate: 5,
              ...span,
            },
          },
          {
            id: 4,
            instructions: [{ kind: "load", id: 4, slot: 3, ...span }],
            terminator: { kind: "return", value: 4, ...span },
          },
          {
            id: 5,
            instructions: [],
            terminator: { kind: "trap", ...span },
          },
        ],
      },
    ],
  };
  assert.equal(hasRememberHelper(joinModule), true);
});

test("presence-byte writes use immediate-offset strb when presenceOffset <= 4095", () => {
  const module: ModuleIR = {
    records: [nodeRecord],
    functions: [
      {
        id: 0,
        name: "presenceImm",
        exported: true,
        parameters: [0],
        slots: ["optional-reference", "reference"],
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
                ...span,
              },
              { kind: "store", slot: 1, value: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
            ],
            terminator: {
              kind: "record",
              record: 0,
              field: 0,
              object: 1,
              operation: "write",
              slot: 0,
              consequent: 1,
              alternate: 2,
              ...span,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 2, slot: 1, ...span }],
            terminator: { kind: "return", value: 2, ...span },
          },
          {
            id: 2,
            instructions: [],
            terminator: { kind: "trap", ...span },
          },
        ],
      },
    ],
  };
  const words = codeWords(module);
  // record-new initializes absent presence byte with `strb wzr, [x9, #24]`
  const strbZero = encodeWord({ op: "strb", rt: "zr", rn: 9, offset: 24 });
  assert.ok(
    words.includes(strbZero),
    "record-new should emit immediate-offset strb wzr, [x9, #24]",
  );
  // record write sets presence byte with `strb w10, [rn, #24]` (no add x12, x9, x12)
  const hasStrbAt24 = words.some((w) => {
    // STRB (unsigned offset): bits 31..22 = 0011100100 (0x39000000), imm12 at bits 21..10, rt at 4..0
    const isStrb = (w & 0xffc00000) === 0x39000000;
    const imm12 = (w >>> 10) & 0xfff;
    const rt = w & 0x1f;
    return isStrb && imm12 === 24 && rt === 10;
  });
  assert.ok(
    hasStrbAt24,
    "record write should emit immediate-offset strb w10, [rn, #24]",
  );
});

test("planBarrierElision elides property-store value barrier for cross-block proven primitives", () => {
  const fn: FunctionIR = {
    id: 0,
    name: "prop_store_cross_block_primitive",
    exported: true,
    parameters: [0, 1, 2],
    // slots: 0=obj(general), 1=site(ref), 2=unknownVal(general), 3=primSlot(general)
    slots: ["general", "reference", "general", "general"],
    returnType: "boolean",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 42, ...span },
          { kind: "general-wrap", id: 1, value: 0, ...span },
          { kind: "store", slot: 3, value: 1, ...span },
        ],
        terminator: { kind: "jump", target: 1, ...span },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 2, slot: 0, ...span },
          { kind: "load", id: 3, slot: 1, ...span },
          { kind: "load", id: 4, slot: 3, ...span },
          {
            kind: "property-store",
            id: 5,
            object: 2,
            site: 3,
            value: 4,
            record: 0,
            field: 2,
            count: 2,
            siteRecord: 1,
            siteField: 0,
            epochRecord: 2,
            epochField: 0,
            ...span,
          },
          { kind: "load", id: 6, slot: 2, ...span },
          {
            kind: "property-store",
            id: 7,
            object: 2,
            site: 3,
            value: 6,
            record: 0,
            field: 2,
            count: 2,
            siteRecord: 1,
            siteField: 0,
            epochRecord: 2,
            epochField: 0,
            ...span,
          },
        ],
        terminator: { kind: "return", value: 7, ...span },
      },
    ],
  };
  const types = new Map<number, ScalarType>([
    [0, "number"],
    [1, "general"],
    [2, "general"],
    [3, "reference"],
    [4, "general"],
    [5, "boolean"],
    [6, "general"],
    [7, "boolean"],
  ]);
  const plan = planBarrierElision(
    fn,
    undefined,
    (id) => types.get(id) ?? "general",
    10_000,
  );
  assert.ok(plan !== undefined);
  const primStore = fn.blocks[1]?.instructions[3];
  const unknownStore = fn.blocks[1]?.instructions[5];
  assert.ok(primStore !== undefined && unknownStore !== undefined);
  assert.equal(plan.skipInstruction.has(primStore), true);
  assert.equal(plan.skipInstruction.has(unknownStore), false);
});
