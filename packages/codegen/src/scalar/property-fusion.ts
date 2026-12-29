import {
  blockSuccessors,
  instructionResult,
  stableDescriptors,
  stableRecordLayouts,
  visitInstructionOperands,
  type Block,
  type FunctionBodySource,
  type FunctionIR,
  type Instruction,
  type ModuleIR,
  type ScalarType,
} from "@tint/ir/scalar";

/** The part a block plays in a fused cached property access (or inline
 * element access, which misses and tests the same way): the access
 * itself (`access`, whose miss jumps to `miss` directly), the miss test the
 * branch reads (`test`, not emitted; the branch goes to `hit`), or both. */
export interface FusedPropertyAccess {
  readonly access: number | undefined;
  readonly miss: number;
  readonly test: number | undefined;
  readonly hit: number;
  /** Indices of the access block's stores after the load whose slots only
   * the skipped test reads (such as an inlined test's parameter): neither
   * edge observes them, so they are not emitted. */
  readonly skipped: readonly number[];
}

/** Instructions a miss may skip besides stores: block-local values without
 * effects that cannot trap. */
function skippable(op: Instruction): boolean {
  return (
    op.kind === "load" ||
    op.kind === "constant" ||
    op.kind === "string-literal" ||
    op.kind === "reference-none" ||
    op.kind === "general-none" ||
    op.kind === "closure-environment" ||
    op.kind === "record-read" ||
    op.kind === "general-is" ||
    (op.kind === "general-value" && op.unchecked === true)
  );
}

/** Whether some path from `start` reads one of `slots` before writing it:
 * a slot load, a terminator writing from the slot, or (conservatively) any
 * reach of an exception handler. Undefined past `budget` blocks. */
function slotsLiveAt(
  fn: FunctionIR,
  start: number,
  slots: readonly number[],
  budget: number,
): boolean | undefined {
  const seen = new Set<string>();
  const initial = slots.slice();
  initial.sort((a: number, b: number): number => a - b);
  const pending: { readonly block: number; readonly live: number[] }[] = [];
  pending.push({ block: start, live: initial });
  while (pending.length > 0) {
    const next = pending.pop();
    if (next === undefined) throw "property fusion worklist invariant";
    // Live sets only shrink along a path; each (block, set) is walked once.
    const key = String(next.block) + ":" + next.live.join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    if (seen.size > budget) return undefined;
    const block = fn.blocks[next.block];
    if (block === undefined) throw "property fusion block invariant";
    const live = next.live.slice();
    for (const op of block.instructions) {
      if (op === undefined) throw "property fusion instruction invariant";
      if (op.kind === "load" && live.indexOf(op.slot) >= 0) return true;
      if (op.kind === "store") {
        const at = live.indexOf(op.slot);
        if (at >= 0) live.splice(at, 1);
      }
    }
    if (live.length === 0) continue;
    const t = block.terminator;
    if (
      (t.kind === "record" || t.kind === "record-cell" || t.kind === "cell") &&
      t.operation !== "read" &&
      live.indexOf(t.slot) >= 0
    )
      return true;
    if (block.exception !== undefined) return true;
    for (const successor of blockSuccessors(block)) {
      if (successor === undefined) throw "property fusion successor invariant";
      pending.push({ block: successor, live });
    }
  }
  return false;
}

/** Blocks taking part in a fusable cached property access.
 *
 * A store qualifies when it is its block's last instruction and the branch
 * reads its result (true selects the consequent, the hit).
 *
 * A load qualifies when only skippable instructions and stores follow it in
 * its block, which either ends in the branch or jumps to a block (with no
 * other predecessor) of slot loads and constants only that ends in it, and
 * the branch reads the absent test of the load's value (directly or through
 * slots it was stored to) as the block's last instruction. Every slot those
 * stores write must be dead where the miss continues, so skipping them is
 * unobservable. */
/** A load whose miss is the absent value (or a script-entry whose miss is null). */
function missingLoad(op: Instruction | undefined): boolean {
  return (
    op?.kind === "property-load" ||
    op?.kind === "script-entry" ||
    op?.kind === "global-cell" ||
    op?.kind === "element-load" ||
    op?.kind === "general-element-load" ||
    op?.kind === "element-length" ||
    op?.kind === "global-chain"
  );
}
/** Predecessor counts over normal and exceptional edges. */
function predecessorCounts(fn: FunctionIR): Uint32Array {
  const counts = new Uint32Array(fn.blocks.length);
  for (const block of fn.blocks) {
    if (block === undefined) throw "property fusion block invariant";
    for (const successor of blockSuccessors(block))
      if (successor !== undefined)
        counts[successor] = (counts[successor] ?? 0) + 1;
  }
  return counts;
}
/** What follows a property-load: the values and slots holding its value,
 * and every slot stored after it. */
interface LoadUses {
  readonly aliases: Set<number>;
  readonly aliasSlots: number[];
  readonly stored: number[];
}
/** Track a store or load after the access; false for anything else. */
function followLoad(uses: LoadUses, op: Instruction): boolean {
  if (op.kind === "store") {
    uses.stored.push(op.slot);
    const at = uses.aliasSlots.indexOf(op.slot);
    if (uses.aliases.has(op.value)) {
      if (at < 0) uses.aliasSlots.push(op.slot);
    } else if (at >= 0) uses.aliasSlots.splice(at, 1);
    return true;
  }
  if (op.kind === "load") {
    if (uses.aliasSlots.indexOf(op.slot) >= 0) uses.aliases.add(op.id);
    return true;
  }
  return false;
}

/** Blocks taking part in a fusable cached property access.
 *
 * A store qualifies when it is its block's last instruction and the branch
 * reads its result (true selects the consequent, the hit).
 *
 * A load qualifies when only skippable instructions and stores follow it in
 * its block, which either ends in the branch or jumps to a block (with no
 * other predecessor) of slot loads and constants only that ends in it, and
 * the branch reads the absent test of the load's value (directly or through
 * slots it was stored to) as the block's last instruction. Every slot those
 * stores write must be dead where the miss continues, so skipping them is
 * unobservable. */
