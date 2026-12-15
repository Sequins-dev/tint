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
let methodSet: Set<string> | undefined;
function getMethodSet(): Set<string> {
  if (methodSet === undefined) methodSet = new Set(METHODS);
  return methodSet;
}
export const token = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
export const invalidField = /[^\t\x20-\x7e\x80-\xff]/;
let tokenCharTable: Uint8Array | undefined;
function getTokenCharTable(): Uint8Array {
  if (tokenCharTable === undefined) {
    const table = new Uint8Array(128);
    const extra = "!#$%&'*+-.^_`|~";
    for (let i = 0; i < extra.length; i++) table[extra.charCodeAt(i)] = 1;
    for (let c = 48; c <= 57; c++) table[c] = 1;
    for (let c = 65; c <= 90; c++) table[c] = 1;
    for (let c = 97; c <= 122; c++) table[c] = 1;
    tokenCharTable = table;
  }
  return tokenCharTable;
}
export function isValidHeaderToken(
  value: string,
  start = 0,
  end = value.length,
): boolean {
  if (end <= start) return false;
  const table = getTokenCharTable();
  for (let i = start; i < end; i++) {
    const c = value.charCodeAt(i);
    if (c >= 128 || table[c] !== 1) return false;
  }
  return true;
}
export function isValidHeaderValue(
  value: string,
  start = 0,
  end = value.length,
): boolean {
  for (let i = start; i < end; i++) {
    const c = value.charCodeAt(i);
    if (c !== 9 && (c < 0x20 || c === 0x7f || c > 0xff)) return false;
  }
  return true;
}

