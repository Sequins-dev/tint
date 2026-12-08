import { codedError } from "./coded-errors.ts";
import { fsCall, fsConfiguration } from "./fs-syscalls.ts";
import { fileURLToPath } from "./url.ts";

export type PathLike = string | Uint8Array | URL;
const encoder = new TextEncoder();
export const utf8Decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const target = new Map<string, number>();
const errno = new Map<number, string>();
for (const line of fsConfiguration().split("\n")) {
  const index = line.indexOf("=");
  const name = line.slice(0, index);
  const value = Number(line.slice(index + 1));
  target.set(name, value);
  if (name.startsWith("E")) errno.set(value, name);
  else if (name === "TINT_EFTYPE" && value > 0) errno.set(value, "EFTYPE");
}

export function c(name: string): number {
  const value = target.get(name);
  if (value === undefined)
    throw new Error("Missing filesystem constant " + name);
  return value;
}

export const IS_DARWIN = c("TINT_IS_DARWIN") !== 0;
export const PATH_MAX = c("PATH_MAX");
export const ERR_ENOENT = c("ENOENT");
export const ERR_ENOTDIR = c("ENOTDIR");
export const ERR_EISDIR = c("EISDIR");
export const ERR_EEXIST = c("EEXIST");
export const ERR_EIO = c("EIO");
export const ERR_ELOOP = c("ELOOP");
export const ERR_ENAMETOOLONG = c("ENAMETOOLONG");
export const ERR_ENOTSUP = c("ENOTSUP");
export const ERR_ENOSYS = c("ENOSYS");
export const ERR_EBADF = c("EBADF");
export const ERR_EINVAL = c("EINVAL");

export const constants = Object.freeze({
  F_OK: c("F_OK"),
  R_OK: c("R_OK"),
  W_OK: c("W_OK"),
  X_OK: c("X_OK"),
  O_RDONLY: c("O_RDONLY"),
  O_WRONLY: c("O_WRONLY"),
  O_RDWR: c("O_RDWR"),
  O_CREAT: c("O_CREAT"),
  O_EXCL: c("O_EXCL"),
  O_TRUNC: c("O_TRUNC"),
  O_APPEND: c("O_APPEND"),
  O_SYNC: c("O_SYNC"),
  O_DSYNC: c("O_DSYNC"),
  O_NONBLOCK: c("O_NONBLOCK"),
  O_NOFOLLOW: c("O_NOFOLLOW"),
  O_DIRECTORY: c("O_DIRECTORY"),
  O_NOCTTY: c("O_NOCTTY"),
  S_IFMT: c("S_IFMT"),
  S_IFREG: c("S_IFREG"),
  S_IFDIR: c("S_IFDIR"),
  S_IFCHR: c("S_IFCHR"),
  S_IFBLK: c("S_IFBLK"),
  S_IFIFO: c("S_IFIFO"),
  S_IFLNK: c("S_IFLNK"),
  S_IFSOCK: c("S_IFSOCK"),
  S_IRUSR: c("S_IRUSR"),
  S_IWUSR: c("S_IWUSR"),
  S_IXUSR: c("S_IXUSR"),
  S_IRGRP: c("S_IRGRP"),
  S_IWGRP: c("S_IWGRP"),
  S_IXGRP: c("S_IXGRP"),
  S_IROTH: c("S_IROTH"),
  S_IWOTH: c("S_IWOTH"),
  S_IXOTH: c("S_IXOTH"),
  S_IRWXU: 0o700,
  S_IRWXG: 0o070,
  S_IRWXO: 0o007,
  COPYFILE_EXCL: 1,
  COPYFILE_FICLONE: 2,
  COPYFILE_FICLONE_FORCE: 4,
});

