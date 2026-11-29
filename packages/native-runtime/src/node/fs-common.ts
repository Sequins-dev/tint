import { codedError, invalidArgument, outOfRange } from "./coded-errors.ts";
import { fsCall, fsConfiguration } from "./fs-syscalls.ts";
import { fileURLToPath } from "./url.ts";

export type PathLike = string | Uint8Array | URL;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const target = new Map<string, number>();
const errno = new Map<number, string>();
for (const line of fsConfiguration().split("\n")) {
  const index = line.indexOf("=");
  const name = line.slice(0, index);
  const value = Number(line.slice(index + 1));
  target.set(name, value);
  if (name.startsWith("E")) errno.set(value, name);
}

export function c(name: string): number {
  const value = target.get(name);
  if (value === undefined)
    throw new Error("Missing filesystem constant " + name);
  return value;
}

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
  EINTR: "interrupted system call",
  EIO: "i/o error",
  EBADF: "bad file descriptor",
  ENOMEM: "not enough memory",
  EACCES: "permission denied",
  EEXIST: "file already exists",
  EXDEV: "cross-device link not permitted",
  ENOTDIR: "not a directory",
  EISDIR: "illegal operation on a directory",
  EINVAL: "invalid argument",
  EFBIG: "file too large",
  ENOSPC: "no space left on device",
  EROFS: "read-only file system",
  ENAMETOOLONG: "name too long",
  ENOTEMPTY: "directory not empty",
  ELOOP: "too many symbolic links encountered",
  EMFILE: "too many open files",
  ENFILE: "file table overflow",
  ENOSYS: "function not implemented",
  ENOTSUP: "operation not supported on socket",
  ENXIO: "no such device or address",
  EBUSY: "resource busy or locked",
  EAGAIN: "resource temporarily unavailable",
};

export interface PathArgument {
  readonly bytes: Uint8Array;
  readonly text: string;
}
export function pathArgument(value: unknown, name = "path"): PathArgument {
  const path = value instanceof URL ? fileURLToPath(value) : value;
  if (typeof path !== "string" && !(path instanceof Uint8Array))
    throw invalidArgument(name, "a string, Buffer, or URL", value);
  const source = typeof path === "string" ? encoder.encode(path) : path;
  if (source.includes(0))
    throw codedError(
      new TypeError("The " + name + " argument must be without null bytes"),
      "ERR_INVALID_ARG_VALUE",
    );
  const bytes = new Uint8Array(source.length + 1);
  bytes.set(source);
  return {
    bytes,
    text: typeof path === "string" ? path : decoder.decode(path),
  };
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
  const code = errno.get(-status) ?? "UNKNOWN";
  const location = path === undefined ? "" : " '" + path.text + "'";
  const destination = dest === undefined ? "" : " -> '" + dest.text + "'";
  const error = Object.assign(
    new Error(
      code +
        ": " +
        (messages[code] ?? "unknown error") +
        ", " +
        syscall +
        location +
        destination,
    ),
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
  if (typeof value !== "number") throw invalidArgument("fd", "a number", value);
  if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
    throw outOfRange("fd", "a signed 32-bit integer", value);
  return value;
}

export function mode(
  value: string | number | undefined,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  if (
    typeof value !== "number" &&
    (typeof value !== "string" || !/^[0-7]+$/.test(value))
  )
    throw invalidArgument("mode", "an octal string or an integer", value);
  const numeric = typeof value === "string" ? parseInt(value, 8) : value;
  if (!Number.isInteger(numeric) || numeric < 0 || numeric > 0xffffffff)
    throw outOfRange("mode", "an unsigned 32-bit integer", numeric);
  return numeric & 0xffff;
}

export function integer(
  value: number,
  name: string,
  min: number,
  max: number,
): number {
  if (typeof value !== "number") throw invalidArgument(name, "a number", value);
  if (!Number.isInteger(value) || value < min || value > max)
    throw outOfRange(name, "an integer between " + min + " and " + max, value);
  return value;
}
export function openFlags(value: string | number): number {
  if (typeof value === "number")
    return integer(value, "flags", -0x80000000, 0x7fffffff);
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
      throw codedError(
        new TypeError("Unknown file open flag: " + String(value)),
        "ERR_INVALID_ARG_VALUE",
      );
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
  constructor(readonly mode: number | bigint) {}
  isFile(): boolean {
    return this.isType(constants.S_IFREG);
  }
  isDirectory(): boolean {
    return this.isType(constants.S_IFDIR);
  }
  isBlockDevice(): boolean {
    return this.isType(constants.S_IFBLK);
  }
  isCharacterDevice(): boolean {
    return this.isType(constants.S_IFCHR);
  }
  isSymbolicLink(): boolean {
    return this.isType(constants.S_IFLNK);
  }
  isFIFO(): boolean {
    return this.isType(constants.S_IFIFO);
  }
  isSocket(): boolean {
    return this.isType(constants.S_IFSOCK);
  }
  private isType(type: number): boolean {
    return (Number(this.mode) & constants.S_IFMT) === type;
  }
}

export function posixWord(
  view: DataView,
  namespace: string,
  key: string,
  signed = false,
): bigint {
  const name = "TINT_" + namespace + "_" + key;
  const at = c(name);
  const width = c(name + "_WIDTH");
  if (width === 8)
    return signed ? view.getBigInt64(at, true) : view.getBigUint64(at, true);
  if (width === 4)
    return BigInt(signed ? view.getInt32(at, true) : view.getUint32(at, true));
  if (width === 2) return BigInt(view.getUint16(at, true));
  throw new Error("Invalid filesystem field width");
}
