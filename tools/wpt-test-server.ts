import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export interface WptServerInfo {
  readonly host: string;
  readonly altHost: string;
  readonly httpPort: number;
  readonly wsPort: number;
  readonly baseUrl: string;
  readonly wsUrl: string;
  close(): Promise<void>;
}

/** Expand WPT `*.sub.js` / `?pipe=sub` template placeholders against our local test server. */
export function expandWptSubTemplate(
  source: string,
  info: Pick<WptServerInfo, "host" | "altHost" | "httpPort" | "wsPort">,
  headers?: Readonly<Record<string, string | string[] | undefined>>,
): string {
  const lowerHeaders = new Map<string, string>();
  if (headers !== undefined) {
    for (const [k, v] of Object.entries(headers)) {
      if (v === undefined) continue;
      lowerHeaders.set(k.toLowerCase(), Array.isArray(v) ? v.join(", ") : v);
    }
  }
  return source.replace(/\{\{([^}]+)\}\}/g, (match, exprRaw: string) => {
    const expr = exprRaw.trim();
    if (expr === "host") return info.host;
    if (
      expr === "domains[www2]" ||
      expr === "hosts[alt][]" ||
      expr === "hosts[alt][www]" ||
      expr === "hosts[alt][www2]"
    ) {
      return info.altHost;
    }
    if (
      expr === "ports[http][0]" ||
      expr === "ports[http][1]" ||
      expr === "ports[https][0]" ||
      expr === "ports[https][1]" ||
      expr === "ports[https-public][0]"
    ) {
      return String(info.httpPort);
    }
    if (
      expr === "ports[ws][0]" ||
      expr === "ports[wss][0]" ||
      expr === "ports[h2][0]" ||
      expr === "ports[websocket-h3-https][0]"
    ) {
      return String(info.wsPort);
    }
    const headerMatch = /^headers\[([^\]]+)\]$/.exec(expr);
    if (headerMatch !== null) {
      const name = headerMatch[1]!.trim().toLowerCase();
      return lowerHeaders.get(name) ?? "";
    }
    return match;
  });
}

function decodePercentBytes(raw: string): Buffer {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    if (ch === 0x2b /* '+' */) {
      bytes.push(0x20);
    } else if (ch === 0x25 /* '%' */ && i + 2 < raw.length) {
      const hex = raw.slice(i + 1, i + 3);
      const parsed = Number.parseInt(hex, 16);
      if (!Number.isNaN(parsed) && /^[0-9a-fA-F]{2}$/.test(hex)) {
        bytes.push(parsed);
        i += 2;
        continue;
      }
      bytes.push(ch);
    } else if (ch < 0x80) {
      bytes.push(ch);
    } else {
      const encoded = Buffer.from(raw[i]!, "utf8");
      for (const b of encoded) bytes.push(b);
    }
  }
  return Buffer.from(bytes);
}

class RawQuery {
  readonly #map = new Map<string, Buffer[]>();
  constructor(rawQueryString: string) {
    if (rawQueryString.length === 0) return;
    for (const part of rawQueryString.split("&")) {
      if (part.length === 0) continue;
      const eq = part.indexOf("=");
      const rawKey = eq >= 0 ? part.slice(0, eq) : part;
      const rawVal = eq >= 0 ? part.slice(eq + 1) : "";
      const key = decodePercentBytes(rawKey).toString("utf8");
      const val = decodePercentBytes(rawVal);
      let list = this.#map.get(key);
      if (list === undefined) {
        list = [];
        this.#map.set(key, list);
      }
      list.push(val);
    }
  }
  has(key: string): boolean {
    return this.#map.has(key);
  }
  firstBytes(key: string, fallback?: Buffer): Buffer | undefined {
    const list = this.#map.get(key);
    if (list === undefined || list.length === 0) return fallback;
    return list[0];
  }
  firstString(key: string, fallback?: string): string | undefined {
    const buf = this.firstBytes(key);
    if (buf === undefined) return fallback;
    return buf.toString("utf8");
  }
  allStrings(key: string): string[] {
    return (this.#map.get(key) ?? []).map((b) => b.toString("utf8"));
  }
}

function parseCookies(header: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    out.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
  }
  return out;
}

