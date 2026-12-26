import {
  analyzeLiveSlotsPrecisely,
  blockSuccessors,
  instructionResult,
  naturalLoops,
  renumberInstructionResult,
  substituteInstructionValues,
  substituteTerminatorValues,
  type Block,
  type FunctionIR,
  type Instruction,
  type NaturalLoop,
  type ScalarType,
  type Terminator,
} from "../scalar/index.ts";
import { threadBranches } from "./branch-threading.ts";
import { compactReachableBlocks, retargetTerminator } from "./control-flow.ts";
import type { RemarkSink } from "./observer.ts";

export interface GeneralLoopSpecialization {
  readonly fn: FunctionIR;
  readonly visited: number;
  /** Loops given a specialized copy. */
  readonly specialized: number;
}

/** Most instructions a specialized loop may have: its copy repeats them. */
const maxLoopInstructions = 12000;
/** Most blocks a function may have: the analyses are blocks x slots. */
const maxFunctionBlocks = 12000;

/** What a general slot holds at a program point. The first group lives in a
 * scalar slot of its own inside a specialized loop (the general slot is then
 * stale); the second is known only by category. */
const unvisited = 0,
  scalarNumber = 1,
  scalarBoolean = 2,
  knownNumber = 3,
  knownBoolean = 4,
  knownString = 5,
  knownAbsent = 6,
  knownObject = 7,
  unknownValue = 8,
  // Boolean slots (completion flags) holding a constant.
  constantTrue = 9,
  constantFalse = 10;

function isScalar(kind: number): boolean {
  return kind === scalarNumber || kind === scalarBoolean;
}
function meetKinds(left: number, right: number): number {
  if (left === unvisited || left === right) return right;
  if (right === unvisited) return left;
  if (
    (left === scalarNumber || left === knownNumber) &&
    (right === scalarNumber || right === knownNumber)
  )
    return knownNumber;
  if (isBoolean(left) && isBoolean(right)) return knownBoolean;
  return unknownValue;
}
function isBoolean(kind: number): boolean {
  return (
    kind === scalarBoolean ||
    kind === knownBoolean ||
    kind === constantTrue ||
    kind === constantFalse
  );
}

/** The category of the scalar `op` defines (as a known kind), or
 * unknownValue. */
function scalarCategory(op: Instruction, slots: readonly ScalarType[]): number {
  switch (op.kind) {
    case "constant":
      return typeof op.value === "number" ? knownNumber : knownBoolean;
    case "string-literal":
    case "string-concat":
    case "string-slice":
      return knownString;
    case "general-is":
    case "general-equal":
    case "general-record-is":
      return knownBoolean;
    case "general-value":
      return op.type === "number"
        ? knownNumber
        : op.type === "boolean"
          ? knownBoolean
          : op.type === "string"
            ? knownString
            : knownObject;
    case "string-length":
    case "string-code-unit":
      return knownNumber;
    case "record-new":
    case "function-new":
    case "error-new":
      return knownObject;
    case "unary":
      switch (op.operator) {
        case "!":
        case "truthy":
        case "is-integer":
          return knownBoolean;
        case "-":
        case "+":
        case "~":
        case "ceil":
        case "trunc":
        case "sqrt":
        case "fround":
        case "f16round":
        case "uint32":
        case "boolean-number":
          return knownNumber;
      }
      return unknownValue;
    case "binary":
      switch (op.operator) {
        case "===":
        case "!==":
        case "==":
        case "!=":
        case "<":
        case ">":
        case "<=":
        case ">=":
          return knownBoolean;
        case "+":
        case "-":
        case "*":
        case "/":
        case "%":
        case "**":
        case "&":
        case "|":
        case "^":
        case "<<":
        case ">>":
        case ">>>":
        case "imul":
        case "min":
        case "max":
          return knownNumber;
      }
      return unknownValue;
    case "load": {
      const type = slots[op.slot];
      return type === "number"
        ? knownNumber
        : type === "boolean"
          ? knownBoolean
          : type === "string"
            ? knownString
            : type === "reference"
              ? knownObject
              : unknownValue;
    }
  }
  return unknownValue;
}

/** The state on the edge from `term` to `target`: a guarded read writes its
 * slot on the consequent edge only. */
function edgeState(
  term: Terminator,
  target: number,
  indices: Int32Array,
  state: Uint8Array,
): Uint8Array {
  if (
    (term.kind !== "record" &&
      term.kind !== "record-cell" &&
      term.kind !== "cell") ||
    term.operation !== "read" ||
    term.consequent !== target
  )
    return state;
  const index = indices[term.slot] ?? -1;
  if (index < 0) return state;
  const written = state.slice();
  written[index] = unknownValue;
  return written;
}
/** The slot a terminator reads its value from, if any. */
function transferSource(term: Terminator): number | undefined {
  return (term.kind === "record" ||
    term.kind === "record-cell" ||
    term.kind === "cell") &&
    term.operation !== "read"
    ? term.slot
    : undefined;
}
/** Whether one edge may or may not have written the slot of `term`. */
function joinsTransfer(term: Terminator): boolean {
  return (
    (term.kind === "record" ||
      term.kind === "record-cell" ||
      term.kind === "cell") &&
    term.consequent === term.alternate
  );
}

/** Block-local facts, shared by the analysis (which only wants the state on
 * each outgoing edge) and the rewriter. Reloads of a slot count as the value
 * it holds. */
interface BlockFacts {
  /** Kind of each general value defined in the block. */
  readonly kinds: Map<number, number>;
  /** Category of each scalar value defined in the block. */
  readonly categories: Map<number, number>;
  /** The instruction defining each value. */
  readonly definitions: Map<number, Instruction>;
  /** Slots each value was loaded from or stored to. */
  readonly holders: Map<number, number[]>;
  /** The value each slot currently holds, when known to this block. */
  readonly contents: Map<number, number>;
  /** The first value of each reload. */
  readonly originals: Map<number, number>;
}
function createBlockFacts(): BlockFacts {
  return {
    kinds: new Map<number, number>(),
    categories: new Map<number, number>(),
    definitions: new Map<number, Instruction>(),
    holders: new Map<number, number[]>(),
    contents: new Map<number, number>(),
    originals: new Map<number, number>(),
  };
}
function clearFacts(facts: BlockFacts): void {
  facts.kinds.clear();
  facts.categories.clear();
  facts.definitions.clear();
  facts.holders.clear();
  facts.contents.clear();
  facts.originals.clear();
}
function originalValue(facts: BlockFacts, value: number): number {
  return facts.originals.get(value) ?? value;
}
function definitionOf(
  facts: BlockFacts,
  value: number,
): Instruction | undefined {
  return facts.definitions.get(originalValue(facts, value));
}
function recordLoad(facts: BlockFacts, value: number, slot: number): void {
  const held = facts.contents.get(slot);
  if (held === undefined) recordHeld(facts, value, slot);
  else facts.originals.set(value, held);
}
function recordHeld(facts: BlockFacts, value: number, slot: number): void {
  const held = originalValue(facts, value);
  facts.contents.set(slot, held);
  const slots = facts.holders.get(held);
  if (slots === undefined) facts.holders.set(held, [slot]);
  else slots.push(slot);
}
/** Slots that hold `value` now. */
function slotsHolding(facts: BlockFacts, value: number): number[] {
  const held = originalValue(facts, value),
    result: number[] = [];
  for (const slot of facts.holders.get(held) ?? [])
    if (facts.contents.get(slot) === held && !result.includes(slot))
      result.push(slot);
  return result;
}

/** Whether a `general-is` test of a value of `kind` succeeds, or undefined
 * when the kind does not decide it. */
function decidedTest(kind: number, type: string): boolean | undefined {
  if (kind === unknownValue || kind === unvisited) return undefined;
  switch (type) {
    case "number":
      return kind === scalarNumber || kind === knownNumber;
    case "boolean":
      return kind === scalarBoolean || kind === knownBoolean;
    case "string":
      return kind === knownString;
    case "object":
      return kind === knownObject;
    case "absent":
      return false;
    case "nullish":
      return kind === knownAbsent;
    case "undefined":
    case "null":
      return kind === knownAbsent ? undefined : false;
  }
  return isScalar(kind) || kind === knownNumber || kind === knownBoolean
    ? false
    : undefined;
}

