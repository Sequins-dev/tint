import {
  blockSuccessors,
  instructionEffects,
  effectInvoke,
  instructionResult,
  naturalLoops,
  renumberInstructionResult,
  substituteInstructionValues,
  substituteTerminatorValues,
  type Block,
  type FunctionIR,
  type GeneralTest,
  type Instruction,
  type NaturalLoop,
} from "../scalar/index.ts";
import { compactReachableBlocks, retargetTerminator } from "./control-flow.ts";
import { entersAtHeader } from "./loop-locals.ts";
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

/** A type test of a general slot. */
interface TypeTest {
  readonly slot: number;
  readonly type: GeneralTest;
}

/** The type test of a slot `loop` never writes that ends `block`, when both of
 * its sides stay in the loop. */
function invariantTest(loop: NaturalLoop, block: Block): TypeTest | undefined {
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
  for (const op of block.instructions)
    if (op?.kind === "general-is" && op.id === term.condition) {
      tested = op.value;
      type = op.type;
    }
  if (tested < 0) return undefined;
  for (const op of block.instructions)
    if (op?.kind === "load" && op.id === tested)
      return loop.writes.has(op.slot) ? undefined : { slot: op.slot, type };
  return undefined;
}

/** The first test of `loop` worth a loop for each of its outcomes. */
function findTest(fn: FunctionIR, loop: NaturalLoop): TypeTest | undefined {
  let instructions = 0,
    found: TypeTest | undefined;
  for (const id of loop.body) {
    const block = fn.blocks[id];
    if (block === undefined) throw "loop unswitching block invariant";
    if (block.exception !== undefined) return undefined;
    instructions += block.instructions.length + 1;
    if (instructions > maxLoopInstructions) return undefined;
    for (const op of block.instructions) {
      if (op === undefined) throw "loop unswitching instruction invariant";
      if ((instructionEffects(op) & effectInvoke) !== 0) return undefined;
    }
    if (found === undefined) found = invariantTest(loop, block);
  }
  return found;
}

/** Enters `loop` through `test`, whose failure goes to a second loop, and
 * drops the test from both. */
function unswitch(
  fn: FunctionIR,
  loop: NaturalLoop,
  test: TypeTest,
  firstValue: number,
): { readonly blocks: Block[]; readonly nextValue: number } {
  const blocks: Block[] = fn.blocks.slice(),
    copies = new Map<number, number>(),
    substitution = new Uint32Array(firstValue);
  let nextValue = firstValue;
  for (const id of loop.body) {
    const block = fn.blocks[id];
    if (block === undefined) throw "loop unswitching block invariant";
    copies.set(id, blocks.length);
    blocks.push(block);
  }
  for (const [id, copy] of copies) {
    const block = fn.blocks[id];
    if (block === undefined) throw "loop unswitching block invariant";
    const term = block.terminator,
      found = invariantTest(loop, block),
      inCopy = (target: number): number => copies.get(target) ?? target,
      instructions: Instruction[] = [];
    for (const op of block.instructions) {
      if (op === undefined) throw "loop unswitching instruction invariant";
      let copied = substituteInstructionValues(op, substitution);
      const result = instructionResult(op);
      if (result !== undefined) {
        substitution[result] = nextValue + 1;
        copied = renumberInstructionResult(copied, nextValue);
        nextValue++;
      }
      instructions.push(copied);
    }
    if (
      term.kind === "branch" &&
      found !== undefined &&
      found.slot === test.slot &&
      found.type === test.type
    ) {
      blocks[id] = {
        ...block,
        terminator: {
          kind: "jump",
          target: term.consequent,
          start: term.start,
          end: term.end,
        },
      };
      blocks[copy] = {
        id: copy,
        instructions,
        terminator: {
          kind: "jump",
          target: inCopy(term.alternate),
          start: term.start,
          end: term.end,
        },
      };
    } else
      blocks[copy] = {
        id: copy,
        instructions,
        terminator: retargetTerminator(
          substituteTerminatorValues(term, substitution),
          inCopy,
        ),
      };
  }
  const header = fn.blocks[loop.header],
    second = copies.get(loop.header);
  if (header === undefined || second === undefined)
    throw "loop unswitching header invariant";
  const start = header.terminator.start,
    end = header.terminator.end,
    entry = blocks.length;
  blocks.push({
    id: entry,
    instructions: [
      { kind: "load", id: nextValue, slot: test.slot, start, end },
      {
        kind: "general-is",
        id: nextValue + 1,
        value: nextValue,
        type: test.type,
        start,
        end,
      },
    ],
    terminator: {
      kind: "branch",
      condition: nextValue + 1,
      consequent: loop.header,
      alternate: second,
      start,
      end,
    },
  });
  for (let id = 0; id < fn.blocks.length; id++) {
    const block = blocks[id];
    if (block === undefined) throw "loop unswitching block invariant";
    if (!loop.body.has(id) && blockSuccessors(block).includes(loop.header))
      blocks[id] = {
        ...block,
        terminator: retargetTerminator(block.terminator, (target) =>
          target === loop.header ? entry : target,
        ),
      };
  }
  return { blocks, nextValue: nextValue + 2 };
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
  const handlers = new Set<number>();
  for (let index = 0; index < fn.blocks.length; index++) {
    const block = fn.blocks[index];
    if (block === undefined) throw "loop unswitching block invariant";
    if (block.id !== index) return { fn, visited, unswitched };
    const handler = block.exception;
    if (handler !== undefined) handlers.add(handler.target);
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
  let current = fn;
  for (const loop of forest.loops) {
    if (loop === undefined) throw "loop unswitching loop invariant";
    if (loop.body.has(fn.entry) || handlers.has(loop.header)) continue;
    let innermost = true;
    for (const other of forest.loops)
      if (other !== undefined && other !== loop && loop.body.has(other.header))
        innermost = false;
    if (!innermost || !entersAtHeader(current, loop)) continue;
    visited += loop.body.size;
    if (visited > budget) return undefined;
    const test = findTest(current, loop);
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
          "a loop for each outcome of slot s" +
          String(test.slot) +
          " is " +
          test.type,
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
