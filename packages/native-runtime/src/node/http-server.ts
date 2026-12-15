import { Buffer } from "node:buffer";
import { Server as NetServer, Socket } from "./net.ts";
import { codedError, invalidArgument, outOfRange } from "./coded-errors.ts";
import {
  HttpParser,
  hasToken,
  headers,
  maxHeaderSize,
  type Head,
} from "./http-parser.ts";
import {
  IncomingMessage,
  OutgoingMessage,
  validateHeaderName,
  validateHeaderValue,
  type HeaderInput,
  type HeaderMap,
} from "./http-message.ts";
import type { Completion } from "./stream.ts";
import { channel, type Channel } from "./diagnostics-channel.ts";
import {
  emitPerfEntry,
  hasPerfObserver,
  perfNow,
} from "./perf-hooks-bridge.ts";

interface HttpServerChannels {
  readonly requestStart: Channel;
  readonly responseCreated: Channel;
  readonly responseFinish: Channel;
}
let serverChannels: HttpServerChannels | undefined;
function getServerChannels(): HttpServerChannels {
  if (serverChannels === undefined) {
    serverChannels = {
      requestStart: channel("http.server.request.start"),
      responseCreated: channel("http.server.response.created"),
      responseFinish: channel("http.server.response.finish"),
    };
  }
  return serverChannels;
}

export const STATUS_CODES: Record<number, string> = {
  100: "Continue",
  101: "Switching Protocols",
  102: "Processing",
  103: "Early Hints",
  200: "OK",
  201: "Created",
  202: "Accepted",
  203: "Non-Authoritative Information",
  204: "No Content",
  205: "Reset Content",
  206: "Partial Content",
  207: "Multi-Status",
  208: "Already Reported",
  226: "IM Used",
  300: "Multiple Choices",
  301: "Moved Permanently",
  302: "Found",
  303: "See Other",
  304: "Not Modified",
  305: "Use Proxy",
  307: "Temporary Redirect",
  308: "Permanent Redirect",
  400: "Bad Request",
  401: "Unauthorized",
  402: "Payment Required",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  406: "Not Acceptable",
  407: "Proxy Authentication Required",
  408: "Request Timeout",
  409: "Conflict",
  410: "Gone",
  411: "Length Required",
  412: "Precondition Failed",
  413: "Payload Too Large",
  414: "URI Too Long",
  415: "Unsupported Media Type",
  416: "Range Not Satisfiable",
  417: "Expectation Failed",
  418: "I'm a Teapot",
  421: "Misdirected Request",
  422: "Unprocessable Entity",
  423: "Locked",
  424: "Failed Dependency",
  425: "Too Early",
  426: "Upgrade Required",
  428: "Precondition Required",
  429: "Too Many Requests",
  431: "Request Header Fields Too Large",
  451: "Unavailable For Legal Reasons",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
  505: "HTTP Version Not Supported",
  506: "Variant Also Negotiates",
  507: "Insufficient Storage",
  508: "Loop Detected",
  509: "Bandwidth Limit Exceeded",
  510: "Not Extended",
  511: "Network Authentication Required",
};

