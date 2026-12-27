import {
  effectWriteHeap,
  instructionEffects,
  instructionResult,
  naturalLoops,
  visitInstructionOperands,
  visitTerminatorOperands,
  type Block,
  type FunctionIR,
  type Instruction,
  type NaturalLoop,
  type ScalarType,
  type Terminator,
} from "../scalar/index.ts";
import { compactReachableBlocks } from "./control-flow.ts";
import {
  copyBlock,
  copyLoop,
  innermostLoops,
  redirectEntries,
  repeatsCheaply,
} from "./loop-copies.ts";
import type { RemarkSink } from "./observer.ts";

export interface ElementLoops {
  readonly fn: FunctionIR;
  readonly visited: number;
  /** Loops given a copy that reads one array's storage directly. */
  readonly versioned: number;
}

/** Most instructions a versioned loop may have: its copy repeats them. */
const maxLoopInstructions = 400;

/** Where arrays of one layout keep elements that are any values. */
interface ElementLayout {
  readonly record: number;
  readonly field: number;
  readonly elementsRecord: number;
  readonly countField: number;
  readonly tagsField: number;
  readonly refsField: number;
  readonly numbersField: number;
}

/** Where they keep elements that are numbers alone. */
interface NumberLayout {
  readonly record: number;
  readonly field: number;
  readonly elementsRecord: number;
  readonly countField: number;
}

/** An element read whose array and index are slots as its block begins. */
interface ElementRead {
  readonly block: number;
  readonly at: number;
  readonly op: ElementLayout;
  readonly object: number;
  readonly index: number;
}

/** A loop's array: the slot that holds it and the reads of it. */
interface ElementLoop {
  readonly object: number;
  readonly op: ElementLayout;
  /** The count of elements held as binary64 numbers alone. */
  readonly numberCount: number;
  readonly reads: readonly ElementRead[];
}

/** The slot `value` was loaded from in the first `end` instructions of
 * `block`, when none of them stores to it earlier. */
function loadedSlot(block: Block, value: number, end: number): number {
  const written = new Set<number>();
  for (let index = 0; index < end; index++) {
    const op = block.instructions[index];
    if (op?.kind === "store") written.add(op.slot);
    else if (op?.kind === "load" && op.id === value)
      return written.has(op.slot) ? -1 : op.slot;
  }
  return -1;
}

/** Whether `loop` leaves every object alone: arrays keep their storage. */
function keepsHeap(fn: FunctionIR, loop: NaturalLoop): boolean {
  for (const id of loop.body) {
    const block = fn.blocks[id];
    if (block === undefined) throw "element loop block invariant";
    const term = block.terminator;
    if (
      (term.kind === "record" ||
        term.kind === "record-cell" ||
        term.kind === "cell") &&
      term.operation !== "read"
    )
      return false;
    for (const op of block.instructions) {
      if (op === undefined) throw "element loop instruction invariant";
      if ((instructionEffects(op) & effectWriteHeap) !== 0) return false;
    }
  }
  return true;
}

/** The first array `loop` never replaces and reads both ways: as numbers
 * alone, then as any values. */
function findArray(fn: FunctionIR, loop: NaturalLoop): ElementLoop | undefined {
  const written = loop.writes,
    counts = new Map<number, NumberLayout>(),
    reads: ElementRead[] = [];
  for (const id of loop.body) {
    const block = fn.blocks[id];
    if (block === undefined) throw "element loop block invariant";
    let found = false;
    for (let at = 0; at < block.instructions.length; at++) {
      const op = block.instructions[at];
      if (op?.kind === "element-load") {
        const object = loadedSlot(block, op.object, at);
        if (object >= 0) counts.set(object, op);
      } else if (op?.kind === "general-element-load" && !found) {
        const object = loadedSlot(block, op.object, at),
          index = loadedSlot(block, op.index, at);
        if (object < 0 || index < 0 || written.has(object)) continue;
        found = true;
        reads.push({ block: id, at, op, object, index });
      }
    }
  }
  for (const read of reads) {
    const first = read.op,
      numbers = counts.get(read.object);
    if (
      numbers === undefined ||
      numbers.record !== first.record ||
      numbers.field !== first.field ||
      numbers.elementsRecord !== first.elementsRecord
    )
      continue;
    return {
      object: read.object,
      op: first,
      numberCount: numbers.countField,
      reads: reads.filter(
        (other) =>
          other.object === read.object &&
          other.op.record === first.record &&
          other.op.field === first.field &&
          other.op.elementsRecord === first.elementsRecord &&
          other.op.countField === first.countField &&
          other.op.tagsField === first.tagsField &&
          other.op.refsField === first.refsField &&
          other.op.numbersField === first.numbersField,
      ),
    };
  }
  return undefined;
}

