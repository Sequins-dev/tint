import assert from "node:assert/strict";
import test from "node:test";
import {
  bindForeignCalls,
  type ForeignCall,
  type ModuleIR,
  type ScalarType,
  type ReturnType,
} from "@tint/ir/scalar";
import type { CType } from "@tint/abi/c";
import {
  emitModule,
  emitModuleFromStore,
  openFragmentActor,
} from "@tint/codegen/aarch64/scalar";
import { emitModule as emitX64Module } from "@tint/codegen/x86_64/scalar";
import { darwinHostABI } from "@tint/platform/darwin/host-abi";
import { linuxX86_64HostFacts } from "@tint/platform/linux/host-abi";

const s = (
  scalar: "i8" | "u16" | "i32" | "u32" | "i64" | "u64" | "f32" | "f64",
): CType => ({
  kind: "scalar",
  scalar,
});
const pointer: CType = { kind: "pointer", pointee: s("i32") };
function record(name: string, fields: CType[]): CType {
  return {
    kind: "record",
    name,
    union: false,
    packed: false,
    alignment: 0,
    fields: fields.map((type, index) => ({ name: "f" + index, type })),
  };
}
/** One function bound to `call` with matching parameters. */
function bound(
  call: ForeignCall,
  parameters: ScalarType[],
  result: ReturnType,
): ModuleIR {
  const slots = parameters.slice();
  if (result !== "void") slots.push(result);
  const stub: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "stub",
        exported: true,
        parameters: parameters.map((_, index) => index),
        slots,
        returnType: result,
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions:
              result === "void"
                ? []
                : [
                    {
                      kind: "load",
                      id: 0,
                      slot: parameters.length,
                      start: 0,
                      end: 0,
                    },
                  ],
            terminator: {
              kind: "return",
              value: result === "void" ? undefined : 0,
              start: 0,
              end: 0,
            },
          },
        ],
      },
    ],
  };
  const module = bindForeignCalls(stub, [{ function: 0, call }]);
  if (!module.ok) throw new Error(module.error);
  return module.value;
}
function imports(module: ModuleIR): string[] {
  const emitted = emitModule(module, { hostABI: darwinHostABI() });
  assert.ok(emitted.ok, JSON.stringify(emitted));
  // A leaf call is never a safepoint.
  for (const table of emitted.value.stackMaps) assert.equal(table.entries, 0);
  return emitted.value.imports.map((reference) =>
    reference.target.kind === "import" ? reference.target.name : "?",
  );
}

test("c-calls import their symbol, capture errno and emit no safepoints", () => {
  const write = bound(
    {
      symbol: "write",
      signature: {
        parameters: [s("i32"), pointer, s("u64")],
        result: s("i64"),
        fixedParameters: 3,
        callClass: "leaf",
        errno: "negated-result",
      },
      operands: ["number", "bytes", "number"],
      result: "number",
    },
    ["number", "Uint8Array", "number"],
    "number",
  );
  assert.deepEqual(imports(write), ["_write", "___error"]);
});

test("typed fragment packets preserve near and far foreign relocations", () => {
  const module = bound(
    {
      symbol: "write",
      signature: {
        parameters: [s("i32"), pointer, s("u64")],
        result: s("i64"),
        fixedParameters: 3,
        callClass: "leaf",
        errno: "negated-result",
      },
      operands: ["number", "bytes", "number"],
      result: "number",
    },
    ["number", "Uint8Array", "number"],
    "number",
  );
  for (const farAddresses of [false, true]) {
    const options = { hostABI: darwinHostABI(), farAddresses };
    const functions = module.functions.slice();
    const emitted = emitModuleFromStore(
      module,
      {
        get: (id) => functions[id]!,
        put: (fn) => {
          functions[fn.id] = fn;
        },
        release: () => {},
      },
      options,
      {
        ranges: [{ first: 0, end: 1 }],
        execute: (input, forms, ranges, publish) => {
          const packet = openFragmentActor(input, options)(forms, ranges[0]!);
          assert.ok(packet);
          publish(packet);
          return true;
        },
      },
    );
    assert.deepEqual(emitted, emitModule(module, options));
  }
});

