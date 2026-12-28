import {
  nativeIdentityGcObserverActiveOffset,
  nativeIdentityGcRecordBytes,
  nativeIdentityGcRingOffset,
  nativeIdentityGcRingSlots,
  nativeIdentityGcWindowBytes,
  nativeIdentityGcWriteSeqOffset,
} from "@tint/abi/host";
import {
  allocOrdinaryObject0,
  bigIntToString,
  builtinFunction,
  builtinProperty,
  builtinRegisterFunction,
  callObjectValue,
  callObjectValueOrThrow,
  callRegisterObjectValue,
  callWideRegisterObjectValue,
  createCallableObject,
  createDataProperty,
  createObject,
  createRuntimeError,
  deleteScriptMap,
  enqueueScriptJob,
  ensureColdSlots,
  ensureRareSlots,
  exoticSlots,
  getProperty,
  isArrayValue,
  isCallableObject,
  markWebEventTrusted,
  newPromiseCapability,
  numberValue,
  objectFlagExtensible,
  readGeneralSlot,
  readPropertyValueSlot,
  registeredSymbol,
  rejectUnsupportedExecution,
  deleteScriptMapString,
  scriptMapGet,
  symbolDescriptiveString,
  viewBigIntValue,
  viewObjectValue,
  viewSymbolValue,
  wellKnownSymbol,
  type AsyncHookDispatcher,
  type ErrorRealm,
  type ObjectHooks,
  type ObjectRegisterCall,
  type ObjectScriptCall,
  type OrdinaryObject,
  type ScriptExecutionContext,
  type ScriptMap,
  type ScriptPropertyKey,
} from "@tint/js-runtime/objects";
import type {
  EventLoop,
  EventLoopHandle,
  EventLoopImmediateRecord,
} from "../event-loop.ts";
import type { ReactorEventLoop } from "../event-loop-reactor.ts";
import {
  installNodeEventEmitterEmitFactory,
  installNodeEventTrusted,
  installNodeScheduling,
  installNodeTimingScheduling,
  processWarningDispatch,
  processWarningEmitter,
} from "./scheduling.ts";
import {
  eventLoopGlobalClearImmediate,
  eventLoopGlobalClearInterval,
  eventLoopGlobalClearTimeout,
  eventLoopGlobalQueueMicrotask,
  eventLoopGlobalSetImmediate,
  eventLoopGlobalSetInterval,
  eventLoopGlobalSetTimeout,
} from "./event-loop-global-names.ts";

type ScriptObject = OrdinaryObject<ScriptPropertyKey, unknown>;
type ScriptCall = (receiver: unknown, args: readonly unknown[]) => unknown;
type TimerKind = "timeout" | "interval" | "immediate";

interface AsyncContextCell {
  readonly value: unknown;
}

const emptyArgs: readonly unknown[] = [];

const flagImmediate = 1;
const flagInterval = 2;
const flagReferenced = 4;
const flagClosed = 8;
const flagIndexedById = 16;

const timerTagShift = 13;
const timerTagMax = 262143;
const timerTagMin = -262143;
const timerTagOverflow = -262144;
const timerFlagMask = (1 << timerTagShift) - 1;

const slabShift = 8;
const slabSize = 256;
const slabMask = 255;

interface TimerSlab {
  readonly id: Float64Array;
  readonly asyncId: Float64Array;
  readonly triggerAsyncId: Float64Array;
  readonly flags: Uint8Array;
  readonly delay: Float64Array;
  readonly timer: Int32Array;
  readonly fn: (ScriptObject | undefined)[];
  readonly handle: (ScriptObject | undefined)[];
  args: (readonly unknown[] | undefined)[] | undefined;
  ctx: (AsyncContextCell | undefined)[] | undefined;
  immediate: (EventLoopImmediateRecord | undefined)[] | undefined;
}

function createSlab(): TimerSlab {
  const fn: (ScriptObject | undefined)[] = [];
  const handle: (ScriptObject | undefined)[] = [];
  for (let i = 0; i < slabSize; i++) {
    fn.push(undefined);
    handle.push(undefined);
  }
  return {
    id: new Float64Array(slabSize),
    asyncId: new Float64Array(slabSize),
    triggerAsyncId: new Float64Array(slabSize),
    flags: new Uint8Array(slabSize),
    delay: new Float64Array(slabSize),
    timer: new Int32Array(slabSize),
    fn,
    handle,
    args: undefined,
    ctx: undefined,
    immediate: undefined,
  };
}

function createSlabArgs(): (readonly unknown[] | undefined)[] {
  const arr: (readonly unknown[] | undefined)[] = [];
  for (let i = 0; i < slabSize; i++) arr.push(undefined);
  return arr;
}

function createSlabCtx(): (AsyncContextCell | undefined)[] {
  const arr: (AsyncContextCell | undefined)[] = [];
  for (let i = 0; i < slabSize; i++) arr.push(undefined);
  return arr;
}

function createSlabImmediate(): (EventLoopImmediateRecord | undefined)[] {
  const arr: (EventLoopImmediateRecord | undefined)[] = [];
  for (let i = 0; i < slabSize; i++) arr.push(undefined);
  return arr;
}

export interface NativeGcTraceHost {
  domain(): number;
  readWord(address: number, byteLength: number, offset: number): number;
  writeWord(
    address: number,
    byteLength: number,
    offset: number,
    value: number,
  ): number;
}

let activeGcDrain: (() => void) | undefined = undefined;

export function drainPendingGcEntries(): void {
  const fn = activeGcDrain;
  if (fn !== undefined) fn();
}

/** Install the Node scheduling surface in the owning realm. Managed timer
 * wrappers never leave the isolate, even when the loop has an inbox. */
