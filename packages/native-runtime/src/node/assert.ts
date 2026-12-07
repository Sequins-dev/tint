import { codedError, invalidArgument } from "./coded-errors.ts";
import { deepCompare, type ComparisonMode } from "./value-comparison.ts";

type Message = string | Error;
type Matcher = RegExp | Function | object | string;
type CheckFunction = () => unknown;

interface AssertionOptions {
  readonly message?: string | null | undefined;
  readonly actual?: unknown;
  readonly expected?: unknown;
  readonly operator?: string;
  readonly stackStartFn?: Function;
  readonly diff?: "simple" | "full";
}

const kMaxShortLength = 12;

const kReadableOperator: Record<string, string> = {
  deepStrictEqual: "Expected values to be strictly deep-equal:",
  strictEqual: "Expected values to be strictly equal:",
  strictEqualObject: 'Expected "actual" to be reference-equal to "expected":',
  deepEqual: "Expected values to be loosely deep-equal:",
  notDeepStrictEqual: 'Expected "actual" not to be strictly deep-equal to:',
  notStrictEqual: 'Expected "actual" to be strictly unequal to:',
  notStrictEqualObject:
    'Expected "actual" not to be reference-equal to "expected":',
  notDeepEqual: 'Expected "actual" not to be loosely deep-equal to:',
  notIdentical: "Values have same structure but are not reference-equal:",
  notDeepEqualUnequal: "Expected values not to be loosely deep-equal:",
  partialDeepStrictEqual:
    "Expected values to be partially and strictly deep-equal:",
};

class Comparison {
  constructor(obj: Record<string, unknown>) {
    for (const key of Object.keys(obj)) {
      if (key === undefined) continue;
      Object.defineProperty(this, key, {
        value: obj[key],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
}

function quoteString(input: string): string {
  const mark = !input.includes("'")
    ? "'"
    : !input.includes('"')
      ? '"'
      : !input.includes("`") && !input.includes("${")
        ? "`"
        : "'";
  let text = "";
  for (let i = 0; i < input.length; i++) {
    const char = input.charAt(i);
    const code = input.charCodeAt(i);
    if (char === mark || char === "\\") text += "\\" + char;
    else if (char === "\n") text += "\\n";
    else if (char === "\r") text += "\\r";
    else if (char === "\t") text += "\\t";
    else if (code < 32 || code === 127)
      text += "\\x" + code.toString(16).padStart(2, "0");
    else if (code >= 55296 && code <= 57343) {
      const next = input.charCodeAt(i + 1);
      if (code <= 56319 && next >= 56320 && next <= 57343)
        text += char + input.charAt(++i);
      else text += "\\u" + code.toString(16).padStart(4, "0");
    } else text += char;
  }
  return mark + text + mark;
}

function formatKey(key: PropertyKey): string {
  if (typeof key === "symbol") return "[" + String(key) + "]";
  const name = String(key);
  return /^[A-Za-z_$][\w$]*$/u.test(name) ? name : quoteString(name);
}

interface InspectState {
  readonly stack: object[];
  readonly cycles: Map<object, number>;
  readonly compact: boolean;
}

function formatObjectPrefix(value: object): string {
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto === null) return "[Object: null prototype] ";
  const ctor: unknown = Reflect.get(value, "constructor");
  if (
    typeof ctor === "function" &&
    ctor !== Object &&
    typeof ctor.name === "string" &&
    ctor.name.length > 0
  )
    return ctor.name + " ";
  return "";
}

function inspectNode(
  value: unknown,
  state: InspectState,
  depth: number,
  indent: number,
): string {
  if (typeof value === "string") return quoteString(value);
  if (typeof value === "number")
    return Object.is(value, -0) ? "-0" : String(value);
  if (typeof value === "bigint") return String(value) + "n";
  if (typeof value === "boolean") return String(value);
  if (typeof value === "symbol") return String(value);
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "function")
    return (
      "[Function" + (value.name ? ": " + value.name : " (anonymous)") + "]"
    );
  if (typeof value !== "object") return String(value);

  if (state.stack.includes(value)) {
    let id = state.cycles.get(value);
    if (id === undefined) {
      id = state.cycles.size + 1;
      state.cycles.set(value, id);
    }
    return "[Circular *" + String(id) + "]";
  }
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  if (value instanceof RegExp) return value.toString();
  if (value instanceof Error) {
    const label = value.name + (value.message ? ": " + value.message : "");
    return label;
  }
  if (depth < 0) {
    if (Array.isArray(value)) return "[Array]";
    if (value instanceof Map) return "[Map]";
    if (value instanceof Set) return "[Set]";
    return "[Object]";
  }

  state.stack.push(value);
  try {
    const entries: string[] = [];
    let open = "{";
    let close = "}";
    let skipArrayIndices = false;
    const childIndent = indent + 2;

    if (Array.isArray(value)) {
      open = "[";
      close = "]";
      skipArrayIndices = true;
      let holes = 0;
      for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) {
          holes++;
          continue;
        }
        if (holes > 0) {
          entries.push(
            "<" + holes + " empty item" + (holes === 1 ? "" : "s") + ">",
          );
          holes = 0;
        }
        entries.push(inspectNode(value[i], state, depth - 1, childIndent));
      }
      if (holes > 0)
        entries.push(
          "<" + holes + " empty item" + (holes === 1 ? "" : "s") + ">",
        );
    } else if (value instanceof Map) {
      open = "Map(" + String(value.size) + ") {";
      for (const [k, v] of value)
        entries.push(
          inspectNode(k, state, depth - 1, childIndent) +
            " => " +
            inspectNode(v, state, depth - 1, childIndent),
        );
    } else if (value instanceof Set) {
      open = "Set(" + String(value.size) + ") {";
      for (const item of value)
        entries.push(inspectNode(item, state, depth - 1, childIndent));
    } else {
      open = formatObjectPrefix(value) + "{";
    }

    const keys = Reflect.ownKeys(value);
    keys.sort((a: PropertyKey, b: PropertyKey) =>
      String(a) < String(b) ? -1 : String(a) === String(b) ? 0 : 1,
    );
    for (const key of keys) {
      if (
        skipArrayIndices &&
        typeof key === "string" &&
        /^(0|[1-9][0-9]*)$/u.test(key) &&
        Number(key) < 4294967295
      )
        continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !descriptor.enumerable) continue;
      const name = formatKey(key);
      let rendered: string;
      if ("value" in descriptor)
        rendered = inspectNode(descriptor.value, state, depth - 1, childIndent);
      else
        rendered =
          descriptor.get !== undefined
            ? descriptor.set !== undefined
              ? "[Getter/Setter]"
              : "[Getter]"
            : "[Setter]";
      entries.push(name + ": " + rendered);
    }

