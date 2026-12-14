import { Buffer } from "node:buffer";
import { connect, type Socket } from "./net.ts";
import { schedulingFunction } from "./scheduling.ts";
import {
  emitPerfEntry,
  hasPerfObserver,
  perfNow,
} from "./perf-hooks-bridge.ts";
import { abortError, codedError, invalidArgument } from "./coded-errors.ts";
import { addAbortListener } from "./events.ts";
import type { Completion } from "./stream.ts";
import {
  HttpParser,
  hasToken,
  maxHeaderSize,
  type Head,
} from "./http-parser.ts";
import {
  IncomingMessage,
  OutgoingMessage,
  validateHeaderName,
  type HeaderInput,
} from "./http-message.ts";
import { channel, type Channel } from "./diagnostics-channel.ts";

interface HttpClientChannels {
  readonly created: Channel;
  readonly start: Channel;
  readonly error: Channel;
  readonly finish: Channel;
}
let clientChannels: HttpClientChannels | undefined;
function getClientChannels(): HttpClientChannels {
  if (clientChannels === undefined) {
    clientChannels = {
      created: channel("http.client.request.created"),
      start: channel("http.client.request.start"),
      error: channel("http.client.request.error"),
      finish: channel("http.client.response.finish"),
    };
  }
  return clientChannels;
}

