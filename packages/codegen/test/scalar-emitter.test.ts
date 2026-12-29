import { nativeStringLiteralField } from "@tint/abi/host";
import { darwinHostABI } from "@tint/platform/darwin/host-abi";
import { frameRoots } from "./frame-roots.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ModuleIR, RecordField } from "@tint/ir/scalar";
import { decodeStackMaps, emitModule } from "@tint/codegen/aarch64/scalar";
import { encode, relativeAddress } from "@tint/codegen/aarch64/isa";
const span = { start: 1, end: 3 };
/** ldr x10, [xn]: a descriptor read through x9 or the object's GP home. */
function descriptorLoad(word: number): boolean {
  return (word & 0xfffffc1f) >>> 0 === 0xf940000a;
}
/** A call at `offset` to `target`: a BL in reach, or the long x16 sequence
 * that ends at `offset` when the module needed full-range calls. */
function relativeCallMatches(
  view: DataView,
  offset: number,
  target: number,
): boolean {
  const bl = encode({ op: "bl", displacement: target - offset });
  if (bl.ok && view.getUint32(offset, true) === bl.value) return true;
  if (offset < 16) return false;
  const call = encode({ op: "blr", rn: 16 });
  assert.ok(call.ok);
  if (view.getUint32(offset, true) !== call.value) return false;
  const start = offset - 16;
  const address = relativeAddress(16, 17, target - start);
  assert.ok(address.ok);
  return address.value.every((instruction, index) => {
    const word = encode(instruction);
    return word.ok && view.getUint32(start + index * 4, true) === word.value;
  });
}

test("IR verification failures preserve the offending instruction span", () => {
  const result = emitModule({
    functions: [
      {
        id: 0,
        name: "invalid",
        exported: false,
        parameters: [],
        slots: [],
        returnType: "void",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 1, start: 37, end: 51 },
            ],
            terminator: { kind: "return", value: undefined, ...span },
          },
        ],
      },
    ],
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.function, 0);
    assert.equal(result.error.block, 0);
    assert.deepEqual(result.error.span, { start: 37, end: 51 });
  }
});
test("generational barriers cover managed writes and omit numeric-only stores", () => {
  for (const type of ["reference", "number", "general"] as const) {
    const module: ModuleIR = {
      records: [
        { byteLength: 32, fields: [{ offset: 16, type, mutable: true }] },
      ],
      functions: [
        {
          id: 0,
          name: "write",
          exported: true,
          parameters: [0, 1],
          slots: ["reference", type],
          returnType: "void",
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
        },
      ],
    };
    const ordinary = emitModule(module),
      barrier = emitModule(module, {
        maxByteLength: 0xffffffff,
        debugSpans: false,
        linearAllocation: false,
        generationalBarriers: true,
      });
    assert.ok(ordinary.ok);
    assert.ok(barrier.ok, JSON.stringify(barrier));
    assert.ok(
      !ordinary.value.helpers.some((h) => h.kind === "remember-object"),
    );
    assert.equal(
      barrier.value.helpers.some((h) => h.kind === "remember-object"),
      type !== "number",
    );
    // The nursery filter is inline: LDR x12, [x10, #56] (generational
    // state) precedes the helper call, so young objects skip the call.
    const view = new DataView(barrier.value.code.buffer),
      fn = barrier.value.functions[0]!;
    let filtered = false;
    for (
      let offset = fn.offset;
      offset < fn.offset + fn.byteLength;
      offset += 4
    )
      if (view.getUint32(offset, true) === 0xf9401d4c) filtered = true;
    assert.equal(filtered, type !== "number");
  }
});
test("a general field write to an old object skips the barrier helper for non-reference tags", () => {
  const module: ModuleIR = {
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "general", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "write",
        exported: true,
        parameters: [0, 1],
        slots: ["reference", "general"],
        returnType: "void",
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
      },
    ],
  };
  const result = emitModule(module, {
    maxByteLength: 0xffffffff,
    debugSpans: false,
    linearAllocation: false,
    generationalBarriers: true,
  });
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(result.value.code.buffer),
    fn = result.value.functions[0]!;
  const words: number[] = [];
  for (let offset = fn.offset; offset < fn.offset + fn.byteLength; offset += 4)
    words.push(view.getUint32(offset, true));
  // After the inline nursery test (LDR x12, [x10, #56]): tags 5..7 and 3
  // carry a reference (CMP x13, #5 / B.HS; CMP x13, #3 / B.NE skips).
  const state = words.indexOf(0xf9401d4c);
  assert.ok(state >= 0);
  const compare = (immediate: number): number => {
    const word = encode({
      op: "sub-imm",
      width: 64,
      rd: "zr",
      rn: 13,
      immediate,
      shift: 0,
      setFlags: true,
    });
    assert.ok(word.ok);
    return word.value;
  };
  const five = words.indexOf(compare(5), state),
    three = words.indexOf(compare(3), state);
  assert.ok(five > state && three > five, JSON.stringify({ five, three }));
});

test("record-new stores zero-valued fields as XZR without materializing them", () => {
  const module: ModuleIR = {
    records: [
      {
        byteLength: 48,
        fields: [
          { offset: 8, type: "optional-reference", mutable: true },
          { offset: 16, type: "general", mutable: true },
          { offset: 32, type: "number", mutable: true },
          { offset: 40, type: "boolean", mutable: true },
        ],
      },
    ],
    functions: [
      {
        id: 0,
        name: "fresh",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "reference-none", id: 0, ...span },
              { kind: "general-none", id: 1, ...span },
              { kind: "constant", id: 2, value: 0, ...span },
              { kind: "constant", id: 3, value: false, ...span },
              {
                kind: "record-new",
                id: 4,
                record: 0,
                arguments: [0, 1, 2, 3],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 4, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module);
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(result.value.code.buffer),
    fn = result.value.functions[0]!;
  const words: number[] = [];
  for (let offset = fn.offset; offset < fn.offset + fn.byteLength; offset += 4)
    words.push(view.getUint32(offset, true));
  const pair = (offset: number): number => {
    const word = encode({
      op: "stp",
      width: 64,
      rt: "zr",
      rt2: "zr",
      rn: 9,
      offset,
      mode: "offset",
    });
    assert.ok(word.ok);
    return word.value;
  };
  // Words 8..40 are zero: two STP XZR pairs, the fifth word one STR XZR.
  assert.ok(words.includes(pair(8)));
  assert.ok(words.includes(pair(24)));
  const single = encode({ op: "str", width: 64, rt: "zr", rn: 9, offset: 40 });
  assert.ok(single.ok);
  assert.ok(words.includes(single.value));
  // The constants are never materialized in the frame: no MOV x9, #0 and
  // no STR XZR, [sp, #imm].
  assert.ok(!words.includes(0xd2800009));
  assert.ok(!words.some((word) => (word & 0xffc003ff) >>> 0 === 0xf90003ff));
});

/** A function reading a four-entry property site (IR property-load) whose
 * miss test branches to block 1 (the miss, emitted after it) and block 2
 * (the hit), as code words. Object record 1 (shape, one value); site
 * record 2: own entries are a shape and a word index, inherited entries add
 * a holder and are followed by the epoch they were found under and the
 * epoch record (record 3). */
function propertyLoadWords(inherited: boolean, spill = false): number[] {
  const stride = inherited ? 32 : 16;
  const siteFields: RecordField[] = [];
  for (let entry = 0; entry < 4; entry++) {
    siteFields.push(
      { offset: 8 + entry * stride, type: "reference", mutable: true },
      { offset: 16 + entry * stride, type: "number", mutable: true },
    );
    if (inherited)
      siteFields.push({
        offset: 24 + entry * stride,
        type: "general",
        mutable: true,
      });
  }
  if (inherited)
    siteFields.push(
      { offset: 8 + 4 * stride, type: "number", mutable: true },
      { offset: 16 + 4 * stride, type: "reference", mutable: false },
      { offset: 24 + 4 * stride, type: "reference", mutable: false },
    );
  const spillFields: RecordField[] = [
    { offset: 8, type: "optional-reference", mutable: true },
  ];
  for (let slot = 0; slot < 16; slot++)
    spillFields.push({
      offset: 16 + slot * 16,
      type: "general",
      mutable: true,
    });
  const module: ModuleIR = {
    records: [
      { byteLength: 16, fields: [] },
      {
        byteLength: spill ? 40 : 32,
        fields: [
          { offset: 8, type: "optional-reference", mutable: true },
          { offset: 16, type: "general", mutable: true },
          ...(spill
            ? [
                {
                  offset: 32,
                  type: "optional-reference" as const,
                  mutable: true,
                },
              ]
            : []),
        ],
      },
      {
        byteLength: 8 + 4 * stride + (inherited ? 24 : 0),
        fields: siteFields,
      },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "number", mutable: true }],
      },
      { byteLength: 272, fields: spillFields },
    ],
    functions: [
      {
        id: 0,
        name: "read",
        exported: true,
        parameters: [0, 1],
        slots: ["general", "reference", "general"],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              {
                kind: "property-load",
                id: 2,
                object: 0,
                site: 1,
                record: 1,
                field: 1,
                count: 1,
                siteRecord: 2,
                siteField: 0,
                inherited,
                entries: 4,
                epochRecord: 3,
                epochField: 0,
                ...(spill ? { spillRecord: 4, spillField: 2 } : {}),
                ...span,
              },
              { kind: "store", slot: 2, value: 2, ...span },
              { kind: "general-is", id: 3, value: 2, type: "absent", ...span },
            ],
            terminator: {
              kind: "branch",
              condition: 3,
              consequent: 1,
              alternate: 2,
              ...span,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "general-none", id: 4, ...span }],
            terminator: { kind: "return", value: 4, ...span },
          },
          {
            id: 2,
            instructions: [{ kind: "load", id: 5, slot: 2, ...span }],
            terminator: { kind: "return", value: 5, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module);
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(result.value.code.buffer),
    fn = result.value.functions[0]!;
  const words: number[] = [];
  for (let offset = fn.offset; offset < fn.offset + fn.byteLength; offset += 4)
    words.push(view.getUint32(offset, true));
  return words;
}

test("a fused four-entry property load tests entries 1-3 in a cold stub", () => {
  const words = propertyLoadWords(false);
  // CMP x17, x12 once per entry: entry 0 inline, entries 1-3 in the stub.
  const compare = encode({
    op: "sub-reg",
    width: 64,
    rd: "zr",
    rn: 17,
    rm: 12,
    shift: "lsl",
    amount: 0,
    setFlags: true,
  });
  assert.ok(compare.ok);
  const at = words.flatMap((word, index) =>
    word === compare.value ? [index] : [],
  );
  assert.equal(at.length, 4);
  // Entry 0's mismatch branches forward past the hit and miss code to the
  // stub, so the stub's compares follow every other instruction of the body.
  assert.ok(at[1]! - at[0]! > 4);
});

test("own entry-0 fast path omits spill check on polymorphic cold-stub property loads", () => {
  // Own 4-entry load with spill storage: entry 0 never emits `cmp x13, #0`
  // on the hot path (spill walk runs only from entries 1..3 in the cold stub).
  const ownSpill = propertyLoadWords(false, true);
  const cmpX13Zero = encode({
    op: "sub-imm",
    width: 64,
    rd: "zr",
    rn: 13,
    immediate: 0,
    shift: 0,
    setFlags: true,
  });
  assert.ok(cmpX13Zero.ok);
  assert.equal(
    ownSpill.filter((w) => w === cmpX13Zero.value).length,
    0,
    "own entry-0 hot path must not emit cmp x13, #0",
  );
});

test("consecutive fused property loads on the same receiver reuse x17 internalShape across the join", () => {
  const siteFields = [];
  for (let entry = 0; entry < 4; entry++) {
    const at = 8 + entry * 16;
    siteFields.push(
      { offset: at, type: "reference" as const, mutable: true },
      { offset: at + 8, type: "number" as const, mutable: true },
    );
  }
  const module: ModuleIR = {
    records: [
      { byteLength: 16, fields: [] },
      {
        byteLength: 48,
        fields: [
          { offset: 8, type: "optional-reference", mutable: true },
          { offset: 16, type: "general", mutable: true },
          { offset: 32, type: "general", mutable: true },
        ],
      },
      { byteLength: 72, fields: siteFields },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "number", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "two_loads",
        exported: true,
        parameters: [0, 1, 2],
        slots: ["general", "reference", "reference", "general"],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              {
                kind: "property-load",
                id: 2,
                object: 0,
                site: 1,
                record: 1,
                field: 1,
                count: 2,
                siteRecord: 2,
                siteField: 0,
                inherited: false,
                entries: 4,
                epochRecord: 3,
                epochField: 0,
                ...span,
              },
              { kind: "store", slot: 3, value: 2, ...span },
              { kind: "general-is", id: 3, value: 2, type: "absent", ...span },
            ],
            terminator: {
              kind: "branch",
              condition: 3,
              consequent: 2,
              alternate: 1,
              ...span,
            },
          },
          {
            // Join block: second load on the SAME receiver slot 0.
            id: 1,
            instructions: [
              { kind: "load", id: 4, slot: 0, ...span },
              { kind: "load", id: 5, slot: 2, ...span },
              {
                kind: "property-load",
                id: 6,
                object: 4,
                site: 5,
                record: 1,
                field: 1,
                count: 2,
                siteRecord: 2,
                siteField: 0,
                inherited: false,
                entries: 4,
                epochRecord: 3,
                epochField: 0,
                ...span,
              },
              { kind: "store", slot: 3, value: 6, ...span },
              { kind: "general-is", id: 7, value: 6, type: "absent", ...span },
            ],
            terminator: {
              kind: "branch",
              condition: 7,
              consequent: 4,
              alternate: 3,
              ...span,
            },
          },
          {
            // Cold miss for first load -> jumps to join block 1.
            id: 2,
            instructions: [
              { kind: "general-none", id: 8, ...span },
              { kind: "store", slot: 3, value: 8, ...span },
            ],
            terminator: { kind: "jump", target: 1, ...span },
          },
          {
            id: 3,
            instructions: [{ kind: "load", id: 9, slot: 3, ...span }],
            terminator: { kind: "return", value: 9, ...span },
          },
          {
            id: 4,
            instructions: [{ kind: "general-none", id: 10, ...span }],
            terminator: { kind: "return", value: 10, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module, {});
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(result.value.code.buffer),
    fn = result.value.functions[0]!;
  const words: number[] = [];
  for (let offset = fn.offset; offset < fn.offset + fn.byteLength; offset += 4)
    words.push(view.getUint32(offset, true));
  const ldrShape = encode({ op: "ldr", width: 64, rt: 17, rn: 10, offset: 8 });
  const cmpShape = encode({
    op: "sub-reg",
    width: 64,
    rd: "zr",
    rn: 17,
    rm: 12,
    shift: "lsl",
    amount: 0,
    setFlags: true,
  });
  assert.ok(ldrShape.ok && cmpShape.ok);
  const shapeLoads = words.flatMap((w, i) => (w === ldrShape.value ? [i] : []));
  const shapeCmps = words.flatMap((w, i) => (w === cmpShape.value ? [i] : []));
  // Two hot entry-0 compares happen BEFORE the cold miss block reloads x17;
  // there is only ONE `ldr x17, [x10, #8]` before the second hot compare!
  assert.equal(shapeCmps.length, 8);
  const hotShapeLoads = shapeLoads.filter((idx) => idx < shapeCmps[1]!);
  assert.equal(hotShapeLoads.length, 1);
  // And the cold miss block emits the second `ldr x17, [x10, #8]` after the hot path.
  assert.equal(shapeLoads.length, 2);
});

test("consecutive fused property loads reuse x17 across a hit bridge and record:read join", () => {
  const span = { start: 0, end: 0 };
  const siteFields = [];
  for (let i = 0; i < 4; i++) {
    const at = 8 + i * 16;
    siteFields.push(
      { offset: at, type: "reference" as const, mutable: true },
      { offset: at + 8, type: "number" as const, mutable: true },
    );
  }
  const module: ModuleIR = {
    records: [
      { byteLength: 16, fields: [] },
      {
        byteLength: 48,
        fields: [
          { offset: 8, type: "optional-reference", mutable: true },
          { offset: 16, type: "general", mutable: true },
          { offset: 32, type: "general", mutable: true },
        ],
      },
      { byteLength: 72, fields: siteFields },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "number", mutable: true }],
      },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "reference", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "two_loads_bridge",
        exported: true,
        parameters: [0, 1, 2],
        slots: ["general", "reference", "reference", "general", "reference"],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              {
                kind: "property-load",
                id: 2,
                object: 0,
                site: 1,
                record: 1,
                field: 1,
                count: 2,
                siteRecord: 2,
                siteField: 0,
                inherited: false,
                entries: 4,
                epochRecord: 3,
                epochField: 0,
                ...span,
              },
              { kind: "store", slot: 3, value: 2, ...span },
              { kind: "general-is", id: 3, value: 2, type: "absent", ...span },
            ],
            terminator: {
              kind: "branch",
              condition: 3,
              consequent: 2,
              alternate: 1,
              ...span,
            },
          },
          {
            // Single-pred hit bridge jumping to join block 3.
            id: 1,
            instructions: [],
            terminator: { kind: "jump", target: 3, ...span },
          },
          {
            // Cold miss for first load -> jumps to join block 3.
            id: 2,
            instructions: [
              { kind: "general-none", id: 8, ...span },
              { kind: "store", slot: 3, value: 8, ...span },
            ],
            terminator: { kind: "jump", target: 3, ...span },
          },
          {
            // Join block: loads next IC site via record:read into slot 4.
            id: 3,
            instructions: [{ kind: "load", id: 4, slot: 2, ...span }],
            terminator: {
              kind: "record",
              operation: "read",
              object: 4,
              record: 4,
              field: 0,
              slot: 4,
              consequent: 4,
              alternate: 6,
              ...span,
            },
          },
          {
            // Single-pred successor block: second load on the SAME receiver slot 0.
            id: 4,
            instructions: [
              { kind: "load", id: 5, slot: 0, ...span },
              { kind: "load", id: 6, slot: 4, ...span },
              {
                kind: "property-load",
                id: 7,
                object: 5,
                site: 6,
                record: 1,
                field: 1,
                count: 2,
                siteRecord: 2,
                siteField: 0,
                inherited: false,
                entries: 4,
                epochRecord: 3,
                epochField: 0,
                ...span,
              },
              { kind: "store", slot: 3, value: 7, ...span },
              { kind: "general-is", id: 9, value: 7, type: "absent", ...span },
            ],
            terminator: {
              kind: "branch",
              condition: 9,
              consequent: 6,
              alternate: 5,
              ...span,
            },
          },
          {
            id: 5,
            instructions: [{ kind: "load", id: 10, slot: 3, ...span }],
            terminator: { kind: "return", value: 10, ...span },
          },
          {
            id: 6,
            instructions: [{ kind: "general-none", id: 11, ...span }],
            terminator: { kind: "return", value: 11, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module, {});
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(result.value.code.buffer),
    fn = result.value.functions[0]!;
  const words: number[] = [];
  for (let offset = fn.offset; offset < fn.offset + fn.byteLength; offset += 4)
    words.push(view.getUint32(offset, true));
  const ldrShape = encode({ op: "ldr", width: 64, rt: 17, rn: 10, offset: 8 });
  const cmpShape = encode({
    op: "sub-reg",
    width: 64,
    rd: "zr",
    rn: 17,
    rm: 12,
    shift: "lsl",
    amount: 0,
    setFlags: true,
  });
  assert.ok(ldrShape.ok && cmpShape.ok);
  const shapeLoads = words.flatMap((w, i) => (w === ldrShape.value ? [i] : []));
  const shapeCmps = words.flatMap((w, i) => (w === cmpShape.value ? [i] : []));
  assert.equal(shapeCmps.length, 8);
  const hotShapeLoads = shapeLoads.filter((idx) => idx < shapeCmps[1]!);
  assert.equal(hotShapeLoads.length, 1);
  assert.equal(shapeLoads.length, 2);
});

