import { Buffer } from "node:buffer";
import { invalidArgument, outOfRange } from "./coded-errors.ts";
import sync from "./fs-sync.ts";
import { fsTurn } from "./fs-turn.ts";
import { Readable, Writable, type Completion } from "./stream.ts";
import { StringDecoder } from "./string-decoder.ts";

import type { PathLike } from "./fs-common.ts";
export interface FileStreamOptions {
  readonly fd?: number;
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
  pending: boolean;
  fd: number | null;
}

function offset(value: number | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw invalidArgument(name, "a number", value);
  if (!Number.isSafeInteger(value) || value < 0)
    throw outOfRange(name, "a nonnegative safe integer", value);
  return value;
}

function fileError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

class StreamFile {
  readonly config: FileStreamOptions;
  #opened: (() => void)[] = [];
  #error: Error | undefined;
  constructor(
    stream: FileStream,
    path: PathLike | undefined,
    config: FileStreamOptions,
    flags: string,
  ) {
    this.config = config;
    stream.fd = config.fd ?? null;
    stream.pending = stream.fd === null;
    if (!stream.pending) return;
    fsTurn(() => {
      if (!stream.destroyed) {
        try {
          if (path === undefined)
            throw invalidArgument("path", "a string, Buffer, or URL", path);
          stream.fd = sync.openSync(path, config.flags ?? flags, config.mode);
        } catch (error) {
          this.#error = fileError(error);
        }
      }
      stream.pending = false;
      if (this.#error !== undefined) stream.destroy(this.#error);
      else if (stream.fd !== null) {
        stream.emit("open", stream.fd);
        stream.emit("ready");
      }
      for (const ready of this.#opened) ready();
      this.#opened = [];
    });
  }
  whenReady(stream: FileStream, ready: () => void): void {
    if (stream.pending) this.#opened.push(ready);
    else ready();
  }
  close(stream: FileStream, error: Error | null, done: Completion): void {
    this.whenReady(stream, () => {
      const descriptor = stream.fd;
      if (descriptor === null || this.config.autoClose === false) {
        done(error ?? this.#error);
        return;
      }
      stream.fd = null;
      fsTurn(() => {
        try {
          sync.closeSync(descriptor);
        } catch (failure) {
          done(error ?? fileError(failure));
          return;
        }
        done(error);
      });
    });
  }
}

function options(
  value: FileStreamOptions | string | undefined,
): FileStreamOptions {
  return typeof value === "string" ? { encoding: value } : (value ?? {});
}

export class ReadStream extends Readable<Buffer | string> {
  fd: number | null = null;
  pending = true;
  bytesRead = 0;
  readonly path: PathLike | undefined;
  readonly #file: StreamFile;
  #position: number | undefined;
  readonly #end: number;
  readonly #decoder: StringDecoder | undefined;
  constructor(path?: PathLike, settings?: FileStreamOptions | string) {
    const config = options(settings);
    super({ ...config, preserveStrings: config.encoding != null });
    this.path = config.fd === undefined ? path : undefined;
    const start = offset(config.start, "start");
    this.#end =
      config.end === Infinity
        ? Infinity
        : (offset(config.end, "end") ?? Infinity);
    if (start !== undefined && start > this.#end)
      throw outOfRange("start", "<= end", start);
    this.#position = start;
    this.#decoder =
      config.encoding == null ? undefined : new StringDecoder(config.encoding);
    this.#file = new StreamFile(this, path, config, "r");
  }
  override _read(size: number): void {
    this.#file.whenReady(this, () =>
      fsTurn(() => {
        if (this.destroyed || this.fd === null) return;
        try {
          const available = this.#end - (this.#position ?? this.bytesRead) + 1;
          const length = Math.min(Math.max(1, size), available);
          const chunk = Buffer.alloc(Math.max(0, length));
          const count =
            length <= 0
              ? 0
              : sync.readSync(this.fd, chunk, 0, length, this.#position);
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
          const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, count);
          this.push(
            this.#decoder === undefined ? bytes : this.#decoder.write(bytes),
          );
        } catch (err) {
          this.destroy(fileError(err));
        }
      }),
    );
  }
  override _destroy(error: Error | null, done: Completion): void {
    this.#file.close(this, error, done);
  }
  close(callback?: () => void): void {
    if (callback !== undefined) this.once("close", callback);
    this.destroy();
  }
}

export class WriteStream extends Writable {
  fd: number | null = null;
  pending = true;
  bytesWritten = 0;
  readonly path: PathLike | undefined;
  readonly #file: StreamFile;
  #position: number | undefined;
  constructor(path?: PathLike, settings?: FileStreamOptions | string) {
    const config = options(settings);
    super({ ...config, defaultEncoding: config.encoding ?? undefined });
    this.path = config.fd === undefined ? path : undefined;
    this.#position = offset(config.start, "start");
    this.#file = new StreamFile(this, path, config, "w");
  }
  override _write(chunk: unknown, encoding: string, done: Completion): void {
    this.#file.whenReady(this, () =>
      fsTurn(() => {
        if (this.fd === null) {
          done(this.errored);
          return;
        }
        try {
          const bytes =
            typeof chunk === "string" ? Buffer.from(chunk, encoding) : chunk;
          if (!(bytes instanceof Uint8Array))
            throw invalidArgument("chunk", "a Uint8Array", chunk);
          let cursor = 0;
          while (cursor < bytes.length) {
            const count = sync.writeSync(
              this.fd,
              bytes,
              cursor,
              bytes.length - cursor,
              this.#position,
            );
            if (count === 0)
              throw new Error("Filesystem write made no progress");
            cursor += count;
            this.bytesWritten += count;
            if (this.#position !== undefined) this.#position += count;
          }
        } catch (error) {
          done(fileError(error));
          return;
        }
        done();
      }),
    );
  }
  override _final(done: Completion): void {
    this.#file.whenReady(this, () => {
      if (this.fd !== null && this.#file.config.flush === true) {
        try {
          sync.fsyncSync(this.fd);
        } catch (error) {
          done(fileError(error));
          return;
        }
      }
      done();
    });
  }
  override _destroy(error: Error | null, done: Completion): void {
    this.#file.close(this, error, done);
  }
  close(callback?: () => void): void {
    if (callback !== undefined) this.once("close", callback);
    this.end();
  }
}

export function createReadStream(
  path?: PathLike,
  settings?: FileStreamOptions | string,
): ReadStream {
  return new ReadStream(path, settings);
}

export function createWriteStream(
  path?: PathLike,
  settings?: FileStreamOptions | string,
): WriteStream {
  return new WriteStream(path, settings);
}

export default { ReadStream, WriteStream, createReadStream, createWriteStream };
