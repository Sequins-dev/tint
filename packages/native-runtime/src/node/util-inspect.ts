import { invalidArgument } from "./coded-errors.ts";

export interface InspectOptions {
  readonly showHidden?: boolean;
  readonly depth?: number | null;
  readonly colors?: boolean;
  readonly customInspect?: boolean;
  readonly showProxy?: boolean;
  readonly maxArrayLength?: number | null;
  readonly maxStringLength?: number | null;
  readonly breakLength?: number;
  readonly compact?: boolean | number;
  readonly sorted?: boolean | ((a: string, b: string) => number);
  readonly getters?: boolean | "get" | "set" | string;
  readonly numericSeparator?: boolean;
}

export interface InspectOptionsStylized extends InspectOptions {
  stylize(text: string, styleType: string): string;
}

export interface InspectTypeChecks {
  isArrayBuffer(value: unknown): value is ArrayBuffer;
  isSharedArrayBuffer(value: unknown): value is SharedArrayBuffer;
  isDataView(value: unknown): value is DataView;
  isTypedArray(value: unknown): value is ArrayBufferView;
  isDate(value: unknown): value is Date;
  isRegExp(value: unknown): value is RegExp;
  isMap(value: unknown): value is Map<unknown, unknown>;
  isSet(value: unknown): value is Set<unknown>;
  isWeakMap(value: unknown): boolean;
  isWeakSet(value: unknown): boolean;
  isPromise(value: unknown): boolean;
  isProxy(value: unknown): boolean;
  isNativeError(value: unknown): boolean;
  isBoxedPrimitive(value: unknown): boolean;
  isNumberObject(value: unknown): boolean;
  isStringObject(value: unknown): boolean;
  isBooleanObject(value: unknown): boolean;
  isSymbolObject(value: unknown): boolean;
  isBigIntObject(value: unknown): boolean;
  isMapIterator(value: unknown): boolean;
  isSetIterator(value: unknown): boolean;
  isAsyncFunction(value: unknown): boolean;
  isGeneratorFunction(value: unknown): boolean;
}

export interface InspectPreviewHooks {
  getPromiseDetails(value: unknown): [number, unknown] | undefined;
  getProxyDetails(value: unknown): [unknown, unknown] | undefined;
  previewEntries(value: unknown): [unknown[], boolean] | undefined;
}

export interface InspectHooks {
  readonly types?: InspectTypeChecks;
  readonly preview?: InspectPreviewHooks;
  readonly isBuffer?: (value: unknown) => value is Uint8Array;
  readonly inspectMaxBytes?: () => number;
}

let activeHooks: InspectHooks = {};
let cachedPreviewHooks: InspectPreviewHooks | undefined;

export function registerInspectHooks(hooks: InspectHooks): void {
  activeHooks = hooks;
  cachedPreviewHooks = undefined;
}

export const inspectSymbol = Symbol.for("nodejs.util.inspect.custom");
const inspectPreviewSymbol = Symbol.for("tint.util.inspect.preview");

function readPreviewHooks(): InspectPreviewHooks | undefined {
  if (activeHooks.preview !== undefined) return activeHooks.preview;
  if (activeHooks.types === undefined) return undefined;
  const candidate: unknown = Reflect.get(
    activeHooks.types,
    inspectPreviewSymbol,
  );
  if (typeof candidate !== "object" || candidate === null) return undefined;
  const getPromiseDetailsFn: unknown = Reflect.get(
    candidate,
    "getPromiseDetails",
  );
  const getProxyDetailsFn: unknown = Reflect.get(candidate, "getProxyDetails");
  const previewEntriesFn: unknown = Reflect.get(candidate, "previewEntries");
  if (
    typeof getPromiseDetailsFn !== "function" ||
    typeof getProxyDetailsFn !== "function" ||
    typeof previewEntriesFn !== "function"
  ) {
    return undefined;
  }
  return {
    getPromiseDetails(value: unknown): [number, unknown] | undefined {
      const result: unknown = Reflect.apply(getPromiseDetailsFn, candidate, [
        value,
      ]);
      if (!Array.isArray(result) || result.length < 2) return undefined;
      const state: unknown = result[0];
      return typeof state === "number" ? [state, result[1]] : undefined;
    },
    getProxyDetails(value: unknown): [unknown, unknown] | undefined {
      const result: unknown = Reflect.apply(getProxyDetailsFn, candidate, [
        value,
      ]);
      if (!Array.isArray(result) || result.length < 2) return undefined;
      return [result[0], result[1]];
    },
    previewEntries(value: unknown): [unknown[], boolean] | undefined {
      const result: unknown = Reflect.apply(previewEntriesFn, candidate, [
        value,
      ]);
      if (!Array.isArray(result) || result.length < 2) return undefined;
      const items: unknown = result[0];
      const isKeyValue: unknown = result[1];
      return Array.isArray(items) && typeof isKeyValue === "boolean"
        ? [items, isKeyValue]
        : undefined;
    },
  };
}

function getPreviewHooks(): InspectPreviewHooks | undefined {
  if (activeHooks.preview !== undefined) return activeHooks.preview;
  if (cachedPreviewHooks === undefined) {
    cachedPreviewHooks = readPreviewHooks();
  }
  return cachedPreviewHooks;
}

const defaultOptions: InspectOptions = {
  showHidden: false,
  depth: 2,
  colors: false,
  customInspect: true,
  showProxy: false,
  maxArrayLength: 100,
  maxStringLength: 10000,
  breakLength: 80,
  compact: 3,
  sorted: false,
  getters: false,
  numericSeparator: false,
};

function colorPair(open: number, close: number): [number, number] {
  return [open, close];
}

const inspectColors: Record<string, [number, number] | undefined> =
  Object.assign(Object.create(null), {
    reset: colorPair(0, 0),
    bold: colorPair(1, 22),
    dim: colorPair(2, 22),
    italic: colorPair(3, 23),
    underline: colorPair(4, 24),
    blink: colorPair(5, 25),
    inverse: colorPair(7, 27),
    hidden: colorPair(8, 28),
    strikethrough: colorPair(9, 29),
    doubleunderline: colorPair(21, 24),
    black: colorPair(30, 39),
    red: colorPair(31, 39),
    green: colorPair(32, 39),
    yellow: colorPair(33, 39),
    blue: colorPair(34, 39),
    magenta: colorPair(35, 39),
    cyan: colorPair(36, 39),
    white: colorPair(37, 39),
    bgBlack: colorPair(40, 49),
    bgRed: colorPair(41, 49),
    bgGreen: colorPair(42, 49),
    bgYellow: colorPair(43, 49),
    bgBlue: colorPair(44, 49),
    bgMagenta: colorPair(45, 49),
    bgCyan: colorPair(46, 49),
    bgWhite: colorPair(47, 49),
    framed: colorPair(51, 54),
    overlined: colorPair(53, 55),
    gray: colorPair(90, 39),
    grey: colorPair(90, 39),
    redBright: colorPair(91, 39),
    greenBright: colorPair(92, 39),
    yellowBright: colorPair(93, 39),
    blueBright: colorPair(94, 39),
    magentaBright: colorPair(95, 39),
    cyanBright: colorPair(96, 39),
    whiteBright: colorPair(97, 39),
    bgGray: colorPair(100, 49),
    bgGrey: colorPair(100, 49),
    bgRedBright: colorPair(101, 49),
    bgGreenBright: colorPair(102, 49),
    bgYellowBright: colorPair(103, 49),
    bgBlueBright: colorPair(104, 49),
    bgMagentaBright: colorPair(105, 49),
    bgCyanBright: colorPair(106, 49),
    bgWhiteBright: colorPair(107, 49),
  });

