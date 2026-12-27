import {
  instructionResult,
  naturalLoops,
  substituteInstructionValues,
  substituteTerminatorValues,
  visitInstructionOperands,
  visitTerminatorOperands,
  type Block,
  type FunctionIR,
  type Instruction,
  type ModuleIR,
  type ScalarType,
} from "../scalar/index.ts";
import { crossingType } from "./inline.ts";
import type { RemarkSink } from "./observer.ts";

export interface IntegerSums {
  readonly fn: FunctionIR;
  readonly visited: number;
  /** Sums given an integer path. */
  readonly split: number;
}

/** `total = (total + value) | 0`, by instruction index in its block. */
interface IntegerSum {
  readonly block: number;
  readonly sum: number;
  readonly wrap: number;
  /** The operand of the sum not known to be an integer. */
  readonly value: number;
}

/** Whether `op` always yields a signed 32-bit integer. */
function wrapsToInteger(op: Instruction): boolean {
  if (op.kind === "constant") {
    const value = op.value;
    return (
      typeof value === "number" &&
      (value | 0) === value &&
      (value !== 0 || 1 / value > 0)
    );
  }
  if (op.kind === "unary") return op.operator === "~";
  return (
    op.kind === "binary" &&
    ["|", "&", "^", "<<", ">>", "imul"].includes(op.operator)
  );
}

/** Number slots that only ever hold signed 32-bit integers. */
function integerSlots(fn: FunctionIR): Uint8Array {
  const integers = new Uint8Array(fn.slots.length);
  for (let slot = 0; slot < fn.slots.length; slot++)
    if (fn.slots[slot] === "number") integers[slot] = 1;
  for (const slot of fn.parameters) integers[slot] = 0;
  // Stores of another slot's value, checked once the rest is known.
  const sources: number[] = [],
    targets: number[] = [];
  for (const block of fn.blocks) {
    if (block === undefined) throw "integer sum block invariant";
    const definitions = new Map<number, Instruction>();
    for (const op of block.instructions) {
      if (op === undefined) throw "integer sum instruction invariant";
      const id = instructionResult(op);
      if (id !== undefined) definitions.set(id, op);
      if (op.kind !== "store" || integers[op.slot] !== 1) continue;
      const value = definitions.get(op.value);
      if (value?.kind === "load") {
        sources.push(value.slot);
        targets.push(op.slot);
      } else if (value === undefined || !wrapsToInteger(value))
        integers[op.slot] = 0;
    }
    const term = block.terminator;
    if (
      term.kind === "record" ||
      term.kind === "record-cell" ||
      term.kind === "cell"
    )
      if (term.operation === "read") integers[term.slot] = 0;
    if (block.exception !== undefined) integers[block.exception.slot] = 0;
  }
  for (let changed = true; changed;) {
    changed = false;
    for (let index = 0; index < sources.length; index++) {
      const source = sources[index],
        target = targets[index];
      if (source === undefined || target === undefined)
        throw "integer sum copy invariant";
      if (integers[target] === 1 && integers[source] !== 1) {
        integers[target] = 0;
        changed = true;
      }
    }
  }
  return integers;
}

/** The slots a value stored in `slots` reaches through copies. */
function copiesOf(fn: FunctionIR, slots: Set<number>): void {
  for (let changed = true; changed;) {
    changed = false;
    for (const block of fn.blocks) {
      const loaded = new Set<number>();
      for (const op of block?.instructions ?? []) {
        if (op?.kind === "load" && slots.has(op.slot)) loaded.add(op.id);
        else if (
          op?.kind === "store" &&
          loaded.has(op.value) &&
          !slots.has(op.slot)
        ) {
          slots.add(op.slot);
          changed = true;
        }
      }
    }
  }
}