    const cycle = state.cycles.get(value);
    const prefix = cycle === undefined ? "" : "<ref *" + String(cycle) + "> ";
    if (entries.length === 0) return prefix + open + close;
    if (state.compact)
      return prefix + open + " " + entries.join(", ") + " " + close;

    const pad = " ".repeat(childIndent);
    const closePad = " ".repeat(indent);
    const lines: string[] = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i] ?? "";
      const suffix = i + 1 < entries.length ? "," : "";
      lines.push(pad + entry + suffix);
    }
    return prefix + open + "\n" + lines.join("\n") + "\n" + closePad + close;
  } finally {
    state.stack.pop();
  }
}

function inspectAssert(value: unknown, compact: boolean): string {
  return inspectNode(
    value,
    { stack: [], cycles: new Map<object, number>(), compact },
    1000,
    0,
  );
}

function displayShort(value: unknown): string {
  if (value instanceof Error)
    return value.name + (value.message ? ": " + value.message : "");
  return inspectAssert(value, true);
}

function describeReceived(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value === "string")
    return "type string (" + quoteString(value) + ")";
  if (typeof value === "number")
    return (
      "type number (" + (Object.is(value, -0) ? "-0" : String(value)) + ")"
    );
  if (typeof value === "boolean") return "type boolean (" + String(value) + ")";
  if (typeof value === "bigint") return "type bigint (" + String(value) + "n)";
  if (typeof value === "symbol") return "type symbol (" + String(value) + ")";
  if (typeof value === "function") return "function " + value.name;
  const ctor: unknown = Reflect.get(value, "constructor");
  if (
    typeof ctor === "function" &&
    typeof ctor.name === "string" &&
    ctor.name.length > 0
  )
    return "an instance of " + ctor.name;
  return "an instance of Object";
}

interface DiffOp {
  readonly kind: "equal" | "actual" | "expected";
  readonly line: string;
}

