import assert from "node:assert/strict";
import test from "node:test";
import {
  verify,
  type Block,
  type FunctionIR,
  type ModuleIR,
  type RecordLayout,
} from "@tint/ir/scalar";
import {
  analyzeModulePropertySites,
  cacheLoopProperties,
  deduplicateEpochChecks,
  forwardDominatingProperties,
} from "../src/optimization/property-cache.ts";

const s = { start: 0, end: 0 };

// Minimal synthetic record layouts satisfying scalar IR verifier constraints
// for global-cell and property-load (record 0 = Object, 1 = PropertySite,
// 2 = PropertyEpoch, 3 = Scope, 4 = Global, 5 = GlobalCache, 6 = GlobalCell,
// 7 = Unwatched CollectionData).
const records: readonly RecordLayout[] = [
  // 0: Object (shape at field 0 offset 8, propertyEpoch at field 1 offset 16,
  //    inline general slots at fields 2..3)
  {
    byteLength: 56,
    fields: [
      { offset: 8, type: "optional-reference", mutable: true },
      { offset: 16, type: "number", mutable: true },
      { offset: 24, type: "general", mutable: true },
      { offset: 40, type: "general", mutable: true },
    ],
  },
  // 1: PropertySite (non-inherited 1-entry: shape at offset 8, slot at offset 16,
  //    epoch at offset 24, epochs ref at offset 32, plus an immutable ref at field 4)
  {
    byteLength: 48,
    fields: [
      { offset: 8, type: "reference", mutable: true },
      { offset: 16, type: "number", mutable: true },
      { offset: 24, type: "number", mutable: true },
      { offset: 32, type: "reference", mutable: true },
      { offset: 40, type: "reference", mutable: false },
    ],
  },
  // 2: PropertyEpoch (value at field 0)
  {
    byteLength: 16,
    fields: [{ offset: 8, type: "number", mutable: true }],
  },
  // 3: Scope (global at field 0, object at field 1, declarative at field 2)
  {
    byteLength: 32,
    fields: [
      { offset: 8, type: "reference", mutable: false },
      { offset: 16, type: "optional-reference", mutable: true },
      { offset: 24, type: "optional-reference", mutable: true },
    ],
  },
  // 4: Global (lexicalEpoch at field 0, globalObject at field 1)
  {
    byteLength: 24,
    fields: [
      { offset: 8, type: "number", mutable: true },
      { offset: 16, type: "reference", mutable: false },
    ],
  },
  // 5: GlobalCache (global, lexicalEpoch, objectEpoch, cell)
  {
    byteLength: 40,
    fields: [
      { offset: 8, type: "optional-reference", mutable: true },
      { offset: 16, type: "number", mutable: true },
      { offset: 24, type: "number", mutable: true },
      { offset: 32, type: "optional-reference", mutable: true },
    ],
  },
  // 6: GlobalCell (value: general at field 0)
  {
    byteLength: 24,
    fields: [{ offset: 8, type: "general", mutable: true }],
  },
  // 7: Unwatched CollectionData (dirty flag at field 0)
  {
    byteLength: 16,
    fields: [{ offset: 8, type: "boolean", mutable: true }],
  },
];

const propLayout = {
  record: 0,
  field: 2,
  count: 2,
  siteRecord: 1,
  siteField: 0,
  inherited: false,
  entries: 1,
  epochRecord: 2,
  epochField: 0,
};

const globalLayout = {
  scopeRecord: 3,
  declarativeField: 2,
  objectField: 1,
  globalField: 0,
  globalRecord: 4,
  lexicalEpochField: 0,
  globalObjectField: 1,
  globalObjectRecord: 0,
  propertyEpochField: 1,
  cacheRecord: 5,
  cacheGlobalField: 0,
  cacheLexicalEpochField: 1,
  cacheObjectEpochField: 2,
  cacheCellField: 3,
};

const epochWriterHelper: FunctionIR = {
  id: 1,
  name: "bumpEpoch",
  exported: false,
  parameters: [0],
  slots: ["reference", "number"],
  returnType: "number",
  entry: 0,
  blocks: [
    {
      id: 0,
      instructions: [
        { kind: "load", id: 0, slot: 0, ...s },
        { kind: "constant", id: 1, value: 1, ...s },
        { kind: "store", slot: 1, value: 1, ...s },
      ],
      terminator: {
        kind: "record",
        operation: "write",
        object: 0,
        record: 2,
        field: 0,
        slot: 1,
        consequent: 1,
        alternate: 2,
        ...s,
      },
    },
    {
      id: 1,
      instructions: [{ kind: "constant", id: 2, value: 0, ...s }],
      terminator: { kind: "return", value: 2, ...s },
    },
    {
      id: 2,
      instructions: [],
      terminator: { kind: "trap", ...s },
    },
  ],
};

const pureCollectionHelper: FunctionIR = {
  id: 2,
  name: "touchCollection",
  exported: false,
  parameters: [0],
  slots: ["reference", "boolean"],
  returnType: "number",
  entry: 0,
  blocks: [
    {
      id: 0,
      instructions: [
        { kind: "load", id: 0, slot: 0, ...s },
        { kind: "constant", id: 1, value: true, ...s },
        { kind: "store", slot: 1, value: 1, ...s },
      ],
      terminator: {
        kind: "record",
        operation: "write",
        object: 0,
        record: 7,
        field: 0,
        slot: 1,
        consequent: 1,
        alternate: 2,
        ...s,
      },
    },
    {
      id: 1,
      instructions: [{ kind: "constant", id: 2, value: 1, ...s }],
      terminator: { kind: "return", value: 2, ...s },
    },
    {
      id: 2,
      instructions: [],
      terminator: { kind: "trap", ...s },
    },
  ],
};

function runPass(
  fn: FunctionIR,
  extra: readonly FunctionIR[] = [epochWriterHelper, pureCollectionHelper],
): { fn: FunctionIR; rewritten: number; visited: number } {
  const module: ModuleIR = { records, functions: [fn, ...extra] };
  const inputCheck = verify(module);
  assert.ok(inputCheck.ok, "input IR invalid: " + JSON.stringify(inputCheck));
  const result = cacheLoopProperties(fn, module, 100000);
  assert.ok(result !== undefined);
  const outModule: ModuleIR = { records, functions: [result.fn, ...extra] };
  const verified = verify(outModule);
  assert.ok(verified.ok, "output IR invalid: " + JSON.stringify(verified));
  return result;
}

test("caches loop-invariant property-load with property-safe direct helper and refreshes after cold invalidating call", () => {
  // slots: 0=obj(general), 1=site(ref), 2=n(number), 3=i(number), 4=out(general),
  //        5=epochRef(ref), 6=collectionRef(ref)
  const fn: FunctionIR = {
    id: 0,
    name: "loopPropWithSafeCall",
    exported: true,
    parameters: [0, 1, 2, 5, 6],
    slots: [
      "general",
      "reference",
      "number",
      "number",
      "general",
      "reference",
      "reference",
    ],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...s },
          { kind: "store", slot: 3, value: 0, ...s },
          { kind: "general-none", id: 1, ...s },
          { kind: "store", slot: 4, value: 1, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 2, slot: 3, ...s },
          { kind: "load", id: 3, slot: 2, ...s },
          { kind: "binary", id: 4, operator: "<", left: 2, right: 3, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 4,
          consequent: 2,
          alternate: 5,
          ...s,
        },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 5, slot: 0, ...s },
          { kind: "load", id: 6, slot: 1, ...s },
          {
            kind: "property-load",
            id: 7,
            object: 5,
            site: 6,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 4, value: 7, ...s },
          { kind: "general-is", id: 8, value: 7, type: "absent", ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 8,
          consequent: 3,
          alternate: 4,
          ...s,
        },
      },
      // Cold invalidating call (writes watched epoch record 2).
      {
        id: 3,
        instructions: [
          { kind: "load", id: 9, slot: 5, ...s },
          { kind: "call", id: 10, target: 1, arguments: [9], ...s },
        ],
        terminator: { kind: "jump", target: 4, ...s },
      },
      // Hot path calls pureCollectionHelper (writes unwatched record 7 only).
      {
        id: 4,
        instructions: [
          { kind: "load", id: 11, slot: 6, ...s },
          { kind: "call", id: 12, target: 2, arguments: [11], ...s },
          { kind: "load", id: 13, slot: 3, ...s },
          { kind: "constant", id: 14, value: 1, ...s },
          { kind: "binary", id: 15, operator: "+", left: 13, right: 14, ...s },
          { kind: "store", slot: 3, value: 15, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 5,
        instructions: [{ kind: "load", id: 16, slot: 4, ...s }],
        terminator: { kind: "return", value: 16, ...s },
      },
    ],
  };

  const { fn: out, rewritten } = runPass(fn);
  assert.equal(rewritten, 1);
  // Hot block 2 should no longer execute property-load; it loads the cached slot.
  assert.equal(
    out.blocks[2]!.instructions.some((op) => op.kind === "property-load"),
    false,
  );
  // Cold call block 3 should refresh the cached slot inline right after call 1.
  assert.equal(
    out.blocks[3]!.instructions.some((op) => op.kind === "property-load"),
    true,
  );
  // Preheader redirects through a refresh block before entering loop header 1.
  assert.notEqual(
    out.blocks[0]!.terminator.kind === "jump" &&
      out.blocks[0]!.terminator.target,
    1,
  );
});

test("caches global-cell, GlobalCell.value, and chained property-load across non-clobbering record read", () => {
  // Mirrors `Math.floor` pattern:
  // b0 -> b1 (header) -> b2 (global-cell; branch on present) ->
  //   b3 (record read GlobalCell.value -> slot 6) -> b4 (record read site -> slot 7) ->
  //   b5 (property-load(slot 6, slot 7); branch on absent) -> b6 (cold call) / b7 (latch).
  const fn: FunctionIR = {
    id: 0,
    name: "chainedGlobalProp",
    exported: true,
    parameters: [0, 1, 2, 3, 4],
    // 0:scope, 1:cache, 2:siteHolder(ref->rec1), 3:n, 4:epochRef,
    // 5:i, 6:mathVal(general), 7:site(ref), 8:cell(opt-ref), 9:out(general)
    slots: [
      "reference",
      "reference",
      "reference",
      "number",
      "reference",
      "number",
      "general",
      "reference",
      "optional-reference",
      "general",
    ],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...s },
          { kind: "store", slot: 5, value: 0, ...s },
          { kind: "general-none", id: 1, ...s },
          { kind: "store", slot: 9, value: 1, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 2, slot: 5, ...s },
          { kind: "load", id: 3, slot: 3, ...s },
          { kind: "binary", id: 4, operator: "<", left: 2, right: 3, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 4,
          consequent: 2,
          alternate: 9,
          ...s,
        },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 5, slot: 0, ...s },
          { kind: "load", id: 6, slot: 1, ...s },
          {
            kind: "global-cell",
            id: 7,
            scope: 5,
            cache: 6,
            ...globalLayout,
            ...s,
          },
          { kind: "store", slot: 8, value: 7, ...s },
          { kind: "reference-none", id: 8, ...s },
          { kind: "binary", id: 9, operator: "!==", left: 7, right: 8, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 9,
          consequent: 3,
          alternate: 6,
          ...s,
        },
      },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 10, slot: 8, ...s },
          { kind: "reference-value", id: 11, value: 10, ...s },
        ],
        terminator: {
          kind: "record",
          operation: "read",
          object: 11,
          record: 6,
          field: 0,
          slot: 6,
          consequent: 4,
          alternate: 10,
          ...s,
        },
      },
      // Non-clobbering record read (reads immutable site field into slot 7).
      {
        id: 4,
        instructions: [{ kind: "load", id: 12, slot: 2, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 12,
          record: 1,
          field: 0,
          slot: 7,
          consequent: 5,
          alternate: 10,
          ...s,
        },
      },
      {
        id: 5,
        instructions: [
          { kind: "load", id: 13, slot: 6, ...s },
          { kind: "load", id: 14, slot: 7, ...s },
          {
            kind: "property-load",
            id: 15,
            object: 13,
            site: 14,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 9, value: 15, ...s },
          { kind: "general-is", id: 16, value: 15, type: "absent", ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 16,
          consequent: 7,
          alternate: 8,
          ...s,
        },
      },
      // Cold global miss.
      {
        id: 6,
        instructions: [
          { kind: "load", id: 17, slot: 4, ...s },
          { kind: "call", id: 18, target: 1, arguments: [17], ...s },
          { kind: "general-none", id: 19, ...s },
          { kind: "store", slot: 6, value: 19, ...s },
        ],
        terminator: { kind: "jump", target: 4, ...s },
      },
      // Cold property miss.
      {
        id: 7,
        instructions: [
          { kind: "load", id: 20, slot: 4, ...s },
          { kind: "call", id: 21, target: 1, arguments: [20], ...s },
        ],
        terminator: { kind: "jump", target: 8, ...s },
      },
      {
        id: 8,
        instructions: [
          { kind: "load", id: 22, slot: 5, ...s },
          { kind: "constant", id: 23, value: 1, ...s },
          { kind: "binary", id: 24, operator: "+", left: 22, right: 23, ...s },
          { kind: "store", slot: 5, value: 24, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 9,
        instructions: [{ kind: "load", id: 25, slot: 9, ...s }],
        terminator: { kind: "return", value: 25, ...s },
      },
      {
        id: 10,
        instructions: [],
        terminator: { kind: "trap", ...s },
      },
    ],
  };

  const { fn: out, rewritten } = runPass(fn);
  // All 3 accesses (global-cell, GlobalCell.value read, chained property-load) cached.
  assert.equal(rewritten, 3);
  assert.equal(
    out.blocks[2]!.instructions.some((op) => op.kind === "global-cell"),
    false,
  );
  assert.equal(out.blocks[3]!.terminator.kind, "jump");
  assert.equal(
    out.blocks[5]!.instructions.some((op) => op.kind === "property-load"),
    false,
  );
});

test("caches property-load on cold-written receiver slot and refreshes after the store", () => {
  // Mirrors `pushLength`: `if (cond) obj = replacement; obj.push(...)`.
  const fn: FunctionIR = {
    id: 0,
    name: "coldWrittenReceiver",
    exported: true,
    parameters: [0, 1, 2, 3],
    // 0:obj(general), 1:replacement(general), 2:site(ref), 3:n(number), 4:i(number), 5:out(general)
    slots: ["general", "general", "reference", "number", "number", "general"],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...s },
          { kind: "store", slot: 4, value: 0, ...s },
          { kind: "general-none", id: 1, ...s },
          { kind: "store", slot: 5, value: 1, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 2, slot: 4, ...s },
          { kind: "load", id: 3, slot: 3, ...s },
          { kind: "binary", id: 4, operator: "<", left: 2, right: 3, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 4,
          consequent: 2,
          alternate: 5,
          ...s,
        },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 5, slot: 4, ...s },
          { kind: "constant", id: 6, value: 64, ...s },
          { kind: "binary", id: 7, operator: "===", left: 5, right: 6, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 7,
          consequent: 3,
          alternate: 4,
          ...s,
        },
      },
      // Cold reassignment of slot 0.
      {
        id: 3,
        instructions: [
          { kind: "load", id: 8, slot: 1, ...s },
          { kind: "store", slot: 0, value: 8, ...s },
        ],
        terminator: { kind: "jump", target: 4, ...s },
      },
      {
        id: 4,
        instructions: [
          { kind: "load", id: 9, slot: 0, ...s },
          { kind: "load", id: 10, slot: 2, ...s },
          {
            kind: "property-load",
            id: 11,
            object: 9,
            site: 10,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 5, value: 11, ...s },
          { kind: "load", id: 12, slot: 4, ...s },
          { kind: "constant", id: 13, value: 1, ...s },
          { kind: "binary", id: 14, operator: "+", left: 12, right: 13, ...s },
          { kind: "store", slot: 4, value: 14, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 5,
        instructions: [{ kind: "load", id: 15, slot: 5, ...s }],
        terminator: { kind: "return", value: 15, ...s },
      },
    ],
  };

  const { fn: out, rewritten } = runPass(fn);
  assert.equal(rewritten, 1);
  // Hot block 4 loads cached propSlot; cold reassignment block 3 refreshes it.
  assert.equal(
    out.blocks[4]!.instructions.some((op) => op.kind === "property-load"),
    false,
  );
  assert.equal(
    out.blocks[3]!.instructions.some((op) => op.kind === "property-load"),
    true,
  );
});

test("rejects loops with unconditional invalidating calls and skips non-script functions", () => {
  const unconditional: FunctionIR = {
    id: 0,
    name: "everyIterInvalidates",
    exported: true,
    parameters: [0, 1, 2, 3],
    slots: ["general", "reference", "number", "reference", "number", "general"],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...s },
          { kind: "store", slot: 4, value: 0, ...s },
          { kind: "general-none", id: 1, ...s },
          { kind: "store", slot: 5, value: 1, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 2, slot: 4, ...s },
          { kind: "load", id: 3, slot: 2, ...s },
          { kind: "binary", id: 4, operator: "<", left: 2, right: 3, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 4,
          consequent: 2,
          alternate: 3,
          ...s,
        },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 5, slot: 0, ...s },
          { kind: "load", id: 6, slot: 1, ...s },
          {
            kind: "property-load",
            id: 7,
            object: 5,
            site: 6,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 5, value: 7, ...s },
          { kind: "load", id: 8, slot: 3, ...s },
          { kind: "call", id: 9, target: 1, arguments: [8], ...s },
          { kind: "load", id: 10, slot: 4, ...s },
          { kind: "constant", id: 11, value: 1, ...s },
          { kind: "binary", id: 12, operator: "+", left: 10, right: 11, ...s },
          { kind: "store", slot: 4, value: 12, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 3,
        instructions: [{ kind: "load", id: 13, slot: 5, ...s }],
        terminator: { kind: "return", value: 13, ...s },
      },
    ],
  };

  assert.equal(runPass(unconditional).rewritten, 0);

  // Non-script function (no general/script operations) exits immediately with 0 work.
  const typedFn: FunctionIR = {
    id: 0,
    name: "pureNumeric",
    exported: true,
    parameters: [0],
    slots: ["number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...s }],
        terminator: { kind: "return", value: 0, ...s },
      },
    ],
  };
  const typedOut = runPass(typedFn, []);
  assert.equal(typedOut.visited, 0);
  assert.equal(typedOut.rewritten, 0);
});