const inspectStyles: Record<string, string | undefined> = Object.assign(
  Object.create(null),
  {
    special: "cyan",
    number: "yellow",
    bigint: "yellow",
    boolean: "yellow",
    undefined: "grey",
    null: "bold",
    string: "green",
    symbol: "green",
    date: "magenta",
    regexp: "red",
    module: "underline",
  },
);

function stylizeNoColor(str: string): string {
  return str;
}

function stylizeWithColor(str: string, styleType: string): string {
  const style = inspectStyles[styleType];
  if (style !== undefined) {
    const color = inspectColors[style];
    if (color !== undefined) {
      return "\u001b[" + color[0] + "m" + str + "\u001b[" + color[1] + "m";
    }
  }
  return str;
}

function visibleLength(text: string): number {
  let len = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 27 && text.charAt(i + 1) === "[") {
      let end = i + 2;
      while (end < text.length && text.charCodeAt(end) !== 109) end++;
      if (end < text.length) {
        i = end;
        continue;
      }
    }
    len++;
  }
  return len;
}

const hexUpper = "0123456789ABCDEF";
const hexLower = "0123456789abcdef";

function hexByteUpper(code: number): string {
  return hexUpper.charAt((code >> 4) & 15) + hexUpper.charAt(code & 15);
}
function hexByteLower(code: number): string {
  return hexLower.charAt((code >> 4) & 15) + hexLower.charAt(code & 15);
}
function hexWordUpper(code: number): string {
  return (
    hexUpper.charAt((code >> 12) & 15) +
    hexUpper.charAt((code >> 8) & 15) +
    hexUpper.charAt((code >> 4) & 15) +
    hexUpper.charAt(code & 15)
  );
}

function quote(input: string): string {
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
    else if (code === 8) text += "\\b";
    else if (code === 9) text += "\\t";
    else if (code === 10) text += "\\n";
    else if (code === 12) text += "\\f";
    else if (code === 13) text += "\\r";
    else if (code < 32 || (code >= 127 && code <= 159))
      text += "\\x" + hexByteUpper(code);
    else if (code >= 55296 && code <= 57343) {
      const next = input.charCodeAt(i + 1);
      if (code <= 56319 && next >= 56320 && next <= 57343)
        text += char + input.charAt(++i);
      else text += "\\u" + hexWordUpper(code);
    } else text += char;
  }
  return mark + text + mark;
}

function formatKey(key: PropertyKey, enumerable: boolean): string {
  if (typeof key === "symbol") return String(key);
  const name = String(key);
  if (!enumerable) return "[" + name + "]";
  return /^[A-Za-z_$][\w$]*$/u.test(name) ? name : quote(name);
}

function groupDigits(digits: string): string {
  if (digits.length <= 3) return digits;
  let rem = digits.length % 3;
  if (rem === 0) rem = 3;
  let out = digits.slice(0, rem);
  for (let i = rem; i < digits.length; i += 3)
    out += "_" + digits.slice(i, i + 3);
  return out;
}

function formatNumber(value: number, numericSeparator: boolean): string {
  if (Object.is(value, -0)) return "-0";
  const text = String(value);
  if (!numericSeparator || !Number.isFinite(value)) return text;
  if (text.includes("e") || text.includes("E")) return text;
  const neg = text.startsWith("-");
  const body = neg ? text.slice(1) : text;
  const dot = body.indexOf(".");
  if (dot < 0) return (neg ? "-" : "") + groupDigits(body);
  return (neg ? "-" : "") + groupDigits(body.slice(0, dot)) + body.slice(dot);
}

function formatBigInt(value: bigint, numericSeparator: boolean): string {
  const text = String(value);
  if (!numericSeparator) return text + "n";
  const neg = text.startsWith("-");
  const body = neg ? text.slice(1) : text;
  return (neg ? "-" : "") + groupDigits(body) + "n";
}

function getConstructorName(value: object): string | null {
  let proto: object | null = value;
  try {
    proto = Object.getPrototypeOf(value);
  } catch {
    return null;
  }
  if (proto === null) return null;
  while (proto !== null) {
    try {
      const desc = Object.getOwnPropertyDescriptor(proto, "constructor");
      if (
        desc !== undefined &&
        typeof desc.value === "function" &&
        typeof desc.value.name === "string" &&
        desc.value.name !== ""
      ) {
        return desc.value.name;
      }
      proto = Object.getPrototypeOf(proto);
    } catch {
      return null;
    }
  }
  return null;
}

function getStringTag(value: object): string | undefined {
  try {
    const tag: unknown = Reflect.get(value, Symbol.toStringTag);
    return typeof tag === "string" && tag !== "" ? tag : undefined;
  } catch {
    return undefined;
  }
}

function getPrefix(
  constructor: string | null,
  tag: string | undefined,
  fallback: string,
  size: string = "",
): string {
  if (constructor === null) {
    if (tag !== undefined && tag !== fallback) {
      return "[" + fallback + ": null prototype] [" + tag + "]" + size + " ";
    }
    return "[" + fallback + ": null prototype]" + size + " ";
  }
  if (tag !== undefined && constructor !== tag) {
    return constructor + size + " [" + tag + "] ";
  }
  if (constructor === "Object" && fallback === "Object" && size === "") {
    return "";
  }
  return constructor + size + " ";
}

function indentMultiline(text: string, indent: string): string {
  if (!text.includes("\n")) return text;
  return text.split("\n").join("\n" + indent);
}

