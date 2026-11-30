import { Buffer } from "node:buffer";
import {
  Transform,
  type Completion,
  type TransformCallback,
  type TransformOptions,
} from "./stream.ts";
import { schedulingFunction } from "./scheduling.ts";
import { codedError, invalidArgument } from "./coded-errors.ts";
import { codedError as codecError } from "./errors.ts";
import { int32, option } from "./zlib-options.ts";
import { constants } from "./zlib-constants.ts";
import {
  closeCodec,
  codecChunks,
  openClassic,
  openCodec,
  resetClassic,
  setCodecParameter,
  setZstdInput,
  crc32 as checksum,
} from "./compression-host.ts";

export { constants };
export type ZlibInput = string | ArrayBuffer | ArrayBufferView;
export interface ZlibOptions extends Omit<TransformOptions, "flush"> {
  readonly flush?: number;
  readonly finishFlush?: number;
  readonly chunkSize?: number;
  readonly maxOutputLength?: number;
  readonly info?: boolean;
  readonly level?: number;
  readonly windowBits?: number;
  readonly memLevel?: number;
  readonly strategy?: number;
  readonly dictionary?: ArrayBuffer | ArrayBufferView;
  readonly params?: Record<number, number | boolean>;
  readonly pledgedSrcSize?: number;
  readonly rejectGarbageAfterEnd?: boolean;
}

