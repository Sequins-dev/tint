import { getcwd } from "tint:c/libsystem";
import {
  EACCES,
  EFAULT,
  EINVAL,
  EIO,
  ENAMETOOLONG,
  ENOENT,
  ENOMEM,
  ERANGE,
  ErrnoSlot,
} from "tint:c/posix-fs";
import {
  __error,
  __errno_location,
  hasDarwinErrno,
  hasLinuxErrno,
} from "tint:c/posix-fs-errno";
import { viewAt } from "tint:ffi/unsafe";
import {
  createUTF8Decoder,
  decodeUTF8,
} from "@tint/foundation/text/text-encoding";
import { codedError, type NativeCodedError } from "./errors.ts";

let cachedCurrentDirectory: string | undefined;

function readErrno(): number {
  let pointer = 0;
  if (hasDarwinErrno()) pointer = __error();
  else if (hasLinuxErrno()) pointer = __errno_location();
  if (pointer === 0) return EIO;
  const value = viewAt(ErrnoSlot, pointer).value;
  return value > 0 ? value : EIO;
}

function cwdErrorCode(errno: number): string {
  if (errno === ENOENT) return "ENOENT";
  if (errno === EACCES) return "EACCES";
  if (errno === ENOMEM) return "ENOMEM";
  if (errno === EFAULT) return "EFAULT";
  if (errno === EINVAL) return "EINVAL";
  if (errno === ERANGE) return "ERANGE";
  if (errno === ENAMETOOLONG) return "ENAMETOOLONG";
  if (errno === EIO) return "EIO";
  return "UNKNOWN";
}

function cwdErrorDescription(errno: number): string {
  if (errno === ENOENT) return "no such file or directory";
  if (errno === EACCES) return "permission denied";
  if (errno === ENOMEM) return "not enough memory";
  if (errno === EFAULT) return "bad address in system call argument";
  if (errno === EINVAL) return "invalid argument";
  if (errno === ERANGE) return "result too large";
  if (errno === ENAMETOOLONG) return "name too long";
  if (errno === EIO) return "i/o error";
  return "unknown error";
}

function cwdFailure(errno: number): NativeCodedError {
  const code = cwdErrorCode(errno);
  const description = cwdErrorDescription(errno);
  const message =
    errno === ENOENT
      ? "ENOENT: process.cwd failed with error no such file or directory, the current working directory was likely removed without changing the working directory, uv_cwd"
      : code + ": " + description + ", uv_cwd";
  return codedError(message, code, -errno, "uv_cwd");
}

export function invalidateCurrentDirectory(): void {
  cachedCurrentDirectory = undefined;
}

export function currentDirectory(): string {
  if (cachedCurrentDirectory !== undefined) return cachedCurrentDirectory;
  let lastErrno: number = ERANGE;
  for (let capacity = 1024; capacity <= 1048576; capacity *= 2) {
    const buffer = new Uint8Array(capacity);
    if (getcwd(buffer, capacity) === 0) {
      lastErrno = readErrno();
      if (lastErrno === ERANGE) continue;
      throw cwdFailure(lastErrno);
    }
    let length = 0;
    while (length < capacity && buffer[length] !== 0) length++;
    const resolved =
      decodeUTF8(createUTF8Decoder(false, true), buffer.subarray(0, length)) ??
      "";
    cachedCurrentDirectory = resolved;
    return resolved;
  }
  throw cwdFailure(lastErrno);
}

function isCleanPosixHost(path: string): boolean {
  const len = path.length;
  if (len === 0) return false;
  if (path.indexOf("//") !== -1) return false;
  const dot = path.indexOf(".");
  if (dot !== -1) {
    let idx = dot;
    while (idx !== -1) {
      const prevIsStartOrSlash = idx === 0 || path.charCodeAt(idx - 1) === 47;
      if (prevIsStartOrSlash) {
        const next = idx + 1;
        if (next === len || path.charCodeAt(next) === 47) return false;
        if (
          path.charCodeAt(next) === 46 &&
          (next + 1 === len || path.charCodeAt(next + 1) === 47)
        )
          return false;
      }
      idx = path.indexOf(".", idx + 1);
    }
  }
  return true;
}

