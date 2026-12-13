import { Buffer } from "node:buffer";
import { request as httpRequest } from "./http-client.ts";
import { request as httpsRequest } from "./https.ts";
import { addAbortListener } from "./events.ts";
import { channel } from "./diagnostics-channel.ts";
import { codedError } from "./coded-errors.ts";
import { performance } from "./perf-hooks.ts";
import { ReadableStream } from "./stream-web-core.ts";
import { isReadableStreamDisturbed } from "./stream-web-disturbance.ts";
import { Socket } from "./net.ts";
import {
  Transform,
  type Completion,
  type TransformCallback,
} from "./stream.ts";
import {
  constants as zlibConstants,
  createBrotliDecompress,
  createGunzip,
  createInflate,
  createInflateRaw,
  type ZlibBase,
} from "./zlib-public.ts";

const token = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const cloneExportSymbol = Symbol.for("tint.web.cloneExport");
const cloneBlobSymbol = Symbol.for("tint.web.cloneBlob");
const cloneFileSymbol = Symbol.for("tint.web.cloneFile");
const defaultUserAgent = "node";

const undiciRequestCreate = channel("undici:request:create");
const undiciRequestBodyChunkSent = channel("undici:request:bodyChunkSent");
const undiciRequestBodySent = channel("undici:request:bodySent");
const undiciRequestHeaders = channel("undici:request:headers");
const undiciRequestBodyChunkReceived = channel(
  "undici:request:bodyChunkReceived",
);
const undiciRequestTrailers = channel("undici:request:trailers");
const undiciRequestError = channel("undici:request:error");
const undiciClientBeforeConnect = channel("undici:client:beforeConnect");
const undiciClientConnected = channel("undici:client:connected");
const undiciClientConnectError = channel("undici:client:connectError");
const undiciClientSendHeaders = channel("undici:client:sendHeaders");

interface UndiciRequestInfo {
  readonly origin: string;
  readonly method: string;
  readonly path: string;
  readonly headers: string[];
  addHeader(name: string, value: string): void;
}

function hasUndiciRequestSubscribers(): boolean {
  return (
    undiciRequestCreate.hasSubscribers ||
    undiciRequestBodyChunkSent.hasSubscribers ||
    undiciRequestBodySent.hasSubscribers ||
    undiciRequestHeaders.hasSubscribers ||
    undiciRequestBodyChunkReceived.hasSubscribers ||
    undiciRequestTrailers.hasSubscribers ||
    undiciRequestError.hasSubscribers ||
    undiciClientSendHeaders.hasSubscribers
  );
}