/** Whether `block` stores to `slot` before anything can read it. */
function replaces(block: Block, slot: number): boolean {
  if (block.exception !== undefined) return false;
  for (const op of block.instructions) {
    if (op?.kind === "load" && op.slot === slot) return false;
    if (op?.kind === "store" && op.slot === slot) return true;
  }
  return false;
}

/** `block` without its read of `array` as numbers alone, which misses: it goes
 * straight to where a miss goes. Undefined when something else needs the
 * value. */
function withoutNumberRead(
  blocks: readonly Block[],
  block: Block,
  array: ElementLoop,
): { readonly instructions: Instruction[]; readonly miss: number } | undefined {
  const term = block.terminator;
  if (term.kind !== "branch") return undefined;
  let read = -1,
    test = -1;
  for (let at = 0; at < block.instructions.length; at++) {
    const op = block.instructions[at];
    if (
      op?.kind === "element-load" &&
      op.record === array.op.record &&
      op.field === array.op.field &&
      op.elementsRecord === array.op.elementsRecord &&
      op.countField === array.numberCount &&
      loadedSlot(block, op.object, at) === array.object
    )
      read = op.id;
    else if (
      op?.kind === "general-is" &&
      op.type === "absent" &&
      op.value === read &&
      op.id === term.condition
    )
      test = op.id;
  }
  if (read < 0 || test < 0) return undefined;
  const target = blocks[term.consequent];
  if (target === undefined) throw "element loop target invariant";
  const instructions: Instruction[] = [];
  let needed = false;
  for (const op of block.instructions) {
    if (op === undefined) throw "element loop instruction invariant";
    const result = instructionResult(op);
    if (result === read || result === test) continue;
    if (op.kind === "store" && op.value === read) {
      if (!replaces(target, op.slot)) return undefined;
      continue;
    }
    visitInstructionOperands(op, (value: number): void => {
      if (value === read || value === test) needed = true;
    });
    instructions.push(op);
  }
  return needed ? undefined : { instructions, miss: term.consequent };
}

/** The loop's position in the source, for what is added to it. */
interface Position {
  readonly start: number;
  readonly end: number;
}

function load(id: number, slot: number, at: Position): Instruction {
  return { kind: "load", id, slot, start: at.start, end: at.end };
}
function store(slot: number, value: number, at: Position): Instruction {
  return { kind: "store", slot, value, start: at.start, end: at.end };
}
function compare(
  id: number,
  operator: "===" | "<" | ">=",
  left: number,
  right: number,
  at: Position,
): Instruction {
  return {
    kind: "binary",
    id,
    operator,
    left,
    right,
    start: at.start,
    end: at.end,
  };
}
function branch(
  condition: number,
  consequent: number,
  alternate: number,
  at: Position,
): Terminator {
  return {
    kind: "branch",
    condition,
    consequent,
    alternate,
    start: at.start,
    end: at.end,
  };
}

/** Slots that hold an array's storage while its loop runs. */
interface Storage {
  readonly count: number;
  readonly tags: number;
  readonly refs: number;
  readonly numbers: number;
}

/** `block`, which knows that `object` holds an object: tests of its type are
 * constants, and so are branches on them. */
