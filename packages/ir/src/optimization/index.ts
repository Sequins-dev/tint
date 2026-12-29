import { bulkListCopies } from "./bulk-list-copies.ts";
import { unbounded } from "./budget.ts";
import { hasScriptOperations, simplifyControlFlow } from "./control-flow.ts";
import { promoteLoopCells } from "./cell-promotion.ts";
import { splitOptionalNumbers } from "./optional-split.ts";
import { shadowGeneralNumbers } from "./general-numbers.ts";
import { specializeGeneralLoops } from "./general-loops.ts";
import { removeDeadStores } from "./dead-stores.ts";
import { localizeLoopSlots } from "./loop-locals.ts";
import { peelInvariantTests } from "./loop-peeling.ts";
import { splitIntegerSums } from "./integer-sums.ts";
import {
  hoistCountedLoopBounds,
  versionElementLoops,
} from "./element-loops.ts";
import { hoistInvariantTypes } from "./loop-invariant-types.ts";
import { unswitchLoops } from "./loop-unswitching.ts";
import { threadBranches } from "./branch-threading.ts";
import { coalesceOptionalDefaults } from "./coalesce.ts";
import { compactSlots } from "./slots.ts";
import { forwardClosureEnvironments } from "./closure-environments.ts";
export { compactSlots } from "./slots.ts";
export { unboundedWork } from "./budget.ts";
export { simplifyControlFlow } from "./control-flow.ts";
import { lowerProvenRecordReads } from "./record-access.ts";
export { lowerProvenRecordReads } from "./record-access.ts";
import { sinkEnvironmentLoads } from "./sink-environment-loads.ts";
export { sinkEnvironmentLoads } from "./sink-environment-loads.ts";
import { reuseUnionReads } from "./union-reads.ts";
export { reuseUnionReads } from "./union-reads.ts";
import { alwaysInitializedCells, proveCellStates } from "./cell-states.ts";
export { alwaysInitializedCells, proveCellStates } from "./cell-states.ts";
import { foldSSAConstants } from "./ssa.ts";
export { foldSSAConstants } from "./ssa.ts";
import { unary, binary, type Constant } from "./constants.ts";
import { cseDominatedBinary, forwardLocalLoads } from "./forward-loads.ts";
import { propagateSlotCopies } from "./slot-copies.ts";
import { cacheListVectors } from "./list-vectors.ts";
export { cacheListVectors } from "./list-vectors.ts";
import { hoistNumberListLoops } from "./number-list-loops.ts";
export { hoistNumberListLoops } from "./number-list-loops.ts";
import { cacheElementStorage } from "./element-cache.ts";
export { cacheElementStorage } from "./element-cache.ts";
import {
  analyzeModulePropertySites,
  cacheLoopProperties,
  deduplicateEpochChecks,
  forwardDominatingProperties,
} from "./property-cache.ts";
export {
  cacheLoopProperties,
  deduplicateEpochChecks,
  forwardDominatingProperties,
  type EpochCheckDeduplication,
} from "./property-cache.ts";
export { propagateSlotCopies } from "./slot-copies.ts";
export { forwardLocalLoads, type ForwardedLoads } from "./forward-loads.ts";
export { traceModuleReferences } from "./reachability.ts";
export {
  lowerReferenceLists,
  referenceListWorkBudget,
  type ReferenceListRuntime,
  type ReferenceListAlias,
  type ReferenceListRewrite,
} from "./reference-lists.ts";
export {
  pruneModuleReferences,
  pruneClosedModule,
  type ClosedPruning,
} from "./reachable.ts";
import {
  instructionMayThrow,
  stableDescriptors,
  summarizeEffects,
  instructionResult,
  substituteInstructionValues,
  substituteTerminatorValues,
  visitInstructionOperands,
  visitTerminatorOperands,
  slotVariables,
  removedStoreBinding,
  retainDebugValues,
  type ModuleIR,
  type FunctionIR,
  type Block,
  type Instruction,
  type ValueBinding,
} from "../scalar/index.ts";
import { scalarReplaceRecords } from "./records.ts";
import {
  pruneDeadRecordReads,
  pruneUnallocatedRecords,
  threadRecordGuardsInFunction,
} from "./unallocated-records.ts";
export {
  pruneDeadRecordReads,
  pruneUnallocatedRecords,
} from "./unallocated-records.ts";
import { scalarizeLoopRecords } from "./loop-records.ts";
export { scalarizeLoopRecords } from "./loop-records.ts";
import { dispatchStringChains } from "./string-dispatch.ts";
import { inlineSmallFunctions } from "./inline.ts";
import {
  devirtualizeClosureCalls,
  type ClosureDevirtualization,
} from "./closures.ts";
import { selectArrayAccesses } from "./bounds.ts";
import { scalarizeStencilLoops } from "./stencil-loops.ts";
import { hoistLoopInvariants } from "./licm.ts";
import { buildLoopStrings } from "./string-builders.ts";
import {
  boundCountedLoops,
  rotateCountedLatchGuards,
  versionNonzeroDivisors,
} from "./counted-loops.ts";
import { versionStringLoops } from "./string-loops.ts";
import { layoutBlocks } from "./block-layout.ts";
export { hoistLoopInvariants } from "./licm.ts";
export { versionNonzeroDivisors } from "./counted-loops.ts";
export { selectArrayAccesses } from "./bounds.ts";
export { scalarizeStencilLoops } from "./stencil-loops.ts";
export {
  devirtualizeClosureCalls,
  type ClosureSpecializationLimits,
} from "./closures.ts";

import type {
  OptimizationObserver,
  OptimizationRemark,
  PassStatistics,
  RemarkSink,
} from "./observer.ts";
export {
  formatPassJSON,
  formatPassTable,
  type OptimizationObserver,
  type OptimizationRemark,
  type PassEvent,
  type PassReport,
  type PassStatistics,
  type RemarkSink,
} from "./observer.ts";
export interface Optimization {
  readonly module: ModuleIR;
  readonly passes: readonly PassStatistics[];
  readonly budgetExhausted: boolean;
}
/** Why an optimization run did not finish within its budget (the pass that
 * ran out, and the work it was given), or undefined when it finished.
 * Live compilation must report this rather than run partially optimized code. */
export function optimizationExhaustion(
  optimization: Optimization,
): string | undefined {
  if (!optimization.budgetExhausted) return undefined;
  // The pass that ran out is the last one recorded.
  const pass = optimization.passes[optimization.passes.length - 1];
  return pass === undefined
    ? "optimization budget exhausted"
    : "optimization budget exhausted in " +
        pass.pass +
        " after " +
        String(pass.visited) +
        " units of work";
}
function copyInstructionsPrefix(
  source: readonly Instruction[],
  count: number,
): Instruction[] {
  const copied: Instruction[] = [];
  for (let i = 0; i < count; i++) {
    const op = source[i];
    if (op === undefined) throw "optimizer instruction invariant";
    copied.push(op);
  }
  return copied;
}
function foldFunctionConstants(
  fn: FunctionIR,
  budget: number,
): { fn: FunctionIR; visited: number; rewritten: number } | undefined {
  let visited = 0,
    rewritten = 0,
    // Fresh value IDs for rewrites that add instructions.
    fresh = 0,
    // Whole-function single-tag general slots: a local `general` slot that is
    // never a parameter, exception target, or guarded read destination, and
    // whose every store writes a `general-wrap` / `general-none` /
    // `general-null` of the same tag, always carries that tag on every load
    // across blocks. Only scan when the function contains a `general-is`.
    hasGeneralIs = false;
  for (const block of fn.blocks) {
    if (block === undefined) throw "optimizer block invariant";
    for (const op of block.instructions) {
      if (op === undefined) throw "optimizer instruction invariant";
      const id = instructionResult(op);
      if (id !== undefined && id >= fresh) fresh = id + 1;
      if (op.kind === "general-is") hasGeneralIs = true;
    }
  }
  const fnGeneralTags: (string | undefined)[] = [];
  const blockScalarKinds = new Map<number, string>(),
    blockGeneralTags = new Map<number, string>();
  if (hasGeneralIs) {
    let hasGeneralSlot = false;
    for (let slot = 0; slot < fn.slots.length; slot++)
      if (fn.slots[slot] === "general") {
        hasGeneralSlot = true;
        break;
      }
    if (hasGeneralSlot) {
      const blocked = new Uint8Array(fn.slots.length);
      for (const p of fn.parameters) if (p !== undefined) blocked[p] = 1;
      if (fn.receiverSlot !== undefined) blocked[fn.receiverSlot] = 1;
      for (const block of fn.blocks) {
        if (block === undefined) throw "optimizer block invariant";
        const blockEx = block.exception;
        if (blockEx !== undefined) blocked[blockEx.slot] = 1;
        const term = block.terminator;
        if (
          (term.kind === "record" ||
            term.kind === "record-cell" ||
            term.kind === "cell") &&
          term.operation !== "write"
        )
          blocked[term.slot] = 1;
        if (blockScalarKinds.size > 0) blockScalarKinds.clear();
        if (blockGeneralTags.size > 0) blockGeneralTags.clear();
        for (const op of block.instructions) {
          if (op === undefined) throw "optimizer instruction invariant";
          if (op.kind === "load") {
            const st = fn.slots[op.slot];
            if (st !== undefined) blockScalarKinds.set(op.id, st);
          } else if (op.kind === "constant") {
            const literal = op.value;
            blockScalarKinds.set(
              op.id,
              typeof literal === "number" ? "number" : "boolean",
            );
          } else if (
            op.kind === "record-new" ||
            op.kind === "function-new" ||
            op.kind === "error-new"
          )
            blockScalarKinds.set(op.id, "reference");
          else if (op.kind === "reference-value")
            blockScalarKinds.set(op.id, op.type ?? "reference");
          else if (op.kind === "general-value")
            blockScalarKinds.set(op.id, op.type);
          else if (
            op.kind === "string-literal" ||
            op.kind === "string-concat" ||
            op.kind === "string-slice" ||
            op.kind === "string-value"
          )
            blockScalarKinds.set(op.id, "string");
          else if (op.kind === "general-none")
            blockGeneralTags.set(op.id, "undefined");
          else if (op.kind === "general-null")
            blockGeneralTags.set(op.id, "null");
          else if (op.kind === "general-wrap") {
            const k = blockScalarKinds.get(op.value);
            if (k === "reference") blockGeneralTags.set(op.id, "object");
            else if (k === "number" || k === "boolean" || k === "string")
              blockGeneralTags.set(op.id, k);
          } else if (op.kind === "store" && fn.slots[op.slot] === "general") {
            const t = blockGeneralTags.get(op.value);
            if (t === undefined) blocked[op.slot] = 1;
            else if (blocked[op.slot] === 0) {
              const prev = fnGeneralTags[op.slot];
              if (prev === undefined) fnGeneralTags[op.slot] = t;
              else if (prev !== t) blocked[op.slot] = 1;
            }
          }
        }
      }
      for (let slot = 0; slot < fn.slots.length; slot++)
        if (blocked[slot] === 1) fnGeneralTags[slot] = undefined;
    }
  }
  // Whole-function always-present optional-number slots: a local optional-number
  // slot (never a parameter, receiver, exception target, or record/cell read
  // destination) whose every reachable store writes an `optional-wrap` is
  // always present on every load, so `slot !== undefined` and `optional-present`
  // fold across blocks (notably inlined `pushNumberList(list, number)`).
  const fnPresentOptional = new Uint8Array(fn.slots.length);
  let anyOptionalNumber = false;
  for (let slot = 0; slot < fn.slots.length; slot++)
    if (fn.slots[slot] === "optional-number") {
      anyOptionalNumber = true;
      break;
    }
  if (anyOptionalNumber) {
    const blockedOpt = new Uint8Array(fn.slots.length),
      hasWrapOpt = new Uint8Array(fn.slots.length),
      wrappedInBlock = new Set<number>();
    for (const p of fn.parameters) if (p !== undefined) blockedOpt[p] = 1;
    if (fn.receiverSlot !== undefined) blockedOpt[fn.receiverSlot] = 1;
    for (const block of fn.blocks) {
      if (block === undefined) throw "optimizer block invariant";
      if (block.exception !== undefined) blockedOpt[block.exception.slot] = 1;
      const term = block.terminator;
      if (
        (term.kind === "record" ||
          term.kind === "record-cell" ||
          term.kind === "cell") &&
        term.operation !== "write"
      )
        blockedOpt[term.slot] = 1;
      if (wrappedInBlock.size > 0) wrappedInBlock.clear();
      for (const op of block.instructions) {
        if (op === undefined) throw "optimizer block invariant";
        if (op.kind === "optional-wrap") wrappedInBlock.add(op.id);
        else if (
          op.kind === "store" &&
          fn.slots[op.slot] === "optional-number"
        ) {
          if (wrappedInBlock.has(op.value)) hasWrapOpt[op.slot] = 1;
          else blockedOpt[op.slot] = 1;
        }
      }
    }
    for (let slot = 0; slot < fn.slots.length; slot++)
      if (
        fn.slots[slot] === "optional-number" &&
        blockedOpt[slot] === 0 &&
        hasWrapOpt[slot] === 1
      )
        fnPresentOptional[slot] = 1;
  }
  // Block-local value and slot facts live in sparse maps/sets reused across
  // blocks and cleared when non-empty. Earlier passes can leave sparse value
  // IDs in the millions even in small blocks, so dense arrays indexed by value
  // ID or slot index would allocate proportional to the maximum ID per block.
  const values = new Map<number, Constant>(),
    wraps = new Map<number, number>(),
    present = new Set<number>(),
    absent = new Set<number>(),
    texts = new Map<number, string>(),
    arrayLengths = new Map<number, number>(),
    unwrapped = new Map<number, number>(),
    slots = new Map<number, Constant>(),
    slotTexts = new Map<number, string>(),
    slotGeneralTags = new Map<number, string>(),
    slotArrayLengths = new Map<number, number>();
  let blocks: Block[] | undefined;
  for (let blockIndex = 0; blockIndex < fn.blocks.length; blockIndex++) {
    const block = fn.blocks[blockIndex];
    if (block === undefined) throw "optimizer block invariant";
    if (values.size > 0) values.clear();
    if (wraps.size > 0) wraps.clear();
    if (present.size > 0) present.clear();
    if (absent.size > 0) absent.clear();
    if (texts.size > 0) texts.clear();
    if (arrayLengths.size > 0) arrayLengths.clear();
    if (unwrapped.size > 0) unwrapped.clear();
    if (slots.size > 0) slots.clear();
    if (slotTexts.size > 0) slotTexts.clear();
    if (slotArrayLengths.size > 0) slotArrayLengths.clear();
    if (hasGeneralIs) {
      if (blockScalarKinds.size > 0) blockScalarKinds.clear();
      if (blockGeneralTags.size > 0) blockGeneralTags.clear();
      if (slotGeneralTags.size > 0) slotGeneralTags.clear();
    }
    const sourceInstructions = block.instructions;
    let instructions: Instruction[] | undefined;
    for (let index = 0; index < sourceInstructions.length; index++) {
      const op = sourceInstructions[index];
      if (op === undefined) throw "optimizer instruction invariant";
      if (visited >= budget) return undefined;
      visited++;
      if (hasGeneralIs) {
        if (op.kind === "load") {
          const slotType = fn.slots[op.slot];
          if (slotType !== undefined) blockScalarKinds.set(op.id, slotType);
          const knownTag =
            slotGeneralTags.get(op.slot) ?? fnGeneralTags[op.slot];
          if (knownTag !== undefined) blockGeneralTags.set(op.id, knownTag);
        } else if (op.kind === "constant") {
          const literal = op.value;
          blockScalarKinds.set(
            op.id,
            typeof literal === "number" ? "number" : "boolean",
          );
        } else if (
          op.kind === "record-new" ||
          op.kind === "function-new" ||
          op.kind === "error-new"
        )
          blockScalarKinds.set(op.id, "reference");
        else if (op.kind === "reference-value")
          blockScalarKinds.set(op.id, op.type ?? "reference");
        else if (op.kind === "general-value")
          blockScalarKinds.set(op.id, op.type);
        else if (
          op.kind === "string-literal" ||
          op.kind === "string-concat" ||
          op.kind === "string-slice" ||
          op.kind === "string-value"
        )
          blockScalarKinds.set(op.id, "string");
        else if (op.kind === "general-none")
          blockGeneralTags.set(op.id, "undefined");
        else if (op.kind === "general-null")
          blockGeneralTags.set(op.id, "null");
        else if (op.kind === "general-wrap") {
          const k = blockScalarKinds.get(op.value);
          if (k === "reference") blockGeneralTags.set(op.id, "object");
          else if (k === "number" || k === "boolean" || k === "string")
            blockGeneralTags.set(op.id, k);
        } else if (
          op.kind === "general-is" &&
          (op.type === "undefined" ||
            op.type === "number" ||
            op.type === "boolean" ||
            op.type === "string" ||
            op.type === "null" ||
            op.type === "object")
        ) {
          const known = blockGeneralTags.get(op.value);
          if (known !== undefined) {
            const result = known === op.type;
            values.set(op.id, result);
            blockScalarKinds.set(op.id, "boolean");
            if (instructions === undefined)
              instructions = copyInstructionsPrefix(sourceInstructions, index);
            instructions.push({
              kind: "constant",
              id: op.id,
              value: result,
              start: op.start,
              end: op.end,
              ...(op.inline === undefined ? {} : { inline: op.inline }),
            });
            rewritten++;
            continue;
          }
        }
        if (op.kind === "store") {
          const storedTag = blockGeneralTags.get(op.value);
          if (storedTag !== undefined) slotGeneralTags.set(op.slot, storedTag);
          else if (slotGeneralTags.size > 0) slotGeneralTags.delete(op.slot);
        }
      }
      // String constants: literals, their concatenations (bounded, as they
      // become image data), lengths and equality.
      const text = foldedText(op, texts, slotTexts);
      if (text !== undefined) {
        texts.set(text.id, text.value);
        if (op.kind !== "string-literal") {
          if (instructions === undefined)
            instructions = copyInstructionsPrefix(sourceInstructions, index);
          instructions.push({
            kind: "string-literal",
            id: text.id,
            value: text.value,
            start: op.start,
            end: op.end,
            ...(op.inline === undefined ? {} : { inline: op.inline }),
          });
          rewritten++;
          continue;
        }
      }
      if (op.kind === "store") {
        const storedText = texts.get(op.value);
        if (storedText !== undefined) slotTexts.set(op.slot, storedText);
        else if (slotTexts.size > 0) slotTexts.delete(op.slot);
      }
      const textual = foldedTextScalar(op, texts);
      if (textual !== undefined) {
        values.set(textual.id, textual.value);
        if (instructions === undefined)
          instructions = copyInstructionsPrefix(sourceInstructions, index);
        instructions.push({
          kind: "constant",
          id: textual.id,
          value: textual.value,
          start: op.start,
          end: op.end,
          ...(op.inline === undefined ? {} : { inline: op.inline }),
        });
        rewritten++;
        continue;
      }
      // Equality of two present optionals is equality of their payloads; a
      // present optional never equals an absent one.
      if (op.kind === "load" && fnPresentOptional[op.slot] === 1)
        present.add(op.id);
      if (op.kind === "optional-wrap") {
        wraps.set(op.id, op.value);
        present.add(op.id);
      } else if (op.kind === "undefined") absent.add(op.id);
      else if (
        (op.kind === "optional-value" || op.kind === "optional-value-or") &&
        wraps.has(op.value)
      ) {
        const wrapped = wraps.get(op.value);
        if (wrapped !== undefined) {
          let inner: number = wrapped;
          while (unwrapped.has(inner)) {
            const next = unwrapped.get(inner);
            if (next === undefined) break;
            inner = next;
          }
          unwrapped.set(op.id, inner);
          const innerValue = values.get(inner);
          if (innerValue !== undefined) values.set(op.id, innerValue);
          if (instructions === undefined)
            instructions = copyInstructionsPrefix(sourceInstructions, index);
          rewritten++;
          continue;
        }
      } else if (op.kind === "optional-present" && present.has(op.value)) {
        values.set(op.id, true);
        if (instructions === undefined)
          instructions = copyInstructionsPrefix(sourceInstructions, index);
        instructions.push({
          kind: "constant",
          id: op.id,
          value: true,
          start: op.start,
          end: op.end,
          ...(op.inline === undefined ? {} : { inline: op.inline }),
        });
        rewritten++;
        continue;
      } else if (
        op.kind === "binary" &&
        (op.operator === "===" || op.operator === "!==")
      ) {
        const left = wraps.get(op.left),
          right = wraps.get(op.right);
        if (left !== undefined && right !== undefined) {
          if (instructions === undefined)
            instructions = copyInstructionsPrefix(sourceInstructions, index);
          instructions.push({ ...op, left, right });
          rewritten++;
          continue;
        }
        if (
          (present.has(op.left) && absent.has(op.right)) ||
          (present.has(op.right) && absent.has(op.left))
        ) {
          const value = op.operator === "!==";
          values.set(op.id, value);
          if (instructions === undefined)
            instructions = copyInstructionsPrefix(sourceInstructions, index);
          instructions.push({
            kind: "constant",
            id: op.id,
            value,
            start: op.start,
            end: op.end,
            ...(op.inline === undefined ? {} : { inline: op.inline }),
          });
          rewritten++;
          continue;
        }
        // An optional against a present one: `o === wrap(v)` is
        // `(o ?? NaN) === v` (absent selects NaN, which equals nothing).
        if (
          (left !== undefined) !== (right !== undefined) &&
          !absent.has(op.left) &&
          !absent.has(op.right)
        ) {
          const other = left === undefined ? op.left : op.right,
            payload = left === undefined ? right : left;
          if (payload === undefined) throw "optional equality invariant";
          const nan = fresh++,
            selected = fresh++;
          if (instructions === undefined)
            instructions = copyInstructionsPrefix(sourceInstructions, index);
          instructions.push({
            kind: "constant",
            id: nan,
            value: NaN,
            start: op.start,
            end: op.end,
            ...(op.inline === undefined ? {} : { inline: op.inline }),
          });
          instructions.push({
            kind: "optional-value-or",
            id: selected,
            value: other,
            fallback: nan,
            start: op.start,
            end: op.end,
            ...(op.inline === undefined ? {} : { inline: op.inline }),
          });
          instructions.push({ ...op, left: selected, right: payload });
          rewritten++;
          continue;
        }
      }
      let folded: Constant | undefined;
      if (op.kind === "constant") values.set(op.id, op.value);
      else if (op.kind === "array-new") {
        const len = values.get(op.length);
        if (
          typeof len === "number" &&
          Number.isInteger(len) &&
          len >= 0 &&
          len <= 4294967295
        )
          arrayLengths.set(op.id, len === 0 ? 0 : len);
      } else if (op.kind === "array-length") {
        const len = arrayLengths.get(op.array);
        if (len !== undefined) folded = len;
      } else if (op.kind === "store") {
        const storedValue = values.get(op.value);
        if (storedValue !== undefined) slots.set(op.slot, storedValue);
        else if (slots.size > 0) slots.delete(op.slot);
        const storedLength = arrayLengths.get(op.value);
        if (storedLength !== undefined)
          slotArrayLengths.set(op.slot, storedLength);
        else if (slotArrayLengths.size > 0) slotArrayLengths.delete(op.slot);
      } else if (op.kind === "load") {
        folded = slots.get(op.slot);
        const length = slotArrayLengths.get(op.slot);
        if (length !== undefined) arrayLengths.set(op.id, length);
      } else if (op.kind === "unary") {
        const value = values.get(op.operand);
        if (value !== undefined) folded = unary(op.operator, value);
      } else if (op.kind === "binary") {
        const left = values.get(op.left),
          right = values.get(op.right);
        if (left !== undefined && right !== undefined)
          folded = binary(op.operator, left, right);
        else if (op.operator === "*" && (left === 2 || right === 2)) {
          // IEEE 754: 2 * x === x + x for every double (finite, +-0, +-Inf, NaN).
          const operand = left === 2 ? op.right : op.left;
          if (instructions === undefined)
            instructions = copyInstructionsPrefix(sourceInstructions, index);
          instructions.push({
            ...op,
            operator: "+",
            left: operand,
            right: operand,
          });
          rewritten++;
          continue;
        }
      }
      if (
        folded !== undefined &&
        (op.kind === "load" ||
          op.kind === "unary" ||
          op.kind === "binary" ||
          op.kind === "array-length")
      ) {
        values.set(op.id, folded);
        if (instructions === undefined)
          instructions = copyInstructionsPrefix(sourceInstructions, index);
        instructions.push({
          kind: "constant",
          id: op.id,
          value: folded,
          start: op.start,
          end: op.end,
          ...(op.inline === undefined ? {} : { inline: op.inline }),
        });
        rewritten++;
      } else if (instructions !== undefined) instructions.push(op);
      // Until effect/alias contracts are explicit, calls and allocation/throw
      // boundaries conservatively forget local-slot facts. SSA constants survive.
      if (op.kind === "host-call" || instructionMayThrow(op)) {
        if (slots.size > 0) slots.clear();
        if (slotTexts.size > 0) slotTexts.clear();
        if (slotGeneralTags.size > 0) slotGeneralTags.clear();
        if (slotArrayLengths.size > 0) slotArrayLengths.clear();
      }
    }
    if (instructions === undefined) {
      if (blocks !== undefined) blocks.push(block);
    } else {
      if (blocks === undefined) {
        blocks = [];
        for (let i = 0; i < blockIndex; i++) {
          const previous = fn.blocks[i];
          if (previous === undefined) throw "optimizer block invariant";
          blocks.push(previous);
        }
      }
      if (unwrapped.size === 0) blocks.push({ ...block, instructions });
      else {
        const substitution = new Uint32Array(fresh);
        for (const [from, to] of unwrapped) substitution[from] = to + 1;
        const substituted: Instruction[] = [];
        for (const op of instructions) {
          if (op === undefined) throw "optimizer instruction invariant";
          substituted.push(substituteInstructionValues(op, substitution));
        }
        blocks.push({
          ...block,
          instructions: substituted,
          terminator: substituteTerminatorValues(
            block.terminator,
            substitution,
          ),
        });
      }
    }
  }
  return {
    fn: blocks !== undefined ? { ...fn, blocks } : fn,
    visited,
    rewritten,
  };
}
/** Longest string a fold may create (folded strings become image data). */
const maximumFoldedText = 1024;
/** A string literal `op` is or folds to: a literal, a load of a slot holding
 * a known literal, or a concatenation of two known literals. */
