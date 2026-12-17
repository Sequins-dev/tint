declare module "node:http" {
  import type { Buffer } from "node:buffer";
  import type { Socket, Server as NetServer } from "node:net";
  import type { Readable, Writable, Completion } from "node:stream";

  export type OutgoingHttpHeader = number | string | readonly string[];
  export interface OutgoingHttpHeaders {
    [name: string]: OutgoingHttpHeader | undefined;
  }
  export interface IncomingHttpHeaders {
    [name: string]: string | string[] | undefined;
    "set-cookie"?: string[];
  }
  export type HeaderInput = OutgoingHttpHeaders | readonly string[];

  export interface InformationEvent {
    statusCode: number;
    statusMessage: string;
    httpVersion: string;
    httpVersionMajor: number;
    httpVersionMinor: number;
    headers: IncomingHttpHeaders;
    rawHeaders: string[];
  }

  export class IncomingMessage extends Readable<
    Buffer,
    {
      aborted: [];
      timeout: [socket?: Socket];
    }
  > {
    constructor(socket: Socket);
    readonly socket: Socket;
    readonly connection: Socket;
    readonly httpVersion: string;
    readonly httpVersionMajor: number;
    readonly httpVersionMinor: number;
    readonly method: string | undefined;
    readonly url: string | undefined;
    readonly statusCode: number | undefined;
    readonly statusMessage: string | undefined;
    readonly headers: IncomingHttpHeaders;
    readonly headersDistinct: Record<string, string[]>;
    readonly rawHeaders: string[];
    readonly trailers: IncomingHttpHeaders;
    readonly trailersDistinct: Record<string, string[]>;
    readonly rawTrailers: string[];
    readonly aborted: boolean;
    readonly complete: boolean;
    setTimeout(milliseconds: number, callback?: () => void): this;
  }

  export class OutgoingMessage<
    Events extends Record<keyof Events, unknown[]> = {},
  > extends Writable<
    string | Uint8Array,
    Events & {
      socket: [Socket];
      timeout: [socket?: Socket];
    }
  > {
    readonly socket: Socket | null;
    readonly connection: Socket | null;
    readonly headersSent: boolean;
    readonly finished: boolean;
    sendDate: boolean;
    shouldKeepAlive: boolean;
    strictContentLength: boolean;
    setTimeout(milliseconds: number, callback?: () => void): this;
    setHeader(name: string, value: OutgoingHttpHeader): this;
    appendHeader(name: string, value: OutgoingHttpHeader): this;
    getHeader(name: string): OutgoingHttpHeader | undefined;
    getHeaders(): OutgoingHttpHeaders;
    getHeaderNames(): string[];
    getRawHeaderNames(): string[];
    hasHeader(name: string): boolean;
    removeHeader(name: string): void;
    addTrailers(
      headers: OutgoingHttpHeaders | readonly (readonly [string, string])[],
    ): void;
    flushHeaders(): void;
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
  }
  type ResponseListener = (response: IncomingMessage) => void;
  export class ClientRequest extends OutgoingMessage<{
    response: [IncomingMessage];
    information: [InformationEvent];
    continue: [];
    upgrade: [IncomingMessage, Socket, Buffer];
    connect: [IncomingMessage, Socket, Buffer];
    abort: [];
  }> {
    constructor(
      input: URL | string,
      options?: RequestOptions,
      callback?: ResponseListener,
    );
    constructor(
      input?: URL | string | RequestOptions,
      callback?: ResponseListener,
    );
    readonly method: string;
    readonly path: string;
    readonly host: string;
    readonly protocol: string;
    readonly agent: Agent | false;
    readonly reusedSocket: boolean;
    readonly aborted: boolean;
    readonly res: IncomingMessage | null;
    abort(): void;
  }

  export class ServerResponse extends OutgoingMessage {
    constructor(request: IncomingMessage);
    readonly req: IncomingMessage;
    statusCode: number;
    statusMessage: string | undefined;
    writeHead(
      statusCode: number,
      statusMessage?: string,
      headers?: HeaderInput,
    ): this;
    writeHead(statusCode: number, headers?: HeaderInput): this;
    writeContinue(callback?: Completion): void;
    writeProcessing(): void;
    writeEarlyHints(hints: OutgoingHttpHeaders, callback?: Completion): void;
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
  export class Agent {
    constructor(options?: AgentOptions);
    readonly options: AgentOptions;
    readonly protocol: string;
    readonly defaultPort: number;
    readonly keepAlive: boolean;
    readonly keepAliveMsecs: number;
    readonly totalSocketCount: number;
    readonly sockets: Record<string, Socket[]>;
    readonly freeSockets: Record<string, Socket[]>;
    readonly requests: Record<string, ClientRequest[]>;
    maxSockets: number;
    maxTotalSockets: number;
    maxFreeSockets: number;
    scheduling: "fifo" | "lifo";
    getName(options?: RequestOptions): string;
    createConnection(options: {
      host: string;
      port: number;
      family: 0 | 4 | 6;
      path: string | undefined;
    }): Socket;
    keepSocketAlive(socket: Socket): boolean;
    reuseSocket(socket: Socket, request: ClientRequest): void;
    destroy(): void;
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
    IncomingMessage?: typeof IncomingMessage;
    ServerResponse?: typeof ServerResponse;
    shouldUpgradeCallback?: (request: IncomingMessage) => boolean;
  }
  type RequestListener = (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void;
  export class Server<
    Events extends Record<keyof Events, unknown[]> = {},
  > extends NetServer<
    Events & {
      request: [IncomingMessage, ServerResponse];
      checkContinue: [IncomingMessage, ServerResponse];
      checkExpectation: [IncomingMessage, ServerResponse];
      upgrade: [IncomingMessage, Socket, Buffer];
      connect: [IncomingMessage, Socket, Buffer];
      clientError: [Error & { code?: string }, Socket];
      timeout: [Socket];
    }
  > {
    constructor(listener?: RequestListener);
    constructor(options: ServerOptions, listener?: RequestListener);
    headersTimeout: number;
    requestTimeout: number;
    keepAliveTimeout: number;
    keepAliveTimeoutBuffer: number;
    timeout: number;
    maxHeadersCount: number | null;
    maxRequestsPerSocket: number;
    setTimeout(milliseconds: number, callback?: (socket: Socket) => void): this;
    closeAllConnections(): void;
    closeIdleConnections(): void;
  }
  export function createServer(listener?: RequestListener): Server;
  export function createServer(
    options: ServerOptions,
    listener?: RequestListener,
  ): Server;
  export function request(
    input?: URL | string | RequestOptions,
    callback?: ResponseListener,
  ): ClientRequest;
  export function request(
    input: URL | string,
    options: RequestOptions,
    callback?: ResponseListener,
  ): ClientRequest;
  export function get(
    input?: URL | string | RequestOptions,
    callback?: ResponseListener,
  ): ClientRequest;
  export function get(
    input: URL | string,
    options: RequestOptions,
    callback?: ResponseListener,
  ): ClientRequest;
  export function validateHeaderName(name: string, label?: string): void;
  export function validateHeaderValue(name: string, value: unknown): void;
  export const METHODS: string[];
  export const STATUS_CODES: Record<number, string | undefined>;
  export const maxHeaderSize: number;
  export const globalAgent: Agent;
  export function setMaxIdleHTTPParsers(max: number): void;
  export const WebSocket: unknown;
  export const CloseEvent: unknown;
  export const MessageEvent: unknown;
  const http: Omit<typeof import("node:http"), "default">;
  export default http;
}
