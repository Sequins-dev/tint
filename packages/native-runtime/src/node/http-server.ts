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
    const reason = this.statusMessage ?? STATUS_CODES[status] ?? "unknown";
    validateHeaderValue("statusMessage", reason);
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
  timeout = 0;
  maxHeadersCount: number | null = null;
  maxRequestsPerSocket = 0;
  readonly #options: ServerOptions;
  readonly #sessions = new Map<Socket, Connection>();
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
  }
  _acceptTransport(socket: Socket, accept: (socket: Socket) => void): void {
    accept(socket);
  }
  #accept(socket: Socket): void {
    if (this.#options.noDelay !== false) socket.setNoDelay();
    const connection: Connection = {
      idle: true,
      request: undefined,
      response: undefined,
    };
    const join = this.#options.joinDuplicateHeaders === true;
    const Message = this.#options.IncomingMessage ?? IncomingMessage;
    const Response = this.#options.ServerResponse ?? ServerResponse;
    this.#sessions.set(socket, connection);
    let responseDone = false;
    let handoff: "connect" | "upgrade" | undefined;
    let count = 0;
    let failed = false;
    let headerTimer: TintTimerHandle | undefined;
    let requestTimer: TintTimerHandle | undefined;
    const stopHeader = (): void => {
      if (headerTimer !== undefined) clearTimeout(headerTimer);
      headerTimer = undefined;
    };
    const stopRequest = (): void => {
      if (requestTimer !== undefined) clearTimeout(requestTimer);
      requestTimer = undefined;
    };
    const detach = (): void => {
      stopHeader();
      stopRequest();
      this.#sessions.delete(socket);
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
      const response = connection.response;
      if (message !== undefined && !message.complete) message._abort();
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
      stopHeader();
      stopRequest();
      if (!this.emit("clientError", error, socket)) {
        if (connection.response?.headersSent === true) socket.destroy();
        else {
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
      if (connection.idle && !socket.writableEnded) socket.end();
    };
    const expire = (): void => {
      reject(
        408,
        Object.assign(new Error("Request timeout"), {
          code: "ERR_HTTP_REQUEST_TIMEOUT",
        }),
      );
    };
    let receivingHead = false;
    const onData = (): void => {
      if (!connection.idle || receivingHead) return;
      receivingHead = true;
      socket.setTimeout(this.timeout);
      if (this.headersTimeout > 0)
        headerTimer = setTimeout(expire, this.headersTimeout).unref();
      if (this.requestTimeout > 0)
        requestTimer = setTimeout(expire, this.requestTimeout).unref();
    };
    const advance = (): void => {
      if (!responseDone || !connection.request?.complete) return;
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
        socket.setTimeout(
          this.keepAliveTimeout === 0
            ? 0
            : this.keepAliveTimeout + this.keepAliveTimeoutBuffer,
        );
        parser.resume();
      }
    };
    socket.on("close", onClose);
    socket.on("error", onError);
    socket.on("timeout", onTimeout);
    socket.on("data", onData);
    onData();
    const parser = new HttpParser(
      socket,
      true,
      this.#options.maxHeaderSize ?? maxHeaderSize,
      join,
      {
        head: (head: Head) => {
          onData();
          stopHeader();
          receivingHead = false;
          connection.idle = false;
          const message = new Message(socket);
          message._initialize(head, join, () => parser.resume(), true);
          connection.request = message;
          if (
            head.version === "1.1" &&
            this.#options.requireHostHeader !== false &&
            head.headers.host === undefined
          ) {
            failed = true;
            stopRequest();
            socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
            return "handoff";
          }
          if (head.method === "CONNECT") {
            handoff = "connect";
            return "handoff";
          }
          if (
            hasToken(head.headers.connection, "upgrade") &&
            head.headers.upgrade !== undefined &&
            (this.#options.shouldUpgradeCallback?.(message) ??
              this.listenerCount("upgrade") > 0)
          ) {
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
          connection.response = response;
          response._setSocket(socket, true);
          responseDone = false;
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
            response._detachSocket();
            responseDone = true;
            if (
              !message.complete &&
              message.readableFlowing === null &&
              message.listenerCount("readable") === 0
            )
              message.resume();
            advance();
            response._closeClean();
          });
          const expect = String(head.headers.expect ?? "").toLowerCase();
          if (expect === "100-continue" && head.version === "1.1") {
            if (!this.emit("checkContinue", message, response)) {
              response.writeContinue();
              this.emit("request", message, response);
            }
          } else if (expect !== "" && head.version === "1.1") {
            if (!this.emit("checkExpectation", message, response)) {
              response.statusCode = 417;
              response.shouldKeepAlive = false;
              response.end();
            }
          } else this.emit("request", message, response);
          return "body";
        },
        body: (bytes) => connection.request?.push(bytes) ?? false,
        end: (trailers) => {
          stopRequest();
          parser.pause();
          connection.request?._complete(trailers);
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
