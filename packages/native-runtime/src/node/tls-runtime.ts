import { Buffer } from "node:buffer";
import { Socket, Server as NetServer, connect as tcp, isIP } from "./net.ts";
import { EventEmitter, addAbortListener } from "./events.ts";
import type { Completion, WritevChunk } from "./stream.ts";
import { abortError, codedError, invalidArgument } from "./coded-errors.ts";
import {
  SecureContext,
  NativeTLS,
  checkServerIdentity,
  getCiphers,
  rootCertificates,
  error,
  DEFAULT_MIN_VERSION,
  DEFAULT_MAX_VERSION,
  type Certificate,
  type Cipher,
  type SecureContextOptions,
} from "./tls-host.ts";
import { netTurn } from "./dns-core.ts";

type Listener = (...args: unknown[]) => unknown;
type SecureListener = (socket: TLSSocket) => void;
type SNIListener = (
  name: string,
  callback: (error: Error | null, context?: SecureContext) => void,
) => void;
export interface ConnectionOptions extends SecureContextOptions {
  host?: string;
  port?: number;
  path?: string;
  family?: 0 | 4 | 6;
  autoSelectFamily?: boolean;
  autoSelectFamilyAttemptTimeout?: number;
  socket?: Socket;
  servername?: string;
  secureContext?: SecureContext;
  rejectUnauthorized?: boolean;
  requestCert?: boolean;
  ALPNProtocols?: readonly string[] | Uint8Array;
  checkServerIdentity?: (host: string, cert: Certificate) => Error | undefined;
  timeout?: number;
  signal?: AbortSignal;
  isServer?: boolean;
  allowHalfOpen?: boolean;
  SNICallback?: SNIListener;
}
export interface ServerOptions extends ConnectionOptions {
  handshakeTimeout?: number;
}
export const DEFAULT_ECDH_CURVE = "auto";
export {
  SecureContext,
  checkServerIdentity,
  getCiphers,
  rootCertificates,
  DEFAULT_MIN_VERSION,
  DEFAULT_MAX_VERSION,
};
export function createSecureContext(
  options: SecureContextOptions = {},
): SecureContext {
  return new SecureContext(options);
}
interface CachedContextEntry {
  readonly minVersion: string | undefined;
  readonly maxVersion: string | undefined;
  readonly ca: string | undefined;
  readonly cert: string | undefined;
  readonly key: string | undefined;
  readonly context: SecureContext;
}
const maxCachedContexts = 32;
const contextCache: CachedContextEntry[] = [];

function acquireSecureContext(options: SecureContextOptions): {
  context: SecureContext;
  ephemeral: boolean;
} {
  const { minVersion, maxVersion, ca, cert, key } = options;
  const cacheable =
    (ca === undefined || typeof ca === "string") &&
    (cert === undefined || typeof cert === "string") &&
    (key === undefined || typeof key === "string");
  if (!cacheable) {
    return { context: createSecureContext(options), ephemeral: true };
  }
  for (let i = 0; i < contextCache.length; i++) {
    const entry = contextCache[i];
    if (entry === undefined) continue;
    if (
      entry.minVersion === minVersion &&
      entry.maxVersion === maxVersion &&
      entry.ca === ca &&
      entry.cert === cert &&
      entry.key === key
    ) {
      if (i > 0) {
        contextCache.splice(i, 1);
        contextCache.unshift(entry);
      }
      return { context: entry.context, ephemeral: false };
    }
  }
  const context = createSecureContext(options);
  contextCache.unshift({
    minVersion,
    maxVersion,
    ca,
    cert,
    key,
    context,
  });
  if (contextCache.length > maxCachedContexts) {
    contextCache.pop()?.context._unpin();
  }
  return { context, ephemeral: false };
}

const emptyAlpn = new Uint8Array(0);
const http11Alpn = Buffer.from("\x08http/1.1", "latin1");
const h2Alpn = Buffer.from("\x02h2", "latin1");