export type Headers = Record<string, string | string[] | undefined>;
let singletonSet: Set<string> | undefined;
function getSingletonSet(): Set<string> {
  if (singletonSet === undefined) {
    singletonSet = new Set([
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
  }
  return singletonSet;
}
function addHeaderEntry(
  result: Headers,
  name: string,
  value: string,
  join: boolean,
): void {
  const before = Object.hasOwn(result, name) ? result[name] : undefined;
  let next: string | string[];
  if (name === "set-cookie") {
    if (Array.isArray(before)) {
      before.push(value);
      return;
    }
    next = [value];
  } else if (before === undefined) next = value;
  else if (join || !getSingletonSet().has(name))
    next = String(before) + (name === "cookie" ? "; " : ", ") + value;
  else return;
  if (name === "__proto__")
    Object.defineProperty(result, name, {
      value: next,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  else result[name] = next;
}
export function headers(raw: string[], join: boolean): Headers {
  const result: Headers = {};
  for (let i = 0; i < raw.length; i += 2) {
    addHeaderEntry(
      result,
      (raw[i] ?? "").toLowerCase(),
      raw[i + 1] ?? "",
      join,
    );
  }
  return result;
}
export function hasToken(value: unknown, name: string): boolean {
  if (value === undefined || value === null || value === "") return false;
  const text = typeof value === "string" ? value : String(value);
  const comma = text.indexOf(",");
  if (comma < 0) return text.trim().toLowerCase() === name;
  let pos = 0;
  while (pos <= text.length) {
    const next = text.indexOf(",", pos);
    const end = next < 0 ? text.length : next;
    if (text.slice(pos, end).trim().toLowerCase() === name) return true;
    if (next < 0) break;
    pos = next + 1;
  }
  return false;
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
interface ParsedHead {
  head: Head;
  contentLength: number | undefined;
  contentLengthDuplicate: boolean;
  contentLengthInvalid: boolean;
  transferEncodings: string[] | undefined;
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
const emptyBuffer = Buffer.alloc(0);

function parseDecimal(value: string): number {
  if (value.length === 0) return -1;
  let total = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 48 || c > 57) return -1;
    total = total * 10 + (c - 48);
  }
  return Number.isSafeInteger(total) ? total : -1;
}

function parseFieldRange(
  text: string,
  lineStart: number,
  lineEnd: number,
  raw: string[],
): string {
  const colon = text.indexOf(":", lineStart);
  if (colon <= lineStart || colon >= lineEnd)
    throw parseError("HPE_INVALID_HEADER_TOKEN");
  if (!isValidHeaderToken(text, lineStart, colon))
    throw parseError("HPE_INVALID_HEADER_TOKEN");
  let vStart = colon + 1;
  let vEnd = lineEnd;
  while (vStart < vEnd) {
    const c = text.charCodeAt(vStart);
    if (c !== 32 && c !== 9) break;
    vStart++;
  }
  while (vEnd > vStart) {
    const c = text.charCodeAt(vEnd - 1);
    if (c !== 32 && c !== 9) break;
    vEnd--;
  }
  if (!isValidHeaderValue(text, vStart, vEnd))
    throw parseError("HPE_INVALID_HEADER_TOKEN");
  const name = text.slice(lineStart, colon);
  const value = text.slice(vStart, vEnd);
  raw.push(name, value);
  return name;
}

function parseHead(text: string, request: boolean, join: boolean): ParsedHead {
  const firstEnd = text.indexOf("\r\n");
  const lineEnd = firstEnd < 0 ? text.length : firstEnd;
  const raw: string[] = [];
  const values: Headers = {};
  let contentLength: number | undefined;
  let contentLengthDuplicate = false;
  let contentLengthInvalid = false;
  let transferEncodings: string[] | undefined;

  if (firstEnd >= 0) {
    let pos = firstEnd + 2;
    while (pos <= text.length) {
      const next = text.indexOf("\r\n", pos);
      const end = next < 0 ? text.length : next;
      const name = parseFieldRange(text, pos, end, raw);
      const value = raw[raw.length - 1] ?? "";
      const lower = name.toLowerCase();
      addHeaderEntry(values, lower, value, join);
      if (lower === "content-length") {
        if (contentLength !== undefined) contentLengthDuplicate = true;
        else {
          const parsed = parseDecimal(value);
          if (parsed < 0) contentLengthInvalid = true;
          contentLength = parsed;
        }
      } else if (lower === "transfer-encoding") {
        transferEncodings ??= [];
        let p = 0;
        while (p <= value.length) {
          const c = value.indexOf(",", p);
          const e = c < 0 ? value.length : c;
          transferEncodings.push(value.slice(p, e).trim().toLowerCase());
          if (c < 0) break;
          p = c + 1;
        }
      }
      if (next < 0) break;
      pos = next + 2;
    }
  }

  let method = "";
  let url = "";
  let version = "";
  let statusCode = 0;
  let statusMessage = "";

  if (request) {
    const sp1 = text.indexOf(" ", 0);
    if (sp1 <= 0 || sp1 >= lineEnd) throw parseError("HPE_INVALID_URL");
    const sp2 = text.indexOf(" ", sp1 + 1);
    if (sp2 <= sp1 + 1 || sp2 >= lineEnd) throw parseError("HPE_INVALID_URL");
    const verStart = sp2 + 1;
    if (
      lineEnd - verStart !== 8 ||
      text.charCodeAt(verStart) !== 72 || // H
      text.charCodeAt(verStart + 1) !== 84 || // T
      text.charCodeAt(verStart + 2) !== 84 || // T
      text.charCodeAt(verStart + 3) !== 80 || // P
      text.charCodeAt(verStart + 4) !== 47 || // /
      text.charCodeAt(verStart + 5) !== 49 || // 1
      text.charCodeAt(verStart + 6) !== 46 // .
    )
      throw parseError("HPE_INVALID_URL");
    const minor = text.charCodeAt(verStart + 7);
    if (minor !== 48 && minor !== 49) throw parseError("HPE_INVALID_URL");
    version = minor === 48 ? "1.0" : "1.1";
    method = text.slice(0, sp1);
    if (!getMethodSet().has(method)) throw parseError("HPE_INVALID_METHOD");
    for (let i = sp1 + 1; i < sp2; i++) {
      const c = text.charCodeAt(i);
      if (c <= 0x20 || c === 0x7f) throw parseError("HPE_INVALID_URL");
    }
    url = text.slice(sp1 + 1, sp2);
  } else {
    if (
      lineEnd < 12 ||
      text.charCodeAt(0) !== 72 || // H
      text.charCodeAt(1) !== 84 || // T
      text.charCodeAt(2) !== 84 || // T
      text.charCodeAt(3) !== 80 || // P
      text.charCodeAt(4) !== 47 || // /
      text.charCodeAt(5) !== 49 || // 1
      text.charCodeAt(6) !== 46 || // .
      text.charCodeAt(8) !== 32 // SP
    )
      throw parseError("HPE_INVALID_CONSTANT");
    const minor = text.charCodeAt(7);
    if (minor !== 48 && minor !== 49) throw parseError("HPE_INVALID_CONSTANT");
    const d0 = text.charCodeAt(9) - 48;
    const d1 = text.charCodeAt(10) - 48;
    const d2 = text.charCodeAt(11) - 48;
    if (d0 < 0 || d0 > 9 || d1 < 0 || d1 > 9 || d2 < 0 || d2 > 9)
      throw parseError("HPE_INVALID_CONSTANT");
    if (lineEnd > 12) {
      if (text.charCodeAt(12) !== 32) throw parseError("HPE_INVALID_CONSTANT");
      for (let i = 13; i < lineEnd; i++) {
        const c = text.charCodeAt(i);
        if (c === 13 || c === 10) throw parseError("HPE_INVALID_CONSTANT");
      }
      statusMessage = text.slice(13, lineEnd);
    }
    version = minor === 48 ? "1.0" : "1.1";
    statusCode = d0 * 100 + d1 * 10 + d2;
  }

  return {
    head: {
      method,
      url,
      version,
      raw,
      headers: values,
      statusCode,
      statusMessage,
      keepAlive:
        !hasToken(values.connection, "close") &&
        (version === "1.1" || hasToken(values.connection, "keep-alive")),
    },
    contentLength,
    contentLengthDuplicate,
    contentLengthInvalid,
    transferEncodings,
  };
}

export class HttpParser {
  readonly #chunks: Buffer[] = [];
  #chunkIndex = 0;
  #headOffset = 0;
  #bufferedBytes = 0;
  #scannedBytes = 0;
  #packetChunk: Buffer | undefined = undefined;
  #packetChunks: Buffer[] | undefined = undefined;
  #packetOffset = 0;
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
    if (chunk.length === 0) return;
    const buf = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    if (this.#bufferedBytes === 0) {
      this.#chunks.length = 0;
      this.#chunkIndex = 0;
      this.#headOffset = 0;
      this.#chunks.push(buf);
      this.#bufferedBytes = buf.length;
      this.#packetChunk = buf;
      this.#packetChunks = undefined;
      this.#packetOffset = 0;
    } else {
      this.#chunks.push(buf);
      this.#bufferedBytes += buf.length;
      if (
        this.#mode !== "fixed" &&
        this.#mode !== "chunk-body" &&
        this.#mode !== "eof"
      ) {
        this.#packetChunk = undefined;
        this.#packetChunks = this.#chunks.slice(this.#chunkIndex);
        this.#packetOffset = this.#headOffset;
      }
    }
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
    return this.#bufferedBytes !== 0;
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
  #rawPacket(): Buffer {
    if (this.#packetChunk !== undefined) return Buffer.from(this.#packetChunk);
    const list = this.#packetChunks;
    const first = list?.[0];
    if (list === undefined || first === undefined) return Buffer.alloc(0);
    if (list.length === 1)
      return Buffer.from(
        this.#packetOffset === 0 ? first : first.subarray(this.#packetOffset),
      );
    const parts: Buffer[] = [
      this.#packetOffset === 0 ? first : first.subarray(this.#packetOffset),
    ];
    for (let i = 1; i < list.length; i++) {
      const item = list[i];
      if (item !== undefined) parts.push(item);
    }
    return Buffer.concat(parts);
  }
  #peekByte(offset: number): number {
    let remaining = offset;
    for (let i = this.#chunkIndex; i < this.#chunks.length; i++) {
      const chunk = this.#chunks[i];
      if (chunk === undefined) break;
      const base = i === this.#chunkIndex ? this.#headOffset : 0;
      const avail = chunk.length - base;
      if (remaining < avail) return chunk[base + remaining] ?? 0;
      remaining -= avail;
    }
    return 0;
  }
  #consume(count: number): void {
    let remaining = count;
    this.#bufferedBytes -= count;
    while (remaining > 0 && this.#chunkIndex < this.#chunks.length) {
      const chunk = this.#chunks[this.#chunkIndex];
      if (chunk === undefined) break;
      const avail = chunk.length - this.#headOffset;
      if (remaining < avail) {
        this.#headOffset += remaining;
        return;
      }
      remaining -= avail;
      this.#chunkIndex++;
      this.#headOffset = 0;
    }
    if (this.#chunkIndex >= this.#chunks.length) {
      this.#chunks.length = 0;
      this.#chunkIndex = 0;
      this.#headOffset = 0;
    } else if (
      this.#chunkIndex >= 32 &&
      this.#chunkIndex * 2 >= this.#chunks.length
    ) {
      this.#chunks.splice(0, this.#chunkIndex);
      this.#chunkIndex = 0;
    }
  }
  #takeLatin1(length: number): string {
    if (length === 0) return "";
    let out = "";
    let remaining = length;
    this.#bufferedBytes -= length;
    while (remaining > 0 && this.#chunkIndex < this.#chunks.length) {
      const chunk = this.#chunks[this.#chunkIndex];
      if (chunk === undefined) break;
      const start = this.#headOffset;
      const avail = chunk.length - start;
      const take = remaining < avail ? remaining : avail;
      out += chunk.toString("latin1", start, start + take);
      remaining -= take;
      if (take < avail) {
        this.#headOffset = start + take;
        return out;
      }
      this.#chunkIndex++;
      this.#headOffset = 0;
    }
    if (this.#chunkIndex >= this.#chunks.length) {
      this.#chunks.length = 0;
      this.#chunkIndex = 0;
      this.#headOffset = 0;
    } else if (
      this.#chunkIndex >= 32 &&
      this.#chunkIndex * 2 >= this.#chunks.length
    ) {
      this.#chunks.splice(0, this.#chunkIndex);
      this.#chunkIndex = 0;
    }
    return out;
  }
  #takeAll(): Buffer {
    if (this.#bufferedBytes === 0) return emptyBuffer;
    const count = this.#chunks.length - this.#chunkIndex;
    if (count === 1) {
      const chunk = this.#chunks[this.#chunkIndex];
      const out =
        chunk === undefined
          ? emptyBuffer
          : this.#headOffset === 0
            ? chunk
            : chunk.subarray(this.#headOffset);
      this.#chunks.length = 0;
      this.#chunkIndex = 0;
      this.#headOffset = 0;
      this.#bufferedBytes = 0;
      this.#scannedBytes = 0;
      return out;
    }
    const parts: Buffer[] = [];
    for (let i = this.#chunkIndex; i < this.#chunks.length; i++) {
      const chunk = this.#chunks[i];
      if (chunk === undefined) continue;
      parts.push(
        i === this.#chunkIndex && this.#headOffset !== 0
          ? chunk.subarray(this.#headOffset)
          : chunk,
      );
    }
    const out = Buffer.concat(parts, this.#bufferedBytes);
    this.#chunks.length = 0;
    this.#chunkIndex = 0;
    this.#headOffset = 0;
    this.#bufferedBytes = 0;
    this.#scannedBytes = 0;
    return out;
  }
  #line(isHead: boolean, limit: number): string | undefined {
    const dlen = isHead ? 4 : 2;
    const total = this.#bufferedBytes;
    if (total < dlen) {
      if (total > limit) throw parseError("HPE_HEADER_OVERFLOW");
      this.#scannedBytes = total;
      return undefined;
    }
    const resumeAt =
      this.#scannedBytes >= dlen - 1 ? this.#scannedBytes - (dlen - 1) : 0;
    // Fast path: all buffered bytes are in a single chunk.
    if (this.#chunkIndex === this.#chunks.length - 1) {
      const chunk = this.#chunks[this.#chunkIndex];
      if (chunk === undefined) return undefined;
      const start = this.#headOffset;
      const lastPossible = chunk.length - dlen;
      let pos = chunk.indexOf(13, start + resumeAt);
      while (pos >= 0 && pos <= lastPossible) {
        if (
          chunk[pos + 1] === 10 &&
          (!isHead || (chunk[pos + 2] === 13 && chunk[pos + 3] === 10))
        ) {
          const lineLen = pos - start;
          if (lineLen > limit) throw parseError("HPE_HEADER_OVERFLOW");
          const line = chunk.toString("latin1", start, pos);
          const next = pos + dlen;
          this.#bufferedBytes -= lineLen + dlen;
          this.#scannedBytes = 0;
          if (next >= chunk.length) {
            this.#chunks.length = 0;
            this.#chunkIndex = 0;
            this.#headOffset = 0;
          } else {
            this.#headOffset = next;
          }
          return line;
        }
        pos = chunk.indexOf(13, pos + 1);
      }
      if (total > limit) throw parseError("HPE_HEADER_OVERFLOW");
      this.#scannedBytes = total;
      return undefined;
    }
    // Multi-segment scan without concatenating until the delimiter arrives.
    const maxMatch = total - dlen;
    let chunkStartGlobal = 0;
    for (let i = this.#chunkIndex; i < this.#chunks.length; i++) {
      const chunk = this.#chunks[i];
      if (chunk === undefined) break;
      const base = i === this.#chunkIndex ? this.#headOffset : 0;
      const avail = chunk.length - base;
      const chunkEndGlobal = chunkStartGlobal + avail;
      if (chunkEndGlobal <= resumeAt) {
        chunkStartGlobal = chunkEndGlobal;
        continue;
      }
      let localPos =
        base + (resumeAt > chunkStartGlobal ? resumeAt - chunkStartGlobal : 0);
      while (localPos < chunk.length) {
        const cr = chunk.indexOf(13, localPos);
        if (cr < 0) break;
        const globalPos = chunkStartGlobal + (cr - base);
        if (globalPos > maxMatch) break;
        let matched: boolean;
        if (cr + dlen <= chunk.length) {
          matched =
            chunk[cr + 1] === 10 &&
            (!isHead || (chunk[cr + 2] === 13 && chunk[cr + 3] === 10));
        } else {
          matched =
            this.#peekByte(globalPos + 1) === 10 &&
            (!isHead ||
              (this.#peekByte(globalPos + 2) === 13 &&
                this.#peekByte(globalPos + 3) === 10));
        }
        if (matched) {
          if (globalPos > limit) throw parseError("HPE_HEADER_OVERFLOW");
          const line = this.#takeLatin1(globalPos);
          this.#consume(dlen);
          this.#scannedBytes = 0;
          return line;
        }
        localPos = cr + 1;
      }
      chunkStartGlobal = chunkEndGlobal;
    }
    if (total > limit) throw parseError("HPE_HEADER_OVERFLOW");
    this.#scannedBytes = total;
    return undefined;
  }
  #finish(): void {
    const trailers = this.#trailers;
    this.#mode = "head";
    this.#skippedHeaderBytes = 0;
    this.#scannedBytes = 0;
    this.#trailers = [];
    this.#trailerBytes = 0;
    this.receiver.end(trailers);
  }
  #start(parsed: ParsedHead): void {
    const {
      head,
      contentLength: length,
      contentLengthDuplicate,
      contentLengthInvalid,
      transferEncodings: codings,
    } = parsed;
    if (contentLengthDuplicate)
      throw parseError("HPE_UNEXPECTED_CONTENT_LENGTH");
    if (contentLengthInvalid) throw parseError("HPE_INVALID_CONTENT_LENGTH");
    if (codings !== undefined && codings.length > 0 && length !== undefined)
      throw parseError("HPE_UNEXPECTED_CONTENT_LENGTH");
    const chunked =
      codings !== undefined && codings[codings.length - 1] === "chunked";
    if (
      codings !== undefined &&
      (codings.indexOf("chunked") !== (chunked ? codings.length - 1 : -1) ||
        (this.request && codings.length > 0 && !chunked))
    )
      throw parseError("HPE_INVALID_TRANSFER_ENCODING");
    const action = this.receiver.head(head);
    if (action === "handoff") {
      this.stop();
      this.receiver.handoff(this.#takeAll());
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
          while (this.#bufferedBytes > 0) {
            const first = this.#peekByte(0);
            if (first === 10) {
              this.#consume(1);
              this.#skippedHeaderBytes += 1;
              this.#scannedBytes = 0;
            } else if (first === 13) {
              if (this.#bufferedBytes < 2) return false;
              if (this.#peekByte(1) === 10) {
                this.#consume(2);
                this.#skippedHeaderBytes += 2;
                this.#scannedBytes = 0;
              } else break;
            } else break;
            if (this.#skippedHeaderBytes > this.limit)
              throw parseError("HPE_HEADER_OVERFLOW");
          }
          if (this.#bufferedBytes === 0) return false;
        }
        const line = this.#line(true, this.limit - this.#skippedHeaderBytes);
        if (line === undefined) return false;
        this.#skippedHeaderBytes = 0;
        this.#start(parseHead(line, this.request, this.join));
        return true;
      }
      case "chunk-size": {
        const line = this.#line(false, this.limit);
        if (line === undefined) {
          // Reject invalid chunk-size bytes eagerly before CRLF arrives (matching llhttp).
          for (let i = 0; i < this.#bufferedBytes; i++) {
            const c = this.#peekByte(i);
            if (c === 59 || c === 13) {
              if (i === 0) throw parseError("HPE_INVALID_CHUNK_SIZE");
              break;
            }
            const isHex =
              (c >= 48 && c <= 57) ||
              (c >= 65 && c <= 70) ||
              (c >= 97 && c <= 102);
            if (!isHex) throw parseError("HPE_INVALID_CHUNK_SIZE");
          }
          return false;
        }
        const semi = line.indexOf(";");
        const end = semi < 0 ? line.length : semi;
        if (end === 0) throw parseError("HPE_INVALID_CHUNK_SIZE");
        let size = 0;
        for (let i = 0; i < end; i++) {
          const c = line.charCodeAt(i);
          let digit: number;
          if (c >= 48 && c <= 57) digit = c - 48;
          else if (c >= 65 && c <= 70) digit = c - 55;
          else if (c >= 97 && c <= 102) digit = c - 87;
          else throw parseError("HPE_INVALID_CHUNK_SIZE");
          size = size * 16 + digit;
        }
        if (!Number.isSafeInteger(size))
          throw parseError("HPE_INVALID_CHUNK_SIZE");
        this.#remaining = size;
        this.#mode = size === 0 ? "trailers" : "chunk-body";
        return true;
      }
      case "chunk-end":
        if (this.#bufferedBytes < 2) return false;
        if (this.#peekByte(0) !== 13 || this.#peekByte(1) !== 10)
          throw parseError("HPE_LF_EXPECTED");
        this.#consume(2);
        this.#mode = "chunk-size";
        return true;
      case "trailers": {
        const line = this.#line(false, this.limit - this.#trailerBytes);
        if (line === undefined) return false;
        this.#trailerBytes += line.length + 2;
        if (line === "") this.#finish();
        else parseFieldRange(line, 0, line.length, this.#trailers);
        return true;
      }
      default: {
        if (this.#bufferedBytes === 0) return false;
        const eof = this.#mode === "eof";
        const head = this.#chunks[this.#chunkIndex];
        if (head === undefined) return false;
        const start = this.#headOffset;
        const avail = head.length - start;
        const size = eof ? avail : Math.min(this.#remaining, avail);
        const slice =
          start === 0 && size === head.length
            ? head
            : head.subarray(start, start + size);
        this.#bufferedBytes -= size;
        if (size < avail) {
          this.#headOffset = start + size;
        } else {
          this.#chunkIndex++;
          this.#headOffset = 0;
          if (this.#chunkIndex >= this.#chunks.length) {
            this.#chunks.length = 0;
            this.#chunkIndex = 0;
          } else if (
            this.#chunkIndex >= 32 &&
            this.#chunkIndex * 2 >= this.#chunks.length
          ) {
            this.#chunks.splice(0, this.#chunkIndex);
            this.#chunkIndex = 0;
          }
        }
        const flowing = this.receiver.body(slice);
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
        else if (this.#mode !== "head" || this.#bufferedBytes !== 0)
          throw parseError("HPE_INVALID_EOF_STATE");
      }
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !String(Reflect.get(error, "code")).startsWith("HPE_")
      )
        throw error;
      if (Reflect.get(error, "rawPacket") === undefined)
        Object.assign(error, { rawPacket: this.#rawPacket() });
      this.stop();
      this.receiver.error(error);
    } finally {
      this.#parsing = false;
    }
  }
}