const messages: Readonly<Record<string, string>> = {
  EPERM: "operation not permitted",
  ENOENT: "no such file or directory",
  ESRCH: "no such process",
  EINTR: "interrupted system call",
  EIO: "i/o error",
  ENXIO: "no such device or address",
  E2BIG: "argument list too long",
  ENOEXEC: "exec format error",
  EBADF: "bad file descriptor",
  ECHILD: "no child processes",
  ENOMEM: "not enough memory",
  EACCES: "permission denied",
  EFAULT: "bad address in system call argument",
  EBUSY: "resource busy or locked",
  EEXIST: "file already exists",
  EXDEV: "cross-device link not permitted",
  ENODEV: "no such device",
  ENOTDIR: "not a directory",
  EISDIR: "illegal operation on a directory",
  EINVAL: "invalid argument",
  ENFILE: "file table overflow",
  EMFILE: "too many open files",
  ENOTTY: "inappropriate ioctl for device",
  ETXTBSY: "text file is busy",
  EFBIG: "file too large",
  ENOSPC: "no space left on device",
  ESPIPE: "invalid seek",
  EROFS: "read-only file system",
  EMLINK: "too many links",
  EPIPE: "broken pipe",
  EDOM: "argument out of domain",
  ERANGE: "result too large",
  EAGAIN: "resource temporarily unavailable",
  EDEADLK: "resource deadlock avoided",
  ENAMETOOLONG: "name too long",
  ENOLCK: "no locks available",
  ENOSYS: "function not implemented",
  ENOTEMPTY: "directory not empty",
  ELOOP: "too many symbolic links encountered",
  ENODATA: "no data available",
  EPROTO: "protocol error",
  EOVERFLOW: "value too large for defined data type",
  EILSEQ: "illegal byte sequence",
  ENOTSOCK: "socket operation on non-socket",
  EDESTADDRREQ: "destination address required",
  EMSGSIZE: "message too long",
  EPROTOTYPE: "protocol wrong type for socket",
  ENOPROTOOPT: "protocol not available",
  EPROTONOSUPPORT: "protocol not supported",
  ESOCKTNOSUPPORT: "socket type not supported",
  ENOTSUP: "operation not supported on socket",
  EAFNOSUPPORT: "address family not supported",
  EADDRINUSE: "address already in use",
  EADDRNOTAVAIL: "address not available",
  ENETDOWN: "network is down",
  ENETUNREACH: "network is unreachable",
  ECONNABORTED: "software caused connection abort",
  ECONNRESET: "connection reset by peer",
  ENOBUFS: "no buffer space available",
  EISCONN: "socket is already connected",
  ENOTCONN: "socket is not connected",
  ESHUTDOWN: "cannot send after transport endpoint shutdown",
  ETIMEDOUT: "connection timed out",
  ECONNREFUSED: "connection refused",
  EHOSTDOWN: "host is down",
  EHOSTUNREACH: "host is unreachable",
  EALREADY: "connection already in progress",
  EINPROGRESS: "operation now in progress",
  ESTALE: "stale file handle",
  EDQUOT: "disk quota exceeded",
  ECANCELED: "operation canceled",
  EFTYPE: "inappropriate file type or format",
};

function escapeNullBytes(text: string): string {
  return text.includes("\0") ? text.replace(/\0/g, "\\x00") : text;
}

export function describeFsReceived(
  value: unknown,
  withTypePrefix = true,
): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") {
    const quoted = "'" + escapeNullBytes(value) + "'";
    return withTypePrefix ? "type string (" + quoted + ")" : quoted;
  }
  if (typeof value === "number")
    return withTypePrefix
      ? "type number (" + String(value) + ")"
      : String(value);
  if (typeof value === "boolean")
    return withTypePrefix
      ? "type boolean (" + String(value) + ")"
      : String(value);
  if (typeof value === "bigint")
    return withTypePrefix
      ? "type bigint (" + String(value) + "n)"
      : String(value) + "n";
  if (typeof value === "symbol")
    return withTypePrefix ? "type symbol" : String(value);
  if (typeof value === "function") {
    const fnName = value.name;
    if (withTypePrefix) return fnName ? "function " + fnName : "function";
    return fnName ? "[Function: " + fnName + "]" : "[Function]";
  }
  if (Array.isArray(value)) return "an instance of Array";
  if (typeof value === "object") {
    const ctor: unknown = Reflect.get(value, "constructor");
    if (typeof ctor === "function" && ctor.name !== "")
      return "an instance of " + ctor.name;
    return "an instance of Object";
  }
  return String(value);
}

export function fsInvalidArgType(
  name: string,
  expected: string,
  value: unknown,
) {
  return codedError(
    new TypeError(
      'The "' +
        name +
        '" argument must be ' +
        expected +
        ". Received " +
        describeFsReceived(value, true),
    ),
    "ERR_INVALID_ARG_TYPE",
  );
}

export function fsInvalidPropType(
  name: string,
  expected: string,
  value: unknown,
) {
  return codedError(
    new TypeError(
      'The "' +
        name +
        '" property must be ' +
        expected +
        ". Received " +
        describeFsReceived(value, true),
    ),
    "ERR_INVALID_ARG_TYPE",
  );
}