function wireProtocols(
  input: readonly string[] | Uint8Array | undefined,
): Uint8Array {
  if (input === undefined) return emptyAlpn;
  if (input instanceof Uint8Array) {
    for (let i = 0; i < input.length;) {
      const size = input[i] ?? 0;
      if (size === 0 || i + size >= input.length)
        throw error("ERR_TLS_ALPN_INVALID", "Invalid ALPN protocol list");
      i += size + 1;
    }
    return Buffer.from(input);
  }
  if (input.length === 0) return emptyAlpn;
  if (input.length === 1) {
    if (input[0] === "http/1.1") return http11Alpn;
    if (input[0] === "h2") return h2Alpn;
  }
  const entries: Uint8Array[] = [];
  for (const item of input) {
    const value = Buffer.from(item);
    if (value.length === 0 || value.length > 255)
      throw error(
        "ERR_TLS_ALPN_INVALID",
        "ALPN names must contain 1–255 bytes",
      );
    entries.push(new Uint8Array([value.length]), value);
  }
  return Buffer.concat(entries);
}
function select(protocols: Uint8Array, offered: Uint8Array): number {
  for (let i = 0; i < protocols.length;) {
    const size = protocols[i] ?? 0;
    for (let j = 0; j < offered.length;) {
      const length = offered[j] ?? 0;
      if (length === 0 || j + length >= offered.length) return -1;
      if (length === size) {
        let same = true;
        for (let k = 1; k <= length; k++)
          if (protocols[i + k] !== offered[j + k]) same = false;
        if (same) return j;
      }
      j += length + 1;
    }
    i += size + 1;
  }
  return -1;
}
interface Pending {
  data: Uint8Array;
  offset: number;
  chunks: readonly Uint8Array[] | undefined;
  index: number;
  done: Completion;
}
interface Address {
  address: string;
  family: string;
  port: number;
}
function exception(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

export class TLSSocket extends Socket {
  readonly encrypted = true;
  authorized = false;
  authorizationError: string | null = null;
  alpnProtocol: string | false = false;
  servername: string | false = false;
  readonly #transport: Socket;
  readonly #security: NativeTLS;
  readonly #options: ConnectionOptions;
  #pendingWrite: Pending | undefined = undefined;
  #pendingEnd: Completion | undefined = undefined;
  #endingTransport: Completion | undefined = undefined;
  #authenticated = false;
  #blockedRead = false;
  #blockedWrite = false;
  #pumping = false;
  #pumpAgain = false;
  #sentClose = false;
  #receivedClose = false;
  #transportEOF = false;
  #transportClosed = false;
  readonly #data = (chunk: unknown): void => {
    if (this.destroyed || !(chunk instanceof Uint8Array)) return;
    try {
      this.#security.input(chunk);
      this.#pump();
    } catch (failure) {
      this.destroy(exception(failure));
    }
  };
  #completeBenignShutdown(failure: Error): boolean {
    if (!this.#receivedClose || !this.#sentClose) return false;
    const finish = this.#endingTransport ?? this.#pendingEnd;
    if (finish === undefined) return false;
    const code = Reflect.get(failure, "code");
    if (code !== "ENOTCONN" && code !== "EPIPE" && code !== "ECONNRESET")
      return false;
    this.#endingTransport = undefined;
    this.#pendingEnd = undefined;
    finish();
    return true;
  }
  readonly #error = (failure: unknown): void => {
    const err = exception(failure);
    if (this.#completeBenignShutdown(err)) return;
    this.destroy(err);
  };
  readonly #end = (): void => {
    this.#transportEOF = true;
    this.#pump();
  };
  readonly #close = (): void => {
    this.#transportClosed = true;
    this.#transportEOF = true;
    this.#blockedWrite = false;
    if (this.#endingTransport !== undefined) {
      const finish = this.#endingTransport;
      this.#endingTransport = undefined;
      finish();
    }
    this.#pump();
  };
  readonly #drain = (): void => {
    this.#blockedWrite = false;
    this.#pump();
  };
  readonly #timeout = (): void => {
    this.emit("timeout");
  };
  readonly #connect = (): void => {
    this.connecting = true;
    this.emit("connect");
    if (!this.destroyed) this.emit("ready");
    this.#pump();
  };
  constructor(socket: Socket, options: ConnectionOptions = {}) {
    super({ allowHalfOpen: options.allowHalfOpen === true });
    if (socket.destroyed) throw error("ERR_SOCKET_CLOSED", "Socket is closed");
    const signal = options.signal;
    if (signal !== undefined && !(signal instanceof AbortSignal))
      throw invalidArgument("signal", "an AbortSignal", signal);
    this.#transport = socket;
    this.#options = options;
    const server = options.isServer === true;
    const protocols = wireProtocols(options.ALPNProtocols);
    const acquired =
      options.secureContext !== undefined
        ? { context: options.secureContext, ephemeral: false }
        : acquireSecureContext(options);
    const context = acquired.context;
    const verify = !server || options.requestCert === true;
    const strict = options.rejectUnauthorized !== false;
    const name = options.servername ?? "";
    if (name.includes("\0")) {
      if (acquired.ephemeral) context._unpin();
      throw invalidArgument("servername", "a DNS name", name);
    }
    try {
      this.#security = new NativeTLS(
        context,
        server,
        name,
        verify,
        server && verify,
        strict,
        protocols,
        {
          selectALPN:
            protocols.length === 0
              ? undefined
              : (offer) => select(protocols, offer),
          serverName: (value) => this.#selectContext(value),
          session: (id, data) => {
            if (!this.destroyed) this.emit("session", data, id);
          },
        },
      );
    } finally {
      if (acquired.ephemeral) context._unpin();
    }
    // TLS must write close_notify after the TCP peer half-closes.
    socket.allowHalfOpen = true;
    this.connecting = !server;
    socket.on("data", this.#data);
    socket.on("error", this.#error);
    socket.on("end", this.#end);
    socket.on("close", this.#close);
    socket.on("drain", this.#drain);
    socket.on("timeout", this.#timeout);
    if (socket.pending || socket.connecting)
      socket.once("connect", this.#connect);
    else netTurn(this.#connect);
    socket.resume();
    if (options.timeout !== undefined) this.setTimeout(options.timeout);
    if (signal !== undefined) {
      const abort = (): void => {
        this.destroy(abortError(signal.reason));
      };
      if (signal.aborted) netTurn(abort);
      else {
        const subscription = addAbortListener(signal, abort);
        this.once("close", () => {
          subscription[Symbol.dispose]?.();
        });
      }
    }
  }
  #selectContext(name: string): SecureContext | undefined {
    const selectContext = this.#options.SNICallback;
    if (selectContext === undefined) return undefined;
    let context: SecureContext | undefined;
    let failure: Error | null = null;
    let called = false;
    selectContext(name, (err, selected) => {
      if (called) return;
      called = true;
      failure = err;
      context = selected;
    });
    if (!called)
      throw error(
        "ERR_TLS_SNI_CALLBACK",
        "The SNI callback must select its context synchronously",
      );
    if (failure !== null) throw failure;
    return context;
  }
  #authenticate(): void {
    const options = this.#options;
    const server = options.isServer === true;
    const wantsPeer = !server || options.requestCert === true;
    let failure = wantsPeer ? this.#security.verifyError() : undefined;
    if (wantsPeer && failure === undefined) {
      if (server) {
        if (!this.#security.hasPeerCertificate())
          failure = error(
            "ERR_TLS_PEER_DID_NOT_RETURN_A_CERTIFICATE",
            "Peer did not return a certificate",
          );
      } else {
        const name =
          options.servername ||
          options.host ||
          this.#transport.remoteAddress ||
          "localhost";
        if (options.checkServerIdentity === undefined) {
          failure = this.#security.verifyPeerIdentity(name);
        } else {
          const certificate = this.#security.getPeerCertificate(true);
          if (certificate.raw === undefined)
            failure = error(
              "ERR_TLS_PEER_DID_NOT_RETURN_A_CERTIFICATE",
              "Peer did not return a certificate",
            );
          else failure = options.checkServerIdentity(name, certificate);
        }
      }
    }
    if (failure !== undefined) {
      this.authorizationError = String(
        Reflect.get(failure, "code") ?? failure.message,
      );
      if (options.rejectUnauthorized !== false) throw failure;
    }
    if (this.destroyed) return;
    this.authorized = wantsPeer && failure === undefined;
    this.alpnProtocol = this.#security.alpn;
    this.servername = this.#security.servername || false;
    this.#authenticated = true;
    this.connecting = false;
    this.pending = false;
    this.emit(server ? "secure" : "secureConnect");
  }
  #finishReadable(): void {
    if (this.#receivedClose) return;
    this.#receivedClose = true;
    this.push(null);
    this.read(0);
  }
  #handshakeEOF(): void {
    const options = this.#options;
    const failure = Object.assign(
      error(
        "ECONNRESET",
        "Client network socket disconnected before secure TLS connection was established",
      ),
      { host: options.host, port: options.port, path: options.path },
    );
    if (options.isServer === true) this.destroy(failure);
    else {
      this.prependOnceListener("end", () => this.destroy(failure));
      this.#finishReadable();
    }
  }
  #flush(): boolean {
    if (this.#transportClosed) return true;
    while (!this.#blockedWrite && !this.destroyed) {
      const output = this.#security.output();
      if (output === null) return true;
      if (!this.#transport.write(output)) this.#blockedWrite = true;
    }
    return false;
  }
  #pump(): void {
    if (this.#pumping) {
      this.#pumpAgain = true;
      return;
    }
    if (this.destroyed || this.#transport.connecting || this.#transport.pending)
      return;
    this.#pumping = true;
    try {
      do {
        this.#pumpAgain = false;
        if (!this.#flush()) return;
        if (!this.#authenticated) {
          if (this.#receivedClose) return;
          let ready: boolean;
          try {
            ready = this.#security.handshake();
          } catch (failure) {
            // OpenSSL queues protocol alerts in the write BIO on handshake failure.
            this.#flush();
            throw failure;
          }
          if (!this.#flush()) {
            if (ready) this.#authenticate();
            return;
          }
          if (!ready) {
            if (this.#transportEOF) this.#handshakeEOF();
            return;
          }
          this.#authenticate();
        }
        while (
          !this.destroyed &&
          !this.#blockedWrite &&
          !this.#blockedRead &&
          !this.#receivedClose
        ) {
          const data = this.#security.read();
          if (data === null || data === undefined) {
            if (data === null || this.#transportEOF) this.#finishReadable();
            break;
          }
          this.bytesRead += data.length;
          this.#blockedRead = !this.push(data);
        }
        if (!this.destroyed && !this.#blockedWrite) this.#flush();
        const pending = this.#pendingWrite;
        if (pending !== undefined) {
          if (this.#transportClosed)
            throw error("EPIPE", "TLS transport is closed");
          const chunks = pending.chunks;
          if (chunks !== undefined) {
            while (
              !this.destroyed &&
              !this.#blockedWrite &&
              pending.index < chunks.length
            ) {
              const count = this.#security.writeBatch(
                chunks,
                pending.index,
                pending.offset,
              );
              this.#flush();
              if (count < 0) break;
              this.bytesWritten += count;
              let advance = count;
              while (advance > 0 && pending.index < chunks.length) {
                const part = chunks[pending.index];
                if (part === undefined) break;
                const avail = part.length - pending.offset;
                if (advance < avail) {
                  pending.offset += advance;
                  advance = 0;
                } else {
                  advance -= avail;
                  pending.index++;
                  pending.offset = 0;
                }
              }
            }
            if (
              pending.index >= chunks.length &&
              !this.#blockedWrite &&
              !this.destroyed
            ) {
              this.#pendingWrite = undefined;
              pending.done();
            }
          } else {
            while (
              !this.destroyed &&
              !this.#blockedWrite &&
              pending.offset < pending.data.length
            ) {
              const count = this.#security.write(
                pending.data,
                pending.offset,
                pending.data.length - pending.offset,
              );
              this.#flush();
              if (count < 0) break;
              pending.offset += count;
              this.bytesWritten += count;
            }
            if (
              pending.offset === pending.data.length &&
              !this.#blockedWrite &&
              !this.destroyed
            ) {
              this.#pendingWrite = undefined;
              pending.done();
            }
          }
        }
        if (
          !this.destroyed &&
          !this.#blockedWrite &&
          this.#pendingEnd !== undefined
        ) {
          if (!this.#sentClose && !this.#transportClosed) {
            this.#security.shutdown();
            this.#sentClose = true;
          }
          if (this.#flush()) {
            const finish = this.#pendingEnd;
            this.#pendingEnd = undefined;
            if (this.#transportClosed) finish();
            else {
              this.#endingTransport = finish;
              this.#transport.end(() => {
                if (this.#endingTransport !== finish) return;
                this.#endingTransport = undefined;
                finish();
              });
            }
          }
        } else if (!this.destroyed) this.#flush();
      } while (this.#pumpAgain && !this.destroyed);
    } catch (failure) {
      this.destroy(exception(failure));
    } finally {
      this.#pumping = false;
      this.#pumpAgain = false;
      if (!this.destroyed) {
        if (this.#blockedRead || this.#blockedWrite) this.#transport.pause();
        else this.#transport.resume();
      }
    }
  }
  override _read(): void {
    this.#blockedRead = false;
    this.#pump();
  }
  override _writeParts(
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
  override _write(
    chunk: unknown,
    _encoding: string | undefined,
    done: Completion,
  ): void {
    if (!(chunk instanceof Uint8Array)) {
      done(invalidArgument("chunk", "a Uint8Array", chunk));
      return;
    }
    this.#pendingWrite = {
      data: chunk,
      offset: 0,
      chunks: undefined,
      index: 0,
      done,
    };
    this.#pump();
  }
  override _writev(entries: readonly WritevChunk[], done: Completion): void {
    const list: Uint8Array[] = [];
    for (let i = 0; i < entries.length; i++) {
      const chunk = entries[i]?.chunk;
      if (!(chunk instanceof Uint8Array)) {
        done(invalidArgument("chunk", "a Uint8Array", chunk));
        return;
      }
      if (chunk.length > 0) list.push(chunk);
    }
    if (list.length === 0) {
      done();
      return;
    }
    const first = list[0];
    if (first === undefined) {
      done();
      return;
    }
    if (list.length === 1) {
      this._write(first, "buffer", done);
      return;
    }
    this.#pendingWrite = {
      data: first,
      offset: 0,
      chunks: list,
      index: 0,
      done,
    };
    this.#pump();
  }
  override _final(done: Completion): void {
    this.#pendingEnd = done;
    this.#pump();
  }
  override _destroy(failure: Error | null, done: Completion): void {
    const socket = this.#transport;
    this.#security.close();
    socket.off("data", this.#data);
    socket.off("end", this.#end);
    socket.off("close", this.#close);
    socket.off("drain", this.#drain);
    socket.off("timeout", this.#timeout);
    socket.off("connect", this.#connect);
    if (!socket.closed) socket.destroy();
    if (socket.closed) socket.off("error", this.#error);
    else
      socket.once("close", () => {
        socket.off("error", this.#error);
      });
    this.#pendingWrite = undefined;
    this.#pendingEnd = undefined;
    this.#endingTransport = undefined;
    done(failure);
  }
  getPeerCertificate(detailed = false): Certificate | null {
    return this.destroyed ? null : this.#security.getPeerCertificate(detailed);
  }
  getCipher(): Cipher | undefined {
    return this.destroyed ? undefined : this.#security.getCipher();
  }
  getProtocol(): string | null {
    return this.destroyed || !this.#authenticated
      ? null
      : this.#security.getProtocol();
  }
  override address(): Address | Record<string, never> {
    return this.#transport.address();
  }
  override get localAddress(): string | undefined {
    return this.#transport.localAddress;
  }
  override get localPort(): number | undefined {
    return this.#transport.localPort;
  }
  override get localFamily(): string | undefined {
    return this.#transport.localFamily;
  }
  override get remoteAddress(): string | undefined {
    return this.#transport.remoteAddress;
  }
  override get remotePort(): number | undefined {
    return this.#transport.remotePort;
  }
  override get remoteFamily(): string | undefined {
    return this.#transport.remoteFamily;
  }
  override get readyState(): string {
    return this.connecting ? "opening" : this.#transport.readyState;
  }
  override ref(): TLSSocket {
    this.#transport.ref();
    return this;
  }
  override unref(): TLSSocket {
    this.#transport.unref();
    return this;
  }
  override _asyncReset(): void {
    this.#transport._asyncReset();
  }
  override setNoDelay(enable = true): TLSSocket {
    this.#transport.setNoDelay(enable);
    return this;
  }
  override setKeepAlive(enable = false, delay = 0): TLSSocket {
    this.#transport.setKeepAlive(enable, delay);
    return this;
  }
  override setTimeout(milliseconds: number, callback?: Listener): TLSSocket {
    this.#transport.setTimeout(milliseconds);
    this.timeout = milliseconds;
    if (callback !== undefined) this.once("timeout", callback);
    return this;
  }
}

export function serverTransport(
  owner: EventEmitter,
  socket: Socket,
  settings: ServerOptions,
  accepted?: SecureListener,
): void {
  let secure = false;
  let wrapped: TLSSocket;
  try {
    wrapped = new TLSSocket(socket, {
      ...settings,
      isServer: true,
      allowHalfOpen: settings.allowHalfOpen === true,
    });
  } catch (failure) {
    socket.destroy();
    owner.emit("tlsClientError", failure, socket);
    return;
  }
  const limit = settings.handshakeTimeout ?? 120000;
  const timer =
    limit > 0
      ? setTimeout(() => {
          wrapped.destroy(
            error("ERR_TLS_HANDSHAKE_TIMEOUT", "TLS handshake timeout"),
          );
        }, limit).unref()
      : undefined;
  wrapped.on("error", (failure) => {
    if (!secure) owner.emit("tlsClientError", failure, wrapped);
  });
  wrapped.once("close", () => {
    if (timer !== undefined) clearTimeout(timer);
  });
  wrapped.on("session", (data, id) => {
    owner.emit("newSession", id, data, () => {});
  });
  wrapped.once("secure", () => {
    secure = true;
    if (timer !== undefined) clearTimeout(timer);
    owner.emit("secureConnection", wrapped);
    accepted?.(wrapped);
  });
}
export class Server extends NetServer {
  readonly #contexts = new Map<string, SecureContext>();
  #options: ServerOptions;
  constructor(options: ServerOptions = {}, listener?: SecureListener) {
    super({ allowHalfOpen: true });
    const sni = options.SNICallback;
    this.#options = {
      ...options,
      secureContext: options.secureContext ?? createSecureContext(options),
      SNICallback: (name, done) => {
        if (sni !== undefined) sni(name, done);
        else done(null, this.#contexts.get(name.toLowerCase()));
      },
    };
    this.on("connection", (socket) => {
      if (socket instanceof Socket)
        serverTransport(this, socket, this.#options);
    });
    if (listener !== undefined)
      this.on("secureConnection", (value) => {
        if (value instanceof TLSSocket) listener(value);
      });
  }
  addContext(
    hostname: string,
    context: SecureContext | SecureContextOptions,
  ): void {
    const selected =
      context instanceof SecureContext ? context : createSecureContext(context);
    this.#contexts.set(hostname.toLowerCase(), selected);
  }
  setSecureContext(options: SecureContextOptions): void {
    this.#options = {
      ...this.#options,
      secureContext: createSecureContext(options),
    };
  }
}
export function createServer(
  options?: ServerOptions | SecureListener,
  listener?: SecureListener,
): Server {
  return typeof options === "function"
    ? new Server({}, options)
    : new Server(options, listener);
}
export function connect(
  portOrOptions: number | ConnectionOptions,
  hostOrOptions?: string | ConnectionOptions | Listener,
  optionsOrListener?: ConnectionOptions | Listener,
  listener?: Listener,
): TLSSocket {
  let options: ConnectionOptions;
  if (typeof portOrOptions === "number") {
    options = {
      ...(typeof hostOrOptions === "object"
        ? hostOrOptions
        : typeof optionsOrListener === "object"
          ? optionsOrListener
          : {}),
      port: portOrOptions,
      ...(typeof hostOrOptions === "string" ? { host: hostOrOptions } : {}),
    };
  } else options = portOrOptions;
  const ready =
    typeof hostOrOptions === "function"
      ? hostOrOptions
      : typeof optionsOrListener === "function"
        ? optionsOrListener
        : listener;
  const transport =
    options.socket ??
    (options.path === undefined
      ? tcp({
          port: options.port ?? 443,
          host: options.host ?? "localhost",
          family: options.family ?? 0,
          ...(options.autoSelectFamily === undefined
            ? {}
            : { autoSelectFamily: options.autoSelectFamily }),
          ...(options.autoSelectFamilyAttemptTimeout === undefined
            ? {}
            : {
                autoSelectFamilyAttemptTimeout:
                  options.autoSelectFamilyAttemptTimeout,
              }),
        })
      : tcp({ path: options.path }));
  try {
    const socket = new TLSSocket(transport, options);
    if (ready !== undefined) socket.once("secureConnect", ready);
    return socket;
  } catch (failure) {
    if (options.socket === undefined) transport.destroy();
    throw failure;
  }
}
export const DEFAULT_CIPHERS =
  "TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-SHA256:DHE-RSA-AES128-SHA256:ECDHE-RSA-AES256-SHA384:DHE-RSA-AES256-SHA384:ECDHE-RSA-AES256-SHA256:DHE-RSA-AES256-SHA256:HIGH:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA";
export const CLIENT_RENEG_LIMIT = 3;
export const CLIENT_RENEG_WINDOW = 600;

let defaultCACertificates: string[] = [...rootCertificates];

export function getCACertificates(
  type: "default" | "system" | "bundled" | "extra" = "default",
): string[] {
  if (type === "default") return [...defaultCACertificates];
  if (type === "bundled" || type === "system") return [...rootCertificates];
  if (type === "extra") return [];
  throw codedError(
    new TypeError(
      'The argument "type" must be one of "default", "system", "bundled", or "extra". Received ' +
        String(type),
    ),
    "ERR_INVALID_ARG_VALUE",
  );
}

export function setDefaultCACertificates(
  certs: Iterable<string | ArrayBufferView>,
): void {
  if (certs === null || certs === undefined || typeof certs !== "object") {
    throw invalidArgument("certs", "an iterable of strings or Buffers", certs);
  }
  const next: string[] = [];
  for (const cert of certs) {
    if (typeof cert === "string") {
      next.push(cert);
    } else if (ArrayBuffer.isView(cert)) {
      next.push(
        Buffer.from(cert.buffer, cert.byteOffset, cert.byteLength).toString(
          "utf8",
        ),
      );
    } else {
      throw invalidArgument(
        "certs",
        "an iterable of strings or ArrayBufferViews",
        cert,
      );
    }
  }
  defaultCACertificates = next;
}

export default {
  TLSSocket,
  Server,
  SecureContext,
  connect,
  createServer,
  createSecureContext,
  checkServerIdentity,
  getCiphers,
  getCACertificates,
  setDefaultCACertificates,
  DEFAULT_CIPHERS,
  DEFAULT_MIN_VERSION,
  DEFAULT_MAX_VERSION,
  DEFAULT_ECDH_CURVE,
  CLIENT_RENEG_LIMIT,
  CLIENT_RENEG_WINDOW,
  rootCertificates,
};