// Type-check wrappers that delegate to node:util/types when registered and
// fall back to standard checks when util-inspect is used standalone.
function checkIsBuffer(value: unknown): value is Uint8Array {
  if (activeHooks.isBuffer !== undefined) return activeHooks.isBuffer(value);
  return value instanceof Uint8Array && getConstructorName(value) === "Buffer";
}
function checkIsDate(value: unknown): value is Date {
  if (activeHooks.types !== undefined) return activeHooks.types.isDate(value);
  return value instanceof Date;
}
function checkIsRegExp(value: unknown): value is RegExp {
  if (activeHooks.types !== undefined) return activeHooks.types.isRegExp(value);
  return value instanceof RegExp;
}
function checkIsMap(value: unknown): value is Map<unknown, unknown> {
  if (activeHooks.types !== undefined) return activeHooks.types.isMap(value);
  return value instanceof Map;
}
function checkIsSet(value: unknown): value is Set<unknown> {
  if (activeHooks.types !== undefined) return activeHooks.types.isSet(value);
  return value instanceof Set;
}
function checkIsWeakMap(value: unknown): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isWeakMap(value);
  return value instanceof WeakMap;
}
function checkIsWeakSet(value: unknown): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isWeakSet(value);
  return value instanceof WeakSet;
}
function checkIsPromise(value: unknown): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isPromise(value);
  return value instanceof Promise;
}
function checkIsProxy(value: unknown): boolean {
  if (activeHooks.types !== undefined) return activeHooks.types.isProxy(value);
  return false;
}
function checkIsNativeError(value: unknown): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isNativeError(value);
  return value instanceof Error;
}
function checkIsArrayBuffer(value: unknown): value is ArrayBuffer {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isArrayBuffer(value);
  return value instanceof ArrayBuffer;
}
function checkIsSharedArrayBuffer(value: unknown): value is SharedArrayBuffer {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isSharedArrayBuffer(value);
  return (
    typeof SharedArrayBuffer === "function" &&
    value instanceof SharedArrayBuffer
  );
}
function checkIsDataView(value: unknown): value is DataView {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isDataView(value);
  return value instanceof DataView;
}
function checkIsTypedArray(value: unknown): value is ArrayBufferView {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isTypedArray(value);
  return ArrayBuffer.isView(value) && !(value instanceof DataView);
}
function checkIsNumberObject(value: unknown): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isNumberObject(value);
  return value instanceof Number;
}
function checkIsStringObject(value: unknown): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isStringObject(value);
  return value instanceof String;
}
function checkIsBooleanObject(value: unknown): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isBooleanObject(value);
  return value instanceof Boolean;
}
function checkIsSymbolObject(value: unknown): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isSymbolObject(value);
  try {
    Symbol.prototype.valueOf.call(value);
    return typeof value === "object" && value !== null;
  } catch {
    return false;
  }
}
function checkIsBigIntObject(value: unknown): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isBigIntObject(value);
  try {
    BigInt.prototype.valueOf.call(value);
    return typeof value === "object" && value !== null;
  } catch {
    return false;
  }
}
function checkIsBoxedPrimitive(value: unknown): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isBoxedPrimitive(value);
  return (
    checkIsNumberObject(value) ||
    checkIsStringObject(value) ||
    checkIsBooleanObject(value) ||
    checkIsSymbolObject(value) ||
    checkIsBigIntObject(value)
  );
}
function checkIsMapIterator(value: unknown): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isMapIterator(value);
  return (
    typeof value === "object" &&
    value !== null &&
    getStringTag(value) === "Map Iterator"
  );
}
function checkIsSetIterator(value: unknown): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isSetIterator(value);
  return (
    typeof value === "object" &&
    value !== null &&
    getStringTag(value) === "Set Iterator"
  );
}
function checkIsAsyncFunction(value: Function): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isAsyncFunction(value);
  const proto: unknown = Object.getPrototypeOf(value);
  if (typeof proto !== "object" || proto === null) return false;
  const tag = getStringTag(proto);
  return tag === "AsyncFunction" || tag === "AsyncGeneratorFunction";
}
function checkIsGeneratorFunction(value: Function): boolean {
  if (activeHooks.types !== undefined)
    return activeHooks.types.isGeneratorFunction(value);
  const proto: unknown = Object.getPrototypeOf(value);
  if (typeof proto !== "object" || proto === null) return false;
  const tag = getStringTag(proto);
  return tag === "GeneratorFunction" || tag === "AsyncGeneratorFunction";
}

interface Context {
  readonly options: InspectOptions;
  readonly stylize: (str: string, styleType: string) => string;
  readonly seen: Set<object>;
  readonly cycles: Map<object, number>;
  readonly breakLength: number;
  readonly compact: boolean | number;
  indentationLvl: number;
}

function buildOptionsForCustom(ctx: Context): InspectOptionsStylized {
  return Object.assign({}, ctx.options, { stylize: ctx.stylize });
}

function formatMore(count: number, noun: string): string {
  return "... " + count + " more " + noun + (count === 1 ? "" : "s");
}

function formatHexBytes(bytes: Uint8Array, maxBytes: number): string {
  const limit = Math.min(bytes.length, maxBytes);
  const parts: string[] = [];
  for (let i = 0; i < limit; i++) {
    const b = bytes[i] ?? 0;
    parts.push(hexByteLower(b));
  }
  return parts.join(" ");
}

function groupArrayElements(
  output: string[],
  ctx: Context,
  itemCount: number,
): string[] {
  const len = Math.min(output.length, itemCount);
  if (len <= 6) return output;
  let maxLength = 0;
  const widths: number[] = [];
  for (let i = 0; i < len; i++) {
    const item = output[i] ?? "";
    if (item.includes("\n")) return output;
    const w = visibleLength(item);
    widths.push(w);
    if (w > maxLength) maxLength = w;
  }
  const maxSpace = ctx.breakLength - ctx.indentationLvl - 2;
  const maxCols = Math.floor(maxSpace / (maxLength + 2));
  if (maxCols <= 1) return output;
  const cols = Math.min(maxCols, Math.ceil(Math.sqrt(len) * 1.5));
  if (cols <= 1) return output;
  const lines: string[] = [];
  for (let i = 0; i < len; i += cols) {
    const end = Math.min(i + cols, len);
    let line = "";
    for (let j = i; j < end; j++) {
      const item = output[j] ?? "";
      const w = widths[j] ?? 0;
      const padded = maxLength > w ? " ".repeat(maxLength - w) + item : item;
      if (j > i) line += ", ";
      line += padded;
    }
    lines.push(line);
  }
  for (let i = len; i < output.length; i++) {
    const extra = output[i];
    if (extra !== undefined) lines.push(extra);
  }
  return lines;
}

function reduceToSingleString(
  output: string[],
  base: string,
  braces: [string, string],
  ctx: Context,
  forceMultiline: boolean = false,
  groupNumericCount: number = 0,
): string {
  const open = braces[0];
  const close = braces[1];
  if (output.length === 0) {
    return base === "" ? open + close : base + " " + open + close;
  }
  const hasNewline =
    forceMultiline ||
    base.includes("\n") ||
    output.some((item) => item.includes("\n"));
  let totalLength =
    ctx.indentationLvl +
    visibleLength(open) +
    visibleLength(close) +
    (base === "" ? 0 : visibleLength(base) + 1) +
    2;
  for (let i = 0; i < output.length; i++) {
    totalLength += visibleLength(output[i] ?? "") + (i > 0 ? 2 : 0);
  }

  const compact = ctx.compact;
  if (
    compact !== false &&
    !hasNewline &&
    totalLength <= ctx.breakLength &&
    groupNumericCount <= 6
  ) {
    const inner = output.join(", ");
    if (base !== "") return base + " " + open + " " + inner + " " + close;
    return open + " " + inner + " " + close;
  }

  let items = output;
  if (compact !== false && groupNumericCount > 6) {
    items = groupArrayElements(output, ctx, groupNumericCount);
  }

  const innerIndent = "  ";
  const joined = items
    .map((item) => innerIndent + indentMultiline(item, innerIndent))
    .join(",\n");
  if (base !== "") {
    return base + " " + open + "\n" + joined + "\n" + close;
  }
  return open + "\n" + joined + "\n" + close;
}

function sortKeys(
  keys: PropertyKey[],
  sorted: boolean | ((a: string, b: string) => number) | undefined,
): void {
  if (!sorted) return;
  const cmp =
    typeof sorted === "function"
      ? (a: PropertyKey, b: PropertyKey): number => sorted(String(a), String(b))
      : (a: PropertyKey, b: PropertyKey): number =>
          String(a) < String(b) ? -1 : String(a) === String(b) ? 0 : 1;
  keys.sort(cmp);
}

