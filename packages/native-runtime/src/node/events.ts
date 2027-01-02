import { addAbortListener, type AbortSubscription } from "./abort-listener.ts";
import { AsyncResource } from "./async-hooks.ts";
import {
  abortError,
  codedError,
  invalidArgument,
  outOfRange,
} from "./coded-errors.ts";
import { schedulingFunction } from "./scheduling.ts";
import { inspect } from "./util-inspect.ts";

type Name = string | symbol;
type Listener = (...args: unknown[]) => unknown;
type RegisteredListener = Listener & { listener?: Listener };
type ListenerSlot = RegisteredListener | RegisteredListener[];

interface WaitOptions {
  readonly signal?: AbortSignal;
}
interface IteratorOptions extends WaitOptions {
  readonly close?: readonly Name[];
  readonly highWaterMark?: number;
  readonly lowWaterMark?: number;
  readonly highWatermark?: number;
  readonly lowWatermark?: number;
}
interface EmitterState {
  readonly owner: object;
  listeners: Map<Name, ListenerSlot>;
  hotName: Name | undefined;
  hotSlot: ListenerSlot | undefined;
  hasNewListener: boolean;
  hasRemoveListener: boolean;
  limit: number | undefined;
  capture: boolean;
  warned: Map<Name, boolean> | undefined;
}
const dispose = Symbol.dispose;

export const errorMonitor = Symbol("events.errorMonitor");
export const captureRejectionSymbol = Symbol.for("nodejs.rejection");
export const defaultMaxListeners = 10;
export const captureRejections = false;
let defaultLimit = defaultMaxListeners;
let defaultCapture = captureRejections;

function checkedLimit(
  value: number,
  name: string,
  minimum: number,
  integer: boolean,
): number {
  if (typeof value !== "number")
    throw invalidArgument(name, "of type number", value);
  if (!(value >= minimum) || (integer && !Number.isSafeInteger(value)))
    throw outOfRange(
      name,
      (integer ? "an integer >= " : ">= ") + minimum,
      value,
    );
  return value;
}

function scheduleWarningTurn(callback: () => void): void {
  const nextTick = schedulingFunction("nextTick");
  if (typeof nextTick === "function") nextTick(callback);
  else void Promise.resolve().then(callback);
}

/** Route warnings through `globalThis.process.emitWarning` when available,
 * falling back to `process.emit("warning", ...)` or stderr formatting so this
 * composes cleanly once `node:process` exposes EventEmitter + emitWarning. */
function emitWarningObject(warning: Error): void {
  const proc: unknown = Reflect.get(globalThis, "process");
  const emitWarning = methodOf(proc, "emitWarning");
  if (emitWarning !== undefined) {
    Reflect.apply(emitWarning, proc, [warning]);
    return;
  }
  const emitProc = methodOf(proc, "emit");
  const pidValue: unknown =
    proc !== null && proc !== undefined && typeof proc === "object"
      ? Reflect.get(proc, "pid")
      : undefined;
  const pid = typeof pidValue === "number" ? pidValue : 0;
  scheduleWarningTurn(() => {
    if (emitProc !== undefined) {
      const handled = Boolean(
        Reflect.apply(emitProc, proc, ["warning", warning]),
      );
      if (handled) return;
    }
    const consoleObj: unknown = Reflect.get(globalThis, "console");
    const errFn = methodOf(consoleObj, "error");
    if (errFn !== undefined) {
      Reflect.apply(errFn, consoleObj, [
        "(node:" + pid + ") " + warning.name + ": " + warning.message,
      ]);
    }
  });
}

function emitEmitterMaxListenersWarning(
  emitter: object,
  name: Name,
  count: number,
  limit: number,
): void {
  const ctor: unknown = Reflect.get(emitter, "constructor");
  const ctorName: unknown =
    typeof ctor === "function" ? Reflect.get(ctor, "name") : undefined;
  const label =
    typeof ctorName === "string" && ctorName.length > 0
      ? "[" + ctorName + "]"
      : "[Object]";
  const warning = Object.assign(
    new Error(
      "Possible EventEmitter memory leak detected. " +
        count +
        " " +
        String(name) +
        " listeners added to " +
        label +
        ". MaxListeners is " +
        limit +
        ". Use emitter.setMaxListeners() to increase limit",
    ),
    {
      name: "MaxListenersExceededWarning",
      emitter,
      type: name,
      count,
    },
  );
  emitWarningObject(warning);
}

function emitTargetMaxListenersWarning(
  target: object,
  type: string,
  count: number,
  limit: number,
): void {
  const warning = Object.assign(
    new Error(
      "Possible EventTarget memory leak detected. " +
        count +
        " " +
        type +
        " listeners added to EventTarget. MaxListeners is " +
        limit +
        ". Use events.setMaxListeners() to increase limit",
    ),
    {
      name: "MaxListenersExceededWarning",
      target,
      type,
      count,
    },
  );
  emitWarningObject(warning);
}

function createState(owner: object, capture: boolean): EmitterState {
  return {
    owner,
    listeners: new Map<Name, ListenerSlot>(),
    hotName: undefined,
    hotSlot: undefined,
    hasNewListener: false,
    hasRemoveListener: false,
    limit: undefined,
    capture,
    warned: undefined,
  };
}

function normalizeName(name: Name): Name {
  return typeof name === "string" || typeof name === "symbol"
    ? name
    : String(name);
}

