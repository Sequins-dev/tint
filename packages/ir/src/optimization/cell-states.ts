import {
  effectInvoke,
  effectThrow,
  effectWriteHeap,
  instructionEffects,
  type Block,
  type FunctionIR,
  type ModuleIR,
  type RecordLayout,
  type Terminator,
} from "../scalar/index.ts";

export interface CellStateProof {
  readonly fn: FunctionIR;
  readonly visited: number;
  /** Cell accesses marked initialized. */
  readonly rewritten: number;
}

export interface AlwaysInitializedCells {
  /** `(record * 1048576 + field)` keys proven initialized on every allocated
   * instance before any call, return, throw, or heap escape can observe it. */
  readonly cells: ReadonlySet<number>;
  readonly visited: number;
}

export function cellFieldKey(record: number, field: number): number {
  return record * 1048576 + field;
}

function isTrapBlock(block: Block | undefined): boolean {
  return (
    block !== undefined &&
    block.instructions.length === 0 &&
    block.terminator.kind === "trap"
  );
}

/** Closed-world proof of managed cell fields that every allocation of their
 * record initializes straight-line before any call, return, throw, exception
 * handler, or pre-existing heap write can observe the object. Module-level
 * bindings and class constructor/inner-binding cells initialized during
 * straight-line startup satisfy this automatically; cyclic module imports and
 * calls during initialization disqualify the cell so TDZ throws remain exact. */
export function alwaysInitializedCells(
  module: ModuleIR,
  budget: number,
): AlwaysInitializedCells | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  const records = module.records;
  if (records === undefined || records.length === 0)
    return { cells: new Set<number>(), visited: 0 };
  const recordFields = new Map<number, number[]>();
  const candidates = new Set<number>();
  let visited = 0;
  for (let r = 0; r < records.length; r++) {
    const layout = records[r];
    if (layout === undefined) continue;
    const fields: number[] = [];
    for (let f = 0; f < layout.fields.length; f++) {
      const field = layout.fields[f];
      if (field !== undefined && field.stateOffset !== undefined) {
        fields.push(f);
        candidates.add(cellFieldKey(r, f));
      }
    }
    if (fields.length > 0) recordFields.set(r, fields);
  }
  if (candidates.size === 0) return { cells: candidates, visited: 0 };
  const allocatedRecords = new Set<number>();
  for (const fn of module.functions) {
    if (fn === undefined || fn.import === true) continue;
    const byId = new Map<number, Block>();
    for (const block of fn.blocks) {
      if (block === undefined) continue;
      byId.set(block.id, block);
    }
    for (const startBlock of fn.blocks) {
      if (startBlock === undefined) continue;
      for (
        let startIndex = 0;
        startIndex < startBlock.instructions.length;
        startIndex++
      ) {
        if (++visited > budget) return undefined;
        const op = startBlock.instructions[startIndex];
        if (op === undefined || op.kind !== "record-new") continue;
        const fields = recordFields.get(op.record);
        if (fields === undefined) continue;
        allocatedRecords.add(op.record);
        // Check if any candidate field of `op.record` is still alive.
        let anyCandidate = false;
        for (const f of fields)
          if (f !== undefined && candidates.has(cellFieldKey(op.record, f))) {
            anyCandidate = true;
            break;
          }
        if (!anyCandidate) continue;
        const initializedHere = new Set<number>();
        const targetSlots = new Set<number>();
        const freshSlots = new Set<number>();
        let targetValues = new Set<number>();
        let freshValues = new Set<number>();
        targetValues.add(op.id);
        freshValues.add(op.id);
        const seenBlocks = new Set<number>();
        let currentBlock: Block | undefined = startBlock;
        let firstIndex = startIndex + 1;
        while (currentBlock !== undefined) {
          if (currentBlock.exception !== undefined) break;
          let stopped = false;
          for (let i = firstIndex; i < currentBlock.instructions.length; i++) {
            if (++visited > budget) return undefined;
            const inst = currentBlock.instructions[i];
            if (inst === undefined) {
              stopped = true;
              break;
            }
            if (inst.kind === "load") {
              if (targetSlots.has(inst.slot)) targetValues.add(inst.id);
              if (freshSlots.has(inst.slot)) freshValues.add(inst.id);
            } else if (inst.kind === "store") {
              if (targetValues.has(inst.value)) targetSlots.add(inst.slot);
              else targetSlots.delete(inst.slot);
              if (freshValues.has(inst.value)) freshSlots.add(inst.slot);
              else freshSlots.delete(inst.slot);
            } else if (
              inst.kind === "record-new" ||
              inst.kind === "function-new"
            ) {
              freshValues.add(inst.id);
            } else if (
              inst.kind === "reference-wrap" ||
              inst.kind === "reference-value" ||
              inst.kind === "general-wrap" ||
              inst.kind === "general-value"
            ) {
              if (freshValues.has(inst.value)) freshValues.add(inst.id);
            } else if (
              (instructionEffects(inst) &
                (effectWriteHeap | effectInvoke | effectThrow)) !==
              0
            ) {
              stopped = true;
              break;
            }
          }
          if (stopped) break;
          const term = currentBlock.terminator;
          if (term.kind === "jump") {
            if (seenBlocks.has(term.target)) break;
            seenBlocks.add(term.target);
            currentBlock = byId.get(term.target);
            firstIndex = 0;
            targetValues = new Set<number>();
            freshValues = new Set<number>();
          } else if (
            term.kind === "record-cell" &&
            term.operation === "initialize"
          ) {
            if (
              !isTrapBlock(byId.get(term.alternate)) ||
              !freshValues.has(term.object)
            )
              break;
            if (term.record === op.record && targetValues.has(term.object))
              initializedHere.add(term.field);
            if (seenBlocks.has(term.consequent)) break;
            seenBlocks.add(term.consequent);
            currentBlock = byId.get(term.consequent);
            firstIndex = 0;
            targetValues = new Set<number>();
            freshValues = new Set<number>();
          } else if (term.kind === "record" && term.operation === "read") {
            if (!isTrapBlock(byId.get(term.alternate))) break;
            targetSlots.delete(term.slot);
            freshSlots.delete(term.slot);
            if (seenBlocks.has(term.consequent)) break;
            seenBlocks.add(term.consequent);
            currentBlock = byId.get(term.consequent);
            firstIndex = 0;
            targetValues = new Set<number>();
            freshValues = new Set<number>();
          } else if (term.kind === "record" && term.operation === "write") {
            if (
              !isTrapBlock(byId.get(term.alternate)) ||
              !freshValues.has(term.object)
            )
              break;
            if (seenBlocks.has(term.consequent)) break;
            seenBlocks.add(term.consequent);
            currentBlock = byId.get(term.consequent);
            firstIndex = 0;
            targetValues = new Set<number>();
            freshValues = new Set<number>();
          } else if (
            term.kind === "record-cell" &&
            term.operation === "read" &&
            isTrapBlock(byId.get(term.alternate)) &&
            !(term.record === op.record && targetValues.has(term.object))
          ) {
            targetSlots.delete(term.slot);
            freshSlots.delete(term.slot);
            if (seenBlocks.has(term.consequent)) break;
            seenBlocks.add(term.consequent);
            currentBlock = byId.get(term.consequent);
            firstIndex = 0;
            targetValues = new Set<number>();
            freshValues = new Set<number>();
          } else {
            break;
          }
        }
        for (const f of fields)
          if (f !== undefined && !initializedHere.has(f))
            candidates.delete(cellFieldKey(op.record, f));
      }
    }
  }
  for (const [record, fields] of recordFields) {
    if (!allocatedRecords.has(record)) {
      for (const f of fields)
        if (f !== undefined) candidates.delete(cellFieldKey(record, f));
    }
  }
  return { cells: candidates, visited };
}

