declare module "node:diagnostics_channel" {
  export type ChannelName = string | symbol;
  export type Subscriber<Data = unknown> = (
    message: Data,
    name: ChannelName,
  ) => void;
  export interface Store<Value> {
    withScope(value: Value): Disposable;
  }
  export class Channel<Data = unknown> {
    constructor(name: ChannelName);
    readonly name: ChannelName;
    readonly hasSubscribers: boolean;
    publish(data: Data): void;
    subscribe(subscription: Subscriber<Data>): void;
    unsubscribe(subscription: Subscriber<Data>): boolean;
    bindStore(store: Store<Data>): void;
    bindStore<Value>(
      store: Store<Value>,
      transform: (data: Data) => Value,
    ): void;
    unbindStore(store: object): boolean;
    runStores<This, Args extends unknown[], Result>(
      data: Data,
      fn: (this: This, ...args: Args) => Result,
      receiver?: This,
      ...args: Args
    ): Result;
  }
  export function channel<Data = unknown>(name: ChannelName): Channel<Data>;
  export function hasSubscribers(name: ChannelName): boolean;
  export function subscribe<Data = unknown>(
    name: ChannelName,
    subscriber: Subscriber<Data>,
  ): void;
  export function unsubscribe<Data = unknown>(
    name: ChannelName,
    subscriber: Subscriber<Data>,
  ): boolean;

  export type TraceContext<Data extends object = object> = Data & {
    result?: unknown;
    error?: unknown;
  };
  export type TraceEvent =
    "start" | "end" | "asyncStart" | "asyncEnd" | "error";
  export type ChannelSet<Data extends object = object> = {
    readonly [Event in TraceEvent]: Channel<TraceContext<Data>>;
  };
  export type TracingChannelSubscribers<Data extends object = object> = Partial<
    Record<TraceEvent, Subscriber<TraceContext<Data>>>
  >;
  export interface TracingChannel<
    Data extends object = object,
  > extends ChannelSet<Data> {
    readonly hasSubscribers: boolean;
    subscribe(handlers: TracingChannelSubscribers<Data>): void;
    unsubscribe(handlers: TracingChannelSubscribers<Data>): boolean;
    traceSync<This, Args extends unknown[], Result>(
      fn: (this: This, ...args: Args) => Result,
      context?: TraceContext<Data>,
      receiver?: This,
      ...args: Args
    ): Result;
    tracePromise<This, Args extends unknown[], Result>(
      fn: (this: This, ...args: Args) => Result,
      context?: TraceContext<Data>,
      receiver?: This,
      ...args: Args
    ): Result;
    traceCallback<This, Args extends unknown[], Result>(
      fn: (this: This, ...args: Args) => Result,
      position?: number,
      context?: TraceContext<Data>,
      receiver?: This,
      ...args: Args
    ): Result;
  }
  export function tracingChannel<Data extends object = object>(
    nameOrChannels: string | ChannelSet<Data>,
  ): TracingChannel<Data>;
  const diagnostics: {
    Channel: typeof Channel;
    channel: typeof channel;
    hasSubscribers: typeof hasSubscribers;
    subscribe: typeof subscribe;
    unsubscribe: typeof unsubscribe;
    tracingChannel: typeof tracingChannel;
  };
  export default diagnostics;
}
