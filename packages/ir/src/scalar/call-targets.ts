import type {
  FunctionIR,
  Instruction,
  ModuleIR,
  ScalarType,
  Terminator,
} from "./model.ts";
import {
  instructionResult,
  visitInstructionOperands,
  visitTerminatorOperands,
} from "./operands.ts";
import { stableRecordLayouts } from "./record-facts.ts";

/** The functions each indirect call may reach, grouped into classes.
 * Interprocedural summaries give each class a node whose effects are the
 * union of its members' and make each indirect call depend on its class's
 * node (see indirectCallClass) instead of assuming it may do anything. */
export interface IndirectCallTargets {
  /** Per function ID: one more than the class of indirect calls using it
   * as their witness, or 0 when no address-taken function can match (the
   * call can only trap). */
  readonly witnessClass: Uint32Array;
  /** Parameter-only classes for calls that explicitly discard the result. */
  readonly discardWitnessClass: Uint32Array;
  /** Prefix-parameter classes for calls that accept shorter-arity callees. */
  readonly prefixWitnessClass: Uint32Array;
  /** Prefix-parameter classes for calls that both accept shorter-arity callees
   * and discard the result. */
  readonly discardPrefixWitnessClass: Uint32Array;
  /** Narrower classes of the analyzed module's `call-indirect`
   * instructions, by function and block ID (see indirectCallClass). */
  readonly siteClasses: readonly (
    readonly (readonly SiteClass[] | undefined)[] | undefined
  )[];
  /** Per class: the address-taken functions it may reach. */
  readonly classes: readonly (readonly number[])[];
  readonly visited: number;
}

/** The class of one analyzed `call-indirect` instruction (-1: it can only
 * trap). */
export interface SiteClass {
  readonly op: Instruction;
  readonly index: number;
}

type IndirectCall = Instruction & { readonly kind: "call-indirect" };

/** The class of a `call-indirect` instruction in block `block` of function
 * `fn`, or -1 when it can only trap. Instructions rebuilt or moved since
 * the analysis (identity is checked) fall back to their witness's class. */
export function indirectCallClass(
  targets: IndirectCallTargets,
  fn: number,
  block: number,
  op: IndirectCall,
): number {
  for (const site of targets.siteClasses[fn]?.[block] ?? []) {
    if (site === undefined) throw "call target site invariant";
    if (site.op === op) return site.index;
  }
  const classes =
    op.prefixArity === true
      ? op.discardResult === true
        ? targets.discardPrefixWitnessClass
        : targets.prefixWitnessClass
      : op.discardResult === true
        ? targets.discardWitnessClass
        : targets.witnessClass;
  return (classes[op.target] ?? 0) - 1;
}

/** Ordered parameter encodings shared by value-producing and void calls. */
function parameterKey(fn: FunctionIR): string {
  let key = fn.scriptEntry === true ? ",javascript" : "";
  for (const parameter of fn.parameters) {
    if (parameter === undefined) throw "call target parameter invariant";
    const type = fn.slots[parameter];
    if (type === undefined) throw "call target parameter invariant";
    key += "," + type;
  }
  return key;
}

/** Ordered parameter prefix keys (0..parameters.length) for non-script entries. */
function parameterPrefixes(fn: FunctionIR): string[] {
  const prefixes: string[] = [];
  let key = "";
  prefixes.push(key);
  for (const parameter of fn.parameters) {
    if (parameter === undefined) throw "call target parameter invariant";
    const type = fn.slots[parameter];
    if (type === undefined) throw "call target parameter invariant";
    key += "," + type;
    prefixes.push(key);
  }
  return prefixes;
}

/** Scalar types whose values may be function objects. */
function holdsFunctions(type: ScalarType | "void" | undefined): boolean {
  return (
    type === "reference" ||
    type === "optional-reference" ||
    type === "general" ||
    type === "primitive"
  );
}

/** Indirect-call targets of a verified module.
 *
 * With `closed` (the caller's explicit contract that the module is the whole
 * program: no foreign or later-compiled code supplies function values or
 * calls into it other than through exported functions, so a function value
 * is created only by this module's `function-new` and `function-address`)
 * and stable record layouts (no raw-memory capability forges function
 * objects or writes managed fields), an indirect call reaches only the
 * address-taken functions whose signature key matches its witness's and
 * whose values may flow to its callee operand (see functionFlows). A call
 * explicitly discarding the result matches only parameter encodings. A
 * function whose entry address is exposed may be paired with any signature
 * and value, so it joins every class, and calls keep their signature
 * classes.
 *
 * Without `closed`, one class holds every address-taken function and every
 * call maps to it: the reachable set that summaries relying on stable
 * record layouts alone already assume. Undefined when the walk exceeds the
 * budget. */
