import test from "node:test";
import assert from "node:assert/strict";
import { emitModule } from "@tint/codegen/aarch64/scalar";
import type { ModuleIR } from "@tint/ir/scalar";

const span = { start: 1, end: 2 };
const module: ModuleIR = {
  functions: [
    {
      id: 0,
      name: "choose",
      exported: true,
      parameters: [],
      slots: [],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [{ kind: "constant", id: 0, value: true, ...span }],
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
          instructions: [{ kind: "constant", id: 1, value: 19, ...span }],
          terminator: { kind: "return", value: 1, ...span },
        },
        {
          id: 2,
          instructions: [{ kind: "constant", id: 2, value: 42, ...span }],
          terminator: { kind: "return", value: 2, ...span },
        },
      ],
    },
  ],
};

test("debug frame pointers exclude prologue and each return teardown without changing code", () => {
  const plain = emitModule(module),
    debug = emitModule(module, { maxByteLength: 0xffffffff, debugSpans: true });
  assert.ok(plain.ok, plain.ok ? "" : plain.error.message);
  assert.ok(debug.ok, debug.ok ? "" : debug.error.message);
  assert.deepEqual(debug.value.code, plain.value.code);
  assert.equal(plain.value.functions[0]?.debugFrame, undefined);
  const fn = debug.value.functions[0]!,
    frame = fn.debugFrame!;
  assert.ok(frame);
  assert.equal(frame.register, 29);
  assert.ok(frame.contextOffset < 0 && frame.contextOffset >= -fn.frameBytes);
  assert.ok(frame.resultOffset < 0 && frame.resultOffset >= -fn.frameBytes);
  assert.notEqual(frame.contextOffset, frame.resultOffset);
  assert.equal(frame.ranges.length, 2);
  assert.ok(frame.ranges[0]!.offset > fn.offset);
  const code = new DataView(
    debug.value.code.buffer,
    debug.value.code.byteOffset,
    debug.value.code.byteLength,
  );
  let returns = 0,
    previousEnd = fn.offset;
  for (const range of frame.ranges) {
    assert.ok(range.offset >= previousEnd && range.byteLength > 0);
    previousEnd = range.offset + range.byteLength;
    assert.ok(previousEnd <= fn.offset + fn.byteLength);
    for (let at = range.offset; at < previousEnd; at += 4)
      assert.notEqual(code.getUint32(at, true), 0xd65f03c0);
  }
  for (let at = fn.offset; at < fn.offset + fn.byteLength; at += 4) {
    if (code.getUint32(at, true) === 0xd65f03c0) {
      returns++;
      assert.ok(
        !frame.ranges.some(
          (r) => at >= r.offset && at < r.offset + r.byteLength,
        ),
      );
    }
  }
  assert.equal(returns, 2);
});

test("debugSpans emits byte-identical code with direct-targeted loops, preheader hoists, folded debug constants, and direct record stores", () => {
  const richModule: ModuleIR = {
    records: [
      {
        byteLength: 24,
        fields: [{ offset: 16, type: "number", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "numericLoopWithPreheaderHoist",
        exported: true,
        parameters: [0, 1],
        slots: ["Float64Array", "number", "number", "number"],
        returnType: "number",
        entry: 0,
        debug: {
          variables: [
            { name: "arr", start: 1, end: 4, parameter: true },
            { name: "n", start: 5, end: 6, parameter: true },
            { name: "sum", start: 7, end: 10, parameter: false },
            { name: "i", start: 11, end: 12, parameter: false },
            { name: "k", start: 13, end: 14, parameter: false },
            { name: "nextSum", start: 15, end: 22, parameter: false },
          ],
          slots: [
            { slot: 0, variable: 0 },
            { slot: 1, variable: 1 },
            { slot: 2, variable: 2 },
            { slot: 3, variable: 3 },
          ],
          values: [
            { variable: 4, value: 0, after: -1 },
            { variable: 5, value: 11, after: -1 },
          ],
          inlineSites: [],
        },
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
              { kind: "load", id: 1, slot: 3, ...span },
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
              { kind: "load", id: 4, slot: 0, ...span },
              { kind: "load", id: 5, slot: 3, ...span },
              {
                kind: "array-element",
                id: 6,
                array: 4,
                index: 5,
                ...span,
              },
              { kind: "constant", id: 9, value: 1.5, ...span },
              {
                kind: "binary",
                id: 10,
                operator: "*",
                left: 6,
                right: 9,
                ...span,
              },
              { kind: "load", id: 12, slot: 2, ...span },
              {
                kind: "binary",
                id: 11,
                operator: "+",
                left: 12,
                right: 10,
                ...span,
              },
              { kind: "store", slot: 2, value: 11, ...span },
              { kind: "constant", id: 13, value: 1, ...span },
              {
                kind: "binary",
                id: 14,
                operator: "+",
                left: 5,
                right: 13,
                ...span,
              },
              { kind: "store", slot: 3, value: 14, ...span },
            ],
            terminator: { kind: "jump", target: 1, ...span },
          },
          {
            id: 3,
            instructions: [{ kind: "load", id: 15, slot: 2, ...span }],
            terminator: { kind: "return", value: 15, ...span },
          },
        ],
      },
      {
        id: 1,
        name: "recordDirectStoreAndColdRem",
        exported: true,
        parameters: [0],
        slots: ["number", "reference"],
        returnType: "number",
        entry: 0,
        debug: {
          variables: [
            { name: "x", start: 1, end: 2, parameter: true },
            { name: "box", start: 3, end: 6, parameter: false, record: 0 },
          ],
          slots: [
            { slot: 0, variable: 0 },
            { slot: 1, variable: 1 },
          ],
          values: [],
          inlineSites: [],
        },
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...span },
              { kind: "constant", id: 1, value: 7, ...span },
              {
                kind: "binary",
                id: 2,
                operator: "%",
                left: 0,
                right: 1,
                ...span,
              },
              { kind: "record-new", id: 3, record: 0, arguments: [2], ...span },
              { kind: "store", slot: 1, value: 3, ...span },
              { kind: "load", id: 4, slot: 1, ...span },
              {
                kind: "record-read",
                id: 5,
                object: 4,
                record: 0,
                field: 0,
                ...span,
              },
            ],
            terminator: { kind: "return", value: 5, ...span },
          },
        ],
      },
    ],
  };
  const plain = emitModule(richModule, { maxByteLength: 0xffffffff });
  const debug = emitModule(richModule, {
    maxByteLength: 0xffffffff,
    debugSpans: true,
  });
  assert.ok(plain.ok, plain.ok ? "" : plain.error.message);
  assert.ok(debug.ok, debug.ok ? "" : debug.error.message);
  assert.equal(
    Buffer.compare(debug.value.code, plain.value.code),
    0,
    "debugSpans must not change emitted machine code bytes",
  );
  assert.ok(debug.value.functions[0]?.debug !== undefined);
  assert.ok(debug.value.functions[1]?.debug !== undefined);
  assert.ok(debug.value.sourceRanges.length > 0);
});