export function fusedPropertyAccesses(
  fn: FunctionIR,
  budget: number = 4096,
): ReadonlyMap<number, FusedPropertyAccess> {
  const fused = new Map<number, FusedPropertyAccess>();
  const none = new Uint32Array(0);
  let counted: Uint32Array = none;
  for (const block of fn.blocks) {
    if (block === undefined) throw "property fusion block invariant";
    const t = block.terminator;
    const final = block.instructions[block.instructions.length - 1];
    if (
      t.kind === "branch" &&
      t.consequent !== t.alternate &&
      final !== undefined &&
      (final.kind === "property-store" ||
        final.kind === "element-store" ||
        final.kind === "general-element-store") &&
      final.id === t.condition
    ) {
      fused.set(block.id, {
        access: final.id,
        miss: t.alternate,
        test: final.id,
        hit: t.consequent,
        skipped: [],
      });
      continue;
    }
    // The last property-load (or element-load) and what follows it.
    let index = block.instructions.length - 1;
    while (index >= 0 && !missingLoad(block.instructions[index])) index--;
    const load = block.instructions[index];
    if (
      load === undefined ||
      (load.kind !== "property-load" &&
        load.kind !== "script-entry" &&
        load.kind !== "global-cell" &&
        load.kind !== "element-load" &&
        load.kind !== "general-element-load" &&
        load.kind !== "element-length" &&
        load.kind !== "global-chain")
    )
      continue;
    const isScriptEntry =
      load.kind === "script-entry" || load.kind === "global-cell";
    const noneIds = isScriptEntry ? new Set<number>() : undefined;
    if (noneIds !== undefined) {
      for (const op of block.instructions)
        if (op !== undefined && op.kind === "reference-none")
          noneIds.add(op.id);
    }
    const uses: LoadUses = {
      aliases: new Set<number>(),
      aliasSlots: [],
      stored: [],
    };
    uses.aliases.add(load.id);
    const last = block.instructions.length - 1;
    let valid: boolean = true;
    for (let next = index + 1; next <= last && valid; next++) {
      const op = block.instructions[next];
      if (op === undefined) throw "property fusion instruction invariant";
      if (
        isScriptEntry &&
        op.kind === "binary" &&
        (op.operator === "===" ||
          op.operator === "!==" ||
          op.operator === "==" ||
          op.operator === "!=") &&
        ((uses.aliases.has(op.left) && noneIds?.has(op.right) === true) ||
          (uses.aliases.has(op.right) && noneIds?.has(op.left) === true))
      )
        continue;
      if (!followLoad(uses, op) && !skippable(op)) valid = false;
    }
    if (!valid) continue;
    let testBlock: Block = block;
    let testStart = index + 1;
    if (t.kind === "jump") {
      const target = fn.blocks[t.target];
      if (target === undefined || target.id === block.id) continue;
      if (counted.length === 0) counted = predecessorCounts(fn);
      const predecessors = counted;
      if (predecessors[target.id] !== 1 || target.exception !== undefined)
        continue;
      for (let next = 0; next < target.instructions.length && valid; next++) {
        const op = target.instructions[next];
        if (op === undefined) throw "property fusion instruction invariant";
        if (op.kind === "load") followLoad(uses, op);
        else if (op.kind === "reference-none") {
          noneIds?.add(op.id);
        } else if (
          isScriptEntry &&
          op.kind === "binary" &&
          (op.operator === "===" ||
            op.operator === "!==" ||
            op.operator === "==" ||
            op.operator === "!=") &&
          ((uses.aliases.has(op.left) && noneIds?.has(op.right) === true) ||
            (uses.aliases.has(op.right) && noneIds?.has(op.left) === true))
        )
          continue;
        else if (
          op.kind !== "constant" &&
          op.kind !== "general-none" &&
          !(op.kind === "general-is" && op.type === "absent")
        )
          valid = false;
      }
      if (!valid) continue;
      testBlock = target;
      testStart = 0;
    }
    const branch = testBlock.terminator;
    if (branch.kind !== "branch" || branch.consequent === branch.alternate)
      continue;
    let testId = -1;
    let testIndex = -1;
    let hitTarget = branch.alternate;
    let missTarget = branch.consequent;
    for (let next = testStart; next < testBlock.instructions.length; next++) {
      const op = testBlock.instructions[next];
      if (op === undefined) continue;
      if (
        !isScriptEntry &&
        op.kind === "general-is" &&
        op.type === "absent" &&
        op.id === branch.condition &&
        uses.aliases.has(op.value)
      ) {
        testId = op.id;
        testIndex = next;
        hitTarget = branch.alternate;
        missTarget = branch.consequent;
        break;
      }
      if (
        isScriptEntry &&
        op.kind === "binary" &&
        (op.operator === "===" ||
          op.operator === "!==" ||
          op.operator === "==" ||
          op.operator === "!=") &&
        op.id === branch.condition &&
        ((uses.aliases.has(op.left) && noneIds?.has(op.right) === true) ||
          (uses.aliases.has(op.right) && noneIds?.has(op.left) === true))
      ) {
        testId = op.id;
        testIndex = next;
        const hitOnTrue = op.operator === "!==" || op.operator === "!=";
        hitTarget = hitOnTrue ? branch.consequent : branch.alternate;
        missTarget = hitOnTrue ? branch.alternate : branch.consequent;
        break;
      }
    }
    if (testId < 0) continue;
    // The skipped test value may only be consumed by the branch terminator.
    let usedByOp = false;
    for (
      let next = testIndex + 1;
      next < testBlock.instructions.length && !usedByOp;
      next++
    ) {
      const op = testBlock.instructions[next];
      if (op !== undefined)
        visitInstructionOperands(op, (id) => {
          if (id === branch.condition) usedByOp = true;
        });
    }
    if (usedByOp) continue;
    // Skipping stores after the access on the miss path must be unobservable.
    if (
      uses.stored.length > 0 &&
      slotsLiveAt(fn, missTarget, uses.stored, budget) !== false
    )
      continue;
    // A store no later instruction of the block reads, whose slot only
    // the test block loads (for the test alone) and is dead on the hit
    // edge, is not emitted.
    const skipped: number[] = [];
    if (testBlock !== block)
      for (let next = index + 1; next <= last; next++) {
        const op = block.instructions[next];
        if (op === undefined) throw "property fusion instruction invariant";
        if (op.kind !== "store") continue;
        let read: boolean = false;
        for (let later = next + 1; later <= last; later++) {
          const after = block.instructions[later];
          if (after === undefined)
            throw "property fusion instruction invariant";
          if (after.kind === "load" && after.slot === op.slot) read = true;
        }
        const slots: number[] = [];
        slots.push(op.slot);
        if (!read && slotsLiveAt(fn, hitTarget, slots, budget) === false)
          skipped.push(next);
      }
    fused.set(block.id, {
      access: load.id,
      miss: missTarget,
      test: testBlock === block ? testId : undefined,
      hit: hitTarget,
      skipped,
    });
    if (testBlock !== block)
      fused.set(testBlock.id, {
        access: undefined,
        miss: missTarget,
        test: testId,
        hit: hitTarget,
        skipped: [],
      });
  }
  return fused;
}

