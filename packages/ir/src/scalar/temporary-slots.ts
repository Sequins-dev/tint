import type { FunctionIR } from "./model.ts";
import { instructionResult } from "./operands.ts";
import { valueLifetimes } from "./value-lifetimes.ts";
export interface TemporarySlotPlan {
  readonly slots: Uint32Array;
  readonly references: Uint32Array;
  readonly generals: Uint32Array;
}
/** Verified SSA plus caller-proven storage classes: 1 single managed pointer,
 * 2 tagged general value, 0 untracked. Separate pools preserve root encodings.
 * Reuse starts strictly after last use, including allocation/call operands. */
export function planTemporarySlots(
  fn: FunctionIR,
  classes: Uint8Array,
  maxWork: number = 1000000,
): TemporarySlotPlan | undefined {
  const lifetimes = valueLifetimes(fn, maxWork);
  if (lifetimes === undefined || classes.length < lifetimes.ends.length)
    return undefined;
  let work = lifetimes.work + lifetimes.ends.length * 3 + fn.blocks.length * 2,
    position = 0;
  if (work > maxWork) return undefined;
  const slots = new Uint32Array(lifetimes.ends.length),
    references = new Uint32Array(fn.blocks.length),
    generals = new Uint32Array(fn.blocks.length);
  let expireHead = new Int32Array(0),
    expireNext = new Int32Array(0),
    expireSlot = new Uint32Array(0),
    expireKind = new Uint8Array(0);
  const freeRef: number[] = [],
    freeGen: number[] = [];
  for (const block of fn.blocks) {
    if (block === undefined) throw "temporary slot block invariant";
    const blockLength = block.instructions.length,
      blockStart = position;
    if (expireHead.length < blockLength + 1)
      expireHead = new Int32Array(blockLength + 1);
    expireHead.fill(-1, 0, blockLength + 1);
    if (expireNext.length < blockLength) {
      expireNext = new Int32Array(blockLength);
      expireSlot = new Uint32Array(blockLength);
      expireKind = new Uint8Array(blockLength);
    }
    freeRef.length = 0;
    freeGen.length = 0;
    let referenceCount = 0,
      generalCount = 0,
      activeCount = 0;
    for (let i = 0; i < blockLength; i++) {
      const op = block.instructions[i];
      if (op === undefined) throw "temporary slot instruction invariant";
      position++;
      if (++work > maxWork) return undefined;
      for (
        let node = expireHead[i] ?? -1;
        node >= 0;
        node = expireNext[node] ?? -1
      ) {
        const freed = expireSlot[node] ?? 0;
        if (expireKind[node] === 1) freeRef.push(freed);
        else freeGen.push(freed);
      }
      const id = instructionResult(op);
      if (id === undefined) continue;
      const kind = classes[id];
      if (kind !== 1 && kind !== 2) continue;
      let slot: number;
      if (kind === 1) {
        const reused = freeRef.pop();
        slot = reused !== undefined ? reused : referenceCount++;
      } else {
        const reused = freeGen.pop();
        slot = reused !== undefined ? reused : generalCount++;
      }
      slots[id] = slot;
      const localEnd = (lifetimes.ends[id] ?? position) - blockStart;
      if (localEnd < blockLength) {
        const bucket = localEnd > i ? localEnd : i + 1;
        const node = activeCount++;
        expireSlot[node] = slot;
        expireKind[node] = kind;
        expireNext[node] = expireHead[bucket] ?? -1;
        expireHead[bucket] = node;
      }
    }
    position++;
    references[block.id] = referenceCount;
    generals[block.id] = generalCount;
  }
  return { slots, references, generals };
}
