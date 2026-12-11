import { Buffer } from "node:buffer";
import {
  fd as validateFd,
  fsInvalidArgType,
  fsOutOfRange,
  mode as validateMode,
  normalizePathValue,
  openFlags,
  pathArgument,
  type PathArgument,
  type PathLike,
} from "./fs-common.ts";
import {
  performCloseAsync,
  performFsyncAsync,
  performOpenAsync,
  performReadAsync,
  performVectorAsync,
  performWriteAsync,
  validateEncoding,
} from "./fs-sync.ts";
import { fsNextTick } from "./fs-turn.ts";
import {
  finished,
  Readable,
  Writable,
  type Completion,
  type WritevChunk,
} from "./stream.ts";
import { StringDecoder } from "./string-decoder.ts";

export interface FileHandleLike {
  readonly fd: number;
  close(): Promise<void>;
  _attachStream?(): (autoClose: boolean) => Promise<void>;
}

export interface FileStreamOptions {
  readonly fd?: number | FileHandleLike;
  readonly flags?: string | number;
  readonly mode?: string | number;
  readonly start?: number;
  readonly end?: number;
  readonly encoding?: string | null;
  readonly highWaterMark?: number;
  readonly autoClose?: boolean;
  readonly emitClose?: boolean;
  readonly signal?: AbortSignal;
  readonly flush?: boolean;
}

interface FileStream {
  emit(event: string, ...values: unknown[]): boolean;
  destroy(error?: Error | null): unknown;
  readonly destroyed: boolean;
  fd: number | null;
}

function isFileHandleLike(value: unknown): value is FileHandleLike {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "fd") === "number" &&
    typeof Reflect.get(value, "close") === "function"
  );
}

function offset(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number")
    throw fsInvalidArgType(name, "of type number", value);
  if (!Number.isSafeInteger(value) || value < 0)
    throw fsOutOfRange(name, ">= 0 && <= 9007199254740991", value);
  return value;
}

function fileError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function normalizeStreamOptions(
  value: FileStreamOptions | string | undefined,
): FileStreamOptions {
  if (value === undefined || value === null) return {};
  if (typeof value === "string") return { encoding: value };
  if (typeof value !== "object" || Array.isArray(value))
    throw fsInvalidArgType("options", "of type string or object", value);
  return value;
}

