import { Buffer } from "node:buffer";
import { oneShotHash, randomBytes } from "./crypto-stream-host.ts";
import { request as httpRequest } from "./http-client.ts";
import { request as httpsRequest } from "./https.ts";
import { Socket } from "./net.ts";
import { IncomingMessage } from "./http-message.ts";
import { Blob } from "./web-fetch-types.ts";
import {
  CloseEvent,
  ErrorEvent,
  EventHandler,
  markTrusted,
  MessageEvent,
} from "./web-network-events.ts";

const protocolToken = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const maxPayload = 16 * 1024 * 1024;
const emptyBytes = new Uint8Array(0);
let maskScratch: Uint8Array | undefined;
let maskScratch32: Uint32Array | undefined;
let utf8FatalDecoder: TextDecoder | undefined;
let utf8Encoder: TextEncoder | undefined;
function getMaskScratch(): {
  readonly bytes: Uint8Array;
  readonly words: Uint32Array;
} {
  if (maskScratch === undefined || maskScratch32 === undefined) {
    maskScratch = new Uint8Array(4);
    maskScratch32 = new Uint32Array(maskScratch.buffer);
  }
  return { bytes: maskScratch, words: maskScratch32 };
}
function getUtf8FatalDecoder(): TextDecoder {
  if (utf8FatalDecoder === undefined)
    utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });
  return utf8FatalDecoder;
}
function getUtf8Encoder(): TextEncoder {
  if (utf8Encoder === undefined) utf8Encoder = new TextEncoder();
  return utf8Encoder;
}
type Handler<T extends Event> = ((event: T) => unknown) | null;
type Payload = string | Blob | ArrayBuffer | ArrayBufferView;

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
function copyArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
class WebSocketProtocolError extends Error {
  readonly closeCode: number;
  constructor(message: string, closeCode: number) {
    super(message);
    this.closeCode = closeCode;
  }
}
function decodeUtf8OrThrow(bytes: Uint8Array): string {
  try {
    return getUtf8FatalDecoder().decode(bytes);
  } catch {
    throw new WebSocketProtocolError("Invalid UTF-8 in WebSocket frame", 1007);
  }
}
function secureBytes(size: number): Buffer {
  const result = randomBytes(size);
  if (!Buffer.isBuffer(result)) throw new Error("Missing random bytes");
  return result;
}
function toClampedUint16(value: unknown): number {
  const num = Number(value);
  if (Number.isNaN(num) || num <= 0) return 0;
  if (num >= 65535) return 65535;
  const floor = Math.floor(num);
  const diff = num - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}
