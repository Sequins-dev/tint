import type {
  Block,
  FunctionIR,
  Instruction,
  SlotBinding,
} from "../scalar/index.ts";
import {
  instructionResult,
  provenRecordReads,
  verifierRecordBudget,
} from "../scalar/index.ts";

export interface SlotCopyPropagation {
  readonly fn: FunctionIR;
  readonly visited: number;
  readonly rewritten: number;
  /** The rewrite was discarded because a direct record read lost the
   * verifier's layout proof. */
  readonly refused: boolean;
}

/** Rounds of chained copy propagation per function. */
const maximumRounds = 8;

const transparent = 0,
  valid = 1,
  invalid = 2;

/** Global copy propagation over local slots. Inlining binds each argument to a
 * fresh parameter slot, so one object is reachable through several slots and
 * facts proven on one (descriptor checks, record facts) are lost on the
 * others. A load of copy slot B becomes a load of its source A wherever every
 * path from entry reaches it through a copy store B = A with no later store to
 * A or B; the copy stores then die in store cleanup.
 *
 * Inlined calls chain copies (C = B, B = A). Each copy is processed before
 * its source, and a load rewritten to read B is then a load of B for B's own
 * rewrite, so equal values resolve to the chain's root wherever every hop is
 * valid. Rewriting one hop at a time would leave a descriptor check reading B
 * and the read it guards reading A's copy, breaking the record read proof.
 *
 * Validity is decided per copy slot over the blocks between its loads and the
 * stores that reach them (a backward region, like sparse liveness), so work
 * follows live ranges rather than blocks x slots. Slots written by
 * terminators or exception entries, parameters and the receiver are never
 * copies; such a source is accepted only where no such write intervenes,
 * which is enforced by treating them as unknown writes. */
export function propagateSlotCopies(
  fn: FunctionIR,
  budget: number,
  stableLayouts: boolean = false,
): SlotCopyPropagation | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0)
    throw "INVALID_OPTIMIZATION_BUDGET";
  const full = runCopyPropagation(fn, budget, stableLayouts, false);
  if (full === undefined || !full.refused) return full;
  // A direct record read can only lose its layout proof through reference
  // slot rewrites; retry non-reference slots so general and scalar copies
  // still propagate in functions whose reference copies were refused.
  const remaining = budget - full.visited;
  if (remaining < 0)
    return { fn, visited: full.visited, rewritten: 0, refused: true };
  const fallback = runCopyPropagation(fn, remaining, stableLayouts, true);
  if (fallback === undefined) return undefined;
  return {
    fn: fallback.fn,
    visited: full.visited + fallback.visited,
    rewritten: fallback.rewritten,
    refused: fallback.rewritten === 0 ? true : fallback.refused,
  };
}

function isReferenceSlot(type: string | undefined): boolean {
  return type === "reference" || type === "optional-reference";
}

function runCopyPropagation(
  fn: FunctionIR,
  budget: number,
  stableLayouts: boolean,
  skipReferenceSlots: boolean,
): SlotCopyPropagation | undefined {
  // A round rewrites loads of each copy to its immediate source. When that
  // source is itself a copy (nested inlining copies an argument that was a
  // parameter copy), later rounds continue down the chain, so every load
  // ends at the chain's root and facts proven on any link cover all of them.
  // A cycle of copies stops at the round cap.
  let current = fn,
    visited = 0,
    rewritten = 0;
  for (let round = 0; round < maximumRounds; round++) {
    const step = propagationRound(
      current,
      budget - visited,
      skipReferenceSlots,
    );
    if (step === undefined) return undefined;
    visited += step.visited;
    rewritten += step.rewritten;
    current = step.fn;
    const bridge = forwardCopyBridges(
      current,
      budget - visited,
      skipReferenceSlots,
    );
    if (bridge === undefined) return undefined;
    visited += bridge.visited;
    rewritten += bridge.rewritten;
    current = bridge.fn;
    if (!step.chained && bridge.rewritten === 0) break;
  }
  if (rewritten === 0) return { fn, visited, rewritten: 0, refused: false };
  // The verifier proves direct record reads by tracing their object through
  // slot stores to a descriptor check (provenRecordReads); reading a source
  // instead of its copy can move the object off that trace. Keep the input
  // when any read loses its proof.
  let reads = 0;
  for (const block of current.blocks) {
    if (block === undefined) throw "copy block invariant";
    for (const op of block.instructions)
      if (op !== undefined && op.kind === "record-read") reads++;
  }
  if (reads === 0) return { fn: current, visited, rewritten, refused: false };
  visited += reads;
  const proofs = provenRecordReads(
    current,
    verifierRecordBudget(current),
    stableLayouts,
  );
  if (proofs === undefined) return { fn, visited, rewritten: 0, refused: true };
  for (const block of current.blocks) {
    if (block === undefined) throw "copy block invariant";
    for (const op of block.instructions)
      if (op !== undefined && op.kind === "record-read" && proofs[op.id] !== 1)
        return { fn, visited, rewritten: 0, refused: true };
  }
  return { fn: current, visited, rewritten, refused: false };
}

interface PropagationRound {
  readonly fn: FunctionIR;
  readonly visited: number;
  readonly rewritten: number;
  /** Some rewritten load now reads a slot that is itself a copy. */
  readonly chained: boolean;
}

