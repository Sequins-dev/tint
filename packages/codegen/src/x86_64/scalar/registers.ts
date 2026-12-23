import type { NumberIndex } from "@tint/foundation/collections/key-index";
import {
  effectAllocate,
  executableHostOperation,
  instructionEffects,
  instructionResult,
  isNativeTypedArray,
  provenInductionWords,
  provenWordFacts,
  scalarByteLength,
  type FunctionIR,
  type Instruction,
  type ModuleIR,
  type ScalarType,
  type Terminator,
} from "@tint/ir/scalar";
import { planSlotHomes, type SlotHomes } from "../../scalar/slot-registers.ts";
import { planTemporaryRegisters } from "../../scalar/temporary-registers.ts";
import { isRootType } from "./stack-maps.ts";

/** Maximum magnitude for `safeIntegerSlots` homed as signed int64:
 * sum/diff of two operands stays within +/-2^49, well inside safe-integer
 * and signed 64-bit integer range. */
export const maxSafeIntRegBound = 0x1000000000000;

/** Infer result `ScalarType` for every value-producing instruction in `fn` so
 * pre-emission register allocation knows exact operand/result classes. */
export function inferValueTypes(
  fn: FunctionIR,
  module: ModuleIR,
  out: Map<number, ScalarType>,
): void {
  let unresolved = false;
  for (const block of fn.blocks) {
    if (block === undefined) throw "x86-64 infer block invariant";
    for (const op of block.instructions) {
      if (op === undefined) throw "x86-64 infer instruction invariant";
      const id = instructionResult(op);
      if (id === undefined) continue;
      const type = inferOpType(fn, module, op, out);
      if (type !== undefined) out.set(id, type);
      else if (op.kind === "array-subarray") unresolved = true;
    }
  }
  while (unresolved) {
    unresolved = false;
    let progress = false;
    for (const block of fn.blocks) {
      if (block === undefined) throw "x86-64 infer block invariant";
      for (const op of block.instructions) {
        if (op === undefined) throw "x86-64 infer instruction invariant";
        if (op.kind !== "array-subarray" || out.has(op.id)) continue;
        const type = out.get(op.array);
        if (type !== undefined) {
          out.set(op.id, type);
          progress = true;
        } else {
          unresolved = true;
        }
      }
    }
    if (!progress) break;
  }
}

