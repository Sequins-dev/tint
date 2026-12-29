import {
  instructionResult,
  analyzeLiveSlotRows,
  analyzeLiveSlotRowsPrecisely,
  analyzeLiveSlots,
  analyzeLiveSlotsPrecisely,
  fitsLiveRows,
  naturalLoops,
  type SlotLiveRows,
  type SlotLiveness,
  visitInstructionOperands,
  visitTerminatorOperands,
  type FunctionIR,
  type Instruction,
  type Terminator,
} from "@tint/ir/scalar";

/** Deepest loop nesting `loopWeight` tells apart. Copies of specialized loops
 * nest in the loops they copy, so a hot loop is often deeper than its source:
 * at a cap it reaches, its cold exits would weigh as much as its body. */
export const maxWeightedDepth = 14;
/** How often a block at loop nesting `depth` is taken to run: 4 per level. */
export function loopWeight(depth: number): number {
  return 1 << (2 * Math.min(depth, maxWeightedDepth));
}

/** Register homes for slots. */
export interface SlotHomes {
  /** Per slot: an FP register (`floatBase..floatBase + floatRegisters - 1`),
   * `32 + a GP register`, or `0`. */
  readonly registers: Uint8Array;
  /** Per general slot homed in a register pair: `32 + the GP register` of its
   * payload word (`registers` holds its tag word's); `0` for other slots. */
  readonly payloads: Uint8Array;
  /** FP homes are `floatBase..floatBase + floatCount - 1`. */
  readonly floatCount: number;
  /** GP registers holding word and reference slots. */
  readonly saved: readonly number[];
  /** Per block, per instruction index: register-homed reference slots live
   * after that instruction, which may collect. Its stack map lists their
   * registers; the collector updates them where callees saved them. */
  readonly registerRoots: readonly (
    readonly (readonly number[] | undefined)[] | undefined
  )[];
  /** False when the interference analysis exceeded its budget, so each
   * group took a register of its own (pass statistics report this). */
  readonly shared: boolean;
  /** 1 for each slot the interference liveness tracked that is live into
   * the entry block; undefined unless that liveness covered every homed
   * slot. Homes need zeroing only where it is 1. */
  readonly entryLive: Uint8Array | undefined;
  /** Whether the function contains at least one natural loop. */
  readonly hasLoops?: boolean;
}
/** Groups per register class whose interference is tracked; lower-ranked
 * groups keep their frame words. Bounds the interference matrices. */
const rankedGroupLimit = 1024;

/** Reference homes: which slots may hold managed single-word references in
 * registers, and which instructions may collect (safepoints). */
export interface ReferenceHomes {
  readonly eligible: (slot: number) => boolean;
  readonly collects: (op: Instruction) => boolean;
}

/** Architecture-specific policy for slot register homing. */
export interface SlotHomeOptions {
  /** Returns true when a cell/record-cell terminator accesses its transfer
   * slot inline without taking its frame address (default: false). */
  readonly canInlineCell?:
    ((fn: FunctionIR, term: Terminator) => boolean) | undefined;
  /** Whether `record` terminators may access register-homed slots (default: true). */
  readonly allowRecordTerminator?: boolean | undefined;
  /** Optional predicate disqualifying specific slots (e.g. debug parameters). */
  readonly ineligibleSlot?: ((slot: number) => boolean) | undefined;
  /** Number of float registers available (default: 8). */
  readonly floatRegisters?: number | undefined;
  /** Starting register index for float homes (default: 8). */
  readonly floatBase?: number | undefined;
  /** Optional predicate for instructions that clobber float slot registers
   * (caller-saved XMM on x86-64). Float slots live across any clobbering
   * instruction or live into an exception handler are disqualified. */
  readonly clobbersFloats?: ((op: Instruction) => boolean) | undefined;
  /** When false, reference slots live across any collecting instruction are
   * disqualified rather than tracked in stack maps (default: true). */
  readonly allowSafepointReferences?: boolean | undefined;
  /** Home general slots that loops access in GP register pairs. Such a slot
   * is never live while an instruction collects, so no stack map lists it.
   * Requires `references` for its `collects` (default: false). */
  readonly generalPairs?: boolean | undefined;
  /** Minimum weighted access count strictly exceeded to take a GP home (default: 1). */
  readonly minWordWeight?: number | undefined;
  /** Minimum weighted access count strictly exceeded to take a float home (default: 1). */
  readonly minFloatWeight?: number | undefined;
}

/** Live-in sets of one analysis: dense rows, or sparse lists when the rows
 * would exceed the dense table limit. */
interface LiveIn {
  readonly rows: SlotLiveRows | undefined;
  readonly lists: SlotLiveness | undefined;
  readonly work: number;
}
function liveIn(
  rows: SlotLiveRows | undefined,
  lists: SlotLiveness | undefined,
): LiveIn | undefined {
  if (rows !== undefined) return { rows, lists: undefined, work: rows.work };
  if (lists !== undefined) return { rows: undefined, lists, work: lists.work };
  return undefined;
}
/** Conservative (or `precise`) live-in sets of `tracked`, as rows when the
 * function's table fits. Both forms hold the same sets and charge the same
 * work. */