function getSlot(state: EmitterState, name: Name): ListenerSlot | undefined {
  if (state.hotName === name) return state.hotSlot;
  return state.listeners.get(name);
}

let invalidateFastEmitCache: (() => void) | undefined = undefined;

function setSlot(state: EmitterState, name: Name, slot: ListenerSlot): void {
  if (invalidateFastEmitCache !== undefined) invalidateFastEmitCache();
  if (state.hotName === name) {
    state.hotSlot = slot;
  } else if (state.listeners.has(name)) {
    state.listeners.set(name, slot);
  } else if (state.hotName === undefined) {
    state.hotName = name;
    state.hotSlot = slot;
  } else {
    if (state.hotSlot !== undefined)
      state.listeners.set(state.hotName, state.hotSlot);
    state.hotName = name;
    state.hotSlot = slot;
  }
  if (name === "newListener") state.hasNewListener = true;
  else if (name === "removeListener") state.hasRemoveListener = true;
}

function deleteSlot(state: EmitterState, name: Name): void {
  if (invalidateFastEmitCache !== undefined) invalidateFastEmitCache();
  if (state.hotName === name) {
    state.hotName = undefined;
    state.hotSlot = undefined;
  } else {
    state.listeners.delete(name);
  }
  if (name === "newListener") state.hasNewListener = false;
  else if (name === "removeListener") state.hasRemoveListener = false;
}

function attachState(target: object, state: EmitterState): EmitterState {
  if (invalidateFastEmitCache !== undefined) invalidateFastEmitCache();
  Object.defineProperty(target, "_tintEvents", {
    value: state,
    writable: true,
    configurable: true,
    enumerable: false,
  });
  return state;
}

function initEventEmitter(
  target: unknown,
  options?: { readonly captureRejections?: boolean },
): EmitterState {
  const obj = objectValue(target);
  if (obj === undefined)
    throw new TypeError(
      "Cannot read properties of " + String(target) + " (reading '_events')",
    );
  const capture = options?.captureRejections;
  if (capture !== undefined && typeof capture !== "boolean")
    throw invalidArgument(
      "options.captureRejections",
      "of type boolean",
      capture,
    );
  return attachState(obj, createState(obj, capture || defaultCapture));
}

function ensureState<Events>(emitter: EventEmitterBase<Events>): EmitterState {
  const existing = emitter._tintEvents;
  if (existing !== undefined && existing.owner === emitter) return existing;
  return attachState(emitter, createState(emitter, defaultCapture));
}

function throwUnhandledError(reason: unknown): never {
  if (reason instanceof Error) throw reason;
  const error = codedError(
    new Error("Unhandled error. (" + inspect(reason) + ")"),
    "ERR_UNHANDLED_ERROR",
  );
  throw Object.assign(error, { context: reason });
}

function observeRejection<Events>(
  emitter: EventEmitterBase<Events>,
  state: EmitterState,
  result: unknown,
  name: Name,
  args: unknown[],
): void {
  try {
    const then = methodOf(Object(result), "then");
    if (then !== undefined)
      Reflect.apply(then, result, [
        undefined,
        (reason: unknown): void => {
          void Promise.resolve().then(() => {
            const handle = methodOf(emitter, captureRejectionSymbol);
            if (handle !== undefined)
              Reflect.apply(handle, emitter, [reason, name, ...args]);
            else {
              const saved = state.capture;
              state.capture = false;
              try {
                emit1(emitter, state, "error", reason);
              } finally {
                state.capture = saved;
              }
            }
          });
        },
      ]);
  } catch (error) {
    emit1(emitter, state, "error", error);
  }
}

function emit0<Events>(
  emitter: EventEmitterBase<Events>,
  state: EmitterState,
  name: Name,
): boolean {
  if (
    name === "error" &&
    (state.hotName === errorMonitor || state.listeners.has(errorMonitor))
  )
    emit0(emitter, state, errorMonitor);
  const slot = getSlot(state, name);
  if (slot === undefined) {
    if (name !== "error") return false;
    throwUnhandledError(undefined);
  }
  const capture = state.capture;
  if (typeof slot === "function") {
    const result: unknown = slot.call(emitter);
    if (capture && result !== undefined && result !== null)
      observeRejection(emitter, state, result, name, []);
    return true;
  }
  for (let i = 0; i < slot.length; i++) {
    const entry = slot[i];
    if (entry === undefined) continue;
    const result: unknown = entry.call(emitter);
    if (capture && result !== undefined && result !== null)
      observeRejection(emitter, state, result, name, []);
  }
  return true;
}

function emit1<Events>(
  emitter: EventEmitterBase<Events>,
  state: EmitterState,
  name: Name,
  a0: unknown,
): boolean {
  if (
    name === "error" &&
    (state.hotName === errorMonitor || state.listeners.has(errorMonitor))
  )
    emit1(emitter, state, errorMonitor, a0);
  const slot = getSlot(state, name);
  if (slot === undefined) {
    if (name !== "error") return false;
    throwUnhandledError(a0);
  }
  const capture = state.capture;
  if (typeof slot === "function") {
    const result: unknown = slot.call(emitter, a0);
    if (capture && result !== undefined && result !== null)
      observeRejection(emitter, state, result, name, [a0]);
    return true;
  }
  for (let i = 0; i < slot.length; i++) {
    const entry = slot[i];
    if (entry === undefined) continue;
    const result: unknown = entry.call(emitter, a0);
    if (capture && result !== undefined && result !== null)
      observeRejection(emitter, state, result, name, [a0]);
  }
  return true;
}