function findSum(
  fn: FunctionIR,
  block: Block,
  integers: Uint8Array,
  writes: ReadonlySet<number>,
): IntegerSum | undefined {
  const definitions = new Map<number, Instruction>(),
    positions = new Map<number, number>(),
    uses = new Map<number, number>();
  const use = (id: number): void => {
    uses.set(id, (uses.get(id) ?? 0) + 1);
  };
  for (let index = 0; index < block.instructions.length; index++) {
    const op = block.instructions[index];
    if (op === undefined) throw "integer sum instruction invariant";
    visitInstructionOperands(op, use);
    const id = instructionResult(op);
    if (id === undefined) continue;
    definitions.set(id, op);
    positions.set(id, index);
  }
  visitTerminatorOperands(block.terminator, use);
  const integer = (id: number): boolean => {
    const op = definitions.get(id);
    return (
      op === undefined ||
      wrapsToInteger(op) ||
      (op.kind === "load" && integers[op.slot] === 1)
    );
  };
  for (let wrap = 0; wrap < block.instructions.length; wrap++) {
    const op = block.instructions[wrap];
    if (op?.kind !== "binary" || op.operator !== "|") continue;
    const zero = definitions.get(op.right),
      sum = definitions.get(op.left),
      at = positions.get(op.left);
    if (
      zero?.kind !== "constant" ||
      zero.value !== 0 ||
      sum?.kind !== "binary" ||
      (sum.operator !== "+" && sum.operator !== "-") ||
      uses.get(sum.id) !== 1 ||
      at === undefined
    )
      continue;
    const value = integer(sum.left) ? sum.right : sum.left,
      total = definitions.get(value === sum.left ? sum.right : sum.left);
    if (
      integer(value) ||
      total?.kind !== "load" ||
      integers[total.slot] !== 1 ||
      !writes.has(total.slot)
    )
      continue;
    // Only a sum the next iteration adds to makes the loop wait for it.
    const reached = new Set<number>();
    for (const store of block.instructions)
      if (store?.kind === "store" && store.value === op.id)
        reached.add(store.slot);
    copiesOf(fn, reached);
    if (reached.has(total.slot))
      return { block: block.id, sum: at, wrap, value };
  }
  return undefined;
}

// Instructions placed where `at` is.
function constant(id: number, value: number, at: Instruction): Instruction {
  return {
    kind: "constant",
    id,
    value,
    start: at.start,
    end: at.end,
    ...(at.inline === undefined ? {} : { inline: at.inline }),
  };
}
function load(id: number, slot: number, at: Instruction): Instruction {
  return {
    kind: "load",
    id,
    slot,
    start: at.start,
    end: at.end,
    ...(at.inline === undefined ? {} : { inline: at.inline }),
  };
}
function store(slot: number, value: number, at: Instruction): Instruction {
  return {
    kind: "store",
    slot,
    value,
    start: at.start,
    end: at.end,
    ...(at.inline === undefined ? {} : { inline: at.inline }),
  };
}
function binary(
  id: number,
  operator: string,
  left: number,
  right: number,
  at: Instruction,
): Instruction {
  return {
    kind: "binary",
    id,
    operator,
    left,
    right,
    start: at.start,
    end: at.end,
    ...(at.inline === undefined ? {} : { inline: at.inline }),
  };
}

/** Gives `total = (total + value) | 0` in loops an integer path.
 *
 * An integer total added to a number of unknown value is a double sum, which
 * every iteration converts from and back to an integer: each waits for the
 * conversions of the one before. When `value` equals `value | 0` the sum of
 * the integers wraps to the same total (-0 adds nothing either), so a branch
 * on that comparison, which no later iteration waits for, picks an integer
 * addition; other values keep the double sum.
 *
 * Verified IR with dense block IDs. */
