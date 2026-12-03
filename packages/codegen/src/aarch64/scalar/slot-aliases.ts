import type { NumberIndex } from "@tint/foundation/collections/key-index";
import {
  instructionResult,
  visitInstructionOperands,
  visitTerminatorOperands,
  type FunctionIR,
} from "@tint/ir/scalar";
/** Verified block-local SSA. A `load` result may use its slot's frame word as
 * its home, so the load itself emits nothing and consumers read the slot, when
 * nothing stores the slot before the result's last use in its block: no
 * `store` to it before that use and no terminator writing it while the result
 * is still an operand. Slots named by cell or record-cell terminators are
 * excluded entirely, since cell helpers may receive their address. Returns a
 * per-value-id mark (1 = alias), indexed by `valueIds` when supplied or by raw
 * value ID otherwise, or undefined when `budget` is exceeded. */
export function aliasedSlotLoads(
  fn: FunctionIR,
  budget: number,
  valueIds?: NumberIndex,
  slotStorage?: Uint32Array,
): Uint8Array | undefined {
  let maximum = -1,
    work = fn.slots.length;
  if (work > budget) return undefined;
  function storageKey(slot: number): number {
    return slotStorage === undefined
      ? slot + 1
      : (slotStorage[slot] ?? slot + 1);
  }
  const exposed = new Uint8Array(fn.slots.length);
  const exposedKeys = new Set<number>();
  for (const block of fn.blocks) {
    if (block === undefined) throw "slot alias block invariant";
    const term = block.terminator;
    if (term.kind === "cell" || term.kind === "record-cell") {
      exposed[term.slot] = 1;
      exposedKeys.add(storageKey(term.slot));
    }
    for (const op of block.instructions) {
      if (op === undefined) throw "slot alias instruction invariant";
      if (++work > budget) return undefined;
      const id = instructionResult(op);
      if (id !== undefined) {
        const key = valueIds === undefined ? id : valueIds.intern(id);
        if (key > maximum) maximum = key;
      }
    }
  }
  // Dense per-id tables: sparse ids beyond the budget fall back to no aliases.
  if (maximum + 1 > budget) return undefined;
  work += maximum + 1;
  const aliases = new Uint8Array(maximum + 1),
    // Storage key of each open candidate load; zero when none.
    pending = new Uint32Array(maximum + 1),
    // Per-storageKey singly-linked list of open candidate loads (index -> previous candidate or -1).
    nextOpen = new Int32Array(maximum + 1);
  const openByKey = new Map<number, number>();
  for (const block of fn.blocks) {
    if (block === undefined) throw "slot alias block invariant";
    // Candidate loads of this block: value key -> storage key. A store to any
    // slot sharing that storage while a candidate is still to be used cancels
    // that candidate.
    const open: number[] = [];
    openByKey.clear();
    let index = 0;
    for (const op of block.instructions) {
      if (op === undefined) throw "slot alias instruction invariant";
      if (++work > budget) return undefined;
      // Uses first: a candidate used by this instruction stays valid even if
      // the instruction stores the slot (it reads its operands first).
      const used: number[] = [];
      visitInstructionOperands(op, (operand) => {
        const key = valueIds === undefined ? operand : valueIds.lookup(operand);
        if (key >= 0 && key <= maximum && (pending[key] ?? 0) !== 0)
          used.push(key);
      });
      if (op.kind === "store") {
        const writtenKey = storageKey(op.slot);
        let prev = -1;
        let candidate = openByKey.get(writtenKey) ?? -1;
        while (candidate >= 0) {
          const next = nextOpen[candidate] ?? -1;
          // Conflicted unless this was its last use (checked at block end).
          // Once marked 2, unlink it so subsequent stores to the same slot
          // do not rescan it.
          if (aliases[candidate] === 1 && !used.includes(candidate)) {
            aliases[candidate] = 2;
            if (prev < 0) {
              if (next < 0) openByKey.delete(writtenKey);
              else openByKey.set(writtenKey, next);
            } else {
              nextOpen[prev] = next;
            }
          } else {
            prev = candidate;
          }
          candidate = next;
        }
      }
      for (const candidate of used) {
        if (candidate === undefined) continue;
        // A use after a conflicting store invalidates the alias for good.
        if (aliases[candidate] === 2) aliases[candidate] = 3;
      }
      if (
        op.kind === "load" &&
        exposed[op.slot] !== 1 &&
        !exposedKeys.has(storageKey(op.slot))
      ) {
        const key = valueIds === undefined ? op.id : valueIds.intern(op.id);
        const sk = storageKey(op.slot);
        pending[key] = sk;
        aliases[key] = 1;
        open.push(key);
        nextOpen[key] = openByKey.get(sk) ?? -1;
        openByKey.set(sk, key);
      }
      index++;
    }
    const term = block.terminator;
    const termUses: number[] = [];
    visitTerminatorOperands(term, (operand) => {
      const key = valueIds === undefined ? operand : valueIds.lookup(operand);
      if (key >= 0 && key <= maximum && (pending[key] ?? 0) !== 0)
        termUses.push(key);
    });
    const writes = term.kind === "record" ? term.slot : undefined;
    const writtenTermKey = writes === undefined ? 0 : storageKey(writes);
    for (const candidate of termUses) {
      if (candidate === undefined) continue;
      if (aliases[candidate] === 2) aliases[candidate] = 3;
      if (writtenTermKey !== 0 && pending[candidate] === writtenTermKey)
        aliases[candidate] = 3;
    }
    for (const candidate of open) {
      if (candidate === undefined) continue;
      // 1: never conflicted. 2: a store came only after its last use.
      aliases[candidate] = (aliases[candidate] ?? 0) === 3 ? 0 : 1;
      pending[candidate] = 0;
    }
    work += index;
  }
  return aliases;
}
