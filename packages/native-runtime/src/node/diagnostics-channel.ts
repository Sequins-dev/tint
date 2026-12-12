import { invalidArgument } from "./coded-errors.ts";
import {
  schedulingFunction,
  setWorkerThreadsChannelPublish,
} from "./scheduling.ts";

type Name = string | symbol;
type Subscriber = (message: unknown, name: Name) => void;
type Callback<Args extends unknown[], Result> = (...args: Args) => Result;
interface Binding {
  readonly store: object;
  readonly enter: (data: unknown) => Disposable;
}
interface TraceContext {
  [key: string]: unknown;
  result?: unknown;
  error?: unknown;
}
type TraceEvent = "start" | "end" | "asyncStart" | "asyncEnd" | "error";
interface Channels {
  readonly start: Channel;
  readonly end: Channel;
  readonly asyncStart: Channel;
  readonly asyncEnd: Channel;
  readonly error: Channel;
}
type Handlers = Partial<Record<TraceEvent, Subscriber>>;
const events: readonly TraceEvent[] = [
  "start",
  "end",
  "asyncStart",
  "asyncEnd",
  "error",
];

function reportException(error: unknown): void {
  const nextTick = schedulingFunction("nextTick");
  if (typeof nextTick !== "function") throw error;
  nextTick(() => {
    throw error;
  });
}

const channels = new Map<Name, WeakRef<Channel>>();
const activeChannels = new Map<Name, Channel>();
const cleanup = new FinalizationRegistry<Name>((name) => {
  if (channels.get(name)?.deref() === undefined) channels.delete(name);
});

const noopDisposable: Disposable = {
  [Symbol.dispose](): void {},
};

function disposeScopes(scopes: readonly Disposable[]): void {
  for (let index = scopes.length - 1; index >= 0; index--)
    scopes[index]?.[Symbol.dispose]();
}

export class Channel {
  #subscribers: Subscriber[] = [];
  readonly #stores: Binding[] = [];
  readonly name: Name;

  constructor(name: Name) {
    if (typeof name !== "string" && typeof name !== "symbol")
      throw invalidArgument("channel", "a string or symbol", name);
    this.name = name;
    activeChannels.delete(name);
    channels.set(name, new WeakRef(this));
    cleanup.register(this, name);
  }

  get hasSubscribers(): boolean {
    return this.#subscribers.length !== 0 || this.#stores.length !== 0;
  }

