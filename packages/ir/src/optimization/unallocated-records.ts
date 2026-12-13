import {
  retainDebugValues,
  stableRecordLayouts,
  visitInstructionOperands,
  visitTerminatorOperands,
  type Block,
  type FunctionIR,
  type Instruction,
  type ModuleIR,
  type RecordLayout,
} from "../scalar/index.ts";
import { compactReachableBlocks } from "./control-flow.ts";
import type { RemarkSink } from "./observer.ts";

export interface UnallocatedRecordPruning {
  readonly module: ModuleIR;
  readonly visited: number;
  readonly rewritten: number;
}

/** In a closed world (`closedRecords` + `stableRecordLayouts`), a record layout
 * with zero `record-new` allocations and no escaped descriptor references
 * (`record-descriptor-address` / `general-record-descriptor`) or closure
 * environment uses can never be the runtime descriptor of any object.
 * Any `record` / `record-cell` terminator testing such a layout always fails
 * (jumps to `alternate`), and any `record-has` / `general-record-is` testing it
 * always yields `false`. Likewise, for any layout whose descriptor never
 * escapes, an optional-presence field (`presenceOffset !== undefined`) that is
 * never written present by any `record-new` or `record` write in the module can
 * never be present on any instance, so `record-has` for it always yields
 * `false`. Pruning these dead union arms and own-override checks collapses
 * 2-layout union chains and class prototype dispatch fast paths. */