function maskedFrame(opcode: number, data: Uint8Array): Buffer {
  const size = data.length;
  const lengthBytes = size > 65535 ? 8 : size > 125 ? 2 : 0;
  const headerLen = 6 + lengthBytes;
  // Pad the allocation prefix so frame.byteOffset + headerLen is 4-byte aligned,
  // matching typical 4-byte-aligned payload buffers for word-wide XOR masking.
  const pad = (4 - (headerLen & 3)) & 3;
  const mask = secureBytes(4);
  const raw = Buffer.allocUnsafe(pad + headerLen + size);
  const frame = pad === 0 ? raw : raw.subarray(pad);
  frame[0] = 128 | opcode;
  frame[1] = 128 | (lengthBytes === 0 ? size : lengthBytes === 2 ? 126 : 127);
  if (lengthBytes === 2) {
    frame[2] = (size >>> 8) & 255;
    frame[3] = size & 255;
  } else if (lengthBytes === 8) {
    const high = Math.floor(size / 4294967296);
    frame[2] = (high >>> 24) & 255;
    frame[3] = (high >>> 16) & 255;
    frame[4] = (high >>> 8) & 255;
    frame[5] = high & 255;
    frame[6] = (size >>> 24) & 255;
    frame[7] = (size >>> 16) & 255;
    frame[8] = (size >>> 8) & 255;
    frame[9] = size & 255;
  }
  const maskOffset = 2 + lengthBytes;
  const m0 = mask[0] ?? 0;
  const m1 = mask[1] ?? 0;
  const m2 = mask[2] ?? 0;
  const m3 = mask[3] ?? 0;
  frame[maskOffset] = m0;
  frame[maskOffset + 1] = m1;
  frame[maskOffset + 2] = m2;
  frame[maskOffset + 3] = m3;
  if (
    size >= 16 &&
    (data.byteOffset & 3) === 0 &&
    ((frame.byteOffset + headerLen) & 3) === 0
  ) {
    const words = size >>> 2;
    const scratch = getMaskScratch();
    scratch.bytes[0] = m0;
    scratch.bytes[1] = m1;
    scratch.bytes[2] = m2;
    scratch.bytes[3] = m3;
    const maskWord = scratch.words[0] ?? 0;
    const src32 = new Uint32Array(data.buffer, data.byteOffset, words);
    const dst32 = new Uint32Array(
      frame.buffer,
      frame.byteOffset + headerLen,
      words,
    );
    for (let w = 0; w < words; w++) dst32[w] = (src32[w] ?? 0) ^ maskWord;
    let i = words << 2;
    let dst = headerLen + i;
    while (i < size) {
      const m =
        (i & 3) === 0 ? m0 : (i & 3) === 1 ? m1 : (i & 3) === 2 ? m2 : m3;
      frame[dst++] = (data[i++] ?? 0) ^ m;
    }
  } else {
    let i = 0;
    let dst = headerLen;
    const limit = size - 3;
    while (i < limit) {
      frame[dst] = (data[i] ?? 0) ^ m0;
      frame[dst + 1] = (data[i + 1] ?? 0) ^ m1;
      frame[dst + 2] = (data[i + 2] ?? 0) ^ m2;
      frame[dst + 3] = (data[i + 3] ?? 0) ^ m3;
      i += 4;
      dst += 4;
    }
    while (i < size) {
      const m =
        (i & 3) === 0 ? m0 : (i & 3) === 1 ? m1 : (i & 3) === 2 ? m2 : m3;
      frame[dst++] = (data[i++] ?? 0) ^ m;
    }
  }
  return frame;
}
function closeCode(code: number): boolean {
  return (
    (code >= 1000 &&
      code <= 1014 &&
      code !== 1004 &&
      code !== 1005 &&
      code !== 1006) ||
    (code >= 3000 && code <= 4999)
  );
}
export class WebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readonly extensions = "";
  readonly #open = new EventHandler<Event>(this, "open");
  readonly #error = new EventHandler<Event>(this, "error");
  readonly #message = new EventHandler<MessageEvent>(this, "message");
  readonly #close = new EventHandler<CloseEvent>(this, "close");
  readonly url: string;
  readonly #origin: string;
  #socket: Socket | null = null;
  #state = 0;
  #protocol = "";
  #binaryType: "blob" | "arraybuffer" = "blob";
  #buffered = 0;
  #chunks: (Uint8Array | undefined)[] = [];
  #chunkHead = 0;
  #chunkOffset = 0;
  #bufferedBytes = 0;
  #lastPayloadOwned = false;
  readonly #headerScratch = new Uint8Array(10);
  #fragments: Uint8Array[] = [];
  #length = 0;
  #opcode = 0;
  #closeSent = false;
  #closeReceived = false;
  #code = 1006;
  #reason = "";
  #abort = new AbortController();
  #sendChain: Promise<void> = Promise.resolve();
  #pendingAsyncSends = 0;
  #closingTimer: TintTimerHandle | null = null;
  constructor(input: string | URL, protocols: unknown = []) {
    super();
    let url: URL;
    try {
      url = new URL(String(input));
    } catch {
      throw new DOMException("Invalid WebSocket URL", "SyntaxError");
    }
    if (url.protocol === "http:") url.protocol = "ws:";
    if (url.protocol === "https:") url.protocol = "wss:";
    if (
      (url.protocol !== "ws:" && url.protocol !== "wss:") ||
      url.href.includes("#")
    )
      throw new DOMException("Invalid WebSocket URL", "SyntaxError");
    let rawProtocols: unknown = protocols;
    if (
      typeof protocols === "object" &&
      protocols !== null &&
      !(Symbol.iterator in protocols)
    ) {
      const candidate = Reflect.get(protocols, "protocols");
      rawProtocols = candidate === undefined ? [] : candidate;
    }
    const names: string[] = [];
    if (typeof rawProtocols === "string") {
      names.push(rawProtocols);
    } else if (Array.isArray(rawProtocols)) {
      for (let i = 0; i < rawProtocols.length; i++) {
        names.push(String(rawProtocols[i]));
      }
    } else if (
      typeof rawProtocols === "object" &&
      rawProtocols !== null &&
      Symbol.iterator in rawProtocols
    ) {
      const getIter = Reflect.get(rawProtocols, Symbol.iterator);
      if (typeof getIter === "function") {
        const iterator: unknown = getIter.call(rawProtocols);
        if (typeof iterator === "object" && iterator !== null) {
          const next = Reflect.get(iterator, "next");
          if (typeof next === "function") {
            for (;;) {
              const step: unknown = next.call(iterator);
              if (
                typeof step !== "object" ||
                step === null ||
                Boolean(Reflect.get(step, "done"))
              )
                break;
              names.push(String(Reflect.get(step, "value")));
            }
          }
        }
      }
    }
    if (
      names.some((name) => !protocolToken.test(name)) ||
      new Set(names.map((name) => name.toLowerCase())).size !== names.length
    )
      throw new DOMException("Invalid WebSocket protocols", "SyntaxError");
    this.url = url.href;
    this.#origin = url.origin;
    const secure = url.protocol === "wss:";
    url = new URL(
      (secure ? "https:" : "http:") + url.href.slice(url.protocol.length),
    );
    const key = secureBytes(16).toString("base64");
    const accept = String(
      oneShotHash(
        "sha1",
        key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
        "base64",
      ),
    );
    const dispatch = secure ? httpsRequest : httpRequest;
    const headers: Record<string, string> = {
      upgrade: "websocket",
      connection: "Upgrade",
      "sec-websocket-key": key,
      "sec-websocket-version": "13",
      "user-agent": "node",
    };
    if (names.length !== 0)
      headers["sec-websocket-protocol"] = names.join(", ");
    const request = dispatch(url, {
      headers,
      signal: this.#abort.signal,
      agent: false,
    });
    request.on("error", (err) =>
      this.#fail(
        err instanceof Error ? err.message : "WebSocket connection failed",
        undefined,
        err,
      ),
    );
    request.on("response", (response) => {
      const status =
        response instanceof IncomingMessage ? response.statusCode : undefined;
      if (response instanceof IncomingMessage) response.destroy();
      this.#fail(
        status === undefined
          ? "Unexpected server response"
          : "Unexpected server response: " + String(status),
      );
    });
    request.on("upgrade", (response, transport, rest) => {
      if (
        !(transport instanceof Socket) ||
        !(response instanceof IncomingMessage) ||
        !(rest instanceof Uint8Array)
      ) {
        this.#fail();
        return;
      }
      const socket = transport;
      const head = rest;
      const fields = response.headers;
      const selected = fields["sec-websocket-protocol"];
      this.#socket = socket;
      socket.on("error", (err) =>
        this.#fail(
          err instanceof Error ? err.message : "WebSocket socket error",
          undefined,
          err,
        ),
      );
      socket.on("close", () => this.#closed());
      if (
        this.#state !== this.CONNECTING ||
        String(fields["upgrade"]).toLowerCase() !== "websocket" ||
        !String(fields["connection"])
          .toLowerCase()
          .split(",")
          .some((value) => value.trim() === "upgrade") ||
        fields["sec-websocket-accept"] !== accept ||
        fields["sec-websocket-extensions"] !== undefined ||
        (selected === undefined
          ? names.length !== 0
          : typeof selected !== "string" || !names.includes(selected))
      ) {
        this.#fail();
        return;
      }
      this.#protocol = typeof selected === "string" ? selected : "";
      socket.on("data", (chunk) => {
        if (chunk instanceof Uint8Array) this.#receive(chunk);
        else this.#fail();
      });
      this.#state = this.OPEN;
      this.dispatchEvent(markTrusted(new Event("open")));
      if (head.byteLength !== 0) this.#receive(head);
      if (this.#socket !== null) socket.resume();
    });
    request.end();
  }
  get readyState(): number {
    return this.#state;
  }
  get protocol(): string {
    return this.#protocol;
  }
  get bufferedAmount(): number {
    return this.#buffered;
  }
  get binaryType(): "blob" | "arraybuffer" {
    return this.#binaryType;
  }
  set binaryType(value: "blob" | "arraybuffer") {
    if (value === "blob" || value === "arraybuffer") this.#binaryType = value;
  }
  get onopen(): Handler<Event> {
    return this.#open.get();
  }
  set onopen(value: Handler<Event>) {
    this.#open.set(value);
  }
  get onerror(): Handler<Event> {
    return this.#error.get();
  }
  set onerror(value: Handler<Event>) {
    this.#error.set(value);
  }
  get onclose(): Handler<CloseEvent> {
    return this.#close.get();
  }
  set onclose(value: Handler<CloseEvent>) {
    this.#close.set(value);
  }
  get onmessage(): Handler<MessageEvent> {
    return this.#message.get();
  }
  set onmessage(value: Handler<MessageEvent>) {
    this.#message.set(value);
  }
  send(data: Payload): void {
    if (this.#state === this.CONNECTING)
      throw new DOMException("WebSocket is connecting", "InvalidStateError");
    if (data instanceof Blob) {
      const size = data.size;
      this.#buffered += size;
      if (this.#state !== this.OPEN) return;
      this.#pendingAsyncSends++;
      this.#sendChain = this.#sendChain
        .then(async () => {
          const bytes = await data.bytes();
          if (this.#socket === null || this.#closeSent) {
            this.#buffered -= size;
            return;
          }
          this.#socket.write(maskedFrame(2, bytes), () => {
            this.#buffered -= size;
          });
        })
        .catch(() => this.#fail())
        .finally(() => {
          this.#pendingAsyncSends--;
        });
      return;
    }
    const binary = data instanceof ArrayBuffer || ArrayBuffer.isView(data);
    const raw =
      data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : getUtf8Encoder().encode(
              typeof data === "string" ? data : String(data),
            );
    const size = raw.byteLength;
    this.#buffered += size;
    if (this.#state !== this.OPEN) return;
    // Mask synchronously into a fresh frame so we snapshot the caller's bytes
    // in a single pass without an intermediate copy.
    const frame = maskedFrame(binary ? 2 : 1, raw);
    if (this.#pendingAsyncSends === 0) {
      if (this.#socket === null || this.#closeSent) {
        this.#buffered -= size;
        return;
      }
      this.#socket.write(frame, () => {
        this.#buffered -= size;
      });
      return;
    }
    this.#sendChain = this.#sendChain
      .then(() => {
        if (this.#socket === null || this.#closeSent) {
          this.#buffered -= size;
          return;
        }
        this.#socket.write(frame, () => {
          this.#buffered -= size;
        });
      })
      .catch(() => this.#fail());
  }
  close(code?: number, reason = ""): void {
    const provided = code === undefined ? undefined : toClampedUint16(code);
    const text = getUtf8Encoder().encode(
      typeof reason === "string" ? reason : String(reason),
    );
    if (
      provided !== undefined &&
      provided !== 1000 &&
      (provided < 3000 || provided > 4999)
    )
      throw new DOMException(
        "Invalid WebSocket close code",
        "InvalidAccessError",
      );
    if (text.length > 123)
      throw new DOMException(
        "Close reason is longer than 123 bytes",
        "SyntaxError",
      );
    if (this.#state >= this.CLOSING) return;
    const connecting = this.#state === this.CONNECTING;
    this.#state = this.CLOSING;
    if (connecting) {
      this.#abort.abort();
      queueMicrotask(() => this.#fail());
      return;
    }
    const payload = Buffer.alloc(provided === undefined ? 0 : text.length + 2);
    if (provided !== undefined) {
      view(payload).setUint16(0, provided);
      payload.set(text, 2);
    }
    if (this.#pendingAsyncSends === 0) this.#closeFrame(payload);
    else void this.#sendChain.then(() => this.#closeFrame(payload));
    this.#closingTimer = setTimeout(() => this.#fail(), 30000);
  }
  #closeFrame(payload: Uint8Array): void {
    if (this.#closeSent || this.#socket === null) return;
    this.#closeSent = true;
    this.#socket.write(maskedFrame(8, payload), () => {
      if (this.#closeReceived) this.#socket?.end();
    });
  }
  #clearState(): void {
    if (this.#closingTimer !== null) {
      clearTimeout(this.#closingTimer);
      this.#closingTimer = null;
    }
    this.#chunks.length = 0;
    this.#chunkHead = 0;
    this.#chunkOffset = 0;
    this.#bufferedBytes = 0;
    this.#fragments.length = 0;
  }
  #fail(message?: string, closeFrameCode?: number, cause?: unknown): void {
    if (this.#state === this.CLOSED) return;
    const sock = this.#socket;
    this.#socket = null;
    const sendClose =
      closeFrameCode !== undefined &&
      this.#state === this.OPEN &&
      !this.#closeSent &&
      sock !== null;
    if (sock !== null) {
      sock.removeAllListeners("data");
      sock.removeAllListeners("close");
      sock.removeAllListeners("error");
      sock.on("error", () => {});
      if (sendClose) {
        this.#closeSent = true;
        const payload = new Uint8Array(2);
        payload[0] = (closeFrameCode >>> 8) & 255;
        payload[1] = closeFrameCode & 255;
        sock.end(maskedFrame(8, payload), () => {
          if (!sock.destroyed) sock.destroy();
        });
      } else {
        sock.destroy();
      }
    }
    this.#state = this.CLOSED;
    this.#code = 1006;
    this.#reason = "";
    this.#closeReceived = false;
    this.#clearState();
    this.dispatchEvent(
      markTrusted(
        new ErrorEvent("error", {
          message: message ?? "WebSocket error",
          error: cause ?? null,
        }),
      ),
    );
    this.dispatchEvent(
      markTrusted(
        new CloseEvent("close", {
          code: 1006,
          reason: "",
          wasClean: false,
        }),
      ),
    );
  }
  #closed(): void {
    if (this.#state === this.CLOSED) return;
    if (!this.#closeReceived) {
      this.#fail("WebSocket connection closed abnormally");
      return;
    }
    this.#state = this.CLOSED;
    this.#socket = null;
    this.#clearState();
    this.dispatchEvent(
      markTrusted(
        new CloseEvent("close", {
          code: this.#code,
          reason: this.#reason,
          wasClean: this.#closeSent && this.#closeReceived,
        }),
      ),
    );
  }
  #fillHeaderScratch(count: number): Uint8Array {
    const out = this.#headerScratch;
    let filled = 0;
    let idx = this.#chunkHead;
    let off = this.#chunkOffset;
    const chunks = this.#chunks;
    const totalChunks = chunks.length;
    while (filled < count && idx < totalChunks) {
      const part = chunks[idx];
      if (part === undefined) {
        idx++;
        off = 0;
        continue;
      }
      const avail = part.byteLength - off;
      const take = avail < count - filled ? avail : count - filled;
      for (let i = 0; i < take; i++) out[filled + i] = part[off + i] ?? 0;
      filled += take;
      idx++;
      off = 0;
    }
    return out;
  }
  #consume(count: number): void {
    let remaining = count;
    this.#bufferedBytes -= count;
    const chunks = this.#chunks;
    let chunkHead = this.#chunkHead;
    let chunkOffset = this.#chunkOffset;
    while (remaining > 0 && chunkHead < chunks.length) {
      const head = chunks[chunkHead];
      if (head === undefined) {
        chunkHead++;
        chunkOffset = 0;
        continue;
      }
      const avail = head.byteLength - chunkOffset;
      if (remaining < avail) {
        chunkOffset += remaining;
        remaining = 0;
      } else {
        remaining -= avail;
        chunks[chunkHead] = undefined;
        chunkHead++;
        chunkOffset = 0;
      }
    }
    if (chunkHead >= chunks.length) {
      chunks.length = 0;
      this.#chunkHead = 0;
      this.#chunkOffset = 0;
    } else if (chunkHead >= 32 && chunkHead * 2 >= chunks.length) {
      this.#chunks = chunks.slice(chunkHead);
      this.#chunkHead = 0;
      this.#chunkOffset = chunkOffset;
    } else {
      this.#chunkHead = chunkHead;
      this.#chunkOffset = chunkOffset;
    }
  }
  #takePayload(length: number): Uint8Array {
    if (length === 0) {
      this.#lastPayloadOwned = false;
      return emptyBytes;
    }
    const chunks = this.#chunks;
    let chunkHead = this.#chunkHead;
    let chunkOffset = this.#chunkOffset;
    const head = chunks[chunkHead];
    if (head !== undefined && head.byteLength - chunkOffset >= length) {
      const start = chunkOffset;
      const fullChunk = start === 0 && length === head.byteLength;
      const slice = fullChunk ? head : head.subarray(start, start + length);
      this.#lastPayloadOwned =
        fullChunk &&
        head.byteOffset === 0 &&
        head.buffer instanceof ArrayBuffer &&
        head.buffer.byteLength === length;
      this.#consume(length);
      return slice;
    }
    const out = new Uint8Array(length);
    let copied = 0;
    this.#bufferedBytes -= length;
    while (copied < length && chunkHead < chunks.length) {
      const part = chunks[chunkHead];
      if (part === undefined) {
        chunkHead++;
        chunkOffset = 0;
        continue;
      }
      const avail = part.byteLength - chunkOffset;
      const take = avail < length - copied ? avail : length - copied;
      out.set(part.subarray(chunkOffset, chunkOffset + take), copied);
      copied += take;
      if (take < avail) {
        chunkOffset += take;
      } else {
        chunks[chunkHead] = undefined;
        chunkHead++;
        chunkOffset = 0;
      }
    }
    if (chunkHead >= chunks.length) {
      chunks.length = 0;
      this.#chunkHead = 0;
      this.#chunkOffset = 0;
    } else if (chunkHead >= 32 && chunkHead * 2 >= chunks.length) {
      this.#chunks = chunks.slice(chunkHead);
      this.#chunkHead = 0;
      this.#chunkOffset = chunkOffset;
    } else {
      this.#chunkHead = chunkHead;
      this.#chunkOffset = chunkOffset;
    }
    this.#lastPayloadOwned = true;
    return out;
  }
  #receive(chunk: Uint8Array): void {
    try {
      let chunks = this.#chunks;
      let chunkHead = this.#chunkHead;
      let chunkOffset = this.#chunkOffset;
      let bufferedBytes = this.#bufferedBytes;
      if (chunk.byteLength !== 0) {
        chunks.push(chunk);
        bufferedBytes += chunk.byteLength;
        this.#bufferedBytes = bufferedBytes;
      }
      const origin = this.#origin;
      while (bufferedBytes >= 2 && this.#state !== 3) {
        let head = chunks[chunkHead];
        while (head === undefined && chunkHead < chunks.length) {
          chunkHead++;
          chunkOffset = 0;
          head = chunks[chunkHead];
        }
        const headAvail =
          head !== undefined ? head.byteLength - chunkOffset : 0;
        let first: number;
        let second: number;
        if (head !== undefined && headAvail >= 2) {
          first = head[chunkOffset] ?? 0;
          second = head[chunkOffset + 1] ?? 0;
        } else {
          this.#chunkHead = chunkHead;
          this.#chunkOffset = chunkOffset;
          this.#bufferedBytes = bufferedBytes;
          const prefix = this.#fillHeaderScratch(2);
          first = prefix[0] ?? 0;
          second = prefix[1] ?? 0;
        }
        const opcode = first & 15;
        const final = (first & 128) !== 0;
        if ((first & 112) !== 0 || (second & 128) !== 0)
          throw new WebSocketProtocolError("Invalid WebSocket frame", 1002);
        let length = second & 127;
        let offset = 2;
        if (opcode >= 8 && (!final || length > 125))
          throw new WebSocketProtocolError("Invalid control frame", 1002);
        if (length === 126) {
          if (bufferedBytes < 4) break;
          if (head !== undefined && headAvail >= 4) {
            length =
              ((head[chunkOffset + 2] ?? 0) << 8) |
              (head[chunkOffset + 3] ?? 0);
          } else {
            this.#chunkHead = chunkHead;
            this.#chunkOffset = chunkOffset;
            this.#bufferedBytes = bufferedBytes;
            const hdr = this.#fillHeaderScratch(4);
            length = ((hdr[2] ?? 0) << 8) | (hdr[3] ?? 0);
          }
          if (length < 126)
            throw new WebSocketProtocolError("Invalid WebSocket length", 1002);
          offset = 4;
        } else if (length === 127) {
          if (bufferedBytes < 10) break;
          if (head !== undefined && headAvail >= 10) {
            if (
              (head[chunkOffset + 2] ?? 0) !== 0 ||
              (head[chunkOffset + 3] ?? 0) !== 0 ||
              (head[chunkOffset + 4] ?? 0) !== 0 ||
              (head[chunkOffset + 5] ?? 0) !== 0
            )
              throw new WebSocketProtocolError(
                "WebSocket payload too large",
                1009,
              );
            length =
              (((head[chunkOffset + 6] ?? 0) << 24) >>> 0) +
              (((head[chunkOffset + 7] ?? 0) << 16) |
                ((head[chunkOffset + 8] ?? 0) << 8) |
                (head[chunkOffset + 9] ?? 0));
          } else {
            this.#chunkHead = chunkHead;
            this.#chunkOffset = chunkOffset;
            this.#bufferedBytes = bufferedBytes;
            const hdr = this.#fillHeaderScratch(10);
            if (
              (hdr[2] ?? 0) !== 0 ||
              (hdr[3] ?? 0) !== 0 ||
              (hdr[4] ?? 0) !== 0 ||
              (hdr[5] ?? 0) !== 0
            )
              throw new WebSocketProtocolError(
                "WebSocket payload too large",
                1009,
              );
            length =
              (((hdr[6] ?? 0) << 24) >>> 0) +
              (((hdr[7] ?? 0) << 16) | ((hdr[8] ?? 0) << 8) | (hdr[9] ?? 0));
          }
          if (length < 65536)
            throw new WebSocketProtocolError("Invalid WebSocket length", 1002);
          offset = 10;
        }
        if (length > maxPayload)
          throw new WebSocketProtocolError("WebSocket payload too large", 1009);
        const frameBytes = offset + length;
        if (bufferedBytes < frameBytes) break;
        if (
          head !== undefined &&
          headAvail >= frameBytes &&
          final &&
          (opcode === 1 || opcode === 2) &&
          this.#opcode === 0 &&
          this.#state === 1
        ) {
          const payloadStart = chunkOffset + offset;
          const payloadEnd = payloadStart + length;
          bufferedBytes -= frameBytes;
          if (frameBytes < headAvail) {
            chunkOffset = payloadEnd;
          } else {
            chunks[chunkHead] = undefined;
            chunkHead++;
            chunkOffset = 0;
            if (chunkHead >= chunks.length) {
              chunks.length = 0;
              chunkHead = 0;
            } else if (chunkHead >= 32 && chunkHead * 2 >= chunks.length) {
              chunks = chunks.slice(chunkHead);
              this.#chunks = chunks;
              chunkHead = 0;
            }
          }
          this.#chunkHead = chunkHead;
          this.#chunkOffset = chunkOffset;
          this.#bufferedBytes = bufferedBytes;
          let data: string | Blob | ArrayBuffer;
          if (opcode === 1) {
            data =
              length === 0
                ? ""
                : decodeUtf8OrThrow(head.subarray(payloadStart, payloadEnd));
          } else if (this.#binaryType === "arraybuffer") {
            if (length === 0) {
              data = new ArrayBuffer(0);
            } else if (head.buffer instanceof ArrayBuffer) {
              const base = head.byteOffset + payloadStart;
              data = head.buffer.slice(base, base + length);
            } else {
              data = copyArrayBuffer(head.subarray(payloadStart, payloadEnd));
            }
          } else {
            data = new Blob([
              length === 0
                ? emptyBytes
                : head.subarray(payloadStart, payloadEnd),
            ]);
          }
          this.dispatchEvent(
            markTrusted(new MessageEvent("message", { data, origin })),
          );
          continue;
        }
        this.#chunkHead = chunkHead;
        this.#chunkOffset = chunkOffset;
        this.#bufferedBytes = bufferedBytes;
        this.#consume(offset);
        const payload = this.#takePayload(length);
        this.#frame(opcode, final, payload, this.#lastPayloadOwned);
        chunks = this.#chunks;
        chunkHead = this.#chunkHead;
        chunkOffset = this.#chunkOffset;
        bufferedBytes = this.#bufferedBytes;
      }
      if (this.#state !== 3) {
        this.#chunkHead = chunkHead;
        this.#chunkOffset = chunkOffset;
        this.#bufferedBytes = bufferedBytes;
      }
    } catch (error) {
      if (error instanceof WebSocketProtocolError)
        this.#fail(error.message, error.closeCode, error);
      else
        this.#fail(
          error instanceof Error ? error.message : "WebSocket protocol error",
          1002,
          error,
        );
    }
  }
  #frame(
    opcode: number,
    final: boolean,
    payload: Uint8Array,
    owned: boolean,
  ): void {
    if (opcode === 8) {
      if (payload.length === 1)
        throw new WebSocketProtocolError("Invalid close payload", 1002);
      const code = payload.length === 0 ? 1005 : view(payload).getUint16(0);
      if (payload.length > 0 && !closeCode(code))
        throw new WebSocketProtocolError("Invalid close status", 1002);
      this.#reason =
        payload.length > 2 ? decodeUtf8OrThrow(payload.subarray(2)) : "";
      this.#code = code;
      this.#closeReceived = true;
      this.#state = this.CLOSING;
      if (this.#closeSent) this.#socket?.end();
      else this.#closeFrame(payload);
      return;
    }
    if (opcode === 9) {
      if (!this.#closeSent) this.#socket?.write(maskedFrame(10, payload));
      return;
    }
    if (opcode === 10) return;
    if (opcode > 2 || (opcode === 0) !== (this.#opcode !== 0))
      throw new WebSocketProtocolError("Invalid WebSocket fragmentation", 1002);
    if (this.#state !== this.OPEN) return;
    if (opcode !== 0) this.#opcode = opcode;
    this.#length += payload.length;
    if (this.#length > maxPayload)
      throw new WebSocketProtocolError("WebSocket message too large", 1009);
    if (final && this.#fragments.length === 0) {
      const kind = this.#opcode;
      this.#opcode = 0;
      this.#length = 0;
      const data =
        kind === 1
          ? decodeUtf8OrThrow(payload)
          : this.#binaryType === "blob"
            ? new Blob([payload])
            : owned &&
                payload.buffer instanceof ArrayBuffer &&
                payload.byteOffset === 0 &&
                payload.byteLength === payload.buffer.byteLength
              ? payload.buffer
              : copyArrayBuffer(payload);
      this.dispatchEvent(
        markTrusted(
          new MessageEvent("message", { data, origin: this.#origin }),
        ),
      );
      return;
    }
    this.#fragments.push(payload);
    if (!final) return;
    const total = this.#length;
    const bytes = Buffer.concat(this.#fragments, total);
    const kind = this.#opcode;
    this.#opcode = 0;
    this.#length = 0;
    this.#fragments = [];
    const data =
      kind === 1
        ? decodeUtf8OrThrow(bytes)
        : this.#binaryType === "blob"
          ? new Blob([bytes])
          : bytes.buffer instanceof ArrayBuffer &&
              bytes.byteOffset === 0 &&
              bytes.byteLength === bytes.buffer.byteLength
            ? bytes.buffer
            : copyArrayBuffer(bytes);
    this.dispatchEvent(
      markTrusted(new MessageEvent("message", { data, origin: this.#origin })),
    );
  }
}
Object.defineProperty(WebSocket.prototype, Symbol.toStringTag, {
  value: "WebSocket",
  writable: false,
  enumerable: false,
  configurable: true,
});
