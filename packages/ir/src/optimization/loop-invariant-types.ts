import {
  analyzeLiveSlotsPrecisely,
  instructionResult,
  naturalLoops,
  type Block,
  type FunctionIR,
  type Instruction,
  type NaturalLoop,
  type ScalarType,
} from "../scalar/index.ts";
import { innermostLoops, redirectEntries } from "./loop-copies.ts";
import type { RemarkSink } from "./observer.ts";

export interface InvariantTypes {
  readonly fn: FunctionIR;
  readonly visited: number;
  /** Tests and payload reads moved ahead of loops. */
  readonly hoisted: number;
}

/** What a value read from a slot the loop never writes is: the slot itself,
 * whether it holds a type, or its number payload. */
interface Fact {
  readonly key: string;
  readonly slot: number;
  readonly op: Instruction | undefined;
}

function factType(fn: FunctionIR, fact: Fact): ScalarType | undefined {
  return fact.op === undefined
    ? fn.slots[fact.slot]
    : fact.op.kind === "general-is"
      ? "boolean"
      : "number";
}

/** The facts among the values of `block`, given those of `slots`. */
function blockFacts(
  block: Block,
  written: ReadonlySet<number>,
  slots: ReadonlyMap<number, Fact>,
): Map<number, Fact> {
  const facts = new Map<number, Fact>();
  for (const op of block.instructions) {
    if (op === undefined) throw "invariant type instruction invariant";
    if (op.kind === "load") {
      const known = slots.get(op.slot);
      if (known !== undefined) facts.set(op.id, known);
      else if (!written.has(op.slot))
        facts.set(op.id, {
          key: "s" + String(op.slot),
          slot: op.slot,
          op: undefined,
        });
      continue;
    }
    if (op.kind === "general-is") {
      const source = facts.get(op.value);
      if (source !== undefined && source.op === undefined)
        facts.set(op.id, {
          key: op.type + ":" + source.key,
          slot: source.slot,
          op,
        });
    } else if (
      op.kind === "general-value" &&
      op.type === "number" &&
      op.unchecked === true
    ) {
      const source = facts.get(op.value);
      if (source !== undefined && source.op === undefined)
        facts.set(op.id, {
          key: "payload:" + source.key,
          slot: source.slot,
          op,
        });
    }
  }
  return facts;
}

/** Slots that `loop` only ever sets to one fact, before it reads them. */
function factSlots(
  fn: FunctionIR,
  loop: NaturalLoop,
  written: ReadonlySet<number>,
  liveAtHeader: ReadonlySet<number>,
): Map<number, Fact> {
  let slots = new Map<number, Fact>();
  // A slot set from another's fact is found one round later.
  for (let round = 0; round < 4; round++) {
    const found = new Map<number, Fact>(),
      varying = new Set<number>(liveAtHeader);
    for (const id of loop.body) {
      const block = fn.blocks[id];
      if (block === undefined) throw "invariant type block invariant";
      const term = block.terminator;
      if (block.exception !== undefined) varying.add(block.exception.slot);
      if (
        term.kind === "record" ||
        term.kind === "record-cell" ||
        term.kind === "cell"
      )
        varying.add(term.slot);
      const facts = blockFacts(block, written, slots);
      for (const op of block.instructions) {
        if (op?.kind !== "store") continue;
        const fact = facts.get(op.value),
          known = found.get(op.slot);
        if (
          fact === undefined ||
          // A slot of a wider type reads back as another type.
          factType(fn, fact) !== fn.slots[op.slot] ||
          (known !== undefined && known.key !== fact.key)
        )
          varying.add(op.slot);
        else found.set(op.slot, fact);
      }
    }
    for (const slot of varying) found.delete(slot);
    if (found.size === slots.size) return found;
    slots = found;
  }
  return slots;
}

/** Moves type tests and payload reads of values no iteration changes ahead of
 * innermost loops.
 *
 * Untyped code tells the type of `list.length` or a bound each time it
 * compares with it, often into a flag that a later block branches on. The
 * tests read nothing but a slot, so they can run before the first iteration;
 * the loop keeps its branches. Slots that only ever hold such a value count
 * as that value. */