function hasUndiciConnectSubscribers(): boolean {
  return (
    undiciClientBeforeConnect.hasSubscribers ||
    undiciClientConnected.hasSubscribers ||
    undiciClientConnectError.hasSubscribers
  );
}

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
function nameOf(input: unknown): string {
  const raw = toByteString(input);
  if (!token.test(raw)) throw new TypeError("Invalid header name");
  return raw.toLowerCase();
}
function valueOf(input: unknown): string {
  const raw = toByteString(input);
  const value = raw.replace(/^[\t\r\n ]+|[\t\r\n ]+$/g, "");
  for (let i = 0; i < value.length; i++) {
    const byte = value.charCodeAt(i);
    if (byte === 0 || byte === 10 || byte === 13)
      throw new TypeError("Invalid header value");
  }
  return value;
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
type Entry = [string, string];
export type HeadersInit =
  Headers | Iterable<readonly string[]> | Record<string, string>;
export class Headers implements Iterable<Entry> {
  readonly #entries = new Map<string, string[]>();
  #immutable = false;
  constructor(init?: HeadersInit) {
    if (init === undefined) return;
    if (typeof init !== "object" || init === null)
      throw new TypeError(
        "Headers constructor: Argument 1 cannot be converted to a sequence or record.",
      );
    if (isIterableObject(init)) {
      for (const pair of init) {
        if (!isIterableObject(pair))
          throw new TypeError("Expected a header name and value");
        const items = Array.from(pair);
        if (items.length !== 2)
          throw new TypeError("Expected a header name and value");
        this.append(String(items[0]), String(items[1]));
      }
    } else {
      for (const name of Object.keys(init))
        this.append(name, String(Reflect.get(init, name)));
    }
  }
  #requireMutable(): void {
    if (this.#immutable) throw new TypeError("immutable");
  }
  append(name: string, value: string): void {
    requireArgs("Headers.append", arguments.length, 2);
    const key = nameOf(name);
    const field = valueOf(value);
    this.#requireMutable();
    const current = this.#entries.get(key);
    if (current === undefined) this.#entries.set(key, [field]);
    else current.push(field);
  }
  set(name: string, value: string): void {
    requireArgs("Headers.set", arguments.length, 2);
    const key = nameOf(name);
    const field = valueOf(value);
    this.#requireMutable();
    this.#entries.set(key, [field]);
  }
  delete(name: string): void {
    requireArgs("Headers.delete", arguments.length, 1);
    const key = nameOf(name);
    this.#requireMutable();
    this.#entries.delete(key);
  }
  has(name: string): boolean {
    requireArgs("Headers.has", arguments.length, 1);
    return this.#entries.has(nameOf(name));
  }
  get(name: string): string | null {
    requireArgs("Headers.get", arguments.length, 1);
    return this.#entries.get(nameOf(name))?.join(", ") ?? null;
  }
  getSetCookie(): string[] {
    return this.#entries.get("set-cookie")?.slice() ?? [];
  }
  #valuePairs(): Entry[] {
    const pairs: Entry[] = [];
    for (const key of Array.from(this.#entries.keys()).sort()) {
      const fields = this.#entries.get(key) ?? [];
      if (key === "set-cookie") {
        for (const field of fields) pairs.push([key, field]);
      } else {
        pairs.push([key, fields.join(", ")]);
      }
    }
    return pairs;
  }
  *entries(): IterableIterator<Entry> {
    for (let index = 0; ; index++) {
      const pairs = this.#valuePairs();
      if (index >= pairs.length) return;
      const pair = pairs[index];
      if (pair !== undefined) yield pair;
    }
  }
  *keys(): IterableIterator<string> {
    for (const [key] of this) yield key;
  }
  *values(): IterableIterator<string> {
    for (const [, value] of this) yield value;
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
    headers.#immutable = true;
    return headers;
  }
}
defineStringTag(Headers, "Headers");

function bytes(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  return input instanceof ArrayBuffer
    ? new Uint8Array(input.slice(0))
    : new Uint8Array(input.buffer, input.byteOffset, input.byteLength).slice();
}

const blobChunkSize = 65536;
let pendingBlobParts:
  { readonly parts: readonly Uint8Array[]; readonly size: number } | undefined =
  undefined;

export class Blob {
  readonly #parts: readonly Uint8Array[];
  readonly #size: number;
  readonly type: string;
  constructor(
    parts: Iterable<Blob | ArrayBuffer | ArrayBufferView | string> = [],
    options: { type?: string } = {},
  ) {
    const adopted = pendingBlobParts;
    if (adopted !== undefined) {
      pendingBlobParts = undefined;
      this.#parts = adopted.parts;
      this.#size = adopted.size;
    } else {
      if (parts !== undefined && !isIterableObject(parts))
        throw codedError(
          new TypeError('The "sources" argument must be a sequence.'),
          "ERR_INVALID_ARG_TYPE",
        );
      const data: Uint8Array[] = [];
      let size = 0;
      for (const value of parts) {
        if (value instanceof Blob) {
          for (const part of value.#parts) {
            data.push(part);
            size += part.byteLength;
          }
        } else {
          const chunk =
            value instanceof ArrayBuffer || ArrayBuffer.isView(value)
              ? bytes(value)
              : new TextEncoder().encode(String(value));
          if (chunk.byteLength !== 0) {
            data.push(chunk);
            size += chunk.byteLength;
          }
        }
      }
      this.#parts = data;
      this.#size = size;
    }
    if (
      options !== undefined &&
      options !== null &&
      typeof options !== "object"
    )
      throw codedError(
        new TypeError('The "options" argument must be of type object.'),
        "ERR_INVALID_ARG_TYPE",
      );
    const type = String(options?.type ?? "");
    this.type = /^[\x20-\x7e]*$/.test(type) ? type.toLowerCase() : "";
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
  slice(start = 0, end = this.#size, type = ""): Blob {
    const size = this.#size;
    const from = start < 0 ? Math.max(size + start, 0) : Math.min(start, size);
    const to = end < 0 ? Math.max(size + end, 0) : Math.min(end, size);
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
    pendingBlobParts = { parts: sliced, size: span };
    try {
      return new Blob([], { type });
    } finally {
      pendingBlobParts = undefined;
    }
  }
  stream(): ReadableStream<Uint8Array> {
    return streamFromParts(this.#parts);
  }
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

type ByteStream = ReadableStream<Uint8Array>;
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
function streamFromBytes(data: Uint8Array): ByteStream {
  return new ReadableStream({
    start(controller) {
      if (data.length !== 0) controller.enqueue(data);
      controller.close();
    },
  });
}
function streamFromParts(parts: readonly Uint8Array[]): ByteStream {
  let partIndex = 0;
  let partOffset = 0;
  return new ReadableStream({
    pull(controller) {
      while (partIndex < parts.length) {
        const part = parts[partIndex];
        if (part === undefined || partOffset >= part.byteLength) {
          partIndex++;
          partOffset = 0;
          continue;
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
  return {
    type: "multipart/form-data; boundary=" + boundary,
    length,
    replayable: true,
    stream: () => {
      let index = 0;
      return new ReadableStream({
        async pull(controller) {
          const part = parts[index++];
          if (part === undefined) controller.close();
          else
            controller.enqueue(
              part instanceof File ? await part.bytes() : part.slice(),
            );
        },
      });
    },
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
          pending[1].push(chunk.slice());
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
function parseMimeType(input: string): ParsedMime | null {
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
class Body {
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
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        if (!(item.value instanceof Uint8Array))
          throw new TypeError("Expected body bytes");
        chunks.push(item.value);
      }
    } finally {
      reader.releaseLock();
    }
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
      const params = new URLSearchParams(new TextDecoder().decode(data));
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
type RequestMode = "cors" | "no-cors" | "same-origin" | "navigate";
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
}
function webURL(input: string | URL | Request): URL {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.username !== "" || url.password !== "")
    throw new TypeError("URL contains credentials");
  return url;
}
function parseReferrer(value: unknown): string {
  const text = String(value);
  if (text === "") return "";
  if (text === "about:client") return "about:client";
  try {
    return new URL(text).href;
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
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly signal: AbortSignal;
  readonly redirect: Redirect;
  readonly credentials: Credentials;
  readonly mode: RequestMode;
  readonly cache: RequestCache;
  readonly destination: string;
  readonly referrer: string;
  readonly referrerPolicy: ReferrerPolicy;
  readonly integrity: string;
  readonly keepalive: boolean;
  readonly duplex = "half";
  readonly #source: Source | null;
  constructor(
    input: string | URL | Request,
    init: RequestInit = {},
    clone?: ByteStream | null,
  ) {
    if (arguments.length < 1)
      requireArgs("Request constructor", arguments.length, 1);
    const url = webURL(input);
    const previous = input instanceof Request ? input : null;
    const method = String(init.method ?? previous?.method ?? "GET");
    const upper = method.toUpperCase();
    if (!token.test(method) || ["CONNECT", "TRACE", "TRACK"].includes(upper))
      throw new TypeError("Invalid request method");
    const mode = parseRequestMode(init.mode ?? previous?.mode ?? "cors");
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
    const headers = new Headers(init.headers ?? previous?.headers);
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
    this.url = url.href;
    this.method = ["DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"].includes(
      upper,
    )
      ? upper
      : method;
    this.headers = headers;
    this.signal = derived;
    this.redirect = redirect;
    this.credentials = credentials;
    this.mode = mode;
    this.cache = cache;
    this.destination = destination;
    this.referrer = referrer;
    this.referrerPolicy = referrerPolicy;
    this.integrity = integrity;
    this.keepalive = keepalive;
    this.#source = source;
  }
  override _contentType(): string | null {
    return this.headers.get("content-type");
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
  readonly status: number;
  readonly statusText: string;
  readonly headers: Headers;
  readonly url: string;
  readonly redirected: boolean;
  readonly type: "basic" | "default" | "error";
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
    this.headers = state?.immutable ? Headers.immutable(headers) : headers;
    this.status = status;
    this.statusText = state?.statusText ?? reason;
    this.url = state?.url ?? "";
    this.redirected = state?.redirected ?? false;
    this.type = state?.type ?? "default";
  }
  override _contentType(): string | null {
    return this.headers.get("content-type");
  }
  get ok(): boolean {
    return this.status >= 200 && this.status < 300;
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
        headers: { location: new URL(String(url)).href },
      },
    );
    frozenResponses.add(response);
    return response;
  }
}
defineStringTag(Response, "Response");
const frozenResponses = new WeakSet<Response>();

type SupportedContentCoding = "gzip" | "deflate" | "br";
function parseContentCodings(header: string | null): string[] {
  if (header === null) return [];
  const codings: string[] = [];
  for (const part of header.split(",")) {
    const coding = part.trim().toLowerCase();
    if (coding !== "") codings.push(coding);
  }
  return codings;
}
// Keep decoding selection narrow so future Zstd and chained codings extend
// cleanly here while unknown codings pass the wire body through.
function selectContentDecoder(
  header: string | null,
): SupportedContentCoding | null {
  const codings = parseContentCodings(header);
  if (codings.length !== 1) return null;
  const coding = codings[0];
  if (coding === "gzip" || coding === "x-gzip") return "gzip";
  if (coding === "deflate") return "deflate";
  if (coding === "br") return "br";
  return null;
}
// Streaming deflate decoder matching Node/undici: inspects the first wire byte
// lazily to pick zlib-wrapped inflate ((b0 & 0x0f) === 0x08) vs raw deflate
// without buffering the full response body, handling headers split across chunks.
class DeflateDecoder extends Transform {
  #inner: ZlibBase | null = null;
  #pending: TransformCallback | null = null;
  #flushCallback: TransformCallback | null = null;
  #failed: Error | null = null;

  #finishPending(error?: Error | null): void {
    const pending = this.#pending;
    const flush = this.#flushCallback;
    this.#pending = null;
    this.#flushCallback = null;
    if (pending !== null) pending(error ?? null);
    else if (flush !== null) flush(error ?? null);
  }

  #ensureInner(firstByte: number): ZlibBase {
    if (this.#inner !== null) return this.#inner;
    const options = {
      flush: zlibConstants.Z_SYNC_FLUSH,
      finishFlush: zlibConstants.Z_SYNC_FLUSH,
    };
    const inner: ZlibBase =
      (firstByte & 0x0f) === 0x08
        ? createInflate(options)
        : createInflateRaw(options);
    this.#inner = inner;
    inner.on("data", (piece: unknown) => {
      if (
        !this.destroyed &&
        piece instanceof Uint8Array &&
        piece.byteLength > 0
      )
        this.push(piece);
    });
    inner.once("error", (error: unknown) => {
      const normalized =
        error instanceof Error ? error : new Error(String(error));
      this.#failed = normalized;
      if (this.#pending !== null || this.#flushCallback !== null) {
        this.#finishPending(normalized);
      } else if (!this.destroyed) {
        this.destroy(normalized);
      }
    });
    inner.once("end", () => {
      const flush = this.#flushCallback;
      if (flush !== null) {
        this.#flushCallback = null;
        flush(this.#failed);
      }
    });
    return inner;
  }

  override _transform(
    chunk: unknown,
    _encoding: string | undefined,
    callback: TransformCallback,
  ): void {
    if (this.#failed !== null) {
      callback(this.#failed);
      return;
    }
    const bytes =
      chunk instanceof Uint8Array
        ? chunk
        : typeof chunk === "string"
          ? new TextEncoder().encode(chunk)
          : null;
    if (bytes === null) {
      callback(new TypeError("Expected HTTP response bytes"));
      return;
    }
    if (bytes.byteLength === 0) {
      callback();
      return;
    }
    const inner = this.#ensureInner(bytes[0] ?? 0);
    this.#pending = callback;
    inner.write(bytes, (error?: Error | null) => {
      const done = this.#pending;
      if (done === null) return;
      this.#pending = null;
      done(error ?? this.#failed);
    });
  }

  override _flush(callback: TransformCallback): void {
    if (this.#failed !== null) {
      callback(this.#failed);
      return;
    }
    const inner = this.#inner;
    if (inner === null || inner.readableEnded) {
      callback();
      return;
    }
    this.#flushCallback = callback;
    inner.end();
  }

  override _destroy(error: Error | null, callback: Completion): void {
    this.#pending = null;
    this.#flushCallback = null;
    const inner = this.#inner;
    this.#inner = null;
    if (inner !== null && !inner.destroyed) inner.destroy();
    callback(error);
  }
}
function createContentDecoder(coding: SupportedContentCoding): Transform {
  if (coding === "gzip")
    return createGunzip({
      flush: zlibConstants.Z_SYNC_FLUSH,
      finishFlush: zlibConstants.Z_SYNC_FLUSH,
    });
  if (coding === "deflate") return new DeflateDecoder();
  if (coding === "br")
    return createBrotliDecompress({
      flush: zlibConstants.BROTLI_OPERATION_FLUSH,
      finishFlush: zlibConstants.BROTLI_OPERATION_FLUSH,
    });
  throw new TypeError("Unsupported content coding");
}
function failure(cause?: unknown): TypeError {
  return cause === undefined
    ? new TypeError("fetch failed")
    : new TypeError("fetch failed", { cause });
}
function hexDigit(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}
function percentDecodeBytes(input: string): Uint8Array {
  const utf8 = new TextEncoder().encode(input);
  const out = new Uint8Array(utf8.byteLength);
  let write = 0;
  for (let i = 0; i < utf8.byteLength; i++) {
    const b = utf8[i] ?? 0;
    if (b === 37 && i + 2 < utf8.byteLength) {
      const hi = hexDigit(utf8[i + 1] ?? 0);
      const lo = hexDigit(utf8[i + 2] ?? 0);
      if (hi >= 0 && lo >= 0) {
        out[write++] = (hi << 4) | lo;
        i += 2;
        continue;
      }
    }
    out[write++] = b;
  }
  return write === out.byteLength ? out : out.subarray(0, write).slice();
}
function base64Value(code: number): number {
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 71;
  if (code >= 48 && code <= 57) return code + 4;
  if (code === 43) return 62;
  if (code === 47) return 63;
  return -1;
}
function forgivingBase64Decode(input: Uint8Array): Uint8Array | null {
  const clean: number[] = [];
  for (let i = 0; i < input.byteLength; i++) {
    const b = input[i] ?? 0;
    if (b === 9 || b === 10 || b === 12 || b === 13 || b === 32) continue;
    clean.push(b);
  }
  let len = clean.length;
  if (len % 4 === 0) {
    if (len > 0 && clean[len - 1] === 61) len--;
    if (len > 0 && clean[len - 1] === 61) len--;
  }
  if (len % 4 === 1) return null;
  const outLen = Math.floor((len * 3) / 4);
  const out = new Uint8Array(outLen);
  let write = 0;
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < len; i++) {
    const val = base64Value(clean[i] ?? 0);
    if (val < 0) return null;
    buffer = (buffer << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[write++] = (buffer >>> bits) & 255;
    }
  }
  return out;
}
function fetchDataUrl(url: URL, redirected: boolean): Response {
  const endpoint = new URL(url.href);
  endpoint.hash = "";
  const input = endpoint.href.slice(5);
  const comma = input.indexOf(",");
  if (comma < 0) throw failure(new Error("failed to fetch the data URL"));
  let mimeRaw = input
    .slice(0, comma)
    .replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "");
  const bodyRaw = input.slice(comma + 1);
  let isBase64 = false;
  const base64Match = /;[\t\n\f\r ]*base64$/i.exec(mimeRaw);
  if (base64Match !== null) {
    isBase64 = true;
    mimeRaw = mimeRaw.slice(0, base64Match.index);
  }
  if (mimeRaw.startsWith(";")) mimeRaw = "text/plain" + mimeRaw;
  const parsedMime = mimeRaw === "" ? null : parseMimeType(mimeRaw);
  const contentType =
    parsedMime !== null ? parsedMime.serialized : "text/plain;charset=US-ASCII";
  const percentDecoded = percentDecodeBytes(bodyRaw);
  const decoded = isBase64
    ? forgivingBase64Decode(percentDecoded)
    : percentDecoded;
  if (decoded === null)
    throw failure(new Error("failed to fetch the data URL"));
  return new Response(
    null,
    {},
    {
      status: 200,
      statusText: "OK",
      headers: [["content-type", contentType]],
      url: endpoint.href,
      redirected,
      type: "basic",
      bytes: streamFromBytes(decoded),
      immutable: true,
    },
  );
}
function mapTerminatedCause(error: unknown): unknown {
  if (error instanceof Error) {
    const code = Reflect.get(error, "code");
    if (
      code === "ERR_STREAM_PREMATURE_CLOSE" ||
      (code === "ECONNRESET" && error.message === "aborted")
    ) {
      const socketErr = new Error("other side closed");
      socketErr.name = "SocketError";
      return Object.assign(socketErr, { code: "UND_ERR_SOCKET" });
    }
  }
  return error;
}
interface FetchTimingTracker {
  readonly requestedUrl: string;
  readonly startTime: number;
  redirectStartTime: number;
  redirectEndTime: number;
  postRedirectStartTime: number;
  recorded: boolean;
}
function recordFetchResourceTiming(
  tracker: FetchTimingTracker,
  requestStart: number,
  responseStart: number,
  encodedBodySize: number,
  decodedBodySize: number,
  status: number,
  contentType: string,
  contentEncoding: string,
  secure: boolean,
): void {
  if (tracker.recorded) return;
  tracker.recorded = true;
  const endTime = performance.now();
  performance.markResourceTiming(
    {
      startTime: tracker.startTime,
      endTime,
      redirectStartTime: tracker.redirectStartTime,
      redirectEndTime: tracker.redirectEndTime,
      postRedirectStartTime: tracker.postRedirectStartTime,
      finalServiceWorkerStartTime: 0,
      finalNetworkRequestStartTime: requestStart,
      finalNetworkResponseStartTime: responseStart,
      firstInterimResponseStartTime: 0,
      encodedBodySize,
      decodedBodySize,
      finalConnectionTimingInfo: {
        domainLookupStartTime: tracker.postRedirectStartTime,
        domainLookupEndTime: tracker.postRedirectStartTime,
        connectionStartTime: tracker.postRedirectStartTime,
        connectionEndTime: tracker.postRedirectStartTime,
        secureConnectionStartTime: secure ? tracker.postRedirectStartTime : 0,
      },
    },
    tracker.requestedUrl,
    "fetch",
    globalThis,
    "",
    {
      encodedBodySize,
      decodedBodySize,
      contentType,
      contentEncoding,
    },
    status,
    "",
  );
}
function dispatch(
  url: URL,
  method: string,
  headers: Headers,
  body: ByteStream | null,
  signal: AbortSignal,
  redirected: boolean,
  mode: RequestMode,
  timing: FetchTimingTracker,
  willFollowRedirect: (status: number, location: string | null) => boolean,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const requestStart = performance.now();
    const isSecure = url.protocol === "https:";
    const outgoing: Record<string, string | string[]> = Object.create(null);
    for (const [key, value] of headers) outgoing[key] = value;
    if (headers.has("set-cookie"))
      outgoing["set-cookie"] = headers.getSetCookie();
    if (!headers.has("accept")) outgoing["accept"] = "*/*";
    if (!headers.has("accept-language")) outgoing["accept-language"] = "*";
    if (!headers.has("sec-fetch-mode")) outgoing["sec-fetch-mode"] = mode;
    if (!headers.has("user-agent")) outgoing["user-agent"] = defaultUserAgent;
    const submit = url.protocol === "https:" ? httpsRequest : httpRequest;
    const trackRequest = hasUndiciRequestSubscribers();
    const trackConnect = hasUndiciConnectSubscribers();
    let undiciReq: UndiciRequestInfo | undefined = undefined;
    if (trackRequest) {
      const flatHeaders: string[] = [];
      for (const [k, v] of Object.entries(outgoing)) {
        if (Array.isArray(v)) {
          for (const item of v) flatHeaders.push(k, item);
        } else {
          flatHeaders.push(k, v);
        }
      }
      undiciReq = {
        origin: url.origin,
        method,
        path: url.pathname + url.search,
        headers: flatHeaders,
        addHeader(name: string, value: string): void {
          flatHeaders.push(name, value);
          const key = name.toLowerCase();
          const existing = outgoing[key];
          if (existing === undefined) outgoing[key] = value;
          else if (Array.isArray(existing)) existing.push(value);
          else outgoing[key] = [existing, value];
        },
      };
      if (undiciRequestCreate.hasSubscribers)
        undiciRequestCreate.publish({ request: undiciReq });
    }
    let connectParams:
      | {
          readonly host: string;
          readonly hostname: string;
          readonly protocol: string;
          readonly port: string;
          readonly servername: string | null;
          readonly localAddress: string | null;
        }
      | undefined = undefined;
    if (trackConnect) {
      connectParams = {
        host: url.host,
        hostname: url.hostname,
        protocol: url.protocol,
        port: url.port || (url.protocol === "https:" ? "443" : "80"),
        servername: url.protocol === "https:" ? url.hostname : null,
        localAddress: null,
      };
      if (undiciClientBeforeConnect.hasSubscribers)
        undiciClientBeforeConnect.publish({ connectParams });
    }
    const client = submit(
      url,
      { method, headers: outgoing, signal, _diagnostics: false },
      (incoming) => {
        const fields: Entry[] = [];
        for (let i = 0; i < incoming.rawHeaders.length; i += 2)
          fields.push([
            incoming.rawHeaders[i] ?? "",
            incoming.rawHeaders[i + 1] ?? "",
          ]);
        const responseHeaders = new Headers(fields);
        const status = incoming.statusCode ?? 0;
        const responseStart = performance.now();
        const isRedirectHop = willFollowRedirect(
          status,
          responseHeaders.get("location"),
        );
        const rawContentType = responseHeaders.get("content-type") ?? "";
        const rawContentEncoding =
          responseHeaders.get("content-encoding") ?? "";
        let encodedBytes = 0;
        let decodedBytes = 0;
        const emitResourceTiming = (): void => {
          if (isRedirectHop) return;
          recordFetchResourceTiming(
            timing,
            requestStart,
            responseStart,
            encodedBytes,
            decodedBytes,
            status,
            rawContentType,
            rawContentEncoding,
            isSecure,
          );
        };
        if (undiciReq !== undefined && undiciRequestHeaders.hasSubscribers) {
          const rawBufs: Buffer[] = [];
          for (let i = 0; i < incoming.rawHeaders.length; i++)
            rawBufs.push(Buffer.from(incoming.rawHeaders[i] ?? ""));
          undiciRequestHeaders.publish({
            request: undiciReq,
            response: {
              statusCode: status,
              statusText: incoming.statusMessage ?? "",
              headers: rawBufs,
            },
          });
        }
        if (undiciReq !== undefined && undiciRequestTrailers.hasSubscribers) {
          const reqRef = undiciReq;
          incoming.once("end", () => {
            if (!undiciRequestTrailers.hasSubscribers) return;
            const trailers: Buffer[] = [];
            for (let i = 0; i < incoming.rawTrailers.length; i++)
              trailers.push(Buffer.from(incoming.rawTrailers[i] ?? ""));
            undiciRequestTrailers.publish({ request: reqRef, trailers });
          });
        }
        const noBody = method === "HEAD" || [204, 205, 304].includes(status);
        const coding = noBody
          ? null
          : selectContentDecoder(responseHeaders.get("content-encoding"));
        const decoder = coding === null ? null : createContentDecoder(coding);
        const source = decoder ?? incoming;
        const cleanup = (): void => {
          if (decoder !== null && !decoder.destroyed) decoder.destroy();
          if (!incoming.destroyed) incoming.destroy();
          if (!incoming.complete && !client.destroyed) client.destroy();
        };
        if (decoder !== null) {
          incoming.once("error", (error: unknown) => {
            if (!decoder.destroyed)
              decoder.destroy(
                error instanceof Error ? error : new Error(String(error)),
              );
          });
          decoder.once("error", () => {
            if (!incoming.destroyed) incoming.destroy();
          });
        }
        const iterator = source[Symbol.asyncIterator]();
        const subscription = addAbortListener(signal, cleanup);
        incoming.once("close", () => {
          subscription[Symbol.dispose]?.();
          if (
            decoder !== null &&
            !decoder.destroyed &&
            !decoder.writableEnded &&
            !incoming.complete
          ) {
            decoder.destroy(
              incoming.errored ??
                Object.assign(new Error("aborted"), { code: "ECONNRESET" }),
            );
          }
        });
        // The iterator regulates socket reads through the Node stream's backpressure.
        function reason(error: unknown): unknown {
          return signal.aborted
            ? signal.reason
            : new TypeError("terminated", { cause: mapTerminatedCause(error) });
        }
        const stream = noBody
          ? null
          : new ReadableStream<Uint8Array>(
              {
                start(controller) {
                  source.once("error", (error: unknown) =>
                    controller.error(reason(error)),
                  );
                  if (signal.aborted) {
                    cleanup();
                    controller.error(signal.reason);
                    return;
                  }
                  if (decoder !== null) {
                    incoming.on("data", (rawChunk: unknown) => {
                      if (rawChunk instanceof Uint8Array)
                        encodedBytes += rawChunk.byteLength;
                    });
                    incoming.pipe(decoder);
                  }
                  if (source.errored !== null)
                    controller.error(reason(source.errored));
                },
                async pull(controller) {
                  try {
                    while (true) {
                      if (signal.aborted) throw signal.reason;
                      const result = await iterator.next();
                      if (signal.aborted) throw signal.reason;
                      if (result.done) {
                        emitResourceTiming();
                        controller.close();
                        return;
                      }
                      if (!(result.value instanceof Uint8Array))
                        throw new TypeError("Expected HTTP response bytes");
                      const chunk = result.value;
                      if (chunk.byteLength !== 0) {
                        decodedBytes += chunk.byteLength;
                        if (decoder === null) encodedBytes += chunk.byteLength;
                        const view = new Uint8Array(
                          chunk.buffer,
                          chunk.byteOffset,
                          chunk.byteLength,
                        );
                        if (
                          undiciReq !== undefined &&
                          undiciRequestBodyChunkReceived.hasSubscribers
                        )
                          undiciRequestBodyChunkReceived.publish({
                            request: undiciReq,
                            chunk: view,
                          });
                        controller.enqueue(view);
                        return;
                      }
                    }
                  } catch (error) {
                    cleanup();
                    controller.error(reason(error));
                  }
                },
                cancel() {
                  cleanup();
                },
              },
              { highWaterMark: 0 },
            );
        if (noBody) {
          incoming.resume();
          emitResourceTiming();
        }
        const endpoint = new URL(url.href);
        endpoint.hash = "";
        resolve(
          new Response(
            null,
            {},
            {
              status,
              statusText: incoming.statusMessage ?? "",
              headers: fields,
              url: endpoint.href,
              redirected,
              type: "basic",
              bytes: stream,
              immutable: true,
            },
          ),
        );
      },
    );
    if (connectParams !== undefined || undiciReq !== undefined) {
      const cp = connectParams;
      const reqRef = undiciReq;
      client.once("socket", (socket: unknown) => {
        if (socket instanceof Socket) {
          if (cp !== undefined) {
            if (!socket.connecting) {
              if (undiciClientConnected.hasSubscribers)
                undiciClientConnected.publish({ connectParams: cp, socket });
            } else {
              const onConnect = (): void => {
                socket.off("error", onConnectError);
                if (undiciClientConnected.hasSubscribers)
                  undiciClientConnected.publish({ connectParams: cp, socket });
              };
              const onConnectError = (error: unknown): void => {
                socket.off("connect", onConnect);
                if (undiciClientConnectError.hasSubscribers)
                  undiciClientConnectError.publish({
                    connectParams: cp,
                    error,
                  });
              };
              socket.once("connect", onConnect);
              socket.once("error", onConnectError);
            }
          }
          if (reqRef !== undefined && undiciClientSendHeaders.hasSubscribers) {
            let wireHeaders =
              reqRef.method + " " + reqRef.path + " HTTP/1.1\r\n";
            for (let i = 0; i < reqRef.headers.length; i += 2)
              wireHeaders +=
                (reqRef.headers[i] ?? "") +
                ": " +
                (reqRef.headers[i + 1] ?? "") +
                "\r\n";
            wireHeaders += "\r\n";
            undiciClientSendHeaders.publish({
              request: reqRef,
              headers: wireHeaders,
              socket,
            });
          }
        }
      });
    }
    client.once("error", (cause: unknown) => {
      if (undiciReq !== undefined && undiciRequestError.hasSubscribers)
        undiciRequestError.publish({ request: undiciReq, error: cause });
      reject(signal.aborted ? signal.reason : failure(cause));
    });
    client.once("upgrade", (_message, socket) => {
      if (socket instanceof Socket) socket.destroy();
      reject(failure(new Error("unexpected upgrade")));
    });
    if (body === null) {
      if (undiciReq !== undefined && undiciRequestBodySent.hasSubscribers)
        undiciRequestBodySent.publish({ request: undiciReq });
      client.end();
      return;
    }
    const reader = body.getReader();
    const subscription = addAbortListener(signal, () => {
      void reader.cancel(signal.reason).catch(() => {});
    });
    async function upload(): Promise<void> {
      try {
        while (!signal.aborted) {
          const chunk = await reader.read();
          if (chunk.done) {
            if (undiciReq !== undefined && undiciRequestBodySent.hasSubscribers)
              undiciRequestBodySent.publish({ request: undiciReq });
            client.end();
            break;
          }
          if (!(chunk.value instanceof Uint8Array))
            throw new TypeError("Expected body bytes");
          const data = chunk.value;
          await new Promise<void>((complete, fail) =>
            client.write(data, (err?: Error | null) =>
              err ? fail(err) : complete(),
            ),
          );
          if (
            undiciReq !== undefined &&
            undiciRequestBodyChunkSent.hasSubscribers
          )
            undiciRequestBodyChunkSent.publish({
              request: undiciReq,
              chunk: data,
            });
        }
      } catch (error) {
        if (undiciReq !== undefined && undiciRequestError.hasSubscribers)
          undiciRequestError.publish({ request: undiciReq, error });
        reject(signal.aborted ? signal.reason : failure(error));
        client.destroy();
      } finally {
        subscription[Symbol.dispose]?.();
        reader.releaseLock();
      }
    }
    void upload();
  });
}

export async function fetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(input, init);
  const signal = request.signal;
  signal.throwIfAborted();
  let url = new URL(request.url);
  let method = request.method;
  let source = Request.source(request);
  let stream = Body.take(request);
  const headers = new Headers(request.headers);
  const initialEndpoint = new URL(url.href);
  initialEndpoint.hash = "";
  const timingStart = performance.now();
  const timing: FetchTimingTracker = {
    requestedUrl: initialEndpoint.href,
    startTime: timingStart,
    redirectStartTime: 0,
    redirectEndTime: 0,
    postRedirectStartTime: timingStart,
    recorded: false,
  };
  const willFollowRedirect = (
    status: number,
    location: string | null,
  ): boolean =>
    location !== null &&
    [301, 302, 303, 307, 308].includes(status) &&
    request.redirect !== "manual";
  for (let count = 0; ; count++) {
    signal.throwIfAborted();
    if (url.protocol === "data:") return fetchDataUrl(url, count !== 0);
    if (url.protocol !== "http:" && url.protocol !== "https:")
      throw failure(new Error("unknown scheme"));
    if (source?.length != null && !headers.has("content-length"))
      headers.set("content-length", String(source.length));
    const response = await dispatch(
      url,
      method,
      headers,
      stream,
      signal,
      count !== 0,
      request.mode,
      timing,
      willFollowRedirect,
    );
    const location = response.headers.get("location");
    if (
      location === null ||
      ![301, 302, 303, 307, 308].includes(response.status) ||
      request.redirect === "manual"
    )
      return response;
    if (timing.redirectStartTime === 0)
      timing.redirectStartTime = timing.startTime;
    timing.redirectEndTime = performance.now();
    timing.postRedirectStartTime = timing.redirectEndTime;
    void response.body?.cancel().catch(() => {});
    if (request.redirect === "error")
      throw failure(new Error("unexpected redirect"));
    if (count === 20) throw failure(new Error("redirect count exceeded"));
    let next: URL;
    try {
      next = new URL(location, url);
    } catch (error) {
      throw failure(error);
    }
    if (next.username !== "" || next.password !== "")
      throw failure(new Error("URL contains credentials"));
    if (next.origin !== url.origin) {
      for (const key of [
        "authorization",
        "proxy-authorization",
        "cookie",
        "host",
      ])
        headers.delete(key);
    }
    if (
      ((response.status === 301 || response.status === 302) &&
        method === "POST") ||
      (response.status === 303 && method !== "GET" && method !== "HEAD")
    ) {
      method = "GET";
      source = null;
      for (const key of [
        "content-type",
        "content-length",
        "content-encoding",
        "content-language",
        "content-location",
        "transfer-encoding",
      ])
        headers.delete(key);
    }
    if (source !== null && !source.replayable)
      throw failure(new Error("Request body cannot be redirected"));
    stream = source?.stream() ?? null;
    url = next;
  }
}