function resolveType(block: Block, object: number): Block {
  const instructions: Instruction[] = [],
    term = block.terminator;
  let decided = -1;
  for (let at = 0; at < block.instructions.length; at++) {
    const op = block.instructions[at];
    if (op === undefined) throw "element loop instruction invariant";
    if (
      op.kind !== "general-is" ||
      (op.type !== "string" &&
        op.type !== "number" &&
        op.type !== "boolean" &&
        op.type !== "undefined" &&
        op.type !== "null" &&
        op.type !== "nullish" &&
        op.type !== "object") ||
      loadedSlot(block, op.value, at) !== object
    ) {
      instructions.push(op);
      continue;
    }
    const holds = op.type === "object";
    instructions.push({
      kind: "constant",
      id: op.id,
      value: holds,
      start: op.start,
      end: op.end,
    });
    // Dead paths would hide what the others keep.
    if (term.kind === "branch" && term.condition === op.id)
      decided = holds ? term.consequent : term.alternate;
  }
  if (decided < 0) return { ...block, instructions };
  return {
    ...block,
    instructions,
    terminator: {
      kind: "jump",
      target: decided,
      start: term.start,
      end: term.end,
    },
  };
}

/** Puts the read of block `id` behind a check of the index in `index`: inside
 * the storage it reads that, elsewhere it reads the way the loop does.
 * `whole` tells whether the slot only holds whole numbers. */
function checkRead(
  blocks: Block[],
  id: number,
  read: ElementRead,
  storage: Storage,
  whole: boolean,
  firstValue: number,
  at: Position,
): number {
  const block = blocks[id],
    op = block?.instructions[read.at];
  if (block === undefined || op?.kind !== "general-element-load")
    throw "element loop read invariant";
  let next = firstValue;
  const missed = blocks.length,
    miss = copyBlock(block, missed, next, (target: number): number => target);
  blocks.push(miss.block);
  next = miss.nextValue;
  const tags = next++,
    refs = next++,
    numbers = next++,
    direct: Instruction[] = [];
  const result = op.id;
  let absentTest = -1;
  for (let index = 0; index < block.instructions.length; index++) {
    const other = block.instructions[index];
    if (other === undefined) throw "element loop instruction invariant";
    if (index !== read.at) {
      if (
        other.kind === "general-is" &&
        other.type === "absent" &&
        other.value === result
      ) {
        absentTest = other.id;
        direct.push({
          kind: "constant",
          id: other.id,
          value: false,
          start: other.start,
          end: other.end,
        });
        continue;
      }
      direct.push(other);
      continue;
    }
    direct.push(load(tags, storage.tags, at));
    direct.push(load(refs, storage.refs, at));
    direct.push(load(numbers, storage.numbers, at));
    direct.push({
      kind: "general-slot-load",
      id: op.id,
      tags,
      refs,
      numbers,
      index: op.index,
      start: op.start,
      end: op.end,
    });
  }
  const body = blocks.length;
  const bodyTerm: Terminator =
    absentTest >= 0 &&
    block.terminator.kind === "branch" &&
    block.terminator.condition === absentTest
      ? {
          kind: "jump",
          target: block.terminator.alternate,
          start: block.terminator.start,
          end: block.terminator.end,
        }
      : block.terminator;
  blocks.push({
    ...block,
    id: body,
    instructions: direct,
    terminator: bodyTerm,
  });
  // index < count, checked last.
  const upper = next++,
    count = next++,
    below = next++,
    under = blocks.length;
  blocks.push({
    id: under,
    instructions: [
      load(upper, read.index, at),
      load(count, storage.count, at),
      compare(below, "<", upper, count, at),
    ],
    terminator: branch(below, body, missed, at),
  });
  // index >= 0, and a whole number.
  const lower = next++,
    zero = next++,
    positive = next++;
  const over: Instruction[] = [
    load(lower, read.index, at),
    { kind: "constant", id: zero, value: 0, start: at.start, end: at.end },
    compare(positive, ">=", lower, zero, at),
  ];
  if (whole) {
    blocks[id] = {
      id,
      instructions: over,
      terminator: branch(positive, under, missed, at),
    };
    return next;
  }
  const inside = blocks.length;
  blocks.push({
    id: inside,
    instructions: over,
    terminator: branch(positive, under, missed, at),
  });
  const index = next++,
    truncated = next++,
    exact = next++;
  blocks[id] = {
    id,
    instructions: [
      load(index, read.index, at),
      {
        kind: "unary",
        id: truncated,
        operator: "trunc",
        operand: index,
        start: at.start,
        end: at.end,
      },
      compare(exact, "===", index, truncated, at),
    ],
    terminator: branch(exact, inside, missed, at),
  };
  return next;
}