const maxLength = 9007199254740991;
function bytes(value: unknown): Buffer {
  if (typeof value === "string") return Buffer.from(value);
  if (ArrayBuffer.isView(value))
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  throw invalidArgument(
    "buffer",
    "a string or an instance of Buffer, TypedArray, DataView, or ArrayBuffer",
    value,
  );
}
function empty(): Buffer {
  return Buffer.alloc(0);
}
function turn(callback: () => void): void {
  const immediate = schedulingFunction("setImmediate");
  if (typeof immediate === "function") immediate(callback);
  else void Promise.resolve().then(callback);
}
function errorValue(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
export function crc32(
  data: string | ArrayBufferView,
  value: number = 0,
): number {
  if (typeof data !== "string" && !ArrayBuffer.isView(data))
    throw invalidArgument(
      "data",
      "a string, Buffer, TypedArray, or DataView",
      data,
    );
  if (typeof value !== "number")
    throw invalidArgument("value", "a number", value);
  if (!Number.isInteger(value) || value < 0 || value > 4294967295)
    throw codedError(
      new RangeError("crc32 value must be an unsigned 32-bit integer"),
      "ERR_OUT_OF_RANGE",
    );
  return checksum(bytes(data), value);
}

interface Operation {
  readonly action: number;
  readonly level: number;
  readonly strategy: number;
}
export class ZlibBase extends Transform {
  readonly #mode: number;
  readonly #options: ZlibOptions;
  readonly #chunkSize: number;
  readonly #limit: number;
  readonly #flush: number;
  readonly #finish: number;
  readonly #dictionary: Buffer | undefined;
  readonly #actions = new Map<unknown, Operation>();
  #storage: unknown = undefined;
  #state = 0;
  #open = false;
  #ended = false;
  #gzip: boolean | undefined = undefined;
  #level: number;
  #strategy: number;
  bytesWritten = 0;

  constructor(mode: number, options: ZlibOptions = {}) {
    if (options === null || typeof options !== "object")
      throw invalidArgument("options", "an object", options);
    super({
      highWaterMark: options.highWaterMark,
      readableHighWaterMark: options.readableHighWaterMark,
      writableHighWaterMark: options.writableHighWaterMark,
      emitClose: options.emitClose,
      autoDestroy: options.autoDestroy,
      signal: options.signal,
    });
    this.#mode = mode;
    this.#options = options;
    this.#chunkSize = int32(
      option(options.chunkSize, "options.chunkSize", 64, maxLength, 16384),
    );
    this.#limit = option(
      options.maxOutputLength,
      "options.maxOutputLength",
      1,
      maxLength,
      maxLength,
    );
    const maximum = mode <= 7 ? 5 : mode <= 9 ? 3 : 2;
    this.#flush = int32(option(options.flush, "options.flush", 0, maximum, 0));
    this.#finish = int32(
      option(
        options.finishFlush,
        "options.finishFlush",
        0,
        maximum,
        mode <= 7 ? 4 : mode <= 9 ? 2 : 2,
      ),
    );
    this.#level = int32(option(options.level, "options.level", -1, 9, -1));
    this.#strategy = int32(
      option(options.strategy, "options.strategy", 0, 4, 0),
    );
    this.#dictionary =
      options.dictionary === undefined ? undefined : bytes(options.dictionary);
    this.#initialize();
  }

  #initialize(): void {
    const mode = this.#mode;
    const options = this.#options;
    if (mode <= 7) {
      let window =
        (mode === 2 || mode === 4 || mode === 7) &&
        (options.windowBits === undefined || options.windowBits === 0)
          ? 0
          : int32(
              option(
                options.windowBits,
                "options.windowBits",
                mode === 3 ? 9 : 8,
                15,
                15,
              ),
            );
      const memory = int32(
        option(options.memLevel, "options.memLevel", 1, 9, 8),
      );
      if (mode === 3 || mode === 4) window += 16;
      else if (mode === 7) window += 32;
      else if (mode === 5 || mode === 6)
        window = mode === 5 && window === 8 ? -9 : -window;
      this.#storage = openClassic(
        mode,
        window,
        this.#level,
        memory,
        this.#strategy,
        this.#dictionary,
      );
      this.#open = true;
      return;
    }
    this.#state = openCodec(mode);
    this.#open = true;
    try {
      if (options.params !== undefined) {
        for (const key of Object.keys(options.params)) {
          const parameter = Number(key);
          const value = options.params[parameter];
          if (
            !Number.isInteger(parameter) ||
            parameter < 0 ||
            parameter > 2147483647 ||
            (typeof value !== "boolean" &&
              (typeof value !== "number" || !Number.isInteger(value)))
          )
            throw codedError(
              new RangeError("Invalid compression parameter: " + key),
              "ERR_OUT_OF_RANGE",
            );
          setCodecParameter(mode, this.#state, parameter, Number(value));
        }
      }
      if (mode >= 10) {
        const pledged = options.pledgedSrcSize;
        if (
          pledged !== undefined &&
          (!Number.isSafeInteger(pledged) || pledged < 0)
        )
          throw codedError(
            new RangeError("Invalid pledgedSrcSize"),
            "ERR_OUT_OF_RANGE",
          );
        setZstdInput(mode, this.#state, pledged ?? -1, this.#dictionary);
      }
    } catch (error) {
      this.#dispose();
      throw error;
    }
  }

  #dispose(): void {
    if (!this.#open) return;
    this.#open = false;
    closeCodec(this.#mode, this.#state, this.#storage);
    this.#storage = undefined;
    this.#state = 0;
  }
  #assertOpen(): void {
    if (!this.#open)
      throw codedError(
        new Error("Compression stream is closed"),
        "ERR_STREAM_DESTROYED",
      );
  }
  #process(
    input: Buffer,
    operation: number,
    complete: boolean,
    level: number,
    strategy: number,
  ): Buffer {
    this.#assertOpen();
    const mode = this.#mode;
    if (this.#gzip === undefined && input.length !== 0)
      this.#gzip = mode === 4 || (mode === 7 && input[0] === 31);
    if (this.#ended) {
      if (input.length > 0 && this.#gzip === true && input[0] !== 0) {
        resetClassic(mode, this.#storage);
        this.#ended = false;
      } else if (input.length > 0 && mode === 11) this.#ended = false;
      else {
        if (input.length > 0 && this.#options.rejectGarbageAfterEnd === true)
          throw codecError(
            "Trailing garbage after compressed stream",
            "Z_DATA_ERROR",
            -3,
          );
        return empty();
      }
    }
    const flags = new Uint8Array(8);
    const output = codecChunks(
      mode,
      this.#state,
      this.#storage,
      input,
      operation,
      this.#chunkSize,
      this.#limit,
      flags,
      this.#dictionary,
      level,
      strategy,
      this.#gzip === true,
    );
    const count = new DataView(flags.buffer);
    const consumed = count.getUint32(0, true);
    this.bytesWritten += consumed;
    this.#ended = count.getUint32(4, true) !== 0;
    if (
      this.#ended &&
      consumed < input.length &&
      this.#options.rejectGarbageAfterEnd === true
    )
      throw codecError(
        "Trailing garbage after compressed stream",
        "Z_DATA_ERROR",
        -3,
      );
    if (complete && !this.#ended && operation === (mode <= 7 ? 4 : 2))
      throw codecError("unexpected end of file", "Z_BUF_ERROR", -5);
    if (!Buffer.isBuffer(output))
      throw new Error("Invalid native compression result");
    return output;
  }
  _processSync(input: Buffer): Buffer {
    try {
      return this.#process(
        input,
        this.#finish,
        true,
        this.#level,
        this.#strategy,
      );
    } finally {
      this.#dispose();
    }
  }
  override _transform(
    chunk: unknown,
    _encoding: string,
    done: TransformCallback,
  ): void {
    const action = this.#actions.get(chunk);
    if (action !== undefined) this.#actions.delete(chunk);
    try {
      const input = bytes(chunk);
      const output = this.#process(
        input,
        action?.action ?? this.#flush,
        false,
        action?.level ?? this.#level,
        action?.strategy ?? this.#strategy,
      );
      done(undefined, output);
    } catch (error) {
      done(errorValue(error));
    }
  }
  override _flush(done: TransformCallback): void {
    try {
      done(
        undefined,
        this.#process(empty(), this.#finish, true, this.#level, this.#strategy),
      );
    } catch (error) {
      done(errorValue(error));
    }
  }
  override _destroy(error: Error | null, done: Completion): void {
    this.#actions.clear();
    this.#dispose();
    done(error);
  }
  #enqueue(action: Operation, callback?: Completion): void {
    const token = empty();
    this.#actions.set(token, action);
    this.write(token, callback);
  }
  flush(kind?: number | Completion, callback?: Completion): void {
    const cb = typeof kind === "function" ? kind : callback;
    if (this.writableEnded || this.destroyed) {
      if (cb !== undefined) turn(() => cb());
      return;
    }
    const selected = typeof kind === "number" ? kind : this.#mode <= 7 ? 3 : 1;
    const max = this.#mode <= 7 ? 5 : this.#mode <= 9 ? 3 : 2;
    if (!Number.isInteger(selected) || selected < 0 || selected > max)
      throw codedError(
        new RangeError("Invalid flush operation"),
        "ERR_OUT_OF_RANGE",
      );
    this.#enqueue(
      { action: selected, level: this.#level, strategy: this.#strategy },
      cb,
    );
  }
  params(level: number, strategy: number, callback?: Completion): void {
    if (this.#mode !== 1 && this.#mode !== 3 && this.#mode !== 5)
      throw codedError(
        new Error("This codec does not support params"),
        "ERR_INVALID_STATE",
      );
    const nextLevel = int32(option(level, "level", -1, 9, -1));
    const nextStrategy = int32(option(strategy, "strategy", 0, 4, 0));
    this.#enqueue(
      { action: -1, level: nextLevel, strategy: nextStrategy },
      callback,
    );
    this.#level = nextLevel;
    this.#strategy = nextStrategy;
  }
  reset(): void {
    this.#assertOpen();
    this.#dispose();
    this.#initialize();
    this.#ended = false;
    this.#gzip = undefined;
  }
  close(callback?: Completion): void {
    this.destroy();
    if (callback !== undefined) void this.waitClosed().then(() => callback());
  }
}

export interface ZlibResult {
  readonly buffer: Buffer;
  readonly engine: ZlibBase;
}
type Codec = new (options?: ZlibOptions) => ZlibBase;
type Callback = (error: Error | null, result?: Buffer | ZlibResult) => void;
function sync(
  Codec: Codec,
  input: ZlibInput,
  options?: ZlibOptions,
): Buffer | ZlibResult {
  const data = bytes(input);
  const engine = new Codec(options);
  const buffer = engine._processSync(data);
  return options?.info === true ? { buffer, engine } : buffer;
}
function asyncCodec(
  Codec: Codec,
  input: ZlibInput,
  settings: ZlibOptions | Callback,
  callback?: Callback,
): void {
  const options = typeof settings === "function" ? undefined : settings;
  const done = typeof settings === "function" ? settings : callback;
  if (typeof done !== "function")
    throw invalidArgument("callback", "a function", done);
  const data = bytes(input);
  const engine = new Codec(options);
  turn(() => {
    let buffer: Buffer;
    try {
      buffer = engine._processSync(data);
    } catch (error) {
      done(errorValue(error));
      return;
    }
    done(null, options?.info === true ? { buffer, engine } : buffer);
  });
}

export class Deflate extends ZlibBase {
  constructor(options?: ZlibOptions) {
    super(1, options);
  }
}
export function createDeflate(options?: ZlibOptions): Deflate {
  return new Deflate(options);
}
export function deflateSync(
  input: ZlibInput,
  options?: ZlibOptions,
): Buffer | ZlibResult {
  return sync(Deflate, input, options);
}
export function deflate(
  input: ZlibInput,
  settings: ZlibOptions | Callback,
  callback?: Callback,
): void {
  asyncCodec(Deflate, input, settings, callback);
}

export class Inflate extends ZlibBase {
  constructor(options?: ZlibOptions) {
    super(2, options);
  }
}
export function createInflate(options?: ZlibOptions): Inflate {
  return new Inflate(options);
}
export function inflateSync(
  input: ZlibInput,
  options?: ZlibOptions,
): Buffer | ZlibResult {
  return sync(Inflate, input, options);
}
export function inflate(
  input: ZlibInput,
  settings: ZlibOptions | Callback,
  callback?: Callback,
): void {
  asyncCodec(Inflate, input, settings, callback);
}

export class Gzip extends ZlibBase {
  constructor(options?: ZlibOptions) {
    super(3, options);
  }
}
export function createGzip(options?: ZlibOptions): Gzip {
  return new Gzip(options);
}
export function gzipSync(
  input: ZlibInput,
  options?: ZlibOptions,
): Buffer | ZlibResult {
  return sync(Gzip, input, options);
}
export function gzip(
  input: ZlibInput,
  settings: ZlibOptions | Callback,
  callback?: Callback,
): void {
  asyncCodec(Gzip, input, settings, callback);
}

export class Gunzip extends ZlibBase {
  constructor(options?: ZlibOptions) {
    super(4, options);
  }
}
export function createGunzip(options?: ZlibOptions): Gunzip {
  return new Gunzip(options);
}
export function gunzipSync(
  input: ZlibInput,
  options?: ZlibOptions,
): Buffer | ZlibResult {
  return sync(Gunzip, input, options);
}
export function gunzip(
  input: ZlibInput,
  settings: ZlibOptions | Callback,
  callback?: Callback,
): void {
  asyncCodec(Gunzip, input, settings, callback);
}

export class DeflateRaw extends ZlibBase {
  constructor(options?: ZlibOptions) {
    super(5, options);
  }
}
export function createDeflateRaw(options?: ZlibOptions): DeflateRaw {
  return new DeflateRaw(options);
}
export function deflateRawSync(
  input: ZlibInput,
  options?: ZlibOptions,
): Buffer | ZlibResult {
  return sync(DeflateRaw, input, options);
}
export function deflateRaw(
  input: ZlibInput,
  settings: ZlibOptions | Callback,
  callback?: Callback,
): void {
  asyncCodec(DeflateRaw, input, settings, callback);
}

export class InflateRaw extends ZlibBase {
  constructor(options?: ZlibOptions) {
    super(6, options);
  }
}
export function createInflateRaw(options?: ZlibOptions): InflateRaw {
  return new InflateRaw(options);
}
export function inflateRawSync(
  input: ZlibInput,
  options?: ZlibOptions,
): Buffer | ZlibResult {
  return sync(InflateRaw, input, options);
}
export function inflateRaw(
  input: ZlibInput,
  settings: ZlibOptions | Callback,
  callback?: Callback,
): void {
  asyncCodec(InflateRaw, input, settings, callback);
}

export class Unzip extends ZlibBase {
  constructor(options?: ZlibOptions) {
    super(7, options);
  }
}
export function createUnzip(options?: ZlibOptions): Unzip {
  return new Unzip(options);
}
export function unzipSync(
  input: ZlibInput,
  options?: ZlibOptions,
): Buffer | ZlibResult {
  return sync(Unzip, input, options);
}
export function unzip(
  input: ZlibInput,
  settings: ZlibOptions | Callback,
  callback?: Callback,
): void {
  asyncCodec(Unzip, input, settings, callback);
}

export class BrotliCompress extends ZlibBase {
  constructor(options?: ZlibOptions) {
    super(8, options);
  }
}
export function createBrotliCompress(options?: ZlibOptions): BrotliCompress {
  return new BrotliCompress(options);
}
export function brotliCompressSync(
  input: ZlibInput,
  options?: ZlibOptions,
): Buffer | ZlibResult {
  return sync(BrotliCompress, input, options);
}
export function brotliCompress(
  input: ZlibInput,
  settings: ZlibOptions | Callback,
  callback?: Callback,
): void {
  asyncCodec(BrotliCompress, input, settings, callback);
}

export class BrotliDecompress extends ZlibBase {
  constructor(options?: ZlibOptions) {
    super(9, options);
  }
}
export function createBrotliDecompress(
  options?: ZlibOptions,
): BrotliDecompress {
  return new BrotliDecompress(options);
}
export function brotliDecompressSync(
  input: ZlibInput,
  options?: ZlibOptions,
): Buffer | ZlibResult {
  return sync(BrotliDecompress, input, options);
}
export function brotliDecompress(
  input: ZlibInput,
  settings: ZlibOptions | Callback,
  callback?: Callback,
): void {
  asyncCodec(BrotliDecompress, input, settings, callback);
}

export class ZstdCompress extends ZlibBase {
  constructor(options?: ZlibOptions) {
    super(10, options);
  }
}
export function createZstdCompress(options?: ZlibOptions): ZstdCompress {
  return new ZstdCompress(options);
}
export function zstdCompressSync(
  input: ZlibInput,
  options?: ZlibOptions,
): Buffer | ZlibResult {
  return sync(ZstdCompress, input, options);
}
export function zstdCompress(
  input: ZlibInput,
  settings: ZlibOptions | Callback,
  callback?: Callback,
): void {
  asyncCodec(ZstdCompress, input, settings, callback);
}

export class ZstdDecompress extends ZlibBase {
  constructor(options?: ZlibOptions) {
    super(11, options);
  }
}
export function createZstdDecompress(options?: ZlibOptions): ZstdDecompress {
  return new ZstdDecompress(options);
}
export function zstdDecompressSync(
  input: ZlibInput,
  options?: ZlibOptions,
): Buffer | ZlibResult {
  return sync(ZstdDecompress, input, options);
}
export function zstdDecompress(
  input: ZlibInput,
  settings: ZlibOptions | Callback,
  callback?: Callback,
): void {
  asyncCodec(ZstdDecompress, input, settings, callback);
}

export default {
  constants,
  crc32,
  ZlibBase,
  Deflate,
  createDeflate,
  deflateSync,
  deflate,
  Inflate,
  createInflate,
  inflateSync,
  inflate,
  Gzip,
  createGzip,
  gzipSync,
  gzip,
  Gunzip,
  createGunzip,
  gunzipSync,
  gunzip,
  DeflateRaw,
  createDeflateRaw,
  deflateRawSync,
  deflateRaw,
  InflateRaw,
  createInflateRaw,
  inflateRawSync,
  inflateRaw,
  Unzip,
  createUnzip,
  unzipSync,
  unzip,
  BrotliCompress,
  createBrotliCompress,
  brotliCompressSync,
  brotliCompress,
  BrotliDecompress,
  createBrotliDecompress,
  brotliDecompressSync,
  brotliDecompress,
  ZstdCompress,
  createZstdCompress,
  zstdCompressSync,
  zstdCompress,
  ZstdDecompress,
  createZstdDecompress,
  zstdDecompressSync,
  zstdDecompress,
};