/** Myers O((N+M)D) line diff between actualLines and expectedLines. */
function myersDiffLines(
  actualLines: readonly string[],
  expectedLines: readonly string[],
): DiffOp[] {
  const n = actualLines.length;
  const m = expectedLines.length;
  const max = n + m;
  if (max === 0) return [];
  const offset = max;
  const v = new Int32Array(2 * max + 1);
  const trace: Int32Array[] = [];

  let foundD = max;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    let done = false;
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (
        k === -d ||
        (k !== d && (v[offset + k - 1] ?? 0) < (v[offset + k + 1] ?? 0))
      ) {
        x = v[offset + k + 1] ?? 0;
      } else {
        x = (v[offset + k - 1] ?? 0) + 1;
      }
      let y = x - k;
      while (x < n && y < m && actualLines[x] === expectedLines[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        done = true;
        break;
      }
    }
    if (done) break;
  }

  // Backtrack to construct edit operations.
  const reversed: DiffOp[] = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d--) {
    const prev = trace[d];
    if (prev === undefined) break;
    const k = x - y;
    let prevK: number;
    if (
      k === -d ||
      (k !== d && (prev[offset + k - 1] ?? 0) < (prev[offset + k + 1] ?? 0))
    ) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prev[offset + prevK] ?? 0;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      reversed.push({ kind: "equal", line: actualLines[x] ?? "" });
    }
    if (x === prevX) {
      y--;
      reversed.push({ kind: "expected", line: expectedLines[y] ?? "" });
    } else {
      x--;
      reversed.push({ kind: "actual", line: actualLines[x] ?? "" });
    }
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    reversed.push({ kind: "equal", line: actualLines[x] ?? "" });
  }
  while (x > 0) {
    x--;
    reversed.push({ kind: "actual", line: actualLines[x] ?? "" });
  }
  while (y > 0) {
    y--;
    reversed.push({ kind: "expected", line: expectedLines[y] ?? "" });
  }

  reversed.reverse();
  // Group contiguous non-equal runs so '+' (actual) lines precede '-' (expected) lines,
  // matching Node's AssertionError diff convention.
  const ordered: DiffOp[] = [];
  let i = 0;
  while (i < reversed.length) {
    const op = reversed[i];
    if (op === undefined) break;
    if (op.kind === "equal") {
      ordered.push(op);
      i++;
      continue;
    }
    const actualRun: DiffOp[] = [];
    const expectedRun: DiffOp[] = [];
    while (i < reversed.length) {
      const cur = reversed[i];
      if (cur === undefined || cur.kind === "equal") break;
      if (cur.kind === "actual") actualRun.push(cur);
      else expectedRun.push(cur);
      i++;
    }
    for (const item of actualRun) ordered.push(item);
    for (const item of expectedRun) ordered.push(item);
  }
  return ordered;
}

function isObjectOrFunction(value: unknown): boolean {
  return (
    (typeof value === "object" && value !== null) || typeof value === "function"
  );
}

function createErrDiff(
  actual: unknown,
  expected: unknown,
  operator: string,
  diffMode: "simple" | "full",
): string {
  const actualString = inspectAssert(actual, false);
  const expectedString = inspectAssert(expected, false);
  const actualLines = actualString.split("\n");
  const expectedLines = expectedString.split("\n");

  const bothObjects =
    isObjectOrFunction(actual) && isObjectOrFunction(expected);
  const headingKey =
    operator === "strictEqual" && bothObjects ? "strictEqualObject" : operator;
  const heading =
    kReadableOperator[headingKey] ?? kReadableOperator.deepStrictEqual ?? "";

  // Identical inspected representation (same structure, different references).
  if (actualString === expectedString) {
    if (operator === "strictEqual") {
      return (
        (kReadableOperator.notIdentical ?? "") + "\n\n" + actualString + "\n"
      );
    }
  }

  // Short single-line form for primitives (Node's kMaxShortLength check).
  if (
    actualLines.length === 1 &&
    expectedLines.length === 1 &&
    !isObjectOrFunction(actual) &&
    !isObjectOrFunction(expected) &&
    !(actual === 0 && expected === 0) &&
    (operator === "strictEqual" || operator === "deepStrictEqual")
  ) {
    const a0 = actualLines[0] ?? "";
    const e0 = expectedLines[0] ?? "";
    const shortEnough =
      typeof actual === "string" && typeof expected === "string"
        ? actual.length + expected.length <= kMaxShortLength
        : a0.length + e0.length <= kMaxShortLength;
    if (shortEnough) {
      return heading + "\n\n" + a0 + " !== " + e0 + "\n";
    }
  }

  // Single-line diff with optional caret indicator.
  if (actualLines.length === 1 && expectedLines.length === 1) {
    const a0 = actualLines[0] ?? "";
    const e0 = expectedLines[0] ?? "";
    let pos = 0;
    const minLen = Math.min(a0.length, e0.length);
    while (pos < minLen && a0.charCodeAt(pos) === e0.charCodeAt(pos)) pos++;
    let result =
      heading + "\n+ actual - expected\n\n+ " + a0 + "\n- " + e0 + "\n";
    if (pos >= 3) result += " ".repeat(pos + 2) + "^\n";
    return result;
  }

  // Multi-line Myers diff.
  const ops = myersDiffLines(actualLines, expectedLines);
  const maxLines = diffMode === "full" ? ops.length : 50;
  const out: string[] = [];
  let printed = 0;
  let truncated = false;

  if (diffMode === "full") {
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op === undefined) continue;
      const prefix =
        op.kind === "equal" ? "  " : op.kind === "actual" ? "+ " : "- ";
      out.push(prefix + op.line);
    }
  } else {
    // Simple diff: show context around changes, collapsing long unchanged spans.
    const changed = new Uint8Array(ops.length);
    for (let i = 0; i < ops.length; i++) {
      if (ops[i]?.kind !== "equal") changed[i] = 1;
    }
    const keep = new Uint8Array(ops.length);
    const context = 3;
    for (let i = 0; i < ops.length; i++) {
      if (changed[i] === 1) {
        const start = Math.max(0, i - context);
        const end = Math.min(ops.length - 1, i + context);
        for (let j = start; j <= end; j++) keep[j] = 1;
      }
    }
    // Always keep first and last lines if small enough, or show full if <= 14 lines.
    if (ops.length <= 14) {
      for (let i = 0; i < ops.length; i++) keep[i] = 1;
    }
    let skipping = false;
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op === undefined) continue;
      if (keep[i] === 0) {
        if (!skipping) {
          out.push("...");
          skipping = true;
        }
        continue;
      }
      skipping = false;
      if (printed >= maxLines) {
        truncated = true;
        break;
      }
      const prefix =
        op.kind === "equal" ? "  " : op.kind === "actual" ? "+ " : "- ";
      out.push(prefix + op.line);
      printed++;
    }
    if (truncated) out.push("...");
  }

  return heading + "\n+ actual - expected\n\n" + out.join("\n") + "\n";
}

