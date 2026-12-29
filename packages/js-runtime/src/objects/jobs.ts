import type {
  AsyncContextSnapshot,
  PromiseReaction,
} from "../promises/index.ts";
import type { SourceTailCallFrame } from "./functions.ts";
import type { LoadedModuleRequest } from "../modules/records.ts";
import type { TemplateSite } from "./templates.ts";
import { enqueueFinalizationCleanupJobs } from "./finalization-registry.ts";
import type { WeakStorageService, WeakRegistryEntry } from "./weak-storage.ts";
import type { AtomicCapabilities } from "./atomics.ts";
import type { PendingAtomicWait } from "./atomics-wait.ts";
import {
  isEngineAbort,
  isUnsupportedExecutionAbort,
  rejectEngineAbort,
  type ErrorRealm,
} from "./errors.ts";
import {
  createScriptPropertyStubCache,
  type ObjectExecutionContext,
  type ObjectRegisterEntry,
  type ObjectScriptCall,
  type OrdinaryObject,
  type ScriptPropertyStubCache,
} from "./operations.ts";
import {
  activationArgument,
  activationArgumentCount,
  activationCallee,
  activationKind,
  activationPrevious,
  activationTop,
  youngerThanActivation,
} from "./activations.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import { viewObjectValue } from "./values.ts";

export interface ScriptPosition {
  readonly line: number;
  readonly column: number;
}
export interface ScriptScopeLocations {
  readonly start: ScriptPosition;
  readonly errorSite: ScriptPosition | undefined;
  readonly throwSite: ScriptPosition | undefined;
  readonly errorSitesByName: ReadonlyMap<string, ScriptPosition> | undefined;
  readonly throwSitesByName: ReadonlyMap<string, ScriptPosition> | undefined;
  readonly callSites: ReadonlyMap<string, ScriptPosition> | undefined;
  readonly firstCallSite: ScriptPosition | undefined;
}
export interface ScriptSourceLocations {
  readonly topLevel: ScriptScopeLocations;
  readonly functions: ReadonlyMap<string, ScriptScopeLocations>;
  readonly anonymous: ScriptScopeLocations | undefined;
}
export interface ScriptOrigin {
  readonly filename: string;
  readonly lineOffset: number;
  readonly columnOffset: number;
  readonly wrapperLineOffset: number;
  readonly locations: ScriptSourceLocations | undefined;
}
/** Host identity for one successfully parsed Script, independent of compiled
 * code identity. Eval and dynamic functions inherit the active record. */
export interface ScriptRecord {
  readonly kind: "script";
  readonly realm: ErrorRealm;
  readonly hostDefined: unknown;
  readonly loadedRequests: LoadedModuleRequest[];
  /** Parsed-unit sites, independent of the effective eval/function referrer. */
  readonly templateSites: TemplateSite[];
  /** String-literal values of this parse when its compiled entry is shared by
   * other parses that differ only in those values (see getScriptLiteral). */
  readonly literals: readonly string[];
  readonly origin: ScriptOrigin | undefined;
}
export function createScriptRecord(
  realm: ErrorRealm,
  hostDefined: unknown,
  literals: readonly string[] = [],
  origin?: ScriptOrigin,
): ScriptRecord {
  return {
    kind: "script",
    realm,
    hostDefined,
    loadedRequests: [],
    templateSites: [],
    literals,
    origin,
  };
}
/** A shared compiled entry reads this parse's string-literal values by
 * ordinal. The compiler issues ordinals and values together, so a missing
 * value is an engine invariant violation, never JavaScript-visible. */
export function getScriptLiteral(owner: ScriptRecord, index: number): string {
  const value = owner.literals[index];
  if (value === undefined || index !== Math.trunc(index))
    throw "SCRIPT_LITERAL_INVARIANT";
  return value;
}

