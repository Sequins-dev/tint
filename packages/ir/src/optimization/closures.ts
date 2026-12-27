import {
  instructionMayThrow,
  instructionResult,
  naturalLoops,
  retainDebugValues,
  visitInstructionOperands,
  visitTerminatorOperands,
  type Block,
  type FunctionIR,
  type Instruction,
  type ModuleIR,
  type ScalarType,
  type Terminator,
} from "../scalar/index.ts";
import { compactReachableBlocks } from "./control-flow.ts";
import type { RemarkSink } from "./observer.ts";

/** Closures at or above this block count whose body is moved to a `$direct`
 * twin become one-block forwarding thunks, avoiding duplicating large bodies
 * across all subsequent optimization, verification, and emission passes.
 * Tiny closures keep their direct body so escaping callbacks incur no thunk. */
const thunkBlockThreshold = 16;

function isRefFoldableGeneralTest(type: string): boolean {
  return (
    type === "object" ||
    type === "undefined" ||
    type === "number" ||
    type === "boolean" ||
    type === "string" ||
    type === "null" ||
    type === "nullish" ||
    type === "absent"
  );
}

/** True when `fn` takes a `"general"` receiver slot that is never written and
 * only inspected by `general-is` (object/primitive tag checks) or unboxed via
 * `general-value type=reference`. Such a method can expose a `$direct$ref` twin
 * taking the proven `"reference"` receiver directly without boxing/unboxing. */
function canUseRefReceiverTwin(fn: FunctionIR): boolean {
  const recvSlot = fn.receiverSlot;
  if (
    recvSlot === undefined ||
    fn.slots[recvSlot] !== "general" ||
    fn.scriptEntry === true ||
    fn.environment !== undefined ||
    fn.import === true ||
    fn.parameters.includes(recvSlot)
  )
    return false;
  for (const block of fn.blocks) {
    if (block === undefined) return false;
    if (block.exception?.slot === recvSlot) return false;
    const term = block.terminator;
    if (
      (term.kind === "record" ||
        term.kind === "record-cell" ||
        term.kind === "cell") &&
      term.operation === "read" &&
      term.slot === recvSlot
    )
      return false;
    const recvLoads = new Set<number>();
    let invalid = false;
    const rejectRecv = (id: number): void => {
      if (recvLoads.has(id)) invalid = true;
    };
    for (const op of block.instructions) {
      if (op === undefined) return false;
      if (op.kind === "store" && op.slot === recvSlot) return false;
      if (op.kind === "load" && op.slot === recvSlot) {
        recvLoads.add(op.id);
        continue;
      }
      if (
        op.kind === "general-is" &&
        recvLoads.has(op.value) &&
        isRefFoldableGeneralTest(op.type)
      )
        continue;
      if (
        op.kind === "general-value" &&
        op.type === "reference" &&
        recvLoads.has(op.value)
      )
        continue;
      visitInstructionOperands(op, rejectRecv);
      if (invalid) return false;
    }
    visitTerminatorOperands(term, rejectRecv);
    if (invalid) return false;
  }
  return true;
}

/** True when `fn` (already verified by `canUseRefReceiverTwin`) traps
 * immediately on any non-object receiver before any observable side effect.
 * Allows replacing a large original closure body with a compact 3-block
 * forwarding thunk to its `$direct$ref` twin. */
function canRefThunkOnNonObjectTrap(fn: FunctionIR): boolean {
  const recvSlot = fn.receiverSlot;
  if (recvSlot === undefined) return false;
  const entry = fn.blocks[fn.entry];
  if (entry === undefined || entry.exception !== undefined) return false;
  const term = entry.terminator;
  if (term.kind !== "branch") return false;
  const recvLoads = new Set<number>();
  let isObjId = -1;
  for (const op of entry.instructions) {
    if (op === undefined) return false;
    if (op.kind === "load" && op.slot === recvSlot) {
      recvLoads.add(op.id);
      continue;
    }
    if (
      op.kind === "general-is" &&
      op.type === "object" &&
      recvLoads.has(op.value)
    ) {
      isObjId = op.id;
      continue;
    }
    if (
      op.kind === "constant" ||
      op.kind === "undefined" ||
      op.kind === "boolean-none" ||
      op.kind === "reference-none" ||
      op.kind === "string-none" ||
      op.kind === "general-none" ||
      op.kind === "general-null"
    )
      continue;
    return false;
  }
  if (term.condition !== isObjId) return false;
  const other = fn.blocks[term.alternate];
  if (other === undefined || other.exception !== undefined) return false;
  const otherTerm = other.terminator;
  if (otherTerm.kind !== "jump") return false;
  const noneIds = new Set<number>();
  let noneSlot = -1;
  for (const op of other.instructions) {
    if (op === undefined) return false;
    if (op.kind === "reference-none") {
      noneIds.add(op.id);
    } else if (
      op.kind === "store" &&
      noneIds.has(op.value) &&
      fn.slots[op.slot] === "optional-reference"
    ) {
      if (noneSlot !== -1 && noneSlot !== op.slot) return false;
      noneSlot = op.slot;
    } else {
      return false;
    }
  }
  if (noneSlot < 0) return false;
  const join = fn.blocks[otherTerm.target];
  if (join === undefined || join.exception !== undefined) return false;
  const slotLoads = new Set<number>();
  for (const op of join.instructions) {
    if (op === undefined) return false;
    if (op.kind === "load") {
      if (op.slot === noneSlot) slotLoads.add(op.id);
      continue;
    }
    if (op.kind === "constant") continue;
    if (op.kind === "reference-value" && slotLoads.has(op.value)) return true;
    return false;
  }
  return false;
}

/** Eliminate an `optional-reference` receiver box slot (`receiverReference`) on
 * a `$direct$ref` twin when every store to that slot writes
 * `reference-wrap(load(recvSlot))` and such a store executes unconditionally on
 * the entry jump chain before any load of the slot. */
function foldRefReceiverBoxSlot(fn: FunctionIR, recvSlot: number): FunctionIR {
  const candidates = new Set<number>();
  for (let s = 0; s < fn.slots.length; s++) {
    if (fn.slots[s] === "optional-reference" && !fn.parameters.includes(s))
      candidates.add(s);
  }
  if (candidates.size === 0) return fn;
  const storeBlocks = new Map<number, Set<number>>();
  for (const block of fn.blocks) {
    if (block === undefined) return fn;
    if (block.exception !== undefined) candidates.delete(block.exception.slot);
    const term = block.terminator;
    if (
      term.kind === "record" ||
      term.kind === "record-cell" ||
      term.kind === "cell"
    )
      candidates.delete(term.slot);
    const recvLoads = new Set<number>();
    const wrappedRecv = new Set<number>();
    for (const op of block.instructions) {
      if (op === undefined) return fn;
      if (op.kind === "load" && op.slot === recvSlot) {
        recvLoads.add(op.id);
      } else if (op.kind === "reference-wrap" && recvLoads.has(op.value)) {
        wrappedRecv.add(op.id);
      } else if (op.kind === "store" && candidates.has(op.slot)) {
        if (wrappedRecv.has(op.value)) {
          let set = storeBlocks.get(op.slot);
          if (set === undefined) {
            set = new Set<number>();
            storeBlocks.set(op.slot, set);
          }
          set.add(block.id);
        } else {
          candidates.delete(op.slot);
        }
      }
    }
  }
  if (candidates.size === 0) return fn;
  // Verify each surviving candidate is stored along the straight-line entry
  // jump prefix before any load of that candidate.
  const proven = new Set<number>();
  const seen = new Set<number>();
  const loadedBeforeStore = new Set<number>();
  let curId = fn.entry;
  while (!seen.has(curId)) {
    seen.add(curId);
    const block = fn.blocks[curId];
    if (block === undefined) break;
    for (const op of block.instructions) {
      if (op === undefined) break;
      if (op.kind === "load" && candidates.has(op.slot) && !proven.has(op.slot))
        loadedBeforeStore.add(op.slot);
      else if (
        op.kind === "store" &&
        candidates.has(op.slot) &&
        !loadedBeforeStore.has(op.slot)
      )
        proven.add(op.slot);
    }
    const bTerm = block.terminator;
    if (bTerm.kind !== "jump") break;
    curId = bTerm.target;
  }
  if (proven.size === 0) return fn;
  // Replace `reference-value(load(s))` -> `load(recvSlot)` for every proven s.
  let changed = false;
  const rewrittenBlocks: Block[] = [];
  for (const block of fn.blocks) {
    if (block === undefined) return fn;
    const boxLoads = new Set<number>();
    let insts: Instruction[] | undefined;
    for (let i = 0; i < block.instructions.length; i++) {
      const op = block.instructions[i];
      if (op === undefined) return fn;
      if (op.kind === "load" && proven.has(op.slot)) {
        boxLoads.add(op.id);
        if (insts !== undefined) insts.push(op);
      } else if (op.kind === "reference-value" && boxLoads.has(op.value)) {
        if (insts === undefined) insts = block.instructions.slice(0, i);
        insts.push({
          kind: "load",
          id: op.id,
          slot: recvSlot,
          start: op.start,
          end: op.end,
          ...(op.inline === undefined ? {} : { inline: op.inline }),
        });
        changed = true;
      } else if (insts !== undefined) {
        insts.push(op);
      }
    }
    rewrittenBlocks.push(
      insts === undefined ? block : { ...block, instructions: insts },
    );
  }
  if (!changed) return fn;
  // Drop stores and dead pure ops for any proven box slot that now has zero
  // live reads.
  const stillRead = new Set<number>();
  for (const block of rewrittenBlocks) {
    const used = new Set<number>();
    const mark = (id: number): void => {
      used.add(id);
    };
    visitTerminatorOperands(block.terminator, mark);
    for (let i = block.instructions.length - 1; i >= 0; i--) {
      const op = block.instructions[i];
      if (op === undefined) continue;
      if (op.kind === "load" && proven.has(op.slot)) {
        if (used.has(op.id)) stillRead.add(op.slot);
        continue;
      }
      visitInstructionOperands(op, mark);
    }
  }
  const deadBoxSlots = new Set<number>();
  for (const s of proven) if (!stillRead.has(s)) deadBoxSlots.add(s);
  const finalBlocks: Block[] = [];
  for (const block of rewrittenBlocks) {
    let insts: Instruction[] | undefined;
    if (deadBoxSlots.size > 0) {
      for (let i = 0; i < block.instructions.length; i++) {
        const op = block.instructions[i];
        if (op === undefined) continue;
        if (op.kind === "store" && deadBoxSlots.has(op.slot)) {
          if (insts === undefined) insts = block.instructions.slice(0, i);
          continue;
        }
        if (insts !== undefined) insts.push(op);
      }
    }
    const base =
      insts === undefined ? block : { ...block, instructions: insts };
    finalBlocks.push(trimDeadPureOps(base));
  }
  const debug =
    fn.debug === undefined ? undefined : retainDebugValues(fn, finalBlocks);
  return debug === undefined
    ? { ...fn, blocks: finalBlocks }
    : { ...fn, blocks: finalBlocks, debug };
}

function isPureDevirtTrimOp(op: Instruction): boolean {
  switch (op.kind) {
    case "load":
    case "constant":
    case "string-literal":
    case "general-wrap":
    case "general-none":
    case "general-null":
    case "reference-wrap":
    case "reference-none":
    case "optional-wrap":
    case "undefined":
    case "boolean-wrap":
    case "boolean-none":
    case "string-wrap":
    case "string-none":
      return true;
    default:
      return false;
  }
}

function trimDeadPureOps(block: Block): Block {
  const used = new Set<number>();
  const add = (id: number): void => {
    used.add(id);
  };
  visitTerminatorOperands(block.terminator, add);
  let drop: Uint8Array | undefined;
  for (let i = block.instructions.length - 1; i >= 0; i--) {
    const op = block.instructions[i];
    if (op === undefined) continue;
    const id = instructionResult(op);
    if (id !== undefined && !used.has(id) && isPureDevirtTrimOp(op)) {
      if (drop === undefined) drop = new Uint8Array(block.instructions.length);
      drop[i] = 1;
    } else {
      visitInstructionOperands(op, add);
    }
  }
  if (drop === undefined) return block;
  const instructions: Instruction[] = [];
  for (let i = 0; i < block.instructions.length; i++) {
    const op = block.instructions[i];
    if (op !== undefined && drop[i] === 0) instructions.push(op);
  }
  return { ...block, instructions };
}

/** Alpha-equivalent structural key for tail-merging devirtualized call blocks
 * that invoke the same direct target with identical operands, result store,
 * exception handler, and terminator. */
function tailMergeCallBlockKey(block: Block): string | undefined {
  const term = block.terminator;
  if (term.kind !== "jump" && term.kind !== "return") return undefined;
  const localIds = new Map<number, number>();
  let nextLocal = 0;
  let hasCall = false;
  const ref = (id: number): string | undefined => {
    const mapped = localIds.get(id);
    return mapped === undefined ? undefined : String(mapped);
  };
  const parts: string[] = [];
  for (const op of block.instructions) {
    if (op === undefined) return undefined;
    let desc: string;
    switch (op.kind) {
      case "constant":
        desc =
          "c:" +
          typeof op.value +
          ":" +
          (typeof op.value === "number" && op.value === 0 && 1 / op.value < 0
            ? "-0"
            : String(op.value));
        break;
      case "string-literal":
        desc = "s:" + String(op.value.length) + ":" + op.value;
        break;
      case "load":
        desc = "l:" + String(op.slot);
        break;
      case "store": {
        const v = ref(op.value);
        if (v === undefined) return undefined;
        desc = "st:" + String(op.slot) + ":" + v;
        break;
      }
      case "call": {
        hasCall = true;
        const argRefs: string[] = [];
        for (const a of op.arguments) {
          if (a === undefined) return undefined;
          const r = ref(a);
          if (r === undefined) return undefined;
          argRefs.push(r);
        }
        desc =
          "call:" +
          String(op.target) +
          ":" +
          (op.id !== undefined ? "1" : "0") +
          ":" +
          (op.environment ?? "") +
          ":" +
          String(op.start) +
          ":" +
          String(op.end) +
          ":" +
          (op.inline === undefined ? "" : String(op.inline)) +
          ":" +
          argRefs.join(",");
        break;
      }
      case "general-wrap":
      case "reference-wrap":
      case "optional-wrap":
      case "boolean-wrap":
      case "string-wrap": {
        const v = ref(op.value);
        if (v === undefined) return undefined;
        desc = op.kind + ":" + v;
        break;
      }
      case "general-none":
      case "general-null":
      case "reference-none":
      case "undefined":
      case "boolean-none":
      case "string-none":
        desc = op.kind;
        break;
      case "reference-value": {
        const v = ref(op.value);
        if (v === undefined) return undefined;
        desc = "rv:" + (op.type ?? "") + ":" + v;
        break;
      }
      case "general-value": {
        const v = ref(op.value);
        if (v === undefined) return undefined;
        desc = "gv:" + op.type + ":" + (op.unchecked === true ? "u:" : "") + v;
        break;
      }
      case "unary": {
        const v = ref(op.operand);
        if (v === undefined) return undefined;
        desc = "u:" + op.operator + ":" + v;
        break;
      }
      case "binary": {
        const l = ref(op.left);
        const r = ref(op.right);
        if (l === undefined || r === undefined) return undefined;
        desc = "b:" + op.operator + ":" + l + ":" + r;
        break;
      }
      default:
        return undefined;
    }
    const id = instructionResult(op);
    if (id !== undefined) localIds.set(id, nextLocal++);
    parts.push(desc);
  }
  if (!hasCall) return undefined;
  if (term.kind === "jump") {
    parts.push("j:" + String(term.target));
  } else {
    if (term.value === undefined) parts.push("r:");
    else {
      const rv = ref(term.value);
      if (rv === undefined) return undefined;
      parts.push("r:" + rv);
    }
  }
  const ex = block.exception;
  if (ex !== undefined)
    parts.push("ex:" + String(ex.target) + ":" + String(ex.slot));
  return parts.join("|");
}

