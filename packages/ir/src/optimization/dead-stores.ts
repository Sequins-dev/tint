import {
  analyzeLiveSlotRowsPrecisely,
  instructionResult,
  visitInstructionOperands,
  visitTerminatorOperands,
  type Block,
  type FunctionIR,
  type Instruction,
} from "../scalar/index.ts";

export interface DeadStoreRemoval {
  readonly fn: FunctionIR;
  readonly visited: number;
  /** Stores, and reloads only they used, removed. */
  readonly removed: number;
}

/** Rounds of liveness: removing a store's reload can kill earlier stores. */
const maxRounds = 4;

/**
 * Removes stores to slots no path reads again before the next store, and
 * loads whose value nothing uses. `removeUnreadStores` only knows slots no
 * path reads at all; lowered temporaries are usually read somewhere (on a
 * slow path, or in the other copy of a loop) and stored on every path.
 *
 * A handler can observe any store its block makes, so stores to slots live
 * into the handler stay.
 */
export function removeDeadStores(
  fn: FunctionIR,
  budget: number,
): DeadStoreRemoval | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  if (fn.import === true || fn.slots.length === 0)
    return { fn, visited: 0, removed: 0 };
  let values = 0,
    visited = 0,
    removed = 0,
    current = fn;
  for (const block of fn.blocks) {
    if (block === undefined) throw "dead store block invariant";
    for (const op of block.instructions) {
      if (op === undefined) throw "dead store instruction invariant";
      visited++;
      const id = instructionResult(op);
      if (id !== undefined && id >= values) values = id + 1;
    }
  }
  if (visited > budget) return undefined;
  // Values used later in the block being walked, by block stamp.
  const used = new Uint32Array(values);
  let stamp = 0;
  const words = (fn.slots.length + 31) >>> 5,
    live = new Uint32Array(words);
  for (let round = 0; round < maxRounds; round++) {
    const analysis = analyzeLiveSlotRowsPrecisely(
      current,
      Math.max(1, budget - visited),
    );
    if (analysis === undefined) return undefined;
    visited += analysis.work;
    const { rows, rowWords } = analysis;
    const include = (target: number, without: number): void => {
      const base = target * rowWords;
      for (let word = 0; word < words; word++) {
        let bits = rows[base + word] ?? 0;
        if (without >= 0 && without >>> 5 === word)
          bits &= ~(1 << (without & 31));
        live[word] = (live[word] ?? 0) | bits;
      }
    };
    const has = (slot: number): boolean =>
      ((live[slot >>> 5] ?? 0) & (1 << (slot & 31))) !== 0;
    const add = (slot: number): void => {
      live[slot >>> 5] = (live[slot >>> 5] ?? 0) | (1 << (slot & 31));
    };
    let changes = 0;
    const blocks: Block[] = [];
    for (const block of current.blocks) {
      if (block === undefined) throw "dead store block invariant";
      const term = block.terminator,
        count = block.instructions.length;
      if (count === 0) {
        blocks.push(block);
        continue;
      }
      visited += count + words;
      if (visited > budget) return undefined;
      stamp++;
      const mark = (value: number): void => {
        used[value] = stamp;
      };
      live.fill(0);
      if (term.kind === "jump") include(term.target, -1);
      else if (term.kind === "branch") {
        include(term.consequent, -1);
        include(term.alternate, -1);
      } else if (
        term.kind === "record" ||
        term.kind === "record-cell" ||
        term.kind === "cell"
      ) {
        const reads = term.operation === "read";
        include(
          term.consequent,
          reads && term.consequent !== term.alternate ? term.slot : -1,
        );
        include(term.alternate, -1);
        if (!reads) add(term.slot);
      }
      visitTerminatorOperands(term, mark);
      const handler = block.exception,
        handlerRow = handler === undefined ? -1 : handler.target * rowWords;
      const observed = (slot: number): boolean =>
        handlerRow >= 0 &&
        ((rows[handlerRow + (slot >>> 5)] ?? 0) & (1 << (slot & 31))) !== 0;
      let dropped: Uint8Array | undefined;
      for (let at = count - 1; at >= 0; at--) {
        const op = block.instructions[at];
        if (op === undefined) throw "dead store instruction invariant";
        if (op.kind === "store") {
          if (!has(op.slot) && !observed(op.slot)) {
            if (dropped === undefined) dropped = new Uint8Array(count);
            dropped[at] = 1;
            changes++;
            continue;
          }
          live[op.slot >>> 5] =
            (live[op.slot >>> 5] ?? 0) & ~(1 << (op.slot & 31));
        } else if (op.kind === "load") {
          if (used[op.id] !== stamp) {
            if (dropped === undefined) dropped = new Uint8Array(count);
            dropped[at] = 1;
            changes++;
            continue;
          }
          add(op.slot);
        }
        visitInstructionOperands(op, mark);
      }
      if (dropped === undefined) {
        blocks.push(block);
        continue;
      }
      const instructions: Instruction[] = [];
      for (let at = 0; at < count; at++) {
        const op = block.instructions[at];
        if (op === undefined) throw "dead store instruction invariant";
        if (dropped[at] !== 1) instructions.push(op);
      }
      blocks.push({ ...block, instructions });
    }
    if (changes === 0) break;
    removed += changes;
    current = { ...current, blocks };
  }
  return { fn: current, visited, removed };
}
