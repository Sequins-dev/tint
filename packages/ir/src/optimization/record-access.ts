import { representationFor, type TypeKnowledge } from "../semantic/index.ts";
import {
  analyzeRecordAccesses,
  effectAllocate,
  effectEscape,
  effectInvoke,
  effectReadHeap,
  effectThrow,
  effectWriteHeap,
  instructionEffects,
  provenRecordReads,
  stableDescriptors,
  instructionResult,
  verifierRecordBudget,
  type ModuleIR,
  type FunctionIR,
  type Block,
  type Instruction,
} from "../scalar/index.ts";
import { compactReachableBlocks } from "./control-flow.ts";
import type { RemarkSink } from "./observer.ts";
export interface RecordAccessLowering {
  readonly module: ModuleIR;
  readonly visited: number;
  readonly rewritten: number;
  /** Functions kept checked because the verifier's budget would not prove
   * their lowered reads (PassStatistics.fallbacks). */
  readonly fallbacks: number;
}
const deadWriteEffectMask =
  effectThrow | effectAllocate | effectInvoke | effectEscape;

/** True when a proven-guard `record` write terminator in `block` is
 * unconditionally overwritten by a later proven-guard `record` write to the same
 * `(objectSlot, record, field)` along a straight-line path with no intervening
 * read of that field, allocation, call, escape, throw, or unknown heap effect. */
function isDeadRecordWrite(
  fn: FunctionIR,
  block: Block,
  guards: Uint8Array,
  dropped: ReadonlySet<number>,
): boolean {
  const term = block.terminator;
  if (term.kind !== "record" || term.operation !== "write") return false;
  if (guards[block.id] !== 1) return false;
  const record = term.record,
    field = term.field,
    sameVal = new Set<number>(),
    sameSlot = new Set<number>();
  sameVal.add(term.object);
  for (let i = block.instructions.length - 1; i >= 0; i--) {
    const op = block.instructions[i];
    if (op === undefined) continue;
    if (
      (op.kind === "reference-value" || op.kind === "reference-wrap") &&
      sameVal.has(op.id)
    ) {
      sameVal.add(op.value);
    }
  }
  for (let i = 0; i < block.instructions.length; i++) {
    const op = block.instructions[i];
    if (op === undefined) continue;
    if (op.kind === "load") {
      if (sameVal.has(op.id)) sameSlot.add(op.slot);
      else if (sameSlot.has(op.slot)) sameVal.add(op.id);
    } else if (op.kind === "reference-value" || op.kind === "reference-wrap") {
      if (sameVal.has(op.value)) sameVal.add(op.id);
    } else if (op.kind === "store") {
      if (sameVal.has(op.value)) sameSlot.add(op.slot);
      else sameSlot.delete(op.slot);
    }
  }
  if (sameSlot.size === 0) return false;
  const seen = new Set<number>();
  seen.add(block.id);
  let curId = term.consequent;
  for (let step = 0; step < 16; step++) {
    if (seen.has(curId)) return false;
    seen.add(curId);
    const cur = fn.blocks[curId];
    if (cur === undefined) return false;
    const curVals = new Set<number>();
    for (let i = 0; i < cur.instructions.length; i++) {
      const op = cur.instructions[i];
      if (op === undefined) continue;
      if (op.kind === "load") {
        if (sameSlot.has(op.slot)) curVals.add(op.id);
        continue;
      }
      if (op.kind === "reference-value" || op.kind === "reference-wrap") {
        if (curVals.has(op.value)) curVals.add(op.id);
        continue;
      }
      if (op.kind === "store") {
        if (curVals.has(op.value)) sameSlot.add(op.slot);
        else sameSlot.delete(op.slot);
        continue;
      }
      const eff = instructionEffects(op);
      if ((eff & deadWriteEffectMask) !== 0) return false;
      if ((eff & effectReadHeap) !== 0) {
        if (
          (op.kind === "record-read" || op.kind === "record-has") &&
          (op.record !== record || op.field !== field)
        ) {
          continue;
        }
        return false;
      }
      if ((eff & effectWriteHeap) !== 0) {
        if (
          op.kind === "record-slot-write" &&
          (op.record !== record || op.field !== field)
        ) {
          continue;
        }
        return false;
      }
    }
    const ct = cur.terminator;
    if (ct.kind === "jump") {
      curId = ct.target;
      continue;
    }
    if (ct.kind === "record") {
      if (
        ct.operation === "write" &&
        ct.record === record &&
        ct.field === field &&
        curVals.has(ct.object) &&
        guards[cur.id] === 1 &&
        !dropped.has(cur.id)
      ) {
        return true;
      }
      if (guards[cur.id] !== 1) return false;
      if (ct.record === record && ct.field === field) return false;
      if (ct.operation === "read") sameSlot.delete(ct.slot);
      curId = ct.consequent;
      continue;
    }
    return false;
  }
  return false;
}

/** Move statically proven reads into the ordinary value stream. Checked reads
 * remain when proof is unavailable. Retain the failure CFG edge with a constant
 * condition until reachability cleanup, preserving the current verifier contract. */
