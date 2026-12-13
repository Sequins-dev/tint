import { test } from "node:test";
import assert from "node:assert/strict";
import {
  recordDescriptorWords,
  recordVariantByteLength,
  recordVariantDescriptorOffset,
  verify,
  type FunctionIR,
  type ModuleIR,
} from "@tint/ir/scalar";
import { emitModule } from "@tint/codegen/aarch64/scalar";
import { emitModule as emitX64Module } from "@tint/codegen/x86_64/scalar";
import { linuxX86_64HostFacts } from "@tint/platform/linux/host-abi";
import {
  fusedPropertyAccesses,
  knownObjectFacts,
  knownObjectTagAccesses,
} from "../src/scalar/property-fusion.ts";
import { planDirectGeneralTargets } from "../src/aarch64/scalar/general-elements.ts";
const span = { start: 0, end: 1 };
export function recordPredicate(record: number = 0): ModuleIR {
  return {
    records: [{ byteLength: 16, fields: [] }],
    functions: [
      {
        id: 0,
        name: "matches",
        exported: true,
        parameters: [0],
        slots: ["general"],
        returnType: "boolean",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "general-record-is", id: 1, value: 0, record, ...span },
            ],
            terminator: { kind: "return", value: 1, ...span },
          },
        ],
      },
    ],
  };
}
test("general record predicates validate descriptors and emit without allocation helpers", () => {
  assert.ok(verify(recordPredicate()).ok);
  assert.equal(verify(recordPredicate(1)).ok, false);
  const result = emitModule(recordPredicate());
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.value.helpers.length, 0);
  assert.equal(result.value.records.length, 1);
});

test("knownObjectTagAccesses propagates object tag across fused own loads and record tests only on sound paths", () => {
  const propLoad = (
    id: number,
    object: number,
    site: number,
    inherited: boolean,
  ) => ({
    kind: "property-load" as const,
    id,
    object,
    site,
    record: 0,
    field: 0,
    count: 4,
    siteRecord: 1,
    siteField: 0,
    entries: 4,
    inherited,
    epochRecord: 0,
    epochField: 0,
    ...span,
  });
  // Block 0: own property-load on slot 0 -> fused hit -> block 1, miss -> block 2.
  // Block 1: second property-load on slot 0 (tag proven!), then reassigns slot 0 -> block 3.
  // Block 2 (miss): third property-load on slot 0 (tag NOT proven).
  // Block 3 (after reassign): fourth property-load on slot 0 (tag NOT proven).
  const fn: FunctionIR = {
    id: 0,
    name: "tagFlow",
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
          propLoad(2, 0, 1, false),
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
        id: 1,
        instructions: [
          { kind: "load", id: 4, slot: 0, ...span },
          { kind: "load", id: 5, slot: 1, ...span },
          propLoad(6, 4, 5, false),
          { kind: "load", id: 7, slot: 2, ...span },
          { kind: "store", slot: 0, value: 7, ...span },
        ],
        terminator: { kind: "jump", target: 3, ...span },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 8, slot: 0, ...span },
          { kind: "load", id: 9, slot: 1, ...span },
          propLoad(10, 8, 9, false),
        ],
        terminator: { kind: "return", value: 10, ...span },
      },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 11, slot: 0, ...span },
          { kind: "load", id: 12, slot: 1, ...span },
          propLoad(13, 11, 12, false),
        ],
        terminator: { kind: "return", value: 13, ...span },
      },
    ],
  };
  const fused = fusedPropertyAccesses(fn);
  const known = knownObjectTagAccesses(fn, fused);
  assert.ok(known !== undefined);
  assert.equal(known.has(2), false);
  assert.equal(known.has(6), true);
  assert.equal(known.has(10), false);
  assert.equal(known.has(13), false);

  // Inherited property-load can match string primitives (tag 3), so it must NOT
  // prove tag === 5 on the hit edge.
  const inheritedFn: FunctionIR = {
    ...fn,
    blocks: [
      {
        ...fn.blocks[0]!,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "load", id: 1, slot: 1, ...span },
          propLoad(2, 0, 1, true),
          { kind: "general-is", id: 3, value: 2, type: "absent", ...span },
        ],
      },
      ...fn.blocks.slice(1),
    ],
  };
  const inheritedKnown = knownObjectTagAccesses(
    inheritedFn,
    fusedPropertyAccesses(inheritedFn),
  );
  assert.equal(inheritedKnown?.has(6) ?? false, false);

  // A general-record-is branch proves tag === 5 on its true edge (and not false).
  const recordBranchFn: FunctionIR = {
    id: 1,
    name: "recordBranch",
    exported: true,
    parameters: [0, 1],
    slots: ["general", "reference"],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "general-record-is", id: 1, value: 0, record: 0, ...span },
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
          { kind: "load", id: 3, slot: 1, ...span },
          propLoad(4, 2, 3, false),
        ],
        terminator: { kind: "return", value: 4, ...span },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 5, slot: 0, ...span },
          { kind: "load", id: 6, slot: 1, ...span },
          propLoad(7, 5, 6, false),
        ],
        terminator: { kind: "return", value: 7, ...span },
      },
    ],
  };
  const branchKnown = knownObjectTagAccesses(
    recordBranchFn,
    fusedPropertyAccesses(recordBranchFn),
  );
  assert.equal(branchKnown?.has(4), true);
  assert.equal(branchKnown?.has(7) ?? false, false);
});

