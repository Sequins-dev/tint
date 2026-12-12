declare module "node:async_hooks" {
  export interface AsyncLocalStorageOptions<Store> {
    defaultValue?: Store;
    name?: string;
  }
  export interface AsyncLocalStorageScope extends Disposable {
    dispose(): void;
  }
  export interface AsyncResourceOptions {
    triggerAsyncId?: number;
    requireManualDestroy?: boolean;
  }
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
    enable(): this;
    disable(): this;
  }

  export function executionAsyncId(): number;
  export function triggerAsyncId(): number;
  export function executionAsyncResource(): object;
  export function createHook(callbacks: HookCallbacks): AsyncHook;
  export const asyncWrapProviders: Readonly<Record<string, number>>;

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
    withScope(store: Store): AsyncLocalStorageScope;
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
    executionAsyncId: typeof executionAsyncId;
    triggerAsyncId: typeof triggerAsyncId;
    executionAsyncResource: typeof executionAsyncResource;
    createHook: typeof createHook;
    asyncWrapProviders: typeof asyncWrapProviders;
  };
  export default asyncHooks;
}
