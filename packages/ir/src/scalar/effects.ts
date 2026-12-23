import { solveDataflow } from "@tint/foundation/graph/dataflow";
import type { FunctionBodySource, Instruction, ModuleIR } from "./model.ts";
export const effectThrow = 1;
export const effectAllocate = 2;
export const effectReadHeap = 4;
export const effectWriteHeap = 8;
export const effectInvoke = 16;
export const effectEscape = 32;
export const effectReadLocal = 64;
export const effectWriteLocal = 128;
export const effectUnknown = 255;
/** Conservative effects for verified scalar operations. Unknown/new operations
 * retain all effects until explicitly audited. Heap writes describe existing
 * reachable memory, not initialization of a fresh allocation. */
export function instructionEffects(op: Instruction): number {
  switch (op.kind) {
    case "load":
      return effectReadLocal;
    case "store":
      return effectWriteLocal;
    case "record-has":
    case "function-environment":
    case "general-record-is":
    case "general-is":
    case "general-record-descriptor":
    case "string-length":
    case "string-two-byte":
    case "string-flat":
    case "string-code-unit":
    case "string-starts-with":
    case "string-index-of":
    case "error-message":
    case "error-is":
    case "reference-vector-length":
    case "reference-vector-is":
    case "array-length":
    case "array-buffer":
    case "array-byte-offset":
    case "array-byte-length":
    case "array-buffer-byte-length":
    case "array-valid":
    case "closure-environment":
    case "record-read":
    case "record-slot-read":
    case "property-load":
    case "shape-match":
    case "shape-dispatch":
    case "script-entry":
    case "global-cell":
    case "global-chain":
    case "element-load":
    case "general-element-load":
    case "general-slot-load":
    case "element-length":
    case "element-storage":
    case "element-count":
    case "array-read":
    case "array-element":
    case "array-word64-element":
    case "weak-slot-key":
    case "weak-slot-value":
    case "reference-vector-read":
    case "string-ascii-prefix":
    case "bytes-ascii-prefix":
    case "string-utf8-length":
    // The cache lives outside the managed heap, but its entries change.
    case "number-string-cached":
    case "string-split-cached":
    // A string's index field changes once, from unset to its index.
    case "string-index-cached":
    case "string-hash":
    // Moving collections increment gc-epoch and can change managed addresses.
    case "gc-epoch":
    case "reference-hash":
      return effectReadHeap;
    case "string-index-cache":
      return effectReadHeap | effectWriteHeap;
    case "array-copy":
    case "reference-vector-copy":
    case "property-store":
    case "element-store":
    case "string-copy-latin1":
    case "string-write-utf8":
    case "string-flatten-into":
      return effectReadHeap | effectWriteHeap;
    case "general-element-store":
    case "general-slot-store":
      return effectReadHeap | effectWriteHeap | effectEscape;
    case "record-slot-write":
    case "array-write":
    case "array-store":
    case "array-word64-store":
    case "array-fill":
    case "bytes-store":
      return effectWriteHeap;
    case "word64-constant":
    case "word64-from-number":
    case "word64-to-number":
    case "word64-binary":
    case "word64-unary":
    case "word64-part":
    case "word64-from-parts":
      return 0;
    case "bytes-load":
      return effectReadHeap;
    // An atomic access synchronizes with other agents, so even a load must
    // not be merged with or moved across another heap access. Word64 array
    // accesses also read or write their Uint32Array scratch buffer.
    case "array-atomic":
    case "array-word64-read":
    case "array-word64-write":
    case "array-word64-fill":
    case "array-atomic-word64":
    case "bytes-word64-load":
    case "bytes-word64-store":
      return effectReadHeap | effectWriteHeap;
    // A leaf C call cannot allocate, throw, invoke managed code or retain a
    // managed pointer past its return; it may read and write any memory its
    // byte operands reach.
    case "c-call":
      // A may-callback call runs managed callbacks, which may allocate (and
      // so collect) and touch any heap memory.
      return op.call.mayCallback === true
        ? effectAllocate | effectReadHeap | effectWriteHeap
        : effectReadHeap | effectWriteHeap;
    // C memory accesses read or write only the bytes they name (adoption
    // rewrites the adopted array's header). An import slot never changes
    // after launch, so an availability query has no effect.
    case "c-memory":
      // The callback key word's address is a constant.
      return op.access.operation === "available" ||
        op.access.operation === "fits" ||
        op.access.operation === "callback-key" ||
        op.access.operation === "callback-address" ||
        op.access.operation === "runtime-callback-address"
        ? 0
        : op.access.operation === "store"
          ? effectWriteHeap
          : op.access.operation === "adopt" ||
              op.access.operation === "adopt-words" ||
              op.access.operation === "address-into" ||
              op.access.operation === "retarget"
            ? effectReadHeap | effectWriteHeap
            : effectReadHeap;
    case "weak-slot-set-value":
    case "reference-vector-write":
      return effectWriteHeap | effectEscape;
    case "weak-slot-clear":
      return effectWriteHeap;
    case "weak-slot-new":
    case "record-new":
    case "function-new":
      return effectThrow | effectAllocate | effectReadHeap | effectEscape;
    case "error-new":
    case "array-new":
    case "reference-vector-new":
    case "array-subarray":
    case "array-view":
    case "string-concat":
    case "string-slice":
    case "string-from-code-units":
    case "string-allocate":
    case "string-from-latin1":
    case "string-from-utf16":
    case "string-from-utf8":
    case "string-ascii-case":
      return effectThrow | effectAllocate | effectReadHeap;
    case "string-write":
      return effectReadHeap | effectWriteHeap;
    // The first store after a collection allocates the table.
    case "number-string-cache":
    case "string-split-cache":
      return effectThrow | effectAllocate | effectReadHeap | effectWriteHeap;
    case "function-address":
    case "record-descriptor-address":
    case "general-kind":
    case "general-equal":
    case "general-null":
    case "general-none":
    case "script-argument-count":
    case "general-wrap":
    case "general-value":
    case "boolean-none":
    case "boolean-wrap":
    case "boolean-value":
    case "boolean-present":
    case "primitive-wrap":
    case "primitive-reference":
    case "string-none":
    case "string-wrap":
    case "string-value":
    case "string-present":
    case "reference-none":
    case "reference-wrap":
    case "reference-value":
    case "string-reference":
    case "reference-string":
    case "string-literal":
    case "constant":

    case "undefined":
    case "optional-wrap":
    case "optional-present":
    case "optional-value":
    case "optional-value-or":

    case "unary":
    case "binary":
      return 0;
    case "script-argument":
      return 0;
    // Records live in the frames of running activations; calls link and
    // unlink them, so reads stay ordered with calls.
    case "activation-read":
      return effectReadHeap;
    default:
      return effectUnknown;
  }
}
/** Closed verified module; opaque and host calls remain unknown. Results are
 * invalid after IR mutation and are published only after full convergence. */
