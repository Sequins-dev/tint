import {
  codedError,
  invalidArgument,
  invalidProperty,
  outOfRange,
} from "./coded-errors.ts";
import { schedulingFunction } from "./scheduling.ts";
import { setPerfHooksBridge } from "./perf-hooks-bridge.ts";

interface MarkOptions {
  detail?: unknown;
  startTime?: number;
}
interface MeasureOptions {
  detail?: unknown;
  start?: string | number;
  end?: string | number;
  duration?: number;
}
interface Utilization {
  readonly idle: number;
  readonly active: number;
  readonly utilization: number;
}
interface UvMetricsInfo {
  readonly loopCount: number;
  readonly events: number;
  readonly eventsWaiting: number;
}
interface UvMetricsInfoBigInt {
  readonly loopCount: bigint;
  readonly events: bigint;
  readonly eventsWaiting: bigint;
}
interface ObserverOptions {
  entryTypes?: readonly string[];
  type?: string;
  buffered?: boolean;
}
interface HistogramOptions {
  lowest?: number;
  highest?: number;
  figures?: number;
}
interface SlidingWindowHistogramOptions {
  chunks: number;
  chunkDuration?: number;
  recordsPerChunk?: number;
  lowest?: number;
  highest?: number;
  figures?: number;
}
interface EventLoopDelayOptions {
  resolution?: number;
  samplePerIteration?: boolean;
  lowest?: number;
  highest?: number;
  figures?: number;
}
interface ResourceConnectionTimingInfo {
  domainLookupStartTime?: number;
  domainLookupEndTime?: number;
  connectionStartTime?: number;
  connectionEndTime?: number;
  secureConnectionStartTime?: number;
  ALPNNegotiatedProtocol?: string;
}
interface ResourceTimingInfo {
  startTime?: number;
  endTime?: number;
  redirectStartTime?: number;
  redirectEndTime?: number;
  postRedirectStartTime?: number;
  finalServiceWorkerStartTime?: number;
  finalNetworkRequestStartTime?: number;
  finalNetworkResponseStartTime?: number;
  firstInterimResponseStartTime?: number;
  encodedBodySize?: number;
  decodedBodySize?: number;
  renderBlocking?: boolean;
  finalConnectionTimingInfo?: ResourceConnectionTimingInfo;
}
interface ResourceBodyInfo {
  encodedBodySize?: number;
  decodedBodySize?: number;
  contentType?: string;
  contentEncoding?: string;
}
type ObserverCallback = (
  entries: PerformanceObserverEntryList,
  observer: PerformanceObserver,
) => void;

const clock = schedulingFunction("monotonicTime");
const idleClock = schedulingFunction("idleTime");
const schedule = schedulingFunction("setImmediate");
function readTime(read: unknown): number {
  if (typeof read !== "function")
    throw new Error("The performance clock is unavailable");
  const time: unknown = read();
  if (typeof time !== "number") throw new Error("Invalid performance clock");
  return time;
}
function readTimingMetric(id: number, fallback: number): number {
  const fn = schedulingFunction("timingMetric");
  if (typeof fn !== "function") return fallback;
  const value: unknown = Reflect.apply(fn, undefined, [id]);
  return typeof value === "number" ? value : fallback;
}
function hasTimingMetrics(): boolean {
  return typeof schedulingFunction("timingMetric") === "function";
}

const initialClock = readTime(clock);
const start = readTimingMetric(0, initialClock);
const hostOrigin = readTimingMetric(10, -1);
const origin =
  hostOrigin > 0 ? hostOrigin : Date.now() - Math.max(0, initialClock - start);
const idleAtStart = readTime(idleClock);
const internal = Symbol();
const cloneExportSymbol = Symbol.for("tint.web.cloneExport");
const cloneHistogramSymbol = Symbol.for("tint.perf.cloneHistogram");
const markEntries: PerformanceMark[] = [];
const measureEntries: PerformanceMeasure[] = [];
const resourceEntries: PerformanceResourceTiming[] = [];
const markTimes = new Map<string, number>();
const reserved = [
  "nodeStart",
  "v8Start",
  "environment",
  "loopStart",
  "loopExit",
  "bootstrapComplete",
];
const observers = new Set<PerformanceObserver>();
const pending = new Set<PerformanceObserver>();
let deliveryQueued = false;

let resourceTimingBufferSizeLimit = 250;
let resourceTimingBufferCurrentSize = 0;
const secondaryResourceTimingBuffer: PerformanceResourceTiming[] = [];
let resourceBufferFullQueued = false;

function now(): number {
  const elapsed = readTime(clock) - start;
  return elapsed < 0 ? 0 : elapsed;
}
function readMilestone(id: number, fallbackIfAbsent: number): number {
  if (!hasTimingMetrics()) return fallbackIfAbsent;
  const raw = readTimingMetric(id, -1);
  if (raw < 0) return -1;
  const rel = raw - start;
  return rel < 0 ? 0 : rel;
}
function illegalConstructor() {
  return codedError(
    new TypeError("Illegal constructor"),
    "ERR_ILLEGAL_CONSTRUCTOR",
  );
}
function missing(name: string) {
  return codedError(
    new TypeError('The "' + name + '" argument must be specified'),
    "ERR_MISSING_ARGS",
  );
}
function missingPair(first: string, second: string) {
  return codedError(
    new TypeError(
      'The "' + first + '" and "' + second + '" arguments must be specified',
    ),
    "ERR_MISSING_ARGS",
  );
}
function toName(value: unknown): string {
  if (typeof value === "symbol")
    throw new TypeError("Cannot convert a Symbol value to a string");
  return String(value);
}
function markName(value: unknown): string {
  const name = toName(value);
  if (reserved.includes(name))
    throw codedError(
      new TypeError("The argument 'name' is invalid. Received '" + name + "'"),
      "ERR_INVALID_ARG_VALUE",
    );
  return name;
}
function timestamp(value: number): number {
  if (value < 0)
    throw codedError(
      new TypeError(String(value) + " is not a valid timestamp"),
      "ERR_PERFORMANCE_INVALID_TIMESTAMP",
    );
  return value;
}
function milestoneValue(name: string): number | undefined {
  switch (name) {
    case "nodeStart":
      return nodeTiming.nodeStart;
    case "v8Start":
      return nodeTiming.v8Start;
    case "environment":
      return nodeTiming.environment;
    case "loopStart":
      return nodeTiming.loopStart;
    case "loopExit":
      return nodeTiming.loopExit;
    case "bootstrapComplete":
      return nodeTiming.bootstrapComplete;
  }
  return undefined;
}
function markTime(value: string | number): number {
  if (typeof value === "number") return timestamp(value);
  const name = toName(value);
  const milestone = milestoneValue(name);
  if (milestone !== undefined) return milestone;
  const time = markTimes.get(name);
  if (time === undefined)
    throw new DOMException(
      'The "' + name + '" performance mark has not been set',
      "SyntaxError",
    );
  return time;
}
function copyDetail(value: unknown): unknown {
  return value == null ? null : structuredClone(value);
}
function matching(
  entries: readonly PerformanceEntry[],
  name?: string,
  type?: string,
): PerformanceEntry[] {
  const out: PerformanceEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry === undefined) continue;
    if (
      (name === undefined || name === entry.name) &&
      (type === undefined || type === entry.entryType)
    )
      out.push(entry);
  }
  return out.sort((a, b) => a.startTime - b.startTime);
}
function timelineMatching(name?: string, type?: string): PerformanceEntry[] {
  if (type !== undefined) {
    if (type === "mark") return matching(markEntries, name);
    if (type === "measure") return matching(measureEntries, name);
    if (type === "resource") return matching(resourceEntries, name);
    return [];
  }
  const out: PerformanceEntry[] = [];
  for (let i = 0; i < markEntries.length; i++) {
    const entry = markEntries[i];
    if (entry !== undefined && (name === undefined || name === entry.name))
      out.push(entry);
  }
  for (let i = 0; i < measureEntries.length; i++) {
    const entry = measureEntries[i];
    if (entry !== undefined && (name === undefined || name === entry.name))
      out.push(entry);
  }
  for (let i = 0; i < resourceEntries.length; i++) {
    const entry = resourceEntries[i];
    if (entry !== undefined && (name === undefined || name === entry.name))
      out.push(entry);
  }
  return out.sort((a, b) => a.startTime - b.startTime);
}
function validatePlainObject(value: unknown, name: string): void {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw invalidArgument(name, "of type object", value);
}
function validateIntOption(
  value: unknown,
  name: string,
  min: number,
  max: number,
): number {
  if (typeof value !== "number")
    throw invalidProperty(name, "of type number", value);
  if (!Number.isInteger(value)) throw outOfRange(name, "an integer", value);
  if (value < min || value > max)
    throw outOfRange(
      name,
      ">= " + String(min) + " && <= " + String(max),
      value,
    );
  return value;
}
function validateHistogramOptions(
  lowest: unknown,
  highest: unknown,
  figures: unknown,
): { lowest: number; highest: number; figures: number } {
  const low = validateIntOption(
    lowest,
    "options.lowest",
    1,
    Number.MAX_SAFE_INTEGER,
  );
  if (typeof highest !== "number")
    throw invalidProperty("options.highest", "of type number", highest);
  if (!Number.isInteger(highest))
    throw outOfRange("options.highest", "an integer", highest);
  if (highest < 2 * low)
    throw outOfRange(
      "options.highest",
      ">= 2 * options.lowest (" + String(2 * low) + ")",
      highest,
    );
  if (highest > Number.MAX_SAFE_INTEGER)
    throw outOfRange(
      "options.highest",
      "<= " + String(Number.MAX_SAFE_INTEGER),
      highest,
    );
  const figs = validateIntOption(figures, "options.figures", 1, 5);
  return { lowest: low, highest, figures: figs };
}

