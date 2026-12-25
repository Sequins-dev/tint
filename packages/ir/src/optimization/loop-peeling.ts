import {
  blockSuccessors,
  effectInvoke,
  effectWriteHeap,
  instructionEffects,
  instructionResult,
  naturalLoops,
  renumberInstructionResult,
  substituteInstructionValues,
  substituteTerminatorValues,
  visitInstructionOperands,
  visitTerminatorOperands,
  type Block,
  type FunctionIR,
  type Instruction,
  type ModuleIR,
  type NaturalLoop,
  type Terminator,
} from "../scalar/index.ts";
import { retargetTerminator } from "./control-flow.ts";
import { hoistedRecordReadsKept } from "./licm.ts";
import { entersAtHeader } from "./loop-locals.ts";
import type { RemarkSink } from "./observer.ts";

export interface LoopPeeling {
  readonly fn: FunctionIR;
  readonly visited: number;
  /** Loops given a peeled first iteration. */
  readonly peeled: number;
}

/** Most instructions a peeled loop may have: the first iteration repeats
 * them. */
const maxLoopInstructions = 600;
const noReads: ReadonlySet<number> = new Set<number>();
/** Fewest tests an iteration must lose to pay for the copy. */
const minRemovedTests = 2;

/** Whether `op` only computes a value from its operands and memory. */
function computes(op: Instruction): boolean {
  switch (op.kind) {
    case "constant":
    case "string-literal":
    case "binary":
    case "unary":
    case "string-length":
    case "general-is":
    case "general-equal":
    case "general-wrap":
    case "general-value":
    case "general-none":
    case "general-null":
    case "reference-none":
    case "reference-wrap":
    case "reference-value":
    case "string-none":
    case "string-wrap":
    case "string-value":
    case "string-present":
    case "boolean-none":
    case "boolean-wrap":
    case "boolean-value":
    case "boolean-present":
    case "optional-wrap":
    case "optional-present":
    case "optional-value":
    case "undefined":
    case "function-environment":
    case "closure-environment":
    case "record-read":
    case "property-load":
    case "global-cell":
      return true;
  }
  return false;
}

/** Whether `op` yields what the first iteration's did, given that its
 * operands are the same. */
function repeatable(
  module: ModuleIR,
  op: Instruction,
  memory: LoopMemory,
): boolean {
  if (op.kind === "record-read")
    return keepsField(module, memory, op.record, op.field);
  if (op.kind === "property-load" || op.kind === "global-cell")
    return !memory.writes;
  return computes(op);
}

/** The heap writes of a loop that makes no calls. */
interface LoopMemory {
  /** Whether anything but typed-array elements is written. */
  writes: boolean;
  /** Whether any record's fields may be written, whatever its layout. */
  unknown: boolean;
  readonly fields: Set<number>;
  readonly records: Set<number>;
}
/** Records the writes of `op`; false when it may run other code. */
function recordWrites(memory: LoopMemory, op: Instruction): boolean {
  switch (op.kind) {
    case "array-write":
    case "array-store":
    case "array-fill":
    case "bytes-store":
      return true;
    case "property-store":
      // Writes the value field and, on a transition, the shape.
      memory.writes = true;
      memory.records.add(op.record);
      return true;
  }
  const effects = instructionEffects(op);
  if ((effects & effectInvoke) !== 0) return false;
  if ((effects & effectWriteHeap) !== 0) recordUnknownWrite(memory);
  return true;
}
function recordFieldWrite(
  memory: LoopMemory,
  record: number,
  field: number,
): void {
  memory.writes = true;
  memory.fields.add(record * 1048576 + field);
}
function recordUnknownWrite(memory: LoopMemory): void {
  memory.writes = true;
  memory.unknown = true;
}
/** Whether no iteration changes the field. */
function keepsField(
  module: ModuleIR,
  memory: LoopMemory,
  record: number,
  field: number,
): boolean {
  const layout = module.records?.[record]?.fields[field];
  if (layout === undefined) return false;
  return (
    !layout.mutable ||
    (!memory.unknown &&
      !memory.records.has(record) &&
      !memory.fields.has(record * 1048576 + field))
  );
}