export class ServerResponse extends OutgoingMessage {
  statusCode = 200;
  statusMessage: string | undefined = undefined;
  override sendDate = true;
  _keepAliveTimeout = 0;
  constructor(readonly req: IncomingMessage) {
    super();
  }
  override _keepAliveHeader(): string | undefined {
    if (this.shouldKeepAlive && this._keepAliveTimeout > 0)
      return "timeout=" + Math.floor(this._keepAliveTimeout / 1000);
    return undefined;
  }
  override _usesBody(): boolean {
    const status = this.statusCode;
    return (
      this.req.method !== "HEAD" &&
      status >= 200 &&
      status !== 204 &&
      status !== 304
    );
  }
  override _version(): string {
    return this.req.httpVersion === "1.0" ? "1.0" : "1.1";
  }
  override _startLine(): string {
    const status = Number(this.statusCode);
    if (!Number.isInteger(status) || status < 100 || status > 999)
      throw codedError(
        new RangeError("Invalid status code: " + status),
        "ERR_HTTP_INVALID_STATUS_CODE",
      );
    this.statusCode = status;
    const custom = this.statusMessage;
    const reason =
      custom === undefined ? (STATUS_CODES[status] ?? "unknown") : custom;
    if (custom !== undefined) validateHeaderValue("statusMessage", reason);
    this.statusMessage = reason;
    return "HTTP/1.1 " + status + " " + reason;
  }
  writeHead(
    statusCode: number,
    statusMessage?: string | HeaderInput,
    headers?: HeaderInput,
  ): ServerResponse {
    if (this.headersSent)
      throw codedError(
        new Error("Cannot write headers after they are sent to the client"),
        "ERR_HTTP_HEADERS_SENT",
      );
    this.statusCode = statusCode;
    if (typeof statusMessage === "string") this.statusMessage = statusMessage;
    const fields =
      typeof statusMessage === "string" ? headers : (statusMessage ?? headers);
    if (fields !== undefined) this._applyHeaders(fields);
    this._seal();
    return this;
  }
  writeContinue(callback?: Completion): void {
    this._send("HTTP/1.1 100 Continue\r\n\r\n", callback);
  }
  writeProcessing(): void {
    this._send("HTTP/1.1 102 Processing\r\n\r\n");
  }
  writeEarlyHints(hints: HeaderMap, callback?: Completion): void {
    const link = hints.link;
    if (link === undefined || (Array.isArray(link) && link.length === 0))
      return;
    let result = "HTTP/1.1 103 Early Hints\r\n";
    for (const [name, value] of Object.entries(hints)) {
      validateHeaderName(name);
      const text = Array.isArray(value) ? value.join(", ") : value;
      validateHeaderValue(name, text);
      result += name + ": " + String(text) + "\r\n";
    }
    this._send(result + "\r\n", callback);
  }
}

