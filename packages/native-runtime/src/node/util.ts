import bufferModule, { Buffer } from "node:buffer";
import types from "node:util/types";
import { codedError, invalidArgument, outOfRange } from "./coded-errors.ts";
import { deepCompare } from "./value-comparison.ts";
import {
  format,
  formatWithOptions,
  inspect,
  registerInspectHooks,
} from "./util-inspect.ts";
import { parseArgs, parseEnv } from "./util-args.ts";
import {
  aborted,
  callbackify,
  markPromiseAsHandled,
  promisify,
} from "./util-promise.ts";
import { MIMEParams, MIMEType } from "./util-mime.ts";
import process from "./process.ts";
import { readEnvironmentText, terminal } from "./posix-process.ts";
import { Stream } from "./stream.ts";
import { ReadableStream, WritableStream } from "./stream-web-core.ts";

let fallbackEnv: Record<string, string | undefined> | undefined;
function getProcessEnv(): Record<string, string | undefined> {
  const existing: unknown = Reflect.get(process, "env");
  if (typeof existing === "object" && existing !== null) {
    const out: Record<string, string | undefined> = {};
    for (const key of Object.keys(existing)) {
      const val: unknown = Reflect.get(existing, key);
      if (typeof val === "string") out[key] = val;
    }
    return out;
  }
  if (fallbackEnv === undefined) {
    const parsed: Record<string, string | undefined> = {};
    const raw = readEnvironmentText();
    if (raw.length > 0) {
      for (const entry of raw.split("\0")) {
        const eq = entry.indexOf("=");
        if (eq > 0) parsed[entry.slice(0, eq)] = entry.slice(eq + 1);
      }
    }
    fallbackEnv = parsed;
  }
  return fallbackEnv;
}

function writeStderr(line: string): void {
  const stderr: unknown = Reflect.get(process, "stderr");
  if (typeof stderr === "object" && stderr !== null) {
    const write: unknown = Reflect.get(stderr, "write");
    if (typeof write === "function") {
      Reflect.apply(write, stderr, [line]);
      return;
    }
  }
  console.error(line.endsWith("\n") ? line.slice(0, -1) : line);
}

registerInspectHooks({
  types,
  isBuffer(value: unknown): value is Uint8Array {
    return Buffer.isBuffer(value);
  },
  inspectMaxBytes(): number {
    return bufferModule.INSPECT_MAX_BYTES;
  },
});

export {
  aborted,
  callbackify,
  format,
  formatWithOptions,
  inspect,
  markPromiseAsHandled,
  MIMEParams,
  MIMEType,
  parseArgs,
  parseEnv,
  promisify,
  types,
};
const Encoder = TextEncoder;
const Decoder = TextDecoder;
export { Encoder as TextEncoder, Decoder as TextDecoder };

interface DeepOptions {
  readonly skipPrototype?: boolean;
}
export function isDeepStrictEqual(
  actual: unknown,
  expected: unknown,
  options?: boolean | DeepOptions,
): boolean {
  return deepCompare(
    actual,
    expected,
    "strict",
    typeof options === "boolean" ? options : options?.skipPrototype === true,
  );
}
export function isPartialDeepStrictEqual(
  actual: unknown,
  expected: unknown,
): boolean {
  return deepCompare(actual, expected, "partial");
}
export function toUSVString(value: unknown): string {
  if (typeof value === "symbol")
    throw new TypeError("Cannot convert a Symbol value to a string");
  return String(value).toWellFormed();
}

export function inherits(
  constructor: Function,
  superConstructor: Function,
): void {
  if (typeof constructor !== "function")
    throw invalidArgument("ctor", "of type function", constructor);
  if (typeof superConstructor !== "function")
    throw invalidArgument("superCtor", "of type function", superConstructor);
  const prototype: unknown = Reflect.get(superConstructor, "prototype");
  const child: unknown = Reflect.get(constructor, "prototype");
  if (typeof prototype !== "object" || prototype === null)
    throw invalidArgument("superCtor.prototype", "of type object", prototype);
  if (typeof child !== "object" || child === null)
    throw invalidArgument("ctor.prototype", "of type object", child);
  Object.defineProperty(constructor, "super_", {
    value: superConstructor,
    writable: true,
    configurable: true,
  });
  Object.setPrototypeOf(child, prototype);
}