function inferOpType(
  fn: FunctionIR,
  module: ModuleIR,
  op: Instruction,
  types: ReadonlyMap<number, ScalarType>,
): ScalarType | undefined {
  switch (op.kind) {
    case "constant":
      return typeof op.value === "boolean" ? "boolean" : "number";
    case "load":
      return fn.slots[op.slot];
    case "unary":
      return op.operator === "!" ||
        op.operator === "truthy" ||
        op.operator === "is-integer"
        ? "boolean"
        : "number";
    case "binary":
      return op.operator === "===" ||
        op.operator === "==" ||
        op.operator === "!==" ||
        op.operator === "!=" ||
        op.operator === "<" ||
        op.operator === "<=" ||
        op.operator === ">" ||
        op.operator === ">="
        ? "boolean"
        : "number";
    case "undefined":
    case "optional-wrap":
      return "optional-number";
    case "optional-present":
      return "boolean";
    case "optional-value":
    case "optional-value-or":
      return "number";
    case "boolean-none":
    case "boolean-wrap":
      return "optional-boolean";
    case "boolean-present":
    case "boolean-value":
      return "boolean";
    case "reference-none":
    case "reference-wrap":
    case "reference-vector-read":
    case "function-environment":
    case "element-storage":
    case "global-cell":
    case "shape-match":
    case "script-entry":
    case "string-split-cached":
      return "optional-reference";
    case "reference-value":
      return op.type ?? "reference";
    case "string-reference":
    case "primitive-reference":
    case "record-new":
    case "function-new":
    case "error-new":
    case "reference-vector-new":
    case "closure-environment":
    case "array-buffer":
      return "reference";
    case "primitive-wrap":
      return "primitive";
    case "reference-string":
    case "string-value":
    case "string-literal":
    case "string-from-code-units":
    case "string-allocate":
    case "string-concat":
    case "string-slice":
    case "string-from-latin1":
    case "string-from-utf16":
    case "string-ascii-case":
    case "string-from-utf8":
    case "number-string-cached":
    case "error-message":
    case "general-kind":
      return "string";
    case "string-none":
    case "string-wrap":
      return "optional-string";
    case "string-present":
    case "string-two-byte":
    case "string-starts-with":
    case "reference-vector-is":
    case "array-valid":
    case "array-copy":
    case "array-word64-read":
    case "record-has":
    case "property-store":
    case "element-store":
    case "general-element-store":
    case "general-slot-store":
    case "general-is":
    case "general-equal":
    case "general-record-is":
    case "error-is":
      return "boolean";
    case "array-new":
    case "array-view":
      return op.type;
    case "array-subarray":
      return types.get(op.array);
    case "array-read":
      return "optional-number";
    case "array-element":
    case "array-length":
    case "array-byte-length":
    case "array-byte-offset":
    case "array-buffer-byte-length":
    case "array-atomic":
    case "bytes-load":
    case "word64-to-number":
    case "word64-part":
    case "string-length":
    case "string-code-unit":
    case "string-index-of":
    case "string-copy-latin1":
    case "string-ascii-prefix":
    case "string-utf8-length":
    case "string-write-utf8":
    case "string-flat":
    case "string-flatten-into":
    case "bytes-ascii-prefix":
    case "gc-epoch":
    case "reference-hash":
    case "string-index-cached":
    case "string-hash":
    case "reference-vector-length":
    case "shape-dispatch":
    case "element-count":
    case "general-record-descriptor":
    case "record-descriptor-address":
    case "function-address":
    case "script-argument-count":
      return "number";
    case "script-argument":
      return "general";
    case "c-memory": {
      const access = op.access;
      switch (access.operation) {
        case "available":
        case "fits":
        case "stable":
          return "boolean";
        case "adopt":
        case "adopt-words":
          return "Uint8Array";
        case "load": {
          const accessType = access.type;
          return accessType.kind === "scalar" && accessType.scalar === "bool"
            ? "boolean"
            : "number";
        }
        case "address":
        case "callback-key":
        case "callback-address":
        case "runtime-callback-address":
          return "number";
        case "store":
        case "address-into":
        case "retarget":
          return undefined;
      }
    }
    case "word64-constant":
    case "word64-from-number":
    case "word64-binary":
    case "word64-unary":
    case "word64-from-parts":
    case "array-word64-element":
      return "word64";
    case "record-read":
    case "record-slot-read": {
      const field = module.records?.[op.record]?.fields[op.field];
      return field?.type;
    }
    case "property-load":
    case "global-chain":
    case "element-load":
    case "general-element-load":
    case "general-slot-load":
    case "element-length":
    case "weak-slot-new":
    case "weak-slot-key":
    case "weak-slot-value":
    case "general-none":
    case "general-null":
    case "general-wrap":
      return "general";
    case "general-value":
      return op.type;
    case "activation-read":
      return op.field === "callee" || op.field === "argument"
        ? "general"
        : "number";
    case "call":
    case "call-indirect": {
      const callee = module.functions[op.target];
      if (callee === undefined || callee.returnType === "void")
        return undefined;
      return callee.returnType;
    }
    case "c-call":
      return op.call.result === "boolean" ? "boolean" : "number";
    case "host-call": {
      const operation = executableHostOperation(op.operation);
      if (operation === "engine-range-error") return "general";
      if (operation === "memory-read-string" || operation === "string-at")
        return "string";
      if (operation === "executable-call-value") return "general";
      if (operation === "executable-call-managed") return "general";
      return "number";
    }
    case "store":
    case "array-write":
    case "record-slot-write":
    case "array-store":
    case "array-fill":
    case "array-word64-write":
    case "array-word64-store":
    case "array-word64-fill":
    case "array-atomic-word64":
    case "bytes-store":
    case "bytes-word64-load":
    case "bytes-word64-store":
    case "weak-slot-set-value":
    case "weak-slot-clear":
    case "reference-vector-write":
    case "reference-vector-copy":
    case "string-write":
    case "number-string-cache":
    case "string-index-cache":
    case "string-split-cache":
      return undefined;
  }
}