/** Updates `state` (kind per tracked index) and `facts` for `op`. */
function applyInstruction(
  op: Instruction,
  slots: readonly ScalarType[],
  indices: Int32Array,
  state: Uint8Array,
  facts: BlockFacts,
): void {
  const id = instructionResult(op);
  if (id !== undefined) {
    facts.definitions.set(id, op);
    const category = scalarCategory(op, slots);
    if (category !== unknownValue) facts.categories.set(id, category);
  }
  switch (op.kind) {
    case "load": {
      const index = indices[op.slot] ?? -1;
      if (index >= 0) facts.kinds.set(op.id, state[index] ?? unknownValue);
      recordLoad(facts, op.id, op.slot);
      return;
    }
    case "general-wrap":
      facts.kinds.set(op.id, facts.categories.get(op.value) ?? unknownValue);
      return;
    case "general-none":
    case "general-null":
      facts.kinds.set(op.id, knownAbsent);
      return;
    case "constant":
      if (typeof op.value === "boolean")
        facts.kinds.set(op.id, op.value ? constantTrue : constantFalse);
      return;
    case "store": {
      const index = indices[op.slot] ?? -1;
      recordHeld(facts, op.value, op.slot);
      if (index < 0) return;
      const kind = facts.kinds.get(op.value) ?? unknownValue;
      if (slots[op.slot] === "boolean")
        state[index] =
          kind === constantTrue || kind === constantFalse ? kind : knownBoolean;
      else
        state[index] =
          kind === knownNumber
            ? scalarNumber
            : kind === knownBoolean
              ? scalarBoolean
              : kind;
      return;
    }
  }
}

/** The state on entry to each reached block. */
interface BlockStates {
  /** The blocks, in the order they were first reached. */
  readonly ids: number[];
  readonly entries: Uint8Array[];
  /** Index of each block in `ids` and `entries`. */
  readonly positions: Map<number, number>;
}
function stateOf(states: BlockStates, id: number): Uint8Array | undefined {
  const position = states.positions.get(id);
  return position === undefined ? undefined : states.entries[position];
}
function copyState(states: BlockStates, id: number): Uint8Array {
  const state = stateOf(states, id);
  if (state === undefined) throw "general loop state invariant";
  return state.slice();
}
/** Records a block not reached before. */
function addState(states: BlockStates, id: number, state: Uint8Array): void {
  states.positions.set(id, states.ids.length);
  states.ids.push(id);
  states.entries.push(state);
}

/** A comparison, by result ID, that may use a rounded int32 bound: for an
 * integer `i`, `i < b` exactly when `i < ceil(b)`, and `i <= b` exactly when
 * `i <= floor(b)`. */
interface IntegerBound {
  /** Tracked index of the slot holding the bound. */
  readonly index: number;
  /** The operand that is the bound. */
  readonly side: "left" | "right";
  readonly rounding: "ceil" | "floor";
}
interface IntegerEntries {
  /** Entry indices that must also hold an integer in range of this operator,
   * `|` (int32) or `>>>` (uint32), since the copy writes only integers. */
  readonly integers: ReadonlyMap<number, string>;
  /** Comparisons of an integer with an entry slot the loop never writes. */
  readonly bounds: ReadonlyMap<number, IntegerBound>;
}
interface LoopPlan extends IntegerEntries {
  readonly loop: NaturalLoop;
  /** Tracked general slots and their index (or -1) per slot. */
  readonly tracked: readonly number[];
  readonly indices: Int32Array;
  /** Tracked indices tested on entry and unboxed for the copy. */
  readonly entry: readonly number[];
  /** Tracked indices of the boolean slots tested to be set on entry. */
  readonly flags: readonly number[];
  /** Entry state per block and tracked index of the copy. */
  readonly states: BlockStates;
}

interface CopyAnalysis {
  /** Entry state of every loop block the copy reaches. */
  readonly states: BlockStates;
  /** The meet of its latch edges. */
  readonly latch: Uint8Array;
  /** Number tests decided and cache misses left out of the copy. */
  readonly improved: number;
  readonly visited: number;
}

/** Runs the copy's forward analysis from `headerState`. */
function analyzeCopy(
  fn: FunctionIR,
  loop: NaturalLoop,
  indices: Int32Array,
  headerState: Uint8Array,
): CopyAnalysis {
  const states: BlockStates = {
      ids: [],
      entries: [],
      positions: new Map<number, number>(),
    },
    latch = new Uint8Array(headerState.length),
    facts = createBlockFacts(),
    pending: number[] = [loop.header],
    queued = new Set<number>();
  addState(states, loop.header, headerState.slice());
  queued.add(loop.header);
  let visited = 0;
  function flow(target: number, state: Uint8Array): void {
    if (!loop.body.has(target)) return;
    if (target === loop.header) {
      for (let index = 0; index < state.length; index++)
        latch[index] = meetKinds(
          latch[index] ?? unvisited,
          state[index] ?? unknownValue,
        );
      return;
    }
    const before = stateOf(states, target);
    let changed = false;
    if (before === undefined) {
      addState(states, target, state.slice());
      changed = true;
    } else
      for (let index = 0; index < state.length; index++) {
        const old = before[index] ?? unknownValue,
          met = meetKinds(old, state[index] ?? unknownValue);
        if (met !== old) {
          before[index] = met;
          changed = true;
        }
      }
    if (changed && !queued.has(target)) {
      queued.add(target);
      pending.push(target);
    }
  }
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined) throw "general loop worklist invariant";
    queued.delete(id);
    const block = fn.blocks[id],
      entry = stateOf(states, id);
    if (block === undefined || entry === undefined)
      throw "general loop block invariant";
    const state = entry.slice();
    clearFacts(facts);
    for (const op of block.instructions) {
      if (op === undefined) throw "general loop instruction invariant";
      visited++;
      applyInstruction(op, fn.slots, indices, state, facts);
    }
    const term = block.terminator;
    if (term.kind === "branch") {
      const outcome = branchOutcome(fn, loop, term, facts, indices, state);
      if (outcome.taken !== undefined) {
        flow(outcome.taken ? term.consequent : term.alternate, state);
        continue;
      }
      // The copy goes on only as a number; the other edge leaves it.
      if (outcome.tested !== undefined)
        for (const slot of slotsHolding(facts, outcome.tested)) {
          const index = indices[slot] ?? -1;
          if (index >= 0) state[index] = scalarNumber;
        }
      if (outcome.flag !== undefined) {
        const index = indices[outcome.flag] ?? -1;
        if (index >= 0) {
          state[index] = constantTrue;
          flow(term.consequent, state);
          state[index] = constantFalse;
          flow(term.alternate, state);
          continue;
        }
      }
      if (outcome.leaves !== true) flow(term.consequent, state);
      if (outcome.leaves !== false) flow(term.alternate, state);
      continue;
    }
    for (const target of blockSuccessors(block)) {
      if (target === undefined) throw "general loop successor invariant";
      flow(target, edgeState(term, target, indices, state));
    }
  }
  let improved = 0;
  for (const from of states.ids) {
    const block = fn.blocks[from];
    if (block === undefined) throw "general loop block invariant";
    const state = copyState(states, from);
    clearFacts(facts);
    for (const op of block.instructions) {
      if (op === undefined) throw "general loop instruction invariant";
      visited++;
      if (
        (op.kind === "general-is" || op.kind === "general-value") &&
        op.type === "number" &&
        facts.kinds.get(op.value) === scalarNumber
      )
        improved++;
      applyInstruction(op, fn.slots, indices, state, facts);
    }
    const term = block.terminator;
    if (term.kind === "branch") {
      const outcome = branchOutcome(fn, loop, term, facts, indices, state);
      if (outcome.leaves !== undefined && outcome.tested === undefined)
        improved++;
    }
  }
  return { states, latch, improved, visited };
}

interface BranchOutcome {
  /** The side a decided condition takes. */
  readonly taken?: boolean;
  /** The side that leaves the copy. */
  readonly leaves?: boolean;
  /** The value the condition tests to be a number, on the side staying. */
  readonly tested?: number;
  /** The boolean slot the condition is. */
  readonly flag?: number;
}
const undecided: BranchOutcome = {};

/** How the copy handles a branch. Besides failed number tests, the misses of
 * inline caches and of the guards on inlined code leave it: past them runs
 * an opaque call, whose result and effects are what the copy goes without.
 * A miss that first probes another way (number elements, then general ones)
 * stays: only the last probe's miss, or the type test that rules out the
 * remaining inline cases, is bound to call.
 * Calls the program itself makes on every path stay. */