export function pruneUnallocatedRecords(
  module: ModuleIR,
  budget: number,
  remarks?: RemarkSink,
  openRecords?: ReadonlySet<number>,
): UnallocatedRecordPruning | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  const records = module.records;
  if (records === undefined || records.length === 0)
    return { module, visited: 0, rewritten: 0 };
  if (!stableRecordLayouts(module)) return { module, visited: 0, rewritten: 0 };
  const live = new Uint8Array(records.length),
    escapedDescriptor = new Uint8Array(records.length),
    presentFields: (Uint8Array | undefined)[] = [];
  if (openRecords !== undefined)
    for (const record of openRecords)
      if (record !== undefined && record < records.length) {
        live[record] = 1;
        escapedDescriptor[record] = 1;
      }
  for (let r = 0; r < records.length; r++) {
    const layout = records[r];
    if (layout === undefined) {
      presentFields.push(undefined);
      continue;
    }
    let hasPresence = false;
    for (const field of layout.fields)
      if (field !== undefined && field.presenceOffset !== undefined) {
        hasPresence = true;
        break;
      }
    presentFields.push(
      hasPresence ? new Uint8Array(layout.fields.length) : undefined,
    );
  }
  let visited = 0;
  for (const fn of module.functions) {
    if (fn === undefined) throw "unallocated record function invariant";
    if (fn.import === true) return { module, visited, rewritten: 0 };
    if (
      fn.closureEnvironment !== undefined &&
      fn.closureEnvironment < records.length
    )
      live[fn.closureEnvironment] = 1;
    for (const block of fn.blocks) {
      if (block === undefined) throw "unallocated record block invariant";
      if (++visited > budget) return undefined;
      for (const op of block.instructions) {
        if (op === undefined) throw "unallocated record instruction invariant";
        if (++visited > budget) return undefined;
        if (op.kind === "record-new" && op.record < records.length) {
          live[op.record] = 1;
          const flags = presentFields[op.record];
          if (flags !== undefined) {
            const layout = records[op.record];
            if (layout !== undefined)
              for (let f = 0; f < layout.fields.length; f++) {
                const field = layout.fields[f];
                if (
                  field !== undefined &&
                  field.presenceOffset !== undefined &&
                  (op.arguments[f] !== undefined ||
                    op.presence?.[f] !== undefined)
                )
                  flags[f] = 1;
              }
          }
        } else if (
          (op.kind === "record-descriptor-address" ||
            op.kind === "general-record-descriptor") &&
          op.record < records.length
        ) {
          live[op.record] = 1;
          escapedDescriptor[op.record] = 1;
        }
      }
      const term = block.terminator;
      if (
        term.kind === "record" &&
        term.operation === "write" &&
        term.record < records.length
      ) {
        const flags = presentFields[term.record];
        if (flags !== undefined && term.field < flags.length)
          flags[term.field] = 1;
      }
    }
  }
  let hasDead = false;
  for (let i = 0; i < records.length; i++) {
    if (live[i] === 0) {
      hasDead = true;
      break;
    }
    const flags = presentFields[i];
    if (flags !== undefined && escapedDescriptor[i] === 0) {
      const layout = records[i];
      if (layout !== undefined)
        for (let f = 0; f < layout.fields.length; f++)
          if (
            layout.fields[f]?.presenceOffset !== undefined &&
            flags[f] === 0
          ) {
            hasDead = true;
            break;
          }
    }
    if (hasDead) break;
  }
  if (!hasDead) return { module, visited, rewritten: 0 };
  const functions: FunctionIR[] = [];
  let rewritten = 0,
    moduleChanged = false;
  for (const fn of module.functions) {
    if (fn === undefined) throw "unallocated record function invariant";
    let fnChanged = false,
      cfgChanged = false;
    const blocks: Block[] = [];
    for (const block of fn.blocks) {
      if (block === undefined) throw "unallocated record block invariant";
      if (++visited > budget) return undefined;
      let instructions: Instruction[] | undefined;
      const deadFalseIds = new Set<number>();
      for (let i = 0; i < block.instructions.length; i++) {
        const op = block.instructions[i];
        if (op === undefined) throw "unallocated record instruction invariant";
        if (++visited > budget) return undefined;
        let deadId = -1;
        let reason = "";
        if (
          (op.kind === "record-has" || op.kind === "general-record-is") &&
          op.record < records.length &&
          live[op.record] === 0
        ) {
          deadId = op.id;
          reason =
            op.kind + " for unallocated r" + String(op.record) + " -> false";
        } else if (
          op.kind === "record-has" &&
          op.record < records.length &&
          escapedDescriptor[op.record] === 0
        ) {
          const flags = presentFields[op.record];
          const field = records[op.record]?.fields[op.field];
          if (
            flags !== undefined &&
            field !== undefined &&
            field.presenceOffset !== undefined &&
            flags[op.field] === 0
          ) {
            deadId = op.id;
            reason =
              "record-has for never-written r" +
              String(op.record) +
              ".f" +
              String(op.field) +
              " -> false";
          }
        }
        if (deadId >= 0) {
          if (instructions === undefined)
            instructions = block.instructions.slice(0, i);
          instructions.push({
            kind: "constant",
            id: deadId,
            value: false,
            start: op.start,
            end: op.end,
            ...(op.inline === undefined ? {} : { inline: op.inline }),
          });
          deadFalseIds.add(deadId);
          rewritten++;
          fnChanged = true;
          if (remarks !== undefined)
            remarks({
              pass: "prune-unallocated-records",
              outcome: "applied",
              function: fn.name,
              start: op.start,
              end: op.end,
              message: reason,
            });
          continue;
        }
        if (instructions !== undefined) instructions.push(op);
      }
      let terminator = block.terminator;
      if (
        terminator.kind === "branch" &&
        deadFalseIds.has(terminator.condition)
      ) {
        terminator = {
          kind: "jump",
          target: terminator.alternate,
          start: terminator.start,
          end: terminator.end,
          ...(terminator.inline === undefined
            ? {}
            : { inline: terminator.inline }),
        };
        rewritten++;
        fnChanged = true;
        cfgChanged = true;
      } else if (
        (terminator.kind === "record" || terminator.kind === "record-cell") &&
        terminator.record < records.length &&
        live[terminator.record] === 0
      ) {
        if (remarks !== undefined)
          remarks({
            pass: "prune-unallocated-records",
            outcome: "applied",
            function: fn.name,
            start: terminator.start,
            end: terminator.end,
            message:
              terminator.kind +
              " check for unallocated r" +
              String(terminator.record) +
              " -> jump b" +
              String(terminator.alternate),
          });
        terminator = {
          kind: "jump",
          target: terminator.alternate,
          start: terminator.start,
          end: terminator.end,
          ...(terminator.inline === undefined
            ? {}
            : { inline: terminator.inline }),
        };
        rewritten++;
        fnChanged = true;
        cfgChanged = true;
      }
      blocks.push(
        instructions === undefined && terminator === block.terminator
          ? block
          : {
              ...block,
              instructions:
                instructions === undefined ? block.instructions : instructions,
              terminator,
            },
      );
    }
    if (!fnChanged) {
      functions.push(fn);
      continue;
    }
    moduleChanged = true;
    if (!cfgChanged) {
      functions.push({ ...fn, blocks });
      continue;
    }
    const compacted = compactReachableBlocks(fn, blocks, budget - visited);
    if (compacted === undefined) return undefined;
    visited += compacted.visited;
    functions.push(compacted.fn);
  }
  return {
    module: moduleChanged ? { ...module, functions } : module,
    visited,
    rewritten,
  };
}

/** Compute which slots have at least one live read (propagating backwards
 * through `store slot=B value=(load A)` so dead store chains do not keep
 * unread source slots falsely live). */