test("four-argument script entry uses a single fast-path arity guard instead of per-arg cascade", () => {
  const module: ModuleIR = {
    records: [],
    functions: [
      {
        id: 0,
        name: "four_args",
        exported: false,
        scriptEntry: true,
        parameters: [0, 1, 2, 3],
        slots: [
          "general",
          "general",
          "general",
          "optional-reference",
          "general",
        ],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 0, ...span },
              { kind: "script-argument", id: 1, index: 0, ...span },
              { kind: "constant", id: 2, value: 1, ...span },
              { kind: "script-argument", id: 3, index: 2, ...span },
              { kind: "constant", id: 4, value: 2, ...span },
              { kind: "script-argument", id: 5, index: 4, ...span },
              { kind: "constant", id: 6, value: 3, ...span },
              { kind: "script-argument", id: 7, index: 6, ...span },
              { kind: "store", slot: 4, value: 7, ...span },
              { kind: "load", id: 8, slot: 4, ...span },
            ],
            terminator: { kind: "return", value: 8, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module, {});
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(result.value.code.buffer),
    fn = result.value.functions[0]!;
  const words: number[] = [];
  for (let offset = fn.offset; offset < fn.offset + fn.byteLength; offset += 4)
    words.push(view.getUint32(offset, true));
  const cmpX17Eq4 = encode({
    op: "sub-imm",
    width: 64,
    rd: "zr",
    rn: 17,
    immediate: 4,
    shift: 0,
    setFlags: true,
  });
  const cmpX17Eq1 = encode({
    op: "sub-imm",
    width: 64,
    rd: "zr",
    rn: 17,
    immediate: 1,
    shift: 0,
    setFlags: true,
  });
  assert.ok(cmpX17Eq4.ok && cmpX17Eq1.ok);
  const at4 = words.indexOf(cmpX17Eq4.value);
  const at1 = words.indexOf(cmpX17Eq1.value);
  assert.ok(at4 >= 0, "expected fast-path cmp x17, #4");
  assert.ok(
    at1 > at4,
    "short-arg cascade (cmp x17, #1) must live in the cold stub after the fast-path cmp x17, #4",
  );
});

test("five-argument leaf script entry pipelines FP-pair spills across x10..x13 without storing arg count", () => {
  const module: ModuleIR = {
    records: [],
    functions: [
      {
        id: 0,
        name: "five_args",
        exported: false,
        scriptEntry: true,
        parameters: [0, 1, 2, 3],
        slots: [
          "general",
          "general",
          "general",
          "optional-reference",
          "general",
        ],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 0, ...span },
              { kind: "script-argument", id: 1, index: 0, ...span },
              { kind: "constant", id: 2, value: 1, ...span },
              { kind: "script-argument", id: 3, index: 2, ...span },
              { kind: "constant", id: 4, value: 2, ...span },
              { kind: "script-argument", id: 5, index: 4, ...span },
              { kind: "constant", id: 6, value: 3, ...span },
              { kind: "script-argument", id: 7, index: 6, ...span },
              { kind: "constant", id: 8, value: 4, ...span },
              { kind: "script-argument", id: 9, index: 8, ...span },
              { kind: "store", slot: 4, value: 9, ...span },
              { kind: "load", id: 10, slot: 4, ...span },
            ],
            terminator: { kind: "return", value: 10, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module, {});
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(result.value.code.buffer),
    fn = result.value.functions[0]!;
  const words: number[] = [];
  for (let offset = fn.offset; offset < fn.offset + fn.byteLength; offset += 4)
    words.push(view.getUint32(offset, true));
  const fmovX10D0 = encode({ op: "fmov-x-d", rd: 10, rn: 0 });
  const fmovX12D2 = encode({ op: "fmov-x-d", rd: 12, rn: 2 });
  assert.ok(fmovX10D0.ok && fmovX12D2.ok);
  const atD0 = words.indexOf(fmovX10D0.value);
  const atD2 = words.indexOf(fmovX12D2.value);
  assert.ok(
    atD0 >= 0 && atD2 > atD0,
    "expected pipelined fmov x10, d0 and fmov x12, d2",
  );
  // No `str x17, [sp, #imm]` should be emitted in the fast path (leaf 5-arg
  // entry never reads scriptCountOffset).
  const strX17SpMask = 0xffc003ff;
  const strX17SpPat = 0xf90003f1; // STR x17, [sp, #uimm]
  const hotStrX17 = words
    .slice(0, atD2)
    .filter((word) => (word & strX17SpMask) >>> 0 === strX17SpPat);
  assert.equal(hotStrX17.length, 0);
});

test("an inherited entry with slot 0 selects its direct cached value", () => {
  // On cold-stub targets, inherited slot 0 falls straight through to a direct
  // ldp from `[site, #first+16]` after `cbnz x13, ownOrSpillColdStub`, removing
  // the own-slot address add and `csel` from the hot path.
  const cbnzX13Mask = 0xff00001f;
  const cbnzX13Pattern = 0xb500000d; // CBNZ x13, #imm
  const count = (words: number[]): number =>
    words.filter((word) => (word & cbnzX13Mask) >>> 0 === cbnzX13Pattern)
      .length;
  assert.ok(count(propertyLoadWords(true)) >= 1);
  assert.equal(count(propertyLoadWords(false)), 0);
});

test("a property load with spill storage walks chunks in a cold stub", () => {
  const extractChunk = encode({
    op: "ubfm",
    width: 64,
    rd: 12,
    rn: 13,
    immr: 16,
    imms: 31,
  });
  assert.ok(extractChunk.ok);
  const count = (words: number[]): number =>
    words.filter((word) => word === extractChunk.value).length;
  assert.equal(count(propertyLoadWords(true, true)), 1);
  assert.equal(count(propertyLoadWords(false, true)), 1);
  assert.equal(count(propertyLoadWords(true, false)), 0);
});

function propertyStoreWords(primitiveValue: boolean): number[] {
  const siteFields = [];
  for (let entry = 0; entry < 4; entry++) {
    const at = 8 + entry * 32;
    siteFields.push(
      { offset: at, type: "reference" as const, mutable: true },
      { offset: at + 8, type: "number" as const, mutable: true },
      { offset: at + 16, type: "optional-reference" as const, mutable: true },
      { offset: at + 24, type: "number" as const, mutable: true },
    );
  }
  siteFields.push({ offset: 136, type: "reference" as const, mutable: false });
  const instructions: ModuleIR["functions"][number]["blocks"][number]["instructions"] =
    [
      { kind: "load", id: 0, slot: 0, ...span },
      { kind: "load", id: 1, slot: 1, ...span },
      ...(primitiveValue
        ? ([
            { kind: "constant", id: 6, value: 42, ...span },
            { kind: "general-wrap", id: 2, value: 6, ...span },
          ] as const)
        : ([{ kind: "load", id: 2, slot: 2, ...span }] as const)),
      {
        kind: "property-store",
        id: 3,
        object: 0,
        site: 1,
        value: 2,
        record: 1,
        field: 1,
        count: 1,
        siteRecord: 2,
        siteField: 0,
        entries: 4,
        epochRecord: 3,
        epochField: 0,
        ...span,
      },
    ];
  const module: ModuleIR = {
    records: [
      { byteLength: 16, fields: [] },
      {
        byteLength: 32,
        fields: [
          { offset: 8, type: "optional-reference", mutable: true },
          { offset: 16, type: "general", mutable: true },
        ],
      },
      { byteLength: 144, fields: siteFields },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "number", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "write",
        exported: true,
        parameters: [0, 1, 2],
        slots: ["general", "reference", "general"],
        returnType: "boolean",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions,
            terminator: {
              kind: "branch",
              condition: 3,
              consequent: 1,
              alternate: 2,
              ...span,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "constant", id: 4, value: true, ...span }],
            terminator: { kind: "return", value: 4, ...span },
          },
          {
            id: 2,
            instructions: [{ kind: "constant", id: 5, value: false, ...span }],
            terminator: { kind: "return", value: 5, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module, { generationalBarriers: true });
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(result.value.code.buffer),
    fn = result.value.functions[0]!;
  const words: number[] = [];
  for (let offset = fn.offset; offset < fn.offset + fn.byteLength; offset += 4)
    words.push(view.getUint32(offset, true));
  return words;
}

test("property-store moves shape transitions to a cold stub and elides write barriers for known primitives", () => {
  const generalWords = propertyStoreWords(false);
  const primitiveWords = propertyStoreWords(true);
  // Both move shape transitions behind CBNZ x14 to a cold stub and never leave
  // an unpatched zero-displacement B.LO self-branch inside that cold stub.
  const cbnzX14Mask = 0xff00001f;
  const cbnzX14Pattern = 0xb500000e; // CBNZ x14, #imm
  const bloZero = encode({ op: "b.cond", condition: "cc", displacement: 0 });
  assert.ok(bloZero.ok);
  for (const words of [generalWords, primitiveWords]) {
    assert.ok(
      words.some((word) => (word & cbnzX14Mask) >>> 0 === cbnzX14Pattern),
    );
    assert.equal(
      words.filter((word) => word === bloZero.value).length,
      0,
      "cold transition stub must not emit an unpatched B.LO 0",
    );
  }
  // Known primitive stores omit the 0xe8 reference-tag bitmask test (LSRV x12,
  // x12, x14) on the in-place fast path, while general stores keep it.
  const lsrvTag = encode({ op: "lsrv", width: 64, rd: 12, rn: 12, rm: 14 });
  assert.ok(lsrvTag.ok);
  assert.equal(generalWords.filter((word) => word === lsrvTag.value).length, 1);
  assert.equal(
    primitiveWords.filter((word) => word === lsrvTag.value).length,
    0,
  );
});

test("fused script-entry pairs context/invoke loads, skips null tag payload check, and fuses the branch", () => {
  const module: ModuleIR = {
    records: [
      { byteLength: 16, fields: [] },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "reference", mutable: false }],
      },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "optional-reference", mutable: true }],
      },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "optional-reference", mutable: true }],
      },
      {
        // Hot fields layout: context (+8), scriptInvoke (+16), constructible (+24)
        byteLength: 32,
        fields: [
          { offset: 8, type: "reference", mutable: false },
          { offset: 16, type: "optional-reference", mutable: false },
          { offset: 24, type: "boolean", mutable: false },
        ],
      },
      {
        byteLength: 32,
        fields: [
          { offset: 8, type: "reference", mutable: false },
          { offset: 16, type: "general", mutable: false },
        ],
      },
    ],
    functions: [
      {
        id: 0,
        name: "scriptTarget",
        exported: false,
        scriptEntry: true,
        parameters: [0, 1, 2, 3],
        slots: ["general", "general", "general", "optional-reference"],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "general-none", id: 0, ...span }],
            terminator: { kind: "return", value: 0, ...span },
          },
        ],
      },
      {
        id: 1,
        name: "fusedCaller",
        exported: true,
        parameters: [0, 1],
        slots: ["general", "reference", "optional-reference"],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              {
                kind: "script-entry",
                id: 2,
                callee: 0,
                realm: 1,
                construct: false,
                realmRecord: 1,
                agentField: 0,
                agentRecord: 2,
                activeField: 0,
                objectRecord: 3,
                registerCallField: 0,
                entryRecord: 4,
                invokeField: 1,
                contextField: 0,
                constructibleField: 2,
                contextRecord: 5,
                realmField: 0,
                scriptOrModuleField: 1,
                ...span,
              },
              { kind: "store", slot: 2, value: 2, ...span },
              { kind: "reference-none", id: 3, ...span },
              {
                kind: "binary",
                id: 4,
                operator: "!==",
                left: 2,
                right: 3,
                ...span,
              },
            ],
            terminator: {
              kind: "branch",
              condition: 4,
              consequent: 1,
              alternate: 2,
              ...span,
            },
          },
          {
            id: 1,
            instructions: [
              { kind: "load", id: 5, slot: 2, ...span },
              { kind: "reference-value", id: 6, value: 5, ...span },
              { kind: "load", id: 7, slot: 0, ...span },
              { kind: "general-none", id: 8, ...span },
              { kind: "reference-none", id: 9, ...span },
              {
                kind: "call-indirect",
                id: 10,
                callee: 6,
                target: 0,
                arguments: [7, 8, 8, 9],
                scriptArguments: [],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 10, ...span },
          },
          {
            id: 2,
            instructions: [{ kind: "general-none", id: 11, ...span }],
            terminator: { kind: "return", value: 11, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module);
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(result.value.code.buffer),
    fn = result.value.functions[1]!;
  const words: number[] = [];
  for (let offset = fn.offset; offset < fn.offset + fn.byteLength; offset += 4)
    words.push(view.getUint32(offset, true));
  const ldpEntry = encode({
    op: "ldp",
    width: 64,
    rt: 9,
    rt2: 11,
    rn: 12,
    offset: 8,
    mode: "offset",
  });
  const ldpCall = encode({
    op: "ldp",
    width: 64,
    rt: 16,
    rt2: 1,
    rn: 12,
    offset: 8,
    mode: "offset",
  });
  const cmpZeroX9 = encode({
    op: "sub-imm",
    width: 64,
    rd: "zr",
    rn: 9,
    immediate: 0,
    shift: 0,
    setFlags: true,
  });
  assert.ok(ldpEntry.ok && ldpCall.ok && cmpZeroX9.ok);
  assert.equal(words.filter((w) => w === ldpEntry.value).length, 1);
  assert.equal(words.filter((w) => w === ldpCall.value).length, 1);
  assert.equal(
    words.filter((w) => w === cmpZeroX9.value).length,
    0,
    "fused script-entry must omit the redundant entry !== undefined compare",
  );
  // Only one CBZ x10 (for `active === 0` in the cold context-mismatch stub);
  // the hot path omits `cbz x10` on `callee.payload` (tag === 5 is non-null).
  const cbzX10Mask = 0xff00001f;
  const cbzX10Pattern = 0xb400000a;
  assert.equal(
    words.filter((w) => (w & cbzX10Mask) >>> 0 === cbzX10Pattern).length,
    1,
  );
});

