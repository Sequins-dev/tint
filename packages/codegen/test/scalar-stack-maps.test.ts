// Precise stack maps: each call that may collect lists exactly the frame
// words holding references live across it, so a slot dead at one safepoint
// and live at another, a temporary spanning one call, and a slot read only by
// an exception handler each appear where (and only where) they must.
import assert from "node:assert/strict";
import test from "node:test";
import { verify, type ModuleIR } from "@tint/ir/scalar";
import {
  decodeStackMaps,
  emitModule,
  type DecodedSafepoint,
  type NativeModule,
} from "../src/aarch64/scalar/index.ts";
import {
  createCompactByteStackMapBuilder,
  encodeStackMapTable,
  encodeWideStackMapTable,
} from "../src/scalar/stack-maps.ts";
import {
  emitFrameStackMaps,
  frameStackMaps,
} from "../src/x86_64/scalar/stack-maps.ts";
import {
  nativeStackMapMagic,
  nativeStackMapCompactByteVersion,
  nativeStackMapCompactVersion,
  nativeStackMapWideVersion,
} from "@tint/abi/host";
const s = { start: 0, end: 0 };
const record = {
  byteLength: 32,
  fields: [{ offset: 16, type: "number" as const, mutable: true }],
};
/** Allocates and returns a record (the collecting callee). */
const allocate = {
  id: 1,
  name: "allocate",
  exported: false,
  parameters: [],
  slots: [],
  returnType: "reference" as const,
  entry: 0,
  blocks: [
    {
      id: 0,
      instructions: [
        { kind: "constant" as const, id: 0, value: 1, ...s },
        {
          kind: "record-new" as const,
          id: 1,
          record: 0,
          arguments: [0],
          ...s,
        },
      ],
      terminator: { kind: "return" as const, value: 1, ...s },
    },
  ],
};
function call(id: number | undefined) {
  return { kind: "call" as const, id, target: 1, arguments: [], ...s };
}
/** The collecting call sites of function 0, in code order. */
function sites(native: NativeModule): DecodedSafepoint[] {
  const fn = native.functions[0]!;
  return (decodeStackMaps(native) ?? []).filter(
    (site) =>
      site.offset > fn.offset && site.offset <= fn.offset + fn.byteLength,
  );
}
function emit(module: ModuleIR, precise = true): NativeModule {
  assert.deepEqual(verify(module), { ok: true });
  const emitted = emitModule(module, {
    aliasSlotLoads: false,
    preciseStackMaps: precise,
  });
  assert.ok(emitted.ok, JSON.stringify(emitted));
  return emitted.value;
}

test("a slot is listed at the safepoints it is live across, not after its last read", () => {
  const module: ModuleIR = {
    records: [record],
    functions: [
      {
        id: 0,
        name: "caller",
        exported: true,
        parameters: [0],
        slots: ["reference"],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              call(1),
              { kind: "load", id: 2, slot: 0, ...s },
              call(3),
            ],
            terminator: { kind: "return", value: 2, ...s },
          },
        ],
      },
      allocate,
    ],
  };
  const native = emit(module),
    [first, second] = sites(native),
    roots = native.functions[0]!.frameRoots!;
  assert.ok(first && second);
  // The parameter slot is read after the first call only; the loaded value
  // (a temporary) carries it across the second.
  assert.equal(first.references.length, 1);
  assert.equal(second.references.length, 1);
  assert.notEqual(first.references[0], second.references[0]);
  for (const word of [...first.references, ...second.references])
    assert.ok(roots.references.includes(word));
  // The conservative regime lists every root word at both.
  const conservative = sites(emit(module, false));
  for (const site of conservative)
    assert.deepEqual(site.references, roots.references);
});