function redirectTerminator(
  term: Terminator,
  redirect: ReadonlyMap<number, number>,
): Terminator {
  if (term.kind === "jump") {
    const next = redirect.get(term.target);
    return next === undefined ? term : { ...term, target: next };
  }
  if (
    term.kind === "branch" ||
    term.kind === "record" ||
    term.kind === "record-cell" ||
    term.kind === "cell"
  ) {
    const cons = redirect.get(term.consequent) ?? term.consequent;
    const alt = redirect.get(term.alternate) ?? term.alternate;
    return cons === term.consequent && alt === term.alternate
      ? term
      : { ...term, consequent: cons, alternate: alt };
  }
  return term;
}

export interface ClosureDevirtualization {
  readonly module: ModuleIR;
  readonly visited: number;
  /** Indirect calls rewritten to direct calls. */
  readonly rewritten: number;
  /** Closure-argument specialization clones created. */
  readonly specialized?: number;
  /** Specialization candidates skipped due to per-callee or module-growth budgets. */
  readonly skipped?: number;
}

export interface ClosureSpecializationLimits {
  readonly maxClonesPerCallee?: number;
  readonly maxClonedInstructions?: number;
  readonly maxCalleeInstructions?: number;
}

const defaultMaxClonesPerCallee = 6;
const defaultMaxCalleeInstructions = 1024;
const defaultModuleGrowthFloor = 4096;
const defaultModuleGrowthRatio = 0.05;

/** The known closure a callee value holds: the function it was created from. */
interface KnownClosure {
  readonly target: number;
  readonly environment: boolean;
}

type IndirectCallOp = Instruction & { readonly kind: "call-indirect" };

interface SpecializableCalleeInfo {
  readonly fn: FunctionIR;
  readonly instCount: number;
  readonly hasSelfRecursion: boolean;
  /** Param index -> indirect call instructions in `fn` invoked via that param. */
  readonly paramSites: ReadonlyMap<number, readonly IndirectCallOp[]>;
}

interface SpecCallSite {
  readonly callerId: number;
  readonly blockIndex: number;
  readonly instIndex: number;
}

interface SpecTupleBucket {
  readonly calleeInfo: SpecializableCalleeInfo;
  readonly key: string;
  readonly params: ReadonlyMap<number, KnownClosure>;
  readonly allEnvFree: boolean;
  readonly sites: SpecCallSite[];
}

/** A function's slots every write of which stores a closure of one target;
 * slots with any other write (or an entry value) are in `unknown`. */
interface SlotFacts {
  readonly targets: ReadonlyMap<number, KnownClosure>;
  readonly unknown: ReadonlySet<number>;
  /** Whether the function makes indirect calls. */
  readonly candidates: boolean;
}

/** Compact dependency triples `[key, target, env]` where `target === -1`
 * encodes an absent (`undefined`) answer and `env` is `0` or `1`. */
interface CachedSlotFactsEntry {
  readonly facts: SlotFacts;
  readonly work: number;
  readonly weight: number;
  validatedEpoch: number;
  readonly params: readonly number[] | undefined;
  readonly fields: readonly number[] | undefined;
  readonly returns: readonly number[] | undefined;
}

interface CachedClosureWrites {
  readonly targets: ReadonlyMap<number, KnownClosure>;
  readonly unknown: ReadonlySet<number>;
}

const maxSlotFactsCacheEntries = 32768;
const maxSlotFactsCacheWeight = 2097152;
const maxSlotFactsEntryWeight = 32768;

function matchesTriple(
  recordedTarget: number,
  recordedEnv: number,
  current: KnownClosure | undefined,
): boolean {
  if (recordedTarget < 0) return current === undefined;
  return (
    current !== undefined &&
    recordedTarget === current.target &&
    (recordedEnv !== 0) === current.environment
  );
}

/** Rewrites indirect calls whose callee provably holds a closure created by
 * `function-new F` in the same function (directly, or through a slot every
 * write of which stores such a closure) into direct calls. A closure with a
 * managed environment is called through a direct twin of `F` that receives
 * its environment as a trailing parameter (`closure-environment` becomes a
 * load of it); the caller passes the callee value's environment. The direct
 * calls are then ordinary inlining candidates, so callbacks of iteration
 * helpers and local closures compile like direct calls. Input is verified IR
 * and never mutated; twins are appended to the module. */
