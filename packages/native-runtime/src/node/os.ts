/** `node:os` shared by every target (docs/native-ffi.md, "Foreign
 * memory"): the result shapes, libuv's error text and address formatting
 * (inet_ntop4/6), Node's lib/os.js shaping (getCIDR, grouping by name).
 * Each target's reader (`os-darwin.ts`, `os-linux.ts`) reads its C
 * library's records through `tint:ffi/unsafe` views and is the `node:os`
 * module for its target; importing one on the other target fails at
 * resolution (its binding module has no image there).
 *
 * `userInfo` takes no options (Node's `encoding` option re-encodes each string). */

import {
  codedRangeError,
  systemError,
  type NativeCodedRangeError,
  type NativeSystemError,
} from "./errors.ts";
import { codedTypeError, type NativeCodedTypeError } from "./type-error.ts";

/** `os.cpus()` per-CPU tick times in milliseconds. */
export interface CpuTimes {
  user: number;
  nice: number;
  sys: number;
  idle: number;
  irq: number;
}
/** One entry of `os.cpus()`, in Node's property order. */
export interface CpuInfo {
  model: string;
  speed: number;
  times: CpuTimes;
}
/** Flat typed-to-general snapshot for one CPU entry. */
export interface CpuSnapshot {
  readonly model: string;
  readonly speed: number;
  readonly user: number;
  readonly nice: number;
  readonly sys: number;
  readonly idle: number;
  readonly irq: number;
}
export interface OsPriorityConstants {
  readonly PRIORITY_LOW: number;
  readonly PRIORITY_BELOW_NORMAL: number;
  readonly PRIORITY_NORMAL: number;
  readonly PRIORITY_ABOVE_NORMAL: number;
  readonly PRIORITY_HIGH: number;
  readonly PRIORITY_HIGHEST: number;
}
export const priorityConstants: OsPriorityConstants = {
  PRIORITY_LOW: 19,
  PRIORITY_BELOW_NORMAL: 10,
  PRIORITY_NORMAL: 0,
  PRIORITY_ABOVE_NORMAL: -7,
  PRIORITY_HIGH: -14,
  PRIORITY_HIGHEST: -20,
};
export const uvUdpReuseAddr = 4;

/** `os.userInfo()`'s result, in Node's property order. */
export interface UserInfo {
  uid: number;
  gid: number;
  username: string;
  homedir: string;
  shell: string | null;
}
/** One address of `os.networkInterfaces()`, in Node's property order;
 * `scopeid` only for IPv6. */
export interface NetworkInterfaceInfo {
  address: string;
  netmask: string;
  family: string;
  mac: string;
  internal: boolean;
  cidr: string | null;
  scopeid?: number;
}
/** libuv's errno values the readers distinguish (the same on Darwin and
 * Linux) and the net/if.h interface flags (also shared). */
export const interrupted = 4,
  outOfRange = 34;
export const interfaceUp = 0x1,
  interfaceLoopback = 0x8,
  interfaceRunning = 0x40;
/** Address families after a reader normalizes them. */
export const familyUnknown = 0,
  familyIPv4 = 4,
  familyIPv6 = 6;
export interface UvErrnoInfo {
  readonly code: string;
  readonly description: string;
}
/** libuv's Unix status translation negates positive POSIX errno values.
 * Use the target's errno numbers and libuv's locale-independent descriptions
 * (Node 24.12.0 getSystemErrorMap on Darwin and Linux). */