function foldedText(
  op: Instruction,
  texts: ReadonlyMap<number, string>,
  slotTexts: ReadonlyMap<number, string>,
): { readonly id: number; readonly value: string } | undefined {
  if (op.kind === "string-literal") return { id: op.id, value: op.value };
  if (op.kind === "load") {
    const value = slotTexts.get(op.slot);
    return value === undefined ? undefined : { id: op.id, value };
  }
  if (op.kind === "string-concat") {
    const left = texts.get(op.left),
      right = texts.get(op.right);
    if (
      left === undefined ||
      right === undefined ||
      left.length + right.length > maximumFoldedText
    )
      return undefined;
    return { id: op.id, value: left + right };
  }
  return undefined;
}
/** The number or boolean a string operation on known literals yields. */
function foldedTextScalar(
  op: Instruction,
  texts: ReadonlyMap<number, string>,
): { readonly id: number; readonly value: number | boolean } | undefined {
  if (texts.size === 0) return undefined;
  if (op.kind === "string-length") {
    const value = texts.get(op.string);
    return value === undefined ? undefined : { id: op.id, value: value.length };
  }
  if (
    op.kind === "binary" &&
    (op.operator === "===" || op.operator === "!==")
  ) {
    const left = texts.get(op.left),
      right = texts.get(op.right);
    if (left === undefined || right === undefined) return undefined;
    return {
      id: op.id,
      value: op.operator === "===" ? left === right : left !== right,
    };
  }
  return undefined;
}
export type FunctionCohortPass =
  | "ssa-constants"
  | "reuse-union-reads"
  | "array-selection-local-batch"
  | "selected-local-cleanup"
  | "final-local-batch";
export interface FunctionCohortStageResult {
  readonly pass: PassStatistics["pass"];
  readonly visited: number;
  readonly rewritten: number;
  readonly replaced: boolean;
}
export interface FunctionCohortRequest {
  readonly pass: FunctionCohortPass;
  readonly version: ModuleVersion;
  readonly selected: Uint8Array | undefined;
  /** Per-function seed flags for multi-pass batches (for `final-local-batch`,
   * functions already changed by `cache-list-vectors`). */
  readonly seedFlags?: Uint8Array | undefined;
  /** Hint to the parallel coordinator that a broad cohort (such as the
   * post-IPO SSA pass before sequential local cleanup) may leave substantial
   * retired-IR and decoding garbage worth reclaiming after a successful worker
   * commit once wire and spill buffers are released. */
  readonly reclaimAfterCommit?: boolean | undefined;
  readonly maxInstructions: number;
  readonly spent: number;
}
export interface FunctionCohortResult {
  readonly visited: number;
  readonly rewritten: number;
  readonly skipped: number;
  readonly replaced: boolean;
  /** Set when a serial fallback exhausted its work budget. */
  readonly exhausted?: boolean | undefined;
  /** Function IDs whose bodies actually changed (from kernel change flags,
   * in ascending function-ID order), populated when `replaced` is true. */
  readonly changedIds?: readonly number[] | undefined;
  /** Per-stage pass statistics for multi-pass batches, in pass order. */
  readonly stages?: readonly FunctionCohortStageResult[] | undefined;
}
export type FunctionCohortExecutor = (
  request: FunctionCohortRequest,
) => FunctionCohortResult | undefined;

export const arraySelectionLocalBatchStageCount: number = 5;
export const arraySelectionLocalBatchStage0Flag: number = 1;
export const arraySelectionLocalBatchStage1Flag: number = 2;
export const arraySelectionLocalBatchStage2Flag: number = 4;
export const arraySelectionLocalBatchStage3Flag: number = 8;
export const arraySelectionLocalBatchStage4Flag: number = 16;
export const arraySelectionLocalBatchFactOnlyFlag: number = 32;
export const arraySelectionLocalBatchStages: readonly PassStatistics["pass"][] =
  [
    "build-loop-strings",
    "select-array-access",
    "scalarize-stencil-loops",
    "split-optional-numbers",
    "shadow-general-numbers",
  ];

function sameNumberList(
  left: readonly number[] | undefined,
  right: readonly number[] | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
  return true;
}

function sameArrayFacts(before: FunctionIR, after: FunctionIR): boolean {
  return (
    sameNumberList(before.integerSlots, after.integerSlots) &&
    sameNumberList(before.safeIntegerSlots, after.safeIntegerSlots) &&
    sameNumberList(before.safeIntegerBounds, after.safeIntegerBounds) &&
    sameNumberList(before.nonzeroSlots, after.nonzeroSlots)
  );
}

/** Run the five body-local scalar passes between LICM and property-site
 * analysis over one function in exact pipeline order (`build-loop-strings`,
 * first `select-array-access`, `scalarize-stencil-loops`,
 * `split-optional-numbers`, `shadow-general-numbers`).
 *
 * `select-array-access` may return a new `FunctionIR` with zero rewrites
 * carrying metadata-only slot facts (`integerSlots`, `safeIntegerSlots`,
 * `safeIntegerBounds`, `nonzeroSlots`). We speculatively carry those facts
 * into the suffix and set `arraySelectionLocalBatchFactOnlyFlag` (without
 * counting them in `stageRewritten[1]`) so the coordinator commits when
 * module-wide array rewrites are positive and discards + replays serially
 * when module-wide array rewrites are zero and any body had a fact-only
 * change. `arraySelectionLocalBatchStage0Flag`..`Stage4Flag` record exact
 * per-stage identity changes so `sweepChanges` matches serial `rewriteFunctions`. */
