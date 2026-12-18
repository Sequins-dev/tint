// Shared `argv`-dispatched `node-core-suite` binary for the M1–M3 Node API
// suites (`m1p3-events`, `m1p4-path-url`, `m1p5-util-assert-codecs`,
// `m1p6-process-timers-console`, `m1p8-streams`, `m2p1-node-test`,
// `m2p3-node-observability`, `m2p4-node-module`, `m3p1-node-fs-sync`,
// `m3p2-node-fs-async`, `m3p3-node-process-tty`, `m3p3-readline`,
// `m3p4-*`, `m3p5-*`).
//
// None of these cases reference Web networking globals (`fetch`, `Headers`,
// `Request`, `Response`, `EventSource`, `WebSocket`), so the suite also
// verifies that `web-network.ts` stays excluded from non-networking programs
// and that typed runtime helpers (`buffer.ts`, `path-cwd.ts`, `process-host.ts`,
// `fixture:typed-events-helper`) stay on the typed side of the partition.
import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import {
  generalRunDispatcher,
  nodeProcessModule,
  parseFixtureModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";
import { osModule } from "./native-os-fixtures.ts";
import type { NativeResult } from "./native-target-runner.ts";
import { m1p5AssertConsoleTextOsParitySource } from "./node-assert-console-text-os-parity-fixture.ts";
import { m3p3ChildProcessParitySource } from "./node-child-process-parity-fixture.ts";
import { m3p5CryptoZlibParitySource } from "./node-crypto-zlib-parity-fixture.ts";
import { m1p8ErrorCodesParitySource } from "./node-error-codes-parity-fixture.ts";
import { m1p8EventLoopAlsParitySource } from "./node-event-loop-als-parity-fixture.ts";
import { m1p8ProcessLifecycleParitySource } from "./node-process-lifecycle-parity-fixture.ts";
import { m3p2FsBlockingPoolSource } from "./node-fs-blocking-pool-fixture.ts";
import { m3p6FsParitySource } from "./node-fs-parity-fixture.ts";
import { m3p4SqliteSurfaceSource } from "./node-sqlite-surface-fixture.ts";
import { m1p8StreamCoverageParitySource } from "./node-stream-coverage-parity-fixture.ts";
import { m1p8StreamsEventsParitySource } from "./node-streams-events-parity-fixture.ts";
import { m1p4UrlPathUtilParitySource } from "./node-url-path-util-parity-fixture.ts";
import {
  m2p1NodeTestCancellationTapSource,
  m2p1NodeTestContextSurfaceSource,
  m2p1NodeTestExpectFailureFailSource,
  m2p1NodeTestExpectFailurePassSource,
  m2p1NodeTestMockSurfaceSource,
  m2p1NodeTestOnlySource,
  m2p1NodeTestOptionValidationSource,
  m2p1NodeTestPlanSource,
  m2p1NodeTestRootAfterFailsSource,
} from "./node-test-tap-fixtures.ts";

export {
  m1p8StreamCoverageParitySource,
  m3p2FsBlockingPoolSource,
  m3p4SqliteSurfaceSource,
};

const runtime = "packages/native-runtime/src/node/";

export const m1p3TypedEventsHelper =
  "export function negate(value: number): number { return -value; }";

export const m1p3EventsSource = `
import Events, { EventEmitter, addAbortListener, captureRejectionSymbol, errorMonitor, getEventListeners, once, on, setMaxListeners } from "node:events";
import { negate } from "./typed.ts";
interface Messages { message: [number]; close: []; }
export async function run(): Promise<number> {
  if (Events !== EventEmitter) return 1;
  const emitter = new EventEmitter<Messages>();
  const seen: number[] = [];
  emitter.once("message", (value: number): void => { seen.push(value); });
  emitter.prependListener("message", (value: number): void => { seen.push(negate(value)); });
  const waiting = once(emitter, "message");
  const events = on(emitter, "message", { close: ["close"] });
  emitter.emit("message", 2);
  emitter.emit("message", 3);
  emitter.emit("close");
  if (seen.join(",") !== "-2,2,-3" || (await waiting)[0] !== 2) return 2;
  if ((await events.next()).value[0] !== 2 || (await events.next()).value[0] !== 3) return 3;
  if (!(await events.next()).done || emitter.listenerCount("message") !== 1) return 4;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal]);
  const target = new EventTarget();
  let calls = 0;
  target.addEventListener("data", (event) => {
    if (event instanceof CustomEvent && event.detail === 7) calls++;
    event.preventDefault();
  }, { passive: true, signal });
  const abortOrder = [];
  addAbortListener(controller.signal, event => { abortOrder.push(event.target === controller.signal); });
  controller.signal.addEventListener("abort", event => {
    event.stopImmediatePropagation();
    abortOrder.push(signal.aborted);
  });
  const canceled = addAbortListener(controller.signal, () => { calls += 100; });
  canceled[Symbol.dispose]();
  addAbortListener(controller.signal, event => {
    calls++;
    abortOrder.push(event.target === controller.signal);
  });
  if (getEventListeners(target, "data").length !== 1) return 8;
  if (!target.dispatchEvent(new CustomEvent("data", { detail: 7, cancelable: true }))) return 5;
  const interrupted = once(target, "data", { signal: controller.signal });
  interrupted.catch(() => {});
  controller.abort("closed");
  target.dispatchEvent(new CustomEvent("data", { detail: 7 }));
  if (!signal.aborted || signal.reason !== "closed" || calls !== 2) return 6;
  if (abortOrder.join(",") !== "true,true,true") return 9;
  if (getEventListeners(target, "data").length !== 0) return 10;
  try {
    await interrupted;
    return 11;
  } catch (error) {
    if (error.code !== "ABORT_ERR" || error.name !== "AbortError" || error.cause !== "closed") return 12;
  }
  if (!(AbortSignal.abort().reason instanceof DOMException)) return 7;
  const err = new Error("missing");
  const untyped = new EventEmitter();
  let watched;
  untyped.on(errorMonitor, value => { watched = value; });
  try {
    untyped.emit("error", err);
    return 13;
  } catch (error) {
    if (error !== err || watched !== err) return 14;
  }
  try {
    untyped.on("broken", null);
    return 15;
  } catch (error) {
    if (!(error instanceof TypeError) || error.code !== "ERR_INVALID_ARG_TYPE") return 16;
  }
  setMaxListeners(2, untyped, target);
  if (untyped.getMaxListeners() !== 2 || Events.getMaxListeners(target) !== 2) return 17;
  const captured = new EventEmitter({ captureRejections: true });
  const rejected = new Promise(resolve => {
    captured[captureRejectionSymbol] = (reason, name, argument) => {
      resolve(reason === err && name === "async" && argument === 9);
    };
  });
  captured.on("async", () => Promise.reject(err));
  captured.emit("async", 9);
  if (!(await rejected)) return 18;
  const listeners = new EventEmitter();
  const late = () => seen.push(9);
  const later = () => seen.push(10);
  listeners.prependOnceListener("mutable", () => {
    listeners.removeListener("mutable", late);
    listeners.on("mutable", later);
    listeners.emit("mutable");
  });
  listeners.on("mutable", late);
  if (listeners.rawListeners("mutable")[0].listener !== listeners.listeners("mutable")[0]) return 19;
  listeners.emit("mutable");
  if (seen.slice(-2).join(",") !== "10,9") return 20;
  listeners.off("mutable", later);
  if (listeners.eventNames().length !== 0) return 21;
  const shared = new AbortController();
  let observedReason;
  (() => {
    const child = new AbortController();
    const kept = AbortSignal.any([shared.signal, child.signal]);
    kept.addEventListener("abort", () => { observedReason = kept.reason; });
  })();
  const noop = () => {};
  for (let i = 0; i < 4000; i++) {
    const transient = new AbortController();
    const s = AbortSignal.any([shared.signal, transient.signal]);
    if (i % 4 === 0) {
      s.addEventListener("abort", noop);
      s.removeEventListener("abort", noop);
    } else if (i % 4 === 1) {
      addAbortListener(s, noop)[Symbol.dispose]();
    } else if (i % 4 === 2) {
      s.onabort = noop;
      s.onabort = null;
    }
  }
  const emptyComposite = AbortSignal.any([]);
  if (AbortSignal.any([emptyComposite]).aborted) return 22;
  shared.abort("weak-ok");
  if (observedReason !== "weak-ok") return 23;
  // O(n) drain of 200k events via events.on (4 x 50k pre-queued bursts to test both O(1) dequeue and GC reclamation)
  const burst = new EventEmitter();
  const burstIter = on(burst, "tick", { close: ["close"] });
  let burstCount = 0;
  let burstSum = 0;
  for (let batch = 0; batch < 4; batch++) {
    const base = batch * 50000;
    for (let i = 0; i < 50000; i++) burst.emit("tick", base + i);
    for (let i = 0; i < 50000; i++) {
      const next = await burstIter.next();
      if (next.done) return 24;
      burstCount++;
      burstSum += next.value[0];
    }
  }
  burst.emit("close");
  if (!(await burstIter.next()).done) return 25;
  if (burstCount !== 200000 || burstSum !== 19999900000) return 26;

  // W01: AbortSignal.timeout(ms) validation, abort reason, and composition with AbortSignal.any
  try { (AbortSignal as any).timeout("5"); return 27; }
  catch (e) { if (!(e instanceof TypeError) || e.code !== "ERR_INVALID_ARG_TYPE") return 28; }
  for (const bad of [-1, 1.5, 4294967296, Number.NaN, Number.POSITIVE_INFINITY]) {
    try { AbortSignal.timeout(bad); return 29; }
    catch (e) { if (!(e instanceof RangeError) || e.code !== "ERR_OUT_OF_RANGE") return 30; }
  }
  const timed = AbortSignal.timeout(10);
  const manual = new AbortController();
  const combined = AbortSignal.any([manual.signal, timed]);
  let timedEvents = 0;
  let combinedEvents = 0;
  timed.addEventListener("abort", () => { timedEvents++; });
  combined.addEventListener("abort", () => { combinedEvents++; });
  await new Promise((resolve) => setTimeout(resolve, 40));
  if (!timed.aborted || !combined.aborted || timedEvents !== 1 || combinedEvents !== 1) return 31;
  const timeoutReason = timed.reason;
  if (!(timeoutReason instanceof DOMException) ||
      timeoutReason.name !== "TimeoutError" ||
      timeoutReason.code !== 23 ||
      timeoutReason.message !== "The operation was aborted due to timeout" ||
      typeof timeoutReason.stack !== "string" ||
      combined.reason !== timeoutReason) return 32;

  // W02 & W03: DOMException options bag ({ name, cause }) and stack capture
  const withOpts = new DOMException("m", { name: "AbortError", cause: 7 });
  if (withOpts.name !== "AbortError" || withOpts.message !== "m" ||
      withOpts.code !== 20 || withOpts.cause !== 7 ||
      !Object.hasOwn(withOpts, "cause") || typeof withOpts.stack !== "string" ||
      !(withOpts instanceof Error)) return 33;
  const plainDom = new DOMException("x", "NotFoundError");
  if (plainDom.code !== 8 || Object.hasOwn(plainDom, "cause") ||
      typeof plainDom.stack !== "string") return 34;
  const defaultAbort = new AbortController();
  defaultAbort.abort();
  if (!(defaultAbort.signal.reason instanceof DOMException) ||
      defaultAbort.signal.reason.name !== "AbortError" ||
      defaultAbort.signal.reason.code !== 20 ||
      typeof defaultAbort.signal.reason.stack !== "string") return 35;

  // W04: re-dispatching an in-flight event throws ERR_EVENT_RECURSION
  const recTarget = new EventTarget();
  const recEvent = new Event("x");
  let recError;
  recTarget.addEventListener("x", () => {
    try { recTarget.dispatchEvent(recEvent); } catch (e) { recError = e; }
  });
  recTarget.dispatchEvent(recEvent);
  if (!(recError instanceof Error) || recError.code !== "ERR_EVENT_RECURSION" ||
      recError.message !== 'The event "x" is already being dispatched') return 36;

  // W06: EventTarget invokes at-target listeners strictly in registration order regardless of capture
  const orderTarget = new EventTarget();
  const orderLog: string[] = [];
  const objListener = { handleEvent() { orderLog.push("obj"); } };
  orderTarget.addEventListener("a", () => orderLog.push("first"));
  orderTarget.addEventListener("a", objListener);
  orderTarget.addEventListener("a", () => orderLog.push("once"), { once: true });
  orderTarget.addEventListener("a", () => orderLog.push("cap"), { capture: true });
  orderTarget.dispatchEvent(new Event("a"));
  orderTarget.dispatchEvent(new Event("a"));
  if (orderLog.join(",") !== "first,obj,once,cap,first,obj,cap" ||
      getEventListeners(orderTarget, "a").length !== 3) return 37;
  return 42;
}
`;

export const m1p4PathSource = `
import path, { posix, win32, sep, resolve } from "node:path";
import p, { join } from "node:path/posix";
import w, { normalize } from "node:path/win32";
import { argv as pathArgv, cwd as processCwd } from "node:process";
export function run(node26: boolean = true, expectedCwd: string = processCwd()): number {
  if (path !== p || p !== posix || w !== win32 || sep !== "/") return 1;
  if (p.win32 !== w || w.posix !== p || join !== p.join || normalize !== w.normalize) return 2;
  if (join("/a", "b", "../c/") !== "/a/c/" || resolve("foo", "bar") !== p.resolve() + "/foo/bar" || p.resolve() !== expectedCwd) return 3;
  if (processCwd() !== expectedCwd || processCwd() !== expectedCwd) return 13;
  if (resolve("a/b") !== expectedCwd + "/a/b" || p.relative("a/b", "c/d") !== "../../c/d") return 14;
  if (w.join("C:/one", "..", "two/") !== "C:\\\\two\\\\") return 4;
  if (w.relative("C:/ONE/a", "c:/one/b") !== "..\\\\b") return 5;
  if (w.parse("//server/share/a.txt").root !== "//server/share/") return 6;
  if (w.toNamespacedPath("C:/foo") !== "\\\\\\\\?\\\\C:\\\\foo") return 7;
  if (p.basename("a.tar.gz", ".gz") !== "a.tar" || p.extname(".env") !== "") return 8;
  if (w.format({ dir: "C:/one", name: "a", ext: "txt" }) !== "C:/one\\\\a.txt") return 9;
  if (w.relative("//server/a/foo", "//server/b/bar") !== "..\\\\..\\\\b\\\\bar") return 11;
  if (node26 && w.normalize("//?/C:/x/..") !== "\\\\\\\\?\\\\C:") return 12;
  try { p.join("ok", 5); } catch (error) {
    if (error instanceof TypeError && error.code === "ERR_INVALID_ARG_TYPE") return 42;
  }
  return 10;
}
`;

export const m1p4UrlSource = `
import url, { URL as NodeURL, URLSearchParams as NodeParams, fileURLToPath, pathToFileURL, urlToHttpOptions, format } from "node:url";
export function run(node26 = true) {
  if (URL !== NodeURL || URLSearchParams !== NodeParams || url.URL !== URL) return 1;
  const parsed = new URL("../a%20b?q=two+words#frag", "https://u:p@EXAMPLE.com:443/base/item");
  if (parsed.href !== "https://u:p@example.com/a%20b?q=two+words#frag" || parsed.origin !== "https://example.com") return 2;
  const query = parsed.searchParams;
  query.append("q", "é");
  query.append("x", "~");
  query.delete("q", "two words");
  query.sort();
  if (parsed.search !== "?q=%C3%A9&x=%7E" || query !== parsed.searchParams) return 3;
  parsed.search = "?b=1&b=2";
  if (query.size !== 2 || query.getAll("b").join() !== "1,2") return 4;
  const entries = [...query];
  if (entries.length !== 2 || entries[1].join() !== "b,2" || !query.has("b", "2")) return 5;
  if (!URL.canParse("https://bücher.example") || URL.parse("not absolute") !== null) return 6;
  if (new URL("http://0x7f.1").hostname !== "127.0.0.1") return 7;
  if (new URL("https://[2001:0db8::1]:444").host !== "[2001:db8::1]:444") return 8;
  const win = pathToFileURL("C:\\\\a b#%\\\\x", { windows: true });
  if (win.href !== "file:///C:/a%20b%23%25/x" || fileURLToPath(win, {windows: true}) !== "C:\\\\a b#%\\\\x") return 9;
  if (fileURLToPath(pathToFileURL("/tmp/a?b"), { windows: false }) !== "/tmp/a?b") return 10;
  const http = urlToHttpOptions(parsed);
  if (http.path !== "/a%20b?b=1&b=2" || http.auth !== "u:p") return 11;
  if (format(parsed, { auth: false, fragment: false, search: false }) !== "https://example.com/a%20b") return 12;
  if (pathToFileURL("/").href !== "file:///") return 13;
  if (format(new URL("https://example.com/?#")) !== "https://example.com/?#") return 14;
  const unc = pathToFileURL("\\\\\\\\server\\\\share\\\\a b", {windows: true});
  if (unc.href !== "file://server/share/a%20b" || fileURLToPath(unc, {windows: true}) !== "\\\\\\\\server\\\\share\\\\a b") return 15;
  try { fileURLToPath("file:///a%2fb"); return 16; } catch (error) {
    if (!(error instanceof TypeError) || error.code !== "ERR_INVALID_FILE_URL_PATH") return 17;
  }
  parsed.host = "example.net:8080stuff";
  parsed.protocol = "http:";
  parsed.username = "a@b";
  parsed.password = "c:d";
  parsed.pathname = "/x/../y?z";
  parsed.port = "80";
  parsed.hash = "#new fragment";
  if (parsed.href !== "http://a%40b:c%3Ad@example.net/y%3Fz?b=1&b=2#new%20fragment") return 18;
  const params = new URLSearchParams([["z", "ä"], ["a", "one"], ["a", "two"]]);
  params.sort();
  params.set("a", "new");
  const visited = [];
  params.forEach((value, key) => visited.push(key + ":" + value));
  if (visited.join(",") !== "a:new,z:ä" || [...params.keys()].join() !== "a,z" || [...params.values()].join() !== "new,ä") return 19;
  if (params.entries().next !== params.keys().next || params[Symbol.iterator] !== params.entries) return 20;
  if (new URL("https://xΣ.gr").hostname !== "xn--x-0mb.gr" || (node26 && URL.canParse("http://xא.test"))) return 21;
  if (new URL("https://क्‍ष.in").hostname !== "xn--11b2ezcw70k.in" || URL.canParse("http://a‌b.test")) return 22;
  try { params.append(); return 23; } catch (error) {
    if (!(error instanceof TypeError) || error.code !== "ERR_MISSING_ARGS") return 24;
  }
  return 42;
}
`;

export const m1p5UtilAssertCodecsSource = `
import util, { callbackify, format, inspect, isDeepStrictEqual, MIMEType, parseArgs, parseEnv, promisify, TextDecoder as UtilDecoder, toUSVString, types } from "node:util";
import utilTypes, * as utilTypesNs from "node:util/types";
import { isMap, isProxy, isUint8Array } from "node:util/types";
import assert, { AssertionError, strict } from "node:assert";
import strictAssert, { equal } from "node:assert/strict";
import decoder, { StringDecoder } from "node:string_decoder";
import query, { parse, stringify, unescapeBuffer } from "node:querystring";
import { Buffer } from "node:buffer";
export async function run(): Promise<number> {
  if (util.TextDecoder !== TextDecoder || UtilDecoder !== TextDecoder || strict !== strictAssert || equal !== strictEqual()) return 1;
  if (decoder.StringDecoder !== StringDecoder || query.parse !== parse || query.decode !== parse) return 2;
  const cyclic: { value: number; self?: unknown } = {value: 1};
  cyclic.self = cyclic;
  const other = {value: 1, self: undefined};
  other.self = other;
  if (!isDeepStrictEqual(cyclic, other) || isDeepStrictEqual({value: -0}, {value: 0})) return 3;
  strictAssert.deepEqual(new Map([[{x:1},new Set([1,2])]]), new Map([[{x:1},new Set([2,1])]]));
  const largeLeftMap = new Map<number, number>(), largeRightMap = new Map<number, number>();
  const largeLeftSet = new Set<string>(), largeRightSet = new Set<string>();
  for (let i = 0; i < 50000; i++) {
    largeLeftMap.set(i, i);
    largeRightMap.set(i, i);
    largeLeftSet.add("k" + i);
    largeRightSet.add("k" + (49999 - i));
  }
  strictAssert.deepStrictEqual(largeLeftMap, largeRightMap);
  strictAssert.deepStrictEqual(largeLeftSet, largeRightSet);
  strictAssert.partialDeepStrictEqual([1,{a:2,b:3},4], [{a:2},4]);
  strictAssert.partialDeepStrictEqual(Uint8Array.of(1,2,3), Uint8Array.of(2));
  try { equal(1, "1"); return 4; } catch (error) {
    if (!(error instanceof AssertionError) || error.code !== "ERR_ASSERTION" || error.actual !== 1 || error.expected !== "1") return 5;
  }
  assert.equal(1,"1");
  strictAssert.throws(() => { throw new Error("boom"); }, /boom/u);
  strictAssert.throws(() => { throw new TypeError("boom"); }, {name:"TypeError",message:/boom/u});
  strictAssert.throws(() => assert.throws(() => { throw new Error("boom"); }, TypeError), {code:"ERR_ASSERTION"});
  await strictAssert.rejects(async () => { throw new Error("oops"); }, /oops/);
  if (format("%s:%d:%j:%%","a",2,{k:3}) !== 'a:2:{"k":3}:%' || inspect({a:[1,true]}) !== "{ a: [ 1, true ] }") return 6;
  const args = parseArgs({args:["-v","--name=x","tail"],options:{verbose:{type:"boolean",short:"v"},name:{type:"string"}},allowPositionals:true});
  if (args.values.name !== "x" || !args.values.verbose || args.positionals[0] !== "tail") return 7;
  const double = promisify((x: number, done: (error: unknown, value: number)=>void) => done(null,x * 2));
  if (await double(21) !== 42) return 8;
  const utf8 = new StringDecoder("utf-8");
  const bytes = new Uint8Array([0,0xe2,0x82,0xac,0]);
  if (utf8.write(new DataView(bytes.buffer,1,2)) !== "" || utf8.end(bytes.subarray(3,4)) !== "€") return 9;
  const utf16 = new StringDecoder("ucs-2");
  if (utf16.write(Uint8Array.of(0x3d,0xd8)) !== "" || utf16.end(Uint8Array.of(0x00,0xde)) !== "😀") return 10;
  const base64 = new StringDecoder("base64");
  if (base64.write(Uint8Array.of(1,2)) !== "" || base64.end(Uint8Array.of(3,4)) !== "AQIDBA==") return 11;
  const value = parse("a=1&a=2&__proto__=x&utf=%E2%82%AC+!");
  if (Object.getPrototypeOf(value)!==null || value.a.join() !== "1,2" || value.__proto__!=="x" || value.utf!=="€ !") return 12;
  if (stringify({a:[1,true],b:"?+"})!=="a=1&a=true&b=%3F%2B" || !Buffer.isBuffer(unescapeBuffer("%FF"))) return 13;
  const dynamic = await import("node:assert/strict");
  if (dynamic.default !== strictAssert || dynamic.equal !== equal) return 14;
  if ((await import("node:util")).default !== util || (await import("node:assert")).default !== assert) return 15;
  if ((await import("node:string_decoder")).StringDecoder !== StringDecoder || (await import("node:querystring")).parse !== parse) return 16;
  if (parse("x=€%ZZ+!").x !== "€%ZZ !" || parse("a=1&b=2","&","=",{maxKeys:1}).b !== undefined) return 17;
  const custom = parse("a=&b=two+words","&","=",{decodeURIComponent: value => "[" + value + "]"});
  if (custom["[a]"] !== "" || custom["[b]"] !== "[two%20words]") return 18;
  const mime = new MIMEType("TEXT/Plain;charset=UTF-8");
  mime.params.set("purpose", "two words");
  if (mime.essence !== "text/plain" || mime.params.get("charset") !== "UTF-8" || mime.toString() !== 'text/plain;charset=UTF-8;purpose="two words"') return 19;
  if (parseEnv("export VALUE='two words' # comment").VALUE !== "two words" || toUSVString("\\uD800x") !== "\uFFFDx") return 20;
  const reason = await new Promise(resolve => {
    const wrapped = callbackify(async () => { throw 0; });
    wrapped(resolve);
  });
  if (reason.code !== "ERR_FALSY_VALUE_REJECTION" || reason.reason !== 0) return 21;
  const separated = parse("x&one&&y&two","&&","&");
  if (separated["x&one"] !== "" || separated["y&two"] !== "") return 22;
  if (utilTypes !== types || util.types !== types || utilTypesNs.default !== types) return 23;
  if (isMap !== types.isMap || isProxy !== types.isProxy || isUint8Array !== types.isUint8Array) return 24;
  const dynamicTypes = await import("node:util/types");
  if (dynamicTypes.default !== types || dynamicTypes.isMap !== isMap) return 25;
  if (!types.isModuleNamespaceObject(utilTypesNs) || !types.isModuleNamespaceObject(dynamicTypes)) return 26;
  const forgedModule = Object.freeze(Object.defineProperty(Object.create(null), Symbol.toStringTag, { value: "Module" }));
  if (types.isModuleNamespaceObject(forgedModule)) return 27;
  let tagReads = 0;
  const tagTrap = Object.defineProperty({}, Symbol.toStringTag, { get() { tagReads++; return "Map"; } });
  if (types.isMap(tagTrap) || types.isSet(tagTrap) || types.isDate(tagTrap) || types.isRegExp(tagTrap) || types.isPromise(tagTrap) || types.isWeakMap(tagTrap) || types.isWeakSet(tagTrap) || types.isArrayBuffer(tagTrap) || types.isSharedArrayBuffer(tagTrap) || types.isDataView(tagTrap) || types.isTypedArray(tagTrap) || types.isUint8Array(tagTrap) || types.isNativeError(tagTrap) || types.isBoxedPrimitive(tagTrap) || types.isArgumentsObject(tagTrap) || types.isProxy(tagTrap) || tagReads !== 0) return 28;
  const retag = <T extends object>(obj: T): T => Object.defineProperty(obj, Symbol.toStringTag, { value: "Other", configurable: true });
  const realMap = retag(new Map());
  const realSet = retag(new Set());
  const realWeakMap = retag(new WeakMap());
  const realWeakSet = retag(new WeakSet());
  const realDate = retag(new Date(NaN));
  const realRegExp = retag(/abc/g);
  const realPromise = retag(Promise.resolve(1));
  const realAb = retag(new ArrayBuffer(8));
  const realSab = retag(new SharedArrayBuffer(8));
  const realDv = retag(new DataView(realAb));
  const realU8 = retag(new Uint8Array(realAb));
  const realF16 = retag(new Float16Array(2));
  if (!types.isMap(realMap) || !types.isSet(realSet) || !types.isWeakMap(realWeakMap) || !types.isWeakSet(realWeakSet)) return 29;
  if (!types.isDate(realDate) || !types.isRegExp(realRegExp) || !types.isPromise(realPromise)) return 30;
  if (!types.isArrayBuffer(realAb) || !types.isSharedArrayBuffer(realSab) || !types.isAnyArrayBuffer(realAb) || !types.isAnyArrayBuffer(realSab)) return 31;
  if (!types.isDataView(realDv) || !types.isArrayBufferView(realDv) || types.isTypedArray(realDv)) return 32;
  if (!types.isUint8Array(realU8) || !types.isTypedArray(realU8) || !types.isFloat16Array(realF16) || !types.isUint8Array(Buffer.alloc(2))) return 33;
  if (types.isNativeError(Object.create(Error.prototype)) || !types.isNativeError(new TypeError("x"))) return 34;
  const mapProxy = new Proxy(new Map(), {});
  const revocable = Proxy.revocable(new Map(), {});
  revocable.revoke();
  if (!types.isProxy(mapProxy) || !types.isProxy(revocable.proxy) || types.isMap(mapProxy) || types.isMap(revocable.proxy)) return 35;
  if (types.isMap(null) || types.isMap(undefined) || types.isMap(1) || types.isBoxedPrimitive("x") || !types.isBoxedPrimitive(new Number(1)) || !types.isNumberObject(new Number(1)) || !types.isStringObject(new String("a")) || !types.isBooleanObject(new Boolean(false)) || !types.isBigIntObject(Object(1n)) || !types.isSymbolObject(Object(Symbol()))) return 36;
  async function af() { return 1; }
  function* gf() { yield 1; }
  async function* agf() { yield 1; }
  if (!types.isAsyncFunction(af) || !types.isAsyncFunction(agf) || !types.isGeneratorFunction(gf) || !types.isGeneratorFunction(agf) || !types.isGeneratorObject(gf()) || !types.isGeneratorObject(agf())) return 37;
  if (!types.isMapIterator(realMap.entries()) || !types.isSetIterator(realSet.values())) return 38;
  function argsObj() { return arguments; }
  if (!types.isArgumentsObject(argsObj()) || types.isArgumentsObject({ [Symbol.toStringTag]: "Arguments" })) return 39;
  const promisifyStatus = await checkPromisifyAndCallbackify();
  if (promisifyStatus !== 0) return promisifyStatus;
  return 42;
}
async function checkPromisifyAndCallbackify(): Promise<number> {
  const sleep = promisify(setTimeout);
  if (await sleep(5, "slept") !== "slept") return 23;
  const timersPromises = await import("node:timers/promises");
  if (promisify(setTimeout) !== timersPromises.setTimeout) return 24;
  const timers = await import("node:timers");
  if (promisify(timers.setImmediate) !== timersPromises.setImmediate) return 25;
  const imm = promisify(timers.setImmediate);
  if (await imm("imm") !== "imm") return 26;
  const order: string[] = [];
  const wrappedOrder = callbackify(async function(this: { tag: string }) { return this.tag; });
  const holder = { tag: "v" };
  let seenThis: unknown;
  await new Promise<void>((resolve) => {
    wrappedOrder.call(holder, function(this: unknown, err: unknown, val: unknown) {
      seenThis = this;
      order.push(err ? "err" : "cb:" + String(val));
      resolve();
    });
    queueMicrotask(() => {
      queueMicrotask(() => {
        queueMicrotask(() => {
          order.push("after3microtasks");
        });
      });
    });
  });
  if (seenThis !== holder || order.join(",") !== "after3microtasks,cb:v") return 27;
  return 0;
}
function strictEqual(): unknown { return strictAssert.strictEqual; }
`;

export const m1p6ProcessTimersConsoleSource = String.raw`
import process, { arch, cwd, nextTick, pid, platform } from "node:process";
import timers, { setTimeout as after, clearTimeout as cancel, setImmediate, clearImmediate } from "node:timers";
import promises, { setTimeout as delay, setImmediate as immediate, setInterval as interval } from "node:timers/promises";
import nodeConsole, { Console, log } from "node:console";

export async function run(tint: boolean = true): Promise<number> {
  if (typeof pid !== "number" || pid <= 0 || platform !== process.platform ||
      arch !== process.arch || cwd().length === 0 || process.uptime() < 0) return 1;
  if (nodeConsole !== console || log !== console.log || Console !== nodeConsole.Console ||
      after !== timers.setTimeout || after !== globalThis.setTimeout) return 2;
  if (tint && ("process" in globalThis || !("setImmediate" in globalThis) ||
      !("clearImmediate" in globalThis))) return 3;
  const lines: string[] = [];
  const logger = new Console({ stdout: { write(line: string) { lines.push(line); return true; },
    on() {}, removeListener() {}, listenerCount() { return 0; }, once() {} } });
  logger.log("%s:%d", "item", 7);
  logger.group("heading");
  logger.dir({ a: true });
  logger.groupEnd();
  if (lines.join("") !== "item:7\nheading\n  { a: true }\n") return 4;
  const trace: string[] = [];
  const cancelled = setImmediate(() => trace.push("cancelled"));
  if (cancelled.constructor?.name !== "Immediate") return 5;
  clearImmediate(cancelled);
  if (cancelled.hasRef()) return 5;
  const handle = after(() => trace.push("bad timeout"), 5000);
  const handle2 = after(() => trace.push("bad timeout 2"), 5000);
  if (handle.constructor?.name !== "Timeout" ||
      Object.getPrototypeOf(handle) !== Object.getPrototypeOf(handle2) ||
      handle.refresh !== handle2.refresh) return 6;
  cancel(handle2);
  if (handle.unref() !== handle || handle.hasRef() || !handle.ref().hasRef() ||
      handle.refresh() !== handle) return 6;
  cancel(+handle);
  await new Promise(resolve => {
    nextTick((value: string) => trace.push(value), "tick");
    setImmediate(() => { trace.push("immediate"); resolve(undefined); });
  });
  if (trace.join(",") !== "tick,immediate") return 7;
  const controller = new AbortController();
  const waiting = delay(5000, 0, { signal: controller.signal });
  controller.abort("why");
  try { await waiting; return 8; } catch (err) {
    if (err.name !== "AbortError" || err.code !== "ABORT_ERR" || err.cause !== "why") return 9;
  }
  const signal = new AbortController();
  const ticks = interval(1, "tick", { signal: signal.signal });
  if ((await ticks.next()).value !== "tick") return 10;
  await ticks.return();
  if (!(await ticks.next()).done || await immediate(17) !== 17 || await promises.scheduler.yield() !== undefined) return 11;
  if (await delay(1, 42) !== 42) return 12;
  if ((await import("node:console")).default !== console ||
      (await import("node:timers")).setImmediate !== setImmediate ||
      globalThis.setImmediate !== setImmediate ||
      globalThis.clearImmediate !== clearImmediate ||
      (await import("node:process")).default !== process) return 13;
  let fired = 0;
  const refreshed = await new Promise(resolve => {
    const timer = after(() => {
      fired++;
      if (fired === 1) timer.refresh();
      else resolve(timer);
    }, 1);
  });
  refreshed.refresh();
  await delay(10);
  if (fired !== 3 || !refreshed.hasRef()) return 14;
  cancel(refreshed);
  refreshed.refresh();
  await delay(5);
  if (fired !== 3) return 14;
  const abortInterval = new AbortController();
  const pendingTicks = interval(5000, "unexpected", { signal: abortInterval.signal });
  const pendingTick = pendingTicks.next();
  abortInterval.abort("stop interval");
  try { await pendingTick; return 15; } catch (err) {
    if (err.code !== "ABORT_ERR" || err.cause !== "stop interval") return 16;
  }
  if (!(await pendingTicks.next()).done) return 17;
  try { await immediate(undefined, { signal: AbortSignal.abort(19) }); return 18; }
  catch (err) { if (err.code !== "ABORT_ERR" || err.cause !== 19) return 19; }
  // 100 000 concurrent timers + an active interval within the default 128 MiB
  // heap, verifying same-deadline FIFO and cross-deadline ordering.
  const bulkCount = 100000;
  let bulkFired = 0;
  let intervalTicks = 0;
  const orderTrace: number[] = [];
  let orderOk = true;
  let lastBucket0 = -1;
  await new Promise<void>(resolve => {
    let settled = false;
    const ticker = setInterval(() => { intervalTicks++; }, 1);
    const maybeDone = () => {
      if (!settled && bulkFired === bulkCount && orderTrace.length === 5) {
        settled = true;
        clearInterval(ticker);
        resolve();
      }
    };
    const orderedCb = (id: number) => {
      orderTrace.push(id);
      maybeDone();
    };
    after(orderedCb, 1, 10);
    after(orderedCb, 1, 11);
    after(orderedCb, 20, 20);
    after(orderedCb, 1, 12);
    after(orderedCb, 20, 21);
    const bulkCb = (seq: number) => {
      if (seq >= 0) {
        if (seq <= lastBucket0) orderOk = false;
        lastBucket0 = seq;
      }
      if (++bulkFired === bulkCount) maybeDone();
    };
    for (let i = 0; i < bulkCount; i++) {
      const bucket = i % 5;
      after(bulkCb, 1 + bucket, bucket === 0 ? i : -1);
    }
  });
  if (bulkFired !== bulkCount || !orderOk || intervalTicks < 1) return 20;
  if (orderTrace.slice(0, 3).join(",") !== "10,11,12") return 21;
  if (orderTrace.slice(3).join(",") !== "20,21") return 22;

  // Timeout & Immediate prototype/constructor/own-keys parity.
  const protoHandle = after(() => {}, 1000);
  const protoHandleProto = Object.getPrototypeOf(protoHandle);
  if (
    protoHandle.constructor?.name !== "Timeout" ||
    !(protoHandle instanceof protoHandle.constructor) ||
    protoHandle.constructor.prototype !== protoHandleProto ||
    !Object.prototype.hasOwnProperty.call(protoHandleProto, "refresh") ||
    !Object.prototype.hasOwnProperty.call(protoHandleProto, "ref") ||
    !Object.prototype.hasOwnProperty.call(protoHandleProto, "unref") ||
    !Object.prototype.hasOwnProperty.call(protoHandleProto, "hasRef") ||
    !Object.prototype.hasOwnProperty.call(protoHandleProto, "close")
  ) return 23;
  const timeoutOwnKeys = Object.keys(protoHandle);
  for (const k of ["ref", "unref", "hasRef", "refresh", "close"]) {
    if (timeoutOwnKeys.includes(k)) return 24;
  }
  cancel(protoHandle);
  const protoImm = setImmediate(() => {});
  const protoImmProto = Object.getPrototypeOf(protoImm);
  if (
    protoImm.constructor?.name !== "Immediate" ||
    !(protoImm instanceof protoImm.constructor) ||
    protoImm.constructor.prototype !== protoImmProto ||
    !Object.prototype.hasOwnProperty.call(protoImmProto, "ref") ||
    !Object.prototype.hasOwnProperty.call(protoImmProto, "unref") ||
    !Object.prototype.hasOwnProperty.call(protoImmProto, "hasRef")
  ) return 25;
  const immOwnKeys = Object.keys(protoImm);
  for (const k of ["ref", "unref", "hasRef"]) {
    if (immOwnKeys.includes(k)) return 26;
  }
  clearImmediate(protoImm);

  // Process warnings: TimeoutNaNWarning, TimeoutNegativeWarning, TimeoutOverflowWarning.
  const capturedWarnings: { name: string; message: string; isError: boolean }[] = [];
  const onWarning = (w: any) => {
    capturedWarnings.push({
      name: w.name,
      message: w.message,
      isError: w instanceof Error,
    });
  };
  process.on("warning", onWarning);
  cancel(after(() => {}, NaN));
  cancel(after(() => {}, NaN));
  cancel(after(() => {}, -5));
  cancel(after(() => {}, -2));
  cancel(after(() => {}, 2147483648));
  cancel(after(() => {}, 2147483649));
  cancel(after(() => {}, 0));
  cancel(after(() => {}, -0));
  cancel(after(() => {}, undefined));
  cancel(after(() => {}, null as any));
  await new Promise<void>(resolve => setImmediate(resolve));
  process.removeListener("warning", onWarning);
  if (capturedWarnings.length !== 4) return 27;
  if (
    !capturedWarnings[0].isError ||
    capturedWarnings[0].name !== "TimeoutNaNWarning" ||
    capturedWarnings[0].message !== "NaN is not a number.\nTimeout duration was set to 1." ||
    !capturedWarnings[1].isError ||
    capturedWarnings[1].name !== "TimeoutNegativeWarning" ||
    capturedWarnings[1].message !== "-5 is a negative number.\nTimeout duration was set to 1." ||
    !capturedWarnings[2].isError ||
    capturedWarnings[2].name !== "TimeoutOverflowWarning" ||
    capturedWarnings[2].message !== "2147483648 does not fit into a 32-bit signed integer.\nTimeout duration was set to 1." ||
    !capturedWarnings[3].isError ||
    capturedWarnings[3].name !== "TimeoutOverflowWarning" ||
    capturedWarnings[3].message !== "2147483649 does not fit into a 32-bit signed integer.\nTimeout duration was set to 1."
  ) return 28;

  // ERR_INVALID_ARG_TYPE parity across setTimeout, setInterval, setImmediate, queueMicrotask.
  const argChecks: [unknown, string][] = [
    ["x", "type string ('x')"],
    [42, "type number (42)"],
    [null, "null"],
    [undefined, "undefined"],
    [true, "type boolean (true)"],
    [{}, "an instance of Object"],
    [[], "an instance of Array"],
    [Symbol("s"), "type symbol (Symbol(s))"],
    [1n, "type bigint (1n)"],
  ];
  for (const fn of [after, setInterval, setImmediate, queueMicrotask] as any[]) {
    for (const [bad, received] of argChecks) {
      let threw = false;
      try {
        fn(bad);
      } catch (err: any) {
        threw = true;
        if (
          !(err instanceof TypeError) ||
          err.code !== "ERR_INVALID_ARG_TYPE" ||
          err.message !== 'The "callback" argument must be of type function. Received ' + received
        ) return 29;
      }
      if (!threw) return 30;
    }
  }

  // Ordering (5, 1, 0, NaN, -5, "1"), this === handle, delay valueOf RangeError, interval self-clear.
  let thisMatchesHandle = false;
  const delayOrder: string[] = [];
  await new Promise<void>(resolve => {
    const checkDone = () => { if (delayOrder.length === 6) resolve(); };
    after(() => { delayOrder.push("a5"); checkDone(); }, 5);
    const h1 = after(function(this: unknown) {
      thisMatchesHandle = this === h1;
      delayOrder.push("b1");
      checkDone();
    }, 1);
    after(() => { delayOrder.push("c0"); checkDone(); }, 0);
    after(() => { delayOrder.push("dNaN"); checkDone(); }, NaN);
    after(() => { delayOrder.push("eNeg"); checkDone(); }, -5);
    after(() => { delayOrder.push("g1str"); checkDone(); }, "1" as any);
  });
  if (!thisMatchesHandle || delayOrder.join(",") !== "b1,c0,dNaN,eNeg,g1str,a5") return 31;

  let valueOfError: unknown = undefined;
  try {
    after(() => {}, { valueOf() { throw new RangeError("boom"); } } as any);
  } catch (err) {
    valueOfError = err;
  }
  if (!(valueOfError instanceof RangeError) || valueOfError.message !== "boom") return 32;

  let selfClearCount = 0;
  await new Promise<void>(resolve => {
    const iv = setInterval(() => {
      selfClearCount++;
      clearInterval(iv);
      after(resolve, 10);
    }, 1);
  });
  if (selfClearCount !== 1) return 33;

  if (tint) after(() => { throw new Error("unref kept the loop alive"); }, 5000).unref();
  return 42;
}
`;

export const m1p8StreamsSource = `
import Stream, { Readable, Writable } from "node:stream";
import { pipeline, finished } from "node:stream/promises";
import { ReadableStream, WritableStream, TransformStream } from "node:stream/web";
import { setImmediate } from "node:timers";
import { Buffer } from "node:buffer";
export async function run(): Promise<number> {
  if (Stream.Readable !== Readable || (await import("node:stream")).Writable !== Writable) return 1;
  let release;
  const turns: string[] = [];
  const sink = new Writable({ objectMode: true, highWaterMark: 1, write(chunk, _encoding, done) {
    turns.push("write:" + chunk);
    release = done;
  } });
  sink.on("drain", () => { turns.push("drain"); });
  if (sink.write(1, () => turns.push("callback")) !== false || !sink.writableNeedDrain) return 2;
  turns.push("returned");
  release();
  sink.end();
  await finished(sink);
  if (turns.join(",") !== "write:1,returned,drain,callback") return 3;
  const output: number[] = [];
  async function* producer() {
    yield 2;
    await Promise.resolve();
    yield 3;
  }
  const source = Readable.from(producer(), {highWaterMark: 1});
  await pipeline(source, new Writable({ objectMode: true, highWaterMark: 1,
    write(chunk, _encoding, done) { setImmediate(() => { output.push(chunk); done(); }); }
  }));
  if (output.join(",") !== "2,3" || !source.readableEnded) return 4;
  const piped = Readable.from([4, 5], {highWaterMark: 1});
  const destination = new Writable({ objectMode: true, highWaterMark: 1,
    write(chunk, _encoding, done) { setImmediate(() => { output.push(chunk); done(); }); }
  });
  piped.pause();
  if (!piped.isPaused() || piped.pipe(destination) !== destination) return 5;
  await finished(destination);
  if (output.join(",") !== "2,3,4,5") return 6;
  const controller = new AbortController();
  const blocked = new Readable({ objectMode: true, read() {} });
  const ending = pipeline(blocked, new Writable({objectMode:true, write(_chunk, _enc, done) {done();}}), {signal:controller.signal});
  controller.abort("cancel");
  try { await ending; return 7; } catch (error) {
    if (error.code !== "ABORT_ERR" || !blocked.destroyed) return 8;
  }
  const iterated: number[] = [];
  for await (const value of Readable.from([6,7])) iterated.push(value);
  if (iterated.join(",") !== "6,7") return 9;
  if (ReadableStream !== globalThis.ReadableStream || WritableStream !== globalThis.WritableStream) return 10;
  let next = 0;
  const webSource = new ReadableStream({ pull(controller) {
    if (next === 3) controller.close();
    else controller.enqueue(next++);
  } }, {highWaterMark: 1});
  const webSink = new WritableStream({ async write(value) {
    await Promise.resolve();
    output.push(value);
  } }, {highWaterMark: 1});
  await webSource.pipeTo(webSink);
  if (output.slice(-3).join(",") !== "0,1,2" || webSource.locked || webSink.locked) return 11;
  const doubled = new TransformStream({ transform(value, controller) {controller.enqueue(value * 2);} });
  const webValues: number[] = [];
  await new ReadableStream({ start(controller) {controller.enqueue(9);controller.enqueue(10);controller.close();} })
    .pipeThrough(doubled).pipeTo(new WritableStream({write(value){webValues.push(value);}}));
  if (webValues.join(",") !== "18,20" || TransformStream !== globalThis.TransformStream) return 12;
  const expected = new Error("sink failed");
  const input = Readable.from([1, 2]);
  const broken = new Writable({objectMode: true, write(_chunk, _encoding, done) { done(expected); }});
  try { await pipeline(input, broken); return 13; } catch (error) {
    if (error !== expected || !input.closed || !broken.closed) return 14;
  }
  let writeComplete;
  const writer = new WritableStream({write() { return new Promise(resolve => { writeComplete = resolve; }); }},
    {highWaterMark: 1}).getWriter();
  const writing = writer.write("queued");
  let ready = false;
  const capacity = writer.ready.then(() => {ready = true;});
  await Promise.resolve();
  await Promise.resolve();
  if (ready || writer.desiredSize !== 0 || typeof writeComplete !== "function") return 15;
  writeComplete();
  await writing;
  await capacity;
  if (!ready || writer.desiredSize !== 1) return 16;
  await writer.close();
  writer.releaseLock();
  const stopped = new AbortController();
  const waiting = new ReadableStream({pull() {}});
  const consumer = new WritableStream();
  const piping = waiting.pipeTo(consumer, {signal: stopped.signal});
  stopped.abort(expected);
  try { await piping; return 17; } catch (error) {
    if (error !== expected || waiting.locked || consumer.locked) return 18;
  }
  const binary: string[] = [];
  await pipeline(Readable.from(["a", "β"]), new Writable({write(chunk, encoding, done) {
    if (!Buffer.isBuffer(chunk) || encoding !== "buffer") { done(new Error("Expected a Buffer")); return; }
    binary.push(chunk.toString("hex"));
    done();
  }}));
  if (binary.join(",") !== "61,ceb2") return 19;

  // S19: TransformStreamDefaultController.terminate() closes readable (preserving queued chunks) & errors writable
  {
    const ts = new TransformStream({ start(c) { c.enqueue("x"); c.terminate(); } });
    const r = ts.readable.getReader();
    const first = await r.read();
    const second = await r.read();
    if (first.done || first.value !== "x" || !second.done) return 20;
    let termErr;
    try { await ts.writable.getWriter().closed; return 21; } catch (e) { termErr = e; }
    if (!(termErr instanceof TypeError) || termErr.code !== "ERR_INVALID_STATE" || termErr.message !== "Invalid state: TransformStream has been terminated") return 22;

    const ts2 = new TransformStream({ transform(chunk, c) { c.enqueue(chunk); c.terminate(); } });
    const w2 = ts2.writable.getWriter();
    const r2 = ts2.readable.getReader();
    const wp = w2.write("last");
    const got = await r2.read();
    const eof = await r2.read();
    await wp;
    if (got.done || got.value !== "last" || !eof.done) return 23;
    let afterErr;
    try { await w2.write("nope"); return 24; } catch (e) { afterErr = e; }
    if (afterErr.code !== "ERR_INVALID_STATE") return 25;
  }

  // S20: getReader({ mode }) and source.type validation
  {
    let byobErr;
    try { new ReadableStream().getReader({ mode: "byob" }); return 26; } catch (e) { byobErr = e; }
    if (!(byobErr instanceof TypeError) || byobErr.code !== "ERR_INVALID_ARG_VALUE") return 27;
    let badModeErr;
    try { new ReadableStream().getReader({ mode: "invalid" }); return 28; } catch (e) { badModeErr = e; }
    if (!(badModeErr instanceof TypeError) || badModeErr.code !== "ERR_INVALID_ARG_VALUE") return 29;
    const defReader = new ReadableStream().getReader({ mode: undefined });
    defReader.releaseLock();
    let badTypeErr;
    try { new ReadableStream({ type: "invalid" }); return 30; } catch (e) { badTypeErr = e; }
    if (badTypeErr.code !== "ERR_INVALID_ARG_VALUE") return 31;
  }

  // S22: pipeTo watches destination/source concurrently, propagates cancel/abort, honors prevent*
  {
    let sinkCtrl;
    let cancelReason;
    const destBoom = new Error("dest boom");
    const idleSrc = new ReadableStream({ pull() {}, cancel(r) { cancelReason = r; } });
    const errDest = new WritableStream({ start(c) { sinkCtrl = c; } });
    const p1 = idleSrc.pipeTo(errDest);
    await new Promise(r => setImmediate(r));
    sinkCtrl.error(destBoom);
    let caught1;
    try { await p1; return 32; } catch (e) { caught1 = e; }
    if (caught1 !== destBoom || cancelReason !== destBoom || idleSrc.locked || errDest.locked) return 33;

    // preventCancel: true
    let cancelCalled = false;
    const idleSrc2 = new ReadableStream({ pull() {}, cancel() { cancelCalled = true; } });
    let sinkCtrl2;
    const errDest2 = new WritableStream({ start(c) { sinkCtrl2 = c; } });
    const p2 = idleSrc2.pipeTo(errDest2, { preventCancel: true });
    await new Promise(r => setImmediate(r));
    sinkCtrl2.error(destBoom);
    try { await p2; return 34; } catch (e) { if (e !== destBoom) return 35; }
    if (cancelCalled) return 36;

    // Source error during slow in-flight write waits for write to settle, then aborts dest
    const order = [];
    const srcBoom = new Error("src boom");
    let srcCtrl;
    let finishWrite;
    const slowSrc = new ReadableStream({
      start(c) { srcCtrl = c; c.enqueue("item"); },
    });
    const slowDest = new WritableStream({
      write() {
        order.push("write-start");
        return new Promise(r => { finishWrite = () => { order.push("write-done"); r(); }; });
      },
      abort(r) { order.push("abort:" + r.message); },
    });
    const p3 = slowSrc.pipeTo(slowDest);
    await new Promise(r => setImmediate(r));
    srcCtrl.error(srcBoom);
    await new Promise(r => setImmediate(r));
    if (order.join(",") !== "write-start") return 37;
    finishWrite();
    try { await p3; return 38; } catch (e) { if (e !== srcBoom) return 39; }
    if (order.join(",") !== "write-start,write-done,abort:src boom") return 40;

    // Dest already errored before pipeTo rejects, cancels source, and (per WHATWG spec) does not pull
    let pulled = false;
    let preCancelReason;
    const unpulled = new ReadableStream(
      { pull() { pulled = true; }, cancel(r) { preCancelReason = r; } },
      { highWaterMark: 0 },
    );
    let preCtrl;
    const preErrored = new WritableStream({ start(c) { preCtrl = c; } });
    preCtrl.error(destBoom);
    try { await unpulled.pipeTo(preErrored); return 41; } catch (e) { if (e !== destBoom) return 43; }
    if (preCancelReason !== destBoom || unpulled.locked || preErrored.locked) return 44;
    const nodeVer = typeof process === "object" && process !== null && process.versions ? process.versions.node : "";
    const isNode26Plus = typeof nodeVer === "string" && Number(nodeVer.split(".")[0]) >= 26;
    if (!isNode26Plus && pulled) return 44;
  }

  // S24: values() / [Symbol.asyncIterator]() lock synchronously & honor preventCancel
  {
    let canceledA = false;
    const rsA = new ReadableStream({
      start(c) { c.enqueue(1); c.enqueue(2); c.close(); },
      cancel() { canceledA = true; },
    });
    const itA = rsA[Symbol.asyncIterator]();
    if (!rsA.locked) return 45;
    const v1 = await itA.next();
    if (v1.done || v1.value !== 1) return 46;
    await itA.return();
    if (rsA.locked || !canceledA) return 47;

    let canceledB = false;
    const rsB = new ReadableStream({
      start(c) { c.enqueue(10); c.enqueue(20); c.close(); },
      cancel() { canceledB = true; },
    });
    const itB = rsB.values({ preventCancel: true });
    if (!rsB.locked) return 48;
    await itB.next();
    await itB.return();
    if (rsB.locked || canceledB) return 49;
  }
  return 42;
}
`;

export const m1p8StreamsReadableSource = `
import { Readable, Writable, Duplex, Transform } from "node:stream";
import { pipeline, finished } from "node:stream/promises";
import { EventEmitter } from "node:events";
import { Buffer } from "node:buffer";
import { createReadStream, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

function waitMs(ms: number): Promise<void> {
  return delay(ms);
}

export async function run(): Promise<number> {
  // S05: read(size) framing, read(n > length), string mode read(size), HWM growth + 1GiB cap
  {
    const r = new Readable({ read(): void {} });
    r.push("abc");
    r.push("def");
    const c1 = r.read(4);
    const c2 = r.read(10);
    const c3 = r.read();
    if (!Buffer.isBuffer(c1) || c1.toString() !== "abcd") return 1;
    if (c2 !== null) return 2;
    if (!Buffer.isBuffer(c3) || c3.toString() !== "ef") return 3;
    r.push("a");
    r.push("b");
    const first = r.read();
    const rest = r.read();
    const joined = (first ? first.toString() : "") + (rest ? rest.toString() : "");
    if (joined !== "ab" || r.readableLength !== 0) return 4;
    if (typeof process === "undefined" || !String(process?.versions?.node ?? "").startsWith("24.")) {
      if (!Buffer.isBuffer(first) || first.toString() !== "a") return 5;
      if (!Buffer.isBuffer(rest) || rest.toString() !== "b") return 6;
    }

    const s = new Readable({ read(): void {} });
    s.setEncoding("utf8");
    s.push("abc");
    s.push("def");
    if (s.read(4) !== "abcd" || s.read(10) !== null || s.read() !== "ef") return 7;

    const hwm = new Readable({ highWaterMark: 16, read(): void {} });
    hwm.read(20);
    if (hwm.readableHighWaterMark !== 32) return 8;
    let capCode = "";
    try {
      hwm.read(0x40000001);
    } catch (error) {
      capCode = error?.code ?? "";
    }
    if (capCode !== "ERR_OUT_OF_RANGE") return 9;
  }

  // P04: read(0) never consumes data
  {
    const z = new Readable({ read(): void {} });
    z.push("a");
    if (z.read(0) !== null) return 10;
    const after = z.read();
    if (!Buffer.isBuffer(after) || after.toString() !== "a") return 11;
  }

  // S01 & S02: Readable.from(string | Buffer | Uint8Array | invalid) + pipeline("text", dest)
  {
    const sChunks: unknown[] = [];
    for await (const c of Readable.from("hello")) sChunks.push(c);
    if (sChunks.length !== 1 || sChunks[0] !== "hello") return 12;

    const bChunks: unknown[] = [];
    for await (const c of Readable.from(Buffer.from("hi"))) bChunks.push(c);
    if (bChunks.length !== 1 || !Buffer.isBuffer(bChunks[0]) || bChunks[0].toString() !== "hi") return 13;

    const uChunks: unknown[] = [];
    for await (const c of Readable.from(new Uint8Array([65, 66]))) uChunks.push(c);
    if (uChunks.join(",") !== "65,66") return 14;

    const fromUntyped: any = Readable.from;
    for (const bad of [123, null, undefined, {}]) {
      let code = "";
      try {
        fromUntyped(bad);
      } catch (error) {
        code = error?.code ?? "";
      }
      if (code !== "ERR_INVALID_ARG_TYPE") return 15;
    }

    const pipedText: string[] = [];
    await pipeline("text", new Writable({
      write(chunk, _enc, cb): void {
        pipedText.push(String(chunk));
        cb();
      },
    }));
    if (pipedText.join("") !== "text") return 16;
    const pipedFromText: string[] = [];
    await pipeline(Readable.from("text"), new Writable({
      write(chunk, _enc, cb): void {
        pipedFromText.push(String(chunk));
        cb();
      },
    }));
    if (pipedFromText.length !== 1 || pipedFromText[0] !== "text") return 45;
  }

  // S06: push(null) defers 'end' until a consumer reads/resumes
  {
    const r = new Readable({ read(): void {} });
    let ended = false;
    r.push(null);
    await waitMs(10);
    if (r.readableEnded || r.destroyed) return 17;
    const endedPromise = new Promise<void>(resolve => {
      r.on("end", () => {
        ended = true;
        resolve();
      });
    });
    r.resume();
    await endedPromise;
    if (!ended || !r.readableEnded) return 18;
  }

  // P01, P02, P03, P09, P12: once('data'), once('readable'), EventEmitter.once/prependOnceListener routing
  {
    const fromStream = Readable.from(["a", "b"]);
    const got = await new Promise<unknown>(resolve => {
      fromStream.once("data", chunk => resolve(chunk));
    });
    if (got !== "a" || fromStream.readableFlowing !== true) return 19;

    const prepStream = Readable.from(["p1", "p2"]);
    const prepGot: unknown[] = [];
    prepStream.prependOnceListener("data", chunk => prepGot.push(chunk));
    if (prepStream.readableFlowing !== null) return 20;
    const secondGot = await new Promise<unknown>(resolve => {
      prepStream.once("data", chunk => resolve(chunk));
    });
    if (prepGot.join(",") !== "p1" || secondGot !== "p1") return 46;

    class Counter extends Readable<string> {
      #count = 0;
      constructor() {
        super({ objectMode: true });
      }
      override _read(_size: number): void {
        if (this.#count < 2) this.push("c" + (++this.#count));
        else this.push(null);
      }
    }
    const counter = new Counter();
    const typedFirst = await new Promise<string>(resolve => {
      counter.once("data", (chunk: string) => resolve(chunk));
    });
    if (typedFirst !== "c1") return 21;
    const typedSecond: string | null = counter.read(1);
    if (typedSecond !== "c2" && typedSecond !== null) return 22;

    let pulls = 0;
    const pullStream = new Readable({
      read(): void {
        if (pulls++ === 0) this.push("z");
        else this.push(null);
      },
    });
    const pullGot = await new Promise<unknown>(resolve => {
      pullStream.once("readable", () => resolve(pullStream.read()));
    });
    if (!Buffer.isBuffer(pullGot) || pullGot.toString() !== "z") return 23;

    class Counting extends EventEmitter {
      calls = 0;
      override on(name: string | symbol, listener: (...args: unknown[]) => unknown): Counting {
        this.calls++;
        super.on(name, listener);
        return this;
      }
    }
    const counting = new Counting();
    let seenX = 0;
    counting.once("x", () => { seenX++; });
    counting.emit("x");
    counting.emit("x");
    if (counting.calls !== 1 || seenX !== 1) return 24;

    const custom: any = new EventEmitter();
    const customLog: string[] = [];
    const origOn = custom.on.bind(custom);
    custom.on = function (name: string | symbol, fn: (...args: unknown[]) => unknown) {
      customLog.push("on:" + String(name));
      return origOn(name, fn);
    };
    custom.once("y", () => customLog.push("fired"));
    custom.emit("y");
    if (customLog.join(",") !== "on:y,fired") return 25;
  }

  // S15 & P11: 'readable' mode disables flowing, read() emits 'data', readable edge coalescing
  {
    const r = new Readable({ read(): void {} });
    let readables = 0;
    const dataBefore: string[] = [];
    const dataAfter: string[] = [];
    let phase = "before";
    r.on("data", c => (phase === "before" ? dataBefore : dataAfter).push(String(c)));
    r.on("readable", () => { readables++; });
    r.push("a");
    r.push("b");
    await waitMs(10);
    phase = "after";
    const chunk = r.read();
    if (r.readableFlowing !== false || readables !== 1 || dataBefore.length !== 0) return 26;
    if (!Buffer.isBuffer(chunk) || dataAfter.length !== 1 || dataAfter[0] !== chunk.toString()) return 27;
    if (typeof process === "undefined" || !String(process?.versions?.node ?? "").startsWith("24.")) {
      if (chunk.toString() !== "a") return 28;
    }

    const r2 = new Readable({ read(): void {} });
    let events = 0;
    r2.on("readable", () => { events++; });
    r2.push("a");
    r2.push("b");
    await waitMs(10);
    r2.push("c");
    r2.push("d");
    await waitMs(10);
    if (events !== 2) return 29;
  }

  // S13: push(undefined) no-op, push(123) errors via 'error', push("") after EOF ignored
  {
    const r = new Readable({ read(): void {} });
    if (r.push(undefined) !== true) return 30;
    let errCode = "";
    let errName = "";
    const errPromise = new Promise<void>(resolve => {
      r.on("error", err => {
        errName = err.name;
        errCode = err.code ?? "";
        resolve();
      });
    });
    const rAny: any = r;
    const ret: boolean = rAny.push(123);
    if (ret !== false || errCode !== "") return 31;
    await errPromise;
    if (errName !== "TypeError" || errCode !== "ERR_INVALID_ARG_TYPE") return 32;

    const r2 = new Readable({ read(): void {} });
    let eofErr = "";
    r2.on("error", err => { eofErr = err.code ?? "err"; });
    r2.push(null);
    if (r2.push("") !== false) return 33;
    await waitMs(10);
    if (eofErr !== "") return 34;

    // push("") inside _read() must continue pulling subsequent chunks
    let emptySteps = 0;
    const emptyPull = new Readable({
      read(): void {
        emptySteps++;
        if (emptySteps === 1) this.push("");
        else if (emptySteps === 2) this.push("ok");
        else this.push(null);
      },
    });
    const emptyOut: string[] = [];
    for await (const c of emptyPull) emptyOut.push(String(c));
    if (emptyOut.join(",") !== "ok" || emptySteps !== 3) return 48;
  }

  // S14: unpipe() with no pipes does not pause flowing stream
  {
    const r = new Readable({ read(): void {} });
    const seen: string[] = [];
    r.on("data", c => seen.push(String(c)));
    r.unpipe();
    r.push("a");
    await waitMs(10);
    if (r.readableFlowing !== true || seen.join(",") !== "a") return 35;
  }

  // S03 & S04: Duplex write/writev/final options, Writable[Symbol.hasInstance], subclass override, pipe ending Duplex
  {
    const got: string[] = [];
    let finalCalled = false;
    let writeThisOk = false;
    let finalThisOk = false;
    const d = new Duplex({
      read(): void {},
      write(chunk, _enc, cb): void {
        writeThisOk = this === d;
        got.push(String(chunk));
        cb();
      },
      final(cb): void {
        finalThisOk = this === d;
        finalCalled = true;
        cb();
      },
    });
    let dupErr = "";
    d.on("error", e => { dupErr = String(e); });
    const finishPromise = new Promise<void>(resolve => d.once("finish", resolve));
    d.write("x");
    d.end();
    await finishPromise;
    if (got.join(",") !== "x" || !finalCalled || !writeThisOk || !finalThisOk || dupErr !== "") return 36;

    class MyWritable extends Writable {
      override _write(_chunk: unknown, _enc: string, cb: (error?: Error | null) => void): void {
        cb();
      }
    }
    class SubDuplex extends Duplex {
      seen: string[] = [];
      override _read(): void {}
      override _write(chunk: unknown, _enc: string, cb: (error?: Error | null) => void): void {
        this.seen.push(String(chunk));
        cb();
      }
      override _final(cb: (error?: Error | null) => void): void {
        this.push(null);
        cb();
      }
    }
    const t = new Transform({ transform(c, _e, cb): void { cb(null, c); } });
    const mw = new MyWritable();
    const sd = new SubDuplex();
    if (!(d instanceof Writable) || !(t instanceof Writable) || !(sd instanceof Writable)) return 37;
    if (d instanceof MyWritable || t instanceof MyWritable || !(mw instanceof Writable) || !(mw instanceof MyWritable)) return 38;

    await pipeline(Readable.from(["sub1", "sub2"]), sd);
    if (sd.seen.join(",") !== "sub1,sub2" || !sd.writableFinished) return 39;

    const pipeDupSeen: string[] = [];
    const pipeDup = new Duplex({
      read(): void {},
      write(chunk, _enc, cb): void {
        pipeDupSeen.push(String(chunk));
        cb();
      },
    });
    const pipeDupFinished = new Promise<void>(resolve => pipeDup.once("finish", resolve));
    Readable.from(["pd1", "pd2"]).pipe(pipeDup);
    await pipeDupFinished;
    if (pipeDupSeen.join(",") !== "pd1,pd2" || !pipeDup.writableFinished) return 47;

    const batches: string[][] = [];
    const dv = new Duplex({
      read(): void {},
      writev(chunks, cb): void {
        batches.push(chunks.map(entry => String(entry.chunk)));
        cb();
      },
    });
    dv.cork();
    dv.write("b1");
    dv.write("b2");
    dv.uncork();
    const dvDone = new Promise<void>(resolve => dv.once("finish", resolve));
    dv.end("b3");
    await dvDone;
    if (batches.length < 2 || batches[0].join(",") !== "b1,b2" || batches[1].join(",") !== "b3") return 40;
  }

  // Consumer regression: fs.createReadStream(...).read(n) & once('data')
  {
    const dir = mkdtempSync("/tmp/tint-readable-");
    const file = join(dir, "sample.txt");
    writeFileSync(file, "0123456789");
    try {
      const fsRead = createReadStream(file);
      await new Promise<void>(resolve => fsRead.once("readable", resolve));
      const head = fsRead.read(4);
      const tail = fsRead.read(6);
      if (!Buffer.isBuffer(head) || head.toString() !== "0123") return 41;
      if (!Buffer.isBuffer(tail) || tail.toString() !== "456789") return 43;
      fsRead.destroy();

      const fsOnce = createReadStream(file);
      const firstChunk = await new Promise<unknown>(resolve => fsOnce.once("data", resolve));
      if (!Buffer.isBuffer(firstChunk) || firstChunk.toString() !== "0123456789") return 44;
      fsOnce.destroy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  return 42;
}
`;

export const m2p1NodeTestSource = `
import test, { test as namedTest, describe, suite, it, before, after, beforeEach, afterEach, mock, skip, todo, only } from "node:test";
import { setImmediate, setTimeout } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
export async function run(): Promise<number> {
  const ns = await import("node:test");
  if (test !== namedTest || test !== it || test.describe !== describe || suite !== describe ||
      test.mock !== mock || test.it !== it || test.skip !== skip || test.todo !== todo ||
      test.only !== only || ns.test !== test) return 1;
  const getTestContext = test.getTestContext;
  if (getTestContext !== ns.getTestContext) return 10;
  const hasGetTestContext = typeof getTestContext === "function";
  if (hasGetTestContext && getTestContext() !== undefined) return 11;
  const trace: string[] = [];
  let correct = false;
  before(function (root) {
    assert.equal(root.name, "<root>");
    if (hasGetTestContext) assert.equal(getTestContext()?.name, "<root>");
  });
  await test("parent", async function (t) {
    assert.equal(this, t);
    t.before(() => trace.push("before"));
    t.after(() => trace.push("after"));
    t.beforeEach(() => trace.push("beforeEach"));
    t.afterEach(() => trace.push("afterEach"));
    t.plan(2);
    const original = { step(value: number): number {return value + 1;} };
    const spy = t.mock.method(original, "step", function (value: number): number {return value * 2;});
    t.assert.strictEqual(original.step(4), 8);
    assert.equal(spy.mock.callCount(), 1);
    assert.deepEqual(spy.mock.calls[0].arguments, [4]);
    assert.equal(spy.mock.calls[0].this, original);
    t.mock.restoreAll();
    assert.equal(original.step(4), 5);
    await t.test("child", async (child) => {
      trace.push("child");
      await Promise.resolve();
      child.diagnostic("child note");
      trace.push("settled");
    });
    correct = !t.signal.aborted;
  });
  if (!correct || trace.join(",") !== "before,beforeEach,child,settled,afterEach,after") return 2;
  const calls: string[] = [];
  suite("suite", () => {
    before(() => calls.push("before"));
    beforeEach(() => calls.push("each"));
    afterEach(() => calls.push("afterEach"));
    after(() => calls.push("after"));
    it("async", (_t, done) => { setImmediate(() => {calls.push("it"); done();}); });
    it.skip("skip", () => {calls.push("wrong");});
    it.todo("todo", () => {calls.push("todo");});
  });
  await test("barrier", () => {});
  if (calls.join(",") !== "before,each,it,afterEach,each,todo,afterEach,after") return 3;
  const tracer = mock.fn((value: number) => value + 1, (value: number) => value - 1, {times: 1});
  if (tracer(8) !== 7 || tracer(8) !== 9 || tracer.mock.callCount() !== 2) return 4;
  mock.reset();
  let expired = false;
  await test.todo("timeout", {timeout:10}, async (t) => {
    t.signal.addEventListener("abort", () => {expired = true;}, {once:true});
    await delay(1000, 0, {signal:t.signal});
  });
  if (!expired) return 5;
  const statuses = [];
  await test("markers and children", (t) => {
    return t.test("marked todo", (child) => {
      child.todo("expected failure");
      throw new Error("known");
    }).then(() => t.test("marked skip", (child) => {
      child.skip("irrelevant");
      statuses.push("skip body");
    }));
  });
  await test("wait for plan", (t) => {
    t.plan(1, { wait: 100 });
    setImmediate(() => {
      statuses.push("plan");
      t.assert.strictEqual(1, 1);
    });
  });
  const controller = new AbortController();
  await test.todo("abort", { signal: controller.signal }, (t) => {
    return new Promise<void>((resolve) => {
      t.signal.addEventListener("abort", () => {
        statuses.push(t.signal.reason.name);
        resolve();
      });
      controller.abort(new Error("stop"));
    });
  });
  if (statuses.join(",") !== "skip body,plan,AbortError") return 6;
  const unawaited: string[] = [];
  await test("unawaited subtests", (t) => {
    unawaited.push("before");
    void t.test("sync child", () => unawaited.push("sync"));
    unawaited.push("after");
    void t.test("async child", async () => {
      await Promise.resolve();
      unawaited.push("async");
    });
  });
  if (unawaited.join(",") !== "before,sync,after,async") return 7;
  const asyncSuiteTrace: string[] = [];
  describe("async-suite", async () => {
    if (hasGetTestContext) assert.equal(getTestContext()?.name, "async-suite");
    await Promise.resolve();
    if (hasGetTestContext) assert.equal(getTestContext()?.name, "async-suite");
    before(() => {
      asyncSuiteTrace.push("before");
      if (hasGetTestContext) assert.equal(getTestContext()?.name, "async-suite");
    });
    beforeEach(() => {
      asyncSuiteTrace.push("beforeEach");
      if (hasGetTestContext) assert.equal(getTestContext()?.name, "async-suite");
    });
    afterEach(() => {
      asyncSuiteTrace.push("afterEach");
      if (hasGetTestContext) assert.equal(getTestContext()?.name, "async-suite");
    });
    after(() => {
      asyncSuiteTrace.push("after");
      if (hasGetTestContext) assert.equal(getTestContext()?.name, "async-suite");
    });
    it("late-it", async (t) => {
      asyncSuiteTrace.push("late-it");
      if (hasGetTestContext) {
        assert.equal(getTestContext(), t);
        await new Promise<void>((resolve) => {
          setTimeout(() => {
            assert.equal(getTestContext(), t);
            assert.equal(getTestContext()?.name, "late-it");
            asyncSuiteTrace.push("timeout");
            resolve();
          }, 1);
        });
      }
    });
  });
  await test("after-async-suite", () => {
    asyncSuiteTrace.push("later-root");
  });
  const expectedAsyncSuite = hasGetTestContext
    ? "before,beforeEach,late-it,timeout,afterEach,after,later-root"
    : "before,beforeEach,late-it,afterEach,after,later-root";
  if (asyncSuiteTrace.join(",") !== expectedAsyncSuite) return 8;
  const helperTrace: string[] = [];
  const registerHelper = (): Promise<void> => {
    before(() => {
      helperTrace.push("helper-before");
      if (hasGetTestContext) assert.equal(getTestContext()?.name, "outer-helper");
    });
    beforeEach(() => {
      helperTrace.push("helper-beforeEach");
      if (hasGetTestContext) assert.equal(getTestContext()?.name, "outer-helper");
    });
    afterEach(() => {
      helperTrace.push("helper-afterEach");
      if (hasGetTestContext) assert.equal(getTestContext()?.name, "outer-helper");
    });
    after(() => {
      helperTrace.push("helper-after");
      if (hasGetTestContext) assert.equal(getTestContext()?.name, "outer-helper");
    });
    return test("nested-via-top-level", (child) => {
      helperTrace.push("nested");
      if (hasGetTestContext) assert.equal(getTestContext(), child);
    });
  };
  await test("outer-helper", async (t) => {
    if (hasGetTestContext) assert.equal(getTestContext(), t);
    await registerHelper();
    await test("second-via-top-level", async (child) => {
      await Promise.resolve();
      helperTrace.push("second");
      if (hasGetTestContext) assert.equal(getTestContext(), child);
    });
  });
  const unawaitedTopLevel: string[] = [];
  await test("unawaited-top-level-outer", () => {
    unawaitedTopLevel.push("before");
    void test("unawaited-top-level-child", async () => {
      await Promise.resolve();
      unawaitedTopLevel.push("child");
    });
    unawaitedTopLevel.push("after");
  });
  if (unawaitedTopLevel.join(",") !== "before,after,child") return 12;
  await test("later-root-after-helper", (t) => {
    helperTrace.push("later-root");
    if (hasGetTestContext) assert.equal(getTestContext(), t);
  });
  if (
    helperTrace.join(",") !==
    "helper-before,helper-beforeEach,nested,helper-afterEach,helper-beforeEach,second,helper-afterEach,helper-after,later-root"
  )
    return 9;
  after(function (root) {
    assert.equal(root.name, "<root>");
    if (hasGetTestContext) assert.equal(getTestContext()?.name, "<root>");
  });
  await test("root cleanup", (t) => {
    if (typeof t.assert.callCount === "function") {
      t.assert.callCount(tracer, 2);
      t.assert.lastCalledWith(tracer, 8);
    }
  });
  console.log("hasGetTestContext=" + String(hasGetTestContext));
  return 42;
}
`;

export const m2p1NodeTestParentFinishedSource = `
import test, { describe, it } from "node:test";
import { setTimeout } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";
export async function run(): Promise<number> {
  let suiteChildRan = false;
  test("finishes-fast", (t) => {
    setTimeout(() => {
      void test("after-test-finished", () => {});
      void t.test("after-ctx-finished", () => {});
    }, 5);
  });
  describe("suite-finishes-fast", () => {
    setTimeout(() => {
      void it("after-suite-finished", () => {});
    }, 5);
    it("in-suite", () => {
      suiteChildRan = true;
    });
  });
  await test("waiter", async () => {
    await delay(30);
  });
  await test("barrier", () => {});
  if (!suiteChildRan) return 2;
  return 42;
}
`;

export const m2p3ObservabilitySource = `
import asyncHooks, {
  AsyncLocalStorage,
  AsyncResource,
  asyncWrapProviders,
  createHook,
  executionAsyncId,
  executionAsyncResource,
  triggerAsyncId,
} from "node:async_hooks";
import diagnostics, { channel, tracingChannel } from "node:diagnostics_channel";
import EventEmitter, { EventEmitterAsyncResource } from "node:events";
import proc, { nextTick } from "node:process";
import perfDefault, {
  createHistogram,
  monitorEventLoopDelay,
  PerformanceObserverEntryList as NamedPerformanceObserverEntryList,
  PerformanceResourceTiming as NamedPerformanceResourceTiming,
} from "node:perf_hooks";
import { setImmediate } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";

function expect(actual, expected) {
  if (!Object.is(actual, expected))
    throw new Error("Expected " + String(expected) + ", got " + String(actual));
}
export async function run(): Promise<number> {
  const isTint = "tint" in proc.versions;
  // Top-level ESM async IDs and resource before any await
  expect(executionAsyncId(), 0);
  expect(triggerAsyncId(), 0);
  const topResource = executionAsyncResource();
  expect(typeof topResource, "object");
  expect(topResource !== null, true);
  expect(executionAsyncResource(), topResource);
  const resourceMap = new WeakMap();
  resourceMap.set(topResource, "top");
  expect(resourceMap.get(topResource), "top");

  // Named + default + namespace exports parity
  expect(asyncHooks.executionAsyncId, executionAsyncId);
  expect(asyncHooks.triggerAsyncId, triggerAsyncId);
  expect(asyncHooks.executionAsyncResource, executionAsyncResource);
  expect(asyncHooks.createHook, createHook);
  expect(asyncHooks.asyncWrapProviders, asyncWrapProviders);
  expect(EventEmitter.EventEmitterAsyncResource, EventEmitterAsyncResource);

  // asyncWrapProviders contract: frozen, null prototype, Node provider names
  expect(Object.getPrototypeOf(asyncWrapProviders), null);
  expect(Object.isFrozen(asyncWrapProviders), true);
  expect(asyncWrapProviders.NONE, 0);
  expect(typeof asyncWrapProviders.PROMISE, "number");
  expect(typeof asyncWrapProviders.TCPWRAP, "number");
  expect(typeof asyncWrapProviders.FSREQCALLBACK, "number");

  // After await with no hooks enabled, executionAsyncId stays 0
  await Promise.resolve();
  expect(executionAsyncId(), 0);

  // Timer/immediate/nextTick async IDs without hooks enabled
  await new Promise<void>((resolve) => {
    setTimeout(() => {
      const timeoutId = executionAsyncId();
      expect(timeoutId > 0, true);
      expect(triggerAsyncId(), 0);
      const timeoutRes = executionAsyncResource();
      expect(typeof timeoutRes, "object");
      resourceMap.set(timeoutRes, "timeout");
      expect(resourceMap.get(timeoutRes), "timeout");
      let done = 0;
      const finish = () => {
        done++;
        if (done === 2) resolve();
      };
      nextTick(() => {
        const tickId = executionAsyncId();
        expect(tickId > 0 && tickId !== timeoutId, true);
        expect(triggerAsyncId(), timeoutId);
        finish();
      });
      setImmediate(() => {
        const immId = executionAsyncId();
        expect(immId > 0 && immId !== timeoutId, true);
        expect(triggerAsyncId(), timeoutId);
        finish();
      });
    }, 1);
  });

  // createHook validation
  for (const field of ["init", "before", "after", "destroy", "promiseResolve"]) {
    let failed = false;
    try {
      const bad: Record<string, unknown> = {};
      bad[field] = 123;
      createHook(bad as never);
    } catch (error) {
      failed = true;
      expect(error instanceof TypeError, true);
      expect((error as { code?: string }).code, "ERR_ASYNC_CALLBACK");
    }
    expect(failed, true);
  }
  {
    let failed = false;
    try {
      createHook(null as never);
    } catch (error) {
      failed = true;
      expect(error instanceof TypeError, true);
    }
    expect(failed, true);
  }

  // createHook lifecycle for AsyncResource, Timeout, clearTimeout, and Promise
  {
    const log: string[] = [];
    let trackedResourceId = -1;
    let trackedTimerId = -1;
    let clearedTimerId = -1;
    let promiseInitSeen = false;
    let promiseResolveSeen = false;
    const hook = createHook({
      init(id, type, trigger, res) {
        expect(typeof id, "number");
        expect(typeof trigger, "number");
        expect(typeof res === "object" && res !== null, true);
        if (type === "TrackedResource") {
          trackedResourceId = id;
          log.push("init:res:" + trigger);
        } else if (type === "Timeout") {
          if (trackedTimerId === -1) {
            trackedTimerId = id;
            log.push("init:timer:" + trigger);
          } else if (clearedTimerId === -1) {
            clearedTimerId = id;
            log.push("init:cleared");
          }
        } else if (type === "PROMISE") {
          promiseInitSeen = true;
        }
      },
      before(id) {
        if (id === trackedResourceId) log.push("before:res");
        else if (id === trackedTimerId) log.push("before:timer");
      },
      after(id) {
        if (id === trackedResourceId) log.push("after:res");
        else if (id === trackedTimerId) log.push("after:timer");
      },
      destroy(id) {
        if (id === trackedResourceId) log.push("destroy:res");
        else if (id === trackedTimerId) log.push("destroy:timer");
        else if (id === clearedTimerId) log.push("destroy:cleared");
      },
      promiseResolve() {
        promiseResolveSeen = true;
      },
    });
    expect(hook.enable(), hook);
    expect(hook.enable(), hook); // idempotent

    const res = new AsyncResource("TrackedResource");
    expect(res.asyncId(), trackedResourceId);
    res.runInAsyncScope(() => {
      expect(executionAsyncId(), trackedResourceId);
      expect(triggerAsyncId(), res.triggerAsyncId());
      expect(executionAsyncResource(), res);
      log.push("body:res");
    });
    res.emitDestroy();

    await new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(executionAsyncId(), trackedTimerId);
        log.push("body:timer");
        resolve();
      }, 1);
    });
    const cancelled = setTimeout(() => {
      throw new Error("cancelled timer should not run");
    }, 50);
    clearTimeout(cancelled);

    await new Promise<number>((resolve) => resolve(7)).then((v) => {
      expect(v, 7);
    });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(hook.disable(), hook);
    expect(hook.disable(), hook); // idempotent

    expect(promiseInitSeen, true);
    expect(promiseResolveSeen, true);
    const resOrder = log.filter((e) => e.endsWith(":res") || e.startsWith("init:res:"));
    expect(resOrder.join(","), "init:res:0,before:res,body:res,after:res,destroy:res");
    const timerOrder = log.filter((e) => e.endsWith(":timer") || e.startsWith("init:timer:"));
    expect(timerOrder.join(","), "init:timer:0,before:timer,body:timer,after:timer,destroy:timer");
    const clearedOrder = log.filter((e) => e.endsWith(":cleared"));
    expect(clearedOrder.join(","), "init:cleared,destroy:cleared");
  }

  // EventEmitterAsyncResource parity & ALS creation-time context
  {
    const als = new AsyncLocalStorage<string>();
    const emitter = als.run("creator-ctx", () =>
      new EventEmitterAsyncResource({
        name: "MyEmitter",
        requireManualDestroy: true,
        captureRejections: true,
      }),
    );
    expect(emitter instanceof EventEmitter, true);
    expect(emitter.asyncResource instanceof AsyncResource, true);
    expect(emitter.asyncResource.eventEmitter, emitter);
    expect(emitter.asyncId, emitter.asyncResource.asyncId());
    expect(emitter.triggerAsyncId, emitter.asyncResource.triggerAsyncId());
    const seenStores: Array<string | undefined> = [];
    emitter.on("ping", (tag) => {
      seenStores.push(String(tag) + ":" + String(als.getStore()));
      expect(executionAsyncId(), emitter.asyncId);
      expect(executionAsyncResource(), emitter.asyncResource);
    });
    als.run("other-ctx", () => {
      emitter.emit("ping", "inside-other");
    });
    emitter.emit("ping", "outside");
    expect(seenStores.join(","), "inside-other:creator-ctx,outside:creator-ctx");

    // captureRejections on EventEmitterAsyncResource
    const caught = new Promise<string>((resolve) => {
      emitter.on("error", (err) => resolve((err as Error).message));
    });
    emitter.on("fail", async () => {
      throw new Error("eear-reject");
    });
    emitter.emit("fail");
    expect(await caught, "eear-reject");
    expect(emitter.emitDestroy(), undefined);

    // Subclass defaults name to constructor name
    class SubEmitter extends EventEmitterAsyncResource {}
    const sub = new SubEmitter();
    expect(sub.asyncId > 0, true);
    sub.emitDestroy();

    // Direct instantiation without name throws ERR_INVALID_ARG_TYPE
    let threw = false;
    try {
      new EventEmitterAsyncResource();
    } catch (error) {
      threw = true;
      expect(error instanceof TypeError, true);
      expect((error as { code?: string }).code, "ERR_INVALID_ARG_TYPE");
    }
    expect(threw, true);
  }
  const clock = performance;
  const perfName = "node:" + "perf_hooks";
  const perf = await import(perfName);
  expect(perf.performance, clock);
  expect(perf.Performance, Performance);
  expect(perf.PerformanceEntry, PerformanceEntry);
  expect(perf.PerformanceMark, PerformanceMark);
  expect(perf.PerformanceMeasure, PerformanceMeasure);
  expect(perf.PerformanceObserver, PerformanceObserver);
  expect(perf.PerformanceObserverEntryList, NamedPerformanceObserverEntryList);
  expect(perf.PerformanceResourceTiming, NamedPerformanceResourceTiming);
  expect(perf.createHistogram, createHistogram);
  expect(perf.monitorEventLoopDelay, monitorEventLoopDelay);
  expect(perfDefault.createHistogram, createHistogram);
  expect(perfDefault.monitorEventLoopDelay, monitorEventLoopDelay);
  expect(perfDefault.PerformanceResourceTiming, NamedPerformanceResourceTiming);
  expect(perf.PerformanceObserverEntryList, globalThis.PerformanceObserverEntryList);
  expect(perf.PerformanceResourceTiming, globalThis.PerformanceResourceTiming);
  expect(PerformanceObserverEntryList, NamedPerformanceObserverEntryList);
  expect(PerformanceResourceTiming, NamedPerformanceResourceTiming);
  expect(typeof perf.createHistogram, "function");
  expect(typeof perf.monitorEventLoopDelay, "function");
  expect(typeof clock.nodeTiming, "object");
  expect(typeof clock.markResourceTiming, "function");
  expect(typeof clock.setResourceTimingBufferSize, "function");
  expect((await import(perfName)).performance, clock);
  const storage: AsyncLocalStorage<string> = new AsyncLocalStorage();
  const other = new AsyncLocalStorage({ defaultValue: "default" });
  const checks: string[] = [];
  let settle;
  const pending = new Promise<void>((resolve) => { settle = resolve; });
  const outside = pending.then(() => expect(storage.getStore(), undefined));
  const inside = storage.run("inside", async () => {
    await pending;
    expect(storage.getStore(), "inside");
    await Promise.all([
      new Promise<void>((resolve) => queueMicrotask(() => {
        checks.push("microtask"); expect(storage.getStore(), "inside"); resolve();
      })),
      new Promise<void>((resolve) => nextTick(() => {
        checks.push("tick"); expect(storage.getStore(), "inside"); resolve();
      })),
      new Promise<void>((resolve) => setImmediate(() => {
        checks.push("immediate"); expect(storage.getStore(), "inside"); resolve();
      })),
      new Promise<void>((resolve) => {
        const handle = setInterval(() => {
          clearInterval(handle);
          checks.push("interval"); expect(storage.getStore(), "inside"); resolve();
        }, 1);
      }),
      delay(2).then(() => expect(storage.getStore(), "inside"))
    ]);
  });
  storage.run("resolver", () => settle());
  await Promise.all([outside, inside]);
  expect(checks.length, 4);
  const bound = storage.run("snapshot", () => AsyncLocalStorage.bind(() => storage.getStore()));
  const resource = storage.run("resource", () => new AsyncResource("work", { triggerAsyncId: 99 }));
  expect(bound(), "snapshot");
  expect(resource.bind(() => storage.getStore())(), "resource");
  expect(resource.triggerAsyncId(), 99);
  expect(resource.asyncId() > 0, true);
  expect(resource.emitDestroy(), resource);
  expect(resource.runInAsyncScope(() => new AsyncResource("nested")).triggerAsyncId(), resource.asyncId());
  expect((await import("node:async_hooks")).AsyncLocalStorage, AsyncLocalStorage);
  storage.run("disabled", () => {
    const restore = AsyncLocalStorage.snapshot();
    storage.disable();
    expect(restore(() => storage.getStore()), undefined);
  });
  expect(other.getStore(), "default");
  storage.run("outer", () => {
    storage.enterWith("inner");
    expect(storage.exit(() => storage.getStore()), undefined);
    expect(storage.getStore(), "inner");
  });
  expect(storage.getStore(), undefined);

  // AsyncLocalStorage#withScope().dispose() (Node 26+ and Tint native)
  if (isTint || typeof storage.withScope === "function") {
    const scope = storage.withScope("scoped");
    expect(storage.getStore(), "scoped");
    expect(typeof scope.dispose, "function");
    expect(typeof scope[Symbol.dispose], "function");
    expect(scope.dispose(), undefined);
    expect(storage.getStore(), undefined);
    scope.dispose();
    scope[Symbol.dispose]();
    expect(storage.getStore(), undefined);
    const scope2 = storage.withScope("scoped2");
    expect(storage.getStore(), "scoped2");
    scope2[Symbol.dispose]();
    expect(storage.getStore(), undefined);
    scope2.dispose();
    expect(storage.getStore(), undefined);
  }

  expect(channel, diagnostics.channel);
  expect((await import("node:diagnostics_channel")).channel, channel);
  const work = channel("tint-work");
  expect(work, channel("tint-work"));
  work.bindStore(storage, (value) => value.label);
  const seen: string[] = [];
  const listener = (_value, name) => seen.push(name + ":" + storage.getStore());
  work.subscribe(listener);
  expect(await work.runStores({ label: "task" }, async () => {
    await delay(1);
    return storage.getStore();
  }), "task");
  expect(seen.join(","), "tint-work:task");
  expect(work.unsubscribe(listener), true);
  expect(work.unbindStore(storage), true);
  const trace = tracingChannel("tint-trace");
  const order: string[] = [];
  trace.subscribe({
    start: () => order.push("start"),
    end: () => order.push("end"),
    asyncStart: (event) => order.push("result:" + event.result),
    asyncEnd: () => order.push("done"),
  });
  expect(await trace.tracePromise(async () => 42), 42);
  expect(order.join(","), "start,end,result:42,done");
  order.length = 0;
  trace.traceCallback((callback) => callback(null, 7), -1, {}, null,
    (_error, value) => order.push("callback:" + value));
  expect(order.join(","), "start,result:7,callback:7,done,end");
  const broken = new Error("broken");
  let failure;
  trace.error.subscribe((event) => { failure = event.error; });
  try { await trace.tracePromise(async () => { throw broken; }); } catch (error) { expect(error, broken); }
  expect(failure, broken);

  // Channel#withStoreScope, BoundedChannel, boundedChannel (Node 26+ and Tint native)
  if (isTint || typeof diagnostics.boundedChannel === "function") {
    const scopeAls = new AsyncLocalStorage();
    const scopeCh = channel("tint-store-scope");
    const scopeLog: string[] = [];
    scopeCh.bindStore(scopeAls, (d: any) => d.tag);
    const scopeSub = (d: any) => scopeLog.push("pub:" + d.tag + ":" + scopeAls.getStore());
    scopeCh.subscribe(scopeSub);
    {
      using _s = scopeCh.withStoreScope({ tag: "alpha" });
      scopeLog.push("in:" + scopeAls.getStore());
    }
    scopeLog.push("out:" + scopeAls.getStore());
    expect(scopeLog.join(","), "pub:alpha:alpha,in:alpha,out:undefined");
    // Idempotent manual dispose
    const manualScope = scopeCh.withStoreScope({ tag: "beta" });
    expect(scopeAls.getStore(), "beta");
    manualScope[Symbol.dispose]();
    expect(scopeAls.getStore(), undefined);
    manualScope[Symbol.dispose]();
    expect(scopeAls.getStore(), undefined);
    expect(scopeCh.unsubscribe(scopeSub), true);
    expect(scopeCh.unbindStore(scopeAls), true);

    // BoundedChannel / boundedChannel
    const BoundedCtor = diagnostics.BoundedChannel;
    expect(typeof BoundedCtor, "function");
    const bc = diagnostics.boundedChannel("tint-bounded");
    expect(bc instanceof BoundedCtor, true);
    expect(bc.start.name, "tracing:tint-bounded:start");
    expect(bc.end.name, "tracing:tint-bounded:end");
    expect(bc.hasSubscribers, false);
    const bcAls = new AsyncLocalStorage();
    const bcLog: string[] = [];
    bc.start.bindStore(bcAls, (d: any) => d.id);
    const bcHandlers = {
      start: (d: any) => bcLog.push("start:" + d.id + ":" + bcAls.getStore()),
      end: (d: any) => bcLog.push("end:" + d.id + ":" + bcAls.getStore()),
    };
    bc.subscribe(bcHandlers);
    expect(bc.hasSubscribers, true);
    const bcRes = bc.run({ id: 7 }, function (this: any, x: number) {
      bcLog.push("fn:" + this + ":" + bcAls.getStore() + ":" + x);
      return x * 2;
    }, "CTX", 21);
    expect(bcRes, 42);
    bcLog.push("after:" + bcAls.getStore());
    expect(bcLog.join(","), "start:7:7,fn:CTX:7:21,end:7:7,after:undefined");
    // BoundedChannel#withScope with using + end-before-store-exit
    bcLog.length = 0;
    {
      using _bs = bc.withScope({ id: 9 });
      bcLog.push("body:" + bcAls.getStore());
    }
    bcLog.push("after:" + bcAls.getStore());
    expect(bcLog.join(","), "start:9:9,body:9,end:9:9,after:undefined");
    // BoundedChannel#run still publishes end on throw
    bcLog.length = 0;
    let bcCaught = false;
    try {
      bc.run({ id: 11 }, () => {
        bcLog.push("throw:" + bcAls.getStore());
        throw new Error("bc-boom");
      });
    } catch {
      bcCaught = true;
    }
    expect(bcCaught, true);
    expect(bcAls.getStore(), undefined);
    expect(bcLog.join(","), "start:11:11,throw:11,end:11:11");
    expect(bc.unsubscribe(bcHandlers), true);
    expect(bc.start.unbindStore(bcAls), true);
    expect(bc.hasSubscribers, false);

    // Built-in console.* diagnostics channels
    const cSeen: string[] = [];
    const cSubs: Array<[string, (msg: any) => void]> = [];
    for (const m of ["log", "info", "debug", "warn", "error"]) {
      const fn = (args: any) => {
        expect(Array.isArray(args), true);
        cSeen.push(m + ":" + args.join("|"));
      };
      diagnostics.subscribe("console." + m, fn);
      cSubs.push(["console." + m, fn]);
    }
    try {
      console.log("dc-log", 1);
      console.info("dc-info");
      console.debug("dc-debug");
      console.warn("dc-warn");
      console.error("dc-error");
    } finally {
      for (const [name, fn] of cSubs) diagnostics.unsubscribe(name, fn);
    }
    expect(
      cSeen.join(","),
      "log:dc-log|1,info:dc-info,debug:dc-debug,warn:dc-warn,error:dc-error",
    );
  }

  expect(clock.timeOrigin > 0 && clock.now() >= 0, true);
  const entries = new Promise<string>((resolve) => {
    const observer = new PerformanceObserver((list, current) => {
      current.disconnect();
      resolve(list.getEntries().map((entry) => entry.entryType + ":" + entry.name).join(","));
    });
    observer.observe({ entryTypes: ["mark", "measure", "function"] });
  });
  const detail = { value: 1 };
  const mark = clock.mark("start", { startTime: 0, detail });
  expect(mark instanceof PerformanceMark, true);
  detail.value = 2;
  expect(mark.detail.value, 1);
  const measure = clock.measure("whole", { start: "start", end: 1 });
  expect(measure.duration, 1);
  expect(clock.getEntriesByType("mark")[0], mark);
  expect(clock.getEntriesByName("whole")[0], measure);
  expect(perf.timerify(function plus(value) { return value + 1; })(41), 42);
  expect(await entries, "mark:start,measure:whole,function:plus");
  clock.clearMarks("start");
  clock.clearMeasures();
  clock.clearResourceTimings();
  expect(clock.getEntries().length, 0);
  try { clock.mark("bad", {startTime: -1}); return 3; } catch (error) { expect(error.code, "ERR_PERFORMANCE_INVALID_TIMESTAMP"); }
  try { clock.measure("missing", "absent"); return 4; } catch (error) { expect(error.name, "SyntaxError"); }
  const utilization = clock.eventLoopUtilization();
  await delay(10);
  const elapsed = clock.eventLoopUtilization(utilization);
  expect(elapsed.idle > 0 && elapsed.utilization >= 0 && elapsed.utilization <= 1, true);

  // --- PerformanceNodeTiming, milestone measure, toJSON ---
  const nt = clock.nodeTiming;
  expect(nt.name, "node");
  expect(nt.entryType, "node");
  expect(nt.startTime, 0);
  expect(nt.duration > 0, true);
  expect(nt.nodeStart >= 0, true);
  expect(nt.v8Start >= 0, true);
  expect(nt.environment >= 0, true);
  expect(nt.bootstrapComplete >= 0, true);
  expect(nt.loopStart >= 0, true);
  expect(nt.loopExit, -1);
  expect(nt.idleTime >= 0, true);
  expect(typeof nt.uvMetricsInfo.loopCount, "number");
  expect(nt.uvMetricsInfo.loopCount >= 1, true);
  expect(typeof nt.uvMetricsInfo.events, "number");
  expect(typeof nt.uvMetricsInfo.eventsWaiting, "number");
  const perfJsonKeys = Object.keys(clock.toJSON()).sort().join(",");
  expect(perfJsonKeys, "eventLoopUtilization,nodeTiming,timeOrigin");
  const bootMeasure = clock.measure("boot-check", "nodeStart", "loopStart");
  expect(bootMeasure.duration >= 0, true);
  clock.clearMeasures("boot-check");

  // --- createHistogram & RecordableHistogram ---
  const hist = perf.createHistogram({ lowest: 1, highest: 1000000, figures: 3 });
  const isNode26Plus = isTint || typeof perf.createSlidingWindowHistogram === "function";
  if (isNode26Plus) {
    expect(hist.min, 0);
    expect(hist.max, 0);
    expect(hist.mean, 0);
    expect(hist.stddev, 0);
  }
  const fixedInput = [1, 2, 3, 5, 10, 50, 100, 500, 1000, 5000, 10000, 50000, 100000];
  for (const val of fixedInput) hist.record(val);
  expect(hist.count, 13);
  expect(hist.countBigInt, 13n);
  expect(hist.min, 1);
  expect(hist.max, 100031);
  expect(Math.abs(hist.mean - 12821.307692307691) < 1e-6, true);
  expect(Math.abs(hist.stddev - 28405.50536667311) < 1e-6, true);
  expect(hist.percentile(10), 1);
  expect(hist.percentile(50), 100);
  expect(hist.percentile(90), 50015);
  expect(hist.percentile(99), 100031);
  expect(hist.percentile(100), 100031);
  expect(hist.percentiles.get(50), 100);
  expect(hist.percentiles.get(75), 5000);
  hist.record(2000000);
  expect(hist.exceeds, 1);
  expect(hist.exceedsBigInt, 1n);

  // add() and reset()
  const otherHist = perf.createHistogram({ lowest: 1, highest: 1000000, figures: 3 });
  otherHist.record(100);
  otherHist.record(200);
  hist.add(otherHist);
  expect(hist.count, 15);
  otherHist.reset();
  expect(otherHist.count, 0);

  // recordDelta()
  const deltaHist = perf.createHistogram();
  deltaHist.recordDelta();
  const busyStart = clock.now();
  while (clock.now() - busyStart < 2) {}
  deltaHist.recordDelta();
  expect(deltaHist.count, 1);
  expect(deltaHist.min > 0, true);

  // structuredClone on RecordableHistogram & ELDHistogram
  const clonedHist = structuredClone(hist);
  expect(clonedHist.count, hist.count);
  expect(clonedHist.min, hist.min);
  expect(clonedHist.max, hist.max);
  expect(clonedHist.percentile(50), hist.percentile(50));

  // Histogram validation errors
  for (const bad of [
    () => perf.createHistogram({ lowest: 0 }),
    () => perf.createHistogram({ lowest: 10, highest: 19 }),
    () => perf.createHistogram({ figures: 6 }),
    () => hist.percentile(0),
    () => hist.percentile(101),
  ]) {
    let code = "";
    try { bad(); } catch (err: any) { code = err?.code ?? ""; }
    expect(code, "ERR_OUT_OF_RANGE");
  }

  // timerify histogram validation + recording
  let timerifyBadCode = "";
  try {
    perf.timerify(() => 1, { histogram: { record() {} } as any });
  } catch (err: any) {
    timerifyBadCode = err?.code ?? "";
  }
  expect(timerifyBadCode, "ERR_INVALID_ARG_TYPE");
  const tfHist = perf.createHistogram();
  const tfFn = perf.timerify((n: number) => {
    const t0 = clock.now();
    while (clock.now() - t0 < 1) {}
    return n * 2;
  }, { histogram: tfHist });
  expect(tfFn(21), 42);
  expect(tfHist.count, 1);
  expect(tfHist.min > 0, true);

  // Node 26+ createSlidingWindowHistogram & importHistogram
  if (isNode26Plus) {
    const sw = perf.createSlidingWindowHistogram({ chunks: 2, recordsPerChunk: 2 });
    sw.record(10);
    sw.record(20);
    sw.record(30);
    sw.record(40);
    const snap1 = sw.snapshot();
    expect(snap1.count, 4);
    expect(snap1.min, 10);
    expect(snap1.max, 40);
    sw.record(100);
    const snap2 = sw.snapshot();
    expect(snap2.count, 3);
    expect(snap2.min, 30);
    expect(snap2.max, 100);
    let swCloneErr = "";
    try { structuredClone(sw); } catch (err: any) { swCloneErr = err?.name ?? ""; }
    expect(swCloneErr, "DataCloneError");

    const exported = hist.export();
    expect(exported instanceof Uint8Array, true);
    const reimported = perf.importHistogram(exported);
    expect(reimported.count, hist.count);
    expect(reimported.max, hist.max);
  }

  // --- monitorEventLoopDelay ---
  const eld = perf.monitorEventLoopDelay({ resolution: 10 });
  expect(eld.enable(), true);
  expect(eld.enable(), false);
  await delay(15);
  const blockStart = clock.now();
  while (clock.now() - blockStart < 60) {}
  await delay(25);
  expect(eld.disable(), true);
  expect(eld.disable(), false);
  expect(eld.count > 0, true);
  expect(eld.max >= 50e6, true);
  const clonedEld = structuredClone(eld);
  expect(clonedEld.count, eld.count);
  expect(clonedEld.max, eld.max);
  expect(typeof (clonedEld as any).enable, "undefined");

  // --- PerformanceResourceTiming, markResourceTiming, buffer size, onresourcetimingbufferfull ---
  clock.clearResourceTimings();
  const resEntry = clock.markResourceTiming(
    {
      startTime: 10,
      endTime: 25,
      redirectStartTime: 0,
      redirectEndTime: 0,
      postRedirectStartTime: 10,
      finalServiceWorkerStartTime: 0,
      finalNetworkRequestStartTime: 12,
      finalNetworkResponseStartTime: 20,
      encodedBodySize: 100,
      decodedBodySize: 200,
      finalConnectionTimingInfo: {
        domainLookupStartTime: 10.5,
        domainLookupEndTime: 11,
        connectionStartTime: 11,
        connectionEndTime: 11.5,
        secureConnectionStartTime: 11.2,
        ALPNNegotiatedProtocol: "http/1.1",
      },
    },
    "https://example.test/resource",
    "fetch",
    undefined,
    "",
    { encodedBodySize: 100, decodedBodySize: 200, contentType: "text/plain" },
    200,
    "",
  );
  expect(resEntry instanceof perf.PerformanceResourceTiming, true);
  expect(resEntry instanceof PerformanceEntry, true);
  expect(resEntry.name, "https://example.test/resource");
  expect(resEntry.entryType, "resource");
  expect(resEntry.initiatorType, "fetch");
  expect(resEntry.duration, 15);
  expect(resEntry.transferSize, 400);
  expect(resEntry.encodedBodySize, 100);
  expect(resEntry.decodedBodySize, 200);
  expect(resEntry.responseStatus, 200);
  expect(resEntry.nextHopProtocol, "http/1.1");
  if (isNode26Plus) expect(resEntry.renderBlockingStatus, "non-blocking");
  expect(clock.getEntriesByType("resource").length, 1);

  clock.clearResourceTimings();
  clock.setResourceTimingBufferSize(1);
  let bufferFullEvents = 0;
  const fullFired = new Promise<void>((resolve) => {
    clock.onresourcetimingbufferfull = () => {
      bufferFullEvents++;
      if (bufferFullEvents === 1) {
        clock.clearResourceTimings();
        resolve();
      }
    };
  });
  clock.markResourceTiming({ startTime: 1, endTime: 2, encodedBodySize: 1, decodedBodySize: 1 }, "http://buf/1", "fetch", undefined, "", {}, 200);
  clock.markResourceTiming({ startTime: 2, endTime: 3, encodedBodySize: 1, decodedBodySize: 1 }, "http://buf/2", "fetch", undefined, "", {}, 200);
  await fullFired;
  await delay(5);
  expect(bufferFullEvents >= 1, true);
  clock.onresourcetimingbufferfull = null;
  expect(clock.onresourcetimingbufferfull, null);
  clock.clearResourceTimings();
  clock.setResourceTimingBufferSize(250);

  // --- supportedEntryTypes, tie order, exact error messages, timeOrigin, and gc observer ---
  const expectedTypes = isNode26Plus
    ? "dns,function,gc,http,http2,mark,measure,net,quic,resource"
    : "dns,function,gc,http,http2,mark,measure,net,resource";
  expect(PerformanceObserver.supportedEntryTypes.join(","), expectedTypes);

  // getEntries() / getEntriesByName() tie order: marks before measures before resources
  clock.clearMarks();
  clock.clearMeasures();
  clock.clearResourceTimings();
  clock.markResourceTiming(
    { startTime: 10, endTime: 15, encodedBodySize: 1, decodedBodySize: 1 },
    "tie-same",
    "fetch",
    undefined,
    "",
    {},
    200,
  );
  clock.measure("tie-same", { start: 10, duration: 5 });
  clock.mark("tie-same", { startTime: 10 });
  clock.measure("m-zero", { start: 5, duration: 1 });
  clock.mark("k-zero", { startTime: 5 });
  expect(
    clock.getEntries().map((e) => e.entryType + ":" + e.name).join(","),
    "mark:k-zero,measure:m-zero,mark:tie-same,measure:tie-same,resource:tie-same",
  );
  expect(
    clock.getEntriesByName("tie-same").map((e) => e.entryType).join(","),
    "mark,measure,resource",
  );
  clock.clearMarks();
  clock.clearMeasures();
  clock.clearResourceTimings();

  // Exact Node 26.13.1 error codes and messages
  const expectErr = (
    fn: () => void,
    expectedCodeOrName: string,
    expectedMessage: string,
  ): void => {
    let caught: any = undefined;
    try {
      fn();
    } catch (e) {
      caught = e;
    }
    expect(caught !== undefined, true);
    expect(
      typeof caught.code === "string" ? caught.code : caught.name,
      expectedCodeOrName,
    );
    expect(caught.message, expectedMessage);
  };
  expectErr(
    () => clock.mark("loopStart"),
    "ERR_INVALID_ARG_VALUE",
    "The argument 'name' is invalid. Received 'loopStart'",
  );
  expectErr(
    () => clock.mark("neg", { startTime: -5 }),
    "ERR_PERFORMANCE_INVALID_TIMESTAMP",
    "-5 is not a valid timestamp",
  );
  expectErr(
    () => clock.measure("m", { start: 0, end: 1, duration: 1 }),
    "ERR_PERFORMANCE_MEASURE_INVALID_OPTIONS",
    "Must not have options.start, options.end, and options.duration specified",
  );
  expectErr(
    () => clock.measure("m", { start: 0 }, "x"),
    "ERR_PERFORMANCE_MEASURE_INVALID_OPTIONS",
    "endMark must not be specified",
  );
  expectErr(
    () => (clock.measure as any)(),
    "ERR_MISSING_ARGS",
    'The "name" argument must be specified',
  );
  expectErr(
    () => new PerformanceObserver(() => {}).observe({} as any),
    "ERR_MISSING_ARGS",
    'The "options.entryTypes" and "options.type" arguments must be specified',
  );
  expectErr(
    () => {
      const o = new PerformanceObserver(() => {});
      o.observe({ type: "mark" });
      o.observe({ entryTypes: ["mark"] });
    },
    "InvalidModificationError",
    "PerformanceObserver can not change to multiple observations",
  );
  expectErr(
    () => {
      const o = new PerformanceObserver(() => {});
      o.observe({ entryTypes: ["mark"] });
      o.observe({ type: "mark" });
    },
    "InvalidModificationError",
    "PerformanceObserver can not change to single observation",
  );

  // High-resolution process-start timeOrigin
  expect(clock.timeOrigin > 0, true);
  expect(Number.isInteger(clock.timeOrigin), false);
  expect(Math.abs(Date.now() - (clock.timeOrigin + clock.now())) < 5000, true);
  expect(clock.now() >= nt.bootstrapComplete, true);

  // Observable http2 and quic entry types (without silently throwing)
  const quietObs = new PerformanceObserver(() => {});
  quietObs.observe({ entryTypes: isNode26Plus ? ["http2", "quic"] : ["http2"] });
  quietObs.disconnect();

  // GC observer receives entries after an allocation burst
  const gcEntries: any[] = [];
  const gcObs = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) gcEntries.push(entry);
  });
  gcObs.observe({ entryTypes: ["gc"] });
  let burst: unknown[] | null = [];
  for (let i = 0; i < 60000; i++) burst.push([i, i + 1, i + 2, i + 3, i + 4, i + 5, i + 6, i + 7]);
  burst = null;
  await delay(30);
  gcObs.disconnect();
  expect(gcEntries.length >= 1, true);
  const gcFirst = gcEntries[0];
  expect(gcFirst instanceof PerformanceEntry, true);
  expect(gcFirst.entryType, "gc");
  expect(gcFirst.name, "gc");
  expect(typeof gcFirst.startTime === "number" && gcFirst.startTime >= 0, true);
  expect(typeof gcFirst.duration === "number" && gcFirst.duration >= 0, true);
  expect(typeof gcFirst.detail, "object");
  const validKinds = [
    perf.constants.NODE_PERFORMANCE_GC_MINOR,
    perf.constants.NODE_PERFORMANCE_GC_MAJOR,
    perf.constants.NODE_PERFORMANCE_GC_MINOR_MARK_SWEEP,
    perf.constants.NODE_PERFORMANCE_GC_INCREMENTAL,
    perf.constants.NODE_PERFORMANCE_GC_WEAKCB,
  ];
  expect(validKinds.includes(gcFirst.detail.kind), true);
  expect(typeof gcFirst.detail.flags, "number");
  expect(gcFirst.toJSON().detail.kind, gcFirst.detail.kind);
  return 42;
}
`;

export const m2p4NodeModuleSource = `
import mod, {
  builtinModules,
  isBuiltin,
  registerHooks,
  SourceMap,
  findSourceMap,
  setSourceMapsSupport,
  getSourceMapsSupport,
  enableCompileCache,
  getCompileCacheDir,
  flushCompileCache,
  constants,
} from "node:module";
import { parse as parseQuery } from "node:querystring";

function expect(actual, expected) {
  if (!Object.is(actual, expected))
    throw new Error("Expected " + String(expected) + ", got " + String(actual));
}
export async function run(): Promise<number> {
  const tint = builtinModules.includes("node:module");
  expect(isBuiltin("node:module"), true);
  expect(isBuiltin("node:not-a-real-module"), false);
  expect(mod.SourceMap, SourceMap);
  expect(mod.findSourceMap, findSourceMap);
  expect(mod.enableCompileCache, enableCompileCache);
  expect(mod.getCompileCacheDir, getCompileCacheDir);
  expect(mod.flushCompileCache, flushCompileCache);
  expect((await import("node:module")).registerHooks, registerHooks);
  if (tint) {
    expect(builtinModules.every(name => name.startsWith("node:")), true);
    expect(isBuiltin("querystring"), false);
    expect(isBuiltin("node:querystring"), true);
    expect(typeof mod.createRequire, "function");
    try { mod.register("file:///async-loader.mjs", { data: {} }); return 7; }
    catch (error) { expect(error.code, "ERR_METHOD_NOT_IMPLEMENTED"); }
  }

  const expectedConditions = "node,import,module-sync,node-addons";
  const asyncLoadHook = registerHooks({
    async load() { return { format: "builtin", source: null, shortCircuit: true }; },
  });
  try { await import("node:string_decoder"); return 10; }
  catch (error) {
    expect(error.code, "ERR_INVALID_RETURN_PROPERTY_VALUE");
    expect(
      error.message,
      'Expected true to be returned for the "shortCircuit" from the "load" hook but got undefined.',
    );
  } finally { asyncLoadHook.deregister(); }

  const order: string[] = [];
  const first = registerHooks({
    resolve(specifier, context, nextResolve) {
      order.push("resolve:" + specifier);
      expect(context.conditions.join(","), expectedConditions);
      return nextResolve(specifier === "example:query" ? "node:querystring" : specifier, context);
    },
    load(url, context, nextLoad) {
      order.push("load:" + url);
      expect(context.conditions.join(","), expectedConditions);
      expect(context.format, undefined);
      const result = nextLoad(url, context);
      expect(result.format, "builtin");
      return result;
    },
  });
  const second = registerHooks({
    resolve(specifier, context, nextResolve) {
      order.push("second:" + specifier);
      expect(context.parentURL.startsWith("file:"), true);
      return nextResolve(specifier);
    },
    load(url, context, nextLoad) {
      order.push("outer-load:" + url);
      return nextLoad(url, context);
    },
  });
  const redirected = await import("example:query");
  expect(redirected.parse, parseQuery);
  expect(order.slice(0, 2).join(","), "second:example:query,resolve:example:query");
  order.length = 0;
  expect(typeof (await import("node:string_decoder")).StringDecoder, "function");
  expect(order.join(","), "second:node:string_decoder,resolve:node:string_decoder,outer-load:node:string_decoder,load:node:string_decoder");
  second.deregister();
  second.deregister();
  order.length = 0;
  expect(await import("example:query"), redirected);
  expect(order[0], "resolve:example:query");
  first.deregister();
  order.length = 0;
  expect(await import("node:querystring"), redirected);
  expect(order.length, 0);

  try { registerHooks({ resolve: 42 }); return 2; }
  catch (error) { expect(error.code, "ERR_INVALID_ARG_TYPE"); }
  const interrupted = registerHooks({ resolve() { return { url:"node:querystring" }; } });
  try { await import("example:query"); return 3; }
  catch (error) {
    expect(error.code, "ERR_INVALID_RETURN_PROPERTY_VALUE");
    expect(
      error.message,
      'Expected true to be returned for the "shortCircuit" from the "resolve" hook but got undefined.',
    );
  } finally { interrupted.deregister(); }

  const asyncResolveShort = registerHooks({
    async resolve() { return { url: "node:querystring", shortCircuit: true }; },
  });
  try { await import("example:query"); return 11; }
  catch (error) {
    expect(error.code, "ERR_INVALID_RETURN_PROPERTY_VALUE");
    expect(
      error.message,
      'Expected true to be returned for the "shortCircuit" from the "resolve" hook but got undefined.',
    );
  } finally { asyncResolveShort.deregister(); }

  const asyncResolveNext = registerHooks({
    async resolve(_specifier, context, nextResolve) { return nextResolve("node:querystring", context); },
  });
  try { await import("example:query"); return 12; }
  catch (error) {
    expect(error.code, "ERR_INVALID_RETURN_PROPERTY_VALUE");
    expect(
      error.message,
      'Expected a URL string to be returned for the "url" from the "resolve" hook but got undefined.',
    );
  } finally { asyncResolveNext.deregister(); }

  const badUrl = registerHooks({
    resolve() { return { url: 42, shortCircuit: true }; },
  });
  try { await import("example:query"); return 13; }
  catch (error) {
    expect(error.code, "ERR_INVALID_RETURN_PROPERTY_VALUE");
    expect(
      error.message,
      'Expected a URL string to be returned for the "url" from the "resolve" hook but got type number (42).',
    );
  } finally { badUrl.deregister(); }

  const badFormatType = registerHooks({
    resolve() { return { url: "node:querystring", format: 42, shortCircuit: true }; },
  });
  try { await import("example:query"); return 14; }
  catch (error) {
    expect(error.code, "ERR_INVALID_RETURN_PROPERTY_VALUE");
    expect(
      error.message,
      'Expected a string to be returned for the "format" from the "resolve" hook but got type number (42).',
    );
  } finally { badFormatType.deregister(); }

  const badImportAttrs = registerHooks({
    resolve() { return { url: "node:querystring", importAttributes: 42, shortCircuit: true }; },
  });
  try { await import("example:query"); return 15; }
  catch (error) {
    expect(error.code, "ERR_INVALID_RETURN_PROPERTY_VALUE");
    expect(
      error.message,
      'Expected an object to be returned for the "importAttributes" from the "resolve" hook but got type number (42).',
    );
  } finally { badImportAttrs.deregister(); }
  const redirectedAgain = registerHooks({
    resolve() { return { url:"node:querystring", format:"builtin", shortCircuit:true }; },
  });
  expect(await import("example:query"), redirected);
  redirectedAgain.deregister();
  const changed = registerHooks({ resolve(_specifier, context, nextResolve) { return nextResolve("node:string_decoder", context); } });
  expect(typeof (await import("example:query")).StringDecoder, "function");
  changed.deregister();
  if (tint) {
    const badFormat = registerHooks({ resolve() { return {url:"node:querystring", format:"commonjs", shortCircuit:true}; } });
    try { await import("example:query"); return 8; }
    catch (error) { expect(error.code, "ERR_UNKNOWN_MODULE_FORMAT"); }
    finally { badFormat.deregister(); }

    const replacement = registerHooks({
      load() { return {format:"module", source:"export default -1", shortCircuit:true}; },
    });
    try { await import("./captured-fixture.mjs"); return 9; }
    catch (error) { expect(error.code, "ERR_METHOD_NOT_IMPLEMENTED"); }
    finally { replacement.deregister(); }
    let loads = 0;
    const local = registerHooks({
      resolve(specifier, context, nextResolve) {
        return nextResolve(specifier === "example:local" ? "./captured-fixture.mjs" : specifier, context);
      },
      load(url, context, nextLoad) {
        loads++;
        expect(url.startsWith("file:"), true);
        const result = nextLoad(url, context);
        expect(result.source, null);
        return result;
      },
    });
    const captured = await import("example:local");
    expect(captured.default, 42);
    expect(await import("./captured-fixture.mjs"), captured);
    expect(loads, 1);
    local[Symbol.dispose]();
  }

  const document = { version:3, sources:["src.ts"], names:["x"], mappings:"EAAAA,K;AACA" };
  const map = new SourceMap(document);
  document.sources[0] = "changed";
  expect(map.payload.sources[0], "src.ts");
  map.payload.sources[0] = "changed again";
  expect(map.payload.sources[0], "src.ts");
  expect(Object.keys(map.findEntry(0, 1)).length, 0);
  expect(map.findEntry(0, 2).name, "x");
  expect(map.findEntry(0, 7).originalSource, undefined);
  expect(map.findOrigin(1, 5).columnNumber, 3);
  expect(map.findOrigin(2, 1).lineNumber, 2);
  expect(new SourceMap({
    version:3, sections:[{offset:{line:3,column:2},
      map:{version:3,sources:["part.ts"],names:[],mappings:"AAAA;AACA"}}]
  }).findEntry(4, 0).originalSource, "part.ts");

  const malformed = new SourceMap({ version: 3, sources: [], mappings: "!!" });
  const malformedEntry = malformed.findEntry(0, 0);
  expect(malformedEntry.generatedLine, 0);
  expect(malformedEntry.generatedColumn, 0);
  expect(malformedEntry.originalSource, undefined);
  expect(malformedEntry.originalLine, 0);
  expect(malformedEntry.originalColumn, 0);
  const incomplete = new SourceMap({ version: 3, sources: ["a.js"], mappings: "g" });
  expect(incomplete.findEntry(0, 0).originalSource, "a.js");
  const mixed = new SourceMap({ version: 3, sources: ["a.js"], mappings: "EAAA,!!" });
  expect(mixed.findEntry(0, 2).generatedColumn, 2);
  expect(mixed.findEntry(0, 2).originalSource, "a.js");

  expect(findSourceMap("nonexistent.js"), undefined);
  expect(findSourceMap(undefined), undefined);
  expect(findSourceMap(123), undefined);
  expect(findSourceMap(null), undefined);

  const initial = getSourceMapsSupport();
  setSourceMapsSupport(true, { nodeModules:true });
  expect(getSourceMapsSupport().enabled, true);
  expect(getSourceMapsSupport().nodeModules, true);
  expect(getSourceMapsSupport().generatedCode, false);
  setSourceMapsSupport(initial.enabled, initial);

  expect(constants.compileCacheStatus.DISABLED, 3);
  expect(flushCompileCache(), undefined);
  for (const bad of [null, 123, { directory: 123 }]) {
    let threw = false;
    try { enableCompileCache(bad); }
    catch (error) { threw = true; expect(error.code, "ERR_INVALID_ARG_TYPE"); }
    expect(threw, true);
  }
  if (tint) {
    const cacheDefault = enableCompileCache();
    expect(cacheDefault.status, constants.compileCacheStatus.DISABLED);
    expect(typeof cacheDefault.message === "string" && cacheDefault.message.length > 0, true);
    expect(enableCompileCache("/tmp/tint-cache").status, constants.compileCacheStatus.DISABLED);
    expect(enableCompileCache({ directory: "/tmp/tint-cache", portable: true }).status, constants.compileCacheStatus.DISABLED);
    expect(getCompileCacheDir(), undefined);
  }
  return 42;
}
`;

export const m3p1FsSyncSource = `
import fs, { openSync, closeSync, writeSync, readSync, writeFileSync, readFileSync,
  statSync, mkdirSync, mkdtempSync, rmSync, readdirSync, existsSync, constants } from "node:fs";
import { spawnSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { pathToFileURL } from "node:url";
import process, { argv, platform } from "node:process";
function check(ok, label) { if (!ok) throw new Error(label); }
function typedRead(fd: number, buffer: Uint8Array): number {
  return readSync(fd, buffer, { offset: 1, length: 3, position: 0n });
}
export async function run(): Promise<number> {
  const base = argv[1] && argv[1].startsWith("/") ? argv[1] : "/tmp";
  const dir = mkdtempSync(base + "/tint-fs-case-");
  try {
    const file = dir + "/file.txt";
    const fdDir = platform === "linux" ? "/proc/self/fd" : "/dev/fd";
    const fd: number = openSync(file, "w+");
    try {
      check(writeSync(fd, "hé", 0, "utf8") === 3, "write");
      const bytes = new Uint8Array(6);
      check(typedRead(fd, bytes.subarray(1, 5)) === 3, "read");
      check(bytes[0] === 0 && bytes[2] === 104 && bytes[4] === 169, "byte window");
      const child = spawnSync("/bin/sh", ["-c", "if [ -e " + fdDir + "/" + String(fd) + " ]; then echo LEAKED; else echo closed; fi"], { encoding: "utf8" });
      check(child.status === 0 && child.stdout.trim() === "closed", "openSync cloexec");
    } finally { closeSync(fd); }
    if (platform === "darwin") check(!("O_CLOEXEC" in constants), "O_CLOEXEC not exposed on darwin");
    check(readFileSync(pathToFileURL(file), "utf8") === "hé", "URL");
    check(readFileSync(Buffer.from(file)).length === 3, "Buffer path");
    check(statSync(file).isFile(), "stat");
    check(statSync(file, {bigint:true}).size === 3n, "bigint stat");
    check(statSync(file, {bigint:true}).mtimeNs > 0n, "nanoseconds");
    check(statSync(dir + "/missing", {throwIfNoEntry:false}) === undefined, "missing stat");
    mkdirSync(dir + "/nested/sub", {recursive:true});
    writeFileSync(dir + "/nested/sub/x", "ff", "hex");
    check(readFileSync(dir + "/nested/sub/x", "hex") === "ff", "file encoding");
    check(readdirSync(dir, {withFileTypes:true}).some(item => item.name === "nested" && item.isDirectory()), "dirent");
    try { openSync(dir + "/missing", "r"); return 2; }
    catch (error) {
      check(error.code === "ENOENT" && error.errno === -2, "errno");
      check(error.path === dir + "/missing" && error.syscall === "open", "error fields");
    }
    const vectors = dir + "/vectors";
    const vectorFd = fs.openSync(vectors, "w+");
    try {
      check(fs.writevSync(vectorFd, [Buffer.from("ab"),new Uint8Array([99,100])], 0) === 4, "writev");
      const one = new Uint8Array(1), two = new DataView(new ArrayBuffer(3));
      check(fs.readvSync(vectorFd,[one,two],0) === 4 && one[0] === 97 && two.getUint8(2) === 100, "readv");
      fs.fdatasyncSync(vectorFd); fs.fsyncSync(vectorFd);
      fs.ftruncateSync(vectorFd,2);
      fs.fchmodSync(vectorFd,0o640);
      fs.fchownSync(vectorFd,-1,-1);
      fs.futimesSync(vectorFd,1000,2000);
      check(fs.fstatSync(vectorFd).size === 2 && fs.fstatSync(vectorFd).mtimeMs === 2000000,"fd metadata");
    } finally { fs.closeSync(vectorFd); }
    fs.appendFileSync(vectors,"c", { flush:true });
    fs.truncateSync(vectors,2);
    check(fs.readFileSync(vectors,"utf8") === "ab","append and truncate");
    try { fs.readSync(vectorFd,new Uint8Array(1)); return 3; } catch (error) {check(error.code === "EBADF","bad fd");}
    const copied = dir + "/copied";
    fs.copyFileSync(vectors,copied,constants.COPYFILE_EXCL);
    try { fs.copyFileSync(vectors,copied,constants.COPYFILE_EXCL); return 4; }
    catch (error) { check(error.code === "EEXIST" && error.dest === copied,"copy error"); }
    const hard = dir + "/hard", soft = dir + "/soft";
    fs.linkSync(copied,hard);
    fs.symlinkSync("copied",soft);
    check(fs.lstatSync(soft).isSymbolicLink() && fs.readlinkSync(soft,"buffer").toString() === "copied","link metadata");
    check(fs.realpathSync(soft) === fs.realpathSync.native(copied),"realpath");
    check(fs.statSync(hard,{bigint:true}).ino === fs.statSync(copied,{bigint:true}).ino,"hardlink");
    fs.chmodSync(copied,"600"); fs.chownSync(copied,-1,-1);
    fs.utimesSync(copied,new Date(3000000),"4000"); fs.lutimesSync(soft,5000,6000);
    check(fs.statSync(copied).mtimeMs === 4000000 && fs.lstatSync(soft).mtimeMs === 6000000,"path timestamps");
    check(fs.statfsSync(dir,{bigint:true}).bsize > 0n,"statfs");
    fs.cpSync(dir + "/nested",dir + "/tree",{recursive:true});
    fs.renameSync(dir + "/tree/sub/x",dir + "/tree/value");
    fs.rmdirSync(dir + "/tree/sub");
    check(fs.readFileSync(dir + "/tree/value","hex") === "ff","copy and rename tree");
    fs.unlinkSync(dir + "/tree/value");
    const directory = fs.opendirSync(dir);
    let files = 0;
    while (directory.readSync() !== null) files++;
    directory.closeSync();
    check(files >= 5,"open directory");
    try { directory.readSync(); return 5; } catch (error) {check(error.code === "ERR_DIR_CLOSED","closed directory");}
    try { fs.openSync(vectors + "/child","r"); return 6; } catch (error) {check(error.code === "ENOTDIR","non-directory");}
    try { fs.readFileSync(dir); return 7; } catch (error) {check(error.code === "EISDIR","directory read");}
    try { fs.readlinkSync(vectors); return 8; } catch (error) {check(error.code === "EINVAL","non-link");}
    try { fs.realpathSync.native(dir + "/missing"); return 9; }
    catch (error) { check(error.code === "ENOENT" && error.syscall === "realpath","native realpath errno"); }
    try { fs.mkdtempSync(dir + "/missing/tmp-"); return 10; }
    catch (error) { check(error.code === "ENOENT" && error.syscall === "mkdtemp","mkdtemp errno"); }
    check(fs.openSync === openSync && (await import("node:fs")).openSync === openSync, "module identity");
    check(constants.F_OK === 0 && existsSync(dir), "constants");
    // readdirSync sorted byte order (strcmp), encoding: buffer, and recursive BFS + symlinks.
    const sorted = dir + "/sorted";
    mkdirSync(sorted);
    for (const name of ["zeta", "Alpha", "beta", "_x", "10", "9", "B", "c0", "d1", "apple", "Zebra", "mango", "é"])
      writeFileSync(sorted + "/" + name, "");
    const expectedOrder = "10 9 Alpha B Zebra _x apple beta c0 d1 mango zeta é";
    check(readdirSync(sorted).join(" ") === expectedOrder, "readdirSync sorted");
    check(readdirSync(sorted, { withFileTypes: true }).map(d => d.name).join(" ") === expectedOrder, "readdirSync dirent sorted");
    const bufNames = readdirSync(sorted, { encoding: "buffer" });
    check(bufNames.every(b => Buffer.isBuffer(b)) && bufNames.map(b => b.toString("utf8")).join(" ") === expectedOrder, "readdirSync buffer sorted");
    const bfs = dir + "/bfs";
    mkdirSync(bfs + "/d1/sub", { recursive: true });
    mkdirSync(bfs + "/c0");
    writeFileSync(bfs + "/d1/sub/g", "g");
    writeFileSync(bfs + "/d1/f", "f");
    writeFileSync(bfs + "/c0/h", "h");
    writeFileSync(bfs + "/top", "t");
    fs.symlinkSync(bfs + "/c0", bfs + "/a_link");
    fs.symlinkSync(bfs + "/missing", bfs + "/b_broken");
    const expectedBfs = "a_link b_broken c0 d1 top a_link/h c0/h d1/f d1/sub d1/sub/g";
    check(readdirSync(bfs, { recursive: true }).join(" ") === expectedBfs, "readdirSync recursive BFS");
    const bfsDirents = readdirSync(bfs, { recursive: true, withFileTypes: true });
    check(bfsDirents.map(d => (d.parentPath === bfs ? "" : d.parentPath.slice(bfs.length + 1) + "/") + d.name).join(" ") === expectedBfs, "readdirSync dirent BFS");
    // Long UTF-8 filenames (>255 bytes on darwin APFS): readdir, cpSync, rmSync.
    if (platform === "darwin") {
      const longDir = dir + "/long";
      mkdirSync(longDir);
      const name300 = "漢".repeat(100);
      const name765 = "漢".repeat(255);
      writeFileSync(longDir + "/" + name300, "a");
      writeFileSync(longDir + "/" + name765, "b");
      const listed = readdirSync(longDir);
      check(listed.length === 2 && listed[0] === name300 && listed[1] === name765, "long names readdirSync");
      const listedBuf = readdirSync(longDir, { encoding: "buffer" });
      check(listedBuf[0].length === 300 && listedBuf[1].length === 765, "long names buffer lengths");
      const longCopy = dir + "/long-copy";
      fs.cpSync(longDir, longCopy, { recursive: true });
      check(readFileSync(longCopy + "/" + name300, "utf8") === "a" && readFileSync(longCopy + "/" + name765, "utf8") === "b", "long names cpSync");
      rmSync(longDir, { recursive: true });
      rmSync(longCopy, { recursive: true });
      check(!existsSync(longDir) && !existsSync(longCopy), "long names rmSync");
    }
    checkCpAndRmSync(dir);
  } finally { rmSync(dir, {recursive:true,force:true}); }
  return 42;
}
function checkCpAndRmSync(dir) {
  const cpSrc = dir + "/cp-src";
  fs.mkdirSync(cpSrc);
  fs.chmodSync(cpSrc, 0o777);
  const f1 = cpSrc + "/f1.txt";
  const f2 = dir + "/f2.txt";
  fs.writeFileSync(f1, "a");
  fs.writeFileSync(f2, "b");
  const cpDst = dir + "/cp-dst";
  fs.cpSync(cpSrc, cpDst, { recursive: true });
  const isNode24 = typeof process.versions?.node === "string" && process.versions.node.startsWith("24.");
  if (!isNode24) check((fs.statSync(cpDst).mode & 0o777) === 0o777, "cpSync preserves dir mode bypassing umask");
  try { fs.cpSync(cpSrc, dir + "/no-rec"); throw new Error("expected"); }
  catch (e) { check(e.code === "ERR_FS_EISDIR" && e.message === "Recursive option not enabled, cannot copy a directory: " + cpSrc + "/", "cpSync dir no recursive"); }
  try { fs.cpSync(cpSrc, cpSrc + "/sub", { recursive: true }); throw new Error("expected"); }
  catch (e) { check(e.code === "ERR_FS_CP_EINVAL" && e.message === "Cannot copy " + cpSrc + "/ to a subdirectory of self " + cpSrc + "/sub", "cpSync into self"); }
  try { fs.cpSync(f1, f1); throw new Error("expected"); }
  catch (e) { check(e.code === "ERR_FS_CP_EINVAL" && e.message === "src and dest cannot be the same " + f1, "cpSync same file"); }
  try { fs.cpSync(f1, f2, { force: false, errorOnExist: true }); throw new Error("expected"); }
  catch (e) { check(e.name === "SystemError" && e.code === "ERR_FS_CP_EEXIST" && e.errno === 17 && e.syscall === "cp" && e.path === f2 && e.info && e.info.code === "EEXIST" && e.message === "Target already exists: cp returned EEXIST (" + f2 + " already exists) " + f2, "cpSync errorOnExist"); }
  try { fs.cpSync(cpSrc, f2, { recursive: true }); throw new Error("expected"); }
  catch (e) { check(e.code === "ERR_FS_CP_DIR_TO_NON_DIR" && e.message === "Cannot overwrite non-directory " + f2 + " with directory " + cpSrc, "cpSync dir->file"); }
  try { fs.cpSync(f1, cpSrc, { recursive: true }); throw new Error("expected"); }
  catch (e) { check(e.code === "ERR_FS_CP_NON_DIR_TO_DIR" && e.message === "Cannot overwrite directory " + cpSrc + " with non-directory " + f1, "cpSync file->dir"); }
  const symToSrc = dir + "/sym-to-src";
  fs.symlinkSync(cpSrc, symToSrc);
  try { fs.cpSync(cpSrc, symToSrc + "/child", { recursive: true }); throw new Error("expected"); }
  catch (e) { check(e.code === "ERR_FS_CP_EINVAL" && e.message === "Cannot copy " + cpSrc + "/ to a subdirectory of self " + symToSrc + "/child", "cpSync symlink into self"); }
  try { fs.cpSync(f1, dir + "/async-filter-out", { filter: async () => true }); throw new Error("expected"); }
  catch (e) { check(e.code === "ERR_INVALID_RETURN_VALUE" && e.message === 'Expected boolean to be returned from the "filter" function but got an instance of Promise.', "cpSync async filter"); }
  try { fs.cpSync(f1, dir + "/bad-opt", { recursive: 1 }); throw new Error("expected"); }
  catch (e) { check(e.code === "ERR_INVALID_ARG_TYPE", "cpSync bad recursive option"); }
  try { fs.rmSync(cpSrc); throw new Error("expected"); }
  catch (e) { check(e.name === "SystemError" && e.code === "ERR_FS_EISDIR" && e.errno === 21 && e.syscall === "rm" && e.path === cpSrc && e.info && e.info.code === "EISDIR" && e.message === "Path is a directory: rm returned EISDIR (is a directory) " + cpSrc, "rmSync dir no recursive"); }
  try { fs.rmSync(f2, { maxRetries: -1 }); throw new Error("expected"); }
  catch (e) { check(e.code === "ERR_OUT_OF_RANGE", "rmSync bad maxRetries"); }
  try { fs.rmSync(f2, { retryDelay: -1 }); throw new Error("expected"); }
  catch (e) { check(e.code === "ERR_OUT_OF_RANGE", "rmSync bad retryDelay"); }
  let deep = dir + "/deep";
  fs.mkdirSync(deep);
  for (let i = 0; i < 40; i++) {
    deep += "/d" + i;
    fs.mkdirSync(deep);
  }
  fs.writeFileSync(deep + "/leaf.txt", "leaf");
  fs.rmSync(dir + "/deep", { recursive: true });
  check(!fs.existsSync(dir + "/deep"), "iterative rmSync deep tree");
}
`;

export const m3p2FsAsyncSource = `
import fs, {readFile} from "node:fs";
import promises, {open, writeFile} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import {AsyncLocalStorage} from "node:async_hooks";
import {Buffer} from "node:buffer";
import {argv, platform} from "node:process";
import {pipeline} from "node:stream/promises";
import {once} from "node:events";
function check(ok, message) { if (!ok) throw new Error(message); }
async function typedWrite(path: string): Promise<void> {
  await writeFile(path, "hé");
}
async function checkAsyncReaddir(dir: string): Promise<void> {
  const sorted = dir + "/sorted-async";
  await promises.mkdir(sorted);
  for (const name of ["zeta", "Alpha", "beta", "_x", "10", "9", "B", "c0", "d1", "apple", "Zebra", "mango", "é"])
    fs.writeFileSync(sorted + "/" + name, "");
  const expectedOrder = "10 9 Alpha B Zebra _x apple beta c0 d1 mango zeta é";
  check((await promises.readdir(sorted)).join(" ") === expectedOrder, "fsp.readdir sorted");
  const cbOrder = await new Promise((resolve, reject) => {
    fs.readdir(sorted, (err, list) => err ? reject(err) : resolve(list.join(" ")));
  });
  check(cbOrder === expectedOrder, "fs.readdir sorted");
  const bfs = dir + "/bfs-async";
  fs.mkdirSync(bfs + "/d1/sub", { recursive: true });
  fs.mkdirSync(bfs + "/c0");
  fs.writeFileSync(bfs + "/d1/sub/g", "g");
  fs.writeFileSync(bfs + "/d1/f", "f");
  fs.writeFileSync(bfs + "/c0/h", "h");
  fs.writeFileSync(bfs + "/top", "t");
  const recursive = await promises.readdir(bfs, { recursive: true });
  check(recursive.slice(0, 3).join(" ") === "c0 d1 top", "fsp.readdir recursive root");
  check([...recursive].sort().join(" ") === "c0 c0/h d1 d1/f d1/sub d1/sub/g top", "fsp.readdir recursive entries");
}
export async function run(): Promise<number> {
  const base = argv[1] && argv[1].startsWith("/") ? argv[1] : "/tmp";
  const dir = fs.mkdtempSync(base + "/tint-async-fs-");
  let stage = "identity";
  try {
    const path = dir + "/file";
    check(fs.promises === promises && (await import("node:fs/promises")).open === open, "identity");
    stage = "promise write";
    await typedWrite(path);
    const store = new AsyncLocalStorage();
    let returned = false;
    stage = "callback read";
    await new Promise((resolve, reject) => {
      store.run("submitted", () => {
        readFile(path, "utf8", (error, data) => {
          try {
            check(returned && store.getStore() === "submitted", "async callback context");
            if (error) throw error;
            check(data === "hé", "callback data");
            resolve();
          } catch (failure) { reject(failure); }
        });
      });
      returned = true;
    });
    stage = "file handle";
    const fdDir = platform === "linux" ? "/proc/self/fd" : "/dev/fd";
    const isClosedInChild = (fd: number): boolean => {
      const child = spawnSync("/bin/sh", ["-c", "if [ -e " + fdDir + "/" + String(fd) + " ]; then echo LEAKED; else echo closed; fi"], { encoding: "utf8" });
      return child.status === 0 && child.stdout.trim() === "closed";
    };
    const handle = await open(path, "r");
    check(isClosedInChild(handle.fd), "fsp.open cloexec");
    const bytes = Buffer.alloc(4);
    const pending = handle.read(bytes, 1, 3, 0);
    const closing = handle.close();
    const result = await pending;
    check(result.bytesRead === 3 && result.buffer === bytes && bytes[1] === 104, "descriptor read");
    await closing;
    check(handle.fd === -1, "descriptor close");
    await new Promise((resolve, reject) => {
      fs.access(path, (...args) => {
        if (args[0]) reject(args[0]);
        else if (args.length !== 1) reject(new Error("status callback arity"));
        else resolve();
      });
    });
    try { await promises.readFile(path + ".missing"); return 2; }
    catch (error) { check(error.code === "ENOENT" && error.path === path + ".missing", "filesystem error"); }
    try { await promises.readFile(path, {signal: AbortSignal.abort("stop")}); return 3; }
    catch (error) { check(error.code === "ABORT_ERR" && error.cause === "stop", "abort"); }
    stage = "streams";
    const copied = dir + "/copy";
    const reader = fs.createReadStream(path, {highWaterMark: 1});
    const writer = fs.createWriteStream(copied, {highWaterMark: 1});
    const opened = [];
    reader.on("open", (rfd) => { opened.push("open"); check(isClosedInChild(rfd), "createReadStream cloexec"); });
    reader.on("ready", () => opened.push("ready"));
    writer.on("open", (wfd) => { check(isClosedInChild(wfd), "createWriteStream cloexec"); });
    await pipeline(reader, writer);
    check(await promises.readFile(copied, "utf8") === "hé", "pipe data");
    check(reader.bytesRead === 3 && writer.bytesWritten === 3, "pipe counts");
    check(opened.join(",") === "open,ready", "open order");
    let contents = "";
    for await (const chunk of fs.createReadStream(path, {encoding:"utf8", highWaterMark:1}))
      contents += chunk;
    check(contents === "hé", "streaming UTF-8 decode");
    const webHandle = await open(path, "r");
    try {
      const webReader = webHandle.readableWebStream().getReader();
      const data = await webReader.read();
      check(!data.done && Buffer.from(data.value).toString() === "hé", "Web stream");
      await webReader.cancel();
    } finally { await webHandle.close(); }
    stage = "directory";
    const directory = await promises.opendir(dir);
    let entries = 0;
    for await (const entry of directory) {
      check(entry.isFile(), "directory item");
      entries++;
    }
    check(entries === 2, "directory items");
    await checkAsyncReaddir(dir);
    stage = "watchers";
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort("watch timeout"), 10000);
    try {
      const watcher = fs.watch(path, {signal:controller.signal});
      check(watcher.unref().ref() === watcher, "watcher references");
      const changed = once(watcher, "change", {signal:controller.signal});
      await promises.appendFile(path, "!");
      const [kind, name] = await changed;
      check(kind === "change" && name === "file", "file event");
      const closed = once(watcher, "close");
      watcher.close();
      await closed;
      const changes = promises.watch(dir, {signal:controller.signal});
      const next = changes.next();
      let settled = false;
      const retry = setInterval(() => {
        if (!settled) promises.writeFile(dir + "/new", "x").catch(() => {});
      }, 50);
      try {
        await promises.writeFile(dir + "/new", "x");
        let event = await next;
        while (!event.done && event.value.filename !== "new") event = await changes.next();
        settled = true;
        check(!event.done && event.value.filename === "new", "promise watch event");
      } finally {
        settled = true;
        clearInterval(retry);
      }
      await changes.return();
      const stat = new Promise((resolve, reject) => {
        const unsubscribe = () => fs.unwatchFile(path);
        controller.signal.addEventListener("abort", () => { unsubscribe(); reject(controller.signal.reason); }, {once:true});
        fs.watchFile(path, {interval: 20}, (current, previous) => {
          unsubscribe();
          if (current.size === 5 && previous.size === 4) resolve();
          else reject(new Error("stat watcher size"));
        });
      });
      await promises.appendFile(path, "?");
      await stat;
    } finally {
      clearTimeout(deadline);
      controller.abort();
    }
    stage = "cp-async";
    await checkCpAsync(dir);
  } catch (error) {
    console.log(stage + ": " + String(error));
    throw error;
  } finally { fs.rmSync(dir, {recursive:true,force:true}); }
  return 42;
}
async function checkCpAsync(dir) {
  const src = dir + "/cp-async-src";
  fs.mkdirSync(src + "/skip", { recursive: true });
  fs.chmodSync(src, 0o777);
  fs.writeFileSync(src + "/keep.txt", "keep");
  fs.writeFileSync(src + "/skip/s.txt", "skip");
  const dst1 = dir + "/cp-async-dst1";
  await promises.cp(src, dst1, {
    recursive: true,
    filter: async (s) => !s.includes("/skip"),
  });
  check(fs.existsSync(dst1 + "/keep.txt") && !fs.existsSync(dst1 + "/skip"), "fsp.cp async filter");
  check((fs.statSync(dst1).mode & 0o777) === 0o777, "fsp.cp preserves dir mode bypassing umask");
  const dst2 = dir + "/cp-async-dst2";
  await new Promise((resolve, reject) => {
    fs.cp(src, dst2, {
      recursive: true,
      filter: async (s) => !s.includes("/skip"),
    }, (err) => err ? reject(err) : resolve());
  });
  check(fs.existsSync(dst2 + "/keep.txt") && !fs.existsSync(dst2 + "/skip"), "fs.cp async filter");
  const fifo = dir + "/pipe";
  const mk = spawnSync("mkfifo", [fifo]);
  check(mk.status === 0, "mkfifo top");
  try { fs.cpSync(fifo, dir + "/pipe-sync"); throw new Error("expected"); }
  catch (e) { check(e.code === "ERR_FS_CP_FIFO_PIPE", "cpSync top-level fifo"); }
  try { await promises.cp(fifo, dir + "/pipe-async"); throw new Error("expected"); }
  catch (e) { check(e.name === "SystemError" && e.code === "ERR_FS_CP_FIFO_PIPE" && e.syscall === "cp", "fsp.cp top-level fifo"); }
  const dwf = dir + "/dwf";
  fs.mkdirSync(dwf);
  fs.writeFileSync(dwf + "/a.txt", "a");
  check(spawnSync("mkfifo", [dwf + "/p"]).status === 0, "mkfifo child");
  fs.cpSync(dwf, dir + "/dwf-sync", { recursive: true });
  check(fs.readdirSync(dir + "/dwf-sync").join(",") === "a.txt", "cpSync dir with fifo skips fifo");
  try { await promises.cp(dwf, dir + "/dwf-async", { recursive: true }); throw new Error("expected"); }
  catch (e) { check(e.name === "SystemError" && e.code === "ERR_FS_CP_FIFO_PIPE" && e.syscall === "cp", "fsp.cp dir with fifo rejects"); }
}
`;

export const m3p3ProcessTtySource = String.raw`
import children, { ChildProcess, spawnSync, exec, execFile, execSync, spawn } from "node:child_process";
import tty, { isatty } from "node:tty";
import { once } from "node:events";
import { clearLine, cursorTo, moveCursor } from "node:readline";
import { Writable } from "node:stream";
import { openSync, closeSync } from "node:fs";
import { promisify } from "node:util";

export async function run(): Promise<number> {
  if (children.spawn !== spawn || tty.isatty !== isatty) return 1;
  const fd = openSync("/dev/null", "r");
  try { if (isatty(-1) || isatty(fd)) return 2; }
  finally { closeSync(fd); }
  let controls = "";
  const terminal = new Writable({ write(chunk, encoding, done) { controls += chunk.toString(); done(); } });
  clearLine(terminal, -1);
  cursorTo(terminal, 2, 3);
  moveCursor(terminal, -1, 2);
  const controlsWritten = once(terminal, "finish");
  terminal.end();
  await controlsWritten;
  if (controls !== "\x1b[1K\x1b[4;3H\x1b[1D\x1b[2B") return 3;
  const child = spawnSync("/bin/sh", ["-c", "printf output; printf failure >&2; exit 5"], { encoding: "utf8" });
  if (child.status !== 5 || child.stdout !== "output" || child.stderr !== "failure") return 4;
  const directory: string = "/tmp";
  const environment = spawnSync("/bin/sh", ["-c", "printf %s $PROBE"], { cwd: directory, env: { PROBE:"env" }, encoding:"utf8" });
  if (environment.stdout !== "env") return 5;
  if (execSync("/bin/cat", { input:"supplied", encoding:"utf8" }) !== "supplied") return 6;
  const timeout = spawnSync("/bin/sleep", ["1"], { timeout:30 });
  if (timeout.error?.code !== "ETIMEDOUT" || timeout.signal !== "SIGTERM") return 7;
  const missing = spawnSync("/tint-no-such-program");
  if (missing.error?.code !== "ENOENT" || missing.status !== null) return 8;
  const asyncChild = spawn("/bin/cat");
  const done = once(asyncChild, "close");
  let output = "";
  const read = (async () => { for await (const piece of asyncChild.stdout) output += piece.toString(); })();
  asyncChild.stdin.end("hello");
  const [code] = await done;
  await read;
  if (code !== 0 || output !== "hello") {
    console.log("cat exit=" + code + " output=" + JSON.stringify(output));
    return 9;
  }
  const result = await new Promise((resolve, reject) =>
    execFile("/bin/sh", ["-c", "printf ok"], (err, stdout) => err ? reject(err) : resolve(stdout)));
  if (result !== "ok") return 10;
  const terminated = spawn("/bin/sleep", ["1"], { stdio:"ignore" });
  const closed = once(terminated, "close");
  if (!terminated.kill("SIGTERM") || !terminated.killed) return 11;
  const [exit, signal] = await closed;
  if (exit !== null || signal !== "SIGTERM") return 12;
  const execStatus = await checkPromisifyExec();
  return execStatus === 0 ? 42 : execStatus;
}
async function checkPromisifyExec(): Promise<number> {
  const execAsync = promisify(exec);
  const p1 = execAsync("echo hi");
  if (!(p1.child instanceof ChildProcess)) return 13;
  const r1 = await p1;
  if (r1.stdout !== "hi\n" || r1.stderr !== "") return 14;
  const execFileAsync = promisify(execFile);
  const p2 = execFileAsync("/bin/echo", ["yo"]);
  if (!(p2.child instanceof ChildProcess)) return 15;
  const r2 = await p2;
  if (r2.stdout !== "yo\n" || r2.stderr !== "") return 16;
  let caught: unknown;
  try {
    await execAsync("printf out; printf err >&2; exit 2");
    return 17;
  } catch (error) {
    caught = error;
  }
  if (
    !(caught instanceof Error) ||
    caught.code !== 2 ||
    caught.stdout !== "out" ||
    caught.stderr !== "err"
  ) return 18;
  return 0;
}
`;

export const m3p3ReadlineSource = String.raw`
import readline, { Interface, createInterface } from "node:readline";
import promises, {
  Interface as PromisesInterface,
  Readline,
  createInterface as createPromisesInterface,
} from "node:readline/promises";
import { Readable, Writable } from "node:stream";
import { Buffer } from "node:buffer";

export async function run(): Promise<number> {
  if (readline.createInterface !== createInterface || readline.promises !== promises) return 1;
  const input = new Readable({ read() {} });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const collected = [];
  const consumed = (async () => {
    for await (const line of lines) collected.push(line);
  })();
  input.push("one\r");
  input.push("\ntwo\nthree");
  input.push(null);
  await consumed;
  if (collected.join("|") !== "one|two|three") return 2;

  // Mixed CRLF/CR/LF/empty-line splitting
  const crlfIn = new Readable({ read() {} });
  const crlfRl = createInterface({ input: crlfIn, crlfDelay: Infinity });
  const crlfOut = [];
  const crlfDone = (async () => {
    for await (const line of crlfRl) crlfOut.push(line);
  })();
  crlfIn.push("a\r\nb\rc\n\nd");
  crlfIn.push(null);
  await crlfDone;
  if (JSON.stringify(crlfOut) !== JSON.stringify(["a", "b", "c", "", "d"])) return 6;

  // Large 200k-line / 8.3 MB streaming input with backpressure
  const parts = [];
  for (let i = 0; i < 200000; i++) parts.push("line number " + i + " with some padding text");
  const bytes = Buffer.from(parts.join("\n") + "\n");
  const largeIn = new Readable({ read() {} });
  const largeRl = createInterface({ input: largeIn, crlfDelay: Infinity });
  let pauseCount = 0;
  largeRl.on("pause", () => { pauseCount++; });
  let count = 0;
  let total = 0;
  const largeDone = (async () => {
    for await (const line of largeRl) {
      count++;
      total += line.length;
    }
  })();
  for (let offset = 0; offset < bytes.length; offset += 65536) {
    largeIn.push(bytes.subarray(offset, Math.min(offset + 65536, bytes.length)));
  }
  largeIn.push(null);
  await largeDone;
  if (count !== 200000 || total !== 8088890 || pauseCount === 0) return 7;

  const next = new Readable({ read() {} });
  const prompt = new Writable({ write(chunk, encoding, done) { done(); } });
  const questions = promises.createInterface({ input: next, output: prompt });
  const answer = questions.question("Ready? ");
  next.push("yes\n");
  if (await answer !== "yes") return 3;
  const controller = new AbortController();
  const canceled = questions.question("Again? ", { signal: controller.signal });
  controller.abort("stop");
  try { await canceled; return 4; }
  catch (error) { if (error.code !== "ABORT_ERR") return 5; }
  questions.close();

  // 1. Positional arguments for readline/promises and Interface constructors
  if (
    promises.createInterface !== createPromisesInterface ||
    promises.Interface !== PromisesInterface ||
    promises.Readline !== Readline
  ) return 8;
  {
    const posIn = new Readable({ read() {} });
    const posOut = new Writable({ write(_c, _e, done) { done(); } });
    const posRl = promises.createInterface(posIn, posOut);
    const posAnswer = posRl.question("Pos? ");
    posIn.push("pos\n");
    if ((await posAnswer) !== "pos") return 9;
    posRl.close();

    const ctorIn1 = new Readable({ read() {} });
    const ctorOut1 = new Writable({ write(_c, _e, done) { done(); } });
    const ctorRl1 = new PromisesInterface(ctorIn1, ctorOut1);
    if (ctorRl1.input !== ctorIn1 || ctorRl1.output !== ctorOut1) return 10;
    ctorRl1.close();

    const ctorIn2 = new Readable({ read() {} });
    const ctorOut2 = new Writable({ write(_c, _e, done) { done(); } });
    const ctorRl2 = new Interface(ctorIn2, ctorOut2);
    if (ctorRl2.input !== ctorIn2 || ctorRl2.output !== ctorOut2) return 11;
    ctorRl2.close();
  }

  // 2. Input stream 'error' forwarding, async-iterator rejection, and close cleanup
  {
    const errIn = new Readable({ read() {} });
    const errRl = createInterface({ input: errIn });
    const seen = [];
    errRl.on("error", (err) => { seen.push(err.message); });
    errIn.destroy(new Error("boom"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (seen.length !== 1 || seen[0] !== "boom") return 12;
    errRl.close();
  }
  {
    const iterIn = new Readable({ read() {} });
    const iterRl = createInterface({ input: iterIn });
    const iterPromise = (async () => {
      for await (const _line of iterRl) {
        // should reject before yielding
      }
    })();
    queueMicrotask(() => iterIn.destroy(new Error("iter boom")));
    let rejected = "";
    try {
      await iterPromise;
      return 13;
    } catch (err) {
      rejected = err.message;
    }
    if (rejected !== "iter boom") return 14;
  }
  {
    const cleanupIn = new Readable({ read() {} });
    const cleanupRl = createInterface({ input: cleanupIn });
    let rlErrored = false;
    cleanupRl.on("error", () => { rlErrored = true; });
    cleanupRl.close();
    let inputErrored = false;
    cleanupIn.on("error", () => { inputErrored = true; });
    cleanupIn.emit("error", new Error("after close"));
    if (rlErrored || !inputErrored) return 15;
  }

  // 3. rl.line, rl.cursor, and rl.getCursorPos()
  {
    const curIn = new Readable({ read() {} });
    const curOut = new Writable({ write(_c, _e, done) { done(); } });
    curOut.columns = 10;
    const curRl = createInterface({ input: curIn, output: curOut, terminal: true, prompt: "> " });
    if (curRl.line !== "" || curRl.cursor !== 0) return 16;
    const p0 = curRl.getCursorPos();
    if (p0.rows !== 0 || p0.cols !== 2) return 17;
    curRl.write("abc");
    if (curRl.line !== "abc" || curRl.cursor !== 3) return 18;
    const p1 = curRl.getCursorPos();
    if (p1.rows !== 0 || p1.cols !== 5) return 19;
    curRl.write("defgh");
    const p2 = curRl.getCursorPos();
    if (p2.rows !== 1 || p2.cols !== 0) return 20;
    curRl.write("i");
    const p3 = curRl.getCursorPos();
    if (p3.rows !== 1 || p3.cols !== 1) return 21;
    curRl.write(undefined, { name: "return" });
    if (curRl.line !== "" || curRl.cursor !== 0) return 22;
    curRl.setPrompt("1234567890\n> ");
    const p4 = curRl.getCursorPos();
    if (p4.rows !== 1 || p4.cols !== 2) return 23;
    curRl.close();
  }

  // 4. readline/promises.Readline
  {
    const chunks = [];
    const out = new Writable({
      write(chunk, _enc, done) {
        chunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        done();
      },
    });
    const writer = new Readline(out);
    if (
      writer.cursorTo(1, 2) !== writer ||
      writer.moveCursor(1, -1) !== writer ||
      writer.clearLine(0) !== writer ||
      writer.clearScreenDown() !== writer
    ) return 24;
    if (chunks.length !== 0) return 25;
    await writer.commit();
    if (chunks.join("") !== "\u001b[3;2H\u001b[1C\u001b[1A\u001b[2K\u001b[0J") return 26;

    chunks.length = 0;
    if (writer.cursorTo(0).clearLine(-1).rollback() !== writer) return 27;
    await writer.commit();
    if (chunks.join("") !== "") return 28;

    const autoChunks = [];
    const autoOut = new Writable({
      write(chunk, _enc, done) {
        autoChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        done();
      },
    });
    const autoWriter = new Readline(autoOut, { autoCommit: true });
    autoWriter.cursorTo(0).clearLine(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (autoChunks.length !== 2 || autoChunks[0] !== "\u001b[1G" || autoChunks[1] !== "\u001b[0K") return 29;

    const checkThrow = (fn, expectedCode) => {
      try {
        fn();
        return false;
      } catch (err) {
        return err.code === expectedCode;
      }
    };
    if (!checkThrow(() => new Readline(null), "ERR_INVALID_ARG_TYPE")) return 30;
    if (!checkThrow(() => new Readline(out, { autoCommit: 1 }), "ERR_INVALID_ARG_TYPE")) return 31;
    if (!checkThrow(() => new Readline(out).cursorTo("a"), "ERR_INVALID_ARG_TYPE")) return 32;
    if (!checkThrow(() => new Readline(out).cursorTo(1.5), "ERR_OUT_OF_RANGE")) return 33;
    if (!checkThrow(() => new Readline(out).clearLine(2), "ERR_OUT_OF_RANGE")) return 34;
  }

  // 5. historySize validation
  {
    const hIn = new Readable({ read() {} });
    const hZero = createInterface({ input: hIn, historySize: 0 });
    hZero.close();

    const checkHistoryErr = (value, expectedName, expectedCode) => {
      const i = new Readable({ read() {} });
      try {
        const r = createInterface({ input: i, historySize: value });
        r.close();
        return false;
      } catch (err) {
        return err.name === expectedName && err.code === expectedCode;
      }
    };
    if (!checkHistoryErr(-1, "RangeError", "ERR_OUT_OF_RANGE")) return 35;
    if (!checkHistoryErr(NaN, "RangeError", "ERR_OUT_OF_RANGE")) return 36;
    if (!checkHistoryErr("10", "TypeError", "ERR_INVALID_ARG_TYPE")) return 37;
  }

  return 42;
}
`;

export const m3p4TypedSource = `
import { DatabaseSync } from "node:sqlite";
export function run(node26: boolean = true): number {
  const db = new DatabaseSync(":memory:");
  try {
    const input: bigint = 9007199254740993n;
    const stmt = db.prepare("SELECT ? AS value");
    stmt.setReadBigInts(true);
    if (stmt.get(input)?.value !== input) return 2;
    db.exec("CREATE TABLE seq (value INTEGER); INSERT INTO seq VALUES (11), (22)");
    const select = db.prepare("SELECT value FROM seq ORDER BY value");
    const firstPass = select.iterate();
    const r1 = firstPass.next();
    const r2 = firstPass.next();
    const r3 = firstPass.next();
    if (r1.done || r1.value.value !== 11 || r2.done || r2.value.value !== 22 || !r3.done)
      return 3;
    if (node26) {
      if (r3.value !== null) return 4;
      const old = select.iterate();
      const step1 = old.next();
      if (step1.done || step1.value.value !== 11) return 5;
      if (select.get()?.value !== 11) return 6;
      let staleCode: string = "";
      let staleMessage: string = "";
      try {
        old.next();
        return 7;
      } catch (error) {
        staleCode = (error as { code?: string }).code ?? "";
        staleMessage = (error as Error).message;
      }
      if (staleCode !== "ERR_INVALID_STATE" || staleMessage !== "iterator was invalidated")
        return 8;
      const returned = old.return?.();
      if (!returned?.done || returned.value !== null) return 9;
      const afterReturn = old.next();
      if (!afterReturn.done || afterReturn.value !== null) return 10;
      db.close();
      let closedNextCode: string = "";
      try {
        old.next();
        return 11;
      } catch (error) {
        closedNextCode = (error as { code?: string }).code ?? "";
      }
      let closedReturnCode: string = "";
      try {
        old.return?.();
        return 12;
      } catch (error) {
        closedReturnCode = (error as { code?: string }).code ?? "";
      }
      if (closedNextCode !== "ERR_INVALID_STATE" || closedReturnCode !== "ERR_INVALID_STATE")
        return 13;
    }
    return 42;
  } finally {
    if (db.isOpen) db.close();
  }
}
`;

export const m3p4UntypedSource = stripTypeScriptTypes(m3p4TypedSource);

export const m3p4MixedSource = `
import sqlite, { DatabaseSync, constants } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
function expect(test, name) { if (!test) throw new Error(name); }
export function run(node26 = true): number {
  expect(sqlite.DatabaseSync === DatabaseSync, "ESM identity");
  const db = new DatabaseSync(":memory:", { readBigInts: true });
  try {
    expect(db.isOpen && !db.isTransaction && db.location() === null, "database state");
    db.exec("CREATE TABLE t (id INTEGER, name TEXT, data BLOB); BEGIN");
    expect(db.isTransaction, "transaction begin");
    const insert = db.prepare("INSERT INTO t VALUES (?, :name, ?)");
    const change = insert.run({name:"sample"}, 9223372036854775807n, new Uint8Array([0, 255]));
    expect(change.changes === 1n, "change count");
    db.exec("COMMIT");
    const select = db.prepare("SELECT id, name, data FROM t");
    const row = select.get();
    expect(Object.getPrototypeOf(row) === null && row.id === 9223372036854775807n, "row and bigint");
    expect(row.data instanceof Uint8Array && row.data[1] === 255, "blob");
    expect(select.columns()[1].name === "name", "columns");
    select.setReturnArrays(true);
    expect(select.all()[0][1] === "sample", "arrays");
    const iterator = select.iterate();
    expect(iterator.next().value[1] === "sample" && iterator.next().done, "iterator");
    const named = db.prepare("SELECT :known AS result");
    named.setAllowUnknownNamedParameters(true);
    expect(named.get({ known:"yes", ignored:1 }).result === "yes", "named options");
    named.setAllowBareNamedParameters(false);
    expect(named.get({ ":known":"explicit" }).result === "explicit", "explicit name");
    expect(named.sourceSQL.includes("SELECT") && named.expandedSQL.includes("'explicit'"), "SQL introspection");
    expect(typeof constants.SQLITE_CHANGESET_ABORT === "number", "constants");
    if (node26) {
      try { db.prepare("  -- empty"); return 4; }
      catch (error) { expect(error instanceof TypeError && error.code === "ERR_INVALID_ARG_VALUE", "empty SQL"); }
    }
    try { db.prepare("SELECT ?").get(9223372036854775808n); return 5; }
    catch (error) { expect(error instanceof TypeError && error.code === "ERR_INVALID_ARG_VALUE", "binding overflow"); }
    try { db.exec("SELECT FROM"); return 2; }
    catch (error) { expect(error.code === "ERR_SQLITE_ERROR" && error.errcode === 1, "coded error"); }
    // 64-bit integer safe-range boundaries, changes/lastInsertRowid, shared-shape row isolation, ambiguous/cleared bindings.
    const numDb = new DatabaseSync(":memory:");
    try {
      numDb.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, val INTEGER, txt TEXT, raw BLOB)");
      const ins = numDb.prepare("INSERT INTO items (val, txt, raw) VALUES (?, ?, ?)");
      const r1 = ins.run(9007199254740991n, "", new Uint8Array(0));
      const r2 = ins.run(-9007199254740991n, "héllo 🚀", new Uint8Array([1, 2]));
      expect(r1.changes === 1 && r1.lastInsertRowid === 1 && r2.changes === 1 && r2.lastInsertRowid === 2, "number run stats");
      const upd = numDb.prepare("UPDATE items SET txt = ? WHERE id = ?");
      const r3 = upd.run("updated", 1);
      expect(r3.changes === 1 && r3.lastInsertRowid === 2, "update preserves rowid");
      const allRows = numDb.prepare("SELECT id, val, txt, raw FROM items ORDER BY id").all();
      expect(allRows.length === 2 && allRows[0].val === 9007199254740991 && allRows[0].txt === "updated" && allRows[0].raw.length === 0, "row 0");
      expect(allRows[1].val === -9007199254740991 && allRows[1].txt === "héllo 🚀" && allRows[1].raw[0] === 1 && allRows[1].raw[1] === 2, "row 1");
      expect(numDb.prepare("SELECT ? AS empty").get("").empty === "", "empty text");
      allRows[0].extra = 99;
      allRows[0].txt = "changed";
      expect(allRows[1].extra === undefined && allRows[1].txt === "héllo 🚀", "shared row shape isolation");
      for (const unsafe of [9007199254740992n, -9007199254740992n]) {
        try { numDb.prepare("SELECT ? AS v").get(unsafe); return 6; }
        catch (error) { expect(error instanceof RangeError && error.code === "ERR_OUT_OF_RANGE", "unsafe int64"); }
      }
      const ambig = numDb.prepare("SELECT :a AS x, @a AS y");
      try { ambig.get({ a: 1 }); return 7; }
      catch (error) { expect(error.code === "ERR_INVALID_STATE", "ambiguous bare param"); }
      const disambig = ambig.get({ ":a": 10, "@a": 20 });
      expect(disambig.x === 10 && disambig.y === 20, "explicit disambig");
      const partial = numDb.prepare("SELECT ? AS a, ? AS b");
      expect(partial.get(1, 2).b === 2 && partial.get(3).b === null, "clear stale bindings on fewer args");
      if (node26) {
        const outcome = (fn) => {
          try { return { ok: fn() }; }
          catch (error) { return { code: error.code, message: error.message }; }
        };
        for (const action of ["get", "all", "run", "iterate", "close"]) {
          const iterDb = new DatabaseSync(":memory:");
          iterDb.exec("CREATE TABLE sample (value INTEGER); INSERT INTO sample VALUES (11), (22)");
          const statement = iterDb.prepare("SELECT value FROM sample ORDER BY value");
          const old = statement.iterate();
          const first = old.next();
          expect(Object.getPrototypeOf(first) === null && !first.done && first.value.value === 11, "oracle first " + action);
          let replacement;
          const exec = outcome(() => {
            if (action === "close") return iterDb.close();
            if (action === "iterate") {
              replacement = statement.iterate();
              return replacement.next();
            }
            return statement[action]();
          });
          if (action === "get") expect(exec.ok.value === 11, "oracle get");
          else if (action === "all") expect(exec.ok.length === 2 && exec.ok[0].value === 11 && exec.ok[1].value === 22, "oracle all");
          else if (action === "run") expect(exec.ok.changes === 2 && exec.ok.lastInsertRowid === 2, "oracle run");
          else if (action === "iterate") expect(!exec.ok.done && exec.ok.value.value === 11, "oracle iterate");
          else expect(exec.ok === undefined && exec.code === undefined, "oracle close");
          const stale = outcome(() => old.next());
          const staleAgain = outcome(() => old.next());
          const returned = outcome(() => old.return());
          const afterReturn = outcome(() => replacement?.next());
          const staleAfterReturn = outcome(() => old.next());
          if (action === "close") {
            expect(stale.code === "ERR_INVALID_STATE" && stale.message === "statement has been finalized", "close stale");
            expect(returned.code === "ERR_INVALID_STATE" && returned.message === "statement has been finalized", "close return");
            expect(staleAfterReturn.code === "ERR_INVALID_STATE" && staleAfterReturn.message === "statement has been finalized", "close after");
          } else {
            expect(stale.code === "ERR_INVALID_STATE" && stale.message === "iterator was invalidated", "stale " + action);
            expect(staleAgain.code === "ERR_INVALID_STATE" && staleAgain.message === "iterator was invalidated", "stale again " + action);
            expect(Object.getPrototypeOf(returned.ok) === null && returned.ok.done === true && returned.ok.value === null, "return " + action);
            expect(staleAfterReturn.ok.done === true && staleAfterReturn.ok.value === null, "after return " + action);
            if (action === "iterate") {
              expect(!afterReturn.ok.done && afterReturn.ok.value.value === 11, "iterate rewind");
              replacement.return();
            }
          }
          if (iterDb.isOpen) iterDb.close();
        }
        // Completed/returned iterators stay done, never rewind replacement iterators, and allow repeat iteration.
        const edgeDb = new DatabaseSync(":memory:");
        try {
          edgeDb.exec("CREATE TABLE seq (v INTEGER); INSERT INTO seq VALUES (11), (22), (33)");
          const st = edgeDb.prepare("SELECT v FROM seq ORDER BY v");
          const doneIt = st.iterate();
          expect(doneIt.next().value.v === 11 && doneIt.next().value.v === 22 && doneIt.next().value.v === 33, "full pass");
          const end = doneIt.next();
          expect(end.done === true && end.value === null, "normal completion");
          expect(st.get().v === 11, "get after completion");
          const afterDone = doneIt.next();
          expect(afterDone.done === true && afterDone.value === null, "next after completion+get");
          const rep = st.iterate();
          expect(rep.next().value.v === 11, "replacement 1");
          expect(doneIt.return().done === true, "done return");
          expect(rep.next().value.v === 22, "done return does not rewind replacement");
          rep.return();
          const early = st.iterate();
          expect(early.next().value.v === 11 && early.return().done === true, "early return");
          const rep2 = st.iterate();
          expect(rep2.next().value.v === 11, "rep2 1");
          expect(early.return().done === true, "repeat early return");
          expect(rep2.next().value.v === 22, "returned iterator does not rewind rep2");
          rep2.return();
          // Unstepped iterator invalidated by get() and by second iterate().
          const unstepped = st.iterate();
          expect(st.get().v === 11, "get after unstepped");
          expect(outcome(() => unstepped.next()).message === "iterator was invalidated", "unstepped invalidated");
          unstepped.return();
          // Failed binding invalidates active iterator.
          const paramSt = edgeDb.prepare("SELECT v FROM seq WHERE v >= :min ORDER BY v");
          const failBindIt = paramSt.iterate({ min: 0 });
          expect(failBindIt.next().value.v === 11, "failBind first");
          expect(outcome(() => paramSt.get({ min: 0, nope: 1 })).code === "ERR_INVALID_STATE", "unknown named error");
          expect(outcome(() => failBindIt.next()).message === "iterator was invalidated", "failed bind invalidates");
          failBindIt.return();
          const throwIt = paramSt.iterate({ min: 0 });
          expect(throwIt.next().value.v === 11, "throw first");
          expect(outcome(() => paramSt.get({ get min() { throw new Error("getter-boom"); } })).message === "getter-boom", "getter throw");
          expect(outcome(() => throwIt.next()).message === "iterator was invalidated", "getter throw invalidates");
          throwIt.return();
          // Reentrant execution from a parameter getter reports statement is already being executed.
          const reentOld = paramSt.iterate({ min: 0 });
          expect(reentOld.next().value.v === 11, "reent first");
          let innerGet, innerNext, innerReturn;
          const reentRes = paramSt.get({
            get min() {
              innerGet = outcome(() => paramSt.get({ min: 20 }));
              innerNext = outcome(() => reentOld.next());
              innerReturn = outcome(() => reentOld.return());
              return 0;
            },
          });
          expect(reentRes.v === 11, "reent outer ok");
          expect(innerGet.code === "ERR_INVALID_STATE" && innerGet.message === "statement is already being executed", "reent get");
          expect(innerNext.code === "ERR_INVALID_STATE" && innerNext.message === "statement is already being executed", "reent next");
          expect(innerReturn.code === "ERR_INVALID_STATE" && innerReturn.message === "statement is already being executed", "reent return");
          reentOld.return();
          // Step error keeps iterator uncompleted until return() or later invalidation.
          edgeDb.exec("CREATE TABLE uniq (v INTEGER UNIQUE); INSERT INTO uniq VALUES (11)");
          const insUniq = edgeDb.prepare("INSERT INTO uniq VALUES (?) RETURNING v");
          const errIt = insUniq.iterate(11);
          expect(outcome(() => errIt.next()).code === "ERR_SQLITE_ERROR", "step error 1");
          expect(outcome(() => errIt.next()).code === "ERR_SQLITE_ERROR", "step error 2");
          expect(errIt.return().done === true, "step error return");
        } finally {
          if (edgeDb.isOpen) edgeDb.close();
        }
        // Handle lifetime across statement slot reuse after database close.
        const dbA = new DatabaseSync(":memory:");
        dbA.exec("CREATE TABLE a (v INTEGER); INSERT INTO a VALUES (11), (22)");
        const stA = dbA.prepare("SELECT v FROM a ORDER BY v");
        const itA = stA.iterate();
        expect(itA.next().value.v === 11, "dbA first");
        dbA.close();
        const dbB = new DatabaseSync(":memory:");
        try {
          dbB.exec("CREATE TABLE b (v INTEGER); INSERT INTO b VALUES (99), (100)");
          const stB = dbB.prepare("SELECT v FROM b ORDER BY v");
          const itB = stB.iterate();
          expect(itB.next().value.v === 99, "dbB first");
          expect(outcome(() => itA.next()).message === "statement has been finalized", "dbA next after slot reuse");
          expect(outcome(() => itA.return()).message === "statement has been finalized", "dbA return after slot reuse");
          expect(itB.next().value.v === 100, "dbB unaffected by finalized dbA");
          itB.return();
        } finally {
          dbB.close();
        }
      }
    } finally { numDb.close(); }
  } finally { db[Symbol.dispose](); }
  expect(!db.isOpen, "disposed");
  const directory = mkdtempSync("/tmp/tint-sqlite-fixture-");
  try {
    const path = pathToFileURL(directory + "/database.sqlite");
    const file = new DatabaseSync(path, {open:false});
    expect(!file.isOpen, "deferred open");
    try { void file.isTransaction; return 3; }
    catch (error) { expect(error.code === "ERR_INVALID_STATE", "closed state"); }
    file.open();
    try {
      file.exec("CREATE TABLE persisted (name TEXT); INSERT INTO persisted VALUES ('file')");
      expect(file.location()?.endsWith("/database.sqlite"), "database URL");
    } finally { file.close(); }
    const reader = new DatabaseSync(path, {readOnly:true});
    try { expect(reader.prepare("SELECT name FROM persisted").get().name === "file", "read only file"); }
    finally { reader[Symbol.dispose](); }
  } finally { rmSync(directory, {recursive:true, force:true}); }
  return 42;
}
`;

export const m3p5CompressionSource = `
import zlib, {
  gzip, gunzip, gzipSync, gunzipSync, deflateSync, inflateSync, deflateRawSync,
  inflateRawSync, unzipSync, brotliCompressSync, brotliDecompressSync,
  zstdCompressSync, zstdDecompressSync, createGzip, createGunzip, createInflate,
  createBrotliCompress, createBrotliDecompress, createZstdCompress,
  createZstdDecompress, constants, codes, crc32,
} from "node:zlib";
import { Buffer } from "node:buffer";
import { Readable, Writable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
export async function run(): Promise<number> {
  if (zlib.gzipSync !== gzipSync || crc32("123456789") !== 3421780262) return 1;
  if (zlib.codes !== codes || !Object.isFrozen(codes)) return 14;
  if (codes.Z_BUF_ERROR !== -5 || codes[-5] !== "Z_BUF_ERROR") return 15;
  if (codes.Z_DATA_ERROR !== -3 || codes[-3] !== "Z_DATA_ERROR") return 16;
  if (codes.Z_OK !== 0 || codes[0] !== "Z_OK") return 17;
  const text: string = "compress this 🌲";
  const input = Buffer.from(text);
  if (gunzipSync(gzipSync(input)).toString() !== text) return 2;
  if (unzipSync(deflateSync(input)).toString() !== text) return 3;
  if (inflateSync(deflateSync(input)).toString() !== text) return 4;
  if (inflateRawSync(deflateRawSync(input)).toString() !== text) return 5;
  if (brotliDecompressSync(brotliCompressSync(input)).toString() !== text) return 6;
  if (zstdDecompressSync(zstdCompressSync(input)).toString() !== text) return 7;
  const isTruncatedError = (error: unknown): boolean =>
    error instanceof Error &&
    error.name === "Error" &&
    error.message === "unexpected end of file" &&
    (error as { code?: unknown }).code === "Z_BUF_ERROR" &&
    (error as { errno?: unknown }).errno === -5 &&
    Object.keys(error).join(",") === "errno,code";
  const truncatedGzip = (gzipSync(input) as Buffer).subarray(0, 8);
  const truncatedBrotli = (brotliCompressSync("hello hello hello hello") as Buffer).subarray(0, 4);
  for (const fn of [
    () => gunzipSync(truncatedGzip),
    () => inflateSync(Buffer.alloc(0)),
    () => brotliDecompressSync(truncatedBrotli),
  ]) {
    let caught: unknown;
    try { fn(); return 8; } catch (error) { caught = error; }
    if (!isTruncatedError(caught)) return 9;
  }
  const cbTruncated = await new Promise<unknown>((resolve) => {
    gunzip(truncatedGzip, (error) => resolve(error));
  });
  if (!isTruncatedError(cbTruncated)) return 18;
  const streamTruncated = await new Promise<unknown>((resolve) => {
    const decoder = createGunzip();
    decoder.on("error", (error) => resolve(error));
    decoder.on("data", () => {});
    decoder.end(truncatedGzip);
  });
  if (!isTruncatedError(streamTruncated)) return 19;
  let pipeTruncated: unknown;
  try {
    await pipeline(
      Readable.from([truncatedGzip]),
      createGunzip(),
      new Writable({ write(_c, _e, done) { done(); } }),
    );
    return 20;
  } catch (error) {
    pipeTruncated = error;
  }
  if (!isTruncatedError(pipeTruncated)) return 21;
  // Non-object options are ignored (like Node).
  if (gunzipSync((gzipSync as any)("a", 5)).toString() !== "a") return 22;
  if (gunzipSync((gzipSync as any)("a", null)).toString() !== "a") return 23;
  if (!((createGzip as any)(5) instanceof Transform)) return 24;
  // Brotli and zstd ignore level and strategy.
  if (brotliDecompressSync(brotliCompressSync("a", { level: 50, strategy: 99 })).toString() !== "a") return 25;
  if (zstdDecompressSync(zstdCompressSync("a", { level: 50, strategy: 99 })).toString() !== "a") return 26;
  // Non-number option values throw TypeError ERR_INVALID_ARG_TYPE with Node messages.
  const expectErr = (
    fn: () => unknown,
    Ctor: new (...args: any[]) => Error,
    code: string,
    message: string,
  ): boolean => {
    try { fn(); return false; }
    catch (error) {
      return error instanceof Ctor &&
        (error as { code?: unknown }).code === code &&
        error.message === message;
    }
  };
  if (!expectErr(() => (gzipSync as any)("a", { level: "9" }), TypeError, "ERR_INVALID_ARG_TYPE", 'The "options.level" property must be of type number. Received type string (\\'9\\')')) return 27;
  if (!expectErr(() => (gzipSync as any)("a", { chunkSize: "1024" }), TypeError, "ERR_INVALID_ARG_TYPE", 'The "options.chunkSize" property must be of type number. Received type string (\\'1024\\')')) return 28;
  if (!expectErr(() => (crc32 as any)("a", "1"), TypeError, "ERR_INVALID_ARG_TYPE", 'The "value" argument must be of type number. Received type string (\\'1\\')')) return 29;
  if (!expectErr(() => gzipSync("a", { chunkSize: 10 }), RangeError, "ERR_OUT_OF_RANGE", 'The value of "options.chunkSize" is out of range. It must be >= 64. Received 10')) return 30;
  if (!expectErr(() => crc32("a", -1), RangeError, "ERR_OUT_OF_RANGE", 'The value of "value" is out of range. It must be >= 0 && <= 4294967295. Received -1')) return 31;
  // Brotli and zstd params validation.
  if (!expectErr(() => brotliCompressSync("a", { params: { 9999: 1 } }), RangeError, "ERR_BROTLI_INVALID_PARAM", "9999 is not a valid Brotli parameter")) return 32;
  if (!expectErr(() => (brotliCompressSync as any)("a", { params: { 0: "x" } }), TypeError, "ERR_INVALID_ARG_TYPE", 'The "options.params[key]" property must be of type number. Received type string (\\'x\\')')) return 33;
  if (brotliDecompressSync(brotliCompressSync("a", { params: { [constants.BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING]: true } })).toString() !== "a") return 34;
  if (!expectErr(() => brotliDecompressSync(brotliCompressSync("a"), { params: { 2: 0 } }), Error, "ERR_ZLIB_INITIALIZATION_FAILED", "Initialization failed")) return 35;
  if (!expectErr(() => zstdCompressSync("a", { params: { 9999: 1 } }), RangeError, "ERR_ZSTD_INVALID_PARAM", "9999 is not a valid zstd parameter")) return 36;
  if (!expectErr(() => (zstdCompressSync as any)("a", { params: { 100: "x" } }), TypeError, "ERR_INVALID_ARG_TYPE", 'The "options.params[key]" property must be of type number. Received type string (\\'x\\')')) return 37;
  if (!expectErr(() => zstdCompressSync("a", { params: { [constants.ZSTD_c_windowLog]: 99 } }), Error, "ERR_ZLIB_INITIALIZATION_FAILED", "Setting parameter failed")) return 38;
  // GZIP ignores dictionary option instead of throwing Z_STREAM_ERROR.
  if (gunzipSync(gzipSync("hello", { dictionary: Buffer.from("abc") })).toString() !== "hello") return 39;
  // Streams ignore maxOutputLength while sync APIs enforce it.
  if (!expectErr(() => gzipSync("hello world hello world", { maxOutputLength: 2 }), RangeError, "ERR_BUFFER_TOO_LARGE", "Cannot create a Buffer larger than 2 bytes")) return 40;
  const streamChunks: Buffer[] = [];
  await pipeline(
    Readable.from([Buffer.from("hello world hello world")]),
    createGzip({ maxOutputLength: 2 }),
    new Writable({ write(chunk, _e, done) { streamChunks.push(chunk); done(); } }),
  );
  if (gunzipSync(Buffer.concat(streamChunks)).toString() !== "hello world hello world") return 41;
  // params() on inflate and brotli streams invokes callback with no error.
  if (!expectErr(() => createInflate().params(99, 0, () => {}), RangeError, "ERR_OUT_OF_RANGE", 'The value of "level" is out of range. It must be >= -1 and <= 9. Received 99')) return 43;
  const paramsDone = await Promise.all([
    new Promise<boolean>((resolve) => createInflate().params(1, 0, (err) => resolve(err === undefined))),
    new Promise<boolean>((resolve) => createBrotliCompress().params(1, 0, (err) => resolve(err === undefined))),
  ]);
  if (!paramsDone[0] || !paramsDone[1]) return 44;
  let after = false;
  const pending = new Promise((resolve, reject) => {
    gzip(input, (error, output) => {
      if (error) reject(error);
      else resolve(after && gunzipSync(output).toString() === text);
    });
  });
  after = true;
  if (!await pending) return 10;
  for (const pair of [
    [createGzip, createGunzip],
    [createBrotliCompress, createBrotliDecompress],
    [createZstdCompress, createZstdDecompress],
  ]) {
    const chunks = [];
    const enc = pair[0]({highWaterMark: 1});
    const dec = pair[1]();
    if (!(enc instanceof Transform)) return 11;
    await pipeline(Readable.from([input.subarray(0, 5), input.subarray(5)]), enc, dec,
      new Writable({write(chunk, encoding, done) { chunks.push(chunk); done(); }}));
    if (Buffer.concat(chunks).toString() !== text) return 12;
  }
  const flushed = new Promise((resolve, reject) => {
    const encoder = createGzip();
    encoder.on("error", reject);
    encoder.resume();
    encoder.write(input);
    encoder.flush(constants.Z_SYNC_FLUSH, () => {
      encoder.end();
      resolve(encoder.bytesWritten === input.length);
    });
  });
  if (!await flushed) return 13;
  // One-shot input views: string, managed Uint8Array, subarray with non-zero offset, DataView, ArrayBuffer.
  const u8 = new Uint8Array([0, 1, 97, 98, 99, 100, 2]);
  const slice = u8.subarray(2, 6);
  const view = new DataView(u8.buffer, 2, 4);
  if (inflateSync(deflateSync(text)).toString() !== text) return 14;
  if (inflateSync(deflateSync(slice)).toString() !== "abcd") return 15;
  if (inflateSync(deflateSync(view)).toString() !== "abcd") return 16;
  if (inflateSync(deflateSync(slice.slice().buffer)).toString() !== "abcd") return 17;
  // Multi-member gzip and trailing zero padding.
  const multi = Buffer.concat([gzipSync("part1-"), gzipSync("part2"), Buffer.alloc(4)]);
  if (gunzipSync(multi).toString() !== "part1-part2") return 18;
  if (unzipSync(multi).toString() !== "part1-part2") return 19;
  // maxOutputLength exact boundary and ERR_BUFFER_TOO_LARGE overflow.
  const packed = deflateSync(input);
  if (inflateSync(packed, { maxOutputLength: input.length }).toString() !== text) return 20;
  try { inflateSync(packed, { maxOutputLength: 4 }); return 21; }
  catch (error) { if (error.code !== "ERR_BUFFER_TOO_LARGE") return 22; }
  // Corrupt data error must not poison subsequent cached-stream calls.
  try { inflateSync(Buffer.from([0x78, 0x9c, 0xff, 0xff, 0xff])); return 23; }
  catch (error) { if (error.code !== "Z_DATA_ERROR") return 24; }
  if (inflateSync(packed).toString() !== text) return 25;
  // Dictionary option must not share or poison cached streams.
  const dict = Buffer.from("shared dictionary prefix ");
  const withDict = deflateSync("shared dictionary prefix payload", { dictionary: dict });
  if (inflateSync(withDict, { dictionary: dict }).toString() !== "shared dictionary prefix payload") return 26;
  if (inflateSync(deflateSync(input)).toString() !== text) return 27;
  // info: true returns { buffer, engine } with ZlibBase instance & bytesWritten.
  const infoRes = deflateSync(input, { info: true, level: 6 });
  if (!(infoRes.engine instanceof zlib.Deflate) || infoRes.engine.bytesWritten !== input.length ||
      inflateSync(infoRes.buffer).toString() !== text) return 28;
  // Async callback with options and info: true.
  const asyncInfo = await new Promise((resolve, reject) => {
    gzip(input, { level: 1, info: true }, (error, result) => {
      if (error) reject(error);
      else resolve(result.engine instanceof zlib.Gzip && gunzipSync(result.buffer).toString() === text);
    });
  });
  if (!asyncInfo) return 29;
  // Large (>64 KiB) output exercises growing native output scratch.
  const big = Buffer.from("0123456789abcdef".repeat(12000));
  if (!gunzipSync(gzipSync(big)).equals(big)) return 30;
  // Empty roundtrips and empty inflate Z_BUF_ERROR.
  if (gunzipSync(gzipSync("")).length !== 0 || inflateRawSync(deflateRawSync("")).length !== 0) return 31;
  try { inflateSync(Buffer.alloc(0)); return 32; }
  catch (error) { if (error.code !== "Z_BUF_ERROR") return 33; }
  return 42;
}
`;

export const m3p5StdioSource = `
import process, { stdin, stdout, stderr } from "node:process";
import { Readable } from "node:stream";
import { createInterface } from "node:readline";
export async function run(): Promise<number> {
  if (process.stdin !== stdin || process.stdout !== stdout || process.stderr !== stderr) return 1;
  if (stdin.fd !== 0 || stdout.fd !== 1 || stderr.fd !== 2) return 2;
  if (typeof stdin.on !== "function" || typeof stdin.pause !== "function") return 3;
  const rl = createInterface({ input: stdin, output: stdout, terminal: false });
  if (process.argv.includes("--read-stdin")) {
    const lines: string[] = [];
    for await (const line of rl) lines.push(line);
    if (lines.join("|") !== "one|two") return 4;
  } else rl.close();
  const src = Readable.from(["stdout through pipe\\n"]);
  src.pipe(stdout);
  await new Promise(resolve => src.on("end", resolve));
  if (stdout.writableEnded) return 5;
  await new Promise((resolve, reject) => stderr.write("stderr through write\\n",
    error => error ? reject(error) : resolve()));
  return 42;
}
`;

// Fixed RSA fixture key. Used to test the sign/verify stream lifecycle.
const fixturePrivateKey =
  "-----BEGIN PRIVATE KEY-----\nMIICdwIBADANBgkqhkiG9w0BAQEFAASCAmEwggJdAgEAAoGBAMIEBunYTAFdAaFW\ndV4gZPT69lcB+oHEKEw953tQSHaDxKjrpg/dfGR7ZB/Mru+c9nsUL9M9jZaWpMAR\nVaxzrNb1doWmH16GEIeXEplyX6FhBaddbDLIrWgLbv1O0kBs2xLfi/25GXn3W44f\n7czUArKnJziBgQeSNqhDWUJKrGrvAgMBAAECgYAddX0TPrtzrYqU08roauTJad3D\nolJGJ+Gyiee/CpamICXZPEavvAKqQy4Vwf+B9IRcddk5Kux3xBHp8/fdQocorFRi\n3m/rPCFymOCB3nN4Y+MHgUrCGZF/owQl96U36WfgurM8UcZWmnyTGtVR4oeK/idE\nlyd74GbOmTC8co4CEQJBAPwuD+5QEqcv5+MuPpksFPmhL2E4as25noSq0NUheglF\nywim+S3MlQOlYX1jsKQeg9r5/C2ifndXzCMLYaW04BcCQQDE9Ghe5+y1akp9WZ7r\nsI4yDTIhcmNoof+xOEaeSz7fsOgs0g6g5LGvOWnaObkyc/PKMGgTp7ZpV9l5+gUX\nOvrpAkEAqetjoqFjoDGAXyxm05DHZVi9cxWvqYUcEaqDYkjXUO4tG1xe5ARImBdU\ndEe62ysQj3kH+bvW2RVYoHhnyF7y6wJAElNzirEl01OKjtNR+Dg7Yujba0VLfqbk\nNcc4uu3hccryL4l0FwBwkA9VjBqm4szrODr81Cdcz7x+3dynsJuqUQJBAOeTPYw6\nDmIIEOiXqCmsud8wm+kKBRvqp5DJ155eqjYRsKnvw5Pn/ApGMywWtp/0r6e0CtsQ\nehGW3tC/RbUoWzg=\n-----END PRIVATE KEY-----\n";
const fixturePublicKey =
  "-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDCBAbp2EwBXQGhVnVeIGT0+vZX\nAfqBxChMPed7UEh2g8So66YP3Xxke2QfzK7vnPZ7FC/TPY2WlqTAEVWsc6zW9XaF\nph9ehhCHlxKZcl+hYQWnXWwyyK1oC279TtJAbNsS34v9uRl591uOH+3M1AKypyc4\ngYEHkjaoQ1lCSqxq7wIDAQAB\n-----END PUBLIC KEY-----\n";

export const m3p5CryptoSource = `
import { createHash, createHmac, createCipheriv, createDecipheriv, createSign, createVerify, hash, Sign, Verify } from "node:crypto";
import { Buffer } from "node:buffer";
import { Readable, Writable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
export async function run(): Promise<number> {
  const data = Buffer.from("abc");
  for (const make of [() => createHash("sha256"), () => createHmac("sha256", "key")]) {
    const expected = make().update(data).digest("hex");
    const stream = make().setEncoding("hex");
    if (!(stream instanceof Transform)) return 1;
    const hashes = [];
    stream.on("readable", () => {
      let chunk;
      while ((chunk = stream.read()) !== null) hashes.push(chunk);
    });
    await pipeline(Readable.from([data.subarray(0, 1), data.subarray(1)]), stream);
    if (hashes.join("") !== expected) return 2;
  }
  // One-shot hash, DataView/Unicode inputs, exact binary digest length, and finalized-state semantics.
  const dvBacking = new Uint8Array([0, 97, 98, 99, 0]);
  const dv = new DataView(dvBacking.buffer, 1, 3);
  const abcHex = createHash("sha256").update("abc").digest("hex");
  if (hash("sha256", "abc", "hex") !== abcHex) return 7;
  if (hash("sha256", dv, { outputEncoding: "hex" }) !== abcHex) return 8;
  const abcBuf = hash("sha256", "abc", "buffer");
  if (!Buffer.isBuffer(abcBuf) || abcBuf.length !== 32 || abcBuf.toString("hex") !== abcHex) return 9;
  if (createHash("sha256").update("héllo 🚀").digest("base64") !== hash("sha256", Buffer.from("héllo 🚀", "utf8"), "base64")) return 10;
  const doneHash = createHash("sha256").update("x");
  doneHash.digest();
  let finalizedErr = "";
  try { doneHash.digest(); } catch (e) { finalizedErr = e.code; }
  if (finalizedErr !== "ERR_CRYPTO_HASH_FINALIZED") return 11;
  const doneHmac = createHmac("sha256", "secret").update("x");
  doneHmac.digest("hex");
  if (doneHmac.digest("hex") !== "" || doneHmac.digest().length !== 0) return 12;
  // Abandoned digest contexts must still be tracked cleanly.
  for (let i = 0; i < 64; i++) createHash("sha256").update("abandoned-" + i);
  const key = Buffer.alloc(16, 5), iv = Buffer.alloc(16, 6);
  const cipher = createCipheriv("aes-128-cbc", key, iv);
  const decipher = createDecipheriv("aes-128-cbc", key, iv);
  const decoded = [];
  await pipeline(Readable.from([data]), cipher, decipher,
    new Writable({write(chunk, encoding, done) { decoded.push(chunk); done(); }}));
  if (Buffer.concat(decoded).toString() !== "abc") return 3;
  // AEAD AES-256-GCM string/hex fast paths + AAD + authTag.
  const gcmKey = Buffer.alloc(32, 3), gcmIv = Buffer.alloc(12, 4);
  const gcmEnc = createCipheriv("aes-256-gcm", gcmKey, gcmIv).setAAD(Buffer.from("hdr"));
  const gcmCt = gcmEnc.update("hello-gcm", "utf8", "hex") + gcmEnc.final("hex");
  const gcmTag = gcmEnc.getAuthTag();
  const gcmDec = createDecipheriv("aes-256-gcm", gcmKey, gcmIv).setAAD(Buffer.from("hdr")).setAuthTag(gcmTag);
  const gcmPt = gcmDec.update(gcmCt, "hex", "utf8") + gcmDec.final("utf8");
  if (gcmPt !== "hello-gcm") return 13;
  const signer = createSign("sha256");
  const verifier = createVerify("sha256");
  if (!(signer instanceof Sign) || !(verifier instanceof Verify)) return 4;
  await pipeline(Readable.from([data.subarray(0, 1), data.subarray(1)]), signer);
  const signature = signer.sign(${JSON.stringify(fixturePrivateKey)});
  await pipeline(Readable.from([data]), verifier);
  if (!verifier.verify(${JSON.stringify(fixturePublicKey)}, signature)) return 5;
  if (createVerify("sha256").update("wrong").verify(${JSON.stringify(fixturePublicKey)}, signature)) return 6;
  // Streaming Sign/Verify with mixed string + DataView + hex signature output/input + finalized error.
  const s2 = createSign("sha256");
  s2.update("a").update(new DataView(dvBacking.buffer, 2, 2));
  const sigHex = s2.sign(${JSON.stringify(fixturePrivateKey)}, "hex");
  let signStateErr = "";
  try { s2.update("more"); } catch (e) { signStateErr = e.code; }
  if (signStateErr !== "ERR_CRYPTO_INVALID_STATE") return 14;
  if (!createVerify("sha256").update("abc").verify(${JSON.stringify(fixturePublicKey)}, sigHex, "hex")) return 15;
  const encStatus = checkCipherOutputEncodings();
  if (encStatus !== 0) return encStatus;
  return 42;
}
function checkCipherOutputEncodings(): number {
  const key = Buffer.alloc(16, 1), iv = Buffer.alloc(16, 2);
  const cbc = createCipheriv("aes-128-cbc", key, iv);
  const cbcB64 = String(cbc.update("hello world, this is 20+ bytes", "utf8", "base64")) + String(cbc.final("base64"));
  if (cbcB64 !== "cds4gQOmY/kIqiRTY0q95YdQcb3N9AQYpc1+jb0L7MY=") return 7;
  const ctr = createCipheriv("aes-128-ctr", key, iv);
  const ctrSplit = String(ctr.update("abcde", "utf8", "base64")) + "|" + String(ctr.update("fgh", "utf8", "base64")) + "|" + String(ctr.final("base64"));
  if (ctrSplit !== "drR3|lxzP|Uvg=") return 8;
  const euroSrc = Buffer.from("€", "utf8");
  const euroEnc = createCipheriv("aes-128-ctr", key, iv);
  const euroCt = Buffer.concat([euroEnc.update(euroSrc), euroEnc.final()]);
  const euroDec = createDecipheriv("aes-128-ctr", key, iv);
  const euroOut = String(euroDec.update(euroCt.subarray(0, 1), undefined, "utf8")) +
    String(euroDec.update(euroCt.subarray(1, 2), undefined, "utf8")) +
    String(euroDec.update(euroCt.subarray(2, 3), undefined, "utf8")) +
    String(euroDec.final("utf8"));
  if (euroOut !== "€") return 9;
  const suites: readonly [string, Buffer, Buffer][] = [
    ["aes-128-cbc", key, iv],
    ["aes-128-ctr", key, iv],
    ["aes-128-gcm", key, Buffer.alloc(12, 3)],
    ["chacha20-poly1305", Buffer.alloc(32, 4), Buffer.alloc(12, 5)],
  ];
  for (const [alg, k, nonce] of suites) {
    for (const outEnc of ["base64", "base64url"]) {
      for (let len = 0; len <= 48; len++) {
        const plain = Buffer.alloc(len);
        for (let i = 0; i < len; i++) plain[i] = (i * 37 + 11) & 255;
        const ref = createCipheriv(alg, k, nonce);
        const refBuf = Buffer.concat([ref.update(plain), ref.final()]);
        const streamed = createCipheriv(alg, k, nonce);
        const mid = len >> 1;
        const text = String(streamed.update(plain.subarray(0, mid), undefined, outEnc)) +
          String(streamed.update(plain.subarray(mid), undefined, outEnc)) +
          String(streamed.final(outEnc));
        if (!Buffer.from(text, outEnc).equals(refBuf)) return 10;
      }
    }
  }
  for (let offset = 0; offset <= 16; offset++) {
    const sample = "a".repeat(offset) + "€€€😀";
    for (const textEnc of ["utf8", "utf16le"]) {
      const enc = createCipheriv("aes-128-cbc", key, iv);
      const b64 = String(enc.update(sample, textEnc, "base64")) + String(enc.final("base64"));
      const dec = createDecipheriv("aes-128-cbc", key, iv);
      const raw = Buffer.from(b64, "base64");
      let roundtrip = "";
      for (let i = 0; i < raw.length; i++) roundtrip += String(dec.update(raw.subarray(i, i + 1), undefined, textEnc));
      roundtrip += String(dec.final(textEnc));
      if (roundtrip !== sample) return 11;
    }
    const latin = "a".repeat(offset) + "éñ";
    const lEnc = createCipheriv("aes-128-cbc", key, iv);
    const lCt = Buffer.concat([lEnc.update(latin, "latin1"), lEnc.final()]);
    const lDec = createDecipheriv("aes-128-cbc", key, iv);
    if (String(lDec.update(lCt, undefined, "latin1")) + String(lDec.final("latin1")) !== latin) return 12;
  }
  const mixed = createCipheriv("aes-128-ctr", key, iv);
  mixed.update("abcde", "utf8", "base64");
  let mixedErr: unknown;
  try { mixed.update("fgh", "utf8", "hex"); return 13; } catch (error) { mixedErr = error; }
  const isNode24 = typeof globalThis.process === "object" && globalThis.process !== null &&
    typeof Reflect.get(Reflect.get(globalThis.process, "versions") ?? {}, "node") === "string" &&
    String(Reflect.get(Reflect.get(globalThis.process, "versions"), "node")).startsWith("24.");
  if (isNode24) {
    if (!(mixedErr instanceof Error) || Reflect.get(mixedErr, "code") !== "ERR_INTERNAL_ASSERTION") return 14;
  } else if (!(mixedErr instanceof TypeError) ||
      Reflect.get(mixedErr, "code") !== "ERR_INVALID_ARG_VALUE" ||
      mixedErr.message !== "The argument 'outputEncoding' cannot be changed from 'base64'. Received 'hex'") return 14;
  if (typeof mixed.final("base64") !== "string") return 15;
  const sameUtf8 = createCipheriv("aes-128-ctr", key, iv);
  sameUtf8.update("ab", "utf8", "utf8");
  sameUtf8.update("cd", "utf8", "utf-8");
  sameUtf8.final("utf8");
  return 0;
}
`;

export const m1p3PolymorphicThisSource = `
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";

class Counting extends EventEmitter {
  calls = 0;
  override on(
    name: string | symbol,
    listener: (...args: unknown[]) => unknown,
  ): this {
    this.calls++;
    super.on(name, listener);
    return this;
  }
}

class TagReadable extends Readable {
  enc = "";
  override setEncoding(encoding: string): this {
    this.enc = encoding;
    super.setEncoding(encoding as BufferEncoding);
    return this;
  }
}

export function run(): number {
  let sum = 0;
  const emitter = new Counting()
    .on("tick", (v: unknown) => { sum += Number(v); })
    .on("tick", (v: unknown) => { sum += Number(v) * 2; });
  emitter.emit("tick", 5);
  if (emitter.calls !== 2 || sum !== 15) {
    throw new Error("Counting EventEmitter mismatch: " + emitter.calls + "/" + sum);
  }

  const r = new TagReadable({ read() {} }).setEncoding("utf8");
  if (r.enc !== "utf8") {
    throw new Error("TagReadable setEncoding mismatch: " + r.enc);
  }
  return 42;
}
`;

const m1p4MissingNodePathExportSource = `
import { doesNotExist } from "node:path";
console.log(doesNotExist);
export function run(): number {
  return 0;
}
`;

const m1p4UrlPathUtilParityNativeSource =
  m1p4UrlPathUtilParitySource.replace(
    "export function run(",
    "function runParity(",
  ) +
  String.raw`
export function run(): number {
  if (process.argv[2] === "env") {
    const log = debuglog("tint_foo");
    const off = debuglog("tint_bar");
    log("hello %d", 7);
    off("should not appear");
    const old = deprecate((x: number) => x * 2, "old api", "DEP_TINT_ENV");
    const r1 = old(21);
    const r2 = old(10);
    const styled = styleText("red", "colored");
    console.log(JSON.stringify({
      enabled: log.enabled,
      offEnabled: off.enabled,
      r1,
      r2,
      styled,
      pid: process.pid,
    }));
    return 0;
  }
  return runParity(true);
}
`;

const m1p5AssertConsoleTextOsParityNativeSource = `
import process from "node:process";
${m1p5AssertConsoleTextOsParitySource.replace("export async function run(", "async function runCore(")}
export async function run(): Promise<number> {
  const args = process.argv.slice(2);
  const expectedHostname = args[0] ?? "";
  const expectedTotalmem = Number(args[1] ?? "0");
  const expectedRelease = args[2] ?? "";
  const expectedTmpdir = args[3] ?? "";
  const status = await runCore(expectedHostname, expectedTotalmem, expectedRelease);
  if (status !== 42) return status;
  if (expectedTmpdir !== "" && tmpdir() !== expectedTmpdir) return 90;
  // Emit console warnings to stderr for child-process verification.
  let sink = "";
  const noop = () => {};
  const c = new Console({
    stdout: {
      write(s: string) {
        sink += s;
        return true;
      },
      on: noop,
      once: noop,
      removeListener: noop,
      listenerCount: () => 0,
    } as any,
    colorMode: false,
  });
  c.time("dup");
  c.time("dup");
  c.timeLog("never-started");
  c.timeEnd("never-started");
  c.countReset("missing-count");
  if (sink.length > 0) return 91;
  return 42;
}
`;

const m3p1FsCloexecFcntlSource = `
import { openSync, closeSync, mkdirSync, mkdtempSync, writeFileSync, opendirSync, rmSync } from "node:fs";
import { fcntl$get, F_GETFD, FD_CLOEXEC } from "tint:c/posix-process";
export function run(): number {
  const dir = mkdtempSync("/tmp/tint-fs-cloexec-");
  try {
    const file = dir + "/a";
    const fd = openSync(file, "w+");
    try {
      const flags = fcntl$get(fd, F_GETFD);
      if (flags < 0 || (flags & FD_CLOEXEC) === 0) return 1;
    } finally {
      closeSync(fd);
    }
    const sorted = dir + "/sorted";
    mkdirSync(sorted);
    for (const name of ["zeta", "Alpha", "beta", "_x", "10", "9", "B", "é"])
      writeFileSync(sorted + "/" + name, "");
    const handle = opendirSync(sorted);
    const names: string[] = [];
    for (let entry = handle.readSync(); entry !== null; entry = handle.readSync())
      names.push(String(entry.name));
    handle.closeSync();
    if (names.join(" ") !== "10 9 Alpha B _x beta zeta é") return 2;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return 42;
}
`;

const m3p3ChildProcessParityNativeSource =
  m3p3ChildProcessParitySource.replace(
    "export async function run(",
    "async function runMode(",
  ) +
  '\nexport async function run(): Promise<number> { return runMode(process.argv[2] ?? "main"); }\n';

const m3p6BufferLargeGeneral300mSource = `
import { Buffer } from "node:buffer";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";

export function run() {
  if (typeof Reflect !== "object") return 3;
  const sizes = [1, 16, 32, 63, 64, 65, 128, 300];
  let total = 0;
  for (const mib of sizes) {
    const a = new Uint8Array(mib * 1048576);
    a[a.length - 1] = 7;
    total += a[a.length - 1];
  }
  if (total !== 7 * sizes.length) return 4;

  const big = Buffer.alloc(100 * 1048576);
  big[0] = 0x54;
  big[big.length - 1] = 0x49;
  if (big.length !== 100 * 1048576 || big[0] !== 0x54 || big[big.length - 1] !== 0x49) return 5;

  const dir = mkdtempSync("/tmp/tint-big-read-");
  try {
    const file = dir + "/big.bin";
    writeFileSync(file, big);
    const readBack = readFileSync(file);
    if (!Buffer.isBuffer(readBack) || readBack.length !== 100 * 1048576) return 6;
    if (readBack[0] !== 0x54 || readBack[readBack.length - 1] !== 0x49) return 7;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return 42;
}
`;

export type NodeCoreSuiteCaseName =
  | "m1p3-events"
  | "m1p3-polymorphic-this"
  | "m1p4-missing-node-path-export"
  | "m1p4-path-url"
  | "m1p4-url-path-util-parity"
  | "m1p5-assert-console-text-os-parity"
  | "m1p5-util-assert-codecs"
  | "m1p6-process-timers-console"
  | "m1p8-streams"
  | "m1p8-stream-coverage-parity"
  | "m1p8-streams-events-parity"
  | "m1p8-event-loop-als-parity"
  | "m1p8-streams-readable"
  | "m2p1-node-test"
  | "m2p1-node-test-parent-finished"
  | "m2p1-node-test-cancellation-tap"
  | "m2p1-node-test-root-after-fails"
  | "m2p1-node-test-only"
  | "m2p1-node-test-plan"
  | "m2p1-node-test-option-validation"
  | "m2p1-node-test-expect-failure-pass"
  | "m2p1-node-test-expect-failure-fail"
  | "m2p1-node-test-context-surface"
  | "m2p1-node-test-mock-surface"
  | "m2p3-node-observability"
  | "m2p4-node-module"
  | "m3p1-fs-cloexec-fcntl"
  | "m3p1-node-fs-sync"
  | "m3p2-fs-blocking-pool"
  | "m3p2-node-fs-async"
  | "m3p3-child-process-parity"
  | "m3p3-node-process-tty"
  | "m3p3-readline"
  | "m3p4-typed"
  | "m3p4-untyped"
  | "m3p4-node-sqlite"
  | "m3p4-sqlite-surface"
  | "m3p5-compression"
  | "m3p5-crypto-zlib-parity"
  | "m3p5-stdio"
  | "m3p5-crypto"
  | "m3p5-crypto-typed"
  | "m3p6-buffer-large-general-300m"
  | "m3p6-error-codes-parity"
  | "m3p6-process-lifecycle-parity"
  | "m3p6-node-fs-parity";

const typedEventsHelperId = "fixture:typed-events-helper";
const capturedModuleFixtureId = "captured-fixture.mjs";

const streamDeps: readonly [string, string][] = [
  ["node:buffer", runtime + "buffer.ts"],
  ["node:stream", runtime + "stream.ts"],
  ["node:stream/promises", runtime + "stream-promises.ts"],
];

const sqliteDep: [string, string] = ["node:sqlite", runtime + "sqlite.ts"];

const coreCases: readonly {
  readonly name: NodeCoreSuiteCaseName;
  readonly specifier: string;
  readonly id: string;
  readonly text: string;
  readonly deps: readonly [string, string][];
}[] = [
  {
    name: "m1p3-events",
    specifier: "./m1p3-events.ts",
    id: "fixture:m1p3-events",
    text: m1p3EventsSource,
    deps: [
      ["node:events", runtime + "events.ts"],
      ["./typed.ts", typedEventsHelperId],
    ],
  },
  {
    name: "m1p3-polymorphic-this",
    specifier: "./m1p3-polymorphic-this.ts",
    id: "fixture:m1p3-polymorphic-this",
    text: m1p3PolymorphicThisSource,
    deps: [
      ["node:events", runtime + "events.ts"],
      ["node:stream", runtime + "stream.ts"],
    ],
  },
  {
    name: "m1p4-missing-node-path-export",
    specifier: "./m1p4-missing-node-path-export.ts",
    id: "fixture:m1p4-missing-node-path-export",
    text: m1p4MissingNodePathExportSource,
    deps: [["node:path", runtime + "path.ts"]],
  },
  {
    name: "m1p4-path-url",
    specifier: "./m1p4-path-url.ts",
    id: "fixture:m1p4-path-url",
    text:
      m1p4PathSource.replace("function run", "function checkPath") +
      m1p4UrlSource.replace("function run", "function checkURL") +
      "\nexport function run(): number { const path = checkPath(true, pathArgv[2] ?? processCwd()); return path === 42 ? checkURL() : path; }",
    deps: [
      ["node:path", runtime + "path.ts"],
      ["node:path/posix", runtime + "path-posix.ts"],
      ["node:path/win32", runtime + "path-win32.ts"],
      ["node:process", runtime + "process.ts"],
      ["node:url", runtime + "url.ts"],
    ],
  },
  {
    name: "m1p4-url-path-util-parity",
    specifier: "./m1p4-url-path-util-parity.ts",
    id: "fixture:m1p4-url-path-util-parity",
    text: m1p4UrlPathUtilParityNativeSource,
    deps: [
      ["node:url", runtime + "url.ts"],
      ["node:path", runtime + "path.ts"],
      ["node:util", runtime + "util.ts"],
      ["node:util/types", runtime + "util-types.ts"],
      ["node:process", runtime + "process.ts"],
      ["node:buffer", runtime + "buffer.ts"],
    ],
  },
  {
    name: "m1p5-assert-console-text-os-parity",
    specifier: "./m1p5-assert-console-text-os-parity.ts",
    id: "fixture:m1p5-assert-console-text-os-parity",
    text: m1p5AssertConsoleTextOsParityNativeSource,
    deps: [
      ["node:assert", runtime + "assert.ts"],
      ["node:console", runtime + "console.ts"],
      ["node:os", osModule],
      ["node:process", runtime + "process.ts"],
    ],
  },
  {
    name: "m1p5-util-assert-codecs",
    specifier: "./m1p5-util-assert-codecs.ts",
    id: "fixture:m1p5-util-assert-codecs",
    text: m1p5UtilAssertCodecsSource,
    deps: [
      ["node:util", runtime + "util.ts"],
      ["node:util/types", runtime + "util-types.ts"],
      ["node:assert", runtime + "assert.ts"],
      ["node:assert/strict", runtime + "assert-strict.ts"],
      ["node:string_decoder", runtime + "string-decoder.ts"],
      ["node:querystring", runtime + "querystring.ts"],
      ["node:buffer", runtime + "buffer.ts"],
      ["node:timers", runtime + "timers.ts"],
      ["node:timers/promises", runtime + "timers-promises.ts"],
    ],
  },
  {
    name: "m1p6-process-timers-console",
    specifier: "./m1p6-process-timers-console.ts",
    id: "fixture:m1p6-process-timers-console",
    text: m1p6ProcessTimersConsoleSource,
    deps: [
      ["node:process", nodeProcessModule],
      ["node:timers", runtime + "timers.ts"],
      ["node:timers/promises", runtime + "timers-promises.ts"],
      ["node:console", runtime + "console.ts"],
    ],
  },
  {
    name: "m1p8-streams",
    specifier: "./m1p8-streams.ts",
    id: "fixture:m1p8-streams",
    text: m1p8StreamsSource,
    deps: [
      ["node:stream", runtime + "stream.ts"],
      ["node:stream/promises", runtime + "stream-promises.ts"],
      ["node:stream/web", runtime + "stream-web.ts"],
      ["node:timers", runtime + "timers.ts"],
      ["node:buffer", runtime + "buffer.ts"],
    ],
  },
  {
    name: "m1p8-stream-coverage-parity",
    specifier: "./m1p8-stream-coverage-parity.ts",
    id: "fixture:m1p8-stream-coverage-parity",
    text: m1p8StreamCoverageParitySource,
    deps: [
      ["node:buffer", runtime + "buffer.ts"],
      ["node:process", nodeProcessModule],
      ["node:console", runtime + "console.ts"],
      ["node:events", runtime + "events.ts"],
      ["node:stream", runtime + "stream.ts"],
      ["node:stream/promises", runtime + "stream-promises.ts"],
      ["node:stream/consumers", runtime + "stream-consumers.ts"],
      ["node:stream/web", runtime + "stream-web.ts"],
    ],
  },
  {
    name: "m1p8-streams-events-parity",
    specifier: "./m1p8-streams-events-parity.ts",
    id: "fixture:m1p8-streams-events-parity",
    text: m1p8StreamsEventsParitySource,
    deps: [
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
    ],
  },
  {
    name: "m1p8-event-loop-als-parity",
    specifier: "./m1p8-event-loop-als-parity.ts",
    id: "fixture:m1p8-event-loop-als-parity",
    text: m1p8EventLoopAlsParitySource,
    deps: [
      ["node:async_hooks", runtime + "async-hooks.ts"],
      ["node:events", runtime + "events.ts"],
      ["node:fs", runtime + "fs.ts"],
      ["node:fs/promises", runtime + "fs-promises.ts"],
      ["node:process", nodeProcessModule],
    ],
  },
  {
    name: "m1p8-streams-readable",
    specifier: "./m1p8-streams-readable.ts",
    id: "fixture:m1p8-streams-readable",
    text: m1p8StreamsReadableSource,
    deps: [
      ["node:stream", runtime + "stream.ts"],
      ["node:stream/promises", runtime + "stream-promises.ts"],
      ["node:events", runtime + "events.ts"],
      ["node:buffer", runtime + "buffer.ts"],
      ["node:fs", runtime + "fs.ts"],
      ["node:path", runtime + "path.ts"],
      ["node:timers/promises", runtime + "timers-promises.ts"],
    ],
  },
  {
    name: "m2p1-node-test",
    specifier: "./m2p1-node-test.ts",
    id: "fixture:m2p1-node-test",
    text: m2p1NodeTestSource,
    deps: [
      ["node:test", runtime + "test.ts"],
      ["node:assert/strict", runtime + "assert-strict.ts"],
      ["node:timers", runtime + "timers.ts"],
      ["node:timers/promises", runtime + "timers-promises.ts"],
    ],
  },
  {
    name: "m2p1-node-test-parent-finished",
    specifier: "./m2p1-node-test-parent-finished.ts",
    id: "fixture:m2p1-node-test-parent-finished",
    text: m2p1NodeTestParentFinishedSource,
    deps: [
      ["node:test", runtime + "test.ts"],
      ["node:timers", runtime + "timers.ts"],
      ["node:timers/promises", runtime + "timers-promises.ts"],
    ],
  },
  {
    name: "m2p1-node-test-cancellation-tap",
    specifier: "./m2p1-node-test-cancellation-tap.ts",
    id: "fixture:m2p1-node-test-cancellation-tap",
    text: m2p1NodeTestCancellationTapSource,
    deps: [
      ["node:test", runtime + "test.ts"],
      ["node:assert/strict", runtime + "assert-strict.ts"],
      ["node:timers", runtime + "timers.ts"],
    ],
  },
  {
    name: "m2p1-node-test-root-after-fails",
    specifier: "./m2p1-node-test-root-after-fails.ts",
    id: "fixture:m2p1-node-test-root-after-fails",
    text: m2p1NodeTestRootAfterFailsSource,
    deps: [["node:test", runtime + "test.ts"]],
  },
  {
    name: "m2p1-node-test-only",
    specifier: "./m2p1-node-test-only.ts",
    id: "fixture:m2p1-node-test-only",
    text: m2p1NodeTestOnlySource,
    deps: [["node:test", runtime + "test.ts"]],
  },
  {
    name: "m2p1-node-test-plan",
    specifier: "./m2p1-node-test-plan.ts",
    id: "fixture:m2p1-node-test-plan",
    text: m2p1NodeTestPlanSource,
    deps: [["node:test", runtime + "test.ts"]],
  },
  {
    name: "m2p1-node-test-option-validation",
    specifier: "./m2p1-node-test-option-validation.ts",
    id: "fixture:m2p1-node-test-option-validation",
    text: m2p1NodeTestOptionValidationSource,
    deps: [
      ["node:test", runtime + "test.ts"],
      ["node:assert/strict", runtime + "assert-strict.ts"],
    ],
  },
  {
    name: "m2p1-node-test-expect-failure-pass",
    specifier: "./m2p1-node-test-expect-failure-pass.ts",
    id: "fixture:m2p1-node-test-expect-failure-pass",
    text: m2p1NodeTestExpectFailurePassSource,
    deps: [["node:test", runtime + "test.ts"]],
  },
  {
    name: "m2p1-node-test-expect-failure-fail",
    specifier: "./m2p1-node-test-expect-failure-fail.ts",
    id: "fixture:m2p1-node-test-expect-failure-fail",
    text: m2p1NodeTestExpectFailureFailSource,
    deps: [["node:test", runtime + "test.ts"]],
  },
  {
    name: "m2p1-node-test-context-surface",
    specifier: "./m2p1-node-test-context-surface.ts",
    id: "fixture:m2p1-node-test-context-surface",
    text: m2p1NodeTestContextSurfaceSource,
    deps: [
      ["node:test", runtime + "test.ts"],
      ["node:assert/strict", runtime + "assert-strict.ts"],
    ],
  },
  {
    name: "m2p1-node-test-mock-surface",
    specifier: "./m2p1-node-test-mock-surface.ts",
    id: "fixture:m2p1-node-test-mock-surface",
    text: m2p1NodeTestMockSurfaceSource,
    deps: [
      ["node:test", runtime + "test.ts"],
      ["node:assert/strict", runtime + "assert-strict.ts"],
    ],
  },
  {
    name: "m2p3-node-observability",
    specifier: "./m2p3-node-observability.ts",
    id: "fixture:m2p3-node-observability",
    text: m2p3ObservabilitySource,
    deps: [
      ["node:async_hooks", runtime + "async-hooks.ts"],
      ["node:diagnostics_channel", runtime + "diagnostics-channel.ts"],
      ["node:events", runtime + "events.ts"],
      ["node:perf_hooks", runtime + "perf-hooks.ts"],
      ["node:process", nodeProcessModule],
      ["node:timers", runtime + "timers.ts"],
      ["node:timers/promises", runtime + "timers-promises.ts"],
    ],
  },
  {
    name: "m2p4-node-module",
    specifier: "./m2p4-node-module.ts",
    id: "fixture:m2p4-node-module",
    text: m2p4NodeModuleSource,
    deps: [
      ["node:module", runtime + "module.ts"],
      ["node:querystring", runtime + "querystring.ts"],
      ["node:string_decoder", runtime + "string-decoder.ts"],
      ["./captured-fixture.mjs", capturedModuleFixtureId],
    ],
  },
  {
    name: "m3p1-fs-cloexec-fcntl",
    specifier: "./m3p1-fs-cloexec-fcntl.ts",
    id: "fixture:m3p1-fs-cloexec-fcntl",
    text: m3p1FsCloexecFcntlSource,
    deps: [
      ["node:fs", runtime + "fs.ts"],
      [
        "tint:c/posix-process",
        "packages/native-runtime/src/c/posix-process.d.ts",
      ],
    ],
  },
  {
    name: "m3p1-node-fs-sync",
    specifier: "./m3p1-node-fs-sync.ts",
    id: "fixture:m3p1-node-fs-sync",
    text: m3p1FsSyncSource,
    deps: [
      ["node:fs", runtime + "fs.ts"],
      ["node:child_process", runtime + "child-process.ts"],
      ["node:buffer", runtime + "buffer.ts"],
      ["node:url", runtime + "url.ts"],
      ["node:process", nodeProcessModule],
    ],
  },
  {
    name: "m3p2-fs-blocking-pool",
    specifier: "./m3p2-fs-blocking-pool.ts",
    id: "fixture:m3p2-fs-blocking-pool",
    text: m3p2FsBlockingPoolSource,
    deps: [
      ["node:buffer", runtime + "buffer.ts"],
      ["node:fs", runtime + "fs.ts"],
      ["node:fs/promises", runtime + "fs-promises.ts"],
    ],
  },
  {
    name: "m3p2-node-fs-async",
    specifier: "./m3p2-node-fs-async.ts",
    id: "fixture:m3p2-node-fs-async",
    text: m3p2FsAsyncSource,
    deps: [
      ["node:fs", runtime + "fs.ts"],
      ["node:fs/promises", runtime + "fs-promises.ts"],
      ["node:child_process", runtime + "child-process.ts"],
      ["node:async_hooks", runtime + "async-hooks.ts"],
      ["node:buffer", runtime + "buffer.ts"],
      ["node:process", nodeProcessModule],
      ["node:stream/promises", runtime + "stream-promises.ts"],
      ["node:events", runtime + "events.ts"],
      ["node:child_process", runtime + "child-process.ts"],
    ],
  },
  {
    name: "m3p3-child-process-parity",
    specifier: "./m3p3-child-process-parity.ts",
    id: "fixture:m3p3-child-process-parity",
    text: m3p3ChildProcessParityNativeSource,
    deps: [
      ["node:child_process", runtime + "child-process.ts"],
      ["node:events", runtime + "events.ts"],
      ["node:fs", runtime + "fs.ts"],
      ["node:os", osModule],
      ["node:path", runtime + "path.ts"],
      ["node:process", runtime + "process-stdio.ts"],
      ["node:stream", runtime + "stream.ts"],
      ["node:util", runtime + "util.ts"],
    ],
  },
  {
    name: "m3p3-node-process-tty",
    specifier: "./m3p3-node-process-tty.ts",
    id: "fixture:m3p3-node-process-tty",
    text: m3p3ProcessTtySource,
    deps: [
      ["node:child_process", runtime + "child-process.ts"],
      ["node:tty", runtime + "tty.ts"],
      ["node:events", runtime + "events.ts"],
      ["node:readline", runtime + "readline.ts"],
      ["node:stream", runtime + "stream.ts"],
      ["node:fs", runtime + "fs.ts"],
      ["node:util", runtime + "util.ts"],
    ],
  },
  {
    name: "m3p3-readline",
    specifier: "./m3p3-readline.ts",
    id: "fixture:m3p3-readline",
    text: m3p3ReadlineSource,
    deps: [
      ["node:readline", runtime + "readline.ts"],
      ["node:readline/promises", runtime + "readline-promises.ts"],
      ["node:stream", runtime + "stream.ts"],
      ["node:buffer", runtime + "buffer.ts"],
    ],
  },
  {
    name: "m3p4-typed",
    specifier: "./m3p4-typed.ts",
    id: "fixture:m3p4-typed",
    text: m3p4TypedSource,
    deps: [sqliteDep],
  },
  {
    name: "m3p4-untyped",
    specifier: "./m3p4-untyped.ts",
    id: "fixture:m3p4-untyped",
    text: m3p4UntypedSource,
    deps: [sqliteDep],
  },
  {
    name: "m3p4-node-sqlite",
    specifier: "./m3p4-node-sqlite.ts",
    id: "fixture:m3p4-node-sqlite",
    text: m3p4MixedSource,
    deps: [
      sqliteDep,
      ["node:fs", runtime + "fs.ts"],
      ["node:url", runtime + "url.ts"],
    ],
  },
  {
    name: "m3p4-sqlite-surface",
    specifier: "./m3p4-sqlite-surface.ts",
    id: "fixture:m3p4-sqlite-surface",
    text: m3p4SqliteSurfaceSource,
    deps: [
      ["node:fs", runtime + "fs.ts"],
      ["node:url", runtime + "url.ts"],
      sqliteDep,
    ],
  },
  {
    name: "m3p5-compression",
    specifier: "./m3p5-compression.ts",
    id: "fixture:m3p5-compression",
    text: m3p5CompressionSource,
    deps: [["node:zlib", runtime + "zlib-public.ts"], ...streamDeps],
  },
  {
    name: "m3p5-crypto-zlib-parity",
    specifier: "./m3p5-crypto-zlib-parity.ts",
    id: "fixture:m3p5-crypto-zlib-parity",
    text: m3p5CryptoZlibParitySource,
    deps: [
      ["node:crypto", runtime + "crypto-streams.ts"],
      ["node:process", runtime + "process-stdio.ts"],
      ["node:zlib", runtime + "zlib-public.ts"],
      ...streamDeps,
    ],
  },
  {
    name: "m3p5-stdio",
    specifier: "./m3p5-stdio.ts",
    id: "fixture:m3p5-stdio",
    text: m3p5StdioSource,
    deps: [
      ["node:process", runtime + "process-stdio.ts"],
      ["node:readline", runtime + "readline.ts"],
      ...streamDeps,
    ],
  },
  {
    name: "m3p5-crypto",
    specifier: "./m3p5-crypto.ts",
    id: "fixture:m3p5-crypto",
    text: stripTypeScriptTypes(m3p5CryptoSource),
    deps: [["node:crypto", runtime + "crypto-streams.ts"], ...streamDeps],
  },
  {
    name: "m3p5-crypto-typed",
    specifier: "./m3p5-crypto-typed.ts",
    id: "fixture:m3p5-crypto-typed",
    text: m3p5CryptoSource,
    deps: [["node:crypto", runtime + "crypto-streams.ts"], ...streamDeps],
  },
  {
    name: "m3p6-buffer-large-general-300m",
    specifier: "./m3p6-buffer-large-general-300m.ts",
    id: "fixture:m3p6-buffer-large-general-300m",
    text: m3p6BufferLargeGeneral300mSource,
    deps: [
      ["node:buffer", runtime + "buffer.ts"],
      ["node:fs", runtime + "fs.ts"],
    ],
  },
  {
    name: "m3p6-error-codes-parity",
    specifier: "./m3p6-error-codes-parity.ts",
    id: "fixture:m3p6-error-codes-parity",
    text: m1p8ErrorCodesParitySource,
    deps: [
      ["node:buffer", runtime + "buffer.ts"],
      ["node:events", runtime + "events.ts"],
      ["node:fs", runtime + "fs.ts"],
      ["node:fs/promises", runtime + "fs-promises.ts"],
      ["node:http", runtime + "http.ts"],
      ["node:net", runtime + "net.ts"],
      ["node:path", runtime + "path.ts"],
      ["node:stream", runtime + "stream.ts"],
      ["node:url", runtime + "url.ts"],
      ["node:util", runtime + "util.ts"],
      ["node:v8", runtime + "v8.ts"],
      ["node:zlib", runtime + "zlib-public.ts"],
    ],
  },
  {
    name: "m3p6-process-lifecycle-parity",
    specifier: "./m3p6-process-lifecycle-parity.ts",
    id: "fixture:m3p6-process-lifecycle-parity",
    text: m1p8ProcessLifecycleParitySource,
    deps: [["node:process", runtime + "process-stdio.ts"]],
  },
  {
    name: "m3p6-node-fs-parity",
    specifier: "./m3p6-node-fs-parity.ts",
    id: "fixture:m3p6-node-fs-parity",
    text: m3p6FsParitySource,
    deps: [
      ["node:fs", runtime + "fs.ts"],
      ["node:fs/promises", runtime + "fs-promises.ts"],
      ["node:buffer", runtime + "buffer.ts"],
      ["node:child_process", runtime + "child-process.ts"],
      ["node:events", runtime + "events.ts"],
      ["node:process", runtime + "process.ts"],
      ["node:stream", runtime + "stream.ts"],
      ["node:url", runtime + "url.ts"],
    ],
  },
];

const m1m2Cases = coreCases.filter(
  (entry) => entry.name.startsWith("m1") || entry.name.startsWith("m2"),
);
const m3Cases = coreCases.filter((entry) => entry.name.startsWith("m3"));

function nodeM1M2SuiteImage(): string {
  const dispatcher = generalRunDispatcher(m1m2Cases);
  return sharedFixtureImage(
    "node-m1m2-suite",
    [
      dispatcher,
      m1p3TypedEventsHelper,
      osModule,
      ...m1m2Cases.map((entry) => entry.text),
    ],
    () => {
      let general: readonly string[] | undefined;
      const built = prepareHostedFixture(
        dispatcher,
        "node-m1m2-suite",
        [
          ["node:process", nodeProcessModule],
          ...m1m2Cases.map(({ specifier, id }): [string, string] => [
            specifier,
            id,
          ]),
        ],
        [
          parseFixtureModule(typedEventsHelperId, m1p3TypedEventsHelper),
          parseFixtureModule(capturedModuleFixtureId, "export default 42;"),
          ...m1m2Cases.map(({ id, text, deps }) =>
            parseFixtureModule(id, text, deps),
          ),
        ],
        [],
        [{ module: typedEventsHelperId, namespace: "typed-events-fixture" }],
        {
          nodeEventLoop: true,
          runtimeEntry: "initializeGenerationalRuntime",
          managedBytes: 268435456,
          allocationCapacity: 2097152,
          onGeneralFallback(modules) {
            general = modules;
          },
        },
      );
      assert.ok(general !== undefined, "expected the general path");
      assert.ok(
        !general.includes(runtime + "web-network.ts"),
        "Web networking must stay out of non-networking Node programs",
      );
      assert.ok(
        general.includes("fixture:m1p3-events"),
        "events fixture must compile on the general path",
      );
      assert.ok(
        !general.includes(typedEventsHelperId),
        "typed events helper must remain typed",
      );
      assert.ok(general.includes(runtime + "url.ts"));
      assert.ok(
        !general.includes(runtime + "path-cwd.ts"),
        "path-cwd must remain typed",
      );
      assert.ok(general.includes(runtime + "util.ts"));
      assert.ok(
        !general.includes(runtime + "buffer.ts"),
        "node:buffer must remain typed",
      );
      assert.ok(
        !general.includes(runtime + "util-types.ts"),
        "node:util/types must remain typed",
      );
      assert.ok(general.includes(runtime + "timers-promises.ts"));
      assert.ok(
        !general.includes(runtime + "process-host.ts"),
        "process-host must remain typed",
      );
      assert.ok(general.includes(runtime + "stream.ts"));
      assert.ok(general.includes(runtime + "test.ts"));
      return built;
    },
  );
}

function nodeM3SuiteImage(): string {
  const dispatcher = generalRunDispatcher(m3Cases);
  return sharedFixtureImage(
    "node-m3-suite",
    [dispatcher, osModule, ...m3Cases.map((entry) => entry.text)],
    () => {
      let general: readonly string[] | undefined;
      const built = prepareHostedFixture(
        dispatcher,
        "node-m3-suite",
        [
          ["node:process", nodeProcessModule],
          ...m3Cases.map(({ specifier, id }): [string, string] => [
            specifier,
            id,
          ]),
        ],
        m3Cases.map(({ id, text, deps }) => parseFixtureModule(id, text, deps)),
        [],
        [],
        {
          nodeEventLoop: true,
          runtimeEntry: "initializeGenerationalRuntime",
          managedBytes: 2147483648,
          allocationCapacity: 16777216,
          onGeneralFallback(modules) {
            general = modules;
          },
        },
      );
      assert.ok(general !== undefined, "expected the general path");
      assert.ok(
        !general.includes(runtime + "web-network.ts"),
        "Web networking must stay out of an async filesystem program",
      );
      return built;
    },
  );
}

/** Run one M1–M3 Node API case natively in its own isolated LLDB process using
 * its shared cached suite binary (`node-m1m2-suite` or `node-m3-suite`). */
export function runNodeCoreSuiteCase(
  caseName: NodeCoreSuiteCaseName,
  extraArgs: readonly string[] = [],
  options: {
    readonly runs?: number;
    readonly expectedStatus?: number;
    readonly env?: Readonly<Record<string, string>>;
  } = {},
): readonly NativeResult[] {
  const binary = caseName.startsWith("m3")
    ? nodeM3SuiteImage()
    : nodeM1M2SuiteImage();
  const args =
    caseName === "m1p4-path-url"
      ? [caseName, process.cwd(), ...extraArgs]
      : [caseName, ...extraArgs];
  const savedEnv: [string, string | undefined][] = [];
  if (options.env !== undefined) {
    for (const [key, value] of Object.entries(options.env)) {
      savedEnv.push([key, process.env[key]]);
      process.env[key] = value;
    }
  }
  try {
    return runNativeSuiteCase(binary, args, { ...options, cleanup: true });
  } finally {
    for (const [key, previous] of savedEnv) {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  }
}
