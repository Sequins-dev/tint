import { Buffer } from "node:buffer";
import { EventEmitter } from "./events.ts";
import { Duplex, Readable, type Completion } from "./stream.ts";
import {
  createServer as tcpServer,
  connect as tcpConnect,
  type Server as NetServer,
  Socket,
} from "./net.ts";
import {
  createServer as tlsServer,
  connect as tlsConnect,
  TLSSocket,
  type ConnectionOptions,
  type ServerOptions as TLSOptions,
} from "./tls.ts";
import { codedError } from "./coded-errors.ts";
import { validateHeaderName, validateHeaderValue } from "./http-message.ts";
import { HpackDecoder, encodeHpack } from "./http2-hpack.ts";
import { channel } from "./diagnostics-channel.ts";

const onH2ClientStreamCreated = channel("http2.client.stream.created");
const onH2ClientStreamStart = channel("http2.client.stream.start");
const onH2ClientStreamBodyChunkSent = channel(
  "http2.client.stream.bodyChunkSent",
);
const onH2ClientStreamBodySent = channel("http2.client.stream.bodySent");
const onH2ClientStreamFinish = channel("http2.client.stream.finish");
const onH2ClientStreamError = channel("http2.client.stream.error");
const onH2ClientStreamClose = channel("http2.client.stream.close");
const onH2ServerStreamCreated = channel("http2.server.stream.created");
const onH2ServerStreamStart = channel("http2.server.stream.start");
const onH2ServerStreamFinish = channel("http2.server.stream.finish");
const onH2ServerStreamError = channel("http2.server.stream.error");
const onH2ServerStreamClose = channel("http2.server.stream.close");

export const constants = Object.freeze({
  NGHTTP2_NO_ERROR: 0,
  NGHTTP2_PROTOCOL_ERROR: 1,
  NGHTTP2_INTERNAL_ERROR: 2,
  NGHTTP2_FLOW_CONTROL_ERROR: 3,
  NGHTTP2_SETTINGS_TIMEOUT: 4,
  NGHTTP2_STREAM_CLOSED: 5,
  NGHTTP2_FRAME_SIZE_ERROR: 6,
  NGHTTP2_REFUSED_STREAM: 7,
  NGHTTP2_CANCEL: 8,
  NGHTTP2_COMPRESSION_ERROR: 9,
  NGHTTP2_CONNECT_ERROR: 10,
  NGHTTP2_ENHANCE_YOUR_CALM: 11,
  NGHTTP2_INADEQUATE_SECURITY: 12,
  NGHTTP2_HTTP_1_1_REQUIRED: 13,
  HTTP2_HEADER_METHOD: ":method",
  HTTP2_HEADER_PATH: ":path",
  HTTP2_HEADER_STATUS: ":status",
  HTTP2_HEADER_AUTHORITY: ":authority",
  HTTP2_HEADER_SCHEME: ":scheme",
  HTTP2_HEADER_CONTENT_TYPE: "content-type",
  HTTP2_HEADER_CONTENT_LENGTH: "content-length",
  HTTP_STATUS_OK: 200,
  HTTP_STATUS_BAD_REQUEST: 400,
  HTTP_STATUS_NOT_FOUND: 404,
  HTTP_STATUS_INTERNAL_SERVER_ERROR: 500,
});
const nghttp2ErrorNames: readonly string[] = [
  "NGHTTP2_NO_ERROR",
  "NGHTTP2_PROTOCOL_ERROR",
  "NGHTTP2_INTERNAL_ERROR",
  "NGHTTP2_FLOW_CONTROL_ERROR",
  "NGHTTP2_SETTINGS_TIMEOUT",
  "NGHTTP2_STREAM_CLOSED",
  "NGHTTP2_FRAME_SIZE_ERROR",
  "NGHTTP2_REFUSED_STREAM",
  "NGHTTP2_CANCEL",
  "NGHTTP2_COMPRESSION_ERROR",
  "NGHTTP2_CONNECT_ERROR",
  "NGHTTP2_ENHANCE_YOUR_CALM",
  "NGHTTP2_INADEQUATE_SECURITY",
  "NGHTTP2_HTTP_1_1_REQUIRED",
];
function nghttp2ErrorName(code: number): string {
  return nghttp2ErrorNames[code] ?? String(code);
}
function http2Error<Failure extends Error>(
  error: Failure,
  code: string,
): Failure & { code: string } {
  return Object.assign(error, { code });
}
class SessionProtocolError extends Error {
  readonly nghttp2Code: number;
  constructor(message: string, nghttp2Code: number) {
    super(message);
    this.nghttp2Code = nghttp2Code;
  }
}

const preface = "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n";
const maxFrame = 16384;
const initialWindow = 65535;
const maxWindow = 2147483647;
const empty = Buffer.alloc(0);
const banned = [
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "http2-settings",
];
const pseudoHeaders = [
  ":method",
  ":scheme",
  ":authority",
  ":path",
  ":status",
  ":protocol",
];

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) * 16777216 +
      (((bytes[offset + 1] ?? 0) << 16) |
        ((bytes[offset + 2] ?? 0) << 8) |
        (bytes[offset + 3] ?? 0))) >>>
    0
  );
}
function writeU32BE(out: Uint8Array, offset: number, value: number): void {
  out[offset] = (value >>> 24) & 0xff;
  out[offset + 1] = (value >>> 16) & 0xff;
  out[offset + 2] = (value >>> 8) & 0xff;
  out[offset + 3] = value & 0xff;
}
function writeFrameHeader(
  out: Uint8Array,
  length: number,
  type: number,
  flags: number,
  id: number,
): void {
  out[0] = (length >>> 16) & 0xff;
  out[1] = (length >>> 8) & 0xff;
  out[2] = length & 0xff;
  out[3] = type & 0xff;
  out[4] = flags & 0xff;
  writeU32BE(out, 5, id);
}
function payload(...words: number[]): Buffer {
  const data = Buffer.allocUnsafe(words.length * 4);
  for (let i = 0; i < words.length; i++) writeU32BE(data, i * 4, words[i] ?? 0);
  return data;
}
function frame(type: number, flags: number, id: number, data: Buffer): Buffer {
  const out = Buffer.allocUnsafe(9 + data.length);
  writeFrameHeader(out, data.length, type, flags, id);
  if (data.length !== 0) data.copy(out, 9);
  return out;
}
type HeaderValue = string | number | readonly string[];
export type OutgoingHttpHeaders = Readonly<
  Record<string, HeaderValue | undefined>
>;
export type IncomingHttpHeaders = Record<
  string,
  string | number | string[] | undefined
