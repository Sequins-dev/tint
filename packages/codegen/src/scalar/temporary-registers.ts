import type { NumberIndex } from "@tint/foundation/collections/key-index";
import {
  instructionResult,
  instructionEffects,
  effectAllocate,
  visitInstructionOperands,
  visitTerminatorOperands,
  type FunctionIR,
  type Instruction,
  type Terminator,
} from "@tint/ir/scalar";

/** Architecture-provided register banks and preservation predicates for
 * block-local SSA temporary register allocation. */
export interface TemporaryRegisterConfig {
  /** Encoded register IDs for candidate 1 (float/numeric temporaries). */
  readonly floatRegisters: readonly number[];
  /** Encoded register IDs for candidate 3 (preserved word temporaries). */
  readonly wordRegisters: readonly number[];
  /** Encoded register IDs for candidate 2 (volatile pointer/reference temporaries). */
  readonly referenceRegisters: readonly number[];
  /** Returns true when `op` preserves `floatRegisters`. */
  readonly preservesFloat: (op: Instruction) => boolean;
  /** Returns true when `op` preserves `referenceRegisters`. */
  readonly preservesReference: (op: Instruction) => boolean;
  /** Instructions that may collect. When provided, candidate 2 references
   * disqualified only by clobbering `referenceRegisters` (and never crossing
   * a safepoint) can promote to `wordRegisters`. */
  readonly collects?: ((op: Instruction) => boolean) | undefined;
  /** Returns true when `op` writes a candidate 2 result after its own opaque
   * or collecting work, so the result may start a live range at `op`. */
  readonly writesReferenceAfter?: ((op: Instruction) => boolean) | undefined;
  /** Returns true when `op` may reuse a `wordRegisters` entry whose last use
   * ends at `op` itself. */
  readonly canReuseEndedWord?: ((op: Instruction) => boolean) | undefined;
  /** Returns true when `term` may consume a temporary of `candidateKind`. */
  readonly allowsTerminator?:
    ((term: Terminator, candidateKind: number) => boolean) | undefined;
}

function defaultAllowsTerminator(
  term: Terminator,
  candidateKind: number,
): boolean {
  return (
    term.kind === "return" ||
    term.kind === "branch" ||
    (candidateKind === 2 && term.kind === "record" && term.operation === "read")
  );
}

/** Verified block-local SSA temporary register planner.
 * Candidate 1 is float/numeric; candidate 2 is a volatile single-word
 * pointer/reference (or volatile word); candidate 3 is a preserved word
 * temporary whose lifetime may cross opaque operations. References must die
 * before every safepoint and opaque use, including call arguments. Numeric
 * allocation takes priority; reference analysis falls back to that complete
 * plan on budget exhaustion. */
