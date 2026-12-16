/** Lightweight in-isolate Web messaging globals (`MessageChannel`, `MessagePort`,
 * `BroadcastChannel`) lazily loaded in non-worker Node-mode images on first use.
 * Uses zero OS pipes and matches Node's constructor/prototype/event semantics. */

type ChannelEventHandler = ((ev: Event) => void) | null;

const MAX_TIMER_MS = 2147483647;
const cloneExportSymbol = Symbol.for("tint.web.cloneExport");
const transferCheckSymbol = Symbol.for("tint.web.transferCheck");
const transferDetachSymbol = Symbol.for("tint.web.transferDetach");

function createKeepAliveTimer(): ReturnType<typeof setInterval> {
  return setInterval((): void => {}, MAX_TIMER_MS);
}

function currentEnvironmentOrigin(): string {
  const loc: unknown = Reflect.get(globalThis, "location");
  if (loc !== null && typeof loc === "object") {
    const origin: unknown = Reflect.get(loc, "origin");
    if (typeof origin === "string") return origin;
  }
  return "";
}

function createMessageEvent(
  type: string,
  data: unknown,
  ports?: readonly unknown[],
  origin?: string,
): Event {
  const ctor: unknown = Reflect.get(globalThis, "MessageEvent");
  if (typeof ctor === "function") {
    const init: Record<string, unknown> = { data };
    if (ports !== undefined) init.ports = ports;
    if (origin !== undefined) init.origin = origin;
    const created: unknown = Reflect.construct(ctor, [type, init]);
    if (created instanceof Event) return created;
  }
  const ev = new Event(type);
  Object.defineProperty(ev, "data", { value: data, enumerable: true });
  return ev;
}

function cloneValue(value: unknown, transfer?: unknown[]): unknown {
  const fn: unknown = Reflect.get(globalThis, "structuredClone");
  if (typeof fn !== "function")
    throw new DOMException("structuredClone is unavailable", "DataCloneError");
  const args: unknown[] =
    transfer !== undefined && transfer.length > 0
      ? [value, { transfer }]
      : [value];
  return Reflect.apply(fn, undefined, args);
}

function iterateToList(target: object, errorMessage: string): unknown[] {
  const iterMethod: unknown = Reflect.get(target, Symbol.iterator);
  if (typeof iterMethod !== "function") {
    const err = new TypeError(errorMessage);
    Object.defineProperty(err, "code", {
      value: "ERR_INVALID_ARG_TYPE",
      writable: true,
      configurable: true,
    });
    throw err;
  }
  const iterator: unknown = Reflect.apply(iterMethod, target, []);
  if (iterator === null || typeof iterator !== "object") {
    const err = new TypeError(errorMessage);
    Object.defineProperty(err, "code", {
      value: "ERR_INVALID_ARG_TYPE",
      writable: true,
      configurable: true,
    });
    throw err;
  }
  const nextFn: unknown = Reflect.get(iterator, "next");
  if (typeof nextFn !== "function") {
    const err = new TypeError(errorMessage);
    Object.defineProperty(err, "code", {
      value: "ERR_INVALID_ARG_TYPE",
      writable: true,
      configurable: true,
    });
    throw err;
  }
  const out: unknown[] = [];
  for (;;) {
    const step: unknown = Reflect.apply(nextFn, iterator, []);
    if (step === null || typeof step !== "object") break;
    if (Reflect.get(step, "done") === true) break;
    out.push(Reflect.get(step, "value"));
  }
  return out;
}

interface PortLink {
  channelId: number;
  peer: MessagePort | null;
  queue: {
    readonly data: unknown;
    readonly ports: readonly MessagePort[];
    readonly includeUserActivation?: boolean;
  }[];
  started: boolean;
  closed: boolean;
  referenced: boolean;
  refTimer: ReturnType<typeof setInterval> | null;
  scheduled: boolean;
  onmessage: ChannelEventHandler;
  onmessageerror: ChannelEventHandler;
  nodeListeners: Map<
    string,
    { readonly fn: (...args: unknown[]) => void; readonly once: boolean }[]
  >;
}

const portLinks = new WeakMap<MessagePort, PortLink>();
let nextLocalChannelId = 1;
let allowPortConstruct = false;

function requirePortLink(port: unknown): PortLink {
  if (!(port instanceof MessagePort)) {
    const err = new TypeError(
      'The "port" argument must be a MessagePort instance',
    );
    Object.defineProperty(err, "code", {
      value: "ERR_INVALID_ARG_TYPE",
      writable: true,
      configurable: true,
    });
    throw err;
  }
  const link = portLinks.get(port);
  if (link === undefined) {
    const err = new TypeError(
      'The "port" argument must be a MessagePort instance',
    );
    Object.defineProperty(err, "code", {
      value: "ERR_INVALID_ARG_TYPE",
      writable: true,
      configurable: true,
    });
    throw err;
  }
  return link;
}

