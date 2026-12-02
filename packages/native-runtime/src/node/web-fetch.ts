import { Buffer } from "node:buffer";
import { request as httpRequest } from "./http-client.ts";
import { request as httpsRequest } from "./https.ts";
import { addAbortListener } from "./events.ts";
import { ReadableStream } from "./stream-web.ts";
import { isReadableStreamDisturbed } from "./stream-web-disturbance.ts";
import { Socket } from "./net.ts";

const token = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function nameOf(input: unknown): string {
  const name = String(input).toLowerCase();
  if (!token.test(name)) throw new TypeError("Invalid header name");
  return name;
}
function valueOf(input: unknown): string {
  const value = String(input).replace(/^[\t\r\n ]+|[\t\r\n ]+$/g, "");
  for (let i = 0; i < value.length; i++) {
    const byte = value.charCodeAt(i);
    if (byte > 255 || byte === 0 || byte === 10 || byte === 13)
      throw new TypeError("Invalid header value");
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
    if (Symbol.iterator in init) {
      for (const pair of init) {
        const [name, value, ...rest] = pair;
        if (name === undefined || value === undefined || rest.length !== 0)
          throw new TypeError("Expected a header name and value");
        this.append(name, value);
      }
    } else {
      for (const name of Object.keys(init)) this.append(name, init[name] ?? "");
    }
  }
  #requireMutable(): void {
    if (this.#immutable) throw new TypeError("immutable");
  }
  append(name: string, value: string): void {
    const key = nameOf(name);
    const field = valueOf(value);
    this.#requireMutable();
    const current = this.#entries.get(key);
    if (current === undefined) this.#entries.set(key, [field]);
    else current.push(field);
  }
  set(name: string, value: string): void {
    const key = nameOf(name);
    const field = valueOf(value);
    this.#requireMutable();
    this.#entries.set(key, [field]);
  }
  delete(name: string): void {
    const key = nameOf(name);
    this.#requireMutable();
    this.#entries.delete(key);
  }
  has(name: string): boolean {
    return this.#entries.has(nameOf(name));
  }
  get(name: string): string | null {
    return this.#entries.get(nameOf(name))?.join(", ") ?? null;
  }
  getSetCookie(): string[] {
    return this.#entries.get("set-cookie")?.slice() ?? [];
  }
  *entries(): IterableIterator<Entry> {
    for (const key of Array.from(this.#entries.keys()).sort()) {
      const fields = this.#entries.get(key) ?? [];
      if (key === "set-cookie") {
        for (const field of fields) yield [key, field];
      } else yield [key, fields.join(", ")];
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

function bytes(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  return input instanceof ArrayBuffer
    ? new Uint8Array(input.slice(0))
    : new Uint8Array(input.buffer, input.byteOffset, input.byteLength).slice();
}
function asBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

export class Blob {
  readonly #bytes: Uint8Array;
  readonly type: string;
  constructor(
    parts: Iterable<Blob | ArrayBuffer | ArrayBufferView | string> = [],
    options: { type?: string } = {},
  ) {
    const data: Uint8Array[] = [];
    for (const value of parts) {
      data.push(
        value instanceof Blob
          ? value.#bytes
          : value instanceof ArrayBuffer || ArrayBuffer.isView(value)
            ? bytes(value)
            : new TextEncoder().encode(String(value)),
      );
    }
    const type = String(options.type ?? "");
    this.type = /^[\x20-\x7e]*$/.test(type) ? type.toLowerCase() : "";
    this.#bytes = Buffer.concat(data);
  }
  get size(): number {
    return this.#bytes.length;
  }
  async text(): Promise<string> {
    return new TextDecoder().decode(this.#bytes);
  }
  async arrayBuffer(): Promise<ArrayBuffer> {
    return asBuffer(this.#bytes);
  }
  async bytes(): Promise<Uint8Array> {
    return this.#bytes.slice();
  }
  slice(start = 0, end = this.size, type = ""): Blob {
    return new Blob([this.#bytes.slice(start, end)], { type });
  }
  stream(): ReadableStream<Uint8Array> {
    return streamFromBytes(this.#bytes.slice());
  }
}
export class File extends Blob {
  readonly name: string;
  readonly lastModified: number;
  constructor(
    parts: Iterable<Blob | ArrayBuffer | ArrayBufferView | string>,
    name: string,
    options: { type?: string; lastModified?: number } = {},
  ) {
    super(parts, options);
    this.name = String(name);
    this.lastModified = options.lastModified ?? Date.now();
  }
}
type FormValue = string | File;
export class FormData implements Iterable<[string, FormValue]> {
  #entries: [string, FormValue][] = [];
  append(name: string, value: string | Blob, filename?: string): void {
    this.#entries.push([String(name), this.#value(value, filename)]);
  }
  set(name: string, value: string | Blob, filename?: string): void {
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
    if (value instanceof File && filename === undefined) return value;
    if (value instanceof Blob)
      return new File([value], filename ?? "blob", { type: value.type });
    if (filename !== undefined) throw new TypeError("Expected a Blob");
    return String(value);
  }
  get(name: string): FormValue | null {
    return this.#entries.find(([field]) => field === String(name))?.[1] ?? null;
  }
  getAll(name: string): FormValue[] {
    return this.#entries
      .filter(([field]) => field === String(name))
      .map(([, value]) => value);
  }
  has(name: string): boolean {
    return this.get(name) !== null;
  }
  delete(name: string): void {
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
    for (const [name, value] of this)
      Reflect.apply(fn, receiver, [value, name, this]);
  }
  [Symbol.iterator](): IterableIterator<[string, FormValue]> {
    return this.entries();
  }
}

type ByteStream = ReadableStream<Uint8Array>;
export type BodyInit =
  | string
  | ArrayBuffer
  | ArrayBufferView
  | URLSearchParams
  | Blob
  | FormData
  | ByteStream;
interface Source {
  readonly stream: () => ByteStream;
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
  const escape = (value: string): string =>
    value.replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/"/g, "%22");
  let length = 0;
  for (const [name, value] of form) {
    let line =
      "--" +
      boundary +
      '\r\nContent-Disposition: form-data; name="' +
      escape(name) +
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
        line + "\r\n\r\n" + value.replace(/\r\n|\r|\n/g, "\r\n") + "\r\n",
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
  const pending: [Uint8Array[], Uint8Array[]] = [[], []];
  const canceled = [false, false];
  let ended = false;
  let active: Promise<void> | null = null;
  async function next(): Promise<void> {
    try {
      const item = await reader.read();
      if (item.done || item.value === undefined) {
        ended = true;
        reader.releaseLock();
      } else {
        if (!canceled[0]) pending[0].push(item.value.slice());
        if (!canceled[1]) pending[1].push(item.value.slice());
      }
    } finally {
      active = null;
    }
  }
  function branch(index: 0 | 1): ByteStream {
    return new ReadableStream(
      {
        async pull(controller) {
          const queue = pending[index];
          if (queue.length === 0 && !ended) {
            active ??= next();
            await active;
          }
          const data = queue.shift();
          if (data !== undefined) controller.enqueue(data);
          else if (ended) controller.close();
        },
        async cancel(reason) {
          canceled[index] = true;
          pending[index].length = 0;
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
class Body {
  #body: ByteStream | null;
  #used = false;
  constructor(stream: ByteStream | null) {
    this.#body = stream;
  }
  get body(): ByteStream | null {
    return this.#body;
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
    if (owner.#body !== null) owner.#used = true;
    return owner.#body;
  }
  static transfer(owner: Body): ByteStream | null {
    const body = Body.take(owner);
    return body === null ? null : forward(body);
  }
  static cloneStream(owner: Body): ByteStream | null {
    if (owner.bodyUsed || owner.#body?.locked)
      throw new TypeError("Body is unusable");
    if (owner.#body === null) return null;
    const [original, clone] = tee(owner.#body);
    owner.#body = original;
    return clone;
  }
  async bytes(): Promise<Uint8Array> {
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
    return data.buffer instanceof ArrayBuffer
      ? data.buffer
      : new Uint8Array(data).buffer;
  }
  async json(): Promise<unknown> {
    return JSON.parse(await this.text());
  }
}
type Redirect = "follow" | "error" | "manual";
type Credentials = "omit" | "same-origin" | "include";
export interface RequestInit {
  body?: BodyInit | null;
  method?: string;
  headers?: HeadersInit;
  signal?: AbortSignal | null;
  redirect?: Redirect;
  credentials?: Credentials;
  duplex?: "half";
}
function webURL(input: string | URL | Request): URL {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.username !== "" || url.password !== "")
    throw new TypeError("URL contains credentials");
  return url;
}
export class Request extends Body {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly signal: AbortSignal;
  readonly redirect: Redirect;
  readonly credentials: Credentials;
  readonly duplex = "half";
  readonly #source: Source | null;
  constructor(
    input: string | URL | Request,
    init: RequestInit = {},
    clone?: ByteStream | null,
  ) {
    const url = webURL(input);
    const previous = input instanceof Request ? input : null;
    const method = String(init.method ?? previous?.method ?? "GET");
    const upper = method.toUpperCase();
    if (!token.test(method) || ["CONNECT", "TRACE", "TRACK"].includes(upper))
      throw new TypeError("Invalid request method");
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
        throw new TypeError("A streaming request body requires duplex: half");
    }
    const headers = new Headers(init.headers ?? previous?.headers);
    if (source?.type != null && !headers.has("content-type"))
      headers.set("content-type", source.type);
    const signal = init.signal ?? previous?.signal;
    const derived =
      signal == null ? new AbortController().signal : AbortSignal.any([signal]);
    super(
      clone !== undefined
        ? clone
        : init.body == null && previous !== null
          ? Body.transfer(previous)
          : (source?.stream() ?? null),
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
    this.#source = source;
  }
  clone(): Request {
    return new Request(this, {}, Body.cloneStream(this));
  }
  static source(request: Request): Source | null {
    return request.#source;
  }
}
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
    const code = Number(init.status ?? 200);
    const status = state === undefined ? code & 65535 : (state.status ?? 200);
    if (state === undefined && (status < 200 || status > 599))
      throw new RangeError("Invalid response status");
    const reason = valueOf(init.statusText ?? "");
    const source = state === undefined ? bodySource(body) : null;
    if (source !== null && [204, 205, 304].includes(status))
      throw new TypeError("Response status does not allow a body");
    super(state === undefined ? (source?.stream() ?? null) : state.bytes);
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
    if (![301, 302, 303, 307, 308].includes(status))
      throw new RangeError("Invalid redirect status");
    const response = new Response(
      null,
      {},
      {
        status,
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
const frozenResponses = new WeakSet<Response>();

function failure(cause?: unknown): TypeError {
  return new TypeError("fetch failed", { cause });
}
function dispatch(
  url: URL,
  method: string,
  headers: Headers,
  body: ByteStream | null,
  signal: AbortSignal,
  redirected: boolean,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const outgoing: Record<string, string | string[]> = Object.create(null);
    for (const [key, value] of headers) outgoing[key] = value;
    if (headers.has("set-cookie"))
      outgoing["set-cookie"] = headers.getSetCookie();
    const submit = url.protocol === "https:" ? httpsRequest : httpRequest;
    const client = submit(
      url,
      { method, headers: outgoing, signal },
      (incoming) => {
        const fields: Entry[] = [];
        for (let i = 0; i < incoming.rawHeaders.length; i += 2)
          fields.push([
            incoming.rawHeaders[i] ?? "",
            incoming.rawHeaders[i + 1] ?? "",
          ]);
        const status = incoming.statusCode ?? 0;
        const noBody = method === "HEAD" || [204, 205, 304].includes(status);
        const iterator = incoming[Symbol.asyncIterator]();
        const subscription = addAbortListener(signal, () => incoming.destroy());
        incoming.once("close", () => subscription[Symbol.dispose]?.());
        // The iterator regulates socket reads through IncomingMessage's own backpressure.
        function reason(error: unknown): unknown {
          return signal.aborted
            ? signal.reason
            : new TypeError("terminated", { cause: error });
        }
        const stream = noBody
          ? null
          : new ReadableStream<Uint8Array>(
              {
                start(controller) {
                  incoming.once("error", (error: unknown) =>
                    controller.error(reason(error)),
                  );
                  if (signal.aborted) controller.error(signal.reason);
                },
                async pull(controller) {
                  try {
                    if (signal.aborted) throw signal.reason;
                    const result = await iterator.next();
                    if (signal.aborted) throw signal.reason;
                    if (result.done) controller.close();
                    else if (result.value instanceof Uint8Array)
                      controller.enqueue(new Uint8Array(result.value));
                    else throw new TypeError("Expected HTTP response bytes");
                  } catch (error) {
                    controller.error(reason(error));
                  }
                },
                cancel() {
                  incoming.destroy();
                },
              },
              { highWaterMark: 0 },
            );
        if (noBody) incoming.resume();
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
    client.once("error", (cause: unknown) =>
      reject(signal.aborted ? signal.reason : failure(cause)),
    );
    client.once("upgrade", (_message, socket) => {
      if (socket instanceof Socket) socket.destroy();
      reject(failure());
    });
    if (body === null) {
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
        }
      } catch (error) {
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
  for (let count = 0; ; count++) {
    signal.throwIfAborted();
    if (url.protocol !== "http:" && url.protocol !== "https:") throw failure();
    if (source?.length != null && !headers.has("content-length"))
      headers.set("content-length", String(source.length));
    const response = await dispatch(
      url,
      method,
      headers,
      stream,
      signal,
      count !== 0,
    );
    const location = response.headers.get("location");
    if (
      location === null ||
      ![301, 302, 303, 307, 308].includes(response.status) ||
      request.redirect === "manual"
    )
      return response;
    void response.body?.cancel().catch(() => {});
    if (request.redirect === "error" || count === 20) throw failure();
    let next: URL;
    try {
      next = new URL(location, url);
    } catch (error) {
      throw failure(error);
    }
    if (next.username !== "" || next.password !== "") throw failure();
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
    if (source !== null && !source.replayable) throw failure();
    stream = source?.stream() ?? null;
    url = next;
  }
}
