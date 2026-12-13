type PerfHasObserver = (entryType: string) => boolean;
type PerfNow = () => number;
type PerfEntryEmitter = (
  entryType: string,
  name: string,
  startTime: number,
  duration: number,
  detail: unknown,
) => void;

let perfObserverCheck: PerfHasObserver | undefined = undefined;
let perfClockNow: PerfNow | undefined = undefined;
let perfEntryEmit: PerfEntryEmitter | undefined = undefined;

export function setPerfHooksBridge(
  hasObserver: PerfHasObserver,
  emitEntry: PerfEntryEmitter,
  nowFn: PerfNow,
): void {
  perfObserverCheck = hasObserver;
  perfEntryEmit = emitEntry;
  perfClockNow = nowFn;
}

export function hasPerfObserver(entryType: string): boolean {
  return perfObserverCheck !== undefined && perfObserverCheck(entryType);
}

export function perfNow(): number {
  return perfClockNow !== undefined ? perfClockNow() : 0;
}

export function emitPerfEntry(
  entryType: string,
  name: string,
  startTime: number,
  duration: number,
  detail: unknown,
): void {
  if (perfEntryEmit !== undefined) {
    perfEntryEmit(entryType, name, startTime, duration, detail);
  }
}
