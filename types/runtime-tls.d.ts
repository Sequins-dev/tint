declare module "node:tls" {
  import type { Buffer } from "node:buffer";
  import type { Socket, Server as NetServer } from "node:net";
  type Credential = string | Uint8Array;
  export type SecureVersion = "TLSv1" | "TLSv1.1" | "TLSv1.2" | "TLSv1.3";
  export interface SecureContextOptions {
    key?: Credential;
    cert?: Credential | readonly Credential[];
    ca?: Credential | readonly Credential[];
    minVersion?: SecureVersion;
    maxVersion?: SecureVersion;
  }
  export class SecureContext {
    constructor(options?: SecureContextOptions);
  }
  export interface PeerCertificate {
    subject?: { CN?: string };
    issuer?: { CN?: string };
    subjectaltname?: string;
    raw?: Buffer;
  }
  export interface CipherNameAndProtocol {
    name: string;
    standardName: string;
    version: string;
  }
  export interface ConnectionOptions extends SecureContextOptions {
    host?: string;
    port?: number;
    path?: string;
    family?: 0 | 4 | 6;
    socket?: Socket;
    servername?: string;
    secureContext?: SecureContext;
    rejectUnauthorized?: boolean;
    requestCert?: boolean;
    ALPNProtocols?: readonly string[] | Uint8Array;
    checkServerIdentity?: (
      host: string,
      certificate: PeerCertificate,
    ) => Error | undefined;
    timeout?: number;
    signal?: AbortSignal;
    isServer?: boolean;
    allowHalfOpen?: boolean;
    SNICallback?: (
      hostname: string,
      callback: (error: Error | null, context?: SecureContext) => void,
    ) => void;
  }
  export class TLSSocket extends Socket<{
    secure: [];
    secureConnect: [];
    session: [Buffer];
  }> {
    constructor(socket: Socket, options?: ConnectionOptions);
    readonly encrypted: true;
    readonly authorized: boolean;
    readonly authorizationError: string | null;
    readonly alpnProtocol: string | false;
    readonly servername: string | false;
    getPeerCertificate(detailed?: boolean): PeerCertificate;
    getCipher(): CipherNameAndProtocol | undefined;
    getProtocol(): string | null;
  }
  export interface ServerOptions extends ConnectionOptions {
    handshakeTimeout?: number;
  }
  export interface TlsServerEvents {
    secureConnection: [TLSSocket];
    tlsClientError: [Error, TLSSocket | Socket];
    newSession: [id: Buffer, data: Buffer, callback: () => void];
  }
  type SecureListener = (socket: TLSSocket) => void;
  export class Server extends NetServer<TlsServerEvents> {
    constructor(options?: ServerOptions, listener?: SecureListener);
    addContext(
      hostname: string,
      context: SecureContext | SecureContextOptions,
    ): void;
    setSecureContext(options: SecureContextOptions): void;
  }
  export function createServer(
    options?: ServerOptions,
    listener?: SecureListener,
  ): Server;
  export function createServer(listener: SecureListener): Server;
  export function createSecureContext(
    options?: SecureContextOptions,
  ): SecureContext;
  export function connect(
    options: ConnectionOptions,
    callback?: () => void,
  ): TLSSocket;
  export function connect(port: number, callback?: () => void): TLSSocket;
  export function connect(
    port: number,
    options: ConnectionOptions,
    callback?: () => void,
  ): TLSSocket;
  export function connect(
    port: number,
    host: string,
    options?: ConnectionOptions,
    callback?: () => void,
  ): TLSSocket;
  export function connect(
    port: number,
    host: string,
    callback?: () => void,
  ): TLSSocket;
  export function getCiphers(): string[];
  export function getCACertificates(
    type?: "default" | "system" | "bundled" | "extra",
  ): string[];
  export function setDefaultCACertificates(
    certs: Iterable<string | ArrayBufferView>,
  ): void;
  export function checkServerIdentity(
    hostname: string,
    certificate: PeerCertificate,
  ): Error | undefined;
  export const DEFAULT_CIPHERS: string;
  export const DEFAULT_MIN_VERSION: SecureVersion;
  export const DEFAULT_MAX_VERSION: SecureVersion;
  export const DEFAULT_ECDH_CURVE: string;
  export const CLIENT_RENEG_LIMIT: number;
  export const CLIENT_RENEG_WINDOW: number;
  export const rootCertificates: readonly string[];
  const tls: Omit<typeof import("node:tls"), "default">;
  export default tls;
}
