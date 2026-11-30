declare module "node:dgram" {
  import type { Buffer } from "node:buffer";
  import type { EventEmitter } from "node:events";
  export type SocketType = "udp4" | "udp6";
  export interface SocketOptions {
    type: SocketType;
    reuseAddr?: boolean;
    ipv6Only?: boolean;
    recvBufferSize?: number;
    sendBufferSize?: number;
    signal?: AbortSignal;
  }
  export interface BindOptions {
    port?: number;
    address?: string;
  }
  export interface AddressInfo {
    address: string;
    family: "IPv4" | "IPv6";
    port: number;
  }
  export interface RemoteInfo extends AddressInfo {
    size: number;
  }
  type Message = string | ArrayBufferView;
  type SendCallback = (error: Error | null, bytes?: number) => void;
  type MessageListener = (message: Buffer, remote: RemoteInfo) => void;
  interface DatagramEvents {
    listening: [];
    message: [Buffer, RemoteInfo];
    connect: [];
    close: [];
    error: [Error];
  }
  export class Socket extends EventEmitter<DatagramEvents> {
    constructor(
      options: SocketOptions | SocketType,
      listener?: MessageListener,
    );
    readonly type: SocketType;
    bind(port?: number, address?: string, callback?: () => void): this;
    bind(port?: number, callback?: () => void): this;
    bind(options: BindOptions, callback?: () => void): this;
    bind(callback: () => void): this;
    connect(
      port: number,
      address?: string,
      callback?: (error?: Error) => void,
    ): void;
    connect(port: number, callback?: (error?: Error) => void): void;
    disconnect(): void;
    address(): AddressInfo;
    remoteAddress(): AddressInfo;
    send(
      message: Message | readonly Message[],
      port: number,
      address?: string,
      callback?: SendCallback,
    ): void;
    send(
      message: Message | readonly Message[],
      port: number,
      callback?: SendCallback,
    ): void;
    send(message: Message | readonly Message[], callback?: SendCallback): void;
    send(
      message: Message,
      offset: number,
      length: number,
      port: number,
      address?: string,
      callback?: SendCallback,
    ): void;
    send(
      message: Message,
      offset: number,
      length: number,
      callback?: SendCallback,
    ): void;
    close(callback?: () => void): this;
    ref(): this;
    unref(): this;
    setBroadcast(flag: boolean): void;
    setTTL(ttl: number): number;
    setMulticastTTL(ttl: number): number;
    setMulticastLoopback(flag: boolean): boolean;
    addMembership(group: string, interfaceAddress?: string): void;
    dropMembership(group: string, interfaceAddress?: string): void;
    getRecvBufferSize(): number;
    getSendBufferSize(): number;
    setRecvBufferSize(size: number): void;
    setSendBufferSize(size: number): void;
  }
  export function createSocket(
    options: SocketOptions | SocketType,
    listener?: MessageListener,
  ): Socket;
  const dgram: Omit<typeof import("node:dgram"), "default">;
  export default dgram;
}