/** Returns true when `op` is guaranteed not to clobber `xmm4..xmm15`.
 * Scratch XMM usage in the x86-64 emitter and internal helpers (`numbers.ts`,
 * `host.ts:exactInteger`, `rememberLabel`) is strictly confined to `xmm0..xmm3`. */
export function x64PreservesXmm(
  op: Instruction,
  inlineListNoCall: (target: number) => boolean,
  types: ReadonlyMap<number, ScalarType>,
): boolean {
  if (op.kind === "binary") {
    return true;
  }
  if (op.kind === "call") {
    return op.environment === undefined && inlineListNoCall(op.target);
  }
  const kind: string = op.kind;
  switch (kind) {
    case "constant":
    case "load":
    case "store":
    case "unary":
    case "undefined":
    case "optional-wrap":
    case "optional-present":
    case "optional-value":
    case "optional-value-or":
    case "boolean-none":
    case "boolean-wrap":
    case "boolean-present":
    case "boolean-value":
    case "reference-none":
    case "reference-wrap":
    case "reference-value":
    case "string-reference":
    case "reference-string":
    case "primitive-wrap":
    case "primitive-reference":
    case "string-none":
    case "string-wrap":
    case "string-value":
    case "string-present":
    case "string-two-byte":
    case "string-length":
    case "string-literal":
    case "string-code-unit":
    case "string-index-cache":
    case "string-index-cached":
    case "string-hash":
    case "string-flat":
    case "array-length":
    case "array-byte-length":
    case "array-buffer":
    case "array-byte-offset":
    case "array-buffer-byte-length":
    case "array-valid":
    case "array-read":
    case "array-element":
    case "array-write":
    case "array-store":
    case "array-fill":
    case "array-word64-read":
    case "array-word64-write":
    case "array-word64-element":
    case "array-word64-store":
    case "array-word64-fill":
    case "array-atomic":
    case "array-atomic-word64":
    case "bytes-load":
    case "bytes-store":
    case "bytes-word64-load":
    case "bytes-word64-store":
    case "word64-constant":
    case "word64-from-number":
    case "word64-to-number":
    case "word64-binary":
    case "word64-unary":
    case "word64-part":
    case "word64-from-parts":
    case "reference-vector-is":
    case "reference-vector-length":
    case "reference-vector-read":
    case "reference-vector-write":
    case "reference-vector-copy":
    case "record-read":
    case "record-has":
    case "record-slot-read":
    case "record-slot-write":
    case "property-load":
    case "property-store":
    case "global-cell":
    case "global-chain":
    case "shape-match":
    case "shape-dispatch":
    case "element-load":
    case "element-store":
    case "general-element-load":
    case "general-element-store":
    case "general-slot-load":
    case "general-slot-store":
    case "element-length":
    case "element-storage":
    case "element-count":
    case "general-none":
    case "general-null":
    case "general-wrap":
    case "general-value":
    case "general-is":
    case "general-record-is":
    case "general-record-descriptor":
    case "error-message":
    case "error-is":
    case "record-descriptor-address":
    case "function-address":
    case "closure-environment":
    case "function-environment":
    case "gc-epoch":
    case "reference-hash":
      return true;
    default:
      return false;
  }
}

/** Returns true when `op` preserves volatile GPR temporaries (`rsi`, `rdi`)
 * AND never triggers a GC safepoint. Strictly a subset of `x64PreservesXmm`. */