test("folded debug constants emit implicit constant locations and deferred slow paths stay in cold inline ranges", () => {
  const irModule: ModuleIR = {
    records: [
      {
        byteLength: 24,
        fields: [{ offset: 16, type: "number", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "inlinedAllocAndFoldedConst",
        exported: true,
        parameters: [0],
        slots: ["number"],
        returnType: "number",
        entry: 0,
        debug: {
          variables: [
            { name: "x", start: 1, end: 2, parameter: true },
            { name: "factor", start: 3, end: 9, parameter: true, inline: 0 },
          ],
          slots: [{ slot: 0, variable: 0 }],
          values: [{ variable: 1, value: 1, after: -1 }],
          inlineSites: [{ callee: "scale", start: 10, end: 20 }],
        },
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, inline: 0, start: 10, end: 12 },
              {
                kind: "constant",
                id: 1,
                value: 2,
                inline: 0,
                start: 12,
                end: 14,
              },
              {
                kind: "record-new",
                id: 2,
                record: 0,
                arguments: [0],
                inline: 0,
                start: 14,
                end: 18,
              },
              {
                kind: "record-read",
                id: 3,
                object: 2,
                record: 0,
                field: 0,
                inline: 0,
                start: 18,
                end: 20,
              },
              {
                kind: "binary",
                id: 4,
                operator: "*",
                left: 3,
                right: 1,
                inline: 0,
                start: 20,
                end: 24,
              },
            ],
            terminator: { kind: "return", value: 4, start: 24, end: 26 },
          },
        ],
      },
    ],
  };
  const plain = emitModule(irModule, {
    maxByteLength: 0xffffffff,
    linearAllocation: true,
  });
  const debug = emitModule(irModule, {
    maxByteLength: 0xffffffff,
    linearAllocation: true,
    debugSpans: true,
  });
  assert.ok(plain.ok, plain.ok ? "" : plain.error.message);
  assert.ok(debug.ok, debug.ok ? "" : debug.error.message);
  assert.equal(Buffer.compare(debug.value.code, plain.value.code), 0);
  const fnDebug = debug.value.functions[0]!.debug!;
  const factor = fnDebug.variables.find((v) => v.name === "factor")!;
  assert.ok(
    factor.locations.length > 0,
    "folded factor has a constant location",
  );
  assert.deepEqual(factor.locations[0]!.words, [
    { kind: "constant", low: 0, high: 0x40000000 },
  ]);
  const coldRanges = debug.value.sourceRanges.filter((r) => r.cold === true);
  assert.ok(coldRanges.length > 0, "deferred allocation slow path marked cold");
  for (const cold of coldRanges) {
    assert.ok(
      fnDebug.inlineRanges.some(
        (range) =>
          range.site === 0 &&
          cold.offset >= range.offset &&
          cold.offset + cold.byteLength <= range.offset + range.byteLength,
      ),
      "cold slow path is covered by its enclosing inline site",
    );
  }
});
