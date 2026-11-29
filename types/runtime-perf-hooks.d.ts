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
  export interface TimerifyOptions {
    histogram?: { record(nanoseconds: number): void };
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
  export class Performance extends EventTarget {
    private constructor();
    readonly timeOrigin: number;
    now(): number;
    mark(name: string, options?: PerformanceMarkOptions): PerformanceMark;
    measure(
      name: string,
      startOrOptions?: string | PerformanceMeasureOptions,
      endMark?: string,
    ): PerformanceMeasure;
    clearMarks(name?: string): void;
    clearMeasures(name?: string): void;
    clearResourceTimings(name?: string): void;
    getEntries(): PerformanceEntry[];
    getEntriesByName(name: string, type?: string): PerformanceEntry[];
    getEntriesByType(type: string): PerformanceEntry[];
    timerify: typeof timerify;
    eventLoopUtilization: typeof eventLoopUtilization;
    toJSON(): {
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
    constants: typeof constants;
    timerify: typeof timerify;
    eventLoopUtilization: typeof eventLoopUtilization;
  };
  export default perfHooks;
}

type Performance = import("node:perf_hooks").Performance;
type PerformanceEntry = import("node:perf_hooks").PerformanceEntry;
type PerformanceMark = import("node:perf_hooks").PerformanceMark;
type PerformanceMeasure = import("node:perf_hooks").PerformanceMeasure;
type PerformanceObserver = import("node:perf_hooks").PerformanceObserver;
declare var performance: Performance;
declare var Performance: typeof import("node:perf_hooks").Performance;
declare var PerformanceEntry: typeof import("node:perf_hooks").PerformanceEntry;
declare var PerformanceMark: typeof import("node:perf_hooks").PerformanceMark;
declare var PerformanceMeasure: typeof import("node:perf_hooks").PerformanceMeasure;
declare var PerformanceObserver: typeof import("node:perf_hooks").PerformanceObserver;