/** Adds the blocks that fill `storage` and enter `fast`, or enter `slow` when
 * `array` is no array or holds numbers alone. The first of them is the
 * entry. */
function checkArray(
  blocks: Block[],
  array: ElementLoop,
  elements: number,
  storage: Storage,
  fast: number,
  slow: number,
  firstValue: number,
  at: Position,
): number {
  const start = at.start,
    end = at.end,
    layout = array.op,
    entry = blocks.length;
  let next = firstValue;
  const value = next++,
    object = next++;
  blocks.push({
    id: entry,
    instructions: [
      load(value, array.object, at),
      { kind: "general-is", id: object, value, type: "object", start, end },
    ],
    terminator: branch(object, entry + 1, slow, at),
  });
  const held = next++,
    reference = next++,
    has = next++;
  blocks.push({
    id: entry + 1,
    instructions: [
      load(held, array.object, at),
      {
        kind: "general-value",
        id: reference,
        value: held,
        type: "reference",
        start,
        end,
      },
      {
        kind: "record-has",
        id: has,
        object: reference,
        record: layout.record,
        field: layout.field,
        start,
        end,
      },
    ],
    terminator: branch(has, entry + 2, slow, at),
  });
  const again = next++,
    list = next++,
    found = next++,
    exists = next++;
  blocks.push({
    id: entry + 2,
    instructions: [
      load(again, array.object, at),
      {
        kind: "general-value",
        id: list,
        value: again,
        type: "reference",
        start,
        end,
      },
      {
        kind: "record-read",
        id: found,
        object: list,
        record: layout.record,
        field: layout.field,
        start,
        end,
      },
      store(elements, found, at),
      {
        kind: "record-has",
        id: exists,
        object: found,
        record: layout.elementsRecord,
        field: layout.countField,
        start,
        end,
      },
    ],
    terminator: branch(exists, entry + 3, slow, at),
  });
  const source = next++,
    instructions: Instruction[] = [load(source, elements, at)];
  const read = (field: number): number => {
    const id = next++;
    instructions.push({
      kind: "record-read",
      id,
      object: source,
      record: layout.elementsRecord,
      field,
      start,
      end,
    });
    return id;
  };
  const rawCount = read(layout.countField),
    countId = next++;
  instructions.push({
    kind: "unary",
    id: countId,
    operator: "uint32",
    operand: rawCount,
    start,
    end,
  });
  instructions.push(store(storage.count, countId, at));
  instructions.push(store(storage.tags, read(layout.tagsField), at));
  instructions.push(store(storage.refs, read(layout.refsField), at));
  instructions.push(store(storage.numbers, read(layout.numbersField), at));
  const alone = read(array.numberCount),
    zero = next++,
    none = next++;
  instructions.push({ kind: "constant", id: zero, value: 0, start, end });
  instructions.push(compare(none, "===", alone, zero, at));
  blocks.push({
    id: entry + 3,
    instructions,
    terminator: branch(none, fast, slow, at),
  });
  return next;
}

/** Enters a copy of `loop` when `array` holds its elements as any values,
 * whose reads go straight to that storage. */
