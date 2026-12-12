import { Buffer } from "node:buffer";
import { EventEmitter, addAbortListener } from "./events.ts";
import { channel } from "./diagnostics-channel.ts";

const onUdpSocket = channel("udp.socket");
import { invalidArgument, outOfRange } from "./coded-errors.ts";
import {
  readReady,
  writeReady,
  failed,
  watch,
  type Watch,
} from "./net-readiness.ts";
import {
  netTurn,
  findAddresses,
  lookupMissing,
  socketStatusError,
} from "./dns-core.ts";
import {
  datagramOpen,
  datagramDisconnect,
  datagramRecv,
  datagramTake,
  datagramSend,
  datagramOption,
  datagramBufferSize,
  datagramMembership,
  networkNumber,
  socketAddressAction,
  socketClose,
  socketName,
  socketError,
} from "./net-host.ts";

type Listener = (...args: unknown[]) => unknown;
export interface SocketOptions {
  type: "udp4" | "udp6";
  reuseAddr?: boolean;
  ipv6Only?: boolean;
  recvBufferSize?: number;
  sendBufferSize?: number;
  signal?: AbortSignal;
}
interface Endpoint {
  port: number;
  address: string;
  family: string;
}
interface Datagram {
  bytes: Uint8Array;
  target?: { host: string } | { failure: unknown };
  port: number;
  done: Listener | undefined;
}
function error(code: string, text: string): Error {
  return Object.assign(new Error(text), { code });
}
function requireStatus(
  value: number,
  syscall: string,
  address?: string,
  port?: number,
): number {
  if (value < 0) throw socketStatusError(value, syscall, address, port);
  return value;
}
function describePortValue(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value === "string") return "type string ('" + value + "')";
  if (typeof value === "object") return "an instance of Object";
  return "type " + typeof value + " (" + String(value) + ")";
}
function portNumber(value: unknown, zero: boolean): number {
  const port = Number(value);
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    !Number.isInteger(port) ||
    port < (zero ? 0 : 1) ||
    port > 65535
  )
    throw Object.assign(
      new RangeError(
        "Port should be " +
          (zero ? ">= 0" : "> 0") +
          " and < 65536. Received " +
          describePortValue(value) +
          ".",
      ),
      { code: "ERR_SOCKET_BAD_PORT" },
    );
  return port;
}
function callback(value: unknown): Listener | undefined {
  return typeof value === "function"
    ? (...args) => Reflect.apply(value, undefined, args)
    : undefined;
}
function wildcard(family: number): string {
  return family === 4 ? "0.0.0.0" : "::";
}
function resolveHost(
  host: unknown,
  family: number,
  fallback: string,
  done: (error: unknown, address: string) => void,
): void {
  if (host === undefined || host === "") {
    done(null, fallback);
    return;
  }
  if (typeof host !== "string") {
    done(invalidArgument("address", "a string", host), "");
    return;
  }
  findAddresses(host, family, 0, "verbatim", (failure, results) => {
    const first = results[0];
    if (failure !== null || first === undefined || first.family !== family)
      done(failure ?? lookupMissing(host), "");
    else done(null, first.address);
  });
}
function payload(value: unknown): Uint8Array {
  if (typeof value === "string") return Buffer.from(value);
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value))
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return Buffer.concat(value.map(payload));
  throw invalidArgument(
    "msg",
    "a string, ArrayBufferView or an array of those",
    value,
  );
}
const again = networkNumber("EAGAIN");
export class Socket extends EventEmitter {
  readonly type: "udp4" | "udp6";
  readonly #family: number;
  readonly #options: SocketOptions;
  #fd = -1;
  #watch: Watch | undefined = undefined;
  #interestMask = 0;
  #reference = true;
  #bound = false;
  #binding = false;
  #bindingWaiters: (() => void)[] = [];
  #connected = false;
  #connecting = false;
  #closed = false;
  #draining = false;
  #queue: Datagram[] = [];
  constructor(options: SocketOptions | "udp4" | "udp6", listener?: Listener) {
    super();
    this.#options = typeof options === "string" ? { type: options } : options;
    this.type = this.#options.type;
    if (this.type !== "udp4" && this.type !== "udp6")
      throw error(
        "ERR_SOCKET_BAD_TYPE",
        "Bad socket type specified. Valid types are: udp4, udp6",
      );
    this.#family = this.type === "udp4" ? 4 : 6;
    if (listener !== undefined) this.on("message", listener);
    const signal = this.#options.signal;
    if (signal !== undefined) {
      if (!(signal instanceof AbortSignal))
        throw invalidArgument("signal", "an AbortSignal", signal);
      const abort = (): void => {
        if (!this.#closed) this.close();
      };
      if (signal.aborted) netTurn(abort);
      else {
        const subscription = addAbortListener(signal, abort);
        this.once("close", () => {
          subscription[Symbol.dispose]?.();
        });
      }
    }
    if (onUdpSocket.hasSubscribers) onUdpSocket.publish({ socket: this });
  }
  #check(): void {
    if (this.#closed)
      throw error("ERR_SOCKET_DGRAM_NOT_RUNNING", "Not running");
  }
  #open(): void {
    if (this.#fd >= 0) return;
    const fd = requireStatus(datagramOpen(this.#family), "socket");
    try {
      if (this.#options.reuseAddr === true)
        requireStatus(
          datagramOption(fd, this.#family, "reuse", 1),
          "setsockopt",
        );
      if (this.#family === 6 && this.#options.ipv6Only === true)
        requireStatus(
          datagramOption(fd, this.#family, "ipv6Only", 1),
          "setsockopt",
        );
      this.#fd = fd;
    } catch (failure) {
      socketClose(fd);
      throw failure;
    }
  }
  #bind(port: number, host: string): void {
    this.#open();
    requireStatus(
      socketAddressAction(this.#fd, host, port, this.#family, true),
      "bind",
      host,
      port,
    );
    this.#bound = true;
    this.#interestMask = readReady;
    this.#watch = watch(this.#fd, readReady, (flags) => {
      if ((flags & failed) !== 0) {
        const status = socketError(this.#fd);
        if (status < 0)
          this.emit("error", socketStatusError(status, "recvmsg"));
      }
      if ((flags & readReady) !== 0) this.#receive();
      if ((flags & writeReady) !== 0) this.#flush();
    });
    if (!this.#reference) this.#watch.unref();
    if (this.#options.recvBufferSize !== undefined)
      this.setRecvBufferSize(this.#options.recvBufferSize);
    if (this.#options.sendBufferSize !== undefined)
      this.setSendBufferSize(this.#options.sendBufferSize);
    this.emit("listening");
  }
  bind(first?: unknown, second?: unknown, third?: unknown): Socket {
    this.#check();
    if (this.#bound || this.#binding)
      throw error("ERR_SOCKET_ALREADY_BOUND", "Socket is already bound");
    const options = first !== null && typeof first === "object";
    const value = options ? Reflect.get(first, "port") : first;
    const port = portNumber(
      value === undefined || typeof value === "function" ? 0 : value,
      true,
    );
    const host = options
      ? Reflect.get(first, "address")
      : typeof second === "string"
        ? second
        : undefined;
    const done = callback(third) ?? callback(second) ?? callback(first);
    if (done !== undefined) this.once("listening", done);
    this.#binding = true;
    netTurn(() => {
      if (this.#closed) return;
      resolveHost(
        host,
        this.#family,
        wildcard(this.#family),
        (failure, address) => {
          if (this.#closed) return;
          this.#binding = false;
          for (const resume of this.#bindingWaiters.splice(0)) netTurn(resume);
          try {
            if (failure !== null) throw failure;
            this.#bind(port, address);
          } catch (error) {
            if (done !== undefined) this.off("listening", done);
            this.emit("error", error);
          }
        },
      );
    });
    return this;
  }
  #withBinding(action: () => void, done: Listener | undefined): void {
    const run = (): void => {
      if (this.#closed) {
        done?.(error("ERR_SOCKET_DGRAM_NOT_RUNNING", "Not running"));
        return;
      }
      if (this.#binding) {
        this.#bindingWaiters.push(run);
        return;
      }
      try {
        if (!this.#bound) this.#bind(0, wildcard(this.#family));
      } catch (failure) {
        if (done === undefined) this.emit("error", failure);
        else done(failure);
        return;
      }
      if (!this.#closed) action();
      else done?.(error("ERR_SOCKET_DGRAM_NOT_RUNNING", "Not running"));
    };
    netTurn(run);
  }
  connect(
    port: number,
    address?: string | Listener,
    listener?: Listener,
  ): void {
    this.#check();
    if (this.#connecting || this.#connected)
      throw error("ERR_SOCKET_DGRAM_IS_CONNECTED", "Already connected");
    const endpoint = portNumber(port, false);
    const done = callback(address) ?? listener;
    this.#connecting = true;
    const fail = (failure: unknown): void => {
      this.#connecting = false;
      if (done === undefined) this.emit("error", failure);
      else done(failure);
    };
    this.#withBinding(() => {
      resolveHost(
        typeof address === "string" ? address : undefined,
        this.#family,
        this.#family === 4 ? "127.0.0.1" : "::1",
        (failure, host) => {
          if (this.#closed) return;
          try {
            if (failure !== null) throw failure;
            requireStatus(
              socketAddressAction(
                this.#fd,
                host,
                endpoint,
                this.#family,
                false,
              ),
              "connect",
              host,
              endpoint,
            );
          } catch (error) {
            fail(error);
            return;
          }
          this.#connecting = false;
          this.#connected = true;
          done?.();
          this.emit("connect");
        },
      );
    }, fail);
  }
  disconnect(): void {
    this.#check();
    if (!this.#connected)
      throw error("ERR_SOCKET_DGRAM_NOT_CONNECTED", "Not connected");
    requireStatus(datagramDisconnect(this.#fd), "disconnect");
    this.#connected = false;
  }
  #endpoint(peer: boolean): Endpoint {
    this.#check();
    if (peer && !this.#connected)
      throw error("ERR_SOCKET_DGRAM_NOT_CONNECTED", "Not connected");
    const text = socketName(this.#fd, peer);
    if (text === "")
      throw Object.assign(
        new Error(peer ? "getpeername EBADF" : "getsockname EBADF"),
        { code: "EBADF" },
      );
    const [family, address, port] = text.split("|");
    return {
      address: address ?? "",
      family: family === "4" ? "IPv4" : "IPv6",
      port: Number(port),
    };
  }
  address(): Endpoint {
    return this.#endpoint(false);
  }
  remoteAddress(): Endpoint {
    return this.#endpoint(true);
  }
  send(message: unknown, ...argumentsList: unknown[]): void {
    this.#check();
    let data = payload(message);
    const args = argumentsList.slice();
    const done = callback(args[args.length - 1]);
    if (done !== undefined) args.pop();
    if (args.length >= 3 || (this.#connected && args.length === 2)) {
      const offset = Number(args.shift());
      const length = Number(args.shift());
      if (!Number.isInteger(offset) || offset < 0 || offset > data.length)
        throw outOfRange("offset", "within the message", offset);
      if (
        !Number.isInteger(length) ||
        length < 0 ||
        offset + length > data.length
      )
        throw outOfRange("length", "within the message", length);
      data = data.subarray(offset, offset + length);
    }
    if (this.#connected && args.length > 0)
      throw error("ERR_SOCKET_DGRAM_IS_CONNECTED", "Already connected");
    const port = this.#connected ? 0 : portNumber(args[0], false);
    const connected = this.#connected;
    this.#withBinding(() => {
      const item: Datagram = { bytes: data, port, done };
      this.#queue.push(item);
      if (connected) {
        item.target = { host: "" };
        this.#flush();
      } else {
        resolveHost(
          args[1],
          this.#family,
          this.#family === 4 ? "127.0.0.1" : "::1",
          (failure, host) => {
            if (this.#closed) return;
            item.target = failure === null ? { host } : { failure };
            this.#flush();
          },
        );
      }
    }, done);
  }
  #flush(): void {
    if (this.#draining || this.#closed) return;
    this.#draining = true;
    let blocked = false;
    try {
      while (!this.#closed) {
        const item = this.#queue[0];
        const target = item?.target;
        if (item === undefined || target === undefined) break;
        if ("failure" in target) {
          this.#queue.shift();
          if (item.done === undefined) this.emit("error", target.failure);
          else item.done(target.failure);
          continue;
        }
        const host = target.host;
        const status = datagramSend(
          this.#fd,
          item.bytes,
          host,
          item.port,
          this.#family,
        );
        if (status === again) {
          blocked = true;
          break;
        }
        this.#queue.shift();
        if (status < 0) {
          const failure = socketStatusError(
            status,
            "send",
            host === "" ? undefined : host,
            host === "" ? undefined : item.port,
          );
          if (item.done === undefined) this.emit("error", failure);
          else item.done(failure);
        } else item.done?.(null, status);
      }
    } finally {
      this.#draining = false;
      const next = blocked ? readReady | writeReady : readReady;
      if (this.#watch !== undefined && next !== this.#interestMask) {
        this.#interestMask = next;
        this.#watch.update(next);
      }
    }
  }
  #receive(): void {
    for (let i = 0; i < 32 && !this.#closed; i++) {
      const header = datagramRecv(this.#fd);
      if (header === "") return;
      const [length, ip, address, port] = header.split("|");
      const size = Number(length);
      if (size < 0) {
        if (size !== again)
          this.emit("error", socketStatusError(size, "recvmsg"));
        return;
      }
      const message = datagramTake(size);
      this.emit("message", message, {
        address: address ?? "",
        family: ip === "4" ? "IPv4" : "IPv6",
        port: Number(port),
        size,
      });
    }
  }
  close(listener?: Listener): Socket {
    this.#check();
    if (listener !== undefined) this.once("close", listener);
    this.#closed = true;
    this.#watch?.close();
    this.#watch = undefined;
    if (this.#fd >= 0) socketClose(this.#fd);
    this.#fd = -1;
    const pending = this.#queue.splice(0);
    const waiters = this.#bindingWaiters.splice(0);
    netTurn(() => {
      for (const resume of waiters) resume();
      for (const item of pending)
        item.done?.(error("ERR_SOCKET_DGRAM_NOT_RUNNING", "Not running"));
      this.emit("close");
    });
    return this;
  }
  ref(): Socket {
    this.#reference = true;
    this.#watch?.ref();
    return this;
  }
  unref(): Socket {
    this.#reference = false;
    this.#watch?.unref();
    return this;
  }
  #option(name: string, value: number): number {
    this.#check();
    requireStatus(
      datagramOption(this.#fd, this.#family, name, value),
      "setsockopt",
    );
    return value;
  }
  setBroadcast(flag: boolean): void {
    this.#option("broadcast", Number(flag));
  }
  setTTL(ttl: number): number {
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 255)
      throw outOfRange("ttl", "between 1 and 255", ttl);
    return this.#option("ttl", ttl);
  }
  setMulticastTTL(ttl: number): number {
    if (!Number.isInteger(ttl) || ttl < 0 || ttl > 255)
      throw outOfRange("ttl", "between 0 and 255", ttl);
    return this.#option("multicastTTL", ttl);
  }
  setMulticastLoopback(flag: boolean): boolean {
    this.#option("loop", Number(flag));
    return flag;
  }
  addMembership(group: string, local: string = ""): void {
    this.#check();
    if (!this.#bound) this.#bind(0, wildcard(this.#family));
    requireStatus(
      datagramMembership(this.#fd, this.#family, group, local, true),
      "addMembership",
    );
  }
  dropMembership(group: string, local: string = ""): void {
    this.#check();
    requireStatus(
      datagramMembership(this.#fd, this.#family, group, local, false),
      "dropMembership",
    );
  }
  getRecvBufferSize(): number {
    this.#check();
    return requireStatus(datagramBufferSize(this.#fd, true), "getsockopt");
  }
  getSendBufferSize(): number {
    this.#check();
    return requireStatus(datagramBufferSize(this.#fd, false), "getsockopt");
  }
  setRecvBufferSize(size: number): void {
    this.#option("recv", size);
  }
  setSendBufferSize(size: number): void {
    this.#option("send", size);
  }
}
export function createSocket(
  options: SocketOptions | "udp4" | "udp6",
  listener?: Listener,
): Socket {
  return new Socket(options, listener);
}
export default { Socket, createSocket };
