declare module "node:test" {
  export interface HookOptions {
    signal?: AbortSignal;
    timeout?: number;
  }
  export type ExpectFailureMatcher =
    RegExp | Function | Error | Record<string, unknown>;
  export interface ExpectFailureOptions {
    label?: string;
    match?: ExpectFailureMatcher;
  }
  export type ExpectFailureOption = boolean | string | ExpectFailureOptions;
  export interface TestOptions extends HookOptions {
    only?: boolean;
    skip?: boolean | string;
    todo?: boolean | string;
    plan?: number;
    expectFailure?: ExpectFailureOption;
  }
  export interface TestPlanOptions {
    wait?: boolean | number;
  }
  export interface WaitForOptions {
    interval?: number;
    timeout?: number;
  }
  export interface MockOptions {
    times?: number;
  }
  export interface MockGetterOptions extends MockOptions {
    getter: true;
    setter?: false;
  }
  export interface MockSetterOptions extends MockOptions {
    setter: true;
    getter?: false;
  }
  export interface MockPropertyAccess<V = unknown> {
    readonly type: "get" | "set";
    readonly value: V;
    readonly stack: Error;
  }
  export interface MockPropertyContext<V = unknown> {
    readonly accesses: MockPropertyAccess<V>[];
    accessCount(): number;
    resetAccesses(): void;
    mockImplementation(value: V): void;
    mockImplementationOnce(value: V, onAccess?: number): void;
    restore(): void;
  }
  export type MockProperty<T extends object, K extends keyof T> = T & {
    readonly mock: MockPropertyContext<T[K]>;
  };
  type Callable = (...args: any[]) => any;
  type Constructor = abstract new (...args: any[]) => any;
  type Mockable = Callable | Constructor;
  type MockParameters<F extends Mockable> = F extends Callable
    ? Parameters<F>
    : F extends Constructor
      ? ConstructorParameters<F>
      : never;
  type MockResult<F extends Mockable> = F extends Callable
    ? ReturnType<F>
    : F extends Constructor
      ? InstanceType<F>
      : never;
  export interface MockCall<F extends Mockable> {
    readonly arguments: MockParameters<F>;
    readonly error: unknown;
    readonly result: MockResult<F> | undefined;
    readonly stack: Error;
    readonly target: Function | undefined;
    readonly this: F extends Constructor
      ? InstanceType<F> | undefined
      : ThisParameterType<F>;
  }
  export interface MockFunctionContext<F extends Mockable> {
    readonly calls: MockCall<F>[];
    callCount(): number;
    resetCalls(): void;
    mockImplementation(implementation: F): void;
    mockImplementationOnce(implementation: F, onCall?: number): void;
    restore(): void;
  }
  export type Mock<F extends Mockable> = F & {
    readonly mock: MockFunctionContext<F>;
  };
  type MethodKey<T> = {
    [K in keyof T]-?: T[K] extends Callable
      ? K extends string | symbol
        ? K
        : never
      : never;
  }[keyof T];
  type Method<T, K extends keyof T> = Extract<T[K], Callable>;
  export interface MockTracker {
    readonly timers: unknown;
    fn(): Mock<() => undefined>;
    fn<F extends Mockable>(original: F, options?: MockOptions): Mock<F>;
    fn<F extends Mockable>(
      original: F,
      implementation: NoInfer<F>,
      options?: MockOptions,
    ): Mock<F>;
    method<T extends object, K extends MethodKey<T>>(
      object: T,
      name: K,
      options?: MockOptions,
    ): Mock<Method<T, K>>;
    method<T extends object, K extends MethodKey<T>>(
      object: T,
      name: K,
      implementation: NoInfer<Method<T, K>>,
      options?: MockOptions,
    ): Mock<Method<T, K>>;
    method<T extends object, K extends PropertyKey & keyof T>(
      object: T,
      name: K,
      options: MockGetterOptions,
    ): Mock<() => T[K]>;
    method<T extends object, K extends PropertyKey & keyof T>(
      object: T,
      name: K,
      implementation: (this: T) => T[K],
      options: MockGetterOptions,
    ): Mock<() => T[K]>;
    method<T extends object, K extends PropertyKey & keyof T>(
      object: T,
      name: K,
      options: MockSetterOptions,
    ): Mock<(value: T[K]) => void>;
    method<T extends object, K extends PropertyKey & keyof T>(
      object: T,
      name: K,
      implementation: (this: T, value: T[K]) => void,
      options: MockSetterOptions,
    ): Mock<(value: T[K]) => void>;
    getter<T extends object, K extends PropertyKey & keyof T>(
      object: T,
      name: K,
      options?: MockOptions,
    ): Mock<() => T[K]>;
    getter<T extends object, K extends PropertyKey & keyof T>(
      object: T,
      name: K,
      implementation: (this: T) => T[K],
      options?: MockOptions,
    ): Mock<() => T[K]>;
    setter<T extends object, K extends PropertyKey & keyof T>(
      object: T,
      name: K,
      options?: MockOptions,
    ): Mock<(value: T[K]) => void>;
    setter<T extends object, K extends PropertyKey & keyof T>(
      object: T,
      name: K,
      implementation: (this: T, value: T[K]) => void,
      options?: MockOptions,
    ): Mock<(value: T[K]) => void>;
    property<T extends object, K extends PropertyKey & keyof T>(
      object: T,
      name: K,
      value?: T[K],
    ): MockProperty<T, K>;
    restoreAll(): void;
    reset(): void;
  }
  type Assert = typeof import("node:assert/strict").default;
  export interface TestContextAssert extends Omit<
    Assert,
    "Assert" | "AssertionError" | "strict"
  > {
    called<F extends Mockable>(fn: Mock<F>, message?: string): void;
    callCount<F extends Mockable>(
      fn: Mock<F>,
      times: number,
      message?: string,
    ): void;
    nthCalledWith<F extends Mockable>(
      fn: Mock<F>,
      n: number,
      ...args: MockParameters<F>
    ): void;
    lastCalledWith<F extends Mockable>(
      fn: Mock<F>,
      ...args: MockParameters<F>
    ): void;
  }
  type Done = (error?: unknown) => void;
  export type TestFn = (
    this: TestContext,
    context: TestContext,
    done: Done,
  ) => unknown;
  export interface SuiteContext {
    readonly name: string;
    readonly fullName: string;
    readonly filePath: string | undefined;
    readonly signal: AbortSignal;
    readonly passed: boolean;
    readonly attempt: number;
    diagnostic(message: string): void;
  }
  export type SuiteFn = (this: SuiteContext, context: SuiteContext) => unknown;
  export type TestHook = (fn?: TestFn, options?: HookOptions) => void;
  interface Register<Fn> {
    (name?: string, fn?: Fn): Promise<void>;
    (name: string | undefined, options: TestOptions, fn?: Fn): Promise<void>;
    (options: TestOptions, fn?: Fn): Promise<void>;
    (fn: Fn): Promise<void>;
  }
  interface WithFlags<Fn> extends Register<Fn> {
    skip: Register<Fn>;
    todo: Register<Fn>;
    only: Register<Fn>;
    expectFailure: Register<Fn>;
  }
  export interface TestContext {
    readonly name: string;
    readonly fullName: string;
    readonly filePath: string | undefined;
    readonly signal: AbortSignal;
    readonly passed: boolean;
    readonly error: unknown;
    readonly attempt: number;
    readonly assert: TestContextAssert;
    readonly mock: MockTracker;
    test: Register<TestFn>;
    before: TestHook;
    after: TestHook;
    beforeEach: TestHook;
    afterEach: TestHook;
    skip(message?: string): void;
    todo(message?: string): void;
    runOnly(shouldRunOnlyTests: boolean): void;
    diagnostic(message: string): void;
    plan(count: number, options?: TestPlanOptions): void;
    waitFor<T>(
      condition: () => T | PromiseLike<T>,
      options?: WaitForOptions,
    ): Promise<T>;
  }
  export interface TestAssert {
    register(name: string, fn: (...args: any[]) => any): void;
  }
  interface Test extends WithFlags<TestFn> {
    test: Test;
    it: Test;
    describe: WithFlags<SuiteFn>;
    suite: WithFlags<SuiteFn>;
    assert: TestAssert;
    mock: MockTracker;
    run: typeof run;
    snapshot: typeof snapshot;
    before: TestHook;
    after: TestHook;
    beforeEach: TestHook;
    afterEach: TestHook;
    getTestContext(): TestContext | undefined;
  }
  export const test: Test;
  export const it: Test;
  export const describe: WithFlags<SuiteFn>;
  export const suite: typeof describe;
  export const before: TestHook;
  export const after: TestHook;
  export const beforeEach: TestHook;
  export const afterEach: TestHook;
  export function getTestContext(): TestContext | undefined;
  export const assert: TestAssert;
  export const skip: Register<TestFn>;
  export const todo: Register<TestFn>;
  export const only: Register<TestFn>;
  export const expectFailure: Register<TestFn>;
  export type SnapshotSerializer = (value: unknown) => string;
  export const snapshot: {
    setDefaultSnapshotSerializers(
      serializers: readonly SnapshotSerializer[],
    ): void;
    setResolveSnapshotPath(fn: (path?: string) => string): void;
  };
  export interface RunOptions {
    readonly concurrency?: number | boolean;
    readonly cwd?: string;
    readonly files?: readonly string[];
    readonly globPatterns?: readonly string[];
    readonly inspectPort?: number | (() => number);
    readonly isolation?: "process" | "none";
    readonly only?: boolean;
    readonly setup?: (
      reporter: import("node:stream").Readable,
    ) => void | Promise<void>;
    readonly shard?: { readonly index: number; readonly total: number };
    readonly signal?: AbortSignal;
    readonly testNamePatterns?: string | RegExp | readonly (string | RegExp)[];
    readonly testSkipPatterns?: string | RegExp | readonly (string | RegExp)[];
    readonly timeout?: number;
    readonly watch?: boolean;
  }
  export function run(options?: RunOptions): import("node:stream").Readable;
  export const mock: MockTracker;
  export default test;
}

declare module "node:test/reporters" {
  export interface TestReporterEvent {
    readonly type: string;
    readonly data?: Record<string, unknown>;
  }
  export function tap(
    source: AsyncIterable<TestReporterEvent>,
  ): AsyncGenerator<string, void, undefined>;
  export function spec(
    source: AsyncIterable<TestReporterEvent>,
  ): AsyncGenerator<string, void, undefined>;
  export function dot(
    source: AsyncIterable<TestReporterEvent>,
  ): AsyncGenerator<string, void, undefined>;
  export function junit(
    source: AsyncIterable<TestReporterEvent>,
  ): AsyncGenerator<string, void, undefined>;
  export function lcov(
    source: AsyncIterable<TestReporterEvent>,
  ): AsyncGenerator<string, void, undefined>;
  const reporters: Omit<typeof import("node:test/reporters"), "default">;
  export default reporters;
}