test("noLegacyArguments script entries omit unused actual spills while legacy entries elide dead list slots", () => {
  const buildEntry = (noLegacyArguments: boolean): number[] => {
    const module: ModuleIR = {
      records: [{ byteLength: 16, fields: [] }],
      functions: [
        {
          id: 0,
          name: "helper",
          exported: false,
          parameters: [],
          slots: [],
          returnType: "general",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                {
                  kind: "record-new",
                  id: 0,
                  record: 0,
                  arguments: [],
                  ...span,
                },
                { kind: "general-wrap", id: 1, value: 0, ...span },
              ],
              terminator: { kind: "return", value: 1, ...span },
            },
          ],
        },
        {
          id: 1,
          name: "entry",
          exported: false,
          scriptEntry: true,
          ...(noLegacyArguments ? { noLegacyArguments: true } : {}),
          parameters: [0, 1, 2, 3],
          slots: ["general", "general", "general", "optional-reference"],
          returnType: "general",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "call", id: 0, target: 0, arguments: [], ...span },
              ],
              terminator: { kind: "return", value: 0, ...span },
            },
          ],
        },
      ],
    };
    const result = emitModule(module);
    assert.ok(result.ok, JSON.stringify(result));
    const view = new DataView(result.value.code.buffer),
      fn = result.value.functions[1]!;
    const words: number[] = [];
    for (
      let offset = fn.offset;
      offset < fn.offset + fn.byteLength;
      offset += 4
    )
      words.push(view.getUint32(offset, true));
    return words;
  };
  const legacyWords = buildEntry(false);
  const strictWords = buildEntry(true);
  const tstX2 = encode({
    op: "ands-imm",
    width: 64,
    rd: "zr",
    rn: 2,
    n: 1,
    immr: 0,
    imms: 0,
  });
  const cselList = encode({
    op: "csel",
    width: 64,
    rd: 16,
    rn: 2,
    rm: "zr",
    condition: "eq",
  });
  const cmpExtra = encode({
    op: "sub-imm",
    width: 64,
    rd: "zr",
    rn: 17,
    immediate: 3,
    shift: 0,
    setFlags: true,
  });
  assert.ok(tstX2.ok && cselList.ok && cmpExtra.ok);
  // Both elide the unread listSlot spill (param 3 is never read).
  assert.equal(legacyWords.filter((w) => w === cselList.value).length, 0);
  assert.equal(strictWords.filter((w) => w === cselList.value).length, 0);
  // Legacy non-leaf entries still unpack count & extra actuals for fn.arguments;
  // noLegacyArguments entries omit both completely.
  assert.equal(legacyWords.filter((w) => w === tstX2.value).length, 1);
  assert.equal(strictWords.filter((w) => w === tstX2.value).length, 0);
  assert.ok(legacyWords.filter((w) => w === cmpExtra.value).length >= 1);
  assert.equal(strictWords.filter((w) => w === cmpExtra.value).length, 0);
});
test("call-indirect skips descriptor and signature checks for script-entry callees", () => {
  const module: ModuleIR = {
    records: [
      { byteLength: 16, fields: [] },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "reference", mutable: false }],
      },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "optional-reference", mutable: true }],
      },
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "optional-reference", mutable: true }],
      },
      {
        byteLength: 32,
        fields: [
          { offset: 8, type: "reference", mutable: false },
          { offset: 16, type: "boolean", mutable: false },
          { offset: 24, type: "optional-reference", mutable: false },
        ],
      },
      {
        byteLength: 32,
        fields: [
          { offset: 8, type: "reference", mutable: false },
          { offset: 16, type: "general", mutable: false },
        ],
      },
    ],
    functions: [
      {
        id: 0,
        name: "scriptTarget",
        exported: false,
        scriptEntry: true,
        parameters: [0, 1, 2, 3],
        slots: ["general", "general", "general", "optional-reference"],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "general-none", id: 0, ...span }],
            terminator: { kind: "return", value: 0, ...span },
          },
        ],
      },
      {
        id: 1,
        name: "provenCaller",
        exported: true,
        parameters: [0, 1],
        slots: ["general", "reference", "optional-reference"],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              {
                kind: "script-entry",
                id: 2,
                callee: 0,
                realm: 1,
                construct: false,
                realmRecord: 1,
                agentField: 0,
                agentRecord: 2,
                activeField: 0,
                objectRecord: 3,
                registerCallField: 0,
                entryRecord: 4,
                invokeField: 2,
                contextField: 0,
                constructibleField: 1,
                contextRecord: 5,
                realmField: 0,
                scriptOrModuleField: 1,
                ...span,
              },
              { kind: "store", slot: 2, value: 2, ...span },
              { kind: "load", id: 3, slot: 2, ...span },
              { kind: "reference-value", id: 4, value: 3, ...span },
              { kind: "general-none", id: 5, ...span },
              { kind: "reference-none", id: 6, ...span },
              {
                kind: "call-indirect",
                id: 7,
                callee: 4,
                target: 0,
                arguments: [0, 5, 5, 6],
                scriptArguments: [],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 7, ...span },
          },
        ],
      },
      {
        id: 2,
        name: "unprovenCaller",
        exported: true,
        parameters: [0, 1],
        slots: ["reference", "general"],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              { kind: "general-none", id: 2, ...span },
              { kind: "reference-none", id: 3, ...span },
              {
                kind: "call-indirect",
                id: 4,
                callee: 0,
                target: 0,
                arguments: [1, 2, 2, 3],
                scriptArguments: [],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 4, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module);
  assert.ok(result.ok, JSON.stringify(result));
  const sigLoad = encode({
    op: "ldr",
    width: 64,
    rt: 10,
    rn: 12,
    offset: 24,
  });
  assert.ok(sigLoad.ok);
  const view = new DataView(result.value.code.buffer);
  const countSigLoads = (fnIndex: number): number => {
    const fn = result.value.functions[fnIndex]!;
    let hits = 0;
    for (
      let offset = fn.offset;
      offset < fn.offset + fn.byteLength;
      offset += 4
    )
      if (view.getUint32(offset, true) === sigLoad.value) hits++;
    return hits;
  };
  assert.equal(countSigLoads(1), 0);
  assert.equal(countSigLoads(2), 1);
});

test("call-indirect skips descriptor and signature checks for closed-world scriptEntry record fields", () => {
  const module: ModuleIR = {
    records: [
      {
        byteLength: 24,
        fields: [
          { offset: 8, type: "reference", mutable: false },
          { offset: 16, type: "reference", mutable: false },
        ],
      },
    ],
    functions: [
      {
        id: 0,
        name: "scriptTarget",
        exported: false,
        scriptEntry: true,
        parameters: [0, 1, 2, 3],
        slots: ["general", "general", "general", "optional-reference"],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "general-none", id: 0, ...span }],
            terminator: { kind: "return", value: 0, ...span },
          },
        ],
      },
      {
        id: 1,
        name: "nonScriptTarget",
        exported: false,
        parameters: [],
        slots: [],
        returnType: "void",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [],
            terminator: { kind: "return", value: undefined, ...span },
          },
        ],
      },
      {
        id: 2,
        name: "main",
        exported: true,
        parameters: [],
        slots: ["optional-reference"],
        returnType: "void",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "function-new", id: 0, target: 0, ...span },
              { kind: "function-new", id: 1, target: 1, ...span },
              {
                kind: "record-new",
                id: 2,
                record: 0,
                arguments: [0, 1],
                ...span,
              },
              {
                kind: "record-read",
                id: 3,
                record: 0,
                field: 0,
                object: 2,
                ...span,
              },
              { kind: "general-none", id: 4, ...span },
              { kind: "reference-none", id: 5, ...span },
              {
                kind: "call-indirect",
                id: 6,
                target: 0,
                callee: 3,
                arguments: [4, 4, 4, 5],
                scriptArguments: [],
                ...span,
              },
              {
                kind: "record-read",
                id: 7,
                record: 0,
                field: 1,
                object: 2,
                ...span,
              },
              {
                kind: "call-indirect",
                id: 8,
                target: 0,
                callee: 7,
                arguments: [4, 4, 4, 5],
                scriptArguments: [],
                ...span,
              },
            ],
            terminator: { kind: "return", value: undefined, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module, { closedRoots: [2] });
  assert.ok(result.ok, JSON.stringify(result));
  const sigLoad = encode({
    op: "ldr",
    width: 64,
    rt: 10,
    rn: 12,
    offset: 24,
  });
  assert.ok(sigLoad.ok);
  const view = new DataView(result.value.code.buffer);
  const fn = result.value.functions[2]!;
  let hits = 0;
  for (let offset = fn.offset; offset < fn.offset + fn.byteLength; offset += 4)
    if (view.getUint32(offset, true) === sigLoad.value) hits++;
  // Field 0 (proven scriptEntry) skips signature load; field 1 (mixed) keeps it.
  assert.equal(hits, 1);
});

test("reference vector copies are one indexed loop with at most one barrier", () => {
  function words(rebase: boolean, generationalBarriers: boolean): number[] {
    const module: ModuleIR = {
      functions: [
        {
          id: 0,
          name: "copy",
          exported: true,
          parameters: [0, 1, 2],
          slots: ["reference", "reference", "number"],
          returnType: "void",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...span },
                { kind: "load", id: 1, slot: 1, ...span },
                { kind: "load", id: 2, slot: 2, ...span },
                {
                  kind: "reference-vector-copy",
                  source: 0,
                  target: 1,
                  count: 2,
                  rebase,
                  ...span,
                },
              ],
              terminator: { kind: "return", value: undefined, ...span },
            },
          ],
        },
      ],
    };
    const result = emitModule(module, {
      maxByteLength: 0xffffffff,
      debugSpans: false,
      linearAllocation: false,
      generationalBarriers,
    });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(
      result.value.helpers.some((h) => h.kind === "remember-object"),
      generationalBarriers,
    );
    const view = new DataView(result.value.code.buffer),
      fn = result.value.functions[0]!,
      out: number[] = [];
    for (let at = fn.offset; at < fn.offset + fn.byteLength; at += 4)
      out.push(view.getUint32(at, true));
    return out;
  }
  function word(instruction: Parameters<typeof encode>[0]): number {
    const encoded = encode(instruction);
    assert.ok(encoded.ok);
    return encoded.value;
  }
  // ldr x11, [x13, x12, lsl #3]; str x11, [x10, x12, lsl #3]; cmp x11, x14.
  const load = word({
      op: "ldr-indexed",
      size: 3,
      fp: false,
      rt: 11,
      rn: 13,
      rm: 12,
      scaled: true,
    }),
    store = word({
      op: "str-indexed",
      size: 3,
      fp: false,
      rt: 11,
      rn: 10,
      rm: 12,
      scaled: true,
    }),
    self = word({
      op: "sub-reg",
      width: 64,
      rd: "zr",
      rn: 11,
      rm: 14,
      shift: "lsl",
      amount: 0,
      setFlags: true,
    });
  for (const rebase of [false, true]) {
    const code = words(rebase, true);
    assert.equal(code.filter((w) => w === load).length, 1);
    assert.equal(code.filter((w) => w === store).length, 1);
    assert.equal(code.includes(self), rebase);
    // The barrier's nursery filter (ldr x12, [x10, #56]) appears once,
    // after the loop rather than per element.
    assert.equal(code.filter((w) => w === 0xf9401d4c).length, 1);
    assert.ok(code.indexOf(0xf9401d4c) > code.indexOf(store));
  }
  assert.ok(!words(true, false).includes(0xf9401d4c));
});
test("managed cell barriers cover initialization and mutation but omit reads and scalars", () => {
  for (const type of ["reference", "number", "general"] as const)
    for (const operation of ["read", "write", "initialize"] as const) {
      const module: ModuleIR = {
        records: [
          {
            byteLength: 48,
            fields: [{ offset: 24, stateOffset: 16, type, mutable: true }],
          },
        ],
        functions: [
          {
            id: 0,
            name: "cell",
            exported: true,
            parameters: [0, 1],
            slots: ["reference", type],
            returnType: "void",
            entry: 0,
            blocks: [
              {
                id: 0,
                instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
                terminator: {
                  kind: "record-cell",
                  record: 0,
                  field: 0,
                  object: 0,
                  operation,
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
      };
      const emitted = emitModule(module, {
        maxByteLength: 0xffffffff,
        debugSpans: false,
        linearAllocation: false,
        generationalBarriers: true,
      });
      assert.ok(emitted.ok, JSON.stringify(emitted));
      assert.equal(
        emitted.value.helpers.some(
          (helper) => helper.kind === "remember-object",
        ),
        type !== "number" && operation !== "read",
      );
    }
});
test("generational emission rejects untracked borrowed reference environments", () => {
  for (const type of [
    "number",
    "general",
    "primitive",
    "Uint32Array",
  ] as const) {
    const module: ModuleIR = {
      functions: [
        {
          id: 0,
          name: "borrowed",
          exported: true,
          parameters: [],
          slots: [],
          returnType: "void",
          entry: 0,
          environment: {
            byteLength: 32,
            cells: [
              {
                type,
                stateOffset: 0,
                valueOffset: 8,
                mutable: true,
                ...(type === "Uint32Array" ? { borrowed: true } : {}),
              },
            ],
          },
          blocks: [
            {
              id: 0,
              instructions: [],
              terminator: { kind: "return", value: undefined, ...span },
            },
          ],
        },
      ],
    };
    assert.ok(emitModule(module).ok);
    const emitted = emitModule(module, {
      maxByteLength: 0xffffffff,
      debugSpans: false,
      linearAllocation: false,
      generationalBarriers: true,
    });
    assert.equal(emitted.ok, type === "number");
    if (!emitted.ok)
      assert.match(emitted.error.message, /borrowed reference environment/);
  }
});
test("generational state publication emits a checked native host operation", () => {
  const result = emitModule({
    functions: [
      {
        id: 0,
        name: "publish",
        exported: true,
        parameters: [0, 1, 2, 3],
        slots: ["Uint32Array", "Uint32Array", "Uint8Array", "Float64Array"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              { kind: "load", id: 2, slot: 2, ...span },
              { kind: "load", id: 3, slot: 3, ...span },
              {
                kind: "host-call",
                id: 4,
                operation: "generational-state" as never,
                arguments: [0, 1, 2, 3],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 4, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
});
test("general values use two words and conditional root descriptors", () => {
  const result = emitModule(
    {
      records: [
        {
          byteLength: 32,
          fields: [{ offset: 16, type: "general", mutable: true }],
        },
      ],
      functions: [
        {
          id: 0,
          name: "general",
          exported: true,
          parameters: [0],
          slots: ["general"],
          returnType: "general",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
              terminator: { kind: "return", value: 0, ...span },
            },
          ],
        },
      ],
    },
    { aliasSlotLoads: false },
  );
  assert.ok(result.ok, JSON.stringify(result));
  const root = frameRoots(result.value)[0]!;
  assert.deepEqual(root.offsets, []);
  assert.equal(root.generalOffsets.length, 2);
  assert.equal(root.generalOffsets[1]! - root.generalOffsets[0]!, 16);
  assert.deepEqual(result.value.records[0]!.referenceOffsets, []);
  assert.deepEqual(result.value.records[0]!.generalOffsets, [16]);
});
test("general packing and checked extraction preserve scalar contracts", () => {
  const result = emitModule({
    functions: [
      {
        id: 0,
        name: "pack",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 42, ...span },
              { kind: "general-wrap", id: 1, value: 0, ...span },
              {
                kind: "general-value",
                id: 2,
                value: 1,
                type: "number",
                ...span,
              },
            ],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(frameRoots(result.value)[0]!.generalOffsets.length, 1);
});
test("primitive boxes use pointer ABI slots and traced record fields", () => {
  const result = emitModule({
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "primitive", mutable: false }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "primitive",
        exported: true,
        parameters: [0],
        slots: ["primitive"],
        returnType: "primitive",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "primitive-reference", id: 1, value: 0, ...span },
              { kind: "primitive-wrap", id: 2, value: 1, ...span },
            ],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.value.records[0]?.referenceOffsets, [16]);
  // The parameter plus two overlapping temporary pointers.
  assert.equal(frameRoots(result.value)[0]?.offsets.length, 3);
  assert.deepEqual(result.value.functions[0]?.signature.parameters[0], {
    kind: "integer",
    index: 4,
  });
});
function liveLocalFrame(count: number): ModuleIR {
  // Explicit stores keep the wide-addressing case after unused-slot cleanup.
  return {
    functions: [
      {
        id: 0,
        name: "large",
        exported: true,
        parameters: [],
        slots: Array.from({ length: count }, () => "number"),
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 7, ...span },
              ...Array.from({ length: count }, (_, slot) => ({
                kind: "store" as const,
                slot,
                value: 0,
                ...span,
              })),
              { kind: "load", id: 1, slot: count - 1, ...span },
            ],
            terminator: { kind: "return", value: 1, ...span },
          },
        ],
      },
    ],
  };
}
function fixture(): ModuleIR {
  return {
    functions: [
      {
        id: 0,
        name: "answer",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "constant", id: 0, value: 42, ...span }],
            terminator: { kind: "return", value: 0, ...span },
          },
        ],
      },
    ],
  };
}
test("emits deterministic framed native functions without mutating verified IR", () => {
  const ir = fixture(),
    before = structuredClone(ir),
    a = emitModule(ir),
    b = emitModule(ir);
  assert.equal(a.ok, true);
  assert.deepEqual(a, b);
  assert.deepEqual(ir, before);
  if (!a.ok) return;
  assert.ok(a.value.code.length > 0);
  assert.equal(a.value.code.length % 4, 0);
  assert.equal(a.value.functions[0]?.offset, 0);
  assert.equal(a.value.functions[0]?.frameBytes % 16, 0);
});
test("rejects invalid IR and output budgets without partial output", () => {
  const ir = fixture();
  assert.equal(emitModule(ir, { maxByteLength: 4 }).ok, false);
  assert.equal(emitModule(ir, { maxByteLength: NaN }).ok, false);
  const f = ir.functions[0];
  assert.ok(f);
  assert.equal(emitModule({ functions: [{ ...f, entry: 99 }] }).ok, false);
});
test("remainder emits a shared helper and large frames use indirect addressing", () => {
  const f = fixture().functions[0];
  assert.ok(f);
  const b = f.blocks[0];
  assert.ok(b);
  const r = emitModule({
    functions: [
      {
        ...f,
        blocks: [
          {
            ...b,
            instructions: [
              ...b.instructions,
              // A fractional dividend takes the helper.
              { kind: "constant", id: 5, value: 5.5, ...span },
              {
                kind: "binary",
                id: 1,
                operator: "%",
                left: 5,
                right: 0,
                ...span,
              },
            ],
            terminator: { kind: "return", value: 1, ...span },
          },
        ],
      },
    ],
  });
  assert.equal(r.ok, true);
  if (r.ok) {
    const helper = r.value.helpers[0];
    assert.equal(helper?.kind, "remainder");
    assert.ok(helper);
    const code = new DataView(r.value.code.buffer);
    let resolvedCall = false;
    for (let offset = 16; offset < helper.offset; offset += 4) {
      if (relativeCallMatches(code, offset, helper.offset)) resolvedCall = true;
    }
    assert.ok(resolvedCall, "shared helper calls must reach the helper");
  }
  // Exact integers divide inline, without the helper.
  const exact = emitModule({
    functions: [
      {
        ...f,
        blocks: [
          {
            ...b,
            instructions: [
              ...b.instructions,
              {
                kind: "binary",
                id: 1,
                operator: "%",
                left: 0,
                right: 0,
                ...span,
              },
            ],
            terminator: { kind: "return", value: 1, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(exact.ok);
  assert.deepEqual(exact.value.helpers, []);
  const large = emitModule(liveLocalFrame(4096));
  assert.ok(large.ok, JSON.stringify(large));
  assert.ok(large.value.functions[0]!.frameBytes > 32752);
});
test("typed ABI allocates independent banks and interleaves overflow in source order", () => {
  const types = [
    "boolean",
    "number",
    "boolean",
    "number",
    "boolean",
    "number",
    "boolean",
    "number",
    "boolean",
    "number",
    "boolean",
    "number",
    "number",
    "number",
    "number",
    "number",
  ] as const;
  const r = emitModule({
    functions: [
      {
        id: 0,
        name: "mixed",
        exported: false,
        parameters: types.map((_, i) => i),
        slots: types,
        returnType: "void",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [],
            terminator: { kind: "return", value: undefined, ...span },
          },
        ],
      },
    ],
  });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.value.functions[0]?.signature, {
    parameters: [
      { kind: "integer", index: 4 },
      { kind: "float", index: 0 },
      { kind: "integer", index: 5 },
      { kind: "float", index: 1 },
      { kind: "integer", index: 6 },
      { kind: "float", index: 2 },
      { kind: "integer", index: 7 },
      { kind: "float", index: 3 },
      { kind: "stack", index: 0 },
      { kind: "float", index: 4 },
      { kind: "stack", index: 8 },
      { kind: "float", index: 5 },
      { kind: "float", index: 6 },
      { kind: "float", index: 7 },
      { kind: "stack", index: 16 },
      { kind: "stack", index: 24 },
    ],
    stackBytes: 32,
  });
});
test("numeric helpers are shared, budgeted and linked after source functions", () => {
  const f = fixture().functions[0];
  assert.ok(f);
  const b = f.blocks[0];
  assert.ok(b);
  const ir: ModuleIR = {
    functions: [
      {
        ...f,
        blocks: [
          {
            ...b,
            instructions: [
              ...b.instructions,
              { kind: "constant", id: 5, value: 5.5, ...span },
              {
                kind: "binary",
                id: 1,
                operator: "%",
                left: 5,
                right: 0,
                ...span,
              },
              {
                kind: "binary",
                id: 2,
                operator: "&",
                left: 1,
                right: 0,
                ...span,
              },
              { kind: "unary", id: 3, operator: "~", operand: 2, ...span },
              {
                kind: "binary",
                id: 4,
                operator: ">>>",
                left: 3,
                right: 0,
                ...span,
              },
            ],
            terminator: { kind: "return", value: 4, ...span },
          },
        ],
      },
    ],
  };
  const r = emitModule(ir);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(
    r.value.helpers.map((h) => h.kind),
    ["remainder", "to-uint32"],
  );
  assert.deepEqual(emitModule(ir), r);
  const end = r.value.functions[0]?.byteLength;
  assert.ok(end);
  assert.equal(r.value.helpers[0]?.offset, end);
  const view = new DataView(r.value.code.buffer);
  let calls = 0;
  for (let offset = 0; offset < end; offset += 4) {
    if (
      r.value.helpers.some((helper) =>
        relativeCallMatches(view, offset, helper.offset),
      )
    )
      calls++;
  }
  // Remainder plus conversion of its unknown result; constants and bitwise
  // results need no generic conversion helper.
  assert.equal(calls, 2);
  const budget = emitModule(ir, { maxByteLength: end });
  assert.equal(budget.ok, false);
  if (!budget.ok) assert.equal(budget.error.code, "CODE_LIMIT");
  assert.deepEqual(emitModule(fixture()).ok, true);
});

test("environment cell reads inline guarded transfers with explicit failure branches", () => {
  const ir: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "read",
        exported: true,
        parameters: [0],
        slots: ["number"],
        returnType: "number",
        entry: 0,
        environment: {
          byteLength: 24,
          cells: [
            { type: "number", stateOffset: 0, valueOffset: 8, mutable: true },
          ],
        },
        blocks: [
          {
            id: 0,
            instructions: [],
            terminator: {
              kind: "cell",
              operation: "read",
              cell: 0,
              slot: 0,
              consequent: 1,
              alternate: 2,
              ...span,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
            terminator: { kind: "return", value: 0, ...span },
          },
          {
            id: 2,
            instructions: [{ kind: "constant", id: 1, value: -1, ...span }],
            terminator: { kind: "return", value: 1, ...span },
          },
        ],
      },
    ],
  };
  const r = emitModule(ir);
  assert.ok(r.ok);
  assert.equal(r.value.cellHelpers.length, 0);
  assert.ok(!emitModule(ir, { maxByteLength: r.value.code.length - 4 }).ok);
  const first = ir.functions[0];
  assert.ok(first);
  const shared = emitModule({
    functions: [first, { ...first, id: 1, name: "other" }],
  });
  assert.ok(shared.ok);
  assert.equal(shared.value.cellHelpers.length, 0);
});

test("literal throw pools preserve UTF-16, deduplicate strings and respect output budgets", () => {
  const value = "x\ud800\u0000";
  const ir: ModuleIR = {
    functions: [0, 1].map((id) => ({
      id,
      name: "throw" + id,
      exported: true,
      slots: [],
      parameters: [],
      returnType: "void",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [],
          terminator: { kind: "throw-literal", value, ...span },
        },
      ],
    })),
  };
  const r = emitModule(ir);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.value.strings.length, 1);
  assert.equal(r.value.code.length % 4, 0);
  const literal = r.value.strings[0];
  assert.ok(literal);
  const view = new DataView(r.value.code.buffer, r.value.code.byteOffset);
  assert.equal(view.getUint32(literal.offset + 8, true), 3);
  assert.equal(
    view.getUint32(literal.offset + 12, true),
    nativeStringLiteralField(value),
  );
  assert.deepEqual(
    [...r.value.code.slice(literal.offset + 16, literal.offset + 22)],
    [120, 0, 0, 216, 0, 0],
  );
  assert.ok(!emitModule(ir, { maxByteLength: r.value.code.length - 1 }).ok);
});