export function splitIntegerSums(
  fn: FunctionIR,
  module: ModuleIR,
  budget: number,
  remarks?: RemarkSink,
): IntegerSums | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  let visited = 0,
    next = 0,
    wraps = false;
  for (let index = 0; index < fn.blocks.length; index++) {
    const block = fn.blocks[index];
    if (block === undefined) throw "integer sum block invariant";
    if (block.id !== index) return { fn, visited, split: 0 };
    for (const op of block.instructions) {
      if (op === undefined) throw "integer sum instruction invariant";
      visited++;
      const id = instructionResult(op);
      if (id !== undefined && id >= next) next = id + 1;
      if (op.kind === "binary" && op.operator === "|") wraps = true;
    }
  }
  if (visited > budget) return undefined;
  if (!wraps) return { fn, visited, split: 0 };
  const forest = naturalLoops(fn, Math.max(1, budget - visited));
  if (forest === undefined) return undefined;
  visited += forest.visited;
  if (forest.loops.length === 0) return { fn, visited, split: 0 };
  const integers = integerSlots(fn),
    sums = new Map<number, IntegerSum>();
  for (const loop of forest.loops) {
    if (loop === undefined) throw "integer sum loop invariant";
    for (const id of loop.body) {
      const block = fn.blocks[id];
      if (block === undefined) throw "integer sum block invariant";
      if (block.exception !== undefined || sums.has(id)) continue;
      visited += block.instructions.length;
      const sum = findSum(fn, block, integers, loop.writes);
      if (sum !== undefined) sums.set(id, sum);
    }
  }
  if (visited > budget) return undefined;
  const slots: ScalarType[] = fn.slots.slice(),
    blocks: Block[] = fn.blocks.slice(),
    // Replacement IDs plus one, as substitution expects.
    renamed = new Uint32Array(next),
    // The interval facts, extended with the integers the new slots hold.
    facts: number[] = (fn.integerSlots ?? []).slice(),
    known = new Set<number>(facts);
  let split = 0;
  for (const [id, found] of sums) {
    const block = fn.blocks[id],
      sum = block?.instructions[found.sum],
      wrap = block?.instructions[found.wrap];
    if (
      block === undefined ||
      sum?.kind !== "binary" ||
      wrap?.kind !== "binary"
    )
      throw "integer sum candidate invariant";
    const head: Instruction[] = [],
      tail: Instruction[] = [],
      // Values the head defines, and the types of those that can cross.
      defined = new Set<number>(),
      types = new Map<number, ScalarType>(),
      needed = new Set<number>([sum.left, sum.right]),
      // Loads of slots known to hold integers.
      loads = new Set<number>(),
      loadSlots = new Map<number, number>(),
      writtenBeforeWrap = new Set<number>();
    const need = (value: number): void => {
      if (defined.has(value)) needed.add(value);
    };
    // The head keeps what lies between the sum and its wrap.
    for (let index = 0; index < block.instructions.length; index++) {
      const op = block.instructions[index];
      if (op === undefined) throw "integer sum instruction invariant";
      if (index === found.sum || index === found.wrap) continue;
      if (index > found.wrap) {
        tail.push(op);
        visitInstructionOperands(op, need);
        continue;
      }
      head.push(op);
      if (op.kind === "store") writtenBeforeWrap.add(op.slot);
      const result = instructionResult(op);
      if (result === undefined) continue;
      if (op.kind === "load") {
        if (known.has(op.slot)) loads.add(result);
        loadSlots.set(result, op.slot);
      }
      defined.add(result);
      const type: ScalarType | undefined =
        op.kind === "load"
          ? slots[op.slot]
          : op.kind === "constant"
            ? typeof op.value === "boolean"
              ? "boolean"
              : "number"
            : crossingType(op, module);
      if (type !== undefined) types.set(result, type);
    }
    visitTerminatorOperands(block.terminator, need);
    let typed = true;
    for (const value of needed) if (!types.has(value)) typed = false;
    if (!typed) continue;
    const held = new Map<number, number>();
    const hold = (value: number, type: ScalarType): void => {
      const existing = loadSlots.get(value);
      if (existing !== undefined && !writtenBeforeWrap.has(existing)) {
        held.set(value, existing);
        return;
      }
      const slot = slots.length;
      slots.push(type);
      held.set(value, slot);
      head.push(store(slot, value, wrap));
    };
    for (const value of needed) {
      const type = types.get(value);
      if (type === undefined) throw "integer sum type invariant";
      const existing = loadSlots.get(value);
      if (
        (existing === undefined || writtenBeforeWrap.has(existing)) &&
        loads.has(value)
      )
        facts.push(slots.length);
      hold(value, type);
    }
    const term = block.terminator;
    const firstTail = tail[0];
    const directStoreSlot =
      tail.length === 1 &&
      firstTail !== undefined &&
      firstTail.kind === "store" &&
      firstTail.value === wrap.id &&
      term.kind === "jump"
        ? firstTail.slot
        : -1;
    const zero = next++,
      integer = next++,
      exact = next++;
    const integerSlot = slots.length;
    slots.push("number");
    facts.push(integerSlot);
    const total = directStoreSlot >= 0 ? directStoreSlot : slots.length;
    if (directStoreSlot < 0) {
      slots.push("number");
      facts.push(total);
    }
    head.push(constant(zero, 0, wrap));
    head.push(binary(integer, "|", found.value, zero, wrap));
    head.push(store(integerSlot, integer, wrap));
    head.push(binary(exact, "===", found.value, integer, wrap));
    const integerPath = blocks.length,
      doublePath = integerPath + 1,
      rest =
        directStoreSlot >= 0 && term.kind === "jump"
          ? term.target
          : integerPath + 2;
    for (const direct of [true, false]) {
      const instructions: Instruction[] = [];
      const operand = (value: number): number => {
        const slot =
          direct && value === found.value ? integerSlot : held.get(value);
        if (slot === undefined) throw "integer sum operand invariant";
        const result = next++;
        instructions.push(load(result, slot, wrap));
        return result;
      };
      const left = operand(sum.left),
        right = operand(sum.right),
        added = next++,
        none = next++,
        wrapped = next++;
      instructions.push(binary(added, sum.operator, left, right, sum));
      instructions.push(constant(none, 0, wrap));
      instructions.push(binary(wrapped, "|", added, none, wrap));
      instructions.push(store(total, wrapped, wrap));
      blocks.push({
        id: direct ? integerPath : doublePath,
        instructions,
        terminator: {
          kind: "jump",
          target: rest,
          start: wrap.start,
          end: wrap.end,
          ...(wrap.inline === undefined ? {} : { inline: wrap.inline }),
        },
      });
    }
    if (directStoreSlot < 0) {
      // The rest of the block reads what it needs back from slots.
      const reloaded: Instruction[] = [];
      held.set(wrap.id, total);
      for (const [value, slot] of held) {
        const result = next++;
        renamed[value] = result + 1;
        reloaded.push(load(result, slot, wrap));
      }
      blocks.push({
        ...block,
        id: rest,
        instructions: reloaded.concat(
          tail.map((op) => substituteInstructionValues(op, renamed)),
        ),
        terminator: substituteTerminatorValues(block.terminator, renamed),
      });
      for (const [value] of held) renamed[value] = 0;
    }
    blocks[id] = {
      ...block,
      instructions: head,
      terminator: {
        kind: "branch",
        condition: exact,
        consequent: integerPath,
        alternate: doublePath,
        start: wrap.start,
        end: wrap.end,
        ...(wrap.inline === undefined ? {} : { inline: wrap.inline }),
      },
    };
    split++;
    if (remarks !== undefined)
      remarks({
        pass: "split-integer-sums",
        outcome: "applied",
        function: fn.name,
        start: wrap.start,
        end: wrap.end,
        message: "b" + String(id) + " adds integers without converting",
      });
  }
  return split === 0
    ? { fn, visited, split }
    : { fn: { ...fn, slots, blocks, integerSlots: facts }, visited, split };
}