export function fsInvalidArgValue(
  name: string,
  value: unknown,
  reason = "is invalid",
) {
  const prefix = name.includes(".")
    ? "The property '" + name + "' "
    : "The argument '" + name + "' ";
  return codedError(
    new TypeError(
      prefix + reason + ". Received " + describeFsReceived(value, false),
    ),
    "ERR_INVALID_ARG_VALUE",
  );
}

export function fsOutOfRange(name: string, range: string, value: number) {
  return codedError(
    new RangeError(
      'The value of "' +
        name +
        '" is out of range. It must be ' +
        range +
        ". Received " +
        String(value),
    ),
    "ERR_OUT_OF_RANGE",
  );
}

export function fsFileTooLarge(size: number): RangeError & {
  code: string;
} {
  return Object.assign(
    new RangeError("File size (" + String(size) + ") is greater than 2 GiB"),
    { code: "ERR_FS_FILE_TOO_LARGE" },
  );
}

export interface PathArgument {
  readonly bytes: Uint8Array;
  readonly text: string;
}

export function normalizePathValue(value: unknown): unknown {
  return value instanceof URL ? fileURLToPath(value) : value;
}

const pathScratch = new Uint8Array(4096);

/** Encode a path straight into a reusable scratch byte window for immediate
 * synchronous syscalls (avoiding heap allocation on the hot ASCII path). */
export function pathBytesScratch(value: unknown, name = "path"): Uint8Array {
  if (typeof value === "string") {
    const length = value.length;
    if (length < pathScratch.length) {
      let ascii = true;
      for (let i = 0; i < length; i++) {
        const code = value.charCodeAt(i);
        if (code === 0)
          throw fsInvalidArgValue(
            name,
            value,
            "must be a string, Uint8Array, or URL without null bytes",
          );
        if (code > 127) {
          ascii = false;
          break;
        }
        pathScratch[i] = code;
      }
      if (ascii) {
        pathScratch[length] = 0;
        return pathScratch.subarray(0, length + 1);
      }
    }
    return pathArgument(value, name).bytes;
  }
  return pathArgument(value, name).bytes;
}

export function pathArgument(value: unknown, name = "path"): PathArgument {
  const path =
    typeof value === "string"
      ? value
      : value instanceof URL
        ? fileURLToPath(value)
        : value;
  if (typeof path === "string") {
    const length = path.length;
    const bytes = new Uint8Array(length + 1);
    let ascii = true;
    for (let i = 0; i < length; i++) {
      const code = path.charCodeAt(i);
      if (code === 0)
        throw fsInvalidArgValue(
          name,
          path,
          "must be a string, Uint8Array, or URL without null bytes",
        );
      if (code > 127) {
        ascii = false;
        break;
      }
      bytes[i] = code;
    }
    if (ascii) return { bytes, text: path };
    if (path.indexOf("\0") !== -1)
      throw fsInvalidArgValue(
        name,
        path,
        "must be a string, Uint8Array, or URL without null bytes",
      );
    const buffer = new Uint8Array(length * 3 + 1);
    const result = encoder.encodeInto(path, buffer);
    const written = result.written ?? 0;
    return {
      bytes: buffer.subarray(0, written + 1),
      text: path,
    };
  }
  if (path instanceof Uint8Array) {
    if (path.includes(0))
      throw fsInvalidArgValue(
        name,
        utf8Decoder.decode(path),
        "must be a string, Uint8Array, or URL without null bytes",
      );
    const bytes = new Uint8Array(path.length + 1);
    bytes.set(path);
    return { bytes, text: utf8Decoder.decode(path) };
  }
  throw fsInvalidArgType(
    name,
    "of type string or an instance of Buffer or URL",
    value,
  );
}

export function call(
  operation: string,
  a: unknown,
  b?: unknown,
  c?: unknown,
): number {
  return fsCall(operation, a, b, c);
}
export function checked(
  status: number,
  syscall: string,
  path?: PathArgument,
  dest?: PathArgument,
): number {
  if (status >= 0) return status;
  throw systemError(status, syscall, path, dest);
}
export function systemError(
  status: number,
  syscall: string,
  path?: PathArgument,
  dest?: PathArgument,
) {
  const known = errno.get(-status);
  const code = known ?? "UNKNOWN";
  const detail =
    known !== undefined
      ? (messages[known] ?? "unknown error")
      : "Unknown system error " + String(status);
  const location = path === undefined ? "" : " '" + path.text + "'";
  const destination = dest === undefined ? "" : " -> '" + dest.text + "'";
  const error = Object.assign(
    new Error(code + ": " + detail + ", " + syscall + location + destination),
    {
      errno: status,
      code,
      syscall,
    },
  );
  if (path !== undefined) Object.assign(error, { path: path.text });
  if (dest !== undefined) Object.assign(error, { dest: dest.text });
  return error;
}

