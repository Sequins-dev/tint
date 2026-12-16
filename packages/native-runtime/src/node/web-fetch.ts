import { Buffer } from "node:buffer";
import { addAbortListener } from "./abort-listener.ts";
import { ReadableStream } from "./stream-web-core.ts";
import type { Channel } from "./diagnostics-channel.ts";
import type { request as httpRequestFn } from "./http-client.ts";
import type { request as httpsRequestFn } from "./https.ts";
import type { Socket as NetSocket } from "./net.ts";
import type { performance as perfSingleton } from "./perf-hooks.ts";
import type {
  SupportedContentCoding,
  createContentDecoder as createContentDecoderFn,
} from "./web-fetch-decode.ts";
import {
  Blob,
  Body,
  File,
  FormData,
  Headers,
  Request,
  Response,
  parseMimeType,
  resolveBlobURL,
  streamFromBytes,
  type ByteStream,
  type Entry,
  type RequestInit,
  type RequestMode,
} from "./web-fetch-types.ts";

export {
  Blob,
  File,
  FormData,
  Headers,
  Request,
  Response,
  type BodyInit,
  type HeadersInit,
  type RequestInit,
  type RequestMode,
  type ResponseInit,
} from "./web-fetch-types.ts";

const defaultUserAgent = "node";

interface UndiciChannels {
  readonly requestCreate: Channel;
  readonly requestBodyChunkSent: Channel;
  readonly requestBodySent: Channel;
  readonly requestHeaders: Channel;
  readonly requestBodyChunkReceived: Channel;
  readonly requestTrailers: Channel;
  readonly requestError: Channel;
  readonly clientBeforeConnect: Channel;
  readonly clientConnected: Channel;
  readonly clientConnectError: Channel;
  readonly clientSendHeaders: Channel;
}

interface FetchRuntimeModules {
  readonly submit: typeof httpRequestFn | typeof httpsRequestFn;
  readonly Socket: typeof NetSocket;
  readonly performance: typeof perfSingleton;
  readonly channels: UndiciChannels;
}

let cachedHttpRequest: typeof httpRequestFn | undefined = undefined;
let cachedHttpsRequest: typeof httpsRequestFn | undefined = undefined;
let cachedSocketCtor: typeof NetSocket | undefined = undefined;
let cachedPerformance: typeof perfSingleton | undefined = undefined;
let cachedChannels: UndiciChannels | undefined = undefined;
let cachedCreateContentDecoder: typeof createContentDecoderFn | undefined =
  undefined;

const networkModuleLoaderSymbol = Symbol.for("tint.network.loadModule");

function loadLazyNetworkModule(kind: string): object {
  const loader: unknown = Reflect.get(globalThis, networkModuleLoaderSymbol);
  if (typeof loader !== "function")
    throw new Error("Missing lazy network module loader for " + kind);
  const mod: unknown = Reflect.apply(loader, undefined, [kind]);
  if (typeof mod !== "object" || mod === null)
    throw new Error("Failed to load lazy network module " + kind);
  return mod;
}

function isHttpRequestFn(value: unknown): value is typeof httpRequestFn {
  return typeof value === "function";
}
function isHttpsRequestFn(value: unknown): value is typeof httpsRequestFn {
  return typeof value === "function";
}
function isNetSocketCtor(value: unknown): value is typeof NetSocket {
  return typeof value === "function";
}
function isPerformanceSingleton(value: unknown): value is typeof perfSingleton {
  return typeof value === "object" && value !== null;
}
function isChannelFactory(value: unknown): value is (name: string) => Channel {
  return typeof value === "function";
}
function isCreateContentDecoderFn(
  value: unknown,
): value is typeof createContentDecoderFn {
  return typeof value === "function";
}