test("a temporary is listed only at the calls inside its lifetime", () => {
  const module: ModuleIR = {
    records: [record],
    functions: [
      {
        id: 0,
        name: "caller",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [call(0), call(1), call(2)],
            terminator: { kind: "return", value: 1, ...s },
          },
        ],
      },
      allocate,
    ],
  };
  const [first, second, third] = sites(emit(module));
  assert.ok(first && second && third);
  assert.deepEqual(first.references, []);
  // Result 1 spans the third call only.
  assert.deepEqual(second.references, []);
  assert.equal(third.references.length, 1);
});

test("a slot read only by an exception handler is listed at calls that may throw", () => {
  const module: ModuleIR = {
    records: [record],
    functions: [
      {
        id: 0,
        name: "caller",
        exported: true,
        parameters: [0],
        slots: ["reference", "reference", "general"],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...s },
              { kind: "store", slot: 1, value: 0, ...s },
              call(1),
            ],
            terminator: { kind: "return", value: 1, ...s },
            exception: { target: 1, slot: 2 },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 2, slot: 1, ...s }],
            terminator: { kind: "return", value: 2, ...s },
          },
        ],
      },
      allocate,
    ],
  };
  const native = emit(module),
    [site] = sites(native);
  assert.ok(site);
  // Slot 1 holds the parameter's value for the handler; the normal path
  // never reads it again.
  assert.equal(site.references.length, 1);
  assert.ok(
    native.functions[0]!.frameRoots!.references.includes(site.references[0]!),
  );
});

test("a slot a later guarded read overwrites is not a root while dead", () => {
  // Slot 1 holds a stale reference across the call; the record read after
  // it writes slot 1 on success and traps otherwise, so the stale value is
  // dead at the call. When the failure edge reads slot 1, it stays live.
  const holder = {
    byteLength: 32,
    fields: [{ offset: 16, type: "reference" as const, mutable: true }],
  };
  function module(alternateReads: boolean): ModuleIR {
    return {
      records: [record, holder],
      functions: [
        {
          id: 0,
          name: "caller",
          exported: true,
          parameters: [0],
          slots: ["reference", "reference"],
          returnType: "reference",
          entry: 0,
          blocks: [
            {
              id: 0,
              instructions: [
                { kind: "load", id: 0, slot: 0, ...s },
                { kind: "store", slot: 1, value: 0, ...s },
                call(1),
                { kind: "load", id: 2, slot: 0, ...s },
              ],
              terminator: {
                kind: "record",
                object: 2,
                record: 1,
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
              instructions: [{ kind: "load", id: 3, slot: 1, ...s }],
              terminator: { kind: "return", value: 3, ...s },
            },
            alternateReads
              ? {
                  id: 2,
                  instructions: [{ kind: "load", id: 4, slot: 1, ...s }],
                  terminator: { kind: "return", value: 4, ...s },
                }
              : { id: 2, instructions: [], terminator: { kind: "trap", ...s } },
          ],
        },
        allocate,
      ],
    };
  }
  const [dead] = sites(emit(module(false))),
    [kept] = sites(emit(module(true)));
  assert.ok(dead && kept);
  // Slot 1 (in a frame word or a callee-saved register) is listed only when
  // the failure edge reads it; the parameter is listed at both.
  const roots = (site: DecodedSafepoint): number =>
    site.references.length + site.registers.length;
  assert.equal(roots(dead), 1);
  assert.equal(roots(kept), 2);
});

test("a register-homed reference stays in its register across calls", () => {
  const module: ModuleIR = {
    records: [record],
    functions: [
      {
        id: 0,
        name: "caller",
        exported: true,
        parameters: [0],
        slots: ["reference"],
        returnType: "reference",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              call(1),
              { kind: "load", id: 2, slot: 0, ...s },
              call(3),
              { kind: "load", id: 4, slot: 0, ...s },
            ],
            terminator: { kind: "return", value: 4, ...s },
          },
        ],
      },
      allocate,
    ],
  };
  const native = emit(module),
    [first, second] = sites(native);
  assert.ok(first && second);
  // The parameter slot takes a callee-saved home, live across both calls:
  // each map lists its register and the frame's save of it, not a word.
  const register = first.registers[0];
  assert.ok(register !== undefined && register >= 22 && register <= 28);
  for (const site of [first, second]) {
    assert.deepEqual(site.registers, [register]);
    assert.deepEqual(site.references, []);
    assert.deepEqual(
      site.saves.map((save) => save.register),
      [register],
    );
  }
  // Only epilogues reload the register, from its save slot: calls are not
  // followed by reloads from the slot's frame word.
  const fn = native.functions[0]!,
    view = new DataView(
      native.code.buffer,
      native.code.byteOffset,
      native.code.byteLength,
    );
  let loads = 0;
  for (let at = fn.offset; at < fn.offset + fn.byteLength; at += 4) {
    const word = view.getUint32(at, true);
    // LDR Xr, [SP, #imm] (64-bit, unsigned offset).
    if ((word & 0xffc003ff) >>> 0 === (0xf94003e0 | register) >>> 0) {
      loads++;
      assert.equal(((word >>> 10) & 0xfff) * 8, first.saves[0]!.offset);
    }
  }
  assert.ok(loads >= 1);
});

