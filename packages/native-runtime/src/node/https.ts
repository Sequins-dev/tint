import { Buffer } from "node:buffer";
import { policyDigest } from "./tls-bindings.ts";
import {
  Agent as HttpAgent,
  ClientRequest,
  type AgentOptions as HttpAgentOptions,
  type RequestOptions as HttpRequestOptions,
  type Endpoint,
} from "./http-client.ts";
import {
  Server as HttpServer,
  type ServerResponse,
  type ServerOptions as HttpServerOptions,
} from "./http-server.ts";
import type { IncomingMessage } from "./http-message.ts";
import { type Socket, isIP } from "./net.ts";
import {
  createSecureContext,
  TLSSocket,
  connect,
  serverTransport,
  type ServerOptions as TlsServerOptions,
  type ConnectionOptions,
} from "./tls-runtime.ts";
import type { SecureContextOptions } from "./tls-host.ts";

interface ClientCredentials extends SecureContextOptions {
  servername?: string;
  rejectUnauthorized?: boolean;
  ALPNProtocols?: readonly string[] | Uint8Array;
}
export interface AgentOptions extends HttpAgentOptions, ClientCredentials {}
export interface RequestOptions extends HttpRequestOptions, ClientCredentials {}
export interface ServerOptions extends HttpServerOptions, TlsServerOptions {}
type RequestListener = (
  request: IncomingMessage,
  response: ServerResponse,
) => void;
type ResponseListener = (message: IncomingMessage) => void;
function policyPart(
  input: string | Uint8Array | readonly (string | Uint8Array)[] | undefined,
): string | string[] | null {
  if (input === undefined) return null;
  if (typeof input === "string") return input;
  if (input instanceof Uint8Array) return Buffer.from(input).toString("base64");
  return input.map((value) =>
    typeof value === "string" ? value : Buffer.from(value).toString("base64"),
  );
}
export class Agent extends HttpAgent {
  readonly #settings: AgentOptions;
  constructor(options: AgentOptions = {}) {
    super(options, "https:", 443);
    this.#settings = options;
  }
  override _oneShot(): Agent {
    return new Agent({ ...this.#settings, keepAlive: false });
  }
  #credentials(options: RequestOptions): ClientCredentials {
    const settings = this.#settings;
    const ca = options.ca ?? settings.ca;
    const key = options.key ?? settings.key;
    const cert = options.cert ?? settings.cert;
    const servername = options.servername ?? settings.servername;
    const rejectUnauthorized =
      options.rejectUnauthorized ?? settings.rejectUnauthorized;
    const ALPNProtocols = options.ALPNProtocols ?? settings.ALPNProtocols;
    const minVersion = options.minVersion ?? settings.minVersion;
    const maxVersion = options.maxVersion ?? settings.maxVersion;
    return {
      ...(ca === undefined ? {} : { ca }),
      ...(key === undefined ? {} : { key }),
      ...(cert === undefined ? {} : { cert }),
      ...(servername === undefined ? {} : { servername }),
      ...(rejectUnauthorized === undefined ? {} : { rejectUnauthorized }),
      ...(ALPNProtocols === undefined ? {} : { ALPNProtocols }),
      ...(minVersion === undefined ? {} : { minVersion }),
      ...(maxVersion === undefined ? {} : { maxVersion }),
    };
  }
  override getName(options: RequestOptions = {}): string {
    const credentials = this.#credentials(options);
    // Pool names contain a digest of the verification policy and credentials,
    // never the key, certificate or CA material themselves.
    const policy = JSON.stringify([
      credentials.servername ?? null,
      credentials.rejectUnauthorized !== false,
      credentials.minVersion ?? null,
      credentials.maxVersion ?? null,
      policyPart(credentials.ca),
      policyPart(credentials.cert),
      policyPart(credentials.key),
      policyPart(credentials.ALPNProtocols),
    ]);
    return super.getName(options) + ":" + policyDigest(policy);
  }
  override createConnection(endpoint: Endpoint): Socket {
    const options = this.#credentials(endpoint.request);
    const name =
      options.servername ?? (isIP(endpoint.host) === 0 ? endpoint.host : "");
    const connection: ConnectionOptions = {
      ...options,
      servername: name,
      host: endpoint.host,
      port: endpoint.port,
      family: endpoint.family,
      ...(endpoint.path === undefined ? {} : { path: endpoint.path }),
    };
    const socket = connect(connection);
    socket.once("secureConnect", () => {
      const failure = checkProtocol(socket);
      if (failure !== undefined) socket.destroy(failure);
    });
    return socket;
  }
}
export const globalAgent = new Agent({
  keepAlive: true,
  scheduling: "lifo",
  timeout: 5000,
});

function checkProtocol(socket: TLSSocket): Error | undefined {
  if (socket.alpnProtocol === false || socket.alpnProtocol === "http/1.1")
    return undefined;
  return Object.assign(
    new Error("Unsupported HTTPS ALPN protocol: " + socket.alpnProtocol),
    {
      code: "ERR_TLS_ALPN_PROTOCOL",
    },
  );
}

export class Server extends HttpServer {
  readonly #settings: ServerOptions;
  constructor(options: ServerOptions = {}, listener?: RequestListener) {
    super(options, listener);
    this.#settings = {
      ...options,
      secureContext: options.secureContext ?? createSecureContext(options),
      ALPNProtocols: options.ALPNProtocols ?? ["http/1.1"],
      allowHalfOpen: true,
    };
  }
  override _acceptTransport(
    socket: Socket,
    accept: (socket: Socket) => void,
  ): void {
    serverTransport(this, socket, this.#settings, (wrapped) => {
      const failure = checkProtocol(wrapped);
      if (failure !== undefined) wrapped.destroy(failure);
      else accept(wrapped);
    });
  }
}
export function createServer(
  options?: ServerOptions | RequestListener,
  listener?: RequestListener,
): Server {
  return typeof options === "function"
    ? new Server({}, options)
    : new Server(options, listener);
}
export function request(
  input?: URL | string | RequestOptions,
  options?: RequestOptions | ResponseListener,
  listener?: ResponseListener,
): ClientRequest {
  const settings = {
    ...(typeof options === "function" ? {} : options),
    _defaultAgent: globalAgent,
  };
  return new ClientRequest(
    input,
    settings,
    typeof options === "function" ? options : listener,
  );
}
export function get(
  input?: URL | string | RequestOptions,
  options?: RequestOptions | ResponseListener,
  listener?: ResponseListener,
): ClientRequest {
  const client = request(input, options, listener);
  client.end();
  return client;
}
export default { Server, Agent, globalAgent, createServer, request, get };
