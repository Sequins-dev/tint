import { codedError, invalidArgument } from "./coded-errors.ts";
import { schedulingFunction } from "./scheduling.ts";

type Callback<Args extends unknown[], Result> = (...args: Args) => Result;
type ResourceOptions = {
  triggerAsyncId?: number;
  requireManualDestroy?: boolean;
};

export interface HookCallbacks {
  init?: (
    asyncId: number,
    type: string,
    triggerAsyncId: number,
    resource: object,
  ) => void;
  before?: (asyncId: number) => void;
  after?: (asyncId: number) => void;
  destroy?: (asyncId: number) => void;
  promiseResolve?: (asyncId: number) => void;
}

export interface AsyncHook {
  enable(): AsyncHook;
  disable(): AsyncHook;
}

export interface AsyncLocalStorageScope extends Disposable {
  dispose(): void;
}

class Context {
  readonly stores: Map<object, object>;
  readonly resource: AsyncResource | undefined;

  constructor(
    stores: Map<object, object>,
    resource: AsyncResource | undefined,
  ) {
    this.stores = stores;
    this.resource = resource;
  }
}

let fallbackNextId = 2;
let fallbackExecutionId = 0;
let fallbackTriggerId = 0;
let fallbackExecutionResource: object | undefined = undefined;

function getContext(): Context | undefined {
  const readContext = schedulingFunction("getAsyncContext");
  if (typeof readContext !== "function")
    throw new Error("Asynchronous context is unavailable");
  const context: unknown = readContext();
  return context instanceof Context ? context : undefined;
}
function setContext(context: Context | undefined): void {
  const writeContext = schedulingFunction("setAsyncContext");
  if (typeof writeContext !== "function")
    throw new Error("Asynchronous context is unavailable");
  writeContext(context);
}

function allocateAsyncId(): number {
  const next = schedulingFunction("nextAsyncId");
  if (typeof next === "function") {
    const id: unknown = next();
    if (typeof id === "number") return id;
  }
  return fallbackNextId++;
}

export function executionAsyncId(): number {
  const read = schedulingFunction("executionAsyncId");
  if (typeof read === "function") {
    const id: unknown = read();
    if (typeof id === "number") return id;
  }
  return fallbackExecutionId;
}

export function triggerAsyncId(): number {
  const read = schedulingFunction("triggerAsyncId");
  if (typeof read === "function") {
    const id: unknown = read();
    if (typeof id === "number") return id;
  }
  return fallbackTriggerId;
}

export function executionAsyncResource(): object {
  const read = schedulingFunction("executionAsyncResource");
  if (typeof read === "function") {
    const resource: unknown = read();
    if (typeof resource === "object" && resource !== null) return resource;
  }
  if (fallbackExecutionResource === undefined) fallbackExecutionResource = {};
  return fallbackExecutionResource;
}

function setExecutionState(
  id: number,
  triggerId: number,
  resource: object | undefined,
): void {
  const write = schedulingFunction("setAsyncExecution");
  if (typeof write === "function") {
    write(id, triggerId, resource);
    return;
  }
  fallbackExecutionId = id;
  fallbackTriggerId = triggerId;
  fallbackExecutionResource = resource;
}

interface RegisteredHook {
  readonly init: Function | undefined;
  readonly before: Function | undefined;
  readonly after: Function | undefined;
  readonly destroy: Function | undefined;
  readonly promiseResolve: Function | undefined;
  enabled: boolean;
}

const activeHooks: RegisteredHook[] = [];
let inHook = false;

