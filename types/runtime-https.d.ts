declare module "node:https" {
  import type {
    Agent as HttpAgent,
    AgentOptions as HttpAgentOptions,
    ClientRequest,
    IncomingMessage,
    RequestOptions as HttpRequestOptions,
    Server as HttpServer,
    ServerOptions as HttpServerOptions,
    ServerResponse,
  } from "node:http";
  import type {
    SecureContextOptions,
    ServerOptions as TlsServerOptions,
    TlsServerEvents,
  } from "node:tls";
  interface ClientCredentials extends SecureContextOptions {
    servername?: string;
    rejectUnauthorized?: boolean;
    ALPNProtocols?: readonly string[] | Uint8Array;
  }
  export interface AgentOptions extends HttpAgentOptions, ClientCredentials {}
  export interface RequestOptions
    extends HttpRequestOptions, ClientCredentials {}
  export interface ServerOptions extends HttpServerOptions, TlsServerOptions {}
  type RequestListener = (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void;
  type ResponseListener = (response: IncomingMessage) => void;
  export class Server extends HttpServer<TlsServerEvents> {
    constructor(options?: ServerOptions, listener?: RequestListener);
  }
  export class Agent extends HttpAgent {
    constructor(options?: AgentOptions);
    readonly protocol: "https:";
    readonly defaultPort: 443;
  }
  export const globalAgent: Agent;
  export function createServer(
    options?: ServerOptions,
    listener?: RequestListener,
  ): Server;
  export function createServer(listener: RequestListener): Server;
  export function request(
    input?: URL | string | RequestOptions,
    listener?: ResponseListener,
  ): ClientRequest;
  export function request(
    input: URL | string,
    options: RequestOptions,
    listener?: ResponseListener,
  ): ClientRequest;
  export function get(
    input?: URL | string | RequestOptions,
    listener?: ResponseListener,
  ): ClientRequest;
  export function get(
    input: URL | string,
    options: RequestOptions,
    listener?: ResponseListener,
  ): ClientRequest;
  const https: Omit<typeof import("node:https"), "default">;
  export default https;
}
