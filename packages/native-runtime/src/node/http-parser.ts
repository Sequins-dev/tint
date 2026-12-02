import { Buffer } from "node:buffer";
import type { Socket } from "./net.ts";

export const maxHeaderSize = 16384;
export const METHODS = [
  "ACL",
  "BIND",
  "CHECKOUT",
  "CONNECT",
  "COPY",
  "DELETE",
  "GET",
  "HEAD",
  "LINK",
  "LOCK",
  "M-SEARCH",
  "MERGE",
  "MKACTIVITY",
  "MKCALENDAR",
  "MKCOL",
  "MOVE",
  "NOTIFY",
  "OPTIONS",
  "PATCH",
  "POST",
  "PROPFIND",
  "PROPPATCH",
  "PURGE",
  "PUT",
  "QUERY",
  "REBIND",
  "REPORT",
  "SEARCH",
  "SOURCE",
  "SUBSCRIBE",
  "TRACE",
  "UNBIND",
  "UNLINK",
  "UNLOCK",
  "UNSUBSCRIBE",
];
export const token = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
export const invalidField = /[^\t\x20-\x7e\x80-\xff]/;
export type Headers = Record<string, string | string[] | undefined>;
const singleton = new Set([
  "age",
  "authorization",
  "content-length",
  "content-type",
  "etag",
  "expires",
  "from",
  "host",
  "if-modified-since",
  "if-unmodified-since",
  "last-modified",
  "location",
  "max-forwards",
  "proxy-authorization",
  "referer",
  "retry-after",
  "server",
  "user-agent",
]);
export function headers(raw: string[], join: boolean): Headers {
  const result: Headers = {};
  for (let i = 0; i < raw.length; i += 2) {
    const name = (raw[i] ?? "").toLowerCase();
    const value = raw[i + 1] ?? "";
    const before = Object.hasOwn(result, name) ? result[name] : undefined;
    let next: string | string[];
    if (name === "set-cookie") {
      if (Array.isArray(before)) {
        before.push(value);
        continue;
      }
      next = [value];
    } else if (before === undefined) next = value;
    else if (join || !singleton.has(name))
      next = String(before) + (name === "cookie" ? "; " : ", ") + value;
    else continue;
    if (name === "__proto__")
      Object.defineProperty(result, name, {
        value: next,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    else result[name] = next;
  }
  return result;
}
export function hasToken(value: unknown, name: string): boolean {
  return String(value ?? "")
    .toLowerCase()
    .split(",")
    .some((part) => part.trim() === name);
}

type ParseCode =
  | "HPE_INVALID_METHOD"
  | "HPE_INVALID_URL"
  | "HPE_INVALID_CONSTANT"
  | "HPE_INVALID_VERSION"
  | "HPE_INVALID_STATUS"
  | "HPE_INVALID_HEADER_TOKEN"
  | "HPE_HEADER_OVERFLOW"
  | "HPE_UNEXPECTED_CONTENT_LENGTH"
  | "HPE_INVALID_CONTENT_LENGTH"
  | "HPE_INVALID_TRANSFER_ENCODING"
  | "HPE_INVALID_CHUNK_SIZE"
  | "HPE_LF_EXPECTED"
  | "HPE_INVALID_EOF_STATE";
function parseError(code: ParseCode): Error {
  return Object.assign(new Error("Parse Error: " + code), {
    code,
    bytesParsed: 0,
  });
}
export interface Head {
  method: string;
  url: string;
  statusCode: number;
  statusMessage: string;
  version: string;
  raw: string[];
  headers: Headers;
  keepAlive: boolean;
}
type Mode =
  | "head"
  | "fixed"
  | "chunk-size"
  | "chunk-body"
  | "chunk-end"
  | "trailers"
  | "eof";
type HeadAction = "body" | "empty" | "handoff" | "interim";
interface Receiver {
  head(head: Head): HeadAction;
  body(bytes: Buffer): boolean;
  end(trailers: string[]): void;
  handoff(bytes: Buffer): void;
  error(error: Error): void;
}
function field(line: string, raw: string[]): void {
  const colon = line.indexOf(":");
  const name = line.slice(0, colon);
  const value = line.slice(colon + 1).replace(/^[ \t]+|[ \t]+$/g, "");
  if (colon < 1 || !token.test(name) || invalidField.test(value))
    throw parseError("HPE_INVALID_HEADER_TOKEN");
  raw.push(name, value);
}
function parseHead(text: string, request: boolean, join: boolean): Head {
  const lines = text.split("\r\n");
  const first = lines.shift() ?? "";
  const raw: string[] = [];
  for (const line of lines) field(line, raw);
  const values = headers(raw, join);
  const match = request
    ? /^([^ ]+) ([^ ]+) HTTP\/(1\.[01])$/.exec(first)
    : /^HTTP\/(1\.[01]) ([0-9]{3})(?: ([^\r\n]*))?$/.exec(first);
  if (match === null)
    throw parseError(request ? "HPE_INVALID_URL" : "HPE_INVALID_CONSTANT");
  const version = request ? (match[3] ?? "") : (match[1] ?? "");
  const method = request ? (match[1] ?? "") : "";
  const url = request ? (match[2] ?? "") : "";
  if (request && !METHODS.includes(method))
    throw parseError("HPE_INVALID_METHOD");
  if (request && /[\x00-\x20\x7f]/.test(url))
    throw parseError("HPE_INVALID_URL");
  return {
    method,
    url,
    version,
    raw,
    headers: values,
    statusCode: request ? 0 : Number(match[2]),
    statusMessage: request ? "" : (match[3] ?? ""),
    keepAlive:
      !hasToken(values.connection, "close") &&
      (version === "1.1" || hasToken(values.connection, "keep-alive")),
  };
}

export class HttpParser {
  #buffer = Buffer.alloc(0);
  #packet = Buffer.alloc(0);
  #mode: Mode = "head";
  #remaining = 0;
  #skippedHeaderBytes = 0;
  #trailers: string[] = [];
  #trailerBytes = 0;
  #stopped = false;
  #blocked = false;
  #parsing = false;
  #eof = false;
  readonly #data = (chunk: unknown): void => {
    if (this.#stopped || !(chunk instanceof Uint8Array)) return;
    this.#buffer =
      this.#buffer.length === 0
        ? Buffer.from(chunk)
        : Buffer.concat([this.#buffer, chunk]);
    this.#packet = this.#buffer;
    this.#drain();
  };
  readonly #end = (): void => {
    this.#eof = true;
    this.#drain();
  };
  constructor(
    readonly socket: Socket,
    readonly request: boolean,
    readonly limit: number,
    readonly join: boolean,
    readonly receiver: Receiver,
  ) {
    socket.on("data", this.#data);
    socket.on("end", this.#end);
  }
  get hasBufferedBytes(): boolean {
    return this.#buffer.length !== 0;
  }
  stop(): void {
    this.#stopped = true;
    this.socket.off("data", this.#data);
    this.socket.off("end", this.#end);
  }
  pause(): void {
    this.#blocked = true;
    this.socket.pause();
  }
  resume(): void {
    if (this.#stopped || !this.#blocked) return;
    this.#blocked = false;
    this.#drain();
    if (!this.#stopped && !this.#blocked) this.socket.resume();
  }
  #take(length: number): Buffer {
    const value = this.#buffer.subarray(0, length);
    this.#buffer = this.#buffer.subarray(length);
    return value;
  }
  #line(ending: string, limit: number): string | undefined {
    let offset = this.#buffer.indexOf(13);
    while (offset >= 0 && offset + ending.length <= this.#buffer.length) {
      if (
        this.#buffer[offset + 1] === 10 &&
        (ending.length === 2 ||
          (this.#buffer[offset + 2] === 13 && this.#buffer[offset + 3] === 10))
      )
        break;
      offset = this.#buffer.indexOf(13, offset + 1);
    }
    if (offset + ending.length > this.#buffer.length) offset = -1;
    if ((offset < 0 ? this.#buffer.length : offset) > limit)
      throw parseError("HPE_HEADER_OVERFLOW");
    if (offset < 0) return undefined;
    const line = this.#take(offset).toString("latin1");
    this.#take(ending.length);
    return line;
  }
  #finish(): void {
    const trailers = this.#trailers;
    this.#mode = "head";
    this.#skippedHeaderBytes = 0;
    this.#trailers = [];
    this.#trailerBytes = 0;
    this.receiver.end(trailers);
  }
  #start(head: Head): void {
    let length: number | undefined;
    const codings: string[] = [];
    for (let i = 0; i < head.raw.length; i += 2) {
      const name = (head.raw[i] ?? "").toLowerCase();
      const value = head.raw[i + 1] ?? "";
      if (name === "content-length") {
        if (length !== undefined)
          throw parseError("HPE_UNEXPECTED_CONTENT_LENGTH");
        length = Number(value);
        if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(length))
          throw parseError("HPE_INVALID_CONTENT_LENGTH");
      }
      if (name === "transfer-encoding") {
        for (const coding of value.toLowerCase().split(","))
          codings.push(coding.trim());
      }
    }
    if (codings.length > 0 && length !== undefined)
      throw parseError("HPE_UNEXPECTED_CONTENT_LENGTH");
    const chunked = codings[codings.length - 1] === "chunked";
    if (
      codings.indexOf("chunked") !== (chunked ? codings.length - 1 : -1) ||
      (this.request && codings.length > 0 && !chunked)
    )
      throw parseError("HPE_INVALID_TRANSFER_ENCODING");
    const action = this.receiver.head(head);
    if (action === "handoff") {
      this.stop();
      this.receiver.handoff(this.#take(this.#buffer.length));
    } else if (action === "interim") return;
    else if (action === "empty") this.#finish();
    else if (chunked) this.#mode = "chunk-size";
    else if (length !== undefined && length > 0) {
      this.#remaining = length;
      this.#mode = "fixed";
    } else if (length === 0 || this.request) this.#finish();
    else this.#mode = "eof";
  }
  #step(): boolean {
    switch (this.#mode) {
      case "head": {
        if (this.request) {
          while (this.#buffer.length > 0) {
            const first = this.#buffer[0];
            if (first === 10) {
              this.#take(1);
              this.#skippedHeaderBytes += 1;
            } else if (first === 13) {
              if (this.#buffer.length < 2) return false;
              if (this.#buffer[1] === 10) {
                this.#take(2);
                this.#skippedHeaderBytes += 2;
              } else break;
            } else break;
            if (this.#skippedHeaderBytes > this.limit)
              throw parseError("HPE_HEADER_OVERFLOW");
          }
          if (this.#buffer.length === 0) return false;
        }
        const line = this.#line(
          "\r\n\r\n",
          this.limit - this.#skippedHeaderBytes,
        );
        if (line === undefined) return false;
        this.#skippedHeaderBytes = 0;
        this.#start(parseHead(line, this.request, this.join));
        return true;
      }
      case "chunk-size": {
        const line = this.#line("\r\n", this.limit);
        if (line === undefined) return false;
        const size = line.split(";", 1)[0] ?? "";
        this.#remaining = Number.parseInt(size, 16);
        if (
          !/^[0-9a-f]+$/i.test(size) ||
          !Number.isSafeInteger(this.#remaining)
        )
          throw parseError("HPE_INVALID_CHUNK_SIZE");
        this.#mode = this.#remaining === 0 ? "trailers" : "chunk-body";
        return true;
      }
      case "chunk-end":
        if (this.#buffer.length < 2) return false;
        if (this.#take(2).toString("latin1") !== "\r\n")
          throw parseError("HPE_LF_EXPECTED");
        this.#mode = "chunk-size";
        return true;
      case "trailers": {
        const line = this.#line("\r\n", this.limit - this.#trailerBytes);
        if (line === undefined) return false;
        this.#trailerBytes += line.length + 2;
        if (line === "") this.#finish();
        else field(line, this.#trailers);
        return true;
      }
      default: {
        if (this.#buffer.length === 0) return false;
        const eof = this.#mode === "eof";
        const size = eof
          ? this.#buffer.length
          : Math.min(this.#remaining, this.#buffer.length);
        const flowing = this.receiver.body(this.#take(size));
        if (!eof) {
          this.#remaining -= size;
          if (this.#remaining === 0) {
            if (this.#mode === "fixed") {
              this.#finish();
              return true;
            }
            this.#mode = "chunk-end";
          }
        }
        if (!flowing && !this.#stopped) this.pause();
        return true;
      }
    }
  }
  #drain(): void {
    if (this.#parsing || this.#blocked || this.#stopped) return;
    this.#parsing = true;
    try {
      while (!this.#blocked && !this.#stopped && this.#step()) {}
      if (this.#eof && !this.#stopped && !this.#blocked) {
        if (this.#mode === "eof") this.#finish();
        else if (this.#mode !== "head" || this.#buffer.length !== 0)
          throw parseError("HPE_INVALID_EOF_STATE");
      }
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !String(Reflect.get(error, "code")).startsWith("HPE_")
      )
        throw error;
      if (Reflect.get(error, "rawPacket") === undefined)
        Object.assign(error, { rawPacket: Buffer.from(this.#packet) });
      this.stop();
      this.receiver.error(error);
    } finally {
      this.#parsing = false;
    }
  }
}