function recordBearingType(type: ScalarType | "void"): boolean {
  return (
    type === "reference" ||
    type === "optional-reference" ||
    type === "general" ||
    type === "primitive"
  );
}

/** Whole-module flow-insensitive analysis of closed-world IR: returns packed
 * `record * 65536 + field` keys for record fields whose every written value
 * across the module is either `none` or a `scriptEntry` closure (always a
 * `functionRecord` with the script-entry ABI signature). */
export function provenScriptEntryFields(
  module: ModuleIR,
  maxWork: number = 10000000,
  closedEntry: boolean = false,
  closedRoots: readonly number[] | undefined = undefined,
  bodies?: FunctionBodySource,
): ReadonlySet<number> | undefined {
  if (!Number.isSafeInteger(maxWork) || maxWork < 0) return undefined;
  if (module.functions.some((fn) => fn !== undefined && fn.import === true))
    return undefined;
  const closedWorld = stableRecordLayouts(module, bodies);
  if (!closedWorld && !stableDescriptors(module, bodies)) return undefined;
  const records = module.records ?? [],
    functions = module.functions;
  if (records.length === 0) return undefined;
  if (closedRoots !== undefined)
    for (const root of closedRoots)
      if (
        root === undefined ||
        !Number.isInteger(root) ||
        root < 0 ||
        root >= functions.length
      )
        return undefined;

  const slotBases = new Uint32Array(functions.length),
    denseBases = new Uint32Array(functions.length),
    denseExtents = new Uint32Array(functions.length),
    fieldBases = new Uint32Array(records.length);
  let work = 0,
    nodes = functions.length,
    valueCount = 0,
    denseSize = 0,
    edgeCapacity = 0,
    externalReturns = false;

  for (const header of functions) {
    if (header === undefined) throw "script entry fields function invariant";
    const fn = bodies?.get(header.id) ?? header;
    try {
      if (++work > maxWork) return undefined;
      if (fn.environment !== undefined) return undefined;
      if (
        closedRoots === undefined ? fn.exported : closedRoots.includes(fn.id)
      ) {
        if (fn.receiverSlot !== undefined) return undefined;
        if (!closedEntry && recordBearingType(fn.returnType))
          externalReturns = true;
        for (const s of fn.parameters) {
          if (s === undefined) throw "script entry fields param invariant";
          const t = fn.slots[s];
          if (t !== undefined && recordBearingType(t)) return undefined;
        }
      }
      slotBases[fn.id] = nodes;
      nodes += fn.slots.length;
      let functionValues = 0,
        maximumValue = -1;
      for (const block of fn.blocks) {
        if (block === undefined) throw "script entry fields block invariant";
        for (const op of block.instructions) {
          if (op === undefined)
            throw "script entry fields instruction invariant";
          if (++work > maxWork) return undefined;
          const id = instructionResult(op);
          if (id !== undefined) {
            if (id > maximumValue) maximumValue = id;
            functionValues++;
            valueCount++;
          }
          edgeCapacity +=
            op.kind === "call"
              ? op.arguments.length + 2
              : op.kind === "record-new"
                ? op.arguments.length
                : 1;
        }
        edgeCapacity++;
      }
      const extent = maximumValue + 1;
      if (extent <= functionValues * 4 + 16 && extent <= maxWork - denseSize) {
        denseBases[fn.id] = denseSize + 1;
        denseExtents[fn.id] = extent;
        denseSize += extent;
      }
    } finally {
      bodies?.release(header.id);
    }
  }
  const firstField = nodes;
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record === undefined) throw "script entry fields record invariant";
    if (++work > maxWork) return undefined;
    fieldBases[i] = nodes;
    nodes += record.fields.length;
  }
  const firstValue = nodes;
  nodes += valueCount;
  if (nodes > maxWork || edgeCapacity > maxWork || nodes > 0x0fffffff)
    return undefined;

  // 4-element total order lattice: 0 = untouched, 1 = none-only,
  // 2 = scriptEntry-or-none, 3 = non-scriptEntry / unknown.
  const states = new Uint8Array(nodes),
    denseValues = new Uint32Array(denseSize),
    sparseValues = new Map<number, number>(),
    heads = new Int32Array(nodes),
    edgeTo = new Uint32Array(edgeCapacity),
    edgeNext = new Int32Array(edgeCapacity),
    queued = new Uint8Array(nodes),
    queue = new Uint32Array(nodes);
  for (let i = 0; i < nodes; i++) heads[i] = -1;
  let edgeCount = 0,
    queueHead = 0,
    queueTail = 0;

  function merge(node: number, state: number): void {
    const cur = states[node] ?? 0;
    if (state <= cur) return;
    states[node] = state;
    if (queued[node] === 0) {
      queued[node] = 1;
      queue[queueTail] = node;
      queueTail = (queueTail + 1) % nodes;
    }
  }
  function edge(from: number, to: number): void {
    if (from === to) return;
    const idx = edgeCount++;
    edgeTo[idx] = to;
    edgeNext[idx] = heads[from] ?? -1;
    heads[from] = idx;
  }
  function slotNode(fnId: number, s: number): number {
    return (slotBases[fnId] ?? 0) + s;
  }
  function fieldNode(r: number, f: number): number {
    return (fieldBases[r] ?? 0) + f;
  }
  function valueNode(fnId: number, id: number): number {
    const base = denseBases[fnId] ?? 0;
    if (base > 0) return denseValues[base - 1 + id] ?? 0;
    return sparseValues.get(fnId * 4294967296 + id) ?? 0;
  }

  let nextValue = firstValue;
  for (const header of functions) {
    if (header === undefined) continue;
    const fn = bodies?.get(header.id) ?? header;
    try {
      const base = denseBases[fn.id] ?? 0;
      for (const block of fn.blocks) {
        if (block === undefined) continue;
        for (const op of block.instructions) {
          if (op === undefined) continue;
          const id = instructionResult(op);
          if (id === undefined) continue;
          const node = nextValue++;
          if (base > 0) denseValues[base - 1 + id] = node;
          else sparseValues.set(fn.id * 4294967296 + id, node);
        }
      }
    } finally {
      bodies?.release(header.id);
    }
  }

  for (const header of functions) {
    if (header === undefined) continue;
    const fn = bodies?.get(header.id) ?? header;
    try {
      if (fn.receiverSlot !== undefined)
        merge(slotNode(fn.id, fn.receiverSlot), 3);
      if (
        closedRoots === undefined ? fn.exported : closedRoots.includes(fn.id)
      ) {
        for (const param of fn.parameters)
          if (param !== undefined) merge(slotNode(fn.id, param), 3);
      }
      for (const block of fn.blocks) {
        if (block === undefined) continue;
        if (block.exception !== undefined)
          merge(slotNode(fn.id, block.exception.slot), 3);
        for (const op of block.instructions) {
          if (op === undefined) continue;
          if (++work > maxWork) return undefined;
          if (op.kind === "function-new" || op.kind === "function-address") {
            const escapedTarget = functions[op.target];
            if (escapedTarget !== undefined)
              for (const param of escapedTarget.parameters)
                if (param !== undefined)
                  merge(slotNode(escapedTarget.id, param), 3);
          }
          const id = instructionResult(op);
          const res = id === undefined ? 0 : valueNode(fn.id, id);
          switch (op.kind) {
            case "function-new":
              merge(res, functions[op.target]?.scriptEntry === true ? 2 : 3);
              break;
            case "script-entry":
              merge(res, 2);
              break;
            case "reference-none":
              merge(res, 1);
              break;
            case "reference-wrap":
            case "reference-value":
              edge(valueNode(fn.id, op.value), res);
              break;
            case "store":
              edge(valueNode(fn.id, op.value), slotNode(fn.id, op.slot));
              break;
            case "load":
              edge(slotNode(fn.id, op.slot), res);
              break;
            case "record-new":
              merge(res, 3);
              for (let i = 0; i < op.arguments.length; i++) {
                const arg = op.arguments[i];
                if (arg !== undefined)
                  edge(valueNode(fn.id, arg), fieldNode(op.record, i));
              }
              break;
            case "record-read":
              edge(fieldNode(op.record, op.field), res);
              break;
            case "record-slot-write":
              for (let i = 0; i < op.count; i++)
                merge(fieldNode(op.record, op.field + i), 3);
              break;
            case "property-store":
              merge(fieldNode(op.record, 0), 3);
              for (let i = 0; i < op.count; i++)
                merge(fieldNode(op.record, op.field + i), 3);
              break;
            case "call": {
              const target = functions[op.target];
              if (target !== undefined) {
                for (let i = 0; i < op.arguments.length; i++) {
                  const arg = op.arguments[i],
                    param = target.parameters[i];
                  if (arg !== undefined && param !== undefined)
                    edge(valueNode(fn.id, arg), slotNode(target.id, param));
                }
                if (id !== undefined) edge(target.id, res);
              } else if (id !== undefined) merge(res, 3);
              break;
            }
            case "call-indirect": {
              const target = functions[op.target];
              if (target !== undefined)
                for (const param of target.parameters)
                  if (param !== undefined) merge(slotNode(target.id, param), 3);
              if (id !== undefined) merge(res, 3);
              break;
            }
            default:
              if (id !== undefined) merge(res, 3);
          }
        }
        const term = block.terminator;
        if (term.kind === "return" && term.value !== undefined)
          edge(valueNode(fn.id, term.value), fn.id);
        else if (term.kind === "record" || term.kind === "record-cell") {
          if (term.operation === "read")
            edge(
              fieldNode(term.record, term.field),
              slotNode(fn.id, term.slot),
            );
          else
            edge(
              slotNode(fn.id, term.slot),
              fieldNode(term.record, term.field),
            );
        } else if (term.kind === "cell" && term.operation === "read")
          merge(slotNode(fn.id, term.slot), 3);
      }
    } finally {
      bodies?.release(header.id);
    }
  }

  while (queueHead !== queueTail) {
    const node = queue[queueHead] ?? 0;
    queueHead = (queueHead + 1) % nodes;
    queued[node] = 0;
    const st = states[node] ?? 0;
    for (let e = heads[node] ?? -1; e !== -1; e = edgeNext[e] ?? -1) {
      if (++work > maxWork) return undefined;
      merge(edgeTo[e] ?? 0, st);
    }
  }

  const proven = new Set<number>();
  for (let r = 0; r < records.length; r++) {
    const record = records[r];
    if (record === undefined) continue;
    const base = fieldBases[r] ?? firstField;
    const limit = Math.min(record.fields.length, 65536);
    for (let f = 0; f < limit; f++) {
      if (states[base + f] !== 2) continue;
      if (
        (!closedWorld || externalReturns) &&
        record.fields[f]?.mutable === true
      )
        continue;
      proven.add(r * 65536 + f);
    }
  }
  return proven.size > 0 ? proven : undefined;
}