export function uvErrno(errno: number, linux: boolean): UvErrnoInfo {
  if (errno === (linux ? 0 : 79))
    return {
      code: "EFTYPE",
      description: "inappropriate file type or format",
    };
  if (errno === (linux ? 64 : 0))
    return { code: "ENONET", description: "machine is not on the network" };
  if (errno === (linux ? 121 : 0))
    return { code: "EREMOTEIO", description: "remote I/O error" };
  if (errno === (linux ? 49 : 0))
    return { code: "EUNATCH", description: "protocol driver not attached" };
  if (errno === 1)
    return { code: "EPERM", description: "operation not permitted" };
  if (errno === 2)
    return { code: "ENOENT", description: "no such file or directory" };
  if (errno === 3) return { code: "ESRCH", description: "no such process" };
  if (errno === 4)
    return { code: "EINTR", description: "interrupted system call" };
  if (errno === 5) return { code: "EIO", description: "i/o error" };
  if (errno === 6)
    return { code: "ENXIO", description: "no such device or address" };
  if (errno === 7)
    return { code: "E2BIG", description: "argument list too long" };
  if (errno === 8) return { code: "ENOEXEC", description: "exec format error" };
  if (errno === 9) return { code: "EBADF", description: "bad file descriptor" };
  if (errno === (linux ? 11 : 35))
    return { code: "EAGAIN", description: "resource temporarily unavailable" };
  if (errno === (linux ? 115 : 36))
    return { code: "EINPROGRESS", description: "operation now in progress" };
  if (errno === 12) return { code: "ENOMEM", description: "not enough memory" };
  if (errno === 13) return { code: "EACCES", description: "permission denied" };
  if (errno === 14)
    return {
      code: "EFAULT",
      description: "bad address in system call argument",
    };
  if (errno === 16)
    return { code: "EBUSY", description: "resource busy or locked" };
  if (errno === 17)
    return { code: "EEXIST", description: "file already exists" };
  if (errno === 18)
    return { code: "EXDEV", description: "cross-device link not permitted" };
  if (errno === 19) return { code: "ENODEV", description: "no such device" };
  if (errno === 20) return { code: "ENOTDIR", description: "not a directory" };
  if (errno === 21)
    return { code: "EISDIR", description: "illegal operation on a directory" };
  if (errno === 22) return { code: "EINVAL", description: "invalid argument" };
  if (errno === 23)
    return { code: "ENFILE", description: "file table overflow" };
  if (errno === 24)
    return { code: "EMFILE", description: "too many open files" };
  if (errno === 25)
    return { code: "ENOTTY", description: "inappropriate ioctl for device" };
  if (errno === 26)
    return { code: "ETXTBSY", description: "text file is busy" };
  if (errno === 27) return { code: "EFBIG", description: "file too large" };
  if (errno === 28)
    return { code: "ENOSPC", description: "no space left on device" };
  if (errno === 29) return { code: "ESPIPE", description: "invalid seek" };
  if (errno === 30)
    return { code: "EROFS", description: "read-only file system" };
  if (errno === 31) return { code: "EMLINK", description: "too many links" };
  if (errno === 32) return { code: "EPIPE", description: "broken pipe" };
  if (errno === 34) return { code: "ERANGE", description: "result too large" };
  if (errno === (linux ? 36 : 63))
    return { code: "ENAMETOOLONG", description: "name too long" };
  if (errno === (linux ? 114 : 37))
    return { code: "EALREADY", description: "connection already in progress" };
  if (errno === (linux ? 38 : 78))
    return { code: "ENOSYS", description: "function not implemented" };
  if (errno === (linux ? 88 : 38))
    return { code: "ENOTSOCK", description: "socket operation on non-socket" };
  if (errno === (linux ? 89 : 39))
    return {
      code: "EDESTADDRREQ",
      description: "destination address required",
    };
  if (errno === (linux ? 39 : 66))
    return { code: "ENOTEMPTY", description: "directory not empty" };
  if (errno === (linux ? 40 : 62))
    return {
      code: "ELOOP",
      description: "too many symbolic links encountered",
    };
  if (errno === (linux ? 90 : 40))
    return { code: "EMSGSIZE", description: "message too long" };
  if (errno === (linux ? 91 : 41))
    return {
      code: "EPROTOTYPE",
      description: "protocol wrong type for socket",
    };
  if (errno === (linux ? 92 : 42))
    return { code: "ENOPROTOOPT", description: "protocol not available" };
  if (errno === (linux ? 93 : 43))
    return { code: "EPROTONOSUPPORT", description: "protocol not supported" };
  if (errno === (linux ? 94 : 44))
    return {
      code: "ESOCKTNOSUPPORT",
      description: "socket type not supported",
    };
  if (errno === (linux ? 95 : 45))
    return {
      code: "ENOTSUP",
      description: "operation not supported on socket",
    };
  if (errno === (linux ? 97 : 47))
    return {
      code: "EAFNOSUPPORT",
      description: "address family not supported",
    };
  if (errno === (linux ? 98 : 48))
    return { code: "EADDRINUSE", description: "address already in use" };
  if (errno === (linux ? 99 : 49))
    return { code: "EADDRNOTAVAIL", description: "address not available" };
  if (errno === (linux ? 100 : 50))
    return { code: "ENETDOWN", description: "network is down" };
  if (errno === (linux ? 101 : 51))
    return { code: "ENETUNREACH", description: "network is unreachable" };
  if (errno === (linux ? 103 : 53))
    return {
      code: "ECONNABORTED",
      description: "software caused connection abort",
    };
  if (errno === (linux ? 104 : 54))
    return { code: "ECONNRESET", description: "connection reset by peer" };
  if (errno === (linux ? 105 : 55))
    return { code: "ENOBUFS", description: "no buffer space available" };
  if (errno === (linux ? 106 : 56))
    return { code: "EISCONN", description: "socket is already connected" };
  if (errno === (linux ? 107 : 57))
    return { code: "ENOTCONN", description: "socket is not connected" };
  if (errno === (linux ? 108 : 58))
    return {
      code: "ESHUTDOWN",
      description: "cannot send after transport endpoint shutdown",
    };
  if (errno === (linux ? 110 : 60))
    return { code: "ETIMEDOUT", description: "connection timed out" };
  if (errno === (linux ? 111 : 61))
    return { code: "ECONNREFUSED", description: "connection refused" };
  if (errno === (linux ? 61 : 96))
    return { code: "ENODATA", description: "no data available" };
  if (errno === (linux ? 112 : 64))
    return { code: "EHOSTDOWN", description: "host is down" };
  if (errno === (linux ? 113 : 65))
    return { code: "EHOSTUNREACH", description: "host is unreachable" };
  if (errno === (linux ? 71 : 100))
    return { code: "EPROTO", description: "protocol error" };
  if (errno === (linux ? 75 : 84))
    return {
      code: "EOVERFLOW",
      description: "value too large for defined data type",
    };
  if (errno === (linux ? 84 : 92))
    return { code: "EILSEQ", description: "illegal byte sequence" };
  if (errno === (linux ? 125 : 89))
    return { code: "ECANCELED", description: "operation canceled" };
  const unknown = "Unknown system error " + String(-errno);
  return { code: unknown, description: unknown };
}
export function passwdError(status: number, linux: boolean): NativeSystemError {
  const errno = status === 0 ? 2 : status;
  const info = uvErrno(errno, linux);
  return systemError("uv_os_get_passwd", -errno, info.code, info.description);
}
export function prioritySystemError(
  syscall: string,
  errno: number,
  linux: boolean,
): NativeSystemError {
  const info = uvErrno(errno, linux);
  return systemError(syscall, -errno, info.code, info.description);
}
export function osInvalidArgType(
  name: string,
  expected: string,
  received: string,
): NativeCodedTypeError {
  return codedTypeError(
    'The "' +
      name +
      '" argument must be ' +
      expected +
      ". Received " +
      received,
    "ERR_INVALID_ARG_TYPE",
  );
}
export function osOutOfRange(
  name: string,
  range: string,
  received: string,
): NativeCodedRangeError {
  return codedRangeError(
    'The value of "' +
      name +
      '" is out of range. It must be ' +
      range +
      ". Received " +
      received,
    "ERR_OUT_OF_RANGE",
  );
}
export function describeOsArg(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return "type string ('" + value + "')";
  if (typeof value === "number")
    return (
      "type number (" +
      (value === 0 && 1 / value === -Infinity ? "-0" : String(value)) +
      ")"
    );
  if (typeof value === "boolean") return "type boolean (" + String(value) + ")";
  if (typeof value === "bigint") return "type bigint (" + String(value) + "n)";
  if (typeof value === "symbol") return "type symbol (" + String(value) + ")";
  if (typeof value === "function") return "type function";
  return "an instance of Object";
}
export function normalizeTmpdir(
  tmpdirEnv: string,
  tmpEnv: string,
  tempEnv: string,
): string {
  const raw =
    tmpdirEnv.length > 0
      ? tmpdirEnv
      : tmpEnv.length > 0
        ? tmpEnv
        : tempEnv.length > 0
          ? tempEnv
          : "/tmp";
  return raw.length > 1 && raw.endsWith("/")
    ? raw.slice(0, raw.length - 1)
    : raw;
}
export function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) +
    (bytes[offset + 1] ?? 0) * 256 +
    (bytes[offset + 2] ?? 0) * 65536 +
    (bytes[offset + 3] ?? 0) * 16777216
  );
}
export function readI32LE(bytes: Uint8Array, offset: number): number {
  const u = readU32LE(bytes, offset);
  return u >= 2147483648 ? u - 4294967296 : u;
}
export function readU64LE(bytes: Uint8Array, offset: number): number {
  return readU32LE(bytes, offset) + readU32LE(bytes, offset + 4) * 4294967296;
}
export function writeU32LE(
  bytes: Uint8Array,
  offset: number,
  value: number,
): void {
  const v = value >>> 0;
  bytes[offset] = v & 255;
  bytes[offset + 1] = (v >>> 8) & 255;
  bytes[offset + 2] = (v >>> 16) & 255;
  bytes[offset + 3] = (v >>> 24) & 255;
}
export function writeU64LE(
  bytes: Uint8Array,
  offset: number,
  value: number,
): void {
  const low = value % 4294967296;
  const high = Math.floor(value / 4294967296);
  writeU32LE(bytes, offset, low);
  writeU32LE(bytes, offset + 4, high);
}
export function decodeCStringBytes(
  bytes: Uint8Array,
  offset: number,
  maxLen: number,
): string {
  let end = offset;
  const limit = Math.min(bytes.length, offset + maxLen);
  while (end < limit && (bytes[end] ?? 0) !== 0) end++;
  return new TextDecoder("utf-8").decode(bytes.subarray(offset, end));
}
export function parseUnsignedDecimal(text: string): number {
  let start = 0;
  while (start < text.length) {
    const ch = text.charCodeAt(start);
    if (ch !== 32 && ch !== 9) break;
    start++;
  }
  let value = 0;
  let count = 0;
  for (let i = start; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch < 48 || ch > 57) break;
    value = value * 10 + (ch - 48);
    count++;
  }
  return count === 0 ? 0 : value;
}
export function parseProcMemInfoBytes(text: string, key: string): number {
  const prefix = key + ":";
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line !== undefined && line.startsWith(prefix)) {
      return parseUnsignedDecimal(line.slice(prefix.length)) * 1024;
    }
  }
  return 0;
}
export function parseProcUptimeSeconds(text: string): number {
  let end = 0;
  while (end < text.length) {
    const ch = text.charCodeAt(end);
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) break;
    end++;
  }
  const value = Number(text.slice(0, end));
  return Number.isFinite(value) && value >= 0 ? value : 0;
}
export function countSetBits(bytes: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < bytes.length; i++) {
    let b = bytes[i] ?? 0;
    while (b !== 0) {
      b &= b - 1;
      count++;
    }
  }
  return count;
}
const hexDigits = "0123456789abcdef";
function hex(value: number): string {
  let text = "";
  do {
    text = hexDigits.charAt(value % 16) + text;
    value = Math.floor(value / 16);
  } while (value > 0);
  return text;
}
export function hexByte(value: number): string {
  return hexDigits.charAt(value >> 4) + hexDigits.charAt(value & 15);
}
/** inet_ntop4: dotted decimal of the 4 bytes at `bytes[start]`. */
function ip4Name(bytes: Uint8Array, start: number): string {
  return (
    String(bytes[start] ?? 0) +
    "." +
    String(bytes[start + 1] ?? 0) +
    "." +
    String(bytes[start + 2] ?? 0) +
    "." +
    String(bytes[start + 3] ?? 0)
  );
}
/** libuv's inet_ntop6 (from BIND): the longest run of two or more zero
 * words (the first of equal runs) becomes `::`; IPv4-compatible and mapped
 * addresses end in dotted decimal. */