export function summarizeEffects(
  module: ModuleIR,
  maxWork: number = 10000000,
  bodies?: FunctionBodySource,
): Uint32Array | undefined {
  if (!Number.isSafeInteger(maxWork) || maxWork < 1) return undefined;
  const count = module.functions.length;
  if (count > maxWork) return undefined;
  const effects = new Uint32Array(count),
    local = new Uint32Array(count);
  const callers: number[][] = [],
    callees: number[][] = [],
    seeds: number[] = [];
  let work = 0;
  for (const fn of module.functions) {
    if (fn === undefined || fn.id !== callers.length) return undefined;
    callers.push([]);
    callees.push([]);
    seeds.push(fn.id);
  }
  for (const header of module.functions) {
    if (header === undefined) return undefined;
    const fn = bodies?.get(header.id) ?? header;
    try {
      let mask = fn.import === true ? effectUnknown : 0;
      for (const block of fn.blocks) {
        if (block === undefined || ++work > maxWork) return undefined;
        const term = block.terminator;
        switch (term.kind) {
          case "throw":
          case "throw-literal":
            mask |= effectThrow;
            break;
          case "record":
          case "record-cell":
          case "cell":
            mask |=
              term.operation === "read"
                ? effectReadHeap
                : effectWriteHeap | effectEscape;
            break;
          case "return":
          case "jump":
          case "branch":
          case "trap":
            break;
          default:
            mask |= effectUnknown;
        }
        for (const op of block.instructions) {
          if (op === undefined || ++work > maxWork) return undefined;
          if (op.kind === "call") {
            const incoming = callers[op.target],
              outgoing = callees[fn.id];
            if (incoming === undefined || outgoing === undefined)
              return undefined;
            incoming.push(fn.id);
            outgoing.push(op.target);
          } else mask |= instructionEffects(op);
        }
      }
      local[fn.id] = mask & ~(effectReadLocal | effectWriteLocal);
    } finally {
      bodies?.release(header.id);
    }
  }
  let exhausted = false;
  const result = solveDataflow(
    callers,
    seeds,
    (id: number): boolean => {
      let mask = local[id] ?? effectUnknown;
      const outgoing = callees[id];
      if (outgoing === undefined) throw "effect callees invariant";
      for (const callee of outgoing) {
        if (++work > maxWork) {
          exhausted = true;
          return false;
        }
        if (callee === undefined) throw "effect target invariant";
        mask |= effects[callee] ?? effectUnknown;
      }
      if (effects[id] === mask) return false;
      effects[id] = mask;
      return true;
    },
    maxWork - work,
  );
  if (!result.complete || exhausted || work + result.work > maxWork)
    return undefined;
  return effects;
}
