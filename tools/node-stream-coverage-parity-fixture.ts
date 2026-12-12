export const m1p8StreamCoverageParitySource = `
import { Buffer } from "node:buffer";
import { argv as streamCoverageArgv } from "node:process";
import { Console } from "node:console";
import { EventEmitter } from "node:events";
import streamDefault, * as streamNs from "node:stream";
import {
  Duplex,
  PassThrough,
  Readable,
  Transform,
  Writable,
  compose,
  destroy,
  duplexPair,
  finished as cbFinished,
  getDefaultHighWaterMark,
  isDestroyed,
  isDisturbed,
  isErrored,
  isReadable,
  isWritable,
  pipeline as cbPipeline,
  promises as streamPromises,
  setDefaultHighWaterMark,
} from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import * as consumers from "node:stream/consumers";
import * as webStreamNs from "node:stream/web";
import {
  CompressionStream,
  DecompressionStream,
  ReadableByteStreamController,
  ReadableStream,
  ReadableStreamBYOBReader,
  ReadableStreamBYOBRequest,
  TextDecoderStream,
  TextEncoderStream,
  TransformStream,
  WritableStream,
} from "node:stream/web";

function nextTickAsync(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function run(mode?: string): Promise<number> {
  const selected = mode ?? (streamCoverageArgv[1] === "m1p8-stream-coverage-parity" ? streamCoverageArgv[2] : undefined);
  if (selected === "from") return runFrom();
  if (selected === "from-spec") return runFromSpec();
  if (selected === "tee") return runTee();
  if (selected === "bytes") return runBytes();
  if (selected === "bytes-tee") return runBytesTee();
  if (selected === "codec") return runCodec();
  if (selected === "compression") return runCompression();
  if (selected === "compression-spec") return runCompressionSpec();
  // === 1. Surface check: public exports present, no pump/pipelineStages leak ===
  {
    const required = [
      "Stream",
      "Readable",
      "Writable",
      "Duplex",
      "Transform",
      "PassThrough",
      "finished",
      "pipeline",
      "compose",
      "duplexPair",
      "addAbortSignal",
      "destroy",
      "isReadable",
      "isWritable",
      "isErrored",
      "isDisturbed",
      "isDestroyed",
      "getDefaultHighWaterMark",
      "setDefaultHighWaterMark",
      "promises",
    ];
    for (const key of required) {
      if (!(key in streamNs)) return 101;
      if (Reflect.get(streamDefault, key) === undefined) return 102;
    }
    if ("pump" in streamNs || "pipelineStages" in streamNs) return 103;
    if (typeof streamPromises.pipeline !== "function") return 104;
    if (typeof streamPromises.finished !== "function") return 105;

    const dynamicWebStreamNs = await import("node:stream/web");
    const webStreamGlobalChecks: readonly [string, unknown][] = [
      ["ReadableStream", globalThis.ReadableStream],
      ["ReadableStreamDefaultReader", globalThis.ReadableStreamDefaultReader],
      [
        "ReadableStreamDefaultController",
        globalThis.ReadableStreamDefaultController,
      ],
      ["ReadableByteStreamController", globalThis.ReadableByteStreamController],
      ["ReadableStreamBYOBReader", globalThis.ReadableStreamBYOBReader],
      ["ReadableStreamBYOBRequest", globalThis.ReadableStreamBYOBRequest],
      ["WritableStream", globalThis.WritableStream],
      ["WritableStreamDefaultWriter", globalThis.WritableStreamDefaultWriter],
      [
        "WritableStreamDefaultController",
        globalThis.WritableStreamDefaultController,
      ],
      ["TransformStream", globalThis.TransformStream],
      [
        "TransformStreamDefaultController",
        globalThis.TransformStreamDefaultController,
      ],
      ["ByteLengthQueuingStrategy", globalThis.ByteLengthQueuingStrategy],
      ["CountQueuingStrategy", globalThis.CountQueuingStrategy],
      ["TextEncoderStream", globalThis.TextEncoderStream],
      ["TextDecoderStream", globalThis.TextDecoderStream],
      ["CompressionStream", globalThis.CompressionStream],
      ["DecompressionStream", globalThis.DecompressionStream],
    ];
    for (const [key, globalValue] of webStreamGlobalChecks) {
      if (typeof globalValue !== "function") return 106;
      if (globalValue !== Reflect.get(webStreamNs, key)) return 108;
      if (globalValue !== Reflect.get(dynamicWebStreamNs, key)) return 109;
    }
  }

  // === 2. Writable synchronous write parity + Console stdout flush ===
  {
    const captured: string[] = [];
    const sink = new Writable({
      write(
        chunk: any,
        _enc: string | undefined,
        cb: (e?: Error | null) => void,
      ): void {
        captured.push(String(chunk));
        cb();
      },
    });
    sink.write("a");
    sink.write("b");
    if (captured.join("") !== "ab") return 201;

    const consoleOut: string[] = [];
    const consoleSink = new Writable({
      write(
        chunk: any,
        _enc: string | undefined,
        cb: (e?: Error | null) => void,
      ): void {
        consoleOut.push(String(chunk));
        cb();
      },
    });
    const customConsole = new Console({ stdout: consoleSink });
    customConsole.log("first");
    customConsole.log("second");
    if (consoleOut.join("") !== "first\\nsecond\\n") return 202;
  }

  // === 3. PassThrough round-trip, backpressure, subclass, callable ===
  {
    const pt = new PassThrough({ highWaterMark: 4 });
    const firstOk = pt.write("123456");
    if (firstOk !== false) return 301;
    pt.end("78");
    const out = await consumers.text(pt);
    if (out !== "12345678") return 302;

    class PrefixPass extends PassThrough {
      constructor() {
        super({ objectMode: true });
      }
      override _transform(
        chunk: any,
        _enc: string | undefined,
        cb: (e?: Error | null, v?: any) => void,
      ): void {
        cb(null, "p:" + String(chunk));
      }
    }
    const sub = new PrefixPass();
    sub.write("x");
    sub.end("y");
    const subOut = await sub.toArray();
    if (subOut.join(",") !== "p:x,p:y") return 303;
  }

  // === 4. pipeline() function stages, generators, Web stages, array form, errors ===
  {
    // S16: async generator middle stage
    const s16Out: string[] = [];
    await pipeline(
      Readable.from(["a", "b"]),
      async function* (source: any, { signal }: any) {
        if (!(signal instanceof AbortSignal)) throw new Error("missing signal");
        for await (const c of source) yield String(c).toUpperCase();
      },
      new Writable({
        objectMode: true,
        write(
        c: any,
        _e: string | undefined,
        cb: (e?: Error | null) => void,
      ): void {
          s16Out.push(String(c));
          cb();
        },
      }),
    );
    if (s16Out.join("|") !== "A|B") return 401;

    // S17: async function final sink returning value
    const s17Val = await pipeline(
      Readable.from(["a", "b"]),
      async function (source: any, { signal }: any) {
        if (!(signal instanceof AbortSignal)) throw new Error("missing signal");
        const out: string[] = [];
        for await (const c of source) out.push(String(c));
        return out.join("|");
      },
    );
    if (s17Val !== "a|b") return 402;

    // Async generator source -> async generator transform -> async function sink
    const chainVal = await streamPromises.pipeline(
      async function* ({ signal }: any) {
        if (!(signal instanceof AbortSignal)) throw new Error("missing src signal");
        yield 1;
        yield 2;
        yield 3;
      },
      async function* (source: any) {
        for await (const n of source) yield (n as number) * 10;
      },
      async function (source: any) {
        let total = 0;
        for await (const n of source) total += n as number;
        return total;
      },
    );
    if (chainVal !== 60) return 403;

    // Callback pipeline with async function sink passes (undefined, val)
    const cbVal = await new Promise<unknown>((resolve, reject) => {
      cbPipeline(
        Readable.from(["x", "y"]),
        async function (source: any) {
          let s = "";
          for await (const c of source) s += String(c);
          return s;
        },
        (err: any, val: unknown) => {
          if (err) reject(err);
          else resolve(val);
        },
      );
    });
    if (cbVal !== "xy") return 404;

    // Array form
    const arrVal = await pipeline([
      Readable.from(["1", "2"]),
      async function (source: any) {
        let s = "";
        for await (const c of source) s += String(c);
        return s;
      },
    ]);
    if (arrVal !== "12") return 405;

    // Web ReadableStream -> TransformStream -> WritableStream in pipeline
    const webOut: string[] = [];
    await pipeline(
      new ReadableStream({
        start(c) {
          c.enqueue("w1");
          c.enqueue("w2");
          c.close();
        },
      }),
      new TransformStream({
        transform(chunk, c) {
          c.enqueue(String(chunk).toUpperCase());
        },
      }),
      new WritableStream({
        write(chunk) {
          webOut.push(String(chunk));
        },
      }),
    );
    if (webOut.join("|") !== "W1|W2") return 406;

    // Early break in middle async generator resolves cleanly
    const earlyOut: string[] = [];
    await pipeline(
      Readable.from(["a", "b", "c"]),
      async function* (source: any) {
        for await (const c of source) {
          yield c;
          break;
        }
      },
      new Writable({
        objectMode: true,
        write(
        c: any,
        _e: string | undefined,
        cb: (e?: Error | null) => void,
      ): void {
          earlyOut.push(String(c));
          cb();
        },
      }),
    );
    if (earlyOut.join(",") !== "a") return 407;

    // Error in middle generator destroys upstream, aborts signal, rejects with Error
    let upstreamDestroyed = false;
    let stageSignalAborted = false;
    const errSrc = new Readable({
      objectMode: true,
      read(): void {
        this.push("a");
        this.push("b");
      },
      destroy(err, cb): void {
        upstreamDestroyed = true;
        cb(err);
      },
    });
    let caughtErr: any = null;
    try {
      await pipeline(
        errSrc,
        async function* (source: any, { signal }: any) {
          signal.addEventListener("abort", () => {
            stageSignalAborted = true;
          });
          for await (const _ of source) {
            throw new Error("stage-boom");
          }
        },
        new Writable({
          objectMode: true,
          write(
        _c: any,
        _e: string | undefined,
        cb: (e?: Error | null) => void,
      ): void {
            cb();
          },
        }),
      );
    } catch (e) {
      caughtErr = e;
    }
    if (!(caughtErr instanceof Error) || caughtErr.message !== "stage-boom")
      return 408;
    if (!upstreamDestroyed || !stageSignalAborted) return 409;

    // External signal aborts pipeline with ABORT_ERR
    const ac = new AbortController();
    let abortedCode = "";
    ac.abort();
    try {
      await pipeline(
        Readable.from(["a"]),
        async function (source: any) {
          for await (const _ of source) {
            // noop
          }
        },
        { signal: ac.signal },
      );
    } catch (e: any) {
      abortedCode = e?.code ?? "";
    }
    if (abortedCode !== "ABORT_ERR") return 410;

    // Invalid stage rejects with ERR_INVALID_ARG_TYPE (never undefined)
    let invalidCode = "";
    try {
      await (pipeline as any)(Readable.from(["a"]), 123);
    } catch (e: any) {
      invalidCode = e?.code ?? "";
    }
    if (invalidCode !== "ERR_INVALID_ARG_TYPE") return 411;
  }

  // === 5. node:stream/consumers ===
  {
    const eur = Buffer.from("€A", "utf8");
    const splitR = Readable.from([eur.subarray(0, 2), eur.subarray(2)]);
    if ((await consumers.text(splitR)) !== "€A") return 501;

    const jsonR = Readable.from(['{"k":', "42}"]);
    const parsed: any = await consumers.json(jsonR);
    if (parsed?.k !== 42) return 502;

    const buf = await consumers.buffer(Readable.from([Buffer.from("hi"), Buffer.from("!")]));
    if (!Buffer.isBuffer(buf) || buf.toString() !== "hi!") return 503;

    const ab = await consumers.arrayBuffer(Readable.from([new Uint8Array([1, 2]), new Uint8Array([3])]));
    const view = new Uint8Array(ab);
    if (view.length !== 3 || view[0] !== 1 || view[2] !== 3) return 504;

    if (typeof (consumers as any).bytes === "function") {
      const b = await (consumers as any).bytes(Readable.from([Buffer.from("ok")]));
      if (!(b instanceof Uint8Array) || b.length !== 2 || b[0] !== 111) return 505;
    }

    const bl = await consumers.blob(Readable.from([Buffer.from("blob"), "data"]));
    if (bl.size !== 8 || (await bl.text()) !== "blobdata") return 506;

    // Works with Web ReadableStream too
    const webR = new ReadableStream({
      start(c) {
        c.enqueue(eur.subarray(0, 1));
        c.enqueue(eur.subarray(1));
        c.close();
      },
    });
    if ((await consumers.text(webR)) !== "€A") return 507;
  }

  // === 6. Readable.prototype.unshift ===
  {
    const r = new Readable({ read() {} });
    r.push("abcdef");
    const first = r.read(2) as Buffer;
    if (first.toString() !== "ab") return 601;
    r.unshift("XY");
    const next = r.read(4) as Buffer;
    if (next.toString() !== "XYcd") return 602;
    const rest = r.read() as Buffer;
    if (rest.toString() !== "ef") return 603;

    // unshift after push(null) before end emitted
    const r2 = new Readable({ read() {} });
    r2.push("a");
    r2.push(null);
    r2.unshift("b");
    let r2Out = "";
    for (let c = r2.read() as Buffer | null; c !== null; c = r2.read() as Buffer | null) {
      r2Out += c.toString();
    }
    if (r2Out !== "ba") return 604;

    // unshift after end emitted (autoDestroy: false) -> ERR_STREAM_UNSHIFT_AFTER_END_EVENT
    const r3 = new Readable({
      autoDestroy: false,
      read() {
        this.push(null);
      },
    });
    r3.resume();
    await new Promise<void>((res) => r3.once("end", res));
    let unshiftErrCode = "";
    r3.on("error", (e: any) => {
      unshiftErrCode = e?.code ?? "";
    });
    r3.unshift("late");
    await nextTickAsync();
    if (unshiftErrCode !== "ERR_STREAM_UNSHIFT_AFTER_END_EVENT") return 605;
  }

  // === 7. construct option & _construct() ordering & error/destroy ===
  {
    // P07: construct defers _write until construct callback
    const log: string[] = [];
    const w = new Writable({
      construct(cb) {
        log.push("construct");
        cb();
      },
      write(
        chunk: any,
        _enc: string | undefined,
        cb: (e?: Error | null) => void,
      ) {
        log.push("write:" + String(chunk));
        cb();
      },
    });
    w.write("a");
    log.push("after-write-call");
    w.end();
    await finished(w);
    if (log.join(",") !== "after-write-call,construct,write:a") return 701;

    // Readable construct defers _read
    const rLog: string[] = [];
    const r = new Readable({
      construct(cb) {
        rLog.push("r-construct");
        setTimeout(() => {
          rLog.push("r-construct-done");
          cb();
        }, 5);
      },
      read() {
        rLog.push("r-read");
        this.push("ok");
        this.push(null);
      },
    });
    rLog.push("r-start");
    const rVal = await consumers.text(r);
    if (rVal !== "ok") return 702;
    if (rLog.join(",") !== "r-start,r-construct,r-construct-done,r-read")
      return 703;

    // construct error destroys stream and fails queued write
    const errLog: string[] = [];
    const wErr = new Writable({
      construct(cb) {
        errLog.push("construct");
        setTimeout(() => {
          errLog.push("construct-err");
          cb(new Error("boom"));
        }, 5);
      },
      write(
        _c: any,
        _e: string | undefined,
        cb: (e?: Error | null) => void,
      ) {
        errLog.push("write");
        cb();
      },
      destroy(err, cb) {
        errLog.push("destroy:" + (err?.message ?? "none"));
        cb(err);
      },
    });
    wErr.on("error", (e: any) => errLog.push("error:" + e.message));
    wErr.on("close", () => errLog.push("close"));
    wErr.write("a", (e: any) => errLog.push("wcb:" + (e?.message ?? "none")));
    await new Promise<void>((res) => wErr.once("close", res));
    if (
      !errLog.includes("construct-err") ||
      !errLog.includes("destroy:boom") ||
      !errLog.includes("error:boom") ||
      errLog.includes("write")
    )
      return 704;

    // destroy() during construct waits for construct to finish before _destroy
    const dLog: string[] = [];
    const rDest = new Readable({
      construct(cb) {
        dLog.push("construct");
        setTimeout(() => {
          dLog.push("construct-done");
          cb();
        }, 5);
      },
      read() {
        dLog.push("read");
        this.push(null);
      },
      destroy(err, cb) {
        dLog.push("destroy:" + (err === null ? "null" : err.message));
        cb(err);
      },
    });
    rDest.destroy();
    await new Promise<void>((res) => rDest.once("close", res));
    if (dLog.join(",") !== "construct,construct-done,destroy:null") return 705;
  }

  // === 8. Readable encoding option, readableEncoding, Writable decodeStrings & writev ===
  {
    const r = new Readable({
      encoding: "utf-8",
      read() {
        this.push(Buffer.from("hello"));
        this.push(null);
      },
    });
    if (r.readableEncoding !== "utf-8") return 801;
    const chunk = r.read();
    if (typeof chunk !== "string" || chunk !== "hello") return 802;

    // S25: setEncoding split utf8 + readableEncoding
    const eur = Buffer.from("€A", "utf8");
    const rSplit = new Readable({ read() {} });
    rSplit.setEncoding("utf8");
    if (rSplit.readableEncoding !== "utf8") return 803;
    const chunks: string[] = [];
    rSplit.on("data", (c: any) => chunks.push(String(c)));
    rSplit.push(eur.subarray(0, 2));
    rSplit.push(eur.subarray(2));
    rSplit.push(null);
    await new Promise<void>((res) => rSplit.once("end", res));
    if (chunks.join("") !== "€A") return 804;

    // P08: writev-only Writable
    const batches: number[] = [];
    const wv = new Writable({
      writev(items, cb) {
        batches.push(items.length);
        cb();
      },
    });
    wv.write("a");
    wv.cork();
    wv.write("b");
    wv.write("c");
    wv.uncork();
    wv.end();
    await finished(wv);
    if (batches.join(",") !== "1,2") return 805;

    // S18: decodeStrings: false preserves string and encoding
    const forms: string[] = [];
    const wd = new Writable({
      decodeStrings: false,
      write(c: any, enc: string, cb: (e?: Error | null) => void) {
        forms.push((Buffer.isBuffer(c) ? "Buffer" : typeof c) + "/" + enc);
        cb();
      },
    });
    wd.write("hi", "utf8");
    wd.write(Buffer.from("yo"));
    wd.end();
    await finished(wd);
    if (forms.join(",") !== "string/utf8,Buffer/buffer") return 806;
  }

  // === 9. Web interop: fromWeb/toWeb on Readable, Writable, Duplex ===
  {
    const webR = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode("hello "));
        c.enqueue(new TextEncoder().encode("web"));
        c.close();
      },
    });
    const nodeR = Readable.fromWeb(webR);
    if ((await consumers.text(nodeR)) !== "hello web") return 901;

    const webR2 = Readable.toWeb(Readable.from(["foo", "bar"]));
    const reader = webR2.getReader();
    const r2Out: string[] = [];
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      r2Out.push(String(step.value));
    }
    if (r2Out.join(",") !== "foo,bar") return 902;

    const webChunks: string[] = [];
    const nodeW = Writable.fromWeb(
      new WritableStream({
        write(c) {
          webChunks.push(String(c));
        },
      }),
      { objectMode: true },
    );
    nodeW.write("a");
    nodeW.end("b");
    await finished(nodeW);
    if (webChunks.join(",") !== "a,b") return 903;

    const nodeChunks: string[] = [];
    const webW = Writable.toWeb(
      new Writable({
        objectMode: true,
        write(
        c: any,
        _e: string | undefined,
        cb: (e?: Error | null) => void,
      ) {
          nodeChunks.push(String(c));
          cb();
        },
      }),
    );
    const writer = webW.getWriter();
    await writer.write("x");
    await writer.write("y");
    await writer.close();
    if (nodeChunks.join(",") !== "x,y") return 904;

    const nodeD = Duplex.fromWeb(
      new TransformStream({
        transform(c, ctrl) {
          ctrl.enqueue(String(c).toUpperCase());
        },
      }),
      { objectMode: true },
    );
    nodeD.write("hi");
    nodeD.end();
    if ((await nodeD.toArray()).join(",") !== "HI") return 905;

    const nodeD2 = new Duplex({
      objectMode: true,
      read() {},
      write(
        c: any,
        _e: string | undefined,
        cb: (e?: Error | null) => void,
      ) {
        this.push((c as number) * 2);
        cb();
      },
      final(cb) {
        this.push(null);
        cb();
      },
    });
    const webPair = Duplex.toWeb(nodeD2);
    const dw = webPair.writable.getWriter();
    const dr = webPair.readable.getReader();
    await dw.write(3);
    await dw.write(4);
    await dw.close();
    const dOut: number[] = [];
    for (;;) {
      const step = await dr.read();
      if (step.done) break;
      dOut.push(step.value as number);
    }
    if (dOut.join(",") !== "6,8") return 906;
  }

  // === 10. Duplex.from, compose, duplexPair ===
  {
    const dStr = Duplex.from("hello");
    if ((await consumers.text(dStr)) !== "hello") return 1001;

    const dProm = Duplex.from(Promise.resolve("promised"));
    if ((await dProm.toArray()).join(",") !== "promised") return 1002;

    const dGen = Duplex.from(async function* (src: any) {
      for await (const x of src) yield String(x).toUpperCase();
    });
    dGen.write("hi");
    dGen.end();
    if ((await dGen.toArray()).join(",") !== "HI") return 1003;

    const c = compose(
      new Transform({
        objectMode: true,
        transform(
          x: any,
          _e: string | undefined,
          cb: (e?: Error | null, v?: any) => void,
        ) {
          cb(null, (x as number) * 2);
        },
      }),
      async function* (src: any) {
        for await (const x of src) yield (x as number) + 1;
      },
    );
    c.write(5);
    c.write(10);
    c.end();
    if ((await c.toArray()).join(",") !== "11,21") return 1004;

    const [sideA, sideB] = duplexPair();
    sideA.write("ping");
    sideA.end();
    sideB.write("pong");
    sideB.end();
    const [gotB, gotA] = await Promise.all([
      consumers.text(sideB),
      consumers.text(sideA),
    ]);
    if (gotB !== "ping" || gotA !== "pong") return 1005;
  }

  // === 11. Predicates, HWM, aborted/didRead, iterator, wrap, destroy ===
  {
    const origBytes = getDefaultHighWaterMark(false);
    const origObj = getDefaultHighWaterMark(true);
    setDefaultHighWaterMark(false, 4096);
    setDefaultHighWaterMark(true, 8);
    const rHwm = new Readable({ read() {} });
    const wHwm = new Writable({ objectMode: true, write(_c, _e, cb) { cb(); } });
    setDefaultHighWaterMark(false, origBytes);
    setDefaultHighWaterMark(true, origObj);
    if (rHwm.readableHighWaterMark !== 4096 || wHwm.writableHighWaterMark !== 8)
      return 1101;

    const r = new Readable({ read() {} });
    const w = new Writable({ write(_c, _e, cb) { cb(); } });
    if (
      isReadable(r) !== true ||
      isReadable(w) !== null ||
      isWritable(w) !== true ||
      isWritable(r) !== null ||
      isErrored(r) !== false ||
      isDisturbed(r) !== false ||
      isDestroyed(r) !== false ||
      isDestroyed({}) !== null
    )
      return 1102;
    if (r.readableDidRead !== false || r.readableAborted !== false) return 1103;
    r.push("z");
    r.read();
    if (r.readableDidRead !== true || isDisturbed(r) !== true) return 1104;

    r.on("error", () => {});
    destroy(r, new Error("boom"));
    await nextTickAsync();
    if (
      r.readableAborted !== true ||
      isErrored(r) !== true ||
      isDestroyed(r) !== true ||
      isReadable(r) !== false
    )
      return 1105;

    w.destroy();
    if (w.writableAborted !== true) return 1106;

    // Web ReadableStream isDisturbed
    const ws = new ReadableStream({
      start(c) {
        c.enqueue("a");
        c.close();
      },
    });
    if (isDisturbed(ws) !== false || isReadable(ws) !== true) return 1107;
    const wr = ws.getReader();
    await wr.read();
    if (isDisturbed(ws) !== true) return 1108;

    // iterator({ destroyOnReturn: false })
    const rIter = Readable.from([1, 2, 3]);
    for await (const x of rIter.iterator({ destroyOnReturn: false })) {
      if (x === 1) break;
    }
    if (rIter.destroyed !== false || rIter.read() !== 2) return 1109;

    // wrap(oldStream)
    const old: any = new EventEmitter();
    old.pause = () => {};
    old.resume = () => {};
    const wrapped = new Readable({ objectMode: true }).wrap(old);
    const wrapOut: number[] = [];
    wrapped.on("data", (c: any) => wrapOut.push(c as number));
    old.emit("data", 10);
    old.emit("data", 20);
    old.emit("end");
    await new Promise<void>((res) => wrapped.once("end", res));
    if (wrapOut.join(",") !== "10,20") return 1110;

    // finished callback with error: false still resolves/reports cleanly
    const rFin = new Readable({ read() { this.push(null); } });
    rFin.resume();
    await new Promise<void>((res, rej) => {
      cbFinished(rFin, { cleanup: true }, (e) => (e ? rej(e) : res()));
    });
  }

  // === 12. Readable iterator helpers ===
  {
    const chain = await Readable.from([1, 2, 3, 4, 5])
      .filter((x: any) => (x as number) % 2 === 1)
      .map((x: any) => (x as number) * 10)
      .drop(1)
      .take(2)
      .toArray();
    if (chain.join(",") !== "30,50") return 1201;

    // map with concurrency > 1 preserves order
    const conc = await Readable.from([1, 2, 3, 4])
      .map(
        async (x: any) => {
          await new Promise((r) => setTimeout(r, (5 - (x as number)) * 2));
          return (x as number) * 2;
        },
        { concurrency: 3 },
      )
      .toArray();
    if (conc.join(",") !== "2,4,6,8") return 1202;

    const flat = await Readable.from([1, 2])
      .flatMap((x: any) => [x, (x as number) * 10])
      .toArray();
    if (flat.join(",") !== "1,10,2,20") return 1203;

    const sumInit = await Readable.from([1, 2, 3]).reduce(
      (a: any, b: any) => (a as number) + (b as number),
      10,
    );
    const sumNoInit = await Readable.from([1, 2, 3]).reduce(
      (a: any, b: any) => (a as number) + (b as number),
    );
    if (sumInit !== 16 || sumNoInit !== 6) return 1204;

    const emptyWithUndef = await Readable.from([]).reduce(
      (a: any, b: any) => (a as number) + (b as number),
      undefined,
    );
    if (emptyWithUndef !== undefined) return 1205;

    let reduceErrCode = "";
    try {
      await Readable.from([]).reduce(
        (a: any, b: any) => (a as number) + (b as number),
      );
    } catch (e: any) {
      reduceErrCode = e?.code ?? "";
    }
    if (reduceErrCode !== "ERR_MISSING_ARGS") return 1206;

    if ((await Readable.from([1, 2, 3]).some((x: any) => x === 2)) !== true)
      return 1207;
    if ((await Readable.from([1, 2, 3]).every((x: any) => (x as number) < 5)) !== true)
      return 1208;
    if ((await Readable.from([1, 2, 3]).find((x: any) => (x as number) > 1)) !== 2)
      return 1209;

    const fe: number[] = [];
    await Readable.from([7, 8]).forEach((x: any) => {
      fe.push(x as number);
    });
    if (fe.join(",") !== "7,8") return 1210;
  }

  return 42;
}

function check(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected rejection");
}

async function runFrom(): Promise<number> {
  check(typeof ReadableStream.from === "function", "ReadableStream.from is missing");
  const sync = ReadableStream.from([Promise.resolve(1), undefined]).getReader();
  check((await sync.read()).value === 1, "sync iterator promise was not adopted");
  const undefinedChunk = await sync.read();
  check(!undefinedChunk.done && undefinedChunk.value === undefined, "lost undefined chunk");
  check((await sync.read()).done, "sync iterator did not close the stream");

  let gets = 0;
  let pulls = 0;
  let reason: unknown;
  const iterator = {
    get next() {
      gets++;
      return function () {
        pulls++;
        return Promise.resolve({ done: false, value: pulls });
      };
    },
    return(value: unknown) {
      check(this === iterator, "return receiver");
      reason = value;
      return Promise.resolve({ done: true });
    },
  };
  const source = {
    [Symbol.asyncIterator]() {
      check(this === source, "async iterator receiver");
      return iterator;
    },
    [Symbol.iterator]() {
      throw new Error("sync iterator used despite async iterator");
    },
  };
  const stream = ReadableStream.from(source);
  await nextTickAsync();
  check(gets === 1 && pulls === 0, "iterator acquisition or lazy pulling");
  const reader = stream.getReader();
  const first = reader.read();
  const second = reader.read();
  check((await first).value === 1 && (await second).value === 2, "async iterator ordering");
  await reader.cancel(source);
  check(reason === source && pulls === 2 && gets === 1, "iterator cancellation");
  check((await reader.read()).done, "cancel did not close stream");

  let invalid: unknown;
  try { ReadableStream.from({}); } catch (error) { invalid = error; }
  check(invalid instanceof TypeError, "non-iterable accepted");
  const malformed = ReadableStream.from({
    [Symbol.asyncIterator]() {
      return { next: () => Promise.resolve(0) };
    },
  }).getReader();
  check((await rejection(malformed.read())) instanceof TypeError, "non-object next result");
  const failure = new Error("next failed");
  const failed = ReadableStream.from({
    [Symbol.iterator]() { return { next() { throw failure; } }; },
  }).getReader();
  check(await rejection(failed.read()) === failure, "iterator error identity");
  check(await rejection(failed.closed) === failure, "iterator error did not close reader");
  const badReturn = ReadableStream.from({
    [Symbol.asyncIterator]() {
      return { next: () => Promise.resolve({ done: true }), return: () => 0 };
    },
  });
  check(
    (await rejection(badReturn.cancel())) instanceof TypeError,
    "non-object return result",
  );
  return 42;
}

async function runFromSpec(): Promise<number> {
  let pulls = 0;
  const stream = ReadableStream.from({
    [Symbol.asyncIterator]() {
      return {
        next() {
          pulls++;
          if (pulls <= 2)
            return Promise.resolve({ done: false, value: Promise.resolve(pulls) });
          return Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  });
  const reader = stream.getReader();
  const first = reader.read();
  const second = reader.read();
  check((await first).value === 1 && (await second).value === 2, "async iterator promise was not adopted");
  check((await reader.read()).done, "async iterator promise stream did not close");

  const chunkError = new Error("rejected async chunk");
  const failing = ReadableStream.from({
    [Symbol.asyncIterator]() {
      return {
        next() {
          return Promise.resolve({ done: false, value: Promise.reject(chunkError) });
        },
      };
    },
  }).getReader();
  check(await rejection(failing.read()) === chunkError, "rejected async chunk error identity");
  check(await rejection(failing.closed) === chunkError, "rejected async chunk did not close reader");

  const badSyncReturn = ReadableStream.from({
    [Symbol.iterator]() {
      return { next: () => ({ done: true }), return: () => 0 };
    },
  });
  check(
    (await rejection(badSyncReturn.cancel())) instanceof TypeError,
    "non-object sync return result",
  );
  return 42;
}

async function runTee(): Promise<number> {
  check(typeof ReadableStream.prototype.tee === "function", "ReadableStream.tee is missing");
  const object = { id: 1 };
  const source = new ReadableStream({
    start(controller) {
      controller.enqueue(object);
      controller.enqueue(2);
      controller.enqueue(undefined);
      controller.close();
    },
  });
  const branches = source.tee();
  check(source.locked, "tee did not lock source");
  let lockedError: unknown;
  try { source.tee(); } catch (error) { lockedError = error; }
  check(lockedError instanceof TypeError, "tee accepted a locked source");
  for (const branch of branches) {
    const reader = branch.getReader();
    const first = reader.read();
    const second = reader.read();
    const third = reader.read();
    check((await first).value === object, "branch lost reference identity");
    check((await second).value === 2, "branch lost chunk ordering");
    check(!(await third).done && (await third).value === undefined, "branch lost undefined chunk");
    check((await reader.read()).done, "branch did not close");
  }
  check(source.locked, "tee released the source lock at EOF");

  let cancelCount = 0;
  let reasons: unknown;
  const cancelFailure = new Error("cancel failed");
  const cancelSource = new ReadableStream({
    cancel(reason) {
      cancelCount++;
      reasons = reason;
      throw cancelFailure;
    },
  });
  const canceled = cancelSource.tee();
  let settled = false;
  const secondCancel = canceled[1].cancel("right");
  void secondCancel.then(() => { settled = true; }, () => { settled = true; });
  await nextTickAsync();
  check(!settled && cancelCount === 0, "one branch canceled the source");
  const firstCancel = canceled[0].cancel("left");
  check(await rejection(firstCancel) === cancelFailure, "left cancellation error");
  check(await rejection(secondCancel) === cancelFailure, "right cancellation error");
  check(cancelCount === 1 && Array.isArray(reasons) && reasons.join(",") === "left,right",
    "tee canceled with incorrect reasons");

  let controller: any;
  const upstreamError = new Error("upstream error");
  const errorSource = new ReadableStream({ start(value) { controller = value; } });
  const errored = errorSource.tee();
  const surviving = errored[1].getReader();
  const cancel = errored[0].cancel();
  controller.enqueue(1);
  await nextTickAsync();
  controller.error(upstreamError);
  await cancel;
  check(await rejection(surviving.closed) === upstreamError, "idle branch missed source error");
  check(await rejection(surviving.read()) === upstreamError, "error left queued chunks");

  const single = new ReadableStream({ start(value) { value.enqueue(5); value.close(); } }).tee();
  const abandoned = single[1].cancel();
  const left = single[0].getReader();
  check((await left.read()).value === 5 && (await left.read()).done, "left branch lost EOF");
  await abandoned;
  return 42;
}

async function runBytes(): Promise<number> {
  // 1. Exports & illegal constructors
  check(typeof ReadableByteStreamController === "function", "ReadableByteStreamController missing");
  check(typeof ReadableStreamBYOBReader === "function", "ReadableStreamBYOBReader missing");
  check(typeof ReadableStreamBYOBRequest === "function", "ReadableStreamBYOBRequest missing");
  check("ReadableByteStreamController" in webStreamNs, "namespace missing ReadableByteStreamController");
  check("ReadableStreamBYOBReader" in webStreamNs, "namespace missing ReadableStreamBYOBReader");
  check("ReadableStreamBYOBRequest" in webStreamNs, "namespace missing ReadableStreamBYOBRequest");

  let illegalCtrlErr: unknown;
  try { new (ReadableByteStreamController as any)(); } catch (e) { illegalCtrlErr = e; }
  check(illegalCtrlErr instanceof TypeError, "direct ReadableByteStreamController should throw TypeError");

  let illegalReqErr: unknown;
  try { new (ReadableStreamBYOBRequest as any)(); } catch (e) { illegalReqErr = e; }
  check(illegalReqErr instanceof TypeError, "direct ReadableStreamBYOBRequest should throw TypeError");

  // strategy.size is forbidden for byte streams
  let sizeErr: unknown;
  try { new ReadableStream({ type: "bytes" }, { size: () => 1 } as any); } catch (e) { sizeErr = e; }
  check(sizeErr instanceof RangeError, "byte stream with strategy.size should throw RangeError");

  // autoAllocateChunkSize: 0 throws TypeError
  let autoAllocErr: unknown;
  try { new ReadableStream({ type: "bytes", autoAllocateChunkSize: 0 }); } catch (e) { autoAllocErr = e; }
  check(autoAllocErr instanceof TypeError, "autoAllocateChunkSize: 0 should throw TypeError");

  // BYOB reader on default stream throws TypeError
  const defaultStream = new ReadableStream();
  let byobOnDefaultErr: unknown;
  try { defaultStream.getReader({ mode: "byob" }); } catch (e) { byobOnDefaultErr = e; }
  check(byobOnDefaultErr instanceof TypeError, "getReader(byob) on default stream should throw TypeError");

  let byobCtorErr: unknown;
  try { new ReadableStreamBYOBReader(defaultStream as any); } catch (e) { byobCtorErr = e; }
  check(byobCtorErr instanceof TypeError, "new ReadableStreamBYOBReader(default) should throw TypeError");

  // Default HWM for byte streams is 0
  let initialDesired: number | null = -1;
  let customDesired: number | null = -1;
  new ReadableStream({
    type: "bytes",
    start(c) {
      check(c instanceof ReadableByteStreamController, "controller instanceof ReadableByteStreamController");
      initialDesired = c.desiredSize;
    },
  });
  new ReadableStream(
    {
      type: "bytes",
      start(c) { customDesired = c.desiredSize; },
    },
    { highWaterMark: 16 },
  );
  check(initialDesired === 0, "default byte stream desiredSize should be 0");
  check(customDesired === 16, "custom byte stream desiredSize should be 16");

  // 2. Default reader + enqueue + detached buffer transfer semantics
  {
    const backing = new Uint8Array([10, 20, 30, 40, 50]);
    const slice = backing.subarray(1, 4); // [20, 30, 40]
    const stream = new ReadableStream({
      type: "bytes",
      start(c) {
        c.enqueue(slice);
        check((backing.buffer as any).detached === true, "enqueue must detach chunk.buffer");
        check(slice.byteLength === 0, "detached view must have byteLength 0");
        c.close();
      },
    });
    const reader = stream.getReader();
    const r1 = await reader.read();
    check(!r1.done && r1.value instanceof Uint8Array, "default read from byte stream");
    check(r1.value.byteOffset === 1 && r1.value.byteLength === 3, "preserved byteOffset/byteLength");
    check(r1.value[0] === 20 && r1.value[1] === 30 && r1.value[2] === 40, "correct slice bytes");
    const r2 = await reader.read();
    check(r2.done && r2.value === undefined, "EOF after queued byte chunk");
  }

  // 3. BYOB reader + byobRequest.respond() + buffer transfer
  {
    let step = 0;
    const stream = new ReadableStream({
      type: "bytes",
      pull(c) {
        const req = c.byobRequest;
        check(req instanceof ReadableStreamBYOBRequest, "byobRequest instanceof ReadableStreamBYOBRequest");
        check(req !== null && req.view instanceof Uint8Array, "byobRequest.view is Uint8Array");
        if (step === 0) {
          step++;
          req!.view![0] = 65;
          req!.view![1] = 66;
          req!.view![2] = 67;
          req!.respond(3);
          check(req!.view === null, "byobRequest invalidated after respond");
          let reuseErr: unknown;
          try { req!.respond(1); } catch (e) { reuseErr = e; }
          check(reuseErr instanceof TypeError, "reusing invalidated byobRequest throws TypeError");
        } else {
          c.close();
          req!.respond(0);
        }
      },
    });
    const reader = stream.getReader({ mode: "byob" });
    check(reader instanceof ReadableStreamBYOBReader, "reader instanceof ReadableStreamBYOBReader");
    const buf = new ArrayBuffer(8);
    const view = new Uint8Array(buf, 2, 4);
    const read1 = reader.read(view);
    check((buf as any).detached === true, "byob read must detach caller buffer immediately");
    const res1 = await read1;
    check(!res1.done && res1.value instanceof Uint8Array, "byob result is Uint8Array");
    check(res1.value.byteOffset === 2 && res1.value.byteLength === 3, "byob offset & written length");
    check(res1.value[0] === 65 && res1.value[1] === 66 && res1.value[2] === 67, "byob written bytes");
    check(res1.value.buffer.byteLength === 8, "byob preserved backing buffer byteLength");

    // Second read hits close + respond(0)
    const view2 = new Uint8Array(res1.value.buffer, 2, 4);
    const res2 = await reader.read(view2);
    check(res2.done === true && res2.value instanceof Uint8Array, "byob EOF returns view");
    check(res2.value.byteLength === 0 && res2.value.byteOffset === 2, "byob EOF empty view offset");

    // Reading from already-closed byte stream detaches buffer and returns empty view
    const closedBuf = new ArrayBuffer(4);
    const closedRes = await reader.read(new DataView(closedBuf, 1, 2));
    check((closedBuf as any).detached === true, "read on closed stream detaches buffer");
    check(closedRes.done === true && closedRes.value instanceof DataView, "closed read preserves DataView");
    check(closedRes.value.byteOffset === 1 && closedRes.value.byteLength === 0, "closed DataView empty");
  }

  // 4. Multi-byte element view (Uint16Array) + remainder byte + min option
  {
    const stream = new ReadableStream({
      type: "bytes",
      start(c) {
        c.enqueue(new Uint8Array([1, 0, 2])); // 3 bytes
        c.enqueue(new Uint8Array([0, 3, 0])); // 3 more bytes -> total 6 bytes = 3 uint16s
        c.close();
      },
    });
    const reader = stream.getReader({ mode: "byob" });
    const first = await reader.read(new Uint16Array(1));
    check(!first.done && first.value instanceof Uint16Array && first.value.length === 1, "uint16 first read");
    check(first.value[0] === 1, "uint16 first element");
    const second = await reader.read(new Uint16Array(2), { min: 2 });
    check(!second.done && second.value instanceof Uint16Array && second.value.length === 2, "uint16 min:2 read");
    check(second.value[0] === 2 && second.value[1] === 3, "uint16 min:2 elements");
    const end = await reader.read(new Uint16Array(1));
    check(end.done && end.value instanceof Uint16Array && end.value.length === 0, "uint16 EOF");
  }

  // 5. Partial element remainder from respond() on Uint16Array
  {
    let pullCount = 0;
    const stream = new ReadableStream({
      type: "bytes",
      pull(c) {
        pullCount++;
        const req = c.byobRequest!;
        if (pullCount === 1) {
          req.view![0] = 7;
          req.view![1] = 0;
          req.view![2] = 9; // 1 extra remainder byte
          req.respond(3);
        } else if (pullCount === 2) {
          req.view![0] = 0; // completes second uint16 = 9
          req.respond(1);
        } else {
          c.close();
          req.respond(0);
        }
      },
    });
    const reader = stream.getReader({ mode: "byob" });
    const r1 = await reader.read(new Uint16Array(2));
    check(!r1.done && r1.value.length === 1 && r1.value[0] === 7, "respond remainder commits aligned elements");
    const r2 = await reader.read(new Uint16Array(1));
    check(!r2.done && r2.value.length === 1 && r2.value[0] === 9, "remainder byte carried to next read");
  }

  // 6. respondWithNewView()
  {
    const stream = new ReadableStream({
      type: "bytes",
      pull(c) {
        const req = c.byobRequest!;
        const replacement = new Uint8Array(new ArrayBuffer(req.view!.buffer.byteLength), req.view!.byteOffset, 2);
        replacement[0] = 99;
        replacement[1] = 100;
        req.respondWithNewView(replacement);
        check((replacement.buffer as any).detached === true, "respondWithNewView detaches replacement buffer");
      },
    });
    const reader = stream.getReader({ mode: "byob" });
    const res = await reader.read(new Uint8Array(new ArrayBuffer(6), 1, 4));
    check(!res.done && res.value.byteOffset === 1 && res.value.byteLength === 2, "respondWithNewView shape");
    check(res.value[0] === 99 && res.value[1] === 100, "respondWithNewView data");
  }

  // 7. autoAllocateChunkSize with default reader
  {
    let sawSize = -1;
    let pulls = 0;
    const stream = new ReadableStream({
      type: "bytes",
      autoAllocateChunkSize: 8,
      pull(c) {
        pulls++;
        const req = c.byobRequest;
        check(req !== null && req.view !== null, "autoAllocateChunkSize creates byobRequest for default reader");
        if (pulls === 1) {
          sawSize = req!.view!.byteLength;
          req!.view![0] = 42;
          req!.view![1] = 43;
          req!.respond(2);
        } else {
          c.close();
        }
      },
    });
    const reader = stream.getReader();
    const r1 = await reader.read();
    check(sawSize === 8, "autoAllocateChunkSize allocated 8 bytes");
    check(!r1.done && r1.value.byteLength === 2 && r1.value[0] === 42 && r1.value[1] === 43, "autoAllocate bytes");
    const r2 = await reader.read();
    check(r2.done === true && r2.value === undefined, "autoAllocate EOF");
  }

  // 8. Release lock while byobRequest in flight preserves responded bytes in queue
  {
    let savedCtrl!: ReadableByteStreamController;
    const stream = new ReadableStream({
      type: "bytes",
      pull(c) {
        savedCtrl = c;
      },
    });
    const byob = stream.getReader({ mode: "byob" });
    const pending = byob.read(new Uint8Array(4));
    await nextTickAsync();
    byob.releaseLock();
    check((await rejection(pending)) instanceof TypeError, "releaseLock rejects pending BYOB read");
    // Now source responds to the orphaned byobRequest
    const req = savedCtrl.byobRequest!;
    req.view![0] = 77;
    req.view![1] = 88;
    req.respond(2);
    // Next reader (default) receives the queued bytes!
    const def = stream.getReader();
    const got = await def.read();
    check(!got.done && got.value.byteLength === 2 && got.value[0] === 77 && got.value[1] === 88,
      "orphaned byobRequest bytes queued for next reader");
  }

  // 9. Error, cancel, and validation edge cases
  {
    // Cancel resolves pending BYOB read with { done: true, value: undefined }
    let cancelReason: unknown;
    const cancelStream = new ReadableStream({
      type: "bytes",
      pull() {},
      cancel(r) { cancelReason = r; },
    });
    const cr = cancelStream.getReader({ mode: "byob" });
    const pendingRead = cr.read(new Uint8Array(4));
    await cr.cancel("stop-now");
    const cancelRes = await pendingRead;
    check(cancelRes.done === true && cancelRes.value === undefined, "cancel resolves pending BYOB read");
    check(cancelReason === "stop-now", "cancel reason forwarded");
    await cr.closed;

    // Controller error rejects pending BYOB read and closed
    let errCtrl!: ReadableByteStreamController;
    const boom = new Error("byte-boom");
    const errStream = new ReadableStream({
      type: "bytes",
      start(c) { errCtrl = c; },
    });
    const er = errStream.getReader({ mode: "byob" });
    const errRead = er.read(new Uint8Array(4));
    errCtrl.error(boom);
    check(await rejection(errRead) === boom, "controller.error rejects BYOB read");
    check(await rejection(er.closed) === boom, "controller.error rejects closed");

    // Validation rejections on byobReader.read
    const valStream = new ReadableStream({ type: "bytes" });
    const vr = valStream.getReader({ mode: "byob" });
    check((await rejection(vr.read(new Uint8Array(0)))) instanceof TypeError, "0-byte view rejected");
    check((await rejection(vr.read({} as any))) instanceof TypeError, "non-view rejected");
    const detachedBuf = new ArrayBuffer(4);
    const detachedView = new Uint8Array(detachedBuf);
    (detachedBuf as any).transfer();
    check((await rejection(vr.read(detachedView))) instanceof TypeError, "detached view rejected");
    check((await rejection(vr.read(new Uint8Array(4), { min: 0 }))) instanceof TypeError, "min:0 rejected");
    check((await rejection(vr.read(new Uint8Array(4), { min: 5 }))) instanceof RangeError, "min>len rejected");
  }

  return 42;
}

async function runBytesTee(): Promise<number> {
  // 1. Byte stream tee: branch1 default reader, branch2 BYOB reader, cloned buffers
  {
    const src = new ReadableStream({
      type: "bytes",
      start(c) {
        c.enqueue(new Uint8Array([1, 2, 3, 4]));
        c.enqueue(new Uint8Array([5, 6]));
        c.close();
      },
    });
    const [b1, b2] = src.tee();
    const r1 = b1.getReader();
    const r2 = b2.getReader({ mode: "byob" });

    const c1 = await r1.read();
    check(!c1.done && c1.value.join(",") === "1,2,3,4", "tee branch1 default chunk1");
    // Mutate branch1 buffer to verify branch2 received an independent clone
    c1.value[0] = 255;

    const c2 = await r2.read(new Uint8Array(4));
    check(!c2.done && c2.value.join(",") === "1,2,3,4", "tee branch2 BYOB chunk1 isolated from mutation");

    const c1b = await r1.read();
    check(!c1b.done && c1b.value.join(",") === "5,6", "tee branch1 chunk2");
    const c1e = await r1.read();
    check(c1e.done, "tee branch1 EOF");

    const c2b = await r2.read(new Uint8Array(4));
    check(!c2b.done && c2b.value.join(",") === "5,6", "tee branch2 BYOB chunk2");
    const c2e = await r2.read(new Uint8Array(4));
    check(c2e.done && c2e.value.byteLength === 0, "tee branch2 BYOB EOF");
  }

  // 2. Byte stream tee: BYOB pull-through on branch1 while branch2 reads via default
  {
    let pulls = 0;
    const src = new ReadableStream({
      type: "bytes",
      pull(c) {
        pulls++;
        if (pulls === 1) {
          const req = c.byobRequest;
          if (req !== null && req.view !== null) {
            req.view[0] = 11;
            req.view[1] = 22;
            req.respond(2);
          } else {
            c.enqueue(new Uint8Array([11, 22]));
          }
        } else {
          c.close();
          if (c.byobRequest !== null) c.byobRequest.respond(0);
        }
      },
    });
    const [b1, b2] = src.tee();
    const r1 = b1.getReader({ mode: "byob" });
    const r2 = b2.getReader();
    const res1 = await r1.read(new Uint8Array(2));
    check(!res1.done && res1.value[0] === 11 && res1.value[1] === 22, "tee BYOB pull branch1");
    const res2 = await r2.read();
    check(!res2.done && res2.value[0] === 11 && res2.value[1] === 22, "tee BYOB pull branch2");
    const eof1 = await r1.read(new Uint8Array(2));
    check(eof1.done && eof1.value.byteLength === 0, "tee BYOB pull branch1 EOF");
    const eof2 = await r2.read();
    check(eof2.done, "tee BYOB pull branch2 EOF");
  }

  // 3. Byte stream tee cancel & error propagation
  {
    let reasons: unknown;
    const cancelSrc = new ReadableStream({
      type: "bytes",
      cancel(r) { reasons = r; },
    });
    const [cb1, cb2] = cancelSrc.tee();
    const p1 = cb1.cancel("r1");
    const p2 = cb2.cancel("r2");
    await Promise.all([p1, p2]);
    check(Array.isArray(reasons) && reasons.join(",") === "r1,r2", "byte tee cancel reasons");

    let ctrl!: ReadableByteStreamController;
    const err = new Error("byte-tee-err");
    const errSrc = new ReadableStream({
      type: "bytes",
      start(c) { ctrl = c; },
    });
    const [eb1, eb2] = errSrc.tee();
    const er1 = eb1.getReader({ mode: "byob" });
    const er2 = eb2.getReader();
    ctrl.error(err);
    check(await rejection(er1.closed) === err, "byte tee error branch1");
    check(await rejection(er2.closed) === err, "byte tee error branch2");
  }

  return 42;
}

async function collectStream<T>(stream: ReadableStream<T>): Promise<T[]> {
  const out: T[] = [];
  const reader = stream.getReader();
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    out.push(next.value);
  }
  return out;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function runCodec(): Promise<number> {
  const check = (cond: boolean, label: string): void => {
    if (!cond) throw new Error("codec parity failed: " + label);
  };
  const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
    try {
      await promise;
      return undefined;
    } catch (error) {
      return error;
    }
  };

  // 1. Surface check
  check(typeof webStreamNs.TextEncoderStream === "function", "TextEncoderStream export");
  check(typeof webStreamNs.TextDecoderStream === "function", "TextDecoderStream export");
  check(typeof webStreamNs.CompressionStream === "function", "CompressionStream export");
  check(typeof webStreamNs.DecompressionStream === "function", "DecompressionStream export");
  const webDefault = (webStreamNs as any).default;
  check(webDefault.TextEncoderStream === TextEncoderStream, "default TextEncoderStream");
  check(webDefault.TextDecoderStream === TextDecoderStream, "default TextDecoderStream");
  check(webDefault.CompressionStream === CompressionStream, "default CompressionStream");
  check(webDefault.DecompressionStream === DecompressionStream, "default DecompressionStream");

  // 2. TextEncoderStream basics & split surrogates
  {
    const tes = new TextEncoderStream();
    check(tes.encoding === "utf-8", "TextEncoderStream encoding");
    check(tes.readable instanceof ReadableStream, "TextEncoderStream readable");
    check(tes.writable instanceof WritableStream, "TextEncoderStream writable");

    const w = tes.writable.getWriter();
    const collected = collectStream(tes.readable);
    await w.write("");
    await w.write("\\uD83D");
    await w.write(""); // empty chunk must not flush pending high surrogate
    await w.write("\\uDE00");
    await w.write("A\\uD83D");
    await w.write("B");
    await w.write("\\uDE00");
    await w.write(123 as any);
    await w.close();
    const chunks = await collected;
    check(chunks.every((c) => c instanceof Uint8Array && !Buffer.isBuffer(c)), "TES plain Uint8Array");
    const hex = Buffer.from(concatBytes(chunks)).toString("hex");
    // 😀 (f09f9880) + A (41) + U+FFFD (efbfbd) + B (42) + U+FFFD (efbfbd) + 123 (313233)
    check(hex === "f09f988041efbfbd42efbfbd313233", "TES split surrogate hex: " + hex);
  }

  // 3. TextEncoderStream lone high surrogate on flush and consecutive high surrogates
  {
    const tes = new TextEncoderStream();
    const w = tes.writable.getWriter();
    const collected = collectStream(tes.readable);
    await w.write("\\uD83D");
    await w.write("\\uD83D");
    await w.close();
    const hex = Buffer.from(concatBytes(await collected)).toString("hex");
    check(hex === "efbfbdefbfbd", "TES consecutive high surrogates flush: " + hex);
  }

  // 4. TextEncoderStream throwing toString errors both sides
  {
    const tes = new TextEncoderStream();
    const w = tes.writable.getWriter();
    const r = collectStream(tes.readable).catch((e) => e);
    const wErr = await rejection(
      w.write({
        toString() {
          throw new TypeError("bad-string");
        },
      } as any),
    );
    const rErr = await r;
    check(wErr instanceof TypeError && rErr instanceof TypeError, "TES throwing toString errors stream");
  }

  // 5. TextDecoderStream properties, validation, split UTF-8, BOM
  {
    const def = new TextDecoderStream();
    check(def.encoding === "utf-8", "TDS default encoding");
    check(def.fatal === false, "TDS default fatal");
    check(def.ignoreBOM === false, "TDS default ignoreBOM");

    const custom = new TextDecoderStream("UTF8", { fatal: true, ignoreBOM: true });
    check(custom.encoding === "utf-8", "TDS normalized encoding");
    check(custom.fatal === true, "TDS fatal true");
    check(custom.ignoreBOM === true, "TDS ignoreBOM true");

    let badLabelErr: unknown;
    try {
      new TextDecoderStream("definitely-not-an-encoding");
    } catch (e) {
      badLabelErr = e;
    }
    check(
      badLabelErr instanceof RangeError &&
        Reflect.get(badLabelErr, "code") === "ERR_ENCODING_NOT_SUPPORTED",
      "TDS invalid label RangeError",
    );

    // Split BOM + multi-byte UTF-8 byte-by-byte + trailing BOM preserved
    const tds = new TextDecoderStream();
    const w = tds.writable.getWriter();
    const collected = collectStream(tds.readable);
    const bytes = new Uint8Array([
      0xef, 0xbb, 0xbf, // leading BOM (stripped)
      0xc3, 0xa9,       // é
      0xe2, 0x82, 0xac, // €
      0xf0, 0x9f, 0x98, 0x80, // 😀
      0xef, 0xbb, 0xbf, // second BOM (preserved)
    ]);
    await w.write(new Uint8Array(0));
    for (let i = 0; i < bytes.length; i++) {
      await w.write(bytes.subarray(i, i + 1));
    }
    await w.close();
    const chunks = await collected;
    check(chunks.every((c) => c.length > 0), "TDS skips empty chunks");
    check(chunks.join("") === "é€😀\\uFEFF", "TDS split BOM+multibyte: " + chunks.join(""));

    // ignoreBOM: true preserves leading BOM
    const keepBom = new TextDecoderStream("utf-8", { ignoreBOM: true });
    const kw = keepBom.writable.getWriter();
    const kc = collectStream(keepBom.readable);
    await kw.write(new Uint8Array([0xef]));
    await kw.write(new Uint8Array([0xbb, 0xbf, 0x68, 0x69]));
    await kw.close();
    check((await kc).join("") === "\\uFEFFhi", "TDS ignoreBOM preserves BOM");
  }

  // 6. TextDecoderStream fatal: false vs fatal: true
  {
    const nonFatal = new TextDecoderStream("utf-8", { fatal: false });
    const nw = nonFatal.writable.getWriter();
    const nc = collectStream(nonFatal.readable);
    await nw.write(new Uint8Array([0x61, 0xff, 0x62]));
    await nw.write(new Uint8Array([0xf0, 0x9f])); // truncated at EOF
    await nw.close();
    check((await nc).join("") === "a\\uFFFDb\\uFFFD", "TDS non-fatal replacement");

    const fatalMid = new TextDecoderStream("utf-8", { fatal: true });
    const fmw = fatalMid.writable.getWriter();
    const fmc = collectStream(fatalMid.readable).catch((e) => e);
    const fmWriteErr = await rejection(fmw.write(new Uint8Array([0x61, 0xff, 0x62])));
    const fmReadErr = await fmc;
    check(
      fmWriteErr instanceof TypeError &&
        Reflect.get(fmWriteErr, "code") === "ERR_ENCODING_INVALID_ENCODED_DATA" &&
        fmReadErr instanceof TypeError,
      "TDS fatal mid-stream error",
    );

    const fatalFlush = new TextDecoderStream("utf-8", { fatal: true });
    const ffw = fatalFlush.writable.getWriter();
    const ffc = collectStream(fatalFlush.readable).catch((e) => e);
    await ffw.write(new Uint8Array([0xf0, 0x9f]));
    const ffCloseErr = await rejection(ffw.close());
    const ffReadErr = await ffc;
    check(
      ffCloseErr instanceof TypeError &&
        Reflect.get(ffCloseErr, "code") === "ERR_ENCODING_INVALID_ENCODED_DATA" &&
        ffReadErr instanceof TypeError,
      "TDS fatal flush error",
    );
  }

  // 7. TextDecoderStream buffer view types, non-buffer rejection, UTF-16LE, pipeThrough
  {
    const backing = new Uint8Array([0, 0x68, 0x69, 0]).buffer;
    const tds = new TextDecoderStream();
    const w = tds.writable.getWriter();
    const c = collectStream(tds.readable);
    await w.write(new DataView(backing, 1, 2));
    await w.write(new Uint8Array([0x21]).buffer);
    await w.close();
    check((await c).join("") === "hi!", "TDS DataView and ArrayBuffer");

    const bad = new TextDecoderStream();
    const bw = bad.writable.getWriter();
    const bc = collectStream(bad.readable).catch((e) => e);
    const bWriteErr = await rejection(bw.write("not-bytes" as any));
    const bReadErr = await bc;
    check(bWriteErr instanceof TypeError && bReadErr instanceof TypeError, "TDS rejects string");

    const badUndef = new TextDecoderStream();
    const buw = badUndef.writable.getWriter();
    const buc = collectStream(badUndef.readable).catch((e) => e);
    const buWriteErr = await rejection(buw.write(undefined as any));
    const buReadErr = await buc;
    check(buWriteErr instanceof TypeError && buReadErr instanceof TypeError, "TDS rejects undefined");

    // UTF-16LE split across odd byte boundary
    const u16 = new TextDecoderStream("utf-16le");
    const u16w = u16.writable.getWriter();
    const u16c = collectStream(u16.readable);
    await u16w.write(new Uint8Array([0x41]));
    await u16w.write(new Uint8Array([0x00, 0x42, 0x00]));
    await u16w.close();
    check((await u16c).join("") === "AB", "TDS utf-16le split");

    // pipeThrough round-trip
    const piped = new ReadableStream<string>({
      start(ctrl) {
        ctrl.enqueue("hello \\uD83D");
        ctrl.enqueue("\\uDE80 world");
        ctrl.close();
      },
    })
      .pipeThrough(new TextEncoderStream())
      .pipeThrough(new TextDecoderStream());
    check((await collectStream(piped)).join("") === "hello 🚀 world", "pipeThrough codec round-trip");
  }

  return 42;
}

async function runCompression(): Promise<number> {
  const check = (cond: boolean, label: string): void => {
    if (!cond) throw new Error("compression parity failed: " + label);
  };
  const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
    try {
      await promise;
      return undefined;
    } catch (error) {
      return error;
    }
  };

  // 1. Format validation & toStringTag
  check(
    Object.prototype.toString.call(new CompressionStream("gzip")) ===
      "[object CompressionStream]",
    "CompressionStream toStringTag",
  );
  check(
    Object.prototype.toString.call(new DecompressionStream("gzip")) ===
      "[object DecompressionStream]",
    "DecompressionStream toStringTag",
  );

  for (const badFmt of ["zstd", "br", "GZIP", "", undefined]) {
    let csErr: unknown;
    try {
      new CompressionStream(badFmt as any);
    } catch (e) {
      csErr = e;
    }
    check(
      csErr instanceof TypeError &&
        Reflect.get(csErr, "code") === "ERR_INVALID_ARG_VALUE",
      "CompressionStream rejects format " + String(badFmt),
    );
    let dsErr: unknown;
    try {
      new DecompressionStream(badFmt as any);
    } catch (e) {
      dsErr = e;
    }
    check(
      dsErr instanceof TypeError &&
        Reflect.get(dsErr, "code") === "ERR_INVALID_ARG_VALUE",
      "DecompressionStream rejects format " + String(badFmt),
    );
  }

  // 2. Round-trip all 4 formats: chunked, byte-by-byte, empty, large, pipeThrough
  const formats: ("gzip" | "deflate" | "deflate-raw" | "brotli")[] = [
    "gzip",
    "deflate",
    "deflate-raw",
    "brotli",
  ];
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const sampleText = "The quick brown fox jumps over the lazy dog. 🦊\\n".repeat(800);
  const sampleBytes = encoder.encode(sampleText);

  for (const fmt of formats) {
    // Chunked compress with Uint8Array subarray, DataView, empty chunk
    const cs = new CompressionStream(fmt);
    const cw = cs.writable.getWriter();
    const cp = collectStream(cs.readable);
    await cw.write(new Uint8Array(0));
    const slice1 = sampleBytes.subarray(0, 1000);
    const slice2 = sampleBytes.subarray(1000, 10000);
    const slice3 = sampleBytes.subarray(10000);
    await cw.write(slice1);
    await cw.write(new DataView(slice2.buffer, slice2.byteOffset, slice2.byteLength));
    await cw.write(slice3);
    await cw.close();
    const compChunks = await cp;
    check(compChunks.length > 0, fmt + " produced compressed chunks");
    check(
      compChunks.every((c) => c instanceof Uint8Array && !Buffer.isBuffer(c)),
      fmt + " compressed chunks are plain Uint8Array",
    );
    const compressed = concatBytes(compChunks);
    check(compressed.byteLength < sampleBytes.byteLength, fmt + " actually compressed");

    // Chunked decompress
    const ds = new DecompressionStream(fmt);
    const dw = ds.writable.getWriter();
    const dp = collectStream(ds.readable);
    const step = Math.max(1, Math.floor(compressed.byteLength / 7));
    for (let i = 0; i < compressed.byteLength; i += step) {
      await dw.write(compressed.subarray(i, Math.min(compressed.byteLength, i + step)));
    }
    await dw.close();
    const decompChunks = await dp;
    check(
      decompChunks.every((c) => c instanceof Uint8Array && !Buffer.isBuffer(c)),
      fmt + " decompressed chunks are plain Uint8Array",
    );
    check(decoder.decode(concatBytes(decompChunks)) === sampleText, fmt + " chunked round-trip");

    // Empty input round-trip
    const ecs = new CompressionStream(fmt);
    const ecw = ecs.writable.getWriter();
    const ecp = collectStream(ecs.readable);
    await ecw.close();
    const emptyComp = concatBytes(await ecp);
    check(emptyComp.byteLength > 0, fmt + " empty compress emits frame");
    const eds = new DecompressionStream(fmt);
    const edw = eds.writable.getWriter();
    const edp = collectStream(eds.readable);
    await edw.write(emptyComp);
    await edw.close();
    check(concatBytes(await edp).byteLength === 0, fmt + " empty round-trip");

    // Full pipeThrough pipeline (TextEncoderStream -> CompressionStream -> DecompressionStream -> TextDecoderStream)
    const pipelineOut = await collectStream(
      new ReadableStream<string>({
        start(ctrl) {
          ctrl.enqueue("chunk-1-\\uD83D");
          ctrl.enqueue("\\uDE00-chunk-2");
          ctrl.close();
        },
      })
        .pipeThrough(new TextEncoderStream())
        .pipeThrough(new CompressionStream(fmt))
        .pipeThrough(new DecompressionStream(fmt))
        .pipeThrough(new TextDecoderStream()),
    );
    check(pipelineOut.join("") === "chunk-1-😀-chunk-2", fmt + " full pipeThrough");

    // Error: empty input directly to DecompressionStream
    {
      const dsEmpty = new DecompressionStream(fmt);
      const w = dsEmpty.writable.getWriter();
      const r = collectStream(dsEmpty.readable).catch((e) => e);
      await w.close().catch(() => {});
      const err = await r;
      check(err instanceof TypeError, fmt + " empty decompress TypeError");
    }

    // Error: truncated compressed data
    {
      const smallCs = new CompressionStream(fmt);
      const sw = smallCs.writable.getWriter();
      const sp = collectStream(smallCs.readable);
      await sw.write(encoder.encode("hello world ".repeat(20)));
      await sw.close();
      const smallComp = concatBytes(await sp);
      const truncated = smallComp.subarray(0, Math.max(1, Math.floor(smallComp.byteLength / 2)));

      const dsTrunc = new DecompressionStream(fmt);
      const w = dsTrunc.writable.getWriter();
      const r = collectStream(dsTrunc.readable).catch((e) => e);
      await w.write(truncated).catch(() => {});
      await w.close().catch(() => {});
      const err = await r;
      check(err instanceof TypeError, fmt + " truncated decompress TypeError");
    }

    // Error: corrupt bytes
    {
      const dsBad = new DecompressionStream(fmt);
      const w = dsBad.writable.getWriter();
      const r = collectStream(dsBad.readable).catch((e) => e);
      await w.write(new Uint8Array([0xff, 0xfe, 0xfd, 0xfc, 0xfb])).catch(() => {});
      await w.close().catch(() => {});
      const err = await r;
      check(err instanceof Error, fmt + " corrupt decompress Error");
    }
  }

  // 3. Invalid chunk types & early cancel cleanup
  {
    for (const badChunk of [null, 123, undefined, {}]) {
      const cs = new CompressionStream("gzip");
      const w = cs.writable.getWriter();
      const r = cs.readable.getReader();
      void r.read().catch(() => {});
      const wErr = await rejection(w.write(badChunk as any));
      check(wErr instanceof TypeError, "CS rejects " + String(badChunk));
      await r.cancel().catch(() => {});
    }

    const cancelCs = new CompressionStream("gzip");
    await cancelCs.readable.cancel("done-early");
    const cancelDs = new DecompressionStream("brotli");
    await cancelDs.writable.abort("abort-early");
  }

  return 42;
}

async function runCompressionSpec(): Promise<number> {
  const check = (cond: boolean, label: string): void => {
    if (!cond) throw new Error("compression-spec parity failed: " + label);
  };
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const ab = encoder.encode("hello arraybuffer compression").buffer;
  for (const fmt of ["gzip", "deflate", "deflate-raw", "brotli"] as const) {
    const cs = new CompressionStream(fmt);
    const cw = cs.writable.getWriter();
    const cp = collectStream(cs.readable);
    await cw.write(ab);
    await cw.close();
    const compressed = concatBytes(await cp);

    const ds = new DecompressionStream(fmt);
    const dw = ds.writable.getWriter();
    const dp = collectStream(ds.readable);
    await dw.write(compressed.buffer.slice(compressed.byteOffset, compressed.byteOffset + compressed.byteLength));
    await dw.close();
    check(
      decoder.decode(concatBytes(await dp)) === "hello arraybuffer compression",
      fmt + " ArrayBuffer round-trip",
    );

    // Corrupt bytes must throw TypeError (Node 26+ & WHATWG Compression Streams)
    {
      const dsBad = new DecompressionStream(fmt);
      const w = dsBad.writable.getWriter();
      const r = collectStream(dsBad.readable).catch((e) => e);
      await w.write(new Uint8Array([0xff, 0xfe, 0xfd, 0xfc, 0xfb])).catch(() => {});
      await w.close().catch(() => {});
      const err = await r;
      check(err instanceof TypeError, fmt + " corrupt decompress TypeError");
    }

    // Trailing junk in same chunk (Node 26+ & WHATWG Compression Streams)
    {
      const withJunk = concatBytes([compressed, new Uint8Array([1, 2, 3, 4])]);
      const dsJunk = new DecompressionStream(fmt);
      const w = dsJunk.writable.getWriter();
      const r = collectStream(dsJunk.readable).catch((e) => e);
      await w.write(withJunk).catch(() => {});
      await w.close().catch(() => {});
      const err = await r;
      check(
        err instanceof TypeError &&
          Reflect.get(err, "code") === "ERR_TRAILING_JUNK_AFTER_STREAM_END",
        fmt + " same-chunk trailing junk error",
      );
    }

    // Trailing junk in subsequent chunk
    {
      const dsJunk2 = new DecompressionStream(fmt);
      const w = dsJunk2.writable.getWriter();
      const r = collectStream(dsJunk2.readable).catch((e) => e);
      await w.write(compressed).catch(() => {});
      await w.write(new Uint8Array([1, 2, 3, 4])).catch(() => {});
      await w.close().catch(() => {});
      const err = await r;
      check(
        err instanceof TypeError &&
          Reflect.get(err, "code") === "ERR_TRAILING_JUNK_AFTER_STREAM_END",
        fmt + " next-chunk trailing junk error",
      );
    }
  }
  return 42;
}
`;