function fatalHookError(error: unknown): never {
  const text =
    error instanceof Error && typeof error.stack === "string"
      ? error.stack
      : String(error);
  const proc: unknown = Reflect.get(globalThis, "process");
  const stderr: unknown =
    typeof proc === "object" && proc !== null
      ? Reflect.get(proc, "stderr")
      : undefined;
  const write: unknown =
    typeof stderr === "object" && stderr !== null
      ? Reflect.get(stderr, "write")
      : undefined;
  if (typeof write === "function") {
    Reflect.apply(write, stderr, [text + "\n"]);
  } else {
    const consoleObj: unknown = Reflect.get(globalThis, "console");
    const errFn: unknown =
      typeof consoleObj === "object" && consoleObj !== null
        ? Reflect.get(consoleObj, "error")
        : undefined;
    if (typeof errFn === "function") Reflect.apply(errFn, consoleObj, [text]);
  }
  const hostFatal = schedulingFunction("fatalAsyncHookError");
  if (typeof hostFatal === "function") hostFatal(error);
  const exitFn: unknown =
    typeof proc === "object" && proc !== null
      ? Reflect.get(proc, "exit")
      : undefined;
  if (typeof exitFn === "function") Reflect.apply(exitFn, proc, [1]);
  throw error;
}

function dispatchInit(
  asyncId: number,
  type: string,
  triggerId: number,
  resource: object,
): void {
  if (inHook || activeHooks.length === 0) return;
  inHook = true;
  try {
    const snapshot = activeHooks.slice();
    for (let i = 0; i < snapshot.length; i++) {
      const hook = snapshot[i];
      if (hook === undefined || !hook.enabled || hook.init === undefined)
        continue;
      try {
        Reflect.apply(hook.init, undefined, [
          asyncId,
          type,
          triggerId,
          resource,
        ]);
      } catch (error) {
        fatalHookError(error);
      }
    }
  } finally {
    inHook = false;
  }
}

function dispatchBefore(asyncId: number): void {
  if (inHook || activeHooks.length === 0) return;
  inHook = true;
  try {
    const snapshot = activeHooks.slice();
    for (let i = 0; i < snapshot.length; i++) {
      const hook = snapshot[i];
      if (hook === undefined || !hook.enabled || hook.before === undefined)
        continue;
      try {
        Reflect.apply(hook.before, undefined, [asyncId]);
      } catch (error) {
        fatalHookError(error);
      }
    }
  } finally {
    inHook = false;
  }
}

function dispatchAfter(asyncId: number): void {
  if (inHook || activeHooks.length === 0) return;
  inHook = true;
  try {
    const snapshot = activeHooks.slice();
    for (let i = 0; i < snapshot.length; i++) {
      const hook = snapshot[i];
      if (hook === undefined || !hook.enabled || hook.after === undefined)
        continue;
      try {
        Reflect.apply(hook.after, undefined, [asyncId]);
      } catch (error) {
        fatalHookError(error);
      }
    }
  } finally {
    inHook = false;
  }
}

function dispatchDestroy(asyncId: number): void {
  if (inHook || activeHooks.length === 0) return;
  inHook = true;
  try {
    const snapshot = activeHooks.slice();
    for (let i = 0; i < snapshot.length; i++) {
      const hook = snapshot[i];
      if (hook === undefined || !hook.enabled || hook.destroy === undefined)
        continue;
      try {
        Reflect.apply(hook.destroy, undefined, [asyncId]);
      } catch (error) {
        fatalHookError(error);
      }
    }
  } finally {
    inHook = false;
  }
}

function dispatchPromiseResolve(asyncId: number): void {
  if (inHook || activeHooks.length === 0) return;
  inHook = true;
  try {
    const snapshot = activeHooks.slice();
    for (let i = 0; i < snapshot.length; i++) {
      const hook = snapshot[i];
      if (
        hook === undefined ||
        !hook.enabled ||
        hook.promiseResolve === undefined
      )
        continue;
      try {
        Reflect.apply(hook.promiseResolve, undefined, [asyncId]);
      } catch (error) {
        fatalHookError(error);
      }
    }
  } finally {
    inHook = false;
  }
}

const hostDispatcher = {
  init: dispatchInit,
  before: dispatchBefore,
  after: dispatchAfter,
  destroy: dispatchDestroy,
  promiseResolve: dispatchPromiseResolve,
};

function syncHostHooks(): void {
  const setHooks = schedulingFunction("setAsyncHooks");
  if (typeof setHooks === "function")
    setHooks(activeHooks.length > 0 ? hostDispatcher : undefined);
}

