import { copyLatin1, latin1Text } from "@tint/foundation/text/latin1";
import { createArrayFromList } from "./array-like.ts";
import { isCallableObject } from "./call.ts";
import {
  captureErrorStack,
  createRuntimeError,
  rejectUnsupportedExecution,
  type ErrorRealm,
} from "./errors.ts";
import { callObjectValueOrThrow, stringValueOrThrow } from "./fused-results.ts";
import {
  builtinAccessor,
  builtinFunction,
  builtinFunctionMetadata,
  builtinProperty,
  builtinRegisterFunction,
} from "./intrinsics.ts";
import {
  closeScriptIterator,
  getScriptIterator,
  stepScriptIterator,
} from "./iteration.ts";
import { enqueueScriptJob } from "./jobs.ts";
import {
  configurableField,
  enumerableField,
  getField,
  setField,
  valueField,
  writableField,
} from "../descriptors/index.ts";
import {
  allocOrdinaryObject1,
  createConstructorObject,
  createObject,
  defineOwnProperty,
  ensureExoticSlots,
  exoticSlots,
  getProperty,
  hasProperty,
  objectFlagDictionary,
  type ObjectCall,
  type ObjectHooks,
  type OrdinaryObject,
  type OrdinaryPropertyShape,
} from "./operations.ts";
import {
  registeredSymbol,
  scriptPropertyKeyOrder,
  wellKnownSymbol,
  type ScriptPropertyKey,
} from "./symbols.ts";
import { setIntegrityLevel } from "./integrity.ts";
import {
  callRegisterObjectValue,
  scriptBoolean,
  viewObjectValue,
} from "./values.ts";
import {
  addWeakCell,
  createWeakCollectionData,
  deleteWeakCell,
  findWeakCell,
  type WeakCollectionData,
} from "./weak-storage.ts";

type RealmObject = OrdinaryObject<ScriptPropertyKey, unknown>;
export interface WebEventListenerEntry {
  readonly type: string;
  readonly callback: RealmObject;
  readonly callable: boolean;
  readonly capture: boolean;
  readonly once: boolean;
  readonly passive: boolean;
  readonly resistStop: boolean;
  readonly nodeStyle: boolean;
  readonly typed: ((value: unknown) => void) | undefined;
  unsubscribe: (() => void) | undefined;
  removed: boolean;
}
export interface WebEventTargetState {
  readonly owner: RealmObject;
  listeners: WebEventListenerEntry[];
  dispatchDepth: number;
  abortListeners: number;
  maxListeners: number;
  onNewListener: ((type: string, count: number) => void) | undefined;
  onRemoveListener: ((type: string, count: number) => void) | undefined;
}
export interface WebMessageEventState {
  readonly data: unknown;
  readonly origin: string;
  readonly lastEventId: string;
  readonly source: unknown;
  readonly ports: RealmObject;
}
interface EventState {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  readonly composed: boolean;
  readonly detail: unknown;
  readonly custom: boolean;
  readonly timeStamp: number;
  trusted: boolean;
  target: RealmObject | null;
  currentTarget: RealmObject | null;
  dispatching: boolean;
  stopped: boolean;
  immediate: boolean;
  passive: boolean;
  canceled: boolean;
}
interface SignalState {
  aborted: boolean;
  reason: unknown;
  readonly composite: boolean;
  isPinned: boolean;
  algorithms: Set<() => void> | undefined;
  weakDependents: WeakCollectionData | undefined;
  strongDependents: Set<RealmObject> | undefined;
  pinned: Set<RealmObject> | undefined;
  weakSources: unknown[] | undefined;
  strongSources: RealmObject[] | undefined;
  onabort: RealmObject | undefined;
}
export interface WebEventSlots {
  event: EventState | undefined;
  messageEvent: WebMessageEventState | undefined;
  target: WebEventTargetState | undefined;
  signal: SignalState | undefined;
  controllerSignal: RealmObject | undefined;
  exception: { readonly name: string; readonly message: string } | undefined;
}

const legacyExceptions = [
  "IndexSizeError",
  "DOMStringSizeError",
  "HierarchyRequestError",
  "WrongDocumentError",
  "InvalidCharacterError",
  "NoDataAllowedError",
  "NoModificationAllowedError",
  "NotFoundError",
  "NotSupportedError",
  "InUseAttributeError",
  "InvalidStateError",
  "SyntaxError",
  "InvalidModificationError",
  "NamespaceError",
  "InvalidAccessError",
  "ValidationError",
  "TypeMismatchError",
  "SecurityError",
  "NetworkError",
  "AbortError",
  "URLMismatchError",
  "QuotaExceededError",
  "TimeoutError",
  "InvalidNodeTypeError",
  "DataCloneError",
];
const exceptionConstants = [
  "INDEX_SIZE_ERR",
  "DOMSTRING_SIZE_ERR",
  "HIERARCHY_REQUEST_ERR",
  "WRONG_DOCUMENT_ERR",
  "INVALID_CHARACTER_ERR",
  "NO_DATA_ALLOWED_ERR",
  "NO_MODIFICATION_ALLOWED_ERR",
  "NOT_FOUND_ERR",
  "NOT_SUPPORTED_ERR",
  "INUSE_ATTRIBUTE_ERR",
  "INVALID_STATE_ERR",
  "SYNTAX_ERR",
  "INVALID_MODIFICATION_ERR",
  "NAMESPACE_ERR",
  "INVALID_ACCESS_ERR",
  "VALIDATION_ERR",
  "TYPE_MISMATCH_ERR",
  "SECURITY_ERR",
  "NETWORK_ERR",
  "ABORT_ERR",
  "URL_MISMATCH_ERR",
  "QUOTA_EXCEEDED_ERR",
  "TIMEOUT_ERR",
  "INVALID_NODE_TYPE_ERR",
  "DATA_CLONE_ERR",
];

function eventSlots(object: RealmObject): WebEventSlots {
  const slots = ensureExoticSlots(object);
  const existing = slots.internalWebEvents;
  if (existing !== undefined) return existing;
  const state: WebEventSlots = {
    event: undefined,
    messageEvent: undefined,
    target: undefined,
    signal: undefined,
    controllerSignal: undefined,
    exception: undefined,
  };
  slots.internalWebEvents = state;
  return state;
}

function countTargetListeners(
  state: WebEventTargetState,
  type: string,
): number {
  let count = 0;
  for (let i = 0; i < state.listeners.length; i++) {
    const entry = state.listeners[i];
    if (entry !== undefined && !entry.removed && entry.type === type) count++;
  }
  return count;
}

export function initWebEventTarget(
  object: RealmObject,
  onNewListener?: (type: string, count: number) => void,
  onRemoveListener?: (type: string, count: number) => void,
): WebEventTargetState {
  const state: WebEventTargetState = {
    owner: object,
    listeners: [],
    dispatchDepth: 0,
    abortListeners: 0,
    maxListeners: -1,
    onNewListener,
    onRemoveListener,
  };
  eventSlots(object).target = state;
  return state;
}

export function getWebEventTargetState(
  object: RealmObject,
): WebEventTargetState | undefined {
  return exoticSlots(object).internalWebEvents?.target;
}