function ip6Name(bytes: Uint8Array): string {
  const words: number[] = [];
  for (let i = 0; i < 8; i++)
    words.push((bytes[i * 2] ?? 0) * 256 + (bytes[i * 2 + 1] ?? 0));
  let bestBase = -1,
    bestLength = 0,
    currentBase = -1,
    currentLength = 0;
  for (let i = 0; i < 8; i++) {
    if (words[i] === 0) {
      if (currentBase === -1) {
        currentBase = i;
        currentLength = 1;
      } else currentLength++;
    } else if (currentBase !== -1) {
      if (bestBase === -1 || currentLength > bestLength) {
        bestBase = currentBase;
        bestLength = currentLength;
      }
      currentBase = -1;
    }
  }
  if (currentBase !== -1 && (bestBase === -1 || currentLength > bestLength)) {
    bestBase = currentBase;
    bestLength = currentLength;
  }
  if (bestBase !== -1 && bestLength < 2) bestBase = -1;
  let text = "";
  for (let i = 0; i < 8; i++) {
    if (bestBase !== -1 && i >= bestBase && i < bestBase + bestLength) {
      if (i === bestBase) text += ":";
      continue;
    }
    if (i !== 0) text += ":";
    if (
      i === 6 &&
      bestBase === 0 &&
      (bestLength === 6 ||
        (bestLength === 7 && words[7] !== 1) ||
        (bestLength === 5 && words[5] === 65535))
    )
      return text + ip4Name(bytes, 12);
    text += hex(words[i] ?? 0);
  }
  if (bestBase !== -1 && bestBase + bestLength === 8) text += ":";
  return text;
}
/** Node's countBinaryOnes (lib/os.js), with its int32 arithmetic. */
function countBinaryOnes(value: number): number {
  let n = value - ((value >>> 1) & 0x55555555);
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0xf0f0f0f) * 0x1010101) >>> 24;
}
/** Whether `value`'s binary digits (Number#toString(2)) contain "01". */
function hasZeroThenOne(value: number): boolean {
  if (!Number.isInteger(value) || value <= 0) return false;
  let previous = 1;
  let bit = 1;
  while (bit * 2 <= value) bit *= 2;
  for (; bit >= 1; bit /= 2) {
    const current = Math.floor(value / bit) % 2;
    if (previous === 0 && current === 1) return true;
    previous = current;
  }
  return false;
}
/** parseInt(part, radix) for the digits a formatted netmask holds. */
function parseDigits(part: string, radix: number): number {
  let value = 0,
    digits = 0;
  for (let i = 0; i < part.length; i++) {
    const digit = hexDigits.indexOf(part.charAt(i));
    if (digit < 0 || digit >= radix) break;
    value = value * radix + digit;
    digits++;
  }
  return digits === 0 ? NaN : value;
}
/** Node's getCIDR (lib/os.js): the prefix length a contiguous netmask
 * names, else null. */
