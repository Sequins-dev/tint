import {
  blockSuccessors,
  effectInvoke,
  instructionEffects,
  instructionResult,
  renumberInstructionResult,
  substituteInstructionValues,
  substituteTerminatorValues,
  type Block,
  type FunctionIR,
  type Instruction,
  type NaturalLoop,
} from "../scalar/index.ts";
import { retargetTerminator } from "./control-flow.ts";
import { entersAtHeader } from "./loop-locals.ts";

export interface LoopCopy {
  /** The blocks of the function, with those of the copy at the end. */
  readonly blocks: Block[];
  /** The copy of each block of the loop. */
  readonly copies: ReadonlyMap<number, number>;
  readonly nextValue: number;
}

/** `block` as block `id`, with values of its own from `firstValue` on and its
 * targets sent through `route`. No value it uses is another block's. */
export function copyBlock(
  block: Block,
  id: number,
  firstValue: number,
  route: (target: number) => number,
): { readonly block: Block; readonly nextValue: number } {
  const renamed = new Map<number, number>(),
    instructions: Instruction[] = [];
  let nextValue = firstValue,
    highest = 0;
  for (const op of block.instructions) {
    if (op === undefined) throw "block copy instruction invariant";
    const result = instructionResult(op);
    if (result === undefined) continue;
    renamed.set(result, nextValue++);
    if (result >= highest) highest = result + 1;
  }
  // Replacement IDs plus one, as substitution expects.
  const substitution = new Uint32Array(highest);
  for (const [value, copy] of renamed) substitution[value] = copy + 1;
  for (const op of block.instructions) {
    if (op === undefined) throw "block copy instruction invariant";
    const copied = substituteInstructionValues(op, substitution),
      result = instructionResult(op),
      copy = result === undefined ? undefined : renamed.get(result);
    instructions.push(
      copy === undefined ? copied : renumberInstructionResult(copied, copy),
    );
  }
  return {
    block: {
      ...block,
      id,
      instructions,
      terminator: retargetTerminator(
        substituteTerminatorValues(block.terminator, substitution),
        route,
      ),
    },
    nextValue,
  };
}

/** Repeats `loop` after the blocks of `fn`. Nothing enters the copy yet; it
 * leaves the way the loop does. */
export function copyLoop(
  fn: FunctionIR,
  loop: NaturalLoop,
  firstValue: number,
): LoopCopy {
  const blocks: Block[] = fn.blocks.slice(),
    copies = new Map<number, number>();
  let nextValue = firstValue,
    end = blocks.length;
  for (const id of loop.body) copies.set(id, end++);
  for (const [id, copy] of copies) {
    const block = fn.blocks[id];
    if (block === undefined) throw "loop copy block invariant";
    const copied = copyBlock(
      block,
      copy,
      nextValue,
      (target: number): number => copies.get(target) ?? target,
    );
    blocks.push(copied.block);
    nextValue = copied.nextValue;
  }
  return { blocks, copies, nextValue };
}

/** Sends every entry of `loop` from the blocks of `fn` to `entry` instead. */
export function redirectEntries(
  fn: FunctionIR,
  blocks: Block[],
  loop: NaturalLoop,
  entry: number,
): void {
  for (let id = 0; id < fn.blocks.length; id++) {
    const block = blocks[id];
    if (block === undefined) throw "loop entry block invariant";
    if (!loop.body.has(id) && blockSuccessors(block).includes(loop.header))
      blocks[id] = {
        ...block,
        terminator: retargetTerminator(
          block.terminator,
          (target: number): number => (target === loop.header ? entry : target),
        ),
      };
  }
}

/** The innermost loops of `fn` among `loops` that begin at their header, which
 * no handler is. */
export function innermostLoops(
  fn: FunctionIR,
  loops: readonly NaturalLoop[],
): NaturalLoop[] {
  const handlers = new Set<number>(),
    innermost: NaturalLoop[] = [];
  for (const block of fn.blocks) {
    const handler = block?.exception;
    if (handler !== undefined) handlers.add(handler.target);
  }
  for (const loop of loops) {
    if (loop === undefined) throw "innermost loop invariant";
    if (loop.body.has(fn.entry) || handlers.has(loop.header)) continue;
    let inner = true;
    for (const other of loops)
      if (other !== undefined && other !== loop && loop.body.has(other.header))
        inner = false;
    if (inner && entersAtHeader(fn, loop)) innermost.push(loop);
  }
  return innermost;
}

/** Whether `loop` has at most `limit` instructions, runs no other code and
 * handles no exceptions. */
export function repeatsCheaply(
  fn: FunctionIR,
  loop: NaturalLoop,
  limit: number,
): boolean {
  let instructions = 0;
  for (const id of loop.body) {
    const block = fn.blocks[id];
    if (block === undefined) throw "loop size block invariant";
    if (block.exception !== undefined) return false;
    instructions += block.instructions.length + 1;
    if (instructions > limit) return false;
    for (const op of block.instructions) {
      if (op === undefined) throw "loop size instruction invariant";
      if ((instructionEffects(op) & effectInvoke) !== 0) return false;
    }
  }
  return true;
}