test("managed locals and block-local temporaries have separate zeroed root pools", () => {
  const s = { start: 0, end: 0 };
  const r = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "identity",
          exported: true,
          parameters: [0],
          slots: ["reference"],
          returnType: "reference",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [{ kind: "load", id: 0, slot: 0, ...s }],
              terminator: { kind: "jump", target: 1, ...s },
            },
            {
              id: 1,
              instructions: [
                { kind: "constant", id: 1, value: 42, ...s },
                { kind: "load", id: 2, slot: 0, ...s },
              ],
              terminator: { kind: "return", value: 2, ...s },
            },
          ],
        },
      ],
    },
    { aliasSlotLoads: false },
  );
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(frameRoots(r.value).length, 1);
  const root = frameRoots(r.value)[0]!;
  assert.equal(root.function, 0);
  assert.equal(root.offsets.length, 2);
  assert.equal(new Set(root.offsets).size, 2);
  assert.ok(root.offsets.every((offset) => offset >= 16 && offset % 8 === 0));
});

test("record descriptors list only managed fields and large offsets use address arithmetic", () => {
  const s = { start: 0, end: 0 };
  const r = emitModule({
    records: [
      {
        byteLength: 65568,
        fields: [
          { offset: 16, type: "number", mutable: true },
          { offset: 65536, type: "reference", mutable: false },
        ],
      },
    ],
    functions: [
      {
        id: 0,
        name: "read",
        exported: true,
        parameters: [0],
        slots: ["reference", "reference"],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "load", id: 0, slot: 0, ...s }],
            terminator: {
              kind: "record",
              object: 0,
              record: 0,
              field: 1,
              operation: "read",
              slot: 1,
              consequent: 1,
              alternate: 2,
              ...s,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 1, slot: 1, ...s }],
            terminator: { kind: "return", value: 1, ...s },
          },
          {
            id: 2,
            instructions: [{ kind: "load", id: 2, slot: 0, ...s }],
            terminator: { kind: "return", value: 2, ...s },
          },
        ],
      },
    ],
  });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.value.records[0]?.referenceOffsets, [65536]);
  const descriptor = r.value.records[0]!,
    view = new DataView(
      r.value.code.buffer,
      r.value.code.byteOffset,
      r.value.code.byteLength,
    );
  assert.equal(view.getBigUint64(descriptor.offset, true), 65568n);
  assert.equal(view.getBigUint64(descriptor.offset + 8, true), 1n);
  assert.equal(view.getBigUint64(descriptor.offset + 16, true), 65536n);
});

test("allocation alone creates a rooted result even without reference parameters", () => {
  const s = { start: 0, end: 0 };
  const r = emitModule({
    records: [{ byteLength: 16, fields: [] }],
    functions: [
      {
        id: 0,
        name: "empty",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "record-new", id: 0, record: 0, arguments: [], ...s },
            ],
            terminator: { kind: "return", value: 0, ...s },
          },
        ],
      },
    ],
  });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(frameRoots(r.value)[0]?.offsets.length, 1);
  assert.equal(r.value.records[0]?.byteLength, 16);
  assert.deepEqual(r.value.records[0]?.referenceOffsets, []);
});
test("ordinary string literals use immutable UTF-16 objects and participate in root maps", () => {
  const r = emitModule({
    functions: [
      {
        id: 0,
        name: "text",
        exported: true,
        slots: [],
        parameters: [],
        returnType: "string",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              {
                kind: "string-literal",
                id: 0,
                value: "A\u0000\ud800",
                start: 0,
                end: 0,
              },
            ],
            terminator: { kind: "return", value: 0, start: 0, end: 0 },
          },
        ],
      },
    ],
  });
  assert.ok(r.ok, JSON.stringify(r));
  const literal = r.value.strings[0];
  assert.ok(literal);
  const view = new DataView(r.value.code.buffer, r.value.code.byteOffset);
  // One header word (marker 1), the length + precomputed hash, then the units.
  assert.equal(view.getBigUint64(literal.offset, true), 1n);
  assert.equal(view.getUint32(literal.offset + 8, true), 3);
  assert.equal(
    view.getUint32(literal.offset + 12, true),
    nativeStringLiteralField("A\u0000\ud800"),
  );
  assert.deepEqual(
    [...r.value.code.slice(literal.offset + 16, literal.offset + 22)],
    [65, 0, 0, 0, 0, 216],
  );
  assert.equal(frameRoots(r.value)[0]?.offsets.length, 1);
});
test("string-valued record fields are included in managed trace descriptors", () => {
  const r = emitModule({
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "string", mutable: false }],
      },
    ],
    functions: [],
  });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.value.records[0]?.referenceOffsets, [16]);
});
test("concatenation roots both inputs and output but not allocation size scratch", () => {
  const s = { start: 0, end: 0 };
  const r = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "join",
          exported: true,
          slots: ["string", "string"],
          parameters: [0, 1],
          returnType: "string",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...s },
                { kind: "load", id: 1, slot: 1, ...s },
                { kind: "string-concat", id: 2, left: 0, right: 1, ...s },
              ],
              terminator: { kind: "return", value: 2, ...s },
            },
          ],
        },
      ],
    },
    { aliasSlotLoads: false },
  );
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(frameRoots(r.value)[0]?.offsets.length, 5);
  assert.ok(r.value.helpers.some((h) => h.kind === "string-concat-copy"));
});
test("slicing roots its input and result while bounds and allocation metadata stay untraced", () => {
  const s = { start: 0, end: 0 };
  const r = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "slice",
          exported: true,
          slots: ["string", "number", "optional-number"],
          parameters: [0, 1, 2],
          returnType: "string",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...s },
                { kind: "load", id: 1, slot: 1, ...s },
                { kind: "load", id: 2, slot: 2, ...s },
                {
                  kind: "string-slice",
                  id: 3,
                  string: 0,
                  begin: 1,
                  limit: 2,
                  ...s,
                },
              ],
              terminator: { kind: "return", value: 3, ...s },
            },
          ],
        },
      ],
    },
    { aliasSlotLoads: false },
  );
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(frameRoots(r.value)[0]?.offsets.length, 3);
  assert.ok(r.value.helpers.some((h) => h.kind === "string-slice-bounds"));
  assert.ok(r.value.helpers.some((h) => h.kind === "string-slice-copy"));
});
test("typed-array parameters stay rooted without redundant return-only temporaries", () => {
  const s = { start: 0, end: 0 };
  for (const type of ["Uint8Array", "Uint16Array", "Uint32Array"] as const) {
    const r = emitModule({
      functions: [
        {
          id: 0,
          name: "array",
          exported: true,
          slots: [type],
          parameters: [0],
          returnType: type,
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [{ kind: "load", id: 0, slot: 0, ...s }],
              terminator: { kind: "return", value: 0, ...s },
            },
          ],
        },
      ],
    });
    assert.ok(r.ok);
    assert.equal(frameRoots(r.value)[0]?.offsets.length, 1);
  }
});
test("scalar SSA temporaries reuse block storage without aliasing managed roots", () => {
  const s = { start: 0, end: 0 };
  const blocks = Array.from({ length: 100 }, (_, id) => ({
    id,
    instructions: Array.from({ length: 8 }, (_, n) => ({
      kind: "constant" as const,
      id: id * 8 + n,
      value: n,
      ...s,
    })),
    terminator:
      id === 99
        ? { kind: "return" as const, value: 799, ...s }
        : { kind: "jump" as const, target: id + 1, ...s },
  }));
  const r = emitModule({
    functions: [
      {
        id: 0,
        name: "large",
        exported: true,
        slots: ["string"],
        parameters: [0],
        returnType: "number",
        entry: 0,
        blocks,
      },
    ],
  });
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.value.functions[0]!.frameBytes < 256);
  assert.equal(frameRoots(r.value)[0]?.offsets.length, 1);
});
test("owned typed-array allocation publishes a rooted initialized result", () => {
  const s = { start: 0, end: 0 };
  const r = emitModule({
    functions: [
      {
        id: 0,
        name: "make",
        exported: true,
        slots: ["number"],
        parameters: [0],
        returnType: "Uint8Array",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...s },
              { kind: "array-new", id: 1, type: "Uint8Array", length: 0, ...s },
            ],
            terminator: { kind: "return", value: 1, ...s },
          },
        ],
      },
    ],
  });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(frameRoots(r.value)[0]?.offsets.length, 1);
  assert.ok(r.value.helpers.some((h) => h.kind === "array-initialize"));
});
test("typed-array fields are traced as object handles rather than raw data pointers", () => {
  const r = emitModule({
    records: [
      {
        byteLength: 48,
        fields: [
          { offset: 16, type: "Uint8Array", mutable: false },
          { offset: 24, type: "Uint16Array", mutable: true },
          { offset: 32, type: "Uint32Array", mutable: false },
          { offset: 40, type: "Float64Array", mutable: true },
        ],
      },
    ],
    functions: [],
  });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.value.records[0]?.referenceOffsets, [16, 24, 32, 40]);
});
test("subarray allocation roots the owner and result without tracing bounds", () => {
  const s = { start: 0, end: 0 };
  const r = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "view",
          exported: true,
          slots: ["Uint32Array", "number", "number"],
          parameters: [0, 1, 2],
          returnType: "Uint32Array",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...s },
                { kind: "load", id: 1, slot: 1, ...s },
                { kind: "load", id: 2, slot: 2, ...s },
                {
                  kind: "array-subarray",
                  id: 3,
                  array: 0,
                  begin: 1,
                  length: 2,
                  ...s,
                },
              ],
              terminator: { kind: "return", value: 3, ...s },
            },
          ],
        },
      ],
    },
    { aliasSlotLoads: false },
  );
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(frameRoots(r.value)[0]?.offsets.length, 3);
});

test("frames larger than one immediate retain addressable local storage", () => {
  const r = emitModule(liveLocalFrame(600));
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.value.functions[0]!.frameBytes > 4096);
  const expanded = emitModule(liveLocalFrame(4096));
  assert.ok(expanded.ok, JSON.stringify(expanded));
  assert.ok(expanded.value.functions[0]!.frameBytes > 32752);
});
test("optional references contribute pointer roots and record tracing offsets", () => {
  const result = emitModule(
    {
      records: [
        {
          byteLength: 32,
          fields: [
            {
              offset: 16,
              presenceOffset: 24,
              type: "optional-reference",
              mutable: true,
            },
          ],
        },
      ],
      functions: [
        {
          id: 0,
          name: "optional",
          exported: true,
          parameters: [0],
          slots: ["optional-reference"],
          returnType: "optional-reference",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...span },
                { kind: "reference-none", id: 1, ...span },
              ],
              terminator: { kind: "return", value: 0, ...span },
            },
          ],
        },
      ],
    },
    { aliasSlotLoads: false },
  );
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.value.records[0]?.referenceOffsets, [16]);
  assert.equal(frameRoots(result.value)[0]?.offsets.length, 3);
});
test("optional strings contribute pointer roots and record tracing offsets", () => {
  const result = emitModule(
    {
      records: [
        {
          byteLength: 32,
          fields: [
            {
              offset: 16,
              presenceOffset: 24,
              type: "optional-string",
              mutable: true,
            },
          ],
        },
      ],
      functions: [
        {
          id: 0,
          name: "optional",
          exported: true,
          parameters: [0],
          slots: ["optional-string"],
          returnType: "optional-string",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...span },
                { kind: "string-none", id: 1, ...span },
              ],
              terminator: { kind: "return", value: 0, ...span },
            },
          ],
        },
      ],
    },
    { aliasSlotLoads: false },
  );
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.value.records[0]?.referenceOffsets, [16]);
  assert.equal(frameRoots(result.value)[0]?.offsets.length, 3);
});

test("managed function values emit traced descriptors, relocations and indirect ABI calls", async () => {
  const { functionValueFixture } =
    await import("../../../tools/function-value-fixtures.ts");
  for (const type of [
    "number",
    "string",
    "reference",
    "optional-number",
  ] as const) {
    const module = functionValueFixture(type, type === "number" ? 10 : 6);
    const emitted = emitModule(module);
    assert.ok(emitted.ok, JSON.stringify(emitted));
    assert.deepEqual(emitted.value.records.at(-1)?.referenceOffsets, [16]);
    assert.equal(emitted.value.records.at(-1)?.byteLength, 40);
    assert.ok(frameRoots(emitted.value).some((r) => r.function === 2));
    assert.ok(frameRoots(emitted.value).some((r) => r.function === 3));
    assert.deepEqual(emitModule(module), emitted);
  }
});

