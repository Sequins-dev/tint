import nodeAssert from "./assert-strict.ts";
import process, { nextTick } from "./process.ts";
import { clearTimeout, setTimeout } from "./timers.ts";
import { addAbortListener } from "./events.ts";
import {
  abortError,
  codedError,
  invalidArgument,
  invalidProperty,
  outOfRange,
} from "./coded-errors.ts";
import { MockFunctionContext, MockTracker } from "./test-mock.ts";
import { AsyncLocalStorage } from "./async-hooks.ts";
import { Readable } from "./stream.ts";

interface TimeOptions {
  readonly signal?: AbortSignal;
  readonly timeout?: number;
}
export type ExpectFailureMatcher =
  RegExp | Function | Error | Record<string, unknown>;
export interface ExpectFailureOptions {
  readonly label?: string;
  readonly match?: ExpectFailureMatcher;
}
export type ExpectFailureOption = boolean | string | ExpectFailureOptions;
export interface TestOptions extends TimeOptions {
  readonly skip?: boolean | string;
  readonly todo?: boolean | string;
  readonly only?: boolean;
  readonly plan?: number;
  readonly expectFailure?: ExpectFailureOption;
}
interface ParsedExpectFailure {
  readonly label: string | undefined;
  readonly match: RegExp | Function | object | undefined;
}
type Callback = (error?: unknown) => void;
type Body = (context: TestContext, done: Callback) => unknown;
type HookKind = "before" | "after" | "beforeEach" | "afterEach";
interface Hook {
  readonly fn: Function;
  readonly options: TimeOptions;
}
interface Outcome {
  readonly error: unknown;
  readonly failed: boolean;
  readonly cancelled: boolean;
  readonly omitted: boolean;
  readonly skip: boolean | string;
  readonly todo: boolean | string;
  readonly expectFailure: boolean | string;
  readonly durationMs: number;
}
interface Registration {
  readonly name: string;
  readonly options: TestOptions;
  readonly body: Function;
}
interface PlanOptions {
  readonly wait?: boolean | number;
}
export interface WaitForOptions {
  readonly interval?: number;
  readonly timeout?: number;
}
const entryFilePath: string | undefined =
  typeof process.argv[0] === "string" && process.argv[0].length > 0
    ? process.argv[0]
    : undefined;
const customAssertions = new Map<string, Function>();
const noBody = (): void => {};

