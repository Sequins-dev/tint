import {
  builtinFunction,
  builtinProperty,
  builtinRegisterFunction,
  callObjectValue,
  callRegisterObjectValue,
  createArrayFromList,
  createCallableObject,
  createDataProperty,
  createObject,
  createPrivateName,
  createRuntimeError,
  enqueueScriptJob,
  ensureRareSlots,
  findPrivateElement,
  getProperty,
  isArrayValue,
  isCallableObject,
  lengthOfArrayLike,
  newPromiseCapability,
  numberValue,
  registeredSymbol,
  rejectUnsupportedExecution,
  viewObjectValue,
  wellKnownSymbol,
  type ErrorRealm,
  type ObjectHooks,
  type ObjectRegisterCall,
  type OrdinaryObject,
  type PrivateElement,
  type PrivateName,
  type ScriptPropertyKey,
} from "@tint/js-runtime/objects";
import type {
  EventLoop,
  EventLoopHandle,
  EventLoopImmediateRecord,
  EventLoopTimerRecord,
} from "../event-loop.ts";
import type { ReactorEventLoop } from "../event-loop-reactor.ts";
import { installNodeScheduling } from "./scheduling.ts";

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

const timerTagMax = 8388607;
const timerTagMin = -8388607;
const timerTagOverflow = -8388608;
const timerFlagMask = 255;

/** Install the Node scheduling surface in the owning realm. Managed timer
 * wrappers never leave the isolate, even when the loop has an inbox. */