function branchOutcome(
  fn: FunctionIR,
  loop: NaturalLoop,
  term: Terminator & { readonly kind: "branch" },
  facts: BlockFacts,
  indices: Int32Array,
  state: Uint8Array,
): BranchOutcome {
  let condition = definitionOf(facts, term.condition),
    // The condition's value when the resolved operation yields true.
    positive = true;
  while (
    condition !== undefined &&
    condition.kind === "unary" &&
    condition.operator === "!"
  ) {
    condition = definitionOf(facts, condition.operand);
    positive = !positive;
  }
  if (condition === undefined) return undecided;
  switch (condition.kind) {
    case "constant":
      return { taken: (condition.value === true) === positive };
    case "load": {
      const kind = facts.kinds.get(condition.id) ?? unknownValue;
      if (kind === constantTrue) return { taken: positive };
      if (kind === constantFalse) return { taken: !positive };
      return positive &&
        facts.contents.get(condition.slot) === condition.id &&
        fn.slots[condition.slot] === "boolean"
        ? { flag: condition.slot }
        : undecided;
    }
    case "general-is": {
      const kind = facts.kinds.get(condition.value) ?? unknownValue,
        result = decidedTest(kind, condition.type);
      if (result !== undefined) return { taken: result === positive };
      if (condition.type === "number")
        return { tested: condition.value, leaves: !positive };
      const accepted = fallback(fn, loop, term, true, indices, state);
      return accepted.leaves === undefined
        ? fallback(fn, loop, term, false, indices, state)
        : accepted;
    }
    case "property-store":
    case "element-store":
    case "general-element-store":
      return fallback(fn, loop, term, !positive, indices, state);
    case "general-equal":
      // Compared with a reference the compiler holds: an inlined callee.
      return wrapsReference(facts, condition.left) ||
        wrapsReference(facts, condition.right)
        ? fallback(fn, loop, term, !positive, indices, state)
        : undecided;
    case "binary": {
      if (condition.operator === "===" || condition.operator === "!==") {
        const left = definitionOf(facts, condition.left),
          right = definitionOf(facts, condition.right),
          value =
            left?.kind === "reference-none"
              ? right
              : right?.kind === "reference-none"
                ? left
                : undefined;
        if (value?.kind === "global-cell" || value?.kind === "load")
          return fallback(
            fn,
            loop,
            term,
            (condition.operator === "===") === positive,
            indices,
            state,
          );
      }
      // The last of an operation's inline cases, such as an index past a
      // string's end.
      return rejects(fn, loop, term, true, indices, state)
        ? { leaves: true }
        : rejects(fn, loop, term, false, indices, state)
          ? { leaves: false }
          : undecided;
    }
  }
  return undecided;
}
function wrapsReference(facts: BlockFacts, value: number): boolean {
  const wrap = definitionOf(facts, value);
  return (
    wrap?.kind === "general-wrap" &&
    definitionOf(facts, wrap.value)?.kind === "reference-value"
  );
}
/** Leaves on `side` when only that side is bound to make a call. */
function fallback(
  fn: FunctionIR,
  loop: NaturalLoop,
  term: Terminator & { readonly kind: "branch" },
  side: boolean,
  indices: Int32Array,
  state: Uint8Array,
): BranchOutcome {
  const miss = side ? term.consequent : term.alternate,
    hit = side ? term.alternate : term.consequent;
  return reachesCall(fn, loop, miss, hit, indices, state) &&
    !startsCall(fn, hit)
    ? { leaves: side }
    : undecided;
}
function calls(block: Block): boolean {
  for (const op of block.instructions)
    if (
      op !== undefined &&
      (op.kind === "call" ||
        op.kind === "call-indirect" ||
        op.kind === "script-entry")
    )
      return true;
  return false;
}
/** Whether `side` alone runs into the runtime without probing further: calls
 * the program makes load, and enter, their callee through inline caches. */
function rejects(
  fn: FunctionIR,
  loop: NaturalLoop,
  term: Terminator & { readonly kind: "branch" },
  side: boolean,
  indices: Int32Array,
  state: Uint8Array,
): boolean {
  const miss = side ? term.consequent : term.alternate,
    hit = side ? term.alternate : term.consequent;
  return reachesCall(fn, loop, miss, hit, indices, state, true);
}
function probes(block: Block): boolean {
  for (const op of block.instructions)
    switch (op?.kind) {
      case "property-load":
      case "property-store":
      case "element-load":
      case "element-store":
      case "general-element-load":
      case "general-element-store":
      case "global-cell":
      case "script-entry":
      case "call-indirect":
        return true;
    }
  return false;
}
function startsCall(fn: FunctionIR, target: number): boolean {
  let id = target;
  for (let hop = 0; hop < 3; hop++) {
    const block = fn.blocks[id];
    if (block === undefined) return false;
    if (calls(block)) return true;
    const term = block.terminator;
    if (term.kind !== "jump") return false;
    id = term.target;
  }
  return false;
}
/** Most blocks between a failed guard and the calls it falls back to: calls
 * dispatch over the native signatures inline. */
const maxFallbackBlocks = 96;
/** Whether every path from `miss` calls, traps or throws before it joins
 * `hit`, ends the iteration or leaves the loop. Completion flags the guard's
 * block knows (`state`) decide their branches. */
function reachesCall(
  fn: FunctionIR,
  loop: NaturalLoop,
  miss: number,
  hit: number,
  indices: Int32Array,
  state: Uint8Array,
  /** Whether an inline probe on the way fails the test. */
  directly: boolean = false,
): boolean {
  const seen = new Set<number>(),
    // Flags the walked blocks store: their constant, or unknownValue.
    stored = new Map<number, number>(),
    // Edges a flag's first value ruled out, by slot: another path may arrive
    // later with another value.
    skipped = new Map<number, number[]>(),
    pending: number[] = [miss];
  let called = false;
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined) throw "general loop worklist invariant";
    if (seen.has(id)) continue;
    seen.add(id);
    const block = fn.blocks[id];
    if (
      block === undefined ||
      id === hit ||
      id === loop.header ||
      seen.size > maxFallbackBlocks
    )
      return false;
    const term = block.terminator;
    if (term.kind === "return" || (directly && probes(block))) return false;
    if (calls(block)) {
      called = true;
      continue;
    }
    const successors = blockSuccessors(block);
    if (successors.length > 0 && !loop.body.has(id)) return false;
    if (term.kind === "branch" && block.instructions.length === 1) {
      const flag = block.instructions[0];
      if (flag?.kind === "load" && flag.id === term.condition) {
        const known = stored.get(flag.slot) ?? state[indices[flag.slot] ?? -1];
        if (known === constantTrue || known === constantFalse) {
          const taken = known === constantTrue;
          pending.push(taken ? term.consequent : term.alternate);
          const other = taken ? term.alternate : term.consequent,
            edges = skipped.get(flag.slot);
          if (edges === undefined) skipped.set(flag.slot, [other]);
          else edges.push(other);
          continue;
        }
      }
    }
    let constant = -1,
      constantKind: number = unknownValue,
      // The kind of the branch's condition when this block stored the flag.
      decided: number = unknownValue;
    const written = new Map<number, number>();
    for (const op of block.instructions) {
      if (op === undefined) throw "general loop instruction invariant";
      if (op.kind === "constant" && typeof op.value === "boolean") {
        constant = op.id;
        constantKind = op.value ? constantTrue : constantFalse;
      } else if (op.kind === "load") {
        if (term.kind === "branch" && op.id === term.condition)
          decided = written.get(op.slot) ?? unknownValue;
      } else if (op.kind === "store" && fn.slots[op.slot] === "boolean") {
        const kind = op.value === constant ? constantKind : unknownValue,
          before = stored.get(op.slot),
          edges = skipped.get(op.slot);
        written.set(op.slot, kind);
        if (edges !== undefined) {
          for (const edge of edges) pending.push(edge);
          skipped.delete(op.slot);
          stored.set(op.slot, unknownValue);
        } else
          stored.set(
            op.slot,
            before === undefined || before === kind ? kind : unknownValue,
          );
      }
    }
    if (
      term.kind === "branch" &&
      (decided === constantTrue || decided === constantFalse)
    ) {
      pending.push(decided === constantTrue ? term.consequent : term.alternate);
      continue;
    }
    for (const target of successors)
      if (target !== undefined) pending.push(target);
  }
  return called;
}

