type TintTextEncoder = TextEncoder;
type TintTextDecoder = TextDecoder;
type TintTextEncoderConstructor = typeof TextEncoder;
type TintTextDecoderConstructor = typeof TextDecoder;

declare module "node:util" {
  export type TextEncoder = TintTextEncoder;
  export type TextDecoder = TintTextDecoder;
  export const TextEncoder: TintTextEncoderConstructor;
  export const TextDecoder: TintTextDecoderConstructor;

  export interface InspectOptions {
    showHidden?: boolean;
    depth?: number | null;
    colors?: boolean;
    customInspect?: boolean;
    showProxy?: boolean;
    maxArrayLength?: number | null;
    maxStringLength?: number | null;
    breakLength?: number;
    compact?: boolean | number;
    sorted?: boolean | ((a: string, b: string) => number);
    getters?: boolean | "get" | "set";
    numericSeparator?: boolean;
  }
  export interface InspectOptionsStylized extends InspectOptions {
    stylize(text: string, styleType: string): string;
  }
  export interface Inspector {
    (value: unknown, options?: InspectOptions): string;
    (
      value: unknown,
      showHidden?: boolean,
      depth?: number | null,
      colors?: boolean,
    ): string;
    readonly custom: unique symbol;
    defaultOptions: InspectOptions;
    styles: Record<string, string | undefined>;
    colors: Record<string, [number, number] | undefined>;
  }
  export const inspect: Inspector;
  export function format(format?: unknown, ...args: unknown[]): string;
  export function formatWithOptions(
    options: InspectOptions,
    format?: unknown,
    ...args: unknown[]
  ): string;
  export function isDeepStrictEqual(
    actual: unknown,
    expected: unknown,
    options?: boolean | { skipPrototype?: boolean },
  ): boolean;
  export function isPartialDeepStrictEqual(
    actual: unknown,
    expected: unknown,
  ): boolean;
  export function toUSVString(value: unknown): string;
  export function stripVTControlCharacters(value: string): string;
  export function isArray(value: unknown): value is unknown[];
  export function inherits(
    constructor: Function,
    superConstructor: Function,
  ): void;

  export type ParseArgsOption =
    | {
        type: "boolean";
        short?: string;
        multiple?: boolean;
        default?: boolean | boolean[];
      }
    | {
        type: "string";
        short?: string;
        multiple?: boolean;
        default?: string | string[];
      };
  export interface ParseArgsConfig {
    args?: readonly string[];
    options?: Readonly<Record<string, ParseArgsOption>>;
    strict?: boolean;
    allowPositionals?: boolean;
    allowNegative?: boolean;
    tokens?: boolean;
  }
  export type ParseArgsToken =
    | {
        kind: "option";
        index: number;
        name: string;
        rawName: string;
        value: string | undefined;
        inlineValue: boolean | undefined;
      }
    | { kind: "positional"; index: number; value: string }
    | { kind: "option-terminator"; index: number };
  type OptionScalar<Option> = Option extends { type: "boolean" }
    ? boolean
    : string;
  type OptionValue<Option> = Option extends { multiple: true }
    ? OptionScalar<Option>[]
    : OptionScalar<Option>;
  type ParseValues<Config> = Config extends { options: infer Options }
    ? { [Key in keyof Options]: OptionValue<Options[Key]> | undefined }
    : Record<string, string | boolean | (string | boolean)[] | undefined>;
  export function parseArgs<
    const Config extends ParseArgsConfig = ParseArgsConfig,
  >(
    config?: Config,
  ): { values: ParseValues<Config>; positionals: string[] } & (Config extends {
    tokens: true;
  }
    ? { tokens: ParseArgsToken[] }
    : { tokens?: ParseArgsToken[] });
  export function parseEnv(value: string): Record<string, string>;

  export interface Promisify {
    <Args extends unknown[], Result>(
      fn: (...args: [...Args, (error: any, result: Result) => void]) => unknown,
    ): (...args: Args) => Promise<Result>;
    <Args extends unknown[]>(
      fn: (...args: [...Args, (error?: any) => void]) => unknown,
    ): (...args: Args) => Promise<void>;
    readonly custom: unique symbol;
  }
  export const promisify: Promisify;
  export function callbackify<Args extends unknown[], Result>(
    fn: (...args: Args) => PromiseLike<Result>,
  ): (
    ...args: [...Args, (error: Error | null, result?: Result) => void]
  ) => void;
  export function markPromiseAsHandled(promise: Promise<unknown>): void;
  export function aborted(signal: AbortSignal, resource: object): Promise<void>;