export function x64PreservesVolatileGpr(
  op: Instruction,
  inlineListNoCall: (target: number) => boolean,
  types: ReadonlyMap<number, ScalarType>,
): boolean {
  // Every op in x64PreservesXmm is already non-allocating, non-calling, and
  // avoids `bytesOperation` (`memcmp`/`memmove`), `widenUnits`, `narrowUnits`,
  // `asciiPrefix`, and UTF-8 helpers (which are the only non-call sites that
  // touch rsi/rdi). Double-check no excluded op slipped in.
  return x64PreservesXmm(op, inlineListNoCall, types);
}

/** Returns true when `op` may trigger a GC safepoint on x86-64. */
export function x64MayCollect(
  op: Instruction,
  inlineListNoCall: (target: number) => boolean,
): boolean {
  if (op.kind === "call") {
    if (op.environment === undefined && inlineListNoCall(op.target))
      return false;
    return true;
  }
  if (op.kind === "call-indirect") return true;
  if (op.kind === "c-call") return op.call.mayCallback === true;
  if (op.kind === "host-call") {
    return (
      op.operation === "collect-garbage" ||
      op.operation === "idle-collect" ||
      op.operation === "executable-call-managed" ||
      op.operation === "memory-read-string"
    );
  }
  return (instructionEffects(op) & effectAllocate) !== 0;
}

/** Computes proven integer slots (exact signed int64 storage) for `fn`,
 * combining IR optimizer facts (`fn.integerSlots`, bounded `safeIntegerSlots`),
 * induction-variable certificates (`provenInductionWords`), dataflow word
 * facts (`provenWordFacts`), and bounded two-term integer sums. */