export function installNodeEventLoopGlobals(
  loop: EventLoop,
  global: ScriptObject,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  reactor?: ReactorEventLoop,
  gcTrace?: NativeGcTraceHost,
): void {
  activeGcDrain = undefined;
  // Slot 0 is unused so active slots are always positive integers (> 0).
  // Closed or fired handles store -publicId in `internalTimerId` so `+handle`
  // remains stable without keeping a slot or map entry alive.
  // Chunked 256-slot slabs keep each managed pointer array bounded to 256
  // entries so generational write barriers never rescan all active timers.
  const slabs: TimerSlab[] = [createSlab()];
  let nextSlot = 1;
  let freeSlots = new Int32Array(64);
  let freeSlotCount = 0;
  const byId = new Map<number, number>();
  let nextTimerId = 1;
  const defaultContext = realm.agent.asyncContext;
  if (reactor !== undefined) reactor.markEnvironment();

  function property(
    target: ScriptObject,
    key: ScriptPropertyKey,
    value: unknown,
  ): void {
    if (
      !createDataProperty<ScriptPropertyKey, unknown>(target, key, value, hooks)
    )
      throw "NODE_EVENT_LOOP_GLOBAL";
  }
  function callable(call: ScriptCall): ScriptObject {
    return createCallableObject<ScriptPropertyKey, unknown>(
      realm.functionPrototype,
      call,
      realm.executionContext,
    );
  }
  function method(
    target: ScriptObject,
    name: ScriptPropertyKey,
    call: ScriptCall,
  ): void {
    property(target, name, callable(call));
  }
  function registerGlobal(
    name: string,
    length: number,
    call: ScriptCall,
    invokeRegister: ObjectRegisterCall<unknown>,
  ): void {
    property(
      global,
      name,
      builtinRegisterFunction(
        realm.functionPrototype,
        realm,
        name,
        length,
        call,
        invokeRegister,
        hooks,
      ),
    );
  }
  function protoMethod(
    prototype: ScriptObject,
    key: ScriptPropertyKey,
    name: string,
    length: number,
    call: ScriptCall,
    invokeRegister: ObjectRegisterCall<unknown>,
  ): void {
    builtinProperty(
      prototype,
      key,
      builtinRegisterFunction(
        realm.functionPrototype,
        realm,
        name,
        length,
        call,
        invokeRegister,
        hooks,
      ),
      true,
      true,
      hooks,
    );
  }
  function setTimerTag(object: ScriptObject, value: number): void {
    if (value >= timerTagMin && value <= timerTagMax) {
      object.internalFlags =
        (object.internalFlags & timerFlagMask) | (value << timerTagShift);
      return;
    }
    object.internalFlags =
      (object.internalFlags & timerFlagMask) |
      (timerTagOverflow << timerTagShift);
    ensureColdSlots<ScriptPropertyKey, unknown>(object).internalTimerId = value;
  }
  function rawTimerSlot(object: ScriptObject): number {
    const tag = object.internalFlags >> timerTagShift;
    if (tag !== timerTagOverflow) return tag;
    const cold = object.internalRareSlots?.internalColdSlots;
    return cold === undefined ? 0 : cold.internalTimerId;
  }
  function activeSlotOf(object: ScriptObject): number {
    const slot = rawTimerSlot(object);
    if (slot <= 0) return 0;
    const slab = slabs[slot >>> slabShift];
    if (slab !== undefined && slab.handle[slot & slabMask] === object)
      return slot;
    return 0;
  }
  function isUnreffed(object: ScriptObject): boolean {
    const fired =
      object.internalRareSlots?.internalColdSlots?.internalFiredTimer;
    return fired !== undefined && fired.unreffed;
  }
  function setUnreffed(object: ScriptObject, unreffed: boolean): void {
    const cold = ensureColdSlots<ScriptPropertyKey, unknown>(object);
    const existing = cold.internalFiredTimer;
    if (existing !== undefined) {
      existing.unreffed = unreffed;
      return;
    }
    if (!unreffed) return;
    cold.internalFiredTimer = {
      fn: undefined,
      delay: 0,
      parameters: emptyArgs,
      context: undefined,
      unreffed: true,
    };
  }
  const timeoutMax = 2147483647;
  let nanWarningEmitted = false;
  let negativeWarningEmitted = false;

  function describeReceived(value: unknown): string {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    if (typeof value === "string") return "type string ('" + value + "')";
    if (typeof value === "number") return "type number (" + String(value) + ")";
    if (typeof value === "boolean")
      return "type boolean (" + (value ? "true" : "false") + ")";
    const sym = viewSymbolValue(value);
    if (sym !== undefined)
      return "type symbol (" + symbolDescriptiveString(sym) + ")";
    const big = viewBigIntValue(value);
    if (big !== undefined)
      return "type bigint (" + (bigIntToString(big, 10) ?? "0") + "n)";
    if (isArrayValue(value, realm)) return "an instance of Array";
    const obj = viewObjectValue(value, global);
    if (obj !== undefined) {
      if (isCallableObject<ScriptPropertyKey, unknown>(obj)) {
        const name = getProperty<ScriptPropertyKey, unknown>(
          obj,
          "name",
          obj,
          hooks,
        );
        return typeof name === "string" && name.length > 0
          ? "[Function " + name + "]"
          : "type function";
      }
      const ctor = viewObjectValue(
        getProperty<ScriptPropertyKey, unknown>(obj, "constructor", obj, hooks),
        global,
      );
      if (ctor !== undefined) {
        const name = getProperty<ScriptPropertyKey, unknown>(
          ctor,
          "name",
          ctor,
          hooks,
        );
        if (typeof name === "string" && name.length > 0)
          return "an instance of " + name;
      }
      return "an instance of Object";
    }
    return "type " + typeof value + " (" + String(value) + ")";
  }

  function invalidArg(
    name: string,
    expected: string,
    value: unknown,
  ): ScriptObject {
    const error = createRuntimeError(realm, "type");
    property(
      error,
      "message",
      'The "' +
        name +
        '" argument must be ' +
        expected +
        ". Received " +
        describeReceived(value),
    );
    property(error, "code", "ERR_INVALID_ARG_TYPE");
    return error;
  }

  function emitTimerWarning(name: string, message: string): void {
    const sink = processWarningEmitter();
    if (sink !== undefined) {
      const fn = viewObjectValue(sink, global);
      if (
        fn !== undefined &&
        isCallableObject<ScriptPropertyKey, unknown>(fn)
      ) {
        invoke(fn, undefined, [message, name]);
        return;
      }
    }
    const proc = viewObjectValue(
      getProperty<ScriptPropertyKey, unknown>(global, "process", global, hooks),
      global,
    );
    if (proc !== undefined) {
      const emitWarn = viewObjectValue(
        getProperty<ScriptPropertyKey, unknown>(
          proc,
          "emitWarning",
          proc,
          hooks,
        ),
        global,
      );
      if (
        emitWarn !== undefined &&
        isCallableObject<ScriptPropertyKey, unknown>(emitWarn)
      ) {
        invoke(emitWarn, proc, [message, name]);
        return;
      }
      const emitFn = viewObjectValue(
        getProperty<ScriptPropertyKey, unknown>(proc, "emit", proc, hooks),
        global,
      );
      if (
        emitFn !== undefined &&
        isCallableObject<ScriptPropertyKey, unknown>(emitFn)
      ) {
        const warning = createRuntimeError(realm, "error");
        property(warning, "name", name);
        property(warning, "message", message);
        const context = realm.agent.asyncContext;
        loop.nextTick((): void => {
          const previous = realm.agent.asyncContext;
          realm.agent.asyncContext = context;
          try {
            invoke(emitFn, proc, ["warning", warning]);
          } finally {
            realm.agent.asyncContext = previous;
          }
        });
        return;
      }
    }
    const dispatch = processWarningDispatch();
    if (dispatch !== undefined) {
      const dispatchFn = viewObjectValue(dispatch, global);
      if (
        dispatchFn !== undefined &&
        isCallableObject<ScriptPropertyKey, unknown>(dispatchFn)
      ) {
        const warning = createRuntimeError(realm, "error");
        property(warning, "name", name);
        property(warning, "message", message);
        const context = realm.agent.asyncContext;
        loop.nextTick((): void => {
          const previous = realm.agent.asyncContext;
          realm.agent.asyncContext = context;
          try {
            const result = callObjectValue(
              dispatchFn,
              undefined,
              [warning],
              global,
            );
            if (result.error !== "none") throw result.value;
            if (result.value !== true) {
              const consoleObj = viewObjectValue(
                getProperty<ScriptPropertyKey, unknown>(
                  global,
                  "console",
                  global,
                  hooks,
                ),
                global,
              );
              if (consoleObj !== undefined) {
                const errFn = viewObjectValue(
                  getProperty<ScriptPropertyKey, unknown>(
                    consoleObj,
                    "error",
                    consoleObj,
                    hooks,
                  ),
                  global,
                );
                if (
                  errFn !== undefined &&
                  isCallableObject<ScriptPropertyKey, unknown>(errFn)
                ) {
                  invoke(errFn, consoleObj, [name + ": " + message]);
                }
              }
            }
          } finally {
            realm.agent.asyncContext = previous;
          }
        });
      }
    }
  }

  function normalizeTimerDelay(after: number): number {
    if (Number.isNaN(after)) {
      if (!nanWarningEmitted) {
        nanWarningEmitted = true;
        emitTimerWarning(
          "TimeoutNaNWarning",
          "NaN is not a number.\nTimeout duration was set to 1.",
        );
      }
      return 1;
    }
    if (after < 0) {
      if (!negativeWarningEmitted) {
        negativeWarningEmitted = true;
        emitTimerWarning(
          "TimeoutNegativeWarning",
          String(after) +
            " is a negative number.\nTimeout duration was set to 1.",
        );
      }
      return 1;
    }
    if (after > timeoutMax) {
      emitTimerWarning(
        "TimeoutOverflowWarning",
        String(after) +
          " does not fit into a 32-bit signed integer.\nTimeout duration was set to 1.",
      );
      return 1;
    }
    if (after < 1) return 1;
    return Math.trunc(after);
  }

  function checkedCallback(value: unknown): ScriptObject {
    const fn = viewObjectValue(value, global);
    if (fn === undefined || !isCallableObject<ScriptPropertyKey, unknown>(fn))
      throw invalidArg("callback", "of type function", value);
    return fn;
  }
  function invoke(
    fn: ScriptObject,
    receiver: unknown,
    args: readonly unknown[],
  ): void {
    const count = args.length;
    if (count === 0) {
      callRegisterObjectValue(realm, 0, fn, receiver, undefined, undefined);
      return;
    }
    if (count === 1) {
      callRegisterObjectValue(realm, 1, fn, receiver, args[0], undefined);
      return;
    }
    if (count === 2) {
      callRegisterObjectValue(realm, 2, fn, receiver, args[0], args[1]);
      return;
    }
    const result = callObjectValue(fn, receiver, args, global);
    if (result.error !== "none") throw result.value;
  }
  function delayOf(value: unknown): number {
    if (value === undefined) return 1;
    if (typeof value === "number") return normalizeTimerDelay(value);
    const result = numberValue(value, hooks, realm);
    if (result.error === "unsupported")
      return rejectUnsupportedExecution(realm);
    if (result.error !== "none") throw createRuntimeError(realm, "type");
    return normalizeTimerDelay(result.value);
  }

  function allocSlot(): number {
    if (freeSlotCount > 0) return freeSlots[--freeSlotCount] ?? 0;
    const slot = nextSlot++;
    if (slot >>> slabShift >= slabs.length) slabs.push(createSlab());
    return slot;
  }

  function pushFreeSlot(slot: number): void {
    if (freeSlotCount >= freeSlots.length) {
      const next = new Int32Array(freeSlots.length * 2);
      for (let i = 0; i < freeSlotCount; i++) next[i] = freeSlots[i] ?? 0;
      freeSlots = next;
    }
    freeSlots[freeSlotCount++] = slot;
  }

  function releaseSlot(slot: number): void {
    const slab = slabs[slot >>> slabShift];
    if (slab === undefined) return;
    const off = slot & slabMask;
    const id = slab.id[off] ?? 0;
    const flags = slab.flags[off] ?? 0;
    const handle = slab.handle[off];
    if ((flags & flagIndexedById) !== 0) byId.delete(id);
    if (handle !== undefined) setTimerTag(handle, -id);
    slab.id[off] = 0;
    slab.flags[off] = 0;
    slab.delay[off] = 0;
    slab.timer[off] = 0;
    slab.fn[off] = undefined;
    slab.handle[off] = undefined;
    const argsArr = slab.args;
    if (argsArr !== undefined) argsArr[off] = undefined;
    const ctxArr = slab.ctx;
    if (ctxArr !== undefined) ctxArr[off] = undefined;
    const immArr = slab.immediate;
    if (immArr !== undefined) immArr[off] = undefined;
    pushFreeSlot(slot);
  }

  function stashFiredTimeout(
    handle: ScriptObject,
    fn: ScriptObject,
    delay: number,
    parameters: readonly unknown[],
    context: AsyncContextCell,
    referenced: boolean,
  ): void {
    const cold = ensureColdSlots<ScriptPropertyKey, unknown>(handle);
    const storedCtx = context === defaultContext ? undefined : context;
    const existing = cold.internalFiredTimer;
    if (existing !== undefined) {
      existing.fn = fn;
      existing.delay = delay;
      existing.parameters = parameters;
      existing.context = storedCtx;
      existing.unreffed = !referenced;
      return;
    }
    cold.internalFiredTimer = {
      fn,
      delay,
      parameters,
      context: storedCtx,
      unreffed: !referenced,
    };
  }

  const fireTimerSlot = (slot: number): void => {
    const slab = slabs[slot >>> slabShift];
    if (slab === undefined) return;
    const off = slot & slabMask;
    const fn = slab.fn[off];
    const handle = slab.handle[off];
    if (fn === undefined || handle === undefined) return;
    const ctxArr = slab.ctx;
    const ctx =
      ctxArr === undefined ? defaultContext : (ctxArr[off] ?? defaultContext);
    const argsArr = slab.args;
    const parameters =
      argsArr === undefined ? emptyArgs : (argsArr[off] ?? emptyArgs);
    const asyncId = slab.asyncId[off] ?? 0;
    const triggerAsyncId = slab.triggerAsyncId[off] ?? 0;
    const agent = realm.agent;
    const previous = agent.asyncContext;
    const prevAsyncId = agent.executionAsyncId;
    const prevTriggerId = agent.triggerAsyncId;
    const prevResource = agent.executionAsyncResource;
    if (ctx !== previous) agent.asyncContext = ctx;
    agent.executionAsyncId = asyncId;
    agent.triggerAsyncId = triggerAsyncId;
    agent.executionAsyncResource = handle;
    if (agent.asyncHooksActive && asyncId > 0) {
      const dispatcher = agent.asyncHookDispatcher;
      if (dispatcher !== undefined) dispatcher.before(asyncId);
    }
    try {
      invoke(fn, handle, parameters);
    } finally {
      if (agent.asyncHooksActive && asyncId > 0) {
        const dispatcher = agent.asyncHookDispatcher;
        if (dispatcher !== undefined) dispatcher.after(asyncId);
      }
      agent.executionAsyncId = prevAsyncId;
      agent.triggerAsyncId = prevTriggerId;
      agent.executionAsyncResource = prevResource;
      if (agent.asyncContext !== previous) agent.asyncContext = previous;
      if (slab.handle[off] === handle) {
        const flags = slab.flags[off] ?? 0;
        if ((flags & flagInterval) === 0) {
          const timerId = slab.timer[off] ?? 0;
          // Keep active if the callback refreshed this timer back into the heap.
          if (
            (flags & flagClosed) === 0 &&
            (timerId === 0 || !loop.isCompactTimerInHeap(timerId))
          ) {
            const delay = slab.delay[off] ?? 0;
            const referenced = (flags & flagReferenced) !== 0;
            const destroyId = slab.asyncId[off] ?? 0;
            slab.asyncId[off] = 0;
            if (timerId !== 0) loop.releaseCompactTimer(timerId);
            releaseSlot(slot);
            stashFiredTimeout(handle, fn, delay, parameters, ctx, referenced);
            if (agent.asyncHooksActive && destroyId > 0) {
              const dispatcher = agent.asyncHookDispatcher;
              if (dispatcher !== undefined) dispatcher.destroy(destroyId);
            }
          }
        }
      }
    }
  };

  const fireImmediateSlot = (slot: number): void => {
    const slab = slabs[slot >>> slabShift];
    if (slab === undefined) return;
    const off = slot & slabMask;
    const fn = slab.fn[off];
    const handle = slab.handle[off];
    if (fn === undefined || handle === undefined) return;
    const ctxArr = slab.ctx;
    const ctx =
      ctxArr === undefined ? defaultContext : (ctxArr[off] ?? defaultContext);
    const argsArr = slab.args;
    const parameters =
      argsArr === undefined ? emptyArgs : (argsArr[off] ?? emptyArgs);
    const asyncId = slab.asyncId[off] ?? 0;
    const triggerAsyncId = slab.triggerAsyncId[off] ?? 0;
    const agent = realm.agent;
    const previous = agent.asyncContext;
    const prevAsyncId = agent.executionAsyncId;
    const prevTriggerId = agent.triggerAsyncId;
    const prevResource = agent.executionAsyncResource;
    if (ctx !== previous) agent.asyncContext = ctx;
    agent.executionAsyncId = asyncId;
    agent.triggerAsyncId = triggerAsyncId;
    agent.executionAsyncResource = handle;
    if (agent.asyncHooksActive && asyncId > 0) {
      const dispatcher = agent.asyncHookDispatcher;
      if (dispatcher !== undefined) dispatcher.before(asyncId);
    }
    try {
      invoke(fn, handle, parameters);
    } finally {
      if (agent.asyncHooksActive && asyncId > 0) {
        const dispatcher = agent.asyncHookDispatcher;
        if (dispatcher !== undefined) dispatcher.after(asyncId);
      }
      agent.executionAsyncId = prevAsyncId;
      agent.triggerAsyncId = prevTriggerId;
      agent.executionAsyncResource = prevResource;
      if (agent.asyncContext !== previous) agent.asyncContext = previous;
      if (slab.handle[off] === handle) {
        const destroyId = slab.asyncId[off] ?? 0;
        slab.asyncId[off] = 0;
        const immArr = slab.immediate;
        const immediateTask = immArr === undefined ? undefined : immArr[off];
        if (immediateTask !== undefined)
          loop.releaseImmediateRecord(immediateTask);
        releaseSlot(slot);
        if (agent.asyncHooksActive && destroyId > 0) {
          const dispatcher = agent.asyncHookDispatcher;
          if (dispatcher !== undefined) dispatcher.destroy(destroyId);
        }
      }
    }
  };

  function closeSlot(slot: number): void {
    const slab = slabs[slot >>> slabShift];
    if (slab === undefined) return;
    const off = slot & slabMask;
    const flags = slab.flags[off] ?? 0;
    slab.flags[off] = flags | flagClosed;
    const destroyId = slab.asyncId[off] ?? 0;
    slab.asyncId[off] = 0;
    const timerId = slab.timer[off] ?? 0;
    if (timerId !== 0) {
      slab.timer[off] = 0;
      loop.releaseCompactTimer(timerId);
    }
    const immediateArr = slab.immediate;
    const immediateTask =
      immediateArr === undefined ? undefined : immediateArr[off];
    if (immediateTask !== undefined && immediateArr !== undefined) {
      immediateArr[off] = undefined;
      loop.releaseImmediateRecord(immediateTask);
    }
    const handle = slab.handle[off];
    releaseSlot(slot);
    if (
      handle !== undefined &&
      (flags & flagImmediate) === 0 &&
      (flags & flagReferenced) === 0
    )
      setUnreffed(handle, true);
    if (realm.agent.asyncHooksActive && destroyId > 0) {
      const dispatcher = realm.agent.asyncHookDispatcher;
      if (dispatcher !== undefined) dispatcher.destroy(destroyId);
    }
  }

  function closeHandle(object: ScriptObject, immediate: boolean): void {
    const slot = activeSlotOf(object);
    if (slot > 0) {
      const slab = slabs[slot >>> slabShift];
      if (slab === undefined) return;
      const isImmediate =
        ((slab.flags[slot & slabMask] ?? 0) & flagImmediate) !== 0;
      if (isImmediate !== immediate) return;
      closeSlot(slot);
      return;
    }
    if (!immediate && rawTimerSlot(object) < 0) {
      const fired =
        object.internalRareSlots?.internalColdSlots?.internalFiredTimer;
      if (fired !== undefined) fired.fn = undefined;
    }
  }

  function rearmFiredTimeout(object: ScriptObject, id: number): void {
    const fired =
      object.internalRareSlots?.internalColdSlots?.internalFiredTimer;
    if (fired === undefined || fired.fn === undefined) return;
    const fn = fired.fn;
    const delay = fired.delay;
    const parameters = fired.parameters;
    const ctx = fired.context ?? defaultContext;
    const referenced = !fired.unreffed;
    fired.fn = undefined;
    const slot = allocSlot();
    const slab = slabs[slot >>> slabShift];
    if (slab === undefined) return;
    const off = slot & slabMask;
    setTimerTag(object, slot);
    slab.id[off] = id;
    const asyncId = realm.agent.nextAsyncId++;
    const triggerAsyncId = realm.agent.executionAsyncId;
    slab.asyncId[off] = asyncId;
    slab.triggerAsyncId[off] = triggerAsyncId;
    slab.flags[off] = referenced ? flagReferenced : 0;
    slab.delay[off] = delay;
    slab.fn[off] = fn;
    if (realm.agent.asyncHooksActive) {
      const dispatcher = realm.agent.asyncHookDispatcher;
      if (dispatcher !== undefined)
        dispatcher.init(asyncId, "Timeout", triggerAsyncId, object);
    }
    if (parameters.length > 0) {
      let argsArr = slab.args;
      if (argsArr === undefined) {
        argsArr = createSlabArgs();
        slab.args = argsArr;
      }
      argsArr[off] = parameters;
    }
    if (ctx !== defaultContext) {
      let ctxArr = slab.ctx;
      if (ctxArr === undefined) {
        ctxArr = createSlabCtx();
        slab.ctx = ctxArr;
      }
      ctxArr[off] = ctx;
    }
    slab.handle[off] = object;
    const scheduled = loop.scheduleCompactTimeout(fireTimerSlot, slot, delay);
    slab.timer[off] = scheduled;
    if (!referenced) loop.unrefCompactTimer(scheduled);
  }

  const disposeSymbol = wellKnownSymbol(realm.symbolRegistry, "dispose");
  const toPrimitiveSymbol = wellKnownSymbol(
    realm.symbolRegistry,
    "toPrimitive",
  );

  function timeoutRef(receiver: unknown): unknown {
    const object = viewObjectValue(receiver, global);
    if (object === undefined) return receiver;
    const slot = activeSlotOf(object);
    if (slot > 0) {
      const slab = slabs[slot >>> slabShift];
      if (slab !== undefined) {
        const off = slot & slabMask;
        slab.flags[off] = (slab.flags[off] ?? 0) | flagReferenced;
        const timerId = slab.timer[off] ?? 0;
        if (timerId !== 0) loop.refCompactTimer(timerId);
      }
    } else if (rawTimerSlot(object) < 0 && isUnreffed(object))
      setUnreffed(object, false);
    return object;
  }
  function timeoutUnref(receiver: unknown): unknown {
    const object = viewObjectValue(receiver, global);
    if (object === undefined) return receiver;
    const slot = activeSlotOf(object);
    if (slot > 0) {
      const slab = slabs[slot >>> slabShift];
      if (slab !== undefined) {
        const off = slot & slabMask;
        slab.flags[off] = (slab.flags[off] ?? 0) & ~flagReferenced;
        const timerId = slab.timer[off] ?? 0;
        if (timerId !== 0) loop.unrefCompactTimer(timerId);
      }
    } else if (rawTimerSlot(object) < 0) setUnreffed(object, true);
    return object;
  }
  function timeoutHasRef(receiver: unknown): boolean {
    const object = viewObjectValue(receiver, global);
    if (object === undefined) return false;
    const slot = activeSlotOf(object);
    if (slot > 0) {
      const slab = slabs[slot >>> slabShift];
      return (
        slab !== undefined &&
        ((slab.flags[slot & slabMask] ?? 0) & flagReferenced) !== 0
      );
    }
    return rawTimerSlot(object) < 0 ? !isUnreffed(object) : false;
  }
  function timeoutRefresh(receiver: unknown): unknown {
    const object = viewObjectValue(receiver, global);
    if (object === undefined) return receiver;
    const slot = activeSlotOf(object);
    if (slot > 0) {
      const slab = slabs[slot >>> slabShift];
      if (slab !== undefined) {
        const off = slot & slabMask;
        const timerId = slab.timer[off] ?? 0;
        if (((slab.flags[off] ?? 0) & flagClosed) === 0 && timerId !== 0)
          loop.refreshCompactTimer(timerId);
      }
      return object;
    }
    const raw = rawTimerSlot(object);
    if (raw < 0) rearmFiredTimeout(object, -raw);
    return object;
  }
  function timeoutClose(receiver: unknown): unknown {
    const object = viewObjectValue(receiver, global);
    if (object !== undefined) closeHandle(object, false);
    return receiver;
  }
  function timeoutDispose(receiver: unknown): undefined {
    const object = viewObjectValue(receiver, global);
    if (object !== undefined) closeHandle(object, false);
    return undefined;
  }
  function timeoutToPrimitive(receiver: unknown): number {
    const object = viewObjectValue(receiver, global);
    if (object === undefined) return 0;
    const raw = rawTimerSlot(object);
    if (raw < 0) return -raw;
    if (raw > 0) {
      const slab = slabs[raw >>> slabShift];
      const off = raw & slabMask;
      if (slab !== undefined && slab.handle[off] === object) {
        const id = slab.id[off] ?? 0;
        const flags = slab.flags[off] ?? 0;
        if ((flags & flagIndexedById) === 0) {
          slab.flags[off] = flags | flagIndexedById;
          byId.set(id, raw);
        }
        return id;
      }
    }
    return 0;
  }

  const timeoutPrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  createObject<ScriptPropertyKey, unknown>(timeoutPrototype);
  const timeoutConstructor = builtinFunction(
    realm.functionPrototype,
    "Timeout",
    0,
    (_receiver, _args): unknown => {
      throw createRuntimeError(realm, "type");
    },
    hooks,
  );
  builtinProperty(
    timeoutConstructor,
    "prototype",
    timeoutPrototype,
    false,
    false,
    hooks,
  );
  builtinProperty(
    timeoutPrototype,
    "constructor",
    timeoutConstructor,
    true,
    true,
    hooks,
  );
  protoMethod(
    timeoutPrototype,
    "ref",
    "ref",
    0,
    (receiver, _args): unknown => timeoutRef(receiver),
    (_callee, receiver, _newTarget, _count, _first, _second): unknown =>
      timeoutRef(receiver),
  );
  protoMethod(
    timeoutPrototype,
    "unref",
    "unref",
    0,
    (receiver, _args): unknown => timeoutUnref(receiver),
    (_callee, receiver, _newTarget, _count, _first, _second): unknown =>
      timeoutUnref(receiver),
  );
  protoMethod(
    timeoutPrototype,
    "hasRef",
    "hasRef",
    0,
    (receiver, _args): unknown => timeoutHasRef(receiver),
    (_callee, receiver, _newTarget, _count, _first, _second): unknown =>
      timeoutHasRef(receiver),
  );
  protoMethod(
    timeoutPrototype,
    "refresh",
    "refresh",
    0,
    (receiver, _args): unknown => timeoutRefresh(receiver),
    (_callee, receiver, _newTarget, _count, _first, _second): unknown =>
      timeoutRefresh(receiver),
  );
  protoMethod(
    timeoutPrototype,
    "close",
    "close",
    0,
    (receiver, _args): unknown => timeoutClose(receiver),
    (_callee, receiver, _newTarget, _count, _first, _second): unknown =>
      timeoutClose(receiver),
  );
  protoMethod(
    timeoutPrototype,
    disposeSymbol,
    "[Symbol.dispose]",
    0,
    (receiver, _args): unknown => timeoutDispose(receiver),
    (_callee, receiver, _newTarget, _count, _first, _second): unknown =>
      timeoutDispose(receiver),
  );
  protoMethod(
    timeoutPrototype,
    toPrimitiveSymbol,
    "[Symbol.toPrimitive]",
    0,
    (receiver, _args): unknown => timeoutToPrimitive(receiver),
    (_callee, receiver, _newTarget, _count, _first, _second): unknown =>
      timeoutToPrimitive(receiver),
  );

  function immediateRef(receiver: unknown): unknown {
    const object = viewObjectValue(receiver, global);
    if (object === undefined) return receiver;
    const slot = activeSlotOf(object);
    if (slot > 0) {
      const slab = slabs[slot >>> slabShift];
      if (slab !== undefined) {
        const off = slot & slabMask;
        slab.flags[off] = (slab.flags[off] ?? 0) | flagReferenced;
        const immArr = slab.immediate;
        const immediateTask = immArr === undefined ? undefined : immArr[off];
        if (immediateTask !== undefined) loop.refImmediateRecord(immediateTask);
      }
    }
    return object;
  }
  function immediateUnref(receiver: unknown): unknown {
    const object = viewObjectValue(receiver, global);
    if (object === undefined) return receiver;
    const slot = activeSlotOf(object);
    if (slot > 0) {
      const slab = slabs[slot >>> slabShift];
      if (slab !== undefined) {
        const off = slot & slabMask;
        slab.flags[off] = (slab.flags[off] ?? 0) & ~flagReferenced;
        const immArr = slab.immediate;
        const immediateTask = immArr === undefined ? undefined : immArr[off];
        if (immediateTask !== undefined)
          loop.unrefImmediateRecord(immediateTask);
      }
    }
    return object;
  }
  function immediateHasRef(receiver: unknown): boolean {
    const object = viewObjectValue(receiver, global);
    if (object === undefined) return false;
    const slot = activeSlotOf(object);
    if (slot <= 0) return false;
    const slab = slabs[slot >>> slabShift];
    if (slab === undefined) return false;
    const immArr = slab.immediate;
    if (immArr === undefined) return false;
    const immediateTask = immArr[slot & slabMask];
    return (
      immediateTask !== undefined &&
      immediateTask.referenced &&
      immediateTask.active
    );
  }
  function immediateDispose(receiver: unknown): undefined {
    const object = viewObjectValue(receiver, global);
    if (object !== undefined) closeHandle(object, true);
    return undefined;
  }

  const immediatePrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  createObject<ScriptPropertyKey, unknown>(immediatePrototype);
  const immediateConstructor = builtinFunction(
    realm.functionPrototype,
    "Immediate",
    0,
    (_receiver, _args): unknown => {
      throw createRuntimeError(realm, "type");
    },
    hooks,
  );
  builtinProperty(
    immediateConstructor,
    "prototype",
    immediatePrototype,
    false,
    false,
    hooks,
  );
  builtinProperty(
    immediatePrototype,
    "constructor",
    immediateConstructor,
    true,
    true,
    hooks,
  );
  protoMethod(
    immediatePrototype,
    "ref",
    "ref",
    0,
    (receiver, _args): unknown => immediateRef(receiver),
    (_callee, receiver, _newTarget, _count, _first, _second): unknown =>
      immediateRef(receiver),
  );
  protoMethod(
    immediatePrototype,
    "unref",
    "unref",
    0,
    (receiver, _args): unknown => immediateUnref(receiver),
    (_callee, receiver, _newTarget, _count, _first, _second): unknown =>
      immediateUnref(receiver),
  );
  protoMethod(
    immediatePrototype,
    "hasRef",
    "hasRef",
    0,
    (receiver, _args): unknown => immediateHasRef(receiver),
    (_callee, receiver, _newTarget, _count, _first, _second): unknown =>
      immediateHasRef(receiver),
  );
  protoMethod(
    immediatePrototype,
    disposeSymbol,
    "[Symbol.dispose]",
    0,
    (receiver, _args): unknown => immediateDispose(receiver),
    (_callee, receiver, _newTarget, _count, _first, _second): unknown =>
      immediateDispose(receiver),
  );

  const timeoutHandleFlags = objectFlagExtensible | (8 << 9);
  function scheduleTimer(
    kind: TimerKind,
    fnArg: unknown,
    delayArg: unknown,
    parameters: readonly unknown[],
  ): unknown {
    const fn = checkedCallback(fnArg);
    const context = realm.agent.asyncContext;
    const immediate = kind === "immediate";
    const interval = kind === "interval";
    const delay = immediate ? 0 : delayOf(delayArg);
    const slot = allocSlot();
    const slab = slabs[slot >>> slabShift];
    if (slab === undefined) throw "NODE_EVENT_LOOP_SLAB";
    const off = slot & slabMask;
    const id = nextTimerId++;
    const asyncId = realm.agent.nextAsyncId++;
    const triggerAsyncId = realm.agent.executionAsyncId;
    const proto = immediate ? immediatePrototype : timeoutPrototype;
    const handle =
      slot >= timerTagMin && slot <= timerTagMax
        ? allocOrdinaryObject0(
            undefined,
            proto,
            timeoutHandleFlags | (slot << timerTagShift),
            0,
            undefined,
            undefined,
            undefined,
          )
        : createObject<ScriptPropertyKey, unknown>(proto);
    if (slot < timerTagMin || slot > timerTagMax) setTimerTag(handle, slot);
    slab.id[off] = id;
    slab.asyncId[off] = asyncId;
    slab.triggerAsyncId[off] = triggerAsyncId;
    slab.flags[off] =
      (immediate ? flagImmediate : interval ? flagInterval : 0) |
      flagReferenced;
    slab.delay[off] = delay;
    slab.fn[off] = fn;
    if (parameters.length > 0) {
      let argsArr = slab.args;
      if (argsArr === undefined) {
        argsArr = createSlabArgs();
        slab.args = argsArr;
      }
      argsArr[off] = parameters;
    }
    if (context !== defaultContext) {
      let ctxArr = slab.ctx;
      if (ctxArr === undefined) {
        ctxArr = createSlabCtx();
        slab.ctx = ctxArr;
      }
      ctxArr[off] = context;
    }
    slab.handle[off] = handle;
    if (realm.agent.asyncHooksActive) {
      const dispatcher = realm.agent.asyncHookDispatcher;
      if (dispatcher !== undefined)
        dispatcher.init(
          asyncId,
          immediate ? "Immediate" : "Timeout",
          triggerAsyncId,
          handle,
        );
    }
    if (immediate) {
      let immArr = slab.immediate;
      if (immArr === undefined) {
        immArr = createSlabImmediate();
        slab.immediate = immArr;
      }
      immArr[off] = loop.scheduleImmediateTag(fireImmediateSlot, slot);
    } else if (interval)
      slab.timer[off] = loop.scheduleCompactInterval(
        fireTimerSlot,
        slot,
        delay,
      );
    else
      slab.timer[off] = loop.scheduleCompactTimeout(fireTimerSlot, slot, delay);
    return handle;
  }

  function timer(kind: TimerKind, args: readonly unknown[]): unknown {
    const immediate = kind === "immediate";
    const paramStart = immediate ? 1 : 2;
    const parameters =
      args.length <= paramStart ? emptyArgs : args.slice(paramStart);
    return scheduleTimer(
      kind,
      args[0],
      immediate ? undefined : args[1],
      parameters,
    );
  }

  function clear(value: unknown, immediate: boolean): void {
    const object = viewObjectValue(value, global);
    if (object !== undefined) {
      closeHandle(object, immediate);
      return;
    }
    if (immediate) return;
    const id =
      typeof value === "number"
        ? value
        : typeof value === "string"
          ? Number(value)
          : 0;
    if (!Number.isInteger(id) || id <= 0 || id >= nextTimerId) return;
    const indexed = byId.get(id);
    if (indexed !== undefined) {
      const slab = slabs[indexed >>> slabShift];
      if (
        slab !== undefined &&
        ((slab.flags[indexed & slabMask] ?? 0) & flagImmediate) === 0
      )
        closeSlot(indexed);
      return;
    }
    for (let slabIdx = 0; slabIdx < slabs.length; slabIdx++) {
      const slab = slabs[slabIdx];
      if (slab === undefined) continue;
      const base = slabIdx << slabShift;
      const limit = base + slabSize < nextSlot ? slabSize : nextSlot - base;
      const start: number = slabIdx === 0 ? 1 : 0;
      for (let off: number = start; off < limit; off++) {
        if (
          slab.id[off] === id &&
          ((slab.flags[off] ?? 0) & flagImmediate) === 0
        ) {
          closeSlot(base + off);
          return;
        }
      }
    }
  }

  function enqueueMicrotaskCallback(fnArg: unknown): undefined {
    const fn = checkedCallback(fnArg);
    const agent = realm.agent;
    const context = agent.asyncContext;
    if (agent.asyncHooksActive) {
      const asyncId = agent.nextAsyncId++;
      const triggerAsyncId = agent.executionAsyncId;
      const resource = createObject<ScriptPropertyKey, unknown>(
        realm.objectPrototype,
      );
      const dispatcher = agent.asyncHookDispatcher;
      if (dispatcher !== undefined)
        dispatcher.init(asyncId, "Microtask", triggerAsyncId, resource);
      enqueueScriptJob(
        agent,
        (): void => {
          const previous = agent.asyncContext;
          const prevAsyncId = agent.executionAsyncId;
          const prevTriggerId = agent.triggerAsyncId;
          const prevResource = agent.executionAsyncResource;
          agent.asyncContext = context;
          agent.executionAsyncId = asyncId;
          agent.triggerAsyncId = triggerAsyncId;
          agent.executionAsyncResource = resource;
          if (agent.asyncHooksActive) {
            const d = agent.asyncHookDispatcher;
            if (d !== undefined) d.before(asyncId);
          }
          try {
            invoke(fn, undefined, emptyArgs);
          } finally {
            if (agent.asyncHooksActive) {
              const d = agent.asyncHookDispatcher;
              if (d !== undefined) {
                d.after(asyncId);
                d.destroy(asyncId);
              }
            }
            agent.executionAsyncId = prevAsyncId;
            agent.triggerAsyncId = prevTriggerId;
            agent.executionAsyncResource = prevResource;
            agent.asyncContext = previous;
          }
        },
        realm.executionContext,
      );
      return undefined;
    }
    enqueueScriptJob(
      agent,
      (): void => {
        const previous = agent.asyncContext;
        agent.asyncContext = context;
        try {
          invoke(fn, undefined, emptyArgs);
        } finally {
          agent.asyncContext = previous;
        }
      },
      realm.executionContext,
    );
    return undefined;
  }

  function descriptorRegistration(
    activeReactor: ReactorEventLoop,
  ): ScriptObject {
    return callable((_receiver, args): unknown => {
      const fd = args[0],
        mask = args[1];
      if (typeof fd !== "number" || typeof mask !== "number")
        throw new TypeError("invalid descriptor registration");
      const fn = checkedCallback(args[2]);
      const agent = realm.agent;
      let context = agent.asyncContext;
      const asyncId = agent.nextAsyncId++;
      const triggerAsyncId = agent.executionAsyncId;
      let closed = false;
      const wrapper = createObject<ScriptPropertyKey, unknown>(
        realm.objectPrototype,
      );
      if (agent.asyncHooksActive) {
        const dispatcher = agent.asyncHookDispatcher;
        if (dispatcher !== undefined)
          dispatcher.init(asyncId, "TCPWRAP", triggerAsyncId, wrapper);
      }
      const watch = activeReactor.watchFD(fd, mask, (ready): void => {
        const previous = agent.asyncContext;
        const prevAsyncId = agent.executionAsyncId;
        const prevTriggerId = agent.triggerAsyncId;
        const prevResource = agent.executionAsyncResource;
        agent.asyncContext = context;
        agent.executionAsyncId = asyncId;
        agent.triggerAsyncId = triggerAsyncId;
        agent.executionAsyncResource = wrapper;
        if (agent.asyncHooksActive) {
          const d = agent.asyncHookDispatcher;
          if (d !== undefined) d.before(asyncId);
        }
        try {
          invoke(fn, undefined, [ready]);
        } finally {
          if (agent.asyncHooksActive) {
            const d = agent.asyncHookDispatcher;
            if (d !== undefined) d.after(asyncId);
          }
          agent.executionAsyncId = prevAsyncId;
          agent.triggerAsyncId = prevTriggerId;
          agent.executionAsyncResource = prevResource;
          agent.asyncContext = previous;
        }
      });
      method(wrapper, "ref", (_receiver, _args): unknown => {
        watch.ref();
        return wrapper;
      });
      method(wrapper, "unref", (_receiver, _args): unknown => {
        watch.unref();
        return wrapper;
      });
      method(wrapper, "close", (_receiver, _args): unknown => {
        watch.close();
        if (!closed) {
          closed = true;
          if (agent.asyncHooksActive) {
            const d = agent.asyncHookDispatcher;
            if (d !== undefined) d.destroy(asyncId);
          }
        }
        return undefined;
      });
      method(wrapper, "update", (_receiver, args): unknown => {
        const next = args[0];
        if (typeof next !== "number")
          throw new TypeError("invalid descriptor interest");
        watch.update(next);
        return undefined;
      });
      method(wrapper, "rebind", (_receiver, _args): unknown => {
        context = agent.asyncContext;
        return wrapper;
      });
      return wrapper;
    });
  }

  const promisifyCustom = registeredSymbol(
    realm.symbolRegistry,
    "nodejs.util.promisify.custom",
  );
  const subscribeAbort = registeredSymbol(
    realm.symbolRegistry,
    "tint.web.subscribeAbort",
  );

  function createAbortError(reason: unknown): ScriptObject {
    const error = createRuntimeError(realm, "error");
    property(error, "message", "The operation was aborted");
    property(error, "name", "AbortError");
    property(error, "code", "ABORT_ERR");
    builtinProperty(error, "cause", reason, true, true, hooks);
    return error;
  }

  function abortSignalObject(value: unknown): ScriptObject | undefined {
    const candidate = viewObjectValue(value, global);
    if (candidate === undefined) return undefined;
    const ctor = viewObjectValue(
      getProperty<ScriptPropertyKey, unknown>(
        global,
        "AbortSignal",
        global,
        hooks,
      ),
      global,
    );
    if (ctor === undefined) return undefined;
    const proto = viewObjectValue(
      getProperty<ScriptPropertyKey, unknown>(ctor, "prototype", ctor, hooks),
      global,
    );
    if (proto === undefined) return undefined;
    let cursor = candidate.prototype;
    while (cursor !== undefined) {
      if (cursor === proto) return candidate;
      cursor = cursor.prototype;
    }
    return undefined;
  }

  function promiseTimer(immediate: boolean, args: readonly unknown[]): unknown {
    const promiseCtor = realm.promiseConstructor;
    if (promiseCtor === undefined) throw createRuntimeError(realm, "type");
    const capability = newPromiseCapability(promiseCtor, realm, hooks);
    const delay = immediate ? undefined : args[0];
    const value = immediate ? args[0] : args[1];
    const rawOptions = immediate ? args[1] : args[2];

    if (!immediate && delay !== undefined && typeof delay !== "number") {
      capability.reject(invalidArg("delay", "of type number", delay));
      return capability.promise;
    }

    let signalObj: ScriptObject | undefined = undefined;
    let subscribeFn: ScriptObject | undefined = undefined;
    let ref: boolean | undefined = undefined;
    if (rawOptions !== undefined) {
      const optObj = viewObjectValue(rawOptions, global);
      if (
        optObj === undefined ||
        isCallableObject<ScriptPropertyKey, unknown>(optObj) ||
        isArrayValue(rawOptions, realm)
      ) {
        capability.reject(invalidArg("options", "of type object", rawOptions));
        return capability.promise;
      }
      const rawSignal = getProperty<ScriptPropertyKey, unknown>(
        optObj,
        "signal",
        optObj,
        hooks,
      );
      const rawRef = getProperty<ScriptPropertyKey, unknown>(
        optObj,
        "ref",
        optObj,
        hooks,
      );
      if (rawSignal !== undefined) {
        const checkedSignal = abortSignalObject(rawSignal);
        const sub =
          checkedSignal === undefined
            ? undefined
            : viewObjectValue(
                getProperty<ScriptPropertyKey, unknown>(
                  checkedSignal,
                  subscribeAbort,
                  checkedSignal,
                  hooks,
                ),
                global,
              );
        if (
          checkedSignal === undefined ||
          sub === undefined ||
          !isCallableObject<ScriptPropertyKey, unknown>(sub)
        ) {
          capability.reject(
            invalidArg(
              "options.signal",
              "an instance of AbortSignal",
              rawSignal,
            ),
          );
          return capability.promise;
        }
        signalObj = checkedSignal;
        subscribeFn = sub;
      }
      if (typeof rawRef === "boolean") {
        ref = rawRef;
      } else if (rawRef !== undefined) {
        capability.reject(invalidArg("options.ref", "of type boolean", rawRef));
        return capability.promise;
      }
    }

    if (
      signalObj !== undefined &&
      getProperty<ScriptPropertyKey, unknown>(
        signalObj,
        "aborted",
        signalObj,
        hooks,
      ) === true
    ) {
      const reason = getProperty<ScriptPropertyKey, unknown>(
        signalObj,
        "reason",
        signalObj,
        hooks,
      );
      capability.reject(createAbortError(reason));
      return capability.promise;
    }

    const agent = realm.agent;
    const context = agent.asyncContext;
    const asyncId = agent.nextAsyncId++;
    const triggerAsyncId = agent.executionAsyncId;
    const resource = agent.asyncHooksActive
      ? createObject<ScriptPropertyKey, unknown>(realm.objectPrototype)
      : undefined;
    if (agent.asyncHooksActive) {
      const dispatcher = agent.asyncHookDispatcher;
      if (dispatcher !== undefined)
        dispatcher.init(
          asyncId,
          immediate ? "Immediate" : "Timeout",
          triggerAsyncId,
          resource,
        );
    }
    let settled = false;
    let removeAbort: ScriptObject | undefined = undefined;
    function cleanup(): void {
      if (removeAbort !== undefined) {
        const remove = removeAbort;
        removeAbort = undefined;
        invoke(remove, undefined, []);
      }
    }
    const onReady = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      const previous = agent.asyncContext;
      const prevAsyncId = agent.executionAsyncId;
      const prevTriggerId = agent.triggerAsyncId;
      const prevResource = agent.executionAsyncResource;
      agent.asyncContext = context;
      agent.executionAsyncId = asyncId;
      agent.triggerAsyncId = triggerAsyncId;
      agent.executionAsyncResource = resource;
      if (agent.asyncHooksActive) {
        const d = agent.asyncHookDispatcher;
        if (d !== undefined) d.before(asyncId);
      }
      try {
        capability.resolve(value);
      } finally {
        if (agent.asyncHooksActive) {
          const d = agent.asyncHookDispatcher;
          if (d !== undefined) {
            d.after(asyncId);
            d.destroy(asyncId);
          }
        }
        agent.executionAsyncId = prevAsyncId;
        agent.triggerAsyncId = prevTriggerId;
        agent.executionAsyncResource = prevResource;
        agent.asyncContext = previous;
      }
    };
    const scheduled: EventLoopHandle = immediate
      ? loop.setImmediate(onReady)
      : loop.setTimeout(
          onReady,
          typeof delay === "number" ? normalizeTimerDelay(delay) : 0,
        );
    if (ref === false) scheduled.unref();
    if (signalObj !== undefined && subscribeFn !== undefined) {
      const activeSignal = signalObj;
      const onAbort = callable((_receiver, _args): unknown => {
        if (settled) return undefined;
        settled = true;
        scheduled.close();
        cleanup();
        if (agent.asyncHooksActive) {
          const d = agent.asyncHookDispatcher;
          if (d !== undefined) d.destroy(asyncId);
        }
        const reason = getProperty<ScriptPropertyKey, unknown>(
          activeSignal,
          "reason",
          activeSignal,
          hooks,
        );
        capability.reject(createAbortError(reason));
        return undefined;
      });
      const subResult = callObjectValue(
        subscribeFn,
        activeSignal,
        [onAbort],
        global,
      );
      if (subResult.error !== "none") {
        settled = true;
        scheduled.close();
        capability.reject(subResult.value);
        return capability.promise;
      }
      const removeObj = viewObjectValue(subResult.value, global);
      if (
        removeObj !== undefined &&
        isCallableObject<ScriptPropertyKey, unknown>(removeObj)
      ) {
        if (settled) invoke(removeObj, undefined, []);
        else removeAbort = removeObj;
      }
    }
    return capability.promise;
  }

  function attachPromisifyCustom(
    target: ScriptObject,
    name: string,
    immediate: boolean,
  ): void {
    const fn = callable((_receiver, args): unknown =>
      promiseTimer(immediate, args),
    );
    builtinProperty(fn, "name", name, false, true, hooks);
    builtinProperty(fn, "length", 0, false, true, hooks);
    builtinProperty(target, promisifyCustom, fn, false, true, hooks);
  }

  const setImmediateFn = builtinRegisterFunction(
    realm.functionPrototype,
    realm,
    "setImmediate",
    1,
    (_receiver, args): unknown => timer("immediate", args),
    (_callee, _receiver, _newTarget, count, first, second): unknown =>
      scheduleTimer(
        "immediate",
        count >= 1 ? first : undefined,
        undefined,
        count >= 2 ? [second] : emptyArgs,
      ),
    hooks,
  );
  attachPromisifyCustom(setImmediateFn, "setImmediate", true);
  const setTimeoutFn = builtinRegisterFunction(
    realm.functionPrototype,
    realm,
    "setTimeout",
    1,
    (_receiver, args): unknown => timer("timeout", args),
    (_callee, _receiver, _newTarget, count, first, second): unknown =>
      scheduleTimer(
        "timeout",
        count >= 1 ? first : undefined,
        count >= 2 ? second : undefined,
        emptyArgs,
      ),
    hooks,
  );
  attachPromisifyCustom(setTimeoutFn, "setTimeout", false);
  const clearImmediateFn = builtinRegisterFunction(
    realm.functionPrototype,
    realm,
    "clearImmediate",
    1,
    (_receiver, args): unknown => {
      clear(args[0], true);
      return undefined;
    },
    (_callee, _receiver, _newTarget, count, first, _second): unknown => {
      clear(count >= 1 ? first : undefined, true);
      return undefined;
    },
    hooks,
  );
  realm.scheduleUnrefTimeout = (
    delayMs: number,
    callback: () => void,
  ): (() => void) => {
    const context = realm.agent.asyncContext;
    const scheduled = loop.setTimeout((): void => {
      const previous = realm.agent.asyncContext;
      realm.agent.asyncContext = context;
      try {
        callback();
      } finally {
        realm.agent.asyncContext = previous;
      }
    }, delayMs);
    scheduled.unref();
    return (): void => {
      scheduled.close();
    };
  };

  installNodeScheduling({
    watchFD:
      reactor === undefined ? undefined : descriptorRegistration(reactor),
    getAsyncContext: callable(
      (_receiver, _args): unknown => realm.agent.asyncContext.value,
    ),
    setAsyncContext: callable((_receiver, args): unknown => {
      const value = args[0];
      realm.agent.asyncContext =
        value === undefined && defaultContext.value === undefined
          ? defaultContext
          : { value };
      return undefined;
    }),
    monotonicTime: callable((_receiver, _args): unknown =>
      loop.monotonicTime(),
    ),
    idleTime: callable((_receiver, _args): unknown => loop.idleTime()),
    nextTick: callable((_receiver, args): unknown => {
      const fn = checkedCallback(args[0]);
      const parameters = args.length <= 1 ? emptyArgs : args.slice(1);
      const agent = realm.agent;
      const context = agent.asyncContext;
      const asyncId = agent.nextAsyncId++;
      const triggerAsyncId = agent.executionAsyncId;
      const resource = agent.asyncHooksActive
        ? createObject<ScriptPropertyKey, unknown>(realm.objectPrototype)
        : undefined;
      if (agent.asyncHooksActive) {
        const dispatcher = agent.asyncHookDispatcher;
        if (dispatcher !== undefined)
          dispatcher.init(asyncId, "TickObject", triggerAsyncId, resource);
      }
      loop.nextTick((): void => {
        const previous = agent.asyncContext;
        const prevAsyncId = agent.executionAsyncId;
        const prevTriggerId = agent.triggerAsyncId;
        const prevResource = agent.executionAsyncResource;
        agent.asyncContext = context;
        agent.executionAsyncId = asyncId;
        agent.triggerAsyncId = triggerAsyncId;
        agent.executionAsyncResource = resource;
        if (agent.asyncHooksActive) {
          const d = agent.asyncHookDispatcher;
          if (d !== undefined) d.before(asyncId);
        }
        try {
          invoke(fn, undefined, parameters);
        } finally {
          if (agent.asyncHooksActive) {
            const d = agent.asyncHookDispatcher;
            if (d !== undefined) {
              d.after(asyncId);
              d.destroy(asyncId);
            }
          }
          agent.executionAsyncId = prevAsyncId;
          agent.triggerAsyncId = prevTriggerId;
          agent.executionAsyncResource = prevResource;
          agent.asyncContext = previous;
        }
      });
      return undefined;
    }),
    setImmediate: setImmediateFn,
    clearImmediate: clearImmediateFn,
    nextAsyncId: callable((_receiver, _args): unknown => {
      return realm.agent.nextAsyncId++;
    }),
    executionAsyncId: callable((_receiver, _args): unknown => {
      return realm.agent.executionAsyncId;
    }),
    triggerAsyncId: callable((_receiver, _args): unknown => {
      return realm.agent.triggerAsyncId;
    }),
    executionAsyncResource: callable((_receiver, _args): unknown => {
      let resource = realm.agent.executionAsyncResource;
      if (resource === undefined) {
        resource = createObject<ScriptPropertyKey, unknown>(
          realm.objectPrototype,
        );
        realm.agent.executionAsyncResource = resource;
      }
      return resource;
    }),
    setAsyncExecution: callable((_receiver, args): unknown => {
      const id = args[0];
      const triggerId = args[1];
      const resource = args[2];
      realm.agent.executionAsyncId = typeof id === "number" ? id : 0;
      realm.agent.triggerAsyncId =
        typeof triggerId === "number" ? triggerId : 0;
      realm.agent.executionAsyncResource = resource;
      return undefined;
    }),
    setAsyncHooks: callable((_receiver, args): unknown => {
      const raw = args[0];
      const agent = realm.agent;
      if (raw === undefined || raw === null) {
        agent.asyncHooksActive = false;
        agent.asyncHookDispatcher = undefined;
        return undefined;
      }
      const obj = viewObjectValue(raw, global);
      if (obj === undefined) {
        agent.asyncHooksActive = false;
        agent.asyncHookDispatcher = undefined;
        return undefined;
      }
      const initFn = viewObjectValue(
        getProperty<ScriptPropertyKey, unknown>(obj, "init", obj, hooks),
        global,
      );
      const beforeFn = viewObjectValue(
        getProperty<ScriptPropertyKey, unknown>(obj, "before", obj, hooks),
        global,
      );
      const afterFn = viewObjectValue(
        getProperty<ScriptPropertyKey, unknown>(obj, "after", obj, hooks),
        global,
      );
      const destroyFn = viewObjectValue(
        getProperty<ScriptPropertyKey, unknown>(obj, "destroy", obj, hooks),
        global,
      );
      const resolveFn = viewObjectValue(
        getProperty<ScriptPropertyKey, unknown>(
          obj,
          "promiseResolve",
          obj,
          hooks,
        ),
        global,
      );
      const dispatcher: AsyncHookDispatcher = {
        init: (asyncId, type, triggerAsyncId, resource): void => {
          if (
            initFn !== undefined &&
            isCallableObject<ScriptPropertyKey, unknown>(initFn)
          )
            invoke(initFn, undefined, [
              asyncId,
              type,
              triggerAsyncId,
              resource,
            ]);
        },
        before: (asyncId): void => {
          if (
            beforeFn !== undefined &&
            isCallableObject<ScriptPropertyKey, unknown>(beforeFn)
          )
            invoke(beforeFn, undefined, [asyncId]);
        },
        after: (asyncId): void => {
          if (
            afterFn !== undefined &&
            isCallableObject<ScriptPropertyKey, unknown>(afterFn)
          )
            invoke(afterFn, undefined, [asyncId]);
        },
        destroy: (asyncId): void => {
          if (
            destroyFn !== undefined &&
            isCallableObject<ScriptPropertyKey, unknown>(destroyFn)
          )
            invoke(destroyFn, undefined, [asyncId]);
        },
        promiseResolve: (asyncId): void => {
          if (
            resolveFn !== undefined &&
            isCallableObject<ScriptPropertyKey, unknown>(resolveFn)
          )
            invoke(resolveFn, undefined, [asyncId]);
        },
      };
      agent.asyncHookDispatcher = dispatcher;
      agent.asyncHooksActive = true;
      return undefined;
    }),
    fatalAsyncHookError: callable((_receiver, _args): unknown => {
      throw new TypeError("FATAL_ASYNC_HOOK_ERROR");
    }),
  });
  installNodeEventTrusted(
    callable((_receiver, args): unknown => {
      const target = viewObjectValue(args[0], global);
      if (target !== undefined) markWebEventTrusted(target);
      return args[0];
    }),
  );
  installNodeEventEmitterEmitFactory(
    callable((_receiver, factoryArgs): unknown => {
      const mode = factoryArgs[1];
      if (mode === 1)
        return createFastEventEmitterAddListener(
          global,
          realm,
          hooks,
          factoryArgs[0],
        );
      if (mode === 2)
        return createFastEventEmitterRemoveListener(
          global,
          realm,
          hooks,
          factoryArgs[0],
        );
      if (mode === 3) {
        const limit = factoryArgs[0];
        if (typeof limit === "number") eventEmitterDefaultLimit = limit;
        return undefined;
      }
      if (mode === 4) {
        emitCacheReceiver = undefined;
        emitArrCacheReceiver = undefined;
        return undefined;
      }
      return createFastEventEmitterEmit(global, realm, hooks, factoryArgs[0]);
    }),
  );
  let timeOriginWall = -1;
  if (reactor !== undefined) {
    const wallClock = realm.wallClockMilliseconds;
    if (wallClock !== undefined) {
      const nowMono = loop.monotonicTime();
      const nowWall = wallClock();
      const monoOrigin = reactor.timingMilestones().timeOriginMonotonic;
      timeOriginWall = nowWall - Math.max(0, nowMono - monoOrigin);
    }
  }
  function reactorTimingMetric(activeReactor: ReactorEventLoop): ScriptObject {
    return callable((_receiver, args): unknown => {
      const rawId = args[0];
      const id: number = typeof rawId === "number" ? rawId : -1;
      if (id <= 6) {
        const m = activeReactor.timingMilestones();
        switch (id) {
          case 0:
            return m.timeOriginMonotonic;
          case 1:
            return m.nodeStart;
          case 2:
            return m.v8Start;
          case 3:
            return m.environment;
          case 4:
            return m.bootstrapComplete;
          case 5:
            return m.loopStart;
          case 6:
            return m.loopExit;
        }
        return -1;
      }
      if (id === 10) return timeOriginWall;
      const u = activeReactor.uvMetrics();
      switch (id) {
        case 7:
          return u.loopCount;
        case 8:
          return u.events;
        case 9:
          return u.eventsWaiting;
      }
      return 0;
    });
  }
  let setGcObserverFn: ScriptObject | undefined = undefined;
  let drainGcEntriesFn: ScriptObject | undefined = undefined;
  if (gcTrace !== undefined) {
    const trace = gcTrace;
    let gcReadSeq = 0;
    let gcOnEntry: ScriptObject | undefined = undefined;
    let gcDraining = false;
    const drainGc = (): void => {
      const onEntry = gcOnEntry;
      if (gcDraining || onEntry === undefined) return;
      const domain = trace.domain();
      if (domain <= 0) return;
      const writeSeq = trace.readWord(
        domain,
        nativeIdentityGcWindowBytes,
        nativeIdentityGcWriteSeqOffset,
      );
      if (writeSeq <= gcReadSeq) return;
      gcDraining = true;
      try {
        const startSeq =
          writeSeq - gcReadSeq > nativeIdentityGcRingSlots
            ? writeSeq - nativeIdentityGcRingSlots
            : gcReadSeq;
        for (let seq = startSeq; seq < writeSeq; seq++) {
          const slot =
            nativeIdentityGcRingOffset +
            (seq % nativeIdentityGcRingSlots) * nativeIdentityGcRecordBytes;
          const startUs = trace.readWord(
            domain,
            nativeIdentityGcWindowBytes,
            slot,
          );
          const durationUs = trace.readWord(
            domain,
            nativeIdentityGcWindowBytes,
            slot + 8,
          );
          const kind = trace.readWord(
            domain,
            nativeIdentityGcWindowBytes,
            slot + 16,
          );
          const flags = trace.readWord(
            domain,
            nativeIdentityGcWindowBytes,
            slot + 24,
          );
          gcReadSeq = seq + 1;
          if (
            startUs >= 0 &&
            durationUs >= 0 &&
            kind >= 0 &&
            flags >= 0 &&
            isCallableObject<ScriptPropertyKey, unknown>(onEntry)
          ) {
            invoke(onEntry, undefined, [
              startUs / 1000,
              durationUs / 1000,
              kind,
              flags,
            ]);
          }
        }
        gcReadSeq = writeSeq;
      } finally {
        gcDraining = false;
      }
    };
    setGcObserverFn = callable((_receiver, args): unknown => {
      const active = args[0] === true;
      const domain = trace.domain();
      if (active) {
        gcOnEntry = checkedCallback(args[1]);
        if (domain > 0) {
          const seq = trace.readWord(
            domain,
            nativeIdentityGcWindowBytes,
            nativeIdentityGcWriteSeqOffset,
          );
          gcReadSeq = seq >= 0 ? seq : 0;
          trace.writeWord(
            domain,
            nativeIdentityGcWindowBytes,
            nativeIdentityGcObserverActiveOffset,
            1,
          );
        }
        activeGcDrain = drainGc;
      } else {
        if (domain > 0) {
          trace.writeWord(
            domain,
            nativeIdentityGcWindowBytes,
            nativeIdentityGcObserverActiveOffset,
            0,
          );
        }
        gcOnEntry = undefined;
        activeGcDrain = undefined;
      }
      return undefined;
    });
    drainGcEntriesFn = callable((_receiver, _args): unknown => {
      drainGc();
      return undefined;
    });
  }
  installNodeTimingScheduling(
    reactor === undefined ? undefined : reactorTimingMetric(reactor),
    callable((_receiver, args): unknown => {
      const fn = checkedCallback(args[0]);
      const ms = delayOf(args[1]);
      const handle = loop.setInterval((): void => {
        invoke(fn, undefined, emptyArgs);
      }, ms);
      handle.unref();
      return callable((_r, _a): unknown => {
        handle.close();
        return undefined;
      });
    }),
    setGcObserverFn,
    drainGcEntriesFn,
  );
  if (reactor !== undefined) reactor.markBootstrapComplete();

  property(global, eventLoopGlobalSetTimeout, setTimeoutFn);
  registerGlobal(
    eventLoopGlobalClearTimeout,
    1,
    (_receiver, args): unknown => {
      clear(args[0], false);
      return undefined;
    },
    (_callee, _receiver, _newTarget, count, first, _second): unknown => {
      clear(count >= 1 ? first : undefined, false);
      return undefined;
    },
  );
  registerGlobal(
    eventLoopGlobalSetInterval,
    1,
    (_receiver, args): unknown => timer("interval", args),
    (_callee, _receiver, _newTarget, count, first, second): unknown =>
      scheduleTimer(
        "interval",
        count >= 1 ? first : undefined,
        count >= 2 ? second : undefined,
        emptyArgs,
      ),
  );
  registerGlobal(
    eventLoopGlobalClearInterval,
    1,
    (_receiver, args): unknown => {
      clear(args[0], false);
      return undefined;
    },
    (_callee, _receiver, _newTarget, count, first, _second): unknown => {
      clear(count >= 1 ? first : undefined, false);
      return undefined;
    },
  );
  property(global, eventLoopGlobalSetImmediate, setImmediateFn);
  property(global, eventLoopGlobalClearImmediate, clearImmediateFn);
  registerGlobal(
    eventLoopGlobalQueueMicrotask,
    1,
    (_receiver, args): unknown => enqueueMicrotaskCallback(args[0]),
    (_callee, _receiver, _newTarget, count, first, _second): unknown =>
      enqueueMicrotaskCallback(count >= 1 ? first : undefined),
  );
}

