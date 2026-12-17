import { Buffer } from "node:buffer";
import { EventEmitter } from "./events.ts";
import { channel, tracingChannel } from "./diagnostics-channel.ts";
import {
  emitPerfEntry,
  hasPerfObserver,
  perfNow,
} from "./perf-hooks-bridge.ts";

const onClientSocket = channel("net.client.socket");
const onServerSocket = channel("net.server.socket");
const serverListenTrace = tracingChannel("net.server.listen");
import {
  Duplex,
  type DuplexOptions,
  type Completion,
  type WritevChunk,
} from "./stream.ts";
import {
  readReady,
  writeReady,
  peerEOF,
  failed,
  hangup,
  watch,
  type Watch,
} from "./net-readiness.ts";
import { codedError, invalidArgument, outOfRange } from "./coded-errors.ts";
import {
  netTurn,
  findAddresses,
  lookupMissing,
  getDefaultResultOrder,
  socketStatusError,
  type Address as LookupAddress,
} from "./dns-core.ts";
import {
  ipVersion,
  networkNumber,
  socketOpen,
  socketAccept,
  socketAddressAction,
  socketListen,
  socketName,
  socketClose,
  socketShutdown,
  socketReadChunk,
  socketWrite,
  socketOption,
  socketLingerZero,
  socketError,
  socketUnlinkPath,
} from "./net-host.ts";
import { schedulingFunction } from "./scheduling.ts";

type Listener = (...parameters: unknown[]) => unknown;
type Address = { address: string; family: string; port: number };
interface Endpoint {
  path: string | undefined;
  host: string | undefined;
  port: number;
  family: number;
  backlog: number;
  ipv6Only: boolean;
  autoSelectFamily: boolean | undefined;
  autoSelectFamilyAttemptTimeout: number | undefined;
}
interface SocketOptions extends DuplexOptions {
  noDelay?: boolean;
  keepAlive?: boolean;
  keepAliveInitialDelay?: number;
  timeout?: number;
  autoSelectFamily?: boolean;
  autoSelectFamilyAttemptTimeout?: number;
}
interface ServerOptions {
  allowHalfOpen?: boolean;
  pauseOnConnect?: boolean;
  highWaterMark?: number;
}
const again = networkNumber("EAGAIN");
const progress = networkNumber("EINPROGRESS");
const already = networkNumber("EALREADY");
const connected = networkNumber("EISCONN");
const maxReadSize = 65536;
// Large enough to coalesce 64 KiB HTTP/1 chunked frames (65545 B) and
// 4x16 KiB HTTP/2 DATA batches (65572 B) into a single send() without copying
// multi-megabyte bodies.
const writeCoalesceLimit = 73728;
let writeCoalesceScratch: Buffer | undefined = undefined;

function property(object: unknown, name: string): unknown {
  return object !== null && typeof object === "object"
    ? Reflect.get(object, name)
    : undefined;
}
function describeReceived(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value === "string") return "type string ('" + value + "')";
  if (typeof value === "function") return "type function";
  if (typeof value === "object") return "an instance of Object";
  return "type " + typeof value + " (" + String(value) + ")";
}
function formatOptionsObject(value: object): string {
  const entries = Object.entries(value);
  if (entries.length === 0) return "{}";
  const parts: string[] = [];
  for (const [key, item] of entries) {
    const rendered = typeof item === "string" ? "'" + item + "'" : String(item);
    parts.push(key + ": " + rendered);
  }
  return "{ " + parts.join(", ") + " }";
}
function invalidPort(value: unknown, name: string = "options.port"): never {
  throw Object.assign(
    new RangeError(
      name +
        " should be >= 0 and < 65536. Received " +
        describeReceived(value) +
        ".",
    ),
    {
      code: "ERR_SOCKET_BAD_PORT",
    },
  );
}
function portNumber(value: unknown, name: string = "options.port"): number {
  if (
    typeof value !== "number" &&
    (typeof value !== "string" || value.trim() === "")
  )
    return invalidPort(value, name);
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    return invalidPort(value, name);
  return port;
}
let defaultAutoSelectFamily = true;
let defaultAutoSelectFamilyAttemptTimeout = 250;