export const isArray = Array.isArray;

const emittedDeprecationCodes = new Set<string>();
let printedDeprecationTraceHint = false;

export function deprecate(fn: Function, msg: string, code?: string): Function {
  if (typeof fn !== "function")
    throw invalidArgument("fn", "of type function", fn);
  if (typeof msg !== "string")
    throw invalidArgument("msg", "of type string", msg);
  if (code !== undefined && typeof code !== "string")
    throw invalidArgument("code", "of type string", code);

  if (Reflect.get(process, "noDeprecation") === true) return fn;

  let warned = false;
  function deprecated(this: unknown, ...args: unknown[]): unknown {
    if (Reflect.get(process, "noDeprecation") !== true) {
      const shouldWarn =
        code !== undefined ? !emittedDeprecationCodes.has(code) : !warned;
      if (shouldWarn) {
        if (code !== undefined) emittedDeprecationCodes.add(code);
        warned = true;
        if (Reflect.get(process, "throwDeprecation") === true) {
          const err = new Error(msg);
          err.name = "DeprecationWarning";
          if (code !== undefined) Object.assign(err, { code });
          throw err;
        }
        const emitWarning: unknown = Reflect.get(process, "emitWarning");
        if (typeof emitWarning === "function") {
          Reflect.apply(emitWarning, process, [
            msg,
            "DeprecationWarning",
            code,
          ]);
        } else {
          const codeTag = code !== undefined ? "[" + code + "] " : "";
          let line =
            "(node:" +
            process.pid +
            ") " +
            codeTag +
            "DeprecationWarning: " +
            msg +
            "\n";
          if (!printedDeprecationTraceHint) {
            printedDeprecationTraceHint = true;
            line +=
              "(Use `node --trace-deprecation ...` to show where the warning was created)\n";
          }
          writeStderr(line);
        }
      }
    }
    if (new.target) {
      return Reflect.construct(fn, args, new.target);
    }
    return Reflect.apply(fn, this, args);
  }

  Object.setPrototypeOf(deprecated, fn);
  if (Reflect.get(fn, "prototype") !== undefined) {
    deprecated.prototype = Reflect.get(fn, "prototype");
  }
  return deprecated;
}

export interface DebugLogger {
  (msg?: unknown, ...args: unknown[]): void;
  readonly enabled: boolean;
}

function escapeRegExp(text: string): string {
  return text.replace(/[|\\{}()[\]^$+?.]/gu, "\\$&");
}

function isDebugSectionEnabled(section: string): boolean {
  const raw = getProcessEnv().NODE_DEBUG;
  if (typeof raw !== "string" || raw.length === 0) return false;
  const upper = section.toUpperCase();
  for (const token of raw.split(",")) {
    const trimmed = token.trim();
    if (trimmed.length === 0) continue;
    const regexText = "^" + escapeRegExp(trimmed).split("*").join(".*") + "$";
    if (new RegExp(regexText, "i").test(upper)) return true;
  }
  return false;
}

export function debuglog(
  section: string,
  callback?: (fn: DebugLogger) => void,
): DebugLogger {
  if (typeof section !== "string")
    throw invalidArgument("set", "of type string", section);
  if (callback !== undefined && typeof callback !== "function")
    throw invalidArgument("cb", "of type function", callback);
  const upper = section.toUpperCase();
  const enabled = isDebugSectionEnabled(upper);
  let initialized = false;
  const activeFn: (...args: unknown[]) => void = enabled
    ? (...args: unknown[]): void => {
        const text = format(...args);
        writeStderr(upper + " " + process.pid + ": " + text + "\n");
      }
    : (): void => {};

  function debugImpl(...args: unknown[]): void {
    if (!initialized) {
      initialized = true;
      if (callback !== undefined) callback(logger);
    }
    activeFn(...args);
  }
  const logger: DebugLogger = Object.assign(debugImpl, { enabled });
  Object.defineProperty(logger, "enabled", {
    get(): boolean {
      return enabled;
    },
    enumerable: true,
    configurable: true,
  });
  return logger;
}
export const debug = debuglog;