const emitFallbackSentinel: unknown = {};
let eventEmitterDefaultLimit: number = 10;
let lastEmitterShape: unknown = undefined;
let lastEmitterSlot = -1;
let lastStateShape: unknown = undefined;
let lastStateDirect = false;
let lastOwnerSlot = -1;
let lastCaptureSlot = -1;
let lastListenersFieldSlot = -1;
let lastHotNameSlot = -1;
let lastHotSlotField = -1;

function findEmitInlineDataSlot(obj: ScriptObject, key: string): number {
  const shape = obj.internalShape;
  if (shape === undefined) return -1;
  const keys = shape.keys;
  const kinds = shape.kinds;
  for (let i = 0; i < keys.length; i++) {
    if (keys[i] === key) return ((kinds[i] ?? 0) & 8) === 0 ? i : -1;
  }
  return -1;
}

function cacheEmitterStateLayout(stateObj: ScriptObject): void {
  const sShape = stateObj.internalShape;
  if (sShape === undefined) return;
  const oIdx = findEmitInlineDataSlot(stateObj, "owner");
  const cIdx = findEmitInlineDataSlot(stateObj, "capture");
  const lIdx = findEmitInlineDataSlot(stateObj, "listeners");
  const hnIdx = findEmitInlineDataSlot(stateObj, "hotName");
  const hsIdx = findEmitInlineDataSlot(stateObj, "hotSlot");
  if (oIdx >= 0 && cIdx >= 0 && lIdx >= 0 && hnIdx >= 0 && hsIdx >= 0) {
    const hnlIdx = findEmitInlineDataSlot(stateObj, "hasNewListener");
    const hrlIdx = findEmitInlineDataSlot(stateObj, "hasRemoveListener");
    const limIdx = findEmitInlineDataSlot(stateObj, "limit");
    lastStateShape = sShape;
    lastOwnerSlot = oIdx;
    lastCaptureSlot = cIdx;
    lastListenersFieldSlot = lIdx;
    lastHotNameSlot = hnIdx;
    lastHotSlotField = hsIdx;
    lastStateDirect =
      oIdx === 0 &&
      lIdx === 1 &&
      hnIdx === 2 &&
      hsIdx === 3 &&
      hnlIdx === 4 &&
      hrlIdx === 5 &&
      limIdx === 6 &&
      cIdx === 7;
  }
}