export interface ScriptExecutionContext {
  readonly realm: ErrorRealm;
  /** Effective GetActiveScriptOrModule value; builtins/eval preserve the nearest
   * active identity rather than storing the specification's null context fields. */
  readonly scriptOrModule: unknown;
}
export interface StackGuard {
  /** Whether a thrown value is the one the native stack guard throws for a
   * stack overflow. It depends only on the value, never on earlier events. */
  readonly isOverflow: (value: unknown) => boolean;
}
interface QueuedScriptJob {
  job: (() => void) | undefined;
  jobArg: ((value: unknown) => void) | undefined;
  arg: unknown;
  runReaction: ((reaction: PromiseReaction<unknown>) => void) | undefined;
  reaction: PromiseReaction<unknown> | undefined;
  asyncContext: AsyncContextSnapshot;
  execution: ObjectExecutionContext<unknown> | undefined;
  directRealm: ErrorRealm | undefined;
  directContext: ScriptExecutionContext | undefined;
  scriptOrModule: unknown;
  next: QueuedScriptJob | undefined;
}
export interface ScriptJobQueue {
  head: QueuedScriptJob | undefined;
  tail: QueuedScriptJob | undefined;
  size: number;
  draining: boolean;
  /** Single-slot zero-allocation fast path active only inside drainScriptJobs's
   * same-context inner loop when `head === undefined`. */
  fastActive: boolean;
  /** True only while a resumed async continuation is running on the active
   * microtask drain turn (never during an async function's initial synchronous
   * call), allowing primitive awaits to stay inline when the queue is empty. */
  fastInlineAwait: boolean;
  fastHasJob: boolean;
  fastRealm: ErrorRealm | undefined;
  fastContext: ScriptExecutionContext | undefined;
  fastAsyncContext: AsyncContextSnapshot | undefined;
  fastScriptOrModule: unknown;
  fastJobArg: ((value: unknown) => void) | undefined;
  fastArg: unknown;
  fastRunReaction: ((reaction: PromiseReaction<unknown>) => void) | undefined;
  fastReaction: PromiseReaction<unknown> | undefined;
}
export interface AsyncHookDispatcher {
  readonly init: (
    asyncId: number,
    type: string,
    triggerAsyncId: number,
    resource: unknown,
  ) => void;
  readonly before: (asyncId: number) => void;
  readonly after: (asyncId: number) => void;
  readonly destroy: (asyncId: number) => void;
  readonly promiseResolve: (asyncId: number) => void;
}
export interface ScriptAgent {
  readonly pendingAtomicWaits: PendingAtomicWait[];
  /** Host suspension policy for this agent (upgraded to true by worker hosts
   * when an earlier module initializer created the realm with the default). */
  canSuspend: boolean;
  readonly propertyStubCache: ScriptPropertyStubCache;
  /** Stable target flags shared by every realm using this agent. */
  atomicsCapabilities: AtomicCapabilities | undefined;
  weakStorage: WeakStorageService | undefined;
  /** Native host stack guard: a prologue that would cross the stack limit
   * throws a value that identifies itself as an overflow; JavaScript catch
   * boundaries convert it into a RangeError. Absent on hosts without one. */
  stackGuard: StackGuard | undefined;
  readonly keptAlive: unknown[];
  readonly registries: WeakRegistryEntry[];
  activeContext: ScriptExecutionContext | undefined;
  /** Isolate-local host context, independent of the executing Script realm. */
  asyncContext: AsyncContextSnapshot;
  /** Isolate-local monotonic async resource id counter and active execution ids. */
  nextAsyncId: number;
  executionAsyncId: number;
  triggerAsyncId: number;
  executionAsyncResource: unknown;
  asyncHooksActive: boolean;
  asyncHookDispatcher: AsyncHookDispatcher | undefined;
  /** Trace names of the active source execution contexts, innermost at the
   * top of a chain of reusable frames (see SourceCallFrame). Native
   * activation records interleave with them (see activations.ts). */
  readonly executionNameBase: ExecutionNameFrame;
  executionNameTop: ExecutionNameFrame;
  executionContextDepth: number;
  activeTailCallFrame: SourceTailCallFrame | undefined;
  /** Caller-reflection frames of the active source calls, innermost at the
   * top. A visible invocation stores its callee; strict callees and
   * realm/raw-context barriers store undefined, which no caller lookup can
   * match or reveal. Legacy (sloppy ordinary) invocations also store their
   * argument list for the legacy own "arguments" accessor. Native
   * activation records interleave with them (see activations.ts). */
  readonly sourceCallBase: SourceCallFrame;
  sourceCallTop: SourceCallFrame;
  sourceCallDepth: number;
  /** Agent-wide order for asynchronous module dependency completion. */
  moduleAsyncEvaluationCount: number;
  /** Next agent-unique object identity; identities are assigned on demand. */
  nextObjectIdentity: number;
  /** Bounded map from ScriptRecord identity to script origin metadata for stack traces. */
  readonly scriptOrigins: Map<unknown, ScriptOrigin>;
  /** Native script-entry invokers installed by the program host on architectures
   * with compiled script entries (e.g. aarch64), allowing runtime callbacks
   * (Promises, EventEmitter, EventTarget, Array methods, Function.call/apply)
   * to enter compiled script entries directly without allocating argument lists. */
  invokeScriptEntry:
    | ((
        entry: ObjectScriptCall<unknown>,
        callee: unknown,
        receiver: unknown,
        count: number,
        first: unknown,
        second: unknown,
      ) => unknown)
    | undefined;
  invokeScriptEntry1:
    | ((
        entry: ObjectScriptCall<unknown>,
        callee: unknown,
        receiver: unknown,
        first: unknown,
      ) => unknown)
    | undefined;
  invokeScriptEntry2:
    | ((
        entry: ObjectScriptCall<unknown>,
        callee: unknown,
        receiver: unknown,
        first: unknown,
        second: unknown,
      ) => unknown)
    | undefined;
  invokeWideScriptEntry:
    | ((
        entry: ObjectScriptCall<unknown>,
        callee: unknown,
        receiver: unknown,
        count: number,
        first: unknown,
        second: unknown,
        third: unknown,
        fourth: unknown,
        fifth: unknown,
        sixth: unknown,
      ) => unknown)
    | undefined;
  invokeListScriptEntry:
    | ((
        entry: ObjectScriptCall<unknown>,
        callee: unknown,
        receiver: unknown,
        newTarget: unknown,
        args: readonly unknown[],
      ) => unknown)
    | undefined;
  readonly jobs: ScriptJobQueue;
}
/** Reusable caller-reflection frame. Frames form a chain from the agent's
 * base frame that grows on demand and is cleared on every exit, so entering
 * and leaving a call writes record fields instead of list slots, and
 * returned callees and argument lists stay collectable. */
