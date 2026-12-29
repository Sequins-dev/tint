import { latin1Text } from "@tint/foundation/text/latin1";
import {
  allocGeneralRefs,
  arrayElementCount,
  firstCapacity,
  noNumbers,
  readArrayElement,
  writeGeneralSlot,
  type ArrayElements,
} from "./array-elements.ts";
import { createArrayFromList } from "./array-like.ts";
import { isCallableObject } from "./call.ts";
import { createRuntimeError, type ErrorRealm } from "./errors.ts";
import { stringValueOrThrow } from "./fused-results.ts";
import {
  builtinFunctionMetadata,
  builtinProperty,
  builtinRegisterFunction,
} from "./intrinsics.ts";
import {
  closeScriptIterator,
  getScriptIterator,
  stepScriptIterator,
} from "./iteration.ts";
import { createIteratorResult } from "./iterator-intrinsics.ts";
import {
  allocOrdinaryObject0,
  createConstructorObject,
  createObject,
  objectPrototype,
  ensureExoticSlots,
  exoticSlots,
  getOwnProperty,
  getProperty,
  objectFlagsPackedArray0,
  ownKeys,
  type ObjectHooks,
  type OrdinaryObject,
} from "./operations.ts";
import {
  registeredSymbol,
  scriptPropertyKeyOrder,
  wellKnownSymbol,
  type ScriptPropertyKey,
} from "./symbols.ts";
import { callWideRegisterObjectValue, viewObjectValue } from "./values.ts";

type RealmObject = OrdinaryObject<ScriptPropertyKey, unknown>;

export type WebHeadersGuard =
  "none" | "request" | "request-no-cors" | "immutable";

export interface WebHeadersState {
  readonly keys: string[];
  readonly values: string[];
  setCookies: string[] | undefined;
  guard: WebHeadersGuard;
  version: number;
  sorted: boolean;
}

export interface WebHeadersIteratorState {
  readonly headers: WebHeadersState;
  readonly mode: number; // 0 = entries, 1 = keys, 2 = values
  index: number;
  cachedVersion: number;
  cachedKeys: string[] | undefined;
  cachedValues: string[] | undefined;
}

const tokenChars =
  "!#$%&'*+-.^_`|~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const tokenTable = new Uint8Array(128);
for (let i = 0; i < tokenChars.length; i++) {
  tokenTable[tokenChars.charCodeAt(i)] = 1;
}

function isTokenString(raw: string): boolean {
  const len = raw.length;
  if (len === 0) return false;
  for (let i = 0; i < len; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 128 || tokenTable[code] !== 1) return false;
  }
  return true;
}

function isForbiddenRequestHeader(key: string, value: string): boolean {
  if (key === "available-dictionary" || key === "dictionary-id") return true;
  if (
    key === "x-http-method" ||
    key === "x-http-method-override" ||
    key === "x-method-override"
  ) {
    const parts = value.split(",");
    for (let i = 0; i < parts.length; i++) {
      const part = (parts[i] ?? "").trim().toUpperCase();
      if (part === "CONNECT" || part === "TRACE" || part === "TRACK")
        return true;
    }
  }
  return false;
}

function hasCorsUnsafeRequestHeaderByte(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (
      (c < 0x20 && c !== 0x09) ||
      c === 0x22 ||
      c === 0x28 ||
      c === 0x29 ||
      c === 0x3a ||
      c === 0x3c ||
      c === 0x3e ||
      c === 0x3f ||
      c === 0x40 ||
      c === 0x5b ||
      c === 0x5c ||
      c === 0x5d ||
      c === 0x7b ||
      c === 0x7d ||
      c === 0x7f
    ) {
      return true;
    }
  }
  return false;
}

function isHttpWhitespace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13;
}

function parseMimeEssence(input: string): string | undefined {
  let start = 0;
  let end = input.length;
  while (start < end && isHttpWhitespace(input.charCodeAt(start))) start++;
  while (end > start && isHttpWhitespace(input.charCodeAt(end - 1))) end--;
  let semi = -1;
  for (let i = start; i < end; i++) {
    if (input.charCodeAt(i) === 59) {
      semi = i;
      break;
    }
  }
  let essenceEnd = semi < 0 ? end : semi;
  while (
    essenceEnd > start &&
    isHttpWhitespace(input.charCodeAt(essenceEnd - 1))
  )
    essenceEnd--;
  let slash = -1;
  for (let i = start; i < essenceEnd; i++) {
    if (input.charCodeAt(i) === 47) {
      slash = i;
      break;
    }
  }
  if (slash <= start || slash === essenceEnd - 1) return undefined;
  const mainType = input.slice(start, slash);
  const subType = input.slice(slash + 1, essenceEnd);
  if (!isTokenString(mainType) || !isTokenString(subType)) return undefined;
  return mainType.toLowerCase() + "/" + subType.toLowerCase();
}

