import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";
import {
  parseFixtureModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";

const runtime = "packages/native-runtime/src/node/";

const parityFixtureSource = `
import { EventEmitter, setMaxListeners } from "node:events";
import { Readable, Writable, Duplex, Transform } from "node:stream";
import { ReadableStream } from "node:stream/web";
import { Buffer } from "node:buffer";
import { StringDecoder } from "node:string_decoder";
import { createReadStream, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, connect as netConnect } from "node:net";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";

function nextTickAsync(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function run(): Promise<number> {
  // === 1. S11: _destroy(err, cb) calling cb() records errored without emitting 'error' ===
  {
    const log: string[] = [];
    const w: any = new Writable({
      write(_c: any, _e: any, cb: any): void { cb(); },
      destroy(_err: any, cb: any): void { cb(); },
    });
    w.on("error", (e: any) => log.push("error:" + e.message));
    w.on("close", () => log.push("close"));
    w.destroy(new Error("handled"));
    await nextTickAsync();
    if (log.join(",") !== "close" || w.errored?.message !== "handled") return 1;

    // Without an 'error' listener, _destroy calling cb() must NOT throw uncaught error.
    const silent: any = new Writable({
      write(_c: any, _e: any, cb: any): void { cb(); },
      destroy(_err: any, cb: any): void { cb(); },
    });
    let closedSilent = false;
    silent.on("close", () => { closedSilent = true; });
    silent.destroy(new Error("suppressed"));
    await nextTickAsync();
    if (!closedSilent || silent.errored?.message !== "suppressed") return 2;

    // _destroy calling cb(otherErr) emits 'error' with otherErr while keeping first errored.
    const log2: string[] = [];
    const w2: any = new Writable({
      write(_c: any, _e: any, cb: any): void { cb(); },
      destroy(_err: any, cb: any): void { cb(new Error("replaced")); },
    });
    w2.on("error", (e: any) => log2.push("error:" + e.message));
    w2.on("close", () => log2.push("close"));
    w2.destroy(new Error("initial"));
    await nextTickAsync();
    if (log2.join(",") !== "error:replaced,close" || w2.errored?.message !== "initial") return 3;

    // _destroy calling cb(err) when destroy() had no error sets errored and emits 'error'.
    const log3: string[] = [];
    const w3: any = new Writable({
      write(_c: any, _e: any, cb: any): void { cb(); },
      destroy(_err: any, cb: any): void { cb(new Error("from-destroy")); },
    });
    w3.on("error", (e: any) => log3.push("error:" + e.message));
    w3.on("close", () => log3.push("close"));
    w3.destroy();
    await nextTickAsync();
    if (log3.join(",") !== "error:from-destroy,close" || w3.errored?.message !== "from-destroy") return 47;
  }

  // === 2. P05 & S10: sync _write batching, ordering, cork/uncork, sync over HWM ===
  {
    const log: string[] = [];
    const w = new Writable({
      highWaterMark: 16,
      write(chunk: any, _enc: string, cb: (e?: Error | null) => void): void {
        log.push("w" + chunk.toString());
        cb();
      },
    });
    w.write("0", () => log.push("cb0"));
    w.write("1", () => log.push("cb1"));
    w.write("2", () => log.push("cb2"));
    log.push("sync-end");
    await nextTickAsync();
    if (log.join(",") !== "w0,w1,w2,sync-end,cb0,cb1,cb2") return 4;

    // Same-callback batching (afterWriteTickInfo.count fast path)
    let sameCalls = 0;
    const sameCb = (): void => { sameCalls++; };
    const wSame = new Writable({ write(_c, _e, cb) { cb(); } });
    for (let i = 0; i < 20; i++) wSame.write("a", sameCb);
    if (sameCalls !== 0) return 5;
    await nextTickAsync();
    if (sameCalls !== 20) return 6;

    // S10: sync _write over highWaterMark returns true with no 'drain'
    let drained = false;
    const wOver = new Writable({
      highWaterMark: 4,
      write(_c, _e, cb) { cb(); },
    });
    wOver.on("drain", () => { drained = true; });
    const ret = wOver.write("12345678");
    await nextTickAsync();
    if (ret !== true || drained || wOver.writableNeedDrain) return 7;

    // Corked sync writes drain in FIFO order on uncork (also exercises O(1) queue)
    const corkLog: number[] = [];
    const wCork = new Writable({
      objectMode: true,
      write(chunk: any, _e, cb) { corkLog.push(chunk as number); cb(); },
    });
    wCork.cork();
    for (let i = 0; i < 2000; i++) wCork.write(i);
    wCork.uncork();
    await new Promise<void>((resolve) => wCork.end(resolve));
    if (corkLog.length !== 2000 || corkLog[0] !== 0 || corkLog[1999] !== 1999) return 8;
  }

  // === 3. S09, S27, S08, S07, null chunk precedence ===
  {
    // write(null) throws synchronously ERR_STREAM_NULL_VALUES on fresh, ended, and destroyed streams
    for (const mode of ["fresh", "ended", "destroyed"]) {
      const w: any = new Writable({ write(_c: any, _e: any, cb: any) { cb(); } });
      w.on("error", () => {});
      if (mode === "ended") { w.end(); await new Promise<void>((r) => w.on("close", r)); }
      if (mode === "destroyed") { w.destroy(); await new Promise<void>((r) => w.on("close", r)); }
      let code = "";
      let isTypeErr = false;
      try {
        w.write(null);
      } catch (e: any) {
        isTypeErr = e instanceof TypeError;
        code = e?.code ?? "";
      }
      if (!isTypeErr || code !== "ERR_STREAM_NULL_VALUES") return 9;
    }

    // S09: write after end + close -> ERR_STREAM_WRITE_AFTER_END to cb, no 'error' event
    const wEnd = new Writable({ write(_c, _e, cb) { cb(); } });
    wEnd.end();
    await new Promise<void>((r) => wEnd.on("close", r));
    let s09Ev = "none";
    let s09Cb = "none";
    wEnd.on("error", (e: any) => { s09Ev = e.code; });
    const s09Ret = wEnd.write("x", (e: any) => { s09Cb = (e?.code ?? "") + "/" + (e?.message ?? ""); });
    await nextTickAsync();
    if (s09Ret !== false || s09Ev !== "none" || s09Cb !== "ERR_STREAM_WRITE_AFTER_END/write after end") return 10;

    // S27: write after end before finish -> ERR_STREAM_WRITE_AFTER_END to both cb and 'error'
    let releaseSlow: any;
    const wSlow = new Writable({ write(_c, _e, cb) { releaseSlow = cb; } });
    let s27Ev = "none";
    let s27Cb = "none";
    wSlow.on("error", (e: any) => { s27Ev = e.code; });
    wSlow.write("a");
    wSlow.end();
    const s27Ret = wSlow.write("b", (e: any) => { s27Cb = e?.code ?? ""; });
    await nextTickAsync();
    if (typeof releaseSlow !== "function" || s27Ret !== false ||
        s27Ev !== "ERR_STREAM_WRITE_AFTER_END" || s27Cb !== "ERR_STREAM_WRITE_AFTER_END") return 11;

    // write after destroy (without end) -> ERR_STREAM_DESTROYED to cb, no 'error' event
    const wDest = new Writable({ write(_c, _e, cb) { cb(); } });
    wDest.destroy();
    await new Promise<void>((r) => wDest.on("close", r));
    let destEv = "none";
    let destCb = "none";
    wDest.on("error", (e: any) => { destEv = e.code; });
    const destRet = wDest.write("x", (e: any) => { destCb = e?.code ?? ""; });
    await nextTickAsync();
    if (destRet !== false || destEv !== "none" || destCb !== "ERR_STREAM_DESTROYED") return 12;

    // S08: end(cb) after 'finish' -> ERR_STREAM_ALREADY_FINISHED
    const wFin = new Writable({ write(_c, _e, cb) { cb(); } });
    wFin.end();
    await new Promise<void>((r) => wFin.on("finish", r));
    let s08Err: any = null;
    wFin.end((e?: Error | null) => { s08Err = e; });
    await nextTickAsync();
    if (!s08Err || s08Err.code !== "ERR_STREAM_ALREADY_FINISHED" ||
        s08Err.message !== "Cannot call end after a stream was finished") return 13;

    // S07: destroy(); end(cb) -> cb is NOT called
    const wS07 = new Writable({ write(_c, _e, cb) { cb(); } });
    wS07.destroy();
    let s07Called = false;
    wS07.end(() => { s07Called = true; });
    await nextTickAsync();
    if (s07Called) return 14;
  }

  // === 4. P06: Double callback errors stream with ERR_MULTIPLE_CALLBACK ===
  {
    let wErr = "";
    const wDup = new Writable({ write(_c, _e, cb) { cb(); cb(); } });
    wDup.on("error", (e: any) => { wErr = e.code; });
    wDup.write("a");

    let tErr = "";
    const tDup = new Transform({ transform(_c, _e, cb) { cb(); cb(); } });
    tDup.on("error", (e: any) => { tErr = e.code; });
    tDup.write("a");

    let fErr = "";
    const fDup = new Writable({
      write(_c, _e, cb) { cb(); },
      final(cb) { cb(); cb(); },
    });
    fDup.on("error", (e: any) => { fErr = e.code; });
    fDup.end();

    await nextTickAsync();
    if (wErr !== "ERR_MULTIPLE_CALLBACK" || tErr !== "ERR_MULTIPLE_CALLBACK" ||
        fErr !== "ERR_MULTIPLE_CALLBACK") return 15;
  }

  // === 5. S18: decodeStrings:false, Uint8Array->Buffer view, objectMode encoding ===
  {
    const log: string[] = [];
    const wNoDecode = new Writable({
      decodeStrings: false,
      write(chunk: any, enc: string, cb) {
        log.push((Buffer.isBuffer(chunk) ? "Buffer" : typeof chunk) + "/" + String(enc));
        cb();
      },
    });
    wNoDecode.write("hi");
    wNoDecode.write("hi", "latin1");
    const u8 = new Uint8Array([65, 66]);
    let sameBuffer = false;
    const wU8 = new Writable({
      write(chunk: any, enc: string, cb) {
        log.push((Buffer.isBuffer(chunk) ? "Buffer" : "other") + "/" + String(enc));
        sameBuffer = chunk instanceof Uint8Array && chunk.buffer === u8.buffer;
        cb();
      },
    });
    wU8.write(u8);
    const wObj = new Writable({
      objectMode: true,
      write(chunk: any, enc: string | undefined, cb) {
        log.push(typeof chunk + "/" + String(enc));
        cb();
      },
    });
    wObj.write({ a: 1 });
    wObj.write({ a: 2 }, "utf8");
    await nextTickAsync();
    if (log.join(",") !== "string/utf8,string/latin1,Buffer/buffer,object/undefined,object/utf8" ||
        !sameBuffer) return 16;

    // Also test Duplex decodeStrings: false and typed Writable subclass
    const dupLog: string[] = [];
    const dNoDecode = new Duplex({
      decodeStrings: false,
      read() {},
      write(chunk: any, enc: string, cb) { dupLog.push(typeof chunk + "/" + enc); cb(); },
    });
    dNoDecode.write("ok", "ascii");
    await nextTickAsync();
    if (dupLog.join(",") !== "string/ascii") return 17;

    class TypedWritable extends Writable {
      readonly seen: string[] = [];
      constructor() {
        super({ decodeStrings: false });
      }
      override _write(chunk: unknown, encoding: string, done: (e?: Error | null) => void): void {
        this.seen.push(String(chunk) + ":" + encoding);
        done();
      }
      override _destroy(_err: Error | null, done: (e?: Error | null) => void): void {
        done();
      }
    }
    const tw = new TypedWritable();
    tw.write("hello", "utf8");
    tw.destroy(new Error("typed-err"));
    await nextTickAsync();
    if (tw.seen.join(",") !== "hello:utf8" || tw.errored?.message !== "typed-err") return 18;
  }

  // === 6. E02, E03, E04, E05: Legacy construction & enumerable prototypes ===
  {
    // E02: EventEmitter.call(this)
    function LegacyEmitter(this: any): void {
      (EventEmitter as any).call(this);
    }
    Object.setPrototypeOf(LegacyEmitter.prototype, EventEmitter.prototype);
    const le: any = new (LegacyEmitter as any)();
    let leHits = 0;
    le.on("ping", (v: number) => { leHits += v; });
    le.emit("ping", 7);
    if (leHits !== 7 || !(le instanceof EventEmitter)) return 19;

    // E03: Object.create(EventEmitter.prototype)
    const bare: any = Object.create(EventEmitter.prototype);
    let bareHits = 0;
    bare.once("x", (a: number, b: number) => { bareHits = a + b; });
    bare.emit("x", 3, 4);
    bare.emit("x", 10, 20);
    if (bareHits !== 7) return 20;

    // E05: enumerable prototype methods & Object.assign mixin
    const protoKeys = Object.keys(EventEmitter.prototype);
    if (!protoKeys.includes("on") || !protoKeys.includes("emit") || !protoKeys.includes("once")) return 21;
    const mixed: any = Object.assign({}, EventEmitter.prototype);
    let mixHits = 0;
    mixed.on("m", () => { mixHits++; });
    mixed.emit("m");
    if (mixHits !== 1) return 22;

    // E04: Legacy Readable.call(this, opts) and Writable.call(this, opts)
    function LegacySrc(this: any): void {
      (Readable as any).call(this, { read() {} });
    }
    Object.setPrototypeOf(LegacySrc.prototype, Readable.prototype);
    const lsrc: any = new (LegacySrc as any)();
    if (lsrc.push("hi") !== true || lsrc.read().toString() !== "hi" || !(lsrc instanceof Readable)) return 23;

    function LegacyDst(this: any): void {
      (Writable as any).call(this, {
        write(c: any, _e: any, cb: any) { this.got = c.toString(); cb(); },
      });
    }
    Object.setPrototypeOf(LegacyDst.prototype, Writable.prototype);
    const ldst: any = new (LegacyDst as any)();
    ldst.write("ok");
    if (ldst.got !== "ok" || !(ldst instanceof Writable)) return 24;
  }

  // === 7. E01 & E07: ERR_UNHANDLED_ERROR inspect formatting & setMaxListeners validation ===
  {
    const e: any = new EventEmitter();
    const cases: [unknown[], string, string][] = [
      [["boom"], "Unhandled error. ('boom')", "string"],
      [[{ a: 1 }], "Unhandled error. ({ a: 1 })", "object"],
      [[42], "Unhandled error. (42)", "number"],
      [[], "Unhandled error. (undefined)", "undefined"],
    ];
    for (const [args, expectedMsg, expectedCtxType] of cases) {
      let caught: any;
      try {
        e.emit("error", ...args);
      } catch (err) {
        caught = err;
      }
      if (!caught || caught.code !== "ERR_UNHANDLED_ERROR" ||
          caught.message !== expectedMsg || typeof caught.context !== expectedCtxType) {
        return 25;
      }
    }

    // E07: setMaxListeners validation (method & standalone)
    for (const fn of [() => e.setMaxListeners("x"), () => (setMaxListeners as any)("x")]) {
      let err: any;
      try { fn(); } catch (caught) { err = caught; }
      if (!(err instanceof TypeError) || err.code !== "ERR_INVALID_ARG_TYPE" ||
          err.message !== 'The "setMaxListeners" argument must be of type number. Received type string (\\'x\\')') {
        return 26;
      }
    }
    for (const fn of [() => e.setMaxListeners(-1), () => setMaxListeners(-1)]) {
      let err: any;
      try { fn(); } catch (caught) { err = caught; }
      if (!(err instanceof RangeError) || err.code !== "ERR_OUT_OF_RANGE" ||
          err.message !== 'The value of "setMaxListeners" is out of range. It must be >= 0. Received -1') {
        return 27;
      }
    }
  }

  // === 8. E06 & W08: MaxListenersExceededWarning for EventEmitter and EventTarget ===
  {
    const warnings: any[] = [];
    const hadProcess = Object.hasOwn(globalThis, "process");
    const origProcess: any = (globalThis as any).process;
    const origEmitWarning = origProcess?.emitWarning;
    if (origProcess && typeof origProcess === "object") {
      origProcess.emitWarning = (w: any): void => { warnings.push(w); };
    } else {
      (globalThis as any).process = {
        pid: 123,
        emitWarning(w: any): void { warnings.push(w); },
      };
    }
    try {
      const em = new EventEmitter();
      for (let i = 0; i < 12; i++) em.on("foo", () => {});
      if (warnings.length !== 1) return 28;
      const w1 = warnings[0];
      if (w1.name !== "MaxListenersExceededWarning" || w1.type !== "foo" ||
          w1.count !== 11 || w1.emitter !== em ||
          !String(w1.message).includes("Possible EventEmitter memory leak detected. 11 foo listeners added to [EventEmitter]. MaxListeners is 10.")) {
        return 29;
      }

      const tgt = new EventTarget();
      setMaxListeners(1, tgt);
      tgt.addEventListener("x", () => {});
      tgt.addEventListener("x", () => {});
      tgt.addEventListener("x", () => {});
      if (warnings.length !== 2) return 30;
      const w2 = warnings[1];
      if (w2.name !== "MaxListenersExceededWarning" || w2.type !== "x" || w2.count !== 2 ||
          !String(w2.message).includes("Possible EventTarget memory leak detected. 2 x listeners added to EventTarget. MaxListeners is 1.")) {
        return 31;
      }
    } finally {
      if (hadProcess && origProcess && typeof origProcess === "object") {
        origProcess.emitWarning = origEmitWarning;
      } else {
        delete (globalThis as any).process;
      }
    }
  }

  // === 9. EventEmitter single-listener fast path, multi-listener, demotion, 0..5 args ===
  {
    const em = new EventEmitter();
    const argCounts: number[] = [];
    const sums: number[] = [];
    const fn1 = function (...args: unknown[]): void {
      argCounts.push(args.length);
      let s = 0;
      for (const a of args) s += typeof a === "number" ? a : 0;
      sums.push(s);
    };
    const fn2 = (...args: unknown[]): void => {
      argCounts.push(args.length + 100);
    };
    em.on("a", fn1);
    em.emit("a");
    em.emit("a", undefined);
    em.emit("a", 1);
    em.emit("a", 1, 2);
    em.emit("a", 1, 2, 3);
    em.emit("a", 1, 2, 3, 4);
    em.emit("a", 1, 2, 3, 4, 5);
    if (argCounts.join(",") !== "0,1,1,2,3,4,5" || sums.join(",") !== "0,0,1,3,6,10,15") return 32;

    // Promote to 2 listeners then demote back to 1 listener
    em.on("a", fn2);
    em.emit("a", 2, 3);
    em.off("a", fn2);
    em.emit("a", 9);
    if (argCounts.slice(-3).join(",") !== "2,102,1" || em.listenerCount("a") !== 1) return 33;
  }

  // === 10. fs.ReadStream, net.Socket, http.IncomingMessage once('data') ===
  {
    // fs.createReadStream.once('data')
    const dir = mkdtempSync(join(tmpdir(), "tint-stream-once-"));
    try {
      const file = join(dir, "sample.txt");
      writeFileSync(file, "fs-once-payload");
      const rs = createReadStream(file);
      const fsChunk = await new Promise<Buffer>((resolve, reject) => {
        rs.once("error", reject);
        rs.once("data", (chunk: any) => resolve(chunk));
      });
      rs.destroy();
      if (fsChunk.toString("utf8") !== "fs-once-payload") return 34;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // net.Socket.once('data') on loopback server (regression for nh-probe-2 H10)
    {
      const server = createNetServer((socket) => {
        socket.once("data", (chunk: any) => {
          socket.end("echo:" + chunk.toString("utf8"));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const addr: any = server.address();
      const reply = await new Promise<string>((resolve, reject) => {
        const client = netConnect(addr.port, "127.0.0.1", () => {
          client.write("hello-net");
        });
        client.once("error", reject);
        client.once("data", (chunk: any) => {
          const text = chunk.toString("utf8");
          client.end();
          resolve(text);
        });
      });
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (reply !== "echo:hello-net") return 35;
    }

    // http.IncomingMessage.once('data') on loopback server (regression for nh-probe-2 H20)
    {
      const server = createHttpServer((req, res) => {
        req.once("data", (chunk: any) => {
          res.end("http:" + chunk.toString("utf8"));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const addr: any = server.address();
      const body = await new Promise<string>((resolve, reject) => {
        const req = httpRequest(
          { host: "127.0.0.1", port: addr.port, method: "POST", path: "/" },
          (res) => {
            res.once("data", (chunk: any) => resolve(chunk.toString("utf8")));
          },
        );
        req.on("error", reject);
        req.end("hello-http");
      });
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (body !== "http:hello-http") return 36;
    }
  }

  // === 11. StringDecoder split UTF-8 (valid & malformed), UTF-16LE, base64, cached lastChar ===
  {
    // Cached lastChar Buffer identity (no fresh allocation per access)
    const dCache = new StringDecoder("utf8");
    if (!Buffer.isBuffer(dCache.lastChar) || dCache.lastChar.length !== 4) return 37;

    // 1-byte-at-a-time split 2/3/4-byte UTF-8
    const sample = "aé€😀z";
    const utf8Bytes = Buffer.from(sample, "utf8");
    const d1 = new StringDecoder("utf8");
    let out1 = "";
    for (let i = 0; i < utf8Bytes.length; i++) {
      out1 += d1.write(utf8Bytes.subarray(i, i + 1));
    }
    out1 += d1.end();
    if (out1 !== sample) return 38;

    // Malformed incomplete UTF-8 followed by valid multi-byte UTF-8 (must not swallow lead byte!)
    const dBad1 = new StringDecoder("utf8");
    const b1a = dBad1.write(Buffer.from([0xe2, 0x82]));
    const b1b = dBad1.write(Buffer.from([0xc3, 0xa9]));
    const b1c = dBad1.end();
    if (b1a + b1b + b1c !== "\\uFFFDé") return 39;

    const dBad2 = new StringDecoder("utf8");
    const b2 = dBad2.write(Buffer.from([0xe2])) + dBad2.write(Buffer.from([0x82, 0x41])) + dBad2.end();
    if (b2 !== "\\uFFFDA") return 40;

    // Split base64 across 1-byte and 2-byte boundaries
    const rawB64 = Buffer.from("Hello, Tint!", "utf8");
    const dB64 = new StringDecoder("base64");
    let outB64 = "";
    for (let i = 0; i < rawB64.length; i++) outB64 += dB64.write(rawB64.subarray(i, i + 1));
    outB64 += dB64.end();
    if (outB64 !== rawB64.toString("base64")) return 41;

    // Split UTF-16LE surrogate pair 1+1+2 bytes ("😀")
    const utf16 = Buffer.from("😀A", "utf16le");
    const d16 = new StringDecoder("utf16le");
    const out16 =
      d16.write(utf16.subarray(0, 1)) +
      d16.write(utf16.subarray(1, 2)) +
      d16.write(utf16.subarray(2, 4)) +
      d16.write(utf16.subarray(4)) +
      d16.end();
    if (out16 !== "😀A") return 43;
  }

  // === 12. ReadableStream O(1) queue & Readable.from sync/thenable/async ===
  {
    const rs = new ReadableStream<number>({
      start(c) {
        for (let i = 0; i < 5000; i++) c.enqueue(i);
        c.close();
      },
    });
    let sum = 0;
    for await (const v of rs) sum += v as number;
    if (sum !== (4999 * 5000) / 2) return 44;

    // Readable.from with promises inside a sync array
    const mixed: unknown[] = [];
    for await (const v of Readable.from([1, Promise.resolve(2), 3])) mixed.push(v);
    if (mixed.join(",") !== "1,2,3") return 45;

    // Readable.from null element errors stream with ERR_STREAM_NULL_VALUES
    let nullErr = "";
    try {
      for await (const _v of Readable.from([1, null, 2])) {
        // consume
      }
    } catch (e: any) {
      nullErr = e?.code ?? "";
    }
    if (nullErr !== "ERR_STREAM_NULL_VALUES") return 46;
  }

  return 42;
}
`;

const nativeEntrySource = `
import process from "node:process";
import { run } from "./parity.ts";
process.exitCode = await run();
`;

test("streams & events parity fixture matches Node", async () => {
  const js = stripTypeScriptTypes(parityFixtureSource);
  const fixture = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): Promise<number> };
  assert.equal(await fixture.run(), 42);
});

test("streams & events parity fixture runs natively under LLDB", () => {
  const osModule = nativeFixtureTarget().name.startsWith("darwin")
    ? runtime + "os-darwin.ts"
    : runtime + "os-linux.ts";
  const binary = prepareHostedFixture(
    nativeEntrySource,
    "node-streams-events-parity",
    [
      ["node:process", runtime + "process.ts"],
      ["./parity.ts", "fixture:streams-events-parity"],
    ],
    [
      parseFixtureModule("fixture:streams-events-parity", parityFixtureSource, [
        ["node:events", runtime + "events.ts"],
        ["node:stream", runtime + "stream.ts"],
        ["node:stream/web", runtime + "stream-web.ts"],
        ["node:buffer", runtime + "buffer.ts"],
        ["node:string_decoder", runtime + "string-decoder.ts"],
        ["node:fs", runtime + "fs.ts"],
        ["node:net", runtime + "net.ts"],
        ["node:http", runtime + "http.ts"],
        ["node:path", runtime + "path.ts"],
        ["node:os", osModule],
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