export interface SourceCallFrame {
  callee: unknown;
  legacyArguments: readonly unknown[] | undefined;
  argumentCount: number;
  firstArgument: unknown;
  secondArgument: unknown;
  /** The innermost native activation record when this frame was pushed. */
  nativeTop: number;
  readonly previous: SourceCallFrame | undefined;
  next: SourceCallFrame | undefined;
}
/** Reusable execution-context trace-name frame, chained like SourceCallFrame. */
export interface ExecutionNameFrame {
  name: string | undefined;
  scriptOrModule: unknown;
  nativeTop: number;
  readonly previous: ExecutionNameFrame | undefined;
  next: ExecutionNameFrame | undefined;
}
export interface ExecutionTraceFrame {
  readonly name: string;
  readonly scriptOrModule: unknown;
}
function sourceCallFrame(
  previous: SourceCallFrame | undefined,
): SourceCallFrame {
  return {
    callee: undefined,
    legacyArguments: undefined,
    argumentCount: -1,
    firstArgument: undefined,
    secondArgument: undefined,
    nativeTop: 0,
    previous,
    next: undefined,
  };
}
function executionNameFrame(
  previous: ExecutionNameFrame | undefined,
): ExecutionNameFrame {
  return {
    name: undefined,
    scriptOrModule: undefined,
    nativeTop: 0,
    previous,
    next: undefined,
  };
}
export function createScriptAgent(canSuspend: boolean = false): ScriptAgent {
  const sourceCallBase = sourceCallFrame(undefined),
    executionNameBase = executionNameFrame(undefined);
  return {
    pendingAtomicWaits: [],
    canSuspend,
    propertyStubCache: createScriptPropertyStubCache(),
    atomicsCapabilities: undefined,
    weakStorage: undefined,
    stackGuard: undefined,
    keptAlive: [],
    registries: [],
    activeContext: undefined,
    asyncContext: { value: undefined },
    nextAsyncId: 2,
    executionAsyncId: 0,
    triggerAsyncId: 0,
    executionAsyncResource: undefined,
    asyncHooksActive: false,
    asyncHookDispatcher: undefined,
    executionNameBase,
    executionNameTop: executionNameBase,
    executionContextDepth: 0,
    activeTailCallFrame: undefined,
    sourceCallBase,
    sourceCallTop: sourceCallBase,
    sourceCallDepth: 0,
    moduleAsyncEvaluationCount: 0,
    nextObjectIdentity: 1,
    scriptOrigins: new Map<unknown, ScriptOrigin>(),
    invokeScriptEntry: undefined,
    invokeScriptEntry1: undefined,
    invokeScriptEntry2: undefined,
    invokeWideScriptEntry: undefined,
    invokeListScriptEntry: undefined,
    jobs: {
      head: undefined,
      tail: undefined,
      size: 0,
      draining: false,
      fastActive: false,
      fastInlineAwait: false,
      fastHasJob: false,
      fastRealm: undefined,
      fastContext: undefined,
      fastAsyncContext: undefined,
      fastScriptOrModule: undefined,
      fastJobArg: undefined,
      fastArg: undefined,
      fastRunReaction: undefined,
      fastReaction: undefined,
    },
  };
}
const maxScriptOrigins = 1024;
export function registerScriptOrigin(
  agent: ScriptAgent,
  scriptOrModule: unknown,
  origin: ScriptOrigin,
): void {
  const origins = agent.scriptOrigins;
  origins.delete(scriptOrModule);
  origins.set(scriptOrModule, origin);
  while (origins.size > maxScriptOrigins) {
    let oldest: unknown;
    let found = false;
    for (const [candidate, unused] of origins) {
      if (unused === undefined) throw "SCRIPT_ORIGIN_CACHE_INVARIANT";
      oldest = candidate;
      found = true;
      break;
    }
    if (!found) break;
    origins.delete(oldest);
  }
}
export function lookupScriptOrigin(
  agent: ScriptAgent,
  scriptOrModule: unknown,
): ScriptOrigin | undefined {
  if (scriptOrModule === undefined || agent.scriptOrigins.size === 0)
    return undefined;
  return agent.scriptOrigins.get(scriptOrModule);
}
/** Track the visible caller. Hidden frames can share the nearest barrier.
 * Pair every entry with `exitSourceCall` in a finally block. */
export function enterSourceCall(
  agent: ScriptAgent,
  visibleCallee: unknown,
  legacyArguments: readonly unknown[] | undefined = undefined,
): number {
  const top = agent.sourceCallTop;
  const depth = agent.sourceCallDepth;
  const nativeTop = activationTop();
  // A hidden frame directly inside another hides nothing more.
  if (
    visibleCallee === undefined &&
    legacyArguments === undefined &&
    top.callee === undefined &&
    top.nativeTop === nativeTop
  )
    return depth;
  const reused = top.next,
    frame = reused === undefined ? sourceCallFrame(top) : reused;
  if (reused === undefined) top.next = frame;
  frame.callee = visibleCallee;
  frame.legacyArguments = legacyArguments;
  frame.nativeTop = nativeTop;
  agent.sourceCallTop = frame;
  agent.sourceCallDepth = depth + 1;
  return depth;
}
export function enterRegisterSourceCall(
  agent: ScriptAgent,
  visibleCallee: unknown,
  argumentCount: number,
  firstArgument: unknown,
  secondArgument: unknown,
): number {
  const depth = enterSourceCall(agent, visibleCallee);
  if (argumentCount >= 0) {
    const frame = agent.sourceCallTop;
    frame.argumentCount = argumentCount;
    frame.firstArgument = firstArgument;
    frame.secondArgument = secondArgument;
  }
  return depth;
}
export function exitSourceCall(agent: ScriptAgent, depth: number): void {
  // Clearing keeps returned callees collectable once their invocation ends.
  while (agent.sourceCallDepth > depth) {
    const frame = agent.sourceCallTop,
      previous = frame.previous;
    if (previous === undefined) throw "SOURCE_CALL_FRAME_INVARIANT";
    frame.callee = undefined;
    frame.legacyArguments = undefined;
    if (frame.argumentCount >= 0) {
      frame.argumentCount = -1;
      frame.firstArgument = undefined;
      frame.secondArgument = undefined;
    }
    agent.sourceCallTop = previous;
    agent.sourceCallDepth = agent.sourceCallDepth - 1;
  }
}
/** A position in the source-call chain: heap frames and native activation
 * records of entries called with actual operands, innermost first. */