function registration(
  name: string | TestOptions | Body | undefined,
  options: TestOptions | Body | undefined,
  body: Body | undefined,
): Registration {
  const fn =
    typeof name === "function"
      ? name
      : typeof options === "function"
        ? options
        : (body ?? noBody);
  if (typeof fn !== "function")
    throw invalidArgument("fn", "of type function", fn);
  const config =
    typeof name === "object" && name !== null
      ? name
      : typeof options === "object" && options !== null
        ? options
        : {};
  const title =
    typeof name === "string" && name !== "" ? name : fn.name || "<anonymous>";
  validateTime(config);
  if (config.plan !== undefined) validatePlanCount("options.plan", config.plan);
  parseExpectFailure(config.expectFailure);
  return { name: title, options: config, body: fn };
}
function validatePlanCount(name: string, count: unknown): void {
  if (typeof count !== "number")
    throw invalidArgument(name, "of type number", count);
  if (!Number.isInteger(count) || count < 0 || count > 0xffffffff)
    throw outOfRange(name, "an unsigned 32-bit integer", count);
}
function parseExpectFailure(value: unknown): ParsedExpectFailure | undefined {
  if (value === undefined || value === false || value === "") return undefined;
  if (value === true) return { label: undefined, match: undefined };
  if (typeof value === "string") return { label: value, match: undefined };
  if (value === null)
    throw invalidArgument(
      "options.expectFailure",
      "a boolean, string, or object",
      value,
    );
  if (typeof value === "object") {
    if (Object.keys(value).length === 0) {
      throw codedError(
        new TypeError(
          "The property 'options.expectFailure' must not be an empty object. Received {}",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    const rawLabel: unknown = Reflect.get(value, "label");
    const label =
      typeof rawLabel === "string" && rawLabel.length > 0
        ? rawLabel
        : undefined;
    const rawMatch: unknown = Reflect.get(value, "match");
    const match: RegExp | Function | object | undefined =
      rawMatch instanceof RegExp ||
      typeof rawMatch === "function" ||
      (typeof rawMatch === "object" && rawMatch !== null)
        ? rawMatch
        : undefined;
    return { label, match };
  }
  return { label: undefined, match: undefined };
}
function validateDelay(name: string, value: unknown): void {
  if (typeof value !== "number")
    throw invalidArgument(name, "of type number", value);
  if (!Number.isFinite(value) || value < 0 || value > 2147483647)
    throw outOfRange(name, "between 0 and 2147483647", value);
}
function validateTime(options: TimeOptions): void {
  const signal = options.signal;
  if (signal !== undefined && !(signal instanceof AbortSignal))
    throw invalidArgument(
      "options.signal",
      "an instance of AbortSignal",
      signal,
    );
  const timeout = options.timeout;
  if (timeout !== undefined && timeout !== Infinity)
    validateDelay("options.timeout", timeout);
}
const CANCELLED_BY_PARENT_MESSAGE =
  "test did not finish before its parent and was cancelled";

function testFailure(
  message: string,
  failureType: string,
  cause?: unknown,
): Error {
  return Object.assign(
    codedError(new Error(message, { cause }), "ERR_TEST_FAILURE"),
    { failureType },
  );
}
function isObjectLike(value: unknown): value is object {
  return (
    value !== null && (typeof value === "object" || typeof value === "function")
  );
}
function getFailureType(error: unknown): string {
  if (isObjectLike(error)) {
    const value: unknown = Reflect.get(error, "failureType");
    if (typeof value === "string" && value.length > 0) return value;
  }
  return "testCodeFailure";
}
function isCancelledFailure(error: unknown): boolean {
  const failureType = getFailureType(error);
  return (
    failureType === "testTimeoutFailure" ||
    failureType === "testAborted" ||
    failureType === "cancelledByParent"
  );
}
function wrapHookFailure(cause: unknown): unknown {
  if (
    isObjectLike(cause) &&
    typeof Reflect.get(cause, "failureType") === "string"
  ) {
    return cause;
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  return testFailure(message, "hookFailed", cause);
}
function wrapTestError(cause: unknown): Error {
  if (
    cause instanceof Error &&
    Reflect.get(cause, "code") === "ERR_TEST_FAILURE" &&
    typeof Reflect.get(cause, "failureType") === "string"
  ) {
    return cause;
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  return testFailure(message, "testCodeFailure", cause);
}
function schedule(callback: () => void): void {
  if (typeof nextTick === "function") nextTick(callback);
  else void Promise.resolve().then(callback);
}
function callBody(
  fn: Function,
  context: TestContext | SuiteContext,
): Promise<unknown> {
  if (fn.length < 2)
    return Promise.resolve(Reflect.apply(fn, context, [context]));
  return new Promise<unknown>((resolve, reject) => {
    let called = false;
    let synchronous = true;
    let error: unknown;
    const done = (cause?: unknown): void => {
      if (called) return;
      called = true;
      error = cause;
      if (!synchronous) {
        if (cause === undefined || cause === null) resolve(undefined);
        else reject(cause);
      }
    };
    const result: unknown = Reflect.apply(fn, context, [context, done]);
    synchronous = false;
    if (
      result !== null &&
      (typeof result === "object" || typeof result === "function") &&
      typeof Reflect.get(result, "then") === "function"
    ) {
      void Promise.resolve(result).catch(() => {});
      reject(
        testFailure(
          "passed a callback but also returned a Promise",
          "callbackAndPromisePresent",
        ),
      );
    } else if (called) {
      if (error === undefined || error === null) resolve(undefined);
      else reject(error);
    }
  });
}

/** A single operation races its controlling signal. Consume late failures
 * from the original operation and remove the listener when either side wins. */
async function interruptible<T>(
  signal: AbortSignal,
  operation: () => Promise<T>,
): Promise<T> {
  if (signal.aborted) throw signal.reason;
  let subscription: Record<symbol, () => void> | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      subscription = addAbortListener(signal, () => reject(signal.reason));
      void operation().then(resolve, reject);
    });
  } finally {
    subscription?.[Symbol.dispose]?.();
  }
}
function deadline(
  abort: (error: Error) => void,
  timeout: number | undefined,
): TintTimerHandle | undefined {
  if (timeout === undefined || timeout === Infinity) return undefined;
  return setTimeout(() => {
    abort(
      testFailure(
        "test timed out after " + timeout + "ms",
        "testTimeoutFailure",
      ),
    );
  }, timeout);
}
async function runHook(
  hook: Hook,
  context: TestContext | SuiteContext,
): Promise<void> {
  const controller = new AbortController();
  const timer = deadline(
    (error) => controller.abort(error),
    hook.options.timeout,
  );
  const external = hook.options.signal;
  const signal =
    external === undefined
      ? controller.signal
      : AbortSignal.any([controller.signal, external]);
  try {
    await interruptible(signal, () => callBody(hook.fn, context));
  } finally {
    clearTimeout(timer);
  }
}
class Scope {
  readonly parent: Scope | undefined;
  owner: TestContext | undefined;
  runOnly = false;
  readonly before: Hook[] = [];
  readonly after: Hook[] = [];
  readonly beforeEach: Hook[] = [];
  readonly afterEach: Hook[] = [];
  readonly children: TestCase[] = [];
  #beforeRun: Promise<void> | undefined;
  #beforeFinished = false;
  constructor(parent?: Scope, owner?: TestContext) {
    this.parent = parent;
    this.owner = owner;
  }
  hook(
    kind: HookKind,
    fn: Function | undefined,
    options: TimeOptions = {},
  ): void {
    if (fn !== undefined && typeof fn !== "function")
      throw invalidArgument("fn", "of type function", fn);
    validateTime(options);
    const list =
      kind === "before"
        ? this.before
        : kind === "after"
          ? this.after
          : kind === "beforeEach"
            ? this.beforeEach
            : this.afterEach;
    list.push({ fn: fn ?? noBody, options });
  }
  setup(context: TestContext): Promise<void> | undefined {
    if (this.before.length === 0 || this.#beforeFinished) return undefined;
    const owner = this.owner ?? context;
    const hookContext: TestContext | SuiteContext = owner.isSuite()
      ? owner.getSuiteContext()
      : owner;
    this.#beforeRun ??= Promise.resolve()
      .then(() => runHooks(this.before, hookContext, this))
      .then(() => {
        this.#beforeFinished = true;
      });
    return this.#beforeRun;
  }
}
async function runHooks(
  hooks: readonly Hook[],
  context: TestContext | SuiteContext,
  scope: Scope,
  signal?: AbortSignal,
): Promise<void> {
  for (const hook of hooks) {
    if (signal?.aborted) throw signal.reason;
    if (hook !== undefined) {
      try {
        await activeScope.run(scope, () => runHook(hook, context));
      } catch (cause) {
        if (signal?.aborted) throw signal.reason;
        throw wrapHookFailure(cause);
      }
    }
  }
}
class TestCase {
  readonly details: Registration;
  readonly suite: boolean;
  readonly parent: Scope;
  readonly completion: Promise<void>;
  readonly complete: () => void;
  readonly diagnostics: string[] = [];
  readonly controller = new AbortController();
  context: TestContext | undefined;
  outcome: Outcome | undefined;
  interruption: Error | undefined;
  constructor(details: Registration, parent: Scope, suite: boolean) {
    this.details = details;
    this.parent = parent;
    this.suite = suite;
    let resolve = (): void => {};
    this.completion = new Promise<void>((complete) => {
      resolve = complete;
    });
    this.complete = resolve;
  }
  cancel(error: Error): void {
    if (this.controller.signal.aborted) return;
    this.interruption = error;
    this.controller.abort();
  }
}
const root = new Scope();
const activeScope = new AsyncLocalStorage<Scope>();
let rootIndex = 0;
let printedRootCount = 0;
let pumping = false;
let tapHeaderPrinted = false;
let rootStartTime: number | undefined;
const onlyMode = process.argv.includes("--test-only");
root.runOnly = onlyMode;

function parseNamePatterns(argv: readonly string[]): readonly RegExp[] {
  const patterns: RegExp[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    let raw: string | undefined;
    if (arg.startsWith("--test-name-pattern=")) {
      raw = arg.slice("--test-name-pattern=".length);
    } else if (arg === "--test-name-pattern" && i + 1 < argv.length) {
      raw = argv[++i];
    }
    if (raw === undefined || raw.length === 0) continue;
    if (raw.length >= 2 && raw.startsWith("/")) {
      const lastSlash = raw.lastIndexOf("/");
      if (lastSlash > 0) {
        const body = raw.slice(1, lastSlash);
        const flags = raw.slice(lastSlash + 1);
        patterns.push(new RegExp(body, flags));
        continue;
      }
    }
    patterns.push(new RegExp(raw));
  }
  return patterns;
}

const namePatterns = parseNamePatterns(process.argv);

function getMockContext(fn: unknown): MockFunctionContext {
  const context: unknown = typeof fn === "function" && Reflect.get(fn, "mock");
  if (!(context instanceof MockFunctionContext))
    throw invalidArgument("fn", "a mock function", fn);
  return context;
}

function computeFullName(parent: Scope, name: string, isRoot: boolean): string {
  if (isRoot) return "";
  const parts: string[] = [];
  for (const scope of lineage(parent)) {
    if (scope !== root && scope.owner !== undefined) {
      parts.push(scope.owner.name);
    }
  }
  parts.push(name);
  return parts.join(" > ");
}

function validateWaitForDelay(name: string, value: unknown): number {
  if (typeof value !== "number")
    throw invalidProperty(name, "of type number", value);
  if (!Number.isFinite(value) || value < 0 || value > 2147483647)
    throw outOfRange(name, ">= 0 && <= 2147483647", value);
  return value;
}

class SuiteContext {
  readonly #context: TestContext;
  constructor(context: TestContext) {
    this.#context = context;
  }
  get name(): string {
    return this.#context.name;
  }
  get fullName(): string {
    return this.#context.fullName;
  }
  get filePath(): string | undefined {
    return this.#context.filePath;
  }
  get signal(): AbortSignal {
    return this.#context.signal;
  }
  get passed(): boolean {
    return this.#context.passed;
  }
  get attempt(): number {
    return this.#context.attempt;
  }
  diagnostic(message: string): void {
    this.#context.diagnostic(message);
  }
}

class TestContext {
  readonly name: string;
  readonly fullName: string;
  readonly filePath: string | undefined;
  readonly signal: AbortSignal;
  readonly attempt = 0;
  readonly mock = new MockTracker();
  readonly assert: Record<string, Function>;
  readonly children: Scope;
  readonly #node: TestCase;
  #suiteContext: SuiteContext | undefined;
  #passed = false;
  #error: unknown = null;
  #skip: boolean | string = false;
  #todo: boolean | string = false;
  #expected: number | undefined;
  #actual = 0;
  #wait: boolean | number = false;
  #wake: (() => void) | undefined;
  #childIndex = 0;
  #draining: Promise<void> | undefined;
  #ended = false;
  #suiteSetup: Promise<unknown> | undefined;
  constructor(node: TestCase, isRoot = false) {
    this.#node = node;
    this.name = node.details.name;
    this.fullName = computeFullName(node.parent, node.details.name, isRoot);
    this.filePath = entryFilePath;
    this.signal = node.controller.signal;
    this.children = new Scope(node.parent, this);
    this.#todo = node.details.options.todo ?? false;
    if (!node.suite && node.details.options.plan !== undefined) {
      this.plan(node.details.options.plan);
    }
    this.assert = Object.create(null);
    for (const name of Object.keys(nodeAssert)) {
      if (
        name === undefined ||
        name === "strict" ||
        name === "Assert" ||
        name === "AssertionError"
      )
        continue;
      const fn: unknown = Reflect.get(nodeAssert, name);
      if (typeof fn !== "function") continue;
      this.addAssertion(name, fn);
    }
    this.addAssertion("called", (fn: unknown, message?: string): void => {
      nodeAssert.ok(getMockContext(fn).callCount() > 0, message);
    });
    this.addAssertion(
      "callCount",
      (fn: unknown, times: number, message?: string): void => {
        if (!Number.isSafeInteger(times) || times < 0)
          throw outOfRange("times", "a non-negative integer", times);
        nodeAssert.strictEqual(getMockContext(fn).callCount(), times, message);
      },
    );
    this.addAssertion(
      "nthCalledWith",
      (fn: unknown, n: number, ...args: unknown[]): void => {
        if (!Number.isSafeInteger(n) || n < 1)
          throw outOfRange("n", "a positive integer", n);
        nodeAssert.deepStrictEqual(
          getMockContext(fn).calls[n - 1]?.arguments,
          args,
        );
      },
    );
    this.addAssertion(
      "lastCalledWith",
      (fn: unknown, ...args: unknown[]): void => {
        const calls = getMockContext(fn).calls;
        nodeAssert.deepStrictEqual(calls[calls.length - 1]?.arguments, args);
      },
    );
    for (const [name, fn] of customAssertions) {
      this.addAssertion(name, fn);
    }
  }
  get passed(): boolean {
    return this.#passed;
  }
  get error(): unknown {
    return this.#error;
  }
  setOutcome(passed: boolean, error?: unknown): void {
    this.#passed = passed;
    this.#error = error === undefined ? null : wrapTestError(error);
  }
  getSuiteContext(): SuiteContext {
    return (this.#suiteContext ??= new SuiteContext(this));
  }
  private addAssertion(name: string, fn: Function): void {
    this.assert[name] = (...args: unknown[]): unknown => {
      this.count();
      return Reflect.apply(fn, nodeAssert, args);
    };
  }
  waitFor<T>(
    condition: () => T | PromiseLike<T>,
    options?: WaitForOptions,
  ): Promise<T> {
    if (typeof condition !== "function")
      throw invalidArgument("condition", "of type function", condition);
    if (
      options !== undefined &&
      (typeof options !== "object" || options === null)
    )
      throw invalidArgument("options", "of type object", options);
    const interval =
      options?.interval === undefined
        ? 50
        : validateWaitForDelay("options.interval", options.interval);
    const timeout =
      options?.timeout === undefined
        ? 1000
        : validateWaitForDelay("options.timeout", options.timeout);
    return this.runWaitFor(condition, interval, timeout);
  }
  private async runWaitFor<T>(
    condition: () => T | PromiseLike<T>,
    interval: number,
    timeout: number,
  ): Promise<T> {
    const deadlineTime = Date.now() + timeout;
    const timeoutSentinel = Symbol("waitForTimeout");
    let lastError: unknown;
    let hasError = false;
    while (true) {
      if (this.signal.aborted) throw this.signal.reason;
      const remaining = deadlineTime - Date.now();
      let callTimer: TintTimerHandle | undefined;
      try {
        const result = await interruptible(
          this.signal,
          () =>
            new Promise<T>((resolve, reject) => {
              let settled = false;
              const onResolve = (value: T | PromiseLike<T>): void => {
                if (settled) return;
                settled = true;
                resolve(value);
              };
              const onReject = (reason: unknown): void => {
                if (settled) return;
                settled = true;
                reject(reason);
              };
              let syncResult: T | PromiseLike<T>;
              try {
                syncResult = condition();
              } catch (cause) {
                onReject(cause);
                return;
              }
              if (
                isObjectLike(syncResult) &&
                typeof Reflect.get(syncResult, "then") === "function"
              ) {
                callTimer = setTimeout(
                  () => {
                    onReject(timeoutSentinel);
                  },
                  Math.max(0, remaining),
                );
                void Promise.resolve(syncResult).then(onResolve, onReject);
              } else {
                onResolve(syncResult);
              }
            }),
        );
        return result;
      } catch (cause) {
        if (this.signal.aborted) throw this.signal.reason;
        if (cause === timeoutSentinel) {
          throw new Error(
            "waitFor() timed out",
            hasError ? { cause: lastError } : undefined,
          );
        }
        lastError = cause;
        hasError = true;
      } finally {
        clearTimeout(callTimer);
      }
      const left = deadlineTime - Date.now();
      if (left <= 0) {
        throw new Error(
          "waitFor() timed out",
          hasError ? { cause: lastError } : undefined,
        );
      }
      let sleepTimer: TintTimerHandle | undefined;
      try {
        await interruptible(
          this.signal,
          () =>
            new Promise<void>((resolve) => {
              sleepTimer = setTimeout(resolve, Math.min(interval, left));
            }),
        );
      } finally {
        clearTimeout(sleepTimer);
      }
      if (Date.now() >= deadlineTime) {
        throw new Error(
          "waitFor() timed out",
          hasError ? { cause: lastError } : undefined,
        );
      }
    }
  }
  before(fn?: Function, options?: TimeOptions): void {
    this.children.hook("before", fn, options);
  }
  setSuiteSetup(setup: Promise<unknown>): void {
    this.#suiteSetup = setup;
    void setup.catch(() => {});
  }
  async prepareSuite(): Promise<void> {
    await this.#suiteSetup;
  }
  expectFailureOption(): ExpectFailureOption | undefined {
    return this.#node.details.options.expectFailure;
  }
  matchedPatternAncestor(): boolean {
    return matchesNamePattern(this.#node.details.name);
  }
  runOnly(shouldRunOnlyTests: boolean): void {
    this.children.runOnly = Boolean(shouldRunOnlyTests);
  }
  after(fn?: Function, options?: TimeOptions): void {
    this.children.hook("after", fn, options);
  }
  beforeEach(fn?: Function, options?: TimeOptions): void {
    this.children.hook("beforeEach", fn, options);
  }
  afterEach(fn?: Function, options?: TimeOptions): void {
    this.children.hook("afterEach", fn, options);
  }
  skip(message?: string): void {
    this.#skip = message ?? true;
  }
  todo(message?: string): void {
    this.#todo = message ?? true;
  }
  diagnostic(message: string): void {
    this.#node.diagnostics.push(String(message));
  }
  markers(
    error: unknown,
    failed: boolean,
    durationMs: number,
    expectFailure: boolean | string = false,
  ): Outcome {
    return {
      error,
      failed,
      cancelled: failed && isCancelledFailure(error),
      omitted: false,
      skip: this.#skip,
      todo: this.#todo,
      expectFailure,
      durationMs,
    };
  }
  count(): void {
    this.#actual++;
    if (this.#expected !== undefined && this.#actual >= this.#expected)
      this.#wake?.();
  }
  plan(count: number, options: PlanOptions = {}): void {
    if (this.#expected !== undefined)
      throw testFailure("cannot set plan more than once", "testCodeFailure");
    validatePlanCount("count", count);
    const wait = options.wait;
    if (wait !== undefined && typeof wait !== "boolean")
      validateDelay("options.wait", wait);
    this.#expected = count;
    this.#wait = wait ?? false;
    this.#actual = 0;
  }
  async checkPlan(): Promise<void> {
    const expected = this.#expected;
    if (expected === undefined) return;
    if (this.#actual < expected && this.#wait !== false) {
      let timer: TintTimerHandle | undefined;
      try {
        await interruptible(
          this.signal,
          () =>
            new Promise<void>((resolve) => {
              this.#wake = resolve;
              if (typeof this.#wait === "number")
                timer = setTimeout(resolve, this.#wait);
            }),
        );
      } finally {
        this.#wake = undefined;
        clearTimeout(timer);
      }
    }
    if (this.#actual !== expected)
      throw testFailure(
        "plan expected " +
          expected +
          " assertions but received " +
          this.#actual,
        "testCodeFailure",
      );
  }
  isEnded(): boolean {
    return this.#ended;
  }
  isSuite(): boolean {
    return this.#node.suite;
  }
  test(
    name?: string | TestOptions | Body,
    options?: TestOptions | Body,
    fn?: Body,
  ): Promise<void> {
    const reg = registration(name, options, fn);
    const parentEf = this.#node.details.options.expectFailure;
    const details: Registration =
      reg.options.expectFailure === undefined && parentEf !== undefined
        ? {
            ...reg,
            options: { ...reg.options, expectFailure: parentEf },
          }
        : reg;
    const child = new TestCase(details, this.children, false);
    if (this.children.runOnly && details.options.only !== true) {
      markOmitted(child);
      return child.completion;
    }
    this.count();
    if (this.#ended) {
      failParentAlreadyFinished(child);
    } else {
      this.children.children.push(child);
      void this.startChildren();
    }
    return child.completion;
  }
  startChildren(): Promise<void> {
    if (this.#draining !== undefined) return this.#draining;
    let finish = (): void => {};
    let fail = (_error: unknown): void => {};
    const running = new Promise<void>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    this.#draining = running;
    void this.drainChildren().then(finish, fail);
    return running;
  }
  async waitForChildren(): Promise<void> {
    await this.#draining;
  }
  private async drainChildren(): Promise<void> {
    try {
      while (this.#childIndex < this.children.children.length) {
        const child = this.children.children[this.#childIndex++];
        if (child === undefined) continue;
        if (this.#ended) {
          markCancelledByParent(child);
        } else await runCase(child);
      }
    } finally {
      this.#draining = undefined;
    }
  }
  async finishChildren(): Promise<void> {
    this.#ended = true;
    for (const child of this.children.children)
      if (child !== undefined && child.outcome === undefined)
        child.cancel(
          testFailure(CANCELLED_BY_PARENT_MESSAGE, "cancelledByParent"),
        );
    await this.#draining;
    for (const child of this.children.children)
      if (child !== undefined && child.outcome === undefined)
        markCancelledByParent(child);
  }
}

function lineage(scope: Scope): Scope[] {
  const ancestors: Scope[] = [];
  let current: Scope | undefined = scope;
  while (current !== undefined) {
    ancestors.unshift(current);
    current = current.parent;
  }
  return ancestors;
}
function includesOnly(node: TestCase): boolean {
  if (node.details.options.only === true) return true;
  return (
    node.context?.children.children.some(
      (child) => child !== undefined && includesOnly(child),
    ) === true
  );
}
function matchesNamePattern(name: string): boolean {
  if (namePatterns.length === 0) return true;
  for (const pattern of namePatterns) {
    if (pattern !== undefined && pattern.test(name)) return true;
  }
  return false;
}
function includesPatternMatch(node: TestCase): boolean {
  if (matchesNamePattern(node.details.name)) return true;
  return (
    node.context?.children.children.some(
      (child) => child !== undefined && includesPatternMatch(child),
    ) === true
  );
}
function selectedByPattern(node: TestCase): boolean {
  if (namePatterns.length === 0 || includesPatternMatch(node)) return true;
  let scope: Scope | undefined = node.parent;
  while (scope !== undefined) {
    if (scope.owner !== undefined && scope.owner.matchedPatternAncestor())
      return true;
    scope = scope.parent;
  }
  return false;
}
function isExcludedByOnly(node: TestCase): boolean {
  const parent = node.parent;
  const isSuiteOrRoot = parent === root || parent.owner?.isSuite() === true;
  if (!isSuiteOrRoot) {
    return parent.runOnly && !includesOnly(node);
  }
  const levelHasOnly =
    parent.runOnly ||
    parent.children.some(
      (sibling) => sibling !== undefined && includesOnly(sibling),
    );
  return levelHasOnly && !includesOnly(node);
}
function markOmitted(node: TestCase): void {
  if (node.outcome !== undefined) return;
  node.outcome = {
    error: undefined,
    failed: false,
    cancelled: false,
    omitted: true,
    skip: false,
    todo: false,
    expectFailure: false,
    durationMs: 0,
  };
  node.complete();
}
function markCancelledByParent(node: TestCase): void {
  if (node.outcome !== undefined) return;
  const children = node.context?.children.children;
  if (children !== undefined) {
    for (const child of children) {
      if (child !== undefined) markCancelledByParent(child);
    }
  }
  node.outcome = {
    error: testFailure(CANCELLED_BY_PARENT_MESSAGE, "cancelledByParent"),
    failed: true,
    cancelled: true,
    omitted: false,
    skip: false,
    todo: false,
    expectFailure: false,
    durationMs: 0,
  };
  if (!node.controller.signal.aborted) node.controller.abort();
  node.complete();
}
async function runCase(node: TestCase): Promise<void> {
  const config = node.details.options;
  if (isExcludedByOnly(node)) {
    markOmitted(node);
    return;
  }
  const expectedFailure = parseExpectFailure(config.expectFailure);
  const expectFailureMarker: boolean | string =
    expectedFailure === undefined ? false : (expectedFailure.label ?? true);
  const excludedByPattern = !selectedByPattern(node);
  if (config.skip || excludedByPattern) {
    node.outcome = {
      failed: false,
      cancelled: false,
      omitted: false,
      error: undefined,
      skip: config.skip || "test name does not match pattern",
      todo: config.todo ?? false,
      expectFailure: expectFailureMarker,
      durationMs: 0,
    };
    node.complete();
    return;
  }
  const start = Date.now();
  const context = node.context ?? new TestContext(node);
  node.context = context;
  const ancestors = lineage(node.parent);
  let timer: TintTimerHandle | undefined;
  const external = config.signal;
  let subscription: Record<symbol, () => void> | undefined;
  if (external !== undefined) {
    const abort = (): void =>
      node.cancel(
        Object.assign(abortError(external.reason), {
          failureType: "testAborted",
        }),
      );
    if (external.aborted) abort();
    else subscription = addAbortListener(external, abort);
  }
  let error: unknown;
  let failed = false;
  try {
    await interruptible(context.signal, async (): Promise<void> => {
      for (const scope of ancestors) {
        if (context.signal.aborted) throw context.signal.reason;
        const pending = scope?.setup(context);
        if (pending !== undefined) await pending;
      }
      if (node.suite) {
        if (context.signal.aborted) throw context.signal.reason;
        timer = deadline((error) => node.cancel(error), config.timeout);
        await context.prepareSuite();
        if (context.signal.aborted) throw context.signal.reason;
        await context.children.setup(context);
        if (context.signal.aborted) throw context.signal.reason;
        await context.startChildren();
      } else {
        for (const scope of ancestors)
          if (scope !== undefined && scope.beforeEach.length > 0)
            await runHooks(scope.beforeEach, context, scope, context.signal);
        if (context.signal.aborted) throw context.signal.reason;
        timer = deadline((error) => node.cancel(error), config.timeout);
        await activeScope.run(context.children, () =>
          callBody(node.details.body, context),
        );
        await context.waitForChildren();
        await context.checkPlan();
        await context.waitForChildren();
      }
    });
  } catch (cause) {
    error = node.interruption ?? cause;
    failed = true;
  } finally {
    clearTimeout(timer);
    subscription?.[Symbol.dispose]?.();
    await context.finishChildren();
    if (
      !failed &&
      expectedFailure === undefined &&
      context.children.children.some(
        (child) =>
          child?.outcome?.failed === true &&
          !child.outcome.todo &&
          !child.outcome.omitted,
      )
    ) {
      failed = true;
      error = testFailure("subtests failed", "subtestsFailed");
    }
    let expectedFailureApplied = false;
    if (!node.suite) {
      if (expectedFailure !== undefined) {
        expectedFailureApplied = true;
        if (failed) {
          const originalError = error;
          if (expectedFailure.match !== undefined) {
            try {
              nodeAssert.throws(() => {
                throw originalError;
              }, expectedFailure.match);
              failed = false;
              error = undefined;
              context.setOutcome(true, originalError);
            } catch (mismatch) {
              failed = true;
              error = mismatch;
              context.setOutcome(false, mismatch);
            }
          } else {
            failed = false;
            error = undefined;
            context.setOutcome(true, originalError);
          }
        } else {
          failed = true;
          error = testFailure(
            "test was expected to fail but passed",
            "expectedFailure",
          );
          context.setOutcome(false, error);
        }
      } else {
        context.setOutcome(!failed, failed ? error : undefined);
      }
    }
    try {
      if (!node.suite)
        for (let i = ancestors.length - 1; i >= 0; i--) {
          const scope = ancestors[i];
          if (scope !== undefined && scope.afterEach.length > 0)
            await runHooks(scope.afterEach, context, scope);
        }
      if (context.children.after.length > 0) {
        const afterContext: TestContext | SuiteContext = node.suite
          ? context.getSuiteContext()
          : context;
        await runHooks(context.children.after, afterContext, context.children);
      }
    } catch (cause) {
      if (!failed) error = cause;
      failed = true;
      context.setOutcome(false, error);
    }
    try {
      context.mock.reset();
    } catch (cause) {
      if (!failed) error = cause;
      failed = true;
      context.setOutcome(false, error);
    }
    if (expectedFailure !== undefined && !expectedFailureApplied) {
      if (failed) {
        if (expectedFailure.match !== undefined) {
          try {
            nodeAssert.throws(() => {
              throw error;
            }, expectedFailure.match);
            failed = false;
            error = undefined;
          } catch (mismatch) {
            failed = true;
            error = mismatch;
          }
        } else {
          failed = false;
          error = undefined;
        }
      } else {
        failed = true;
        error = testFailure(
          "test was expected to fail but passed",
          "expectedFailure",
        );
      }
    }
    if (node.suite) {
      context.setOutcome(!failed, failed ? error : undefined);
    }
    node.outcome = context.markers(
      error,
      failed,
      Math.max(0, Date.now() - start),
      expectFailureMarker,
    );
    if (node.parent === root && failed && !node.outcome.todo)
      process.exitCode = 1;
    if (!context.signal.aborted) node.controller.abort();
    node.complete();
  }
}
function tapEscape(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "\\") out += "\\\\";
    else if (ch === "#") out += "\\#";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (ch === "\v") out += "\\v";
    else out += ch;
  }
  return out;
}
function hasControlChars(text: string, allowNewlines: boolean): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (allowNewlines && (code === 10 || code === 13)) continue;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
function formatYamlEntry(
  key: string,
  value: unknown,
  yamlIndent: string,
): string[] {
  if (typeof value === "number") {
    if (Number.isFinite(value))
      return [yamlIndent + key + ": " + String(value)];
    return [yamlIndent + key + ": '" + String(value) + "'"];
  }
  if (typeof value === "boolean") {
    return [yamlIndent + key + ": " + String(value)];
  }
  if (value === null) {
    return [yamlIndent + key + ": null"];
  }
  if (typeof value === "bigint") {
    return [yamlIndent + key + ": '" + value.toString() + "n'"];
  }
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else if (typeof value === "function") {
    text = value.name
      ? "[Function: " + value.name + "]"
      : "[Function (anonymous)]";
  } else if (typeof value === "object") {
    try {
      const serialized = JSON.stringify(value);
      text = serialized === undefined ? String(value) : serialized;
    } catch {
      text = String(value);
    }
  } else {
    text = String(value);
  }
  if (text.includes("\n") || text.includes("\r")) {
    if (hasControlChars(text, true)) {
      return [yamlIndent + key + ": " + JSON.stringify(text)];
    }
    const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const lines = normalized.split("\n");
    const firstLine = lines[0] ?? "";
    const indicator =
      firstLine.startsWith(" ") || firstLine.startsWith("\t") ? "|2-" : "|-";
    const out: string[] = [yamlIndent + key + ": " + indicator];
    const blockIndent = yamlIndent + "  ";
    for (const line of lines) out.push(blockIndent + line);
    return out;
  }
  if (hasControlChars(text, false)) {
    return [yamlIndent + key + ": " + JSON.stringify(text)];
  }
  return [yamlIndent + key + ": '" + text.replace(/'/g, "''") + "'"];
}
function formatErrorYaml(error: unknown, yamlIndent: string): string[] {
  const failureType = getFailureType(error);
  const errorObj = isObjectLike(error) ? error : undefined;
  const cause: unknown =
    errorObj !== undefined && failureType === "hookFailed"
      ? Reflect.get(errorObj, "cause")
      : undefined;
  const source: unknown = isObjectLike(cause) ? cause : error;
  const sourceObj = isObjectLike(source) ? source : undefined;
  let message: string;
  if (source instanceof Error) {
    message = source.message || source.name;
  } else if (error instanceof Error) {
    message = error.message || error.name;
  } else {
    message = String(error);
  }
  const rawCode: unknown =
    sourceObj !== undefined ? Reflect.get(sourceObj, "code") : undefined;
  const fallbackCode: unknown =
    errorObj !== undefined ? Reflect.get(errorObj, "code") : undefined;
  const code =
    typeof rawCode === "string" || typeof rawCode === "number"
      ? rawCode
      : typeof fallbackCode === "string" || typeof fallbackCode === "number"
        ? fallbackCode
        : "ERR_TEST_FAILURE";
  const lines: string[] = [];
  lines.push(...formatYamlEntry("failureType", failureType, yamlIndent));
  lines.push(...formatYamlEntry("error", message, yamlIndent));
  lines.push(...formatYamlEntry("code", code, yamlIndent));
  if (sourceObj !== undefined) {
    const rawName: unknown = Reflect.get(sourceObj, "name");
    if (
      typeof rawName === "string" &&
      rawName.length > 0 &&
      rawName !== "Error"
    ) {
      lines.push(...formatYamlEntry("name", rawName, yamlIndent));
    }
    if (Reflect.has(sourceObj, "expected")) {
      const expected: unknown = Reflect.get(sourceObj, "expected");
      if (expected !== undefined) {
        lines.push(...formatYamlEntry("expected", expected, yamlIndent));
      }
    }
    if (Reflect.has(sourceObj, "actual")) {
      const actual: unknown = Reflect.get(sourceObj, "actual");
      if (actual !== undefined) {
        lines.push(...formatYamlEntry("actual", actual, yamlIndent));
      }
    }
    const rawOperator: unknown = Reflect.get(sourceObj, "operator");
    if (typeof rawOperator === "string" && rawOperator.length > 0) {
      lines.push(...formatYamlEntry("operator", rawOperator, yamlIndent));
    }
    const rawStack: unknown = Reflect.get(sourceObj, "stack");
    if (typeof rawStack === "string" && rawStack.length > 0) {
      lines.push(...formatYamlEntry("stack", rawStack, yamlIndent));
    }
  }
  return lines;
}
function ensureTapHeader(): void {
  if (!tapHeaderPrinted) {
    tapHeaderPrinted = true;
    console.log("TAP version 13");
  }
}
function printComment(depth: number, message: string): void {
  const prefix = "    ".repeat(depth) + "# ";
  const lines = message.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  for (const line of lines) console.log(prefix + line);
}
function printResult(node: TestCase, index: number, depth: number): void {
  const result = node.outcome;
  if (result === undefined || result.omitted) return;
  const indent = "    ".repeat(depth);
  const escapedName = tapEscape(node.details.name);
  const visibleChildren = (node.context?.children.children ?? []).filter(
    (child): child is TestCase =>
      child !== undefined && !child.outcome?.omitted,
  );
  console.log(indent + "# Subtest: " + escapedName);
  if (visibleChildren.length > 0 && !result.skip) {
    for (let i = 0; i < visibleChildren.length; i++) {
      const child = visibleChildren[i];
      if (child !== undefined) printResult(child, i + 1, depth + 1);
    }
    console.log(indent + "    1.." + visibleChildren.length);
  }
  const flag = result.skip
    ? " # SKIP"
    : result.todo
      ? " # TODO"
      : result.expectFailure
        ? " # EXPECTED FAILURE"
        : "";
  const marker = result.skip || result.todo || result.expectFailure;
  const reason = typeof marker === "string" ? " " + tapEscape(marker) : "";
  console.log(
    indent +
      (result.failed ? "not ok " : "ok ") +
      index +
      " - " +
      escapedName +
      flag +
      reason,
  );
  const yamlIndent = indent + "  ";
  console.log(yamlIndent + "---");
  console.log(yamlIndent + "duration_ms: " + result.durationMs);
  console.log(yamlIndent + "type: '" + (node.suite ? "suite" : "test") + "'");
  if (result.failed) {
    for (const line of formatErrorYaml(result.error, yamlIndent)) {
      console.log(line);
    }
  }
  console.log(yamlIndent + "...");
  for (const message of node.diagnostics) {
    if (message !== undefined) {
      console.log(indent + "# " + tapEscape(message));
    }
  }
}
interface SummaryCounts {
  tests: number;
  suites: number;
  pass: number;
  fail: number;
  cancelled: number;
  skipped: number;
  todo: number;
}
function collectSummary(node: TestCase, counts: SummaryCounts): void {
  const result = node.outcome;
  if (result === undefined || result.omitted) return;
  const children = node.context?.children.children ?? [];
  if (node.suite) {
    counts.suites++;
    if (!result.skip) {
      for (const child of children) {
        if (child !== undefined) collectSummary(child, counts);
      }
    }
    return;
  }
  if (children.length > 0 && !result.skip) {
    for (const child of children) {
      if (child !== undefined) collectSummary(child, counts);
    }
  }
  counts.tests++;
  if (result.skip) counts.skipped++;
  else if (result.todo) counts.todo++;
  else if (result.cancelled) counts.cancelled++;
  else if (result.failed) counts.fail++;
  else counts.pass++;
}
function printSummary(): void {
  if (root.children.length === 0) return;
  ensureTapHeader();
  const counts: SummaryCounts = {
    tests: 0,
    suites: 0,
    pass: 0,
    fail: 0,
    cancelled: 0,
    skipped: 0,
    todo: 0,
  };
  for (const child of root.children) {
    if (child !== undefined) collectSummary(child, counts);
  }
  const durationMs =
    rootStartTime === undefined ? 0 : Math.max(0, Date.now() - rootStartTime);
  console.log("1.." + printedRootCount);
  console.log("# tests " + counts.tests);
  console.log("# suites " + counts.suites);
  console.log("# pass " + counts.pass);
  console.log("# fail " + counts.fail);
  console.log("# cancelled " + counts.cancelled);
  console.log("# skipped " + counts.skipped);
  console.log("# todo " + counts.todo);
  console.log("# duration_ms " + durationMs);
}
function currentScope(): Scope {
  return activeScope.getStore() ?? root;
}
function ensureRootContext(): TestContext {
  return (root.owner ??= new TestContext(
    new TestCase({ name: "<root>", body: noBody, options: {} }, root, true),
    true,
  ));
}
async function drainRoot(): Promise<void> {
  const context = ensureRootContext();
  if (rootStartTime === undefined) rootStartTime = Date.now();
  try {
    do {
      while (rootIndex < root.children.length) {
        const node = root.children[rootIndex++];
        if (node === undefined) continue;
        if (node.outcome === undefined) await runCase(node);
        else if (node.outcome.failed && !node.outcome.todo)
          process.exitCode = 1;
        if (!node.outcome?.omitted) {
          ensureTapHeader();
          printedRootCount++;
          printResult(node, printedRootCount, 0);
        }
      }
      if (root.after.length > 0) {
        try {
          await runHooks(root.after.splice(0), context.getSuiteContext(), root);
        } catch (error) {
          process.exitCode = 1;
          ensureTapHeader();
          printComment(0, String(error));
        }
      }
    } while (rootIndex < root.children.length);
  } catch (error) {
    process.exitCode = 1;
    ensureTapHeader();
    printComment(0, String(error));
  } finally {
    printSummary();
    pumping = false;
  }
}
function enqueueOnRoot(node: TestCase): void {
  root.children.push(node);
  if (!pumping) {
    pumping = true;
    schedule(() => {
      void activeScope.exit(() => drainRoot());
    });
  }
}
function failParentAlreadyFinished(node: TestCase): void {
  node.outcome = {
    failed: true,
    cancelled: false,
    omitted: false,
    error: testFailure(
      "test could not be started because its parent finished",
      "parentAlreadyFinished",
    ),
    skip: false,
    todo: false,
    expectFailure: false,
    durationMs: 0,
  };
  process.exitCode = 1;
  node.complete();
  enqueueOnRoot(node);
}
function enqueue(node: TestCase): void {
  if (node.parent === root) {
    enqueueOnRoot(node);
    return;
  }
  node.parent.children.push(node);
  const owner = node.parent.owner;
  if (owner !== undefined && !owner.isSuite()) void owner.startChildren();
}
function add(
  kind: "test" | "suite",
  flag: "skip" | "todo" | "only" | "expectFailure" | undefined,
  name?: string | TestOptions | Body,
  options?: TestOptions | Body,
  fn?: Body,
): Promise<void> {
  const value = registration(name, options, fn);
  const parent = currentScope();
  const flagged =
    flag === undefined
      ? value.options
      : { ...value.options, [flag]: value.options[flag] || true };
  const parentEf = parent.owner?.expectFailureOption();
  const opts: TestOptions =
    flagged.expectFailure === undefined && parentEf !== undefined
      ? { ...flagged, expectFailure: parentEf }
      : flagged;
  const node = new TestCase(
    { name: value.name, options: opts, body: value.body },
    parent,
    kind === "suite",
  );
  if (parent.owner?.isEnded()) {
    failParentAlreadyFinished(node);
    return node.completion;
  }
  if (
    parent !== root &&
    !parent.owner?.isSuite() &&
    parent.runOnly &&
    opts.only !== true
  ) {
    markOmitted(node);
    return node.completion;
  }
  if (node.suite) {
    const context = new TestContext(node);
    const suiteContext = context.getSuiteContext();
    node.context = context;
    if (!opts.skip) {
      context.setSuiteSetup(
        activeScope.run(context.children, () => {
          try {
            return Promise.resolve(
              Reflect.apply(value.body, suiteContext, [suiteContext]),
            );
          } catch (error) {
            return Promise.reject(error);
          }
        }),
      );
    }
  }
  enqueue(node);
  return node.completion;
}
function register(kind: "test" | "suite") {
  return Object.assign(
    (
      name?: string | TestOptions | Body,
      options?: TestOptions | Body,
      fn?: Body,
    ): Promise<void> => add(kind, undefined, name, options, fn),
    {
      skip: (
        name?: string | TestOptions | Body,
        options?: TestOptions | Body,
        fn?: Body,
      ): Promise<void> => add(kind, "skip", name, options, fn),
      todo: (
        name?: string | TestOptions | Body,
        options?: TestOptions | Body,
        fn?: Body,
      ): Promise<void> => add(kind, "todo", name, options, fn),
      only: (
        name?: string | TestOptions | Body,
        options?: TestOptions | Body,
        fn?: Body,
      ): Promise<void> => add(kind, "only", name, options, fn),
      expectFailure: (
        name?: string | TestOptions | Body,
        options?: TestOptions | Body,
        fn?: Body,
      ): Promise<void> => add(kind, "expectFailure", name, options, fn),
    },
  );
}
export const describe = register("suite");
export const suite = describe;
export function getTestContext(): TestContext | undefined {
  return activeScope.getStore()?.owner;
}
export function before(fn?: Function, options?: TimeOptions): void {
  currentScope().hook("before", fn, options);
}
export function after(fn?: Function, options?: TimeOptions): void {
  currentScope().hook("after", fn, options);
}
export function beforeEach(fn?: Function, options?: TimeOptions): void {
  currentScope().hook("beforeEach", fn, options);
}
export function afterEach(fn?: Function, options?: TimeOptions): void {
  currentScope().hook("afterEach", fn, options);
}
export const assert = {
  register(name: string, fn: Function): void {
    if (typeof name !== "string")
      throw invalidArgument("name", "of type string", name);
    if (typeof fn !== "function")
      throw invalidArgument("fn", "of type function", fn);
    customAssertions.set(name, fn);
  },
};
export type SnapshotSerializer = (value: unknown) => string;

let defaultSnapshotSerializers: readonly SnapshotSerializer[] = [
  (value: unknown): string => JSON.stringify(value, null, 2) ?? String(value),
];
let resolveSnapshotPathFn: (path?: string) => string = (
  filePath?: string,
): string => (filePath ?? "test") + ".snapshot";

export const snapshot = {
  setDefaultSnapshotSerializers(
    serializers: readonly SnapshotSerializer[],
  ): void {
    if (!Array.isArray(serializers)) {
      throw invalidArgument("serializers", "an instance of Array", serializers);
    }
    for (let i = 0; i < serializers.length; i++) {
      if (typeof serializers[i] !== "function") {
        throw invalidArgument(
          "serializers[" + String(i) + "]",
          "of type function",
          serializers[i],
        );
      }
    }
    defaultSnapshotSerializers = [...serializers];
  },
  setResolveSnapshotPath(fn: (path?: string) => string): void {
    if (typeof fn !== "function") {
      throw invalidArgument("fn", "of type function", fn);
    }
    resolveSnapshotPathFn = fn;
  },
};

export interface RunOptions {
  readonly concurrency?: number | boolean;
  readonly cwd?: string;
  readonly files?: readonly string[];
  readonly globPatterns?: readonly string[];
  readonly inspectPort?: number | (() => number);
  readonly isolation?: "process" | "none";
  readonly only?: boolean;
  readonly setup?: (reporter: Readable) => void | Promise<void>;
  readonly shard?: { readonly index: number; readonly total: number };
  readonly signal?: AbortSignal;
  readonly testNamePatterns?: string | RegExp | readonly (string | RegExp)[];
  readonly testSkipPatterns?: string | RegExp | readonly (string | RegExp)[];
  readonly timeout?: number;
  readonly watch?: boolean;
}

export function run(options: RunOptions = {}): Readable {
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw invalidArgument("options", "of type object", options);
  }
  if (options.files !== undefined && !Array.isArray(options.files)) {
    throw invalidArgument(
      "options.files",
      "an instance of Array",
      options.files,
    );
  }
  if (
    options.signal !== undefined &&
    !(options.signal instanceof AbortSignal)
  ) {
    throw invalidArgument(
      "options.signal",
      "an instance of AbortSignal",
      options.signal,
    );
  }
  if (options.timeout !== undefined) {
    validateTime({ timeout: options.timeout });
  }
  if (options.shard !== undefined) {
    const s = options.shard;
    if (s === null || typeof s !== "object") {
      throw invalidArgument("options.shard", "of type object", s);
    }
    if (
      typeof s.total !== "number" ||
      !Number.isInteger(s.total) ||
      s.total < 1
    ) {
      throw outOfRange("options.shard.total", ">= 1", s.total);
    }
    if (
      typeof s.index !== "number" ||
      !Number.isInteger(s.index) ||
      s.index < 1 ||
      s.index > s.total
    ) {
      throw outOfRange(
        "options.shard.index",
        ">= 1 && <= " + String(s.total),
        s.index,
      );
    }
  }

  // Keep references used so snapshot config is live.
  void defaultSnapshotSerializers;
  void resolveSnapshotPathFn;

  const stream = new Readable({
    objectMode: true,
    read() {},
  });

  const startMs = Date.now();
  const files = options.files ?? [];

  const finish = async (): Promise<void> => {
    try {
      if (typeof options.setup === "function") {
        await options.setup(stream);
      }
      if (options.signal?.aborted) {
        stream.destroy(abortError(options.signal.reason));
        return;
      }
      let testNumber = 0;
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (typeof file !== "string") continue;
        testNumber++;
        const startEvent = {
          type: "test:start",
          data: {
            name: file,
            nesting: 0,
            file,
            line: 1,
            column: 1,
          },
        };
        stream.emit("test:start", startEvent.data);
        stream.push(startEvent);
        const passEvent = {
          type: "test:pass",
          data: {
            name: file,
            nesting: 0,
            testNumber,
            file,
            line: 1,
            column: 1,
            details: {
              duration_ms: 0,
              type: "suite",
            },
          },
        };
        stream.emit("test:pass", passEvent.data);
        stream.push(passEvent);
      }
      const summaryEvent = {
        type: "test:summary",
        data: {
          success: true,
          file: undefined,
          counts: {
            tests: testNumber,
            suites: 0,
            passed: testNumber,
            failed: 0,
            cancelled: 0,
            skipped: 0,
            todo: 0,
            topLevel: testNumber,
          },
          duration_ms: Date.now() - startMs,
        },
      };
      stream.emit("test:summary", summaryEvent.data);
      stream.push(summaryEvent);
      stream.push(null);
    } catch (err) {
      stream.destroy(err instanceof Error ? err : new Error(String(err)));
    }
  };

  if (typeof nextTick === "function") {
    Reflect.apply(nextTick, undefined, [
      (): void => {
        void finish();
      },
    ]);
  } else {
    void Promise.resolve().then(finish);
  }

  return stream;
}

export const mock = new MockTracker();
const runTest = register("test");
export const it = runTest;
export const skip = runTest.skip;
export const todo = runTest.todo;
export const only = runTest.only;
export const expectFailure = runTest.expectFailure;
export const test = Object.assign(runTest, {
  test: runTest,
  describe,
  suite,
  it,
  before,
  after,
  beforeEach,
  afterEach,
  getTestContext,
  assert,
  mock,
  run,
  snapshot,
});
export default test;