function syncPortRef(link: PortLink): void {
  const shouldHold = !link.closed && link.referenced && link.started;
  if (shouldHold && link.refTimer === null) {
    link.refTimer = createKeepAliveTimer();
  } else if (!shouldHold && link.refTimer !== null) {
    clearInterval(link.refTimer);
    link.refTimer = null;
  }
}

function schedulePortDrain(port: MessagePort, link: PortLink): void {
  if (link.scheduled || link.closed || !link.started || link.queue.length === 0)
    return;
  link.scheduled = true;
  setImmediate((): void => {
    link.scheduled = false;
    while (!link.closed && link.started && link.queue.length > 0) {
      const next = link.queue.shift();
      if (next === undefined) break;
      const ev = createMessageEvent("message", next.data, next.ports);
      Object.defineProperty(ev, "userActivation", {
        value: next.includeUserActivation
          ? { isActive: false, hasBeenActive: false }
          : null,
        enumerable: true,
        configurable: true,
      });
      port.dispatchEvent(ev);
      const list = link.nodeListeners.get("message");
      if (list !== undefined && list.length > 0) {
        const snapshot = list.slice();
        for (let i = 0; i < snapshot.length; i++) {
          const entry = snapshot[i];
          if (entry === undefined) continue;
          if (entry.once) {
            const idx = list.indexOf(entry);
            if (idx >= 0) list.splice(idx, 1);
          }
          entry.fn.call(port, next.data);
        }
      }
    }
  });
}

function extractTransferList(transferOrOptions: unknown): unknown[] {
  if (transferOrOptions === undefined || transferOrOptions === null) return [];
  if (typeof transferOrOptions !== "object") {
    const err = new TypeError(
      "Optional transferList argument must be an iterable",
    );
    Object.defineProperty(err, "code", {
      value: "ERR_INVALID_ARG_TYPE",
      writable: true,
      configurable: true,
    });
    throw err;
  }
  const iter: unknown = Reflect.get(transferOrOptions, Symbol.iterator);
  if (typeof iter === "function") {
    return iterateToList(
      transferOrOptions,
      "Optional transferList argument must be an iterable",
    );
  }
  const inner: unknown = Reflect.get(transferOrOptions, "transfer");
  if (inner === undefined) return [];
  if (inner === null || typeof inner !== "object") {
    const err = new TypeError(
      "Optional options.transfer argument must be an iterable",
    );
    Object.defineProperty(err, "code", {
      value: "ERR_INVALID_ARG_TYPE",
      writable: true,
      configurable: true,
    });
    throw err;
  }
  return iterateToList(
    inner,
    "Optional options.transfer argument must be an iterable",
  );
}

function createInternalPort(channelId: number): MessagePort {
  allowPortConstruct = true;
  try {
    const port = new MessagePort();
    portLinks.set(port, {
      channelId,
      peer: null,
      queue: [],
      started: false,
      closed: false,
      referenced: false,
      refTimer: null,
      scheduled: false,
      onmessage: null,
      onmessageerror: null,
      nodeListeners: new Map(),
    });
    return port;
  } finally {
    allowPortConstruct = false;
  }
}

function closePortInternal(
  port: MessagePort,
  link: PortLink,
  notifyClose: boolean,
): void {
  if (link.closed) return;
  link.closed = true;
  link.queue.length = 0;
  if (link.refTimer !== null) {
    clearInterval(link.refTimer);
    link.refTimer = null;
  }
  const peer = link.peer;
  link.peer = null;
  if (peer !== null) {
    const peerLink = portLinks.get(peer);
    if (peerLink !== undefined && peerLink.peer === port) {
      peerLink.peer = null;
      if (!peerLink.closed) {
        setImmediate((): void => {
          closePortInternal(peer, peerLink, true);
        });
      }
    }
  }
  if (notifyClose) {
    // Per HTML spec (`MessagePort` historical test), MessagePort does not fire
    // a DOM `EventTarget` "close" event; only Node.js EventEmitter listeners
    // registered via `.on("close")` / `.once("close")` / `close(cb)` fire.
    const list = link.nodeListeners.get("close");
    if (list !== undefined && list.length > 0) {
      const snapshot = list.slice();
      link.nodeListeners.delete("close");
      for (let i = 0; i < snapshot.length; i++) {
        const entry = snapshot[i];
        if (entry !== undefined) entry.fn.call(port);
      }
    }
  }
  link.nodeListeners.clear();
}