function emit2<Events>(
  emitter: EventEmitterBase<Events>,
  state: EmitterState,
  name: Name,
  a0: unknown,
  a1: unknown,
): boolean {
  if (
    name === "error" &&
    (state.hotName === errorMonitor || state.listeners.has(errorMonitor))
  )
    emit2(emitter, state, errorMonitor, a0, a1);
  const slot = getSlot(state, name);
  if (slot === undefined) {
    if (name !== "error") return false;
    throwUnhandledError(a0);
  }
  const capture = state.capture;
  if (typeof slot === "function") {
    const result: unknown = slot.call(emitter, a0, a1);
    if (capture && result !== undefined && result !== null)
      observeRejection(emitter, state, result, name, [a0, a1]);
    return true;
  }
  for (let i = 0; i < slot.length; i++) {
    const entry = slot[i];
    if (entry === undefined) continue;
    const result: unknown = entry.call(emitter, a0, a1);
    if (capture && result !== undefined && result !== null)
      observeRejection(emitter, state, result, name, [a0, a1]);
  }
  return true;
}

function emit3<Events>(
  emitter: EventEmitterBase<Events>,
  state: EmitterState,
  name: Name,
  a0: unknown,
  a1: unknown,
  a2: unknown,
): boolean {
  if (
    name === "error" &&
    (state.hotName === errorMonitor || state.listeners.has(errorMonitor))
  )
    emit3(emitter, state, errorMonitor, a0, a1, a2);
  const slot = getSlot(state, name);
  if (slot === undefined) {
    if (name !== "error") return false;
    throwUnhandledError(a0);
  }
  const capture = state.capture;
  if (typeof slot === "function") {
    const result: unknown = slot.call(emitter, a0, a1, a2);
    if (capture && result !== undefined && result !== null)
      observeRejection(emitter, state, result, name, [a0, a1, a2]);
    return true;
  }
  for (let i = 0; i < slot.length; i++) {
    const entry = slot[i];
    if (entry === undefined) continue;
    const result: unknown = entry.call(emitter, a0, a1, a2);
    if (capture && result !== undefined && result !== null)
      observeRejection(emitter, state, result, name, [a0, a1, a2]);
  }
  return true;
}

function emitMany<Events>(
  emitter: EventEmitterBase<Events>,
  state: EmitterState,
  name: Name,
  args: unknown[],
): boolean {
  if (
    name === "error" &&
    (state.hotName === errorMonitor || state.listeners.has(errorMonitor))
  )
    emitMany(emitter, state, errorMonitor, args);
  const slot = getSlot(state, name);
  if (slot === undefined) {
    if (name !== "error") return false;
    throwUnhandledError(args[0]);
  }
  const capture = state.capture;
  if (typeof slot === "function") {
    const result: unknown = slot.apply(emitter, args);
    if (capture && result !== undefined && result !== null)
      observeRejection(emitter, state, result, name, args);
    return true;
  }
  for (let i = 0; i < slot.length; i++) {
    const entry = slot[i];
    if (entry === undefined) continue;
    const result: unknown = entry.apply(emitter, args);
    if (capture && result !== undefined && result !== null)
      observeRejection(emitter, state, result, name, args);
  }
  return true;
}

function onceWrap<Events>(
  emitter: EventEmitterBase<Events>,
  name: Name,
  listener: Listener,
): RegisteredListener {
  let fired = false;
  const entry: RegisteredListener = function onceWrapper(
    ...args: unknown[]
  ): unknown {
    if (fired) return undefined;
    fired = true;
    emitter.removeListener(name, entry);
    const argc = args.length;
    if (argc === 0) return listener.call(emitter);
    if (argc === 1) return listener.call(emitter, args[0]);
    if (argc === 2) return listener.call(emitter, args[0], args[1]);
    if (argc === 3) return listener.call(emitter, args[0], args[1], args[2]);
    return listener.apply(emitter, args);
  };
  entry.listener = listener;
  return entry;
}

function addListenerImpl<Events>(
  emitter: EventEmitterBase<Events>,
  rawName: Name,
  listener: RegisteredListener,
  prepend: boolean,
): EventEmitterBase<Events> {
  if (typeof listener !== "function")
    throw invalidArgument("listener", "of type function", listener);
  const name = normalizeName(rawName);
  const state = ensureState(emitter);
  if (state.hasNewListener)
    emit2(emitter, state, "newListener", name, listener.listener ?? listener);
  const existing = getSlot(state, name);
  let count: number;
  if (existing === undefined) {
    setSlot(state, name, listener);
    count = 1;
  } else if (typeof existing === "function") {
    setSlot(state, name, prepend ? [listener, existing] : [existing, listener]);
    count = 2;
  } else {
    // Copy-on-write: keep listener arrays immutable so emit() can iterate
    // directly without allocating a snapshot copy on every dispatch.
    const next = existing.slice();
    if (prepend) next.unshift(listener);
    else next.push(listener);
    setSlot(state, name, next);
    count = next.length;
  }
  const limit = state.limit ?? defaultLimit;
  if (limit > 0 && count > limit) {
    let warned = state.warned;
    if (warned === undefined) {
      warned = new Map<Name, boolean>();
      state.warned = warned;
    }
    if (!warned.get(name)) {
      warned.set(name, true);
      emitEmitterMaxListenersWarning(emitter, name, count, limit);
    }
  }
  return emitter;
}

