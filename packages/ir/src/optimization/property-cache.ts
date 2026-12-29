import {
  activationFieldType,
  analyzeRecordAccesses,
  blockSuccessors,
  instructionResult,
  naturalLoops,
  provenRecordReads,
  stableDescriptors,
  substituteInstructionValues,
  substituteTerminatorValues,
  verifierRecordBudget,
  verifierRecordWork,
  visitInstructionOperands,
  visitTerminatorOperands,
  type Block,
  type FunctionIR,
  type Instruction,
  type ModuleIR,
  type NaturalLoop,
  type ScalarType,
} from "../scalar/index.ts";
import { foreignCallTypes, foreignMemoryTypes } from "../scalar/foreign.ts";
import { hostReturnType } from "../scalar/host.ts";
import { compactReachableBlocks, hasScriptOperations } from "./control-flow.ts";
import type { RemarkSink } from "./observer.ts";

export interface LoopPropertyCaching {
  readonly fn: FunctionIR;
  readonly visited: number;
  readonly rewritten: number;
}

export interface ModulePropertySites {
  readonly mutatedRecordFields: ReadonlySet<string>;
  readonly siteFieldName: ReadonlyMap<string, string>;
  readonly visited: number;
}

interface SiteTableInfo {
  readonly record: number;
  readonly names: readonly (string | undefined)[];
}

/** Cap cached globals/properties per loop to keep register pressure bounded. */
const maxCachedGlobalsPerLoop = 12;
const maxCachedPropertiesPerLoop = 16;
const maxInvariantChainDepth = 8;

/** Build reverse-postorder reachable block order and per-block predecessor lists. */
function buildRpoAndPreds(fn: FunctionIR): {
  readonly order: readonly number[];
  readonly predsOf: readonly (readonly number[])[];
} {
  const nBlocks = fn.blocks.length;
  const seenBlk = new Uint8Array(nBlocks);
  const post: number[] = [];
  const sBlk: number[] = [fn.entry];
  const sIdx: number[] = [0];
  seenBlk[fn.entry] = 1;
  while (sBlk.length > 0) {
    const top = sBlk.length - 1;
    const bid = sBlk[top];
    const ni = sIdx[top];
    if (bid === undefined || ni === undefined) break;
    const blk = fn.blocks[bid];
    if (blk === undefined) {
      sBlk.pop();
      sIdx.pop();
      continue;
    }
    const succs = blockSuccessors(blk);
    if (ni < succs.length) {
      sIdx[top] = ni + 1;
      const s = succs[ni];
      if (s !== undefined && seenBlk[s] === 0) {
        seenBlk[s] = 1;
        sBlk.push(s);
        sIdx.push(0);
      }
    } else {
      sBlk.pop();
      sIdx.pop();
      post.push(bid);
    }
  }
  const order: number[] = [];
  const predsOf: number[][] = [];
  for (let i = 0; i < nBlocks; i++) predsOf.push([]);
  for (let i = post.length - 1; i >= 0; i--) {
    const bid = post[i];
    if (bid !== undefined) order.push(bid);
  }
  for (const bid of order) {
    const blk = fn.blocks[bid];
    if (blk === undefined) continue;
    for (const s of blockSuccessors(blk)) {
      if (s !== undefined && seenBlk[s] === 1) {
        const list = predsOf[s];
        if (list !== undefined && list.indexOf(bid) < 0) list.push(bid);
      }
    }
  }
  return { order, predsOf };
}

/** Scan the module once to collect mutated record fields and map immutable
 * `$pc` record fields initialized from `createScriptPropertyCache` calls to
 * their static property names for `property-store` disambiguation. */
export function analyzeModulePropertySites(
  module: ModuleIR,
  budget: number,
): ModulePropertySites | undefined {
  let hasScript = false;
  const siteRecords = new Set<number>();
  for (const fn of module.functions) {
    if (fn === undefined || fn.import === true) continue;
    if (!hasScript && hasScriptOperations(fn)) hasScript = true;
    for (const block of fn.blocks) {
      if (block === undefined) continue;
      for (const op of block.instructions) {
        if (
          op !== undefined &&
          (op.kind === "property-load" || op.kind === "property-store")
        )
          siteRecords.add(op.siteRecord);
      }
    }
  }
  const mutatedRecordFields = new Set<string>();
  const siteFieldName = new Map<string, string>();
  if (!hasScript) return { mutatedRecordFields, siteFieldName, visited: 0 };

  // Identify property-cache factory functions (`createScriptPropertyCache` and
  // its mangled/specialized direct twins) by IR shape: takes a `string` or
  // `optional-string` key as parameter 0 and constructs a `siteRecords` record
  // (or delegates to another factory function).
  const siteFactoryFunctions = new Set<number>();
  for (const fn of module.functions) {
    if (fn === undefined || fn.import === true) continue;
    if (fn.name.includes("createScriptPropertyCache")) {
      siteFactoryFunctions.add(fn.id);
      continue;
    }
    if (fn.returnType !== "reference" || fn.parameters.length === 0) continue;
    const p0 = fn.parameters[0];
    const p0Type = p0 === undefined ? undefined : fn.slots[p0];
    if (p0Type !== "string" && p0Type !== "optional-string") continue;
    let constructsSite = false;
    for (const block of fn.blocks) {
      if (block === undefined) continue;
      for (const op of block.instructions) {
        if (
          op !== undefined &&
          op.kind === "record-new" &&
          siteRecords.has(op.record)
        ) {
          constructsSite = true;
          break;
        }
      }
      if (constructsSite) break;
    }
    if (constructsSite) siteFactoryFunctions.add(fn.id);
  }
  // One extra pass to catch wrapper functions delegating directly to a factory.
  if (siteFactoryFunctions.size > 0) {
    for (const fn of module.functions) {
      if (
        fn === undefined ||
        fn.import === true ||
        siteFactoryFunctions.has(fn.id)
      )
        continue;
      if (fn.returnType !== "reference" || fn.parameters.length === 0) continue;
      const p0 = fn.parameters[0];
      const p0Type = p0 === undefined ? undefined : fn.slots[p0];
      if (p0Type !== "string" && p0Type !== "optional-string") continue;
      let callsFactory = false;
      for (const block of fn.blocks) {
        if (block === undefined) continue;
        for (const op of block.instructions) {
          if (
            op !== undefined &&
            op.kind === "call" &&
            siteFactoryFunctions.has(op.target)
          ) {
            callsFactory = true;
            break;
          }
        }
        if (callsFactory) break;
      }
      if (callsFactory) siteFactoryFunctions.add(fn.id);
    }
  }

  const siteFieldAmbiguous = new Set<string>();
  const writtenRecordFields = new Set<string>();
  const fnsWithFactoryNew: FunctionIR[] = [];
  let visited = 0;
  for (const other of module.functions) {
    if (other === undefined || other.import === true) continue;
    let hasFactoryNew = false;
    for (const block of other.blocks) {
      if (block === undefined) continue;
      if (++visited > budget) return undefined;
      const term = block.terminator;
      if (
        (term.kind === "record" || term.kind === "record-cell") &&
        term.operation !== "read"
      ) {
        const fk = String(term.record) + ":" + String(term.field);
        mutatedRecordFields.add(fk);
        if (term.operation === "write") writtenRecordFields.add(fk);
      }
      if (!hasFactoryNew && siteFactoryFunctions.size > 0) {
        for (const op of block.instructions) {
          if (
            op !== undefined &&
            op.kind === "function-new" &&
            siteFactoryFunctions.has(op.target)
          ) {
            hasFactoryNew = true;
            break;
          }
        }
      }
    }
    if (hasFactoryNew) fnsWithFactoryNew.push(other);
  }

  // When `closedRecords` is disabled (e.g. dynamic-eval hosts with runtime
  // surfaces), `createScriptPropertyCache` stays a `call-indirect` loaded from
  // immutable module-export / closure-environment record fields. Track record
  // fields whose every initializer/write across the module is a proven
  // `siteFactoryFunctions` closure so `siteFieldName` stays populated.
  const siteFactoryFields = new Set<string>();
  if (siteFactoryFunctions.size > 0 && fnsWithFactoryNew.length > 0) {
    const ambiguousFactoryFields = new Set<string>();
    const recordLayouts = module.records ?? [];
    for (let round = 0; round < 4; round++) {
      const candidates: FunctionIR[] = [];
      if (round === 0) {
        for (const fn of fnsWithFactoryNew) candidates.push(fn);
      } else {
        for (const other of module.functions) {
          if (other === undefined || other.import === true) continue;
          let readsFactory = false;
          for (const block of other.blocks) {
            if (block === undefined) continue;
            const term = block.terminator;
            if (
              (term.kind === "record" || term.kind === "record-cell") &&
              term.operation === "read" &&
              siteFactoryFields.has(
                String(term.record) + ":" + String(term.field),
              )
            ) {
              readsFactory = true;
              break;
            }
            for (const op of block.instructions) {
              if (
                op !== undefined &&
                op.kind === "record-read" &&
                siteFactoryFields.has(
                  String(op.record) + ":" + String(op.field),
                )
              ) {
                readsFactory = true;
                break;
              }
            }
            if (readsFactory) break;
          }
          if (readsFactory) candidates.push(other);
        }
      }
      if (candidates.length === 0) break;
      const checkedInRound = new Set<number>();
      const newlyFound = new Set<string>();
      const newlyRecords = new Set<number>();
      const newlyNonFactory = new Set<string>();
      for (const other of candidates) {
        checkedInRound.add(other.id);
        const cfg = buildRpoAndPreds(other);
        const outFactory = new Map<number, Set<number>>();
        for (const bid of cfg.order) {
          const blk = other.blocks[bid];
          if (blk === undefined) continue;
          if (++visited > budget) return undefined;
          const curSlotFactory = new Set<number>();
          const ps = cfg.predsOf[bid];
          if (bid !== other.entry && ps !== undefined && ps.length > 0) {
            const ready: number[] = [];
            for (const p of ps)
              if (p !== undefined && outFactory.has(p)) ready.push(p);
            const first = ready[0];
            if (first !== undefined) {
              const fSet = outFactory.get(first);
              if (fSet !== undefined) {
                for (const s of fSet) {
                  let ok = true;
                  for (let j = 1; j < ready.length; j++) {
                    const p = ready[j];
                    if (p === undefined || !outFactory.get(p)?.has(s)) {
                      ok = false;
                      break;
                    }
                  }
                  if (ok) curSlotFactory.add(s);
                }
              }
            }
          }
          const valIsFactory = new Set<number>();
          for (const op of blk.instructions) {
            if (op === undefined) continue;
            if (
              op.kind === "function-new" &&
              siteFactoryFunctions.has(op.target)
            ) {
              valIsFactory.add(op.id);
            } else if (
              op.kind === "record-read" &&
              siteFactoryFields.has(String(op.record) + ":" + String(op.field))
            ) {
              valIsFactory.add(op.id);
            } else if (op.kind === "load") {
              if (curSlotFactory.has(op.slot)) valIsFactory.add(op.id);
            } else if (op.kind === "store") {
              if (valIsFactory.has(op.value)) curSlotFactory.add(op.slot);
              else curSlotFactory.delete(op.slot);
            } else if (op.kind === "record-new") {
              const fields = recordLayouts[op.record]?.fields;
              for (let f = 0; f < op.arguments.length; f++) {
                const argId = op.arguments[f];
                if (
                  argId === undefined &&
                  fields?.[f]?.stateOffset !== undefined
                )
                  continue;
                const fk = String(op.record) + ":" + String(f);
                if (argId !== undefined && valIsFactory.has(argId)) {
                  if (
                    !writtenRecordFields.has(fk) &&
                    !ambiguousFactoryFields.has(fk) &&
                    !siteFactoryFields.has(fk)
                  ) {
                    newlyFound.add(fk);
                    newlyRecords.add(op.record);
                  }
                } else {
                  newlyNonFactory.add(fk);
                }
              }
            }
          }
          const term = blk.terminator;
          if (
            (term.kind === "record" ||
              term.kind === "record-cell" ||
              term.kind === "cell") &&
            term.operation === "read"
          ) {
            if (
              (term.kind === "record" || term.kind === "record-cell") &&
              siteFactoryFields.has(
                String(term.record) + ":" + String(term.field),
              )
            )
              curSlotFactory.add(term.slot);
            else curSlotFactory.delete(term.slot);
          } else if (
            (term.kind === "record" || term.kind === "record-cell") &&
            term.operation === "initialize"
          ) {
            const fk = String(term.record) + ":" + String(term.field);
            if (curSlotFactory.has(term.slot)) {
              if (
                !writtenRecordFields.has(fk) &&
                !ambiguousFactoryFields.has(fk) &&
                !siteFactoryFields.has(fk)
              ) {
                newlyFound.add(fk);
                newlyRecords.add(term.record);
              }
            } else {
              newlyNonFactory.add(fk);
            }
          }
          outFactory.set(bid, curSlotFactory);
        }
      }
      for (const fk of newlyNonFactory) {
        newlyFound.delete(fk);
        siteFactoryFields.delete(fk);
        ambiguousFactoryFields.add(fk);
      }
      if (newlyFound.size === 0) break;
      // Reject any newly discovered field written/initialized outside the
      // functions verified in this round.
      for (const other of module.functions) {
        if (
          other === undefined ||
          other.import === true ||
          checkedInRound.has(other.id)
        )
          continue;
        for (const block of other.blocks) {
          if (block === undefined) continue;
          const term = block.terminator;
          if (
            (term.kind === "record" || term.kind === "record-cell") &&
            term.operation !== "read" &&
            newlyRecords.has(term.record)
          ) {
            const fk = String(term.record) + ":" + String(term.field);
            if (newlyFound.has(fk)) {
              newlyFound.delete(fk);
              ambiguousFactoryFields.add(fk);
            }
          }
          for (const op of block.instructions) {
            if (
              op === undefined ||
              op.kind !== "record-new" ||
              !newlyRecords.has(op.record)
            )
              continue;
            const fields = recordLayouts[op.record]?.fields;
            for (let f = 0; f < op.arguments.length; f++) {
              if (
                op.arguments[f] === undefined &&
                fields?.[f]?.stateOffset !== undefined
              )
                continue;
              const fk = String(op.record) + ":" + String(f);
              if (newlyFound.has(fk)) {
                newlyFound.delete(fk);
                ambiguousFactoryFields.add(fk);
              }
            }
          }
        }
      }
      if (newlyFound.size === 0) break;
      for (const fk of newlyFound) siteFactoryFields.add(fk);
    }
  }

  for (const other of module.functions) {
    if (other === undefined || other.import === true) continue;
    let hasSiteFactoryCall = false;
    let hasIndirectCall = false;
    let hasFactorySource = false;
    for (const block of other.blocks) {
      if (block === undefined) continue;
      if (siteFactoryFields.size > 0 && !hasFactorySource) {
        const term = block.terminator;
        if (
          (term.kind === "record" || term.kind === "record-cell") &&
          term.operation === "read" &&
          siteFactoryFields.has(String(term.record) + ":" + String(term.field))
        )
          hasFactorySource = true;
      }
      for (const op of block.instructions) {
        if (op === undefined) continue;
        if (op.kind === "call" && siteFactoryFunctions.has(op.target)) {
          hasSiteFactoryCall = true;
          break;
        }
        if (op.kind === "call-indirect" && op.scriptArguments === undefined)
          hasIndirectCall = true;
        else if (
          op.kind === "function-new" &&
          siteFactoryFunctions.has(op.target)
        )
          hasFactorySource = true;
        else if (
          op.kind === "record-read" &&
          siteFactoryFields.has(String(op.record) + ":" + String(op.field))
        )
          hasFactorySource = true;
      }
      if (hasSiteFactoryCall || (hasIndirectCall && hasFactorySource)) {
        hasSiteFactoryCall = true;
        break;
      }
    }
    if (!hasSiteFactoryCall) continue;
    // Propagate string literals, property-cache factory results, and chunked
    // `$pc` table field-name maps forward in RPO. Recording both leaf keys
    // (`pcRec:field`) and 2-level container keys (`envRec:envField->pcRec:field`)
    // preserves exact property names across 24-slot `$pc` chunks that share a
    // structural `RecordLayout`.
    function recordSiteField(fk: string, name: string | undefined): void {
      if (siteFieldAmbiguous.has(fk)) return;
      if (name !== undefined) {
        const prev = siteFieldName.get(fk);
        if (prev === undefined) siteFieldName.set(fk, name);
        else if (prev !== name) {
          siteFieldName.delete(fk);
          siteFieldAmbiguous.add(fk);
        }
      } else if (siteFieldName.has(fk)) {
        siteFieldName.delete(fk);
        siteFieldAmbiguous.add(fk);
      }
    }
    function recordNestedTable(
      containerRec: number,
      containerField: number,
      table: SiteTableInfo,
    ): void {
      const prefix =
        String(containerRec) +
        ":" +
        String(containerField) +
        "->" +
        String(table.record) +
        ":";
      for (let f = 0; f < table.names.length; f++) {
        recordSiteField(prefix + String(f), table.names[f]);
      }
    }
    const cfg = buildRpoAndPreds(other);
    const outStr = new Map<number, Map<number, string>>();
    const outSite = new Map<number, Map<number, string>>();
    const outTable = new Map<number, Map<number, SiteTableInfo>>();
    const outFactory = new Map<number, Set<number>>();
    for (const bid of cfg.order) {
      const blk = other.blocks[bid];
      if (blk === undefined) continue;
      if (++visited > budget) return undefined;
      const curSlotStr = new Map<number, string>();
      const curSlotSite = new Map<number, string>();
      const curSlotTable = new Map<number, SiteTableInfo>();
      const curSlotFactory = new Set<number>();
      const ps = cfg.predsOf[bid];
      if (bid !== other.entry && ps !== undefined && ps.length > 0) {
        const ready: number[] = [];
        for (const p of ps)
          if (p !== undefined && outSite.has(p)) ready.push(p);
        const first = ready[0];
        if (first !== undefined) {
          const fStr = outStr.get(first);
          const fSite = outSite.get(first);
          const fTable = outTable.get(first);
          const fFactory = outFactory.get(first);
          if (fStr !== undefined) {
            for (const [k, v] of fStr) {
              let ok = true;
              for (let j = 1; j < ready.length; j++) {
                const p = ready[j];
                if (p === undefined || outStr.get(p)?.get(k) !== v) {
                  ok = false;
                  break;
                }
              }
              if (ok) curSlotStr.set(k, v);
            }
          }
          if (fSite !== undefined) {
            for (const [k, v] of fSite) {
              let ok = true;
              for (let j = 1; j < ready.length; j++) {
                const p = ready[j];
                if (p === undefined || outSite.get(p)?.get(k) !== v) {
                  ok = false;
                  break;
                }
              }
              if (ok) curSlotSite.set(k, v);
            }
          }
          if (fTable !== undefined) {
            for (const [k, v] of fTable) {
              let ok = true;
              for (let j = 1; j < ready.length; j++) {
                const p = ready[j];
                if (p === undefined || outTable.get(p)?.get(k) !== v) {
                  ok = false;
                  break;
                }
              }
              if (ok) curSlotTable.set(k, v);
            }
          }
          if (fFactory !== undefined) {
            for (const s of fFactory) {
              let ok = true;
              for (let j = 1; j < ready.length; j++) {
                const p = ready[j];
                if (p === undefined || !outFactory.get(p)?.has(s)) {
                  ok = false;
                  break;
                }
              }
              if (ok) curSlotFactory.add(s);
            }
          }
        }
      }
      const strLits = new Map<number, string>();
      const valSiteName = new Map<number, string>();
      const valSiteTable = new Map<number, SiteTableInfo>();
      const valIsFactory = new Set<number>();
      for (const op of blk.instructions) {
        if (op === undefined) continue;
        if (op.kind === "string-literal") {
          strLits.set(op.id, op.value);
        } else if (op.kind === "string-wrap") {
          const s = strLits.get(op.value);
          if (s !== undefined) strLits.set(op.id, s);
        } else if (
          op.kind === "function-new" &&
          siteFactoryFunctions.has(op.target)
        ) {
          valIsFactory.add(op.id);
        } else if (
          op.kind === "record-read" &&
          siteFactoryFields.has(String(op.record) + ":" + String(op.field))
        ) {
          valIsFactory.add(op.id);
        } else if (op.kind === "load") {
          const s = curSlotStr.get(op.slot);
          if (s !== undefined) strLits.set(op.id, s);
          const sn = curSlotSite.get(op.slot);
          if (sn !== undefined) valSiteName.set(op.id, sn);
          const tbl = curSlotTable.get(op.slot);
          if (tbl !== undefined) valSiteTable.set(op.id, tbl);
          if (curSlotFactory.has(op.slot)) valIsFactory.add(op.id);
        } else if (op.kind === "call") {
          const callId = op.id;
          if (siteFactoryFunctions.has(op.target) && callId !== undefined) {
            const arg0 = op.arguments[0];
            const lit = arg0 === undefined ? undefined : strLits.get(arg0);
            if (lit !== undefined) valSiteName.set(callId, lit);
          }
        } else if (op.kind === "call-indirect") {
          const callId = op.id;
          if (
            op.scriptArguments === undefined &&
            callId !== undefined &&
            valIsFactory.has(op.callee)
          ) {
            const arg0 = op.arguments[0];
            const lit = arg0 === undefined ? undefined : strLits.get(arg0);
            if (lit !== undefined) valSiteName.set(callId, lit);
          }
        } else if (op.kind === "store") {
          const s = strLits.get(op.value);
          if (s !== undefined) curSlotStr.set(op.slot, s);
          else curSlotStr.delete(op.slot);
          const sn = valSiteName.get(op.value);
          if (sn !== undefined) curSlotSite.set(op.slot, sn);
          else curSlotSite.delete(op.slot);
          const tbl = valSiteTable.get(op.value);
          if (tbl !== undefined) curSlotTable.set(op.slot, tbl);
          else curSlotTable.delete(op.slot);
          if (valIsFactory.has(op.value)) curSlotFactory.add(op.slot);
          else curSlotFactory.delete(op.slot);
        } else if (op.kind === "record-new") {
          const names: (string | undefined)[] = [];
          let hasSiteArg = false;
          for (let f = 0; f < op.arguments.length; f++) {
            const argId = op.arguments[f];
            const name =
              argId === undefined ? undefined : valSiteName.get(argId);
            names.push(name);
            if (name !== undefined) hasSiteArg = true;
            recordSiteField(String(op.record) + ":" + String(f), name);
            const nested =
              argId === undefined ? undefined : valSiteTable.get(argId);
            if (nested !== undefined) recordNestedTable(op.record, f, nested);
          }
          if (hasSiteArg) valSiteTable.set(op.id, { record: op.record, names });
        }
      }
      const term = blk.terminator;
      if (
        (term.kind === "record" ||
          term.kind === "record-cell" ||
          term.kind === "cell") &&
        term.operation === "read"
      ) {
        curSlotStr.delete(term.slot);
        curSlotSite.delete(term.slot);
        curSlotTable.delete(term.slot);
        if (
          (term.kind === "record" || term.kind === "record-cell") &&
          siteFactoryFields.has(String(term.record) + ":" + String(term.field))
        )
          curSlotFactory.add(term.slot);
        else curSlotFactory.delete(term.slot);
      } else if (
        (term.kind === "record" || term.kind === "record-cell") &&
        term.operation !== "read"
      ) {
        const tbl = curSlotTable.get(term.slot);
        if (tbl !== undefined) recordNestedTable(term.record, term.field, tbl);
      }
      outStr.set(bid, curSlotStr);
      outSite.set(bid, curSlotSite);
      outTable.set(bid, curSlotTable);
      outFactory.set(bid, curSlotFactory);
    }
  }
  for (const fk of mutatedRecordFields) siteFieldName.delete(fk);
  if (writtenRecordFields.size > 0) {
    const staleKeys: string[] = [];
    for (const [key] of siteFieldName) {
      const arrow = key.indexOf("->");
      if (arrow > 0) {
        const parent = key.slice(0, arrow);
        const child = key.slice(arrow + 2);
        if (writtenRecordFields.has(parent) || mutatedRecordFields.has(child))
          staleKeys.push(key);
      }
    }
    for (const key of staleKeys) siteFieldName.delete(key);
  }
  return { mutatedRecordFields, siteFieldName, visited };
}

/** Property keys that cannot alias another distinct named property via an
 * inline `property-store` (which only writes/adds a single writable own data
 * property on a non-dictionary, non-prototype ordinary object). Excludes
 * `"length"`, `"__proto__"`, and canonical array-index strings. */
function isSafeDisambiguatedKey(key: string): boolean {
  if (key.length === 0 || key === "length" || key === "__proto__") return false;
  let allDigits = true;
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    if (code < 48 || code > 57) {
      allDigits = false;
      break;
    }
  }
  return !allDigits;
}

function storeConflictsWithLoad(
  storeKey: string | undefined,
  loadKey: string | undefined,
): boolean {
  if (storeKey === undefined || loadKey === undefined) return true;
  if (storeKey === loadKey) return true;
  // An inline `property-store` of a safe non-index, non-`"length"`,
  // non-`"__proto__"` own property (e.g. `obj.value = x`) cannot modify
  // another distinct safe key OR `"length"`.
  if (
    isSafeDisambiguatedKey(storeKey) &&
    (isSafeDisambiguatedKey(loadKey) || loadKey === "length")
  )
    return false;
  return true;
}

/** A pure, non-trapping expression traceable to loop-invariant slots. */
type InvariantExpr =
  | { readonly kind: "slot"; readonly slot: number; readonly type: ScalarType }
  | {
      readonly kind: "constant";
      readonly value: number | boolean;
    }
  | { readonly kind: "closure-env" }
  | { readonly kind: "function-env"; readonly callee: InvariantExpr }
  | {
      readonly kind: "record-read";
      readonly object: InvariantExpr;
      readonly record: number;
      readonly field: number;
      readonly fieldType: ScalarType;
      readonly proven: boolean;
    };

function exprKey(expr: InvariantExpr): string {
  switch (expr.kind) {
    case "slot":
      return "s" + String(expr.slot);
    case "constant": {
      const val = expr.value;
      return (
        "c" +
        (typeof val === "boolean" ? (val ? "true" : "false") : String(val))
      );
    }
    case "closure-env":
      return "ce";
    case "function-env":
      return "e(" + exprKey(expr.callee) + ")";
    case "record-read":
      return (
        "r(" +
        exprKey(expr.object) +
        "," +
        String(expr.record) +
        "," +
        String(expr.field) +
        ")"
      );
  }
}

interface GlobalCellOp {
  readonly kind: "global-cell";
  readonly id: number;
  readonly scope: number;
  readonly cache: number;
  readonly scopeRecord: number;
  readonly declarativeField: number;
  readonly objectField: number;
  readonly globalField: number;
  readonly globalRecord: number;
  readonly lexicalEpochField: number;
  readonly globalObjectField: number;
  readonly globalObjectRecord: number;
  readonly propertyEpochField: number;
  readonly cacheRecord: number;
  readonly cacheGlobalField: number;
  readonly cacheLexicalEpochField: number;
  readonly cacheObjectEpochField: number;
  readonly cacheCellField: number;
  readonly cellRecord?: number;
  readonly epochBoxRecord?: number;
  readonly epochRefField?: number;
  readonly epochValueField?: number;
  readonly epochField?: number;
  readonly start: number;
  readonly end: number;
}

function buildGlobalCellOp(
  t: GlobalCellOp,
  id: number,
  scope: number,
  cache: number,
  start: number,
  end: number,
): Instruction {
  const cellRecord = t.cellRecord;
  const epochBoxRecord = t.epochBoxRecord;
  if (epochBoxRecord !== undefined) {
    const epochRefField = t.epochRefField ?? 0;
    const epochValueField = t.epochValueField ?? 0;
    const epochField = t.epochField ?? 0;
    if (cellRecord !== undefined)
      return {
        kind: "global-cell",
        id,
        scope,
        cache,
        scopeRecord: t.scopeRecord,
        declarativeField: t.declarativeField,
        objectField: t.objectField,
        globalField: t.globalField,
        globalRecord: t.globalRecord,
        lexicalEpochField: t.lexicalEpochField,
        globalObjectField: t.globalObjectField,
        globalObjectRecord: t.globalObjectRecord,
        propertyEpochField: t.propertyEpochField,
        cacheRecord: t.cacheRecord,
        cacheGlobalField: t.cacheGlobalField,
        cacheLexicalEpochField: t.cacheLexicalEpochField,
        cacheObjectEpochField: t.cacheObjectEpochField,
        cacheCellField: t.cacheCellField,
        cellRecord,
        epochBoxRecord,
        epochRefField,
        epochValueField,
        epochField,
        start,
        end,
      };
    return {
      kind: "global-cell",
      id,
      scope,
      cache,
      scopeRecord: t.scopeRecord,
      declarativeField: t.declarativeField,
      objectField: t.objectField,
      globalField: t.globalField,
      globalRecord: t.globalRecord,
      lexicalEpochField: t.lexicalEpochField,
      globalObjectField: t.globalObjectField,
      globalObjectRecord: t.globalObjectRecord,
      propertyEpochField: t.propertyEpochField,
      cacheRecord: t.cacheRecord,
      cacheGlobalField: t.cacheGlobalField,
      cacheLexicalEpochField: t.cacheLexicalEpochField,
      cacheObjectEpochField: t.cacheObjectEpochField,
      cacheCellField: t.cacheCellField,
      epochBoxRecord,
      epochRefField,
      epochValueField,
      epochField,
      start,
      end,
    };
  }
  if (cellRecord !== undefined)
    return {
      kind: "global-cell",
      id,
      scope,
      cache,
      scopeRecord: t.scopeRecord,
      declarativeField: t.declarativeField,
      objectField: t.objectField,
      globalField: t.globalField,
      globalRecord: t.globalRecord,
      lexicalEpochField: t.lexicalEpochField,
      globalObjectField: t.globalObjectField,
      globalObjectRecord: t.globalObjectRecord,
      propertyEpochField: t.propertyEpochField,
      cacheRecord: t.cacheRecord,
      cacheGlobalField: t.cacheGlobalField,
      cacheLexicalEpochField: t.cacheLexicalEpochField,
      cacheObjectEpochField: t.cacheObjectEpochField,
      cacheCellField: t.cacheCellField,
      cellRecord,
      start,
      end,
    };
  return {
    kind: "global-cell",
    id,
    scope,
    cache,
    scopeRecord: t.scopeRecord,
    declarativeField: t.declarativeField,
    objectField: t.objectField,
    globalField: t.globalField,
    globalRecord: t.globalRecord,
    lexicalEpochField: t.lexicalEpochField,
    globalObjectField: t.globalObjectField,
    globalObjectRecord: t.globalObjectRecord,
    propertyEpochField: t.propertyEpochField,
    cacheRecord: t.cacheRecord,
    cacheGlobalField: t.cacheGlobalField,
    cacheLexicalEpochField: t.cacheLexicalEpochField,
    cacheObjectEpochField: t.cacheObjectEpochField,
    cacheCellField: t.cacheCellField,
    start,
    end,
  };
}

interface PropertyLoadOp {
  readonly kind: "property-load";
  readonly id: number;
  readonly object: number;
  readonly site: number;
  readonly record: number;
  readonly field: number;
  readonly count: number;
  readonly siteRecord: number;
  readonly siteField: number;
  readonly inherited: boolean;
  readonly entries: number;
  readonly epochRecord: number;
  readonly epochField: number;
  readonly spillRecord?: number;
  readonly spillField?: number;
  readonly spillOwnerRecord?: number;
  readonly spillOwnerField?: number;
  readonly start: number;
  readonly end: number;
}

interface ElementLengthOp {
  readonly kind: "element-length";
  readonly id: number;
  readonly object: number;
  readonly record: number;
  readonly field: number;
  readonly elementsRecord: number;
  readonly lengthField: number;
  readonly start: number;
  readonly end: number;
}

interface CachedGlobal {
  readonly key: string;
  readonly template: GlobalCellOp;
  readonly scope: InvariantExpr;
  readonly cache: InvariantExpr;
  readonly cellSlot: number;
  /** Optional cached `GlobalCell.value` field read when the loop reads the
   * cell's general value (enables chaining into `property-load`, e.g. Math.*). */
  cellRecord?: number;
  valueField?: number;
  valSlot?: number | undefined;
}

interface LoopStoreOp {
  readonly op: Instruction;
  readonly blockId: number;
  readonly key: string | undefined;
}

interface CachedProperty {
  readonly key: string;
  readonly template: PropertyLoadOp | undefined;
  readonly chainTemplate: GlobalChainOp | undefined;
  readonly lengthTemplate: ElementLengthOp | undefined;
  /** Either a direct loop-invariant general slot, a cold-written general slot
   * refreshed on every in-loop store, a cached global's valSlot, a parent
   * cached property's propSlot, or `-1` for a hoisted `global-chain`. */
  readonly objectSlot: number;
  readonly fromGlobal: CachedGlobal | undefined;
  readonly fromProp: CachedProperty | undefined;
  /** When `objectSlot` is written only on cold branches in the loop, the store
   * instructions after which `propSlot` must be refreshed. */
  readonly objectWriteOps: readonly Instruction[] | undefined;
  /** Conflicting `property-store` instructions inside the loop after which
   * `propSlot` must be refreshed. */
  readonly storeRefreshOps: readonly Instruction[];
  readonly propKey: string | undefined;
  readonly site: InvariantExpr | undefined;
  readonly propSlot: number;
}

interface CachedCalleeGuard {
  readonly cp: CachedProperty;
  readonly expectedCallee: InvariantExpr;
  readonly expectedOptionalRef: boolean;
  readonly matchSlot: number;
  readonly inlinedTarget: number;
  readonly guardEntryBlock: number;
  readonly propLoadIndex: number;
  readonly sideStores: readonly {
    readonly slot: number;
    readonly kind: "prop" | "none";
  }[];
}

interface LoopEpochSource {
  readonly epochBoxRecord: number;
  readonly epochValueField: number;
  readonly sourceExpr: InvariantExpr;
  readonly sourceRecord: number;
  readonly epochRefField: number;
}

interface LoopEpochGuard extends LoopEpochSource {
  readonly epochBoxSlot: number;
  readonly savedEpochSlot: number;
  readonly curEpochSlot: number;
}

function findLoopEpochSource(
  gMap: ReadonlyMap<string, CachedGlobal> | undefined,
): LoopEpochSource | undefined {
  if (gMap === undefined) return undefined;
  let source: LoopEpochSource | undefined;
  for (const [_k, g] of gMap) {
    const t = g.template;
    if (
      t.epochBoxRecord === undefined ||
      t.epochRefField === undefined ||
      t.epochValueField === undefined
    )
      return undefined;
    if (source === undefined)
      source = {
        epochBoxRecord: t.epochBoxRecord,
        epochValueField: t.epochValueField,
        sourceExpr: g.cache,
        sourceRecord: t.cacheRecord,
        epochRefField: t.epochRefField,
      };
  }
  return source;
}

function slotReadLaterInLoop(
  fn: FunctionIR,
  replaced: ReadonlyMap<number, Block>,
  loop: NaturalLoop,
  block: Block,
  afterIndex: number,
  slot: number,
  laterCache: Map<string, Set<number>>,
  loadedCache: Map<number, Set<number>>,
): boolean {
  for (let j = afterIndex + 1; j < block.instructions.length; j++) {
    const inst = block.instructions[j];
    if (inst !== undefined && inst.kind === "load" && inst.slot === slot)
      return true;
  }
  const cacheKey = String(loop.header) + "|" + String(block.id);
  let later = laterCache.get(cacheKey);
  if (later === undefined) {
    const set = new Set<number>();
    const worklist: number[] = [];
    const enqueueFrom = (bid: number): void => {
      const blk = replaced.get(bid) ?? fn.blocks[bid];
      if (blk === undefined) return;
      for (const next of blockSuccessors(blk)) {
        if (
          next !== undefined &&
          next !== loop.header &&
          loop.body.has(next) &&
          !set.has(next)
        ) {
          set.add(next);
          worklist.push(next);
        }
      }
      const handler = blk.exception?.target;
      if (
        handler !== undefined &&
        handler !== loop.header &&
        loop.body.has(handler) &&
        !set.has(handler)
      ) {
        set.add(handler);
        worklist.push(handler);
      }
    };
    enqueueFrom(block.id);
    for (let i = 0; i < worklist.length; i++) {
      const cur = worklist[i];
      if (cur !== undefined) enqueueFrom(cur);
    }
    later = set;
    laterCache.set(cacheKey, set);
  }
  for (const bid of later) {
    let loaded = loadedCache.get(bid);
    if (loaded === undefined) {
      loaded = new Set<number>();
      const blk = replaced.get(bid) ?? fn.blocks[bid];
      if (blk !== undefined)
        for (const inst of blk.instructions)
          if (inst !== undefined && inst.kind === "load") loaded.add(inst.slot);
      loadedCache.set(bid, loaded);
    }
    if (loaded.has(slot)) return true;
  }
  return false;
}

function appendEpochReadBlock(
  added: Block[],
  allocBlock: () => number,
  allocValue: () => number,
  blockId: number,
  prefix: Instruction[],
  objectSlot: number,
  record: number,
  field: number,
  destSlot: number,
  consequent: number,
): void {
  const boxVal = allocValue();
  const trapId = allocBlock();
  prefix.push({ kind: "load", id: boxVal, slot: objectSlot, start: 0, end: 0 });
  added.push({
    id: blockId,
    instructions: prefix,
    terminator: {
      kind: "record",
      operation: "read",
      object: boxVal,
      record,
      field,
      slot: destSlot,
      consequent,
      alternate: trapId,
      start: 0,
      end: 0,
    },
  });
  added.push({
    id: trapId,
    instructions: [],
    terminator: { kind: "trap", start: 0, end: 0 },
  });
}

function buildEpochPreheader(
  guard: LoopEpochGuard,
  continuation: number,
  slots: ScalarType[],
  added: Block[],
  allocBlock: () => number,
  allocValue: () => number,
  directlyProven: (
    expr: InvariantExpr & { readonly kind: "record-read" },
  ) => boolean,
): number {
  const entryId = allocBlock();
  let curId = entryId;
  let curOps: Instruction[] = [];
  function emitExpr(expr: InvariantExpr): number {
    switch (expr.kind) {
      case "slot": {
        const id = allocValue();
        curOps.push({ kind: "load", id, slot: expr.slot, start: 0, end: 0 });
        return id;
      }
      case "constant": {
        const id = allocValue();
        curOps.push({
          kind: "constant",
          id,
          value: expr.value,
          start: 0,
          end: 0,
        });
        return id;
      }
      case "closure-env": {
        const id = allocValue();
        curOps.push({ kind: "closure-environment", id, start: 0, end: 0 });
        return id;
      }
      case "function-env": {
        const callee = emitExpr(expr.callee);
        const id = allocValue();
        curOps.push({
          kind: "function-environment",
          id,
          callee,
          start: 0,
          end: 0,
        });
        return id;
      }
      case "record-read": {
        const object = emitExpr(expr.object);
        if (directlyProven(expr)) {
          const id = allocValue();
          curOps.push({
            kind: "record-read",
            id,
            object,
            record: expr.record,
            field: expr.field,
            start: 0,
            end: 0,
          });
          return id;
        }
        const tmpSlot = slots.length;
        slots.push(expr.fieldType);
        const nextId = allocBlock();
        const trapId = allocBlock();
        added.push({
          id: curId,
          instructions: curOps,
          terminator: {
            kind: "record",
            operation: "read",
            object,
            record: expr.record,
            field: expr.field,
            slot: tmpSlot,
            consequent: nextId,
            alternate: trapId,
            start: 0,
            end: 0,
          },
        });
        added.push({
          id: trapId,
          instructions: [],
          terminator: { kind: "trap", start: 0, end: 0 },
        });
        curId = nextId;
        curOps = [];
        const loaded = allocValue();
        curOps.push({
          kind: "load",
          id: loaded,
          slot: tmpSlot,
          start: 0,
          end: 0,
        });
        return loaded;
      }
    }
  }
  const sourceObj = emitExpr(guard.sourceExpr);
  const readEpochId = allocBlock();
  const trap1 = allocBlock();
  added.push({
    id: curId,
    instructions: curOps,
    terminator: {
      kind: "record",
      operation: "read",
      object: sourceObj,
      record: guard.sourceRecord,
      field: guard.epochRefField,
      slot: guard.epochBoxSlot,
      consequent: readEpochId,
      alternate: trap1,
      start: 0,
      end: 0,
    },
  });
  added.push({
    id: trap1,
    instructions: [],
    terminator: { kind: "trap", start: 0, end: 0 },
  });
  appendEpochReadBlock(
    added,
    allocBlock,
    allocValue,
    readEpochId,
    [],
    guard.epochBoxSlot,
    guard.epochBoxRecord,
    guard.epochValueField,
    guard.savedEpochSlot,
    continuation,
  );
  return entryId;
}

function buildEpochLatchBlocks(
  guard: LoopEpochGuard,
  dirtySlot: number,
  latchRefreshEntry: number,
  loopHeader: number,
  added: Block[],
  allocBlock: () => number,
  allocValue: () => number,
): number {
  const latchClearId = allocBlock();
  const clearVal = allocValue();
  appendEpochReadBlock(
    added,
    allocBlock,
    allocValue,
    latchClearId,
    [
      { kind: "constant", id: clearVal, value: false, start: 0, end: 0 },
      { kind: "store", slot: dirtySlot, value: clearVal, start: 0, end: 0 },
    ],
    guard.epochBoxSlot,
    guard.epochBoxRecord,
    guard.epochValueField,
    guard.savedEpochSlot,
    latchRefreshEntry,
  );
  const latchCheckId = allocBlock();
  const epochReadId = allocBlock();
  const epochCmpId = allocBlock();
  const isDirtyVal = allocValue();
  added.push({
    id: latchCheckId,
    instructions: [
      { kind: "load", id: isDirtyVal, slot: dirtySlot, start: 0, end: 0 },
    ],
    terminator: {
      kind: "branch",
      condition: isDirtyVal,
      consequent: latchClearId,
      alternate: epochReadId,
      start: 0,
      end: 0,
    },
  });
  appendEpochReadBlock(
    added,
    allocBlock,
    allocValue,
    epochReadId,
    [],
    guard.epochBoxSlot,
    guard.epochBoxRecord,
    guard.epochValueField,
    guard.curEpochSlot,
    epochCmpId,
  );
  const curVal = allocValue();
  const savedVal = allocValue();
  const changedVal = allocValue();
  added.push({
    id: epochCmpId,
    instructions: [
      { kind: "load", id: curVal, slot: guard.curEpochSlot, start: 0, end: 0 },
      {
        kind: "load",
        id: savedVal,
        slot: guard.savedEpochSlot,
        start: 0,
        end: 0,
      },
      {
        kind: "binary",
        id: changedVal,
        operator: "!==",
        left: curVal,
        right: savedVal,
        start: 0,
        end: 0,
      },
    ],
    terminator: {
      kind: "branch",
      condition: changedVal,
      consequent: latchClearId,
      alternate: loopHeader,
      start: 0,
      end: 0,
    },
  });
  return latchCheckId;
}

interface LoopInfo {
  readonly preheader: Block;
  readonly invalidatingOps: ReadonlySet<Instruction>;
  readonly invalidatingTerminators: ReadonlySet<number>;
  readonly invalidatingBlocks: ReadonlySet<number>;
  /** Direct `property-store` instructions in the loop (disambiguated by static
   * property name; never invalidate `global-cell` because `global-cell` only
   * caches on `internalDictionary` global objects where `property-store`
   * always misses). */
  readonly storeOps: readonly LoopStoreOp[];
  readonly writtenSlots: ReadonlySet<number>;
  /** For slots written by exactly one `store` instruction in the loop (and no
   * terminator writes), maps `slot -> stored SSA value id`. */
  readonly singleStoreValue: ReadonlyMap<number, number>;
  /** Location of the single in-loop `store` for each key of `singleStoreValue`. */
  readonly singleStoreLoc: ReadonlyMap<
    number,
    { readonly blockId: number; readonly index: number }
  >;
  /** For slots written by exactly one `record` read terminator in the loop
   * (and no other writes), maps `slot -> { object, record, field }`. */
  readonly singleRecordRead: ReadonlyMap<
    number,
    { readonly object: number; readonly record: number; readonly field: number }
  >;
}

interface GlobalCountEntry {
  count: number;
  template: GlobalCellOp;
  scope: InvariantExpr;
  cache: InvariantExpr;
}

interface PropCountEntry {
  count: number;
  template: PropertyLoadOp | undefined;
  chainTemplate: GlobalChainOp | undefined;
  lengthTemplate: ElementLengthOp | undefined;
  objectSlot: number;
  fromGlobal: CachedGlobal | undefined;
  fromProp: CachedProperty | undefined;
  objectWriteOps: readonly Instruction[] | undefined;
  storeRefreshOps: readonly Instruction[];
  propKey: string | undefined;
  site: InvariantExpr | undefined;
}

interface InitEdge {
  readonly from: number;
  readonly exceptional: boolean;
  readonly excSlot: number | undefined;
  readonly termReadSlot: number | undefined;
}

interface RefreshSet {
  readonly globals: CachedGlobal[];
  readonly props: CachedProperty[];
  readonly seenGlobals: Set<CachedGlobal>;
  readonly seenProps: Set<CachedProperty>;
}

interface CacheBudgetState {
  visited: number;
  effectBudgetExhausted: boolean;
}

function calleeMayWriteRecordFor(
  module: ModuleIR,
  targetId: number,
  recId: number,
  memo: Map<string, number>,
  budget: number,
  budgetState: CacheBudgetState,
): boolean {
  const mKey = String(targetId) + ":" + String(recId);
  const cached = memo.get(mKey);
  if (cached === 1) return false;
  if (cached === 2) return true;
  if (cached === 0) return false;
  const target = module.functions[targetId];
  if (target === undefined || target.import === true) {
    memo.set(mKey, 2);
    return true;
  }
  memo.set(mKey, 0);
  const directCallees: number[] = [];
  for (const blk of target.blocks) {
    if (blk === undefined) continue;
    if (++budgetState.visited > budget) {
      budgetState.effectBudgetExhausted = true;
      memo.set(mKey, 2);
      return true;
    }
    const term = blk.terminator;
    if (
      (term.kind === "record" || term.kind === "record-cell") &&
      term.operation !== "read" &&
      term.record === recId
    ) {
      memo.set(mKey, 2);
      return true;
    }
    for (const op of blk.instructions) {
      if (op === undefined) continue;
      if (
        op.kind === "call-indirect" ||
        op.kind === "host-call" ||
        (op.kind === "record-slot-write" && op.record === recId) ||
        (op.kind === "c-call" && op.call.mayCallback === true)
      ) {
        memo.set(mKey, 2);
        return true;
      }
      if (op.kind === "call") directCallees.push(op.target);
    }
  }
  for (const c of directCallees) {
    if (calleeMayWriteRecordFor(module, c, recId, memo, budget, budgetState)) {
      memo.set(mKey, 2);
      return true;
    }
  }
  memo.set(mKey, 1);
  return false;
}

interface SelectElementLengthContext {
  readonly fn: FunctionIR;
  readonly module: ModuleIR;
  readonly loops: readonly NaturalLoop[];
  readonly slots: ScalarType[];
  readonly definitions: Map<number, Instruction>;
  readonly predecessors: Map<number, number[]>;
  readonly budget: number;
  readonly budgetState: CacheBudgetState;
  readonly recordWriteCalleeMemo: Map<string, number>;
  readonly selectedProps: Map<NaturalLoop, Map<string, CachedProperty>>;
  readonly propOpTarget: Map<
    PropertyLoadOp | GlobalChainOp | ElementLengthOp,
    { readonly loop: NaturalLoop; readonly key: string }
  >;
  readonly inspectLoop: (loop: NaturalLoop) => LoopInfo | undefined;
  readonly isSlotInitAtExit: (blockId: number, slot: number) => boolean;
  readonly resolveInvariantGeneralSlot: (
    block: Block,
    op: Instruction,
    slot: number,
    info: LoopInfo,
  ) => number | undefined;
  readonly reachingCachedGlobal: (
    block: Block,
    op: Instruction,
    slot: number,
    loop: NaturalLoop,
    info: LoopInfo,
  ) => CachedGlobal | undefined;
  readonly hasCleanIteration: (
    loop: NaturalLoop,
    blockers: Set<number>,
  ) => boolean;
}

function selectElementLengthCaches(ctx: SelectElementLengthContext): void {
  const {
    fn,
    module,
    loops,
    slots,
    definitions,
    predecessors,
    budget,
    budgetState,
    recordWriteCalleeMemo,
    selectedProps,
    propOpTarget,
    inspectLoop,
    isSlotInitAtExit,
    resolveInvariantGeneralSlot,
    reachingCachedGlobal,
    hasCleanIteration,
  } = ctx;
  for (const loop of loops) {
    if (loop === undefined) continue;
    const info = inspectLoop(loop);
    if (info === undefined) continue;
    const existingChosen = selectedProps.get(loop);
    const propIdToCp = new Map<number, CachedProperty>();
    if (existingChosen !== undefined) {
      for (const id of loop.body) {
        const b = fn.blocks[id];
        if (b === undefined) continue;
        for (const op of b.instructions) {
          if (op === undefined || op.kind !== "property-load") continue;
          const target = propOpTarget.get(op);
          if (target !== undefined && target.loop === loop) {
            const cp = existingChosen.get(target.key);
            if (cp !== undefined && cp.lengthTemplate === undefined)
              propIdToCp.set(op.id, cp);
          }
        }
      }
    }
    function predWritesSlotFromAnyProp(
      pred: Block,
      slot: number,
      depth: number = 0,
    ): CachedProperty | undefined {
      if (
        depth > 3 ||
        info === undefined ||
        info.invalidatingBlocks.has(pred.id)
      )
        return undefined;
      const pTerm = pred.terminator;
      if (
        pTerm.kind !== "jump" &&
        pTerm.kind !== "branch" &&
        pTerm.kind !== "record"
      )
        return undefined;
      let curSlot = slot;
      for (let i = pred.instructions.length - 1; i >= 0; i--) {
        const prev = pred.instructions[i];
        if (
          prev === undefined ||
          prev.kind !== "store" ||
          prev.slot !== curSlot
        )
          continue;
        const direct = propIdToCp.get(prev.value);
        if (direct !== undefined) return direct;
        const valDef = definitions.get(prev.value);
        if (valDef !== undefined && valDef.kind === "load") {
          curSlot = valDef.slot;
          continue;
        }
        return undefined;
      }
      const preds = predecessors.get(pred.id);
      if (preds !== undefined && preds.length === 1) {
        const prevId = preds[0];
        if (prevId !== undefined && loop.body.has(prevId)) {
          const prevBlock = fn.blocks[prevId];
          if (prevBlock !== undefined)
            return predWritesSlotFromAnyProp(prevBlock, curSlot, depth + 1);
        }
      }
      return undefined;
    }
    function reachingAnyCachedProp(
      block: Block,
      op: Instruction,
      slot: number,
    ): CachedProperty | undefined {
      if (propIdToCp.size === 0 || info === undefined) return undefined;
      let curSlot = slot;
      let startIdx = -1;
      for (let i = 0; i < block.instructions.length; i++) {
        if (block.instructions[i] === op) {
          startIdx = i - 1;
          break;
        }
      }
      if (startIdx < 0) return undefined;
      for (let i = startIdx; i >= 0; i--) {
        const prev = block.instructions[i];
        if (
          prev === undefined ||
          prev.kind !== "store" ||
          prev.slot !== curSlot
        )
          continue;
        const direct = propIdToCp.get(prev.value);
        if (direct !== undefined) return direct;
        const valDef = definitions.get(prev.value);
        if (valDef !== undefined && valDef.kind === "load") {
          curSlot = valDef.slot;
          continue;
        }
        return undefined;
      }
      const preds = predecessors.get(block.id);
      if (preds !== undefined && preds.length > 0 && preds.length <= 2) {
        let matched: CachedProperty | undefined;
        let allMatch = true;
        for (const pId of preds) {
          if (pId === undefined || !loop.body.has(pId)) {
            allMatch = false;
            break;
          }
          const pBlock = fn.blocks[pId];
          if (pBlock === undefined) {
            allMatch = false;
            break;
          }
          const found = predWritesSlotFromAnyProp(pBlock, curSlot);
          if (found === undefined) {
            allMatch = false;
            break;
          }
          if (matched === undefined) matched = found;
          else if (matched !== found) {
            allMatch = false;
            break;
          }
        }
        if (allMatch && matched !== undefined) return matched;
      }
      return undefined;
    }
    const lenCounts = new Map<string, PropCountEntry>();
    const lenTargets: { readonly op: ElementLengthOp; readonly key: string }[] =
      [];
    for (const id of loop.body) {
      const b = fn.blocks[id];
      if (b === undefined) continue;
      for (const op of b.instructions) {
        if (op === undefined || op.kind !== "element-length") continue;
        if (propOpTarget.has(op)) continue;
        let objSlot = -1;
        let fromGlobal: CachedGlobal | undefined = undefined;
        let fromProp: CachedProperty | undefined = undefined;
        let objectWriteOps: readonly Instruction[] | undefined = undefined;
        const objDef = definitions.get(op.object);
        if (objDef === undefined) continue;
        const directCp = propIdToCp.get(op.object);
        if (directCp !== undefined) {
          fromProp = directCp;
          objSlot = directCp.propSlot;
          objectWriteOps = directCp.objectWriteOps;
        } else if (
          objDef.kind === "load" &&
          fn.slots[objDef.slot] === "general"
        ) {
          const outerCp = reachingAnyCachedProp(b, op, objDef.slot);
          if (outerCp !== undefined) {
            fromProp = outerCp;
            objSlot = outerCp.propSlot;
            objectWriteOps = outerCp.objectWriteOps;
          } else if (!info.writtenSlots.has(objDef.slot)) {
            if (!isSlotInitAtExit(info.preheader.id, objDef.slot)) continue;
            objSlot = objDef.slot;
          } else {
            const resolvedRoot = resolveInvariantGeneralSlot(
              b,
              op,
              objDef.slot,
              info,
            );
            if (resolvedRoot !== undefined) {
              if (!isSlotInitAtExit(info.preheader.id, resolvedRoot)) continue;
              objSlot = resolvedRoot;
            } else {
              const cg = reachingCachedGlobal(b, op, objDef.slot, loop, info);
              const cgValSlot = cg !== undefined ? cg.valSlot : undefined;
              if (cg !== undefined && cgValSlot !== undefined) {
                fromGlobal = cg;
                objSlot = cgValSlot;
              } else {
                continue;
              }
            }
          }
        } else {
          continue;
        }
        const combinedBlockers = new Set<number>();
        for (const blk of info.invalidatingBlocks) combinedBlockers.add(blk);
        const storeRefreshSet = new Set<Instruction>();
        const storeRefreshOps: Instruction[] = [];
        for (const s of info.storeOps) {
          let conflicts = storeConflictsWithLoad(s.key, "length");
          let anc: CachedProperty | undefined = fromProp;
          while (anc !== undefined && !conflicts) {
            if (storeConflictsWithLoad(s.key, anc.propKey)) conflicts = true;
            anc = anc.fromProp;
          }
          if (conflicts) {
            combinedBlockers.add(s.blockId);
            if (!storeRefreshSet.has(s.op)) {
              storeRefreshSet.add(s.op);
              storeRefreshOps.push(s.op);
            }
          }
        }
        if (objectWriteOps !== undefined) {
          for (const wOp of objectWriteOps) {
            for (const bId of loop.body) {
              const blk = fn.blocks[bId];
              if (blk !== undefined && blk.instructions.includes(wOp)) {
                combinedBlockers.add(bId);
                break;
              }
            }
          }
        }
        // Check for in-loop writes to `op.elementsRecord` (e.g. inline
        // `array.push` or a helper mutating array length) without polluting
        // shared `watchedRecords`. Inline terminator writes reject hoisting;
        // cold non-invalidating calls are added to `storeRefreshOps`.
        let unsafeElementsWrite = false;
        for (const bId of loop.body) {
          const blk = fn.blocks[bId];
          if (blk === undefined) continue;
          const bTerm = blk.terminator;
          if (
            (bTerm.kind === "record" || bTerm.kind === "record-cell") &&
            bTerm.operation !== "read" &&
            bTerm.record === op.elementsRecord
          ) {
            if (!info.invalidatingTerminators.has(bId)) {
              unsafeElementsWrite = true;
              break;
            }
          }
          for (const bOp of blk.instructions) {
            if (bOp === undefined) continue;
            if (
              bOp.kind === "record-slot-write" &&
              bOp.record === op.elementsRecord
            ) {
              combinedBlockers.add(bId);
              if (!storeRefreshSet.has(bOp)) {
                storeRefreshSet.add(bOp);
                storeRefreshOps.push(bOp);
              }
            } else if (
              bOp.kind === "call" &&
              !info.invalidatingOps.has(bOp) &&
              calleeMayWriteRecordFor(
                module,
                bOp.target,
                op.elementsRecord,
                recordWriteCalleeMemo,
                budget,
                budgetState,
              )
            ) {
              combinedBlockers.add(bId);
              if (!storeRefreshSet.has(bOp)) {
                storeRefreshSet.add(bOp);
                storeRefreshOps.push(bOp);
              }
            }
          }
        }
        if (unsafeElementsWrite) continue;
        if (!hasCleanIteration(loop, combinedBlockers)) continue;
        const key =
          "len|" +
          String(objSlot) +
          "|" +
          String(op.record) +
          "|" +
          String(op.field) +
          "|" +
          String(op.elementsRecord) +
          "|" +
          String(op.lengthField);
        const existing = lenCounts.get(key);
        if (existing === undefined) {
          lenCounts.set(key, {
            count: 1,
            template: undefined,
            chainTemplate: undefined,
            lengthTemplate: op,
            objectSlot: objSlot,
            fromGlobal,
            fromProp,
            objectWriteOps,
            storeRefreshOps,
            propKey: "length",
            site: undefined,
          });
        } else {
          existing.count++;
        }
        lenTargets.push({ op, key });
      }
    }
    if (lenCounts.size > 0) {
      let chosen = selectedProps.get(loop);
      if (chosen === undefined) {
        chosen = new Map<string, CachedProperty>();
        selectedProps.set(loop, chosen);
      }
      const entries: { readonly key: string; readonly item: PropCountEntry }[] =
        [];
      for (const [k, v] of lenCounts) entries.push({ key: k, item: v });
      entries.sort((a, b) => b.item.count - a.item.count);
      const remaining = maxCachedPropertiesPerLoop + 4 - chosen.size;
      const limit = Math.max(0, Math.min(entries.length, remaining));
      for (let i = 0; i < limit; i++) {
        const pair = entries[i];
        if (pair === undefined) continue;
        const propSlot = slots.length;
        slots.push("general");
        chosen.set(pair.key, {
          key: pair.key,
          template: undefined,
          chainTemplate: undefined,
          lengthTemplate: pair.item.lengthTemplate,
          objectSlot: pair.item.objectSlot,
          fromGlobal: pair.item.fromGlobal,
          fromProp: pair.item.fromProp,
          objectWriteOps: pair.item.objectWriteOps,
          storeRefreshOps: pair.item.storeRefreshOps,
          propKey: pair.item.propKey,
          site: undefined,
          propSlot,
        });
      }
      for (const t of lenTargets) {
        if (chosen.has(t.key)) propOpTarget.set(t.op, { loop, key: t.key });
      }
    }
  }
}

interface SelectCalleeGuardsContext {
  readonly fn: FunctionIR;
  readonly module: ModuleIR;
  readonly slots: ScalarType[];
  readonly definitions: Map<number, Instruction>;
  readonly calleeCacheRecords: Set<number>;
  readonly selectedProps: Map<NaturalLoop, Map<string, CachedProperty>>;
  readonly loopInfo: Map<NaturalLoop, LoopInfo | undefined>;
  readonly propOpTarget: Map<
    PropertyLoadOp | GlobalChainOp | ElementLengthOp,
    { readonly loop: NaturalLoop; readonly key: string }
  >;
  readonly recordWriteCalleeMemo: Map<string, number>;
  readonly budget: number;
  readonly budgetState: CacheBudgetState;
  readonly traceInvariant: (
    valueId: number,
    info: LoopInfo,
    allowSlot: boolean,
  ) => InvariantExpr | undefined;
  readonly exprInitAtExit: (blockId: number, expr: InvariantExpr) => boolean;
  readonly cpCalleeGuards: Map<CachedProperty, CachedCalleeGuard[]>;
  readonly selectedCalleeGuards: CachedCalleeGuard[];
}

function selectCalleeGuards(ctx: SelectCalleeGuardsContext): void {
  const {
    fn,
    module,
    slots,
    definitions,
    calleeCacheRecords,
    selectedProps,
    loopInfo,
    propOpTarget,
    recordWriteCalleeMemo,
    budget,
    budgetState,
    traceInvariant,
    exprInitAtExit,
    cpCalleeGuards,
    selectedCalleeGuards,
  } = ctx;
  const splitGuardBlocks = new Set<number>();
  const slotLoadBlocks = new Map<number, Set<number>>();
  for (const b of fn.blocks) {
    if (b === undefined) continue;
    for (const op of b.instructions) {
      if (op !== undefined && op.kind === "load") {
        let set = slotLoadBlocks.get(op.slot);
        if (set === undefined) {
          set = new Set<number>();
          slotLoadBlocks.set(op.slot, set);
        }
        set.add(b.id);
      }
    }
  }
  function traceCalleeExpr(
    valueId: number,
    loop: NaturalLoop,
    info: LoopInfo,
  ):
    | {
        readonly expr: InvariantExpr;
        readonly optionalRef: boolean;
      }
    | undefined {
    const def = definitions.get(valueId);
    if (def === undefined) return undefined;
    if (def.kind === "record-read" && calleeCacheRecords.has(def.record)) {
      const field = module.records?.[def.record]?.fields[def.field];
      if (
        field !== undefined &&
        (field.type === "reference" || field.type === "optional-reference")
      ) {
        let recMutated = false;
        for (const bId of loop.body) {
          const blk = fn.blocks[bId];
          if (blk === undefined) continue;
          const bTerm = blk.terminator;
          if (
            (bTerm.kind === "record" || bTerm.kind === "record-cell") &&
            bTerm.operation !== "read" &&
            bTerm.record === def.record &&
            !info.invalidatingTerminators.has(bId)
          ) {
            recMutated = true;
            break;
          }
          for (const bOp of blk.instructions) {
            if (bOp === undefined) continue;
            if (
              (bOp.kind === "record-slot-write" && bOp.record === def.record) ||
              (bOp.kind === "call" &&
                !info.invalidatingOps.has(bOp) &&
                calleeMayWriteRecordFor(
                  module,
                  bOp.target,
                  def.record,
                  recordWriteCalleeMemo,
                  budget,
                  budgetState,
                ))
            ) {
              recMutated = true;
              break;
            }
          }
          if (recMutated) break;
        }
        const objExpr = recMutated
          ? undefined
          : traceInvariant(def.object, info, true);
        if (objExpr !== undefined) {
          return {
            expr: {
              kind: "record-read",
              object: objExpr,
              record: def.record,
              field: def.field,
              fieldType: field.type,
              proven: true,
            },
            optionalRef: field.type === "optional-reference",
          };
        }
      }
    }
    const inv = traceInvariant(valueId, info, false);
    if (inv === undefined) return undefined;
    let t: ScalarType | undefined;
    if (inv.kind === "slot") t = inv.type;
    else if (inv.kind === "record-read") t = inv.fieldType;
    if (t === "reference" || t === "optional-reference") {
      return { expr: inv, optionalRef: t === "optional-reference" };
    }
    return undefined;
  }
  for (const [loop, chosen] of selectedProps) {
    const info = loopInfo.get(loop);
    if (info === undefined) continue;
    for (const blockId of loop.body) {
      if (splitGuardBlocks.has(blockId)) continue;
      const startBlock = fn.blocks[blockId];
      if (startBlock === undefined) continue;
      for (let opIdx = 0; opIdx < startBlock.instructions.length; opIdx++) {
        const op = startBlock.instructions[opIdx];
        if (op === undefined || op.kind !== "property-load") continue;
        const target = propOpTarget.get(op);
        if (target === undefined || target.loop !== loop) continue;
        const cp = chosen.get(target.key);
        if (cp === undefined || cp.template === undefined) continue;
        // Walk forward from `op` along the hit path of the callee-identity guard.
        const propVals = new Set<number>();
        propVals.add(op.id);
        const propSlots = new Set<number>();
        const noneVals = new Set<number>();
        const noneSlots = new Set<number>();
        const nullRefVals = new Set<number>();
        const refVals = new Set<number>();
        const optRefVals = new Set<number>();
        const refSlots = new Set<number>();
        const optRefSlots = new Set<number>();
        const sideStores: {
          readonly slot: number;
          readonly kind: "prop" | "none";
        }[] = [];
        const tempNonGeneralStores = new Set<number>();
        const visitedBlocks = new Set<number>();
        let curBlock: Block = startBlock;
        let scanStart = opIdx + 1;
        let matched:
          | {
              readonly expectedCallee: InvariantExpr;
              readonly expectedOptionalRef: boolean;
              readonly inlinedTarget: number;
            }
          | undefined;
        let ok = true;
        for (let step = 0; step < 6 && ok && matched === undefined; step++) {
          if (
            visitedBlocks.has(curBlock.id) ||
            !loop.body.has(curBlock.id) ||
            info.invalidatingBlocks.has(curBlock.id) ||
            curBlock.exception !== startBlock.exception
          ) {
            ok = false;
            break;
          }
          visitedBlocks.add(curBlock.id);
          let absTestId = -1;
          let objTestId = -1;
          let nonNullTestId = -1;
          let nullTestId = -1;
          let calleeEqId = -1;
          let calleeEqOther = -1;
          for (let i = scanStart; i < curBlock.instructions.length; i++) {
            const inst = curBlock.instructions[i];
            if (inst === undefined) {
              ok = false;
              break;
            }
            if (inst.kind === "general-none") {
              noneVals.add(inst.id);
            } else if (inst.kind === "reference-none") {
              nullRefVals.add(inst.id);
            } else if (inst.kind === "load") {
              if (propSlots.has(inst.slot)) propVals.add(inst.id);
              else if (noneSlots.has(inst.slot)) noneVals.add(inst.id);
              else if (refSlots.has(inst.slot)) refVals.add(inst.id);
              else if (optRefSlots.has(inst.slot)) optRefVals.add(inst.id);
            } else if (inst.kind === "store") {
              if (
                propVals.has(inst.value) &&
                fn.slots[inst.slot] === "general"
              ) {
                propSlots.add(inst.slot);
                noneSlots.delete(inst.slot);
                sideStores.push({ slot: inst.slot, kind: "prop" });
              } else if (
                noneVals.has(inst.value) &&
                fn.slots[inst.slot] === "general"
              ) {
                propSlots.delete(inst.slot);
                noneSlots.add(inst.slot);
                sideStores.push({ slot: inst.slot, kind: "none" });
              } else if (refVals.has(inst.value)) {
                refSlots.add(inst.slot);
                tempNonGeneralStores.add(inst.slot);
              } else if (optRefVals.has(inst.value)) {
                optRefSlots.add(inst.slot);
                tempNonGeneralStores.add(inst.slot);
              } else {
                ok = false;
                break;
              }
            } else if (inst.kind === "general-is") {
              if (inst.type === "absent" && propVals.has(inst.value))
                absTestId = inst.id;
              else if (inst.type === "object" && propVals.has(inst.value))
                objTestId = inst.id;
              else {
                ok = false;
                break;
              }
            } else if (
              inst.kind === "general-value" &&
              inst.type === "reference" &&
              propVals.has(inst.value)
            ) {
              refVals.add(inst.id);
            } else if (
              inst.kind === "reference-wrap" &&
              refVals.has(inst.value)
            ) {
              optRefVals.add(inst.id);
            } else if (
              inst.kind === "reference-value" &&
              optRefVals.has(inst.value)
            ) {
              refVals.add(inst.id);
            } else if (
              inst.kind === "closure-environment" ||
              inst.kind === "function-environment" ||
              inst.kind === "record-read"
            ) {
              // Pure invariant callee-table reads feeding `===`.
            } else if (
              inst.kind === "binary" &&
              (inst.operator === "===" || inst.operator === "!==")
            ) {
              const lRef = refVals.has(inst.left) || optRefVals.has(inst.left);
              const rRef =
                refVals.has(inst.right) || optRefVals.has(inst.right);
              const lNull = nullRefVals.has(inst.left);
              const rNull = nullRefVals.has(inst.right);
              if ((lRef && rNull) || (rRef && lNull)) {
                if (inst.operator === "!==") nonNullTestId = inst.id;
                else nullTestId = inst.id;
              } else if (inst.operator === "===" && lRef !== rRef) {
                calleeEqId = inst.id;
                calleeEqOther = lRef ? inst.right : inst.left;
              } else {
                ok = false;
                break;
              }
            } else {
              ok = false;
              break;
            }
          }
          if (!ok) break;
          const term = curBlock.terminator;
          if (term.kind === "jump") {
            const nextBlk = fn.blocks[term.target];
            if (nextBlk === undefined) {
              ok = false;
              break;
            }
            curBlock = nextBlk;
            scanStart = 0;
          } else if (term.kind === "branch") {
            if (term.condition === absTestId) {
              const nextBlk = fn.blocks[term.alternate];
              if (nextBlk === undefined) {
                ok = false;
                break;
              }
              curBlock = nextBlk;
              scanStart = 0;
            } else if (
              term.condition === objTestId ||
              term.condition === nonNullTestId
            ) {
              const nextBlk = fn.blocks[term.consequent];
              if (nextBlk === undefined) {
                ok = false;
                break;
              }
              curBlock = nextBlk;
              scanStart = 0;
            } else if (term.condition === nullTestId) {
              const nextBlk = fn.blocks[term.alternate];
              if (nextBlk === undefined) {
                ok = false;
                break;
              }
              curBlock = nextBlk;
              scanStart = 0;
            } else if (term.condition === calleeEqId && calleeEqOther >= 0) {
              const traced = traceCalleeExpr(calleeEqOther, loop, info);
              if (
                traced !== undefined &&
                exprInitAtExit(info.preheader.id, traced.expr) &&
                term.consequent !== startBlock.id &&
                loop.body.has(term.consequent)
              ) {
                matched = {
                  expectedCallee: traced.expr,
                  expectedOptionalRef: traced.optionalRef,
                  inlinedTarget: term.consequent,
                };
              } else {
                ok = false;
              }
            } else {
              ok = false;
            }
          } else {
            ok = false;
          }
        }
        if (matched !== undefined) {
          // Verify no skipped temp non-general store is read on any path
          // reachable from `inlinedTarget` (before exiting the loop).
          let tempSafe = true;
          if (tempNonGeneralStores.size > 0) {
            const reachFromInlined = new Set<number>();
            const rq: number[] = [matched.inlinedTarget];
            reachFromInlined.add(matched.inlinedTarget);
            for (let ri = 0; ri < rq.length; ri++) {
              const rId = rq[ri];
              if (rId === undefined) continue;
              const rBlk = fn.blocks[rId];
              if (rBlk === undefined) continue;
              for (const sId of blockSuccessors(rBlk)) {
                if (
                  sId !== undefined &&
                  !reachFromInlined.has(sId) &&
                  !visitedBlocks.has(sId)
                ) {
                  reachFromInlined.add(sId);
                  rq.push(sId);
                }
              }
              const rExc = rBlk.exception;
              if (
                rExc !== undefined &&
                !reachFromInlined.has(rExc.target) &&
                !visitedBlocks.has(rExc.target)
              ) {
                reachFromInlined.add(rExc.target);
                rq.push(rExc.target);
              }
            }
            for (const ts of tempNonGeneralStores) {
              const loaders = slotLoadBlocks.get(ts);
              if (loaders !== undefined) {
                for (const lb of loaders) {
                  if (reachFromInlined.has(lb)) {
                    tempSafe = false;
                    break;
                  }
                }
              }
              if (!tempSafe) break;
            }
          }
          if (tempSafe && sideStores.length <= 4) {
            const matchSlot = slots.length;
            slots.push("boolean");
            const guard: CachedCalleeGuard = {
              cp,
              expectedCallee: matched.expectedCallee,
              expectedOptionalRef: matched.expectedOptionalRef,
              matchSlot,
              inlinedTarget: matched.inlinedTarget,
              guardEntryBlock: startBlock.id,
              propLoadIndex: opIdx,
              sideStores,
            };
            let list = cpCalleeGuards.get(cp);
            if (list === undefined) {
              list = [];
              cpCalleeGuards.set(cp, list);
            }
            list.push(guard);
            selectedCalleeGuards.push(guard);
            splitGuardBlocks.add(startBlock.id);
            break;
          }
        }
      }
    }
  }
}

interface RefreshEmitState {
  readonly fn: FunctionIR;
  readonly slots: ScalarType[];
  readonly added: Block[];
  readonly cpCalleeGuards: Map<CachedProperty, CachedCalleeGuard[]>;
  nextValue: number;
  nextBlock: number;
}

function splitCalleeGuardBlocks(
  state: RefreshEmitState,
  selectedCalleeGuards: readonly CachedCalleeGuard[],
  replaced: Map<number, Block>,
): number {
  let count = 0;
  for (const guard of selectedCalleeGuards) {
    if (guard === undefined) continue;
    const curBlock =
      replaced.get(guard.guardEntryBlock) ??
      state.fn.blocks[guard.guardEntryBlock];
    if (curBlock === undefined) continue;
    const headOps = curBlock.instructions.slice(0, guard.propLoadIndex);
    const tailOps = curBlock.instructions.slice(guard.propLoadIndex);
    for (const ss of guard.sideStores) {
      if (ss === undefined) continue;
      const sv = state.nextValue++;
      if (ss.kind === "prop") {
        headOps.push(
          {
            kind: "load",
            id: sv,
            slot: guard.cp.propSlot,
            start: 0,
            end: 0,
          },
          { kind: "store", slot: ss.slot, value: sv, start: 0, end: 0 },
        );
      } else {
        headOps.push(
          { kind: "general-none", id: sv, start: 0, end: 0 },
          { kind: "store", slot: ss.slot, value: sv, start: 0, end: 0 },
        );
      }
    }
    const matchVal = state.nextValue++;
    headOps.push({
      kind: "load",
      id: matchVal,
      slot: guard.matchSlot,
      start: 0,
      end: 0,
    });
    const slowBlockId = state.nextBlock++;
    state.added.push(
      curBlock.exception !== undefined
        ? {
            id: slowBlockId,
            instructions: tailOps,
            terminator: curBlock.terminator,
            exception: curBlock.exception,
          }
        : {
            id: slowBlockId,
            instructions: tailOps,
            terminator: curBlock.terminator,
          },
    );
    replaced.set(guard.guardEntryBlock, {
      ...curBlock,
      instructions: headOps,
      terminator: {
        kind: "branch",
        condition: matchVal,
        consequent: guard.inlinedTarget,
        alternate: slowBlockId,
        start: 0,
        end: 0,
      },
    });
    count++;
  }
  return count;
}

function recordReadDirectlyProvenFor(
  fn: FunctionIR,
  expr: InvariantExpr & { readonly kind: "record-read" },
): boolean {
  return (
    expr.proven &&
    expr.object.kind === "closure-env" &&
    !fn.exported &&
    fn.closureEnvironment === expr.record
  );
}

function exprNeedsBranchFor(fn: FunctionIR, expr: InvariantExpr): boolean {
  switch (expr.kind) {
    case "slot":
    case "constant":
    case "closure-env":
      return false;
    case "function-env":
      return exprNeedsBranchFor(fn, expr.callee);
    case "record-read":
      return (
        !recordReadDirectlyProvenFor(fn, expr) ||
        exprNeedsBranchFor(fn, expr.object)
      );
  }
}

function emitExprStraightFor(
  state: RefreshEmitState,
  expr: InvariantExpr,
  into: Instruction[],
): number {
  switch (expr.kind) {
    case "slot": {
      const id = state.nextValue++;
      into.push({ kind: "load", id, slot: expr.slot, start: 0, end: 0 });
      return id;
    }
    case "constant": {
      const id = state.nextValue++;
      into.push({
        kind: "constant",
        id,
        value: expr.value,
        start: 0,
        end: 0,
      });
      return id;
    }
    case "closure-env": {
      const id = state.nextValue++;
      into.push({ kind: "closure-environment", id, start: 0, end: 0 });
      return id;
    }
    case "function-env": {
      const callee = emitExprStraightFor(state, expr.callee, into);
      const id = state.nextValue++;
      into.push({
        kind: "function-environment",
        id,
        callee,
        start: 0,
        end: 0,
      });
      return id;
    }
    case "record-read": {
      const object = emitExprStraightFor(state, expr.object, into);
      const id = state.nextValue++;
      into.push({
        kind: "record-read",
        id,
        object,
        record: expr.record,
        field: expr.field,
        start: 0,
        end: 0,
      });
      return id;
    }
  }
}

function buildRefreshChainFor(
  state: RefreshEmitState,
  globals: readonly CachedGlobal[],
  props: readonly CachedProperty[],
  continuation: number,
): number {
  const { fn, slots, added, cpCalleeGuards } = state;
  const entryId = state.nextBlock++;
  let curId = entryId;
  let curOps: Instruction[] = [];
  function flush(terminator: Block["terminator"]): void {
    added.push({ id: curId, instructions: curOps, terminator });
  }
  function emitChainExpr(expr: InvariantExpr): number {
    switch (expr.kind) {
      case "slot": {
        const id = state.nextValue++;
        curOps.push({ kind: "load", id, slot: expr.slot, start: 0, end: 0 });
        return id;
      }
      case "constant": {
        const id = state.nextValue++;
        curOps.push({
          kind: "constant",
          id,
          value: expr.value,
          start: 0,
          end: 0,
        });
        return id;
      }
      case "closure-env": {
        const id = state.nextValue++;
        curOps.push({ kind: "closure-environment", id, start: 0, end: 0 });
        return id;
      }
      case "function-env": {
        const callee = emitChainExpr(expr.callee);
        const id = state.nextValue++;
        curOps.push({
          kind: "function-environment",
          id,
          callee,
          start: 0,
          end: 0,
        });
        return id;
      }
      case "record-read": {
        const object = emitChainExpr(expr.object);
        if (recordReadDirectlyProvenFor(fn, expr)) {
          const id = state.nextValue++;
          curOps.push({
            kind: "record-read",
            id,
            object,
            record: expr.record,
            field: expr.field,
            start: 0,
            end: 0,
          });
          return id;
        }
        const tmpSlot = slots.length;
        slots.push(expr.fieldType);
        const nextId = state.nextBlock++;
        const trapId = state.nextBlock++;
        flush({
          kind: "record",
          operation: "read",
          object,
          record: expr.record,
          field: expr.field,
          slot: tmpSlot,
          consequent: nextId,
          alternate: trapId,
          start: 0,
          end: 0,
        });
        added.push({
          id: trapId,
          instructions: [],
          terminator: { kind: "trap", start: 0, end: 0 },
        });
        curId = nextId;
        curOps = [];
        const loaded = state.nextValue++;
        curOps.push({
          kind: "load",
          id: loaded,
          slot: tmpSlot,
          start: 0,
          end: 0,
        });
        return loaded;
      }
    }
  }

  for (const cg of globals) {
    if (cg === undefined) continue;
    const t = cg.template;
    let scope: number;
    let cache: number;
    if (t.epochBoxRecord !== undefined) {
      cache = emitChainExpr(cg.cache);
      scope = cache;
    } else {
      const scopeNeedsSpill = exprNeedsBranchFor(fn, cg.cache);
      scope = emitChainExpr(cg.scope);
      let scopeSpillSlot = -1;
      if (scopeNeedsSpill) {
        scopeSpillSlot = slots.length;
        slots.push("reference");
        curOps.push({
          kind: "store",
          slot: scopeSpillSlot,
          value: scope,
          start: 0,
          end: 0,
        });
      }
      cache = emitChainExpr(cg.cache);
      if (scopeSpillSlot >= 0) {
        scope = state.nextValue++;
        curOps.push({
          kind: "load",
          id: scope,
          slot: scopeSpillSlot,
          start: 0,
          end: 0,
        });
      }
    }
    const cell = state.nextValue++;
    curOps.push(buildGlobalCellOp(t, cell, scope, cache, 0, 0), {
      kind: "store",
      slot: cg.cellSlot,
      value: cell,
      start: 0,
      end: 0,
    });
    const cgValSlot = cg.valSlot;
    const cgCellRecord = cg.cellRecord;
    const cgValueField = cg.valueField;
    if (
      cgValSlot !== undefined &&
      cgCellRecord !== undefined &&
      cgValueField !== undefined
    ) {
      const noneRef = state.nextValue++,
        present = state.nextValue++;
      curOps.push(
        { kind: "reference-none", id: noneRef, start: 0, end: 0 },
        {
          kind: "binary",
          id: present,
          operator: "!==",
          left: cell,
          right: noneRef,
          start: 0,
          end: 0,
        },
      );
      const hitId = state.nextBlock++;
      const missId = state.nextBlock++;
      const joinId = state.nextBlock++;
      flush({
        kind: "branch",
        condition: present,
        consequent: hitId,
        alternate: missId,
        start: 0,
        end: 0,
      });
      const loadedCell = state.nextValue++,
        refCell = state.nextValue++;
      added.push({
        id: hitId,
        instructions: [
          {
            kind: "load",
            id: loadedCell,
            slot: cg.cellSlot,
            start: 0,
            end: 0,
          },
          {
            kind: "reference-value",
            id: refCell,
            value: loadedCell,
            start: 0,
            end: 0,
          },
        ],
        terminator: {
          kind: "record",
          operation: "read",
          object: refCell,
          record: cgCellRecord,
          field: cgValueField,
          slot: cgValSlot,
          consequent: joinId,
          alternate: missId,
          start: 0,
          end: 0,
        },
      });
      const none = state.nextValue++;
      added.push({
        id: missId,
        instructions: [
          { kind: "general-none", id: none, start: 0, end: 0 },
          { kind: "store", slot: cgValSlot, value: none, start: 0, end: 0 },
        ],
        terminator: { kind: "jump", target: joinId, start: 0, end: 0 },
      });
      curId = joinId;
      curOps = [];
    }
  }

  for (let pass = 0; pass < 3; pass++) {
    for (const cp of props) {
      if (cp === undefined) continue;
      const cpPass =
        cp.lengthTemplate !== undefined ? 2 : cp.fromProp !== undefined ? 1 : 0;
      if (cpPass !== pass) continue;
      const lenTpl = cp.lengthTemplate;
      if (lenTpl !== undefined) {
        const obj = state.nextValue++;
        const len = state.nextValue++;
        curOps.push(
          { kind: "load", id: obj, slot: cp.objectSlot, start: 0, end: 0 },
          {
            kind: "element-length",
            id: len,
            object: obj,
            record: lenTpl.record,
            field: lenTpl.field,
            elementsRecord: lenTpl.elementsRecord,
            lengthField: lenTpl.lengthField,
            start: 0,
            end: 0,
          },
          { kind: "store", slot: cp.propSlot, value: len, start: 0, end: 0 },
        );
        continue;
      }
      if (cp.site === undefined) continue;
      const site = emitChainExpr(cp.site);
      const chainTpl = cp.chainTemplate;
      if (chainTpl !== undefined) {
        const prop = state.nextValue++;
        curOps.push(buildGlobalChainOp(chainTpl, prop, site, 0, 0), {
          kind: "store",
          slot: cp.propSlot,
          value: prop,
          start: 0,
          end: 0,
        });
        continue;
      }
      const t = cp.template;
      if (t === undefined) continue;
      const obj = state.nextValue++;
      curOps.push({
        kind: "load",
        id: obj,
        slot: cp.objectSlot,
        start: 0,
        end: 0,
      });
      const prop = state.nextValue++;
      const spillRecord = t.spillRecord;
      const spillField = t.spillField;
      const spillOwnerRecord = t.spillOwnerRecord;
      const spillOwnerField = t.spillOwnerField;
      const loadOp: Instruction =
        spillRecord !== undefined && spillField !== undefined
          ? {
              kind: "property-load",
              id: prop,
              object: obj,
              site,
              record: t.record,
              field: t.field,
              count: t.count,
              siteRecord: t.siteRecord,
              siteField: t.siteField,
              inherited: t.inherited,
              entries: t.entries,
              epochRecord: t.epochRecord,
              epochField: t.epochField,
              spillRecord,
              spillField,
              ...(spillOwnerRecord !== undefined &&
              spillOwnerField !== undefined
                ? { spillOwnerRecord, spillOwnerField }
                : {}),
              start: 0,
              end: 0,
            }
          : {
              kind: "property-load",
              id: prop,
              object: obj,
              site,
              record: t.record,
              field: t.field,
              count: t.count,
              siteRecord: t.siteRecord,
              siteField: t.siteField,
              inherited: t.inherited,
              entries: t.entries,
              epochRecord: t.epochRecord,
              epochField: t.epochField,
              start: 0,
              end: 0,
            };
      curOps.push(loadOp, {
        kind: "store",
        slot: cp.propSlot,
        value: prop,
        start: 0,
        end: 0,
      });
      const guards = cpCalleeGuards.get(cp);
      if (guards !== undefined) {
        for (const g of guards) {
          if (g === undefined) continue;
          const pCheck = state.nextValue++;
          const isObj = state.nextValue++;
          curOps.push(
            { kind: "load", id: pCheck, slot: cp.propSlot, start: 0, end: 0 },
            {
              kind: "general-is",
              id: isObj,
              value: pCheck,
              type: "object",
              start: 0,
              end: 0,
            },
          );
          const cmpId = state.nextBlock++;
          const falseId = state.nextBlock++;
          const joinId = state.nextBlock++;
          flush({
            kind: "branch",
            condition: isObj,
            consequent: cmpId,
            alternate: falseId,
            start: 0,
            end: 0,
          });
          curId = cmpId;
          curOps = [];
          const expVal = emitChainExpr(g.expectedCallee);
          const pVal = state.nextValue++;
          const refVal = state.nextValue++;
          curOps.push(
            { kind: "load", id: pVal, slot: cp.propSlot, start: 0, end: 0 },
            {
              kind: "general-value",
              id: refVal,
              value: pVal,
              type: "reference",
              start: 0,
              end: 0,
            },
          );
          let lhsVal = refVal;
          if (g.expectedOptionalRef) {
            const wrapped = state.nextValue++;
            curOps.push({
              kind: "reference-wrap",
              id: wrapped,
              value: refVal,
              start: 0,
              end: 0,
            });
            lhsVal = wrapped;
          }
          const eqVal = state.nextValue++;
          curOps.push(
            {
              kind: "binary",
              id: eqVal,
              operator: "===",
              left: lhsVal,
              right: expVal,
              start: 0,
              end: 0,
            },
            {
              kind: "store",
              slot: g.matchSlot,
              value: eqVal,
              start: 0,
              end: 0,
            },
          );
          flush({ kind: "jump", target: joinId, start: 0, end: 0 });
          const fConst = state.nextValue++;
          added.push({
            id: falseId,
            instructions: [
              {
                kind: "constant",
                id: fConst,
                value: false,
                start: 0,
                end: 0,
              },
              {
                kind: "store",
                slot: g.matchSlot,
                value: fConst,
                start: 0,
                end: 0,
              },
            ],
            terminator: { kind: "jump", target: joinId, start: 0, end: 0 },
          });
          curId = joinId;
          curOps = [];
        }
      }
    }
  }

  flush({ kind: "jump", target: continuation, start: 0, end: 0 });
  return entryId;
}

function emitStraightLineRefreshFor(
  state: RefreshEmitState,
  globals: readonly CachedGlobal[],
  props: readonly CachedProperty[],
  into: Instruction[],
): void {
  for (const cg of globals) {
    if (cg === undefined) continue;
    const t = cg.template;
    const cache = emitExprStraightFor(state, cg.cache, into);
    const scope =
      t.epochBoxRecord !== undefined
        ? cache
        : emitExprStraightFor(state, cg.scope, into);
    const cell = state.nextValue++;
    into.push(buildGlobalCellOp(t, cell, scope, cache, 0, 0), {
      kind: "store",
      slot: cg.cellSlot,
      value: cell,
      start: 0,
      end: 0,
    });
  }
  for (let pass = 0; pass < 3; pass++) {
    for (const cp of props) {
      if (cp === undefined) continue;
      const cpPass =
        cp.lengthTemplate !== undefined ? 2 : cp.fromProp !== undefined ? 1 : 0;
      if (cpPass !== pass) continue;
      const lenTpl = cp.lengthTemplate;
      if (lenTpl !== undefined) {
        const obj = state.nextValue++;
        const len = state.nextValue++;
        into.push(
          { kind: "load", id: obj, slot: cp.objectSlot, start: 0, end: 0 },
          {
            kind: "element-length",
            id: len,
            object: obj,
            record: lenTpl.record,
            field: lenTpl.field,
            elementsRecord: lenTpl.elementsRecord,
            lengthField: lenTpl.lengthField,
            start: 0,
            end: 0,
          },
          { kind: "store", slot: cp.propSlot, value: len, start: 0, end: 0 },
        );
        continue;
      }
      if (cp.site === undefined) continue;
      const site = emitExprStraightFor(state, cp.site, into);
      const chainTpl = cp.chainTemplate;
      if (chainTpl !== undefined) {
        const prop = state.nextValue++;
        into.push(buildGlobalChainOp(chainTpl, prop, site, 0, 0), {
          kind: "store",
          slot: cp.propSlot,
          value: prop,
          start: 0,
          end: 0,
        });
        continue;
      }
      const t = cp.template;
      if (t === undefined) continue;
      const obj = state.nextValue++;
      into.push({
        kind: "load",
        id: obj,
        slot: cp.objectSlot,
        start: 0,
        end: 0,
      });
      const prop = state.nextValue++;
      into.push(
        {
          kind: "property-load",
          id: prop,
          object: obj,
          site,
          record: t.record,
          field: t.field,
          count: t.count,
          siteRecord: t.siteRecord,
          siteField: t.siteField,
          inherited: t.inherited,
          entries: t.entries,
          epochRecord: t.epochRecord,
          epochField: t.epochField,
          ...(t.spillRecord === undefined
            ? {}
            : { spillRecord: t.spillRecord }),
          ...(t.spillField === undefined ? {} : { spillField: t.spillField }),
          ...(t.spillOwnerRecord === undefined
            ? {}
            : { spillOwnerRecord: t.spillOwnerRecord }),
          ...(t.spillOwnerField === undefined
            ? {}
            : { spillOwnerField: t.spillOwnerField }),
          start: 0,
          end: 0,
        },
        { kind: "store", slot: cp.propSlot, value: prop, start: 0, end: 0 },
      );
    }
  }
}

function buildAbsentInitFor(
  state: RefreshEmitState,
  cp: CachedProperty,
  absentSlot: number,
  continuation: number,
): number {
  const { fn, slots, added } = state;
  const entryId = state.nextBlock++;
  let curId = entryId;
  let curOps: Instruction[] = [];
  function flush(terminator: Block["terminator"]): void {
    added.push({ id: curId, instructions: curOps, terminator });
  }
  function emitSiteExpr(expr: InvariantExpr): number {
    switch (expr.kind) {
      case "slot": {
        const id = state.nextValue++;
        curOps.push({ kind: "load", id, slot: expr.slot, start: 0, end: 0 });
        return id;
      }
      case "constant": {
        const id = state.nextValue++;
        curOps.push({
          kind: "constant",
          id,
          value: expr.value,
          start: 0,
          end: 0,
        });
        return id;
      }
      case "closure-env": {
        const id = state.nextValue++;
        curOps.push({ kind: "closure-environment", id, start: 0, end: 0 });
        return id;
      }
      case "function-env": {
        const callee = emitSiteExpr(expr.callee);
        const id = state.nextValue++;
        curOps.push({
          kind: "function-environment",
          id,
          callee,
          start: 0,
          end: 0,
        });
        return id;
      }
      case "record-read": {
        const object = emitSiteExpr(expr.object);
        if (recordReadDirectlyProvenFor(fn, expr)) {
          const id = state.nextValue++;
          curOps.push({
            kind: "record-read",
            id,
            object,
            record: expr.record,
            field: expr.field,
            start: 0,
            end: 0,
          });
          return id;
        }
        const tmpSlot = slots.length;
        slots.push(expr.fieldType);
        const nextId = state.nextBlock++;
        const trapId = state.nextBlock++;
        flush({
          kind: "record",
          operation: "read",
          object,
          record: expr.record,
          field: expr.field,
          slot: tmpSlot,
          consequent: nextId,
          alternate: trapId,
          start: 0,
          end: 0,
        });
        added.push({
          id: trapId,
          instructions: [],
          terminator: { kind: "trap", start: 0, end: 0 },
        });
        curId = nextId;
        curOps = [];
        const loaded = state.nextValue++;
        curOps.push({
          kind: "load",
          id: loaded,
          slot: tmpSlot,
          start: 0,
          end: 0,
        });
        return loaded;
      }
    }
  }
  const lenTpl = cp.lengthTemplate;
  if (lenTpl !== undefined) {
    const noneObj = state.nextValue++;
    const absVal = state.nextValue++;
    curOps.push(
      { kind: "general-none", id: noneObj, start: 0, end: 0 },
      {
        kind: "element-length",
        id: absVal,
        object: noneObj,
        record: lenTpl.record,
        field: lenTpl.field,
        elementsRecord: lenTpl.elementsRecord,
        lengthField: lenTpl.lengthField,
        start: 0,
        end: 0,
      },
      { kind: "store", slot: absentSlot, value: absVal, start: 0, end: 0 },
    );
    flush({ kind: "jump", target: continuation, start: 0, end: 0 });
    return entryId;
  }
  const t = cp.template;
  if (t === undefined || cp.site === undefined)
    throw "property cache absent init invariant";
  const site = emitSiteExpr(cp.site);
  const noneObj = state.nextValue++;
  const absVal = state.nextValue++;
  const spillRecord = t.spillRecord;
  const spillField = t.spillField;
  const spillOwnerRecord = t.spillOwnerRecord;
  const spillOwnerField = t.spillOwnerField;
  curOps.push(
    { kind: "general-none", id: noneObj, start: 0, end: 0 },
    spillRecord !== undefined && spillField !== undefined
      ? {
          kind: "property-load",
          id: absVal,
          object: noneObj,
          site,
          record: t.record,
          field: t.field,
          count: t.count,
          siteRecord: t.siteRecord,
          siteField: t.siteField,
          inherited: t.inherited,
          entries: t.entries,
          epochRecord: t.epochRecord,
          epochField: t.epochField,
          spillRecord,
          spillField,
          ...(spillOwnerRecord !== undefined && spillOwnerField !== undefined
            ? { spillOwnerRecord, spillOwnerField }
            : {}),
          start: 0,
          end: 0,
        }
      : {
          kind: "property-load",
          id: absVal,
          object: noneObj,
          site,
          record: t.record,
          field: t.field,
          count: t.count,
          siteRecord: t.siteRecord,
          siteField: t.siteField,
          inherited: t.inherited,
          entries: t.entries,
          epochRecord: t.epochRecord,
          epochField: t.epochField,
          start: 0,
          end: 0,
        },
    { kind: "store", slot: absentSlot, value: absVal, start: 0, end: 0 },
  );
  flush({ kind: "jump", target: continuation, start: 0, end: 0 });
  return entryId;
}

function cacheOpResultType(
  op: Instruction,
  slots: readonly (ScalarType | undefined)[],
  module: ModuleIR,
  knownTypes: Map<number, ScalarType>,
): ScalarType | undefined {
  switch (op.kind) {
    case "constant":
      return typeof op.value === "number" ? "number" : "boolean";
    case "string-literal":
    case "string-concat":
    case "string-slice":
    case "string-from-code-units":
    case "string-from-latin1":
    case "string-from-utf16":
    case "string-from-utf8":
    case "string-ascii-case":
    case "number-string-cached":
    case "string-allocate":
    case "error-message":
    case "general-kind":
      return "string";
    case "load":
      return slots[op.slot];
    case "unary":
      return op.operator === "!" ||
        op.operator === "truthy" ||
        op.operator === "is-integer"
        ? "boolean"
        : "number";
    case "binary":
      return op.operator === "===" ||
        op.operator === "!==" ||
        op.operator === "==" ||
        op.operator === "!=" ||
        op.operator === "<" ||
        op.operator === ">" ||
        op.operator === "<=" ||
        op.operator === ">="
        ? "boolean"
        : "number";
    case "call":
    case "call-indirect": {
      const ret = module.functions[op.target]?.returnType;
      return ret === undefined || ret === "void" ? undefined : ret;
    }
    case "host-call": {
      const ret = hostReturnType(op.operation);
      return ret === undefined || ret === "void" ? undefined : ret;
    }
    case "c-call": {
      const types = foreignCallTypes(op.call);
      if (!types.ok) return undefined;
      const result = types.value.result;
      return result === "void" ? undefined : result;
    }
    case "c-memory": {
      const types = foreignMemoryTypes(op.access);
      if (!types.ok) return undefined;
      const result = types.value.result;
      return result === "void" ? undefined : result;
    }
    case "activation-read":
      return activationFieldType(op.field);
    case "property-load":
    case "global-chain":
    case "element-load":
    case "general-element-load":
    case "general-slot-load":
    case "general-none":
    case "general-null":
    case "general-wrap":
    case "script-argument":
    case "weak-slot-new":
    case "weak-slot-key":
    case "weak-slot-value":
      return "general";
    case "record-slot-read":
      return module.records?.[op.record]?.fields[op.field]?.type;
    case "shape-dispatch":
      return "number";
    case "property-store":
    case "element-store":
    case "general-element-store":
    case "general-slot-store":
    case "general-equal":
    case "general-is":
    case "general-record-is":
    case "optional-present":
    case "boolean-present":
    case "string-present":
    case "error-is":
    case "record-has":
    case "array-valid":
    case "array-copy":
    case "reference-vector-is":
    case "string-starts-with":
    case "string-two-byte":
      return "boolean";
    case "global-cell":
    case "script-entry":
    case "element-storage":
    case "shape-match":
    case "string-split-cached":
    case "reference-none":
    case "reference-wrap":
    case "string-reference":
    case "reference-vector-read":
    case "function-environment":
      return "optional-reference";
    case "reference-value":
      return op.type ?? "reference";
    case "closure-environment":
    case "record-new":
    case "function-new":
    case "error-new":
    case "array-buffer":
    case "primitive-reference":
    case "reference-vector-new":
      return "reference";
    case "primitive-wrap":
      return "primitive";
    case "record-read":
      return module.records?.[op.record]?.fields[op.field]?.type;
    case "element-count":
    case "element-length":
    case "script-argument-count":
    case "array-length":
    case "array-byte-offset":
    case "array-byte-length":
    case "array-element":
    case "string-length":
    case "string-code-unit":
    case "string-index-of":
    case "string-copy-latin1":
    case "string-ascii-prefix":
    case "bytes-ascii-prefix":
    case "string-utf8-length":
    case "string-write-utf8":
    case "string-flat":
    case "string-flatten-into":
    case "string-index-cached":
    case "string-hash":
    case "gc-epoch":
    case "reference-hash":
    case "optional-value":
    case "optional-value-or":
    case "function-address":
    case "record-descriptor-address":
    case "general-record-descriptor":
    case "reference-vector-length":
    case "bytes-load":
      return "number";
    case "general-value":
      return op.type;
    case "undefined":
    case "optional-wrap":
    case "array-read":
      return "optional-number";
    case "boolean-none":
    case "boolean-wrap":
      return "optional-boolean";
    case "boolean-value":
    case "array-word64-read":
      return "boolean";
    case "word64-constant":
    case "word64-from-number":
    case "word64-binary":
    case "word64-unary":
    case "word64-from-parts":
    case "array-word64-element":
      return "word64";
    case "word64-to-number":
    case "word64-part":
      return "number";
    case "string-none":
    case "string-wrap":
    case "reference-string":
      return "optional-string";
    case "string-value":
      return "string";
    case "array-new":
      return op.type;
    case "array-subarray":
      return knownTypes.get(op.array);
    case "store":
    case "array-write":
    case "array-store":
    case "array-fill":
    case "array-word64-write":
    case "array-word64-fill":
    case "array-atomic-word64":
    case "bytes-store":
    case "bytes-word64-load":
    case "bytes-word64-store":
    case "array-word64-store":
    case "string-write":
    case "number-string-cache":
    case "string-index-cache":
    case "string-split-cache":
    case "weak-slot-set-value":
    case "weak-slot-clear":
    case "reference-vector-write":
    case "reference-vector-copy":
      return undefined;
  }
}

/**
 * Caches loop-invariant `global-cell` and `property-load` results (plus
 * `GlobalCell.value` for chained loads like `Math.floor`) in natural-loop
 * preheaders, refreshing them immediately after any cold property-invalidating
 * call or store inside the loop.
 *
 * Both `global-cell` and `property-load` are pure, side-effect-free probes
 * that return `undefined` / `absent` on miss without invoking getters or
 * throwing. Refreshing after cold invalidation sites both preserves exact
 * mutation semantics and immediately warms the cache after iteration-0 cold
 * IC misses.
 *
 * Direct calls whose transitive call graph never executes an indirect call,
 * host call, property store, or write to any record read by `global-cell` /
 * `property-load` (such as `ScriptMap` helpers) do not invalidate cached
 * properties.
 */
export function cacheLoopProperties(
  fn: FunctionIR,
  module: ModuleIR,
  budget: number,
  remarks?: RemarkSink,
  shared?: ModulePropertySites,
): LoopPropertyCaching | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  if (fn.import === true || fn.blocks.length === 0 || !hasScriptOperations(fn))
    return { fn, visited: 0, rewritten: 0 };

  let visited = 0,
    candidates = 0,
    nextValue = 0,
    nextBlock = fn.blocks.length;
  const watchedRecords = new Set<number>();
  const calleeCacheRecords = new Set<number>();
  for (const block of fn.blocks) {
    if (block === undefined) throw "property cache block invariant";
    if (block.id >= nextBlock) nextBlock = block.id + 1;
    const eqOperands = new Set<number>();
    for (const op of block.instructions) {
      if (op !== undefined && op.kind === "binary" && op.operator === "===") {
        eqOperands.add(op.left);
        eqOperands.add(op.right);
      }
    }
    for (const op of block.instructions) {
      if (op === undefined) throw "property cache instruction invariant";
      if (++visited > budget) return undefined;
      const id = instructionResult(op);
      if (id !== undefined && id >= nextValue) nextValue = id + 1;
      if (op.kind === "record-read" && eqOperands.has(op.id)) {
        const fType = module.records?.[op.record]?.fields[op.field]?.type;
        if (fType === "reference" || fType === "optional-reference") {
          calleeCacheRecords.add(op.record);
        }
      }
      if (op.kind === "global-cell") {
        candidates++;
        const epochBoxRecord = op.epochBoxRecord;
        if (epochBoxRecord !== undefined) {
          watchedRecords.add(epochBoxRecord);
        } else {
          watchedRecords.add(op.scopeRecord);
          watchedRecords.add(op.globalRecord);
          watchedRecords.add(op.globalObjectRecord);
        }
        watchedRecords.add(op.cacheRecord);
      } else if (op.kind === "property-load") {
        candidates++;
        watchedRecords.add(op.record);
        watchedRecords.add(op.siteRecord);
        watchedRecords.add(op.epochRecord);
        if (op.spillRecord !== undefined) watchedRecords.add(op.spillRecord);
        if (op.spillOwnerRecord !== undefined)
          watchedRecords.add(op.spillOwnerRecord);
      } else if (op.kind === "global-chain") {
        candidates++;
        watchedRecords.add(op.siteRecord);
        watchedRecords.add(op.epochBoxRecord);
        watchedRecords.add(op.cellRecord);
      } else if (op.kind === "element-length") {
        candidates++;
        watchedRecords.add(op.record);
      }
    }
  }
  if (candidates === 0) return { fn, visited, rewritten: 0 };

  const forest = naturalLoops(fn, Math.max(1, budget - visited));
  if (forest === undefined) return undefined;
  visited += forest.visited;
  if (forest.loops.length === 0) return { fn, visited, rewritten: 0 };

  const predecessors = new Map<number, number[]>();
  const definitions = new Map<number, Instruction>();
  const blockOfDef = new Map<number, number>();
  for (const block of fn.blocks) {
    if (block === undefined) throw "property cache block invariant";
    for (const op of block.instructions) {
      if (op === undefined) throw "property cache instruction invariant";
      visited++;
      const id = instructionResult(op);
      if (id !== undefined) {
        definitions.set(id, op);
        blockOfDef.set(id, block.id);
      }
    }
    for (const target of blockSuccessors(block)) {
      if (target === undefined) throw "property cache successor invariant";
      let list = predecessors.get(target);
      if (list === undefined) {
        list = [];
        predecessors.set(target, list);
      }
      list.push(block.id);
    }
  }
  if (visited > budget) return undefined;

  // Exact definite-initialization analysis at block exits (matching verify())
  // so hoisted preheader loads never read a slot uninitialized on any incoming
  // path reaching the loop preheader.
  const blockCount = fn.blocks.length;
  const paramSlots = new Uint8Array(fn.slots.length);
  for (const p of fn.parameters) {
    if (p !== undefined) paramSlots[p] = 1;
  }
  if (fn.receiverSlot !== undefined) paramSlots[fn.receiverSlot] = 1;
  const fnReachable = new Uint8Array(blockCount);
  const incomingEdges: InitEdge[][] = [];
  for (let i = 0; i < blockCount; i++) incomingEdges.push([]);
  {
    const rq: number[] = [fn.entry];
    fnReachable[fn.entry] = 1;
    for (let cursor = 0; cursor < rq.length; cursor++) {
      const id = rq[cursor];
      if (id === undefined) continue;
      const b = fn.blocks[id];
      if (b === undefined) continue;
      for (const next of blockSuccessors(b)) {
        if (next !== undefined && fnReachable[next] === 0) {
          fnReachable[next] = 1;
          rq.push(next);
        }
      }
      const bExc = b.exception;
      if (bExc !== undefined && fnReachable[bExc.target] === 0) {
        fnReachable[bExc.target] = 1;
        rq.push(bExc.target);
      }
    }
    for (const b of fn.blocks) {
      if (b === undefined || fnReachable[b.id] === 0) continue;
      const t = b.terminator;
      if (t.kind === "jump") {
        incomingEdges[t.target]?.push({
          from: b.id,
          exceptional: false,
          excSlot: undefined,
          termReadSlot: undefined,
        });
      } else if (
        t.kind === "branch" ||
        t.kind === "cell" ||
        t.kind === "record" ||
        t.kind === "record-cell"
      ) {
        const readSlot =
          t.kind !== "branch" &&
          t.operation === "read" &&
          t.consequent !== t.alternate
            ? t.slot
            : undefined;
        incomingEdges[t.consequent]?.push({
          from: b.id,
          exceptional: false,
          excSlot: undefined,
          termReadSlot: readSlot,
        });
        incomingEdges[t.alternate]?.push({
          from: b.id,
          exceptional: false,
          excSlot: undefined,
          termReadSlot: undefined,
        });
      }
      const bExc = b.exception;
      if (bExc !== undefined) {
        incomingEdges[bExc.target]?.push({
          from: b.id,
          exceptional: true,
          excSlot: bExc.slot,
          termReadSlot: undefined,
        });
      }
    }
  }
  const slotInitCache: (Uint8Array | undefined)[] = [];
  for (let s = 0; s < fn.slots.length; s++) slotInitCache.push(undefined);
  function isSlotInitAtExit(blockId: number, slot: number): boolean {
    if (paramSlots[slot] === 1) return true;
    let outInit = slotInitCache[slot];
    if (outInit === undefined) {
      const inInit = new Uint8Array(blockCount);
      outInit = new Uint8Array(blockCount);
      const writes = new Uint8Array(blockCount);
      for (let i = 0; i < blockCount; i++) {
        if (fnReachable[i] === 0) continue;
        const b = fn.blocks[i];
        if (b !== undefined) {
          for (const op of b.instructions) {
            if (op !== undefined && op.kind === "store" && op.slot === slot) {
              writes[i] = 1;
              break;
            }
          }
        }
        inInit[i] = i === fn.entry ? 0 : 1;
        outInit[i] = inInit[i] === 1 || writes[i] === 1 ? 1 : 0;
      }
      let changed = true;
      for (let iter = 0; changed && iter <= blockCount + 1; iter++) {
        changed = false;
        for (let i = 0; i < blockCount; i++) {
          if (fnReachable[i] === 0 || i === fn.entry || inInit[i] === 0)
            continue;
          const edges = incomingEdges[i];
          if (edges === undefined || edges.length === 0) {
            inInit[i] = 0;
            outInit[i] = writes[i] ?? 0;
            changed = true;
            continue;
          }
          for (const e of edges) {
            if (e === undefined) continue;
            const ok = e.exceptional
              ? e.excSlot === slot
              : outInit[e.from] === 1 || e.termReadSlot === slot;
            if (!ok) {
              inInit[i] = 0;
              outInit[i] = writes[i] ?? 0;
              changed = true;
              break;
            }
          }
        }
      }
      slotInitCache[slot] = outInit;
    }
    return outInit[blockId] === 1;
  }
  function exprInitAtExit(blockId: number, expr: InvariantExpr): boolean {
    switch (expr.kind) {
      case "slot":
        return isSlotInitAtExit(blockId, expr.slot);
      case "constant":
      case "closure-env":
        return true;
      case "function-env":
        return exprInitAtExit(blockId, expr.callee);
      case "record-read":
        return exprInitAtExit(blockId, expr.object);
    }
  }

  // Include GlobalCell record descriptors read from global-cell results in
  // watchedRecords so any callee that writes a GlobalCell invalidates caches.
  const globalCellIds = new Set<number>();
  const globalCellSlots = new Set<number>();
  for (const block of fn.blocks) {
    if (block === undefined) continue;
    for (const op of block.instructions) {
      if (op === undefined) continue;
      if (op.kind === "global-cell") globalCellIds.add(op.id);
      else if (op.kind === "store" && globalCellIds.has(op.value))
        globalCellSlots.add(op.slot);
    }
  }
  function derivesFromGlobalCell(valueId: number): boolean {
    let cur = valueId;
    for (let depth = 0; depth < 6; depth++) {
      if (globalCellIds.has(cur)) return true;
      const def = definitions.get(cur);
      if (def === undefined) return false;
      if (def.kind === "reference-value") cur = def.value;
      else if (def.kind === "load") return globalCellSlots.has(def.slot);
      else return false;
    }
    return false;
  }
  for (const block of fn.blocks) {
    if (block === undefined) continue;
    for (const op of block.instructions) {
      if (
        op !== undefined &&
        op.kind === "record-read" &&
        derivesFromGlobalCell(op.object)
      )
        watchedRecords.add(op.record);
    }
    const term = block.terminator;
    if (
      term.kind === "record" &&
      term.operation === "read" &&
      derivesFromGlobalCell(term.object)
    )
      watchedRecords.add(term.record);
  }

  const sites =
    shared ?? analyzeModulePropertySites(module, Math.max(1, budget - visited));
  if (sites === undefined) return undefined;
  if (shared === undefined) visited += sites.visited;
  const mutatedRecordFields = sites.mutatedRecordFields;
  const siteFieldName = sites.siteFieldName;

  function siteExprPropName(expr: InvariantExpr): string | undefined {
    if (expr.kind !== "record-read") return undefined;
    const leaf = String(expr.record) + ":" + String(expr.field);
    const parent = expr.object;
    if (parent.kind === "record-read") {
      const nested = siteFieldName.get(
        String(parent.record) + ":" + String(parent.field) + "->" + leaf,
      );
      if (nested !== undefined) return nested;
    }
    return siteFieldName.get(leaf);
  }

  // Whole-module call-effect memoization: a direct callee is property-safe iff
  // neither it nor any transitive callee can execute an indirect/host/callback
  // call, property-store, or write to any record in watchedRecords.
  // 0 = computing, 1 = clean, 2 = invalidates.
  const callState = new Map<number, number>();
  const callReason = new Map<number, string>();
  let effectBudgetExhausted = false;
  function calleeInvalidates(targetId: number): boolean {
    const cached = callState.get(targetId);
    if (cached === 1) return false;
    if (cached === 2) return true;
    if (cached === 0) return false; // recursion cycle without other effects
    const target = module.functions[targetId];
    if (target === undefined || target.import === true) {
      callState.set(targetId, 2);
      callReason.set(targetId, "import:" + (target?.name ?? String(targetId)));
      return true;
    }
    callState.set(targetId, 0);
    const directCallees: number[] = [];
    for (const block of target.blocks) {
      if (block === undefined) continue;
      if (++visited > budget) {
        effectBudgetExhausted = true;
        callState.set(targetId, 2);
        callReason.set(targetId, "budget");
        return true;
      }
      const term = block.terminator;
      if (
        (term.kind === "record" || term.kind === "record-cell") &&
        term.operation !== "read" &&
        watchedRecords.has(term.record)
      ) {
        callState.set(targetId, 2);
        callReason.set(
          targetId,
          "write-rec:" + String(term.record) + "@" + target.name,
        );
        return true;
      }
      for (const op of block.instructions) {
        if (op === undefined) continue;
        if (
          op.kind === "call-indirect" ||
          op.kind === "host-call" ||
          op.kind === "property-store" ||
          (op.kind === "record-slot-write" && watchedRecords.has(op.record)) ||
          (op.kind === "c-call" && op.call.mayCallback === true)
        ) {
          callState.set(targetId, 2);
          callReason.set(targetId, op.kind + "@" + target.name);
          return true;
        }
        if (op.kind === "call") directCallees.push(op.target);
      }
    }
    for (const sub of directCallees) {
      if (sub === undefined) continue;
      if (calleeInvalidates(sub)) {
        callState.set(targetId, 2);
        callReason.set(
          targetId,
          target.name + "->" + (callReason.get(sub) ?? "?"),
        );
        return true;
      }
    }
    callState.set(targetId, 1);
    return false;
  }

  function mayHardInvalidateProperties(op: Instruction): boolean {
    if (
      op.kind === "call-indirect" ||
      op.kind === "host-call" ||
      (op.kind === "record-slot-write" && watchedRecords.has(op.record)) ||
      (op.kind === "c-call" && op.call.mayCallback === true)
    )
      return true;
    if (op.kind === "call") return calleeInvalidates(op.target);
    return false;
  }

  // Enclosing loops ordered outermost to innermost.
  const sortedLoops = forest.loops.slice();
  sortedLoops.sort((a, b) => b.body.size - a.body.size);
  const enclosing = new Map<number, NaturalLoop[]>();
  for (const loop of sortedLoops) {
    if (loop === undefined) throw "property cache loop invariant";
    for (const id of loop.body) {
      let list = enclosing.get(id);
      if (list === undefined) {
        list = [];
        enclosing.set(id, list);
      }
      list.push(loop);
    }
  }

  function hasCleanIteration(
    loop: NaturalLoop,
    invalidatingBlocks: ReadonlySet<number>,
    hitBlockers?: Set<number>,
  ): boolean {
    if (invalidatingBlocks.size === 0) return true;
    if (invalidatingBlocks.has(loop.header)) {
      hitBlockers?.add(loop.header);
      return false;
    }
    const latches = new Set<number>();
    for (const latch of loop.latches)
      if (latch !== undefined) latches.add(latch);
    const seen = new Set<number>();
    seen.add(loop.header);
    const queue: number[] = [loop.header];
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const id = queue[cursor];
      if (id === undefined) continue;
      visited++;
      if (latches.has(id)) return true;
      const block = fn.blocks[id];
      if (block === undefined) continue;
      for (const next of blockSuccessors(block)) {
        if (next === undefined) continue;
        if (!loop.body.has(next) || seen.has(next)) continue;
        if (invalidatingBlocks.has(next)) {
          hitBlockers?.add(next);
          continue;
        }
        seen.add(next);
        queue.push(next);
      }
    }
    return false;
  }

  function preheader(loop: NaturalLoop): Block | undefined {
    const outside: number[] = [];
    for (const id of predecessors.get(loop.header) ?? [])
      if (!loop.body.has(id)) outside.push(id);
    const id = outside[0];
    if (outside.length !== 1 || id === undefined) return undefined;
    const block = fn.blocks[id];
    return block !== undefined &&
      block.terminator.kind === "jump" &&
      block.exception === undefined
      ? block
      : undefined;
  }

  // Compute Cooper-Harvey-Kennedy dominators across all reachable blocks
  // (including exception edges) so Phase 2 can prove dominating single-store
  // general slot aliases inside loops.
  const domVisited = new Uint8Array(blockCount);
  const domPostorder: number[] = [];
  const domStackBlk: number[] = [fn.entry];
  const domStackIdx: number[] = [0];
  domVisited[fn.entry] = 1;
  while (domStackBlk.length > 0) {
    const top = domStackBlk.length - 1;
    const bid = domStackBlk[top];
    const ni = domStackIdx[top];
    if (bid === undefined || ni === undefined) break;
    const blk = fn.blocks[bid];
    if (blk === undefined) {
      domStackBlk.pop();
      domStackIdx.pop();
      continue;
    }
    const succs = blockSuccessors(blk);
    const excTarget = blk.exception?.target;
    const totalSuccs = succs.length + (excTarget !== undefined ? 1 : 0);
    if (ni < totalSuccs) {
      domStackIdx[top] = ni + 1;
      const s = ni < succs.length ? succs[ni] : excTarget;
      if (s !== undefined && domVisited[s] === 0) {
        domVisited[s] = 1;
        domStackBlk.push(s);
        domStackIdx.push(0);
      }
    } else {
      domStackBlk.pop();
      domStackIdx.pop();
      domPostorder.push(bid);
    }
  }
  const domRpo: number[] = [];
  const domRpoIndex = new Int32Array(blockCount);
  for (let i = 0; i < blockCount; i++) domRpoIndex[i] = -1;
  for (let i = domPostorder.length - 1; i >= 0; i--) {
    const bid = domPostorder[i];
    if (bid === undefined) continue;
    domRpoIndex[bid] = domRpo.length;
    domRpo.push(bid);
  }
  const domPreds: number[][] = [];
  for (let i = 0; i < blockCount; i++) domPreds.push([]);
  for (const bid of domRpo) {
    const blk = fn.blocks[bid];
    if (blk === undefined) continue;
    for (const s of blockSuccessors(blk)) {
      if (s !== undefined && (domRpoIndex[s] ?? -1) >= 0) {
        const list = domPreds[s];
        if (list !== undefined && list.indexOf(bid) < 0) list.push(bid);
      }
    }
    const excTarget = blk.exception?.target;
    if (excTarget !== undefined && (domRpoIndex[excTarget] ?? -1) >= 0) {
      const list = domPreds[excTarget];
      if (list !== undefined && list.indexOf(bid) < 0) list.push(bid);
    }
  }
  const loopIdom = new Int32Array(blockCount);
  for (let i = 0; i < blockCount; i++) loopIdom[i] = -1;
  loopIdom[fn.entry] = fn.entry;
  function intersectLoopDom(a: number, b: number): number {
    let f1 = a,
      f2 = b;
    while (f1 !== f2) {
      while ((domRpoIndex[f1] ?? -1) > (domRpoIndex[f2] ?? -1))
        f1 = loopIdom[f1] ?? -1;
      while ((domRpoIndex[f2] ?? -1) > (domRpoIndex[f1] ?? -1))
        f2 = loopIdom[f2] ?? -1;
    }
    return f1;
  }
  let loopDomChanged = true;
  while (loopDomChanged) {
    loopDomChanged = false;
    for (let i = 1; i < domRpo.length; i++) {
      const bid = domRpo[i];
      if (bid === undefined) continue;
      const ps = domPreds[bid];
      if (ps === undefined) continue;
      let newIdom = -1;
      for (const p of ps) {
        if (p !== undefined && (loopIdom[p] ?? -1) >= 0) {
          newIdom = newIdom < 0 ? p : intersectLoopDom(p, newIdom);
        }
      }
      if (newIdom >= 0 && loopIdom[bid] !== newIdom) {
        loopIdom[bid] = newIdom;
        loopDomChanged = true;
      }
    }
  }
  function dominatesBlock(a: number, b: number): boolean {
    if (a === b) return true;
    if ((domRpoIndex[a] ?? -1) < 0 || (domRpoIndex[b] ?? -1) < 0) return false;
    let cur = b;
    while (cur !== fn.entry && cur >= 0) {
      const next = loopIdom[cur] ?? -1;
      if (next === a) return true;
      if (next === cur) break;
      cur = next;
    }
    return a === fn.entry;
  }

  // Identify dedicated cold miss blocks (IC misses from property/element/global
  // probes, and `!$inlDone` inline-candidate call fallbacks). Dirty-flag
  // property invalidation (`cp.propSlot = absent`) is ONLY applied on these
  // truly cold miss blocks — warm conditional user calls (e.g. `next.recalculate()`)
  // and `storeRefreshOps`/`objectWriteOps` stay eager so remaining reads in the
  // same iteration never fall back to runtime `getPropertyValue`.
  const coldMissBlocks = new Set<number>();
  {
    const excTargets = new Set<number>();
    const constBoolVals = new Map<number, boolean>();
    const boolSlotFlags = new Uint8Array(fn.slots.length); // bit 0: false, bit 1: true, bit 2: non-const/param
    for (let s = 0; s < fn.slots.length; s++) {
      if (fn.slots[s] !== "boolean" || paramSlots[s] === 1)
        boolSlotFlags[s] = 4;
    }
    for (const bid of domRpo) {
      const blk = fn.blocks[bid];
      if (blk === undefined) continue;
      if (blk.exception !== undefined) excTargets.add(blk.exception.target);
      const t = blk.terminator;
      if (
        (t.kind === "record" ||
          t.kind === "record-cell" ||
          t.kind === "cell") &&
        t.operation === "read"
      )
        boolSlotFlags[t.slot] = 4;
      for (const op of blk.instructions) {
        if (op === undefined) continue;
        if (op.kind === "constant") {
          const val = op.value;
          if (typeof val === "boolean") constBoolVals.set(op.id, val);
        } else if (op.kind === "store" && fn.slots[op.slot] === "boolean") {
          const bv = constBoolVals.get(op.value);
          if (bv === false)
            boolSlotFlags[op.slot] = (boolSlotFlags[op.slot] ?? 0) | 1;
          else if (bv === true)
            boolSlotFlags[op.slot] = (boolSlotFlags[op.slot] ?? 0) | 2;
          else boolSlotFlags[op.slot] = 4;
        }
      }
    }
    function blockStartsScriptFallback(targetId: number): boolean {
      let curId = targetId;
      for (let hop = 0; hop < 3; hop++) {
        const blk = fn.blocks[curId];
        if (blk === undefined) return false;
        for (const op of blk.instructions) {
          if (
            op !== undefined &&
            (op.kind === "script-entry" ||
              op.kind === "call-indirect" ||
              (op.kind === "host-call" &&
                op.operation === "native-function-signature"))
          )
            return true;
        }
        const bTerm = blk.terminator;
        if (bTerm.kind !== "jump") return false;
        curId = bTerm.target;
      }
      return false;
    }
    function blockHasNativeSigDispatch(targetId: number): boolean {
      const blk = fn.blocks[targetId];
      if (blk === undefined) return false;
      for (const op of blk.instructions) {
        if (
          op !== undefined &&
          op.kind === "host-call" &&
          op.operation === "native-function-signature"
        )
          return true;
      }
      return false;
    }
    const missEdges = new Set<string>();
    for (const bid of domRpo) {
      const blk = fn.blocks[bid];
      if (blk === undefined) continue;
      const term = blk.terminator;
      if (term.kind !== "branch") continue;
      let lastLoadId = -1;
      let lastStoreId = -1;
      let lastGlobalId = -1;
      const loadAliases = new Set<number>();
      const loadAliasSlots = new Set<number>();
      const storeAliases = new Set<number>();
      const storeAliasSlots = new Set<number>();
      const globalAliases = new Set<number>();
      const globalAliasSlots = new Set<number>();
      const refNones = new Set<number>();
      const absentVals = new Set<number>();
      const notAbsentVals = new Set<number>();
      const notStoreVals = new Set<number>();
      const globalMissVals = new Set<number>();
      const globalHitVals = new Set<number>();
      const optRefNullVals = new Set<number>();
      const optRefNonNullVals = new Set<number>();
      const doneLoadVals = new Set<number>();
      const notDoneVals = new Set<number>();
      for (const op of blk.instructions) {
        if (op === undefined) continue;
        if (
          op.kind === "property-load" ||
          op.kind === "global-chain" ||
          op.kind === "element-load" ||
          op.kind === "general-element-load" ||
          op.kind === "element-length"
        ) {
          lastLoadId = op.id;
          loadAliases.clear();
          loadAliasSlots.clear();
          loadAliases.add(op.id);
        } else if (
          op.kind === "property-store" ||
          op.kind === "element-store" ||
          op.kind === "general-element-store"
        ) {
          lastStoreId = op.id;
          storeAliases.clear();
          storeAliasSlots.clear();
          notStoreVals.clear();
          storeAliases.add(op.id);
        } else if (op.kind === "global-cell") {
          lastGlobalId = op.id;
          globalAliases.clear();
          globalAliasSlots.clear();
          globalMissVals.clear();
          globalHitVals.clear();
          globalAliases.add(op.id);
        } else if (op.kind === "reference-none") {
          refNones.add(op.id);
        } else if (op.kind === "store") {
          if (loadAliases.has(op.value)) loadAliasSlots.add(op.slot);
          else loadAliasSlots.delete(op.slot);
          if (storeAliases.has(op.value)) storeAliasSlots.add(op.slot);
          else storeAliasSlots.delete(op.slot);
          if (globalAliases.has(op.value)) globalAliasSlots.add(op.slot);
          else globalAliasSlots.delete(op.slot);
        } else if (op.kind === "load") {
          if (loadAliasSlots.has(op.slot)) loadAliases.add(op.id);
          if (storeAliasSlots.has(op.slot)) storeAliases.add(op.id);
          if (globalAliasSlots.has(op.slot)) globalAliases.add(op.id);
          if (boolSlotFlags[op.slot] === 3) doneLoadVals.add(op.id);
        } else if (op.kind === "general-is" && op.type === "absent") {
          // `absent` is ONLY produced by property/element/length cache probes
          // (even when the probe happened in a predecessor block).
          absentVals.add(op.id);
        } else if (
          op.kind === "binary" &&
          (op.operator === "===" || op.operator === "!==")
        ) {
          const cmpNone = refNones.has(op.left) || refNones.has(op.right);
          const cmpGlobal =
            (globalAliases.has(op.left) && refNones.has(op.right)) ||
            (globalAliases.has(op.right) && refNones.has(op.left));
          if (cmpGlobal) {
            if (op.operator === "===") globalMissVals.add(op.id);
            else globalHitVals.add(op.id);
          } else if (cmpNone) {
            if (op.operator === "===") optRefNullVals.add(op.id);
            else optRefNonNullVals.add(op.id);
          }
        } else if (op.kind === "unary" && op.operator === "!") {
          if (absentVals.has(op.operand)) notAbsentVals.add(op.id);
          if (storeAliases.has(op.operand)) notStoreVals.add(op.id);
          if (globalMissVals.has(op.operand)) globalHitVals.add(op.id);
          if (globalHitVals.has(op.operand)) globalMissVals.add(op.id);
          if (optRefNullVals.has(op.operand)) optRefNonNullVals.add(op.id);
          if (optRefNonNullVals.has(op.operand)) optRefNullVals.add(op.id);
          if (doneLoadVals.has(op.operand)) notDoneVals.add(op.id);
        }
      }
      let missTarget: number | undefined;
      if (absentVals.has(term.condition)) missTarget = term.consequent;
      else if (notAbsentVals.has(term.condition)) missTarget = term.alternate;
      else if (lastStoreId >= 0 && storeAliases.has(term.condition))
        missTarget = term.alternate;
      else if (lastStoreId >= 0 && notStoreVals.has(term.condition))
        missTarget = term.consequent;
      else if (lastGlobalId >= 0 && globalMissVals.has(term.condition))
        missTarget = term.consequent;
      else if (lastGlobalId >= 0 && globalHitVals.has(term.condition))
        missTarget = term.alternate;
      else if (
        (notDoneVals.has(term.condition) ||
          optRefNullVals.has(term.condition)) &&
        blockStartsScriptFallback(term.consequent)
      )
        missTarget = term.consequent;
      else if (
        (doneLoadVals.has(term.condition) ||
          optRefNonNullVals.has(term.condition)) &&
        blockStartsScriptFallback(term.alternate)
      )
        missTarget = term.alternate;
      else if (blockHasNativeSigDispatch(term.consequent))
        missTarget = term.consequent;
      else if (blockHasNativeSigDispatch(term.alternate))
        missTarget = term.alternate;
      if (missTarget !== undefined)
        missEdges.add(String(bid) + "->" + String(missTarget));
    }
    let coldChanged = true;
    while (coldChanged) {
      coldChanged = false;
      for (const bid of domRpo) {
        if (bid === fn.entry || coldMissBlocks.has(bid)) continue;
        if (excTargets.has(bid)) continue;
        const blk = fn.blocks[bid];
        if (blk === undefined) continue;
        const ps = domPreds[bid];
        if (ps === undefined || ps.length === 0) continue;
        let allCold = true;
        for (const p of ps) {
          if (
            p === undefined ||
            (!missEdges.has(String(p) + "->" + String(bid)) &&
              !coldMissBlocks.has(p))
          ) {
            allCold = false;
            break;
          }
        }
        if (allCold) {
          coldMissBlocks.add(bid);
          coldChanged = true;
        }
      }
    }
  }

  const loopInfo = new Map<NaturalLoop, LoopInfo | undefined>();
  const loopRejectReason = new Map<NaturalLoop, string>();
  function inspectLoop(loop: NaturalLoop): LoopInfo | undefined {
    if (loopInfo.has(loop)) return loopInfo.get(loop);
    const entry = preheader(loop);
    if (entry === undefined) {
      loopInfo.set(loop, undefined);
      loopRejectReason.set(loop, "no-preheader");
      return undefined;
    }
    const invalidatingOps = new Set<Instruction>();
    const invalidatingTerminators = new Set<number>();
    const invalidatingBlocks = new Set<number>();
    const rawStoreOps: {
      readonly op: Instruction;
      readonly blockId: number;
      readonly site: number;
    }[] = [];
    const writtenSlots = new Set<number>();
    for (const w of loop.writes) writtenSlots.add(w);
    const singleStoreValue = new Map<number, number>();
    const singleStoreLoc = new Map<
      number,
      { readonly blockId: number; readonly index: number }
    >();
    const singleRecordRead = new Map<
      number,
      {
        readonly object: number;
        readonly record: number;
        readonly field: number;
      }
    >();
    const multiWriteSlots = new Set<number>();
    function markWrite(
      slot: number,
      storeVal?: number,
      recRead?: {
        readonly object: number;
        readonly record: number;
        readonly field: number;
      },
      storeLoc?: { readonly blockId: number; readonly index: number },
    ): void {
      if (multiWriteSlots.has(slot)) return;
      if (singleStoreValue.has(slot) || singleRecordRead.has(slot)) {
        singleStoreValue.delete(slot);
        singleStoreLoc.delete(slot);
        singleRecordRead.delete(slot);
        multiWriteSlots.add(slot);
        return;
      }
      if (storeVal !== undefined) {
        singleStoreValue.set(slot, storeVal);
        if (storeLoc !== undefined) singleStoreLoc.set(slot, storeLoc);
      } else if (recRead !== undefined) singleRecordRead.set(slot, recRead);
      else multiWriteSlots.add(slot);
    }
    for (const id of loop.body) {
      const block = fn.blocks[id];
      if (block === undefined) {
        loopInfo.set(loop, undefined);
        loopRejectReason.set(loop, "missing-block");
        return undefined;
      }
      // Reject irreducible loops (including cycles covering fn.entry).
      if (id === fn.entry) {
        loopInfo.set(loop, undefined);
        loopRejectReason.set(loop, "irreducible");
        return undefined;
      }
      if (id !== loop.header) {
        for (const from of predecessors.get(id) ?? []) {
          if (!loop.body.has(from)) {
            loopInfo.set(loop, undefined);
            loopRejectReason.set(loop, "irreducible");
            return undefined;
          }
        }
      }
      // Reject loops with an internal exception handler.
      if (
        block.exception !== undefined &&
        loop.body.has(block.exception.target)
      ) {
        loopInfo.set(loop, undefined);
        loopRejectReason.set(loop, "internal-exception");
        return undefined;
      }
      const term = block.terminator;
      if (
        term.kind === "record" ||
        term.kind === "record-cell" ||
        term.kind === "cell"
      ) {
        if (term.operation === "read") {
          writtenSlots.add(term.slot);
          if (term.kind === "record") {
            markWrite(term.slot, undefined, {
              object: term.object,
              record: term.record,
              field: term.field,
            });
          } else {
            markWrite(term.slot);
          }
        } else if (term.kind !== "record" || watchedRecords.has(term.record)) {
          invalidatingTerminators.add(id);
          invalidatingBlocks.add(id);
        }
      }
      for (let opIdx = 0; opIdx < block.instructions.length; opIdx++) {
        const op = block.instructions[opIdx];
        if (op === undefined) throw "property cache instruction invariant";
        visited++;
        if (op.kind === "store")
          markWrite(op.slot, op.value, undefined, {
            blockId: id,
            index: opIdx,
          });
        if (op.kind === "property-store") {
          rawStoreOps.push({ op, blockId: id, site: op.site });
        } else if (mayHardInvalidateProperties(op)) {
          invalidatingOps.add(op);
          invalidatingBlocks.add(id);
        }
      }
    }
    for (const slot of multiWriteSlots) {
      singleStoreValue.delete(slot);
      singleStoreLoc.delete(slot);
      singleRecordRead.delete(slot);
    }
    if (effectBudgetExhausted) return undefined;
    const hitBlockers = new Set<number>();
    if (!hasCleanIteration(loop, invalidatingBlocks, hitBlockers)) {
      loopInfo.set(loop, undefined);
      const reasons: string[] = [];
      for (const bId of hitBlockers) {
        if (reasons.length >= 4) break;
        const b = fn.blocks[bId];
        if (b === undefined) continue;
        for (const op of b.instructions) {
          if (op !== undefined && invalidatingOps.has(op)) {
            reasons.push(
              op.kind === "call"
                ? "b" +
                    String(bId) +
                    ":call(" +
                    (callReason.get(op.target) ?? "?") +
                    ")"
                : "b" + String(bId) + ":" + op.kind,
            );
          }
        }
        if (invalidatingTerminators.has(bId))
          reasons.push("b" + String(bId) + ":write-term");
      }
      loopRejectReason.set(loop, "no-clean-iter:" + reasons.join(","));
      return undefined;
    }
    const storeOps: LoopStoreOp[] = [];
    const info: LoopInfo = {
      preheader: entry,
      invalidatingOps,
      invalidatingTerminators,
      invalidatingBlocks,
      storeOps,
      writtenSlots,
      singleStoreValue,
      singleStoreLoc,
      singleRecordRead,
    };
    for (const raw of rawStoreOps) {
      const siteExpr = traceInvariant(raw.site, info, true);
      const key =
        siteExpr === undefined ? undefined : siteExprPropName(siteExpr);
      storeOps.push({ op: raw.op, blockId: raw.blockId, key });
    }
    loopInfo.set(loop, info);
    return info;
  }

  function traceRecordField(
    objectId: number,
    record: number,
    fieldIdx: number,
    proven: boolean,
    info: LoopInfo,
    requireNonNullRef: boolean,
    depth: number,
  ): InvariantExpr | undefined {
    const field = module.records?.[record]?.fields[fieldIdx];
    if (field === undefined) return undefined;
    const immutable =
      !field.mutable ||
      !mutatedRecordFields.has(String(record) + ":" + String(fieldIdx));
    if (!immutable) return undefined;
    if (requireNonNullRef && field.type !== "reference") return undefined;
    const object = traceInvariant(objectId, info, true, depth + 1);
    return object === undefined
      ? undefined
      : {
          kind: "record-read",
          object,
          record,
          field: fieldIdx,
          fieldType: field.type,
          proven,
        };
  }

  /** Trace a non-trapping, loop-invariant expression whose root slots are
   * non-optional references (for record-read chains) or invariant slots.
   * Resolves same-block and single-predecessor temp slot spills created by
   * `compact-slots` or `record` read terminators. */
  function traceInvariant(
    valueId: number,
    info: LoopInfo,
    requireNonNullRef: boolean,
    depth: number = 0,
  ): InvariantExpr | undefined {
    if (depth > maxInvariantChainDepth) return undefined;
    const def = definitions.get(valueId);
    if (def === undefined) return undefined;
    if (def.kind === "closure-environment") {
      return { kind: "closure-env" };
    }
    if (def.kind === "load") {
      const type = fn.slots[def.slot];
      if (type === undefined) return undefined;
      if (requireNonNullRef && type !== "reference") return undefined;
      if (!info.writtenSlots.has(def.slot))
        return { kind: "slot", slot: def.slot, type };
      // Walk backward in the defining block, and through up to 2 unique
      // single-predecessor blocks (e.g. a `record` read terminator whose
      // consequent immediately loads its result slot).
      let curBlockId = blockOfDef.get(valueId);
      let scanFromDef = true;
      for (let hop = 0; hop < 3 && curBlockId !== undefined; hop++) {
        const curBlock = fn.blocks[curBlockId];
        if (curBlock === undefined) break;
        let startIdx = curBlock.instructions.length - 1;
        if (scanFromDef) {
          startIdx = -1;
          for (let i = 0; i < curBlock.instructions.length; i++) {
            if (curBlock.instructions[i] === def) {
              startIdx = i - 1;
              break;
            }
          }
          scanFromDef = false;
        }
        for (let i = startIdx; i >= 0; i--) {
          const prev = curBlock.instructions[i];
          if (
            prev !== undefined &&
            prev.kind === "store" &&
            prev.slot === def.slot
          ) {
            return traceInvariant(
              prev.value,
              info,
              requireNonNullRef,
              depth + 1,
            );
          }
        }
        const preds = predecessors.get(curBlockId);
        if (preds === undefined || preds.length !== 1) break;
        const predId = preds[0];
        if (predId === undefined) break;
        const predBlock = fn.blocks[predId];
        if (predBlock === undefined) break;
        const pTerm = predBlock.terminator;
        if (
          pTerm.kind === "record" &&
          pTerm.operation === "read" &&
          pTerm.slot === def.slot &&
          pTerm.consequent === curBlockId
        ) {
          return traceRecordField(
            pTerm.object,
            pTerm.record,
            pTerm.field,
            false,
            info,
            requireNonNullRef,
            depth,
          );
        }
        if (pTerm.kind !== "jump" && pTerm.kind !== "record") break;
        curBlockId = predId;
      }
      const single = info.singleStoreValue.get(def.slot);
      if (single !== undefined)
        return traceInvariant(single, info, requireNonNullRef, depth + 1);
      const singleRec = info.singleRecordRead.get(def.slot);
      if (singleRec !== undefined)
        return traceRecordField(
          singleRec.object,
          singleRec.record,
          singleRec.field,
          false,
          info,
          requireNonNullRef,
          depth,
        );
      return undefined;
    }
    if (def.kind === "constant" && !requireNonNullRef)
      return { kind: "constant", value: def.value };
    if (def.kind === "function-environment") {
      if (requireNonNullRef) return undefined;
      const callee = traceInvariant(def.callee, info, true, depth + 1);
      return callee === undefined
        ? undefined
        : { kind: "function-env", callee };
    }
    if (def.kind === "record-read") {
      return traceRecordField(
        def.object,
        def.record,
        def.field,
        true,
        info,
        requireNonNullRef,
        depth,
      );
    }
    return undefined;
  }

  const slots: ScalarType[] = fn.slots.slice();

  // Phase 1: Select loop-invariant global-cell candidates per loop.
  const globalCounts = new Map<NaturalLoop, Map<string, GlobalCountEntry>>();
  const globalOpTarget = new Map<
    GlobalCellOp,
    { readonly loop: NaturalLoop; readonly key: string }
  >();

  for (const block of fn.blocks) {
    if (block === undefined) continue;
    const loops = enclosing.get(block.id);
    if (loops === undefined) continue;
    const weight = loops.length <= 1 ? 1 : loops.length === 2 ? 4 : 16;
    for (const op of block.instructions) {
      if (op === undefined || op.kind !== "global-cell") continue;
      for (const loop of loops) {
        if (loop === undefined) continue;
        const info = inspectLoop(loop);
        if (info === undefined) {
          remarks?.({
            pass: "cache-loop-properties",
            outcome: "missed",
            function: fn.name,
            start: op.start,
            end: op.end,
            message:
              "global-cell loop rejected (no preheader or no clean iteration)",
          });
          continue;
        }
        const scope = traceInvariant(op.scope, info, true);
        const cache = traceInvariant(op.cache, info, true);
        if (
          scope === undefined ||
          cache === undefined ||
          !exprInitAtExit(info.preheader.id, scope) ||
          !exprInitAtExit(info.preheader.id, cache)
        ) {
          remarks?.({
            pass: "cache-loop-properties",
            outcome: "missed",
            function: fn.name,
            start: op.start,
            end: op.end,
            message:
              "global-cell operand not invariant: scope=" +
              (scope === undefined
                ? (definitions.get(op.scope)?.kind ?? "?")
                : "ok") +
              " cache=" +
              (cache === undefined
                ? (definitions.get(op.cache)?.kind ?? "?")
                : "ok"),
          });
          continue;
        }
        const key =
          (op.epochBoxRecord !== undefined ? "D|" : "S|") +
          exprKey(scope) +
          "|" +
          exprKey(cache) +
          "|" +
          String(op.scopeRecord) +
          "|" +
          String(op.cacheRecord);
        let map = globalCounts.get(loop);
        if (map === undefined) {
          map = new Map<string, GlobalCountEntry>();
          globalCounts.set(loop, map);
        }
        const entry = map.get(key);
        if (entry === undefined)
          map.set(key, { count: weight, template: op, scope, cache });
        else entry.count += weight;
        globalOpTarget.set(op, { loop, key });
        break;
      }
    }
  }
  if (effectBudgetExhausted) return undefined;

  const selectedGlobals = new Map<NaturalLoop, Map<string, CachedGlobal>>();
  for (const [loop, counts] of globalCounts) {
    const entries: { readonly key: string; readonly item: GlobalCountEntry }[] =
      [];
    for (const [k, v] of counts) entries.push({ key: k, item: v });
    entries.sort((a, b) => b.item.count - a.item.count);
    const limit = Math.min(entries.length, maxCachedGlobalsPerLoop);
    const chosen = new Map<string, CachedGlobal>();
    for (let i = 0; i < limit; i++) {
      const pair = entries[i];
      if (pair === undefined) continue;
      const key = pair.key;
      const item = pair.item;
      const cellSlot = slots.length;
      slots.push("optional-reference");
      chosen.set(key, {
        key,
        template: item.template,
        scope: item.scope,
        cache: item.cache,
        cellSlot,
      });
    }
    if (chosen.size > 0) selectedGlobals.set(loop, chosen);
  }

  // Detect GlobalCell.value reads and general slots fed solely by a cached
  // global-cell's value (+ cold invalidating fallbacks), so chained
  // property-loads (e.g. `Math.floor`) can hoist too!
  const loopGlobalValSlots = new Map<NaturalLoop, Map<number, CachedGlobal>>();
  // Track GlobalCell `record` read terminators and `record-read` instructions
  // reading GlobalCell.value (used both for bypassing on non-dirty loops and
  // for chaining property-loads like `Direction.FORWARD` on all loops).
  const bypassedGlobalReadTerms = new Map<
    number,
    { readonly loop: NaturalLoop; readonly cg: CachedGlobal }
  >();
  const bypassedGlobalReadOps = new Map<
    Instruction,
    { readonly loop: NaturalLoop; readonly cg: CachedGlobal }
  >();

  // Loops with many cold invalidating sites would multiply refresh chains
  // across every cold block, inflating function size past codegen cold-stub and
  // register-allocation budgets. Give such loops a single boolean `dirtySlot`
  // (plus a preheader-initialized `absentSlot` when properties are cached):
  // cold sites invalidate slots in-place with zero extra blocks (`none`/`absent`
  // + `dirty = true`), and a single shared latch check re-warms before the next
  // iteration. Skip `GlobalCell.value` bypasses on dirty loops so mid-iteration
  // invalidation falls cleanly back to the slow path on any remaining read,
  // while still allowing chained property-loads (which check `absent`) to hoist.
  const dirtyLoopSlots = new Map<NaturalLoop, number>();
  for (const [loop] of selectedGlobals) {
    const info = loopInfo.get(loop);
    if (info === undefined) continue;
    const invalSites =
      info.invalidatingOps.size + info.invalidatingTerminators.size;
    if (invalSites > 12 && !dirtyLoopSlots.has(loop)) {
      const dirtySlot = slots.length;
      slots.push("boolean");
      dirtyLoopSlots.set(loop, dirtySlot);
    }
  }

  for (const [loop, globals] of selectedGlobals) {
    const info = loopInfo.get(loop);
    if (info === undefined) continue;
    // Map each SSA value / slot inside the loop to the CachedGlobal it holds
    // (only when every write to that slot in the loop comes from that global).
    const idToGlobal = new Map<number, CachedGlobal>();
    const slotGlobalWriters = new Map<number, CachedGlobal>();
    const slotGlobalMixed = new Set<number>();
    for (const id of loop.body) {
      const block = fn.blocks[id];
      if (block === undefined) continue;
      for (const op of block.instructions) {
        if (op === undefined) continue;
        if (op.kind === "global-cell") {
          const target = globalOpTarget.get(op);
          if (target !== undefined && target.loop === loop) {
            const cg = globals.get(target.key);
            if (cg !== undefined) idToGlobal.set(op.id, cg);
          }
        }
      }
    }
    // Propagate through stores to temp slots (single-global-cell slots).
    for (const id of loop.body) {
      const block = fn.blocks[id];
      if (block === undefined) continue;
      for (const op of block.instructions) {
        if (op !== undefined && op.kind === "store") {
          if (slotGlobalMixed.has(op.slot)) continue;
          const cg = idToGlobal.get(op.value);
          const prev = slotGlobalWriters.get(op.slot);
          if (cg === undefined || (prev !== undefined && prev !== cg)) {
            slotGlobalMixed.add(op.slot);
            slotGlobalWriters.delete(op.slot);
          } else if (prev === undefined) {
            slotGlobalWriters.set(op.slot, cg);
          }
        }
      }
      const term = block.terminator;
      if (
        (term.kind === "record" ||
          term.kind === "record-cell" ||
          term.kind === "cell") &&
        term.operation === "read"
      ) {
        slotGlobalMixed.add(term.slot);
        slotGlobalWriters.delete(term.slot);
      }
    }
    function globalOfCellValue(valueId: number): CachedGlobal | undefined {
      let cur = valueId;
      for (let depth = 0; depth < 6; depth++) {
        const direct = idToGlobal.get(cur);
        if (direct !== undefined) return direct;
        const def = definitions.get(cur);
        if (def === undefined) return undefined;
        if (def.kind === "reference-value") cur = def.value;
        else if (def.kind === "load") {
          return slotGlobalMixed.has(def.slot)
            ? undefined
            : slotGlobalWriters.get(def.slot);
        } else return undefined;
      }
      return undefined;
    }

    // Find reads of `GlobalCell.value` (general field) from cached global cells,
    // and track which general slots receive that value.
    const valSlotCandidates = new Map<number, CachedGlobal>();
    const valSlotMixed = new Set<number>();
    function recordValWrite(slot: number, cg: CachedGlobal | undefined): void {
      if (valSlotMixed.has(slot)) return;
      const prev = valSlotCandidates.get(slot);
      if (cg === undefined || (prev !== undefined && prev !== cg)) {
        valSlotMixed.add(slot);
        valSlotCandidates.delete(slot);
      } else if (prev === undefined) {
        valSlotCandidates.set(slot, cg);
      }
    }
    const readValIds = new Map<number, CachedGlobal>();
    const candidateReadTerms: { blockId: number; cg: CachedGlobal }[] = [];
    const candidateReadOps: { op: Instruction; cg: CachedGlobal }[] = [];

    for (const id of loop.body) {
      const block = fn.blocks[id];
      if (block === undefined) continue;
      const isColdBlock = info.invalidatingBlocks.has(id);
      for (const op of block.instructions) {
        if (op === undefined) continue;
        if (op.kind === "record-read") {
          const cg = globalOfCellValue(op.object);
          const field = module.records?.[op.record]?.fields[op.field];
          if (
            cg !== undefined &&
            field !== undefined &&
            field.type === "general" &&
            (cg.cellRecord === undefined ||
              (cg.cellRecord === op.record && cg.valueField === op.field))
          ) {
            cg.cellRecord = op.record;
            cg.valueField = op.field;
            readValIds.set(op.id, cg);
            candidateReadOps.push({ op, cg });
          }
        } else if (op.kind === "store") {
          if (fn.slots[op.slot] === "general") {
            const fromRead = readValIds.get(op.value);
            if (fromRead !== undefined) {
              recordValWrite(op.slot, fromRead);
            } else {
              // Also allow a copy from another general slot that came from the
              // same global read (e.g. temp slot -> result slot).
              const srcDef = definitions.get(op.value);
              const fromCopy =
                srcDef !== undefined &&
                srcDef.kind === "load" &&
                !valSlotMixed.has(srcDef.slot)
                  ? valSlotCandidates.get(srcDef.slot)
                  : undefined;
              if (fromCopy !== undefined) {
                recordValWrite(op.slot, fromCopy);
              } else if (!isColdBlock) {
                recordValWrite(op.slot, undefined);
              }
            }
          }
        }
      }
      const term = block.terminator;
      if (term.kind === "record" && term.operation === "read") {
        const cg = globalOfCellValue(term.object);
        const field = module.records?.[term.record]?.fields[term.field];
        if (
          cg !== undefined &&
          field !== undefined &&
          field.type === "general" &&
          fn.slots[term.slot] === "general" &&
          (cg.cellRecord === undefined ||
            (cg.cellRecord === term.record && cg.valueField === term.field))
        ) {
          cg.cellRecord = term.record;
          cg.valueField = term.field;
          recordValWrite(term.slot, cg);
          candidateReadTerms.push({ blockId: id, cg });
        } else if (!isColdBlock && fn.slots[term.slot] === "general") {
          recordValWrite(term.slot, undefined);
        }
      } else if (
        (term.kind === "record-cell" || term.kind === "cell") &&
        term.operation === "read" &&
        !isColdBlock &&
        fn.slots[term.slot] === "general"
      ) {
        recordValWrite(term.slot, undefined);
      }
    }

    // Second pass to pick up one-hop slot copies (`tempSlot -> exprSlot`) in
    // blocks that may have appeared earlier in block-ID order.
    for (let pass = 0; pass < 2; pass++) {
      for (const id of loop.body) {
        const block = fn.blocks[id];
        if (block === undefined || info.invalidatingBlocks.has(id)) continue;
        for (const op of block.instructions) {
          if (op === undefined || op.kind !== "store") continue;
          if (fn.slots[op.slot] !== "general") continue;
          if (readValIds.has(op.value)) continue;
          const srcDef = definitions.get(op.value);
          if (
            srcDef !== undefined &&
            srcDef.kind === "load" &&
            !valSlotMixed.has(srcDef.slot)
          ) {
            const srcCg = valSlotCandidates.get(srcDef.slot);
            if (srcCg !== undefined && !valSlotMixed.has(op.slot)) {
              // Only upgrade if not written by anything else in non-cold blocks.
              const cur = valSlotCandidates.get(op.slot);
              if (cur === undefined) valSlotCandidates.set(op.slot, srcCg);
            }
          }
        }
      }
    }

    // Re-verify: any general slot written in a non-cold block by something
    // OTHER than a GlobalCell.value read (or copy of one) must be marked mixed!
    let changed = true;
    while (changed) {
      changed = false;
      for (const id of loop.body) {
        const block = fn.blocks[id];
        if (block === undefined || info.invalidatingBlocks.has(id)) continue;
        for (const op of block.instructions) {
          if (op === undefined || op.kind !== "store") continue;
          if (valSlotMixed.has(op.slot)) continue;
          const cur = valSlotCandidates.get(op.slot);
          if (cur === undefined) continue;
          const direct = readValIds.get(op.value);
          if (direct === cur) continue;
          const srcDef = definitions.get(op.value);
          if (
            srcDef !== undefined &&
            srcDef.kind === "load" &&
            !valSlotMixed.has(srcDef.slot) &&
            valSlotCandidates.get(srcDef.slot) === cur
          )
            continue;
          valSlotMixed.add(op.slot);
          valSlotCandidates.delete(op.slot);
          changed = true;
        }
        const term = block.terminator;
        if (
          (term.kind === "record" ||
            term.kind === "record-cell" ||
            term.kind === "cell") &&
          term.operation === "read"
        ) {
          if (valSlotMixed.has(term.slot)) continue;
          const cur = valSlotCandidates.get(term.slot);
          if (cur === undefined) continue;
          const isMatchedRead =
            term.kind === "record" &&
            candidateReadTerms.some(
              (entry) => entry.blockId === id && entry.cg === cur,
            );
          if (!isMatchedRead) {
            valSlotMixed.add(term.slot);
            valSlotCandidates.delete(term.slot);
            changed = true;
          }
        }
      }
    }

    const validMap = new Map<number, CachedGlobal>();
    for (const [slot, cg] of valSlotCandidates) {
      if (!valSlotMixed.has(slot) && cg.cellRecord !== undefined) {
        if (cg.valSlot === undefined) {
          cg.valSlot = slots.length;
          slots.push("general");
        }
        validMap.set(slot, cg);
      }
    }
    // Also allocate valSlot for any CachedGlobal whose GlobalCell.value read
    // was found even if compact-slots reused the destination slot later in the
    // loop, so local reaching-diamond matching can still chain property-loads!
    for (const item of candidateReadTerms) {
      if (item.cg.cellRecord !== undefined && item.cg.valSlot === undefined) {
        item.cg.valSlot = slots.length;
        slots.push("general");
      }
      if (item.cg.valSlot !== undefined)
        bypassedGlobalReadTerms.set(item.blockId, { loop, cg: item.cg });
    }
    for (const item of candidateReadOps) {
      if (item.cg.cellRecord !== undefined && item.cg.valSlot === undefined) {
        item.cg.valSlot = slots.length;
        slots.push("general");
      }
      if (item.cg.valSlot !== undefined)
        bypassedGlobalReadOps.set(item.op, { loop, cg: item.cg });
    }
    if (validMap.size > 0) loopGlobalValSlots.set(loop, validMap);
  }

  /** Local backward reaching-definition check for `slot` at `op` inside
   * `block`: resolves `compact-slots` reuse by tracing through local slot
   * copies and a `if (cell) GlobalCell.value else coldFallback` join diamond! */
  function reachingCachedGlobal(
    block: Block,
    op: Instruction,
    slot: number,
    loop: NaturalLoop,
    info: LoopInfo,
  ): CachedGlobal | undefined {
    const loopWide = loopGlobalValSlots.get(loop)?.get(slot);
    if (loopWide !== undefined) return loopWide;
    const globals = selectedGlobals.get(loop);
    if (globals === undefined || globals.size === 0) return undefined;

    let curSlot = slot;
    let curBlock = block;
    let startIdx = -1;
    for (let i = 0; i < curBlock.instructions.length; i++) {
      if (curBlock.instructions[i] === op) {
        startIdx = i - 1;
        break;
      }
    }
    for (let step = 0; step < 16; step++) {
      // Scan backwards in curBlock for writes to curSlot.
      let foundInBlock = false;
      for (let i = startIdx; i >= 0; i--) {
        const prev = curBlock.instructions[i];
        if (
          prev === undefined ||
          prev.kind !== "store" ||
          prev.slot !== curSlot
        )
          continue;
        const valDef = definitions.get(prev.value);
        if (valDef === undefined) return undefined;
        const readCg = bypassedGlobalReadOps.get(valDef);
        if (readCg !== undefined && readCg.loop === loop) return readCg.cg;
        if (valDef.kind === "load") {
          curSlot = valDef.slot;
          startIdx = i - 1;
          foundInBlock = true;
          break;
        }
        return undefined;
      }
      if (foundInBlock) continue;
      // Not written earlier in curBlock: inspect predecessors.
      const preds = predecessors.get(curBlock.id);
      if (preds === undefined || preds.length === 0) return undefined;
      if (preds.length === 1) {
        const predId = preds[0];
        if (predId === undefined || !loop.body.has(predId)) return undefined;
        const pred = fn.blocks[predId];
        if (pred === undefined) return undefined;
        const pTerm = pred.terminator;
        if (
          pTerm.kind === "record" &&
          pTerm.operation === "read" &&
          pTerm.consequent === curBlock.id
        ) {
          if (pTerm.slot === curSlot) {
            const readCg = bypassedGlobalReadTerms.get(predId);
            return readCg !== undefined && readCg.loop === loop
              ? readCg.cg
              : undefined;
          }
          curBlock = pred;
          startIdx = curBlock.instructions.length - 1;
          continue;
        }
        if (pTerm.kind !== "jump" && pTerm.kind !== "branch") return undefined;
        curBlock = pred;
        startIdx = curBlock.instructions.length - 1;
        continue;
      }
      // Join block (e.g. `if (cell !== undefined) GlobalCell.value else getIdentifierValue`):
      // Every predecessor must be either a cold invalidating branch OR a
      // GlobalCell.value read of the SAME CachedGlobal into curSlot.
      function isColdBranch(blockId: number, depth: number = 0): boolean {
        if (info.invalidatingBlocks.has(blockId)) return true;
        if (depth >= 3) return false;
        const p = predecessors.get(blockId);
        if (p === undefined || p.length !== 1) return false;
        const only = p[0];
        return (
          only !== undefined &&
          loop.body.has(only) &&
          isColdBranch(only, depth + 1)
        );
      }
      let matchedCg: CachedGlobal | undefined = undefined;
      for (const predId of preds) {
        if (predId === undefined || !loop.body.has(predId)) return undefined;
        if (isColdBranch(predId)) continue;
        const pred = fn.blocks[predId];
        if (pred === undefined) return undefined;
        const predCg = predWritesSlotFromGlobal(
          pred,
          curBlock.id,
          curSlot,
          loop,
          info,
        );
        if (predCg === undefined) return undefined;
        if (matchedCg === undefined) matchedCg = predCg;
        else if (matchedCg !== predCg) return undefined;
      }
      return matchedCg;
    }
    return undefined;
  }

  /** Whether `pred` (ending into `targetId`) writes `slot` solely from a
   * cached GlobalCell.value read (directly or via 1-hop jump/store copy). */
  function predWritesSlotFromGlobal(
    pred: Block,
    targetId: number,
    slot: number,
    loop: NaturalLoop,
    info: LoopInfo,
    depth: number = 0,
  ): CachedGlobal | undefined {
    if (depth > 3) return undefined;
    if (info.invalidatingBlocks.has(pred.id)) return undefined;
    const pTerm = pred.terminator;
    if (
      pTerm.kind === "record" &&
      pTerm.operation === "read" &&
      pTerm.slot === slot &&
      pTerm.consequent === targetId
    ) {
      const readCg = bypassedGlobalReadTerms.get(pred.id);
      return readCg !== undefined && readCg.loop === loop
        ? readCg.cg
        : undefined;
    }
    if (
      pTerm.kind !== "jump" &&
      pTerm.kind !== "branch" &&
      !(
        pTerm.kind === "record" &&
        pTerm.operation === "read" &&
        pTerm.consequent === targetId
      )
    )
      return undefined;
    let curSlot = slot;
    for (let i = pred.instructions.length - 1; i >= 0; i--) {
      const prev = pred.instructions[i];
      if (prev === undefined || prev.kind !== "store" || prev.slot !== curSlot)
        continue;
      const valDef = definitions.get(prev.value);
      if (valDef === undefined) return undefined;
      const readCg = bypassedGlobalReadOps.get(valDef);
      if (readCg !== undefined && readCg.loop === loop) return readCg.cg;
      if (valDef.kind === "load") {
        curSlot = valDef.slot;
        continue;
      }
      return undefined;
    }
    const preds = predecessors.get(pred.id);
    if (preds !== undefined && preds.length === 1) {
      const prevId = preds[0];
      if (prevId !== undefined && loop.body.has(prevId)) {
        const prevBlock = fn.blocks[prevId];
        if (prevBlock !== undefined)
          return predWritesSlotFromGlobal(
            prevBlock,
            pred.id,
            curSlot,
            loop,
            info,
            depth + 1,
          );
      }
    }
    return undefined;
  }

  /** Resolve a `general` slot that is only a copy of a loop-invariant `general`
   * slot inside `loop` (through local block stores and dominating single-store
   * loop temporaries such as inlined receiver/argument copies). */
  function resolveInvariantGeneralSlot(
    block: Block,
    op: Instruction,
    slot: number,
    info: LoopInfo,
  ): number | undefined {
    if (!info.writtenSlots.has(slot)) return slot;
    let curBlock = block;
    let curIndex = -1;
    for (let i = 0; i < curBlock.instructions.length; i++) {
      if (curBlock.instructions[i] === op) {
        curIndex = i;
        break;
      }
    }
    if (curIndex < 0) return undefined;
    let curSlot = slot;
    for (let hop = 0; hop < 8; hop++) {
      let localFound = false;
      for (let i = curIndex - 1; i >= 0; i--) {
        const prev = curBlock.instructions[i];
        if (
          prev === undefined ||
          prev.kind !== "store" ||
          prev.slot !== curSlot
        )
          continue;
        const valDef = definitions.get(prev.value);
        if (
          valDef === undefined ||
          valDef.kind !== "load" ||
          fn.slots[valDef.slot] !== "general"
        )
          return undefined;
        curSlot = valDef.slot;
        curIndex = i;
        if (!info.writtenSlots.has(curSlot)) return curSlot;
        localFound = true;
        break;
      }
      if (localFound) continue;
      const singleVal = info.singleStoreValue.get(curSlot);
      const singleLoc = info.singleStoreLoc.get(curSlot);
      if (singleVal === undefined || singleLoc === undefined) return undefined;
      if (
        singleLoc.blockId === curBlock.id
          ? singleLoc.index >= curIndex
          : !dominatesBlock(singleLoc.blockId, curBlock.id)
      )
        return undefined;
      const valDef = definitions.get(singleVal);
      if (
        valDef === undefined ||
        valDef.kind !== "load" ||
        fn.slots[valDef.slot] !== "general"
      )
        return undefined;
      const storeBlock = fn.blocks[singleLoc.blockId];
      if (storeBlock === undefined) return undefined;
      curSlot = valDef.slot;
      if (!info.writtenSlots.has(curSlot)) return curSlot;
      curBlock = storeBlock;
      curIndex = singleLoc.index;
    }
    return undefined;
  }

  // Phase 2: Select loop-invariant property-load and global-chain candidates per loop.
  const propCounts = new Map<NaturalLoop, Map<string, PropCountEntry>>();
  const propOpTarget = new Map<
    PropertyLoadOp | GlobalChainOp | ElementLengthOp,
    { readonly loop: NaturalLoop; readonly key: string }
  >();

  for (const block of fn.blocks) {
    if (block === undefined) continue;
    const loops = enclosing.get(block.id);
    if (loops === undefined) continue;
    const weight = loops.length <= 1 ? 1 : loops.length === 2 ? 4 : 16;
    for (const op of block.instructions) {
      if (op === undefined) continue;
      if (op.kind === "global-chain") {
        for (const loop of loops) {
          if (loop === undefined) continue;
          const info = inspectLoop(loop);
          if (info === undefined) continue;
          const site = traceInvariant(op.site, info, true);
          if (site === undefined || !exprInitAtExit(info.preheader.id, site))
            continue;
          // A hitting inline `property-store` never targets dictionary
          // `globalObject` or prototype-flagged namespace hops; any mutation
          // to a warmed global chain takes `writeProperty` (already in
          // `info.invalidatingBlocks`), so `global-chain` needs no per-store
          // refreshes.
          if (!hasCleanIteration(loop, info.invalidatingBlocks)) continue;
          const key = "gc|" + exprKey(site) + "|" + String(op.siteRecord);
          let map = propCounts.get(loop);
          if (map === undefined) {
            map = new Map<string, PropCountEntry>();
            propCounts.set(loop, map);
          }
          const entry = map.get(key);
          if (entry === undefined)
            map.set(key, {
              count: weight,
              template: undefined,
              chainTemplate: op,
              lengthTemplate: undefined,
              objectSlot: -1,
              fromGlobal: undefined,
              fromProp: undefined,
              objectWriteOps: undefined,
              storeRefreshOps: [],
              propKey: undefined,
              site,
            });
          else entry.count += weight;
          propOpTarget.set(op, { loop, key });
          break;
        }
        continue;
      }
      if (op.kind !== "property-load") continue;
      const objDef = definitions.get(op.object);
      if (
        objDef === undefined ||
        objDef.kind !== "load" ||
        fn.slots[objDef.slot] !== "general"
      ) {
        remarks?.({
          pass: "cache-loop-properties",
          outcome: "missed",
          function: fn.name,
          start: op.start,
          end: op.end,
          message:
            "property-load object not general load: " +
            (objDef === undefined ? "undef" : objDef.kind),
        });
        continue;
      }
      for (const loop of loops) {
        if (loop === undefined) continue;
        const info = inspectLoop(loop);
        if (info === undefined) {
          remarks?.({
            pass: "cache-loop-properties",
            outcome: "missed",
            function: fn.name,
            start: op.start,
            end: op.end,
            message:
              "property-load loop rejected: " +
              (loopRejectReason.get(loop) ?? "?"),
          });
          continue;
        }
        const site = traceInvariant(op.site, info, true);
        if (site === undefined || !exprInitAtExit(info.preheader.id, site)) {
          remarks?.({
            pass: "cache-loop-properties",
            outcome: "missed",
            function: fn.name,
            start: op.start,
            end: op.end,
            message:
              "property-load site not invariant: " +
              (definitions.get(op.site)?.kind ?? "?"),
          });
          continue;
        }
        let fromGlobal: CachedGlobal | undefined = undefined;
        let objectWriteOps: readonly Instruction[] | undefined = undefined;
        let objSlot = objDef.slot;
        const loadKey = siteExprPropName(site);
        const combinedBlockers = new Set<number>();
        for (const b of info.invalidatingBlocks) combinedBlockers.add(b);
        const storeRefreshOps: Instruction[] = [];
        for (const s of info.storeOps) {
          if (storeConflictsWithLoad(s.key, loadKey)) {
            combinedBlockers.add(s.blockId);
            storeRefreshOps.push(s.op);
          }
        }
        if (info.writtenSlots.has(objDef.slot)) {
          const resolvedRoot = resolveInvariantGeneralSlot(
            block,
            op,
            objDef.slot,
            info,
          );
          if (resolvedRoot !== undefined) {
            objSlot = resolvedRoot;
          } else {
            const cg = reachingCachedGlobal(block, op, objDef.slot, loop, info);
            const cgValSlot = cg !== undefined ? cg.valSlot : undefined;
            if (cg !== undefined && cgValSlot !== undefined) {
              fromGlobal = cg;
              objSlot = cgValSlot;
            } else {
              // If `objDef.slot` is only reassigned on cold branches inside the
              // loop (e.g. `if (values.length === 64) values = []`), cache the
              // property and refresh immediately after each store to `objDef.slot`.
              const writeOps: Instruction[] = [];
              let termWritesSlot = false;
              for (const bId of loop.body) {
                const b = fn.blocks[bId];
                if (b === undefined) continue;
                const bTerm = b.terminator;
                if (
                  (bTerm.kind === "record" ||
                    bTerm.kind === "record-cell" ||
                    bTerm.kind === "cell") &&
                  bTerm.operation === "read" &&
                  bTerm.slot === objDef.slot
                ) {
                  termWritesSlot = true;
                  break;
                }
                for (const bOp of b.instructions) {
                  if (
                    bOp !== undefined &&
                    bOp.kind === "store" &&
                    bOp.slot === objDef.slot
                  ) {
                    writeOps.push(bOp);
                    combinedBlockers.add(bId);
                  }
                }
              }
              if (termWritesSlot || writeOps.length === 0) {
                remarks?.({
                  pass: "cache-loop-properties",
                  outcome: "missed",
                  function: fn.name,
                  start: op.start,
                  end: op.end,
                  message:
                    "property-load object slot written in loop (slot " +
                    String(objDef.slot) +
                    ")",
                });
                continue;
              }
              objectWriteOps = writeOps;
            }
          }
        }
        if (!hasCleanIteration(loop, combinedBlockers)) {
          remarks?.({
            pass: "cache-loop-properties",
            outcome: "missed",
            function: fn.name,
            start: op.start,
            end: op.end,
            message:
              "property-load blocked by conflicting store or object write",
          });
          continue;
        }
        if (
          fromGlobal === undefined &&
          !isSlotInitAtExit(info.preheader.id, objSlot)
        )
          continue;
        const key =
          String(objSlot) +
          "|" +
          exprKey(site) +
          "|" +
          String(op.record) +
          "|" +
          String(op.siteRecord) +
          "|" +
          String(op.inherited ? 1 : 0);
        let map = propCounts.get(loop);
        if (map === undefined) {
          map = new Map<string, PropCountEntry>();
          propCounts.set(loop, map);
        }
        const entry = map.get(key);
        if (entry === undefined)
          map.set(key, {
            count: weight,
            template: op,
            chainTemplate: undefined,
            lengthTemplate: undefined,
            objectSlot: objSlot,
            fromGlobal,
            fromProp: undefined,
            objectWriteOps,
            storeRefreshOps,
            propKey: loadKey,
            site,
          });
        else entry.count += weight;
        propOpTarget.set(op, { loop, key });
        break;
      }
    }
  }
  if (effectBudgetExhausted) return undefined;

  const selectedProps = new Map<NaturalLoop, Map<string, CachedProperty>>();
  for (const [loop, counts] of propCounts) {
    const entries: { readonly key: string; readonly item: PropCountEntry }[] =
      [];
    for (const [k, v] of counts) entries.push({ key: k, item: v });
    entries.sort((a, b) => b.item.count - a.item.count);
    const limit = Math.min(entries.length, maxCachedPropertiesPerLoop);
    const chosen = new Map<string, CachedProperty>();
    for (let i = 0; i < limit; i++) {
      const pair = entries[i];
      if (pair === undefined) continue;
      const key = pair.key;
      const item = pair.item;
      const propSlot = slots.length;
      slots.push("general");
      chosen.set(key, {
        key,
        template: item.template,
        chainTemplate: item.chainTemplate,
        lengthTemplate: item.lengthTemplate,
        objectSlot: item.objectSlot,
        fromGlobal: item.fromGlobal,
        fromProp: item.fromProp,
        objectWriteOps: item.objectWriteOps,
        storeRefreshOps: item.storeRefreshOps,
        propKey: item.propKey,
        site: item.site,
        propSlot,
      });
    }
    if (chosen.size > 0) selectedProps.set(loop, chosen);
  }

  // Phase 2b: 1-hop chained property-loads whose object comes from an already
  // selected CachedProperty (e.g. `this.v.elms`, `this.v.size`, `this.options.x`).
  // On miss of the outer CachedProperty, `outer.propSlot` holds `absent` whose
  // tag fails the inner `property-load` guard cleanly without dereferencing.
  for (const [loop, chosen] of selectedProps) {
    if (chosen.size >= maxCachedPropertiesPerLoop) continue;
    const info = loopInfo.get(loop);
    if (info === undefined) continue;
    const propIdToCp = new Map<number, CachedProperty>();
    for (const id of loop.body) {
      const b = fn.blocks[id];
      if (b === undefined) continue;
      for (const op of b.instructions) {
        if (op === undefined || op.kind !== "property-load") continue;
        const target = propOpTarget.get(op);
        if (target !== undefined && target.loop === loop) {
          const cp = chosen.get(target.key);
          if (cp !== undefined && cp.fromProp === undefined)
            propIdToCp.set(op.id, cp);
        }
      }
    }
    if (propIdToCp.size === 0) continue;

    function predWritesSlotFromProp(
      pred: Block,
      slot: number,
      depth: number = 0,
    ): CachedProperty | undefined {
      if (depth > 3) return undefined;
      if (info === undefined || info.invalidatingBlocks.has(pred.id))
        return undefined;
      const pTerm = pred.terminator;
      if (
        pTerm.kind !== "jump" &&
        pTerm.kind !== "branch" &&
        pTerm.kind !== "record"
      )
        return undefined;
      let curSlot = slot;
      for (let i = pred.instructions.length - 1; i >= 0; i--) {
        const prev = pred.instructions[i];
        if (
          prev === undefined ||
          prev.kind !== "store" ||
          prev.slot !== curSlot
        )
          continue;
        const direct = propIdToCp.get(prev.value);
        if (direct !== undefined) return direct;
        const valDef = definitions.get(prev.value);
        if (valDef !== undefined && valDef.kind === "load") {
          curSlot = valDef.slot;
          continue;
        }
        return undefined;
      }
      const preds = predecessors.get(pred.id);
      if (preds !== undefined && preds.length === 1) {
        const prevId = preds[0];
        if (prevId !== undefined && loop.body.has(prevId)) {
          const prevBlock = fn.blocks[prevId];
          if (prevBlock !== undefined)
            return predWritesSlotFromProp(prevBlock, curSlot, depth + 1);
        }
      }
      return undefined;
    }

    function reachingCachedProp(
      block: Block,
      op: Instruction,
      slot: number,
    ): CachedProperty | undefined {
      if (info === undefined) return undefined;
      let curSlot = slot;
      let curBlock = block;
      let startIdx = -1;
      for (let i = 0; i < curBlock.instructions.length; i++) {
        if (curBlock.instructions[i] === op) {
          startIdx = i - 1;
          break;
        }
      }
      function noInvalidationBetween(startId: number, endId: number): boolean {
        if (startId === endId) return true;
        if (info === undefined) return false;
        const seen = new Set<number>();
        const queue: number[] = [endId];
        seen.add(endId);
        for (let q = 0; q < queue.length; q++) {
          const curId = queue[q];
          if (curId === undefined || curId === startId) continue;
          if (seen.size > 48) return false;
          if (curId !== endId && info.invalidatingBlocks.has(curId))
            return false;
          const ps = predecessors.get(curId);
          if (ps === undefined) return false;
          for (const p of ps) {
            if (p === undefined) continue;
            if (!loop.body.has(p)) return false;
            if (p === startId) continue;
            if (!seen.has(p)) {
              seen.add(p);
              queue.push(p);
            }
          }
        }
        return true;
      }
      function resolveDominatingCachedProp(
        slotId: number,
        atBlockId: number,
        atIndex: number,
      ): CachedProperty | undefined {
        if (info === undefined) return undefined;
        let s = slotId;
        let curBlkId = atBlockId;
        let curIdx = atIndex;
        for (let hop = 0; hop < 6; hop++) {
          const singleVal = info.singleStoreValue.get(s);
          const singleLoc = info.singleStoreLoc.get(s);
          if (singleVal === undefined || singleLoc === undefined)
            return undefined;
          if (
            singleLoc.blockId === curBlkId
              ? singleLoc.index >= curIdx
              : !dominatesBlock(singleLoc.blockId, curBlkId)
          )
            return undefined;
          if (!noInvalidationBetween(singleLoc.blockId, curBlkId))
            return undefined;
          const direct = propIdToCp.get(singleVal);
          if (direct !== undefined) return direct;
          const valDef = definitions.get(singleVal);
          if (
            valDef === undefined ||
            valDef.kind !== "load" ||
            fn.slots[valDef.slot] !== "general"
          )
            return undefined;
          s = valDef.slot;
          curBlkId = singleLoc.blockId;
          curIdx = singleLoc.index;
        }
        return undefined;
      }
      for (let step = 0; step < 16; step++) {
        let foundInBlock = false;
        for (let i = startIdx; i >= 0; i--) {
          const prev = curBlock.instructions[i];
          if (
            prev === undefined ||
            prev.kind !== "store" ||
            prev.slot !== curSlot
          )
            continue;
          const direct = propIdToCp.get(prev.value);
          if (direct !== undefined) return direct;
          const valDef = definitions.get(prev.value);
          if (valDef !== undefined && valDef.kind === "load") {
            curSlot = valDef.slot;
            startIdx = i - 1;
            foundInBlock = true;
            break;
          }
          return undefined;
        }
        if (foundInBlock) continue;
        const preds = predecessors.get(curBlock.id);
        if (preds === undefined || preds.length === 0) return undefined;
        if (preds.length === 1) {
          const predId = preds[0];
          if (predId === undefined || !loop.body.has(predId)) return undefined;
          const pred = fn.blocks[predId];
          if (pred === undefined) return undefined;
          const pTerm = pred.terminator;
          if (
            pTerm.kind === "record" &&
            pTerm.operation === "read" &&
            pTerm.slot === curSlot
          )
            return undefined;
          if (
            pTerm.kind !== "jump" &&
            pTerm.kind !== "branch" &&
            pTerm.kind !== "record"
          )
            return undefined;
          curBlock = pred;
          startIdx = curBlock.instructions.length - 1;
          continue;
        }
        const domCp = resolveDominatingCachedProp(
          curSlot,
          curBlock.id,
          startIdx + 1,
        );
        if (domCp !== undefined) return domCp;
        function isColdPropBranch(blockId: number, depth: number = 0): boolean {
          if (info !== undefined && info.invalidatingBlocks.has(blockId))
            return true;
          if (depth >= 3) return false;
          const p = predecessors.get(blockId);
          if (p === undefined || p.length !== 1) return false;
          const only = p[0];
          return (
            only !== undefined &&
            loop.body.has(only) &&
            isColdPropBranch(only, depth + 1)
          );
        }
        let matchedCp: CachedProperty | undefined = undefined;
        for (const predId of preds) {
          if (predId === undefined || !loop.body.has(predId)) return undefined;
          if (isColdPropBranch(predId)) continue;
          const pred = fn.blocks[predId];
          if (pred === undefined) return undefined;
          const predCp = predWritesSlotFromProp(pred, curSlot);
          if (predCp === undefined) return undefined;
          if (matchedCp === undefined) matchedCp = predCp;
          else if (matchedCp !== predCp) return undefined;
        }
        return matchedCp;
      }
      return undefined;
    }

    const chainedCounts = new Map<string, PropCountEntry>();
    const chainedTargets: {
      readonly op: PropertyLoadOp;
      readonly key: string;
    }[] = [];
    for (const id of loop.body) {
      const b = fn.blocks[id];
      if (b === undefined) continue;
      for (const op of b.instructions) {
        if (op === undefined || op.kind !== "property-load") continue;
        if (propOpTarget.has(op)) continue;
        const objDef = definitions.get(op.object);
        if (
          objDef === undefined ||
          objDef.kind !== "load" ||
          fn.slots[objDef.slot] !== "general"
        )
          continue;
        const outerCp = reachingCachedProp(b, op, objDef.slot);
        if (outerCp === undefined) continue;
        const site = traceInvariant(op.site, info, true);
        if (site === undefined || !exprInitAtExit(info.preheader.id, site))
          continue;
        const innerKey = siteExprPropName(site);
        const cpBlockers = new Set<number>();
        for (const blk of info.invalidatingBlocks) cpBlockers.add(blk);
        const storeRefreshSet = new Set<Instruction>();
        const storeRefreshOps: Instruction[] = [];
        for (const s of info.storeOps) {
          if (
            storeConflictsWithLoad(s.key, outerCp.propKey) ||
            storeConflictsWithLoad(s.key, innerKey)
          ) {
            cpBlockers.add(s.blockId);
            if (!storeRefreshSet.has(s.op)) {
              storeRefreshSet.add(s.op);
              storeRefreshOps.push(s.op);
            }
          }
        }
        if (outerCp.objectWriteOps !== undefined) {
          for (const wOp of outerCp.objectWriteOps) {
            const wId = instructionResult(wOp);
            const wBlk = wId !== undefined ? blockOfDef.get(wId) : undefined;
            if (wBlk !== undefined) cpBlockers.add(wBlk);
            else {
              for (const bId of loop.body) {
                const blk = fn.blocks[bId];
                if (blk !== undefined && blk.instructions.includes(wOp)) {
                  cpBlockers.add(bId);
                  break;
                }
              }
            }
          }
        }
        if (!hasCleanIteration(loop, cpBlockers)) continue;
        const key =
          "p" +
          String(outerCp.propSlot) +
          "|" +
          exprKey(site) +
          "|" +
          String(op.record) +
          "|" +
          String(op.siteRecord) +
          "|" +
          String(op.inherited ? 1 : 0);
        const existing = chainedCounts.get(key);
        if (existing === undefined)
          chainedCounts.set(key, {
            count: 1,
            template: op,
            chainTemplate: undefined,
            lengthTemplate: undefined,
            objectSlot: outerCp.propSlot,
            fromGlobal: undefined,
            fromProp: outerCp,
            objectWriteOps: outerCp.objectWriteOps,
            storeRefreshOps,
            propKey: innerKey,
            site,
          });
        else existing.count++;
        chainedTargets.push({ op, key });
      }
    }
    if (chainedCounts.size > 0) {
      const entries: { readonly key: string; readonly item: PropCountEntry }[] =
        [];
      for (const [k, v] of chainedCounts) entries.push({ key: k, item: v });
      entries.sort((a, b) => b.item.count - a.item.count);
      const remaining = maxCachedPropertiesPerLoop - chosen.size;
      const limit = Math.min(entries.length, remaining);
      for (let i = 0; i < limit; i++) {
        const pair = entries[i];
        if (pair === undefined) continue;
        const propSlot = slots.length;
        slots.push("general");
        chosen.set(pair.key, {
          key: pair.key,
          template: pair.item.template,
          chainTemplate: undefined,
          lengthTemplate: undefined,
          objectSlot: pair.item.objectSlot,
          fromGlobal: undefined,
          fromProp: pair.item.fromProp,
          objectWriteOps: pair.item.objectWriteOps,
          storeRefreshOps: pair.item.storeRefreshOps,
          propKey: pair.item.propKey,
          site: pair.item.site,
          propSlot,
        });
      }
      for (const t of chainedTargets) {
        if (chosen.has(t.key)) propOpTarget.set(t.op, { loop, key: t.key });
      }
    }
  }

  // Phase 2c: Hoist loop-invariant `element-length` accesses whose array comes
  // from a loop-invariant/cold-written general slot, a cached global, or an
  // already-selected `CachedProperty` (including 1-hop chains like `this.v.elms`).
  const budgetState: CacheBudgetState = { visited, effectBudgetExhausted };
  const recordWriteCalleeMemo = new Map<string, number>();
  selectElementLengthCaches({
    fn,
    module,
    loops: forest.loops,
    slots,
    definitions,
    predecessors,
    budget,
    budgetState,
    recordWriteCalleeMemo,
    selectedProps,
    propOpTarget,
    inspectLoop,
    isSlotInitAtExit,
    resolveInvariantGeneralSlot,
    reachingCachedGlobal,
    hasCleanIteration: (loop, blockers) => hasCleanIteration(loop, blockers),
  });
  visited = budgetState.visited;
  effectBudgetExhausted = budgetState.effectBudgetExhausted;

  const loopColdInvalCounts = new Map<
    NaturalLoop,
    { readonly coldOps: number; readonly coldTerms: number }
  >();
  function getColdInvalCounts(
    loop: NaturalLoop,
    info: LoopInfo,
  ): { readonly coldOps: number; readonly coldTerms: number } {
    const cached = loopColdInvalCounts.get(loop);
    if (cached !== undefined) return cached;
    let coldOps = 0;
    for (const op of info.invalidatingOps) {
      const id = instructionResult(op);
      const bid = id !== undefined ? blockOfDef.get(id) : undefined;
      if (bid !== undefined) {
        if (coldMissBlocks.has(bid)) coldOps++;
      } else {
        for (const bId of info.invalidatingBlocks) {
          if (
            coldMissBlocks.has(bId) &&
            fn.blocks[bId]?.instructions.includes(op) === true
          ) {
            coldOps++;
            break;
          }
        }
      }
    }
    let coldTerms = 0;
    for (const bId of info.invalidatingTerminators) {
      if (coldMissBlocks.has(bId)) coldTerms++;
    }
    const counts = { coldOps, coldTerms };
    loopColdInvalCounts.set(loop, counts);
    return counts;
  }

  // Drop loop-cached properties whose non-cold invalidating sites would
  // multiply eager refresh chains across hot blocks: dirty-flag `absentSlot`
  // invalidation only applies on cold-miss blocks, so every non-cold
  // invalidating instruction or terminator edge duplicates the full property
  // refresh chain inline and executes it on every taken iteration.
  const droppedPropLoops: NaturalLoop[] = [];
  for (const [loop, pMap] of selectedProps) {
    const info = loopInfo.get(loop);
    if (info === undefined) continue;
    const counts = getColdInvalCounts(loop, info);
    const hotInvalOps = info.invalidatingOps.size - counts.coldOps;
    const hotInvalTerms = info.invalidatingTerminators.size - counts.coldTerms;
    const hotEagerEdges = hotInvalOps + 2 * hotInvalTerms;
    if (hotEagerEdges <= 0) continue;
    let nonChainProps = 0;
    for (const [_k, cp] of pMap) {
      if (cp.chainTemplate === undefined) nonChainProps++;
    }
    if (
      hotEagerEdges * nonChainProps > 24 ||
      (hotEagerEdges * pMap.size > 24 &&
        findLoopEpochSource(selectedGlobals.get(loop)) === undefined)
    ) {
      droppedPropLoops.push(loop);
    }
  }
  for (const loop of droppedPropLoops) {
    selectedProps.delete(loop);
    const info = loopInfo.get(loop);
    if (
      info !== undefined &&
      info.invalidatingOps.size + info.invalidatingTerminators.size > 12
    ) {
      selectedGlobals.delete(loop);
      dirtyLoopSlots.delete(loop);
    }
  }

  if (selectedGlobals.size === 0 && selectedProps.size === 0)
    return { fn, visited, rewritten: 0 };

  // Phase 2d: Detect loop-invariant callee-identity guards comparing a hoisted
  // `CachedProperty` against a loop-invariant function pointer (e.g.
  // `this.size === $fc.s0` or `this.constraintAt === $fc.s1`), and hoist the
  // equality boolean into a preheader/latch-maintained `matchSlot`.
  const cpCalleeGuards = new Map<CachedProperty, CachedCalleeGuard[]>();
  const selectedCalleeGuards: CachedCalleeGuard[] = [];
  selectCalleeGuards({
    fn,
    module,
    slots,
    definitions,
    calleeCacheRecords,
    selectedProps,
    loopInfo,
    propOpTarget,
    recordWriteCalleeMemo,
    budget,
    budgetState,
    traceInvariant: (valueId, info, requireNonNullRef) =>
      traceInvariant(valueId, info, requireNonNullRef),
    exprInitAtExit,
    cpCalleeGuards,
    selectedCalleeGuards,
  });
  visited = budgetState.visited;
  effectBudgetExhausted = budgetState.effectBudgetExhausted;

  // Collect all loops that have at least one selected cache.
  const activeLoops = new Set<NaturalLoop>();
  for (const [loop, _v] of selectedGlobals) activeLoops.add(loop);
  for (const [loop, _v] of selectedProps) activeLoops.add(loop);

  // Extend dirty-flag loop-latch refresh to all active loops whose cold-miss
  // invalidation-site × cached-slot product would multiply inline refresh code
  // across cold blocks. Allocate a single preheader-initialized `absentSlot`
  // per dirty loop with cached properties that has at least one cold-miss
  // invalidation site, and drop unused `GlobalCell.value` diamonds on dirty loops.
  const dirtyLoopAbsentSlots = new Map<NaturalLoop, number>();
  for (const loop of activeLoops) {
    const info = loopInfo.get(loop);
    if (info === undefined) continue;
    const gMap = selectedGlobals.get(loop);
    const pMap = selectedProps.get(loop);
    const gCount = gMap?.size ?? 0;
    const pCount = pMap?.size ?? 0;
    const invalSites =
      info.invalidatingOps.size + info.invalidatingTerminators.size;
    const coldCounts = getColdInvalCounts(loop, info);
    const coldInvalSites = coldCounts.coldOps + coldCounts.coldTerms;
    if (
      !dirtyLoopSlots.has(loop) &&
      ((gCount > 0 && invalSites > 12) ||
        (pCount > 0 &&
          coldInvalSites >= 4 &&
          coldInvalSites * (gCount + pCount) > 24))
    ) {
      const dirtySlot = slots.length;
      slots.push("boolean");
      dirtyLoopSlots.set(loop, dirtySlot);
    }
    if (dirtyLoopSlots.has(loop)) {
      let hasPropTemplate = false;
      if (pMap !== undefined) {
        for (const [_k, cp] of pMap) {
          if (cp.template !== undefined || cp.lengthTemplate !== undefined) {
            hasPropTemplate = true;
            break;
          }
        }
      }
      if (hasPropTemplate && coldInvalSites > 0) {
        const absentSlot = slots.length;
        slots.push("general");
        dirtyLoopAbsentSlots.set(loop, absentSlot);
      }
      if (gMap !== undefined) {
        const usedGlobals = new Set<CachedGlobal>();
        if (pMap !== undefined) {
          for (const [_k, cp] of pMap) {
            if (cp.fromGlobal !== undefined) usedGlobals.add(cp.fromGlobal);
          }
        }
        for (const [_k, cg] of gMap) {
          if (!usedGlobals.has(cg)) cg.valSlot = undefined;
        }
      }
    }
  }

  // Phase 3: Rewrite in-loop global-cell, GlobalCell.value reads, and
  // property-load instructions to loads of their cached slots.
  const replaced = new Map<number, Block>();
  let rewritten = 0;
  for (const block of fn.blocks) {
    if (block === undefined) throw "property cache block invariant";
    if (!enclosing.has(block.id)) continue;
    let instructions: Instruction[] | undefined;
    for (let at = 0; at < block.instructions.length; at++) {
      const op = block.instructions[at];
      if (op === undefined) throw "property cache instruction invariant";
      if (op.kind === "global-cell") {
        const target = globalOpTarget.get(op);
        const cg =
          target === undefined
            ? undefined
            : selectedGlobals.get(target.loop)?.get(target.key);
        if (cg !== undefined) {
          if (instructions === undefined)
            instructions = block.instructions.slice(0, at);
          instructions.push({
            kind: "load",
            id: op.id,
            slot: cg.cellSlot,
            start: op.start,
            end: op.end,
          });
          rewritten++;
          continue;
        }
      } else if (
        op.kind === "property-load" ||
        op.kind === "global-chain" ||
        op.kind === "element-length"
      ) {
        const target = propOpTarget.get(op);
        const cp =
          target === undefined
            ? undefined
            : selectedProps.get(target.loop)?.get(target.key);
        if (cp !== undefined) {
          if (instructions === undefined)
            instructions = block.instructions.slice(0, at);
          instructions.push({
            kind: "load",
            id: op.id,
            slot: cp.propSlot,
            start: op.start,
            end: op.end,
          });
          rewritten++;
          continue;
        }
      } else if (op.kind === "record-read") {
        const entry = bypassedGlobalReadOps.get(op);
        const cg =
          entry !== undefined &&
          selectedGlobals.has(entry.loop) &&
          !dirtyLoopSlots.has(entry.loop)
            ? entry.cg
            : undefined;
        const cgValSlot = cg !== undefined ? cg.valSlot : undefined;
        if (cg !== undefined && cgValSlot !== undefined) {
          if (instructions === undefined)
            instructions = block.instructions.slice(0, at);
          instructions.push({
            kind: "load",
            id: op.id,
            slot: cgValSlot,
            start: op.start,
            end: op.end,
          });
          rewritten++;
          continue;
        }
      }
      if (instructions !== undefined) instructions.push(op);
    }
    const bypassedEntry = bypassedGlobalReadTerms.get(block.id);
    const bypassedTerm =
      bypassedEntry !== undefined &&
      selectedGlobals.has(bypassedEntry.loop) &&
      !dirtyLoopSlots.has(bypassedEntry.loop)
        ? bypassedEntry.cg
        : undefined;
    const bypassedValSlot =
      bypassedTerm !== undefined ? bypassedTerm.valSlot : undefined;
    const blockTerm = block.terminator;
    if (
      bypassedTerm !== undefined &&
      bypassedValSlot !== undefined &&
      blockTerm.kind === "record" &&
      blockTerm.operation === "read"
    ) {
      if (instructions === undefined) instructions = block.instructions.slice();
      const loaded = nextValue++;
      instructions.push(
        {
          kind: "load",
          id: loaded,
          slot: bypassedValSlot,
          start: blockTerm.start,
          end: blockTerm.end,
        },
        {
          kind: "store",
          slot: blockTerm.slot,
          value: loaded,
          start: blockTerm.start,
          end: blockTerm.end,
        },
      );
      replaced.set(block.id, {
        ...block,
        instructions,
        terminator: {
          kind: "jump",
          target: blockTerm.consequent,
          start: blockTerm.start,
          end: blockTerm.end,
        },
      });
      rewritten++;
    } else if (instructions !== undefined) {
      replaced.set(block.id, { ...block, instructions });
    }
  }
  if (rewritten === 0) return { fn, visited, rewritten: 0 };

  // Phase 4: Build refresh helper that emits fresh global-cell, optional
  // GlobalCell.value diamond, and property-load instructions into a sequence
  // of blocks jumping to `continuation`.
  const added: Block[] = [];

  const emitState: RefreshEmitState = {
    fn,
    slots,
    added,
    cpCalleeGuards,
    nextValue,
    nextBlock,
  };
  rewritten += splitCalleeGuardBlocks(
    emitState,
    selectedCalleeGuards,
    replaced,
  );
  nextValue = emitState.nextValue;
  nextBlock = emitState.nextBlock;

  function recordReadDirectlyProven(
    expr: InvariantExpr & { readonly kind: "record-read" },
  ): boolean {
    return recordReadDirectlyProvenFor(fn, expr);
  }

  function exprNeedsBranch(expr: InvariantExpr): boolean {
    return exprNeedsBranchFor(fn, expr);
  }

  function buildRefreshChain(
    globals: readonly CachedGlobal[],
    props: readonly CachedProperty[],
    continuation: number,
  ): number {
    emitState.nextValue = nextValue;
    emitState.nextBlock = nextBlock;
    const entry = buildRefreshChainFor(emitState, globals, props, continuation);
    nextValue = emitState.nextValue;
    nextBlock = emitState.nextBlock;
    return entry;
  }

  // Group invalidations per op and per terminator across all active loops.
  function addRefresh(
    map: Map<Instruction, RefreshSet>,
    key: Instruction,
    globals: readonly CachedGlobal[],
    props: readonly CachedProperty[],
  ): void {
    let set = map.get(key);
    if (set === undefined) {
      set = {
        globals: [],
        props: [],
        seenGlobals: new Set<CachedGlobal>(),
        seenProps: new Set<CachedProperty>(),
      };
      map.set(key, set);
    }
    for (const g of globals)
      if (!set.seenGlobals.has(g)) {
        set.seenGlobals.add(g);
        set.globals.push(g);
      }
    for (const p of props)
      if (!set.seenProps.has(p)) {
        set.seenProps.add(p);
        set.props.push(p);
      }
  }
  function addTermRefresh(
    map: Map<number, RefreshSet>,
    key: number,
    globals: readonly CachedGlobal[],
    props: readonly CachedProperty[],
  ): void {
    let set = map.get(key);
    if (set === undefined) {
      set = {
        globals: [],
        props: [],
        seenGlobals: new Set<CachedGlobal>(),
        seenProps: new Set<CachedProperty>(),
      };
      map.set(key, set);
    }
    for (const g of globals)
      if (!set.seenGlobals.has(g)) {
        set.seenGlobals.add(g);
        set.globals.push(g);
      }
    for (const p of props)
      if (!set.seenProps.has(p)) {
        set.seenProps.add(p);
        set.props.push(p);
      }
  }

  const opRefreshes = new Map<Instruction, RefreshSet>();
  const eagerPropOps = new Set<Instruction>();
  const termRefreshes = new Map<number, RefreshSet>();
  for (const loop of activeLoops) {
    const info = loopInfo.get(loop);
    if (info === undefined) continue;
    const gMap = selectedGlobals.get(loop);
    const pMap = selectedProps.get(loop);
    const gList: CachedGlobal[] = [];
    if (gMap !== undefined) for (const [_k, g] of gMap) gList.push(g);
    const pList: CachedProperty[] = [];
    if (pMap !== undefined) for (const [_k, p] of pMap) pList.push(p);
    for (const op of info.invalidatingOps)
      addRefresh(opRefreshes, op, gList, pList);
    for (const blockId of info.invalidatingTerminators)
      addTermRefresh(termRefreshes, blockId, gList, pList);
    for (const cp of pList) {
      const writeOps = cp.objectWriteOps;
      if (writeOps !== undefined) {
        for (const writeOp of writeOps) {
          eagerPropOps.add(writeOp);
          addRefresh(opRefreshes, writeOp, [], [cp]);
        }
      }
      for (const storeOp of cp.storeRefreshOps) {
        eagerPropOps.add(storeOp);
        addRefresh(opRefreshes, storeOp, [], [cp]);
      }
    }
  }

  function opResultType(
    op: Instruction,
    knownTypes: Map<number, ScalarType>,
  ): ScalarType | undefined {
    return cacheOpResultType(op, slots, module, knownTypes);
  }

  function refreshNeedsBranch(
    globals: readonly CachedGlobal[],
    props: readonly CachedProperty[],
  ): boolean {
    for (const cg of globals) {
      if (cg === undefined) continue;
      if (
        (cg.valSlot !== undefined &&
          cg.cellRecord !== undefined &&
          cg.valueField !== undefined) ||
        exprNeedsBranch(cg.scope) ||
        exprNeedsBranch(cg.cache)
      )
        return true;
    }
    for (const cp of props) {
      if (cp !== undefined && cpCalleeGuards.has(cp)) return true;
      if (cp !== undefined && cp.site !== undefined && exprNeedsBranch(cp.site))
        return true;
    }
    return false;
  }

  function emitStraightLineRefresh(
    globals: readonly CachedGlobal[],
    props: readonly CachedProperty[],
    into: Instruction[],
  ): void {
    emitState.nextValue = nextValue;
    emitState.nextBlock = nextBlock;
    emitStraightLineRefreshFor(emitState, globals, props, into);
    nextValue = emitState.nextValue;
    nextBlock = emitState.nextBlock;
  }

  const dirtyGlobalSlot = new Map<CachedGlobal, number>();
  const dirtyGlobalLoop = new Map<CachedGlobal, NaturalLoop>();
  const dirtyPropInfo = new Map<
    CachedProperty,
    { readonly dirtySlot: number; readonly absentSlot: number }
  >();
  const chainPropLoop = new Map<CachedProperty, NaturalLoop>();
  for (const [loop, dirtySlot] of dirtyLoopSlots) {
    const gMap = selectedGlobals.get(loop);
    if (gMap !== undefined) {
      for (const [_k, g] of gMap) {
        dirtyGlobalSlot.set(g, dirtySlot);
        dirtyGlobalLoop.set(g, loop);
      }
    }
    const pMap = selectedProps.get(loop);
    const absentSlot = dirtyLoopAbsentSlots.get(loop);
    if (pMap !== undefined) {
      for (const [_k, p] of pMap) {
        if (absentSlot !== undefined)
          dirtyPropInfo.set(p, { dirtySlot, absentSlot });
        if (p.chainTemplate !== undefined) chainPropLoop.set(p, loop);
      }
    }
  }

  // For dirty loops whose hoisted globals are all direct-mode `global-cell`s,
  // an epoch check at the shared latch (`epochBox.value !== savedEpoch`) proves
  // those caches survived trailing hot calls when no read of any of that loop's
  // cached globals follows that call before `loop.header`. Standalone
  // `global-chain` loops (with no `global-cell`s) skip the guard because an
  // inline `global-chain` reload is already a 6-insn epoch check with zero
  // dirty-flag clearing or extra loop-live registers.
  const dirtyLoopEpochSource = new Map<NaturalLoop, LoopEpochSource>();
  for (const [loop] of dirtyLoopSlots) {
    const found = findLoopEpochSource(selectedGlobals.get(loop));
    if (found !== undefined) dirtyLoopEpochSource.set(loop, found);
  }
  const dirtyLoopEpoch = new Map<NaturalLoop, LoopEpochGuard>();
  const laterBlocksCache = new Map<string, Set<number>>();
  const blockLoadedSlotsCache = new Map<number, Set<number>>();
  function ensureLoopEpochGuard(loop: NaturalLoop): void {
    if (dirtyLoopEpoch.has(loop)) return;
    const src = dirtyLoopEpochSource.get(loop);
    if (src === undefined) return;
    const epochBoxSlot = slots.length;
    slots.push("reference");
    const savedEpochSlot = slots.length;
    slots.push("number");
    const curEpochSlot = slots.length;
    slots.push("number");
    dirtyLoopEpoch.set(loop, {
      epochBoxSlot,
      savedEpochSlot,
      curEpochSlot,
      epochBoxRecord: src.epochBoxRecord,
      epochValueField: src.epochValueField,
      sourceExpr: src.sourceExpr,
      sourceRecord: src.sourceRecord,
      epochRefField: src.epochRefField,
    });
  }

  function emitDirtyInvalidation(
    globals: readonly CachedGlobal[],
    props: readonly CachedProperty[],
    into: Instruction[],
  ): void {
    const dirtySet = new Set<number>();
    for (const cg of globals) {
      if (cg === undefined) continue;
      const ds = dirtyGlobalSlot.get(cg);
      if (ds !== undefined) dirtySet.add(ds);
    }
    for (const cp of props) {
      if (cp === undefined) continue;
      const info = dirtyPropInfo.get(cp);
      if (info !== undefined) dirtySet.add(info.dirtySlot);
    }
    for (const ds of dirtySet) {
      const t = nextValue++;
      into.push(
        { kind: "constant", id: t, value: true, start: 0, end: 0 },
        { kind: "store", slot: ds, value: t, start: 0, end: 0 },
      );
    }
    for (const cg of globals) {
      if (cg === undefined) continue;
      const none = nextValue++;
      into.push(
        { kind: "reference-none", id: none, start: 0, end: 0 },
        { kind: "store", slot: cg.cellSlot, value: none, start: 0, end: 0 },
      );
    }
    if (props.length > 0) {
      const loadedAbsent = new Map<number, number>();
      for (const cp of props) {
        if (cp === undefined) continue;
        const info = dirtyPropInfo.get(cp);
        if (info === undefined) continue;
        let absVal = loadedAbsent.get(info.absentSlot);
        if (absVal === undefined) {
          absVal = nextValue++;
          into.push({
            kind: "load",
            id: absVal,
            slot: info.absentSlot,
            start: 0,
            end: 0,
          });
          loadedAbsent.set(info.absentSlot, absVal);
        }
        into.push({
          kind: "store",
          slot: cp.propSlot,
          value: absVal,
          start: 0,
          end: 0,
        });
        const guards = cpCalleeGuards.get(cp);
        if (guards !== undefined) {
          for (const g of guards) {
            const fVal = nextValue++;
            into.push(
              { kind: "constant", id: fVal, value: false, start: 0, end: 0 },
              {
                kind: "store",
                slot: g.matchSlot,
                value: fVal,
                start: 0,
                end: 0,
              },
            );
          }
        }
      }
    }
  }

  /** Emit a one-time preheader probe of `property-load(undefined, cp.site)`
   * into `absentSlot`, producing the canonical `absent` sentinel with zero
   * memory dereferences or side effects, then jump to `continuation`. */
  function buildAbsentInit(
    cp: CachedProperty,
    absentSlot: number,
    continuation: number,
  ): number {
    emitState.nextValue = nextValue;
    emitState.nextBlock = nextBlock;
    const entry = buildAbsentInitFor(emitState, cp, absentSlot, continuation);
    nextValue = emitState.nextValue;
    nextBlock = emitState.nextBlock;
    return entry;
  }

  // Insert refreshes after each cold invalidating instruction. When a refresh
  // has no GlobalCell.value diamond, emit it inline in the same block (zero
  // block split). When it needs a diamond, split the block and spill any
  // block-local SSA value defined before the split and used after it.
  for (const block of fn.blocks) {
    if (block === undefined) throw "property cache block invariant";
    const current = replaced.get(block.id) ?? block;
    let hasAnyRefresh = false;
    for (const op of current.instructions) {
      if (op !== undefined && opRefreshes.has(op)) {
        hasAnyRefresh = true;
        break;
      }
    }
    if (!hasAnyRefresh) continue;

    // First expand inline straight-line refreshes and collect remaining split
    // points (only those requiring a GlobalCell.value branch diamond).
    const expanded: Instruction[] = [];
    const splitPoints: { index: number; refresh: RefreshSet }[] = [];
    const isColdBlock = coldMissBlocks.has(block.id);
    for (let at = 0; at < current.instructions.length; at++) {
      const op = current.instructions[at];
      if (op === undefined) throw "property cache instruction invariant";
      expanded.push(op);
      const refresh = opRefreshes.get(op);
      if (refresh === undefined) continue;
      const invalG: CachedGlobal[] = [];
      const eagerG: CachedGlobal[] = [];
      const exemptLoopsForOp = new Set<NaturalLoop>();
      if (!isColdBlock && dirtyLoopEpochSource.size > 0) {
        const blockedForOp = new Set<NaturalLoop>();
        const candidateForOp = new Set<NaturalLoop>();
        for (const cg of refresh.globals) {
          if (cg === undefined || !dirtyGlobalSlot.has(cg)) continue;
          const gLoop = dirtyGlobalLoop.get(cg);
          if (gLoop === undefined || !dirtyLoopEpochSource.has(gLoop)) continue;
          if (blockedForOp.has(gLoop)) continue;
          if (
            slotReadLaterInLoop(
              fn,
              replaced,
              gLoop,
              current,
              at,
              cg.cellSlot,
              laterBlocksCache,
              blockLoadedSlotsCache,
            )
          ) {
            blockedForOp.add(gLoop);
            candidateForOp.delete(gLoop);
          } else {
            candidateForOp.add(gLoop);
          }
        }
        for (const gLoop of candidateForOp) {
          ensureLoopEpochGuard(gLoop);
          exemptLoopsForOp.add(gLoop);
        }
      }
      for (const cg of refresh.globals) {
        if (cg === undefined) continue;
        if (dirtyGlobalSlot.has(cg)) {
          const gLoop = dirtyGlobalLoop.get(cg);
          if (gLoop !== undefined && exemptLoopsForOp.has(gLoop)) continue;
          invalG.push(cg);
        } else eagerG.push(cg);
      }
      const allowDirtyProps = isColdBlock && !eagerPropOps.has(op);
      const invalP: CachedProperty[] = [];
      const eagerP: CachedProperty[] = [];
      for (const cp of refresh.props) {
        if (cp === undefined) continue;
        const cLoop = chainPropLoop.get(cp);
        if (
          !isColdBlock &&
          !eagerPropOps.has(op) &&
          cLoop !== undefined &&
          cp.chainTemplate !== undefined &&
          dirtyLoopEpoch.has(cLoop) &&
          !slotReadLaterInLoop(
            fn,
            replaced,
            cLoop,
            current,
            at,
            cp.propSlot,
            laterBlocksCache,
            blockLoadedSlotsCache,
          )
        ) {
          continue;
        }
        if (allowDirtyProps && dirtyPropInfo.has(cp)) invalP.push(cp);
        else eagerP.push(cp);
      }
      if (invalG.length > 0 || invalP.length > 0) {
        emitDirtyInvalidation(invalG, invalP, expanded);
      }
      if (eagerG.length === 0 && eagerP.length === 0) continue;
      if (!refreshNeedsBranch(eagerG, eagerP)) {
        emitStraightLineRefresh(eagerG, eagerP, expanded);
      } else {
        splitPoints.push({
          index: expanded.length - 1,
          refresh: {
            globals: eagerG,
            props: eagerP,
            seenGlobals: new Set<CachedGlobal>(),
            seenProps: new Set<CachedProperty>(),
          },
        });
      }
    }

    if (splitPoints.length === 0) {
      replaced.set(current.id, { ...current, instructions: expanded });
      continue;
    }

    // Split sequentially at each diamond refresh point, spilling any SSA value
    // defined in the prefix and used in the suffix/terminator.
    let segId = current.id;
    let remaining = expanded;
    let carriedTerminator = current.terminator;
    let offset = 0;
    for (let s = 0; s < splitPoints.length; s++) {
      const point = splitPoints[s];
      if (point === undefined) throw "property cache split point invariant";
      const localCut = point.index - offset;
      const prefix = remaining.slice(0, localCut + 1);
      let suffix = remaining.slice(localCut + 1);
      offset = point.index + 1;

      const definedTypes = new Map<number, ScalarType>();
      for (const pOp of prefix) {
        if (pOp === undefined) continue;
        const id = instructionResult(pOp);
        if (id !== undefined) {
          const t = opResultType(pOp, definedTypes);
          if (t !== undefined) definedTypes.set(id, t);
        }
      }
      const usedAfter = new Set<number>();
      for (const sOp of suffix) {
        if (sOp !== undefined)
          visitInstructionOperands(sOp, (id) => {
            if (definedTypes.has(id)) usedAfter.add(id);
          });
      }
      visitTerminatorOperands(carriedTerminator, (id) => {
        if (definedTypes.has(id)) usedAfter.add(id);
      });

      const reloadMap = new Map<number, number>();
      const reloadOps: Instruction[] = [];
      for (const id of usedAfter) {
        const type = definedTypes.get(id);
        if (type === undefined) throw "property cache spill type invariant";
        const spillSlot = slots.length;
        slots.push(type);
        prefix.push({
          kind: "store",
          slot: spillSlot,
          value: id,
          start: 0,
          end: 0,
        });
        const reloaded = nextValue++;
        reloadOps.push({
          kind: "load",
          id: reloaded,
          slot: spillSlot,
          start: 0,
          end: 0,
        });
        reloadMap.set(id, reloaded);
      }
      if (reloadMap.size > 0) {
        let maxOld = 0;
        for (const [id, _v] of reloadMap) if (id > maxOld) maxOld = id;
        const subs = new Uint32Array(maxOld + 1);
        for (const [oldId, newId] of reloadMap) subs[oldId] = newId + 1;
        const nextSuffix: Instruction[] = [];
        for (const rOp of reloadOps) nextSuffix.push(rOp);
        for (const sOp of suffix) {
          if (sOp === undefined) continue;
          nextSuffix.push(substituteInstructionValues(sOp, subs));
        }
        suffix = nextSuffix;
        carriedTerminator = substituteTerminatorValues(carriedTerminator, subs);
      }
      const nextSegId = nextBlock++;
      const refreshEntry = buildRefreshChain(
        point.refresh.globals,
        point.refresh.props,
        nextSegId,
      );
      const exc = current.exception;
      const segBlock: Block =
        exc !== undefined
          ? {
              id: segId,
              instructions: prefix,
              terminator: {
                kind: "jump",
                target: refreshEntry,
                start: 0,
                end: 0,
              },
              exception: exc,
            }
          : {
              id: segId,
              instructions: prefix,
              terminator: {
                kind: "jump",
                target: refreshEntry,
                start: 0,
                end: 0,
              },
            };
      if (segId === current.id) replaced.set(current.id, segBlock);
      else added.push(segBlock);

      // Adjust remaining split indices by reloadOps.length if more splits follow.
      if (reloadOps.length > 0) {
        for (let k = s + 1; k < splitPoints.length; k++) {
          const nextPt = splitPoints[k];
          if (nextPt !== undefined) nextPt.index += reloadOps.length;
        }
      }
      segId = nextSegId;
      remaining = suffix;
    }
    const tailExc = current.exception;
    added.push(
      tailExc !== undefined
        ? {
            id: segId,
            instructions: remaining,
            terminator: carriedTerminator,
            exception: tailExc,
          }
        : {
            id: segId,
            instructions: remaining,
            terminator: carriedTerminator,
          },
    );
  }

  // Insert refresh chains on edges of invalidating terminators (record/cell
  // writes). Record added edge-tail blocks per original block so dirty-loop
  // latch redirection catches back-edges whose terminator was rewritten here.
  const termEdgeTailIndices = new Map<number, number[]>();
  for (const [blockId, refresh] of termRefreshes) {
    const origTerm = fn.blocks[blockId]?.terminator;
    if (
      origTerm === undefined ||
      (origTerm.kind !== "record" &&
        origTerm.kind !== "record-cell" &&
        origTerm.kind !== "cell")
    )
      continue;
    let targetBlock = replaced.get(blockId) ?? fn.blocks[blockId];
    let inAddedIndex = -1;
    if (targetBlock === undefined || targetBlock.terminator !== origTerm) {
      for (let i = added.length - 1; i >= 0; i--) {
        if (added[i]?.terminator === origTerm) {
          targetBlock = added[i];
          inAddedIndex = i;
          break;
        }
      }
    }
    if (targetBlock === undefined) continue;
    const term = targetBlock.terminator;
    if (
      term.kind !== "record" &&
      term.kind !== "record-cell" &&
      term.kind !== "cell"
    )
      continue;
    const invalTermG: CachedGlobal[] = [];
    const eagerTermG: CachedGlobal[] = [];
    for (const cg of refresh.globals) {
      if (cg === undefined) continue;
      if (dirtyGlobalSlot.has(cg)) invalTermG.push(cg);
      else eagerTermG.push(cg);
    }
    const allowDirtyTermProps = coldMissBlocks.has(blockId);
    const invalTermP: CachedProperty[] = [];
    const eagerTermP: CachedProperty[] = [];
    for (const cp of refresh.props) {
      if (cp === undefined) continue;
      if (allowDirtyTermProps && dirtyPropInfo.has(cp)) invalTermP.push(cp);
      else eagerTermP.push(cp);
    }
    function buildTermEdgeTarget(continuation: number): number {
      const startLen = added.length;
      let target =
        eagerTermG.length > 0 || eagerTermP.length > 0
          ? buildRefreshChain(eagerTermG, eagerTermP, continuation)
          : continuation;
      if (invalTermG.length > 0 || invalTermP.length > 0) {
        const invId = nextBlock++;
        const invOps: Instruction[] = [];
        emitDirtyInvalidation(invalTermG, invalTermP, invOps);
        added.push({
          id: invId,
          instructions: invOps,
          terminator: { kind: "jump", target, start: 0, end: 0 },
        });
        target = invId;
      }
      if (added.length > startLen) {
        let list = termEdgeTailIndices.get(blockId);
        if (list === undefined) {
          list = [];
          termEdgeTailIndices.set(blockId, list);
        }
        for (let idx = startLen; idx < added.length; idx++) list.push(idx);
      }
      return target;
    }
    const updated: Block = {
      ...targetBlock,
      terminator: {
        ...term,
        consequent: buildTermEdgeTarget(term.consequent),
        alternate: buildTermEdgeTarget(term.alternate),
      },
    };
    if (inAddedIndex >= 0) added[inAddedIndex] = updated;
    else replaced.set(blockId, updated);
  }

  // Phase 5: Wire preheader initialization for every active loop!
  // Preheader currently ends in `jump(loop.header)`; redirect it to a refresh
  // chain that jumps to `loop.header` (chaining cleanly if one preheader feeds
  // a loop whose header is shared — note preheaders are unique per loop!).
  for (const loop of activeLoops) {
    const info = loopInfo.get(loop);
    if (info === undefined) continue;
    const origTerm = info.preheader.terminator;
    let entry: Block = replaced.get(info.preheader.id) ?? info.preheader;
    let inAddedIndex = -1;
    if (entry.terminator !== origTerm) {
      for (let i = added.length - 1; i >= 0; i--) {
        const cand = added[i];
        if (cand !== undefined && cand.terminator === origTerm) {
          entry = cand;
          inAddedIndex = i;
          break;
        }
      }
    }
    const entryTerm = entry.terminator;
    if (entryTerm.kind !== "jump") continue;
    const gMap = selectedGlobals.get(loop);
    const pMap = selectedProps.get(loop);
    const gList: CachedGlobal[] = [];
    if (gMap !== undefined) for (const [_k, g] of gMap) gList.push(g);
    const pList: CachedProperty[] = [];
    if (pMap !== undefined) for (const [_k, p] of pMap) pList.push(p);
    const dirtySlot = dirtyLoopSlots.get(loop);
    const absentSlot = dirtyLoopAbsentSlots.get(loop);
    const epochGuard = dirtyLoopEpoch.get(loop);
    let refreshEntry = buildRefreshChain(gList, pList, entryTerm.target);
    if (dirtySlot !== undefined) {
      let firstProp: CachedProperty | undefined;
      for (const cp of pList) {
        if (
          cp !== undefined &&
          (cp.template !== undefined || cp.lengthTemplate !== undefined)
        ) {
          firstProp = cp;
          break;
        }
      }
      if (absentSlot !== undefined && firstProp !== undefined) {
        refreshEntry = buildAbsentInit(firstProp, absentSlot, refreshEntry);
      }
      if (epochGuard !== undefined) {
        refreshEntry = buildEpochPreheader(
          epochGuard,
          refreshEntry,
          slots,
          added,
          () => nextBlock++,
          () => nextValue++,
          recordReadDirectlyProven,
        );
      }
      const initCleanId = nextBlock++;
      const fVal = nextValue++;
      added.push({
        id: initCleanId,
        instructions: [
          { kind: "constant", id: fVal, value: false, start: 0, end: 0 },
          { kind: "store", slot: dirtySlot, value: fVal, start: 0, end: 0 },
        ],
        terminator: { kind: "jump", target: refreshEntry, start: 0, end: 0 },
      });
      refreshEntry = initCleanId;

      // Wire one shared dirty-check block across all latch back-edges to loop.header.
      const latchProps =
        absentSlot !== undefined
          ? pList
          : epochGuard !== undefined
            ? pList.filter((cp) => cp.chainTemplate !== undefined)
            : [];
      const latchRefreshEntry = buildRefreshChain(
        gList,
        latchProps,
        loop.header,
      );
      let latchCheckId = -1;
      if (epochGuard !== undefined) {
        latchCheckId = buildEpochLatchBlocks(
          epochGuard,
          dirtySlot,
          latchRefreshEntry,
          loop.header,
          added,
          () => nextBlock++,
          () => nextValue++,
        );
      } else {
        const latchClearId = nextBlock++;
        const clearVal = nextValue++;
        added.push({
          id: latchClearId,
          instructions: [
            { kind: "constant", id: clearVal, value: false, start: 0, end: 0 },
            {
              kind: "store",
              slot: dirtySlot,
              value: clearVal,
              start: 0,
              end: 0,
            },
          ],
          terminator: {
            kind: "jump",
            target: latchRefreshEntry,
            start: 0,
            end: 0,
          },
        });
        latchCheckId = nextBlock++;
        const isDirtyVal = nextValue++;
        added.push({
          id: latchCheckId,
          instructions: [
            { kind: "load", id: isDirtyVal, slot: dirtySlot, start: 0, end: 0 },
          ],
          terminator: {
            kind: "branch",
            condition: isDirtyVal,
            consequent: latchClearId,
            alternate: loop.header,
            start: 0,
            end: 0,
          },
        });
      }
      const redirectToLatchCheck = (
        term: Block["terminator"],
      ): Block["terminator"] => {
        if (term.kind === "jump" && term.target === loop.header)
          return { ...term, target: latchCheckId };
        if (
          term.kind === "branch" ||
          term.kind === "record" ||
          term.kind === "record-cell" ||
          term.kind === "cell"
        ) {
          const cons =
            term.consequent === loop.header ? latchCheckId : term.consequent;
          const alt =
            term.alternate === loop.header ? latchCheckId : term.alternate;
          if (cons !== term.consequent || alt !== term.alternate)
            return { ...term, consequent: cons, alternate: alt };
        }
        return term;
      };
      for (const latchId of loop.latches) {
        if (latchId === undefined) continue;
        const origLatch = fn.blocks[latchId];
        if (origLatch === undefined) continue;
        const edgeIndices = termEdgeTailIndices.get(latchId);
        if (edgeIndices !== undefined) {
          for (const idx of edgeIndices) {
            const edgeBlk = added[idx];
            if (edgeBlk === undefined) continue;
            const nextEdgeTerm = redirectToLatchCheck(edgeBlk.terminator);
            if (nextEdgeTerm !== edgeBlk.terminator) {
              added[idx] = { ...edgeBlk, terminator: nextEdgeTerm };
            }
          }
        }
        let curLatch = replaced.get(latchId) ?? origLatch;
        let latchInAdded = -1;
        if (curLatch.terminator !== origLatch.terminator) {
          for (let i = added.length - 1; i >= 0; i--) {
            const cand = added[i];
            if (
              cand !== undefined &&
              cand.terminator === origLatch.terminator
            ) {
              curLatch = cand;
              latchInAdded = i;
              break;
            }
          }
        }
        const nextTerm = redirectToLatchCheck(curLatch.terminator);
        if (nextTerm !== curLatch.terminator) {
          const updatedLatch: Block = { ...curLatch, terminator: nextTerm };
          if (latchInAdded >= 0) added[latchInAdded] = updatedLatch;
          else replaced.set(latchId, updatedLatch);
        }
      }
    }
    const updated: Block = {
      ...entry,
      terminator: { ...entryTerm, target: refreshEntry },
    };
    if (inAddedIndex >= 0) added[inAddedIndex] = updated;
    else replaced.set(entry.id, updated);
  }

  const allBlocks: Block[] = [];
  for (const block of fn.blocks) {
    if (block === undefined) throw "property cache block invariant";
    allBlocks.push(replaced.get(block.id) ?? block);
  }
  added.sort((a, b) => a.id - b.id);
  for (const block of added) {
    if (block === undefined) throw "property cache added block invariant";
    allBlocks.push(block);
  }

  // Prune any blocks made unreachable (e.g. trap blocks of bypassed GlobalCell
  // record-read terminators) and compact block IDs densely.
  const reachable = new Uint8Array(allBlocks.length);
  const queue: number[] = [fn.entry];
  reachable[fn.entry] = 1;
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor];
    if (id === undefined) continue;
    const block = allBlocks[id];
    if (block === undefined) continue;
    for (const next of blockSuccessors(block)) {
      if (next !== undefined && reachable[next] === 0) {
        reachable[next] = 1;
        queue.push(next);
      }
    }
    if (
      block.exception !== undefined &&
      reachable[block.exception.target] === 0
    ) {
      reachable[block.exception.target] = 1;
      queue.push(block.exception.target);
    }
  }
  let blocks = allBlocks;
  let entry = fn.entry;
  if (queue.length < allBlocks.length) {
    const remap = new Uint32Array(allBlocks.length);
    let nextId = 0;
    for (let i = 0; i < allBlocks.length; i++)
      if (reachable[i] === 1) remap[i] = ++nextId;
    function mapTarget(target: number): number {
      const mapped = remap[target];
      if (mapped === undefined || mapped === 0)
        throw "property cache remap invariant";
      return mapped - 1;
    }
    const compacted: Block[] = [];
    for (let i = 0; i < allBlocks.length; i++) {
      if (reachable[i] !== 1) continue;
      const block = allBlocks[i];
      if (block === undefined) continue;
      const t = block.terminator;
      let terminator: Block["terminator"] = t;
      if (t.kind === "jump") terminator = { ...t, target: mapTarget(t.target) };
      else if (
        t.kind === "branch" ||
        t.kind === "record" ||
        t.kind === "record-cell" ||
        t.kind === "cell"
      )
        terminator = {
          ...t,
          consequent: mapTarget(t.consequent),
          alternate: mapTarget(t.alternate),
        };
      compacted.push({
        ...block,
        id: mapTarget(block.id),
        terminator,
        ...(block.exception === undefined
          ? {}
          : {
              exception: {
                ...block.exception,
                target: mapTarget(block.exception.target),
              },
            }),
      });
    }
    blocks = compacted;
    entry = mapTarget(fn.entry);
  }

  let resultFn: FunctionIR = { ...fn, entry, slots, blocks };
  const repairedLoop = repairUnprovenRecordReads(
    resultFn,
    module,
    slots,
    nextValue,
  );
  if (repairedLoop === undefined) return { fn, visited, rewritten: 0 };
  resultFn = repairedLoop;

  const first = fn.blocks[fn.entry];
  remarks?.({
    pass: "cache-loop-properties",
    outcome: "applied",
    function: fn.name,
    start: first?.terminator.start ?? 0,
    end: first?.terminator.end ?? 0,
    message: String(rewritten) + " loop global/property accesses cached",
  });
  return { fn: resultFn, visited, rewritten };
}

interface GlobalChainOp {
  readonly kind: "global-chain";
  readonly id: number;
  readonly site: number;
  readonly siteRecord: number;
  readonly epochRefField: number;
  readonly epochBoxRecord: number;
  readonly epochValueField: number;
  readonly epochField: number;
  readonly cellField: number;
  readonly cellRecord: number;
  readonly cellValueField: number;
  readonly rootField: number;
  readonly valueField: number;
  readonly start: number;
  readonly end: number;
}

function buildGlobalChainOp(
  t: GlobalChainOp,
  id: number,
  site: number,
  start: number,
  end: number,
): Instruction {
  return {
    kind: "global-chain",
    id,
    site,
    siteRecord: t.siteRecord,
    epochRefField: t.epochRefField,
    epochBoxRecord: t.epochBoxRecord,
    epochValueField: t.epochValueField,
    epochField: t.epochField,
    cellField: t.cellField,
    cellRecord: t.cellRecord,
    cellValueField: t.cellValueField,
    rootField: t.rootField,
    valueField: t.valueField,
    start,
    end,
  };
}

interface PropDef {
  readonly id: number;
  readonly kind: "property-load" | "global-cell" | "global-chain";
  readonly blockId: number;
  readonly opIndex: number;
  readonly propOp: PropertyLoadOp | undefined;
  readonly globalOp: GlobalCellOp | undefined;
  readonly chainOp: GlobalChainOp | undefined;
  /** Receiver slot for `property-load`, or scope slot (`-1` when from an
   * immutable expression) for `global-cell` / `global-chain`. */
  readonly objSlot: number;
  readonly propKey: string;
  readonly key: string;
  readonly selfMissBlock: number | undefined;
}

/**
 * Eliminates redundant same-receiver `property-load` and `global-cell` probes
 * across dominating paths (including across sibling cold miss blocks by
 * refreshing on those cold blocks).
 *
 * Every dominating `property-load` (or `global-cell`) stores its raw result
 * (`V` on hit, `absent`/`undefined` on miss) into a dedicated `probeSlot`.
 * Because `probeSlot` is initialized at the dominating producer, every
 * dominated redundant probe for the same receiver/key can load `probeSlot`
 * directly: on the fast path it sees the cached hit without re-probing; on a
 * miss of the producer (e.g. a getter or proxy) it sees `absent`/`undefined`
 * and takes its own slow path. Any cold miss block of an unrelated access
 * between producer and use refreshes `probeSlot`, preserving exact mutation
 * semantics even if that unrelated slow path invoked a mutating getter.
 */
export function forwardDominatingProperties(
  fn: FunctionIR,
  module: ModuleIR,
  budget: number,
  remarks?: RemarkSink,
  shared?: ModulePropertySites,
): LoopPropertyCaching | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  if (fn.import === true || fn.blocks.length === 0 || !hasScriptOperations(fn))
    return { fn, visited: 0, rewritten: 0 };
  const sites =
    shared ?? analyzeModulePropertySites(module, Math.max(1, budget));
  if (sites === undefined) return undefined;
  const remaining = budget - (shared === undefined ? sites.visited : 0);
  if (remaining <= 0)
    return {
      fn,
      visited: shared === undefined ? sites.visited : 0,
      rewritten: 0,
    };
  const step = forwardDominatingPropertiesPass(
    fn,
    module,
    remaining,
    remarks,
    sites,
  );
  if (step === undefined) return undefined;
  return {
    fn: step.fn,
    visited: (shared === undefined ? sites.visited : 0) + step.visited,
    rewritten: step.rewritten,
  };
}

function forwardDominatingPropertiesPass(
  fn: FunctionIR,
  module: ModuleIR,
  budget: number,
  remarks: RemarkSink | undefined,
  sites: ModulePropertySites,
): LoopPropertyCaching | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  if (fn.import === true || fn.blocks.length === 0 || !hasScriptOperations(fn))
    return { fn, visited: 0, rewritten: 0 };

  let visited = 0,
    propLoadCount = 0,
    globalCellCount = 0,
    globalChainCount = 0,
    nextValue = 0;
  const watchedRecords = new Set<number>();
  for (const block of fn.blocks) {
    if (block === undefined) throw "property cse block invariant";
    for (const op of block.instructions) {
      if (op === undefined) throw "property cse instruction invariant";
      if (++visited > budget) return undefined;
      const resId = instructionResult(op);
      if (resId !== undefined && resId >= nextValue) nextValue = resId + 1;
      if (op.kind === "property-load") {
        propLoadCount++;
        watchedRecords.add(op.record);
        watchedRecords.add(op.siteRecord);
        watchedRecords.add(op.epochRecord);
        if (op.spillRecord !== undefined) watchedRecords.add(op.spillRecord);
        if (op.spillOwnerRecord !== undefined)
          watchedRecords.add(op.spillOwnerRecord);
      } else if (op.kind === "global-cell") {
        globalCellCount++;
        const epochBoxRecord = op.epochBoxRecord;
        if (epochBoxRecord !== undefined) {
          watchedRecords.add(epochBoxRecord);
        } else {
          watchedRecords.add(op.scopeRecord);
          watchedRecords.add(op.globalRecord);
          watchedRecords.add(op.globalObjectRecord);
        }
        watchedRecords.add(op.cacheRecord);
      } else if (op.kind === "global-chain") {
        globalChainCount++;
        watchedRecords.add(op.siteRecord);
        watchedRecords.add(op.epochBoxRecord);
        watchedRecords.add(op.cellRecord);
      }
    }
  }
  if (propLoadCount + globalCellCount + globalChainCount < 2)
    return { fn, visited, rewritten: 0 };

  const siteFieldName = sites.siteFieldName;
  const mutatedRecordFields = sites.mutatedRecordFields;

  // Whole-module call-effect memoization (0 = computing, 1 = clean, 2 = invalidates).
  const callState = new Map<number, number>();
  let effectBudgetExhausted = false;
  function calleeInvalidates(targetId: number): boolean {
    const cached = callState.get(targetId);
    if (cached === 1) return false;
    if (cached === 2) return true;
    if (cached === 0) return false;
    const target = module.functions[targetId];
    if (target === undefined || target.import === true) {
      callState.set(targetId, 2);
      return true;
    }
    callState.set(targetId, 0);
    const directCallees: number[] = [];
    for (const block of target.blocks) {
      if (block === undefined) continue;
      if (++visited > budget) {
        effectBudgetExhausted = true;
        callState.set(targetId, 2);
        return true;
      }
      const term = block.terminator;
      if (
        (term.kind === "record" || term.kind === "record-cell") &&
        term.operation !== "read" &&
        watchedRecords.has(term.record)
      ) {
        callState.set(targetId, 2);
        return true;
      }
      for (const op of block.instructions) {
        if (op === undefined) continue;
        if (
          op.kind === "call-indirect" ||
          op.kind === "host-call" ||
          op.kind === "property-store" ||
          (op.kind === "record-slot-write" && watchedRecords.has(op.record)) ||
          (op.kind === "c-call" && op.call.mayCallback === true)
        ) {
          callState.set(targetId, 2);
          return true;
        }
        if (op.kind === "call") directCallees.push(op.target);
      }
    }
    for (const sub of directCallees) {
      if (sub === undefined) continue;
      if (calleeInvalidates(sub)) {
        callState.set(targetId, 2);
        return true;
      }
    }
    callState.set(targetId, 1);
    return false;
  }

  function mayHardInvalidate(op: Instruction): boolean {
    if (
      op.kind === "call-indirect" ||
      op.kind === "host-call" ||
      (op.kind === "record-slot-write" && watchedRecords.has(op.record)) ||
      (op.kind === "c-call" && op.call.mayCallback === true)
    )
      return true;
    if (op.kind === "call") return calleeInvalidates(op.target);
    return false;
  }

  // Reachable blocks in reverse postorder, predecessors, exception targets,
  // and immediate dominators (Cooper-Harvey-Kennedy).
  const blockCount = fn.blocks.length;
  const visitedBlock = new Uint8Array(blockCount);
  const postorder: number[] = [];
  const stackBlock: number[] = [fn.entry];
  const stackNext: number[] = [0];
  visitedBlock[fn.entry] = 1;
  while (stackBlock.length > 0) {
    const topIdx = stackBlock.length - 1;
    const bid = stackBlock[topIdx];
    const nextIdx = stackNext[topIdx];
    if (bid === undefined || nextIdx === undefined)
      throw "property cse stack invariant";
    const blk = fn.blocks[bid];
    if (blk === undefined) throw "property cse block invariant";
    const succs = blockSuccessors(blk);
    if (nextIdx < succs.length) {
      stackNext[topIdx] = nextIdx + 1;
      const s = succs[nextIdx];
      if (s !== undefined && visitedBlock[s] === 0) {
        visitedBlock[s] = 1;
        stackBlock.push(s);
        stackNext.push(0);
      }
    } else {
      stackBlock.pop();
      stackNext.pop();
      postorder.push(bid);
    }
  }
  const rpo: number[] = [];
  const rpoIndex = new Int32Array(blockCount);
  for (let i = 0; i < blockCount; i++) rpoIndex[i] = -1;
  for (let i = postorder.length - 1; i >= 0; i--) {
    const bid = postorder[i];
    if (bid === undefined) continue;
    rpoIndex[bid] = rpo.length;
    rpo.push(bid);
  }
  const preds: number[][] = [];
  for (let i = 0; i < blockCount; i++) preds.push([]);
  const exceptionTargets = new Set<number>();
  for (const bid of rpo) {
    const blk = fn.blocks[bid];
    if (blk === undefined) continue;
    if (blk.exception !== undefined) exceptionTargets.add(blk.exception.target);
    for (const s of blockSuccessors(blk)) {
      if (s !== undefined && (rpoIndex[s] ?? -1) >= 0) {
        const list = preds[s];
        if (list !== undefined && list.indexOf(bid) < 0) list.push(bid);
      }
    }
  }
  const idom = new Int32Array(blockCount);
  for (let i = 0; i < blockCount; i++) idom[i] = -1;
  idom[fn.entry] = fn.entry;
  function intersectDom(a: number, b: number): number {
    let f1 = a,
      f2 = b;
    while (f1 !== f2) {
      while ((rpoIndex[f1] ?? -1) > (rpoIndex[f2] ?? -1)) f1 = idom[f1] ?? -1;
      while ((rpoIndex[f2] ?? -1) > (rpoIndex[f1] ?? -1)) f2 = idom[f2] ?? -1;
    }
    return f1;
  }
  let domChanged = true;
  while (domChanged) {
    domChanged = false;
    for (let i = 1; i < rpo.length; i++) {
      const bid = rpo[i];
      if (bid === undefined) continue;
      const ps = preds[bid];
      if (ps === undefined) continue;
      let newIdom = -1;
      for (const p of ps) {
        if (p !== undefined && (idom[p] ?? -1) >= 0) {
          newIdom = newIdom < 0 ? p : intersectDom(p, newIdom);
        }
      }
      if (newIdom >= 0 && idom[bid] !== newIdom) {
        idom[bid] = newIdom;
        domChanged = true;
      }
    }
  }
  function dominates(a: number, b: number): boolean {
    if (a === b) return true;
    let cur = b;
    while (cur !== fn.entry && cur >= 0) {
      const next = idom[cur] ?? -1;
      if (next === a) return true;
      if (next === cur) break;
      cur = next;
    }
    return a === fn.entry;
  }

  // Forward must-dataflow for:
  //  - `refField`: reference slot -> immutable `"record:field"` key (resolving
  //    `$pc` property-cache and `$gc` global-cache sites even through reused
  //    temporary slots).
  //  - `genAlias`: general slot -> canonical root general slot (copy aliasing
  //    across inlined method receiver/parameter copies).
  function cloneStrMap(src: Map<number, string>): Map<number, string> {
    const out = new Map<number, string>();
    for (const [k, v] of src) out.set(k, v);
    return out;
  }
  function strMapsEqual(
    a: Map<number, string> | undefined,
    b: Map<number, string>,
  ): boolean {
    if (a === undefined || a.size !== b.size) return false;
    for (const [k, v] of a) if (b.get(k) !== v) return false;
    return true;
  }
  function cloneNumMap(src: Map<number, number>): Map<number, number> {
    const out = new Map<number, number>();
    for (const [k, v] of src) out.set(k, v);
    return out;
  }
  function numMapsEqual(
    a: Map<number, number> | undefined,
    b: Map<number, number>,
  ): boolean {
    if (a === undefined || a.size !== b.size) return false;
    for (const [k, v] of a) if (b.get(k) !== v) return false;
    return true;
  }
  function resolveAlias(slot: number, alias: Map<number, number>): number {
    let cur = slot;
    for (let hop = 0; hop < 6; hop++) {
      const next = alias.get(cur);
      if (next === undefined || next === cur) return cur;
      cur = next;
    }
    return cur;
  }
  function killAliasSlot(slot: number, alias: Map<number, number>): void {
    alias.delete(slot);
    for (const [k, r] of alias) if (r === slot) alias.delete(k);
  }
  function immutableFieldKey(
    record: number,
    field: number,
    parentFk?: string,
  ): string | undefined {
    const layoutField = module.records?.[record]?.fields[field];
    const leaf = String(record) + ":" + String(field);
    const immutable =
      (layoutField !== undefined && !layoutField.mutable) ||
      !mutatedRecordFields.has(leaf);
    if (!immutable) return undefined;
    return parentFk !== undefined ? parentFk + "->" + leaf : leaf;
  }
  function lookupPropSiteName(fk: string | undefined): string | undefined {
    if (fk === undefined) return undefined;
    const direct = siteFieldName.get(fk);
    if (direct !== undefined) return direct;
    const arrow = fk.lastIndexOf("->");
    if (arrow > 0) {
      const twoLevel = fk.indexOf("->", 0);
      if (twoLevel !== arrow) {
        const suffix = siteFieldName.get(fk.slice(twoLevel + 2));
        if (suffix !== undefined) return suffix;
      }
      return siteFieldName.get(fk.slice(arrow + 2));
    }
    return undefined;
  }

  const refFieldIn = new Map<number, Map<number, string>>();
  const refFieldOut = new Map<number, Map<number, string>>();
  const aliasIn = new Map<number, Map<number, number>>();
  const aliasOut = new Map<number, Map<number, number>>();
  let metaChanged = true;
  let metaIters = 0;
  const maxMetaIters = Math.max(8, rpo.length * 2);
  while (metaChanged && metaIters < maxMetaIters) {
    metaChanged = false;
    metaIters++;
    for (const bid of rpo) {
      let curRef: Map<number, string>;
      let curAlias: Map<number, number>;
      if (bid === fn.entry || exceptionTargets.has(bid)) {
        curRef = new Map<number, string>();
        curAlias = new Map<number, number>();
      } else {
        curRef = new Map<number, string>();
        curAlias = new Map<number, number>();
        const ps = preds[bid];
        if (ps !== undefined && ps.length > 0) {
          let firstRef: Map<number, string> | undefined;
          let firstAlias: Map<number, number> | undefined;
          const readyPreds: number[] = [];
          for (const p of ps) {
            if (p === undefined) continue;
            const ro = refFieldOut.get(p);
            const ao = aliasOut.get(p);
            if (ro !== undefined && ao !== undefined) {
              readyPreds.push(p);
              if (firstRef === undefined) {
                firstRef = ro;
                firstAlias = ao;
              }
            }
          }
          if (firstRef !== undefined) {
            for (const [s, fk] of firstRef) {
              let ok = true;
              for (let j = 1; j < readyPreds.length; j++) {
                const p = readyPreds[j];
                if (p === undefined || refFieldOut.get(p)?.get(s) !== fk) {
                  ok = false;
                  break;
                }
              }
              if (ok) curRef.set(s, fk);
            }
          }
          if (firstAlias !== undefined) {
            for (const [s, r] of firstAlias) {
              let ok = true;
              for (let j = 1; j < readyPreds.length; j++) {
                const p = readyPreds[j];
                if (p === undefined || aliasOut.get(p)?.get(s) !== r) {
                  ok = false;
                  break;
                }
              }
              if (ok) curAlias.set(s, r);
            }
          }
        }
      }
      refFieldIn.set(bid, cloneStrMap(curRef));
      aliasIn.set(bid, cloneNumMap(curAlias));
      const blk = fn.blocks[bid];
      if (blk !== undefined) {
        const valRefField = new Map<number, string>();
        const valGenSlot = new Map<number, number>();
        for (const op of blk.instructions) {
          if (op === undefined) continue;
          if (++visited > budget) return undefined;
          if (op.kind === "record-read") {
            const fk = immutableFieldKey(
              op.record,
              op.field,
              valRefField.get(op.object),
            );
            if (fk !== undefined) valRefField.set(op.id, fk);
          } else if (op.kind === "load") {
            const fk = curRef.get(op.slot);
            if (fk !== undefined) valRefField.set(op.id, fk);
            if (fn.slots[op.slot] === "general") valGenSlot.set(op.id, op.slot);
          } else if (op.kind === "store") {
            const fk = valRefField.get(op.value);
            if (fk !== undefined) curRef.set(op.slot, fk);
            else curRef.delete(op.slot);
            const srcSlot = valGenSlot.get(op.value);
            const srcRoot =
              srcSlot !== undefined && fn.slots[op.slot] === "general"
                ? resolveAlias(srcSlot, curAlias)
                : undefined;
            killAliasSlot(op.slot, curAlias);
            if (srcRoot !== undefined && srcRoot !== op.slot)
              curAlias.set(op.slot, srcRoot);
            else if (srcSlot === undefined && fn.slots[op.slot] === "general")
              valGenSlot.set(op.value, op.slot);
          }
        }
        const term = blk.terminator;
        if (
          (term.kind === "record" ||
            term.kind === "record-cell" ||
            term.kind === "cell") &&
          term.operation === "read"
        ) {
          const fk =
            term.kind === "record" || term.kind === "record-cell"
              ? immutableFieldKey(
                  term.record,
                  term.field,
                  valRefField.get(term.object),
                )
              : undefined;
          if (fk !== undefined) curRef.set(term.slot, fk);
          else curRef.delete(term.slot);
          killAliasSlot(term.slot, curAlias);
        }
      }
      if (!strMapsEqual(refFieldOut.get(bid), curRef)) {
        refFieldOut.set(bid, curRef);
        metaChanged = true;
      }
      if (!numMapsEqual(aliasOut.get(bid), curAlias)) {
        aliasOut.set(bid, curAlias);
        metaChanged = true;
      }
    }
  }
  if (metaChanged) return { fn, visited, rewritten: 0 };

  // Identify dedicated cold miss edges from property/element/global probes.
  const missEdges = new Set<string>();
  const loadSelfMiss = new Map<number, number>();
  for (const bid of rpo) {
    const blk = fn.blocks[bid];
    if (blk === undefined) continue;
    const term = blk.terminator;
    if (term.kind !== "branch") continue;
    let lastLoadId = -1;
    let lastLoadIsSelfTracked = false;
    let lastStoreId = -1;
    let lastGlobalId = -1;
    const loadAliases = new Set<number>();
    const loadAliasSlots = new Set<number>();
    const storeAliases = new Set<number>();
    const storeAliasSlots = new Set<number>();
    const globalAliases = new Set<number>();
    const globalAliasSlots = new Set<number>();
    const refNones = new Set<number>();
    const absentVals = new Set<number>();
    const notAbsentVals = new Set<number>();
    const notStoreVals = new Set<number>();
    const globalMissVals = new Set<number>();
    const globalHitVals = new Set<number>();
    for (const op of blk.instructions) {
      if (op === undefined) continue;
      if (
        op.kind === "property-load" ||
        op.kind === "global-chain" ||
        op.kind === "element-load" ||
        op.kind === "general-element-load" ||
        op.kind === "element-length"
      ) {
        lastLoadId = op.id;
        lastLoadIsSelfTracked =
          op.kind === "property-load" || op.kind === "global-chain";
        loadAliases.clear();
        loadAliasSlots.clear();
        absentVals.clear();
        notAbsentVals.clear();
        loadAliases.add(op.id);
      } else if (
        op.kind === "property-store" ||
        op.kind === "element-store" ||
        op.kind === "general-element-store"
      ) {
        lastStoreId = op.id;
        storeAliases.clear();
        storeAliasSlots.clear();
        notStoreVals.clear();
        storeAliases.add(op.id);
      } else if (op.kind === "global-cell") {
        lastGlobalId = op.id;
        globalAliases.clear();
        globalAliasSlots.clear();
        globalMissVals.clear();
        globalHitVals.clear();
        globalAliases.add(op.id);
      } else if (op.kind === "reference-none") {
        refNones.add(op.id);
      } else if (op.kind === "store") {
        if (loadAliases.has(op.value)) loadAliasSlots.add(op.slot);
        else loadAliasSlots.delete(op.slot);
        if (storeAliases.has(op.value)) storeAliasSlots.add(op.slot);
        else storeAliasSlots.delete(op.slot);
        if (globalAliases.has(op.value)) globalAliasSlots.add(op.slot);
        else globalAliasSlots.delete(op.slot);
      } else if (op.kind === "load") {
        if (loadAliasSlots.has(op.slot)) loadAliases.add(op.id);
        if (storeAliasSlots.has(op.slot)) storeAliases.add(op.id);
        if (globalAliasSlots.has(op.slot)) globalAliases.add(op.id);
      } else if (
        op.kind === "general-is" &&
        op.type === "absent" &&
        loadAliases.has(op.value)
      ) {
        absentVals.add(op.id);
      } else if (
        op.kind === "binary" &&
        (op.operator === "===" || op.operator === "!==")
      ) {
        const cmpGlobal =
          (globalAliases.has(op.left) && refNones.has(op.right)) ||
          (globalAliases.has(op.right) && refNones.has(op.left));
        if (cmpGlobal) {
          if (op.operator === "===") globalMissVals.add(op.id);
          else globalHitVals.add(op.id);
        }
      } else if (op.kind === "unary" && op.operator === "!") {
        if (absentVals.has(op.operand)) notAbsentVals.add(op.id);
        if (storeAliases.has(op.operand)) notStoreVals.add(op.id);
        if (globalMissVals.has(op.operand)) globalHitVals.add(op.id);
        if (globalHitVals.has(op.operand)) globalMissVals.add(op.id);
      }
    }
    let missTarget: number | undefined;
    let selfProbeId = -1;
    if (lastLoadId >= 0 && absentVals.has(term.condition)) {
      missTarget = term.consequent;
      if (lastLoadIsSelfTracked) selfProbeId = lastLoadId;
    } else if (lastLoadId >= 0 && notAbsentVals.has(term.condition)) {
      missTarget = term.alternate;
      if (lastLoadIsSelfTracked) selfProbeId = lastLoadId;
    } else if (lastStoreId >= 0 && storeAliases.has(term.condition)) {
      missTarget = term.alternate;
    } else if (lastStoreId >= 0 && notStoreVals.has(term.condition)) {
      missTarget = term.consequent;
    } else if (lastGlobalId >= 0 && globalMissVals.has(term.condition)) {
      missTarget = term.consequent;
      selfProbeId = lastGlobalId;
    } else if (lastGlobalId >= 0 && globalHitVals.has(term.condition)) {
      missTarget = term.alternate;
      selfProbeId = lastGlobalId;
    }
    if (missTarget !== undefined) {
      missEdges.add(String(bid) + "->" + String(missTarget));
      if (selfProbeId >= 0) loadSelfMiss.set(selfProbeId, missTarget);
    }
  }

  // A block is a cold miss block iff all of its incoming edges are miss edges
  // or originate from already-classified cold miss blocks, and its terminator
  // is a plain control transfer (not a record write or return/throw).
  const coldMissBlocks = new Set<number>();
  let coldChanged = true;
  while (coldChanged) {
    coldChanged = false;
    for (const bid of rpo) {
      if (bid === fn.entry || coldMissBlocks.has(bid)) continue;
      if (exceptionTargets.has(bid)) continue;
      const blk = fn.blocks[bid];
      if (blk === undefined) continue;
      const tk = blk.terminator.kind;
      if (tk !== "jump" && tk !== "branch") continue;
      const ps = preds[bid];
      if (ps === undefined || ps.length === 0) continue;
      let allCold = true;
      for (const p of ps) {
        if (
          p === undefined ||
          (!missEdges.has(String(p) + "->" + String(bid)) &&
            !coldMissBlocks.has(p))
        ) {
          allCold = false;
          break;
        }
      }
      if (allCold) {
        coldMissBlocks.add(bid);
        coldChanged = true;
      }
    }
  }

  // Pre-scan per-block `property-load` and `global-cell` descriptors,
  // `property-store` keys, and written slots.
  const defs: PropDef[] = [];
  const opToDef = new Map<number, number>();
  const storeOpKey = new Map<number, string>();
  const blockWrittenSlots = new Map<number, Set<number>>();
  for (const bid of rpo) {
    const blk = fn.blocks[bid];
    if (blk === undefined) continue;
    const curRef = cloneStrMap(
      refFieldIn.get(bid) ?? new Map<number, string>(),
    );
    const curAlias = cloneNumMap(aliasIn.get(bid) ?? new Map<number, number>());
    const valGenSlot = new Map<number, number>();
    const valRefSlot = new Map<number, number>();
    const valRefField = new Map<number, string>();
    const valIsClosureEnv = new Set<number>();
    const written = new Set<number>();
    for (let idx = 0; idx < blk.instructions.length; idx++) {
      const op = blk.instructions[idx];
      if (op === undefined) continue;
      if (op.kind === "closure-environment") {
        valIsClosureEnv.add(op.id);
      } else if (op.kind === "load") {
        if (fn.slots[op.slot] === "general") valGenSlot.set(op.id, op.slot);
        if (fn.slots[op.slot] === "reference") valRefSlot.set(op.id, op.slot);
        const fk = curRef.get(op.slot);
        if (fk !== undefined) valRefField.set(op.id, fk);
      } else if (op.kind === "record-read") {
        const fk = immutableFieldKey(
          op.record,
          op.field,
          valRefField.get(op.object),
        );
        if (fk !== undefined) valRefField.set(op.id, fk);
      } else if (op.kind === "store") {
        written.add(op.slot);
        const fk = valRefField.get(op.value);
        if (fk !== undefined) curRef.set(op.slot, fk);
        else curRef.delete(op.slot);
        const srcSlot = valGenSlot.get(op.value);
        const srcRoot =
          srcSlot !== undefined && fn.slots[op.slot] === "general"
            ? resolveAlias(srcSlot, curAlias)
            : undefined;
        killAliasSlot(op.slot, curAlias);
        if (srcRoot !== undefined && srcRoot !== op.slot)
          curAlias.set(op.slot, srcRoot);
        else if (srcSlot === undefined && fn.slots[op.slot] === "general")
          valGenSlot.set(op.value, op.slot);
      } else if (op.kind === "property-load") {
        const rawSlot = valGenSlot.get(op.object);
        const fk = valRefField.get(op.site);
        const propKey = lookupPropSiteName(fk);
        if (
          rawSlot !== undefined &&
          propKey !== undefined &&
          isSafeDisambiguatedKey(propKey)
        ) {
          const objSlot = resolveAlias(rawSlot, curAlias);
          const defId = defs.length;
          const selfMiss = loadSelfMiss.get(op.id);
          defs.push({
            id: defId,
            kind: "property-load",
            blockId: bid,
            opIndex: idx,
            propOp: op,
            globalOp: undefined,
            chainOp: undefined,
            objSlot,
            propKey,
            key:
              "p:" +
              String(objSlot) +
              ":" +
              propKey +
              (op.inherited ? ":i" : ":o"),
            selfMissBlock:
              selfMiss !== undefined && coldMissBlocks.has(selfMiss)
                ? selfMiss
                : undefined,
          });
          opToDef.set(op.id, defId);
        }
      } else if (op.kind === "global-cell") {
        const cacheFk = valRefField.get(op.cache);
        if (cacheFk !== undefined) {
          const scopeFk = valRefField.get(op.scope);
          const scopeSlotVal = valRefSlot.get(op.scope);
          let scopeKey: string | undefined;
          let trackedSlot = -1;
          if (scopeFk !== undefined) {
            scopeKey = "f:" + scopeFk;
            trackedSlot = -1;
          } else if (valIsClosureEnv.has(op.scope)) {
            scopeKey = "env";
            trackedSlot = -1;
          } else if (scopeSlotVal !== undefined) {
            scopeKey = "s:" + String(scopeSlotVal);
            trackedSlot = scopeSlotVal;
          }
          if (scopeKey !== undefined) {
            const defId = defs.length;
            const selfMiss = loadSelfMiss.get(op.id);
            defs.push({
              id: defId,
              kind: "global-cell",
              blockId: bid,
              opIndex: idx,
              propOp: undefined,
              globalOp: op,
              chainOp: undefined,
              objSlot: trackedSlot,
              propKey: "",
              key: "g:" + scopeKey + ":" + cacheFk,
              selfMissBlock:
                selfMiss !== undefined && coldMissBlocks.has(selfMiss)
                  ? selfMiss
                  : undefined,
            });
            opToDef.set(op.id, defId);
          }
        }
      } else if (op.kind === "global-chain") {
        const siteFk = valRefField.get(op.site);
        if (siteFk !== undefined) {
          const defId = defs.length;
          const selfMiss = loadSelfMiss.get(op.id);
          defs.push({
            id: defId,
            kind: "global-chain",
            blockId: bid,
            opIndex: idx,
            propOp: undefined,
            globalOp: undefined,
            chainOp: op,
            objSlot: -1,
            propKey: "",
            key: "gc:" + siteFk,
            selfMissBlock:
              selfMiss !== undefined && coldMissBlocks.has(selfMiss)
                ? selfMiss
                : undefined,
          });
          opToDef.set(op.id, defId);
        }
      } else if (op.kind === "property-store") {
        const fk = valRefField.get(op.site);
        const propKey = lookupPropSiteName(fk);
        if (propKey !== undefined) storeOpKey.set(op.id, propKey);
      }
    }
    const term = blk.terminator;
    if (
      (term.kind === "record" ||
        term.kind === "record-cell" ||
        term.kind === "cell") &&
      term.operation === "read"
    )
      written.add(term.slot);
    blockWrittenSlots.set(bid, written);
  }
  if (defs.length < 2) return { fn, visited, rewritten: 0 };

  // Forward meet-over-paths dataflow over `rpo`.
  const inState = new Map<number, Map<string, number>>();
  const outState = new Map<number, Map<string, number>>();
  function cloneState(src: Map<string, number>): Map<string, number> {
    const copy = new Map<string, number>();
    for (const [k, v] of src) copy.set(k, v);
    return copy;
  }
  function mapsEqual(
    a: Map<string, number> | undefined,
    b: Map<string, number>,
  ): boolean {
    if (a === undefined || a.size !== b.size) return false;
    for (const [k, v] of a) if (b.get(k) !== v) return false;
    return true;
  }
  function stepBlock(
    bid: number,
    entry: Map<string, number>,
  ): Map<string, number> | undefined {
    const state = cloneState(entry);
    const blk = fn.blocks[bid];
    if (blk === undefined) return state;
    for (const op of blk.instructions) {
      if (op === undefined) continue;
      if (++visited > budget) return undefined;
      if (
        op.kind === "property-load" ||
        op.kind === "global-cell" ||
        op.kind === "global-chain"
      ) {
        const defId = opToDef.get(op.id);
        if (defId !== undefined) {
          const def = defs[defId];
          if (def !== undefined && !state.has(def.key))
            state.set(def.key, defId);
        }
      } else if (op.kind === "store") {
        for (const [k, d] of state) {
          const def = defs[d];
          if (
            def === undefined ||
            (def.objSlot >= 0 && def.objSlot === op.slot)
          )
            state.delete(k);
        }
      } else if (op.kind === "property-store") {
        const sk = storeOpKey.get(op.id);
        for (const [k, d] of state) {
          const def = defs[d];
          if (def === undefined) {
            state.delete(k);
          } else if (
            def.kind === "property-load" &&
            storeConflictsWithLoad(sk, def.propKey)
          ) {
            state.delete(k);
          }
        }
      } else if (mayHardInvalidate(op)) {
        if (effectBudgetExhausted) return undefined;
        state.clear();
      }
    }
    const term = blk.terminator;
    if (term.kind === "record" || term.kind === "record-cell") {
      if (term.operation !== "read" && watchedRecords.has(term.record))
        state.clear();
      else if (term.operation === "read") {
        for (const [k, d] of state) {
          const def = defs[d];
          if (
            def === undefined ||
            (def.objSlot >= 0 && def.objSlot === term.slot)
          )
            state.delete(k);
        }
      }
    } else if (term.kind === "cell" && term.operation === "read") {
      for (const [k, d] of state) {
        const def = defs[d];
        if (
          def === undefined ||
          (def.objSlot >= 0 && def.objSlot === term.slot)
        )
          state.delete(k);
      }
    }
    return state;
  }

  let changed = true;
  let iterations = 0;
  const maxIterations = Math.max(8, rpo.length * 4);
  while (changed && iterations < maxIterations) {
    changed = false;
    iterations++;
    for (const bid of rpo) {
      let merged: Map<string, number>;
      if (bid === fn.entry || exceptionTargets.has(bid)) {
        merged = new Map<string, number>();
      } else {
        const ps = preds[bid];
        const normalPreds: number[] = [];
        const coldPreds: number[] = [];
        if (ps !== undefined) {
          for (const p of ps) {
            if (p === undefined || !outState.has(p)) continue;
            if (coldMissBlocks.has(p)) coldPreds.push(p);
            else normalPreds.push(p);
          }
        }
        merged = new Map<string, number>();
        if (normalPreds.length === 0) {
          const firstCold = coldPreds[0];
          const firstOut =
            firstCold === undefined ? undefined : outState.get(firstCold);
          if (firstOut !== undefined) {
            for (const [k, d] of firstOut) {
              let allMatch = true;
              for (let j = 1; j < coldPreds.length; j++) {
                const cp = coldPreds[j];
                const cpOut = cp === undefined ? undefined : outState.get(cp);
                if (cpOut === undefined || cpOut.get(k) !== d) {
                  allMatch = false;
                  break;
                }
              }
              if (allMatch) merged.set(k, d);
            }
          }
        } else {
          const firstNorm = normalPreds[0];
          const firstOut =
            firstNorm === undefined ? undefined : outState.get(firstNorm);
          if (firstOut !== undefined) {
            for (const [k, d] of firstOut) {
              let allNormal = true;
              for (let j = 1; j < normalPreds.length; j++) {
                const np = normalPreds[j];
                const npOut = np === undefined ? undefined : outState.get(np);
                if (npOut === undefined || npOut.get(k) !== d) {
                  allNormal = false;
                  break;
                }
              }
              if (!allNormal) continue;
              const def = defs[d];
              if (def === undefined) continue;
              let coldSafe = true;
              for (const cp of coldPreds) {
                const cpOut = outState.get(cp);
                if (cpOut !== undefined && cpOut.get(k) === d) continue;
                const cpWritten = blockWrittenSlots.get(cp);
                if (
                  def.blockId === cp ||
                  !dominates(def.blockId, cp) ||
                  (def.objSlot >= 0 && cpWritten?.has(def.objSlot) === true)
                ) {
                  coldSafe = false;
                  break;
                }
              }
              if (coldSafe) merged.set(k, d);
            }
          }
        }
      }
      inState.set(bid, merged);
      const nextOut = stepBlock(bid, merged);
      if (nextOut === undefined) return undefined;
      if (!mapsEqual(outState.get(bid), nextOut)) {
        outState.set(bid, nextOut);
        changed = true;
      }
    }
  }
  if (changed) return { fn, visited, rewritten: 0 };

  // Collect dominated redundant `property-load` and `global-cell` uses.
  const useToDef = new Map<number, number>();
  const activeDefs = new Set<number>();
  for (const bid of rpo) {
    const entry = inState.get(bid);
    const blk = fn.blocks[bid];
    if (entry === undefined || blk === undefined) continue;
    const state = cloneState(entry);
    for (let idx = 0; idx < blk.instructions.length; idx++) {
      const op = blk.instructions[idx];
      if (op === undefined) continue;
      if (
        op.kind === "property-load" ||
        op.kind === "global-cell" ||
        op.kind === "global-chain"
      ) {
        const defId = opToDef.get(op.id);
        if (defId !== undefined) {
          const def = defs[defId];
          if (def === undefined) continue;
          const existing = state.get(def.key);
          if (existing !== undefined) {
            const prod = defs[existing];
            if (
              prod !== undefined &&
              dominates(prod.blockId, bid) &&
              (prod.blockId !== bid || prod.opIndex < idx)
            ) {
              useToDef.set(op.id, existing);
              activeDefs.add(existing);
            }
          } else {
            state.set(def.key, defId);
          }
        }
      } else if (op.kind === "store") {
        for (const [k, d] of state) {
          const def = defs[d];
          if (
            def === undefined ||
            (def.objSlot >= 0 && def.objSlot === op.slot)
          )
            state.delete(k);
        }
      } else if (op.kind === "property-store") {
        const sk = storeOpKey.get(op.id);
        for (const [k, d] of state) {
          const def = defs[d];
          if (def === undefined) {
            state.delete(k);
          } else if (
            def.kind === "property-load" &&
            storeConflictsWithLoad(sk, def.propKey)
          ) {
            state.delete(k);
          }
        }
      } else if (mayHardInvalidate(op)) {
        state.clear();
      }
    }
  }
  if (useToDef.size === 0) return { fn, visited, rewritten: 0 };

  // Collect cold miss blocks that must refresh an active producer's probe slot.
  const refreshInColdBlock = new Map<number, Set<number>>();
  const needsSiteSlot = new Set<number>();
  for (const bid of rpo) {
    if (bid === fn.entry || exceptionTargets.has(bid)) continue;
    const entry = inState.get(bid);
    const ps = preds[bid];
    if (entry === undefined || entry.size === 0 || ps === undefined) continue;
    for (const cp of ps) {
      if (cp === undefined || !coldMissBlocks.has(cp)) continue;
      const cpOut = outState.get(cp);
      if (cpOut === undefined) continue;
      for (const [k, defId] of entry) {
        if (!activeDefs.has(defId)) continue;
        if (cpOut.get(k) === defId) continue;
        const def = defs[defId];
        if (def === undefined || cp === def.selfMissBlock) continue;
        let list = refreshInColdBlock.get(cp);
        if (list === undefined) {
          list = new Set<number>();
          refreshInColdBlock.set(cp, list);
        }
        list.add(defId);
        needsSiteSlot.add(defId);
      }
    }
  }

  // Allocate probe slots (and site/scope slots only when cold refreshes exist).
  const slots = fn.slots.slice();
  const probeSlots = new Map<number, number>();
  const siteSlots = new Map<number, number>();
  const scopeSlots = new Map<number, number>();
  const defsByBlock = new Map<number, PropDef[]>();
  for (const defId of activeDefs) {
    const def = defs[defId];
    if (def === undefined) continue;
    const probe = slots.length;
    slots.push(def.kind === "global-cell" ? "optional-reference" : "general");
    probeSlots.set(defId, probe);
    if (needsSiteSlot.has(defId)) {
      const site = slots.length;
      slots.push("reference");
      siteSlots.set(defId, site);
      if (def.kind === "global-cell") {
        const sc = slots.length;
        slots.push("reference");
        scopeSlots.set(defId, sc);
      }
    }
    let list = defsByBlock.get(def.blockId);
    if (list === undefined) {
      list = [];
      defsByBlock.set(def.blockId, list);
    }
    list.push(def);
  }

  const newBlocks: Block[] = [];
  let rewritten = 0;
  for (const blk of fn.blocks) {
    if (blk === undefined) throw "property cse block invariant";
    const blockDefs = defsByBlock.get(blk.id);
    const refreshes = refreshInColdBlock.get(blk.id);
    let blockChanged = blockDefs !== undefined || refreshes !== undefined;
    const instructions: Instruction[] = [];
    for (let idx = 0; idx < blk.instructions.length; idx++) {
      const op = blk.instructions[idx];
      if (op === undefined) continue;
      if (
        op.kind === "property-load" ||
        op.kind === "global-cell" ||
        op.kind === "global-chain"
      ) {
        const prodId = useToDef.get(op.id);
        const probe = prodId === undefined ? undefined : probeSlots.get(prodId);
        if (probe !== undefined) {
          instructions.push({
            kind: "load",
            id: op.id,
            slot: probe,
            start: op.start,
            end: op.end,
            ...(op.inline === undefined ? {} : { inline: op.inline }),
          });
          rewritten++;
          blockChanged = true;
          continue;
        }
      }
      instructions.push(op);
      if (blockDefs !== undefined) {
        for (const def of blockDefs) {
          if (def.opIndex !== idx) continue;
          const probe = probeSlots.get(def.id);
          if (probe === undefined) continue;
          const propOp = def.propOp;
          const globalOp = def.globalOp;
          const chainOp = def.chainOp;
          if (def.kind === "property-load" && propOp !== undefined) {
            instructions.push({
              kind: "store",
              slot: probe,
              value: propOp.id,
              start: propOp.start,
              end: propOp.end,
            });
            const siteSlot = siteSlots.get(def.id);
            if (siteSlot !== undefined) {
              instructions.push({
                kind: "store",
                slot: siteSlot,
                value: propOp.site,
                start: propOp.start,
                end: propOp.end,
              });
            }
          } else if (def.kind === "global-cell" && globalOp !== undefined) {
            instructions.push({
              kind: "store",
              slot: probe,
              value: globalOp.id,
              start: globalOp.start,
              end: globalOp.end,
            });
            const siteSlot = siteSlots.get(def.id);
            const scopeSlot = scopeSlots.get(def.id);
            if (siteSlot !== undefined && scopeSlot !== undefined) {
              instructions.push({
                kind: "store",
                slot: scopeSlot,
                value: globalOp.scope,
                start: globalOp.start,
                end: globalOp.end,
              });
              instructions.push({
                kind: "store",
                slot: siteSlot,
                value: globalOp.cache,
                start: globalOp.start,
                end: globalOp.end,
              });
            }
          } else if (def.kind === "global-chain" && chainOp !== undefined) {
            instructions.push({
              kind: "store",
              slot: probe,
              value: chainOp.id,
              start: chainOp.start,
              end: chainOp.end,
            });
            const siteSlot = siteSlots.get(def.id);
            if (siteSlot !== undefined) {
              instructions.push({
                kind: "store",
                slot: siteSlot,
                value: chainOp.site,
                start: chainOp.start,
                end: chainOp.end,
              });
            }
          }
        }
      }
    }
    if (refreshes !== undefined) {
      for (const defId of refreshes) {
        const def = defs[defId];
        const probe = probeSlots.get(defId);
        const siteSlot = siteSlots.get(defId);
        if (def === undefined || probe === undefined || siteSlot === undefined)
          continue;
        const propTpl = def.propOp;
        const globalTpl = def.globalOp;
        const chainTpl = def.chainOp;
        if (def.kind === "property-load" && propTpl !== undefined) {
          const objVal = nextValue++;
          const siteVal = nextValue++;
          const propVal = nextValue++;
          instructions.push({
            kind: "load",
            id: objVal,
            slot: def.objSlot,
            start: blk.terminator.start,
            end: blk.terminator.end,
          });
          instructions.push({
            kind: "load",
            id: siteVal,
            slot: siteSlot,
            start: blk.terminator.start,
            end: blk.terminator.end,
          });
          const tpl = propTpl;
          instructions.push({
            kind: "property-load",
            id: propVal,
            object: objVal,
            site: siteVal,
            record: tpl.record,
            field: tpl.field,
            count: tpl.count,
            siteRecord: tpl.siteRecord,
            siteField: tpl.siteField,
            inherited: tpl.inherited,
            entries: tpl.entries,
            epochRecord: tpl.epochRecord,
            epochField: tpl.epochField,
            ...(tpl.spillRecord === undefined
              ? {}
              : { spillRecord: tpl.spillRecord }),
            ...(tpl.spillField === undefined
              ? {}
              : { spillField: tpl.spillField }),
            ...(tpl.spillOwnerRecord === undefined
              ? {}
              : { spillOwnerRecord: tpl.spillOwnerRecord }),
            ...(tpl.spillOwnerField === undefined
              ? {}
              : { spillOwnerField: tpl.spillOwnerField }),
            start: blk.terminator.start,
            end: blk.terminator.end,
          });
          instructions.push({
            kind: "store",
            slot: probe,
            value: propVal,
            start: blk.terminator.start,
            end: blk.terminator.end,
          });
        } else if (def.kind === "global-cell" && globalTpl !== undefined) {
          const tpl = globalTpl;
          const cacheVal = nextValue++;
          let scopeVal: number;
          if (tpl.epochBoxRecord !== undefined) {
            instructions.push({
              kind: "load",
              id: cacheVal,
              slot: siteSlot,
              start: blk.terminator.start,
              end: blk.terminator.end,
            });
            scopeVal = cacheVal;
          } else {
            const scopeSlot = scopeSlots.get(defId);
            if (scopeSlot === undefined) continue;
            scopeVal = nextValue++;
            instructions.push({
              kind: "load",
              id: scopeVal,
              slot: scopeSlot,
              start: blk.terminator.start,
              end: blk.terminator.end,
            });
            instructions.push({
              kind: "load",
              id: cacheVal,
              slot: siteSlot,
              start: blk.terminator.start,
              end: blk.terminator.end,
            });
          }
          const cellVal = nextValue++;
          instructions.push(
            buildGlobalCellOp(
              tpl,
              cellVal,
              scopeVal,
              cacheVal,
              blk.terminator.start,
              blk.terminator.end,
            ),
          );
          instructions.push({
            kind: "store",
            slot: probe,
            value: cellVal,
            start: blk.terminator.start,
            end: blk.terminator.end,
          });
        } else if (def.kind === "global-chain" && chainTpl !== undefined) {
          const siteVal = nextValue++;
          const chainVal = nextValue++;
          instructions.push({
            kind: "load",
            id: siteVal,
            slot: siteSlot,
            start: blk.terminator.start,
            end: blk.terminator.end,
          });
          instructions.push(
            buildGlobalChainOp(
              chainTpl,
              chainVal,
              siteVal,
              blk.terminator.start,
              blk.terminator.end,
            ),
          );
          instructions.push({
            kind: "store",
            slot: probe,
            value: chainVal,
            start: blk.terminator.start,
            end: blk.terminator.end,
          });
        }
      }
    }
    newBlocks.push(blockChanged ? { ...blk, instructions } : blk);
  }
  if (rewritten === 0) return { fn, visited, rewritten: 0 };
  const candidate: FunctionIR = { ...fn, slots, blocks: newBlocks };
  const verified = repairUnprovenRecordReads(
    candidate,
    module,
    slots,
    nextValue,
  );
  if (verified === undefined) return { fn, visited, rewritten: 0 };
  const first = fn.blocks[fn.entry];
  remarks?.({
    pass: "forward-dominating-properties",
    outcome: "applied",
    function: fn.name,
    start: first?.terminator.start ?? 0,
    end: first?.terminator.end ?? 0,
    message: String(rewritten) + " redundant property/global loads forwarded",
  });
  return { fn: verified, visited, rewritten };
}

/** Restore any `record-read` whose unique-predecessor proof chain was severed
 * by hoisting or forwarding (e.g. replacing a `global-cell` with a slot load
 * across a join) back to a checked `record` terminator. Codegen's join-crossing
 * `dataflowRecordGuards` still eliminates the guard across joins and loops. */
function repairUnprovenRecordReads(
  resultFn: FunctionIR,
  module: ModuleIR,
  slots: ScalarType[],
  nextValueStart: number,
): FunctionIR | undefined {
  let hasRecordRead = false;
  for (const block of resultFn.blocks) {
    if (block === undefined) continue;
    for (const op of block.instructions) {
      if (op !== undefined && op.kind === "record-read") {
        hasRecordRead = true;
        break;
      }
    }
    if (hasRecordRead) break;
  }
  if (!hasRecordRead) return resultFn;
  const stable = stableDescriptors(module);
  const proofs = provenRecordReads(resultFn, verifierRecordWork, stable);
  if (proofs === undefined) return undefined;
  let needsRepair = false;
  for (const block of resultFn.blocks) {
    if (block === undefined) continue;
    for (const op of block.instructions) {
      if (
        op !== undefined &&
        op.kind === "record-read" &&
        proofs[op.id] !== 1
      ) {
        needsRepair = true;
        break;
      }
    }
    if (needsRepair) break;
  }
  if (!needsRepair) return resultFn;
  function opResultType(
    op: Instruction,
    defined: Map<number, ScalarType>,
  ): ScalarType | undefined {
    switch (op.kind) {
      case "load":
        return slots[op.slot];
      case "constant":
        return typeof op.value === "number" ? "number" : "boolean";
      case "string-literal":
      case "string-concat":
      case "string-slice":
      case "string-value":
      case "string-from-code-units":
      case "string-allocate":
      case "number-string-cached":
        return "string";
      case "string-none":
      case "string-wrap":
        return "optional-string";
      case "reference-none":
      case "reference-wrap":
      case "global-cell":
      case "script-entry":
      case "element-storage":
      case "shape-match":
      case "function-environment":
      case "string-split-cached":
        return "optional-reference";
      case "reference-value":
        return op.type ?? "reference";
      case "record-new":
      case "function-new":
      case "error-new":
      case "closure-environment":
      case "reference-vector-new":
      case "array-new":
      case "array-subarray":
      case "array-buffer":
        return "reference";
      case "general-wrap":
      case "general-none":
      case "general-null":
      case "property-load":
      case "global-chain":
      case "element-load":
      case "general-element-load":
      case "general-slot-load":
        return "general";
      case "general-value":
        return op.type;
      case "record-read":
      case "record-slot-read":
        return module.records?.[op.record]?.fields[op.field]?.type;
      case "shape-match":
        return "optional-reference";
      case "shape-dispatch":
        return "number";
      case "record-has":
      case "general-is":
      case "general-record-is":
      case "error-is":
      case "property-store":
      case "element-store":
      case "general-element-store":
      case "general-slot-store":
      case "string-two-byte":
        return "boolean";
      case "unary":
        return op.operator === "!" ? "boolean" : "number";
      case "binary":
        return op.operator === "===" ||
          op.operator === "!==" ||
          op.operator === "<" ||
          op.operator === "<=" ||
          op.operator === ">" ||
          op.operator === ">="
          ? "boolean"
          : "number";
      case "element-length":
      case "element-count":
      case "string-length":
      case "string-code-unit":
      case "string-flat":
      case "string-index-cached":
      case "string-hash":
      case "gc-epoch":
      case "reference-hash":
      case "array-length":
      case "reference-vector-length":
        return "number";
      case "call":
      case "call-indirect": {
        const ret = module.functions[op.target]?.returnType;
        return ret === undefined || ret === "void" ? undefined : ret;
      }
      default: {
        const id = instructionResult(op);
        return id === undefined ? undefined : defined.get(id);
      }
    }
  }
  let nextValue = nextValueStart;
  const repaired: Block[] = resultFn.blocks.slice();
  const extra: Block[] = [];
  let nextRepairedBlock = repaired.length;
  for (let bi = 0; bi < resultFn.blocks.length; bi++) {
    const block = resultFn.blocks[bi];
    if (block === undefined) continue;
    const badIndices: number[] = [];
    for (let ii = 0; ii < block.instructions.length; ii++) {
      const op = block.instructions[ii];
      if (op !== undefined && op.kind === "record-read" && proofs[op.id] !== 1)
        badIndices.push(ii);
    }
    if (badIndices.length === 0) continue;
    let segId = block.id;
    let remaining = block.instructions.slice();
    let carriedTerm = block.terminator;
    const exc = block.exception;
    let cutOffset = 0;
    for (let k = 0; k < badIndices.length; k++) {
      const origIdx = badIndices[k];
      if (origIdx === undefined) continue;
      const localCut = origIdx - cutOffset;
      const badOp = remaining[localCut];
      if (badOp === undefined || badOp.kind !== "record-read") continue;
      const rec = module.records?.[badOp.record];
      const field = rec?.fields[badOp.field];
      if (field === undefined) return undefined;
      const prefix = remaining.slice(0, localCut);
      let suffix = remaining.slice(localCut + 1);
      cutOffset = origIdx + 1;

      const definedTypes = new Map<number, ScalarType>();
      for (const pOp of prefix) {
        if (pOp === undefined) continue;
        const id = instructionResult(pOp);
        if (id !== undefined) {
          const t = opResultType(pOp, definedTypes);
          if (t !== undefined) definedTypes.set(id, t);
        }
      }
      const usedAfter = new Set<number>();
      for (const sOp of suffix) {
        if (sOp !== undefined)
          visitInstructionOperands(sOp, (id) => {
            if (definedTypes.has(id)) usedAfter.add(id);
          });
      }
      visitTerminatorOperands(carriedTerm, (id) => {
        if (definedTypes.has(id)) usedAfter.add(id);
      });
      const reloadMap = new Map<number, number>();
      const reloadOps: Instruction[] = [];
      for (const id of usedAfter) {
        const type = definedTypes.get(id);
        if (type === undefined) return undefined;
        const spillSlot = slots.length;
        slots.push(type);
        prefix.push({
          kind: "store",
          slot: spillSlot,
          value: id,
          start: 0,
          end: 0,
        });
        const reloaded = nextValue++;
        reloadOps.push({
          kind: "load",
          id: reloaded,
          slot: spillSlot,
          start: 0,
          end: 0,
        });
        reloadMap.set(id, reloaded);
      }
      const resSlot = slots.length;
      slots.push(field.type);
      const loadRes: Instruction = {
        kind: "load",
        id: badOp.id,
        slot: resSlot,
        start: badOp.start,
        end: badOp.end,
      };
      if (reloadMap.size > 0) {
        let maxOld = 0;
        for (const [id, _v] of reloadMap) if (id > maxOld) maxOld = id;
        const subs = new Uint32Array(maxOld + 1);
        for (const [oldId, newId] of reloadMap) subs[oldId] = newId + 1;
        const nextSuffix: Instruction[] = [loadRes];
        for (const rOp of reloadOps) nextSuffix.push(rOp);
        for (const sOp of suffix) {
          if (sOp === undefined) continue;
          nextSuffix.push(substituteInstructionValues(sOp, subs));
        }
        suffix = nextSuffix;
        carriedTerm = substituteTerminatorValues(carriedTerm, subs);
        for (let m = k + 1; m < badIndices.length; m++) {
          const nextBad = badIndices[m];
          if (nextBad !== undefined)
            badIndices[m] = nextBad + reloadOps.length + 1;
        }
      } else {
        const nextSuffix: Instruction[] = [loadRes];
        for (const sOp of suffix) {
          if (sOp !== undefined) nextSuffix.push(sOp);
        }
        suffix = nextSuffix;
        for (let m = k + 1; m < badIndices.length; m++) {
          const nextBad = badIndices[m];
          if (nextBad !== undefined) badIndices[m] = nextBad + 1;
        }
      }
      const trapId = nextRepairedBlock++;
      const nextSegId = nextRepairedBlock++;
      const segTerm: Block["terminator"] = {
        kind: "record",
        operation: "read",
        object: badOp.object,
        record: badOp.record,
        field: badOp.field,
        slot: resSlot,
        consequent: nextSegId,
        alternate: trapId,
        start: badOp.start,
        end: badOp.end,
      };
      const segBlock: Block =
        exc !== undefined
          ? {
              id: segId,
              instructions: prefix,
              terminator: segTerm,
              exception: exc,
            }
          : { id: segId, instructions: prefix, terminator: segTerm };
      if (segId < repaired.length) repaired[segId] = segBlock;
      else extra.push(segBlock);
      extra.push({
        id: trapId,
        instructions: [],
        terminator: { kind: "trap", start: badOp.start, end: badOp.end },
      });
      segId = nextSegId;
      remaining = suffix;
    }
    extra.push(
      exc !== undefined
        ? {
            id: segId,
            instructions: remaining,
            terminator: carriedTerm,
            exception: exc,
          }
        : { id: segId, instructions: remaining, terminator: carriedTerm },
    );
  }
  extra.sort((a, b) => a.id - b.id);
  for (const b of extra) {
    if (b !== undefined) repaired.push(b);
  }
  const updated: FunctionIR = { ...resultFn, slots, blocks: repaired };
  const recheck = provenRecordReads(updated, verifierRecordWork, stable);
  if (recheck === undefined) return undefined;
  for (const block of updated.blocks) {
    if (block === undefined) continue;
    for (const op of block.instructions) {
      if (op !== undefined && op.kind === "record-read" && recheck[op.id] !== 1)
        return undefined;
    }
  }
  return updated;
}

export interface EpochCheckDeduplication {
  readonly fn: FunctionIR;
  readonly visited: number;
  readonly rewritten: number;
}

/** Cap hoisted epoch-check groups per function to keep register pressure small. */
const maxEpochGroupsPerFunction = 8;
const maxOriginChainDepth = 8;

type RefOrigin =
  | { readonly kind: "closure-env" }
  | {
      readonly kind: "record-read";
      readonly object: RefOrigin;
      readonly record: number;
      readonly field: number;
      readonly fieldType: "reference" | "optional-reference";
    };

function originKey(expr: RefOrigin): string {
  if (expr.kind === "closure-env") return "ce";
  return (
    originKey(expr.object) +
    ".r" +
    String(expr.record) +
    "f" +
    String(expr.field)
  );
}

interface NumberReadInfo {
  readonly object: RefOrigin;
  readonly objectKey: string;
  readonly record: number;
  readonly field: number;
}

interface EpochCheckUse {
  readonly blockId: number;
  readonly opIndex: number;
  readonly opId: number;
  readonly negated: boolean;
  readonly start: number;
  readonly end: number;
  readonly inline?: number | undefined;
}

interface EpochCheckGroup {
  readonly key: string;
  readonly objA: RefOrigin;
  readonly recA: number;
  readonly fieldA: number;
  readonly refField: number;
  readonly refFieldType: "reference" | "optional-reference";
  readonly recB: number;
  readonly fieldB: number;
  readonly uses: EpochCheckUse[];
}

interface SpillPlan {
  readonly liveIds: readonly number[];
  readonly types: readonly ScalarType[];
}

function buildCfg(fn: FunctionIR): {
  readonly rpo: readonly number[];
  readonly rpoIndex: Int32Array;
  readonly preds: readonly (readonly number[])[];
  readonly idom: Int32Array;
} {
  const n = fn.blocks.length;
  const seen = new Uint8Array(n);
  const post: number[] = [];
  const stackB: number[] = [fn.entry];
  const stackI: number[] = [0];
  seen[fn.entry] = 1;
  while (stackB.length > 0) {
    const top = stackB.length - 1;
    const bid = stackB[top];
    const ni = stackI[top];
    if (bid === undefined || ni === undefined) break;
    const blk = fn.blocks[bid];
    if (blk === undefined) {
      stackB.pop();
      stackI.pop();
      continue;
    }
    const succs = blockSuccessors(blk);
    const handler = blk.exception?.target;
    const total = succs.length + (handler !== undefined ? 1 : 0);
    if (ni < total) {
      stackI[top] = ni + 1;
      const next = ni < succs.length ? succs[ni] : handler;
      if (next !== undefined && next >= 0 && next < n && seen[next] === 0) {
        seen[next] = 1;
        stackB.push(next);
        stackI.push(0);
      }
    } else {
      stackB.pop();
      stackI.pop();
      post.push(bid);
    }
  }
  const rpo: number[] = [];
  const rpoIndex = new Int32Array(n);
  for (let i = 0; i < n; i++) rpoIndex[i] = -1;
  for (let i = post.length - 1; i >= 0; i--) {
    const bid = post[i];
    if (bid !== undefined) {
      rpoIndex[bid] = rpo.length;
      rpo.push(bid);
    }
  }
  const preds: number[][] = [];
  for (let i = 0; i < n; i++) preds.push([]);
  for (const bid of rpo) {
    const blk = fn.blocks[bid];
    if (blk === undefined) continue;
    for (const s of blockSuccessors(blk)) {
      if (s !== undefined && (rpoIndex[s] ?? -1) >= 0) {
        const list = preds[s];
        if (list !== undefined && list.indexOf(bid) < 0) list.push(bid);
      }
    }
    const handler = blk.exception?.target;
    if (handler !== undefined && (rpoIndex[handler] ?? -1) >= 0) {
      const list = preds[handler];
      if (list !== undefined && list.indexOf(bid) < 0) list.push(bid);
    }
  }
  const idom = new Int32Array(n);
  for (let i = 0; i < n; i++) idom[i] = -1;
  idom[fn.entry] = fn.entry;
  function intersect(a: number, b: number): number {
    let f1 = a;
    let f2 = b;
    while (f1 !== f2) {
      while ((rpoIndex[f1] ?? -1) > (rpoIndex[f2] ?? -1)) f1 = idom[f1] ?? -1;
      while ((rpoIndex[f2] ?? -1) > (rpoIndex[f1] ?? -1)) f2 = idom[f2] ?? -1;
    }
    return f1;
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 1; i < rpo.length; i++) {
      const bid = rpo[i];
      if (bid === undefined) continue;
      const ps = preds[bid];
      if (ps === undefined) continue;
      let next = -1;
      for (const p of ps) {
        if (p !== undefined && (idom[p] ?? -1) >= 0)
          next = next < 0 ? p : intersect(p, next);
      }
      if (next >= 0 && idom[bid] !== next) {
        idom[bid] = next;
        changed = true;
      }
    }
  }
  return { rpo, rpoIndex, preds, idom };
}

function dominates(
  idom: Int32Array,
  entry: number,
  a: number,
  b: number,
): boolean {
  if (a === b) return true;
  let cur = b;
  while (cur !== entry && cur >= 0) {
    const next = idom[cur] ?? -1;
    if (next === a) return true;
    if (next === cur) break;
    cur = next;
  }
  return a === entry;
}

function lowestCommonDominator(
  idom: Int32Array,
  rpoIndex: Int32Array,
  a: number,
  b: number,
): number {
  let f1 = a;
  let f2 = b;
  while (f1 !== f2) {
    while ((rpoIndex[f1] ?? -1) > (rpoIndex[f2] ?? -1)) f1 = idom[f1] ?? -1;
    while ((rpoIndex[f2] ?? -1) > (rpoIndex[f1] ?? -1)) f2 = idom[f2] ?? -1;
    if (f1 < 0 || f2 < 0) return -1;
  }
  return f1;
}

function inferInstructionType(
  op: Instruction,
  fn: FunctionIR,
  module: ModuleIR,
): ScalarType | undefined {
  switch (op.kind) {
    case "load":
      return fn.slots[op.slot];
    case "constant":
      return typeof op.value === "number" ? "number" : "boolean";
    case "undefined":
      return "optional-number";
    case "boolean-none":
    case "boolean-wrap":
      return "optional-boolean";
    case "boolean-value":
    case "boolean-present":
    case "optional-present":
    case "string-present":
    case "string-two-byte":
    case "general-is":
    case "general-equal":
    case "general-record-is":
    case "property-store":
    case "element-store":
    case "general-element-store":
    case "general-slot-store":
    case "record-has":
      return "boolean";
    case "optional-wrap":
      return "optional-number";
    case "optional-value":
    case "optional-value-or":
    case "array-length":
    case "string-length":
    case "element-count":
    case "shape-dispatch":
    case "word64-to-number":
    case "word64-part":
      return "number";
    case "unary":
      return op.operator === "!" ||
        op.operator === "truthy" ||
        op.operator === "is-integer"
        ? "boolean"
        : "number";
    case "binary":
      return op.operator === "===" ||
        op.operator === "!==" ||
        op.operator === "<" ||
        op.operator === "<=" ||
        op.operator === ">" ||
        op.operator === ">="
        ? "boolean"
        : "number";
    case "reference-none":
    case "reference-wrap":
    case "function-environment":
    case "global-cell":
    case "element-storage":
      return "optional-reference";
    case "reference-value":
      return op.type ?? "reference";
    case "closure-environment":
    case "record-new":
    case "function-new":
    case "error-new":
      return "reference";
    case "string-none":
    case "string-wrap":
      return "optional-string";
    case "string-literal":
    case "string-concat":
    case "string-slice":
    case "string-value":
      return "string";
    case "general-none":
    case "general-null":
    case "general-wrap":
    case "property-load":
    case "global-chain":
    case "element-load":
    case "element-length":
    case "general-element-load":
    case "general-slot-load":
      return "general";
    case "general-value":
      return op.type;
    case "record-read":
      return module.records?.[op.record]?.fields[op.field]?.type;
    case "record-slot-read":
      return module.records?.[op.record]?.fields[op.field]?.type;
    case "word64-constant":
    case "word64-from-number":
    case "word64-binary":
    case "word64-unary":
    case "word64-from-parts":
      return "word64";
    case "call": {
      const rt = module.functions[op.target]?.returnType;
      return rt === "void" ? undefined : rt;
    }
    default:
      return undefined;
  }
}

/**
 * Hoist and deduplicate repeated epoch-equality checks of the form
 * `objA.(recA, fieldA) === objA.(recA, refField).(recB, fieldB)` (or `!==`)
 * where `objA` is rooted at `closure-environment` via immutable fields and
 * `refField` is an immutable reference field (e.g.
 * `$gce0.constEpoch === $gce0.constEpochRef.propertyEpochTick`).
 *
 * The comparison is evaluated into a dedicated `boolean` slot once at a
 * dominating preheader / lowest common dominator and refreshed only after
 * operations that may mutate `(recA, fieldA)` or `(recB, fieldB)` (direct
 * writes to those fields, indirect/host/callback calls, or direct calls that
 * transitively write those fields). Hot fast-path operations (`property-load`,
 * `property-store`, `element-*`, `global-cell`, `global-chain`,
 * `shape-dispatch`, arithmetic, allocations) never write epoch boxes and
 * therefore never trigger a refresh.
 */
export function deduplicateEpochChecks(
  fn: FunctionIR,
  module: ModuleIR,
  budget: number,
  sites: ModulePropertySites,
  remarks?: RemarkSink,
  requireScript: boolean = true,
): EpochCheckDeduplication | undefined {
  if (!Number.isSafeInteger(budget) || budget < 0) return undefined;
  if (
    fn.import === true ||
    fn.blocks.length === 0 ||
    (requireScript && !hasScriptOperations(fn))
  )
    return { fn, visited: 0, rewritten: 0 };

  let visited = 0;
  let nextValue = 0;
  let hasBinaryEq = false;
  let hasRecordRead = false;
  for (let i = 0; i < fn.blocks.length; i++) {
    const block = fn.blocks[i];
    if (block === undefined || block.id !== i)
      return { fn, visited, rewritten: 0 };
    for (const op of block.instructions) {
      if (op === undefined) throw "epoch check instruction invariant";
      if (++visited > budget) return undefined;
      const id = instructionResult(op);
      if (id !== undefined && id >= nextValue) nextValue = id + 1;
      if (
        op.kind === "binary" &&
        (op.operator === "===" || op.operator === "!==")
      )
        hasBinaryEq = true;
      else if (op.kind === "record-read") hasRecordRead = true;
    }
  }
  if (!hasBinaryEq) return { fn, visited, rewritten: 0 };

  const cfg = buildCfg(fn);
  const { rpo, rpoIndex, preds, idom } = cfg;

  // Forward must-dataflow of:
  //  - immutable reference slot origins rooted at `closure-environment`
  //  - live `number` record-read results held in slots (cleared on calls or
  //    matching field writes, intersected across joins), so epoch reads split
  //    across multiple `record` terminator blocks resolve cleanly at `===`/`!==`.
  const outSlotOrigin = new Map<number, Map<number, RefOrigin>>();
  const blockInOrigin = new Map<number, Map<number, RefOrigin>>();
  const outSlotNumRead = new Map<number, Map<number, NumberReadInfo>>();
  const blockInNumRead = new Map<number, Map<number, NumberReadInfo>>();
  const mutated = sites.mutatedRecordFields;

  function cloneOriginMap(
    src: ReadonlyMap<number, RefOrigin>,
  ): Map<number, RefOrigin> {
    const out = new Map<number, RefOrigin>();
    for (const [k, v] of src) out.set(k, v);
    return out;
  }

  function originMapsEqual(
    a: ReadonlyMap<number, RefOrigin> | undefined,
    b: ReadonlyMap<number, RefOrigin>,
  ): boolean {
    if (a === undefined || a.size !== b.size) return false;
    for (const [k, v] of a) {
      const bv = b.get(k);
      if (bv === undefined || originKey(v) !== originKey(bv)) return false;
    }
    return true;
  }

  function numReadKey(nr: NumberReadInfo): string {
    return nr.objectKey + "|r" + String(nr.record) + "f" + String(nr.field);
  }

  function cloneNumReadMap(
    src: ReadonlyMap<number, NumberReadInfo>,
  ): Map<number, NumberReadInfo> {
    const out = new Map<number, NumberReadInfo>();
    for (const [k, v] of src) out.set(k, v);
    return out;
  }

  function numReadMapsEqual(
    a: ReadonlyMap<number, NumberReadInfo> | undefined,
    b: ReadonlyMap<number, NumberReadInfo>,
  ): boolean {
    if (a === undefined || a.size !== b.size) return false;
    for (const [k, v] of a) {
      const bv = b.get(k);
      if (bv === undefined || numReadKey(v) !== numReadKey(bv)) return false;
    }
    return true;
  }

  // Per-(callee, record:field) memoized transitive mutation check used by both
  // the `slotNumRead` dataflow and invalidation analysis.
  const fieldCallState = new Map<string, number>();
  function calleeMutatesField(
    targetId: number,
    rec: number,
    field: number,
  ): boolean {
    const key = String(targetId) + "|" + String(rec) + ":" + String(field);
    const cached = fieldCallState.get(key);
    if (cached === 1) return false;
    if (cached === 2) return true;
    if (cached === 0) return false;
    const target = module.functions[targetId];
    if (target === undefined || target.import === true) {
      fieldCallState.set(key, 2);
      return true;
    }
    fieldCallState.set(key, 0);
    const subCalls: number[] = [];
    for (const blk of target.blocks) {
      if (blk === undefined) continue;
      if (++visited > budget) {
        fieldCallState.set(key, 2);
        return true;
      }
      const term = blk.terminator;
      if (
        (term.kind === "record" || term.kind === "record-cell") &&
        term.operation !== "read" &&
        term.record === rec &&
        term.field === field
      ) {
        fieldCallState.set(key, 2);
        return true;
      }
      for (const op of blk.instructions) {
        if (op === undefined) continue;
        if (
          op.kind === "call-indirect" ||
          op.kind === "host-call" ||
          (op.kind === "c-call" && op.call.mayCallback === true) ||
          (op.kind === "record-slot-write" &&
            op.record === rec &&
            op.field === field)
        ) {
          fieldCallState.set(key, 2);
          return true;
        }
        if (op.kind === "call") subCalls.push(op.target);
      }
    }
    for (const sub of subCalls) {
      if (sub !== undefined && calleeMutatesField(sub, rec, field)) {
        fieldCallState.set(key, 2);
        return true;
      }
    }
    fieldCallState.set(key, 1);
    return false;
  }

  function invalidateNumReadsForOp(
    curNum: Map<number, NumberReadInfo>,
    op: Instruction,
  ): void {
    if (curNum.size === 0) return;
    if (op.kind === "call") {
      for (const [s, nr] of curNum) {
        if (calleeMutatesField(op.target, nr.record, nr.field))
          curNum.delete(s);
      }
    } else if (op.kind === "record-slot-write") {
      for (const [s, nr] of curNum) {
        if (nr.record === op.record && nr.field === op.field) curNum.delete(s);
      }
    } else if (
      op.kind === "call-indirect" ||
      op.kind === "host-call" ||
      (op.kind === "c-call" && op.call.mayCallback === true)
    ) {
      for (const [s, nr] of curNum) {
        if (mutated.has(String(nr.record) + ":" + String(nr.field)))
          curNum.delete(s);
      }
    }
  }

  for (let round = 0; round < 6; round++) {
    let anyChanged = false;
    for (const bid of rpo) {
      const blk = fn.blocks[bid];
      if (blk === undefined) continue;
      if (++visited > budget) return undefined;
      const cur = new Map<number, RefOrigin>();
      const curNum = new Map<number, NumberReadInfo>();
      const ps = preds[bid];
      if (bid !== fn.entry && ps !== undefined && ps.length > 0) {
        const ready: number[] = [];
        for (const p of ps)
          if (p !== undefined && outSlotOrigin.has(p)) ready.push(p);
        const first = ready[0];
        if (first !== undefined) {
          const fMap = outSlotOrigin.get(first);
          if (fMap !== undefined) {
            for (const [slot, orig] of fMap) {
              const key = originKey(orig);
              let ok = true;
              for (let j = 1; j < ready.length; j++) {
                const p = ready[j];
                const pOrig =
                  p === undefined ? undefined : outSlotOrigin.get(p)?.get(slot);
                if (pOrig === undefined || originKey(pOrig) !== key) {
                  ok = false;
                  break;
                }
              }
              if (ok) cur.set(slot, orig);
            }
          }
          const fNumMap = outSlotNumRead.get(first);
          if (fNumMap !== undefined) {
            for (const [slot, nr] of fNumMap) {
              const key = numReadKey(nr);
              let ok = true;
              for (let j = 1; j < ready.length; j++) {
                const p = ready[j];
                const pNr =
                  p === undefined
                    ? undefined
                    : outSlotNumRead.get(p)?.get(slot);
                if (pNr === undefined || numReadKey(pNr) !== key) {
                  ok = false;
                  break;
                }
              }
              if (ok) curNum.set(slot, nr);
            }
          }
        }
      }
      blockInOrigin.set(bid, cloneOriginMap(cur));
      blockInNumRead.set(bid, cloneNumReadMap(curNum));
      const valOrig = new Map<number, RefOrigin>();
      const valNum = new Map<number, NumberReadInfo>();
      for (const op of blk.instructions) {
        if (op === undefined) continue;
        if (op.kind === "closure-environment") {
          valOrig.set(op.id, { kind: "closure-env" });
        } else if (op.kind === "load") {
          const o = cur.get(op.slot);
          if (o !== undefined) valOrig.set(op.id, o);
          const nr = curNum.get(op.slot);
          if (nr !== undefined) valNum.set(op.id, nr);
        } else if (
          op.kind === "reference-value" ||
          op.kind === "reference-wrap"
        ) {
          const o = valOrig.get(op.value);
          if (o !== undefined) valOrig.set(op.id, o);
        } else if (op.kind === "record-read") {
          const o = valOrig.get(op.object);
          const fk = String(op.record) + ":" + String(op.field);
          const ft = module.records?.[op.record]?.fields[op.field]?.type;
          if (o !== undefined) {
            if (
              !mutated.has(fk) &&
              (ft === "reference" || ft === "optional-reference")
            ) {
              valOrig.set(op.id, {
                kind: "record-read",
                object: o,
                record: op.record,
                field: op.field,
                fieldType: ft,
              });
            } else if (ft === "number") {
              valNum.set(op.id, {
                object: o,
                objectKey: originKey(o),
                record: op.record,
                field: op.field,
              });
            }
          }
        } else if (op.kind === "store") {
          const o = valOrig.get(op.value);
          if (o !== undefined) cur.set(op.slot, o);
          else cur.delete(op.slot);
          const nr = valNum.get(op.value);
          if (nr !== undefined) curNum.set(op.slot, nr);
          else curNum.delete(op.slot);
        } else if (
          op.kind === "call" ||
          op.kind === "call-indirect" ||
          op.kind === "host-call" ||
          (op.kind === "c-call" && op.call.mayCallback === true) ||
          op.kind === "record-slot-write"
        ) {
          invalidateNumReadsForOp(curNum, op);
        }
      }
      const term = blk.terminator;
      if (term.kind === "record" && term.operation === "read") {
        const o = valOrig.get(term.object);
        const fk = String(term.record) + ":" + String(term.field);
        const ft = module.records?.[term.record]?.fields[term.field]?.type;
        if (o !== undefined) {
          if (
            !mutated.has(fk) &&
            (ft === "reference" || ft === "optional-reference")
          ) {
            cur.set(term.slot, {
              kind: "record-read",
              object: o,
              record: term.record,
              field: term.field,
              fieldType: ft,
            });
            curNum.delete(term.slot);
          } else if (ft === "number") {
            cur.delete(term.slot);
            curNum.set(term.slot, {
              object: o,
              objectKey: originKey(o),
              record: term.record,
              field: term.field,
            });
          } else {
            cur.delete(term.slot);
            curNum.delete(term.slot);
          }
        } else {
          cur.delete(term.slot);
          curNum.delete(term.slot);
        }
      } else if (
        (term.kind === "record" ||
          term.kind === "record-cell" ||
          term.kind === "cell") &&
        term.operation !== "write"
      ) {
        cur.delete(term.slot);
        curNum.delete(term.slot);
      } else if (
        (term.kind === "record" || term.kind === "record-cell") &&
        term.operation === "write"
      ) {
        for (const [s, nr] of curNum) {
          if (nr.record === term.record && nr.field === term.field)
            curNum.delete(s);
        }
      }
      if (!originMapsEqual(outSlotOrigin.get(bid), cur)) {
        outSlotOrigin.set(bid, cur);
        anyChanged = true;
      }
      if (!numReadMapsEqual(outSlotNumRead.get(bid), curNum)) {
        outSlotNumRead.set(bid, curNum);
        anyChanged = true;
      }
    }
    if (!anyChanged) break;
  }

  function originDepth(expr: RefOrigin): number {
    let depth = 0;
    let cur: RefOrigin = expr;
    while (cur.kind === "record-read") {
      depth++;
      cur = cur.object;
    }
    return depth;
  }

  function matchEpochPair(
    left: NumberReadInfo,
    right: NumberReadInfo,
  ):
    | {
        readonly objA: RefOrigin;
        readonly recA: number;
        readonly fieldA: number;
        readonly refField: number;
        readonly refFieldType: "reference" | "optional-reference";
        readonly recB: number;
        readonly fieldB: number;
      }
    | undefined {
    // Match `objA.(recA, fieldA)` vs `objA.(recA, refField).(recB, fieldB)` in either order.
    const rightObj = right.object;
    if (
      rightObj.kind === "record-read" &&
      rightObj.record === left.record &&
      originKey(rightObj.object) === left.objectKey &&
      originDepth(left.object) <= maxOriginChainDepth
    ) {
      return {
        objA: left.object,
        recA: left.record,
        fieldA: left.field,
        refField: rightObj.field,
        refFieldType: rightObj.fieldType,
        recB: right.record,
        fieldB: right.field,
      };
    }
    const leftObj = left.object;
    if (
      leftObj.kind === "record-read" &&
      leftObj.record === right.record &&
      originKey(leftObj.object) === right.objectKey &&
      originDepth(right.object) <= maxOriginChainDepth
    ) {
      return {
        objA: right.object,
        recA: right.record,
        fieldA: right.field,
        refField: leftObj.field,
        refFieldType: leftObj.fieldType,
        recB: left.record,
        fieldB: left.field,
      };
    }
    return undefined;
  }

  // Scan RPO blocks for matching epoch-equality comparisons.
  const groups = new Map<string, EpochCheckGroup>();
  for (const bid of rpo) {
    const blk = fn.blocks[bid];
    if (blk === undefined) continue;
    const slotOrig = cloneOriginMap(
      blockInOrigin.get(bid) ?? new Map<number, RefOrigin>(),
    );
    const valOrig = new Map<number, RefOrigin>();
    const valNumRead = new Map<number, NumberReadInfo>();
    const slotNumRead = cloneNumReadMap(
      blockInNumRead.get(bid) ?? new Map<number, NumberReadInfo>(),
    );
    for (let i = 0; i < blk.instructions.length; i++) {
      const op = blk.instructions[i];
      if (op === undefined) continue;
      if (++visited > budget) return undefined;
      if (op.kind === "closure-environment") {
        valOrig.set(op.id, { kind: "closure-env" });
      } else if (op.kind === "load") {
        const o = slotOrig.get(op.slot);
        if (o !== undefined) valOrig.set(op.id, o);
        const nr = slotNumRead.get(op.slot);
        if (nr !== undefined) valNumRead.set(op.id, nr);
      } else if (
        op.kind === "reference-value" ||
        op.kind === "reference-wrap"
      ) {
        const o = valOrig.get(op.value);
        if (o !== undefined) valOrig.set(op.id, o);
      } else if (op.kind === "record-read") {
        const o = valOrig.get(op.object);
        const ft = module.records?.[op.record]?.fields[op.field]?.type;
        if (o !== undefined) {
          const fk = String(op.record) + ":" + String(op.field);
          if (
            !mutated.has(fk) &&
            (ft === "reference" || ft === "optional-reference")
          ) {
            valOrig.set(op.id, {
              kind: "record-read",
              object: o,
              record: op.record,
              field: op.field,
              fieldType: ft,
            });
          } else if (ft === "number") {
            valNumRead.set(op.id, {
              object: o,
              objectKey: originKey(o),
              record: op.record,
              field: op.field,
            });
          }
        }
      } else if (op.kind === "store") {
        const o = valOrig.get(op.value);
        if (o !== undefined) slotOrig.set(op.slot, o);
        else slotOrig.delete(op.slot);
        const nr = valNumRead.get(op.value);
        if (nr !== undefined) slotNumRead.set(op.slot, nr);
        else slotNumRead.delete(op.slot);
      } else if (
        op.kind === "call" ||
        op.kind === "call-indirect" ||
        op.kind === "host-call" ||
        (op.kind === "c-call" && op.call.mayCallback === true) ||
        op.kind === "record-slot-write"
      ) {
        invalidateNumReadsForOp(slotNumRead, op);
      } else if (
        op.kind === "binary" &&
        (op.operator === "===" || op.operator === "!==")
      ) {
        const left = valNumRead.get(op.left);
        const right = valNumRead.get(op.right);
        if (left !== undefined && right !== undefined) {
          const matched = matchEpochPair(left, right);
          if (matched !== undefined) {
            const key =
              originKey(matched.objA) +
              "|r" +
              String(matched.recA) +
              "f" +
              String(matched.fieldA) +
              "|ref" +
              String(matched.refField) +
              "|r" +
              String(matched.recB) +
              "f" +
              String(matched.fieldB);
            let group = groups.get(key);
            if (group === undefined) {
              group = {
                key,
                objA: matched.objA,
                recA: matched.recA,
                fieldA: matched.fieldA,
                refField: matched.refField,
                refFieldType: matched.refFieldType,
                recB: matched.recB,
                fieldB: matched.fieldB,
                uses: [],
              };
              groups.set(key, group);
            }
            group.uses.push({
              blockId: bid,
              opIndex: i,
              opId: op.id,
              negated: op.operator === "!==",
              start: op.start,
              end: op.end,
              inline: op.inline,
            });
          }
        }
      }
    }
  }
  if (groups.size === 0) return { fn, visited, rewritten: 0 };

  const forest = naturalLoops(fn, Math.max(1, budget - visited));
  if (forest === undefined) return undefined;
  visited += forest.visited;

  const loopBlocks = new Set<number>();
  for (const loop of forest.loops) {
    if (loop === undefined) continue;
    for (const bid of loop.body) loopBlocks.add(bid);
  }

  const eligible: EpochCheckGroup[] = [];
  for (const [, group] of groups) {
    const inLoop = group.uses.some((u) => loopBlocks.has(u.blockId));
    if (group.uses.length >= 2 || inLoop) {
      eligible.push(group);
      if (eligible.length >= maxEpochGroupsPerFunction) break;
    }
  }
  if (eligible.length === 0) return { fn, visited, rewritten: 0 };

  // Find a valid unique `jump` preheader for a loop (strictly dominating the loop).
  function loopPreheader(loop: NaturalLoop): number | undefined {
    if (loop.body.has(fn.entry)) return undefined;
    for (const bid of loop.body) {
      if (bid === loop.header) continue;
      for (const p of preds[bid] ?? []) {
        if (p !== undefined && !loop.body.has(p)) return undefined;
      }
    }
    const outside: number[] = [];
    for (const p of preds[loop.header] ?? []) {
      if (p !== undefined && !loop.body.has(p)) outside.push(p);
    }
    if (outside.length !== 1) return undefined;
    const preId = outside[0];
    if (preId === undefined) return undefined;
    const pre = fn.blocks[preId];
    if (pre === undefined || pre.exception !== undefined) return undefined;
    const preTerm = pre.terminator;
    if (preTerm.kind !== "jump" || preTerm.target !== loop.header)
      return undefined;
    return preId;
  }

  // Whole-module call-graph check for whether an instruction/terminator may
  // transitively write either `(recA, fieldA)` or `(recB, fieldB)`.
  function makeInvalidationChecker(
    recA: number,
    fieldA: number,
    recB: number,
    fieldB: number,
  ): {
    readonly opInvalidates: (op: Instruction) => boolean;
    readonly termInvalidates: (term: Block["terminator"]) => boolean;
  } {
    function opInvalidates(op: Instruction): boolean {
      if (
        op.kind === "call-indirect" ||
        op.kind === "host-call" ||
        (op.kind === "c-call" && op.call.mayCallback === true) ||
        (op.kind === "record-slot-write" &&
          ((op.record === recA && op.field === fieldA) ||
            (op.record === recB && op.field === fieldB)))
      )
        return true;
      if (op.kind === "call")
        return (
          calleeMutatesField(op.target, recA, fieldA) ||
          calleeMutatesField(op.target, recB, fieldB)
        );
      return false;
    }

    function termInvalidates(term: Block["terminator"]): boolean {
      return (
        (term.kind === "record" || term.kind === "record-cell") &&
        term.operation !== "read" &&
        ((term.record === recA && term.field === fieldA) ||
          (term.record === recB && term.field === fieldB))
      );
    }

    return { opInvalidates, termInvalidates };
  }

  // Sort eligible groups so the highest-leverage group (most uses, then in-loop)
  // is attempted first, and fall back to later groups if an earlier one bails.
  eligible.sort((a: EpochCheckGroup, b: EpochCheckGroup): number => {
    if (b.uses.length !== a.uses.length) return b.uses.length - a.uses.length;
    const aLoop = a.uses.some((u) => loopBlocks.has(u.blockId)) ? 1 : 0;
    const bLoop = b.uses.some((u) => loopBlocks.has(u.blockId)) ? 1 : 0;
    return bLoop - aLoop;
  });

  // Apply eligible groups one at a time cleanly, updating blocks/slots only
  // when a group transforms cleanly and preserves all record-read proofs.
  const stable = stableDescriptors(module);
  const loopForest = forest;
  let budgetExhausted = false;

  function applyGroup(
    group: EpochCheckGroup,
  ): EpochCheckDeduplication | undefined {
    let currentFn = fn;
    let totalRewritten = 0;
    let groupNextValue = nextValue;
    let groupHasRecordRead = hasRecordRead;

    // Step A: Choose `initBlock` and placement (`"at-end"` for a loop preheader
    // ending in `jump`, or `"at-start"` for a dominating block).
    const firstUse = group.uses[0];
    if (firstUse === undefined) return undefined;
    let lcd = firstUse.blockId;
    for (let i = 1; i < group.uses.length; i++) {
      const u = group.uses[i];
      if (u === undefined) continue;
      lcd = lowestCommonDominator(idom, rpoIndex, lcd, u.blockId);
      if (lcd < 0) return undefined;
    }
    let initBlock = lcd;
    let initAtEnd = false;

    // Walk out of enclosing loops via valid jump preheaders so loop-body checks
    // hoist out of the outermost enclosing loop.
    for (let step = 0; step < 16; step++) {
      let enclosing: NaturalLoop | undefined;
      for (const loop of loopForest.loops) {
        if (loop === undefined || !loop.body.has(initBlock)) continue;
        if (enclosing === undefined || loop.body.size > enclosing.body.size) {
          if (loopPreheader(loop) !== undefined) enclosing = loop;
        }
      }
      if (enclosing === undefined) break;
      const pre = loopPreheader(enclosing);
      if (pre === undefined) break;
      initBlock = pre;
      initAtEnd = true;
    }

    // Compute backward reachability of blocks that can reach any use of `group`.
    const useBlocks = new Set<number>();
    const usesByBlock = new Map<number, EpochCheckUse[]>();
    for (const u of group.uses) {
      useBlocks.add(u.blockId);
      let list = usesByBlock.get(u.blockId);
      if (list === undefined) {
        list = [];
        usesByBlock.set(u.blockId, list);
      }
      list.push(u);
    }

    function computeCanReachUse(
      stopBlock: number,
      stopAtEnd: boolean,
    ): Uint8Array {
      const reach = new Uint8Array(currentFn.blocks.length);
      const queue: number[] = [];
      for (const bid of useBlocks) {
        if (reach[bid] === 0) {
          reach[bid] = 1;
          queue.push(bid);
        }
      }
      for (let q = 0; q < queue.length; q++) {
        const bid = queue[q];
        if (bid === undefined) continue;
        if (bid === stopBlock && !stopAtEnd) continue;
        for (const p of preds[bid] ?? []) {
          if (p === undefined) continue;
          if (p === stopBlock && stopAtEnd) continue;
          if (reach[p] === 0) {
            reach[p] = 1;
            queue.push(p);
          }
        }
      }
      return reach;
    }

    // Ensure `initBlock` dominates every block reachable from `initBlock` that
    // can reach a use (including exception handlers jumped to from dominated blocks).
    for (let fix = 0; fix < 16; fix++) {
      const reach = computeCanReachUse(initBlock, initAtEnd);
      let lifted = false;
      for (const bid of rpo) {
        if (!dominates(idom, currentFn.entry, initBlock, bid)) continue;
        if (initAtEnd && bid === initBlock) continue;
        const blk = currentFn.blocks[bid];
        if (blk === undefined) continue;
        const handler = blk.exception?.target;
        if (
          handler !== undefined &&
          reach[handler] === 1 &&
          !dominates(idom, currentFn.entry, initBlock, handler)
        ) {
          const nextLcd = lowestCommonDominator(
            idom,
            rpoIndex,
            initBlock,
            handler,
          );
          if (nextLcd < 0) return undefined;
          initBlock = nextLcd;
          initAtEnd = false;
          lifted = true;
          break;
        }
      }
      if (!lifted) break;
    }

    const canReachUse = computeCanReachUse(initBlock, initAtEnd);
    const { opInvalidates, termInvalidates } = makeInvalidationChecker(
      group.recA,
      group.fieldA,
      group.recB,
      group.fieldB,
    );
    if (visited > budget) {
      budgetExhausted = true;
      return undefined;
    }

    // Step B: Find exact refresh points (instruction indices inside blocks,
    // block-end refreshes before `jump` terminators, and block-start refreshes
    // for exception handlers / post-write consequents).
    const refreshAfterInBlock = new Map<number, number[]>();
    const refreshAtBlockEnd = new Set<number>();
    const refreshAtBlockStart = new Set<number>();

    for (const bid of rpo) {
      if (!dominates(idom, currentFn.entry, initBlock, bid)) continue;
      if (initAtEnd && bid === initBlock) continue;
      if (canReachUse[bid] !== 1) continue;
      const blk = currentFn.blocks[bid];
      if (blk === undefined) continue;

      // Determine whether any normal successor can reach a use.
      let succCanReach = false;
      for (const s of blockSuccessors(blk)) {
        if (s !== undefined && canReachUse[s] === 1) {
          succCanReach = true;
          break;
        }
      }
      const blockUses = usesByBlock.get(bid);
      const useIndexSet = new Set<number>();
      if (blockUses !== undefined) {
        for (const u of blockUses) useIndexSet.add(u.opIndex);
      }

      let lastInv = -1;
      let sawInvInBlock = false;
      const points: number[] = [];
      for (let i = 0; i < blk.instructions.length; i++) {
        const op = blk.instructions[i];
        if (op === undefined) continue;
        if (useIndexSet.has(i) && lastInv >= 0) {
          points.push(lastInv);
          lastInv = -1;
        }
        if (opInvalidates(op)) {
          lastInv = i;
          sawInvInBlock = true;
        }
      }
      if (lastInv >= 0 && succCanReach) {
        if (blk.terminator.kind === "jump") {
          refreshAtBlockEnd.add(bid);
        } else {
          points.push(lastInv);
        }
      }
      if (points.length > 0) {
        refreshAfterInBlock.set(bid, points);
      }
      if (
        sawInvInBlock &&
        blk.exception !== undefined &&
        canReachUse[blk.exception.target] === 1
      ) {
        refreshAtBlockStart.add(blk.exception.target);
      }
      if (termInvalidates(blk.terminator)) {
        const t = blk.terminator;
        if (
          (t.kind === "record" || t.kind === "record-cell") &&
          canReachUse[t.consequent] === 1
        ) {
          if (!dominates(idom, currentFn.entry, initBlock, t.consequent))
            return undefined;
          refreshAtBlockStart.add(t.consequent);
        }
      }
    }

    // Bail cleanly if `initBlock` itself is in `refreshAtBlockStart` while
    // `initAtEnd` is true (would mean a refresh before init).
    if (initAtEnd && refreshAtBlockStart.has(initBlock)) {
      return undefined;
    }

    // Step C: Verify that every mid-block refresh point has spillable live SSA
    // values across the split point (if any).
    const spillPlans = new Map<string, SpillPlan>();
    for (const [bid, points] of refreshAfterInBlock) {
      const blk = currentFn.blocks[bid];
      if (blk === undefined) continue;
      const defIdx = new Map<number, number>();
      const defType = new Map<number, ScalarType>();
      for (let i = 0; i < blk.instructions.length; i++) {
        const op = blk.instructions[i];
        if (op === undefined) continue;
        const id = instructionResult(op);
        if (id !== undefined) {
          defIdx.set(id, i);
          const t = inferInstructionType(op, currentFn, module);
          if (t !== undefined) defType.set(id, t);
        }
      }
      for (const splitAfter of points) {
        const liveSet = new Set<number>();
        const checkUse = (valId: number): void => {
          const d = defIdx.get(valId);
          if (d !== undefined && d <= splitAfter) liveSet.add(valId);
        };
        for (let j = splitAfter + 1; j < blk.instructions.length; j++) {
          const op = blk.instructions[j];
          if (op !== undefined) visitInstructionOperands(op, checkUse);
        }
        visitTerminatorOperands(blk.terminator, checkUse);
        const liveIds: number[] = [];
        const types: ScalarType[] = [];
        for (const vid of liveSet) {
          const t = defType.get(vid);
          if (t === undefined) return undefined;
          liveIds.push(vid);
          types.push(t);
        }
        spillPlans.set(String(bid) + ":" + String(splitAfter), {
          liveIds,
          types,
        });
      }
    }

    // Step D: Build rewritten blocks with fresh slots `slotA`, `slotB`, `tmpA`,
    // `tmpB`, `checkSlot`.
    const slots: ScalarType[] = currentFn.slots.slice();
    const slotA = slots.length;
    slots.push("reference");
    const slotB = slots.length;
    slots.push("reference");
    const tmpA = slots.length;
    slots.push("number");
    const tmpB = slots.length;
    slots.push("number");
    const checkSlot = slots.length;
    slots.push("boolean");

    let nextBlock = currentFn.blocks.length;
    const allocBlock = (): number => nextBlock++;
    const allocValue = (): number => groupNextValue++;
    const added: Block[] = [];

    function appendCheckedRead(
      blockId: number,
      prefix: Instruction[],
      objectVal: number,
      record: number,
      field: number,
      destSlot: number,
      consequent: number,
      exception?: Block["exception"],
    ): void {
      const trapId = allocBlock();
      added.push({
        id: blockId,
        instructions: prefix,
        terminator: {
          kind: "record",
          operation: "read",
          object: objectVal,
          record,
          field,
          slot: destSlot,
          consequent,
          alternate: trapId,
          start: 0,
          end: 0,
        },
        ...(exception === undefined ? {} : { exception }),
      });
      added.push({
        id: trapId,
        instructions: [],
        terminator: { kind: "trap", start: 0, end: 0 },
      });
    }

    /** Build a refresh sequence `(slotA.fieldA === slotB.fieldB) -> checkSlot`
     * starting at `entryId` (with optional `prefixOps`) and jumping to `contId`. */
    function buildRefreshChain(
      entryId: number,
      prefixOps: Instruction[],
      contId: number,
      exception?: Block["exception"],
    ): void {
      const readBId = allocBlock();
      const cmpId = allocBlock();
      const loadA = allocValue();
      prefixOps.push({
        kind: "load",
        id: loadA,
        slot: slotA,
        start: 0,
        end: 0,
      });
      const targetGroup = group;
      appendCheckedRead(
        entryId,
        prefixOps,
        loadA,
        targetGroup.recA,
        targetGroup.fieldA,
        tmpA,
        readBId,
        exception,
      );
      const loadB = allocValue();
      appendCheckedRead(
        readBId,
        [{ kind: "load", id: loadB, slot: slotB, start: 0, end: 0 }],
        loadB,
        targetGroup.recB,
        targetGroup.fieldB,
        tmpB,
        cmpId,
        exception,
      );
      const va = allocValue();
      const vb = allocValue();
      const eq = allocValue();
      added.push({
        id: cmpId,
        instructions: [
          { kind: "load", id: va, slot: tmpA, start: 0, end: 0 },
          { kind: "load", id: vb, slot: tmpB, start: 0, end: 0 },
          {
            kind: "binary",
            id: eq,
            operator: "===",
            left: va,
            right: vb,
            start: 0,
            end: 0,
          },
          { kind: "store", slot: checkSlot, value: eq, start: 0, end: 0 },
        ],
        terminator: { kind: "jump", target: contId, start: 0, end: 0 },
        ...(exception === undefined ? {} : { exception }),
      });
    }

    /** Materialize `objA -> slotA`, `slotA.refField -> slotB`, and compute
     * initial `checkSlot`, starting at `entryId` with `prefixOps` and continuing
     * at `contId`. */
    function buildInitChain(
      entryId: number,
      prefixOps: Instruction[],
      contId: number,
      exception?: Block["exception"],
    ): void {
      // Flatten `group.objA` from root `closure-env` down to leaf.
      const steps: {
        readonly record: number;
        readonly field: number;
        readonly fieldType: "reference" | "optional-reference";
      }[] = [];
      const targetGroup = group;
      let cur: RefOrigin = targetGroup.objA;
      while (cur.kind === "record-read") {
        steps.push({
          record: cur.record,
          field: cur.field,
          fieldType: cur.fieldType,
        });
        cur = cur.object;
      }
      steps.reverse();

      let curId = entryId;
      let curOps = prefixOps;
      const ceVal = allocValue();
      curOps.push({
        kind: "closure-environment",
        id: ceVal,
        start: 0,
        end: 0,
      });
      let curVal = ceVal;

      for (let s = 0; s < steps.length; s++) {
        const st = steps[s];
        if (st === undefined) throw "epoch check step invariant";
        const isLast = s === steps.length - 1;
        let dstSlot: number;
        if (isLast && st.fieldType === "reference") {
          dstSlot = slotA;
        } else {
          dstSlot = slots.length;
          slots.push(st.fieldType);
        }
        const nextId = allocBlock();
        appendCheckedRead(
          curId,
          curOps,
          curVal,
          st.record,
          st.field,
          dstSlot,
          nextId,
          exception,
        );
        curId = nextId;
        curOps = [];
        const loaded = allocValue();
        curOps.push({
          kind: "load",
          id: loaded,
          slot: dstSlot,
          start: 0,
          end: 0,
        });
        if (st.fieldType === "optional-reference") {
          const unwrapped = allocValue();
          curOps.push({
            kind: "reference-value",
            id: unwrapped,
            value: loaded,
            start: 0,
            end: 0,
          });
          curVal = unwrapped;
          if (isLast) {
            curOps.push({
              kind: "store",
              slot: slotA,
              value: unwrapped,
              start: 0,
              end: 0,
            });
          }
        } else {
          curVal = loaded;
        }
      }
      if (steps.length === 0) {
        curOps.push({
          kind: "store",
          slot: slotA,
          value: curVal,
          start: 0,
          end: 0,
        });
      }

      // Read `slotA.refField -> slotB`.
      let dstBSlot: number;
      if (targetGroup.refFieldType === "reference") {
        dstBSlot = slotB;
      } else {
        dstBSlot = slots.length;
        slots.push("optional-reference");
      }
      const afterBId = allocBlock();
      appendCheckedRead(
        curId,
        curOps,
        curVal,
        targetGroup.recA,
        targetGroup.refField,
        dstBSlot,
        afterBId,
        exception,
      );
      const refreshPrefix: Instruction[] = [];
      if (targetGroup.refFieldType === "optional-reference") {
        const lb = allocValue();
        const ub = allocValue();
        refreshPrefix.push(
          { kind: "load", id: lb, slot: dstBSlot, start: 0, end: 0 },
          { kind: "reference-value", id: ub, value: lb, start: 0, end: 0 },
          { kind: "store", slot: slotB, value: ub, start: 0, end: 0 },
        );
      }
      buildRefreshChain(afterBId, refreshPrefix, contId, exception);
    }

    // Prepare rewritten blocks array.
    const replaced = new Map<number, Block>();

    for (let bid = 0; bid < currentFn.blocks.length; bid++) {
      const blk = currentFn.blocks[bid];
      if (blk === undefined) throw "epoch check block invariant";

      const blockUses = usesByBlock.get(bid);
      const useByIndex = new Map<number, EpochCheckUse>();
      if (blockUses !== undefined) {
        for (const u of blockUses) useByIndex.set(u.opIndex, u);
      }
      const splitPoints = refreshAfterInBlock.get(bid);
      const needsStartInit = bid === initBlock && !initAtEnd;
      const needsEndInit = bid === initBlock && initAtEnd;
      const needsEndRefresh = refreshAtBlockEnd.has(bid);
      const needsStartRefresh = refreshAtBlockStart.has(bid);

      if (
        useByIndex.size === 0 &&
        splitPoints === undefined &&
        !needsStartInit &&
        !needsEndInit &&
        !needsEndRefresh &&
        !needsStartRefresh
      ) {
        continue;
      }

      // If a negated (`!==`) epoch check in the final segment feeds ONLY this
      // block's `branch` terminator, emit a plain `load(checkSlot)` and swap
      // `consequent` and `alternate` so the valid-epoch fast path becomes the
      // preferred fall-through successor in block layout.
      let invertedBranchOpId = -1;
      const origTerm = blk.terminator;
      if (origTerm.kind === "branch") {
        const lastSplit =
          splitPoints !== undefined && splitPoints.length > 0
            ? (splitPoints[splitPoints.length - 1] ?? -1)
            : -1;
        for (const [, u] of useByIndex) {
          if (
            u.negated &&
            u.opIndex > lastSplit &&
            u.opId === origTerm.condition
          ) {
            let usedElsewhere = false;
            for (let k = u.opIndex + 1; k < blk.instructions.length; k++) {
              const later = blk.instructions[k];
              if (later !== undefined) {
                visitInstructionOperands(later, (v: number): void => {
                  if (v === u.opId) usedElsewhere = true;
                });
              }
            }
            if (!usedElsewhere) {
              invertedBranchOpId = u.opId;
              break;
            }
          }
        }
      }
      const effectiveTerm: Block["terminator"] =
        invertedBranchOpId >= 0 && origTerm.kind === "branch"
          ? {
              ...origTerm,
              consequent: origTerm.alternate,
              alternate: origTerm.consequent,
            }
          : origTerm;

      // Step 1: Rewrite uses inside `blk.instructions` (preserving exact indices
      // for split points by tracking an index map from old index -> new segment).
      const segments: Instruction[][] = [[]];
      const splitSpills: SpillPlan[] = [];
      const splitSet = new Set<number>();
      if (splitPoints !== undefined) {
        for (const sp of splitPoints) splitSet.add(sp);
      }

      for (let i = 0; i < blk.instructions.length; i++) {
        const op = blk.instructions[i];
        if (op === undefined) continue;
        const curSeg = segments[segments.length - 1];
        if (curSeg === undefined) throw "epoch check segment invariant";
        const u = useByIndex.get(i);
        if (u !== undefined) {
          if (!u.negated || u.opId === invertedBranchOpId) {
            curSeg.push({
              kind: "load",
              id: u.opId,
              slot: checkSlot,
              start: u.start,
              end: u.end,
              ...(u.inline === undefined ? {} : { inline: u.inline }),
            });
          } else {
            const loaded = allocValue();
            curSeg.push(
              {
                kind: "load",
                id: loaded,
                slot: checkSlot,
                start: u.start,
                end: u.end,
                ...(u.inline === undefined ? {} : { inline: u.inline }),
              },
              {
                kind: "unary",
                id: u.opId,
                operator: "!",
                operand: loaded,
                start: u.start,
                end: u.end,
                ...(u.inline === undefined ? {} : { inline: u.inline }),
              },
            );
          }
          totalRewritten++;
        } else {
          curSeg.push(op);
        }
        if (splitSet.has(i)) {
          const plan = spillPlans.get(String(bid) + ":" + String(i));
          if (plan === undefined) throw "epoch check spill plan invariant";
          splitSpills.push(plan);
          segments.push([]);
        }
      }

      // Step 2: Emit chained blocks for `blk` (start init/refresh -> segments
      // with mid-block refreshes -> optional end init -> original terminator).
      let entryForBody = bid;
      if (needsStartInit || needsStartRefresh) {
        const bodyStartId = allocBlock();
        // Keep original block ID `bid` as the entry so all incoming edges stay valid.
        if (needsStartInit) {
          buildInitChain(bid, [], bodyStartId, undefined);
        } else {
          buildRefreshChain(bid, [], bodyStartId, undefined);
        }
        // Remove `bid` from `added` and place into `replaced`.
        let entryIdx = -1;
        for (let k = 0; k < added.length; k++) {
          const ab = added[k];
          if (ab !== undefined && ab.id === bid) {
            entryIdx = k;
            break;
          }
        }
        if (entryIdx >= 0) {
          const entryBlk = added[entryIdx];
          if (entryBlk === undefined) throw "epoch check entry block invariant";
          replaced.set(bid, entryBlk);
          added.splice(entryIdx, 1);
        }
        entryForBody = bodyStartId;
      }

      // Emit each segment, inserting spill + refresh chain between segments.
      const activeSubst = new Map<number, number>();
      let curBlockId = entryForBody;
      for (let segIdx = 0; segIdx < segments.length; segIdx++) {
        const segOps0 = segments[segIdx];
        if (segOps0 === undefined) throw "epoch check segment invariant";
        let segOps: Instruction[] = segOps0;
        if (activeSubst.size > 0) {
          const reloadPrefix: Instruction[] = [];
          const nextSubst = new Map<number, number>();
          let maxOldId = 0;
          for (const [oldId, spillSlot] of activeSubst) {
            const fresh = allocValue();
            reloadPrefix.push({
              kind: "load",
              id: fresh,
              slot: spillSlot,
              start: 0,
              end: 0,
            });
            nextSubst.set(oldId, fresh);
            if (oldId > maxOldId) maxOldId = oldId;
          }
          const substTable = new Uint32Array(maxOldId + 1);
          for (const [oldId, fresh] of nextSubst) {
            substTable[oldId] = fresh + 1;
          }
          for (const op of segOps) {
            if (op !== undefined)
              reloadPrefix.push(substituteInstructionValues(op, substTable));
          }
          segOps = reloadPrefix;
          if (segIdx === segments.length - 1) {
            const finalTerm = substituteTerminatorValues(
              effectiveTerm,
              substTable,
            );
            if (
              (needsEndInit || needsEndRefresh) &&
              finalTerm.kind === "jump"
            ) {
              const tailEntry = allocBlock();
              const blockObj: Block = {
                id: curBlockId,
                instructions: segOps,
                terminator: {
                  kind: "jump",
                  target: tailEntry,
                  start: finalTerm.start,
                  end: finalTerm.end,
                },
                ...(blk.exception === undefined
                  ? {}
                  : { exception: blk.exception }),
              };
              if (curBlockId === bid) replaced.set(bid, blockObj);
              else added.push(blockObj);
              if (needsEndInit)
                buildInitChain(tailEntry, [], finalTerm.target, undefined);
              else
                buildRefreshChain(tailEntry, [], finalTerm.target, undefined);
            } else {
              const blockObj: Block = {
                id: curBlockId,
                instructions: segOps,
                terminator: finalTerm,
                ...(blk.exception === undefined
                  ? {}
                  : { exception: blk.exception }),
              };
              if (curBlockId === bid) replaced.set(bid, blockObj);
              else added.push(blockObj);
            }
            break;
          }
          // Apply `nextSubst` to spill stores if needed below.
          const plan = splitSpills[segIdx];
          if (plan === undefined) throw "epoch check spill plan invariant";
          const spillOps: Instruction[] = [];
          for (let k = 0; k < plan.liveIds.length; k++) {
            const oldId = plan.liveIds[k];
            const t = plan.types[k];
            if (oldId === undefined || t === undefined)
              throw "epoch check spill slot invariant";
            if (!activeSubst.has(oldId)) {
              const sIdx = slots.length;
              slots.push(t);
              activeSubst.set(oldId, sIdx);
              spillOps.push({
                kind: "store",
                slot: sIdx,
                value: nextSubst.get(oldId) ?? oldId,
                start: 0,
                end: 0,
              });
            }
          }
          const nextSegId = allocBlock();
          const refreshStartId = allocBlock();
          const combined: Instruction[] = segOps.slice();
          for (const so of spillOps) combined.push(so);
          const blockObj: Block = {
            id: curBlockId,
            instructions: combined,
            terminator: {
              kind: "jump",
              target: refreshStartId,
              start: 0,
              end: 0,
            },
            ...(blk.exception === undefined
              ? {}
              : { exception: blk.exception }),
          };
          if (curBlockId === bid) replaced.set(bid, blockObj);
          else added.push(blockObj);
          buildRefreshChain(refreshStartId, [], nextSegId, undefined);
          curBlockId = nextSegId;
          continue;
        }

        if (segIdx === segments.length - 1) {
          const blkTerm = effectiveTerm;
          if ((needsEndInit || needsEndRefresh) && blkTerm.kind === "jump") {
            const tailEntry = allocBlock();
            const blockObj: Block = {
              id: curBlockId,
              instructions: segOps,
              terminator: {
                kind: "jump",
                target: tailEntry,
                start: blkTerm.start,
                end: blkTerm.end,
              },
              ...(blk.exception === undefined
                ? {}
                : { exception: blk.exception }),
            };
            if (curBlockId === bid) replaced.set(bid, blockObj);
            else added.push(blockObj);
            if (needsEndInit)
              buildInitChain(tailEntry, [], blkTerm.target, undefined);
            else buildRefreshChain(tailEntry, [], blkTerm.target, undefined);
          } else {
            const blockObj: Block = {
              id: curBlockId,
              instructions: segOps,
              terminator: effectiveTerm,
              ...(blk.exception === undefined
                ? {}
                : { exception: blk.exception }),
            };
            if (curBlockId === bid) replaced.set(bid, blockObj);
            else added.push(blockObj);
          }
        } else {
          const plan = splitSpills[segIdx];
          if (plan === undefined) throw "epoch check spill plan invariant";
          const spillOps: Instruction[] = [];
          for (let k = 0; k < plan.liveIds.length; k++) {
            const oldId = plan.liveIds[k];
            const t = plan.types[k];
            if (oldId === undefined || t === undefined)
              throw "epoch check spill slot invariant";
            const sIdx = slots.length;
            slots.push(t);
            activeSubst.set(oldId, sIdx);
            spillOps.push({
              kind: "store",
              slot: sIdx,
              value: oldId,
              start: 0,
              end: 0,
            });
          }
          const nextSegId = allocBlock();
          const refreshStartId = allocBlock();
          const combined: Instruction[] = segOps.slice();
          for (const so of spillOps) combined.push(so);
          const blockObj: Block = {
            id: curBlockId,
            instructions: combined,
            terminator: {
              kind: "jump",
              target: refreshStartId,
              start: 0,
              end: 0,
            },
            ...(blk.exception === undefined
              ? {}
              : { exception: blk.exception }),
          };
          if (curBlockId === bid) replaced.set(bid, blockObj);
          else added.push(blockObj);
          buildRefreshChain(refreshStartId, [], nextSegId, undefined);
          curBlockId = nextSegId;
        }
      }
    }

    if (totalRewritten === 0) return undefined;

    const blocks: Block[] = [];
    for (let i = 0; i < currentFn.blocks.length; i++) {
      const orig = currentFn.blocks[i];
      if (orig === undefined) throw "epoch check block invariant";
      blocks.push(replaced.get(orig.id) ?? orig);
    }
    added.sort((a: Block, b: Block): number => a.id - b.id);
    for (const b of added) blocks.push(b);

    // Drop dead `record` read terminators for `(objA, recA, fieldA)` and
    // `(objB, recB, fieldB)` whose destination slots now have zero reads, along
    // with any now-dead `record-read(objA, recA, refField)` + `store` pairs
    // that only fed those dead reads. Sound when `stableDescriptors` holds
    // because `initBlock` dominates `bid` and already verified `objA: recA` and
    // `objB: recB` (trapping otherwise).
    if (stable) {
      // First drop dead `load` / `record-read` instructions in rewritten blocks
      // (such as the now-unused operands of the replaced `===`/`!==`), so
      // `collectSlotReads()` sees those epoch slots as unread immediately.
      for (const bid of useBlocks) {
        const curBlk = blocks[bid];
        if (curBlk === undefined || curBlk.instructions.length === 0) continue;
        const uses = new Set<number>();
        const addUse = (id: number): void => {
          uses.add(id);
        };
        for (const op of curBlk.instructions) {
          if (op !== undefined) visitInstructionOperands(op, addUse);
        }
        visitTerminatorOperands(curBlk.terminator, addUse);
        let changed = false;
        const kept: Instruction[] = [];
        for (const op of curBlk.instructions) {
          if (op === undefined) continue;
          if (
            (op.kind === "load" || op.kind === "record-read") &&
            !uses.has(op.id)
          ) {
            changed = true;
            continue;
          }
          kept.push(op);
        }
        if (changed) blocks[bid] = { ...curBlk, instructions: kept };
      }
      const objAKey = originKey(group.objA);
      const objBKey =
        objAKey + ".r" + String(group.recA) + "f" + String(group.refField);
      const collectSlotReads = (): Uint8Array => {
        const read = new Uint8Array(slots.length);
        for (const b of blocks) {
          if (b === undefined) continue;
          for (const op of b.instructions) {
            if (op !== undefined && op.kind === "load") read[op.slot] = 1;
          }
          const t = b.terminator;
          if (
            (t.kind === "record" ||
              t.kind === "record-cell" ||
              t.kind === "cell") &&
            t.operation !== "read"
          ) {
            read[t.slot] = 1;
          }
        }
        return read;
      };
      const dropDeadRecordTerm = (
        matchRec: number,
        matchField: number,
        expectedObjKey: string,
      ): void => {
        const slotRead = collectSlotReads();
        for (let origBid = 0; origBid < currentFn.blocks.length; origBid++) {
          if (origBid === initBlock) continue;
          if (!dominates(idom, currentFn.entry, initBlock, origBid)) continue;
          const origBlk = currentFn.blocks[origBid];
          if (origBlk === undefined) continue;
          const t = origBlk.terminator;
          if (
            t.kind !== "record" ||
            t.operation !== "read" ||
            t.record !== matchRec ||
            t.field !== matchField ||
            slotRead[t.slot] === 1
          )
            continue;
          const altBlk = currentFn.blocks[t.alternate];
          if (
            altBlk === undefined ||
            altBlk.instructions.length !== 0 ||
            altBlk.terminator.kind !== "trap"
          )
            continue;
          const sMap = cloneOriginMap(
            blockInOrigin.get(origBid) ?? new Map<number, RefOrigin>(),
          );
          const vMap = new Map<number, RefOrigin>();
          for (const op of origBlk.instructions) {
            if (op === undefined) continue;
            if (op.kind === "closure-environment") {
              vMap.set(op.id, { kind: "closure-env" });
            } else if (op.kind === "load") {
              const o = sMap.get(op.slot);
              if (o !== undefined) vMap.set(op.id, o);
            } else if (
              op.kind === "reference-value" ||
              op.kind === "reference-wrap"
            ) {
              const o = vMap.get(op.value);
              if (o !== undefined) vMap.set(op.id, o);
            } else if (op.kind === "record-read") {
              const o = vMap.get(op.object);
              const fk = String(op.record) + ":" + String(op.field);
              const ft = module.records?.[op.record]?.fields[op.field]?.type;
              if (
                o !== undefined &&
                !mutated.has(fk) &&
                (ft === "reference" || ft === "optional-reference")
              ) {
                vMap.set(op.id, {
                  kind: "record-read",
                  object: o,
                  record: op.record,
                  field: op.field,
                  fieldType: ft,
                });
              }
            } else if (op.kind === "store") {
              const o = vMap.get(op.value);
              if (o !== undefined) sMap.set(op.slot, o);
              else sMap.delete(op.slot);
            }
          }
          const objOrig = vMap.get(t.object);
          if (objOrig === undefined || originKey(objOrig) !== expectedObjKey)
            continue;
          const curBlk = blocks[origBid];
          const curTerm = curBlk?.terminator;
          if (
            curBlk !== undefined &&
            curTerm !== undefined &&
            curTerm.kind === "record" &&
            curTerm.operation === "read" &&
            curTerm.record === matchRec &&
            curTerm.field === matchField &&
            slotRead[curTerm.slot] !== 1
          ) {
            // Drop the terminator (and if its `object` load is now unused,
            // remove it too so the slot feeding `objB` becomes unread).
            const deadObjId = curTerm.object;
            let objUsedElsewhere = false;
            const markUse = (id: number): void => {
              if (id === deadObjId) objUsedElsewhere = true;
            };
            for (const op of curBlk.instructions) {
              if (op !== undefined) visitInstructionOperands(op, markUse);
            }
            let nextOps: readonly Instruction[] = curBlk.instructions;
            if (!objUsedElsewhere) {
              const filtered: Instruction[] = [];
              for (const op of curBlk.instructions) {
                if (
                  op !== undefined &&
                  !(op.kind === "load" && op.id === deadObjId)
                )
                  filtered.push(op);
              }
              nextOps = filtered;
            }
            blocks[origBid] = {
              ...curBlk,
              instructions: nextOps,
              terminator: {
                kind: "jump",
                target: curTerm.consequent,
                start: curTerm.start,
                end: curTerm.end,
                ...(curTerm.inline === undefined
                  ? {}
                  : { inline: curTerm.inline }),
              },
            };
          }
        }
      };

      // Pass 1: drop dead `(recB, fieldB)` reads (e.g. `constEpochRef.propertyEpochTick`).
      dropDeadRecordTerm(group.recB, group.fieldB, objBKey);

      // Pass 2: drop now-dead `record-read(objA, recA, refField)` + `store` pairs
      // whose destination slot is no longer loaded anywhere.
      const slotReadAfterB = collectSlotReads();
      for (let origBid = 0; origBid < currentFn.blocks.length; origBid++) {
        if (origBid === initBlock) continue;
        if (!dominates(idom, currentFn.entry, initBlock, origBid)) continue;
        const curBlk = blocks[origBid];
        if (curBlk === undefined || curBlk.instructions.length === 0) continue;
        const uses = new Map<number, number>();
        const addUse = (id: number): void => {
          uses.set(id, (uses.get(id) ?? 0) + 1);
        };
        for (const op of curBlk.instructions) {
          if (op !== undefined) visitInstructionOperands(op, addUse);
        }
        visitTerminatorOperands(curBlk.terminator, addUse);
        const dropIdx = new Set<number>();
        const deadReadIds = new Set<number>();
        for (let i = 0; i < curBlk.instructions.length; i++) {
          const op = curBlk.instructions[i];
          if (
            op !== undefined &&
            op.kind === "record-read" &&
            op.record === group.recA &&
            op.field === group.refField
          ) {
            deadReadIds.add(op.id);
          }
        }
        if (deadReadIds.size === 0) continue;
        const actuallyDead = new Set<number>();
        for (let i = 0; i < curBlk.instructions.length; i++) {
          const op = curBlk.instructions[i];
          if (
            op !== undefined &&
            op.kind === "store" &&
            slotReadAfterB[op.slot] !== 1 &&
            deadReadIds.has(op.value) &&
            uses.get(op.value) === 1
          ) {
            dropIdx.add(i);
            actuallyDead.add(op.value);
          }
        }
        for (const id of deadReadIds) {
          if ((uses.get(id) ?? 0) === 0) actuallyDead.add(id);
        }
        if (actuallyDead.size === 0) continue;
        const nextOps: Instruction[] = [];
        for (let i = 0; i < curBlk.instructions.length; i++) {
          if (dropIdx.has(i)) continue;
          const op = curBlk.instructions[i];
          if (op === undefined) continue;
          if (op.kind === "record-read" && actuallyDead.has(op.id)) continue;
          nextOps.push(op);
        }
        blocks[origBid] = { ...curBlk, instructions: nextOps };
      }

      // Pass 3: drop dead `(recA, fieldA)` reads (e.g. `$gce0.constEpoch`).
      dropDeadRecordTerm(group.recA, group.fieldA, objAKey);
    }

    const compacted = compactReachableBlocks(
      { ...currentFn, slots },
      blocks,
      Math.max(1, budget - visited),
    );
    if (compacted === undefined) {
      budgetExhausted = true;
      return undefined;
    }
    visited += compacted.visited;
    let candidate: FunctionIR = compacted.fn;

    // Lower newly emitted checked `record` reads in init/refresh chains whose
    // receiver layouts are proven by `stable`, eliminating descriptor checks
    // and trap blocks on `slotA`/`slotB` reads.
    const proof = analyzeRecordAccesses(
      candidate,
      Math.max(1, budget - visited),
      stable,
      true,
    );
    if (proof !== undefined) {
      visited += proof.work;
      let loweredCount = 0;
      const loweredBlocks: Block[] = [];
      for (const blk of candidate.blocks) {
        if (blk === undefined) throw "epoch check lowered block invariant";
        const term = blk.terminator;
        if (
          term.kind === "record" &&
          term.operation === "read" &&
          proof.guards[blk.id] === 1
        ) {
          const altBlk = candidate.blocks[term.alternate];
          const altIsTrap =
            altBlk !== undefined &&
            altBlk.instructions.length === 0 &&
            altBlk.exception === undefined &&
            altBlk.terminator.kind === "trap";
          if (altIsTrap) {
            const readId = allocValue();
            const nextOps: Instruction[] = blk.instructions.slice();
            nextOps.push(
              {
                kind: "record-read",
                id: readId,
                object: term.object,
                record: term.record,
                field: term.field,
                start: term.start,
                end: term.end,
                ...(term.inline === undefined ? {} : { inline: term.inline }),
              },
              {
                kind: "store",
                slot: term.slot,
                value: readId,
                start: term.start,
                end: term.end,
                ...(term.inline === undefined ? {} : { inline: term.inline }),
              },
            );
            loweredBlocks.push({
              ...blk,
              instructions: nextOps,
              terminator: {
                kind: "jump",
                target: term.consequent,
                start: term.start,
                end: term.end,
                ...(term.inline === undefined ? {} : { inline: term.inline }),
              },
            });
            loweredCount++;
            groupHasRecordRead = true;
            continue;
          }
        }
        loweredBlocks.push(blk);
      }
      if (loweredCount > 0) {
        const recompacted = compactReachableBlocks(
          candidate,
          loweredBlocks,
          Math.max(1, budget - visited),
        );
        if (recompacted === undefined) {
          budgetExhausted = true;
          return undefined;
        }
        visited += recompacted.visited;
        candidate = recompacted.fn;
      }
    }

    // Verify every surviving unchecked `record-read` retains its descriptor proof.
    if (groupHasRecordRead) {
      const proofs = provenRecordReads(
        candidate,
        verifierRecordBudget(candidate),
        stable,
      );
      if (proofs === undefined) return undefined;
      for (const b of candidate.blocks) {
        if (b === undefined) continue;
        for (const op of b.instructions) {
          if (
            op !== undefined &&
            op.kind === "record-read" &&
            proofs[op.id] !== 1
          )
            return undefined;
        }
      }
    }

    if (remarks !== undefined) {
      remarks({
        pass: "deduplicate-epoch-checks",
        outcome: "applied",
        function: fn.name,
        start: group.uses[0]?.start ?? 0,
        end: group.uses[0]?.end ?? 0,
        message:
          "hoisted and deduplicated " +
          String(totalRewritten) +
          " epoch check(s) at b" +
          String(initBlock),
      });
    }

    currentFn = candidate;
    return { fn: currentFn, visited, rewritten: totalRewritten };
  }

  for (let i = 0; i < eligible.length; i++) {
    const g = eligible[i];
    if (g === undefined) continue;
    const res = applyGroup(g);
    if (budgetExhausted) return undefined;
    if (res !== undefined && res.rewritten > 0) return res;
  }
  return { fn, visited, rewritten: 0 };
}
