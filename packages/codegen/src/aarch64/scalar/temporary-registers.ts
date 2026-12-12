import type { NumberIndex } from "@tint/foundation/collections/key-index";
import type { FunctionIR, Instruction } from "@tint/ir/scalar";
import {
  nonAllocatingBlocks,
  planTemporaryRegisters,
} from "../../scalar/temporary-registers.ts";

export { nonAllocatingBlocks };

function transparent(op: Instruction): boolean {
  return (
    // Reads of records, references and reference vectors use x9..x12 and
    // the d0/d1 scratch only, so numeric homes survive them too.
    op.kind === "reference-wrap" ||
    op.kind === "string-reference" ||
    op.kind === "reference-string" ||
    op.kind === "reference-value" ||
    op.kind === "record-read" ||
    // A slot read uses x9, x10, x12 and d0/d1 only.
    op.kind === "record-slot-read" ||
    // Cached property loads use x9..x15 only, none of them a temporary home.
    op.kind === "property-load" ||
    // Element loads, stores, length reads, and cache probes use x9..x13, d0 and d1 only.
    op.kind === "element-load" ||
    op.kind === "element-store" ||
    op.kind === "general-element-load" ||
    op.kind === "general-slot-load" ||
    op.kind === "element-length" ||
    op.kind === "element-storage" ||
    op.kind === "element-count" ||
    // A cached global cell or chain check uses x9..x14 only.
    op.kind === "global-cell" ||
    op.kind === "global-chain" ||
    op.kind === "shape-match" ||
    op.kind === "shape-dispatch" ||
    op.kind === "record-has" ||
    op.kind === "reference-vector-is" ||
    op.kind === "reference-vector-length" ||
    op.kind === "reference-vector-read" ||
    op.kind === "constant" ||
    op.kind === "load" ||
    op.kind === "store" ||
    op.kind === "unary" ||
    op.kind === "binary" ||
    op.kind === "array-length" ||
    // A string's length is one load (x9, d0); code-unit reads (inline or
    // via the leaf helper) touch x9..x15 and d0/d1 only.
    op.kind === "string-length" ||
    op.kind === "string-code-unit" ||
    op.kind === "string-hash" ||
    op.kind === "array-read" ||
    op.kind === "array-element" ||
    op.kind === "array-write" ||
    op.kind === "array-store" ||
    op.kind === "bytes-load" ||
    op.kind === "bytes-store" ||
    op.kind === "bytes-word64-load" ||
    op.kind === "bytes-word64-store" ||
    op.kind === "word64-constant" ||
    op.kind === "word64-from-number" ||
    op.kind === "word64-to-number" ||
    op.kind === "word64-binary" ||
    op.kind === "word64-unary" ||
    op.kind === "word64-part" ||
    op.kind === "word64-from-parts" ||
    op.kind === "array-word64-element" ||
    op.kind === "array-word64-store" ||
    // General tags and payloads move through x9..x12 only.
    op.kind === "general-is" ||
    op.kind === "general-value" ||
    op.kind === "general-wrap" ||
    op.kind === "general-none" ||
    op.kind === "general-null" ||
    op.kind === "optional-wrap" ||
    op.kind === "optional-value" ||
    op.kind === "optional-value-or" ||
    op.kind === "optional-present" ||
    // Inline memory word accesses use x0..x3, x9..x11, d0 and d1 only.
    (op.kind === "host-call" &&
      (op.operation === "memory-read-word" ||
        op.operation === "memory-write-word"))
  );
}

function referenceTransparent(op: Instruction): boolean {
  return (
    transparent(op) && (op.kind !== "string-code-unit" || op.inBounds === true)
  );
}

function writesRefAfterAlloc(op: Instruction): boolean {
  return (
    op.kind === "array-new" ||
    op.kind === "record-new" ||
    op.kind === "reference-vector-new" ||
    op.kind === "string-literal"
  );
}

function canReuseEndedBitwise(op: Instruction): boolean {
  return (
    op.kind === "binary" &&
    (op.operator === "&" ||
      op.operator === "<<" ||
      op.operator === ">>" ||
      op.operator === ">>>" ||
      op.operator === "imul")
  );
}

const armFloatRegisters: readonly number[] = [
  16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31,
];
const armReferenceRegisters: readonly number[] = [36, 37, 38, 39, 40];
const armWordRegisters: readonly number[] = [
  51, 52, 53, 54, 55, 56, 57, 58, 59, 60,
];

/** Verified block-local SSA. Candidate 1 is numeric/boolean; candidate 2 is a
 * single-word reference; candidate 3 is an integer or boolean word, homed in
 * callee-saved x19..x28 (encoded as 32 + register), which every call and
 * helper preserves, so its lifetime may cross opaque operations. References must
 * die before every safepoint and opaque use, including call arguments. Numeric
 * allocation is unchanged and takes priority. Additional reference analysis
 * falls back to that complete plan on exhaustion. FP homes use d16..d31;
 * pointer homes encode x4..x8 as 32 + register. Transparent numeric/array
 * kernels preserve both banks. */
export function temporaryRegisters(
  fn: FunctionIR,
  candidates: Uint8Array,
  maxWork: number = 1000000,
  /** Word temporaries use x19 up to x(19 + wordRegisters - 1). */
  wordRegisters: number = 10,
  /** Instructions that may collect. A reference whose lifetime crosses an
   * opaque operation but no safepoint needs no root: it joins the word
   * temporaries (callee-saved, preserved by calls and helpers). */
  collects?: (op: Instruction) => boolean,
  /** Opaque instructions whose code preserves d16..d31 (inline allocations
   * that save and restore them around their slow-path call): numeric
   * temporaries may cross them. References still may not. */
  preservesFloats?: (op: Instruction) => boolean,
  /** Optional compact value-ID index. When supplied, `candidates` and the
   * returned register table are indexed by compact ID rather than raw SSA ID. */
  valueIds?: NumberIndex,
): Uint8Array | undefined {
  const wordBank =
    wordRegisters >= armWordRegisters.length
      ? armWordRegisters
      : wordRegisters <= 0
        ? []
        : armWordRegisters.slice(0, wordRegisters);
  const extraPreserves = preservesFloats;
  const preservesFloat =
    extraPreserves === undefined
      ? transparent
      : (op: Instruction): boolean => transparent(op) || extraPreserves(op);
  return planTemporaryRegisters(
    fn,
    candidates,
    {
      floatRegisters: armFloatRegisters,
      wordRegisters: wordBank,
      referenceRegisters: armReferenceRegisters,
      preservesFloat,
      preservesReference: referenceTransparent,
      collects,
      writesReferenceAfter: writesRefAfterAlloc,
      canReuseEndedWord: canReuseEndedBitwise,
    },
    maxWork,
    valueIds,
  );
}