function removeListenerImpl<Events>(
  emitter: EventEmitterBase<Events>,
  rawName: Name,
  listener: Listener,
): EventEmitterBase<Events> {
  if (typeof listener !== "function")
    throw invalidArgument("listener", "of type function", listener);
  const name = normalizeName(rawName);
  const state = ensureState(emitter);
  const slot = getSlot(state, name);
  if (slot === undefined) return emitter;
  if (typeof slot === "function") {
    if (slot === listener || slot.listener === listener) {
      deleteSlot(state, name);
      if (state.hasRemoveListener)
        emit2(emitter, state, "removeListener", name, slot.listener ?? slot);
    }
    return emitter;
  }
  for (let index = slot.length - 1; index >= 0; index--) {
    const entry = slot[index];
    if (
      entry !== undefined &&
      (entry === listener || entry.listener === listener)
    ) {
      if (slot.length === 1) deleteSlot(state, name);
      else if (slot.length === 2) {
        const remaining = slot[index === 0 ? 1 : 0];
        if (remaining !== undefined) setSlot(state, name, remaining);
        else deleteSlot(state, name);
      } else {
        const next = slot.slice();
        next.splice(index, 1);
        setSlot(state, name, next);
      }
      if (state.hasRemoveListener)
        emit2(emitter, state, "removeListener", name, entry.listener ?? entry);
      break;
    }
  }
  return emitter;
}

function removeAllForName<Events>(
  emitter: EventEmitterBase<Events>,
  state: EmitterState,
  name: Name,
): void {
  const slot = getSlot(state, name);
  if (slot === undefined) return;
  if (!state.hasRemoveListener) {
    deleteSlot(state, name);
    return;
  }
  if (typeof slot === "function") {
    removeListenerImpl(emitter, name, slot);
    return;
  }
  const list = slot.slice();
  for (let index = list.length - 1; index >= 0; index--) {
    const entry = list[index];
    if (entry !== undefined) removeListenerImpl(emitter, name, entry);
  }
}

class EventEmitterBase<Events = unknown> {
  static EventEmitter: typeof EventEmitterBase = EventEmitterBase;
  static EventEmitterAsyncResource: typeof EventEmitterAsyncResource;
  static once = once;
  static on = on;
  static addAbortListener = addAbortListener;
  static getEventListeners = getEventListeners;
  static getMaxListeners = getMaxListeners;
  static setMaxListeners = setMaxListeners;
  static listenerCount = listenerCount;
  static errorMonitor = errorMonitor;
  static captureRejectionSymbol = captureRejectionSymbol;
  static get defaultMaxListeners(): number {
    return defaultLimit;
  }
  static set defaultMaxListeners(value: number) {
    defaultLimit = checkedLimit(value, "defaultMaxListeners", 0, false);
    const syncFast = schedulingFunction("createEventEmitterEmit");
    if (typeof syncFast === "function") syncFast(defaultLimit, 3);
    syncEventTargetDefaultLimit(defaultLimit);
  }
  static get captureRejections(): boolean {
    return defaultCapture;
  }
  static set captureRejections(value: boolean) {
    if (typeof value !== "boolean")
      throw invalidArgument(
        "EventEmitter.captureRejections",
        "of type boolean",
        value,
      );
    defaultCapture = value;
  }

  _tintEvents?: EmitterState | undefined;
  readonly __eventsBrand?: Events;

  constructor(options?: { readonly captureRejections?: boolean }) {
    initEventEmitter(this, options);
  }