function computeLiveSlots(
  blocks: readonly Block[],
  slotCount: number,
): { readonly slotRead: Uint8Array; readonly liveIds: Set<number> } {
  const liveIds = new Set<number>();
  const markLive = (id: number): void => {
    liveIds.add(id);
  };
  const slotRead = new Uint8Array(slotCount);
  const loads: number[] = [];
  const stores: number[] = [];
  for (const block of blocks) {
    if (block === undefined) throw "dead record read block invariant";
    visitTerminatorOperands(block.terminator, markLive);
    const term = block.terminator;
    if (
      (term.kind === "record" ||
        term.kind === "record-cell" ||
        term.kind === "cell") &&
      term.operation !== "read"
    )
      slotRead[term.slot] = 1;
    for (const op of block.instructions) {
      if (op === undefined) throw "dead record read instruction invariant";
      if (op.kind === "load") loads.push(op.slot, op.id);
      else if (op.kind === "store") stores.push(op.slot, op.value);
      else visitInstructionOperands(op, markLive);
    }
  }
  for (let prop = true; prop;) {
    prop = false;
    for (let i = 0; i < loads.length; i += 2) {
      const s = loads[i] ?? 0,
        id = loads[i + 1] ?? 0;
      if (slotRead[s] === 0 && liveIds.has(id)) {
        slotRead[s] = 1;
        prop = true;
      }
    }
    for (let i = 0; i < stores.length; i += 2) {
      const s = stores[i] ?? 0,
        v = stores[i + 1] ?? 0;
      if (slotRead[s] === 1 && !liveIds.has(v)) {
        liveIds.add(v);
        prop = true;
      }
    }
  }
  return { slotRead, liveIds };
}

/** Merge an incoming exact record layout (`>= 0`) or unknown (`-2`) into a
 * lattice cell (`-1` bottom, `>= 0` single layout, `-2` top/unknown). */
function mergeLayout(current: number, incoming: number): number {
  if (current === -2 || incoming === -2) return -2;
  if (incoming === -1) return current;
  if (current === -1) return incoming;
  return current === incoming ? current : -2;
}

/** In a closed world (`closedRecords` + `stableRecordLayouts`), prove which
 * non-optional reference fields hold a single exact record layout (e.g. class
 * instance prototype links and prototype parent links), then drop checked
 * `record` read terminators whose object is proven to have the tested layout,
 * whose field has no presence/initialization guard, and whose result slot is
 * never read (e.g. dead prototype-link and method-field reads left behind once
 * method calls devirtualize). Instance-descriptor guards whose receiver layout
 * is unknown/polymorphic are kept intact. */