function lookupDirectEmitterState(
  global: ScriptObject,
  receiverObj: ScriptObject,
): ScriptObject | undefined {
  let stateVal: unknown;
  const rShape = receiverObj.internalShape;
  if (rShape !== undefined && rShape === lastEmitterShape) {
    stateVal =
      lastEmitterSlot === 0 && ((receiverObj.internalFlags >>> 9) & 15) < 8
        ? receiverObj.internalValue0
        : readPropertyValueSlot(receiverObj, lastEmitterSlot);
  } else {
    const idx = findEmitInlineDataSlot(receiverObj, "_tintEvents");
    if (idx < 0 || rShape === undefined) return undefined;
    lastEmitterShape = rShape;
    lastEmitterSlot = idx;
    stateVal =
      idx === 0 && ((receiverObj.internalFlags >>> 9) & 15) < 8
        ? receiverObj.internalValue0
        : readPropertyValueSlot(receiverObj, idx);
  }
  const stateObj = viewObjectValue(stateVal, global);
  if (stateObj === undefined) return undefined;
  const sShape = stateObj.internalShape;
  if (sShape === undefined) return undefined;
  if (sShape !== lastStateShape) cacheEmitterStateLayout(stateObj);
  if (
    sShape !== lastStateShape ||
    !lastStateDirect ||
    ((stateObj.internalFlags >>> 9) & 15) !== 0
  )
    return undefined;
  return stateObj;
}