export function indirectCallTargets(
  module: ModuleIR,
  closed: boolean,
  budget: number,
): IndirectCallTargets | undefined {
  const count = module.functions.length,
    precise = closed && stableRecordLayouts(module),
    escaped = new Uint8Array(count),
    discarding = new Uint8Array(count),
    prefixing = new Uint8Array(count),
    discardPrefixing = new Uint8Array(count),
    members: number[] = [],
    exposed: number[] = [];
  let visited = 0;
  for (const fn of module.functions) {
    if (fn === undefined) throw "call target function invariant";
    for (const block of fn.blocks) {
      if (block === undefined) throw "call target block invariant";
      visited += block.instructions.length;
      for (const op of block.instructions) {
        if (op === undefined) throw "call target instruction invariant";
        if (op.kind === "call-indirect") {
          if (op.prefixArity === true) {
            if (op.discardResult === true) discardPrefixing[op.target] = 1;
            else prefixing[op.target] = 1;
          } else if (op.discardResult === true) discarding[op.target] = 1;
        }
        if (op.kind !== "function-new" && op.kind !== "function-address")
          continue;
        if (escaped[op.target] === 0) {
          escaped[op.target] = 1;
          members.push(op.target);
        }
        if (op.kind === "function-address" && op.part === "entry")
          exposed.push(op.target);
      }
    }
    if (visited > budget) return undefined;
  }
  const witnessClass = new Uint32Array(count),
    discardWitnessClass = new Uint32Array(count),
    prefixWitnessClass = new Uint32Array(count),
    discardPrefixWitnessClass = new Uint32Array(count),
    siteClasses: ((SiteClass[] | undefined)[] | undefined)[] = [];
  if (!precise) {
    witnessClass.fill(1);
    discardWitnessClass.fill(1);
    prefixWitnessClass.fill(1);
    discardPrefixWitnessClass.fill(1);
    return {
      witnessClass,
      discardWitnessClass,
      prefixWitnessClass,
      discardPrefixWitnessClass,
      siteClasses,
      classes: [members],
      visited,
    };
  }
  // Classes by signature key, in first-member order; witnesses whose key no
  // address-taken function has get a class only when entries are exposed.
  const byKey = new Map<string, number>(),
    discardKeys = new Set<string>(),
    prefixTargetsByKey = new Map<string, string[]>(),
    discardPrefixTargetsByKey = new Map<string, string[]>(),
    seenPrefixClass = new Set<string>(),
    seenDiscardPrefixClass = new Set<string>(),
    classes: number[][] = [];
  function registerPrefixTarget(
    table: Map<string, string[]>,
    memberKey: string,
    classKey: string,
  ): void {
    let list = table.get(memberKey);
    if (list === undefined) {
      list = [];
      table.set(memberKey, list);
    }
    list.push(classKey);
  }
  for (const fn of module.functions) {
    if (fn === undefined) throw "call target function invariant";
    if (discarding[fn.id] === 1) discardKeys.add(parameterKey(fn));
    if (prefixing[fn.id] === 1 && fn.scriptEntry !== true) {
      const classKey = "p:" + fn.returnType + parameterKey(fn);
      if (!seenPrefixClass.has(classKey)) {
        seenPrefixClass.add(classKey);
        for (const prefix of parameterPrefixes(fn)) {
          if (prefix === undefined) throw "call target prefix invariant";
          registerPrefixTarget(
            prefixTargetsByKey,
            fn.returnType + prefix,
            classKey,
          );
        }
      }
    }
    if (discardPrefixing[fn.id] === 1 && fn.scriptEntry !== true) {
      const classKey = "*p:" + parameterKey(fn);
      if (!seenDiscardPrefixClass.has(classKey)) {
        seenDiscardPrefixClass.add(classKey);
        for (const prefix of parameterPrefixes(fn)) {
          if (prefix === undefined) throw "call target prefix invariant";
          registerPrefixTarget(discardPrefixTargetsByKey, prefix, classKey);
        }
      }
    }
  }
  function add(key: string, id: number): void {
    let index = byKey.get(key);
    if (index === undefined) {
      index = classes.length;
      byKey.set(key, index);
      classes.push([]);
    }
    classes[index]?.push(id);
  }
  for (const id of members) {
    if (id === undefined) throw "call target member invariant";
    const fn = module.functions[id];
    if (fn === undefined) throw "call target member invariant";
    const parameters = parameterKey(fn);
    const exactKey = fn.returnType + parameters;
    add(exactKey, id);
    if (discardKeys.has(parameters)) add("*" + parameters, id);
    if (fn.scriptEntry !== true) {
      const prefixClasses = prefixTargetsByKey.get(exactKey);
      if (prefixClasses !== undefined)
        for (const classKey of prefixClasses)
          if (classKey !== undefined) add(classKey, id);
      const discardPrefixClasses = discardPrefixTargetsByKey.get(parameters);
      if (discardPrefixClasses !== undefined)
        for (const classKey of discardPrefixClasses)
          if (classKey !== undefined) add(classKey, id);
    }
  }
  function witness(key: string): number {
    let index = byKey.get(key);
    if (index === undefined && exposed.length > 0) {
      index = classes.length;
      byKey.set(key, index);
      classes.push([]);
    }
    return index === undefined ? 0 : index + 1;
  }
  for (const fn of module.functions) {
    if (fn === undefined) throw "call target function invariant";
    visited += fn.parameters.length + 1;
    const parameters = parameterKey(fn);
    witnessClass[fn.id] = witness(fn.returnType + parameters);
    if (discarding[fn.id] === 1)
      discardWitnessClass[fn.id] = witness("*" + parameters);
    if (prefixing[fn.id] === 1 && fn.scriptEntry !== true)
      prefixWitnessClass[fn.id] = witness("p:" + fn.returnType + parameters);
    if (discardPrefixing[fn.id] === 1 && fn.scriptEntry !== true)
      discardPrefixWitnessClass[fn.id] = witness("*p:" + parameters);
  }
  if (exposed.length > 0)
    for (const reached of classes) {
      if (reached === undefined) throw "call target class invariant";
      for (const id of exposed) {
        if (id === undefined) throw "call target exposed invariant";
        if (!reached.includes(id)) reached.push(id);
      }
    }
  if (visited > budget) return undefined;
  // Exposed entries reach every call with any arguments: keep the
  // signature classes.
  if (exposed.length > 0)
    return {
      witnessClass,
      discardWitnessClass,
      prefixWitnessClass,
      discardPrefixWitnessClass,
      siteClasses,
      classes,
      visited,
    };
  const flows = functionFlows(
    module,
    members,
    classes,
    witnessClass,
    discardWitnessClass,
    prefixWitnessClass,
    discardPrefixWitnessClass,
    budget - visited,
  );
  if (flows === undefined) return undefined;
  visited += flows.visited;
  // Each site's targets: the functions reaching its callee; equal target
  // sets share a class. Single-hub sites cache their resolved class index so
  // thousands of sites sharing a hub sort and stringify their target set once.
  const bySet = new Map<string, number>(),
    hubClass = new Int32Array(flows.hubCount);
  hubClass.fill(-2);
  for (const site of flows.sites) {
    if (site === undefined) throw "call target site invariant";
    let siteIndex: number;
    if (site.hubId >= 0 && (hubClass[site.hubId] ?? -2) !== -2) {
      siteIndex = hubClass[site.hubId] ?? -1;
    } else {
      const list = site.targets.slice();
      list.sort((a, b) => a - b);
      visited += list.length + 1;
      const key = list.join(",");
      const known = bySet.get(key),
        index = known ?? classes.length;
      if (list.length > 0 && known === undefined) {
        bySet.set(key, index);
        classes.push(list);
      }
      siteIndex = list.length === 0 ? -1 : index;
      if (site.hubId >= 0) hubClass[site.hubId] = siteIndex;
    }
    while (siteClasses.length <= site.fn) siteClasses.push(undefined);
    const blocks = siteClasses[site.fn] ?? [];
    siteClasses[site.fn] = blocks;
    while (blocks.length <= site.block) blocks.push(undefined);
    const entries = blocks[site.block] ?? [];
    blocks[site.block] = entries;
    entries.push({ op: site.op, index: siteIndex });
  }
  if (visited > budget) return undefined;
  return {
    witnessClass,
    discardWitnessClass,
    prefixWitnessClass,
    discardPrefixWitnessClass,
    siteClasses,
    classes,
    visited,
  };
}