test("planDirectGeneralTargets targets single-use and fused general producers and rejects overlapping/unsafe gaps", () => {
  const block: FunctionIR["blocks"][number] = {
    id: 0,
    instructions: [
      { kind: "general-none", id: 0, ...span },
      { kind: "store", slot: 0, value: 0, ...span },
      { kind: "general-null", id: 1, ...span },
      { kind: "load", id: 2, slot: 1, ...span }, // reads slot 1 (distinct from slot 0)
      { kind: "store", slot: 0, value: 1, ...span },
      { kind: "constant", id: 3, value: 42, ...span },
      { kind: "general-wrap", id: 4, value: 3, ...span },
      { kind: "load", id: 5, slot: 1, ...span }, // reads slot 1 before store to slot 1 -> must reject!
      { kind: "store", slot: 1, value: 4, ...span },
      { kind: "load", id: 6, slot: 0, ...span },
      { kind: "load", id: 7, slot: 2, ...span },
      {
        kind: "property-load",
        id: 8,
        object: 6,
        site: 7,
        record: 0,
        field: 0,
        count: 2,
        siteRecord: 1,
        siteField: 0,
        entries: 1,
        inherited: false,
        epochRecord: 0,
        epochField: 0,
        ...span,
      },
      { kind: "store", slot: 1, value: 8, ...span },
      { kind: "general-is", id: 9, value: 8, type: "absent", ...span },
    ],
    terminator: {
      kind: "branch",
      condition: 9,
      consequent: 1,
      alternate: 2,
      ...span,
    },
  };
  const slots = ["general", "general", "reference"] as const;
  const offsets = [64, 80, 96];
  const valueUses = new Uint32Array(16);
  valueUses[0] = 1;
  valueUses[1] = 1;
  valueUses[4] = 1;
  valueUses[8] = 2; // store + fused general-is
  const foldedConstants = new Uint8Array(16);
  const targets = planDirectGeneralTargets({
    block,
    slots,
    slotOffset: (s) => offsets[s]!,
    valueUses,
    internValue: (id) => id,
    foldedConstants,
    fusionAccessId: 8,
    fusionTestId: 9,
  });
  assert.equal(targets.get(0), 64);
  assert.equal(targets.get(1), 64);
  assert.equal(targets.get(4), undefined);
  assert.equal(targets.get(8), 80);
});

