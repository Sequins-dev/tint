import { codedError, invalidArgument, outOfRange } from "./coded-errors.ts";

interface MockOptions {
  readonly times?: number;
}
interface MockMethodOptions extends MockOptions {
  readonly getter?: boolean;
  readonly setter?: boolean;
}
interface MockCall {
  readonly arguments: readonly unknown[];
  readonly error: unknown;
  readonly result: unknown;
  readonly stack: Error;
  readonly target: Function | undefined;
  readonly this: unknown;
}
interface MockPropertyAccess {
  readonly type: "get" | "set";
  readonly value: unknown;
  readonly stack: Error;
}
interface Restorable {
  restore(): void;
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

export class MockPropertyContext implements Restorable {
  readonly #restoreProperty: () => void;
  readonly #accesses: MockPropertyAccess[] = [];
  readonly #once = new Map<number, unknown>();
  #value: unknown;
  constructor(initialValue: unknown, restore: () => void) {
    this.#value = initialValue;
    this.#restoreProperty = restore;
  }
  get accesses(): MockPropertyAccess[] {
    return this.#accesses.slice();
  }
  accessCount(): number {
    return this.#accesses.length;
  }
  resetAccesses(): void {
    this.#accesses.length = 0;
  }
  mockImplementation(value: unknown): void {
    this.#value = value;
  }
  mockImplementationOnce(
    value: unknown,
    onAccess: number = this.accessCount(),
  ): void {
    if (!Number.isSafeInteger(onAccess) || onAccess < this.accessCount())
      throw outOfRange("onAccess", "an integer >= access count", onAccess);
    this.#once.set(onAccess, value);
  }
  restore(): void {
    this.#once.clear();
    this.#restoreProperty();
  }
  getValue(): unknown {
    const index = this.accessCount();
    const hasOnce = this.#once.has(index);
    const value = hasOnce ? this.#once.get(index) : this.#value;
    if (hasOnce) this.#once.delete(index);
    this.#accesses.push({ type: "get", value, stack: new Error() });
    return value;
  }
  setValue(value: unknown): void {
    this.#value = value;
    this.#accesses.push({ type: "set", value, stack: new Error() });
  }
}

function findPropertyDescriptor(
  object: object,
  name: PropertyKey,
): {
  readonly own: PropertyDescriptor | undefined;
  readonly property: PropertyDescriptor | undefined;
} {
  const own = Object.getOwnPropertyDescriptor(object, name);
  let property = own;
  let parent: object | null = Object.getPrototypeOf(object);
  while (property === undefined && parent !== null) {
    property = Object.getOwnPropertyDescriptor(parent, name);
    parent = Object.getPrototypeOf(parent);
  }
  return { own, property };
}

function validateTargetObject(object: unknown): void {
  if (
    (typeof object !== "object" || object === null) &&
    typeof object !== "function"
  )
    throw invalidArgument("object", "of type object", object);
}

export class MockTracker {
  readonly #mocks: Restorable[] = [];
  get timers(): never {
    throw codedError(
      new Error("The mock.timers API is not implemented"),
      "ERR_METHOD_NOT_IMPLEMENTED",
    );
  }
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
    implementation?: Function | MockMethodOptions,
    options?: MockMethodOptions,
  ): Function {
    validateTargetObject(object);
    if (typeof name !== "string" && typeof name !== "symbol")
      throw invalidArgument("methodName", "of type string or symbol", name);
    const hasImpl = typeof implementation === "function";
    if (
      !hasImpl &&
      implementation !== undefined &&
      (typeof implementation !== "object" || implementation === null)
    )
      throw invalidArgument(
        "implementation",
        "of type function",
        implementation,
      );
    const chosen: MockMethodOptions | undefined =
      typeof implementation === "object" && implementation !== null
        ? implementation
        : options;
    const isGetter = Boolean(chosen?.getter);
    const isSetter = Boolean(chosen?.setter);
    if (isGetter && isSetter) {
      throw codedError(
        new TypeError(
          "The property 'options.setter' cannot be used with 'options.getter'. Received true",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    const { own, property } = findPropertyDescriptor(object, name);
    const original: unknown = isGetter
      ? property?.get
      : isSetter
        ? property?.set
        : property?.value;
    if (typeof original !== "function") {
      if (isGetter || isSetter) {
        throw codedError(
          new TypeError(
            "The argument 'methodName' must be a method. Received " +
              String(original),
          ),
          "ERR_INVALID_ARG_VALUE",
        );
      }
      throw invalidArgument("methodName", "a method", name);
    }
    const replacement = hasImpl ? implementation : original;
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
    if (isGetter) {
      const descriptor: PropertyDescriptor = {
        enumerable: property?.enumerable ?? false,
        configurable: own?.configurable ?? true,
      };
      Reflect.set(descriptor, "get", result);
      if (property?.set !== undefined) descriptor.set = property.set;
      Object.defineProperty(object, name, descriptor);
    } else if (isSetter) {
      const descriptor: PropertyDescriptor = {
        enumerable: property?.enumerable ?? false,
        configurable: own?.configurable ?? true,
      };
      Reflect.set(descriptor, "set", result);
      if (property?.get !== undefined) descriptor.get = property.get;
      Object.defineProperty(object, name, descriptor);
    } else {
      Object.defineProperty(object, name, {
        value: result,
        enumerable: property?.enumerable ?? false,
        writable: property?.writable ?? true,
        configurable: own?.configurable ?? true,
      });
    }
    this.#mocks.push(context);
    return result;
  }
  getter(
    object: object,
    name: PropertyKey,
    implementation?: Function | MockOptions,
    options?: MockOptions,
  ): Function {
    if (typeof implementation === "object" && implementation !== null) {
      return this.method(object, name, { ...implementation, getter: true });
    }
    return this.method(object, name, implementation, {
      ...options,
      getter: true,
    });
  }
  setter(
    object: object,
    name: PropertyKey,
    implementation?: Function | MockOptions,
    options?: MockOptions,
  ): Function {
    if (typeof implementation === "object" && implementation !== null) {
      return this.method(object, name, { ...implementation, setter: true });
    }
    return this.method(object, name, implementation, {
      ...options,
      setter: true,
    });
  }
  property(object: object, name: PropertyKey, ...rest: [unknown?]): object {
    validateTargetObject(object);
    if (typeof name !== "string" && typeof name !== "symbol")
      throw invalidArgument("propertyName", "of type string or symbol", name);
    const own = Object.getOwnPropertyDescriptor(object, name);
    if (own === undefined) {
      throw codedError(
        new TypeError(
          "The argument 'propertyName' is not a property of the object. Received '" +
            String(name) +
            "'",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    const initialValue: unknown =
      rest.length > 0 ? rest[0] : Reflect.get(object, name);
    let restored = false;
    const context = new MockPropertyContext(initialValue, (): void => {
      if (restored) return;
      restored = true;
      Object.defineProperty(object, name, own);
    });
    Object.defineProperty(object, name, {
      get(): unknown {
        return context.getValue();
      },
      set(nextValue: unknown): void {
        context.setValue(nextValue);
      },
      enumerable: own.enumerable ?? false,
      configurable: own.configurable ?? true,
    });
    const proxy = new Proxy(object, {
      get(target, key, receiver): unknown {
        return key === "mock" ? context : Reflect.get(target, key, receiver);
      },
    });
    this.#mocks.push(context);
    return proxy;
  }
  restoreAll(): void {
    for (let i = this.#mocks.length - 1; i >= 0; i--) this.#mocks[i]?.restore();
  }
  reset(): void {
    this.restoreAll();
    this.#mocks.length = 0;
  }
}