export function pruneDeadRecordReads(
  module: ModuleIR,
  budget: number,
  remarks?: RemarkSink,
  openRecords?: ReadonlySet<number>,
  entryFunctions?: readonly number[],
): UnallocatedRecordPruning | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  const records = module.records;
  if (records === undefined || records.length === 0)
    return { module, visited: 0, rewritten: 0 };
  if (!stableRecordLayouts(module)) return { module, visited: 0, rewritten: 0 };
  let visited = 0;
  const escapedDescriptor = new Uint8Array(records.length);
  if (openRecords !== undefined)
    for (const record of openRecords)
      if (record !== undefined && record < records.length)
        escapedDescriptor[record] = 1;
  let anyCandidateFn = false;
  for (const fn of module.functions) {
    if (fn === undefined) throw "dead record read function invariant";
    if (fn.import === true) return { module, visited, rewritten: 0 };
    for (const block of fn.blocks) {
      if (block === undefined) throw "dead record read block invariant";
      if (++visited > budget) return undefined;
      const term = block.terminator;
      if (term.kind === "record" && term.operation === "read")
        anyCandidateFn = true;
      for (const op of block.instructions) {
        if (op === undefined) throw "dead record read instruction invariant";
        if (++visited > budget) return undefined;
        if (
          (op.kind === "record-descriptor-address" ||
            op.kind === "general-record-descriptor") &&
          op.record < records.length
        )
          escapedDescriptor[op.record] = 1;
      }
    }
  }
  if (!anyCandidateFn) return { module, visited, rewritten: 0 };
  let reachable: Uint8Array | undefined;
  if (entryFunctions !== undefined) {
    const liveFns = new Uint8Array(module.functions.length);
    const reachQueue: number[] = [];
    const addRoot = (id: number): void => {
      if (id >= 0 && id < liveFns.length && liveFns[id] === 0) {
        liveFns[id] = 1;
        reachQueue.push(id);
      }
    };
    for (const id of entryFunctions) if (id !== undefined) addRoot(id);
    for (const fn of module.functions)
      if (
        fn !== undefined &&
        (fn.exported === true || fn.scriptEntry !== undefined)
      )
        addRoot(fn.id);
    for (let cursor = 0; cursor < reachQueue.length; cursor++) {
      const fnId = reachQueue[cursor];
      if (fnId === undefined) continue;
      const fn = module.functions[fnId];
      if (fn === undefined) continue;
      for (const block of fn.blocks) {
        if (block === undefined) continue;
        for (const op of block.instructions) {
          if (op === undefined) continue;
          if (
            (op.kind === "call" ||
              op.kind === "function-new" ||
              op.kind === "function-address") &&
            op.target < liveFns.length &&
            liveFns[op.target] === 0
          ) {
            liveFns[op.target] = 1;
            reachQueue.push(op.target);
          }
        }
      }
    }
    reachable = liveFns;
  }

  const layouts = records;
  function makeEmptyFieldLayouts(): (Int32Array | undefined)[] {
    const table: (Int32Array | undefined)[] = [];
    for (let r = 0; r < layouts.length; r++) {
      const layout = layouts[r];
      if (layout === undefined || escapedDescriptor[r] === 1) {
        table.push(undefined);
        continue;
      }
      const row = new Int32Array(layout.fields.length);
      for (let f = 0; f < layout.fields.length; f++) {
        const field = layout.fields[f];
        row[f] =
          field !== undefined &&
          field.type === "reference" &&
          field.presenceOffset === undefined
            ? -1
            : -2;
      }
      table.push(row);
    }
    return table;
  }

  let fieldLayouts = makeEmptyFieldLayouts();
  let closureEnvLayouts = new Int32Array(module.functions.length);
  for (let id = 0; id < module.functions.length; id++) {
    const fn = module.functions[id];
    closureEnvLayouts[id] =
      fn !== undefined && fn.closureEnvironment !== undefined ? -1 : -2;
  }

  function getFieldLayout(record: number, field: number): number {
    const row = fieldLayouts[record];
    if (row === undefined || field >= row.length) return -2;
    const v = row[field] ?? -2;
    return v >= 0 ? v : -2;
  }

  /** Compute whole-function exact record layouts for `"reference"` slots under
   * the current module `fieldLayouts` and `closureEnvLayouts`. */
  function computeFnSlotLayouts(fn: FunctionIR): Int32Array | undefined {
    const slotLayout = new Int32Array(fn.slots.length);
    slotLayout.fill(-1);
    for (let s = 0; s < fn.slots.length; s++)
      if (fn.slots[s] !== "reference") slotLayout[s] = -2;
    for (const p of fn.parameters) if (p !== undefined) slotLayout[p] = -2;
    if (fn.receiverSlot !== undefined) slotLayout[fn.receiverSlot] = -2;
    const copies = new Map<number, number[]>();
    for (const block of fn.blocks) {
      if (block === undefined) throw "dead record read block invariant";
      if (block.exception !== undefined) slotLayout[block.exception.slot] = -2;
      const term = block.terminator;
      if (
        (term.kind === "record" ||
          term.kind === "record-cell" ||
          term.kind === "cell") &&
        term.operation === "read" &&
        fn.slots[term.slot] === "reference"
      ) {
        const incoming =
          term.kind === "cell" ? -2 : getFieldLayout(term.record, term.field);
        slotLayout[term.slot] = mergeLayout(
          slotLayout[term.slot] ?? -2,
          incoming,
        );
      }
      const valLayout = new Map<number, number>();
      const loadedSlot = new Map<number, number>();
      for (const op of block.instructions) {
        if (op === undefined) throw "dead record read instruction invariant";
        if (++visited > budget) return undefined;
        if (op.kind === "record-new") {
          valLayout.set(op.id, op.record);
        } else if (op.kind === "closure-environment") {
          const envL = closureEnvLayouts[fn.id] ?? -2;
          if (envL >= 0) valLayout.set(op.id, envL);
        } else if (op.kind === "record-read") {
          const fl = getFieldLayout(op.record, op.field);
          if (fl >= 0) valLayout.set(op.id, fl);
        } else if (
          op.kind === "reference-wrap" ||
          op.kind === "reference-value"
        ) {
          const v = valLayout.get(op.value);
          if (v !== undefined) valLayout.set(op.id, v);
          const s = loadedSlot.get(op.value);
          if (s !== undefined) loadedSlot.set(op.id, s);
        } else if (op.kind === "load" && fn.slots[op.slot] === "reference") {
          loadedSlot.set(op.id, op.slot);
        } else if (op.kind === "store" && fn.slots[op.slot] === "reference") {
          const srcSlot = loadedSlot.get(op.value);
          if (srcSlot !== undefined) {
            if (srcSlot === op.slot) continue;
            let list = copies.get(op.slot);
            if (list === undefined) {
              list = [];
              copies.set(op.slot, list);
            }
            list.push(srcSlot);
          } else {
            const direct = valLayout.get(op.value) ?? -2;
            slotLayout[op.slot] = mergeLayout(
              slotLayout[op.slot] ?? -2,
              direct,
            );
          }
        }
      }
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const [dst, srcs] of copies) {
        if (slotLayout[dst] === -2) continue;
        for (const src of srcs) {
          if (++visited > budget) return undefined;
          const srcVal = slotLayout[src] ?? -2;
          if (srcVal === -2 || (srcVal === -1 && !copies.has(src))) {
            slotLayout[dst] = -2;
            changed = true;
            break;
          }
          if (srcVal >= 0) {
            const merged = mergeLayout(slotLayout[dst] ?? -1, srcVal);
            if (merged !== slotLayout[dst]) {
              slotLayout[dst] = merged;
              changed = true;
            }
          }
        }
      }
    }
    for (const [dst] of copies)
      if (slotLayout[dst] === -1) slotLayout[dst] = -2;
    return slotLayout;
  }

  // Whole-module fixed point (typically converges in 2-3 rounds for class
  // prototype chains: prototype record -> constructor env -> instance field).
  // Bail out conservatively if the lattice does not converge within the round
  // cap so we never rely on an incomplete fixed point.
  let converged = false;
  for (let round = 0; round < 16; round++) {
    const nextFields = makeEmptyFieldLayouts();
    const nextClosureEnvs = new Int32Array(module.functions.length);
    for (let id = 0; id < module.functions.length; id++) {
      const fn = module.functions[id];
      nextClosureEnvs[id] =
        fn !== undefined && fn.closureEnvironment !== undefined ? -1 : -2;
    }
    const writeField = (r: number, f: number, layout: number): void => {
      const row = nextFields[r];
      if (row === undefined || f >= row.length) return;
      row[f] = mergeLayout(row[f] ?? -2, layout);
    };
    for (const fn of module.functions) {
      if (fn === undefined) throw "dead record read function invariant";
      if (reachable !== undefined && reachable[fn.id] !== 1) continue;
      const slotLayout = computeFnSlotLayouts(fn);
      if (slotLayout === undefined) return undefined;
      for (const block of fn.blocks) {
        if (block === undefined) throw "dead record read block invariant";
        const valLayout = new Map<number, number>();
        const blockSlotLayout = new Map<number, number>();
        for (const op of block.instructions) {
          if (op === undefined) throw "dead record read instruction invariant";
          if (++visited > budget) return undefined;
          if (op.kind === "record-new") {
            valLayout.set(op.id, op.record);
            const layout = records[op.record];
            if (layout !== undefined && escapedDescriptor[op.record] === 0) {
              for (let f = 0; f < layout.fields.length; f++) {
                const field = layout.fields[f];
                if (
                  field === undefined ||
                  field.type !== "reference" ||
                  field.presenceOffset !== undefined
                )
                  continue;
                const arg = op.arguments[f];
                if (arg === undefined) {
                  if (field.stateOffset === undefined)
                    writeField(op.record, f, -2);
                } else {
                  writeField(op.record, f, valLayout.get(arg) ?? -2);
                }
              }
            }
          } else if (op.kind === "closure-environment") {
            const envL = closureEnvLayouts[fn.id] ?? -2;
            if (envL >= 0) valLayout.set(op.id, envL);
          } else if (op.kind === "record-read") {
            const fl = getFieldLayout(op.record, op.field);
            if (fl >= 0) valLayout.set(op.id, fl);
          } else if (
            op.kind === "reference-wrap" ||
            op.kind === "reference-value"
          ) {
            const v = valLayout.get(op.value);
            if (v !== undefined) valLayout.set(op.id, v);
          } else if (op.kind === "load" && fn.slots[op.slot] === "reference") {
            const l = blockSlotLayout.has(op.slot)
              ? (blockSlotLayout.get(op.slot) ?? -2)
              : (slotLayout[op.slot] ?? -2);
            if (l >= 0) valLayout.set(op.id, l);
          } else if (op.kind === "store" && fn.slots[op.slot] === "reference") {
            blockSlotLayout.set(op.slot, valLayout.get(op.value) ?? -2);
          } else if (
            op.kind === "function-new" &&
            op.environment !== undefined
          ) {
            const envL = valLayout.get(op.environment) ?? -2;
            nextClosureEnvs[op.target] = mergeLayout(
              nextClosureEnvs[op.target] ?? -2,
              envL,
            );
          } else if (op.kind === "record-slot-write") {
            for (let k = 0; k < op.count; k++)
              writeField(op.record, op.field + k, -2);
          } else if (op.kind === "property-store") {
            writeField(op.record, 0, -2);
            for (let k = 0; k < op.count; k++)
              writeField(op.record, op.field + k, -2);
          }
        }
        const term = block.terminator;
        if (
          (term.kind === "record" || term.kind === "record-cell") &&
          term.operation !== "read" &&
          term.record < records.length
        ) {
          const written = blockSlotLayout.has(term.slot)
            ? (blockSlotLayout.get(term.slot) ?? -2)
            : (slotLayout[term.slot] ?? -2);
          writeField(term.record, term.field, written >= 0 ? written : -2);
        }
      }
    }
    let changed = false;
    for (let r = 0; r < records.length; r++) {
      const prev = fieldLayouts[r],
        next = nextFields[r];
      if (prev === undefined || next === undefined) continue;
      for (let f = 0; f < prev.length; f++) {
        if (prev[f] !== next[f]) {
          changed = true;
          break;
        }
      }
      if (changed) break;
    }
    if (!changed) {
      for (let id = 0; id < closureEnvLayouts.length; id++) {
        if (closureEnvLayouts[id] !== nextClosureEnvs[id]) {
          changed = true;
          break;
        }
      }
    }
    fieldLayouts = nextFields;
    closureEnvLayouts = nextClosureEnvs;
    if (!changed) {
      converged = true;
      break;
    }
  }
  if (!converged) return { module, visited, rewritten: 0 };

  let hasAnyProvenField = false;
  for (let r = 0; r < records.length; r++) {
    const row = fieldLayouts[r];
    if (row === undefined) continue;
    for (let f = 0; f < row.length; f++)
      if ((row[f] ?? -2) >= 0) {
        hasAnyProvenField = true;
        break;
      }
    if (hasAnyProvenField) break;
  }
  if (!hasAnyProvenField) return { module, visited, rewritten: 0 };

  const functions: FunctionIR[] = [];
  let rewritten = 0,
    moduleChanged = false;
  for (const fn of module.functions) {
    if (fn === undefined) throw "dead record read function invariant";
    let hasRecordReadTerm = false;
    const recordReadLayouts = new Set<number>();
    for (const block of fn.blocks) {
      if (block === undefined) throw "dead record read block invariant";
      const term = block.terminator;
      if (term.kind === "record" && term.operation === "read")
        hasRecordReadTerm = true;
      for (const op of block.instructions)
        if (op !== undefined && op.kind === "record-read")
          recordReadLayouts.add(op.record);
    }
    if (!hasRecordReadTerm) {
      functions.push(fn);
      continue;
    }
    const slotLayout = computeFnSlotLayouts(fn);
    if (slotLayout === undefined) return undefined;
    // Compute proven layout of each block's `record` read terminator object.
    const termObjLayout = new Int32Array(fn.blocks.length);
    termObjLayout.fill(-2);
    let anyProvenCandidate = false;
    for (const block of fn.blocks) {
      if (block === undefined) throw "dead record read block invariant";
      const term = block.terminator;
      if (
        term.kind !== "record" ||
        term.operation !== "read" ||
        term.record >= records.length ||
        escapedDescriptor[term.record] === 1 ||
        recordReadLayouts.has(term.record)
      )
        continue;
      const field = records[term.record]?.fields[term.field];
      if (
        field === undefined ||
        field.stateOffset !== undefined ||
        field.presenceOffset !== undefined
      )
        continue;
      const valLayout = new Map<number, number>();
      const blockSlotLayout = new Map<number, number>();
      for (const op of block.instructions) {
        if (op === undefined) throw "dead record read instruction invariant";
        if (++visited > budget) return undefined;
        if (op.kind === "record-new") valLayout.set(op.id, op.record);
        else if (op.kind === "closure-environment") {
          const envL = closureEnvLayouts[fn.id] ?? -2;
          if (envL >= 0) valLayout.set(op.id, envL);
        } else if (op.kind === "record-read") {
          const fl = getFieldLayout(op.record, op.field);
          if (fl >= 0) valLayout.set(op.id, fl);
        } else if (
          op.kind === "reference-wrap" ||
          op.kind === "reference-value"
        ) {
          const v = valLayout.get(op.value);
          if (v !== undefined) valLayout.set(op.id, v);
        } else if (op.kind === "load" && fn.slots[op.slot] === "reference") {
          const l = blockSlotLayout.has(op.slot)
            ? (blockSlotLayout.get(op.slot) ?? -2)
            : (slotLayout[op.slot] ?? -2);
          if (l >= 0) valLayout.set(op.id, l);
        } else if (op.kind === "store" && fn.slots[op.slot] === "reference") {
          blockSlotLayout.set(op.slot, valLayout.get(op.value) ?? -2);
        }
      }
      const objL = valLayout.get(term.object) ?? -2;
      if (objL === term.record) {
        termObjLayout[block.id] = objL;
        anyProvenCandidate = true;
      }
    }
    if (!anyProvenCandidate) {
      functions.push(fn);
      continue;
    }

    const blocks: Block[] = fn.blocks.slice();
    const droppedSlots = new Set<number>();
    let fnChanged = false;
    // Iterate until no more dead proven record reads can be dropped (dropping
    // a method-field read exposes the preceding prototype-link read as dead).
    for (let iter = 0; iter < 8; iter++) {
      const { slotRead } = computeLiveSlots(blocks, fn.slots.length);
      let iterDropped = false;
      for (let b = 0; b < blocks.length; b++) {
        const block = blocks[b];
        if (block === undefined) throw "dead record read block invariant";
        if ((termObjLayout[b] ?? -2) < 0) continue;
        const term = block.terminator;
        if (
          term.kind !== "record" ||
          term.operation !== "read" ||
          slotRead[term.slot] !== 0
        )
          continue;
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
        droppedSlots.add(term.slot);
        termObjLayout[b] = -2;
        rewritten++;
        fnChanged = true;
        iterDropped = true;
        if (remarks !== undefined)
          remarks({
            pass: "prune-unallocated-records",
            outcome: "applied",
            function: fn.name,
            start: term.start,
            end: term.end,
            message:
              "dropped dead proven read r" +
              String(term.record) +
              ".f" +
              String(term.field),
          });
      }
      if (!iterDropped) break;
    }
    if (!fnChanged) {
      const threaded = threadRecordGuardsInFunction(
        fn,
        records,
        budget - visited,
      );
      if (threaded === undefined) return undefined;
      visited += threaded.visited;
      if (threaded.rewritten > 0) {
        rewritten += threaded.rewritten;
        moduleChanged = true;
        functions.push(threaded.fn);
      } else {
        functions.push(fn);
      }
      continue;
    }
    // Remove dead loads of dropped slots (and any dead stores that only wrote
    // them into unread slots) so the IR remains verified before cleanup runs.
    if (droppedSlots.size > 0) {
      const { slotRead, liveIds } = computeLiveSlots(blocks, fn.slots.length);
      for (let b = 0; b < blocks.length; b++) {
        const block = blocks[b];
        if (block === undefined) continue;
        let insts: Instruction[] | undefined;
        for (let i = 0; i < block.instructions.length; i++) {
          const op = block.instructions[i];
          if (op === undefined) continue;
          const drop =
            (op.kind === "load" &&
              slotRead[op.slot] === 0 &&
              !liveIds.has(op.id)) ||
            (op.kind === "store" && slotRead[op.slot] === 0);
          if (drop) {
            if (insts === undefined) insts = block.instructions.slice(0, i);
            continue;
          }
          if (insts !== undefined) insts.push(op);
        }
        if (insts !== undefined) blocks[b] = { ...block, instructions: insts };
      }
    }
    moduleChanged = true;
    const compacted = compactReachableBlocks(fn, blocks, budget - visited);
    if (compacted === undefined) return undefined;
    visited += compacted.visited;
    const debug =
      compacted.fn.debug === undefined
        ? undefined
        : retainDebugValues(compacted.fn, compacted.fn.blocks);
    const cleanedFn =
      debug === undefined ? compacted.fn : { ...compacted.fn, debug };
    const threaded = threadRecordGuardsInFunction(
      cleanedFn,
      records,
      budget - visited,
    );
    if (threaded === undefined) return undefined;
    visited += threaded.visited;
    rewritten += threaded.rewritten;
    functions.push(threaded.fn);
  }
  return {
    module: moduleChanged ? { ...module, functions } : module,
    visited,
    rewritten,
  };
}