function validateHookCallback(
  value: unknown,
  name: string,
): Function | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "function")
    throw codedError(
      new TypeError("hook." + name + " must be a function"),
      "ERR_ASYNC_CALLBACK",
    );
  return value;
}

class AsyncHookImpl implements AsyncHook {
  readonly #record: RegisteredHook;

  constructor(record: RegisteredHook) {
    this.#record = record;
  }

  enable(): AsyncHook {
    if (!this.#record.enabled) {
      this.#record.enabled = true;
      activeHooks.push(this.#record);
      if (activeHooks.length === 1) syncHostHooks();
    }
    return this;
  }

  disable(): AsyncHook {
    if (this.#record.enabled) {
      this.#record.enabled = false;
      const index = activeHooks.indexOf(this.#record);
      if (index !== -1) activeHooks.splice(index, 1);
      if (activeHooks.length === 0) syncHostHooks();
    }
    return this;
  }
}

export function createHook(callbacks: HookCallbacks): AsyncHook {
  if (callbacks === null || callbacks === undefined)
    throw new TypeError(
      "Cannot destructure property 'init' of '" +
        String(callbacks) +
        "' as it is " +
        String(callbacks) +
        ".",
    );
  const init = validateHookCallback(
    Reflect.get(Object(callbacks), "init"),
    "init",
  );
  const before = validateHookCallback(
    Reflect.get(Object(callbacks), "before"),
    "before",
  );
  const after = validateHookCallback(
    Reflect.get(Object(callbacks), "after"),
    "after",
  );
  const destroy = validateHookCallback(
    Reflect.get(Object(callbacks), "destroy"),
    "destroy",
  );
  const promiseResolve = validateHookCallback(
    Reflect.get(Object(callbacks), "promiseResolve"),
    "promiseResolve",
  );
  return new AsyncHookImpl({
    init,
    before,
    after,
    destroy,
    promiseResolve,
    enabled: false,
  });
}

const providerMap: Record<string, number> = Object.create(null);
providerMap.NONE = 0;
providerMap.DIRHANDLE = 1;
providerMap.DNSCHANNEL = 2;
providerMap.ELDHISTOGRAM = 3;
providerMap.FILEHANDLE = 4;
providerMap.FILEHANDLECLOSEREQ = 5;
providerMap.BLOBREADER = 6;
providerMap.FSEVENTWRAP = 7;
providerMap.FSREQCALLBACK = 8;
providerMap.FSREQPROMISE = 9;
providerMap.GETADDRINFOREQWRAP = 10;
providerMap.GETNAMEINFOREQWRAP = 11;
providerMap.HEAPSNAPSHOT = 12;
providerMap.HTTP2SESSION = 13;
providerMap.HTTP2STREAM = 14;
providerMap.HTTP2PING = 15;
providerMap.HTTP2SETTINGS = 16;
providerMap.HTTPINCOMINGMESSAGE = 17;
providerMap.HTTPCLIENTREQUEST = 18;
providerMap.LOCKS = 19;
providerMap.DTLS_ENDPOINT = 20;
providerMap.DTLS_SESSION = 21;
providerMap.JSSTREAM = 22;
providerMap.MESSAGEPORT = 23;
providerMap.PIPECONNECTWRAP = 24;
providerMap.PIPESERVERWRAP = 25;
providerMap.PIPEWRAP = 26;
providerMap.PROCESSWRAP = 27;
providerMap.PROMISE = 28;
providerMap.QUERYWRAP = 29;
providerMap.QUIC_ENDPOINT = 30;
providerMap.QUIC_LOGSTREAM = 31;
providerMap.QUIC_SESSION = 32;
providerMap.QUIC_STREAM = 33;
providerMap.QUIC_UDP = 34;
providerMap.SHUTDOWNWRAP = 35;
providerMap.SIGNALWRAP = 36;
providerMap.STATWATCHER = 37;
providerMap.STREAMPIPE = 38;
providerMap.TCPCONNECTWRAP = 39;
providerMap.TCPSERVERWRAP = 40;
providerMap.TCPWRAP = 41;
providerMap.TTYWRAP = 42;
providerMap.UDPSENDWRAP = 43;
providerMap.UDPWRAP = 44;
providerMap.SIGINTWATCHDOG = 45;
providerMap.WORKER = 46;
providerMap.WORKERCPUPROFILE = 47;
providerMap.WORKERCPUUSAGE = 48;
providerMap.WORKERHEAPPROFILE = 49;
providerMap.WORKERHEAPSNAPSHOT = 50;
providerMap.WORKERHEAPSTATISTICS = 51;
providerMap.WRITEWRAP = 52;
providerMap.ZLIB = 53;
providerMap.CHECKPRIMEREQUEST = 54;
providerMap.PBKDF2REQUEST = 55;
providerMap.KEYPAIRGENREQUEST = 56;
providerMap.KEYGENREQUEST = 57;
providerMap.KEYEXPORTREQUEST = 58;
providerMap.ARGON2REQUEST = 59;
providerMap.CIPHERREQUEST = 60;
providerMap.DERIVEBITSREQUEST = 61;
providerMap.HASHREQUEST = 62;
providerMap.RANDOMBYTESREQUEST = 63;
providerMap.RANDOMPRIMEREQUEST = 64;
providerMap.SCRYPTREQUEST = 65;
providerMap.SIGNREQUEST = 66;
providerMap.TLSWRAP = 67;
providerMap.VERIFYREQUEST = 68;

export const asyncWrapProviders: Readonly<Record<string, number>> =
  Object.freeze(providerMap);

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

  withScope(store: Store): AsyncLocalStorageScope {
    const prior = this.getStore();
    this.enterWith(store);
    let active = true;
    const dispose = (): void => {
      if (!active) return;
      active = false;
      this.#setStore(prior);
    };
    return {
      dispose,
      [Symbol.dispose]: (): void => {
        dispose();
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

export class AsyncResource {
  readonly #id: number;
  readonly #trigger: number;
  readonly #context: Context;
  #destroyed = false;

  constructor(type: string, options: number | ResourceOptions = {}) {
    if (typeof type !== "string")
      throw invalidArgument("type", "a string", type);
    const trigger =
      typeof options === "number"
        ? options
        : options.triggerAsyncId === undefined
          ? executionAsyncId()
          : options.triggerAsyncId;
    if (!Number.isSafeInteger(trigger) || trigger < -1)
      throw codedError(
        new RangeError("Invalid triggerAsyncId value: " + String(trigger)),
        "ERR_INVALID_ASYNC_ID",
      );
    this.#trigger = trigger;
    this.#id = allocateAsyncId();
    this.#context = new Context(getContext()?.stores ?? new Map(), this);
    if (activeHooks.length > 0)
      dispatchInit(this.#id, type, this.#trigger, this);
  }

  asyncId(): number {
    return this.#id;
  }
  triggerAsyncId(): number {
    return this.#trigger;
  }
  emitDestroy(): AsyncResource {
    if (!this.#destroyed) {
      this.#destroyed = true;
      if (activeHooks.length > 0) dispatchDestroy(this.#id);
    }
    return this;
  }

  runInAsyncScope<Args extends unknown[], Result>(
    fn: Callback<Args, Result>,
    receiver?: unknown,
    ...args: Args
  ): Result {
    const prior = getContext();
    const priorId = executionAsyncId();
    const priorTrigger = triggerAsyncId();
    const priorResource = executionAsyncResource();
    setContext(this.#context);
    setExecutionState(this.#id, this.#trigger, this);
    if (activeHooks.length > 0) dispatchBefore(this.#id);
    try {
      return Reflect.apply(fn, receiver, args);
    } finally {
      if (activeHooks.length > 0) dispatchAfter(this.#id);
      setExecutionState(priorId, priorTrigger, priorResource);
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

export default {
  AsyncLocalStorage,
  AsyncResource,
  executionAsyncId,
  triggerAsyncId,
  executionAsyncResource,
  createHook,
  asyncWrapProviders,
};