export function x64ProvenIntegerSlots(
  fn: FunctionIR,
  wordReturns: Uint8Array | undefined,
  debugSpans: boolean,
  forceSlot: number | undefined,
  maxWork: number = 400000,
): Uint8Array {
  const count = fn.slots.length;
  const eligible = new Uint8Array(count);
  const paramProven = new Uint8Array(count);
  const integerSlots = fn.integerSlots;
  if (integerSlots !== undefined) {
    for (const s of integerSlots) {
      if (s !== undefined && fn.slots[s] === "number") {
        eligible[s] = 1;
        paramProven[s] = 1;
      }
    }
  }
  const safeIntegerSlots = fn.safeIntegerSlots;
  const safeIntegerBounds = fn.safeIntegerBounds;
  if (safeIntegerSlots !== undefined && safeIntegerBounds !== undefined) {
    for (let i = 0; i < safeIntegerSlots.length; i++) {
      const s = safeIntegerSlots[i];
      const bound = safeIntegerBounds[i];
      if (
        s !== undefined &&
        bound !== undefined &&
        bound <= maxSafeIntRegBound &&
        fn.slots[s] === "number"
      ) {
        eligible[s] = 1;
        paramProven[s] = 1;
      }
    }
  }
  // Run shared induction-word and word-fact analyses to recover integer slots
  // even when optimizer interval facts did not cover them (e.g. array/string
  // lengths, bitwise slots, induction counters, or proven integer call returns).
  const induction = provenInductionWords(fn, Math.min(200000, maxWork));
  let seedWords = induction;
  if (integerSlots !== undefined && integerSlots.length > 0) {
    seedWords =
      induction === undefined
        ? new Uint8Array(count)
        : new Uint8Array(induction);
    for (const s of integerSlots) {
      if (s !== undefined && s < count) seedWords[s] = 1;
    }
  }
  const facts = provenWordFacts(
    fn,
    maxWork,
    wordReturns,
    seedWords,
    undefined,
    false,
  );
  if (facts !== undefined) {
    const slotFacts = facts.slots;
    for (let s = 0; s < count; s++) {
      if (fn.slots[s] === "number" && slotFacts[s] === 1) eligible[s] = 1;
    }
  }
  // Parameters stay double unless explicitly proven by IR facts.
  for (const parameter of fn.parameters) {
    if (parameter !== undefined && paramProven[parameter] !== 1)
      eligible[parameter] = 0;
  }
  if (fn.receiverSlot !== undefined) eligible[fn.receiverSlot] = 0;
  if (debugSpans) {
    for (const parameter of fn.parameters) {
      if (parameter !== undefined) eligible[parameter] = 0;
    }
  }
  if (forceSlot !== undefined) eligible[forceSlot] = 0;
  for (const block of fn.blocks) {
    if (block === undefined) throw "x86-64 int slot block invariant";
    if (block.exception !== undefined) eligible[block.exception.slot] = 0;
    const term = block.terminator;
    if (
      term.kind === "record" ||
      term.kind === "record-cell" ||
      term.kind === "cell"
    )
      eligible[term.slot] = 0;
  }
  // Number slots whose every store writes `a +/- b` of two proven 32-bit
  // non-(-0) integers hold an exact int64 in [-2^33, 2^33].
  if (facts !== undefined) {
    const slotFacts = facts.slots;
    const sumBlocked = new Uint8Array(count);
    const sumWritten = new Uint8Array(count);
    if (fn.receiverSlot !== undefined) sumBlocked[fn.receiverSlot] = 1;
    for (const p of fn.parameters) if (p !== undefined) sumBlocked[p] = 1;
    for (const block of fn.blocks) {
      if (block === undefined) continue;
      if (block.exception !== undefined) sumBlocked[block.exception.slot] = 1;
      const t = block.terminator;
      if (t.kind === "record" || t.kind === "record-cell" || t.kind === "cell")
        sumBlocked[t.slot] = 1;
      const wordVal = new Set<number>();
      const sumVal = new Set<number>();
      for (const op of block.instructions) {
        if (op === undefined) continue;
        if (
          op.kind === "load" &&
          eligible[op.slot] === 1 &&
          slotFacts[op.slot] === 1
        ) {
          wordVal.add(op.id);
        } else if (op.kind === "constant") {
          const v = op.value;
          if (
            typeof v === "number" &&
            Number.isInteger(v) &&
            v >= -2147483648 &&
            v <= 4294967295 &&
            (v !== 0 || 1 / v > 0)
          )
            wordVal.add(op.id);
        } else if (
          op.kind === "array-length" ||
          op.kind === "string-length" ||
          op.kind === "reference-vector-length" ||
          op.kind === "shape-dispatch" ||
          (op.kind === "string-code-unit" && op.inBounds === true) ||
          (op.kind === "unary" &&
            (op.operator === "~" ||
              op.operator === "uint32" ||
              op.operator === "boolean-number")) ||
          (op.kind === "binary" &&
            (op.operator === "&" ||
              op.operator === "|" ||
              op.operator === "^" ||
              op.operator === "<<" ||
              op.operator === ">>" ||
              op.operator === ">>>" ||
              op.operator === "imul"))
        ) {
          wordVal.add(op.id);
        } else if (
          op.kind === "binary" &&
          (op.operator === "+" || op.operator === "-") &&
          wordVal.has(op.left) &&
          wordVal.has(op.right)
        ) {
          sumVal.add(op.id);
        } else if (op.kind === "store") {
          if (sumVal.has(op.value) || wordVal.has(op.value))
            sumWritten[op.slot] = 1;
          else sumBlocked[op.slot] = 1;
        }
      }
    }
    for (let s = 0; s < count; s++) {
      if (
        fn.slots[s] === "number" &&
        eligible[s] === 0 &&
        sumBlocked[s] === 0 &&
        sumWritten[s] === 1
      )
        eligible[s] = 1;
    }
  }
  return eligible;
}

const x64CalleeSavedWords: readonly number[] = [12, 13, 14, 15];

/** Plan x86-64 slot register homes using the shared interference-coloring
 * planner: `r12..r15` for integer/boolean/word64/non-safepoint-reference slots
 * and `xmm8..xmm15` for non-clobbered `number`/`optional-number` slots. */