/** Kind of each tracked slot at every block, without speculation: only
 * stores of known values count, and everything is unknown on entry. */
function entryKinds(
  fn: FunctionIR,
  tracked: readonly number[],
  indices: Int32Array,
): { readonly kinds: Uint8Array; readonly visited: number } {
  const width = tracked.length,
    kinds = new Uint8Array(fn.blocks.length * width),
    state = new Uint8Array(width),
    facts = createBlockFacts(),
    pending: number[] = [fn.entry],
    queued = new Uint8Array(fn.blocks.length),
    reached = new Uint8Array(fn.blocks.length);
  let visited = 0;
  for (let index = 0; index < width; index++)
    kinds[fn.entry * width + index] = unknownValue;
  reached[fn.entry] = 1;
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined) throw "general loop worklist invariant";
    queued[id] = 0;
    const block = fn.blocks[id];
    if (block === undefined) throw "general loop block invariant";
    for (let index = 0; index < width; index++)
      state[index] = kinds[id * width + index] ?? unknownValue;
    clearFacts(facts);
    for (const op of block.instructions) {
      if (op === undefined) throw "general loop instruction invariant";
      visited++;
      applyInstruction(op, fn.slots, indices, state, facts);
    }
    const handler = block.exception?.target;
    for (const target of blockSuccessors(block)) {
      if (target === undefined) throw "general loop successor invariant";
      const incoming = edgeState(block.terminator, target, indices, state);
      let changed = reached[target] !== 1;
      reached[target] = 1;
      for (let index = 0; index < width; index++) {
        const at = target * width + index,
          old = kinds[at] ?? unvisited,
          met =
            target === handler
              ? unknownValue
              : meetKinds(old, incoming[index] ?? unknownValue);
        if (met !== old) {
          kinds[at] = met;
          changed = true;
        }
      }
      if (changed && queued[target] !== 1) {
        queued[target] = 1;
        pending.push(target);
      }
    }
  }
  return { kinds, visited };
}

/** Blocks of the copy every iteration passes: those whose removal leaves no
 * path from the header back to itself. */
function everyIteration(
  fn: FunctionIR,
  loop: NaturalLoop,
  reached: BlockStates,
  block: number,
): boolean {
  if (block === loop.header) return true;
  const seen = new Set<number>(),
    pending: number[] = [loop.header];
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined) throw "general loop worklist invariant";
    const source = fn.blocks[id];
    if (source === undefined) throw "general loop block invariant";
    for (const target of blockSuccessors(source)) {
      if (target === undefined) throw "general loop successor invariant";
      if (target === loop.header) return false;
      if (
        target === block ||
        !reached.positions.has(target) ||
        seen.has(target)
      )
        continue;
      seen.add(target);
      pending.push(target);
    }
  }
  return true;
}

/** Operations whose lowering joins a slow path. */
function speculative(op: Instruction): boolean {
  return (
    (op.kind === "general-is" && op.type === "number") ||
    op.kind === "property-load" ||
    op.kind === "property-store" ||
    op.kind === "global-cell"
  );
}

/** What analysis found for a loop, and the instructions it visited. */
interface PlannedLoop {
  readonly plan: LoopPlan | undefined;
  readonly visited: number;
}

/** Plans a further copy of `loop` for the iterations that begin with its
 * completion flags set, when those make none of the loop's calls. Such a flag
 * says that a value is still in slots of its own (a scalar-replaced object):
 * the calls clear it and every iteration after them takes the general path,
 * which keeps the loop's memory unknown even while the flag is set. */
function planFlags(
  fn: FunctionIR,
  loop: NaturalLoop,
  handlers: ReadonlySet<number>,
): PlannedLoop {
  let visited = 0,
    calling = false;
  const indices = new Int32Array(fn.slots.length).fill(-1),
    tracked: number[] = [],
    tested = new Set<number>();
  for (const id of loop.body) {
    if (id === undefined) throw "general loop body invariant";
    const block = fn.blocks[id];
    if (block === undefined) throw "general loop block invariant";
    if (
      block.exception !== undefined ||
      handlers.has(id) ||
      joinsTransfer(block.terminator)
    )
      return { plan: undefined, visited };
    if (calls(block)) calling = true;
    const term = block.terminator;
    for (const op of block.instructions) {
      if (op === undefined) throw "general loop instruction invariant";
      visited++;
      if (op.kind !== "load" && op.kind !== "store") continue;
      const type = fn.slots[op.slot];
      if (type !== "general" && type !== "boolean") continue;
      if (
        op.kind === "load" &&
        type === "boolean" &&
        term.kind === "branch" &&
        term.condition === op.id
      )
        tested.add(op.slot);
      if (indices[op.slot] !== -1) continue;
      indices[op.slot] = tracked.length;
      tracked.push(op.slot);
    }
  }
  if (!calling || tested.size === 0 || visited > maxLoopInstructions)
    return { plan: undefined, visited };
  const live = analyzeLiveSlotsPrecisely(fn, Number.MAX_SAFE_INTEGER, tracked);
  if (live === undefined) return { plan: undefined, visited };
  visited += live.work;
  const base = entryKinds(fn, tracked, indices),
    headerState = new Uint8Array(tracked.length);
  visited += base.visited;
  for (let index = 0; index < tracked.length; index++) {
    const kind =
      base.kinds[loop.header * tracked.length + index] ?? unknownValue;
    headerState[index] =
      kind === scalarNumber
        ? knownNumber
        : kind === scalarBoolean
          ? knownBoolean
          : kind;
  }
  // The flags the loop changes may do alone: assuming more enters the copy
  // less often.
  for (const written of [true, false]) {
    const assumed = headerState.slice(),
      flags: number[] = [];
    for (const slot of live.slots[loop.header] ?? []) {
      const index = indices[slot] ?? -1;
      if (index < 0 || !tested.has(slot)) continue;
      if (written && !loop.writes.has(slot)) continue;
      const kind = headerState[index];
      if (kind === constantTrue || kind === constantFalse) continue;
      assumed[index] = constantTrue;
      flags.push(index);
    }
    if (flags.length === 0) continue;
    const analysis = analyzeCopy(fn, loop, indices, assumed);
    visited += analysis.visited;
    if (!staysWithoutCalls(fn, flags, analysis)) continue;
    return {
      plan: {
        loop,
        tracked,
        indices,
        entry: [],
        flags,
        integers: new Map<number, string>(),
        bounds: new Map<number, IntegerBound>(),
        states: analysis.states,
      },
      visited,
    };
  }
  return { plan: undefined, visited };
}
/** Whether a copy goes round with its `flags` still set, and never calls. */
function staysWithoutCalls(
  fn: FunctionIR,
  flags: readonly number[],
  analysis: CopyAnalysis,
): boolean {
  for (const index of flags)
    if (analysis.latch[index] !== constantTrue) return false;
  for (const id of analysis.states.ids) {
    const block = fn.blocks[id];
    if (block === undefined) throw "general loop block invariant";
    if (calls(block)) return false;
  }
  return true;
}