interface SystemErrorSpec {
  readonly darwin: number;
  readonly linux: number;
  readonly code: string;
  readonly message: string;
}

// libuv negative system error table matching Node 26.13.1 getSystemErrorMap on Darwin and Linux.
const systemErrorSpecs: readonly SystemErrorSpec[] = [
  { darwin: -7, linux: -7, code: "E2BIG", message: "argument list too long" },
  { darwin: -13, linux: -13, code: "EACCES", message: "permission denied" },
  {
    darwin: -48,
    linux: -98,
    code: "EADDRINUSE",
    message: "address already in use",
  },
  {
    darwin: -49,
    linux: -99,
    code: "EADDRNOTAVAIL",
    message: "address not available",
  },
  {
    darwin: -47,
    linux: -97,
    code: "EAFNOSUPPORT",
    message: "address family not supported",
  },
  {
    darwin: -35,
    linux: -11,
    code: "EAGAIN",
    message: "resource temporarily unavailable",
  },
  {
    darwin: -3000,
    linux: -3000,
    code: "EAI_ADDRFAMILY",
    message: "address family not supported",
  },
  {
    darwin: -3001,
    linux: -3001,
    code: "EAI_AGAIN",
    message: "temporary failure",
  },
  {
    darwin: -3002,
    linux: -3002,
    code: "EAI_BADFLAGS",
    message: "bad ai_flags value",
  },
  {
    darwin: -3013,
    linux: -3013,
    code: "EAI_BADHINTS",
    message: "invalid value for hints",
  },
  {
    darwin: -3003,
    linux: -3003,
    code: "EAI_CANCELED",
    message: "request canceled",
  },
  {
    darwin: -3004,
    linux: -3004,
    code: "EAI_FAIL",
    message: "permanent failure",
  },
  {
    darwin: -3005,
    linux: -3005,
    code: "EAI_FAMILY",
    message: "ai_family not supported",
  },
  { darwin: -3006, linux: -3006, code: "EAI_MEMORY", message: "out of memory" },
  { darwin: -3007, linux: -3007, code: "EAI_NODATA", message: "no address" },
  {
    darwin: -3008,
    linux: -3008,
    code: "EAI_NONAME",
    message: "unknown node or service",
  },
  {
    darwin: -3009,
    linux: -3009,
    code: "EAI_OVERFLOW",
    message: "argument buffer overflow",
  },
  {
    darwin: -3014,
    linux: -3014,
    code: "EAI_PROTOCOL",
    message: "resolved protocol is unknown",
  },
  {
    darwin: -3010,
    linux: -3010,
    code: "EAI_SERVICE",
    message: "service not available for socket type",
  },
  {
    darwin: -3011,
    linux: -3011,
    code: "EAI_SOCKTYPE",
    message: "socket type not supported",
  },
  {
    darwin: -37,
    linux: -114,
    code: "EALREADY",
    message: "connection already in progress",
  },
  { darwin: -9, linux: -9, code: "EBADF", message: "bad file descriptor" },
  {
    darwin: -16,
    linux: -16,
    code: "EBUSY",
    message: "resource busy or locked",
  },
  {
    darwin: -89,
    linux: -125,
    code: "ECANCELED",
    message: "operation canceled",
  },
  {
    darwin: -4080,
    linux: -4080,
    code: "ECHARSET",
    message: "invalid Unicode character",
  },
  {
    darwin: -53,
    linux: -103,
    code: "ECONNABORTED",
    message: "software caused connection abort",
  },
  {
    darwin: -61,
    linux: -111,
    code: "ECONNREFUSED",
    message: "connection refused",
  },
  {
    darwin: -54,
    linux: -104,
    code: "ECONNRESET",
    message: "connection reset by peer",
  },
  {
    darwin: -39,
    linux: -89,
    code: "EDESTADDRREQ",
    message: "destination address required",
  },
  { darwin: -17, linux: -17, code: "EEXIST", message: "file already exists" },
  {
    darwin: -14,
    linux: -14,
    code: "EFAULT",
    message: "bad address in system call argument",
  },
  { darwin: -27, linux: -27, code: "EFBIG", message: "file too large" },
  {
    darwin: -65,
    linux: -113,
    code: "EHOSTUNREACH",
    message: "host is unreachable",
  },
  { darwin: -4, linux: -4, code: "EINTR", message: "interrupted system call" },
  { darwin: -22, linux: -22, code: "EINVAL", message: "invalid argument" },
  { darwin: -5, linux: -5, code: "EIO", message: "i/o error" },
  {
    darwin: -56,
    linux: -106,
    code: "EISCONN",
    message: "socket is already connected",
  },
  {
    darwin: -21,
    linux: -21,
    code: "EISDIR",
    message: "illegal operation on a directory",
  },
  {
    darwin: -62,
    linux: -40,
    code: "ELOOP",
    message: "too many symbolic links encountered",
  },
  { darwin: -24, linux: -24, code: "EMFILE", message: "too many open files" },
  { darwin: -40, linux: -90, code: "EMSGSIZE", message: "message too long" },
  { darwin: -63, linux: -36, code: "ENAMETOOLONG", message: "name too long" },
  { darwin: -50, linux: -100, code: "ENETDOWN", message: "network is down" },
  {
    darwin: -51,
    linux: -101,
    code: "ENETUNREACH",
    message: "network is unreachable",
  },
  { darwin: -23, linux: -23, code: "ENFILE", message: "file table overflow" },
  {
    darwin: -55,
    linux: -105,
    code: "ENOBUFS",
    message: "no buffer space available",
  },
  { darwin: -19, linux: -19, code: "ENODEV", message: "no such device" },
  {
    darwin: -2,
    linux: -2,
    code: "ENOENT",
    message: "no such file or directory",
  },
  { darwin: -12, linux: -12, code: "ENOMEM", message: "not enough memory" },
  {
    darwin: -4056,
    linux: -64,
    code: "ENONET",
    message: "machine is not on the network",
  },
  {
    darwin: -42,
    linux: -92,
    code: "ENOPROTOOPT",
    message: "protocol not available",
  },
  {
    darwin: -28,
    linux: -28,
    code: "ENOSPC",
    message: "no space left on device",
  },
  {
    darwin: -78,
    linux: -38,
    code: "ENOSYS",
    message: "function not implemented",
  },
  {
    darwin: -57,
    linux: -107,
    code: "ENOTCONN",
    message: "socket is not connected",
  },
  { darwin: -20, linux: -20, code: "ENOTDIR", message: "not a directory" },
  {
    darwin: -66,
    linux: -39,
    code: "ENOTEMPTY",
    message: "directory not empty",
  },
  {
    darwin: -38,
    linux: -88,
    code: "ENOTSOCK",
    message: "socket operation on non-socket",
  },
  {
    darwin: -45,
    linux: -95,
    code: "ENOTSUP",
    message: "operation not supported on socket",
  },
  {
    darwin: -84,
    linux: -75,
    code: "EOVERFLOW",
    message: "value too large for defined data type",
  },
  { darwin: -1, linux: -1, code: "EPERM", message: "operation not permitted" },
  { darwin: -32, linux: -32, code: "EPIPE", message: "broken pipe" },
  { darwin: -100, linux: -71, code: "EPROTO", message: "protocol error" },
  {
    darwin: -43,
    linux: -93,
    code: "EPROTONOSUPPORT",
    message: "protocol not supported",
  },
  {
    darwin: -41,
    linux: -91,
    code: "EPROTOTYPE",
    message: "protocol wrong type for socket",
  },
  { darwin: -34, linux: -34, code: "ERANGE", message: "result too large" },
  { darwin: -30, linux: -30, code: "EROFS", message: "read-only file system" },
  {
    darwin: -58,
    linux: -108,
    code: "ESHUTDOWN",
    message: "cannot send after transport endpoint shutdown",
  },
  { darwin: -29, linux: -29, code: "ESPIPE", message: "invalid seek" },
  { darwin: -3, linux: -3, code: "ESRCH", message: "no such process" },
  {
    darwin: -60,
    linux: -110,
    code: "ETIMEDOUT",
    message: "connection timed out",
  },
  { darwin: -26, linux: -26, code: "ETXTBSY", message: "text file is busy" },
  {
    darwin: -18,
    linux: -18,
    code: "EXDEV",
    message: "cross-device link not permitted",
  },
  { darwin: -4094, linux: -4094, code: "UNKNOWN", message: "unknown error" },
  { darwin: -4095, linux: -4095, code: "EOF", message: "end of file" },
  {
    darwin: -6,
    linux: -6,
    code: "ENXIO",
    message: "no such device or address",
  },
  { darwin: -31, linux: -31, code: "EMLINK", message: "too many links" },
  { darwin: -64, linux: -112, code: "EHOSTDOWN", message: "host is down" },
  {
    darwin: -4030,
    linux: -121,
    code: "EREMOTEIO",
    message: "remote I/O error",
  },
  {
    darwin: -25,
    linux: -25,
    code: "ENOTTY",
    message: "inappropriate ioctl for device",
  },
  {
    darwin: -79,
    linux: -4028,
    code: "EFTYPE",
    message: "inappropriate file type or format",
  },
  { darwin: -92, linux: -84, code: "EILSEQ", message: "illegal byte sequence" },
  {
    darwin: -44,
    linux: -94,
    code: "ESOCKTNOSUPPORT",
    message: "socket type not supported",
  },
  { darwin: -96, linux: -61, code: "ENODATA", message: "no data available" },
  {
    darwin: -4023,
    linux: -49,
    code: "EUNATCH",
    message: "protocol driver not attached",
  },
  { darwin: -8, linux: -8, code: "ENOEXEC", message: "exec format error" },
];

