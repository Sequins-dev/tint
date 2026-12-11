import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import {
  parseFixtureModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";

const runtime = "packages/native-runtime/src/node/";

const parityFixtureSource = `
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { Buffer } from "node:buffer";
import { ReadableStream, WritableStream, TransformStream } from "node:stream/web";

function buildServerFrame(opcode: number, payload: Uint8Array, fin = true): Buffer {
  const len = payload.length;
  const headerLen = len > 65535 ? 10 : len > 125 ? 4 : 2;
  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = (fin ? 0x80 : 0x00) | opcode;
  if (len <= 125) {
    out[1] = len;
  } else if (len <= 65535) {
    out[1] = 126;
    out[2] = (len >>> 8) & 0xff;
    out[3] = len & 0xff;
  } else {
    out[1] = 127;
    out[2] = 0; out[3] = 0; out[4] = 0; out[5] = 0;
    out[6] = (len >>> 24) & 0xff;
    out[7] = (len >>> 16) & 0xff;
    out[8] = (len >>> 8) & 0xff;
    out[9] = len & 0xff;
  }
  out.set(payload, headerLen);
  return out;
}

function unmaskClientFrame(buf: Uint8Array): { opcode: number; payload: Uint8Array; totalLen: number } | null {
  if (buf.length < 6) return null;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  if (!masked) return null;
  let len = buf[1] & 0x7f;
  let off = 2;
  if (len === 126) {
    if (buf.length < 8) return null;
    len = (buf[2] << 8) | buf[3];
    off = 4;
  } else if (len === 127) {
    if (buf.length < 14) return null;
    len = (((buf[6] << 24) >>> 0) + ((buf[7] << 16) | (buf[8] << 8) | buf[9]));
    off = 10;
  }
  if (buf.length < off + 4 + len) return null;
  const mask = buf.subarray(off, off + 4);
  const payload = new Uint8Array(len);
  for (let i = 0; i < len; i++) payload[i] = buf[off + 4 + i] ^ mask[i & 3];
  return { opcode, payload, totalLen: off + 4 + len };
}

export async function run(isNodeOracle = false): Promise<number> {
  // === 1. Web classes Symbol.toStringTag & WebIDL conversions ===
  {
    const expectedTags: [string, unknown][] = [
      ["Headers", new Headers()],
      ["Request", new Request("http://127.0.0.1/")],
      ["Response", new Response("x")],
      ["Blob", new Blob([])],
      ["File", new File([], "a.txt")],
      ["FormData", new FormData()],
      ["MessageEvent", new MessageEvent("message")],
      ["CloseEvent", new CloseEvent("close")],
    ];
    for (const [name, instance] of expectedTags) {
      if (Object.prototype.toString.call(instance) !== "[object " + name + "]") return 1;
      const proto = Object.getPrototypeOf(instance);
      const desc = Object.getOwnPropertyDescriptor(proto, Symbol.toStringTag);
      if (!desc || desc.value !== name || desc.writable !== false || desc.configurable !== true)
        return 2;
    }
    const wsTag = Object.getOwnPropertyDescriptor(WebSocket.prototype, Symbol.toStringTag);
    if (!wsTag || wsTag.value !== "WebSocket" || wsTag.writable !== false || wsTag.configurable !== true)
      return 3;
    if (!isNodeOracle) {
      const esTag = Object.getOwnPropertyDescriptor(EventSource.prototype, Symbol.toStringTag);
      if (!esTag || esTag.value !== "EventSource" || esTag.writable !== false || esTag.configurable !== true)
        return 4;
    }

    // new Blob("abc") -> TypeError ERR_INVALID_ARG_TYPE
    let blobStrErr: any = null;
    try { new (Blob as any)("abc"); } catch (e) { blobStrErr = e; }
    if (!(blobStrErr instanceof TypeError) || blobStrErr.code !== "ERR_INVALID_ARG_TYPE") return 5;

    // new File(["x"]) -> TypeError ERR_MISSING_ARGS
    let fileArgErr: any = null;
    try { new (File as any)(["x"]); } catch (e) { fileArgErr = e; }
    if (!(fileArgErr instanceof TypeError) || fileArgErr.code !== "ERR_MISSING_ARGS") return 6;

    // File lastModified WebIDL long long conversion
    const f1 = new File([], "m", { lastModified: "7" as any });
    if (f1.lastModified !== 7) return 7;
    const f2 = new File([], "m", { lastModified: NaN });
    if (f2.lastModified !== 0) return 8;

    // new FormData({}) -> TypeError
    let fdArgErr: any = null;
    try { new (FormData as any)({}); } catch (e) { fdArgErr = e; }
    if (!(fdArgErr instanceof TypeError)) return 9;

    // FormData preserves lastModified when renaming a File
    const fdRename = new FormData();
    const origFile = new File(["abc"], "orig.txt", { type: "text/plain", lastModified: 1234 });
    fdRename.append("f", origFile, "other.txt");
    const renamed = fdRename.get("f") as File;
    if (!(renamed instanceof File) || renamed.name !== "other.txt" || renamed.lastModified !== 1234) return 10;

    // Headers ByteString undefined conversion & Kelvin-sign rejection
    const hPair = new Headers([["a", undefined as any]]);
    if (hPair.get("a") !== "undefined") return 11;
    const hRec = new Headers({ a: undefined as any });
    if (hRec.get("a") !== "undefined") return 12;
    let kelvinErr: any = null;
    try { new Headers([["\\u212A", "x"]]); } catch (e) { kelvinErr = e; }
    if (!(kelvinErr instanceof TypeError)) return 13;

    // Headers arity checks
    let hdrGetErr: any = null;
    try { (new Headers() as any).get(); } catch (e) { hdrGetErr = e; }
    if (!(hdrGetErr instanceof TypeError)) return 14;
    let hdrSetErr: any = null;
    try { (new Headers() as any).set("a"); } catch (e) { hdrSetErr = e; }
    if (!(hdrSetErr instanceof TypeError)) return 15;

    // Headers live sorted iteration
    const hLive = new Headers([["a", "1"], ["c", "3"]]);
    const liveKeys: string[] = [];
    for (const [k] of hLive) {
      liveKeys.push(k);
      if (k === "a") hLive.set("b", "2");
    }
    if (liveKeys.join(",") !== "a,b,c") return 16;
  }

  // === 2. Body mixin (.blob(), .formData()), async-iterable bodies, BYOB rejection, Request & Response ===
  {
    const r = new Request("http://127.0.0.1/#frag");
    if (
      typeof r.text !== "function" ||
      typeof r.json !== "function" ||
      typeof r.arrayBuffer !== "function" ||
      typeof r.bytes !== "function" ||
      typeof r.blob !== "function" ||
      typeof r.formData !== "function"
    ) return 17;
    if (
      r.mode !== "cors" ||
      r.cache !== "default" ||
      r.credentials !== "same-origin" ||
      r.destination !== "" ||
      r.referrer !== "about:client" ||
      r.referrerPolicy !== "" ||
      r.integrity !== "" ||
      r.keepalive !== false ||
      r.duplex !== "half" ||
      r.redirect !== "follow"
    ) return 18;

    // RequestInit validation & clone preservation
    let navErr: any = null;
    try { new Request("http://127.0.0.1/", { mode: "navigate" }); } catch (e) { navErr = e; }
    if (!(navErr instanceof TypeError)) return 19;
    let cacheErr: any = null;
    try { new Request("http://127.0.0.1/", { cache: "only-if-cached", mode: "cors" }); } catch (e) { cacheErr = e; }
    if (!(cacheErr instanceof TypeError)) return 20;
    const customReq = new Request("http://127.0.0.1/", {
      mode: "same-origin",
      cache: "only-if-cached",
      referrer: "",
      referrerPolicy: "no-referrer",
      integrity: "sha256-abc",
      keepalive: true,
    });
    const clonedReq = customReq.clone();
    if (
      clonedReq.mode !== "same-origin" ||
      clonedReq.cache !== "only-if-cached" ||
      clonedReq.referrer !== "" ||
      clonedReq.referrerPolicy !== "no-referrer" ||
      clonedReq.integrity !== "sha256-abc" ||
      clonedReq.keepalive !== true
    ) return 21;

    // Response.blob() & Request.blob()
    const bResp = await new Response("hi").blob();
    if (bResp.size !== 2 || bResp.type !== "text/plain;charset=utf-8" || await bResp.text() !== "hi") return 22;
    const reqForBlob = new Request("http://127.0.0.1/", { method: "POST", body: "hello" });
    const bReq = await reqForBlob.blob();
    if (bReq.size !== 5 || await bReq.text() !== "hello" || !reqForBlob.bodyUsed) return 23;
    let reuseErr: any = null;
    try { await reqForBlob.blob(); } catch (e) { reuseErr = e; }
    if (!(reuseErr instanceof TypeError)) return 24;

    // Body.formData() urlencoded + multipart roundtrip + error cases
    const fdUrl = await new Response(new URLSearchParams({ a: "1", b: " x" })).formData();
    const urlEntries = [...fdUrl];
    if (urlEntries.length !== 2 || urlEntries[0][0] !== "a" || urlEntries[0][1] !== "1" || urlEntries[1][0] !== "b" || urlEntries[1][1] !== " x")
      return 25;

    const fdIn = new FormData();
    fdIn.append("field", "val");
    fdIn.append('q"n', "line1\\nline2");
    fdIn.append("upload", new File(["file-bytes"], 'a"b.txt', { type: "text/plain" }));
    const reqMultipart = new Request("http://127.0.0.1/", { method: "POST", body: fdIn });
    const fdOut = await reqMultipart.formData();
    if (fdOut.get("field") !== "val") return 26;
    const up = fdOut.get("upload") as File;
    if (!(up instanceof File) || up.name !== 'a"b.txt' || up.type !== "text/plain" || await up.text() !== "file-bytes")
      return 27;

    const badCtResp = new Response("plain");
    let badCtErr: any = null;
    try { await badCtResp.formData(); } catch (e) { badCtErr = e; }
    if (!(badCtErr instanceof TypeError) || !badCtResp.bodyUsed) return 28;

    const badMpResp = new Response("not-multipart", {
      headers: { "content-type": "multipart/form-data; boundary=xyz" },
    });
    let badMpErr: any = null;
    try { await badMpResp.formData(); } catch (e) { badMpErr = e; }
    if (!(badMpErr instanceof TypeError)) return 29;

    // Async-iterable body
    async function* asyncChunks() {
      yield "a";
      yield new Uint8Array([98]);
    }
    if (await new Response(asyncChunks()).text() !== "ab") return 30;
    let duplexErr: any = null;
    try { new Request("http://127.0.0.1/", { method: "POST", body: asyncChunks() }); } catch (e) { duplexErr = e; }
    if (!(duplexErr instanceof TypeError)) return 31;
    const reqAsync = new Request("http://127.0.0.1/", { method: "POST", body: asyncChunks(), duplex: "half" });
    if (await reqAsync.text() !== "ab") return 32;

    // statusText not trimmed & validated + Response.redirect unsigned short coercion
    if (new Response(null, { statusText: "  OK  " }).statusText !== "  OK  ") return 33;
    let stErr: any = null;
    try { new Response(null, { statusText: "a\\nb" }); } catch (e) { stErr = e; }
    if (!(stErr instanceof TypeError) || stErr.message !== "Invalid statusText") return 34;
    if (Response.redirect("http://127.0.0.1/", "301" as any).status !== 301) return 35;
    if (Response.redirect("http://127.0.0.1/", 65536 + 302).status !== 302) return 36;
    let redirErr: any = null;
    try { Response.redirect("http://127.0.0.1/", 200); } catch (e) { redirErr = e; }
    if (!(redirErr instanceof RangeError)) return 37;

    // BYOB reader rejection on non-byte streams (Tint does not implement byte streams yet)
    if (!isNodeOracle) {
      let byobErr: any = null;
      try { (new Response("abcdef").body as any).getReader({ mode: "byob" }); } catch (e) { byobErr = e; }
      if (!(byobErr instanceof TypeError)) return 38;
    }
  }

  // === 3. Fetch network parity (default headers, data: URLs, error causes, premature close) ===
  {
    let loopCount = 0;
    let esSeenAccept = "";
    const server = createServer((req: any, res: any) => {
      if (req.url === "/headers") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(req.headers));
      } else if (req.url === "/redir-err") {
        res.writeHead(302, { location: "/headers" });
        res.end();
      } else if (req.url === "/redir-loop") {
        loopCount++;
        res.writeHead(302, { location: "/redir-loop" });
        res.end();
      } else if (req.url === "/short-body") {
        res.writeHead(200, { "content-length": "100" });
        res.write("short");
        setTimeout(() => res.socket.destroy(), 10);
      } else if (req.url === "/sse-check") {
        esSeenAccept = String(req.headers["accept"] ?? "");
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(": comment line\\r\\n");
        res.write("id: 99\\n");
        res.write("event: ping\\r");
        res.write("data: " + "A".repeat(40000) + "\\r");
        setTimeout(() => {
          res.write("\\ndata: tail\\r\\n\\r\\n");
          res.end();
        }, 5);
      } else if (req.url === "/sse-bom-nul") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(Buffer.from([0xef]));
        setTimeout(() => {
          res.write(
            Buffer.concat([
              Buffer.from([0xbb, 0xbf]),
              Buffer.from("id: good\\nid: bad\\0id\\nretry: 50\\nretry: nope\\ndata\\ndata: bom-ok\\n\\n"),
            ]),
          );
          res.end();
        }, 5);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + (server.address() as any).port;
    try {
      // Default request headers
      const hdrs = await (await fetch(base + "/headers")).json() as Record<string, string>;
      if (
        hdrs["user-agent"] !== "node" ||
        hdrs["accept"] !== "*/*" ||
        hdrs["accept-language"] !== "*" ||
        hdrs["sec-fetch-mode"] !== "cors"
      ) return 39;
      // User overrides win
      const customHdrs = await (
        await fetch(base + "/headers", {
          headers: { "user-agent": "custom-ua", accept: "application/json" },
        })
      ).json() as Record<string, string>;
      if (customHdrs["user-agent"] !== "custom-ua" || customHdrs["accept"] !== "application/json")
        return 40;

      // data: URLs
      const d1 = await fetch("data:text/plain;base64,aGk=");
      if (d1.status !== 200 || d1.statusText !== "OK" || d1.type !== "basic" ||
          d1.headers.get("content-type") !== "text/plain" || await d1.text() !== "hi" ||
          d1.url !== "data:text/plain;base64,aGk=") return 41;
      const d2 = await fetch("data:,Hello%2C%20World%21");
      if (d2.headers.get("content-type") !== "text/plain;charset=US-ASCII" ||
          await d2.text() !== "Hello, World!") return 43;
      const d3 = await fetch("data:;base64,aGk=", { method: "POST" });
      if (d3.headers.get("content-type") !== "text/plain;charset=US-ASCII" ||
          await d3.text() !== "hi") return 44;
      let badDataErr: any = null;
      try { await fetch("data:no-comma"); } catch (e) { badDataErr = e; }
      if (!(badDataErr instanceof TypeError) || badDataErr.message !== "fetch failed" || !(badDataErr.cause instanceof Error))
        return 45;
      let badB64Err: any = null;
      try { await fetch("data:text/plain;base64,!!!invalid!!!"); } catch (e) { badB64Err = e; }
      if (!(badB64Err instanceof TypeError) || !(badB64Err.cause instanceof Error)) return 46;

      // Error causes: redirect error, redirect loop, unknown scheme, premature close
      let rErr: any = null;
      try { await fetch(base + "/redir-err", { redirect: "error" }); } catch (e) { rErr = e; }
      if (!(rErr instanceof TypeError) || rErr.cause?.message !== "unexpected redirect") return 47;

      let lErr: any = null;
      try { await fetch(base + "/redir-loop"); } catch (e) { lErr = e; }
      if (!(lErr instanceof TypeError) || lErr.cause?.message !== "redirect count exceeded" || loopCount !== 21)
        return 48;

      let sErr: any = null;
      try { await fetch("ftp://127.0.0.1/file"); } catch (e) { sErr = e; }
      if (!(sErr instanceof TypeError) || sErr.cause?.message !== "unknown scheme") return 49;

      let pErr: any = null;
      try {
        const shortRes = await fetch(base + "/short-body");
        await shortRes.text();
      } catch (e) { pErr = e; }
      if (!(pErr instanceof TypeError) || pErr.message !== "terminated" || pErr.cause?.code !== "UND_ERR_SOCKET")
        return 50;

      // EventSource split CRLF / CR / LF & large line
      const es = new globalThis.EventSource(base + "/sse-check");
      const ev: any = await new Promise((resolve, reject) => {
        es.addEventListener("ping", resolve);
        es.onerror = () => reject(new Error("es error"));
      });
      es.close();
      if (
        esSeenAccept !== "text/event-stream" ||
        ev.lastEventId !== "99" ||
        ev.data !== "A".repeat(40000) + "\\ntail"
      ) return 51;

      // EventSource split UTF-8 BOM, id containing NUL ignored, bare data field
      const esBom = new globalThis.EventSource(base + "/sse-bom-nul");
      const evBom: any = await new Promise((resolve, reject) => {
        esBom.onmessage = resolve;
        esBom.onerror = () => reject(new Error("es bom error"));
      });
      esBom.close();
      if (evBom.lastEventId !== "good" || evBom.data !== "\\nbom-ok")
        return 70;
    } finally {
      const serverClosed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await serverClosed;
    }
  }

  // === 4. WebSocket multi-chunk reassembly, fragmented frames, masking integrity, close(70000) ===
  {
    const expectedRecv = new Uint8Array(300000);
    for (let i = 0; i < expectedRecv.length; i++) expectedRecv[i] = (i * 31 + 7) & 255;
    const expectedSend = new Uint8Array(200003); // non-multiple of 4 to test tail masking
    for (let i = 0; i < expectedSend.length; i++) expectedSend[i] = (i * 17 + 13) & 255;

    let serverGotMatch = false;
    let serverDone: (() => void) | null = null;
    const serverDonePromise = new Promise<void>((r) => { serverDone = r; });
    const wsServer = createServer();
    wsServer.on("upgrade", (req: any, socket: any) => {
      const key = createHash("sha1")
        .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
        .digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " +
          key +
          "\\r\\n\\r\\n",
      );
      // Send fragmented binary message split across irregular socket writes
      const part1 = buildServerFrame(2, expectedRecv.subarray(0, 150000), false);
      const part2 = buildServerFrame(0, expectedRecv.subarray(150000), true);
      const combined = Buffer.concat([part1, part2]);
      // Intentionally split right inside the 10-byte header too!
      socket.write(combined.subarray(0, 3));
      socket.write(combined.subarray(3, 7));
      let off = 7;
      while (off < combined.length) {
        const end = Math.min(off + 32768, combined.length);
        socket.write(combined.subarray(off, end));
        off = end;
      }

      const incoming: Buffer[] = [];
      let receivedLen = 0;
      socket.on("data", (chunk: Buffer) => {
        incoming.push(chunk);
        receivedLen += chunk.length;
        if (receivedLen >= expectedSend.length + 14) {
          const all = Buffer.concat(incoming, receivedLen);
          const decoded = unmaskClientFrame(all);
          if (decoded && decoded.opcode === 2 && decoded.payload.length === expectedSend.length) {
            let ok = true;
            for (let i = 0; i < expectedSend.length; i++) {
              if (decoded.payload[i] !== expectedSend[i]) { ok = false; break; }
            }
            serverGotMatch = ok;
            if (serverDone !== null) {
              serverDone();
              serverDone = null;
              socket.end(Buffer.from([0x88, 2, 3, 232]));
            }
          }
        }
      });
    });
    wsServer.listen(0, "127.0.0.1");
    await once(wsServer, "listening");
    const wsPort = (wsServer.address() as any).port;
    const ws = new globalThis.WebSocket("ws://127.0.0.1:" + wsPort);
    ws.binaryType = "arraybuffer";
    const received: ArrayBuffer = await new Promise((resolve, reject) => {
      ws.onmessage = (ev: any) => resolve(ev.data);
      ws.onerror = () => reject(new Error("ws error"));
    });
    const recvView = new Uint8Array(received);
    if (recvView.length !== expectedRecv.length) return 52;
    for (let i = 0; i < expectedRecv.length; i++) {
      if (recvView[i] !== expectedRecv[i]) return 53;
    }

    // close(70000) must clamp to 65535 and throw InvalidAccessError (NOT wrap to 4464)
    let closeClampErr: any = null;
    try { ws.close(70000); } catch (e) { closeClampErr = e; }
    if (!(closeClampErr instanceof DOMException) || closeClampErr.name !== "InvalidAccessError")
      return 54;

    // Test masked send with unaligned subarray view too (offset 1)
    const unalignedBuf = new Uint8Array(expectedSend.length + 1);
    unalignedBuf.set(expectedSend, 1);
    ws.send(unalignedBuf.subarray(1));
    await serverDonePromise;
    if (!serverGotMatch) return 55;

    ws.close(1000);
    await new Promise<void>((r) => { ws.onclose = () => r(); });
    wsServer.close();
    await once(wsServer, "close");

    // Reused fatal UTF-8 TextDecoder: invalid UTF-8 frame followed by valid UTF-8 message
    let utf8Phase = 0;
    const utf8Sockets: any[] = [];
    const utf8Server = createServer();
    utf8Server.on("upgrade", (req: any, socket: any) => {
      utf8Sockets.push(socket);
      const key = createHash("sha1")
        .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
        .digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " +
          key +
          "\\r\\n\\r\\n",
      );
      if (utf8Phase++ === 0) {
        socket.write(buildServerFrame(1, new Uint8Array([0xff, 0xfe]), true));
        socket.on("data", () => socket.destroy());
      } else {
        socket.write(buildServerFrame(1, Buffer.from("hello \\u{1F30D}", "utf8"), true));
        socket.end(Buffer.from([0x88, 2, 3, 232]));
      }
      socket.on("error", () => {});
    });
    utf8Server.listen(0, "127.0.0.1");
    await once(utf8Server, "listening");
    const utf8Port = (utf8Server.address() as any).port;
    const wsBad = new globalThis.WebSocket("ws://127.0.0.1:" + utf8Port);
    const badResult = await new Promise<number>((resolve) => {
      let sawError = false;
      wsBad.onerror = () => { sawError = true; };
      wsBad.onclose = (ev: any) => resolve(sawError && ev.code === 1006 ? 1 : 0);
    });
    if (badResult !== 1) return 71;
    const wsGood = new globalThis.WebSocket("ws://127.0.0.1:" + utf8Port);
    const goodClosed = new Promise<void>((r) => { wsGood.onclose = () => r(); });
    const goodText: string = await new Promise((resolve, reject) => {
      wsGood.onmessage = (ev: any) => resolve(ev.data);
      wsGood.onerror = () => reject(new Error("ws good error"));
    });
    if (wsGood.readyState < 2) wsGood.close(1000);
    await goodClosed;
    const utf8ServerClosed = once(utf8Server, "close");
    for (const s of utf8Sockets) s.destroy();
    utf8Server.close();
    utf8Server.closeAllConnections();
    await utf8ServerClosed;
    if (goodText !== "hello \\u{1F30D}") return 72;
  }

  // === 5. ReadableStream.pipeTo overlap (S23) + TransformStream pipeThrough ===
  {
    let pulls = 0;
    let writes = 0;
    let releaseFirst: (() => void) | null = null;
    const written: number[] = [];
    const src = new ReadableStream<number>({
      pull(c) {
        pulls++;
        if (pulls <= 6) c.enqueue(pulls);
        else c.close();
      },
    }, { highWaterMark: 0 });
    const dst = new WritableStream<number>({
      write(chunk) {
        writes++;
        written.push(chunk);
        if (writes === 1) return new Promise<void>((r) => { releaseFirst = r; });
      },
    }, { highWaterMark: 4 });
    const piped = src.pipeTo(dst);
    await new Promise<void>((r) => setTimeout(r, 20));
    if (pulls !== 4 || writes !== 1) return 56;
    releaseFirst?.();
    await piped;
    if (written.join(",") !== "1,2,3,4,5,6") return 57;

    // pipeThrough sequential ordering
    const out: number[] = [];
    let n = 0;
    const rs = new ReadableStream<number>({
      pull(c) {
        if (n < 500) c.enqueue(n++);
        else c.close();
      },
    }, { highWaterMark: 8 });
    const ts = new TransformStream<number, number>({
      transform(v, c) { c.enqueue(v * 2); },
    }, { highWaterMark: 8 }, { highWaterMark: 8 });
    await rs.pipeThrough(ts).pipeTo(new WritableStream<number>({
      write(v) { out.push(v); },
    }, { highWaterMark: 8 }));
    if (out.length !== 500 || out[0] !== 0 || out[499] !== 998) return 58;
  }

  // === 6. structuredClone platform objects (DOMException, Blob, File), iterable transfer, errors ===
  {
    const dom = new DOMException("m", "AbortError");
    const domCopy = structuredClone(dom);
    if (
      !(domCopy instanceof DOMException) ||
      domCopy.constructor.name !== "DOMException" ||
      domCopy.name !== "AbortError" ||
      domCopy.message !== "m" ||
      domCopy.code !== 20
    ) return 59;

    const blob = new Blob(["hello world"], { type: "TEXT/Plain" });
    const blobPair = structuredClone({ a: blob, b: blob });
    if (
      blobPair.a !== blobPair.b ||
      !(blobPair.a instanceof Blob) ||
      Object.prototype.toString.call(blobPair.a) !== "[object Blob]" ||
      blobPair.a.type !== "text/plain" ||
      blobPair.a.size !== 11 ||
      await blobPair.a.text() !== "hello world"
    ) return 60;

    const file = new File(["payload"], "doc.txt", { type: "text/plain", lastModified: 1234 });
    const fileCopy = structuredClone(file);
    if (
      !(fileCopy instanceof File) ||
      Object.prototype.toString.call(fileCopy) !== "[object File]" ||
      fileCopy.name !== "doc.txt" ||
      fileCopy.type !== "text/plain" ||
      fileCopy.lastModified !== 1234 ||
      fileCopy.size !== 7 ||
      await fileCopy.text() !== "payload"
    ) return 61;

    // Iterable transfer via Set
    const ab = new ArrayBuffer(4);
    new Uint8Array(ab).set([9, 8, 7, 6]);
    const abCopy = structuredClone(ab, { transfer: new Set([ab]) as any });
    if (ab.byteLength !== 0 || abCopy.byteLength !== 4 || new Uint8Array(abCopy)[0] !== 9)
      return 62;

    // Coded error surface
    let scNoArg: any = null;
    try { (structuredClone as any)(); } catch (e) { scNoArg = e; }
    if (!(scNoArg instanceof TypeError) || scNoArg.code !== "ERR_MISSING_ARGS") return 63;

    let scBadOpts: any = null;
    try { (structuredClone as any)(1, 5); } catch (e) { scBadOpts = e; }
    if (!(scBadOpts instanceof TypeError) || scBadOpts.code !== "ERR_INVALID_ARG_TYPE") return 64;

    let scBadXfer: any = null;
    try { (structuredClone as any)(1, { transfer: "abc" }); } catch (e) { scBadXfer = e; }
    if (!(scBadXfer instanceof TypeError) || scBadXfer.code !== "ERR_INVALID_ARG_TYPE") return 65;

    let scFnErr: any = null;
    try { structuredClone(() => 1); } catch (e) { scFnErr = e; }
    if (!(scFnErr instanceof DOMException) || scFnErr.name !== "DataCloneError" || scFnErr.code !== 25)
      return 66;

    let scWmErr: any = null;
    try { structuredClone(new WeakMap()); } catch (e) { scWmErr = e; }
    if (!(scWmErr instanceof DOMException) || scWmErr.code !== 25 || !scWmErr.message.includes("WeakMap"))
      return 67;

    const abDup = new ArrayBuffer(4);
    let scDupErr: any = null;
    try { structuredClone(abDup, { transfer: [abDup, abDup] }); } catch (e) { scDupErr = e; }
    if (!(scDupErr instanceof DOMException) || scDupErr.code !== 25 || !scDupErr.message.includes("duplicate"))
      return 68;

    let scDetErr: any = null;
    try { structuredClone(ab); } catch (e) { scDetErr = e; }
    if (!(scDetErr instanceof DOMException) || scDetErr.code !== 25 || !scDetErr.message.includes("detached"))
      return 69;
  }

  return 42;
}
`;

const nativeEntrySource = `
import process from "node:process";
import { run } from "./parity.ts";
process.exitCode = await run(false);
`;

test("Web APIs & streams parity fixture matches Node", () => {
  const out = spawnSync(
    process.execPath,
    [
      "--experimental-eventsource",
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(parityFixtureSource) +
        '\nconsole.log("fixture=" + await run(true));',
    ],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(out.status, 0, out.stderr + out.stdout);
  assert.match(out.stdout, /^fixture=42$/m);
});

test("Web APIs & streams parity fixture runs natively under LLDB", () => {
  const binary = prepareHostedFixture(
    nativeEntrySource,
    "node-web-apis-parity-and-perf",
    [
      ["node:process", runtime + "process.ts"],
      ["./parity.ts", "fixture:web-apis-parity"],
    ],
    [
      parseFixtureModule("fixture:web-apis-parity", parityFixtureSource, [
        ["node:http", runtime + "http.ts"],
        ["node:crypto", runtime + "crypto-streams.ts"],
        ["node:events", runtime + "events.ts"],
        ["node:buffer", runtime + "buffer.ts"],
        ["node:stream/web", runtime + "stream-web.ts"],
      ]),
    ],
    [],
    [],
    {
      nodeEventLoop: true,
      managedBytes: 134217728,
      allocationCapacity: 2097152,
    },
  );
  runNativeSuiteCase(binary, [], {
    cleanup: true,
    expectedStatus: 42,
    runs: 1,
  });
});
