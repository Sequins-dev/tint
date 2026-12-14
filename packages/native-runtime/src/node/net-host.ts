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
  recvfrom,
  sendto,
  if_nametoindex,
  inet_pton,
  inet_ntop,
  getaddrinfo,
  freeaddrinfo,
  getnameinfo,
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
  SOCK_DGRAM,
  SO_BROADCAST,
  SO_RCVBUF,
  SO_SNDBUF,
  IPPROTO_IP,
  IP_TTL,
  IP_MULTICAST_TTL,
  IP_MULTICAST_LOOP,
  IP_ADD_MEMBERSHIP,
  IP_DROP_MEMBERSHIP,
  IPV6_UNICAST_HOPS,
  IPV6_MULTICAST_HOPS,
  IPV6_MULTICAST_LOOP,
  IPV6_JOIN_GROUP,
  IPV6_LEAVE_GROUP,
  TINT_IP_MREQ_SIZE,
  TINT_IP_MREQ_INTERFACE,
  TINT_IPV6_MREQ_SIZE,
  TINT_IPV6_MREQ_INTERFACE,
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
  EAFNOSUPPORT,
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
import { close, unlink } from "tint:c/libsystem";
import {
  open,
  read,
  O_RDONLY,
  O_CLOEXEC,
  O_NONBLOCK,
  EIO,
  EINVAL,
} from "tint:c/posix-fs";
import {
  __error,
  __errno_location,
  hasDarwinErrno,
  hasLinuxErrno,
} from "tint:c/posix-fs-errno";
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
import {
  createUTF8Decoder,
  decodeUTF8,
  encodeUTF8,
} from "@tint/foundation/text/text-encoding";
import { callObjectValue, programRealmCore } from "@tint/js-runtime/objects";
import { adoptNodeBuffer } from "./buffer.ts";
import { bytes } from "./fs-syscalls.ts";
import { uvErrno } from "./os.ts";
import { submitRawBlockingJob } from "./crypto-jobs.ts";