  addListener(name: Name, listener: Listener): EventEmitterBase<Events> {
    return addListenerImpl(this, name, listener, false);
  }
  on(name: Name, listener: Listener): EventEmitterBase<Events> {
    return addListenerImpl(this, name, listener, false);
  }
  once(name: Name, listener: Listener): EventEmitterBase<Events> {
    if (typeof listener !== "function")
      throw invalidArgument("listener", "of type function", listener);
    return this.on(name, onceWrap(this, name, listener));
  }
  prependListener(name: Name, listener: Listener): EventEmitterBase<Events> {
    return addListenerImpl(this, name, listener, true);
  }
  prependOnceListener(
    name: Name,
    listener: Listener,
  ): EventEmitterBase<Events> {
    if (typeof listener !== "function")
      throw invalidArgument("listener", "of type function", listener);
    return this.prependListener(name, onceWrap(this, name, listener));
  }
  removeListener(name: Name, listener: Listener): EventEmitterBase<Events> {
    return removeListenerImpl(this, name, listener);
  }
  off(name: Name, listener: Listener): EventEmitterBase<Events> {
    return removeListenerImpl(this, name, listener);
  }
  removeAllListeners(
    ...args: readonly (Name | undefined)[]
  ): EventEmitterBase<Events> {
    const state = ensureState(this);
    if (args.length === 0) {
      const keys = Array.from(state.listeners.keys());
      const hot = state.hotName;
      if (hot !== undefined) keys.push(hot);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (key !== undefined && key !== "removeListener")
          removeAllForName(this, state, key);
      }
      removeAllForName(this, state, "removeListener");
    } else {
      const name = args[0];
      removeAllForName(
        this,
        state,
        name === undefined ? "undefined" : normalizeName(name),
      );
    }
    return this;
  }
  emit(rawName: Name, ...args: unknown[]): boolean {
    const name = normalizeName(rawName);
    const existing = this._tintEvents;
    const state =
      existing !== undefined && existing.owner === this
        ? existing
        : ensureState(this);
    const argc = args.length;
    if (argc === 1) {
      const a0 = args[0];
      if (name !== "error") {
        const slot =
          state.hotName === name ? state.hotSlot : state.listeners.get(name);
        if (slot === undefined) return false;
        const capture = state.capture;
        if (typeof slot === "function") {
          const result: unknown = slot.call(this, a0);
          if (capture && result !== undefined && result !== null)
            observeRejection(this, state, result, name, args);
          return true;
        }
        for (let i = 0; i < slot.length; i++) {
          const entry = slot[i];
          if (entry === undefined) continue;
          const result: unknown = entry.call(this, a0);
          if (capture && result !== undefined && result !== null)
            observeRejection(this, state, result, name, args);
        }
        return true;
      }
      return emit1(this, state, name, a0);
    }
    if (argc === 2) {
      const a0 = args[0];
      const a1 = args[1];
      if (name !== "error") {
        const slot =
          state.hotName === name ? state.hotSlot : state.listeners.get(name);
        if (slot === undefined) return false;
        const capture = state.capture;
        if (typeof slot === "function") {
          const result: unknown = slot.call(this, a0, a1);
          if (capture && result !== undefined && result !== null)
            observeRejection(this, state, result, name, args);
          return true;
        }
        for (let i = 0; i < slot.length; i++) {
          const entry = slot[i];
          if (entry === undefined) continue;
          const result: unknown = entry.call(this, a0, a1);
          if (capture && result !== undefined && result !== null)
            observeRejection(this, state, result, name, args);
        }
        return true;
      }
      return emit2(this, state, name, a0, a1);
    }
    if (argc === 0) {
      if (name !== "error") {
        const slot =
          state.hotName === name ? state.hotSlot : state.listeners.get(name);
        if (slot === undefined) return false;
        const capture = state.capture;
        if (typeof slot === "function") {
          const result: unknown = slot.call(this);
          if (capture && result !== undefined && result !== null)
            observeRejection(this, state, result, name, args);
          return true;
        }
        for (let i = 0; i < slot.length; i++) {
          const entry = slot[i];
          if (entry === undefined) continue;
          const result: unknown = entry.call(this);
          if (capture && result !== undefined && result !== null)
            observeRejection(this, state, result, name, args);
        }
        return true;
      }
      return emit0(this, state, name);
    }
    if (argc === 3) return emit3(this, state, name, args[0], args[1], args[2]);
    return emitMany(this, state, name, args);
  }
  rawListeners(rawName: Name): Listener[] {
    const state = ensureState(this);
    const slot = getSlot(state, normalizeName(rawName));
    if (slot === undefined) return [];
    return typeof slot === "function" ? [slot] : slot.slice();
  }
  listeners(rawName: Name): Listener[] {
    const state = ensureState(this);
    const slot = getSlot(state, normalizeName(rawName));
    if (slot === undefined) return [];
    if (typeof slot === "function") return [slot.listener ?? slot];
    return slot.map((entry: RegisteredListener) => entry.listener ?? entry);
  }
  listenerCount(rawName: Name, listener?: Listener): number {
    const state = ensureState(this);
    const slot = getSlot(state, normalizeName(rawName));
    if (slot === undefined) return 0;
    if (typeof slot === "function") {
      if (listener === undefined) return 1;
      return slot === listener || slot.listener === listener ? 1 : 0;
    }
    if (listener === undefined) return slot.length;
    let count = 0;
    for (let i = 0; i < slot.length; i++) {
      const entry = slot[i];
      if (
        entry !== undefined &&
        (entry === listener || entry.listener === listener)
      )
        count++;
    }
    return count;
  }
  eventNames(): Name[] {
    const state = ensureState(this);
    const hot = state.hotName;
    if (state.listeners.size === 0) return hot === undefined ? [] : [hot];
    const strings: Name[] = [];
    const symbols: Name[] = [];
    for (const key of state.listeners.keys()) {
      if (typeof key === "symbol") symbols.push(key);
      else strings.push(key);
    }
    if (hot !== undefined) {
      if (typeof hot === "symbol") symbols.push(hot);
      else strings.push(hot);
    }
    if (symbols.length === 0) return strings;
    for (let i = 0; i < symbols.length; i++) {
      const sym = symbols[i];
      if (sym !== undefined) strings.push(sym);
    }
    return strings;
  }
  setMaxListeners(value: number): EventEmitterBase<Events> {
    const state = ensureState(this);
    state.limit = checkedLimit(value, "setMaxListeners", 0, false);
    return this;
  }
  getMaxListeners(): number {
    const state = ensureState(this);
    return state.limit ?? defaultLimit;
  }
}

Object.defineProperty(EventEmitterBase, "name", {
  value: "EventEmitter",
  configurable: true,
});
EventEmitterBase.prototype.on = EventEmitterBase.prototype.addListener;
for (const key of Reflect.ownKeys(EventEmitterBase.prototype)) {
  if (key !== "constructor")
    Object.defineProperty(EventEmitterBase.prototype, key, {
      enumerable: true,
    });
}

