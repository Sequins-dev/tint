import { Buffer } from "node:buffer";
import { Writable, Readable, type Completion } from "./stream.ts";
import type { Socket } from "./net.ts";
import { codedError, invalidArgument } from "./coded-errors.ts";
import {
  headers,
  hasToken,
  isValidHeaderToken,
  isValidHeaderValue,
  type Head,
  type Headers,
} from "./http-parser.ts";

export type HeaderValue = string | number | readonly string[];
export type HeaderMap = Record<string, HeaderValue | undefined>;
export type HeaderInput = HeaderMap | readonly string[];
type Header = { name: string; values: string[] };

const crlfBuffer = Buffer.from("\r\n", "latin1");
let cachedDateSecond = -1;
let cachedDateString = "";
function utcDate(): string {
  const now = Date.now();
  const second = Math.floor(now / 1000);
  if (second !== cachedDateSecond) {
    cachedDateSecond = second;
    cachedDateString = new Date(now).toUTCString();
  }
  return cachedDateString;
}

function isDecimalDigits(text: string): boolean {
  if (text.length === 0) return false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

export function validateHeaderName(name: string, label = "Header name"): void {
  if (typeof name !== "string" || !isValidHeaderToken(name))
    throw codedError(
      new TypeError(
        label + ' must be a valid HTTP token ["' + String(name) + '"]',
      ),
      "ERR_INVALID_HTTP_TOKEN",
    );
}
export function validateHeaderValue(name: string, value: unknown): void {
  if (value === undefined)
    throw codedError(
      new TypeError('Invalid value "undefined" for header "' + name + '"'),
      "ERR_HTTP_INVALID_HEADER_VALUE",
    );
  const text = typeof value === "string" ? value : String(value);
  if (!isValidHeaderValue(text))
    throw codedError(
      new TypeError('Invalid character in header content ["' + name + '"]'),
      "ERR_INVALID_CHAR",
    );
}
function values(name: string, value: unknown): string[] {
  if (Array.isArray(value)) {
    const out: string[] = [];
    for (let i = 0; i < value.length; i++) {
      const part = value[i];
      validateHeaderValue(name, part);
      out.push(typeof part === "string" ? part : String(part));
    }
    return out;
  }
  validateHeaderValue(name, value);
  return [typeof value === "string" ? value : String(value)];
}
function isHeaderArray(input: HeaderInput): input is readonly string[] {
  return Array.isArray(input);
}

function fromPairs(
  input: readonly string[],
  visit: (name: string, value: string) => void,
): void {
  if (input.length % 2 !== 0)
    throw invalidArgument("headers", "an even-length array", input);
  for (let i = 0; i < input.length; i += 2)
    visit(input[i] ?? "", input[i + 1] ?? "");
}

export class IncomingMessage extends Readable<Buffer> {
  readonly connection: Socket;
  httpVersion = "";
  httpVersionMajor = 0;
  httpVersionMinor = 0;
  method: string | undefined = undefined;
  url: string | undefined = undefined;
  statusCode: number | undefined = undefined;
  statusMessage: string | undefined = undefined;
  headers: Headers = {};
  rawHeaders: string[] = [];
  trailers: Headers = {};
  rawTrailers: string[] = [];
  complete = false;
  aborted = false;
  upgrade = false;
  #pull: (() => void) | undefined = undefined;
  #join = false;
  #timeoutManaged = false;
  constructor(readonly socket: Socket) {
    super();
    this.connection = socket;
  }
  get headersDistinct(): Record<string, string[]> {
    return this.#distinct(this.rawHeaders);
  }
  get trailersDistinct(): Record<string, string[]> {
    return this.#distinct(this.rawTrailers);
  }
  #distinct(raw: string[]): Record<string, string[]> {
    const entries: Record<string, string[]> = Object.create(null);
    for (let i = 0; i < raw.length; i += 2) {
      const key = (raw[i] ?? "").toLowerCase();
      const values = entries[key] ?? [];
      values.push(raw[i + 1] ?? "");
      entries[key] = values;
    }
    return entries;
  }
  _initialize(
    head: Head,
    join: boolean,
    pull: () => void,
    timeoutManaged = false,
  ): void {
    this.httpVersion = head.version;
    this.httpVersionMajor = 1;
    this.httpVersionMinor = head.version.charCodeAt(2) - 48;
    if (head.method !== "") {
      this.method = head.method;
      this.url = head.url;
    } else {
      this.statusCode = head.statusCode;
      this.statusMessage = head.statusMessage;
    }
    this.headers = head.headers;
    this.rawHeaders = head.raw;
    this.#join = join;
    this.#pull = pull;
    this.#timeoutManaged = timeoutManaged;
  }
  _complete(raw: string[]): void {
    this.complete = true;
    this.rawTrailers = raw;
    if (raw.length !== 0) this.trailers = headers(raw, this.#join);
    this.push(null);
  }
  override _read(): void {
    if (!this.complete) this.#pull?.();
  }
  _abort(): void {
    if (this.aborted || this.complete) return;
    this.aborted = true;
    this.emit("aborted");
  }
  override _destroy(error: Error | null, done: Completion): void {
    if (!this.complete) {
      this._abort();
      if (!this.socket.destroyed) this.socket.destroy();
    }
    done(error !== null && this.listenerCount("error") > 0 ? error : null);
  }
  setTimeout(
    milliseconds: number,
    callback?: (...args: unknown[]) => unknown,
  ): IncomingMessage {
    if (callback !== undefined) this.once("timeout", callback);
    if (this.#timeoutManaged) this.socket.setTimeout(milliseconds);
    else
      this.socket.setTimeout(milliseconds, () => {
        if (!this.complete) this.emit("timeout");
      });
    return this;
  }
}

export class OutgoingMessage extends Writable {
  socket: Socket | null = null;
  headersSent = false;
  shouldKeepAlive = true;
  sendDate = false;
  strictContentLength = false;
  #contentLength: number | undefined = undefined;
  #written = 0;
  #sealed = false;
  #flushed = false;
  #chunked = false;
  #headers: Map<string, Header> | undefined = undefined;
  #original: HeaderMap | undefined = undefined;
  #trailers: string[] | undefined = undefined;
  #sizeHint: number | undefined = undefined;
  #timeout = 0;
  #timeoutManaged = false;
  #line = "";
  constructor() {
    super({ autoDestroy: false });
  }
  get connection(): Socket | null {
    return this.socket;
  }
  get finished(): boolean {
    return this.writableEnded;
  }
  _usesBody(): boolean {
    return true;
  }
  _defaultsToChunked(): boolean {
    return true;
  }
  _version(): string {
    return "1.1";
  }
  _startLine(): string {
    return "";
  }
  _keepAliveHeader(): string | undefined {
    return undefined;
  }
  _setSocket(socket: Socket, timeoutManaged = false): void {
    this.socket = socket;
    this.#timeoutManaged = timeoutManaged;
    if (this.#timeout !== 0) this.#attachTimeout(socket);
    this.emit("socket", socket);
  }
  _detachSocket(): void {
    this._detachTimeout();
    this.socket = null;
  }
  _socketTimeout(milliseconds: number): void {
    this.#timeout = milliseconds;
    if (this.socket !== null) this.#attachTimeout(this.socket);
  }
  readonly #onTimeout = (): void => {
    this.emit("timeout");
  };
  #attachTimeout(socket: Socket): void {
    socket.off("timeout", this.#onTimeout);
    if (!this.#timeoutManaged) socket.on("timeout", this.#onTimeout);
    socket.setTimeout(this.#timeout);
  }
  _detachTimeout(): void {
    this.socket?.off("timeout", this.#onTimeout);
  }
  setTimeout(
    milliseconds: number,
    callback?: (...args: unknown[]) => unknown,
  ): OutgoingMessage {
    if (callback !== undefined) this.once("timeout", callback);
    this._socketTimeout(milliseconds);
    return this;
  }
  #checkHeaders(
    action: "set" | "remove" | "append" | "write" | "render",
  ): void {
    if (this.headersSent)
      throw codedError(
        new Error(
          "Cannot " + action + " headers after they are sent to the client",
        ),
        "ERR_HTTP_HEADERS_SENT",
      );
  }
  setHeader(name: string, value: unknown): OutgoingMessage {
    this.#checkHeaders("set");
    validateHeaderName(name);
    const key = name.toLowerCase();
    const list = values(name, value);
    const map = this.#headers ?? (this.#headers = new Map<string, Header>());
    const orig = this.#original ?? (this.#original = Object.create(null));
    map.set(key, { name, values: list });
    orig[key] =
      typeof value === "number" || typeof value === "string"
        ? value
        : Array.isArray(value)
          ? list
          : String(value);
    return this;
  }
  appendHeader(name: string, value: HeaderValue): OutgoingMessage {
    this.#checkHeaders("append");
    validateHeaderName(name);
    const key = name.toLowerCase();
    const header = this.#headers?.get(key);
    if (header === undefined) return this.setHeader(name, value);
    const extra = values(name, value);
    header.values.push(...extra);
    const orig = this.#original ?? (this.#original = Object.create(null));
    orig[key] = header.values.slice();
    return this;
  }
  _applyHeaders(input: HeaderInput): void {
    if (isHeaderArray(input))
      fromPairs(input, (name, value) => {
        this.appendHeader(name, value);
      });
    else {
      const keys = Object.keys(input);
      for (let i = 0; i < keys.length; i++) {
        const name = keys[i];
        if (name !== undefined) this.setHeader(name, input[name]);
      }
    }
  }
  getHeader(name: string): HeaderValue | undefined {
    return this.#original === undefined
      ? undefined
      : this.#original[name.toLowerCase()];
  }
  getHeaders(): HeaderMap {
    const out: HeaderMap = Object.create(null);
    return this.#original === undefined
      ? out
      : Object.assign(out, this.#original);
  }
  hasHeader(name: string): boolean {
    return this.#headers !== undefined && this.#headers.has(name.toLowerCase());
  }
  getHeaderNames(): string[] {
    return this.#headers === undefined ? [] : Array.from(this.#headers.keys());
  }
  getRawHeaderNames(): string[] {
    return this.#headers === undefined
      ? []
      : Array.from(this.#headers.values(), (entry) => entry.name);
  }
  removeHeader(name: string): void {
    this.#checkHeaders("remove");
    if (this.#headers === undefined) return;
    const key = name.toLowerCase();
    this.#headers.delete(key);
    if (this.#original !== undefined) delete this.#original[key];
  }
  addTrailers(input: HeaderMap | readonly (readonly [string, string])[]): void {
    const entries = Array.isArray(input) ? input : Object.entries(input);
    const trailers = this.#trailers ?? (this.#trailers = []);
    for (const [name, value] of entries) {
      validateHeaderName(name);
      for (const part of values(name, value))
        trailers.push(name + ": " + part + "\r\n");
    }
  }
  _seal(): void {
    if (this.#sealed) return;
    const line = this._startLine();
    const body = this._usesBody();
    const map = this.#headers;
    if (map === undefined || map.size === 0) {
      let implicitLength: number | undefined;
      let implicitChunked = false;
      if (body) {
        if (
          this.#sizeHint !== undefined &&
          (this.#sizeHint > 0 || this._defaultsToChunked())
        )
          implicitLength = this.#sizeHint;
        else if (this._defaultsToChunked() && this._version() === "1.1") {
          this.#chunked = true;
          implicitChunked = true;
        } else if (this._defaultsToChunked()) this.shouldKeepAlive = false;
      }
      let head = line + "\r\n";
      if (this.sendDate) head += "Date: " + utcDate() + "\r\n";
      head +=
        "Connection: " +
        (this.shouldKeepAlive ? "keep-alive" : "close") +
        "\r\n";
      if (this.shouldKeepAlive) {
        const keepAlive = this._keepAliveHeader();
        if (keepAlive !== undefined)
          head += "Keep-Alive: " + keepAlive + "\r\n";
      }
      if (implicitLength !== undefined)
        head += "Content-Length: " + String(implicitLength) + "\r\n";
      else if (implicitChunked) head += "Transfer-Encoding: chunked\r\n";
      head += "\r\n";
      this.#line = head;
      this.#sealed = true;
      this.headersSent = true;
      return;
    }
    const orig = this.#original;
    const length = orig === undefined ? undefined : orig["content-length"];
    if (length !== undefined) {
      const size = Number(length);
      if (
        !isDecimalDigits(
          typeof length === "string" ? length : String(length),
        ) ||
        !Number.isSafeInteger(size)
      )
        throw codedError(
          new Error("Invalid Content-Length"),
          "ERR_HTTP_CONTENT_LENGTH_MISMATCH",
        );
      this.#contentLength = size;
    }
    const te = orig === undefined ? undefined : orig["transfer-encoding"];
    const hasTe = map.has("transfer-encoding");
    this.#chunked = body && hasToken(te, "chunked");
    if (hasTe && length !== undefined)
      throw codedError(
        new Error("Content-Length cannot be combined with Transfer-Encoding"),
        "ERR_HTTP_CONTENT_LENGTH_MISMATCH",
      );
    let implicitLength: number | undefined;
    let implicitChunked = false;
    if (body && length === undefined && !hasTe) {
      if (
        this.#sizeHint !== undefined &&
        (this.#sizeHint > 0 || this._defaultsToChunked()) &&
        !map.has("trailer")
      )
        implicitLength = this.#sizeHint;
      else if (this._defaultsToChunked() && this._version() === "1.1") {
        this.#chunked = true;
        implicitChunked = true;
      } else if (this._defaultsToChunked()) this.shouldKeepAlive = false;
    }
    if (hasToken(orig === undefined ? undefined : orig["connection"], "close"))
      this.shouldKeepAlive = false;
    let head = line + "\r\n";
    for (const [key, entry] of map) {
      if (key === "cookie") {
        head += entry.name + ": " + entry.values.join("; ") + "\r\n";
      } else {
        const list = entry.values;
        for (let i = 0; i < list.length; i++)
          head += entry.name + ": " + list[i] + "\r\n";
      }
    }
    if (this.sendDate && !map.has("date"))
      head += "Date: " + utcDate() + "\r\n";
    if (!map.has("connection"))
      head +=
        "Connection: " +
        (this.shouldKeepAlive ? "keep-alive" : "close") +
        "\r\n";
    if (this.shouldKeepAlive && !map.has("keep-alive")) {
      const keepAlive = this._keepAliveHeader();
      if (keepAlive !== undefined) head += "Keep-Alive: " + keepAlive + "\r\n";
    }
    if (implicitLength !== undefined)
      head += "Content-Length: " + String(implicitLength) + "\r\n";
    else if (implicitChunked) head += "Transfer-Encoding: chunked\r\n";
    head += "\r\n";
    this.#line = head;
    this.#sealed = true;
    this.headersSent = true;
  }
  _send(bytes: string | Uint8Array, done?: Completion): void {
    const socket = this.socket;
    if (socket === null) {
      this.once("socket", () => {
        this._send(bytes, done);
      });
      return;
    }
    if (socket.destroyed)
      done?.(codedError(new Error("Socket is closed"), "ERR_STREAM_DESTROYED"));
    else if (typeof socket._writeParts === "function") {
      const buf =
        typeof bytes === "string" ? Buffer.from(bytes, "latin1") : bytes;
      socket._writeParts(buf, undefined, undefined, done);
    } else socket.write(bytes, "latin1", done);
  }
  #sendBatch(
    first: string | Uint8Array,
    second: Uint8Array,
    third?: Uint8Array,
    done?: Completion,
  ): void {
    const socket = this.socket;
    if (socket === null) {
      this.once("socket", () => {
        this.#sendBatch(first, second, third, done);
      });
      return;
    }
    if (socket.destroyed) {
      done?.(codedError(new Error("Socket is closed"), "ERR_STREAM_DESTROYED"));
      return;
    }
    if (typeof socket._writeParts === "function") {
      const head =
        typeof first === "string" ? Buffer.from(first, "latin1") : first;
      socket._writeParts(head, second, third, done);
      return;
    }
    socket.cork();
    try {
      socket.write(first, "latin1");
      if (third === undefined) {
        socket.write(second, done);
      } else {
        socket.write(second);
        socket.write(third, done);
      }
    } finally {
      socket.uncork();
    }
  }
  flushHeaders(): void {
    if (!this.#flushed) {
      this._seal();
      this.#flushed = true;
      this._send(this.#line);
    }
  }
  override _write(
    chunk: unknown,
    _encoding: string | undefined,
    done: Completion,
  ): void {
    if (!(chunk instanceof Uint8Array)) {
      done(invalidArgument("chunk", "a Uint8Array", chunk));
      return;
    }
    const usesBody = this._usesBody();
    if (usesBody) this.#written += chunk.length;
    this._seal();
    const prefix = this.#flushed ? "" : this.#line;
    this.#flushed = true;
    if (chunk.length === 0 || !usesBody) {
      if (prefix !== "") this._send(prefix, done);
      else done();
      return;
    }
    if (!this.#chunked) {
      if (prefix === "") this._send(chunk, done);
      else this.#sendBatch(prefix, chunk, undefined, done);
      return;
    }
    const header = prefix + chunk.length.toString(16) + "\r\n";
    this.#sendBatch(header, chunk, crlfBuffer, done);
  }
  override _final(done: Completion): void {
    this._seal();
    const head = this.#flushed ? "" : this.#line;
    this.#flushed = true;
    if (
      this.strictContentLength &&
      this.#contentLength !== undefined &&
      this._usesBody() &&
      this.#contentLength !== this.#written
    ) {
      done(
        codedError(
          new Error("Body length does not match Content-Length"),
          "ERR_HTTP_CONTENT_LENGTH_MISMATCH",
        ),
      );
      return;
    }
    const tail = this.#chunked
      ? this.#trailers === undefined || this.#trailers.length === 0
        ? "0\r\n\r\n"
        : "0\r\n" + this.#trailers.join("") + "\r\n"
      : "";
    if (head !== "" && tail !== "") this._send(head + tail, done);
    else if (tail !== "") this._send(tail, done);
    else if (head !== "") this._send(head, done);
    else done();
  }
  override end(
    chunk?: unknown,
    encoding?: string | Completion,
    callback?: Completion,
  ): OutgoingMessage {
    if (!this.#sealed && this.writableLength === 0) {
      if (typeof chunk === "string") {
        const enc = typeof encoding === "string" ? encoding : "utf8";
        const encoded = Buffer.from(chunk, enc);
        this.#sizeHint = encoded.length;
        super.end(
          encoded,
          typeof encoding === "function" ? encoding : callback,
        );
        return this;
      }
      this.#sizeHint = chunk instanceof Uint8Array ? chunk.length : 0;
    }
    super.end(chunk, encoding, callback);
    return this;
  }
  override _destroy(error: Error | null, done: Completion): void {
    this._detachTimeout();
    this.socket?.destroy();
    done(error);
  }
}