interface Fact {
  readonly object: number;
  readonly record: number;
  readonly field: number;
}

/** The slot a record-cell access's object was loaded from or stored into in
 * its own block, not overwritten afterwards; -1 otherwise. */
function objectSlot(block: Block, object: number): number {
  let slot = -1;
  for (const op of block.instructions) {
    if (op === undefined) throw "cell state instruction invariant";
    if (op.kind === "load" && op.id === object) slot = op.slot;
    else if (op.kind === "store") {
      if (op.value === object) slot = op.slot;
      else if (op.slot === slot) slot = -2;
    }
  }
  return slot;
}

/** A managed cell's state only moves from uninitialized to initialized, so
 * after one access to a (layout, field) cell of the object held in a slot has
 * succeeded, later reads (and writes to mutable fields) of that cell through
 * the same, unchanged slot need no state test: they are marked `initialized`
 * and keep their layout guard and failure edge. Facts flow along
 * success edges only and end when the object slot is stored. Initializations
 * and writes to immutable fields keep their checked form. Verified IR only. */
export function proveCellStates(
  fn: FunctionIR,
  records: readonly RecordLayout[] | undefined,
  budget: number,
  alwaysInitialized?: ReadonlySet<number>,
): CellStateProof | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  if (records === undefined) return { fn, visited: 0, rewritten: 0 };
  const layouts: readonly RecordLayout[] = records;
  const count = fn.blocks.length;
  let visited = 0,
    any = false;
  for (const block of fn.blocks) {
    if (block === undefined || block.id >= count) return undefined;
    if (++visited > budget) return undefined;
    if (block.terminator.kind === "record-cell") any = true;
  }
  if (!any) return { fn, visited, rewritten: 0 };
  const entry: (Fact[] | undefined)[] = [];
  for (let id = 0; id < count; id++) entry.push(undefined);
  entry[fn.entry] = [];
  function through(block: Block, facts: Fact[]): Fact[] {
    let current = facts;
    const loadedFrom = new Map<number, number>(),
      loadedVersion = new Map<number, number>(),
      slotVersion = new Map<number, number>();
    for (const op of block.instructions) {
      if (op === undefined) throw "cell state instruction invariant";
      visited++;
      if (current.length === 0) break;
      if (op.kind === "load") {
        loadedFrom.set(op.id, op.slot);
        loadedVersion.set(op.id, slotVersion.get(op.slot) ?? 0);
      } else if (op.kind === "store") {
        const slot = op.slot,
          source = loadedFrom.get(op.value);
        const copied: Fact[] = [];
        if (
          source !== undefined &&
          source !== slot &&
          loadedVersion.get(op.value) === (slotVersion.get(source) ?? 0)
        ) {
          for (const f of current)
            if (f !== undefined && f.object === source)
              copied.push({ object: slot, record: f.record, field: f.field });
        }
        current = current.filter((f) => f.object !== slot);
        if (copied.length > 0) {
          const next = current.slice();
          for (const f of copied) if (f !== undefined) next.push(f);
          current = next;
        }
        slotVersion.set(slot, (slotVersion.get(slot) ?? 0) + 1);
      }
    }
    return current;
  }
  function meet(target: number, facts: Fact[]): boolean {
    const previous = entry[target];
    if (previous === undefined) {
      entry[target] = facts;
      return true;
    }
    const kept: Fact[] = [];
    for (const p of previous) {
      if (p === undefined) throw "cell state fact invariant";
      for (const f of facts) {
        if (f === undefined) throw "cell state fact invariant";
        if (
          f.object === p.object &&
          f.record === p.record &&
          f.field === p.field
        ) {
          kept.push(p);
          break;
        }
      }
    }
    if (kept.length === previous.length) return false;
    entry[target] = kept;
    return true;
  }
  /** Facts on a block's success edge, from its entry facts. */
  function success(block: Block, out: Fact[], term: Terminator): Fact[] {
    if (term.kind !== "record-cell" && term.kind !== "record") return out;
    // The transfer slot is written on success; reads write it.
    let result = out;
    if (term.operation === "read") {
      const slot = term.slot;
      result = result.filter((f) => f.object !== slot);
    }
    if (term.kind !== "record-cell") return result;
    const slot = objectSlot(block, term.object);
    if (slot < 0 || slot === term.slot) return result;
    for (const f of result)
      if (
        f !== undefined &&
        f.object === slot &&
        f.record === term.record &&
        f.field === term.field
      )
        return result;
    const extended: Fact[] = result.slice();
    extended.push({ object: slot, record: term.record, field: term.field });
    return extended;
  }
  const pending: number[] = [fn.entry],
    queued = new Uint8Array(count);
  queued[fn.entry] = 1;
  function flow(target: number, facts: Fact[]): void {
    if (meet(target, facts) && queued[target] !== 1) {
      queued[target] = 1;
      pending.push(target);
    }
  }
  while (pending.length > 0) {
    if (++visited > budget) return undefined;
    const id = pending.pop();
    if (id === undefined) throw "cell state worklist invariant";
    queued[id] = 0;
    const block = fn.blocks[id],
      facts = entry[id];
    if (block === undefined || facts === undefined)
      throw "cell state flow invariant";
    const out = through(block, facts);
    const term = block.terminator;
    const handler = block.exception;
    if (handler !== undefined) flow(handler.target, []);
    if (term.kind === "jump") flow(term.target, out);
    else if (term.kind === "branch") {
      flow(term.consequent, out);
      flow(term.alternate, out);
    } else if (
      term.kind === "record" ||
      term.kind === "record-cell" ||
      term.kind === "cell"
    ) {
      const transfer = term.slot;
      const failed = out.filter((f) => f.object !== transfer);
      flow(term.consequent, success(block, out, term));
      // A failed read leaves its transfer slot unchanged, but keep the
      // facts conservative on both edges.
      flow(term.alternate, failed);
    }
  }
  const blocks: Block[] = fn.blocks.slice();
  let rewritten = 0;
  for (const block of fn.blocks) {
    if (block === undefined) throw "cell state block invariant";
    const term = block.terminator,
      facts = entry[block.id];
    if (term.kind !== "record-cell" || facts === undefined) continue;
    if (term.operation === "initialize" || term.initialized === true) continue;
    const layout = layouts[term.record];
    if (layout === undefined) continue;
    const field = layout.fields[term.field];
    if (field === undefined) continue;
    if (term.operation === "write" && !field.mutable) continue;
    let proven =
      alwaysInitialized !== undefined &&
      alwaysInitialized.has(cellFieldKey(term.record, term.field));
    if (!proven) {
      const slot = objectSlot(block, term.object);
      if (slot < 0) continue;
      for (const f of through(block, facts))
        if (
          f !== undefined &&
          f.object === slot &&
          f.record === term.record &&
          f.field === term.field
        )
          proven = true;
    }
    if (!proven) continue;
    blocks[block.id] = {
      ...block,
      terminator: { ...term, initialized: true },
    };
    rewritten++;
  }
  return {
    fn: rewritten === 0 ? fn : { ...fn, blocks },
    visited,
    rewritten,
  };
}