let cachedErrorMap: Map<number, [string, string]> | undefined;
function systemErrorLookup(): Map<number, [string, string]> {
  if (cachedErrorMap !== undefined) return cachedErrorMap;
  const linux = process.platform === "linux";
  const map = new Map<number, [string, string]>();
  for (const spec of systemErrorSpecs) {
    if (spec === undefined) continue;
    const key = linux ? spec.linux : spec.darwin;
    map.set(key, [spec.code, spec.message]);
  }
  cachedErrorMap = map;
  return map;
}

function validateSystemErrorCode(err: unknown): number {
  if (typeof err !== "number")
    throw invalidArgument("err", "of type number", err);
  if (!Number.isSafeInteger(err) || err >= 0)
    throw outOfRange("err", "a negative integer", err);
  return err;
}

export function getSystemErrorName(err: number): string {
  const code = validateSystemErrorCode(err);
  const entry = systemErrorLookup().get(code);
  return entry !== undefined ? entry[0] : "Unknown system error " + code;
}

export function getSystemErrorMessage(err: number): string {
  const code = validateSystemErrorCode(err);
  const entry = systemErrorLookup().get(code);
  return entry !== undefined ? entry[1] : "Unknown system error " + code;
}

export function getSystemErrorMap(): Map<number, [string, string]> {
  const copy = new Map<number, [string, string]>();
  for (const [key, value] of systemErrorLookup()) {
    copy.set(key, [value[0], value[1]]);
  }
  return copy;
}