test("AArch64 emits direct-to-slot general ops, spilled property-load cold stubs, and deferred generational property-store barriers", () => {
  const module: ModuleIR = {
    records: [
      // 0: Object (shape, spill, slot0, slot1)
      {
        byteLength: 56,
        fields: [
          { offset: 8, type: "optional-reference", mutable: true },
          { offset: 16, type: "optional-reference", mutable: true },
          { offset: 24, type: "general", mutable: true },
          { offset: 40, type: "general", mutable: true },
        ],
      },
      // 1: PropertySite (inherited 2-entry: 2*32 bytes + epoch + epochsRef + stringShape, plus store entry)
      {
        byteLength: 104,
        fields: [
          { offset: 8, type: "reference", mutable: true },
          { offset: 16, type: "number", mutable: true },
          { offset: 24, type: "general", mutable: true },
          { offset: 40, type: "reference", mutable: true },
          { offset: 48, type: "number", mutable: true },
          { offset: 56, type: "general", mutable: true },
          { offset: 72, type: "number", mutable: true },
          { offset: 80, type: "reference", mutable: true },
          { offset: 88, type: "reference", mutable: true },
          { offset: 96, type: "reference", mutable: true },
        ],
      },
      // 2: PropertyEpoch
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "number", mutable: true }],
      },
      // 3: SpillNode (optional-reference next at field 0 offset 8 + 16 general slots at fields 1..16)
      {
        byteLength: 16 + 16 * 16,
        fields: [
          {
            offset: 8,
            type: "optional-reference" as const,
            mutable: true,
          },
          ...Array.from({ length: 16 }, (_, i) => ({
            offset: 16 + i * 16,
            type: "general" as const,
            mutable: true,
          })),
        ],
      },
      // 4: StoreSite (2-entry polymorphic store: 2*32 bytes + epochsRef)
      {
        byteLength: 80,
        fields: [
          { offset: 8, type: "reference", mutable: true },
          { offset: 16, type: "number", mutable: true },
          { offset: 24, type: "optional-reference", mutable: true },
          { offset: 32, type: "number", mutable: true },
          { offset: 40, type: "reference", mutable: true },
          { offset: 48, type: "number", mutable: true },
          { offset: 56, type: "optional-reference", mutable: true },
          { offset: 64, type: "number", mutable: true },
          { offset: 72, type: "reference", mutable: true },
        ],
      },
    ],
    functions: [
      {
        id: 0,
        name: "emitDirectAndBarriers",
        exported: true,
        parameters: [0, 1, 2],
        slots: ["general", "reference", "reference", "general", "general"],
        returnType: "general",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "general-none", id: 0, ...span },
              { kind: "store", slot: 3, value: 0, ...span },
              { kind: "constant", id: 1, value: 7, ...span },
              { kind: "general-wrap", id: 2, value: 1, ...span },
              { kind: "store", slot: 4, value: 2, ...span },
              { kind: "load", id: 3, slot: 0, ...span },
              { kind: "load", id: 4, slot: 1, ...span },
              {
                kind: "property-load",
                id: 5,
                object: 3,
                site: 4,
                record: 0,
                field: 2,
                count: 2,
                siteRecord: 1,
                siteField: 0,
                entries: 2,
                inherited: true,
                epochRecord: 2,
                epochField: 0,
                spillRecord: 3,
                spillField: 1,
                ...span,
              },
              { kind: "store", slot: 3, value: 5, ...span },
              { kind: "load", id: 6, slot: 0, ...span },
              { kind: "load", id: 7, slot: 2, ...span },
              { kind: "load", id: 8, slot: 4, ...span },
              {
                kind: "property-store",
                id: 9,
                object: 6,
                site: 7,
                value: 8,
                record: 0,
                field: 2,
                count: 2,
                siteRecord: 4,
                siteField: 0,
                entries: 2,
                epochRecord: 2,
                epochField: 0,
                ...span,
              },
              { kind: "load", id: 10, slot: 3, ...span },
            ],
            terminator: { kind: "return", value: 10, ...span },
          },
        ],
      },
    ],
  };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const emitted = emitModule(module, {
    linearAllocation: true,
    generationalBarriers: true,
  });
  assert.ok(emitted.ok, JSON.stringify(emitted));
  assert.ok(emitted.value.code.byteLength > 0);
});

