import { Buffer } from "node:buffer";
import { Writable, Readable, type Completion } from "./stream.ts";
import type { Socket } from "./net.ts";
import { codedError, invalidArgument } from "./coded-errors.ts";
import {
  headers,
  hasToken,
  invalidField,
  token,
  type Head,
  type Headers,
} from "./http-parser.ts";

export type HeaderValue = string | number | readonly string[];
export type HeaderMap = Record<string, HeaderValue | undefined>;
export type HeaderInput = HeaderMap | readonly string[];
type Header = { name: string; values: string[] };

export function validateHeaderName(name: string, label = "Header name"): void {
  if (typeof name !== "string" || !token.test(name))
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
  if (invalidField.test(String(value)))
    throw codedError(
      new TypeError('Invalid character in header content ["' + name + '"]'),
      "ERR_INVALID_CHAR",
    );
}
function values(name: string, value: unknown): string[] {
  const parts = Array.isArray(value) ? value : [value];
  return parts.map((part) => {
    validateHeaderValue(name, part);
    return String(part);
  });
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
    this.httpVersionMinor = Number(head.version[2]);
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
    this.trailers = headers(raw, this.#join);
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
  #headers = new Map<string, Header>();
  #original: HeaderMap = Object.create(null);
  #trailers: string[] = [];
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
    this.#headers.set(key, { name, values: values(name, value) });
    this.#original[key] =
      typeof value === "number" || typeof value === "string"
        ? value
        : Array.isArray(value)
          ? this.#headers.get(key)?.values
          : String(value);
    return this;
  }
  appendHeader(name: string, value: HeaderValue): OutgoingMessage {
    this.#checkHeaders("append");
    validateHeaderName(name);
    const key = name.toLowerCase();
    const header = this.#headers.get(key);
    if (header === undefined) return this.setHeader(name, value);
    const extra = values(name, value);
    header.values.push(...extra);
    this.#original[key] = header.values.slice();
    return this;
  }
  _applyHeaders(input: HeaderInput): void {
    if (Array.isArray(input))
      fromPairs(input, (name, value) => {
        this.appendHeader(name, value);
      });
    else {
      for (const [name, value] of Object.entries(input))
        this.setHeader(name, value);
    }
  }
  getHeader(name: string): HeaderValue | undefined {
    return this.#original[name.toLowerCase()];
  }
  getHeaders(): HeaderMap {
    return Object.assign(Object.create(null), this.#original);
  }
  hasHeader(name: string): boolean {
    return this.#headers.has(name.toLowerCase());
  }
  getHeaderNames(): string[] {
    return Array.from(this.#headers.keys());
  }
  getRawHeaderNames(): string[] {
    return Array.from(this.#headers.values(), (entry) => entry.name);
  }
  removeHeader(name: string): void {
    this.#checkHeaders("remove");
    const key = name.toLowerCase();
    this.#headers.delete(key);
    delete this.#original[key];
  }
  addTrailers(input: HeaderMap | readonly (readonly [string, string])[]): void {
    const entries = Array.isArray(input) ? input : Object.entries(input);
    for (const [name, value] of entries) {
      validateHeaderName(name);
      for (const part of values(name, value))
        this.#trailers.push(name + ": " + part + "\r\n");
    }
  }
  _seal(): void {
    if (this.#sealed) return;
    const line = this._startLine();
    const body = this._usesBody();
    const length = this.getHeader("content-length");
    if (length !== undefined) {
      const size = Number(length);
      if (!/^[0-9]+$/.test(String(length)) || !Number.isSafeInteger(size))
        throw codedError(
          new Error("Invalid Content-Length"),
          "ERR_HTTP_CONTENT_LENGTH_MISMATCH",
        );
      this.#contentLength = size;
    }
    this.#chunked =
      body && hasToken(this.getHeader("transfer-encoding"), "chunked");
    if (this.hasHeader("transfer-encoding") && length !== undefined)
      throw codedError(
        new Error("Content-Length cannot be combined with Transfer-Encoding"),
        "ERR_HTTP_CONTENT_LENGTH_MISMATCH",
      );
    let implicitLength: number | undefined;
    let implicitChunked = false;
    if (body && length === undefined && !this.hasHeader("transfer-encoding")) {
      if (
        this.#sizeHint !== undefined &&
        (this.#sizeHint > 0 || this._defaultsToChunked()) &&
        !this.hasHeader("trailer")
      )
        implicitLength = this.#sizeHint;
      else if (this._defaultsToChunked() && this._version() === "1.1") {
        this.#chunked = true;
        implicitChunked = true;
      } else if (this._defaultsToChunked()) this.shouldKeepAlive = false;
    }
    if (hasToken(this.getHeader("connection"), "close"))
      this.shouldKeepAlive = false;
    this.#line = line + "\r\n";
    for (const { name, values } of this.#headers.values()) {
      const parts =
        name.toLowerCase() === "cookie" ? [values.join("; ")] : values;
      for (const part of parts) this.#line += name + ": " + part + "\r\n";
    }
    if (this.sendDate && !this.hasHeader("date"))
      this.#line += "Date: " + new Date().toUTCString() + "\r\n";
    if (!this.hasHeader("connection"))
      this.#line +=
        "Connection: " +
        (this.shouldKeepAlive ? "keep-alive" : "close") +
        "\r\n";
    if (this.shouldKeepAlive && !this.hasHeader("keep-alive")) {
      const keepAlive = this._keepAliveHeader();
      if (keepAlive !== undefined)
        this.#line += "Keep-Alive: " + keepAlive + "\r\n";
    }
    if (implicitLength !== undefined)
      this.#line += "Content-Length: " + String(implicitLength) + "\r\n";
    else if (implicitChunked) this.#line += "Transfer-Encoding: chunked\r\n";
    this.#line += "\r\n";
    this.#sealed = true;
    this.headersSent = true;
  }
  #packet(body?: Uint8Array): Buffer {
    this._seal();
    const prefix = this.#flushed ? "" : this.#line;
    this.#flushed = true;
    if (body === undefined || body.length === 0 || !this._usesBody())
      return Buffer.from(prefix, "latin1");
    if (!this.#chunked)
      return prefix === ""
        ? Buffer.from(body)
        : Buffer.concat([Buffer.from(prefix, "latin1"), body]);
    return Buffer.concat([
      Buffer.from(prefix + body.length.toString(16) + "\r\n", "latin1"),
      body,
      Buffer.from("\r\n", "latin1"),
    ]);
  }
  _send(bytes: string | Uint8Array, done?: Completion): void {
    const send = (): void => {
      const socket = this.socket;
      if (socket === null || socket.destroyed)
        done?.(
          codedError(new Error("Socket is closed"), "ERR_STREAM_DESTROYED"),
        );
      else socket.write(bytes, "latin1", done);
    };
    if (this.socket === null) this.once("socket", send);
    else send();
  }
  flushHeaders(): void {
    if (!this.#flushed) this._send(this.#packet());
  }
  override _write(chunk: unknown, _encoding: string, done: Completion): void {
    if (!(chunk instanceof Uint8Array)) {
      done(invalidArgument("chunk", "a Uint8Array", chunk));
      return;
    }
    if (this._usesBody()) this.#written += chunk.length;
    const bytes = this.#packet(chunk);
    if (bytes.length === 0) done();
    else this._send(bytes, done);
  }
  override _final(done: Completion): void {
    const head = this.#packet();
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
      ? "0\r\n" + this.#trailers.join("") + "\r\n"
      : "";
    if (tail !== "")
      this._send(Buffer.concat([head, Buffer.from(tail, "latin1")]), done);
    else if (head.length !== 0) this._send(head, done);
    else done();
  }
  override end(
    chunk?: unknown,
    encoding?: string | Completion,
    callback?: Completion,
  ): OutgoingMessage {
    if (!this.#sealed && this.writableLength === 0) {
      this.#sizeHint =
        typeof chunk === "string"
          ? Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8")
              .length
          : chunk instanceof Uint8Array
            ? chunk.length
            : 0;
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