const maxSocketReadSize = 65536;
const isLinux = TINT_SOCKET_LENGTH === 0;
const SO_LINGER = isLinux ? 13 : 0x0080;
// Reusable native scratch buffers avoid zero-filling 64 KiB on every recv() /
// recvfrom() (including EAGAIN/EOF) and prevent small chunks from pinning 64 KiB.
let tcpReadScratch: Uint8Array | undefined = undefined;
let udpReadScratch: Uint8Array | undefined = undefined;
let udpAddrMemory: Uint8Array | undefined = undefined;
let textAddrMemory: Uint8Array | undefined = undefined;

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
    case "IS_LINUX":
      return TINT_SOCKET_LENGTH === 0 ? 1 : 0;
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
/** Configures SO_LINGER { l_onoff: 1, l_linger: 0 } so close() sends TCP RST. */
export function socketLingerZero(fd: number): number {
  const data = new Uint8Array(8);
  const view = new DataView(data.buffer);
  view.setInt32(0, 1, true);
  view.setInt32(4, 0, true);
  return setsockopt(fd, SOL_SOCKET, SO_LINGER, data, 8);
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
/** Read up to `maxLength` bytes into a reusable native scratch buffer,
 * returning a negative errno or 0 (EOF) without allocating, or a right-sized
 * Buffer whose backing store matches the received byte length. */
export function socketReadChunk(fd: number, maxLength: number): unknown {
  let scratch = tcpReadScratch;
  if (scratch === undefined) {
    scratch = new Uint8Array(maxSocketReadSize);
    tcpReadScratch = scratch;
  }
  const limit = Math.min(maxSocketReadSize, Math.max(1, maxLength));
  let received = -EINTR;
  while (received === -EINTR) received = recv(fd, scratch, limit, 0);
  if (received <= 0) return received;
  if (received === maxSocketReadSize) {
    tcpReadScratch = undefined;
    return adoptNodeBuffer(programRealmCore(), scratch);
  }
  const chunk = new Uint8Array(received);
  chunk.set(scratch.subarray(0, received));
  return adoptNodeBuffer(programRealmCore(), chunk);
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
  let output = textAddrMemory;
  if (output === undefined) {
    output = allocate(64);
    textAddrMemory = output;
  }
  const ptr: number = address(output);
  return inet_ntop(family(ip), base + addressOffset(ip), ptr, 64) === 0
    ? ""
    : cStringAt(ptr);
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

const resolverSystemError = 11; // EAI_SYSTEM on Darwin and Linux.
const resolverNameRequired = isLinux ? 8 : 4; // NI_NAMEREQD.

function resolverStatus(status: number): string {
  if (Math.abs(status) !== resolverSystemError) return String(status) + "\n";
  let pointer = 0;
  if (hasDarwinErrno()) pointer = __error();
  if (hasLinuxErrno()) pointer = __errno_location();
  if (pointer === 0) return String(-EIO) + "|\n";
  const data = bytesAt(pointer, 4);
  const errno =
    (data[0] ?? 0) |
    ((data[1] ?? 0) << 8) |
    ((data[2] ?? 0) << 16) |
    ((data[3] ?? 0) << 24);
  return String(errno > 0 ? -errno : -EIO) + "|\n";
}

/** Maps a resolver status from a lookup completion to Node's `code|errno`. */
export function lookupFailure(status: string): string {
  const system = status.endsWith("|");
  const abs = Math.abs(Number(system ? status.slice(0, -1) : status));
  let code = "EAI_FAIL";
  let errno = -3004;
  if (system) {
    code = uvErrno(abs, isLinux).code;
    errno = -abs;
  } else if (abs === TINT_EAI_NONAME) {
    code = "ENOTFOUND";
    errno = -3008;
  } else if (abs === (isLinux ? 5 : 7)) {
    // EAI_NODATA
    code = "ENOTFOUND";
    errno = -3007;
  } else if (abs === TINT_EAI_AGAIN) {
    code = "EAI_AGAIN";
    errno = -3001;
  } else if (abs === (isLinux ? 9 : 1)) {
    // EAI_ADDRFAMILY
    code = "EAI_ADDRFAMILY";
    errno = -3000;
  } else if (abs === (isLinux ? 1 : 3)) {
    // EAI_BADFLAGS
    code = "EAI_BADFLAGS";
    errno = -3002;
  } else if (abs === TINT_EAI_FAMILY) {
    code = "EAI_FAMILY";
    errno = -3005;
  } else if (abs === TINT_EAI_MEMORY) {
    code = "EAI_MEMORY";
    errno = -3006;
  } else if (abs === TINT_EAI_SERVICE) {
    code = "EAI_SERVICE";
    errno = -3010;
  } else if (abs === (isLinux ? 7 : 10)) {
    // EAI_SOCKTYPE
    code = "EAI_SOCKTYPE";
    errno = -3011;
  } else if (abs === (isLinux ? 12 : 14)) {
    // EAI_OVERFLOW
    code = "EAI_OVERFLOW";
    errno = -3009;
  } else if (!isLinux && abs === 12) {
    // EAI_BADHINTS
    code = "EAI_BADHINTS";
    errno = -3013;
  } else if (!isLinux && abs === 13) {
    // EAI_PROTOCOL
    code = "EAI_PROTOCOL";
    errno = -3014;
  }
  return code + "|" + String(errno);
}
function resolveAddresses(host: string, ip: number, flags: number): string {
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
    if (status !== 0) return resolverStatus(status);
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
      return "0\n" + result.join("\n");
    } finally {
      if (head !== 0) freeaddrinfo(head);
    }
  } finally {
    release(output);
    release(hints);
  }
}
function resolveService(host: string, port: number, ip: number): string {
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
      resolverNameRequired,
    );
    if (status !== 0) return resolverStatus(status);
    return "0\n" + cStringAt(base + 32) + "\n" + cStringAt(base + 1060);
  } finally {
    release(memory);
  }
}

/** The blocking helper decodes a copied request in its own hosted context.
 * A reply carries the libc status followed by a copied string result. */
export function performDnsJob(request: string): string {
  const first = request.indexOf("|", 1);
  const second = request.indexOf("|", first + 1);
  const ip = Number(request.slice(1, first));
  const value = Number(request.slice(first + 1, second));
  const host = request.slice(second + 1);
  return request[0] === "a"
    ? resolveAddresses(host, ip, value)
    : resolveService(host, value, ip);
}

// A helper that throws reports the generic resolver failure (EAI_FAIL).
const helperFailure = "fail\n";

function completeLookup(done: unknown, reply: string): void {
  const end = reply.indexOf("\n");
  const called = callObjectValue(
    done,
    undefined,
    [reply.slice(0, end), reply.slice(end + 1)],
    programRealmCore().object,
  );
  if (called.error !== "none") throw called.value;
}

let lookupJobs = false;

/** The program's blocking helpers dispatch resolver requests; the host calls
 * this once on the loop thread before any lookup. */
export function enableLookupJobs(): void {
  lookupJobs = true;
}