function assertionMessage(
  operator: string | undefined,
  actual: unknown,
  expected: unknown,
  diffMode: "simple" | "full",
): string {
  if (operator === "fail") return "Failed";
  if (operator === "ok") return "The expression evaluated to a falsy value";
  if (
    operator === "strictEqual" ||
    operator === "deepStrictEqual" ||
    operator === "partialDeepStrictEqual"
  ) {
    return createErrDiff(actual, expected, operator, diffMode);
  }
  if (operator === "notStrictEqual") {
    const res = inspectAssert(actual, false);
    if (isObjectOrFunction(actual)) {
      return (
        (kReadableOperator.notStrictEqualObject ?? "") + "\n\n" + res + "\n"
      );
    }
    const base = kReadableOperator.notStrictEqual ?? "";
    if (res.length > 10 || res.includes("\n")) return base + "\n\n" + res;
    return base + " " + res;
  }
  if (operator === "notDeepStrictEqual") {
    const res = inspectAssert(actual, false);
    const base = kReadableOperator.notDeepStrictEqual ?? "";
    if (res.length > 10 || res.includes("\n"))
      return base + "\n\n" + res + "\n";
    return base + " " + res;
  }
  if (operator === "deepEqual") {
    const actualRes = inspectAssert(actual, false);
    const expectedRes = inspectAssert(expected, false);
    return (
      (kReadableOperator.deepEqual ?? "") +
      "\n\n" +
      actualRes +
      "\n\nshould loosely deep-equal\n\n" +
      expectedRes
    );
  }
  if (operator === "notDeepEqual") {
    const res = inspectAssert(actual, false);
    const base = kReadableOperator.notDeepEqual ?? "";
    if (res.length > 10 || res.includes("\n")) return base + "\n\n" + res;
    return base + " " + res;
  }
  return (
    displayShort(actual) + " " + String(operator) + " " + displayShort(expected)
  );
}

export class AssertionError extends Error {
  readonly code: "ERR_ASSERTION" = "ERR_ASSERTION";
  readonly actual: unknown;
  readonly expected: unknown;
  readonly operator: string | undefined;
  readonly diff: "simple" | "full";
  readonly generatedMessage: boolean;

  constructor(options: AssertionOptions) {
    if (options === null || typeof options !== "object")
      throw invalidArgument("options", "of type object", options);
    const operator = options.operator;
    const diffMode = options.diff ?? "simple";
    const generated = options.message === undefined || options.message === null;
    super(
      generated
        ? assertionMessage(operator, options.actual, options.expected, diffMode)
        : String(options.message),
    );
    Object.defineProperty(this, "name", {
      value: "AssertionError",
      writable: true,
      configurable: true,
    });
    this.actual = options.actual;
    this.expected = options.expected;
    this.operator = operator;
    this.diff = diffMode;
    this.generatedMessage = generated;
    const capture: unknown = Reflect.get(Error, "captureStackTrace");
    if (typeof capture === "function")
      Reflect.apply(capture, Error, [
        this,
        options.stackStartFn ?? AssertionError,
      ]);
  }