interface SourceCallCursor {
  frame: SourceCallFrame;
  record: number;
  /** The current entry: a native record, else 0 and a heap frame. */
  native: number;
  heap: SourceCallFrame | undefined;
}
function sourceCallCursor(agent: ScriptAgent): SourceCallCursor {
  return {
    frame: agent.sourceCallTop,
    record: activationTop(),
    native: 0,
    heap: undefined,
  };
}
/** Move to the next older entry; false past the outermost. */
function nextSourceCall(cursor: SourceCallCursor): boolean {
  let record = cursor.record;
  while (record !== 0 && activationKind(record) === 0)
    record = activationPrevious(record);
  const frame = cursor.frame,
    previous = frame.previous;
  if (previous === undefined && record === 0) return false;
  if (
    previous !== undefined &&
    (record === 0 || youngerThanActivation(frame.nativeTop, record))
  ) {
    cursor.native = 0;
    cursor.heap = frame;
    cursor.frame = previous;
    cursor.record = record;
  } else {
    cursor.native = record;
    cursor.heap = undefined;
    cursor.record = activationPrevious(record);
  }
  return true;
}
/** The register entry of a native record's callee (an object identity
 * witness supplies the realm-independent object view). */
function activationEntry(
  record: number,
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): ObjectRegisterEntry<unknown> | undefined {
  const callee = viewObjectValue(activationCallee(record), witness);
  return callee === undefined
    ? undefined
    : callee.internalRareSlots?.internalRegisterCall;
}
/** The identity the current entry exposes to caller reflection: a visible
 * callee, or undefined for strict callees and barriers. */
function visibleEntryCallee(
  cursor: SourceCallCursor,
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): unknown {
  const heap = cursor.heap;
  if (heap !== undefined) return heap.callee;
  const record = cursor.native;
  const entry = activationEntry(record, witness);
  return entry === undefined || entry.cold.callerPolicy === "opaque"
    ? undefined
    : activationCallee(record);
}
/** The visible source function that invoked the innermost active `callee`,
 * or undefined when it was not invoked or its caller is hidden. */
export function visibleSourceCaller(
  agent: ScriptAgent,
  callee: OrdinaryObject<ScriptPropertyKey, unknown>,
): unknown {
  // The outermost entry has no caller.
  const cursor = sourceCallCursor(agent);
  if (!nextSourceCall(cursor)) return undefined;
  for (;;) {
    const current = visibleEntryCallee(cursor, callee);
    if (!nextSourceCall(cursor)) return undefined;
    if (current === callee) return visibleEntryCallee(cursor, callee);
  }
}
/** The argument list of the innermost active legacy invocation of `callee`,
 * or undefined when it is not executing. */
export function activeSourceArguments(
  agent: ScriptAgent,
  callee: OrdinaryObject<ScriptPropertyKey, unknown>,
): readonly unknown[] | undefined {
  const cursor = sourceCallCursor(agent);
  while (nextSourceCall(cursor)) {
    if (visibleEntryCallee(cursor, callee) !== callee) continue;
    const frame = cursor.heap;
    if (frame === undefined) {
      const record = cursor.native,
        count = activationArgumentCount(record);
      const actuals: unknown[] = [];
      for (let index = 0; index < count; index++)
        actuals.push(activationArgument(record, index));
      return actuals;
    }
    if (frame.argumentCount < 0) return frame.legacyArguments;
    if (frame.argumentCount === 0) return [];
    if (frame.argumentCount === 1) return [frame.firstArgument];
    return [frame.firstArgument, frame.secondArgument];
  }
  return undefined;
}
/** Trace frames of the active source execution contexts, innermost first:
 * heap name frames merged with native records of entries called with
 * actual operands (named by their callee's register entry). */
export function activeExecutionFrames(
  agent: ScriptAgent,
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): ExecutionTraceFrame[] {
  const frames: ExecutionTraceFrame[] = [];
  let frame = agent.executionNameTop,
    record = activationTop();
  for (;;) {
    while (record !== 0 && activationKind(record) === 0)
      record = activationPrevious(record);
    const previous = frame.previous;
    if (previous === undefined && record === 0) return frames;
    if (
      previous !== undefined &&
      (record === 0 || youngerThanActivation(frame.nativeTop, record))
    ) {
      const name = frame.name;
      if (name !== undefined)
        frames.push({ name, scriptOrModule: frame.scriptOrModule });
      frame = previous;
    } else {
      const entry = activationEntry(record, witness);
      if (entry !== undefined)
        frames.push({
          name: entry.cold.traceName,
          scriptOrModule: entry.context.scriptOrModule,
        });
      record = activationPrevious(record);
    }
  }
}
export function activeExecutionNames(
  agent: ScriptAgent,
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): string[] {
  const frames = activeExecutionFrames(agent, witness);
  const names: string[] = [];
  for (const frame of frames) names.push(frame.name);
  return names;
}