test("callers of the root-head binding save every callee-saved register", () => {
  const module: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "collect",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "call", id: 0, target: 1, arguments: [], ...s },
            ],
            terminator: { kind: "return", value: 0, ...s },
          },
        ],
      },
      {
        id: 1,
        name: "currentRootHead",
        exported: false,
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
                operation: "root-head",
                id: 0,
                arguments: [],
                ...s,
              },
            ],
            terminator: { kind: "return", value: 0, ...s },
          },
        ],
      },
    ],
  };
  const native = emit(module),
    [site] = decodeStackMaps(native) ?? [];
  assert.ok(site);
  // The walk starts at the caller: its map at the binding's return address
  // describes saves of all of x19..x28.
  assert.deepEqual(
    site.saves.map((save) => save.register),
    [19, 20, 21, 22, 23, 24, 25, 26, 27, 28],
  );
  assert.deepEqual(site.registers, []);
});

/** Table words as module bytes at `tableOffset`, decoded. */
function decodeTable(words: readonly number[], tableOffset = 0) {
  const code = new Uint8Array(tableOffset + words.length * 8),
    view = new DataView(code.buffer);
  words.forEach((word, index) => {
    assert.ok(Number.isSafeInteger(word) && word >= 0, String(word));
    view.setBigUint64(tableOffset + index * 8, BigInt(word), true);
  });
  return decodeStackMaps({
    code,
    stackMaps: [{ codeOffset: 100, tableOffset }],
  });
}

test("wide tables intern numeric maps without serializing them as text", () => {
  const first = [64, 2, 8, 16, 0, 0];
  const equal = first.slice();
  const different = [64, 2, 8, 24, 0, 0];
  for (const map of [first, equal, different])
    Object.defineProperty(map, "join", {
      value: () => {
        throw Error("stack maps need no textual key");
      },
    });
  assert.deepEqual(
    encodeWideStackMapTable([
      { offset: 5, start: 0, map: first },
      { offset: 13, start: 8, map: equal },
      { offset: 19, start: 16, map: different },
    ]),
    [
      nativeStackMapMagic,
      nativeStackMapWideVersion,
      3,
      5,
      9,
      13,
      9,
      19,
      15,
      64,
      2,
      8,
      16,
      0,
      0,
      64,
      2,
      8,
      24,
      0,
      0,
    ],
  );
});