export function fd(value: unknown): number {
  if (typeof value !== "number")
    throw fsInvalidArgType("fd", "of type number", value);
  if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
    throw fsOutOfRange("fd", ">= -2147483648 && <= 2147483647", value);
  return value;
}

export function mode(value: unknown, fallback?: number, name = "mode"): number {
  if (value === undefined) {
    if (fallback !== undefined) return fallback;
    throw fsInvalidArgType(name, "of type number", value);
  }
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
      throw fsOutOfRange(name, ">= 0 && <= 4294967295", value);
    return value;
  }
  if (typeof value === "string") {
    if (!/^[0-7]+$/.test(value))
      throw fsInvalidArgValue(
        name,
        value,
        "must be a 32-bit unsigned integer or an octal string",
      );
    const numeric = parseInt(value, 8);
    if (!Number.isInteger(numeric) || numeric < 0 || numeric > 0xffffffff)
      throw fsOutOfRange(name, ">= 0 && <= 4294967295", numeric);
    return numeric;
  }
  throw fsInvalidArgType(name, "of type number", value);
}

export function integer(
  value: unknown,
  name: string,
  min: number,
  max: number,
): number {
  if (typeof value !== "number")
    throw fsInvalidArgType(name, "of type number", value);
  if (!Number.isInteger(value) || value < min || value > max)
    throw fsOutOfRange(name, ">= " + min + " && <= " + max, value);
  return value;
}

export function openFlags(value: unknown): number {
  if (value === null || value === undefined) return constants.O_RDONLY;
  if (typeof value === "number")
    return integer(value, "flags", -0x80000000, 0x7fffffff);
  if (typeof value !== "string") throw fsInvalidArgValue("flags", value);
  const {
    O_RDONLY: r,
    O_RDWR: rw,
    O_WRONLY: w,
    O_APPEND: a,
    O_CREAT: cr,
    O_TRUNC: t,
    O_EXCL: x,
    O_SYNC: s,
  } = constants;
  switch (value) {
    case "r":
      return r;
    case "r+":
      return rw;
    case "rs":
    case "sr":
      return r | s;
    case "rs+":
    case "sr+":
      return rw | s;
    case "w":
      return w | cr | t;
    case "wx":
    case "xw":
      return w | cr | t | x;
    case "w+":
      return rw | cr | t;
    case "wx+":
    case "xw+":
      return rw | cr | t | x;
    case "a":
      return w | cr | a;
    case "ax":
    case "xa":
      return w | cr | a | x;
    case "as":
    case "sa":
      return w | cr | a | s;
    case "a+":
      return rw | cr | a;
    case "ax+":
    case "xa+":
      return rw | cr | a | x;
    case "as+":
    case "sa+":
      return rw | cr | a | s;
    default:
      throw fsInvalidArgValue("flags", value);
  }
}

export function joinBytes(parent: Uint8Array, child: Uint8Array): Uint8Array {
  const result = new Uint8Array(parent.length + 1 + child.length);
  result.set(parent);
  result[parent.length] = 47;
  result.set(child, parent.length + 1);
  return result;
}

export class FileKind {
  protected _kindMode(): number {
    return 0;
  }
  isFile(): boolean {
    return (this._kindMode() & constants.S_IFMT) === constants.S_IFREG;
  }
  isDirectory(): boolean {
    return (this._kindMode() & constants.S_IFMT) === constants.S_IFDIR;
  }
  isBlockDevice(): boolean {
    return (this._kindMode() & constants.S_IFMT) === constants.S_IFBLK;
  }
  isCharacterDevice(): boolean {
    return (this._kindMode() & constants.S_IFMT) === constants.S_IFCHR;
  }
  isSymbolicLink(): boolean {
    return (this._kindMode() & constants.S_IFMT) === constants.S_IFLNK;
  }
  isFIFO(): boolean {
    return (this._kindMode() & constants.S_IFMT) === constants.S_IFIFO;
  }
  isSocket(): boolean {
    return (this._kindMode() & constants.S_IFMT) === constants.S_IFSOCK;
  }
}