export class PerformanceEntry {
  readonly #name: string;
  readonly #entryType: string;
  readonly #startTime: number;
  readonly #duration: number;

  constructor(
    key: symbol,
    name: string,
    type: string,
    startTime: number,
    duration: number,
  ) {
    if (key !== internal) throw illegalConstructor();
    this.#name = name;
    this.#entryType = type;
    this.#startTime = startTime;
    this.#duration = duration;
  }
  get name(): string {
    return this.#name;
  }
  get entryType(): string {
    return this.#entryType;
  }
  get startTime(): number {
    return this.#startTime;
  }
  get duration(): number {
    return this.#duration;
  }
  get [Symbol.toStringTag](): string {
    return "PerformanceEntry";
  }
  toJSON() {
    return {
      name: this.name,
      entryType: this.entryType,
      startTime: this.startTime,
      duration: this.duration,
    };
  }
}

export class PerformanceMark extends PerformanceEntry {
  readonly #detail: unknown;
  constructor(name: string, options?: MarkOptions | null) {
    if (arguments.length === 0) throw missing("name");
    const label = markName(name);
    if (
      options != null &&
      (typeof options !== "object" || Array.isArray(options))
    )
      throw invalidArgument("options", "an object", options);
    const time = options?.startTime ?? now();
    if (typeof time !== "number")
      throw invalidArgument("startTime", "a number", time);
    const started = timestamp(time);
    markTimes.set(label, started);
    super(internal, label, "mark", started, 0);
    this.#detail = copyDetail(options?.detail);
  }
  get detail(): unknown {
    return this.#detail;
  }
  override get [Symbol.toStringTag](): string {
    return "PerformanceMark";
  }
  override toJSON() {
    return { ...super.toJSON(), detail: this.#detail };
  }
}

export class PerformanceMeasure extends PerformanceEntry {
  readonly #detail: unknown;
  constructor(
    key: symbol,
    name: string,
    started: number,
    duration: number,
    detail: unknown,
  ) {
    super(key, name, "measure", started, duration);
    this.#detail = detail;
  }
  get detail(): unknown {
    return this.#detail;
  }
  override get [Symbol.toStringTag](): string {
    return "PerformanceMeasure";
  }
  override toJSON() {
    return { ...super.toJSON(), detail: this.#detail };
  }
}

export class PerformanceResourceTiming extends PerformanceEntry {
  readonly #initiatorType: string;
  readonly #nextHopProtocol: string | undefined;
  readonly #workerStart: number | undefined;
  readonly #redirectStart: number | undefined;
  readonly #redirectEnd: number | undefined;
  readonly #fetchStart: number | undefined;
  readonly #domainLookupStart: number | undefined;
  readonly #domainLookupEnd: number | undefined;
  readonly #connectStart: number | undefined;
  readonly #connectEnd: number | undefined;
  readonly #secureConnectionStart: number | undefined;
  readonly #requestStart: number | undefined;
  readonly #finalResponseHeadersStart: number | undefined;
  readonly #firstInterimResponseStart: number;
  readonly #responseStart: number | undefined;
  readonly #responseEnd: number | undefined;
  readonly #transferSize: number;
  readonly #encodedBodySize: number | undefined;
  readonly #decodedBodySize: number | undefined;
  readonly #deliveryType: string;
  readonly #responseStatus: number;
  readonly #renderBlockingStatus: string;
  readonly #contentType: string;
  readonly #contentEncoding: string;

  constructor(
    key: symbol,
    requestedUrl: string,
    initiatorType: string,
    timingInfo: ResourceTimingInfo,
    cacheMode: string,
    bodyInfo: ResourceBodyInfo | undefined,
    responseStatus: number,
    deliveryType: string,
  ) {
    const rawStart = timingInfo.startTime;
    const rawEnd = timingInfo.endTime;
    const duration =
      typeof rawStart === "number" && typeof rawEnd === "number"
        ? rawEnd - rawStart
        : NaN;
    super(key, requestedUrl, "resource", rawStart ?? 0, duration);
    if (rawStart === undefined) {
      Object.defineProperty(this, "startTime", {
        value: undefined,
        enumerable: false,
        configurable: true,
      });
    }
    const conn = timingInfo.finalConnectionTimingInfo;
    const encoded = timingInfo.encodedBodySize;
    const decoded = timingInfo.decodedBodySize;
    const firstInterim = timingInfo.firstInterimResponseStartTime ?? 0;
    const finalResp = timingInfo.finalNetworkResponseStartTime;
    this.#initiatorType = initiatorType;
    this.#nextHopProtocol = conn?.ALPNNegotiatedProtocol;
    this.#workerStart = timingInfo.finalServiceWorkerStartTime;
    this.#redirectStart = timingInfo.redirectStartTime;
    this.#redirectEnd = timingInfo.redirectEndTime;
    this.#fetchStart = timingInfo.postRedirectStartTime;
    this.#domainLookupStart = conn?.domainLookupStartTime;
    this.#domainLookupEnd = conn?.domainLookupEndTime;
    this.#connectStart = conn?.connectionStartTime;
    this.#connectEnd = conn?.connectionEndTime;
    this.#secureConnectionStart = conn?.secureConnectionStartTime;
    this.#requestStart = timingInfo.finalNetworkRequestStartTime;
    this.#finalResponseHeadersStart = finalResp;
    this.#firstInterimResponseStart = firstInterim;
    this.#responseStart = firstInterim !== 0 ? firstInterim : finalResp;
    this.#responseEnd = rawEnd;
    this.#transferSize =
      cacheMode === "local"
        ? 0
        : typeof encoded === "number"
          ? encoded + 300
          : NaN;
    this.#encodedBodySize = encoded;
    this.#decodedBodySize = decoded;
    this.#deliveryType = deliveryType;
    this.#responseStatus = responseStatus;
    this.#renderBlockingStatus =
      timingInfo.renderBlocking === true ? "blocking" : "non-blocking";
    this.#contentType = bodyInfo?.contentType ?? "";
    this.#contentEncoding = bodyInfo?.contentEncoding ?? "";
  }

