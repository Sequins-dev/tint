declare module "node:perf_hooks" {
  export interface PerformanceMarkOptions {
    detail?: unknown;
    startTime?: number;
  }
  export interface PerformanceMeasureOptions {
    detail?: unknown;
    start?: string | number;
    end?: string | number;
    duration?: number;
  }
  export interface EventLoopUtilization {
    readonly idle: number;
    readonly active: number;
    readonly utilization: number;
  }
  export interface UvMetricsInfo {
    readonly loopCount: number;
    readonly events: number;
    readonly eventsWaiting: number;
  }
  export interface UvMetricsInfoBigInt {
    readonly loopCount: bigint;
    readonly events: bigint;
    readonly eventsWaiting: bigint;
  }
  export interface CreateHistogramOptions {
    lowest?: number;
    highest?: number;
    figures?: number;
  }
  export interface CreateSlidingWindowHistogramOptions {
    chunks: number;
    chunkDuration?: number;
    recordsPerChunk?: number;
    lowest?: number;
    highest?: number;
    figures?: number;
  }
  export interface EventLoopMonitorOptions {
    resolution?: number;
    samplePerIteration?: boolean;
    lowest?: number;
    highest?: number;
    figures?: number;
  }
  export interface Histogram {
    readonly count: number;
    readonly countBigInt: bigint;
    readonly min: number;
    readonly minBigInt: bigint;
    readonly max: number;
    readonly maxBigInt: bigint;
    readonly mean: number;
    readonly stddev: number;
    readonly exceeds: number;
    readonly exceedsBigInt: bigint;
    readonly percentiles: Map<number, number>;
    readonly percentilesBigInt: Map<number, bigint>;
    percentile(percentile: number): number;
    percentileBigInt(percentile: number): bigint;
    reset(): void;
    export(): Uint8Array;
    toJSON(): {
      count: number;
      min: number;
      max: number;
      mean: number;
      exceeds: number;
      stddev: number;
      percentiles: Record<string, number>;
    };
  }
  export interface RecordableHistogram extends Histogram {
    record(val: number | bigint): void;
    recordDelta(): void;
    add(other: RecordableHistogram): void;
  }
  export interface IntervalHistogram extends Histogram {
    enable(): boolean;
    disable(): boolean;
  }
  export interface SlidingWindowHistogram {
    record(val: number | bigint): void;
    reset(): void;
    snapshot(): Histogram;
  }
  export interface TimerifyOptions {
    histogram?: RecordableHistogram;
  }
  export interface ResourceConnectionTimingInfo {
    domainLookupStartTime?: number;
    domainLookupEndTime?: number;
    connectionStartTime?: number;
    connectionEndTime?: number;
    secureConnectionStartTime?: number;
    ALPNNegotiatedProtocol?: string;
  }
  export interface ResourceTimingInfo {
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
  export interface ResourceBodyInfo {
    encodedBodySize?: number;
    decodedBodySize?: number;
    contentType?: string;
    contentEncoding?: string;
  }
  export class PerformanceEntry {
    protected constructor();
    readonly name: string;
    readonly entryType: string;
    readonly startTime: number;
    readonly duration: number;
    toJSON(): {
      name: string;
      entryType: string;
      startTime: number;
      duration: number;
      detail?: unknown;
    };
  }
  export class PerformanceMark extends PerformanceEntry {
    constructor(name: string, options?: PerformanceMarkOptions | null);
    readonly entryType: "mark";
    readonly detail: unknown;
  }
  export class PerformanceMeasure extends PerformanceEntry {
    private constructor();
    readonly entryType: "measure";
    readonly detail: unknown;
  }
  export class PerformanceResourceTiming extends PerformanceEntry {
    private constructor();
    readonly entryType: "resource";
    readonly initiatorType: string;
    readonly nextHopProtocol: string | undefined;
    readonly workerStart: number | undefined;
    readonly redirectStart: number | undefined;
    readonly redirectEnd: number | undefined;
    readonly fetchStart: number | undefined;
    readonly domainLookupStart: number | undefined;
    readonly domainLookupEnd: number | undefined;
    readonly connectStart: number | undefined;
    readonly connectEnd: number | undefined;
    readonly secureConnectionStart: number | undefined;
    readonly requestStart: number | undefined;
    readonly finalResponseHeadersStart: number | undefined;
    readonly firstInterimResponseStart: number;
    readonly responseStart: number | undefined;
    readonly responseEnd: number | undefined;
    readonly transferSize: number;
    readonly encodedBodySize: number | undefined;
    readonly decodedBodySize: number | undefined;
    readonly deliveryType: string;
    readonly responseStatus: number;
    readonly renderBlockingStatus: string;
    readonly contentType: string;
    readonly contentEncoding: string;
  }
  export interface PerformanceNodeTiming extends PerformanceEntry {
    readonly name: "node";
    readonly entryType: "node";
    readonly startTime: 0;
    readonly duration: number;
    readonly nodeStart: number;
    readonly v8Start: number;
    readonly environment: number;
    readonly loopStart: number;
    readonly loopExit: number;
    readonly bootstrapComplete: number;
    readonly idleTime: number;
    readonly uvMetricsInfo: UvMetricsInfo;
    readonly uvMetricsInfoBigInt: UvMetricsInfoBigInt;
  }
  export class PerformanceObserverEntryList {
    private constructor();
    getEntries(): PerformanceEntry[];
    getEntriesByName(name: string, type?: string): PerformanceEntry[];
    getEntriesByType(type: string): PerformanceEntry[];
  }
  export type PerformanceObserverCallback = (
    entries: PerformanceObserverEntryList,
    observer: PerformanceObserver,
  ) => void;
  export type PerformanceObserverOptions =
    | { entryTypes: readonly string[]; type?: never; buffered?: boolean }
    | { type: string; entryTypes?: never; buffered?: boolean };
  export class PerformanceObserver {
    constructor(callback: PerformanceObserverCallback);
    static readonly supportedEntryTypes: readonly string[];
    observe(options: PerformanceObserverOptions): void;
    disconnect(): void;
    takeRecords(): PerformanceEntry[];
  }
  export function timerify<Fn extends (...args: never[]) => unknown>(
    fn: Fn,
    options?: TimerifyOptions,
  ): Fn;
  export function eventLoopUtilization(
    utilization1?: EventLoopUtilization,
    utilization2?: EventLoopUtilization,
  ): EventLoopUtilization;
  export function createHistogram(
    options?: CreateHistogramOptions,
  ): RecordableHistogram;
  export function createSlidingWindowHistogram(
    options: CreateSlidingWindowHistogramOptions,
  ): SlidingWindowHistogram;
  export function importHistogram(data: Uint8Array): RecordableHistogram;
  export function monitorEventLoopDelay(
    options?: EventLoopMonitorOptions,
  ): IntervalHistogram;
  export class Performance extends EventTarget {
    private constructor();
    readonly timeOrigin: number;
    readonly nodeTiming: PerformanceNodeTiming;
    onresourcetimingbufferfull: ((event: Event) => void) | null;
    now(): number;
    mark(name: string, options?: PerformanceMarkOptions): PerformanceMark;
    measure(
      name: string,
      startOrOptions?: string | PerformanceMeasureOptions,
      endMark?: string,
    ): PerformanceMeasure;
    markResourceTiming(
      timingInfo: ResourceTimingInfo,
      requestedUrl: string,
      initiatorType: string,
      global?: unknown,
      cacheMode?: string,
      bodyInfo?: ResourceBodyInfo,
      responseStatus?: number,
      deliveryType?: string,
    ): PerformanceResourceTiming;
    setResourceTimingBufferSize(maxSize: number): void;
    clearMarks(name?: string): void;
    clearMeasures(name?: string): void;
    clearResourceTimings(name?: string): void;
    getEntries(): PerformanceEntry[];
    getEntriesByName(name: string, type?: string): PerformanceEntry[];
    getEntriesByType(type: string): PerformanceEntry[];
    timerify: typeof timerify;
    eventLoopUtilization: typeof eventLoopUtilization;
    toJSON(): {
      nodeTiming: {
        name: string;
        entryType: string;
        startTime: number;
        duration: number;
        nodeStart: number;
        v8Start: number;
        bootstrapComplete: number;
        environment: number;
        loopStart: number;
        loopExit: number;
        idleTime: number;
      };
      timeOrigin: number;
      eventLoopUtilization: EventLoopUtilization;
    };
  }
  export const performance: Performance;
  export const constants: Readonly<{
    NODE_PERFORMANCE_GC_MAJOR: 4;
    NODE_PERFORMANCE_GC_MINOR: 1;
    NODE_PERFORMANCE_GC_MINOR_MARK_SWEEP: 2;
    NODE_PERFORMANCE_GC_INCREMENTAL: 8;
    NODE_PERFORMANCE_GC_WEAKCB: 16;
    NODE_PERFORMANCE_GC_FLAGS_NO: 0;
    NODE_PERFORMANCE_GC_FLAGS_CONSTRUCT_RETAINED: 2;
    NODE_PERFORMANCE_GC_FLAGS_FORCED: 4;
    NODE_PERFORMANCE_GC_FLAGS_SYNCHRONOUS_PHANTOM_PROCESSING: 8;
    NODE_PERFORMANCE_GC_FLAGS_ALL_AVAILABLE_GARBAGE: 16;
    NODE_PERFORMANCE_GC_FLAGS_ALL_EXTERNAL_MEMORY: 32;
    NODE_PERFORMANCE_GC_FLAGS_SCHEDULE_IDLE: 64;
  }>;
  const perfHooks: {
    performance: typeof performance;
    Performance: typeof Performance;
    PerformanceEntry: typeof PerformanceEntry;
    PerformanceMark: typeof PerformanceMark;
    PerformanceMeasure: typeof PerformanceMeasure;
    PerformanceObserver: typeof PerformanceObserver;
    PerformanceObserverEntryList: typeof PerformanceObserverEntryList;
    PerformanceResourceTiming: typeof PerformanceResourceTiming;
    constants: typeof constants;
    timerify: typeof timerify;
    eventLoopUtilization: typeof eventLoopUtilization;
    createHistogram: typeof createHistogram;
    createSlidingWindowHistogram: typeof createSlidingWindowHistogram;
    importHistogram: typeof importHistogram;
    monitorEventLoopDelay: typeof monitorEventLoopDelay;
  };
  export default perfHooks;
}

type Performance = import("node:perf_hooks").Performance;
type PerformanceEntry = import("node:perf_hooks").PerformanceEntry;
type PerformanceMark = import("node:perf_hooks").PerformanceMark;
type PerformanceMeasure = import("node:perf_hooks").PerformanceMeasure;
type PerformanceObserver = import("node:perf_hooks").PerformanceObserver;
type PerformanceObserverEntryList =
  import("node:perf_hooks").PerformanceObserverEntryList;
type PerformanceResourceTiming =
  import("node:perf_hooks").PerformanceResourceTiming;
declare var performance: Performance;
declare var Performance: typeof import("node:perf_hooks").Performance;
declare var PerformanceEntry: typeof import("node:perf_hooks").PerformanceEntry;
declare var PerformanceMark: typeof import("node:perf_hooks").PerformanceMark;
declare var PerformanceMeasure: typeof import("node:perf_hooks").PerformanceMeasure;
declare var PerformanceObserver: typeof import("node:perf_hooks").PerformanceObserver;
declare var PerformanceObserverEntryList: typeof import("node:perf_hooks").PerformanceObserverEntryList;
declare var PerformanceResourceTiming: typeof import("node:perf_hooks").PerformanceResourceTiming;