function version(
  fn: FunctionIR,
  loop: NaturalLoop,
  array: ElementLoop,
  firstValue: number,
): { readonly fn: FunctionIR; readonly nextValue: number } {
  const header = fn.blocks[loop.header],
    { blocks, copies, nextValue } = copyLoop(fn, loop, firstValue),
    fast = copies.get(loop.header);
  if (header === undefined || fast === undefined)
    throw "element loop header invariant";
  const at: Position = {
      start: header.terminator.start,
      end: header.terminator.end,
    },
    elements = fn.slots.length,
    storage: Storage = {
      count: elements + 1,
      tags: elements + 2,
      refs: elements + 3,
      numbers: elements + 4,
    },
    slots: ScalarType[] = fn.slots.slice(),
    integerSlots: number[] = (fn.integerSlots ?? []).slice(),
    whole = new Set<number>(integerSlots),
    checked = new Set<number>();
  slots.push("optional-reference");
  slots.push("number");
  slots.push("Uint8Array");
  slots.push("reference");
  slots.push("Float64Array");
  integerSlots.push(storage.count);
  for (const slot of fn.safeIntegerSlots ?? []) whole.add(slot);
  for (const read of array.reads) checked.add(read.block);
  // Before the checks come between the reads and what follows them.
  for (const [id, copy] of copies) {
    const block = blocks[copy];
    if (block === undefined) throw "element loop copy block invariant";
    const resolved = resolveType(block, array.object),
      without = checked.has(id)
        ? undefined
        : withoutNumberRead(blocks, resolved, array);
    blocks[copy] =
      without === undefined
        ? resolved
        : {
            ...resolved,
            instructions: without.instructions,
            terminator: {
              kind: "jump",
              target: without.miss,
              start: resolved.terminator.start,
              end: resolved.terminator.end,
            },
          };
  }
  let next = nextValue;
  for (const read of array.reads) {
    const copy = copies.get(read.block);
    if (copy === undefined) throw "element loop copy invariant";
    next = checkRead(
      blocks,
      copy,
      read,
      storage,
      whole.has(read.index),
      next,
      at,
    );
  }
  const entry = blocks.length;
  next = checkArray(
    blocks,
    array,
    elements,
    storage,
    fast,
    loop.header,
    next,
    at,
  );
  redirectEntries(fn, blocks, loop, entry);
  return { fn: { ...fn, slots, blocks, integerSlots }, nextValue: next };
}

/** Gives innermost loops that read the elements of an array they never
 * replace a copy that looks its storage up once.
 *
 * An untyped `list[i]` reads the array as numbers alone, then as any values,
 * and finds the storage each time. No other code runs in these loops and they
 * write no object, so the storage they enter with is the one they leave with.
 * An index outside it reads the way the loop does. */
export function versionElementLoops(
  fn: FunctionIR,
  budget: number,
  remarks?: RemarkSink,
): ElementLoops | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  let visited = 0,
    next = 0,
    elements = false;
  for (let index = 0; index < fn.blocks.length; index++) {
    const block = fn.blocks[index];
    if (block === undefined) throw "element loop block invariant";
    if (block.id !== index) return { fn, visited, versioned: 0 };
    for (const op of block.instructions) {
      if (op === undefined) throw "element loop instruction invariant";
      visited++;
      const id = instructionResult(op);
      if (id !== undefined && id >= next) next = id + 1;
      if (op.kind === "general-element-load") elements = true;
    }
  }
  if (visited > budget) return undefined;
  if (fn.import === true || !elements) return { fn, visited, versioned: 0 };
  const forest = naturalLoops(fn, Math.max(1, budget - visited));
  if (forest === undefined) return undefined;
  visited += forest.visited;
  let current = fn,
    versioned = 0;
  for (const loop of innermostLoops(fn, forest.loops)) {
    if (loop === undefined) throw "element loop invariant";
    visited += loop.body.size;
    if (visited > budget) return undefined;
    if (
      !repeatsCheaply(current, loop, maxLoopInstructions) ||
      !keepsHeap(current, loop)
    )
      continue;
    const array = findArray(current, loop);
    if (array === undefined) continue;
    // Blocks of other loops keep their IDs: the copy is appended.
    const result = version(current, loop, array, next);
    current = result.fn;
    next = result.nextValue;
    versioned++;
    if (remarks !== undefined) {
      const term = fn.blocks[loop.header]?.terminator;
      remarks({
        pass: "version-element-loops",
        outcome: "applied",
        function: fn.name,
        start: term?.start ?? 0,
        end: term?.end ?? 0,
        message:
          "a loop that reads the elements of slot s" +
          String(array.object) +
          " directly",
      });
    }
  }
  if (versioned === 0) return { fn, visited, versioned };
  const compacted = compactReachableBlocks(
    current,
    current.blocks,
    Math.max(1, budget - visited),
  );
  if (compacted === undefined) return undefined;
  return {
    fn: compacted.fn,
    visited: visited + compacted.visited,
    versioned,
  };
}