function isNoCorsSafelistedRequestHeader(key: string, value: string): boolean {
  if (value.length > 128) return false;
  if (key === "accept") {
    return !hasCorsUnsafeRequestHeaderByte(value);
  }
  if (key === "accept-language" || key === "content-language") {
    for (let i = 0; i < value.length; i++) {
      const c = value.charCodeAt(i);
      const ok =
        (c >= 0x30 && c <= 0x39) ||
        (c >= 0x41 && c <= 0x5a) ||
        (c >= 0x61 && c <= 0x7a) ||
        c === 0x20 ||
        c === 0x2a ||
        c === 0x2c ||
        c === 0x2d ||
        c === 0x2e ||
        c === 0x3b ||
        c === 0x3d;
      if (!ok) return false;
    }
    return true;
  }
  if (key === "content-type") {
    if (hasCorsUnsafeRequestHeaderByte(value)) return false;
    const essence = parseMimeEssence(value);
    if (essence === undefined) return false;
    return (
      essence === "application/x-www-form-urlencoded" ||
      essence === "multipart/form-data" ||
      essence === "text/plain"
    );
  }
  return false;
}

function findHeaderIndex(keys: readonly string[], key: string): number {
  for (let i = 0; i < keys.length; i++) {
    if (keys[i] === key) return i;
  }
  return -1;
}

function appendHeaderEntry(
  state: WebHeadersState,
  key: string,
  field: string,
): void {
  const keys = state.keys;
  if (key === "set-cookie") {
    const cookies = state.setCookies;
    if (cookies === undefined) {
      state.setCookies = [field];
      keys.push(key);
      state.values.push("");
      if (keys.length > 1) state.sorted = false;
    } else {
      cookies.push(field);
    }
    return;
  }
  const idx = findHeaderIndex(keys, key);
  if (idx < 0) {
    keys.push(key);
    state.values.push(field);
    if (keys.length > 1) state.sorted = false;
  } else {
    state.values[idx] = (state.values[idx] ?? "") + ", " + field;
  }
}

function sortHeadersState(state: WebHeadersState): void {
  if (state.sorted) return;
  const keys = state.keys;
  const values = state.values;
  const len = keys.length;
  for (let i = 1; i < len; i++) {
    const k = keys[i] ?? "";
    const v = values[i] ?? "";
    let j = i - 1;
    while (j >= 0 && (keys[j] ?? "") > k) {
      keys[j + 1] = keys[j] ?? "";
      values[j + 1] = values[j] ?? "";
      j--;
    }
    keys[j + 1] = k;
    values[j + 1] = v;
  }
  state.sorted = true;
}

function buildFlattenedPairs(state: WebHeadersState): {
  readonly keys: string[];
  readonly values: string[];
} {
  sortHeadersState(state);
  const srcKeys = state.keys;
  const srcValues = state.values;
  const outKeys: string[] = [];
  const outValues: string[] = [];
  for (let i = 0; i < srcKeys.length; i++) {
    const key = srcKeys[i];
    if (key === undefined) continue;
    if (key === "set-cookie") {
      const cookies = state.setCookies;
      if (cookies !== undefined) {
        for (let j = 0; j < cookies.length; j++) {
          const field = cookies[j];
          if (field !== undefined) {
            outKeys.push(key);
            outValues.push(field);
          }
        }
      }
    } else {
      outKeys.push(key);
      outValues.push(srcValues[i] ?? "");
    }
  }
  return { keys: outKeys, values: outValues };
}