export function addWebEventTargetListener(
  state: WebEventTargetState,
  type: string,
  callback: RealmObject,
  once: boolean,
  nodeStyle: boolean,
  typed?: (value: unknown) => void,
): WebEventListenerEntry {
  const entry: WebEventListenerEntry = {
    type,
    callback,
    callable: isCallableObject<ScriptPropertyKey, unknown>(callback),
    capture: false,
    once,
    passive: false,
    resistStop: false,
    nodeStyle,
    typed,
    removed: false,
    unsubscribe: undefined,
  };
  if (state.dispatchDepth > 0) state.listeners = state.listeners.slice();
  state.listeners.push(entry);
  if (type === "abort") state.abortListeners += 1;
  const onNew = state.onNewListener;
  if (onNew !== undefined) onNew(type, countTargetListeners(state, type));
  return entry;
}

export function removeWebEventTargetListener(
  state: WebEventTargetState,
  entry: WebEventListenerEntry,
): void {
  if (entry.removed) return;
  entry.removed = true;
  entry.unsubscribe?.();
  if (state.dispatchDepth > 0) state.listeners = state.listeners.slice();
  const index = state.listeners.indexOf(entry);
  if (index >= 0) state.listeners.splice(index, 1);
  if (entry.type === "abort") state.abortListeners -= 1;
  const onRemove = state.onRemoveListener;
  if (onRemove !== undefined)
    onRemove(entry.type, countTargetListeners(state, entry.type));
}

export function createWebMessageEvent(
  realm: ErrorRealm,
  type: string,
  data: unknown,
  ports: readonly unknown[],
  targetObject?: RealmObject | null,
): RealmObject {
  const hooks = realm.objectHooks;
  const prototype =
    realm.prototypes.get("message-event") ??
    realm.prototypes.get("event") ??
    realm.objectPrototype;
  const object = createObject<ScriptPropertyKey, unknown>(prototype);
  const portsArray = createArrayFromList(
    ports,
    0,
    realm.arrayPrototype,
    realm,
    hooks,
  );
  setIntegrityLevel<ScriptPropertyKey, unknown>(
    portsArray,
    true,
    hooks,
    scriptPropertyKeyOrder,
  );
  const slots = eventSlots(object);
  slots.event = {
    type,
    bubbles: false,
    cancelable: false,
    composed: false,
    detail: undefined,
    custom: false,
    trusted: false,
    timeStamp: 0,
    target: targetObject ?? null,
    currentTarget: targetObject ?? null,
    dispatching: targetObject !== undefined && targetObject !== null,
    stopped: false,
    immediate: false,
    passive: false,
    canceled: false,
  };
  slots.messageEvent = {
    data,
    origin: "",
    lastEventId: "",
    source: null,
    ports: portsArray,
  };
  return object;
}

export function createWebCustomEvent(
  realm: ErrorRealm,
  type: string,
  detail: unknown,
  targetObject?: RealmObject | null,
): RealmObject {
  const prototype =
    realm.prototypes.get("custom-event") ??
    realm.prototypes.get("event") ??
    realm.objectPrototype;
  const object = createObject<ScriptPropertyKey, unknown>(prototype);
  eventSlots(object).event = {
    type,
    bubbles: false,
    cancelable: false,
    composed: false,
    detail: detail === undefined ? null : detail,
    custom: true,
    trusted: false,
    timeStamp: 0,
    target: targetObject ?? null,
    currentTarget: targetObject ?? null,
    dispatching: targetObject !== undefined && targetObject !== null,
    stopped: false,
    immediate: false,
    passive: false,
    canceled: false,
  };
  return object;
}

export function finishWebEventDispatch(eventObject: RealmObject): void {
  const state = exoticSlots(eventObject).internalWebEvents?.event;
  if (state === undefined) return;
  state.dispatching = false;
  state.currentTarget = null;
  state.stopped = false;
  state.immediate = false;
  state.passive = false;
}

export function markWebEventTrusted(eventObject: RealmObject): void {
  const state = exoticSlots(eventObject).internalWebEvents?.event;
  if (state !== undefined) state.trusted = true;
}