export function runArraySelectionLocalBatch(
  fn: FunctionIR,
  budget: number,
): FinalLocalBatchResult | undefined {
  let current = fn;
  let changed = false;
  let flags = 0;
  let spent = 0;

  const r0 = buildLoopStrings(current, budget - spent);
  if (r0 === undefined) return undefined;
  spent += r0.visited;
  const v0 = r0.visited,
    w0 = r0.rewritten;
  if (w0 > 0 && r0.fn !== current) {
    current = r0.fn;
    changed = true;
    flags |= arraySelectionLocalBatchStage0Flag;
  }

  const r1 = selectArrayAccesses(current, budget - spent);
  if (r1 === undefined) return undefined;
  spent += r1.visited;
  const v1 = r1.visited,
    w1 = r1.rewritten;
  if (r1.fn !== current) {
    flags |= arraySelectionLocalBatchStage1Flag;
    if (w1 > 0) {
      current = r1.fn;
      changed = true;
    } else if (!sameArrayFacts(current, r1.fn)) {
      current = r1.fn;
      changed = true;
      flags |= arraySelectionLocalBatchFactOnlyFlag;
    }
  }

  const r2 = scalarizeStencilLoops(current, budget - spent);
  if (r2 === undefined) return undefined;
  spent += r2.visited;
  const v2 = r2.visited,
    w2 = r2.rewritten;
  if (w2 > 0 && r2.fn !== current) {
    current = r2.fn;
    changed = true;
    flags |= arraySelectionLocalBatchStage2Flag;
  }

  const r3 = splitOptionalNumbers(current, budget - spent);
  if (r3 === undefined) return undefined;
  spent += r3.visited;
  const v3 = r3.visited,
    w3 = r3.split;
  if (w3 > 0 && r3.fn !== current) {
    current = r3.fn;
    changed = true;
    flags |= arraySelectionLocalBatchStage3Flag;
  }

  const r4 = shadowGeneralNumbers(current, budget - spent);
  if (r4 === undefined) return undefined;
  const v4 = r4.visited,
    w4 = r4.shadowed;
  if (w4 > 0 && r4.fn !== current) {
    current = r4.fn;
    changed = true;
    flags |= arraySelectionLocalBatchStage4Flag;
  }

  return {
    fn: current,
    changed,
    flags,
    stageVisited: [v0, v1, v2, v3, v4],
    stageRewritten: [w0, w1, w2, w3, w4],
  };
}

/** Run the four-phase function-local scalar cleanup (`forwardLocalLoads`,
 * `removeUnreadStores`, `removeDeadScalars`, `compactSlots`) over one
 * non-import function using the precomputed transitive `effects` table.
 * Returns `undefined` when any phase exhausts `budget` so the caller can
 * fall back to serial `cleanupFunctionsPass` with exact partial-step and
 * `skipped` semantics. */
export function runFunctionLocalCleanup(
  fn: FunctionIR,
  budget: number,
  effects: Uint32Array | undefined,
):
  | {
      readonly fn: FunctionIR;
      readonly visited: number;
      readonly rewritten: number;
    }
  | undefined {
  if (fn.import === true) return { fn, visited: 0, rewritten: 0 };
  let current = fn,
    spent = 0,
    rewritten = 0;
  for (let phase = 0; phase < 4; phase++) {
    const remaining = budget - spent;
    let next: FunctionIR | undefined,
      work = 0,
      changes = 0;
    if (phase === 0) {
      const result = forwardLocalLoads(current, remaining, effects);
      if (result !== undefined) {
        next = result.fn;
        work = result.visited;
        changes = result.forwarded;
      }
    } else {
      const result =
        phase === 1
          ? removeUnreadStores(current, remaining)
          : phase === 2
            ? removeDeadScalars(current, remaining)
            : compactSlots(current, remaining);
      if (result !== undefined) {
        next = result.fn;
        work = result.visited;
        changes = result.removed;
      }
    }
    if (next === undefined) return undefined;
    current = next;
    spent += work;
    rewritten += changes;
  }
  return { fn: current, visited: spent, rewritten };
}

export const finalLocalBatchStageCount: number = 6;
export const finalLocalBatchReselectedFlag: number = 1;
export const finalLocalBatchStages: readonly PassStatistics["pass"][] = [
  "cache-element-storage",
  "bound-counted-loops",
  "version-nonzero-divisors",
  "select-array-access",
  "version-string-loops",
  "layout-blocks",
];

export interface FinalLocalBatchResult {
  readonly fn: FunctionIR;
  readonly changed: boolean;
  readonly flags: number;
  readonly stageVisited: readonly number[];
  readonly stageRewritten: readonly number[];
}

/** Run the final six body-local scalar passes over one function in exact
 * pipeline order (`cache-element-storage`, `bound-counted-loops`,
 * `version-nonzero-divisors`, selected second `select-array-access`,
 * `version-string-loops`, `layout-blocks`). Zero-rewrite stages preserve `fn`
 * identity, and `select-array-access` counts metadata-only body changes via
 * `result.fn === current ? 0 : 1`. */
export function runFinalLocalBatch(
  fn: FunctionIR,
  seedBoundChanged: boolean,
  budget: number,
): FinalLocalBatchResult | undefined {
  let current = fn;
  let changed = false;
  let boundChanged = seedBoundChanged;
  let spent = 0;

  const r0 = cacheElementStorage(current, budget - spent);
  if (r0 === undefined) return undefined;
  spent += r0.visited;
  const v0 = r0.visited,
    w0 = r0.rewritten;
  if (w0 > 0 && r0.fn !== current) {
    current = r0.fn;
    changed = true;
    boundChanged = true;
  }

  const r1 = boundCountedLoops(current, budget - spent);
  if (r1 === undefined) return undefined;
  const r1Cse = cseDominatedBinary(
    r1.fn,
    Math.max(1, budget - spent - r1.visited),
  );
  if (r1Cse === undefined) return undefined;
  const r1Rot = rotateCountedLatchGuards(
    r1Cse.fn,
    Math.max(1, budget - spent - r1.visited - r1Cse.visited),
  );
  if (r1Rot === undefined) return undefined;
  const v1 = r1.visited + r1Cse.visited + r1Rot.visited,
    w1 = r1.bounded + r1Cse.forwarded + r1Rot.rotated;
  spent += v1;
  if (w1 > 0 && r1Rot.fn !== current) {
    current = r1Rot.fn;
    changed = true;
    boundChanged = true;
  }

  const r2 = versionNonzeroDivisors(current, budget - spent);
  if (r2 === undefined) return undefined;
  spent += r2.visited;
  const v2 = r2.visited,
    w2 = r2.versioned;
  if (w2 > 0 && r2.fn !== current) {
    current = r2.fn;
    changed = true;
    boundChanged = true;
  }

  let v3 = 0,
    w3 = 0;
  const reselected = boundChanged;
  if (reselected) {
    const r3 = selectArrayAccesses(current, budget - spent, undefined, false);
    if (r3 === undefined) return undefined;
    spent += r3.visited;
    v3 = r3.visited;
    const bodyChanged = r3.fn !== current;
    w3 = r3.rewritten + (bodyChanged ? 1 : 0);
    if (w3 > 0 && bodyChanged) {
      current = r3.fn;
      changed = true;
    }
  }

  const r4 = versionStringLoops(current, budget - spent);
  if (r4 === undefined) return undefined;
  spent += r4.visited;
  const v4 = r4.visited,
    w4 = r4.versioned;
  if (w4 > 0 && r4.fn !== current) {
    current = r4.fn;
    changed = true;
  }

  const r5 = layoutBlocks(current, budget - spent);
  if (r5 === undefined) return undefined;
  const v5 = r5.visited,
    w5 = r5.moved;
  if (w5 > 0 && r5.fn !== current) {
    current = r5.fn;
    changed = true;
  }

  return {
    fn: current,
    changed,
    flags: reselected ? finalLocalBatchReselectedFlag : 0,
    stageVisited: [v0, v1, v2, v3, v4, v5],
    stageRewritten: [w0, w1, w2, w3, w4, w5],
  };
}
export interface OptimizationOptions {
  /** Apply only the function-local cleanup pipeline. */
  readonly localOnly?: boolean;
  /** Experimental wider candidates (two rounds). Full self-build profiling
   * currently favors the smaller default candidates (up to three rounds). */
  readonly inlining?: "none" | "small" | "guarded";
  /** Functions that poll for Worker stop requests at their safepoints. Calls
   * inline only within one class, so runtime helpers never gain polls and
   * Worker application code never loses them. */
  readonly interruptible?: (fn: FunctionIR) => boolean;
  /** Rewrite indirect calls of closures known within their function into
   * direct calls (closed programs: no managed callback contracts observe
   * the call shapes or the function table). */
  readonly devirtualizeClosures?: boolean;
  /** No foreign code constructs or writes this module's records (no managed
   * surfaces or native services), except for layouts explicitly listed in
   * `openRecords`: closures read from closed record fields that only ever hold
   * one closure devirtualize, and unallocated closed records prune. */
  readonly closedRecords?: boolean;
  /** Record layout IDs that foreign or dynamically compiled code may construct
   * or mutate (for example, layouts published through a managed surface). When
   * `closedRecords` is set, only layouts outside this set are treated as closed
   * to this module. */
  readonly openRecords?: ReadonlySet<number>;
  /** Complete list of non-exported entry-point function IDs (such as the
   * module initializer and main/worker entrypoints) for closed-world analyses
   * that distinguish reachable functions from dead inlined helpers. When
   * omitted, every function in the module is treated as potentially live. */
  readonly entryFunctions?: readonly number[];
  /** Explicit contract that the module is the whole program: no foreign,
   * service or later-compiled (live) code creates function values or calls
   * into it, so every indirect call reaches only this module's address-taken
   * functions of its signature (see indirectCallTargets). Interprocedural
   * summaries then union those targets' effects instead of assuming an
   * indirect call may do anything. AOT executables only; live compilation
   * must leave it unset. */
  readonly closedCalls?: boolean;
  /** Diagnostics: pass events and remarks. Observation never changes the
   * optimized module. */
  readonly observer?: OptimizationObserver;
  /** Diagnostics (miscompile bisection): stop after this many reported
   * passes, keeping the module the last one produced. */
  readonly passLimit?: number;
  /** Optional AOT parallel executor for pure function-local passes. Invoked
   * only on unbounded (AOT) budgets without `passLimit`; serial execution
   * remains the default whenever omitted or when the executor declines. */
  readonly functionCohort?: FunctionCohortExecutor;
}
/** Reports a completed pass; true when the pass limit stops the pipeline. */
type PassRecorder = (
  statistics: PassStatistics,
  module: ModuleIR,
  budgetExhausted: boolean,
) => boolean;
/** Large graphs otherwise spend the entire budget on a module-wide phase whose
 * unfinished output is discarded. Prioritize independent scalar cleanup and
 * retain each completed function/pass checkpoint, without increasing the bound.
 * The per-function allowance leaves work for later functions after a large one. */
interface LocalCleanup {
  readonly module: ModuleIR;
  readonly visited: number;
  readonly rewritten: number;
  readonly skipped: number;
  readonly pending: Uint8Array;
}
function cleanupFunctionsPass(
  module: ModuleIR,
  budget: number,
  effects: Uint32Array | undefined,
  selected?: Uint8Array,
): LocalCleanup {
  const functions: FunctionIR[] = [],
    pending = new Uint8Array(module.functions.length);
  let visited = 0,
    rewritten = 0,
    skipped = 0,
    changed = false;
  for (const fn of module.functions) {
    if (fn === undefined) throw "optimizer cleanup function invariant";
    if (
      fn.import === true ||
      (selected !== undefined && selected[fn.id] !== 1)
    ) {
      functions.push(fn);
      continue;
    }
    // Bounded budgets share themselves across functions; AOT cleans every
    // function completely.
    const allowance = unbounded(budget)
      ? budget - visited
      : Math.min(50000, budget - visited);
    let current = fn,
      spent = 0;
    for (let phase = 0; phase < 4; phase++) {
      const remaining = allowance - spent;
      let next: FunctionIR | undefined,
        work = 0,
        changes = 0;
      if (phase === 0) {
        const result = forwardLocalLoads(current, remaining, effects);
        if (result !== undefined) {
          next = result.fn;
          work = result.visited;
          changes = result.forwarded;
        }
      } else {
        const result =
          phase === 1
            ? removeUnreadStores(current, remaining)
            : phase === 2
              ? removeDeadScalars(current, remaining)
              : compactSlots(current, remaining);
        if (result !== undefined) {
          next = result.fn;
          work = result.visited;
          changes = result.removed;
        }
      }
      if (next === undefined) {
        spent = allowance;
        skipped++;
        pending[fn.id] = 1;
        break;
      }
      current = next;
      spent += work;
      rewritten += changes;
    }
    visited += spent;
    if (current !== fn) changed = true;
    functions.push(current);
  }
  return {
    module: changed ? { ...module, functions } : module,
    visited,
    rewritten,
    skipped,
    pending,
  };
}
function cleanupFunctions(
  module: ModuleIR,
  budget: number,
  directCalls: boolean,
  passes: PassStatistics[],
  record: PassRecorder,
  remarks: RemarkSink | undefined,
): Optimization {
  // Reserve inlining work without increasing the total bound. Removing local
  // copies first exposes small helpers hidden by their unoptimized IR size.
  const reserve = directCalls ? Math.floor(budget / 4) : 0,
    effects = summarizeEffects(module, budget),
    first = cleanupFunctionsPass(module, budget - reserve, effects);
  if (
    record(
      {
        phase: "scalar",
        pass: "function-local-cleanup",
        visited: first.visited,
        rewritten: first.rewritten,
        skipped: first.skipped,
      },
      first.module,
      !directCalls && first.skipped > 0,
    ) ||
    !directCalls
  )
    return { module: first.module, passes, budgetExhausted: first.skipped > 0 };
  const inlining =
      reserve === 0
        ? undefined
        : inlineSmallFunctions(first.module, reserve, false, true, remarks),
    inlineVisited = inlining?.visited ?? reserve,
    inlined = inlining?.module ?? first.module;
  if (
    record(
      {
        phase: "scalar",
        pass: "inline-small-functions",
        visited: inlineVisited,
        rewritten: inlining?.inlined ?? 0,
      },
      inlined,
      false,
    )
  )
    return { module: inlined, passes, budgetExhausted: false };
  const selected = first.pending.slice();
  for (let id = 0; id < inlined.functions.length; id++)
    if (inlined.functions[id] !== first.module.functions[id]) selected[id] = 1;
  // These transforms only remove effects or inline the existing nonallocating
  // leaf bodies. The original effect summary remains a conservative upper bound.
  // Return unused reserve to incomplete functions and new inline expansions.
  const last = cleanupFunctionsPass(
    inlined,
    budget - first.visited - inlineVisited,
    effects,
    selected,
  );
  const budgetExhausted =
    last.skipped > 0 || inlining?.budgetExhausted === true;
  record(
    {
      phase: "scalar",
      pass: "function-local-cleanup",
      visited: last.visited,
      rewritten: last.rewritten,
      skipped: last.skipped,
    },
    last.module,
    budgetExhausted,
  );
  return { module: last.module, passes, budgetExhausted };
}
/** The current version of a module under optimization. Each completed pass
 * replaces `module`, so superseded versions become collectable as soon as no
 * caller retains them (unoptimized hosts keep a frame's dead locals alive
 * until it returns, so the pipeline keeps versions only here). */
export interface ModuleVersion {
  module: ModuleIR;
}
/** The passes of an in-place optimization (see optimizeModuleVersion). */
export interface OptimizationReport {
  readonly passes: readonly PassStatistics[];
  readonly budgetExhausted: boolean;
}
/** A function pass's result in the shape the module drivers accumulate. */
interface FunctionRewrite {
  readonly fn: FunctionIR;
  readonly visited: number;
  readonly rewritten: number;
  readonly refused: boolean;
  /** Conservative redos (PassStatistics.fallbacks). */
  readonly fallbacks?: number;
}
/** A module-wide pass's result in the shape the module drivers adopt. */
interface ModuleRewrite {
  readonly module: ModuleIR;
  readonly visited: number;
  readonly rewritten: number;
}
/** One pass over a module version. An exhausted pass leaves the version
 * unchanged and reports the work done before it ran out. */
interface PassStep {
  readonly visited: number;
  readonly rewritten: number;
  readonly skipped: number;
  readonly fallbacks?: number;
  readonly exhausted: boolean;
  /** The version's module was replaced. */
  readonly replaced: boolean;
}
/** Makes `module` the current version, marking the indices whose function
 * changed in `changes`. */
function adoptModule(
  version: ModuleVersion,
  module: ModuleIR,
  changes: number[] | undefined,
): boolean {
  const previous = version.module;
  if (module === previous) return false;
  if (changes !== undefined) markChangedFunctions(changes, previous, module);
  version.module = module;
  return true;
}
function markChangedFunctions(
  changes: number[],
  previous: ModuleIR,
  next: ModuleIR,
): void {
  for (let id = 0; id < next.functions.length; id++)
    if (next.functions[id] !== previous.functions[id]) changes[id] = 1;
}
/** Rewrites each function of the version (only those `selected`, when given)
 * with what remains of `budget`, then adopts the rewritten functions when
 * any rewrite changed something. */
