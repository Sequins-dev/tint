declare module "node:async_hooks" {
  export interface AsyncLocalStorageOptions<Store> {
    defaultValue?: Store;
    name?: string;
  }
  export interface AsyncResourceOptions {
    triggerAsyncId?: number;
    requireManualDestroy?: boolean;
  }

  export class AsyncLocalStorage<Store = unknown> {
    constructor(options?: AsyncLocalStorageOptions<Store>);
    readonly name: string;
    static bind<Fn extends (...args: never[]) => unknown>(fn: Fn): Fn;
    static snapshot(): <Args extends unknown[], Result>(
      fn: (...args: Args) => Result,
      ...args: Args
    ) => Result;
    run<Args extends unknown[], Result>(
      store: Store,
      fn: (...args: Args) => Result,
      ...args: Args
    ): Result;
    exit<Args extends unknown[], Result>(
      fn: (...args: Args) => Result,
      ...args: Args
    ): Result;
    getStore(): Store | undefined;
    enterWith(store: Store): void;
    disable(): void;
    withScope(store: Store): Disposable;
  }

  export class AsyncResource {
    constructor(type: string, options?: number | AsyncResourceOptions);
    static bind<Fn extends (...args: never[]) => unknown>(
      fn: Fn,
      type?: string,
      receiver?: ThisParameterType<Fn>,
    ): Fn;
    runInAsyncScope<This, Args extends unknown[], Result>(
      fn: (this: This, ...args: Args) => Result,
      receiver?: This,
      ...args: Args
    ): Result;
    bind<Fn extends (...args: never[]) => unknown>(
      fn: Fn,
      receiver?: ThisParameterType<Fn>,
    ): Fn;
    asyncId(): number;
    triggerAsyncId(): number;
    emitDestroy(): this;
  }

  const asyncHooks: {
    AsyncLocalStorage: typeof AsyncLocalStorage;
    AsyncResource: typeof AsyncResource;
  };
  export default asyncHooks;
}