export type DiffEntry = [-1 | 0 | 1, string];

export function diff(
  actual: string | readonly string[],
  expected: string | readonly string[],
): DiffEntry[] {
  const a =
    typeof actual === "string"
      ? Array.from(actual)
      : Array.isArray(actual)
        ? actual
        : undefined;
  if (a === undefined)
    throw invalidArgument(
      "actual",
      "of type string or an instance of Array",
      actual,
    );
  const b =
    typeof expected === "string"
      ? Array.from(expected)
      : Array.isArray(expected)
        ? expected
        : undefined;
  if (b === undefined)
    throw invalidArgument(
      "expected",
      "of type string or an instance of Array",
      expected,
    );

  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((item) => [-1, item]);
  if (m === 0) return a.map((item) => [1, item]);

  // Trim common prefix and suffix to keep DP minimal on typical inputs.
  let start = 0;
  while (start < n && start < m && Object.is(a[start], b[start])) start++;
  let endA = n;
  let endB = m;
  while (endA > start && endB > start && Object.is(a[endA - 1], b[endB - 1])) {
    endA--;
    endB--;
  }

  const out: DiffEntry[] = [];
  for (let i = 0; i < start; i++) {
    const item = a[i];
    if (item !== undefined) out.push([0, item]);
  }

  const lenA = endA - start;
  const lenB = endB - start;
  if (lenA === 0) {
    for (let j = start; j < endB; j++) {
      const item = b[j];
      if (item !== undefined) out.push([-1, item]);
    }
  } else if (lenB === 0) {
    for (let i = start; i < endA; i++) {
      const item = a[i];
      if (item !== undefined) out.push([1, item]);
    }
  } else {
    const stride = lenB + 1;
    const dp = new Int32Array((lenA + 1) * stride);
    for (let i = lenA - 1; i >= 0; i--) {
      for (let j = lenB - 1; j >= 0; j--) {
        if (Object.is(a[start + i], b[start + j])) {
          dp[i * stride + j] = (dp[(i + 1) * stride + (j + 1)] ?? 0) + 1;
        } else {
          const down = dp[(i + 1) * stride + j] ?? 0;
          const right = dp[i * stride + (j + 1)] ?? 0;
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < lenA && j < lenB) {
      const left = a[start + i];
      const right = b[start + j];
      if (Object.is(left, right)) {
        if (left !== undefined) out.push([0, left]);
        i++;
        j++;
      } else if (
        (dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + (j + 1)] ?? 0)
      ) {
        if (left !== undefined) out.push([1, left]);
        i++;
      } else {
        if (right !== undefined) out.push([-1, right]);
        j++;
      }
    }
    while (i < lenA) {
      const item = a[start + i++];
      if (item !== undefined) out.push([1, item]);
    }
    while (j < lenB) {
      const item = b[start + j++];
      if (item !== undefined) out.push([-1, item]);
    }
  }

  for (let i = endA; i < n; i++) {
    const item = a[i];
    if (item !== undefined) out.push([0, item]);
  }
  return out;
}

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
  frameCountOrOptions?: number | CallSitesOptions,
  options?: CallSitesOptions,
): CallSiteObject[] {
  let frameCount = 10;
  let opts = options;
  if (typeof frameCountOrOptions === "number") {
    if (
      !Number.isInteger(frameCountOrOptions) ||
      frameCountOrOptions < 0 ||
      frameCountOrOptions > 200
    )
      throw outOfRange(
        "frameCount",
        "an integer between 0 and 200",
        frameCountOrOptions,
      );
    frameCount = frameCountOrOptions;
  } else if (
    typeof frameCountOrOptions === "object" &&
    frameCountOrOptions !== null
  ) {
    opts = frameCountOrOptions;
  } else if (frameCountOrOptions !== undefined) {
    throw invalidArgument(
      "frameCount",
      "of type number or object",
      frameCountOrOptions,
    );
  }
  if (opts !== undefined && (typeof opts !== "object" || opts === null))
    throw invalidArgument("options", "of type object", opts);

  const stack = new Error().stack ?? "";
  const lines = stack.split("\n");
  const sites: CallSiteObject[] = [];
  for (let i = 1; i < lines.length && sites.length < frameCount; i++) {
    const line = (lines[i] ?? "").trim();
    if (!line.startsWith("at ")) continue;
    // Skip getCallSites itself when present as the first frame.
    if (sites.length === 0 && line.includes("getCallSites")) continue;
    const body = line.slice(3);
    let functionName = "";
    let loc = body;
    const paren = body.lastIndexOf("(");
    if (paren >= 0 && body.endsWith(")")) {
      functionName = body.slice(0, paren).trim();
      loc = body.slice(paren + 1, -1);
    }
    let scriptName = loc;
    let lineNumber = 0;
    let columnNumber = 0;
    const lastColon = loc.lastIndexOf(":");
    if (lastColon > 0) {
      const colVal = Number(loc.slice(lastColon + 1));
      const prevColon = loc.lastIndexOf(":", lastColon - 1);
      if (prevColon > 0 && Number.isInteger(colVal)) {
        const lineVal = Number(loc.slice(prevColon + 1, lastColon));
        if (Number.isInteger(lineVal)) {
          scriptName = loc.slice(0, prevColon);
          lineNumber = lineVal;
          columnNumber = colVal;
        }
      }
    }
    const site: CallSiteObject = Object.assign(Object.create(null), {
      functionName,
      scriptId: "",
      scriptName,
      lineNumber,
      columnNumber,
      column: columnNumber,
    });
    sites.push(site);
  }
  return sites;
}