/** Whether every iteration that completes passes `block`. */
function everyIteration(
  fn: FunctionIR,
  loop: NaturalLoop,
  block: number,
): boolean {
  if (block === loop.header) return true;
  const seen = new Set<number>(),
    pending: number[] = [loop.header];
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined) throw "loop peeling worklist invariant";
    const source = fn.blocks[id];
    if (source === undefined) throw "loop peeling block invariant";
    for (const target of blockSuccessors(source)) {
      if (target === undefined) throw "loop peeling successor invariant";
      if (target === loop.header) return false;
      if (target === block || !loop.body.has(target) || seen.has(target))
        continue;
      seen.add(target);
      pending.push(target);
    }
  }
  return true;
}
/** Whether every path from the header to `use` passes `definition`. */
function precedes(
  fn: FunctionIR,
  loop: NaturalLoop,
  definition: number,
  use: number,
): boolean {
  if (definition === use) return false;
  if (definition === loop.header) return true;
  if (use === loop.header) return false;
  const seen = new Set<number>(),
    pending: number[] = [loop.header];
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined) throw "loop peeling worklist invariant";
    const source = fn.blocks[id];
    if (source === undefined) throw "loop peeling block invariant";
    for (const target of blockSuccessors(source)) {
      if (target === undefined) throw "loop peeling successor invariant";
      if (target === use) return false;
      if (
        target === definition ||
        target === loop.header ||
        !loop.body.has(target) ||
        seen.has(target)
      )
        continue;
      seen.add(target);
      pending.push(target);
    }
  }
  return true;
}

/** What later iterations need not repeat. */
interface PeelPlan {
  /** The block that writes each slot every iteration leaves the same. */
  readonly slots: ReadonlyMap<number, number>;
  /** Blocks whose terminator goes the way it did, and where to. */
  readonly decided: ReadonlyMap<number, number>;
  readonly instructions: number;
}

function planPeeling(
  fn: FunctionIR,
  loop: NaturalLoop,
  module: ModuleIR,
): PeelPlan | undefined {
  const memory: LoopMemory = {
      writes: false,
      unknown: false,
      fields: new Set<number>(),
      records: new Set<number>(),
    },
    // The only block writing each slot, or -1.
    writers = new Map<number, number>();
  const write = (slot: number, block: number): void => {
    writers.set(slot, writers.has(slot) ? -1 : block);
  };
  let instructions = 0;
  for (const id of loop.body) {
    if (id === undefined) throw "loop peeling body invariant";
    const block = fn.blocks[id];
    if (block === undefined) throw "loop peeling block invariant";
    if (block.exception !== undefined) return undefined;
    instructions += block.instructions.length + 1;
    if (instructions > maxLoopInstructions) return undefined;
    for (const op of block.instructions) {
      if (op === undefined) throw "loop peeling instruction invariant";
      if (op.kind === "store") write(op.slot, id);
      if (!recordWrites(memory, op)) return undefined;
    }
    const term = block.terminator;
    if (term.kind === "record" || term.kind === "record-cell") {
      if (term.operation === "read") write(term.slot, id);
      else recordFieldWrite(memory, term.record, term.field);
    } else if (term.kind === "cell") {
      if (term.operation === "read") write(term.slot, id);
      else recordUnknownWrite(memory);
    }
  }
  const passed = new Map<number, boolean>();
  const passes = (block: number): boolean => {
    let result = passed.get(block);
    if (result === undefined) {
      result = everyIteration(fn, loop, block);
      passed.set(block, result);
    }
    return result;
  };
  const slots = new Map<number, number>(),
    decided = new Map<number, number>();
  // Slots grow the set of repeated values, which grows the set of slots.
  for (;;) {
    const before = slots.size;
    for (const id of loop.body) {
      if (id === undefined) throw "loop peeling body invariant";
      const block = fn.blocks[id];
      if (block === undefined) throw "loop peeling block invariant";
      const same = new Set<number>(),
        // Slots this block has written so far.
        written = new Set<number>();
      for (const op of block.instructions) {
        if (op === undefined) throw "loop peeling instruction invariant";
        if (op.kind === "load") {
          const writer = slots.get(op.slot);
          if (
            !writers.has(op.slot) ||
            (writer !== undefined &&
              (writer === id
                ? written.has(op.slot)
                : precedes(fn, loop, writer, id)))
          )
            same.add(op.id);
          continue;
        }
        if (op.kind === "store") {
          written.add(op.slot);
          if (
            same.has(op.value) &&
            writers.get(op.slot) === id &&
            !slots.has(op.slot) &&
            passes(id)
          )
            slots.set(op.slot, id);
          continue;
        }
        const result = instructionResult(op);
        if (result === undefined || !repeatable(module, op, memory)) continue;
        let operands = true;
        visitInstructionOperands(op, (operand: number): void => {
          if (!same.has(operand)) operands = false;
        });
        if (operands) same.add(result);
      }
      if (decided.has(id) || !passes(id)) continue;
      const term = block.terminator;
      if (
        term.kind !== "branch" &&
        term.kind !== "record" &&
        term.kind !== "record-cell"
      )
        continue;
      const onward = loop.body.has(term.consequent),
        elsewhere = loop.body.has(term.alternate);
      if (term.kind === "branch") {
        // Whichever side stays in the loop is the one the first iteration
        // took.
        if (same.has(term.condition) && onward !== elsewhere)
          decided.set(id, onward ? term.consequent : term.alternate);
      } else if (
        term.operation === "read" &&
        onward &&
        !elsewhere &&
        same.has(term.object) &&
        writers.get(term.slot) === id &&
        keepsField(module, memory, term.record, term.field)
      ) {
        decided.set(id, term.consequent);
        slots.set(term.slot, id);
      }
    }
    if (slots.size === before) break;
  }
  return decided.size < minRemovedTests
    ? undefined
    : { slots, decided, instructions };
}