function formatProperty(
  value: object,
  key: PropertyKey,
  descriptor: PropertyDescriptor,
  ctx: Context,
  depth: number,
  forceBracket: boolean = false,
): string {
  const name = forceBracket
    ? "[" + String(key) + "]"
    : formatKey(key, descriptor.enumerable === true);
  let rendered: string;
  if ("value" in descriptor) {
    rendered = inspectValue(descriptor.value, ctx, depth - 1);
  } else if (
    descriptor.get !== undefined &&
    (ctx.options.getters === true ||
      (ctx.options.getters === "get" && descriptor.set === undefined) ||
      (ctx.options.getters === "set" && descriptor.set !== undefined))
  ) {
    try {
      const got: unknown = Reflect.apply(descriptor.get, value, []);
      rendered =
        ctx.stylize(
          descriptor.set !== undefined ? "[Getter/Setter: " : "[Getter: ",
          "special",
        ) +
        inspectValue(got, ctx, depth - 1) +
        ctx.stylize("]", "special");
    } catch (error) {
      rendered =
        "[Getter: <Inspection threw (" +
        inspectValue(error, ctx, depth - 1) +
        ")>]";
    }
  } else {
    rendered = ctx.stylize(
      descriptor.get !== undefined
        ? descriptor.set !== undefined
          ? "[Getter/Setter]"
          : "[Getter]"
        : "[Setter]",
      "special",
    );
  }
  return name + ": " + rendered;
}

function hasVisibleOwnProperty(
  value: object,
  ctx: Context,
  skipIndices: boolean,
): boolean {
  let keys: PropertyKey[];
  try {
    const indexedLength =
      skipIndices && Array.isArray(value)
        ? value.length
        : skipIndices && ArrayBuffer.isView(value)
          ? Number(Reflect.get(value, "length") ?? 0)
          : 0;
    keys =
      indexedLength > 10000
        ? Object.getOwnPropertySymbols(value)
        : Reflect.ownKeys(value);
  } catch {
    return false;
  }
  for (const key of keys) {
    if (
      skipIndices &&
      typeof key === "string" &&
      /^(0|[1-9][0-9]*)$/u.test(key) &&
      Number(key) < 4294967295
    )
      continue;
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      continue;
    }
    if (
      descriptor !== undefined &&
      (ctx.options.showHidden || descriptor.enumerable)
    )
      return true;
  }
  return false;
}

function collectOwnProperties(
  value: object,
  ctx: Context,
  depth: number,
  skipIndices: boolean,
  skipKeys?: Set<PropertyKey>,
): string[] {
  const entries: string[] = [];
  let keys: PropertyKey[];
  try {
    // Avoid materializing millions of numeric index key strings via Reflect.ownKeys
    // when formatting large arrays or TypedArrays whose indices are already skipped.
    const indexedLength =
      skipIndices && Array.isArray(value)
        ? value.length
        : skipIndices && ArrayBuffer.isView(value)
          ? Number(Reflect.get(value, "length") ?? 0)
          : 0;
    keys =
      indexedLength > 10000
        ? Object.getOwnPropertySymbols(value)
        : Reflect.ownKeys(value);
  } catch {
    return entries;
  }
  sortKeys(keys, ctx.options.sorted);
  for (const key of keys) {
    if (skipKeys !== undefined && skipKeys.has(key)) continue;
    if (
      skipIndices &&
      typeof key === "string" &&
      /^(0|[1-9][0-9]*)$/u.test(key) &&
      Number(key) < 4294967295
    )
      continue;
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      continue;
    }
    if (
      descriptor === undefined ||
      (!ctx.options.showHidden && !descriptor.enumerable)
    )
      continue;
    entries.push(formatProperty(value, key, descriptor, ctx, depth));
  }
  return entries;
}

const builtinConstructors = new Set<unknown>([
  Object,
  Array,
  Error,
  TypeError,
  RangeError,
  SyntaxError,
  ReferenceError,
  URIError,
  EvalError,
  AggregateError,
  Map,
  Set,
  WeakMap,
  WeakSet,
  Promise,
  Date,
  RegExp,
  Number,
  String,
  Boolean,
  Symbol,
  BigInt,
  ArrayBuffer,
  DataView,
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
  Proxy,
]);
if (typeof SharedArrayBuffer === "function")
  builtinConstructors.add(SharedArrayBuffer);
if (typeof URL === "function") builtinConstructors.add(URL);
if (typeof URLSearchParams === "function")
  builtinConstructors.add(URLSearchParams);

function isClassConstructor(value: Function): boolean {
  if (builtinConstructors.has(value)) return false;
  const protoDesc = Object.getOwnPropertyDescriptor(value, "prototype");
  if (
    protoDesc === undefined ||
    protoDesc.writable !== false ||
    protoDesc.enumerable !== false ||
    protoDesc.configurable !== false
  )
    return false;
  return true;
}

function formatFunction(value: Function, ctx: Context, depth: number): string {
  const proto: unknown = Object.getPrototypeOf(value);
  const nullProto = proto === null;
  let name = "";
  try {
    name = typeof value.name === "string" ? value.name : "";
  } catch {
    name = "";
  }
  let base: string;
  if (isClassConstructor(value)) {
    let superName = "";
    if (typeof proto === "function") {
      try {
        if (typeof proto.name === "string" && proto.name !== "")
          superName = " extends " + proto.name;
      } catch {
        superName = "";
      }
    }
    base =
      "[class " +
      (name !== "" ? name : "(anonymous)") +
      superName +
      (nullProto ? " (null prototype)" : "") +
      "]";
  } else {
    let kind = "Function";
    const isAsync = checkIsAsyncFunction(value);
    const isGen = checkIsGeneratorFunction(value);
    if (isAsync && isGen) kind = "AsyncGeneratorFunction";
    else if (isAsync) kind = "AsyncFunction";
    else if (isGen) kind = "GeneratorFunction";
    if (nullProto) {
      base =
        "[" +
        kind +
        " (null prototype)" +
        (name !== "" ? ": " + name : "") +
        "]";
    } else {
      base = "[" + kind + (name !== "" ? ": " + name : " (anonymous)") + "]";
    }
  }
  const styledBase = ctx.stylize(base, "special");
  if (depth < 0) return styledBase;
  const skip = new Set<PropertyKey>([
    "length",
    "name",
    "prototype",
    "arguments",
    "caller",
  ]);
  const props = collectOwnProperties(
    value,
    ctx,
    depth,
    false,
    ctx.options.showHidden ? undefined : skip,
  );
  if (props.length === 0) return styledBase;
  return reduceToSingleString(props, styledBase, ["{", "}"], ctx);
}

