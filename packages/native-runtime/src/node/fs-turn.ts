import { Buffer } from "node:buffer";
import { abortError } from "./coded-errors.ts";
import { fsInvalidArgType, fsInvalidPropType } from "./fs-common.ts";
import { schedulingFunction } from "./scheduling.ts";

export function fsTurn(ready: () => void): void {
  const schedule = schedulingFunction("setImmediate");
  if (typeof schedule !== "function")
    throw new Error("Filesystem scheduling requires an active event loop");
  schedule(ready);
}

export function fsNextTick(ready: () => void): void {
  const nextTick = schedulingFunction("nextTick");
  if (typeof nextTick === "function") nextTick(ready);
  else fsTurn(ready);
}

export function defaultRead(value: unknown): ArrayBufferView {
  if (ArrayBuffer.isView(value)) return value;
  if (value !== undefined && (value === null || typeof value !== "object"))
    throw fsInvalidArgType(
      "options",
      "of type object or an instance of Buffer, TypedArray, or DataView",
      value,
    );
  if (value !== undefined && "buffer" in value && value.buffer !== undefined) {
    if (!ArrayBuffer.isView(value.buffer))
      throw fsInvalidPropType(
        "options.buffer",
        "an instance of Buffer, TypedArray, or DataView",
        value.buffer,
      );
    return value.buffer;
  }
  return Buffer.allocUnsafe(16384);
}

export function validateFsSignal(options: unknown): AbortSignal | undefined {
  if (options === null || typeof options !== "object" || !("signal" in options))
    return undefined;
  const signal = options.signal;
  if (signal === undefined) return undefined;
  if (!(signal instanceof AbortSignal))
    throw fsInvalidPropType(
      "options.signal",
      "an instance of AbortSignal",
      signal,
    );
  return signal;
}

export function checkFsSignal(options: unknown): void {
  const signal = validateFsSignal(options);
  if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
}

export function fsPromise<T>(operation: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    fsTurn(() => {
      try {
        resolve(operation());
      } catch (error) {
        reject(error);
      }
    });
  });
}