function lookupEmitSlot(
  global: ScriptObject,
  hooks: ObjectHooks<unknown>,
  receiverObj: ScriptObject,
  name: string,
): unknown {
  let stateVal: unknown;
  const rShape = receiverObj.internalShape;
  if (rShape !== undefined && rShape === lastEmitterShape) {
    stateVal =
      lastEmitterSlot === 0 && ((receiverObj.internalFlags >>> 9) & 15) < 8
        ? receiverObj.internalValue0
        : readPropertyValueSlot(receiverObj, lastEmitterSlot);
  } else {
    const idx = findEmitInlineDataSlot(receiverObj, "_tintEvents");
    if (idx >= 0 && rShape !== undefined) {
      lastEmitterShape = rShape;
      lastEmitterSlot = idx;
      stateVal =
        idx === 0 && ((receiverObj.internalFlags >>> 9) & 15) < 8
          ? receiverObj.internalValue0
          : readPropertyValueSlot(receiverObj, idx);
    } else {
      stateVal = getProperty<ScriptPropertyKey, unknown>(
        receiverObj,
        "_tintEvents",
        receiverObj,
        hooks,
      );
    }
  }
  const stateObj = viewObjectValue(stateVal, global);
  if (stateObj === undefined) return emitFallbackSentinel;
  const sShape = stateObj.internalShape;
  if (sShape !== undefined && sShape !== lastStateShape)
    cacheEmitterStateLayout(stateObj);
  let ownerVal: unknown;
  let captureVal: unknown;
  let listenersVal: unknown;
  if (sShape !== undefined && sShape === lastStateShape) {
    if (lastStateDirect && ((stateObj.internalFlags >>> 9) & 15) === 0) {
      if (stateObj.internalValue2 === name) {
        if (
          stateObj.internalValue0 !== receiverObj ||
          stateObj.internalValue7 === true
        )
          return emitFallbackSentinel;
        return stateObj.internalValue3;
      }
      ownerVal = stateObj.internalValue0;
      captureVal = stateObj.internalValue7;
      listenersVal = stateObj.internalValue1;
    } else {
      ownerVal = readPropertyValueSlot(stateObj, lastOwnerSlot);
      captureVal = readPropertyValueSlot(stateObj, lastCaptureSlot);
      if (readPropertyValueSlot(stateObj, lastHotNameSlot) === name) {
        if (ownerVal !== receiverObj || captureVal === true)
          return emitFallbackSentinel;
        return readPropertyValueSlot(stateObj, lastHotSlotField);
      }
      listenersVal = readPropertyValueSlot(stateObj, lastListenersFieldSlot);
    }
  } else {
    ownerVal = getProperty<ScriptPropertyKey, unknown>(
      stateObj,
      "owner",
      stateObj,
      hooks,
    );
    captureVal = getProperty<ScriptPropertyKey, unknown>(
      stateObj,
      "capture",
      stateObj,
      hooks,
    );
    listenersVal = getProperty<ScriptPropertyKey, unknown>(
      stateObj,
      "listeners",
      stateObj,
      hooks,
    );
  }
  if (ownerVal !== receiverObj || captureVal === true)
    return emitFallbackSentinel;
  const listenersObj = viewObjectValue(listenersVal, global);
  if (listenersObj === undefined) return emitFallbackSentinel;
  const mapData = exoticSlots(listenersObj).internalMapData;
  if (mapData !== undefined) {
    if (mapData.size === 0) return undefined;
    return scriptMapGet(mapData, name);
  }
  return emitFallbackSentinel;
}