/** Reuse the named frame while a same-Script register entry executes inline. */
export function enterExecutionName(
  agent: ScriptAgent,
  name: string,
  scriptOrModule?: unknown,
): ExecutionNameFrame {
  const top = agent.executionNameTop;
  const reused = top.next;
  const frame = reused === undefined ? executionNameFrame(top) : reused;
  if (reused === undefined) top.next = frame;
  frame.name = name;
  frame.scriptOrModule = scriptOrModule;
  frame.nativeTop = activationTop();
  agent.executionNameTop = frame;
  return top;
}
export function leaveExecutionName(
  agent: ScriptAgent,
  previous: ExecutionNameFrame,
): void {
  agent.executionNameTop.name = undefined;
  agent.executionNameTop.scriptOrModule = undefined;
  agent.executionNameTop = previous;
}
/** The agent state `enterScriptContext` replaced, for `leaveScriptContext`. */
export interface ScriptContextFrame {
  readonly previous: ScriptExecutionContext | undefined;
  readonly depth: number;
}
/** runScriptContext's entry half, for runtime-compiled entries that run their
 * body inline: `const frame = enterScriptContext(agent, context); try { body }
 * finally { leaveScriptContext(agent, frame); }` is runScriptContext exactly.
 * Inline bodies call runtime helpers directly instead of through captures. */
export function enterScriptContext(
  agent: ScriptAgent,
  context: ScriptExecutionContext,
): ScriptContextFrame {
  const frame: ScriptContextFrame = {
    previous: agent.activeContext,
    depth: agent.executionContextDepth,
  };
  agent.executionContextDepth = frame.depth + 1;
  agent.activeContext = context;
  return frame;
}
export function leaveScriptContext(
  agent: ScriptAgent,
  frame: ScriptContextFrame,
): void {
  agent.executionContextDepth = frame.depth;
  agent.activeContext = frame.previous;
}
export function runScriptContext<Value>(
  agent: ScriptAgent,
  context: ScriptExecutionContext,
  action: () => Value,
): Value {
  const previous = agent.activeContext;
  const depth = agent.executionContextDepth;
  agent.executionContextDepth = depth + 1;
  agent.activeContext = context;
  try {
    return action();
  } finally {
    agent.executionContextDepth = depth;
    agent.activeContext = previous;
  }
}
/** Whether a built-in bound to `realm` runs in the active context as is. */
export function activeInRealm(agent: ScriptAgent, realm: ErrorRealm): boolean {
  const active = agent.activeContext;
  return active !== undefined && active.realm === realm;
}
/** A built-in bound to `realm` runs in the active context when that context
 * belongs to the realm. Callers without an active context enter `fallback`,
 * and callers from another realm enter the realm's own context. */
export function runRealmBoundCall(
  agent: ScriptAgent,
  realm: ErrorRealm,
  fallback: ScriptExecutionContext,
  action: () => unknown,
): unknown {
  const active = agent.activeContext ?? fallback;
  return active.realm === realm
    ? runScriptContext<unknown>(agent, active, action)
    : realm.executionContext.run(action);
}
export function enqueueScriptJob(
  agent: ScriptAgent,
  job: () => void,
  execution: ObjectExecutionContext<unknown> | undefined,
): void {
  enqueueScriptJobWithContext(agent, job, execution, agent.asyncContext);
}

function flushFastJob(queue: ScriptJobQueue): void {
  if (!queue.fastHasJob) return;
  queue.fastHasJob = false;
  const asyncContext = queue.fastAsyncContext;
  if (asyncContext === undefined) return;
  const fastReact = queue.fastReaction;
  const node: QueuedScriptJob = {
    job: undefined,
    jobArg: fastReact === undefined ? queue.fastJobArg : undefined,
    arg: fastReact === undefined ? queue.fastArg : undefined,
    runReaction: fastReact !== undefined ? queue.fastRunReaction : undefined,
    reaction: fastReact,
    asyncContext,
    execution: undefined,
    directRealm: queue.fastRealm,
    directContext: queue.fastContext,
    scriptOrModule: queue.fastScriptOrModule,
    next: undefined,
  };
  queue.fastArg = undefined;
  queue.fastReaction = undefined;
  const tail = queue.tail;
  if (tail === undefined) queue.head = node;
  else tail.next = node;
  queue.tail = node;
}

function allocScriptJobNode(
  queue: ScriptJobQueue,
  job: (() => void) | undefined,
  jobArg: ((value: unknown) => void) | undefined,
  arg: unknown,
  runReaction: ((reaction: PromiseReaction<unknown>) => void) | undefined,
  reaction: PromiseReaction<unknown> | undefined,
  asyncContext: AsyncContextSnapshot,
  execution: ObjectExecutionContext<unknown> | undefined,
  directRealm: ErrorRealm | undefined,
  directContext: ScriptExecutionContext | undefined,
  scriptOrModule: unknown,
): void {
  if (queue.fastHasJob) flushFastJob(queue);
  const node: QueuedScriptJob = {
    job,
    jobArg,
    arg,
    runReaction,
    reaction,
    asyncContext,
    execution,
    directRealm,
    directContext,
    scriptOrModule,
    next: undefined,
  };
  const tail = queue.tail;
  if (tail === undefined) queue.head = node;
  else tail.next = node;
  queue.tail = node;
  queue.size++;
}