  export class MIMEParams implements Iterable<[string, string]> {
    delete(name: string): void;
    get(name: string): string | null;
    has(name: string): boolean;
    set(name: string, value: string): void;
    keys(): IterableIterator<string>;
    values(): IterableIterator<string>;
    entries(): IterableIterator<[string, string]>;
    [Symbol.iterator](): IterableIterator<[string, string]>;
    toString(): string;
  }
  export class MIMEType {
    constructor(input: string);
    type: string;
    subtype: string;
    readonly essence: string;
    readonly params: MIMEParams;
    toString(): string;
    toJSON(): string;
    static parse(input: string): MIMEType | null;
  }

  interface TypePredicates {
    isAnyArrayBuffer(value: unknown): value is ArrayBuffer | SharedArrayBuffer;
    isArrayBuffer(value: unknown): value is ArrayBuffer;
    isSharedArrayBuffer(value: unknown): value is SharedArrayBuffer;
    isArrayBufferView(value: unknown): value is ArrayBufferView;
    isArgumentsObject(value: unknown): value is IArguments;
    isAsyncFunction(
      value: unknown,
    ): value is (...args: any[]) => Promise<unknown>;
    isBoxedPrimitive(value: unknown): value is object;
    isDate(value: unknown): value is Date;
    isDataView(value: unknown): value is DataView;
    isMap(value: unknown): value is Map<unknown, unknown>;
    isNativeError(value: unknown): value is Error;
    isPromise(value: unknown): value is Promise<unknown>;
    isProxy(value: unknown): boolean;
    isRegExp(value: unknown): value is RegExp;
    isSet(value: unknown): value is Set<unknown>;
    isWeakMap(value: unknown): value is WeakMap<object, unknown>;
    isWeakSet(value: unknown): value is WeakSet<object>;
    isInt8Array(value: unknown): value is Int8Array;
    isUint8Array(value: unknown): value is Uint8Array;
    isUint8ClampedArray(value: unknown): value is Uint8ClampedArray;
    isInt16Array(value: unknown): value is Int16Array;
    isUint16Array(value: unknown): value is Uint16Array;
    isInt32Array(value: unknown): value is Int32Array;
    isUint32Array(value: unknown): value is Uint32Array;
    isFloat16Array(value: unknown): value is Float16Array;
    isFloat32Array(value: unknown): value is Float32Array;
    isFloat64Array(value: unknown): value is Float64Array;
    isBigInt64Array(value: unknown): value is BigInt64Array;
    isBigUint64Array(value: unknown): value is BigUint64Array;
    isTypedArray(value: unknown): value is Exclude<ArrayBufferView, DataView>;
  }
  type OtherPredicates =
    | "isBigIntObject"
    | "isBooleanObject"
    | "isGeneratorFunction"
    | "isGeneratorObject"
    | "isCryptoKey"
    | "isKeyObject"
    | "isMapIterator"
    | "isModuleNamespaceObject"
    | "isNumberObject"
    | "isSetIterator"
    | "isStringObject"
    | "isSymbolObject";
  export type UtilTypes = TypePredicates &
    Record<OtherPredicates, (value: unknown) => boolean>;
  export const types: UtilTypes;
  export interface DebugLogger {
    (msg: string, ...args: unknown[]): void;
    readonly enabled: boolean;
  }
  export function deprecate<T extends Function>(
    fn: T,
    msg: string,
    code?: string,
  ): T;
  export function debuglog(
    section: string,
    callback?: (fn: DebugLogger) => void,
  ): DebugLogger;
  export const debug: typeof debuglog;
  export function getSystemErrorName(err: number): string;
  export function getSystemErrorMessage(err: number): string;
  export function getSystemErrorMap(): Map<number, [string, string]>;
  export type DiffEntry = [-1 | 0 | 1, string];
  export function diff(
    actual: string | readonly string[],
    expected: string | readonly string[],
  ): DiffEntry[];
  export interface CallSiteObject {
    readonly functionName: string;
    readonly scriptId: string;
    readonly scriptName: string;
    readonly lineNumber: number;
    readonly columnNumber: number;
    readonly column: number;
  }
  export interface CallSitesOptions {
    readonly sourceMap?: boolean;
  }
  export function getCallSites(
    frameCount?: number,
    options?: CallSitesOptions,
  ): CallSiteObject[];
  export function getCallSites(options?: CallSitesOptions): CallSiteObject[];
  export function transferableAbortSignal(signal: AbortSignal): AbortSignal;
  export function transferableAbortController(): AbortController;