function invokeEmitListenerFast(
  realm: ErrorRealm,
  payloadCount: number,
  fnObj: ScriptObject,
  receiver: unknown,
  a0: unknown,
  a1: unknown,
): void {
  const reg = fnObj.internalRegisterCall;
  if (reg !== undefined) {
    const scriptInvoke = reg.scriptInvoke;
    if (scriptInvoke !== undefined) {
      const runScript = realm.agent.invokeScriptEntry;
      if (runScript !== undefined) {
        if (fnObj.internalRareSlots?.internalExecutionContext === undefined) {
          runScript(scriptInvoke, fnObj, receiver, payloadCount, a0, a1);
          return;
        }
        const active = realm.agent.activeContext;
        if (
          active !== undefined &&
          active.realm === reg.context.realm &&
          active.scriptOrModule === reg.context.scriptOrModule
        ) {
          runScript(scriptInvoke, fnObj, receiver, payloadCount, a0, a1);
          return;
        }
      }
    }
    const cold = reg.cold;
    const invoke = cold.invoke;
    if (invoke !== undefined) {
      if (fnObj.internalRareSlots?.internalExecutionContext === undefined) {
        invoke(fnObj, receiver, undefined, payloadCount, a0, a1);
        return;
      }
      const active = realm.agent.activeContext;
      if (
        active !== undefined &&
        active.realm === reg.context.realm &&
        (cold.keepsCallerScript ||
          active.scriptOrModule === reg.context.scriptOrModule)
      ) {
        invoke(fnObj, receiver, undefined, payloadCount, a0, a1);
        return;
      }
    }
  }
  callRegisterObjectValue(realm, payloadCount, fnObj, receiver, a0, a1);
}