export function installNodeEventLoopGlobals(
  loop: EventLoop,
  global: ScriptObject,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  reactor?: ReactorEventLoop,
): void {
  // Slot 0 is unused so active slots are always positive integers (> 0).
  // Closed or fired handles store -publicId in `internalTimerId` so `+handle`
  // remains stable without keeping a slot or map entry alive.
  const slotId: number[] = [0];
  const slotFlags: number[] = [0];
  const slotDelay: number[] = [0];
  const slotFn: (ScriptObject | undefined)[] = [undefined];
  const slotArgs: (readonly unknown[])[] = [emptyArgs];
  const slotCtx: (AsyncContextCell | undefined)[] = [undefined];
  const slotHandle: (ScriptObject | undefined)[] = [undefined];
  const slotTimer: (EventLoopTimerRecord | undefined)[] = [undefined];
  const slotImmediate: (EventLoopImmediateRecord | undefined)[] = [undefined];
  const freeSlots: number[] = [];
  const byId = new Map<number, number>();
  let nextTimerId = 1;

  const timerUnrefName = createPrivateName("#timerUnref");
  const timerFiredFnName = createPrivateName("#timerFn");
  const timerFiredDelayName = createPrivateName("#timerDelay");
  const timerFiredArgsName = createPrivateName("#timerArgs");
  const timerFiredCtxName = createPrivateName("#timerCtx");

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
  function setPrivate(
    object: ScriptObject,
    name: PrivateName,
    value: unknown,
  ): void {
    const existing = findPrivateElement<ScriptPropertyKey, unknown>(
      object,
      name,
    );
    if (existing !== undefined && existing.kind === "field") {
      existing.value = value;
      return;
    }
    const rare = ensureRareSlots<ScriptPropertyKey, unknown>(object);
    let elements = rare.internalPrivateElements;
    if (elements === undefined) {
      elements = [];
      rare.internalPrivateElements = elements;
    }
    elements.push({ name, kind: "field", value, acceptsValue: undefined });
  }
  function getPrivate(object: ScriptObject, name: PrivateName): unknown {
    const element = findPrivateElement<ScriptPropertyKey, unknown>(
      object,
      name,
    );
    return element !== undefined && element.kind === "field"
      ? element.value
      : undefined;
  }
  function setTimerTag(object: ScriptObject, value: number): void {
    if (value >= timerTagMin && value <= timerTagMax) {
      object.internalFlags =
        (object.internalFlags & timerFlagMask) | (value << 8);
      return;
    }
    object.internalFlags =
      (object.internalFlags & timerFlagMask) | (timerTagOverflow << 8);
    ensureRareSlots<ScriptPropertyKey, unknown>(object).internalTimerId = value;
  }
  function rawTimerSlot(object: ScriptObject): number {
    const tag = object.internalFlags >> 8;
    if (tag !== timerTagOverflow) return tag;
    const rare = object.internalRareSlots;
    return rare === undefined ? 0 : rare.internalTimerId;
  }
  function activeSlotOf(object: ScriptObject): number {
    const slot = rawTimerSlot(object);
    if (slot > 0 && slotHandle[slot] === object) return slot;
    return 0;
  }
  function isUnreffed(object: ScriptObject): boolean {
    return getPrivate(object, timerUnrefName) === true;
  }
  function checkedCallback(value: unknown): ScriptObject {
    const fn = viewObjectValue(value, global);
    if (fn === undefined || !isCallableObject<ScriptPropertyKey, unknown>(fn)) {
      const error = createRuntimeError(realm, "type");
      property(
        error,
        "message",
        "The callback argument must be of type function",
      );
      property(error, "code", "ERR_INVALID_ARG_TYPE");
      throw error;
    }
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
    if (typeof value === "number") return value;
    const result = numberValue(value, hooks, realm);
    if (result.error === "unsupported")
      return rejectUnsupportedExecution(realm);
    if (result.error !== "none") throw createRuntimeError(realm, "type");
    return result.value;
  }

  function allocSlot(): number {
    const reused = freeSlots.pop();
    if (reused !== undefined) return reused;
    const slot = slotId.length;
    slotId.push(0);
    slotFlags.push(0);
    slotDelay.push(0);
    slotFn.push(undefined);
    slotArgs.push(emptyArgs);
    slotCtx.push(undefined);
    slotHandle.push(undefined);
    slotTimer.push(undefined);
    slotImmediate.push(undefined);
    return slot;
  }

  function releaseSlot(slot: number): void {
    const id = slotId[slot] ?? 0;
    const flags = slotFlags[slot] ?? 0;
    const handle = slotHandle[slot];
    if ((flags & flagIndexedById) !== 0) byId.delete(id);
    if (handle !== undefined) setTimerTag(handle, -id);
    slotId[slot] = 0;
    slotFlags[slot] = 0;
    slotDelay[slot] = 0;
    slotFn[slot] = undefined;
    slotArgs[slot] = emptyArgs;
    slotCtx[slot] = undefined;
    slotHandle[slot] = undefined;
    slotTimer[slot] = undefined;
    slotImmediate[slot] = undefined;
    freeSlots.push(slot);
  }

  function stashFiredTimeout(
    handle: ScriptObject,
    fn: ScriptObject,
    delay: number,
    parameters: readonly unknown[],
    context: AsyncContextCell,
    referenced: boolean,
  ): void {
    const rare = ensureRareSlots<ScriptPropertyKey, unknown>(handle);
    if (rare.internalPrivateElements === undefined) {
      const elements: PrivateElement<unknown>[] = [
        {
          name: timerFiredFnName,
          kind: "field",
          value: fn,
          acceptsValue: undefined,
        },
        {
          name: timerFiredDelayName,
          kind: "field",
          value: delay,
          acceptsValue: undefined,
        },
      ];
      if (!referenced)
        elements.push({
          name: timerUnrefName,
          kind: "field",
          value: true,
          acceptsValue: undefined,
        });
      if (parameters.length > 0)
        elements.push({
          name: timerFiredArgsName,
          kind: "field",
          value: createArrayFromList(
            parameters,
            0,
            realm.arrayPrototype,
            realm,
            hooks,
          ),
          acceptsValue: undefined,
        });
      if (context.value !== undefined)
        elements.push({
          name: timerFiredCtxName,
          kind: "field",
          value: context.value,
          acceptsValue: undefined,
        });
      rare.internalPrivateElements = elements;
      return;
    }
    setPrivate(handle, timerFiredFnName, fn);
    setPrivate(handle, timerFiredDelayName, delay);
    if (!referenced) setPrivate(handle, timerUnrefName, true);
    if (parameters.length > 0)
      setPrivate(
        handle,
        timerFiredArgsName,
        createArrayFromList(parameters, 0, realm.arrayPrototype, realm, hooks),
      );
    if (context.value !== undefined)
      setPrivate(handle, timerFiredCtxName, context.value);
  }

  const fireTimerSlot = (slot: number): void => {
    const fn = slotFn[slot];
    const handle = slotHandle[slot];
    const ctx = slotCtx[slot];
    if (fn === undefined || handle === undefined || ctx === undefined) return;
    const parameters = slotArgs[slot] ?? emptyArgs;
    const previous = realm.agent.asyncContext;
    realm.agent.asyncContext = ctx;
    try {
      invoke(fn, handle, parameters);
    } finally {
      realm.agent.asyncContext = previous;
      if (slotHandle[slot] === handle) {
        const flags = slotFlags[slot] ?? 0;
        if ((flags & flagInterval) === 0) {
          const timerTask = slotTimer[slot];
          // Keep active if the callback refreshed this timer back into the heap.
          if (
            (flags & flagClosed) === 0 &&
            (timerTask === undefined || timerTask.index < 0)
          ) {
            const delay = slotDelay[slot] ?? 0;
            const referenced = (flags & flagReferenced) !== 0;
            if (timerTask !== undefined) loop.releaseTimerRecord(timerTask);
            releaseSlot(slot);
            stashFiredTimeout(handle, fn, delay, parameters, ctx, referenced);
          }
        }
      }
    }
  };

  const fireImmediateSlot = (slot: number): void => {
    const fn = slotFn[slot];
    const handle = slotHandle[slot];
    const ctx = slotCtx[slot];
    if (fn === undefined || handle === undefined || ctx === undefined) return;
    const parameters = slotArgs[slot] ?? emptyArgs;
    const previous = realm.agent.asyncContext;
    realm.agent.asyncContext = ctx;
    try {
      invoke(fn, handle, parameters);
    } finally {
      realm.agent.asyncContext = previous;
      if (slotHandle[slot] === handle) {
        const immediateTask = slotImmediate[slot];
        if (immediateTask !== undefined)
          loop.releaseImmediateRecord(immediateTask);
        releaseSlot(slot);
      }
    }
  };

  function closeSlot(slot: number): void {
    const flags = slotFlags[slot] ?? 0;
    slotFlags[slot] = flags | flagClosed;
    const timerTask = slotTimer[slot];
    if (timerTask !== undefined) {
      slotTimer[slot] = undefined;
      loop.releaseTimerRecord(timerTask);
    }
    const immediateTask = slotImmediate[slot];
    if (immediateTask !== undefined) {
      slotImmediate[slot] = undefined;
      loop.releaseImmediateRecord(immediateTask);
    }
    const handle = slotHandle[slot];
    releaseSlot(slot);
    if (
      handle !== undefined &&
      (flags & flagImmediate) === 0 &&
      (flags & flagReferenced) === 0
    )
      setPrivate(handle, timerUnrefName, true);
  }

  function closeHandle(object: ScriptObject, immediate: boolean): void {
    const slot = activeSlotOf(object);
    if (slot > 0) {
      const isImmediate = ((slotFlags[slot] ?? 0) & flagImmediate) !== 0;
      if (isImmediate !== immediate) return;
      closeSlot(slot);
      return;
    }
    if (!immediate && rawTimerSlot(object) < 0)
      setPrivate(object, timerFiredFnName, undefined);
  }

  function rearmFiredTimeout(object: ScriptObject, id: number): void {
    const fnValue = getPrivate(object, timerFiredFnName);
    if (fnValue === undefined) return;
    const fn = viewObjectValue(fnValue, global);
    if (fn === undefined) return;
    const delayValue = getPrivate(object, timerFiredDelayName);
    const delay = typeof delayValue === "number" ? delayValue : 0;
    const argsValue = getPrivate(object, timerFiredArgsName);
    let parameters: readonly unknown[] = emptyArgs;
    if (argsValue !== undefined) {
      const argsObj = viewObjectValue(argsValue, global);
      if (argsObj !== undefined) {
        const count = lengthOfArrayLike(argsObj, realm, hooks);
        if (count > 0) {
          const list: unknown[] = [];
          for (let i = 0; i < count; i++)
            list.push(
              getProperty<ScriptPropertyKey, unknown>(
                argsObj,
                String(i),
                argsObj,
                hooks,
              ),
            );
          parameters = list;
        }
      }
    }
    const ctxValue = getPrivate(object, timerFiredCtxName);
    const referenced = !isUnreffed(object);
    setPrivate(object, timerFiredFnName, undefined);
    const slot = allocSlot();
    setTimerTag(object, slot);
    slotId[slot] = id;
    slotFlags[slot] = referenced ? flagReferenced : 0;
    slotDelay[slot] = delay;
    slotFn[slot] = fn;
    slotArgs[slot] = parameters;
    slotCtx[slot] = { value: ctxValue };
    slotHandle[slot] = object;
    const scheduled = loop.scheduleTimeoutTag(fireTimerSlot, slot, delay);
    slotTimer[slot] = scheduled;
    if (!referenced) loop.unrefTimerRecord(scheduled);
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
      slotFlags[slot] = (slotFlags[slot] ?? 0) | flagReferenced;
      const timerTask = slotTimer[slot];
      if (timerTask !== undefined) loop.refTimerRecord(timerTask);
    } else if (rawTimerSlot(object) < 0 && isUnreffed(object))
      setPrivate(object, timerUnrefName, false);
    return object;
  }
  function timeoutUnref(receiver: unknown): unknown {
    const object = viewObjectValue(receiver, global);
    if (object === undefined) return receiver;
    const slot = activeSlotOf(object);
    if (slot > 0) {
      slotFlags[slot] = (slotFlags[slot] ?? 0) & ~flagReferenced;
      const timerTask = slotTimer[slot];
      if (timerTask !== undefined) loop.unrefTimerRecord(timerTask);
    } else if (rawTimerSlot(object) < 0)
      setPrivate(object, timerUnrefName, true);
    return object;
  }
  function timeoutHasRef(receiver: unknown): boolean {
    const object = viewObjectValue(receiver, global);
    if (object === undefined) return false;
    const slot = activeSlotOf(object);
    if (slot > 0) return ((slotFlags[slot] ?? 0) & flagReferenced) !== 0;
    return rawTimerSlot(object) < 0 ? !isUnreffed(object) : false;
  }
  function timeoutRefresh(receiver: unknown): unknown {
    const object = viewObjectValue(receiver, global);
    if (object === undefined) return receiver;
    const slot = activeSlotOf(object);
    if (slot > 0) {
      const timerTask = slotTimer[slot];
      if (
        ((slotFlags[slot] ?? 0) & flagClosed) === 0 &&
        timerTask !== undefined
      )
        loop.refreshTimerRecord(timerTask);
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
    if (raw > 0 && slotHandle[raw] === object) {
      const id = slotId[raw] ?? 0;
      const flags = slotFlags[raw] ?? 0;
      if ((flags & flagIndexedById) === 0) {
        slotFlags[raw] = flags | flagIndexedById;
        byId.set(id, raw);
      }
      return id;
    }
    return 0;
  }

  const timeoutPrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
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
      slotFlags[slot] = (slotFlags[slot] ?? 0) | flagReferenced;
      const immediateTask = slotImmediate[slot];
      if (immediateTask !== undefined) loop.refImmediateRecord(immediateTask);
    }
    return object;
  }
  function immediateUnref(receiver: unknown): unknown {
    const object = viewObjectValue(receiver, global);
    if (object === undefined) return receiver;
    const slot = activeSlotOf(object);
    if (slot > 0) {
      slotFlags[slot] = (slotFlags[slot] ?? 0) & ~flagReferenced;
      const immediateTask = slotImmediate[slot];
      if (immediateTask !== undefined) loop.unrefImmediateRecord(immediateTask);
    }
    return object;
  }
  function immediateHasRef(receiver: unknown): boolean {
    const object = viewObjectValue(receiver, global);
    if (object === undefined) return false;
    const slot = activeSlotOf(object);
    if (slot <= 0) return false;
    const immediateTask = slotImmediate[slot];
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
    const handle = createObject<ScriptPropertyKey, unknown>(
      immediate ? immediatePrototype : timeoutPrototype,
    );
    const slot = allocSlot();
    const id = nextTimerId++;
    setTimerTag(handle, slot);
    slotId[slot] = id;
    slotFlags[slot] =
      (immediate ? flagImmediate : interval ? flagInterval : 0) |
      flagReferenced;
    slotDelay[slot] = delay;
    slotFn[slot] = fn;
    slotArgs[slot] = parameters;
    slotCtx[slot] = context;
    slotHandle[slot] = handle;
    if (immediate)
      slotImmediate[slot] = loop.scheduleImmediateTag(fireImmediateSlot, slot);
    else if (interval)
      slotTimer[slot] = loop.scheduleIntervalTag(fireTimerSlot, slot, delay);
    else slotTimer[slot] = loop.scheduleTimeoutTag(fireTimerSlot, slot, delay);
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
      if (((slotFlags[indexed] ?? 0) & flagImmediate) === 0) closeSlot(indexed);
      return;
    }
    for (let s = 1; s < slotId.length; s++) {
      if (slotId[s] === id && ((slotFlags[s] ?? 0) & flagImmediate) === 0) {
        closeSlot(s);
        return;
      }
    }
  }

  function enqueueMicrotaskCallback(fnArg: unknown): undefined {
    const fn = checkedCallback(fnArg);
    const context = realm.agent.asyncContext;
    enqueueScriptJob(
      realm.agent,
      (): void => {
        const previous = realm.agent.asyncContext;
        realm.agent.asyncContext = context;
        try {
          invoke(fn, undefined, emptyArgs);
        } finally {
          realm.agent.asyncContext = previous;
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
      const context = realm.agent.asyncContext;
      const watch = activeReactor.watchFD(fd, mask, (ready): void => {
        const previous = realm.agent.asyncContext;
        realm.agent.asyncContext = context;
        try {
          invoke(fn, undefined, [ready]);
        } finally {
          realm.agent.asyncContext = previous;
        }
      });
      const wrapper = createObject<ScriptPropertyKey, unknown>(
        realm.objectPrototype,
      );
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
        return undefined;
      });
      method(wrapper, "update", (_receiver, args): unknown => {
        const next = args[0];
        if (typeof next !== "number")
          throw new TypeError("invalid descriptor interest");
        watch.update(next);
        return undefined;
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

  function invalidArg(
    name: string,
    expected: string,
    value: unknown,
  ): ScriptObject {
    let received: string;
    if (value === null || value === undefined) received = String(value);
    else if (typeof value === "object") received = "an instance of Object";
    else received = "type " + typeof value + " (" + String(value) + ")";
    const error = createRuntimeError(realm, "type");
    property(
      error,
      "message",
      'The "' +
        name +
        '" argument must be ' +
        expected +
        ". Received " +
        received,
    );
    property(error, "code", "ERR_INVALID_ARG_TYPE");
    return error;
  }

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

    const context = realm.agent.asyncContext;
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
      const previous = realm.agent.asyncContext;
      realm.agent.asyncContext = context;
      try {
        capability.resolve(value);
      } finally {
        realm.agent.asyncContext = previous;
      }
    };
    const scheduled: EventLoopHandle = immediate
      ? loop.setImmediate(onReady)
      : loop.setTimeout(onReady, typeof delay === "number" ? delay : 0);
    if (ref === false) scheduled.unref();
    if (signalObj !== undefined && subscribeFn !== undefined) {
      const activeSignal = signalObj;
      const onAbort = callable((_receiver, _args): unknown => {
        if (settled) return undefined;
        settled = true;
        scheduled.close();
        cleanup();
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
      realm.agent.asyncContext = { value: args[0] };
      return undefined;
    }),
    monotonicTime: callable((_receiver, _args): unknown =>
      loop.monotonicTime(),
    ),
    idleTime: callable((_receiver, _args): unknown => loop.idleTime()),
    nextTick: callable((_receiver, args): unknown => {
      const fn = checkedCallback(args[0]);
      const parameters = args.length <= 1 ? emptyArgs : args.slice(1);
      const context = realm.agent.asyncContext;
      loop.nextTick((): void => {
        const previous = realm.agent.asyncContext;
        realm.agent.asyncContext = context;
        try {
          invoke(fn, undefined, parameters);
        } finally {
          realm.agent.asyncContext = previous;
        }
      });
      return undefined;
    }),
    setImmediate: setImmediateFn,
    clearImmediate: clearImmediateFn,
  });

  property(global, "setTimeout", setTimeoutFn);
  registerGlobal(
    "clearTimeout",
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
    "setInterval",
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
    "clearInterval",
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
  property(global, "setImmediate", setImmediateFn);
  property(global, "clearImmediate", clearImmediateFn);
  registerGlobal(
    "queueMicrotask",
    1,
    (_receiver, args): unknown => enqueueMicrotaskCallback(args[0]),
    (_callee, _receiver, _newTarget, count, first, _second): unknown =>
      enqueueMicrotaskCallback(count >= 1 ? first : undefined),
  );
}