function rewriteFunctions(
  version: ModuleVersion,
  budget: number,
  selected: Uint8Array | undefined,
  changes: number[] | undefined,
  rewrite: (fn: FunctionIR, budget: number) => FunctionRewrite | undefined,
): PassStep {
  const functions: FunctionIR[] = [];
  let visited = 0,
    rewritten = 0,
    refused = 0,
    fallbacks = 0;
  for (const fn of version.module.functions) {
    if (fn === undefined) throw "optimizer function invariant";
    if (selected !== undefined && selected[fn.id] !== 1) {
      functions.push(fn);
      continue;
    }
    const result = rewrite(fn, budget - visited);
    if (result === undefined)
      return {
        visited,
        rewritten: 0,
        skipped: refused,
        exhausted: true,
        replaced: false,
      };
    functions.push(result.fn);
    visited += result.visited;
    rewritten += result.rewritten;
    fallbacks += result.fallbacks ?? 0;
    if (result.refused) refused++;
  }
  const replaced =
    rewritten > 0 &&
    adoptModule(version, { ...version.module, functions }, changes);
  return {
    visited,
    rewritten,
    skipped: refused,
    fallbacks,
    exhausted: false,
    replaced,
  };
}
/** Runs a module-wide pass over the version and adopts its result. */
function rewriteModuleVersion(
  version: ModuleVersion,
  changes: number[] | undefined,
  rewrite: (module: ModuleIR) => ModuleRewrite | undefined,
): PassStep {
  const result = rewrite(version.module);
  if (result === undefined)
    return {
      visited: 0,
      rewritten: 0,
      skipped: 0,
      exhausted: true,
      replaced: false,
    };
  const replaced = adoptModule(version, result.module, changes);
  return {
    visited: result.visited,
    rewritten: result.rewritten,
    skipped: 0,
    exhausted: false,
    replaced,
  };
}
/** Runs closure devirtualization/specialization over the version, preserving
 * visible specialization-budget skip counts. */
function devirtualizeModuleVersion(
  version: ModuleVersion,
  changes: number[] | undefined,
  run: (module: ModuleIR) => ClosureDevirtualization | undefined,
): PassStep {
  const result = run(version.module);
  if (result === undefined)
    return {
      visited: 0,
      rewritten: 0,
      skipped: 0,
      exhausted: true,
      replaced: false,
    };
  const replaced = adoptModule(version, result.module, changes);
  return {
    visited: result.visited,
    rewritten: result.rewritten,
    skipped: result.skipped ?? 0,
    exhausted: false,
    replaced,
  };
}
/** Function-local cleanup of the selected functions (see cleanupFunctionsPass).
 * When an AOT `functionCohort` executor is provided on an unbounded budget,
 * dispatches the selected non-import bodies through the store-backed cohort;
 * any decline or failure restores intact input and replays the serial driver
 * with freshly computed transitive effects. */
function cleanupSelectedFunctions(
  version: ModuleVersion,
  budget: number,
  selected: Uint8Array,
  maxInstructions?: number,
  spent?: number,
  functionCohort?: FunctionCohortExecutor,
): PassStep {
  if (
    functionCohort !== undefined &&
    maxInstructions !== undefined &&
    spent !== undefined &&
    unbounded(maxInstructions) &&
    budget >= 1
  ) {
    const cohort = functionCohort({
      pass: "selected-local-cleanup",
      version,
      selected,
      maxInstructions,
      spent,
    });
    if (cohort !== undefined)
      return {
        visited: cohort.visited,
        rewritten: cohort.rewritten,
        skipped: cohort.skipped,
        exhausted: false,
        replaced: cohort.replaced,
      };
  }
  const result = cleanupFunctionsPass(
    version.module,
    budget,
    summarizeEffects(version.module, budget),
    selected,
  );
  const replaced = adoptModule(version, result.module, undefined);
  return {
    visited: result.visited,
    rewritten: result.rewritten,
    skipped: result.skipped,
    exhausted: false,
    replaced,
  };
}
/** SSA constant folding. Bounded (live) budgets cap it so one large function
 * cannot starve the established passes; AOT builds run it on every function. */
function foldModuleSSAConstants(
  version: ModuleVersion,
  maxInstructions: number,
  visited: number,
  selected?: Uint8Array,
  functionCohort?: FunctionCohortExecutor,
  reclaimAfterCommit?: boolean,
): PassStep {
  if (
    functionCohort !== undefined &&
    unbounded(maxInstructions) &&
    maxInstructions - visited >= 1
  ) {
    const cohort = functionCohort({
      pass: "ssa-constants",
      version,
      selected,
      ...(reclaimAfterCommit === true ? { reclaimAfterCommit: true } : {}),
      maxInstructions,
      spent: visited,
    });
    if (cohort !== undefined)
      return {
        visited: cohort.visited,
        rewritten: cohort.rewritten,
        skipped: cohort.skipped,
        exhausted: false,
        replaced: cohort.replaced,
      };
  }
  const ssaFunctions: FunctionIR[] = [],
    ssaLimit = unbounded(maxInstructions)
      ? maxInstructions
      : Math.max(1000000, Math.floor(maxInstructions / 20));
  let ssaVisited = 0,
    ssaSkipped = 0,
    ssaRewritten = 0;
  for (const fn of version.module.functions) {
    if (fn === undefined) throw "optimizer SSA function invariant";
    if (selected !== undefined && selected[fn.id] !== 1) {
      ssaFunctions.push(fn);
      continue;
    }
    // SSA is an optional expensive phase. Bound it independently so a large
    // candidate cannot consume the budgets of established scalar/inline passes.
    const remaining = maxInstructions - visited - ssaVisited;
    if (remaining < 1)
      return {
        visited: ssaVisited,
        rewritten: 0,
        skipped: ssaSkipped,
        exhausted: true,
        replaced: false,
      };
    if (ssaVisited >= ssaLimit) {
      ssaSkipped++;
      ssaFunctions.push(fn);
      ssaVisited++;
      continue;
    }
    const allowance = unbounded(maxInstructions)
      ? remaining
      : Math.min(100000, ssaLimit - ssaVisited);
    const result = foldSSAConstants(fn, Math.min(remaining, allowance));
    if (result === undefined) {
      if (remaining < allowance)
        return {
          visited: ssaVisited,
          rewritten: 0,
          skipped: ssaSkipped,
          exhausted: true,
          replaced: false,
        };
      ssaVisited += allowance;
      ssaSkipped++;
      ssaFunctions.push(fn);
      continue;
    }
    ssaFunctions.push(result.fn);
    ssaVisited += result.visited;
    ssaRewritten += result.rewritten;
  }
  const replaced =
    ssaRewritten > 0 &&
    adoptModule(
      version,
      { ...version.module, functions: ssaFunctions },
      undefined,
    );
  return {
    visited: ssaVisited,
    rewritten: ssaRewritten,
    skipped: ssaSkipped,
    exhausted: false,
    replaced,
  };
}
/** Post-IPO union field read reuse. AOT worker builds may execute this pass
 * through the bounded function-cohort executor, publishing `changes` strictly
 * from explicit kernel change flags rather than decoded pointer inequality. */
function reuseModuleUnionReads(
  version: ModuleVersion,
  maxInstructions: number,
  visited: number,
  changes: number[] | undefined,
  functionCohort?: FunctionCohortExecutor,
): PassStep {
  if (
    functionCohort !== undefined &&
    unbounded(maxInstructions) &&
    maxInstructions - visited >= 1
  ) {
    const cohort = functionCohort({
      pass: "reuse-union-reads",
      version,
      selected: undefined,
      maxInstructions,
      spent: visited,
    });
    if (cohort !== undefined) {
      if (cohort.exhausted)
        return {
          visited: cohort.visited,
          rewritten: 0,
          skipped: cohort.skipped,
          exhausted: true,
          replaced: false,
        };
      if (
        cohort.replaced &&
        changes !== undefined &&
        cohort.changedIds !== undefined
      )
        for (const id of cohort.changedIds)
          if (id !== undefined) changes[id] = 1;
      return {
        visited: cohort.visited,
        rewritten: cohort.rewritten,
        skipped: cohort.skipped,
        exhausted: false,
        replaced: cohort.replaced,
      };
    }
  }
  return rewriteFunctions(
    version,
    maxInstructions - visited,
    undefined,
    changes,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = reuseUnionReads(fn, budget);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.rewritten,
            refused: false,
          };
    },
  );
}
/** Size measures that choose between the full pipeline and local cleanup. */
function measureModule(module: ModuleIR): {
  readonly instructions: number;
  readonly blocks: number;
  readonly slots: number;
  readonly directCalls: boolean;
} {
  let instructions = 0,
    blocks = 0,
    slots = 0,
    directCalls = false;
  for (const fn of module.functions) {
    if (fn === undefined) throw "optimizer function invariant";
    slots += fn.slots.length;
    blocks += fn.blocks.length;
    for (const block of fn.blocks) {
      if (block === undefined) throw "optimizer block invariant";
      instructions += block.instructions.length;
      if (!directCalls)
        for (const op of block.instructions) {
          if (op === undefined) throw "optimizer instruction invariant";
          if (op.kind === "call") {
            directCalls = true;
            break;
          }
        }
    }
  }
  return { instructions, blocks, slots, directCalls };
}
/** The functions marked in `changes` among a module's `count`. */
function changedFunctions(
  changes: readonly number[],
  count: number,
): Uint8Array {
  const selected = new Uint8Array(count);
  for (let id = 0; id < count; id++) if (changes[id] === 1) selected[id] = 1;
  return selected;
}
function anyChanged(changes: readonly number[], count: number): boolean {
  for (let id = 0; id < count; id++) if (changes[id] === 1) return true;
  return false;
}
function mergeChangedFunctions(
  target: number[],
  source: readonly number[],
): void {
  for (let id = 0; id < source.length; id++)
    if (source[id] === 1) target[id] = 1;
}
function foldConstantsRewrite(
  fn: FunctionIR,
  budget: number,
): FunctionRewrite | undefined {
  const result = foldFunctionConstants(fn, budget);
  return result === undefined
    ? undefined
    : {
        fn: result.fn,
        visited: result.visited,
        rewritten: result.rewritten,
        refused: false,
      };
}
function forwardLoadsRewrite(
  fn: FunctionIR,
  budget: number,
  effects: Uint32Array | undefined,
): FunctionRewrite | undefined {
  const result = forwardLocalLoads(fn, budget, effects);
  return result === undefined
    ? undefined
    : {
        fn: result.fn,
        visited: result.visited,
        rewritten: result.forwarded,
        refused: false,
      };
}
function unreadStoresRewrite(
  fn: FunctionIR,
  budget: number,
): FunctionRewrite | undefined {
  const result = removeUnreadStores(fn, budget);
  return result === undefined
    ? undefined
    : {
        fn: result.fn,
        visited: result.visited,
        rewritten: result.removed,
        refused: false,
      };
}
function deadScalarsRewrite(
  fn: FunctionIR,
  budget: number,
): FunctionRewrite | undefined {
  // Environment reads through closure slots first, so closures only their
  // environments were read from become dead values here.
  const forwarded = forwardClosureEnvironments(fn, budget);
  if (forwarded === undefined) return undefined;
  const result = removeDeadScalars(forwarded.fn, budget - forwarded.visited);
  return result === undefined
    ? undefined
    : {
        fn: result.fn,
        visited: forwarded.visited + result.visited,
        rewritten: forwarded.rewritten + result.removed,
        refused: false,
      };
}
function coalesceRewrite(
  fn: FunctionIR,
  budget: number,
): FunctionRewrite | undefined {
  const result = coalesceOptionalDefaults(fn, budget);
  return result === undefined
    ? undefined
    : {
        fn: result.fn,
        visited: result.visited,
        rewritten: result.rewritten,
        refused: false,
      };
}
function controlFlowRewrite(
  fn: FunctionIR,
  budget: number,
): FunctionRewrite | undefined {
  const result = simplifyControlFlow(fn, budget);
  return result === undefined
    ? undefined
    : {
        fn: result.fn,
        visited: result.visited,
        rewritten: result.rewritten,
        refused: false,
      };
}
function recordReplacementRewrite(
  fn: FunctionIR,
  module: ModuleIR,
  budget: number,
  remarks: RemarkSink | undefined,
): FunctionRewrite | undefined {
  const result = scalarReplaceRecords(fn, module, budget, remarks);
  return result === undefined
    ? undefined
    : {
        fn: result.fn,
        visited: result.visited,
        rewritten: result.replaced,
        refused: false,
      };
}
/** Consume verified scalar IR; the publisher must verify transformed IR before
 * emission. Budget exhaustion discards the unfinished phase while retaining
 * completed phases. No input is mutated. */
export function optimizeModule(
  module: ModuleIR,
  maxInstructions: number = 20000000,
  options: OptimizationOptions = {},
): Optimization {
  const version: ModuleVersion = { module };
  const report = optimizeModuleVersion(version, maxInstructions, options);
  return {
    module: version.module,
    passes: report.passes,
    budgetExhausted: report.budgetExhausted,
  };
}
/** Optimizes `version.module` in place (see optimizeModule): each completed
 * pass replaces it, so a caller that keeps only the version lets superseded
 * versions, including the input, be collected during the pipeline. */