function cidrOf(
  address: string,
  netmask: string,
  family: string,
): string | null {
  let ones = 0,
    split = ".",
    range = 10,
    groupLength = 8,
    hasZeros = false,
    lastPosition = 0;
  if (family === "IPv6") {
    split = ":";
    range = 16;
    groupLength = 16;
  }
  for (let i = 0; i < netmask.length; i++) {
    if (netmask.charAt(i) !== split) {
      if (i + 1 < netmask.length) continue;
      i++;
    }
    const part = netmask.slice(lastPosition, i);
    lastPosition = i + 1;
    if (part === "") continue;
    if (hasZeros) {
      if (part !== "0") return null;
    } else {
      const binary = parseDigits(part, range),
        binaryOnes = countBinaryOnes(binary);
      ones += binaryOnes;
      if (binaryOnes !== groupLength) {
        if (hasZeroThenOne(binary)) return null;
        hasZeros = true;
      }
    }
  }
  return address + "/" + String(ones);
}
/** One libuv uv_interface_address_t before Node's shaping: the address and
 * netmask as libuv's 28-byte union images (a sockaddr_in6 for AF_INET6,
 * else a sockaddr_in, zeros for a null netmask; the address is at offset
 * 4 or 8 and the IPv6 scope id at 24 on both targets) and the address
 * family normalized by the reader. */