test("typed fragment packets preserve foreign callback thunks and remap slots canonically", () => {
  const cbI32 = {
    parameters: [s("i32")],
    result: s("i32"),
    fixedParameters: 1,
    callClass: "leaf" as const,
    errno: "none" as const,
  };
  const cbI64 = {
    parameters: [s("i64")],
    result: s("i64"),
    fixedParameters: 1,
    callClass: "leaf" as const,
    errno: "none" as const,
  };
  const module: ModuleIR = {
    records: [],
    functions: [
      {
        id: 0,
        name: "cb_first",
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
                id: 0,
                kind: "c-memory",
                access: {
                  operation: "callback-address",
                  type: { kind: "void" },
                  offset: 0,
                  minimum: 0,
                  callback: cbI32,
                  slot: 0,
                },
                arguments: [],
                start: 0,
                end: 0,
              },
            ],
            terminator: { kind: "return", value: 0, start: 0, end: 0 },
          },
        ],
      },
      {
        id: 1,
        name: "cb_second",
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
                id: 0,
                kind: "c-memory",
                access: {
                  operation: "callback-address",
                  type: { kind: "void" },
                  offset: 0,
                  minimum: 0,
                  callback: cbI64,
                  slot: 1,
                },
                arguments: [],
                start: 0,
                end: 0,
              },
              {
                id: 1,
                kind: "c-memory",
                access: {
                  operation: "runtime-callback-address",
                  type: { kind: "void" },
                  offset: 0,
                  minimum: 0,
                  callback: cbI32,
                },
                arguments: [],
                start: 0,
                end: 0,
              },
              {
                id: 2,
                kind: "binary",
                operator: "+",
                left: 0,
                right: 1,
                start: 0,
                end: 0,
              },
            ],
            terminator: { kind: "return", value: 2, start: 0, end: 0 },
          },
        ],
      },
    ],
  };
  const options = { hostABI: darwinHostABI() };
  const functions = module.functions.slice();
  const emitted = emitModuleFromStore(
    module,
    {
      get: (id) => functions[id]!,
      put: (fn) => {
        functions[fn.id] = fn;
      },
      release: () => {},
    },
    options,
    {
      ranges: [
        { first: 0, end: 1 },
        { first: 1, end: 2 },
      ],
      execute: (input, forms, ranges, publish) => {
        const actor = openFragmentActor(input, options);
        // Submit range 1 before range 0 to verify canonical global slot remapping.
        const second = actor(forms, ranges[1]!);
        const first = actor(forms, ranges[0]!);
        assert.ok(first && second);
        publish(second);
        publish(first);
        return true;
      },
    },
  );
  assert.deepEqual(emitted, emitModule(module, options));
});

test("every argument class and record result lowers on the target ABI", () => {
  const big = record("big", [s("i64"), s("i64"), s("i64")]),
    hfa = record("hfa", [s("f32"), s("f32"), s("f32")]),
    pair = record("pair", [s("i64"), s("i32")]);
  const parameters: CType[] = [
    s("i8"),
    s("u16"),
    s("u32"),
    s("f32"),
    s("f64"),
    pair,
    hfa,
    big,
  ];
  // Fill the X registers so later integers and records go to the stack.
  for (let i = 0; i < 6; i++) parameters.push(s("i64"));
  parameters.push(pair, s("i8"), s("f64"));
  const operands = parameters.map((type) =>
    type.kind === "record" ? ("record" as const) : ("number" as const),
  );
  for (const result of [pair, hfa, big]) {
    const module = bound(
      {
        symbol: "probe",
        signature: {
          parameters,
          result,
          fixedParameters: parameters.length - 2,
          callClass: "leaf",
          errno: "none",
        },
        operands,
        result: "record",
      },
      [
        ...operands.map((form): ScalarType =>
          form === "record" ? "Uint8Array" : "number",
        ),
        "Uint8Array",
      ],
      "void",
    );
    assert.deepEqual(imports(module), ["_probe"]);
  }
});

test("targets without a C calling convention reject c-calls", () => {
  const module = bound(
    {
      symbol: "getpid",
      signature: {
        parameters: [],
        result: s("i32"),
        fixedParameters: 0,
        callClass: "leaf",
        errno: "none",
      },
      operands: [],
      result: "number",
    },
    [],
    "number",
  );
  const { c: _, ...withoutC } = darwinHostABI();
  const emitted = emitModule(module, { hostABI: withoutC });
  assert.equal(emitted.ok, false);
  if (!emitted.ok) assert.match(emitted.error.message, /C calling convention/);
});

test("import call sites stay exact when a function is re-emitted with long branches", () => {
  const span = { start: 0, end: 0 };
  // A c-call before over 1 MiB of code inside a conditional: the function
  // first emits compact branches, then rolls back and re-emits long ones.
  const body: ModuleIR["functions"][number]["blocks"][number]["instructions"][number][] =
    [
      {
        kind: "c-call",
        id: 2,
        arguments: [],
        call: {
          symbol: "getpid",
          signature: {
            parameters: [],
            result: s("i32"),
            fixedParameters: 0,
            callClass: "leaf",
            errno: "none",
          },
          operands: [],
          result: "number",
        },
        ...span,
      },
      { kind: "store", slot: 1, value: 2, ...span },
    ];
  for (let index = 0; index < 90000; index++) {
    body.push({
      kind: "constant",
      id: 1000000 + index,
      value: index + 0.5,
      ...span,
    });
    body.push({ kind: "store", slot: 1, value: 1000000 + index, ...span });
  }
  const module: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "far",
        exported: true,
        parameters: [0, 1],
        slots: ["boolean", "number"],
        returnType: "number",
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
            instructions: body,
            terminator: { kind: "jump", target: 2, ...span },
          },
          {
            id: 2,
            instructions: [{ kind: "load", id: 1, slot: 1, ...span }],
            terminator: { kind: "return", value: 1, ...span },
          },
        ],
      },
    ],
  };
  const emitted = emitModule(module, { hostABI: darwinHostABI() });
  assert.ok(emitted.ok, JSON.stringify(emitted).slice(0, 400));
  assert.ok((emitted.value.functions[0]?.byteLength ?? 0) > 1 << 20);
  const references = emitted.value.imports;
  assert.equal(references.length, 1);
  const view = new DataView(
    emitted.value.code.buffer,
    emitted.value.code.byteOffset,
  );
  // ADR x16 starts the recorded import sequence.
  const word = view.getUint32(references[0]!.offset, true);
  assert.equal((word & 0x9f00001f) >>> 0, 0x10000010);
});