export interface ServerOptions {
  headersTimeout?: number;
  requestTimeout?: number;
  keepAliveTimeout?: number;
  keepAliveTimeoutBuffer?: number;
  connectionsCheckingInterval?: number;
  maxHeaderSize?: number;
  highWaterMark?: number;
  joinDuplicateHeaders?: boolean;
  requireHostHeader?: boolean;
  noDelay?: boolean;
  IncomingMessage?: new (socket: Socket) => IncomingMessage;
  ServerResponse?: new (request: IncomingMessage) => ServerResponse;
  shouldUpgradeCallback?: (request: IncomingMessage) => boolean;
}
type Listener = (...args: unknown[]) => unknown;
type RequestListener = (
  request: IncomingMessage,
  response: ServerResponse,
) => void;
interface Connection {
  idle: boolean;
  request: IncomingMessage | undefined;
  response: ServerResponse | undefined;
  headersDeadline: number;
  requestDeadline: number;
  expire(): void;
}
function deadline(
  value: number | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 0)
    throw invalidArgument(name, "a non-negative integer", value);
  return value;
}
export class Server extends NetServer {
  headersTimeout: number;
  requestTimeout: number;
  keepAliveTimeout: number;
  keepAliveTimeoutBuffer: number;
  connectionsCheckingInterval: number;
  timeout = 0;
  maxHeadersCount: number | null = null;
  maxRequestsPerSocket = 0;
  httpAllowHalfOpen = false;
  readonly #options: ServerOptions;
  readonly #sessions = new Map<Socket, Connection>();
  #checkTimer: TintTimerHandle | undefined = undefined;
  #closing = false;
  constructor(
    options?: ServerOptions | RequestListener,
    listener?: RequestListener,
  ) {
    const settings = typeof options === "function" ? {} : (options ?? {});
    super({
      allowHalfOpen: true,
      ...(settings.highWaterMark === undefined
        ? {}
        : { highWaterMark: settings.highWaterMark }),
    });
    this.#options = settings;
    this.requestTimeout = deadline(
      settings.requestTimeout,
      300000,
      "requestTimeout",
    );
    this.headersTimeout = deadline(
      settings.headersTimeout,
      Math.min(this.requestTimeout, 60000),
      "headersTimeout",
    );
    if (this.requestTimeout > 0 && this.headersTimeout > this.requestTimeout)
      throw outOfRange(
        "headersTimeout",
        "at most requestTimeout",
        this.headersTimeout,
      );
    this.keepAliveTimeout = deadline(
      settings.keepAliveTimeout,
      5000,
      "keepAliveTimeout",
    );
    this.keepAliveTimeoutBuffer = deadline(
      settings.keepAliveTimeoutBuffer,
      1000,
      "keepAliveTimeoutBuffer",
    );
    this.connectionsCheckingInterval = deadline(
      settings.connectionsCheckingInterval,
      30000,
      "connectionsCheckingInterval",
    );
    const callback = typeof options === "function" ? options : listener;
    if (callback !== undefined)
      this.on("request", (req, res) => {
        if (req instanceof IncomingMessage && res instanceof ServerResponse)
          callback(req, res);
      });
    this.on("connection", (socket) => {
      if (socket instanceof Socket)
        this._acceptTransport(socket, (wrapped) => this.#accept(wrapped));
    });
    this.on("listening", () => {
      this.#closing = false;
    });
    this.on("close", () => {
      this.#stopChecking();
    });
  }
  #startChecking(): void {
    if (
      this.#checkTimer !== undefined ||
      this.connectionsCheckingInterval === 0 ||
      this.#sessions.size === 0
    )
      return;
    this.#checkTimer = setInterval(() => {
      this.#checkConnections();
    }, this.connectionsCheckingInterval).unref();
  }
  #stopChecking(): void {
    if (this.#checkTimer !== undefined) {
      clearInterval(this.#checkTimer);
      this.#checkTimer = undefined;
    }
  }
  #checkConnections(): void {
    if (this.#sessions.size === 0) {
      this.#stopChecking();
      return;
    }
    const headersTimeout = this.headersTimeout;
    const requestTimeout = this.requestTimeout;
    if (headersTimeout === 0 && requestTimeout === 0) return;
    const now = Date.now();
    for (const connection of this.#sessions.values()) {
      if (
        (headersTimeout > 0 &&
          connection.headersDeadline !== 0 &&
          now >= connection.headersDeadline) ||
        (requestTimeout > 0 &&
          connection.requestDeadline !== 0 &&
          now >= connection.requestDeadline)
      ) {
        connection.expire();
      }
    }
  }
  _acceptTransport(socket: Socket, accept: (socket: Socket) => void): void {
    accept(socket);
  }
  #accept(socket: Socket): void {
    if (this.#options.noDelay !== false) socket.setNoDelay();
    const expire = (): void => {
      reject(
        408,
        Object.assign(new Error("Request timeout"), {
          code: "ERR_HTTP_REQUEST_TIMEOUT",
        }),
      );
    };
    const connection: Connection = {
      idle: true,
      request: undefined,
      response: undefined,
      headersDeadline: 0,
      requestDeadline: 0,
      expire,
    };
    const join = this.#options.joinDuplicateHeaders === true;
    const Message = this.#options.IncomingMessage ?? IncomingMessage;
    const Response = this.#options.ServerResponse ?? ServerResponse;
    this.#sessions.set(socket, connection);
    this.#startChecking();
    const pending: { request: IncomingMessage; response: ServerResponse }[] =
      [];
    let handoff: "connect" | "upgrade" | undefined;
    let count = 0;
    let failed = false;
    const detach = (): void => {
      connection.headersDeadline = 0;
      connection.requestDeadline = 0;
      this.#sessions.delete(socket);
      if (this.#sessions.size === 0) this.#stopChecking();
      socket.off("close", onClose);
      socket.off("error", onError);
      socket.off("timeout", onTimeout);
      socket.off("end", onEnd);
      socket.off("data", onData);
      socket.setTimeout(0);
    };
    const onClose = (): void => {
      detach();
      parser.stop();
      const message = connection.request;
      if (message !== undefined && !message.complete) message._abort();
      for (const entry of pending.splice(0)) {
        if (!entry.response.writableFinished && !entry.response.destroyed)
          entry.response.destroy();
        if (!entry.request.complete && !entry.request.destroyed)
          entry.request.destroy(
            Object.assign(new Error("aborted"), { code: "ECONNRESET" }),
          );
      }
      const response = connection.response;
      if (
        response !== undefined &&
        !response.writableFinished &&
        !response.destroyed
      )
        response.destroy();
      if (message !== undefined && !message.complete && !message.destroyed)
        message.destroy(
          Object.assign(new Error("aborted"), { code: "ECONNRESET" }),
        );
    };
    const reject = (status: number, error: Error): void => {
      if (failed || socket.destroyed) return;
      failed = true;
      parser.stop();
      connection.headersDeadline = 0;
      connection.requestDeadline = 0;
      if (!this.emit("clientError", error, socket)) {
        if (connection.request !== undefined && !connection.request.complete) {
          socket.destroy(error);
        } else if (connection.response?.headersSent === true) {
          socket.destroy();
        } else {
          socket.end(
            "HTTP/1.1 " +
              status +
              " " +
              STATUS_CODES[status] +
              "\r\nConnection: close\r\n\r\n",
          );
          if (!socket.readableEnded && !socket.destroyed) socket.resume();
        }
      }
    };
    const onError = (value: unknown): void => {
      reject(400, value instanceof Error ? value : new Error(String(value)));
    };
    const onTimeout = (): void => {
      const req = connection.request;
      const res = connection.response;
      const requestObserved =
        req !== undefined && !req.complete && req.emit("timeout", socket);
      const responseObserved =
        res !== undefined &&
        !res.writableFinished &&
        res.emit("timeout", socket);
      if (
        !requestObserved &&
        !responseObserved &&
        !this.emit("timeout", socket)
      )
        socket.destroy();
    };
    const onEnd = (): void => {
      if ((connection.idle || !this.httpAllowHalfOpen) && !socket.writableEnded)
        socket.end();
    };
    let receivingHead = false;
    const onData = (): void => {
      if (!connection.idle || receivingHead) return;
      receivingHead = true;
      if (socket.timeout !== this.timeout) socket.setTimeout(this.timeout);
      if (this.headersTimeout > 0 || this.requestTimeout > 0) {
        const now = Date.now();
        connection.headersDeadline =
          this.headersTimeout > 0 ? now + this.headersTimeout : 0;
        connection.requestDeadline =
          this.requestTimeout > 0 ? now + this.requestTimeout : 0;
      }
    };
    const advance = (): void => {
      if (pending.length > 0) return;
      if (connection.request !== undefined && !connection.request.complete)
        return;
      const reusable =
        connection.response?.shouldKeepAlive === true && !this.#closing;
      connection.request = undefined;
      connection.response?._detachTimeout();
      connection.response = undefined;
      connection.idle = true;
      if (!reusable || socket.readableEnded) {
        parser.stop();
        socket.end();
        if (!socket.readableEnded && !socket.destroyed) socket.resume();
      } else {
        const keepAlive =
          this.keepAliveTimeout === 0
            ? 0
            : this.keepAliveTimeout + this.keepAliveTimeoutBuffer;
        if (socket.timeout !== keepAlive || keepAlive !== 0)
          socket.setTimeout(keepAlive);
        parser.resume();
      }
    };
    socket.on("close", onClose);
    socket.on("error", onError);
    socket.on("timeout", onTimeout);
    socket.on("data", onData);
    onData();
    const resumeParser = (): void => {
      parser.resume();
    };
    const parser = new HttpParser(
      socket,
      true,
      this.#options.maxHeaderSize ?? maxHeaderSize,
      join,
      {
        head: (head: Head) => {
          onData();
          connection.headersDeadline = 0;
          receivingHead = false;
          connection.idle = false;
          const message = new Message(socket);
          message._initialize(head, join, resumeParser, true);
          connection.request = message;
          if (
            head.version === "1.1" &&
            this.#options.requireHostHeader !== false &&
            head.headers.host === undefined
          ) {
            failed = true;
            connection.requestDeadline = 0;
            socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
            return "handoff";
          }
          if (head.method === "CONNECT") {
            message.upgrade = true;
            handoff = "connect";
            return "handoff";
          }
          if (
            hasToken(head.headers.connection, "upgrade") &&
            head.headers.upgrade !== undefined &&
            (this.#options.shouldUpgradeCallback?.(message) ??
              this.listenerCount("upgrade") > 0)
          ) {
            message.upgrade = true;
            handoff = "upgrade";
            return "handoff";
          }
          if (this.maxHeadersCount !== null && this.maxHeadersCount > 0) {
            message.rawHeaders = message.rawHeaders.slice(
              0,
              this.maxHeadersCount * 2,
            );
            message.headers = headers(message.rawHeaders, join);
          }
          const response = new Response(message);
          const perfStart = hasPerfObserver("http") ? perfNow() : -1;
          const entry = { request: message, response };
          pending.push(entry);
          if (pending.length === 1) {
            connection.response = response;
            response._setSocket(socket, true);
          }
          const onServerResponseCreated = getServerChannels().responseCreated;
          if (onServerResponseCreated.hasSubscribers)
            onServerResponseCreated.publish({ request: message, response });
          count++;
          response.shouldKeepAlive =
            head.keepAlive &&
            !this.#closing &&
            (this.maxRequestsPerSocket === 0 ||
              count < this.maxRequestsPerSocket);
          response._keepAliveTimeout = this.keepAliveTimeout;
          response.on("error", () => {
            socket.destroy();
          });
          response.once("finish", () => {
            if (perfStart >= 0 && hasPerfObserver("http")) {
              emitPerfEntry(
                "http",
                "HttpRequest",
                perfStart,
                Math.max(0, perfNow() - perfStart),
                {
                  req: {
                    method: message.method,
                    url: message.url,
                    headers: message.headers,
                  },
                  res: {
                    statusCode: response.statusCode,
                    statusMessage: response.statusMessage,
                    headers: response.getHeaders(),
                  },
                },
              );
            }
            const onServerResponseFinish = getServerChannels().responseFinish;
            if (onServerResponseFinish.hasSubscribers)
              onServerResponseFinish.publish({
                request: message,
                response,
                socket,
                server: this,
              });
            response._detachSocket();
            response._detachTimeout();
            const idx = pending.indexOf(entry);
            if (idx >= 0) pending.splice(idx, 1);
            if (
              !message.complete &&
              message.readableFlowing === null &&
              message.listenerCount("readable") === 0
            )
              message.resume();
            response._closeClean();
            if (pending.length > 0 && !failed && !socket.destroyed) {
              const next = pending[0];
              if (next !== undefined) {
                connection.response = next.response;
                next.response._setSocket(socket, true);
              }
              if (pending.length < 16) parser.resume();
            } else {
              connection.response = response;
              advance();
            }
          });
          const onServerRequestStart = getServerChannels().requestStart;
          if (onServerRequestStart.hasSubscribers)
            onServerRequestStart.publish({
              request: message,
              response,
              socket,
              server: this,
            });
          const rawExpect = head.headers.expect;
          if (rawExpect !== undefined && head.version === "1.1") {
            const expect = String(rawExpect).toLowerCase();
            if (expect === "100-continue") {
              if (!this.emit("checkContinue", message, response)) {
                response.writeContinue();
                this.emit("request", message, response);
              }
            } else if (expect !== "") {
              if (!this.emit("checkExpectation", message, response)) {
                response.statusCode = 417;
                response.shouldKeepAlive = false;
                response.end();
              }
            } else this.emit("request", message, response);
          } else this.emit("request", message, response);
          return "body";
        },
        body: (bytes) => connection.request?.push(bytes) ?? false,
        end: (trailers) => {
          connection.requestDeadline = 0;
          const finishedRequest = connection.request;
          finishedRequest?._complete(trailers);
          const headResponse = pending[0]?.response ?? connection.response;
          const keepReading =
            headResponse?.shouldKeepAlive === true &&
            !this.#closing &&
            pending.length < 16;
          if (!keepReading) parser.pause();
          advance();
        },
        error: (error) =>
          reject(
            Reflect.get(error, "code") === "HPE_HEADER_OVERFLOW" ? 431 : 400,
            error,
          ),
        handoff: (bytes) => {
          if (failed) return;
          detach();
          socket._resetFlow();
          if (
            handoff === undefined ||
            !this.emit(handoff, connection.request, socket, bytes)
          )
            socket.destroy();
        },
      },
    );
    socket.on("end", onEnd);
  }
  setTimeout(milliseconds: number, callback?: Listener): Server {
    this.timeout = deadline(milliseconds, 0, "timeout");
    if (callback !== undefined) this.on("timeout", callback);
    return this;
  }
  closeIdleConnections(): void {
    for (const [socket, state] of this.#sessions)
      if (state.idle) socket.destroy();
  }
  closeAllConnections(): void {
    for (const socket of this.#sessions.keys()) socket.destroy();
  }
  override close(callback?: Listener): Server {
    this.#closing = true;
    this.closeIdleConnections();
    super.close(callback);
    return this;
  }
}

export function createServer(
  options?: ServerOptions | RequestListener,
  callback?: RequestListener,
): Server {
  return new Server(options, callback);
}