export function enqueueScriptJobWithContext(
  agent: ScriptAgent,
  job: () => void,
  execution: ObjectExecutionContext<unknown> | undefined,
  asyncContext: AsyncContextSnapshot,
): void {
  const active = agent.activeContext;
  allocScriptJobNode(
    agent.jobs,
    job,
    undefined,
    undefined,
    undefined,
    undefined,
    asyncContext,
    execution,
    undefined,
    undefined,
    active === undefined ? undefined : active.scriptOrModule,
  );
}
export function enqueueScriptJobDirect(
  agent: ScriptAgent,
  job: () => void,
  realm: ErrorRealm,
  asyncContext: AsyncContextSnapshot,
): void {
  const active = agent.activeContext;
  allocScriptJobNode(
    agent.jobs,
    job,
    undefined,
    undefined,
    undefined,
    undefined,
    asyncContext,
    undefined,
    realm,
    active !== undefined && active.realm === realm ? active : undefined,
    active === undefined ? undefined : active.scriptOrModule,
  );
}
export function enqueueScriptJobDirectArg(
  agent: ScriptAgent,
  jobArg: (value: unknown) => void,
  arg: unknown,
  realm: ErrorRealm,
  asyncContext: AsyncContextSnapshot,
): void {
  const active = agent.activeContext;
  const queue = agent.jobs;
  if (
    queue.fastActive &&
    !queue.fastHasJob &&
    queue.head === undefined &&
    realm === queue.fastRealm &&
    asyncContext === queue.fastAsyncContext &&
    active === queue.fastContext
  ) {
    queue.fastHasJob = true;
    if (queue.fastJobArg !== jobArg) queue.fastJobArg = jobArg;
    queue.fastArg = arg;
    queue.fastReaction = undefined;
    queue.size++;
    return;
  }
  allocScriptJobNode(
    queue,
    undefined,
    jobArg,
    arg,
    undefined,
    undefined,
    asyncContext,
    undefined,
    realm,
    active !== undefined && active.realm === realm ? active : undefined,
    active === undefined ? undefined : active.scriptOrModule,
  );
}
/** Queue a promise reaction with the realm of its handler, or without a realm
 * when it has no script handler. */
