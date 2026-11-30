import { Buffer } from "node:buffer";
import { createHash } from "./crypto-streams.ts";
import { randomBytes } from "./crypto-stream-host.ts";
import { request as httpRequest } from "./http-client.ts";
import { request as httpsRequest } from "./https.ts";
import { Socket } from "./net.ts";
import { IncomingMessage } from "./http-message.ts";
import { Blob } from "./web-fetch.ts";
import {
  CloseEvent,
  EventHandler,
  MessageEvent,
} from "./web-network-events.ts";

const protocolToken = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const maxPayload = 16 * 1024 * 1024;
type Handler<T extends Event> = ((event: T) => unknown) | null;
type Payload = string | Blob | ArrayBuffer | ArrayBufferView;

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
function secureBytes(size: number): Buffer {
  const result = randomBytes(size);
  if (!Buffer.isBuffer(result)) throw new Error("Missing random bytes");
  return result;
}
function maskedFrame(opcode: number, data: Uint8Array): Buffer {
  const size = data.length;
  const lengthBytes = size > 65535 ? 8 : size > 125 ? 2 : 0;
  const mask = secureBytes(4);
  const frame = Buffer.alloc(6 + lengthBytes + size);
  frame[0] = 128 | opcode;
  frame[1] = 128 | (lengthBytes === 0 ? size : lengthBytes === 2 ? 126 : 127);
  if (lengthBytes === 2) view(frame).setUint16(2, size);
  if (lengthBytes === 8) view(frame).setUint32(6, size);
  frame.set(mask, 2 + lengthBytes);
  for (let i = 0; i < size; i++)
    frame[i + 6 + lengthBytes] = (data[i] ?? 0) ^ (mask[i % 4] ?? 0);
  return frame;
}
function closeCode(code: number): boolean {
  return (
    (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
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
  #bytes = Buffer.alloc(0);
  #fragments: Buffer[] = [];
  #length = 0;
  #opcode = 0;
  #closeSent = false;
  #closeReceived = false;
  #code = 1006;
  #reason = "";
  #abort = new AbortController();
  #sendChain: Promise<void> = Promise.resolve();
  #closingTimer: TintTimerHandle | null = null;
  constructor(input: string | URL, protocols: string | readonly string[] = []) {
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
      url.href.includes("#") ||
      url.username !== "" ||
      url.password !== ""
    )
      throw new DOMException("Invalid WebSocket URL", "SyntaxError");
    const names =
      typeof protocols === "string"
        ? [protocols]
        : Array.from(protocols, String);
    if (
      names.some((name) => !protocolToken.test(name)) ||
      new Set(names).size !== names.length
    )
      throw new DOMException("Invalid WebSocket protocols", "SyntaxError");
    this.url = url.href;
    this.#origin = url.origin;
    const secure = url.protocol === "wss:";
    url = new URL(
      (secure ? "https:" : "http:") + url.href.slice(url.protocol.length),
    );
    const key = secureBytes(16).toString("base64");
    const accept = createHash("sha1")
      .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    const dispatch = secure ? httpsRequest : httpRequest;
    const headers: Record<string, string> = {
      upgrade: "websocket",
      connection: "Upgrade",
      "sec-websocket-key": key,
      "sec-websocket-version": "13",
    };
    if (names.length !== 0)
      headers["sec-websocket-protocol"] = names.join(", ");
    const request = dispatch(url, {
      headers,
      signal: this.#abort.signal,
      agent: false,
    });
    request.on("error", () => this.#fail());
    request.on("response", (response) => {
      if (response instanceof IncomingMessage) response.destroy();
      this.#fail();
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
      const head = Buffer.from(rest);
      const fields = response.headers;
      const selected = fields["sec-websocket-protocol"];
      this.#socket = socket;
      socket.on("error", () => this.#fail());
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
        if (chunk instanceof Uint8Array) this.#receive(Buffer.from(chunk));
        else this.#fail();
      });
      this.#state = this.OPEN;
      this.dispatchEvent(new Event("open"));
      if (head.length !== 0) this.#receive(head);
      socket.resume();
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
    const binary =
      data instanceof Blob ||
      data instanceof ArrayBuffer ||
      ArrayBuffer.isView(data);
    const payload =
      data instanceof Blob
        ? data
        : data instanceof ArrayBuffer
          ? new Uint8Array(data.slice(0))
          : ArrayBuffer.isView(data)
            ? new Uint8Array(
                data.buffer,
                data.byteOffset,
                data.byteLength,
              ).slice()
            : new TextEncoder().encode(String(data));
    const size = payload instanceof Blob ? payload.size : payload.length;
    this.#buffered += size;
    if (this.#state !== this.OPEN) return;
    this.#sendChain = this.#sendChain
      .then(async () => {
        const bytes = payload instanceof Blob ? await payload.bytes() : payload;
        if (this.#socket === null || this.#closeSent) {
          this.#buffered -= size;
          return;
        }
        this.#socket.write(maskedFrame(binary ? 2 : 1, bytes), () => {
          this.#buffered -= size;
        });
      })
      .catch(() => this.#fail());
  }
  close(code?: number, reason = ""): void {
    const provided = code === undefined ? undefined : Number(code) & 65535;
    const text = new TextEncoder().encode(String(reason));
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
    void this.#sendChain.then(() => this.#closeFrame(payload));
    this.#closingTimer = setTimeout(() => this.#fail(), 30000);
  }
  #closeFrame(payload: Uint8Array): void {
    if (this.#closeSent || this.#socket === null) return;
    this.#closeSent = true;
    this.#socket.write(maskedFrame(8, payload), () => {
      if (this.#closeReceived) this.#socket?.end();
    });
  }
  #fail(): void {
    if (this.#state === this.CLOSED) return;
    this.#state = this.CLOSING;
    this.dispatchEvent(new Event("error"));
    this.#socket?.destroy();
    this.#closed();
  }
  #closed(): void {
    if (this.#state === this.CLOSED) return;
    this.#state = this.CLOSED;
    if (this.#closingTimer !== null) clearTimeout(this.#closingTimer);
    this.#socket = null;
    this.dispatchEvent(
      new CloseEvent("close", {
        code: this.#code,
        reason: this.#reason,
        wasClean: this.#closeSent && this.#closeReceived,
      }),
    );
  }
  #receive(chunk: Buffer): void {
    try {
      this.#bytes = Buffer.concat([this.#bytes, chunk]);
      while (this.#bytes.length >= 2 && this.#state !== this.CLOSED) {
        const first = this.#bytes[0] ?? 0;
        const second = this.#bytes[1] ?? 0;
        const opcode = first & 15;
        const final = (first & 128) !== 0;
        if ((first & 112) !== 0 || (second & 128) !== 0)
          throw new Error("Invalid WebSocket frame");
        let length = second & 127;
        let offset = 2;
        if (opcode >= 8 && (!final || length > 125))
          throw new Error("Invalid control frame");
        if (length === 126) {
          if (this.#bytes.length < 4) return;
          length = view(this.#bytes).getUint16(2);
          if (length < 126) throw new Error("Invalid WebSocket length");
          offset = 4;
        } else if (length === 127) {
          if (this.#bytes.length < 10) return;
          if (view(this.#bytes).getUint32(2) !== 0)
            throw new Error("WebSocket payload too large");
          length = view(this.#bytes).getUint32(6);
          if (length < 65536) throw new Error("Invalid WebSocket length");
          offset = 10;
        }
        if (length > maxPayload) throw new Error("WebSocket payload too large");
        if (this.#bytes.length < offset + length) return;
        const payload = this.#bytes.subarray(offset, offset + length);
        this.#bytes = this.#bytes.subarray(offset + length);
        this.#frame(opcode, final, payload);
      }
    } catch {
      this.#fail();
    }
  }
  #frame(opcode: number, final: boolean, payload: Buffer): void {
    if (opcode === 8) {
      if (payload.length === 1) throw new Error("Invalid close payload");
      const code = payload.length === 0 ? 1005 : view(payload).getUint16(0);
      if (payload.length > 0 && !closeCode(code))
        throw new Error("Invalid close status");
      this.#reason = new TextDecoder("utf-8", { fatal: true }).decode(
        payload.subarray(2),
      );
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
    if (![0, 1, 2].includes(opcode) || (opcode === 0) !== (this.#opcode !== 0))
      throw new Error("Invalid WebSocket fragmentation");
    if (this.#state !== this.OPEN) return;
    if (opcode !== 0) this.#opcode = opcode;
    this.#length += payload.length;
    if (this.#length > maxPayload)
      throw new Error("WebSocket message too large");
    this.#fragments.push(payload);
    if (!final) return;
    const bytes = Buffer.concat(this.#fragments);
    const kind = this.#opcode;
    this.#opcode = 0;
    this.#length = 0;
    this.#fragments = [];
    const data =
      kind === 1
        ? new TextDecoder("utf-8", { fatal: true }).decode(bytes)
        : this.#binaryType === "blob"
          ? new Blob([bytes])
          : Uint8Array.from(bytes).buffer;
    this.dispatchEvent(
      new MessageEvent("message", { data, origin: this.#origin }),
    );
  }
}