export function planTemporaryRegisters(
  fn: FunctionIR,
  candidates: Uint8Array,
  config: TemporaryRegisterConfig,
  maxWork: number = 1000000,
  valueIds?: NumberIndex,
): Uint8Array | undefined {
  if (
    !Number.isSafeInteger(maxWork) ||
    maxWork < 1 ||
    candidates.length * 5 > maxWork
  )
    return undefined;
  const floatRegs = config.floatRegisters;
  const wordRegs = config.wordRegisters;
  const refRegs = config.referenceRegisters;
  const preservesFloat = config.preservesFloat;
  const preservesReference = config.preservesReference;
  const collects = config.collects;
  const writesReferenceAfter = config.writesReferenceAfter;
  const canReuseEndedWord = config.canReuseEndedWord;
  const allowsTerminator = config.allowsTerminator;
  let work = candidates.length * 5,
    position = 0,
    safepoints = 0,
    epoch = 0,
    referenceEpoch = 0,
    hasReferenceCandidate = false,
    hasWordCandidate = false;
  const starts = new Uint32Array(candidates.length),
    ends = new Uint32Array(candidates.length),
    epochs = new Uint32Array(candidates.length),
    safepointsAt = new Uint32Array(candidates.length),
    crossed = new Uint8Array(candidates.length),
    blocked = new Uint8Array(candidates.length),
    valid = new Uint8Array(candidates),
    registers = new Uint8Array(candidates.length),
    occupied = new Uint32Array(Math.max(floatRegs.length, refRegs.length, 1));
  for (const block of fn.blocks) {
    if (block === undefined) throw "temporary block invariant";
    for (const op of block.instructions) {
      if (op === undefined) throw "temporary instruction invariant";
      if (++work > maxWork) return undefined;
      position++;
      const safe = preservesFloat(op),
        referenceSafe = preservesReference(op);
      if (!safe) epoch++;
      if (!referenceSafe) referenceEpoch++;
      // Calls take their arguments before they may collect (callees root
      // their parameters); allocations read operands after allocating.
      const collecting = collects === undefined || collects(op),
        call = op.kind === "call" || op.kind === "call-indirect";
      if (collecting && !call) safepoints++;
      visitInstructionOperands(op, (rawId) => {
        work++;
        const id = valueIds === undefined ? rawId : valueIds.lookup(rawId);
        if (id < 0 || id >= candidates.length) return;
        ends[id] = position;
        if (safepoints !== (safepointsAt[id] ?? 0)) crossed[id] = 1;
        if (candidates[id] === 3) return;
        const reference = candidates[id] === 2;
        if (
          !(reference ? referenceSafe : safe) ||
          epochs[id] !== (reference ? referenceEpoch : epoch)
        )
          valid[id] = 0;
      });
      if (collecting && call) safepoints++;
      const rawId = instructionResult(op);
      if (rawId !== undefined) {
        const id = valueIds === undefined ? rawId : valueIds.lookup(rawId);
        if (id < 0 || id >= candidates.length) return undefined;
        starts[id] = position;
        safepointsAt[id] = safepoints;
        const reference = candidates[id] === 2;
        if (reference) hasReferenceCandidate = true;
        if (candidates[id] === 3) hasWordCandidate = true;
        epochs[id] = reference ? referenceEpoch : epoch;
        const writesRefAfter =
          collects !== undefined &&
          reference &&
          writesReferenceAfter !== undefined &&
          writesReferenceAfter(op);
        if (
          candidates[id] !== 3 &&
          !writesRefAfter &&
          !(reference ? referenceSafe : safe)
        )
          valid[id] = 0;
      }
    }
    position++;
    const term = block.terminator;
    visitTerminatorOperands(term, (rawId) => {
      work++;
      const id = valueIds === undefined ? rawId : valueIds.lookup(rawId);
      if (id < 0 || id >= candidates.length) return;
      ends[id] = position;
      if (safepoints !== (safepointsAt[id] ?? 0)) crossed[id] = 1;
      const cand = candidates[id] ?? 0;
      const termBlocked =
        allowsTerminator === undefined
          ? term.kind !== "return" &&
            term.kind !== "branch" &&
            !(term.kind === "record" && term.operation === "read")
          : !allowsTerminator(term, 3);
      if (termBlocked) blocked[id] = 1;
      const termAllowed =
        allowsTerminator === undefined
          ? defaultAllowsTerminator(term, cand)
          : allowsTerminator(term, cand);
      if (
        (cand !== 3 && epochs[id] !== (cand === 2 ? referenceEpoch : epoch)) ||
        !termAllowed
      )
        valid[id] = 0;
    });
    if (work > maxWork) return undefined;
  }
  // References disqualified only by operations that clobber volatile pointer
  // registers become preserved word temporaries when no safepoint falls inside
  // their lifetime and preserved word registers are available.
  if (collects !== undefined && wordRegs.length > 0)
    for (let id = 0; id < candidates.length; id++)
      if (
        candidates[id] === 2 &&
        valid[id] !== 2 &&
        crossed[id] !== 1 &&
        blocked[id] !== 1
      ) {
        valid[id] = 3;
        hasWordCandidate = true;
      }
  if (floatRegs.length > 0) {
    for (const block of fn.blocks) {
      if (block === undefined) throw "temporary block invariant";
      for (let r = 0; r < floatRegs.length; r++) occupied[r] = 0;
      for (const op of block.instructions) {
        if (op === undefined) throw "temporary instruction invariant";
        if (++work > maxWork) return undefined;
        const rawId = instructionResult(op);
        if (rawId === undefined) continue;
        const id = valueIds === undefined ? rawId : valueIds.lookup(rawId);
        if (id < 0 || valid[id] !== 1) continue;
        const start = starts[id] ?? 0,
          end = ends[id] ?? 0;
        if (end <= start) continue;
        for (let r = 0; r < floatRegs.length; r++) {
          if (++work > maxWork) return undefined;
          if ((occupied[r] ?? 0) < start) {
            occupied[r] = end;
            registers[id] = floatRegs[r] ?? 0;
            break;
          }
        }
      }
    }
  }
  if (hasWordCandidate && wordRegs.length > 0) {
    const words = new Uint32Array(wordRegs.length);
    for (const block of fn.blocks) {
      if (block === undefined) throw "word temporary block invariant";
      words.fill(0);
      for (const op of block.instructions) {
        if (op === undefined) throw "word temporary instruction invariant";
        if (++work > maxWork) return undefined;
        const rawId = instructionResult(op);
        if (rawId === undefined) continue;
        const id = valueIds === undefined ? rawId : valueIds.lookup(rawId);
        if (id < 0 || valid[id] !== 3) continue;
        const start = starts[id] ?? 0,
          end = ends[id] ?? 0;
        if (end <= start) continue;
        const canReuse =
          canReuseEndedWord !== undefined && canReuseEndedWord(op);
        for (let r = 0; r < wordRegs.length; r++)
          if (
            (words[r] ?? 0) < start ||
            (canReuse && (words[r] ?? 0) === start)
          ) {
            words[r] = end;
            registers[id] = wordRegs[r] ?? 0;
            break;
          }
      }
    }
  }
  if (!hasReferenceCandidate || refRegs.length === 0) return registers;
  let hasReference = false;
  for (let id = 0; id < valid.length; id++) {
    if (++work > maxWork) return registers;
    if (valid[id] === 2) {
      hasReference = true;
      break;
    }
  }
  if (!hasReference) return registers;
  work += candidates.length;
  if (work > maxWork) return registers;
  const result = new Uint8Array(registers);
  for (const block of fn.blocks) {
    if (block === undefined) throw "reference temporary block invariant";
    for (let r = 0; r < refRegs.length; r++) occupied[r] = 0;
    for (const op of block.instructions) {
      if (op === undefined) throw "reference temporary instruction invariant";
      if (++work > maxWork) return registers;
      const rawId = instructionResult(op);
      if (rawId === undefined) continue;
      const id = valueIds === undefined ? rawId : valueIds.lookup(rawId);
      if (id < 0 || valid[id] !== 2) continue;
      const start = starts[id] ?? 0,
        end = ends[id] ?? 0;
      if (end <= start) continue;
      for (let r = 0; r < refRegs.length; r++) {
        if (++work > maxWork) return registers;
        if ((occupied[r] ?? 0) < start) {
          occupied[r] = end;
          result[id] = refRegs[r] ?? 0;
          break;
        }
      }
    }
  }
  return result;
}

