import { Buffer } from "node:buffer";
import { abortError, invalidArgument } from "./coded-errors.ts";
import { schedulingFunction } from "./scheduling.ts";

export function fsTurn(ready: () => void): void {
  const schedule = schedulingFunction("setImmediate");
  if (typeof schedule !== "function")
    throw new Error("Filesystem scheduling requires an active event loop");
  schedule(ready);
}

export function defaultRead(value: unknown): ArrayBufferView {
  if (ArrayBuffer.isView(value)) return value;
  if (value !== undefined && (value === null || typeof value !== "object"))
    throw invalidArgument("options", "an object or ArrayBuffer view", value);
  if (value !== undefined && "buffer" in value && value.buffer !== undefined) {
    if (!ArrayBuffer.isView(value.buffer))
      throw invalidArgument(
        "options.buffer",
        "an ArrayBuffer view",
        value.buffer,
      );
    return value.buffer;
  }
  return Buffer.alloc(16384);
}

export function checkFsSignal(options: unknown): void {
  if (options === null || typeof options !== "object" || !("signal" in options))
    return;
  const signal = options.signal;
  if (signal === undefined) return;
  if (!(signal instanceof AbortSignal))
    throw invalidArgument(
      "options.signal",
      "an instance of AbortSignal",
      signal,
    );
  if (signal.aborted) throw abortError(signal.reason);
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