export function enqueueScriptReaction(
  agent: ScriptAgent,
  runReaction: (reaction: PromiseReaction<unknown>) => void,
  reaction: PromiseReaction<unknown>,
  realm: ErrorRealm | undefined,
  asyncContext: AsyncContextSnapshot,
): void {
  const active = agent.activeContext;
  const queue = agent.jobs;
  if (
    realm !== undefined &&
    queue.fastActive &&
    !queue.fastHasJob &&
    queue.head === undefined &&
    realm === queue.fastRealm &&
    asyncContext === queue.fastAsyncContext &&
    active === queue.fastContext
  ) {
    queue.fastHasJob = true;
    if (queue.fastRunReaction !== runReaction)
      queue.fastRunReaction = runReaction;
    queue.fastReaction = reaction;
    queue.fastArg = undefined;
    queue.size++;
    return;
  }
  allocScriptJobNode(
    queue,
    undefined,
    undefined,
    undefined,
    runReaction,
    reaction,
    asyncContext,
    undefined,
    realm,
    active !== undefined && active.realm === realm ? active : undefined,
    active === undefined ? undefined : active.scriptOrModule,
  );
}
/** Run whichever kind of work a queued job holds. */
function runQueuedWork(
  job: (() => void) | undefined,
  jobArg: ((value: unknown) => void) | undefined,
  arg: unknown,
  runReaction: ((reaction: PromiseReaction<unknown>) => void) | undefined,
  reaction: PromiseReaction<unknown> | undefined,
): void {
  if (runReaction !== undefined && reaction !== undefined)
    runReaction(reaction);
  else if (jobArg !== undefined) jobArg(arg);
  else if (job !== undefined) job();
}
/** Host checkpoint only: active Script executions keep their targets alive. */
export function clearKeptObjects(agent: ScriptAgent): void {
  if (agent.activeContext === undefined) {
    if (agent.keptAlive.length !== 0) agent.keptAlive.length = 0;
    if (agent.registries.length !== 0)
      enqueueFinalizationCleanupJobs(agent, enqueueScriptJob);
  }
}
export function drainScriptJobs(
  agent: ScriptAgent,
  reportError: (error: unknown) => void,
  checkpoint?: () => void,
  rethrowFatalAbort: boolean = false,
): number {
  const queue = agent.jobs;
  if (agent.activeContext !== undefined || queue.draining) return 0;
  clearKeptObjects(agent);
  if (queue.size === 0) return 0;
  queue.draining = true;
  let count = 0;
  const drainNativeTop = activationTop();
  try {
    for (;;) {
      const node = queue.head;
      if (node === undefined) break;
      queue.head = node.next;
      if (queue.head === undefined) queue.tail = undefined;
      queue.size--;
      const job = node.job;
      const jobArg = node.jobArg;
      const arg = node.arg;
      const runReaction = node.runReaction;
      const reaction = node.reaction;
      const jobAsyncContext = node.asyncContext;
      const execution = node.execution;
      const directRealm = node.directRealm;
      const directContext = node.directContext;
      const scriptOrModule = node.scriptOrModule;
      node.next = undefined;

      const previous = agent.asyncContext;
      agent.asyncContext = jobAsyncContext;
      if (directRealm !== undefined) {
        const top = agent.executionNameTop,
          reused = top.next,
          named = reused === undefined ? executionNameFrame(top) : reused;
        if (reused === undefined) top.next = named;
        named.name = "";
        named.scriptOrModule = scriptOrModule;
        named.nativeTop = drainNativeTop;
        agent.executionNameTop = named;
        const previousContext: ScriptExecutionContext | undefined =
          agent.activeContext;
        const depth = agent.executionContextDepth;
        agent.executionContextDepth = depth + 1;
        const activeDrainContext: ScriptExecutionContext =
          directContext !== undefined
            ? directContext
            : {
                realm: directRealm,
                scriptOrModule,
              };
        agent.activeContext = activeDrainContext;
        const canFastArg =
          checkpoint === undefined && agent.keptAlive.length === 0;
        if (canFastArg) {
          queue.fastRealm = directRealm;
          queue.fastContext = activeDrainContext;
          queue.fastAsyncContext = jobAsyncContext;
          queue.fastScriptOrModule = scriptOrModule;
          queue.fastActive = true;
        }
        try {
          if (runReaction !== undefined && reaction !== undefined)
            runReaction(reaction);
          else if (jobArg !== undefined) jobArg(arg);
          else if (job !== undefined) job();
          count++;
          while (checkpoint === undefined && agent.keptAlive.length === 0) {
            if (queue.fastHasJob) {
              queue.fastHasJob = false;
              queue.size--;
              const nextReact = queue.fastReaction;
              if (nextReact !== undefined) {
                const nextRunReact = queue.fastRunReaction;
                queue.fastReaction = undefined;
                if (nextRunReact !== undefined) nextRunReact(nextReact);
              } else {
                const nextFn = queue.fastJobArg;
                const nextA = queue.fastArg;
                queue.fastArg = undefined;
                if (nextFn !== undefined) nextFn(nextA);
              }
              count++;
              continue;
            }
            const next = queue.head;
            if (
              next === undefined ||
              next.directRealm !== directRealm ||
              next.directContext !== directContext ||
              next.asyncContext !== jobAsyncContext ||
              next.scriptOrModule !== scriptOrModule
            )
              break;
            queue.head = next.next;
            if (queue.head === undefined) queue.tail = undefined;
            queue.size--;
            const nextRunReaction = next.runReaction;
            const nextReaction = next.reaction;
            const nextJobArg = next.jobArg;
            const nextArg = next.arg;
            const nextJob = next.job;
            next.next = undefined;
            if (nextRunReaction !== undefined && nextReaction !== undefined)
              nextRunReaction(nextReaction);
            else if (nextJobArg !== undefined) nextJobArg(nextArg);
            else if (nextJob !== undefined) nextJob();
            count++;
          }
        } catch (error) {
          count++;
          if (
            rethrowFatalAbort &&
            isEngineAbort(directRealm, error) &&
            !isUnsupportedExecutionAbort(error)
          )
            throw error;
          let reported: unknown = error,
            aborted = false;
          try {
            reported = rejectEngineAbort(directRealm, error);
          } catch {
            aborted = true;
          }
          if (!aborted) reportError(reported);
        } finally {
          if (queue.fastHasJob) flushFastJob(queue);
          queue.fastActive = false;
          queue.fastJobArg = undefined;
          queue.fastArg = undefined;
          queue.fastRunReaction = undefined;
          queue.fastReaction = undefined;
          queue.fastRealm = undefined;
          queue.fastContext = undefined;
          queue.fastAsyncContext = undefined;
          queue.fastScriptOrModule = undefined;
          agent.executionContextDepth = depth;
          agent.activeContext = previousContext;
          named.name = undefined;
          named.scriptOrModule = undefined;
          agent.executionNameTop = top;
          agent.asyncContext = previous;
          if (agent.keptAlive.length !== 0 || agent.registries.length !== 0) {
            clearKeptObjects(agent);
          }
          if (checkpoint !== undefined) checkpoint();
        }
        continue;
      }
      try {
        if (execution === undefined) {
          // Jobs run outside Script, so there is no context to replace.
          runQueuedWork(job, jobArg, arg, runReaction, reaction);
        } else {
          const invoke = (): unknown => {
            const active = agent.activeContext;
            if (active === undefined) {
              runQueuedWork(job, jobArg, arg, runReaction, reaction);
              return undefined;
            }
            return runScriptContext<unknown>(
              agent,
              {
                realm: active.realm,
                scriptOrModule,
              },
              (): unknown => {
                runQueuedWork(job, jobArg, arg, runReaction, reaction);
                return undefined;
              },
            );
          };
          execution.run(invoke);
        }
      } catch (error) {
        // An engine abort ends the job's realm as unsupported, like other engine
        // limits, and is not a JavaScript job error; a stack overflow is
        // reported as its RangeError. Without a realm, hosts receive the value.
        const getRealm =
          execution === undefined ? undefined : execution.getRealm;
        const jobRealm = getRealm === undefined ? undefined : getRealm();
        let reported: unknown = error,
          aborted = false;
        if (jobRealm !== undefined) {
          if (
            rethrowFatalAbort &&
            isEngineAbort(jobRealm, error) &&
            !isUnsupportedExecutionAbort(error)
          )
            throw error;
          try {
            reported = rejectEngineAbort(jobRealm, error);
          } catch {
            aborted = true;
          }
        }
        if (!aborted) reportError(reported);
      } finally {
        agent.asyncContext = previous;
        if (agent.keptAlive.length !== 0 || agent.registries.length !== 0) {
          clearKeptObjects(agent);
        }
        // Hosts may publish owner-local event completions between jobs, even
        // when a running job keeps the FIFO queue nonempty. Never inside Script.
        if (checkpoint !== undefined) checkpoint();
      }
      count++;
    }
  } finally {
    queue.draining = false;
  }
  return count;
}