function contentTypeForExt(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".event_stream":
      return "text/event-stream";
    case ".js":
    case ".mjs":
      return "application/javascript; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".html":
    case ".htm":
      return "text/html; charset=utf-8";
    case ".txt":
      return "text/plain; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

function computeAcceptKey(key: string): string {
  return createHash("sha1")
    .update(key + WS_GUID)
    .digest("base64");
}

function encodeWsFrame(opcode: number, payload: Buffer, fin = true): Buffer {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len < 65536) headerLen = 4;
  else if (len >= 65536) headerLen = 10;

  const frame = Buffer.allocUnsafe(headerLen + len);
  frame[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  if (len < 126) {
    frame[1] = len;
  } else if (len < 65536) {
    frame[1] = 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }
  payload.copy(frame, headerLen);
  return frame;
}

function encodeClosePayload(code?: number, reason?: string): Buffer {
  if (code === undefined || code === 1005) return Buffer.alloc(0);
  const reasonBuf = reason ? Buffer.from(reason, "utf8") : Buffer.alloc(0);
  const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  reasonBuf.copy(payload, 2);
  return payload;
}

interface WsIncomingMessage {
  readonly isBinary: boolean;
  readonly data: Buffer;
}

class WptWsConnection {
  readonly socket: Socket;
  #buffer: Buffer = Buffer.alloc(0);
  #fragOpcode: number | null = null;
  #fragChunks: Buffer[] = [];
  #closed = false;
  #onMessage?: (msg: WsIncomingMessage) => void;
  #onClose?: (code: number | undefined, reason: string) => void;
  #pendingMessages: WsIncomingMessage[] = [];
  #pendingClose: { code: number | undefined; reason: string } | null = null;

  constructor(socket: Socket, initialHead: Buffer) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => this.#onData(chunk));
    socket.on("error", () => {
      this.#closed = true;
    });
    socket.on("close", () => {
      this.#closed = true;
    });
    if (initialHead.length > 0) {
      this.#onData(initialHead);
    }
  }

  onMessage(cb: (msg: WsIncomingMessage) => void): void {
    this.#onMessage = cb;
    while (this.#pendingMessages.length > 0) {
      cb(this.#pendingMessages.shift()!);
    }
  }

  onClose(cb: (code: number | undefined, reason: string) => void): void {
    this.#onClose = cb;
    if (this.#pendingClose !== null) {
      const pending = this.#pendingClose;
      this.#pendingClose = null;
      cb(pending.code, pending.reason);
    }
  }

  sendText(text: string): void {
    if (this.#closed || this.socket.destroyed) return;
    this.socket.write(encodeWsFrame(0x1, Buffer.from(text, "utf8")));
  }

  sendBinary(buf: Buffer): void {
    if (this.#closed || this.socket.destroyed) return;
    this.socket.write(encodeWsFrame(0x2, buf));
  }

  sendPing(buf: Buffer = Buffer.alloc(0)): void {
    if (this.#closed || this.socket.destroyed) return;
    this.socket.write(encodeWsFrame(0x9, buf));
  }

  sendPong(buf: Buffer = Buffer.alloc(0)): void {
    if (this.#closed || this.socket.destroyed) return;
    this.socket.write(encodeWsFrame(0xa, buf));
  }

  sendClose(code?: number, reason?: string): void {
    if (this.#closed || this.socket.destroyed) return;
    this.#closed = true;
    this.socket.write(encodeWsFrame(0x8, encodeClosePayload(code, reason)));
    this.socket.end();
  }

  destroy(): void {
    this.#closed = true;
    this.socket.destroy();
  }

  #emitMessage(msg: WsIncomingMessage): void {
    if (this.#onMessage !== undefined) this.#onMessage(msg);
    else this.#pendingMessages.push(msg);
  }

  #emitClose(code: number | undefined, reason: string): void {
    if (this.#onClose !== undefined) this.#onClose(code, reason);
    else this.#pendingClose = { code, reason };
  }

  #onData(chunk: Buffer): void {
    this.#buffer =
      this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
    while (this.#buffer.length >= 2) {
      const b0 = this.#buffer[0]!;
      const b1 = this.#buffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;
      if (payloadLen === 126) {
        if (this.#buffer.length < 4) return;
        payloadLen = this.#buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.#buffer.length < 10) return;
        const bigLen = this.#buffer.readBigUInt64BE(2);
        payloadLen = Number(bigLen);
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (this.#buffer.length < offset + maskLen + payloadLen) return;

      let maskKey: Buffer | undefined;
      if (masked) {
        maskKey = this.#buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      const payload = Buffer.allocUnsafe(payloadLen);
      this.#buffer.copy(payload, 0, offset, offset + payloadLen);
      this.#buffer = this.#buffer.subarray(offset + payloadLen);

      if (maskKey !== undefined) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] = payload[i]! ^ maskKey[i & 3]!;
        }
      }

      if (opcode === 0x8) {
        let code: number | undefined;
        let reason = "";
        if (payload.length >= 2) {
          code = payload.readUInt16BE(0);
          reason = payload.subarray(2).toString("utf8");
        }
        this.#emitClose(code, reason);
        return;
      }
      if (opcode === 0x9) {
        this.sendPong(payload);
        continue;
      }
      if (opcode === 0xa) {
        continue;
      }
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          this.#emitMessage({ isBinary: opcode === 0x2, data: payload });
        } else {
          this.#fragOpcode = opcode;
          this.#fragChunks = [payload];
        }
      } else if (opcode === 0x0 && this.#fragOpcode !== null) {
        this.#fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.#fragChunks);
          const isBinary = this.#fragOpcode === 0x2;
          this.#fragOpcode = null;
          this.#fragChunks = [];
          this.#emitMessage({ isBinary, data: full });
        }
      }
    }
  }
}

function writeHandshake(
  socket: Socket,
  acceptKey: string,
  protocol?: string,
  extraBytes?: Buffer,
): void {
  const lines = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${acceptKey}`,
  ];
  if (protocol !== undefined && protocol.length > 0) {
    lines.push(`Sec-WebSocket-Protocol: ${protocol}`);
  }
  lines.push("", "");
  const headerBuf = Buffer.from(lines.join("\r\n"), "latin1");
  if (extraBytes !== undefined && extraBytes.length > 0) {
    socket.write(Buffer.concat([headerBuf, extraBytes]));
  } else {
    socket.write(headerBuf);
  }
}

function parseRequestedProtocols(req: IncomingMessage): string[] {
  const raw = req.headers["sec-websocket-protocol"];
  if (raw === undefined) return [];
  const joined = Array.isArray(raw) ? raw.join(",") : raw;
  return joined
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/** Start a local HTTP + SSE + RFC 6455 WebSocket server implementing WPT test handlers. */
export async function startWptTestServer(options: {
  readonly wptRoot: string;
}): Promise<WptServerInfo> {
  const wptRoot = resolve(options.wptRoot);
  const activeSockets = new Set<Socket>();
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  const activeIntervals = new Set<ReturnType<typeof setInterval>>();
  const reconnectState = new Map<string, string>();
  const statusReconnectState = new Map<string, boolean>();
  const stashStore = new Map<string, string>();

  const trackTimeout = (fn: () => void, ms: number): void => {
    const t = setTimeout(() => {
      activeTimers.delete(t);
      fn();
    }, ms);
    t.unref();
    activeTimers.add(t);
  };

  let info!: WptServerInfo;

  const handleMessagePy = (
    query: RawQuery,
    res: ServerResponse,
    extraHeaders?: Record<string, string>,
  ): void => {
    const mime = query.firstString("mime", "text/event-stream")!;
    const message = query.firstBytes("message", Buffer.from("data: data"))!;
    const newline =
      query.firstString("newline") === "none"
        ? Buffer.alloc(0)
        : Buffer.from("\n\n");
    const sleep = Number.parseInt(query.firstString("sleep", "0")!, 10) || 0;
    const body = Buffer.concat([message, newline, Buffer.from("\n")]);
    const send = (): void => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(200, {
        ...extraHeaders,
        "Content-Type": mime,
        "Content-Length": String(body.length),
        Connection: "close",
      });
      res.end(body);
    };
    if (sleep > 0) trackTimeout(send, sleep);
    else send();
  };

  const handleStatusReconnectPy = (
    req: IncomingMessage,
    query: RawQuery,
    res: ServerResponse,
    extraHeaders?: Record<string, string>,
  ): void => {
    const status =
      Number.parseInt(query.firstString("status", "204")!, 10) || 204;
    const id = query.firstString("id", "default")!;
    const okFirst = query.has("ok_first");
    const cookies = parseCookies(req.headers.cookie);
    const cookieName = `request${id}`;
    const seen =
      cookies.has(cookieName) || statusReconnectState.get(id) === true;

    if (!seen) {
      statusReconnectState.set(id, true);
      const headers: Record<string, string> = {
        ...extraHeaders,
        "Set-Cookie": `${cookieName}=1; Path=/`,
        "Content-Type": "text/event-stream",
      };
      if (okFirst) {
        res.writeHead(200, headers);
        res.end("retry: 2\ndata: ok\n\n");
      } else {
        res.writeHead(status, headers);
        res.end(status === 204 || status === 205 ? "" : "retry: 2\n");
      }
    } else {
      statusReconnectState.delete(id);
      res.writeHead(200, {
        ...extraHeaders,
        "Set-Cookie": `${cookieName}=; Max-Age=0; Path=/`,
        "Content-Type": "text/event-stream",
      });
      res.end("data: data\n\n");
    }
  };

  const handleRedirectPy = (
    req: IncomingMessage,
    query: RawQuery,
    res: ServerResponse,
    extraHeaders?: Record<string, string>,
  ): void => {
    const status =
      Number.parseInt(query.firstString("status", "302")!, 10) || 302;
    const location = query.firstString("location", "/")!;
    const headers: Record<string, string> = {
      ...extraHeaders,
      Location: location,
    };
    if (query.has("enable-cors") && req.headers.origin) {
      headers["Content-Type"] = "text/plain";
      headers["Access-Control-Allow-Origin"] = req.headers.origin;
      headers["Access-Control-Allow-Credentials"] = "true";
    }
    res.writeHead(status, headers);
    res.end();
  };

  const server: Server = createServer(
    (req: IncomingMessage, res: ServerResponse) => {
      const rawUrl = req.url ?? "/";
      const qIdx = rawUrl.indexOf("?");
      const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
      const rawQuery = qIdx >= 0 ? rawUrl.slice(qIdx + 1) : "";
      const query = new RawQuery(rawQuery);

      if (pathname === "/common/redirect.py") {
        handleRedirectPy(req, query, res);
        return;
      }

      if (pathname === "/fetch/api/resources/echo-content.py") {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const body = Buffer.concat(chunks);
          const ct = req.headers["content-type"] ?? "text/plain; charset=utf-8";
          res.writeHead(200, {
            "Content-Type": ct,
            "Content-Length": String(body.length),
          });
          res.end(body);
        });
        return;
      }

      if (pathname === "/xhr/resources/content-in-chunks.py") {
        const mime = query.firstString("type", "text/plain")!;
        const chunks = query.allStrings("chunk");
        res.writeHead(200, { "Content-Type": mime });
        let idx = 0;
        const sendNext = (): void => {
          if (res.writableEnded || res.destroyed) return;
          if (idx >= chunks.length) {
            res.end();
            return;
          }
          const hex = chunks[idx++]!;
          res.write(Buffer.from(hex, "hex"));
          trackTimeout(sendNext, 10);
        };
        sendNext();
        return;
      }

      if (pathname === "/eventsource/resources/message.py") {
        handleMessagePy(query, res);
        return;
      }

      if (pathname === "/eventsource/resources/message2.py") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        const payload =
          "data:msg\ndata: msg\n\n:\nfalsefield:msg\n\nfalsefield:msg\nData:data\n\ndata\n\ndata:end\n\n";
        res.write(payload);
        const timer = setInterval(() => {
          if (res.writableEnded || res.destroyed) {
            clearInterval(timer);
            activeIntervals.delete(timer);
            return;
          }
          res.write(payload);
        }, 2000);
        timer.unref();
        activeIntervals.add(timer);
        req.on("close", () => {
          clearInterval(timer);
          activeIntervals.delete(timer);
        });
        return;
      }

      if (pathname === "/eventsource/resources/last-event-id.py") {
        const lastEventId = req.headers["last-event-id"];
        const lastStr = Array.isArray(lastEventId)
          ? lastEventId.join(", ")
          : (lastEventId ?? "");
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        if (lastStr.length > 0) {
          res.end(
            Buffer.concat([
              Buffer.from("data: "),
              Buffer.from(lastStr, "latin1"),
              Buffer.from("\n\n"),
            ]),
          );
        } else {
          const idVal = query.firstBytes(
            "idvalue",
            Buffer.from("\u2026", "utf8"),
          )!;
          res.end(
            Buffer.concat([
              Buffer.from("id: "),
              idVal,
              Buffer.from("\nretry: 200\ndata: hello\n\n"),
            ]),
          );
        }
        return;
      }

      if (pathname === "/eventsource/resources/last-event-id2.py") {
        const type = query.firstString("type", "1")!;
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        if (type === "1") {
          res.end("id: 1\ndata: 1\n\ndata: 2\n\nid: 2\ndata:3\n\ndata:4\n\n");
        } else if (type === "2") {
          res.end("id: 1\ndata: 1\n\nid:\ndata:2\n\ndata:3\n\n");
        } else {
          res.end("id: 1\ndata: 1\n\nid\ndata:2\n\ndata:3\n\n");
        }
        return;
      }

      if (pathname === "/eventsource/resources/status-error.py") {
        const status =
          Number.parseInt(query.firstString("status", "404")!, 10) || 404;
        res.writeHead(status, { "Content-Type": "text/event-stream" });
        res.end(status === 204 || status === 205 ? "" : "data: data\n\n");
        return;
      }

      if (pathname === "/eventsource/resources/status-reconnect.py") {
        handleStatusReconnectPy(req, query, res);
        return;
      }

      if (pathname === "/eventsource/resources/reconnect-fail.py") {
        const id = query.firstString("id", "default")!;
        const cookieName = `recon_fail_${id}`;
        const cookies = parseCookies(req.headers.cookie);
        const state = cookies.get(cookieName) ?? reconnectState.get(id);
        if (state === undefined) {
          reconnectState.set(id, "opened");
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Set-Cookie": `${cookieName}=opened; Path=/`,
          });
          res.end("retry: 2\ndata: opened\n\n");
        } else if (state === "opened") {
          reconnectState.set(id, "reconnected");
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Set-Cookie": `${cookieName}=reconnected; Path=/`,
          });
          res.end("data: reconnected\n\n");
        } else {
          reconnectState.delete(id);
          res.writeHead(204, {
            "Set-Cookie": `${cookieName}=; Max-Age=0; Path=/`,
          });
          res.end();
        }
        return;
      }

      if (pathname === "/eventsource/resources/cors.py") {
        const origin = query.firstString(
          "origin",
          typeof req.headers.origin === "string" ? req.headers.origin : "*",
        )!;
        const credentials = query.firstString("credentials", "true")!;
        const corsHeaders: Record<string, string> = {};
        if (origin !== "none")
          corsHeaders["Access-Control-Allow-Origin"] = origin;
        if (credentials !== "none") {
          corsHeaders["Access-Control-Allow-Credentials"] = credentials;
        }
        const run = query.firstString("run");
        if (run === "message") {
          handleMessagePy(query, res, corsHeaders);
          return;
        }
        if (run === "status-reconnect") {
          handleStatusReconnectPy(req, query, res, corsHeaders);
          return;
        }
        if (run === "redirect") {
          handleRedirectPy(req, query, res, corsHeaders);
          return;
        }
        if (run === "cache-control") {
          const tplPath = resolve(
            wptRoot,
            "eventsource/resources/cache-control.event_stream",
          );
          const raw = existsSync(tplPath)
            ? readFileSync(tplPath, "utf8")
            : "data: {{headers[cache-control]}}\n\n";
          res.writeHead(200, {
            ...corsHeaders,
            "Content-Type": "text/event-stream",
          });
          res.end(expandWptSubTemplate(raw, info, req.headers));
          return;
        }
        res.writeHead(200, corsHeaders);
        res.end();
        return;
      }

      // Static WPT file serving with optional `?pipe=sub` template substitution.
      const rel = pathname.replace(/^\/+/, "");
      const candidate = resolve(wptRoot, rel);
      if (
        (candidate === wptRoot || candidate.startsWith(wptRoot + sep)) &&
        existsSync(candidate) &&
        statSync(candidate).isFile()
      ) {
        const pipe = query.firstString("pipe") ?? "";
        const mime = contentTypeForExt(candidate);
        if (pipe.split("|").some((p) => p.trim() === "sub")) {
          const text = readFileSync(candidate, "utf8");
          const substituted = expandWptSubTemplate(text, info, req.headers);
          res.writeHead(200, { "Content-Type": mime });
          res.end(substituted);
        } else {
          res.writeHead(200, { "Content-Type": mime });
          res.end(readFileSync(candidate));
        }
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
    },
  );

  server.keepAliveTimeout = 60_000;
  server.headersTimeout = 65_000;

  server.on("connection", (socket: Socket) => {
    activeSockets.add(socket);
    socket.on("close", () => activeSockets.delete(socket));
  });

  server.on("upgrade", (req: IncomingMessage, socket: Socket, head: Buffer) => {
    activeSockets.add(socket);
    socket.on("close", () => activeSockets.delete(socket));

    const rawUrl = req.url ?? "/";
    const qIdx = rawUrl.indexOf("?");
    const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
    const rawQuery = qIdx >= 0 ? rawUrl.slice(qIdx + 1) : "";
    const query = new RawQuery(rawQuery);
    const keyHeader = req.headers["sec-websocket-key"];
    const wsKey = Array.isArray(keyHeader) ? keyHeader[0] : keyHeader;

    if (!wsKey) {
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }

    const acceptKey = computeAcceptKey(wsKey);
    const requestedProtocols = parseRequestedProtocols(req);

    // Special handshake-failure handlers
    if (pathname === "/invalid") {
      socket.write("FOO BAR BAZ\r\n\r\n");
      socket.end();
      return;
    }

    if (pathname === "/wrong_accept_key") {
      writeHandshake(socket, "thisisawrongacceptkey");
      socket.end();
      return;
    }

    if (pathname === "/basic_auth") {
      const auth = req.headers.authorization;
      const expected = `Basic ${Buffer.from("foo:bar").toString("base64")}`;
      if (auth !== expected) {
        socket.end(
          'HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm="WPT"\r\n\r\n',
        );
        return;
      }
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/simple_handshake") {
      const closeFrame = encodeWsFrame(0x8, encodeClosePayload(1001, "PASS"));
      writeHandshake(socket, acceptKey, undefined, closeFrame);
      const ws = new WptWsConnection(socket, head);
      ws.onClose(() => socket.end());
      return;
    }

    if (pathname === "/handshake_sleep_2") {
      trackTimeout(() => {
        if (socket.destroyed) return;
        writeHandshake(socket, acceptKey);
        const ws = new WptWsConnection(socket, head);
        ws.onClose((code, reason) => ws.sendClose(code, reason));
      }, 2000);
      return;
    }

    if (pathname === "/sleep_10_v13") {
      trackTimeout(() => {
        if (socket.destroyed) return;
        writeHandshake(socket, acceptKey);
        const ws = new WptWsConnection(socket, head);
        ws.onMessage((msg) => {
          if (!msg.isBinary && msg.data.toString("utf8") === "Goodbye") {
            ws.sendClose(1000);
            return;
          }
          ws.sendText(msg.data.toString("utf8"));
        });
        ws.onClose((code, reason) => ws.sendClose(code, reason));
      }, 10000);
      return;
    }

    // Standard WebSocket upgrade handlers
    if (pathname === "/echo") {
      const selectedProtocol = requestedProtocols.includes("echo")
        ? "echo"
        : undefined;
      writeHandshake(socket, acceptKey, selectedProtocol);
      const ws = new WptWsConnection(socket, head);
      ws.onMessage((msg) => {
        if (msg.isBinary) {
          ws.sendBinary(msg.data);
        } else {
          const text = msg.data.toString("utf8");
          ws.sendText(text);
          if (text === "Goodbye") {
            ws.sendClose(1000);
          }
        }
      });
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/echo_exit" || pathname === "/echo_close_data") {
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      ws.onMessage((msg) => {
        if (!msg.isBinary && msg.data.toString("utf8") === "Goodbye") {
          ws.sendClose(1000);
        }
      });
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/echo_raw") {
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      ws.onMessage((msg) => {
        if (msg.data.equals(Buffer.from("exit"))) {
          ws.sendClose(1000);
          return;
        }
        socket.write(msg.data);
      });
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/empty-message") {
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      ws.onMessage((msg) => {
        const text = msg.data.toString("utf8");
        ws.sendText(text === "" ? "pass" : "fail");
      });
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/echo-query" || pathname === "/echo-query_v13") {
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      ws.sendText(rawQuery);
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/handshake_no_extensions") {
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/handshake_no_protocol") {
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/handshake_protocol") {
      writeHandshake(socket, acceptKey, "foobar");
      const ws = new WptWsConnection(socket, head);
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/protocol") {
      const rawProto = req.headers["sec-websocket-protocol"];
      const proto = Array.isArray(rawProto) ? rawProto.join(", ") : rawProto;
      writeHandshake(socket, acceptKey, proto);
      const ws = new WptWsConnection(socket, head);
      ws.sendText(proto ?? "");
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/protocol_array") {
      const firstProto = requestedProtocols[0];
      writeHandshake(socket, acceptKey, firstProto);
      const ws = new WptWsConnection(socket, head);
      ws.sendText(firstProto ?? "");
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/origin") {
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      ws.sendText(
        typeof req.headers.origin === "string" ? req.headers.origin : "",
      );
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/referrer") {
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      const ref = req.headers.referer;
      ws.sendText(typeof ref === "string" ? ref : "MISSING AS PER FETCH");
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/delayed-passive-close") {
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      ws.onClose((code, reason) => {
        trackTimeout(() => {
          ws.sendClose(code, reason);
        }, 1000);
      });
      return;
    }

    if (pathname === "/passive-close-abort") {
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      ws.onClose(() => {
        ws.destroy();
      });
      return;
    }

    if (pathname === "/remote-close") {
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      if (query.has("abrupt")) {
        ws.sendPing();
        ws.destroy();
      } else {
        const codeStr = query.firstString("code");
        const code =
          codeStr !== undefined ? Number.parseInt(codeStr, 10) : undefined;
        const reason = query.firstString("reason");
        ws.sendClose(code, reason);
      }
      return;
    }

    if (pathname === "/receive-many-with-backpressure") {
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      const queue: WsIncomingMessage[] = [];
      let draining = false;
      const drain = (): void => {
        if (queue.length === 0) {
          draining = false;
          return;
        }
        draining = true;
        const msg = queue.shift()!;
        trackTimeout(() => {
          ws.sendText(String(msg.data.length));
          drain();
        }, 100);
      };
      ws.onMessage((msg) => {
        queue.push(msg);
        if (!draining) drain();
      });
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    if (pathname === "/stash_responder") {
      writeHandshake(socket, acceptKey);
      const ws = new WptWsConnection(socket, head);
      ws.onMessage((msg) => {
        if (msg.data.toString("utf8") !== "echo") return;
        const pathKey = query.firstString("path", pathname)!;
        const key = query.firstString("key", "")!;
        const action = query.firstString("action", "")!;
        const fullKey = `${pathKey}:${key}`;
        let responseData = "{}";
        if (action === "put") {
          stashStore.set(fullKey, query.firstString("value", "")!);
          responseData = JSON.stringify({ status: "success", result: key });
        } else if (action === "purge") {
          const val = stashStore.get(fullKey) ?? null;
          stashStore.delete(fullKey);
          responseData = JSON.stringify({ status: "success", result: val });
        } else if (action === "take") {
          const val = stashStore.get(fullKey) ?? null;
          stashStore.delete(fullKey);
          responseData = JSON.stringify({
            status: val === null ? "allowed" : "blocked",
            result: val,
          });
        }
        ws.sendText(responseData);
      });
      ws.onClose((code, reason) => ws.sendClose(code, reason));
      return;
    }

    socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, () => {
      server.removeListener("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address() as AddressInfo;
  const port = addr.port;
  info = {
    host: "localhost",
    altHost: "127.0.0.1",
    httpPort: port,
    wsPort: port,
    baseUrl: `http://localhost:${port}`,
    wsUrl: `ws://localhost:${port}`,
    async close(): Promise<void> {
      for (const t of activeTimers) clearTimeout(t);
      activeTimers.clear();
      for (const i of activeIntervals) clearInterval(i);
      activeIntervals.clear();
      for (const s of activeSockets) s.destroy();
      activeSockets.clear();
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
    },
  };
  return info;
}

/** Spawn `tools/wpt-test-server.ts` in a dedicated Node child process so the
 * server stays responsive while the parent harness blocks on `spawnSync("lldb")`. */
export async function spawnWptTestServerProcess(options: {
  readonly wptRoot: string;
}): Promise<WptServerInfo> {
  const scriptPath = fileURLToPath(import.meta.url);
  const child = spawn(
    process.execPath,
    [scriptPath, "--serve", resolve(options.wptRoot)],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  const ready = await new Promise<{
    host: string;
    altHost: string;
    httpPort: number;
    wsPort: number;
    baseUrl: string;
    wsUrl: string;
  }>((resolveReady, rejectReady) => {
    let stdoutBuf = "";
    let stderrBuf = "";
    let settled = false;
    const onData = (chunk: Buffer): void => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split(/\r?\n/);
      for (const line of lines) {
        if (line.startsWith("WPT_SERVER_READY:")) {
          settled = true;
          cleanup();
          resolveReady(JSON.parse(line.slice("WPT_SERVER_READY:".length)));
          return;
        }
      }
    };
    const onErrData = (chunk: Buffer): void => {
      stderrBuf += chunk.toString("utf8");
    };
    const onExit = (
      code: number | null,
      signal: NodeJS.Signals | null,
    ): void => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectReady(
        new Error(
          `WPT test server exited early (code=${code}, signal=${signal}): ${stderrBuf.trim()}`,
        ),
      );
    };
    const onError = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectReady(err);
    };
    const cleanup = (): void => {
      child.stdout?.off("data", onData);
      child.stderr?.off("data", onErrData);
      child.off("exit", onExit);
      child.off("error", onError);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onErrData);
    child.once("exit", onExit);
    child.once("error", onError);
  });

  return {
    ...ready,
    async close(): Promise<void> {
      if (child.exitCode !== null || child.killed) return;
      await new Promise<void>((resolveClose) => {
        const forceTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {}
          resolveClose();
        }, 3000);
        forceTimer.unref();
        child.once("exit", () => {
          clearTimeout(forceTimer);
          resolveClose();
        });
        child.kill("SIGTERM");
      });
    },
  };
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const serveIdx = process.argv.indexOf("--serve");
  const wptRoot =
    serveIdx >= 0 && process.argv[serveIdx + 1]
      ? resolve(process.argv[serveIdx + 1]!)
      : resolve(".tint-bootstrap/wpt");
  void startWptTestServer({ wptRoot }).then((srv) => {
    const shutdown = (): void => {
      void srv.close().finally(() => process.exit(0));
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
    console.log(
      "WPT_SERVER_READY:" +
        JSON.stringify({
          host: srv.host,
          altHost: srv.altHost,
          httpPort: srv.httpPort,
          wsPort: srv.wsPort,
          baseUrl: srv.baseUrl,
          wsUrl: srv.wsUrl,
        }),
    );
  });
}
