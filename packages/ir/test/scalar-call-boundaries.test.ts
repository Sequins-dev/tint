import assert from "node:assert/strict";
import test from "node:test";
import {
  indirectCallClass,
  indirectCallTargets,
  verify,
  type Instruction,
  type ModuleIR,
} from "../src/scalar/index.ts";
import { provenDirectOnlyFunctions } from "../src/scalar/call-boundaries.ts";
const s = { start: 0, end: 0 };
const module: ModuleIR = {
  functions: [0, 1, 2].map((id) => ({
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
            ? [
                { kind: "function-new", id: 0, target: 2, ...s },
                { kind: "call", id: 1, target: 1, arguments: [], ...s },
              ]
            : [{ kind: "constant", id: 1, value: 42, ...s }],
        terminator: { kind: "return", value: 1, ...s },
      },
    ],
  })),
};
test("closed call boundaries retain entry and address-taken function contracts", () => {
  assert.deepEqual(verify(module), { ok: true });
  assert.deepEqual([...provenDirectOnlyFunctions(module, [0])!], [0, 1, 0]);
  assert.deepEqual([...provenDirectOnlyFunctions(module, [0, 1])!], [0, 0, 0]);
  assert.equal(provenDirectOnlyFunctions(module, [-1]), undefined);
  assert.equal(provenDirectOnlyFunctions(module, [3]), undefined);
  assert.equal(provenDirectOnlyFunctions(module, [0], 0), undefined);
});

test("indirectCallTargets propagates virtualized anywhere flows across dynamic call hubs", () => {
  const indirectCall: Instruction & { readonly kind: "call-indirect" } = {
    kind: "call-indirect",
    id: 2,
    target: 1,
    callee: 1,
    arguments: [],
    ...s,
  };
  const localCall: Instruction & { readonly kind: "call-indirect" } = {
    kind: "call-indirect",
    id: 4,
    target: 1,
    callee: 3,
    arguments: [],
    ...s,
  };
  // f0 (exported): takes param 0 (tainted by `anywhere`), copies through local
  // slot 1, calls it indirectly, and also calls a non-leaked local closure f3.
  // f1: leaks f2 into `anywhere` via throw when dynamically reached by f0.
  // f2: second leaked target reachable only after f1 connects via `anywhere`.
  // f3: local-only closure that never escapes to `anywhere`.
  const flowModule: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "entry",
        exported: true,
        parameters: [0],
        slots: ["reference", "reference"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...s },
              { kind: "store", slot: 1, value: 0, ...s },
              { kind: "load", id: 1, slot: 1, ...s },
              indirectCall,
              { kind: "function-new", id: 3, target: 3, ...s },
              localCall,
              { kind: "function-new", id: 5, target: 1, ...s },
              { kind: "general-wrap", id: 6, value: 5, ...s },
            ],
            terminator: { kind: "throw", value: 6, ...s },
          },
        ],
      },
      {
        id: 1,
        name: "leaker",
        exported: false,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "function-new", id: 0, target: 2, ...s },
              { kind: "general-wrap", id: 1, value: 0, ...s },
            ],
            terminator: { kind: "throw", value: 1, ...s },
          },
        ],
      },
      {
        id: 2,
        name: "secondLeaked",
        exported: false,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "constant", id: 0, value: 2, ...s }],
            terminator: { kind: "return", value: 0, ...s },
          },
        ],
      },
      {
        id: 3,
        name: "localOnly",
        exported: false,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "constant", id: 0, value: 3, ...s }],
            terminator: { kind: "return", value: 0, ...s },
          },
        ],
      },
    ],
  };
  assert.deepEqual(verify(flowModule), { ok: true });
  const targets = indirectCallTargets(flowModule, true, 100000);
  assert.ok(targets);
  const anywhereIdx = indirectCallClass(targets, 0, 0, indirectCall);
  const localIdx = indirectCallClass(targets, 0, 0, localCall);
  assert.ok(anywhereIdx >= 0 && localIdx >= 0);
  assert.deepEqual(targets.classes[anywhereIdx], [1, 2]);
  assert.deepEqual(targets.classes[localIdx], [3]);
});