test("AArch64 emits 8-entry inherited property-load cold stubs, known-tag general-equal, and script general-is flag branches", () => {
  const inheritedSiteFields: {
    readonly type: "reference" | "number" | "general";
    readonly mutable: boolean;
    readonly offset: number;
  }[] = [];
  for (let i = 0; i < 8; i++) {
    const base = 8 + i * 32;
    inheritedSiteFields.push(
      { type: "reference", mutable: true, offset: base },
      { type: "number", mutable: true, offset: base + 8 },
      { type: "general", mutable: true, offset: base + 16 },
    );
  }
  const epochOff = 8 + 8 * 32;
  inheritedSiteFields.push(
    { type: "number", mutable: true, offset: epochOff },
    { type: "reference", mutable: false, offset: epochOff + 8 },
    { type: "reference", mutable: false, offset: epochOff + 16 },
  );
  const records: ModuleIR["records"] = [
    {
      byteLength: 40,
      fields: [
        { type: "optional-reference", mutable: true, offset: 8 },
        { type: "general", mutable: true, offset: 16 },
      ],
    },
    {
      byteLength: epochOff + 24,
      fields: inheritedSiteFields,
    },
    {
      byteLength: 16,
      fields: [{ type: "number", mutable: true, offset: 8 }],
    },
  ];
  const module: ModuleIR = {
    records,
    functions: [
      {
        id: 0,
        name: "script_m5_codegen",
        exported: true,
        parameters: [0, 1],
        slots: ["reference", "reference", "general", "general", "number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              {
                kind: "general-wrap",
                id: 2,
                value: 0,
                ...span,
              },
              { kind: "store", slot: 2, value: 2, ...span },
              {
                kind: "property-load",
                id: 3,
                object: 2,
                site: 1,
                record: 0,
                field: 1,
                count: 1,
                siteRecord: 1,
                siteField: 0,
                inherited: true,
                entries: 8,
                epochRecord: 2,
                epochField: 0,
                ...span,
              },
              { kind: "store", slot: 3, value: 3, ...span },
              {
                kind: "general-is",
                id: 4,
                value: 3,
                type: "number",
                branch: true,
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
              { kind: "load", id: 5, slot: 3, ...span },
              { kind: "constant", id: 6, value: 42, ...span },
              {
                kind: "general-wrap",
                id: 7,
                value: 6,
                ...span,
              },
              {
                kind: "general-equal",
                id: 8,
                left: 5,
                right: 7,
                ...span,
              },
            ],
            terminator: {
              kind: "branch",
              condition: 8,
              consequent: 3,
              alternate: 2,
              ...span,
            },
          },
          {
            id: 2,
            instructions: [{ kind: "constant", id: 9, value: 0, ...span }],
            terminator: { kind: "return", value: 9, ...span },
          },
          {
            id: 3,
            instructions: [{ kind: "constant", id: 10, value: 1, ...span }],
            terminator: { kind: "return", value: 10, ...span },
          },
        ],
      },
    ],
  };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const emitted = emitModule(module, { linearAllocation: true });
  assert.ok(emitted.ok, JSON.stringify(emitted));
  assert.ok(emitted.value.code.byteLength > 0);
});