export function optimizeModuleVersion(
  version: ModuleVersion,
  maxInstructions: number = 20000000,
  options: OptimizationOptions = {},
): OptimizationReport {
  if (!Number.isSafeInteger(maxInstructions) || maxInstructions < 0)
    throw "INVALID_OPTIMIZATION_BUDGET";
  const observer = options.observer,
    observePass = observer === undefined ? undefined : observer.pass,
    sink = observer === undefined ? undefined : observer.remark,
    passLimit = options.passLimit,
    functionCohort =
      passLimit === undefined ? options.functionCohort : undefined,
    passes: PassStatistics[] = [];
  // A pass's remarks are delivered when it completes; an exhausted pass's
  // work (and so its remarks) is discarded.
  let pendingRemarks: OptimizationRemark[] = [];
  const remarks: RemarkSink | undefined =
    sink === undefined
      ? undefined
      : (remark: OptimizationRemark): void => {
          pendingRemarks.push(remark);
        };
  if (observer !== undefined) {
    const begin = observer.begin;
    if (begin !== undefined) begin(version.module);
  }
  if (passLimit !== undefined && passLimit <= 0)
    return { passes, budgetExhausted: false };
  function record(
    statistics: PassStatistics,
    after: ModuleIR,
    budgetExhausted: boolean,
  ): boolean {
    passes.push(statistics);
    if (sink !== undefined) {
      const delivered = pendingRemarks;
      pendingRemarks = [];
      if (!budgetExhausted)
        for (const remark of delivered) {
          if (remark === undefined) throw "optimizer remark invariant";
          sink(remark);
        }
    }
    if (observePass !== undefined)
      observePass({ statistics, module: after, budgetExhausted });
    return passLimit !== undefined && passes.length >= passLimit;
  }
  /** Records a completed pass of the current version; true stops. */
  function completed(
    pass: PassStatistics["pass"],
    step: PassStep,
    skipped: boolean,
  ): boolean {
    const statistics: PassStatistics = skipped
      ? {
          phase: "scalar",
          pass,
          visited: step.visited,
          rewritten: step.rewritten,
          skipped: step.skipped,
        }
      : {
          phase: "scalar",
          pass,
          visited: step.visited,
          rewritten: step.rewritten,
        };
    const fallbacks = step.fallbacks ?? 0;
    return record(
      fallbacks > 0 ? { ...statistics, fallbacks } : statistics,
      version.module,
      false,
    );
  }
  function stop(): OptimizationReport {
    return { passes, budgetExhausted: false };
  }
  /** Records the pass that ran out; the version keeps the last checkpoint. */
  function exhausted(
    pass: PassStatistics["pass"],
    visited: number,
  ): OptimizationReport {
    record(
      { phase: "scalar", pass, visited, rewritten: 0 },
      version.module,
      true,
    );
    return { passes, budgetExhausted: true };
  }
  if (options.localOnly === true) {
    const cleaned = cleanupFunctions(
      version.module,
      maxInstructions,
      false,
      passes,
      record,
      remarks,
    );
    version.module = cleaned.module;
    return { passes, budgetExhausted: cleaned.budgetExhausted };
  }
  const size = measureModule(version.module);
  // Preserve the initial all-or-nothing contract when even one scan cannot fit.
  // Otherwise reserve the budget for useful local work when the multi-phase
  // pipeline's estimated footprint already exceeds it.
  if (
    version.module.functions.length > 1 &&
    size.instructions <= maxInstructions &&
    size.instructions * 5 + size.slots * 2 + size.blocks > maxInstructions
  ) {
    const cleaned = cleanupFunctions(
      version.module,
      maxInstructions,
      size.directCalls,
      passes,
      record,
      remarks,
    );
    version.module = cleaned.module;
    return { passes, budgetExhausted: cleaned.budgetExhausted };
  }
  const folded = rewriteFunctions(
    version,
    maxInstructions,
    undefined,
    undefined,
    foldConstantsRewrite,
  );
  if (folded.exhausted) return exhausted("fold-constants", maxInstructions);
  if (completed("fold-constants", folded, false)) return stop();
  let visited = folded.visited;
  const ssa = foldModuleSSAConstants(
    version,
    maxInstructions,
    visited,
    undefined,
    functionCohort,
  );
  if (ssa.exhausted)
    return exhausted("ssa-constants", maxInstructions - visited);
  if (completed("ssa-constants", ssa, true)) return stop();
  visited += ssa.visited;
  const callEffects = summarizeEffects(
    version.module,
    maxInstructions - visited,
  );
  const forwarded = rewriteFunctions(
    version,
    maxInstructions - visited,
    undefined,
    undefined,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined =>
      forwardLoadsRewrite(fn, budget, callEffects),
  );
  if (forwarded.exhausted)
    return exhausted("forward-local-loads", maxInstructions - visited);
  if (completed("forward-local-loads", forwarded, false)) return stop();
  visited += forwarded.visited;
  const stores = rewriteFunctions(
    version,
    maxInstructions - visited,
    undefined,
    undefined,
    unreadStoresRewrite,
  );
  if (stores.exhausted)
    return exhausted("remove-unread-stores", maxInstructions - visited);
  if (completed("remove-unread-stores", stores, false)) return stop();
  const storeVisited = stores.visited;
  const dead = rewriteFunctions(
    version,
    maxInstructions - visited - storeVisited,
    undefined,
    undefined,
    deadScalarsRewrite,
  );
  if (dead.exhausted)
    return exhausted(
      "remove-dead-scalars",
      maxInstructions - visited - storeVisited,
    );
  if (completed("remove-dead-scalars", dead, false)) return stop();
  // Local forwarding and store removal leave each lowered `x ?? constant`
  // in its canonical diamond; fuse it so later passes see merged blocks.
  // Later budgets subtract deadVisited, which includes this pass.
  const coalesced = rewriteFunctions(
    version,
    maxInstructions - visited - storeVisited - dead.visited,
    undefined,
    undefined,
    coalesceRewrite,
  );
  if (coalesced.exhausted)
    return exhausted(
      "coalesce-defaults",
      maxInstructions -
        visited -
        storeVisited -
        dead.visited -
        coalesced.visited,
    );
  if (completed("coalesce-defaults", coalesced, false)) return stop();
  const deadVisited = dead.visited + coalesced.visited;
  const records = rewriteFunctions(
    version,
    maxInstructions - visited - storeVisited - deadVisited,
    undefined,
    undefined,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined =>
      recordReplacementRewrite(fn, version.module, budget, remarks),
  );
  if (records.exhausted)
    return exhausted(
      "scalar-replace-records",
      maxInstructions - visited - storeVisited - deadVisited,
    );
  if (completed("scalar-replace-records", records, false)) return stop();
  let recordVisited = records.visited;
  // Functions devirtualization and inlining change; their cleanup below
  // visits only those.
  const inlineChanges: number[] = [];
  let inlinedAny = false;
  // Indirect calls of closures created in the same function become direct
  // calls (environment passed explicitly), so the inliner sees callbacks.
  // Inlining a closure factory exposes its closure in the caller, so this
  // runs again after every inlining round that inlined something.
  // Returns false when the pass stopped (exhausted or the pass limit).
  let devirtualizeResult: OptimizationReport | undefined,
    inlineVisited = 0;
  function devirtualize(): boolean {
    if (options.devirtualizeClosures !== true) return true;
    const devirtualizeBudget =
      maxInstructions -
      visited -
      storeVisited -
      deadVisited -
      recordVisited -
      inlineVisited;
    const devirtualized = devirtualizeModuleVersion(
      version,
      inlineChanges,
      (module: ModuleIR): ClosureDevirtualization | undefined =>
        devirtualizeClosureCalls(
          module,
          devirtualizeBudget,
          options.closedRecords === true,
          remarks,
          options.openRecords,
          options.closedCalls === true,
        ),
    );
    if (devirtualized.exhausted) {
      devirtualizeResult = exhausted(
        "devirtualize-closures",
        devirtualizeBudget,
      );
      return false;
    }
    if (
      completed(
        "devirtualize-closures",
        devirtualized,
        devirtualized.skipped > 0,
      )
    ) {
      devirtualizeResult = stop();
      return false;
    }
    recordVisited += devirtualized.visited;
    if (devirtualized.replaced) inlinedAny = true;
    return true;
  }
  if (!devirtualize()) return devirtualizeResult ?? stop();
  // Hoist dense NumberList header checks and bounds out of read-only counted
  // loops before inlining expands `readNumberList` into multi-block branches.
  const numberLoopBudget =
    maxInstructions -
    visited -
    storeVisited -
    deadVisited -
    recordVisited -
    inlineVisited;
  const numberLoops = rewriteModuleVersion(
    version,
    inlineChanges,
    (module: ModuleIR): ModuleRewrite | undefined =>
      hoistNumberListLoops(
        module,
        numberLoopBudget,
        options.closedCalls === true,
      ),
  );
  if (numberLoops.exhausted)
    return exhausted("hoist-number-list-loops", numberLoopBudget);
  if (completed("hoist-number-list-loops", numberLoops, false)) return stop();
  recordVisited += numberLoops.visited;
  if (numberLoops.replaced) inlinedAny = true;
  const guardedInlining = options.inlining === "guarded";
  // Inlining considers leaf callees only, so a wrapper becomes eligible once
  // its own callees were inlined: repeat while rounds make progress.
  const inlineRounds =
    options.inlining === "none" ? 0 : guardedInlining ? 2 : 4;
  for (let round = 0; round < inlineRounds; round++) {
    const remaining =
      maxInstructions -
      visited -
      storeVisited -
      deadVisited -
      recordVisited -
      inlineVisited;
    const inlined = rewriteModuleVersion(
      version,
      inlineChanges,
      (module: ModuleIR): ModuleRewrite | undefined => {
        const result = inlineSmallFunctions(
          module,
          remaining,
          guardedInlining,
          false,
          remarks,
          options.interruptible,
        );
        return result === undefined
          ? undefined
          : {
              module: result.module,
              visited: result.visited,
              rewritten: result.inlined,
            };
      },
    );
    if (inlined.exhausted)
      return exhausted("inline-small-functions", remaining);
    if (inlined.replaced) inlinedAny = true;
    if (completed("inline-small-functions", inlined, false)) return stop();
    inlineVisited += inlined.visited;
    if (inlined.rewritten === 0) break;
    if (!devirtualize()) return devirtualizeResult ?? stop();
  }
  if (inlinedAny) {
    const changed = changedFunctions(
      inlineChanges,
      version.module.functions.length,
    );
    let spent =
      visited + storeVisited + deadVisited + recordVisited + inlineVisited;
    for (let phase = 0; phase < 6; phase++) {
      const pass: PassStatistics["pass"] =
        phase === 0
          ? "fold-constants"
          : phase === 1
            ? "simplify-control-flow"
            : phase === 2
              ? "forward-local-loads"
              : phase === 3
                ? "propagate-slot-copies"
                : phase === 4
                  ? "remove-unread-stores"
                  : "remove-dead-scalars";
      const copyLayoutsEarly =
        phase === 3 ? stableDescriptors(version.module) : false;
      const cleaned = rewriteFunctions(
        version,
        maxInstructions - spent,
        changed,
        undefined,
        phase === 0
          ? foldConstantsRewrite
          : phase === 1
            ? controlFlowRewrite
            : phase === 2
              ? (fn: FunctionIR, budget: number): FunctionRewrite | undefined =>
                  forwardLoadsRewrite(fn, budget, undefined)
              : phase === 3
                ? (
                    fn: FunctionIR,
                    budget: number,
                  ): FunctionRewrite | undefined => {
                    const result = propagateSlotCopies(
                      fn,
                      budget,
                      copyLayoutsEarly,
                    );
                    return result === undefined
                      ? undefined
                      : {
                          fn: result.fn,
                          visited: result.visited,
                          rewritten: result.rewritten,
                          refused: result.refused,
                        };
                  }
                : phase === 4
                  ? unreadStoresRewrite
                  : deadScalarsRewrite,
      );
      if (cleaned.exhausted) return exhausted(pass, maxInstructions - spent);
      if (completed(pass, cleaned, phase === 3)) return stop();
      spent += cleaned.visited;
    }
    // Post-cleanup copy/dead-code removal exposes newly dead closure-environment
    // lookups (such as private-method reads from a class constructor's state
    // after the method inlined without an environment). Run one closed-world
    // pass to drop those dead reads before SROA and LICM.
    if (
      options.devirtualizeClosures === true &&
      options.closedRecords === true
    ) {
      const postDevirtChanges: number[] = [];
      const postDevirtBudget = maxInstructions - spent;
      const postDevirt = devirtualizeModuleVersion(
        version,
        postDevirtChanges,
        (module: ModuleIR): ClosureDevirtualization | undefined =>
          devirtualizeClosureCalls(
            module,
            postDevirtBudget,
            true,
            remarks,
            options.openRecords,
            options.closedCalls === true,
          ),
      );
      if (postDevirt.exhausted)
        return exhausted("devirtualize-closures", postDevirtBudget);
      if (
        completed("devirtualize-closures", postDevirt, postDevirt.skipped > 0)
      )
        return stop();
      spent += postDevirt.visited;
      if (postDevirt.rewritten > 0) {
        mergeChangedFunctions(inlineChanges, postDevirtChanges);
        const postTargets = changedFunctions(
          postDevirtChanges,
          version.module.functions.length,
        );
        for (let p = 0; p < 3; p++) {
          const pass: PassStatistics["pass"] =
            p === 0
              ? "simplify-control-flow"
              : p === 1
                ? "remove-unread-stores"
                : "remove-dead-scalars";
          const res = rewriteFunctions(
            version,
            maxInstructions - spent,
            postTargets,
            undefined,
            p === 0
              ? controlFlowRewrite
              : p === 1
                ? unreadStoresRewrite
                : deadScalarsRewrite,
          );
          if (res.exhausted) return exhausted(pass, maxInstructions - spent);
          if (completed(pass, res, false)) return stop();
          spent += res.visited;
        }
      }
    }
    // Inlining exposes callee allocations to their callers: replace the
    // records that no longer escape, then clean up the scalar copies.
    spent = 0;
    for (const pass of passes) {
      if (pass === undefined) throw "optimizer pass invariant";
      spent += pass.visited;
    }
    // Replacement resolves record guards to constant branches: fold them,
    // merge the straight-line blocks, propagate constants and copies across
    // inlined parameters and replaced fields, then forward and clean up.
    // Repeat once on the functions where scalar replacement succeeded so
    // nested allocations (such as a closure cell held inside a replaced
    // environment) scalarize without re-running cleanup on unchanged functions.
    let roundTargets: Uint8Array | undefined = changed;
    for (let recordRound = 0; recordRound < 2; recordRound++) {
      let recordsReplaced = 0;
      const replacedChanges: number[] = [];
      let phaseTargets: Uint8Array | undefined = roundTargets;
      for (let phase = 0; phase < 8; phase++) {
        const pass: PassStatistics["pass"] =
          phase === 0
            ? "scalar-replace-records"
            : phase === 1
              ? "simplify-control-flow"
              : phase === 2
                ? "ssa-constants"
                : phase === 3
                  ? "coalesce-defaults"
                  : phase === 4
                    ? "forward-local-loads"
                    : phase === 5
                      ? "propagate-slot-copies"
                      : phase === 6
                        ? "remove-unread-stores"
                        : "remove-dead-scalars";
        if (phase === 2) {
          const ssaAfter = foldModuleSSAConstants(
            version,
            maxInstructions,
            spent,
            phaseTargets,
            functionCohort,
            recordRound === 0,
          );
          if (ssaAfter.exhausted)
            return exhausted("ssa-constants", maxInstructions - spent);
          if (completed("ssa-constants", ssaAfter, true)) return stop();
          spent += ssaAfter.visited;
          continue;
        }
        const copyLayoutsPost =
          phase === 5 ? stableDescriptors(version.module) : false;
        const cleaned = rewriteFunctions(
          version,
          maxInstructions - spent,
          phaseTargets,
          phase === 0 ? replacedChanges : undefined,
          phase === 0
            ? (fn: FunctionIR, budget: number): FunctionRewrite | undefined =>
                recordReplacementRewrite(fn, version.module, budget, remarks)
            : phase === 1
              ? controlFlowRewrite
              : phase === 3
                ? coalesceRewrite
                : phase === 4
                  ? (
                      fn: FunctionIR,
                      budget: number,
                    ): FunctionRewrite | undefined =>
                      forwardLoadsRewrite(fn, budget, undefined)
                  : phase === 5
                    ? (
                        fn: FunctionIR,
                        budget: number,
                      ): FunctionRewrite | undefined => {
                        const result = propagateSlotCopies(
                          fn,
                          budget,
                          copyLayoutsPost,
                        );
                        return result === undefined
                          ? undefined
                          : {
                              fn: result.fn,
                              visited: result.visited,
                              rewritten: result.rewritten,
                              refused: result.refused,
                            };
                      }
                    : phase === 6
                      ? unreadStoresRewrite
                      : deadScalarsRewrite,
        );
        if (cleaned.exhausted) return exhausted(pass, maxInstructions - spent);
        if (completed(pass, cleaned, phase === 5)) return stop();
        spent += cleaned.visited;
        if (phase === 0) {
          recordsReplaced = cleaned.rewritten;
          if (recordRound > 0) {
            if (recordsReplaced === 0) break;
            phaseTargets = changedFunctions(
              replacedChanges,
              version.module.functions.length,
            );
          }
        }
      }
      if (recordsReplaced === 0) break;
      roundTargets = changedFunctions(
        replacedChanges,
        version.module.functions.length,
      );
    }
  }
  let used = 0;
  for (const pass of passes) {
    if (pass === undefined) throw "optimizer pass invariant";
    used += pass.visited;
  }
  // Functions record-read lowering, hoisting and access selection change
  // (from here to the sweep below); the sweep cleans up only those.
  const sweepChanges: number[] = [];
  if (options.closedRecords === true) {
    const pruneBudget = maxInstructions - used;
    const pruned = rewriteModuleVersion(
      version,
      sweepChanges,
      (module: ModuleIR): ModuleRewrite | undefined =>
        pruneUnallocatedRecords(
          module,
          pruneBudget,
          remarks,
          options.openRecords,
        ),
    );
    if (pruned.exhausted)
      return exhausted("prune-unallocated-records", pruneBudget);
    used += pruned.visited;
    if (completed("prune-unallocated-records", pruned, false)) return stop();
    const postPruneChanges: number[] = [];
    let threadedAfterPruneRewritten = 0,
      postPruneDevirtRewritten = 0;
    if (pruned.rewritten > 0) {
      mergeChangedFunctions(postPruneChanges, sweepChanges);
      // Pruning dead `record-has` branches leaves constant slot-carried
      // booleans (e.g. class method override guards): thread them now so
      // loop-carried record scalarization sees the dead slow paths gone.
      const prunedFunctions = changedFunctions(
        sweepChanges,
        version.module.functions.length,
      );
      const threadedAfterPrune = rewriteFunctions(
        version,
        maxInstructions - used,
        prunedFunctions,
        sweepChanges,
        (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
          const result = threadBranches(fn, budget, remarks);
          return result === undefined
            ? undefined
            : {
                fn: result.fn,
                visited: result.visited,
                rewritten: result.rewritten,
                refused: false,
              };
        },
      );
      if (threadedAfterPrune.exhausted)
        return exhausted("thread-branches", maxInstructions - used);
      used += threadedAfterPrune.visited;
      if (completed("thread-branches", threadedAfterPrune, false))
        return stop();
      threadedAfterPruneRewritten = threadedAfterPrune.rewritten;
      if (threadedAfterPrune.rewritten > 0) {
        const foldedAfterPrune = rewriteFunctions(
          version,
          maxInstructions - used,
          prunedFunctions,
          sweepChanges,
          foldConstantsRewrite,
        );
        if (foldedAfterPrune.exhausted)
          return exhausted("fold-constants", maxInstructions - used);
        used += foldedAfterPrune.visited;
        if (completed("fold-constants", foldedAfterPrune, false)) return stop();
        const cfgAfterPrune = rewriteFunctions(
          version,
          maxInstructions - used,
          prunedFunctions,
          sweepChanges,
          controlFlowRewrite,
        );
        if (cfgAfterPrune.exhausted)
          return exhausted("simplify-control-flow", maxInstructions - used);
        used += cfgAfterPrune.visited;
        if (completed("simplify-control-flow", cfgAfterPrune, false))
          return stop();
        // Propagate slot constants exposed by dead override pruning (such as
        // a method-lookup dispatch tag that became constant 0) and drop the
        // dead fallback call-indirect branch before SROA and LICM run.
        const ssaAfterPrune = foldModuleSSAConstants(
          version,
          maxInstructions,
          used,
          prunedFunctions,
          functionCohort,
        );
        if (ssaAfterPrune.exhausted)
          return exhausted("ssa-constants", maxInstructions - used);
        used += ssaAfterPrune.visited;
        if (completed("ssa-constants", ssaAfterPrune, true)) return stop();
        if (ssaAfterPrune.rewritten > 0) {
          const cfgAfterSsa = rewriteFunctions(
            version,
            maxInstructions - used,
            prunedFunctions,
            sweepChanges,
            controlFlowRewrite,
          );
          if (cfgAfterSsa.exhausted)
            return exhausted("simplify-control-flow", maxInstructions - used);
          used += cfgAfterSsa.visited;
          if (completed("simplify-control-flow", cfgAfterSsa, false))
            return stop();
        }
      }
      // Pruning dead own-override shadow branches can leave a method-callee
      // slot with a single inherited closure target. Re-run closed-world
      // devirtualization before dropping dead prototype/method reads and
      // re-running inlining.
      const postPruneDevirtChanges: number[] = [];
      if (options.devirtualizeClosures === true) {
        const postPruneDevirtBudget = maxInstructions - used;
        const devirtAfterPrune = devirtualizeModuleVersion(
          version,
          postPruneDevirtChanges,
          (module: ModuleIR): ClosureDevirtualization | undefined =>
            devirtualizeClosureCalls(
              module,
              postPruneDevirtBudget,
              true,
              remarks,
              options.openRecords,
              options.closedCalls === true,
            ),
        );
        if (devirtAfterPrune.exhausted)
          return exhausted("devirtualize-closures", postPruneDevirtBudget);
        used += devirtAfterPrune.visited;
        if (
          completed(
            "devirtualize-closures",
            devirtAfterPrune,
            devirtAfterPrune.skipped > 0,
          )
        )
          return stop();
        postPruneDevirtRewritten = devirtAfterPrune.rewritten;
        if (devirtAfterPrune.rewritten > 0) {
          mergeChangedFunctions(sweepChanges, postPruneDevirtChanges);
          mergeChangedFunctions(postPruneChanges, postPruneDevirtChanges);
        }
      }
    }
    // Drop dead prototype-link and method-field reads whose results are unused
    // once closed-record field facts prove the target layout (keeping the
    // instance-descriptor guards that select each hierarchy arm).
    const deadReadChanges: number[] = [];
    const deadReadBudget = maxInstructions - used;
    const deadReads = rewriteModuleVersion(
      version,
      deadReadChanges,
      (module: ModuleIR): ModuleRewrite | undefined =>
        pruneDeadRecordReads(
          module,
          deadReadBudget,
          remarks,
          options.openRecords,
          options.entryFunctions,
        ),
    );
    if (deadReads.exhausted)
      return exhausted("prune-unallocated-records", deadReadBudget);
    used += deadReads.visited;
    if (completed("prune-unallocated-records", deadReads, false)) return stop();
    if (deadReads.rewritten > 0) {
      mergeChangedFunctions(sweepChanges, deadReadChanges);
      mergeChangedFunctions(postPruneChanges, deadReadChanges);
      const deadReadTargets = changedFunctions(
        deadReadChanges,
        version.module.functions.length,
      );
      for (let p = 0; p < 2; p++) {
        const pass: PassStatistics["pass"] =
          p === 0 ? "remove-unread-stores" : "remove-dead-scalars";
        const cleaned = rewriteFunctions(
          version,
          maxInstructions - used,
          deadReadTargets,
          sweepChanges,
          p === 0 ? unreadStoresRewrite : deadScalarsRewrite,
        );
        if (cleaned.exhausted) return exhausted(pass, maxInstructions - used);
        used += cleaned.visited;
        if (completed(pass, cleaned, false)) return stop();
      }
    }
    // Re-run one inline round on the functions changed by pruning, post-prune
    // devirtualization, or dead-read removal (plus direct callers of any
    // shrunken callee) so newly compact direct twins inline cleanly.
    const postPruneInlineChanges: number[] = [];
    let postPruneInlineRewritten = 0;
    if (
      options.inlining !== "none" &&
      (pruned.rewritten > 0 ||
        postPruneDevirtRewritten > 0 ||
        deadReads.rewritten > 0)
    ) {
      const fnCountNow = version.module.functions.length;
      const inlineTargets = changedFunctions(postPruneChanges, fnCountNow);
      for (const fn of version.module.functions) {
        if (fn === undefined || inlineTargets[fn.id] === 1) continue;
        let callsChanged = false;
        for (const block of fn.blocks) {
          if (block === undefined) continue;
          for (const op of block.instructions) {
            if (
              op !== undefined &&
              op.kind === "call" &&
              postPruneChanges[op.target] === 1
            ) {
              callsChanged = true;
              break;
            }
          }
          if (callsChanged) break;
        }
        if (callsChanged) inlineTargets[fn.id] = 1;
      }
      const inlineBudget = maxInstructions - used;
      const inlineAfterPrune = rewriteModuleVersion(
        version,
        postPruneInlineChanges,
        (module: ModuleIR): ModuleRewrite | undefined => {
          const result = inlineSmallFunctions(
            module,
            inlineBudget,
            guardedInlining,
            false,
            remarks,
            options.interruptible,
            inlineTargets,
          );
          return result === undefined
            ? undefined
            : {
                module: result.module,
                visited: result.visited,
                rewritten: result.inlined,
              };
        },
      );
      if (inlineAfterPrune.exhausted)
        return exhausted("inline-small-functions", inlineBudget);
      used += inlineAfterPrune.visited;
      if (completed("inline-small-functions", inlineAfterPrune, false))
        return stop();
      postPruneInlineRewritten = inlineAfterPrune.rewritten;
      if (inlineAfterPrune.rewritten > 0) {
        mergeChangedFunctions(sweepChanges, postPruneInlineChanges);
        mergeChangedFunctions(postPruneChanges, postPruneInlineChanges);
      }
    }
    if (postPruneDevirtRewritten > 0 || postPruneInlineRewritten > 0) {
      const postPruneCleanTargets = changedFunctions(
        postPruneChanges,
        version.module.functions.length,
      );
      for (let phase = 0; phase < 6; phase++) {
        const pass: PassStatistics["pass"] =
          phase === 0
            ? "fold-constants"
            : phase === 1
              ? "simplify-control-flow"
              : phase === 2
                ? "forward-local-loads"
                : phase === 3
                  ? "propagate-slot-copies"
                  : phase === 4
                    ? "remove-unread-stores"
                    : "remove-dead-scalars";
        const copyLayoutsDevirt =
          phase === 3 ? stableDescriptors(version.module) : false;
        const cleaned = rewriteFunctions(
          version,
          maxInstructions - used,
          postPruneCleanTargets,
          sweepChanges,
          phase === 0
            ? foldConstantsRewrite
            : phase === 1
              ? controlFlowRewrite
              : phase === 2
                ? (
                    fn: FunctionIR,
                    budget: number,
                  ): FunctionRewrite | undefined =>
                    forwardLoadsRewrite(fn, budget, undefined)
                : phase === 3
                  ? (
                      fn: FunctionIR,
                      budget: number,
                    ): FunctionRewrite | undefined => {
                      const result = propagateSlotCopies(
                        fn,
                        budget,
                        copyLayoutsDevirt,
                      );
                      return result === undefined
                        ? undefined
                        : {
                            fn: result.fn,
                            visited: result.visited,
                            rewritten: result.rewritten,
                            refused: result.refused,
                          };
                    }
                  : phase === 4
                    ? unreadStoresRewrite
                    : deadScalarsRewrite,
        );
        if (cleaned.exhausted) return exhausted(pass, maxInstructions - used);
        used += cleaned.visited;
        if (completed(pass, cleaned, phase === 3)) return stop();
      }
      const inlineRecords = version.module.records;
      if (
        postPruneInlineRewritten > 0 &&
        inlineRecords !== undefined &&
        inlineRecords.length > 0
      ) {
        const guardThreaded = rewriteFunctions(
          version,
          maxInstructions - used,
          postPruneCleanTargets,
          sweepChanges,
          (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
            const result = threadRecordGuardsInFunction(
              fn,
              inlineRecords,
              budget,
            );
            return result === undefined
              ? undefined
              : {
                  fn: result.fn,
                  visited: result.visited,
                  rewritten: result.rewritten,
                  refused: false,
                };
          },
        );
        if (guardThreaded.exhausted)
          return exhausted("thread-branches", maxInstructions - used);
        used += guardThreaded.visited;
        if (completed("thread-branches", guardThreaded, false)) return stop();
      }
    }
    if (
      threadedAfterPruneRewritten > 0 ||
      postPruneDevirtRewritten > 0 ||
      deadReads.rewritten > 0 ||
      postPruneInlineRewritten > 0
    ) {
      const sroaInputTargets = changedFunctions(
        sweepChanges,
        version.module.functions.length,
      );
      // Pruning dead own-property-override branches often removes the only
      // escaping uses of local class instances (`new C(...)` whose method
      // dispatch fell back to a dead override call). Re-run scalar record
      // replacement on the pruned functions so those instances scalarize.
      const prunedRecordChanges: number[] = [];
      const sroaAfterPrune = rewriteFunctions(
        version,
        maxInstructions - used,
        sroaInputTargets,
        prunedRecordChanges,
        (fn: FunctionIR, budget: number): FunctionRewrite | undefined =>
          recordReplacementRewrite(fn, version.module, budget, remarks),
      );
      if (sroaAfterPrune.exhausted)
        return exhausted("scalar-replace-records", maxInstructions - used);
      used += sroaAfterPrune.visited;
      if (completed("scalar-replace-records", sroaAfterPrune, false))
        return stop();
      if (sroaAfterPrune.rewritten > 0) {
        mergeChangedFunctions(sweepChanges, prunedRecordChanges);
        const sroaTargets = changedFunctions(
          prunedRecordChanges,
          version.module.functions.length,
        );
        for (let phase = 0; phase < 6; phase++) {
          const pass: PassStatistics["pass"] =
            phase === 0
              ? "fold-constants"
              : phase === 1
                ? "simplify-control-flow"
                : phase === 2
                  ? "forward-local-loads"
                  : phase === 3
                    ? "propagate-slot-copies"
                    : phase === 4
                      ? "remove-unread-stores"
                      : "remove-dead-scalars";
          const copyLayoutsPruned =
            phase === 3 ? stableDescriptors(version.module) : false;
          const cleaned = rewriteFunctions(
            version,
            maxInstructions - used,
            sroaTargets,
            sweepChanges,
            phase === 0
              ? foldConstantsRewrite
              : phase === 1
                ? controlFlowRewrite
                : phase === 2
                  ? (
                      fn: FunctionIR,
                      budget: number,
                    ): FunctionRewrite | undefined =>
                      forwardLoadsRewrite(fn, budget, undefined)
                  : phase === 3
                    ? (
                        fn: FunctionIR,
                        budget: number,
                      ): FunctionRewrite | undefined => {
                        const result = propagateSlotCopies(
                          fn,
                          budget,
                          copyLayoutsPruned,
                        );
                        return result === undefined
                          ? undefined
                          : {
                              fn: result.fn,
                              visited: result.visited,
                              rewritten: result.rewritten,
                              refused: result.refused,
                            };
                      }
                    : phase === 4
                      ? unreadStoresRewrite
                      : deadScalarsRewrite,
          );
          if (cleaned.exhausted) return exhausted(pass, maxInstructions - used);
          used += cleaned.visited;
          if (completed(pass, cleaned, phase === 3)) return stop();
        }
      }
    }
  }
  // Loop-carried fixed records that do not escape inside the loop become
  // scalar field slots with conditional exit materialization.
  const loopRecordStable = stableDescriptors(version.module);
  const loopRecords = rewriteFunctions(
    version,
    maxInstructions - used,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = scalarizeLoopRecords(
        fn,
        version.module,
        budget,
        remarks,
        loopRecordStable,
      );
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.scalarized,
            refused: false,
          };
    },
  );
  if (loopRecords.exhausted)
    return exhausted("scalarize-loop-records", maxInstructions - used);
  used += loopRecords.visited;
  if (completed("scalarize-loop-records", loopRecords, false)) return stop();
  // Loops over general values run a copy whose numbers are unboxed, leaving
  // it where a value is not a number. Before record reads are proven: the
  // original loop is then entered along the copy's exits.
  const loopSpecializations: number[] = [];
  const specializedLoops = rewriteFunctions(
    version,
    maxInstructions - used,
    undefined,
    loopSpecializations,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = specializeGeneralLoops(fn, budget, remarks);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.specialized,
            refused: false,
          };
    },
  );
  if (specializedLoops.exhausted)
    return exhausted("specialize-general-loops", maxInstructions - used);
  used += specializedLoops.visited;
  if (completed("specialize-general-loops", specializedLoops, false))
    return stop();
  if (specializedLoops.rewritten > 0) {
    mergeChangedFunctions(sweepChanges, loopSpecializations);
    const specializedTargets = changedFunctions(
      loopSpecializations,
      version.module.functions.length,
    );
    const specializedLayouts = stableDescriptors(version.module);
    for (let phase = 0; phase < 6; phase++) {
      const pass: PassStatistics["pass"] =
        phase === 0
          ? "fold-constants"
          : phase === 1
            ? "simplify-control-flow"
            : phase === 2
              ? "forward-local-loads"
              : phase === 3
                ? "propagate-slot-copies"
                : phase === 4
                  ? "remove-unread-stores"
                  : "remove-dead-scalars";
      const cleaned = rewriteFunctions(
        version,
        maxInstructions - used,
        specializedTargets,
        sweepChanges,
        phase === 0
          ? foldConstantsRewrite
          : phase === 1
            ? controlFlowRewrite
            : phase === 2
              ? (fn: FunctionIR, budget: number): FunctionRewrite | undefined =>
                  forwardLoadsRewrite(fn, budget, undefined)
              : phase === 3
                ? (
                    fn: FunctionIR,
                    budget: number,
                  ): FunctionRewrite | undefined => {
                    const result = propagateSlotCopies(
                      fn,
                      budget,
                      specializedLayouts,
                    );
                    return result === undefined
                      ? undefined
                      : {
                          fn: result.fn,
                          visited: result.visited,
                          rewritten: result.rewritten,
                          refused: result.refused,
                        };
                  }
                : phase === 4
                  ? unreadStoresRewrite
                  : deadScalarsRewrite,
      );
      if (cleaned.exhausted) return exhausted(pass, maxInstructions - used);
      used += cleaned.visited;
      if (completed(pass, cleaned, phase === 3)) return stop();
    }
  }
  // Repeated reads of one field of an unchanged object reuse the first.
  const reused = reuseModuleUnionReads(
    version,
    maxInstructions,
    used,
    sweepChanges,
    functionCohort,
  );
  if (reused.exhausted)
    return exhausted("reuse-union-reads", maxInstructions - used);
  used += reused.visited;
  if (completed("reuse-union-reads", reused, false)) return stop();
  // Cells already accessed through an unchanged object slot (or initialized
  // straight-line before any escape on every allocation) are initialized.
  const moduleInit = alwaysInitializedCells(
    version.module,
    maxInstructions - used,
  );
  if (moduleInit === undefined)
    return exhausted("prove-cell-states", maxInstructions - used);
  used += moduleInit.visited;
  const alwaysInit = moduleInit.cells.size > 0 ? moduleInit.cells : undefined;
  const proven = rewriteFunctions(
    version,
    maxInstructions - used,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = proveCellStates(
        fn,
        version.module.records,
        budget,
        alwaysInit,
      );
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.rewritten,
            refused: false,
          };
    },
  );
  if (proven.exhausted)
    return exhausted("prove-cell-states", maxInstructions - used);
  used += proven.visited;
  if (completed("prove-cell-states", proven, false)) return stop();
  // Captured variables accessed in loops live in slots there.
  const promotionBudget = maxInstructions - used;
  const promoted = rewriteModuleVersion(
    version,
    sweepChanges,
    (module: ModuleIR): ModuleRewrite | undefined => {
      const result = promoteLoopCells(
        module,
        promotionBudget,
        remarks,
        options.closedCalls === true,
      );
      return result === undefined
        ? undefined
        : {
            module: result.module,
            visited: result.visited,
            rewritten: result.promoted,
          };
    },
  );
  if (promoted.exhausted)
    return exhausted("promote-loop-cells", promotionBudget);
  if (completed("promote-loop-cells", promoted, false)) return stop();
  used += promoted.visited;
  // Element copy loops over dense reference lists (slice) get a bulk
  // vector copy fast path.
  const bulkBudget = maxInstructions - used;
  const bulk = rewriteModuleVersion(
    version,
    sweepChanges,
    (module: ModuleIR): ModuleRewrite | undefined =>
      bulkListCopies(module, bulkBudget),
  );
  if (bulk.exhausted) return exhausted("bulk-list-copies", bulkBudget);
  if (completed("bulk-list-copies", bulk, false)) return stop();
  used += bulk.visited;
  // Chains of string tests against literals dispatch on the length first
  // (before record reads are lowered: the dispatch joins paths that read
  // proofs follow).
  const dispatched = rewriteFunctions(
    version,
    maxInstructions - used,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = dispatchStringChains(fn, budget, remarks);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.rewritten,
            refused: false,
          };
    },
  );
  if (dispatched.exhausted)
    return exhausted("dispatch-string-chains", maxInstructions - used);
  used += dispatched.visited;
  if (completed("dispatch-string-chains", dispatched, false)) return stop();
  const accessBudget = maxInstructions - used;
  // Functions whose lowered reads the verifier's budget would not prove.
  let accessFallbacks = 0;
  const accesses = rewriteModuleVersion(
    version,
    sweepChanges,
    (module: ModuleIR): ModuleRewrite | undefined => {
      const lowered = lowerProvenRecordReads(module, accessBudget, remarks);
      if (lowered === undefined) return undefined;
      accessFallbacks = lowered.fallbacks;
      return {
        module: lowered.module,
        visited: lowered.visited,
        rewritten: lowered.rewritten,
      };
    },
  );
  if (accesses.exhausted)
    return exhausted("lower-proven-record-reads", accessBudget);
  const accessStep: PassStep =
    accessFallbacks === 0
      ? accesses
      : {
          visited: accesses.visited,
          rewritten: accesses.rewritten,
          skipped: accesses.skipped,
          fallbacks: accessFallbacks,
          exhausted: false,
          replaced: accesses.replaced,
        };
  if (completed("lower-proven-record-reads", accessStep, false)) return stop();
  const accessVisited = accesses.visited;
  // Inlined parameters copy their arguments: loads of a copy read the
  // source slot instead, so facts proven on either slot cover both.
  const copyLayouts = stableDescriptors(version.module);
  const copies = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = propagateSlotCopies(fn, budget, copyLayouts);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.rewritten,
            refused: result.refused,
          };
    },
  );
  if (copies.exhausted)
    return exhausted(
      "propagate-slot-copies",
      maxInstructions - used - accessVisited,
    );
  if (completed("propagate-slot-copies", copies, true)) return stop();
  used += copies.visited;
  // Loop-invariant computations and checked reads (immutable or unwritten in
  // the loop) move to loop preheaders.
  const licmEffects = summarizeEffects(
    version.module,
    Math.max(1, maxInstructions - used - accessVisited),
  );
  const hoisted = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = hoistLoopInvariants(
        fn,
        version.module,
        budget,
        remarks,
        licmEffects,
      );
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.hoisted,
            refused: false,
            fallbacks: result.redone,
          };
    },
  );
  if (hoisted.exhausted)
    return exhausted(
      "hoist-loop-invariants",
      maxInstructions - used - accessVisited,
    );
  used += hoisted.visited;
  if (completed("hoist-loop-invariants", hoisted, false)) return stop();
  const earlyBatchBudget = maxInstructions - used - accessVisited;
  let earlyBatchDone = false;
  if (
    functionCohort !== undefined &&
    unbounded(maxInstructions) &&
    remarks === undefined &&
    (observePass === undefined || observer?.statisticsOnly === true) &&
    earlyBatchBudget >= 1
  ) {
    const batch = functionCohort({
      pass: "array-selection-local-batch",
      version,
      selected: undefined,
      maxInstructions,
      spent: used + accessVisited,
    });
    if (batch !== undefined) {
      const batchStages = batch.stages;
      if (batchStages !== undefined) {
        const batchChanged = batch.changedIds;
        if (batchChanged !== undefined)
          for (const id of batchChanged)
            if (id !== undefined) sweepChanges[id] = 1;
        for (const stage of batchStages) {
          if (stage === undefined)
            throw "array selection local batch stage invariant";
          used += stage.visited;
          if (
            completed(
              stage.pass,
              {
                visited: stage.visited,
                rewritten: stage.rewritten,
                skipped: 0,
                exhausted: false,
                replaced: stage.replaced,
              },
              false,
            )
          )
            return stop();
        }
        earlyBatchDone = true;
      }
    }
  }
  if (!earlyBatchDone) {
    // Loops appending to a string local build it in a buffer instead of
    // copying the whole string at every append.
    const built = rewriteFunctions(
      version,
      maxInstructions - used - accessVisited,
      undefined,
      sweepChanges,
      (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
        const result = buildLoopStrings(fn, budget, remarks);
        return result === undefined
          ? undefined
          : {
              fn: result.fn,
              visited: result.visited,
              rewritten: result.rewritten,
              refused: false,
            };
      },
    );
    if (built.exhausted)
      return exhausted(
        "build-loop-strings",
        maxInstructions - used - accessVisited,
      );
    used += built.visited;
    if (completed("build-loop-strings", built, false)) return stop();
    // Interval facts select unchecked typed-array accesses (and fold the
    // defaults of reads that can no longer be absent).
    const selected = rewriteFunctions(
      version,
      maxInstructions - used - accessVisited,
      undefined,
      sweepChanges,
      (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
        const result = selectArrayAccesses(fn, budget, remarks);
        return result === undefined
          ? undefined
          : {
              fn: result.fn,
              visited: result.visited,
              rewritten: result.rewritten,
              refused: false,
            };
      },
    );
    if (selected.exhausted)
      return exhausted(
        "select-array-access",
        maxInstructions - used - accessVisited,
      );
    used += selected.visited;
    if (completed("select-array-access", selected, false)) return stop();
    // Scalar-replace loop-carried typed-array stencil and prefix-recurrence
    // loads (`A[i - 1]`, and `A[i]` from `A[i + 1]`) after bounds selection has
    // lowered them to unchecked `array-element`/`array-store` operations.
    const stenciled = rewriteFunctions(
      version,
      maxInstructions - used - accessVisited,
      undefined,
      sweepChanges,
      (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
        const result = scalarizeStencilLoops(fn, budget, remarks);
        return result === undefined
          ? undefined
          : {
              fn: result.fn,
              visited: result.visited,
              rewritten: result.rewritten,
              refused: false,
            };
      },
    );
    if (stenciled.exhausted)
      return exhausted(
        "scalarize-stencil-loops",
        maxInstructions - used - accessVisited,
      );
    used += stenciled.visited;
    if (completed("scalarize-stencil-loops", stenciled, false)) return stop();
    // Optional numbers that are only stored and inspected become a presence
    // and a value slot (registers rather than two frame words); threading
    // then sees the presence tests as slot-carried booleans.
    const split = rewriteFunctions(
      version,
      maxInstructions - used - accessVisited,
      undefined,
      sweepChanges,
      (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
        const result = splitOptionalNumbers(fn, budget, remarks);
        return result === undefined
          ? undefined
          : {
              fn: result.fn,
              visited: result.visited,
              rewritten: result.split,
              refused: false,
            };
      },
    );
    if (split.exhausted)
      return exhausted(
        "split-optional-numbers",
        maxInstructions - used - accessVisited,
      );
    used += split.visited;
    if (completed("split-optional-numbers", split, false)) return stop();
    // General slots tested as numbers keep a presence and a number shadow, so
    // their tests read registers and proven reads skip the tag check.
    const shadows = rewriteFunctions(
      version,
      maxInstructions - used - accessVisited,
      undefined,
      sweepChanges,
      (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
        const result = shadowGeneralNumbers(fn, budget, remarks);
        return result === undefined
          ? undefined
          : {
              fn: result.fn,
              visited: result.visited,
              rewritten: result.shadowed,
              refused: false,
            };
      },
    );
    if (shadows.exhausted)
      return exhausted(
        "shadow-general-numbers",
        maxInstructions - used - accessVisited,
      );
    used += shadows.visited;
    if (completed("shadow-general-numbers", shadows, false)) return stop();
  }
  // Loop-invariant global-cell and property-load accesses cache their results
  // in the loop preheader and refresh after cold invalidating calls/writes.
  // Running before thread-branches, cleanup, sink-environment-loads and
  // compact-slots lets those passes remove dead IC operands and compact slots.
  const propertySites = analyzeModulePropertySites(
    version.module,
    maxInstructions - used - accessVisited,
  );
  if (propertySites === undefined)
    return exhausted(
      "cache-loop-properties",
      maxInstructions - used - accessVisited,
    );
  used += propertySites.visited;
  const cachedProperties = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = cacheLoopProperties(
        fn,
        version.module,
        budget,
        remarks,
        propertySites,
      );
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.rewritten,
            refused: false,
          };
    },
  );
  if (cachedProperties.exhausted)
    return exhausted(
      "cache-loop-properties",
      maxInstructions - used - accessVisited,
    );
  used += cachedProperties.visited;
  if (completed("cache-loop-properties", cachedProperties, false))
    return stop();
  // Eliminate redundant same-receiver property-load probes across dominating
  // paths before branch threading and cleanup fold the remaining absent tests.
  const forwardedProperties = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = forwardDominatingProperties(
        fn,
        version.module,
        budget,
        remarks,
        propertySites,
      );
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.rewritten,
            refused: false,
          };
    },
  );
  if (forwardedProperties.exhausted)
    return exhausted(
      "forward-dominating-properties",
      maxInstructions - used - accessVisited,
    );
  used += forwardedProperties.visited;
  if (completed("forward-dominating-properties", forwardedProperties, false))
    return stop();
  // Hoist and deduplicate repeated epoch-box equality checks (such as
  // `$gce0.constEpoch === $gce0.constEpochRef.propertyEpochTick`) across loops
  // and dominating paths, refreshing only after potentially-invalidating calls.
  const deduplicatedEpochs = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = deduplicateEpochChecks(
        fn,
        version.module,
        budget,
        propertySites,
        remarks,
      );
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.rewritten,
            refused: false,
          };
    },
  );
  if (deduplicatedEpochs.exhausted)
    return exhausted(
      "deduplicate-epoch-checks",
      maxInstructions - used - accessVisited,
    );
  used += deduplicatedEpochs.visited;
  if (completed("deduplicate-epoch-checks", deduplicatedEpochs, false))
    return stop();
  // Loops that read an array of any values look its storage up once. Before
  // unswitching: the copy knows its array is an object, not a string.
  const elementLoops = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = versionElementLoops(fn, budget, remarks);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.versioned,
            refused: false,
          };
    },
  );
  if (elementLoops.exhausted)
    return exhausted(
      "version-element-loops",
      maxInstructions - used - accessVisited,
    );
  used += elementLoops.visited;
  if (completed("version-element-loops", elementLoops, false)) return stop();
  // A type test of an invariant value picks between two loops ahead of them,
  // each without the tests and accesses of the other.
  const unswitched = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = unswitchLoops(fn, budget, remarks);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.unswitched,
            refused: false,
          };
    },
  );
  if (unswitched.exhausted)
    return exhausted("unswitch-loops", maxInstructions - used - accessVisited);
  used += unswitched.visited;
  if (completed("unswitch-loops", unswitched, false)) return stop();
  // With invariant accesses cached ahead of loops, the guards on them (callee
  // identities, checked cells, cache hits) repeat what the first iteration
  // already tested.
  const peeled = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = peelInvariantTests(fn, version.module, budget, remarks);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.peeled,
            refused: false,
          };
    },
  );
  if (peeled.exhausted)
    return exhausted(
      "peel-invariant-tests",
      maxInstructions - used - accessVisited,
    );
  used += peeled.visited;
  if (completed("peel-invariant-tests", peeled, false)) return stop();
  // What is left of the tests of invariant values runs once per loop.
  const invariantTypes = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = hoistInvariantTypes(fn, budget, remarks);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.hoisted,
            refused: false,
          };
    },
  );
  if (invariantTypes.exhausted)
    return exhausted(
      "hoist-invariant-types",
      maxInstructions - used - accessVisited,
    );
  used += invariantTypes.visited;
  if (completed("hoist-invariant-types", invariantTypes, false)) return stop();
  // Integer totals of loops stay integers where the numbers added are.
  const integerSums = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = splitIntegerSums(fn, version.module, budget, remarks);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.split,
            refused: false,
          };
    },
  );
  if (integerSums.exhausted)
    return exhausted(
      "split-integer-sums",
      maxInstructions - used - accessVisited,
    );
  used += integerSums.visited;
  if (completed("split-integer-sums", integerSums, false)) return stop();
  // Thread branches on slot-carried booleans before the sweep, which then
  // forwards the copied reloads and removes the carriers' stores.
  const threaded = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = threadBranches(fn, budget, remarks, copyLayouts);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.rewritten,
            refused: false,
          };
    },
  );
  if (threaded.exhausted)
    return exhausted("thread-branches", maxInstructions - used - accessVisited);
  used += threaded.visited;
  if (completed("thread-branches", threaded, false)) return stop();
  // Proven record reads branch on a constant true: fold those branches
  // before the sweep so their conditions die with them.
  const branches = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    sweepChanges,
    controlFlowRewrite,
  );
  if (branches.exhausted)
    return exhausted(
      "simplify-control-flow",
      maxInstructions - used - accessVisited,
    );
  used += branches.visited;
  if (completed("simplify-control-flow", branches, false)) return stop();
  // Shadow slots, cached accesses and loop copies store temporaries on every
  // path that only some paths read; the sweep drops what computed them.
  const deadStores = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    sweepChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = removeDeadStores(fn, budget);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.removed,
            refused: false,
          };
    },
  );
  if (deadStores.exhausted)
    return exhausted(
      "remove-dead-stores",
      maxInstructions - used - accessVisited,
    );
  used += deadStores.visited;
  if (completed("remove-dead-stores", deadStores, false)) return stop();
  // Record-read lowering, hoisting and access selection leave copies, dead
  // success flags, unread optionals and folded comparisons behind: sweep the
  // functions they changed.
  const swept = changedFunctions(sweepChanges, version.module.functions.length);
  if (anyChanged(sweepChanges, swept.length)) {
    const sweepFolded = rewriteFunctions(
      version,
      maxInstructions - used - accessVisited,
      swept,
      undefined,
      foldConstantsRewrite,
    );
    if (sweepFolded.exhausted)
      return exhausted(
        "fold-constants",
        maxInstructions - used - accessVisited,
      );
    used += sweepFolded.visited;
    if (completed("fold-constants", sweepFolded, false)) return stop();
    const sweep = cleanupSelectedFunctions(
      version,
      maxInstructions - used - accessVisited,
      swept,
      maxInstructions,
      used + accessVisited,
      functionCohort,
    );
    if (completed("function-local-cleanup", sweep, true)) return stop();
    used += sweep.visited;
  }
  // With peeled invariant tests threaded and swept, loop headers now expose
  // direct `i < limit` comparisons; hoist invariant lower/upper bounds checks
  // (e.g. `i >= 0` and `i < storage.count`) out of the fast loop copy before
  // final control-flow cleanup folds the replaced checks away.
  const countedBounds = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    undefined,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = hoistCountedLoopBounds(fn, budget, remarks);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.versioned,
            refused: false,
          };
    },
  );
  if (countedBounds.exhausted)
    return exhausted(
      "hoist-counted-loop-bounds",
      maxInstructions - used - accessVisited,
    );
  used += countedBounds.visited;
  if (completed("hoist-counted-loop-bounds", countedBounds, false))
    return stop();
  const generalControlChanged = new Uint8Array(version.module.functions.length);
  let hasGeneralControlChanged = false;
  const control = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited,
    undefined,
    undefined,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = controlFlowRewrite(fn, budget);
      if (
        result !== undefined &&
        result.rewritten > 0 &&
        hasScriptOperations(result.fn)
      ) {
        generalControlChanged[fn.id] = 1;
        hasGeneralControlChanged = true;
      }
      return result;
    },
  );
  if (control.exhausted)
    return exhausted(
      "simplify-control-flow",
      maxInstructions - used - accessVisited,
    );
  if (completed("simplify-control-flow", control, false)) return stop();
  let controlVisited = control.visited;
  // Jump-chain merging in general functions exposes block-local forwarding
  // (e.g. wrap/unwrap pairs and merged loop increments) before slot
  // compaction, element caching, and counted-loop induction.
  if (hasGeneralControlChanged) {
    const postControl = cleanupSelectedFunctions(
      version,
      maxInstructions - used - accessVisited - controlVisited,
      generalControlChanged,
    );
    if (completed("function-local-cleanup", postControl, true)) return stop();
    controlVisited += postControl.visited;
  }
  // Sink cold closure-environment loads from the entry block to the lowest
  // common dominator of their uses outside loops, freeing callee-saved
  // registers on hot paths.
  const sunk = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited - controlVisited,
    undefined,
    undefined,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = sinkEnvironmentLoads(fn, version.module, budget, remarks);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.sunk,
            refused: false,
          };
    },
  );
  if (sunk.exhausted)
    return exhausted(
      "sink-environment-loads",
      maxInstructions - used - accessVisited - controlVisited,
    );
  if (completed("sink-environment-loads", sunk, false)) return stop();
  const sinkVisited = sunk.visited;
  const compacted = rewriteFunctions(
    version,
    maxInstructions - used - accessVisited - controlVisited - sinkVisited,
    undefined,
    undefined,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = compactSlots(fn, budget);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.removed,
            refused: false,
          };
    },
  );
  if (compacted.exhausted)
    return exhausted(
      "compact-slots",
      maxInstructions - used - accessVisited - controlVisited - sinkVisited,
    );
  if (completed("compact-slots", compacted, false)) return stop();
  // Loops that never collect get general slots of their own, which codegen
  // can keep in registers. Copy propagation would merge them again, so no
  // pass that runs it may follow.
  const localized = rewriteFunctions(
    version,
    maxInstructions -
      used -
      accessVisited -
      controlVisited -
      sinkVisited -
      compacted.visited,
    undefined,
    undefined,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = localizeLoopSlots(fn, budget, remarks);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.localized,
            refused: false,
          };
    },
  );
  if (localized.exhausted)
    return exhausted(
      "localize-loop-slots",
      maxInstructions -
        used -
        accessVisited -
        controlVisited -
        sinkVisited -
        compacted.visited,
    );
  if (completed("localize-loop-slots", localized, false)) return stop();
  const compactVisited = compacted.visited + localized.visited;
  // Dense list reads in loops read a vector cached ahead of the loop and
  // refreshed after each site that may replace that list's root (codegen
  // trusts that cache, so nothing may move code after this; copying a whole
  // loop with its refreshes keeps it current).
  const vectorBudget =
    maxInstructions -
    used -
    accessVisited -
    controlVisited -
    sinkVisited -
    compactVisited;
  const boundChanges: number[] = [];
  const vectors = rewriteModuleVersion(
    version,
    boundChanges,
    (module: ModuleIR): ModuleRewrite | undefined =>
      cacheListVectors(module, vectorBudget, options.closedCalls === true),
  );
  if (vectors.exhausted) return exhausted("cache-list-vectors", vectorBudget);
  if (completed("cache-list-vectors", vectors, false)) return stop();
  // Loop-invariant packed binary64 array accesses cache (storage, count) in
  // the loop preheader and invalidate count to 0 after cold calls/writes.
  const elementBudget = vectorBudget - vectors.visited;
  if (
    functionCohort !== undefined &&
    unbounded(maxInstructions) &&
    remarks === undefined &&
    (observePass === undefined || observer?.statisticsOnly === true) &&
    elementBudget >= 1
  ) {
    const seedFlags = new Uint8Array(version.module.functions.length);
    for (let id = 0; id < boundChanges.length; id++)
      if (boundChanges[id] === 1) seedFlags[id] = 1;
    const batch = functionCohort({
      pass: "final-local-batch",
      version,
      selected: undefined,
      seedFlags,
      maxInstructions,
      spent: maxInstructions - elementBudget,
    });
    if (batch !== undefined && batch.stages !== undefined) {
      for (const stage of batch.stages) {
        if (stage === undefined) throw "final local batch stage invariant";
        if (
          completed(
            stage.pass,
            {
              visited: stage.visited,
              rewritten: stage.rewritten,
              skipped: 0,
              exhausted: false,
              replaced: stage.replaced,
            },
            false,
          )
        )
          return stop();
      }
      return { passes, budgetExhausted: false };
    }
  }
  const cachedElements = rewriteFunctions(
    version,
    elementBudget,
    undefined,
    boundChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = cacheElementStorage(fn, budget, remarks);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.rewritten,
            refused: false,
          };
    },
  );
  if (cachedElements.exhausted)
    return exhausted("cache-element-storage", elementBudget);
  if (completed("cache-element-storage", cachedElements, false)) return stop();
  // Last: counted loops with unknown bounds compare against a word bound,
  // with a cold copy for bounds beyond uint32. Running after the vector
  // caches lets the copy share the loop's cache slots instead of adding
  // its own, which would compete with the hot loop's for registers.
  const bounded = rewriteFunctions(
    version,
    elementBudget - cachedElements.visited,
    undefined,
    boundChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = boundCountedLoops(fn, budget, remarks);
      if (result === undefined) return undefined;
      const cse = cseDominatedBinary(
        result.fn,
        Math.max(1, budget - result.visited),
      );
      if (cse === undefined) return undefined;
      const rot = rotateCountedLatchGuards(
        cse.fn,
        Math.max(1, budget - result.visited - cse.visited),
        true,
      );
      if (rot === undefined) return undefined;
      return {
        fn: rot.fn,
        visited: result.visited + cse.visited + rot.visited,
        rewritten: result.bounded + cse.forwarded + rot.rotated,
        refused: false,
      };
    },
  );
  // An exhausted bound pass reports the work it completed.
  if (bounded.exhausted)
    return exhausted("bound-counted-loops", bounded.visited);
  if (completed("bound-counted-loops", bounded, false)) return stop();
  // Loops taking remainders by an invariant integer get a version for a
  // positive divisor, whose remainders codegen keeps integers.
  const divided = rewriteFunctions(
    version,
    elementBudget - cachedElements.visited - bounded.visited,
    undefined,
    boundChanges,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = versionNonzeroDivisors(fn, budget, remarks);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.versioned,
            refused: false,
          };
    },
  );
  if (divided.exhausted)
    return exhausted("version-nonzero-divisors", divided.visited);
  if (completed("version-nonzero-divisors", divided, false)) return stop();
  // Interval facts again where a counter now has a word bound or a divisor
  // a positive slot: values derived from a counter (a loop-invariant
  // `round * 7` carried in a slot) become safe integer slots, and positive
  // divisors nonzero slots. Selection rewrites accesses in place and moves no
  // code, which the vector caches above require. It runs (and reports) only
  // when some loop was bounded or versioned.
  const reboundSelection = new Uint8Array(version.module.functions.length);
  let rebound = false;
  for (let id = 0; id < boundChanges.length; id++)
    if (boundChanges[id] === 1) {
      reboundSelection[id] = 1;
      rebound = true;
    }
  let reselectedVisited = 0;
  if (rebound) {
    const reselected = rewriteFunctions(
      version,
      elementBudget -
        cachedElements.visited -
        bounded.visited -
        divided.visited,
      reboundSelection,
      undefined,
      (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
        const result = selectArrayAccesses(fn, budget, remarks, false);
        // New facts alone are a rewrite here: the module must adopt them.
        return result === undefined
          ? undefined
          : {
              fn: result.fn,
              visited: result.visited,
              rewritten: result.rewritten + (result.fn === fn ? 0 : 1),
              refused: false,
            };
      },
    );
    if (reselected.exhausted)
      return exhausted("select-array-access", reselected.visited);
    if (completed("select-array-access", reselected, false)) return stop();
    reselectedVisited = reselected.visited;
  }
  // Small loops reading code units of a string they never change enter a
  // copy for its flat kind, without a kind dispatch per read. Copying whole
  // loops keeps their list vector caches and interval facts current.
  const stringBudget =
    elementBudget -
    cachedElements.visited -
    bounded.visited -
    divided.visited -
    reselectedVisited;
  const versioned = rewriteFunctions(
    version,
    stringBudget,
    undefined,
    undefined,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = versionStringLoops(fn, budget, remarks);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.versioned,
            refused: false,
          };
    },
  );
  if (versioned.exhausted)
    return exhausted("version-string-loops", versioned.visited);
  if (completed("version-string-loops", versioned, false)) return stop();
  // Layout only: each block is followed by its preferred successor, so the
  // emitter elides that edge's branch (block-layout.ts).
  const layoutBudget = stringBudget - versioned.visited;
  const laid = rewriteFunctions(
    version,
    layoutBudget,
    undefined,
    undefined,
    (fn: FunctionIR, budget: number): FunctionRewrite | undefined => {
      const result = layoutBlocks(fn, budget);
      return result === undefined
        ? undefined
        : {
            fn: result.fn,
            visited: result.visited,
            rewritten: result.moved,
            refused: false,
          };
    },
  );
  if (laid.exhausted) return exhausted("layout-blocks", layoutBudget);
  if (completed("layout-blocks", laid, false)) return stop();
  return { passes, budgetExhausted: false };
}