test("owned closure environments are rooted independently of local captured-cell reads", async () => {
  const { ownedClosureFixture } =
    await import("../../../tools/owned-closure-fixture.ts");
  const emitted = emitModule(ownedClosureFixture());
  assert.ok(emitted.ok, JSON.stringify(emitted));
  const roots = frameRoots(emitted.value).find((r) => r.function === 0);
  assert.ok(roots);
  // The owned environment is the first root word, listed at every collecting
  // call of the closure (this counter makes none).
  const fn = emitted.value.functions[0]!,
    environment = roots.offsets[0]!,
    sites = (decodeStackMaps(emitted.value) ?? []).filter(
      (site) =>
        site.offset > fn.offset &&
        site.offset <= fn.offset + fn.byteLength &&
        site.references.length + site.generals.length > 0,
    );
  for (const site of sites) assert.ok(site.references.includes(environment));
  assert.deepEqual(emitted.value.records[0]?.referenceOffsets, []);
  assert.deepEqual(emitted.value.records[1]?.referenceOffsets, [16]);
  // The function record's environment word.
  assert.deepEqual(emitted.value.records.at(-1)?.referenceOffsets, [16]);
  // Aligned word-sized cell reads and writes are both inline: no generic
  // cell helper remains.
  assert.deepEqual(emitted.value.cellHelpers, []);
});
test("default emission supports modules larger than the original fixture budget", () => {
  const module: ModuleIR = {
    functions: Array.from({ length: 512 }, (_, id) => ({
      id,
      name: "large" + id,
      exported: false,
      parameters: [],
      slots: [],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: Array.from({ length: 128 }, (_, id) => ({
            kind: "constant",
            id,
            value: id + 0.1, // full 64-bit pattern: several instructions
            ...span,
          })),
          terminator: { kind: "return", value: 127, ...span },
        },
      ],
    })),
  };
  const limited = emitModule(module, { maxByteLength: 1048576 });
  assert.ok(!limited.ok);
  assert.equal(limited.error.code, "CODE_LIMIT");
  const result = emitModule(module);
  assert.ok(result.ok, JSON.stringify(result));
  assert.ok(result.value.code.length > 1048576);
});
test("large modules relocate literal and root descriptors beyond ADR range", () => {
  const module: ModuleIR = {
    functions: Array.from({ length: 512 }, (_, id) => ({
      id,
      name: "far" + id,
      exported: false,
      parameters: [],
      slots: [],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { kind: "string-literal", id: 128, value: "far", ...span },
            ...Array.from({ length: 128 }, (_, id) => ({
              kind: "constant" as const,
              id,
              value: id + 0.1,
              ...span,
            })),
          ],
          terminator: { kind: "return", value: 127, ...span },
        },
      ],
    })),
  };
  const result = emitModule(module);
  assert.ok(result.ok, JSON.stringify(result));
  assert.ok(result.value.code.length > 1048576);
});

test("general SSA root storage is reused across blocks and separated from scalar temporaries", () => {
  const result = emitModule({
    functions: [
      {
        id: 0,
        name: "cross-block-general",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "general-none", id: 0, ...span }],
            terminator: { kind: "jump", target: 1, ...span },
          },
          {
            id: 1,
            instructions: [
              { kind: "constant", id: 1, value: 42, ...span },
              { kind: "general-wrap", id: 2, value: 1, ...span },
            ],
            terminator: { kind: "jump", target: 2, ...span },
          },
          {
            id: 2,
            instructions: [{ kind: "constant", id: 3, value: 99, ...span }],
            terminator: { kind: "return", value: 3, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  const roots = frameRoots(result.value)[0]!;
  assert.equal(roots.generalOffsets.length, 1);
  assert.equal(roots.offsets.length, 0);
});

test("large functions can branch to distant allocation failure exits", () => {
  const result = emitModule({
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "number", mutable: false }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "distant-failure",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 42, ...span },
              { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
              ...Array.from({ length: 70000 }, (_, index) => ({
                kind: "constant" as const,
                id: index + 2,
                value: index + 0.1,
                ...span,
              })),
            ],
            terminator: { kind: "return", value: 0, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  assert.ok(result.value.functions[0]!.byteLength > 1048576);
});

test("optional source ranges track emitted instructions without changing code", () => {
  const input: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "mapped",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              {
                kind: "constant",
                id: 0,
                value: 42,
                start: 10,
                end: 12,
              },
            ],
            terminator: { kind: "return", value: 0, start: 14, end: 20 },
          },
        ],
      },
    ],
  };
  const plain = emitModule(input),
    debug = emitModule(input, { maxByteLength: 0xffffffff, debugSpans: true });
  assert.ok(plain.ok);
  assert.ok(debug.ok);
  assert.deepEqual(debug.value.code, plain.value.code);
  assert.equal(plain.value.sourceRanges.length, 0);
  assert.ok(
    debug.value.sourceRanges.some((r) => r.start === 10 && r.end === 12),
  );
  assert.ok(
    debug.value.sourceRanges.some((r) => r.start === 14 && r.end === 20),
  );
  let end = 0;
  for (const range of debug.value.sourceRanges) {
    assert.ok(range.offset >= end);
    assert.ok(range.byteLength > 0);
    assert.equal(range.function, 0);
    end = range.offset + range.byteLength;
    assert.ok(end <= debug.value.code.length);
  }
});

test("temporary root cleanup scales with incoming values rather than every block times frame capacity", () => {
  const blocks: ModuleIR["functions"][number]["blocks"][number][] = [];
  for (let id = 0; id < 200; id++)
    blocks.push({
      id,
      instructions:
        id === 0
          ? Array.from({ length: 64 }, (_, value) => ({
              kind: "load" as const,
              id: value,
              slot: 0,
              ...span,
            }))
          : id === 199
            ? [{ kind: "constant", id: 64, value: 42, ...span }]
            : [],
      terminator:
        id === 199
          ? { kind: "return", value: 64, ...span }
          : { kind: "jump", target: id + 1, ...span },
    });
  const result = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "pooled",
          exported: true,
          parameters: [0],
          slots: ["reference"],
          returnType: "number",
          entry: 0,
          blocks,
        },
      ],
    },
    { aliasSlotLoads: false },
  );
  assert.ok(result.ok, JSON.stringify(result));
  // Unused loads share one temporary slot alongside the parameter.
  assert.equal(frameRoots(result.value)[0]!.offsets.length, 2);
  assert.ok(
    result.value.code.length < 12000,
    `${result.value.code.length} emitted bytes`,
  );
});

test("emission indexes sparse value IDs without quadratic linked-map work", () => {
  const instructions: import("@tint/ir/scalar").Instruction[] = [
    { kind: "constant", id: Number.MAX_SAFE_INTEGER, value: 0, ...span },
  ];
  let previous = Number.MAX_SAFE_INTEGER;
  for (let i = 0; i < 200; i++) {
    instructions.push({ kind: "constant", id: i, value: i, ...span });
    instructions.push({
      kind: "binary",
      id: 1000 + i,
      operator: "+",
      left: previous,
      right: i,
      ...span,
    });
    previous = 1000 + i;
  }
  const module: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "sparse",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions,
            terminator: { kind: "return", value: previous, ...span },
          },
        ],
      },
    ],
  };
  const get = Map.prototype.get;
  let work = 0;
  Map.prototype.get = function (key) {
    if (typeof key === "number") work += this.size;
    return get.call(this, key);
  };
  try {
    const result = emitModule(module, { maxByteLength: 0xffffffff });
    assert.ok(result.ok, JSON.stringify(result));
  } finally {
    Map.prototype.get = get;
  }
  assert.ok(work < 2000, `emitter linked lookup work: ${work}`);
});

test("validated instructions retain encoded words instead of instruction objects", () => {
  const module: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "constant",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "constant", id: 0, value: 42, ...span }],
            terminator: { kind: "return", value: 0, ...span },
          },
        ],
      },
    ],
  };
  const push = Array.prototype.push;
  let retained = 0;
  Array.prototype.push = function (...items) {
    for (const item of items)
      if (
        item &&
        typeof item === "object" &&
        "op" in item &&
        typeof item.op === "string"
      )
        retained++;
    return push.apply(this, items);
  };
  try {
    const result = emitModule(module, { maxByteLength: 0xffffffff });
    assert.ok(result.ok, JSON.stringify(result));
  } finally {
    Array.prototype.push = push;
  }
  assert.equal(retained, 0);
});

test("monotonic clock host calls use the target clock import and return milliseconds", () => {
  const result = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "now",
          exported: true,
          parameters: [],
          slots: [],
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                {
                  kind: "host-call",
                  id: 0,
                  operation: "monotonic-time",
                  arguments: [],
                  ...span,
                },
              ],
              terminator: { kind: "return", value: 0, ...span },
            },
          ],
        },
      ],
    },
    { hostABI: darwinHostABI() },
  );
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(
    result.value.imports.map((item) => item.target),
    [{ kind: "import", name: "_clock_gettime_nsec_np" }],
  );
});

test("wall-clock host calls use the target clock import and return milliseconds", () => {
  const result = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "now",
          exported: true,
          parameters: [],
          slots: [],
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                {
                  kind: "host-call",
                  id: 0,
                  operation: "wall-clock-time",
                  arguments: [],
                  ...span,
                },
              ],
              terminator: { kind: "return", value: 0, ...span },
            },
          ],
        },
      ],
    },
    { hostABI: darwinHostABI() },
  );
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(
    result.value.imports.map((item) => item.target),
    [{ kind: "import", name: "_clock_gettime_nsec_np" }],
  );
});

test("typed-array index checks use hardware conversion without modulo helpers", () => {
  const result = emitModule({
    functions: [
      {
        id: 0,
        name: "read",
        exported: true,
        parameters: [0, 1],
        slots: ["Uint32Array", "number"],
        returnType: "optional-number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              { kind: "array-read", id: 2, array: 0, index: 1, ...span },
            ],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(
    result.value.helpers.map((helper) => helper.kind),
    [],
  );
});

test("bitwise chains convert only inputs without a proven word representation", () => {
  const result = emitModule({
    functions: [
      {
        id: 0,
        name: "words",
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
              { kind: "constant", id: 1, value: 4294967295, ...span },
              {
                kind: "binary",
                id: 2,
                operator: "^",
                left: 0,
                right: 1,
                ...span,
              },
              { kind: "store", slot: 1, value: 2, ...span },
              { kind: "load", id: 5, slot: 1, ...span },
              { kind: "constant", id: 3, value: 3, ...span },
              {
                kind: "binary",
                id: 4,
                operator: ">>>",
                left: 5,
                right: 3,
                ...span,
              },
            ],
            terminator: { kind: "return", value: 4, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  const helper = result.value.helpers.find(
    (value) => value.kind === "to-uint32",
  );
  assert.ok(helper);
  const view = new DataView(result.value.code.buffer);
  let calls = 0;
  for (
    let offset = 0;
    offset < result.value.functions[0]!.byteLength;
    offset += 4
  ) {
    if (relativeCallMatches(view, offset, helper.offset)) calls++;
  }
  assert.equal(calls, 1);
});
test("unknown bitwise operands truncate inline and take the conversion helper only when saturated", () => {
  const result = emitModule({
    functions: [
      {
        id: 0,
        name: "bits",
        exported: true,
        parameters: [0],
        slots: ["number"],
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
                operator: "|",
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
  });
  assert.ok(result.ok, JSON.stringify(result));
  // The operand may come from its FP home (any source register n): the
  // sequence is fcvtzs x9, dn; cmn x9, x9 (V from 2^62, as saturation
  // needs), with no integrality round trip.
  const view = new DataView(result.value.code.buffer),
    end = result.value.functions[0]!.byteLength;
  let found = -1;
  for (let offset = 0; offset + 8 <= end && found < 0; offset += 4) {
    const first = view.getUint32(offset, true),
      source = (first >>> 5) & 31;
    const words = [
      encode({ op: "fcvtzs-x-d", rd: 9, rn: source }),
      encode({
        op: "add-reg",
        width: 64,
        rd: "zr",
        rn: 9,
        rm: 9,
        shift: "lsl",
        amount: 0,
        setFlags: true,
      }),
    ].map((word) => {
      assert.ok(word.ok);
      return word.value;
    });
    if (
      words.every(
        (word, index) => view.getUint32(offset + index * 4, true) === word,
      )
    )
      found = offset;
  }
  assert.ok(found >= 0, "inline truncation fast path");
  // The helper remains for non-finite and saturated inputs.
  const helper = result.value.helpers.find(
    (value) => value.kind === "to-uint32",
  );
  assert.ok(helper);
  let calls = 0;
  for (let offset = 0; offset < end; offset += 4)
    if (relativeCallMatches(view, offset, helper.offset)) {
      calls++;
      assert.ok(offset > found, "fast path precedes the call");
    }
  assert.equal(calls, 1);
});
test("word slot facts cross blocks only when every store is proven", () => {
  for (const nextBlock of [false, true]) {
    const initial = [
      { kind: "constant", id: 0, value: 3, ...span },
      { kind: "store", slot: 1, value: 0, ...span },
    ] as const;
    const unknown = [
      { kind: "load", id: 1, slot: 0, ...span },
      { kind: "store", slot: 1, value: 1, ...span },
    ] as const;
    const use = [
      { kind: "load", id: 2, slot: 1, ...span },
      { kind: "unary", id: 3, operator: "~", operand: 2, ...span },
    ] as const;
    const result = emitModule({
      functions: [
        {
          id: 0,
          name: "invalidate",
          exported: true,
          parameters: [0],
          slots: ["number", "number"],
          returnType: "number",
          entry: 0,
          blocks: nextBlock
            ? [
                {
                  id: 0,
                  instructions: initial,
                  terminator: { kind: "jump", target: 1, ...span },
                },
                {
                  id: 1,
                  instructions: use,
                  terminator: { kind: "return", value: 3, ...span },
                },
              ]
            : [
                {
                  id: 0,
                  instructions: [...initial, ...unknown, ...use],
                  terminator: { kind: "return", value: 3, ...span },
                },
              ],
        },
      ],
    });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(
      result.value.helpers.some((helper) => helper.kind === "to-uint32"),
      !nextBlock,
    );
  }
});
test("emission removes a repeated descriptor load only after a successful guard", () => {
  const result = emitModule({
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "number", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "guarded",
        exported: true,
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
            instructions: [{ kind: "load", id: 1, slot: 0, ...span }],
            terminator: {
              kind: "record",
              object: 1,
              record: 0,
              field: 0,
              operation: "read",
              slot: 1,
              consequent: 3,
              alternate: 2,
              ...span,
            },
          },
          { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
          {
            id: 3,
            instructions: [{ kind: "load", id: 2, slot: 1, ...span }],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(result.value.code.buffer);
  let loads = 0;
  // ldr x10, [x9]: descriptor reads, not the field at offset 16.
  for (
    let offset = 0;
    offset < result.value.functions[0]!.byteLength;
    offset += 4
  )
    if (descriptorLoad(view.getUint32(offset, true))) loads++;
  assert.equal(loads, 1);
});
function joinedGuards(reassign: boolean) {
  return emitModule({
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "number", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "joined",
        exported: true,
        parameters: [0, 2, 3],
        slots: ["reference", "number", "boolean", "reference"],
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
            instructions: [{ kind: "load", id: 1, slot: 2, ...span }],
            terminator: {
              kind: "branch",
              condition: 1,
              consequent: 3,
              alternate: 4,
              ...span,
            },
          },
          { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
          {
            id: 3,
            instructions: [],
            terminator: { kind: "jump", target: 5, ...span },
          },
          {
            id: 4,
            instructions: reassign
              ? [
                  { kind: "load", id: 2, slot: 3, ...span },
                  { kind: "store", slot: 0, value: 2, ...span },
                ]
              : [],
            terminator: { kind: "jump", target: 5, ...span },
          },
          {
            id: 5,
            instructions: [{ kind: "load", id: 3, slot: 0, ...span }],
            terminator: {
              kind: "record",
              object: 3,
              record: 0,
              field: 0,
              operation: "read",
              slot: 1,
              consequent: 6,
              alternate: 2,
              ...span,
            },
          },
          {
            id: 6,
            instructions: [{ kind: "load", id: 4, slot: 1, ...span }],
            terminator: { kind: "return", value: 4, ...span },
          },
        ],
      },
    ],
  });
}
test("descriptor checks dominated on every incoming path are not repeated after a join", () => {
  for (const [reassign, expected] of [
    [false, 1],
    [true, 2],
  ] as const) {
    const result = joinedGuards(reassign);
    assert.ok(result.ok, JSON.stringify(result));
    const view = new DataView(result.value.code.buffer);
    let loads = 0;
    // ldr x10, [x9]: descriptor reads, not the field at offset 16.
    for (
      let offset = 0;
      offset < result.value.functions[0]!.byteLength;
      offset += 4
    )
      if (descriptorLoad(view.getUint32(offset, true))) loads++;
    assert.equal(loads, expected, "reassigned on one path: " + reassign);
  }
});
test("closed-module descriptor facts survive direct calls", () => {
  const result = emitModule({
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "number", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "guarded",
        exported: true,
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
            instructions: [
              { kind: "load", id: 1, slot: 0, ...span },
              { kind: "call", id: 3, target: 0, arguments: [1], ...span },
            ],
            terminator: {
              kind: "record",
              object: 1,
              record: 0,
              field: 0,
              operation: "read",
              slot: 1,
              consequent: 3,
              alternate: 2,
              ...span,
            },
          },
          { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
          {
            id: 3,
            instructions: [{ kind: "load", id: 2, slot: 1, ...span }],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(result.value.code.buffer);
  let loads = 0;
  // ldr x10, [x9]: descriptor reads, not the field at offset 16.
  for (
    let offset = 0;
    offset < result.value.functions[0]!.byteLength;
    offset += 4
  )
    if (descriptorLoad(view.getUint32(offset, true))) loads++;
  assert.equal(loads, 1);
});
test("memory argument constants discharge numeric validation without truncating large values", () => {
  for (const [length, expected] of [
    [8, 1],
    [4294967304, 1],
    [9007199254740992, 2],
    [8.5, 2],
    [NaN, 2],
    [Infinity, 2],
  ] as const) {
    const result = emitModule({
      functions: [
        {
          id: 0,
          name: "read",
          exported: true,
          parameters: [0],
          slots: ["number"],
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...span },
                { kind: "constant", id: 1, value: length, ...span },
                { kind: "constant", id: 2, value: 0, ...span },
                {
                  kind: "host-call",
                  id: 3,
                  operation: "memory-read-word",
                  arguments: [0, 1, 2],
                  ...span,
                },
              ],
              terminator: { kind: "return", value: 3, ...span },
            },
          ],
        },
      ],
    });
    assert.ok(result.ok, JSON.stringify(result));
    const view = new DataView(result.value.code.buffer);
    let conversions = 0;
    for (
      let offset = 0;
      offset < result.value.functions[0]!.byteLength;
      offset += 4
    )
      if ((view.getUint32(offset, true) & 0xfffffc00) >>> 0 === 0x9e780000)
        conversions++;
    assert.equal(conversions, expected, String(length));
  }
});
test("raw word atomics emit exclusive pairs and acquire/release accesses", () => {
  // LDAXR/STLXR/LDAR/STLR (64-bit) opcode patterns, ignoring registers.
  const encodings = {
    ldaxr: 0xc85ffc00,
    stlxr: 0xc800fc00,
    ldar: 0xc8dffc00,
    stlr: 0xc89ffc00,
  } as const;
  const masks = {
    ldaxr: 0xfffffc00,
    stlxr: 0xffe0fc00,
    ldar: 0xfffffc00,
    stlr: 0xfffffc00,
  } as const;
  for (const [operation, arity, expected] of [
    ["memory-compare-exchange-word", 5, ["ldaxr", "stlxr"]],
    ["memory-fetch-add-word", 4, ["ldaxr", "stlxr"]],
    ["memory-load-acquire-word", 3, ["ldar"]],
    ["memory-store-release-word", 4, ["stlr"]],
  ] as const) {
    const parameters = Array.from({ length: arity }, (_, i) => i);
    const result = emitModule({
      functions: [
        {
          id: 0,
          name: "atomic",
          exported: true,
          parameters,
          slots: parameters.map(() => "number" as const),
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                ...parameters.map((id) => ({
                  kind: "load" as const,
                  id,
                  slot: id,
                  ...span,
                })),
                {
                  kind: "host-call",
                  id: arity,
                  operation,
                  arguments: parameters,
                  ...span,
                },
              ],
              terminator: { kind: "return", value: arity, ...span },
            },
          ],
        },
      ],
    });
    assert.ok(result.ok, JSON.stringify(result));
    const view = new DataView(result.value.code.buffer),
      fn = result.value.functions[0]!;
    const found = new Set<string>();
    for (
      let offset = fn.offset;
      offset < fn.offset + fn.byteLength;
      offset += 4
    )
      for (const name of ["ldaxr", "stlxr", "ldar", "stlr"] as const)
        if (
          (view.getUint32(offset, true) & masks[name]) >>> 0 ===
          encodings[name]
        )
          found.add(name);
    assert.deepEqual([...found].sort(), [...expected].sort(), operation);
  }
});
test("typed array writes use proven constant word and index encodings", () => {
  const result = emitModule({
    functions: [
      {
        id: 0,
        name: "write",
        exported: true,
        parameters: [0],
        slots: ["Uint32Array"],
        returnType: "void",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "constant", id: 1, value: 0, ...span },
              { kind: "constant", id: 2, value: -1, ...span },
              { kind: "array-write", array: 0, index: 1, value: 2, ...span },
            ],
            terminator: { kind: "return", value: undefined, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.value.helpers, []);
  const view = new DataView(result.value.code.buffer);
  for (
    let offset = 0;
    offset < result.value.functions[0]!.byteLength;
    offset += 4
  )
    assert.notEqual(
      (view.getUint32(offset, true) & 0xfffffc00) >>> 0,
      0x9e780000,
    );
});
test("linear allocation is an explicit code-generation capability with a checked fallback", () => {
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
        name: "make",
        exported: true,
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
            ],
            terminator: { kind: "return", value: 1, ...span },
          },
        ],
      },
    ],
  };
  const baseline = emitModule(module),
    fast = emitModule(module, {
      maxByteLength: 0xffffffff,
      debugSpans: false,
      linearAllocation: true,
    });
  assert.ok(baseline.ok);
  assert.ok(fast.ok, JSON.stringify(fast));
  assert.equal(fast.value.linearAllocation, true);
  assert.notEqual(baseline.value.linearAllocation, true);
  const view = new DataView(fast.value.code.buffer);
  let stateLoads = 0;
  for (
    let offset = 0;
    offset < fast.value.functions[0]!.byteLength;
    offset += 4
  )
    if (view.getUint32(offset, true) === 0xf9401d4c) stateLoads++;
  assert.equal(stateLoads, 1);
  assert.ok(
    fast.value.functions[0]!.byteLength >
      baseline.value.functions[0]!.byteLength,
  );
});

test("integer predicates use proven word results while unknown numbers retain validation", () => {
  for (const input of ["word", "unknown", 42, 1.5, Infinity, NaN] as const) {
    const initial: import("@tint/ir/scalar").Instruction[] =
      typeof input === "number"
        ? [{ kind: "constant", id: 0, value: input, ...span }]
        : [{ kind: "load", id: 0, slot: 0, ...span }];
    if (input === "word")
      initial.push({
        kind: "unary",
        id: 1,
        operator: "~",
        operand: 0,
        ...span,
      });
    initial.push({
      kind: "unary",
      id: 2,
      operator: "is-integer",
      operand: input === "word" ? 1 : 0,
      ...span,
    });
    const result = emitModule({
      functions: [
        {
          id: 0,
          name: "integer",
          exported: true,
          parameters: [0],
          slots: ["number"],
          returnType: "boolean",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: initial,
              terminator: { kind: "return", value: 2, ...span },
            },
          ],
        },
      ],
    });
    assert.ok(result.ok, JSON.stringify(result));
    const view = new DataView(result.value.code.buffer);
    let truncations = 0;
    for (
      let offset = 0;
      offset < result.value.functions[0]!.byteLength;
      offset += 4
    )
      if (view.getUint32(offset, true) === 0x1e65c001) truncations++;
    assert.equal(
      truncations,
      input === "word" || input === 42 ? 0 : 1,
      String(input),
    );
  }
});