function formatError(value: object, ctx: Context, depth: number): string {
  const rawName: unknown = Reflect.get(value, "name");
  const rawMessage: unknown = Reflect.get(value, "message");
  const rawStackValue: unknown = Reflect.get(value, "stack");
  const errName =
    typeof rawName === "string" && rawName !== "" ? rawName : "Error";
  const errMessage = typeof rawMessage === "string" ? rawMessage : "";
  const rawStack = typeof rawStackValue === "string" ? rawStackValue : "";
  const hasFrames =
    rawStack !== "" &&
    (rawStack.includes("\n    at ") || rawStack.includes("\n\tat "));
  const header = hasFrames
    ? rawStack
    : "[" + errName + (errMessage !== "" ? ": " + errMessage : "") + "]";

  const entries: string[] = [];

  if (Object.hasOwn(value, "cause")) {
    const desc = Object.getOwnPropertyDescriptor(value, "cause");
    if (desc !== undefined) {
      entries.push(
        formatProperty(value, "cause", desc, ctx, depth, !desc.enumerable),
      );
    }
  }
  if (Object.hasOwn(value, "errors")) {
    const desc = Object.getOwnPropertyDescriptor(value, "errors");
    if (desc !== undefined) {
      entries.push(
        formatProperty(value, "errors", desc, ctx, depth, !desc.enumerable),
      );
    }
  }

  let keys: PropertyKey[];
  try {
    keys = Reflect.ownKeys(value);
  } catch {
    keys = [];
  }
  sortKeys(keys, ctx.options.sorted);
  for (const key of keys) {
    if (key === "cause" || key === "errors") continue;
    if (
      !ctx.options.showHidden &&
      (key === "stack" || key === "message" || key === "name")
    )
      continue;
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (desc === undefined || (!ctx.options.showHidden && !desc.enumerable))
      continue;
    entries.push(formatProperty(value, key, desc, ctx, depth));
  }

  if (entries.length === 0) return header;
  return reduceToSingleString(entries, header, ["{", "}"], ctx, hasFrames);
}

function formatBuffer(value: Uint8Array, ctx: Context, depth: number): string {
  const rawMax =
    activeHooks.inspectMaxBytes !== undefined
      ? activeHooks.inspectMaxBytes()
      : 50;
  const maxBytes = Math.max(0, rawMax);
  const hex = formatHexBytes(value, maxBytes);
  const remaining = value.length - maxBytes;
  const suffix = remaining > 0 ? " " + formatMore(remaining, "byte") : "";
  const body =
    value.length === 0 ? "<Buffer >" : "<Buffer " + hex + suffix + ">";
  if (depth < 0) return body;
  const props = collectOwnProperties(value, ctx, depth, true);
  if (props.length === 0) return body;
  return reduceToSingleString(props, body, ["{", "}"], ctx);
}

function formatTypedArray(
  value: ArrayBufferView,
  ctx: Context,
  depth: number,
): string {
  const ctor = getConstructorName(value) ?? "TypedArray";
  const tag = getStringTag(value);
  const length = Number(Reflect.get(value, "length") ?? 0);
  if (depth < 0) return ctx.stylize("[" + ctor + "]", "special");
  const prefix = getPrefix(ctor, tag, "Object", "(" + length + ")");
  const limit =
    ctx.options.maxArrayLength === null
      ? Infinity
      : (ctx.options.maxArrayLength ?? 100);
  const entries: string[] = [];
  const count = Math.min(length, Math.max(0, limit));
  let allNumeric = true;
  for (let i = 0; i < count; i++) {
    const elem: unknown = Reflect.get(value, i);
    if (typeof elem !== "number" && typeof elem !== "bigint")
      allNumeric = false;
    entries.push(inspectValue(elem, ctx, depth - 1));
  }
  if (length > count) {
    entries.push(formatMore(length - count, "item"));
  }
  const extraProps = collectOwnProperties(value, ctx, depth, true);
  for (const prop of extraProps) entries.push(prop);
  if (entries.length === 0) return prefix + "[]";
  return reduceToSingleString(
    entries,
    "",
    [prefix + "[", "]"],
    ctx,
    false,
    allNumeric ? count : 0,
  );
}

function formatArrayBuffer(
  value: ArrayBuffer | SharedArrayBuffer,
  ctx: Context,
  depth: number,
  shared: boolean,
): string {
  const ctor =
    getConstructorName(value) ?? (shared ? "SharedArrayBuffer" : "ArrayBuffer");
  const tag = getStringTag(value);
  if (depth < 0) return ctx.stylize("[" + ctor + "]", "special");
  const prefix = getPrefix(ctor, tag, "Object");
  let byteLength = 0;
  let detached = false;
  let bytes: Uint8Array | undefined;
  try {
    byteLength = value.byteLength;
    bytes = new Uint8Array(value);
  } catch {
    detached = true;
  }
  const entries: string[] = [];
  if (detached) {
    entries.push("[Uint8Contents]: <detached>");
  } else if (bytes !== undefined) {
    const hex = formatHexBytes(bytes, bytes.length);
    entries.push("[Uint8Contents]: <" + hex + ">");
  }
  entries.push("[byteLength]: " + inspectValue(byteLength, ctx, depth - 1));
  const extra = collectOwnProperties(value, ctx, depth, false);
  for (const prop of extra) entries.push(prop);
  return reduceToSingleString(entries, prefix.trimEnd(), ["{", "}"], ctx);
}

function formatDataView(value: DataView, ctx: Context, depth: number): string {
  const ctor = getConstructorName(value) ?? "DataView";
  const tag = getStringTag(value);
  if (depth < 0) return ctx.stylize("[" + ctor + "]", "special");
  const prefix = getPrefix(ctor, tag, "Object");
  const entries: string[] = [
    "[byteLength]: " + inspectValue(value.byteLength, ctx, depth - 1),
    "[byteOffset]: " + inspectValue(value.byteOffset, ctx, depth - 1),
    "[buffer]: " + inspectValue(value.buffer, ctx, depth - 1),
  ];
  const extra = collectOwnProperties(value, ctx, depth, false);
  for (const prop of extra) entries.push(prop);
  return reduceToSingleString(entries, prefix.trimEnd(), ["{", "}"], ctx, true);
}

function formatBoxedPrimitive(
  value: object,
  ctx: Context,
  depth: number,
): string | undefined {
  let typeName: string | undefined;
  let primitive: unknown;
  let skipStringIndices = false;
  if (checkIsNumberObject(value)) {
    typeName = "Number";
    primitive = Number.prototype.valueOf.call(value);
  } else if (checkIsStringObject(value)) {
    typeName = "String";
    primitive = String.prototype.valueOf.call(value);
    skipStringIndices = true;
  } else if (checkIsBooleanObject(value)) {
    typeName = "Boolean";
    primitive = Boolean.prototype.valueOf.call(value);
  } else if (checkIsSymbolObject(value)) {
    typeName = "Symbol";
    primitive = Symbol.prototype.valueOf.call(value);
  } else if (checkIsBigIntObject(value)) {
    typeName = "BigInt";
    primitive = BigInt.prototype.valueOf.call(value);
  } else {
    return undefined;
  }
  const ctor = getConstructorName(value);
  const labelName =
    ctor !== null && ctor !== typeName
      ? typeName + " (" + ctor + ")"
      : typeName;
  const inner = inspectValue(primitive, ctx, depth - 1);
  const base = "[" + labelName + ": " + inner + "]";
  const skip = skipStringIndices ? new Set<PropertyKey>(["length"]) : undefined;
  const props = collectOwnProperties(
    value,
    ctx,
    depth,
    skipStringIndices,
    ctx.options.showHidden ? undefined : skip,
  );
  if (props.length === 0) return base;
  return reduceToSingleString(props, base, ["{", "}"], ctx);
}