export function installWebEventIntrinsics(
  global: RealmObject,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  realm.constructors.set("web-global", global);
  function typeError(): never {
    throw createRuntimeError(realm, "type");
  }
  function property(object: RealmObject, name: ScriptPropertyKey): unknown {
    return getProperty<ScriptPropertyKey, unknown>(object, name, object, hooks);
  }
  function objectOf(value: unknown): RealmObject {
    const result = viewObjectValue(value, global);
    if (result === undefined) return typeError();
    return result;
  }
  function text(value: unknown): string {
    return stringValueOrThrow(value, hooks, realm);
  }
  function truth(value: unknown): boolean {
    return scriptBoolean(value, global);
  }
  function member(value: unknown, key: string): unknown {
    if (value === undefined || value === null) return undefined;
    return property(objectOf(value), key);
  }
  function method(
    prototype: RealmObject,
    key: ScriptPropertyKey,
    name: string,
    length: number,
    call: ObjectCall<unknown>,
  ): void {
    builtinProperty(
      prototype,
      key,
      builtinFunction(realm.functionPrototype, name, length, call, hooks),
      true,
      true,
      hooks,
    );
  }
  const emptyArgs: readonly unknown[] = [];
  function getter(
    prototype: RealmObject,
    name: string,
    get: ObjectCall<unknown>,
    set?: ObjectCall<unknown>,
  ): void {
    let setterFn: RealmObject | undefined = undefined;
    if (set !== undefined) {
      const setter = set;
      setterFn = builtinRegisterFunction(
        realm.functionPrototype,
        realm,
        "set " + name,
        1,
        setter,
        (_callee, r, _newTarget, count, first): unknown =>
          setter(r, count >= 1 ? [first] : emptyArgs),
        hooks,
      );
    }
    builtinAccessor(
      prototype,
      name,
      builtinRegisterFunction(
        realm.functionPrototype,
        realm,
        "get " + name,
        0,
        get,
        (_callee, r): unknown => get(r, emptyArgs),
        hooks,
      ),
      setterFn,
      hooks,
    );
  }
  function constructor(
    name: string,
    length: number,
    prototype: RealmObject,
    init: (object: RealmObject, args: readonly unknown[]) => void,
    alloc?: (parent: RealmObject) => RealmObject,
  ): RealmObject {
    const result: RealmObject = createConstructorObject<
      ScriptPropertyKey,
      unknown
    >(
      realm.functionPrototype,
      (_receiver, _args): unknown => typeError(),
      (args, newTarget): unknown => {
        const parent =
          newTarget === result
            ? prototype
            : (viewObjectValue(
                property(objectOf(newTarget), "prototype"),
                global,
              ) ?? prototype);
        const instance =
          alloc !== undefined
            ? alloc(parent)
            : createObject<ScriptPropertyKey, unknown>(parent);
        init(instance, args);
        return instance;
      },
    );
    builtinFunctionMetadata(result, name, length, hooks);
    builtinProperty(result, "prototype", prototype, false, false, hooks);
    builtinProperty(prototype, "constructor", result, true, true, hooks);
    builtinProperty(
      prototype,
      wellKnownSymbol(realm.symbolRegistry, "toStringTag"),
      name,
      false,
      true,
      hooks,
    );
    builtinProperty(global, name, result, true, true, hooks);
    return result;
  }

  const exceptionPrototype = createObject<ScriptPropertyKey, unknown>(
    realm.prototypes.get("error") ?? realm.objectPrototype,
  );
  function exception(receiver: unknown): {
    readonly name: string;
    readonly message: string;
  } {
    const state = exoticSlots(objectOf(receiver)).internalWebEvents?.exception;
    if (state === undefined) return typeError();
    return state;
  }
  function codedError(
    kind: string,
    code: string,
    message: string,
  ): RealmObject {
    const error = createRuntimeError(realm, kind);
    builtinProperty(error, "message", message, true, true, hooks);
    builtinProperty(error, "code", code, true, true, hooks);
    return error;
  }
  function domException(message: string, name: string): RealmObject {
    const object = createObject<ScriptPropertyKey, unknown>(exceptionPrototype);
    eventSlots(object).exception = { name, message };
    captureErrorStack(object, realm.agent, exceptionPrototype, name, message);
    return object;
  }
  const domConstructor = constructor(
    "DOMException",
    0,
    exceptionPrototype,
    (object, args): void => {
      const message = args[0] === undefined ? "" : text(args[0]);
      const second = args[1];
      let name: string;
      const options =
        typeof second === "object" && second !== null
          ? viewObjectValue(second, global)
          : undefined;
      if (options !== undefined) {
        name = text(property(options, "name"));
        if (hasProperty<ScriptPropertyKey, unknown>(options, "cause"))
          builtinProperty(
            object,
            "cause",
            property(options, "cause"),
            true,
            true,
            hooks,
          );
      } else {
        name = second === undefined ? "Error" : text(second);
      }
      eventSlots(object).exception = { message, name };
      captureErrorStack(object, realm.agent, exceptionPrototype, name, message);
    },
  );
  realm.constructors.set("dom-exception", domConstructor);
  realm.prototypes.set("dom-exception", exceptionPrototype);
  function enumerableGetter(
    prototype: RealmObject,
    name: string,
    get: ObjectCall<unknown>,
  ): void {
    defineOwnProperty<ScriptPropertyKey, unknown>(
      prototype,
      name,
      {
        fields: getField | setField | enumerableField | configurableField,
        value: undefined,
        writable: false,
        get: builtinFunction(
          realm.functionPrototype,
          "get " + name,
          0,
          get,
          hooks,
        ),
        set: undefined,
        enumerable: true,
        configurable: true,
      },
      hooks,
    );
  }
  function webIdlConstant(
    target: RealmObject,
    key: string,
    value: number,
  ): void {
    defineOwnProperty<ScriptPropertyKey, unknown>(
      target,
      key,
      {
        fields:
          valueField | writableField | enumerableField | configurableField,
        value,
        writable: false,
        enumerable: true,
        configurable: false,
        get: undefined,
        set: undefined,
      },
      hooks,
    );
  }
  enumerableGetter(
    exceptionPrototype,
    "name",
    (receiver, _args): unknown => exception(receiver).name,
  );
  enumerableGetter(
    exceptionPrototype,
    "message",
    (receiver, _args): unknown => exception(receiver).message,
  );
  enumerableGetter(exceptionPrototype, "code", (receiver, _args): unknown => {
    const name = exception(receiver).name;
    if (
      name === "DOMStringSizeError" ||
      name === "NoDataAllowedError" ||
      name === "ValidationError"
    )
      return 0;
    return legacyExceptions.indexOf(name) + 1;
  });
  for (let index = 0; index < exceptionConstants.length; index++) {
    const key = exceptionConstants[index];
    if (key === undefined) continue;
    webIdlConstant(domConstructor, key, index + 1);
    webIdlConstant(exceptionPrototype, key, index + 1);
  }

  // WHATWG HTML forgiving-base64 `btoa` / `atob` globals (WinterTC ECMA-429).
  const base64EncodeTable = new Uint8Array(64);
  const base64Alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < 64; i++) {
    base64EncodeTable[i] = base64Alphabet.charCodeAt(i);
  }
  const base64DecodeTable = new Uint8Array(128);
  base64DecodeTable.fill(255);
  for (let i = 0; i < 64; i++) {
    base64DecodeTable[base64EncodeTable[i] ?? 0] = i;
  }
  base64DecodeTable[0x09] = 254;
  base64DecodeTable[0x0a] = 254;
  base64DecodeTable[0x0c] = 254;
  base64DecodeTable[0x0d] = 254;
  base64DecodeTable[0x20] = 254;
  base64DecodeTable[61] = 253;

  method(global, "btoa", "btoa", 1, (_receiver, args): unknown => {
    if (args.length === 0) return typeError();
    const input = text(args[0]);
    const len = input.length;
    if (len === 0) return "";
    const src = new Uint8Array(len);
    if (copyLatin1(input, 0, len, src, 0) !== len) {
      throw domException(
        "The string to be encoded contains characters outside of the Latin1 range.",
        "InvalidCharacterError",
      );
    }
    const fullGroups = Math.floor(len / 3);
    const rem = len - fullGroups * 3;
    const outLen = fullGroups * 4 + (rem === 0 ? 0 : 4);
    const out = new Uint8Array(outLen);
    let si = 0;
    let di = 0;
    const fullEnd = fullGroups * 3;
    while (si < fullEnd) {
      const b0 = src[si++] ?? 0;
      const b1 = src[si++] ?? 0;
      const b2 = src[si++] ?? 0;
      const triple = (b0 << 16) | (b1 << 8) | b2;
      out[di++] = base64EncodeTable[(triple >>> 18) & 63] ?? 0;
      out[di++] = base64EncodeTable[(triple >>> 12) & 63] ?? 0;
      out[di++] = base64EncodeTable[(triple >>> 6) & 63] ?? 0;
      out[di++] = base64EncodeTable[triple & 63] ?? 0;
    }
    if (rem === 1) {
      const b0 = src[si] ?? 0;
      out[di++] = base64EncodeTable[b0 >>> 2] ?? 0;
      out[di++] = base64EncodeTable[(b0 & 3) << 4] ?? 0;
      out[di++] = 61;
      out[di++] = 61;
    } else if (rem === 2) {
      const b0 = src[si] ?? 0;
      const b1 = src[si + 1] ?? 0;
      out[di++] = base64EncodeTable[b0 >>> 2] ?? 0;
      out[di++] = base64EncodeTable[((b0 & 3) << 4) | (b1 >>> 4)] ?? 0;
      out[di++] = base64EncodeTable[(b1 & 15) << 2] ?? 0;
      out[di++] = 61;
    }
    return latin1Text(out, 0, outLen);
  });
  method(global, "atob", "atob", 1, (_receiver, args): unknown => {
    if (args.length === 0) return typeError();
    const raw = text(args[0]);
    const rawLen = raw.length;
    if (rawLen === 0) return "";
    const src = new Uint8Array(rawLen);
    if (copyLatin1(raw, 0, rawLen, src, 0) !== rawLen) {
      throw domException(
        "The string to be decoded is not correctly encoded.",
        "InvalidCharacterError",
      );
    }
    const out = new Uint8Array(((rawLen + 3) >>> 2) * 3);
    let outIdx = 0;
    let i = 0;
    let nonWs = 0;
    const fastEnd = rawLen - 3;
    while (i < fastEnd) {
      const c0 = src[i] ?? 255;
      const c1 = src[i + 1] ?? 255;
      const c2 = src[i + 2] ?? 255;
      const c3 = src[i + 3] ?? 255;
      if ((c0 | c1 | c2 | c3) > 127) break;
      const v0 = base64DecodeTable[c0] ?? 255;
      const v1 = base64DecodeTable[c1] ?? 255;
      const v2 = base64DecodeTable[c2] ?? 255;
      const v3 = base64DecodeTable[c3] ?? 255;
      if ((v0 | v1 | v2 | v3) >= 64) break;
      const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
      out[outIdx++] = (triple >>> 16) & 0xff;
      out[outIdx++] = (triple >>> 8) & 0xff;
      out[outIdx++] = triple & 0xff;
      i += 4;
      nonWs += 4;
    }
    let buffer = 0;
    let bits = 0;
    let padCount = 0;
    for (; i < rawLen; i++) {
      const code = src[i] ?? 255;
      if (code > 127) {
        throw domException(
          "The string to be decoded is not correctly encoded.",
          "InvalidCharacterError",
        );
      }
      const val = base64DecodeTable[code] ?? 255;
      if (val < 64) {
        if (padCount > 0) {
          throw domException(
            "The string to be decoded is not correctly encoded.",
            "InvalidCharacterError",
          );
        }
        nonWs++;
        buffer = (buffer << 6) | val;
        bits += 6;
        if (bits >= 8) {
          bits -= 8;
          out[outIdx++] = (buffer >>> bits) & 0xff;
        }
      } else if (val === 254) {
        continue;
      } else if (val === 253) {
        padCount++;
        nonWs++;
        if (padCount > 2) {
          throw domException(
            "The string to be decoded is not correctly encoded.",
            "InvalidCharacterError",
          );
        }
      } else {
        throw domException(
          "The string to be decoded is not correctly encoded.",
          "InvalidCharacterError",
        );
      }
    }
    if ((padCount > 0 && (nonWs & 3) !== 0) || ((nonWs - padCount) & 3) === 1) {
      throw domException(
        "The string to be decoded is not correctly encoded.",
        "InvalidCharacterError",
      );
    }
    return latin1Text(out, 0, outIdx);
  });

  const eventPrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  const customPrototype = createObject<ScriptPropertyKey, unknown>(
    eventPrototype,
  );
  const messageEventPrototype = createObject<ScriptPropertyKey, unknown>(
    eventPrototype,
  );
  const timeOrigin = realm.wallClockMilliseconds?.() ?? 0;
  function eventRecord(
    type: string,
    options: unknown,
    custom: boolean,
    trusted: boolean,
  ): EventState {
    const hasOptions = options !== undefined && options !== null;
    const detail = custom && hasOptions ? member(options, "detail") : undefined;
    return {
      type,
      bubbles: hasOptions ? truth(member(options, "bubbles")) : false,
      cancelable: hasOptions ? truth(member(options, "cancelable")) : false,
      composed: hasOptions ? truth(member(options, "composed")) : false,
      detail: detail === undefined ? null : detail,
      custom,
      trusted,
      timeStamp: Math.max(
        0,
        (realm.wallClockMilliseconds?.() ?? timeOrigin) - timeOrigin,
      ),
      target: null,
      currentTarget: null,
      dispatching: false,
      stopped: false,
      immediate: false,
      passive: false,
      canceled: false,
    };
  }
  const isTrustedGetter = builtinFunction(
    realm.functionPrototype,
    "get isTrusted",
    0,
    (r, _a): unknown => event(r).trusted,
    hooks,
  );
  const isTrustedDescriptor = {
    fields: getField | setField | enumerableField | configurableField,
    value: undefined,
    writable: false,
    get: isTrustedGetter,
    set: undefined,
    enumerable: true,
    configurable: false,
  };
  function defineIsTrustedOwn(object: RealmObject): void {
    defineOwnProperty<ScriptPropertyKey, unknown>(
      object,
      "isTrusted",
      isTrustedDescriptor,
      hooks,
    );
  }
  let eventIsTrustedShape:
    OrdinaryPropertyShape<ScriptPropertyKey, unknown> | undefined = undefined;
  let eventIsTrustedFlags = 0;
  let eventIsTrustedSlot0: unknown = undefined;
  function createEventInstance(parent: RealmObject): RealmObject {
    const cachedShape = eventIsTrustedShape;
    if (parent === eventPrototype && cachedShape !== undefined) {
      return allocOrdinaryObject1(
        cachedShape,
        eventPrototype,
        eventIsTrustedFlags,
        0,
        eventIsTrustedSlot0,
      );
    }
    const instance = createObject<ScriptPropertyKey, unknown>(parent);
    defineIsTrustedOwn(instance);
    if (
      parent === eventPrototype &&
      eventIsTrustedShape === undefined &&
      (instance.internalFlags & objectFlagDictionary) === 0 &&
      instance.internalShape !== undefined
    ) {
      eventIsTrustedShape = instance.internalShape;
      eventIsTrustedFlags = instance.internalFlags;
      eventIsTrustedSlot0 = instance.internalValue0;
    }
    return instance;
  }
  const eventConstructor = constructor(
    "Event",
    1,
    eventPrototype,
    (object, args): void => {
      if (args.length === 0) return typeError();
      eventSlots(object).event = eventRecord(
        text(args[0]),
        args[1],
        false,
        false,
      );
    },
    createEventInstance,
  );
  realm.constructors.set("event", eventConstructor);
  realm.prototypes.set("event", eventPrototype);
  const customEventConstructor = constructor(
    "CustomEvent",
    1,
    customPrototype,
    (object, args): void => {
      if (args.length === 0) return typeError();
      eventSlots(object).event = eventRecord(
        text(args[0]),
        args[1],
        true,
        false,
      );
      defineIsTrustedOwn(object);
    },
  );
  realm.constructors.set("custom-event", customEventConstructor);
  realm.prototypes.set("custom-event", customPrototype);
  const messageEventConstructor = constructor(
    "MessageEvent",
    1,
    messageEventPrototype,
    (object, args): void => {
      if (args.length === 0) return typeError();
      const type = text(args[0]);
      const init = args[1];
      const rawData = member(init, "data");
      const rawOrigin = member(init, "origin");
      const rawLastEventId = member(init, "lastEventId");
      const rawSource = member(init, "source");
      const rawPorts = member(init, "ports");
      const portItems: unknown[] = [];
      if (rawPorts !== undefined && rawPorts !== null) {
        const iterator = getScriptIterator(rawPorts, realm, hooks);
        try {
          for (;;) {
            const step = stepScriptIterator(iterator);
            if (step.done) break;
            portItems.push(step.value);
          }
        } catch (err) {
          closeScriptIterator(iterator, true);
          throw err;
        }
      }
      const portsArray = createArrayFromList(
        portItems,
        0,
        realm.arrayPrototype,
        realm,
        hooks,
      );
      setIntegrityLevel<ScriptPropertyKey, unknown>(
        portsArray,
        true,
        hooks,
        scriptPropertyKeyOrder,
      );
      const slots = eventSlots(object);
      slots.event = eventRecord(type, init, false, false);
      slots.messageEvent = {
        data: rawData === undefined ? null : rawData,
        origin: rawOrigin === undefined ? "" : text(rawOrigin),
        lastEventId: rawLastEventId === undefined ? "" : text(rawLastEventId),
        source: rawSource === undefined ? null : rawSource,
        ports: portsArray,
      };
      defineIsTrustedOwn(object);
    },
  );
  realm.constructors.set("message-event", messageEventConstructor);
  realm.prototypes.set("message-event", messageEventPrototype);
  function messageEvent(receiver: unknown): WebMessageEventState {
    const state = exoticSlots(objectOf(receiver)).internalWebEvents
      ?.messageEvent;
    if (state === undefined) return typeError();
    return state;
  }
  getter(
    messageEventPrototype,
    "data",
    (r, _a): unknown => messageEvent(r).data,
  );
  getter(
    messageEventPrototype,
    "origin",
    (r, _a): unknown => messageEvent(r).origin,
  );
  getter(
    messageEventPrototype,
    "lastEventId",
    (r, _a): unknown => messageEvent(r).lastEventId,
  );
  getter(
    messageEventPrototype,
    "source",
    (r, _a): unknown => messageEvent(r).source,
  );
  getter(
    messageEventPrototype,
    "ports",
    (r, _a): unknown => messageEvent(r).ports,
  );
  function event(receiver: unknown): EventState {
    const state = exoticSlots(objectOf(receiver)).internalWebEvents?.event;
    if (state === undefined) return typeError();
    return state;
  }
  getter(eventPrototype, "type", (r, _a): unknown => event(r).type);
  getter(eventPrototype, "target", (r, _a): unknown => event(r).target);
  getter(eventPrototype, "srcElement", (r, _a): unknown => event(r).target);
  getter(
    eventPrototype,
    "currentTarget",
    (r, _a): unknown => event(r).currentTarget,
  );
  getter(eventPrototype, "bubbles", (r, _a): unknown => event(r).bubbles);
  getter(eventPrototype, "cancelable", (r, _a): unknown => event(r).cancelable);
  getter(eventPrototype, "composed", (r, _a): unknown => event(r).composed);
  getter(
    eventPrototype,
    "defaultPrevented",
    (r, _a): unknown => event(r).canceled,
  );
  getter(eventPrototype, "timeStamp", (r, _a): unknown => event(r).timeStamp);
  getter(eventPrototype, "eventPhase", (r, _a): unknown =>
    event(r).dispatching ? 2 : 0,
  );
  getter(customPrototype, "detail", (r, _a): unknown => {
    const state = event(r);
    if (!state.custom) return typeError();
    return state.detail;
  });
  const phases = ["NONE", "CAPTURING_PHASE", "AT_TARGET", "BUBBLING_PHASE"];
  for (let phase = 0; phase < phases.length; phase++) {
    const key = phases[phase];
    if (key === undefined) continue;
    builtinProperty(eventConstructor, key, phase, false, false, hooks);
    builtinProperty(eventPrototype, key, phase, false, false, hooks);
  }
  function cancel(state: EventState): void {
    if (state.cancelable && !state.passive) state.canceled = true;
  }
  getter(
    eventPrototype,
    "cancelBubble",
    (r, _a): unknown => event(r).stopped,
    (r, a): unknown => {
      if (truth(a[0])) event(r).stopped = true;
      return undefined;
    },
  );
  getter(
    eventPrototype,
    "returnValue",
    (r, _a): unknown => !event(r).canceled,
    (r, a): unknown => {
      if (!truth(a[0])) cancel(event(r));
      return undefined;
    },
  );
  method(
    eventPrototype,
    "stopPropagation",
    "stopPropagation",
    0,
    (r, _a): unknown => {
      event(r).stopped = true;
      return undefined;
    },
  );
  method(
    eventPrototype,
    "stopImmediatePropagation",
    "stopImmediatePropagation",
    0,
    (r, _a): unknown => {
      const state = event(r);
      state.stopped = true;
      state.immediate = true;
      return undefined;
    },
  );
  method(
    eventPrototype,
    "preventDefault",
    "preventDefault",
    0,
    (r, _a): unknown => {
      cancel(event(r));
      return undefined;
    },
  );
  method(
    eventPrototype,
    "composedPath",
    "composedPath",
    0,
    (r, _a): unknown => {
      const target = event(r).currentTarget;
      return createArrayFromList(
        target === null ? [] : [target],
        0,
        realm.arrayPrototype,
        realm,
        hooks,
      );
    },
  );
  method(eventPrototype, "initEvent", "initEvent", 1, (r, a): unknown => {
    if (a.length === 0) return typeError();
    const state = event(r);
    const type = text(a[0]);
    if (!state.dispatching) {
      state.type = type;
      state.bubbles = truth(a[1]);
      state.cancelable = truth(a[2]);
      state.canceled = false;
      state.stopped = false;
      state.immediate = false;
      state.target = null;
    }
    return undefined;
  });

  const targetPrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  const signalPrototype = createObject<ScriptPropertyKey, unknown>(
    targetPrototype,
  );
  function target(receiver: unknown): WebEventTargetState {
    const state = exoticSlots(objectOf(receiver)).internalWebEvents?.target;
    if (state === undefined) return typeError();
    return state;
  }
  function signal(receiver: unknown): SignalState {
    const state = exoticSlots(objectOf(receiver)).internalWebEvents?.signal;
    if (state === undefined) return typeError();
    return state;
  }
  function liveSignalObject(value: unknown): RealmObject | undefined {
    if (value === undefined) return undefined;
    return viewObjectValue(value, global);
  }
  function setSourcePin(
    sourceState: SignalState,
    dependent: RealmObject,
    pin: boolean,
  ): void {
    if (pin) {
      let pinned = sourceState.pinned;
      if (pinned === undefined) {
        pinned = new Set<RealmObject>();
        sourceState.pinned = pinned;
      }
      pinned.add(dependent);
    } else {
      const pinned = sourceState.pinned;
      if (pinned !== undefined) pinned.delete(dependent);
    }
  }
  function syncSignalPin(object: RealmObject, state: SignalState): void {
    if (!state.composite) return;
    const targetState = target(object);
    const algorithms = state.algorithms;
    const shouldPin =
      !state.aborted &&
      ((algorithms !== undefined && algorithms.size > 0) ||
        targetState.abortListeners > 0);
    if (shouldPin === state.isPinned) return;
    state.isPinned = shouldPin;
    const storage = realm.agent.weakStorage;
    const weakSources = state.weakSources;
    if (storage !== undefined && weakSources !== undefined) {
      for (const cell of weakSources) {
        const source = liveSignalObject(storage.key(cell));
        if (source === undefined) continue;
        setSourcePin(signal(source), object, shouldPin);
      }
    }
    const strongSources = state.strongSources;
    if (strongSources !== undefined) {
      for (const source of strongSources) {
        if (source === undefined) continue;
        setSourcePin(signal(source), object, shouldPin);
      }
    }
  }
  function syncTargetPin(state: WebEventTargetState): void {
    const signalState = exoticSlots(state.owner).internalWebEvents?.signal;
    if (signalState !== undefined) syncSignalPin(state.owner, signalState);
  }
  function drop(
    state: WebEventTargetState,
    entry: WebEventListenerEntry,
  ): void {
    if (entry.removed) return;
    entry.removed = true;
    entry.unsubscribe?.();
    if (state.dispatchDepth > 0) state.listeners = state.listeners.slice();
    const index = state.listeners.indexOf(entry);
    if (index >= 0) state.listeners.splice(index, 1);
    if (entry.type === "abort") {
      state.abortListeners -= 1;
      syncTargetPin(state);
    }
    const onRemove = state.onRemoveListener;
    if (onRemove !== undefined)
      onRemove(entry.type, countTargetListeners(state, entry.type));
  }
  function find(
    state: WebEventTargetState,
    type: string,
    callback: RealmObject,
    capture: boolean,
  ): WebEventListenerEntry | undefined {
    for (const entry of state.listeners) {
      if (
        entry !== undefined &&
        !entry.nodeStyle &&
        entry.type === type &&
        entry.callback === callback &&
        entry.capture === capture
      )
        return entry;
    }
    return undefined;
  }
  let defaultTargetMaxListeners = 10;
  let targetMaxListenersWarn: RealmObject | undefined = undefined;
  function add(
    state: WebEventTargetState,
    type: string,
    callback: RealmObject,
    capture: boolean,
    once: boolean,
    passive: boolean,
    cancellationOwner: RealmObject | undefined,
    cancellation: SignalState | undefined,
    resistStop: boolean = false,
  ): WebEventListenerEntry | undefined {
    if (
      cancellation?.aborted === true ||
      find(state, type, callback, capture) !== undefined
    )
      return undefined;
    const entry: WebEventListenerEntry = {
      type,
      callback,
      callable: isCallableObject<ScriptPropertyKey, unknown>(callback),
      capture,
      once,
      passive,
      resistStop,
      nodeStyle: false,
      typed: undefined,
      removed: false,
      unsubscribe: undefined,
    };
    if (state.dispatchDepth > 0) state.listeners = state.listeners.slice();
    state.listeners.push(entry);
    if (type === "abort") {
      state.abortListeners += 1;
      syncTargetPin(state);
    }
    if (cancellationOwner !== undefined && cancellation !== undefined) {
      const owner = cancellationOwner;
      const signalState = cancellation;
      const existingAlgorithms = signalState.algorithms;
      const algorithms =
        existingAlgorithms !== undefined
          ? existingAlgorithms
          : (signalState.algorithms = new Set<() => void>());
      const remove = (): void => drop(state, entry);
      algorithms.add(remove);
      syncSignalPin(owner, signalState);
      entry.unsubscribe = (): void => {
        algorithms.delete(remove);
        syncSignalPin(owner, signalState);
      };
    }
    const onNew = state.onNewListener;
    if (onNew !== undefined) onNew(type, countTargetListeners(state, type));
    if (targetMaxListenersWarn !== undefined) {
      const limit =
        state.maxListeners >= 0
          ? state.maxListeners
          : defaultTargetMaxListeners;
      if (limit > 0 && state.listeners.length > limit) {
        const count = countTargetListeners(state, type);
        if (count > limit) {
          callObjectValueOrThrow(
            targetMaxListenersWarn,
            undefined,
            [state.owner, type, count, limit],
            global,
            realm,
          );
        }
      }
    }
    return entry;
  }
  function captureOption(value: unknown): boolean {
    return typeof value === "boolean" ? value : truth(member(value, "capture"));
  }
  function reportListenerError(error: unknown): void {
    enqueueScriptJob(
      realm.agent,
      (): void => {
        throw error;
      },
      realm.executionContext,
    );
  }
  function dispatch(receiver: RealmObject, value: unknown): boolean {
    const state = event(value);
    const destination = target(receiver);
    if (state.dispatching)
      throw codedError(
        "error",
        "ERR_EVENT_RECURSION",
        'The event "' + state.type + '" is already being dispatched',
      );
    state.target = receiver;
    const listeners = destination.listeners;
    const count = listeners.length;
    if (count === 0) return !state.canceled;
    state.currentTarget = receiver;
    state.dispatching = true;
    destination.dispatchDepth++;
    const eventType = state.type;
    try {
      for (let i = 0; i < count; i++) {
        const entry = listeners[i];
        if (
          entry === undefined ||
          (state.immediate && !entry.resistStop) ||
          entry.removed ||
          entry.type !== eventType
        )
          continue;
        if (entry.once) drop(destination, entry);
        state.passive = entry.passive;
        try {
          if (entry.callable)
            callRegisterObjectValue(
              realm,
              1,
              entry.callback,
              receiver,
              value,
              undefined,
            );
          else {
            const callback = property(entry.callback, "handleEvent");
            if (callback !== undefined)
              callRegisterObjectValue(
                realm,
                1,
                callback,
                entry.callback,
                value,
                undefined,
              );
          }
        } catch (error) {
          reportListenerError(error);
        }
        state.passive = false;
      }
    } finally {
      destination.dispatchDepth--;
      state.dispatching = false;
      state.currentTarget = null;
      state.stopped = false;
      state.immediate = false;
      state.passive = false;
    }
    return !state.canceled;
  }
  const targetConstructor = constructor(
    "EventTarget",
    0,
    targetPrototype,
    (object, _args): void => {
      eventSlots(object).target = {
        owner: object,
        listeners: [],
        dispatchDepth: 0,
        abortListeners: 0,
        maxListeners: -1,
        onNewListener: undefined,
        onRemoveListener: undefined,
      };
    },
  );
  realm.constructors.set("event-target", targetConstructor);
  realm.prototypes.set("event-target", targetPrototype);
  function addEventListenerImpl(
    r: unknown,
    hasTwoArgs: boolean,
    arg0: unknown,
    arg1: unknown,
    arg2: unknown,
  ): unknown {
    const state = target(r);
    if (!hasTwoArgs) return typeError();
    const type = text(arg0);
    const callback =
      arg1 === null || arg1 === undefined ? undefined : objectOf(arg1);
    const hasOptions = arg2 !== undefined && arg2 !== null;
    let capture = false;
    let once = false;
    let passive = false;
    let cancellationOwner: RealmObject | undefined = undefined;
    let cancellation: SignalState | undefined = undefined;
    if (hasOptions) {
      if (typeof arg2 === "boolean") {
        capture = arg2;
      } else {
        capture = truth(member(arg2, "capture"));
        once = truth(member(arg2, "once"));
        passive = truth(member(arg2, "passive"));
        const cancel = member(arg2, "signal");
        cancellationOwner = cancel === undefined ? undefined : objectOf(cancel);
        cancellation =
          cancellationOwner === undefined
            ? undefined
            : signal(cancellationOwner);
      }
    }
    if (callback !== undefined)
      add(
        state,
        type,
        callback,
        capture,
        once,
        passive,
        cancellationOwner,
        cancellation,
      );
    return undefined;
  }
  builtinProperty(
    targetPrototype,
    "addEventListener",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "addEventListener",
      2,
      (r, a): unknown =>
        addEventListenerImpl(r, a.length >= 2, a[0], a[1], a[2]),
      (_callee, r, _newTarget, count, first, second): unknown =>
        addEventListenerImpl(r, count >= 2, first, second, undefined),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  function removeEventListenerImpl(
    r: unknown,
    hasTwoArgs: boolean,
    arg0: unknown,
    arg1: unknown,
    arg2: unknown,
  ): unknown {
    const state = target(r);
    if (!hasTwoArgs) return typeError();
    const type = text(arg0);
    const callback =
      arg1 === null || arg1 === undefined ? undefined : objectOf(arg1);
    const capture =
      arg2 === undefined || arg2 === null ? false : captureOption(arg2);
    if (callback !== undefined) {
      const entry = find(state, type, callback, capture);
      if (entry !== undefined) drop(state, entry);
    }
    return undefined;
  }
  builtinProperty(
    targetPrototype,
    "removeEventListener",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "removeEventListener",
      2,
      (r, a): unknown =>
        removeEventListenerImpl(r, a.length >= 2, a[0], a[1], a[2]),
      (_callee, r, _newTarget, count, first, second): unknown =>
        removeEventListenerImpl(r, count >= 2, first, second, undefined),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(
    targetPrototype,
    "dispatchEvent",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "dispatchEvent",
      1,
      (r, a): unknown => dispatch(objectOf(r), a[0]),
      (_callee, r, _newTarget, _count, first, _second): unknown =>
        dispatch(objectOf(r), first),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  const listSymbol = registeredSymbol(
    realm.symbolRegistry,
    "tint.web.eventTargetListeners",
  );
  method(
    targetPrototype,
    listSymbol,
    "getEventListeners",
    1,
    (r, a): unknown => {
      const type = text(a[0]);
      const callbacks: unknown[] = [];
      for (const entry of target(r).listeners)
        if (entry !== undefined && entry.type === type)
          callbacks.push(entry.callback);
      return createArrayFromList(
        callbacks,
        0,
        realm.arrayPrototype,
        realm,
        hooks,
      );
    },
  );

  const configureMaxListenersSymbol = registeredSymbol(
    realm.symbolRegistry,
    "tint.web.eventTargetConfigureMaxListeners",
  );
  method(
    targetPrototype,
    configureMaxListenersSymbol,
    "configureEventTargetMaxListeners",
    2,
    (_r, a): unknown => {
      const rawLimit = a[0];
      if (typeof rawLimit === "number") defaultTargetMaxListeners = rawLimit;
      const rawWarn = a[1];
      const warnObj =
        rawWarn === undefined || rawWarn === null
          ? undefined
          : objectOf(rawWarn);
      if (
        warnObj !== undefined &&
        isCallableObject<ScriptPropertyKey, unknown>(warnObj)
      )
        targetMaxListenersWarn = warnObj;
      return undefined;
    },
  );
  const setMaxListenersSymbol = registeredSymbol(
    realm.symbolRegistry,
    "tint.web.eventTargetSetMaxListeners",
  );
  method(
    targetPrototype,
    setMaxListenersSymbol,
    "setEventTargetMaxListeners",
    1,
    (r, a): unknown => {
      const rawLimit = a[0];
      if (typeof rawLimit === "number") target(r).maxListeners = rawLimit;
      return undefined;
    },
  );

  function newSignal(composite: boolean): RealmObject {
    const object = createObject<ScriptPropertyKey, unknown>(signalPrototype);
    const slots = eventSlots(object);
    slots.target = {
      owner: object,
      listeners: [],
      dispatchDepth: 0,
      abortListeners: 0,
      maxListeners: -1,
      onNewListener: undefined,
      onRemoveListener: undefined,
    };
    slots.signal = {
      aborted: false,
      reason: undefined,
      composite,
      isPinned: false,
      algorithms: undefined,
      weakDependents: undefined,
      strongDependents: undefined,
      pinned: undefined,
      weakSources: undefined,
      strongSources: undefined,
      onabort: undefined,
    };
    return object;
  }
  function markAborted(state: SignalState, reason: unknown): void {
    state.aborted = true;
    state.reason = reason;
  }
  function removeDependent(
    sourceState: SignalState,
    dependent: RealmObject,
  ): void {
    const weakDependents = sourceState.weakDependents;
    if (weakDependents !== undefined) {
      const cell = findWeakCell(weakDependents, dependent, realm);
      if (cell !== undefined)
        deleteWeakCell(weakDependents, dependent, cell, realm);
    }
    const strongDependents = sourceState.strongDependents;
    if (strongDependents !== undefined) strongDependents.delete(dependent);
    const pinned = sourceState.pinned;
    if (pinned !== undefined) pinned.delete(dependent);
  }
  function unlinkFromSources(object: RealmObject, state: SignalState): void {
    const storage = realm.agent.weakStorage;
    const weakSources = state.weakSources;
    if (storage !== undefined && weakSources !== undefined) {
      for (const cell of weakSources) {
        const source = liveSignalObject(storage.key(cell));
        storage.clear(cell);
        if (source !== undefined) removeDependent(signal(source), object);
      }
      weakSources.length = 0;
    }
    const strongSources = state.strongSources;
    if (strongSources !== undefined) {
      for (const source of strongSources)
        if (source !== undefined) removeDependent(signal(source), object);
      strongSources.length = 0;
    }
    state.isPinned = false;
  }
  function collectLiveDependents(
    state: SignalState,
    value: unknown,
  ): RealmObject[] | undefined {
    const weakDependents = state.weakDependents;
    const strongDependents = state.strongDependents;
    const pinned = state.pinned;
    if (weakDependents === undefined && strongDependents === undefined) {
      if (pinned !== undefined) {
        pinned.clear();
        state.pinned = undefined;
      }
      return undefined;
    }
    const pending: RealmObject[] = [];
    if (weakDependents !== undefined) {
      const identities = weakDependents.identities;
      const objects = weakDependents.objects;
      const storage = weakDependents.storage;
      for (let i = 0; i < identities.length; i++) {
        const identity = identities[i];
        if (identity === undefined) continue;
        const cell = objects.get(identity);
        if (cell === undefined) continue;
        const dependent = liveSignalObject(storage.key(cell));
        storage.clear(cell);
        objects.delete(identity);
        if (dependent === undefined) continue;
        const linked = signal(dependent);
        if (!linked.aborted) {
          markAborted(linked, value);
          pending.push(dependent);
        }
      }
      weakDependents.identities = [];
      weakDependents.purgeAt = 64;
      state.weakDependents = undefined;
    }
    if (strongDependents !== undefined) {
      for (const dependent of strongDependents) {
        if (dependent === undefined) continue;
        const linked = signal(dependent);
        if (!linked.aborted) {
          markAborted(linked, value);
          pending.push(dependent);
        }
      }
      strongDependents.clear();
      state.strongDependents = undefined;
    }
    if (pinned !== undefined) {
      pinned.clear();
      state.pinned = undefined;
    }
    return pending;
  }
  function runAbortSteps(object: RealmObject, state: SignalState): void {
    const algorithms = state.algorithms;
    if (algorithms !== undefined) {
      for (const algorithm of algorithms) algorithm();
      algorithms.clear();
    }
    if (state.weakSources !== undefined || state.strongSources !== undefined)
      unlinkFromSources(object, state);
    else state.isPinned = false;
    if (target(object).listeners.length === 0) return;
    const abortEvent = createEventInstance(eventPrototype);
    eventSlots(abortEvent).event = eventRecord("abort", undefined, false, true);
    dispatch(object, abortEvent);
  }
  function abort(
    object: RealmObject,
    reason: unknown,
    dispatchEvent: boolean,
  ): void {
    const state = signal(object);
    if (state.aborted) return;
    const value =
      reason === undefined
        ? domException("This operation was aborted", "AbortError")
        : reason;
    markAborted(state, value);
    if (!dispatchEvent) return;
    const pending = collectLiveDependents(state, value);
    runAbortSteps(object, state);
    if (pending !== undefined) {
      for (const dependent of pending)
        if (dependent !== undefined)
          runAbortSteps(dependent, signal(dependent));
    }
  }
  const signalConstructor = constructor(
    "AbortSignal",
    0,
    signalPrototype,
    (_object, _args): void => typeError(),
  );
  const subscribe = registeredSymbol(
    realm.symbolRegistry,
    "tint.web.subscribeAbort",
  );
  method(
    signalPrototype,
    subscribe,
    "subscribeAbort",
    1,
    (receiver, args): unknown => {
      const state = signal(receiver);
      const callback = objectOf(args[0]);
      if (!isCallableObject<ScriptPropertyKey, unknown>(callback))
        return typeError();
      const destination = target(receiver);
      const entry = state.aborted
        ? undefined
        : add(
            destination,
            "abort",
            callback,
            false,
            true,
            false,
            undefined,
            undefined,
            true,
          );
      if (state.aborted)
        enqueueScriptJob(
          realm.agent,
          (): void => {
            callObjectValueOrThrow(callback, undefined, [], global, realm);
          },
          realm.executionContext,
        );
      return builtinFunction(
        realm.functionPrototype,
        "dispose",
        0,
        (_r, _a): unknown => {
          if (entry !== undefined) drop(destination, entry);
          return undefined;
        },
        hooks,
      );
    },
  );
  getter(signalPrototype, "aborted", (r, _a): unknown => signal(r).aborted);
  getter(signalPrototype, "reason", (r, _a): unknown => signal(r).reason);
  getter(
    signalPrototype,
    "onabort",
    (r, _a): unknown => signal(r).onabort ?? null,
    (r, a): unknown => {
      const state = signal(r);
      const destination = target(r);
      const previous = state.onabort;
      if (previous !== undefined) {
        const old = find(destination, "abort", previous, false);
        if (old !== undefined) drop(destination, old);
      }
      const handler = viewObjectValue(a[0], global);
      state.onabort = undefined;
      if (
        handler !== undefined &&
        isCallableObject<ScriptPropertyKey, unknown>(handler)
      ) {
        state.onabort = handler;
        add(
          destination,
          "abort",
          handler,
          false,
          false,
          false,
          undefined,
          undefined,
        );
      }
      return undefined;
    },
  );
  method(
    signalPrototype,
    "throwIfAborted",
    "throwIfAborted",
    0,
    (r, _a): unknown => {
      const state = signal(r);
      if (state.aborted) throw state.reason;
      return undefined;
    },
  );
  method(signalConstructor, "abort", "abort", 0, (_r, a): unknown => {
    const object = newSignal(false);
    abort(object, a[0], false);
    return object;
  });
  method(signalConstructor, "timeout", "timeout", 1, (_r, a): unknown => {
    const delay = a[0];
    if (typeof delay !== "number")
      throw codedError(
        "type",
        "ERR_INVALID_ARG_TYPE",
        'The "delay" argument must be of type number.',
      );
    if (!Number.isInteger(delay))
      throw codedError(
        "range",
        "ERR_OUT_OF_RANGE",
        'The value of "delay" is out of range. It must be an integer. Received ' +
          String(delay),
      );
    if (delay < 0 || delay > 4294967295)
      throw codedError(
        "range",
        "ERR_OUT_OF_RANGE",
        'The value of "delay" is out of range. It must be >= 0 && <= 4294967295. Received ' +
          String(delay),
      );
    const schedule = realm.scheduleUnrefTimeout;
    if (schedule === undefined) return rejectUnsupportedExecution(realm);
    const object = newSignal(false);
    schedule(delay, (): void => {
      abort(
        object,
        domException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        ),
        true,
      );
    });
    return object;
  });
  method(signalConstructor, "any", "any", 1, (_r, a): unknown => {
    const iterator = getScriptIterator(a[0], realm, hooks);
    const inputs: RealmObject[] = [];
    try {
      while (true) {
        const step = stepScriptIterator(iterator);
        if (step.done) break;
        const input = objectOf(step.value);
        signal(input);
        inputs.push(input);
      }
    } catch (error) {
      closeScriptIterator(iterator, true);
      throw error;
    }
    const object = newSignal(true);
    const state = signal(object);
    for (const input of inputs) {
      if (input === undefined) continue;
      const source = signal(input);
      if (source.aborted) {
        markAborted(state, source.reason);
        return object;
      }
    }
    const storage = realm.agent.weakStorage;
    function link(source: RealmObject): void {
      const data = signal(source);
      if (storage !== undefined) {
        let dependents = data.weakDependents;
        if (dependents === undefined) {
          dependents = createWeakCollectionData("set", storage);
          data.weakDependents = dependents;
        }
        if (findWeakCell(dependents, object, realm) !== undefined) return;
        addWeakCell(
          dependents,
          object,
          storage.create(object, undefined, false),
          realm,
        );
        let weakSources = state.weakSources;
        if (weakSources === undefined) {
          weakSources = [];
          state.weakSources = weakSources;
        }
        weakSources.push(storage.create(source, undefined, false));
      } else {
        let dependents = data.strongDependents;
        if (dependents === undefined) {
          dependents = new Set<RealmObject>();
          data.strongDependents = dependents;
        }
        if (dependents.has(object)) return;
        dependents.add(object);
        let strongSources = state.strongSources;
        if (strongSources === undefined) {
          strongSources = [];
          state.strongSources = strongSources;
        }
        strongSources.push(source);
      }
    }
    for (const input of inputs) {
      if (input === undefined) continue;
      const source = signal(input);
      if (source.composite) {
        const weakSources = source.weakSources;
        if (storage !== undefined && weakSources !== undefined) {
          for (const cell of weakSources) {
            const underlying = liveSignalObject(storage.key(cell));
            if (underlying !== undefined) link(underlying);
          }
        }
        const strongSources = source.strongSources;
        if (strongSources !== undefined) {
          for (const underlying of strongSources)
            if (underlying !== undefined) link(underlying);
        }
      } else {
        link(input);
      }
    }
    return object;
  });

  const controllerPrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  constructor(
    "AbortController",
    0,
    controllerPrototype,
    (object, _args): void => {
      eventSlots(object).controllerSignal = newSignal(false);
    },
  );
  function controlled(receiver: unknown): RealmObject {
    const object = exoticSlots(objectOf(receiver)).internalWebEvents
      ?.controllerSignal;
    if (object === undefined) return typeError();
    return object;
  }
  getter(controllerPrototype, "signal", (r, _a): unknown => controlled(r));
  builtinProperty(
    controllerPrototype,
    "abort",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "abort",
      0,
      (r, a): unknown => {
        abort(controlled(r), a[0], true);
        return undefined;
      },
      (_callee, r, _newTarget, count, first, _second): unknown => {
        abort(controlled(r), count >= 1 ? first : undefined, true);
        return undefined;
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
}