/** Value IDs within `fn` proven to hold a `scriptEntry` closure (always a
 * `functionRecord` with the script-entry ABI signature):
 * - `2`: proven non-null (from `script-entry` or `function-new` of a scriptEntry).
 * - `1`: proven nullable (either null or a `scriptEntry` closure, e.g. loaded
 *   from a closed-world field in `provenFields`; callers still emit a null check).
 * Undefined when `fn` contains no `call-indirect` with `scriptArguments` or no
 * proven callees. */
export function scriptEntryCalleeValues(
  fn: FunctionIR,
  provenFields?: ReadonlySet<number>,
  module?: ModuleIR,
): ReadonlyMap<number, number> | undefined {
  let hasScriptCall = false;
  for (const block of fn.blocks) {
    if (block === undefined) throw "script entry analysis block invariant";
    for (const op of block.instructions) {
      if (
        op !== undefined &&
        op.kind === "call-indirect" &&
        op.scriptArguments !== undefined
      ) {
        hasScriptCall = true;
        break;
      }
    }
    if (hasScriptCall) break;
  }
  if (!hasScriptCall) return undefined;
  const ineligible = new Set<number>();
  for (const param of fn.parameters)
    if (param !== undefined) ineligible.add(param);
  const receiverSlot = fn.receiverSlot;
  if (receiverSlot !== undefined) ineligible.add(receiverSlot);
  const closureEnvironment = fn.closureEnvironment;
  if (closureEnvironment !== undefined) ineligible.add(closureEnvironment);
  const slotStores = new Map<number, number[]>();
  // Value state: 1 = none-only, 2 = nullable scriptEntry, 3 = non-null scriptEntry.
  const state = new Map<number, number>();
  // Track slots written by proven `record`/`record-cell` read terminators.
  const slotHasProvenRecordRead = new Set<number>();
  for (const block of fn.blocks) {
    if (block === undefined) throw "script entry analysis block invariant";
    const exception = block.exception;
    if (exception !== undefined) ineligible.add(exception.slot);
    const t = block.terminator;
    if (
      (t.kind === "record" || t.kind === "record-cell") &&
      t.operation === "read"
    ) {
      if (
        provenFields !== undefined &&
        t.field < 65536 &&
        provenFields.has(t.record * 65536 + t.field)
      )
        slotHasProvenRecordRead.add(t.slot);
      else ineligible.add(t.slot);
    } else if (t.kind === "cell" && t.operation === "read")
      ineligible.add(t.slot);
    for (const op of block.instructions) {
      if (op === undefined) throw "script entry analysis instruction invariant";
      if (op.kind === "script-entry") state.set(op.id, 3);
      else if (
        op.kind === "function-new" &&
        module?.functions[op.target]?.scriptEntry === true
      )
        state.set(op.id, 3);
      else if (
        op.kind === "record-read" &&
        provenFields !== undefined &&
        op.field < 65536 &&
        provenFields.has(op.record * 65536 + op.field)
      )
        state.set(op.id, 2);
      else if (op.kind === "reference-none") state.set(op.id, 1);
      else if (op.kind === "store") {
        let list = slotStores.get(op.slot);
        if (list === undefined) {
          list = [];
          slotStores.set(op.slot, list);
        }
        list.push(op.value);
      }
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const block of fn.blocks) {
      if (block === undefined) throw "script entry analysis block invariant";
      for (const op of block.instructions) {
        if (op === undefined)
          throw "script entry analysis instruction invariant";
        if (op.kind === "reference-value" || op.kind === "reference-wrap") {
          const st = state.get(op.value) ?? 0;
          if (st >= 2 && (state.get(op.id) ?? 0) !== st) {
            state.set(op.id, st);
            changed = true;
          }
        } else if (op.kind === "load" && !ineligible.has(op.slot)) {
          const stores = slotStores.get(op.slot);
          const hasRecRead = slotHasProvenRecordRead.has(op.slot);
          if ((stores !== undefined && stores.length > 0) || hasRecRead) {
            let hasNonNull = false,
              hasNullable = hasRecRead,
              hasNone = false,
              ok = true;
            if (stores !== undefined) {
              for (const stored of stores) {
                const st = stored === undefined ? 0 : (state.get(stored) ?? 0);
                if (st === 0) {
                  ok = false;
                  break;
                }
                if (st === 3) hasNonNull = true;
                else if (st === 2) hasNullable = true;
                else hasNone = true;
              }
            }
            if (ok && (hasNonNull || hasNullable)) {
              const joined = hasNullable || hasNone ? 2 : 3;
              if ((state.get(op.id) ?? 0) !== joined) {
                state.set(op.id, joined);
                changed = true;
              }
            }
          }
        }
      }
    }
  }
  const result = new Map<number, number>();
  for (const [id, st] of state) {
    if (st === 3) result.set(id, 2);
    else if (st === 2) result.set(id, 1);
  }
  return result.size > 0 ? result : undefined;
}