function formatProxy(value: object, ctx: Context, depth: number): string {
  const preview = getPreviewHooks();
  if (preview !== undefined) {
    const details = preview.getProxyDetails(value);
    if (details === undefined) {
      return ctx.stylize("<Revoked Proxy>", "special");
    }
    const target = details[0];
    const handler = details[1];
    if (ctx.options.showProxy === true) {
      if (depth < 0) return ctx.stylize("Proxy [Array]", "special");
      const prevIndent = ctx.indentationLvl;
      ctx.indentationLvl += 2;
      let entries: string[];
      try {
        entries = [
          inspectValue(target, ctx, depth - 1),
          inspectValue(handler, ctx, depth - 1),
        ];
      } finally {
        ctx.indentationLvl = prevIndent;
      }
      return reduceToSingleString(entries, "Proxy", ["[", "]"], ctx);
    }
    if (
      (typeof target === "object" || typeof target === "function") &&
      target !== null &&
      ctx.seen.has(target)
    ) {
      return inspectValue(target, ctx, depth);
    }
    return "Proxy(" + inspectValue(target, ctx, depth) + ")";
  }
  ctx.seen.add(value);
  try {
    let inner: string;
    try {
      Reflect.ownKeys(value);
      inner =
        typeof value === "function"
          ? formatFunction(value, ctx, depth)
          : inspectObjectInner(value, ctx, depth);
    } catch {
      return ctx.stylize("<Revoked Proxy>", "special");
    }
    const cycle = ctx.cycles.get(value);
    const refPrefix = cycle === undefined ? "" : "<ref *" + cycle + "> ";
    return refPrefix + "Proxy(" + inner + ")";
  } finally {
    ctx.seen.delete(value);
  }
}

function formatPromise(value: object, ctx: Context, depth: number): string {
  const ctor = getConstructorName(value) ?? "Promise";
  const tag = getStringTag(value);
  const prefix = getPrefix(ctor, tag, "Object").trimEnd();
  const preview = getPreviewHooks();
  const details =
    preview !== undefined ? preview.getPromiseDetails(value) : undefined;
  const entries: string[] = [];
  const prevIndent = ctx.indentationLvl;
  ctx.indentationLvl += 2;
  try {
    if (details === undefined || details[0] === 0) {
      entries.push(ctx.stylize("<pending>", "special"));
    } else if (details[0] === 1) {
      entries.push(inspectValue(details[1], ctx, depth - 1));
    } else {
      entries.push(
        ctx.stylize("<rejected>", "special") +
          " " +
          inspectValue(details[1], ctx, depth - 1),
      );
    }
    const props = collectOwnProperties(value, ctx, depth, false);
    for (const prop of props) entries.push(prop);
  } finally {
    ctx.indentationLvl = prevIndent;
  }
  return reduceToSingleString(entries, prefix, ["{", "}"], ctx);
}

function formatCollectionIterator(
  value: object,
  kind: "Map" | "Set",
  ctx: Context,
  depth: number,
): string {
  const preview = getPreviewHooks();
  const result =
    preview !== undefined ? preview.previewEntries(value) : undefined;
  const rawItems = result !== undefined ? result[0] : [];
  const isKeyValue = result !== undefined ? result[1] : kind === "Map";
  const prefix = "[" + kind + (isKeyValue ? " Entries]" : " Iterator]");
  const limit =
    ctx.options.maxArrayLength === null
      ? Infinity
      : (ctx.options.maxArrayLength ?? 100);
  const maxItems = Math.max(0, limit);
  const entries: string[] = [];
  const prevIndent = ctx.indentationLvl;
  ctx.indentationLvl += 2;
  try {
    if (isKeyValue) {
      const pairCount = Math.floor(rawItems.length / 2);
      const shown = Math.min(pairCount, maxItems);
      for (let i = 0; i < shown; i++) {
        const pair = [
          inspectValue(rawItems[i * 2], ctx, depth - 1),
          inspectValue(rawItems[i * 2 + 1], ctx, depth - 1),
        ];
        entries.push(reduceToSingleString(pair, "", ["[", "]"], ctx));
      }
      if (pairCount > shown) {
        entries.push(formatMore(pairCount - shown, "item"));
      }
    } else {
      const shown = Math.min(rawItems.length, maxItems);
      for (let i = 0; i < shown; i++) {
        entries.push(inspectValue(rawItems[i], ctx, depth - 1));
      }
      if (rawItems.length > shown) {
        entries.push(formatMore(rawItems.length - shown, "item"));
      }
    }
    const extra = collectOwnProperties(value, ctx, depth, false);
    for (const prop of extra) entries.push(prop);
  } finally {
    ctx.indentationLvl = prevIndent;
  }
  if (entries.length === 0) {
    return reduceToSingleString([""], prefix, ["{", "}"], ctx);
  }
  return reduceToSingleString(entries, prefix, ["{", "}"], ctx);
}