function reducePosixHost(path: string, absolute: boolean): string {
  const parts: string[] = [];
  const len = path.length;
  let start = 0;
  while (start <= len) {
    const slash = path.indexOf("/", start);
    const end = slash === -1 ? len : slash;
    const segLen = end - start;
    if (segLen === 0) {
      // skip empty segment
    } else if (segLen === 1 && path.charCodeAt(start) === 46) {
      // skip "."
    } else if (
      segLen === 2 &&
      path.charCodeAt(start) === 46 &&
      path.charCodeAt(start + 1) === 46
    ) {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push("..");
    } else {
      parts.push(path.slice(start, end));
    }
    if (slash === -1) break;
    start = slash + 1;
  }
  return parts.join("/");
}

export function posixNormalizeHost(path: string): string {
  const len = path.length;
  if (len === 0) return ".";
  if (isCleanPosixHost(path)) return path;
  const isAbs = path.charCodeAt(0) === 47;
  const trailingSep = path.charCodeAt(len - 1) === 47;
  let body = reducePosixHost(isAbs ? path.slice(1) : path, isAbs);
  if (body === "" && !isAbs) body = ".";
  if (body !== "" && trailingSep) body += "/";
  return (isAbs ? "/" : "") + body;
}

export function posixResolveHost(resolved: string, absolute: boolean): string {
  if (absolute && isCleanPosixHost(resolved)) {
    return resolved.length > 1 &&
      resolved.charCodeAt(resolved.length - 1) === 47
      ? resolved.slice(0, resolved.length - 1)
      : resolved;
  }
  const body = reducePosixHost(
    absolute ? resolved.slice(1) : resolved,
    absolute,
  );
  const out = (absolute ? "/" : "") + body;
  return out === "" ? "." : out;
}

function resolveSinglePosixHost(path: string): string {
  const len = path.length;
  if (len > 0 && path.charCodeAt(0) === 47) {
    if (isCleanPosixHost(path)) {
      return len > 1 && path.charCodeAt(len - 1) === 47
        ? path.slice(0, len - 1)
        : path;
    }
    return posixResolveHost(path, true);
  }
  const cwd = currentDirectory();
  const combined = len === 0 ? cwd : cwd + "/" + path;
  return posixResolveHost(combined, combined.charCodeAt(0) === 47);
}

export function posixRelativeHost(from: string, to: string): string {
  if (from === to) return "";
  const a = resolveSinglePosixHost(from);
  const b = resolveSinglePosixHost(to);
  if (a === b) return "";
  const aLen = a.length;
  const bLen = b.length;
  if (aLen === 1) return b.slice(1);
  if (bLen > aLen && b.charCodeAt(aLen) === 47 && b.startsWith(a)) {
    return b.slice(aLen + 1);
  }
  let commonEnd = 0;
  const minLen = aLen < bLen ? aLen : bLen;
  let i = 1;
  for (; i < minLen; i++) {
    const ca = a.charCodeAt(i);
    if (ca !== b.charCodeAt(i)) break;
    if (ca === 47) commonEnd = i;
  }
  if (i === minLen) {
    if (aLen === bLen) return "";
    if (aLen < bLen && b.charCodeAt(i) === 47) commonEnd = i;
    else if (bLen < aLen && a.charCodeAt(i) === 47) commonEnd = i;
  }
  let out = "";
  for (let k = commonEnd + 1; k <= aLen; k++) {
    if (k === aLen || a.charCodeAt(k) === 47) {
      out = out === "" ? ".." : out + "/..";
    }
  }
  if (commonEnd + 1 < bLen) {
    const tail = b.slice(commonEnd + 1);
    return out === "" ? tail : out + "/" + tail;
  }
  return out;
}
