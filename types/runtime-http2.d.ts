declare module "node:http2" {
  import type { Buffer } from "node:buffer";
  import { EventEmitter } from "node:events";
  import type { Socket, Server as NetServer } from "node:net";
  import { Duplex } from "node:stream";
  import type {
    ConnectionOptions as TLSConnectionOptions,
    ServerOptions as TlsOptions,
  } from "node:tls";

  export interface Settings {
    headerTableSize?: number;
    enablePush?: boolean;
    maxConcurrentStreams?: number;
    initialWindowSize?: number;
    maxFrameSize?: number;
    maxHeaderListSize?: number;
    enableConnectProtocol?: boolean;
  }
  export interface OutgoingHttpHeaders {
    [name: string]: string | number | readonly string[] | undefined;
    ":method"?: string;
    ":path"?: string;
    ":scheme"?: string;
    ":authority"?: string;
    ":status"?: number;
  }
  export interface IncomingHttpHeaders {
    [name: string]: string | number | string[] | undefined;
    ":method"?: string;
    ":path"?: string;
    ":scheme"?: string;
    ":authority"?: string;
    ":status"?: number;
    "set-cookie"?: string[];
  }
  export interface SessionOptions extends TLSConnectionOptions {
    settings?: Settings;
    createConnection?(authority: URL, options: SessionOptions): Socket;
  }
  export interface ServerOptions extends TlsOptions {
    settings?: Settings;
    allowHTTP1?: boolean;
  }
  export interface StreamOptions {
    endStream?: boolean;
    signal?: AbortSignal;
  }
  export interface Http2Stream extends Duplex {
    readonly session: Http2Session;
    readonly id: number;
    readonly headersSent: boolean;
    readonly sentHeaders: OutgoingHttpHeaders | undefined;
    readonly pending: boolean;
    readonly rstCode: number;
    close(code?: number, callback?: () => void): void;
    on(
      event: "response" | "headers" | "trailers",
      listener: (
        headers: IncomingHttpHeaders,
        flags: number,
        raw: string[],
      ) => void,
    ): this;
    on(event: string | symbol, listener: (...args: any[]) => void): this;
  }
  export interface ServerHttp2Stream extends Http2Stream {
    respond(
      headers?: OutgoingHttpHeaders,
      options?: { endStream?: boolean },
    ): void;
    additionalHeaders(headers: OutgoingHttpHeaders): void;
  }
  export type ClientHttp2Stream = Http2Stream;
  export interface Http2Session extends EventEmitter {
    readonly socket: Socket;
    readonly type: number;
    readonly connecting: boolean;
    readonly closed: boolean;
    readonly destroyed: boolean;
    readonly localSettings: Settings;
    readonly remoteSettings: Settings;
    readonly pendingSettingsAck: boolean;
    readonly encrypted: boolean;
    readonly alpnProtocol: string;
    close(callback?: () => void): void;
    destroy(error?: Error, code?: number): void;
    goaway(code?: number, lastStreamID?: number, opaqueData?: Uint8Array): void;
    ping(
      callback: (
        error: Error | null,
        duration: number,
        payload: Buffer,
      ) => void,
    ): boolean;
    ping(
      payload: Uint8Array,
      callback: (
        error: Error | null,
        duration: number,
        payload: Buffer,
      ) => void,
    ): boolean;
    settings(
      settings: Settings,
      callback?: (
        error: Error | null,
        settings: Settings,
        duration: number,
      ) => void,
    ): void;
    ref(): void;
    unref(): void;
    setTimeout(milliseconds: number, callback?: () => void): this;
  }
  export interface ClientHttp2Session extends Http2Session {
    request(
      headers?: OutgoingHttpHeaders,
      options?: StreamOptions,
    ): ClientHttp2Stream;
  }
  export type ServerHttp2Session = Http2Session;
  export interface Http2Server extends NetServer {
    on(
      event: "stream",
      listener: (
        stream: ServerHttp2Stream,
        headers: IncomingHttpHeaders,
        flags: number,
        raw: string[],
      ) => void,
    ): this;
    on(event: "session", listener: (session: ServerHttp2Session) => void): this;
    on(event: string | symbol, listener: (...args: any[]) => void): this;
  }
  export type Http2SecureServer = Http2Server;
  export const constants: Readonly<{
    NGHTTP2_NO_ERROR: number;
    NGHTTP2_PROTOCOL_ERROR: number;
    NGHTTP2_INTERNAL_ERROR: number;
    NGHTTP2_FLOW_CONTROL_ERROR: number;
    NGHTTP2_SETTINGS_TIMEOUT: number;
    NGHTTP2_STREAM_CLOSED: number;
    NGHTTP2_FRAME_SIZE_ERROR: number;
    NGHTTP2_REFUSED_STREAM: number;
    NGHTTP2_CANCEL: number;
    NGHTTP2_COMPRESSION_ERROR: number;
    NGHTTP2_CONNECT_ERROR: number;
    NGHTTP2_ENHANCE_YOUR_CALM: number;
    NGHTTP2_INADEQUATE_SECURITY: number;
    NGHTTP2_HTTP_1_1_REQUIRED: number;
    HTTP2_HEADER_METHOD: ":method";
    HTTP2_HEADER_PATH: ":path";
    HTTP2_HEADER_STATUS: ":status";
    HTTP2_HEADER_AUTHORITY: ":authority";
    HTTP2_HEADER_SCHEME: ":scheme";
    HTTP2_HEADER_CONTENT_TYPE: "content-type";
    HTTP2_HEADER_CONTENT_LENGTH: "content-length";
    HTTP_STATUS_OK: number;
    HTTP_STATUS_BAD_REQUEST: number;
    HTTP_STATUS_NOT_FOUND: number;
    HTTP_STATUS_INTERNAL_SERVER_ERROR: number;
  }>;
  export function connect(
    authority: string | URL,
    listener?: (session: ClientHttp2Session, socket: Socket) => void,
  ): ClientHttp2Session;
  export function connect(
    authority: string | URL,
    options: SessionOptions,
    listener?: (session: ClientHttp2Session, socket: Socket) => void,
  ): ClientHttp2Session;
  export function createServer(options?: ServerOptions): Http2Server;
  export function createSecureServer(options: ServerOptions): Http2SecureServer;
  export function getDefaultSettings(): Settings;
  export function getPackedSettings(settings: Settings): Buffer;
  export function getUnpackedSettings(
    bytes: Uint8Array,
    options?: { validate?: boolean },
  ): Settings;
  const http2: {
    constants: typeof constants;
    connect: typeof connect;
    createServer: typeof createServer;
    createSecureServer: typeof createSecureServer;
    getDefaultSettings: typeof getDefaultSettings;
    getPackedSettings: typeof getPackedSettings;
    getUnpackedSettings: typeof getUnpackedSettings;
  };
  export default http2;
}