/** The address-taken functions reaching one indirect call. */
interface SiteTargets {
  readonly fn: number;
  readonly block: number;
  readonly op: IndirectCall;
  readonly hubId: number;
  readonly targets: readonly number[];
}

/** Shared indirect-call hub for one `(calleeNode, classIndex)` pair. Factoring
 * call sites through per-(callee, class) hubs reduces bipartite argument/result
 * edges from O(sites * targets) to O(sites + targets) with identical precision. */
interface CallHub {
  readonly id: number;
  readonly classIndex: number;
  readonly mask: Uint32Array;
  readonly args: (number | undefined)[];
  receiver: number | undefined;
  result: number | undefined;
  readonly connected: number[];
  connectedMask: Uint32Array | undefined;
}

/** Indirect call site collected during graph construction, before SCC
 * condensation and shared-hub attachment. */
interface PendingSite {
  readonly fn: number;
  readonly block: number;
  readonly op: IndirectCall;
  readonly callee: readonly number[];
  readonly arguments: readonly (readonly number[])[];
  readonly receiver: readonly number[];
  readonly resultNode: number;
  readonly classIndex: number;
}

/** An indirect call site in the flow graph. */
interface FlowSite {
  readonly fn: number;
  readonly block: number;
  readonly op: IndirectCall;
  readonly hubs: readonly CallHub[];
}

/** Which address-taken functions may reach each indirect call's callee, by
 * a flow-insensitive, field-based inclusion analysis of function values
 * (verified, closed, layout-stable modules only). Nodes are slots, function
 * results, record fields (by layout and field: record accesses check the
 * exact descriptor), one node for every captured-variable cell (cells are
 * also reached through environment offsets), and a conservative node for
 * everything else that may hold a value (list vectors, weak slots, host
 * results, thrown values, environments, exported functions' inputs and
 * operations not modelled below): whatever enters it reaches every read of
 * it. SSA values are block-local, so each resolves to the nodes it was
 * read from. A call-indirect connects arguments and results to each target
 * of its signature as the target reaches its callee. */