function analyzeLiveIn(
  fn: FunctionIR,
  maxWork: number,
  tracked: readonly number[],
  precise: boolean,
  denseRowWords: number | undefined,
): LiveIn | undefined {
  if (fitsLiveRows(fn, tracked.length, denseRowWords))
    return liveIn(
      precise
        ? analyzeLiveSlotRowsPrecisely(fn, maxWork, tracked)
        : analyzeLiveSlotRows(fn, maxWork, tracked),
      undefined,
    );
  return liveIn(
    undefined,
    precise
      ? analyzeLiveSlotsPrecisely(fn, maxWork, tracked)
      : analyzeLiveSlots(fn, maxWork, tracked),
  );
}
/** Appends the slots live into `block` to `out`, in tracked order. */
function appendLiveIn(live: LiveIn, block: number, out: number[]): void {
  const dense = live.rows;
  if (dense === undefined) {
    for (const slot of live.lists?.slots[block] ?? [])
      if (slot !== undefined) out.push(slot);
    return;
  }
  const rows = dense.rows,
    tracked = dense.tracked,
    base = block * dense.rowWords,
    end = dense.ends[block] ?? 0;
  for (let word = dense.starts[block] ?? 0; word < end; word++) {
    let bits = rows[base + word] ?? 0;
    while (bits !== 0) {
      const low = (bits & -bits) >>> 0;
      bits = (bits ^ low) >>> 0;
      const slot = tracked[word * 32 + 31 - Math.clz32(low)];
      if (slot === undefined) throw "slot home live row invariant";
      out.push(slot);
    }
  }
}
/** Slot types homed in float registers: numbers and NaN-boxed optional numbers.
 * Every such slot must also join the interference liveness, or a group sharing
 * its register would overwrite it while it is live. */
function floatSlotType(type: string | undefined): boolean {
  return type === "number" || type === "optional-number";
}

function isCallLike(op: Instruction): boolean {
  return (
    op.kind === "call" ||
    op.kind === "call-indirect" ||
    op.kind === "c-call" ||
    op.kind === "host-call"
  );
}

/** Assigns register homes to slot groups using loop-weighted ranking and
 * instruction-grain interference graph coloring. Shared between AArch64
 * (callee-saved `d8..d15` + `x21..x28`) and x86-64 (caller-saved non-clobbered
 * `xmm8..xmm15` + callee-saved `r12..r15`). */