let emitCacheReceiver: ScriptObject | undefined = undefined;
let emitCacheState: ScriptObject | undefined = undefined;
let emitCacheName: string | undefined = undefined;
let emitCacheSlot: ScriptObject | undefined = undefined;
let emitCacheScriptInvoke: ObjectScriptCall<unknown> | undefined = undefined;
let emitCacheContext: ScriptExecutionContext | undefined = undefined;
let emitArrCacheReceiver: ScriptObject | undefined = undefined;
let emitArrCacheState: ScriptObject | undefined = undefined;
let emitArrCacheName: string | undefined = undefined;
let emitArrCacheSlot: ScriptObject | undefined = undefined;
let emitArrCacheContext: ScriptExecutionContext | undefined = undefined;
let emitArrCacheFn0: ScriptObject | undefined = undefined;
let emitArrCacheScript0: ObjectScriptCall<unknown> | undefined = undefined;
let emitArrCacheFn1: ScriptObject | undefined = undefined;
let emitArrCacheScript1: ObjectScriptCall<unknown> | undefined = undefined;
let emitArrCacheFn2: ScriptObject | undefined = undefined;
let emitArrCacheScript2: ObjectScriptCall<unknown> | undefined = undefined;
let onOffCacheReceiver: ScriptObject | undefined = undefined;
let onOffCacheState: ScriptObject | undefined = undefined;
let onOffCacheListeners: ScriptObject | undefined = undefined;
let onOffCacheMap: ScriptMap | undefined = undefined;
let onOffCacheListener: ScriptObject | undefined = undefined;
let onOffCacheName: string | undefined = undefined;

/** Fast register-call dispatch for EventEmitter.prototype.emit (0..2 payload args).
 * Returns 1 if listeners were invoked, 0 if no listeners, -1 to use JS fallback. */
function tryDispatchEmit(
  global: ScriptObject,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  receiver: unknown,
  name: unknown,
  payloadCount: number,
  a0: unknown,
  a1: unknown,
): number {
  if (typeof name !== "string" || (name.length === 5 && name === "error"))
    return -1;
  const receiverObj = viewObjectValue(receiver, global);
  if (receiverObj === undefined) return -1;
  let slot: unknown = emitFallbackSentinel;
  let directState: ScriptObject | undefined = undefined;
  let isHotMatch = false;
  const rShape = receiverObj.internalShape;
  if (
    rShape !== undefined &&
    rShape === lastEmitterShape &&
    lastEmitterSlot === 0 &&
    ((receiverObj.internalFlags >>> 9) & 15) < 8
  ) {
    const stateObj = viewObjectValue(receiverObj.internalValue0, global);
    if (
      stateObj !== undefined &&
      stateObj.internalShape === lastStateShape &&
      lastStateDirect &&
      ((stateObj.internalFlags >>> 9) & 15) === 0
    ) {
      if (
        stateObj.internalValue0 === receiverObj &&
        stateObj.internalValue7 !== true
      ) {
        directState = stateObj;
        if (stateObj.internalValue2 === name) {
          slot = stateObj.internalValue3;
          isHotMatch = true;
        } else {
          const listenersObj = viewObjectValue(stateObj.internalValue1, global);
          const mapData =
            listenersObj === undefined
              ? undefined
              : exoticSlots(listenersObj).internalMapData;
          if (mapData !== undefined) {
            slot = mapData.size === 0 ? undefined : scriptMapGet(mapData, name);
          }
        }
      }
    } else {
      slot = lookupEmitSlot(global, hooks, receiverObj, name);
    }
  } else {
    slot = lookupEmitSlot(global, hooks, receiverObj, name);
  }
  if (slot === undefined) return 0;
  if (slot === emitFallbackSentinel) return -1;
  const slotObj = viewObjectValue(slot, global);
  if (slotObj === undefined) return -1;
  const runScript = realm.agent.invokeScriptEntry;
  const active = realm.agent.activeContext;
  if (isCallableObject<ScriptPropertyKey, unknown>(slotObj)) {
    const reg = slotObj.internalRegisterCall;
    const scriptInvoke = reg === undefined ? undefined : reg.scriptInvoke;
    if (
      reg !== undefined &&
      scriptInvoke !== undefined &&
      runScript !== undefined &&
      (slotObj.internalRareSlots?.internalExecutionContext === undefined ||
        (active !== undefined &&
          active.realm === reg.context.realm &&
          active.scriptOrModule === reg.context.scriptOrModule))
    ) {
      if (isHotMatch && directState !== undefined && active !== undefined) {
        emitCacheReceiver = receiverObj;
        emitCacheState = directState;
        emitCacheName = name;
        emitCacheSlot = slotObj;
        emitCacheScriptInvoke = scriptInvoke;
        emitCacheContext = active;
      }
      runScript(scriptInvoke, slotObj, receiver, payloadCount, a0, a1);
      return 1;
    }
    invokeEmitListenerFast(realm, payloadCount, slotObj, receiver, a0, a1);
    return 1;
  }
  const elements = slotObj.internalArrayElements;
  if (
    isArrayValue(slotObj, realm) &&
    elements !== undefined &&
    elements.generalCount > 0 &&
    elements.generalCount === elements.length
  ) {
    if (isHotMatch && directState !== undefined) {
      emitArrCacheReceiver = receiverObj;
      emitArrCacheState = directState;
      emitArrCacheName = name;
      emitArrCacheSlot = slotObj;
      emitArrCacheContext = undefined;
      emitArrCacheFn0 = undefined;
      emitArrCacheScript0 = undefined;
      emitArrCacheFn1 = undefined;
      emitArrCacheScript1 = undefined;
      emitArrCacheFn2 = undefined;
      emitArrCacheScript2 = undefined;
    }
    const len = elements.generalCount;
    const tags = elements.generalTags;
    const refs = elements.generalRefs;
    const numbers = elements.numbers;
    let cFn0: ScriptObject | undefined = undefined;
    let cSc0: ObjectScriptCall<unknown> | undefined = undefined;
    let cFn1: ScriptObject | undefined = undefined;
    let cSc1: ObjectScriptCall<unknown> | undefined = undefined;
    let cFn2: ScriptObject | undefined = undefined;
    let cSc2: ObjectScriptCall<unknown> | undefined = undefined;
    const tryCache3 =
      isHotMatch &&
      directState !== undefined &&
      len === 3 &&
      active !== undefined;
    for (let i = 0; i < len; i++) {
      const entry = readGeneralSlot(tags, refs, numbers, i);
      if (entry === undefined) continue;
      const entryObj = viewObjectValue(entry, global);
      if (entryObj !== undefined) {
        const reg = entryObj.internalRegisterCall;
        const scriptInvoke = reg === undefined ? undefined : reg.scriptInvoke;
        if (
          reg !== undefined &&
          scriptInvoke !== undefined &&
          runScript !== undefined &&
          (entryObj.internalRareSlots?.internalExecutionContext === undefined ||
            (active !== undefined &&
              active.realm === reg.context.realm &&
              active.scriptOrModule === reg.context.scriptOrModule))
        ) {
          if (tryCache3) {
            if (i === 0) {
              cFn0 = entryObj;
              cSc0 = scriptInvoke;
            } else if (i === 1) {
              cFn1 = entryObj;
              cSc1 = scriptInvoke;
            } else {
              cFn2 = entryObj;
              cSc2 = scriptInvoke;
            }
          }
          runScript(scriptInvoke, entryObj, receiver, payloadCount, a0, a1);
          continue;
        }
        invokeEmitListenerFast(realm, payloadCount, entryObj, receiver, a0, a1);
      } else {
        callRegisterObjectValue(realm, payloadCount, entry, receiver, a0, a1);
      }
    }
    if (
      tryCache3 &&
      cFn0 !== undefined &&
      cSc0 !== undefined &&
      cFn1 !== undefined &&
      cSc1 !== undefined &&
      cFn2 !== undefined &&
      cSc2 !== undefined
    ) {
      emitArrCacheContext = active;
      emitArrCacheFn0 = cFn0;
      emitArrCacheScript0 = cSc0;
      emitArrCacheFn1 = cFn1;
      emitArrCacheScript1 = cSc1;
      emitArrCacheFn2 = cFn2;
      emitArrCacheScript2 = cSc2;
    }
    return 1;
  }
  return -1;
}

function tryFastAddListener(
  global: ScriptObject,
  receiver: unknown,
  name: unknown,
  listener: unknown,
): boolean {
  if (
    typeof name !== "string" ||
    (name.length === 11 && name === "newListener") ||
    (name.length === 14 && name === "removeListener") ||
    (eventEmitterDefaultLimit > 0 && eventEmitterDefaultLimit < 1)
  )
    return false;
  if (listener !== onOffCacheListener) {
    const listenerObj = viewObjectValue(listener, global);
    if (
      listenerObj === undefined ||
      !isCallableObject<ScriptPropertyKey, unknown>(listenerObj)
    )
      return false;
    onOffCacheListener = listenerObj;
  }
  onOffCacheName = name;
  let stateObj: ScriptObject | undefined;
  let mapData: ScriptMap | undefined;
  const cachedRecv = onOffCacheReceiver;
  if (
    cachedRecv !== undefined &&
    receiver === cachedRecv &&
    onOffCacheState !== undefined &&
    cachedRecv.internalValue0 === onOffCacheState &&
    onOffCacheState.internalValue0 === cachedRecv &&
    onOffCacheListeners !== undefined &&
    onOffCacheState.internalValue1 === onOffCacheListeners &&
    onOffCacheMap !== undefined
  ) {
    stateObj = onOffCacheState;
    mapData = onOffCacheMap;
  } else {
    const receiverObj = viewObjectValue(receiver, global);
    if (receiverObj === undefined) return false;
    stateObj = lookupDirectEmitterState(global, receiverObj);
    if (stateObj === undefined || stateObj.internalValue0 !== receiverObj)
      return false;
    const listenersObj = viewObjectValue(stateObj.internalValue1, global);
    if (listenersObj === undefined) return false;
    mapData = exoticSlots(listenersObj).internalMapData;
    if (mapData === undefined) return false;
    if (
      receiverObj.internalShape === lastEmitterShape &&
      lastEmitterSlot === 0 &&
      ((receiverObj.internalFlags >>> 9) & 15) < 8
    ) {
      onOffCacheReceiver = receiverObj;
      onOffCacheState = stateObj;
      onOffCacheListeners = listenersObj;
      onOffCacheMap = mapData;
    }
  }
  if (stateObj.internalValue4 === true || stateObj.internalValue6 !== undefined)
    return false;
  if (stateObj.internalValue2 !== undefined) return false;
  if (mapData.size > 0) {
    const head = mapData.head;
    if (
      !(mapData.size === 1 && head !== undefined && head.key !== name) &&
      scriptMapGet(mapData, name) !== undefined
    )
      return false;
  }
  stateObj.internalValue2 = name;
  stateObj.internalValue3 = listener;
  emitCacheReceiver = undefined;
  emitArrCacheReceiver = undefined;
  return true;
}