export class MessagePort extends EventTarget {
  constructor() {
    if (!allowPortConstruct) {
      throw new TypeError("Illegal constructor");
    }
    super();
  }

  get onmessage(): ChannelEventHandler {
    return requirePortLink(this).onmessage;
  }

  set onmessage(fn: ChannelEventHandler) {
    const link = requirePortLink(this);
    if (link.onmessage !== null) {
      this.removeEventListener("message", link.onmessage);
      link.onmessage = null;
    }
    if (typeof fn === "function") {
      link.onmessage = fn;
      this.addEventListener("message", fn);
      this.start();
    }
  }

  get onmessageerror(): ChannelEventHandler {
    return requirePortLink(this).onmessageerror;
  }

  set onmessageerror(fn: ChannelEventHandler) {
    const link = requirePortLink(this);
    if (link.onmessageerror !== null) {
      this.removeEventListener("messageerror", link.onmessageerror);
      link.onmessageerror = null;
    }
    if (typeof fn === "function") {
      link.onmessageerror = fn;
      this.addEventListener("messageerror", fn);
    }
  }

  postMessage(value: unknown, transferOrOptions?: unknown): void {
    const link = requirePortLink(this);
    const transfers = extractTransferList(transferOrOptions);
    const seen = new Set<unknown>();
    const portTransfers: MessagePort[] = [];
    let doomed = false;
    for (let i = 0; i < transfers.length; i++) {
      const item = transfers[i];
      if (
        item === null ||
        (typeof item !== "object" && typeof item !== "function")
      )
        throw new DOMException(
          "Found invalid value in transferList.",
          "DataCloneError",
        );
      if (seen.has(item))
        throw new DOMException(
          "Duplicate object in transfer list",
          "DataCloneError",
        );
      seen.add(item);
      if (item instanceof MessagePort) {
        if (item === this)
          throw new DOMException(
            "A message port cannot transfer itself",
            "DataCloneError",
          );
        const itemLink = portLinks.get(item);
        if (itemLink === undefined || itemLink.closed)
          throw new DOMException(
            "Found invalid value in transferList.",
            "DataCloneError",
          );
        if (!link.closed && item === link.peer) {
          doomed = true;
        }
        portTransfers.push(item);
      }
    }
    let cloned: unknown;
    let movedPorts: MessagePort[] = [];
    if (portTransfers.length === 0) {
      cloned = cloneValue(value, transfers);
    } else {
      const envelope: unknown = cloneValue(
        { __v: value, __p: portTransfers },
        transfers,
      );
      if (envelope !== null && typeof envelope === "object") {
        cloned = Reflect.get(envelope, "__v");
        const rawPorts: unknown = Reflect.get(envelope, "__p");
        if (Array.isArray(rawPorts)) {
          for (let i = 0; i < rawPorts.length; i++) {
            const p: unknown = rawPorts[i];
            if (p instanceof MessagePort) movedPorts.push(p);
          }
        }
      }
    }
    if (doomed || link.closed || link.peer === null) return;
    const peer = link.peer;
    const peerLink = portLinks.get(peer);
    if (peerLink === undefined || peerLink.closed) return;
    const includeUserActivation =
      transferOrOptions !== null &&
      typeof transferOrOptions === "object" &&
      typeof Reflect.get(transferOrOptions, Symbol.iterator) !== "function" &&
      Boolean(Reflect.get(transferOrOptions, "includeUserActivation"));
    peerLink.queue.push({
      data: cloned,
      ports: movedPorts,
      includeUserActivation,
    });
    schedulePortDrain(peer, peerLink);
  }

  start(): void {
    const link = requirePortLink(this);
    if (link.closed) return;
    link.started = true;
    syncPortRef(link);
    schedulePortDrain(this, link);
  }

  close(callback?: () => void): void {
    const link = requirePortLink(this);
    if (callback !== undefined) {
      if (typeof callback !== "function") {
        const err = new TypeError(
          'The "callback" argument must be of type function',
        );
        Object.defineProperty(err, "code", {
          value: "ERR_INVALID_ARG_TYPE",
          writable: true,
          configurable: true,
        });
        throw err;
      }
      this.once("close", callback);
    }
    closePortInternal(this, link, true);
  }

  ref(): this {
    const link = requirePortLink(this);
    if (!link.closed) {
      link.referenced = true;
      syncPortRef(link);
    }
    return this;
  }