function normalizeAttemptTimeout(value: unknown, name: string): number {
  if (typeof value !== "number") throw invalidArgument(name, "a number", value);
  if (!Number.isInteger(value) || value < 1)
    throw codedError(
      new RangeError(
        'The value of "' +
          name +
          '" is out of range. It must be >= 1. Received ' +
          String(value),
      ),
      "ERR_OUT_OF_RANGE",
    );
  return value < 10 ? 10 : value;
}
export function getDefaultAutoSelectFamily(): boolean {
  return defaultAutoSelectFamily;
}
export function setDefaultAutoSelectFamily(value: unknown): void {
  if (typeof value !== "boolean")
    throw invalidArgument("value", "a boolean", value);
  defaultAutoSelectFamily = value;
}
export function getDefaultAutoSelectFamilyAttemptTimeout(): number {
  return defaultAutoSelectFamilyAttemptTimeout;
}
export function setDefaultAutoSelectFamilyAttemptTimeout(value: unknown): void {
  defaultAutoSelectFamilyAttemptTimeout = normalizeAttemptTimeout(
    value,
    "value",
  );
}
function interleaveAddresses(
  entries: readonly LookupAddress[],
): LookupAddress[] {
  const first = entries[0];
  if (first === undefined) return [];
  const primary: LookupAddress[] = [];
  const secondary: LookupAddress[] = [];
  for (const entry of entries) {
    if (entry.family === first.family) primary.push(entry);
    else secondary.push(entry);
  }
  const ordered: LookupAddress[] = [];
  const max = Math.max(primary.length, secondary.length);
  for (let i = 0; i < max; i++) {
    const a = primary[i];
    if (a !== undefined) ordered.push(a);
    const b = secondary[i];
    if (b !== undefined) ordered.push(b);
  }
  return ordered;
}
function endpoint(
  first: unknown,
  second: unknown,
  third: unknown,
  isServer: boolean,
): Endpoint {
  const portName = isServer ? "options.port" : "Port";
  if (first !== null && typeof first === "object") {
    const hasPath = "path" in first;
    const hasPort = "port" in first;
    const path = property(first, "path");
    const host = property(first, "host");
    const port = property(first, "port");
    const family = property(first, "family") ?? 0;
    const backlog = property(first, "backlog") ?? 511;
    const autoSelectFamily = property(first, "autoSelectFamily");
    const rawAttemptTimeout = property(first, "autoSelectFamilyAttemptTimeout");
    if (!hasPath && !hasPort) {
      if (isServer)
        throw Object.assign(
          new TypeError(
            'The argument \'options\' must have the property "port" or "path". Received ' +
              formatOptionsObject(first),
          ),
          { code: "ERR_INVALID_ARG_VALUE" },
        );
      throw Object.assign(
        new TypeError(
          'The "options" or "port" or "path" argument must be specified',
        ),
        { code: "ERR_MISSING_ARGS" },
      );
    }
    if (isServer && hasPath && path === undefined && !hasPort)
      throw Object.assign(
        new TypeError(
          "The argument 'options' is invalid. Received " +
            formatOptionsObject(first),
        ),
        { code: "ERR_INVALID_ARG_VALUE" },
      );
    if (!isServer && path === undefined && port === undefined)
      throw Object.assign(
        new TypeError(
          'The "options" or "port" or "path" argument must be specified',
        ),
        { code: "ERR_MISSING_ARGS" },
      );
    if (path !== undefined && typeof path !== "string")
      throw invalidArgument("path", "a string", path);
    if (host !== undefined && typeof host !== "string")
      throw invalidArgument("host", "a string", host);
    if (family !== 0 && family !== 4 && family !== 6)
      throw invalidArgument("family", "0, 4, or 6", family);
    if (typeof backlog !== "number" || !Number.isInteger(backlog))
      throw invalidArgument("backlog", "an integer", backlog);
    if (autoSelectFamily !== undefined && typeof autoSelectFamily !== "boolean")
      throw invalidArgument("autoSelectFamily", "a boolean", autoSelectFamily);
    const autoSelectFamilyAttemptTimeout =
      rawAttemptTimeout === undefined
        ? undefined
        : normalizeAttemptTimeout(
            rawAttemptTimeout,
            "autoSelectFamilyAttemptTimeout",
          );
    const resolvedPort =
      path !== undefined
        ? 0
        : isServer && port === undefined
          ? 0
          : portNumber(port, portName);
    return {
      path,
      host,
      port: resolvedPort,
      family,
      backlog,
      ipv6Only: property(first, "ipv6Only") === true,
      autoSelectFamily,
      autoSelectFamilyAttemptTimeout,
    };
  }
  if (
    typeof first === "string" &&
    (first.trim() === "" || Number.isNaN(Number(first)))
  )
    return {
      path: first,
      host: undefined,
      port: 0,
      family: 0,
      backlog: typeof second === "number" ? second : 511,
      ipv6Only: false,
      autoSelectFamily: undefined,
      autoSelectFamilyAttemptTimeout: undefined,
    };
  if (first === undefined || typeof first === "function") first = 0;
  return {
    path: undefined,
    host: typeof second === "string" ? second : undefined,
    port: portNumber(first, portName),
    family: 0,
    backlog:
      typeof third === "number"
        ? third
        : typeof second === "number"
          ? second
          : 511,
    ipv6Only: false,
    autoSelectFamily: undefined,
    autoSelectFamilyAttemptTimeout: undefined,
  };
}
function listener(value: unknown): Listener | undefined {
  return typeof value === "function"
    ? function (this: unknown, ...args: unknown[]): unknown {
        return Reflect.apply(value, this, args);
      }
    : undefined;
}
function resolveEndpoint(
  config: Endpoint,
  server: boolean,
  done: (error: unknown, entries: LookupAddress[]) => void,
): void {
  const path = config.path;
  if (path !== undefined) {
    done(null, [{ address: path, family: 0 }]);
    return;
  }
  if (server && config.host === undefined) {
    done(null, [
      {
        address: config.family === 4 ? "0.0.0.0" : "::",
        family: config.family === 4 ? 4 : 6,
      },
    ]);
    return;
  }
  findAddresses(
    config.host ?? "localhost",
    config.family,
    0,
    getDefaultResultOrder(),
    done,
    true,
  );
}
function addressOf(fd: number, peer: boolean): Address | undefined {
  if (fd < 0) return undefined;
  const result = socketName(fd, peer);
  if (result === "") return undefined;
  const [version, address, port] = result.split("|");
  if (address === undefined) return undefined;
  return {
    address,
    family: version === "4" ? "IPv4" : "IPv6",
    port: Number(port),
  };
}
function errorValue(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
function netError(
  status: number,
  syscall: string,
  address?: string,
  port?: number,
  withDescription = false,
): Error {
  return socketStatusError(status, syscall, address, port, withDescription);
}
function requireStatus(
  status: number,
  syscall: string,
  address?: string,
  port?: number,
  withDescription = false,
): number {
  if (status < 0)
    throw netError(status, syscall, address, port, withDescription);
  return status;
}
export function isIP(value: unknown): number {
  if (typeof value !== "string") return 0;
  return ipVersion(value);
}
export function isIPv4(value: unknown): boolean {
  return isIP(value) === 4;
}
export function isIPv6(value: unknown): boolean {
  return isIP(value) === 6;
}

interface PendingWrite {
  bytes: Uint8Array;
  offset: number;
  chunks: readonly Uint8Array[] | undefined;
  index: number;
  done: Completion;
}
interface ConnectAttempt {
  readonly address: string;
  readonly family: number;
  fd: number;
  watch: Watch | undefined;
  finished: boolean;
}
export class Socket extends Duplex {
  #fd = -1;
  #watch: Watch | undefined = undefined;
  #interestMask = -1;
  #reference = true;
  #readWanted = false;
  #readSize = 65536;
  #peerEnded = false;
  #ready = false;
  #write: PendingWrite | undefined = undefined;
  #final: Completion | undefined = undefined;
  #destination: LookupAddress | undefined = undefined;
  #port = 0;
  #local: Address | undefined = undefined;
  #remote: Address | undefined = undefined;
  #noDelay: boolean;
  #appliedNoDelay: boolean | undefined = undefined;
  #keepAlive: boolean;
  #keepAliveDelay: number;
  #appliedKeepAlive: boolean | undefined = undefined;
  #appliedKeepAliveDelay = -1;
  #timerAsyncContext: unknown = undefined;
  #autoSelectFamily: boolean | undefined;
  #autoSelectFamilyAttemptTimeout: number | undefined;
  #attempts: ConnectAttempt[] = [];
  #attemptQueue: LookupAddress[] = [];
  #attemptErrors: Error[] = [];
  #attemptTimer: TintTimerHandle | undefined = undefined;
  #attemptTimeout = 0;
  #timer: TintTimerHandle | undefined = undefined;
  #timerDeadline = 0;
  #lastActivity = 0;
  #perfConnectStart = -1;
  timeout = 0;
  connecting = false;
  pending = true;
  bytesRead = 0;
  bytesWritten = 0;
  autoSelectFamilyAttemptedAddresses: string[] | undefined = undefined;
  constructor(options: SocketOptions = {}) {
    super({ ...options, allowHalfOpen: options.allowHalfOpen === true });
    this.#noDelay = options.noDelay === true;
    this.#keepAlive = options.keepAlive === true;
    this.#keepAliveDelay = options.keepAliveInitialDelay ?? 0;
    this.#autoSelectFamily = options.autoSelectFamily;
    this.#autoSelectFamilyAttemptTimeout =
      options.autoSelectFamilyAttemptTimeout === undefined
        ? undefined
        : normalizeAttemptTimeout(
            options.autoSelectFamilyAttemptTimeout,
            "autoSelectFamilyAttemptTimeout",
          );
    if (options.timeout !== undefined) this.setTimeout(options.timeout);
  }
  get readyState(): string {
    if (this.connecting) return "opening";
    if (this.destroyed || (this.#peerEnded && this.writableEnded))
      return "closed";
    if (!this.#peerEnded && !this.writableEnded) return "open";
    return this.#peerEnded ? "writeOnly" : "readOnly";
  }
  get localAddress(): string | undefined {
    return this.#local?.address;
  }
  get localPort(): number | undefined {
    return this.#local?.port;
  }
  get localFamily(): string | undefined {
    return this.#local?.family;
  }
  get remoteAddress(): string | undefined {
    return this.#remote?.address;
  }
  get remotePort(): number | undefined {
    return this.#remote?.port;
  }
  get remoteFamily(): string | undefined {
    return this.#remote?.family;
  }
  address(): Address | Record<string, never> {
    return this.#local ?? {};
  }

  connect(first: unknown, second?: unknown, third?: unknown): Socket {
    if (this.connecting || this.#fd >= 0 || this.destroyed)
      throw Object.assign(new Error("Socket is already in use"), {
        code: "ERR_SOCKET_ALREADY_BOUND",
      });
    const config = endpoint(first, second, third, false);
    const callback = listener(third) ?? listener(second);
    if (callback !== undefined) this.once("connect", callback);
    this.connecting = true;
    if (onClientSocket.hasSubscribers) onClientSocket.publish({ socket: this });
    const host = config.host ?? "localhost";
    const needsLookup = config.path === undefined && isIP(host) === 0;
    const completeLookup = (error: unknown, entries: LookupAddress[]): void => {
      if (this.destroyed) return;
      try {
        const firstEntry = entries[0];
        if (error !== null || firstEntry === undefined) {
          const failure = error ?? lookupMissing(host);
          if (needsLookup)
            this.emit("lookup", failure, undefined, undefined, host);
          throw failure;
        }
        if (needsLookup)
          this.emit(
            "lookup",
            null,
            firstEntry.address,
            firstEntry.family,
            host,
          );
        if (this.destroyed) return;
        this.#port = config.port;
        this.#perfConnectStart =
          config.path === undefined && hasPerfObserver("net") ? perfNow() : -1;
        const useAutoSelect =
          needsLookup &&
          config.family === 0 &&
          (config.autoSelectFamily ??
            this.#autoSelectFamily ??
            defaultAutoSelectFamily) &&
          entries.length > 1;
        if (useAutoSelect) {
          this.autoSelectFamilyAttemptedAddresses = [];
          this.#attemptQueue = interleaveAddresses(entries);
          this.#attemptErrors = [];
          this.#attemptTimeout =
            config.autoSelectFamilyAttemptTimeout ??
            this.#autoSelectFamilyAttemptTimeout ??
            defaultAutoSelectFamilyAttemptTimeout;
          this.#startNextAttempt();
          return;
        }
        this.#destination = firstEntry;
        this.#fd = requireStatus(socketOpen(firstEntry.family), "socket");
        const result = socketAddressAction(
          this.#fd,
          firstEntry.address,
          config.port,
          firstEntry.family,
          false,
        );
        if (result !== progress && result !== already && result !== connected)
          requireStatus(
            result,
            "connect",
            firstEntry.address,
            config.path === undefined ? config.port : undefined,
          );
        this.#register();
        if (result === 0 || result === connected) this.#established(true);
      } catch (error) {
        this.destroy(errorValue(error));
      }
    };
    netTurn(() => {
      if (!this.destroyed) resolveEndpoint(config, false, completeLookup);
    });
    return this;
  }
  #clearAttemptTimer(): void {
    if (this.#attemptTimer !== undefined) {
      clearTimeout(this.#attemptTimer);
      this.#attemptTimer = undefined;
    }
  }
  #closeAttempts(keep?: ConnectAttempt): void {
    this.#clearAttemptTimer();
    for (const attempt of this.#attempts) {
      attempt.finished = true;
      attempt.watch?.close();
      attempt.watch = undefined;
      if (attempt !== keep && attempt.fd >= 0) {
        socketClose(attempt.fd);
        attempt.fd = -1;
      }
    }
    this.#attempts = [];
    this.#attemptQueue = [];
  }
  #finishAllAttemptsFailed(): void {
    this.#clearAttemptTimer();
    const errors = this.#attemptErrors;
    this.#attemptErrors = [];
    this.#attempts = [];
    const firstError = errors[0];
    if (errors.length === 1 && firstError !== undefined) {
      this.destroy(firstError);
      return;
    }
    const firstCode =
      firstError !== undefined ? Reflect.get(firstError, "code") : undefined;
    const sameCode =
      typeof firstCode === "string" &&
      errors.every((item) => Reflect.get(item, "code") === firstCode);
    const aggregate = new AggregateError(errors, "");
    if (sameCode) Object.assign(aggregate, { code: firstCode });
    this.destroy(aggregate);
  }
  #startNextAttempt(): void {
    if (this.destroyed || !this.connecting) return;
    this.#clearAttemptTimer();
    const next = this.#attemptQueue.shift();
    if (next === undefined) {
      if (this.#attempts.every((attempt) => attempt.finished))
        this.#finishAllAttemptsFailed();
      return;
    }
    const { address, family } = next;
    this.autoSelectFamilyAttemptedAddresses?.push(
      address + ":" + String(this.#port),
    );
    this.emit("connectionAttempt", address, this.#port, family);
    if (this.destroyed || !this.connecting) return;
    const fd = socketOpen(family);
    if (fd < 0) {
      const err = netError(fd, "socket");
      this.#attemptErrors.push(err);
      this.emit("connectionAttemptFailed", address, this.#port, family, err);
      this.#startNextAttempt();
      return;
    }
    const result = socketAddressAction(fd, address, this.#port, family, false);
    if (result === 0 || result === connected) {
      this.#closeAttempts();
      this.#fd = fd;
      this.#destination = next;
      this.#register();
      this.#established(true);
      return;
    }
    if (result !== progress && result !== already) {
      socketClose(fd);
      const err = netError(result, "connect", address, this.#port);
      this.#attemptErrors.push(err);
      this.emit("connectionAttemptFailed", address, this.#port, family, err);
      this.#startNextAttempt();
      return;
    }
    const attempt: ConnectAttempt = {
      address,
      family,
      fd,
      watch: undefined,
      finished: false,
    };
    this.#attempts.push(attempt);
    attempt.watch = watch(fd, writeReady, () => this.#attemptReady(attempt));
    if (!this.#reference) attempt.watch.unref();
    if (this.#attemptQueue.length > 0) {
      this.#attemptTimer = setTimeout(() => {
        this.#attemptTimer = undefined;
        if (attempt.finished || this.destroyed || !this.connecting) return;
        this.emit("connectionAttemptTimeout", address, this.#port, family);
        this.#startNextAttempt();
      }, this.#attemptTimeout);
      if (!this.#reference) this.#attemptTimer.unref();
    }
  }
  #attemptReady(attempt: ConnectAttempt): void {
    if (attempt.finished || this.destroyed || !this.connecting) return;
    const result = socketError(attempt.fd);
    if (result === progress || result === already) return;
    attempt.finished = true;
    attempt.watch?.close();
    attempt.watch = undefined;
    if (result === 0 || result === connected) {
      const winnerFd = attempt.fd;
      attempt.fd = -1;
      this.#closeAttempts(attempt);
      this.#fd = winnerFd;
      this.#destination = {
        address: attempt.address,
        family: attempt.family,
      };
      this.#register();
      this.#established(true);
      return;
    }
    if (attempt.fd >= 0) {
      socketClose(attempt.fd);
      attempt.fd = -1;
    }
    const err = netError(result, "connect", attempt.address, this.#port);
    this.#attemptErrors.push(err);
    this.emit(
      "connectionAttemptFailed",
      attempt.address,
      this.#port,
      attempt.family,
      err,
    );
    if (this.#attemptQueue.length > 0) this.#startNextAttempt();
    else if (this.#attempts.every((item) => item.finished))
      this.#finishAllAttemptsFailed();
  }
  /** Takes ownership of an accepted descriptor before publishing the socket. */
  _accept(fd: number): void {
    this.#fd = fd;
    this.#register();
    this.#established(false);
  }
  #register(): void {
    const initial = this.connecting ? writeReady : 0;
    this.#interestMask = initial;
    this.#watch = watch(this.#fd, initial, (ready) => this.#readyEvent(ready));
    if (!this.#reference) this.#watch.unref();
  }
  #established(emit: boolean): void {
    this.connecting = false;
    this.pending = false;
    this.#ready = true;
    if (!this.isPaused()) this.#readWanted = true;
    this.#local = addressOf(this.#fd, false);
    this.#remote = addressOf(this.#fd, true);
    if (this.#local !== undefined) {
      if (this.#noDelay) this.setNoDelay(true);
      if (this.#keepAlive) this.setKeepAlive(true, this.#keepAliveDelay);
    }
    this.#touch();
    this.#interest();
    if (emit) {
      if (this.#perfConnectStart >= 0) {
        const started = this.#perfConnectStart;
        this.#perfConnectStart = -1;
        if (hasPerfObserver("net")) {
          emitPerfEntry(
            "net",
            "connect",
            started,
            Math.max(0, perfNow() - started),
            {
              host: this.#destination?.address ?? "",
              port: this.#port,
            },
          );
        }
      }
      this.emit("connect");
      if (!this.destroyed) this.emit("ready");
    }
    if (!this.destroyed) {
      this.#send();
      const final = this.#final;
      this.#final = undefined;
      if (final !== undefined) this._final(final);
    }
  }
  #interest(): void {
    const watchHandle = this.#watch;
    if (watchHandle === undefined) return;
    const mask = this.connecting
      ? writeReady
      : (this.#readWanted && !this.#peerEnded ? readReady : 0) |
        (this.#write !== undefined ? writeReady : 0);
    if (mask === this.#interestMask) return;
    this.#interestMask = mask;
    watchHandle.update(mask);
  }
  #readyEvent(mask: number): void {
    if (this.destroyed) return;
    try {
      if (this.connecting) {
        const result = socketError(this.#fd);
        if (result === progress || result === already) return;
        requireStatus(
          result,
          "connect",
          this.#destination?.address,
          this.#destination?.family === 0 ? undefined : this.#port,
        );
        this.#established(true);
        return;
      }
      if ((mask & failed) !== 0) requireStatus(socketError(this.#fd), "read");
      if ((mask & (readReady | peerEOF | hangup)) !== 0 && this.#readWanted)
        this.#receive();
      if ((mask & (writeReady | hangup)) !== 0) this.#send();
    } catch (error) {
      this.destroy(errorValue(error));
    }
  }
  override _read(size: number): void {
    this.#readSize = Math.min(maxReadSize, Math.max(1, size));
    this.#readWanted = true;
    this.#interest();
  }
  #receive(): void {
    for (
      let attempt = 0;
      attempt < 16 && this.#readWanted && !this.destroyed;
      attempt++
    ) {
      const result = socketReadChunk(this.#fd, this.#readSize);
      if (typeof result === "number") {
        if (result === again) break;
        requireStatus(result, "read");
        this.#peerEnded = true;
        this.#readWanted = false;
        this.push(null);
        this.read(0);
        break;
      }
      if (!Buffer.isBuffer(result)) throw new TypeError("Expected a Buffer");
      this.bytesRead += result.length;
      this.#touch();
      this.#readWanted = this.push(result);
    }
    this.#interest();
  }
  #writePartsFallback(
    first: Uint8Array,
    second: Uint8Array | undefined,
    third: Uint8Array | undefined,
    done?: Completion,
  ): void {
    if (second === undefined && third === undefined) {
      this.write(first, done);
      return;
    }
    this.cork();
    try {
      this.write(first);
      if (third === undefined) {
        if (second !== undefined) this.write(second, done);
      } else {
        if (second !== undefined) this.write(second);
        this.write(third, done);
      }
    } finally {
      this.uncork();
    }
  }
  /** Fast synchronous write path for internal HTTP/1 and HTTP/2 callers when
   * the socket is idle and ready; falls back to cork/write/uncork on
   * backpressure, partial writes, or large batches so Writable ordering and
   * drain semantics are preserved. */
  _writeParts(
    first: Uint8Array,
    second: Uint8Array | undefined,
    third: Uint8Array | undefined,
    done?: Completion,
  ): void {
    if (
      !this.#ready ||
      this.destroyed ||
      this.writableEnded ||
      this.writableLength !== 0 ||
      this.writableCorked !== 0 ||
      this.#write !== undefined
    ) {
      this.#writePartsFallback(first, second, third, done);
      return;
    }
    const len1 = first.length;
    const len2 = second === undefined ? 0 : second.length;
    const len3 = third === undefined ? 0 : third.length;
    const total = len1 + len2 + len3;
    if (total === 0) {
      done?.();
      return;
    }
    if (len2 === 0 && len3 === 0) {
      const result = socketWrite(this.#fd, first);
      if (result === len1) {
        this.bytesWritten += result;
        this.#touch();
        done?.();
        return;
      }
      if (result === again || result === 0) {
        this.write(first, done);
        return;
      }
      if (result < 0) {
        const err = netError(result, "write");
        done?.(err);
        this.destroy(err);
        return;
      }
      this.bytesWritten += result;
      this.#touch();
      this.write(first.subarray(result), done);
      return;
    }
    if (total > writeCoalesceLimit) {
      this.#writePartsFallback(first, second, third, done);
      return;
    }
    let scratch = writeCoalesceScratch;
    if (scratch === undefined) {
      scratch = Buffer.allocUnsafe(writeCoalesceLimit);
      writeCoalesceScratch = scratch;
    }
    let pos = 0;
    if (len1 > 0) {
      if (Buffer.isBuffer(first)) first.copy(scratch, pos);
      else scratch.set(first, pos);
      pos += len1;
    }
    if (second !== undefined && len2 > 0) {
      if (Buffer.isBuffer(second)) second.copy(scratch, pos);
      else scratch.set(second, pos);
      pos += len2;
    }
    if (third !== undefined && len3 > 0) {
      if (Buffer.isBuffer(third)) third.copy(scratch, pos);
      else scratch.set(third, pos);
      pos += len3;
    }
    const result = socketWrite(this.#fd, scratch.subarray(0, total));
    if (result === total) {
      this.bytesWritten += total;
      this.#touch();
      done?.();
      return;
    }
    if (result === again || result === 0) {
      this.#writePartsFallback(first, second, third, done);
      return;
    }
    if (result < 0) {
      const err = netError(result, "write");
      done?.(err);
      this.destroy(err);
      return;
    }
    this.bytesWritten += result;
    this.#touch();
    let skip = result;
    const rem: Uint8Array[] = [];
    if (skip < len1) {
      rem.push(skip === 0 ? first : first.subarray(skip));
      skip = 0;
    } else skip -= len1;
    if (second !== undefined && len2 > 0) {
      if (skip < len2) {
        rem.push(skip === 0 ? second : second.subarray(skip));
        skip = 0;
      } else skip -= len2;
    }
    if (third !== undefined && len3 > 0) {
      if (skip < len3) rem.push(skip === 0 ? third : third.subarray(skip));
    }
    if (rem.length === 0) {
      done?.();
      return;
    }
    if (rem.length === 1) {
      this.write(rem[0], done);
      return;
    }
    this.cork();
    try {
      for (let i = 0; i < rem.length - 1; i++) this.write(rem[i]);
      this.write(rem[rem.length - 1], done);
    } finally {
      this.uncork();
    }
  }
  override _write(
    chunk: unknown,
    _encoding: string | undefined,
    done: Completion,
  ): void {
    if (!(chunk instanceof Uint8Array)) {
      done(invalidArgument("chunk", "a byte buffer", chunk));
      return;
    }
    this.#write = {
      bytes: chunk,
      offset: 0,
      chunks: undefined,
      index: 0,
      done,
    };
    try {
      this.#send();
    } catch (error) {
      this.#write = undefined;
      done(errorValue(error));
    }
  }
  _writev(entries: readonly WritevChunk[], done: Completion): void {
    const list: Uint8Array[] = [];
    let total = 0;
    for (let i = 0; i < entries.length; i++) {
      const chunk = entries[i]?.chunk;
      if (!(chunk instanceof Uint8Array)) {
        done(invalidArgument("chunk", "a byte buffer", chunk));
        return;
      }
      if (chunk.length > 0) {
        list.push(chunk);
        total += chunk.length;
      }
    }
    const first = list[0];
    if (total === 0 || first === undefined) {
      done();
      return;
    }
    if (list.length === 1) {
      this._write(first, "buffer", done);
      return;
    }
    if (
      total <= writeCoalesceLimit &&
      this.#ready &&
      !this.destroyed &&
      this.#write === undefined
    ) {
      let scratch = writeCoalesceScratch;
      if (scratch === undefined) {
        scratch = Buffer.allocUnsafe(writeCoalesceLimit);
        writeCoalesceScratch = scratch;
      }
      let pos = 0;
      for (let i = 0; i < list.length; i++) {
        const part = list[i];
        if (part === undefined) continue;
        if (Buffer.isBuffer(part)) part.copy(scratch, pos);
        else scratch.set(part, pos);
        pos += part.length;
      }
      try {
        const result = socketWrite(this.#fd, scratch.subarray(0, total));
        if (result === total) {
          this.bytesWritten += total;
          this.#touch();
          done();
          return;
        }
        if (result !== again && result !== 0) {
          requireStatus(result, "write");
          this.bytesWritten += result;
          this.#touch();
          let skip = result;
          let idx = 0;
          while (idx < list.length) {
            const current = list[idx];
            if (current === undefined || skip < current.length) break;
            skip -= current.length;
            idx++;
          }
          const next = list[idx];
          if (next === undefined) {
            done();
            return;
          }
          this.#write = {
            bytes: next,
            offset: skip,
            chunks: list,
            index: idx,
            done,
          };
          this.#send();
          return;
        }
      } catch (error) {
        done(errorValue(error));
        return;
      }
    }
    this.#write = {
      bytes: first,
      offset: 0,
      chunks: list,
      index: 0,
      done,
    };
    try {
      this.#send();
    } catch (error) {
      this.#write = undefined;
      done(errorValue(error));
    }
  }
  #send(): void {
    const write = this.#write;
    if (write === undefined || !this.#ready || this.destroyed) return;
    let wrote = false;
    while (true) {
      while (write.offset < write.bytes.length) {
        const slice =
          write.offset === 0 ? write.bytes : write.bytes.subarray(write.offset);
        const result = socketWrite(this.#fd, slice);
        if (result === again || result === 0) {
          if (wrote) this.#touch();
          this.#interest();
          return;
        }
        requireStatus(result, "write");
        this.bytesWritten += result;
        write.offset += result;
        wrote = true;
      }
      const chunks = write.chunks;
      const next = chunks !== undefined ? chunks[write.index + 1] : undefined;
      if (next !== undefined) {
        write.index++;
        write.bytes = next;
        write.offset = 0;
        continue;
      }
      break;
    }
    if (wrote) this.#touch();
    this.#write = undefined;
    this.#interest();
    write.done();
  }
  override _final(done: Completion): void {
    if (!this.#ready) {
      this.#final = done;
      return;
    }
    const status = socketShutdown(this.#fd);
    if (status < 0) done(netError(status, "shutdown"));
    else done();
  }
  override _emitClose(): void {
    this.emit("close", this.errored !== null);
  }
  override _destroy(error: Error | null, done: Completion): void {
    const fd = this.#fd;
    this.#fd = -1;
    this.#interestMask = -1;
    this.connecting = false;
    this.#ready = false;
    this.#write = undefined;
    this.#final = undefined;
    this.#closeAttempts();
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
      this.#timerDeadline = 0;
    }
    try {
      this.#watch?.close();
    } finally {
      this.#watch = undefined;
      if (fd >= 0) socketClose(fd);
    }
    done(error);
  }
  destroySoon(): void {
    if (!this.#ready && !this.connecting) {
      this.destroy();
      return;
    }
    if (this.writable) this.end();
    if (this.writableFinished) this.destroy();
    else
      this.once("finish", () => {
        if (!this.destroyed) this.destroy();
      });
  }
  resetAndDestroy(): Socket {
    if (this.destroyed) return this;
    if (this.connecting) {
      this.destroy();
      return this;
    }
    if (this.#fd < 0) {
      this.destroy(
        Object.assign(new Error("Socket is closed"), {
          code: "ERR_SOCKET_CLOSED",
        }),
      );
      return this;
    }
    if (this.#local !== undefined) socketLingerZero(this.#fd);
    this.destroy();
    return this;
  }
  #scheduleTimer(delay: number): void {
    const target = Date.now() + delay;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timerDeadline = target;
    const readContext = schedulingFunction("getAsyncContext");
    this.#timerAsyncContext =
      typeof readContext === "function" ? readContext() : undefined;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#timerDeadline = 0;
      if (this.timeout === 0 || this.destroyed) return;
      const remaining = this.timeout - (Date.now() - this.#lastActivity);
      if (remaining > 0) {
        this.#scheduleTimer(remaining);
        return;
      }
      this.emit("timeout");
    }, delay);
    this.#timer.unref();
  }
  #touch(): void {
    if (this.timeout === 0 || this.destroyed) return;
    this.#lastActivity = Date.now();
    if (this.#timer === undefined) this.#scheduleTimer(this.timeout);
  }
  setTimeout(milliseconds: number, callback?: Listener): Socket {
    if (
      typeof milliseconds !== "number" ||
      !Number.isFinite(milliseconds) ||
      milliseconds < 0
    )
      throw invalidArgument(
        "timeout",
        "a non-negative finite number",
        milliseconds,
      );
    this.timeout = milliseconds;
    if (callback !== undefined) {
      if (milliseconds === 0) this.off("timeout", callback);
      else this.once("timeout", callback);
    }
    if (milliseconds === 0 || this.destroyed) return this;
    const now = Date.now();
    this.#lastActivity = now;
    if (this.#timer === undefined || this.#timerDeadline > now + milliseconds) {
      this.#scheduleTimer(milliseconds);
    }
    return this;
  }
  setNoDelay(enable: boolean = true): Socket {
    this.#noDelay = enable;
    if (this.#fd >= 0 && this.#local !== undefined) {
      if (this.#appliedNoDelay === enable) return this;
      requireStatus(socketOption(this.#fd, 1, enable ? 1 : 0), "setsockopt");
      this.#appliedNoDelay = enable;
    }
    return this;
  }
  setKeepAlive(enable: boolean = false, delay: number = 0): Socket {
    this.#keepAlive = enable;
    this.#keepAliveDelay = delay;
    if (this.#fd >= 0 && this.#local !== undefined) {
      const delaySec = enable && delay >= 1000 ? Math.floor(delay / 1000) : 0;
      if (
        this.#appliedKeepAlive === enable &&
        (!enable || this.#appliedKeepAliveDelay === delaySec)
      )
        return this;
      requireStatus(socketOption(this.#fd, 2, enable ? 1 : 0), "setsockopt");
      if (enable && delay >= 1000)
        requireStatus(socketOption(this.#fd, 3, delaySec), "setsockopt");
      this.#appliedKeepAlive = enable;
      this.#appliedKeepAliveDelay = delaySec;
    }
    return this;
  }
  ref(): Socket {
    this.#reference = true;
    this.#watch?.ref();
    if (this.#attempts.length !== 0)
      for (const attempt of this.#attempts) attempt.watch?.ref();
    this.#attemptTimer?.ref();
    return this;
  }
  unref(): Socket {
    this.#reference = false;
    this.#watch?.unref();
    if (this.#attempts.length !== 0)
      for (const attempt of this.#attempts) attempt.watch?.unref();
    this.#attemptTimer?.unref();
    return this;
  }
  _asyncReset(): void {
    this.#watch?.rebind();
    if (this.#attempts.length !== 0)
      for (const attempt of this.#attempts) attempt.watch?.rebind();
    if (this.#timer !== undefined) {
      const readContext = schedulingFunction("getAsyncContext");
      const currentContext: unknown =
        typeof readContext === "function" ? readContext() : undefined;
      if (Object.is(currentContext, this.#timerAsyncContext)) return;
      clearTimeout(this.#timer);
      this.#timer = undefined;
      this.#timerDeadline = 0;
      if (this.timeout > 0 && !this.destroyed) {
        const remaining = Math.max(
          0,
          this.timeout - (Date.now() - this.#lastActivity),
        );
        this.#scheduleTimer(remaining);
      }
    }
  }
}

export class Server extends EventEmitter {
  readonly #options: ServerOptions;
  #fd = -1;
  #watch: Watch | undefined = undefined;
  #reference = true;
  #starting: Endpoint | undefined = undefined;
  #closing = false;
  #path: string | undefined = undefined;
  #address: Address | undefined = undefined;
  readonly #connections = new Set<Socket>();
  maxConnections: number | undefined = undefined;
  constructor(options?: ServerOptions | Listener, callback?: Listener) {
    super();
    if (typeof options === "function") {
      this.#options = {};
      this.on("connection", options);
    } else {
      this.#options =
        options !== null && typeof options === "object" ? options : {};
      if (typeof callback === "function") this.on("connection", callback);
    }
  }
  get listening(): boolean {
    return this.#fd >= 0;
  }
  listen(
    first?: unknown,
    second?: unknown,
    third?: unknown,
    fourth?: unknown,
  ): Server {
    if (this.listening || this.#starting || this.#closing)
      throw Object.assign(new Error("Listen called more than once"), {
        code: "ERR_SERVER_ALREADY_LISTEN",
      });
    const config = endpoint(first, second, third, true);
    const callback =
      listener(fourth) ??
      listener(third) ??
      listener(second) ??
      listener(first);
    if (callback !== undefined) this.once("listening", callback);
    this.#starting = config;
    if (serverListenTrace.asyncStart.hasSubscribers)
      serverListenTrace.asyncStart.publish({ server: this, options: config });
    netTurn(() => {
      if (this.#starting === config)
        resolveEndpoint(config, true, (error, entries) => {
          if (this.#starting === config)
            this.#listenResolved(config, error, entries[0], callback);
        });
    });
    return this;
  }
  #listenResolved(
    config: Endpoint,
    error: unknown,
    entry: LookupAddress | undefined,
    callback: Listener | undefined,
  ): void {
    this.#starting = undefined;
    let fd = -1;
    let bound = false;
    try {
      if (error !== null) throw error;
      if (entry === undefined) throw lookupMissing(config.host ?? "localhost");
      let target = entry;
      fd = socketOpen(target.family);
      if (
        fd < 0 &&
        config.host === undefined &&
        config.path === undefined &&
        config.family === 0
      ) {
        target = { address: "0.0.0.0", family: 4 };
        fd = socketOpen(4);
      }
      requireStatus(fd, "socket");
      if (target.family !== 0)
        requireStatus(socketOption(fd, 0, 1), "setsockopt");
      if (target.family === 6 && config.ipv6Only)
        requireStatus(socketOption(fd, 4, 1), "setsockopt");
      const port = target.family === 0 ? undefined : config.port;
      requireStatus(
        socketAddressAction(
          fd,
          target.address,
          config.port,
          target.family,
          true,
        ),
        "listen",
        target.address,
        port,
        true,
      );
      bound = true;
      requireStatus(
        socketListen(fd, config.backlog),
        "listen",
        target.address,
        port,
        true,
      );
      this.#watch = watch(fd, readReady, (_ready) => this.#accept());
      if (!this.#reference) this.#watch.unref();
      this.#address = addressOf(fd, false);
      this.#path = config.path;
      this.#fd = fd;
    } catch (error) {
      this.#watch?.close();
      this.#watch = undefined;
      if (fd >= 0) socketClose(fd);
      if (bound) removeSocketPath(config.path);
      if (callback !== undefined) this.off("listening", callback);
      if (serverListenTrace.error.hasSubscribers)
        serverListenTrace.error.publish({ server: this, error });
      this.emit("error", error);
      return;
    }
    if (serverListenTrace.asyncEnd.hasSubscribers)
      serverListenTrace.asyncEnd.publish({ server: this });
    this.emit("listening");
  }
  #accept(): void {
    for (let attempt = 0; attempt < 32 && this.listening; attempt++) {
      const fd = socketAccept(this.#fd);
      if (fd === again) return;
      if (fd < 0) {
        this.emit("error", netError(fd, "accept"));
        return;
      }
      if (
        this.maxConnections !== undefined &&
        this.#connections.size >= this.maxConnections
      ) {
        const local = addressOf(fd, false);
        const remote = addressOf(fd, true);
        socketClose(fd);
        this.emit("drop", {
          localAddress: local?.address,
          localPort: local?.port,
          localFamily: local?.family,
          remoteAddress: remote?.address,
          remotePort: remote?.port,
          remoteFamily: remote?.family,
        });
        continue;
      }
      const socket = new Socket({
        allowHalfOpen: this.#options.allowHalfOpen === true,
        highWaterMark: this.#options.highWaterMark,
      });
      if (this.#options.pauseOnConnect === true) socket.pause();
      try {
        socket._accept(fd);
      } catch (error) {
        socket.destroy();
        this.emit("error", error);
        continue;
      }
      this.#connections.add(socket);
      if (onServerSocket.hasSubscribers) onServerSocket.publish({ socket });
      socket.once("close", () => {
        this.#connections.delete(socket);
        this.#finishClose();
      });
      this.emit("connection", socket);
    }
  }
  address(): Address | string | null {
    return this.listening ? (this.#path ?? this.#address ?? null) : null;
  }
  getConnections(callback: Listener): void {
    if (typeof callback !== "function")
      throw invalidArgument("callback", "a function", callback);
    netTurn(() => {
      callback(null, this.#connections.size);
    });
  }
  close(callback?: Listener): Server {
    if (!this.listening && !this.#starting && !this.#closing) {
      if (typeof callback === "function") {
        const err = Object.assign(new Error("Server is not running."), {
          code: "ERR_SERVER_NOT_RUNNING",
        });
        this.once("close", () => {
          callback(err);
        });
      }
      netTurn(() => {
        this.emit("close");
      });
      return this;
    }
    if (callback !== undefined) this.once("close", callback);
    this.#starting = undefined;
    this.#closing = true;
    if (this.#fd >= 0) {
      const fd = this.#fd;
      this.#fd = -1;
      try {
        this.#watch?.close();
      } finally {
        this.#watch = undefined;
        socketClose(fd);
        removeSocketPath(this.#path);
      }
    }
    this.#finishClose();
    return this;
  }
  #finishClose(): void {
    if (!this.#closing || this.#connections.size !== 0) return;
    this.#closing = false;
    netTurn(() => {
      this.emit("close");
    });
  }
  ref(): Server {
    this.#reference = true;
    this.#watch?.ref();
    return this;
  }
  unref(): Server {
    this.#reference = false;
    this.#watch?.unref();
    return this;
  }
}
function removeSocketPath(path: string | undefined): void {
  if (path === undefined) return;
  try {
    socketUnlinkPath(path);
  } catch {
    /* It may already have been unlinked. */
  }
}
export function createServer(
  options?: ServerOptions | Listener,
  callback?: Listener,
): Server {
  return new Server(options, callback);
}
export function connect(
  first: unknown,
  second?: unknown,
  third?: unknown,
): Socket {
  const delay = property(first, "keepAliveInitialDelay");
  const timeout = property(first, "timeout");
  const highWaterMark = property(first, "highWaterMark");
  const autoSelectFamily = property(first, "autoSelectFamily");
  const autoSelectFamilyAttemptTimeout = property(
    first,
    "autoSelectFamilyAttemptTimeout",
  );
  const options =
    first !== null && typeof first === "object"
      ? {
          ...(typeof delay === "number"
            ? { keepAliveInitialDelay: delay }
            : {}),
          ...(typeof timeout === "number" ? { timeout } : {}),
          ...(typeof highWaterMark === "number" ? { highWaterMark } : {}),
          ...(typeof autoSelectFamily === "boolean"
            ? { autoSelectFamily }
            : {}),
          ...(typeof autoSelectFamilyAttemptTimeout === "number"
            ? { autoSelectFamilyAttemptTimeout }
            : {}),
          allowHalfOpen: property(first, "allowHalfOpen") === true,
          noDelay: property(first, "noDelay") === true,
          keepAlive: property(first, "keepAlive") === true,
        }
      : {};
  return new Socket(options).connect(first, second, third);
}
export { connect as createConnection };

interface SocketAddressOptions {
  address?: string;
  port?: number;
  family?: string;
  flowlabel?: number;
}
export class SocketAddress {
  readonly address: string;
  readonly port: number;
  readonly family: string;
  readonly flowlabel: number;
  constructor(options: SocketAddressOptions = {}) {
    const family = options.family ?? "ipv4";
    if (family !== "ipv4" && family !== "ipv6")
      throw invalidArgument("family", "ipv4 or ipv6", family);
    this.family = family;
    this.address = options.address ?? (family === "ipv4" ? "127.0.0.1" : "::");
    if (isIP(this.address) !== (family === "ipv4" ? 4 : 6))
      throw invalidArgument(
        "address",
        "an IP address of the requested family",
        this.address,
      );
    this.port = portNumber(options.port ?? 0);
    this.flowlabel = options.flowlabel ?? 0;
  }
  static parse(input: string): SocketAddress | undefined {
    if (typeof input !== "string")
      throw invalidArgument("input", "a string", input);
    const colon = input.lastIndexOf(":");
    if (colon < 0) return undefined;
    let address = input.slice(0, colon);
    if (address.startsWith("[") && address.endsWith("]"))
      address = address.slice(1, -1);
    const version = isIP(address);
    if (version === 0) return undefined;
    try {
      return new SocketAddress({
        address,
        family: version === 4 ? "ipv4" : "ipv6",
        port: portNumber(input.slice(colon + 1)),
      });
    } catch {
      return undefined;
    }
  }
}

function parseIPv4ToBigInt(address: string): bigint | undefined {
  const parts = address.split(".");
  if (parts.length !== 4) return undefined;
  let value = 0n;
  for (let i = 0; i < 4; i++) {
    const part = parts[i];
    if (part === undefined || !/^\d+$/.test(part)) return undefined;
    if (part.length > 1 && part[0] === "0") return undefined;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return undefined;
    value = (value << 8n) | BigInt(octet);
  }
  return value;
}

function parseIPv6ToBigInt(address: string): bigint | undefined {
  let input = address;
  const zoneIdx = input.indexOf("%");
  if (zoneIdx >= 0) input = input.slice(0, zoneIdx);
  // Handle embedded IPv4 suffix (e.g. ::ffff:192.0.2.128)
  const lastColon = input.lastIndexOf(":");
  if (lastColon >= 0 && input.indexOf(".", lastColon) >= 0) {
    const v4 = parseIPv4ToBigInt(input.slice(lastColon + 1));
    if (v4 === undefined) return undefined;
    const hi = Number((v4 >> 16n) & 0xffffn).toString(16);
    const lo = Number(v4 & 0xffffn).toString(16);
    input = input.slice(0, lastColon + 1) + hi + ":" + lo;
  }
  const halves = input.split("::");
  if (halves.length > 2) return undefined;
  const left =
    halves[0] !== undefined && halves[0].length > 0 ? halves[0].split(":") : [];
  const right =
    halves.length === 2 && halves[1] !== undefined && halves[1].length > 0
      ? halves[1].split(":")
      : [];
  if (halves.length === 1 && left.length !== 8) return undefined;
  if (halves.length === 2 && left.length + right.length >= 8) return undefined;
  const missing = 8 - left.length - right.length;
  const groups: string[] = [];
  for (let i = 0; i < left.length; i++) {
    const g = left[i];
    if (g !== undefined) groups.push(g);
  }
  for (let i = 0; i < missing; i++) groups.push("0");
  for (let i = 0; i < right.length; i++) {
    const g = right[i];
    if (g !== undefined) groups.push(g);
  }
  if (groups.length !== 8) return undefined;
  let value = 0n;
  for (let i = 0; i < 8; i++) {
    const g = groups[i];
    if (g === undefined || !/^[0-9a-fA-F]{1,4}$/.test(g)) return undefined;
    value = (value << 16n) | BigInt(Number.parseInt(g, 16));
  }
  return value;
}

interface ParsedBlockAddress {
  readonly family: "ipv4" | "ipv6";
  readonly value: bigint;
  readonly raw: string;
}

function parseBlockAddress(
  address: string | SocketAddress,
  type?: string,
): ParsedBlockAddress {
  let raw: string;
  let family: "ipv4" | "ipv6";
  if (address instanceof SocketAddress) {
    raw = address.address;
    family = address.family === "ipv6" ? "ipv6" : "ipv4";
  } else if (typeof address === "string") {
    raw = address;
    const requestedType = type === undefined ? "ipv4" : type.toLowerCase();
    if (requestedType !== "ipv4" && requestedType !== "ipv6") {
      throw invalidArgument("type", "'ipv4' or 'ipv6'", type);
    }
    family = requestedType === "ipv6" ? "ipv6" : "ipv4";
  } else {
    throw invalidArgument(
      "address",
      "of type string or an instance of SocketAddress",
      address,
    );
  }
  const value =
    family === "ipv4" ? parseIPv4ToBigInt(raw) : parseIPv6ToBigInt(raw);
  if (value === undefined) {
    throw invalidArgument("address", "a valid " + family + " address", raw);
  }
  return { family, value, raw };
}

interface BlockListRule {
  readonly family: "ipv4" | "ipv6";
  readonly start: bigint;
  readonly end: bigint;
  readonly label: string;
}

export class BlockList {
  #rules: BlockListRule[] = [];

  static isBlockList(value: unknown): value is BlockList {
    return value instanceof BlockList;
  }

  addAddress(
    address: string | SocketAddress,
    type: "ipv4" | "ipv6" = "ipv4",
  ): void {
    const parsed = parseBlockAddress(address, type);
    const familyLabel = parsed.family === "ipv4" ? "IPv4" : "IPv6";
    this.#rules.push({
      family: parsed.family,
      start: parsed.value,
      end: parsed.value,
      label: "Address: " + familyLabel + " " + parsed.raw,
    });
  }

  addRange(
    start: string | SocketAddress,
    end: string | SocketAddress,
    type: "ipv4" | "ipv6" = "ipv4",
  ): void {
    const startParsed = parseBlockAddress(start, type);
    const endParsed = parseBlockAddress(end, startParsed.family);
    if (startParsed.family !== endParsed.family) {
      throw invalidArgument("end", "same address family as start", end);
    }
    if (startParsed.value > endParsed.value) {
      throw codedError(
        new RangeError(
          "Start address must be less than or equal to end address",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    const familyLabel = startParsed.family === "ipv4" ? "IPv4" : "IPv6";
    this.#rules.push({
      family: startParsed.family,
      start: startParsed.value,
      end: endParsed.value,
      label:
        "Range: " + familyLabel + " " + startParsed.raw + "-" + endParsed.raw,
    });
  }

  addSubnet(
    network: string | SocketAddress,
    prefix: number,
    type: "ipv4" | "ipv6" = "ipv4",
  ): void {
    const parsed = parseBlockAddress(network, type);
    const bits = parsed.family === "ipv4" ? 32 : 128;
    if (
      typeof prefix !== "number" ||
      !Number.isInteger(prefix) ||
      prefix < 0 ||
      prefix > bits
    ) {
      throw outOfRange("prefix", ">= 0 && <= " + String(bits), prefix);
    }
    const shift = BigInt(bits - prefix);
    const allOnes = (1n << BigInt(bits)) - 1n;
    const hostMask = shift === 0n ? 0n : (1n << shift) - 1n;
    const netMask = allOnes ^ hostMask;
    const start = parsed.value & netMask;
    const end = start | hostMask;
    const familyLabel = parsed.family === "ipv4" ? "IPv4" : "IPv6";
    this.#rules.push({
      family: parsed.family,
      start,
      end,
      label: "Subnet: " + familyLabel + " " + parsed.raw + "/" + String(prefix),
    });
  }

  check(
    address: string | SocketAddress,
    type: "ipv4" | "ipv6" = "ipv4",
  ): boolean {
    const parsed = parseBlockAddress(address, type);
    for (let i = 0; i < this.#rules.length; i++) {
      const rule = this.#rules[i];
      if (rule === undefined) continue;
      if (rule.family === parsed.family) {
        if (parsed.value >= rule.start && parsed.value <= rule.end) return true;
      } else if (parsed.family === "ipv6" && rule.family === "ipv4") {
        // Match IPv4-mapped IPv6 (::ffff:0:0/96) against IPv4 rules
        const prefix96 = parsed.value >> 32n;
        if (prefix96 === 0xffffn) {
          const v4 = parsed.value & 0xffffffffn;
          if (v4 >= rule.start && v4 <= rule.end) return true;
        }
      }
    }
    return false;
  }

  get rules(): string[] {
    const out: string[] = [];
    for (let i = 0; i < this.#rules.length; i++) {
      const rule = this.#rules[i];
      if (rule !== undefined) out.push(rule.label);
    }
    return out;
  }

  toJSON(): string[] {
    return this.rules;
  }

  fromJSON(data: string | readonly string[]): void {
    const list: unknown = typeof data === "string" ? JSON.parse(data) : data;
    if (!Array.isArray(list)) {
      throw invalidArgument("data", "a JSON array of BlockList rules", data);
    }
    for (let i = 0; i < list.length; i++) {
      const item: unknown = list[i];
      if (typeof item !== "string") continue;
      const addrMatch = /^Address: (IPv4|IPv6) (.+)$/.exec(item);
      if (addrMatch !== null) {
        const fam = addrMatch[1] === "IPv6" ? "ipv6" : "ipv4";
        const addr = addrMatch[2];
        if (addr !== undefined) this.addAddress(addr, fam);
        continue;
      }
      const rangeMatch = /^Range: (IPv4|IPv6) (.+)-(.+)$/.exec(item);
      if (rangeMatch !== null) {
        const fam = rangeMatch[1] === "IPv6" ? "ipv6" : "ipv4";
        const s = rangeMatch[2];
        const e = rangeMatch[3];
        if (s !== undefined && e !== undefined) this.addRange(s, e, fam);
        continue;
      }
      const subnetMatch = /^Subnet: (IPv4|IPv6) (.+)\/(\d+)$/.exec(item);
      if (subnetMatch !== null) {
        const fam = subnetMatch[1] === "IPv6" ? "ipv6" : "ipv4";
        const netAddr = subnetMatch[2];
        const prefixStr = subnetMatch[3];
        if (netAddr !== undefined && prefixStr !== undefined) {
          this.addSubnet(netAddr, Number(prefixStr), fam);
        }
      }
    }
  }
}

const net = {
  BlockList,
  Socket,
  Server,
  SocketAddress,
  createServer,
  connect,
  createConnection: connect,
  isIP,
  isIPv4,
  isIPv6,
  getDefaultAutoSelectFamily,
  setDefaultAutoSelectFamily,
  getDefaultAutoSelectFamilyAttemptTimeout,
  setDefaultAutoSelectFamilyAttemptTimeout,
};
export { net as default };