/** Closed cooperative-GC IR. A proven nonallocating block cannot observe stale
 * temporary roots. The emitter must clear the entire temporary pool before
 * every other block, including catch targets. Failure retains the old policy. */
export function nonAllocatingBlocks(
  fn: FunctionIR,
  noSafepoints: Uint8Array,
  maxWork: number = 1000000,
): Uint8Array | undefined {
  if (!Number.isSafeInteger(maxWork) || maxWork < 1) return undefined;
  let work = 0,
    maximum = 0;
  for (const block of fn.blocks) {
    if (block === undefined || ++work > maxWork || block.id >= maxWork)
      return undefined;
    maximum = Math.max(maximum, block.id);
  }
  work += maximum + 1;
  if (work > maxWork) return undefined;
  const result = new Uint8Array(maximum + 1);
  for (const block of fn.blocks) {
    if (block === undefined) throw "temporary root block invariant";
    let safe: boolean = true;
    switch (block.terminator.kind) {
      case "return":
      case "jump":
      case "branch":
      case "trap":
      case "record":
      case "record-cell":
      case "cell":
      case "throw":
      case "throw-literal":
        break;
      default:
        safe = false;
    }
    for (const op of block.instructions) {
      if (op === undefined || ++work > maxWork) return undefined;
      if (op.kind === "call") {
        if (noSafepoints[op.target] !== 1) safe = false;
      } else if ((instructionEffects(op) & effectAllocate) !== 0) safe = false;
    }
    result[block.id] = safe ? 1 : 0;
  }
  return result;
}