export function transferableAbortSignal(signal: AbortSignal): AbortSignal {
  if (!(signal instanceof AbortSignal))
    throw invalidArgument("signal", "an instance of AbortSignal", signal);
  return signal;
}

export function transferableAbortController(): AbortController {
  return new AbortController();
}

export function stripVTControlCharacters(value: string): string {
  if (typeof value !== "string")
    throw invalidArgument("str", "of type string", value);
  let result = "";
  for (let i = 0; i < value.length; i++) {
    const char = value.charCodeAt(i);
    if (char !== 27 && char !== 155) {
      result += value.charAt(i);
      continue;
    }
    const next = value.charAt(i + 1);
    if (char === 155 || next === "[") {
      let end = i + (char === 155 ? 1 : 2);
      while (
        end < value.length &&
        value.charCodeAt(end) >= 32 &&
        value.charCodeAt(end) <= 63
      )
        end++;
      if (value.charCodeAt(end) >= 64 && value.charCodeAt(end) <= 126) {
        i = end;
        continue;
      }
    } else if (next === "]") {
      let end = i + 2;
      while (
        end < value.length &&
        value.charCodeAt(end) !== 7 &&
        value.charCodeAt(end) !== 156 &&
        value.slice(end, end + 2) !== "\u001b\\"
      )
        end++;
      if (end < value.length) {
        i = end + (value.charCodeAt(end) === 27 ? 1 : 0);
        continue;
      }
    } else if (
      next.length !== 0 &&
      next.charCodeAt(0) >= 64 &&
      next.charCodeAt(0) <= 95
    ) {
      i++;
      continue;
    }
    result += value.charAt(i);
  }
  return result;
}

