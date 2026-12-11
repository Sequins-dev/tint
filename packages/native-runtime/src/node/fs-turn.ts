import { Buffer } from "node:buffer";
import { abortError } from "./coded-errors.ts";
import {
  checked,
  fsInvalidArgType,
  fsInvalidPropType,
  type PathArgument,
} from "./fs-common.ts";
import {
  fsCall,
  fsCallAsync,
  fsCopyFileAsync,
  fsScan,
  fsScanAsync,
  fsScanNames,
  fsVector,
  fsVectorAsync,
} from "./fs-syscalls.ts";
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

/** Run a single POSIX syscall on the blocking pool when available, otherwise
 * fall back to a deferred event-loop turn. Always invokes `done` asynchronously. */
export function fsCallOffload(
  operation: string,
  a: unknown,
  b: unknown,
  c: unknown,
  done: (status: number) => void,
): void {
  if (fsCallAsync(operation, a, b, c, done)) return;
  fsTurn(() => done(fsCall(operation, a, b, c)));
}

export function fsVectorOffload(
  fd: number,
  values: unknown,
  position: number,
  writing: boolean,
  done: (status: number) => void,
): void {
  if (fsVectorAsync(fd, values, position, writing, done)) return;
  fsTurn(() => done(fsVector(fd, values, position, writing)));
}

export function fsScanOffload(
  path: Uint8Array,
  output: Uint8Array,
  namesOnly: boolean,
  done: (status: number) => void,
): void {
  if (fsScanAsync(path, output, namesOnly, done)) return;
  fsTurn(() =>
    done(namesOnly ? fsScanNames(path, output) : fsScan(path, output)),
  );
}

export function fsCopyFileOffload(
  src: Uint8Array,
  dest: Uint8Array,
  flags: number,
  done: (status: number) => void,
): boolean {
  return fsCopyFileAsync(src, dest, flags, done);
}

export function callAsync(
  operation: string,
  a: unknown,
  b?: unknown,
  c?: unknown,
): Promise<number> {
  return new Promise<number>((resolve) => {
    fsCallOffload(operation, a, b, c, resolve);
  });
}

export async function checkedAsync(
  operation: string,
  a: unknown,
  b: unknown,
  c: unknown,
  syscall: string,
  path?: PathArgument,
  dest?: PathArgument,
): Promise<number> {
  const status = await callAsync(operation, a, b, c);
  return checked(status, syscall, path, dest);
}

export function vectorAsync(
  fd: number,
  values: unknown,
  position: number,
  writing: boolean,
): Promise<number> {
  return new Promise<number>((resolve) => {
    fsVectorOffload(fd, values, position, writing, resolve);
  });
}

export function scanAsync(
  path: Uint8Array,
  output: Uint8Array,
  namesOnly: boolean,
): Promise<number> {
  return new Promise<number>((resolve) => {
    fsScanOffload(path, output, namesOnly, resolve);
  });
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