function functionFlows(
  module: ModuleIR,
  members: readonly number[],
  classes: readonly (readonly number[])[],
  witnessClass: Uint32Array,
  discardWitnessClass: Uint32Array,
  prefixWitnessClass: Uint32Array,
  discardPrefixWitnessClass: Uint32Array,
  budget: number,
):
  | {
      readonly sites: readonly SiteTargets[];
      readonly hubCount: number;
      readonly visited: number;
    }
  | undefined {
  const functions = module.functions,
    count = functions.length,
    words = (members.length + 31) >>> 5,
    // One more than each function's address-taken index, or 0.
    memberIndex = new Uint32Array(count);
  for (let index = 0; index < members.length; index++)
    memberIndex[members[index] ?? 0] = index + 1;
  // Node layout: the conservative node, the cell node, one token node per
  // address-taken function, then slots, results and record fields.
  const anywhere = 0,
    cells = 1,
    tokens = 2,
    slotBase = new Uint32Array(count),
    resultBase = tokens + members.length;
  let nodes = resultBase + count;
  for (const fn of functions) {
    if (fn === undefined) throw "call flow function invariant";
    slotBase[fn.id] = nodes;
    nodes += fn.slots.length;
  }
  const records = module.records ?? [],
    fieldBase: number[] = [];
  for (const record of records) {
    fieldBase.push(nodes);
    nodes += record?.fields.length ?? 0;
  }
  const out: (number[] | undefined)[] = [],
    outSet: (Set<number> | undefined)[] = [],
    sets: (Uint32Array | undefined)[] = [],
    hasAnywhere: number[] = [],
    watchers: (CallHub[] | undefined)[] = [],
    anywhereWatchers: CallHub[] = [],
    anywhereWatchedHub = new Set<number>(),
    hubs: CallHub[] = [],
    hubIndex = new Map<number, number>(),
    classStride = classes.length + 1,
    pendingSites: PendingSite[] = [],
    sites: FlowSite[] = [],
    normalQueue: number[] = [],
    hubQueue: number[] = [],
    queued: number[] = [];
  let visited = 0,
    normalHead = 0,
    hubHead = 0,
    anywhereOutCursor = 0,
    propagating = false,
    topoDone: Uint8Array | undefined;
  const classMasks: (Uint32Array | undefined)[] = [];
  for (const reached of classes) {
    if (reached === undefined) throw "call flow class invariant";
    const mask = new Uint32Array(words);
    for (const id of reached) {
      if (id === undefined) throw "call flow class invariant";
      const index = (memberIndex[id] ?? 0) - 1;
      if (index >= 0)
        mask[index >>> 5] = (mask[index >>> 5] ?? 0) | (1 << (index & 31));
    }
    classMasks.push(mask);
  }
  function grow(node: number): void {
    while (out.length <= node) {
      out.push(undefined);
      outSet.push(undefined);
      sets.push(undefined);
      hasAnywhere.push(0);
      watchers.push(undefined);
      queued.push(0);
    }
  }
  grow(nodes - 1);
  hasAnywhere[anywhere] = 1;
  function newNode(): number {
    const node = nodes++;
    grow(node);
    return node;
  }
  function getHub(node: number, classIndex: number): CallHub | undefined {
    const mask = classMasks[classIndex];
    if (mask === undefined) return undefined;
    const key = node * classStride + classIndex;
    const existingIndex = hubIndex.get(key);
    if (existingIndex !== undefined) return hubs[existingIndex];
    const hub: CallHub = {
      id: hubs.length,
      classIndex,
      mask,
      args: [],
      receiver: undefined,
      result: undefined,
      connected: [],
      connectedMask: undefined,
    };
    hubIndex.set(key, hubs.length);
    hubs.push(hub);
    let list = watchers[node];
    if (list === undefined) {
      list = [hub];
      watchers[node] = list;
    } else list.push(hub);
    return hub;
  }
  function enqueue(node: number): void {
    if (queued[node] !== 0) return;
    if (node === anywhere) {
      if (
        anywhereWatchers.length === 0 &&
        (out[anywhere]?.length ?? 0) <= anywhereOutCursor
      )
        return;
    } else if (out[node] === undefined && watchers[node] === undefined) return;
    if (topoDone !== undefined && topoDone[node] === 0) return;
    queued[node] = 1;
    if (
      node === anywhere ||
      (out[node]?.length ?? 0) > 32 ||
      (watchers[node]?.length ?? 0) > 8
    )
      hubQueue.push(node);
    else normalQueue.push(node);
  }
  function addAnywhereWatcher(hub: CallHub): void {
    if (anywhereWatchedHub.has(hub.id)) return;
    anywhereWatchedHub.add(hub.id);
    anywhereWatchers.push(hub);
    if (propagating && sets[anywhere] !== undefined) connect(hub, anywhere);
  }
  function markAnywhere(node: number): void {
    if (node === anywhere || hasAnywhere[node] === 1) return;
    hasAnywhere[node] = 1;
    visited++;
    const list = watchers[node];
    if (list !== undefined) {
      for (const hub of list) {
        if (hub === undefined) throw "call flow hub invariant";
        addAnywhereWatcher(hub);
      }
    }
    enqueue(node);
  }
  /** Merges `from`'s set into `to`'s, queueing `to` when it grew. */
  function merge(from: number, to: number): void {
    if (from === to) return;
    if (from >= tokens && from < resultBase) {
      const index = from - tokens,
        word = index >>> 5,
        bit = (1 << (index & 31)) >>> 0;
      let target = sets[to];
      if (target === undefined) {
        target = new Uint32Array(words);
        sets[to] = target;
      }
      const before = target[word] ?? 0,
        after = (before | bit) >>> 0;
      visited++;
      if (after !== before) {
        target[word] = after;
        enqueue(to);
      }
      return;
    }
    if (from === anywhere) {
      markAnywhere(to);
      return;
    }
    if (hasAnywhere[from] === 1 && to !== anywhere && hasAnywhere[to] === 0)
      markAnywhere(to);
    const source = sets[from];
    if (source === undefined) return;
    let target = sets[to];
    if (target === undefined) {
      target = new Uint32Array(words);
      sets[to] = target;
    }
    let changed = false;
    for (let word = 0; word < words; word++) {
      const before = target[word] ?? 0,
        after = (before | (source[word] ?? 0)) >>> 0;
      if (after !== before) {
        target[word] = after;
        changed = true;
      }
    }
    visited += words;
    if (changed) enqueue(to);
  }
  function edge(from: number, to: number): void {
    if (from === to) return;
    let list = out[from];
    if (list === undefined) {
      list = [to];
      out[from] = list;
    } else {
      let seen = outSet[from];
      if (seen !== undefined) {
        if (seen.has(to)) return;
        seen.add(to);
        list.push(to);
      } else {
        for (let index = 0; index < list.length; index++)
          if (list[index] === to) return;
        list.push(to);
        if (list.length >= 8) {
          seen = new Set<number>();
          for (let index = 0; index < list.length; index++) {
            const item = list[index];
            if (item !== undefined) seen.add(item);
          }
          outSet[from] = seen;
        }
      }
    }
    visited++;
    if (propagating) merge(from, to);
  }
  function flow(from: readonly number[], to: number): void {
    for (const node of from) {
      if (node === undefined) throw "call flow node invariant";
      edge(node, to);
    }
  }
  const none: readonly number[] = [];
  const conservative: readonly number[] = [anywhere];
  for (const fn of functions) {
    if (fn === undefined) throw "call flow function invariant";
    if (visited > budget) return undefined;
    const slots = slotBase[fn.id] ?? 0;
    const slot = (index: number): number | undefined =>
      holdsFunctions(fn.slots[index]) ? slots + index : undefined;
    // Exported functions and exposed entries take inputs from outside.
    if (fn.exported) {
      for (const parameter of fn.parameters) {
        if (parameter === undefined) throw "call flow parameter invariant";
        const node = slot(parameter);
        if (node !== undefined) edge(anywhere, node);
      }
      const receiverSlot = fn.receiverSlot;
      if (receiverSlot !== undefined) {
        const node = slot(receiverSlot);
        if (node !== undefined) edge(anywhere, node);
      }
    }
    if (fn.import === true) {
      edge(anywhere, resultBase + fn.id);
      continue;
    }
    for (const block of fn.blocks) {
      if (block === undefined) throw "call flow block invariant";
      const values = new Map<number, readonly number[]>();
      const sources = (value: number): readonly number[] =>
        values.get(value) ?? none;
      const leak = (value: number): void => flow(sources(value), anywhere);
      const exception = block.exception;
      if (exception !== undefined) {
        const node = slot(exception.slot);
        if (node !== undefined) edge(anywhere, node);
      }
      for (const op of block.instructions) {
        if (op === undefined) throw "call flow instruction invariant";
        visited++;
        switch (op.kind) {
          case "load": {
            const node = slot(op.slot);
            if (node !== undefined) values.set(op.id, [node]);
            break;
          }
          case "store": {
            const node = slot(op.slot);
            if (node !== undefined) flow(sources(op.value), node);
            break;
          }
          case "function-new": {
            const index = (memberIndex[op.target] ?? 0) - 1;
            if (index < 0) throw "call flow member invariant";
            values.set(op.id, [tokens + index]);
            const environment = op.environment;
            if (environment !== undefined) leak(environment);
            break;
          }
          case "general-wrap":
          case "general-value":
          case "reference-wrap":
          case "reference-value":
          case "optional-wrap":
          case "optional-value":
          case "primitive-wrap":
          case "primitive-reference":
          case "string-reference":
          case "reference-string": {
            const from = sources(op.value);
            if (from.length > 0) values.set(op.id, from);
            break;
          }
          case "record-new": {
            const layout = records[op.record],
              base = fieldBase[op.record] ?? 0;
            for (let index = 0; index < op.arguments.length; index++) {
              const argument = op.arguments[index];
              if (
                argument !== undefined &&
                holdsFunctions(layout?.fields[index]?.type)
              )
                flow(sources(argument), base + index);
            }
            break;
          }
          case "record-read":
            if (holdsFunctions(records[op.record]?.fields[op.field]?.type))
              values.set(op.id, [(fieldBase[op.record] ?? 0) + op.field]);
            break;
          case "call": {
            const callee = functions[op.target];
            if (callee === undefined) throw "call flow callee invariant";
            const base = slotBase[callee.id] ?? 0;
            if (callee.import === true) {
              for (const argument of op.arguments) {
                if (argument === undefined)
                  throw "call flow argument invariant";
                leak(argument);
              }
              const receiver = op.receiver;
              if (receiver !== undefined) leak(receiver);
            } else {
              for (let index = 0; index < op.arguments.length; index++) {
                const parameter = callee.parameters[index],
                  argument = op.arguments[index];
                if (
                  parameter !== undefined &&
                  argument !== undefined &&
                  holdsFunctions(callee.slots[parameter])
                )
                  flow(sources(argument), base + parameter);
              }
              const receiver = op.receiver,
                receiverSlot = callee.receiverSlot;
              if (receiver !== undefined && receiverSlot !== undefined)
                flow(sources(receiver), base + receiverSlot);
            }
            const id = op.id;
            if (id !== undefined && holdsFunctions(callee.returnType))
              values.set(id, [resultBase + callee.id]);
            break;
          }
          case "call-indirect": {
            const receiver = op.receiver;
            const receiverNodes =
              receiver === undefined ? none : sources(receiver);
            const calleeNodes = sources(op.callee);
            const passed: (readonly number[])[] = [];
            for (const argument of op.arguments) {
              if (argument === undefined) throw "call flow argument invariant";
              passed.push(sources(argument));
            }
            const classIndex =
              ((op.prefixArity === true
                ? op.discardResult === true
                  ? discardPrefixWitnessClass
                  : prefixWitnessClass
                : op.discardResult === true
                  ? discardWitnessClass
                  : witnessClass)[op.target] ?? 0) - 1;
            const id = op.id;
            const resultNode = id !== undefined ? newNode() : -1;
            pendingSites.push({
              fn: fn.id,
              block: block.id,
              op,
              callee: calleeNodes,
              arguments: passed,
              receiver: receiverNodes,
              resultNode,
              classIndex,
            });
            if (id !== undefined && resultNode >= 0)
              values.set(id, [resultNode]);
            break;
          }
          // Values whose results hold no function and that store no
          // operand anywhere.
          case "general-record-is":
          case "general-is":
          case "general-record-descriptor":
          case "function-address":
          case "record-descriptor-address":
          case "general-kind":
          case "general-equal":
          case "general-none":
          case "general-null":
          case "record-has":
          case "boolean-none":
          case "boolean-wrap":
          case "boolean-value":
          case "boolean-present":
          case "string-none":
          case "string-wrap":
          case "string-value":
          case "string-present":
          case "reference-none":
          case "string-literal":
          case "string-length":
          case "string-two-byte":
          case "string-code-unit":
          case "string-starts-with":
          case "string-index-of":
          case "string-from-latin1":
          case "string-from-utf16":
          case "string-copy-latin1":
          case "string-ascii-prefix":
          case "string-ascii-case":
          case "bytes-ascii-prefix":
          case "string-slice":
          case "string-from-code-units":
          case "string-concat":
          case "string-allocate":
          case "string-write":
            break;
          case "constant":
          case "error-message":
          case "error-is":
          case "array-subarray":
          case "array-view":
          case "array-buffer-byte-length":
          case "array-atomic":
          case "array-word64-read":
          case "array-word64-write":
          case "array-word64-fill":
          case "array-atomic-word64":
          case "bytes-load":
          case "bytes-store":
          case "bytes-word64-load":
          case "bytes-word64-store":
          case "word64-constant":
          case "word64-from-number":
          case "word64-to-number":
          case "word64-binary":
          case "word64-unary":
          case "word64-part":
          case "word64-from-parts":
          case "array-word64-element":
          case "array-word64-store":
          case "reference-vector-new":
          case "reference-vector-length":
          case "reference-vector-is":
          case "reference-vector-copy":
          case "weak-slot-clear":
          case "array-new":
          case "array-length":
          case "array-buffer":
          case "array-byte-offset":
          case "array-byte-length":
          case "array-valid":
          case "array-read":
          case "array-element":
          case "array-copy":
          case "array-fill":
          case "array-write":
          case "array-store":
          case "undefined":
          case "optional-present":
          case "optional-value-or":
          case "unary":
          case "binary":
            break;
          // Everything else stores its operands where any read may see
          // them, and reads its result from there.
          default: {
            visitInstructionOperands(op, leak);
            const id = instructionResult(op);
            if (id !== undefined) values.set(id, conservative);
          }
        }
      }
      terminator(fn, block.terminator, slot, sources, leak);
    }
  }
  function terminator(
    fn: FunctionIR,
    term: Terminator,
    slot: (index: number) => number | undefined,
    sources: (value: number) => readonly number[],
    leak: (value: number) => void,
  ): void {
    visited++;
    switch (term.kind) {
      case "record": {
        const node = slot(term.slot);
        if (
          node === undefined ||
          !holdsFunctions(records[term.record]?.fields[term.field]?.type)
        )
          break;
        const field = (fieldBase[term.record] ?? 0) + term.field;
        if (term.operation === "read") edge(field, node);
        else edge(node, field);
        break;
      }
      case "record-cell":
      case "cell": {
        const node = slot(term.slot);
        if (node === undefined) break;
        if (term.operation === "read") edge(cells, node);
        else edge(node, cells);
        break;
      }
      case "return":
        const value = term.value;
        if (value !== undefined) flow(sources(value), resultBase + fn.id);
        break;
      case "throw":
        leak(term.value);
        break;
      case "branch":
      case "jump":
      case "trap":
      case "throw-literal":
        break;
      default:
        visitTerminatorOperands(term, leak);
    }
  }
  // Condense strongly connected components of the static flow graph using
  // iterative Tarjan's algorithm so every cycle collapses to one node (with
  // `anywhere = 0` chosen as representative of its SCC) and static edges form
  // a DAG in reverse `sccOrder`.
  const staticNodes = nodes,
    disc = new Int32Array(staticNodes),
    low = new Int32Array(staticNodes),
    onStack = new Uint8Array(staticNodes),
    rep = new Int32Array(staticNodes),
    tarjanStack: number[] = [],
    sccOrder: number[] = [],
    dfsNode: number[] = [],
    dfsEdge: number[] = [];
  let nextDisc = 1;
  for (let start = 0; start < staticNodes; start++) {
    if (disc[start] !== 0) continue;
    if (start >= tokens && start < resultBase) {
      rep[start] = start;
      continue;
    }
    disc[start] = nextDisc;
    low[start] = nextDisc;
    nextDisc++;
    tarjanStack.push(start);
    onStack[start] = 1;
    dfsNode.push(start);
    dfsEdge.push(0);
    while (dfsNode.length > 0) {
      const top = dfsNode.length - 1,
        u = dfsNode[top] ?? 0,
        ei = dfsEdge[top] ?? 0,
        edges = out[u];
      if (edges !== undefined && ei < edges.length) {
        dfsEdge[top] = ei + 1;
        const v = edges[ei] ?? 0;
        if (disc[v] === 0) {
          disc[v] = nextDisc;
          low[v] = nextDisc;
          nextDisc++;
          tarjanStack.push(v);
          onStack[v] = 1;
          dfsNode.push(v);
          dfsEdge.push(0);
        } else if (onStack[v] === 1) {
          const dv = disc[v] ?? 0;
          if (dv < (low[u] ?? 0)) low[u] = dv;
        }
      } else {
        dfsNode.pop();
        dfsEdge.pop();
        if (dfsNode.length > 0) {
          const parent = dfsNode[dfsNode.length - 1] ?? 0,
            lu = low[u] ?? 0;
          if (lu < (low[parent] ?? 0)) low[parent] = lu;
        }
        if (low[u] === disc[u]) {
          let startIdx = tarjanStack.length - 1,
            minId = u;
          while (startIdx >= 0) {
            const w = tarjanStack[startIdx] ?? 0;
            if (w < minId) minId = w;
            if (w === u) break;
            startIdx--;
          }
          for (let i = tarjanStack.length - 1; i >= startIdx; i--) {
            const w = tarjanStack[i] ?? 0;
            onStack[w] = 0;
            rep[w] = minId;
          }
          tarjanStack.length = startIdx;
          sccOrder.push(minId);
        }
      }
    }
  }
  function rebuildCondensedEdges(): void {
    const previous = out.slice();
    for (let u = 0; u < staticNodes; u++) {
      out[u] = undefined;
      outSet[u] = undefined;
    }
    for (let u = 0; u < staticNodes; u++) {
      const list = previous[u];
      if (list === undefined) continue;
      const ru = rep[u] ?? u;
      for (const v of list) {
        if (v === undefined) continue;
        const rv = rep[v] ?? v;
        if (ru !== rv) edge(ru, rv);
      }
    }
  }
  rebuildCondensedEdges();
  // Collapse single-predecessor pure-alias nodes (nodes that never receive
  // dynamic incoming edges and have exact static in-degree 1 in the condensed
  // DAG). This folds one-way chains such as `anywhere -> localSlot` directly
  // into their source node so indirect calls sharing a source share one hub.
  const locked = new Uint8Array(staticNodes);
  locked[anywhere] = 1;
  locked[cells] = 1;
  for (let index = 0; index < members.length; index++) {
    locked[tokens + index] = 1;
    const target = functions[members[index] ?? -1];
    if (target === undefined) throw "call flow target invariant";
    const base = slotBase[target.id] ?? 0;
    for (const parameter of target.parameters) {
      if (parameter !== undefined && holdsFunctions(target.slots[parameter])) {
        const node = rep[base + parameter] ?? base + parameter;
        locked[node] = 1;
      }
    }
    const receiverSlot = target.receiverSlot;
    if (receiverSlot !== undefined) {
      const node = rep[base + receiverSlot] ?? base + receiverSlot;
      locked[node] = 1;
    }
  }
  for (const pending of pendingSites) {
    if (pending !== undefined && pending.resultNode >= 0) {
      const node = rep[pending.resultNode] ?? pending.resultNode;
      locked[node] = 1;
    }
  }
  const inCount = new Int32Array(staticNodes),
    inPred = new Int32Array(staticNodes);
  for (let u = 0; u < staticNodes; u++) {
    const list = out[u];
    if (list === undefined) continue;
    for (const v of list) {
      if (v === undefined) continue;
      inCount[v] = (inCount[v] ?? 0) + 1;
      inPred[v] = u;
    }
  }
  let collapsedAliases = false;
  for (let i = sccOrder.length - 1; i >= 0; i--) {
    const u = sccOrder[i] ?? 0;
    if (locked[u] === 0 && inCount[u] === 1) {
      const p = inPred[u] ?? u;
      rep[u] = rep[p] ?? p;
      collapsedAliases = true;
    }
  }
  if (collapsedAliases) {
    for (let u = 0; u < staticNodes; u++) {
      const r = rep[u] ?? u;
      rep[u] = rep[r] ?? r;
    }
    rebuildCondensedEdges();
  }
  function repOf(node: number): number {
    return node < staticNodes ? (rep[node] ?? node) : node;
  }
  // Attach indirect call sites to shared `(rep(calleeNode), classIndex)` hubs.
  for (const pending of pendingSites) {
    if (pending === undefined) throw "call flow site invariant";
    const siteHubs: CallHub[] = [];
    if (pending.classIndex >= 0) {
      const siteResult =
        pending.resultNode >= 0 ? repOf(pending.resultNode) : -1;
      for (const rawNode of pending.callee) {
        if (rawNode === undefined) throw "call flow node invariant";
        const node = repOf(rawNode);
        const hub = getHub(node, pending.classIndex);
        if (hub === undefined) continue;
        let duplicate = false;
        for (let index = 0; index < siteHubs.length; index++) {
          if (siteHubs[index] === hub) {
            duplicate = true;
            break;
          }
        }
        if (duplicate) continue;
        siteHubs.push(hub);
        for (let at = 0; at < pending.arguments.length; at++) {
          const from = pending.arguments[at];
          if (from === undefined || from.length === 0) continue;
          while (hub.args.length <= at) hub.args.push(undefined);
          let argNode = hub.args[at];
          if (argNode === undefined) {
            argNode = newNode();
            hub.args[at] = argNode;
          }
          for (const src of from) {
            if (src === undefined) throw "call flow node invariant";
            edge(repOf(src), argNode);
          }
        }
        if (pending.receiver.length > 0) {
          let recvNode = hub.receiver;
          if (recvNode === undefined) {
            recvNode = newNode();
            hub.receiver = recvNode;
          }
          for (const src of pending.receiver) {
            if (src === undefined) throw "call flow node invariant";
            edge(repOf(src), recvNode);
          }
        }
        if (siteResult >= 0) {
          let resultNode = hub.result;
          if (resultNode === undefined) {
            resultNode = newNode();
            hub.result = resultNode;
          }
          edge(resultNode, siteResult);
        }
      }
    }
    sites.push({
      fn: pending.fn,
      block: pending.block,
      op: pending.op,
      hubs: siteHubs,
    });
  }
  function connectTarget(hub: CallHub, index: number): void {
    hub.connected.push(index);
    const target = functions[members[index] ?? -1];
    if (target === undefined) throw "call flow target invariant";
    const base = slotBase[target.id] ?? 0;
    const argCount = Math.min(hub.args.length, target.parameters.length);
    for (let at = 0; at < argCount; at++) {
      const parameter = target.parameters[at],
        argNode = hub.args[at];
      if (
        parameter !== undefined &&
        argNode !== undefined &&
        holdsFunctions(target.slots[parameter])
      )
        edge(argNode, repOf(base + parameter));
    }
    const receiverSlot = target.receiverSlot,
      recvNode = hub.receiver;
    if (receiverSlot !== undefined && recvNode !== undefined)
      edge(recvNode, repOf(base + receiverSlot));
    const resultNode = hub.result;
    if (resultNode !== undefined && holdsFunctions(target.returnType))
      edge(repOf(resultBase + target.id), resultNode);
  }
  /** Connects newly reached targets of a shared `(calleeNode, classIndex)` hub. */
  function connect(hub: CallHub, changedNode: number): void {
    const mask = hub.mask;
    if (changedNode >= tokens && changedNode < resultBase) {
      const index = changedNode - tokens,
        word = index >>> 5,
        bit = (1 << (index & 31)) >>> 0;
      visited++;
      if (((mask[word] ?? 0) & bit) === 0) return;
      let seenMask = hub.connectedMask;
      if (seenMask !== undefined && ((seenMask[word] ?? 0) & bit) !== 0) return;
      if (seenMask === undefined) {
        seenMask = new Uint32Array(words);
        hub.connectedMask = seenMask;
      }
      seenMask[word] = ((seenMask[word] ?? 0) | bit) >>> 0;
      connectTarget(hub, index);
      return;
    }
    const set = sets[changedNode];
    if (set === undefined) return;
    const seen = hub.connectedMask;
    for (let word = 0; word < words; word++) {
      const seenWord = seen === undefined ? 0 : (seen[word] ?? 0);
      let bits = ((set[word] ?? 0) & (mask[word] ?? 0) & ~seenWord) >>> 0;
      if (bits === 0) continue;
      let seenMask = hub.connectedMask;
      if (seenMask === undefined) {
        seenMask = new Uint32Array(words);
        hub.connectedMask = seenMask;
      }
      seenMask[word] = ((seenMask[word] ?? 0) | bits) >>> 0;
      while (bits !== 0) {
        const bit = 31 - Math.clz32(bits);
        bits = (bits & ~(1 << bit)) >>> 0;
        connectTarget(hub, word * 32 + bit);
      }
    }
    visited += words;
  }
  // Propagate the condensed static DAG in topological order first so each
  // static SCC broadcasts once, then drain dynamic cycles to a fixed point.
  const done = new Uint8Array(nodes);
  for (let u = staticNodes; u < nodes; u++) done[u] = 1;
  topoDone = done;
  for (const hub of watchers[anywhere] ?? []) {
    if (hub === undefined) throw "call flow hub invariant";
    addAnywhereWatcher(hub);
  }
  propagating = true;
  for (let index = 0; index < members.length; index++) {
    if (visited > budget) return undefined;
    const node = tokens + index;
    for (const to of out[node] ?? none) {
      if (to === undefined) throw "call flow node invariant";
      merge(node, to);
    }
    for (const hub of watchers[node] ?? []) {
      if (hub === undefined) throw "call flow hub invariant";
      connect(hub, node);
    }
  }
  function propagateNode(node: number): void {
    if (node === anywhere) {
      const edges = out[anywhere];
      if (edges !== undefined) {
        while (anywhereOutCursor < edges.length) {
          const to = edges[anywhereOutCursor++];
          if (to === undefined) throw "call flow node invariant";
          markAnywhere(to);
        }
      }
      if (sets[anywhere] !== undefined) {
        for (let i = 0; i < anywhereWatchers.length; i++) {
          const hub = anywhereWatchers[i];
          if (hub === undefined) throw "call flow hub invariant";
          connect(hub, anywhere);
        }
      }
      return;
    }
    if (sets[node] === undefined && hasAnywhere[node] === 0) return;
    for (const to of out[node] ?? none) {
      if (to === undefined) throw "call flow node invariant";
      merge(node, to);
    }
    if (sets[node] !== undefined) {
      for (const hub of watchers[node] ?? []) {
        if (hub === undefined) throw "call flow hub invariant";
        connect(hub, node);
      }
    }
  }
  for (let i = sccOrder.length - 1; i >= 0; i--) {
    if (visited > budget) return undefined;
    const node = sccOrder[i] ?? 0;
    if (rep[node] !== node) continue;
    done[node] = 1;
    propagateNode(node);
  }
  topoDone = undefined;
  while (normalHead < normalQueue.length || hubHead < hubQueue.length) {
    if (visited > budget) return undefined;
    let node: number | undefined;
    if (normalHead < normalQueue.length) {
      node = normalQueue[normalHead++];
      if (normalHead === normalQueue.length) {
        normalQueue.length = 0;
        normalHead = 0;
      }
    } else {
      node = hubQueue[hubHead++];
      if (hubHead === hubQueue.length) {
        hubQueue.length = 0;
        hubHead = 0;
      }
    }
    if (node === undefined) break;
    queued[node] = 0;
    propagateNode(node);
  }
  if (visited > budget) return undefined;
  const result: SiteTargets[] = [],
    emittedHub = new Uint8Array(hubs.length);
  for (const site of sites) {
    if (site === undefined) throw "call flow site invariant";
    let reached: readonly number[],
      hubId = -1;
    if (site.hubs.length === 0) {
      reached = none;
    } else if (site.hubs.length === 1) {
      const hub = site.hubs[0];
      if (hub !== undefined) {
        hubId = hub.id;
        if (emittedHub[hubId] === 1) {
          reached = none;
        } else {
          emittedHub[hubId] = 1;
          const list: number[] = [];
          for (const index of hub.connected) {
            if (index === undefined) throw "call flow target invariant";
            const id = members[index];
            if (id !== undefined) list.push(id);
          }
          reached = list;
        }
      } else reached = none;
    } else {
      const unique = new Set<number>(),
        list: number[] = [];
      for (const hub of site.hubs) {
        if (hub === undefined) continue;
        for (const index of hub.connected) {
          if (index === undefined) throw "call flow target invariant";
          const id = members[index];
          if (id !== undefined && !unique.has(id)) {
            unique.add(id);
            list.push(id);
          }
        }
      }
      reached = list;
    }
    result.push({
      fn: site.fn,
      block: site.block,
      op: site.op,
      hubId,
      targets: reached,
    });
  }
  return { sites: result, hubCount: hubs.length, visited };
}