export function installWebHeadersIntrinsics(
  global: RealmObject,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  const lowerScratch = new Uint8Array(256);

  function typeError(message?: string): never {
    throw createRuntimeError(realm, "type", message);
  }
  function requireArgs(
    methodName: string,
    actual: number,
    required: number,
  ): void {
    if (actual < required) {
      const noun = required === 1 ? "argument" : "arguments";
      const found = actual === 0 ? "0" : "only " + String(actual);
      typeError(
        methodName +
          ": " +
          String(required) +
          " " +
          noun +
          " required, but " +
          found +
          " found.",
      );
    }
  }
  function objectOf(value: unknown): RealmObject {
    const result = viewObjectValue(value, global);
    if (result === undefined) return typeError("Illegal invocation");
    return result;
  }
  function headersState(value: unknown): WebHeadersState {
    const state = exoticSlots(objectOf(value)).internalHeaders;
    if (state === undefined) return typeError("Illegal invocation");
    return state;
  }
  function throwByteStringError(index: number, code: number): never {
    return typeError(
      "Cannot convert argument to a ByteString because the character at index " +
        String(index) +
        " has a value of " +
        String(code) +
        " which is greater than 255.",
    );
  }
  function toByteString(input: unknown): string {
    const value =
      typeof input === "string"
        ? input
        : stringValueOrThrow(input, hooks, realm);
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code > 255) throwByteStringError(i, code);
    }
    return value;
  }
  function nameOf(input: unknown): string {
    const raw =
      typeof input === "string"
        ? input
        : stringValueOrThrow(input, hooks, realm);
    const len = raw.length;
    if (len === 0) return typeError("Invalid header name");
    let hasUpper = false;
    for (let i = 0; i < len; i++) {
      const code = raw.charCodeAt(i);
      if (code > 255) throwByteStringError(i, code);
      if (code >= 128 || tokenTable[code] !== 1)
        return typeError("Invalid header name");
      if (code >= 65 && code <= 90) hasUpper = true;
    }
    if (!hasUpper) return raw;
    const out = len <= 256 ? lowerScratch : new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      const code = raw.charCodeAt(i);
      out[i] = code >= 65 && code <= 90 ? code + 32 : code;
    }
    return latin1Text(out, 0, len);
  }
  function valueOf(input: unknown): string {
    const raw =
      typeof input === "string"
        ? input
        : stringValueOrThrow(input, hooks, realm);
    const len = raw.length;
    if (len === 0) return raw;
    let start = 0;
    while (start < len && isHttpWhitespace(raw.charCodeAt(start))) start++;
    let end = len;
    while (end > start && isHttpWhitespace(raw.charCodeAt(end - 1))) end--;
    for (let i = start; i < end; i++) {
      const code = raw.charCodeAt(i);
      if (code > 255) throwByteStringError(i, code);
      if (code === 0 || code === 10 || code === 13)
        return typeError("Invalid header value");
    }
    return start === 0 && end === len ? raw : raw.slice(start, end);
  }

  function createPairArray(key: string, value: string): RealmObject {
    const capacity = firstCapacity >= 2 ? firstCapacity : 2;
    const generalTags = new Uint8Array(capacity);
    const generalRefs = allocGeneralRefs(capacity);
    writeGeneralSlot(generalTags, generalRefs, noNumbers, 0, key);
    writeGeneralSlot(generalTags, generalRefs, noNumbers, 1, value);
    const elements: ArrayElements<ScriptPropertyKey, unknown> = {
      keys: realm.arrayHooks,
      undefinedValue: undefined,
      numberCount: 0,
      numbers: noNumbers,
      generalCount: 2,
      generalTags,
      generalRefs,
      length: 2,
      lengthWritable: true,
      queueHead: 0,
      queueCount: 0,
      queueMode: 0,
    };
    return allocOrdinaryObject0(
      realm.arrayChildShape,
      objectFlagsPackedArray0,
      elements,
      realm.arrayRareSlots,
    );
  }

  function appendWithGuard(
    state: WebHeadersState,
    key: string,
    field: string,
  ): void {
    const guard = state.guard;
    if (guard === "immutable") typeError("immutable");
    if (guard !== "none") {
      if (guard === "request" && isForbiddenRequestHeader(key, field)) return;
      if (guard === "request-no-cors") {
        let combined = field;
        if (key === "set-cookie") {
          const existing = state.setCookies;
          if (existing !== undefined && existing.length > 0)
            combined = existing.join(", ") + ", " + field;
        } else {
          const idx = findHeaderIndex(state.keys, key);
          if (idx >= 0) combined = (state.values[idx] ?? "") + ", " + field;
        }
        if (!isNoCorsSafelistedRequestHeader(key, combined)) return;
      }
    }
    appendHeaderEntry(state, key, field);
    state.version++;
  }

  function setWithGuard(
    state: WebHeadersState,
    key: string,
    field: string,
  ): void {
    const guard = state.guard;
    if (guard === "immutable") typeError("immutable");
    if (guard !== "none") {
      if (guard === "request" && isForbiddenRequestHeader(key, field)) return;
      if (
        guard === "request-no-cors" &&
        !isNoCorsSafelistedRequestHeader(key, field)
      )
        return;
    }
    const idx = findHeaderIndex(state.keys, key);
    if (key === "set-cookie") {
      state.setCookies = [field];
      if (idx < 0) {
        state.keys.push(key);
        state.values.push("");
        if (state.keys.length > 1) state.sorted = false;
      }
    } else if (idx < 0) {
      state.keys.push(key);
      state.values.push(field);
      if (state.keys.length > 1) state.sorted = false;
    } else {
      state.values[idx] = field;
    }
    state.version++;
  }

  function deleteWithGuard(state: WebHeadersState, key: string): void {
    const guard = state.guard;
    if (guard === "immutable") typeError("immutable");
    if (guard === "request-no-cors") {
      if (
        key !== "accept" &&
        key !== "accept-language" &&
        key !== "content-language" &&
        key !== "content-type"
      ) {
        return;
      }
    }
    const idx = findHeaderIndex(state.keys, key);
    if (idx >= 0) {
      state.keys.splice(idx, 1);
      state.values.splice(idx, 1);
      if (key === "set-cookie") state.setCookies = undefined;
      state.version++;
    }
  }

  function getHeader(state: WebHeadersState, key: string): string | null {
    if (key === "set-cookie") {
      const cookies = state.setCookies;
      if (cookies === undefined || cookies.length === 0) return null;
      return cookies.length === 1 ? (cookies[0] ?? "") : cookies.join(", ");
    }
    const idx = findHeaderIndex(state.keys, key);
    return idx < 0 ? null : (state.values[idx] ?? "");
  }

  const iteratorKey = wellKnownSymbol(realm.symbolRegistry, "iterator");
  const stringTagKey = wellKnownSymbol(realm.symbolRegistry, "toStringTag");

  const headersPrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  const iteratorPrototype = createObject<ScriptPropertyKey, unknown>(
    realm.iteratorPrototype,
  );
  builtinProperty(
    headersPrototype,
    stringTagKey,
    "Headers",
    false,
    true,
    hooks,
  );
  builtinProperty(
    iteratorPrototype,
    stringTagKey,
    "Headers Iterator",
    false,
    true,
    hooks,
  );

  function createIterator(receiver: unknown, mode: number): RealmObject {
    const headers = headersState(receiver);
    const iter = createObject<ScriptPropertyKey, unknown>(iteratorPrototype);
    ensureExoticSlots(iter).internalHeadersIterator = {
      headers,
      mode,
      index: 0,
      cachedVersion: -1,
      cachedKeys: undefined,
      cachedValues: undefined,
    };
    return iter;
  }

  function nextStep(receiver: unknown): RealmObject {
    const iter = exoticSlots(objectOf(receiver)).internalHeadersIterator;
    if (iter === undefined) return typeError("Illegal invocation");
    const state = iter.headers;
    if (state.setCookies === undefined) {
      if (!state.sorted) sortHeadersState(state);
      const idx = iter.index;
      if (idx >= state.keys.length) {
        return createIteratorResult(undefined, true, realm, hooks);
      }
      iter.index = idx + 1;
      const k = state.keys[idx] ?? "";
      const v = state.values[idx] ?? "";
      const out: unknown =
        iter.mode === 0 ? createPairArray(k, v) : iter.mode === 1 ? k : v;
      return createIteratorResult(out, false, realm, hooks);
    }
    const currentVersion = state.version;
    let keys = iter.cachedKeys;
    let values = iter.cachedValues;
    if (
      keys === undefined ||
      values === undefined ||
      currentVersion !== iter.cachedVersion
    ) {
      iter.cachedVersion = currentVersion;
      const built = buildFlattenedPairs(state);
      keys = built.keys;
      values = built.values;
      iter.cachedKeys = keys;
      iter.cachedValues = values;
    }
    const idx = iter.index;
    if (idx >= keys.length) {
      return createIteratorResult(undefined, true, realm, hooks);
    }
    iter.index = idx + 1;
    const k = keys[idx] ?? "";
    const v = values[idx] ?? "";
    const out: unknown =
      iter.mode === 0 ? createPairArray(k, v) : iter.mode === 1 ? k : v;
    return createIteratorResult(out, false, realm, hooks);
  }

  builtinProperty(
    iteratorPrototype,
    "next",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "next",
      0,
      (r, _a): unknown => nextStep(r),
      (_callee, r): unknown => nextStep(r),
      hooks,
    ),
    true,
    true,
    hooks,
  );

  function readPairAndAppend(state: WebHeadersState, pair: unknown): void {
    const pairObj = viewObjectValue(pair, global);
    if (pairObj === undefined) typeError("Expected a header name and value");
    const pairElements = pairObj.internalArrayElements;
    if (
      pairElements !== undefined &&
      objectPrototype<ScriptPropertyKey, unknown>(pairObj) ===
        realm.arrayPrototype &&
      pairElements.length ===
        arrayElementCount<ScriptPropertyKey, unknown>(pairElements)
    ) {
      if (pairElements.length !== 2)
        typeError("Expected a header name and value");
      const k = readArrayElement<ScriptPropertyKey, unknown>(pairElements, 0);
      const v = readArrayElement<ScriptPropertyKey, unknown>(pairElements, 1);
      appendHeaderEntry(state, nameOf(k), valueOf(v));
      return;
    }
    const pairIter = getScriptIterator(pair, realm, hooks);
    const items: unknown[] = [];
    try {
      for (;;) {
        const step = stepScriptIterator(pairIter);
        if (step.done) break;
        items.push(step.value);
      }
    } catch (error) {
      closeScriptIterator(pairIter, true);
      throw error;
    }
    if (items.length !== 2) typeError("Expected a header name and value");
    appendHeaderEntry(state, nameOf(items[0]), valueOf(items[1]));
  }

  const entriesFn = builtinRegisterFunction(
    realm.functionPrototype,
    realm,
    "entries",
    0,
    (r, _a): unknown => createIterator(r, 0),
    (_callee, r): unknown => createIterator(r, 0),
    hooks,
  );

  function initHeaders(state: WebHeadersState, init: unknown): void {
    if (init === undefined) return;
    const initObj = viewObjectValue(init, global);
    if (initObj === undefined) {
      typeError(
        "Headers constructor: Argument 1 cannot be converted to a sequence or record.",
      );
    }
    const existingHeaders = exoticSlots(initObj).internalHeaders;
    if (
      existingHeaders !== undefined &&
      getProperty<ScriptPropertyKey, unknown>(
        initObj,
        iteratorKey,
        init,
        hooks,
      ) === entriesFn
    ) {
      for (let i = 0; i < existingHeaders.keys.length; i++) {
        const key = existingHeaders.keys[i];
        if (key === undefined) continue;
        if (key === "set-cookie") {
          const cookies = existingHeaders.setCookies;
          if (cookies !== undefined) {
            for (let j = 0; j < cookies.length; j++) {
              const field = cookies[j];
              if (field !== undefined) appendHeaderEntry(state, key, field);
            }
          }
        } else {
          appendHeaderEntry(state, key, existingHeaders.values[i] ?? "");
        }
      }
      return;
    }
    const initElements = initObj.internalArrayElements;
    if (
      initElements !== undefined &&
      objectPrototype<ScriptPropertyKey, unknown>(initObj) ===
        realm.arrayPrototype &&
      initElements.length ===
        arrayElementCount<ScriptPropertyKey, unknown>(initElements)
    ) {
      const len = initElements.length;
      for (let i = 0; i < len; i++) {
        readPairAndAppend(
          state,
          readArrayElement<ScriptPropertyKey, unknown>(initElements, i),
        );
      }
      return;
    }
    const iterMethod = getProperty<ScriptPropertyKey, unknown>(
      initObj,
      iteratorKey,
      init,
      hooks,
    );
    if (
      iterMethod !== undefined &&
      iterMethod !== null &&
      isCallableObject<ScriptPropertyKey, unknown>(
        viewObjectValue(iterMethod, global),
      )
    ) {
      const iterator = getScriptIterator(init, realm, hooks);
      try {
        for (;;) {
          const step = stepScriptIterator(iterator);
          if (step.done) break;
          readPairAndAppend(state, step.value);
        }
      } catch (error) {
        closeScriptIterator(iterator, true);
        throw error;
      }
      return;
    }
    const keys = ownKeys<ScriptPropertyKey, unknown>(
      initObj,
      scriptPropertyKeyOrder,
    );
    const pairsKeys: string[] = [];
    const pairsValues: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      const rawKey = keys[i];
      if (rawKey === undefined) continue;
      const desc = getOwnProperty<ScriptPropertyKey, unknown>(initObj, rawKey);
      if (desc === undefined || !desc.enumerable) continue;
      if (typeof rawKey !== "string") {
        typeError("Cannot convert a Symbol value to a string");
      }
      const keyStr = toByteString(rawKey);
      const rawVal = getProperty<ScriptPropertyKey, unknown>(
        initObj,
        rawKey,
        init,
        hooks,
      );
      const valStr = toByteString(rawVal);
      pairsKeys.push(keyStr);
      pairsValues.push(valStr);
    }
    for (let i = 0; i < pairsKeys.length; i++) {
      appendHeaderEntry(
        state,
        nameOf(pairsKeys[i] ?? ""),
        valueOf(pairsValues[i] ?? ""),
      );
    }
  }

  builtinProperty(
    headersPrototype,
    "append",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "append",
      2,
      (r, a): unknown => {
        requireArgs("Headers.append", a.length, 2);
        appendWithGuard(headersState(r), nameOf(a[0]), valueOf(a[1]));
        return undefined;
      },
      (_callee, r, _newTarget, count, first, second): unknown => {
        requireArgs("Headers.append", count, 2);
        appendWithGuard(headersState(r), nameOf(first), valueOf(second));
        return undefined;
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );

  builtinProperty(
    headersPrototype,
    "set",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "set",
      2,
      (r, a): unknown => {
        requireArgs("Headers.set", a.length, 2);
        setWithGuard(headersState(r), nameOf(a[0]), valueOf(a[1]));
        return undefined;
      },
      (_callee, r, _newTarget, count, first, second): unknown => {
        requireArgs("Headers.set", count, 2);
        setWithGuard(headersState(r), nameOf(first), valueOf(second));
        return undefined;
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );

  builtinProperty(
    headersPrototype,
    "delete",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "delete",
      1,
      (r, a): unknown => {
        requireArgs("Headers.delete", a.length, 1);
        deleteWithGuard(headersState(r), nameOf(a[0]));
        return undefined;
      },
      (_callee, r, _newTarget, count, first): unknown => {
        requireArgs("Headers.delete", count, 1);
        deleteWithGuard(headersState(r), nameOf(first));
        return undefined;
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );

  builtinProperty(
    headersPrototype,
    "has",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "has",
      1,
      (r, a): unknown => {
        requireArgs("Headers.has", a.length, 1);
        return findHeaderIndex(headersState(r).keys, nameOf(a[0])) >= 0;
      },
      (_callee, r, _newTarget, count, first): unknown => {
        requireArgs("Headers.has", count, 1);
        return findHeaderIndex(headersState(r).keys, nameOf(first)) >= 0;
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );

  builtinProperty(
    headersPrototype,
    "get",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "get",
      1,
      (r, a): unknown => {
        requireArgs("Headers.get", a.length, 1);
        return getHeader(headersState(r), nameOf(a[0]));
      },
      (_callee, r, _newTarget, count, first): unknown => {
        requireArgs("Headers.get", count, 1);
        return getHeader(headersState(r), nameOf(first));
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );

  function getSetCookieArray(receiver: unknown): RealmObject {
    const cookies = headersState(receiver).setCookies;
    const out: unknown[] = [];
    if (cookies !== undefined) {
      for (let i = 0; i < cookies.length; i++) out.push(cookies[i]);
    }
    return createArrayFromList(out, 0, realm.arrayPrototype, realm, hooks);
  }

  builtinProperty(
    headersPrototype,
    "getSetCookie",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "getSetCookie",
      0,
      (r, _a): unknown => getSetCookieArray(r),
      (_callee, r): unknown => getSetCookieArray(r),
      hooks,
    ),
    true,
    true,
    hooks,
  );

  builtinProperty(headersPrototype, "entries", entriesFn, true, true, hooks);
  builtinProperty(headersPrototype, iteratorKey, entriesFn, true, true, hooks);
  builtinProperty(
    headersPrototype,
    "keys",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "keys",
      0,
      (r, _a): unknown => createIterator(r, 1),
      (_callee, r): unknown => createIterator(r, 1),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(
    headersPrototype,
    "values",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "values",
      0,
      (r, _a): unknown => createIterator(r, 2),
      (_callee, r): unknown => createIterator(r, 2),
      hooks,
    ),
    true,
    true,
    hooks,
  );

  function forEachImpl(
    r: unknown,
    callback: unknown,
    thisArg: unknown,
  ): undefined {
    const state = headersState(r);
    if (state.setCookies === undefined) {
      if (!state.sorted) sortHeadersState(state);
      for (let i = 0; i < state.keys.length; i++) {
        callWideRegisterObjectValue(
          realm,
          3,
          callback,
          thisArg,
          state.values[i] ?? "",
          state.keys[i] ?? "",
          r,
          undefined,
          undefined,
          undefined,
        );
      }
      return undefined;
    }
    const built = buildFlattenedPairs(state);
    for (let i = 0; i < built.keys.length; i++) {
      callWideRegisterObjectValue(
        realm,
        3,
        callback,
        thisArg,
        built.values[i] ?? "",
        built.keys[i] ?? "",
        r,
        undefined,
        undefined,
        undefined,
      );
    }
    return undefined;
  }

  builtinProperty(
    headersPrototype,
    "forEach",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "forEach",
      1,
      (r, a): unknown => {
        requireArgs("Headers.forEach", a.length, 1);
        return forEachImpl(r, a[0], a[1]);
      },
      (_callee, r, _newTarget, count, first, second): unknown => {
        requireArgs("Headers.forEach", count, 1);
        return forEachImpl(r, first, second);
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );

  const headersConstructor = createConstructorObject<
    ScriptPropertyKey,
    unknown
  >(
    realm.functionPrototype,
    (_receiver, _args): unknown =>
      typeError("Class constructor Headers cannot be invoked without 'new'"),
    (args, newTarget): unknown => {
      const targetObj = viewObjectValue(newTarget, global);
      const targetProto =
        targetObj === undefined
          ? undefined
          : viewObjectValue(
              getProperty<ScriptPropertyKey, unknown>(
                targetObj,
                "prototype",
                newTarget,
                hooks,
              ),
              global,
            );
      const object = createObject<ScriptPropertyKey, unknown>(
        targetProto ?? headersPrototype,
      );
      const state: WebHeadersState = {
        keys: [],
        values: [],
        setCookies: undefined,
        guard: "none",
        version: 0,
        sorted: true,
      };
      ensureExoticSlots(object).internalHeaders = state;
      if (args.length > 0 && args[0] !== undefined) {
        initHeaders(state, args[0]);
      }
      return object;
    },
  );
  builtinFunctionMetadata(headersConstructor, "Headers", 0, hooks);
  builtinProperty(
    headersConstructor,
    "prototype",
    headersPrototype,
    false,
    false,
    hooks,
  );
  builtinProperty(
    headersPrototype,
    "constructor",
    headersConstructor,
    true,
    true,
    hooks,
  );

  const setGuardSymbol = registeredSymbol(
    realm.symbolRegistry,
    "tint.web.headersSetGuard",
  );
  builtinProperty(
    headersConstructor,
    setGuardSymbol,
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "setGuard",
      2,
      (_r, a): unknown => {
        const g = a[1];
        if (
          g === "none" ||
          g === "request" ||
          g === "request-no-cors" ||
          g === "immutable"
        ) {
          headersState(a[0]).guard = g;
        }
        return a[0];
      },
      (_callee, _r, _newTarget, _count, first, second): unknown => {
        if (
          second === "none" ||
          second === "request" ||
          second === "request-no-cors" ||
          second === "immutable"
        ) {
          headersState(first).guard = second;
        }
        return first;
      },
      hooks,
    ),
    false,
    false,
    hooks,
  );

  realm.constructors.set("headers", headersConstructor);
  realm.prototypes.set("headers", headersPrototype);
  builtinProperty(global, "Headers", headersConstructor, true, true, hooks);
}