test("an int64 loop counter passed as a C integer stays int64 (no double round trip)", () => {
  // let sum = 0; for (let i = 0; i < n; i++) sum += abs(i); return sum;
  // with i an integer slot: the argument is range-checked from its int64
  // (sxtw; cmp) and i + 1 stays an integer add.
  const at = { start: 0, end: 0 };
  const call: ForeignCall = {
    symbol: "abs",
    signature: {
      parameters: [s("i32")],
      result: s("i32"),
      fixedParameters: 1,
      callClass: "leaf",
      errno: "none",
    },
    operands: ["number"],
    result: "number",
  };
  const module: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "loop",
        exported: true,
        parameters: [0],
        slots: ["number", "number", "number"],
        integerSlots: [1],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 0, ...at },
              { kind: "store", slot: 1, value: 0, ...at },
              { kind: "store", slot: 2, value: 0, ...at },
            ],
            terminator: { kind: "jump", target: 1, ...at },
          },
          {
            id: 1,
            instructions: [
              { kind: "load", id: 1, slot: 1, ...at },
              { kind: "load", id: 2, slot: 0, ...at },
              {
                kind: "binary",
                id: 3,
                operator: "<",
                left: 1,
                right: 2,
                ...at,
              },
            ],
            terminator: {
              kind: "branch",
              condition: 3,
              consequent: 2,
              alternate: 3,
              ...at,
            },
          },
          {
            id: 2,
            instructions: [
              { kind: "load", id: 4, slot: 1, ...at },
              { kind: "c-call", call, id: 5, arguments: [4], ...at },
              { kind: "load", id: 6, slot: 2, ...at },
              {
                kind: "binary",
                id: 7,
                operator: "+",
                left: 6,
                right: 5,
                ...at,
              },
              { kind: "store", slot: 2, value: 7, ...at },
              { kind: "constant", id: 8, value: 1, ...at },
              {
                kind: "binary",
                id: 9,
                operator: "+",
                left: 4,
                right: 8,
                ...at,
              },
              { kind: "store", slot: 1, value: 9, ...at },
            ],
            terminator: { kind: "jump", target: 1, ...at },
          },
          {
            id: 3,
            instructions: [{ kind: "load", id: 10, slot: 2, ...at }],
            terminator: { kind: "return", value: 10, ...at },
          },
        ],
      },
    ],
  };
  const emitted = emitModule(module, { hostABI: darwinHostABI() });
  assert.ok(emitted.ok, JSON.stringify(emitted));
  const bytes = emitted.value.code,
    words = new Uint32Array(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    );
  const has = (mask: number, pattern: number): boolean =>
    words.some((word) => (word & mask) >>> 0 === pattern);
  // sxtw xd, wn (sbfm xd, xn, #0, #31): the i32 range check.
  assert.ok(has(0xfffffc00, 0x93407c00), "sxtw");
  // No conversion of the counter back from a double: neither the
  // argument (fcvtzs w, d) nor i + 1 (fcvtzs x, d). The loop test still
  // converts i to compare it with the double n.
  assert.ok(!has(0xfffffc00, 0x1e780000), "fcvtzs w, d");
  assert.ok(!has(0xfffffc00, 0x9e780000), "fcvtzs x, d");
});

test("x86-64 retains may-callback c-call return-pc safepoint labels across endScope", () => {
  const module = bound(
    {
      symbol: "invoke_cb",
      signature: {
        parameters: [],
        result: s("i32"),
        fixedParameters: 0,
        callClass: "may-callback",
        errno: "none",
      },
      operands: ["bytes", "callback"],
      result: "number",
      mayCallback: true,
      callbacks: [],
    },
    ["Uint8Array", "reference"],
    "number",
  );
  const emitted = emitX64Module(module, linuxX86_64HostFacts());
  assert.ok(emitted.ok, JSON.stringify(emitted));
  assert.ok(emitted.value.stackMaps.length > 0);
});