function propagationRound(
  fn: FunctionIR,
  budget: number,
  skipReferenceSlots: boolean,
): PropagationRound | undefined {
  const slotCount = fn.slots.length,
    blockCount = fn.blocks.length;
  let visited = slotCount + blockCount,
    maximum = -1;
  // Same-typed slots only: loads of the copy become loads of the source.
  if (visited > budget) return undefined;
  // Copies need every write to be a visible store: parameters and the
  // receiver are written at entry, terminator transfer slots and exception
  // slots on edges. Only the latter disqualify a source.
  const opaque = new Uint8Array(slotCount),
    edgeWritten = new Uint8Array(slotCount),
    exceptionWritten = new Uint8Array(slotCount);
  for (const parameter of fn.parameters)
    if (parameter !== undefined) opaque[parameter] = 1;
  if (fn.receiverSlot !== undefined) opaque[fn.receiverSlot] = 1;
  const definitions: (Instruction | undefined)[] = [],
    positions: number[] = [];
  for (const block of fn.blocks) {
    if (block === undefined) throw "copy block invariant";
    for (let index = 0; index < block.instructions.length; index++) {
      const op = block.instructions[index];
      if (op === undefined) throw "copy instruction invariant";
      if (++visited > budget) return undefined;
      const id = instructionResult(op);
      if (id !== undefined) {
        definitions[id] = op;
        positions[id] = index;
        if (id > maximum) maximum = id;
      }
    }
    const term = block.terminator;
    if (
      term.kind === "record" ||
      term.kind === "record-cell" ||
      term.kind === "cell"
    )
      edgeWritten[term.slot] = 1;
    if (block.exception !== undefined) {
      edgeWritten[block.exception.slot] = 1;
      exceptionWritten[block.exception.slot] = 1;
    }
  }
  // Candidate copies: 0 unknown, otherwise source + 1.
  const sources = new Uint32Array(slotCount),
    rejected = new Uint8Array(slotCount),
    loads = new Uint32Array(slotCount);
  /** The slot a store copies, or -1: the stored value is a load of another
   * slot earlier in the same block with no store to that slot between, an
   * earlier store of the same SSA value to another same-typed slot in the
   * same block with no intervening store to that slot (twin stores exposed by
   * local load forwarding), or (a refined copy) the unwrap of such a load of
   * an optional reference stored to a reference slot. A refined copy's loads
   * become an unwrap of a source load: a null test per load, which lets facts
   * the copies' checks establish (descriptor checks) hold for the source and
   * every copy of it. Only loads a checked field read takes as its object are
   * rewritten (see `guarded`). */
  function copyOf(
    block: Block,
    position: number,
    value: number,
    targetSlot: number,
  ): number {
    const valueDef = definitions[value];
    let op = valueDef;
    if (op !== undefined && op.kind === "reference-value") {
      const at = positions[op.id] ?? -1;
      if (block.instructions[at] !== op) op = undefined;
      else {
        const inner = definitions[op.value];
        op =
          inner !== undefined &&
          inner.kind === "load" &&
          fn.slots[inner.slot] === "optional-reference"
            ? inner
            : undefined;
      }
    } else if (op !== undefined && op.kind === "general-wrap") {
      const at = positions[op.id] ?? -1;
      if (block.instructions[at] !== op) op = undefined;
      else {
        const inner = definitions[op.value];
        const srcType =
          inner !== undefined && inner.kind === "load"
            ? fn.slots[inner.slot]
            : undefined;
        op =
          inner !== undefined &&
          inner.kind === "load" &&
          (srcType === "reference" ||
            srcType === "number" ||
            srcType === "boolean" ||
            srcType === "string")
            ? inner
            : undefined;
      }
    } else if (op !== undefined && op.kind === "reference-wrap") {
      const at = positions[op.id] ?? -1;
      if (block.instructions[at] !== op) op = undefined;
      else {
        const inner = definitions[op.value];
        op =
          inner !== undefined &&
          inner.kind === "load" &&
          fn.slots[inner.slot] === "reference"
            ? inner
            : undefined;
      }
    }
    if (op !== undefined && op.kind === "load") {
      const at = positions[op.id] ?? -1;
      if (block.instructions[at] === op) {
        let clobbered = false;
        for (let index = at + 1; index < position; index++) {
          const between = block.instructions[index];
          if (between === undefined) throw "copy instruction invariant";
          if (between.kind === "store" && between.slot === op.slot) {
            clobbered = true;
            break;
          }
        }
        if (!clobbered) return op.slot;
      }
    }
    const targetType = fn.slots[targetSlot];
    const defAt = valueDef === undefined ? -1 : (positions[value] ?? -1);
    if (
      targetType !== undefined &&
      defAt >= 0 &&
      block.instructions[defAt] === valueDef
    ) {
      for (let index = defAt + 1; index < position; index++) {
        const earlier = block.instructions[index];
        if (earlier === undefined) throw "copy instruction invariant";
        if (
          earlier.kind !== "store" ||
          earlier.value !== value ||
          earlier.slot === targetSlot ||
          fn.slots[earlier.slot] !== targetType
        )
          continue;
        let overwritten = false;
        for (let k = index + 1; k < position; k++) {
          const between = block.instructions[k];
          if (between === undefined) throw "copy instruction invariant";
          if (between.kind === "store" && between.slot === earlier.slot) {
            overwritten = true;
            break;
          }
        }
        if (!overwritten) return earlier.slot;
      }
    }
    return -1;
  }
  for (const block of fn.blocks) {
    if (block === undefined) throw "copy block invariant";
    for (let index = 0; index < block.instructions.length; index++) {
      const op = block.instructions[index];
      if (op === undefined) throw "copy instruction invariant";
      if (op.kind === "load") {
        loads[op.slot] = (loads[op.slot] ?? 0) + 1;
        continue;
      }
      if (op.kind !== "store" || rejected[op.slot] === 1) continue;
      visited += index;
      if (visited > budget) return undefined;
      const slot = op.slot,
        source = copyOf(block, index, op.value, slot);
      if (
        source < 0 ||
        source === slot ||
        (sources[slot] !== 0 && sources[slot] !== source + 1)
      ) {
        rejected[slot] = 1;
        continue;
      }
      sources[slot] = source + 1;
    }
  }
  /** Whether copies of `source` stored in `slot` are unwraps (see copyOf). */
  function refinedCopy(slot: number, source: number): boolean {
    return (
      fn.slots[slot] === "reference" &&
      fn.slots[source] === "optional-reference"
    );
  }
  /** Whether copies of `source` stored in `slot` are `general-wrap` boxes. */
  function wrappedGeneralCopy(slot: number, source: number): boolean {
    if (fn.slots[slot] !== "general") return false;
    const srcType = fn.slots[source];
    return (
      srcType === "reference" ||
      srcType === "number" ||
      srcType === "boolean" ||
      srcType === "string"
    );
  }
  /** Whether copies of `source` stored in `slot` are `reference-wrap` boxes. */
  function wrappedReferenceCopy(slot: number, source: number): boolean {
    return (
      fn.slots[slot] === "optional-reference" &&
      fn.slots[source] === "reference"
    );
  }
  // A refined copy's load becomes an unwrap of the source (a null test,
  // and a new value): worth it only where facts shared with the source
  // can remove a layout test, i.e. for the object of a checked field read.
  // Similarly, a wrapped copy's load is rewritten only when consumed by an
  // unwrap or tag test in the same block, eliminating cross-block box/unbox
  // chains (such as inlined method/constructor receivers).
  const guarded = new Uint8Array(maximum + 1);
  const unwrapped = new Uint8Array(maximum + 1);
  for (const block of fn.blocks) {
    if (block === undefined) throw "copy block invariant";
    for (const op of block.instructions) {
      if (op === undefined) throw "copy instruction invariant";
      if (op.kind === "general-value") unwrapped[op.value] = 1;
      else if (
        op.kind === "general-is" &&
        (op.type === "object" ||
          op.type === "number" ||
          op.type === "boolean" ||
          op.type === "string" ||
          op.type === "undefined" ||
          op.type === "null" ||
          op.type === "nullish")
      )
        unwrapped[op.value] = 1;
      else if (op.kind === "reference-value" && op.type === undefined)
        unwrapped[op.value] = 1;
    }
    const term = block.terminator;
    if (term.kind === "record" && term.operation === "read")
      guarded[term.object] = 1;
  }
  visited += blockCount;
  const candidates: number[] = [];
  for (let slot = 0; slot < slotCount; slot++) {
    if (
      rejected[slot] === 1 ||
      opaque[slot] === 1 ||
      edgeWritten[slot] === 1 ||
      sources[slot] === 0 ||
      (loads[slot] ?? 0) === 0
    )
      continue;
    const source = (sources[slot] ?? 0) - 1;
    if (exceptionWritten[source] === 1) continue;
    if (skipReferenceSlots) {
      const slotType = fn.slots[slot];
      if (slotType === fn.slots[source] && !isReferenceSlot(slotType))
        candidates.push(slot);
      continue;
    }
    if (
      fn.slots[slot] === fn.slots[source] ||
      refinedCopy(slot, source) ||
      wrappedGeneralCopy(slot, source) ||
      wrappedReferenceCopy(slot, source)
    )
      candidates.push(slot);
  }
  if (candidates.length === 0)
    return { fn, visited, rewritten: 0, chained: false };
  // Copies before their sources: order by the number of candidate hops down
  // to the chain's root (a cycle of copies is cut where it closes).
  const candidate = new Uint8Array(slotCount),
    depths = new Uint32Array(slotCount),
    depthState = new Uint8Array(slotCount),
    chain: number[] = [];
  for (const slot of candidates) {
    if (slot === undefined) throw "copy candidate invariant";
    candidate[slot] = 1;
  }
  for (const slot of candidates) {
    if (slot === undefined) throw "copy candidate invariant";
    chain.length = 0;
    let cursor = slot;
    while (candidate[cursor] === 1 && depthState[cursor] === 0) {
      depthState[cursor] = 1;
      chain.push(cursor);
      cursor = (sources[cursor] ?? 0) - 1;
    }
    let depth =
      candidate[cursor] === 1 && depthState[cursor] === 2
        ? (depths[cursor] ?? 0) + 1
        : 0;
    for (let index = chain.length - 1; index >= 0; index--) {
      const link = chain[index] ?? 0;
      depths[link] = depth++;
      depthState[link] = 2;
    }
    visited += chain.length;
  }
  candidates.sort((a: number, b: number): number => {
    const order = (depths[b] ?? 0) - (depths[a] ?? 0);
    return order !== 0 ? order : a - b;
  });

  // Predecessors (CSR) with an exception-edge flag; successors likewise.
  const predecessorCounts = new Uint32Array(blockCount + 1),
    successorCounts = new Uint32Array(blockCount + 1);
  function eachSuccessor(
    block: Block,
    visit: (target: number, exceptional: boolean) => void,
  ): void {
    const term = block.terminator;
    if (term.kind === "jump") visit(term.target, false);
    else if (
      term.kind === "branch" ||
      term.kind === "record" ||
      term.kind === "record-cell" ||
      term.kind === "cell"
    ) {
      visit(term.consequent, false);
      if (term.alternate !== term.consequent) visit(term.alternate, false);
    }
    if (block.exception !== undefined) visit(block.exception.target, true);
  }
  for (const block of fn.blocks) {
    if (block === undefined) throw "copy block invariant";
    eachSuccessor(block, (target, _exceptional) => {
      predecessorCounts[target + 1] = (predecessorCounts[target + 1] ?? 0) + 1;
      successorCounts[block.id + 1] = (successorCounts[block.id + 1] ?? 0) + 1;
    });
  }
  for (let id = 0; id < blockCount; id++) {
    predecessorCounts[id + 1] =
      (predecessorCounts[id + 1] ?? 0) + (predecessorCounts[id] ?? 0);
    successorCounts[id + 1] =
      (successorCounts[id + 1] ?? 0) + (successorCounts[id] ?? 0);
  }
  const edgeCount = predecessorCounts[blockCount] ?? 0,
    predecessors = new Uint32Array(edgeCount),
    predecessorExceptional = new Uint8Array(edgeCount),
    successors = new Uint32Array(edgeCount),
    successorExceptional = new Uint8Array(edgeCount),
    predecessorFill = predecessorCounts.slice(0, blockCount),
    successorFill = successorCounts.slice(0, blockCount);
  for (const block of fn.blocks) {
    if (block === undefined) throw "copy block invariant";
    eachSuccessor(block, (target, exceptional) => {
      const p = predecessorFill[target] ?? 0;
      predecessors[p] = block.id;
      predecessorExceptional[p] = exceptional ? 1 : 0;
      predecessorFill[target] = p + 1;
      const s = successorFill[block.id] ?? 0;
      successors[s] = target;
      successorExceptional[s] = exceptional ? 1 : 0;
      successorFill[block.id] = s + 1;
    });
  }
  visited += blockCount + edgeCount * 2;
  if (visited > budget) return undefined;

  // Per-slot blocks holding loads and stores, for candidate and source slots;
  // blocks holding loads rewritten to read a slot are added as they occur.
  const interest = new Uint8Array(slotCount);
  for (const slot of candidates) {
    if (slot === undefined) throw "copy candidate invariant";
    interest[slot] = 1;
    interest[(sources[slot] ?? 0) - 1] = 1;
  }
  const loadBlocks: number[][] = [],
    rewrittenBlocks: number[][] = [],
    storeBlocks: number[][] = [];
  for (const block of fn.blocks) {
    if (block === undefined) throw "copy block invariant";
    for (const op of block.instructions) {
      if (op === undefined) throw "copy instruction invariant";
      if (
        (op.kind !== "load" && op.kind !== "store") ||
        interest[op.slot] !== 1
      )
        continue;
      const lists = op.kind === "load" ? loadBlocks : storeBlocks;
      let list = lists[op.slot];
      if (list === undefined) {
        list = [];
        lists[op.slot] = list;
      }
      if (list[list.length - 1] !== block.id) list.push(block.id);
    }
    const term = block.terminator;
    if (
      (term.kind === "record" ||
        term.kind === "record-cell" ||
        term.kind === "cell") &&
      term.operation === "read" &&
      interest[term.slot] === 1
    ) {
      let list = storeBlocks[term.slot];
      if (list === undefined) {
        list = [];
        storeBlocks[term.slot] = list;
      }
      if (list[list.length - 1] !== block.id) list.push(block.id);
    }
  }

  // Per-candidate scratch, reset by generation stamps.
  const storeStamp = new Uint32Array(blockCount),
    listedStamp = new Uint32Array(blockCount),
    localStamp = new Uint32Array(blockCount),
    localState = new Uint8Array(blockCount),
    regionStamp = new Uint32Array(blockCount),
    falseStamp = new Uint32Array(blockCount),
    stack: number[] = [];
  let generation = 0;
  // Rewritten loads: value id -> source slot + 1.
  const replacements = new Uint32Array(maximum + 1);
  let rewritten = 0;
  /** The slot load `op` of `slot` reads after the rewrites so far. */
  function loaded(op: number, slot: number): number {
    const replacement = replacements[op] ?? 0;
    return replacement === 0 ? slot : replacement - 1;
  }
  /** Make a load (in `block`) read `source`, a load of it from now on. */
  function replace(op: number, block: number, source: number): void {
    if ((replacements[op] ?? 0) === 0) rewritten++;
    replacements[op] = source + 1;
    if (candidate[source] !== 1) return;
    let list = rewrittenBlocks[source];
    if (list === undefined) {
      list = [];
      rewrittenBlocks[source] = list;
    }
    if (list[list.length - 1] !== block) list.push(block);
  }

  /** The state just before `end` in a block, scanning backward: the copy is
   * valid (reached a copy store), invalid (a store to the source, or another
   * store to the copy) or transparent (no store to either). */
  function scan(
    block: Block,
    end: number,
    slot: number,
    source: number,
  ): number {
    for (let index = end - 1; index >= 0; index--) {
      const op = block.instructions[index];
      if (op === undefined) throw "copy instruction invariant";
      visited++;
      if (op.kind !== "store") continue;
      if (op.slot === source) return invalid;
      if (op.slot === slot)
        return copyOf(block, index, op.value, op.slot) === source
          ? valid
          : invalid;
    }
    return transparent;
  }
  function local(block: Block, slot: number, source: number): number {
    if (localStamp[block.id] !== generation) {
      localStamp[block.id] = generation;
      localState[block.id] =
        storeStamp[block.id] === generation
          ? scan(block, block.instructions.length, slot, source)
          : transparent;
    }
    return localState[block.id] ?? transparent;
  }
  /** The exit state of `from` along an edge. An exception edge may leave from
   * any instruction, so it is transparent only without stores to either
   * slot, and otherwise invalid. */
  function edgeState(
    from: number,
    exceptional: boolean,
    slot: number,
    source: number,
  ): number {
    const block = fn.blocks[from];
    if (block === undefined) throw "copy block invariant";
    if (exceptional)
      return storeStamp[from] === generation ? invalid : transparent;
    const term = block.terminator;
    if (
      (term.kind === "record" ||
        term.kind === "record-cell" ||
        term.kind === "cell") &&
      term.operation === "read" &&
      term.slot === source
    )
      return invalid;
    return local(block, slot, source);
  }

  for (const slot of candidates) {
    if (slot === undefined) throw "copy candidate invariant";
    const source = (sources[slot] ?? 0) - 1,
      refined = refinedCopy(slot, source),
      wrapped =
        wrappedGeneralCopy(slot, source) || wrappedReferenceCopy(slot, source);
    generation++;
    // Blocks reading the slot: its own loads and loads rewritten to it.
    const loadList: number[] = [];
    for (const id of loadBlocks[slot] ?? []) {
      if (id === undefined) throw "copy load block invariant";
      listedStamp[id] = generation;
      loadList.push(id);
    }
    for (const id of rewrittenBlocks[slot] ?? []) {
      if (id === undefined) throw "copy load block invariant";
      if (listedStamp[id] === generation) continue;
      listedStamp[id] = generation;
      loadList.push(id);
    }
    for (const id of storeBlocks[slot] ?? [])
      if (id !== undefined) storeStamp[id] = generation;
    for (const id of storeBlocks[source] ?? [])
      if (id !== undefined) storeStamp[id] = generation;
    // Region: blocks whose entry state matters, from loads not decided
    // within their own block, backward through transparent predecessors.
    const pendingLoads: number[] = [],
      pendingBlocks: number[] = [];
    stack.length = 0;
    for (const id of loadList) {
      if (id === undefined) throw "copy load block invariant";
      const block = fn.blocks[id];
      if (block === undefined) throw "copy block invariant";
      for (let index = 0; index < block.instructions.length; index++) {
        const op = block.instructions[index];
        if (op === undefined) throw "copy instruction invariant";
        if (op.kind !== "load" || loaded(op.id, op.slot) !== slot) continue;
        if (refined && guarded[op.id] !== 1) continue;
        if (wrapped && unwrapped[op.id] !== 1) continue;
        const state =
          storeStamp[id] === generation
            ? scan(block, index, slot, source)
            : transparent;
        if (state === valid) replace(op.id, id, source);
        else if (state === transparent) {
          pendingLoads.push(op.id);
          pendingBlocks.push(id);
          if (regionStamp[id] !== generation) {
            regionStamp[id] = generation;
            stack.push(id);
          }
        }
      }
    }
    if (pendingLoads.length === 0) continue;
    const region: number[] = [];
    while (stack.length > 0) {
      const id = stack.pop();
      if (id === undefined) throw "copy region invariant";
      region.push(id);
      const start = predecessorCounts[id] ?? 0,
        end = predecessorCounts[id + 1] ?? 0;
      for (let edge = start; edge < end; edge++) {
        if (++visited > budget) return undefined;
        const from = predecessors[edge] ?? 0;
        if (regionStamp[from] === generation) continue;
        if (
          edgeState(from, predecessorExceptional[edge] === 1, slot, source) ===
          transparent
        ) {
          regionStamp[from] = generation;
          stack.push(from);
        }
      }
    }
    // Entry states: false where some incoming edge is invalid (the entry
    // block's own entry is unknown), propagated forward through transparent
    // region blocks.
    for (const id of region) {
      if (id === undefined) throw "copy region invariant";
      let failed = id === fn.entry;
      const start = predecessorCounts[id] ?? 0,
        end = predecessorCounts[id + 1] ?? 0;
      for (let edge = start; edge < end && !failed; edge++) {
        visited++;
        if (
          edgeState(
            predecessors[edge] ?? 0,
            predecessorExceptional[edge] === 1,
            slot,
            source,
          ) === invalid
        )
          failed = true;
      }
      if (failed && falseStamp[id] !== generation) {
        falseStamp[id] = generation;
        stack.push(id);
      }
    }
    while (stack.length > 0) {
      const id = stack.pop();
      if (id === undefined) throw "copy region invariant";
      const start = successorCounts[id] ?? 0,
        end = successorCounts[id + 1] ?? 0;
      for (let edge = start; edge < end; edge++) {
        if (++visited > budget) return undefined;
        const to = successors[edge] ?? 0;
        if (regionStamp[to] !== generation || falseStamp[to] === generation)
          continue;
        if (
          edgeState(id, successorExceptional[edge] === 1, slot, source) ===
          transparent
        ) {
          falseStamp[to] = generation;
          stack.push(to);
        }
      }
    }
    if (visited > budget) return undefined;
    for (let index = 0; index < pendingLoads.length; index++) {
      const load = pendingLoads[index] ?? 0,
        block = pendingBlocks[index] ?? 0;
      if (falseStamp[block] !== generation) replace(load, block, source);
    }
  }
  if (rewritten === 0) return { fn, visited, rewritten: 0, chained: false };
  let chained = false,
    nextValue = maximum + 1;
  const blocks: Block[] = [];
  const debug = fn.debug;
  let debugSlots: SlotBinding[] | undefined;
  const aliasedTo =
    debug !== undefined && debug.slots.length > 0
      ? new Int32Array(fn.slots.length).fill(-1)
      : undefined;
  const wrappedGeneralSources = new Map<number, number>(),
    wrappedReferenceSources = new Map<number, number>();
  for (const block of fn.blocks) {
    if (block === undefined) throw "copy block invariant";
    let instructions: Instruction[] | undefined;
    wrappedGeneralSources.clear();
    wrappedReferenceSources.clear();
    for (let index = 0; index < block.instructions.length; index++) {
      const op = block.instructions[index];
      if (op === undefined) throw "copy instruction invariant";
      if (op.kind === "store") {
        if (wrappedGeneralSources.size > 0) {
          for (const [k, s] of wrappedGeneralSources)
            if (s === op.slot) wrappedGeneralSources.delete(k);
        }
        if (wrappedReferenceSources.size > 0) {
          for (const [k, s] of wrappedReferenceSources)
            if (s === op.slot) wrappedReferenceSources.delete(k);
        }
      }
      if (op.kind === "general-value" && wrappedGeneralSources.has(op.value)) {
        const srcSlot = wrappedGeneralSources.get(op.value);
        if (srcSlot !== undefined && fn.slots[srcSlot] === op.type) {
          if (instructions === undefined)
            instructions = block.instructions.slice(0, index);
          const inline = op.inline;
          instructions.push({
            kind: "load",
            id: op.id,
            slot: srcSlot,
            start: op.start,
            end: op.end,
            ...(inline === undefined ? {} : { inline }),
          });
          chained = true;
          continue;
        }
      }
      if (op.kind === "general-is" && wrappedGeneralSources.has(op.value)) {
        const srcSlot = wrappedGeneralSources.get(op.value);
        const srcType = srcSlot === undefined ? undefined : fn.slots[srcSlot];
        const knownTag =
          srcType === "reference"
            ? "object"
            : srcType === "number" ||
                srcType === "boolean" ||
                srcType === "string"
              ? srcType
              : undefined;
        if (
          knownTag !== undefined &&
          (op.type === "object" ||
            op.type === "number" ||
            op.type === "boolean" ||
            op.type === "string" ||
            op.type === "undefined" ||
            op.type === "null" ||
            op.type === "nullish")
        ) {
          if (instructions === undefined)
            instructions = block.instructions.slice(0, index);
          const inline = op.inline;
          instructions.push({
            kind: "constant",
            id: op.id,
            value: op.type === knownTag,
            start: op.start,
            end: op.end,
            ...(inline === undefined ? {} : { inline }),
          });
          continue;
        }
      }
      if (
        op.kind === "reference-value" &&
        op.type === undefined &&
        wrappedReferenceSources.has(op.value)
      ) {
        const srcSlot = wrappedReferenceSources.get(op.value);
        if (srcSlot !== undefined && fn.slots[srcSlot] === "reference") {
          if (instructions === undefined)
            instructions = block.instructions.slice(0, index);
          const inline = op.inline;
          instructions.push({
            kind: "load",
            id: op.id,
            slot: srcSlot,
            start: op.start,
            end: op.end,
            ...(inline === undefined ? {} : { inline }),
          });
          chained = true;
          continue;
        }
      }
      const replacement = op.kind === "load" ? (replacements[op.id] ?? 0) : 0;
      if (replacement === 0) {
        if (instructions !== undefined) instructions.push(op);
        continue;
      }
      if (instructions === undefined)
        instructions = block.instructions.slice(0, index);
      if (op.kind !== "load") throw "copy rewrite invariant";
      const sourceSlot = replacement - 1;
      if (aliasedTo !== undefined) {
        const previous = aliasedTo[op.slot] ?? -1;
        if (previous === -1) aliasedTo[op.slot] = sourceSlot;
        else if (previous !== sourceSlot) aliasedTo[op.slot] = -2;
      }
      if (candidate[sourceSlot] === 1) chained = true;
      if (refinedCopy(op.slot, sourceSlot)) {
        const loaded = nextValue++,
          inline = op.inline;
        instructions.push({ ...op, id: loaded, slot: sourceSlot });
        instructions.push({
          kind: "reference-value",
          id: op.id,
          value: loaded,
          start: op.start,
          end: op.end,
          ...(inline === undefined ? {} : { inline }),
        });
      } else if (wrappedGeneralCopy(op.slot, sourceSlot)) {
        const loaded = nextValue++,
          inline = op.inline;
        instructions.push({ ...op, id: loaded, slot: sourceSlot });
        instructions.push({
          kind: "general-wrap",
          id: op.id,
          value: loaded,
          start: op.start,
          end: op.end,
          ...(inline === undefined ? {} : { inline }),
        });
        wrappedGeneralSources.set(op.id, sourceSlot);
      } else if (wrappedReferenceCopy(op.slot, sourceSlot)) {
        const loaded = nextValue++,
          inline = op.inline;
        instructions.push({ ...op, id: loaded, slot: sourceSlot });
        instructions.push({
          kind: "reference-wrap",
          id: op.id,
          value: loaded,
          start: op.start,
          end: op.end,
          ...(inline === undefined ? {} : { inline }),
        });
        wrappedReferenceSources.set(op.id, sourceSlot);
      } else instructions.push({ ...op, slot: sourceSlot });
    }
    blocks.push(
      instructions === undefined ? block : { ...block, instructions },
    );
  }
  if (debug !== undefined && aliasedTo !== undefined)
    for (const binding of debug.slots) {
      if (binding === undefined) throw "copy debug slot invariant";
      const sourceSlot = aliasedTo[binding.slot] ?? -1;
      if (sourceSlot < 0) continue;
      if (debugSlots === undefined) debugSlots = debug.slots.slice();
      let exists = false;
      for (const entry of debugSlots)
        if (
          entry !== undefined &&
          entry.slot === sourceSlot &&
          entry.variable === binding.variable
        ) {
          exists = true;
          break;
        }
      if (!exists)
        debugSlots.push({ slot: sourceSlot, variable: binding.variable });
    }
  return {
    fn:
      debug === undefined || debugSlots === undefined
        ? { ...fn, blocks }
        : { ...fn, blocks, debug: { ...debug, slots: debugSlots } },
    visited,
    rewritten,
    chained,
  };
}

