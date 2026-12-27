import {
  instructionResult,
  naturalLoops,
  type Block,
  type FunctionIR,
  type GeneralTest,
  type NaturalLoop,
  type Terminator,
} from "../scalar/index.ts";
import { compactReachableBlocks, hasScriptOperations } from "./control-flow.ts";
import {
  copyLoop,
  innermostLoops,
  redirectEntries,
  repeatsCheaply,
} from "./loop-copies.ts";
import type { RemarkSink } from "./observer.ts";

export interface LoopUnswitching {
  readonly fn: FunctionIR;
  readonly visited: number;
  /** Loops split into one for each outcome of a test. */
  readonly unswitched: number;
}

/** Most instructions an unswitched loop may have: the second loop repeats
 * them. */
const maxLoopInstructions = 400;

/** A loop-invariant test that splits a loop into one copy per outcome. */
type InvariantTest =
  | {
      readonly kind: "general-is";
      readonly slot: number;
      readonly type: GeneralTest;
    }
  | {
      readonly kind: "boolean";
      readonly slot: number;
    };

function sameTest(left: InvariantTest, right: InvariantTest): boolean {
  if (left.kind !== right.kind || left.slot !== right.slot) return false;
  if (left.kind === "general-is" && right.kind === "general-is")
    return left.type === right.type;
  return true;
}

/** The loop-invariant test that ends `block`, when both of its sides stay in
 * the loop. */
function invariantTest(
  fn: FunctionIR,
  loop: NaturalLoop,
  block: Block,
  allowBoolean: boolean,
): InvariantTest | undefined {
  const term = block.terminator;
  if (
    term.kind !== "branch" ||
    term.consequent === term.alternate ||
    !loop.body.has(term.consequent) ||
    !loop.body.has(term.alternate)
  )
    return undefined;
  let tested = -1,
    type: GeneralTest = "string";
  for (const op of block.instructions) {
    if (op === undefined) continue;
    if (allowBoolean && op.kind === "load" && op.id === term.condition) {
      if (fn.slots[op.slot] === "boolean" && !loop.writes.has(op.slot))
        return { kind: "boolean", slot: op.slot };
    } else if (op.kind === "general-is" && op.id === term.condition) {
      tested = op.value;
      type = op.type;
    }
  }
  if (tested >= 0) {
    for (const op of block.instructions)
      if (op?.kind === "load" && op.id === tested)
        return loop.writes.has(op.slot)
          ? undefined
          : { kind: "general-is", slot: op.slot, type };
  }
  return undefined;
}

