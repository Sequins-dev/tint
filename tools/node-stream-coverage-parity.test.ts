import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import {
  parseFixtureModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";

const runtime = "packages/native-runtime/src/node/";

const coverageFixtureSource = `
import { Buffer } from "node:buffer";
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
import {
  ReadableStream,
  TransformStream,
  WritableStream,
} from "node:stream/web";

function nextTickAsync(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function run(mode?: string): Promise<number> {
  if (mode === "from") return runFrom();
  if (mode === "from-spec") return runFromSpec();
  if (mode === "tee") return runTee();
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
`;

const nativeEntrySource = `
import process, { argv } from "node:process";
import console from "node:console";
import { run } from "./coverage.ts";
try {
  const code = await run(argv[1]);
  if (code !== 42) console.error("FAILED_STEP:", code);
  process.exitCode = code === 42 ? 42 : 99;
} catch (error) {
  console.error("UNCAUGHT:", error);
  process.exitCode = 98;
}
`;

test("stream coverage & sync pump parity fixture matches Node", async () => {
  const js = stripTypeScriptTypes(coverageFixtureSource);
  const fixture = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): Promise<number> };
  assert.equal(await fixture.run(), 42);
});

// Node 24 diverges from current WHATWG Streams + WebIDL async_sequence and
// ECMAScript AsyncFromSyncIteratorPrototype.return on two ReadableStream.from()
// edge cases: it does not adopt promise-valued chunks from custom async
// iterators, and its sync-iterator return() wrapper does not reject non-object
// results. Node 26+ and Tint both enforce the spec behavior.
const nodeMajor = Number(process.versions.node.split(".")[0]);
const fromModes =
  nodeMajor >= 26 ? ["from", "from-spec", "tee"] : ["from", "tee"];

for (const mode of fromModes) {
  test("ReadableStream " + mode + " parity fixture matches Node", async () => {
    const js = stripTypeScriptTypes(coverageFixtureSource);
    const fixture = (await import(
      "data:text/javascript," + encodeURIComponent(js)
    )) as { run(mode: string): Promise<number> };
    assert.equal(await fixture.run(mode), 42);
  });
}

test("stream coverage & sync pump parity fixture runs natively under LLDB", () => {
  const binary = prepareHostedFixture(
    nativeEntrySource,
    "node-stream-coverage-parity",
    [
      ["node:process", runtime + "process.ts"],
      ["node:console", runtime + "console.ts"],
      ["./coverage.ts", "fixture:stream-coverage-parity"],
    ],
    [
      parseFixtureModule(
        "fixture:stream-coverage-parity",
        coverageFixtureSource,
        [
          ["node:buffer", runtime + "buffer.ts"],
          ["node:console", runtime + "console.ts"],
          ["node:events", runtime + "events.ts"],
          ["node:stream", runtime + "stream.ts"],
          ["node:stream/promises", runtime + "stream-promises.ts"],
          ["node:stream/consumers", runtime + "stream-consumers.ts"],
          ["node:stream/web", runtime + "stream-web.ts"],
        ],
      ),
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
    expectedStatus: 42,
    runs: 1,
  });
  runNativeSuiteCase(binary, ["from"], { runs: 1 });
  runNativeSuiteCase(binary, ["from-spec"], { runs: 1 });
  runNativeSuiteCase(binary, ["tee"], { cleanup: true, runs: 1 });
});