/** Return the slot that `objectId` is loaded from in `block` (directly via
 * `load(slot)` or through `reference-value(load(slot))`), provided the block
 * contains no stores or side effects that could alter `slot` beforehand, or
 * `-1` if unknown. */
function pureLoadedObjectSlot(block: Block, objectId: number): number {
  const loadSlot = new Map<number, number>();
  for (const op of block.instructions) {
    if (op === undefined) return -1;
    if (op.kind === "load") {
      loadSlot.set(op.id, op.slot);
    } else if (op.kind === "reference-value" && loadSlot.has(op.value)) {
      const s = loadSlot.get(op.value);
      if (s !== undefined) loadSlot.set(op.id, s);
    } else if (op.kind === "store") {
      // A store to the same slot invalidates earlier loads for cross-block
      // identity; only inspect loads that match the live slot at terminator.
      for (const [id, s] of loadSlot) if (s === op.slot) loadSlot.delete(id);
    }
  }
  return loadSlot.get(objectId) ?? -1;
}

/** True when `block` has no exception handler and every instruction in it is
 * pure relative to a known non-null `objSlot` (only `load`, `constant`, and
 * `reference-value(load(objSlot))`). */
function isPureGuardRelayBlock(
  block: Block,
  objSlot: number,
  expectedObjId: number,
): boolean {
  if (block.exception !== undefined) return false;
  const objLoads = new Set<number>();
  for (const op of block.instructions) {
    if (op === undefined) return false;
    if (op.kind === "load") {
      if (op.slot === objSlot) objLoads.add(op.id);
      continue;
    }
    if (op.kind === "constant") continue;
    if (op.kind === "reference-value" && objLoads.has(op.value)) {
      objLoads.add(op.id);
      continue;
    }
    return false;
  }
  return expectedObjId < 0 || objLoads.has(expectedObjId);
}