export function lowerProvenRecordReads(
  module: ModuleIR,
  budget: number,
  remarks?: RemarkSink,
): RecordAccessLowering | undefined {
  if (!Number.isSafeInteger(budget) || budget < 1) return undefined;
  const stable = stableDescriptors(module),
    functions: FunctionIR[] = [];
  let visited = 0,
    rewritten = 0,
    fallbacks = 0;
  for (const fn of module.functions) {
    if (fn === undefined) throw "record lowering function invariant";
    let maximum = -1,
      candidates = 0;
    const rewrittenBefore = rewritten;
    for (const block of fn.blocks) {
      if (block === undefined || ++visited > budget) return undefined;
      const terminator = block.terminator;
      if (
        terminator.kind === "record" &&
        (terminator.operation === "read" || terminator.operation === "write")
      )
        candidates++;
      for (const op of block.instructions) {
        if (op === undefined || ++visited > budget) return undefined;
        if (op.kind === "record-has") candidates++;
        const id = instructionResult(op);
        if (id !== undefined) maximum = Math.max(maximum, id);
      }
    }
    if (candidates === 0) {
      functions.push(fn);
      continue;
    }
    const provenPresence = new Set<number>();
    const provenMismatches = new Set<number>();
    const proof = analyzeRecordAccesses(
      fn,
      budget - visited,
      stable,
      true,
      provenPresence,
      provenMismatches,
    );
    if (proof === undefined) return undefined;
    visited += proof.work;
    const blocks: Block[] = [],
      droppedWrites = new Set<number>();
    let changed = false,
      needsCompact = false,
      next = maximum + 1,
      deadTrapId = -1;
    for (const block of fn.blocks) {
      if (block === undefined || ++visited > budget) return undefined;
      let blockOps: readonly Instruction[] = block.instructions;
      if (provenPresence.size > 0) {
        let rewrittenOps: Instruction[] | undefined;
        for (let i = 0; i < block.instructions.length; i++) {
          const op = block.instructions[i];
          if (op === undefined) throw "record lowering instruction invariant";
          if (
            op.kind === "record-has" &&
            provenPresence.has(op.id) &&
            module.records?.[op.record]?.fields[op.field]?.presenceOffset ===
              undefined
          ) {
            if (rewrittenOps === undefined)
              rewrittenOps = block.instructions.slice(0, i);
            rewrittenOps.push({
              kind: "constant",
              id: op.id,
              value: true,
              start: op.start,
              end: op.end,
              ...(op.inline === undefined ? {} : { inline: op.inline }),
            });
            rewritten++;
            changed = true;
          } else if (rewrittenOps !== undefined) {
            rewrittenOps.push(op);
          }
        }
        if (rewrittenOps !== undefined) blockOps = rewrittenOps;
      }
      const term = block.terminator;
      if (
        term.kind !== "record" ||
        (term.operation !== "read" && term.operation !== "write")
      ) {
        blocks.push(
          blockOps === block.instructions
            ? block
            : { ...block, instructions: blockOps },
        );
        continue;
      }
      if (provenMismatches.has(block.id)) {
        blocks.push({
          ...block,
          instructions: blockOps,
          terminator: {
            kind: "jump",
            target: term.alternate,
            start: term.start,
            end: term.end,
            ...(term.inline === undefined ? {} : { inline: term.inline }),
          },
        });
        rewritten++;
        changed = true;
        needsCompact = true;
        continue;
      }
      if (term.operation === "write") {
        if (isDeadRecordWrite(fn, block, proof.guards, droppedWrites)) {
          droppedWrites.add(block.id);
          blocks.push({
            ...block,
            instructions: blockOps,
            terminator:
              term.inline === undefined
                ? {
                    kind: "jump",
                    target: term.consequent,
                    start: term.start,
                    end: term.end,
                  }
                : {
                    kind: "jump",
                    target: term.consequent,
                    start: term.start,
                    end: term.end,
                    inline: term.inline,
                  },
          });
          rewritten++;
          changed = true;
          needsCompact = true;
          if (remarks !== undefined)
            remarks({
              pass: "lower-proven-record-reads",
              outcome: "applied",
              function: fn.name,
              start: term.start,
              end: term.end,
              message:
                "write r" +
                String(term.record) +
                ".f" +
                String(term.field) +
                " dead: overwritten before observation",
            });
          continue;
        }
        const altBlock = fn.blocks[term.alternate];
        if (
          proof.guards[block.id] !== 1 ||
          term.alternate === term.consequent ||
          (altBlock !== undefined &&
            altBlock.instructions.length === 0 &&
            altBlock.exception === undefined &&
            altBlock.terminator.kind === "trap")
        ) {
          blocks.push(
            blockOps === block.instructions
              ? block
              : { ...block, instructions: blockOps },
          );
          continue;
        }
        const writeKnowledge: TypeKnowledge = {
          declared: undefined,
          variants: [term.record],
          origin: "analysis",
          guard: undefined,
        };
        if (representationFor(writeKnowledge, []) !== "fixed") {
          blocks.push(
            blockOps === block.instructions
              ? block
              : { ...block, instructions: blockOps },
          );
          continue;
        }
        if (deadTrapId < 0) deadTrapId = fn.blocks.length;
        blocks.push({
          ...block,
          instructions: blockOps,
          terminator: { ...term, alternate: deadTrapId },
        });
        rewritten++;
        changed = true;
        if (remarks !== undefined)
          remarks({
            pass: "lower-proven-record-reads",
            outcome: "applied",
            function: fn.name,
            start: term.start,
            end: term.end,
            message:
              "write r" +
              String(term.record) +
              ".f" +
              String(term.field) +
              " proven: unreachable slow path pruned",
          });
        continue;
      }
      if (proof.guards[block.id] !== 1) {
        if (remarks !== undefined)
          remarks({
            pass: "lower-proven-record-reads",
            outcome: "missed",
            function: fn.name,
            start: term.start,
            end: term.end,
            message:
              "read r" +
              String(term.record) +
              ".f" +
              String(term.field) +
              " stays checked: object layout unproven",
          });
        blocks.push(
          blockOps === block.instructions
            ? block
            : { ...block, instructions: blockOps },
        );
        continue;
      }
      const knowledge: TypeKnowledge = {
        declared: undefined,
        variants: [term.record],
        origin: "analysis",
        guard: undefined,
      };
      if (representationFor(knowledge, []) !== "fixed") {
        if (remarks !== undefined)
          remarks({
            pass: "lower-proven-record-reads",
            outcome: "missed",
            function: fn.name,
            start: term.start,
            end: term.end,
            message:
              "read r" +
              String(term.record) +
              ".f" +
              String(term.field) +
              " stays checked: layout proven but representation is not fixed",
          });
        blocks.push(
          blockOps === block.instructions
            ? block
            : { ...block, instructions: blockOps },
        );
        continue;
      }
      const id = next++,
        condition = next++,
        inline = term.inline;
      const instructions: Instruction[] = blockOps.slice();
      instructions.push({
        kind: "record-read",
        id,
        object: term.object,
        record: term.record,
        field: term.field,
        start: term.start,
        end: term.end,
        ...(inline === undefined ? {} : { inline }),
      });
      instructions.push({
        kind: "store",
        slot: term.slot,
        value: id,
        start: term.start,
        end: term.end,
        ...(inline === undefined ? {} : { inline }),
      });
      instructions.push({
        kind: "constant",
        id: condition,
        value: true,
        start: term.start,
        end: term.end,
        ...(inline === undefined ? {} : { inline }),
      });
      blocks.push({
        ...block,
        instructions,
        terminator: {
          kind: "branch",
          condition,
          consequent: term.consequent,
          alternate: term.alternate,
          start: term.start,
          end: term.end,
          ...(inline === undefined ? {} : { inline }),
        },
      });
      rewritten++;
      changed = true;
      if (remarks !== undefined)
        remarks({
          pass: "lower-proven-record-reads",
          outcome: "applied",
          function: fn.name,
          start: term.start,
          end: term.end,
          message:
            "read r" +
            String(term.record) +
            ".f" +
            String(term.field) +
            " proven: unchecked field load",
        });
    }
    if (!changed) {
      functions.push(fn);
      continue;
    }
    if (deadTrapId >= 0)
      blocks.push({
        id: deadTrapId,
        instructions: [],
        terminator: { kind: "trap", start: 0, end: 0 },
      });
    // The proof above spends this pass's budget; the verifier re-proves the
    // direct reads under its own (verifierRecordBudget). Keep the checked
    // reads of a function it would not prove.
    let lowered: FunctionIR = { ...fn, blocks };
    if (deadTrapId >= 0 || needsCompact) {
      const compacted = compactReachableBlocks(fn, blocks, budget - visited);
      if (compacted === undefined) return undefined;
      visited += compacted.visited;
      lowered = compacted.fn;
    }
    const proofs = provenRecordReads(
      lowered,
      verifierRecordBudget(lowered),
      stable,
    );
    let verified = proofs !== undefined;
    for (const block of lowered.blocks) {
      if (!verified) break;
      if (block === undefined || ++visited > budget) return undefined;
      for (const op of block.instructions)
        if (
          op !== undefined &&
          op.kind === "record-read" &&
          proofs !== undefined &&
          proofs[op.id] !== 1
        )
          verified = false;
    }
    if (verified) {
      functions.push(lowered);
      continue;
    }
    fallbacks++;
    rewritten = rewrittenBefore;
    functions.push(fn);
    if (remarks !== undefined)
      remarks({
        pass: "lower-proven-record-reads",
        outcome: "missed",
        function: fn.name,
        start: 0,
        end: 0,
        message:
          "reads stay checked: the verifier's work budget does not prove the lowered function",
      });
  }
  return {
    module: rewritten === 0 ? module : { ...module, functions },
    visited,
    rewritten,
    fallbacks,
  };
}