test("disambiguates disjoint property-store keys, chains 1-hop cached properties, and refreshes same-key stores", () => {
  // Additional record 8: SiteTable holding 3 immutable PropertySite refs
  // (field 0 = "v", field 1 = "size", field 2 = "c").
  // Record 9: StorePropertySite (shape, slot, transition, epoch, epochs).
  const extRecords: readonly RecordLayout[] = [
    ...records,
    {
      byteLength: 32,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "reference", mutable: false },
        { offset: 24, type: "reference", mutable: false },
      ],
    },
    {
      byteLength: 48,
      fields: [
        { offset: 8, type: "reference", mutable: true },
        { offset: 16, type: "number", mutable: true },
        { offset: 24, type: "optional-reference", mutable: true },
        { offset: 32, type: "number", mutable: true },
        { offset: 40, type: "reference", mutable: true },
      ],
    },
  ];
  const storePropLayout = {
    ...propLayout,
    siteRecord: 9,
  };
  // Synthetic createScriptPropertyCache helper (returns a PropertySite ref).
  const createSiteHelper: FunctionIR = {
    id: 3,
    name: "createScriptPropertyCache",
    exported: false,
    parameters: [0],
    slots: ["string"],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [],
        terminator: { kind: "trap", ...s },
      },
    ],
  };
  // Initializer allocating SiteTable (record 8) from static string-literal keys.
  const initSites: FunctionIR = {
    id: 4,
    name: "initSites",
    exported: false,
    parameters: [],
    slots: [],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "string-literal", id: 0, value: "v", ...s },
          { kind: "call", id: 1, target: 3, arguments: [0], ...s },
          { kind: "string-literal", id: 2, value: "size", ...s },
          { kind: "call", id: 3, target: 3, arguments: [2], ...s },
          { kind: "string-literal", id: 4, value: "c", ...s },
          { kind: "call", id: 5, target: 3, arguments: [4], ...s },
          {
            kind: "record-new",
            id: 6,
            record: 8,
            arguments: [1, 3, 5],
            ...s,
          },
        ],
        terminator: { kind: "return", value: 6, ...s },
      },
    ],
  };
  // Loop reads `obj.v`, chains `v.size`, and performs an unconditional disjoint
  // `property-store` on key `"c"` plus a cold conflicting `property-store` on
  // key `"v"` (which must refresh outer `v` before inner `size`).
  // slots: 0=obj(gen), 1=sites(ref rec8), 2=n(num), 3=i(num), 4=siteV(ref),
  //        5=vVal(gen), 6=siteSize(ref), 7=siteC(ref), 8=out(gen)
  const fn: FunctionIR = {
    id: 0,
    name: "disjointStoreAndChain",
    exported: true,
    parameters: [0, 1, 2],
    slots: [
      "general",
      "reference",
      "number",
      "number",
      "reference",
      "general",
      "reference",
      "reference",
      "general",
    ],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...s },
          { kind: "store", slot: 3, value: 0, ...s },
          { kind: "general-none", id: 1, ...s },
          { kind: "store", slot: 8, value: 1, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 2, slot: 3, ...s },
          { kind: "load", id: 3, slot: 2, ...s },
          { kind: "binary", id: 4, operator: "<", left: 2, right: 3, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 4,
          consequent: 2,
          alternate: 8,
          ...s,
        },
      },
      // Read siteV (record 8, field 0 -> "v")
      {
        id: 2,
        instructions: [{ kind: "load", id: 5, slot: 1, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 5,
          record: 8,
          field: 0,
          slot: 4,
          consequent: 3,
          alternate: 9,
          ...s,
        },
      },
      // Load obj.v -> slot 5, then read siteSize (record 8, field 1 -> "size")
      {
        id: 3,
        instructions: [
          { kind: "load", id: 6, slot: 0, ...s },
          { kind: "load", id: 7, slot: 4, ...s },
          {
            kind: "property-load",
            id: 8,
            object: 6,
            site: 7,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 5, value: 8, ...s },
          { kind: "load", id: 9, slot: 1, ...s },
        ],
        terminator: {
          kind: "record",
          operation: "read",
          object: 9,
          record: 8,
          field: 1,
          slot: 6,
          consequent: 4,
          alternate: 9,
          ...s,
        },
      },
      // Load v.size -> slot 8, then read siteC (record 8, field 2 -> "c")
      {
        id: 4,
        instructions: [
          { kind: "load", id: 10, slot: 5, ...s },
          { kind: "load", id: 11, slot: 6, ...s },
          {
            kind: "property-load",
            id: 12,
            object: 10,
            site: 11,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 8, value: 12, ...s },
          { kind: "load", id: 13, slot: 1, ...s },
        ],
        terminator: {
          kind: "record",
          operation: "read",
          object: 13,
          record: 8,
          field: 2,
          slot: 7,
          consequent: 5,
          alternate: 9,
          ...s,
        },
      },
      // Unconditional disjoint property-store on key "c", then cold branch to store "v".
      {
        id: 5,
        instructions: [
          { kind: "load", id: 14, slot: 0, ...s },
          { kind: "load", id: 15, slot: 7, ...s },
          { kind: "load", id: 16, slot: 8, ...s },
          {
            kind: "property-store",
            id: 17,
            object: 14,
            site: 15,
            value: 16,
            ...storePropLayout,
            ...s,
          },
          { kind: "load", id: 18, slot: 3, ...s },
          { kind: "constant", id: 19, value: 99, ...s },
          {
            kind: "binary",
            id: 20,
            operator: "===",
            left: 18,
            right: 19,
            ...s,
          },
        ],
        terminator: {
          kind: "branch",
          condition: 20,
          consequent: 6,
          alternate: 7,
          ...s,
        },
      },
      // Cold conflicting property-store on key "v".
      {
        id: 6,
        instructions: [
          { kind: "load", id: 21, slot: 0, ...s },
          { kind: "load", id: 22, slot: 4, ...s },
          { kind: "load", id: 23, slot: 8, ...s },
          {
            kind: "property-store",
            id: 24,
            object: 21,
            site: 22,
            value: 23,
            ...storePropLayout,
            ...s,
          },
        ],
        terminator: { kind: "jump", target: 7, ...s },
      },
      {
        id: 7,
        instructions: [
          { kind: "load", id: 25, slot: 3, ...s },
          { kind: "constant", id: 26, value: 1, ...s },
          { kind: "binary", id: 27, operator: "+", left: 25, right: 26, ...s },
          { kind: "store", slot: 3, value: 27, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 8,
        instructions: [{ kind: "load", id: 28, slot: 8, ...s }],
        terminator: { kind: "return", value: 28, ...s },
      },
      {
        id: 9,
        instructions: [],
        terminator: { kind: "trap", ...s },
      },
    ],
  };

  const module: ModuleIR = {
    records: extRecords,
    functions: [
      fn,
      epochWriterHelper,
      pureCollectionHelper,
      createSiteHelper,
      initSites,
    ],
  };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const shared = analyzeModulePropertySites(module, 100000);
  assert.ok(shared !== undefined);
  assert.equal(shared.siteFieldName.get("8:0"), "v");
  assert.equal(shared.siteFieldName.get("8:1"), "size");
  assert.equal(shared.siteFieldName.get("8:2"), "c");

  const result = cacheLoopProperties(fn, module, 100000, undefined, shared);
  assert.ok(result !== undefined);
  assert.equal(result.rewritten, 2);
  const outModule: ModuleIR = {
    records: extRecords,
    functions: [
      result.fn,
      epochWriterHelper,
      pureCollectionHelper,
      createSiteHelper,
      initSites,
    ],
  };
  assert.ok(verify(outModule).ok, JSON.stringify(verify(outModule)));
  // Both hot loads (obj.v in block 3 and v.size in block 4) are hoisted.
  assert.equal(
    result.fn.blocks[3]!.instructions.some((op) => op.kind === "property-load"),
    false,
  );
  assert.equal(
    result.fn.blocks[4]!.instructions.some((op) => op.kind === "property-load"),
    false,
  );
  // Disjoint store on "c" in block 5 triggers NO refresh (stays straight-line).
  assert.equal(
    result.fn.blocks[5]!.instructions.some((op) => op.kind === "property-load"),
    false,
  );
  // Cold store on "v" in block 6 refreshes BOTH "v" and chained "size" (via
  // refresh chain blocks jumped to from block 6).
  assert.notEqual(
    result.fn.blocks[6]!.terminator.kind === "jump" &&
      result.fn.blocks[6]!.terminator.target,
    7,
  );
});