  override toString(): string {
    return this.name + " [" + this.code + "]: " + this.message;
  }
}

function failure(
  actual: unknown,
  expected: unknown,
  operator: string,
  caller: Function,
  message?: Message,
  diff?: "simple" | "full",
): never {
  if (message instanceof Error) throw message;
  throw new AssertionError({
    actual,
    expected,
    operator,
    message,
    ...(diff === undefined ? {} : { diff }),
    stackStartFn: caller,
  });
}

function generatedFailure(
  actual: unknown,
  expected: unknown,
  operator: string,
  caller: Function,
  generatedText: string,
  userMessage?: Message,
  diff?: "simple" | "full",
): never {
  if (userMessage instanceof Error) throw userMessage;
  const error = new AssertionError({
    actual,
    expected,
    operator,
    message: userMessage,
    ...(diff === undefined ? {} : { diff }),
    stackStartFn: caller,
  });
  if (error.generatedMessage) error.message = generatedText;
  throw error;
}

function requireArguments(count: number, expected: string): void {
  if (count < 2) throw codedError(new TypeError(expected), "ERR_MISSING_ARGS");
}
function requirePair(count: number): void {
  requireArguments(
    count,
    'The "actual" and "expected" arguments must be specified',
  );
}

/** Note: AOT native executables do not retain source files at runtime, so
 * `assert.ok(expr)` reports the standard falsy-value message without quoting
 * the call-site source expression. */
export function ok(value?: unknown, message?: Message): void {
  if (!value) {
    if (message instanceof Error) throw message;
    const error = new AssertionError({
      actual: value,
      expected: true,
      operator: "==",
      stackStartFn: ok,
      message,
    });
    if (error.generatedMessage)
      error.message =
        arguments.length === 0
          ? "No value argument passed to `assert.ok()`"
          : "The expression evaluated to a falsy value";
    throw error;
  }
}
function assert(value?: unknown, message?: Message): void {
  if (arguments.length === 0) ok();
  else ok(value, message);
}

export function fail(message?: Message): never {
  return failure(undefined, undefined, "fail", fail, message);
}

export function equal(
  actual: unknown,
  expected: unknown,
  message?: Message,
): void {
  requirePair(arguments.length);
  if (actual != expected && !(Number.isNaN(actual) && Number.isNaN(expected)))
    failure(actual, expected, "==", equal, message);
}
export function notEqual(
  actual: unknown,
  expected: unknown,
  message?: Message,
): void {
  requirePair(arguments.length);
  if (actual == expected || (Number.isNaN(actual) && Number.isNaN(expected)))
    failure(actual, expected, "!=", notEqual, message);
}
export function strictEqual(
  actual: unknown,
  expected: unknown,
  message?: Message,
): void {
  requirePair(arguments.length);
  if (!Object.is(actual, expected))
    failure(actual, expected, "strictEqual", strictEqual, message);
}
export function notStrictEqual(
  actual: unknown,
  expected: unknown,
  message?: Message,
): void {
  requirePair(arguments.length);
  if (Object.is(actual, expected))
    failure(actual, expected, "notStrictEqual", notStrictEqual, message);
}

function verifyDeep(
  actual: unknown,
  expected: unknown,
  mode: ComparisonMode,
  negated: boolean,
  operator: string,
  caller: Function,
  message?: Message,
  skipPrototype: boolean = false,
  diff?: "simple" | "full",
): void {
  if (deepCompare(actual, expected, mode, skipPrototype) === negated)
    failure(actual, expected, operator, caller, message, diff);
}

export function deepEqual(
  actual: unknown,
  expected: unknown,
  message?: Message,
): void {
  requirePair(arguments.length);
  verifyDeep(actual, expected, "loose", false, "deepEqual", deepEqual, message);
}
export function notDeepEqual(
  actual: unknown,
  expected: unknown,
  message?: Message,
): void {
  requirePair(arguments.length);
  verifyDeep(
    actual,
    expected,
    "loose",
    true,
    "notDeepEqual",
    notDeepEqual,
    message,
  );
}
export function deepStrictEqual(
  actual: unknown,
  expected: unknown,
  message?: Message,
): void {
  requirePair(arguments.length);
  verifyDeep(
    actual,
    expected,
    "strict",
    false,
    "deepStrictEqual",
    deepStrictEqual,
    message,
  );
}
export function notDeepStrictEqual(
  actual: unknown,
  expected: unknown,
  message?: Message,
): void {
  requirePair(arguments.length);
  verifyDeep(
    actual,
    expected,
    "strict",
    true,
    "notDeepStrictEqual",
    notDeepStrictEqual,
    message,
  );
}
export function partialDeepStrictEqual(
  actual: unknown,
  expected: unknown,
  message?: Message,
): void {
  requirePair(arguments.length);
  verifyDeep(
    actual,
    expected,
    "partial",
    false,
    "partialDeepStrictEqual",
    partialDeepStrictEqual,
    message,
  );
}