>;
type Field = readonly [string, string];
function outgoing(headers: OutgoingHttpHeaders, trailers = false): Field[] {
  const fields: Field[] = [];
  const pseudo = new Set<string>();
  for (const raw of Object.keys(headers)) {
    const value = headers[raw];
    if (value === undefined) continue;
    const name = raw.toLowerCase();
    if (name.startsWith(":")) {
      if (
        trailers ||
        !pseudoHeaders.includes(name) ||
        pseudo.has(name) ||
        Array.isArray(value)
      )
        throw codedError(
          new TypeError(
            '"' + name + '" is an invalid pseudoheader or is used incorrectly',
          ),
          "ERR_HTTP2_INVALID_PSEUDOHEADER",
        );
      pseudo.add(name);
    } else validateHeaderName(name);
    const values: readonly string[] =
      typeof value === "number" || typeof value === "string"
        ? [String(value)]
        : value;
    for (const field of values) {
      validateHeaderValue(name, field);
      if (
        banned.includes(name) ||
        (name === "te" && field.toLowerCase() !== "trailers")
      )
        throw codedError(
          new TypeError("Invalid HTTP/2 header " + name),
          "ERR_HTTP2_INVALID_CONNECTION_HEADERS",
        );
      fields.push([name, field]);
    }
  }
  return fields
    .filter(([key]) => key.startsWith(":"))
    .concat(fields.filter(([key]) => !key.startsWith(":")));
}
function incoming(
  fields: Field[],
  kind: "request" | "response" | "trailers",
): IncomingHttpHeaders {
  const result: IncomingHttpHeaders = Object.create(null);
  let regular = false;
  for (const [name, value] of fields) {
    if (
      banned.includes(name) ||
      name.toLowerCase() !== name ||
      (name === "te" && value !== "trailers")
    )
      throw new Error("Invalid HTTP/2 field");
    validateHeaderValue(name, value);
    if (name.startsWith(":")) {
      if (
        regular ||
        result[name] !== undefined ||
        !pseudoHeaders.includes(name) ||
        kind === "trailers"
      )
        throw new Error("Invalid HTTP/2 pseudo-header");
      if ((name === ":status") === (kind === "request"))
        throw new Error("Unexpected HTTP/2 pseudo-header");
      if (name === ":status" && !/^[1-5][0-9][0-9]$/.test(value))
        throw new Error("Invalid HTTP/2 status");
      result[name] = name === ":status" ? Number(value) : value;
    } else {
      validateHeaderName(name);
      regular = true;
      const previous = result[name];
      if (name === "set-cookie")
        result[name] = (Array.isArray(previous) ? previous : []).concat([
          value,
        ]);
      else if (typeof previous === "string")
        result[name] = previous + (name === "cookie" ? "; " : ", ") + value;
      else result[name] = value;
    }
  }
  if (
    kind === "request" &&
    (result[":method"] === undefined ||
      (result[":method"] !== "CONNECT" &&
        (result[":scheme"] === undefined || result[":path"] === undefined)))
  )
    throw new Error("Missing HTTP/2 request pseudo-header");
  if (kind === "response" && result[":status"] === undefined)
    throw new Error("Missing HTTP/2 response status");
  return result;
}

export interface Settings {
  headerTableSize?: number;
  enablePush?: boolean;
  maxConcurrentStreams?: number;
  initialWindowSize?: number;
  maxFrameSize?: number;
  maxHeaderListSize?: number;
  enableConnectProtocol?: boolean;
}
type Setting =
  | "headerTableSize"
  | "enablePush"
  | "maxConcurrentStreams"
  | "initialWindowSize"
  | "maxFrameSize"
  | "maxHeaderListSize"
  | "enableConnectProtocol";
const settingsKeys: readonly (Setting | null)[] = [
  null,
  "headerTableSize",
  "enablePush",
  "maxConcurrentStreams",
  "initialWindowSize",
  "maxFrameSize",
  "maxHeaderListSize",
  null,
  "enableConnectProtocol",
];
function boolSetting(key: Setting): boolean {
  return key === "enablePush" || key === "enableConnectProtocol";
}
function settingValue(key: Setting, value: number): void {
  if (
    !Number.isInteger(value) ||
    value < 0 ||
    value > 0xffffffff ||
    (boolSetting(key) && value > 1) ||
    (key === "initialWindowSize" && value > maxWindow) ||
    (key === "maxFrameSize" && (value < maxFrame || value > 0xffffff))
  )
    throw new RangeError("Invalid HTTP/2 setting " + key);
}
export function getDefaultSettings(): Settings {
  return {
    headerTableSize: 4096,
    enablePush: true,
    initialWindowSize: initialWindow,
    maxFrameSize: maxFrame,
    maxHeaderListSize: 65535,
    enableConnectProtocol: false,
  };
}
export function getPackedSettings(settings: Settings): Buffer {
  const entries: [number, number][] = [];
  for (let id = 1; id < settingsKeys.length; id++) {
    const key = settingsKeys[id];
    if (key == null) continue;
    const value = settings[key];
    if (value === undefined) continue;
    if (
      boolSetting(key) ? typeof value !== "boolean" : typeof value !== "number"
    )
      throw new TypeError("Invalid HTTP/2 setting " + key);
    settingValue(key, Number(value));
    entries.push([id, Number(value)]);
  }
  const bytes = Buffer.alloc(entries.length * 6);
  const values = view(bytes);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry === undefined) throw new Error("HTTP/2 settings invariant");
    values.setUint16(i * 6, entry[0]);
    values.setUint32(i * 6 + 2, entry[1]);
  }
  return bytes;
}
export function getUnpackedSettings(
  bytes: Uint8Array,
  options: { validate?: boolean } = {},
): Settings {
  if (bytes.length % 6 !== 0) throw new Error("Invalid SETTINGS frame size");
  const values = view(bytes);
  const result: Record<string, number | boolean> = {};
  for (let i = 0; i < bytes.length; i += 6) {
    const key = settingsKeys[values.getUint16(i)];
    if (key == null) continue;
    const value = values.getUint32(i + 2);
    if (options.validate === true) settingValue(key, value);
    result[key] = boolSetting(key) ? value === 1 : value;
  }
  return result;
}

