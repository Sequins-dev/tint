import { Buffer } from "node:buffer";
import { codedError } from "./coded-errors.ts";
import {
  normalizeHeaderNameHost,
  normalizeHeaderValueHost,
} from "./scheduling.ts";
import { ReadableStream } from "./stream-web-core.ts";
import { isReadableStreamDisturbed } from "./stream-web-disturbance.ts";
export { URLPattern } from "./url-pattern.ts";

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
const token = { test: isTokenString };
const cloneExportSymbol = Symbol.for("tint.web.cloneExport");
const cloneBlobSymbol = Symbol.for("tint.web.cloneBlob");
const cloneFileSymbol = Symbol.for("tint.web.cloneFile");

function defineStringTag(
  ctor: { readonly prototype: object },
  tag: string,
): void {
  Object.defineProperty(ctor.prototype, Symbol.toStringTag, {
    value: tag,
    writable: false,
    enumerable: false,
    configurable: true,
  });
}
function requireArgs(
  methodName: string,
  actual: number,
  required: number,
): void {
  if (actual < required) {
    const noun = required === 1 ? "argument" : "arguments";
    const found = actual === 0 ? "0" : "only " + String(actual);
    throw new TypeError(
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
function isIterableObject(value: unknown): value is Iterable<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, Symbol.iterator) === "function"
  );
}
function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, Symbol.asyncIterator) === "function"
  );
}
function toByteString(input: unknown): string {
  const value = String(input);
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code > 255)
      throw new TypeError(
        "Cannot convert argument to a ByteString because the character at index " +
          String(i) +
          " has a value of " +
          String(code) +
          " which is greater than 255.",
      );
  }
  return value;
}
function toUint16(input: unknown): number {
  const num = Number(input);
  if (!Number.isFinite(num) || num === 0) return 0;
  return Math.trunc(num) & 65535;
}
function toLongLong(input: unknown): number {
  const num = Number(input);
  if (!Number.isFinite(num) || num === 0) return 0;
  return Math.trunc(num);
}
function toClampedLongLong(input: unknown): number {
  const num = Number(input);
  if (!Number.isFinite(num) || num === 0) return 0;
  const clamped = Math.min(Math.max(num, -9007199254740991), 9007199254740991);
  const floor = Math.floor(clamped);
  const frac = clamped - floor;
  if (frac < 0.5) return floor;
  if (frac > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}
function throwByteStringError(index: number, code: number): never {
  throw new TypeError(
    "Cannot convert argument to a ByteString because the character at index " +
      String(index) +
      " has a value of " +
      String(code) +
      " which is greater than 255.",
  );
}
function nameOf(input: unknown): string {
  const raw = typeof input === "string" ? input : String(input);
  const fast = normalizeHeaderNameHost(raw);
  if (fast.length !== 0) return fast;
  const len = raw.length;
  if (len === 0) throw new TypeError("Invalid header name");
  for (let i = 0; i < len; i++) {
    const code = raw.charCodeAt(i);
    if (code > 255) throwByteStringError(i, code);
    if (code >= 128 || tokenTable[code] !== 1) {
      throw new TypeError("Invalid header name");
    }
  }
  throw new TypeError("Invalid header name");
}
function valueOf(input: unknown): string {
  const raw = typeof input === "string" ? input : String(input);
  const fast = normalizeHeaderValueHost(raw);
  if (fast !== undefined) return fast;
  const len = raw.length;
  let start = 0;
  while (start < len) {
    const c = raw.charCodeAt(start);
    if (c === 32 || c === 9 || c === 10 || c === 13) start++;
    else break;
  }
  let end = len;
  while (end > start) {
    const c = raw.charCodeAt(end - 1);
    if (c === 32 || c === 9 || c === 10 || c === 13) end--;
    else break;
  }
  for (let i = start; i < end; i++) {
    const code = raw.charCodeAt(i);
    if (code > 255) throwByteStringError(i, code);
    if (code === 0 || code === 10 || code === 13)
      throw new TypeError("Invalid header value");
  }
  throw new TypeError("Invalid header value");
}
function statusTextOf(input: unknown): string {
  const value = String(input);
  for (let i = 0; i < value.length; i++) {
    const byte = value.charCodeAt(i);
    if ((byte < 0x20 && byte !== 0x09) || byte === 0x7f || byte > 0xff)
      throw new TypeError("Invalid statusText");
  }
  return value;
}
export type Entry = [string, string];
export type HeadersInit =
  Headers | Iterable<readonly string[]> | Record<string, string>;
const iteratorPrototype: object = Object.getPrototypeOf(
  Object.getPrototypeOf([][Symbol.iterator]()),
);

type HeadersGuard = "none" | "request" | "request-no-cors" | "immutable";

interface HeadersState {
  readonly keys: string[];
  readonly values: string[];
  setCookies: string[] | undefined;
  guard: HeadersGuard;
  version: number;
  sorted: boolean;
}

function findHeaderIndex(keys: readonly string[], key: string): number {
  for (let i = 0; i < keys.length; i++) {
    if (keys[i] === key) return i;
  }
  return -1;
}

function appendHeaderEntry(
  state: HeadersState,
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

function sortHeadersState(state: HeadersState): void {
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

function buildHeaderValuePairs(state: HeadersState): Entry[] {
  sortHeadersState(state);
  const keys = state.keys;
  const values = state.values;
  const pairs: Entry[] = [];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key === undefined) continue;
    if (key === "set-cookie") {
      const cookies = state.setCookies;
      if (cookies !== undefined) {
        for (let j = 0; j < cookies.length; j++) {
          const field = cookies[j];
          if (field !== undefined) pairs.push([key, field]);
        }
      }
    } else {
      pairs.push([key, values[i] ?? ""]);
    }
  }
  return pairs;
}

function readHeaderEntry(key: string, value: string): Entry {
  return [key, value];
}
function readHeaderKey(key: string, _value: string): string {
  return key;
}
function readHeaderValue(_key: string, value: string): string {
  return value;
}

class HeadersIteratorImpl<R> implements IterableIterator<R> {
  readonly _state: HeadersState;
  readonly _read: (key: string, value: string) => R;
  _index = 0;
  _cachedVersion = -1;
  _cachedPairs: Entry[] | undefined = undefined;
  constructor(state: HeadersState, read: (key: string, value: string) => R) {
    this._state = state;
    this._read = read;
  }
  next(): IteratorResult<R> {
    if (!(this instanceof HeadersIteratorImpl)) {
      throw new TypeError("Illegal invocation");
    }
    const state = this._state;
    if (state.setCookies === undefined) {
      if (!state.sorted) sortHeadersState(state);
      const idx = this._index;
      if (idx >= state.keys.length) {
        return { value: undefined, done: true };
      }
      this._index = idx + 1;
      return {
        value: this._read(state.keys[idx] ?? "", state.values[idx] ?? ""),
        done: false,
      };
    }
    const currentVersion = state.version;
    let pairs = this._cachedPairs;
    if (pairs === undefined || currentVersion !== this._cachedVersion) {
      this._cachedVersion = currentVersion;
      pairs = buildHeaderValuePairs(state);
      this._cachedPairs = pairs;
    }
    const idx = this._index;
    if (idx >= pairs.length) {
      return { value: undefined, done: true };
    }
    this._index = idx + 1;
    const pair = pairs[idx];
    if (pair === undefined) {
      return { value: undefined, done: true };
    }
    return { value: this._read(pair[0], pair[1]), done: false };
  }
  [Symbol.iterator](): IterableIterator<R> {
    return this;
  }
}
Object.setPrototypeOf(HeadersIteratorImpl.prototype, iteratorPrototype);

const forbiddenMethodOverrideNames = new Set([
  "x-http-method",
  "x-http-method-override",
  "x-method-override",
]);
const forbiddenOverrideMethods = new Set(["CONNECT", "TRACE", "TRACK"]);
const forbiddenCompressionDictionaryNames = new Set([
  "available-dictionary",
  "dictionary-id",
]);

function isForbiddenRequestHeader(key: string, value: string): boolean {
  if (forbiddenCompressionDictionaryNames.has(key)) return true;
  if (forbiddenMethodOverrideNames.has(key)) {
    const parts = value.split(",");
    for (let i = 0; i < parts.length; i++) {
      const part = (parts[i] ?? "").trim().toUpperCase();
      if (forbiddenOverrideMethods.has(part)) return true;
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
    const parsed = parseMimeType(value);
    if (parsed === null) return false;
    return (
      parsed.essence === "application/x-www-form-urlencoded" ||
      parsed.essence === "multipart/form-data" ||
      parsed.essence === "text/plain"
    );
  }
  return false;
}

export class Headers implements Iterable<Entry> {
  readonly #state: HeadersState = {
    keys: [],
    values: [],
    setCookies: undefined,
    guard: "none",
    version: 0,
    sorted: true,
  };
  constructor(init?: HeadersInit) {
    if (init === undefined) return;
    if (typeof init !== "object" || init === null)
      throw new TypeError(
        "Headers constructor: Argument 1 cannot be converted to a sequence or record.",
      );
    if (Array.isArray(init)) {
      const state = this.#state;
      for (let i = 0; i < init.length; i++) {
        const pair: unknown = init[i];
        if (Array.isArray(pair)) {
          if (pair.length !== 2)
            throw new TypeError("Expected a header name and value");
          appendHeaderEntry(state, nameOf(pair[0]), valueOf(pair[1]));
        } else {
          if (!isIterableObject(pair))
            throw new TypeError("Expected a header name and value");
          const items = Array.from(pair);
          if (items.length !== 2)
            throw new TypeError("Expected a header name and value");
          appendHeaderEntry(state, nameOf(items[0]), valueOf(items[1]));
        }
      }
      return;
    }
    const iterMethod: unknown = Reflect.get(init, Symbol.iterator);
    if (typeof iterMethod === "function") {
      const iterator: unknown = Reflect.apply(iterMethod, init, []);
      if (iterator === null || typeof iterator !== "object")
        throw new TypeError("Expected an iterable HeadersInit");
      const nextFn: unknown = Reflect.get(iterator, "next");
      if (typeof nextFn !== "function")
        throw new TypeError("Expected an iterable HeadersInit");
      for (;;) {
        const step: unknown = Reflect.apply(nextFn, iterator, []);
        if (step === null || typeof step !== "object") break;
        if (Reflect.get(step, "done") === true) break;
        const pair: unknown = Reflect.get(step, "value");
        if (!isIterableObject(pair))
          throw new TypeError("Expected a header name and value");
        const items = Array.from(pair);
        if (items.length !== 2)
          throw new TypeError("Expected a header name and value");
        this.append(String(items[0]), String(items[1]));
      }
    } else {
      const ownKeys = Reflect.ownKeys(init);
      const pairs: [string, string][] = [];
      for (let i = 0; i < ownKeys.length; i++) {
        const rawKey = ownKeys[i];
        if (rawKey === undefined) continue;
        const desc = Object.getOwnPropertyDescriptor(init, rawKey);
        if (desc === undefined || !desc.enumerable) continue;
        if (typeof rawKey === "symbol") {
          throw new TypeError("Cannot convert a Symbol value to a string");
        }
        const keyStr = toByteString(rawKey);
        const rawVal: unknown = Reflect.get(init, rawKey);
        const valStr = toByteString(rawVal);
        pairs.push([keyStr, valStr]);
      }
      for (let i = 0; i < pairs.length; i++) {
        const pair = pairs[i];
        if (pair !== undefined) this.append(pair[0], pair[1]);
      }
    }
  }
  append(name: string, value: string): void {
    requireArgs("Headers.append", arguments.length, 2);
    const key = nameOf(name);
    const field = valueOf(value);
    const state = this.#state;
    const guard = state.guard;
    if (guard === "immutable") throw new TypeError("immutable");
    if (guard !== "none") {
      if (guard === "request" && isForbiddenRequestHeader(key, field)) {
        return;
      }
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
  set(name: string, value: string): void {
    requireArgs("Headers.set", arguments.length, 2);
    const key = nameOf(name);
    const field = valueOf(value);
    const state = this.#state;
    const guard = state.guard;
    if (guard === "immutable") throw new TypeError("immutable");
    if (guard !== "none") {
      if (guard === "request" && isForbiddenRequestHeader(key, field)) {
        return;
      }
      if (
        guard === "request-no-cors" &&
        !isNoCorsSafelistedRequestHeader(key, field)
      ) {
        return;
      }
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
  delete(name: string): void {
    requireArgs("Headers.delete", arguments.length, 1);
    const key = nameOf(name);
    const state = this.#state;
    const guard = state.guard;
    if (guard === "immutable") throw new TypeError("immutable");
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
  has(name: string): boolean {
    requireArgs("Headers.has", arguments.length, 1);
    return findHeaderIndex(this.#state.keys, nameOf(name)) >= 0;
  }
  get(name: string): string | null {
    requireArgs("Headers.get", arguments.length, 1);
    const key = nameOf(name);
    const state = this.#state;
    if (key === "set-cookie") {
      const cookies = state.setCookies;
      if (cookies === undefined || cookies.length === 0) return null;
      return cookies.length === 1 ? (cookies[0] ?? "") : cookies.join(", ");
    }
    const idx = findHeaderIndex(state.keys, key);
    return idx < 0 ? null : (state.values[idx] ?? "");
  }
  getSetCookie(): string[] {
    const cookies = this.#state.setCookies;
    return cookies === undefined ? [] : cookies.slice();
  }
  entries(): IterableIterator<Entry> {
    return new HeadersIteratorImpl<Entry>(this.#state, readHeaderEntry);
  }
  keys(): IterableIterator<string> {
    return new HeadersIteratorImpl<string>(this.#state, readHeaderKey);
  }
  values(): IterableIterator<string> {
    return new HeadersIteratorImpl<string>(this.#state, readHeaderValue);
  }
  forEach(
    fn: (value: string, key: string, headers: Headers) => void,
    receiver?: unknown,
  ): void {
    requireArgs("Headers.forEach", arguments.length, 1);
    for (const [key, value] of this)
      Reflect.apply(fn, receiver, [value, key, this]);
  }
  [Symbol.iterator](): IterableIterator<Entry> {
    return this.entries();
  }
  static immutable(headers: Headers): Headers {
    headers.#state.guard = "immutable";
    return headers;
  }
  static setGuard(headers: Headers, guard: HeadersGuard): Headers {
    headers.#state.guard = guard;
    return headers;
  }
}
defineStringTag(Headers, "Headers");

function bytes(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  try {
    if (input instanceof ArrayBuffer) {
      if (input.byteLength === 0) return new Uint8Array(0);
      return new Uint8Array(input.slice(0));
    }
    if (input.buffer.byteLength === 0 || input.byteLength === 0)
      return new Uint8Array(0);
    return new Uint8Array(
      input.buffer,
      input.byteOffset,
      input.byteLength,
    ).slice();
  } catch {
    return new Uint8Array(0);
  }
}

const blobChunkSize = 65536;
let pendingBlobParts:
  { readonly parts: readonly Uint8Array[]; readonly size: number } | undefined =
  undefined;

function convertNativeLineEndings(text: string): string {
  return text.replace(/\r\n|\r|\n/g, "\n");
}

function readBlobOptions(options: unknown): {
  readonly endings: "transparent" | "native";
  readonly type: string;
} {
  if (
    options !== undefined &&
    options !== null &&
    typeof options !== "object" &&
    typeof options !== "function"
  ) {
    throw codedError(
      new TypeError('The "options" argument must be of type object.'),
      "ERR_INVALID_ARG_TYPE",
    );
  }
  const rawEndings: unknown =
    options === undefined || options === null
      ? undefined
      : Reflect.get(options, "endings");
  const endings = rawEndings === undefined ? "transparent" : String(rawEndings);
  if (endings !== "transparent" && endings !== "native") {
    throw new TypeError(
      "Failed to construct 'Blob': The provided value '" +
        endings +
        "' is not a valid enum value of type EndingType.",
    );
  }
  const rawType: unknown =
    options === undefined || options === null
      ? undefined
      : Reflect.get(options, "type");
  const type = rawType === undefined ? "" : String(rawType);
  return { endings, type };
}

export class Blob {
  readonly #parts: readonly Uint8Array[];
  readonly #size: number;
  readonly type: string;
  constructor(
    parts: Iterable<Blob | ArrayBuffer | ArrayBufferView | string> = [],
    options: { type?: string; endings?: "transparent" | "native" } = {},
  ) {
    const adopted = pendingBlobParts;
    if (adopted !== undefined) {
      pendingBlobParts = undefined;
      this.#parts = adopted.parts;
      this.#size = adopted.size;
      const parsedOptions = readBlobOptions(options);
      this.type = /^[\x20-\x7e]*$/.test(parsedOptions.type)
        ? parsedOptions.type.toLowerCase()
        : "";
      return;
    }
    const rawItems: unknown[] = [];
    if (parts !== undefined) {
      if (
        (typeof parts !== "object" && typeof parts !== "function") ||
        parts === null
      ) {
        throw codedError(
          new TypeError('The "sources" argument must be a sequence.'),
          "ERR_INVALID_ARG_TYPE",
        );
      }
      const iterMethod: unknown = Reflect.get(parts, Symbol.iterator);
      if (typeof iterMethod !== "function") {
        throw codedError(
          new TypeError('The "sources" argument must be a sequence.'),
          "ERR_INVALID_ARG_TYPE",
        );
      }
      const iterator: unknown = Reflect.apply(iterMethod, parts, []);
      if (iterator === null || typeof iterator !== "object") {
        throw codedError(
          new TypeError('The "sources" argument must be a sequence.'),
          "ERR_INVALID_ARG_TYPE",
        );
      }
      const nextFn: unknown = Reflect.get(iterator, "next");
      if (typeof nextFn !== "function") {
        throw codedError(
          new TypeError('The "sources" argument must be a sequence.'),
          "ERR_INVALID_ARG_TYPE",
        );
      }
      for (;;) {
        const step: unknown = Reflect.apply(nextFn, iterator, []);
        if (step === null || typeof step !== "object") break;
        if (Reflect.get(step, "done") === true) break;
        const val: unknown = Reflect.get(step, "value");
        if (
          val instanceof Blob ||
          val instanceof ArrayBuffer ||
          ArrayBuffer.isView(val)
        ) {
          rawItems.push(val);
        } else {
          rawItems.push(String(val));
        }
      }
    }
    const parsedOptions = readBlobOptions(options);
    const data: Uint8Array[] = [];
    let size = 0;
    const encoder = new TextEncoder();
    for (let i = 0; i < rawItems.length; i++) {
      const value = rawItems[i];
      if (value instanceof Blob) {
        for (const part of value.#parts) {
          data.push(part);
          size += part.byteLength;
        }
      } else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
        const chunk = bytes(value);
        if (chunk.byteLength !== 0) {
          data.push(chunk);
          size += chunk.byteLength;
        }
      } else {
        const str =
          parsedOptions.endings === "native"
            ? convertNativeLineEndings(String(value))
            : String(value);
        const chunk = encoder.encode(str);
        if (chunk.byteLength !== 0) {
          data.push(chunk);
          size += chunk.byteLength;
        }
      }
    }
    this.#parts = data;
    this.#size = size;
    this.type = /^[\x20-\x7e]*$/.test(parsedOptions.type)
      ? parsedOptions.type.toLowerCase()
      : "";
  }
  static copyBytes(blob: Blob): Uint8Array {
    const out = new Uint8Array(blob.#size);
    let offset = 0;
    for (const part of blob.#parts) {
      out.set(part, offset);
      offset += part.byteLength;
    }
    return out;
  }
  static fromAdopted(data: Uint8Array, type: string): Blob {
    pendingBlobParts = {
      parts: data.byteLength === 0 ? [] : [data],
      size: data.byteLength,
    };
    try {
      return new Blob([], { type });
    } finally {
      pendingBlobParts = undefined;
    }
  }
  static isInstance(value: unknown): value is Blob {
    return value instanceof Blob;
  }
  get size(): number {
    return this.#size;
  }
  async text(): Promise<string> {
    if (this.#size === 0) return "";
    if (this.#parts.length === 1) {
      const only = this.#parts[0];
      if (only !== undefined) return new TextDecoder().decode(only);
    }
    return new TextDecoder().decode(Blob.copyBytes(this));
  }
  async arrayBuffer(): Promise<ArrayBuffer> {
    const data = Blob.copyBytes(this);
    return data.buffer instanceof ArrayBuffer
      ? data.buffer
      : new Uint8Array(data).buffer;
  }
  async bytes(): Promise<Uint8Array> {
    return Blob.copyBytes(this);
  }
  slice(start?: number, end?: number, contentType?: string): Blob {
    const size = this.#size;
    const relativeStart = start === undefined ? 0 : toClampedLongLong(start);
    const relativeEnd = end === undefined ? size : toClampedLongLong(end);
    const from =
      relativeStart < 0
        ? Math.max(size + relativeStart, 0)
        : Math.min(relativeStart, size);
    const to =
      relativeEnd < 0
        ? Math.max(size + relativeEnd, 0)
        : Math.min(relativeEnd, size);
    const span = Math.max(to - from, 0);
    const sliced: Uint8Array[] = [];
    if (span > 0) {
      let cursor = 0;
      const limit = from + span;
      for (const part of this.#parts) {
        const next = cursor + part.byteLength;
        if (next > from) {
          const takeStart = Math.max(from - cursor, 0);
          const takeEnd = Math.min(limit - cursor, part.byteLength);
          sliced.push(
            takeStart === 0 && takeEnd === part.byteLength
              ? part
              : part.subarray(takeStart, takeEnd),
          );
          if (next >= limit) break;
        }
        cursor = next;
      }
    }
    const typeStr = contentType === undefined ? "" : String(contentType);
    pendingBlobParts = { parts: sliced, size: span };
    try {
      return new Blob([], { type: typeStr });
    } finally {
      pendingBlobParts = undefined;
    }
  }
  stream(): ReadableStream<Uint8Array> {
    return streamFromParts(this.#parts);
  }
  textStream(): ReadableStream<string> {
    return decodeUtf8ByteStream(this.stream());
  }
}
function decodeUtf8ByteStream(stream: ByteStream): ReadableStream<string> {
  const decoder = new TextDecoder("utf-8");
  const reader = stream.getReader();
  return new ReadableStream<string>({
    async pull(controller): Promise<void> {
      const next = await reader.read();
      if (next.done) {
        const tail = decoder.decode();
        if (tail.length > 0) controller.enqueue(tail);
        controller.close();
        return;
      }
      const chunk = decoder.decode(next.value, { stream: true });
      if (chunk.length > 0) controller.enqueue(chunk);
    },
    cancel(reason): Promise<void> {
      return reader.cancel(reason);
    },
  });
}
defineStringTag(Blob, "Blob");
Object.defineProperty(Blob.prototype, cloneExportSymbol, {
  value: function (this: Blob): [string, string, Uint8Array] | undefined {
    try {
      return ["blob", this.type, Blob.copyBytes(this)];
    } catch {
      return undefined;
    }
  },
  writable: true,
  enumerable: false,
  configurable: true,
});
export class File extends Blob {
  readonly name: string;
  readonly lastModified: number;
  constructor(
    parts: Iterable<Blob | ArrayBuffer | ArrayBufferView | string>,
    name: string,
    options: { type?: string; lastModified?: number } = {},
  ) {
    if (pendingBlobParts === undefined && arguments.length < 2)
      throw codedError(
        new TypeError(
          'The "fileBits" and "fileName" arguments must be specified',
        ),
        "ERR_MISSING_ARGS",
      );
    super(parts, options);
    this.name = String(name);
    this.lastModified =
      options?.lastModified === undefined
        ? Date.now()
        : toLongLong(options.lastModified);
  }
  static fromAdoptedFile(
    data: Uint8Array,
    name: string,
    type: string,
    lastModified: number,
  ): File {
    pendingBlobParts = {
      parts: data.byteLength === 0 ? [] : [data],
      size: data.byteLength,
    };
    try {
      return new File([], name, { type, lastModified });
    } finally {
      pendingBlobParts = undefined;
    }
  }
}
defineStringTag(File, "File");
Object.defineProperty(File.prototype, cloneExportSymbol, {
  value: function (
    this: File,
  ): [string, string, Uint8Array, string, number] | undefined {
    try {
      return [
        "file",
        this.type,
        Blob.copyBytes(this),
        this.name,
        this.lastModified,
      ];
    } catch {
      return undefined;
    }
  },
  writable: true,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(globalThis, cloneBlobSymbol, {
  value: (type: string, data: Uint8Array): Blob => Blob.fromAdopted(data, type),
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(globalThis, cloneFileSymbol, {
  value: (
    type: string,
    data: Uint8Array,
    name: string,
    lastModified: number,
  ): File => File.fromAdoptedFile(data, name, type, lastModified),
  writable: false,
  enumerable: false,
  configurable: true,
});
type FormValue = string | File;
export class FormData implements Iterable<[string, FormValue]> {
  #entries: [string, FormValue][] = [];
  constructor(form?: unknown) {
    if (form !== undefined)
      throw new TypeError(
        "FormData constructor: Argument 1 could not be converted to: undefined.",
      );
  }
  append(name: string, value: string | Blob, filename?: string): void {
    requireArgs("FormData.append", arguments.length, 2);
    this.#entries.push([String(name), this.#value(value, filename)]);
  }
  set(name: string, value: string | Blob, filename?: string): void {
    requireArgs("FormData.set", arguments.length, 2);
    const key = String(name);
    const part = this.#value(value, filename);
    const index = this.#entries.findIndex(([field]) => field === key);
    if (index < 0) this.#entries.push([key, part]);
    else {
      this.#entries[index] = [key, part];
      this.#entries = this.#entries.filter(
        ([field], offset) => field !== key || offset === index,
      );
    }
  }
  #value(value: string | Blob, filename?: string): FormValue {
    if (value instanceof File) {
      if (filename === undefined) return value;
      return new File([value], String(filename), {
        type: value.type,
        lastModified: value.lastModified,
      });
    }
    if (value instanceof Blob)
      return new File(
        [value],
        filename === undefined ? "blob" : String(filename),
        { type: value.type },
      );
    if (filename !== undefined) throw new TypeError("Expected a Blob");
    return String(value);
  }
  get(name: string): FormValue | null {
    requireArgs("FormData.get", arguments.length, 1);
    return this.#entries.find(([field]) => field === String(name))?.[1] ?? null;
  }
  getAll(name: string): FormValue[] {
    requireArgs("FormData.getAll", arguments.length, 1);
    return this.#entries
      .filter(([field]) => field === String(name))
      .map(([, value]) => value);
  }
  has(name: string): boolean {
    requireArgs("FormData.has", arguments.length, 1);
    return this.get(name) !== null;
  }
  delete(name: string): void {
    requireArgs("FormData.delete", arguments.length, 1);
    this.#entries = this.#entries.filter(([field]) => field !== String(name));
  }
  *entries(): IterableIterator<[string, FormValue]> {
    for (const [name, value] of this.#entries) yield [name, value];
  }
  *keys(): IterableIterator<string> {
    for (const [name] of this) yield name;
  }
  *values(): IterableIterator<FormValue> {
    for (const [, value] of this) yield value;
  }
  forEach(
    fn: (value: FormValue, key: string, form: FormData) => void,
    receiver?: unknown,
  ): void {
    requireArgs("FormData.forEach", arguments.length, 1);
    for (const [name, value] of this)
      Reflect.apply(fn, receiver, [value, name, this]);
  }
  [Symbol.iterator](): IterableIterator<[string, FormValue]> {
    return this.entries();
  }
}
defineStringTag(FormData, "FormData");

export type ByteStream = ReadableStream<Uint8Array>;
export type BodyInit =
  | string
  | ArrayBuffer
  | ArrayBufferView
  | URLSearchParams
  | Blob
  | FormData
  | ByteStream
  | AsyncIterable<Uint8Array | ArrayBuffer | ArrayBufferView | string>;
interface Source {
  readonly stream: () => ByteStream;
  readonly readBytes?: () => Uint8Array;
  readonly type: string | null;
  readonly length: number | null;
  readonly replayable: boolean;
}
export function streamFromBytes(data: Uint8Array): ByteStream {
  let offset = 0;
  return new ReadableStream({
    type: "bytes",
    pull(controller) {
      if (offset >= data.byteLength) {
        controller.close();
        const byob = controller.byobRequest;
        if (byob !== null) byob.respond(0);
        return;
      }
      const byob = controller.byobRequest;
      if (byob !== null && byob.view !== null) {
        const view = byob.view;
        const take = Math.min(data.byteLength - offset, view.byteLength);
        const dest = new Uint8Array(view.buffer, view.byteOffset, take);
        dest.set(data.subarray(offset, offset + take));
        offset += take;
        byob.respond(take);
        if (offset >= data.byteLength) controller.close();
        return;
      }
      const chunk = offset === 0 ? data : data.subarray(offset);
      offset = data.byteLength;
      if (chunk.byteLength !== 0) controller.enqueue(chunk);
      controller.close();
    },
  });
}
function streamFromParts(parts: readonly Uint8Array[]): ByteStream {
  let partIndex = 0;
  let partOffset = 0;
  return new ReadableStream({
    type: "bytes",
    pull(controller) {
      while (partIndex < parts.length) {
        const part = parts[partIndex];
        if (part === undefined || partOffset >= part.byteLength) {
          partIndex++;
          partOffset = 0;
          continue;
        }
        const byob = controller.byobRequest;
        if (byob !== null && byob.view !== null) {
          const view = byob.view;
          let filled = 0;
          const dest = new Uint8Array(
            view.buffer,
            view.byteOffset,
            view.byteLength,
          );
          while (filled < view.byteLength && partIndex < parts.length) {
            const cur = parts[partIndex];
            if (cur === undefined || partOffset >= cur.byteLength) {
              partIndex++;
              partOffset = 0;
              continue;
            }
            const take = Math.min(
              cur.byteLength - partOffset,
              view.byteLength - filled,
            );
            dest.set(cur.subarray(partOffset, partOffset + take), filled);
            partOffset += take;
            filled += take;
            if (partOffset >= cur.byteLength) {
              partIndex++;
              partOffset = 0;
            }
          }
          byob.respond(filled);
          if (partIndex >= parts.length) controller.close();
          return;
        }
        const take = Math.min(part.byteLength - partOffset, blobChunkSize);
        const chunk = new Uint8Array(take);
        chunk.set(part.subarray(partOffset, partOffset + take));
        partOffset += take;
        if (partOffset >= part.byteLength) {
          partIndex++;
          partOffset = 0;
        }
        controller.enqueue(chunk);
        return;
      }
      controller.close();
      const byob = controller.byobRequest;
      if (byob !== null) byob.respond(0);
    },
  });
}
function byteSource(data: Uint8Array, type: string | null): Source {
  let consumed = false;
  return {
    stream: () => {
      if (!consumed) {
        consumed = true;
        return streamFromBytes(data);
      }
      return streamFromBytes(data.slice());
    },
    readBytes: () => {
      if (!consumed) {
        consumed = true;
        return data;
      }
      return data.slice();
    },
    type,
    length: data.length,
    replayable: true,
  };
}
function boundaryToken(): string {
  return (
    "----tint-form-" +
    String(Math.random()).slice(2) +
    String(Math.random()).slice(2)
  );
}
function formSource(form: FormData): Source {
  const boundary = boundaryToken();
  const encode = new TextEncoder();
  const parts: (Uint8Array | File)[] = [];
  const normalizeLinefeeds = (value: string): string =>
    value.replace(/\r\n|\r|\n/g, "\r\n");
  const escape = (value: string): string =>
    value.replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/"/g, "%22");
  let length = 0;
  for (const [name, value] of form) {
    let line =
      "--" +
      boundary +
      '\r\nContent-Disposition: form-data; name="' +
      escape(normalizeLinefeeds(name)) +
      '"';
    if (value instanceof File) {
      line +=
        '; filename="' +
        escape(value.name) +
        '"\r\nContent-Type: ' +
        (value.type || "application/octet-stream") +
        "\r\n\r\n";
      const head = encode.encode(line);
      const tail = encode.encode("\r\n");
      parts.push(head, value, tail);
      length += head.length + value.size + tail.length;
    } else {
      const part = encode.encode(
        line + "\r\n\r\n" + normalizeLinefeeds(value) + "\r\n",
      );
      parts.push(part);
      length += part.length;
    }
  }
  const last = encode.encode("--" + boundary + "--\r\n");
  length += last.length;
  parts.push(last);
  const byteParts: Uint8Array[] = [];
  for (const part of parts) {
    if (part instanceof File) {
      byteParts.push(Blob.copyBytes(part));
    } else {
      byteParts.push(part);
    }
  }
  return {
    type: "multipart/form-data; boundary=" + boundary,
    length,
    replayable: true,
    stream: () => streamFromParts(byteParts),
  };
}
function bodySource(value: BodyInit | null | undefined): Source | null {
  if (value == null) return null;
  if (value instanceof ReadableStream) {
    if (value.locked || isReadableStreamDisturbed(value))
      throw new TypeError("Body stream is unusable");
    return { stream: () => value, type: null, length: null, replayable: false };
  }
  if (value instanceof Blob)
    return {
      stream: () => value.stream(),
      readBytes: () => Blob.copyBytes(value),
      type: value.type || null,
      length: value.size,
      replayable: true,
    };
  if (value instanceof FormData) return formSource(value);
  if (value instanceof URLSearchParams)
    return byteSource(
      new TextEncoder().encode(value.toString()),
      "application/x-www-form-urlencoded;charset=UTF-8",
    );
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value))
    return byteSource(bytes(value), null);
  if (isAsyncIterable(value)) {
    const iterable = value;
    return {
      type: null,
      length: null,
      replayable: false,
      stream: () => {
        const iterator = iterable[Symbol.asyncIterator]();
        const encoder = new TextEncoder();
        return new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              const step = await iterator.next();
              if (step.done) {
                controller.close();
                return;
              }
              const chunk = step.value;
              if (typeof chunk === "string") {
                const encoded = encoder.encode(chunk);
                if (encoded.byteLength !== 0) controller.enqueue(encoded);
              } else if (chunk instanceof Uint8Array) {
                if (chunk.byteLength !== 0) controller.enqueue(chunk);
              } else if (ArrayBuffer.isView(chunk)) {
                if (chunk.byteLength !== 0)
                  controller.enqueue(
                    new Uint8Array(
                      chunk.buffer,
                      chunk.byteOffset,
                      chunk.byteLength,
                    ),
                  );
              } else if (chunk instanceof ArrayBuffer) {
                if (chunk.byteLength !== 0)
                  controller.enqueue(new Uint8Array(chunk));
              } else {
                throw new TypeError("Expected Uint8Array or string chunk");
              }
            },
            async cancel(reason) {
              await iterator.return?.(reason);
            },
          },
          { highWaterMark: 0 },
        );
      },
    };
  }
  return byteSource(
    new TextEncoder().encode(String(value)),
    "text/plain;charset=UTF-8",
  );
}
function forward(stream: ByteStream): ByteStream {
  const reader = stream.getReader();
  return new ReadableStream(
    {
      async pull(controller) {
        try {
          const chunk = await reader.read();
          if (chunk.done) {
            reader.releaseLock();
            controller.close();
          } else if (chunk.value !== undefined) controller.enqueue(chunk.value);
        } catch (error) {
          reader.releaseLock();
          controller.error(error);
        }
      },
      async cancel(reason) {
        try {
          await reader.cancel(reason);
        } finally {
          reader.releaseLock();
        }
      },
    },
    { highWaterMark: 0 },
  );
}
function tee(stream: ByteStream): [ByteStream, ByteStream] {
  const reader = stream.getReader();
  const pending: [(Uint8Array | undefined)[], (Uint8Array | undefined)[]] = [
    [],
    [],
  ];
  const heads: [number, number] = [0, 0];
  const canceled = [false, false];
  let ended = false;
  let failure: { readonly error: unknown } | null = null;
  let active: Promise<void> | null = null;
  async function next(): Promise<void> {
    try {
      const item = await reader.read();
      if (item.done || item.value === undefined) {
        ended = true;
        reader.releaseLock();
      } else {
        const chunk = item.value;
        if (!canceled[0] && !canceled[1]) {
          pending[0].push(chunk);
          let clonedChunk: unknown = chunk;
          if (typeof structuredClone === "function") {
            clonedChunk = structuredClone(chunk);
          } else if (chunk instanceof Uint8Array) {
            clonedChunk = chunk.slice();
          }
          Reflect.apply(Array.prototype.push, pending[1], [clonedChunk]);
        } else if (!canceled[0]) pending[0].push(chunk);
        else if (!canceled[1]) pending[1].push(chunk);
      }
    } catch (error) {
      failure = { error };
      ended = true;
      reader.releaseLock();
    } finally {
      active = null;
    }
  }
  function branch(index: 0 | 1): ByteStream {
    return new ReadableStream(
      {
        async pull(controller) {
          const queue = pending[index];
          if (heads[index] >= queue.length && !ended) {
            active ??= next();
            await active;
          }
          const head = heads[index];
          if (head < queue.length) {
            const data = queue[head];
            queue[head] = undefined;
            const nextHead = head + 1;
            if (nextHead === queue.length) {
              queue.length = 0;
              heads[index] = 0;
            } else if (nextHead >= 64 && nextHead * 2 >= queue.length) {
              pending[index] = queue.slice(nextHead);
              heads[index] = 0;
            } else heads[index] = nextHead;
            if (data !== undefined) controller.enqueue(data);
          } else if (failure !== null) controller.error(failure.error);
          else if (ended) controller.close();
        },
        async cancel(reason) {
          canceled[index] = true;
          pending[index].length = 0;
          heads[index] = 0;
          if (canceled[0] && canceled[1] && !ended) {
            await reader.cancel(reason);
            if (!ended) {
              ended = true;
              reader.releaseLock();
            }
          }
        },
      },
      { highWaterMark: 0 },
    );
  }
  return [branch(0), branch(1)];
}
function closedLockedStream(): ByteStream {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });
  stream.getReader();
  return stream;
}
interface ParsedMime {
  readonly essence: string;
  readonly params: Map<string, string>;
  readonly serialized: string;
}
export function parseMimeType(input: string): ParsedMime | null {
  const trimmed = input.replace(/^[\t\r\n ]+|[\t\r\n ]+$/g, "");
  const semi = trimmed.indexOf(";");
  const essenceRaw = (semi < 0 ? trimmed : trimmed.slice(0, semi)).replace(
    /[\t\r\n ]+$/g,
    "",
  );
  const slash = essenceRaw.indexOf("/");
  if (slash <= 0 || slash === essenceRaw.length - 1) return null;
  const mainType = essenceRaw.slice(0, slash);
  const subType = essenceRaw.slice(slash + 1);
  if (!token.test(mainType) || !token.test(subType)) return null;
  const essence = mainType.toLowerCase() + "/" + subType.toLowerCase();
  const params = new Map<string, string>();
  let pos = semi < 0 ? trimmed.length : semi + 1;
  while (pos < trimmed.length) {
    while (
      pos < trimmed.length &&
      (trimmed.charCodeAt(pos) === 32 ||
        trimmed.charCodeAt(pos) === 9 ||
        trimmed.charCodeAt(pos) === 10 ||
        trimmed.charCodeAt(pos) === 13)
    )
      pos++;
    if (pos >= trimmed.length) break;
    const eq = trimmed.indexOf("=", pos);
    const nextSemi = trimmed.indexOf(";", pos);
    if (eq < 0 || (nextSemi >= 0 && nextSemi < eq)) {
      pos = nextSemi < 0 ? trimmed.length : nextSemi + 1;
      continue;
    }
    const name = trimmed.slice(pos, eq).toLowerCase();
    pos = eq + 1;
    let value = "";
    if (pos < trimmed.length && trimmed.charCodeAt(pos) === 34) {
      pos++;
      while (pos < trimmed.length) {
        const ch = trimmed.charAt(pos++);
        if (ch === '"') break;
        if (ch === "\\" && pos < trimmed.length) value += trimmed.charAt(pos++);
        else value += ch;
      }
      const after = trimmed.indexOf(";", pos);
      pos = after < 0 ? trimmed.length : after + 1;
    } else {
      const end = trimmed.indexOf(";", pos);
      value = (end < 0 ? trimmed.slice(pos) : trimmed.slice(pos, end)).replace(
        /[\t\r\n ]+$/g,
        "",
      );
      pos = end < 0 ? trimmed.length : end + 1;
    }
    if (token.test(name) && !params.has(name)) params.set(name, value);
  }
  let serialized = essence;
  for (const [key, val] of params) {
    const needsQuote = val === "" || !token.test(val);
    serialized +=
      ";" +
      key +
      "=" +
      (needsQuote ? '"' + val.replace(/["\\]/g, "\\$&") + '"' : val);
  }
  return { essence, params, serialized };
}
function indexOfBytes(
  haystack: Uint8Array,
  needle: Uint8Array,
  from: number,
): number {
  const nLen = needle.byteLength;
  if (nLen === 0) return from;
  const limit = haystack.byteLength - nLen;
  const first = needle[0];
  outer: for (let i = from; i <= limit; i++) {
    if (haystack[i] !== first) continue;
    for (let j = 1; j < nLen; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}
function unescapeMultipartParam(value: string): string {
  return value
    .replace(/%0D/gi, "\r")
    .replace(/%0A/gi, "\n")
    .replace(/%22/gi, '"');
}
function parseContentDisposition(
  header: string,
): { readonly name: string; readonly filename: string | undefined } | null {
  const trimmed = header.trim();
  const semi = trimmed.indexOf(";");
  const disp = (semi < 0 ? trimmed : trimmed.slice(0, semi))
    .trim()
    .toLowerCase();
  if (disp !== "form-data") return null;
  let name: string | undefined;
  let filename: string | undefined;
  let pos = semi < 0 ? trimmed.length : semi + 1;
  while (pos < trimmed.length) {
    while (
      pos < trimmed.length &&
      (trimmed.charCodeAt(pos) === 32 ||
        trimmed.charCodeAt(pos) === 9 ||
        trimmed.charCodeAt(pos) === 59)
    )
      pos++;
    if (pos >= trimmed.length) break;
    const eq = trimmed.indexOf("=", pos);
    const nextSemi = trimmed.indexOf(";", pos);
    if (eq < 0 || (nextSemi >= 0 && nextSemi < eq)) {
      pos = nextSemi < 0 ? trimmed.length : nextSemi + 1;
      continue;
    }
    const key = trimmed.slice(pos, eq).trim().toLowerCase();
    pos = eq + 1;
    let val = "";
    if (pos < trimmed.length && trimmed.charCodeAt(pos) === 34) {
      pos++;
      while (pos < trimmed.length) {
        const ch = trimmed.charAt(pos++);
        if (ch === '"') break;
        if (ch === "\\" && pos < trimmed.length) val += trimmed.charAt(pos++);
        else val += ch;
      }
      const after = trimmed.indexOf(";", pos);
      pos = after < 0 ? trimmed.length : after + 1;
    } else {
      const end = trimmed.indexOf(";", pos);
      val = (end < 0 ? trimmed.slice(pos) : trimmed.slice(pos, end)).trim();
      pos = end < 0 ? trimmed.length : end + 1;
    }
    if (key === "name" && name === undefined)
      name = unescapeMultipartParam(val);
    else if (key === "filename" && filename === undefined)
      filename = unescapeMultipartParam(val);
  }
  if (name === undefined) return null;
  return { name, filename };
}
function parseMultipartFormData(data: Uint8Array, boundary: string): FormData {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const dashBoundary = encoder.encode("--" + boundary);
  const crlfDashBoundary = encoder.encode("\r\n--" + boundary);
  const headerSep = new Uint8Array([13, 10, 13, 10]);
  const form = new FormData();
  let pos = indexOfBytes(data, dashBoundary, 0);
  if (pos !== 0) throw new TypeError("Failed to parse body as FormData.");
  pos += dashBoundary.byteLength;
  for (;;) {
    if (pos + 1 < data.byteLength && data[pos] === 45 && data[pos + 1] === 45)
      return form;
    while (pos < data.byteLength && (data[pos] === 32 || data[pos] === 9))
      pos++;
    if (pos + 1 >= data.byteLength || data[pos] !== 13 || data[pos + 1] !== 10)
      throw new TypeError("Failed to parse body as FormData.");
    pos += 2;
    const sepAt = indexOfBytes(data, headerSep, pos);
    if (sepAt < 0) throw new TypeError("Failed to parse body as FormData.");
    const headerBlock = decoder.decode(data.subarray(pos, sepAt));
    const bodyStart = sepAt + 4;
    const nextBoundary = indexOfBytes(data, crlfDashBoundary, bodyStart);
    if (nextBoundary < 0)
      throw new TypeError("Failed to parse body as FormData.");
    const partBody = data.subarray(bodyStart, nextBoundary);
    let disposition: string | undefined;
    let contentType: string | undefined;
    for (const rawLine of headerBlock.split("\r\n")) {
      const colon = rawLine.indexOf(":");
      if (colon <= 0) throw new TypeError("Failed to parse body as FormData.");
      const hName = rawLine.slice(0, colon).trim().toLowerCase();
      const hVal = rawLine.slice(colon + 1).trim();
      if (hName === "content-disposition") disposition = hVal;
      else if (hName === "content-type") contentType = hVal;
    }
    if (disposition === undefined)
      throw new TypeError("Failed to parse body as FormData.");
    const parsed = parseContentDisposition(disposition);
    if (parsed === null)
      throw new TypeError("Failed to parse body as FormData.");
    if (parsed.filename !== undefined) {
      const fileBytes = partBody.slice();
      form.append(
        parsed.name,
        File.fromAdoptedFile(
          fileBytes,
          parsed.filename,
          contentType ?? "text/plain",
          Date.now(),
        ),
      );
    } else {
      form.append(parsed.name, decoder.decode(partBody));
    }
    pos = nextBoundary + crlfDashBoundary.byteLength;
  }
}
export class Body {
  #body: ByteStream | null;
  #direct: Source | null;
  #used = false;
  constructor(stream: ByteStream | null, direct: Source | null = null) {
    this.#body = stream;
    this.#direct =
      stream === null && direct?.readBytes !== undefined ? direct : null;
  }
  _contentType(): string | null {
    return null;
  }
  #materialize(): ByteStream | null {
    if (this.#body === null && this.#direct !== null) {
      const source = this.#direct;
      this.#direct = null;
      this.#body = this.#used ? closedLockedStream() : source.stream();
    }
    return this.#body;
  }
  get body(): ByteStream | null {
    return this.#materialize();
  }
  get bodyUsed(): boolean {
    return (
      this.#used ||
      (this.#body !== null && isReadableStreamDisturbed(this.#body))
    );
  }
  static take(owner: Body): ByteStream | null {
    if (owner.bodyUsed || owner.#body?.locked)
      throw new TypeError("Body is unusable");
    const stream = owner.#materialize();
    if (stream !== null) owner.#used = true;
    return stream;
  }
  static transfer(owner: Body): ByteStream | null {
    const body = Body.take(owner);
    return body === null ? null : forward(body);
  }
  static cloneStream(owner: Body): ByteStream | null {
    if (owner.bodyUsed || owner.#body?.locked)
      throw new TypeError("Body is unusable");
    const stream = owner.#materialize();
    if (stream === null) return null;
    const [original, clone] = tee(stream);
    owner.#body = original;
    return clone;
  }
  async bytes(): Promise<Uint8Array> {
    if (this.#direct !== null && this.#body === null) {
      if (this.#used) throw new TypeError("Body is unusable");
      this.#used = true;
      const read = this.#direct.readBytes;
      if (read !== undefined) return read();
    }
    const stream = Body.take(this);
    if (stream === null) return new Uint8Array();
    const reader = stream.getReader();
    const chunks = await new Promise<Uint8Array[]>((resolve, reject) => {
      const collected: Uint8Array[] = [];
      const pump = (): void => {
        stream._readInternal(reader, {
          onChunk(chunk: unknown): void {
            if (!(chunk instanceof Uint8Array)) {
              reader._releaseInternal();
              reject(new TypeError("Expected body bytes"));
              return;
            }
            collected.push(chunk);
            pump();
          },
          onDone(): void {
            reader._releaseInternal();
            resolve(collected);
          },
          onError(error: unknown): void {
            reader._releaseInternal();
            reject(error);
          },
        });
      };
      pump();
    });
    if (chunks.length === 0) return new Uint8Array(0);
    if (chunks.length === 1) {
      const only = chunks[0];
      if (
        only !== undefined &&
        only.buffer instanceof ArrayBuffer &&
        only.byteOffset === 0 &&
        only.byteLength === only.buffer.byteLength
      )
        return only;
    }
    let total = 0;
    for (const chunk of chunks) total += chunk.byteLength;
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  }
  async text(): Promise<string> {
    return new TextDecoder().decode(await this.bytes());
  }
  textStream(): ReadableStream<string> {
    const stream = Body.take(this);
    if (stream === null) {
      return new ReadableStream<string>({
        start(controller) {
          controller.close();
        },
      });
    }
    return decodeUtf8ByteStream(stream);
  }
  async arrayBuffer(): Promise<ArrayBuffer> {
    const data = await this.bytes();
    return data.buffer instanceof ArrayBuffer &&
      data.byteOffset === 0 &&
      data.byteLength === data.buffer.byteLength
      ? data.buffer
      : new Uint8Array(data).buffer;
  }
  async json(): Promise<unknown> {
    return JSON.parse(await this.text());
  }
  async blob(): Promise<Blob> {
    const data = await this.bytes();
    const ct = this._contentType();
    const parsed = ct !== null ? parseMimeType(ct) : null;
    const type = parsed !== null ? parsed.serialized : (ct ?? "");
    return Blob.fromAdopted(data, type);
  }
  async formData(): Promise<FormData> {
    const data = await this.bytes();
    const ct = this._contentType();
    const parsed = ct !== null ? parseMimeType(ct) : null;
    if (parsed === null)
      throw new TypeError(
        'Content-Type was not one of "multipart/form-data" or "application/x-www-form-urlencoded".',
      );
    if (parsed.essence === "application/x-www-form-urlencoded") {
      const form = new FormData();
      const params = new URLSearchParams(
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(data),
      );
      for (const [key, value] of params) form.append(key, value);
      return form;
    }
    if (parsed.essence === "multipart/form-data") {
      const boundary = parsed.params.get("boundary");
      if (boundary === undefined || boundary === "")
        throw new TypeError("Failed to parse body as FormData.");
      return parseMultipartFormData(data, boundary);
    }
    throw new TypeError(
      'Content-Type was not one of "multipart/form-data" or "application/x-www-form-urlencoded".',
    );
  }
}
type Redirect = "follow" | "error" | "manual";
type Credentials = "omit" | "same-origin" | "include";
export type RequestMode = "cors" | "no-cors" | "same-origin" | "navigate";
type RequestCache =
  | "default"
  | "no-store"
  | "reload"
  | "no-cache"
  | "force-cache"
  | "only-if-cached";
type ReferrerPolicy =
  | ""
  | "no-referrer"
  | "no-referrer-when-downgrade"
  | "same-origin"
  | "origin"
  | "strict-origin"
  | "origin-when-cross-origin"
  | "strict-origin-when-cross-origin"
  | "unsafe-url";
export interface RequestInit {
  body?: BodyInit | null;
  method?: string;
  headers?: HeadersInit;
  signal?: AbortSignal | null;
  redirect?: Redirect;
  credentials?: Credentials;
  mode?: RequestMode;
  cache?: RequestCache;
  referrer?: string;
  referrerPolicy?: ReferrerPolicy;
  integrity?: string;
  keepalive?: boolean;
  duplex?: "half";
  priority?: "high" | "low" | "auto";
  window?: null;
}
function currentBaseURL(): string | undefined {
  const loc: unknown = Reflect.get(globalThis, "location");
  if (loc !== null && typeof loc === "object") {
    const href: unknown = Reflect.get(loc, "href");
    if (typeof href === "string" && href.length > 0) return href;
  }
  return undefined;
}
function webURL(input: string | URL | Request): URL {
  const raw = input instanceof Request ? input.url : String(input);
  const base = currentBaseURL();
  const url = base !== undefined ? new URL(raw, base) : new URL(raw);
  if (url.username !== "" || url.password !== "")
    throw new TypeError("URL contains credentials");
  return url;
}
function parseReferrer(value: unknown): string {
  const text = String(value);
  if (text === "") return "";
  if (text === "about:client") return "about:client";
  try {
    const base = currentBaseURL();
    return (base !== undefined ? new URL(text, base) : new URL(text)).href;
  } catch {
    throw new TypeError('Referrer "' + text + '" is not a valid URL.');
  }
}
function parseRequestMode(value: unknown): RequestMode {
  if (value === "navigate")
    throw new TypeError("Request constructor: invalid request mode navigate.");
  if (value === "cors" || value === "no-cors" || value === "same-origin")
    return value;
  throw new TypeError(
    "Request constructor: invalid request mode " + String(value) + ".",
  );
}
function parseRequestCache(value: unknown): RequestCache {
  if (
    value === "default" ||
    value === "no-store" ||
    value === "reload" ||
    value === "no-cache" ||
    value === "force-cache" ||
    value === "only-if-cached"
  )
    return value;
  throw new TypeError("Invalid cache mode");
}
function parseReferrerPolicy(value: unknown): ReferrerPolicy {
  if (
    value === "" ||
    value === "no-referrer" ||
    value === "no-referrer-when-downgrade" ||
    value === "same-origin" ||
    value === "origin" ||
    value === "strict-origin" ||
    value === "origin-when-cross-origin" ||
    value === "strict-origin-when-cross-origin" ||
    value === "unsafe-url"
  )
    return value;
  throw new TypeError("Invalid referrerPolicy");
}
export class Request extends Body {
  readonly #url: string;
  readonly #method: string;
  readonly #headers: Headers;
  readonly #signal: AbortSignal;
  readonly #redirect: Redirect;
  readonly #credentials: Credentials;
  readonly #mode: RequestMode;
  readonly #cache: RequestCache;
  readonly #destination: string;
  readonly #referrer: string;
  readonly #referrerPolicy: ReferrerPolicy;
  readonly #integrity: string;
  readonly #keepalive: boolean;
  readonly #duplex = "half";
  readonly #source: Source | null;
  constructor(
    input: string | URL | Request,
    init: RequestInit = {},
    clone?: ByteStream | null,
  ) {
    if (arguments.length < 1)
      requireArgs("Request constructor", arguments.length, 1);
    if (init !== undefined && init !== null && typeof init === "object") {
      const win: unknown = Reflect.get(init, "window");
      if (win !== undefined && win !== null) {
        throw new TypeError("RequestInit window must be null");
      }
      const prio: unknown = Reflect.get(init, "priority");
      if (
        prio !== undefined &&
        prio !== "high" &&
        prio !== "low" &&
        prio !== "auto"
      ) {
        throw new TypeError("Invalid RequestInit priority: " + String(prio));
      }
      const dup: unknown = Reflect.get(init, "duplex");
      if (dup !== undefined && dup !== "half") {
        throw new TypeError("Invalid RequestInit duplex: " + String(dup));
      }
    }
    const url = webURL(input);
    const previous = input instanceof Request ? input : null;
    const method = String(init.method ?? previous?.method ?? "GET");
    const upper = method.toUpperCase();
    if (!token.test(method) || ["CONNECT", "TRACE", "TRACK"].includes(upper))
      throw new TypeError("Invalid request method");
    const mode = parseRequestMode(init.mode ?? previous?.mode ?? "cors");
    if (
      mode === "no-cors" &&
      upper !== "GET" &&
      upper !== "HEAD" &&
      upper !== "POST"
    ) {
      throw new TypeError(
        "Request constructor: method " +
          method +
          " is not allowed in no-cors mode",
      );
    }
    const cache = parseRequestCache(init.cache ?? previous?.cache ?? "default");
    if (cache === "only-if-cached" && mode !== "same-origin")
      throw new TypeError(
        "'only-if-cached' can be set only with 'same-origin' mode",
      );
    const referrer =
      init.referrer !== undefined
        ? parseReferrer(init.referrer)
        : (previous?.referrer ?? "about:client");
    const referrerPolicy = parseReferrerPolicy(
      init.referrerPolicy ?? previous?.referrerPolicy ?? "",
    );
    const integrity =
      init.integrity !== undefined
        ? String(init.integrity)
        : (previous?.integrity ?? "");
    const keepalive =
      init.keepalive !== undefined
        ? Boolean(init.keepalive)
        : (previous?.keepalive ?? false);
    const destination = previous?.destination ?? "";
    const source =
      init.body == null && previous !== null
        ? previous.#source
        : bodySource(init.body);
    const redirect = init.redirect ?? previous?.redirect ?? "follow";
    if (!["follow", "error", "manual"].includes(redirect))
      throw new TypeError("Invalid redirect mode");
    const credentials =
      init.credentials ?? previous?.credentials ?? "same-origin";
    if (!["omit", "same-origin", "include"].includes(credentials))
      throw new TypeError("Invalid credentials mode");
    if (source !== null) {
      if (upper === "GET" || upper === "HEAD")
        throw new TypeError("GET and HEAD requests cannot have a body");
      if (previous === null && !source.replayable && init.duplex !== "half")
        throw new TypeError(
          "RequestInit: duplex option is required when sending a body.",
        );
    }
    const headers = Headers.setGuard(
      new Headers(),
      mode === "no-cors" ? "request-no-cors" : "request",
    );
    const initialHeaders = init.headers ?? previous?.headers;
    if (initialHeaders !== undefined) {
      const copy = new Headers(initialHeaders);
      for (const [k, v] of copy) headers.append(k, v);
    }
    if (source?.type != null && !headers.has("content-type"))
      headers.set("content-type", source.type);
    const signal = init.signal ?? previous?.signal;
    const derived =
      signal == null ? new AbortController().signal : AbortSignal.any([signal]);
    const lazyDirect =
      clone === undefined &&
      !(init.body == null && previous !== null) &&
      source?.readBytes !== undefined
        ? source
        : null;
    super(
      clone !== undefined
        ? clone
        : init.body == null && previous !== null
          ? Body.transfer(previous)
          : lazyDirect !== null
            ? null
            : (source?.stream() ?? null),
      lazyDirect,
    );
    this.#url = url.href;
    this.#method = ["DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"].includes(
      upper,
    )
      ? upper
      : method;
    this.#headers = headers;
    this.#signal = derived;
    this.#redirect = redirect;
    this.#credentials = credentials;
    this.#mode = mode;
    this.#cache = cache;
    this.#destination = destination;
    this.#referrer = referrer;
    this.#referrerPolicy = referrerPolicy;
    this.#integrity = integrity;
    this.#keepalive = keepalive;
    this.#source = source;
  }
  get url(): string {
    return this.#url;
  }
  get method(): string {
    return this.#method;
  }
  get headers(): Headers {
    return this.#headers;
  }
  get signal(): AbortSignal {
    return this.#signal;
  }
  get redirect(): Redirect {
    return this.#redirect;
  }
  get credentials(): Credentials {
    return this.#credentials;
  }
  get mode(): RequestMode {
    return this.#mode;
  }
  get cache(): RequestCache {
    return this.#cache;
  }
  get destination(): string {
    return this.#destination;
  }
  get referrer(): string {
    return this.#referrer;
  }
  get referrerPolicy(): ReferrerPolicy {
    return this.#referrerPolicy;
  }
  get integrity(): string {
    return this.#integrity;
  }
  get keepalive(): boolean {
    return this.#keepalive;
  }
  get isReloadNavigation(): boolean {
    return false;
  }
  get isHistoryNavigation(): boolean {
    return false;
  }
  get duplex(): string {
    return this.#duplex;
  }
  override _contentType(): string | null {
    return this.#headers.get("content-type");
  }
  clone(): Request {
    return new Request(this, {}, Body.cloneStream(this));
  }
  static source(request: Request): Source | null {
    return request.#source;
  }
}
defineStringTag(Request, "Request");
export interface ResponseInit {
  status?: number;
  statusText?: string;
  headers?: HeadersInit;
}
interface ResponseState extends ResponseInit {
  url: string;
  redirected: boolean;
  type: "basic" | "default" | "error";
  bytes: ByteStream | null;
  immutable: boolean;
}
export class Response extends Body {
  readonly #status: number;
  readonly #statusText: string;
  readonly #headers: Headers;
  readonly #url: string;
  readonly #redirected: boolean;
  readonly #type: "basic" | "default" | "error";
  constructor(
    body?: BodyInit | null,
    init: ResponseInit = {},
    state?: ResponseState,
  ) {
    const status =
      state === undefined
        ? toUint16(init.status ?? 200)
        : (state.status ?? 200);
    if (state === undefined && (status < 200 || status > 599))
      throw new RangeError("Invalid response status");
    const reason = statusTextOf(init.statusText ?? "");
    const source = state === undefined ? bodySource(body) : null;
    if (source !== null && [204, 205, 304].includes(status))
      throw new TypeError("Response status does not allow a body");
    const lazyDirect =
      state === undefined && source?.readBytes !== undefined ? source : null;
    super(
      state === undefined
        ? lazyDirect !== null
          ? null
          : (source?.stream() ?? null)
        : state.bytes,
      lazyDirect,
    );
    const headers = new Headers(state?.headers ?? init.headers);
    if (source?.type != null && !headers.has("content-type"))
      headers.set("content-type", source.type);
    this.#headers = state?.immutable ? Headers.immutable(headers) : headers;
    this.#status = status;
    this.#statusText = state?.statusText ?? reason;
    this.#url = state?.url ?? "";
    this.#redirected = state?.redirected ?? false;
    this.#type = state?.type ?? "default";
  }
  get status(): number {
    return this.#status;
  }
  get statusText(): string {
    return this.#statusText;
  }
  get headers(): Headers {
    return this.#headers;
  }
  get url(): string {
    return this.#url;
  }
  get redirected(): boolean {
    return this.#redirected;
  }
  get type(): "basic" | "default" | "error" {
    return this.#type;
  }
  override _contentType(): string | null {
    return this.#headers.get("content-type");
  }
  get ok(): boolean {
    return this.#status >= 200 && this.#status < 300;
  }
  clone(): Response {
    return new Response(
      null,
      {},
      {
        status: this.status,
        statusText: this.statusText,
        headers: this.headers,
        url: this.url,
        type: this.type,
        redirected: this.redirected,
        immutable: this.type !== "default" || frozenResponses.has(this),
        bytes: Body.cloneStream(this),
      },
    );
  }
  static error(): Response {
    return new Response(
      null,
      {},
      {
        status: 0,
        statusText: "",
        url: "",
        redirected: false,
        type: "error",
        bytes: null,
        immutable: true,
      },
    );
  }
  static json(value: unknown, init: ResponseInit = {}): Response {
    const json = JSON.stringify(value);
    if (json === undefined)
      throw new TypeError("Value is not JSON serializable");
    const headers = new Headers(init.headers);
    if (!headers.has("content-type"))
      headers.set("content-type", "application/json");
    return new Response(json, { ...init, headers });
  }
  static redirect(url: string | URL, status = 302): Response {
    const code = toUint16(status);
    if (![301, 302, 303, 307, 308].includes(code))
      throw new RangeError("Invalid status code " + String(code));
    const response = new Response(
      null,
      {},
      {
        status: code,
        url: "",
        redirected: false,
        type: "default",
        bytes: null,
        immutable: true,
        headers: {
          location: (() => {
            const base = currentBaseURL();
            return (
              base !== undefined
                ? new URL(String(url), base)
                : new URL(String(url))
            ).href;
          })(),
        },
      },
    );
    frozenResponses.add(response);
    return response;
  }
}
defineStringTag(Response, "Response");
const frozenResponses = new WeakSet<Response>();

// ---------------------------------------------------------------------------
// Blob Object URL store (`URL.createObjectURL` / `URL.revokeObjectURL`)
// ---------------------------------------------------------------------------

const blobUrlStore = new Map<string, Blob>();

function generateUuidV4(): string {
  const hex = "0123456789abcdef";
  const b = new Uint8Array(16);
  for (let i = 0; i < 16; i++) b[i] = (Math.random() * 256) | 0;
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  let out = "";
  for (let i = 0; i < 16; i++) {
    const v = b[i] ?? 0;
    if (i === 4 || i === 6 || i === 8 || i === 10) out += "-";
    out += (hex[v >> 4] ?? "0") + (hex[v & 0x0f] ?? "0");
  }
  return out;
}

function currentBlobOrigin(): string {
  const loc: unknown = Reflect.get(globalThis, "location");
  if (loc !== null && typeof loc === "object") {
    const origin: unknown = Reflect.get(loc, "origin");
    if (typeof origin === "string" && origin.length > 0 && origin !== "null") {
      return origin;
    }
  }
  return "nodedata";
}

export function resolveBlobURL(url: string): Blob | undefined {
  return blobUrlStore.get(url);
}

if (typeof URL === "function") {
  if (typeof Reflect.get(URL, "createObjectURL") !== "function") {
    Object.defineProperty(URL, "createObjectURL", {
      value(obj: unknown): string {
        if (!(obj instanceof Blob)) {
          throw codedError(
            new TypeError('The "obj" argument must be an instance of Blob.'),
            "ERR_INVALID_ARG_TYPE",
          );
        }
        const url = "blob:" + currentBlobOrigin() + "/" + generateUuidV4();
        blobUrlStore.set(url, obj);
        return url;
      },
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  if (typeof Reflect.get(URL, "revokeObjectURL") !== "function") {
    Object.defineProperty(URL, "revokeObjectURL", {
      value(...args: unknown[]): void {
        if (args.length < 1) {
          throw codedError(
            new TypeError('The "id" argument must be specified'),
            "ERR_MISSING_ARGS",
          );
        }
        blobUrlStore.delete(String(args[0]));
      },
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
}
Object.defineProperty(globalThis, Symbol.for("tint.web.resolveBlobURL"), {
  value(url: unknown): Blob | undefined {
    return typeof url === "string" ? resolveBlobURL(url) : undefined;
  },
  writable: true,
  enumerable: false,
  configurable: true,
});

// ---------------------------------------------------------------------------
// Navigator (WinterTC / Node.js v21+ global)
// ---------------------------------------------------------------------------
let navigatorConstructAllowed = false;
export class Navigator {
  constructor() {
    if (!navigatorConstructAllowed) {
      throw new TypeError("Illegal constructor");
    }
  }
  get hardwareConcurrency(): number {
    return 4;
  }
  get userAgent(): string {
    return "Node.js/26";
  }
  get language(): string {
    return "en-US";
  }
  get languages(): readonly string[] {
    return Object.freeze(["en-US"]);
  }
  get platform(): string {
    return "MacIntel";
  }
}
defineStringTag(Navigator, "Navigator");
navigatorConstructAllowed = true;
export const navigator: Navigator = new Navigator();
navigatorConstructAllowed = false;

// ---------------------------------------------------------------------------
// FileReader (W3C File API)
// ---------------------------------------------------------------------------

type FileReaderHandler = ((ev: Event) => void) | null;

function createProgressEvent(
  type: string,
  loaded: number,
  total: number,
  lengthComputable: boolean,
): Event {
  const ev = new Event(type);
  Object.defineProperty(ev, "loaded", { value: loaded, enumerable: true });
  Object.defineProperty(ev, "total", { value: total, enumerable: true });
  Object.defineProperty(ev, "lengthComputable", {
    value: lengthComputable,
    enumerable: true,
  });
  return ev;
}

function decodeBlobTextForFileReader(
  raw: Uint8Array,
  blobType: string,
  explicitEncoding: string | undefined,
): string {
  // 1. BOM sniffing takes precedence per File API / Encoding standard.
  if (
    raw.byteLength >= 3 &&
    raw[0] === 0xef &&
    raw[1] === 0xbb &&
    raw[2] === 0xbf
  ) {
    return new TextDecoder("utf-8").decode(raw);
  }
  if (raw.byteLength >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(raw);
  }
  if (raw.byteLength >= 2 && raw[0] === 0xff && raw[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(raw);
  }
  // 2. Explicit encoding label if valid.
  if (explicitEncoding !== undefined) {
    try {
      return new TextDecoder(explicitEncoding).decode(raw);
    } catch {
      // Fall through to Blob type charset / UTF-8.
    }
  }
  // 3. Blob type MIME `charset` parameter if valid.
  if (blobType.length > 0) {
    const parsed = parseMimeType(blobType);
    const charset = parsed?.params.get("charset");
    if (charset !== undefined && charset.length > 0) {
      try {
        return new TextDecoder(charset).decode(raw);
      } catch {
        // Fall through to UTF-8.
      }
    }
  }
  // 4. Default UTF-8.
  return new TextDecoder("utf-8").decode(raw);
}

export class FileReader extends EventTarget {
  static readonly EMPTY = 0;
  static readonly LOADING = 1;
  static readonly DONE = 2;
  readonly EMPTY = 0;
  readonly LOADING = 1;
  readonly DONE = 2;

  #readyState = 0;
  #result: string | ArrayBuffer | null = null;
  #error: DOMException | null = null;
  #opId = 0;
  #handlers: Record<string, FileReaderHandler> = {
    loadstart: null,
    progress: null,
    load: null,
    abort: null,
    error: null,
    loadend: null,
  };

  get readyState(): number {
    return this.#readyState;
  }
  get result(): string | ArrayBuffer | null {
    return this.#result;
  }
  get error(): DOMException | null {
    return this.#error;
  }

  #getHandler(name: string): FileReaderHandler {
    return this.#handlers[name] ?? null;
  }
  #setHandler(name: string, fn: FileReaderHandler): void {
    const prev = this.#handlers[name] ?? null;
    if (prev !== null) {
      this.removeEventListener(name, prev);
      this.#handlers[name] = null;
    }
    if (typeof fn === "function") {
      this.#handlers[name] = fn;
      this.addEventListener(name, fn);
    }
  }

  get onloadstart(): FileReaderHandler {
    return this.#getHandler("loadstart");
  }
  set onloadstart(fn: FileReaderHandler) {
    this.#setHandler("loadstart", fn);
  }
  get onprogress(): FileReaderHandler {
    return this.#getHandler("progress");
  }
  set onprogress(fn: FileReaderHandler) {
    this.#setHandler("progress", fn);
  }
  get onload(): FileReaderHandler {
    return this.#getHandler("load");
  }
  set onload(fn: FileReaderHandler) {
    this.#setHandler("load", fn);
  }
  get onabort(): FileReaderHandler {
    return this.#getHandler("abort");
  }
  set onabort(fn: FileReaderHandler) {
    this.#setHandler("abort", fn);
  }
  get onerror(): FileReaderHandler {
    return this.#getHandler("error");
  }
  set onerror(fn: FileReaderHandler) {
    this.#setHandler("error", fn);
  }
  get onloadend(): FileReaderHandler {
    return this.#getHandler("loadend");
  }
  set onloadend(fn: FileReaderHandler) {
    this.#setHandler("loadend", fn);
  }

  #startRead(
    blob: unknown,
    mode: "arrayBuffer" | "binaryString" | "text" | "dataURL",
    encoding?: string,
  ): void {
    if (!(blob instanceof Blob)) {
      throw new TypeError(
        "Failed to execute read on 'FileReader': parameter 1 is not of type 'Blob'.",
      );
    }
    if (this.#readyState === 1) {
      throw new DOMException(
        "Failed to read from 'FileReader': The object is already busy reading Blobs.",
        "InvalidStateError",
      );
    }
    this.#readyState = 1;
    this.#result = null;
    this.#error = null;
    const opId = ++this.#opId;
    const raw = Blob.copyBytes(blob);
    const blobType = blob.type;
    const total = raw.byteLength;

    setImmediate((): void => {
      if (this.#opId !== opId) return;
      this.dispatchEvent(createProgressEvent("loadstart", 0, total, true));
      if (this.#opId !== opId) return;
      setImmediate((): void => {
        if (this.#opId !== opId) return;
        const finishLoad = (): void => {
          if (this.#opId !== opId) return;
          let decoded: string | ArrayBuffer;
          if (mode === "arrayBuffer") {
            decoded =
              raw.buffer instanceof ArrayBuffer &&
              raw.byteOffset === 0 &&
              raw.byteLength === raw.buffer.byteLength
                ? raw.buffer
                : new Uint8Array(raw).buffer;
          } else if (mode === "binaryString") {
            let s = "";
            for (let i = 0; i < raw.byteLength; i++) {
              s += String.fromCharCode(raw[i] ?? 0);
            }
            decoded = s;
          } else if (mode === "dataURL") {
            const mime =
              blobType.length > 0 ? blobType : "application/octet-stream";
            decoded =
              "data:" + mime + ";base64," + Buffer.from(raw).toString("base64");
          } else {
            decoded = decodeBlobTextForFileReader(raw, blobType, encoding);
          }
          this.#readyState = 2;
          this.#result = decoded;
          this.dispatchEvent(createProgressEvent("load", total, total, true));
          if (this.#opId !== opId) return;
          setImmediate((): void => {
            if (this.#opId !== opId) return;
            this.dispatchEvent(
              createProgressEvent("loadend", total, total, true),
            );
          });
        };
        if (total > 0) {
          this.dispatchEvent(
            createProgressEvent("progress", total, total, true),
          );
          if (this.#opId !== opId) return;
          setImmediate(finishLoad);
        } else {
          finishLoad();
        }
      });
    });
  }

  readAsArrayBuffer(blob: Blob): void {
    this.#startRead(blob, "arrayBuffer");
  }
  readAsBinaryString(blob: Blob): void {
    this.#startRead(blob, "binaryString");
  }
  readAsText(blob: Blob, encoding?: string): void {
    this.#startRead(
      blob,
      "text",
      encoding === undefined ? undefined : String(encoding),
    );
  }
  readAsDataURL(blob: Blob): void {
    this.#startRead(blob, "dataURL");
  }

  abort(): void {
    if (this.#readyState === 0 || this.#readyState === 2) {
      this.#result = null;
      return;
    }
    const abortOpId = ++this.#opId;
    this.#readyState = 2;
    this.#result = null;
    this.dispatchEvent(createProgressEvent("abort", 0, 0, false));
    if (this.#opId !== abortOpId) return;
    this.dispatchEvent(createProgressEvent("loadend", 0, 0, false));
  }
}
defineStringTag(FileReader, "FileReader");

function markUncloneablePlatform(ctor: { readonly prototype: object }): void {
  Object.defineProperty(ctor.prototype, cloneExportSymbol, {
    value: (): readonly [string, string, Uint8Array] => [
      "uncloneable",
      "",
      new Uint8Array(0),
    ],
    writable: false,
    enumerable: false,
    configurable: true,
  });
}
markUncloneablePlatform(Headers);
markUncloneablePlatform(FormData);
markUncloneablePlatform(Request);
markUncloneablePlatform(Response);
markUncloneablePlatform(FileReader);

const storageSymbol = Symbol("tint.web.storage");

export class Storage {
  #map = new Map<string, string>();

  constructor(token?: symbol) {
    if (token !== storageSymbol) {
      throw new TypeError("Illegal constructor");
    }
  }

  get length(): number {
    return this.#map.size;
  }

  key(index: number): string | null {
    const idx = Math.trunc(Number(index));
    if (!Number.isFinite(idx) || idx < 0 || idx >= this.#map.size) return null;
    let i = 0;
    for (const k of this.#map.keys()) {
      if (i === idx) return k;
      i++;
    }
    return null;
  }

  getItem(keyName: string): string | null {
    const key = String(keyName);
    const value = this.#map.get(key);
    return value === undefined ? null : value;
  }

  setItem(keyName: string, keyValue: string): void {
    this.#map.set(String(keyName), String(keyValue));
  }

  removeItem(keyName: string): void {
    this.#map.delete(String(keyName));
  }

  clear(): void {
    this.#map.clear();
  }
}
defineStringTag(Storage, "Storage");
markUncloneablePlatform(Storage);

function createStorageProxy(): Storage {
  const target = new Storage(storageSymbol);
  return new Proxy(target, {
    get(obj, prop, receiver): unknown {
      if (typeof prop === "symbol" || prop in obj) {
        const val: unknown = Reflect.get(obj, prop, obj);
        return typeof val === "function" ? val.bind(obj) : val;
      }
      const item = obj.getItem(prop);
      return item === null ? undefined : item;
    },
    set(obj, prop, value): boolean {
      if (typeof prop === "symbol") return Reflect.set(obj, prop, value);
      if (prop in obj) return false;
      obj.setItem(prop, String(value));
      return true;
    },
    deleteProperty(obj, prop): boolean {
      if (typeof prop === "symbol") return Reflect.deleteProperty(obj, prop);
      if (prop in obj) return true;
      obj.removeItem(prop);
      return true;
    },
    has(obj, prop): boolean {
      if (typeof prop === "symbol" || prop in obj)
        return Reflect.has(obj, prop);
      return obj.getItem(prop) !== null;
    },
    ownKeys(obj): (string | symbol)[] {
      const keys: string[] = [];
      for (let i = 0; i < obj.length; i++) {
        const k = obj.key(i);
        if (k !== null) keys.push(k);
      }
      return keys;
    },
    getOwnPropertyDescriptor(obj, prop): PropertyDescriptor | undefined {
      if (typeof prop === "symbol") {
        return Reflect.getOwnPropertyDescriptor(obj, prop);
      }
      const val = obj.getItem(prop);
      if (val === null) return undefined;
      return {
        value: val,
        writable: true,
        enumerable: true,
        configurable: true,
      };
    },
  });
}

export const localStorage: Storage = createStorageProxy();
export const sessionStorage: Storage = createStorageProxy();