function checkRegexp(
  value: unknown,
  regexp: RegExp,
  inverse: boolean,
  caller: Function,
  message?: Message,
): void {
  if (!(regexp instanceof RegExp))
    throw invalidArgument("regexp", "an instance of RegExp", regexp);
  if (
    typeof value === "string" &&
    RegExp.prototype.test.call(regexp, value) !== inverse
  )
    return;
  const generatedText =
    typeof value !== "string"
      ? 'The "string" argument must be of type string. Received ' +
        describeReceived(value)
      : (inverse
          ? "The input was expected to not match the regular expression "
          : "The input did not match the regular expression ") +
        String(regexp) +
        ". Input:\n\n" +
        inspectAssert(value, false) +
        "\n";
  generatedFailure(
    value,
    regexp,
    inverse ? "doesNotMatch" : "match",
    caller,
    generatedText,
    message,
  );
}
export function match(value: string, regexp: RegExp, message?: Message): void {
  checkRegexp(value, regexp, false, match, message);
}
export function doesNotMatch(
  value: string,
  regexp: RegExp,
  message?: Message,
): void {
  checkRegexp(value, regexp, true, doesNotMatch, message);
}

interface Captured {
  readonly failed: boolean;
  readonly thrown: unknown;
}
function syncResult(fn: CheckFunction): Captured {
  if (typeof fn !== "function")
    throw invalidArgument("fn", "of type function", fn);
  try {
    fn();
    return { failed: false, thrown: undefined };
  } catch (error) {
    return { failed: true, thrown: error };
  }
}
function promiseLike(value: unknown): boolean {
  return (
    value instanceof Promise ||
    (typeof value === "object" &&
      value !== null &&
      typeof Reflect.get(value, "then") === "function" &&
      typeof Reflect.get(value, "catch") === "function")
  );
}
async function asyncResult(
  input: PromiseLike<unknown> | CheckFunction,
): Promise<Captured> {
  const value = typeof input === "function" ? input() : input;
  if (!promiseLike(value)) {
    if (typeof input !== "function")
      throw invalidArgument(
        "asyncFn",
        "of type function or an instance of Promise",
        input,
      );
    throw codedError(
      new TypeError("Expected the function to return a Promise"),
      "ERR_INVALID_RETURN_VALUE",
    );
  }
  try {
    await value;
    return { failed: false, thrown: undefined };
  } catch (error) {
    return { failed: true, thrown: error };
  }
}

interface MatchOutcome {
  readonly matched: boolean;
  readonly message?: string;
}

