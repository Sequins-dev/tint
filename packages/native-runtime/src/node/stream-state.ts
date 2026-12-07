import { invalidArgument, outOfRange } from "./coded-errors.ts";

let defaultHighWaterMarkBytes = 65536;
let defaultHighWaterMarkObjectMode = 16;

export function getDefaultHighWaterMark(objectMode: boolean): number {
  return objectMode
    ? defaultHighWaterMarkObjectMode
    : defaultHighWaterMarkBytes;
}

export function setDefaultHighWaterMark(
  objectMode: boolean,
  value: number,
): void {
  if (typeof value !== "number")
    throw invalidArgument("value", "of type number", value);
  if (!Number.isSafeInteger(value) || value < 0)
    throw outOfRange("value", "a non-negative integer", value);
  if (objectMode) defaultHighWaterMarkObjectMode = value;
  else defaultHighWaterMarkBytes = value;
}

export function waterMark(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 0)
    throw outOfRange("highWaterMark", "a non-negative integer", value);
  return value;
}

/** A state change wakes all current observers on the ordinary Promise queue.
 * Callers recheck their own predicate after waking. */
export class StreamChange {
  #waiters: (() => void)[] = [];
  wait(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.#waiters.push(resolve);
    });
  }
  notify(): void {
    const waiters = this.#waiters;
    if (waiters.length === 0) return;
    this.#waiters = [];
    for (const wake of waiters) if (wake !== undefined) wake();
  }
}