function ensureFetchModules(secure: boolean): FetchRuntimeModules {
  let submit: typeof httpRequestFn | typeof httpsRequestFn;
  if (secure) {
    if (cachedHttpsRequest === undefined) {
      const fn: unknown = Reflect.get(
        loadLazyNetworkModule("https"),
        "request",
      );
      if (!isHttpsRequestFn(fn))
        throw new Error("Missing https.request export");
      cachedHttpsRequest = fn;
    }
    submit = cachedHttpsRequest;
  } else {
    if (cachedHttpRequest === undefined) {
      const fn: unknown = Reflect.get(loadLazyNetworkModule("http"), "request");
      if (!isHttpRequestFn(fn)) throw new Error("Missing http.request export");
      cachedHttpRequest = fn;
    }
    submit = cachedHttpRequest;
  }
  if (cachedSocketCtor === undefined) {
    const ctor: unknown = Reflect.get(loadLazyNetworkModule("net"), "Socket");
    if (!isNetSocketCtor(ctor)) throw new Error("Missing net.Socket export");
    cachedSocketCtor = ctor;
  }
  if (cachedPerformance === undefined) {
    const perf: unknown = Reflect.get(
      loadLazyNetworkModule("perf"),
      "performance",
    );
    if (!isPerformanceSingleton(perf))
      throw new Error("Missing perf-hooks.performance export");
    cachedPerformance = perf;
  }
  if (cachedChannels === undefined) {
    const chFn: unknown = Reflect.get(loadLazyNetworkModule("dc"), "channel");
    if (!isChannelFactory(chFn))
      throw new Error("Missing diagnostics-channel.channel export");
    cachedChannels = {
      requestCreate: chFn("undici:request:create"),
      requestBodyChunkSent: chFn("undici:request:bodyChunkSent"),
      requestBodySent: chFn("undici:request:bodySent"),
      requestHeaders: chFn("undici:request:headers"),
      requestBodyChunkReceived: chFn("undici:request:bodyChunkReceived"),
      requestTrailers: chFn("undici:request:trailers"),
      requestError: chFn("undici:request:error"),
      clientBeforeConnect: chFn("undici:client:beforeConnect"),
      clientConnected: chFn("undici:client:connected"),
      clientConnectError: chFn("undici:client:connectError"),
      clientSendHeaders: chFn("undici:client:sendHeaders"),
    };
  }
  return {
    submit,
    Socket: cachedSocketCtor,
    performance: cachedPerformance,
    channels: cachedChannels,
  };
}

function ensureContentDecoder(): typeof createContentDecoderFn {
  if (cachedCreateContentDecoder === undefined) {
    const fn: unknown = Reflect.get(
      loadLazyNetworkModule("decode"),
      "createContentDecoder",
    );
    if (!isCreateContentDecoderFn(fn))
      throw new Error("Missing web-fetch-decode.createContentDecoder export");
    cachedCreateContentDecoder = fn;
  }
  return cachedCreateContentDecoder;
}

interface UndiciRequestInfo {
  readonly origin: string;
  readonly method: string;
  readonly path: string;
  readonly headers: string[];
  addHeader(name: string, value: string): void;
}

function hasUndiciRequestSubscribers(channels: UndiciChannels): boolean {
  return (
    channels.requestCreate.hasSubscribers ||
    channels.requestBodyChunkSent.hasSubscribers ||
    channels.requestBodySent.hasSubscribers ||
    channels.requestHeaders.hasSubscribers ||
    channels.requestBodyChunkReceived.hasSubscribers ||
    channels.requestTrailers.hasSubscribers ||
    channels.requestError.hasSubscribers ||
    channels.clientSendHeaders.hasSubscribers
  );
}

function hasUndiciConnectSubscribers(channels: UndiciChannels): boolean {
  return (
    channels.clientBeforeConnect.hasSubscribers ||
    channels.clientConnected.hasSubscribers ||
    channels.clientConnectError.hasSubscribers
  );
}