export interface InterfaceAddress {
  readonly name: string;
  readonly family: number;
  readonly address: Uint8Array;
  readonly netmask: Uint8Array;
  readonly internal: boolean;
  mac: string;
}
/** Copy six link-level address bytes into every address of interface
 * `name` and its `name:alias` aliases (libuv's phys_addr fill). */
export function assignMac(
  addresses: InterfaceAddress[],
  name: string,
  physical: Uint8Array,
): void {
  let mac = "";
  for (let i = 0; i < 6; i++)
    mac += (i === 0 ? "" : ":") + hexByte(physical[i] ?? 0);
  for (let i = 0; i < addresses.length; i++) {
    const item = addresses[i];
    if (item === undefined) throw "interface address invariant";
    if (
      item.name.startsWith(name) &&
      (item.name.length === name.length ||
        item.name.charAt(name.length) === ":")
    )
      item.mac = mac;
  }
}
/** `os.networkInterfaces()`: Node's GetInterfaceAddresses formatting
 * (uv_ip4_name/uv_ip6_name, %02x MAC) and lib/os.js grouping by name. */
export function shapeInterfaces(
  addresses: readonly InterfaceAddress[],
): Record<string, NetworkInterfaceInfo[]> {
  const result: Record<string, NetworkInterfaceInfo[]> = {};
  for (let i = 0; i < addresses.length; i++) {
    const item = addresses[i];
    if (item === undefined) throw "interface address invariant";
    const family = item.family;
    let address = "<unknown sa family>",
      netmask = "",
      name = "unknown";
    if (family === familyIPv4) {
      address = ip4Name(item.address, 4);
      netmask = ip4Name(item.netmask, 4);
      name = "IPv4";
    } else if (family === familyIPv6) {
      address = ip6Name(item.address.subarray(8, 24));
      netmask = ip6Name(item.netmask.subarray(8, 24));
      name = "IPv6";
    }
    const entry: NetworkInterfaceInfo = {
      address,
      netmask,
      family: name,
      mac: item.mac,
      internal: item.internal,
      cidr: cidrOf(address, netmask, name),
    };
    if (family === familyIPv6)
      entry.scopeid =
        (item.address[24] ?? 0) +
        (item.address[25] ?? 0) * 256 +
        (item.address[26] ?? 0) * 65536 +
        (item.address[27] ?? 0) * 16777216;
    if (Object.hasOwn(result, item.name)) {
      const existing = result[item.name];
      if (existing === undefined) throw "interface group invariant";
      existing.push(entry);
    } else {
      Object.defineProperty(result, item.name, {
        value: [entry],
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }
  return result;
}