export interface AgentOptions {
  keepAlive?: boolean;
  keepAliveMsecs?: number;
  maxSockets?: number;
  maxTotalSockets?: number;
  maxFreeSockets?: number;
  scheduling?: "fifo" | "lifo";
  timeout?: number;
}
export interface RequestOptions {
  protocol?: string;
  hostname?: string;
  host?: string;
  port?: number | string;
  family?: 0 | 4 | 6;
  socketPath?: string;
  method?: string;
  path?: string;
  headers?: HeaderInput;
  agent?: Agent | false;
  signal?: AbortSignal;
  timeout?: number;
  maxHeaderSize?: number;
  joinDuplicateHeaders?: boolean;
  setHost?: boolean;
  auth?: string;
  _defaultAgent?: Agent;
  _diagnostics?: boolean;
}
type ResponseListener = (message: IncomingMessage) => void;
export interface Endpoint {
  host: string;
  port: number;
  family: 0 | 4 | 6;
  path: string | undefined;
  request: RequestOptions;
}
function captureAsyncContext(): unknown {
  const read = schedulingFunction("getAsyncContext");
  return typeof read === "function" ? read() : undefined;
}
function runInAsyncContext<T>(context: unknown, fn: () => T): T {
  const read = schedulingFunction("getAsyncContext");
  const write = schedulingFunction("setAsyncContext");
  if (typeof read !== "function" || typeof write !== "function") return fn();
  const previous: unknown = read();
  if (Object.is(previous, context)) return fn();
  write(context);
  try {
    return fn();
  } finally {
    write(previous);
  }
}
interface Ticket {
  request: ClientRequest;
  endpoint: Endpoint;
  name: string;
  context: unknown;
}
interface Idle {
  socket: Socket;
  expiresAt: number;
  retire(): void;
}
export class Agent {
  readonly keepAlive: boolean;
  readonly keepAliveMsecs: number;
  maxSockets: number;
  maxTotalSockets: number;
  maxFreeSockets: number;
  scheduling: "fifo" | "lifo";
  readonly options: AgentOptions;
  readonly #active = new Map<Socket, string>();
  readonly #idle = new Map<string, Idle[]>();
  readonly #waiting: Ticket[] = [];
  #pumping = false;
  constructor(
    options: AgentOptions = {},
    readonly protocol = "http:",
    readonly defaultPort = 80,
  ) {
    this.options = options;
    this.keepAlive = options.keepAlive === true;
    this.keepAliveMsecs = options.keepAliveMsecs ?? 1000;
    this.maxSockets = options.maxSockets ?? Infinity;
    this.maxTotalSockets = options.maxTotalSockets ?? Infinity;
    this.maxFreeSockets = options.maxFreeSockets ?? 256;
    this.scheduling = options.scheduling ?? "lifo";
  }
  get totalSocketCount(): number {
    return this.#active.size;
  }
  get sockets(): Record<string, Socket[]> {
    const result: Record<string, Socket[]> = Object.create(null);
    for (const [socket, name] of this.#active)
      if (!this.#idle.get(name)?.some((entry) => entry.socket === socket))
        (result[name] ??= []).push(socket);
    return result;
  }
  get freeSockets(): Record<string, Socket[]> {
    const result: Record<string, Socket[]> = Object.create(null);
    for (const [name, idle] of this.#idle)
      result[name] = idle.map((entry) => entry.socket);
    return result;
  }
  get requests(): Record<string, ClientRequest[]> {
    const result: Record<string, ClientRequest[]> = Object.create(null);
    for (const ticket of this.#waiting)
      (result[ticket.name] ??= []).push(ticket.request);
    return result;
  }
  _oneShot(): Agent {
    return new Agent();
  }
  getName(options: RequestOptions = {}): string {
    if (options.socketPath !== undefined) return "unix:" + options.socketPath;
    return (
      (options.host ?? options.hostname ?? "localhost") +
      ":" +
      (options.port ?? "") +
      ":" +
      (options.family || "")
    );
  }
  createConnection(options: Endpoint): Socket {
    const keepAlive = this.keepAlive;
    const keepAliveInitialDelay = this.keepAliveMsecs;
    return connect(
      options.path === undefined
        ? { ...options, keepAlive, keepAliveInitialDelay }
        : { path: options.path, keepAlive, keepAliveInitialDelay },
    );
  }
  keepSocketAlive(socket: Socket): boolean {
    socket.setKeepAlive(true, this.keepAliveMsecs);
    socket.unref();
    return true;
  }
  reuseSocket(socket: Socket, request: ClientRequest): void {
    request.reusedSocket = true;
    socket.ref();
    socket._asyncReset();
  }
  _enqueue(request: ClientRequest, endpoint: Endpoint): void {
    const name =
      this.getName === Agent.prototype.getName
        ? endpoint.path !== undefined
          ? "unix:" + endpoint.path
          : endpoint.host + ":" + endpoint.port + ":" + (endpoint.family || "")
        : this.getName({
            ...endpoint.request,
            host: endpoint.host,
            port: endpoint.port,
            family: endpoint.family,
            ...(endpoint.path === undefined
              ? {}
              : { socketPath: endpoint.path }),
          });
    this.#waiting.push({
      request,
      endpoint,
      name,
      context: captureAsyncContext(),
    });
    this.#pump();
  }
  _remove(request: ClientRequest): void {
    if (this.#waiting.length === 0) return;
    const index = this.#waiting.findIndex(
      (ticket) => ticket.request === request,
    );
    if (index >= 0) this.#waiting.splice(index, 1);
  }
  readonly #onError = (): void => {};
  #pump(): void {
    if (this.#pumping) return;
    this.#pumping = true;
    try {
      for (let i = 0; i < this.#waiting.length;) {
        const ticket = this.#waiting[i];
        if (ticket === undefined) break;
        const { request, endpoint, name } = ticket;
        if (request.destroyed) {
          this.#waiting.splice(i, 1);
          continue;
        }
        const idle = this.#idle.get(name);
        const entry =
          this.scheduling === "fifo" ? idle?.[0] : idle?.[idle.length - 1];
        if (entry !== undefined) {
          entry.retire();
          if (
            entry.socket.destroyed ||
            entry.socket.readableEnded ||
            (entry.expiresAt > 0 && Date.now() >= entry.expiresAt)
          ) {
            if (!entry.socket.destroyed) entry.socket.destroy();
            continue;
          }
          this.#waiting.splice(i, 1);
          runInAsyncContext(ticket.context, () => {
            this.reuseSocket(entry.socket, request);
            request._attach(entry.socket);
          });
          continue;
        }
        let used = 0;
        for (const key of this.#active.values()) if (key === name) used++;
        if (
          used >= this.maxSockets ||
          this.#active.size >= this.maxTotalSockets
        ) {
          i++;
          continue;
        }
        this.#waiting.splice(i, 1);
        runInAsyncContext(ticket.context, () => {
          let socket: Socket;
          try {
            socket = this.createConnection(endpoint);
          } catch (error) {
            request.destroy(
              error instanceof Error ? error : new Error(String(error)),
            );
            return;
          }
          this.#active.set(socket, name);
          socket.on("error", this.#onError);
          socket.once("close", () => {
            this.#active.delete(socket);
            this.#pump();
          });
          request._attach(socket);
        });
      }
    } finally {
      this.#pumping = false;
    }
  }
  _detach(socket: Socket): void {
    this.#active.delete(socket);
    socket.off("error", this.#onError);
    this.#pump();
  }
  _release(socket: Socket, reusable: boolean, hint: unknown): void {
    const key = this.#active.get(socket);
    if (key === undefined) return;
    let timeout = this.options.timeout ?? 0;
    if (hint !== undefined) {
      const text = typeof hint === "string" ? hint : String(hint);
      let seconds = -1;
      if (text.startsWith("timeout=")) {
        let value = 0;
        let i = 8;
        while (i < text.length) {
          const c = text.charCodeAt(i);
          if (c < 48 || c > 57) break;
          value = value * 10 + (c - 48);
          i++;
        }
        if (i > 8) seconds = value;
      } else {
        const advertised = /(?:^|[,;])[ \t]*timeout=(\d+)/i.exec(text);
        if (advertised !== null) seconds = Number(advertised[1]);
      }
      if (seconds >= 0) {
        const budget = seconds * 1000 - 1000;
        if (budget <= 0) reusable = false;
        else timeout = timeout === 0 ? budget : Math.min(timeout, budget);
      }
    }
    const waiting =
      this.#waiting.length !== 0 &&
      this.#waiting.some((ticket) => ticket.name === key);
    const idle = this.#idle.get(key) ?? [];
    if (
      socket.destroyed ||
      socket.readableEnded ||
      !reusable ||
      (!waiting && (!this.keepAlive || idle.length >= this.maxFreeSockets))
    ) {
      socket.destroy();
      return;
    }
    if (!this.keepSocketAlive(socket)) {
      socket.destroy();
      return;
    }
    const expire = (): void => {
      socket.destroy();
    };
    const retire = (): void => {
      const last = idle.length - 1;
      if (last >= 0 && idle[last]?.socket === socket) {
        idle.pop();
      } else {
        for (let idx = 0; idx < idle.length; idx++) {
          if (idle[idx]?.socket === socket) {
            idle.splice(idx, 1);
            break;
          }
        }
      }
      if (idle.length === 0) this.#idle.delete(key);
      socket.off("data", expire);
      socket.off("end", expire);
      socket.off("timeout", expire);
      socket.off("close", retire);
      socket.setTimeout(0);
    };
    const expiresAt = timeout > 0 ? Date.now() + timeout : 0;
    idle.push({ socket, expiresAt, retire });
    this.#idle.set(key, idle);
    socket.once("close", retire);
    socket.once("end", expire);
    socket.on("data", expire);
    socket.once("timeout", expire);
    socket.setTimeout(timeout);
    socket.resume();
    this.#pump();
  }
  destroy(): void {
    for (const socket of this.#active.keys()) socket.destroy();
  }
}
export const globalAgent = new Agent({
  keepAlive: true,
  scheduling: "lifo",
  timeout: 5000,
});

function optionsFor(
  input: RequestOptions | URL | string | undefined,
  options: RequestOptions | undefined,
): RequestOptions {
  if (typeof input === "string" || input instanceof URL) {
    const url = typeof input === "string" ? new URL(input) : input;
    return {
      protocol: url.protocol,
      hostname: url.hostname.replace(/^\[|\]$/g, ""),
      ...(url.port === "" ? {} : { port: url.port }),
      path: url.pathname + url.search,
      ...(url.username || url.password
        ? {
            auth:
              decodeURIComponent(url.username) +
              ":" +
              decodeURIComponent(url.password),
          }
        : {}),
      ...options,
    };
  }
  if (options === undefined) return input === undefined ? {} : { ...input };
  return { ...input, ...options };
}
function reset(message: string): Error {
  return Object.assign(new Error(message), { code: "ECONNRESET" });
}
export class ClientRequest extends OutgoingMessage {
  readonly method: string;
  readonly path: string;
  readonly host: string;
  readonly protocol: string;
  readonly agent: Agent | false;
  reusedSocket = false;
  aborted = false;
  res: IncomingMessage | null = null;
  #current: IncomingMessage | undefined = undefined;
  #head: Head | undefined = undefined;
  #parser: HttpParser | undefined = undefined;
  #owned: Socket | undefined = undefined;
  #handoff: "connect" | "upgrade" | undefined = undefined;
  #settled = false;
  #socketErrorEmitted = false;
  #perfStart = -1;
  readonly #pool: Agent;
  readonly #options: RequestOptions;
  readonly #onError = (value: unknown): void => {
    if (this.#socketErrorEmitted || this.#settled || this.destroyed) return;
    this.#socketErrorEmitted = true;
    const error = value instanceof Error ? value : new Error(String(value));
    this.destroy(error);
  };
  readonly #onClose = (): void => {
    if (this.#settled || this.destroyed) return;
    if (this.res === null) this.destroy(reset("socket hang up"));
    else this.#abortResponse();
  };
  constructor(
    input?: RequestOptions | URL | string,
    options?: RequestOptions | ResponseListener,
    callback?: ResponseListener,
  ) {
    super();
    const config = optionsFor(
      input,
      typeof options === "function" ? undefined : options,
    );
    this.#options = config;
    const defaultAgent = config._defaultAgent ?? globalAgent;
    this.agent = config.agent ?? defaultAgent;
    this.#pool = this.agent === false ? defaultAgent._oneShot() : this.agent;
    this.protocol = config.protocol ?? defaultAgent.protocol;
    if (
      this.protocol !== this.#pool.protocol ||
      this.protocol !== defaultAgent.protocol
    )
      throw codedError(
        new TypeError(
          "Protocol " +
            this.protocol +
            " not supported. Expected " +
            defaultAgent.protocol,
        ),
        "ERR_INVALID_PROTOCOL",
      );
    this.method = (config.method ?? "GET").toUpperCase();
    validateHeaderName(this.method, "Method");
    this.path = config.path || "/";
    for (let i = 0; i < this.path.length; i++) {
      const c = this.path.charCodeAt(i);
      if (c < 0x21 || c > 0xff)
        throw codedError(
          new TypeError("Request path contains unescaped characters"),
          "ERR_UNESCAPED_CHARACTERS",
        );
    }
    this.host = config.hostname ?? config.host ?? "localhost";
    const port = Number(config.port ?? this.#pool.defaultPort);
    this.shouldKeepAlive =
      this.agent !== false &&
      (this.#pool.keepAlive || Number.isFinite(this.#pool.maxSockets));
    if (config.headers !== undefined) this._applyHeaders(config.headers);
    if (config.setHost !== false && !this.hasHeader("host")) {
      const host = this.host.includes(":") ? "[" + this.host + "]" : this.host;
      this.setHeader(
        "Host",
        port === this.#pool.defaultPort ? host : host + ":" + port,
      );
    }
    if (config.auth !== undefined && !this.hasHeader("authorization"))
      this.setHeader(
        "Authorization",
        "Basic " + Buffer.from(config.auth).toString("base64"),
      );
    const expect = this.getHeader("expect");
    if (expect !== undefined && String(expect) !== "") this.flushHeaders();
    if (config.timeout !== undefined) this._socketTimeout(config.timeout);
    const response = typeof options === "function" ? options : callback;
    if (response !== undefined)
      this.once("response", (value) => {
        if (value instanceof IncomingMessage) response(value);
      });
    const signal = config.signal;
    if (signal !== undefined) {
      if (!(signal instanceof AbortSignal))
        throw invalidArgument("signal", "an AbortSignal", signal);
      const abort = (): void => {
        this.destroy(abortError(signal.reason));
      };
      if (signal.aborted) queueMicrotask(abort);
      else {
        const subscription = addAbortListener(signal, abort);
        this.once("close", () => {
          subscription[Symbol.dispose]?.();
        });
      }
    }
    if (config._diagnostics !== false && hasPerfObserver("http"))
      this.#perfStart = perfNow();
    if (config._diagnostics !== false) {
      const ch = getClientChannels().created;
      if (ch.hasSubscribers) ch.publish({ request: this });
    }
    queueMicrotask(() => {
      if (this.destroyed) return;
      try {
        this.#pool._enqueue(this, {
          host: this.host,
          port,
          family: config.family ?? 0,
          path: config.socketPath,
          request: config,
        });
      } catch (error) {
        this.destroy(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  override _seal(): void {
    const alreadySent = this.headersSent;
    if (!alreadySent && this.#options._diagnostics !== false) {
      const ch = getClientChannels().start;
      if (ch.hasSubscribers) ch.publish({ request: this });
    }
    super._seal();
  }
  override _startLine(): string {
    return this.method + " " + this.path + " HTTP/1.1";
  }
  override _defaultsToChunked(): boolean {
    const method = this.method;
    return (
      method !== "GET" &&
      method !== "HEAD" &&
      method !== "DELETE" &&
      method !== "OPTIONS" &&
      method !== "TRACE" &&
      method !== "CONNECT"
    );
  }
  abort(): void {
    if (this.aborted || this.#settled) return;
    this.aborted = true;
    queueMicrotask(() => {
      this.emit("abort");
    });
    this.destroy();
  }
  _attach(socket: Socket): void {
    this.#owned = socket;
    socket.on("error", this.#onError);
    socket.on("close", this.#onClose);
    const join = this.#options.joinDuplicateHeaders === true;
    const parser = new HttpParser(
      socket,
      false,
      this.#options.maxHeaderSize ?? maxHeaderSize,
      join,
      {
        head: (head) => {
          const message = new IncomingMessage(socket);
          message._initialize(head, join, () => parser.resume());
          const status = head.statusCode;
          if (
            status === 101 ||
            (this.method === "CONNECT" && status >= 200 && status < 300)
          ) {
            message.upgrade = true;
            this.#current = message;
            this.#handoff = status === 101 ? "upgrade" : "connect";
            return "handoff";
          }
          if (status >= 100 && status < 200) {
            if (status === 100) this.emit("continue");
            this.emit("information", {
              statusCode: status,
              statusMessage: head.statusMessage,
              httpVersion: head.version,
              httpVersionMajor: 1,
              httpVersionMinor: Number(head.version[2]),
              headers: head.headers,
              rawHeaders: head.raw,
            });
            return "interim";
          }
          this.#head = head;
          this.#current = message;
          this.res = message;
          if (this.#options._diagnostics !== false) {
            const ch = getClientChannels().finish;
            if (ch.hasSubscribers)
              ch.publish({
                request: this,
                response: message,
              });
          }
          if (!this.emit("response", message)) message.resume();
          return this.method === "HEAD" || status === 204 || status === 304
            ? "empty"
            : "body";
        },
        body: (chunk) => this.#current?.push(chunk) ?? false,
        end: (trailers) => {
          const incoming = this.#current;
          const head = this.#head;
          socket.pause();
          const clean = !parser.hasBufferedBytes;
          parser.stop();
          if (incoming === undefined || head === undefined) return;
          incoming.once("end", () => {
            this.#settle(
              clean &&
                this.writableFinished &&
                this.shouldKeepAlive &&
                head.keepAlive &&
                (this.method === "HEAD" ||
                  head.statusCode === 204 ||
                  head.statusCode === 304 ||
                  head.headers["content-length"] !== undefined ||
                  hasToken(head.headers["transfer-encoding"], "chunked")),
              incoming,
            );
          });
          incoming._complete(trailers);
        },
        handoff: (bytes) => {
          const message = this.#current;
          const event = this.#handoff;
          this.#settled = true;
          this.#cleanup();
          this.#pool._detach(socket);
          socket._resetFlow();
          if (
            message === undefined ||
            event === undefined ||
            !this.emit(event, message, socket, bytes)
          )
            socket.destroy();
          this._closeNow();
        },
        error: (error) => {
          if (
            this.res !== null &&
            !this.res.complete &&
            Reflect.get(error, "code") === "HPE_INVALID_EOF_STATE"
          ) {
            this.#abortResponse();
            return;
          }
          this.destroy(error);
        },
      },
    );
    this.#parser = parser;
    socket.resume();
    this._setSocket(socket);
  }
  #cleanup(): void {
    this.#parser?.stop();
    this.#parser = undefined;
    this._detachTimeout();
    this.#owned?.off("close", this.#onClose);
    this.#owned?.off("error", this.#onError);
    this.#owned = undefined;
  }
  #abortResponse(): void {
    if (this.#settled) return;
    const socket = this.#owned;
    this.#settled = true;
    this.#cleanup();
    if (this.res !== null && !this.res.complete && !this.res.destroyed)
      this.res.destroy(reset("aborted"));
    if (socket !== undefined) this.#pool._release(socket, false, undefined);
    this._closeNow();
  }
  #settle(reusable: boolean, response?: IncomingMessage): void {
    if (this.#settled) return;
    const socket = this.#owned;
    this.#settled = true;
    this.#cleanup();
    if (
      this.#perfStart >= 0 &&
      response !== undefined &&
      hasPerfObserver("http")
    ) {
      const started = this.#perfStart;
      this.#perfStart = -1;
      const hostHeader = this.getHeader("host");
      const authority =
        hostHeader !== undefined
          ? String(hostHeader)
          : this.host.includes(":")
            ? "[" + this.host + "]"
            : this.host;
      emitPerfEntry(
        "http",
        "HttpClient",
        started,
        Math.max(0, perfNow() - started),
        {
          req: {
            method: this.method,
            url: this.protocol + "//" + authority + this.path,
            headers: this.getHeaders(),
          },
          res: {
            statusCode: response.statusCode,
            statusMessage: response.statusMessage,
            headers: response.headers,
          },
        },
      );
    } else {
      this.#perfStart = -1;
    }
    if (socket !== undefined)
      this.#pool._release(socket, reusable, this.#head?.headers["keep-alive"]);
    if (response !== undefined && !response.closed) {
      this.destroyed = true;
      response.once("close", () => {
        this._closeNow();
      });
    } else {
      this._closeNow();
    }
  }
  override _destroy(error: Error | null, done: Completion): void {
    this.#pool._remove(this);
    const socket = this.#owned;
    this.#settled = true;
    this.#cleanup();
    socket?.destroy();
    if (this.res !== null && !this.res.complete && !this.res.destroyed)
      this.res.destroy(reset("aborted"));
    const cause =
      error ??
      (this.res === null && !this.aborted ? reset("socket hang up") : null);
    if (cause !== null && this.#options._diagnostics !== false) {
      const ch = getClientChannels().error;
      if (ch.hasSubscribers) ch.publish({ request: this, error: cause });
    }
    done(cause);
  }
}

export function request(
  input?: RequestOptions | URL | string,
  options?: RequestOptions | ResponseListener,
  callback?: ResponseListener,
): ClientRequest {
  return new ClientRequest(input, options, callback);
}
export function get(
  input?: RequestOptions | URL | string,
  options?: RequestOptions | ResponseListener,
  callback?: ResponseListener,
): ClientRequest {
  const result = request(input, options, callback);
  result.end();
  return result;
}
