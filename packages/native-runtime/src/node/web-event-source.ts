import { fetch } from "./web-fetch.ts";
import { EventHandler, MessageEvent } from "./web-network-events.ts";

type Handler<T extends Event> = ((event: T) => unknown) | null;
interface EventSourceInit {
  withCredentials?: boolean;
  node?: { reconnectionTime?: number };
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
    this.dispatchEvent(new Event("error"));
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
    if (this.#lastId !== "") headers["last-event-id"] = this.#lastId;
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
        this.dispatchEvent(new Event("error"));
        return;
      }
      this.#state = this.OPEN;
      this.dispatchEvent(new Event("open"));
      if (this.#abort.signal.aborted) return;
      const origin = new URL(response.url).origin;
      const decoder = new TextDecoder();
      const reader = body.getReader();
      let buffered = "";
      let skipLF = false;
      let data: string[] = [];
      let kind = "";
      let id = this.#lastId;
      const line = (value: string): void => {
        if (value === "") {
          this.#lastId = id;
          if (data.length !== 0)
            this.dispatchEvent(
              new MessageEvent(kind || "message", {
                data: data.join("\n"),
                origin,
                lastEventId: id,
              }),
            );
          data = [];
          kind = "";
          return;
        }
        if (value.startsWith(":")) return;
        const split = value.indexOf(":");
        const field = split < 0 ? value : value.slice(0, split);
        let text = split < 0 ? "" : value.slice(split + 1);
        if (text.startsWith(" ")) text = text.slice(1);
        if (field === "event") kind = text;
        else if (field === "data") data.push(text);
        else if (field === "id" && !text.includes("\0")) id = text;
        else if (field === "retry" && /^[0-9]+$/.test(text))
          this.#delay = Math.min(Number(text), 2147483647);
      };
      try {
        while (!this.#abort.signal.aborted) {
          const chunk = await reader.read();
          if (chunk.done) break;
          const text = decoder.decode(chunk.value, { stream: true });
          for (let i = 0; i < text.length && !this.#abort.signal.aborted; i++) {
            const c = text.charAt(i);
            if (skipLF && c === "\n") {
              skipLF = false;
              continue;
            }
            skipLF = c === "\r";
            if (skipLF || c === "\n") {
              line(buffered);
              buffered = "";
            } else buffered += c;
          }
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      // Network failures and interrupted streams follow the same reconnect path.
    }
    this.#reconnect();
  }
}