function parseContentCodings(header: string | null): string[] {
  if (header === null) return [];
  const codings: string[] = [];
  for (const part of header.split(",")) {
    const coding = part.trim().toLowerCase();
    if (coding !== "") codings.push(coding);
  }
  return codings;
}
// Keep decoding selection narrow so future Zstd and chained codings extend
// cleanly here while unknown codings pass the wire body through.
function selectContentDecoder(
  header: string | null,
): SupportedContentCoding | null {
  const codings = parseContentCodings(header);
  if (codings.length !== 1) return null;
  const coding = codings[0];
  if (coding === "gzip" || coding === "x-gzip") return "gzip";
  if (coding === "deflate") return "deflate";
  if (coding === "br") return "br";
  return null;
}

function failure(cause?: unknown): TypeError {
  return cause === undefined
    ? new TypeError("fetch failed")
    : new TypeError("fetch failed", { cause });
}
function hexDigit(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}
function percentDecodeBytes(input: string): Uint8Array {
  const utf8 = new TextEncoder().encode(input);
  const out = new Uint8Array(utf8.byteLength);
  let write = 0;
  for (let i = 0; i < utf8.byteLength; i++) {
    const b = utf8[i] ?? 0;
    if (b === 37 && i + 2 < utf8.byteLength) {
      const hi = hexDigit(utf8[i + 1] ?? 0);
      const lo = hexDigit(utf8[i + 2] ?? 0);
      if (hi >= 0 && lo >= 0) {
        out[write++] = (hi << 4) | lo;
        i += 2;
        continue;
      }
    }
    out[write++] = b;
  }
  return write === out.byteLength ? out : out.subarray(0, write).slice();
}
function base64Value(code: number): number {
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 71;
  if (code >= 48 && code <= 57) return code + 4;
  if (code === 43) return 62;
  if (code === 47) return 63;
  return -1;
}
function forgivingBase64Decode(input: Uint8Array): Uint8Array | null {
  const clean: number[] = [];
  for (let i = 0; i < input.byteLength; i++) {
    const b = input[i] ?? 0;
    if (b === 9 || b === 10 || b === 12 || b === 13 || b === 32) continue;
    clean.push(b);
  }
  let len = clean.length;
  if (len % 4 === 0) {
    if (len > 0 && clean[len - 1] === 61) len--;
    if (len > 0 && clean[len - 1] === 61) len--;
  }
  if (len % 4 === 1) return null;
  const outLen = Math.floor((len * 3) / 4);
  const out = new Uint8Array(outLen);
  let write = 0;
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < len; i++) {
    const val = base64Value(clean[i] ?? 0);
    if (val < 0) return null;
    buffer = (buffer << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[write++] = (buffer >>> bits) & 255;
    }
  }
  return out;
}
function fetchDataUrl(url: URL, redirected: boolean, method: string): Response {
  const endpoint = new URL(url.href);
  endpoint.hash = "";
  const input = endpoint.href.slice(5);
  const comma = input.indexOf(",");
  if (comma < 0) throw failure(new Error("failed to fetch the data URL"));
  let mimeRaw = input
    .slice(0, comma)
    .replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "");
  const bodyRaw = input.slice(comma + 1);
  let isBase64 = false;
  const base64Match = /;[\t\n\f\r ]*base64$/i.exec(mimeRaw);
  if (base64Match !== null) {
    isBase64 = true;
    mimeRaw = mimeRaw.slice(0, base64Match.index);
  }
  if (mimeRaw.startsWith(";")) mimeRaw = "text/plain" + mimeRaw;
  const parsedMime = mimeRaw === "" ? null : parseMimeType(mimeRaw);
  const contentType =
    parsedMime !== null ? parsedMime.serialized : "text/plain;charset=US-ASCII";
  const percentDecoded = percentDecodeBytes(bodyRaw);
  const decoded = isBase64
    ? forgivingBase64Decode(percentDecoded)
    : percentDecoded;
  if (decoded === null)
    throw failure(new Error("failed to fetch the data URL"));
  return new Response(
    null,
    {},
    {
      status: 200,
      statusText: "OK",
      headers: [["content-type", contentType]],
      url: endpoint.href,
      redirected,
      type: "basic",
      bytes: method === "HEAD" ? null : streamFromBytes(decoded),
      immutable: true,
    },
  );
}
function mapTerminatedCause(error: unknown): unknown {
  if (error instanceof Error) {
    const code = Reflect.get(error, "code");
    if (
      code === "ERR_STREAM_PREMATURE_CLOSE" ||
      (code === "ECONNRESET" && error.message === "aborted")
    ) {
      const socketErr = new Error("other side closed");
      socketErr.name = "SocketError";
      return Object.assign(socketErr, { code: "UND_ERR_SOCKET" });
    }
  }
  return error;
}
interface FetchTimingTracker {
  readonly requestedUrl: string;
  readonly startTime: number;
  redirectStartTime: number;
  redirectEndTime: number;
  postRedirectStartTime: number;
  recorded: boolean;
}
function recordFetchResourceTiming(
  performance: typeof perfSingleton,
  tracker: FetchTimingTracker,
  requestStart: number,
  responseStart: number,
  encodedBodySize: number,
  decodedBodySize: number,
  status: number,
  contentType: string,
  contentEncoding: string,
  secure: boolean,
): void {
  if (tracker.recorded) return;
  tracker.recorded = true;
  const endTime = performance.now();
  performance.markResourceTiming(
    {
      startTime: tracker.startTime,
      endTime,
      redirectStartTime: tracker.redirectStartTime,
      redirectEndTime: tracker.redirectEndTime,
      postRedirectStartTime: tracker.postRedirectStartTime,
      finalServiceWorkerStartTime: 0,
      finalNetworkRequestStartTime: requestStart,
      finalNetworkResponseStartTime: responseStart,
      firstInterimResponseStartTime: 0,
      encodedBodySize,
      decodedBodySize,
      finalConnectionTimingInfo: {
        domainLookupStartTime: tracker.postRedirectStartTime,
        domainLookupEndTime: tracker.postRedirectStartTime,
        connectionStartTime: tracker.postRedirectStartTime,
        connectionEndTime: tracker.postRedirectStartTime,
        secureConnectionStartTime: secure ? tracker.postRedirectStartTime : 0,
      },
    },
    tracker.requestedUrl,
    "fetch",
    globalThis,
    "",
    {
      encodedBodySize,
      decodedBodySize,
      contentType,
      contentEncoding,
    },
    status,
    "",
  );
}
function dispatch(
  runtime: FetchRuntimeModules,
  url: URL,
  method: string,
  headers: Headers,
  body: ByteStream | null,
  signal: AbortSignal,
  redirected: boolean,
  mode: RequestMode,
  timing: FetchTimingTracker,
  willFollowRedirect: (status: number, location: string | null) => boolean,
): Promise<Response> {
  const { submit, Socket, performance, channels } = runtime;
  return new Promise((resolve, reject) => {
    const requestStart = performance.now();
    const isSecure = url.protocol === "https:";
    const outgoing: Record<string, string | string[]> = Object.create(null);
    for (const [key, value] of headers) outgoing[key] = value;
    if (headers.has("set-cookie"))
      outgoing["set-cookie"] = headers.getSetCookie();
    if (!headers.has("accept")) outgoing["accept"] = "*/*";
    if (!headers.has("accept-language")) outgoing["accept-language"] = "*";
    if (!headers.has("sec-fetch-mode")) outgoing["sec-fetch-mode"] = mode;
    if (!headers.has("user-agent")) outgoing["user-agent"] = defaultUserAgent;
    const trackRequest = hasUndiciRequestSubscribers(channels);
    const trackConnect = hasUndiciConnectSubscribers(channels);
    let undiciReq: UndiciRequestInfo | undefined = undefined;
    if (trackRequest) {
      const flatHeaders: string[] = [];
      for (const [k, v] of Object.entries(outgoing)) {
        if (Array.isArray(v)) {
          for (const item of v) flatHeaders.push(k, item);
        } else {
          flatHeaders.push(k, v);
        }
      }
      undiciReq = {
        origin: url.origin,
        method,
        path: url.pathname + url.search,
        headers: flatHeaders,
        addHeader(name: string, value: string): void {
          flatHeaders.push(name, value);
          const key = name.toLowerCase();
          const existing = outgoing[key];
          if (existing === undefined) outgoing[key] = value;
          else if (Array.isArray(existing)) existing.push(value);
          else outgoing[key] = [existing, value];
        },
      };
      if (channels.requestCreate.hasSubscribers)
        channels.requestCreate.publish({ request: undiciReq });
    }
    let connectParams:
      | {
          readonly host: string;
          readonly hostname: string;
          readonly protocol: string;
          readonly port: string;
          readonly servername: string | null;
          readonly localAddress: string | null;
        }
      | undefined = undefined;
    if (trackConnect) {
      connectParams = {
        host: url.host,
        hostname: url.hostname,
        protocol: url.protocol,
        port: url.port || (url.protocol === "https:" ? "443" : "80"),
        servername: url.protocol === "https:" ? url.hostname : null,
        localAddress: null,
      };
      if (channels.clientBeforeConnect.hasSubscribers)
        channels.clientBeforeConnect.publish({ connectParams });
    }
    let settled = false;
    let dispatchAbortSub: Record<symbol, () => void> | undefined = undefined;
    const resolveOnce = (value: Response): void => {
      if (settled) return;
      settled = true;
      dispatchAbortSub?.[Symbol.dispose]?.();
      resolve(value);
    };
    const rejectOnce = (error: unknown): void => {
      if (settled) return;
      settled = true;
      dispatchAbortSub?.[Symbol.dispose]?.();
      reject(error);
    };
    const client = submit(
      url,
      { method, headers: outgoing, signal, _diagnostics: false },
      (incoming) => {
        const fields: Entry[] = [];
        for (let i = 0; i < incoming.rawHeaders.length; i += 2)
          fields.push([
            incoming.rawHeaders[i] ?? "",
            incoming.rawHeaders[i + 1] ?? "",
          ]);
        let responseHeaders: Headers;
        try {
          responseHeaders = new Headers(fields);
        } catch (err) {
          if (!incoming.destroyed) incoming.destroy();
          if (!client.destroyed) client.destroy();
          rejectOnce(failure(err));
          return;
        }
        const status = incoming.statusCode ?? 0;
        const responseStart = performance.now();
        const isRedirectHop = willFollowRedirect(
          status,
          responseHeaders.get("location"),
        );
        const rawContentType = responseHeaders.get("content-type") ?? "";
        const rawContentEncoding =
          responseHeaders.get("content-encoding") ?? "";
        let encodedBytes = 0;
        let decodedBytes = 0;
        const emitResourceTiming = (): void => {
          if (isRedirectHop) return;
          recordFetchResourceTiming(
            performance,
            timing,
            requestStart,
            responseStart,
            encodedBytes,
            decodedBytes,
            status,
            rawContentType,
            rawContentEncoding,
            isSecure,
          );
        };
        if (undiciReq !== undefined && channels.requestHeaders.hasSubscribers) {
          const rawBufs: Buffer[] = [];
          for (let i = 0; i < incoming.rawHeaders.length; i++)
            rawBufs.push(Buffer.from(incoming.rawHeaders[i] ?? ""));
          channels.requestHeaders.publish({
            request: undiciReq,
            response: {
              statusCode: status,
              statusText: incoming.statusMessage ?? "",
              headers: rawBufs,
            },
          });
        }
        if (
          undiciReq !== undefined &&
          channels.requestTrailers.hasSubscribers
        ) {
          const reqRef = undiciReq;
          incoming.once("end", () => {
            if (!channels.requestTrailers.hasSubscribers) return;
            const trailers: Buffer[] = [];
            for (let i = 0; i < incoming.rawTrailers.length; i++)
              trailers.push(Buffer.from(incoming.rawTrailers[i] ?? ""));
            channels.requestTrailers.publish({ request: reqRef, trailers });
          });
        }
        const noBody = method === "HEAD" || [204, 205, 304].includes(status);
        const coding = noBody
          ? null
          : selectContentDecoder(responseHeaders.get("content-encoding"));
        const decoder = coding === null ? null : ensureContentDecoder()(coding);
        const source = decoder ?? incoming;
        const cleanup = (): void => {
          if (decoder !== null && !decoder.destroyed) decoder.destroy();
          if (!incoming.destroyed) incoming.destroy();
          if (!incoming.complete && !client.destroyed) client.destroy();
        };
        if (decoder !== null) {
          incoming.once("error", (error: unknown) => {
            if (!decoder.destroyed)
              decoder.destroy(
                error instanceof Error ? error : new Error(String(error)),
              );
          });
          decoder.once("error", () => {
            if (!incoming.destroyed) incoming.destroy();
          });
        }
        const iterator = source[Symbol.asyncIterator]();
        const subscription = addAbortListener(signal, cleanup);
        incoming.once("close", () => {
          subscription[Symbol.dispose]?.();
          if (
            decoder !== null &&
            !decoder.destroyed &&
            !decoder.writableEnded &&
            !incoming.complete
          ) {
            decoder.destroy(
              incoming.errored ??
                Object.assign(new Error("aborted"), { code: "ECONNRESET" }),
            );
          }
        });
        // The iterator regulates socket reads through the Node stream's backpressure.
        function reason(error: unknown): unknown {
          return signal.aborted
            ? signal.reason
            : new TypeError("terminated", {
                cause: mapTerminatedCause(error),
              });
        }
        const stream = noBody
          ? null
          : new ReadableStream<Uint8Array>(
              {
                type: undefined,
                start(controller) {
                  source.once("error", (error: unknown) =>
                    controller.error(reason(error)),
                  );
                  if (signal.aborted) {
                    cleanup();
                    controller.error(signal.reason);
                    return;
                  }
                  if (decoder !== null) {
                    incoming.on("data", (rawChunk: unknown) => {
                      if (rawChunk instanceof Uint8Array)
                        encodedBytes += rawChunk.byteLength;
                    });
                    incoming.pipe(decoder);
                  }
                  if (source.errored !== null)
                    controller.error(reason(source.errored));
                },
                async pull(controller) {
                  try {
                    while (true) {
                      if (signal.aborted) throw signal.reason;
                      const result = await iterator.next();
                      if (signal.aborted) throw signal.reason;
                      if (result.done) {
                        emitResourceTiming();
                        controller.close();
                        return;
                      }
                      if (!(result.value instanceof Uint8Array))
                        throw new TypeError("Expected HTTP response bytes");
                      const chunk = result.value;
                      if (chunk.byteLength !== 0) {
                        decodedBytes += chunk.byteLength;
                        if (decoder === null) encodedBytes += chunk.byteLength;
                        const view = new Uint8Array(
                          chunk.buffer,
                          chunk.byteOffset,
                          chunk.byteLength,
                        );
                        if (
                          undiciReq !== undefined &&
                          channels.requestBodyChunkReceived.hasSubscribers
                        )
                          channels.requestBodyChunkReceived.publish({
                            request: undiciReq,
                            chunk: view,
                          });
                        controller.enqueue(view);
                        return;
                      }
                    }
                  } catch (error) {
                    cleanup();
                    controller.error(reason(error));
                  }
                },
                cancel() {
                  cleanup();
                },
              },
              { highWaterMark: 0 },
            );
        if (noBody) {
          incoming.resume();
          emitResourceTiming();
        }
        const endpoint = new URL(url.href);
        endpoint.hash = "";
        resolveOnce(
          new Response(
            null,
            {},
            {
              status,
              statusText: incoming.statusMessage ?? "",
              headers: fields,
              url: endpoint.href,
              redirected,
              type: "basic",
              bytes: stream,
              immutable: true,
            },
          ),
        );
      },
    );
    dispatchAbortSub = addAbortListener(signal, () => {
      if (!client.destroyed) client.destroy();
      rejectOnce(signal.reason);
    });
    if (connectParams !== undefined || undiciReq !== undefined) {
      const cp = connectParams;
      const reqRef = undiciReq;
      client.once("socket", (socket: unknown) => {
        if (socket instanceof Socket) {
          if (cp !== undefined) {
            if (!socket.connecting) {
              if (channels.clientConnected.hasSubscribers)
                channels.clientConnected.publish({
                  connectParams: cp,
                  socket,
                });
            } else {
              const onConnect = (): void => {
                socket.off("error", onConnectError);
                if (channels.clientConnected.hasSubscribers)
                  channels.clientConnected.publish({
                    connectParams: cp,
                    socket,
                  });
              };
              const onConnectError = (error: unknown): void => {
                socket.off("connect", onConnect);
                if (channels.clientConnectError.hasSubscribers)
                  channels.clientConnectError.publish({
                    connectParams: cp,
                    error,
                  });
              };
              socket.once("connect", onConnect);
              socket.once("error", onConnectError);
            }
          }
          if (
            reqRef !== undefined &&
            channels.clientSendHeaders.hasSubscribers
          ) {
            let wireHeaders =
              reqRef.method + " " + reqRef.path + " HTTP/1.1\r\n";
            for (let i = 0; i < reqRef.headers.length; i += 2)
              wireHeaders +=
                (reqRef.headers[i] ?? "") +
                ": " +
                (reqRef.headers[i + 1] ?? "") +
                "\r\n";
            wireHeaders += "\r\n";
            channels.clientSendHeaders.publish({
              request: reqRef,
              headers: wireHeaders,
              socket,
            });
          }
        }
      });
    }
    client.once("error", (cause: unknown) => {
      if (undiciReq !== undefined && channels.requestError.hasSubscribers)
        channels.requestError.publish({ request: undiciReq, error: cause });
      rejectOnce(signal.aborted ? signal.reason : failure(cause));
    });
    client.once("upgrade", (_message, socket) => {
      if (socket instanceof Socket) socket.destroy();
      rejectOnce(failure(new Error("unexpected upgrade")));
    });
    if (body === null) {
      if (undiciReq !== undefined && channels.requestBodySent.hasSubscribers)
        channels.requestBodySent.publish({ request: undiciReq });
      client.end();
      return;
    }
    const reader = body.getReader();
    const subscription = addAbortListener(signal, () => {
      void reader.cancel(signal.reason).catch(() => {});
    });
    async function upload(): Promise<void> {
      try {
        while (!signal.aborted) {
          const chunk = await reader.read();
          if (chunk.done) {
            if (
              undiciReq !== undefined &&
              channels.requestBodySent.hasSubscribers
            )
              channels.requestBodySent.publish({ request: undiciReq });
            client.end();
            break;
          }
          if (!(chunk.value instanceof Uint8Array))
            throw new TypeError("Expected body bytes");
          const data = chunk.value;
          await new Promise<void>((complete, fail) =>
            client.write(data, (err?: Error | null) =>
              err ? fail(err) : complete(),
            ),
          );
          if (
            undiciReq !== undefined &&
            channels.requestBodyChunkSent.hasSubscribers
          )
            channels.requestBodyChunkSent.publish({
              request: undiciReq,
              chunk: data,
            });
        }
      } catch (error) {
        if (undiciReq !== undefined && channels.requestError.hasSubscribers)
          channels.requestError.publish({ request: undiciReq, error });
        rejectOnce(signal.aborted ? signal.reason : failure(error));
        client.destroy();
      } finally {
        subscription[Symbol.dispose]?.();
        reader.releaseLock();
      }
    }
    void upload();
  });
}