test("knownObjectFacts folds general-record-is and general-is across own loads, slot aliases, and record-new wraps while staying sound for inherited string hits", () => {
  const propLoad = (
    id: number,
    object: number,
    site: number,
    inherited: boolean,
  ) => ({
    kind: "property-load" as const,
    id,
    object,
    site,
    record: 0,
    field: 0,
    count: 4,
    siteRecord: 1,
    siteField: 0,
    entries: 4,
    inherited,
    epochRecord: 0,
    epochField: 0,
    ...span,
  });
  // Block 0: copy slot 0 -> slot 2, branch on !general-record-is(slot 0, rec 0).
  // Block 1 (alternate, proven rec 0): slot 2 (alias!) is proven rec 0 -> folds
  //   general-record-is(slot 2, rec 0) = true, general-is(slot 2, "null") = false,
  //   general-is(slot 2, "object") = true, and general-record-is(general-none, rec 0) = false;
  //   also tests record-new(0) + general-wrap -> general-record-is = true.
  // Block 2 (consequent, unproved): general-record-is(slot 2, rec 0) must NOT fold.
  const fn: FunctionIR = {
    id: 0,
    name: "aliasAndFold",
    exported: true,
    parameters: [0, 1],
    slots: ["general", "reference", "general"],
    returnType: "boolean",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "store", slot: 2, value: 0, ...span },
          { kind: "general-record-is", id: 1, value: 0, record: 0, ...span },
          { kind: "unary", id: 2, operator: "!", operand: 1, ...span },
        ],
        terminator: {
          kind: "branch",
          condition: 2,
          consequent: 2,
          alternate: 1,
          ...span,
        },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 3, slot: 2, ...span },
          { kind: "general-record-is", id: 4, value: 3, record: 0, ...span },
          { kind: "general-is", id: 5, value: 3, type: "null", ...span },
          { kind: "general-is", id: 6, value: 3, type: "object", ...span },
          { kind: "general-none", id: 7, ...span },
          { kind: "general-record-is", id: 8, value: 7, record: 0, ...span },
          { kind: "record-new", id: 9, record: 0, arguments: [], ...span },
          { kind: "general-wrap", id: 10, value: 9, ...span },
          { kind: "general-record-is", id: 11, value: 10, record: 0, ...span },
        ],
        terminator: { kind: "return", value: 4, ...span },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 12, slot: 2, ...span },
          { kind: "general-record-is", id: 13, value: 12, record: 0, ...span },
        ],
        terminator: { kind: "return", value: 13, ...span },
      },
    ],
  };
  const facts = knownObjectFacts(fn, fusedPropertyAccesses(fn));
  assert.ok(facts !== undefined);
  assert.equal(facts.boolKnownTrue.has(4), true);
  assert.equal(facts.boolKnownFalse.has(5), true);
  assert.equal(facts.boolKnownTrue.has(6), true);
  assert.equal(facts.boolKnownFalse.has(8), true);
  assert.equal(facts.boolKnownTrue.has(11), true);
  assert.equal(facts.boolKnownTrue.has(13), false);
  assert.equal(facts.boolKnownFalse.has(13), false);

  // Own property-load hit proves record 0; inherited property-load hit without
  // prior tag knowledge must NOT prove record 0 (string primitive negative case).
  const makeLoadCheck = (inherited: boolean): FunctionIR => ({
    id: 0,
    name: "loadCheck",
    exported: true,
    parameters: [0, 1],
    slots: ["general", "reference"],
    returnType: "boolean",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          { kind: "load", id: 1, slot: 1, ...span },
          propLoad(2, 0, 1, inherited),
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
        id: 1,
        instructions: [
          { kind: "load", id: 4, slot: 0, ...span },
          { kind: "general-record-is", id: 5, value: 4, record: 0, ...span },
        ],
        terminator: { kind: "return", value: 5, ...span },
      },
      {
        id: 2,
        instructions: [{ kind: "constant", id: 6, value: false, ...span }],
        terminator: { kind: "return", value: 6, ...span },
      },
    ],
  });
  const ownFn = makeLoadCheck(false);
  const ownFacts = knownObjectFacts(ownFn, fusedPropertyAccesses(ownFn));
  assert.equal(ownFacts?.boolKnownTrue.has(5), true);
  const inhFn = makeLoadCheck(true);
  const inhFacts = knownObjectFacts(inhFn, fusedPropertyAccesses(inhFn));
  assert.equal(inhFacts?.boolKnownTrue.has(5) ?? false, false);

  // Verify AArch64 emitter compiles folded branches cleanly.
  const mod: ModuleIR = {
    records: [{ byteLength: 16, fields: [] }],
    functions: [fn],
  };
  assert.ok(verify(mod).ok, JSON.stringify(verify(mod)));
  const emitted = emitModule(mod);
  assert.ok(emitted.ok, JSON.stringify(emitted));
});