/** Only scalar operations with no observable effects are removable. In
 * particular, unused calls, allocations, memory accesses and throws survive. */
function removable(op: Instruction): boolean {
  switch (op.kind) {
    case "constant":
    case "string-literal":
    case "general-none":
    case "script-argument-count":
    case "activation-read":
    case "script-entry":
    case "global-cell":
    case "global-chain":
    case "shape-match":
    case "shape-dispatch":
    case "general-null":
    case "general-wrap":
    case "load":
    case "unary":
    case "binary":
    // Wrapping and presence tests cannot fail; unwraps (`*-value`) can.
    case "undefined":
    case "optional-wrap":
    case "optional-present":
    case "optional-value-or":
    case "boolean-none":
    case "boolean-wrap":
    case "boolean-present":
    case "string-none":
    case "string-wrap":
    case "string-present":
    case "reference-none":
    case "reference-wrap":
    case "string-reference":
    case "reference-string":
    // Reads selected as in bounds cannot fail.
    case "array-element":
    case "array-word64-element":
    case "bytes-load":
    case "word64-constant":
    case "word64-from-number":
    case "word64-to-number":
    case "word64-binary":
    case "word64-unary":
    case "word64-part":
    case "word64-from-parts":
    // Proven record reads and pure tag/descriptor tests cannot fail or throw.
    case "record-read":
    case "record-has":
    case "general-is":
    case "general-record-is":
    // An unused closure is an unobservable allocation.
    case "function-new":
      return true;
    // Reading a payload without testing its tag cannot fail; with the test it
    // can.
    case "general-value":
      return op.unchecked === true;
    default:
      return false;
  }
}
function removeDeadScalars(
  fn: FunctionIR,
  budget: number,
): { fn: FunctionIR; removed: number; visited: number } | undefined {
  // Earlier passes (inlining, hoisting, bounds selection) can leave sparse SSA
  // value IDs in the millions; keep per-value tables sparse so cleanup scales
  // with instruction count rather than maximum ID (and stays within worker
  // semispace bounds).
  const uses = new Map<number, number>(),
    candidates = new Map<number, Instruction>(),
    pending: number[] = [],
    candidateIds: number[] = [],
    dead = new Set<number>();
  let visited = 0,
    removed = 0;
  function use(id: number): void {
    uses.set(id, (uses.get(id) ?? 0) + 1);
  }
  for (const block of fn.blocks) {
    if (block === undefined) throw "optimizer block invariant";
    for (const op of block.instructions) {
      if (op === undefined) throw "optimizer instruction invariant";
      if (visited >= budget) return undefined;
      visited++;
      const id = instructionResult(op);
      if (id !== undefined && removable(op)) {
        candidates.set(id, op);
        candidateIds.push(id);
      }
      visitInstructionOperands(op, use);
    }
    visitTerminatorOperands(block.terminator, use);
  }
  for (const id of candidateIds) {
    if (id === undefined) throw "optimizer candidate invariant";
    if ((uses.get(id) ?? 0) === 0) pending.push(id);
  }
  function release(id: number): void {
    const count = uses.get(id);
    if (count === undefined || count <= 0) throw "optimizer use invariant";
    uses.set(id, count - 1);
    if (count === 1 && candidates.has(id)) pending.push(id);
  }
  while (pending.length > 0) {
    if (visited >= budget) return undefined;
    visited++;
    const id = pending.pop();
    if (id === undefined) throw "optimizer queue invariant";
    const op = candidates.get(id);
    if (op === undefined || dead.has(id)) throw "optimizer candidate invariant";
    dead.add(id);
    removed++;
    visitInstructionOperands(op, release);
  }
  if (removed === 0) return { fn, removed, visited };
  const blocks: Block[] = [];
  for (const block of fn.blocks) {
    if (block === undefined) throw "optimizer block invariant";
    const sourceInstructions = block.instructions;
    let instructions: Instruction[] | undefined;
    for (let index = 0; index < sourceInstructions.length; index++) {
      const op = sourceInstructions[index];
      if (op === undefined) throw "optimizer instruction invariant";
      const id = instructionResult(op);
      if (id !== undefined && dead.has(id)) {
        if (instructions === undefined)
          instructions = copyInstructionsPrefix(sourceInstructions, index);
      } else if (instructions !== undefined) instructions.push(op);
    }
    blocks.push(
      instructions === undefined ? block : { ...block, instructions },
    );
  }
  const debug =
    fn.debug === undefined ? undefined : retainDebugValues(fn, blocks);
  return {
    fn: debug === undefined ? { ...fn, blocks } : { ...fn, blocks, debug },
    removed,
    visited,
  };
}