/** Puts a copy of one iteration ahead of `loop` and drops from the loop what
 * `plan` says it repeats. */
function peelLoop(
  fn: FunctionIR,
  loop: NaturalLoop,
  plan: PeelPlan,
  /** Receives the record reads the loop no longer needs. */
  dropped: Set<number>,
): FunctionIR {
  const blocks: Block[] = fn.blocks.slice(),
    copies = new Map<number, number>();
  let values = 0;
  for (const block of fn.blocks) {
    if (block === undefined) throw "loop peeling block invariant";
    for (const op of block.instructions) {
      if (op === undefined) throw "loop peeling instruction invariant";
      const id = instructionResult(op);
      if (id !== undefined && id >= values) values = id + 1;
    }
  }
  const substitution = new Uint32Array(values);
  for (const id of loop.body) {
    if (id === undefined) throw "loop peeling body invariant";
    copies.set(id, blocks.length);
    const block = fn.blocks[id];
    if (block === undefined) throw "loop peeling block invariant";
    blocks.push(block);
  }
  // The copy's back edges enter the loop; its other edges stay in the copy.
  const inCopy = (target: number): number =>
    target === loop.header ? target : (copies.get(target) ?? target);
  for (const id of loop.body) {
    if (id === undefined) throw "loop peeling body invariant";
    const block = fn.blocks[id],
      copy = copies.get(id);
    if (block === undefined || copy === undefined)
      throw "loop peeling copy invariant";
    const peeled: Instruction[] = [],
      kept: Instruction[] = [];
    for (const op of block.instructions) {
      if (op === undefined) throw "loop peeling instruction invariant";
      if (op.kind !== "store" || plan.slots.get(op.slot) !== id) kept.push(op);
      const result = instructionResult(op);
      let copied = substituteInstructionValues(op, substitution);
      if (result !== undefined) {
        substitution[result] = values + 1;
        copied = renumberInstructionResult(copied, values);
        values++;
      }
      peeled.push(copied);
    }
    blocks[copy] = {
      id: copy,
      instructions: peeled,
      terminator: retargetTerminator(
        substituteTerminatorValues(block.terminator, substitution),
        inCopy,
      ),
    };
    const onward = plan.decided.get(id),
      terminator: Terminator =
        onward === undefined
          ? block.terminator
          : {
              kind: "jump",
              target: onward,
              start: block.terminator.start,
              end: block.terminator.end,
            };
    blocks[id] = {
      ...block,
      instructions: withoutUnused(kept, terminator, dropped),
      terminator,
    };
  }
  const first = copies.get(loop.header);
  if (first === undefined) throw "loop peeling header invariant";
  for (let id = 0; id < fn.blocks.length; id++) {
    const block = blocks[id];
    if (block === undefined) throw "loop peeling block invariant";
    if (!loop.body.has(id) && blockSuccessors(block).includes(loop.header))
      blocks[id] = {
        ...block,
        terminator: retargetTerminator(block.terminator, (target) =>
          target === loop.header ? first : target,
        ),
      };
  }
  return { ...fn, blocks };
}
/** `instructions` without the computations nothing uses: a direct record read
 * whose check is gone must not outlive its use. */
