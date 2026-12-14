import { fetch } from "./web-fetch.ts";
import {
  EventHandler,
  markTrusted,
  MessageEvent,
} from "./web-network-events.ts";

const sseUtf8Encoder = new TextEncoder();

function encodeLastEventIdHeader(value: string): string {
  const bytes = sseUtf8Encoder.encode(value);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

type Handler<T extends Event> = ((event: T) => unknown) | null;
interface EventSourceInit {
  withCredentials?: boolean;
  node?: { reconnectionTime?: number };
}
interface SseParserState {
  readonly origin: string;
  skipLF: boolean;
  carryParts: string[];
  hasData: boolean;
  dataFirst: string;
  dataExtra: string[] | null;
  eventType: string;
  id: string;
}
export class EventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readonly url: string;
  readonly withCredentials: boolean;
  readonly #open = new EventHandler<Event>(this, "open");
  readonly #error = new EventHandler<Event>(this, "error");
  readonly #message = new EventHandler<MessageEvent<string>>(this, "message");
  readonly #abort = new AbortController();
  #state = 0;
  #delay: number;
  #retry: TintTimerHandle | null = null;
  #lastId = "";
  constructor(input: string | URL, init: EventSourceInit = {}) {
    super();
    try {
      this.url = new URL(String(input)).href;
    } catch {
      throw new DOMException("Invalid EventSource URL", "SyntaxError");
    }
    this.withCredentials = Boolean(init.withCredentials);
    this.#delay = init.node?.reconnectionTime ?? 3000;
    void this.#listen();
  }
  get readyState(): number {
    return this.#state;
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
  get onmessage(): Handler<MessageEvent<string>> {
    return this.#message.get();
  }
  set onmessage(value: Handler<MessageEvent<string>>) {
    this.#message.set(value);
  }
  close(): void {
    if (this.#state === this.CLOSED) return;
    this.#state = this.CLOSED;
    if (this.#retry !== null) clearTimeout(this.#retry);
    this.#retry = null;
    this.#abort.abort();
  }
  #reconnect(): void {
    if (this.#state === this.CLOSED) return;
    this.#state = this.CONNECTING;
    this.dispatchEvent(markTrusted(new Event("error")));
    if (this.#state === this.CONNECTING)
      this.#retry = setTimeout(() => {
        this.#retry = null;
        void this.#listen();
      }, this.#delay);
  }
  async #listen(): Promise<void> {
    const headers: Record<string, string> = {
      accept: "text/event-stream",
      "cache-control": "no-cache",
    };
    if (this.#lastId !== "") {
      headers["last-event-id"] = encodeLastEventIdHeader(this.#lastId);
    }
    try {
      const response = await fetch(this.url, {
        headers,
        signal: this.#abort.signal,
        credentials: this.withCredentials ? "include" : "same-origin",
      });
      if (this.#abort.signal.aborted) return;
      const body = response.body;
      const type = response.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase();
      if (
        response.status !== 200 ||
        type !== "text/event-stream" ||
        body === null
      ) {
        this.close();
        this.dispatchEvent(markTrusted(new Event("error")));
        return;
      }
      this.#state = this.OPEN;
      this.dispatchEvent(markTrusted(new Event("open")));
      if (this.#abort.signal.aborted) return;
      const origin = new URL(response.url).origin;
      const decoder = new TextDecoder();
      const reader = body.getReader();
      const state: SseParserState = {
        origin,
        skipLF: false,
        carryParts: [],
        hasData: false,
        dataFirst: "",
        dataExtra: null,
        eventType: "",
        id: this.#lastId,
      };
      try {
        while (this.#state !== 2) {
          const chunk = await reader.read();
          if (chunk.done || this.#state === 2) break;
          const text = decoder.decode(chunk.value, { stream: true });
          if (text.length !== 0) this.#processSseText(text, state);
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      // Network failures and interrupted streams follow the same reconnect path.
    }
    this.#reconnect();
  }
  #processSseText(text: string, state: SseParserState): void {
    const len = text.length;
    let pos = 0;
    if (state.skipLF) {
      state.skipLF = false;
      if (text.charCodeAt(0) === 10) pos = 1;
    }
    const carryParts = state.carryParts;
    let nextLF = text.indexOf("\n", pos);
    let nextCR = text.indexOf("\r", pos);
    while (pos < len) {
      if (nextLF !== -1 && nextLF < pos) nextLF = text.indexOf("\n", pos);
      if (nextCR !== -1 && nextCR < pos) nextCR = text.indexOf("\r", pos);
      const brk =
        nextLF === -1
          ? nextCR
          : nextCR === -1
            ? nextLF
            : nextLF < nextCR
              ? nextLF
              : nextCR;
      if (brk === -1) {
        carryParts.push(pos === 0 ? text : text.slice(pos));
        return;
      }
      let lineStr: string;
      let lineStart: number;
      let lineEnd: number;
      if (carryParts.length > 0) {
        if (brk > pos) carryParts.push(text.slice(pos, brk));
        lineStr = carryParts.join("");
        carryParts.length = 0;
        lineStart = 0;
        lineEnd = lineStr.length;
      } else {
        lineStr = text;
        lineStart = pos;
        lineEnd = brk;
      }
      pos = brk + 1;
      if (brk === nextCR) {
        if (pos < len) {
          if (text.charCodeAt(pos) === 10) pos++;
        } else {
          state.skipLF = true;
        }
      }
      const lineLen = lineEnd - lineStart;
      if (lineLen === 0) {
        this.#lastId = state.id;
        if (state.hasData) {
          let payload: string;
          if (state.dataExtra === null) {
            payload = state.dataFirst;
          } else {
            payload = state.dataFirst + "\n" + state.dataExtra.join("\n");
            state.dataExtra = null;
          }
          const eventName = state.eventType || "message";
          state.hasData = false;
          state.dataFirst = "";
          state.eventType = "";
          this.dispatchEvent(
            markTrusted(
              new MessageEvent(eventName, {
                data: payload,
                origin: state.origin,
                lastEventId: state.id,
              }),
            ),
          );
          if (this.#state === 2) return;
        } else {
          state.eventType = "";
        }
        continue;
      }
      const c0 = lineStr.charCodeAt(lineStart);
      if (c0 === 58) continue;
      if (
        c0 === 100 &&
        lineLen >= 4 &&
        lineStr.charCodeAt(lineStart + 1) === 97 &&
        lineStr.charCodeAt(lineStart + 2) === 116 &&
        lineStr.charCodeAt(lineStart + 3) === 97 &&
        (lineLen === 4 || lineStr.charCodeAt(lineStart + 4) === 58)
      ) {
        let valStart = lineLen === 4 ? lineEnd : lineStart + 5;
        if (valStart < lineEnd && lineStr.charCodeAt(valStart) === 32)
          valStart++;
        const val =
          valStart === lineEnd ? "" : lineStr.slice(valStart, lineEnd);
        if (!state.hasData) {
          state.hasData = true;
          state.dataFirst = val;
        } else if (state.dataExtra === null) {
          state.dataExtra = [val];
        } else {
          state.dataExtra.push(val);
        }
      } else if (
        c0 === 101 &&
        lineLen >= 5 &&
        lineStr.charCodeAt(lineStart + 1) === 118 &&
        lineStr.charCodeAt(lineStart + 2) === 101 &&
        lineStr.charCodeAt(lineStart + 3) === 110 &&
        lineStr.charCodeAt(lineStart + 4) === 116 &&
        (lineLen === 5 || lineStr.charCodeAt(lineStart + 5) === 58)
      ) {
        let valStart = lineLen === 5 ? lineEnd : lineStart + 6;
        if (valStart < lineEnd && lineStr.charCodeAt(valStart) === 32)
          valStart++;
        state.eventType =
          valStart === lineEnd ? "" : lineStr.slice(valStart, lineEnd);
      } else if (
        c0 === 105 &&
        lineLen >= 2 &&
        lineStr.charCodeAt(lineStart + 1) === 100 &&
        (lineLen === 2 || lineStr.charCodeAt(lineStart + 2) === 58)
      ) {
        let valStart = lineLen === 2 ? lineEnd : lineStart + 3;
        if (valStart < lineEnd && lineStr.charCodeAt(valStart) === 32)
          valStart++;
        if (valStart === lineEnd) {
          state.id = "";
        } else {
          const val = lineStr.slice(valStart, lineEnd);
          if (!val.includes("\0")) state.id = val;
        }
      } else if (
        c0 === 114 &&
        lineLen >= 5 &&
        lineStr.charCodeAt(lineStart + 1) === 101 &&
        lineStr.charCodeAt(lineStart + 2) === 116 &&
        lineStr.charCodeAt(lineStart + 3) === 114 &&
        lineStr.charCodeAt(lineStart + 4) === 121 &&
        lineLen > 5 &&
        lineStr.charCodeAt(lineStart + 5) === 58
      ) {
        let valStart = lineStart + 6;
        if (valStart < lineEnd && lineStr.charCodeAt(valStart) === 32)
          valStart++;
        if (valStart < lineEnd) {
          let ms = 0;
          let ok = true;
          for (let i = valStart; i < lineEnd; i++) {
            const d = lineStr.charCodeAt(i) - 48;
            if (d < 0 || d > 9) {
              ok = false;
              break;
            }
            if (ms < 2147483647) {
              ms = ms * 10 + d;
              if (ms > 2147483647) ms = 2147483647;
            }
          }
          if (ok) this.#delay = ms;
        }
      }
    }
  }
}
Object.defineProperty(EventSource.prototype, Symbol.toStringTag, {
  value: "EventSource",
  writable: false,
  enumerable: false,
  configurable: true,
});