/** Slots have no address-taking operation. Conservatively treat every cell/record
 * terminator's slot as read, including read-result slots. */
function removeUnreadStores(
  fn: FunctionIR,
  budget: number,
): { fn: FunctionIR; removed: number; visited: number } | undefined {
  const read = new Uint8Array(fn.slots.length);
  let visited = 0,
    removed = 0;
  for (const block of fn.blocks) {
    if (block === undefined) throw "optimizer block invariant";
    for (const op of block.instructions) {
      if (op === undefined) throw "optimizer instruction invariant";
      if (visited >= budget) return undefined;
      visited++;
      if (op.kind === "load") read[op.slot] = 1;
    }
    const term = block.terminator;
    if (
      term.kind === "cell" ||
      term.kind === "record" ||
      term.kind === "record-cell"
    )
      read[term.slot] = 1;
  }
  let blocks: Block[] | undefined,
    // Debug builds: a removed store to a named slot binds its value.
    variables: Uint32Array | undefined,
    bindings: ValueBinding[] | undefined;
  for (let blockIndex = 0; blockIndex < fn.blocks.length; blockIndex++) {
    const block = fn.blocks[blockIndex];
    if (block === undefined) throw "optimizer block invariant";
    const sourceInstructions = block.instructions;
    let instructions: Instruction[] | undefined;
    let previous = -1;
    for (let index = 0; index < sourceInstructions.length; index++) {
      const op = sourceInstructions[index];
      if (op === undefined) throw "optimizer instruction invariant";
      if (visited >= budget) return undefined;
      visited++;
      if (op.kind === "store" && read[op.slot] !== 1) {
        if (instructions === undefined)
          instructions = copyInstructionsPrefix(sourceInstructions, index);
        if (removed === 0) {
          variables = slotVariables(fn);
          if (variables !== undefined) bindings = [];
        }
        removed++;
        if (bindings !== undefined)
          removedStoreBinding(variables, op, previous, bindings);
      } else if (instructions !== undefined) instructions.push(op);
      previous = instructionResult(op) ?? previous;
    }
    if (instructions === undefined) {
      if (blocks !== undefined) blocks.push(block);
    } else {
      if (blocks === undefined) {
        blocks = [];
        for (let i = 0; i < blockIndex; i++) {
          const previousBlock = fn.blocks[i];
          if (previousBlock === undefined) throw "optimizer block invariant";
          blocks.push(previousBlock);
        }
      }
      blocks.push({ ...block, instructions });
    }
  }
  if (blocks === undefined) return { fn, removed, visited };
  const debug =
    fn.debug === undefined
      ? undefined
      : retainDebugValues(fn, blocks, bindings);
  return {
    fn: debug === undefined ? { ...fn, blocks } : { ...fn, blocks, debug },
    removed,
    visited,
  };
}
