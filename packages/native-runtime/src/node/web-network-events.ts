export interface MessageEventInit<T> extends EventInit {
  data?: T;
  origin?: string;
  lastEventId?: string;
}
export class MessageEvent<T = unknown> extends Event {
  readonly data: T | null;
  readonly origin: string;
  readonly lastEventId: string;
  readonly source = null;
  readonly ports = Object.freeze([]);
  constructor(type: string, init: MessageEventInit<T> = {}) {
    super(type, init);
    this.data = init.data ?? null;
    this.origin = String(init.origin ?? "");
    this.lastEventId = String(init.lastEventId ?? "");
  }
}
export class CloseEvent extends Event {
  readonly code: number;
  readonly reason: string;
  readonly wasClean: boolean;
  constructor(
    type: string,
    init: EventInit & {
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
      if (current !== null) Reflect.apply(current, target, [event]);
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