function inspectValue(value: unknown, ctx: Context, depth: number): string {
  if (typeof value === "string") {
    const max =
      ctx.options.maxStringLength === null
        ? value.length
        : (ctx.options.maxStringLength ?? 10000);
    if (max < 0) return ctx.stylize(quote(value), "string");
    if (value.length <= max) return ctx.stylize(quote(value), "string");
    const omitted = value.length - max;
    return (
      ctx.stylize(quote(value.slice(0, max)), "string") +
      "... " +
      omitted +
      " more character" +
      (omitted === 1 ? "" : "s")
    );
  }
  if (typeof value === "number")
    return ctx.stylize(
      formatNumber(value, ctx.options.numericSeparator === true),
      "number",
    );
  if (typeof value === "bigint")
    return ctx.stylize(
      formatBigInt(value, ctx.options.numericSeparator === true),
      "bigint",
    );
  if (typeof value === "boolean") return ctx.stylize(String(value), "boolean");
  if (typeof value === "symbol") return ctx.stylize(String(value), "symbol");
  if (value === null) return ctx.stylize("null", "null");
  if (value === undefined) return ctx.stylize("undefined", "undefined");
  if (
    (typeof value === "object" || typeof value === "function") &&
    checkIsProxy(value)
  ) {
    return formatProxy(value, ctx, depth);
  }
  if (typeof value === "function") return formatFunction(value, ctx, depth);
  if (typeof value !== "object") return String(value);

  if (ctx.seen.has(value)) {
    let id = ctx.cycles.get(value);
    if (id === undefined) {
      id = ctx.cycles.size + 1;
      ctx.cycles.set(value, id);
    }
    return ctx.stylize("[Circular *" + id + "]", "special");
  }

  if (ctx.options.customInspect !== false) {
    let custom: unknown;
    try {
      custom = Reflect.get(value, inspectSymbol);
    } catch {
      custom = undefined;
    }
    if (typeof custom === "function" && custom !== inspect) {
      ctx.seen.add(value);
      try {
        const result: unknown = Reflect.apply(custom, value, [
          depth,
          buildOptionsForCustom(ctx),
          inspect,
        ]);
        if (typeof result === "string") return result;
        if (result !== value) return inspectValue(result, ctx, depth);
      } finally {
        ctx.seen.delete(value);
      }
    }
  }

  if (checkIsBuffer(value)) return formatBuffer(value, ctx, depth);

  if (checkIsDate(value)) {
    const time = Date.prototype.getTime.call(value);
    const body = ctx.stylize(
      Number.isNaN(time)
        ? "Invalid Date"
        : Date.prototype.toISOString.call(value),
      "date",
    );
    const props = collectOwnProperties(value, ctx, depth, false);
    if (props.length === 0) return body;
    return reduceToSingleString(props, body, ["{", "}"], ctx);
  }

  if (checkIsRegExp(value)) {
    const body = ctx.stylize(RegExp.prototype.toString.call(value), "regexp");
    const props = collectOwnProperties(value, ctx, depth, false);
    if (props.length === 0) return body;
    return reduceToSingleString(props, body, ["{", "}"], ctx);
  }

  if (checkIsNativeError(value) || value instanceof Error) {
    ctx.seen.add(value);
    try {
      const rendered = formatError(value, ctx, depth);
      const cycle = ctx.cycles.get(value);
      return (cycle === undefined ? "" : "<ref *" + cycle + "> ") + rendered;
    } finally {
      ctx.seen.delete(value);
    }
  }

  if (checkIsBoxedPrimitive(value)) {
    const boxed = formatBoxedPrimitive(value, ctx, depth);
    if (boxed !== undefined) return boxed;
  }

  if (checkIsPromise(value)) {
    if (depth < 0) {
      const ctor = getConstructorName(value) ?? "Promise";
      return ctx.stylize("[" + ctor + "]", "special");
    }
    ctx.seen.add(value);
    try {
      const rendered = formatPromise(value, ctx, depth);
      const cycle = ctx.cycles.get(value);
      return (cycle === undefined ? "" : "<ref *" + cycle + "> ") + rendered;
    } finally {
      ctx.seen.delete(value);
    }
  }

  if (checkIsWeakMap(value)) {
    const ctor = getConstructorName(value) ?? "WeakMap";
    const tag = getStringTag(value);
    if (depth < 0) return ctx.stylize("[" + ctor + "]", "special");
    const prefix = getPrefix(ctor, tag, "Object").trimEnd();
    const props = collectOwnProperties(value, ctx, depth, false);
    const entries = [ctx.stylize("<items unknown>", "special"), ...props];
    return reduceToSingleString(entries, prefix, ["{", "}"], ctx);
  }

  if (checkIsWeakSet(value)) {
    const ctor = getConstructorName(value) ?? "WeakSet";
    const tag = getStringTag(value);
    if (depth < 0) return ctx.stylize("[" + ctor + "]", "special");
    const prefix = getPrefix(ctor, tag, "Object").trimEnd();
    const props = collectOwnProperties(value, ctx, depth, false);
    const entries = [ctx.stylize("<items unknown>", "special"), ...props];
    return reduceToSingleString(entries, prefix, ["{", "}"], ctx);
  }

  if (checkIsMapIterator(value)) {
    if (depth < 0) return ctx.stylize("[Object [Map Iterator]]", "special");
    ctx.seen.add(value);
    try {
      const rendered = formatCollectionIterator(value, "Map", ctx, depth);
      const cycle = ctx.cycles.get(value);
      return (cycle === undefined ? "" : "<ref *" + cycle + "> ") + rendered;
    } finally {
      ctx.seen.delete(value);
    }
  }
  if (checkIsSetIterator(value)) {
    if (depth < 0) return ctx.stylize("[Object [Set Iterator]]", "special");
    ctx.seen.add(value);
    try {
      const rendered = formatCollectionIterator(value, "Set", ctx, depth);
      const cycle = ctx.cycles.get(value);
      return (cycle === undefined ? "" : "<ref *" + cycle + "> ") + rendered;
    } finally {
      ctx.seen.delete(value);
    }
  }

  if (checkIsTypedArray(value)) {
    ctx.seen.add(value);
    try {
      const rendered = formatTypedArray(value, ctx, depth);
      const cycle = ctx.cycles.get(value);
      return (cycle === undefined ? "" : "<ref *" + cycle + "> ") + rendered;
    } finally {
      ctx.seen.delete(value);
    }
  }

  if (checkIsArrayBuffer(value)) {
    return formatArrayBuffer(value, ctx, depth, false);
  }
  if (checkIsSharedArrayBuffer(value)) {
    return formatArrayBuffer(value, ctx, depth, true);
  }
  if (checkIsDataView(value)) {
    return formatDataView(value, ctx, depth);
  }

  if (depth < 0) {
    if (Array.isArray(value)) {
      const ctor = getConstructorName(value);
      const tag = getStringTag(value);
      if (
        value.length === 0 &&
        ctor === "Array" &&
        (tag === undefined || tag === "Array") &&
        !hasVisibleOwnProperty(value, ctx, true)
      ) {
        return "[]";
      }
      return ctx.stylize(
        "[" + (ctor && ctor !== "Array" ? ctor : "Array") + "]",
        "special",
      );
    }
    if (checkIsMap(value)) {
      const ctor = getConstructorName(value);
      return ctx.stylize("[" + (ctor ?? "Map") + "]", "special");
    }
    if (checkIsSet(value)) {
      const ctor = getConstructorName(value);
      return ctx.stylize("[" + (ctor ?? "Set") + "]", "special");
    }
    const ctor = getConstructorName(value);
    const tag = getStringTag(value);
    if (
      ctor === "Object" &&
      (tag === undefined || tag === "Object") &&
      !hasVisibleOwnProperty(value, ctx, false)
    ) {
      return "{}";
    }
    return ctx.stylize("[" + (ctor ?? "Object") + "]", "special");
  }

  ctx.seen.add(value);
  try {
    const rendered = inspectObjectInner(value, ctx, depth);
    const cycle = ctx.cycles.get(value);
    return (cycle === undefined ? "" : "<ref *" + cycle + "> ") + rendered;
  } finally {
    ctx.seen.delete(value);
  }
}