export async function fetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(input, init);
  const signal = request.signal;
  signal.throwIfAborted();
  let url = new URL(request.url);
  let method = request.method;
  let source = Request.source(request);
  let stream = Body.take(request);
  const headers = new Headers(request.headers);
  const initialEndpoint = new URL(url.href);
  initialEndpoint.hash = "";
  let timing: FetchTimingTracker | undefined = undefined;
  const willFollowRedirect = (
    status: number,
    location: string | null,
  ): boolean =>
    location !== null &&
    [301, 302, 303, 307, 308].includes(status) &&
    request.redirect !== "manual";
  for (let count = 0; ; count++) {
    signal.throwIfAborted();
    if (url.protocol === "data:") {
      if (count !== 0)
        throw failure(new Error("cannot redirect to a data URL"));
      return fetchDataUrl(url, false, method);
    }
    if (url.protocol === "blob:") {
      if (count !== 0 || method !== "GET")
        throw failure(new Error("cannot fetch blob URL"));
      const cleanHref = url.href.split("#")[0] ?? url.href;
      const blob = resolveBlobURL(cleanHref);
      if (blob === undefined) throw failure(new Error("blob URL not found"));
      const validMime =
        /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+\/[!#$%&'*+\-.^_`|~0-9A-Za-z]+/.test(
          blob.type,
        );
      const blobHeaders: Entry[] = [
        ["content-length", String(blob.size)],
        ["content-type", validMime ? blob.type : ""],
      ];
      return new Response(
        null,
        {},
        {
          status: 200,
          statusText: "OK",
          headers: blobHeaders,
          url: url.href,
          redirected: false,
          type: "basic",
          bytes: blob.stream(),
          immutable: true,
        },
      );
    }
    if (request.mode === "same-origin") {
      const loc: unknown = Reflect.get(globalThis, "location");
      const baseOrigin: unknown =
        loc !== null && typeof loc === "object"
          ? Reflect.get(loc, "origin")
          : undefined;
      if (
        typeof baseOrigin === "string" &&
        baseOrigin.length > 0 &&
        baseOrigin !== "null" &&
        url.origin !== baseOrigin
      ) {
        throw failure(new Error("Cross-origin request in same-origin mode"));
      }
    }
    if (url.protocol !== "http:" && url.protocol !== "https:")
      throw failure(new Error("unknown scheme"));
    const runtime = ensureFetchModules(url.protocol === "https:");
    if (timing === undefined) {
      const timingStart = runtime.performance.now();
      timing = {
        requestedUrl: initialEndpoint.href,
        startTime: timingStart,
        redirectStartTime: 0,
        redirectEndTime: 0,
        postRedirectStartTime: timingStart,
        recorded: false,
      };
    }
    if (source?.length != null && !headers.has("content-length"))
      headers.set("content-length", String(source.length));
    const response = await dispatch(
      runtime,
      url,
      method,
      headers,
      stream,
      signal,
      count !== 0,
      request.mode,
      timing,
      willFollowRedirect,
    );
    const location = response.headers.get("location");
    if (
      location === null ||
      ![301, 302, 303, 307, 308].includes(response.status) ||
      request.redirect === "manual"
    )
      return response;
    if (timing.redirectStartTime === 0)
      timing.redirectStartTime = timing.startTime;
    timing.redirectEndTime = runtime.performance.now();
    timing.postRedirectStartTime = timing.redirectEndTime;
    void response.body?.cancel().catch(() => {});
    if (request.redirect === "error")
      throw failure(new Error("unexpected redirect"));
    if (count === 20) throw failure(new Error("redirect count exceeded"));
    let next: URL;
    try {
      next = new URL(location, url);
    } catch (error) {
      throw failure(error);
    }
    if (next.username !== "" || next.password !== "")
      throw failure(new Error("URL contains credentials"));
    if (next.origin !== url.origin) {
      for (const key of [
        "authorization",
        "proxy-authorization",
        "cookie",
        "host",
      ])
        headers.delete(key);
    }
    if (
      ((response.status === 301 || response.status === 302) &&
        method === "POST") ||
      (response.status === 303 && method !== "GET" && method !== "HEAD")
    ) {
      method = "GET";
      source = null;
      for (const key of [
        "content-type",
        "content-length",
        "content-encoding",
        "content-language",
        "content-location",
        "transfer-encoding",
      ])
        headers.delete(key);
    }
    if (source !== null && !source.replayable)
      throw failure(new Error("Request body cannot be redirected"));
    stream = source?.stream() ?? null;
    url = next;
  }
}