test("forwardDominatingProperties forwards redundant loads across disjoint stores and refreshes on sibling cold misses", () => {
  const extRecords: readonly RecordLayout[] = [
    ...records,
    {
      byteLength: 32,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "reference", mutable: false },
        { offset: 24, type: "reference", mutable: false },
      ],
    },
    {
      byteLength: 48,
      fields: [
        { offset: 8, type: "reference", mutable: true },
        { offset: 16, type: "number", mutable: true },
        { offset: 24, type: "optional-reference", mutable: true },
        { offset: 32, type: "number", mutable: true },
        { offset: 40, type: "reference", mutable: true },
      ],
    },
  ];
  const storePropLayout = { ...propLayout, siteRecord: 9 };
  const createSiteHelper: FunctionIR = {
    id: 3,
    name: "createScriptPropertyCache",
    exported: false,
    parameters: [0],
    slots: ["string"],
    returnType: "reference",
    entry: 0,
    blocks: [{ id: 0, instructions: [], terminator: { kind: "trap", ...s } }],
  };
  const initSites: FunctionIR = {
    id: 4,
    name: "initSites",
    exported: false,
    parameters: [],
    slots: [],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "string-literal", id: 0, value: "a", ...s },
          { kind: "call", id: 1, target: 3, arguments: [0], ...s },
          { kind: "string-literal", id: 2, value: "b", ...s },
          { kind: "call", id: 3, target: 3, arguments: [2], ...s },
          { kind: "string-literal", id: 4, value: "c", ...s },
          { kind: "call", id: 5, target: 3, arguments: [4], ...s },
          {
            kind: "record-new",
            id: 6,
            record: 8,
            arguments: [1, 3, 5],
            ...s,
          },
        ],
        terminator: { kind: "return", value: 6, ...s },
      },
    ],
  };
  // Control flow:
  //   block 0: read siteA (slot 2), siteB (slot 3), siteC (slot 4) via record reads -> block 3
  //   block 3: dominating property-load obj.a (with cold miss block 4 -> block 5)
  //   block 5: disjoint property-store obj.c = val, then sibling property-load obj.b
  //            (with cold miss block 6 calling effectful getter -> block 7)
  //   block 7: dominated redundant property-load obj.a (must forward from probeSlot,
  //            while block 6 refreshes probeSlot!), then conflicting property-store obj.a
  //            followed by another property-load obj.a (must NOT forward).
  // slots: 0=obj(gen), 1=sites(ref rec8), 2=siteA(ref), 3=siteB(ref), 4=siteC(ref),
  //        5=val(gen), 6=a1(gen), 7=b1(gen), 8=a2(gen), 9=a3(gen), 10=epoch(ref rec2)
  const fn: FunctionIR = {
    id: 0,
    name: "dominatingForward",
    exported: true,
    parameters: [0, 1, 5, 10],
    slots: [
      "general",
      "reference",
      "reference",
      "reference",
      "reference",
      "general",
      "general",
      "general",
      "general",
      "general",
      "reference",
    ],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 1, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 0,
          record: 8,
          field: 0,
          slot: 2,
          consequent: 1,
          alternate: 8,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "load", id: 1, slot: 1, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 1,
          record: 8,
          field: 1,
          slot: 3,
          consequent: 2,
          alternate: 8,
          ...s,
        },
      },
      {
        id: 2,
        instructions: [{ kind: "load", id: 2, slot: 1, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 2,
          record: 8,
          field: 2,
          slot: 4,
          consequent: 3,
          alternate: 8,
          ...s,
        },
      },
      // Dominating load of obj.a
      {
        id: 3,
        instructions: [
          { kind: "load", id: 3, slot: 0, ...s },
          { kind: "load", id: 4, slot: 2, ...s },
          {
            kind: "property-load",
            id: 5,
            object: 3,
            site: 4,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 6, value: 5, ...s },
          { kind: "general-is", id: 6, value: 5, type: "absent", ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 6,
          consequent: 4,
          alternate: 5,
          ...s,
        },
      },
      // Cold miss for dominating obj.a
      {
        id: 4,
        instructions: [
          { kind: "load", id: 7, slot: 10, ...s },
          { kind: "call", id: 8, target: 1, arguments: [7], ...s },
          { kind: "load", id: 9, slot: 5, ...s },
          { kind: "store", slot: 6, value: 9, ...s },
        ],
        terminator: { kind: "jump", target: 5, ...s },
      },
      // Disjoint property-store on "c" + sibling property-load on "b"
      {
        id: 5,
        instructions: [
          { kind: "load", id: 10, slot: 0, ...s },
          { kind: "load", id: 11, slot: 4, ...s },
          { kind: "load", id: 12, slot: 5, ...s },
          {
            kind: "property-store",
            id: 13,
            object: 10,
            site: 11,
            value: 12,
            ...storePropLayout,
            ...s,
          },
          { kind: "load", id: 14, slot: 0, ...s },
          { kind: "load", id: 15, slot: 3, ...s },
          {
            kind: "property-load",
            id: 16,
            object: 14,
            site: 15,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 7, value: 16, ...s },
          { kind: "general-is", id: 17, value: 16, type: "absent", ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 17,
          consequent: 6,
          alternate: 7,
          ...s,
        },
      },
      // Cold miss for sibling obj.b (calls effectful getter!)
      {
        id: 6,
        instructions: [
          { kind: "load", id: 18, slot: 10, ...s },
          { kind: "call", id: 19, target: 1, arguments: [18], ...s },
          { kind: "load", id: 20, slot: 5, ...s },
          { kind: "store", slot: 7, value: 20, ...s },
        ],
        terminator: { kind: "jump", target: 7, ...s },
      },
      // Redundant load of obj.a (should forward), then conflicting store to "a",
      // then post-store load of obj.a (must NOT forward).
      {
        id: 7,
        instructions: [
          { kind: "load", id: 21, slot: 0, ...s },
          { kind: "load", id: 22, slot: 2, ...s },
          {
            kind: "property-load",
            id: 23,
            object: 21,
            site: 22,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 8, value: 23, ...s },
          { kind: "load", id: 24, slot: 0, ...s },
          { kind: "load", id: 25, slot: 2, ...s },
          { kind: "load", id: 26, slot: 5, ...s },
          {
            kind: "property-store",
            id: 27,
            object: 24,
            site: 25,
            value: 26,
            ...storePropLayout,
            ...s,
          },
          { kind: "load", id: 28, slot: 0, ...s },
          { kind: "load", id: 29, slot: 2, ...s },
          {
            kind: "property-load",
            id: 30,
            object: 28,
            site: 29,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 9, value: 30, ...s },
        ],
        terminator: { kind: "return", value: 30, ...s },
      },
      { id: 8, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };

  const module: ModuleIR = {
    records: extRecords,
    functions: [
      fn,
      epochWriterHelper,
      pureCollectionHelper,
      createSiteHelper,
      initSites,
    ],
  };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const shared = analyzeModulePropertySites(module, 100000);
  assert.ok(shared !== undefined);
  const result = forwardDominatingProperties(
    fn,
    module,
    100000,
    undefined,
    shared,
  );
  assert.ok(result !== undefined);
  assert.equal(result.rewritten, 1);
  const outModule: ModuleIR = {
    records: extRecords,
    functions: [
      result.fn,
      epochWriterHelper,
      pureCollectionHelper,
      createSiteHelper,
      initSites,
    ],
  };
  assert.ok(verify(outModule).ok, JSON.stringify(verify(outModule)));
  // Block 7 keeps ONLY the post-conflicting-store property-load (id 30), not id 23.
  const block7Loads = result.fn.blocks[7]!.instructions.filter(
    (op) => op.kind === "property-load",
  );
  assert.equal(block7Loads.length, 1);
  assert.equal(block7Loads[0]!.id, 30);
  // Cold sibling miss block 6 refreshes probeSlot via a pure property-load.
  assert.equal(
    result.fn.blocks[6]!.instructions.some((op) => op.kind === "property-load"),
    true,
  );
});

test("analyzeModulePropertySites resolves 2-level chunked $pc provenance and shape-based mangled factories", () => {
  // Record 8 = 2-slot $pc chunk (reused for two distinct chunks with colliding leaf fields!)
  // Record 9 = closure environment holding chunk0 at field 0 and chunk1 at field 1.
  // Record 10 = inherited 1-entry PropertySite (shape, slot, general value, epoch, epochs, stringShape).
  const chunkRecords: readonly RecordLayout[] = [
    ...records,
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "reference", mutable: false },
      ],
    },
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "reference", mutable: false },
      ],
    },
    {
      byteLength: 64,
      fields: [
        { offset: 8, type: "reference", mutable: true },
        { offset: 16, type: "number", mutable: true },
        { offset: 24, type: "general", mutable: true },
        { offset: 40, type: "number", mutable: true },
        { offset: 48, type: "reference", mutable: true },
        { offset: 56, type: "reference", mutable: true },
      ],
    },
  ];
  const inhPropLayout = {
    ...propLayout,
    siteRecord: 10,
    inherited: true,
  };
  // Mangled factory name (not matching "createScriptPropertyCache"): detected by shape
  // (param 0 is optional-string, constructs record 1 = PropertySite).
  const mangledFactory: FunctionIR = {
    id: 1,
    name: "@44:value:23$906$direct",
    exported: false,
    parameters: [0, 1],
    slots: ["optional-string", "reference"],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 1, ...s },
          { kind: "constant", id: 1, value: 0, ...s },
          { kind: "constant", id: 2, value: 0, ...s },
          {
            kind: "record-new",
            id: 3,
            record: 1,
            arguments: [0, 1, 2, 0, 0],
            ...s,
          },
        ],
        terminator: { kind: "return", value: 3, ...s },
      },
    ],
  };
  // Builds chunk0 = { "alpha", "beta" } and chunk1 = { "gamma", "delta" }
  // using the SAME RecordLayout 8, then stores both chunks into env RecordLayout 9.
  const initChunks: FunctionIR = {
    id: 2,
    name: "initChunkedSites",
    exported: false,
    parameters: [0],
    slots: ["reference"],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 15, slot: 0, ...s },
          { kind: "string-literal", id: 0, value: "alpha", ...s },
          { kind: "string-wrap", id: 1, value: 0, ...s },
          { kind: "call", id: 2, target: 1, arguments: [1, 15], ...s },
          { kind: "string-literal", id: 3, value: "beta", ...s },
          { kind: "string-wrap", id: 4, value: 3, ...s },
          { kind: "call", id: 5, target: 1, arguments: [4, 15], ...s },
          { kind: "record-new", id: 6, record: 8, arguments: [2, 5], ...s },
          { kind: "string-literal", id: 7, value: "gamma", ...s },
          { kind: "string-wrap", id: 8, value: 7, ...s },
          { kind: "call", id: 9, target: 1, arguments: [8, 15], ...s },
          { kind: "string-literal", id: 10, value: "delta", ...s },
          { kind: "string-wrap", id: 11, value: 10, ...s },
          { kind: "call", id: 12, target: 1, arguments: [11, 15], ...s },
          { kind: "record-new", id: 13, record: 8, arguments: [9, 12], ...s },
          { kind: "record-new", id: 14, record: 9, arguments: [6, 13], ...s },
        ],
        terminator: { kind: "return", value: 14, ...s },
      },
    ],
  };
  // Consumer reads chunk0.0 ("alpha") and chunk1.0 ("gamma") via a single reused
  // temp slot (slot 3), probes own "alpha" then inherited "alpha" (must NOT forward
  // own -> inherited!), probes "gamma" (different key!), then probes own "alpha" via
  // copy-aliased slot 4 (MUST forward!).
  // slots: 0=obj(gen), 1=env(ref rec9), 2=chunk(ref rec8), 3=siteTmp(ref),
  //        4=aliasObj(gen), 5=out1(gen), 6=out2(gen), 7=out3(gen)
  const consumer: FunctionIR = {
    id: 0,
    name: "chunkedConsumer",
    exported: true,
    parameters: [0, 1],
    slots: [
      "general",
      "reference",
      "reference",
      "reference",
      "general",
      "general",
      "general",
      "general",
    ],
    returnType: "general",
    entry: 0,
    blocks: [
      // b0: aliasObj = obj; chunk = env.0 (chunk0) -> b1
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...s },
          { kind: "store", slot: 4, value: 0, ...s },
          { kind: "load", id: 1, slot: 1, ...s },
        ],
        terminator: {
          kind: "record",
          operation: "read",
          object: 1,
          record: 9,
          field: 0,
          slot: 2,
          consequent: 1,
          alternate: 7,
          ...s,
        },
      },
      // b1: siteTmp = chunk0.0 ("alpha") -> b2
      {
        id: 1,
        instructions: [{ kind: "load", id: 2, slot: 2, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 2,
          record: 8,
          field: 0,
          slot: 3,
          consequent: 2,
          alternate: 7,
          ...s,
        },
      },
      // b2: own load obj.alpha (id 5), inherited load obj.alpha (id 8), chunk = env.1 -> b3
      {
        id: 2,
        instructions: [
          { kind: "load", id: 3, slot: 0, ...s },
          { kind: "load", id: 4, slot: 3, ...s },
          {
            kind: "property-load",
            id: 5,
            object: 3,
            site: 4,
            ...propLayout,
            inherited: false,
            ...s,
          },
          { kind: "store", slot: 5, value: 5, ...s },
          { kind: "load", id: 6, slot: 0, ...s },
          { kind: "load", id: 7, slot: 3, ...s },
          {
            kind: "property-load",
            id: 8,
            object: 6,
            site: 7,
            ...inhPropLayout,
            ...s,
          },
          { kind: "store", slot: 6, value: 8, ...s },
          { kind: "load", id: 9, slot: 1, ...s },
        ],
        terminator: {
          kind: "record",
          operation: "read",
          object: 9,
          record: 9,
          field: 1,
          slot: 2,
          consequent: 3,
          alternate: 7,
          ...s,
        },
      },
      // b3: siteTmp = chunk1.0 ("gamma") -> b4
      {
        id: 3,
        instructions: [{ kind: "load", id: 10, slot: 2, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 10,
          record: 8,
          field: 0,
          slot: 3,
          consequent: 4,
          alternate: 7,
          ...s,
        },
      },
      // b4: own load obj.gamma (id 13), chunk = env.0 -> b5
      {
        id: 4,
        instructions: [
          { kind: "load", id: 11, slot: 0, ...s },
          { kind: "load", id: 12, slot: 3, ...s },
          {
            kind: "property-load",
            id: 13,
            object: 11,
            site: 12,
            ...propLayout,
            inherited: false,
            ...s,
          },
          { kind: "load", id: 14, slot: 1, ...s },
        ],
        terminator: {
          kind: "record",
          operation: "read",
          object: 14,
          record: 9,
          field: 0,
          slot: 2,
          consequent: 5,
          alternate: 7,
          ...s,
        },
      },
      // b5: siteTmp = chunk0.0 ("alpha") -> b6
      {
        id: 5,
        instructions: [{ kind: "load", id: 15, slot: 2, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 15,
          record: 8,
          field: 0,
          slot: 3,
          consequent: 6,
          alternate: 7,
          ...s,
        },
      },
      // b6: redundant own load aliasObj.alpha (id 18) -> must forward!
      {
        id: 6,
        instructions: [
          { kind: "load", id: 16, slot: 4, ...s },
          { kind: "load", id: 17, slot: 3, ...s },
          {
            kind: "property-load",
            id: 18,
            object: 16,
            site: 17,
            ...propLayout,
            inherited: false,
            ...s,
          },
          { kind: "store", slot: 7, value: 18, ...s },
        ],
        terminator: { kind: "return", value: 18, ...s },
      },
      { id: 7, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };

  const module: ModuleIR = {
    records: chunkRecords,
    functions: [consumer, mangledFactory, initChunks],
  };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const shared = analyzeModulePropertySites(module, 100000);
  assert.ok(shared !== undefined);
  // Colliding leaf keys `8:0` and `8:1` must be eliminated, while 2-level keys survive.
  assert.equal(shared.siteFieldName.get("8:0"), undefined);
  assert.equal(shared.siteFieldName.get("8:1"), undefined);
  assert.equal(shared.siteFieldName.get("9:0->8:0"), "alpha");
  assert.equal(shared.siteFieldName.get("9:0->8:1"), "beta");
  assert.equal(shared.siteFieldName.get("9:1->8:0"), "gamma");
  assert.equal(shared.siteFieldName.get("9:1->8:1"), "delta");

  const result = forwardDominatingProperties(
    consumer,
    module,
    100000,
    undefined,
    shared,
  );
  assert.ok(result !== undefined);
  // Only id 18 (redundant own load of aliasObj.alpha in b6) forwards; id 8 (inherited)
  // and id 13 (gamma) must both remain intact.
  assert.equal(result.rewritten, 1);
  const outModule: ModuleIR = {
    records: chunkRecords,
    functions: [result.fn, mangledFactory, initChunks],
  };
  assert.ok(verify(outModule).ok, JSON.stringify(verify(outModule)));
  assert.equal(
    result.fn.blocks[2]!.instructions.filter(
      (op) => op.kind === "property-load",
    ).length,
    2,
  );
  assert.equal(
    result.fn.blocks[4]!.instructions.filter(
      (op) => op.kind === "property-load",
    ).length,
    1,
  );
  assert.equal(
    result.fn.blocks[6]!.instructions.filter(
      (op) => op.kind === "property-load",
    ).length,
    0,
  );
});

test("forwardDominatingProperties forwards dominating global-cell probes and refreshes after cold miss", () => {
  const gcRecords: readonly RecordLayout[] = [
    ...records,
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "reference", mutable: false },
      ],
    },
  ];
  // Helper that mutates Global.lexicalEpoch (record 4 field 0) to invalidate global-cell.
  const globalInvalidator: FunctionIR = {
    id: 1,
    name: "bumpLexicalEpoch",
    exported: false,
    parameters: [0],
    slots: ["reference", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...s },
          { kind: "constant", id: 1, value: 1, ...s },
          { kind: "store", slot: 1, value: 1, ...s },
        ],
        terminator: {
          kind: "record",
          operation: "write",
          object: 0,
          record: 4,
          field: 0,
          slot: 1,
          consequent: 1,
          alternate: 2,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "constant", id: 2, value: 0, ...s }],
        terminator: { kind: "return", value: 2, ...s },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };
  // slots: 0=scope(ref), 1=gcHolder(ref rec8), 2=globalRef(ref rec4),
  //        3=cache0(ref), 4=cache1(ref), 5=c1(opt-ref), 6=c2(opt-ref), 7=c3(opt-ref),
  //        8=obj(general)
  const fn: FunctionIR = {
    id: 0,
    name: "dominatingGlobalCell",
    exported: true,
    parameters: [0, 1, 2, 8],
    slots: [
      "reference",
      "reference",
      "reference",
      "reference",
      "reference",
      "optional-reference",
      "optional-reference",
      "optional-reference",
      "general",
    ],
    returnType: "optional-reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 1, ...s },
          { kind: "load", id: 16, slot: 8, ...s },
          {
            kind: "property-load",
            id: 17,
            object: 16,
            site: 0,
            ...propLayout,
            siteRecord: 1,
            ...s,
          },
        ],
        terminator: {
          kind: "record",
          operation: "read",
          object: 0,
          record: 8,
          field: 0,
          slot: 3,
          consequent: 1,
          alternate: 5,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "load", id: 1, slot: 1, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 1,
          record: 8,
          field: 1,
          slot: 4,
          consequent: 2,
          alternate: 5,
          ...s,
        },
      },
      {
        id: 2,
        instructions: [
          // First global-cell lookup for cache0
          { kind: "load", id: 3, slot: 0, ...s },
          { kind: "load", id: 4, slot: 3, ...s },
          {
            kind: "global-cell",
            id: 5,
            scope: 3,
            cache: 4,
            ...globalLayout,
            ...s,
          },
          { kind: "store", slot: 5, value: 5, ...s },
          // Sibling global-cell lookup for cache1 with a cold miss branch
          { kind: "load", id: 6, slot: 0, ...s },
          { kind: "load", id: 7, slot: 4, ...s },
          {
            kind: "global-cell",
            id: 8,
            scope: 6,
            cache: 7,
            ...globalLayout,
            ...s,
          },
          { kind: "store", slot: 6, value: 8, ...s },
          { kind: "reference-none", id: 9, ...s },
          { kind: "binary", id: 10, operator: "===", left: 8, right: 9, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 10,
          consequent: 3,
          alternate: 4,
          ...s,
        },
      },
      // Cold miss for cache1: calls epochWriterHelper (invalidating!)
      {
        id: 3,
        instructions: [
          { kind: "load", id: 11, slot: 2, ...s },
          { kind: "call", id: 12, target: 1, arguments: [11], ...s },
        ],
        terminator: { kind: "jump", target: 4, ...s },
      },
      // Second global-cell lookup for cache0: must forward from probeSlot while block 3 refreshes it.
      {
        id: 4,
        instructions: [
          { kind: "load", id: 13, slot: 0, ...s },
          { kind: "load", id: 14, slot: 3, ...s },
          {
            kind: "global-cell",
            id: 15,
            scope: 13,
            cache: 14,
            ...globalLayout,
            ...s,
          },
          { kind: "store", slot: 7, value: 15, ...s },
        ],
        terminator: { kind: "return", value: 15, ...s },
      },
      { id: 5, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };

  const module: ModuleIR = {
    records: gcRecords,
    functions: [fn, globalInvalidator],
  };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const shared = analyzeModulePropertySites(module, 100000);
  assert.ok(shared !== undefined);
  const result = forwardDominatingProperties(
    fn,
    module,
    100000,
    undefined,
    shared,
  );
  assert.ok(result !== undefined);
  assert.equal(result.rewritten, 1);
  const outModule: ModuleIR = {
    records: gcRecords,
    functions: [result.fn, globalInvalidator],
  };
  assert.ok(verify(outModule).ok, JSON.stringify(verify(outModule)));
  // Block 4 should no longer execute global-cell; cold miss block 3 refreshes it.
  assert.equal(
    result.fn.blocks[4]!.instructions.some((op) => op.kind === "global-cell"),
    false,
  );
  assert.equal(
    result.fn.blocks[3]!.instructions.some((op) => op.kind === "global-cell"),
    true,
  );
});

test("cacheLoopProperties uses a single dirty-flag latch refresh when a loop has >12 cold invalidation sites", () => {
  // Build a script-entry loop that reads a loop-invariant global-cell and has
  // 14 cold invalidating branches before the backedge: dirty-flag latch mode
  // must emit 1 preheader probe + 1 shared latch refresh (2 total global-cells)
  // rather than duplicating the probe into all 14 cold branches.
  const invalidator: FunctionIR = {
    id: 1,
    name: "invalidateGlobal",
    exported: false,
    parameters: [0],
    slots: ["reference", "number"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...s },
          { kind: "constant", id: 1, value: 9, ...s },
          { kind: "store", slot: 1, value: 1, ...s },
        ],
        terminator: {
          kind: "record",
          object: 0,
          record: 4,
          field: 0,
          operation: "write",
          slot: 1,
          consequent: 1,
          alternate: 1,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...s },
      },
    ],
  };

  // Slots: 0=scope, 1=cache, 2=epoch, 3=counter, 4=flag, 5=cellOut
  const blocks: FunctionIR["blocks"][number][] = [];
  let nextId = 0;
  // b0: preheader -> b1 (header); includes a property-load so hasScriptOperations holds.
  const b0Gen = nextId++;
  const b0Site = nextId++;
  const b0Prop = nextId++;
  const b0Zero = nextId++;
  blocks.push({
    id: 0,
    instructions: [
      { kind: "general-none", id: b0Gen, ...s },
      { kind: "load", id: b0Site, slot: 7, ...s },
      {
        kind: "property-load",
        id: b0Prop,
        object: b0Gen,
        site: b0Site,
        ...propLayout,
        ...s,
      },
      { kind: "store", slot: 6, value: b0Prop, ...s },
      { kind: "constant", id: b0Zero, value: 0, ...s },
      { kind: "store", slot: 3, value: b0Zero, ...s },
    ],
    terminator: { kind: "jump", target: 1, ...s },
  });
  // b1: loop header (if counter < 10 -> b2 else -> exit block 32)
  const latchId = 31;
  const exitId = 32;
  const loadC = nextId++;
  const ten = nextId++;
  const cmp = nextId++;
  blocks.push({
    id: 1,
    instructions: [
      { kind: "load", id: loadC, slot: 3, ...s },
      { kind: "constant", id: ten, value: 10, ...s },
      { kind: "binary", id: cmp, operator: "<", left: loadC, right: ten, ...s },
    ],
    terminator: {
      kind: "branch",
      condition: cmp,
      consequent: 2,
      alternate: exitId,
      ...s,
    },
  });
  // b2: loop-invariant global-cell lookup -> b3
  const lScope = nextId++;
  const lCache = nextId++;
  const gc = nextId++;
  blocks.push({
    id: 2,
    instructions: [
      { kind: "load", id: lScope, slot: 0, ...s },
      { kind: "load", id: lCache, slot: 1, ...s },
      {
        kind: "global-cell",
        id: gc,
        scope: lScope,
        cache: lCache,
        ...globalLayout,
        ...s,
      },
      { kind: "store", slot: 5, value: gc, ...s },
    ],
    terminator: { kind: "jump", target: 3, ...s },
  });
  // 14 sequential cold invalidation branches:
  // test block (3 + 2*k): if (flag) -> call block (4 + 2*k) else -> next (5 + 2*k)
  // For k = 0..13: blocks 3..30; k = 13 merges to latch block 31 -> header 1.
  for (let k = 0; k < 14; k++) {
    const testId = 3 + k * 2;
    const coldId = 4 + k * 2;
    const nextTarget = k === 13 ? latchId : 5 + k * 2;
    const lFlag = nextId++;
    blocks.push({
      id: testId,
      instructions: [{ kind: "load", id: lFlag, slot: 4, ...s }],
      terminator: {
        kind: "branch",
        condition: lFlag,
        consequent: coldId,
        alternate: nextTarget,
        ...s,
      },
    });
    const lEpoch = nextId++;
    blocks.push({
      id: coldId,
      instructions: [
        { kind: "load", id: lEpoch, slot: 2, ...s },
        { kind: "call", id: undefined, target: 1, arguments: [lEpoch], ...s },
      ],
      terminator: { kind: "jump", target: nextTarget, ...s },
    });
  }
  // b31: latch (counter = counter + 1 -> b1)
  const lCur = nextId++;
  const one = nextId++;
  const inc = nextId++;
  blocks.push({
    id: latchId,
    instructions: [
      { kind: "load", id: lCur, slot: 3, ...s },
      { kind: "constant", id: one, value: 1, ...s },
      { kind: "binary", id: inc, operator: "+", left: lCur, right: one, ...s },
      { kind: "store", slot: 3, value: inc, ...s },
    ],
    terminator: { kind: "jump", target: 1, ...s },
  });
  // b32: exit
  const retVal = nextId++;
  blocks.push({
    id: exitId,
    instructions: [{ kind: "load", id: retVal, slot: 3, ...s }],
    terminator: { kind: "return", value: retVal, ...s },
  });

  const fn: FunctionIR = {
    id: 0,
    name: "dirty_latch_loop",
    exported: true,
    parameters: [0, 1, 2, 4, 7],
    slots: [
      "reference",
      "reference",
      "reference",
      "number",
      "boolean",
      "optional-reference",
      "general",
      "reference",
    ],
    returnType: "number",
    entry: 0,
    blocks,
  };
  const module: ModuleIR = { records, functions: [fn, invalidator] };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const shared = analyzeModulePropertySites(module, 100000);
  assert.ok(shared !== undefined);
  const remarks: string[] = [];
  const result = cacheLoopProperties(
    fn,
    module,
    100000,
    (r) => remarks.push(r.outcome + ":" + r.message),
    shared,
  );
  assert.ok(result !== undefined);
  assert.ok(result.rewritten >= 1, remarks.join("; "));
  const outModule: ModuleIR = { records, functions: [result.fn, invalidator] };
  assert.ok(verify(outModule).ok, JSON.stringify(verify(outModule)));
  // With dirty-flag loop-latch refresh, preheader and latch emit 2 global-cells
  // total (1 preheader probe + 1 shared latch refresh instead of 1 + 14 = 15)
  // and block count stays compact.
  let globalCells = 0;
  for (const blk of result.fn.blocks) {
    if (blk === undefined) continue;
    for (const op of blk.instructions) {
      if (op?.kind === "global-cell") globalCells++;
    }
  }
  assert.equal(globalCells, 2);
  assert.ok(result.fn.blocks.length <= fn.blocks.length + 6);
});

