import { Buffer } from "node:buffer";
import { EventEmitter, addAbortListener } from "./events.ts";
import { schedulingFunction } from "./scheduling.ts";
import { abortError, codedError, invalidArgument } from "./coded-errors.ts";
import { StreamChange, waterMark } from "./stream-state.ts";
import { StringDecoder } from "./string-decoder.ts";

export type Completion = (error?: Error | null) => void;
type Listener = (...args: unknown[]) => unknown;
type Chunk = unknown;
interface StreamOptions {
  readonly objectMode?: boolean | undefined;
  readonly highWaterMark?: number | undefined;
  readonly emitClose?: boolean | undefined;
  readonly autoDestroy?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly destroy?: (error: Error | null, done: Completion) => void;
}
function turn(callback: () => void): void {
  const nextTick = schedulingFunction("nextTick");
  if (typeof nextTick === "function") nextTick(callback);
  else void Promise.resolve().then(callback);
}
function failure(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
function premature(): Error {
  return codedError(new Error("Premature close"), "ERR_STREAM_PREMATURE_CLOSE");
}

export class Stream extends EventEmitter {
  destroyed = false;
  closed = false;
  errored: Error | null = null;
  readonly autoDestroy: boolean;
  readonly emitClose: boolean;
  readonly #closedChange = new StreamChange();
  readonly #destroyHook: StreamOptions["destroy"];
  constructor(options: StreamOptions = {}) {
    super();
    this.autoDestroy = options.autoDestroy !== false;
    this.emitClose = options.emitClose !== false;
    this.#destroyHook = options.destroy;
    if (options.signal !== undefined) addAbortSignal(options.signal, this);
  }
  _destroy(error: Error | null, done: Completion): void {
    if (this.#destroyHook !== undefined)
      this.#destroyHook.call(this, error, done);
    else done(error);
  }
  _emitClose(): void {
    this.emit("close");
  }
  async waitClosed(): Promise<void> {
    while (!this.closed) await this.#closedChange.wait();
  }
  _closeClean(): void {
    if (this.destroyed || this.closed) return;
    turn(() => {
      if (this.destroyed || this.closed) return;
      this.destroyed = true;
      this.closed = true;
      try {
        if (this.emitClose) this._emitClose();
      } finally {
        this.#closedChange.notify();
      }
    });
  }
  _closeNow(): void {
    if (this.closed) return;
    this.destroyed = true;
    this.closed = true;
    try {
      if (this.emitClose) this._emitClose();
    } finally {
      this.#closedChange.notify();
    }
  }
  destroy(error?: Error | null): Stream {
    if (this.destroyed) return this;
    this.destroyed = true;
    this.errored = error ?? null;
    let done = false;
    const complete = (result?: Error | null): void => {
      if (done) return;
      done = true;
      const emitError = result === undefined ? this.errored : result;
      if (result !== undefined && result !== null) this.errored = result;
      turn(() => {
        this.closed = true;
        try {
          if (emitError !== null) this.emit("error", emitError);
          if (this.emitClose) this._emitClose();
        } finally {
          this.#closedChange.notify();
        }
      });
    };
    try {
      this._destroy(this.errored, complete);
    } catch (err) {
      complete(failure(err));
    }
    return this;
  }
}
export function addAbortSignal<S extends Stream>(
  signal: AbortSignal,
  stream: S,
): S {
  if (!(signal instanceof AbortSignal))
    throw invalidArgument("signal", "an instance of AbortSignal", signal);
  if (signal.aborted)
    turn(() => {
      stream.destroy(abortError(signal.reason));
    });
  else {
    const subscription = addAbortListener(signal, () => {
      stream.destroy(abortError(signal.reason));
    });
    const cleanup = (): void => subscription[Symbol.dispose]?.();
    stream.once("close", cleanup);
    stream.once("end", () => {
      if (stream instanceof Readable) cleanup();
    });
    stream.once("finish", () => {
      if (stream instanceof Writable && !(stream instanceof Duplex)) cleanup();
    });
  }
  return stream;
}

const MAX_HWM = 0x40000000;
function computeNewHighWaterMark(n: number): number {
  if (n > MAX_HWM)
    throw codedError(
      new RangeError(
        `The value of "size" is out of range. It must be <= 1GiB. Received ${n}`,
      ),
      "ERR_OUT_OF_RANGE",
    );
  let value = n - 1;
  value |= value >>> 1;
  value |= value >>> 2;
  value |= value >>> 4;
  value |= value >>> 8;
  value |= value >>> 16;
  value++;
  return value;
}

interface Buffered {
  readonly value: Chunk;
  readonly size: number;
}
function normalize(
  chunk: Chunk,
  objectMode: boolean,
  encoding: string,
): Buffered {
  if (chunk === null)
    throw codedError(
      new TypeError("May not write null values to stream"),
      "ERR_STREAM_NULL_VALUES",
    );
  if (objectMode) return { value: chunk, size: 1 };
  if (typeof chunk === "string") {
    const bytes = Buffer.from(chunk, encoding);
    return { value: bytes, size: bytes.length };
  }
  if (Buffer.isBuffer(chunk)) return { value: chunk, size: chunk.length };
  if (chunk instanceof Uint8Array) {
    const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    return { value: bytes, size: bytes.length };
  }
  throw invalidArgument("chunk", "a string or Uint8Array", chunk);
}

export interface WritevChunk {
  readonly chunk: Chunk;
  readonly encoding: string;
}
export interface WritableOptions extends StreamOptions {
  readonly defaultEncoding?: string | undefined;
  readonly write?: (chunk: Chunk, encoding: string, done: Completion) => void;
  readonly writev?: (chunks: WritevChunk[], done: Completion) => void;
  readonly final?: (done: Completion) => void;
}
interface WriteEntry extends Buffered {
  readonly encoding: string;
  readonly callback: Completion | undefined;
}

export class Writable extends Stream {
  readonly writableHighWaterMark: number;
  readonly writableObjectMode: boolean;
  writableLength = 0;
  writableNeedDrain = false;
  writableCorked = 0;
  endOnPipe = true;
  writableEnded = false;
  writableFinished = false;
  readonly #writeHook: WritableOptions["write"];
  readonly #writevHook: WritableOptions["writev"];
  readonly #finalHook: WritableOptions["final"];
  #defaultEncoding: string;
  readonly #pending: WriteEntry[] = [];
  #active: WriteEntry[] | undefined = undefined;
  #finalizing = false;
  readonly #ending: Completion[] = [];
  constructor(options: WritableOptions = {}) {
    super(options);
    this.writableObjectMode = options.objectMode === true;
    this.writableHighWaterMark = waterMark(
      options.highWaterMark,
      this.writableObjectMode ? 16 : 65536,
    );
    this.#writeHook = options.write;
    this.#writevHook = options.writev;
    this.#finalHook = options.final;
    this.#defaultEncoding = options.defaultEncoding ?? "utf8";
  }
  #resolveWritev(): WritableOptions["writev"] {
    if (this.#writevHook !== undefined) return this.#writevHook;
    const candidate: unknown = Reflect.get(this, "_writev");
    if (typeof candidate === "function") {
      return (chunks, done): void => {
        Reflect.apply(candidate, this, [chunks, done]);
      };
    }
    return undefined;
  }
  setDefaultEncoding(encoding: string): Writable {
    if (!Buffer.isEncoding(encoding))
      throw codedError(
        new TypeError("Unknown encoding: " + encoding),
        "ERR_UNKNOWN_ENCODING",
      );
    this.#defaultEncoding = encoding;
    return this;
  }
  cork(): void {
    this.writableCorked++;
  }
  uncork(): void {
    if (this.writableCorked > 0) {
      this.writableCorked--;
      if (this.writableCorked === 0) this.#pump();
    }
  }
  get writable(): boolean {
    return !this.destroyed && !this.writableEnded && this.errored === null;
  }
  _write(chunk: Chunk, encoding: string, done: Completion): void {
    if (this.#writeHook !== undefined) {
      this.#writeHook.call(this, chunk, encoding, done);
      return;
    }
    const writev = this.#resolveWritev();
    if (writev !== undefined) {
      writev.call(this, [{ chunk, encoding }], done);
      return;
    }
    done(
      codedError(
        new Error("_write() is not implemented"),
        "ERR_METHOD_NOT_IMPLEMENTED",
      ),
    );
  }
  _final(done: Completion): void {
    if (this.#finalHook !== undefined) this.#finalHook.call(this, done);
    else done();
  }
  write(
    chunk: Chunk,
    encoding?: string | Completion,
    callback?: Completion,
  ): boolean {
    const cb = typeof encoding === "function" ? encoding : callback;
    if (this.writableEnded || this.destroyed) {
      const error = this.destroyed
        ? codedError(
            new Error("Cannot call write after a stream was destroyed"),
            "ERR_STREAM_DESTROYED",
          )
        : codedError(
            new Error("write after end"),
            "ERR_STREAM_WRITE_AFTER_END",
          );
      turn(() => {
        cb?.(error);
        if (!this.destroyed) this.destroy(error);
      });
      return false;
    }
    const selectedEncoding =
      typeof encoding === "string" ? encoding : this.#defaultEncoding;
    const value = normalize(chunk, this.writableObjectMode, selectedEncoding);
    this.writableLength += value.size;
    const room = this.writableLength < this.writableHighWaterMark;
    this.#pending.push({
      value: value.value,
      encoding: this.writableObjectMode ? selectedEncoding : "buffer",
      size: value.size,
      callback: cb,
    });
    this.#pump();
    const accepted = room || this.writableLength === 0;
    if (!accepted && !this.destroyed) this.writableNeedDrain = true;
    return accepted && !this.destroyed;
  }
  #pump(): void {
    if (
      this.destroyed ||
      this.#active !== undefined ||
      this.#finalizing ||
      this.writableCorked > 0
    )
      return;
    if (this.#pending.length === 0) {
      if (this.writableEnded && !this.writableFinished) this.#finish();
      return;
    }
    const writev = this.#pending.length > 1 ? this.#resolveWritev() : undefined;
    let batch: WriteEntry[];
    if (writev !== undefined) batch = this.#pending.splice(0);
    else {
      const current = this.#pending.shift();
      if (current === undefined) return;
      batch = [current];
    }
    let totalSize = 0;
    for (const entry of batch) if (entry !== undefined) totalSize += entry.size;
    this.#active = batch;
    let synchronous = true;
    let called = false;
    const done = (error?: Error | null): void => {
      if (called) return;
      called = true;
      if (this.#active !== batch) return;
      this.writableLength -= totalSize;
      const after = (): void => {
        if (this.#active !== batch) return;
        this.#active = undefined;
        if (error !== undefined && error !== null) {
          for (const entry of batch) entry?.callback?.(error);
          this.destroy(error);
          return;
        }
        if (
          this.writableNeedDrain &&
          this.writableLength === 0 &&
          !this.writableEnded
        ) {
          this.writableNeedDrain = false;
          this.emit("drain");
        }
        for (const entry of batch) entry?.callback?.();
        this.#pump();
      };
      if (synchronous) turn(after);
      else after();
    };
    try {
      if (writev !== undefined) {
        const chunks: WritevChunk[] = [];
        for (const entry of batch)
          if (entry !== undefined)
            chunks.push({ chunk: entry.value, encoding: entry.encoding });
        writev.call(this, chunks, done);
      } else {
        const single = batch[0];
        if (single !== undefined)
          this._write(single.value, single.encoding, done);
      }
    } catch (error) {
      done(failure(error));
    }
    synchronous = false;
  }
  end(
    chunk?: Chunk,
    encoding?: string | Completion,
    callback?: Completion,
  ): Writable {
    let cb = typeof encoding === "function" ? encoding : callback;
    if (typeof chunk === "function") {
      const fn = chunk;
      cb = (error): void => {
        fn(error);
      };
    } else if (chunk !== undefined && chunk !== null)
      this.write(chunk, typeof encoding === "string" ? encoding : undefined);
    if (cb !== undefined) {
      const done = cb;
      if (this.writableFinished) turn(() => done());
      else this.#ending.push(done);
    }
    this.writableEnded = true;
    this.writableCorked = 0;
    this.#pump();
    return this;
  }
  #finish(): void {
    this.#finalizing = true;
    let called = false;
    const done = (error?: Error | null): void => {
      if (called) return;
      called = true;
      if (error !== undefined && error !== null) {
        this.destroy(error);
        return;
      }
      if (!this.destroyed) {
        this.emit("prefinish");
        turn(() => {
          if (this.destroyed) return;
          this.writableFinished = true;
          for (const cb of this.#ending.splice(0)) if (cb !== undefined) cb();
          this.emit("finish");
          if (this.autoDestroy) this.destroy();
        });
      }
    };
    try {
      this._final(done);
    } catch (error) {
      done(failure(error));
    }
  }
  override destroy(error?: Error | null): Writable {
    if (!this.destroyed) {
      const active = this.#active;
      this.#active = undefined;
      const pending = this.#pending.splice(0);
      const ending = this.#ending.splice(0);
      this.writableLength = 0;
      this.writableNeedDrain = false;
      this.writableCorked = 0;
      const cause =
        error ??
        codedError(new Error("Stream was destroyed"), "ERR_STREAM_DESTROYED");
      if (active !== undefined || pending.length > 0 || ending.length > 0)
        turn(() => {
          if (active !== undefined)
            for (const entry of active) entry?.callback?.(cause);
          for (const entry of pending) entry?.callback?.(cause);
          for (const callback of ending) callback?.(cause);
        });
    }
    super.destroy(error);
    return this;
  }
}

export interface ReadableOptions extends StreamOptions {
  readonly preserveStrings?: boolean;
  readonly read?: (size: number) => void;
}
type WritableStream = Writable | Duplex;
interface Pipe {
  readonly destination: WritableStream;
  readonly remove: () => void;
}
export class Readable<T = unknown> extends Stream {
  readableHighWaterMark: number;
  readonly readableObjectMode: boolean;
  readableLength = 0;
  readableEnded = false;
  readableFlowing: boolean | null = null;
  readonly #readHook: ReadableOptions["read"];
  readonly #preserveStrings: boolean;
  readonly #buffer: (Buffered | undefined)[] = [];
  #bufferHead = 0;
  readonly #change = new StreamChange();
  #ended = false;
  #endEmitted = false;
  #reading = false;
  #sync = false;
  #needReadable = false;
  #emittedReadable = false;
  #readableListening = false;
  #resumeScheduled = false;
  #readingMore = false;
  readonly #pipes: Pipe[] = [];
  readonly #blocked = new Set<WritableStream>();
  #decoder: StringDecoder | undefined = undefined;
  constructor(options: ReadableOptions = {}) {
    super(options);
    this.readableObjectMode = options.objectMode === true;
    this.readableHighWaterMark = waterMark(
      options.highWaterMark,
      this.readableObjectMode ? 16 : 65536,
    );
    this.#readHook = options.read;
    this.#preserveStrings = options.preserveStrings === true;
  }
  get readable(): boolean {
    return !this.destroyed && !this.readableEnded;
  }
  #bufferCount(): number {
    return this.#buffer.length - this.#bufferHead;
  }
  #bufferFirst(): Buffered | undefined {
    return this.#bufferHead < this.#buffer.length
      ? this.#buffer[this.#bufferHead]
      : undefined;
  }
  #bufferShift(): Buffered | undefined {
    if (this.#bufferHead >= this.#buffer.length) return undefined;
    const item = this.#buffer[this.#bufferHead];
    this.#buffer[this.#bufferHead] = undefined;
    this.#bufferHead++;
    if (this.#bufferHead >= this.#buffer.length) {
      this.#buffer.length = 0;
      this.#bufferHead = 0;
    } else if (
      this.#bufferHead >= 64 &&
      this.#bufferHead * 2 >= this.#buffer.length
    ) {
      this.#buffer.splice(0, this.#bufferHead);
      this.#bufferHead = 0;
    }
    return item;
  }
  _read(size: number): void {
    if (this.#readHook !== undefined) this.#readHook.call(this, size);
    else
      this.destroy(
        codedError(
          new Error("_read() is not implemented"),
          "ERR_METHOD_NOT_IMPLEMENTED",
        ),
      );
  }
  #request(): void {
    if (this.#reading || this.#ended || this.destroyed) return;
    this.#reading = true;
    this.#sync = true;
    try {
      this._read(this.readableHighWaterMark);
    } catch (error) {
      this.destroy(failure(error));
    } finally {
      this.#sync = false;
    }
  }
  setEncoding(encoding: string): Readable<T> {
    const decoder = new StringDecoder(encoding);
    this.#decoder = decoder;
    const data: Buffered[] = [];
    let length = 0;
    for (let index = this.#bufferHead; index < this.#buffer.length; index++) {
      const item = this.#buffer[index];
      if (item === undefined) continue;
      const value = item.value;
      const text =
        value instanceof Uint8Array ? decoder.write(value) : String(value);
      if (text.length > 0) data.push({ value: text, size: text.length });
      length += text.length;
    }
    this.#buffer.length = 0;
    this.#bufferHead = 0;
    for (const entry of data) this.#buffer.push(entry);
    this.readableLength = length;
    return this;
  }
  #emitReadable(): void {
    this.#needReadable = false;
    if (!this.#emittedReadable) {
      this.#emittedReadable = true;
      turn(() => this.#emitReadable_());
    }
  }
  #emitReadable_(): void {
    this.#emittedReadable = false;
    if (this.destroyed) return;
    if (this.#readableListening) {
      this.#needReadable = false;
      this.emit("readable");
      if (this.destroyed) return;
    }
    this.#needReadable =
      !this.readableFlowing &&
      !this.#ended &&
      this.readableLength <= this.readableHighWaterMark;
    if (this.readableFlowing === true) this.#flow();
    else if (
      this.#readableListening &&
      this.readableLength === 0 &&
      this.#ended
    )
      this.#endReadable();
  }
  #maybeReadMore(): void {
    if (this.#readingMore || this.destroyed || this.#ended) return;
    this.#readingMore = true;
    turn(() => {
      this.#readingMore = false;
      while (
        !this.destroyed &&
        !this.#reading &&
        !this.#ended &&
        (this.readableFlowing !== false || this.#readableListening) &&
        (this.readableLength < this.readableHighWaterMark ||
          (this.readableFlowing === true && this.readableLength === 0))
      ) {
        const before = this.readableLength;
        this.read(0);
        if (before === this.readableLength) break;
      }
    });
  }
  #endReadable(): void {
    if (this.#endEmitted) return;
    this.#endEmitted = true;
    turn(() => {
      if (this.destroyed || this.readableEnded) return;
      if (this.readableLength > 0) {
        this.#endEmitted = false;
        return;
      }
      this.readableEnded = true;
      this.emit("end");
      this.#change.notify();
      if (
        this.autoDestroy &&
        (!(this instanceof Duplex) || this.writableFinished)
      )
        this.destroy();
    });
  }
  #onEofChunk(): void {
    if (this.#ended) return;
    const tail = this.#decoder?.end() ?? "";
    if (tail.length > 0) {
      this.#buffer.push({ value: tail, size: tail.length });
      this.readableLength += tail.length;
    }
    this.#ended = true;
    if (this.#sync) {
      if (this.#needReadable || this.#readableListening) this.#emitReadable();
    } else {
      this.#needReadable = false;
      if (this.readableFlowing === true) {
        if (this.readableLength === 0) this.#endReadable();
        else this.#scheduleFlow();
      } else if (this.#readableListening) {
        this.#emitReadable();
      }
    }
    this.#change.notify();
  }
  push(chunk: T | null | undefined, encoding: string = "utf8"): boolean {
    if (this.destroyed) return false;
    this.#reading = false;
    if (chunk === null) {
      this.#onEofChunk();
      return false;
    }
    if (chunk === undefined) {
      return !this.#ended && this.readableLength < this.readableHighWaterMark;
    }
    let item: Buffered;
    if (this.readableObjectMode) {
      if (this.#ended) {
        this.destroy(
          codedError(
            new Error("stream.push() after EOF"),
            "ERR_STREAM_PUSH_AFTER_EOF",
          ),
        );
        return false;
      }
      item = { value: chunk, size: 1 };
    } else {
      if (typeof chunk === "string") {
        if (chunk.length === 0) {
          if (!this.#ended) this.#maybeReadMore();
          return (
            !this.#ended && this.readableLength < this.readableHighWaterMark
          );
        }
        if (this.#ended) {
          this.destroy(
            codedError(
              new Error("stream.push() after EOF"),
              "ERR_STREAM_PUSH_AFTER_EOF",
            ),
          );
          return false;
        }
        if (this.#preserveStrings) {
          item = { value: chunk, size: chunk.length };
        } else {
          const bytes = Buffer.from(chunk, encoding);
          item = { value: bytes, size: bytes.length };
        }
      } else if (chunk instanceof Uint8Array) {
        if (chunk.length === 0) {
          if (!this.#ended) this.#maybeReadMore();
          return (
            !this.#ended && this.readableLength < this.readableHighWaterMark
          );
        }
        if (this.#ended) {
          this.destroy(
            codedError(
              new Error("stream.push() after EOF"),
              "ERR_STREAM_PUSH_AFTER_EOF",
            ),
          );
          return false;
        }
        const view: Uint8Array = chunk;
        const bytes = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(view.buffer, view.byteOffset, view.byteLength);
        item = { value: bytes, size: bytes.length };
      } else {
        this.destroy(invalidArgument("chunk", "a string or Uint8Array", chunk));
        return false;
      }
    }
    const decoder = this.#decoder;
    if (decoder !== undefined && item.value instanceof Uint8Array) {
      const text = decoder.write(item.value);
      if (text.length === 0) {
        this.#maybeReadMore();
        return !this.#ended && this.readableLength < this.readableHighWaterMark;
      }
      item = { value: text, size: text.length };
    }
    if (
      this.readableFlowing === true &&
      this.readableLength === 0 &&
      !this.#sync
    ) {
      this.emit("data", item.value);
      if (this.destroyed) return false;
      if (this.readableFlowing === true) this.read(0);
    } else {
      this.#buffer.push(item);
      this.readableLength += item.size;
      if (this.#needReadable) this.#emitReadable();
      else if (this.readableFlowing === true && !this.#sync)
        this.#scheduleFlow();
    }
    this.#change.notify();
    this.#maybeReadMore();
    return !this.#ended && this.readableLength < this.readableHighWaterMark;
  }
  #howMuchToRead(n: number): number {
    if (n <= 0 || (this.readableLength === 0 && this.#ended)) return 0;
    if (this.readableObjectMode) return 1;
    if (Number.isNaN(n)) {
      if (this.#decoder !== undefined || this.#preserveStrings)
        return this.readableLength;
      const first = this.#bufferFirst();
      return first !== undefined ? first.size : 0;
    }
    if (n <= this.readableLength) return n;
    return this.#ended ? this.readableLength : 0;
  }
  #fromList(n: number): unknown {
    const count = this.#bufferCount();
    if (count === 0) return null;
    if (this.readableObjectMode) {
      const item = this.#bufferShift();
      return item === undefined ? null : item.value;
    }
    const first = this.#bufferFirst();
    if (first === undefined) return null;
    if (typeof first.value === "string") {
      if (n === first.size) {
        this.#bufferShift();
        return first.value;
      }
      if (n < first.size) {
        const head = first.value.slice(0, n);
        const rest = first.value.slice(n);
        this.#buffer[this.#bufferHead] = { value: rest, size: rest.length };
        return head;
      }
      let result = "";
      let remaining = n;
      while (remaining > 0) {
        const entry = this.#bufferFirst();
        if (entry === undefined) break;
        const text =
          typeof entry.value === "string" ? entry.value : String(entry.value);
        if (text.length <= remaining) {
          this.#bufferShift();
          result += text;
          remaining -= text.length;
        } else {
          result += text.slice(0, remaining);
          const rest = text.slice(remaining);
          this.#buffer[this.#bufferHead] = { value: rest, size: rest.length };
          remaining = 0;
        }
      }
      return result;
    }
    if (first.value instanceof Uint8Array) {
      if (n === first.size) {
        this.#bufferShift();
        return first.value;
      }
      if (n < first.size) {
        const head = first.value.subarray(0, n);
        const rest = first.value.subarray(n);
        this.#buffer[this.#bufferHead] = { value: rest, size: rest.length };
        return head;
      }
      const out = Buffer.alloc(n);
      let offset = 0;
      while (offset < n) {
        const entry = this.#bufferFirst();
        if (entry === undefined || !(entry.value instanceof Uint8Array)) break;
        const bytes = entry.value;
        const needed = n - offset;
        if (bytes.length <= needed) {
          this.#bufferShift();
          out.set(bytes, offset);
          offset += bytes.length;
        } else {
          out.set(bytes.subarray(0, needed), offset);
          const rest = bytes.subarray(needed);
          this.#buffer[this.#bufferHead] = { value: rest, size: rest.length };
          offset = n;
        }
      }
      return offset === n ? out : out.subarray(0, offset);
    }
    const fallback = this.#bufferShift();
    return fallback === undefined ? null : fallback.value;
  }
  read(size?: number): unknown {
    if (this.destroyed) return null;
    let n: number;
    if (size === undefined || size === null) n = NaN;
    else if (typeof size === "number")
      n = Number.isFinite(size) ? Math.trunc(size) : NaN;
    else n = Number.parseInt(String(size), 10);
    if (n > this.readableHighWaterMark)
      this.readableHighWaterMark = computeNewHighWaterMark(n);
    const nOrig = n;
    if (n !== 0) this.#emittedReadable = false;
    if (
      n === 0 &&
      this.#needReadable &&
      (this.readableHighWaterMark !== 0
        ? this.readableLength >= this.readableHighWaterMark
        : this.readableLength > 0 || this.#ended)
    ) {
      if (this.readableLength === 0 && this.#ended) this.#endReadable();
      else this.#emitReadable();
      return null;
    }
    n = this.#howMuchToRead(n);
    if (n === 0 && this.#ended) {
      if (this.#bufferCount() === 0) this.#endReadable();
      return null;
    }
    let doRead = this.#needReadable;
    if (
      this.readableLength === 0 ||
      this.readableLength - n < this.readableHighWaterMark
    )
      doRead = true;
    if (this.#ended || this.#reading || this.destroyed) doRead = false;
    else if (doRead) {
      this.#request();
      if (this.readableLength > 0) n = this.#howMuchToRead(nOrig);
    }
    const ret = n > 0 ? this.#fromList(n) : null;
    if (ret === null) {
      this.#needReadable = this.readableLength <= this.readableHighWaterMark;
      n = 0;
    } else {
      this.readableLength -= n;
    }
    if (this.readableLength === 0) {
      if (!this.#ended) this.#needReadable = true;
      if (nOrig !== n && this.#ended) this.#endReadable();
    }
    if (ret !== null && !this.destroyed) this.emit("data", ret);
    return ret;
  }
  #flow(): void {
    while (
      this.readableFlowing === true &&
      !this.destroyed &&
      this.read() !== null
    ) {
      // Drains via read(), which emits "data".
    }
  }
  #scheduleFlow(): void {
    if (this.#resumeScheduled || this.destroyed) return;
    this.#resumeScheduled = true;
    turn(() => {
      this.#resumeScheduled = false;
      if (this.destroyed) return;
      if (this.readableFlowing === true) {
        if (!this.#reading) this.read(0);
        this.#flow();
      }
    });
  }
  #afterAddListener(name: string | symbol): void {
    if (name === "data") {
      if (this.readableFlowing !== false) this.resume();
    } else if (name === "readable") {
      this.#readableListening = true;
      this.readableFlowing = false;
      this.#emittedReadable = false;
      this.#needReadable = true;
      if (this.readableLength > 0 || this.#ended) this.#emitReadable();
      else if (!this.#reading)
        turn(() => {
          if (!this.destroyed) this.read(0);
        });
    }
  }
  #updateReadableListening(): void {
    if (this.destroyed) return;
    this.#readableListening = this.listenerCount("readable") > 0;
    if (this.listenerCount("data") > 0 && !this.#readableListening)
      this.resume();
    else if (!this.#readableListening && this.readableFlowing === false)
      this.readableFlowing = null;
  }
  override on(name: string | symbol, listener: Listener): Readable<T> {
    super.on(name, listener);
    this.#afterAddListener(name);
    return this;
  }
  override addListener(name: string | symbol, listener: Listener): Readable<T> {
    return this.on(name, listener);
  }
  _resetFlow(): void {
    this.readableFlowing = null;
    this.#reading = false;
  }
  override removeListener(
    name: string | symbol,
    listener: Listener,
  ): Readable<T> {
    super.removeListener(name, listener);
    if (name === "readable") turn(() => this.#updateReadableListening());
    return this;
  }
  override off(name: string | symbol, listener: Listener): Readable<T> {
    return this.removeListener(name, listener);
  }
  override removeAllListeners(name?: string | symbol): Readable<T> {
    super.removeAllListeners(name);
    if (name === undefined || name === "readable")
      turn(() => this.#updateReadableListening());
    return this;
  }
  pause(): Readable<T> {
    if (this.readableFlowing !== false) {
      this.readableFlowing = false;
      this.emit("pause");
    }
    return this;
  }
  resume(): Readable<T> {
    if (this.readableFlowing !== true) {
      this.readableFlowing = true;
      turn(() => {
        if (!this.destroyed && this.readableFlowing === true)
          this.emit("resume");
      });
    }
    this.#scheduleFlow();
    return this;
  }
  isPaused(): boolean {
    return this.readableFlowing === false;
  }
  pipe<W extends WritableStream>(
    destination: W,
    options?: { readonly end?: boolean },
  ): W {
    const data = (chunk: unknown): void => {
      if (
        !destination.write(chunk) &&
        this.#pipes.some((entry) => entry?.destination === destination)
      ) {
        this.#blocked.add(destination);
        this.pause();
      }
    };
    const drain = (): void => {
      this.#blocked.delete(destination);
      if (this.#blocked.size === 0 && this.#pipes.length > 0) this.resume();
    };
    const end = (): void => {
      if (
        options?.end !== false &&
        (!(destination instanceof Writable) || destination.endOnPipe !== false)
      )
        destination.end();
      else this.unpipe(destination);
    };
    const remove = (): void => {
      this.unpipe(destination);
    };
    const error = (cause: unknown): void => {
      remove();
      if (destination.listenerCount("error") === 0)
        destination.emit("error", cause);
    };
    this.#pipes.push({
      destination,
      remove: (): void => {
        this.off("data", data);
        this.off("end", end);
        this.off("close", remove);
        destination.off("drain", drain);
        destination.off("close", remove);
        destination.off("finish", remove);
        destination.off("error", error);
        this.#blocked.delete(destination);
      },
    });
    destination.prependListener("error", error);
    destination.on("drain", drain);
    destination.once("close", remove);
    destination.once("finish", remove);
    this.once("end", end);
    this.once("close", remove);
    this.on("data", data);
    destination.emit("pipe", this);
    if (this.readableEnded) turn(end);
    else this.resume();
    return destination;
  }
  unpipe(destination?: WritableStream): Readable<T> {
    if (this.#pipes.length === 0) return this;
    if (destination === undefined) {
      const pipes = this.#pipes.splice(0);
      for (const pipe of pipes) {
        if (pipe === undefined) continue;
        pipe.remove();
        pipe.destination.emit("unpipe", this);
      }
      this.pause();
      return this;
    }
    let removed = false;
    for (const pipe of this.#pipes.slice()) {
      if (pipe === undefined || destination !== pipe.destination) continue;
      const index = this.#pipes.indexOf(pipe);
      if (index >= 0) this.#pipes.splice(index, 1);
      pipe.remove();
      pipe.destination.emit("unpipe", this);
      removed = true;
    }
    if (removed) {
      if (this.#pipes.length === 0) this.pause();
      else if (this.#blocked.size === 0) this.resume();
    }
    return this;
  }
  override destroy(error?: Error | null): Readable<T> {
    super.destroy(error);
    this.#buffer.length = 0;
    this.#bufferHead = 0;
    this.readableLength = 0;
    this.#change.notify();
    return this;
  }
  async *[Symbol.asyncIterator](): AsyncIterableIterator<unknown> {
    let completed = false;
    const observe = (): void => this.#change.notify();
    this.on("error", observe);
    try {
      for (;;) {
        if (this.errored !== null) throw this.errored;
        if (this.readableEnded) {
          completed = true;
          return;
        }
        if (this.destroyed) throw premature();
        const chunk = this.read();
        if (chunk !== null) yield chunk;
        else if (!this.destroyed && !this.readableEnded)
          await this.#change.wait();
      }
    } finally {
      if (!completed && !this.destroyed) this.destroy();
      if (!this.destroyed || this.closed) this.off("error", observe);
      else
        this.once("close", () => {
          this.off("error", observe);
        });
    }
  }
  static from(source: unknown, options: ReadableOptions = {}): Readable {
    let iterator: AsyncIterator<unknown> | Iterator<unknown>;
    if (typeof source === "string" || Buffer.isBuffer(source)) {
      let yielded = false;
      iterator = {
        next(): IteratorResult<unknown> {
          if (yielded) return { value: undefined, done: true };
          yielded = true;
          return { value: source, done: false };
        },
      };
    } else if (
      source !== null &&
      source !== undefined &&
      (typeof source === "object" || typeof source === "function")
    ) {
      const asyncMethod: unknown = Reflect.get(source, Symbol.asyncIterator);
      if (typeof asyncMethod === "function") {
        iterator = Reflect.apply(asyncMethod, source, []);
      } else {
        const syncMethod: unknown = Reflect.get(source, Symbol.iterator);
        if (typeof syncMethod === "function") {
          iterator = Reflect.apply(syncMethod, source, []);
        } else {
          throw invalidArgument("iterable", "an iterable", source);
        }
      }
    } else {
      throw invalidArgument("iterable", "an iterable", source);
    }
    let ended = false;
    const stream = new Readable({
      objectMode: true,
      highWaterMark: 1,
      ...options,
      read(): void {
        void (async (): Promise<void> => {
          try {
            const next = await iterator.next();
            if (stream.destroyed) return;
            if (next.done) {
              ended = true;
              stream.push(null);
            } else {
              const value = await next.value;
              if (value === null)
                throw codedError(
                  new TypeError("May not write null values to stream"),
                  "ERR_STREAM_NULL_VALUES",
                );
              stream.push(value);
            }
          } catch (error) {
            stream.destroy(failure(error));
          }
        })();
      },
      destroy(error, destroyed): void {
        if (ended) {
          destroyed(error);
          return;
        }
        ended = true;
        void (async (): Promise<void> => {
          try {
            await iterator.return?.();
            destroyed(error);
          } catch (cause) {
            destroyed(failure(cause));
          }
        })();
      },
    });
    return stream;
  }
}

export type TransformCallback = (error?: Error | null, chunk?: unknown) => void;
export interface DuplexOptions extends StreamOptions {
  readonly readableHighWaterMark?: number | undefined;
  readonly writableHighWaterMark?: number | undefined;
  readonly readableObjectMode?: boolean;
  readonly writableObjectMode?: boolean;
  readonly defaultEncoding?: string;
  readonly allowHalfOpen?: boolean;
  readonly read?: (size: number) => void;
  readonly write?: (chunk: Chunk, encoding: string, done: Completion) => void;
  readonly writev?: (chunks: WritevChunk[], done: Completion) => void;
  readonly final?: (done: Completion) => void;
}

export class Duplex extends Readable {
  readonly #sink: Writable;
  readonly #writeHook: DuplexOptions["write"];
  readonly #writevHook: DuplexOptions["writev"];
  readonly #finalHook: DuplexOptions["final"];
  allowHalfOpen: boolean;
  endOnPipe = true;
  constructor(options: DuplexOptions = {}) {
    super({
      ...options,
      highWaterMark: options.readableHighWaterMark ?? options.highWaterMark,
      objectMode: options.readableObjectMode ?? options.objectMode,
    });
    this.allowHalfOpen = options.allowHalfOpen !== false;
    this.#writeHook = options.write;
    this.#writevHook = options.writev;
    this.#finalHook = options.final;
    const hasWritev =
      options.writev !== undefined ||
      typeof Reflect.get(this, "_writev") === "function";
    this.#sink = new Writable({
      highWaterMark: options.writableHighWaterMark ?? options.highWaterMark,
      objectMode: options.writableObjectMode ?? options.objectMode,
      defaultEncoding: options.defaultEncoding,
      autoDestroy: false,
      emitClose: false,
      write: (chunk, encoding, done): void =>
        this._write(chunk, encoding, done),
      ...(hasWritev
        ? {
            writev: (chunks: WritevChunk[], done: Completion): void => {
              const fn = this.#resolveWritev();
              if (fn !== undefined) fn.call(this, chunks, done);
              else
                done(
                  codedError(
                    new Error("_writev() is not implemented"),
                    "ERR_METHOD_NOT_IMPLEMENTED",
                  ),
                );
            },
          }
        : {}),
      final: (done): void => this._final(done),
    });
    this.#sink.on("drain", () => {
      this.emit("drain");
    });
    this.#sink.on("prefinish", () => {
      this.emit("prefinish");
    });
    this.#sink.on("finish", () => {
      this.emit("finish");
      if (this.autoDestroy && this.readableEnded) this.destroy();
    });
    this.#sink.on("error", (error) => {
      this.destroy(failure(error));
    });
    this.once("end", () => {
      if (this.allowHalfOpen) return;
      turn(() => {
        if (!this.allowHalfOpen && !this.writableEnded && !this.destroyed)
          this.end();
      });
    });
  }
  #resolveWritev(): DuplexOptions["writev"] {
    if (this.#writevHook !== undefined) return this.#writevHook;
    const candidate: unknown = Reflect.get(this, "_writev");
    if (typeof candidate === "function") {
      return (chunks, done): void => {
        Reflect.apply(candidate, this, [chunks, done]);
      };
    }
    return undefined;
  }
  _write(chunk: unknown, encoding: string, done: Completion): void {
    if (this.#writeHook !== undefined) {
      this.#writeHook.call(this, chunk, encoding, done);
      return;
    }
    const writev = this.#resolveWritev();
    if (writev !== undefined) {
      writev.call(this, [{ chunk, encoding }], done);
      return;
    }
    done(
      codedError(
        new Error("_write() is not implemented"),
        "ERR_METHOD_NOT_IMPLEMENTED",
      ),
    );
  }
  _final(done: Completion): void {
    if (this.#finalHook !== undefined) this.#finalHook.call(this, done);
    else done();
  }
  get writable(): boolean {
    return this.#sink.writable;
  }
  get writableEnded(): boolean {
    return this.#sink.writableEnded;
  }
  get writableFinished(): boolean {
    return this.#sink.writableFinished;
  }
  get writableNeedDrain(): boolean {
    return this.#sink.writableNeedDrain;
  }
  get writableLength(): number {
    return this.#sink.writableLength;
  }
  get writableHighWaterMark(): number {
    return this.#sink.writableHighWaterMark;
  }
  get writableObjectMode(): boolean {
    return this.#sink.writableObjectMode;
  }
  get writableCorked(): number {
    return this.#sink.writableCorked;
  }
  cork(): void {
    this.#sink.cork();
  }
  uncork(): void {
    this.#sink.uncork();
  }
  write(
    chunk: unknown,
    encoding?: string | Completion,
    callback?: Completion,
  ): boolean {
    return this.#sink.write(chunk, encoding, callback);
  }
  end(
    chunk?: unknown,
    encoding?: string | Completion,
    callback?: Completion,
  ): Duplex {
    this.#sink.end(chunk, encoding, callback);
    return this;
  }
  setDefaultEncoding(encoding: string): Duplex {
    this.#sink.setDefaultEncoding(encoding);
    return this;
  }
  override destroy(error?: Error | null): Duplex {
    super.destroy(error);
    this.#sink.destroy(error);
    return this;
  }
}

const ordinaryHasInstance: unknown = Reflect.get(
  Object.getPrototypeOf(() => {}),
  Symbol.hasInstance,
);
Object.defineProperty(Writable, Symbol.hasInstance, {
  value(this: unknown, object: unknown): boolean {
    if (
      typeof ordinaryHasInstance === "function" &&
      Boolean(Reflect.apply(ordinaryHasInstance, this, [object]))
    )
      return true;
    if (this !== Writable) return false;
    return object instanceof Duplex;
  },
});

export interface TransformOptions extends DuplexOptions {
  readonly transform?: (
    chunk: unknown,
    encoding: string,
    done: TransformCallback,
  ) => void;
  readonly flush?: (done: TransformCallback) => void;
}

export class Transform extends Duplex {
  readonly #transformHook: TransformOptions["transform"];
  readonly #flushHook: TransformOptions["flush"];
  #waiting: Completion | undefined = undefined;
  constructor(options: TransformOptions = {}) {
    super(options);
    this.#transformHook = options.transform;
    this.#flushHook = options.flush;
  }
  override _write(chunk: unknown, encoding: string, done: Completion): void {
    const before = this.readableLength;
    this._transform(chunk, encoding, (error, item) => {
      if (error !== undefined && error !== null) {
        done(error);
        return;
      }
      if (item !== undefined && item !== null) this.push(item);
      if (
        this.readableLength > before &&
        this.readableLength >= this.readableHighWaterMark &&
        !this.destroyed
      )
        this.#waiting = done;
      else done();
    });
  }
  override _final(done: Completion): void {
    this._flush((error, item) => {
      if (error !== undefined && error !== null) {
        done(error);
        return;
      }
      if (item !== undefined && item !== null) this.push(item);
      this.push(null);
      done();
    });
  }
  override _read(_size: number): void {
    const waiting = this.#waiting;
    this.#waiting = undefined;
    waiting?.();
  }
  _transform(chunk: unknown, encoding: string, done: TransformCallback): void {
    if (this.#transformHook !== undefined)
      this.#transformHook.call(this, chunk, encoding, done);
    else
      done(
        codedError(
          new Error("_transform() is not implemented"),
          "ERR_METHOD_NOT_IMPLEMENTED",
        ),
      );
  }
  _flush(done: TransformCallback): void {
    if (this.#flushHook !== undefined) this.#flushHook.call(this, done);
    else done();
  }
  override destroy(error?: Error | null): Transform {
    this.#waiting = undefined;
    super.destroy(error);
    return this;
  }
}
export interface FinishedOptions {
  readonly readable?: boolean;
  readonly writable?: boolean;
  readonly signal?: AbortSignal | undefined;
  readonly cleanup?: boolean;
}
export function finished(
  stream: Readable | Writable,
  optionsOrCallback: FinishedOptions | Completion,
  callback?: Completion,
): () => void {
  const options =
    typeof optionsOrCallback === "function" ? {} : optionsOrCallback;
  const done =
    typeof optionsOrCallback === "function" ? optionsOrCallback : callback;
  if (done === undefined)
    throw invalidArgument("callback", "of type function", done);
  const complete = done;
  let settled = false;
  let subscription: Record<symbol, () => void> | undefined;
  const cleanup = (): void => {
    stream.off("end", check);
    stream.off("finish", check);
    stream.off("close", check);
    stream.off("error", error);
    subscription?.[Symbol.dispose]?.();
  };
  function settle(cause?: Error | null): void {
    if (settled) return;
    settled = true;
    subscription?.[Symbol.dispose]?.();
    if (options.cleanup === true) cleanup();
    complete(cause);
  }
  function error(cause: unknown): void {
    settle(failure(cause));
  }
  function check(): void {
    if (stream.errored !== null) {
      settle(stream.errored);
      return;
    }
    const watchReadable =
      stream instanceof Readable && options.readable !== false;
    const watchWritable =
      stream instanceof Writable && options.writable !== false;
    const ended = !watchReadable || stream.readableEnded;
    const written = !watchWritable || stream.writableFinished;
    const waitingClose =
      stream.autoDestroy &&
      stream.emitClose &&
      (!(stream instanceof Duplex) || (watchReadable && watchWritable));
    if (ended && written && (!waitingClose || stream.closed)) settle();
    else if (stream.closed) settle(ended && written ? undefined : premature());
  }
  stream.on("end", check);
  stream.on("finish", check);
  stream.on("close", check);
  stream.on("error", error);
  if (options.signal !== undefined) {
    const signal = options.signal;
    if (signal.aborted) turn(() => settle(abortError(signal.reason)));
    else
      subscription = addAbortListener(signal, () =>
        settle(abortError(signal.reason)),
      );
  }
  turn(check);
  return cleanup;
}

export interface PipelineOptions {
  readonly signal?: AbortSignal | undefined;
  readonly end?: boolean;
}
export function pump(
  source: Readable,
  destination: WritableStream,
  options: PipelineOptions = {},
  middle: readonly Duplex[] = [],
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const stages = [source, ...middle, destination];
    const endDestination =
      options.end !== false &&
      (!(destination instanceof Writable) || destination.endOnPipe !== false);
    let settled = false;
    let remaining = stages.length;
    const signal = options.signal;
    let abort: Record<symbol, () => void> | undefined;
    const cleanup: (() => void)[] = [];
    function finishPipeline(error?: Error | null): void {
      if (settled) return;
      if (error === undefined || error === null) {
        remaining--;
        if (remaining > 0) return;
      }
      settled = true;
      abort?.[Symbol.dispose]?.();
      if (error !== undefined && error !== null) {
        for (const stage of stages) stage?.destroy(error);
        void Promise.all(stages.map((stage) => stage.waitClosed())).then(() => {
          for (const dispose of cleanup) dispose?.();
          reject(error);
        });
      } else {
        for (const dispose of cleanup) dispose?.();
        resolve();
      }
    }
    for (let index = 0; index < stages.length; index++) {
      const stage = stages[index];
      if (stage === undefined) continue;
      const isSource = index === 0;
      const isDestination = index === stages.length - 1;
      const monitored = endDestination || !isDestination;
      if (monitored)
        cleanup.push(
          finished(
            stage,
            {
              readable: !isDestination,
              writable: !isSource,
            },
            finishPipeline,
          ),
        );
      else {
        remaining--;
        const error = (cause: unknown): void => finishPipeline(failure(cause));
        stage.on("error", error);
        cleanup.push(() => {
          stage.off("error", error);
        });
      }
    }
    if (signal !== undefined) {
      if (signal.aborted) {
        finishPipeline(abortError(signal.reason));
        return;
      }
      abort = addAbortListener(signal, () =>
        finishPipeline(abortError(signal.reason)),
      );
    }
    let sink = destination;
    for (let index = middle.length - 1; index >= 0; index--) {
      const stage = middle[index];
      if (stage === undefined) continue;
      stage.pipe(sink, sink === destination ? options : undefined);
      sink = stage;
    }
    source.pipe(sink, sink === destination ? options : undefined);
  });
}

type PipelineSource = Readable | Iterable<unknown> | AsyncIterable<unknown>;
export function pipelineStages(
  source: PipelineSource,
  stages: unknown[],
  options?: PipelineOptions,
): { stream: WritableStream; completion: Promise<void> } {
  const destination = stages.pop();
  if (!(destination instanceof Writable))
    throw invalidArgument("destination", "a writable stream", destination);
  const middle: Duplex[] = [];
  for (const stage of stages) {
    if (!(stage instanceof Duplex))
      throw invalidArgument("stream", "a transform stream", stage);
    middle.push(stage);
  }
  const input = source instanceof Readable ? source : Readable.from(source);
  return {
    stream: destination,
    completion: pump(input, destination, options, middle),
  };
}
export function pipeline(
  source: PipelineSource,
  ...stages: unknown[]
): WritableStream {
  const callback = stages.pop();
  if (typeof callback !== "function")
    throw invalidArgument("callback", "of type function", callback);
  const result = pipelineStages(source, stages);
  void result.completion.then(
    () => callback(),
    (error: unknown) => callback(failure(error)),
  );
  return result.stream;
}

const streams = Object.assign(Stream, {
  Stream,
  Readable,
  Writable,
  Duplex,
  Transform,
  finished,
  pipeline,
  addAbortSignal,
});
export default streams;