function planLoop(
  fn: FunctionIR,
  loop: NaturalLoop,
  handlers: ReadonlySet<number>,
): PlannedLoop {
  let visited = 0,
    instructions = 0,
    tests = 0;
  const indices = new Int32Array(fn.slots.length).fill(-1),
    tracked: number[] = [];
  for (const id of loop.body) {
    if (id === undefined) throw "general loop body invariant";
    const block = fn.blocks[id];
    if (block === undefined) throw "general loop block invariant";
    if (
      block.exception !== undefined ||
      handlers.has(id) ||
      joinsTransfer(block.terminator)
    )
      return { plan: undefined, visited };
    for (const op of block.instructions) {
      if (op === undefined) throw "general loop instruction invariant";
      instructions++;
      if (speculative(op)) tests++;
      if (
        (op.kind === "load" || op.kind === "store") &&
        (fn.slots[op.slot] === "general" || fn.slots[op.slot] === "boolean") &&
        indices[op.slot] === -1
      ) {
        indices[op.slot] = tracked.length;
        tracked.push(op.slot);
      }
    }
  }
  visited += instructions;
  if (tests === 0 || instructions > maxLoopInstructions)
    return { plan: undefined, visited };
  const base = entryKinds(fn, tracked, indices);
  visited += base.visited;
  const live = analyzeLiveSlotsPrecisely(fn, Number.MAX_SAFE_INTEGER, tracked);
  if (live === undefined) return { plan: undefined, visited };
  visited += live.work;
  const liveHeader = new Set<number>(live.slots[loop.header] ?? []);
  // Values entering the loop other than around it.
  const outside = new Uint8Array(tracked.length);
  {
    const facts = createBlockFacts(),
      state = new Uint8Array(tracked.length);
    for (const block of fn.blocks) {
      if (block === undefined) throw "general loop block invariant";
      if (
        loop.body.has(block.id) ||
        !blockSuccessors(block).includes(loop.header)
      )
        continue;
      for (let index = 0; index < tracked.length; index++)
        state[index] =
          base.kinds[block.id * tracked.length + index] ?? unknownValue;
      clearFacts(facts);
      for (const op of block.instructions) {
        if (op === undefined) throw "general loop instruction invariant";
        applyInstruction(op, fn.slots, indices, state, facts);
      }
      const entering = edgeState(block.terminator, loop.header, indices, state);
      for (let index = 0; index < tracked.length; index++)
        outside[index] = meetKinds(
          outside[index] ?? unvisited,
          entering[index] ?? unknownValue,
        );
    }
  }
  // Optimistically, every live slot that may enter as a number does.
  const headerState = new Uint8Array(tracked.length),
    candidates = new Uint8Array(tracked.length);
  for (let index = 0; index < tracked.length; index++) {
    const slot = tracked[index];
    if (slot === undefined) throw "general loop slot invariant";
    const kind = outside[index] ?? unknownValue,
      around = base.kinds[loop.header * tracked.length + index] ?? unknownValue;
    const possible =
      kind === unknownValue ||
      kind === knownAbsent ||
      kind === scalarNumber ||
      kind === knownNumber;
    if (fn.slots[slot] === "general" && liveHeader.has(slot) && possible) {
      candidates[index] = 1;
      headerState[index] = scalarNumber;
    } else
      headerState[index] =
        around === scalarNumber
          ? knownNumber
          : around === scalarBoolean
            ? knownBoolean
            : around;
  }
  let analysis = analyzeCopy(fn, loop, indices, headerState);
  visited += analysis.visited;
  for (;;) {
    // Slots tested as numbers in every iteration, or stored as numbers.
    const wanted = new Uint8Array(tracked.length),
      facts = createBlockFacts(),
      passed = new Map<number, boolean>();
    const passes = (block: number): boolean => {
      let result = passed.get(block);
      if (result === undefined) {
        result = everyIteration(fn, loop, analysis.states, block);
        passed.set(block, result);
      }
      return result;
    };
    for (const from of analysis.states.ids) {
      const block = fn.blocks[from];
      if (block === undefined) throw "general loop block invariant";
      const state = copyState(analysis.states, from);
      clearFacts(facts);
      for (const op of block.instructions) {
        if (op === undefined) throw "general loop instruction invariant";
        if (
          (op.kind === "general-is" || op.kind === "general-value") &&
          op.type === "number"
        )
          for (const slot of slotsHolding(facts, op.value)) {
            const index = indices[slot] ?? -1;
            if (index < 0 || wanted[index] === 1 || candidates[index] !== 1)
              continue;
            if (loop.writes.has(slot) || passes(block.id)) wanted[index] = 1;
          }
        applyInstruction(op, fn.slots, indices, state, facts);
      }
    }
    let changed = false;
    for (let index = 0; index < tracked.length; index++) {
      if (candidates[index] !== 1) continue;
      const around = analysis.latch[index] ?? unvisited;
      if (
        wanted[index] === 1 &&
        (around === scalarNumber || around === unvisited)
      )
        continue;
      candidates[index] = 0;
      headerState[index] = unknownValue;
      changed = true;
    }
    if (!changed) break;
    analysis = analyzeCopy(fn, loop, indices, headerState);
    visited += analysis.visited;
  }
  const entry: number[] = [];
  for (let index = 0; index < tracked.length; index++)
    if (candidates[index] === 1) entry.push(index);
  if (analysis.improved === 0) return { plan: undefined, visited };
  const states = analysis.states,
    integers = integerEntries(fn, loop, indices, states, entry, liveHeader);
  return {
    plan: {
      loop,
      tracked,
      indices,
      entry,
      flags: [],
      integers: integers.integers,
      bounds: integers.bounds,
      states,
    },
    visited,
  };
}

/** Signedness of the 32-bit integers a value may be, as a set of bits. */
const neverInteger = -1,
  anyInteger = 0,
  signedInteger = 1,
  unsignedInteger = 2;
/** Largest constant step of an integer counter. */
const maxCounterStep = 65536;

/** The `entry` indices every iteration that writes them leaves an integer,
 * the conversion that keeps such an integer, and the comparisons bounding
 * them. A slot then starts as an integer or not at all, so interval analysis
 * can prove it always is one and codegen can keep it in an integer register.
 * Counters count as integers: their bounds let that analysis show that they
 * stay in range. */
function integerEntries(
  fn: FunctionIR,
  loop: NaturalLoop,
  indices: Int32Array,
  states: BlockStates,
  entry: readonly number[],
  liveHeader: ReadonlySet<number>,
): IntegerEntries {
  const integers = new Map<number, string>(),
    bounds = new Map<number, IntegerBound>(),
    // Optimistic: a slot the loop writes is an integer until a store says not.
    signs = new Int8Array(fn.slots.length);
  // The loop may read the value a live slot had before it. Only the entry
  // guard makes that an integer, and only in entry slots the loop writes.
  for (const slot of liveHeader) signs[slot] = neverInteger;
  let wanted = false;
  for (const slot of loop.writes) {
    const index = indices[slot] ?? -1;
    if (index < 0 || !entry.includes(index)) continue;
    signs[slot] = anyInteger;
    wanted = true;
  }
  if (!wanted) return { integers, bounds };
  const facts = createBlockFacts();
  /** The signedness of number or general `value`, or neverInteger. Values
   * known not to be numbers do not count: a comparison reads its operands as
   * numbers, so only stores of numbers reach it. */
  function signOf(value: number): number {
    const op = definitionOf(facts, value);
    if (op === undefined) return neverInteger;
    switch (op.kind) {
      case "load":
        return (indices[op.slot] ?? -1) < 0
          ? neverInteger
          : (signs[op.slot] ?? neverInteger);
      case "general-wrap":
        return signOf(op.value);
      case "general-value":
        return op.type === "number" ? signOf(op.value) : neverInteger;
      case "constant": {
        const constant = op.value;
        if (typeof constant === "boolean") return anyInteger;
        if (constant === 0 && 1 / constant < 0) return neverInteger;
        if ((constant | 0) === constant)
          return constant < 0 ? signedInteger : anyInteger;
        return constant >>> 0 === constant ? unsignedInteger : neverInteger;
      }
      case "general-none":
      case "general-null":
      case "string-literal":
        return anyInteger;
      case "unary":
        return op.operator === "~" ? signedInteger : neverInteger;
      case "binary":
        switch (op.operator) {
          case "|":
          case "&":
          case "^":
          case "<<":
          case ">>":
          case "imul":
            return signedInteger;
          case ">>>":
            return unsignedInteger;
          case "+":
          case "-": {
            const step = definitionOf(facts, op.right);
            if (step === undefined || step.kind !== "constant")
              return neverInteger;
            const amount = step.value;
            return typeof amount === "number" &&
              Number.isInteger(amount) &&
              Math.abs(amount) <= maxCounterStep
              ? signOf(op.left)
              : neverInteger;
          }
        }
    }
    return neverInteger;
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const from of states.ids) {
      const block = fn.blocks[from];
      if (block === undefined) throw "general loop block invariant";
      clearFacts(facts);
      for (const op of block.instructions) {
        if (op === undefined) throw "general loop instruction invariant";
        const id = instructionResult(op);
        if (id !== undefined) facts.definitions.set(id, op);
        if (op.kind !== "store" || (indices[op.slot] ?? -1) < 0) continue;
        const before = signs[op.slot] ?? neverInteger;
        if (before === neverInteger) continue;
        const sign = signOf(op.value),
          met = sign === neverInteger ? sign : before | sign;
        if (met === before) continue;
        signs[op.slot] = met;
        changed = true;
      }
      const term = block.terminator;
      if (
        (term.kind === "record" ||
          term.kind === "record-cell" ||
          term.kind === "cell") &&
        term.operation === "read" &&
        signs[term.slot] !== neverInteger
      ) {
        signs[term.slot] = neverInteger;
        changed = true;
      }
    }
  }
  for (const slot of loop.writes) {
    const index = indices[slot] ?? -1,
      sign = signs[slot] ?? neverInteger;
    if (index >= 0 && sign !== neverInteger && entry.includes(index))
      integers.set(index, sign === unsignedInteger ? ">>>" : "|");
  }
  /** The tracked index of the invariant entry slot number `value` is. */
  function invariant(value: number): number {
    const op = definitionOf(facts, value);
    if (op === undefined || op.kind !== "general-value") return -1;
    if (op.type !== "number") return -1;
    const source = definitionOf(facts, op.value);
    if (source === undefined || source.kind !== "load") return -1;
    if (loop.writes.has(source.slot)) return -1;
    const index = indices[source.slot] ?? -1;
    return entry.includes(index) ? index : -1;
  }
  for (const from of states.ids) {
    clearFacts(facts);
    for (const op of fn.blocks[from]?.instructions ?? []) {
      if (op === undefined) throw "general loop instruction invariant";
      const id = instructionResult(op);
      if (id !== undefined) facts.definitions.set(id, op);
      if (op.kind !== "binary") continue;
      const less = op.operator === "<" || op.operator === "<=";
      if (!less && op.operator !== ">" && op.operator !== ">=") continue;
      const strict = op.operator === "<" || op.operator === ">",
        right = invariant(op.right),
        left = right < 0 ? invariant(op.left) : -1,
        index = right < 0 ? left : right;
      if (index < 0 || signOf(right < 0 ? op.right : op.left) === neverInteger)
        continue;
      // An upper bound rounds up when strict; a lower one rounds down.
      bounds.set(op.id, {
        index,
        side: right < 0 ? "left" : "right",
        rounding: (less === right >= 0) === strict ? "ceil" : "floor",
      });
    }
  }
  return { integers, bounds };
}