test("analyzeModulePropertySites resolves indirect createScriptPropertyCache calls through immutable module records", () => {
  // Simulates `closedRecords = false` (dynamic-eval host): factory closure is
  // stored via `function-new` into an immutable module-export record (rec 8),
  // copied to a script env record (rec 9), and invoked via `call-indirect` to
  // populate `$pc` table (rec 10).
  const indirectRecords: readonly RecordLayout[] = [
    ...records,
    // rec 8: module export record holding factory closure at field 0
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "reference", mutable: false }],
    },
    // rec 9: script env record holding copied factory closure at field 0
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "reference", mutable: false }],
    },
    // rec 10: $pc table holding two ScriptPropertyCache sites
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "reference", mutable: false },
      ],
    },
    // rec 11: empty closure env for factory
    { byteLength: 8, fields: [] },
  ];
  const mangledFactory: FunctionIR = {
    id: 0,
    name: "@44:value:24$906",
    exported: false,
    parameters: [0, 1],
    slots: ["optional-string", "reference"],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 1, ...s },
          { kind: "constant", id: 1, value: 0, ...s },
          { kind: "constant", id: 2, value: 0, ...s },
          {
            kind: "record-new",
            id: 3,
            record: 1,
            arguments: [0, 1, 2, 0, 0],
            ...s,
          },
        ],
        terminator: { kind: "return", value: 3, ...s },
      },
    ],
  };
  const initExports: FunctionIR = {
    id: 1,
    name: "initExports",
    exported: false,
    parameters: [],
    slots: ["reference"],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "function-new", id: 1, target: 0, ...s },
          { kind: "store", slot: 0, value: 1, ...s },
          { kind: "load", id: 2, slot: 0, ...s },
          { kind: "record-new", id: 3, record: 8, arguments: [2], ...s },
        ],
        terminator: { kind: "return", value: 3, ...s },
      },
    ],
  };
  const buildScriptEnv: FunctionIR = {
    id: 2,
    name: "buildScriptEnv",
    exported: false,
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
          operation: "read",
          object: 0,
          record: 8,
          field: 0,
          slot: 1,
          consequent: 1,
          alternate: 2,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 1, slot: 1, ...s },
          { kind: "record-new", id: 2, record: 9, arguments: [1], ...s },
        ],
        terminator: { kind: "return", value: 2, ...s },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };
  const initSitesIndirect: FunctionIR = {
    id: 3,
    name: "initSitesIndirect",
    exported: false,
    parameters: [0],
    slots: ["reference", "reference", "reference", "reference"],
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 0,
          record: 9,
          field: 0,
          slot: 1,
          consequent: 1,
          alternate: 2,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [
          { kind: "string-literal", id: 1, value: "strength", ...s },
          { kind: "string-wrap", id: 2, value: 1, ...s },
          { kind: "load", id: 3, slot: 1, ...s },
          { kind: "load", id: 12, slot: 0, ...s },
          {
            kind: "call-indirect",
            id: 4,
            target: 0,
            callee: 3,
            arguments: [2, 12],
            ...s,
          },
          { kind: "store", slot: 2, value: 4, ...s },
          { kind: "string-literal", id: 5, value: "direction", ...s },
          { kind: "string-wrap", id: 6, value: 5, ...s },
          { kind: "load", id: 7, slot: 1, ...s },
          { kind: "load", id: 13, slot: 0, ...s },
          {
            kind: "call-indirect",
            id: 8,
            target: 0,
            callee: 7,
            arguments: [6, 13],
            ...s,
          },
          { kind: "store", slot: 3, value: 8, ...s },
          { kind: "load", id: 9, slot: 2, ...s },
          { kind: "load", id: 10, slot: 3, ...s },
          { kind: "record-new", id: 11, record: 10, arguments: [9, 10], ...s },
        ],
        terminator: { kind: "return", value: 11, ...s },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };
  // Consumer with one property-load so `hasScriptOperations` and `siteRecords` detect record 1.
  const consumer: FunctionIR = {
    id: 4,
    name: "consumer",
    exported: true,
    parameters: [0, 1],
    slots: ["general", "reference", "reference"],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 1, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 0,
          record: 10,
          field: 0,
          slot: 2,
          consequent: 1,
          alternate: 2,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 1, slot: 0, ...s },
          { kind: "load", id: 2, slot: 2, ...s },
          {
            kind: "property-load",
            id: 3,
            object: 1,
            site: 2,
            ...propLayout,
            ...s,
          },
        ],
        terminator: { kind: "return", value: 3, ...s },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };
  const module: ModuleIR = {
    records: indirectRecords,
    functions: [
      mangledFactory,
      initExports,
      buildScriptEnv,
      initSitesIndirect,
      consumer,
    ],
  };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const shared = analyzeModulePropertySites(module, 100000);
  assert.ok(shared !== undefined);
  assert.equal(shared.siteFieldName.get("10:0"), "strength");
  assert.equal(shared.siteFieldName.get("10:1"), "direction");

  // Negative check: if any function mutates record 8 field 0, the indirect
  // factory field is disqualified and siteFieldName stays empty.
  const mutableRecords: readonly RecordLayout[] = indirectRecords.map((r, i) =>
    i === 8
      ? {
          byteLength: 16,
          fields: [{ offset: 8, type: "reference", mutable: true }],
        }
      : r,
  );
  const mutator: FunctionIR = {
    id: 5,
    name: "mutateExport",
    exported: false,
    parameters: [0, 1],
    slots: ["reference", "reference"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...s }],
        terminator: {
          kind: "record",
          operation: "write",
          object: 0,
          record: 8,
          field: 0,
          slot: 1,
          consequent: 1,
          alternate: 2,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "constant", id: 1, value: 0, ...s }],
        terminator: { kind: "return", value: 1, ...s },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };
  const mutatedModule: ModuleIR = {
    records: mutableRecords,
    functions: [
      mangledFactory,
      initExports,
      buildScriptEnv,
      initSitesIndirect,
      consumer,
      mutator,
    ],
  };
  assert.ok(verify(mutatedModule).ok, JSON.stringify(verify(mutatedModule)));
  const mutatedShared = analyzeModulePropertySites(mutatedModule, 100000);
  assert.ok(mutatedShared !== undefined);
  assert.equal(mutatedShared.siteFieldName.get("10:0"), undefined);
  assert.equal(mutatedShared.siteFieldName.get("10:1"), undefined);
});

test("cacheLoopProperties resolves dominating receiver slot copies and chains 1-hop properties across pure multi-pred diamonds", () => {
  // Mirrors `Plan.prototype.execute`:
  //   slot 0 (`this`) is loop-invariant, copied inside loop to slot 5 (`$it`).
  //   `this.v` -> slot 6, followed by a 2-pred pure diamond (like `isOrdinaryObject`),
  //   followed by `this.v.elms` -> slot 7. Both loads must hoist.
  const fn: FunctionIR = {
    id: 0,
    name: "receiverCopyAndDiamondChain",
    exported: true,
    // 0:this(general), 1:siteV(ref), 2:siteElms(ref), 3:flag(boolean),
    // 4:i(number), 5:thisCopy(general), 6:v(general), 7:elms(general)
    parameters: [0, 1, 2, 3],
    slots: [
      "general",
      "reference",
      "reference",
      "boolean",
      "number",
      "general",
      "general",
      "general",
    ],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...s },
          { kind: "store", slot: 4, value: 0, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 1, slot: 4, ...s },
          { kind: "constant", id: 2, value: 10, ...s },
          { kind: "binary", id: 3, operator: "<", left: 1, right: 2, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 3,
          consequent: 2,
          alternate: 6,
          ...s,
        },
      },
      {
        id: 2,
        instructions: [
          // Hot-path loop copy `thisCopy = this`
          { kind: "load", id: 4, slot: 0, ...s },
          { kind: "store", slot: 5, value: 4, ...s },
          { kind: "load", id: 5, slot: 5, ...s },
          { kind: "load", id: 6, slot: 1, ...s },
          {
            kind: "property-load",
            id: 7,
            object: 5,
            site: 6,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 6, value: 7, ...s },
          { kind: "load", id: 8, slot: 3, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 8,
          consequent: 3,
          alternate: 4,
          ...s,
        },
      },
      // Pure 2-predecessor diamond (no invalidating ops, no writes to slot 6)
      {
        id: 3,
        instructions: [],
        terminator: { kind: "jump", target: 5, ...s },
      },
      {
        id: 4,
        instructions: [],
        terminator: { kind: "jump", target: 5, ...s },
      },
      {
        id: 5,
        instructions: [
          { kind: "load", id: 9, slot: 6, ...s },
          { kind: "load", id: 10, slot: 2, ...s },
          {
            kind: "property-load",
            id: 11,
            object: 9,
            site: 10,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 7, value: 11, ...s },
          { kind: "load", id: 12, slot: 4, ...s },
          { kind: "constant", id: 13, value: 1, ...s },
          { kind: "binary", id: 14, operator: "+", left: 12, right: 13, ...s },
          { kind: "store", slot: 4, value: 14, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 6,
        instructions: [{ kind: "load", id: 15, slot: 0, ...s }],
        terminator: { kind: "return", value: 15, ...s },
      },
    ],
  };
  const module: ModuleIR = { records, functions: [fn] };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const result = cacheLoopProperties(fn, module, 100000);
  assert.ok(result !== undefined);
  assert.equal(result.rewritten, 2);
  assert.ok(
    verify({ records, functions: [result.fn] }).ok,
    JSON.stringify(verify({ records, functions: [result.fn] })),
  );
  // Both in-loop property-loads in b2 and b5 were rewritten to loads.
  assert.equal(
    result.fn.blocks[2]!.instructions.some((op) => op.kind === "property-load"),
    false,
  );
  assert.equal(
    result.fn.blocks[5]!.instructions.some((op) => op.kind === "property-load"),
    false,
  );
});

test("cacheLoopProperties treats safe own-property stores as disjoint from length loads", () => {
  // Record 8 holds immutable $pc fields: field 0 -> "length", field 1 -> "value".
  // Record 9 is a PropertySite layout with a transition entry at field 2.
  const tableRecords: readonly RecordLayout[] = [
    ...records,
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "reference", mutable: false },
      ],
    },
    {
      byteLength: 48,
      fields: [
        { offset: 8, type: "reference", mutable: true },
        { offset: 16, type: "number", mutable: true },
        { offset: 24, type: "optional-reference", mutable: true },
        { offset: 32, type: "number", mutable: true },
        { offset: 40, type: "reference", mutable: true },
      ],
    },
  ];
  const storeSiteLayout = { ...propLayout, siteRecord: 9 };
  const fn: FunctionIR = {
    id: 0,
    name: "disjointValueStoreAndLengthLoad",
    exported: true,
    // 0:obj(general), 1:pcTable(ref), 2:val(general), 3:i(number), 4:siteLen(ref), 5:siteVal(ref), 6:out(general)
    parameters: [0, 1, 2],
    slots: [
      "general",
      "reference",
      "general",
      "number",
      "reference",
      "reference",
      "general",
    ],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...s },
          { kind: "store", slot: 3, value: 0, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 1, slot: 3, ...s },
          { kind: "constant", id: 2, value: 10, ...s },
          { kind: "binary", id: 3, operator: "<", left: 1, right: 2, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 3,
          consequent: 2,
          alternate: 5,
          ...s,
        },
      },
      {
        id: 2,
        instructions: [{ kind: "load", id: 4, slot: 1, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 4,
          record: 8,
          field: 0,
          slot: 4,
          consequent: 3,
          alternate: 6,
          ...s,
        },
      },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 5, slot: 0, ...s },
          { kind: "load", id: 6, slot: 4, ...s },
          {
            kind: "property-load",
            id: 7,
            object: 5,
            site: 6,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 6, value: 7, ...s },
          { kind: "load", id: 8, slot: 1, ...s },
        ],
        terminator: {
          kind: "record",
          operation: "read",
          object: 8,
          record: 8,
          field: 1,
          slot: 5,
          consequent: 4,
          alternate: 6,
          ...s,
        },
      },
      {
        id: 4,
        instructions: [
          { kind: "load", id: 9, slot: 0, ...s },
          { kind: "load", id: 10, slot: 2, ...s },
          { kind: "load", id: 11, slot: 5, ...s },
          {
            kind: "property-store",
            id: 12,
            object: 9,
            value: 10,
            site: 11,
            ...storeSiteLayout,
            ...s,
          },
          { kind: "load", id: 13, slot: 3, ...s },
          { kind: "constant", id: 14, value: 1, ...s },
          { kind: "binary", id: 15, operator: "+", left: 13, right: 14, ...s },
          { kind: "store", slot: 3, value: 15, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 5,
        instructions: [{ kind: "load", id: 16, slot: 0, ...s }],
        terminator: { kind: "return", value: 16, ...s },
      },
      { id: 6, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };
  const module: ModuleIR = { records: tableRecords, functions: [fn] };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const shared = {
    mutatedRecordFields: new Set<string>(),
    siteFieldName: new Map<string, string>([
      ["8:0", "length"],
      ["8:1", "value"],
    ]),
    visited: 0,
  };
  const result = cacheLoopProperties(fn, module, 100000, undefined, shared);
  assert.ok(result !== undefined);
  assert.equal(result.rewritten, 1);
  assert.ok(
    verify({ records: tableRecords, functions: [result.fn] }).ok,
    JSON.stringify(verify({ records: tableRecords, functions: [result.fn] })),
  );
  // Only 1 property-load total (in preheader): zero refresh after property-store("value")!
  let propLoads = 0;
  for (const blk of result.fn.blocks) {
    if (blk === undefined) continue;
    for (const op of blk.instructions) {
      if (op?.kind === "property-load") propLoads++;
    }
  }
  assert.equal(propLoads, 1);
});

