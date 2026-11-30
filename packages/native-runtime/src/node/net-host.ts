import {
  socket,
  bind,
  listen,
  accept,
  connect,
  getsockname,
  getpeername,
  getsockopt,
  setsockopt,
  shutdown,
  recv,
  send,
  inet_pton,
  inet_ntop,
  getaddrinfo,
  freeaddrinfo,
  getnameinfo,
  gai_strerror,
  TintAddressResult,
  TintSocketOption,
  TINT_INET_SIZE,
  TINT_INET6_SIZE,
  TINT_UNIX_ADDRESS_SIZE,
  TINT_PORT,
  TINT_AI_SIZE,
  TINT_AI_FLAGS,
  TINT_AI_FAMILY,
  TINT_AI_SOCKTYPE,
  TINT_AI_ADDR,
  TINT_AI_NEXT,
  AF_INET,
  AF_INET6,
  AF_UNIX,
  AF_UNSPEC,
  SOCK_STREAM,
  IPPROTO_TCP,
  IPPROTO_IPV6,
  SOL_SOCKET,
  SO_ERROR,
  SO_REUSEADDR,
  SO_KEEPALIVE,
  TCP_NODELAY,
  IPV6_V6ONLY,
  TINT_INET_ADDR,
  TINT_INET6_ADDR,
  TINT_UNIX_PATH,
  TINT_UNIX_SIZE,
  TINT_SOCKET_LENGTH,
  TINT_KEEPIDLE,
  EINTR,
  EAGAIN,
  EINPROGRESS,
  EALREADY,
  EISCONN,
  EADDRINUSE,
  ECONNREFUSED,
  ECONNRESET,
  EPIPE,
  SHUT_WR,
  AI_ADDRCONFIG,
  AI_V4MAPPED,
  AI_ALL,
  TINT_EAI_AGAIN,
  TINT_EAI_NONAME,
  TINT_EAI_FAMILY,
  TINT_EAI_SERVICE,
  TINT_EAI_MEMORY,
} from "tint:c/posix-network";
import { close } from "tint:c/libsystem";
import { O_NONBLOCK } from "tint:c/posix-fs";
import {
  F_GETFL,
  F_SETFL,
  F_SETFD,
  FD_CLOEXEC,
  TINT_NOSIGPIPE,
  TINT_NOSIGNAL,
  fcntl$get,
  fcntl$set,
} from "tint:c/posix-process";
import { allocate, address, release } from "tint:ffi";
import { cStringAt, viewAt, bytesAt } from "tint:ffi/unsafe";
import { encodeUTF8 } from "@tint/foundation/text/text-encoding";
import { bytes } from "./fs-syscalls.ts";
import { codedError } from "./errors.ts";

function family(version: number): number {
  if (version === 4) return AF_INET;
  if (version === 6) return AF_INET6;
  if (version === 0) return AF_UNIX;
  return AF_UNSPEC;
}
function version(familyCode: number): number {
  return familyCode === AF_INET ? 4 : familyCode === AF_INET6 ? 6 : 0;
}
export function networkNumber(name: string): number {
  switch (name) {
    case "EAGAIN":
      return -EAGAIN;
    case "EINPROGRESS":
      return -EINPROGRESS;
    case "EALREADY":
      return -EALREADY;
    case "EISCONN":
      return -EISCONN;
    case "EADDRINUSE":
      return -EADDRINUSE;
    case "ECONNREFUSED":
      return -ECONNREFUSED;
    case "ECONNRESET":
      return -ECONNRESET;
    case "EPIPE":
      return -EPIPE;
    case "ADDRCONFIG":
      return AI_ADDRCONFIG;
    case "V4MAPPED":
      return AI_V4MAPPED;
    case "ALL":
      return AI_ALL;
  }
  throw new RangeError("unknown networking constant");
}