test("compact tables group safepoints by function, keep exact maps and reject duplicates", () => {
  // Function at 0: frame 32, saves x22 at sp + 8, holds a reference in it.
  const held = [32, 1, 16, 0, 2 ** 3 + 2 ** 13, 8];
  const words = encodeStackMapTable(
    [
      { offset: 40, start: 0, map: held },
      { offset: 8, start: 0, map: held },
      { offset: 64, start: 48, map: [48, 0, 1, 16, 0] },
    ],
    96,
  );
  assert.ok(words);
  assert.deepEqual(words.slice(0, 3), [
    nativeStackMapMagic,
    nativeStackMapCompactVersion,
    2,
  ]);
  const register = {
    frameBytes: 32,
    references: [16],
    generals: [],
    registers: [22],
    saves: [{ register: 22, offset: 8 }],
  };
  assert.deepEqual(decodeTable(words, 96), [
    { offset: 108, ...register },
    { offset: 140, ...register },
    {
      offset: 164,
      frameBytes: 48,
      references: [],
      generals: [16],
      registers: [],
      saves: [],
    },
  ]);
  assert.equal(
    encodeStackMapTable(
      [
        { offset: 8, start: 0, map: [16, 0, 0, 0] },
        { offset: 8, start: 0, map: [16, 0, 0, 0] },
      ],
      64,
    ),
    undefined,
  );
  // A function's maps must agree on its frame.
  assert.equal(
    encodeStackMapTable(
      [
        { offset: 8, start: 0, map: [16, 0, 0, 0] },
        { offset: 12, start: 0, map: [32, 0, 0, 0] },
      ],
      64,
    ),
    undefined,
  );
});

test("long-lived words are encoded once as runs, so maps of growing live sets stay linear", () => {
  // An initializer-like function: safepoint k keeps every word defined
  // before it live (word i from safepoint i on), plus one short-lived word.
  const count = 400,
    entries: { offset: number; start: number; map: number[] }[] = [];
  let listed = 0;
  for (let k = 0; k < count; k++) {
    const references: number[] = [];
    for (let word = 0; word <= k; word++) references.push(16 + word * 8);
    if (k % 2 === 0) references.push(16 + 1000 * 8);
    references.sort((left, right) => left - right);
    listed += references.length;
    entries.push({
      offset: 4 + k * 4,
      start: 0,
      map: [16 * 1024, references.length, ...references, 0, 0],
    });
  }
  const words = encodeStackMapTable(entries, count * 4 + 64);
  assert.ok(words);
  // Full-word maps would need a word per listed offset; runs need a few
  // bytes per word.
  assert.ok(words.length * 8 < listed / 10, String(words.length));
  const decoded = decodeTable(words, count * 4 + 64);
  assert.ok(decoded);
  assert.equal(decoded.length, count);
  for (let k = 0; k < count; k++)
    assert.deepEqual(
      decoded[k]?.references,
      entries[k]!.map.slice(2, 2 + entries[k]!.map[1]!),
    );
});

test("modules whose offsets reach 2^32 switch to wide tables", () => {
  const small = [48, 0, 1, 16, 0];
  const far = 2 ** 32 + 8;
  const words = encodeStackMapTable(
    [
      { offset: 8, start: 0, map: small },
      { offset: far, start: far - 8, map: small },
    ],
    far + 64,
  );
  assert.ok(words);
  assert.deepEqual(words.slice(0, 3), [
    nativeStackMapMagic,
    nativeStackMapWideVersion,
    2,
  ]);
  // Header, two words per entry, then the shared map once.
  assert.equal(words.length, 3 + 2 * 2 + small.length);
  assert.deepEqual(words.slice(3, 7), [8, 7, far, 7]);
  const decoded = decodeTable(words);
  assert.deepEqual(
    decoded?.map((site) => [site.offset, site.frameBytes, site.generals]),
    [
      [108, 48, [16]],
      [100 + far, 48, [16]],
    ],
  );
});

test("wide tables reject unrepresentable return offsets", () => {
  const offset = Number.MAX_SAFE_INTEGER + 1;
  assert.equal(
    encodeStackMapTable(
      [{ offset, start: offset - 8, map: [48, 0, 0, 0] }],
      offset + 16,
    ),
    undefined,
  );
});