export function hoistInvariantTypes(
  fn: FunctionIR,
  budget: number,
  remarks?: RemarkSink,
): InvariantTypes | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  let visited = 0,
    next = 0,
    tests = false;
  for (let index = 0; index < fn.blocks.length; index++) {
    const block = fn.blocks[index];
    if (block === undefined) throw "invariant type block invariant";
    if (block.id !== index) return { fn, visited, hoisted: 0 };
    for (const op of block.instructions) {
      if (op === undefined) throw "invariant type instruction invariant";
      visited++;
      const id = instructionResult(op);
      if (id !== undefined && id >= next) next = id + 1;
      if (op.kind === "general-is") tests = true;
    }
  }
  if (visited > budget) return undefined;
  if (fn.import === true || !tests) return { fn, visited, hoisted: 0 };
  const forest = naturalLoops(fn, Math.max(1, budget - visited));
  if (forest === undefined) return undefined;
  visited += forest.visited;
  const loops = innermostLoops(fn, forest.loops),
    stored = new Set<number>();
  for (const loop of loops)
    for (const id of loop.body)
      for (const op of fn.blocks[id]?.instructions ?? [])
        if (op?.kind === "store") stored.add(op.slot);
  const tracked: number[] = [];
  for (const slot of stored) tracked.push(slot);
  tracked.sort((left, right) => left - right);
  if (loops.length === 0) return { fn, visited, hoisted: 0 };
  const live = analyzeLiveSlotsPrecisely(
    fn,
    Math.max(1, budget - visited),
    tracked,
  );
  if (live === undefined) return undefined;
  visited += live.work;
  const blocks: Block[] = fn.blocks.slice(),
    slots: ScalarType[] = fn.slots.slice();
  let hoisted = 0;
  for (const loop of loops) {
    if (loop === undefined) throw "invariant type loop invariant";
    const header = fn.blocks[loop.header];
    if (header === undefined) throw "invariant type header invariant";
    const start = header.terminator.start,
      end = header.terminator.end,
      written = loop.writes,
      liveAtHeader = new Set<number>();
    for (const slot of live.slots[loop.header] ?? [])
      if (slot !== undefined) liveAtHeader.add(slot);
    const known = factSlots(fn, loop, written, liveAtHeader),
      homes = new Map<string, number>(),
      entry: Instruction[] = [];
    for (const id of loop.body) {
      const block = fn.blocks[id];
      if (block === undefined) throw "invariant type block invariant";
      const facts = blockFacts(block, written, known),
        instructions: Instruction[] = [];
      let changed = false;
      for (const op of block.instructions) {
        if (op === undefined) throw "invariant type instruction invariant";
        visited++;
        const result = instructionResult(op),
          fact = result === undefined ? undefined : facts.get(result);
        if (result === undefined || fact === undefined) {
          instructions.push(op);
          continue;
        }
        let home = fact.slot;
        const made = fact.op;
        if (made !== undefined) {
          const held = homes.get(fact.key);
          if (held !== undefined) home = held;
          else {
            const value = next++,
              told = next++;
            home = slots.length;
            homes.set(fact.key, home);
            entry.push({
              kind: "load",
              id: value,
              slot: fact.slot,
              start,
              end,
            });
            if (made.kind === "general-is") {
              slots.push("boolean");
              entry.push({
                kind: "general-is",
                id: told,
                value,
                type: made.type,
                start,
                end,
              });
            } else {
              slots.push("number");
              entry.push({
                kind: "general-value",
                id: told,
                value,
                type: "number",
                unchecked: true,
                start,
                end,
              });
            }
            entry.push({ kind: "store", slot: home, value: told, start, end });
          }
        }
        if (op.kind === "load" && op.slot === home) {
          instructions.push(op);
          continue;
        }
        changed = true;
        instructions.push({
          kind: "load",
          id: result,
          slot: home,
          start: op.start,
          end: op.end,
        });
      }
      if (!changed) continue;
      // A loop this one exits into may already have sent that exit through
      // the block ahead of it.
      const current = blocks[id];
      if (current === undefined) throw "invariant type block invariant";
      blocks[id] = { ...current, instructions };
    }
    if (entry.length === 0) continue;
    const ahead = blocks.length;
    blocks.push({
      id: ahead,
      instructions: entry,
      terminator: { kind: "jump", target: loop.header, start, end },
    });
    redirectEntries(fn, blocks, loop, ahead);
    hoisted += homes.size;
    remarks?.({
      pass: "hoist-invariant-types",
      outcome: "applied",
      function: fn.name,
      start,
      end,
      message: String(homes.size) + " type tests and payloads ahead of a loop",
    });
  }
  if (visited > budget) return undefined;
  return hoisted === 0
    ? { fn, visited, hoisted }
    : { fn: { ...fn, slots, blocks }, visited, hoisted };
}
