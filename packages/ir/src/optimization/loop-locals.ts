import {
  analyzeLiveSlotsPrecisely,
  blockSuccessors,
  effectAllocate,
  instructionEffects,
  naturalLoops,
  type Block,
  type FunctionIR,
  type Instruction,
  type NaturalLoop,
  type ScalarType,
  instructionResult,
} from "../scalar/index.ts";
import { retargetTerminator } from "./control-flow.ts";
import type { RemarkSink } from "./observer.ts";

export interface LoopLocalization {
  readonly fn: FunctionIR;
  readonly visited: number;
  /** Loops given slots of their own. */
  readonly localized: number;
}

/** Most general slots one loop gets copies of: codegen homes each in two
 * registers, and the targets keep at most eight. */
const maxSlots = 4;

/**
 * Gives loops that never collect their own copies of the general slots they
 * use, loaded on entry and stored back on the exits that still need them.
 *
 * A general value is a tag and a payload that may be a managed reference.
 * Codegen keeps a general slot in registers only when nothing can collect
 * while it is live, since stack maps describe general values in the frame.
 * Most functions use their variables around calls somewhere, so without a
 * copy a loop that calls nothing would still store and reload every value it
 * carries, and a pointer chase would wait for that memory each iteration.
 *
 * The largest such loop of a nest gets the copies, so its inner loops run
 * without any transfers.
 */
export function localizeLoopSlots(
  fn: FunctionIR,
  budget: number,
  remarks?: RemarkSink,
): LoopLocalization | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  if (fn.import === true || fn.blocks.length < 2 || !hasGeneralSlot(fn))
    return { fn, visited: 0, localized: 0 };
  const forest = naturalLoops(fn, budget);
  if (forest === undefined) return undefined;
  let visited = forest.visited,
    localized = 0,
    current = fn;
  if (forest.loops.length === 0) return { fn, visited, localized };
  for (let id = 0; id < fn.blocks.length; id++)
    if (fn.blocks[id]?.id !== id) return { fn, visited, localized };
  // Slots a handler receives, or the prologue fills, keep their frame words.
  const fixed = new Set<number>(),
    handlers = new Set<number>();
  if (fn.receiverSlot !== undefined) fixed.add(fn.receiverSlot);
  for (const block of fn.blocks) {
    const handler = block?.exception;
    if (handler === undefined) continue;
    fixed.add(handler.slot);
    handlers.add(handler.target);
  }
  const quiet: NaturalLoop[] = [];
  for (const loop of forest.loops) {
    if (loop === undefined) throw "loop local loop invariant";
    visited += loop.body.size;
    if (
      !loop.body.has(fn.entry) &&
      !handlers.has(loop.header) &&
      neverCollects(fn, loop)
    )
      quiet.push(loop);
  }
  for (const loop of quiet) {
    if (visited > budget) return undefined;
    let outermost = true;
    for (const other of quiet)
      if (other !== loop && other.body.has(loop.header)) outermost = false;
    if (!outermost || !entersAtHeader(fn, loop)) continue;
    const slots = busiestSlots(fn, loop, quiet, fixed);
    if (slots.length === 0) continue;
    const live = analyzeLiveSlotsPrecisely(
      current,
      Math.max(1, budget - visited),
      slots,
    );
    if (live === undefined) return undefined;
    visited += live.work;
    current = localizeLoop(current, loop, slots, live.slots);
    localized++;
    if (remarks !== undefined) {
      const term = fn.blocks[loop.header]?.terminator;
      remarks({
        pass: "localize-loop-slots",
        outcome: "applied",
        function: fn.name,
        start: term?.start ?? 0,
        end: term?.end ?? 0,
        message: String(slots.length) + " general slots copied for the loop",
      });
    }
  }
  return { fn: current, visited, localized };
}

function hasGeneralSlot(fn: FunctionIR): boolean {
  for (const type of fn.slots) if (type === "general") return true;
  return false;
}

/** Whether `loop` runs no other code, allocates nothing and is not inside a
 * handler's range, whose slots an exception may expose at any point. */
function neverCollects(fn: FunctionIR, loop: NaturalLoop): boolean {
  for (const id of loop.body) {
    const block = fn.blocks[id];
    if (block === undefined) throw "loop local block invariant";
    if (block.exception !== undefined) return false;
    for (const op of block.instructions) {
      if (op === undefined) throw "loop local instruction invariant";
      if (
        op.kind === "call" ||
        op.kind === "call-indirect" ||
        op.kind === "host-call" ||
        op.kind === "c-call" ||
        (instructionEffects(op) & effectAllocate) !== 0
      )
        return false;
    }
  }
  return true;
}