test("x86-64 emitFrameStackMaps matches bitset, fallback heapsort, non-contiguous and handler paths", () => {
  // 24 reference slots + 4 general slots + 1 exception slot (slot 28).
  const refCount = 24;
  const genCount = 4;
  const totalSlots = refCount + genCount + 1;
  const slotTypes: ("reference" | "general")[] = [
    ...Array<"reference">(refCount).fill("reference"),
    ...Array<"general">(genCount).fill("general"),
    "general",
  ];
  // Assign scrambled 8-byte-aligned negative frame offsets so sorting is nontrivial.
  const frameBytes = 512;
  const slots = Array.from(
    { length: totalSlots },
    (_, i) => -8 * (((i * 7 + 3) % totalSlots) + 1),
  );
  // Block 0: call at 0 (all 28 slots live via block 1 & handler block 2),
  // then loads half the slots, call at 15, jump to block 1.
  // Block 1: call at 0, loads remaining slots, return.
  // Block 2 (handler for both block 0 and block 1): reads slot 0 & slot 24, return.
  type Op =
    ModuleIR["functions"][number]["blocks"][number]["instructions"][number];
  const b0Ops: Op[] = [call(100)];
  for (let i = 0; i < 12; i++)
    b0Ops.push({ kind: "load", id: 200 + i, slot: i, ...s });
  b0Ops.push(call(101));
  const b1Ops: Op[] = [call(102)];
  for (let i = 12; i < refCount + genCount; i++)
    b1Ops.push({ kind: "load", id: 300 + i, slot: i, ...s });
  const b2Ops: Op[] = [
    { kind: "load", id: 400, slot: 0, ...s },
    { kind: "load", id: 401, slot: refCount, ...s },
  ];
  const fn: ModuleIR["functions"][number] = {
    id: 0,
    name: "big",
    exported: true,
    parameters: Array.from({ length: refCount + genCount }, (_, i) => i),
    slots: slotTypes,
    returnType: "reference",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: b0Ops,
        terminator: { kind: "jump", target: 1, ...s },
        exception: { target: 2, slot: totalSlots - 1 },
      },
      {
        id: 1,
        instructions: b1Ops,
        terminator: { kind: "return", value: 300 + 12, ...s },
        exception: { target: 2, slot: totalSlots - 1 },
      },
      {
        id: 2,
        instructions: b2Ops,
        terminator: { kind: "return", value: 400, ...s },
      },
    ],
  };
  assert.deepEqual(verify({ records: [record], functions: [fn, allocate] }), {
    ok: true,
  });
  const homes = new Map<number, number>();
  const types = new Map<number, "reference" | "general">();
  const contiguousSites = [
    { block: 0, index: 0, label: "s0" },
    { block: 0, index: 13, label: "s1" },
    { block: 1, index: 0, label: "s2" },
  ];
  const nonContiguousSites = [
    contiguousSites[0]!,
    contiguousSites[2]!,
    contiguousSites[1]!,
  ];
  const contiguousMaps = frameStackMaps(
    fn,
    "fn0",
    frameBytes,
    slots,
    homes,
    types,
    contiguousSites,
  );
  const nonContiguousMaps = frameStackMaps(
    fn,
    "fn0",
    frameBytes,
    slots,
    homes,
    types,
    nonContiguousSites,
  );
  assert.deepEqual(nonContiguousMaps[0]!.map, contiguousMaps[0]!.map);
  assert.deepEqual(nonContiguousMaps[1]!.map, contiguousMaps[2]!.map);
  assert.deepEqual(nonContiguousMaps[2]!.map, contiguousMaps[1]!.map);
  // Site s0 has all 24 references + 4 generals sorted ascending.
  const expectedRefs = slots
    .slice(0, refCount)
    .map((o) => frameBytes + o)
    .sort((a, b) => a - b);
  const expectedGens = slots
    .slice(refCount, refCount + genCount)
    .map((o) => frameBytes + o)
    .sort((a, b) => a - b);
  assert.deepEqual(contiguousMaps[0]!.map, [
    frameBytes,
    refCount,
    ...expectedRefs,
    genCount,
    ...expectedGens,
    0,
  ]);
  // Site s2 has slots 12..23 + slot 0 (from shared exception handler) as refs.
  const expectedS2Refs = [0, ...Array.from({ length: 12 }, (_, i) => 12 + i)]
    .map((slot) => frameBytes + slots[slot]!)
    .sort((a, b) => a - b);
  assert.deepEqual(contiguousMaps[2]!.map, [
    frameBytes,
    expectedS2Refs.length,
    ...expectedS2Refs,
    genCount,
    ...expectedGens,
    0,
  ]);
  // Trigger the heapsort fallback path (>16 refs + unaligned transition root).
  const fallbackSites = [
    { block: 0, index: 0, label: "fb", transitionRoots: [-4] },
  ];
  const streamed: number[][] = [];
  emitFrameStackMaps(
    fn,
    frameBytes,
    slots,
    homes,
    types,
    fallbackSites,
    undefined,
    (_label, map) => {
      streamed.push(map.slice());
    },
  );
  const expectedFbRefs = [...expectedRefs, frameBytes - 4].sort(
    (a, b) => a - b,
  );
  assert.deepEqual(streamed[0], [
    frameBytes,
    expectedFbRefs.length,
    ...expectedFbRefs,
    genCount,
    ...expectedGens,
    0,
  ]);
});