function evaluateErrorMatch(value: unknown, expected: Matcher): MatchOutcome {
  if (typeof expected === "string") return { matched: false };
  if (expected instanceof RegExp) {
    const rendered = String(value);
    if (RegExp.prototype.test.call(expected, rendered))
      return { matched: true };
    return {
      matched: false,
      message:
        "The input did not match the regular expression " +
        String(expected) +
        ". Input:\n\n" +
        inspectAssert(rendered, false) +
        "\n",
    };
  }
  if (typeof expected === "function") {
    if (
      typeof Reflect.get(expected, "prototype") === "object" &&
      value instanceof expected
    )
      return { matched: true };
    if (expected === Error || Error.isPrototypeOf(expected)) {
      const expectedName = expected.name || "(anonymous)";
      if (value instanceof Error) {
        const receivedName = value.name || "Error";
        return {
          matched: false,
          message:
            'The error is expected to be an instance of "' +
            expectedName +
            '". Received "' +
            receivedName +
            '"\n\nError message:\n\n' +
            value.message,
        };
      }
      return {
        matched: false,
        message:
          'The error is expected to be an instance of "' +
          expectedName +
          '". Received "' +
          inspectAssert(value, false) +
          '"',
      };
    }
    const returned: unknown = Reflect.apply(expected, {}, [value]);
    if (returned === true) return { matched: true };
    const caughtText =
      value instanceof Error
        ? value.name + (value.message ? ": " + value.message : "")
        : inspectAssert(value, false);
    return {
      matched: false,
      message:
        'The validation function is expected to return "true". Received ' +
        inspectAssert(returned, false) +
        "\n\nCaught error:\n\n" +
        caughtText,
    };
  }
  const fields = Object.keys(expected);
  if (expected instanceof Error) {
    fields.push("name", "message");
  } else if (fields.length === 0) {
    throw codedError(
      new TypeError("The argument 'error' may not be an empty object"),
      "ERR_INVALID_ARG_VALUE",
    );
  }
  if (value === null || typeof value !== "object") {
    return {
      matched: false,
      message: createErrDiff(value, expected, "deepStrictEqual", "simple"),
    };
  }
  let okMatch = true;
  const actualObj: Record<string, unknown> = {};
  const expectedObj: Record<string, unknown> = {};
  for (const key of fields) {
    if (key === undefined) continue;
    const test: unknown = Reflect.get(expected, key);
    const actual: unknown = Reflect.get(value, key);
    const hasKey = key in value;
    if (hasKey) actualObj[key] = actual;
    if (!hasKey) {
      okMatch = false;
      expectedObj[key] = test;
    } else if (test instanceof RegExp && typeof actual === "string") {
      if (RegExp.prototype.test.call(test, actual)) {
        expectedObj[key] = actual;
      } else {
        okMatch = false;
        expectedObj[key] = test;
      }
    } else if (!deepCompare(actual, test, "strict")) {
      okMatch = false;
      expectedObj[key] = test;
    } else {
      expectedObj[key] = test;
    }
  }
  if (okMatch) return { matched: true };
  return {
    matched: false,
    message: createErrDiff(
      new Comparison(actualObj),
      new Comparison(expectedObj),
      "deepStrictEqual",
      "simple",
    ),
  };
}

function checkError(
  result: Captured,
  expected: Matcher | undefined,
  message: Message | undefined,
  negated: boolean,
  async: boolean,
  caller: Function,
): void {
  if (typeof expected === "string") {
    if (message !== undefined)
      throw invalidArgument("error", "of type object or function", expected);
    if (
      result.failed &&
      (result.thrown === expected ||
        (result.thrown instanceof Error && result.thrown.message === expected))
    )
      throw codedError(
        new TypeError("The error message is identical to the supplied message"),
        "ERR_AMBIGUOUS_ARGUMENT",
      );
    message = expected;
    expected = undefined;
  }
  if (
    expected !== undefined &&
    expected !== null &&
    typeof expected !== "object" &&
    typeof expected !== "function"
  )
    throw invalidArgument("error", "of type object or function", expected);
  if (expected === null) expected = undefined;
  if (negated) {
    if (!result.failed) return;
    if (
      expected !== undefined &&
      !evaluateErrorMatch(result.thrown, expected).matched
    )
      throw result.thrown;
    const thrown = result.thrown;
    const actualMessage =
      thrown !== null && typeof thrown === "object" && "message" in thrown
        ? String(Reflect.get(thrown, "message"))
        : "undefined";
    const details =
      "Got unwanted " +
      (async ? "rejection" : "exception") +
      (message === undefined ? "." : ": " + String(message)) +
      '\nActual message: "' +
      actualMessage +
      '"';
    failure(
      thrown,
      expected,
      async ? "doesNotReject" : "doesNotThrow",
      caller,
      details,
    );
  } else {
    if (!result.failed)
      failure(
        undefined,
        expected,
        async ? "rejects" : "throws",
        caller,
        "Missing expected " +
          (async ? "rejection" : "exception") +
          (message === undefined ? "." : ": " + String(message)),
      );
    if (expected !== undefined) {
      const outcome = evaluateErrorMatch(result.thrown, expected);
      if (!outcome.matched) {
        if (outcome.message !== undefined) {
          generatedFailure(
            result.thrown,
            expected,
            async ? "rejects" : "throws",
            caller,
            outcome.message,
            message,
          );
        }
        failure(
          result.thrown,
          expected,
          async ? "rejects" : "throws",
          caller,
          message,
        );
      }
    }
  }
}
export function throws(
  fn: CheckFunction,
  expected?: Matcher,
  message?: Message,
): void {
  checkError(syncResult(fn), expected, message, false, false, throws);
}
export function doesNotThrow(
  fn: CheckFunction,
  expected?: Matcher,
  message?: Message,
): void {
  checkError(syncResult(fn), expected, message, true, false, doesNotThrow);
}
export async function rejects(
  input: PromiseLike<unknown> | CheckFunction,
  expected?: Matcher,
  message?: Message,
): Promise<void> {
  checkError(await asyncResult(input), expected, message, false, true, rejects);
}
export async function doesNotReject(
  input: PromiseLike<unknown> | CheckFunction,
  expected?: Matcher,
  message?: Message,
): Promise<void> {
  checkError(
    await asyncResult(input),
    expected,
    message,
    true,
    true,
    doesNotReject,
  );
}
export function ifError(value: unknown): void {
  if (value !== null && value !== undefined)
    failure(
      value,
      null,
      "ifError",
      ifError,
      "ifError got unwanted exception: " +
        (value instanceof Error && value.message
          ? value.message
          : displayShort(value)),
    );
}