  #updateLifetime(): void {
    if (channels.get(this.name)?.deref() !== this) return;
    if (this.hasSubscribers) activeChannels.set(this.name, this);
    else activeChannels.delete(this.name);
  }

  subscribe(subscription: Subscriber): void {
    if (typeof subscription !== "function")
      throw invalidArgument("subscription", "a function", subscription);
    this.#subscribers = [...this.#subscribers, subscription];
    this.#updateLifetime();
  }

  unsubscribe(subscription: Subscriber): boolean {
    const index = this.#subscribers.indexOf(subscription);
    if (index < 0) return false;
    this.#subscribers = this.#subscribers.slice();
    this.#subscribers.splice(index, 1);
    this.#updateLifetime();
    return true;
  }

  publish(data: unknown): void {
    for (const subscription of this.#subscribers)
      try {
        subscription(data, this.name);
      } catch (error) {
        reportException(error);
      }
  }

  bindStore(store: object, transform?: (data: unknown) => unknown): void {
    const binding: Binding = {
      store,
      enter(data): Disposable {
        let value: unknown;
        try {
          value = transform === undefined ? data : transform(data);
        } catch (error) {
          reportException(error);
          return { [Symbol.dispose](): void {} };
        }
        const withScope: unknown = Reflect.get(store, "withScope");
        if (typeof withScope !== "function")
          throw invalidArgument("store.withScope", "a function", withScope);
        return Reflect.apply(withScope, store, [value]);
      },
    };
    const index = this.#stores.findIndex((item) => item.store === store);
    if (index < 0) this.#stores.push(binding);
    else this.#stores[index] = binding;
    this.#updateLifetime();
  }

  unbindStore(store: object): boolean {
    const index = this.#stores.findIndex((binding) => binding.store === store);
    if (index < 0) return false;
    this.#stores.splice(index, 1);
    this.#updateLifetime();
    return true;
  }

  withStoreScope(data?: unknown): Disposable {
    if (this.#stores.length === 0) {
      if (this.#subscribers.length !== 0) this.publish(data);
      return noopDisposable;
    }
    const scopes: Disposable[] = [];
    try {
      for (const binding of this.#stores) scopes.push(binding.enter(data));
      this.publish(data);
    } catch (error) {
      disposeScopes(scopes);
      throw error;
    }
    let disposed = false;
    return {
      [Symbol.dispose](): void {
        if (disposed) return;
        disposed = true;
        disposeScopes(scopes);
      },
    };
  }

  runStores<Args extends unknown[], Result>(
    data: unknown,
    fn: Callback<Args, Result>,
    receiver?: unknown,
    ...args: Args
  ): Result {
    const scope = this.withStoreScope(data);
    try {
      return Reflect.apply(fn, receiver, args);
    } finally {
      scope[Symbol.dispose]();
    }
  }
}

export function channel(name: Name): Channel {
  return channels.get(name)?.deref() ?? new Channel(name);
}
export function hasSubscribers(name: Name): boolean {
  return activeChannels.get(name)?.hasSubscribers ?? false;
}
export function subscribe(name: Name, subscription: Subscriber): void {
  channel(name).subscribe(subscription);
}
export function unsubscribe(name: Name, subscription: Subscriber): boolean {
  const target = channels.get(name)?.deref();
  return target?.unsubscribe(subscription) ?? false;
}

type BoundedEvent = "start" | "end";
interface BoundedChannels {
  readonly start: Channel;
  readonly end: Channel;
}
type BoundedHandlers = Partial<Record<BoundedEvent, Subscriber>>;

function boundedChannelMember(
  source: string | BoundedChannels,
  event: BoundedEvent,
): Channel {
  if (typeof source === "string")
    return channel("tracing:" + source + ":" + event);
  if (typeof source !== "object" || source === null)
    throw invalidArgument("nameOrChannels", "a string or an object", source);
  const value = source[event];
  if (!(value instanceof Channel))
    throw invalidArgument("nameOrChannels." + event, "a Channel", value);
  return value;
}

export class BoundedChannel implements BoundedChannels {
  readonly start: Channel;
  readonly end: Channel;

  constructor(nameOrChannels: string | BoundedChannels) {
    this.start = boundedChannelMember(nameOrChannels, "start");
    this.end = boundedChannelMember(nameOrChannels, "end");
  }

  get hasSubscribers(): boolean {
    return this.start.hasSubscribers || this.end.hasSubscribers;
  }

  subscribe(handlers: BoundedHandlers): void {
    if (handlers.start) this.start.subscribe(handlers.start);
    if (handlers.end) this.end.subscribe(handlers.end);
  }

  unsubscribe(handlers: BoundedHandlers): boolean {
    let removed = true;
    if (handlers.start && !this.start.unsubscribe(handlers.start))
      removed = false;
    if (handlers.end && !this.end.unsubscribe(handlers.end)) removed = false;
    return removed;
  }

  withScope(data: unknown = Object.create(null)): Disposable {
    if (!this.hasSubscribers) return noopDisposable;
    const storeScope = this.start.withStoreScope(data);
    const endChannel = this.end;
    let disposed = false;
    return {
      [Symbol.dispose](): void {
        if (disposed) return;
        disposed = true;
        try {
          endChannel.publish(data);
        } finally {
          storeScope[Symbol.dispose]();
        }
      },
    };
  }

  run<Args extends unknown[], Result>(
    data: unknown,
    fn: Callback<Args, Result>,
    receiver?: unknown,
    ...args: Args
  ): Result {
    if (!this.hasSubscribers) return Reflect.apply(fn, receiver, args);
    const context = data === undefined ? Object.create(null) : data;
    const scope = this.withScope(context);
    try {
      return Reflect.apply(fn, receiver, args);
    } finally {
      scope[Symbol.dispose]();
    }
  }
}

export function boundedChannel(
  nameOrChannels: string | BoundedChannels,
): BoundedChannel {
  return new BoundedChannel(nameOrChannels);
}

function traceChannel(source: string | Channels, event: TraceEvent): Channel {
  if (typeof source === "string")
    return channel("tracing:" + source + ":" + event);
  const value = source?.[event];
  if (!(value instanceof Channel))
    throw invalidArgument("nameOrChannels." + event, "a Channel", value);
  return value;
}

class TracingChannel implements Channels {
  readonly start: Channel;
  readonly end: Channel;
  readonly asyncStart: Channel;
  readonly asyncEnd: Channel;
  readonly error: Channel;
  readonly #syncBounds: BoundedChannel;
  readonly #asyncBounds: BoundedChannel;

  constructor(source: string | Channels) {
    this.start = traceChannel(source, "start");
    this.end = traceChannel(source, "end");
    this.asyncStart = traceChannel(source, "asyncStart");
    this.asyncEnd = traceChannel(source, "asyncEnd");
    this.error = traceChannel(source, "error");
    this.#syncBounds = new BoundedChannel({
      start: this.start,
      end: this.end,
    });
    this.#asyncBounds = new BoundedChannel({
      start: this.asyncStart,
      end: this.asyncEnd,
    });
  }
  get hasSubscribers(): boolean {
    return (
      this.start.hasSubscribers ||
      this.end.hasSubscribers ||
      this.asyncStart.hasSubscribers ||
      this.asyncEnd.hasSubscribers ||
      this.error.hasSubscribers
    );
  }
  subscribe(handlers: Handlers): void {
    for (const event of events) {
      const handler = handlers[event];
      if (handler) this[event].subscribe(handler);
    }
  }
  unsubscribe(handlers: Handlers): boolean {
    let removed = true;
    for (const event of events) {
      const handler = handlers[event];
      if (handler && !this[event].unsubscribe(handler)) removed = false;
    }
    return removed;
  }

  #call<Result>(context: TraceContext, fn: () => Result): Result {
    const scope = this.#syncBounds.withScope(context);
    try {
      return fn();
    } catch (error) {
      context.error = error;
      this.error.publish(context);
      throw error;
    } finally {
      scope[Symbol.dispose]();
    }
  }

  #resume<Result>(context: TraceContext, fn: () => Result): Result {
    return this.#asyncBounds.run(context, fn);
  }

  traceSync<Args extends unknown[], Result>(
    fn: Callback<Args, Result>,
    context: TraceContext = Object.create(null),
    receiver?: unknown,
    ...args: Args
  ): Result {
    if (!this.hasSubscribers) return Reflect.apply(fn, receiver, args);
    return this.#call(context, () => {
      const result = Reflect.apply(fn, receiver, args);
      context.result = result;
      return result;
    });
  }

  tracePromise<Args extends unknown[], Result>(
    fn: Callback<Args, Result>,
    context: TraceContext = Object.create(null),
    receiver?: unknown,
    ...args: Args
  ): unknown {
    if (!this.hasSubscribers) return Reflect.apply(fn, receiver, args);
    return this.#call(context, () => {
      const result = Reflect.apply(fn, receiver, args);
      const candidate: unknown = result;
      const then: unknown = member(candidate, "then");
      if (typeof then !== "function") {
        context.result = result;
        return result;
      }
      const resolve = (value: unknown): unknown => {
        context.result = value;
        return this.#resume(context, () => value);
      };
      const reject = (error: unknown): void => {
        context.error = error;
        this.error.publish(context);
        this.#resume(context, () => undefined);
      };
      if (
        candidate instanceof Promise &&
        Object.getPrototypeOf(candidate) === Promise.prototype
      )
        return Promise.prototype.then.call(
          candidate,
          resolve,
          (error: unknown) => {
            reject(error);
            throw error;
          },
        );
      Reflect.apply(then, candidate, [resolve, reject]);
      return result;
    });
  }

  traceCallback<Args extends unknown[], Result>(
    fn: Callback<Args, Result>,
    position = -1,
    context: TraceContext = Object.create(null),
    receiver?: unknown,
    ...args: Args
  ): Result {
    if (!this.hasSubscribers) return Reflect.apply(fn, receiver, args);
    const callback = args.at(position);
    if (typeof callback !== "function")
      throw invalidArgument("callback", "a function", callback);
    const trace = this;
    args.splice(
      position,
      1,
      function (this: unknown, ...parameters: unknown[]): unknown {
        if (parameters[0]) {
          context.error = parameters[0];
          trace.error.publish(context);
        } else context.result = parameters[1];
        return trace.#resume(context, () =>
          Reflect.apply(callback, this, parameters),
        );
      },
    );
    return this.#call(context, () => Reflect.apply(fn, receiver, args));
  }
}

function member(value: unknown, key: string): unknown {
  if (
    (typeof value === "object" && value !== null) ||
    typeof value === "function"
  )
    return Reflect.get(value, key);
  return undefined;
}

export function tracingChannel(
  nameOrChannels: string | Channels,
): TracingChannel {
  return new TracingChannel(nameOrChannels);
}

setWorkerThreadsChannelPublish((worker: unknown): void => {
  const ch = channel("worker_threads");
  if (ch.hasSubscribers) ch.publish({ worker });
});

export default {
  Channel,
  BoundedChannel,
  channel,
  boundedChannel,
  hasSubscribers,
  subscribe,
  unsubscribe,
  tracingChannel,
};