const terminalStyles: Record<string, readonly number[] | undefined> =
  Object.assign(Object.create(null), {
    reset: [0, 0],
    bold: [1, 22],
    dim: [2, 22],
    italic: [3, 23],
    underline: [4, 24],
    blink: [5, 25],
    inverse: [7, 27],
    hidden: [8, 28],
    strikethrough: [9, 29],
    doubleunderline: [21, 24],
    black: [30, 39],
    red: [31, 39],
    green: [32, 39],
    yellow: [33, 39],
    blue: [34, 39],
    magenta: [35, 39],
    cyan: [36, 39],
    white: [37, 39],
    bgBlack: [40, 49],
    bgRed: [41, 49],
    bgGreen: [42, 49],
    bgYellow: [43, 49],
    bgBlue: [44, 49],
    bgMagenta: [45, 49],
    bgCyan: [46, 49],
    bgWhite: [47, 49],
    framed: [51, 54],
    overlined: [53, 55],
    gray: [90, 39],
    redBright: [91, 39],
    greenBright: [92, 39],
    yellowBright: [93, 39],
    blueBright: [94, 39],
    magentaBright: [95, 39],
    cyanBright: [96, 39],
    whiteBright: [97, 39],
    bgGray: [100, 49],
    bgRedBright: [101, 49],
    bgGreenBright: [102, 49],
    bgYellowBright: [103, 49],
    bgBlueBright: [104, 49],
    bgMagentaBright: [105, 49],
    bgCyanBright: [106, 49],
    bgWhiteBright: [107, 49],
    grey: [90, 39],
    blackBright: [90, 39],
    bgGrey: [100, 49],
    bgBlackBright: [100, 49],
    faint: [2, 22],
    crossedout: [9, 29],
    strikeThrough: [9, 29],
    crossedOut: [9, 29],
    conceal: [8, 28],
    swapColors: [7, 27],
    swapcolors: [7, 27],
    doubleUnderline: [21, 24],
  });

const validStyleList = Object.keys(terminalStyles)
  .map((name) => "'" + name + "'")
  .join(", ");