/** The first test of `loop` worth a loop for each of its outcomes. */
function findTest(
  fn: FunctionIR,
  loop: NaturalLoop,
  allowBoolean: boolean,
): InvariantTest | undefined {
  for (const id of loop.body) {
    const block = fn.blocks[id];
    if (block === undefined) throw "loop unswitching block invariant";
    const found = invariantTest(fn, loop, block, allowBoolean);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Enters `loop` through `test`, whose failure goes to a second loop, and
 * drops the test from both. */
function unswitch(
  fn: FunctionIR,
  loop: NaturalLoop,
  test: InvariantTest,
  firstValue: number,
): { readonly blocks: Block[]; readonly nextValue: number } {
  const { blocks, copies, nextValue } = copyLoop(fn, loop, firstValue);
  for (const [id, copy] of copies) {
    const block = fn.blocks[id],
      second = blocks[copy];
    if (block === undefined || second === undefined)
      throw "loop unswitching block invariant";
    const term = block.terminator,
      found = invariantTest(fn, loop, block, test.kind === "boolean");
    if (term.kind !== "branch" || found === undefined || !sameTest(found, test))
      continue;
    const goTo = (target: number): Terminator => ({
      kind: "jump",
      target,
      start: term.start,
      end: term.end,
    });
    blocks[id] = { ...block, terminator: goTo(term.consequent) };
    blocks[copy] = {
      ...second,
      terminator: goTo(copies.get(term.alternate) ?? term.alternate),
    };
  }
  const header = fn.blocks[loop.header],
    second = copies.get(loop.header);
  if (header === undefined || second === undefined)
    throw "loop unswitching header invariant";
  const start = header.terminator.start,
    end = header.terminator.end,
    entry = blocks.length;
  let condition: number,
    usedValues: number,
    entryInstructions: Block["instructions"];
  if (test.kind === "boolean") {
    entryInstructions = [
      { kind: "load", id: nextValue, slot: test.slot, start, end },
    ];
    condition = nextValue;
    usedValues = 1;
  } else {
    entryInstructions = [
      { kind: "load", id: nextValue, slot: test.slot, start, end },
      {
        kind: "general-is",
        id: nextValue + 1,
        value: nextValue,
        type: test.type,
        start,
        end,
      },
    ];
    condition = nextValue + 1;
    usedValues = 2;
  }
  blocks.push({
    id: entry,
    instructions: entryInstructions,
    terminator: {
      kind: "branch",
      condition,
      consequent: loop.header,
      alternate: second,
      start,
      end,
    },
  });
  redirectEntries(fn, blocks, loop, entry);
  return { blocks, nextValue: nextValue + usedValues };
}

/** Splits innermost loops that tell the type of a value no iteration changes
 * (whether an indexed object is a string, for one) into one loop for each
 * outcome, and tests the value ahead of them.
 *
 * The test only reads a slot, so it can run before the first iteration.
 * Where one of its sides leaves the loop instead, peeling an iteration drops
 * the test without a second loop (see `peelInvariantTests`).
 *
 * Loops that run other code are left alone, as there: the cold copies of
 * specialized loops are among them. */
export function unswitchLoops(
  fn: FunctionIR,
  budget: number,
  remarks?: RemarkSink,
): LoopUnswitching | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  let visited = 0,
    next = 0,
    unswitched = 0;
  if (
    fn.import === true ||
    fn.blocks.length < 4 ||
    !fn.slots.includes("general")
  )
    return { fn, visited, unswitched };
  for (let index = 0; index < fn.blocks.length; index++) {
    const block = fn.blocks[index];
    if (block === undefined) throw "loop unswitching block invariant";
    if (block.id !== index) return { fn, visited, unswitched };
    for (const op of block.instructions) {
      if (op === undefined) throw "loop unswitching instruction invariant";
      visited++;
      const id = instructionResult(op);
      if (id !== undefined && id >= next) next = id + 1;
    }
  }
  if (visited > budget) return undefined;
  const forest = naturalLoops(fn, Math.max(1, budget - visited));
  if (forest === undefined) return undefined;
  visited += forest.visited;
  const allowBoolean = hasScriptOperations(fn);
  let current = fn;
  for (const loop of innermostLoops(fn, forest.loops)) {
    if (loop === undefined) throw "loop unswitching loop invariant";
    visited += loop.body.size;
    if (visited > budget) return undefined;
    if (!repeatsCheaply(current, loop, maxLoopInstructions)) continue;
    const test = findTest(current, loop, allowBoolean);
    if (test === undefined) continue;
    // Blocks of other loops keep their IDs: the second loop is appended.
    const split = unswitch(current, loop, test, next);
    current = { ...current, blocks: split.blocks };
    next = split.nextValue;
    unswitched++;
    if (remarks !== undefined) {
      const term = fn.blocks[loop.header]?.terminator;
      remarks({
        pass: "unswitch-loops",
        outcome: "applied",
        function: fn.name,
        start: term?.start ?? 0,
        end: term?.end ?? 0,
        message:
          test.kind === "general-is"
            ? "a loop for each outcome of slot s" +
              String(test.slot) +
              " is " +
              test.type
            : "a loop for each outcome of boolean slot s" + String(test.slot),
      });
    }
  }
  if (unswitched === 0) return { fn, visited, unswitched };
  const compacted = compactReachableBlocks(
    current,
    current.blocks,
    Math.max(1, budget - visited),
  );
  if (compacted === undefined) return undefined;
  return {
    fn: compacted.fn,
    visited: visited + compacted.visited,
    unswitched,
  };
}
