import { codedError, invalidArgument } from "./coded-errors.ts";
import { schedulingFunction } from "./scheduling.ts";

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
interface ObserverOptions {
  entryTypes?: readonly string[];
  type?: string;
  buffered?: boolean;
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
const start = readTime(clock);
const origin = Date.now();
const idleAtStart = readTime(idleClock);
const internal = Symbol();
const timeline: PerformanceEntry[] = [];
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

function now(): number {
  return readTime(clock) - start;
}
function illegalConstructor() {
  return codedError(
    new TypeError("Illegal constructor"),
    "ERR_ILLEGAL_CONSTRUCTOR",
  );
}
function missing(name: string) {
  return codedError(
    new TypeError("The " + name + " argument is required"),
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
      new TypeError("Invalid performance mark name: " + name),
      "ERR_INVALID_ARG_VALUE",
    );
  return name;
}
function timestamp(value: number): number {
  if (value < 0)
    throw codedError(
      new TypeError("Invalid performance timestamp: " + String(value)),
      "ERR_PERFORMANCE_INVALID_TIMESTAMP",
    );
  return value;
}
function markTime(value: string | number): number {
  if (typeof value === "number") return timestamp(value);
  const name = toName(value);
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
  return entries
    .filter(
      (entry) =>
        (name === undefined || name === entry.name) &&
        (type === undefined || type === entry.entryType),
    )
    .sort((a, b) => a.startTime - b.startTime);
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
  "function",
  "mark",
  "measure",
  "resource",
]);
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
      throw missing("options.entryTypes or options.type");
    if (entryTypes !== undefined && type !== undefined)
      throw codedError(
        new TypeError("Specify entryTypes or type"),
        "ERR_INVALID_ARG_VALUE",
      );
    const mode = type === undefined ? "multiple" : "single";
    if (this.#mode !== undefined && this.#mode !== mode)
      throw new DOMException(
        "Cannot change observation mode",
        "InvalidModificationError",
      );
    this.#mode = mode;
    if (type === undefined) {
      if (!Array.isArray(entryTypes))
        throw invalidArgument("options.entryTypes", "an array", entryTypes);
      this.#types.clear();
      for (const entryType of entryTypes)
        if (supportedTypes.includes(entryType)) this.#types.add(entryType);
    } else {
      if (!supportedTypes.includes(type)) return;
      this.#types.add(type);
      if (buffered) {
        this.#records.push(...matching(timeline, undefined, type));
        queueDelivery(this);
      }
    }
    if (this.#types.size === 0) this.disconnect();
    else observers.add(this);
  }
  disconnect(): void {
    observers.delete(this);
    pending.delete(this);
    this.#types.clear();
    this.#mode = undefined;
    this.#records = [];
  }
  takeRecords(): PerformanceEntry[] {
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
  if (retain) timeline.push(entry);
  for (const observer of observers) observer[addEntry](entry);
  return entry;
}
function clear(type: string, name?: string): void {
  const count = timeline.length;
  let write = 0;
  for (let index = 0; index < count; index++) {
    const entry = timeline[index];
    if (entry === undefined) continue;
    if (entry.entryType === type && (name === undefined || entry.name === name))
      continue;
    if (write !== index) timeline[write] = entry;
    write++;
  }
  if (write < count) timeline.length = write;
}

export function eventLoopUtilization(
  first?: Utilization,
  second?: Utilization,
): Utilization {
  const idle = readTime(idleClock) - idleAtStart;
  const active = Math.max(0, now() - idle);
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
  options?: { histogram?: { record(nanoseconds: number): void } },
): (...args: Args) => Result {
  if (typeof fn !== "function") throw invalidArgument("fn", "a function", fn);
  if (
    options !== undefined &&
    (typeof options !== "object" || options === null)
  )
    throw invalidArgument("options", "an object", options);
  const histogram = options?.histogram;
  if (histogram !== undefined && typeof histogram?.record !== "function")
    throw invalidArgument("options.histogram", "a histogram", histogram);
  function timed(this: unknown, ...args: Args): Result {
    const started = now();
    function finish(): void {
      const entry = new FunctionTiming(fn.name, started, args);
      histogram?.record(Math.max(1, Math.trunc(entry.duration * 1e6)));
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
  constructor(key: symbol) {
    if (key !== internal) throw illegalConstructor();
    super();
    this.#timeOrigin = origin;
  }
  get timeOrigin(): number {
    return this.#timeOrigin;
  }
  get [Symbol.toStringTag](): string {
    return "Performance";
  }
  now(): number {
    return readTime(clock) - this.#started;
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
    if (
      (from !== undefined || to !== undefined) &&
      (endMark !== undefined ||
        (from !== undefined && to !== undefined && duration !== undefined))
    )
      throw codedError(
        new TypeError("Invalid performance measure options"),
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
    return matching(timeline);
  }
  getEntriesByName(name: string, type?: string): PerformanceEntry[] {
    if (arguments.length === 0) throw missing("name");
    return matching(
      timeline,
      toName(name),
      type === undefined ? undefined : toName(type),
    );
  }
  getEntriesByType(type: string): PerformanceEntry[] {
    if (arguments.length === 0) throw missing("type");
    return matching(timeline, undefined, toName(type));
  }
  timerify = timerify;
  eventLoopUtilization = eventLoopUtilization;
  toJSON() {
    return {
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

export default {
  performance,
  Performance,
  PerformanceEntry,
  PerformanceMark,
  PerformanceMeasure,
  PerformanceObserver,
  PerformanceObserverEntryList,
  constants,
  timerify,
  eventLoopUtilization,
};