test("cacheLoopProperties uses dirty-flag absentSlot on cold IC miss blocks while keeping warm conditional calls eager", () => {
  // Loop caches 2 properties and has 14 cold `general-is(absent)` IC miss blocks
  // (28 cold invalidation pairs > 24 threshold) plus 1 warm conditional call.
  // Cold miss blocks invalidate via `absentSlot` (zero property-loads); the
  // single warm conditional call refreshes eagerly; latch re-warms once.
  const invalidator = epochWriterHelper;
  const blocks: Block[] = [];
  let nextId = 0;
  // b0: preheader (counter = 0 -> b1)
  const c0 = nextId++;
  blocks.push({
    id: 0,
    instructions: [
      { kind: "constant", id: c0, value: 0, ...s },
      { kind: "store", slot: 4, value: c0, ...s },
    ],
    terminator: { kind: "jump", target: 1, ...s },
  });
  const warmTestId = 3 + 14 * 2; // 31
  const warmCallId = warmTestId + 1; // 32
  const latchId = warmTestId + 2; // 33
  const exitId = warmTestId + 3; // 34
  // b1: header (counter < 10 -> b2 else exit)
  const lCnt = nextId++,
    cLim = nextId++,
    cmp = nextId++;
  blocks.push({
    id: 1,
    instructions: [
      { kind: "load", id: lCnt, slot: 4, ...s },
      { kind: "constant", id: cLim, value: 10, ...s },
      { kind: "binary", id: cmp, operator: "<", left: lCnt, right: cLim, ...s },
    ],
    terminator: {
      kind: "branch",
      condition: cmp,
      consequent: 2,
      alternate: exitId,
      ...s,
    },
  });
  // b2: two loop-invariant property-loads (siteA=slot 1, siteB=slot 2)
  const lObj1 = nextId++,
    lS1 = nextId++,
    p1 = nextId++,
    lObj2 = nextId++,
    lS2 = nextId++,
    p2 = nextId++;
  blocks.push({
    id: 2,
    instructions: [
      { kind: "load", id: lObj1, slot: 0, ...s },
      { kind: "load", id: lS1, slot: 1, ...s },
      {
        kind: "property-load",
        id: p1,
        object: lObj1,
        site: lS1,
        ...propLayout,
        ...s,
      },
      { kind: "store", slot: 6, value: p1, ...s },
      { kind: "load", id: lObj2, slot: 0, ...s },
      { kind: "load", id: lS2, slot: 2, ...s },
      {
        kind: "property-load",
        id: p2,
        object: lObj2,
        site: lS2,
        ...propLayout,
        ...s,
      },
      { kind: "store", slot: 7, value: p2, ...s },
    ],
    terminator: { kind: "jump", target: 3, ...s },
  });
  // 14 cold `general-is(absent)` IC miss branches (blocks 3..30)
  for (let k = 0; k < 14; k++) {
    const testId = 3 + k * 2;
    const coldId = 4 + k * 2;
    const nextTarget = k === 13 ? warmTestId : 5 + k * 2;
    const lVal = nextId++,
      isAbs = nextId++;
    blocks.push({
      id: testId,
      instructions: [
        { kind: "load", id: lVal, slot: 6, ...s },
        { kind: "general-is", id: isAbs, value: lVal, type: "absent", ...s },
      ],
      terminator: {
        kind: "branch",
        condition: isAbs,
        consequent: coldId,
        alternate: nextTarget,
        ...s,
      },
    });
    const lEp = nextId++,
      callRes = nextId++;
    blocks.push({
      id: coldId,
      instructions: [
        { kind: "load", id: lEp, slot: 3, ...s },
        { kind: "call", id: callRes, target: 1, arguments: [lEp], ...s },
      ],
      terminator: { kind: "jump", target: nextTarget, ...s },
    });
  }
  // b31/b32: 1 warm conditional user call (plain boolean flag, NOT an IC miss)
  const lFlag = nextId++;
  blocks.push({
    id: warmTestId,
    instructions: [{ kind: "load", id: lFlag, slot: 5, ...s }],
    terminator: {
      kind: "branch",
      condition: lFlag,
      consequent: warmCallId,
      alternate: latchId,
      ...s,
    },
  });
  const lEpWarm = nextId++,
    warmCallRes = nextId++;
  blocks.push({
    id: warmCallId,
    instructions: [
      { kind: "load", id: lEpWarm, slot: 3, ...s },
      { kind: "call", id: warmCallRes, target: 1, arguments: [lEpWarm], ...s },
    ],
    terminator: { kind: "jump", target: latchId, ...s },
  });
  // b33: latch
  const lCur = nextId++,
    cOne = nextId++,
    inc = nextId++;
  blocks.push({
    id: latchId,
    instructions: [
      { kind: "load", id: lCur, slot: 4, ...s },
      { kind: "constant", id: cOne, value: 1, ...s },
      { kind: "binary", id: inc, operator: "+", left: lCur, right: cOne, ...s },
      { kind: "store", slot: 4, value: inc, ...s },
    ],
    terminator: { kind: "jump", target: 1, ...s },
  });
  // b34: exit
  const retV = nextId++;
  blocks.push({
    id: exitId,
    instructions: [{ kind: "load", id: retV, slot: 0, ...s }],
    terminator: { kind: "return", value: retV, ...s },
  });

  const fn: FunctionIR = {
    id: 0,
    name: "dirtyPropsColdVsWarm",
    exported: true,
    // 0:obj(general), 1:siteA(ref), 2:siteB(ref), 3:epochRef(ref),
    // 4:i(number), 5:warmFlag(boolean), 6:outA(general), 7:outB(general)
    parameters: [0, 1, 2, 3, 5],
    slots: [
      "general",
      "reference",
      "reference",
      "reference",
      "number",
      "boolean",
      "general",
      "general",
    ],
    returnType: "general",
    entry: 0,
    blocks,
  };
  const module: ModuleIR = { records, functions: [fn, invalidator] };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const result = cacheLoopProperties(fn, module, 100000);
  assert.ok(result !== undefined);
  assert.equal(result.rewritten, 2);
  const outModule: ModuleIR = { records, functions: [result.fn, invalidator] };
  assert.ok(verify(outModule).ok, JSON.stringify(verify(outModule)));
  // Total property-loads: 1 preheader absent-init + 2 preheader probes +
  // 2 warm-call eager refreshes + 2 latch refreshes = 7 (NOT 1 + 2 + 15*2 = 33!).
  let propLoads = 0;
  for (const blk of result.fn.blocks) {
    if (blk === undefined) continue;
    for (const op of blk.instructions) {
      if (op?.kind === "property-load") propLoads++;
    }
  }
  assert.equal(propLoads, 7);
  // Warm call block b32 kept its 2 eager property-load refreshes in-place.
  const warmLoads = result.fn.blocks[warmCallId]!.instructions.filter(
    (op) => op?.kind === "property-load",
  ).length;
  assert.equal(warmLoads, 2);
});

test("cacheLoopProperties hoists global-chain across in-loop property-store with zero store refreshes", () => {
  // Record 8: GlobalChainSite (cell at 8, root at 16, epoch at 24, epochRef at 32, value at 40)
  // Record 9: PropertyStoreSite (4 entries * 32 bytes at 8..135, epochBox at 136)
  // Record 10: ObjectWithInlineSlots (shape at 8, slots 0..7 at 16..143)
  const gcRecords: readonly RecordLayout[] = [
    ...records,
    {
      byteLength: 56,
      fields: [
        { offset: 8, type: "optional-reference", mutable: true },
        { offset: 16, type: "optional-reference", mutable: true },
        { offset: 24, type: "number", mutable: true },
        { offset: 32, type: "reference", mutable: true },
        { offset: 40, type: "general", mutable: true },
      ],
    },
    {
      byteLength: 144,
      fields: [
        ...Array.from({ length: 4 }, (_, entry) => [
          {
            offset: 8 + entry * 32,
            type: "reference" as const,
            mutable: true,
          },
          {
            offset: 8 + entry * 32 + 8,
            type: "number" as const,
            mutable: true,
          },
          {
            offset: 8 + entry * 32 + 16,
            type: "optional-reference" as const,
            mutable: true,
          },
          {
            offset: 8 + entry * 32 + 24,
            type: "number" as const,
            mutable: true,
          },
        ]).flat(),
        { offset: 136, type: "reference", mutable: false },
      ],
    },
    {
      byteLength: 144,
      fields: [
        { offset: 8, type: "optional-reference", mutable: true },
        ...Array.from({ length: 8 }, (_, i) => ({
          offset: 16 + i * 16,
          type: "general" as const,
          mutable: true,
        })),
      ],
    },
  ];
  const fn: FunctionIR = {
    id: 0,
    name: "hoistGlobalChainAcrossPropertyStore",
    exported: true,
    // 0:obj(general), 1:chainSite(ref rec8), 2:storeSite(ref rec9), 3:i(number), 4:out(general)
    parameters: [0, 1, 2],
    slots: ["general", "reference", "reference", "number", "general"],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...s },
          { kind: "store", slot: 3, value: 0, ...s },
          { kind: "load", id: 14, slot: 0, ...s },
          { kind: "store", slot: 4, value: 14, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 1, slot: 3, ...s },
          { kind: "constant", id: 2, value: 10, ...s },
          { kind: "binary", id: 3, operator: "<", left: 1, right: 2, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 3,
          consequent: 2,
          alternate: 5,
          ...s,
        },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 4, slot: 1, ...s },
          {
            kind: "global-chain",
            id: 5,
            site: 4,
            siteRecord: 8,
            cellField: 0,
            rootField: 1,
            epochField: 2,
            epochRefField: 3,
            valueField: 4,
            epochBoxRecord: 2,
            epochValueField: 0,
            cellRecord: 6,
            cellValueField: 0,
            ...s,
          },
          { kind: "store", slot: 4, value: 5, ...s },
          { kind: "load", id: 6, slot: 0, ...s },
          { kind: "load", id: 7, slot: 4, ...s },
          { kind: "load", id: 8, slot: 2, ...s },
          {
            kind: "property-store",
            id: 9,
            object: 6,
            value: 7,
            site: 8,
            record: 10,
            field: 1,
            count: 8,
            siteRecord: 9,
            siteField: 0,
            entries: 4,
            epochRecord: 2,
            epochField: 0,
            ...s,
          },
        ],
        terminator: {
          kind: "branch",
          condition: 9,
          consequent: 3,
          alternate: 4,
          ...s,
        },
      },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 10, slot: 3, ...s },
          { kind: "constant", id: 11, value: 1, ...s },
          { kind: "binary", id: 12, operator: "+", left: 10, right: 11, ...s },
          { kind: "store", slot: 3, value: 12, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 4,
        instructions: [],
        terminator: { kind: "jump", target: 3, ...s },
      },
      {
        id: 5,
        instructions: [{ kind: "load", id: 13, slot: 4, ...s }],
        terminator: { kind: "return", value: 13, ...s },
      },
    ],
  };
  const module: ModuleIR = { records: gcRecords, functions: [fn] };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const result = cacheLoopProperties(fn, module, 100000);
  assert.ok(result !== undefined);
  assert.equal(result.rewritten, 1);
  const outModule: ModuleIR = { records: gcRecords, functions: [result.fn] };
  assert.ok(verify(outModule).ok, JSON.stringify(verify(outModule)));
  // The hoisted global-chain lives only in the preheader; the loop body (b2)
  // has zero global-chain instructions and zero store-triggered refreshes.
  const bodyChains = result.fn.blocks[2]!.instructions.filter(
    (op) => op?.kind === "global-chain",
  ).length;
  assert.equal(bodyChains, 0);
  let totalChains = 0;
  for (const blk of result.fn.blocks) {
    if (blk === undefined) continue;
    for (const op of blk.instructions) {
      if (op?.kind === "global-chain") totalChains++;
    }
  }
  assert.equal(totalChains, 1);
});

test("forwardDominatingProperties forwards dominating global-chain across property-store", () => {
  // Record 8: GlobalChainSite
  // Record 9: PropertyStoreSite
  // Record 10: ObjectWithInlineSlots
  // Record 11: SiteHolder (immutable chainSite at field 0, immutable storeSite at field 1)
  const gcRecords: readonly RecordLayout[] = [
    ...records,
    {
      byteLength: 56,
      fields: [
        { offset: 8, type: "optional-reference", mutable: true },
        { offset: 16, type: "optional-reference", mutable: true },
        { offset: 24, type: "number", mutable: true },
        { offset: 32, type: "reference", mutable: true },
        { offset: 40, type: "general", mutable: true },
      ],
    },
    {
      byteLength: 144,
      fields: [
        ...Array.from({ length: 4 }, (_, entry) => [
          {
            offset: 8 + entry * 32,
            type: "reference" as const,
            mutable: true,
          },
          {
            offset: 8 + entry * 32 + 8,
            type: "number" as const,
            mutable: true,
          },
          {
            offset: 8 + entry * 32 + 16,
            type: "optional-reference" as const,
            mutable: true,
          },
          {
            offset: 8 + entry * 32 + 24,
            type: "number" as const,
            mutable: true,
          },
        ]).flat(),
        { offset: 136, type: "reference", mutable: false },
      ],
    },
    {
      byteLength: 144,
      fields: [
        { offset: 8, type: "optional-reference", mutable: true },
        ...Array.from({ length: 8 }, (_, i) => ({
          offset: 16 + i * 16,
          type: "general" as const,
          mutable: true,
        })),
      ],
    },
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "reference", mutable: false },
      ],
    },
  ];
  const fn: FunctionIR = {
    id: 0,
    name: "forwardGlobalChainAcrossStore",
    exported: true,
    // 0:obj(general), 1:holder(ref rec11), 2:storeSite(ref rec9), 3:chainSite(ref rec8), 4:out1(general), 5:out2(general)
    parameters: [0, 1, 2],
    slots: [
      "general",
      "reference",
      "reference",
      "reference",
      "general",
      "general",
    ],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 1, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 0,
          record: 11,
          field: 0,
          slot: 3,
          consequent: 1,
          alternate: 4,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 1, slot: 3, ...s },
          {
            kind: "global-chain",
            id: 2,
            site: 1,
            siteRecord: 8,
            cellField: 0,
            rootField: 1,
            epochField: 2,
            epochRefField: 3,
            valueField: 4,
            epochBoxRecord: 2,
            epochValueField: 0,
            cellRecord: 6,
            cellValueField: 0,
            ...s,
          },
          { kind: "store", slot: 4, value: 2, ...s },
          { kind: "load", id: 3, slot: 0, ...s },
          { kind: "load", id: 4, slot: 4, ...s },
          { kind: "load", id: 5, slot: 2, ...s },
          {
            kind: "property-store",
            id: 6,
            object: 3,
            value: 4,
            site: 5,
            record: 10,
            field: 1,
            count: 8,
            siteRecord: 9,
            siteField: 0,
            entries: 4,
            epochRecord: 2,
            epochField: 0,
            ...s,
          },
        ],
        terminator: {
          kind: "branch",
          condition: 6,
          consequent: 2,
          alternate: 3,
          ...s,
        },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 7, slot: 3, ...s },
          {
            kind: "global-chain",
            id: 9,
            site: 7,
            siteRecord: 8,
            cellField: 0,
            rootField: 1,
            epochField: 2,
            epochRefField: 3,
            valueField: 4,
            epochBoxRecord: 2,
            epochValueField: 0,
            cellRecord: 6,
            cellValueField: 0,
            ...s,
          },
          { kind: "store", slot: 5, value: 9, ...s },
          { kind: "load", id: 10, slot: 5, ...s },
        ],
        terminator: { kind: "return", value: 10, ...s },
      },
      {
        id: 3,
        instructions: [{ kind: "load", id: 11, slot: 4, ...s }],
        terminator: { kind: "return", value: 11, ...s },
      },
      { id: 4, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };
  const module: ModuleIR = { records: gcRecords, functions: [fn] };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const result = forwardDominatingProperties(fn, module, 100000);
  assert.ok(result !== undefined);
  assert.equal(result.rewritten, 1);
  const outModule: ModuleIR = { records: gcRecords, functions: [result.fn] };
  assert.ok(verify(outModule).ok, JSON.stringify(verify(outModule)));
  // The second global-chain in b2 was forwarded from b1 across the property-store.
  const b2Chains = result.fn.blocks[2]!.instructions.filter(
    (op) => op?.kind === "global-chain",
  ).length;
  assert.equal(b2Chains, 0);
});

test("cacheLoopProperties hoists direct-mode global-cell without duplicating cache loads", () => {
  const directRecords: readonly RecordLayout[] = [
    ...records,
    // 8: DirectGlobalCache { cell: optional-ref, epochRef: ref(2), epoch: number }
    {
      byteLength: 32,
      fields: [
        { offset: 8, type: "optional-reference", mutable: true },
        { offset: 16, type: "reference", mutable: false },
        { offset: 24, type: "number", mutable: true },
      ],
    },
  ];
  // Loop reads a direct-mode global-cell on every iteration; preheader must
  // hoist the probe and verify cleanly.
  const fn: FunctionIR = {
    id: 0,
    name: "directGlobalLoop",
    exported: true,
    parameters: [0, 1],
    slots: ["reference", "number", "optional-reference", "general"],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "general-none", id: 1, ...s },
          { kind: "store", slot: 3, value: 1, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 2, slot: 1, ...s },
          { kind: "constant", id: 3, value: 0, ...s },
          { kind: "binary", id: 4, operator: ">", left: 2, right: 3, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 4,
          consequent: 2,
          alternate: 6,
          ...s,
        },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 5, slot: 0, ...s },
          {
            kind: "global-cell",
            id: 6,
            scope: 5,
            cache: 5,
            scopeRecord: 0,
            declarativeField: 0,
            objectField: 0,
            globalField: 0,
            globalRecord: 0,
            lexicalEpochField: 0,
            globalObjectField: 0,
            globalObjectRecord: 0,
            propertyEpochField: 0,
            cacheRecord: 8,
            cacheGlobalField: 0,
            cacheLexicalEpochField: 0,
            cacheObjectEpochField: 0,
            cacheCellField: 0,
            cellRecord: 6,
            epochBoxRecord: 2,
            epochRefField: 1,
            epochValueField: 0,
            epochField: 2,
            ...s,
          },
          { kind: "store", slot: 2, value: 6, ...s },
          { kind: "reference-none", id: 7, ...s },
          { kind: "binary", id: 8, operator: "!==", left: 6, right: 7, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 8,
          consequent: 3,
          alternate: 4,
          ...s,
        },
      },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 9, slot: 2, ...s },
          { kind: "reference-value", id: 14, value: 9, ...s },
        ],
        terminator: {
          kind: "record",
          operation: "read",
          object: 14,
          record: 6,
          field: 0,
          slot: 3,
          consequent: 5,
          alternate: 4,
          ...s,
        },
      },
      {
        id: 4,
        instructions: [],
        terminator: { kind: "jump", target: 5, ...s },
      },
      {
        id: 5,
        instructions: [
          { kind: "load", id: 10, slot: 1, ...s },
          { kind: "constant", id: 11, value: 1, ...s },
          { kind: "binary", id: 12, operator: "-", left: 10, right: 11, ...s },
          { kind: "store", slot: 1, value: 12, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 6,
        instructions: [{ kind: "load", id: 13, slot: 3, ...s }],
        terminator: { kind: "return", value: 13, ...s },
      },
    ],
  };
  const module: ModuleIR = { records: directRecords, functions: [fn] };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const result = cacheLoopProperties(fn, module, 100000);
  assert.ok(result !== undefined);
  assert.equal(result.rewritten, 2);
  const outModule: ModuleIR = {
    records: directRecords,
    functions: [result.fn],
  };
  assert.ok(verify(outModule).ok, JSON.stringify(verify(outModule)));
  // Preheader holds the single hoisted direct global-cell; loop body block 2 has 0.
  const bodyProbes = result.fn.blocks[2]!.instructions.filter(
    (op) => op?.kind === "global-cell",
  ).length;
  assert.equal(bodyProbes, 0);
});