/** Thread `record` guard `consequent` edges past redundant subsequent `record`
 * guard chains testing the same object slot (e.g. after tail-merging hierarchy
 * arms and inlining a polymorphic method body that dispatches on `this`).
 * Preserves verifier `record-read` invariants by skipping layouts that already
 * have lowered `record-read` instructions. */
export function threadRecordGuardsInFunction(
  fn: FunctionIR,
  records: readonly RecordLayout[],
  budget: number,
):
  | {
      readonly fn: FunctionIR;
      readonly visited: number;
      readonly rewritten: number;
    }
  | undefined {
  if (budget < 0) return undefined;
  let visited = 0;
  let hasRecordRead = false;
  const recordReadLayouts = new Set<number>();
  for (const block of fn.blocks) {
    if (block === undefined) return undefined;
    if (++visited > budget) return undefined;
    const term = block.terminator;
    if (term.kind === "record" && term.operation === "read")
      hasRecordRead = true;
    for (const op of block.instructions) {
      if (op === undefined) return undefined;
      if (op.kind === "record-read") recordReadLayouts.add(op.record);
    }
  }
  if (!hasRecordRead) return { fn, visited, rewritten: 0 };
  const { slotRead } = computeLiveSlots(fn.blocks, fn.slots.length);

  let rewritten = 0;
  const blocks = fn.blocks.slice();
  for (let b = 0; b < blocks.length; b++) {
    const block = blocks[b];
    if (block === undefined) continue;
    const term = block.terminator;
    if (term.kind !== "record" || term.operation !== "read") continue;
    const objSlot = pureLoadedObjectSlot(block, term.object);
    if (objSlot < 0 || term.slot === objSlot) continue;
    const knownRecord = term.record;
    if (recordReadLayouts.has(knownRecord)) continue;
    let cur = term.consequent;
    let decided = false;
    const seen = new Set<number>();
    for (let step = 0; step < 16; step++) {
      if (seen.has(cur)) break;
      seen.add(cur);
      const nextBlock = blocks[cur];
      if (nextBlock === undefined) break;
      if (++visited > budget) return undefined;
      const nt = nextBlock.terminator;
      if (nt.kind === "jump") {
        if (!isPureGuardRelayBlock(nextBlock, objSlot, -1)) break;
        cur = nt.target;
        continue;
      }
      if (nt.kind === "record" && nt.operation === "read") {
        if (!isPureGuardRelayBlock(nextBlock, objSlot, nt.object)) break;
        if (nt.record !== knownRecord) {
          // Proven descriptor mismatch: skip directly to alternate.
          cur = nt.alternate;
          decided = true;
          continue;
        }
        // Matching record guard: skip past it if its read slot is unused and
        // its field has no presence/initialization guard.
        const field = records[nt.record]?.fields[nt.field];
        if (
          nt.slot !== objSlot &&
          slotRead[nt.slot] === 0 &&
          field !== undefined &&
          field.presenceOffset === undefined &&
          field.stateOffset === undefined
        ) {
          cur = nt.consequent;
          decided = true;
          continue;
        }
        break;
      }
      break;
    }
    if (decided && cur !== term.consequent) {
      blocks[b] = {
        ...block,
        terminator: { ...term, consequent: cur },
      };
      rewritten++;
    }
  }
  if (rewritten === 0) return { fn, visited, rewritten: 0 };
  const compacted = compactReachableBlocks(fn, blocks, budget - visited);
  if (compacted === undefined) return undefined;
  visited += compacted.visited;
  const debug =
    compacted.fn.debug === undefined
      ? undefined
      : retainDebugValues(compacted.fn, compacted.fn.blocks);
  return {
    fn: debug === undefined ? compacted.fn : { ...compacted.fn, debug },
    visited,
    rewritten,
  };
}