/** Forward dataflow facts for general object receivers:
 * - `tagKnown`: `property-load` / `property-store` IDs whose `object` is
 *   proven to carry tag === 5 on every reaching path (skip tag test & string
 *   cold stub).
 * - `boolKnownTrue` / `boolKnownFalse`: `general-record-is` and `general-is`
 *   IDs whose boolean result is statically proven on every reaching path. */
export interface KnownObjectFacts {
  readonly tagKnown: ReadonlySet<number>;
  readonly recordKnown: ReadonlySet<number>;
  readonly boolKnownTrue: ReadonlySet<number>;
  readonly boolKnownFalse: ReadonlySet<number>;
}

// Per-slot lattice state: <= -100 = proven either exact record `-(st + 100)` or
// string primitive (tag 3), -3 = proven non-object (undefined/null), -2 =
// unknown, -1 = object tag 5 (record unknown), >= 0 = proven non-null object
// with that exact record descriptor ID.
const objectNotObject = -3,
  objectUnknown = -2,
  objectTagOnly = -1;

function encodeRecordOrString(record: number): number {
  return -(record + 100);
}

function isRecordOrString(state: number): boolean {
  return state <= -100;
}

function decodeRecordOrString(state: number): number {
  return -state - 100;
}

function refineObjectState(current: number, incoming: number): number {
  if (incoming === objectTagOnly && current >= 0) return current;
  if (isRecordOrString(incoming)) {
    if (current >= 0) return current;
    if (current === objectTagOnly) return decodeRecordOrString(incoming);
  }
  return incoming;
}

