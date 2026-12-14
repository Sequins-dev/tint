import { schedulingFunction } from "./scheduling.ts";

export function markTrusted(event: Event): Event {
  const fn = schedulingFunction("markEventTrusted");
  if (typeof fn === "function") fn(event);
  return event;
}

export interface WebEventInit {
  bubbles?: boolean;
  cancelable?: boolean;
  composed?: boolean;
}
export interface MessageEventInit<T> extends WebEventInit {
  data?: T;
  origin?: string;
  lastEventId?: string;
}
export class MessageEvent<T = unknown> extends Event {
  readonly data: T | null;
  readonly origin: string;
  readonly lastEventId: string;
  readonly source = null;
  #ports: readonly unknown[] | null = null;
  constructor(type: string, init: MessageEventInit<T> = {}) {
    super(type, init);
    this.data = init.data ?? null;
    const origin = init.origin;
    this.origin =
      origin === undefined
        ? ""
        : typeof origin === "string"
          ? origin
          : String(origin);
    const lastEventId = init.lastEventId;
    this.lastEventId =
      lastEventId === undefined
        ? ""
        : typeof lastEventId === "string"
          ? lastEventId
          : String(lastEventId);
  }
  get ports(): readonly unknown[] {
    if (this.#ports === null) this.#ports = Object.freeze([]);
    return this.#ports;
  }
}
export class CloseEvent extends Event {
  readonly code: number;
  readonly reason: string;
  readonly wasClean: boolean;
  constructor(
    type: string,
    init: WebEventInit & {
      code?: number;
      reason?: string;
      wasClean?: boolean;
    } = {},
  ) {
    super(type, init);
    this.code = Number(init.code ?? 0) & 65535;
    this.reason = String(init.reason ?? "");
    this.wasClean = Boolean(init.wasClean);
  }
}
export interface ErrorEventInit extends WebEventInit {
  message?: string;
  filename?: string;
  lineno?: number;
  colno?: number;
  error?: unknown;
}
export class ErrorEvent extends Event {
  readonly message: string;
  readonly filename: string;
  readonly lineno: number;
  readonly colno: number;
  readonly error: unknown;
  constructor(type: string, init: ErrorEventInit = {}) {
    super(type, init);
    this.message = init.message === undefined ? "" : String(init.message);
    this.filename = init.filename === undefined ? "" : String(init.filename);
    this.lineno = init.lineno === undefined ? 0 : Number(init.lineno) >>> 0;
    this.colno = init.colno === undefined ? 0 : Number(init.colno) >>> 0;
    this.error = init.error === undefined ? null : init.error;
  }
}
Object.defineProperty(MessageEvent.prototype, Symbol.toStringTag, {
  value: "MessageEvent",
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(CloseEvent.prototype, Symbol.toStringTag, {
  value: "CloseEvent",
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(ErrorEvent.prototype, Symbol.toStringTag, {
  value: "ErrorEvent",
  writable: false,
  enumerable: false,
  configurable: true,
});

function invokeEventHandler(
  callback: Function,
  target: EventTarget,
  event: Event,
): void {
  callback.call(target, event);
}
export type EventCallback<T extends Event> = ((event: T) => unknown) | null;
export class EventHandler<T extends Event> {
  #callback: EventCallback<T> = null;
  readonly #target: EventTarget;
  readonly #name: string;
  readonly #invoke: (event: Event) => void;
  constructor(target: EventTarget, name: string) {
    this.#target = target;
    this.#name = name;
    this.#invoke = (event: Event): void => {
      const current = this.#callback;
      if (current !== null) invokeEventHandler(current, target, event);
    };
  }
  get(): EventCallback<T> {
    return this.#callback;
  }
  set(handler: EventCallback<T>): void {
    const next = typeof handler === "function" ? handler : null;
    const previous = this.#callback;
    this.#callback = next;
    if (previous === null && next !== null)
      this.#target.addEventListener(this.#name, this.#invoke);
    if (previous !== null && next === null)
      this.#target.removeEventListener(this.#name, this.#invoke);
  }
}