test("element-store of a general-wrap number skips the tag check without re-reading the dead wrapped operand", () => {
  const records: NonNullable<ModuleIR["records"]> = [
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "optional-reference", mutable: true }],
    },
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "number", mutable: true },
        { offset: 16, type: "Float64Array", mutable: true },
      ],
    },
  ];
  const helper: FunctionIR = {
    id: 1,
    name: "helper",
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
  };
  const makeModule = (wrapped: boolean): ModuleIR => ({
    records,
    functions: [
      {
        id: 0,
        name: wrapped ? "storeWrapped" : "storeGeneral",
        exported: true,
        parameters: wrapped ? [0, 2] : [0, 2, 3],
        slots: wrapped
          ? ["general", "number", "number"]
          : ["general", "number", "number", "general"],
        returnType: "boolean",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              // Non-leaf call enables transient register allocation across SSA temps.
              {
                kind: "call",
                id: undefined,
                target: 1,
                arguments: [],
                ...span,
              },
              { kind: "constant", id: 0, value: 0, ...span },
              { kind: "store", slot: 1, value: 0, ...span },
            ],
            terminator: { kind: "jump", target: 1, ...span },
          },
          {
            id: 1,
            instructions: wrapped
              ? [
                  { kind: "load", id: 1, slot: 0, ...span },
                  { kind: "load", id: 2, slot: 1, ...span },
                  // Last IR use of v2 (integer-only slot load); v4 below can reuse v2's transient home.
                  { kind: "general-wrap", id: 3, value: 2, ...span },
                  { kind: "load", id: 4, slot: 2, ...span },
                  {
                    kind: "element-store",
                    id: 5,
                    object: 1,
                    index: 4,
                    value: 3,
                    record: 0,
                    field: 0,
                    elementsRecord: 1,
                    countField: 0,
                    storageField: 1,
                    ...span,
                  },
                ]
              : [
                  { kind: "load", id: 1, slot: 0, ...span },
                  { kind: "load", id: 3, slot: 3, ...span },
                  { kind: "load", id: 4, slot: 2, ...span },
                  {
                    kind: "element-store",
                    id: 5,
                    object: 1,
                    index: 4,
                    value: 3,
                    record: 0,
                    field: 0,
                    elementsRecord: 1,
                    countField: 0,
                    storageField: 1,
                    ...span,
                  },
                ],
            terminator: { kind: "return", value: 5, ...span },
          },
        ],
      },
      helper,
    ],
  });

  const inspect = (wrapped: boolean) => {
    const mod = makeModule(wrapped);
    assert.ok(verify(mod).ok, JSON.stringify(verify(mod)));
    const emitted = emitModule(mod);
    assert.ok(emitted.ok, JSON.stringify(emitted));
    const fn = emitted.value.functions[0]!;
    const view = new DataView(emitted.value.code.buffer);
    let fpIndexedStores = 0,
      gpIndexedStores = 0,
      tagChecks = 0,
      scvtfCount = 0;
    for (let off = fn.offset; off < fn.offset + fn.byteLength; off += 4) {
      const word = view.getUint32(off, true);
      if ((word & 0xffe0fc00) >>> 0 === 0xfc207800) fpIndexedStores++;
      if (
        (word & 0xffe0fc00) >>> 0 === 0xf8207800 &&
        (word & 31) === 13 &&
        ((word >>> 5) & 31) === 10
      )
        gpIndexedStores++;
      // cmp x13, #1
      if (word === 0xf10005bf) tagChecks++;
      // scvtf d*, x*
      if ((word & 0xfffffc00) >>> 0 === 0x9e620000) scvtfCount++;
    }
    return { fpIndexedStores, gpIndexedStores, tagChecks, scvtfCount };
  };

  const wrappedStats = inspect(true);
  assert.equal(wrappedStats.fpIndexedStores, 0);
  assert.equal(wrappedStats.gpIndexedStores, 1);
  assert.equal(wrappedStats.tagChecks, 0);
  assert.equal(wrappedStats.scvtfCount, 1);

  const generalStats = inspect(false);
  assert.equal(generalStats.fpIndexedStores, 0);
  assert.equal(generalStats.gpIndexedStores, 1);
  assert.equal(generalStats.tagChecks, 1);
});