test("closed program origin proofs remove descriptor and null checks only for known constructors", () => {
  const module: ModuleIR = {
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "number", mutable: false }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "main",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 42, ...span },
              { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
              { kind: "call", id: 2, target: 1, arguments: [1], ...span },
            ],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
      {
        id: 1,
        name: "read",
        exported: true,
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
      },
    ],
  };
  for (const roots of [undefined, [0], [0, 1]]) {
    const result = emitModule(module, {
      maxByteLength: 0xffffffff,
      debugSpans: false,
      linearAllocation: false,
      generationalBarriers: false,
      closedRoots: roots,
    });
    assert.ok(result.ok, JSON.stringify(result));
    const fn = result.value.functions[1]!,
      view = new DataView(result.value.code.buffer);
    let descriptors = 0,
      nullChecks = 0;
    for (
      let offset = fn.offset;
      offset < fn.offset + fn.byteLength;
      offset += 4
    ) {
      const word = view.getUint32(offset, true);
      if (descriptorLoad(word)) descriptors++;
      // cbz xn (in reach) or the long form's inverted cbnz xn: the object
      // in x9 or its GP home.
      if ((word & 0xfe000000) >>> 0 === 0xb4000000) nullChecks++;
    }
    assert.equal(descriptors, roots?.length === 1 ? 0 : 1);
    assert.equal(nullChecks, roots?.length === 1 ? 0 : 1);
  }
});

test("an explicitly unwrapped reference does not repeat its null guard at field access", () => {
  const module: ModuleIR = {
    records: [
      {
        byteLength: 32,
        fields: [{ offset: 16, type: "number", mutable: false }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "read",
        exported: true,
        parameters: [0],
        slots: ["optional-reference", "number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "reference-value", id: 1, value: 0, ...span },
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
            instructions: [{ kind: "load", id: 2, slot: 1, ...span }],
            terminator: { kind: "return", value: 2, ...span },
          },
          { id: 2, instructions: [], terminator: { kind: "trap", ...span } },
        ],
      },
    ],
  };
  const result = emitModule(module);
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(result.value.code.buffer);
  let nullChecks = 0,
    descriptors = 0;
  for (
    let offset = 0;
    offset < result.value.functions[0]!.byteLength;
    offset += 4
  ) {
    const word = view.getUint32(offset, true);
    // CBZ X9 to the shared trap, or the inline CBNZ X9 skip over BRK.
    if ((word & 0xfe00001f) >>> 0 === 0xb4000009) nullChecks++;
    if (descriptorLoad(word)) descriptors++;
  }
  assert.equal(nullChecks, 1);
  assert.equal(descriptors, 1);
});

test("integer array facts preserve absence and bypass general numeric conversions", () => {
  for (const array of [
    "Uint8Array",
    "Uint16Array",
    "Uint32Array",
    "Float64Array",
  ] as const) {
    const result = emitModule({
      functions: [
        {
          id: 0,
          name: "readWord",
          exported: true,
          parameters: [0],
          slots: [array],
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...span },
                { kind: "constant", id: 1, value: 0, ...span },
                { kind: "array-read", id: 2, array: 0, index: 1, ...span },
                {
                  kind: "unary",
                  id: 3,
                  operator: "is-integer",
                  operand: 2,
                  ...span,
                },
                { kind: "optional-value", id: 4, value: 2, ...span },
                {
                  kind: "unary",
                  id: 5,
                  operator: "is-integer",
                  operand: 4,
                  ...span,
                },
                {
                  kind: "binary",
                  id: 6,
                  operator: "|",
                  left: 4,
                  right: 1,
                  ...span,
                },
              ],
              terminator: { kind: "return", value: 6, ...span },
            },
          ],
        },
      ],
    });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(
      result.value.helpers.some((h) => h.kind === "to-uint32"),
      array === "Float64Array",
      array,
    );
    const view = new DataView(result.value.code.buffer);
    let truncations = 0;
    for (let i = 0; i < result.value.functions[0]!.byteLength; i += 4)
      if (view.getUint32(i, true) === 0x1e65c001) truncations++;
    assert.equal(truncations, array === "Float64Array" ? 2 : 0, array);
  }
});

test("direct calls reuse proven integer return facts without trusting number annotations", () => {
  for (const proven of [true, false]) {
    const result = emitModule({
      functions: [
        {
          id: 0,
          name: "caller",
          exported: true,
          parameters: [0],
          slots: ["number"],
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...span },
                { kind: "call", id: 1, target: 1, arguments: [0], ...span },
                { kind: "constant", id: 2, value: 0, ...span },
                {
                  kind: "binary",
                  id: 3,
                  operator: "|",
                  left: 1,
                  right: 2,
                  ...span,
                },
              ],
              terminator: { kind: "return", value: 3, ...span },
            },
          ],
        },
        {
          id: 1,
          name: "callee",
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
                ...(proven
                  ? [
                      { kind: "constant" as const, id: 1, value: 0, ...span },
                      {
                        kind: "binary" as const,
                        id: 2,
                        operator: "|",
                        left: 0,
                        right: 1,
                        ...span,
                      },
                    ]
                  : []),
              ],
              terminator: { kind: "return", value: proven ? 2 : 0, ...span },
            },
          ],
        },
      ],
    });
    assert.ok(result.ok, JSON.stringify(result));
    const helper = result.value.helpers.find((h) => h.kind === "to-uint32");
    assert.ok(helper);
    const view = new DataView(result.value.code.buffer);
    let calls = 0;
    const fn = result.value.functions[0]!;
    for (
      let offset = fn.offset;
      offset < fn.offset + fn.byteLength;
      offset += 4
    ) {
      if (relativeCallMatches(view, offset, helper.offset)) calls++;
    }
    assert.equal(calls, proven ? 0 : 1);
  }
});

test("closed non-safepointing managed readers omit roots while allocating callers retain them", () => {
  const module: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "reader",
        exported: false,
        parameters: [0],
        slots: ["Uint8Array"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "array-length", id: 1, array: 0, ...span },
            ],
            terminator: { kind: "return", value: 1, ...span },
          },
        ],
      },
      {
        id: 1,
        name: "allocate",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 8, ...span },
              {
                kind: "array-new",
                id: 1,
                type: "Uint8Array",
                length: 0,
                ...span,
              },
              { kind: "call", id: 2, target: 0, arguments: [1], ...span },
            ],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
    ],
  };
  const ordinary = emitModule(module),
    closed = emitModule(module, {
      maxByteLength: 0xffffffff,
      debugSpans: false,
      linearAllocation: false,
      generationalBarriers: false,
      closedRoots: [1],
    });
  assert.ok(ordinary.ok);
  assert.ok(closed.ok);
  assert.ok(frameRoots(ordinary.value).some((r) => r.function === 0));
  assert.ok(!frameRoots(closed.value).some((r) => r.function === 0));
  assert.ok(frameRoots(closed.value).some((r) => r.function === 1));
  assert.ok(
    closed.value.functions[0]!.byteLength <
      ordinary.value.functions[0]!.byteLength,
  );
});

test("bitwise-only intermediate values avoid double conversion round trips", async () => {
  const { encode } = await import("@tint/codegen/aarch64/isa");
  const module: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "bits",
        exported: true,
        parameters: [0],
        slots: ["number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "unary", id: 1, operator: "~", operand: 0, ...span },
              {
                kind: "binary",
                id: 2,
                operator: "^",
                left: 1,
                right: 0,
                ...span,
              },
            ],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module);
  assert.ok(result.ok);
  const conversion = encode({ op: "fcvtzs-x-d", rd: 9, rn: 0 });
  assert.ok(conversion.ok);
  const view = new DataView(result.value.code.buffer);
  let conversions = 0;
  // fcvtzs x9, dn from any source register (an FP home or the d0 scratch).
  for (let offset = 0; offset < result.value.code.length; offset += 4)
    if ((view.getUint32(offset, true) & 0xfffffc1f) >>> 0 === conversion.value)
      conversions++;
  // Each use of the unknown parameter tries the inline integral conversion;
  // the intermediate bit pattern is consumed directly, never re-converted.
  assert.equal(
    conversions,
    2,
    "the intermediate bit pattern should be consumed directly",
  );
});

test("closed call arguments eliminate integer validation only when every caller proves it", () => {
  for (const input of [42, 0.5, NaN])
    for (const closed of [true, false]) {
      const module: ModuleIR = {
        functions: [
          {
            id: 0,
            name: "entry",
            exported: true,
            parameters: [],
            slots: [],
            returnType: "boolean",
            entry: 0,
            blocks: [
              {
                id: 0,
                instructions: [
                  { kind: "constant", id: 0, value: input, ...span },
                  { kind: "call", id: 1, target: 1, arguments: [0], ...span },
                ],
                terminator: { kind: "return", value: 1, ...span },
              },
            ],
          },
          {
            id: 1,
            name: "integer",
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
                  {
                    kind: "unary",
                    id: 1,
                    operator: "is-integer",
                    operand: 0,
                    ...span,
                  },
                ],
                terminator: { kind: "return", value: 1, ...span },
              },
            ],
          },
        ],
      };
      const result = emitModule(module, {
        maxByteLength: 0xffffffff,
        debugSpans: false,
        linearAllocation: false,
        generationalBarriers: false,
        closedRoots: closed ? [0] : undefined,
      });
      assert.ok(result.ok, JSON.stringify(result));
      const view = new DataView(result.value.code.buffer),
        fn = result.value.functions[1]!;
      let truncations = 0;
      for (
        let offset = fn.offset;
        offset < fn.offset + fn.byteLength;
        offset += 4
      )
        if (view.getUint32(offset, true) === 0x1e65c001) truncations++;
      assert.equal(
        truncations,
        closed && (input === 42 || Number.isNaN(input)) ? 0 : 1,
      );
    }
});

test("bounded integer addition chains bypass generic modulo helpers", () => {
  for (const bounded of [true, false]) {
    const instructions: import("@tint/ir/scalar").Instruction[] = [
      { kind: "load", id: 0, slot: 0, ...span },
      { kind: "constant", id: 1, value: 4294967295, ...span },
      { kind: "binary", id: 2, operator: "|", left: 0, right: 1, ...span },
      {
        kind: "binary",
        id: 3,
        operator: "+",
        left: bounded ? 2 : 0,
        right: 1,
        ...span,
      },
      { kind: "binary", id: 4, operator: "+", left: 3, right: 1, ...span },
      { kind: "binary", id: 5, operator: ">>>", left: 4, right: 1, ...span },
    ];
    const result = emitModule({
      functions: [
        {
          id: 0,
          name: "sum",
          exported: true,
          parameters: [0],
          slots: ["number"],
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions,
              terminator: { kind: "return", value: 5, ...span },
            },
          ],
        },
      ],
    });
    assert.ok(result.ok, JSON.stringify(result));
    const helper = result.value.helpers.find((h) => h.kind === "to-uint32");
    assert.ok(helper);
    const view = new DataView(result.value.code.buffer),
      fn = result.value.functions[0]!;
    let calls = 0;
    for (
      let offset = fn.offset;
      offset < fn.offset + fn.byteLength;
      offset += 4
    ) {
      if (relativeCallMatches(view, offset, helper.offset)) calls++;
    }
    assert.equal(calls, bounded ? 1 : 2);
  }
});