test("cacheLoopProperties guards dirty-loop direct global-cell survival across trailing hot calls with a latch epoch check", () => {
  // Record 8: direct GlobalIdentifierCache { cell (0), epochRef (1), epoch (2) }.
  const directRecords: readonly RecordLayout[] = [
    ...records,
    {
      byteLength: 32,
      fields: [
        { offset: 8, type: "optional-reference", mutable: true },
        { offset: 16, type: "reference", mutable: false },
        { offset: 24, type: "number", mutable: true },
      ],
    },
  ];
  const invalidator: FunctionIR = {
    id: 1,
    name: "hotCall",
    exported: false,
    parameters: [0],
    slots: ["reference", "number"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...s },
          { kind: "constant", id: 1, value: 9, ...s },
          { kind: "store", slot: 1, value: 1, ...s },
        ],
        terminator: {
          kind: "record",
          object: 0,
          record: 2,
          field: 0,
          operation: "write",
          slot: 1,
          consequent: 1,
          alternate: 1,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...s },
      },
    ],
  };
  const blocks: FunctionIR["blocks"][number][] = [];
  let nextId = 0;
  // b0: preheader with property-load so hasScriptOperations holds.
  const b0Gen = nextId++;
  const b0Site = nextId++;
  const b0Prop = nextId++;
  const b0Zero = nextId++;
  blocks.push({
    id: 0,
    instructions: [
      { kind: "general-none", id: b0Gen, ...s },
      { kind: "load", id: b0Site, slot: 5, ...s },
      {
        kind: "property-load",
        id: b0Prop,
        object: b0Gen,
        site: b0Site,
        ...propLayout,
        ...s,
      },
      { kind: "store", slot: 4, value: b0Prop, ...s },
      { kind: "constant", id: b0Zero, value: 0, ...s },
      { kind: "store", slot: 2, value: b0Zero, ...s },
    ],
    terminator: { kind: "jump", target: 1, ...s },
  });
  const latchId = 31;
  const exitId = 32;
  const loadC = nextId++;
  const ten = nextId++;
  const cmp = nextId++;
  blocks.push({
    id: 1,
    instructions: [
      { kind: "load", id: loadC, slot: 2, ...s },
      { kind: "constant", id: ten, value: 10, ...s },
      { kind: "binary", id: cmp, operator: "<", left: loadC, right: ten, ...s },
    ],
    terminator: {
      kind: "branch",
      condition: cmp,
      consequent: 2,
      alternate: exitId,
      ...s,
    },
  });
  // b2: direct global-cell read BEFORE all 14 trailing calls (no reads after calls!).
  const lCache = nextId++;
  const gc = nextId++;
  blocks.push({
    id: 2,
    instructions: [
      { kind: "load", id: lCache, slot: 0, ...s },
      {
        kind: "global-cell",
        id: gc,
        scope: lCache,
        cache: lCache,
        scopeRecord: 0,
        declarativeField: 0,
        objectField: 0,
        globalField: 0,
        globalRecord: 0,
        lexicalEpochField: 0,
        globalObjectField: 0,
        globalObjectRecord: 0,
        propertyEpochField: 0,
        cacheRecord: 8,
        cacheGlobalField: 0,
        cacheLexicalEpochField: 0,
        cacheObjectEpochField: 0,
        cacheCellField: 0,
        cellRecord: 6,
        epochBoxRecord: 2,
        epochRefField: 1,
        epochValueField: 0,
        epochField: 2,
        ...s,
      },
      { kind: "store", slot: 3, value: gc, ...s },
    ],
    terminator: { kind: "jump", target: 3, ...s },
  });
  for (let k = 0; k < 14; k++) {
    const testId = 3 + k * 2;
    const callId = 4 + k * 2;
    const nextTarget = k === 13 ? latchId : 5 + k * 2;
    const lFlag = nextId++;
    blocks.push({
      id: testId,
      instructions: [{ kind: "load", id: lFlag, slot: 6, ...s }],
      terminator: {
        kind: "branch",
        condition: lFlag,
        consequent: callId,
        alternate: nextTarget,
        ...s,
      },
    });
    const lEpoch = nextId++;
    blocks.push({
      id: callId,
      instructions: [
        { kind: "load", id: lEpoch, slot: 1, ...s },
        { kind: "call", id: undefined, target: 1, arguments: [lEpoch], ...s },
      ],
      terminator: { kind: "jump", target: nextTarget, ...s },
    });
  }
  const lCur = nextId++;
  const one = nextId++;
  const inc = nextId++;
  blocks.push({
    id: latchId,
    instructions: [
      { kind: "load", id: lCur, slot: 2, ...s },
      { kind: "constant", id: one, value: 1, ...s },
      { kind: "binary", id: inc, operator: "+", left: lCur, right: one, ...s },
      { kind: "store", slot: 2, value: inc, ...s },
    ],
    terminator: { kind: "jump", target: 1, ...s },
  });
  const retVal = nextId++;
  blocks.push({
    id: exitId,
    instructions: [{ kind: "load", id: retVal, slot: 2, ...s }],
    terminator: { kind: "return", value: retVal, ...s },
  });
  const fn: FunctionIR = {
    id: 0,
    name: "epoch_guarded_dirty_loop",
    exported: true,
    parameters: [0, 1, 5, 6],
    slots: [
      "reference", // 0: cache
      "reference", // 1: epochBox
      "number", // 2: counter
      "optional-reference", // 3: cellOut
      "general", // 4: scratch prop
      "reference", // 5: site
      "boolean", // 6: flag
    ],
    returnType: "number",
    entry: 0,
    blocks,
  };
  const module: ModuleIR = {
    records: directRecords,
    functions: [fn, invalidator],
  };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const shared = analyzeModulePropertySites(module, 100000);
  assert.ok(shared !== undefined);
  const result = cacheLoopProperties(fn, module, 100000, undefined, shared);
  assert.ok(result !== undefined);
  assert.ok(result.rewritten >= 1);
  const outModule: ModuleIR = {
    records: directRecords,
    functions: [result.fn, invalidator],
  };
  assert.ok(verify(outModule).ok, JSON.stringify(verify(outModule)));
  // The trailing non-cold call blocks must NOT emit reference-none clears; the
  // latch compares epochBox.value !== savedEpoch instead.
  let referenceNones = 0;
  let epochReads = 0;
  for (const blk of result.fn.blocks) {
    if (blk === undefined) continue;
    for (const op of blk.instructions) {
      if (op?.kind === "reference-none") referenceNones++;
    }
    if (
      blk.terminator.kind === "record" &&
      blk.terminator.record === 2 &&
      blk.terminator.field === 0
    )
      epochReads++;
  }
  assert.equal(referenceNones, 0);
  // Preheader + latch check + latch clear = 3 epoch reads.
  assert.equal(epochReads, 3);
});

test("cacheLoopProperties skips dirty-loop epoch guard when every hot call precedes a later global read", () => {
  const directRecords: readonly RecordLayout[] = [
    ...records,
    {
      byteLength: 32,
      fields: [
        { offset: 8, type: "optional-reference", mutable: true },
        { offset: 16, type: "reference", mutable: false },
        { offset: 24, type: "number", mutable: true },
      ],
    },
  ];
  const invalidator: FunctionIR = {
    id: 1,
    name: "hotCall",
    exported: false,
    parameters: [0],
    slots: ["reference", "number"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...s },
          { kind: "constant", id: 1, value: 9, ...s },
          { kind: "store", slot: 1, value: 1, ...s },
        ],
        terminator: {
          kind: "record",
          object: 0,
          record: 2,
          field: 0,
          operation: "write",
          slot: 1,
          consequent: 1,
          alternate: 1,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...s },
      },
    ],
  };
  const blocks: FunctionIR["blocks"][number][] = [];
  let nextId = 0;
  const b0Gen = nextId++;
  const b0Site = nextId++;
  const b0Prop = nextId++;
  const b0Zero = nextId++;
  blocks.push({
    id: 0,
    instructions: [
      { kind: "general-none", id: b0Gen, ...s },
      { kind: "load", id: b0Site, slot: 5, ...s },
      {
        kind: "property-load",
        id: b0Prop,
        object: b0Gen,
        site: b0Site,
        ...propLayout,
        ...s,
      },
      { kind: "store", slot: 4, value: b0Prop, ...s },
      { kind: "constant", id: b0Zero, value: 0, ...s },
      { kind: "store", slot: 2, value: b0Zero, ...s },
    ],
    terminator: { kind: "jump", target: 1, ...s },
  });
  const latchId = 31;
  const exitId = 32;
  const loadC = nextId++;
  const ten = nextId++;
  const cmp = nextId++;
  blocks.push({
    id: 1,
    instructions: [
      { kind: "load", id: loadC, slot: 2, ...s },
      { kind: "constant", id: ten, value: 10, ...s },
      { kind: "binary", id: cmp, operator: "<", left: loadC, right: ten, ...s },
    ],
    terminator: {
      kind: "branch",
      condition: cmp,
      consequent: 2,
      alternate: exitId,
      ...s,
    },
  });
  // b2: jump directly to 14 hot calls that ALL precede the global-cell read at latchId.
  blocks.push({
    id: 2,
    instructions: [],
    terminator: { kind: "jump", target: 3, ...s },
  });
  for (let k = 0; k < 14; k++) {
    const testId = 3 + k * 2;
    const callId = 4 + k * 2;
    const nextTarget = k === 13 ? latchId : 5 + k * 2;
    const lFlag = nextId++;
    blocks.push({
      id: testId,
      instructions: [{ kind: "load", id: lFlag, slot: 6, ...s }],
      terminator: {
        kind: "branch",
        condition: lFlag,
        consequent: callId,
        alternate: nextTarget,
        ...s,
      },
    });
    const lEpoch = nextId++;
    blocks.push({
      id: callId,
      instructions: [
        { kind: "load", id: lEpoch, slot: 1, ...s },
        { kind: "call", id: undefined, target: 1, arguments: [lEpoch], ...s },
      ],
      terminator: { kind: "jump", target: nextTarget, ...s },
    });
  }
  const lCache = nextId++;
  const gc = nextId++;
  const lCur = nextId++;
  const one = nextId++;
  const inc = nextId++;
  blocks.push({
    id: latchId,
    instructions: [
      { kind: "load", id: lCache, slot: 0, ...s },
      {
        kind: "global-cell",
        id: gc,
        scope: lCache,
        cache: lCache,
        scopeRecord: 0,
        declarativeField: 0,
        objectField: 0,
        globalField: 0,
        globalRecord: 0,
        lexicalEpochField: 0,
        globalObjectField: 0,
        globalObjectRecord: 0,
        propertyEpochField: 0,
        cacheRecord: 8,
        cacheGlobalField: 0,
        cacheLexicalEpochField: 0,
        cacheObjectEpochField: 0,
        cacheCellField: 0,
        cellRecord: 6,
        epochBoxRecord: 2,
        epochRefField: 1,
        epochValueField: 0,
        epochField: 2,
        ...s,
      },
      { kind: "store", slot: 3, value: gc, ...s },
      { kind: "load", id: lCur, slot: 2, ...s },
      { kind: "constant", id: one, value: 1, ...s },
      { kind: "binary", id: inc, operator: "+", left: lCur, right: one, ...s },
      { kind: "store", slot: 2, value: inc, ...s },
    ],
    terminator: { kind: "jump", target: 1, ...s },
  });
  const retVal = nextId++;
  blocks.push({
    id: exitId,
    instructions: [{ kind: "load", id: retVal, slot: 2, ...s }],
    terminator: { kind: "return", value: retVal, ...s },
  });
  const fn: FunctionIR = {
    id: 0,
    name: "non_trailing_dirty_loop",
    exported: true,
    parameters: [0, 1, 5, 6],
    slots: [
      "reference",
      "reference",
      "number",
      "optional-reference",
      "general",
      "reference",
      "boolean",
    ],
    returnType: "number",
    entry: 0,
    blocks,
  };
  const module: ModuleIR = {
    records: directRecords,
    functions: [fn, invalidator],
  };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const shared = analyzeModulePropertySites(module, 100000);
  assert.ok(shared !== undefined);
  const result = cacheLoopProperties(fn, module, 100000, undefined, shared);
  assert.ok(result !== undefined);
  const outModule: ModuleIR = {
    records: directRecords,
    functions: [result.fn, invalidator],
  };
  assert.ok(verify(outModule).ok, JSON.stringify(verify(outModule)));
  let epochReads = 0;
  for (const blk of result.fn.blocks) {
    if (
      blk !== undefined &&
      blk.terminator.kind === "record" &&
      blk.terminator.record === 2 &&
      blk.terminator.field === 0
    )
      epochReads++;
  }
  assert.equal(epochReads, 0);
});