  get initiatorType(): string {
    return this.#initiatorType;
  }
  get nextHopProtocol(): string | undefined {
    return this.#nextHopProtocol;
  }
  get workerStart(): number | undefined {
    return this.#workerStart;
  }
  get redirectStart(): number | undefined {
    return this.#redirectStart;
  }
  get redirectEnd(): number | undefined {
    return this.#redirectEnd;
  }
  get fetchStart(): number | undefined {
    return this.#fetchStart;
  }
  get domainLookupStart(): number | undefined {
    return this.#domainLookupStart;
  }
  get domainLookupEnd(): number | undefined {
    return this.#domainLookupEnd;
  }
  get connectStart(): number | undefined {
    return this.#connectStart;
  }
  get connectEnd(): number | undefined {
    return this.#connectEnd;
  }
  get secureConnectionStart(): number | undefined {
    return this.#secureConnectionStart;
  }
  get requestStart(): number | undefined {
    return this.#requestStart;
  }
  get finalResponseHeadersStart(): number | undefined {
    return this.#finalResponseHeadersStart;
  }
  get firstInterimResponseStart(): number {
    return this.#firstInterimResponseStart;
  }
  get responseStart(): number | undefined {
    return this.#responseStart;
  }
  get responseEnd(): number | undefined {
    return this.#responseEnd;
  }
  get transferSize(): number {
    return this.#transferSize;
  }
  get encodedBodySize(): number | undefined {
    return this.#encodedBodySize;
  }
  get decodedBodySize(): number | undefined {
    return this.#decodedBodySize;
  }
  get deliveryType(): string {
    return this.#deliveryType;
  }
  get responseStatus(): number {
    return this.#responseStatus;
  }
  get renderBlockingStatus(): string {
    return this.#renderBlockingStatus;
  }
  get contentType(): string {
    return this.#contentType;
  }
  get contentEncoding(): string {
    return this.#contentEncoding;
  }
  override get [Symbol.toStringTag](): string {
    return "PerformanceResourceTiming";
  }
  override toJSON() {
    return {
      name: this.name,
      entryType: this.entryType,
      startTime: this.startTime,
      duration: this.duration,
      initiatorType: this.#initiatorType,
      nextHopProtocol: this.#nextHopProtocol,
      workerStart: this.#workerStart,
      redirectStart: this.#redirectStart,
      redirectEnd: this.#redirectEnd,
      fetchStart: this.#fetchStart,
      domainLookupStart: this.#domainLookupStart,
      domainLookupEnd: this.#domainLookupEnd,
      connectStart: this.#connectStart,
      connectEnd: this.#connectEnd,
      secureConnectionStart: this.#secureConnectionStart,
      requestStart: this.#requestStart,
      finalResponseHeadersStart: this.#finalResponseHeadersStart,
      firstInterimResponseStart: this.#firstInterimResponseStart,
      responseStart: this.#responseStart,
      responseEnd: this.#responseEnd,
      transferSize: this.#transferSize,
      encodedBodySize: this.#encodedBodySize,
      decodedBodySize: this.#decodedBodySize,
      deliveryType: this.#deliveryType,
      responseStatus: this.#responseStatus,
      renderBlockingStatus: this.#renderBlockingStatus,
      contentType: this.#contentType,
      contentEncoding: this.#contentEncoding,
    };
  }
}

class PerformanceNodeTiming extends PerformanceEntry {
  constructor(key: symbol) {
    super(key, "node", "node", 0, 0);
    Object.defineProperties(this, {
      name: {
        value: "node",
        enumerable: true,
        writable: false,
        configurable: true,
      },
      entryType: {
        value: "node",
        enumerable: true,
        writable: false,
        configurable: true,
      },
      startTime: {
        value: 0,
        enumerable: true,
        writable: false,
        configurable: true,
      },
      duration: {
        get: (): number => now(),
        enumerable: true,
        configurable: true,
      },
      nodeStart: {
        get: (): number => readMilestone(1, 0),
        enumerable: true,
        configurable: true,
      },
      v8Start: {
        get: (): number => readMilestone(2, 0),
        enumerable: true,
        configurable: true,
      },
      environment: {
        get: (): number => readMilestone(3, 0),
        enumerable: true,
        configurable: true,
      },
      loopStart: {
        get: (): number => readMilestone(5, -1),
        enumerable: true,
        configurable: true,
      },
      loopExit: {
        get: (): number => readMilestone(6, -1),
        enumerable: true,
        configurable: true,
      },
      bootstrapComplete: {
        get: (): number => readMilestone(4, 0),
        enumerable: true,
        configurable: true,
      },
      idleTime: {
        get: (): number => Math.max(0, readTime(idleClock) - idleAtStart),
        enumerable: true,
        configurable: true,
      },
      uvMetricsInfo: {
        get: (): UvMetricsInfo => ({
          loopCount: readTimingMetric(7, 0),
          events: readTimingMetric(8, 0),
          eventsWaiting: readTimingMetric(9, 0),
        }),
        enumerable: true,
        configurable: true,
      },
      uvMetricsInfoBigInt: {
        get: (): UvMetricsInfoBigInt => ({
          loopCount: BigInt(Math.trunc(readTimingMetric(7, 0))),
          events: BigInt(Math.trunc(readTimingMetric(8, 0))),
          eventsWaiting: BigInt(Math.trunc(readTimingMetric(9, 0))),
        }),
        enumerable: false,
        configurable: true,
      },
    });
  }
  get nodeStart(): number {
    return readMilestone(1, 0);
  }
  get v8Start(): number {
    return readMilestone(2, 0);
  }
  get environment(): number {
    return readMilestone(3, 0);
  }
  get loopStart(): number {
    return readMilestone(5, -1);
  }
  get loopExit(): number {
    return readMilestone(6, -1);
  }
  get bootstrapComplete(): number {
    return readMilestone(4, 0);
  }
  get idleTime(): number {
    return Math.max(0, readTime(idleClock) - idleAtStart);
  }
  get uvMetricsInfo(): UvMetricsInfo {
    return {
      loopCount: readTimingMetric(7, 0),
      events: readTimingMetric(8, 0),
      eventsWaiting: readTimingMetric(9, 0),
    };
  }
  get uvMetricsInfoBigInt(): UvMetricsInfoBigInt {
    return {
      loopCount: BigInt(Math.trunc(readTimingMetric(7, 0))),
      events: BigInt(Math.trunc(readTimingMetric(8, 0))),
      eventsWaiting: BigInt(Math.trunc(readTimingMetric(9, 0))),
    };
  }
  override get [Symbol.toStringTag](): string {
    return "Object";
  }
  override toJSON() {
    return {
      name: this.name,
      entryType: this.entryType,
      startTime: this.startTime,
      duration: this.duration,
      nodeStart: this.nodeStart,
      v8Start: this.v8Start,
      bootstrapComplete: this.bootstrapComplete,
      environment: this.environment,
      loopStart: this.loopStart,
      loopExit: this.loopExit,
      idleTime: this.idleTime,
    };
  }
}

const nodeTiming = new PerformanceNodeTiming(internal);

class FunctionTiming extends PerformanceEntry {
  readonly detail: readonly unknown[];
  constructor(name: string, started: number, args: readonly unknown[]) {
    super(internal, name, "function", started, now() - started);
    this.detail = args;
  }
  override toJSON() {
    return { ...super.toJSON(), detail: this.detail };
  }
}

class PerformanceNodeEntry extends PerformanceEntry {
  readonly #detail: unknown;
  constructor(
    key: symbol,
    name: string,
    type: string,
    startTime: number,
    duration: number,
    detail?: unknown,
  ) {
    super(key, name, type, startTime, duration);
    this.#detail = detail;
  }
  get detail(): unknown {
    return this.#detail;
  }
  override toJSON() {
    if (this.#detail === undefined) return super.toJSON();
    return { ...super.toJSON(), detail: this.#detail };
  }
}

export class PerformanceObserverEntryList {
  readonly #entries: readonly PerformanceEntry[];
  constructor(key: symbol, entries: PerformanceEntry[]) {
    if (key !== internal) throw illegalConstructor();
    this.#entries = entries;
  }
  getEntries(): PerformanceEntry[] {
    return matching(this.#entries);
  }
  getEntriesByName(name: string, type?: string): PerformanceEntry[] {
    if (arguments.length === 0) throw missing("name");
    return matching(
      this.#entries,
      toName(name),
      type === undefined ? undefined : toName(type),
    );
  }
  getEntriesByType(type: string): PerformanceEntry[] {
    if (arguments.length === 0) throw missing("type");
    return matching(this.#entries, undefined, toName(type));
  }
  get [Symbol.toStringTag](): string {
    return "PerformanceObserverEntryList";
  }
}

function queueDelivery(observer: PerformanceObserver): void {
  pending.add(observer);
  if (deliveryQueued) return;
  deliveryQueued = true;
  if (typeof schedule !== "function")
    throw new Error("PerformanceObserver scheduling is unavailable");
  schedule(() => {
    deliveryQueued = false;
    const ready = [...pending];
    pending.clear();
    for (const item of ready) item[deliver]();
  });
}

const deliver = Symbol();
const addEntry = Symbol();
const supportedTypes = Object.freeze([
  "dns",
  "function",
  "gc",
  "http",
  "http2",
  "mark",
  "measure",
  "net",
  "quic",
  "resource",
]);
let obsCountDns = 0;
let obsCountFunction = 0;
let obsCountGc = 0;
let obsCountHttp = 0;
let obsCountHttp2 = 0;
let obsCountMark = 0;
let obsCountMeasure = 0;
let obsCountNet = 0;
let obsCountQuic = 0;
let obsCountResource = 0;

function hasObserver(type: string): boolean {
  switch (type) {
    case "dns":
      return obsCountDns > 0;
    case "function":
      return obsCountFunction > 0;
    case "gc":
      return obsCountGc > 0;
    case "http":
      return obsCountHttp > 0;
    case "http2":
      return obsCountHttp2 > 0;
    case "mark":
      return obsCountMark > 0;
    case "measure":
      return obsCountMeasure > 0;
    case "net":
      return obsCountNet > 0;
    case "quic":
      return obsCountQuic > 0;
    case "resource":
      return obsCountResource > 0;
  }
  return false;
}

function onNativeGcEntry(
  startMs: number,
  durationMs: number,
  kind: number,
  flags: number,
): void {
  if (obsCountGc <= 0) return;
  const relStart = Math.max(0, startMs - start);
  emitNodeEntry("gc", "gc", relStart, durationMs, { kind, flags });
}

function syncNativeGcObserver(enabled: boolean): void {
  const fn = schedulingFunction("setGcObserver");
  if (typeof fn !== "function") return;
  Reflect.apply(fn, undefined, enabled ? [true, onNativeGcEntry] : [false]);
}

function drainNativeGcEntries(): void {
  if (obsCountGc <= 0) return;
  const fn = schedulingFunction("drainGcEntries");
  if (typeof fn === "function") Reflect.apply(fn, undefined, []);
}

function adjustObserverCount(type: string, delta: number): void {
  switch (type) {
    case "dns":
      obsCountDns += delta;
      break;
    case "function":
      obsCountFunction += delta;
      break;
    case "gc": {
      const prev = obsCountGc;
      obsCountGc += delta;
      if (prev === 0 && obsCountGc > 0) syncNativeGcObserver(true);
      else if (prev > 0 && obsCountGc === 0) syncNativeGcObserver(false);
      break;
    }
    case "http":
      obsCountHttp += delta;
      break;
    case "http2":
      obsCountHttp2 += delta;
      break;
    case "mark":
      obsCountMark += delta;
      break;
    case "measure":
      obsCountMeasure += delta;
      break;
    case "net":
      obsCountNet += delta;
      break;
    case "quic":
      obsCountQuic += delta;
      break;
    case "resource":
      obsCountResource += delta;
      break;
  }
}

export class PerformanceObserver {
  readonly #callback: ObserverCallback;
  readonly #types = new Set<string>();
  #mode: "single" | "multiple" | undefined;
  #records: PerformanceEntry[] = [];

  constructor(callback: ObserverCallback) {
    if (typeof callback !== "function")
      throw invalidArgument("callback", "a function", callback);
    this.#callback = callback;
  }
  static get supportedEntryTypes(): readonly string[] {
    return supportedTypes;
  }
  get [Symbol.toStringTag](): string {
    return "PerformanceObserver";
  }

  observe(options: ObserverOptions = {}): void {
    if (
      typeof options !== "object" ||
      options === null ||
      Array.isArray(options)
    )
      throw invalidArgument("options", "an object", options);
    const { entryTypes, type, buffered } = options;
    if (entryTypes === undefined && type === undefined)
      throw missingPair("options.entryTypes", "options.type");
    if (entryTypes !== undefined && type !== undefined)
      throw codedError(
        new TypeError(
          "The property 'options.entryTypes' options.entryTypes can not set with options.type together.",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    const mode = type === undefined ? "multiple" : "single";
    if (this.#mode !== undefined && this.#mode !== mode)
      throw new DOMException(
        mode === "multiple"
          ? "PerformanceObserver can not change to multiple observations"
          : "PerformanceObserver can not change to single observation",
        "InvalidModificationError",
      );
    this.#mode = mode;
    const wasActive = observers.has(this);
    if (type === undefined) {
      if (!Array.isArray(entryTypes))
        throw invalidArgument("options.entryTypes", "an array", entryTypes);
      if (wasActive) {
        for (const existing of this.#types) adjustObserverCount(existing, -1);
      }
      this.#types.clear();
      for (const entryType of entryTypes)
        if (supportedTypes.includes(entryType)) this.#types.add(entryType);
      if (this.#types.size === 0) {
        observers.delete(this);
        this.disconnect();
        return;
      }
      observers.add(this);
      for (const activeType of this.#types) adjustObserverCount(activeType, 1);
    } else {
      if (!supportedTypes.includes(type)) return;
      const added = !this.#types.has(type);
      this.#types.add(type);
      if (!wasActive) {
        observers.add(this);
        for (const activeType of this.#types)
          adjustObserverCount(activeType, 1);
      } else if (added) {
        adjustObserverCount(type, 1);
      }
      if (buffered) {
        this.#records.push(...timelineMatching(undefined, type));
        queueDelivery(this);
      }
    }
  }
  disconnect(): void {
    if (observers.has(this)) {
      for (const activeType of this.#types) adjustObserverCount(activeType, -1);
      observers.delete(this);
    }
    pending.delete(this);
    this.#types.clear();
    this.#mode = undefined;
    this.#records = [];
  }
  takeRecords(): PerformanceEntry[] {
    if (this.#types.has("gc")) drainNativeGcEntries();
    const records = this.#records;
    this.#records = [];
    return records;
  }
  [addEntry](entry: PerformanceEntry): void {
    if (!this.#types.has(entry.entryType)) return;
    this.#records.push(entry);
    queueDelivery(this);
  }
  [deliver](): void {
    if (observers.has(this))
      this.#callback(
        new PerformanceObserverEntryList(internal, this.takeRecords()),
        this,
      );
  }
}

function publish<Entry extends PerformanceEntry>(
  entry: Entry,
  retain: boolean,
): Entry {
  if (retain) {
    if (entry instanceof PerformanceMark) markEntries.push(entry);
    else if (entry instanceof PerformanceMeasure) measureEntries.push(entry);
    else if (entry instanceof PerformanceResourceTiming)
      resourceEntries.push(entry);
  }
  for (const observer of observers) observer[addEntry](entry);
  return entry;
}

function emitNodeEntry(
  entryType: string,
  name: string,
  startTime: number,
  duration: number,
  detail: unknown,
): void {
  if (!hasObserver(entryType)) return;
  publish(
    new PerformanceNodeEntry(
      internal,
      name,
      entryType,
      startTime,
      duration,
      detail,
    ),
    false,
  );
}

setPerfHooksBridge(hasObserver, emitNodeEntry, now);

function clearBuffer(buffer: PerformanceEntry[], name?: string): void {
  if (name === undefined) {
    buffer.length = 0;
    return;
  }
  const count = buffer.length;
  let write = 0;
  for (let index = 0; index < count; index++) {
    const entry = buffer[index];
    if (entry === undefined) continue;
    if (entry.name === name) continue;
    if (write !== index) buffer[write] = entry;
    write++;
  }
  if (write < count) buffer.length = write;
}

function clear(type: string, name?: string): void {
  if (type === "mark") {
    clearBuffer(markEntries, name);
  } else if (type === "measure") {
    clearBuffer(measureEntries, name);
  } else if (type === "resource") {
    clearBuffer(resourceEntries, name);
    resourceTimingBufferCurrentSize = resourceEntries.length;
  }
}

function flushSecondaryResourceBuffer(): void {
  resourceBufferFullQueued = false;
  while (secondaryResourceTimingBuffer.length > 0) {
    const excessBefore = secondaryResourceTimingBuffer.length;
    performance.dispatchEvent(new Event("resourcetimingbufferfull"));
    while (
      secondaryResourceTimingBuffer.length > 0 &&
      resourceTimingBufferCurrentSize < resourceTimingBufferSizeLimit
    ) {
      const next = secondaryResourceTimingBuffer.shift();
      if (next !== undefined) {
        resourceEntries.push(next);
        resourceTimingBufferCurrentSize++;
      }
    }
    if (secondaryResourceTimingBuffer.length >= excessBefore) {
      secondaryResourceTimingBuffer.length = 0;
      break;
    }
  }
}

function bufferResourceTiming(entry: PerformanceResourceTiming): void {
  if (
    resourceTimingBufferCurrentSize < resourceTimingBufferSizeLimit &&
    secondaryResourceTimingBuffer.length === 0
  ) {
    resourceEntries.push(entry);
    resourceTimingBufferCurrentSize++;
    return;
  }
  secondaryResourceTimingBuffer.push(entry);
  if (!resourceBufferFullQueued) {
    resourceBufferFullQueued = true;
    if (typeof schedule === "function") {
      schedule(flushSecondaryResourceBuffer);
    } else {
      queueMicrotask(flushSecondaryResourceBuffer);
    }
  }
}

// --- HDR Histogram implementation (portable TS, Node 26 compatible) ---

const hdrMaxInt64 = 9223372036854775807n;
const hdrMagic0 = 0x54; // 'T'
const hdrMagic1 = 0x48; // 'H'
const hdrMagic2 = 0x53; // 'S'
const hdrMagic3 = 0x54; // 'T'
const hdrFormatVersion = 1;
const hdrMaxSlidingChunks = 1024;

function bitLengthBig(value: bigint): number {
  if (value <= 0n) return 0;
  let bits = 0;
  let cur = value;
  while (cur > 0n) {
    bits++;
    cur >>= 1n;
  }
  return bits;
}

class HdrCore {
  readonly lowest: bigint;
  readonly highest: bigint;
  readonly figures: number;
  readonly unitMagnitude: number;
  readonly subBucketHalfCountMagnitude: number;
  readonly subBucketCount: number;
  readonly subBucketHalfCount: number;
  readonly subBucketMask: bigint;
  readonly bucketCount: number;
  readonly chunkCount: number;
  readonly buckets: (Float64Array | undefined)[];
  totalCount = 0;
  exceedsCount = 0;
  minBucketVal = -1n;
  maxBucketVal = 0n;
  lastDeltaNs = -1;

  constructor(lowest: bigint, highest: bigint, figures: number) {
    this.lowest = lowest;
    this.highest = highest;
    this.figures = figures;
    this.unitMagnitude = Math.max(0, bitLengthBig(lowest) - 1);
    const largestSingle = 2 * Math.pow(10, figures);
    this.subBucketHalfCountMagnitude = Math.max(
      0,
      Math.ceil(Math.log2(largestSingle)) - 1,
    );
    this.subBucketCount = 1 << (this.subBucketHalfCountMagnitude + 1);
    this.subBucketHalfCount = this.subBucketCount >>> 1;
    this.subBucketMask =
      BigInt(this.subBucketCount - 1) << BigInt(this.unitMagnitude);
    let smallestUntrackable =
      BigInt(this.subBucketCount) << BigInt(this.unitMagnitude);
    let bucketsNeeded = 1;
    while (smallestUntrackable <= highest) {
      if (smallestUntrackable > 1n << 62n) {
        bucketsNeeded++;
        break;
      }
      smallestUntrackable <<= 1n;
      bucketsNeeded++;
    }
    this.bucketCount = bucketsNeeded;
    this.chunkCount = bucketsNeeded + 1;
    this.buckets = new Array<Float64Array | undefined>(this.chunkCount);
  }

  private locationOf(value: bigint): {
    chunk: number;
    off: number;
    bIdx: number;
    sbIdx: number;
  } {
    const masked = value | this.subBucketMask;
    const pow2Ceiling = bitLengthBig(masked);
    const bucketIndex =
      pow2Ceiling - this.unitMagnitude - (this.subBucketHalfCountMagnitude + 1);
    const bIdx = bucketIndex < 0 ? 0 : bucketIndex;
    const sbIdx = Number(value >> BigInt(bIdx + this.unitMagnitude));
    if (bIdx === 0 && sbIdx < this.subBucketHalfCount) {
      return { chunk: 0, off: sbIdx, bIdx: 0, sbIdx };
    }
    return {
      chunk: bIdx + 1,
      off: sbIdx - this.subBucketHalfCount,
      bIdx,
      sbIdx,
    };
  }

  valueFromLocation(chunk: number, off: number): bigint {
    if (chunk === 0) return BigInt(off) << BigInt(this.unitMagnitude);
    const bIdx = chunk - 1;
    const sbIdx = off + this.subBucketHalfCount;
    return BigInt(sbIdx) << BigInt(bIdx + this.unitMagnitude);
  }

  rangeSize(chunk: number): bigint {
    const bIdx = chunk === 0 ? 0 : chunk - 1;
    return 1n << BigInt(bIdx + this.unitMagnitude);
  }

  highestEquivalent(chunk: number, off: number): bigint {
    return this.valueFromLocation(chunk, off) + this.rangeSize(chunk) - 1n;
  }

  medianEquivalent(chunk: number, off: number): bigint {
    const base = this.valueFromLocation(chunk, off);
    const size = this.rangeSize(chunk);
    return base + (size >> 1n);
  }

  recordValue(value: bigint, count: number): void {
    if (value > this.highest) {
      this.exceedsCount += count;
      return;
    }
    const loc = this.locationOf(value);
    if (loc.chunk >= this.chunkCount) {
      this.exceedsCount += count;
      return;
    }
    let arr = this.buckets[loc.chunk];
    if (arr === undefined) {
      arr = new Float64Array(this.subBucketHalfCount);
      this.buckets[loc.chunk] = arr;
    }
    arr[loc.off] = (arr[loc.off] ?? 0) + count;
    this.totalCount += count;
    const lowVal = this.valueFromLocation(loc.chunk, loc.off);
    const highVal = this.highestEquivalent(loc.chunk, loc.off);
    if (this.minBucketVal < 0n || lowVal < this.minBucketVal)
      this.minBucketVal = lowVal;
    if (highVal > this.maxBucketVal) this.maxBucketVal = highVal;
  }

  reset(): void {
    for (let i = 0; i < this.chunkCount; i++) this.buckets[i] = undefined;
    this.totalCount = 0;
    this.exceedsCount = 0;
    this.minBucketVal = -1n;
    this.maxBucketVal = 0n;
    this.lastDeltaNs = -1;
  }

  addCore(other: HdrCore): void {
    this.exceedsCount += other.exceedsCount;
    for (let c = 0; c < other.chunkCount; c++) {
      const arr = other.buckets[c];
      if (arr === undefined) continue;
      for (let off = 0; off < arr.length; off++) {
        const count = arr[off] ?? 0;
        if (count === 0) continue;
        const val = other.valueFromLocation(c, off);
        this.recordValue(val, count);
      }
    }
  }

  mean(): number {
    if (this.totalCount === 0) return 0;
    let total = 0;
    for (let c = 0; c < this.chunkCount; c++) {
      const arr = this.buckets[c];
      if (arr === undefined) continue;
      for (let off = 0; off < arr.length; off++) {
        const count = arr[off] ?? 0;
        if (count === 0) continue;
        total += count * Number(this.medianEquivalent(c, off));
      }
    }
    return total / this.totalCount;
  }

  stddev(): number {
    if (this.totalCount === 0) return 0;
    const avg = this.mean();
    let sumSq = 0;
    for (let c = 0; c < this.chunkCount; c++) {
      const arr = this.buckets[c];
      if (arr === undefined) continue;
      for (let off = 0; off < arr.length; off++) {
        const count = arr[off] ?? 0;
        if (count === 0) continue;
        const diff = Number(this.medianEquivalent(c, off)) - avg;
        sumSq += count * diff * diff;
      }
    }
    return Math.sqrt(sumSq / this.totalCount);
  }

  percentileBigInt(p: number): bigint {
    if (this.totalCount === 0) return 0n;
    let target = Math.floor((p / 100) * this.totalCount + 0.5);
    if (target < 1) target = 1;
    let running = 0;
    let lastChunk = 0;
    let lastOff = 0;
    for (let c = 0; c < this.chunkCount; c++) {
      const arr = this.buckets[c];
      if (arr === undefined) continue;
      for (let off = 0; off < arr.length; off++) {
        const count = arr[off] ?? 0;
        if (count === 0) continue;
        lastChunk = c;
        lastOff = off;
        running += count;
        if (running >= target) return this.highestEquivalent(c, off);
      }
    }
    return this.highestEquivalent(lastChunk, lastOff);
  }

  percentilesMapBigInt(): Map<number, bigint> {
    const result = new Map<number, bigint>();
    if (this.totalCount === 0) {
      result.set(100, 0n);
      return result;
    }
    let running = 0;
    let step = 0;
    let targetPct = 0;
    let lastValue = 0n;
    for (let c = 0; c < this.chunkCount; c++) {
      const arr = this.buckets[c];
      if (arr === undefined) continue;
      for (let off = 0; off < arr.length; off++) {
        const count = arr[off] ?? 0;
        if (count === 0) continue;
        running += count;
        lastValue = this.valueFromLocation(c, off);
        const pct = (100 * running) / this.totalCount;
        while (targetPct <= pct && targetPct < 100) {
          result.set(targetPct, lastValue);
          if (running >= this.totalCount) {
            targetPct = 100;
            break;
          }
          step++;
          const nextPct = 100 - 100 / Math.pow(2, step);
          if (nextPct <= targetPct) {
            targetPct = 100;
            break;
          }
          targetPct = nextPct;
        }
      }
    }
    result.set(100, lastValue);
    return result;
  }

  exportBytes(): Uint8Array {
    const entries: number[] = [];
    for (let c = 0; c < this.chunkCount; c++) {
      const arr = this.buckets[c];
      if (arr === undefined) continue;
      for (let off = 0; off < arr.length; off++) {
        const count = arr[off] ?? 0;
        if (count !== 0) entries.push(c, off, count);
      }
    }
    const pairCount = entries.length / 3;
    const byteLength = 36 + pairCount * 16;
    const buffer = new ArrayBuffer(byteLength);
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    bytes[0] = hdrMagic0;
    bytes[1] = hdrMagic1;
    bytes[2] = hdrMagic2;
    bytes[3] = hdrMagic3;
    bytes[4] = hdrFormatVersion;
    bytes[5] = this.figures;
    bytes[6] = 0;
    bytes[7] = 0;
    view.setBigInt64(8, this.lowest, true);
    view.setBigInt64(16, this.highest, true);
    view.setFloat64(24, this.exceedsCount, true);
    view.setUint32(32, pairCount, true);
    let pos = 36;
    for (let i = 0; i < entries.length; i += 3) {
      view.setUint32(pos, entries[i] ?? 0, true);
      view.setUint32(pos + 4, entries[i + 1] ?? 0, true);
      view.setFloat64(pos + 8, entries[i + 2] ?? 0, true);
      pos += 16;
    }
    return bytes;
  }

  static fromBytes(bytes: Uint8Array): HdrCore {
    if (bytes.byteLength < 36)
      throw codedError(
        new TypeError("Invalid serialized histogram data"),
        "ERR_INVALID_ARG_VALUE",
      );
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (
      bytes[0] !== hdrMagic0 ||
      bytes[1] !== hdrMagic1 ||
      bytes[2] !== hdrMagic2 ||
      bytes[3] !== hdrMagic3 ||
      bytes[4] !== hdrFormatVersion
    )
      throw codedError(
        new TypeError("Invalid serialized histogram header"),
        "ERR_INVALID_ARG_VALUE",
      );
    const figures = bytes[5] ?? 3;
    const lowest = view.getBigInt64(8, true);
    const highest = view.getBigInt64(16, true);
    const exceeds = view.getFloat64(24, true);
    const pairCount = view.getUint32(32, true);
    if (
      figures < 1 ||
      figures > 5 ||
      lowest < 1n ||
      highest < 2n * lowest ||
      bytes.byteLength < 36 + pairCount * 16
    )
      throw codedError(
        new TypeError("Invalid serialized histogram payload"),
        "ERR_INVALID_ARG_VALUE",
      );
    const core = new HdrCore(lowest, highest, figures);
    core.exceedsCount = exceeds;
    let pos = 36;
    for (let i = 0; i < pairCount; i++) {
      const chunk = view.getUint32(pos, true);
      const off = view.getUint32(pos + 4, true);
      const count = view.getFloat64(pos + 8, true);
      pos += 16;
      if (
        chunk < core.chunkCount &&
        off < core.subBucketHalfCount &&
        count > 0
      ) {
        const val = core.valueFromLocation(chunk, off);
        core.recordValue(val, count);
      }
    }
    return core;
  }
}

const getCore = Symbol("hdrCore");
const recordableBrand = Symbol("recordableHistogram");

function validatePercentileArg(percentile: unknown): number {
  if (typeof percentile !== "number")
    throw invalidArgument("percentile", "of type number", percentile);
  if (Number.isNaN(percentile) || percentile <= 0 || percentile > 100)
    throw outOfRange("percentile", "> 0 && <= 100", percentile);
  return percentile;
}

function validateRecordValue(val: unknown): bigint {
  if (typeof val === "bigint") {
    if (val < 0n || val > hdrMaxInt64)
      throw codedError(
        new RangeError(
          'The value of "val" is out of range. It must be >= 0n && <= 9223372036854775807n. Received ' +
            String(val) +
            "n",
        ),
        "ERR_OUT_OF_RANGE",
      );
    return val;
  }
  if (typeof val !== "number")
    throw invalidArgument("val", "of type number", val);
  if (!Number.isInteger(val)) throw outOfRange("val", "an integer", val);
  if (val < 0 || val > Number.MAX_SAFE_INTEGER)
    throw outOfRange(
      "val",
      ">= 0 && <= " + String(Number.MAX_SAFE_INTEGER),
      val,
    );
  return BigInt(val);
}

class Histogram {
  readonly #core: HdrCore;

  constructor(key: symbol, core: HdrCore) {
    if (key !== internal) throw illegalConstructor();
    this.#core = core;
  }
  [getCore](): HdrCore {
    return this.#core;
  }
  get count(): number {
    return this.#core.totalCount;
  }
  get countBigInt(): bigint {
    return BigInt(Math.trunc(this.#core.totalCount));
  }
  get min(): number {
    return this.#core.minBucketVal < 0n ? 0 : Number(this.#core.minBucketVal);
  }
  get minBigInt(): bigint {
    return this.#core.minBucketVal < 0n ? 0n : this.#core.minBucketVal;
  }
  get max(): number {
    return Number(this.#core.maxBucketVal);
  }
  get maxBigInt(): bigint {
    return this.#core.maxBucketVal;
  }
  get mean(): number {
    return this.#core.mean();
  }
  get stddev(): number {
    return this.#core.stddev();
  }
  get exceeds(): number {
    return this.#core.exceedsCount;
  }
  get exceedsBigInt(): bigint {
    return BigInt(Math.trunc(this.#core.exceedsCount));
  }
  get percentiles(): Map<number, number> {
    const big = this.#core.percentilesMapBigInt();
    const out = new Map<number, number>();
    for (const [k, v] of big) out.set(k, Number(v));
    return out;
  }
  get percentilesBigInt(): Map<number, bigint> {
    return this.#core.percentilesMapBigInt();
  }
  percentile(percentile: number): number {
    const p = validatePercentileArg(percentile);
    return Number(this.#core.percentileBigInt(p));
  }
  percentileBigInt(percentile: number): bigint {
    const p = validatePercentileArg(percentile);
    return this.#core.percentileBigInt(p);
  }
  reset(): void {
    this.#core.reset();
  }
  export(): Uint8Array {
    return this.#core.exportBytes();
  }
  toJSON() {
    const pctMap = this.percentiles;
    const percentilesObj: Record<string, number> = {};
    for (const [k, v] of pctMap) percentilesObj[String(k)] = v;
    return {
      count: this.count,
      min: this.min,
      max: this.max,
      mean: this.mean,
      exceeds: this.exceeds,
      stddev: this.stddev,
      percentiles: percentilesObj,
    };
  }
}

class RecordableHistogram extends Histogram {
  readonly [recordableBrand] = true;

  constructor(key: symbol, core: HdrCore) {
    super(key, core);
  }
  record(val: number | bigint): void {
    const big = validateRecordValue(val);
    this[getCore]().recordValue(big, 1);
  }
  recordDelta(): void {
    const core = this[getCore]();
    const currentNs = Math.trunc(readTime(clock) * 1e6);
    if (core.lastDeltaNs >= 0) {
      const delta = currentNs - core.lastDeltaNs;
      if (delta >= 0) core.recordValue(BigInt(delta), 1);
    }
    core.lastDeltaNs = currentNs;
  }
  add(other: RecordableHistogram): void {
    if (!(other instanceof RecordableHistogram))
      throw invalidArgument(
        "other",
        "an instance of RecordableHistogram",
        other,
      );
    this[getCore]().addCore(other[getCore]());
  }
}

class ELDHistogram extends Histogram {
  readonly #resolution: number;
  #enabled = false;
  #stopTimer: (() => void) | undefined = undefined;
  #lastTickNs = 0;

  constructor(key: symbol, core: HdrCore, resolution: number) {
    super(key, core);
    this.#resolution = resolution;
  }
  enable(): boolean {
    if (this.#enabled) return false;
    this.#enabled = true;
    this.#lastTickNs = readTime(clock) * 1e6;
    const core = this[getCore]();
    const tick = (): void => {
      if (!this.#enabled) return;
      const nowNs = readTime(clock) * 1e6;
      const delta = Math.max(1, Math.trunc(nowNs - this.#lastTickNs));
      this.#lastTickNs = nowNs;
      core.recordValue(BigInt(delta), 1);
    };
    const starter = schedulingFunction("startUnrefInterval");
    if (typeof starter === "function") {
      const stopper: unknown = Reflect.apply(starter, undefined, [
        tick,
        this.#resolution,
      ]);
      this.#stopTimer =
        typeof stopper === "function"
          ? (): void => {
              Reflect.apply(stopper, undefined, []);
            }
          : undefined;
    } else {
      const handle = setInterval(tick, this.#resolution);
      const unrefTarget: unknown = handle;
      if (typeof unrefTarget === "object" && unrefTarget !== null) {
        const unrefFn: unknown = Reflect.get(unrefTarget, "unref");
        if (typeof unrefFn === "function")
          Reflect.apply(unrefFn, unrefTarget, []);
      }
      this.#stopTimer = (): void => {
        clearInterval(handle);
      };
    }
    return true;
  }
  disable(): boolean {
    if (!this.#enabled) return false;
    this.#enabled = false;
    const stop = this.#stopTimer;
    this.#stopTimer = undefined;
    if (stop !== undefined) stop();
    return true;
  }
}

class SlidingWindowHistogram {
  readonly #chunks: HdrCore[];
  readonly #chunkCount: number;
  readonly #timeBased: boolean;
  readonly #chunkDurationMs: number;
  readonly #recordsPerChunk: number;
  #currentIdx = 0;
  #currentChunkRecords = 0;
  #chunkStartMs: number[];
  #activeChunks = 1;

  constructor(
    key: symbol,
    lowest: bigint,
    highest: bigint,
    figures: number,
    chunks: number,
    timeBased: boolean,
    chunkDurationMs: number,
    recordsPerChunk: number,
  ) {
    if (key !== internal) throw illegalConstructor();
    this.#chunkCount = chunks;
    this.#timeBased = timeBased;
    this.#chunkDurationMs = chunkDurationMs;
    this.#recordsPerChunk = recordsPerChunk;
    this.#chunks = [];
    this.#chunkStartMs = [];
    const t = readTime(clock);
    for (let i = 0; i < chunks; i++) {
      this.#chunks.push(new HdrCore(lowest, highest, figures));
      this.#chunkStartMs.push(t);
    }
  }

  private rotateIfNeeded(): void {
    if (this.#timeBased) {
      const t = readTime(clock);
      const startMs = this.#chunkStartMs[this.#currentIdx] ?? t;
      const elapsed = t - startMs;
      if (elapsed >= this.#chunkDurationMs) {
        const steps = Math.min(
          this.#chunkCount,
          Math.floor(elapsed / this.#chunkDurationMs),
        );
        for (let i = 0; i < steps; i++) {
          this.#currentIdx = (this.#currentIdx + 1) % this.#chunkCount;
          const slot = this.#chunks[this.#currentIdx];
          if (slot !== undefined) slot.reset();
          this.#chunkStartMs[this.#currentIdx] = t;
          if (this.#activeChunks < this.#chunkCount) this.#activeChunks++;
        }
      }
      return;
    }
    if (this.#currentChunkRecords >= this.#recordsPerChunk) {
      this.#currentIdx = (this.#currentIdx + 1) % this.#chunkCount;
      const slot = this.#chunks[this.#currentIdx];
      if (slot !== undefined) slot.reset();
      this.#currentChunkRecords = 0;
      if (this.#activeChunks < this.#chunkCount) this.#activeChunks++;
    }
  }

  record(val: number | bigint): void {
    const big = validateRecordValue(val);
    this.rotateIfNeeded();
    const slot = this.#chunks[this.#currentIdx];
    if (slot !== undefined) slot.recordValue(big, 1);
    if (!this.#timeBased) this.#currentChunkRecords++;
  }

  reset(): void {
    const t = readTime(clock);
    for (let i = 0; i < this.#chunkCount; i++) {
      const slot = this.#chunks[i];
      if (slot !== undefined) slot.reset();
      this.#chunkStartMs[i] = t;
    }
    this.#currentIdx = 0;
    this.#currentChunkRecords = 0;
    this.#activeChunks = 1;
  }

  snapshot(): Histogram {
    if (this.#timeBased) this.rotateIfNeeded();
    const first = this.#chunks[0];
    const merged = new HdrCore(
      first !== undefined ? first.lowest : 1n,
      first !== undefined ? first.highest : BigInt(Number.MAX_SAFE_INTEGER),
      first !== undefined ? first.figures : 3,
    );
    const t = readTime(clock);
    const windowMs = this.#chunkCount * this.#chunkDurationMs;
    for (let i = 0; i < this.#chunkCount; i++) {
      const slot = this.#chunks[i];
      if (
        slot === undefined ||
        (slot.totalCount === 0 && slot.exceedsCount === 0)
      )
        continue;
      if (this.#timeBased) {
        const slotStart = this.#chunkStartMs[i] ?? 0;
        if (t - slotStart >= windowMs) continue;
      }
      merged.addCore(slot);
    }
    return new Histogram(internal, merged);
  }
}

Object.defineProperty(Histogram.prototype, cloneExportSymbol, {
  value(this: Histogram): readonly [string, string, Uint8Array] {
    const mode =
      this instanceof RecordableHistogram ? "recordable" : "readonly";
    return ["histogram", mode, this.export()];
  },
  writable: false,
  enumerable: false,
  configurable: true,
});

Object.defineProperty(SlidingWindowHistogram.prototype, cloneExportSymbol, {
  value(): readonly [string, string, Uint8Array] {
    return ["uncloneable", "", new Uint8Array(0)];
  },
  writable: false,
  enumerable: false,
  configurable: true,
});

function reconstructHistogram(mode: string, bytes: Uint8Array): Histogram {
  const core = HdrCore.fromBytes(bytes);
  if (mode === "recordable") return new RecordableHistogram(internal, core);
  return new Histogram(internal, core);
}

export function createHistogram(
  options: HistogramOptions = {},
): RecordableHistogram {
  validatePlainObject(options, "options");
  const validated = validateHistogramOptions(
    options.lowest ?? 1,
    options.highest ?? Number.MAX_SAFE_INTEGER,
    options.figures ?? 3,
  );
  return new RecordableHistogram(
    internal,
    new HdrCore(
      BigInt(validated.lowest),
      BigInt(validated.highest),
      validated.figures,
    ),
  );
}

export function createSlidingWindowHistogram(
  options: SlidingWindowHistogramOptions,
): SlidingWindowHistogram {
  validatePlainObject(options, "options");
  const chunks = validateIntOption(
    options.chunks,
    "options.chunks",
    1,
    hdrMaxSlidingChunks,
  );
  const validated = validateHistogramOptions(
    options.lowest ?? 1,
    options.highest ?? Number.MAX_SAFE_INTEGER,
    options.figures ?? 3,
  );
  const timeBased = options.chunkDuration !== undefined;
  const countBased = options.recordsPerChunk !== undefined;
  if (timeBased === countBased)
    throw codedError(
      new TypeError(
        'The argument \'options\' must specify exactly one of "chunkDuration" or "recordsPerChunk"',
      ),
      "ERR_INVALID_ARG_VALUE",
    );
  let chunkDurationMs = 0;
  let recordsPerChunk = 0;
  if (timeBased) {
    chunkDurationMs = validateIntOption(
      options.chunkDuration,
      "options.chunkDuration",
      1,
      Number.MAX_SAFE_INTEGER,
    );
  } else {
    recordsPerChunk = validateIntOption(
      options.recordsPerChunk,
      "options.recordsPerChunk",
      1,
      Number.MAX_SAFE_INTEGER,
    );
  }
  return new SlidingWindowHistogram(
    internal,
    BigInt(validated.lowest),
    BigInt(validated.highest),
    validated.figures,
    chunks,
    timeBased,
    chunkDurationMs,
    recordsPerChunk,
  );
}

export function importHistogram(data: Uint8Array): RecordableHistogram {
  if (!(data instanceof Uint8Array))
    throw invalidArgument("data", "an instance of Uint8Array", data);
  return new RecordableHistogram(internal, HdrCore.fromBytes(data));
}

export function monitorEventLoopDelay(
  options: EventLoopDelayOptions = {},
): ELDHistogram {
  validatePlainObject(options, "options");
  const samplePerIteration = options.samplePerIteration ?? false;
  if (typeof samplePerIteration !== "boolean")
    throw invalidProperty(
      "options.samplePerIteration",
      "of type boolean",
      samplePerIteration,
    );
  const resolution = validateIntOption(
    options.resolution ?? 10,
    "options.resolution",
    1,
    Number.MAX_SAFE_INTEGER,
  );
  const lowest = options.lowest ?? 1;
  const highest = options.highest;
  const figures = options.figures ?? 3;
  const low = validateIntOption(
    lowest,
    "options.lowest",
    1,
    Number.MAX_SAFE_INTEGER,
  );
  let highBig: bigint;
  if (highest === undefined) {
    highBig = hdrMaxInt64;
  } else {
    const validated = validateHistogramOptions(low, highest, figures);
    highBig = BigInt(validated.highest);
  }
  const figs = validateIntOption(figures, "options.figures", 1, 5);
  return new ELDHistogram(
    internal,
    new HdrCore(BigInt(low), highBig, figs),
    resolution,
  );
}

export function eventLoopUtilization(
  first?: Utilization,
  second?: Utilization,
): Utilization {
  const loopStarted = readMilestone(5, 0);
  if (loopStarted < 0) {
    return { idle: 0, active: 0, utilization: 0 };
  }
  const idle = Math.max(0, readTime(idleClock) - idleAtStart);
  const active = Math.max(0, now() - loopStarted - idle);
  const recent =
    second === undefined ? { idle, active } : (first ?? { idle, active });
  const prior = second ?? first;
  const deltaIdle = recent.idle - (prior?.idle ?? 0);
  const deltaActive = recent.active - (prior?.active ?? 0);
  const elapsed = deltaIdle + deltaActive;
  return {
    idle: deltaIdle,
    active: deltaActive,
    utilization: elapsed === 0 ? 0 : deltaActive / elapsed,
  };
}

export function timerify<Args extends unknown[], Result>(
  fn: (...args: Args) => Result,
  options?: { histogram?: RecordableHistogram },
): (...args: Args) => Result {
  if (typeof fn !== "function") throw invalidArgument("fn", "a function", fn);
  if (
    options !== undefined &&
    (typeof options !== "object" || options === null)
  )
    throw invalidArgument("options", "an object", options);
  const histogram = options?.histogram;
  if (histogram !== undefined && !(histogram instanceof RecordableHistogram))
    throw invalidProperty(
      "options.histogram",
      "an instance of RecordableHistogram",
      histogram,
    );
  function timed(this: unknown, ...args: Args): Result {
    const started = now();
    function finish(): void {
      const entry = new FunctionTiming(fn.name, started, args);
      if (histogram !== undefined)
        histogram.record(Math.max(0, Math.ceil(entry.duration * 1e6)));
      publish(entry, false);
    }
    const result: Result =
      new.target === undefined
        ? Reflect.apply(fn, this, args)
        : Reflect.construct(fn, args, fn);
    const candidate: unknown = result;
    if (
      new.target === undefined &&
      ((typeof candidate === "object" && candidate !== null) ||
        typeof candidate === "function")
    ) {
      const finalize: unknown = Reflect.get(candidate, "finally");
      if (typeof finalize === "function")
        return Reflect.apply(finalize, candidate, [finish]);
    }
    finish();
    return result;
  }
  Object.defineProperty(timed, "name", { value: "timerified " + fn.name });
  Object.defineProperty(timed, "length", { value: fn.length });
  return timed;
}

export class Performance extends EventTarget {
  readonly #timeOrigin: number;
  readonly #started = start;
  #onBufferFull: ((event: Event) => void) | null = null;
  constructor(key: symbol) {
    if (key !== internal) throw illegalConstructor();
    super();
    this.#timeOrigin = origin;
  }
  get timeOrigin(): number {
    return this.#timeOrigin;
  }
  get nodeTiming(): PerformanceNodeTiming {
    return nodeTiming;
  }
  get onresourcetimingbufferfull(): ((event: Event) => void) | null {
    return this.#onBufferFull;
  }
  set onresourcetimingbufferfull(handler: ((event: Event) => void) | null) {
    if (this.#onBufferFull !== null) {
      this.removeEventListener("resourcetimingbufferfull", this.#onBufferFull);
      this.#onBufferFull = null;
    }
    if (typeof handler === "function") {
      this.#onBufferFull = handler;
      this.addEventListener("resourcetimingbufferfull", handler);
    }
  }
  get [Symbol.toStringTag](): string {
    return "Performance";
  }
  now(): number {
    const elapsed = readTime(clock) - this.#started;
    return elapsed < 0 ? 0 : elapsed;
  }
  mark(name: string, options?: MarkOptions): PerformanceMark {
    if (arguments.length === 0) throw missing("name");
    return publish(new PerformanceMark(name, options), true);
  }
  measure(
    name: string,
    options?: MeasureOptions | string,
    endMark?: string,
  ): PerformanceMeasure {
    if (arguments.length === 0) throw missing("name");
    if (typeof name !== "string")
      throw invalidArgument("name", "a string", name);
    const settings =
      typeof options === "object" && options !== null ? options : undefined;
    const from = settings?.start;
    const to = settings?.end;
    const duration = settings?.duration;
    if ((from !== undefined || to !== undefined) && endMark !== undefined)
      throw codedError(
        new TypeError("endMark must not be specified"),
        "ERR_PERFORMANCE_MEASURE_INVALID_OPTIONS",
      );
    if (from !== undefined && to !== undefined && duration !== undefined)
      throw codedError(
        new TypeError(
          "Must not have options.start, options.end, and options.duration specified",
        ),
        "ERR_PERFORMANCE_MEASURE_INVALID_OPTIONS",
      );
    const end =
      endMark !== undefined
        ? markTime(endMark)
        : to !== undefined
          ? markTime(to)
          : from !== undefined && duration !== undefined
            ? markTime(from) + markTime(duration)
            : now();
    const begun =
      typeof options === "string"
        ? markTime(options)
        : from !== undefined
          ? markTime(from)
          : to !== undefined && duration !== undefined
            ? end - markTime(duration)
            : 0;
    return publish(
      new PerformanceMeasure(
        internal,
        name,
        begun,
        end - begun,
        copyDetail(settings?.detail),
      ),
      true,
    );
  }
  markResourceTiming(
    timingInfo: ResourceTimingInfo,
    requestedUrl: string,
    initiatorType: string,
    _global?: unknown,
    cacheMode: string = "",
    bodyInfo?: ResourceBodyInfo,
    responseStatus: number = 0,
    deliveryType: string = "",
  ): PerformanceResourceTiming {
    if (cacheMode !== "" && cacheMode !== "local") {
      const err = new Error("cache must be an empty string or 'local'");
      Object.assign(err, { code: "ERR_INTERNAL_ASSERTION" });
      throw err;
    }
    const resource = new PerformanceResourceTiming(
      internal,
      requestedUrl,
      initiatorType,
      timingInfo ?? {},
      cacheMode,
      bodyInfo,
      responseStatus,
      deliveryType,
    );
    publish(resource, false);
    bufferResourceTiming(resource);
    return resource;
  }
  setResourceTimingBufferSize(maxSize: number): void {
    if (arguments.length === 0) throw missing("maxSize");
    const num = Number(maxSize);
    resourceTimingBufferSizeLimit = Number.isFinite(num) ? num >>> 0 : 0;
  }
  clearMarks(name?: string): void {
    if (name === undefined) markTimes.clear();
    else {
      name = markName(name);
      markTimes.delete(name);
    }
    clear("mark", name);
  }
  clearMeasures(name?: string): void {
    clear("measure", name === undefined ? undefined : toName(name));
  }
  clearResourceTimings(name?: string): void {
    clear("resource", name === undefined ? undefined : toName(name));
  }
  getEntries(): PerformanceEntry[] {
    return timelineMatching();
  }
  getEntriesByName(name: string, type?: string): PerformanceEntry[] {
    if (arguments.length === 0) throw missing("name");
    return timelineMatching(
      toName(name),
      type === undefined ? undefined : toName(type),
    );
  }
  getEntriesByType(type: string): PerformanceEntry[] {
    if (arguments.length === 0) throw missing("type");
    return timelineMatching(undefined, toName(type));
  }
  timerify = timerify;
  eventLoopUtilization = eventLoopUtilization;
  toJSON() {
    return {
      nodeTiming: this.nodeTiming.toJSON(),
      timeOrigin: this.timeOrigin,
      eventLoopUtilization: eventLoopUtilization(),
    };
  }
}

export const performance = new Performance(internal);
export const constants = Object.freeze({
  NODE_PERFORMANCE_GC_MAJOR: 4,
  NODE_PERFORMANCE_GC_MINOR: 1,
  NODE_PERFORMANCE_GC_MINOR_MARK_SWEEP: 2,
  NODE_PERFORMANCE_GC_INCREMENTAL: 8,
  NODE_PERFORMANCE_GC_WEAKCB: 16,
  NODE_PERFORMANCE_GC_FLAGS_NO: 0,
  NODE_PERFORMANCE_GC_FLAGS_CONSTRUCT_RETAINED: 2,
  NODE_PERFORMANCE_GC_FLAGS_FORCED: 4,
  NODE_PERFORMANCE_GC_FLAGS_SYNCHRONOUS_PHANTOM_PROCESSING: 8,
  NODE_PERFORMANCE_GC_FLAGS_ALL_AVAILABLE_GARBAGE: 16,
  NODE_PERFORMANCE_GC_FLAGS_ALL_EXTERNAL_MEMORY: 32,
  NODE_PERFORMANCE_GC_FLAGS_SCHEDULE_IDLE: 64,
});

if (typeof globalThis === "object" && globalThis !== null) {
  if (
    !Object.prototype.hasOwnProperty.call(
      globalThis,
      "PerformanceObserverEntryList",
    )
  ) {
    Object.defineProperty(globalThis, "PerformanceObserverEntryList", {
      value: PerformanceObserverEntryList,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }
  if (
    !Object.prototype.hasOwnProperty.call(
      globalThis,
      "PerformanceResourceTiming",
    )
  ) {
    Object.defineProperty(globalThis, "PerformanceResourceTiming", {
      value: PerformanceResourceTiming,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }
  Object.defineProperty(globalThis, cloneHistogramSymbol, {
    value: reconstructHistogram,
    writable: false,
    enumerable: false,
    configurable: true,
  });
}

export default {
  performance,
  Performance,
  PerformanceEntry,
  PerformanceMark,
  PerformanceMeasure,
  PerformanceObserver,
  PerformanceObserverEntryList,
  PerformanceResourceTiming,
  constants,
  timerify,
  eventLoopUtilization,
  createHistogram,
  createSlidingWindowHistogram,
  importHistogram,
  monitorEventLoopDelay,
};