function option(
  fd: number,
  level: number,
  name: number,
  value: number,
): number {
  const data = new Uint8Array(4);
  const view = new DataView(data.buffer);
  view.setInt32(0, value, true);
  return setsockopt(fd, level, name, data, 4);
}
export function socketOption(fd: number, name: number, value: number): number {
  switch (name) {
    case 1:
      return option(fd, IPPROTO_TCP, TCP_NODELAY, value);
    case 2:
      return option(fd, SOL_SOCKET, SO_KEEPALIVE, value);
    case 3:
      return option(fd, IPPROTO_TCP, TINT_KEEPIDLE, value);
    case 4:
      return option(fd, IPPROTO_IPV6, IPV6_V6ONLY, value);
    default:
      return option(fd, SOL_SOCKET, SO_REUSEADDR, value);
  }
}
export function socketError(fd: number): number {
  const memory = allocate(TintSocketOption.size);
  try {
    const slot = TintSocketOption.view(memory);
    const base: number = address(memory);
    slot.size = 4;
    const status = getsockopt(fd, SOL_SOCKET, SO_ERROR, base + 4, base);
    return status < 0 ? status : -slot.value;
  } finally {
    release(memory);
  }
}
function configure(fd: number): number {
  const old = fcntl$get(fd, F_GETFL);
  if (old < 0) return old;
  const listening = fcntl$set(fd, F_SETFL, old | O_NONBLOCK);
  if (listening < 0) return listening;
  const inherited = fcntl$set(fd, F_SETFD, FD_CLOEXEC);
  if (inherited < 0) return inherited;
  return TINT_NOSIGPIPE !== 0 ? option(fd, SOL_SOCKET, TINT_NOSIGPIPE, 1) : 0;
}
function adopt(fd: number): number {
  if (fd < 0) return fd;
  const status = configure(fd);
  if (status >= 0) return fd;
  close(fd);
  return status;
}
export function socketOpen(ip: number): number {
  return adopt(socket(family(ip), SOCK_STREAM, 0));
}
export function socketAccept(fd: number): number {
  let result = -EINTR;
  while (result === -EINTR) result = accept(fd, 0, 0);
  return adopt(result);
}
export function socketListen(fd: number, backlog: number): number {
  return listen(fd, backlog);
}
export function socketClose(fd: number): void {
  close(fd);
}
export function socketShutdown(fd: number): number {
  return shutdown(fd, SHUT_WR);
}
export function socketRead(fd: number, output: unknown): number {
  const view = bytes(output);
  let result = -EINTR;
  while (result === -EINTR) result = recv(fd, view, view.length, 0);
  return result;
}
export function socketWrite(fd: number, input: unknown): number {
  const view = bytes(input);
  let result = -EINTR;
  while (result === -EINTR) result = send(fd, view, view.length, TINT_NOSIGNAL);
  return result;
}

function addressLength(ip: number): number {
  return ip === 4
    ? TINT_INET_SIZE
    : ip === 6
      ? TINT_INET6_SIZE
      : TINT_UNIX_ADDRESS_SIZE;
}
function addressOffset(ip: number): number {
  return ip === 4 ? TINT_INET_ADDR : TINT_INET6_ADDR;
}
function writeAddress(
  memory: Uint8Array,
  host: string,
  port: number,
  ip: number,
): number {
  const base: number = address(memory);
  if (ip === 0) {
    const path = encodeUTF8(host);
    if (
      path.length === 0 ||
      path.length >= TINT_UNIX_SIZE ||
      host.includes("\0")
    )
      throw new RangeError("invalid Unix socket path");
    const length = TINT_UNIX_PATH + path.length + 1;
    memory[TINT_SOCKET_LENGTH] = AF_UNIX;
    if (TINT_SOCKET_LENGTH !== 0) memory[0] = length;
    memory.set(path, TINT_UNIX_PATH);
    return length;
  }
  memory[TINT_SOCKET_LENGTH] = family(ip);
  new DataView(memory.buffer).setUint16(TINT_PORT, port, false);
  const length = addressLength(ip);
  if (TINT_SOCKET_LENGTH !== 0) memory[0] = length;
  if (inet_pton(family(ip), host, base + addressOffset(ip)) !== 1)
    throw new RangeError("invalid IP address");
  return length;
}
export function socketAddressAction(
  fd: number,
  host: string,
  port: number,
  ip: number,
  binding: boolean,
): number {
  const memory = allocate(addressLength(ip));
  try {
    const length = writeAddress(memory, host, port, ip);
    const base: number = address(memory);
    return binding ? bind(fd, base, length) : connect(fd, base, length);
  } finally {
    release(memory);
  }
}
function textAddress(base: number, ip: number): string {
  const output = allocate(64);
  try {
    const ptr: number = address(output);
    return inet_ntop(family(ip), base + addressOffset(ip), ptr, 64) === 0
      ? ""
      : cStringAt(ptr);
  } finally {
    release(output);
  }
}
export function socketName(fd: number, peer: boolean): string {
  const memory = allocate(136);
  try {
    const base: number = address(memory);
    const length = new DataView(memory.buffer);
    length.setUint32(128, 128, true);
    const status = peer
      ? getpeername(fd, base, base + 128)
      : getsockname(fd, base, base + 128);
    if (status < 0) return "";
    const ip = version(memory[TINT_SOCKET_LENGTH] ?? 0);
    if (ip === 0) return "";
    const port = length.getUint16(TINT_PORT, false);
    return String(ip) + "|" + textAddress(base, ip) + "|" + String(port);
  } finally {
    release(memory);
  }
}
export function ipVersion(host: string): number {
  if (host.includes("\0")) return 0;
  // Darwin's inet_pton accepts padded dotted-decimal octets. Node uses
  // strict IPv4 spelling, including the dotted suffix of IPv6 literals.
  if (host.includes(".")) {
    const dotted = host.slice(host.lastIndexOf(":") + 1);
    for (const octet of dotted.split("."))
      if (octet.length > 1 && octet[0] === "0") return 0;
  }
  const output = allocate(16);
  try {
    const ptr: number = address(output);
    if (inet_pton(AF_INET, host, ptr) === 1) return 4;
    if (inet_pton(AF_INET6, host, ptr) === 1) return 6;
    return 0;
  } finally {
    release(output);
  }
}