export function planSlotHomes(
  fn: FunctionIR,
  integerSlots: Uint8Array,
  groups: Uint32Array | undefined,
  words: readonly number[],
  references: ReferenceHomes | undefined,
  maxWork: number = 2000000,
  /** Dense live-in table limit in words (tests force the list form). */
  denseRowWords?: number,
  inlineCall?: (target: number) => boolean,
  options?: SlotHomeOptions,
): SlotHomes | undefined {
  const count = fn.slots.length;
  if (!Number.isSafeInteger(maxWork) || maxWork < 1 || count > 65536)
    return undefined;
  let work = count * 4;
  if (work > maxWork) return undefined;
  const canInlineCell = options?.canInlineCell;
  const allowRecordTerminator = options?.allowRecordTerminator !== false;
  const ineligibleSlot = options?.ineligibleSlot;
  const floatRegisterCount = options?.floatRegisters ?? 8;
  const floatBase = options?.floatBase ?? 8;
  const clobbersFloats = options?.clobbersFloats;
  const allowSafepointReferences = options?.allowSafepointReferences !== false;
  const minWordWeight = options?.minWordWeight ?? 1;
  const minFloatWeight = options?.minFloatWeight ?? 1;
  // Loop depth per block (blocks are dense by ID in verified IR).
  const blockCount = fn.blocks.length,
    depth = new Uint8Array(blockCount),
    headers = new Uint8Array(blockCount),
    forest = naturalLoops(fn, Math.max(1, maxWork - work));
  if (forest !== undefined) {
    work += forest.visited;
    for (const loop of forest.loops) {
      if (loop === undefined) throw "slot home loop invariant";
      if (loop.header < blockCount) headers[loop.header] = 1;
      for (const block of loop.body)
        if (block < blockCount && (depth[block] ?? 0) < 255)
          depth[block] = (depth[block] ?? 0) + 1;
    }
  }
  // Mark cold blocks inside loops: blocks with calls/throws/traps, plus
  // non-header blocks whose every in-loop non-header successor is cold
  // (e.g. inlined slow growth paths in hoisted push loops).
  // For loopless functions, apply the same cold classification to non-entry
  // blocks so dead/slow fallback branches (e.g. boxed `+` or error throws)
  // do not claim callee-saved registers paid on every hot call.
  const hasLoops = forest !== undefined && forest.loops.length > 0;
  const coldInLoop = new Uint8Array(blockCount);
  const coldNoLoop = hasLoops ? undefined : new Uint8Array(blockCount);
  for (const block of fn.blocks) {
    if (block === undefined) throw "slot home block invariant";
    if (hasLoops) {
      if ((depth[block.id] ?? 0) === 0) continue;
    } else if (block.id === fn.entry) {
      continue;
    }
    const termKind = block.terminator.kind;
    let cold =
      termKind === "throw" ||
      termKind === "throw-literal" ||
      termKind === "trap";
    if (!cold) {
      for (const op of block.instructions)
        if (
          op !== undefined &&
          ((op.kind === "call" && inlineCall?.(op.target) !== true) ||
            op.kind === "call-indirect" ||
            op.kind === "host-call" ||
            op.kind === "c-call" ||
            op.kind === "array-copy")
        ) {
          cold = true;
          break;
        }
    }
    if (cold) {
      if (hasLoops) coldInLoop[block.id] = 1;
      else if (coldNoLoop !== undefined) coldNoLoop[block.id] = 1;
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const block of fn.blocks) {
      if (block === undefined) throw "slot home block invariant";
      if (hasLoops) {
        if (
          (depth[block.id] ?? 0) === 0 ||
          headers[block.id] === 1 ||
          coldInLoop[block.id] === 1
        )
          continue;
      } else {
        if (
          block.id === fn.entry ||
          coldNoLoop === undefined ||
          coldNoLoop[block.id] === 1
        )
          continue;
      }
      const t = block.terminator;
      let anySucc = false,
        allCold = true;
      const checkSucc = (s: number): void => {
        if (hasLoops) {
          if (s < blockCount && (depth[s] ?? 0) > 0 && headers[s] !== 1) {
            anySucc = true;
            if (coldInLoop[s] !== 1) allCold = false;
          }
        } else if (s < blockCount && s !== fn.entry) {
          anySucc = true;
          if (coldNoLoop === undefined || coldNoLoop[s] !== 1) allCold = false;
        }
      };
      if (t.kind === "jump") checkSucc(t.target);
      else if (
        t.kind === "branch" ||
        t.kind === "record" ||
        t.kind === "record-cell" ||
        t.kind === "cell"
      ) {
        checkSucc(t.consequent);
        checkSucc(t.alternate);
      }
      if (anySucc && allCold) {
        if (hasLoops) coldInLoop[block.id] = 1;
        else if (coldNoLoop !== undefined) coldNoLoop[block.id] = 1;
        changed = true;
      }
    }
    if (!changed) break;
  }
  const blockWeight = (block: number): number => loopWeight(depth[block] ?? 0);
  const weights = new Float64Array(count),
    escaped = new Uint8Array(count),
    handlerSlot = new Uint8Array(count);
  let escapes = false;
  if (ineligibleSlot !== undefined) {
    for (let slot = 0; slot < count; slot++) {
      if (ineligibleSlot(slot)) escaped[slot] = 1;
    }
  }
  for (const block of fn.blocks) {
    if (block === undefined) throw "slot home block invariant";
    let weight = blockWeight(block.id);
    if (coldInLoop[block.id] === 1) weight = Math.max(1, weight / 4);
    else if (coldNoLoop !== undefined && coldNoLoop[block.id] === 1)
      weight = 0.25;
    if (block.exception !== undefined) handlerSlot[block.exception.slot] = 1;
    for (const op of block.instructions) {
      if (op === undefined) throw "slot home instruction invariant";
      if (++work > maxWork) return undefined;
      if (op.kind === "load" || op.kind === "store")
        weights[op.slot] = (weights[op.slot] ?? 0) + weight;
    }
    const term = block.terminator;
    if (term.kind === "cell" || term.kind === "record-cell") {
      if (canInlineCell !== undefined && canInlineCell(fn, term))
        weights[term.slot] = (weights[term.slot] ?? 0) + weight;
      else {
        escaped[term.slot] = 1;
        escapes = true;
      }
    } else if (term.kind === "record") {
      if (allowRecordTerminator)
        weights[term.slot] = (weights[term.slot] ?? 0) + weight;
      else escaped[term.slot] = 1;
    }
  }
  // Reference candidates: worth more than a save, not live into a handler.
  const eligible = references === undefined ? undefined : references.eligible,
    collects = references === undefined ? undefined : references.collects;
  const candidates: number[] = [];
  if (eligible !== undefined && (!escapes || !allowSafepointReferences))
    for (let slot = 0; slot < count; slot++)
      if (
        escaped[slot] !== 1 &&
        eligible(slot) &&
        handlerSlot[slot] !== 1 &&
        fn.receiverSlot !== slot &&
        (weights[slot] ?? 0) > 0
      )
        candidates.push(slot);
  // One liveness for every slot that may take a home: reference candidates
  // (for safepoint register lists) and non-escaped numbers, optional numbers,
  // integers and booleans (for interference). Without it, groups take private registers.
  const homeable: number[] = [];
  for (let slot = 0; slot < count; slot++) {
    const type = fn.slots[slot];
    if (
      escaped[slot] !== 1 &&
      fn.receiverSlot !== slot &&
      (integerSlots[slot] === 1 ||
        type === "boolean" ||
        type === "word64" ||
        (floatRegisterCount > 0 && floatSlotType(type)))
    )
      homeable.push(slot);
  }
  for (const slot of candidates) if (slot !== undefined) homeable.push(slot);
  const generals =
    options?.generalPairs === true && collects !== undefined
      ? pairCandidates(collects)
      : [];
  for (const slot of generals) if (slot !== undefined) homeable.push(slot);
  const allLive =
    homeable.length === 0
      ? undefined
      : analyzeLiveIn(
          fn,
          Math.max(1, maxWork - work),
          homeable,
          false,
          denseRowWords,
        );
  const conservative =
    allLive !== undefined
      ? allLive
      : candidates.length === 0
        ? undefined
        : analyzeLiveIn(
            fn,
            Math.max(1, maxWork - work),
            candidates,
            false,
            denseRowWords,
          );
  if (conservative !== undefined) work += conservative.work;
  let shared = homeable.length === 0 || allLive !== undefined;
  // Live candidates as a sparse set (members plus positions), so resetting
  // per block and listing the live set at each safepoint cost only the live
  // slots, not the function's slot count.
  const candidate = new Uint8Array(count),
    position = new Uint32Array(count),
    members: number[] = [],
    // Per block, per collecting instruction: candidates live after it.
    afterSets: (number[] | undefined)[][] = [];
  for (const slot of candidates) if (slot !== undefined) candidate[slot] = 1;
  /** General slots a loop's hot blocks access whose values only move through
   * the register-aware emitter: calls take their operands' frame addresses,
   * and collecting instructions their stack-mapped words. */
  function pairCandidates(collects: (op: Instruction) => boolean): number[] {
    const hot = new Uint8Array(count),
      rejected = new Uint8Array(count),
      parameters = new Uint8Array(count);
    for (const slot of fn.parameters)
      if (slot !== undefined) parameters[slot] = 1;
    // Block-local values: the slot each was loaded from, and the values no
    // pair may supply.
    const loaded = new Map<number, number>(),
      framed = new Set<number>();
    const reject = (id: number): void => {
      const slot = loaded.get(id);
      if (slot !== undefined) rejected[slot] = 1;
    };
    for (const block of fn.blocks) {
      if (block === undefined) throw "slot home block invariant";
      const inner = (depth[block.id] ?? 0) > 0 && coldInLoop[block.id] !== 1;
      loaded.clear();
      framed.clear();
      for (const op of block.instructions) {
        if (op === undefined) throw "slot home instruction invariant";
        if (op.kind === "load") {
          if (fn.slots[op.slot] !== "general") continue;
          loaded.set(op.id, op.slot);
          if (inner) hot[op.slot] = 1;
        } else if (op.kind === "store") {
          if (fn.slots[op.slot] !== "general") continue;
          if (framed.has(op.value)) rejected[op.slot] = 1;
          if (inner) hot[op.slot] = 1;
        } else if (isCallLike(op) || collects(op)) {
          visitInstructionOperands(op, reject);
          const result = instructionResult(op);
          if (result !== undefined) framed.add(result);
        }
      }
    }
    const slots: number[] = [];
    for (let slot = 0; slot < count; slot++)
      if (
        hot[slot] === 1 &&
        rejected[slot] !== 1 &&
        parameters[slot] !== 1 &&
        escaped[slot] !== 1 &&
        handlerSlot[slot] !== 1 &&
        fn.receiverSlot !== slot
      )
        slots.push(slot);
    return slots;
  }
  /** Enters the slots of `tracked` live into `block` (all but `skipped`);
   * with `protectedIn`, stamps every live slot there. Returns the number of
   * live slots, `skipped` included (the list form's length). */
  function enterLiveIn(
    live: LiveIn,
    block: number,
    skipped: number,
    tracked: Uint8Array,
    protectedIn: Uint32Array | undefined,
    stamp: number,
  ): number {
    const dense = live.rows;
    if (dense === undefined) {
      const slots = live.lists?.slots[block] ?? [];
      for (const slot of slots)
        if (slot !== undefined && slot !== skipped) {
          enter(slot, tracked);
          if (protectedIn !== undefined) protectedIn[slot] = stamp;
        }
      return slots.length;
    }
    const rows = dense.rows,
      liveSlots = dense.tracked,
      base = block * dense.rowWords,
      end = dense.ends[block] ?? 0;
    let total = 0;
    for (let word = dense.starts[block] ?? 0; word < end; word++) {
      let bits = rows[base + word] ?? 0;
      while (bits !== 0) {
        const low = (bits & -bits) >>> 0;
        bits = (bits ^ low) >>> 0;
        const slot = liveSlots[word * 32 + 31 - Math.clz32(low)];
        if (slot === undefined) throw "slot home live row invariant";
        total++;
        if (slot === skipped) continue;
        enter(slot, tracked);
        if (protectedIn !== undefined) protectedIn[slot] = stamp;
      }
    }
    return total;
  }
  function enter(slot: number, tracked: Uint8Array): void {
    if (tracked[slot] !== 1) return;
    const at = position[slot] ?? 0;
    if (at > 0 && members[at - 1] === slot) return;
    members.push(slot);
    position[slot] = members.length;
  }
  function clearMembers(): void {
    for (const slot of members) if (slot !== undefined) position[slot] = 0;
    members.length = 0;
  }
  function leave(slot: number): void {
    const at = position[slot] ?? 0;
    if (at === 0 || members[at - 1] !== slot) return;
    const last = members.pop();
    if (last === undefined) throw "slot home live set invariant";
    if (last !== slot) {
      members[at - 1] = last;
      position[last] = at;
    }
    position[slot] = 0;
  }
  const crossedSafepoint = new Uint8Array(count);
  if (conservative !== undefined && candidates.length > 0) {
    for (const block of fn.blocks) {
      if (block === undefined) throw "slot home block invariant";
      const handler = block.exception;
      if (handler !== undefined) {
        const live: number[] = [];
        appendLiveIn(conservative, handler.target, live);
        for (const slot of live) if (slot !== undefined) handlerSlot[slot] = 1;
      }
    }
    if (!allowSafepointReferences) {
      const loadedRef = new Map<number, number>();
      const useRef = (id: number): void => {
        const s = loadedRef.get(id);
        if (s !== undefined) enter(s, candidate);
      };
      for (const block of fn.blocks) {
        if (block === undefined) throw "slot home block invariant";
        loadedRef.clear();
        for (const op of block.instructions) {
          if (op === undefined) throw "slot home instruction invariant";
          if (op.kind === "load" && candidate[op.slot] === 1)
            loadedRef.set(op.id, op.slot);
        }
        clearMembers();
        const t = block.terminator;
        if (t.kind === "jump")
          work += enterLiveIn(
            conservative,
            t.target,
            -1,
            candidate,
            undefined,
            0,
          );
        else if (
          t.kind === "branch" ||
          t.kind === "record" ||
          t.kind === "record-cell" ||
          t.kind === "cell"
        ) {
          work += enterLiveIn(
            conservative,
            t.consequent,
            -1,
            candidate,
            undefined,
            0,
          );
          work += enterLiveIn(
            conservative,
            t.alternate,
            -1,
            candidate,
            undefined,
            0,
          );
          if (t.kind !== "branch") enter(t.slot, candidate);
        }
        if (block.exception !== undefined)
          work += enterLiveIn(
            conservative,
            block.exception.target,
            -1,
            candidate,
            undefined,
            0,
          );
        visitTerminatorOperands(t, useRef);
        if (++work > maxWork) return undefined;
        for (let index = block.instructions.length - 1; index >= 0; index--) {
          const op = block.instructions[index];
          if (op === undefined) throw "slot home instruction invariant";
          if (++work > maxWork) return undefined;
          const collecting = collects !== undefined && collects(op);
          const callOp = isCallLike(op);
          if (collecting && callOp) {
            for (const s of members)
              if (s !== undefined) crossedSafepoint[s] = 1;
          }
          visitInstructionOperands(op, useRef);
          if (collecting && !callOp) {
            for (const s of members)
              if (s !== undefined) crossedSafepoint[s] = 1;
          }
          if (op.kind === "store") leave(op.slot);
          else if (op.kind === "load") enter(op.slot, candidate);
        }
      }
    } else {
      // Register roots follow precise liveness: a guarded read writes its slot
      // only on the consequent edge, so a dead reference whose register a
      // later read overwrites is not reported (and kept alive) until then.
      // Interference keeps the conservative liveIn above.
      const precise = analyzeLiveIn(
          fn,
          Math.max(1, maxWork - work),
          candidates,
          true,
          denseRowWords,
        ),
        rootLive = precise ?? conservative;
      if (precise !== undefined) work += precise.work;
      for (const block of fn.blocks) {
        if (block === undefined) throw "slot home block invariant";
        // Live-out: every successor's live-in, minus a guarded read's slot on
        // its consequent edge when the analysis was precise.
        clearMembers();
        const t = block.terminator;
        let first = -1,
          second = -1,
          written = -1;
        if (t.kind === "jump") first = t.target;
        else if (t.kind === "branch") {
          first = t.consequent;
          second = t.alternate;
        } else if (
          t.kind === "record" ||
          t.kind === "record-cell" ||
          t.kind === "cell"
        ) {
          first = t.consequent;
          second = t.alternate;
          if (
            precise !== undefined &&
            t.operation === "read" &&
            t.alternate !== t.consequent
          )
            written = t.slot;
          else enter(t.slot, candidate);
        }
        for (let edge = 0; edge < 2; edge++) {
          const successor = edge === 0 ? first : second;
          if (successor < 0) continue;
          work += enterLiveIn(
            rootLive,
            successor,
            edge === 0 ? written : -1,
            candidate,
            undefined,
            0,
          );
        }
        if (++work > maxWork) return undefined;
        const sets: (number[] | undefined)[] = [];
        for (let index = block.instructions.length - 1; index >= 0; index--) {
          const op = block.instructions[index];
          if (op === undefined) throw "slot home instruction invariant";
          if (++work > maxWork) return undefined;
          if (collects !== undefined && collects(op)) {
            const after = members.slice();
            sets[index] = after;
            work += after.length;
          }
          if (op.kind === "store") leave(op.slot);
          else if (op.kind === "load") enter(op.slot, candidate);
        }
        afterSets[block.id] = sets;
      }
    }
  }
  // When float slot registers are caller-saved (`clobbersFloats`), disqualify
  // any float slot live across a clobbering instruction or into a catch handler.
  const floatClobbered = new Uint8Array(count);
  if (clobbersFloats !== undefined && floatRegisterCount > 0) {
    if (allLive === undefined) {
      floatClobbered.fill(1);
    } else {
      const floatTracked = new Uint8Array(count);
      let anyFloat = false;
      for (let slot = 0; slot < count; slot++) {
        if (
          escaped[slot] !== 1 &&
          fn.receiverSlot !== slot &&
          integerSlots[slot] !== 1 &&
          floatSlotType(fn.slots[slot])
        ) {
          floatTracked[slot] = 1;
          anyFloat = true;
        }
      }
      if (anyFloat) {
        for (const block of fn.blocks) {
          if (block === undefined) throw "slot home block invariant";
          const handler = block.exception;
          if (handler !== undefined) {
            floatClobbered[handler.slot] = 1;
            const live: number[] = [];
            appendLiveIn(allLive, handler.target, live);
            for (const s of live)
              if (s !== undefined && floatTracked[s] === 1)
                floatClobbered[s] = 1;
          }
        }
        const loadedFloat = new Map<number, number>();
        const useFloat = (id: number): void => {
          const s = loadedFloat.get(id);
          if (s !== undefined) enter(s, floatTracked);
        };
        const protectedFloat = new Uint32Array(count);
        for (const block of fn.blocks) {
          if (block === undefined) throw "slot home block invariant";
          const stamp = block.id + 1;
          loadedFloat.clear();
          for (const op of block.instructions) {
            if (op === undefined) throw "slot home instruction invariant";
            if (op.kind === "load" && floatTracked[op.slot] === 1)
              loadedFloat.set(op.id, op.slot);
          }
          clearMembers();
          const t = block.terminator;
          if (t.kind === "jump")
            work += enterLiveIn(
              allLive,
              t.target,
              -1,
              floatTracked,
              undefined,
              0,
            );
          else if (
            t.kind === "branch" ||
            t.kind === "record" ||
            t.kind === "record-cell" ||
            t.kind === "cell"
          ) {
            work += enterLiveIn(
              allLive,
              t.consequent,
              -1,
              floatTracked,
              undefined,
              0,
            );
            work += enterLiveIn(
              allLive,
              t.alternate,
              -1,
              floatTracked,
              undefined,
              0,
            );
          }
          if (block.exception !== undefined)
            work += enterLiveIn(
              allLive,
              block.exception.target,
              -1,
              floatTracked,
              protectedFloat,
              stamp,
            );
          visitTerminatorOperands(t, useFloat);
          if (++work > maxWork) {
            floatClobbered.fill(1);
            break;
          }
          for (let index = block.instructions.length - 1; index >= 0; index--) {
            const op = block.instructions[index];
            if (op === undefined) throw "slot home instruction invariant";
            if (++work > maxWork) {
              floatClobbered.fill(1);
              break;
            }
            const clobbers = clobbersFloats(op);
            const callOp = isCallLike(op);
            if (clobbers && callOp) {
              for (const s of members)
                if (s !== undefined) floatClobbered[s] = 1;
            }
            visitInstructionOperands(op, useFloat);
            if (clobbers && !callOp) {
              for (const s of members)
                if (s !== undefined) floatClobbered[s] = 1;
            }
            if (op.kind === "store") {
              if (protectedFloat[op.slot] !== stamp) leave(op.slot);
            } else if (op.kind === "load") enter(op.slot, floatTracked);
          }
        }
      }
    }
  }
  const paired = new Uint8Array(count);
  if (generals.length > 0 && allLive !== undefined && collects !== undefined) {
    for (const slot of generals) if (slot !== undefined) paired[slot] = 1;
    if (!rejectCollected(allLive, paired, collects)) paired.fill(0);
  }
  /** Clears the slots of `tracked` that are live while an instruction
   * collects or into an exception handler; false when out of budget. */
  function rejectCollected(
    live: LiveIn,
    tracked: Uint8Array,
    collects: (op: Instruction) => boolean,
  ): boolean {
    const loaded = new Map<number, number>();
    const use = (id: number): void => {
      const slot = loaded.get(id);
      if (slot !== undefined) enter(slot, tracked);
    };
    const reject = (): void => {
      for (const slot of members) if (slot !== undefined) tracked[slot] = 0;
      clearMembers();
    };
    for (const block of fn.blocks) {
      if (block === undefined) throw "slot home block invariant";
      loaded.clear();
      for (const op of block.instructions) {
        if (op === undefined) throw "slot home instruction invariant";
        if (op.kind === "load" && tracked[op.slot] === 1)
          loaded.set(op.id, op.slot);
      }
      clearMembers();
      if (block.exception !== undefined) {
        work += enterLiveIn(
          live,
          block.exception.target,
          -1,
          tracked,
          undefined,
          0,
        );
        reject();
      }
      const t = block.terminator;
      if (t.kind === "jump")
        work += enterLiveIn(live, t.target, -1, tracked, undefined, 0);
      else if (
        t.kind === "branch" ||
        t.kind === "record" ||
        t.kind === "record-cell" ||
        t.kind === "cell"
      ) {
        work += enterLiveIn(live, t.consequent, -1, tracked, undefined, 0);
        work += enterLiveIn(live, t.alternate, -1, tracked, undefined, 0);
        if (t.kind !== "branch") enter(t.slot, tracked);
      }
      visitTerminatorOperands(t, use);
      for (let index = block.instructions.length - 1; index >= 0; index--) {
        const op = block.instructions[index];
        if (op === undefined) throw "slot home instruction invariant";
        if (++work > maxWork) return false;
        if (collects(op)) reject();
        visitInstructionOperands(op, use);
        if (op.kind === "store") leave(op.slot);
        else if (op.kind === "load") enter(op.slot, tracked);
      }
    }
    return true;
  }
  // Group key: shared group, or a private key per slot.
  const groupCount = count + 1,
    key = (slot: number): number => {
      const group = groups === undefined ? 0 : (groups[slot] ?? 0);
      return group !== 0 ? group : groupCount + slot;
    };
  // Class per group: 1 float, 2 word, 4 reference, 5 general pair, 3 mixed or
  // ineligible.
  const classes = new Map<number, number>(),
    totals = new Map<number, number>();
  const referenceCandidate = new Uint8Array(count),
    slotKinds = new Uint8Array(count);
  if (conservative !== undefined)
    for (const slot of candidates)
      if (
        slot !== undefined &&
        handlerSlot[slot] !== 1 &&
        crossedSafepoint[slot] !== 1
      )
        referenceCandidate[slot] = 1;
  for (let slot = 0; slot < count; slot++) {
    if (++work > maxWork) return undefined;
    const type = fn.slots[slot];
    const group = key(slot);
    const integer = integerSlots[slot] === 1;
    const kind =
      escaped[slot] === 1 || fn.receiverSlot === slot
        ? 3
        : integer || type === "boolean" || type === "word64"
          ? 2
          : floatRegisterCount > 0 &&
              floatSlotType(type) &&
              floatClobbered[slot] !== 1
            ? 1
            : referenceCandidate[slot] === 1
              ? 4
              : paired[slot] === 1
                ? 5
                : eligible !== undefined && eligible(slot)
                  ? 3
                  : 0;
    slotKinds[slot] = kind;
    if (kind === 0) continue;
    const previous = classes.get(group);
    classes.set(group, previous === undefined || previous === kind ? kind : 3);
    totals.set(group, (totals.get(group) ?? 0) + (weights[slot] ?? 0));
  }
  // Rank each register class; one access alone does not pay for a save.
  const floats: number[] = [],
    gpGroups: number[] = [];
  // Register indices the groups may need: a pair takes two adjacent ones,
  // the first even, which can leave one index unused.
  let gpDemand = 0;
  for (const [group, kind] of classes) {
    const total = totals.get(group) ?? 0;
    if (kind === 1) {
      if (total > minFloatWeight) floats.push(group);
    } else if (kind === 2 || kind === 4 || kind === 5) {
      if (total <= minWordWeight) continue;
      gpGroups.push(group);
      gpDemand += kind === 5 ? 3 : 1;
    }
  }
  const byWeight = (a: number, b: number): number =>
    (totals.get(b) ?? 0) - (totals.get(a) ?? 0) || a - b;
  floats.sort(byWeight);
  gpGroups.sort(byWeight);
  // Instruction-grain interference, built only for a class with more ranked
  // groups than registers (otherwise each group takes its own register).
  const floatRanked = Math.min(floats.length, rankedGroupLimit),
    gpRanked = Math.min(gpGroups.length, rankedGroupLimit),
    floatRow =
      floatRegisterCount > 0 && floats.length > floatRegisterCount
        ? (floatRanked + 31) >>> 5
        : 0,
    gpRow = gpDemand > words.length ? (gpRanked + 31) >>> 5 : 0;
  /** Fills the interference matrices of the ranked groups (rank + 1 per
   * group key in `rankOf`); false when the work budget runs out. */
  function buildInterference(
    live: LiveIn,
    floatBits: Uint32Array,
    floatWords: number,
    gpBits: Uint32Array,
    gpWords: number,
  ): boolean {
    const keyCount = groupCount + count,
      rankOf = new Uint32Array(keyCount),
      floatKey = new Uint8Array(keyCount),
      tracked = new Uint8Array(count);
    if (floatWords > 0)
      for (let rank = 0; rank < floatRanked; rank++) {
        const group = floats[rank];
        if (group === undefined) throw "slot home rank invariant";
        rankOf[group] = rank + 1;
        floatKey[group] = 1;
      }
    if (gpWords > 0)
      for (let rank = 0; rank < gpRanked; rank++) {
        const group = gpGroups[rank];
        if (group === undefined) throw "slot home rank invariant";
        rankOf[group] = rank + 1;
      }
    for (let slot = 0; slot < count; slot++) {
      const kind = slotKinds[slot] ?? 0;
      if (kind !== 0 && kind !== 3 && rankOf[key(slot)] !== 0)
        tracked[slot] = 1;
    }
    function interfere(a: number, b: number): void {
      const left = key(a),
        right = key(b);
      if (left === right) return;
      const l = rankOf[left] ?? 0,
        r = rankOf[right] ?? 0;
      if (l === 0 || r === 0 || floatKey[left] !== floatKey[right]) return;
      const bits = floatKey[left] === 1 ? floatBits : gpBits,
        row = floatKey[left] === 1 ? floatWords : gpWords,
        lower = l - 1,
        upper = r - 1,
        across = lower * row + (upper >>> 5),
        back = upper * row + (lower >>> 5);
      bits[across] = (bits[across] ?? 0) | (1 << (upper & 31));
      bits[back] = (bits[back] ?? 0) | (1 << (lower & 31));
    }
    /** The slot written here interferes with every other live slot. */
    function written(slot: number): boolean {
      if (tracked[slot] !== 1) return true;
      work += members.length;
      if (work > maxWork) return false;
      for (const other of members)
        if (other !== undefined && other !== slot) interfere(slot, other);
      return true;
    }
    // Entry: parameters are written by the prologue and every other slot
    // live into the entry block starts as zero there, all at once.
    clearMembers();
    enterLiveIn(live, fn.entry, -1, tracked, undefined, 0);
    for (const slot of fn.parameters)
      if (slot !== undefined) enter(slot, tracked);
    const entrySet = members.slice();
    for (const slot of entrySet)
      if (slot !== undefined && !written(slot)) return false;
    // A handler's exception slot is written on entry to the handler.
    for (const block of fn.blocks) {
      if (block === undefined) throw "slot home block invariant";
      const handler = block.exception;
      if (handler === undefined || tracked[handler.slot] !== 1) continue;
      clearMembers();
      enterLiveIn(live, handler.target, -1, tracked, undefined, 0);
      if (!written(handler.slot)) return false;
    }
    // Slots a value loaded from them is still to be used, by value id.
    const loaded = new Map<number, number>(),
      protectedIn = new Uint32Array(count);
    const use = (id: number): void => {
      const slot = loaded.get(id);
      if (slot !== undefined) enter(slot, tracked);
    };
    /** A pair's words are written one at a time, and the instruction whose
     * result the store at `index` keeps may write them itself. No slot read
     * from there on may share a register with only part of the pair. */
    function separatePair(
      instructions: readonly Instruction[],
      index: number,
      stored: number,
      slot: number,
    ): boolean {
      const read = (id: number): void => {
        const source = loaded.get(id);
        if (source !== undefined && source !== slot) interfere(slot, source);
      };
      for (let at = index - 1; at >= 0; at--) {
        const op = instructions[at];
        if (op === undefined) throw "slot home instruction invariant";
        if (++work > maxWork) return false;
        visitInstructionOperands(op, read);
        if (op.kind === "store" && op.slot !== slot && tracked[op.slot] === 1)
          interfere(slot, op.slot);
        if (instructionResult(op) === stored) break;
      }
      return true;
    }
    for (const block of fn.blocks) {
      if (block === undefined) throw "slot home block invariant";
      if (++work > maxWork) return false;
      const stamp = block.id + 1,
        instructions = block.instructions;
      loaded.clear();
      for (const op of instructions) {
        if (op === undefined) throw "slot home instruction invariant";
        if (op.kind === "load" && tracked[op.slot] === 1)
          loaded.set(op.id, op.slot);
      }
      clearMembers();
      const t = block.terminator;
      if (t.kind === "jump")
        enterLiveIn(live, t.target, -1, tracked, undefined, 0);
      else if (
        t.kind === "branch" ||
        t.kind === "record" ||
        t.kind === "record-cell" ||
        t.kind === "cell"
      ) {
        enterLiveIn(live, t.consequent, -1, tracked, undefined, 0);
        enterLiveIn(live, t.alternate, -1, tracked, undefined, 0);
      }
      // A slot live into the handler is live throughout this block: a throw
      // may leave it before any store here.
      const handler = block.exception;
      if (handler !== undefined)
        enterLiveIn(live, handler.target, -1, tracked, protectedIn, stamp);
      // Cell and record terminators may write their slot after reading it.
      if (
        t.kind === "record" ||
        t.kind === "record-cell" ||
        t.kind === "cell"
      ) {
        if (!written(t.slot)) return false;
        enter(t.slot, tracked);
        if (slotKinds[t.slot] === 5)
          visitTerminatorOperands(t, (id) => {
            const source = loaded.get(id);
            if (source !== undefined) interfere(t.slot, source);
          });
      }
      visitTerminatorOperands(t, use);
      for (let index = instructions.length - 1; index >= 0; index--) {
        const op = instructions[index];
        if (op === undefined) throw "slot home instruction invariant";
        if (++work > maxWork) return false;
        if (op.kind === "store") {
          if (!written(op.slot)) return false;
          if (
            slotKinds[op.slot] === 5 &&
            tracked[op.slot] === 1 &&
            !separatePair(instructions, index, op.value, op.slot)
          )
            return false;
          if (protectedIn[op.slot] !== stamp) leave(op.slot);
        }
        visitInstructionOperands(op, use);
        if (op.kind === "load") enter(op.slot, tracked);
      }
    }
    return true;
  }
  let floatMatrix: Uint32Array | undefined, gpMatrix: Uint32Array | undefined;
  if (shared && allLive !== undefined && (floatRow > 0 || gpRow > 0)) {
    const floatInterference = new Uint32Array(floatRanked * floatRow),
      gpInterference = new Uint32Array(gpRanked * gpRow);
    work += floatInterference.length + gpInterference.length;
    if (
      work <= maxWork &&
      buildInterference(
        allLive,
        floatInterference,
        floatRow,
        gpInterference,
        gpRow,
      )
    ) {
      if (floatRow > 0) floatMatrix = floatInterference;
      if (gpRow > 0) gpMatrix = gpInterference;
    } else shared = false;
  }
  const assigned = new Map<number, number>();
  const floatHomes = rankedHomes(
    floats,
    floatRegisterCount,
    floatMatrix,
    floatRow,
  );
  let floatCount = 0;
  for (let rank = 0; rank < floats.length; rank++) {
    const group = floats[rank],
      home = floatHomes[rank] ?? 0;
    if (group === undefined) throw "slot home group invariant";
    if (home === 0) continue;
    assigned.set(group, floatBase + home - 1);
    floatCount = Math.max(floatCount, home);
  }
  const gpPairs = new Uint8Array(gpGroups.length);
  for (let rank = 0; rank < gpGroups.length; rank++)
    if (classes.get(gpGroups[rank] ?? -1) === 5) gpPairs[rank] = 1;
  const gpHomes = rankedHomes(gpGroups, words.length, gpMatrix, gpRow, gpPairs);
  let wordCount = 0;
  for (let rank = 0; rank < gpGroups.length; rank++) {
    const group = gpGroups[rank],
      home = gpHomes[rank] ?? 0;
    if (group === undefined) throw "slot home group invariant";
    if (home === 0) continue;
    const register = words[home - 1];
    if (register === undefined) throw "slot home register invariant";
    assigned.set(group, 32 + register);
    wordCount = Math.max(wordCount, home + (gpPairs[rank] ?? 0));
  }
  const saved: number[] = [];
  for (let index = 0; index < wordCount; index++) {
    const register = words[index];
    if (register === undefined) throw "slot home register invariant";
    saved.push(register);
  }
  const registers = new Uint8Array(count),
    payloads = new Uint8Array(count),
    homedReference = new Uint8Array(count);
  for (let slot = 0; slot < count; slot++) {
    const home = assigned.get(key(slot));
    const kind = classes.get(key(slot));
    if (home === undefined || kind === undefined) continue;
    if (kind === 3) continue;
    registers[slot] = home;
    if (kind === 4) homedReference[slot] = 1;
    if (kind === 5) {
      const payload = words[words.indexOf(home - 32) + 1];
      if (payload === undefined) throw "slot home pair invariant";
      payloads[slot] = 32 + payload;
    }
  }
  const registerRoots: ((readonly number[] | undefined)[] | undefined)[] = [];
  for (let block = 0; block < afterSets.length; block++) {
    const sets = afterSets[block];
    if (sets === undefined) continue;
    const lists: (readonly number[] | undefined)[] = [];
    let any = false;
    for (let index = 0; index < sets.length; index++) {
      const after = sets[index];
      if (after === undefined) continue;
      const list: number[] = [];
      for (const slot of after)
        if (slot !== undefined && homedReference[slot] === 1) list.push(slot);
      list.sort((left, right) => left - right);
      if (list.length > 0) {
        lists[index] = list;
        any = true;
      }
    }
    if (any) registerRoots[block] = lists;
  }
  // Entry liveness of the homes, from the interference liveness when it
  // tracked every homed slot.
  let entryLive: Uint8Array | undefined;
  if (allLive !== undefined) {
    const covered = new Uint8Array(count);
    for (const slot of homeable) if (slot !== undefined) covered[slot] = 1;
    let complete = true;
    for (let slot = 0; slot < count; slot++)
      if (registers[slot] !== 0 && covered[slot] !== 1) complete = false;
    if (complete) {
      const live: number[] = [];
      appendLiveIn(allLive, fn.entry, live);
      const entry = new Uint8Array(count);
      for (const slot of live) if (slot !== undefined) entry[slot] = 1;
      entryLive = entry;
    }
  }
  return {
    registers,
    payloads,
    floatCount,
    saved,
    registerRoots,
    shared,
    entryLive,
    hasLoops,
  };
}
/** Registers for groups in rank order: per rank, a register index plus one,
 * or 0. A rank in `pairs` takes that index, always even, and the next one.
 * Without an interference matrix (row words per rank), each group takes
 * registers of its own; with one, the first that hold no interfering group. */