/** Resolves on a blocking-pool helper when the program's helpers dispatch
 * resolver requests, so the loop keeps turning (a pending lookup holds the
 * loop open). Otherwise, or if the bounded pool refuses the request,
 * resolution runs on the loop thread.
 * `done(status, value)` receives "0" and the copied result on success, or a
 * status for `lookupFailure`; it may run before this call returns. */
function submitLookup(request: string, done: unknown): void {
  let submitted = false;
  if (lookupJobs) {
    try {
      submitted = submitRawBlockingJob("d:" + request, {
        onComplete(failed: boolean, result: string): void {
          completeLookup(done, failed ? helperFailure : result);
        },
        onAbort(): void {
          // The owning event loop is closing and delivers no more callbacks.
        },
      });
    } catch {
      submitted = false;
    }
  }
  if (!submitted) completeLookup(done, performDnsJob(request));
}

export function lookupAddresses(
  host: string,
  ip: number,
  flags: number,
  done: unknown,
): void {
  submitLookup("a" + ip + "|" + flags + "|" + host, done);
}

export function lookupAddressService(
  host: string,
  port: number,
  ip: number,
  done: unknown,
): void {
  submitLookup("s" + ip + "|" + port + "|" + host, done);
}

export function datagramOpen(ip: number): number {
  return adopt(socket(family(ip), SOCK_DGRAM, 0));
}
export function datagramDisconnect(fd: number): number {
  const memory = allocate(TINT_INET_SIZE);
  try {
    memory[TINT_SOCKET_LENGTH] = AF_UNSPEC;
    const base: number = address(memory);
    let status = -EINTR;
    while (status === -EINTR) status = connect(fd, base, TINT_INET_SIZE);
    // BSD disconnects first, then reports failure to connect to AF_UNSPEC.
    if (
      TINT_SOCKET_LENGTH !== 0 &&
      (status === -EAFNOSUPPORT || status === -EINVAL) &&
      socketName(fd, true) === ""
    )
      return 0;
    return status;
  } finally {
    release(memory);
  }
}
export function datagramRead(fd: number, value: unknown): string {
  const output = bytes(value);
  const memory = allocate(136);
  try {
    const base: number = address(memory);
    const view = new DataView(memory.buffer);
    view.setUint32(128, 128, true);
    let size = -EINTR;
    while (size === -EINTR)
      size = recvfrom(fd, output, output.length, 0, base, base + 128);
    if (size < 0) return String(size);
    const ip = version(memory[TINT_SOCKET_LENGTH] ?? 0);
    return (
      String(size) +
      "|" +
      String(ip) +
      "|" +
      textAddress(base, ip) +
      "|" +
      String(view.getUint16(TINT_PORT, false))
    );
  } finally {
    release(memory);
  }
}
/** Receive one UDP datagram into a reusable native scratch buffer; follow a
 * non-negative size with `datagramTake(size)` before the next receive. */