  unref(): this {
    const link = requirePortLink(this);
    link.referenced = false;
    syncPortRef(link);
    return this;
  }

  hasRef(): boolean {
    const link = requirePortLink(this);
    return !link.closed && link.referenced;
  }

  on(event: string, listener: (...args: unknown[]) => void): this {
    const link = requirePortLink(this);
    if (typeof listener !== "function")
      throw new TypeError('The "listener" argument must be of type function');
    let list = link.nodeListeners.get(event);
    if (list === undefined) {
      list = [];
      link.nodeListeners.set(event, list);
    }
    list.push({ fn: listener, once: false });
    if (event === "message") {
      link.started = true;
      link.referenced = true;
      syncPortRef(link);
      schedulePortDrain(this, link);
    }
    return this;
  }

  addListener(event: string, listener: (...args: unknown[]) => void): this {
    return this.on(event, listener);
  }

  once(event: string, listener: (...args: unknown[]) => void): this {
    const link = requirePortLink(this);
    if (typeof listener !== "function")
      throw new TypeError('The "listener" argument must be of type function');
    let list = link.nodeListeners.get(event);
    if (list === undefined) {
      list = [];
      link.nodeListeners.set(event, list);
    }
    list.push({ fn: listener, once: true });
    if (event === "message") {
      link.started = true;
      link.referenced = true;
      syncPortRef(link);
      schedulePortDrain(this, link);
    }
    return this;
  }

  off(event: string, listener: (...args: unknown[]) => void): this {
    const link = requirePortLink(this);
    const list = link.nodeListeners.get(event);
    if (list === undefined) return this;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]?.fn === listener) {
        list.splice(i, 1);
        break;
      }
    }
    if (list.length === 0) link.nodeListeners.delete(event);
    return this;
  }

  removeListener(event: string, listener: (...args: unknown[]) => void): this {
    return this.off(event, listener);
  }

  removeAllListeners(event?: string): this {
    const link = requirePortLink(this);
    if (event === undefined) link.nodeListeners.clear();
    else link.nodeListeners.delete(event);
    return this;
  }
}

export class MessageChannel {
  readonly port1: MessagePort;
  readonly port2: MessagePort;

  constructor() {
    const id = nextLocalChannelId++;
    const p1 = createInternalPort(id);
    const p2 = createInternalPort(id);
    const link1 = portLinks.get(p1);
    const link2 = portLinks.get(p2);
    if (link1 !== undefined) link1.peer = p2;
    if (link2 !== undefined) link2.peer = p1;
    this.port1 = p1;
    this.port2 = p2;
  }
}

interface BroadcastState {
  readonly name: string;
  closed: boolean;
  referenced: boolean;
  refTimer: ReturnType<typeof setInterval> | null;
  onmessage: ChannelEventHandler;
  onmessageerror: ChannelEventHandler;
}

const broadcastStates = new WeakMap<BroadcastChannel, BroadcastState>();
const broadcastRegistry = new Map<string, Set<BroadcastChannel>>();

function requireBroadcastState(channel: unknown): BroadcastState {
  if (!(channel instanceof BroadcastChannel)) {
    const err = new TypeError(
      'Value of "this" must be of type BroadcastChannel',
    );
    Object.defineProperty(err, "code", {
      value: "ERR_INVALID_ARG_TYPE",
      writable: true,
      configurable: true,
    });
    throw err;
  }
  const state = broadcastStates.get(channel);
  if (state === undefined)
    throw new TypeError('Value of "this" must be of type BroadcastChannel');
  return state;
}

export class BroadcastChannel extends EventTarget {
  constructor(...args: unknown[]) {
    if (args.length < 1) {
      throw new TypeError(
        "Failed to construct 'BroadcastChannel': 1 argument required, but only 0 present.",
      );
    }
    super();
    const channelName = String(args[0]);
    const state: BroadcastState = {
      name: channelName,
      closed: false,
      referenced: true,
      refTimer: createKeepAliveTimer(),
      onmessage: null,
      onmessageerror: null,
    };
    broadcastStates.set(this, state);
    let set = broadcastRegistry.get(channelName);
    if (set === undefined) {
      set = new Set();
      broadcastRegistry.set(channelName, set);
    }
    set.add(this);
  }

  get name(): string {
    return requireBroadcastState(this).name;
  }

  get onmessage(): ChannelEventHandler {
    return requireBroadcastState(this).onmessage;
  }

