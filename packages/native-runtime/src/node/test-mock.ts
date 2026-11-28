import { invalidArgument, outOfRange } from "./coded-errors.ts";

interface MockOptions {
  readonly times?: number;
}
interface MockCall {
  readonly arguments: readonly unknown[];
  readonly error: unknown;
  readonly result: unknown;
  readonly stack: Error;
  readonly target: Function | undefined;
  readonly this: unknown;
}

export class MockFunctionContext {
  readonly #original: Function;
  readonly #times: number;
  readonly #restoreProperty: () => void;
  readonly #calls: MockCall[] = [];
  readonly #once = new Map<number, Function>();
  #implementation: Function;
  constructor(
    original: Function,
    replacement: Function,
    count: number,
    restore: () => void,
  ) {
    this.#original = original;
    this.#implementation = replacement;
    this.#times = count;
    this.#restoreProperty = restore;
  }
  get calls(): MockCall[] {
    return this.#calls.slice();
  }
  callCount(): number {
    return this.#calls.length;
  }
  resetCalls(): void {
    this.#calls.length = 0;
  }
  mockImplementation(implementation: Function): void {
    if (typeof implementation !== "function")
      throw invalidArgument(
        "implementation",
        "of type function",
        implementation,
      );
    this.#implementation = implementation;
  }
  mockImplementationOnce(
    implementation: Function,
    onCall: number = this.callCount(),
  ): void {
    if (typeof implementation !== "function")
      throw invalidArgument(
        "implementation",
        "of type function",
        implementation,
      );
    if (!Number.isSafeInteger(onCall) || onCall < this.callCount())
      throw outOfRange("onCall", "an integer >= call count", onCall);
    this.#once.set(onCall, implementation);
  }
  restore(): void {
    this.#implementation = this.#original;
    this.#once.clear();
    this.#restoreProperty();
  }
  invoke(
    receiver: unknown,
    args: readonly unknown[],
    target?: Function,
  ): unknown {
    const index = this.callCount();
    const implementation = this.#once.get(index) ?? this.#implementation;
    this.#once.delete(index);
    if (index + 1 === this.#times) this.restore();
    let result: unknown, error: unknown;
    let calledThis: unknown = receiver;
    const stack = new Error();
    try {
      if (target === undefined)
        result = Reflect.apply(implementation, receiver, args);
      else {
        result = Reflect.construct(implementation, args, target);
        calledThis = result;
      }
      return result;
    } catch (cause) {
      error = cause;
      throw cause;
    } finally {
      this.#calls.push({
        arguments: args.slice(),
        error,
        result,
        stack,
        target,
        this: calledThis,
      });
    }
  }
}
function callsLimit(options: MockOptions | undefined): number {
  if (options === undefined || options.times === undefined) return Infinity;
  const times = options.times;
  if (times !== Infinity && (!Number.isSafeInteger(times) || times < 1))
    throw outOfRange("options.times", "a positive integer", times);
  return times;
}
function createMock(
  original: Function,
  context: MockFunctionContext,
): Function {
  return new Proxy(original, {
    apply(_target, receiver, args): unknown {
      return context.invoke(receiver, args);
    },
    construct(_target, args, target): object {
      const result = context.invoke(undefined, args, target);
      if (
        (typeof result !== "object" || result === null) &&
        typeof result !== "function"
      )
        throw new TypeError("Invalid mock constructor result");
      return result;
    },
    get(target, key, receiver): unknown {
      return key === "mock" ? context : Reflect.get(target, key, receiver);
    },
  });
}
function noop(..._args: unknown[]): undefined {
  return undefined;
}

export class MockTracker {
  readonly #mocks: MockFunctionContext[] = [];
  fn(
    original: Function = noop,
    implementation?: Function | MockOptions,
    options?: MockOptions,
  ): Function {
    if (typeof original !== "function")
      throw invalidArgument("original", "of type function", original);
    const replacement =
      typeof implementation === "function" ? implementation : original;
    const chosen =
      typeof implementation === "object" ? implementation : options;
    const context = new MockFunctionContext(
      original,
      replacement,
      callsLimit(chosen),
      () => {},
    );
    const result = createMock(original, context);
    this.#mocks.push(context);
    return result;
  }
  method(
    object: object,
    name: PropertyKey,
    implementation?: Function | MockOptions,
    options?: MockOptions,
  ): Function {
    if (
      (typeof object !== "object" || object === null) &&
      typeof object !== "function"
    )
      throw invalidArgument("object", "of type object", object);
    if (typeof name !== "string" && typeof name !== "symbol")
      throw invalidArgument("methodName", "of type string or symbol", name);
    const own = Object.getOwnPropertyDescriptor(object, name);
    let property = own;
    let parent = Object.getPrototypeOf(object);
    while (property === undefined && parent !== null) {
      property = Object.getOwnPropertyDescriptor(parent, name);
      parent = Object.getPrototypeOf(parent);
    }
    const original: unknown = property?.value;
    if (typeof original !== "function")
      throw invalidArgument("methodName", "a method", name);
    const replacement =
      typeof implementation === "function" ? implementation : original;
    const chosen =
      typeof implementation === "object" ? implementation : options;
    let restored = false;
    const context = new MockFunctionContext(
      original,
      replacement,
      callsLimit(chosen),
      (): void => {
        if (restored) return;
        restored = true;
        if (own === undefined) Reflect.deleteProperty(object, name);
        else Object.defineProperty(object, name, own);
      },
    );
    const result = createMock(original, context);
    Object.defineProperty(object, name, {
      value: result,
      enumerable: property?.enumerable ?? false,
      writable: property?.writable ?? true,
      configurable: own?.configurable ?? true,
    });
    this.#mocks.push(context);
    return result;
  }
  restoreAll(): void {
    for (let i = this.#mocks.length - 1; i >= 0; i--) this.#mocks[i]?.restore();
  }
  reset(): void {
    this.restoreAll();
    this.#mocks.length = 0;
  }
}