export function datagramRecv(fd: number): string {
  let scratch = udpReadScratch;
  if (scratch === undefined) {
    scratch = new Uint8Array(maxSocketReadSize);
    udpReadScratch = scratch;
  }
  let memory = udpAddrMemory;
  if (memory === undefined) {
    memory = allocate(136);
    udpAddrMemory = memory;
  }
  const base: number = address(memory);
  const view = new DataView(memory.buffer);
  view.setUint32(128, 128, true);
  let size = -EINTR;
  while (size === -EINTR)
    size = recvfrom(fd, scratch, maxSocketReadSize, 0, base, base + 128);
  if (size < 0) return size === -EAGAIN ? "" : String(size);
  const ip = version(memory[TINT_SOCKET_LENGTH] ?? 0);
  return (
    String(size) +
    "|" +
    String(ip) +
    "|" +
    textAddress(base, ip) +
    "|" +
    String(view.getUint16(TINT_PORT, false))
  );
}
export function datagramTake(size: number): unknown {
  const scratch = udpReadScratch;
  if (size === maxSocketReadSize && scratch !== undefined) {
    udpReadScratch = undefined;
    return adoptNodeBuffer(programRealmCore(), scratch);
  }
  const chunk = new Uint8Array(size);
  if (size > 0 && scratch !== undefined) chunk.set(scratch.subarray(0, size));
  return adoptNodeBuffer(programRealmCore(), chunk);
}
export function datagramSend(
  fd: number,
  value: unknown,
  host: string,
  port: number,
  ip: number,
): number {
  if (host === "") return socketWrite(fd, value);
  const data = bytes(value);
  const memory = allocate(addressLength(ip));
  try {
    const length = writeAddress(memory, host, port, ip);
    const base: number = address(memory);
    let size = -EINTR;
    while (size === -EINTR)
      size = sendto(fd, data, data.length, TINT_NOSIGNAL, base, length);
    return size;
  } finally {
    release(memory);
  }
}
export function datagramOption(
  fd: number,
  ip: number,
  name: string,
  value: number,
): number {
  switch (name) {
    case "broadcast":
      return option(fd, SOL_SOCKET, SO_BROADCAST, value);
    case "reuse":
      return option(fd, SOL_SOCKET, SO_REUSEADDR, value);
    case "ipv6Only":
      return option(fd, IPPROTO_IPV6, IPV6_V6ONLY, value);
    case "recv":
      return option(fd, SOL_SOCKET, SO_RCVBUF, value);
    case "send":
      return option(fd, SOL_SOCKET, SO_SNDBUF, value);
    case "ttl":
      return ip === 4
        ? option(fd, IPPROTO_IP, IP_TTL, value)
        : option(fd, IPPROTO_IPV6, IPV6_UNICAST_HOPS, value);
    default:
      if (ip === 6)
        return option(
          fd,
          IPPROTO_IPV6,
          name === "loop" ? IPV6_MULTICAST_LOOP : IPV6_MULTICAST_HOPS,
          value,
        );
      return setsockopt(
        fd,
        IPPROTO_IP,
        name === "loop" ? IP_MULTICAST_LOOP : IP_MULTICAST_TTL,
        new Uint8Array([value]),
        1,
      );
  }
}
export function datagramBufferSize(fd: number, receiving: boolean): number {
  const memory = allocate(TintSocketOption.size);
  try {
    const slot = TintSocketOption.view(memory);
    const base: number = address(memory);
    slot.size = 4;
    const result = getsockopt(
      fd,
      SOL_SOCKET,
      receiving ? SO_RCVBUF : SO_SNDBUF,
      base + 4,
      base,
    );
    return result < 0 ? result : slot.value;
  } finally {
    release(memory);
  }
}
export function datagramMembership(
  fd: number,
  ip: number,
  group: string,
  local: string,
  add: boolean,
): number {
  const memory = allocate(ip === 4 ? TINT_IP_MREQ_SIZE : TINT_IPV6_MREQ_SIZE);
  try {
    const base: number = address(memory);
    if (inet_pton(family(ip), group, base) !== 1)
      throw new RangeError("Invalid multicast address");
    if (ip === 4) {
      if (
        local !== "" &&
        inet_pton(AF_INET, local, base + TINT_IP_MREQ_INTERFACE) !== 1
      )
        throw new RangeError("Invalid IPv4 multicast interface");
      return setsockopt(
        fd,
        IPPROTO_IP,
        add ? IP_ADD_MEMBERSHIP : IP_DROP_MEMBERSHIP,
        memory,
        memory.length,
      );
    }
    if (local !== "") {
      const interfaceName = local.slice(local.lastIndexOf("%") + 1);
      const numeric = Number(interfaceName);
      const index =
        numeric > 0 && Number.isInteger(numeric)
          ? numeric
          : if_nametoindex(interfaceName);
      if (index === 0) throw new RangeError("Invalid IPv6 multicast interface");
      new DataView(memory.buffer).setUint32(
        TINT_IPV6_MREQ_INTERFACE,
        index,
        true,
      );
    }
    return setsockopt(
      fd,
      IPPROTO_IPV6,
      add ? IPV6_JOIN_GROUP : IPV6_LEAVE_GROUP,
      memory,
      memory.length,
    );
  } finally {
    release(memory);
  }
}

function nullTerminatedPath(path: string): Uint8Array {
  const encoded = encodeUTF8(path);
  const out = new Uint8Array(encoded.length + 1);
  out.set(encoded, 0);
  return out;
}

export function socketUnlinkPath(path: string): void {
  if (path.length === 0) return;
  unlink(nullTerminatedPath(path));
}

export function readTextFileSyncOrEmpty(path: string): string {
  const fd = open(nullTerminatedPath(path), O_RDONLY | O_CLOEXEC, 0);
  if (fd < 0) return "";
  try {
    const chunk = new Uint8Array(4096);
    const decoder = createUTF8Decoder();
    let result = "";
    while (true) {
      let n = -EINTR;
      while (n === -EINTR) n = read(fd, chunk, chunk.length);
      if (n <= 0) break;
      const part = decodeUTF8(
        decoder,
        n === chunk.length ? chunk : chunk.subarray(0, n),
        true,
      );
      if (part !== undefined) result += part;
    }
    const tail = decodeUTF8(decoder, new Uint8Array(0), false);
    if (tail !== undefined) result += tail;
    return result;
  } finally {
    close(fd);
  }
}