test("byte-granular compact stack maps compress x86-64 non-4-byte return offsets", () => {
  const builder = createCompactByteStackMapBuilder();
  const fn0Entries = [];
  let listed = 0;
  for (let k = 0; k < 64; k++) {
    const refs = [8, 16, 24, 32, 40, 48, 56, 64];
    if (k % 2 === 0) refs.push(72);
    listed += refs.length;
    fn0Entries.push({
      start: 3,
      offset: 3 + 5 + k * 7,
      map: [128, refs.length, ...refs, 1, 80, 0],
    });
  }
  builder.addFunction(3, fn0Entries);
  builder.addFunction(1001, [
    { start: 1001, offset: 1006, map: [64, 1, 16, 1, 32, 0] },
    { start: 1001, offset: 1013, map: [64, 0, 1, 32, 0] },
  ]);
  const tableOffset = 2048;
  const plan = builder.finish(tableOffset);
  const words: number[] = [];
  plan.forEachWord((w) => words.push(w));
  assert.equal(words.length, plan.wordLength);
  assert.deepEqual(words.slice(0, 3), [
    nativeStackMapMagic,
    nativeStackMapCompactByteVersion,
    2,
  ]);
  assert.ok(words.length * 8 < listed * 2, String(words.length));
  const decoded = decodeTable(words, tableOffset);
  assert.ok(decoded);
  assert.equal(decoded.length, fn0Entries.length + 2);
  assert.ok(decoded.some((site) => site.offset % 4 !== 0));
  for (let k = 0; k < fn0Entries.length; k++) {
    assert.equal(decoded[k]?.offset, 100 + fn0Entries[k]!.offset);
    assert.equal(decoded[k]?.frameBytes, 128);
    assert.deepEqual(
      decoded[k]?.references,
      fn0Entries[k]!.map.slice(2, 2 + fn0Entries[k]!.map[1]!),
    );
    assert.deepEqual(decoded[k]?.generals, [80]);
  }
  assert.equal(decoded[fn0Entries.length]?.offset, 100 + 1006);
  assert.deepEqual(decoded[fn0Entries.length]?.references, [16]);
  assert.deepEqual(decoded[fn0Entries.length]?.generals, [32]);
  assert.equal(decoded[fn0Entries.length + 1]?.offset, 100 + 1013);
  assert.deepEqual(decoded[fn0Entries.length + 1]?.references, []);
  assert.deepEqual(decoded[fn0Entries.length + 1]?.generals, [32]);
});