test("managed root frames retain allocated results across safepoints without redundant extraction roots", () => {
  const result = emitModule({
    records: [{ byteLength: 16, fields: [] }],
    functions: [
      {
        id: 0,
        name: "roots",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "record-new", id: 0, record: 0, arguments: [], ...span },
              { kind: "reference-wrap", id: 1, value: 0, ...span },
              { kind: "reference-value", id: 2, value: 1, ...span },
            ],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(frameRoots(result.value)[0]?.offsets.length, 1);
});

test("verified direct calls do not initialize unread result-buffer bytes", async () => {
  const { encode } = await import("@tint/codegen/aarch64/isa");
  const module: ModuleIR = {
    functions: [0, 1].map((id) => ({
      id,
      name: `f${id}`,
      exported: id === 0,
      parameters: [0],
      slots: ["number"],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions:
            id === 0
              ? [
                  { kind: "load", id: 0, slot: 0, ...span },
                  { kind: "call", id: 1, target: 1, arguments: [0], ...span },
                ]
              : [{ kind: "load", id: 0, slot: 0, ...span }],
          terminator: { kind: "return", value: id === 0 ? 1 : 0, ...span },
        },
      ],
    })),
  };
  const emitted = emitModule(module);
  assert.ok(emitted.ok);
  const view = new DataView(emitted.value.code.buffer),
    end = emitted.value.functions[1]!.offset;
  for (const offset of [0, 8, 16, 24]) {
    const zero = encode({ op: "str", width: 64, rt: "zr", rn: "sp", offset });
    assert.ok(zero.ok);
    for (let at = 0; at < end; at += 4)
      assert.notEqual(
        view.getUint32(at, true),
        zero.value,
        `redundant clear at result byte ${offset}`,
      );
  }
});

test("private direct callees return payloads in registers while entry ABI stays buffered", async () => {
  const { encode } = await import("@tint/codegen/aarch64/isa");
  const module: ModuleIR = {
    functions: [0, 1].map((id) => ({
      id,
      name: `f${id}`,
      exported: true,
      parameters: [],
      slots: [],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions:
            id === 0
              ? [{ kind: "call", id: 0, target: 1, arguments: [], ...span }]
              : [{ kind: "constant", id: 0, value: 42, ...span }],
          terminator: { kind: "return", value: 0, ...span },
        },
      ],
    })),
  };
  const payloadStore = encode({
    op: "str",
    width: 64,
    rt: 9,
    rn: 10,
    offset: 16,
  });
  assert.ok(payloadStore.ok);
  for (const closed of [false, true]) {
    const output = emitModule(module, {
      maxByteLength: 0xffffffff,
      debugSpans: false,
      linearAllocation: false,
      generationalBarriers: false,
      closedRoots: closed ? [0] : undefined,
    });
    assert.ok(output.ok);
    const view = new DataView(output.value.code.buffer),
      first = output.value.functions[0]!,
      second = output.value.functions[1]!;
    const contains = (start: number, end: number) => {
      for (let at = start; at < end; at += 4)
        if (view.getUint32(at, true) === payloadStore.value) return true;
      return false;
    };
    assert.equal(contains(first.offset, second.offset), true);
    assert.equal(
      contains(second.offset, second.offset + second.byteLength),
      !closed,
    );
  }
});
test("proven record fields lower directly to native loads", () => {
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
        name: "read",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 42, ...span },
              { kind: "record-new", id: 1, record: 0, arguments: [0], ...span },
              {
                kind: "record-read",
                id: 2,
                object: 1,
                record: 0,
                field: 0,
                ...span,
              },
            ],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module);
  assert.ok(result.ok, JSON.stringify(result));
});

test("optional string equality skips the complete helper call for absent values", () => {
  const result = emitModule({
    functions: [
      {
        id: 0,
        name: "optional-equality",
        exported: true,
        parameters: [0, 1],
        slots: ["optional-string", "optional-string"],
        returnType: "boolean",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              {
                kind: "binary",
                id: 2,
                operator: "===",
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
  });
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(result.value.code.buffer);
  const helper = result.value.helpers.find((h) => h.kind === "string-equal");
  assert.ok(helper);
  // Absent operands branch (cbz x9 / cbz x10) past both the inline
  // identity/length checks and the content helper call.
  let checked = false;
  for (let offset = 24; offset < helper.offset; offset += 4) {
    if (!relativeCallMatches(view, offset, helper.offset)) continue;
    const absentBranches = new Set<number>();
    for (let at = offset - 4; at >= Math.max(0, offset - 128); at -= 4) {
      const word = view.getUint32(at, true);
      if ((word & 0xff000000) >>> 0 !== 0xb4000000) continue;
      const register = word & 31,
        displacement = (((word >>> 5) & 0x7ffff) << 13) >> 11;
      if ((register === 9 || register === 10) && at + displacement > offset)
        absentBranches.add(register);
    }
    assert.deepEqual(
      [...absentBranches].sort((a, b) => a - b),
      [9, 10],
    );
    checked = true;
  }
  assert.ok(checked);
});

test("direct function calls resolve in either layout direction", () => {
  for (const caller of [0, 1]) {
    const target = 1 - caller;
    const module: ModuleIR = {
      functions: [0, 1].map((id) => ({
        id,
        name: "function" + id,
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions:
              id === caller
                ? [{ kind: "call", id: 0, target, arguments: [], ...span }]
                : [{ kind: "constant", id: 0, value: 42, ...span }],
            terminator: { kind: "return", value: 0, ...span },
          },
        ],
      })),
    };
    const result = emitModule(module);
    assert.ok(result.ok, JSON.stringify(result));
    const source = result.value.functions[caller]!,
      destination = result.value.functions[target]!;
    const view = new DataView(result.value.code.buffer);
    let found = false;
    for (
      let offset = source.offset;
      offset < source.offset + source.byteLength;
      offset += 4
    )
      if (relativeCallMatches(view, offset, destination.offset)) found = true;
    assert.ok(found, "direct calls must reach their target");
  }
});

test("entropy host calls use the target unsigned-word import", () => {
  const result = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "now",
          exported: true,
          parameters: [],
          slots: [],
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                {
                  kind: "host-call",
                  id: 0,
                  operation: "random-word",
                  arguments: [],
                  ...span,
                },
              ],
              terminator: { kind: "return", value: 0, ...span },
            },
          ],
        },
      ],
    },
    { hostABI: darwinHostABI() },
  );
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(
    result.value.imports.map((item) => item.target),
    [{ kind: "import", name: "_arc4random" }],
  );
});

test("executable publication guards retain the full exact pointer range", () => {
  const result = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "publish",
          exported: true,
          parameters: [0, 1, 2, 3],
          slots: ["number", "number", "number", "Uint8Array"],
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...span },
                { kind: "load", id: 1, slot: 1, ...span },
                { kind: "load", id: 2, slot: 2, ...span },
                { kind: "load", id: 3, slot: 3, ...span },
                {
                  kind: "host-call",
                  id: 4,
                  operation: "executable-write",
                  arguments: [0, 1, 2, 3],
                  ...span,
                },
              ],
              terminator: { kind: "return", value: 4, ...span },
            },
          ],
        },
      ],
    },
    { hostABI: darwinHostABI() },
  );
  assert.ok(result.ok, JSON.stringify(result));
  const words = new Uint32Array(
    result.value.code.buffer,
    result.value.code.byteOffset,
    result.value.code.byteLength / 4,
  );
  for (const [shift, immediate] of [
    [32, 0xffff],
    [48, 0x1f],
  ] as const) {
    const expected = encode({ op: "movk", width: 64, rd: 9, immediate, shift });
    assert.ok(expected.ok);
    assert.equal(
      Array.from(words).filter((word) => word === expected.value).length,
      2,
      "both address and end-address guards must accept pointers above 4 GiB",
    );
  }
  assert.deepEqual(
    result.value.imports.map((item) => item.target),
    [
      { kind: "import", name: "_pthread_jit_write_protect_np" },
      { kind: "import", name: "_memmove" },
      { kind: "import", name: "_sys_icache_invalidate" },
      { kind: "import", name: "_pthread_jit_write_protect_np" },
    ],
  );
});

test("published numeric calls use the standard Tint completion ABI", () => {
  const result = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "invoke",
          exported: true,
          parameters: [0],
          slots: ["number"],
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...span },
                {
                  kind: "host-call",
                  id: 1,
                  operation: "executable-call-number",
                  arguments: [0],
                  ...span,
                },
              ],
              terminator: { kind: "return", value: 1, ...span },
            },
          ],
        },
      ],
    },
    { hostABI: darwinHostABI() },
  );
  assert.ok(result.ok, JSON.stringify(result));
  const words = new Uint32Array(
    result.value.code.buffer,
    result.value.code.byteOffset,
    result.value.code.byteLength / 4,
  );
  const resultPointer = encode({
    op: "add-imm",
    width: 64,
    rd: 3,
    rn: "sp",
    immediate: 0,
    shift: 0,
    setFlags: false,
  });
  assert.ok(resultPointer.ok);
  assert.ok(
    words.includes(resultPointer.value),
    "x3 must point to the reserved completion record",
  );
});

test("targets without executable-memory policy reject publication capabilities", () => {
  const { executableMemory, ...host } = darwinHostABI();
  assert.ok(executableMemory);
  const result = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "mapCode",
          exported: true,
          parameters: [0],
          slots: ["number"],
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...span },
                {
                  kind: "host-call",
                  id: 1,
                  operation: "executable-map",
                  arguments: [0],
                  ...span,
                },
              ],
              terminator: { kind: "return", value: 1, ...span },
            },
          ],
        },
      ],
    },
    { maxByteLength: 4096, hostABI: host },
  );
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.code, "UNSUPPORTED");
    assert.equal(result.error.message, "target has no executable-memory ABI");
  }
});

test("published tagged calls retain general roots across the opaque code boundary", () => {
  const module: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "publishedValue",
        exported: true,
        parameters: [0, 1],
        slots: ["number", "general"],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              {
                kind: "host-call",
                id: 2,
                operation: "executable-call-value",
                arguments: [0, 1],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module, { hostABI: darwinHostABI() });
  assert.ok(result.ok, JSON.stringify(result));
  const roots = frameRoots(result.value).find((root) => root.function === 0);
  assert.ok(
    roots && roots.generalOffsets.length > 0,
    "opaque code cannot elide tagged caller roots",
  );
  const generational = emitModule(module, {
    maxByteLength: 0xffffffff,
    hostABI: darwinHostABI(),
    debugSpans: false,
    linearAllocation: true,
    generationalBarriers: true,
  });
  assert.equal(
    generational.ok,
    false,
    "raw executable calls do not grant the tracked-write proof",
  );
});

test("record-new pairs adjacent number fields with stp-d and elides optional-value-or into fused int32 add", () => {
  const module: ModuleIR = {
    records: [
      {
        byteLength: 24,
        fields: [
          { offset: 8, type: "number", mutable: true },
          { offset: 16, type: "number", mutable: true },
        ],
      },
    ],
    functions: [
      {
        id: 0,
        name: "pairAndAdd",
        exported: true,
        parameters: [0, 1],
        slots: ["number", "optional-number", "number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 10, value: 0, ...span },
              { kind: "store", slot: 2, value: 10, ...span },
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "constant", id: 1, value: 1.5, ...span },
              {
                kind: "record-new",
                id: 2,
                record: 0,
                arguments: [0, 1],
                ...span,
              },
              { kind: "load", id: 11, slot: 2, ...span },
              { kind: "load", id: 3, slot: 1, ...span },
              { kind: "constant", id: 4, value: 0, ...span },
              {
                kind: "optional-value-or",
                id: 5,
                value: 3,
                fallback: 4,
                ...span,
              },
              {
                kind: "binary",
                id: 6,
                operator: "+",
                left: 11,
                right: 5,
                ...span,
              },
              { kind: "constant", id: 12, value: 0, ...span },
              {
                kind: "binary",
                id: 7,
                operator: "|",
                left: 6,
                right: 12,
                ...span,
              },
              { kind: "store", slot: 2, value: 7, ...span },
            ],
            terminator: { kind: "jump", target: 1, ...span },
          },
          {
            id: 1,
            instructions: [],
            terminator: { kind: "jump", target: 2, ...span },
          },
          {
            id: 2,
            instructions: [{ kind: "load", id: 8, slot: 2, ...span }],
            terminator: { kind: "return", value: 8, ...span },
          },
        ],
      },
    ],
  };
  const result = emitModule(module, {
    maxByteLength: 0xffffffff,
    hostABI: darwinHostABI(),
    linearAllocation: true,
    generationalBarriers: true,
    closedRoots: [0],
  });
  assert.ok(result.ok, JSON.stringify(result));
  const code = result.value.code;
  const words: number[] = [];
  for (let off = 0; off + 4 <= code.length; off += 4)
    words.push(
      (code[off]! |
        (code[off + 1]! << 8) |
        (code[off + 2]! << 16) |
        (code[off + 3]! << 24)) >>>
        0,
    );
  // STP Dt1, Dt2, [Xn, #imm] has top 10 bits 0b0110110100 (0x6d000000).
  const hasStpD = words.some((w) => (w & 0xffc00000) === 0x6d000000);
  assert.ok(hasStpD, "adjacent record-new number fields should emit STP D");
  // FJCVTZS Wd, Dn has mask 0xfffffc00 === 0x1e7e0000.
  const hasFjcvtzs = words.some((w) => (w & 0xfffffc00) === 0x1e7e0000);
  assert.ok(
    hasFjcvtzs,
    "optional-value-or(opt, 0) feeding fused int32 add should lower via FJCVTZS",
  );
});

test("length-only string slices compute bounds without allocating or rooting a slice", () => {
  const result = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "sliceLength",
          exported: true,
          parameters: [0, 1, 2],
          slots: ["string", "number", "optional-number"],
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
                  kind: "string-slice",
                  id: 3,
                  string: 0,
                  begin: 1,
                  limit: 2,
                  ...span,
                },
                { kind: "string-length", id: 4, string: 3, ...span },
              ],
              terminator: { kind: "return", value: 4, ...span },
            },
          ],
        },
      ],
    },
    { aliasSlotLoads: false },
  );
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(frameRoots(result.value)[0]?.offsets.length, 2);
  assert.ok(result.value.helpers.some((h) => h.kind === "string-slice-bounds"));
  assert.ok(!result.value.helpers.some((h) => h.kind === "string-slice-copy"));
  assert.ok(!result.value.helpers.some((h) => h.kind === "string-slice-kind"));
});

test("bytes-load folds constant littleEndian and omits byte swaps on LE", () => {
  function wordsFor(leMode: "true" | "false" | "dynamic"): number[] {
    const slots: ("Uint8Array" | "number" | "boolean")[] =
      leMode === "dynamic"
        ? ["Uint8Array", "number", "boolean"]
        : ["Uint8Array", "number"];
    const instructions: ModuleIR["functions"][number]["blocks"][number]["instructions"] =
      [
        { kind: "load", id: 0, slot: 0, ...span },
        { kind: "load", id: 1, slot: 1, ...span },
        leMode === "dynamic"
          ? { kind: "load", id: 2, slot: 2, ...span }
          : { kind: "constant", id: 2, value: leMode === "true", ...span },
        {
          kind: "bytes-load",
          id: 3,
          array: 0,
          offset: 1,
          element: "f64",
          littleEndian: 2,
          ...span,
        },
      ];
    const result = emitModule({
      functions: [
        {
          id: 0,
          name: "readF64",
          exported: true,
          parameters: leMode === "dynamic" ? [0, 1, 2] : [0, 1],
          slots,
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions,
              terminator: { kind: "return", value: 3, ...span },
            },
          ],
        },
      ],
    });
    assert.ok(result.ok, JSON.stringify(result));
    const code = result.value.code;
    const words: number[] = [];
    for (let off = 0; off < code.length; off += 4)
      words.push(
        (code[off]! |
          (code[off + 1]! << 8) |
          (code[off + 2]! << 16) |
          (code[off + 3]! << 24)) >>>
          0,
      );
    return words;
  }
  const hasRev64 = (words: number[]): boolean =>
    words.some((w) => (w & 0xfffffc00) >>> 0 === 0xdac00c00);
  const hasCbnz32 = (words: number[]): boolean =>
    words.some((w) => (w & 0xff000000) >>> 0 === 0x35000000);
  const leWords = wordsFor("true");
  const beWords = wordsFor("false");
  const dynWords = wordsFor("dynamic");
  assert.equal(hasRev64(leWords), false, "constant LE f64 should not emit REV");
  assert.equal(hasRev64(beWords), true, "constant BE f64 should emit REV");
  assert.equal(
    hasCbnz32(beWords),
    false,
    "constant BE f64 should not branch on endianness",
  );
  assert.equal(hasRev64(dynWords), true, "dynamic LE f64 should emit REV");
  assert.equal(
    hasCbnz32(dynWords),
    true,
    "dynamic LE f64 should conditionally skip REV",
  );
});