export function devirtualizeClosureCalls(
  module: ModuleIR,
  budget: number,
  closedRecords: boolean = false,
  remarks?: RemarkSink,
  openRecords?: ReadonlySet<number>,
  closedCalls: boolean = false,
  specLimits?: ClosureSpecializationLimits,
): ClosureDevirtualization | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0)
    throw "INVALID_OPTIMIZATION_BUDGET";
  let visited = 0,
    rewritten = 0;
  const twins: (number | undefined)[] = [],
    refTwins: (number | undefined)[] = [],
    added: FunctionIR[] = [];
  function eligible(target: number): boolean {
    const fn = module.functions[target];
    return (
      fn !== undefined && fn.import !== true && fn.environment === undefined
    );
  }
  // Twins built by an earlier run of this pass (it runs again after each
  // productive inlining round) are reused: their names are unique.
  const byName = new Map<string, number>();
  for (const fn of module.functions)
    if (fn !== undefined) byName.set(fn.name, fn.id);
  for (const fn of module.functions) {
    if (fn === undefined) continue;
    if (fn.name.endsWith("$direct$ref")) {
      const original = byName.get(fn.name.slice(0, fn.name.length - 11));
      if (original !== undefined) refTwins[original] = fn.id;
    } else if (fn.name.endsWith("$direct")) {
      const original = byName.get(fn.name.slice(0, fn.name.length - 7));
      if (original !== undefined) twins[original] = fn.id;
    }
  }
  /** Closure targets given a direct twin, in twin order. */
  const reserved: { readonly target: number; readonly refReceiver: boolean }[] =
    [];
  const refEligibleCache = new Map<number, boolean>();
  function isRefTwinEligible(fn: FunctionIR): boolean {
    const cached = refEligibleCache.get(fn.id);
    if (cached !== undefined) return cached;
    const ok = canUseRefReceiverTwin(fn);
    refEligibleCache.set(fn.id, ok);
    return ok;
  }
  // Pre-scan `function-new` sites to prove when every closure created for a
  // target passes a fresh `record-new` matching `target.closureEnvironment`.
  // Whole-function slot facts catch cross-block `record-new` -> `store` ->
  // `load` -> `function-new` (such as class `$define` building `$call`).
  // When records are closed (or the target is not exported), no other code can
  // construct a closure for that target with a different environment layout,
  // so dead reads of `closure-environment` into unread slots are safe to elide
  // on `$direct` twins even when `ts-native` marks the closure `exported: true`.
  const seenFnNew = new Uint8Array(module.functions.length);
  const badEnvLayout = new Uint8Array(module.functions.length);
  const usedFnNewTarget = new Uint8Array(module.functions.length);
  const directCalledTarget = new Uint8Array(module.functions.length);
  for (const fn of module.functions) {
    if (fn === undefined) throw "closure function invariant";
    // Classify once per body: record direct calls for every caller, skip
    // detailed operand/slot scratch when no local `function-new` exists, and
    // skip environment provenance when no allocation carries an environment.
    let hasAllocation = false;
    let hasEnvironment = false;
    for (const block of fn.blocks) {
      if (block === undefined) throw "closure block invariant";
      for (const op of block.instructions) {
        if (op === undefined) throw "closure instruction invariant";
        if (op.kind === "call") directCalledTarget[op.target] = 1;
        else if (op.kind === "function-address") usedFnNewTarget[op.target] = 1;
        else if (op.kind === "function-new") {
          hasAllocation = true;
          if (op.environment !== undefined) hasEnvironment = true;
        }
      }
    }
    if (!hasAllocation) continue;
    const slotRec: Int32Array | undefined = hasEnvironment
      ? new Int32Array(fn.slots.length)
      : undefined;
    if (slotRec !== undefined) {
      slotRec.fill(-1);
      for (const p of fn.parameters) if (p !== undefined) slotRec[p] = -2;
      if (fn.receiverSlot !== undefined) slotRec[fn.receiverSlot] = -2;
    }
    const blockRec: Map<number, number> | undefined = hasEnvironment
      ? new Map<number, number>()
      : undefined;
    const fnNewResultTarget = new Map<number, number>();
    const liveIds = new Set<number>();
    const markNonStore = (id: number): void => {
      liveIds.add(id);
    };
    const slotNonDeadRead = new Uint8Array(fn.slots.length);
    const refLoads: number[] = [];
    const refStores: number[] = [];
    for (const block of fn.blocks) {
      if (block === undefined) throw "closure block invariant";
      if (slotRec !== undefined && block.exception !== undefined)
        slotRec[block.exception.slot] = -2;
      const term = block.terminator;
      if (
        term.kind === "record" ||
        term.kind === "record-cell" ||
        term.kind === "cell"
      ) {
        if (term.operation === "read") {
          if (slotRec !== undefined) slotRec[term.slot] = -2;
        } else slotNonDeadRead[term.slot] = 1;
      }
      if (blockRec !== undefined && blockRec.size > 0) blockRec.clear();
      for (const op of block.instructions) {
        if (op === undefined) throw "closure instruction invariant";
        // `function-environment` only extracts a closure's environment record
        // and never invokes the closure target.
        if (op.kind !== "store" && op.kind !== "function-environment")
          visitInstructionOperands(op, markNonStore);
        if (op.kind === "function-new") {
          fnNewResultTarget.set(op.id, op.target);
        } else {
          if (op.kind === "load" && fn.slots[op.slot] === "reference") {
            refLoads.push(op.slot, op.id);
          } else if (op.kind === "store" && fn.slots[op.slot] === "reference") {
            refStores.push(op.slot, op.value);
          }
          if (slotRec !== undefined && blockRec !== undefined) {
            if (op.kind === "record-new") {
              blockRec.set(op.id, op.record);
            } else if (
              op.kind === "reference-wrap" ||
              op.kind === "reference-value"
            ) {
              const rec = blockRec.get(op.value);
              if (rec !== undefined) blockRec.set(op.id, rec);
            } else if (op.kind === "store") {
              const rec = blockRec.get(op.value);
              const cur = slotRec[op.slot] ?? -2;
              if (rec === undefined) slotRec[op.slot] = -2;
              else if (cur === -1) slotRec[op.slot] = rec;
              else if (cur !== rec) slotRec[op.slot] = -2;
            }
          }
        }
      }
      visitTerminatorOperands(term, markNonStore);
    }
    // Propagate live-read slots backwards through `store slot=B value=(load A)`
    // so dead stores of a devirtualized `function-new` into an unread slot do
    // not keep the original closure target falsely live. Only reference slots
    // can carry `function-new` values, and we skip the fixed point whenever
    // every local `function-new` target is already known live.
    let needLiveFixpoint = false;
    for (const [id, target] of fnNewResultTarget) {
      if (liveIds.has(id)) usedFnNewTarget[target] = 1;
      else if (usedFnNewTarget[target] === 0) needLiveFixpoint = true;
    }
    if (needLiveFixpoint) {
      let liveChanged = true;
      while (liveChanged) {
        liveChanged = false;
        for (let i = 0; i < refLoads.length; i += 2) {
          const slot = refLoads[i] ?? 0;
          const id = refLoads[i + 1] ?? 0;
          if (slotNonDeadRead[slot] === 0 && liveIds.has(id)) {
            slotNonDeadRead[slot] = 1;
            liveChanged = true;
          }
        }
        for (let i = 0; i < refStores.length; i += 2) {
          const slot = refStores[i] ?? 0;
          const val = refStores[i + 1] ?? 0;
          if (slotNonDeadRead[slot] === 1 && !liveIds.has(val)) {
            liveIds.add(val);
            liveChanged = true;
          }
        }
      }
      for (const [id, target] of fnNewResultTarget) {
        if (liveIds.has(id)) usedFnNewTarget[target] = 1;
      }
    }
    if (slotRec === undefined || blockRec === undefined) continue;
    const envSlotRec = slotRec;
    const envBlockRec = blockRec;
    for (const block of fn.blocks) {
      if (block === undefined) throw "closure block invariant";
      if (envBlockRec.size > 0) envBlockRec.clear();
      for (const op of block.instructions) {
        if (op === undefined) throw "closure instruction invariant";
        if (op.kind === "record-new") {
          envBlockRec.set(op.id, op.record);
        } else if (op.kind === "load") {
          const rec = envSlotRec[op.slot] ?? -2;
          if (rec >= 0) envBlockRec.set(op.id, rec);
        } else if (
          op.kind === "reference-wrap" ||
          op.kind === "reference-value"
        ) {
          const rec = envBlockRec.get(op.value);
          if (rec !== undefined) envBlockRec.set(op.id, rec);
        } else if (op.kind === "function-new" && op.environment !== undefined) {
          seenFnNew[op.target] = 1;
          const targetEnv = module.functions[op.target]?.closureEnvironment;
          if (
            targetEnv === undefined ||
            envBlockRec.get(op.environment) !== targetEnv
          )
            badEnvLayout[op.target] = 1;
        }
      }
    }
  }
  const envLayoutOk = new Uint8Array(module.functions.length);
  for (let id = 0; id < module.functions.length; id++) {
    const fn = module.functions[id];
    if (
      fn !== undefined &&
      fn.closureEnvironment !== undefined &&
      seenFnNew[id] === 1 &&
      badEnvLayout[id] === 0 &&
      (closedRecords || !fn.exported)
    )
      envLayoutOk[id] = 1;
  }
  const envUsageCache = new Map<
    number,
    {
      readonly needsEnv: boolean;
      readonly deadReadBlocks: ReadonlySet<number>;
      readonly deadEnvSlots: ReadonlySet<number>;
      readonly deadEnvLoads: ReadonlySet<number>;
    }
  >();
  /** Analyze whether a closure actually uses its `closure-environment` after
   * ignoring pure `record` reads of `fn.closureEnvironment` into slots that are
   * never read anywhere in `fn`. Those dead environment reads are always safe
   * to elide on a `$direct` twin when every closure of `fn` is proven to pass
   * `fn.closureEnvironment`. */
  function analyzeClosureEnv(fn: FunctionIR): {
    readonly needsEnv: boolean;
    readonly deadReadBlocks: ReadonlySet<number>;
    readonly deadEnvSlots: ReadonlySet<number>;
    readonly deadEnvLoads: ReadonlySet<number>;
  } {
    const cached = envUsageCache.get(fn.id);
    if (cached !== undefined) return cached;
    const envRecord = fn.closureEnvironment;
    if (envRecord === undefined) {
      const res = {
        needsEnv: false,
        deadReadBlocks: new Set<number>(),
        deadEnvSlots: new Set<number>(),
        deadEnvLoads: new Set<number>(),
      };
      envUsageCache.set(fn.id, res);
      return res;
    }
    const existingTwinId = twins[fn.id] ?? refTwins[fn.id];
    const existingTwin =
      existingTwinId !== undefined
        ? module.functions[existingTwinId]
        : undefined;
    if (existingTwin !== undefined) {
      const baseParams =
        fn.parameters.length + (fn.receiverSlot === undefined ? 0 : 1);
      const res = {
        needsEnv: existingTwin.parameters.length > baseParams,
        deadReadBlocks: new Set<number>(),
        deadEnvSlots: new Set<number>(),
        deadEnvLoads: new Set<number>(),
      };
      envUsageCache.set(fn.id, res);
      return res;
    }
    const layout = module.records?.[envRecord];
    if (layout === undefined || (fn.exported && envLayoutOk[fn.id] !== 1)) {
      const res = {
        needsEnv: true,
        deadReadBlocks: new Set<number>(),
        deadEnvSlots: new Set<number>(),
        deadEnvLoads: new Set<number>(),
      };
      envUsageCache.set(fn.id, res);
      return res;
    }
    const slotRead = new Uint8Array(fn.slots.length);
    const slotWrites = new Uint32Array(fn.slots.length);
    const envOpIds = new Set<number>();
    const envSlotCandidate = new Set<number>();
    const nonEnvWrittenSlot = new Uint8Array(fn.slots.length);
    for (const p of fn.parameters)
      if (p !== undefined) nonEnvWrittenSlot[p] = 1;
    if (fn.receiverSlot !== undefined) nonEnvWrittenSlot[fn.receiverSlot] = 1;
    for (const block of fn.blocks) {
      if (block === undefined) throw "closure block invariant";
      if (block.exception !== undefined)
        nonEnvWrittenSlot[block.exception.slot] = 1;
      for (const op of block.instructions) {
        if (op === undefined) throw "closure instruction invariant";
        if (op.kind === "closure-environment") envOpIds.add(op.id);
        else if (op.kind === "load") slotRead[op.slot] = 1;
        else if (op.kind === "store") {
          slotWrites[op.slot] = (slotWrites[op.slot] ?? 0) + 1;
          if (envOpIds.has(op.value)) envSlotCandidate.add(op.slot);
          else nonEnvWrittenSlot[op.slot] = 1;
        }
      }
      const term = block.terminator;
      if (
        term.kind === "record" ||
        term.kind === "record-cell" ||
        term.kind === "cell"
      ) {
        nonEnvWrittenSlot[term.slot] = 1;
        if (term.operation !== "read") slotRead[term.slot] = 1;
      }
    }
    const pureEnvSlots = new Set<number>();
    for (const s of envSlotCandidate) {
      if (nonEnvWrittenSlot[s] === 0 && (slotWrites[s] ?? 0) > 0)
        pureEnvSlots.add(s);
    }
    const envLoadIds = new Set<number>();
    const loadSlotOf = new Map<number, number>();
    for (const block of fn.blocks) {
      if (block === undefined) throw "closure block invariant";
      for (const op of block.instructions) {
        if (op === undefined) throw "closure instruction invariant";
        if (op.kind === "load" && pureEnvSlots.has(op.slot)) {
          envLoadIds.add(op.id);
          loadSlotOf.set(op.id, op.slot);
        }
      }
    }
    const deadReadBlocks = new Set<number>();
    for (const block of fn.blocks) {
      if (block === undefined) throw "closure block invariant";
      const term = block.terminator;
      if (
        term.kind === "record" &&
        term.operation === "read" &&
        term.record === envRecord &&
        slotRead[term.slot] === 0 &&
        (envOpIds.has(term.object) || envLoadIds.has(term.object))
      ) {
        const field = layout.fields[term.field];
        if (
          field !== undefined &&
          field.stateOffset === undefined &&
          field.presenceOffset === undefined
        )
          deadReadBlocks.add(block.id);
      }
    }
    // Check whether any closure-environment value (or pure env slot load) has a
    // remaining live use outside deadReadBlocks and pureEnvSlot stores.
    let liveEnvUse = false;
    const liveUsedEnvLoads = new Set<number>();
    const markLiveUse = (id: number): void => {
      if (envOpIds.has(id)) liveEnvUse = true;
      if (envLoadIds.has(id)) {
        liveEnvUse = true;
        liveUsedEnvLoads.add(id);
      }
    };
    for (const block of fn.blocks) {
      if (block === undefined) throw "closure block invariant";
      for (const op of block.instructions) {
        if (op === undefined) throw "closure instruction invariant";
        if (
          op.kind === "store" &&
          pureEnvSlots.has(op.slot) &&
          envOpIds.has(op.value)
        )
          continue;
        visitInstructionOperands(op, markLiveUse);
      }
      if (!deadReadBlocks.has(block.id))
        visitTerminatorOperands(block.terminator, markLiveUse);
    }
    const deadEnvLoads = new Set<number>();
    for (const id of envLoadIds)
      if (!liveUsedEnvLoads.has(id)) deadEnvLoads.add(id);
    const deadEnvSlots = liveEnvUse ? new Set<number>() : pureEnvSlots;
    const res = {
      needsEnv: liveEnvUse,
      deadReadBlocks,
      deadEnvSlots,
      deadEnvLoads,
    };
    envUsageCache.set(fn.id, res);
    return res;
  }
  let workingFunctionCount = module.functions.length;
  /** The direct function to call for closures of `target`. Twins are built
   * after every function's calls are rewritten (see below). */
  function direct(target: number): number | undefined {
    const fn = module.functions[target];
    if (fn === undefined) throw "closure target invariant";
    const existing = twins[target];
    if (existing !== undefined) return existing;
    if (fn.closureEnvironment === undefined && fn.receiverSlot === undefined) {
      twins[target] = target;
      return target;
    }
    const id = workingFunctionCount + reserved.length;
    reserved.push({ target, refReceiver: false });
    twins[target] = id;
    return id;
  }
  /** Reference-receiver direct twin of a method closure: takes the proven
   * `"reference"` receiver directly without `general-wrap` / `general-is`. */
  function directRef(target: number): number | undefined {
    const fn = module.functions[target];
    if (fn === undefined) throw "closure target invariant";
    const existing = refTwins[target];
    if (existing !== undefined) return existing;
    const id = workingFunctionCount + reserved.length;
    reserved.push({ target, refReceiver: true });
    refTwins[target] = id;
    return id;
  }
  /** The twin of a closure body: its receiver and environment are trailing
   * parameters, in that order, so the twin is an ordinary (inlinable)
   * function. When `refReceiver` is true, the receiver parameter slot is
   * specialized from `"general"` to `"reference"`, folding its entry tag checks
   * and `receiverReference` unboxing diamond directly. */
  function twin(
    fn: FunctionIR,
    id: number,
    refReceiver: boolean = false,
  ): FunctionIR | undefined {
    const envInfo = analyzeClosureEnv(fn);
    const needsEnv = fn.closureEnvironment !== undefined && envInfo.needsEnv;
    const environmentSlot = fn.slots.length;
    const recvSlot = refReceiver ? fn.receiverSlot : undefined;
    let foldedBranch = false;
    const blocks: Block[] = [];
    for (const block of fn.blocks) {
      if (block === undefined) throw "closure block invariant";
      let instructions: Instruction[] | undefined;
      const recvLoads = recvSlot === undefined ? undefined : new Set<number>();
      const foldedCond =
        recvSlot === undefined ? undefined : new Map<number, boolean>();
      for (let i = 0; i < block.instructions.length; i++) {
        const op = block.instructions[i];
        if (op === undefined) throw "closure instruction invariant";
        if (visited >= budget) return undefined;
        visited++;
        if (op.kind === "closure-environment") {
          if (instructions === undefined)
            instructions = block.instructions.slice(0, i);
          if (needsEnv) {
            instructions.push({
              kind: "load",
              id: op.id,
              slot: environmentSlot,
              start: op.start,
              end: op.end,
              ...(op.inline === undefined ? {} : { inline: op.inline }),
            });
          }
          continue;
        }
        if (
          !needsEnv &&
          ((op.kind === "store" && envInfo.deadEnvSlots.has(op.slot)) ||
            (op.kind === "load" && envInfo.deadEnvLoads.has(op.id)))
        ) {
          if (instructions === undefined)
            instructions = block.instructions.slice(0, i);
          continue;
        }
        if (recvSlot !== undefined && recvLoads !== undefined) {
          if (op.kind === "load" && op.slot === recvSlot) {
            recvLoads.add(op.id);
          } else if (
            op.kind === "general-is" &&
            recvLoads.has(op.value) &&
            isRefFoldableGeneralTest(op.type)
          ) {
            const value = op.type === "object";
            if (instructions === undefined)
              instructions = block.instructions.slice(0, i);
            instructions.push({
              kind: "constant",
              id: op.id,
              value,
              start: op.start,
              end: op.end,
              ...(op.inline === undefined ? {} : { inline: op.inline }),
            });
            foldedCond?.set(op.id, value);
            continue;
          } else if (
            op.kind === "general-value" &&
            op.type === "reference" &&
            recvLoads.has(op.value)
          ) {
            if (instructions === undefined)
              instructions = block.instructions.slice(0, i);
            instructions.push({
              kind: "load",
              id: op.id,
              slot: recvSlot,
              start: op.start,
              end: op.end,
              ...(op.inline === undefined ? {} : { inline: op.inline }),
            });
            continue;
          }
        }
        if (instructions !== undefined) instructions.push(op);
      }
      let terminator = block.terminator;
      if (
        envInfo.deadReadBlocks.has(block.id) &&
        terminator.kind === "record" &&
        terminator.operation === "read"
      ) {
        terminator = {
          kind: "jump",
          target: terminator.consequent,
          start: terminator.start,
          end: terminator.end,
          ...(terminator.inline === undefined
            ? {}
            : { inline: terminator.inline }),
        };
      } else if (
        terminator.kind === "branch" &&
        foldedCond !== undefined &&
        foldedCond.has(terminator.condition)
      ) {
        const cond = foldedCond.get(terminator.condition);
        terminator = {
          kind: "jump",
          target: cond ? terminator.consequent : terminator.alternate,
          start: terminator.start,
          end: terminator.end,
          ...(terminator.inline === undefined
            ? {}
            : { inline: terminator.inline }),
        };
        foldedBranch = true;
      }
      blocks.push(
        instructions === undefined && terminator === block.terminator
          ? block
          : {
              ...block,
              ...(instructions === undefined ? {} : { instructions }),
              terminator,
            },
      );
    }
    const slots = fn.slots.slice();
    if (recvSlot !== undefined) slots[recvSlot] = "reference";
    const parameters = fn.parameters.slice();
    if (fn.receiverSlot !== undefined) parameters.push(fn.receiverSlot);
    if (needsEnv) {
      slots.push("reference");
      parameters.push(environmentSlot);
    }
    // The body keeps its source-debugging metadata: an earlier inlining
    // round may have left inline sites its instructions refer to.
    const debug =
      fn.debug === undefined ? undefined : retainDebugValues(fn, blocks);
    const twinFn: FunctionIR = {
      id,
      name: fn.name + (refReceiver ? "$direct$ref" : "$direct"),
      exported: false,
      parameters,
      ...(fn.declaredLength === undefined
        ? {}
        : { declaredLength: fn.declaredLength }),
      slots,
      returnType: fn.returnType,
      entry: fn.entry,
      blocks,
    };
    let result = debug === undefined ? twinFn : { ...twinFn, debug };
    if (envInfo.deadReadBlocks.size > 0 || foldedBranch) {
      const cleaned = compactReachableBlocks(
        result,
        result.blocks,
        Math.max(0, budget - visited),
      );
      if (cleaned === undefined) return undefined;
      visited += cleaned.visited;
      result = cleaned.fn;
    }
    if (recvSlot !== undefined)
      result = foldRefReceiverBoxSlot(result, recvSlot);
    return result;
  }
  /** Three-block forwarding thunk replacing a large closure body whose
   * non-object receiver path immediately traps once its `$direct$ref` twin
   * carries the full body. */
  function refThunk(fn: FunctionIR, target: number): FunctionIR {
    const slots: ScalarType[] = [],
      parameters: number[] = [],
      bodyInstructions: Instruction[] = [],
      args: number[] = [],
      firstBlock = fn.blocks[fn.entry],
      start = firstBlock === undefined ? 0 : firstBlock.terminator.start,
      end = firstBlock === undefined ? 0 : firstBlock.terminator.end;
    let nextId = 0;
    for (const parameter of fn.parameters) {
      if (parameter === undefined) throw "closure parameter invariant";
      const type = fn.slots[parameter];
      if (type === undefined) throw "closure parameter slot invariant";
      const slot = slots.length;
      slots.push(type);
      parameters.push(slot);
      const id = nextId++;
      bodyInstructions.push({ kind: "load", id, slot, start, end });
      args.push(id);
    }
    if (fn.receiverSlot === undefined) throw "closure receiver slot invariant";
    const receiverSlot = slots.length;
    slots.push("general");
    const entryLoad = nextId++,
      isObj = nextId++;
    const bodyRecvLoad = nextId++,
      bodyRecvRef = nextId++;
    bodyInstructions.push({
      kind: "load",
      id: bodyRecvLoad,
      slot: receiverSlot,
      start,
      end,
    });
    bodyInstructions.push({
      kind: "general-value",
      id: bodyRecvRef,
      value: bodyRecvLoad,
      type: "reference",
      start,
      end,
    });
    args.push(bodyRecvRef);
    if (fn.closureEnvironment !== undefined && analyzeClosureEnv(fn).needsEnv) {
      const id = nextId++;
      bodyInstructions.push({ kind: "closure-environment", id, start, end });
      args.push(id);
    }
    const result = fn.returnType === "void" ? undefined : nextId++;
    bodyInstructions.push({
      kind: "call",
      id: result,
      target,
      arguments: args,
      start,
      end,
    });
    const b0: Block = {
      id: 0,
      instructions: [
        { kind: "load", id: entryLoad, slot: receiverSlot, start, end },
        {
          kind: "general-is",
          id: isObj,
          value: entryLoad,
          type: "object",
          start,
          end,
        },
      ],
      terminator: {
        kind: "branch",
        condition: isObj,
        consequent: 1,
        alternate: 2,
        start,
        end,
      },
    };
    const b1: Block = {
      id: 1,
      instructions: bodyInstructions,
      terminator: { kind: "return", value: result, start, end },
    };
    const b2: Block = {
      id: 2,
      instructions: [],
      terminator: { kind: "trap", start, end },
    };
    return {
      id: fn.id,
      name: fn.name,
      exported: fn.exported,
      receiverSlot,
      ...(fn.closureEnvironment === undefined
        ? {}
        : { closureEnvironment: fn.closureEnvironment }),
      parameters,
      ...(fn.declaredLength === undefined
        ? {}
        : { declaredLength: fn.declaredLength }),
      slots,
      returnType: fn.returnType,
      entry: 0,
      blocks: [b0, b1, b2],
    };
  }
  /** One-block forwarding thunk replacing a large closure body once its
   * `$direct` twin carries the full body. Preserves the closure ABI, receiver
   * and environment while forwarding indirect calls directly to `target`. */
  function thunk(fn: FunctionIR, target: number): FunctionIR {
    const slots: ScalarType[] = [],
      parameters: number[] = [],
      instructions: Instruction[] = [],
      args: number[] = [],
      firstBlock = fn.blocks[fn.entry],
      thunkSpan =
        firstBlock === undefined
          ? { start: 0, end: 0 }
          : {
              start: firstBlock.terminator.start,
              end: firstBlock.terminator.end,
            };
    let nextId = 0;
    for (const parameter of fn.parameters) {
      if (parameter === undefined) throw "closure parameter invariant";
      const type = fn.slots[parameter];
      if (type === undefined) throw "closure parameter slot invariant";
      const slot = slots.length;
      slots.push(type);
      parameters.push(slot);
      const id = nextId++;
      instructions.push({ kind: "load", id, slot, ...thunkSpan });
      args.push(id);
    }
    let receiverSlot: number | undefined;
    if (fn.receiverSlot !== undefined) {
      const type = fn.slots[fn.receiverSlot];
      if (type === undefined) throw "closure receiver slot invariant";
      receiverSlot = slots.length;
      slots.push(type);
      const id = nextId++;
      instructions.push({ kind: "load", id, slot: receiverSlot, ...thunkSpan });
      args.push(id);
    }
    if (fn.closureEnvironment !== undefined && analyzeClosureEnv(fn).needsEnv) {
      const id = nextId++;
      instructions.push({ kind: "closure-environment", id, ...thunkSpan });
      args.push(id);
    }
    const result = fn.returnType === "void" ? undefined : nextId++;
    instructions.push({
      kind: "call",
      id: result,
      target,
      arguments: args,
      ...thunkSpan,
    });
    const block: Block = {
      id: 0,
      instructions,
      terminator: { kind: "return", value: result, ...thunkSpan },
    };
    return {
      id: fn.id,
      name: fn.name,
      exported: fn.exported,
      ...(receiverSlot === undefined ? {} : { receiverSlot }),
      ...(fn.closureEnvironment === undefined
        ? {}
        : { closureEnvironment: fn.closureEnvironment }),
      parameters,
      ...(fn.declaredLength === undefined
        ? {}
        : { declaredLength: fn.declaredLength }),
      slots,
      returnType: fn.returnType,
      entry: 0,
      blocks: [block],
    };
  }
  // With closed records (no foreign code constructs or writes this module's
  // records), fields are written only by record-new arguments and record
  // (cell) writes and initializations (raw memory operations belong to the
  // trusted runtime). A field every
  // write of which stores a closure of one target (`fieldTargets`, keyed
  // record * 65536 + field; others in `unknownFields`) yields that closure
  // when read: sibling closures calling each other through their shared
  // environment (or the cell boxes it holds) devirtualize too. An absent
  // record-new argument leaves a cell field uninitialized, not written.
  const recordLayouts = module.records ?? [];
  function isReferenceField(record: number, field: number): boolean {
    return recordLayouts[record]?.fields[field]?.type === "reference";
  }
  function isClosureField(record: number, field: number): boolean {
    const type = recordLayouts[record]?.fields[field]?.type;
    return type === "reference" || type === "optional-reference";
  }
  function isClosedRecord(record: number): boolean {
    return (
      closedRecords && (openRecords === undefined || !openRecords.has(record))
    );
  }
  // Pre-scan once to avoid repeatedly scanning functions that neither write
  // reference record fields nor make indirect calls nor produce closures.
  // Direct-call closure parameter facts: for internal functions that are only
  // reached via direct `call` (never exported, never scriptEntry, and never
  // referenced by any used `function-new`), if every direct `call` site passes
  // a known closure of the same target for parameter `k`, seed `paramTargets`
  // with that closure (e.g. `DerivedClass$define$direct` receiving `Base$init`).
  const fnCount = module.functions.length,
    isDirectOnlyInternal = new Uint8Array(fnCount),
    isSpecCandidate = new Uint8Array(fnCount),
    directCallers: FunctionIR[] = [],
    specCallers: FunctionIR[] = [],
    hasCallIndirect = new Uint8Array(fnCount),
    hasClosureSource = new Uint8Array(fnCount),
    hasFunctionEnv = new Uint8Array(fnCount),
    activeRecordWriters: FunctionIR[] = [],
    staticUnknownFields = new Set<number>(),
    staticUnknownParams = new Set<number>();
  if (closedRecords) {
    for (let id = 0; id < fnCount; id++) {
      const fn = module.functions[id];
      if (
        fn !== undefined &&
        fn.import !== true &&
        fn.scriptEntry === undefined &&
        usedFnNewTarget[id] === 0 &&
        directCalledTarget[id] === 1
      ) {
        if (!fn.exported) isDirectOnlyInternal[id] = 1;
        if (
          (!fn.exported || closedCalls) &&
          fn.environment === undefined &&
          fn.closureEnvironment === undefined &&
          fn.receiverSlot === undefined &&
          !fn.name.includes("$spec$")
        )
          isSpecCandidate[id] = 1;
      }
    }
  }
  function isClosureSlot(type: ScalarType | "void" | undefined): boolean {
    return type === "reference" || type === "optional-reference";
  }
  function reachableRoundConsumer(fn: FunctionIR): boolean {
    return (
      fn.exported ||
      fn.scriptEntry !== undefined ||
      usedFnNewTarget[fn.id] !== 0 ||
      directCalledTarget[fn.id] !== 0
    );
  }
  // A function can only return a KnownClosure if every `return` block returns
  // a value traceable through `reference-wrap`/`reference-value` to a
  // `function-new`, closed reference `record-read`, reference-returning direct
  // `call`, or closure-slot `load`.
  const closureReturners: FunctionIR[] = [];
  const isClosureReturner = new Uint8Array(fnCount);
  if (closedRecords) {
    for (const fn of module.functions) {
      if (
        fn === undefined ||
        fn.import === true ||
        !isClosureSlot(fn.returnType)
      )
        continue;
      let sawReturn = false;
      let possible = true;
      for (const block of fn.blocks) {
        if (block === undefined) throw "closure block invariant";
        const term = block.terminator;
        if (term.kind !== "return") continue;
        sawReturn = true;
        if (term.value === undefined) {
          possible = false;
          break;
        }
        let wanted = term.value;
        let foundSource = false;
        for (let i = block.instructions.length - 1; i >= 0; i--) {
          const op = block.instructions[i];
          if (op === undefined) throw "closure instruction invariant";
          if (instructionResult(op) !== wanted) continue;
          if (op.kind === "reference-wrap" || op.kind === "reference-value") {
            wanted = op.value;
            continue;
          }
          if (
            (op.kind === "function-new" && eligible(op.target)) ||
            (op.kind === "record-read" &&
              isClosedRecord(op.record) &&
              isClosureField(op.record, op.field)) ||
            (op.kind === "load" && isClosureSlot(fn.slots[op.slot])) ||
            (op.kind === "call" &&
              module.functions[op.target] !== undefined &&
              module.functions[op.target]?.import !== true &&
              isClosureSlot(module.functions[op.target]?.returnType))
          ) {
            foundSource = true;
          }
          break;
        }
        if (!foundSource) {
          possible = false;
          break;
        }
      }
      if (sawReturn && possible) {
        closureReturners.push(fn);
        isClosureReturner[fn.id] = 1;
      }
    }
  }
  const hasLocalFnNew = new Uint8Array(fnCount);
  const fieldReaders = new Map<number, number[]>();
  const returnCallers = new Map<number, number[]>();
  let anyIndirectOrDeadEnv = false;
  for (const fn of module.functions) {
    if (fn === undefined) throw "closure function invariant";
    let callsIndirect = false,
      closureSource = false,
      localFnNew = false,
      functionEnv = false,
      writesRefField = false,
      callsDirectOnly = false,
      callsSpecCandidate = false,
      callsClosureReturner = false;
    const seenFields = closedRecords ? new Set<number>() : undefined;
    const seenCallees = closedRecords ? new Set<number>() : undefined;
    if (isDirectOnlyInternal[fn.id] === 1) {
      for (const param of fn.parameters) {
        const type = param === undefined ? undefined : fn.slots[param];
        if (type === "reference" || type === "optional-reference") {
          closureSource = true;
          break;
        }
      }
    }
    for (const block of fn.blocks) {
      if (block === undefined) throw "closure block invariant";
      const term = block.terminator;
      if (term.kind === "record" || term.kind === "record-cell") {
        if (
          isClosedRecord(term.record) &&
          isClosureField(term.record, term.field)
        ) {
          if (term.operation === "read") {
            closureSource = true;
            if (seenFields !== undefined)
              seenFields.add(term.record * 65536 + term.field);
          } else writesRefField = true;
        }
      }
      for (const op of block.instructions) {
        if (op === undefined) throw "closure instruction invariant";
        if (op.kind === "call") {
          if (isDirectOnlyInternal[op.target] === 1) callsDirectOnly = true;
          if (isSpecCandidate[op.target] === 1) callsSpecCandidate = true;
          if (op.id !== undefined && isClosureReturner[op.target] === 1) {
            callsClosureReturner = true;
            if (seenCallees !== undefined) seenCallees.add(op.target);
          }
        }
        if (op.kind === "function-new" && eligible(op.target)) {
          closureSource = true;
          localFnNew = true;
        } else if (op.kind === "function-environment") functionEnv = true;
        else if (
          op.kind === "record-read" &&
          isClosedRecord(op.record) &&
          isClosureField(op.record, op.field)
        ) {
          closureSource = true;
          if (seenFields !== undefined)
            seenFields.add(op.record * 65536 + op.field);
        } else if (
          op.kind === "call-indirect" &&
          op.scriptArguments === undefined
        )
          callsIndirect = true;
        else if (
          op.kind === "record-new" &&
          isClosedRecord(op.record) &&
          !writesRefField
        ) {
          const fields = recordLayouts[op.record]?.fields;
          for (let field = 0; field < op.arguments.length; field++)
            if (isClosureSlot(fields?.[field]?.type)) {
              writesRefField = true;
              break;
            }
        }
      }
    }
    if (localFnNew) hasLocalFnNew[fn.id] = 1;
    const isDirectCaller = callsDirectOnly && reachableRoundConsumer(fn);
    if (
      callsSpecCandidate &&
      reachableRoundConsumer(fn) &&
      (closureSource || callsClosureReturner)
    )
      specCallers.push(fn);
    if (isDirectCaller) {
      if (closureSource || callsClosureReturner) directCallers.push(fn);
      else {
        // Functions with neither local closure sources nor calls to closure
        // returners can only pass unknown values to direct-only callees.
        for (const block of fn.blocks) {
          if (block === undefined) throw "closure block invariant";
          for (const op of block.instructions) {
            if (op === undefined) throw "closure instruction invariant";
            if (op.kind !== "call" || isDirectOnlyInternal[op.target] !== 1)
              continue;
            const callee = module.functions[op.target];
            if (callee === undefined) continue;
            for (let k = 0; k < op.arguments.length; k++) {
              const pSlot = callee.parameters[k];
              if (pSlot !== undefined && isClosureSlot(callee.slots[pSlot]))
                staticUnknownParams.add(op.target * 65536 + k);
            }
          }
        }
      }
    }
    if (callsIndirect) {
      hasCallIndirect[fn.id] = 1;
      anyIndirectOrDeadEnv = true;
    }
    if (closureSource) hasClosureSource[fn.id] = 1;
    if (functionEnv) {
      hasFunctionEnv[fn.id] = 1;
      if (closedRecords && closureSource) anyIndirectOrDeadEnv = true;
    }
    const isActiveWriter =
      writesRefField && closureSource && reachableRoundConsumer(fn);
    if (writesRefField) {
      if (closureSource) {
        if (isActiveWriter) activeRecordWriters.push(fn);
      } else {
        // Functions with no closure sources can only write unknown values
        // into every reference field they initialize or store.
        for (const block of fn.blocks) {
          if (block === undefined) throw "closure block invariant";
          const absentIds = new Set<number>();
          const absentSlots = new Set<number>();
          for (const op of block.instructions) {
            if (op === undefined) throw "closure instruction invariant";
            if (op.kind === "reference-none") {
              absentIds.add(op.id);
              continue;
            }
            if (op.kind === "store" && isClosureSlot(fn.slots[op.slot])) {
              if (absentIds.has(op.value)) absentSlots.add(op.slot);
              else absentSlots.delete(op.slot);
              continue;
            }
            if (op.kind !== "record-new" || !isClosedRecord(op.record))
              continue;
            const fields = recordLayouts[op.record]?.fields;
            for (let field = 0; field < op.arguments.length; field++) {
              const meta = fields?.[field];
              if (!isClosureSlot(meta?.type)) continue;
              const argument = op.arguments[field];
              if (argument === undefined && meta?.stateOffset !== undefined)
                continue;
              if (argument !== undefined && absentIds.has(argument)) continue;
              staticUnknownFields.add(op.record * 65536 + field);
            }
          }
          const term = block.terminator;
          if (
            (term.kind === "record" || term.kind === "record-cell") &&
            term.operation !== "read" &&
            isClosedRecord(term.record) &&
            isClosureField(term.record, term.field) &&
            !absentSlots.has(term.slot)
          )
            staticUnknownFields.add(term.record * 65536 + term.field);
        }
      }
    }
    if (
      closedRecords &&
      (isDirectCaller ||
        isActiveWriter ||
        isClosureReturner[fn.id] === 1 ||
        callsIndirect ||
        (functionEnv && closureSource))
    ) {
      if (seenFields !== undefined)
        for (const key of seenFields) {
          const list = fieldReaders.get(key);
          if (list === undefined) fieldReaders.set(key, [fn.id]);
          else list.push(fn.id);
        }
      if (seenCallees !== undefined)
        for (const callee of seenCallees) {
          const list = returnCallers.get(callee);
          if (list === undefined) returnCallers.set(callee, [fn.id]);
          else list.push(fn.id);
        }
    }
  }
  if (!anyIndirectOrDeadEnv && remarks === undefined)
    return { module, visited, rewritten };
  let fieldTargets = new Map<number, KnownClosure>(),
    unknownFields = new Set<number>();
  function fieldTarget(
    record: number,
    field: number,
  ): KnownClosure | undefined {
    if (!isClosedRecord(record)) return undefined;
    const key = record * 65536 + field;
    return unknownFields.has(key) ? undefined : fieldTargets.get(key);
  }
  let paramTargets = new Map<number, KnownClosure>(),
    unknownParams = new Set<number>(),
    returnTargets = new Map<number, KnownClosure>();
  const cloneParamTargets = new Map<
    number,
    ReadonlyMap<number, KnownClosure>
  >();
  function paramTarget(
    fnId: number,
    paramIndex: number,
  ): KnownClosure | undefined {
    const cloned = cloneParamTargets.get(fnId);
    if (cloned !== undefined) return cloned.get(paramIndex);
    const key = fnId * 65536 + paramIndex;
    return unknownParams.has(key) ? undefined : paramTargets.get(key);
  }
  /** Slot facts of `fn` under the current field facts. Only `reference`
   * slots can hold a closure (function-new produces `reference`, call-indirect
   * requires `reference`). Propagates closures through both direct writes
   * (`function-new`, `record`/`record-cell` reads, `record-read`) and
   * slot-to-slot copies (`v = load sA; store sB v`) so environment-captured
   * imports copied into call temporaries devirtualize. */
  const slotFactsCache = new Map<number, CachedSlotFactsEntry>();
  const seenFieldKeys = new Set<number>();
  const seenReturnTargets = new Set<number>();
  let slotFactsCacheWeight = 0;
  let factEpoch = 0;
  function computeSlotFacts(
    fn: FunctionIR,
    recordDeps: boolean,
  ):
    | {
        readonly facts: SlotFacts;
        readonly params: readonly number[] | undefined;
        readonly fields: readonly number[] | undefined;
        readonly returns: readonly number[] | undefined;
      }
    | undefined {
    const targets = new Map<number, KnownClosure>(),
      unknown = new Set<number>(),
      // Slot -> slots it is copied from (store of a load).
      copies = new Map<number, number[]>();
    let paramReads: number[] | undefined;
    let fieldReads: number[] | undefined;
    let returnReads: number[] | undefined;
    if (recordDeps) {
      if (seenFieldKeys.size > 0) seenFieldKeys.clear();
      if (seenReturnTargets.size > 0) seenReturnTargets.clear();
    }
    const readField = (
      record: number,
      field: number,
    ): KnownClosure | undefined => {
      if (!isClosedRecord(record)) return undefined;
      const key = record * 65536 + field;
      const answer = unknownFields.has(key) ? undefined : fieldTargets.get(key);
      if (recordDeps && !seenFieldKeys.has(key)) {
        seenFieldKeys.add(key);
        if (fieldReads === undefined) fieldReads = [];
        fieldReads.push(
          key,
          answer === undefined ? -1 : answer.target,
          answer !== undefined && answer.environment ? 1 : 0,
        );
      }
      return answer;
    };
    for (let pi = 0; pi < fn.parameters.length; pi++) {
      const parameter = fn.parameters[pi];
      if (parameter !== undefined && isClosureSlot(fn.slots[parameter])) {
        let knownParam: KnownClosure | undefined;
        if (isDirectOnlyInternal[fn.id] === 1 || cloneParamTargets.has(fn.id)) {
          knownParam = paramTarget(fn.id, pi);
          if (recordDeps) {
            if (paramReads === undefined) paramReads = [];
            paramReads.push(
              pi,
              knownParam === undefined ? -1 : knownParam.target,
              knownParam !== undefined && knownParam.environment ? 1 : 0,
            );
          }
        }
        if (knownParam !== undefined) targets.set(parameter, knownParam);
        else unknown.add(parameter);
      }
    }
    const receiverSlot = fn.receiverSlot;
    if (receiverSlot !== undefined && isClosureSlot(fn.slots[receiverSlot]))
      unknown.add(receiverSlot);
    let candidates = false;
    const write = (slot: number, known: KnownClosure | undefined): boolean => {
      if (unknown.has(slot)) return false;
      const previous = targets.get(slot);
      if (known === undefined) {
        unknown.add(slot);
        return true;
      }
      if (previous === undefined) {
        targets.set(slot, known);
        return true;
      }
      if (previous.target !== known.target) {
        unknown.add(slot);
        return true;
      }
      return false;
    };
    const local = new Map<number, KnownClosure>(),
      // Slot (+ 1) a reference/optional-reference value loads, for stores that copy another slot.
      loaded = new Map<number, number>(),
      // Absent optional-reference values (reference-none): storing absent into an
      // optional-reference slot never produces a closure at reference-value (it traps).
      absentValues = new Set<number>();
    for (const block of fn.blocks) {
      if (block === undefined) throw "closure block invariant";
      const exception = block.exception;
      if (exception !== undefined && isClosureSlot(fn.slots[exception.slot]))
        unknown.add(exception.slot);
      const term = block.terminator;
      // Reads of closure fields store their closure in the transfer slot;
      // writes and initializations only read `term.slot`.
      if (
        (term.kind === "record" ||
          term.kind === "record-cell" ||
          term.kind === "cell") &&
        term.operation === "read" &&
        isClosureSlot(fn.slots[term.slot])
      )
        write(
          term.slot,
          term.kind !== "cell" && isClosureSlot(fn.slots[term.slot])
            ? readField(term.record, term.field)
            : undefined,
        );
      for (const op of block.instructions) {
        if (op === undefined) throw "closure instruction invariant";
        if (visited >= budget) return undefined;
        visited++;
        if (op.kind === "function-new" && eligible(op.target))
          local.set(op.id, {
            target: op.target,
            environment: op.environment !== undefined,
          });
        else if (op.kind === "reference-none") absentValues.add(op.id);
        else if (
          op.kind === "reference-wrap" ||
          op.kind === "reference-value"
        ) {
          const directKnown = local.get(op.value);
          if (directKnown !== undefined) local.set(op.id, directKnown);
          const source = loaded.get(op.value);
          if (source !== undefined) loaded.set(op.id, source);
        } else if (op.kind === "record-read") {
          const fieldKnown = readField(op.record, op.field);
          if (fieldKnown !== undefined) local.set(op.id, fieldKnown);
        } else if (op.kind === "call") {
          const callId = op.id;
          if (callId !== undefined) {
            const retKnown = returnTargets.get(op.target);
            if (recordDeps && !seenReturnTargets.has(op.target)) {
              seenReturnTargets.add(op.target);
              if (returnReads === undefined) returnReads = [];
              returnReads.push(
                op.target,
                retKnown === undefined ? -1 : retKnown.target,
                retKnown !== undefined && retKnown.environment ? 1 : 0,
              );
            }
            if (retKnown !== undefined) local.set(callId, retKnown);
          }
        } else if (op.kind === "load" && isClosureSlot(fn.slots[op.slot]))
          loaded.set(op.id, op.slot + 1);
        else if (op.kind === "store" && isClosureSlot(fn.slots[op.slot])) {
          if (
            fn.slots[op.slot] === "optional-reference" &&
            absentValues.has(op.value)
          )
            continue;
          const source = loaded.get(op.value) ?? 0;
          // Storing a slot's own value back changes nothing.
          if (source - 1 === op.slot) continue;
          if (source !== 0) {
            // A copy (as an inlined callee's result reaches its caller's
            // variable): the slot holds what the source slot holds.
            const sources = copies.get(op.slot);
            if (sources === undefined) copies.set(op.slot, [source - 1]);
            else sources.push(source - 1);
          } else write(op.slot, local.get(op.value));
        } else if (op.kind === "call-indirect") candidates = true;
      }
    }
    // Copies take their sources' facts, to a fixpoint (facts only grow); a
    // source no write ever reaches holds its initial value: unknown.
    for (let changed = true; changed;) {
      changed = false;
      for (const [slot, sources] of copies) {
        if (unknown.has(slot)) continue;
        for (const source of sources) {
          if (visited >= budget) return undefined;
          visited++;
          const known = targets.get(source);
          if (
            unknown.has(source) ||
            (known === undefined && !copies.has(source))
          ) {
            unknown.add(slot);
            changed = true;
            break;
          }
          if (known !== undefined && targets.get(slot) === undefined) {
            targets.set(slot, known);
            changed = true;
          } else if (
            known !== undefined &&
            targets.get(slot)?.target !== known.target
          ) {
            unknown.add(slot);
            changed = true;
            break;
          }
        }
      }
    }
    // A copy of a copy cycle no closure write reaches is unknown too.
    for (const [slot] of copies)
      if (targets.get(slot) === undefined) unknown.add(slot);
    return {
      facts: { targets, unknown, candidates },
      params: paramReads,
      fields: fieldReads,
      returns: returnReads,
    };
  }
  // One unified bounded slot-fact cache serves both same-epoch consumers
  // (directCallers, activeRecordWriters, closureReturners) and cross-epoch
  // reuse (subsequent propagation epochs and the final rewrite scan).
  // Entries store the exact effective param/field/return answers consumed
  // (including absent answers) and validate both target and environment
  // before reuse across epochs, charging the original logical work.
  function slotFacts(fn: FunctionIR, retain: boolean): SlotFacts | undefined {
    const saved = slotFactsCache.get(fn.id);
    if (saved !== undefined) {
      let valid = saved.validatedEpoch === factEpoch;
      if (!valid) {
        valid = true;
        const params = saved.params;
        if (params !== undefined) {
          for (let i = 0; i < params.length; i += 3) {
            const paramIndex = params[i] ?? 0;
            const recTarget = params[i + 1] ?? -1;
            const recEnv = params[i + 2] ?? 0;
            if (
              !matchesTriple(recTarget, recEnv, paramTarget(fn.id, paramIndex))
            ) {
              valid = false;
              break;
            }
          }
        }
        const fields = saved.fields;
        if (valid && fields !== undefined) {
          for (let i = 0; i < fields.length; i += 3) {
            const key = fields[i] ?? 0;
            const recTarget = fields[i + 1] ?? -1;
            const recEnv = fields[i + 2] ?? 0;
            const current = unknownFields.has(key)
              ? undefined
              : fieldTargets.get(key);
            if (!matchesTriple(recTarget, recEnv, current)) {
              valid = false;
              break;
            }
          }
        }
        const returns = saved.returns;
        if (valid && returns !== undefined) {
          for (let i = 0; i < returns.length; i += 3) {
            const target = returns[i] ?? 0;
            const recTarget = returns[i + 1] ?? -1;
            const recEnv = returns[i + 2] ?? 0;
            if (!matchesTriple(recTarget, recEnv, returnTargets.get(target))) {
              valid = false;
              break;
            }
          }
        }
      }
      if (valid) {
        if (saved.work > budget - visited) return undefined;
        visited += saved.work;
        saved.validatedEpoch = factEpoch;
        return saved.facts;
      }
      slotFactsCache.delete(fn.id);
      slotFactsCacheWeight -= saved.weight;
    }
    const shouldRetain = closedRecords && retain;
    const before = visited;
    const computed = computeSlotFacts(fn, shouldRetain);
    if (computed === undefined) return undefined;
    if (shouldRetain) {
      const weight =
        computed.facts.targets.size +
        computed.facts.unknown.size +
        (computed.fields === undefined ? 0 : computed.fields.length / 3) +
        (computed.returns === undefined ? 0 : computed.returns.length / 3) +
        (computed.params === undefined ? 0 : computed.params.length / 3) +
        1;
      if (
        weight <= maxSlotFactsEntryWeight &&
        slotFactsCache.size < maxSlotFactsCacheEntries &&
        slotFactsCacheWeight + weight <= maxSlotFactsCacheWeight
      ) {
        slotFactsCache.set(fn.id, {
          facts: computed.facts,
          work: visited - before,
          weight,
          validatedEpoch: factEpoch,
          params: computed.params,
          fields: computed.fields,
          returns: computed.returns,
        });
        slotFactsCacheWeight += weight;
      }
    }
    return computed.facts;
  }
  // With closed records (no foreign code constructs or writes this module's
  // records), fields are written only by record-new arguments and record
  // (cell) writes and initializations (raw memory operations belong to the
  // trusted runtime). A field every write of which stores a closure of one
  // target (`fieldTargets`, keyed record * 65536 + field; others in
  // `unknownFields`) yields that closure when read: sibling closures calling
  // each other through their shared environment (or the cell boxes it
  // holds) devirtualize too. An absent record-new argument leaves a cell
  // field uninitialized, not written. Written values are known through
  // slots (whole-function facts) and earlier field facts, so a closure
  // copied from one environment into another (a function declaration
  // captured by value) stays known; facts only grow, to a fixpoint.
  const emptyKnownClosureMap = new Map<number, KnownClosure>();
  const cachedParamWrites = new Map<number, CachedClosureWrites>();
  const cachedFieldWrites = new Map<number, CachedClosureWrites>();
  const cachedReturnValues = new Map<number, KnownClosure>();
  let dirtyFn = new Uint8Array(fnCount);
  if (closedRecords) {
    // On round 0, field/param/return facts are empty so any function without a
    // local `function-new` can only write `undefined` to its target params and
    // reference fields; seed those contributions without running `slotFacts`.
    for (const fn of directCallers) {
      if (fn === undefined || hasLocalFnNew[fn.id] === 1) continue;
      const fnUnknown = new Set<number>();
      for (const block of fn.blocks) {
        if (block === undefined) throw "closure block invariant";
        for (const op of block.instructions) {
          if (op === undefined) throw "closure instruction invariant";
          if (op.kind !== "call" || isDirectOnlyInternal[op.target] !== 1)
            continue;
          const callee = module.functions[op.target];
          if (callee === undefined) continue;
          for (let k = 0; k < op.arguments.length; k++) {
            const pSlot = callee.parameters[k];
            if (pSlot !== undefined && isClosureSlot(callee.slots[pSlot]))
              fnUnknown.add(op.target * 65536 + k);
          }
        }
      }
      if (fnUnknown.size > 0)
        cachedParamWrites.set(fn.id, {
          targets: emptyKnownClosureMap,
          unknown: fnUnknown,
        });
    }
    for (const fn of activeRecordWriters) {
      if (fn === undefined || hasLocalFnNew[fn.id] === 1) continue;
      const fnUnknown = new Set<number>();
      for (const block of fn.blocks) {
        if (block === undefined) throw "closure block invariant";
        const absentIds = new Set<number>();
        const absentSlots = new Set<number>();
        for (const op of block.instructions) {
          if (op === undefined) throw "closure instruction invariant";
          if (op.kind === "reference-none") {
            absentIds.add(op.id);
            continue;
          }
          if (op.kind === "store" && isClosureSlot(fn.slots[op.slot])) {
            if (absentIds.has(op.value)) absentSlots.add(op.slot);
            else absentSlots.delete(op.slot);
            continue;
          }
          if (op.kind !== "record-new" || !isClosedRecord(op.record)) continue;
          const fields = recordLayouts[op.record]?.fields;
          for (let field = 0; field < op.arguments.length; field++) {
            const meta = fields?.[field];
            if (!isClosureSlot(meta?.type)) continue;
            const argument = op.arguments[field];
            if (argument === undefined && meta?.stateOffset !== undefined)
              continue;
            if (argument !== undefined && absentIds.has(argument)) continue;
            fnUnknown.add(op.record * 65536 + field);
          }
        }
        const term = block.terminator;
        if (
          (term.kind === "record" || term.kind === "record-cell") &&
          term.operation !== "read" &&
          isClosedRecord(term.record) &&
          isClosureField(term.record, term.field) &&
          !absentSlots.has(term.slot)
        )
          fnUnknown.add(term.record * 65536 + term.field);
      }
      if (fnUnknown.size > 0)
        cachedFieldWrites.set(fn.id, {
          targets: emptyKnownClosureMap,
          unknown: fnUnknown,
        });
    }
  }
  for (let round = 0; closedRecords && round < 8; round++) {
    for (const fn of directCallers) {
      if (fn === undefined) throw "closure function invariant";
      if (round === 0 ? hasLocalFnNew[fn.id] !== 1 : dirtyFn[fn.id] !== 1)
        continue;
      const own = slotFacts(fn, true);
      if (own === undefined) return undefined;
      const slotTarget = (slot: number): KnownClosure | undefined =>
        own.unknown.has(slot) ? undefined : own.targets.get(slot);
      const local = new Map<number, KnownClosure>(),
        stored = new Map<number, KnownClosure>(),
        storedStamp = new Uint32Array(fn.slots.length),
        fnTargets = new Map<number, KnownClosure>(),
        fnUnknown = new Set<number>();
      const recordParam = (
        key: number,
        known: KnownClosure | undefined,
      ): void => {
        if (fnUnknown.has(key)) return;
        if (known === undefined) {
          fnTargets.delete(key);
          fnUnknown.add(key);
          return;
        }
        const previous = fnTargets.get(key);
        if (previous === undefined) fnTargets.set(key, known);
        else if (previous.target !== known.target) {
          fnTargets.delete(key);
          fnUnknown.add(key);
        }
      };
      let blockStamp = 0;
      for (const block of fn.blocks) {
        if (block === undefined) throw "closure block invariant";
        blockStamp++;
        for (const op of block.instructions) {
          if (op === undefined) throw "closure instruction invariant";
          if (visited >= budget) return undefined;
          visited++;
          if (op.kind === "function-new" && eligible(op.target))
            local.set(op.id, {
              target: op.target,
              environment: op.environment !== undefined,
            });
          else if (op.kind === "record-read") {
            const fieldKnown = fieldTarget(op.record, op.field);
            if (fieldKnown !== undefined) local.set(op.id, fieldKnown);
          } else if (
            op.kind === "reference-wrap" ||
            op.kind === "reference-value"
          ) {
            const wrapped = local.get(op.value);
            if (wrapped !== undefined) local.set(op.id, wrapped);
          } else if (op.kind === "store" && isClosureSlot(fn.slots[op.slot])) {
            const value = local.get(op.value);
            if (value === undefined) stored.delete(op.slot);
            else stored.set(op.slot, value);
            storedStamp[op.slot] = blockStamp;
          } else if (op.kind === "load" && isClosureSlot(fn.slots[op.slot])) {
            const value =
              storedStamp[op.slot] === blockStamp
                ? stored.get(op.slot)
                : slotTarget(op.slot);
            if (value !== undefined) local.set(op.id, value);
          } else if (op.kind === "call") {
            const callId = op.id;
            if (callId !== undefined) {
              const retKnown = returnTargets.get(op.target);
              if (retKnown !== undefined) local.set(callId, retKnown);
            }
            if (isDirectOnlyInternal[op.target] === 1) {
              const callee = module.functions[op.target];
              if (callee !== undefined) {
                for (let k = 0; k < op.arguments.length; k++) {
                  const pSlot = callee.parameters[k];
                  if (
                    pSlot !== undefined &&
                    isClosureSlot(callee.slots[pSlot])
                  ) {
                    const argId = op.arguments[k];
                    recordParam(
                      op.target * 65536 + k,
                      argId === undefined ? undefined : local.get(argId),
                    );
                  }
                }
              }
            }
          }
        }
      }
      cachedParamWrites.set(fn.id, { targets: fnTargets, unknown: fnUnknown });
    }
    for (const fn of activeRecordWriters) {
      if (fn === undefined) throw "closure function invariant";
      if (round === 0 ? hasLocalFnNew[fn.id] !== 1 : dirtyFn[fn.id] !== 1)
        continue;
      const own = slotFacts(fn, true);
      if (own === undefined) return undefined;
      const slotTarget = (slot: number): KnownClosure | undefined =>
        own.unknown.has(slot) ? undefined : own.targets.get(slot);
      const local = new Map<number, KnownClosure>(),
        stored = new Map<number, KnownClosure>(),
        storedStamp = new Uint32Array(fn.slots.length),
        storedAbsent = new Uint32Array(fn.slots.length),
        fnTargets = new Map<number, KnownClosure>(),
        fnUnknown = new Set<number>();
      const recordField = (
        key: number,
        known: KnownClosure | undefined,
      ): void => {
        if (fnUnknown.has(key)) return;
        if (known === undefined) {
          fnTargets.delete(key);
          fnUnknown.add(key);
          return;
        }
        const previous = fnTargets.get(key);
        if (previous === undefined) fnTargets.set(key, known);
        else if (previous.target !== known.target) {
          fnTargets.delete(key);
          fnUnknown.add(key);
        }
      };
      let blockStamp = 0;
      for (const block of fn.blocks) {
        if (block === undefined) throw "closure block invariant";
        blockStamp++;
        const absentIds = new Set<number>();
        for (const op of block.instructions) {
          if (op === undefined) throw "closure instruction invariant";
          if (visited >= budget) return undefined;
          visited++;
          if (op.kind === "function-new" && eligible(op.target))
            local.set(op.id, {
              target: op.target,
              environment: op.environment !== undefined,
            });
          else if (op.kind === "reference-none") absentIds.add(op.id);
          else if (
            op.kind === "reference-wrap" ||
            op.kind === "reference-value"
          ) {
            const wrapped = local.get(op.value);
            if (wrapped !== undefined) local.set(op.id, wrapped);
          } else if (op.kind === "record-read") {
            const fieldKnown = fieldTarget(op.record, op.field);
            if (fieldKnown !== undefined) local.set(op.id, fieldKnown);
          } else if (op.kind === "call") {
            const callId = op.id;
            if (callId !== undefined) {
              const retKnown = returnTargets.get(op.target);
              if (retKnown !== undefined) local.set(callId, retKnown);
            }
          } else if (op.kind === "store" && isClosureSlot(fn.slots[op.slot])) {
            const value = local.get(op.value);
            if (value === undefined) stored.delete(op.slot);
            else stored.set(op.slot, value);
            storedStamp[op.slot] = blockStamp;
            storedAbsent[op.slot] = absentIds.has(op.value) ? blockStamp : 0;
          } else if (op.kind === "load" && isClosureSlot(fn.slots[op.slot])) {
            if (storedAbsent[op.slot] === blockStamp) {
              absentIds.add(op.id);
            } else {
              const value =
                storedStamp[op.slot] === blockStamp
                  ? stored.get(op.slot)
                  : slotTarget(op.slot);
              if (value !== undefined) local.set(op.id, value);
            }
          } else if (op.kind === "record-new" && isClosedRecord(op.record)) {
            const fields = recordLayouts[op.record]?.fields;
            for (let field = 0; field < op.arguments.length; field++) {
              const meta = fields?.[field];
              if (!isClosureSlot(meta?.type)) continue;
              const argument = op.arguments[field];
              if (argument === undefined && meta?.stateOffset !== undefined)
                continue;
              if (argument !== undefined && absentIds.has(argument)) continue;
              recordField(
                op.record * 65536 + field,
                argument === undefined ? undefined : local.get(argument),
              );
            }
          }
        }
        const term = block.terminator;
        if (
          (term.kind === "record" || term.kind === "record-cell") &&
          term.operation !== "read" &&
          isClosedRecord(term.record) &&
          isClosureField(term.record, term.field) &&
          storedAbsent[term.slot] !== blockStamp
        )
          recordField(
            term.record * 65536 + term.field,
            storedStamp[term.slot] === blockStamp
              ? stored.get(term.slot)
              : slotTarget(term.slot),
          );
      }
      cachedFieldWrites.set(fn.id, { targets: fnTargets, unknown: fnUnknown });
    }
    for (const fn of closureReturners) {
      if (fn === undefined) throw "closure function invariant";
      if (round === 0 ? hasLocalFnNew[fn.id] !== 1 : dirtyFn[fn.id] !== 1)
        continue;
      const own = slotFacts(fn, true);
      if (own === undefined) return undefined;
      const slotTarget = (slot: number): KnownClosure | undefined =>
        own.unknown.has(slot) ? undefined : own.targets.get(slot);
      let agreed: KnownClosure | undefined;
      let valid = true;
      for (const block of fn.blocks) {
        if (block === undefined) throw "closure block invariant";
        const term = block.terminator;
        if (term.kind !== "return") continue;
        const returnValue = term.value;
        if (returnValue === undefined) {
          valid = false;
          break;
        }
        const local = new Map<number, KnownClosure>();
        for (const op of block.instructions) {
          if (op === undefined) throw "closure instruction invariant";
          if (visited >= budget) return undefined;
          visited++;
          if (op.kind === "function-new" && eligible(op.target))
            local.set(op.id, {
              target: op.target,
              environment: op.environment !== undefined,
            });
          else if (op.kind === "record-read") {
            const fk = fieldTarget(op.record, op.field);
            if (fk !== undefined) local.set(op.id, fk);
          } else if (op.kind === "call") {
            const callId = op.id;
            if (callId !== undefined) {
              const rk = returnTargets.get(op.target);
              if (rk !== undefined) local.set(callId, rk);
            }
          } else if (
            op.kind === "reference-wrap" ||
            op.kind === "reference-value"
          ) {
            const w = local.get(op.value);
            if (w !== undefined) local.set(op.id, w);
          } else if (op.kind === "load" && isClosureSlot(fn.slots[op.slot])) {
            const sk = slotTarget(op.slot);
            if (sk !== undefined) local.set(op.id, sk);
          }
        }
        const ret = local.get(returnValue);
        if (ret === undefined) {
          valid = false;
          break;
        }
        if (agreed === undefined) agreed = ret;
        else if (agreed.target !== ret.target) {
          valid = false;
          break;
        }
      }
      if (valid && agreed !== undefined) cachedReturnValues.set(fn.id, agreed);
      else cachedReturnValues.delete(fn.id);
    }
    const nextParamTargets = new Map<number, KnownClosure>(),
      nextUnknownParams = new Set<number>();
    for (const key of staticUnknownParams)
      if (key !== undefined) nextUnknownParams.add(key);
    for (const fn of directCallers) {
      if (fn === undefined) throw "closure function invariant";
      const fnWrites = cachedParamWrites.get(fn.id);
      if (fnWrites === undefined) continue;
      for (const key of fnWrites.unknown)
        if (key !== undefined) nextUnknownParams.add(key);
      for (const [key, known] of fnWrites.targets) {
        if (nextUnknownParams.has(key)) continue;
        const previous = nextParamTargets.get(key);
        if (previous === undefined) nextParamTargets.set(key, known);
        else if (previous.target !== known.target) nextUnknownParams.add(key);
      }
    }
    const nextTargets = new Map<number, KnownClosure>(),
      nextUnknown = new Set<number>();
    for (const key of staticUnknownFields)
      if (key !== undefined) nextUnknown.add(key);
    for (const fn of activeRecordWriters) {
      if (fn === undefined) throw "closure function invariant";
      const fnWrites = cachedFieldWrites.get(fn.id);
      if (fnWrites === undefined) continue;
      for (const key of fnWrites.unknown)
        if (key !== undefined) nextUnknown.add(key);
      for (const [key, known] of fnWrites.targets) {
        if (nextUnknown.has(key)) continue;
        const previous = nextTargets.get(key);
        if (previous === undefined) nextTargets.set(key, known);
        else if (previous.target !== known.target) nextUnknown.add(key);
      }
    }
    const nextReturnTargets = new Map<number, KnownClosure>();
    for (const [key, known] of cachedReturnValues)
      nextReturnTargets.set(key, known);
    const nextDirty = new Uint8Array(fnCount);
    let anyFactChanged = false;
    const markFieldChanged = (key: number): void => {
      anyFactChanged = true;
      const readers = fieldReaders.get(key);
      if (readers !== undefined)
        for (const id of readers) if (id !== undefined) nextDirty[id] = 1;
    };
    const markParamChanged = (key: number): void => {
      anyFactChanged = true;
      const fnId = Math.floor(key / 65536);
      if (fnId >= 0 && fnId < fnCount) nextDirty[fnId] = 1;
    };
    const markReturnChanged = (callee: number): void => {
      anyFactChanged = true;
      const callers = returnCallers.get(callee);
      if (callers !== undefined)
        for (const id of callers) if (id !== undefined) nextDirty[id] = 1;
    };
    for (const [key, known] of nextTargets) {
      const nextEff = nextUnknown.has(key) ? undefined : known.target;
      const prevEff = unknownFields.has(key)
        ? undefined
        : fieldTargets.get(key)?.target;
      if (nextEff !== prevEff) markFieldChanged(key);
    }
    for (const [key, known] of fieldTargets) {
      if (nextTargets.has(key)) continue;
      const prevEff = unknownFields.has(key) ? undefined : known.target;
      if (prevEff !== undefined) markFieldChanged(key);
    }
    for (const [key, known] of nextParamTargets) {
      const nextEff = nextUnknownParams.has(key) ? undefined : known.target;
      const prevEff = unknownParams.has(key)
        ? undefined
        : paramTargets.get(key)?.target;
      if (nextEff !== prevEff) markParamChanged(key);
    }
    for (const [key, known] of paramTargets) {
      if (nextParamTargets.has(key)) continue;
      const prevEff = unknownParams.has(key) ? undefined : known.target;
      if (prevEff !== undefined) markParamChanged(key);
    }
    for (const [key, known] of nextReturnTargets) {
      if (returnTargets.get(key)?.target !== known.target)
        markReturnChanged(key);
    }
    for (const [key] of returnTargets) {
      if (!nextReturnTargets.has(key)) markReturnChanged(key);
    }
    // Advance to the next fact epoch; cached slot facts validate their
    // recorded param/field/return dependencies before cross-epoch reuse.
    fieldTargets = nextTargets;
    unknownFields = nextUnknown;
    paramTargets = nextParamTargets;
    unknownParams = nextUnknownParams;
    returnTargets = nextReturnTargets;
    dirtyFn = nextDirty;
    factEpoch++;
    if (!anyFactChanged) break;
  }
  const liveSourceFn = new Uint8Array(fnCount);
  for (let i = 0; i < fnCount; i++) liveSourceFn[i] = hasLocalFnNew[i] ?? 0;
  if (closedRecords) {
    for (const [key] of fieldTargets) {
      if (unknownFields.has(key)) continue;
      const readers = fieldReaders.get(key);
      if (readers !== undefined)
        for (const id of readers) if (id !== undefined) liveSourceFn[id] = 1;
    }
    for (const [key] of paramTargets) {
      if (unknownParams.has(key)) continue;
      const fnId = Math.floor(key / 65536);
      if (fnId >= 0 && fnId < fnCount) liveSourceFn[fnId] = 1;
    }
    for (const [callee] of returnTargets) {
      const callers = returnCallers.get(callee);
      if (callers !== undefined)
        for (const id of callers) if (id !== undefined) liveSourceFn[id] = 1;
    }
  }
  function isCompatibleTarget(
    op: IndirectCallOp,
    target: FunctionIR | undefined,
    witness: FunctionIR | undefined,
    closure: KnownClosure,
  ): boolean {
    if (target === undefined || witness === undefined) return false;
    if (op.discardResult === true && target.returnType !== "void") return false;
    if (
      op.discardResult !== true &&
      (op.id === undefined
        ? target.returnType !== "void"
        : target.returnType !== witness.returnType)
    )
      return false;
    const arityMatches =
      op.prefixArity === true &&
      target.scriptEntry !== true &&
      witness.scriptEntry !== true
        ? target.parameters.length <= op.arguments.length
        : target.parameters.length === op.arguments.length;
    if (
      !arityMatches ||
      (target.closureEnvironment === undefined) === closure.environment ||
      (target.receiverSlot === undefined) !== (op.receiver === undefined)
    )
      return false;
    for (let k = 0; k < target.parameters.length; k++) {
      const targetSlot = target.parameters[k],
        witnessSlot = witness.parameters[k];
      if (
        targetSlot === undefined ||
        witnessSlot === undefined ||
        target.slots[targetSlot] !== witness.slots[witnessSlot]
      )
        return false;
    }
    return true;
  }

  // Phase 1: bounded closure-argument specialization. For direct-only internal
  // callees whose closure parameter(s) are invoked indirectly in a loop, at
  // multiple sites, or across self-recursion, and whose callers pass distinct
  // known closures, clone the callee per distinct target tuple (within strict
  // per-callee and module-growth budgets) and retarget matching call sites.
  const workingFunctions: FunctionIR[] = module.functions.slice();
  const retargetedCalls = new Map<number, Map<number, Map<number, number>>>();
  let specializedCount = 0,
    skippedCount = 0;

  if (closedRecords) {
    const maxClonesPerCallee =
      specLimits?.maxClonesPerCallee ?? defaultMaxClonesPerCallee;
    const maxCalleeInsts =
      specLimits?.maxCalleeInstructions ?? defaultMaxCalleeInstructions;
    const specializable = new Map<number, SpecializableCalleeInfo>();

    for (let id = 0; id < fnCount; id++) {
      const callee = module.functions[id];
      if (
        callee === undefined ||
        isSpecCandidate[id] !== 1 ||
        hasCallIndirect[id] !== 1
      )
        continue;

      let instCount = 0;
      const writtenSlots = new Uint8Array(callee.slots.length);
      for (const block of callee.blocks) {
        if (block === undefined) throw "closure block invariant";
        instCount += block.instructions.length;
        if (visited >= budget) return undefined;
        visited += block.instructions.length;
        if (block.exception !== undefined)
          writtenSlots[block.exception.slot] = 1;
        const term = block.terminator;
        if (
          (term.kind === "record" ||
            term.kind === "record-cell" ||
            term.kind === "cell") &&
          term.operation === "read"
        )
          writtenSlots[term.slot] = 1;
        for (const op of block.instructions) {
          if (op === undefined) throw "closure instruction invariant";
          if (op.kind === "store") writtenSlots[op.slot] = 1;
        }
      }
      if (instCount > maxCalleeInsts) continue;

      // Candidate closure parameters: never overwritten inside `callee` and not
      // already collapsed to a single target by `paramTargets`.
      const candidateParams: number[] = [];
      for (let p = 0; p < callee.parameters.length; p++) {
        const pSlot = callee.parameters[p];
        if (
          pSlot !== undefined &&
          isClosureSlot(callee.slots[pSlot]) &&
          writtenSlots[pSlot] === 0 &&
          paramTarget(id, p) === undefined
        )
          candidateParams.push(p);
      }
      if (candidateParams.length === 0) continue;

      // Build copy-only alias groups for closure slots in `callee`: a slot whose
      // every write copies a single other closure slot.
      const copySources = new Map<number, Set<number>>();
      const nonCopyWritten = new Uint8Array(callee.slots.length);
      for (const block of callee.blocks) {
        if (block === undefined) continue;
        if (block.exception !== undefined)
          nonCopyWritten[block.exception.slot] = 1;
        const term = block.terminator;
        if (
          (term.kind === "record" ||
            term.kind === "record-cell" ||
            term.kind === "cell") &&
          term.operation === "read"
        )
          nonCopyWritten[term.slot] = 1;
        const loadedFrom = new Map<number, number>();
        for (const op of block.instructions) {
          if (op === undefined) continue;
          if (op.kind === "load" && isClosureSlot(callee.slots[op.slot])) {
            loadedFrom.set(op.id, op.slot);
          } else if (
            op.kind === "reference-wrap" ||
            op.kind === "reference-value"
          ) {
            const src = loadedFrom.get(op.value);
            if (src !== undefined) loadedFrom.set(op.id, src);
          } else if (
            op.kind === "store" &&
            isClosureSlot(callee.slots[op.slot])
          ) {
            const src = loadedFrom.get(op.value);
            if (src === undefined) {
              nonCopyWritten[op.slot] = 1;
            } else if (src !== op.slot) {
              let set = copySources.get(op.slot);
              if (set === undefined) {
                set = new Set<number>();
                copySources.set(op.slot, set);
              }
              set.add(src);
            }
          }
        }
      }

      // Trace each closure slot to the unique parameter slot it purely aliases.
      const slotOriginParam = new Map<number, number>();
      for (const p of candidateParams) {
        const pSlot = callee.parameters[p];
        if (pSlot !== undefined) slotOriginParam.set(pSlot, p);
      }
      for (let changedAlias = true; changedAlias;) {
        changedAlias = false;
        for (const [slot, srcs] of copySources) {
          if (nonCopyWritten[slot] === 1 || slotOriginParam.has(slot)) continue;
          let origin: number | undefined;
          let allSame = true;
          for (const src of srcs) {
            const srcOrigin = slotOriginParam.get(src);
            if (srcOrigin === undefined) {
              allSame = false;
              break;
            }
            if (origin === undefined) origin = srcOrigin;
            else if (origin !== srcOrigin) {
              allSame = false;
              break;
            }
          }
          if (allSame && origin !== undefined) {
            slotOriginParam.set(slot, origin);
            changedAlias = true;
          }
        }
      }

      const loopForest = naturalLoops(callee, Math.max(1, budget - visited));
      if (loopForest === undefined) return undefined;
      visited += loopForest.visited;
      const inLoopBlocks = new Set<number>();
      for (const loop of loopForest.loops) {
        if (loop === undefined) continue;
        for (const bid of loop.body) inLoopBlocks.add(bid);
      }

      const sitesByParam = new Map<number, IndirectCallOp[]>();
      const inLoopByParam = new Set<number>();
      const recDisqualified = new Set<number>();
      let hasSelfRecursion = false;

      for (const block of callee.blocks) {
        if (block === undefined) continue;
        const valParam = new Map<number, number>();
        for (const op of block.instructions) {
          if (op === undefined) continue;
          if (op.kind === "load") {
            const p = slotOriginParam.get(op.slot);
            if (p !== undefined) valParam.set(op.id, p);
          } else if (
            op.kind === "reference-wrap" ||
            op.kind === "reference-value"
          ) {
            const p = valParam.get(op.value);
            if (p !== undefined) valParam.set(op.id, p);
          } else if (
            op.kind === "call-indirect" &&
            op.scriptArguments === undefined
          ) {
            const p = valParam.get(op.callee);
            if (p !== undefined) {
              let list = sitesByParam.get(p);
              if (list === undefined) {
                list = [];
                sitesByParam.set(p, list);
              }
              list.push(op);
              if (inLoopBlocks.has(block.id)) inLoopByParam.add(p);
            }
          } else if (op.kind === "call" && op.target === id) {
            hasSelfRecursion = true;
            for (const p of candidateParams) {
              const argId = op.arguments[p];
              if (argId === undefined || valParam.get(argId) !== p)
                recDisqualified.add(p);
            }
          }
        }
      }

      const hotParamSites = new Map<number, readonly IndirectCallOp[]>();
      for (const [p, sites] of sitesByParam) {
        if (recDisqualified.has(p)) continue;
        if (
          inLoopByParam.has(p) ||
          sites.length >= 2 ||
          (hasSelfRecursion && sites.length >= 1)
        )
          hotParamSites.set(p, sites);
      }
      if (hotParamSites.size > 0) {
        specializable.set(id, {
          fn: callee,
          instCount,
          hasSelfRecursion,
          paramSites: hotParamSites,
        });
      }
    }

    if (specializable.size > 0) {
      let totalModuleInsts = 0;
      const existingClonesPerCallee = new Map<number, number>();
      for (const fn of module.functions) {
        if (fn === undefined) continue;
        for (const block of fn.blocks)
          if (block !== undefined)
            totalModuleInsts += block.instructions.length;
        const specIdx = fn.name.indexOf("$spec$");
        if (specIdx > 0) {
          const origId = byName.get(fn.name.slice(0, specIdx));
          if (origId !== undefined)
            existingClonesPerCallee.set(
              origId,
              (existingClonesPerCallee.get(origId) ?? 0) + 1,
            );
        }
      }
      const maxClonedInstructions =
        specLimits?.maxClonedInstructions ??
        Math.max(
          defaultModuleGrowthFloor,
          Math.floor(totalModuleInsts * defaultModuleGrowthRatio),
        );

      // Collect per-call-site tuples in deterministic caller/block/inst order.
      const bucketsByCallee = new Map<number, Map<string, SpecTupleBucket>>();
      for (const caller of specCallers) {
        if (caller === undefined) continue;
        let callsSpecializable = false;
        for (const block of caller.blocks) {
          if (block === undefined) continue;
          for (const op of block.instructions) {
            if (
              op !== undefined &&
              op.kind === "call" &&
              specializable.has(op.target)
            ) {
              callsSpecializable = true;
              break;
            }
          }
          if (callsSpecializable) break;
        }
        if (!callsSpecializable) continue;

        const own = slotFacts(caller, true);
        if (own === undefined) return undefined;
        const slotTarget = (slot: number): KnownClosure | undefined =>
          own.unknown.has(slot) ? undefined : own.targets.get(slot);
        const local = new Map<number, KnownClosure>(),
          stored = new Map<number, KnownClosure>(),
          storedStamp = new Uint32Array(caller.slots.length);
        let blockStamp = 0;

        for (let bIdx = 0; bIdx < caller.blocks.length; bIdx++) {
          const block = caller.blocks[bIdx];
          if (block === undefined) throw "closure block invariant";
          blockStamp++;
          for (let iIdx = 0; iIdx < block.instructions.length; iIdx++) {
            const op = block.instructions[iIdx];
            if (op === undefined) throw "closure instruction invariant";
            if (visited >= budget) return undefined;
            visited++;
            if (op.kind === "function-new" && eligible(op.target))
              local.set(op.id, {
                target: op.target,
                environment: op.environment !== undefined,
              });
            else if (op.kind === "record-read") {
              const fk = fieldTarget(op.record, op.field);
              if (fk !== undefined) local.set(op.id, fk);
            } else if (
              op.kind === "reference-wrap" ||
              op.kind === "reference-value"
            ) {
              const w = local.get(op.value);
              if (w !== undefined) local.set(op.id, w);
            } else if (
              op.kind === "store" &&
              isClosureSlot(caller.slots[op.slot])
            ) {
              const v = local.get(op.value);
              if (v === undefined) stored.delete(op.slot);
              else stored.set(op.slot, v);
              storedStamp[op.slot] = blockStamp;
            } else if (
              op.kind === "load" &&
              isClosureSlot(caller.slots[op.slot])
            ) {
              const v =
                storedStamp[op.slot] === blockStamp
                  ? stored.get(op.slot)
                  : slotTarget(op.slot);
              if (v !== undefined) local.set(op.id, v);
            } else if (op.kind === "call") {
              const callId = op.id;
              if (callId !== undefined) {
                const rk = returnTargets.get(op.target);
                if (rk !== undefined) local.set(callId, rk);
              }
              const info = specializable.get(op.target);
              if (info === undefined) continue;
              const resolved = new Map<number, KnownClosure>();
              let allEnvFree = true;
              const keyParts: string[] = [];
              for (const [p, sites] of info.paramSites) {
                const argId = op.arguments[p];
                const knownArg =
                  argId === undefined ? undefined : local.get(argId);
                if (knownArg === undefined) continue;
                const targetFn = module.functions[knownArg.target];
                let compatible = false;
                for (const site of sites) {
                  if (
                    isCompatibleTarget(
                      site,
                      targetFn,
                      module.functions[site.target],
                      knownArg,
                    )
                  ) {
                    compatible = true;
                    break;
                  }
                }
                if (!compatible) continue;
                resolved.set(p, knownArg);
                if (knownArg.environment) allEnvFree = false;
                keyParts.push(
                  "p" +
                    String(p) +
                    "_t" +
                    String(knownArg.target) +
                    (knownArg.environment ? "e" : ""),
                );
              }
              if (resolved.size === 0) continue;
              const tupleKey = keyParts.join("_");
              let calleeBuckets = bucketsByCallee.get(op.target);
              if (calleeBuckets === undefined) {
                calleeBuckets = new Map<string, SpecTupleBucket>();
                bucketsByCallee.set(op.target, calleeBuckets);
              }
              let bucket = calleeBuckets.get(tupleKey);
              if (bucket === undefined) {
                bucket = {
                  calleeInfo: info,
                  key: tupleKey,
                  params: resolved,
                  allEnvFree,
                  sites: [],
                };
                calleeBuckets.set(tupleKey, bucket);
              }
              bucket.sites.push({
                callerId: caller.id,
                blockIndex: bIdx,
                instIndex: iIdx,
              });
            }
          }
        }
      }

      // Select specializations deterministically: environment-free first, then
      // highest site count, then ascending (callee.id, key).
      const addRetarget = (site: SpecCallSite, cloneId: number): void => {
        let byBlock = retargetedCalls.get(site.callerId);
        if (byBlock === undefined) {
          byBlock = new Map<number, Map<number, number>>();
          retargetedCalls.set(site.callerId, byBlock);
        }
        let byInst = byBlock.get(site.blockIndex);
        if (byInst === undefined) {
          byInst = new Map<number, number>();
          byBlock.set(site.blockIndex, byInst);
        }
        byInst.set(site.instIndex, cloneId);
      };

      const calleeIds: number[] = [];
      for (const [cid] of bucketsByCallee) calleeIds.push(cid);
      calleeIds.sort((a, b) => a - b);
      const pendingNew: SpecTupleBucket[] = [];
      for (const calleeId of calleeIds) {
        const calleeBuckets = bucketsByCallee.get(calleeId);
        if (calleeBuckets === undefined) continue;
        const sorted: SpecTupleBucket[] = [];
        for (const [, b] of calleeBuckets) sorted.push(b);
        sorted.sort((a, b) => {
          if (a.allEnvFree !== b.allEnvFree) return a.allEnvFree ? -1 : 1;
          if (a.sites.length !== b.sites.length)
            return b.sites.length - a.sites.length;
          return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
        });
        let clonesUsed = existingClonesPerCallee.get(calleeId) ?? 0;
        for (const bucket of sorted) {
          const specName = bucket.calleeInfo.fn.name + "$spec$" + bucket.key;
          const existingId = byName.get(specName);
          if (existingId !== undefined) {
            for (const site of bucket.sites) addRetarget(site, existingId);
            continue;
          }
          if (clonesUsed >= maxClonesPerCallee) {
            skippedCount++;
            if (remarks !== undefined) {
              const firstBlock =
                bucket.calleeInfo.fn.blocks[bucket.calleeInfo.fn.entry];
              remarks({
                pass: "devirtualize-closures",
                outcome: "missed",
                function: bucket.calleeInfo.fn.name,
                start: firstBlock?.terminator.start ?? 0,
                end: firstBlock?.terminator.end ?? 0,
                message:
                  "closure-argument specialization skipped for " +
                  specName +
                  ": per-callee clone limit (" +
                  String(maxClonesPerCallee) +
                  ") reached",
              });
            }
            continue;
          }
          clonesUsed++;
          pendingNew.push(bucket);
        }
      }

      // Global deterministic prioritization for the module-growth budget.
      pendingNew.sort((a, b) => {
        if (a.allEnvFree !== b.allEnvFree) return a.allEnvFree ? -1 : 1;
        if (a.sites.length !== b.sites.length)
          return b.sites.length - a.sites.length;
        if (a.calleeInfo.fn.id !== b.calleeInfo.fn.id)
          return a.calleeInfo.fn.id - b.calleeInfo.fn.id;
        return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
      });

      let clonedInstructions = 0;
      for (const bucket of pendingNew) {
        const callee = bucket.calleeInfo.fn;
        const specName = callee.name + "$spec$" + bucket.key;
        if (
          clonedInstructions + bucket.calleeInfo.instCount >
          maxClonedInstructions
        ) {
          skippedCount++;
          if (remarks !== undefined) {
            const firstBlock = callee.blocks[callee.entry];
            remarks({
              pass: "devirtualize-closures",
              outcome: "missed",
              function: callee.name,
              start: firstBlock?.terminator.start ?? 0,
              end: firstBlock?.terminator.end ?? 0,
              message:
                "closure-argument specialization skipped for " +
                specName +
                ": module instruction growth budget (" +
                String(maxClonedInstructions) +
                ") reached",
            });
          }
          continue;
        }
        const cloneId = workingFunctions.length;
        let cloneBlocks: readonly Block[] = callee.blocks;
        if (bucket.calleeInfo.hasSelfRecursion) {
          const rewrittenBlocks: Block[] = [];
          for (const blk of callee.blocks) {
            if (blk === undefined) throw "closure block invariant";
            let insts: Instruction[] | undefined;
            for (let i = 0; i < blk.instructions.length; i++) {
              const op = blk.instructions[i];
              if (op === undefined) throw "closure instruction invariant";
              if (op.kind === "call" && op.target === callee.id) {
                if (insts === undefined) insts = blk.instructions.slice(0, i);
                insts.push({ ...op, target: cloneId });
              } else if (insts !== undefined) {
                insts.push(op);
              }
            }
            rewrittenBlocks.push(
              insts === undefined ? blk : { ...blk, instructions: insts },
            );
          }
          cloneBlocks = rewrittenBlocks;
        }
        const cloneFn: FunctionIR = {
          id: cloneId,
          name: specName,
          exported: false,
          parameters: callee.parameters.slice(),
          slots: callee.slots.slice(),
          returnType: callee.returnType,
          entry: callee.entry,
          blocks: cloneBlocks,
          ...(callee.debug === undefined ? {} : { debug: callee.debug }),
        };
        workingFunctions.push(cloneFn);
        byName.set(specName, cloneId);
        cloneParamTargets.set(cloneId, bucket.params);
        for (const site of bucket.sites) addRetarget(site, cloneId);
        clonedInstructions += bucket.calleeInfo.instCount;
        specializedCount++;
        if (remarks !== undefined) {
          const firstBlock = callee.blocks[callee.entry];
          remarks({
            pass: "devirtualize-closures",
            outcome: "applied",
            function: callee.name,
            start: firstBlock?.terminator.start ?? 0,
            end: firstBlock?.terminator.end ?? 0,
            message:
              "specialized " +
              callee.name +
              " as " +
              specName +
              " for " +
              String(bucket.sites.length) +
              " call site(s)",
          });
        }
      }
    }
  }
  workingFunctionCount = workingFunctions.length;

  const functions: FunctionIR[] = [];
  for (const fn of workingFunctions) {
    if (fn === undefined) throw "closure function invariant";
    const isSpecClone = fn.id >= fnCount;
    const siteRemaps = retargetedCalls.get(fn.id);
    const checkDeadEnv =
      closedRecords &&
      !isSpecClone &&
      hasFunctionEnv[fn.id] === 1 &&
      liveSourceFn[fn.id] === 1;
    const needsDevirt =
      isSpecClone ||
      checkDeadEnv ||
      (hasCallIndirect[fn.id] === 1 &&
        (remarks !== undefined || liveSourceFn[fn.id] === 1));
    if (!needsDevirt) {
      if (siteRemaps === undefined) {
        functions.push(fn);
        continue;
      }
      // Fast path: caller only needs direct call sites retargeted to clones.
      const remappedBlocks: Block[] = [];
      for (let bIdx = 0; bIdx < fn.blocks.length; bIdx++) {
        const block = fn.blocks[bIdx];
        if (block === undefined) throw "closure block invariant";
        const instRemaps = siteRemaps.get(bIdx);
        if (instRemaps === undefined) {
          remappedBlocks.push(block);
          continue;
        }
        const insts: Instruction[] = [];
        for (let iIdx = 0; iIdx < block.instructions.length; iIdx++) {
          const op = block.instructions[iIdx];
          if (op === undefined) throw "closure instruction invariant";
          if (visited >= budget) return undefined;
          visited++;
          const nextTarget = instRemaps.get(iIdx);
          if (nextTarget !== undefined && op.kind === "call") {
            insts.push({ ...op, target: nextTarget });
            rewritten++;
          } else {
            insts.push(op);
          }
        }
        remappedBlocks.push({ ...block, instructions: insts });
      }
      functions.push({ ...fn, blocks: remappedBlocks });
      continue;
    }
    const own = slotFacts(fn, false);
    if (own === undefined) return undefined;
    const slotTargets = own.targets,
      unknown = own.unknown,
      candidates = own.candidates;
    if (!candidates && !checkDeadEnv && siteRemaps === undefined) {
      functions.push(fn);
      continue;
    }
    let nextValue = 0;
    for (const block of fn.blocks) {
      if (block === undefined) throw "closure block invariant";
      for (const op of block.instructions) {
        if (op === undefined) throw "closure instruction invariant";
        const id = instructionResult(op);
        if (id !== undefined && id >= nextValue) nextValue = id + 1;
      }
    }
    let changed = false;
    const blocks: Block[] = [],
      known = new Map<number, KnownClosure>(),
      fnNewEnv = new Map<number, number>(),
      devirtBlocks = new Set<number>(),
      blockRefIds = new Set<number>(),
      wrappedRef = new Map<number, number>(),
      slotWrappedRef = new Map<number, number>();
    for (let bIdx = 0; bIdx < fn.blocks.length; bIdx++) {
      const block = fn.blocks[bIdx];
      if (block === undefined) throw "closure block invariant";
      if (blockRefIds.size > 0) blockRefIds.clear();
      if (wrappedRef.size > 0) wrappedRef.clear();
      if (slotWrappedRef.size > 0) slotWrappedRef.clear();
      const instRemaps = siteRemaps?.get(bIdx);
      let instructions: Instruction[] | undefined;
      for (let i = 0; i < block.instructions.length; i++) {
        const op = block.instructions[i];
        if (op === undefined) throw "closure instruction invariant";
        if (visited >= budget) return undefined;
        visited++;
        if (op.kind === "function-new") {
          blockRefIds.add(op.id);
          if (eligible(op.target)) {
            known.set(op.id, {
              target: op.target,
              environment: op.environment !== undefined,
            });
            if (op.environment !== undefined)
              fnNewEnv.set(op.id, op.environment);
          }
        } else if (op.kind === "record-new" || op.kind === "error-new") {
          blockRefIds.add(op.id);
        } else if (op.kind === "record-read") {
          if (isReferenceField(op.record, op.field)) blockRefIds.add(op.id);
          const fieldKnown = fieldTarget(op.record, op.field);
          if (fieldKnown !== undefined) known.set(op.id, fieldKnown);
        } else if (op.kind === "call") {
          const callId = op.id;
          if (callId !== undefined) {
            if (module.functions[op.target]?.returnType === "reference")
              blockRefIds.add(callId);
            const retKnown = returnTargets.get(op.target);
            if (retKnown !== undefined) known.set(callId, retKnown);
          }
          if (slotWrappedRef.size > 0) slotWrappedRef.clear();
          const nextTarget = instRemaps?.get(i);
          if (nextTarget !== undefined) {
            if (instructions === undefined)
              instructions = block.instructions.slice(0, i);
            instructions.push({ ...op, target: nextTarget });
            rewritten++;
            changed = true;
            continue;
          }
        } else if (
          op.kind === "reference-wrap" ||
          op.kind === "reference-value"
        ) {
          if (
            op.kind === "reference-value" &&
            (op.type === undefined || op.type === "reference")
          )
            blockRefIds.add(op.id);
          const wrapped = known.get(op.value);
          if (wrapped !== undefined) known.set(op.id, wrapped);
        } else if (op.kind === "general-value") {
          if (op.type === "reference") blockRefIds.add(op.id);
        } else if (op.kind === "general-wrap") {
          if (blockRefIds.has(op.value)) wrappedRef.set(op.id, op.value);
        } else if (op.kind === "load") {
          const slotType = fn.slots[op.slot];
          if (slotType === "reference") blockRefIds.add(op.id);
          else if (slotType === "general") {
            const refId = slotWrappedRef.get(op.slot);
            if (refId !== undefined) wrappedRef.set(op.id, refId);
          }
          if (isClosureSlot(slotType)) {
            const slotKnown = slotTargets.get(op.slot);
            if (slotKnown !== undefined && !unknown.has(op.slot))
              known.set(op.id, slotKnown);
          }
        } else if (op.kind === "store") {
          if (fn.slots[op.slot] === "general") {
            const refId = wrappedRef.get(op.value);
            if (refId !== undefined) slotWrappedRef.set(op.slot, refId);
            else slotWrappedRef.delete(op.slot);
          }
        } else if (op.kind === "call-indirect") {
          if (
            op.id !== undefined &&
            module.functions[op.target]?.returnType === "reference"
          )
            blockRefIds.add(op.id);
          if (slotWrappedRef.size > 0) slotWrappedRef.clear();
        } else if (op.kind === "host-call" || instructionMayThrow(op)) {
          if (slotWrappedRef.size > 0) slotWrappedRef.clear();
        }
        if (instructions !== undefined) instructions.push(op);
        if (op.kind !== "call-indirect" || op.scriptArguments !== undefined)
          continue;
        const closure = known.get(op.callee);
        if (closure === undefined) {
          if (remarks !== undefined)
            remarks({
              pass: "devirtualize-closures",
              outcome: "missed",
              function: fn.name,
              start: op.start,
              end: op.end,
              message:
                "indirect call stays indirect: callee is not a closure known in this function",
            });
          continue;
        }
        const target = module.functions[closure.target];
        const witness = module.functions[op.target];
        // A void witness can discard a value, but a direct call still has
        // to model the target's actual result in IR.
        if (op.discardResult === true && target?.returnType !== "void")
          continue;
        // The direct call defines the call's result as the target returns
        // it: the result shapes must agree exactly.
        const expected = module.functions[op.target]?.returnType;
        if (
          target !== undefined &&
          op.discardResult !== true &&
          (op.id === undefined
            ? target.returnType !== "void"
            : target.returnType !== expected)
        ) {
          if (remarks !== undefined)
            remarks({
              pass: "devirtualize-closures",
              outcome: "missed",
              function: fn.name,
              start: op.start,
              end: op.end,
              message:
                "indirect call stays indirect: " +
                target.name +
                " returns " +
                target.returnType +
                ", the call expects " +
                (op.id === undefined
                  ? "void"
                  : expected === undefined
                    ? "an unknown result"
                    : expected),
            });
          continue;
        }
        const arityMatches =
          target !== undefined &&
          witness !== undefined &&
          (op.prefixArity === true &&
          target.scriptEntry !== true &&
          witness.scriptEntry !== true
            ? target.parameters.length <= op.arguments.length
            : target.parameters.length === op.arguments.length);
        if (
          target === undefined ||
          witness === undefined ||
          !arityMatches ||
          (target.closureEnvironment === undefined) === closure.environment ||
          (target.receiverSlot === undefined) !== (op.receiver === undefined)
        ) {
          if (remarks !== undefined)
            remarks({
              pass: "devirtualize-closures",
              outcome: "missed",
              function: fn.name,
              start: op.start,
              end: op.end,
              message:
                "indirect call stays indirect: " +
                (target === undefined
                  ? "unknown target"
                  : !arityMatches
                    ? target.name +
                      " takes " +
                      String(target.parameters.length) +
                      " parameters, the call passes " +
                      String(op.arguments.length)
                    : target.name + " environment or receiver shape differs"),
            });
          continue;
        }
        let paramMismatch = false;
        for (let k = 0; k < target.parameters.length; k++) {
          const targetSlot = target.parameters[k],
            witnessSlot = witness.parameters[k];
          if (
            targetSlot === undefined ||
            witnessSlot === undefined ||
            target.slots[targetSlot] !== witness.slots[witnessSlot]
          ) {
            paramMismatch = true;
            break;
          }
        }
        if (paramMismatch) continue;
        // A method's twin takes the call's receiver as a parameter. When the
        // receiver is a `general-wrap` of a proven `"reference"` and the target
        // only inspects/unboxes its receiver as an object reference, call the
        // `$direct$ref` twin with the raw reference directly.
        const receiver = op.receiver;
        const unwrappedReceiver =
          receiver === undefined ? undefined : wrappedRef.get(receiver);
        const useRefTwin =
          unwrappedReceiver !== undefined &&
          target.receiverSlot !== undefined &&
          isRefTwinEligible(target);
        const callee = useRefTwin
          ? directRef(closure.target)
          : direct(closure.target);
        if (callee === undefined) continue;
        if (instructions === undefined)
          instructions = block.instructions.slice(0, i);
        else instructions.pop();
        // All caller argument expressions were already evaluated in source
        // order before this call; a shorter-arity direct target takes only its
        // matching prefix.
        const args = op.arguments.slice(0, target.parameters.length);
        if (receiver !== undefined)
          args.push(
            useRefTwin && unwrappedReceiver !== undefined
              ? unwrappedReceiver
              : receiver,
          );
        const passEnvironment =
          closure.environment && analyzeClosureEnv(target).needsEnv;
        if (passEnvironment) {
          const directEnv = fnNewEnv.get(op.callee);
          if (directEnv !== undefined) {
            args.push(directEnv);
          } else {
            const optional = nextValue++,
              environment = nextValue++;
            instructions.push({
              kind: "function-environment",
              id: optional,
              callee: op.callee,
              start: op.start,
              end: op.end,
            });
            instructions.push({
              kind: "reference-value",
              id: environment,
              value: optional,
              start: op.start,
              end: op.end,
            });
            args.push(environment);
          }
        }
        instructions.push({
          kind: "call",
          id: op.id,
          target: callee,
          arguments: args,
          start: op.start,
          end: op.end,
          ...(op.inline === undefined ? {} : { inline: op.inline }),
        });
        devirtBlocks.add(block.id);
        rewritten++;
        changed = true;
        if (remarks !== undefined)
          remarks({
            pass: "devirtualize-closures",
            outcome: "applied",
            function: fn.name,
            start: op.start,
            end: op.end,
            message:
              "indirect call devirtualized to " +
              target.name +
              (useRefTwin ? " (reference receiver)" : "") +
              (closure.environment ? " (environment passed explicitly)" : ""),
          });
      }
      blocks.push(
        instructions === undefined ? block : { ...block, instructions },
      );
    }
    let needsCompact = false;
    // Tail-merge devirtualized hierarchy arms that call the same direct twin
    // with identical arguments, receiver, result store, and continuation so the
    // inliner sees one call site instead of one per class arm.
    if (devirtBlocks.size >= 2) {
      const byKey = new Map<string, number>();
      const redirect = new Map<number, number>();
      for (const blockId of devirtBlocks) {
        const block = blocks[blockId];
        if (block === undefined || block.id === fn.entry) continue;
        const trimmed = trimDeadPureOps(block);
        if (trimmed !== block) blocks[blockId] = trimmed;
        const key = tailMergeCallBlockKey(trimmed);
        if (key === undefined) continue;
        const canonical = byKey.get(key);
        if (canonical === undefined) byKey.set(key, blockId);
        else redirect.set(blockId, canonical);
      }
      if (redirect.size > 0) {
        for (let b = 0; b < blocks.length; b++) {
          const block = blocks[b];
          if (block === undefined) continue;
          const nextTerm = redirectTerminator(block.terminator, redirect);
          const ex = block.exception;
          const nextExTarget =
            ex === undefined ? undefined : redirect.get(ex.target);
          if (nextTerm !== block.terminator || nextExTarget !== undefined) {
            blocks[b] =
              ex === undefined || nextExTarget === undefined
                ? { ...block, terminator: nextTerm }
                : {
                    ...block,
                    terminator: nextTerm,
                    exception: { target: nextExTarget, slot: ex.slot },
                  };
          }
        }
        rewritten += redirect.size;
        changed = true;
        needsCompact = true;
      }
    }
    if (closedRecords && (changed || checkDeadEnv)) {
      // Devirtualizing an environment-free closure call often leaves the
      // closure-lookup `record` read of a known closure's `function-environment`
      // writing into a slot whose only remaining `load` (the old `call-indirect`
      // callee) is now unused. Elide those dead reads now so the surrounding
      // closure-environment fetches become dead too.
      const usedValues = new Set<number>();
      const markVal = (id: number): void => {
        usedValues.add(id);
      };
      for (const block of blocks) {
        if (block === undefined) throw "closure block invariant";
        for (const op of block.instructions) {
          if (op === undefined) throw "closure instruction invariant";
          visitInstructionOperands(op, markVal);
        }
        visitTerminatorOperands(block.terminator, markVal);
      }
      const slotRead = new Uint8Array(fn.slots.length);
      for (const block of blocks) {
        if (block === undefined) throw "closure block invariant";
        for (const op of block.instructions) {
          if (op === undefined) throw "closure instruction invariant";
          if (op.kind === "load" && usedValues.has(op.id))
            slotRead[op.slot] = 1;
        }
        const term = block.terminator;
        if (
          (term.kind === "record" ||
            term.kind === "record-cell" ||
            term.kind === "cell") &&
          term.operation !== "read"
        )
          slotRead[term.slot] = 1;
      }
      let deadEnvPruned = false;
      const envOfClosure = new Map<number, number>();
      for (let b = 0; b < blocks.length; b++) {
        const block = blocks[b];
        if (block === undefined) throw "closure block invariant";
        if (envOfClosure.size > 0) envOfClosure.clear();
        for (const op of block.instructions) {
          if (op === undefined) throw "closure instruction invariant";
          if (op.kind === "function-environment") {
            const c = known.get(op.callee);
            if (c !== undefined && envLayoutOk[c.target] === 1) {
              const envRec = module.functions[c.target]?.closureEnvironment;
              if (envRec !== undefined) envOfClosure.set(op.id, envRec);
            }
          } else if (op.kind === "reference-value") {
            const envRec = envOfClosure.get(op.value);
            if (envRec !== undefined) envOfClosure.set(op.id, envRec);
          }
        }
        const term = block.terminator;
        if (
          term.kind === "record" &&
          term.operation === "read" &&
          slotRead[term.slot] === 0 &&
          envOfClosure.get(term.object) === term.record
        ) {
          const field = recordLayouts[term.record]?.fields[term.field];
          if (
            field !== undefined &&
            field.stateOffset === undefined &&
            field.presenceOffset === undefined
          ) {
            blocks[b] = {
              ...block,
              terminator: {
                kind: "jump",
                target: term.consequent,
                start: term.start,
                end: term.end,
                ...(term.inline === undefined ? {} : { inline: term.inline }),
              },
            };
            changed = true;
            deadEnvPruned = true;
            rewritten++;
          }
        }
      }
      if (deadEnvPruned) needsCompact = true;
    }
    if (needsCompact) {
      const cleaned = compactReachableBlocks(
        fn,
        blocks,
        Math.max(0, budget - visited),
      );
      if (cleaned === undefined) return undefined;
      visited += cleaned.visited;
      const debug =
        cleaned.fn.debug === undefined
          ? undefined
          : retainDebugValues(cleaned.fn, cleaned.fn.blocks);
      functions.push(
        debug === undefined ? cleaned.fn : { ...cleaned.fn, debug },
      );
      continue;
    }
    functions.push(changed ? { ...fn, blocks } : fn);
  }
  slotFactsCache.clear();
  slotFactsCacheWeight = 0;
  if (rewritten === 0 && specializedCount === 0)
    return {
      module,
      visited,
      rewritten,
      ...(skippedCount > 0 ? { skipped: skippedCount } : {}),
    };
  // Build all reserved twins from their closure's rewritten body first (before
  // thunking any original body, in case both `$direct` and `$direct$ref` were
  // reserved for the same target).
  const thunkTargets = new Set<number>();
  for (let index = 0; index < reserved.length; index++) {
    const entry = reserved[index];
    if (entry === undefined) throw "closure twin invariant";
    const body = functions[entry.target];
    if (body === undefined) throw "closure body invariant";
    const id = workingFunctionCount + index;
    const built = twin(body, id, entry.refReceiver);
    if (built === undefined) return undefined;
    added.push(built);
    if (
      body.blocks.length >= thunkBlockThreshold &&
      body.scriptEntry === undefined
    )
      thunkTargets.add(entry.target);
  }
  for (const target of thunkTargets) {
    const body = functions[target];
    if (body === undefined) throw "closure body invariant";
    const generalTwinId = twins[target];
    if (generalTwinId !== undefined) {
      functions[target] = thunk(body, generalTwinId);
    } else {
      const refTwinId = refTwins[target];
      if (refTwinId !== undefined && canRefThunkOnNonObjectTrap(body))
        functions[target] = refThunk(body, refTwinId);
    }
  }
  for (const fn of added) {
    if (fn === undefined) throw "closure twin invariant";
    functions.push(fn);
  }
  const records = module.records;
  return {
    module: records === undefined ? { functions } : { records, functions },
    visited,
    rewritten,
    ...(specializedCount > 0 ? { specialized: specializedCount } : {}),
    ...(skippedCount > 0 ? { skipped: skippedCount } : {}),
  };
}
