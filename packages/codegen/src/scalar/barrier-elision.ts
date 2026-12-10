import {
  effectAllocate,
  instructionEffects,
  instructionResult,
  type Block,
  type FunctionIR,
  type Instruction,
  type ScalarType,
} from "@tint/ir/scalar";

/** Static proofs that specific generational write barriers are redundant:
 * either the target object is freshly allocated with no intervening safepoint
 * (still in the nursery, or directly allocated in old space and already
 * remembered by the allocator before initialization), or the stored value can
 * never refer to a nursery object (null/undefined/primitive/image-resident
 * string literal). */
export interface BarrierElisionPlan {
  /** 1 for blocks whose `record` write or `record-cell` write/initialize
   * terminator needs no generational write barrier. */
  readonly skipTerminator: Uint8Array;
  /** `record-slot-write` and `reference-vector-write` instructions that need
   * no generational write barrier. */
  readonly skipInstruction: ReadonlySet<Instruction>;
}

function isNonReferenceScalar(type: ScalarType | undefined): boolean {
  return (
    type === "number" ||
    type === "boolean" ||
    type === "optional-number" ||
    type === "optional-boolean" ||
    type === "word64"
  );
}

function maySafepoint(
  op: Instruction,
  noSafepoints: Uint8Array | undefined,
): boolean {
  if (op.kind === "call") {
    return noSafepoints === undefined || noSafepoints[op.target] !== 1;
  }
  return (instructionEffects(op) & effectAllocate) !== 0;
}

function getBit(words: Uint32Array, base: number, slot: number): boolean {
  return (((words[base + (slot >>> 5)] ?? 0) >>> (slot & 31)) & 1) !== 0;
}

function setBit(
  words: Uint32Array,
  base: number,
  slot: number,
  value: boolean,
): void {
  const index = base + (slot >>> 5),
    mask = 1 << (slot & 31);
  if (value) words[index] = (words[index] ?? 0) | mask;
  else words[index] = (words[index] ?? 0) & ~mask;
}

function normalSuccessors(block: Block): readonly number[] {
  const t = block.terminator;
  switch (t.kind) {
    case "jump":
      return [t.target];
    case "branch":
    case "record":
    case "record-cell":
    case "cell":
      return t.consequent === t.alternate
        ? [t.consequent]
        : [t.consequent, t.alternate];
    default:
      return [];
  }
}

/** Computes provably redundant generational write barriers for `fn`. Returns
 * `undefined` if the function layout is non-dense or the work budget is
 * exhausted, in which case emission keeps every barrier. */
