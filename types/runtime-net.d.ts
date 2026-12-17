declare module "node:net" {
  import type { Buffer } from "node:buffer";
  import type { EventEmitter } from "node:events";
  import type { Duplex, DuplexOptions } from "node:stream";
  export interface AddressInfo {
    address: string;
    family: "IPv4" | "IPv6";
    port: number;
  }
  export interface SocketConstructorOpts extends DuplexOptions {
    noDelay?: boolean;
    keepAlive?: boolean;
    keepAliveInitialDelay?: number;
    timeout?: number;
    autoSelectFamily?: boolean;
    autoSelectFamilyAttemptTimeout?: number;
  }
  export interface TcpSocketConnectOpts extends SocketConstructorOpts {
    port: number;
    host?: string;
    family?: 0 | 4 | 6;
  }
  export interface IpcSocketConnectOpts extends SocketConstructorOpts {
    path: string;
  }
  export type SocketConnectOpts = TcpSocketConnectOpts | IpcSocketConnectOpts;
  export interface ServerOpts {
    allowHalfOpen?: boolean;
    pauseOnConnect?: boolean;
    highWaterMark?: number;
  }
  export interface ListenOptions {
    port?: number;
    host?: string;
    family?: 0 | 4 | 6;
    path?: string;
    backlog?: number;
    ipv6Only?: boolean;
  }
  export interface DropArgument {
    localAddress?: string;
    localPort?: number;
    localFamily?: string;
    remoteAddress?: string;
    remotePort?: number;
    remoteFamily?: string;
  }
  interface ServerEvents {
    listening: [];
    connection: [socket: Socket];
    error: [error: Error];
    close: [];
    drop: [data?: DropArgument];
  }
  export class Socket<
    Events extends Record<keyof Events, unknown[]> = {},
  > extends Duplex<string | Uint8Array, Buffer, Events> {
    constructor(options?: SocketConstructorOpts);
    readonly connecting: boolean;
    readonly pending: boolean;
    readonly readyState:
      "opening" | "open" | "readOnly" | "writeOnly" | "closed";
    readonly bytesRead: number;
    readonly bytesWritten: number;
    readonly localAddress: string | undefined;
    readonly localPort: number | undefined;
    readonly localFamily: "IPv4" | "IPv6" | undefined;
    readonly remoteAddress: string | undefined;
    readonly remotePort: number | undefined;
    readonly remoteFamily: "IPv4" | "IPv6" | undefined;
    readonly timeout: number;
    readonly autoSelectFamilyAttemptedAddresses: string[] | undefined;
    connect(options: SocketConnectOpts, callback?: () => void): this;
    connect(
      port: number,
      host?: string | (() => void),
      callback?: () => void,
    ): this;
    connect(path: string, callback?: () => void): this;
    address(): AddressInfo | Record<string, never>;
    setTimeout(milliseconds: number, callback?: () => void): this;
    setNoDelay(enable?: boolean): this;
    setKeepAlive(enable?: boolean, delay?: number): this;
    destroySoon(): void;
    resetAndDestroy(): this;
    ref(): this;
    unref(): this;
    on(
      event: "connect" | "ready" | "timeout" | "drain" | "finish" | "end",
      listener: () => void,
    ): this;
    on(
      event: "lookup",
      listener: (
        error: Error | null,
        address: string | undefined,
        family: number | undefined,
        host: string,
      ) => void,
    ): this;
    on(event: "data", listener: (chunk: Buffer) => void): this;
    on(event: "error", listener: (error: Error) => void): this;
    on(event: "close", listener: (hadError: boolean) => void): this;
    on(event: "close", listener: () => void): this;
    on(
      event: "connectionAttempt" | "connectionAttemptTimeout",
      listener: (ip: string, port: number, family: number) => void,
    ): this;
    on(
      event: "connectionAttemptFailed",
      listener: (
        ip: string,
        port: number,
        family: number,
        error: Error,
      ) => void,
    ): this;
  }
  export class Server<
    Events extends Record<keyof Events, unknown[]> = {},
  > extends EventEmitter<ServerEvents & Events> {
    constructor(connectionListener?: (socket: Socket) => void);
    constructor(
      options?: ServerOpts,
      connectionListener?: (socket: Socket) => void,
    );
    readonly listening: boolean;
    maxConnections?: number;
    address(): AddressInfo | string | null;
    listen(options: ListenOptions, callback?: () => void): this;
    listen(
      port?: number,
      hostname?: string | number | (() => void),
      backlog?: number | (() => void),
      callback?: () => void,
    ): this;
    listen(
      path: string,
      backlog?: number | (() => void),
      callback?: () => void,
    ): this;
    close(callback?: (error?: Error) => void): this;
    getConnections(
      callback: (error: Error | null, count: number) => void,
    ): void;
    ref(): this;
    unref(): this;
  }
  export function createServer(
    connectionListener?: (socket: Socket) => void,
  ): Server;
  export function createServer(
    options: ServerOpts,
    connectionListener?: (socket: Socket) => void,
  ): Server;
  export function connect(
    options: SocketConnectOpts,
    callback?: () => void,
  ): Socket;
  export function connect(
    port: number,
    host?: string | (() => void),
    callback?: () => void,
  ): Socket;
  export function connect(path: string, callback?: () => void): Socket;
  export { connect as createConnection };
  export function isIP(input: unknown): 0 | 4 | 6;
  export function isIPv4(input: unknown): boolean;
  export function isIPv6(input: unknown): boolean;
  export function getDefaultAutoSelectFamily(): boolean;
  export function setDefaultAutoSelectFamily(value: boolean): void;
  export function getDefaultAutoSelectFamilyAttemptTimeout(): number;
  export function setDefaultAutoSelectFamilyAttemptTimeout(value: number): void;
  export class SocketAddress {
    constructor(options?: {
      address?: string;
      family?: "ipv4" | "ipv6";
      port?: number;
      flowlabel?: number;
    });
    readonly address: string;
    readonly family: "ipv4" | "ipv6";
    readonly port: number;
    readonly flowlabel: number;
    static parse(input: string): SocketAddress | undefined;
  }
  export class BlockList {
    static isBlockList(value: unknown): value is BlockList;
    addAddress(address: string | SocketAddress, type?: "ipv4" | "ipv6"): void;
    addRange(
      start: string | SocketAddress,
      end: string | SocketAddress,
      type?: "ipv4" | "ipv6",
    ): void;
    addSubnet(
      network: string | SocketAddress,
      prefix: number,
      type?: "ipv4" | "ipv6",
    ): void;
    check(address: string | SocketAddress, type?: "ipv4" | "ipv6"): boolean;
    readonly rules: string[];
    toJSON(): string[];
    fromJSON(data: string | readonly string[]): void;
  }
  const net: Omit<typeof import("node:net"), "default">;
  export default net;
}