function withoutUnused(
  instructions: readonly Instruction[],
  terminator: Terminator,
  dropped: Set<number>,
): Instruction[] {
  const used = new Set<number>(),
    use = (value: number): void => {
      used.add(value);
    },
    result: Instruction[] = [];
  visitTerminatorOperands(terminator, use);
  for (let at = instructions.length - 1; at >= 0; at--) {
    const op = instructions[at];
    if (op === undefined) throw "loop peeling instruction invariant";
    const id = instructionResult(op);
    if (
      id !== undefined &&
      !used.has(id) &&
      (op.kind === "load" || computes(op))
    ) {
      if (op.kind === "record-read") dropped.add(id);
      continue;
    }
    visitInstructionOperands(op, use);
    result.push(op);
  }
  return result.reverse();
}

/**
 * Peels the first iteration off innermost loops that repeat tests of values
 * no iteration changes, and drops those tests from the rest.
 *
 * Hoisting a test needs somewhere for its failure to go before the loop has
 * run at all, and an exit in the middle of an iteration has none. After a
 * peeled iteration the test has already passed, at its own place and with
 * its own exit: an invariant condition whose other side leaves the loop is
 * known, and a slot every iteration sets to the same value holds it.
 *
 * Loops that run other code are left alone: their fields may change, and
 * the cold copies of specialized loops (see specializeGeneralLoops) are
 * among them.
 */
export function peelInvariantTests(
  fn: FunctionIR,
  module: ModuleIR,
  budget: number,
  remarks?: RemarkSink,
): LoopPeeling | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  if (fn.import === true || fn.blocks.length < 2)
    return { fn, visited: 0, peeled: 0 };
  const forest = naturalLoops(fn, budget);
  if (forest === undefined) return undefined;
  let visited = forest.visited,
    peeled = 0,
    current = fn;
  if (forest.loops.length === 0) return { fn, visited, peeled };
  for (let id = 0; id < fn.blocks.length; id++)
    if (fn.blocks[id]?.id !== id) return { fn, visited, peeled };
  const handlers = new Set<number>();
  for (const block of fn.blocks) {
    const handler = block?.exception;
    if (handler !== undefined) handlers.add(handler.target);
  }
  for (const loop of forest.loops) {
    if (loop === undefined) throw "loop peeling loop invariant";
    if (loop.body.has(fn.entry) || handlers.has(loop.header)) continue;
    let innermost = true;
    for (const other of forest.loops)
      if (other !== undefined && other !== loop && loop.body.has(other.header))
        innermost = false;
    if (!innermost || !entersAtHeader(current, loop)) continue;
    visited += loop.body.size;
    const plan = planPeeling(current, loop, module);
    if (plan === undefined) continue;
    visited += plan.instructions * 4;
    if (visited > budget) return undefined;
    const dropped = new Set<number>(),
      next = peelLoop(current, loop, plan, dropped),
      kept = hoistedRecordReadsKept(current, next, dropped, noReads),
      term = fn.blocks[loop.header]?.terminator;
    if (remarks !== undefined)
      remarks({
        pass: "peel-invariant-tests",
        outcome: kept ? "applied" : "missed",
        function: fn.name,
        start: term?.start ?? 0,
        end: term?.end ?? 0,
        message: kept
          ? String(plan.decided.size) +
            " tests and " +
            String(plan.slots.size) +
            " slots left to the first iteration"
          : "dropping a check would leave a direct record read unproven",
      });
    if (!kept) continue;
    current = next;
    peeled++;
  }
  return { fn: current, visited, peeled };
}