export function x64PlanSlotHomes(
  fn: FunctionIR,
  integerSlots: Uint8Array,
  inlineListNoCall: (target: number) => boolean,
  types: ReadonlyMap<number, ScalarType>,
  debugSpans: boolean,
  forceSlot: number | undefined,
  allowFloatHomes: boolean,
  maxWork: number = 1000000,
): SlotHomes | undefined {
  const ineligible = new Uint8Array(fn.slots.length);
  if (debugSpans) {
    for (const p of fn.parameters) if (p !== undefined) ineligible[p] = 1;
  }
  if (forceSlot !== undefined) ineligible[forceSlot] = 1;
  // Also disqualify slots of types we cannot home in 64-bit registers (e.g.
  // 16-byte general / optional-boolean / primitive).
  for (let s = 0; s < fn.slots.length; s++) {
    const type = fn.slots[s];
    if (
      type === undefined ||
      type === "primitive" ||
      scalarByteLength(type) !== 8
    )
      ineligible[s] = 1;
  }
  return planSlotHomes(
    fn,
    integerSlots,
    undefined,
    x64CalleeSavedWords,
    {
      eligible: (slot: number): boolean => {
        if (ineligible[slot] === 1) return false;
        const type = fn.slots[slot];
        return (
          type !== undefined &&
          isRootType(type) &&
          type !== "general" &&
          type !== "primitive" &&
          scalarByteLength(type) === 8
        );
      },
      collects: (op: Instruction): boolean =>
        x64MayCollect(op, inlineListNoCall),
    },
    maxWork,
    undefined,
    inlineListNoCall,
    {
      canInlineCell: undefined,
      allowRecordTerminator: false,
      ineligibleSlot: (slot: number): boolean => ineligible[slot] === 1,
      floatRegisters: allowFloatHomes ? 8 : 0,
      floatBase: 8,
      clobbersFloats: allowFloatHomes
        ? (op: Instruction): boolean =>
            !x64PreservesXmm(op, inlineListNoCall, types)
        : undefined,
      allowSafepointReferences: false,
      minWordWeight: 3,
      minFloatWeight: 1,
    },
  );
}

const x64VolatileGprTemporaries: readonly number[] = [38, 39]; // 32 + 6 (rsi), 32 + 7 (rdi)
const x64NoWordTemporaries: readonly number[] = [];

function x64AllowsTempTerminator(term: Terminator, _cand: number): boolean {
  return term.kind === "return" || term.kind === "branch";
}

/** Plan block-local x86-64 temporary registers (`xmm4..xmm7` + unused
 * `xmm8..xmm15`, and volatile GPRs `rsi`/`rdi` for non-safepoint references,
 * booleans, word64, and unboxed integer-word temporaries). */
export function x64PlanTemporaryRegisters(
  fn: FunctionIR,
  candidates: Uint8Array,
  floatSlotCount: number,
  inlineListNoCall: (target: number) => boolean,
  types: ReadonlyMap<number, ScalarType>,
  valueIds: NumberIndex,
  maxWork: number = 1000000,
): Uint8Array | undefined {
  const floatBank: number[] = [4, 5, 6, 7];
  for (let r = 8 + floatSlotCount; r < 16; r++) floatBank.push(r);
  return planTemporaryRegisters(
    fn,
    candidates,
    {
      floatRegisters: floatBank,
      wordRegisters: x64NoWordTemporaries,
      referenceRegisters: x64VolatileGprTemporaries,
      preservesFloat: (op: Instruction): boolean =>
        x64PreservesXmm(op, inlineListNoCall, types),
      preservesReference: (op: Instruction): boolean =>
        x64PreservesVolatileGpr(op, inlineListNoCall, types),
      collects: (op: Instruction): boolean =>
        x64MayCollect(op, inlineListNoCall),
      allowsTerminator: x64AllowsTempTerminator,
    },
    maxWork,
    valueIds,
  );
}

/** True when `type` is a single-word reference/pointer type (non-general,
 * non-primitive) eligible for GPR storage. */
export function isSingleWordRefType(type: ScalarType | undefined): boolean {
  return (
    type === "reference" ||
    type === "optional-reference" ||
    type === "string" ||
    type === "optional-string" ||
    isNativeTypedArray(type)
  );
}