function maxValue(fn: FunctionIR): number {
  let next = 0;
  for (const block of fn.blocks) {
    if (block === undefined) throw "general loop block invariant";
    for (const op of block.instructions) {
      if (op === undefined) throw "general loop instruction invariant";
      const id = instructionResult(op);
      if (id !== undefined && id >= next) next = id + 1;
    }
  }
  return next;
}

/** Builds the specialized copy of `plan.loop` beside the original. */
function specializeLoop(
  fn: FunctionIR,
  plan: LoopPlan,
): { readonly fn: FunctionIR; readonly header: number } {
  const { loop, tracked, indices, states } = plan;
  const blocks: Block[] = fn.blocks.slice(),
    slots: ScalarType[] = fn.slots.slice();
  const firstValue = maxValue(fn);
  let nextValue = firstValue;
  const numberSlots = new Int32Array(tracked.length).fill(-1),
    booleanSlots = new Int32Array(tracked.length).fill(-1);
  function scalarSlot(index: number, kind: number): number {
    const table = kind === scalarNumber ? numberSlots : booleanSlots;
    let slot = table[index] ?? -1;
    if (slot < 0) {
      slot = slots.length;
      slots.push(kind === scalarNumber ? "number" : "boolean");
      table[index] = slot;
    }
    return slot;
  }
  /** The slot holding a bound rounded for the copy's integer comparisons. */
  const boundSlots = new Map<string, number>();
  function boundSlot(bound: IntegerBound): number {
    const key = bound.rounding + String(bound.index);
    let slot = boundSlots.get(key);
    if (slot === undefined) {
      slot = slots.length;
      slots.push("number");
      boundSlots.set(key, slot);
    }
    return slot;
  }
  const live = analyzeLiveSlotsPrecisely(fn, Number.MAX_SAFE_INTEGER, tracked);
  if (live === undefined) throw "general loop liveness invariant";
  const headerBlock = fn.blocks[loop.header];
  if (headerBlock === undefined) throw "general loop header invariant";
  const start = headerBlock.terminator.start,
    end = headerBlock.terminator.end;
  const copies = new Map<number, number>();
  for (const from of states.ids) {
    copies.set(from, blocks.length);
    blocks.push({
      id: blocks.length,
      instructions: [],
      terminator: { kind: "trap", start, end },
    });
  }
  const copyOf = (id: number): number => {
    const copy = copies.get(id);
    if (copy === undefined) throw "general loop copy invariant";
    return copy;
  };
  /** Stores the general form of `index` from its scalar slot. */
  function rebox(output: Instruction[], index: number, kind: number): void {
    const slot = tracked[index];
    if (slot === undefined) throw "general loop slot invariant";
    const scalar = nextValue++,
      general = nextValue++;
    output.push({
      kind: "load",
      id: scalar,
      slot: scalarSlot(index, kind),
      start,
      end,
    });
    output.push({
      kind: "general-wrap",
      id: general,
      value: scalar,
      start,
      end,
    });
    output.push({ kind: "store", slot, value: general, start, end });
  }
  /** The block an edge of the copy enters: its target, through a block that
   * reboxes the live slots the target reads in general form. */
  function route(target: number, state: Uint8Array): number {
    const inside = loop.body.has(target) && states.positions.has(target),
      expected = stateOf(states, target),
      output: Instruction[] = [];
    const liveSlots = live?.slots[target] ?? [];
    for (const slot of liveSlots) {
      if (slot === undefined) throw "general loop slot invariant";
      const index = indices[slot] ?? -1;
      if (index < 0) continue;
      const kind = state[index] ?? unknownValue;
      if (!isScalar(kind)) continue;
      if (inside && expected?.[index] === kind) continue;
      rebox(output, index, kind);
    }
    const destination = inside ? copyOf(target) : target;
    if (output.length === 0) return destination;
    const id = blocks.length;
    blocks.push({
      id,
      instructions: output,
      terminator: { kind: "jump", target: destination, start, end },
    });
    return id;
  }
  // IDs can be sparse: each block clears only the entries it set.
  const substitution = new Uint32Array(firstValue),
    substituted: number[] = [],
    facts = createBlockFacts();
  function rename(from: number, to: number): void {
    substitution[from] = to + 1;
    substituted.push(from);
  }
  for (const from of states.ids) {
    const original = fn.blocks[from];
    if (original === undefined) throw "general loop block invariant";
    const state = copyState(states, from),
      output: Instruction[] = [],
      // The scalar behind each general value of a known scalar.
      scalars = new Map<number, number>();
    clearFacts(facts);
    for (const id of substituted) if (id !== undefined) substitution[id] = 0;
    substituted.length = 0;
    const renamed = (id: number): number => {
      const value = substitution[id] ?? 0;
      return value === 0 ? id : value - 1;
    };
    for (const op of original.instructions) {
      if (op === undefined) throw "general loop instruction invariant";
      const before =
        op.kind === "load" && (indices[op.slot] ?? -1) >= 0
          ? (state[indices[op.slot] ?? -1] ?? unknownValue)
          : unknownValue;
      if (
        op.kind === "general-value" &&
        (op.type === "number" || op.type === "boolean")
      ) {
        const scalar = scalars.get(op.value),
          kind = facts.kinds.get(op.value) ?? unknownValue;
        if (scalar !== undefined && decidedTest(kind, op.type) === true) {
          rename(op.id, scalar);
          applyInstruction(op, fn.slots, indices, state, facts);
          continue;
        }
      }
      if (op.kind === "general-is") {
        const taken = decidedTest(
          facts.kinds.get(op.value) ?? unknownValue,
          op.type,
        );
        if (taken !== undefined) {
          const id = nextValue++;
          output.push({
            kind: "constant",
            id,
            value: taken,
            start: op.start,
            end: op.end,
            ...(op.inline === undefined ? {} : { inline: op.inline }),
          });
          rename(op.id, id);
          applyInstruction(op, fn.slots, indices, state, facts);
          continue;
        }
      }
      if (op.kind === "load" && isScalar(before)) {
        const scalar = nextValue++,
          general = nextValue++;
        output.push({
          ...op,
          id: scalar,
          slot: scalarSlot(indices[op.slot] ?? -1, before),
        });
        output.push({
          kind: "general-wrap",
          id: general,
          value: scalar,
          start: op.start,
          end: op.end,
        });
        scalars.set(op.id, scalar);
        rename(op.id, general);
        applyInstruction(op, fn.slots, indices, state, facts);
        continue;
      }
      applyInstruction(op, fn.slots, indices, state, facts);
      if (op.kind === "store" && (indices[op.slot] ?? -1) >= 0) {
        const index = indices[op.slot] ?? -1,
          kind = state[index] ?? unknownValue;
        if (isScalar(kind)) {
          let scalar = scalars.get(op.value);
          if (scalar === undefined) {
            // Known by category only: its general form holds the payload.
            scalar = nextValue++;
            output.push({
              kind: "general-value",
              id: scalar,
              value: renamed(op.value),
              type: kind === scalarNumber ? "number" : "boolean",
              start: op.start,
              end: op.end,
            });
            scalars.set(op.value, scalar);
          }
          output.push({ ...op, slot: scalarSlot(index, kind), value: scalar });
          continue;
        }
      }
      let copied = substituteInstructionValues(op, substitution);
      const bound = plan.bounds.get(instructionResult(op) ?? -1);
      if (bound !== undefined && copied.kind === "binary") {
        const id = nextValue++;
        output.push({
          kind: "load",
          id,
          slot: boundSlot(bound),
          start: op.start,
          end: op.end,
        });
        copied =
          bound.side === "left"
            ? { ...copied, left: id }
            : { ...copied, right: id };
      }
      const result = instructionResult(op);
      if (result !== undefined) {
        const id = nextValue++;
        rename(result, id);
        copied = renumberInstructionResult(copied, id);
        if (op.kind === "general-wrap") {
          const kind = facts.kinds.get(op.id) ?? unknownValue;
          if (kind === knownNumber || kind === knownBoolean)
            scalars.set(op.id, renamed(op.value));
        }
      }
      output.push(copied);
    }
    const term = original.terminator,
      renamedTerm = substituteTerminatorValues(term, substitution);
    const source = transferSource(term);
    if (source !== undefined) {
      const index = indices[source] ?? -1,
        kind = index < 0 ? unknownValue : (state[index] ?? unknownValue);
      if (isScalar(kind)) rebox(output, index, kind);
    }
    let rewritten: Terminator | undefined;
    if (term.kind === "branch") {
      const outcome = branchOutcome(fn, loop, term, facts, indices, state);
      if (outcome.taken !== undefined)
        rewritten = {
          kind: "jump",
          target: route(
            outcome.taken ? term.consequent : term.alternate,
            state,
          ),
          start: term.start,
          end: term.end,
        };
      else if (outcome.leaves !== undefined) {
        // Leaving keeps the slots as they are; the original loop's back
        // edge tries to enter the copy again.
        const left = routeOut(
          outcome.leaves ? term.consequent : term.alternate,
          state,
        );
        const holding =
          outcome.tested === undefined
            ? []
            : slotsHolding(facts, outcome.tested);
        if (outcome.tested !== undefined && holding.length > 0) {
          // Read ahead of the test: meaningful only where it succeeds.
          const number = nextValue++;
          output.push({
            kind: "general-value",
            id: number,
            value: renamed(outcome.tested),
            type: "number",
            unchecked: true,
            start: term.start,
            end: term.end,
          });
          for (const slot of holding) {
            const index = indices[slot] ?? -1;
            if (index < 0) continue;
            output.push({
              kind: "store",
              slot: scalarSlot(index, scalarNumber),
              value: number,
              start: term.start,
              end: term.end,
            });
            state[index] = scalarNumber;
          }
        }
        const stays = route(
          outcome.leaves ? term.alternate : term.consequent,
          state,
        );
        rewritten = {
          kind: "branch",
          condition: renamed(term.condition),
          consequent: outcome.leaves ? left : stays,
          alternate: outcome.leaves ? stays : left,
          start: term.start,
          end: term.end,
        };
      }
    }
    const id = copyOf(from);
    blocks[id] = {
      id,
      instructions: output,
      terminator:
        rewritten ??
        retargetTerminator(renamedTerm, (target) =>
          route(target, edgeState(term, target, indices, state)),
        ),
    };
  }
  /** As route, for an edge that leaves the copy even within the loop. */
  function routeOut(target: number, state: Uint8Array): number {
    const output: Instruction[] = [];
    for (const slot of live?.slots[target] ?? []) {
      if (slot === undefined) throw "general loop slot invariant";
      const index = indices[slot] ?? -1;
      if (index < 0) continue;
      const kind = state[index] ?? unknownValue;
      if (isScalar(kind)) rebox(output, index, kind);
    }
    if (output.length === 0) return target;
    const id = blocks.length;
    blocks.push({
      id,
      instructions: output,
      terminator: { kind: "jump", target, start, end },
    });
    return id;
  }
  // The guard: enter the copy when every entry slot holds a number (of the
  // kind the copy keeps there), otherwise the original loop, whose back
  // edges return here.
  function constant(output: Instruction[], value: number): number {
    const id = nextValue++;
    output.push({ kind: "constant", id, value, start, end });
    return id;
  }
  function binary(
    output: Instruction[],
    operator: string,
    left: number,
    right: number,
  ): number {
    const id = nextValue++;
    output.push({ kind: "binary", id, operator, left, right, start, end });
    return id;
  }
  function unary(
    output: Instruction[],
    operator: string,
    operand: number,
  ): number {
    const id = nextValue++;
    output.push({ kind: "unary", id, operator, operand, start, end });
    return id;
  }
  /** Reads the number in general `slot`, known or tested to hold one. */
  function unboxed(output: Instruction[], slot: number): number {
    const general = nextValue++,
      number = nextValue++;
    output.push({ kind: "load", id: general, slot, start, end });
    output.push({
      kind: "general-value",
      id: number,
      value: general,
      type: "number",
      unchecked: true,
      start,
      end,
    });
    return number;
  }
  const unbox: Instruction[] = [];
  for (const index of plan.entry) {
    const slot = tracked[index];
    if (slot === undefined) throw "general loop slot invariant";
    const number = unboxed(unbox, slot),
      conversion = plan.integers.get(index),
      value =
        conversion === undefined
          ? number
          : binary(unbox, conversion, number, constant(unbox, 0));
    unbox.push({
      kind: "store",
      slot: scalarSlot(index, scalarNumber),
      value,
      start,
      end,
    });
  }
  const rounded = new Set<string>();
  for (const [_id, bound] of plan.bounds) {
    const key = bound.rounding + String(bound.index),
      slot = tracked[bound.index];
    if (slot === undefined) throw "general loop slot invariant";
    if (rounded.has(key)) continue;
    rounded.add(key);
    let limit = unboxed(unbox, slot);
    if (bound.rounding === "floor") {
      // floor(b) is -ceil(-b).
      limit = unary(unbox, "-", limit);
      limit = unary(unbox, "ceil", limit);
      limit = unary(unbox, "-", limit);
    } else limit = unary(unbox, "ceil", limit);
    const value = binary(unbox, "|", limit, constant(unbox, 0));
    unbox.push({ kind: "store", slot: boundSlot(bound), value, start, end });
  }
  let guard = blocks.length;
  blocks.push({
    id: guard,
    instructions: unbox,
    terminator: { kind: "jump", target: copyOf(loop.header), start, end },
  });
  /** Puts a block before `guard` that goes on to it only if `test` holds. */
  function enterOnlyIf(instructions: Instruction[], test: number): void {
    const id = blocks.length;
    blocks.push({
      id,
      instructions,
      terminator: {
        kind: "branch",
        condition: test,
        consequent: guard,
        alternate: loop.header,
        start,
        end,
      },
    });
    guard = id;
  }
  const bounding = new Set<number>();
  for (const [_id, bound] of plan.bounds) bounding.add(bound.index);
  for (let at = plan.entry.length - 1; at >= 0; at--) {
    const index = plan.entry[at] ?? -1,
      slot = tracked[index];
    if (slot === undefined) throw "general loop slot invariant";
    const conversion = plan.integers.get(index);
    if (conversion !== undefined) {
      // The conversion must keep the number, and it would lose -0's sign.
      const signed: Instruction[] = [],
        zero = unboxed(signed, slot),
        reciprocal = binary(signed, "/", constant(signed, 1), zero);
      enterOnlyIf(
        signed,
        binary(signed, "!==", reciprocal, constant(signed, -Infinity)),
      );
      const kept: Instruction[] = [],
        number = unboxed(kept, slot),
        converted = binary(kept, conversion, number, constant(kept, 0));
      enterOnlyIf(kept, binary(kept, "===", converted, number));
    }
    if (bounding.has(index)) {
      // Rounding an int32 range bound stays in range; NaN fails both tests.
      const above: Instruction[] = [],
        upper = unboxed(above, slot);
      enterOnlyIf(
        above,
        binary(above, "<=", upper, constant(above, 2147483647)),
      );
      const below: Instruction[] = [],
        lower = unboxed(below, slot);
      enterOnlyIf(
        below,
        binary(below, ">=", lower, constant(below, -2147483648)),
      );
    }
    const tested: Instruction[] = [],
      tagged = nextValue++,
      test = nextValue++;
    tested.push({ kind: "load", id: tagged, slot, start, end });
    tested.push({
      kind: "general-is",
      id: test,
      value: tagged,
      type: "number",
      start,
      end,
    });
    enterOnlyIf(tested, test);
  }
  for (const index of plan.flags) {
    const slot = tracked[index];
    if (slot === undefined) throw "general loop slot invariant";
    const flag = nextValue++;
    enterOnlyIf([{ kind: "load", id: flag, slot, start, end }], flag);
  }
  // Entries of the original loop and its back edges go through the guard.
  for (let id = 0; id < fn.blocks.length; id++) {
    const block = blocks[id];
    if (block === undefined) throw "general loop block invariant";
    if (!blockSuccessors(block).includes(loop.header)) continue;
    blocks[id] = {
      ...block,
      terminator: retargetTerminator(block.terminator, (target) =>
        target === loop.header ? guard : target,
      ),
    };
  }
  return {
    fn: { ...fn, slots, blocks: detachUnreachable(fn.entry, blocks) },
    header: copyOf(loop.header),
  };
}