export type EventEmitter<Events = unknown> = EventEmitterBase<Events>;
export const EventEmitter: typeof EventEmitterBase = new Proxy(
  EventEmitterBase,
  {
    apply(_target, thisArg, argList): undefined {
      const rawOptions: unknown = argList[0];
      const options =
        rawOptions !== null &&
        rawOptions !== undefined &&
        typeof rawOptions === "object"
          ? {
              captureRejections: Reflect.get(rawOptions, "captureRejections"),
            }
          : undefined;
      if (
        options !== undefined &&
        options.captureRejections !== undefined &&
        typeof options.captureRejections !== "boolean"
      )
        throw invalidArgument(
          "options.captureRejections",
          "of type boolean",
          options.captureRejections,
        );
      initEventEmitter(
        thisArg,
        options !== undefined && typeof options.captureRejections === "boolean"
          ? { captureRejections: options.captureRejections }
          : undefined,
      );
      return undefined;
    },
  },
);
EventEmitterBase.EventEmitter = EventEmitter;

{
  const createFastEmit = schedulingFunction("createEventEmitterEmit");
  if (typeof createFastEmit === "function") {
    invalidateFastEmitCache = (): void => {
      createFastEmit(undefined, 4);
    };
    const fastEmit: unknown = createFastEmit(EventEmitterBase.prototype.emit);
    if (typeof fastEmit === "function") {
      Object.defineProperty(EventEmitterBase.prototype, "emit", {
        value: fastEmit,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    const fastAdd: unknown = createFastEmit(
      EventEmitterBase.prototype.addListener,
      1,
    );
    if (typeof fastAdd === "function") {
      Object.defineProperty(EventEmitterBase.prototype, "addListener", {
        value: fastAdd,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      Object.defineProperty(EventEmitterBase.prototype, "on", {
        value: fastAdd,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    const fastRemove: unknown = createFastEmit(
      EventEmitterBase.prototype.removeListener,
      2,
    );
    if (typeof fastRemove === "function") {
      Object.defineProperty(EventEmitterBase.prototype, "removeListener", {
        value: fastRemove,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      Object.defineProperty(EventEmitterBase.prototype, "off", {
        value: fastRemove,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
  }
}

const targetLimit = new WeakMap<object, number>();
const targetWarned = new WeakMap<object, Set<string>>();

function objectValue(value: unknown): object | undefined {
  if (
    (typeof value === "object" && value !== null) ||
    typeof value === "function"
  )
    return value;
  return undefined;
}

/** Node's static helpers accept emitters with a public subscription protocol. */
function methodOf(value: unknown, key: Name): Function | undefined {
  const object = objectValue(value);
  if (object === undefined) return undefined;
  const method: unknown = Reflect.get(object, key);
  return typeof method === "function" ? method : undefined;
}

function isTarget(value: unknown): boolean {
  return (
    methodOf(value, "addEventListener") !== undefined &&
    methodOf(value, "removeEventListener") !== undefined
  );
}
function isEmitter(value: unknown): boolean {
  return (
    methodOf(value, "on") !== undefined &&
    methodOf(value, "removeListener") !== undefined
  );
}

function registration(
  emitter: unknown,
  name: Name,
  listener: Listener,
): () => void {
  const subscribe = methodOf(emitter, "on");
  const unsubscribe = methodOf(emitter, "removeListener");
  if (subscribe !== undefined && unsubscribe !== undefined) {
    Reflect.apply(subscribe, emitter, [name, listener]);
    return (): void => {
      Reflect.apply(unsubscribe, emitter, [name, listener]);
    };
  }
  const add = methodOf(emitter, "addEventListener");
  const remove = methodOf(emitter, "removeEventListener");
  if (add === undefined || remove === undefined)
    throw invalidArgument(
      "emitter",
      "an instance of EventEmitter or EventTarget",
      emitter,
    );
  const key = String(name);
  Reflect.apply(add, emitter, [key, listener]);
  return (): void => {
    Reflect.apply(remove, emitter, [key, listener]);
  };
}
function validateSignal(signal: AbortSignal | undefined): void {
  if (signal !== undefined && !(signal instanceof AbortSignal))
    throw invalidArgument("signal", "an instance of AbortSignal", signal);
}

export { addAbortListener, type AbortSubscription };

export function once(
  emitter: unknown,
  name: Name,
  options?: WaitOptions,
): Promise<unknown[]> {
  return new Promise<unknown[]>((resolve, reject) => {
    const cleanup: (() => void)[] = [];
    let settled = false;
    function retain(remove: () => void): void {
      if (settled) remove();
      else cleanup.push(remove);
    }
    function finish(): boolean {
      if (settled) return false;
      settled = true;
      for (const remove of cleanup.splice(0)) remove();
      return true;
    }
    try {
      const signal = options?.signal;
      validateSignal(signal);
      if (signal?.aborted === true) throw abortError(signal.reason);
      retain(
        registration(emitter, name, (...args: unknown[]): void => {
          if (finish()) resolve(args);
        }),
      );
      if (!settled && name !== "error" && isEmitter(emitter))
        retain(
          registration(emitter, "error", (reason: unknown): void => {
            if (finish()) reject(reason);
          }),
        );
      if (!settled && signal !== undefined) {
        const subscription = addAbortListener(signal, (): void => {
          if (finish()) reject(abortError(signal.reason));
        });
        retain((): void => subscription[dispose]?.());
      }
    } catch (error) {
      finish();
      reject(error);
    }
  });
}

class Deque<T> {
  #items: (T | undefined)[] = [];
  #head = 0;
  get size(): number {
    return this.#items.length - this.#head;
  }
  push(value: T): void {
    this.#items.push(value);
  }
  shift(): T | undefined {
    if (this.#head >= this.#items.length) return undefined;
    const value = this.#items[this.#head];
    this.#items[this.#head] = undefined;
    this.#head++;
    if (this.#head >= this.#items.length) {
      this.#items.length = 0;
      this.#head = 0;
    } else if (this.#head >= 64 && this.#head * 2 >= this.#items.length) {
      this.#items = this.#items.slice(this.#head);
      this.#head = 0;
    }
    return value;
  }
  drain(): T[] {
    const result: T[] = [];
    while (this.#head < this.#items.length) {
      const value = this.#items[this.#head];
      this.#items[this.#head] = undefined;
      this.#head++;
      if (value !== undefined) result.push(value);
    }
    this.#items.length = 0;
    this.#head = 0;
    return result;
  }
}

export function on(
  emitter: unknown,
  name: Name,
  options?: IteratorOptions,
): AsyncIterableIterator<unknown[]> {
  const signal = options?.signal;
  validateSignal(signal);
  if (signal?.aborted === true) throw abortError(signal.reason);
  const high = checkedLimit(
    options?.highWaterMark ?? options?.highWatermark ?? Number.MAX_SAFE_INTEGER,
    "options.highWaterMark",
    1,
    true,
  );
  const low = checkedLimit(
    options?.lowWaterMark ?? options?.lowWatermark ?? 1,
    "options.lowWaterMark",
    1,
    true,
  );
  const queue = new Deque<unknown[]>();
  const waiting = new Deque<{
    resolve: (result: IteratorResult<unknown[]>) => void;
    reject: (reason: unknown) => void;
  }>();
  const cleanup: (() => void)[] = [];
  let closed = false;
  let failed = false;
  let failure: unknown;
  let paused = false;
  function retain(remove: () => void): void {
    if (closed) remove();
    else cleanup.push(remove);
  }
  function finish(): void {
    if (closed) return;
    closed = true;
    for (const remove of cleanup.splice(0)) remove();
    for (const reader of waiting.drain())
      reader.resolve({ done: true, value: undefined });
  }
  function fail(reason: unknown): void {
    if (closed) return;
    const reader = waiting.shift();
    if (reader !== undefined) reader.reject(reason);
    else {
      failed = true;
      failure = reason;
    }
    finish();
  }
  try {
    retain(
      registration(emitter, name, (...args: unknown[]): void => {
        const reader = waiting.shift();
        if (reader !== undefined) reader.resolve({ value: args, done: false });
        else {
          queue.push(args);
          if (!paused && queue.size > high && isEmitter(emitter)) {
            paused = true;
            const pause = methodOf(emitter, "pause");
            if (pause !== undefined) Reflect.apply(pause, emitter, []);
          }
        }
      }),
    );
    if (name !== "error" && isEmitter(emitter))
      retain(registration(emitter, "error", fail));
    for (const key of options?.close ?? [])
      retain(registration(emitter, key, finish));
    if (signal !== undefined) {
      const subscription = addAbortListener(signal, (): void =>
        fail(abortError(signal.reason)),
      );
      retain((): void => subscription[dispose]?.());
    }
  } catch (error) {
    finish();
    throw error;
  }
  return {
    [Symbol.asyncIterator](): AsyncIterableIterator<unknown[]> {
      return this;
    },
    next(): Promise<IteratorResult<unknown[]>> {
      const value = queue.shift();
      if (value !== undefined) {
        if (paused && queue.size < low && isEmitter(emitter)) {
          paused = false;
          const resume = methodOf(emitter, "resume");
          if (resume !== undefined) Reflect.apply(resume, emitter, []);
        }
        return Promise.resolve({ done: false, value });
      }
      if (failed) {
        failed = false;
        return Promise.reject(failure);
      }
      if (closed) return Promise.resolve({ done: true, value: undefined });
      return new Promise<IteratorResult<unknown[]>>((resolve, reject) => {
        waiting.push({ resolve, reject });
      });
    },
    return(): Promise<IteratorResult<unknown[]>> {
      finish();
      return Promise.resolve({ done: true, value: undefined });
    },
    throw(reason: unknown): Promise<IteratorResult<unknown[]>> {
      fail(reason);
      return Promise.resolve({ done: true, value: undefined });
    },
  };
}

const targetListeners = Symbol.for("tint.web.eventTargetListeners");
const targetConfigureMaxListeners = Symbol.for(
  "tint.web.eventTargetConfigureMaxListeners",
);
const targetSetMaxListeners = Symbol.for("tint.web.eventTargetSetMaxListeners");
const targetHookInstalled = Symbol.for("tint.events.targetMaxListenersHook");

function eventTargetPrototype(): object | undefined {
  const ctor: unknown = Reflect.get(globalThis, "EventTarget");
  if (typeof ctor !== "function") return undefined;
  return objectValue(Reflect.get(ctor, "prototype"));
}

function syncEventTargetDefaultLimit(limit: number): void {
  const protoObj = eventTargetPrototype();
  if (protoObj === undefined) return;
  const configure = methodOf(protoObj, targetConfigureMaxListeners);
  if (configure !== undefined) Reflect.apply(configure, protoObj, [limit]);
}

function handleEventTargetMaxListenersExceeded(
  target: unknown,
  type: unknown,
  count: unknown,
  limit: unknown,
): void {
  const obj = objectValue(target);
  if (
    obj === undefined ||
    typeof count !== "number" ||
    typeof limit !== "number"
  )
    return;
  const key = String(type);
  let warned = targetWarned.get(obj);
  if (warned === undefined) {
    warned = new Set<string>();
    targetWarned.set(obj, warned);
  }
  if (!warned.has(key)) {
    warned.add(key);
    emitTargetMaxListenersWarning(obj, key, count, limit);
  }
}

function installEventTargetMaxListenersHook(): void {
  const protoObj = eventTargetPrototype();
  if (protoObj === undefined) return;
  if (Reflect.get(protoObj, targetHookInstalled) === true) return;
  const configure = methodOf(protoObj, targetConfigureMaxListeners);
  if (configure === undefined) return;
  Object.defineProperty(protoObj, targetHookInstalled, {
    value: true,
    configurable: true,
    enumerable: false,
  });
  Reflect.apply(configure, protoObj, [
    defaultLimit,
    handleEventTargetMaxListenersExceeded,
  ]);
}

installEventTargetMaxListenersHook();

export function getEventListeners(emitter: unknown, name: Name): unknown[] {
  const lookup =
    methodOf(emitter, "listeners") ?? methodOf(emitter, targetListeners);
  if (lookup !== undefined) return Reflect.apply(lookup, emitter, [name]);
  throw invalidArgument(
    "emitter",
    "an instance of EventEmitter or EventTarget",
    emitter,
  );
}
export function getMaxListeners(emitter: unknown): number {
  if (emitter instanceof EventEmitter) return emitter.getMaxListeners();
  const target = objectValue(emitter);
  if (target !== undefined && isTarget(target))
    return targetLimit.get(target) ?? defaultLimit;
  throw invalidArgument(
    "emitter",
    "an instance of EventEmitter or EventTarget",
    emitter,
  );
}
export function setMaxListeners(n = defaultLimit, ...targets: unknown[]): void {
  checkedLimit(n, "setMaxListeners", 0, false);
  if (targets.length === 0) {
    defaultLimit = n;
    syncEventTargetDefaultLimit(n);
  }
  for (const value of targets) {
    if (value instanceof EventEmitter) value.setMaxListeners(n);
    else {
      const target = objectValue(value);
      if (target === undefined || !isTarget(target))
        throw invalidArgument(
          "eventTargets",
          "an instance of EventEmitter or EventTarget",
          value,
        );
      targetLimit.set(target, n);
      const setTargetLimit = methodOf(target, targetSetMaxListeners);
      if (setTargetLimit !== undefined)
        Reflect.apply(setTargetLimit, target, [n]);
    }
  }
}
export function listenerCount(emitter: EventEmitter, name: Name): number {
  return emitter.listenerCount(name);
}

export interface EventEmitterAsyncResourceOptions {
  readonly name?: string;
  readonly triggerAsyncId?: number;
  readonly requireManualDestroy?: boolean;
  readonly captureRejections?: boolean;
}

class EventEmitterReferencingAsyncResource<
  Events = unknown,
> extends AsyncResource {
  readonly eventEmitter: EventEmitterAsyncResource<Events>;

  constructor(
    emitter: EventEmitterAsyncResource<Events>,
    type: string,
    options?: {
      readonly triggerAsyncId?: number;
      readonly requireManualDestroy?: boolean;
    },
  ) {
    super(type, options);
    this.eventEmitter = emitter;
  }
}

export class EventEmitterAsyncResource<
  Events = unknown,
> extends EventEmitterBase<Events> {
  readonly #asyncResource: EventEmitterReferencingAsyncResource<Events>;

  constructor(options?: string | EventEmitterAsyncResourceOptions) {
    let name: string;
    let opts: EventEmitterAsyncResourceOptions;
    if (typeof options === "string") {
      name = options;
      opts = {};
    } else {
      opts =
        options !== null && options !== undefined && typeof options === "object"
          ? options
          : {};
      if (opts.name === undefined) {
        if (new.target === EventEmitterAsyncResource)
          throw invalidArgument("options.name", "of type string", undefined);
        name = new.target.name;
      } else if (typeof opts.name !== "string") {
        throw invalidArgument("options.name", "of type string", opts.name);
      } else {
        name = opts.name;
      }
    }
    super(opts);
    this.#asyncResource = new EventEmitterReferencingAsyncResource(
      this,
      name,
      opts,
    );
  }

  get asyncResource(): EventEmitterReferencingAsyncResource<Events> {
    return this.#asyncResource;
  }

  get asyncId(): number {
    return this.#asyncResource.asyncId();
  }

  get triggerAsyncId(): number {
    return this.#asyncResource.triggerAsyncId();
  }

  emitDestroy(): void {
    this.#asyncResource.emitDestroy();
  }

  override emit(name: Name, ...args: unknown[]): boolean {
    return this.#asyncResource.runInAsyncScope(
      EventEmitterBase.prototype.emit,
      this,
      name,
      ...args,
    );
  }
}

EventEmitterBase.EventEmitterAsyncResource = EventEmitterAsyncResource;

export default EventEmitter;