export function knownObjectFacts(
  fn: FunctionIR,
  fusedAccesses: ReadonlyMap<number, FusedPropertyAccess> | undefined,
): KnownObjectFacts | undefined {
  let hasTarget = false;
  for (const block of fn.blocks) {
    if (block === undefined) throw "known object tag block invariant";
    for (const op of block.instructions) {
      if (
        op !== undefined &&
        (op.kind === "property-load" ||
          op.kind === "property-store" ||
          op.kind === "element-load" ||
          op.kind === "element-store" ||
          op.kind === "general-element-load" ||
          op.kind === "general-element-store" ||
          op.kind === "element-length" ||
          op.kind === "script-entry" ||
          op.kind === "general-record-is")
      ) {
        hasTarget = true;
        break;
      }
    }
    if (hasTarget) break;
  }
  if (!hasTarget) return undefined;
  const generalSlots = new Map<number, number>();
  for (let slot = 0; slot < fn.slots.length; slot++) {
    if (fn.slots[slot] === "general") generalSlots.set(slot, generalSlots.size);
  }
  const slotCount = generalSlots.size;
  const blockCount = fn.blocks.length;
  const inKnown: (Int32Array | undefined)[] = [];
  for (let index = 0; index < blockCount; index++) inKnown.push(undefined);
  const entryKnown = new Int32Array(slotCount);
  entryKnown.fill(objectUnknown);
  inKnown[fn.entry] = entryKnown;
  const worklist: number[] = [fn.entry];
  const queued = new Uint8Array(blockCount);
  queued[fn.entry] = 1;
  function propagate(target: number, edgeOut: Int32Array): void {
    if (target === fn.entry) return;
    const existing = inKnown[target];
    if (existing === undefined) {
      inKnown[target] = edgeOut.slice();
      if (queued[target] === 0) {
        queued[target] = 1;
        worklist.push(target);
      }
      return;
    }
    let changed = false;
    for (let i = 0; i < slotCount; i++) {
      const a = existing[i] ?? objectUnknown,
        b = edgeOut[i] ?? objectUnknown;
      if (a === objectUnknown || a === b) continue;
      let next: number = objectUnknown;
      if (a >= 0 && b === encodeRecordOrString(a)) next = b;
      else if (b >= 0 && a === encodeRecordOrString(b)) next = a;
      else if (a >= objectTagOnly && b >= objectTagOnly) next = objectTagOnly;
      if (next !== a) {
        existing[i] = next;
        changed = true;
      }
    }
    if (changed && queued[target] === 0) {
      queued[target] = 1;
      worklist.push(target);
    }
  }
  const maxSteps = Math.max(256, blockCount * 16);
  let steps = 0;
  const valueState = new Map<number, number>();
  const valueRecord = new Map<number, number>();
  const valueSlot = new Map<number, number>();
  const valueSlotVersion = new Map<number, number>();
  const recordIsSlot = new Map<number, number>();
  const recordIsVersion = new Map<number, number>();
  const recordIsState = new Map<number, number>();
  const recordIsNegated = new Set<number>();
  const slotVersion = new Uint32Array(slotCount);
  const storedSlots = new Uint8Array(slotCount);
  // Block-local copy relation: slotAliasOf[dst] = src when dst was assigned
  // from an unmodified load of src in this block (e.g. boundReceiver = rawReceiver
  // right before `if (!isOrdinaryObject(rawReceiver))`).
  const slotAliasOf = new Int32Array(slotCount);
  function invalidateAliases(written: number): void {
    slotAliasOf[written] = -1;
    for (let k = 0; k < slotCount; k++)
      if (slotAliasOf[k] === written) slotAliasOf[k] = -1;
  }
  function markSlotAndAliases(
    slots: Int32Array,
    target: number,
    state: number,
  ): void {
    const cur = slots[target] ?? objectUnknown;
    slots[target] = refineObjectState(cur, state);
    const src = slotAliasOf[target] ?? -1;
    if (src >= 0)
      slots[src] = refineObjectState(slots[src] ?? objectUnknown, state);
    for (let k = 0; k < slotCount; k++) {
      const alias = slotAliasOf[k] ?? -1;
      if (alias === target || (src >= 0 && alias === src)) {
        slots[k] = refineObjectState(slots[k] ?? objectUnknown, state);
      }
    }
  }
  while (worklist.length > 0) {
    if (++steps > maxSteps) return undefined;
    const blockId = worklist.pop();
    if (blockId === undefined) break;
    queued[blockId] = 0;
    const block = fn.blocks[blockId];
    const entry = inKnown[blockId];
    if (block === undefined || entry === undefined) continue;
    const knownSlots = entry.slice();
    valueState.clear();
    valueRecord.clear();
    valueSlot.clear();
    valueSlotVersion.clear();
    recordIsSlot.clear();
    recordIsVersion.clear();
    recordIsState.clear();
    recordIsNegated.clear();
    slotVersion.fill(0);
    storedSlots.fill(0);
    slotAliasOf.fill(-1);
    const fusion = fusedAccesses?.get(blockId);
    let missOut: Int32Array | undefined = undefined;
    for (const op of block.instructions) {
      if (op === undefined) throw "known object tag instruction invariant";
      if (op.kind === "general-none" || op.kind === "general-null") {
        valueState.set(op.id, objectNotObject);
      } else if (op.kind === "record-new") {
        valueRecord.set(op.id, op.record);
      } else if (op.kind === "general-wrap") {
        const rec = valueRecord.get(op.value);
        if (rec !== undefined) valueState.set(op.id, rec);
      } else if (op.kind === "load") {
        const idx = generalSlots.get(op.slot);
        if (idx !== undefined) {
          valueSlot.set(op.id, idx);
          valueSlotVersion.set(op.id, slotVersion[idx] ?? 0);
          const st = knownSlots[idx] ?? objectUnknown;
          if (st !== objectUnknown) valueState.set(op.id, st);
        }
      } else if (op.kind === "store") {
        const idx = generalSlots.get(op.slot);
        if (idx !== undefined) {
          storedSlots[idx] = 1;
          slotVersion[idx] = (slotVersion[idx] ?? 0) + 1;
          invalidateAliases(idx);
          const srcIdx = valueSlot.get(op.value);
          if (
            srcIdx !== undefined &&
            srcIdx !== idx &&
            valueSlotVersion.get(op.value) === (slotVersion[srcIdx] ?? 0)
          ) {
            const root = slotAliasOf[srcIdx] ?? -1;
            slotAliasOf[idx] = root >= 0 ? root : srcIdx;
          }
          knownSlots[idx] = valueState.get(op.value) ?? objectUnknown;
        }
      } else if (op.kind === "general-record-is") {
        const idx = valueSlot.get(op.value);
        if (idx !== undefined) {
          const ver = valueSlotVersion.get(op.value);
          if (ver !== undefined && ver === (slotVersion[idx] ?? 0)) {
            recordIsSlot.set(op.id, idx);
            recordIsVersion.set(op.id, ver);
            recordIsState.set(op.id, op.record);
          }
        }
      } else if (op.kind === "general-is" && op.type === "object") {
        const idx = valueSlot.get(op.value);
        if (idx !== undefined) {
          const ver = valueSlotVersion.get(op.value);
          if (ver !== undefined && ver === (slotVersion[idx] ?? 0)) {
            recordIsSlot.set(op.id, idx);
            recordIsVersion.set(op.id, ver);
            recordIsState.set(op.id, objectTagOnly);
          }
        }
      } else if (op.kind === "general-is" && op.type === "string") {
        const idx = valueSlot.get(op.value);
        if (idx !== undefined) {
          const ver = valueSlotVersion.get(op.value);
          const st = valueState.get(op.value) ?? objectUnknown;
          if (
            ver !== undefined &&
            ver === (slotVersion[idx] ?? 0) &&
            isRecordOrString(st)
          ) {
            recordIsSlot.set(op.id, idx);
            recordIsVersion.set(op.id, ver);
            recordIsState.set(op.id, decodeRecordOrString(st));
            recordIsNegated.add(op.id);
          }
        }
      } else if (op.kind === "unary" && op.operator === "!") {
        const idx = recordIsSlot.get(op.operand);
        if (idx !== undefined) {
          const ver = recordIsVersion.get(op.operand);
          const st = recordIsState.get(op.operand);
          if (
            ver !== undefined &&
            st !== undefined &&
            ver === (slotVersion[idx] ?? 0)
          ) {
            recordIsSlot.set(op.id, idx);
            recordIsVersion.set(op.id, ver);
            recordIsState.set(op.id, st);
            if (!recordIsNegated.has(op.operand)) recordIsNegated.add(op.id);
          }
        }
      } else if (
        (op.kind === "property-load" || op.kind === "property-store") &&
        fusion !== undefined &&
        fusion.access === op.id
      ) {
        missOut = knownSlots.slice();
        // Own loads and stores always require tag === 5 and OrdinaryObject
        // shape match (`op.record`). Inherited loads accept string primitives
        // (tag === 3) unless `op.object` is already proven to hold tag === 5.
        const prior = valueState.get(op.object) ?? objectUnknown;
        const nextState =
          op.kind === "property-store" ||
          !op.inherited ||
          prior >= objectTagOnly
            ? op.record
            : encodeRecordOrString(op.record);
        valueState.set(op.object, refineObjectState(prior, nextState));
        const idx = valueSlot.get(op.object);
        if (
          idx !== undefined &&
          valueSlotVersion.get(op.object) === (slotVersion[idx] ?? 0)
        )
          markSlotAndAliases(knownSlots, idx, nextState);
      } else if (
        (op.kind === "element-load" ||
          op.kind === "element-store" ||
          op.kind === "general-element-load" ||
          op.kind === "general-element-store" ||
          op.kind === "element-length") &&
        fusion !== undefined &&
        fusion.access === op.id
      ) {
        missOut = knownSlots.slice();
        valueState.set(op.object, op.record);
        const idx = valueSlot.get(op.object);
        if (
          idx !== undefined &&
          valueSlotVersion.get(op.object) === (slotVersion[idx] ?? 0)
        )
          markSlotAndAliases(knownSlots, idx, op.record);
      } else if (
        op.kind === "script-entry" &&
        fusion !== undefined &&
        fusion.access === op.id
      ) {
        missOut = knownSlots.slice();
        valueState.set(op.callee, op.objectRecord);
        const idx = valueSlot.get(op.callee);
        if (
          idx !== undefined &&
          valueSlotVersion.get(op.callee) === (slotVersion[idx] ?? 0)
        )
          markSlotAndAliases(knownSlots, idx, op.objectRecord);
      }
    }
    const exception = block.exception;
    if (exception !== undefined) {
      const exOut = entry.slice();
      for (let i = 0; i < slotCount; i++)
        if (storedSlots[i] === 1) exOut[i] = objectUnknown;
      const exIdx = generalSlots.get(exception.slot);
      if (exIdx !== undefined) exOut[exIdx] = objectUnknown;
      propagate(exception.target, exOut);
    }
    const t = block.terminator;
    if (
      (t.kind === "record" || t.kind === "record-cell" || t.kind === "cell") &&
      t.operation === "read"
    ) {
      const idx = generalSlots.get(t.slot);
      if (idx !== undefined) {
        knownSlots[idx] = objectUnknown;
        invalidateAliases(idx);
      }
    }
    if (
      fusion !== undefined &&
      fusion.access !== undefined &&
      missOut !== undefined
    ) {
      propagate(fusion.miss, missOut);
      if (t.kind === "branch") propagate(fusion.hit, knownSlots);
      else if (t.kind === "jump") propagate(t.target, knownSlots);
    } else if (t.kind === "branch") {
      if (
        fusion !== undefined &&
        fusion.test === t.condition &&
        fusion.access === undefined
      ) {
        propagate(fusion.hit, knownSlots);
      } else {
        const recSlot = recordIsSlot.get(t.condition);
        const recVer = recordIsVersion.get(t.condition);
        const recState = recordIsState.get(t.condition);
        if (
          recSlot !== undefined &&
          recVer !== undefined &&
          recState !== undefined &&
          recVer === (slotVersion[recSlot] ?? 0)
        ) {
          const negated = recordIsNegated.has(t.condition);
          const proved = knownSlots.slice();
          markSlotAndAliases(proved, recSlot, recState);
          propagate(negated ? t.alternate : t.consequent, proved);
          propagate(negated ? t.consequent : t.alternate, knownSlots);
        } else {
          propagate(t.consequent, knownSlots);
          propagate(t.alternate, knownSlots);
        }
      }
    } else if (t.kind === "jump") {
      propagate(t.target, knownSlots);
    } else if (
      t.kind === "record" ||
      t.kind === "record-cell" ||
      t.kind === "cell"
    ) {
      propagate(t.consequent, knownSlots);
      propagate(t.alternate, knownSlots);
    }
  }
  const tagKnown = new Set<number>();
  const recordKnown = new Set<number>();
  const boolKnownTrue = new Set<number>();
  const boolKnownFalse = new Set<number>();
  for (let blockId = 0; blockId < blockCount; blockId++) {
    const block = fn.blocks[blockId];
    const entry = inKnown[blockId];
    if (block === undefined || entry === undefined) continue;
    const knownSlots = entry.slice();
    valueState.clear();
    valueRecord.clear();
    valueSlot.clear();
    valueSlotVersion.clear();
    slotVersion.fill(0);
    slotAliasOf.fill(-1);
    const fusion = fusedAccesses?.get(blockId);
    for (const op of block.instructions) {
      if (op === undefined) throw "known object tag instruction invariant";
      if (op.kind === "general-none" || op.kind === "general-null") {
        valueState.set(op.id, objectNotObject);
      } else if (op.kind === "record-new") {
        valueRecord.set(op.id, op.record);
      } else if (op.kind === "general-wrap") {
        const rec = valueRecord.get(op.value);
        if (rec !== undefined) valueState.set(op.id, rec);
      } else if (op.kind === "load") {
        const idx = generalSlots.get(op.slot);
        if (idx !== undefined) {
          valueSlot.set(op.id, idx);
          valueSlotVersion.set(op.id, slotVersion[idx] ?? 0);
          const st = knownSlots[idx] ?? objectUnknown;
          if (st !== objectUnknown) valueState.set(op.id, st);
        }
      } else if (op.kind === "store") {
        const idx = generalSlots.get(op.slot);
        if (idx !== undefined) {
          slotVersion[idx] = (slotVersion[idx] ?? 0) + 1;
          invalidateAliases(idx);
          const srcIdx = valueSlot.get(op.value);
          if (
            srcIdx !== undefined &&
            srcIdx !== idx &&
            valueSlotVersion.get(op.value) === (slotVersion[srcIdx] ?? 0)
          ) {
            const root = slotAliasOf[srcIdx] ?? -1;
            slotAliasOf[idx] = root >= 0 ? root : srcIdx;
          }
          knownSlots[idx] = valueState.get(op.value) ?? objectUnknown;
        }
      } else if (op.kind === "general-record-is") {
        const st = valueState.get(op.value) ?? objectUnknown;
        if (st === op.record) boolKnownTrue.add(op.id);
        else if (st === objectNotObject) boolKnownFalse.add(op.id);
        else if (st >= objectTagOnly) tagKnown.add(op.id);
      } else if (op.kind === "general-is") {
        const st = valueState.get(op.value) ?? objectUnknown;
        if (op.type === "object") {
          if (st >= objectTagOnly) boolKnownTrue.add(op.id);
          else if (st === objectNotObject) boolKnownFalse.add(op.id);
        } else if (
          (st >= objectTagOnly &&
            (op.type === "undefined" ||
              op.type === "null" ||
              op.type === "nullish" ||
              op.type === "number" ||
              op.type === "boolean" ||
              op.type === "string")) ||
          (isRecordOrString(st) &&
            (op.type === "undefined" ||
              op.type === "null" ||
              op.type === "nullish" ||
              op.type === "number" ||
              op.type === "boolean"))
        ) {
          boolKnownFalse.add(op.id);
        }
      } else if (op.kind === "property-load" || op.kind === "property-store") {
        const prior = valueState.get(op.object) ?? objectUnknown;
        if (prior >= objectTagOnly) tagKnown.add(op.id);
        if (fusion !== undefined && fusion.access === op.id) {
          const nextState =
            op.kind === "property-store" ||
            !op.inherited ||
            prior >= objectTagOnly
              ? op.record
              : encodeRecordOrString(op.record);
          valueState.set(op.object, refineObjectState(prior, nextState));
          const idx = valueSlot.get(op.object);
          if (
            idx !== undefined &&
            valueSlotVersion.get(op.object) === (slotVersion[idx] ?? 0)
          )
            markSlotAndAliases(knownSlots, idx, nextState);
        }
      } else if (
        op.kind === "element-load" ||
        op.kind === "element-store" ||
        op.kind === "general-element-load" ||
        op.kind === "general-element-store" ||
        op.kind === "element-length"
      ) {
        const prior = valueState.get(op.object) ?? objectUnknown;
        if (prior >= objectTagOnly) tagKnown.add(op.id);
        if (prior === op.record) recordKnown.add(op.id);
        if (fusion !== undefined && fusion.access === op.id) {
          valueState.set(op.object, op.record);
          const idx = valueSlot.get(op.object);
          if (
            idx !== undefined &&
            valueSlotVersion.get(op.object) === (slotVersion[idx] ?? 0)
          )
            markSlotAndAliases(knownSlots, idx, op.record);
        }
      } else if (op.kind === "script-entry") {
        const prior = valueState.get(op.callee) ?? objectUnknown;
        if (prior >= objectTagOnly) tagKnown.add(op.id);
        if (prior === op.objectRecord) recordKnown.add(op.id);
        if (fusion !== undefined && fusion.access === op.id) {
          valueState.set(op.callee, op.objectRecord);
          const idx = valueSlot.get(op.callee);
          if (
            idx !== undefined &&
            valueSlotVersion.get(op.callee) === (slotVersion[idx] ?? 0)
          )
            markSlotAndAliases(knownSlots, idx, op.objectRecord);
        }
      }
    }
  }
  return tagKnown.size === 0 &&
    recordKnown.size === 0 &&
    boolKnownTrue.size === 0 &&
    boolKnownFalse.size === 0
    ? undefined
    : { tagKnown, recordKnown, boolKnownTrue, boolKnownFalse };
}