function tryFastRemoveListener(
  global: ScriptObject,
  receiver: unknown,
  name: unknown,
  listener: unknown,
): boolean {
  if (
    typeof name !== "string" ||
    (name.length === 11 && name === "newListener") ||
    (name.length === 14 && name === "removeListener")
  )
    return false;
  if (listener !== onOffCacheListener) {
    const listenerObj = viewObjectValue(listener, global);
    if (
      listenerObj === undefined ||
      !isCallableObject<ScriptPropertyKey, unknown>(listenerObj)
    )
      return false;
    onOffCacheListener = listenerObj;
  }
  onOffCacheName = name;
  let stateObj: ScriptObject | undefined;
  let mapData: ScriptMap | undefined;
  const cachedRecv = onOffCacheReceiver;
  if (
    cachedRecv !== undefined &&
    receiver === cachedRecv &&
    onOffCacheState !== undefined &&
    cachedRecv.internalValue0 === onOffCacheState &&
    onOffCacheState.internalValue0 === cachedRecv &&
    onOffCacheListeners !== undefined &&
    onOffCacheState.internalValue1 === onOffCacheListeners &&
    onOffCacheMap !== undefined
  ) {
    stateObj = onOffCacheState;
    mapData = onOffCacheMap;
  } else {
    const receiverObj = viewObjectValue(receiver, global);
    if (receiverObj === undefined) return false;
    stateObj = lookupDirectEmitterState(global, receiverObj);
    if (stateObj === undefined || stateObj.internalValue0 !== receiverObj)
      return false;
    const listenersObj = viewObjectValue(stateObj.internalValue1, global);
    if (listenersObj === undefined) return false;
    mapData = exoticSlots(listenersObj).internalMapData;
    if (mapData === undefined) return false;
    if (
      receiverObj.internalShape === lastEmitterShape &&
      lastEmitterSlot === 0 &&
      ((receiverObj.internalFlags >>> 9) & 15) < 8
    ) {
      onOffCacheReceiver = receiverObj;
      onOffCacheState = stateObj;
      onOffCacheListeners = listenersObj;
      onOffCacheMap = mapData;
    }
  }
  if (stateObj.internalValue5 === true) return false;
  const isHot = stateObj.internalValue2 === name;
  const slot = isHot ? stateObj.internalValue3 : scriptMapGet(mapData, name);
  if (slot === undefined) return true;
  if (slot === listener) {
    if (isHot) {
      stateObj.internalValue2 = undefined;
      stateObj.internalValue3 = undefined;
      emitCacheReceiver = undefined;
      emitArrCacheReceiver = undefined;
    } else {
      deleteScriptMapString(mapData, name);
    }
    return true;
  }
  return false;
}

function createFastEventEmitterAddListener(
  global: ScriptObject,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  fallback: unknown,
): ScriptObject {
  return builtinRegisterFunction(
    realm.functionPrototype,
    realm,
    "addListener",
    2,
    (receiver, args): unknown => {
      if (
        args.length >= 2 &&
        tryFastAddListener(global, receiver, args[0], args[1])
      )
        return receiver;
      return callObjectValueOrThrow(fallback, receiver, args, global, realm);
    },
    (_callee, receiver, _newTarget, count, first, second): unknown => {
      if (count >= 2) {
        const cachedRecv = onOffCacheReceiver;
        const cachedName = onOffCacheName;
        if (
          cachedRecv !== undefined &&
          receiver === cachedRecv &&
          cachedName !== undefined &&
          first === cachedName &&
          second === onOffCacheListener
        ) {
          const cachedState = onOffCacheState;
          const cachedMap = onOffCacheMap;
          if (
            cachedState !== undefined &&
            cachedRecv.internalValue0 === cachedState &&
            cachedState.internalValue1 === onOffCacheListeners &&
            cachedMap !== undefined &&
            cachedState.internalValue4 !== true &&
            cachedState.internalValue6 === undefined &&
            cachedState.internalValue2 === undefined &&
            !(eventEmitterDefaultLimit > 0 && eventEmitterDefaultLimit < 1)
          ) {
            const head = cachedMap.head;
            if (
              cachedMap.size === 0 ||
              (cachedMap.size === 1 &&
                head !== undefined &&
                head.key !== cachedName)
            ) {
              cachedState.internalValue2 = cachedName;
              cachedState.internalValue3 = second;
              if (emitCacheReceiver !== undefined)
                emitCacheReceiver = undefined;
              if (emitArrCacheReceiver !== undefined)
                emitArrCacheReceiver = undefined;
              return receiver;
            }
          }
        }
        if (tryFastAddListener(global, receiver, first, second))
          return receiver;
      }
      return callRegisterObjectValue(
        realm,
        count,
        fallback,
        receiver,
        first,
        second,
      );
    },
    hooks,
  );
}

function createFastEventEmitterRemoveListener(
  global: ScriptObject,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  fallback: unknown,
): ScriptObject {
  return builtinRegisterFunction(
    realm.functionPrototype,
    realm,
    "removeListener",
    2,
    (receiver, args): unknown => {
      if (
        args.length >= 2 &&
        tryFastRemoveListener(global, receiver, args[0], args[1])
      )
        return receiver;
      return callObjectValueOrThrow(fallback, receiver, args, global, realm);
    },
    (_callee, receiver, _newTarget, count, first, second): unknown => {
      if (count >= 2) {
        const cachedRecv = onOffCacheReceiver;
        const cachedName = onOffCacheName;
        if (
          cachedRecv !== undefined &&
          receiver === cachedRecv &&
          cachedName !== undefined &&
          first === cachedName &&
          second === onOffCacheListener
        ) {
          const cachedState = onOffCacheState;
          const cachedMap = onOffCacheMap;
          if (
            cachedState !== undefined &&
            cachedRecv.internalValue0 === cachedState &&
            cachedState.internalValue1 === onOffCacheListeners &&
            cachedMap !== undefined &&
            cachedState.internalValue5 !== true &&
            cachedState.internalValue2 === cachedName &&
            cachedState.internalValue3 === second
          ) {
            cachedState.internalValue2 = undefined;
            cachedState.internalValue3 = undefined;
            if (emitCacheReceiver !== undefined) emitCacheReceiver = undefined;
            if (emitArrCacheReceiver !== undefined)
              emitArrCacheReceiver = undefined;
            return receiver;
          }
        }
        if (tryFastRemoveListener(global, receiver, first, second))
          return receiver;
      }
      return callRegisterObjectValue(
        realm,
        count,
        fallback,
        receiver,
        first,
        second,
      );
    },
    hooks,
  );
}

function createFastEventEmitterEmit(
  global: ScriptObject,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  fallback: unknown,
): ScriptObject {
  const agent = realm.agent;
  return builtinRegisterFunction(
    realm.functionPrototype,
    realm,
    "emit",
    1,
    (receiver, args): unknown => {
      const argc = args.length;
      if (argc >= 1 && argc <= 3) {
        const res = tryDispatchEmit(
          global,
          realm,
          hooks,
          receiver,
          args[0],
          argc - 1,
          args[1],
          args[2],
        );
        if (res >= 0) return res === 1;
      }
      return callObjectValueOrThrow(fallback, receiver, args, global, realm);
    },
    (_callee, receiver, _newTarget, count, first, second): unknown => {
      if (count >= 1) {
        const cachedRecv = emitCacheReceiver;
        const cachedName = emitCacheName;
        const cachedScript = emitCacheScriptInvoke;
        const cachedSlot = emitCacheSlot;
        const runScript1 = agent.invokeScriptEntry1;
        if (
          count === 2 &&
          cachedRecv !== undefined &&
          receiver === cachedRecv &&
          cachedName !== undefined &&
          first === cachedName &&
          cachedScript !== undefined &&
          cachedSlot !== undefined &&
          runScript1 !== undefined &&
          agent.activeContext === emitCacheContext
        ) {
          runScript1(cachedScript, cachedSlot, receiver, second);
          return true;
        }
        const runScript = agent.invokeScriptEntry;
        if (
          cachedRecv !== undefined &&
          receiver === cachedRecv &&
          cachedName !== undefined &&
          first === cachedName &&
          cachedScript !== undefined &&
          cachedSlot !== undefined &&
          runScript !== undefined &&
          agent.activeContext === emitCacheContext
        ) {
          runScript(
            cachedScript,
            cachedSlot,
            receiver,
            count - 1,
            count > 1 ? second : undefined,
            undefined,
          );
          return true;
        }
        const res = tryDispatchEmit(
          global,
          realm,
          hooks,
          receiver,
          first,
          count - 1,
          second,
          undefined,
        );
        if (res >= 0) return res === 1;
      }
      return callRegisterObjectValue(
        realm,
        count,
        fallback,
        receiver,
        first,
        second,
      );
    },
    hooks,
    (
      _callee,
      receiver,
      _newTarget,
      count,
      first,
      second,
      third,
      fourth,
      fifth,
      sixth,
    ): unknown => {
      if (count === 3) {
        const cachedRecv = emitArrCacheReceiver;
        const cachedName = emitArrCacheName;
        const runScript2 = agent.invokeScriptEntry2;
        const cFn0 = emitArrCacheFn0;
        const cSc0 = emitArrCacheScript0;
        const cFn1 = emitArrCacheFn1;
        const cSc1 = emitArrCacheScript1;
        const cFn2 = emitArrCacheFn2;
        const cSc2 = emitArrCacheScript2;
        if (
          cachedRecv !== undefined &&
          receiver === cachedRecv &&
          cachedName !== undefined &&
          first === cachedName &&
          runScript2 !== undefined &&
          agent.activeContext === emitArrCacheContext &&
          cFn0 !== undefined &&
          cSc0 !== undefined &&
          cFn1 !== undefined &&
          cSc1 !== undefined &&
          cFn2 !== undefined &&
          cSc2 !== undefined
        ) {
          runScript2(cSc0, cFn0, receiver, second, third);
          runScript2(cSc1, cFn1, receiver, second, third);
          runScript2(cSc2, cFn2, receiver, second, third);
          return true;
        }
        const runScript = agent.invokeScriptEntry;
        const cachedState = emitArrCacheState;
        const cachedSlot = emitArrCacheSlot;
        const elements =
          cachedSlot === undefined
            ? undefined
            : cachedSlot.internalArrayElements;
        if (
          cachedRecv !== undefined &&
          receiver === cachedRecv &&
          cachedState !== undefined &&
          cachedName !== undefined &&
          first === cachedName &&
          cachedRecv.internalValue0 === cachedState &&
          cachedState.internalValue2 === cachedName &&
          cachedState.internalValue3 === cachedSlot &&
          elements !== undefined &&
          elements.generalCount > 0 &&
          elements.generalCount === elements.length
        ) {
          const active = agent.activeContext;
          const len = elements.generalCount;
          const tags = elements.generalTags;
          const refs = elements.generalRefs;
          const numbers = elements.numbers;
          for (let i = 0; i < len; i++) {
            const entry = readGeneralSlot(tags, refs, numbers, i);
            if (entry === undefined) continue;
            const entryObj = viewObjectValue(entry, global);
            if (entryObj !== undefined) {
              const reg = entryObj.internalRegisterCall;
              const scriptInvoke =
                reg === undefined ? undefined : reg.scriptInvoke;
              if (
                reg !== undefined &&
                scriptInvoke !== undefined &&
                runScript !== undefined &&
                (entryObj.internalRareSlots?.internalExecutionContext ===
                  undefined ||
                  (active !== undefined &&
                    active.realm === reg.context.realm &&
                    active.scriptOrModule === reg.context.scriptOrModule))
              ) {
                runScript(scriptInvoke, entryObj, receiver, 2, second, third);
                continue;
              }
              invokeEmitListenerFast(
                realm,
                2,
                entryObj,
                receiver,
                second,
                third,
              );
            } else {
              callRegisterObjectValue(realm, 2, entry, receiver, second, third);
            }
          }
          return true;
        }
        const res = tryDispatchEmit(
          global,
          realm,
          hooks,
          receiver,
          first,
          2,
          second,
          third,
        );
        if (res >= 0) return res === 1;
      }
      return callWideRegisterObjectValue(
        realm,
        count,
        fallback,
        receiver,
        first,
        second,
        third,
        fourth,
        fifth,
        sixth,
      );
    },
  );
}