function rankedHomes(
  order: readonly number[],
  registers: number,
  matrix: Uint32Array | undefined,
  row: number,
  pairs?: Uint8Array,
): Uint8Array {
  const result = new Uint8Array(order.length);
  if (registers <= 0) return result;
  // Per register: the ranks it holds, as a row of the matrix's width.
  const width = matrix === undefined ? 0 : row,
    held = new Uint32Array(registers * width),
    taken = new Uint8Array(registers),
    ranked =
      matrix === undefined
        ? order.length
        : Math.min(order.length, rankedGroupLimit);
  function free(register: number, rank: number): boolean {
    if (register >= registers) return false;
    const rows = matrix;
    if (rows === undefined) return taken[register] !== 1;
    const last = rank >>> 5;
    for (let word = 0; word <= last; word++)
      if (
        ((rows[rank * width + word] ?? 0) &
          (held[register * width + word] ?? 0)) !==
        0
      )
        return false;
    return true;
  }
  function take(register: number, rank: number): void {
    taken[register] = 1;
    if (matrix === undefined) return;
    const at = register * width + (rank >>> 5);
    held[at] = (held[at] ?? 0) | (1 << (rank & 31));
  }
  for (let rank = 0; rank < ranked; rank++) {
    const pair = pairs !== undefined && pairs[rank] === 1;
    for (let register = 0; register < registers; register += pair ? 2 : 1) {
      if (!free(register, rank) || (pair && !free(register + 1, rank)))
        continue;
      take(register, rank);
      if (pair) take(register + 1, rank);
      result[rank] = register + 1;
      break;
    }
  }
  return result;
}