function inspectObjectInner(
  value: object,
  ctx: Context,
  depth: number,
): string {
  const entries: string[] = [];
  let open = "{";
  let close = "}";
  let base = "";
  const limit =
    ctx.options.maxArrayLength === null
      ? Infinity
      : (ctx.options.maxArrayLength ?? 100);
  let skipArrayIndices = false;
  let groupNumericCount = 0;

  if (Array.isArray(value)) {
    const ctor = getConstructorName(value);
    const tag = getStringTag(value);
    const prefix =
      ctor !== "Array" || (tag !== undefined && tag !== "Array")
        ? getPrefix(ctor, tag, "Array", "(" + value.length + ")").trimEnd()
        : "";
    base = prefix;
    open = "[";
    close = "]";
    skipArrayIndices = true;
    let holes = 0;
    let allNumeric = true;
    let shown = 0;
    const prevIndent = ctx.indentationLvl;
    ctx.indentationLvl += 2;
    try {
      for (let i = 0; i < value.length && shown < limit; i++) {
        if (!Object.hasOwn(value, i)) {
          holes++;
          allNumeric = false;
          continue;
        }
        if (holes > 0) {
          entries.push(
            ctx.stylize(
              "<" + holes + " empty item" + (holes === 1 ? "" : "s") + ">",
              "undefined",
            ),
          );
          holes = 0;
        }
        const elem: unknown = value[i];
        if (typeof elem !== "number") allNumeric = false;
        entries.push(inspectValue(elem, ctx, depth - 1));
        shown++;
      }
    } finally {
      ctx.indentationLvl = prevIndent;
    }
    if (holes > 0) {
      entries.push(
        ctx.stylize(
          "<" + holes + " empty item" + (holes === 1 ? "" : "s") + ">",
          "undefined",
        ),
      );
    }
    if (value.length > Math.max(0, limit)) {
      entries.push(formatMore(value.length - Math.max(0, limit), "item"));
    }
    if (allNumeric && shown > 6) groupNumericCount = shown;
  } else if (checkIsMap(value)) {
    const ctor = getConstructorName(value);
    const tag = getStringTag(value);
    base = getPrefix(ctor, tag, "Map", "(" + value.size + ")").trimEnd();
    let shown = 0;
    const prevIndent = ctx.indentationLvl;
    ctx.indentationLvl += 2;
    try {
      for (const [key, item] of value) {
        if (shown >= limit) break;
        entries.push(
          inspectValue(key, ctx, depth - 1) +
            " => " +
            inspectValue(item, ctx, depth - 1),
        );
        shown++;
      }
    } finally {
      ctx.indentationLvl = prevIndent;
    }
    if (value.size > Math.max(0, limit)) {
      entries.push(formatMore(value.size - Math.max(0, limit), "item"));
    }
  } else if (checkIsSet(value)) {
    const ctor = getConstructorName(value);
    const tag = getStringTag(value);
    base = getPrefix(ctor, tag, "Set", "(" + value.size + ")").trimEnd();
    let shown = 0;
    const prevIndent = ctx.indentationLvl;
    ctx.indentationLvl += 2;
    try {
      for (const item of value) {
        if (shown >= limit) break;
        entries.push(inspectValue(item, ctx, depth - 1));
        shown++;
      }
    } finally {
      ctx.indentationLvl = prevIndent;
    }
    if (value.size > Math.max(0, limit)) {
      entries.push(formatMore(value.size - Math.max(0, limit), "item"));
    }
  } else {
    const ctor = getConstructorName(value);
    const tag = getStringTag(value);
    base = getPrefix(ctor, tag, "Object").trimEnd();
  }

  const prevIndent = ctx.indentationLvl;
  ctx.indentationLvl += 2;
  try {
    const extra = collectOwnProperties(value, ctx, depth, skipArrayIndices);
    for (const prop of extra) entries.push(prop);
  } finally {
    ctx.indentationLvl = prevIndent;
  }

  return reduceToSingleString(
    entries,
    base,
    [open, close],
    ctx,
    false,
    groupNumericCount,
  );
}

function inspectObject(
  value: unknown,
  options?: InspectOptions | boolean,
  depth?: number | null,
  colors?: boolean,
): string {
  const selected: InspectOptions = Object.assign(
    {},
    defaultOptions,
    typeof options === "boolean"
      ? {
          showHidden: options,
          depth: depth === undefined ? 2 : depth,
          colors: colors === true,
        }
      : options,
  );
  const compact = selected.compact ?? 3;
  const breakLength =
    selected.breakLength !== undefined
      ? selected.breakLength
      : compact === true
        ? Infinity
        : 80;
  const ctx: Context = {
    options: selected,
    stylize: selected.colors === true ? stylizeWithColor : stylizeNoColor,
    seen: new Set<object>(),
    cycles: new Map<object, number>(),
    breakLength,
    compact,
    indentationLvl: 0,
  };
  return inspectValue(
    value,
    ctx,
    selected.depth === null ? Infinity : (selected.depth ?? 2),
  );
}

export const inspect = Object.assign(inspectObject, {
  custom: inspectSymbol,
  defaultOptions,
  styles: inspectStyles,
  colors: inspectColors,
});

function hasCycle(value: unknown, seen: Set<object>): boolean {
  if (typeof value !== "object" || value === null) return false;
  if (seen.has(value)) return true;
  seen.add(value);
  try {
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return false;
    if (Array.isArray(value)) {
      const maxCheck = Math.min(value.length, 1000);
      for (let i = 0; i < maxCheck; i++) {
        if (hasCycle(value[i], seen)) return true;
      }
    } else {
      for (const key of Object.keys(value)) {
        if (hasCycle(Reflect.get(value, key), seen)) return true;
      }
    }
    return false;
  } finally {
    seen.delete(value);
  }
}

function shouldInspectForPercentS(value: object): boolean {
  let toStringFn: unknown;
  try {
    toStringFn = Reflect.get(value, "toString");
  } catch {
    return true;
  }
  if (typeof toStringFn !== "function") return true;
  return (
    toStringFn === Object.prototype.toString ||
    toStringFn === Array.prototype.toString ||
    toStringFn === Date.prototype.toString ||
    toStringFn === RegExp.prototype.toString ||
    toStringFn === Error.prototype.toString
  );
}

export function formatWithOptions(
  options: InspectOptions,
  first?: unknown,
  ...args: unknown[]
): string {
  if (options === null || typeof options !== "object")
    throw invalidArgument("inspectOptions", "of type object", options);
  if (arguments.length < 2) return "";
  if (typeof first !== "string")
    return [first, ...args]
      .map((item: unknown) =>
        typeof item === "string" ? item : inspect(item, options),
      )
      .join(" ");
  if (args.length === 0) return first;
  let text = "",
    index = 0;
  for (let i = 0; i < first.length; i++) {
    const char = first.charAt(i),
      directive = first.charAt(i + 1);
    if (char !== "%" || directive === "") {
      text += char;
      continue;
    }
    if (directive === "%") {
      text += "%";
      i++;
      continue;
    }
    if (index >= args.length || !"sdifjoOc".includes(directive)) {
      text += char;
      continue;
    }
    const value = args[index++];
    i++;
    if (directive === "c") continue;
    if (directive === "s") {
      if (typeof value === "object" && value !== null) {
        if (shouldInspectForPercentS(value)) {
          text += inspect(
            value,
            Object.assign({}, options, { depth: 0, colors: false, compact: 3 }),
          );
        } else {
          text += String(value);
        }
      } else if (typeof value === "bigint") {
        text += String(value) + "n";
      } else if (typeof value === "number") {
        text += Object.is(value, -0) ? "-0" : String(value);
      } else {
        text += String(value);
      }
    } else if (directive === "j") {
      try {
        text += String(JSON.stringify(value));
      } catch (error) {
        if (error instanceof TypeError && hasCycle(value, new Set<object>()))
          text += "[Circular]";
        else throw error;
      }
    } else if (directive === "O") text += inspect(value, options);
    else if (directive === "o")
      text += inspect(
        value,
        Object.assign({}, options, {
          showHidden: true,
          showProxy: true,
          depth: 4,
        }),
      );
    else if (typeof value === "symbol") text += "NaN";
    else if (typeof value === "bigint" && directive !== "f")
      text += String(value) + "n";
    else {
      const number =
        directive === "i"
          ? parseInt(String(value), 10)
          : directive === "f"
            ? parseFloat(String(value))
            : Number(value);
      text += Object.is(number, -0) ? "-0" : String(number);
    }
  }
  for (; index < args.length; index++) {
    const value = args[index];
    text += " " + (typeof value === "string" ? value : inspect(value, options));
  }
  return text;
}

export function format(first?: unknown, ...args: unknown[]): string {
  if (arguments.length === 0) return "";
  return formatWithOptions({}, first, ...args);
}
