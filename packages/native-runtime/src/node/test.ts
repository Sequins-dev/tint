import assert from "./assert-strict.ts";
import process, { nextTick } from "./process.ts";
import { clearTimeout, setTimeout } from "./timers.ts";
import { addAbortListener } from "./events.ts";
import {
  abortError,
  codedError,
  invalidArgument,
  outOfRange,
} from "./coded-errors.ts";
import { MockFunctionContext, MockTracker } from "./test-mock.ts";
import { AsyncLocalStorage } from "./async-hooks.ts";

interface TimeOptions {
  readonly signal?: AbortSignal;
  readonly timeout?: number;
}
export interface TestOptions extends TimeOptions {
  readonly skip?: boolean | string;
  readonly todo?: boolean | string;
  readonly only?: boolean;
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
  readonly skip: boolean | string;
  readonly todo: boolean | string;
}
interface Registration {
  readonly name: string;
  readonly options: TestOptions;
  readonly body: Function;
}
interface PlanOptions {
  readonly wait?: boolean | number;
}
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
  return { name: title, options: config, body: fn };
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
function schedule(callback: () => void): void {
  if (typeof nextTick === "function") nextTick(callback);
  else void Promise.resolve().then(callback);
}
function callBody(fn: Function, context: TestContext): Promise<unknown> {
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
async function runHook(hook: Hook, context: TestContext): Promise<void> {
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
    this.#beforeRun ??= Promise.resolve()
      .then(() => runHooks(this.before, this.owner ?? context, this))
      .then(() => {
        this.#beforeFinished = true;
      });
    return this.#beforeRun;
  }
}
async function runHooks(
  hooks: readonly Hook[],
  context: TestContext,
  scope: Scope,
  signal?: AbortSignal,
): Promise<void> {
  for (const hook of hooks) {
    if (signal?.aborted) throw signal.reason;
    if (hook !== undefined)
      await activeScope.run(scope, () => runHook(hook, context));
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
let pumping = false;
const onlyMode = process.argv.includes("--test-only");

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

class TestContext {
  readonly name: string;
  readonly signal: AbortSignal;
  readonly mock = new MockTracker();
  readonly assert: Record<string, Function>;
  readonly children: Scope;
  readonly #node: TestCase;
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
  constructor(node: TestCase) {
    this.#node = node;
    this.name = node.details.name;
    this.signal = node.controller.signal;
    this.children = new Scope(node.parent, this);
    this.#todo = node.details.options.todo ?? false;
    this.assert = Object.create(null);
    for (const name of Object.keys(assert)) {
      if (
        name === undefined ||
        name === "strict" ||
        name === "Assert" ||
        name === "AssertionError"
      )
        continue;
      const fn: unknown = Reflect.get(assert, name);
      if (typeof fn !== "function") continue;
      this.addAssertion(name, fn);
    }
    this.addAssertion("called", (fn: unknown, message?: string): void => {
      assert.ok(getMockContext(fn).callCount() > 0, message);
    });
    this.addAssertion(
      "callCount",
      (fn: unknown, times: number, message?: string): void => {
        if (!Number.isSafeInteger(times) || times < 0)
          throw outOfRange("times", "a non-negative integer", times);
        assert.strictEqual(getMockContext(fn).callCount(), times, message);
      },
    );
    this.addAssertion(
      "nthCalledWith",
      (fn: unknown, n: number, ...args: unknown[]): void => {
        if (!Number.isSafeInteger(n) || n < 1)
          throw outOfRange("n", "a positive integer", n);
        assert.deepStrictEqual(
          getMockContext(fn).calls[n - 1]?.arguments,
          args,
        );
      },
    );
    this.addAssertion(
      "lastCalledWith",
      (fn: unknown, ...args: unknown[]): void => {
        const calls = getMockContext(fn).calls;
        assert.deepStrictEqual(calls[calls.length - 1]?.arguments, args);
      },
    );
  }
  private addAssertion(name: string, fn: Function): void {
    this.assert[name] = (...args: unknown[]): unknown => {
      this.count();
      return Reflect.apply(fn, assert, args);
    };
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
  selectedAncestor(): boolean {
    return this.#node.details.options.only === true;
  }
  matchedPatternAncestor(): boolean {
    return matchesNamePattern(this.#node.details.name);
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
  markers(error: unknown, failed: boolean): Outcome {
    return { error, failed, skip: this.#skip, todo: this.#todo };
  }
  count(): void {
    this.#actual++;
    if (this.#expected !== undefined && this.#actual >= this.#expected)
      this.#wake?.();
  }
  plan(count: number, options: PlanOptions = {}): void {
    if (this.#expected !== undefined)
      throw testFailure("cannot set plan more than once", "testCodeFailure");
    if (typeof count !== "number")
      throw invalidArgument("count", "of type number", count);
    if (!Number.isInteger(count) || count < 0 || count > 0xffffffff)
      throw outOfRange("count", "an unsigned 32-bit integer", count);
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
        "expected " + expected + " assertions, but ran " + this.#actual,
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
    const child = new TestCase(
      registration(name, options, fn),
      this.children,
      false,
    );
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
          child.outcome = {
            failed: true,
            error: testFailure(
              "test did not finish before its parent",
              "cancelledByParent",
            ),
            skip: false,
            todo: false,
          };
          child.complete();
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
          testFailure(
            "test did not finish before its parent",
            "cancelledByParent",
          ),
        );
    await this.#draining;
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
function selected(node: TestCase): boolean {
  if (!onlyMode || includesOnly(node)) return true;
  let scope: Scope | undefined = node.parent;
  while (scope !== undefined) {
    if (scope.owner !== undefined && scope.owner.selectedAncestor())
      return true;
    scope = scope.parent;
  }
  return false;
}
async function runCase(node: TestCase): Promise<void> {
  const config = node.details.options;
  const excludedByOnly = !selected(node);
  const excludedByPattern = !selectedByPattern(node);
  if (config.skip || excludedByOnly || excludedByPattern) {
    node.outcome = {
      failed: false,
      error: undefined,
      skip:
        config.skip ||
        (excludedByOnly
          ? "only option not set"
          : "test name does not match pattern"),
      todo: config.todo ?? false,
    };
    node.complete();
    return;
  }
  const context = node.context ?? new TestContext(node);
  node.context = context;
  const ancestors = lineage(node.parent);
  let timer: TintTimerHandle | undefined;
  const external = config.signal;
  let subscription: Record<symbol, () => void> | undefined;
  if (external !== undefined) {
    const abort = (): void => node.cancel(abortError(external.reason));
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
    try {
      if (!node.suite)
        for (let i = ancestors.length - 1; i >= 0; i--) {
          const scope = ancestors[i];
          if (scope !== undefined && scope.afterEach.length > 0)
            await runHooks(scope.afterEach, context, scope);
        }
      if (context.children.after.length > 0)
        await runHooks(context.children.after, context, context.children);
    } catch (cause) {
      if (!failed) error = cause;
      failed = true;
    }
    try {
      context.mock.reset();
    } catch (cause) {
      if (!failed) error = cause;
      failed = true;
    }
    if (
      !failed &&
      context.children.children.some(
        (child) => child?.outcome?.failed === true && !child.outcome.todo,
      )
    ) {
      failed = true;
      error = testFailure("subtests failed", "subtestsFailed");
    }
    node.outcome = context.markers(error, failed);
    if (node.parent === root && failed && !node.outcome.todo)
      process.exitCode = 1;
    if (!context.signal.aborted) node.controller.abort();
    node.complete();
  }
}
function printResult(node: TestCase, index: number, depth: number): void {
  const result = node.outcome;
  if (result === undefined) return;
  const indent = "    ".repeat(depth);
  const children = node.context?.children.children ?? [];
  if (children.length > 0 && !result.skip) {
    console.log(indent + "# Subtest: " + node.details.name);
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child !== undefined) printResult(child, i + 1, depth + 1);
    }
    console.log(indent + "    1.." + children.length);
  }
  const flag = result.skip ? " # SKIP" : result.todo ? " # TODO" : "";
  const marker = result.skip || result.todo;
  const reason = typeof marker === "string" ? " " + marker : "";
  console.log(
    indent +
      (result.failed ? "not ok " : "ok ") +
      index +
      " - " +
      node.details.name +
      flag +
      reason,
  );
  for (const message of node.diagnostics)
    if (message !== undefined)
      console.log(
        indent + "# " + message.split("\n").join("\n" + indent + "# "),
      );
  if (result.failed) console.log(indent + "# " + String(result.error));
}
interface SummaryCounts {
  tests: number;
  suites: number;
  pass: number;
  fail: number;
  skipped: number;
  todo: number;
}
function collectSummary(node: TestCase, counts: SummaryCounts): void {
  const result = node.outcome;
  if (result === undefined) return;
  const children = node.context?.children.children ?? [];
  if (node.suite) {
    counts.suites++;
    for (const child of children) {
      if (child !== undefined) collectSummary(child, counts);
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
  else if (result.failed) counts.fail++;
  else counts.pass++;
}
function printSummary(): void {
  if (root.children.length === 0) return;
  const counts: SummaryCounts = {
    tests: 0,
    suites: 0,
    pass: 0,
    fail: 0,
    skipped: 0,
    todo: 0,
  };
  for (const child of root.children) {
    if (child !== undefined) collectSummary(child, counts);
  }
  console.log("1.." + root.children.length);
  console.log("# tests " + counts.tests);
  console.log("# suites " + counts.suites);
  console.log("# pass " + counts.pass);
  console.log("# fail " + counts.fail);
  console.log("# cancelled 0");
  console.log("# skipped " + counts.skipped);
  console.log("# todo " + counts.todo);
}
function currentScope(): Scope {
  return activeScope.getStore() ?? root;
}
function ensureRootContext(): TestContext {
  return (root.owner ??= new TestContext(
    new TestCase({ name: "<root>", body: noBody, options: {} }, root, true),
  ));
}
async function drainRoot(): Promise<void> {
  const context = ensureRootContext();
  try {
    do {
      while (rootIndex < root.children.length) {
        const node = root.children[rootIndex++];
        if (node === undefined) continue;
        if (node.outcome === undefined) await runCase(node);
        else if (node.outcome.failed && !node.outcome.todo)
          process.exitCode = 1;
        printResult(node, rootIndex, 0);
      }
      if (root.after.length > 0)
        await runHooks(root.after.splice(0), context, root);
    } while (rootIndex < root.children.length);
    printSummary();
  } catch (error) {
    process.exitCode = 1;
    console.log("# " + String(error));
  } finally {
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
    error: testFailure(
      "test could not be started because its parent finished",
      "parentAlreadyFinished",
    ),
    skip: false,
    todo: false,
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
  flag: "skip" | "todo" | "only" | undefined,
  name?: string | TestOptions | Body,
  options?: TestOptions | Body,
  fn?: Body,
): Promise<void> {
  const value = registration(name, options, fn);
  const opts =
    flag === undefined
      ? value.options
      : { ...value.options, [flag]: value.options[flag] || true };
  const parent = currentScope();
  const node = new TestCase(
    { name: value.name, options: opts, body: value.body },
    parent,
    kind === "suite",
  );
  if (parent.owner?.isEnded()) {
    failParentAlreadyFinished(node);
    return node.completion;
  }
  if (node.suite) {
    const context = new TestContext(node);
    node.context = context;
    if (!opts.skip) {
      context.setSuiteSetup(
        activeScope.run(context.children, () => {
          try {
            return Promise.resolve(
              Reflect.apply(value.body, context, [context]),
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
export const mock = new MockTracker();
const runTest = register("test");
export const it = runTest;
export const skip = runTest.skip;
export const todo = runTest.todo;
export const only = runTest.only;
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
  mock,
});
export default test;