type Listener = (...args: unknown[]) => void;
export interface SessionOptions extends ConnectionOptions {
  settings?: Settings;
  maxOutstandingPings?: number;
  createConnection?: (authority: URL, options: SessionOptions) => Socket;
}
export interface ServerOptions extends TLSOptions {
  settings?: Settings;
  maxOutstandingPings?: number;
  allowHTTP1?: boolean;
}
interface PendingWrite {
  data: Buffer;
  offset: number;
  done: Completion;
}
export class Http2Stream extends Duplex {
  readonly session: Http2Session;
  readonly id: number;
  readonly #server: boolean;
  #sentHeaders: false | OutgoingHttpHeaders = false;
  #receivedHeaders = false;
  #remoteClosed = false;
  #localClosed = false;
  #rstCode = 0;
  #initialReadWindow = initialWindow;
  #readWindow = initialWindow;
  #credit = 0;
  #write: PendingWrite | undefined;
  _sendWindow: number;
  _onTrailers:
    ((headers: IncomingHttpHeaders, raw: string[]) => void) | undefined =
    undefined;
  constructor(session: Http2Session, id: number, server: boolean) {
    super({ allowHalfOpen: true });
    this.session = session;
    this.id = id;
    this.#server = server;
    this._sendWindow =
      session.remoteSettings.initialWindowSize ?? initialWindow;
    this.#initialReadWindow =
      session.localSettings.initialWindowSize ?? initialWindow;
    this.#readWindow = this.#initialReadWindow;
  }
  get headersSent(): boolean {
    return this.#sentHeaders !== false;
  }
  get sentHeaders(): OutgoingHttpHeaders | undefined {
    return this.#sentHeaders || undefined;
  }
  get rstCode(): number {
    return this.#rstCode;
  }
  get pending(): boolean {
    return this.session.connecting;
  }
  respond(
    headers: OutgoingHttpHeaders = {},
    options: { endStream?: boolean } = {},
  ): void {
    if (!this.#server || this.headersSent)
      throw codedError(
        new Error("Response has already been initiated."),
        "ERR_HTTP2_HEADERS_SENT",
      );
    const fields = { ...headers, ":status": headers[":status"] ?? 200 };
    const status = Number(fields[":status"]);
    if (!Number.isInteger(status) || status < 200 || status > 599)
      throw http2Error(
        new RangeError("Invalid status code: " + String(fields[":status"])),
        "ERR_HTTP2_STATUS_INVALID",
      );
    const endStream =
      options.endStream === true || status === 204 || status === 304;
    this._headers(fields, endStream);
    if (onH2ServerStreamFinish.hasSubscribers)
      onH2ServerStreamFinish.publish({
        stream: this,
        headers: fields,
        flags: endStream ? 5 : 4,
      });
    if (this.#localClosed) this.end();
  }
  additionalHeaders(headers: OutgoingHttpHeaders): void {
    if (!this.#server || this.headersSent)
      throw codedError(
        new Error("Response has already been initiated."),
        "ERR_HTTP2_HEADERS_SENT",
      );
    const status = Number(headers[":status"]);
    if (
      !Number.isInteger(status) ||
      status < 100 ||
      status > 199 ||
      status === 101
    )
      throw http2Error(
        new RangeError(
          "Invalid informational status code: " + String(headers[":status"]),
        ),
        "ERR_HTTP2_INVALID_INFO_STATUS",
      );
    this.session._headerFrame(this.id, outgoing(headers), false);
  }
  _headers(headers: OutgoingHttpHeaders, end: boolean): void {
    this.session._headerFrame(this.id, outgoing(headers), end);
    this.#sentHeaders = headers;
    if (end) this.#localClosed = true;
  }
  _receiveHeaders(fields: Field[], flags: number): void {
    const first = !this.#receivedHeaders;
    const kind = !first ? "trailers" : this.#server ? "request" : "response";
    let headers: IncomingHttpHeaders;
    try {
      headers = incoming(fields, kind);
    } catch {
      // RFC 9113 §8.1.1: malformed headers are stream errors, not session errors.
      this.session._send(
        3,
        0,
        this.id,
        payload(constants.NGHTTP2_PROTOCOL_ERROR),
      );
      this._reset(constants.NGHTTP2_PROTOCOL_ERROR);
      return;
    }
    this._deliverHeaders(headers, fields, flags, first);
  }
  _deliverHeaders(
    headers: IncomingHttpHeaders,
    fields: Field[],
    flags: number,
    first: boolean,
  ): void {
    if (
      first &&
      !this.#server &&
      typeof headers[":status"] === "number" &&
      headers[":status"] < 200
    ) {
      this.emit("headers", headers, flags, fields.flat());
      return;
    }
    this.#receivedHeaders = true;
    const raw = fields.flat();
    if (!first) {
      this._onTrailers?.(headers, raw);
      this.emit("trailers", headers, flags, raw);
    } else if (this.#server) {
      if (onH2ServerStreamCreated.hasSubscribers)
        onH2ServerStreamCreated.publish({ stream: this, headers });
      if (onH2ServerStreamStart.hasSubscribers)
        onH2ServerStreamStart.publish({ stream: this, headers });
      this.session._incoming(this, headers, flags, raw);
    } else {
      if (onH2ClientStreamFinish.hasSubscribers)
        onH2ClientStreamFinish.publish({ stream: this, headers, flags });
      this.emit("response", headers, flags, raw);
    }
    if ((flags & 1) !== 0 && !this.destroyed) this._receiveEnd();
  }
  _receiveData(data: Buffer, wireBytes: number): void {
    if (!this.#receivedHeaders || this.#remoteClosed)
      throw new Error("Unexpected HTTP/2 DATA");
    this.#readWindow -= wireBytes;
    if (this.#readWindow < 0) throw new Error("HTTP/2 stream window exceeded");
    this.#credit += wireBytes;
    if (data.length === 0 || this.push(data)) this._read(0);
  }
  _receiveEnd(): void {
    if (this.#remoteClosed) throw new Error("HTTP/2 stream already ended");
    this.#remoteClosed = true;
    this.push(null);
  }
  override _read(_size: number): void {
    const threshold = Math.max(1, this.#initialReadWindow >>> 1);
    if (this.#credit < threshold) return;
    const credit = this.#credit;
    this.#credit = 0;
    this.#readWindow += credit;
    if (!this.#remoteClosed) this.session._send(8, 0, this.id, payload(credit));
  }
  override _write(
    chunk: unknown,
    _encoding: string | undefined,
    done: Completion,
  ): void {
    if (this.#localClosed) {
      done(new Error("HTTP/2 stream already ended"));
      return;
    }
    if (this.#server && !this.headersSent) this.respond();
    if (!(chunk instanceof Uint8Array)) {
      done(new TypeError("Expected HTTP/2 stream bytes"));
      return;
    }
    const data = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    if (!this.#server && onH2ClientStreamBodyChunkSent.hasSubscribers)
      onH2ClientStreamBodyChunkSent.publish({
        stream: this,
        writevChunks: [{ chunk: data }],
      });
    this.#write = { data, offset: 0, done };
    this._flushData();
  }
  _flushData(): void {
    const job = this.#write;
    if (job === undefined || this.destroyed) return;
    const remaining = job.data.length - job.offset;
    if (remaining === 0) {
      this.#write = undefined;
      job.done();
      return;
    }
    // Batch up to 4 frames per turn while window allows to avoid per-frame
    // nextTick stalls while keeping stream multiplexing fair.
    const frames: Buffer[] = [];
    for (let count = 0; count < 4; count++) {
      const left = job.data.length - job.offset;
      if (left === 0) break;
      const size = this.session._takeSendWindow(
        Math.min(left, this._sendWindow),
      );
      if (size <= 0) break;
      const at = job.offset;
      job.offset += size;
      this._sendWindow -= size;
      frames.push(
        at === 0 && size === job.data.length
          ? job.data
          : job.data.subarray(at, at + size),
      );
    }
    if (frames.length === 0) return;
    const last = frames.length - 1;
    const onDone: Completion = (error) => {
      if (error) {
        this.#write = undefined;
        job.done(error);
      } else this._flushData();
    };
    const corked = frames.length > 1 && !this.session.connecting;
    if (corked) this.session.socket.cork();
    try {
      for (let i = 0; i < frames.length; i++) {
        const chunk = frames[i];
        if (chunk === undefined) continue;
        this.session._send(
          0,
          0,
          this.id,
          chunk,
          i === last ? onDone : undefined,
        );
      }
    } finally {
      if (corked) this.session.socket.uncork();
    }
  }
  override _final(done: Completion): void {
    if (this.#localClosed) {
      done();
      return;
    }
    if (this.#server && !this.headersSent) this.respond();
    this.#localClosed = true;
    if (!this.#server && onH2ClientStreamBodySent.hasSubscribers)
      onH2ClientStreamBodySent.publish({ stream: this });
    this.session._send(0, 1, this.id, empty, done);
  }
  override _destroy(error: Error | null, done: Completion): void {
    this.session._retire(
      this,
      !this.#remoteClosed || !this.#localClosed,
      this.#rstCode || constants.NGHTTP2_CANCEL,
    );
    if (error !== null) {
      const errorCh = this.#server
        ? onH2ServerStreamError
        : onH2ClientStreamError;
      if (errorCh.hasSubscribers) errorCh.publish({ stream: this, error });
    }
    const closeCh = this.#server
      ? onH2ServerStreamClose
      : onH2ClientStreamClose;
    if (closeCh.hasSubscribers) closeCh.publish({ stream: this });
    done(error);
  }
  _reset(code: number): void {
    this.#rstCode = code;
    this.#remoteClosed = true;
    this.#localClosed = true;
    if (code !== 0 && code !== constants.NGHTTP2_CANCEL)
      this.destroy(
        codedError(
          new Error("Stream closed with error code " + nghttp2ErrorName(code)),
          "ERR_HTTP2_STREAM_ERROR",
        ),
      );
    else this.destroy();
  }
  close(code = 0, callback?: Listener): void {
    if (callback !== undefined) this.once("close", callback);
    if (!this.destroyed) {
      this.session._send(3, 0, this.id, payload(code));
      this._reset(code);
    }
  }
}

interface HeaderBlock {
  id: number;
  flags: number;
  fragments: Buffer[];
  size: number;
}
export class Http2Session extends EventEmitter {
  readonly socket: Socket;
  readonly type: number;
  readonly #authority: URL | null;
  readonly #decoder: HpackDecoder;
  readonly #streams = new Map<number, Http2Stream>();
  readonly #settingsCallbacks: Array<
    (error: Error | null, settings: Settings, duration: number) => void
  > = [];
  readonly #outgoing: Buffer[] = [];
  readonly #chunks: Buffer[] = [];
  #chunkIndex = 0;
  #headOffset = 0;
  #bufferedBytes = 0;
  #header: HeaderBlock | null = null;
  #prefaceOffset = 0;
  #peerSettings = false;
  #next = 1;
  #last = 0;
  #closed = false;
  #destroyed = false;
  #connecting: boolean;
  #sendWindow = initialWindow;
  #receiveWindow = initialWindow;
  #receiveConsumed = 0;
  #shutdownStarted = false;
  #localSettings: Settings;
  #remoteSettings = getDefaultSettings();
  readonly #maxOutstandingPings: number;
  readonly #pings: Array<{
    data: Buffer;
    start: number;
    done: (error: Error | null, duration: number, data: Buffer) => void;
  }> = [];
  constructor(
    socket: Socket,
    authority: URL | null,
    options: { settings?: Settings; maxOutstandingPings?: number },
  ) {
    super();
    this.socket = socket;
    this.#authority = authority;
    this.type = authority === null ? 0 : 1;
    this.#connecting = authority !== null;
    this.#maxOutstandingPings = options.maxOutstandingPings ?? 10;
    this.#localSettings = { ...getDefaultSettings(), ...options.settings };
    if (authority !== null) this.#localSettings.enablePush = false;
    this.#decoder = new HpackDecoder(this.#localSettings.headerTableSize);
    const settings = { ...options.settings };
    if (authority !== null) settings.enablePush = false;
    else delete settings.enablePush;
    const initial = getPackedSettings(settings);
    socket.on("data", (chunk) => {
      if (chunk instanceof Uint8Array)
        this.#receive(
          Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength),
        );
      else this.destroy(new TypeError("Expected HTTP/2 transport bytes"));
    });
    socket.on("error", (error) =>
      this.destroy(error instanceof Error ? error : new Error(String(error))),
    );
    socket.on("end", () => socket.end());
    socket.on("close", () => {
      this.#destroyed = true;
      for (const stream of this.#streams.values())
        stream._reset(constants.NGHTTP2_CANCEL);
      this.emit("close");
    });
    this.#settingsCallbacks.push(() => {});
    const ready = (): void => {
      this.#connecting = false;
      if (authority !== null) socket.write(preface);
      socket.write(frame(4, 0, 0, initial));
      for (const data of this.#outgoing) socket.write(data);
      this.#outgoing.length = 0;
      this.emit("connect", this, socket);
    };
    if (authority === null) ready();
    else if (authority.protocol === "https:")
      socket.once("secureConnect", () => {
        if (!(socket instanceof TLSSocket) || socket.alpnProtocol !== "h2") {
          this.destroy(
            codedError(
              new Error("Peer did not negotiate h2"),
              "ERR_HTTP2_ERROR",
            ),
          );
          return;
        }
        ready();
      });
    else if (socket.connecting) socket.once("connect", ready);
    else queueMicrotask(ready);
  }
  get connecting(): boolean {
    return this.#connecting;
  }
  get destroyed(): boolean {
    return this.#destroyed;
  }
  get closed(): boolean {
    return this.#closed;
  }
  get localSettings(): Settings {
    return { ...this.#localSettings };
  }
  get remoteSettings(): Settings {
    return { ...this.#remoteSettings };
  }
  get pendingSettingsAck(): boolean {
    return this.#settingsCallbacks.length > 0;
  }
  get encrypted(): boolean {
    return this.#authority?.protocol === "https:" || "encrypted" in this.socket;
  }
  get alpnProtocol(): string {
    return this.encrypted ? "h2" : "h2c";
  }
  request(
    headers: OutgoingHttpHeaders = {},
    options: { endStream?: boolean; signal?: AbortSignal } = {},
  ): Http2Stream {
    const authority = this.#authority;
    if (
      authority === null ||
      this.#closed ||
      this.#destroyed ||
      this.#next > maxWindow
    )
      throw codedError(
        new Error("HTTP/2 session is closed"),
        "ERR_HTTP2_INVALID_SESSION",
      );
    const method = headers[":method"] ?? "GET";
    const fields: OutgoingHttpHeaders =
      method === "CONNECT"
        ? {
            ":method": method,
            ":authority": authority.host,
            ...headers,
          }
        : {
            ":method": method,
            ":path": "/",
            ":scheme": authority.protocol.slice(0, -1),
            ":authority": authority.host,
            ...headers,
          };
    outgoing(fields);
    const id = this.#next;
    this.#next += 2;
    const stream = new Http2Stream(this, id, false);
    this.#streams.set(id, stream);
    if (onH2ClientStreamCreated.hasSubscribers)
      onH2ClientStreamCreated.publish({ stream, headers: fields });
    const end =
      options.endStream ??
      (method === "GET" || method === "HEAD" || method === "DELETE");
    stream._headers(fields, end);
    if (onH2ClientStreamStart.hasSubscribers)
      onH2ClientStreamStart.publish({ stream, headers: fields });
    if (end) {
      if (onH2ClientStreamBodySent.hasSubscribers)
        onH2ClientStreamBodySent.publish({ stream });
      stream.end();
    }
    if (options.signal !== undefined) {
      const signal = options.signal;
      const abort = (): void => stream.close(constants.NGHTTP2_CANCEL);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) queueMicrotask(abort);
      stream.once("close", () => signal.removeEventListener("abort", abort));
    }
    return stream;
  }
  _send(
    type: number,
    flags: number,
    id: number,
    bytes: Buffer,
    done?: Completion,
  ): void {
    if (this.#destroyed) {
      done?.(new Error("HTTP/2 session destroyed"));
      return;
    }
    if (bytes.length <= 64) {
      const data = frame(type, flags, id, bytes);
      if (this.#connecting) {
        this.#outgoing.push(data);
        done?.();
      } else this.socket._writeParts(data, undefined, undefined, done);
      return;
    }
    const header = Buffer.allocUnsafe(9);
    writeFrameHeader(header, bytes.length, type, flags, id);
    if (this.#connecting) {
      this.#outgoing.push(header, bytes);
      done?.();
      return;
    }
    this.socket._writeParts(header, bytes, undefined, done);
  }
  _headerFrame(id: number, fields: Field[], end: boolean): void {
    const encoded = encodeHpack(fields);
    const size = this.#remoteSettings.maxFrameSize ?? maxFrame;
    this._send(
      1,
      (end ? 1 : 0) | (encoded.length <= size ? 4 : 0),
      id,
      encoded.subarray(0, size),
    );
    for (let offset = size; offset < encoded.length; offset += size)
      this._send(
        9,
        offset + size >= encoded.length ? 4 : 0,
        id,
        encoded.subarray(offset, offset + size),
      );
  }
  _takeSendWindow(available: number): number {
    const size = Math.max(
      0,
      Math.min(
        available,
        this.#sendWindow,
        this.#remoteSettings.maxFrameSize ?? maxFrame,
      ),
    );
    this.#sendWindow -= size;
    return size;
  }
  _onStream:
    | ((
        stream: Http2Stream,
        headers: IncomingHttpHeaders,
        flags: number,
        raw: string[],
      ) => void)
    | undefined = undefined;
  _incoming(
    stream: Http2Stream,
    headers: IncomingHttpHeaders,
    flags: number,
    raw: string[],
  ): void {
    this.emit("stream", stream, headers, flags, raw);
    this._onStream?.(stream, headers, flags, raw);
  }
  _retire(stream: Http2Stream, reset: boolean, code: number): void {
    if (reset) this._send(3, 0, stream.id, payload(code));
    this.#streams.delete(stream.id);
    this.#maybeClose();
  }
  settings(
    values: Settings,
    callback?: (
      error: Error | null,
      settings: Settings,
      duration: number,
    ) => void,
  ): void {
    const data = getPackedSettings(values);
    // Initial receive window and table limits are negotiated at construction.
    if (
      values.headerTableSize !== undefined ||
      values.initialWindowSize !== undefined ||
      values.maxFrameSize !== undefined
    )
      throw new Error(
        "Changing HTTP/2 framing settings after connection is unsupported",
      );
    this.#localSettings = { ...this.#localSettings, ...values };
    this.#settingsCallbacks.push(callback ?? (() => {}));
    this._send(4, 0, 0, data);
  }
  ping(
    payloadOrCallback:
      | Uint8Array
      | ((err: Error | null, duration: number, bytes: Buffer) => void),
    callback?: (err: Error | null, duration: number, bytes: Buffer) => void,
  ): boolean {
    const hasPayload = typeof payloadOrCallback !== "function";
    const bytes = hasPayload ? Buffer.from(payloadOrCallback) : Buffer.alloc(8);
    const done = hasPayload ? callback : payloadOrCallback;
    if (typeof done !== "function")
      throw codedError(
        new TypeError('The "callback" argument must be of type function'),
        "ERR_INVALID_ARG_TYPE",
      );
    if (bytes.length !== 8)
      throw http2Error(
        new RangeError("HTTP2 ping payload must be 8 bytes"),
        "ERR_HTTP2_PING_LENGTH",
      );
    if (
      this.#closed ||
      this.#destroyed ||
      this.#pings.length >= this.#maxOutstandingPings
    ) {
      const error = http2Error(
        new Error("The pending ping was canceled"),
        "ERR_HTTP2_PING_CANCEL",
      );
      queueMicrotask(() => done(error, 0, empty));
      return false;
    }
    this.#pings.push({ data: bytes, start: Date.now(), done });
    this._send(6, 0, 0, bytes);
    return true;
  }
  goaway(code = 0, lastStreamID = this.#last, opaqueData?: Uint8Array): void {
    this._send(
      7,
      0,
      0,
      opaqueData === undefined
        ? payload(lastStreamID, code)
        : Buffer.concat([payload(lastStreamID, code), opaqueData]),
    );
  }
  close(callback?: Listener): void {
    if (callback !== undefined) this.once("close", callback);
    if (!this.#closed && !this.#destroyed) {
      this.#closed = true;
      this.goaway();
      this.#maybeClose();
    }
  }
  destroy(
    error?: Error,
    code = error === undefined ? 0 : constants.NGHTTP2_INTERNAL_ERROR,
  ): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#closed = true;
    for (const stream of this.#streams.values())
      stream._reset(constants.NGHTTP2_CANCEL);
    this.#streams.clear();
    const pings = this.#pings.splice(0);
    const pingError =
      error ??
      http2Error(
        new Error("The pending ping was canceled"),
        "ERR_HTTP2_PING_CANCEL",
      );
    for (const ping of pings) ping.done(pingError, 0, ping.data);
    if (error !== undefined) this.emit("error", error);
    if (this.#connecting || code === 0) this.socket.destroy();
    else this.socket.end(frame(7, 0, 0, payload(this.#last, code)));
  }
  ref(): void {
    this.socket.ref();
  }
  unref(): void {
    this.socket.unref();
  }
  setTimeout(milliseconds: number, callback?: Listener): Http2Session {
    this.socket.setTimeout(milliseconds, () => {
      if (callback !== undefined) callback();
      this.emit("timeout");
    });
    return this;
  }
  #maybeClose(): void {
    if (
      this.#closed &&
      !this.#destroyed &&
      !this.#shutdownStarted &&
      this.#streams.size === 0
    ) {
      this.#shutdownStarted = true;
      this.socket.end();
    }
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
  #takeBytes(count: number): Buffer {
    if (count === 0) return empty;
    const head = this.#chunks[this.#chunkIndex];
    if (head === undefined) return empty;
    const start = this.#headOffset;
    const avail = head.length - start;
    if (count <= avail) {
      const out =
        start === 0 && count === head.length
          ? head
          : head.subarray(start, start + count);
      this.#consume(count);
      return out;
    }
    const out = Buffer.allocUnsafe(count);
    let written = 0;
    let remaining = count;
    this.#bufferedBytes -= count;
    while (remaining > 0 && this.#chunkIndex < this.#chunks.length) {
      const chunk = this.#chunks[this.#chunkIndex];
      if (chunk === undefined) break;
      const offset = this.#headOffset;
      const chunkAvail = chunk.length - offset;
      const take = remaining < chunkAvail ? remaining : chunkAvail;
      chunk.copy(out, written, offset, offset + take);
      written += take;
      remaining -= take;
      if (take < chunkAvail) {
        this.#headOffset = offset + take;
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
  #receive(chunk: Buffer): void {
    try {
      if (this.#destroyed) return;
      if (chunk.length > 0) {
        this.#chunks.push(chunk);
        this.#bufferedBytes += chunk.length;
      }
      if (this.#authority === null && this.#prefaceOffset < preface.length) {
        const length = Math.min(
          this.#bufferedBytes,
          preface.length - this.#prefaceOffset,
        );
        const bytes = this.#takeBytes(length);
        if (
          bytes.toString("latin1") !==
          preface.slice(this.#prefaceOffset, this.#prefaceOffset + length)
        )
          throw new Error("Invalid HTTP/2 client preface");
        this.#prefaceOffset += length;
        if (this.#prefaceOffset < preface.length) return;
      }
      const maxFrameSize = this.#localSettings.maxFrameSize ?? maxFrame;
      while (this.#bufferedBytes >= 9 && !this.#destroyed) {
        const head = this.#chunks[this.#chunkIndex];
        if (head === undefined) break;
        const start = this.#headOffset;
        let length: number;
        let type: number;
        let flags: number;
        let id: number;
        let data: Buffer;
        if (head.length - start >= 9) {
          length =
            ((head[start] ?? 0) << 16) |
            ((head[start + 1] ?? 0) << 8) |
            (head[start + 2] ?? 0);
          if (length > maxFrameSize)
            throw new SessionProtocolError(
              "HTTP/2 frame exceeds maximum size",
              constants.NGHTTP2_FRAME_SIZE_ERROR,
            );
          if (this.#bufferedBytes < 9 + length) return;
          type = head[start + 3] ?? 0;
          flags = head[start + 4] ?? 0;
          id = readU32BE(head, start + 5) & maxWindow;
          if (start + 9 + length <= head.length) {
            data =
              length === 0
                ? empty
                : head.subarray(start + 9, start + 9 + length);
            this.#consume(9 + length);
          } else {
            this.#consume(9);
            data = this.#takeBytes(length);
          }
        } else {
          length =
            (this.#peekByte(0) << 16) |
            (this.#peekByte(1) << 8) |
            this.#peekByte(2);
          if (length > maxFrameSize)
            throw new SessionProtocolError(
              "HTTP/2 frame exceeds maximum size",
              constants.NGHTTP2_FRAME_SIZE_ERROR,
            );
          if (this.#bufferedBytes < 9 + length) return;
          type = this.#peekByte(3);
          flags = this.#peekByte(4);
          id =
            (((this.#peekByte(5) & 0x7f) * 16777216 +
              ((this.#peekByte(6) << 16) |
                (this.#peekByte(7) << 8) |
                this.#peekByte(8))) >>>
              0) &
            maxWindow;
          this.#consume(9);
          data = this.#takeBytes(length);
        }
        if (!this.#peerSettings && (type !== 4 || (flags & 1) !== 0))
          throw new Error("Expected initial HTTP/2 SETTINGS");
        if (this.#header !== null && (type !== 9 || id !== this.#header.id))
          throw new Error("Interleaved HTTP/2 header block");
        this.#frame(type, flags, id, data);
      }
    } catch (error) {
      const ngCode =
        error instanceof SessionProtocolError
          ? error.nghttp2Code
          : constants.NGHTTP2_PROTOCOL_ERROR;
      this.destroy(
        codedError(
          new Error(error instanceof Error ? error.message : String(error)),
          "ERR_HTTP2_ERROR",
        ),
        ngCode,
      );
    }
  }
  #frame(type: number, flags: number, id: number, data: Buffer): void {
    const stream = this.#streams.get(id);
    if (type === 4) {
      if (id !== 0) throw new Error("SETTINGS frame on a stream");
      if ((flags & 1) !== 0) {
        const done = this.#settingsCallbacks.shift();
        if (data.length !== 0 || done === undefined)
          throw new Error("Unexpected SETTINGS acknowledgement");
        done(null, this.localSettings, 0);
        this.emit("localSettings", this.localSettings);
      } else {
        this.#peerSettings = true;
        const values = getUnpackedSettings(data, { validate: true });
        if (this.#authority !== null && values.enablePush !== undefined)
          throw new Error("A server cannot advertise ENABLE_PUSH");
        if (values.initialWindowSize !== undefined) {
          const delta =
            values.initialWindowSize -
            (this.#remoteSettings.initialWindowSize ?? initialWindow);
          for (const item of this.#streams.values()) item._sendWindow += delta;
        }
        this.#remoteSettings = { ...this.#remoteSettings, ...values };
        this._send(4, 1, 0, empty);
        this.emit("remoteSettings", this.remoteSettings);
        for (const item of this.#streams.values()) item._flushData();
      }
    } else if (type === 0) {
      if (id === 0) throw new Error("DATA frame requires a stream");
      this.#receiveWindow -= data.length;
      if (this.#receiveWindow < 0)
        throw new Error("HTTP/2 connection window exceeded");
      const content = this.#unpadded(data, flags, false);
      if (stream !== undefined) {
        stream._receiveData(content, data.length);
        if ((flags & 1) !== 0) stream._receiveEnd();
      } else this._send(3, 0, id, payload(constants.NGHTTP2_STREAM_CLOSED));
      if (data.length !== 0) {
        this.#receiveConsumed += data.length;
        if (this.#receiveConsumed >= initialWindow >>> 1) {
          const increment = this.#receiveConsumed;
          this.#receiveConsumed = 0;
          this.#receiveWindow += increment;
          this._send(8, 0, 0, payload(increment));
        }
      }
    } else if (type === 1) {
      if (id === 0) throw new Error("HEADERS frame requires a stream");
      const fragment = this.#unpadded(data, flags, (flags & 32) !== 0);
      this.#header = {
        id,
        flags,
        fragments: [fragment],
        size: fragment.length,
      };
      if ((flags & 4) !== 0) this.#deliver();
    } else if (type === 9) {
      const block = this.#header;
      if (block === null) throw new Error("Unexpected CONTINUATION");
      block.size += data.length;
      if (block.size > 65536) throw new Error("HTTP/2 header block too large");
      block.fragments.push(data);
      if ((flags & 4) !== 0) this.#deliver();
    } else if (type === 8) {
      if (data.length !== 4)
        throw new Error("Invalid WINDOW_UPDATE frame size");
      const increment = readU32BE(data, 0) & maxWindow;
      if (increment === 0) throw new Error("Invalid WINDOW_UPDATE increment");
      if (id === 0) {
        this.#sendWindow += increment;
        if (this.#sendWindow > maxWindow)
          throw new Error("HTTP/2 connection window overflow");
        for (const item of this.#streams.values()) item._flushData();
      } else if (stream !== undefined) {
        stream._sendWindow += increment;
        if (stream._sendWindow > maxWindow)
          throw new Error("HTTP/2 stream window overflow");
        stream._flushData();
      }
    } else if (type === 3) {
      if (id === 0 || data.length !== 4)
        throw new Error("Invalid RST_STREAM frame");
      stream?._reset(readU32BE(data, 0));
    } else if (type === 6) {
      if (id !== 0 || data.length !== 8) throw new Error("Invalid PING frame");
      if ((flags & 1) === 0) {
        this._send(6, 1, 0, data);
        this.emit("ping", data);
      } else {
        const index = this.#pings.findIndex((entry) =>
          entry.data.every((byte, i) => byte === data[i]),
        );
        if (index !== -1) {
          const [ping] = this.#pings.splice(index, 1);
          if (ping !== undefined)
            ping.done(null, Date.now() - ping.start, data);
        }
      }
    } else if (type === 7) {
      if (id !== 0 || data.length < 8) throw new Error("Invalid GOAWAY frame");
      const last = readU32BE(data, 0) & maxWindow;
      const code = readU32BE(data, 4);
      this.#closed = true;
      this.emit("goaway", code, last, data.subarray(8));
      if (code !== constants.NGHTTP2_NO_ERROR) {
        this.destroy(
          http2Error(
            new Error("Session closed with error code " + code),
            "ERR_HTTP2_SESSION_ERROR",
          ),
          0,
        );
        return;
      }
      for (const item of this.#streams.values())
        if (this.#authority !== null && item.id > last)
          item._reset(constants.NGHTTP2_REFUSED_STREAM);
      this.#maybeClose();
    } else if (type === 5) throw new Error("HTTP/2 server push is disabled");
  }
  #unpadded(data: Buffer, flags: number, priority: boolean): Buffer {
    const padded = (flags & 8) !== 0;
    const padding = padded ? data[0] : 0;
    const offset = (padded ? 1 : 0) + (priority ? 5 : 0);
    if (padding === undefined || offset + padding > data.length)
      throw new Error("Invalid HTTP/2 padding");
    return data.subarray(offset, data.length - padding);
  }
  #deliver(): void {
    const block = this.#header;
    if (block === null) throw new Error("HTTP/2 header block invariant");
    this.#header = null;
    let fields: Field[];
    try {
      fields = this.#decoder.decode(Buffer.concat(block.fragments));
    } catch (error) {
      throw new SessionProtocolError(
        error instanceof Error ? error.message : String(error),
        constants.NGHTTP2_COMPRESSION_ERROR,
      );
    }
    let stream = this.#streams.get(block.id);
    if (stream === undefined) {
      if (
        this.#authority !== null ||
        block.id % 2 !== 1 ||
        block.id <= this.#last
      )
        throw new Error("Unexpected HTTP/2 stream identifier");
      this.#last = block.id;
      if (
        this.#closed ||
        this.#streams.size >=
          (this.#localSettings.maxConcurrentStreams ?? Infinity)
      ) {
        this._send(3, 0, block.id, payload(constants.NGHTTP2_REFUSED_STREAM));
        return;
      }
      // RFC 9113 §8.1.1: malformed request headers reset only this stream
      // without creating/emitting a server stream or terminating the session.
      let headers: IncomingHttpHeaders;
      try {
        headers = incoming(fields, "request");
      } catch {
        this._send(3, 0, block.id, payload(constants.NGHTTP2_PROTOCOL_ERROR));
        return;
      }
      stream = new Http2Stream(this, block.id, true);
      this.#streams.set(block.id, stream);
      stream._deliverHeaders(headers, fields, block.flags, true);
      return;
    }
    stream._receiveHeaders(fields, block.flags);
  }
}

export class Http2ServerRequest extends Readable<Buffer> {
  readonly stream: Http2Stream;
  readonly headers: IncomingHttpHeaders;
  readonly rawHeaders: string[];
  trailers: IncomingHttpHeaders = Object.create(null);
  rawTrailers: string[] = [];
  readonly httpVersion = "2.0";
  readonly httpVersionMajor = 2;
  readonly httpVersionMinor = 0;
  url: string;
  complete = false;
  aborted = false;
  constructor(
    stream: Http2Stream,
    headers: IncomingHttpHeaders,
    rawHeaders: string[] = [],
  ) {
    super();
    this.stream = stream;
    this.headers = headers;
    this.rawHeaders = rawHeaders;
    this.url = typeof headers[":path"] === "string" ? headers[":path"] : "";
    stream.on("data", (chunk: unknown) => {
      if (chunk instanceof Uint8Array) {
        const buf = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        if (!this.push(buf)) stream.pause();
      }
    });
    stream.on("end", () => {
      this.complete = true;
      this.push(null);
    });
    stream._onTrailers = (trailers, raw) => {
      this.trailers = trailers;
      this.rawTrailers = raw;
    };
    stream.on("aborted", () => {
      this.aborted = true;
      this.emit("aborted");
    });
    stream.on("error", (error: unknown) => {
      if (this.listenerCount("error") > 0)
        this.destroy(error instanceof Error ? error : new Error(String(error)));
      else this.destroy();
    });
    stream.on("close", () => {
      if (!this.complete) this.aborted = true;
      if (!this.destroyed) this.destroy();
    });
  }
  get method(): string {
    return typeof this.headers[":method"] === "string"
      ? this.headers[":method"]
      : "";
  }
  get authority(): string {
    const value = this.headers[":authority"] ?? this.headers["host"];
    return typeof value === "string" ? value : "";
  }
  get scheme(): string {
    return typeof this.headers[":scheme"] === "string"
      ? this.headers[":scheme"]
      : "";
  }
  get socket(): Socket {
    return this.stream.session.socket;
  }
  get connection(): Socket {
    return this.stream.session.socket;
  }
  override _read(_size: number): void {
    if (!this.stream.destroyed) this.stream.resume();
  }
  override _destroy(error: Error | null, done: Completion): void {
    if (!this.stream.destroyed && error !== null) this.stream.destroy(error);
    done(error);
  }
}

export class Http2ServerResponse extends EventEmitter {
  readonly stream: Http2Stream;
  statusCode = 200;
  statusMessage = "";
  readonly #headers = new Map<string, HeaderValue>();
  readonly #head: boolean;
  #writableEnded = false;
  #writableFinished = false;
  constructor(stream: Http2Stream, head = false) {
    super();
    this.stream = stream;
    this.#head = head;
    stream.on("finish", () => {
      this.#writableFinished = true;
      this.emit("finish");
    });
    stream.on("close", () => {
      this.emit("close");
    });
    stream.on("drain", () => {
      this.emit("drain");
    });
    stream.on("error", (error: unknown) => {
      if (this.listenerCount("error") > 0) this.emit("error", error);
    });
  }
  get headersSent(): boolean {
    return this.stream.headersSent;
  }
  get socket(): Socket {
    return this.stream.session.socket;
  }
  get connection(): Socket {
    return this.stream.session.socket;
  }
  get finished(): boolean {
    return this.#writableFinished;
  }
  get writableEnded(): boolean {
    return this.#writableEnded;
  }
  get writableFinished(): boolean {
    return this.#writableFinished;
  }
  #assertHeadersNotSent(): void {
    if (this.headersSent)
      throw codedError(
        new Error("Response has already been initiated."),
        "ERR_HTTP2_HEADERS_SENT",
      );
  }
  setHeader(name: string, value: HeaderValue): this {
    this.#assertHeadersNotSent();
    const lower = name.toLowerCase();
    validateHeaderName(lower);
    if (Array.isArray(value)) {
      for (const item of value) validateHeaderValue(lower, item);
    } else validateHeaderValue(lower, value);
    this.#headers.set(lower, value);
    return this;
  }
  getHeader(name: string): HeaderValue | undefined {
    return this.#headers.get(name.toLowerCase());
  }
  getHeaders(): Record<string, HeaderValue> {
    const out: Record<string, HeaderValue> = Object.create(null);
    for (const [key, value] of this.#headers) out[key] = value;
    return out;
  }
  getHeaderNames(): string[] {
    return Array.from(this.#headers.keys());
  }
  hasHeader(name: string): boolean {
    return this.#headers.has(name.toLowerCase());
  }
  removeHeader(name: string): void {
    this.#assertHeadersNotSent();
    this.#headers.delete(name.toLowerCase());
  }
  #noBody(): boolean {
    return this.#head || this.statusCode === 204 || this.statusCode === 304;
  }
  #sendHeaders(endStream: boolean): void {
    const out: Record<string, HeaderValue | undefined> = {
      ":status": this.statusCode,
    };
    for (const [key, value] of this.#headers) out[key] = value;
    this.stream.respond(out, { endStream: endStream || this.#noBody() });
  }
  writeHead(
    statusCode: number,
    statusMessageOrHeaders?: string | OutgoingHttpHeaders,
    headers?: OutgoingHttpHeaders,
  ): this {
    this.#assertHeadersNotSent();
    this.statusCode = statusCode;
    let map: OutgoingHttpHeaders | undefined;
    if (typeof statusMessageOrHeaders === "string") {
      this.statusMessage = statusMessageOrHeaders;
      map = headers;
    } else map = statusMessageOrHeaders;
    if (map !== undefined) {
      for (const key of Object.keys(map)) {
        const value = map[key];
        if (value !== undefined) this.setHeader(key, value);
      }
    }
    this.#sendHeaders(false);
    return this;
  }
  write(
    chunk: string | Uint8Array,
    encodingOrCallback?: string | Completion,
    callback?: Completion,
  ): boolean {
    const encoding =
      typeof encodingOrCallback === "string" ? encodingOrCallback : "utf8";
    const done =
      typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
    if (!this.headersSent) this.#sendHeaders(false);
    if (this.#noBody()) {
      if (done !== undefined) queueMicrotask(() => done());
      return true;
    }
    const data =
      typeof chunk === "string" ? Buffer.from(chunk, encoding) : chunk;
    return this.stream.write(data, done);
  }
  end(
    dataOrCallback?: string | Uint8Array | Completion,
    encodingOrCallback?: string | Completion,
    callback?: Completion,
  ): this {
    let data: string | Uint8Array | undefined;
    let encoding = "utf8";
    let done: Completion | undefined;
    if (typeof dataOrCallback === "function") done = dataOrCallback;
    else {
      data = dataOrCallback;
      if (typeof encodingOrCallback === "function") done = encodingOrCallback;
      else {
        if (typeof encodingOrCallback === "string")
          encoding = encodingOrCallback;
        done = callback;
      }
    }
    if (this.#writableEnded) {
      if (done !== undefined) queueMicrotask(() => done());
      return this;
    }
    this.#writableEnded = true;
    const payloadData =
      data === undefined
        ? undefined
        : typeof data === "string"
          ? Buffer.from(data, encoding)
          : data;
    if (!this.headersSent) {
      if (
        payloadData === undefined ||
        payloadData.length === 0 ||
        this.#noBody()
      ) {
        this.#sendHeaders(true);
        if (done !== undefined) {
          if (this.#writableFinished) queueMicrotask(() => done());
          else this.once("finish", () => done());
        }
        return this;
      }
      this.#sendHeaders(false);
    }
    if (this.#noBody()) {
      if (done !== undefined) queueMicrotask(() => done());
      return this;
    }
    if (payloadData !== undefined && payloadData.length > 0)
      this.stream.end(payloadData, done);
    else this.stream.end(done);
    return this;
  }
}

export type RequestListener = (
  request: Http2ServerRequest,
  response: Http2ServerResponse,
) => void;

function attach(
  server: NetServer,
  secure: boolean,
  options: ServerOptions,
  onRequestHandler?: RequestListener,
): NetServer {
  if (onRequestHandler !== undefined)
    server.on("request", (req: unknown, res: unknown) => {
      if (
        req instanceof Http2ServerRequest &&
        res instanceof Http2ServerResponse
      )
        onRequestHandler(req, res);
    });
  server.on(secure ? "secureConnection" : "connection", (input: unknown) => {
    if (!(input instanceof Socket))
      throw new TypeError("Expected HTTP/2 transport socket");
    const socket = input;
    if (
      secure &&
      (!(socket instanceof TLSSocket) || socket.alpnProtocol !== "h2")
    ) {
      if (!server.emit("unknownProtocol", socket)) socket.destroy();
      return;
    }
    const session = new Http2Session(socket, null, options);
    session._onStream = (stream, headers, flags, raw) => {
      server.emit("stream", stream, headers, flags, raw);
      if (server.listenerCount("request") > 0) {
        const request = new Http2ServerRequest(stream, headers, raw);
        const response = new Http2ServerResponse(
          stream,
          request.method === "HEAD",
        );
        server.emit("request", request, response);
      }
    };
    session.on("error", (error) => {
      server.emit("sessionError", error, session);
    });
    server.emit("session", session);
  });
  return server;
}
export function createServer(
  options?: ServerOptions | RequestListener,
  onRequestHandler?: RequestListener,
): NetServer {
  const opts = typeof options === "function" ? {} : (options ?? {});
  const handler = typeof options === "function" ? options : onRequestHandler;
  return attach(tcpServer(), false, opts, handler);
}
export function createSecureServer(
  options: ServerOptions | RequestListener = {},
  onRequestHandler?: RequestListener,
): NetServer {
  const opts = typeof options === "function" ? {} : options;
  const handler = typeof options === "function" ? options : onRequestHandler;
  if (opts.allowHTTP1 === true)
    throw new Error("HTTP/1 fallback on HTTP/2 servers is unsupported");
  return attach(
    tlsServer({ ...opts, ALPNProtocols: ["h2"] }),
    true,
    opts,
    handler,
  );
}
export function connect(
  authority: string | URL,
  options?: SessionOptions | Listener,
  listener?: Listener,
): Http2Session {
  const url = new URL(String(authority));
  const select = typeof options === "function" ? options : listener;
  const settings = typeof options === "object" ? options : {};
  if (!["http:", "https:"].includes(url.protocol))
    throw new TypeError("Invalid HTTP/2 authority");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port =
    url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  const socket =
    settings.createConnection?.(url, settings) ??
    (url.protocol === "https:"
      ? tlsConnect({ ...settings, host, port, ALPNProtocols: ["h2"] })
      : tcpConnect({ host, port }));
  const session = new Http2Session(socket, url, settings);
  if (select !== undefined) session.once("connect", select);
  return session;
}
export default {
  constants,
  getDefaultSettings,
  getPackedSettings,
  getUnpackedSettings,
  connect,
  createServer,
  createSecureServer,
  Http2Session,
  Http2Stream,
  Http2ServerRequest,
  Http2ServerResponse,
};
