import { codedError, invalidArgument } from "./coded-errors.ts";
import { schedulingFunction } from "./scheduling.ts";

type Callback<Args extends unknown[], Result> = (...args: Args) => Result;
type ResourceOptions = {
  triggerAsyncId?: number;
  requireManualDestroy?: boolean;
};

class Context {
  constructor(
    readonly stores: Map<object, object>,
    readonly resource: AsyncResource | undefined,
  ) {}
}
const readContext = schedulingFunction("getAsyncContext");
const writeContext = schedulingFunction("setAsyncContext");

function getContext(): Context | undefined {
  if (typeof readContext !== "function")
    throw new Error("Asynchronous context is unavailable");
  const context: unknown = readContext();
  return context instanceof Context ? context : undefined;
}
function setContext(context: Context | undefined): void {
  if (typeof writeContext !== "function")
    throw new Error("Asynchronous context is unavailable");
  writeContext(context);
}

export class AsyncLocalStorage<Store> {
  readonly #values = new WeakMap<object, Store | undefined>();
  readonly #defaultValue: Store | undefined;
  readonly #name: string;

  constructor(options: { defaultValue?: Store; name?: string } = {}) {
    if (
      typeof options !== "object" ||
      options === null ||
      Array.isArray(options)
    )
      throw invalidArgument("options", "an object", options);
    this.#defaultValue = options.defaultValue;
    this.#name = options.name === undefined ? "" : String(options.name);
  }

  get name(): string {
    return this.#name;
  }

  static bind<Args extends unknown[], Result>(fn: Callback<Args, Result>) {
    return AsyncResource.bind(fn);
  }

  static snapshot() {
    return AsyncLocalStorage.bind(
      <Args extends unknown[], Result>(
        fn: Callback<Args, Result>,
        ...args: Args
      ): Result => fn(...args),
    );
  }

  getStore(): Store | undefined {
    const binding = getContext()?.stores.get(this);
    return binding === undefined
      ? this.#defaultValue
      : this.#values.get(binding);
  }

  disable(): void {
    getContext()?.stores.delete(this);
  }

  enterWith(store: Store): void {
    this.#setStore(store);
  }

  #setStore(store: Store | undefined): void {
    const previous = getContext();
    const stores = new Map(previous?.stores);
    const binding = {};
    this.#values.set(binding, store);
    stores.set(this, binding);
    setContext(new Context(stores, previous?.resource));
  }

  withScope(store: Store): Disposable {
    const prior = this.getStore();
    this.enterWith(store);
    let active = true;
    return {
      [Symbol.dispose]: (): void => {
        if (!active) return;
        active = false;
        this.#setStore(prior);
      },
    };
  }

  run<Args extends unknown[], Result>(
    store: Store,
    fn: Callback<Args, Result>,
    ...args: Args
  ): Result {
    return this.#run(store, fn, args);
  }

  #run<Args extends unknown[], Result>(
    store: Store | undefined,
    fn: Callback<Args, Result>,
    args: Args,
  ): Result {
    const previous = this.getStore();
    if (Object.is(previous, store)) return Reflect.apply(fn, null, args);
    this.#setStore(store);
    try {
      return Reflect.apply(fn, null, args);
    } finally {
      this.#setStore(previous);
    }
  }

  exit<Args extends unknown[], Result>(
    fn: Callback<Args, Result>,
    ...args: Args
  ): Result {
    return this.#run(undefined, fn, args);
  }
}

let nextResourceId = 2;

export class AsyncResource {
  readonly #id: number;
  readonly #trigger: number;
  readonly #context: Context;

  constructor(type: string, options: number | ResourceOptions = {}) {
    if (typeof type !== "string")
      throw invalidArgument("type", "a string", type);
    const trigger =
      typeof options === "number"
        ? options
        : options.triggerAsyncId === undefined
          ? currentResourceId()
          : options.triggerAsyncId;
    if (!Number.isSafeInteger(trigger) || trigger < -1)
      throw codedError(
        new RangeError("Invalid triggerAsyncId value: " + String(trigger)),
        "ERR_INVALID_ASYNC_ID",
      );
    this.#trigger = trigger;
    this.#id = nextResourceId++;
    this.#context = new Context(getContext()?.stores ?? new Map(), this);
  }

  asyncId(): number {
    return this.#id;
  }
  triggerAsyncId(): number {
    return this.#trigger;
  }
  emitDestroy(): AsyncResource {
    return this;
  }

  runInAsyncScope<Args extends unknown[], Result>(
    fn: Callback<Args, Result>,
    receiver?: unknown,
    ...args: Args
  ): Result {
    const prior = getContext();
    setContext(this.#context);
    try {
      return Reflect.apply(fn, receiver, args);
    } finally {
      setContext(prior);
    }
  }

  bind<Args extends unknown[], Result>(
    fn: Callback<Args, Result>,
    receiver?: unknown,
  ): Callback<Args, Result> {
    if (typeof fn !== "function") throw invalidArgument("fn", "a function", fn);
    const resource = this;
    function bound(this: unknown, ...args: Args): Result {
      return resource.runInAsyncScope(
        fn,
        receiver === undefined ? this : receiver,
        ...args,
      );
    }
    Object.defineProperty(bound, "length", { value: fn.length });
    return bound;
  }

  static bind<Args extends unknown[], Result>(
    fn: Callback<Args, Result>,
    type?: string,
    receiver?: unknown,
  ) {
    if (typeof fn !== "function") throw invalidArgument("fn", "a function", fn);
    return new AsyncResource(
      type === undefined ? fn.name || "bound-anonymous-fn" : type,
    ).bind(fn, receiver);
  }
}

function currentResourceId(): number {
  return getContext()?.resource?.asyncId() ?? 0;
}

export default { AsyncLocalStorage, AsyncResource };