/** Forward dataflow analysis returning the set of `property-load` and
 * `property-store` instruction IDs whose `object` operand is already proven
 * to carry the general object tag (tag === 5) on every reaching path. */
export function knownObjectTagAccesses(
  fn: FunctionIR,
  fusedAccesses: ReadonlyMap<number, FusedPropertyAccess> | undefined,
): ReadonlySet<number> | undefined {
  const facts = knownObjectFacts(fn, fusedAccesses);
  return facts === undefined || facts.tagKnown.size === 0
    ? undefined
    : facts.tagKnown;
}

/** Block-local known general tag codes (`0`=undefined, `1`=number, `2`=boolean,
 * `3`=string, `4`=null, `5`=reference) for value IDs in functions containing
 * `general-equal` or `property-store`. Undefined otherwise. */
export function knownGeneralEqualTags(
  fn: FunctionIR,
  valueType: (id: number) => ScalarType,
): ReadonlyMap<number, number> | undefined {
  let hasGeneralEqual = false;
  for (const block of fn.blocks) {
    if (block === undefined) throw "general equal tag block invariant";
    for (const op of block.instructions) {
      if (
        op !== undefined &&
        (op.kind === "general-equal" || op.kind === "property-store")
      ) {
        hasGeneralEqual = true;
        break;
      }
    }
    if (hasGeneralEqual) break;
  }
  if (!hasGeneralEqual) return undefined;
  const tags = new Map<number, number>();
  const slotTag = new Map<number, number>();
  for (const block of fn.blocks) {
    if (block === undefined) throw "general equal tag block invariant";
    slotTag.clear();
    for (const op of block.instructions) {
      if (op === undefined) throw "general equal tag instruction invariant";
      if (op.kind === "general-none") {
        tags.set(op.id, 0);
      } else if (op.kind === "general-null") {
        tags.set(op.id, 4);
      } else if (op.kind === "general-wrap") {
        const t = valueType(op.value);
        tags.set(
          op.id,
          t === "number" ? 1 : t === "boolean" ? 2 : t === "string" ? 3 : 5,
        );
      } else if (op.kind === "store") {
        if (fn.slots[op.slot] === "general") {
          const known = tags.get(op.value);
          if (known !== undefined) slotTag.set(op.slot, known);
          else slotTag.delete(op.slot);
        }
      } else if (op.kind === "load") {
        const known = slotTag.get(op.slot);
        if (known !== undefined) tags.set(op.id, known);
      }
    }
  }
  return tags.size === 0 ? undefined : tags;
}