test("unsigned-zero integer increments fold into 32-bit add-imm and keep hoisted spec-loop arrays", () => {
  const result = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "__tint_spec_loop_inc",
          exported: true,
          parameters: [0, 1],
          slots: ["Float64Array", "number", "number", "number"],
          integerSlots: [2],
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
                { kind: "load", id: 2, slot: 1, ...span },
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
                { kind: "load", id: 4, slot: 2, ...span },
                { kind: "constant", id: 5, value: 1, ...span },
                {
                  kind: "binary",
                  id: 6,
                  operator: "+",
                  left: 4,
                  right: 5,
                  ...span,
                },
                { kind: "constant", id: 7, value: 0, ...span },
                {
                  kind: "binary",
                  id: 8,
                  operator: ">>>",
                  left: 6,
                  right: 7,
                  ...span,
                },
                { kind: "store", slot: 2, value: 8, ...span },
                { kind: "load", id: 9, slot: 0, ...span },
                {
                  kind: "array-element",
                  id: 10,
                  array: 9,
                  index: 8,
                  ...span,
                },
                { kind: "load", id: 11, slot: 3, ...span },
                {
                  kind: "binary",
                  id: 12,
                  operator: "+",
                  left: 11,
                  right: 10,
                  ...span,
                },
                { kind: "store", slot: 3, value: 12, ...span },
              ],
              terminator: { kind: "jump", target: 1, ...span },
            },
            {
              id: 3,
              instructions: [{ kind: "load", id: 13, slot: 3, ...span }],
              terminator: { kind: "return", value: 13, ...span },
            },
          ],
        },
      ],
    },
    { aliasSlotLoads: false },
  );
  assert.ok(result.ok, JSON.stringify(result));
  const code = result.value.code;
  const words: number[] = [];
  for (let off = 0; off + 4 <= code.length; off += 4)
    words.push(
      (code[off]! |
        (code[off + 1]! << 8) |
        (code[off + 2]! << 16) |
        (code[off + 3]! << 24)) >>>
        0,
    );
  // 32-bit ADD Wd, Wn, #1 has top bits 0x11000400 (sf=0, op=0, S=0, imm12=1).
  const hasAddWImm1 = words.some((w) => (w & 0xfffffc00) === 0x11000400);
  assert.ok(
    hasAddWImm1,
    "expected `(i + 1) >>> 0` to lower to 32-bit ADD Wd, Wn, #1",
  );
  // LSR Wd, Wn, #0 is UBFM Wd, Wn, #0, #31 (0x53007c00).
  const hasLsrW0 = words.some((w) => (w & 0xfffffc00) === 0x53007c00);
  assert.ok(
    !hasLsrW0,
    "expected `(i + 1) >>> 0` not to emit redundant LSR Wd, Wn, #0",
  );
  // LDR Dt, [x14, Xm, lsl #3] (hoisted Float64Array data pointer in x14):
  // size=11, V=1, opc=01, option=011, S=1, Rn=14 -> 0xfc6079c0.
  const hasHoistedX14Load = words.some(
    (w) => (w & 0xffe0ffe0) >>> 0 === 0xfc6079c0,
  );
  assert.ok(
    hasHoistedX14Load,
    "expected `__tint_spec_loop_` containing `>>>` to keep Float64Array base hoisted in x14",
  );
});

test("directIntTarget keeps secondary integer stores, left-immediate subtractions, and word-only bitwise targets exact", () => {
  const result = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "directIntEdgeCases",
          exported: true,
          parameters: [0],
          slots: ["number", "number", "number"],
          integerSlots: [1, 2],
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
                  operator: "|",
                  left: 0,
                  right: 1,
                  ...span,
                },
                { kind: "store", slot: 1, value: 2, ...span },
                // `(10 - x) >>> 0`: immediate on LHS must not flip operand order.
                { kind: "load", id: 3, slot: 1, ...span },
                { kind: "constant", id: 4, value: 10, ...span },
                {
                  kind: "binary",
                  id: 5,
                  operator: "-",
                  left: 4,
                  right: 3,
                  ...span,
                },
                { kind: "constant", id: 6, value: 0, ...span },
                {
                  kind: "binary",
                  id: 7,
                  operator: ">>>",
                  left: 5,
                  right: 6,
                  ...span,
                },
                { kind: "store", slot: 1, value: 7, ...span },
                // Multi-use integer value stored to two distinct integer slots.
                { kind: "load", id: 8, slot: 1, ...span },
                { kind: "constant", id: 9, value: 1, ...span },
                {
                  kind: "binary",
                  id: 10,
                  operator: "+",
                  left: 8,
                  right: 9,
                  ...span,
                },
                { kind: "store", slot: 1, value: 10, ...span },
                { kind: "store", slot: 2, value: 10, ...span },
                { kind: "load", id: 11, slot: 2, ...span },
              ],
              terminator: { kind: "return", value: 11, ...span },
            },
          ],
        },
      ],
    },
    { aliasSlotLoads: false },
  );
  assert.ok(result.ok, JSON.stringify(result));
  const code = result.value.code;
  const words: number[] = [];
  for (let off = 0; off + 4 <= code.length; off += 4)
    words.push(
      (code[off]! |
        (code[off + 1]! << 8) |
        (code[off + 2]! << 16) |
        (code[off + 3]! << 24)) >>>
        0,
    );
  // `(10 - x) >>> 0` must NOT emit 32-bit `sub Wd, Wn, #10` (0x51002800).
  const hasSubWImm10 = words.some((w) => (w & 0xfffffc00) === 0x51002800);
  assert.ok(
    !hasSubWImm10,
    "expected `(10 - x) >>> 0` not to flip into `sub Wd, Wn, #10`",
  );
  // 32-bit `sub Wd, Wn, Wm` has top bits 0x4b000000 (mask 0xffe0fc00).
  const hasSubWReg = words.some((w) => (w & 0xffe0fc00) >>> 0 === 0x4b000000);
  assert.ok(hasSubWReg, "expected `(10 - x) >>> 0` to emit 32-bit SUB reg");
});

test("multi-use directIntTarget guards fused comparisons before slot overwrites and keeps bitwise sign-extension", () => {
  const result = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "fusedCmpBeforeOverwrite",
          exported: true,
          parameters: [0],
          slots: ["number", "number"],
          integerSlots: [1],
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
                  operator: "|",
                  left: 0,
                  right: 1,
                  ...span,
                },
                { kind: "store", slot: 1, value: 2, ...span },
                // Multi-use integer value: stored to slot 1, then compared in a
                // fused branch AFTER slot 1 is overwritten with 99.
                { kind: "load", id: 3, slot: 1, ...span },
                { kind: "constant", id: 4, value: 1, ...span },
                {
                  kind: "binary",
                  id: 5,
                  operator: "+",
                  left: 3,
                  right: 4,
                  ...span,
                },
                { kind: "store", slot: 1, value: 5, ...span },
                { kind: "constant", id: 6, value: 10, ...span },
                {
                  kind: "binary",
                  id: 7,
                  operator: "<",
                  left: 5,
                  right: 6,
                  ...span,
                },
                { kind: "constant", id: 8, value: 99, ...span },
                { kind: "store", slot: 1, value: 8, ...span },
              ],
              terminator: {
                kind: "branch",
                condition: 7,
                consequent: 1,
                alternate: 2,
                ...span,
              },
            },
            {
              id: 1,
              instructions: [{ kind: "constant", id: 9, value: 1, ...span }],
              terminator: { kind: "return", value: 9, ...span },
            },
            {
              id: 2,
              instructions: [{ kind: "constant", id: 10, value: 0, ...span }],
              terminator: { kind: "return", value: 10, ...span },
            },
          ],
        },
      ],
    },
    { aliasSlotLoads: false },
  );
  assert.ok(result.ok, JSON.stringify(result));
  // Also ensure `wordValue` honors `directIntAlias` and `(x | 0)` keeps `sxtw`
  // when `x` is a word-only bitwise op stored to a non-word-only integer slot.
  const bitwiseResult = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "bitwiseSignExtend",
          exported: true,
          parameters: [0],
          slots: ["number", "number"],
          integerSlots: [1],
          returnType: "boolean",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...span },
                { kind: "constant", id: 1, value: -2147483648, ...span },
                {
                  kind: "binary",
                  id: 2,
                  operator: "|",
                  left: 0,
                  right: 1,
                  ...span,
                },
                { kind: "constant", id: 3, value: 0, ...span },
                {
                  kind: "binary",
                  id: 4,
                  operator: "|",
                  left: 2,
                  right: 3,
                  ...span,
                },
                { kind: "store", slot: 1, value: 4, ...span },
                { kind: "load", id: 5, slot: 1, ...span },
                { kind: "constant", id: 6, value: 0, ...span },
                {
                  kind: "binary",
                  id: 7,
                  operator: "<",
                  left: 5,
                  right: 6,
                  ...span,
                },
              ],
              terminator: { kind: "return", value: 7, ...span },
            },
          ],
        },
      ],
    },
    { aliasSlotLoads: false },
  );
  assert.ok(bitwiseResult.ok, JSON.stringify(bitwiseResult));
  const bwWords: number[] = [];
  for (let off = 0; off + 4 <= bitwiseResult.value.code.length; off += 4)
    bwWords.push(
      (bitwiseResult.value.code[off]! |
        (bitwiseResult.value.code[off + 1]! << 8) |
        (bitwiseResult.value.code[off + 2]! << 16) |
        (bitwiseResult.value.code[off + 3]! << 24)) >>>
        0,
    );
  // `sxtw Xd, Wn` is `sbfm Xd, Xn, #0, #31` = 0x93407c00 (mask 0xfffffc00).
  const hasSxtw = bwWords.some((w) => (w & 0xfffffc00) >>> 0 === 0x93407c00);
  assert.ok(
    hasSxtw,
    "expected `(x & -1) | 0` stored to a signed integer slot to retain `sxtw`",
  );
});

test("AArch64 emits all unboxed word64 instructions and GP slot homes cleanly", () => {
  const result = emitModule({
    functions: [
      {
        id: 0,
        name: "word64Loop",
        exported: true,
        parameters: [0, 1],
        slots: ["BigInt64Array", "number", "word64"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              {
                kind: "word64-constant",
                id: 2,
                low: 0xdeadbeef,
                high: 0x12345678,
                ...span,
              },
              { kind: "word64-from-number", id: 3, value: 1, ...span },
              {
                kind: "array-word64-element",
                id: 4,
                array: 0,
                index: 1,
                ...span,
              },
              {
                kind: "word64-binary",
                id: 5,
                operator: "add",
                left: 4,
                right: 3,
                ...span,
              },
              {
                kind: "word64-binary",
                id: 6,
                operator: "xor",
                left: 5,
                right: 2,
                ...span,
              },
              {
                kind: "word64-unary",
                id: 7,
                operator: "not",
                operand: 6,
                ...span,
              },
              { kind: "store", slot: 2, value: 7, ...span },
              { kind: "load", id: 8, slot: 2, ...span },
              {
                kind: "array-word64-store",
                array: 0,
                index: 1,
                value: 8,
                unchecked: true,
                ...span,
              },
              { kind: "word64-part", id: 9, value: 8, half: "low", ...span },
              { kind: "word64-part", id: 10, value: 8, half: "high", ...span },
              {
                kind: "word64-from-parts",
                id: 11,
                low: 9,
                high: 10,
                ...span,
              },
              {
                kind: "word64-to-number",
                id: 12,
                value: 11,
                signed: false,
                ...span,
              },
            ],
            terminator: { kind: "return", value: 12, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  assert.ok(result.value.code.length > 0);
  // Only the `BigInt64Array` parameter slot (slot 0) may be rooted; `word64`
  // slots and values are never GC roots (even on targets without FJCVTZS).
  assert.ok((frameRoots(result.value)[0]?.offsets.length ?? 0) <= 1);
  const noJsConvert = emitModule(
    {
      functions: [
        {
          id: 0,
          name: "word64NoRoots",
          exported: true,
          parameters: [0],
          slots: ["number", "word64"],
          returnType: "number",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...span },
                { kind: "word64-from-number", id: 1, value: 0, ...span },
                { kind: "store", slot: 1, value: 1, ...span },
                { kind: "load", id: 2, slot: 1, ...span },
                {
                  kind: "word64-to-number",
                  id: 3,
                  value: 2,
                  signed: false,
                  ...span,
                },
              ],
              terminator: { kind: "return", value: 3, ...span },
            },
          ],
        },
      ],
    },
    { jsConvert: false },
  );
  assert.ok(noJsConvert.ok, JSON.stringify(noJsConvert));
  assert.equal(frameRoots(noJsConvert.value)[0]?.offsets.length ?? 0, 0);
});

test("fused general-record-is uses live x6/x7 in scriptEntry and script-argument targets destination slot directly", () => {
  const result = emitModule({
    records: [
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "number", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "sloppyMethod",
        exported: false,
        scriptEntry: true,
        parameters: [0, 1, 2, 3],
        slots: [
          "general",
          "general",
          "general",
          "optional-reference",
          "general",
        ],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 1, ...span },
              {
                kind: "general-record-is",
                id: 1,
                value: 0,
                record: 0,
                ...span,
              },
              { kind: "unary", id: 2, operator: "!", operand: 1, ...span },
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
            instructions: [{ kind: "general-none", id: 3, ...span }],
            terminator: { kind: "return", value: 3, ...span },
          },
          {
            id: 2,
            instructions: [
              { kind: "constant", id: 4, value: 0, ...span },
              { kind: "script-argument", id: 5, index: 4, ...span },
              { kind: "store", slot: 4, value: 5, ...span },
              { kind: "load", id: 6, slot: 4, ...span },
            ],
            terminator: { kind: "return", value: 6, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  const words: number[] = [];
  const view = new DataView(
    result.value.code.buffer,
    result.value.code.byteOffset,
    result.value.code.byteLength,
  );
  for (let off = 0; off < result.value.code.byteLength; off += 4)
    words.push(view.getUint32(off, true));
  // Live x6 tag check (`cmp x6, #5` = 0xf10014df) and `ldr x10, [x7]`
  // (0xf94000ea) avoid reloading rawReceiver from stack right after spilling.
  assert.ok(
    words.includes(0xf10014df),
    "expected fused cmp x6, #5 on live script receiver",
  );
  assert.ok(
    words.includes(0xf94000ea),
    "expected descriptor load from live x7 on script receiver",
  );
  // No `cset` (0x9a9f...) materialized for the fused !general-record-is branch.
  assert.equal(
    words.filter((w) => (w & 0xffe0fc00) >>> 0 === 0x9a9f0000).length,
    0,
  );
});

test("direct-mode global-cell emits a compact single-epoch probe and fuses null branch", () => {
  const result = emitModule({
    records: [
      // 0: PropertyEpoch { value: number }
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "number", mutable: true }],
      },
      // 1: GlobalIdentifierCache { cell, epochRef, epoch }
      {
        byteLength: 32,
        fields: [
          { offset: 8, type: "optional-reference", mutable: true },
          { offset: 16, type: "reference", mutable: false },
          { offset: 24, type: "number", mutable: true },
        ],
      },
      // 2: Descriptor { value: general }
      {
        byteLength: 24,
        fields: [{ offset: 8, type: "general", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "directGlobalCell",
        exported: true,
        parameters: [0],
        slots: ["reference", "optional-reference"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              {
                kind: "global-cell",
                id: 1,
                scope: 0,
                cache: 0,
                scopeRecord: 0,
                declarativeField: 0,
                objectField: 0,
                globalField: 0,
                globalRecord: 0,
                lexicalEpochField: 0,
                globalObjectField: 0,
                globalObjectRecord: 0,
                propertyEpochField: 0,
                cacheRecord: 1,
                cacheGlobalField: 0,
                cacheLexicalEpochField: 0,
                cacheObjectEpochField: 0,
                cacheCellField: 0,
                cellRecord: 2,
                epochBoxRecord: 0,
                epochRefField: 1,
                epochValueField: 0,
                epochField: 2,
                ...span,
              },
              { kind: "store", slot: 1, value: 1, ...span },
              { kind: "reference-none", id: 2, ...span },
              {
                kind: "binary",
                id: 3,
                operator: "===",
                left: 1,
                right: 2,
                ...span,
              },
            ],
            terminator: {
              kind: "branch",
              condition: 3,
              consequent: 1,
              alternate: 2,
              ...span,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "constant", id: 4, value: 0, ...span }],
            terminator: { kind: "return", value: 4, ...span },
          },
          {
            id: 2,
            instructions: [{ kind: "constant", id: 5, value: 1, ...span }],
            terminator: { kind: "return", value: 5, ...span },
          },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  // Direct global-cell + fused null branch + prologue/epilogue stays compact.
  const fnBytes = result.value.functions[0]!.byteLength;
  assert.ok(fnBytes > 0 && fnBytes <= 220, "unexpected size: " + fnBytes);
});

test("PropertyEpoch check and spilled number record read emit direct FP loads without descriptor cascade", () => {
  const result = emitModule({
    records: [
      // 0: PropertyEpoch { propertyEpochTick: number }
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "number", mutable: true }],
      },
      // 1: GlobalConstantEpoch { constEpochRef: ref, constEpoch: number }
      {
        byteLength: 24,
        fields: [
          { offset: 8, type: "reference", mutable: false },
          { offset: 16, type: "number", mutable: true },
        ],
      },
    ],
    functions: [
      {
        id: 0,
        name: "checkEpochDirect",
        exported: true,
        parameters: [0],
        slots: ["reference", "number", "reference", "number"],
        returnType: "boolean",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "load", id: 0, slot: 0, ...span }],
            terminator: {
              kind: "record",
              operation: "read",
              object: 0,
              record: 1,
              field: 1,
              slot: 1,
              consequent: 1,
              alternate: 4,
              ...span,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 1, slot: 0, ...span }],
            terminator: {
              kind: "record",
              operation: "read",
              object: 1,
              record: 1,
              field: 0,
              slot: 2,
              consequent: 2,
              alternate: 4,
              ...span,
            },
          },
          {
            id: 2,
            instructions: [{ kind: "load", id: 2, slot: 2, ...span }],
            terminator: {
              kind: "record",
              operation: "read",
              object: 2,
              record: 0,
              field: 0,
              slot: 3,
              consequent: 3,
              alternate: 4,
              ...span,
            },
          },
          {
            id: 3,
            instructions: [
              { kind: "load", id: 3, slot: 1, ...span },
              { kind: "load", id: 4, slot: 3, ...span },
              {
                kind: "binary",
                id: 5,
                operator: "===",
                left: 3,
                right: 4,
                ...span,
              },
            ],
            terminator: { kind: "return", value: 5, ...span },
          },
          { id: 4, instructions: [], terminator: { kind: "trap", ...span } },
        ],
      },
    ],
  });
  assert.ok(result.ok, JSON.stringify(result));
  const fnBytes = result.value.functions[0]!.byteLength;
  // Direct epoch comparison stays compact (well below a 5-way 46-insn switch).
  assert.ok(fnBytes > 0 && fnBytes <= 180, "unexpected size: " + fnBytes);
});
