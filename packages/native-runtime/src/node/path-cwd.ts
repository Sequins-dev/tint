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