export function planBarrierElision(
  fn: FunctionIR,
  noSafepoints: Uint8Array | undefined,
  valueType: (id: number) => ScalarType,
  budget: number,
): BarrierElisionPlan | undefined {
  const blockCount = fn.blocks.length;
  if (blockCount === 0) {
    return {
      skipTerminator: new Uint8Array(0),
      skipInstruction: new Set<Instruction>(),
    };
  }
  let hasCandidate = false;
  for (let i = 0; i < blockCount; i++) {
    const block = fn.blocks[i];
    if (block === undefined || block.id !== i) return undefined;
    const t = block.terminator;
    if (
      (t.kind === "record" && t.operation === "write") ||
      (t.kind === "record-cell" &&
        (t.operation === "write" || t.operation === "initialize"))
    ) {
      hasCandidate = true;
    } else if (!hasCandidate) {
      for (const op of block.instructions) {
        if (
          op !== undefined &&
          (op.kind === "record-slot-write" ||
            op.kind === "reference-vector-write" ||
            op.kind === "property-store")
        ) {
          hasCandidate = true;
          break;
        }
      }
    }
  }
  if (!hasCandidate) {
    return {
      skipTerminator: new Uint8Array(blockCount),
      skipInstruction: new Set<Instruction>(),
    };
  }
  const slotCount = fn.slots.length,
    stride = Math.ceil(slotCount / 32);
  let work = blockCount * (stride * 2 + 1);
  if (!Number.isSafeInteger(work) || work > budget) return undefined;

  const preds: number[][] = [],
    exceptionTarget = new Uint8Array(blockCount);
  for (let i = 0; i < blockCount; i++) preds.push([]);
  for (let i = 0; i < blockCount; i++) {
    const block = fn.blocks[i];
    if (block === undefined) return undefined;
    if (block.exception !== undefined)
      exceptionTarget[block.exception.target] = 1;
    const succs = normalSuccessors(block);
    for (let s = 0; s < succs.length; s++) {
      const target = succs[s];
      if (target === undefined) continue;
      const list = preds[target];
      if (list === undefined) return undefined;
      list.push(i);
    }
  }

  const inFresh = new Uint32Array(blockCount * stride),
    outFresh = new Uint32Array(blockCount * stride),
    inNonYoung = new Uint32Array(blockCount * stride),
    outNonYoung = new Uint32Array(blockCount * stride),
    curFresh = new Uint32Array(stride),
    curNonYoung = new Uint32Array(stride),
    visited = new Uint8Array(blockCount),
    queued = new Uint8Array(blockCount),
    queue: number[] = [];

  if (fn.entry >= 0 && fn.entry < blockCount) {
    queue.push(fn.entry);
    queued[fn.entry] = 1;
  }

  const freshVals = new Set<number>(),
    nonYoungVals = new Set<number>(),
    skipTerminator = new Uint8Array(blockCount),
    skipInstruction = new Set<Instruction>();

  function transfer(block: Block, record: boolean): void {
    const base = block.id * stride;
    for (let w = 0; w < stride; w++) {
      curFresh[w] = inFresh[base + w] ?? 0;
      curNonYoung[w] = inNonYoung[base + w] ?? 0;
    }
    freshVals.clear();
    nonYoungVals.clear();
    for (const op of block.instructions) {
      if (op === undefined) continue;
      if (maySafepoint(op, noSafepoints)) {
        curFresh.fill(0);
        freshVals.clear();
        if (op.kind === "record-new" || op.kind === "reference-vector-new") {
          freshVals.add(op.id);
        }
      } else {
        if (op.kind === "load") {
          if (getBit(curFresh, 0, op.slot)) freshVals.add(op.id);
        } else if (op.kind === "store") {
          setBit(curFresh, 0, op.slot, freshVals.has(op.value));
        } else if (
          op.kind === "reference-value" ||
          op.kind === "reference-wrap" ||
          op.kind === "general-wrap" ||
          op.kind === "general-value"
        ) {
          if (freshVals.has(op.value)) freshVals.add(op.id);
        }
      }
      if (op.kind === "load") {
        if (
          getBit(curNonYoung, 0, op.slot) ||
          isNonReferenceScalar(fn.slots[op.slot])
        ) {
          nonYoungVals.add(op.id);
        }
      } else if (op.kind === "store") {
        setBit(curNonYoung, 0, op.slot, nonYoungVals.has(op.value));
      } else if (
        op.kind === "reference-none" ||
        op.kind === "string-none" ||
        op.kind === "general-none" ||
        op.kind === "general-null" ||
        op.kind === "undefined" ||
        op.kind === "constant" ||
        op.kind === "string-literal" ||
        op.kind === "function-address" ||
        op.kind === "record-descriptor-address" ||
        op.kind === "boolean-none" ||
        op.kind === "boolean-wrap" ||
        op.kind === "optional-wrap"
      ) {
        nonYoungVals.add(op.id);
      } else if (op.kind === "general-wrap" || op.kind === "primitive-wrap") {
        if (
          nonYoungVals.has(op.value) ||
          isNonReferenceScalar(valueType(op.value))
        ) {
          nonYoungVals.add(op.id);
        }
      } else if (
        op.kind === "reference-wrap" ||
        op.kind === "reference-value" ||
        op.kind === "string-wrap" ||
        op.kind === "string-value" ||
        op.kind === "string-reference" ||
        op.kind === "reference-string" ||
        op.kind === "general-value" ||
        op.kind === "primitive-reference"
      ) {
        if (nonYoungVals.has(op.value)) nonYoungVals.add(op.id);
      } else {
        const id = instructionResult(op);
        if (id !== undefined && isNonReferenceScalar(valueType(id))) {
          nonYoungVals.add(id);
        }
      }
      if (record) {
        if (op.kind === "record-slot-write") {
          if (freshVals.has(op.object) || nonYoungVals.has(op.value)) {
            skipInstruction.add(op);
          }
        } else if (op.kind === "reference-vector-write") {
          if (freshVals.has(op.vector) || nonYoungVals.has(op.value)) {
            skipInstruction.add(op);
          }
        } else if (op.kind === "property-store") {
          // Only elide the value barrier when the stored value is provably
          // non-young; shape transitions still emit their own barrier in
          // codegen.
          if (nonYoungVals.has(op.value)) {
            skipInstruction.add(op);
          }
        }
      }
    }
    const t = block.terminator;
    if (record) {
      if (
        (t.kind === "record" && t.operation === "write") ||
        (t.kind === "record-cell" &&
          (t.operation === "write" || t.operation === "initialize"))
      ) {
        if (
          freshVals.has(t.object) ||
          getBit(curNonYoung, 0, t.slot) ||
          isNonReferenceScalar(fn.slots[t.slot])
        ) {
          skipTerminator[block.id] = 1;
        }
      }
    }
    if (
      (t.kind === "record" || t.kind === "record-cell" || t.kind === "cell") &&
      t.operation === "read"
    ) {
      setBit(curFresh, 0, t.slot, false);
      setBit(curNonYoung, 0, t.slot, false);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const id = queue[head++];
    if (id === undefined) continue;
    queued[id] = 0;
    const block = fn.blocks[id];
    if (block === undefined) return undefined;
    work += block.instructions.length + stride * 2 + 1;
    if (work > budget) return undefined;

    const base = id * stride;
    if (stride > 0) {
      if (id === fn.entry || exceptionTarget[id] === 1) {
        for (let w = 0; w < stride; w++) {
          inFresh[base + w] = 0;
          inNonYoung[base + w] = 0;
        }
      } else {
        const list = preds[id];
        if (list === undefined) return undefined;
        let first = true;
        for (let p = 0; p < list.length; p++) {
          const pred = list[p];
          if (pred === undefined || visited[pred] === 0) continue;
          const pBase = pred * stride;
          if (first) {
            for (let w = 0; w < stride; w++) {
              inFresh[base + w] = outFresh[pBase + w] ?? 0;
              inNonYoung[base + w] = outNonYoung[pBase + w] ?? 0;
            }
            first = false;
          } else {
            for (let w = 0; w < stride; w++) {
              inFresh[base + w] =
                (inFresh[base + w] ?? 0) & (outFresh[pBase + w] ?? 0);
              inNonYoung[base + w] =
                (inNonYoung[base + w] ?? 0) & (outNonYoung[pBase + w] ?? 0);
            }
          }
        }
        if (first) {
          for (let w = 0; w < stride; w++) {
            inFresh[base + w] = 0;
            inNonYoung[base + w] = 0;
          }
        }
      }
    }

    transfer(block, false);

    let changed = visited[id] === 0;
    visited[id] = 1;
    for (let w = 0; w < stride; w++) {
      const f = curFresh[w] ?? 0,
        ny = curNonYoung[w] ?? 0;
      if ((outFresh[base + w] ?? 0) !== f) {
        outFresh[base + w] = f;
        changed = true;
      }
      if ((outNonYoung[base + w] ?? 0) !== ny) {
        outNonYoung[base + w] = ny;
        changed = true;
      }
    }
    if (changed) {
      const succs = normalSuccessors(block);
      for (let s = 0; s < succs.length; s++) {
        const target = succs[s];
        if (target === undefined) continue;
        if (queued[target] === 0) {
          queued[target] = 1;
          queue.push(target);
        }
      }
      if (block.exception !== undefined) {
        const handler = block.exception.target;
        if (queued[handler] === 0) {
          queued[handler] = 1;
          queue.push(handler);
        }
      }
    }
  }

  for (let i = 0; i < blockCount; i++) {
    if (visited[i] === 0) continue;
    const block = fn.blocks[i];
    if (block === undefined) continue;
    transfer(block, true);
  }

  return { skipTerminator, skipInstruction };
}