/** The execution context of a source function created now: the active
 * context when it belongs to `realm`, shared so that native call sites
 * compare one identity (an equal record of another identity only misses
 * that fast path), else a new record for the realm and the active Script or
 * module. */
export function functionExecutionContext(
  realm: ErrorRealm,
): ScriptExecutionContext {
  const active = realm.agent.activeContext;
  if (active !== undefined && active.realm === realm) return active;
  return {
    realm,
    scriptOrModule: active === undefined ? undefined : active.scriptOrModule,
  };
}
/** Source functions retain their definition-time Script/module; built-ins use
 * the realm context, which preserves the caller's active Script/module. */
export function createSourceExecutionContext(
  realm: ErrorRealm,
  traceName: string = "",
  callerBarrier: boolean = true,
): ObjectExecutionContext<unknown> {
  const agent = realm.agent;
  const context = functionExecutionContext(realm);
  if (traceName === "" && !callerBarrier) {
    const cached = realm.cachedAnonymousExecution;
    if (cached !== undefined && realm.cachedAnonymousContextKey === context)
      return cached;
    const created: ObjectExecutionContext<unknown> = {
      getRealm: (): ErrorRealm => realm,
      run: (action): unknown => {
        const top = agent.executionNameTop,
          reused = top.next,
          named = reused === undefined ? executionNameFrame(top) : reused;
        if (reused === undefined) top.next = named;
        named.name = "";
        named.scriptOrModule = context.scriptOrModule;
        named.nativeTop = activationTop();
        agent.executionNameTop = named;
        try {
          return runScriptContext<unknown>(agent, context, action);
        } finally {
          named.name = undefined;
          named.scriptOrModule = undefined;
          agent.executionNameTop = top;
        }
      },
      call: (implementation, receiver, args): unknown => {
        const top = agent.executionNameTop,
          reused = top.next,
          named = reused === undefined ? executionNameFrame(top) : reused;
        if (reused === undefined) top.next = named;
        named.name = "";
        named.scriptOrModule = context.scriptOrModule;
        named.nativeTop = activationTop();
        agent.executionNameTop = named;
        const previous = agent.activeContext;
        const depth = agent.executionContextDepth;
        agent.executionContextDepth = depth + 1;
        agent.activeContext = context;
        try {
          return implementation(receiver, args);
        } finally {
          agent.executionContextDepth = depth;
          agent.activeContext = previous;
          named.name = undefined;
          named.scriptOrModule = undefined;
          agent.executionNameTop = top;
        }
      },
    };
    realm.cachedAnonymousContextKey = context;
    realm.cachedAnonymousExecution = created;
    return created;
  }
  return {
    getRealm: (): ErrorRealm => realm,
    run: (action): unknown => {
      const top = agent.executionNameTop,
        reused = top.next,
        named = reused === undefined ? executionNameFrame(top) : reused;
      if (reused === undefined) top.next = named;
      named.name = traceName;
      named.scriptOrModule = context.scriptOrModule;
      named.nativeTop = activationTop();
      agent.executionNameTop = named;
      // Raw class and suspended-body drivers form a caller privacy barrier.
      const barrier = callerBarrier ? enterSourceCall(agent, undefined) : -1;
      try {
        return runScriptContext<unknown>(agent, context, action);
      } finally {
        named.name = undefined;
        named.scriptOrModule = undefined;
        agent.executionNameTop = top;
        if (barrier >= 0) exitSourceCall(agent, barrier);
      }
    },
    call: (implementation, receiver, args): unknown => {
      const top = agent.executionNameTop,
        reused = top.next,
        named = reused === undefined ? executionNameFrame(top) : reused;
      if (reused === undefined) top.next = named;
      named.name = traceName;
      named.scriptOrModule = context.scriptOrModule;
      named.nativeTop = activationTop();
      agent.executionNameTop = named;
      const barrier = callerBarrier ? enterSourceCall(agent, undefined) : -1;
      const previous = agent.activeContext;
      const depth = agent.executionContextDepth;
      agent.executionContextDepth = depth + 1;
      agent.activeContext = context;
      try {
        return implementation(receiver, args);
      } finally {
        agent.executionContextDepth = depth;
        agent.activeContext = previous;
        named.name = undefined;
        named.scriptOrModule = undefined;
        agent.executionNameTop = top;
        if (barrier >= 0) exitSourceCall(agent, barrier);
      }
    },
  };
}

/** Realm metadata for an invocation that manages its own context boundary. */
export function createFunctionRealmContext(
  realm: ErrorRealm,
): ObjectExecutionContext<unknown> {
  return {
    getRealm: (): ErrorRealm => realm,
    run: (action): unknown => action(),
    call: (implementation, receiver, args): unknown =>
      implementation(receiver, args),
  };
}
