import { Buffer } from "node:buffer";
import {
  Transform,
  type Completion,
  type TransformCallback,
  type TransformOptions,
} from "./stream.ts";
import { schedulingFunction } from "./scheduling.ts";
import {
  codedError,
  invalidArgument,
  invalidProperty,
  outOfRange,
} from "./coded-errors.ts";
import { int32 } from "./zlib-options.ts";
import { codes, constants } from "./zlib-constants.ts";
import {
  closeCodec,
  codecChunks,
  codecStepSync,
  codecStreamAsync,
  oneShotAsync,
  oneShotClassic,
  oneShotDefault,
  oneShotModern,
  openClassic,
  openCodec,
  resetClassic,
  setCodecParameter,
  setZstdInput,
  crc32 as checksum,
} from "./compression-host.ts";

export { codes, constants };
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
  if (Buffer.isBuffer(value)) return value;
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
function isValidInput(value: unknown): boolean {
  return (
    typeof value === "string" ||
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer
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
function zlibError(
  message: string,
  code: string,
  errno: number,
): Error & { errno: number; code: string } {
  return Object.assign(new Error(message), { errno, code });
}
function workerZlibError(code: string, errno: number, message: string): Error {
  if (code === "ERR_BUFFER_TOO_LARGE")
    return Object.assign(new RangeError(message), { code });
  return zlibError(message, code, errno);
}
function option(
  value: unknown,
  name: string,
  lower: number,
  upper: number,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number")
    throw invalidProperty(name, "of type number", value);
  if (value !== value) return fallback;
  if (value === Infinity || value === -Infinity)
    throw outOfRange(name, "a finite number", value);
  if (value < lower || value > upper)
    throw outOfRange(
      name,
      upper === Infinity
        ? ">= " + String(lower)
        : ">= " + String(lower) + " and <= " + String(upper),
      value,
    );
  return value;
}
function argumentRange(
  value: unknown,
  name: string,
  lower: number,
  upper: number,
): number {
  if (typeof value !== "number")
    throw invalidArgument(name, "of type number", value);
  if (value === Infinity || value === -Infinity)
    throw outOfRange(name, "a finite number", value);
  if (value !== value || value < lower || value > upper)
    throw outOfRange(
      name,
      ">= " + String(lower) + " and <= " + String(upper),
      value,
    );
  return value;
}
function errorValue(error: unknown): Error {
  if (error instanceof Error) return error;
  if (error !== null && typeof error === "object") {
    const code = Reflect.get(error, "code");
    if (typeof code === "string") {
      const message = Reflect.get(error, "message");
      const errno = Reflect.get(error, "errno");
      const created = new Error(
        typeof message === "string" ? message : String(error),
      );
      return typeof errno === "number"
        ? Object.assign(created, { errno, code })
        : Object.assign(created, { code });
    }
  }
  return new Error(String(error));
}
export function crc32(data: unknown, value: unknown = 0): number {
  if (typeof data !== "string" && !ArrayBuffer.isView(data))
    throw invalidArgument(
      "data",
      "a string, Buffer, TypedArray, or DataView",
      data,
    );
  if (typeof value !== "number")
    throw invalidArgument("value", "of type number", value);
  if (!Number.isInteger(value)) throw outOfRange("value", "an integer", value);
  if (value < 0 || value > 4294967295)
    throw outOfRange("value", ">= 0 && <= 4294967295", value);
  return checksum(data, value);
}

interface ParsedOptions {
  readonly chunkSize: number;
  readonly limit: number;
  readonly flush: number;
  readonly finish: number;
  readonly level: number;
  readonly strategy: number;
  readonly window: number;
  readonly memory: number;
  readonly dictionary: Buffer | undefined;
  readonly rejectGarbageAfterEnd: boolean;
}

function parseOptions(mode: number, options: ZlibOptions): ParsedOptions {
  const chunkSize = int32(
    option(options.chunkSize, "options.chunkSize", 64, Infinity, 16384),
  );
  const limit = option(
    options.maxOutputLength,
    "options.maxOutputLength",
    1,
    maxLength,
    maxLength,
  );
  const maximum = mode <= 7 ? 5 : mode <= 9 ? 3 : 2;
  const flush = int32(option(options.flush, "options.flush", 0, maximum, 0));
  const finish = int32(
    option(
      options.finishFlush,
      "options.finishFlush",
      0,
      maximum,
      mode <= 7 ? 4 : 2,
    ),
  );
  const level =
    mode <= 7 ? int32(option(options.level, "options.level", -1, 9, -1)) : -1;
  const strategy =
    mode <= 7
      ? int32(option(options.strategy, "options.strategy", 0, 4, 0))
      : 0;
  const dictionary =
    options.dictionary === undefined ? undefined : bytes(options.dictionary);
  let window = 15;
  let memory = 8;
  if (mode <= 7) {
    window =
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
    memory = int32(option(options.memLevel, "options.memLevel", 1, 9, 8));
    if (mode === 3 || mode === 4) window += 16;
    else if (mode === 7) window += 32;
    else if (mode === 5 || mode === 6)
      window = mode === 5 && window === 8 ? -9 : -window;
  }
  return {
    chunkSize,
    limit,
    flush,
    finish,
    level,
    strategy,
    window,
    memory,
    dictionary,
    rejectGarbageAfterEnd: options.rejectGarbageAfterEnd === true,
  };
}

function applyModernParameters(
  mode: number,
  state: number,
  options: ZlibOptions,
  dictionary: Buffer | undefined,
): void {
  if (
    options.params !== undefined &&
    options.params !== null &&
    typeof options.params === "object"
  ) {
    const params = options.params;
    const brotli = mode <= 9;
    const maxParam = brotli ? 8 : mode === 10 ? 402 : 100;
    for (const key of Object.keys(params)) {
      const parameter = Number(key);
      if (
        key.trim().length === 0 ||
        !Number.isInteger(parameter) ||
        parameter < 0 ||
        parameter > maxParam
      ) {
        throw codedError(
          new RangeError(
            key +
              " is not a valid " +
              (brotli ? "Brotli" : "zstd") +
              " parameter",
          ),
          brotli ? "ERR_BROTLI_INVALID_PARAM" : "ERR_ZSTD_INVALID_PARAM",
        );
      }
      const value: unknown = Reflect.get(params, key);
      if (typeof value !== "number" && typeof value !== "boolean")
        throw invalidProperty("options.params[key]", "of type number", value);
      const encoded =
        typeof value === "boolean"
          ? value
            ? 1
            : 0
          : Number.isFinite(value)
            ? int32(value)
            : 0;
      setCodecParameter(mode, state, parameter, encoded);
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
    setZstdInput(mode, state, pledged ?? -1, dictionary);
  }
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
  readonly #flags = new Uint8Array(16);
  readonly #flagsView = new DataView(this.#flags.buffer);
  #storage: unknown = undefined;
  #state = 0;
  #open = false;
  #inFlight = false;
  #pendingDispose = false;
  #ended = false;
  #gzip: boolean | undefined = undefined;
  #level: number;
  #strategy: number;
  bytesWritten = 0;

  constructor(mode: number, options?: unknown) {
    const settings: ZlibOptions =
      options !== null && typeof options === "object" ? options : {};
    super({
      highWaterMark: settings.highWaterMark,
      readableHighWaterMark: settings.readableHighWaterMark,
      writableHighWaterMark: settings.writableHighWaterMark,
      emitClose: settings.emitClose,
      autoDestroy: settings.autoDestroy,
      signal: settings.signal,
    });
    this.#mode = mode;
    this.#options = settings;
    const parsed = parseOptions(mode, settings);
    this.#chunkSize = parsed.chunkSize;
    this.#limit = parsed.limit;
    this.#flush = parsed.flush;
    this.#finish = parsed.finish;
    this.#level = parsed.level;
    this.#strategy = parsed.strategy;
    this.#dictionary = parsed.dictionary;
    this.#initialize(parsed.window, parsed.memory);
  }

  #initialize(window?: number, memory?: number): void {
    const mode = this.#mode;
    const options = this.#options;
    if (mode <= 7) {
      let resolvedWindow = window;
      let resolvedMemory = memory;
      if (resolvedWindow === undefined || resolvedMemory === undefined) {
        const parsed = parseOptions(mode, options);
        resolvedWindow = parsed.window;
        resolvedMemory = parsed.memory;
      }
      this.#storage = openClassic(
        mode,
        resolvedWindow,
        this.#level,
        resolvedMemory,
        this.#strategy,
        this.#dictionary,
      );
      this.#open = true;
      return;
    }
    this.#state = openCodec(mode);
    this.#open = true;
    try {
      applyModernParameters(mode, this.#state, options, this.#dictionary);
    } catch (error) {
      this.#dispose();
      throw error;
    }
  }

  #dispose(): void {
    if (!this.#open) return;
    if (this.#inFlight) {
      this.#pendingDispose = true;
      return;
    }
    this.#pendingDispose = false;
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
  #prepareInput(input: Buffer): boolean {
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
          throw zlibError(
            "Trailing garbage after compressed stream",
            "Z_DATA_ERROR",
            -3,
          );
        return false;
      }
    }
    return true;
  }
  #process(
    input: Buffer,
    operation: number,
    complete: boolean,
    level: number,
    strategy: number,
    limit: number,
  ): Buffer {
    if (!this.#prepareInput(input)) return empty();
    const mode = this.#mode;
    const output = codecChunks(
      mode,
      this.#state,
      this.#storage,
      input,
      operation,
      this.#chunkSize,
      limit,
      this.#flags,
      this.#dictionary,
      level,
      strategy,
      this.#gzip === true,
    );
    const consumed = this.#flagsView.getUint32(0, true);
    this.bytesWritten += consumed;
    this.#ended = this.#flagsView.getUint32(4, true) !== 0;
    if (
      this.#ended &&
      consumed < input.length &&
      this.#options.rejectGarbageAfterEnd === true
    )
      throw zlibError(
        "Trailing garbage after compressed stream",
        "Z_DATA_ERROR",
        -3,
      );
    if (complete && !this.#ended && operation === (mode <= 7 ? 4 : 2))
      throw zlibError("unexpected end of file", "Z_BUF_ERROR", -5);
    if (!Buffer.isBuffer(output))
      throw new Error("Invalid native compression result");
    return output;
  }
  #processChunkedSync(
    input: Buffer,
    operation: number,
    complete: boolean,
    level: number,
    strategy: number,
    limit: number,
  ): void {
    if (!this.#prepareInput(input)) return;
    const mode = this.#mode;
    let consumed = 0;
    let totalProduced = 0;
    let ended = false;
    for (;;) {
      const remaining = input.length - consumed;
      const piece = codecStepSync(
        mode,
        this.#state,
        this.#storage,
        input,
        consumed,
        remaining,
        operation,
        this.#chunkSize,
        limit - totalProduced,
        this.#flags,
        this.#dictionary,
        level,
        strategy,
        this.#gzip === true,
      );
      const used = this.#flagsView.getUint32(0, true);
      const produced = this.#flagsView.getUint32(4, true);
      ended = this.#flagsView.getUint32(8, true) !== 0;
      const more = this.#flagsView.getUint32(12, true) !== 0;
      consumed += used;
      totalProduced += produced;
      if (totalProduced > limit)
        throw Object.assign(
          new RangeError(
            "Cannot create a Buffer larger than " + String(limit) + " bytes",
          ),
          { code: "ERR_BUFFER_TOO_LARGE" },
        );
      if (produced > 0 && Buffer.isBuffer(piece)) this.push(piece);
      if (
        ended ||
        (!more && consumed === input.length) ||
        (used === 0 && produced === 0)
      )
        break;
    }
    this.bytesWritten += consumed;
    this.#ended = ended;
    if (
      this.#ended &&
      consumed < input.length &&
      this.#options.rejectGarbageAfterEnd === true
    )
      throw zlibError(
        "Trailing garbage after compressed stream",
        "Z_DATA_ERROR",
        -3,
      );
    if (complete && !this.#ended && operation === (mode <= 7 ? 4 : 2))
      throw zlibError("unexpected end of file", "Z_BUF_ERROR", -5);
  }
  #processStreamAsync(
    input: Buffer,
    operation: number,
    complete: boolean,
    level: number,
    strategy: number,
    limit: number,
    done: TransformCallback,
  ): void {
    try {
      if (!this.#prepareInput(input)) {
        done();
        return;
      }
    } catch (error) {
      done(errorValue(error));
      return;
    }
    const mode = this.#mode;
    this.#inFlight = true;
    const submitted = codecStreamAsync(
      mode,
      this.#state,
      this.#storage,
      input,
      operation,
      this.#chunkSize,
      limit,
      this.#dictionary,
      level,
      strategy,
      this.#gzip === true,
      (piece: unknown): void => {
        if (!this.#pendingDispose && Buffer.isBuffer(piece) && piece.length > 0)
          this.push(piece);
      },
      (
        errCode: string,
        errErrno: number,
        errMsg: string,
        consumed: number,
        ended: boolean,
      ): void => {
        this.#inFlight = false;
        if (this.#pendingDispose) {
          this.#dispose();
          done();
          return;
        }
        if (errCode.length > 0) {
          done(workerZlibError(errCode, errErrno, errMsg));
          return;
        }
        this.bytesWritten += consumed;
        this.#ended = ended;
        if (
          this.#ended &&
          consumed < input.length &&
          this.#options.rejectGarbageAfterEnd === true
        ) {
          done(
            zlibError(
              "Trailing garbage after compressed stream",
              "Z_DATA_ERROR",
              -3,
            ),
          );
          return;
        }
        if (complete && !this.#ended && operation === (mode <= 7 ? 4 : 2)) {
          done(zlibError("unexpected end of file", "Z_BUF_ERROR", -5));
          return;
        }
        done();
      },
    );
    if (!submitted) {
      this.#inFlight = false;
      try {
        this.#processChunkedSync(
          input,
          operation,
          complete,
          level,
          strategy,
          limit,
        );
        done();
      } catch (error) {
        done(errorValue(error));
      }
    }
  }
  _processSync(input: Buffer): Buffer {
    try {
      return this.#process(
        input,
        this.#finish,
        true,
        this.#level,
        this.#strategy,
        this.#limit,
      );
    } finally {
      this.#dispose();
    }
  }
  _processOneShotAsync(input: Buffer, info: boolean, done: Function): void {
    const mode = this.#mode;
    const finish = this.#finish;
    const limit = this.#limit;
    const rejectGarbage = this.#options.rejectGarbageAfterEnd === true;
    this.#inFlight = true;
    const submitted = oneShotAsync(
      mode,
      this.#state,
      this.#storage,
      input,
      0,
      this.#level,
      8,
      this.#strategy,
      finish,
      this.#chunkSize,
      limit,
      this.#dictionary,
      rejectGarbage,
      true,
      (
        errCode: string,
        errErrno: number,
        errMsg: string,
        out: unknown,
        consumed: number,
      ): void => {
        this.#inFlight = false;
        this.bytesWritten += consumed;
        this.#dispose();
        if (errCode.length > 0) {
          Reflect.apply(done, undefined, [
            workerZlibError(errCode, errErrno, errMsg),
          ]);
          return;
        }
        const buffer = checkBufferResult(out);
        Reflect.apply(done, undefined, [
          null,
          info ? { buffer, engine: this } : buffer,
        ]);
      },
    );
    if (!submitted) {
      this.#inFlight = false;
      turn(() => {
        let buffer: Buffer;
        try {
          buffer = this._processSync(input);
        } catch (error) {
          Reflect.apply(done, undefined, [errorValue(error)]);
          return;
        }
        Reflect.apply(done, undefined, [
          null,
          info ? { buffer, engine: this } : buffer,
        ]);
      });
    }
  }
  override _transform(
    chunk: unknown,
    _encoding: string | undefined,
    done: TransformCallback,
  ): void {
    const action = this.#actions.get(chunk);
    if (action !== undefined) this.#actions.delete(chunk);
    let input: Buffer;
    try {
      input = bytes(chunk);
    } catch (error) {
      done(errorValue(error));
      return;
    }
    this.#processStreamAsync(
      input,
      action?.action ?? this.#flush,
      false,
      action?.level ?? this.#level,
      action?.strategy ?? this.#strategy,
      maxLength,
      done,
    );
  }
  override _flush(done: TransformCallback): void {
    this.#processStreamAsync(
      empty(),
      this.#finish,
      true,
      this.#level,
      this.#strategy,
      maxLength,
      done,
    );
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
  params(level: unknown, strategy: unknown, callback?: Completion): void {
    const nextLevel = int32(argumentRange(level, "level", -1, 9));
    const nextStrategy = int32(argumentRange(strategy, "strategy", 0, 4));
    if (this.#mode !== 1 && this.#mode !== 3 && this.#mode !== 5) {
      if (callback !== undefined) turn(() => callback());
      return;
    }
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
type Codec = new (options?: unknown) => ZlibBase;
type Callback = (error: Error | null, result?: Buffer | ZlibResult) => void;
function checkBufferResult(value: unknown): Buffer {
  if (!Buffer.isBuffer(value))
    throw new Error("Invalid native compression result");
  return value;
}
function runOneShot(
  mode: number,
  input: unknown,
  parsed: ParsedOptions,
  options: ZlibOptions,
): Buffer {
  if (mode <= 7) {
    let out = oneShotClassic(
      mode,
      input,
      parsed.window,
      parsed.level,
      parsed.memory,
      parsed.strategy,
      parsed.finish,
      parsed.chunkSize,
      parsed.limit,
      parsed.dictionary,
      parsed.rejectGarbageAfterEnd,
    );
    if (out === undefined)
      out = oneShotClassic(
        mode,
        bytes(input),
        parsed.window,
        parsed.level,
        parsed.memory,
        parsed.strategy,
        parsed.finish,
        parsed.chunkSize,
        parsed.limit,
        parsed.dictionary,
        parsed.rejectGarbageAfterEnd,
      );
    return checkBufferResult(out);
  }
  const state = openCodec(mode);
  try {
    applyModernParameters(mode, state, options, parsed.dictionary);
    let out = oneShotModern(
      mode,
      state,
      input,
      parsed.finish,
      parsed.chunkSize,
      parsed.limit,
      parsed.rejectGarbageAfterEnd,
    );
    if (out === undefined)
      out = oneShotModern(
        mode,
        state,
        bytes(input),
        parsed.finish,
        parsed.chunkSize,
        parsed.limit,
        parsed.rejectGarbageAfterEnd,
      );
    return checkBufferResult(out);
  } finally {
    closeCodec(mode, state, undefined);
  }
}
function sync(
  mode: number,
  Codec: Codec,
  input: unknown,
  options?: unknown,
): Buffer | ZlibResult {
  if (options === null || typeof options !== "object") {
    try {
      let out = oneShotDefault(mode, input);
      if (out === undefined) out = oneShotDefault(mode, bytes(input));
      return checkBufferResult(out);
    } catch (error) {
      throw errorValue(error);
    }
  }
  const settings: ZlibOptions = options;
  if (Reflect.get(settings, "info") === true) {
    const data = bytes(input);
    const engine = new Codec(settings);
    const buffer = engine._processSync(data);
    return { buffer, engine };
  }
  if (!isValidInput(input)) bytes(input);
  const parsed = parseOptions(mode, settings);
  try {
    return runOneShot(mode, input, parsed, settings);
  } catch (error) {
    throw errorValue(error);
  }
}
function defaultWindowForMode(mode: number): number {
  if (mode === 1) return 15;
  if (mode === 2) return 0;
  if (mode === 3) return 31;
  if (mode === 4) return 16;
  if (mode === 5 || mode === 6) return -15;
  return 32;
}
function asyncCodec(
  mode: number,
  Codec: Codec,
  input: unknown,
  settings: unknown,
  callback?: Callback,
): void {
  const options = typeof settings === "function" ? undefined : settings;
  const done = typeof settings === "function" ? settings : callback;
  if (typeof done !== "function")
    throw invalidArgument("callback", "a function", done);
  if (options === null || typeof options !== "object") {
    if (!isValidInput(input)) bytes(input);
    const submitted = oneShotAsync(
      mode,
      0,
      undefined,
      input,
      mode <= 7 ? defaultWindowForMode(mode) : 0,
      -1,
      8,
      0,
      mode <= 7 ? 4 : 2,
      16384,
      maxLength,
      undefined,
      false,
      false,
      (
        errCode: string,
        errErrno: number,
        errMsg: string,
        out: unknown,
      ): void => {
        if (errCode.length > 0) {
          Reflect.apply(done, undefined, [
            workerZlibError(errCode, errErrno, errMsg),
          ]);
          return;
        }
        Reflect.apply(done, undefined, [null, checkBufferResult(out)]);
      },
    );
    if (submitted) return;
    turn(() => {
      let buffer: Buffer;
      try {
        let out = oneShotDefault(mode, input);
        if (out === undefined) out = oneShotDefault(mode, bytes(input));
        buffer = checkBufferResult(out);
      } catch (error) {
        Reflect.apply(done, undefined, [errorValue(error)]);
        return;
      }
      Reflect.apply(done, undefined, [null, buffer]);
    });
    return;
  }
  const resolvedOptions: ZlibOptions = options;
  const info = Reflect.get(resolvedOptions, "info") === true;
  if (
    info ||
    (mode >= 8 &&
      (resolvedOptions.params !== undefined ||
        resolvedOptions.pledgedSrcSize !== undefined ||
        resolvedOptions.dictionary !== undefined))
  ) {
    const data = bytes(input);
    const engine = new Codec(resolvedOptions);
    engine._processOneShotAsync(data, info, done);
    return;
  }
  if (!isValidInput(input)) bytes(input);
  const parsed = parseOptions(mode, resolvedOptions);
  const submitted = oneShotAsync(
    mode,
    0,
    undefined,
    input,
    parsed.window,
    parsed.level,
    parsed.memory,
    parsed.strategy,
    parsed.finish,
    parsed.chunkSize,
    parsed.limit,
    parsed.dictionary,
    parsed.rejectGarbageAfterEnd,
    false,
    (errCode: string, errErrno: number, errMsg: string, out: unknown): void => {
      if (errCode.length > 0) {
        Reflect.apply(done, undefined, [
          workerZlibError(errCode, errErrno, errMsg),
        ]);
        return;
      }
      Reflect.apply(done, undefined, [null, checkBufferResult(out)]);
    },
  );
  if (submitted) return;
  turn(() => {
    let buffer: Buffer;
    try {
      buffer = runOneShot(mode, input, parsed, resolvedOptions);
    } catch (error) {
      Reflect.apply(done, undefined, [errorValue(error)]);
      return;
    }
    Reflect.apply(done, undefined, [null, buffer]);
  });
}

export class Deflate extends ZlibBase {
  constructor(options?: unknown) {
    super(1, options);
  }
}
export function createDeflate(options?: unknown): Deflate {
  return new Deflate(options);
}
export function deflateSync(
  input: unknown,
  options?: unknown,
): Buffer | ZlibResult {
  return sync(1, Deflate, input, options);
}
export function deflate(
  input: unknown,
  settings: unknown,
  callback?: Callback,
): void {
  asyncCodec(1, Deflate, input, settings, callback);
}

export class Inflate extends ZlibBase {
  constructor(options?: unknown) {
    super(2, options);
  }
}
export function createInflate(options?: unknown): Inflate {
  return new Inflate(options);
}
export function inflateSync(
  input: unknown,
  options?: unknown,
): Buffer | ZlibResult {
  return sync(2, Inflate, input, options);
}
export function inflate(
  input: unknown,
  settings: unknown,
  callback?: Callback,
): void {
  asyncCodec(2, Inflate, input, settings, callback);
}

export class Gzip extends ZlibBase {
  constructor(options?: unknown) {
    super(3, options);
  }
}
export function createGzip(options?: unknown): Gzip {
  return new Gzip(options);
}
export function gzipSync(
  input: unknown,
  options?: unknown,
): Buffer | ZlibResult {
  return sync(3, Gzip, input, options);
}
export function gzip(
  input: unknown,
  settings: unknown,
  callback?: Callback,
): void {
  asyncCodec(3, Gzip, input, settings, callback);
}

export class Gunzip extends ZlibBase {
  constructor(options?: unknown) {
    super(4, options);
  }
}
export function createGunzip(options?: unknown): Gunzip {
  return new Gunzip(options);
}
export function gunzipSync(
  input: unknown,
  options?: unknown,
): Buffer | ZlibResult {
  return sync(4, Gunzip, input, options);
}
export function gunzip(
  input: unknown,
  settings: unknown,
  callback?: Callback,
): void {
  asyncCodec(4, Gunzip, input, settings, callback);
}

export class DeflateRaw extends ZlibBase {
  constructor(options?: unknown) {
    super(5, options);
  }
}
export function createDeflateRaw(options?: unknown): DeflateRaw {
  return new DeflateRaw(options);
}
export function deflateRawSync(
  input: unknown,
  options?: unknown,
): Buffer | ZlibResult {
  return sync(5, DeflateRaw, input, options);
}
export function deflateRaw(
  input: unknown,
  settings: unknown,
  callback?: Callback,
): void {
  asyncCodec(5, DeflateRaw, input, settings, callback);
}

export class InflateRaw extends ZlibBase {
  constructor(options?: unknown) {
    super(6, options);
  }
}
export function createInflateRaw(options?: unknown): InflateRaw {
  return new InflateRaw(options);
}
export function inflateRawSync(
  input: unknown,
  options?: unknown,
): Buffer | ZlibResult {
  return sync(6, InflateRaw, input, options);
}
export function inflateRaw(
  input: unknown,
  settings: unknown,
  callback?: Callback,
): void {
  asyncCodec(6, InflateRaw, input, settings, callback);
}

export class Unzip extends ZlibBase {
  constructor(options?: unknown) {
    super(7, options);
  }
}
export function createUnzip(options?: unknown): Unzip {
  return new Unzip(options);
}
export function unzipSync(
  input: unknown,
  options?: unknown,
): Buffer | ZlibResult {
  return sync(7, Unzip, input, options);
}
export function unzip(
  input: unknown,
  settings: unknown,
  callback?: Callback,
): void {
  asyncCodec(7, Unzip, input, settings, callback);
}

export class BrotliCompress extends ZlibBase {
  constructor(options?: unknown) {
    super(8, options);
  }
}
export function createBrotliCompress(options?: unknown): BrotliCompress {
  return new BrotliCompress(options);
}
export function brotliCompressSync(
  input: unknown,
  options?: unknown,
): Buffer | ZlibResult {
  return sync(8, BrotliCompress, input, options);
}
export function brotliCompress(
  input: unknown,
  settings: unknown,
  callback?: Callback,
): void {
  asyncCodec(8, BrotliCompress, input, settings, callback);
}

export class BrotliDecompress extends ZlibBase {
  constructor(options?: unknown) {
    super(9, options);
  }
}
export function createBrotliDecompress(options?: unknown): BrotliDecompress {
  return new BrotliDecompress(options);
}
export function brotliDecompressSync(
  input: unknown,
  options?: unknown,
): Buffer | ZlibResult {
  return sync(9, BrotliDecompress, input, options);
}
export function brotliDecompress(
  input: unknown,
  settings: unknown,
  callback?: Callback,
): void {
  asyncCodec(9, BrotliDecompress, input, settings, callback);
}

export class ZstdCompress extends ZlibBase {
  constructor(options?: unknown) {
    super(10, options);
  }
}
export function createZstdCompress(options?: unknown): ZstdCompress {
  return new ZstdCompress(options);
}
export function zstdCompressSync(
  input: unknown,
  options?: unknown,
): Buffer | ZlibResult {
  return sync(10, ZstdCompress, input, options);
}
export function zstdCompress(
  input: unknown,
  settings: unknown,
  callback?: Callback,
): void {
  asyncCodec(10, ZstdCompress, input, settings, callback);
}

export class ZstdDecompress extends ZlibBase {
  constructor(options?: unknown) {
    super(11, options);
  }
}
export function createZstdDecompress(options?: unknown): ZstdDecompress {
  return new ZstdDecompress(options);
}
export function zstdDecompressSync(
  input: unknown,
  options?: unknown,
): Buffer | ZlibResult {
  return sync(11, ZstdDecompress, input, options);
}
export function zstdDecompress(
  input: unknown,
  settings: unknown,
  callback?: Callback,
): void {
  asyncCodec(11, ZstdDecompress, input, settings, callback);
}

export default {
  codes,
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