  set onmessage(fn: ChannelEventHandler) {
    const state = requireBroadcastState(this);
    if (state.onmessage !== null) {
      this.removeEventListener("message", state.onmessage);
      state.onmessage = null;
    }
    if (typeof fn === "function") {
      state.onmessage = fn;
      this.addEventListener("message", fn);
    }
  }

  get onmessageerror(): ChannelEventHandler {
    return requireBroadcastState(this).onmessageerror;
  }

  set onmessageerror(fn: ChannelEventHandler) {
    const state = requireBroadcastState(this);
    if (state.onmessageerror !== null) {
      this.removeEventListener("messageerror", state.onmessageerror);
      state.onmessageerror = null;
    }
    if (typeof fn === "function") {
      state.onmessageerror = fn;
      this.addEventListener("messageerror", fn);
    }
  }

  postMessage(...args: unknown[]): void {
    const state = requireBroadcastState(this);
    if (args.length < 1) {
      throw new TypeError(
        "Failed to execute 'postMessage' on 'BroadcastChannel': 1 argument required, but only 0 present.",
      );
    }
    if (state.closed) {
      throw new DOMException(
        "BroadcastChannel is closed.",
        "InvalidStateError",
      );
    }
    const validated = cloneValue(args[0]);
    const peers = broadcastRegistry.get(state.name);
    if (peers === undefined) return;
    const targets: BroadcastChannel[] = [];
    for (const candidate of peers) {
      if (candidate !== this) {
        const candidateState = broadcastStates.get(candidate);
        if (candidateState !== undefined && !candidateState.closed)
          targets.push(candidate);
      }
    }
    const origin = currentEnvironmentOrigin();
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      if (target === undefined) continue;
      const cloned = i === 0 ? validated : cloneValue(validated);
      setImmediate((): void => {
        const current = broadcastStates.get(target);
        if (current === undefined || current.closed) return;
        target.dispatchEvent(
          createMessageEvent("message", cloned, undefined, origin),
        );
      });
    }
  }

  close(): void {
    const state = requireBroadcastState(this);
    if (state.closed) return;
    state.closed = true;
    state.referenced = false;
    if (state.refTimer !== null) {
      clearInterval(state.refTimer);
      state.refTimer = null;
    }
    const set = broadcastRegistry.get(state.name);
    if (set !== undefined) {
      set.delete(this);
      if (set.size === 0) broadcastRegistry.delete(state.name);
    }
  }

  ref(): this {
    const state = requireBroadcastState(this);
    if (!state.closed && !state.referenced) {
      state.referenced = true;
      state.refTimer = createKeepAliveTimer();
    }
    return this;
  }

  unref(): this {
    const state = requireBroadcastState(this);
    state.referenced = false;
    if (state.refTimer !== null) {
      clearInterval(state.refTimer);
      state.refTimer = null;
    }
    return this;
  }
}

function uncloneablePlatformObject(): readonly [string, string, Uint8Array] {
  return ["uncloneable", "", new Uint8Array(0)];
}

Object.defineProperty(MessagePort.prototype, cloneExportSymbol, {
  value: uncloneablePlatformObject,
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(MessagePort.prototype, transferCheckSymbol, {
  value(this: MessagePort): boolean {
    const link = portLinks.get(this);
    if (link === undefined || link.closed) {
      throw new DOMException(
        "The object cannot be transferred",
        "DataCloneError",
      );
    }
    return true;
  },
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(MessagePort.prototype, transferDetachSymbol, {
  value(this: MessagePort): MessagePort {
    const srcLink = portLinks.get(this);
    if (srcLink === undefined || srcLink.closed) {
      throw new DOMException(
        "The object cannot be transferred",
        "DataCloneError",
      );
    }
    const dst = createInternalPort(srcLink.channelId);
    const dstLink = portLinks.get(dst);
    if (dstLink !== undefined) {
      dstLink.peer = srcLink.peer;
      dstLink.queue = srcLink.queue.slice();
    }
    if (srcLink.peer !== null) {
      const peerLink = portLinks.get(srcLink.peer);
      if (peerLink !== undefined && peerLink.peer === this) {
        peerLink.peer = dst;
      }
    }
    srcLink.peer = null;
    srcLink.queue.length = 0;
    srcLink.closed = true;
    if (srcLink.refTimer !== null) {
      clearInterval(srcLink.refTimer);
      srcLink.refTimer = null;
    }
    return dst;
  },
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(MessageChannel.prototype, cloneExportSymbol, {
  value: uncloneablePlatformObject,
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(BroadcastChannel.prototype, cloneExportSymbol, {
  value: uncloneablePlatformObject,
  writable: false,
  enumerable: false,
  configurable: true,
});