test("cacheLoopProperties hoists element-length on chained cached property and refreshes after cold mutating call", () => {
  // Record 8 = ArrayObject (field 0 = shape, field 1 = exoticSlots/elements)
  // Record 9 = ElementsData (field 0 = length: number)
  const arrRecords: readonly RecordLayout[] = [
    ...records,
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "optional-reference", mutable: true },
        { offset: 16, type: "optional-reference", mutable: true },
      ],
    },
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "number", mutable: true }],
    },
  ];
  // Helper that mutates ElementsData.length (record 9, field 0) — simulates array.push().
  const mutator: FunctionIR = {
    id: 1,
    name: "mutate_elements",
    exported: false,
    parameters: [0],
    slots: ["reference", "number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...s },
          { kind: "constant", id: 1, value: 99, ...s },
          { kind: "store", slot: 1, value: 1, ...s },
        ],
        terminator: {
          kind: "record",
          operation: "write",
          object: 0,
          record: 9,
          field: 0,
          slot: 1,
          consequent: 1,
          alternate: 2,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "constant", id: 2, value: 0, ...s }],
        terminator: { kind: "return", value: 2, ...s },
      },
      {
        id: 2,
        instructions: [],
        terminator: { kind: "trap", ...s },
      },
    ],
  };
  // Loop: loads `this.elms` (property-load) then `elms.length` (element-length),
  // with a cold branch calling `mutate_elements(elemsRef)`.
  const fn: FunctionIR = {
    id: 0,
    name: "hoist_element_length_loop",
    exported: true,
    parameters: [0, 1, 2, 3],
    // slots: 0=this(general), 1=site(ref), 2=elemsRef(ref), 3=coldFlag(bool),
    //        4=i(number), 5=elms(general), 6=len(general)
    slots: [
      "general",
      "reference",
      "reference",
      "boolean",
      "number",
      "general",
      "general",
    ],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...s },
          { kind: "store", slot: 4, value: 0, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 1,
        instructions: [
          { kind: "load", id: 1, slot: 4, ...s },
          { kind: "constant", id: 2, value: 10, ...s },
          { kind: "binary", id: 3, operator: "<", left: 1, right: 2, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 3,
          consequent: 2,
          alternate: 5,
          ...s,
        },
      },
      {
        id: 2,
        instructions: [
          { kind: "load", id: 4, slot: 0, ...s },
          { kind: "load", id: 5, slot: 1, ...s },
          {
            kind: "property-load",
            id: 6,
            object: 4,
            site: 5,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 5, value: 6, ...s },
          { kind: "load", id: 7, slot: 5, ...s },
          {
            kind: "element-length",
            id: 8,
            object: 7,
            record: 8,
            field: 1,
            elementsRecord: 9,
            lengthField: 0,
            ...s,
          },
          { kind: "store", slot: 6, value: 8, ...s },
          { kind: "load", id: 9, slot: 3, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 9,
          consequent: 3,
          alternate: 4,
          ...s,
        },
      },
      {
        id: 3,
        instructions: [
          { kind: "load", id: 10, slot: 2, ...s },
          { kind: "call", id: 11, target: 1, arguments: [10], ...s },
        ],
        terminator: { kind: "jump", target: 4, ...s },
      },
      {
        id: 4,
        instructions: [
          { kind: "load", id: 12, slot: 4, ...s },
          { kind: "constant", id: 13, value: 1, ...s },
          { kind: "binary", id: 14, operator: "+", left: 12, right: 13, ...s },
          { kind: "store", slot: 4, value: 14, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      {
        id: 5,
        instructions: [{ kind: "load", id: 15, slot: 4, ...s }],
        terminator: { kind: "return", value: 15, ...s },
      },
    ],
  };
  const module: ModuleIR = { records: arrRecords, functions: [fn, mutator] };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const shared = analyzeModulePropertySites(module, 100000);
  assert.ok(shared !== undefined);
  const result = cacheLoopProperties(fn, module, 100000, undefined, shared);
  assert.ok(result !== undefined);
  assert.ok(result.rewritten >= 2);
  const outModule: ModuleIR = {
    records: arrRecords,
    functions: [result.fn, mutator],
  };
  assert.ok(verify(outModule).ok, JSON.stringify(verify(outModule)));
  // Hot block 2 should no longer contain `element-length` (replaced by `load`).
  const hotBlock = result.fn.blocks[2];
  assert.ok(hotBlock !== undefined);
  assert.equal(
    hotBlock.instructions.some((op) => op?.kind === "element-length"),
    false,
  );
  // Preheader + cold mutator refresh should both emit `element-length` (>= 2 total).
  let totalElementLength = 0;
  for (const b of result.fn.blocks) {
    if (b === undefined) continue;
    for (const op of b.instructions) {
      if (op?.kind === "element-length") totalElementLength++;
    }
  }
  assert.ok(
    totalElementLength >= 2,
    `expected preheader + cold refresh element-length, got ${totalElementLength}`,
  );
});

test("cacheLoopProperties hoists loop-invariant callee-identity guard for hoisted property-load", () => {
  // Record 8 = FunctionCache ($fc) with field 0 = s0: optional-reference (mutable: true)
  const fcRecords: readonly RecordLayout[] = [
    ...records,
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "optional-reference", mutable: true }],
    },
  ];
  const fn: FunctionIR = {
    id: 0,
    name: "hoist_callee_guard_loop",
    exported: false,
    closureEnvironment: 8,
    parameters: [0, 1],
    // slots: 0=this(general), 1=site(ref), 2=unused(ref), 3=i(number),
    //        4=callee(general), 5=noneTmp(general), 6=result(general), 7=optRef(optional-ref)
    slots: [
      "general",
      "reference",
      "reference",
      "number",
      "general",
      "general",
      "general",
      "optional-reference",
    ],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 0, ...s },
          { kind: "store", slot: 3, value: 0, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      // Loop header (block 1): i < 10
      {
        id: 1,
        instructions: [
          { kind: "load", id: 1, slot: 3, ...s },
          { kind: "constant", id: 2, value: 10, ...s },
          { kind: "binary", id: 3, operator: "<", left: 1, right: 2, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 3,
          consequent: 2,
          alternate: 8,
          ...s,
        },
      },
      // Guard entry (block 2): property-load(this, site) -> absent check
      {
        id: 2,
        instructions: [
          { kind: "load", id: 4, slot: 0, ...s },
          { kind: "load", id: 5, slot: 1, ...s },
          {
            kind: "property-load",
            id: 6,
            object: 4,
            site: 5,
            ...propLayout,
            ...s,
          },
          { kind: "store", slot: 4, value: 6, ...s },
          { kind: "general-is", id: 7, value: 6, type: "absent", ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 7,
          consequent: 6,
          alternate: 3,
          ...s,
        },
      },
      // Check tag === object (block 3)
      {
        id: 3,
        instructions: [
          { kind: "general-none", id: 8, ...s },
          { kind: "store", slot: 5, value: 8, ...s },
          { kind: "load", id: 9, slot: 4, ...s },
          { kind: "general-is", id: 10, value: 9, type: "object", ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 10,
          consequent: 4,
          alternate: 6,
          ...s,
        },
      },
      // Unwrap reference, copy noneTmp -> result, compare === $fc.s0 (block 4)
      {
        id: 4,
        instructions: [
          { kind: "load", id: 11, slot: 4, ...s },
          { kind: "general-value", id: 12, value: 11, type: "reference", ...s },
          { kind: "reference-wrap", id: 13, value: 12, ...s },
          { kind: "store", slot: 7, value: 13, ...s },
          { kind: "load", id: 14, slot: 5, ...s },
          { kind: "store", slot: 6, value: 14, ...s },
          { kind: "closure-environment", id: 15, ...s },
          {
            kind: "record-read",
            id: 16,
            object: 15,
            record: 8,
            field: 0,
            ...s,
          },
          { kind: "load", id: 17, slot: 7, ...s },
          {
            kind: "binary",
            id: 18,
            operator: "===",
            left: 17,
            right: 16,
            ...s,
          },
        ],
        terminator: {
          kind: "branch",
          condition: 18,
          consequent: 5,
          alternate: 6,
          ...s,
        },
      },
      // Inlined fast path (block 5)
      {
        id: 5,
        instructions: [{ kind: "constant", id: 19, value: 1, ...s }],
        terminator: { kind: "jump", target: 7, ...s },
      },
      // Slow fallback (block 6)
      {
        id: 6,
        instructions: [{ kind: "constant", id: 20, value: 2, ...s }],
        terminator: { kind: "jump", target: 7, ...s },
      },
      // Latch (block 7): i++
      {
        id: 7,
        instructions: [
          { kind: "load", id: 21, slot: 3, ...s },
          { kind: "constant", id: 22, value: 1, ...s },
          { kind: "binary", id: 23, operator: "+", left: 21, right: 22, ...s },
          { kind: "store", slot: 3, value: 23, ...s },
        ],
        terminator: { kind: "jump", target: 1, ...s },
      },
      // Exit (block 8)
      {
        id: 8,
        instructions: [{ kind: "load", id: 24, slot: 3, ...s }],
        terminator: { kind: "return", value: 24, ...s },
      },
    ],
  };
  const module: ModuleIR = { records: fcRecords, functions: [fn] };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const shared = analyzeModulePropertySites(module, 100000);
  assert.ok(shared !== undefined);
  const result = cacheLoopProperties(fn, module, 100000, undefined, shared);
  assert.ok(result !== undefined);
  const outModule: ModuleIR = { records: fcRecords, functions: [result.fn] };
  assert.ok(verify(outModule).ok, JSON.stringify(verify(outModule)));
  // Block 2 should now branch directly to inlined block 5 on the hoisted boolean matchSlot!
  const guardBlock = result.fn.blocks[2];
  assert.ok(guardBlock !== undefined);
  assert.equal(guardBlock.terminator.kind, "branch");
  if (guardBlock.terminator.kind === "branch") {
    assert.equal(guardBlock.terminator.consequent, 5);
    assert.ok(guardBlock.terminator.alternate >= fn.blocks.length);
  }
});

test("cacheLoopProperties skips loops whose non-cold invalidation sites would multiply eager property refreshes", () => {
  const invalidator: FunctionIR = {
    id: 1,
    name: "hotMutate",
    exported: false,
    parameters: [0],
    slots: ["reference", "number"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...s },
          { kind: "constant", id: 1, value: 9, ...s },
          { kind: "store", slot: 1, value: 1, ...s },
        ],
        terminator: {
          kind: "record",
          object: 0,
          record: 2,
          field: 0,
          operation: "write",
          slot: 1,
          consequent: 1,
          alternate: 1,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...s },
      },
    ],
  };

  // Loop with 2 cached properties (siteA, siteB) and 13 conditional non-cold
  // invalidating calls (`hotEagerEdges * nonChainProps = 13 * 2 = 26 > 24`),
  // plus a global-cell read (`invalSites = 13 > 12`). Both property caching
  // and dirty-loop global caching must be skipped to avoid duplicating eager
  // refresh chains into hot blocks and mid-iteration global invalidations.
  // Slots: 0=obj(gen), 1=siteA(ref), 2=siteB(ref), 3=epochRef(ref),
  //        4=i(num), 5=flag(bool), 6=scope(ref), 7=cache(ref),
  //        8=outA(gen), 9=outB(gen), 10=cellOut(opt-ref)
  const blocks: FunctionIR["blocks"][number][] = [];
  let nextId = 0;
  const zero = nextId++;
  blocks.push({
    id: 0,
    instructions: [
      { kind: "constant", id: zero, value: 0, ...s },
      { kind: "store", slot: 4, value: zero, ...s },
    ],
    terminator: { kind: "jump", target: 1, ...s },
  });
  const hotCount = 13;
  const latchId = 3 + hotCount * 2;
  const exitId = latchId + 1;
  const li = nextId++,
    ten = nextId++,
    cmp = nextId++;
  blocks.push({
    id: 1,
    instructions: [
      { kind: "load", id: li, slot: 4, ...s },
      { kind: "constant", id: ten, value: 10, ...s },
      { kind: "binary", id: cmp, operator: "<", left: li, right: ten, ...s },
    ],
    terminator: {
      kind: "branch",
      condition: cmp,
      consequent: 2,
      alternate: exitId,
      ...s,
    },
  });
  // Block 2: read obj.a, obj.b, and a global-cell before the 13 warm calls.
  const lo1 = nextId++,
    lsA = nextId++,
    pA = nextId++,
    lo2 = nextId++,
    lsB = nextId++,
    pB = nextId++,
    lSc = nextId++,
    lCa = nextId++,
    gc = nextId++;
  blocks.push({
    id: 2,
    instructions: [
      { kind: "load", id: lo1, slot: 0, ...s },
      { kind: "load", id: lsA, slot: 1, ...s },
      {
        kind: "property-load",
        id: pA,
        object: lo1,
        site: lsA,
        ...propLayout,
        ...s,
      },
      { kind: "store", slot: 8, value: pA, ...s },
      { kind: "load", id: lo2, slot: 0, ...s },
      { kind: "load", id: lsB, slot: 2, ...s },
      {
        kind: "property-load",
        id: pB,
        object: lo2,
        site: lsB,
        ...propLayout,
        ...s,
      },
      { kind: "store", slot: 9, value: pB, ...s },
      { kind: "load", id: lSc, slot: 6, ...s },
      { kind: "load", id: lCa, slot: 7, ...s },
      {
        kind: "global-cell",
        id: gc,
        scope: lSc,
        cache: lCa,
        ...globalLayout,
        ...s,
      },
      { kind: "store", slot: 10, value: gc, ...s },
    ],
    terminator: { kind: "jump", target: 3, ...s },
  });
  for (let k = 0; k < hotCount; k++) {
    const testId = 3 + k * 2;
    const callId = 4 + k * 2;
    const nextTarget = k === hotCount - 1 ? latchId : 5 + k * 2;
    const lf = nextId++;
    blocks.push({
      id: testId,
      instructions: [{ kind: "load", id: lf, slot: 5, ...s }],
      terminator: {
        kind: "branch",
        condition: lf,
        consequent: callId,
        alternate: nextTarget,
        ...s,
      },
    });
    const lep = nextId++;
    blocks.push({
      id: callId,
      instructions: [
        { kind: "load", id: lep, slot: 3, ...s },
        { kind: "call", id: undefined, target: 1, arguments: [lep], ...s },
      ],
      terminator: { kind: "jump", target: nextTarget, ...s },
    });
  }
  const lCur = nextId++,
    one = nextId++,
    inc = nextId++;
  blocks.push({
    id: latchId,
    instructions: [
      { kind: "load", id: lCur, slot: 4, ...s },
      { kind: "constant", id: one, value: 1, ...s },
      { kind: "binary", id: inc, operator: "+", left: lCur, right: one, ...s },
      { kind: "store", slot: 4, value: inc, ...s },
    ],
    terminator: { kind: "jump", target: 1, ...s },
  });
  const retV = nextId++;
  blocks.push({
    id: exitId,
    instructions: [{ kind: "load", id: retV, slot: 0, ...s }],
    terminator: { kind: "return", value: retV, ...s },
  });

  const fn: FunctionIR = {
    id: 0,
    name: "hotEagerRefreshCap",
    exported: true,
    parameters: [0, 1, 2, 3, 5, 6, 7],
    slots: [
      "general",
      "reference",
      "reference",
      "reference",
      "number",
      "boolean",
      "reference",
      "reference",
      "general",
      "general",
      "optional-reference",
    ],
    returnType: "general",
    entry: 0,
    blocks,
  };
  const module: ModuleIR = { records, functions: [fn, invalidator] };
  assert.ok(verify(module).ok, JSON.stringify(verify(module)));
  const result = cacheLoopProperties(fn, module, 100000);
  assert.ok(result !== undefined);
  assert.equal(result.rewritten, 0);
});

test("cacheLoopProperties does not rewrite bypassed GlobalCell.value reads for loops dropped by the hot-refresh cap", () => {
  const invalidator: FunctionIR = {
    id: 1,
    name: "hotMutate",
    exported: false,
    parameters: [0],
    slots: ["reference", "number"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...s },
          { kind: "constant", id: 1, value: 9, ...s },
          { kind: "store", slot: 1, value: 1, ...s },
        ],
        terminator: {
          kind: "record",
          object: 0,
          record: 2,
          field: 0,
          operation: "write",
          slot: 1,
          consequent: 1,
          alternate: 1,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...s },
      },
    ],
  };

  // Loop A: dropped by hot-refresh cap (2 properties * 13 hot calls > 24,
  // invalSites = 13 > 12 -> dirtyLoopSlots initially set, then deleted along
  // with selectedGlobals), with a GlobalCell.value record-read registered in
  // bypassedGlobalReadOps. Loop B: clean cached property loop so Phase 3 runs.
  // Slots: 0=obj(gen), 1=siteA(ref), 2=siteB(ref), 3=epochRef(ref),
  //        4=i(num), 5=flag(bool), 6=scope(ref), 7=cache(ref),
  //        8=outA(gen), 9=outB(gen), 10=cellRef(ref), 11=valOut(gen), 12=j(num)
  const blocks: FunctionIR["blocks"][number][] = [];
  let nextId = 0;
  const zero = nextId++;
  blocks.push({
    id: 0,
    instructions: [
      { kind: "constant", id: zero, value: 0, ...s },
      { kind: "store", slot: 4, value: zero, ...s },
      { kind: "store", slot: 12, value: zero, ...s },
    ],
    terminator: { kind: "jump", target: 1, ...s },
  });
  const hotCount = 13;
  const firstCallCheck = 4;
  const latchA = firstCallCheck + hotCount * 2;
  const loopBPreheader = latchA + 1;
  const loopBHeader = loopBPreheader + 1;
  const loopBBody = loopBHeader + 1;
  const exitId = loopBBody + 1;

  const li = nextId++,
    ten = nextId++,
    cmpA = nextId++;
  blocks.push({
    id: 1,
    instructions: [
      { kind: "load", id: li, slot: 4, ...s },
      { kind: "constant", id: ten, value: 10, ...s },
      { kind: "binary", id: cmpA, operator: "<", left: li, right: ten, ...s },
    ],
    terminator: {
      kind: "branch",
      condition: cmpA,
      consequent: 2,
      alternate: loopBPreheader,
      ...s,
    },
  });
  // Block 2: read obj.a, obj.b, and global-cell, then branch on non-null cell.
  const lo1 = nextId++,
    lsA = nextId++,
    pA = nextId++,
    lo2 = nextId++,
    lsB = nextId++,
    pB = nextId++,
    lSc = nextId++,
    lCa = nextId++,
    gc = nextId++,
    refNone = nextId++,
    hasCell = nextId++;
  blocks.push({
    id: 2,
    instructions: [
      { kind: "load", id: lo1, slot: 0, ...s },
      { kind: "load", id: lsA, slot: 1, ...s },
      {
        kind: "property-load",
        id: pA,
        object: lo1,
        site: lsA,
        ...propLayout,
        ...s,
      },
      { kind: "store", slot: 8, value: pA, ...s },
      { kind: "load", id: lo2, slot: 0, ...s },
      { kind: "load", id: lsB, slot: 2, ...s },
      {
        kind: "property-load",
        id: pB,
        object: lo2,
        site: lsB,
        ...propLayout,
        ...s,
      },
      { kind: "store", slot: 9, value: pB, ...s },
      { kind: "load", id: lSc, slot: 6, ...s },
      { kind: "load", id: lCa, slot: 7, ...s },
      {
        kind: "global-cell",
        id: gc,
        scope: lSc,
        cache: lCa,
        ...globalLayout,
        ...s,
      },
      { kind: "store", slot: 13, value: gc, ...s },
      { kind: "reference-none", id: refNone, ...s },
      {
        kind: "binary",
        id: hasCell,
        operator: "!==",
        left: gc,
        right: refNone,
        ...s,
      },
    ],
    terminator: {
      kind: "branch",
      condition: hasCell,
      consequent: 3,
      alternate: firstCallCheck,
      ...s,
    },
  });
  // Block 3: narrow cell and read GlobalCell.value (field 0 of record 6) via
  // a guarded record-read terminator (registered in bypassedGlobalReadTerms).
  const gcLoad = nextId++,
    cellRef = nextId++;
  blocks.push({
    id: 3,
    instructions: [
      { kind: "load", id: gcLoad, slot: 13, ...s },
      { kind: "reference-value", id: cellRef, value: gcLoad, ...s },
      { kind: "store", slot: 10, value: cellRef, ...s },
    ],
    terminator: {
      kind: "record",
      operation: "read",
      object: cellRef,
      record: 6,
      field: 0,
      slot: 11,
      consequent: firstCallCheck,
      alternate: firstCallCheck,
      ...s,
    },
  });
  for (let k = 0; k < hotCount; k++) {
    const testId = firstCallCheck + k * 2;
    const callId = testId + 1;
    const nextTarget = k === hotCount - 1 ? latchA : testId + 2;
    const lf = nextId++;
    blocks.push({
      id: testId,
      instructions: [{ kind: "load", id: lf, slot: 5, ...s }],
      terminator: {
        kind: "branch",
        condition: lf,
        consequent: callId,
        alternate: nextTarget,
        ...s,
      },
    });
    const lep = nextId++;
    blocks.push({
      id: callId,
      instructions: [
        { kind: "load", id: lep, slot: 3, ...s },
        { kind: "call", id: undefined, target: 1, arguments: [lep], ...s },
      ],
      terminator: { kind: "jump", target: nextTarget, ...s },
    });
  }
  const lCur = nextId++,
    oneA = nextId++,
    incA = nextId++;
  blocks.push({
    id: latchA,
    instructions: [
      { kind: "load", id: lCur, slot: 4, ...s },
      { kind: "constant", id: oneA, value: 1, ...s },
      {
        kind: "binary",
        id: incA,
        operator: "+",
        left: lCur,
        right: oneA,
        ...s,
      },
      { kind: "store", slot: 4, value: incA, ...s },
    ],
    terminator: { kind: "jump", target: 1, ...s },
  });
  // Loop B: simple clean loop with a dedicated jump preheader so Phase 3 stays active after Loop A is dropped.
  blocks.push({
    id: loopBPreheader,
    instructions: [],
    terminator: { kind: "jump", target: loopBHeader, ...s },
  });
  const lj = nextId++,
    tenB = nextId++,
    cmpB = nextId++;
  blocks.push({
    id: loopBHeader,
    instructions: [
      { kind: "load", id: lj, slot: 12, ...s },
      { kind: "constant", id: tenB, value: 10, ...s },
      { kind: "binary", id: cmpB, operator: "<", left: lj, right: tenB, ...s },
    ],
    terminator: {
      kind: "branch",
      condition: cmpB,
      consequent: loopBBody,
      alternate: exitId,
      ...s,
    },
  });
  const loB = nextId++,
    lsAB = nextId++,
    pAB = nextId++,
    ljCur = nextId++,
    oneB = nextId++,
    incB = nextId++;
  blocks.push({
    id: loopBBody,
    instructions: [
      { kind: "load", id: loB, slot: 0, ...s },
      { kind: "load", id: lsAB, slot: 1, ...s },
      {
        kind: "property-load",
        id: pAB,
        object: loB,
        site: lsAB,
        ...propLayout,
        ...s,
      },
      { kind: "store", slot: 8, value: pAB, ...s },
      { kind: "load", id: ljCur, slot: 12, ...s },
      { kind: "constant", id: oneB, value: 1, ...s },
      {
        kind: "binary",
        id: incB,
        operator: "+",
        left: ljCur,
        right: oneB,
        ...s,
      },
      { kind: "store", slot: 12, value: incB, ...s },
    ],
    terminator: { kind: "jump", target: loopBHeader, ...s },
  });
  const retV = nextId++;
  blocks.push({
    id: exitId,
    instructions: [{ kind: "load", id: retV, slot: 0, ...s }],
    terminator: { kind: "return", value: retV, ...s },
  });

  const fn: FunctionIR = {
    id: 0,
    name: "hotEagerRefreshCapWithBypassedGlobal",
    exported: true,
    parameters: [0, 1, 2, 3, 5, 6, 7],
    slots: [
      "general",
      "reference",
      "reference",
      "reference",
      "number",
      "boolean",
      "reference",
      "reference",
      "general",
      "general",
      "reference",
      "general",
      "number",
      "optional-reference",
    ],
    returnType: "general",
    entry: 0,
    blocks,
  };
  const result = runPass(fn, [invalidator]);
  assert.ok(
    result.rewritten >= 1,
    "Loop B property-load should still be cached",
  );
  // Block 3's GlobalCell.value record terminator must remain intact (not replaced by an uninitialized slot load).
  const block3 = result.fn.blocks[3];
  assert.ok(block3 !== undefined);
  assert.equal(
    block3.terminator.kind,
    "record",
    "dropped Loop A GlobalCell.value record-read terminator must not be rewritten",
  );
});

