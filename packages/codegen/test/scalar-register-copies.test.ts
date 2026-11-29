import assert from "node:assert/strict";
import test from "node:test";
import { emitModule } from "../src/aarch64/scalar/index.ts";
import { encode } from "../src/aarch64/isa.ts";
import type { ScalarType, FunctionIR, Instruction } from "@tint/ir/scalar";
const span = { start: 0, end: 0 };

for (const type of [
  "number",
  "boolean",
  "optional-reference",
  "string",
] satisfies ScalarType[]) {
  const pointer = type === "optional-reference" || type === "string";
  test(`leaf ${type} copies stay in their storage bank without a round trip`, () => {
    const fn: FunctionIR = {
      id: 0,
      name: "copy",
      exported: true,
      parameters: [0],
      slots: [type, type],
      returnType: type,
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { kind: "load", id: 0, slot: 0, ...span },
            { kind: "store", slot: 1, value: 0, ...span },
            { kind: "load", id: 1, slot: 1, ...span },
          ],
          terminator: { kind: "return", value: 1, ...span },
        },
      ],
    };
    const result = emitModule({ functions: [fn] }, { closedRoots: [0] });
    assert.ok(result.ok, JSON.stringify(result));
    const view = new DataView(
      result.value.code.buffer,
      result.value.code.byteOffset,
      result.value.code.byteLength,
    );
    const words = Array.from({ length: view.byteLength / 4 }, (_, index) =>
      view.getUint32(index * 4, true),
    );
    const rawRoundTrips = words.filter((word) => {
      for (let register = 16; register < 32; register++) {
        const code = encode({ op: "fmov-x-d", rd: 9, rn: register });
        assert.ok(code.ok);
        if (word === code.value) return true;
      }
      return false;
    });
    // Booleans take GP homes in leaves, so only numbers cross banks (their
    // result ABI may use x9).
    assert.equal(
      rawRoundTrips.length,
      pointer || type === "boolean" ? 0 : 1,
      "pointer and boolean copies avoid FP transfers",
    );
  });
}

test("leaf storage planning assigns distinct whole-word homes and falls back on exhausted budgets", async () => {
  const { leafStorageRegisters } =
    await import("../src/aarch64/scalar/leaf-registers.ts");
  const fn: FunctionIR = {
    id: 0,
    name: "wide",
    exported: false,
    slots: ["general"],
    parameters: [0],
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", slot: 0, id: 0, ...span }],
        terminator: { kind: "return", value: 0, ...span },
      },
    ],
  };
  const value = () => ({ offset: 32, type: "general" as const });
  const plan = leafStorageRegisters(fn, [16], value, 16, 48)?.registers;
  assert.ok(plan);
  assert.equal(plan[0], 0);
  assert.equal(plan[1], 0);
  assert.equal(
    new Set(plan.slice(2)).size,
    4,
    "tag and payload words must never share a register",
  );
  assert.equal(leafStorageRegisters(fn, [16], value, 16, 48, 0), undefined);
  assert.equal(leafStorageRegisters(fn, [16], value, 16, 8000008), undefined);
});

test("script-mode copyGeneralPair uses ldp/stp independently when only one side fits <= 504", () => {
  // Script entry with 40 extra live general slots across calls so low slots
  // sit <= 504 and high slots sit > 504 in frame memory.
  const slots: ScalarType[] = [
    "general",
    "general",
    "general",
    "optional-reference",
    ...Array.from({ length: 40 }, () => "general" as const),
  ];
  const instructions: Instruction[] = [
    { kind: "general-none", id: 0, ...span },
  ];
  for (let i = 4; i < slots.length; i++)
    instructions.push({ kind: "store", slot: i, value: 0, ...span });
  instructions.push({
    kind: "call",
    id: undefined,
    target: 1,
    arguments: [],
    ...span,
  });
  let nextId = 1;
  const callArgs: number[] = [];
  for (let i = 4; i < slots.length; i++) {
    const id = nextId++;
    instructions.push({ kind: "load", id, slot: i, ...span });
    callArgs.push(id);
  }
  const c1 = nextId++;
  instructions.push(
    { kind: "load", id: c1, slot: 42, ...span },
    { kind: "store", slot: 0, value: c1, ...span },
    // Clear stackWords cache so the subsequent load from slot 0 emits ldp.
    { kind: "call", id: undefined, target: 1, arguments: [], ...span },
  );
  const c2 = nextId++;
  instructions.push(
    { kind: "load", id: c2, slot: 0, ...span },
    { kind: "store", slot: 43, value: c2, ...span },
  );
  const retId = nextId++;
  instructions.push(
    { kind: "call", id: undefined, target: 2, arguments: callArgs, ...span },
    { kind: "load", id: retId, slot: 43, ...span },
  );
  const noop: FunctionIR = {
    id: 1,
    name: "noop",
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
  const sink: FunctionIR = {
    id: 2,
    name: "sink",
    exported: false,
    parameters: Array.from({ length: 40 }, (_, i) => i),
    slots: Array.from({ length: 40 }, () => "general" as const),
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
  const fn: FunctionIR = {
    id: 0,
    name: "mixedGeneralCopy",
    exported: false,
    scriptEntry: true,
    parameters: [0, 1, 2, 3],
    slots,
    returnType: "general",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions,
        terminator: { kind: "return", value: retId, ...span },
      },
    ],
  };
  const result = emitModule(
    { functions: [fn, noop, sink] },
    { closedRoots: [0] },
  );
  assert.ok(result.ok, JSON.stringify(result));
  const view = new DataView(
    result.value.code.buffer,
    result.value.code.byteOffset,
    result.value.code.byteLength,
  );
  const words = Array.from({ length: view.byteLength / 4 }, (_, index) =>
    view.getUint32(index * 4, true),
  );
  // 64-bit unsigned-offset STP x9, x10, [sp, #imm] has opc=10, L=0, Rn=31, Rt2=10, Rt=9.
  const isStpX9X10Sp = (word: number): boolean =>
    ((word >>> 22) & 0x3ff) === 0b1010100100 &&
    ((word >>> 10) & 0x1f) === 10 &&
    ((word >>> 5) & 0x1f) === 31 &&
    (word & 0x1f) === 9;
  // 64-bit unsigned-offset LDP x9, x10, [sp, #imm] has opc=10, L=1, Rn=31, Rt2=10, Rt=9.
  const isLdpX9X10Sp = (word: number): boolean =>
    ((word >>> 22) & 0x3ff) === 0b1010100101 &&
    ((word >>> 10) & 0x1f) === 10 &&
    ((word >>> 5) & 0x1f) === 31 &&
    (word & 0x1f) === 9;
  assert.ok(
    words.some(isStpX9X10Sp),
    "expected stp x9, x10, [sp, #imm] when copying from >504 to <=504",
  );
  assert.ok(
    words.some(isLdpX9X10Sp),
    "expected ldp x9, x10, [sp, #imm] when copying from <=504 to >504",
  );
});