interface StyleStream {
  readonly isTTY?: boolean;
  readonly hasColors?: (env?: Record<string, string | undefined>) => boolean;
}
interface StyleOptions {
  readonly validateStream?: boolean;
  readonly stream?: StyleStream;
}

function isValidStream(value: unknown): boolean {
  return (
    value instanceof Stream ||
    value instanceof ReadableStream ||
    value instanceof WritableStream
  );
}

function shouldColorize(stream: unknown, isDefaultStdout: boolean): boolean {
  const env = getProcessEnv();
  const force = env.FORCE_COLOR;
  if (force !== undefined) {
    if (force === "0" || force === "false") return false;
    return true;
  }
  if (
    (env.NO_COLOR !== undefined && env.NO_COLOR !== "") ||
    (env.NODE_DISABLE_COLORS !== undefined && env.NODE_DISABLE_COLORS !== "") ||
    env.TERM === "dumb"
  )
    return false;
  if (typeof stream === "object" && stream !== null) {
    if (Reflect.get(stream, "isTTY") !== true) return false;
    const hasColors: unknown = Reflect.get(stream, "hasColors");
    if (typeof hasColors === "function")
      return Boolean(Reflect.apply(hasColors, stream, [env]));
    return true;
  }
  if (isDefaultStdout) return terminal(1);
  return false;
}

export function styleText(
  formatName: string | readonly string[],
  text: string,
  options?: StyleOptions,
): string {
  if (typeof text !== "string")
    throw invalidArgument("text", "of type string", text);
  const names = typeof formatName === "string" ? [formatName] : formatName;
  if (!Array.isArray(names))
    throw invalidArgument(
      "format",
      "of type string or an instance of Array",
      formatName,
    );
  if (
    options !== undefined &&
    (options === null || typeof options !== "object" || Array.isArray(options))
  )
    throw invalidArgument("options", "of type object", options);

  const validateStream = options?.validateStream !== false;
  const hasExplicitStream = options?.stream !== undefined;
  const stream: unknown = hasExplicitStream
    ? options.stream
    : Reflect.get(process, "stdout");
  if (
    validateStream &&
    (hasExplicitStream || stream !== undefined) &&
    !isValidStream(stream)
  ) {
    throw codedError(
      new TypeError(
        'The "stream" argument must be an instance of ReadableStream, WritableStream, or Stream. Received ' +
          inspect(stream, { depth: 0 }),
      ),
      "ERR_INVALID_ARG_TYPE",
    );
  }

  const codes: (readonly number[])[] = [];
  for (const name of names) {
    if (name === "none") continue;
    const style =
      typeof name === "string" && Object.hasOwn(terminalStyles, name)
        ? terminalStyles[name]
        : undefined;
    if (style === undefined) {
      throw codedError(
        new TypeError(
          "The argument 'format' must be one of: " +
            validStyleList +
            ". Received " +
            inspect(name),
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    codes.push(style);
  }

  if (validateStream && !shouldColorize(stream, !hasExplicitStream))
    return text;
  if (codes.length === 0) return text;

  let result = text;
  for (let i = codes.length - 1; i >= 0; i--) {
    const style = codes[i];
    if (style === undefined) continue;
    const openSeq = "\u001b[" + style[0] + "m";
    const closeSeq = "\u001b[" + style[1] + "m";
    if (result.includes(closeSeq)) {
      result = result.split(closeSeq).join(openSeq);
    }
    result = openSeq + result + closeSeq;
  }
  return result;
}

export default {
  aborted,
  callbackify,
  debug,
  debuglog,
  deprecate,
  diff,
  format,
  formatWithOptions,
  getCallSites,
  getSystemErrorMap,
  getSystemErrorMessage,
  getSystemErrorName,
  inspect,
  inherits,
  isArray,
  isDeepStrictEqual,
  isPartialDeepStrictEqual,
  markPromiseAsHandled,
  MIMEParams,
  MIMEType,
  parseArgs,
  parseEnv,
  promisify,
  stripVTControlCharacters,
  styleText,
  TextEncoder: Encoder,
  TextDecoder: Decoder,
  toUSVString,
  transferableAbortController,
  transferableAbortSignal,
  types,
};