test("AArch64 and x86-64 emit immutable per-class variant descriptors and range checks", () => {
  const layout = {
    byteLength: 88,
    fields: [
      { offset: 8, type: "optional-reference" as const, mutable: true },
      { offset: 16, type: "number" as const, mutable: true },
      { offset: 24, type: "general" as const, mutable: true },
      { offset: 40, type: "general" as const, mutable: true },
      { offset: 56, type: "general" as const, mutable: true },
      { offset: 72, type: "general" as const, mutable: true },
    ],
    variants: [2, 4],
  };
  assert.equal(recordVariantByteLength(layout, 0), 24);
  assert.equal(recordVariantByteLength(layout, 1), 56);
  assert.equal(recordVariantByteLength(layout, undefined), 88);
  const mod: ModuleIR = {
    records: [layout],
    functions: [
      {
        id: 0,
        name: "alloc0",
        exported: true,
        parameters: [0, 1],
        slots: ["optional-reference", "number"],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "load", id: 1, slot: 1, ...span },
              {
                kind: "record-new",
                id: 2,
                record: 0,
                variant: 0,
                arguments: [0, 1],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 2, ...span },
          },
        ],
      },
      {
        id: 1,
        name: "alloc2",
        exported: true,
        parameters: [0, 1, 2, 3],
        slots: ["optional-reference", "number", "general", "general"],
        returnType: "reference",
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
                kind: "record-new",
                id: 4,
                record: 0,
                variant: 1,
                arguments: [0, 1, 2, 3],
                ...span,
              },
            ],
            terminator: { kind: "return", value: 4, ...span },
          },
        ],
      },
      {
        id: 2,
        name: "isVariant",
        exported: true,
        parameters: [0],
        slots: ["general"],
        returnType: "boolean",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              {
                kind: "general-record-is",
                id: 1,
                value: 0,
                record: 0,
                ...span,
              },
            ],
            terminator: { kind: "return", value: 1, ...span },
          },
        ],
      },
    ],
  };
  assert.ok(verify(mod).ok, JSON.stringify(verify(mod)));

  const arm = emitModule(mod);
  assert.ok(arm.ok, JSON.stringify(arm));
  const armRec = arm.value.records.find((r) => r.record === 0);
  assert.ok(armRec !== undefined);
  const readArmWord = (byteOffset: number): number => {
    const view = new DataView(
      arm.value.code.buffer,
      arm.value.code.byteOffset + byteOffset,
      8,
    );
    return Number(view.getBigUint64(0, true));
  };
  const armOffset = armRec.offset;
  // Verify canonical + both variant descriptors are placed contiguously at exact offsets.
  for (const [v, expected] of [
    [undefined, recordDescriptorWords(layout)],
    [0, recordDescriptorWords(layout, 0)],
    [1, recordDescriptorWords(layout, 1)],
  ] as const) {
    const descOffset =
      armOffset +
      (v === undefined ? 0 : recordVariantDescriptorOffset(layout, v));
    for (let i = 0; i < expected.length; i++)
      assert.equal(readArmWord(descOffset + i * 8), expected[i]);
  }

  const x64 = emitX64Module(
    mod,
    linuxX86_64HostFacts(),
    true,
    true,
    false,
    [],
    false,
    false,
    { mode: "service", functions: [], records: [0] },
  );
  assert.ok(x64.ok, JSON.stringify(x64));
  const x64Rec = x64.value.records.find((r) => r.record === 0);
  assert.ok(x64Rec !== undefined);
  const readX64Word = (byteOffset: number): number => {
    const view = new DataView(
      x64.value.code.buffer,
      x64.value.code.byteOffset + byteOffset,
      8,
    );
    return Number(view.getBigUint64(0, true));
  };
  const x64Offset = x64Rec.offset;
  for (const [v, expected] of [
    [undefined, recordDescriptorWords(layout)],
    [0, recordDescriptorWords(layout, 0)],
    [1, recordDescriptorWords(layout, 1)],
  ] as const) {
    const descOffset =
      x64Offset +
      (v === undefined ? 0 : recordVariantDescriptorOffset(layout, v));
    for (let i = 0; i < expected.length; i++)
      assert.equal(readX64Word(descOffset + i * 8), expected[i]);
  }
});