/** Whether the header is the only way into `loop`. */
export function entersAtHeader(fn: FunctionIR, loop: NaturalLoop): boolean {
  for (const block of fn.blocks) {
    if (block === undefined) throw "loop entry block invariant";
    if (loop.body.has(block.id)) continue;
    for (const target of blockSuccessors(block))
      if (
        target !== undefined &&
        target !== loop.header &&
        loop.body.has(target)
      )
        return false;
  }
  return true;
}

/** The general slots `loop` accesses most, four times as often per level of
 * nesting; at most `maxSlots`. */
function busiestSlots(
  fn: FunctionIR,
  loop: NaturalLoop,
  quiet: readonly NaturalLoop[],
  fixed: ReadonlySet<number>,
): number[] {
  const weights = new Map<number, number>();
  for (const id of loop.body) {
    const block = fn.blocks[id];
    if (block === undefined) throw "loop local block invariant";
    let weight = 1;
    for (const inner of quiet)
      if (inner !== loop && inner.body.has(id) && weight < 4096) weight *= 4;
    const access = (slot: number): void => {
      if (fn.slots[slot] === "general" && !fixed.has(slot))
        weights.set(slot, (weights.get(slot) ?? 0) + weight);
    };
    for (const op of block.instructions)
      if (op?.kind === "load" || op?.kind === "store") access(op.slot);
    const term = block.terminator;
    if (
      term.kind === "record" ||
      term.kind === "record-cell" ||
      term.kind === "cell"
    )
      access(term.slot);
  }
  const slots: number[] = [];
  for (const [slot, _weight] of weights) slots.push(slot);
  slots.sort((a, b) => (weights.get(b) ?? 0) - (weights.get(a) ?? 0) || a - b);
  return slots.slice(0, maxSlots);
}

/** Renames `slots` within `loop`, with a block of copies on its entry and one
 * before each block it leaves for. */
function localizeLoop(
  fn: FunctionIR,
  loop: NaturalLoop,
  slots: readonly number[],
  live: readonly (readonly number[] | undefined)[],
): FunctionIR {
  const blocks: Block[] = fn.blocks.slice(),
    types: ScalarType[] = fn.slots.slice(),
    locals = new Map<number, number>();
  for (const slot of slots) {
    locals.set(slot, types.length);
    types.push("general");
  }
  const local = (slot: number): number => locals.get(slot) ?? slot;
  let nextValue = 0;
  for (const block of fn.blocks)
    for (const op of block?.instructions ?? []) {
      const id = op === undefined ? undefined : instructionResult(op);
      if (id !== undefined && id >= nextValue) nextValue = id + 1;
    }
  const header = fn.blocks[loop.header];
  if (header === undefined) throw "loop local header invariant";
  const { start, end } = header.terminator;
  /** A new block copying the tracked slots live into `target`, then going
   * there; `target` itself when there are none. */
  function transfer(target: number, entering: boolean): number {
    const needed = new Set<number>();
    for (const slot of live[target] ?? [])
      if (slot !== undefined) needed.add(slot);
    const instructions: Instruction[] = [];
    for (const slot of slots) {
      if (!needed.has(slot) || (!entering && !loop.writes.has(slot))) continue;
      const id = nextValue++;
      instructions.push({
        kind: "load",
        id,
        slot: entering ? slot : local(slot),
        start,
        end,
      });
      instructions.push({
        kind: "store",
        slot: entering ? local(slot) : slot,
        value: id,
        start,
        end,
      });
    }
    if (instructions.length === 0) return target;
    const id = blocks.length;
    blocks.push({
      id,
      instructions,
      terminator: { kind: "jump", target, start, end },
    });
    return id;
  }
  const exits = new Map<number, number>();
  const leave = (target: number): number => {
    if (loop.body.has(target)) return target;
    let exit = exits.get(target);
    if (exit === undefined) {
      exit = transfer(target, false);
      exits.set(target, exit);
    }
    return exit;
  };
  const entry = transfer(loop.header, true);
  for (let id = 0; id < fn.blocks.length; id++) {
    const block = fn.blocks[id];
    if (block === undefined) throw "loop local block invariant";
    if (!loop.body.has(id)) {
      if (entry !== loop.header && blockSuccessors(block).includes(loop.header))
        blocks[id] = {
          ...block,
          terminator: retargetTerminator(block.terminator, (target) =>
            target === loop.header ? entry : target,
          ),
        };
      continue;
    }
    const instructions: Instruction[] = [];
    for (const op of block.instructions) {
      if (op === undefined) throw "loop local instruction invariant";
      instructions.push(
        op.kind === "load" || op.kind === "store"
          ? { ...op, slot: local(op.slot) }
          : op,
      );
    }
    const term = retargetTerminator(block.terminator, leave);
    blocks[id] = {
      ...block,
      instructions,
      terminator:
        term.kind === "record" ||
        term.kind === "record-cell" ||
        term.kind === "cell"
          ? { ...term, slot: local(term.slot) }
          : term,
    };
  }
  return { ...fn, slots: types, blocks };
}