/** Empties unreachable blocks (an original loop no path leaves for), so the
 * next loop's analyses see no edges from them. IDs stay as they are. */
function detachUnreachable(entry: number, blocks: Block[]): Block[] {
  const live = new Uint8Array(blocks.length),
    pending: number[] = [entry];
  live[entry] = 1;
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined) throw "general loop worklist invariant";
    const block = blocks[id];
    if (block === undefined) throw "general loop block invariant";
    for (const target of blockSuccessors(block)) {
      if (target === undefined) throw "general loop successor invariant";
      if (live[target] === 1) continue;
      live[target] = 1;
      pending.push(target);
    }
  }
  for (let id = 0; id < blocks.length; id++) {
    const block = blocks[id];
    if (block === undefined) throw "general loop block invariant";
    if (live[id] === 0)
      blocks[id] = {
        id,
        instructions: [],
        terminator: {
          kind: "trap",
          start: block.terminator.start,
          end: block.terminator.end,
        },
      };
  }
  return blocks;
}

/**
 * Gives loops over general values a copy specialized to numbers.
 *
 * Lowered JavaScript arithmetic tests both operands' tags and joins its
 * number path with a slow path whose result can be anything, so past the
 * join nothing is known and every later operation tests again, boxes again
 * and keeps the slow path's effects in the loop. In the copy, a general slot
 * holding a proven number (or boolean) lives in a scalar slot of its own, a
 * number test of an unknown value continues only on success, and failure
 * leaves the copy for the same point of the original loop. Slots are the
 * only state blocks share, so leaving needs no more than storing the general
 * form of the live unboxed slots.
 *
 * The copy is entered through a guard testing the slots it assumes to be
 * numbers around the loop. The original loop's back edges pass the guard
 * too: an iteration that left the copy (a cold inline cache, one odd value)
 * returns to it at the next.
 *
 * A copy that still calls, only where a completion flag is clear, gets a copy
 * of its own for the iterations that begin with the flag set (`planFlags`).
 *
 * Loops are specialized innermost first. An enclosing loop's copy proves the
 * inner guard's tests, so it holds the inner copy alone and leaves into the
 * enclosing original, which still enters the inner copy: each nesting level
 * adds one copy, not a multiple. Verified IR with dense block IDs, before
 * record reads are proven (leaving a copy joins the original's paths).
 */