test("indirectCallTargets includes shorter-arity matching prefixes for prefixArity calls", () => {
  const prefixCall: Instruction & { readonly kind: "call-indirect" } = {
    kind: "call-indirect",
    prefixArity: true,
    id: 3,
    target: 1,
    callee: 0,
    arguments: [1, 2],
    ...s,
  };
  const discardPrefixCall: Instruction & { readonly kind: "call-indirect" } = {
    kind: "call-indirect",
    discardResult: true,
    prefixArity: true,
    id: undefined,
    target: 4,
    callee: 0,
    arguments: [1, 2],
    ...s,
  };
  const prefixModule: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "entry",
        exported: true,
        parameters: [0],
        slots: ["reference"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...s },
              { kind: "constant", id: 1, value: 10, ...s },
              { kind: "constant", id: 2, value: 20, ...s },
              prefixCall,
              discardPrefixCall,
              { kind: "function-new", id: 4, target: 1, ...s },
              { kind: "function-new", id: 5, target: 2, ...s },
              { kind: "function-new", id: 6, target: 3, ...s },
              { kind: "function-new", id: 7, target: 4, ...s },
              { kind: "function-new", id: 8, target: 5, ...s },
              { kind: "general-wrap", id: 9, value: 4, ...s },
              { kind: "general-wrap", id: 10, value: 5, ...s },
              { kind: "general-wrap", id: 11, value: 6, ...s },
              { kind: "general-wrap", id: 12, value: 7, ...s },
              { kind: "general-wrap", id: 13, value: 8, ...s },
            ],
            terminator: { kind: "return", value: 3, ...s },
          },
        ],
      },
      // 1: (number, number) -> number (exact witness for prefixCall)
      {
        id: 1,
        name: "fullNum",
        exported: false,
        parameters: [0, 1],
        slots: ["number", "number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "load", id: 0, slot: 0, ...s }],
            terminator: { kind: "return", value: 0, ...s },
          },
        ],
      },
      // 2: (number) -> number (shorter prefix matching both prefixCall and discardPrefixCall)
      {
        id: 2,
        name: "shortNum",
        exported: false,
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
      },
      // 3: () -> number (zero-arg prefix matching both)
      {
        id: 3,
        name: "zeroNum",
        exported: false,
        parameters: [],
        slots: [],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "constant", id: 0, value: 7, ...s }],
            terminator: { kind: "return", value: 0, ...s },
          },
        ],
      },
      // 4: (number, number) -> void (witness for discardPrefixCall)
      {
        id: 4,
        name: "fullVoid",
        exported: false,
        parameters: [0, 1],
        slots: ["number", "number"],
        returnType: "void",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [],
            terminator: { kind: "return", value: undefined, ...s },
          },
        ],
      },
      // 5: (string) -> number (non-matching prefix type, must be excluded!)
      {
        id: 5,
        name: "wrongPrefix",
        exported: false,
        parameters: [0],
        slots: ["string"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [{ kind: "constant", id: 0, value: 0, ...s }],
            terminator: { kind: "return", value: 0, ...s },
          },
        ],
      },
    ],
  };
  assert.deepEqual(verify(prefixModule), { ok: true });
  const targets = indirectCallTargets(prefixModule, true, 100000);
  assert.ok(targets);
  const pClass = (targets.prefixWitnessClass[1] ?? 0) - 1;
  const dpClass = (targets.discardPrefixWitnessClass[4] ?? 0) - 1;
  assert.ok(pClass >= 0 && dpClass >= 0);
  assert.deepEqual(targets.classes[pClass], [1, 2, 3]);
  assert.deepEqual(targets.classes[dpClass], [1, 2, 3, 4]);
});