  export function styleText(
    style: string | readonly string[],
    value: string,
    options?: {
      validateStream?: boolean;
      stream?: { isTTY?: boolean; hasColors?(): boolean };
    },
  ): string;

  const util: {
    aborted: typeof aborted;
    callbackify: typeof callbackify;
    debug: typeof debug;
    debuglog: typeof debuglog;
    deprecate: typeof deprecate;
    diff: typeof diff;
    format: typeof format;
    formatWithOptions: typeof formatWithOptions;
    getCallSites: typeof getCallSites;
    getSystemErrorMap: typeof getSystemErrorMap;
    getSystemErrorMessage: typeof getSystemErrorMessage;
    getSystemErrorName: typeof getSystemErrorName;
    inherits: typeof inherits;
    inspect: typeof inspect;
    isArray: typeof isArray;
    isDeepStrictEqual: typeof isDeepStrictEqual;
    isPartialDeepStrictEqual: typeof isPartialDeepStrictEqual;
    markPromiseAsHandled: typeof markPromiseAsHandled;
    MIMEParams: typeof MIMEParams;
    MIMEType: typeof MIMEType;
    parseArgs: typeof parseArgs;
    parseEnv: typeof parseEnv;
    promisify: typeof promisify;
    stripVTControlCharacters: typeof stripVTControlCharacters;
    styleText: typeof styleText;
    TextEncoder: typeof TextEncoder;
    TextDecoder: typeof TextDecoder;
    toUSVString: typeof toUSVString;
    transferableAbortController: typeof transferableAbortController;
    transferableAbortSignal: typeof transferableAbortSignal;
    types: typeof types;
  };
  export default util;
}

declare module "node:util/types" {
  import type { UtilTypes } from "node:util";
  export function isAnyArrayBuffer(
    value: unknown,
  ): value is ArrayBuffer | SharedArrayBuffer;
  export function isArgumentsObject(value: unknown): value is IArguments;
  export function isArrayBuffer(value: unknown): value is ArrayBuffer;
  export function isArrayBufferView(value: unknown): value is ArrayBufferView;
  export function isAsyncFunction(
    value: unknown,
  ): value is (...args: any[]) => Promise<unknown>;
  export function isBigInt64Array(value: unknown): value is BigInt64Array;
  export function isBigIntObject(value: unknown): boolean;
  export function isBigUint64Array(value: unknown): value is BigUint64Array;
  export function isBooleanObject(value: unknown): boolean;
  export function isBoxedPrimitive(value: unknown): value is object;
  export function isDataView(value: unknown): value is DataView;
  export function isDate(value: unknown): value is Date;
  export function isFloat16Array(value: unknown): value is Float16Array;
  export function isFloat32Array(value: unknown): value is Float32Array;
  export function isFloat64Array(value: unknown): value is Float64Array;
  export function isGeneratorFunction(value: unknown): boolean;
  export function isGeneratorObject(value: unknown): boolean;
  export function isInt8Array(value: unknown): value is Int8Array;
  export function isInt16Array(value: unknown): value is Int16Array;
  export function isInt32Array(value: unknown): value is Int32Array;
  export function isMap(value: unknown): value is Map<unknown, unknown>;
  export function isMapIterator(value: unknown): boolean;
  export function isModuleNamespaceObject(value: unknown): boolean;
  export function isNativeError(value: unknown): value is Error;
  export function isNumberObject(value: unknown): boolean;
  export function isPromise(value: unknown): value is Promise<unknown>;
  export function isProxy(value: unknown): boolean;
  export function isRegExp(value: unknown): value is RegExp;
  export function isSet(value: unknown): value is Set<unknown>;
  export function isSetIterator(value: unknown): boolean;
  export function isSharedArrayBuffer(
    value: unknown,
  ): value is SharedArrayBuffer;
  export function isStringObject(value: unknown): boolean;
  export function isSymbolObject(value: unknown): boolean;
  export function isTypedArray(
    value: unknown,
  ): value is Exclude<ArrayBufferView, DataView>;
  export function isUint8Array(value: unknown): value is Uint8Array;
  export function isUint8ClampedArray(
    value: unknown,
  ): value is Uint8ClampedArray;
  export function isUint16Array(value: unknown): value is Uint16Array;
  export function isUint32Array(value: unknown): value is Uint32Array;
  export function isWeakMap(value: unknown): value is WeakMap<object, unknown>;
  export function isWeakSet(value: unknown): value is WeakSet<object>;
  const types: UtilTypes;
  export default types;
}