function dnsFailure(status: number, operation: string, host: string): never {
  let code = "EAI_FAIL";
  if (Math.abs(status) === TINT_EAI_NONAME) code = "ENOTFOUND";
  else if (Math.abs(status) === TINT_EAI_AGAIN) code = "EAI_AGAIN";
  else if (Math.abs(status) === TINT_EAI_FAMILY) code = "EAI_FAMILY";
  else if (Math.abs(status) === TINT_EAI_SERVICE) code = "EAI_SERVICE";
  else if (Math.abs(status) === TINT_EAI_MEMORY) code = "EAI_MEMORY";
  const detail = gai_strerror(status);
  const message = operation + " " + code + " " + host;
  if (detail === 0) throw codedError(message, code, status);
  throw codedError(message + ": " + cStringAt(detail), code, status);
}
export function lookupAddresses(
  host: string,
  ip: number,
  flags: number,
): string {
  const hints = allocate(TINT_AI_SIZE);
  const output = allocate(TintAddressResult.size);
  try {
    const hint = new DataView(hints.buffer);
    hint.setInt32(TINT_AI_FAMILY, family(ip === 0 ? -1 : ip), true);
    hint.setInt32(TINT_AI_SOCKTYPE, SOCK_STREAM, true);
    hint.setInt32(TINT_AI_FLAGS, flags, true);
    const hp: number = address(hints),
      op: number = address(output);
    const status = getaddrinfo(host, 0, hp, op);
    if (status !== 0) dnsFailure(status, "getaddrinfo", host);
    const head = TintAddressResult.view(output).head;
    try {
      const result: string[] = [];
      let current: number = head;
      while (current !== 0) {
        const entry = bytesAt(current + TINT_AI_FAMILY, 4);
        const ip = version((entry[0] ?? 0) | ((entry[1] ?? 0) << 8));
        const sockaddr = viewAt(TintAddressResult, current + TINT_AI_ADDR).head;
        if (ip !== 0 && sockaddr !== 0) {
          const address = textAddress(sockaddr, ip);
          if (address !== "") result.push(String(ip) + "|" + address);
        }
        current = viewAt(TintAddressResult, current + TINT_AI_NEXT).head;
      }
      return result.join("\n");
    } finally {
      if (head !== 0) freeaddrinfo(head);
    }
  } finally {
    release(output);
    release(hints);
  }
}
export function lookupAddressService(
  host: string,
  port: number,
  ip: number,
): string {
  const memory = allocate(1152);
  try {
    const length = writeAddress(memory, host, port, ip);
    const base: number = address(memory);
    const status = getnameinfo(
      base,
      length,
      base + 32,
      1025,
      base + 1060,
      80,
      0,
    );
    if (status !== 0) dnsFailure(status, "getnameinfo", host);
    return cStringAt(base + 32) + "\n" + cStringAt(base + 1060);
  } finally {
    release(memory);
  }
}