class StreamFile {
  readonly config: FileStreamOptions;
  readonly #handle: FileHandleLike | undefined;
  #releaseHandle: ((autoClose: boolean) => Promise<void>) | undefined;
  #opening: boolean;
  #opened: (() => void)[] = [];
  #pendingOps = 0;
  #idle: (() => void)[] = [];
  #error: Error | undefined;
  constructor(
    stream: FileStream,
    pathArg: PathArgument | undefined,
    config: FileStreamOptions,
    flags: number,
    permissions: number,
  ) {
    this.config = config;
    if (config.fd !== undefined && config.fd !== null) {
      if (isFileHandleLike(config.fd)) {
        this.#handle = config.fd;
        if (typeof config.fd._attachStream === "function")
          this.#releaseHandle = config.fd._attachStream();
        stream.fd = config.fd.fd;
      } else {
        stream.fd = validateFd(config.fd);
      }
      this.#opening = false;
      return;
    }
    stream.fd = null;
    this.#opening = true;
    void (async () => {
      if (!stream.destroyed) {
        try {
          if (pathArg === undefined)
            throw fsInvalidArgType(
              "path",
              "of type string or an instance of Buffer or URL",
              pathArg,
            );
          const descriptor = await performOpenAsync(
            pathArg,
            flags,
            permissions,
          );
          if (stream.destroyed) {
            await performCloseAsync(descriptor).catch(() => {});
          } else {
            stream.fd = descriptor;
          }
        } catch (error) {
          this.#error = fileError(error);
        }
      }
      this.#opening = false;
      if (this.#error !== undefined) stream.destroy(this.#error);
      else if (stream.fd !== null) {
        stream.emit("open", stream.fd);
        stream.emit("ready");
      }
      for (const ready of this.#opened) ready();
      this.#opened = [];
    })();
  }
  whenReady(ready: () => void): void {
    if (this.#opening) this.#opened.push(ready);
    else ready();
  }
  beginOp(): () => void {
    this.#pendingOps++;
    let finishedOp = false;
    return () => {
      if (finishedOp) return;
      finishedOp = true;
      this.#pendingOps--;
      if (this.#pendingOps === 0 && this.#idle.length > 0) {
        const callbacks = this.#idle;
        this.#idle = [];
        for (const cb of callbacks) cb();
      }
    };
  }
  #whenIdle(ready: () => void): void {
    if (this.#pendingOps === 0) ready();
    else this.#idle.push(ready);
  }
  close(stream: FileStream, error: Error | null, done: Completion): void {
    this.whenReady(() => {
      this.#whenIdle(() => {
        const descriptor = stream.fd;
        const autoClose = this.config.autoClose !== false;
        const releaseHandle = this.#releaseHandle;
        this.#releaseHandle = undefined;
        if (this.#handle !== undefined) {
          stream.fd = null;
          if (releaseHandle !== undefined) {
            void releaseHandle(autoClose).then(
              () => done(error ?? this.#error),
              (failure) => done(error ?? fileError(failure)),
            );
            return;
          }
          if (autoClose) {
            void this.#handle.close().then(
              () => done(error ?? this.#error),
              (failure) => done(error ?? fileError(failure)),
            );
            return;
          }
          done(error ?? this.#error);
          return;
        }
        if (descriptor === null || !autoClose) {
          done(error ?? this.#error);
          return;
        }
        stream.fd = null;
        void performCloseAsync(descriptor).then(
          () => done(error),
          (failure) => done(error ?? fileError(failure)),
        );
      });
    });
  }
}

export class ReadStream extends Readable<Buffer | string> {
  fd: number | null = null;
  bytesRead = 0;
  readonly path: string | Uint8Array | undefined;
  readonly #file: StreamFile;
  #position: number | undefined;
  readonly #end: number;
  readonly #decoder: StringDecoder | undefined;
  constructor(path?: PathLike | null, settings?: FileStreamOptions | string) {
    const config = normalizeStreamOptions(settings);
    const hasFd = config.fd !== undefined && config.fd !== null;
    const validatedPath = hasFd ? undefined : pathArgument(path);
    const flags = openFlags(config.flags ?? "r");
    const permissions = validateMode(config.mode, 0o666, "options.mode");
    const selectedEncoding = validateEncoding(config.encoding);
    const start = offset(config.start, "start");
    const end =
      config.end === Infinity
        ? Infinity
        : (offset(config.end, "end") ?? Infinity);
    if (start !== undefined && start > end)
      throw fsOutOfRange("start", "<= end", start);
    super({ ...config, preserveStrings: selectedEncoding !== undefined });
    if (hasFd) {
      this.path = undefined;
    } else {
      const normalized = normalizePathValue(path);
      this.path =
        typeof normalized === "string" || normalized instanceof Uint8Array
          ? normalized
          : validatedPath?.text;
    }
    this.#end = end;
    this.#position = start;
    this.#decoder =
      selectedEncoding === undefined
        ? undefined
        : new StringDecoder(selectedEncoding);
    this.#file = new StreamFile(
      this,
      validatedPath,
      config,
      flags,
      permissions,
    );
  }
  get pending(): boolean {
    return this.fd === null;
  }
  override _read(size: number): void {
    this.#file.whenReady(() => {
      if (this.destroyed || this.fd === null) return;
      const descriptor = this.fd;
      const available = this.#end - (this.#position ?? this.bytesRead) + 1;
      const length = Math.min(Math.max(1, size), available);
      if (length <= 0) {
        if (this.#decoder !== undefined) {
          const tail = this.#decoder.end();
          if (tail !== "") this.push(tail);
        }
        this.push(null);
        return;
      }
      const chunk = Buffer.allocUnsafeSlow(length);
      const pos = this.#position ?? -1;
      const finishOp = this.#file.beginOp();
      void performReadAsync(descriptor, chunk, pos).then(
        (count) => {
          finishOp();
          if (this.destroyed || this.fd === null) return;
          if (count === 0) {
            if (this.#decoder !== undefined) {
              const tail = this.#decoder.end();
              if (tail !== "") this.push(tail);
            }
            this.push(null);
            return;
          }
          this.bytesRead += count;
          if (this.#position !== undefined) this.#position += count;
          let bytes: Buffer;
          if (count === length) {
            bytes = chunk;
          } else {
            // Copy short reads into a right-sized buffer so we don't retain large slabs.
            bytes = Buffer.allocUnsafe(count);
            bytes.set(chunk.subarray(0, count));
          }
          this.push(
            this.#decoder === undefined ? bytes : this.#decoder.write(bytes),
          );
        },
        (err: unknown) => {
          finishOp();
          if (!this.destroyed) this.destroy(fileError(err));
        },
      );
    });
  }
  override _destroy(error: Error | null, done: Completion): void {
    this.#file.close(this, error, done);
  }
  close(callback?: (error?: Error | null) => void): void {
    if (callback !== undefined) {
      if (typeof callback !== "function")
        throw fsInvalidArgType("callback", "of type function", callback);
      finished(this, callback);
    }
    this.destroy();
  }
}

export class WriteStream extends Writable {
  fd: number | null = null;
  bytesWritten = 0;
  readonly path: string | Uint8Array | undefined;
  readonly #file: StreamFile;
  #position: number | undefined;
  constructor(path?: PathLike | null, settings?: FileStreamOptions | string) {
    const config = normalizeStreamOptions(settings);
    const hasFd = config.fd !== undefined && config.fd !== null;
    const validatedPath = hasFd ? undefined : pathArgument(path);
    const flags = openFlags(config.flags ?? "w");
    const permissions = validateMode(config.mode, 0o666, "options.mode");
    const selectedEncoding = validateEncoding(config.encoding);
    const start = offset(config.start, "start");
    super({ ...config, defaultEncoding: selectedEncoding });
    if (hasFd) {
      this.path = undefined;
    } else {
      const normalized = normalizePathValue(path);
      this.path =
        typeof normalized === "string" || normalized instanceof Uint8Array
          ? normalized
          : validatedPath?.text;
    }
    this.#position = start;
    this.#file = new StreamFile(
      this,
      validatedPath,
      config,
      flags,
      permissions,
    );
  }
  get pending(): boolean {
    return this.fd === null;
  }
  override _write(
    chunk: unknown,
    encoding: string | undefined,
    done: Completion,
  ): void {
    this.#file.whenReady(() => {
      if (this.fd === null) {
        done(this.errored);
        return;
      }
      const descriptor = this.fd;
      let bytes: Uint8Array;
      try {
        const raw =
          typeof chunk === "string"
            ? Buffer.from(chunk, encoding ?? "utf8")
            : chunk;
        if (!(raw instanceof Uint8Array))
          throw fsInvalidArgType(
            "chunk",
            "of type string or an instance of Buffer or Uint8Array",
            chunk,
          );
        bytes = raw;
      } catch (error) {
        done(fileError(error));
        return;
      }
      const finishOp = this.#file.beginOp();
      void (async () => {
        try {
          let cursor = 0;
          while (cursor < bytes.length) {
            const slice = cursor === 0 ? bytes : bytes.subarray(cursor);
            const count = await performWriteAsync(
              descriptor,
              slice,
              this.#position ?? -1,
            );
            if (count === 0)
              throw new Error("Filesystem write made no progress");
            cursor += count;
            this.bytesWritten += count;
            if (this.#position !== undefined) this.#position += count;
          }
          finishOp();
          done();
        } catch (error) {
          finishOp();
          done(fileError(error));
        }
      })();
    });
  }
  _writev(chunks: WritevChunk[], done: Completion): void {
    this.#file.whenReady(() => {
      if (this.fd === null) {
        done(this.errored);
        return;
      }
      const descriptor = this.fd;
      const buffers: Uint8Array[] = [];
      let remaining = 0;
      try {
        for (let i = 0; i < chunks.length; i++) {
          const entry = chunks[i];
          if (entry === undefined) continue;
          const raw = entry.chunk;
          const bytes =
            typeof raw === "string" ? Buffer.from(raw, entry.encoding) : raw;
          if (!(bytes instanceof Uint8Array))
            throw fsInvalidArgType(
              "chunk",
              "of type string or an instance of Buffer or Uint8Array",
              raw,
            );
          if (bytes.length > 0) {
            buffers.push(bytes);
            remaining += bytes.length;
          }
        }
      } catch (error) {
        done(fileError(error));
        return;
      }
      const finishOp = this.#file.beginOp();
      void (async () => {
        try {
          let index = 0;
          while (remaining > 0) {
            const active = index === 0 ? buffers : buffers.slice(index);
            const count = await performVectorAsync(
              descriptor,
              active,
              this.#position ?? -1,
              true,
            );
            if (count === 0)
              throw new Error("Filesystem write made no progress");
            this.bytesWritten += count;
            if (this.#position !== undefined) this.#position += count;
            remaining -= count;
            let advance = count;
            while (advance > 0 && index < buffers.length) {
              const current = buffers[index];
              if (current === undefined) break;
              if (advance >= current.length) {
                advance -= current.length;
                index++;
              } else {
                buffers[index] = current.subarray(advance);
                advance = 0;
              }
            }
          }
          finishOp();
          done();
        } catch (error) {
          finishOp();
          done(fileError(error));
        }
      })();
    });
  }
  override _final(done: Completion): void {
    this.#file.whenReady(() => {
      if (this.fd !== null && this.#file.config.flush === true) {
        const descriptor = this.fd;
        const finishOp = this.#file.beginOp();
        void performFsyncAsync(descriptor).then(
          () => {
            finishOp();
            done();
          },
          (error: unknown) => {
            finishOp();
            done(fileError(error));
          },
        );
        return;
      }
      done();
    });
  }
  override _destroy(error: Error | null, done: Completion): void {
    this.#file.close(this, error, done);
  }
  close(callback?: (error?: Error | null) => void): void {
    if (callback !== undefined) {
      if (typeof callback !== "function")
        throw fsInvalidArgType("callback", "of type function", callback);
      if (this.closed) {
        fsNextTick(() => callback(null));
        return;
      }
      this.once("close", () => callback(null));
    }
    this.end();
  }
}

export function createReadStream(
  path?: PathLike | null,
  settings?: FileStreamOptions | string,
): ReadStream {
  return new ReadStream(path, settings);
}

export function createWriteStream(
  path?: PathLike | null,
  settings?: FileStreamOptions | string,
): WriteStream {
  return new WriteStream(path, settings);
}

export default { ReadStream, WriteStream, createReadStream, createWriteStream };