interface AssertOptions {
  readonly strict?: boolean;
  readonly skipPrototype?: boolean;
  readonly diff?: "simple" | "full";
}
export class Assert {
  readonly #strict: boolean;
  readonly #skipPrototype: boolean;
  readonly #diff: "simple" | "full";
  constructor(options?: AssertOptions) {
    if (
      options !== undefined &&
      (options === null || typeof options !== "object")
    )
      throw invalidArgument("options", "of type object", options);
    this.#strict = options?.strict ?? true;
    this.#skipPrototype = options?.skipPrototype === true;
    const diff = options?.diff;
    if (diff !== undefined && diff !== "simple" && diff !== "full")
      throw codedError(
        new TypeError("options.diff must be 'simple' or 'full'"),
        "ERR_INVALID_ARG_VALUE",
      );
    this.#diff = diff ?? "simple";
  }
  ok = ok;
  fail = fail;
  strictEqual(actual: unknown, expected: unknown, message?: Message): void {
    requirePair(arguments.length);
    if (!Object.is(actual, expected))
      failure(
        actual,
        expected,
        "strictEqual",
        strictEqual,
        message,
        this.#diff,
      );
  }
  notStrictEqual(actual: unknown, expected: unknown, message?: Message): void {
    requirePair(arguments.length);
    if (Object.is(actual, expected))
      failure(
        actual,
        expected,
        "notStrictEqual",
        notStrictEqual,
        message,
        this.#diff,
      );
  }
  equal(actual: unknown, expected: unknown, message?: Message): void {
    requirePair(arguments.length);
    if (this.#strict) this.strictEqual(actual, expected, message);
    else equal(actual, expected, message);
  }
  notEqual(actual: unknown, expected: unknown, message?: Message): void {
    requirePair(arguments.length);
    if (this.#strict) this.notStrictEqual(actual, expected, message);
    else notEqual(actual, expected, message);
  }
  deepEqual(actual: unknown, expected: unknown, message?: Message): void {
    requirePair(arguments.length);
    if (this.#strict) this.deepStrictEqual(actual, expected, message);
    else deepEqual(actual, expected, message);
  }
  notDeepEqual(actual: unknown, expected: unknown, message?: Message): void {
    requirePair(arguments.length);
    if (this.#strict) this.notDeepStrictEqual(actual, expected, message);
    else notDeepEqual(actual, expected, message);
  }
  deepStrictEqual(actual: unknown, expected: unknown, message?: Message): void {
    requirePair(arguments.length);
    verifyDeep(
      actual,
      expected,
      "strict",
      false,
      "deepStrictEqual",
      deepStrictEqual,
      message,
      this.#skipPrototype,
      this.#diff,
    );
  }
  notDeepStrictEqual(
    actual: unknown,
    expected: unknown,
    message?: Message,
  ): void {
    requirePair(arguments.length);
    verifyDeep(
      actual,
      expected,
      "strict",
      true,
      "notDeepStrictEqual",
      notDeepStrictEqual,
      message,
      this.#skipPrototype,
      this.#diff,
    );
  }
  partialDeepStrictEqual = partialDeepStrictEqual;
  throws = throws;
  doesNotThrow = doesNotThrow;
  rejects = rejects;
  doesNotReject = doesNotReject;
  ifError = ifError;
  match = match;
  doesNotMatch = doesNotMatch;
}

const shared = {
  Assert,
  AssertionError,
  ok,
  fail,
  strictEqual,
  notStrictEqual,
  deepStrictEqual,
  notDeepStrictEqual,
  partialDeepStrictEqual,
  throws,
  doesNotThrow,
  rejects,
  doesNotReject,
  ifError,
  match,
  doesNotMatch,
};
export const strict = Object.assign(
  function strict(value?: unknown, message?: Message): void {
    if (arguments.length === 0) ok();
    else ok(value, message);
  },
  shared,
  {
    equal: strictEqual,
    notEqual: notStrictEqual,
    deepEqual: deepStrictEqual,
    notDeepEqual: notDeepStrictEqual,
  },
);
Object.assign(strict, { strict });
export default Object.assign(assert, shared, {
  strict,
  equal,
  notEqual,
  deepEqual,
  notDeepEqual,
});