interface CopyBridgeRound {
  readonly fn: FunctionIR;
  readonly visited: number;
  readonly rewritten: number;
}

/** Forward single-read bridge slots directly into their destination slot when
 * every predecessor of the consuming join block jumps unconditionally to it,
 * writes the bridge slot without reading or writing the destination afterward,
 * and no other block writes the bridge slot. Eliminates join-merge copies such
 * as `b1: st(T, v1); jmp b3 / b2: st(T, v2); jmp b3 / b3: st(D, ld(T))`. */
function forwardCopyBridges(
  fn: FunctionIR,
  budget: number,
  skipReferenceSlots: boolean,
): CopyBridgeRound | undefined {
  const slotCount = fn.slots.length,
    blockCount = fn.blocks.length;
  let visited = slotCount + blockCount;
  if (visited > budget) return undefined;
  const opaque = new Uint8Array(slotCount),
    loads = new Uint32Array(slotCount),
    exPred = new Uint8Array(blockCount),
    preds: number[][] = [],
    storeBlocks: number[][] = [];
  for (let i = 0; i < blockCount; i++) preds.push([]);
  for (let i = 0; i < slotCount; i++) storeBlocks.push([]);
  for (const parameter of fn.parameters)
    if (parameter !== undefined) opaque[parameter] = 1;
  if (fn.receiverSlot !== undefined) opaque[fn.receiverSlot] = 1;
  for (const block of fn.blocks) {
    if (block === undefined) throw "copy bridge block invariant";
    for (const op of block.instructions) {
      if (op === undefined) throw "copy bridge instruction invariant";
      if (++visited > budget) return undefined;
      if (op.kind === "load") loads[op.slot] = (loads[op.slot] ?? 0) + 1;
      else if (op.kind === "store") {
        const list = storeBlocks[op.slot];
        if (list !== undefined && list[list.length - 1] !== block.id)
          list.push(block.id);
      }
    }
    const term = block.terminator;
    if (term.kind === "jump") {
      const list = preds[term.target];
      if (list !== undefined) list.push(block.id);
    } else if (
      term.kind === "branch" ||
      term.kind === "record" ||
      term.kind === "record-cell" ||
      term.kind === "cell"
    ) {
      const cList = preds[term.consequent];
      if (cList !== undefined) cList.push(block.id);
      if (term.alternate !== term.consequent) {
        const aList = preds[term.alternate];
        if (aList !== undefined) aList.push(block.id);
      }
    }
    if (
      term.kind === "record" ||
      term.kind === "record-cell" ||
      term.kind === "cell"
    )
      opaque[term.slot] = 1;
    const ex = block.exception;
    if (ex !== undefined) {
      opaque[ex.slot] = 1;
      exPred[ex.target] = 1;
    }
  }
  const tempToDest = new Int32Array(slotCount).fill(-1),
    claimed = new Uint8Array(slotCount),
    removedStores = new Map<number, Set<number>>();
  let rewritten = 0;
  for (const block of fn.blocks) {
    if (block === undefined) throw "copy bridge block invariant";
    if (
      block.id === fn.entry ||
      block.exception !== undefined ||
      exPred[block.id] === 1
    )
      continue;
    const blockPreds = preds[block.id];
    if (blockPreds === undefined || blockPreds.length === 0) continue;
    const loadSlotById = new Map<number, number>();
    for (let si = 0; si < block.instructions.length; si++) {
      const op = block.instructions[si];
      if (op === undefined) throw "copy bridge instruction invariant";
      if (op.kind === "load") {
        loadSlotById.set(op.id, op.slot);
        continue;
      }
      if (op.kind !== "store") continue;
      const tempSlot = loadSlotById.get(op.value);
      if (tempSlot === undefined) continue;
      const destSlot = op.slot;
      if (
        tempSlot === destSlot ||
        opaque[tempSlot] === 1 ||
        claimed[tempSlot] === 1 ||
        claimed[destSlot] === 1 ||
        loads[tempSlot] !== 1
      )
        continue;
      const slotType = fn.slots[tempSlot];
      if (slotType === undefined || slotType !== fn.slots[destSlot]) continue;
      if (skipReferenceSlots && isReferenceSlot(slotType)) continue;
      const writers = storeBlocks[tempSlot];
      if (writers === undefined || writers.length !== blockPreds.length)
        continue;
      // Ensure no load/store of destSlot and no store of tempSlot precede si.
      let ok = true;
      for (let k = 0; k < si; k++) {
        if (++visited > budget) return undefined;
        const prior = block.instructions[k];
        if (prior === undefined) throw "copy bridge instruction invariant";
        if (
          (prior.kind === "load" || prior.kind === "store") &&
          prior.slot === destSlot
        ) {
          ok = false;
          break;
        }
        if (prior.kind === "store" && prior.slot === tempSlot) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      // Every predecessor must jump directly to block, write tempSlot, and not
      // touch destSlot after its first write to tempSlot.
      for (const pid of blockPreds) {
        if (pid === undefined || pid === block.id) {
          ok = false;
          break;
        }
        if (writers.indexOf(pid) < 0) {
          ok = false;
          break;
        }
        const pred = fn.blocks[pid];
        if (pred === undefined || pred.exception !== undefined) {
          ok = false;
          break;
        }
        const predTerm = pred.terminator;
        if (predTerm.kind !== "jump" || predTerm.target !== block.id) {
          ok = false;
          break;
        }
        let seenTemp = false;
        for (const pOp of pred.instructions) {
          if (pOp === undefined) throw "copy bridge instruction invariant";
          if (++visited > budget) return undefined;
          if (pOp.kind === "store" && pOp.slot === tempSlot) {
            seenTemp = true;
            continue;
          }
          if (
            seenTemp &&
            (pOp.kind === "load" || pOp.kind === "store") &&
            pOp.slot === destSlot
          ) {
            ok = false;
            break;
          }
        }
        if (!ok || !seenTemp) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      claimed[tempSlot] = 1;
      claimed[destSlot] = 1;
      tempToDest[tempSlot] = destSlot;
      let removed = removedStores.get(block.id);
      if (removed === undefined) {
        removed = new Set<number>();
        removedStores.set(block.id, removed);
      }
      removed.add(si);
      rewritten++;
    }
  }
  if (rewritten === 0) return { fn, visited, rewritten: 0 };
  const blocks: Block[] = [];
  for (const block of fn.blocks) {
    if (block === undefined) throw "copy bridge block invariant";
    const dropSet = removedStores.get(block.id);
    let instructions: Instruction[] | undefined;
    for (let index = 0; index < block.instructions.length; index++) {
      const op = block.instructions[index];
      if (op === undefined) throw "copy bridge instruction invariant";
      if (dropSet !== undefined && dropSet.has(index)) {
        if (instructions === undefined)
          instructions = block.instructions.slice(0, index);
        continue;
      }
      if (
        (op.kind === "load" || op.kind === "store") &&
        (tempToDest[op.slot] ?? -1) >= 0
      ) {
        const dest = tempToDest[op.slot] ?? -1;
        if (instructions === undefined)
          instructions = block.instructions.slice(0, index);
        instructions.push({ ...op, slot: dest });
        continue;
      }
      if (instructions !== undefined) instructions.push(op);
    }
    blocks.push(
      instructions === undefined ? block : { ...block, instructions },
    );
  }
  const debug = fn.debug;
  let debugSlots: SlotBinding[] | undefined;
  if (debug !== undefined && debug.slots.length > 0) {
    for (const binding of debug.slots) {
      if (binding === undefined) throw "copy debug slot invariant";
      const destSlot = tempToDest[binding.slot] ?? -1;
      if (destSlot < 0) continue;
      if (debugSlots === undefined) debugSlots = debug.slots.slice();
      let exists = false;
      for (const entry of debugSlots)
        if (
          entry !== undefined &&
          entry.slot === destSlot &&
          entry.variable === binding.variable
        ) {
          exists = true;
          break;
        }
      if (!exists)
        debugSlots.push({ slot: destSlot, variable: binding.variable });
    }
  }
  return {
    fn:
      debug === undefined || debugSlots === undefined
        ? { ...fn, blocks }
        : { ...fn, blocks, debug: { ...debug, slots: debugSlots } },
    visited,
    rewritten,
  };
}