export function specializeGeneralLoops(
  fn: FunctionIR,
  budget: number,
  remarks?: RemarkSink,
): GeneralLoopSpecialization | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  if (
    fn.import === true ||
    fn.blocks.length === 0 ||
    !fn.slots.includes("general")
  )
    return { fn, visited: 0, specialized: 0 };
  let visited = 0,
    tests = false;
  const handlers = new Set<number>();
  for (let id = 0; id < fn.blocks.length; id++) {
    const block = fn.blocks[id];
    if (block === undefined) throw "general loop block invariant";
    if (block.id !== id) return { fn, visited, specialized: 0 };
    if (block.exception !== undefined) handlers.add(block.exception.target);
    for (const op of block.instructions) {
      if (op === undefined) throw "general loop instruction invariant";
      visited++;
      if (speculative(op)) tests = true;
    }
  }
  if (visited > budget) return undefined;
  if (!tests) return { fn, visited, specialized: 0 };
  let forest = naturalLoops(fn, Math.max(1, budget - visited));
  if (forest === undefined) return undefined;
  visited += forest.visited;
  if (forest.loops.length === 0) return { fn, visited, specialized: 0 };
  // A guard whose result is stored and joined before it is tested
  // (`cached !== null && callee === cached`) does not show which edge misses.
  const threaded = threadBranches(fn, Math.max(1, budget - visited));
  if (threaded === undefined) return undefined;
  visited += threaded.visited;
  if (threaded.rewritten > 0) {
    forest = naturalLoops(threaded.fn, Math.max(1, budget - visited));
    if (forest === undefined) return undefined;
    visited += forest.visited;
    handlers.clear();
    for (const block of threaded.fn.blocks) {
      const handler = block?.exception;
      if (handler !== undefined) handlers.add(handler.target);
    }
  }
  // Innermost first; specializing keeps original block IDs, so headers
  // still identify the loops of the rewritten function.
  const headers: number[] = [],
    sizes: number[] = [];
  for (const loop of forest.loops) {
    if (loop === undefined) throw "general loop invariant";
    let at = headers.length;
    while (at > 0 && (sizes[at - 1] ?? 0) > loop.body.size) at--;
    headers.splice(at, 0, loop.header);
    sizes.splice(at, 0, loop.body.size);
  }
  let current = threaded.fn,
    specialized = 0;
  for (const header of headers) {
    if (header === undefined) throw "general loop header invariant";
    if (current.blocks.length > maxFunctionBlocks) {
      if (remarks !== undefined) {
        const term = current.blocks[header]?.terminator;
        remarks({
          pass: "specialize-general-loops",
          outcome: "missed",
          function: fn.name,
          start: term?.start ?? 0,
          end: term?.end ?? 0,
          message: "function exceeds the block limit",
        });
      }
      break;
    }
    let next: number | undefined = header;
    for (const flags of [false, true]) {
      const loops = naturalLoops(current, Math.max(1, budget - visited));
      if (loops === undefined) return undefined;
      visited += loops.visited;
      let loop: NaturalLoop | undefined;
      for (const candidate of loops.loops)
        if (candidate !== undefined && candidate.header === next)
          loop = candidate;
      if (loop === undefined) break;
      const planned: PlannedLoop = flags
          ? planFlags(current, loop, handlers)
          : planLoop(current, loop, handlers),
        plan = planned.plan;
      visited += planned.visited;
      if (visited > budget) return undefined;
      if (plan === undefined) continue;
      const before = current.blocks.length,
        copied = specializeLoop(current, plan);
      current = copied.fn;
      // The copy is the loop that runs, so its flags are the ones to assume.
      next = copied.header;
      specialized++;
      if (remarks !== undefined) {
        const term = current.blocks[header]?.terminator;
        remarks({
          pass: "specialize-general-loops",
          outcome: "applied",
          function: fn.name,
          start: term?.start ?? 0,
          end: term?.end ?? 0,
          message:
            (flags
              ? "assumes " + String(plan.flags.length) + " flags, "
              : "numbers in " + String(plan.entry.length) + " entry slots, ") +
            String(current.blocks.length - before) +
            " blocks added",
        });
      }
    }
  }
  if (specialized === 0) return { fn, visited, specialized };
  const compacted = compactReachableBlocks(
    current,
    current.blocks,
    Math.max(1, budget - visited),
  );
  if (compacted === undefined) return undefined;
  return {
    fn: compacted.fn,
    visited: visited + compacted.visited,
    specialized,
  };
}