test("deduplicateEpochChecks hoists repeated loop epoch checks to preheader and refreshes only after mutating calls", () => {
  // Record 0: ClosureEnv { gce: ref }
  // Record 1: GlobalConstantEpoch { constEpochRef: ref (immutable), constEpoch: number (mutable) }
  // Record 2: PropertyEpoch { propertyEpochTick: number (mutable) }
  const epochRecords: readonly RecordLayout[] = [
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "reference", mutable: false }],
    },
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "number", mutable: true },
      ],
    },
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "number", mutable: true }],
    },
  ];
  // Callee 1: mutates PropertyEpoch.propertyEpochTick (record 2 field 0).
  const mutatorFn: FunctionIR = {
    id: 1,
    name: "bumpEpoch",
    exported: false,
    parameters: [0],
    slots: ["reference", "number"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 2, ...s },
          { kind: "store", slot: 1, value: 0, ...s },
          { kind: "load", id: 1, slot: 0, ...s },
        ],
        terminator: {
          kind: "record",
          operation: "write",
          object: 1,
          record: 2,
          field: 0,
          slot: 1,
          consequent: 1,
          alternate: 2,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...s },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };
  // Callee 2: pure helper that never writes GlobalConstantEpoch or PropertyEpoch.
  const pureFn: FunctionIR = {
    id: 2,
    name: "pureHelper",
    exported: false,
    parameters: [0],
    slots: ["number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...s },
          { kind: "constant", id: 1, value: 1, ...s },
          { kind: "binary", id: 2, operator: "+", left: 0, right: 1, ...s },
        ],
        terminator: { kind: "return", value: 2, ...s },
      },
    ],
  };
  // Function 0: loop with 2 epoch checks, 1 pure call (must NOT refresh),
  // and 1 conditional mutator call (MUST refresh on cold branch only).
  // Slots: 0=n(num), 1=ep(ref), 2=i(num), 3=acc(num), 4=gce(ref), 5=ce(num),
  //        6=ref(ref), 7=tck1(num), 8=tck2(num), 9=flag(bool)
  const loopFn: FunctionIR = {
    id: 0,
    name: "loopEpochChecks",
    exported: true,
    closureEnvironment: 0,
    parameters: [0, 1, 9],
    slots: [
      "number",
      "reference",
      "number",
      "number",
      "reference",
      "number",
      "reference",
      "number",
      "number",
      "boolean",
    ],
    returnType: "number",
    entry: 0,
    blocks: [
      // b0: entry reads $gce0 from closure-env and jumps to preheader b1
      {
        id: 0,
        instructions: [
          { kind: "closure-environment", id: 0, ...s },
          { kind: "constant", id: 1, value: 0, ...s },
          { kind: "store", slot: 2, value: 1, ...s },
          { kind: "store", slot: 3, value: 1, ...s },
        ],
        terminator: {
          kind: "record",
          operation: "read",
          object: 0,
          record: 0,
          field: 0,
          slot: 4,
          consequent: 1,
          alternate: 13,
          ...s,
        },
      },
      // b1: loop preheader
      {
        id: 1,
        instructions: [],
        terminator: { kind: "jump", target: 2, ...s },
      },
      // b2: loop header (i < n)
      {
        id: 2,
        instructions: [
          { kind: "load", id: 2, slot: 2, ...s },
          { kind: "load", id: 3, slot: 0, ...s },
          { kind: "binary", id: 4, operator: "<", left: 2, right: 3, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 4,
          consequent: 3,
          alternate: 12,
          ...s,
        },
      },
      // b3: read gce.constEpoch -> s5
      {
        id: 3,
        instructions: [{ kind: "load", id: 5, slot: 4, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 5,
          record: 1,
          field: 1,
          slot: 5,
          consequent: 4,
          alternate: 13,
          ...s,
        },
      },
      // b4: read gce.constEpochRef -> s6
      {
        id: 4,
        instructions: [{ kind: "load", id: 6, slot: 4, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 6,
          record: 1,
          field: 0,
          slot: 6,
          consequent: 5,
          alternate: 13,
          ...s,
        },
      },
      // b5: read s6.propertyEpochTick -> s7
      {
        id: 5,
        instructions: [{ kind: "load", id: 7, slot: 6, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 7,
          record: 2,
          field: 0,
          slot: 7,
          consequent: 6,
          alternate: 13,
          ...s,
        },
      },
      // b6: check 1 (s5 === s7) + pure call + jump to b7
      {
        id: 6,
        instructions: [
          { kind: "load", id: 8, slot: 5, ...s },
          { kind: "load", id: 9, slot: 7, ...s },
          { kind: "binary", id: 10, operator: "===", left: 8, right: 9, ...s },
          { kind: "load", id: 11, slot: 3, ...s },
          { kind: "call", id: 12, target: 2, arguments: [11], ...s },
          { kind: "store", slot: 3, value: 12, ...s },
        ],
        terminator: {
          kind: "branch",
          condition: 10,
          consequent: 7,
          alternate: 10,
          ...s,
        },
      },
      // b7: second check reads s6.propertyEpochTick -> s8
      {
        id: 7,
        instructions: [{ kind: "load", id: 13, slot: 6, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 13,
          record: 2,
          field: 0,
          slot: 8,
          consequent: 8,
          alternate: 13,
          ...s,
        },
      },
      // b8: check 2 (s5 !== s8)
      {
        id: 8,
        instructions: [
          { kind: "load", id: 14, slot: 5, ...s },
          { kind: "load", id: 15, slot: 8, ...s },
          {
            kind: "binary",
            id: 16,
            operator: "!==",
            left: 14,
            right: 15,
            ...s,
          },
        ],
        terminator: {
          kind: "branch",
          condition: 16,
          consequent: 10,
          alternate: 9,
          ...s,
        },
      },
      // b9: conditional mutating call guard
      {
        id: 9,
        instructions: [{ kind: "load", id: 17, slot: 9, ...s }],
        terminator: {
          kind: "branch",
          condition: 17,
          consequent: 10,
          alternate: 11,
          ...s,
        },
      },
      // b10: cold mutating call
      {
        id: 10,
        instructions: [
          { kind: "load", id: 18, slot: 1, ...s },
          { kind: "call", id: undefined, target: 1, arguments: [18], ...s },
        ],
        terminator: { kind: "jump", target: 11, ...s },
      },
      // b11: latch i++
      {
        id: 11,
        instructions: [
          { kind: "load", id: 19, slot: 2, ...s },
          { kind: "constant", id: 20, value: 1, ...s },
          { kind: "binary", id: 21, operator: "+", left: 19, right: 20, ...s },
          { kind: "store", slot: 2, value: 21, ...s },
        ],
        terminator: { kind: "jump", target: 2, ...s },
      },
      // b12: return acc
      {
        id: 12,
        instructions: [{ kind: "load", id: 22, slot: 3, ...s }],
        terminator: { kind: "return", value: 22, ...s },
      },
      // b13: trap
      { id: 13, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };

  const mod: ModuleIR = {
    records: epochRecords,
    functions: [loopFn, mutatorFn, pureFn],
  };
  assert.deepEqual(verify(mod), { ok: true });
  const sites = {
    mutatedRecordFields: new Set(["2:0"]),
    siteFieldName: new Map<string, string>(),
    visited: 0,
  };
  const result = deduplicateEpochChecks(
    loopFn,
    mod,
    100_000,
    sites,
    undefined,
    false,
  );
  assert.ok(result !== undefined);
  assert.equal(result.rewritten, 2);
  const rewrittenMod: ModuleIR = {
    records: epochRecords,
    functions: [result.fn, mutatorFn, pureFn],
  };
  assert.deepEqual(verify(rewrittenMod), { ok: true });
  // Neither b3, b5, nor b7 should remain as `record` reads inside the hot loop;
  // only the preheader init and post-mutator cold refresh read (record 2, field 0).
  const tickReads = result.fn.blocks.filter(
    (b) =>
      b.terminator.kind === "record" &&
      b.terminator.operation === "read" &&
      b.terminator.record === 2 &&
      b.terminator.field === 0,
  );
  assert.equal(
    tickReads.length,
    2,
    "expected exactly 1 preheader init read + 1 post-mutator refresh read of PropertyEpoch.propertyEpochTick",
  );
});

test("deduplicateEpochChecks refreshes at exception handler entry when a throwing call may mutate the epoch", () => {
  const epochRecords: readonly RecordLayout[] = [
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "reference", mutable: false }],
    },
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "reference", mutable: false },
        { offset: 16, type: "number", mutable: true },
      ],
    },
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "number", mutable: true }],
    },
  ];
  // Callee 1: may mutate epoch and throw (import/opaque or writes record 2 field 0).
  const throwingMutator: FunctionIR = {
    id: 1,
    name: "mutateAndThrow",
    exported: false,
    parameters: [0],
    slots: ["reference", "number"],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: 9, ...s },
          { kind: "store", slot: 1, value: 0, ...s },
          { kind: "load", id: 1, slot: 0, ...s },
        ],
        terminator: {
          kind: "record",
          operation: "write",
          object: 1,
          record: 2,
          field: 0,
          slot: 1,
          consequent: 1,
          alternate: 2,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [],
        terminator: { kind: "return", value: undefined, ...s },
      },
      { id: 2, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };
  // Function 0: checks epoch before try, calls throwingMutator inside try
  // with exception -> catchBlock (b7), and checks epoch again in both normal
  // continuation (b6) and catchBlock (b7).
  // Slots: 0=ep(ref), 1=gce(ref), 2=ce(num), 3=ref(ref), 4=t1(num), 5=t2(num), 6=exc(gen), 7=res(bool)
  const tryFn: FunctionIR = {
    id: 0,
    name: "tryCatchEpoch",
    exported: true,
    closureEnvironment: 0,
    parameters: [0],
    slots: [
      "reference",
      "reference",
      "number",
      "reference",
      "number",
      "number",
      "general",
      "boolean",
    ],
    returnType: "boolean",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "closure-environment", id: 0, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 0,
          record: 0,
          field: 0,
          slot: 1,
          consequent: 1,
          alternate: 9,
          ...s,
        },
      },
      {
        id: 1,
        instructions: [{ kind: "load", id: 1, slot: 1, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 1,
          record: 1,
          field: 1,
          slot: 2,
          consequent: 2,
          alternate: 9,
          ...s,
        },
      },
      {
        id: 2,
        instructions: [{ kind: "load", id: 2, slot: 1, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 2,
          record: 1,
          field: 0,
          slot: 3,
          consequent: 3,
          alternate: 9,
          ...s,
        },
      },
      {
        id: 3,
        instructions: [{ kind: "load", id: 3, slot: 3, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 3,
          record: 2,
          field: 0,
          slot: 4,
          consequent: 4,
          alternate: 9,
          ...s,
        },
      },
      // b4: first check + throwing call with exception -> b6
      {
        id: 4,
        instructions: [
          { kind: "load", id: 4, slot: 2, ...s },
          { kind: "load", id: 5, slot: 4, ...s },
          { kind: "binary", id: 6, operator: "===", left: 4, right: 5, ...s },
          { kind: "store", slot: 7, value: 6, ...s },
          { kind: "load", id: 7, slot: 0, ...s },
          { kind: "call", id: undefined, target: 1, arguments: [7], ...s },
        ],
        terminator: { kind: "jump", target: 8, ...s },
        exception: { target: 5, slot: 6 },
      },
      // b5: catch handler reads s3.propertyEpochTick -> s5
      {
        id: 5,
        instructions: [{ kind: "load", id: 8, slot: 3, ...s }],
        terminator: {
          kind: "record",
          operation: "read",
          object: 8,
          record: 2,
          field: 0,
          slot: 5,
          consequent: 6,
          alternate: 9,
          ...s,
        },
      },
      // b6: second check inside catch handler (s2 === s5)
      {
        id: 6,
        instructions: [
          { kind: "load", id: 9, slot: 2, ...s },
          { kind: "load", id: 10, slot: 5, ...s },
          { kind: "binary", id: 11, operator: "===", left: 9, right: 10, ...s },
          { kind: "store", slot: 7, value: 11, ...s },
        ],
        terminator: { kind: "jump", target: 8, ...s },
      },
      // b7: unused placeholder kept reachable via branch? No, keep dense: b7 is normal return
      {
        id: 7,
        instructions: [{ kind: "load", id: 12, slot: 7, ...s }],
        terminator: { kind: "return", value: 12, ...s },
      },
      // b8: merge -> return
      {
        id: 8,
        instructions: [],
        terminator: { kind: "jump", target: 7, ...s },
      },
      { id: 9, instructions: [], terminator: { kind: "trap", ...s } },
    ],
  };
  const mod: ModuleIR = {
    records: epochRecords,
    functions: [tryFn, throwingMutator],
  };
  assert.deepEqual(verify(mod), { ok: true });
  const sites = {
    mutatedRecordFields: new Set(["2:0"]),
    siteFieldName: new Map<string, string>(),
    visited: 0,
  };
  const result = deduplicateEpochChecks(
    tryFn,
    mod,
    100_000,
    sites,
    undefined,
    false,
  );
  assert.ok(result !== undefined);
  assert.equal(result.rewritten, 2);
  assert.deepEqual(
    verify({ records: epochRecords, functions: [result.fn, throwingMutator] }),
    { ok: true },
  );
  // Catch entry (exception target of the calling block) must begin a refresh
  // chain (reading record 1 field 1 then record 2 field 0).
  const callBlk = result.fn.blocks.find((b) =>
    b.instructions.some((op) => op.kind === "call" && op.target === 1),
  );
  assert.ok(callBlk !== undefined && callBlk.exception !== undefined);
  const catchEntry = result.fn.blocks[callBlk.exception.target];
  assert.ok(catchEntry !== undefined);
  assert.equal(catchEntry.terminator.kind, "record");
  assert.equal(catchEntry.terminator.record, 1);
  assert.equal(catchEntry.terminator.field, 1);
});
