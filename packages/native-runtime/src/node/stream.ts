import { Buffer } from "node:buffer";
import { EventEmitter, addAbortListener } from "./events.ts";
import { schedulingFunction } from "./scheduling.ts";
import {
  abortError,
  codedError,
  invalidArgument,
  outOfRange,
} from "./coded-errors.ts";
import {
  StreamChange,
  getDefaultHighWaterMark,
  setDefaultHighWaterMark,
  waterMark,
} from "./stream-state.ts";
import { StringDecoder } from "./string-decoder.ts";
import {
  ReadableStream as WebReadableStream,
  TransformStream as WebTransformStream,
  WritableStream as WebWritableStream,
} from "./stream-web-core.ts";
import { isReadableStreamDisturbed } from "./stream-web-disturbance.ts";

export { getDefaultHighWaterMark, setDefaultHighWaterMark };

export type Completion = (error?: Error | null) => void;
type Listener = (...args: unknown[]) => unknown;
type Chunk = unknown;
interface StreamOptions {
  readonly objectMode?: boolean | undefined;
  readonly highWaterMark?: number | undefined;
  readonly emitClose?: boolean | undefined;
  readonly autoDestroy?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly construct?: ((callback: Completion) => void) | undefined;
  readonly destroy?:
    ((error: Error | null, done: Completion) => void) | undefined;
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
function multipleCallbackError(): Error {
  return codedError(
    new Error("Callback called multiple times"),
    "ERR_MULTIPLE_CALLBACK",
  );
}
function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof Reflect.get(value, "then") === "function"
  );
}
function attachHidden<T>(target: object, key: string, value: T): T {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    configurable: true,
    enumerable: false,
  });
  return value;
}
function setOwnValue(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}
function makePrototypeEnumerable(proto: object): void {
  for (const key of Reflect.ownKeys(proto)) {
    if (key !== "constructor")
      Object.defineProperty(proto, key, { enumerable: true });
  }
}

function optionObject(raw: unknown): object | undefined {
  return raw !== null && raw !== undefined && typeof raw === "object"
    ? raw
    : undefined;
}
function optionBool(obj: object | undefined, key: string): boolean | undefined {
  if (obj === undefined) return undefined;
  const value: unknown = Reflect.get(obj, key);
  return typeof value === "boolean" ? value : undefined;
}
function optionNum(obj: object | undefined, key: string): number | undefined {
  if (obj === undefined) return undefined;
  const value: unknown = Reflect.get(obj, key);
  return typeof value === "number" ? value : undefined;
}
function optionStr(obj: object | undefined, key: string): string | undefined {
  if (obj === undefined) return undefined;
  const value: unknown = Reflect.get(obj, key);
  return typeof value === "string" ? value : undefined;
}
function optionFn(obj: object | undefined, key: string): Function | undefined {
  if (obj === undefined) return undefined;
  const value: unknown = Reflect.get(obj, key);
  return typeof value === "function" ? value : undefined;
}
function readStreamOptions(raw: unknown): StreamOptions {
  const obj = optionObject(raw);
  if (obj === undefined) return {};
  const signalVal: unknown = Reflect.get(obj, "signal");
  const constructFn = optionFn(obj, "construct");
  const destroyFn = optionFn(obj, "destroy");
  return {
    objectMode: optionBool(obj, "objectMode"),
    highWaterMark: optionNum(obj, "highWaterMark"),
    emitClose: optionBool(obj, "emitClose"),
    autoDestroy: optionBool(obj, "autoDestroy"),
    signal: signalVal instanceof AbortSignal ? signalVal : undefined,
    construct:
      constructFn !== undefined
        ? function (this: unknown, done: Completion): void {
            Reflect.apply(constructFn, this, [done]);
          }
        : undefined,
    destroy:
      destroyFn !== undefined
        ? function (
            this: unknown,
            error: Error | null,
            done: Completion,
          ): void {
            Reflect.apply(destroyFn, this, [error, done]);
          }
        : undefined,
  };
}
function readWritableOptions(raw: unknown): WritableOptions {
  const obj = optionObject(raw);
  if (obj === undefined) return {};
  const writeFn = optionFn(obj, "write");
  const writevFn = optionFn(obj, "writev");
  const finalFn = optionFn(obj, "final");
  return {
    ...readStreamOptions(obj),
    defaultEncoding: optionStr(obj, "defaultEncoding"),
    decodeStrings: optionBool(obj, "decodeStrings"),
    write:
      writeFn !== undefined
        ? function (
            this: unknown,
            chunk: Chunk,
            encoding: string | undefined,
            done: Completion,
          ): void {
            Reflect.apply(writeFn, this, [chunk, encoding, done]);
          }
        : undefined,
    writev:
      writevFn !== undefined
        ? function (
            this: unknown,
            chunks: WritevChunk[],
            done: Completion,
          ): void {
            Reflect.apply(writevFn, this, [chunks, done]);
          }
        : undefined,
    final:
      finalFn !== undefined
        ? function (this: unknown, done: Completion): void {
            Reflect.apply(finalFn, this, [done]);
          }
        : undefined,
  };
}
function readReadableOptions(raw: unknown): ReadableOptions {
  const obj = optionObject(raw);
  if (obj === undefined) return {};
  const readFn = optionFn(obj, "read");
  return {
    ...readStreamOptions(obj),
    encoding: optionStr(obj, "encoding"),
    preserveStrings: optionBool(obj, "preserveStrings"),
    read:
      readFn !== undefined
        ? function (this: unknown, size: number): void {
            Reflect.apply(readFn, this, [size]);
          }
        : undefined,
  };
}
function readDuplexOptions(raw: unknown): DuplexOptions {
  const obj = optionObject(raw);
  if (obj === undefined) return {};
  return {
    ...readReadableOptions(obj),
    ...readWritableOptions(obj),
    readableHighWaterMark: optionNum(obj, "readableHighWaterMark"),
    writableHighWaterMark: optionNum(obj, "writableHighWaterMark"),
    readableObjectMode: optionBool(obj, "readableObjectMode"),
    writableObjectMode: optionBool(obj, "writableObjectMode"),
    allowHalfOpen: optionBool(obj, "allowHalfOpen"),
  };
}
function readTransformOptions(raw: unknown): TransformOptions {
  const obj = optionObject(raw);
  if (obj === undefined) return {};
  const transformFn = optionFn(obj, "transform");
  const flushFn = optionFn(obj, "flush");
  return {
    ...readDuplexOptions(obj),
    transform:
      transformFn !== undefined
        ? function (
            this: unknown,
            chunk: unknown,
            encoding: string | undefined,
            done: TransformCallback,
          ): void {
            Reflect.apply(transformFn, this, [chunk, encoding, done]);
          }
        : undefined,
    flush:
      flushFn !== undefined
        ? function (this: unknown, done: TransformCallback): void {
            Reflect.apply(flushFn, this, [done]);
          }
        : undefined,
  };
}

interface StreamState {
  readonly owner: object;
  readonly closedChange: StreamChange;
  readonly destroyHook: StreamOptions["destroy"];
  readonly constructHook: StreamOptions["construct"];
  constructed: boolean;
  constructing: boolean;
  pendingDestroy: (() => void) | undefined;
  readonly onConstructed: (() => void)[];
}
function runConstruct(target: StreamBase, state: StreamState): void {
  let called = false;
  const done: Completion = (error?: Error | null): void => {
    if (called) {
      if (!target.destroyed) target.destroy(multipleCallbackError());
      return;
    }
    called = true;
    state.constructing = false;
    state.constructed = true;
    const pendingDestroy = state.pendingDestroy;
    state.pendingDestroy = undefined;
    if (error !== undefined && error !== null) {
      if (target.errored === null) target.errored = error;
      if (pendingDestroy !== undefined) pendingDestroy();
      else target.destroy(error);
      return;
    }
    if (pendingDestroy !== undefined) {
      pendingDestroy();
      return;
    }
    const callbacks = state.onConstructed.splice(0);
    for (let i = 0; i < callbacks.length; i++) callbacks[i]?.();
  };
  try {
    if (state.constructHook !== undefined) {
      state.constructHook.call(target, done);
    } else {
      const candidate: unknown = Reflect.get(target, "_construct");
      if (typeof candidate === "function")
        Reflect.apply(candidate, target, [done]);
      else done();
    }
  } catch (err) {
    done(failure(err));
  }
}
function createStreamState(
  owner: StreamBase,
  options: StreamOptions,
): StreamState {
  const hasConstruct =
    options.construct !== undefined ||
    typeof Reflect.get(owner, "_construct") === "function";
  const state: StreamState = {
    owner,
    closedChange: new StreamChange(),
    destroyHook: options.destroy,
    constructHook: options.construct,
    constructed: !hasConstruct,
    constructing: hasConstruct,
    pendingDestroy: undefined,
    onConstructed: [],
  };
  if (hasConstruct) turn(() => runConstruct(owner, state));
  return state;
}
function getStreamState(stream: StreamBase): StreamState {
  const existing = stream._tintStream;
  if (existing !== undefined && existing.owner === stream) return existing;
  return attachHidden(stream, "_tintStream", {
    owner: stream,
    closedChange: new StreamChange(),
    destroyHook: undefined,
    constructHook: undefined,
    constructed: true,
    constructing: false,
    pendingDestroy: undefined,
    onConstructed: [],
  });
}
function isStreamConstructed(stream: StreamBase): boolean {
  return getStreamState(stream).constructed;
}
function afterStreamConstructed(
  stream: StreamBase,
  callback: () => void,
): void {
  const state = getStreamState(stream);
  if (state.constructed) callback();
  else state.onConstructed.push(callback);
}
function initStreamFields(target: StreamBase, options: StreamOptions): void {
  target.destroyed = false;
  target.closed = false;
  target.errored = null;
  setOwnValue(target, "autoDestroy", options.autoDestroy !== false);
  setOwnValue(target, "emitClose", options.emitClose !== false);
  attachHidden<StreamState>(
    target,
    "_tintStream",
    createStreamState(target, options),
  );
  if (options.signal !== undefined) addAbortSignal(options.signal, target);
}

class StreamBase extends EventEmitter {
  destroyed = false;
  closed = false;
  errored: Error | null = null;
  readonly autoDestroy: boolean;
  readonly emitClose: boolean;
  _tintStream?: StreamState | undefined;
  constructor(options: StreamOptions = {}) {
    super();
    this.autoDestroy = options.autoDestroy !== false;
    this.emitClose = options.emitClose !== false;
    attachHidden<StreamState>(
      this,
      "_tintStream",
      createStreamState(this, options),
    );
    if (options.signal !== undefined) addAbortSignal(options.signal, this);
  }
  get constructed(): boolean {
    return getStreamState(this).constructed;
  }
  _destroy(error: Error | null, done: Completion): void {
    const state = getStreamState(this);
    if (state.destroyHook !== undefined)
      state.destroyHook.call(this, error, done);
    else done(error);
  }
  _emitClose(): void {
    this.emit("close");
  }
  async waitClosed(): Promise<void> {
    const state = getStreamState(this);
    while (!this.closed) await state.closedChange.wait();
  }
  _closeClean(): void {
    if (this.destroyed || this.closed) return;
    const state = getStreamState(this);
    turn(() => {
      if (this.destroyed || this.closed) return;
      this.destroyed = true;
      this.closed = true;
      try {
        if (this.emitClose) this._emitClose();
      } finally {
        state.closedChange.notify();
      }
    });
  }
  _closeNow(): void {
    if (this.closed) return;
    const state = getStreamState(this);
    this.destroyed = true;
    this.closed = true;
    try {
      if (this.emitClose) this._emitClose();
    } finally {
      state.closedChange.notify();
    }
  }
  destroy(error?: Error | null): StreamBase {
    if (this.destroyed) return this;
    this.destroyed = true;
    this.errored = error ?? null;
    const state = getStreamState(this);
    const runDestroy = (): void => {
      let done = false;
      const complete = (result?: Error | null): void => {
        if (done) return;
        done = true;
        // Record errored before _destroy, but emit 'error' only if the _destroy
        // callback receives a truthy error (matching Node's onDestroy).
        const emitError =
          result !== undefined && result !== null ? result : null;
        if (emitError !== null && this.errored === null)
          this.errored = emitError;
        turn(() => {
          this.closed = true;
          try {
            if (emitError !== null) this.emit("error", emitError);
            if (this.emitClose) this._emitClose();
          } finally {
            state.closedChange.notify();
          }
        });
      };
      try {
        this._destroy(this.errored, complete);
      } catch (err) {
        complete(failure(err));
      }
    };
    if (state.constructing) state.pendingDestroy = runDestroy;
    else runDestroy();
    return this;
  }
}
Object.defineProperty(StreamBase, "name", {
  value: "Stream",
  configurable: true,
});
makePrototypeEnumerable(StreamBase.prototype);

export type Stream = StreamBase;
export const Stream: typeof StreamBase = new Proxy(StreamBase, {
  apply(_target, thisArg, argList): StreamBase | undefined {
    const options = readStreamOptions(argList[0]);
    if (!(thisArg instanceof StreamBase)) return new StreamBase(options);
    Reflect.apply(EventEmitter, thisArg, []);
    initStreamFields(thisArg, options);
    return undefined;
  },
});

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

export interface WritevChunk {
  readonly chunk: Chunk;
  readonly encoding: string;
}
export interface WritableOptions extends StreamOptions {
  readonly defaultEncoding?: string | undefined;
  readonly decodeStrings?: boolean | undefined;
  readonly write?:
    | ((chunk: Chunk, encoding: string | undefined, done: Completion) => void)
    | undefined;
  readonly writev?:
    ((chunks: WritevChunk[], done: Completion) => void) | undefined;
  readonly final?: ((done: Completion) => void) | undefined;
}
interface WriteEntry extends Buffered {
  readonly encoding: string | undefined;
  readonly callback: Completion | undefined;
}

interface WritableState {
  readonly owner: object;
  ownerStream: StreamBase;
  readonly writeHook: WritableOptions["write"];
  readonly writevHook: WritableOptions["writev"];
  readonly finalHook: WritableOptions["final"];
  defaultEncoding: string;
  readonly decodeStrings: boolean;
  readonly pending: (WriteEntry | undefined)[];
  pendingHead: number;
  writing: boolean;
  sync: boolean;
  bufferProcessing: boolean;
  erroredPending: boolean;
  writeLen: number;
  writeCb: Completion | undefined;
  writeBatch: WriteEntry[] | undefined;
  finalizing: boolean;
  readonly ending: Completion[];
  afterWriteScheduled: boolean;
  afterWriteFirst: Completion | undefined;
  afterWriteCount: number;
  afterWriteQueue: Completion[] | undefined;
  readonly onwrite: Completion;
}

function pendingCount(state: WritableState): number {
  return state.pending.length - state.pendingHead;
}
function pendingShift(state: WritableState): WriteEntry | undefined {
  if (state.pendingHead >= state.pending.length) return undefined;
  const entry = state.pending[state.pendingHead];
  state.pending[state.pendingHead] = undefined;
  state.pendingHead++;
  if (state.pendingHead >= state.pending.length) {
    state.pending.length = 0;
    state.pendingHead = 0;
  } else if (
    state.pendingHead >= 64 &&
    state.pendingHead * 2 >= state.pending.length
  ) {
    state.pending.splice(0, state.pendingHead);
    state.pendingHead = 0;
  }
  return entry;
}
function pendingDrainAll(state: WritableState): WriteEntry[] {
  const result: WriteEntry[] = [];
  for (let i = state.pendingHead; i < state.pending.length; i++) {
    const entry = state.pending[i];
    if (entry !== undefined) result.push(entry);
  }
  state.pending.length = 0;
  state.pendingHead = 0;
  return result;
}

function resolveWritev(
  stream: WritableBase,
  state: WritableState,
): WritableOptions["writev"] {
  if (state.writevHook !== undefined) return state.writevHook;
  const candidate: unknown = Reflect.get(stream, "_writev");
  if (typeof candidate === "function") {
    return (chunks, done): void => {
      Reflect.apply(candidate, stream, [chunks, done]);
    };
  }
  return undefined;
}

function flushAfterWrite(stream: WritableBase, state: WritableState): void {
  state.afterWriteScheduled = false;
  const first = state.afterWriteFirst;
  const count = state.afterWriteCount;
  const queue = state.afterWriteQueue;
  state.afterWriteFirst = undefined;
  state.afterWriteCount = 0;
  state.afterWriteQueue = undefined;
  if (
    stream.writableNeedDrain &&
    stream.writableLength === 0 &&
    !stream.writableEnded &&
    !stream.destroyed
  ) {
    stream.writableNeedDrain = false;
    stream.emit("drain");
  }
  if (queue !== undefined) {
    for (let i = 0; i < queue.length; i++) queue[i]?.();
  } else if (first !== undefined) {
    for (let i = 0; i < count; i++) first();
  }
  if (
    !stream.destroyed &&
    stream.writableEnded &&
    !stream.writableFinished &&
    !state.writing &&
    !state.finalizing &&
    !state.erroredPending &&
    pendingCount(state) === 0
  ) {
    finishWritable(stream, state);
  }
}

function scheduleAfterWrite(
  stream: WritableBase,
  state: WritableState,
  cb: Completion | undefined,
): void {
  if (cb !== undefined) {
    if (state.afterWriteQueue !== undefined) {
      state.afterWriteQueue.push(cb);
    } else if (state.afterWriteCount === 0) {
      state.afterWriteFirst = cb;
      state.afterWriteCount = 1;
    } else if (state.afterWriteFirst === cb) {
      state.afterWriteCount++;
    } else {
      const queue: Completion[] = [];
      const first = state.afterWriteFirst;
      if (first !== undefined) {
        for (let i = 0; i < state.afterWriteCount; i++) queue.push(first);
      }
      queue.push(cb);
      state.afterWriteQueue = queue;
      state.afterWriteFirst = undefined;
      state.afterWriteCount = 0;
    }
  }
  if (!state.afterWriteScheduled) {
    state.afterWriteScheduled = true;
    turn(() => flushAfterWrite(stream, state));
  }
}

function invokeWriteMethod(
  stream: WritableBase,
  state: WritableState,
  value: Chunk,
  encoding: string | undefined,
): void {
  if (
    state.writeHook !== undefined &&
    stream._write === WritableBase.prototype._write
  ) {
    state.writeHook.call(stream, value, encoding, state.onwrite);
  } else {
    stream._write(value, encoding, state.onwrite);
  }
}

function doWriteSingle(
  stream: WritableBase,
  state: WritableState,
  value: Chunk,
  encoding: string | undefined,
  size: number,
  cb: Completion | undefined,
): void {
  state.writing = true;
  state.sync = true;
  state.writeLen = size;
  state.writeCb = cb;
  state.writeBatch = undefined;
  try {
    invokeWriteMethod(stream, state, value, encoding);
  } catch (error) {
    state.onwrite(failure(error));
  }
  state.sync = false;
}

function finishWritable(stream: WritableBase, state: WritableState): void {
  state.finalizing = true;
  let called = false;
  const done = (error?: Error | null): void => {
    if (called) {
      if (!stream.destroyed) stream.destroy(multipleCallbackError());
      return;
    }
    called = true;
    if (error !== undefined && error !== null) {
      stream.destroy(error);
      return;
    }
    if (!stream.destroyed) {
      stream.emit("prefinish");
      turn(() => {
        if (stream.destroyed) return;
        stream.writableFinished = true;
        for (const cb of state.ending.splice(0)) if (cb !== undefined) cb();
        stream.emit("finish");
        if (stream.autoDestroy) stream.destroy();
      });
    }
  };
  try {
    stream._final(done);
  } catch (error) {
    done(failure(error));
  }
}

function pumpWritable(stream: WritableBase, state: WritableState): void {
  if (
    stream.destroyed ||
    !isStreamConstructed(state.ownerStream) ||
    state.writing ||
    state.bufferProcessing ||
    state.finalizing ||
    state.erroredPending ||
    stream.writableCorked > 0
  )
    return;
  state.bufferProcessing = true;
  try {
    while (
      !stream.destroyed &&
      !state.writing &&
      !state.finalizing &&
      !state.erroredPending &&
      stream.writableCorked === 0
    ) {
      const count = pendingCount(state);
      if (count === 0) {
        if (stream.writableEnded && !stream.writableFinished)
          finishWritable(stream, state);
        break;
      }
      const writev = count > 1 ? resolveWritev(stream, state) : undefined;
      if (writev !== undefined) {
        const batch = pendingDrainAll(state);
        let totalSize = 0;
        const chunks: WritevChunk[] = [];
        for (let i = 0; i < batch.length; i++) {
          const entry = batch[i];
          if (entry === undefined) continue;
          totalSize += entry.size;
          chunks.push({
            chunk: entry.value,
            encoding: entry.encoding ?? state.defaultEncoding,
          });
        }
        state.writing = true;
        state.sync = true;
        state.writeLen = totalSize;
        state.writeCb = undefined;
        state.writeBatch = batch;
        try {
          writev.call(stream, chunks, state.onwrite);
        } catch (error) {
          state.onwrite(failure(error));
        }
        state.sync = false;
      } else {
        const entry = pendingShift(state);
        if (entry === undefined) break;
        doWriteSingle(
          stream,
          state,
          entry.value,
          entry.encoding,
          entry.size,
          entry.callback,
        );
      }
    }
  } finally {
    state.bufferProcessing = false;
  }
}

function createWritableState(
  stream: WritableBase,
  options: WritableOptions,
): WritableState {
  const state: WritableState = {
    owner: stream,
    ownerStream: stream,
    writeHook: options.write,
    writevHook: options.writev,
    finalHook: options.final,
    defaultEncoding: options.defaultEncoding ?? "utf8",
    decodeStrings: options.decodeStrings !== false,
    pending: [],
    pendingHead: 0,
    writing: false,
    sync: false,
    bufferProcessing: false,
    erroredPending: false,
    writeLen: 0,
    writeCb: undefined,
    writeBatch: undefined,
    finalizing: false,
    ending: [],
    afterWriteScheduled: false,
    afterWriteFirst: undefined,
    afterWriteCount: 0,
    afterWriteQueue: undefined,
    onwrite(error?: Error | null): void {
      if (!state.writing) {
        if (!stream.destroyed) stream.destroy(multipleCallbackError());
        return;
      }
      if (stream.destroyed) return;
      const sync = state.sync;
      const size = state.writeLen;
      const cb = state.writeCb;
      const batch = state.writeBatch;
      state.writing = false;
      state.writeLen = 0;
      state.writeCb = undefined;
      state.writeBatch = undefined;
      stream.writableLength -= size;
      if (error !== undefined && error !== null) {
        const handleError = (): void => {
          if (batch !== undefined) {
            for (let i = 0; i < batch.length; i++) batch[i]?.callback?.(error);
          } else {
            cb?.(error);
          }
          stream.destroy(error);
        };
        if (sync) {
          state.erroredPending = true;
          turn(handleError);
        } else {
          handleError();
        }
        return;
      }
      if (sync) {
        const needDrain =
          stream.writableNeedDrain &&
          stream.writableLength === 0 &&
          !stream.writableEnded;
        if (batch !== undefined) {
          for (let i = 0; i < batch.length; i++) {
            const entryCb = batch[i]?.callback;
            if (entryCb !== undefined)
              scheduleAfterWrite(stream, state, entryCb);
          }
          if (needDrain) scheduleAfterWrite(stream, state, undefined);
        } else if (cb !== undefined || needDrain) {
          scheduleAfterWrite(stream, state, cb);
        }
        return;
      }
      if (
        stream.writableNeedDrain &&
        stream.writableLength === 0 &&
        !stream.writableEnded
      ) {
        stream.writableNeedDrain = false;
        stream.emit("drain");
      }
      if (batch !== undefined) {
        for (let i = 0; i < batch.length; i++) batch[i]?.callback?.();
      } else {
        cb?.();
      }
      pumpWritable(stream, state);
    },
  };
  return state;
}

function getWritableState(stream: WritableBase): WritableState {
  const existing = stream._tintWritable;
  if (existing !== undefined && existing.owner === stream) return existing;
  return attachHidden(stream, "_tintWritable", createWritableState(stream, {}));
}

function initWritableFields(
  target: WritableBase,
  options: WritableOptions,
): void {
  const objectMode = options.objectMode === true;
  setOwnValue(target, "writableObjectMode", objectMode);
  setOwnValue(
    target,
    "writableHighWaterMark",
    waterMark(options.highWaterMark, getDefaultHighWaterMark(objectMode)),
  );
  target.writableLength = 0;
  target.writableNeedDrain = false;
  target.writableCorked = 0;
  target.endOnPipe = true;
  target.writableEnded = false;
  target.writableFinished = false;
  const state = attachHidden(
    target,
    "_tintWritable",
    createWritableState(target, options),
  );
  if (!isStreamConstructed(target))
    afterStreamConstructed(target, () => pumpWritable(target, state));
}

class WritableBase extends Stream {
  readonly writableHighWaterMark: number;
  readonly writableObjectMode: boolean;
  writableLength = 0;
  writableNeedDrain = false;
  writableCorked = 0;
  endOnPipe = true;
  writableEnded = false;
  writableFinished = false;
  _tintWritable?: WritableState | undefined;
  constructor(options: WritableOptions = {}) {
    super(options);
    this.writableObjectMode = options.objectMode === true;
    this.writableHighWaterMark = waterMark(
      options.highWaterMark,
      getDefaultHighWaterMark(this.writableObjectMode),
    );
    const state = attachHidden(
      this,
      "_tintWritable",
      createWritableState(this, options),
    );
    if (!isStreamConstructed(this))
      afterStreamConstructed(this, () => pumpWritable(this, state));
  }
  get writableAborted(): boolean {
    return this.destroyed && !this.writableFinished;
  }
  setDefaultEncoding(encoding: string): WritableBase {
    if (!Buffer.isEncoding(encoding))
      throw codedError(
        new TypeError("Unknown encoding: " + encoding),
        "ERR_UNKNOWN_ENCODING",
      );
    getWritableState(this).defaultEncoding = encoding;
    return this;
  }
  cork(): void {
    this.writableCorked++;
  }
  uncork(): void {
    if (this.writableCorked > 0) {
      this.writableCorked--;
      if (this.writableCorked === 0) pumpWritable(this, getWritableState(this));
    }
  }
  get writable(): boolean {
    return !this.destroyed && !this.writableEnded && this.errored === null;
  }
  get _writableState(): {
    readonly ended: boolean;
    readonly ending: boolean;
    readonly finished: boolean;
    readonly destroyed: boolean;
    readonly closed: boolean;
    readonly errored: unknown;
    readonly objectMode: boolean;
    readonly highWaterMark: number;
    readonly length: number;
  } {
    const self = this;
    return {
      get ended() {
        return self.writableEnded;
      },
      get ending() {
        return self.writableEnded;
      },
      get finished() {
        return self.writableFinished;
      },
      get destroyed() {
        return self.destroyed;
      },
      get closed() {
        return self.closed;
      },
      get errored() {
        return self.errored;
      },
      get objectMode() {
        return self.writableObjectMode;
      },
      get highWaterMark() {
        return self.writableHighWaterMark;
      },
      get length() {
        return self.writableLength;
      },
    };
  }
  _write(chunk: Chunk, encoding: string | undefined, done: Completion): void {
    const state = getWritableState(this);
    if (state.writeHook !== undefined) {
      state.writeHook.call(this, chunk, encoding, done);
      return;
    }
    const writev = resolveWritev(this, state);
    if (writev !== undefined) {
      writev.call(
        this,
        [{ chunk, encoding: encoding ?? state.defaultEncoding }],
        done,
      );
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
    const state = getWritableState(this);
    if (state.finalHook !== undefined) state.finalHook.call(this, done);
    else done();
  }
  write(
    chunk: Chunk,
    encoding?: string | Completion,
    callback?: Completion,
  ): boolean {
    const cb = typeof encoding === "function" ? encoding : callback;
    if (chunk === null)
      throw codedError(
        new TypeError("May not write null values to stream"),
        "ERR_STREAM_NULL_VALUES",
      );
    if (this.writableEnded) {
      const error = codedError(
        new Error("write after end"),
        "ERR_STREAM_WRITE_AFTER_END",
      );
      turn(() => {
        cb?.(error);
        if (!this.destroyed) {
          this.destroy(error);
        } else {
          this.emit("error", error);
        }
      });
      return false;
    }
    if (this.destroyed) {
      const error = codedError(
        new Error("Cannot call write after a stream was destroyed"),
        "ERR_STREAM_DESTROYED",
      );
      turn(() => {
        cb?.(error);
      });
      return false;
    }
    const state = getWritableState(this);
    let value: Chunk;
    let size: number;
    let entryEncoding: string | undefined;
    if (this.writableObjectMode) {
      value = chunk;
      size = 1;
      entryEncoding = typeof encoding === "string" ? encoding : undefined;
    } else if (typeof chunk === "string") {
      const selectedEncoding =
        typeof encoding === "string" ? encoding : state.defaultEncoding;
      if (!state.decodeStrings) {
        value = chunk;
        size = Buffer.byteLength(chunk, selectedEncoding);
        entryEncoding = selectedEncoding;
      } else {
        const bytes = Buffer.from(chunk, selectedEncoding);
        value = bytes;
        size = bytes.length;
        entryEncoding = "buffer";
      }
    } else if (Buffer.isBuffer(chunk)) {
      value = chunk;
      size = chunk.length;
      entryEncoding = "buffer";
    } else if (chunk instanceof Uint8Array) {
      const bytes = Buffer.from(
        chunk.buffer,
        chunk.byteOffset,
        chunk.byteLength,
      );
      value = bytes;
      size = bytes.length;
      entryEncoding = "buffer";
    } else {
      throw invalidArgument("chunk", "a string or Uint8Array", chunk);
    }
    this.writableLength += size;
    const room = this.writableLength < this.writableHighWaterMark;
    if (
      isStreamConstructed(state.ownerStream) &&
      !state.writing &&
      !state.bufferProcessing &&
      !state.finalizing &&
      !state.erroredPending &&
      this.writableCorked === 0 &&
      state.pendingHead === state.pending.length
    ) {
      doWriteSingle(this, state, value, entryEncoding, size, cb);
      if (!state.writing && state.pendingHead < state.pending.length)
        pumpWritable(this, state);
    } else {
      state.pending.push({
        value,
        encoding: entryEncoding,
        size,
        callback: cb,
      });
      pumpWritable(this, state);
    }
    const accepted = room || this.writableLength === 0;
    if (!accepted && !this.destroyed) this.writableNeedDrain = true;
    return accepted && !this.destroyed;
  }
  end(
    chunk?: Chunk,
    encoding?: string | Completion,
    callback?: Completion,
  ): WritableBase {
    let cb = typeof encoding === "function" ? encoding : callback;
    if (typeof chunk === "function") {
      const fn = chunk;
      cb = (error): void => {
        fn(error);
      };
    } else if (chunk !== undefined && chunk !== null)
      this.write(chunk, typeof encoding === "string" ? encoding : undefined);
    const state = getWritableState(this);
    if (cb !== undefined) {
      const done = cb;
      if (this.writableFinished) {
        const error = codedError(
          new Error("Cannot call end after a stream was finished"),
          "ERR_STREAM_ALREADY_FINISHED",
        );
        turn(() => done(error));
      } else if (!this.destroyed) {
        state.ending.push(done);
      }
    }
    this.writableEnded = true;
    this.writableCorked = 0;
    pumpWritable(this, state);
    return this;
  }
  override destroy(error?: Error | null): WritableBase {
    const state = getWritableState(this);
    if (!this.destroyed) {
      const activeBatch = state.writing ? state.writeBatch : undefined;
      const activeCb = state.writing ? state.writeCb : undefined;
      state.writing = false;
      state.writeLen = 0;
      state.writeCb = undefined;
      state.writeBatch = undefined;
      const pending = pendingDrainAll(state);
      const ending = state.ending.splice(0);
      this.writableLength = 0;
      this.writableNeedDrain = false;
      this.writableCorked = 0;
      const cause =
        error ??
        codedError(new Error("Stream was destroyed"), "ERR_STREAM_DESTROYED");
      if (
        activeBatch !== undefined ||
        activeCb !== undefined ||
        pending.length > 0 ||
        ending.length > 0
      )
        turn(() => {
          if (activeBatch !== undefined) {
            for (let i = 0; i < activeBatch.length; i++)
              activeBatch[i]?.callback?.(cause);
          } else {
            activeCb?.(cause);
          }
          for (let i = 0; i < pending.length; i++)
            pending[i]?.callback?.(cause);
          for (let i = 0; i < ending.length; i++) ending[i]?.(cause);
        });
    }
    super.destroy(error);
    return this;
  }
  static fromWeb(
    writableStream: unknown,
    options: WritableOptions = {},
  ): WritableBase {
    const obj = optionObject(writableStream);
    const getWriter = optionFn(obj, "getWriter");
    if (getWriter === undefined)
      throw invalidArgument(
        "writableStream",
        "an instance of WritableStream",
        writableStream,
      );
    const writer: unknown = Reflect.apply(getWriter, writableStream, []);
    const writerObj = optionObject(writer);
    const writeFn = optionFn(writerObj, "write");
    const closeFn = optionFn(writerObj, "close");
    const abortFn = optionFn(writerObj, "abort");
    return new Writable({
      ...options,
      write(chunk, _encoding, done): void {
        if (writeFn === undefined) {
          done();
          return;
        }
        const ready: unknown =
          writerObj !== undefined ? Reflect.get(writerObj, "ready") : undefined;
        const doWrite = (): unknown => Reflect.apply(writeFn, writer, [chunk]);
        const promise = isThenable(ready)
          ? ready.then(() => doWrite())
          : Promise.resolve().then(() => doWrite());
        void promise.then(
          () => done(),
          (error: unknown) => done(failure(error)),
        );
      },
      final(done): void {
        if (closeFn === undefined) {
          done();
          return;
        }
        void Promise.resolve()
          .then(() => Reflect.apply(closeFn, writer, []))
          .then(
            () => done(),
            (error: unknown) => done(failure(error)),
          );
      },
      destroy(error, done): void {
        if (abortFn === undefined) {
          done(error);
          return;
        }
        void Promise.resolve()
          .then(() => Reflect.apply(abortFn, writer, [error]))
          .then(
            () => done(error),
            () => done(error),
          );
      },
    });
  }
  static toWeb(streamWritable: Writable | Duplex): WebWritableStream<unknown> {
    if (!(streamWritable instanceof Writable))
      throw invalidArgument(
        "streamWritable",
        "an instance of Writable",
        streamWritable,
      );
    return new WebWritableStream<unknown>({
      write(chunk): Promise<void> {
        return new Promise<void>((resolve, reject) => {
          if (streamWritable.destroyed) {
            reject(
              streamWritable.errored ??
                codedError(
                  new Error("Stream was destroyed"),
                  "ERR_STREAM_DESTROYED",
                ),
            );
            return;
          }
          let settled = false;
          const onError = (err: unknown): void => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(failure(err));
          };
          const onDrain = (): void => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve();
          };
          const onClose = (): void => {
            if (settled) return;
            settled = true;
            cleanup();
            if (streamWritable.errored !== null) reject(streamWritable.errored);
            else resolve();
          };
          const cleanup = (): void => {
            streamWritable.off("error", onError);
            streamWritable.off("drain", onDrain);
            streamWritable.off("close", onClose);
          };
          streamWritable.once("error", onError);
          streamWritable.once("close", onClose);
          const ok = streamWritable.write(chunk, (err) => {
            if (err !== undefined && err !== null) {
              onError(err);
              return;
            }
            if (ok && !settled) {
              settled = true;
              cleanup();
              resolve();
            }
          });
          if (!ok && !settled) streamWritable.once("drain", onDrain);
        });
      },
      close(): Promise<void> {
        return new Promise<void>((resolve, reject) => {
          if (streamWritable.writableFinished) {
            resolve();
            return;
          }
          if (streamWritable.destroyed) {
            reject(streamWritable.errored ?? premature());
            return;
          }
          let settled = false;
          const finish = (err?: Error | null): void => {
            if (settled) return;
            settled = true;
            streamWritable.off("finish", onFinish);
            streamWritable.off("error", onError);
            streamWritable.off("close", onClose);
            if (err !== undefined && err !== null) reject(err);
            else resolve();
          };
          const onFinish = (): void => finish();
          const onError = (err: unknown): void => finish(failure(err));
          const onClose = (): void =>
            finish(
              streamWritable.errored ??
                (streamWritable.writableFinished ? undefined : premature()),
            );
          streamWritable.once("finish", onFinish);
          streamWritable.once("error", onError);
          streamWritable.once("close", onClose);
          streamWritable.end();
        });
      },
      abort(reason): Promise<void> {
        if (!streamWritable.destroyed)
          streamWritable.destroy(
            reason !== undefined ? failure(reason) : undefined,
          );
        return Promise.resolve();
      },
    });
  }
}
Object.defineProperty(WritableBase, "name", {
  value: "Writable",
  configurable: true,
});
makePrototypeEnumerable(WritableBase.prototype);

export type Writable = WritableBase;
export const Writable: typeof WritableBase = new Proxy(WritableBase, {
  apply(_target, thisArg, argList): WritableBase | undefined {
    const options = readWritableOptions(argList[0]);
    if (!(thisArg instanceof WritableBase)) return new WritableBase(options);
    Reflect.apply(Stream, thisArg, [options]);
    initWritableFields(thisArg, options);
    return undefined;
  },
});

export interface ReadableOptions extends StreamOptions {
  readonly encoding?: string | null | undefined;
  readonly preserveStrings?: boolean | undefined;
  readonly read?: ((size: number) => void) | undefined;
}
type WritableStream = Writable | Duplex;
interface Pipe {
  readonly destination: WritableStream;
  readonly remove: () => void;
}

interface ReadableState {
  readonly owner: object;
  readonly readHook: ReadableOptions["read"];
  readonly preserveStrings: boolean;
  readonly buffer: (Buffered | undefined)[];
  bufferHead: number;
  readonly change: StreamChange;
  ended: boolean;
  endEmitted: boolean;
  reading: boolean;
  pendingRead: boolean;
  sync: boolean;
  needReadable: boolean;
  emittedReadable: boolean;
  readableListening: boolean;
  resumeScheduled: boolean;
  readingMore: boolean;
  didRead: boolean;
  disturbed: boolean;
  encoding: string | null;
  readonly pipes: Pipe[];
  readonly blocked: Set<WritableStream>;
  decoder: StringDecoder | undefined;
}

function createReadableState(
  owner: object,
  options: ReadableOptions,
): ReadableState {
  return {
    owner,
    readHook: options.read,
    preserveStrings: options.preserveStrings === true,
    buffer: [],
    bufferHead: 0,
    change: new StreamChange(),
    ended: false,
    endEmitted: false,
    reading: false,
    pendingRead: false,
    sync: false,
    needReadable: false,
    emittedReadable: false,
    readableListening: false,
    resumeScheduled: false,
    readingMore: false,
    didRead: false,
    disturbed: false,
    encoding: null,
    pipes: [],
    blocked: new Set<WritableStream>(),
    decoder: undefined,
  };
}

function getReadableState<T>(stream: ReadableBase<T>): ReadableState {
  const existing = stream._tintReadable;
  if (existing !== undefined && existing.owner === stream) return existing;
  return attachHidden(stream, "_tintReadable", createReadableState(stream, {}));
}

function bufferCount(state: ReadableState): number {
  return state.buffer.length - state.bufferHead;
}
function bufferFirst(state: ReadableState): Buffered | undefined {
  return state.bufferHead < state.buffer.length
    ? state.buffer[state.bufferHead]
    : undefined;
}
function bufferShift(state: ReadableState): Buffered | undefined {
  if (state.bufferHead >= state.buffer.length) return undefined;
  const item = state.buffer[state.bufferHead];
  state.buffer[state.bufferHead] = undefined;
  state.bufferHead++;
  if (state.bufferHead >= state.buffer.length) {
    state.buffer.length = 0;
    state.bufferHead = 0;
  } else if (
    state.bufferHead >= 64 &&
    state.bufferHead * 2 >= state.buffer.length
  ) {
    state.buffer.splice(0, state.bufferHead);
    state.bufferHead = 0;
  }
  return item;
}

function requestReadable<T>(
  stream: ReadableBase<T>,
  state: ReadableState,
): void {
  if (state.reading || state.ended || stream.destroyed) return;
  if (!isStreamConstructed(stream)) {
    state.pendingRead = true;
    return;
  }
  state.reading = true;
  state.sync = true;
  try {
    if (
      state.readHook !== undefined &&
      stream._read === ReadableBase.prototype._read
    ) {
      state.readHook.call(stream, stream.readableHighWaterMark);
    } else {
      stream._read(stream.readableHighWaterMark);
    }
  } catch (error) {
    stream.destroy(failure(error));
  } finally {
    state.sync = false;
  }
}

function emitReadable<T>(stream: ReadableBase<T>, state: ReadableState): void {
  state.needReadable = false;
  if (!state.emittedReadable) {
    state.emittedReadable = true;
    turn(() => emitReadableNow(stream, state));
  }
}

function emitReadableNow<T>(
  stream: ReadableBase<T>,
  state: ReadableState,
): void {
  state.emittedReadable = false;
  if (stream.destroyed) return;
  if (state.readableListening) {
    state.needReadable = false;
    stream.emit("readable");
    if (stream.destroyed) return;
  }
  state.needReadable =
    !stream.readableFlowing &&
    !state.ended &&
    stream.readableLength <= stream.readableHighWaterMark;
  if (stream.readableFlowing === true) flowReadable(stream);
  else if (
    state.readableListening &&
    stream.readableLength === 0 &&
    state.ended
  )
    endReadable(stream, state);
}

function maybeReadMore<T>(stream: ReadableBase<T>, state: ReadableState): void {
  if (state.readingMore || stream.destroyed || state.ended) return;
  state.readingMore = true;
  turn(() => {
    state.readingMore = false;
    while (
      !stream.destroyed &&
      !state.reading &&
      !state.ended &&
      (stream.readableFlowing !== false || state.readableListening) &&
      (stream.readableLength < stream.readableHighWaterMark ||
        (stream.readableFlowing === true && stream.readableLength === 0))
    ) {
      const before = stream.readableLength;
      stream.read(0);
      if (before === stream.readableLength) break;
    }
  });
}

function endReadable<T>(stream: ReadableBase<T>, state: ReadableState): void {
  if (state.endEmitted) return;
  state.endEmitted = true;
  turn(() => {
    if (stream.destroyed || stream.readableEnded) return;
    if (stream.readableLength > 0) {
      state.endEmitted = false;
      return;
    }
    stream.readableEnded = true;
    stream.emit("end");
    state.change.notify();
    if (
      stream.autoDestroy &&
      (!(stream instanceof Duplex) || stream.writableFinished)
    )
      stream.destroy();
  });
}

function onEofChunk<T>(stream: ReadableBase<T>, state: ReadableState): void {
  if (state.ended) return;
  const tail = state.decoder?.end() ?? "";
  if (tail.length > 0) {
    state.buffer.push({ value: tail, size: tail.length });
    stream.readableLength += tail.length;
  }
  state.ended = true;
  if (state.sync) {
    if (state.needReadable || state.readableListening)
      emitReadable(stream, state);
  } else {
    state.needReadable = false;
    if (stream.readableFlowing === true) {
      if (stream.readableLength === 0) endReadable(stream, state);
      else scheduleFlow(stream, state);
    } else if (state.readableListening) {
      emitReadable(stream, state);
    }
  }
  state.change.notify();
}

function howMuchToRead<T>(
  stream: ReadableBase<T>,
  state: ReadableState,
  n: number,
): number {
  if (n <= 0 || (stream.readableLength === 0 && state.ended)) return 0;
  if (stream.readableObjectMode) return 1;
  if (Number.isNaN(n)) {
    if (state.decoder !== undefined || state.preserveStrings)
      return stream.readableLength;
    const first = bufferFirst(state);
    return first !== undefined ? first.size : 0;
  }
  if (n <= stream.readableLength) return n;
  return state.ended ? stream.readableLength : 0;
}

function fromList<T>(
  stream: ReadableBase<T>,
  state: ReadableState,
  n: number,
): unknown {
  const count = bufferCount(state);
  if (count === 0) return null;
  if (stream.readableObjectMode) {
    const item = bufferShift(state);
    return item === undefined ? null : item.value;
  }
  const first = bufferFirst(state);
  if (first === undefined) return null;
  if (typeof first.value === "string") {
    if (n === first.size) {
      bufferShift(state);
      return first.value;
    }
    if (n < first.size) {
      const head = first.value.slice(0, n);
      const rest = first.value.slice(n);
      state.buffer[state.bufferHead] = { value: rest, size: rest.length };
      return head;
    }
    let result = "";
    let remaining = n;
    while (remaining > 0) {
      const entry = bufferFirst(state);
      if (entry === undefined) break;
      const text =
        typeof entry.value === "string" ? entry.value : String(entry.value);
      if (text.length <= remaining) {
        bufferShift(state);
        result += text;
        remaining -= text.length;
      } else {
        result += text.slice(0, remaining);
        const rest = text.slice(remaining);
        state.buffer[state.bufferHead] = { value: rest, size: rest.length };
        remaining = 0;
      }
    }
    return result;
  }
  if (first.value instanceof Uint8Array) {
    if (n === first.size) {
      bufferShift(state);
      return first.value;
    }
    if (n < first.size) {
      const head = first.value.subarray(0, n);
      const rest = first.value.subarray(n);
      state.buffer[state.bufferHead] = { value: rest, size: rest.length };
      return head;
    }
    const out = Buffer.alloc(n);
    let offset = 0;
    while (offset < n) {
      const entry = bufferFirst(state);
      if (entry === undefined || !(entry.value instanceof Uint8Array)) break;
      const bytes = entry.value;
      const needed = n - offset;
      if (bytes.length <= needed) {
        bufferShift(state);
        out.set(bytes, offset);
        offset += bytes.length;
      } else {
        out.set(bytes.subarray(0, needed), offset);
        const rest = bytes.subarray(needed);
        state.buffer[state.bufferHead] = { value: rest, size: rest.length };
        offset = n;
      }
    }
    return offset === n ? out : out.subarray(0, offset);
  }
  const fallback = bufferShift(state);
  return fallback === undefined ? null : fallback.value;
}

function flowReadable<T>(stream: ReadableBase<T>): void {
  while (
    stream.readableFlowing === true &&
    !stream.destroyed &&
    stream.read() !== null
  ) {
    // Drains via read(), which emits "data".
  }
}

function scheduleFlow<T>(stream: ReadableBase<T>, state: ReadableState): void {
  if (state.resumeScheduled || stream.destroyed) return;
  state.resumeScheduled = true;
  turn(() => {
    state.resumeScheduled = false;
    if (stream.destroyed) return;
    if (stream.readableFlowing === true) {
      if (!state.reading) stream.read(0);
      flowReadable(stream);
    }
  });
}

function afterAddReadableListener<T>(
  stream: ReadableBase<T>,
  state: ReadableState,
  name: string | symbol,
): void {
  if (name === "data") {
    state.disturbed = true;
    if (stream.readableFlowing !== false) stream.resume();
  } else if (name === "readable") {
    state.readableListening = true;
    stream.readableFlowing = false;
    state.emittedReadable = false;
    state.needReadable = true;
    if (stream.readableLength > 0 || state.ended) emitReadable(stream, state);
    else if (!state.reading)
      turn(() => {
        if (!stream.destroyed) stream.read(0);
      });
  }
}

function updateReadableListening<T>(
  stream: ReadableBase<T>,
  state: ReadableState,
): void {
  if (stream.destroyed) return;
  state.readableListening = stream.listenerCount("readable") > 0;
  if (stream.listenerCount("data") > 0 && !state.readableListening)
    stream.resume();
  else if (!state.readableListening && stream.readableFlowing === false)
    stream.readableFlowing = null;
}

function initReadableFields<T>(
  target: ReadableBase<T>,
  options: ReadableOptions,
): void {
  const objectMode = options.objectMode === true;
  setOwnValue(target, "readableObjectMode", objectMode);
  target.readableHighWaterMark = waterMark(
    options.highWaterMark,
    getDefaultHighWaterMark(objectMode),
  );
  target.readableLength = 0;
  target.readableEnded = false;
  target.readableFlowing = null;
  const state = attachHidden(
    target,
    "_tintReadable",
    createReadableState(target, options),
  );
  if (options.encoding !== undefined && options.encoding !== null) {
    if (options.preserveStrings === true)
      state.encoding = options.encoding.toLowerCase();
    else target.setEncoding(options.encoding);
  }
  if (!isStreamConstructed(target)) {
    afterStreamConstructed(target, () => {
      if (target.destroyed) return;
      if (
        state.pendingRead ||
        target.readableFlowing === true ||
        state.readableListening
      ) {
        state.pendingRead = false;
        if (target.readableFlowing === true) scheduleFlow(target, state);
        else target.read(0);
      }
    });
  }
}

function readIteratorResult(
  raw: unknown,
): { readonly done: boolean; readonly value: unknown } | undefined {
  if (raw === null || raw === undefined || typeof raw !== "object")
    return undefined;
  return {
    done: Boolean(Reflect.get(raw, "done")),
    value: Reflect.get(raw, "value"),
  };
}

export interface ArrayOptions {
  readonly concurrency?: number | undefined;
  readonly highWaterMark?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}
interface ParsedIteratorOptions {
  readonly concurrency: number;
  readonly highWaterMark: number;
  readonly signal: AbortSignal | undefined;
}
function parseIteratorOptions(raw: unknown): ParsedIteratorOptions {
  if (raw === undefined || raw === null)
    return { concurrency: 1, highWaterMark: 1, signal: undefined };
  if (typeof raw !== "object")
    throw invalidArgument("options", "an object", raw);
  const rawConcurrency: unknown = Reflect.get(raw, "concurrency");
  let concurrency = 1;
  if (rawConcurrency !== undefined) {
    if (typeof rawConcurrency !== "number")
      throw invalidArgument(
        "options.concurrency",
        "of type number",
        rawConcurrency,
      );
    if (!Number.isSafeInteger(rawConcurrency) || rawConcurrency < 1)
      throw outOfRange(
        "options.concurrency",
        ">= 1 and <= 2^53 - 1",
        rawConcurrency,
      );
    concurrency = rawConcurrency;
  }
  const rawHwm: unknown = Reflect.get(raw, "highWaterMark");
  let highWaterMark = concurrency * 2 - 1;
  if (rawHwm !== undefined) {
    if (typeof rawHwm !== "number")
      throw invalidArgument("options.highWaterMark", "of type number", rawHwm);
    if (!Number.isSafeInteger(rawHwm) || rawHwm < 1)
      throw outOfRange("options.highWaterMark", ">= 1", rawHwm);
    highWaterMark = rawHwm;
  }
  const rawSignal: unknown = Reflect.get(raw, "signal");
  if (rawSignal !== undefined && !(rawSignal instanceof AbortSignal))
    throw invalidArgument(
      "options.signal",
      "an instance of AbortSignal",
      rawSignal,
    );
  return { concurrency, highWaterMark, signal: rawSignal };
}
function validateLimit(limit: unknown): number {
  if (typeof limit !== "number")
    throw invalidArgument("limit", "of type number", limit);
  if (Number.isNaN(limit) || limit < 0)
    throw outOfRange("limit", ">= 0", limit);
  return Math.floor(limit);
}
function createLazyOperatorReadable(
  source: ReadableBase,
  generatorFactory: (signal: AbortSignal) => AsyncIterable<unknown>,
  options: ParsedIteratorOptions,
): ReadableBase {
  const controller = new AbortController();
  const signal = controller.signal;
  let extSub: Record<symbol, () => void> | undefined;
  const externalSignal = options.signal;
  if (externalSignal !== undefined) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason);
    else
      extSub = addAbortListener(externalSignal, () => {
        controller.abort(externalSignal.reason);
        if (!out.destroyed) out.destroy(abortError(externalSignal.reason));
      });
  }
  const iterable = generatorFactory(signal);
  const iterMethod: unknown = Reflect.get(iterable, Symbol.asyncIterator);
  const iterator: unknown =
    typeof iterMethod === "function"
      ? Reflect.apply(iterMethod, iterable, [])
      : undefined;
  const nextFn = optionFn(optionObject(iterator), "next");
  let reading = false;
  let ended = false;
  const out = new Readable({
    objectMode: true,
    highWaterMark: options.highWaterMark,
    read(): void {
      if (reading || ended || out.destroyed) return;
      if (signal.aborted) {
        out.destroy(abortError(signal.reason));
        return;
      }
      if (nextFn === undefined) {
        ended = true;
        out.push(null);
        return;
      }
      reading = true;
      void (async (): Promise<void> => {
        try {
          for (;;) {
            if (out.destroyed) return;
            if (signal.aborted) {
              out.destroy(abortError(signal.reason));
              return;
            }
            const raw: unknown = await Reflect.apply(nextFn, iterator, []);
            if (out.destroyed) return;
            const step = readIteratorResult(raw);
            if (step === undefined || step.done) {
              ended = true;
              extSub?.[Symbol.dispose]?.();
              out.push(null);
              return;
            }
            if (!out.push(step.value)) return;
          }
        } catch (err) {
          extSub?.[Symbol.dispose]?.();
          out.destroy(failure(err));
        } finally {
          reading = false;
        }
      })();
    },
    destroy(error, done): void {
      extSub?.[Symbol.dispose]?.();
      if (!signal.aborted) controller.abort(error ?? undefined);
      if (!ended) {
        ended = true;
        const retFn = optionFn(optionObject(iterator), "return");
        if (retFn !== undefined) {
          void Promise.resolve()
            .then(() => Reflect.apply(retFn, iterator, []))
            .then(
              () => {
                if (!source.destroyed) source.destroy(error ?? undefined);
                done(error);
              },
              (err: unknown) => {
                if (!source.destroyed) source.destroy(failure(err));
                done(failure(err));
              },
            );
          return;
        }
      }
      if (!source.destroyed) source.destroy(error ?? undefined);
      done(error);
    },
  });
  if (externalSignal !== undefined && externalSignal.aborted)
    turn(() => out.destroy(abortError(externalSignal.reason)));
  return out;
}

class ReadableBase<T = unknown> extends Stream {
  readableHighWaterMark: number;
  readonly readableObjectMode: boolean;
  readableLength = 0;
  readableEnded = false;
  readableFlowing: boolean | null = null;
  _tintReadable?: ReadableState | undefined;
  constructor(options: ReadableOptions = {}) {
    super(options);
    this.readableObjectMode = options.objectMode === true;
    this.readableHighWaterMark = waterMark(
      options.highWaterMark,
      getDefaultHighWaterMark(this.readableObjectMode),
    );
    const state = attachHidden(
      this,
      "_tintReadable",
      createReadableState(this, options),
    );
    if (options.encoding !== undefined && options.encoding !== null) {
      if (options.preserveStrings === true)
        state.encoding = options.encoding.toLowerCase();
      else this.setEncoding(options.encoding);
    }
    if (!isStreamConstructed(this)) {
      afterStreamConstructed(this, () => {
        if (this.destroyed) return;
        if (
          state.pendingRead ||
          this.readableFlowing === true ||
          state.readableListening
        ) {
          state.pendingRead = false;
          if (this.readableFlowing === true) scheduleFlow(this, state);
          else this.read(0);
        }
      });
    }
  }
  get readable(): boolean {
    return !this.destroyed && !this.readableEnded;
  }
  get _readableState(): {
    readonly ended: boolean;
    readonly endEmitted: boolean;
    readonly destroyed: boolean;
    readonly closed: boolean;
    readonly errored: unknown;
    readonly objectMode: boolean;
    readonly highWaterMark: number;
    readonly flowing: boolean | null;
    readonly length: number;
  } {
    const self = this;
    return {
      get ended() {
        return self.readableEnded;
      },
      get endEmitted() {
        return self.readableEnded;
      },
      get destroyed() {
        return self.destroyed;
      },
      get closed() {
        return self.closed;
      },
      get errored() {
        return self.errored;
      },
      get objectMode() {
        return self.readableObjectMode;
      },
      get highWaterMark() {
        return self.readableHighWaterMark;
      },
      get flowing() {
        return self.readableFlowing;
      },
      get length() {
        return self.readableLength;
      },
    };
  }
  get readableEncoding(): string | null {
    return getReadableState(this).encoding;
  }
  get readableDidRead(): boolean {
    return getReadableState(this).didRead;
  }
  get readableAborted(): boolean {
    return this.destroyed && !this.readableEnded;
  }
  _read(size: number): void {
    const state = getReadableState(this);
    if (state.readHook !== undefined) state.readHook.call(this, size);
    else
      this.destroy(
        codedError(
          new Error("_read() is not implemented"),
          "ERR_METHOD_NOT_IMPLEMENTED",
        ),
      );
  }
  setEncoding(encoding: string): ReadableBase<T> {
    const state = getReadableState(this);
    const decoder = new StringDecoder(encoding);
    state.decoder = decoder;
    state.encoding = encoding.toLowerCase();
    const data: Buffered[] = [];
    let length = 0;
    for (let index = state.bufferHead; index < state.buffer.length; index++) {
      const item = state.buffer[index];
      if (item === undefined) continue;
      const value = item.value;
      const text =
        value instanceof Uint8Array ? decoder.write(value) : String(value);
      if (text.length > 0) data.push({ value: text, size: text.length });
      length += text.length;
    }
    state.buffer.length = 0;
    state.bufferHead = 0;
    for (const entry of data) state.buffer.push(entry);
    this.readableLength = length;
    return this;
  }
  unshift(chunk: T | null | undefined, encoding: string = "utf8"): void {
    if (chunk === undefined || this.destroyed) return;
    const state = getReadableState(this);
    if (chunk === null) {
      onEofChunk(this, state);
      return;
    }
    if (state.endEmitted) {
      const err = codedError(
        new Error("stream.unshift() after end event"),
        "ERR_STREAM_UNSHIFT_AFTER_END_EVENT",
      );
      if (this.autoDestroy) this.destroy(err);
      else {
        this.errored = err;
        turn(() => this.emit("error", err));
      }
      return;
    }
    let item: Buffered;
    if (this.readableObjectMode) {
      item = { value: chunk, size: 1 };
    } else if (typeof chunk === "string") {
      if (chunk.length === 0) return;
      if (state.preserveStrings) {
        item = { value: chunk, size: chunk.length };
      } else {
        const bytes = Buffer.from(chunk, encoding);
        item = { value: bytes, size: bytes.length };
      }
    } else if (chunk instanceof Uint8Array) {
      if (chunk.length === 0) return;
      const view: Uint8Array = chunk;
      const bytes = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(view.buffer, view.byteOffset, view.byteLength);
      item = { value: bytes, size: bytes.length };
    } else {
      this.destroy(invalidArgument("chunk", "a string or Uint8Array", chunk));
      return;
    }
    const decoder = state.decoder;
    if (decoder !== undefined && item.value instanceof Uint8Array) {
      const text = decoder.write(item.value);
      if (text.length === 0) return;
      item = { value: text, size: text.length };
    }
    if (state.bufferHead > 0) {
      state.bufferHead--;
      state.buffer[state.bufferHead] = item;
    } else {
      state.buffer.unshift(item);
    }
    this.readableLength += item.size;
    state.reading = false;
    if (state.needReadable) emitReadable(this, state);
    state.change.notify();
  }
  push(chunk: T | null | undefined, encoding: string = "utf8"): boolean {
    if (this.destroyed) return false;
    const state = getReadableState(this);
    state.reading = false;
    if (chunk === null) {
      onEofChunk(this, state);
      return false;
    }
    if (chunk === undefined) {
      return !state.ended && this.readableLength < this.readableHighWaterMark;
    }
    let item: Buffered;
    if (this.readableObjectMode) {
      if (state.ended) {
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
          if (!state.ended) maybeReadMore(this, state);
          return (
            !state.ended && this.readableLength < this.readableHighWaterMark
          );
        }
        if (state.ended) {
          this.destroy(
            codedError(
              new Error("stream.push() after EOF"),
              "ERR_STREAM_PUSH_AFTER_EOF",
            ),
          );
          return false;
        }
        if (state.preserveStrings) {
          item = { value: chunk, size: chunk.length };
        } else {
          const bytes = Buffer.from(chunk, encoding);
          item = { value: bytes, size: bytes.length };
        }
      } else if (chunk instanceof Uint8Array) {
        if (chunk.length === 0) {
          if (!state.ended) maybeReadMore(this, state);
          return (
            !state.ended && this.readableLength < this.readableHighWaterMark
          );
        }
        if (state.ended) {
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
    const decoder = state.decoder;
    if (decoder !== undefined && item.value instanceof Uint8Array) {
      const text = decoder.write(item.value);
      if (text.length === 0) {
        maybeReadMore(this, state);
        return !state.ended && this.readableLength < this.readableHighWaterMark;
      }
      item = { value: text, size: text.length };
    }
    if (
      this.readableFlowing === true &&
      this.readableLength === 0 &&
      !state.sync
    ) {
      state.didRead = true;
      state.disturbed = true;
      this.emit("data", item.value);
      if (this.destroyed) return false;
      if (this.readableFlowing === true) this.read(0);
    } else {
      state.buffer.push(item);
      this.readableLength += item.size;
      if (state.needReadable) emitReadable(this, state);
      else if (this.readableFlowing === true && !state.sync)
        scheduleFlow(this, state);
    }
    state.change.notify();
    if (
      !state.ended &&
      this.readableLength < this.readableHighWaterMark &&
      (this.readableFlowing !== false || state.readableListening)
    )
      maybeReadMore(this, state);
    return !state.ended && this.readableLength < this.readableHighWaterMark;
  }
  read(size?: number): unknown {
    if (this.destroyed) return null;
    const state = getReadableState(this);
    let n: number;
    if (size === undefined || size === null) {
      n = NaN;
    } else {
      if (typeof size === "number")
        n = Number.isFinite(size) ? Math.trunc(size) : NaN;
      else n = Number.parseInt(String(size), 10);
      if (n > this.readableHighWaterMark)
        this.readableHighWaterMark = computeNewHighWaterMark(n);
    }
    const nOrig = n;
    if (n !== 0) state.emittedReadable = false;
    if (
      n === 0 &&
      state.needReadable &&
      (this.readableHighWaterMark !== 0
        ? this.readableLength >= this.readableHighWaterMark
        : this.readableLength > 0 || state.ended)
    ) {
      if (this.readableLength === 0 && state.ended) endReadable(this, state);
      else emitReadable(this, state);
      return null;
    }
    n = howMuchToRead(this, state, n);
    if (n === 0 && state.ended) {
      if (bufferCount(state) === 0) endReadable(this, state);
      return null;
    }
    let doRead = state.needReadable;
    if (
      this.readableLength === 0 ||
      this.readableLength - n < this.readableHighWaterMark
    )
      doRead = true;
    if (state.ended || state.reading || this.destroyed) doRead = false;
    else if (doRead) {
      requestReadable(this, state);
      if (this.readableLength > 0) n = howMuchToRead(this, state, nOrig);
    }
    const ret = n > 0 ? fromList(this, state, n) : null;
    if (ret === null) {
      state.needReadable = this.readableLength <= this.readableHighWaterMark;
      n = 0;
    } else {
      this.readableLength -= n;
    }
    if (this.readableLength === 0) {
      if (!state.ended) state.needReadable = true;
      if (nOrig !== n && state.ended) endReadable(this, state);
    }
    if (ret !== null && !this.destroyed) {
      state.didRead = true;
      state.disturbed = true;
      this.emit("data", ret);
    }
    return ret;
  }
  override on(name: string | symbol, listener: Listener): ReadableBase<T> {
    super.on(name, listener);
    afterAddReadableListener(this, getReadableState(this), name);
    return this;
  }
  override addListener(
    name: string | symbol,
    listener: Listener,
  ): ReadableBase<T> {
    return this.on(name, listener);
  }
  _resetFlow(): void {
    this.readableFlowing = null;
    getReadableState(this).reading = false;
  }
  override removeListener(
    name: string | symbol,
    listener: Listener,
  ): ReadableBase<T> {
    super.removeListener(name, listener);
    if (name === "readable") {
      const state = getReadableState(this);
      turn(() => updateReadableListening(this, state));
    }
    return this;
  }
  override off(name: string | symbol, listener: Listener): ReadableBase<T> {
    return this.removeListener(name, listener);
  }
  override removeAllListeners(name?: string | symbol): ReadableBase<T> {
    if (arguments.length === 0) super.removeAllListeners();
    else super.removeAllListeners(name);
    if (arguments.length === 0 || name === "readable") {
      const state = getReadableState(this);
      turn(() => updateReadableListening(this, state));
    }
    return this;
  }
  pause(): ReadableBase<T> {
    if (this.readableFlowing !== false) {
      this.readableFlowing = false;
      this.emit("pause");
    }
    return this;
  }
  resume(): ReadableBase<T> {
    const state = getReadableState(this);
    state.disturbed = true;
    if (this.readableFlowing !== true) {
      this.readableFlowing = true;
      turn(() => {
        if (!this.destroyed && this.readableFlowing === true)
          this.emit("resume");
      });
    }
    scheduleFlow(this, state);
    return this;
  }
  isPaused(): boolean {
    return this.readableFlowing === false;
  }
  pipe<W extends WritableStream>(
    destination: W,
    options?: { readonly end?: boolean },
  ): W {
    const state = getReadableState(this);
    const data = (chunk: unknown): void => {
      if (
        !destination.write(chunk) &&
        state.pipes.some((entry) => entry?.destination === destination)
      ) {
        state.blocked.add(destination);
        this.pause();
      }
    };
    const drain = (): void => {
      state.blocked.delete(destination);
      if (state.blocked.size === 0 && state.pipes.length > 0) this.resume();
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
    state.pipes.push({
      destination,
      remove: (): void => {
        this.off("data", data);
        this.off("end", end);
        this.off("close", remove);
        destination.off("drain", drain);
        destination.off("close", remove);
        destination.off("finish", remove);
        destination.off("error", error);
        state.blocked.delete(destination);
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
  unpipe(destination?: WritableStream): ReadableBase<T> {
    const state = getReadableState(this);
    if (state.pipes.length === 0) return this;
    if (destination === undefined) {
      const pipes = state.pipes.splice(0);
      for (const pipe of pipes) {
        if (pipe === undefined) continue;
        pipe.remove();
        pipe.destination.emit("unpipe", this);
      }
      this.pause();
      return this;
    }
    let removed = false;
    for (const pipe of state.pipes.slice()) {
      if (pipe === undefined || destination !== pipe.destination) continue;
      const index = state.pipes.indexOf(pipe);
      if (index >= 0) state.pipes.splice(index, 1);
      pipe.remove();
      pipe.destination.emit("unpipe", this);
      removed = true;
    }
    if (removed) {
      if (state.pipes.length === 0) this.pause();
      else if (state.blocked.size === 0) this.resume();
    }
    return this;
  }
  override destroy(error?: Error | null): ReadableBase<T> {
    const state = getReadableState(this);
    super.destroy(error);
    state.buffer.length = 0;
    state.bufferHead = 0;
    this.readableLength = 0;
    state.change.notify();
    return this;
  }
  iterator(options?: {
    readonly destroyOnReturn?: boolean | undefined;
  }): AsyncIterableIterator<unknown> {
    const stream = this;
    const state = getReadableState(stream);
    state.disturbed = true;
    const destroyOnReturn = options?.destroyOnReturn !== false;
    let completed = false;
    let cleanedUp = false;
    const observe = (): void => state.change.notify();
    stream.on("error", observe);
    function cleanup(): void {
      if (cleanedUp) return;
      cleanedUp = true;
      if (!completed && destroyOnReturn && !stream.destroyed) stream.destroy();
      if (!stream.destroyed || stream.closed) stream.off("error", observe);
      else
        stream.once("close", () => {
          stream.off("error", observe);
        });
    }
    async function nextAsync(): Promise<IteratorResult<unknown>> {
      try {
        for (;;) {
          if (stream.errored !== null) {
            cleanup();
            throw stream.errored;
          }
          if (stream.readableEnded) {
            if (stream.destroyed && !stream.closed) {
              await new Promise<void>((resolve) => {
                if (stream.closed) resolve();
                else stream.once("close", () => resolve());
              });
              if (stream.errored !== null) {
                cleanup();
                throw stream.errored;
              }
            }
            completed = true;
            cleanup();
            return { value: undefined, done: true };
          }
          if (stream.destroyed) {
            cleanup();
            throw premature();
          }
          const chunk = stream.read();
          if (chunk !== null) return { value: chunk, done: false };
          if (!stream.destroyed && !stream.readableEnded)
            await state.change.wait();
        }
      } catch (error) {
        cleanup();
        throw error;
      }
    }
    const iterator: AsyncIterableIterator<unknown> = {
      [Symbol.asyncIterator](): AsyncIterableIterator<unknown> {
        return iterator;
      },
      next(): Promise<IteratorResult<unknown>> {
        if (cleanedUp) return Promise.resolve({ value: undefined, done: true });
        if (
          stream.errored === null &&
          !stream.readableEnded &&
          !stream.destroyed
        ) {
          const chunk = stream.read();
          if (chunk !== null)
            return Promise.resolve({ value: chunk, done: false });
        }
        return nextAsync();
      },
      return(): Promise<IteratorResult<unknown>> {
        cleanup();
        return Promise.resolve({ value: undefined, done: true });
      },
      throw(reason?: unknown): Promise<IteratorResult<unknown>> {
        cleanup();
        return Promise.reject(reason);
      },
    };
    return iterator;
  }
  [Symbol.asyncIterator](): AsyncIterableIterator<unknown> {
    return this.iterator();
  }
  wrap(oldStream: unknown): ReadableBase<T> {
    const target = optionObject(oldStream);
    const onFn = optionFn(target, "on");
    if (target === undefined || onFn === undefined)
      throw invalidArgument("stream", "an EventEmitter", oldStream);
    const pauseFn = optionFn(target, "pause");
    const resumeFn = optionFn(target, "resume");
    const destroyFn = optionFn(target, "destroy");
    let paused = false;
    const state = getReadableState(this);
    Reflect.apply(onFn, target, [
      "data",
      (chunk: unknown): void => {
        if (!Reflect.apply(this.push, this, [chunk]) && pauseFn !== undefined) {
          paused = true;
          Reflect.apply(pauseFn, target, []);
        }
      },
    ]);
    Reflect.apply(onFn, target, [
      "end",
      (): void => {
        this.push(null);
      },
    ]);
    Reflect.apply(onFn, target, [
      "error",
      (err: unknown): void => {
        this.destroy(failure(err));
      },
    ]);
    Reflect.apply(onFn, target, [
      "close",
      (): void => {
        if (!this.destroyed && !state.ended) this.destroy();
      },
    ]);
    this._read = (): void => {
      if (paused) {
        paused = false;
        if (resumeFn !== undefined) Reflect.apply(resumeFn, target, []);
      }
    };
    if (destroyFn !== undefined) {
      const prevDestroy = this._destroy;
      this._destroy = (error: Error | null, done: Completion): void => {
        try {
          Reflect.apply(destroyFn, target, [error]);
        } catch (err) {
          done(failure(err));
          return;
        }
        prevDestroy.call(this, error, done);
      };
    }
    return this;
  }
  map(
    fn: (data: unknown, options?: { readonly signal: AbortSignal }) => unknown,
    options?: ArrayOptions,
  ): ReadableBase {
    if (typeof fn !== "function")
      throw invalidArgument("fn", "of type function", fn);
    const parsed = parseIteratorOptions(options);
    const stream = this;
    return createLazyOperatorReadable(
      stream,
      (signal) => ({
        async *[Symbol.asyncIterator](): AsyncGenerator<unknown> {
          if (parsed.concurrency === 1) {
            for await (const chunk of stream) {
              if (signal.aborted) throw abortError(signal.reason);
              yield await fn(chunk, { signal });
            }
            return;
          }
          const iter = stream.iterator();
          const pending: Promise<unknown>[] = [];
          let exhausted = false;
          const fill = async (): Promise<void> => {
            while (!exhausted && pending.length < parsed.concurrency) {
              if (signal.aborted) throw abortError(signal.reason);
              const step = await iter.next();
              if (step.done) {
                exhausted = true;
                break;
              }
              const task = Promise.resolve().then(() =>
                fn(step.value, { signal }),
              );
              void task.catch(() => {});
              pending.push(task);
            }
          };
          try {
            await fill();
            while (pending.length > 0) {
              const nextTask = pending.shift();
              if (nextTask === undefined) break;
              const value = await nextTask;
              if (signal.aborted) throw abortError(signal.reason);
              yield value;
              await fill();
            }
          } finally {
            await iter.return?.();
          }
        },
      }),
      parsed,
    );
  }
  filter(
    fn: (data: unknown, options?: { readonly signal: AbortSignal }) => unknown,
    options?: ArrayOptions,
  ): ReadableBase {
    if (typeof fn !== "function")
      throw invalidArgument("fn", "of type function", fn);
    const parsed = parseIteratorOptions(options);
    const stream = this;
    return createLazyOperatorReadable(
      stream,
      (signal) => ({
        async *[Symbol.asyncIterator](): AsyncGenerator<unknown> {
          if (parsed.concurrency === 1) {
            for await (const chunk of stream) {
              if (signal.aborted) throw abortError(signal.reason);
              if (await fn(chunk, { signal })) yield chunk;
            }
            return;
          }
          const iter = stream.iterator();
          const pending: Promise<{ keep: boolean; chunk: unknown }>[] = [];
          let exhausted = false;
          const fill = async (): Promise<void> => {
            while (!exhausted && pending.length < parsed.concurrency) {
              if (signal.aborted) throw abortError(signal.reason);
              const step = await iter.next();
              if (step.done) {
                exhausted = true;
                break;
              }
              const chunk = step.value;
              const task = Promise.resolve()
                .then(() => fn(chunk, { signal }))
                .then((keep) => ({ keep: Boolean(keep), chunk }));
              void task.catch(() => {});
              pending.push(task);
            }
          };
          try {
            await fill();
            while (pending.length > 0) {
              const nextTask = pending.shift();
              if (nextTask === undefined) break;
              const entry = await nextTask;
              if (signal.aborted) throw abortError(signal.reason);
              if (entry.keep) yield entry.chunk;
              await fill();
            }
          } finally {
            await iter.return?.();
          }
        },
      }),
      parsed,
    );
  }
  flatMap(
    fn: (data: unknown, options?: { readonly signal: AbortSignal }) => unknown,
    options?: ArrayOptions,
  ): ReadableBase {
    if (typeof fn !== "function")
      throw invalidArgument("fn", "of type function", fn);
    const parsed = parseIteratorOptions(options);
    const stream = this;
    return createLazyOperatorReadable(
      stream,
      (signal) => ({
        async *[Symbol.asyncIterator](): AsyncGenerator<unknown> {
          for await (const chunk of stream) {
            if (signal.aborted) throw abortError(signal.reason);
            const mapped: unknown = await fn(chunk, { signal });
            if (signal.aborted) throw abortError(signal.reason);
            if (mapped === null || mapped === undefined) continue;
            if (typeof mapped === "string") {
              yield mapped;
              continue;
            }
            if (typeof mapped === "object" || typeof mapped === "function") {
              const asyncIt: unknown = Reflect.get(
                mapped,
                Symbol.asyncIterator,
              );
              if (typeof asyncIt === "function") {
                const it: unknown = Reflect.apply(asyncIt, mapped, []);
                const nextFn = optionFn(optionObject(it), "next");
                if (nextFn !== undefined) {
                  for (;;) {
                    const step = readIteratorResult(
                      await Reflect.apply(nextFn, it, []),
                    );
                    if (step === undefined || step.done) break;
                    if (signal.aborted) throw abortError(signal.reason);
                    yield step.value;
                  }
                }
                continue;
              }
              const syncIt: unknown = Reflect.get(mapped, Symbol.iterator);
              if (typeof syncIt === "function") {
                const it: unknown = Reflect.apply(syncIt, mapped, []);
                const nextFn = optionFn(optionObject(it), "next");
                if (nextFn !== undefined) {
                  for (;;) {
                    const step = readIteratorResult(
                      Reflect.apply(nextFn, it, []),
                    );
                    if (step === undefined || step.done) break;
                    if (signal.aborted) throw abortError(signal.reason);
                    yield step.value;
                  }
                }
                continue;
              }
            }
            yield mapped;
          }
        },
      }),
      parsed,
    );
  }
  drop(limit: number, options?: ArrayOptions): ReadableBase {
    const count = validateLimit(limit);
    const parsed = parseIteratorOptions(options);
    const stream = this;
    return createLazyOperatorReadable(
      stream,
      (signal) => ({
        async *[Symbol.asyncIterator](): AsyncGenerator<unknown> {
          let remaining = count;
          for await (const chunk of stream) {
            if (signal.aborted) throw abortError(signal.reason);
            if (remaining > 0) {
              remaining--;
              continue;
            }
            yield chunk;
          }
        },
      }),
      parsed,
    );
  }
  take(limit: number, options?: ArrayOptions): ReadableBase {
    const count = validateLimit(limit);
    const parsed = parseIteratorOptions(options);
    const stream = this;
    return createLazyOperatorReadable(
      stream,
      (signal) => ({
        async *[Symbol.asyncIterator](): AsyncGenerator<unknown> {
          if (count === 0) {
            if (!stream.destroyed) stream.destroy();
            return;
          }
          let remaining = count;
          for await (const chunk of stream) {
            if (signal.aborted) throw abortError(signal.reason);
            yield chunk;
            remaining--;
            if (remaining <= 0) break;
          }
        },
      }),
      parsed,
    );
  }
  async toArray(options?: ArrayOptions): Promise<unknown[]> {
    const parsed = parseIteratorOptions(options);
    const signal = parsed.signal;
    if (signal !== undefined && signal.aborted) {
      if (!this.destroyed) this.destroy(abortError(signal.reason));
      throw abortError(signal.reason);
    }
    const result: unknown[] = [];
    for await (const chunk of this) {
      if (signal !== undefined && signal.aborted)
        throw abortError(signal.reason);
      result.push(chunk);
    }
    return result;
  }
  async forEach(
    fn: (data: unknown, options?: { readonly signal: AbortSignal }) => unknown,
    options?: ArrayOptions,
  ): Promise<void> {
    if (typeof fn !== "function")
      throw invalidArgument("fn", "of type function", fn);
    const parsed = parseIteratorOptions(options);
    const controller = new AbortController();
    const signal = controller.signal;
    const external = parsed.signal;
    let sub: Record<symbol, () => void> | undefined;
    if (external !== undefined) {
      if (external.aborted) {
        controller.abort(external.reason);
        if (!this.destroyed) this.destroy(abortError(external.reason));
        throw abortError(external.reason);
      }
      sub = addAbortListener(external, () => {
        controller.abort(external.reason);
        if (!this.destroyed) this.destroy(abortError(external.reason));
      });
    }
    try {
      if (parsed.concurrency === 1) {
        for await (const chunk of this) {
          if (signal.aborted) throw abortError(signal.reason);
          await fn(chunk, { signal });
        }
        return;
      }
      const active = new Set<Promise<void>>();
      for await (const chunk of this) {
        if (signal.aborted) throw abortError(signal.reason);
        let task: Promise<void>;
        task = Promise.resolve()
          .then(async () => {
            await fn(chunk, { signal });
          })
          .finally(() => {
            active.delete(task);
          });
        active.add(task);
        if (active.size >= parsed.concurrency) await Promise.race(active);
      }
      if (active.size > 0) await Promise.all(active);
    } finally {
      sub?.[Symbol.dispose]?.();
      if (!signal.aborted) controller.abort();
    }
  }
  async some(
    fn: (data: unknown, options?: { readonly signal: AbortSignal }) => unknown,
    options?: ArrayOptions,
  ): Promise<boolean> {
    if (typeof fn !== "function")
      throw invalidArgument("fn", "of type function", fn);
    const parsed = parseIteratorOptions(options);
    const controller = new AbortController();
    const signal = controller.signal;
    const external = parsed.signal;
    let sub: Record<symbol, () => void> | undefined;
    if (external !== undefined) {
      if (external.aborted) {
        controller.abort(external.reason);
        if (!this.destroyed) this.destroy(abortError(external.reason));
        throw abortError(external.reason);
      }
      sub = addAbortListener(external, () => {
        controller.abort(external.reason);
        if (!this.destroyed) this.destroy(abortError(external.reason));
      });
    }
    try {
      for await (const chunk of this) {
        if (signal.aborted) throw abortError(signal.reason);
        if (await fn(chunk, { signal })) return true;
      }
      return false;
    } finally {
      sub?.[Symbol.dispose]?.();
      if (!signal.aborted) controller.abort();
    }
  }
  async every(
    fn: (data: unknown, options?: { readonly signal: AbortSignal }) => unknown,
    options?: ArrayOptions,
  ): Promise<boolean> {
    if (typeof fn !== "function")
      throw invalidArgument("fn", "of type function", fn);
    const parsed = parseIteratorOptions(options);
    const controller = new AbortController();
    const signal = controller.signal;
    const external = parsed.signal;
    let sub: Record<symbol, () => void> | undefined;
    if (external !== undefined) {
      if (external.aborted) {
        controller.abort(external.reason);
        if (!this.destroyed) this.destroy(abortError(external.reason));
        throw abortError(external.reason);
      }
      sub = addAbortListener(external, () => {
        controller.abort(external.reason);
        if (!this.destroyed) this.destroy(abortError(external.reason));
      });
    }
    try {
      for await (const chunk of this) {
        if (signal.aborted) throw abortError(signal.reason);
        if (!(await fn(chunk, { signal }))) return false;
      }
      return true;
    } finally {
      sub?.[Symbol.dispose]?.();
      if (!signal.aborted) controller.abort();
    }
  }
  async find(
    fn: (data: unknown, options?: { readonly signal: AbortSignal }) => unknown,
    options?: ArrayOptions,
  ): Promise<unknown> {
    if (typeof fn !== "function")
      throw invalidArgument("fn", "of type function", fn);
    const parsed = parseIteratorOptions(options);
    const controller = new AbortController();
    const signal = controller.signal;
    const external = parsed.signal;
    let sub: Record<symbol, () => void> | undefined;
    if (external !== undefined) {
      if (external.aborted) {
        controller.abort(external.reason);
        if (!this.destroyed) this.destroy(abortError(external.reason));
        throw abortError(external.reason);
      }
      sub = addAbortListener(external, () => {
        controller.abort(external.reason);
        if (!this.destroyed) this.destroy(abortError(external.reason));
      });
    }
    try {
      for await (const chunk of this) {
        if (signal.aborted) throw abortError(signal.reason);
        if (await fn(chunk, { signal })) return chunk;
      }
      return undefined;
    } finally {
      sub?.[Symbol.dispose]?.();
      if (!signal.aborted) controller.abort();
    }
  }
  async reduce(
    fn: (
      previous: unknown,
      data: unknown,
      options?: { readonly signal: AbortSignal },
    ) => unknown,
    initial?: unknown,
    options?: ArrayOptions,
  ): Promise<unknown> {
    if (typeof fn !== "function")
      throw invalidArgument("fn", "of type function", fn);
    const hasInitial = arguments.length >= 2;
    const parsed = parseIteratorOptions(options);
    const controller = new AbortController();
    const signal = controller.signal;
    const external = parsed.signal;
    let sub: Record<symbol, () => void> | undefined;
    if (external !== undefined) {
      if (external.aborted) {
        controller.abort(external.reason);
        if (!this.destroyed) this.destroy(abortError(external.reason));
        throw abortError(external.reason);
      }
      sub = addAbortListener(external, () => {
        controller.abort(external.reason);
        if (!this.destroyed) this.destroy(abortError(external.reason));
      });
    }
    try {
      let hasAcc = hasInitial;
      let acc: unknown = initial;
      for await (const chunk of this) {
        if (signal.aborted) throw abortError(signal.reason);
        if (!hasAcc) {
          acc = chunk;
          hasAcc = true;
        } else {
          acc = await fn(acc, chunk, { signal });
        }
      }
      if (!hasAcc)
        throw codedError(
          new TypeError("Reduce of an empty stream requires an initial value"),
          "ERR_MISSING_ARGS",
        );
      return acc;
    } finally {
      sub?.[Symbol.dispose]?.();
      if (!signal.aborted) controller.abort();
    }
  }
  compose(
    stream: unknown,
    options?: { readonly signal?: AbortSignal },
  ): Duplex {
    const composed = compose(this, stream);
    if (options?.signal !== undefined) addAbortSignal(options.signal, composed);
    return composed;
  }
  static fromWeb(
    readableStream: unknown,
    options: ReadableOptions = {},
  ): ReadableBase {
    const obj = optionObject(readableStream);
    const getReader = optionFn(obj, "getReader");
    if (getReader === undefined)
      throw invalidArgument(
        "readableStream",
        "an instance of ReadableStream",
        readableStream,
      );
    const reader: unknown = Reflect.apply(getReader, readableStream, []);
    const readerObj = optionObject(reader);
    const readFn = optionFn(readerObj, "read");
    const cancelFn = optionFn(readerObj, "cancel");
    let reading = false;
    let ended = false;
    const stream = new Readable({
      ...options,
      read(): void {
        if (reading || ended || stream.destroyed) return;
        if (readFn === undefined) {
          ended = true;
          stream.push(null);
          return;
        }
        reading = true;
        void (async (): Promise<void> => {
          try {
            for (;;) {
              if (stream.destroyed) return;
              const raw: unknown = await Reflect.apply(readFn, reader, []);
              if (stream.destroyed) return;
              const step = readIteratorResult(raw);
              if (step === undefined || step.done) {
                ended = true;
                stream.push(null);
                return;
              }
              if (!stream.push(step.value)) return;
            }
          } catch (error) {
            stream.destroy(failure(error));
          } finally {
            reading = false;
          }
        })();
      },
      destroy(error, done): void {
        if (ended || cancelFn === undefined) {
          ended = true;
          done(error);
          return;
        }
        ended = true;
        void Promise.resolve()
          .then(() => Reflect.apply(cancelFn, reader, [error]))
          .then(
            () => done(error),
            () => done(error),
          );
      },
    });
    return stream;
  }
  static toWeb(
    streamReadable: ReadableBase,
    options?: {
      readonly strategy?: {
        readonly highWaterMark?: number;
        readonly size?: (chunk: unknown) => number;
      };
    },
  ): WebReadableStream<unknown> {
    if (!(streamReadable instanceof Readable))
      throw invalidArgument(
        "streamReadable",
        "an instance of Readable",
        streamReadable,
      );
    let closed = false;
    let errored = false;
    return new WebReadableStream<unknown>(
      {
        start(controller): void {
          streamReadable.pause();
          streamReadable.on("data", (chunk: unknown) => {
            if (closed || errored) return;
            controller.enqueue(chunk);
            if ((controller.desiredSize ?? 0) <= 0) streamReadable.pause();
          });
          streamReadable.once("end", () => {
            if (closed || errored) return;
            closed = true;
            controller.close();
          });
          streamReadable.once("error", (err: unknown) => {
            if (closed || errored) return;
            errored = true;
            controller.error(failure(err));
          });
          streamReadable.once("close", () => {
            if (closed || errored) return;
            if (streamReadable.errored !== null) {
              errored = true;
              controller.error(streamReadable.errored);
            } else if (streamReadable.readableEnded) {
              closed = true;
              controller.close();
            } else {
              errored = true;
              controller.error(premature());
            }
          });
        },
        pull(): void {
          if (!closed && !errored && !streamReadable.destroyed)
            streamReadable.resume();
        },
        cancel(reason): void {
          if (!closed && !errored) {
            closed = true;
            if (!streamReadable.destroyed)
              streamReadable.destroy(
                reason !== undefined ? failure(reason) : undefined,
              );
          }
        },
      },
      options?.strategy,
    );
  }
  static from(source: unknown, options: ReadableOptions = {}): ReadableBase {
    // Fast path for plain arrays with unmodified Array.prototype[Symbol.iterator].
    if (
      Array.isArray(source) &&
      Object.getOwnPropertyDescriptor(source, Symbol.iterator) === undefined &&
      Reflect.get(source, Symbol.iterator) === Array.prototype[Symbol.iterator]
    ) {
      const items: unknown[] = source;
      let index = 0;
      let reading = false;
      let ended = false;
      const pushNullError = (): void => {
        stream.destroy(
          codedError(
            new TypeError("May not write null values to stream"),
            "ERR_STREAM_NULL_VALUES",
          ),
        );
      };
      const pumpArray = (): void => {
        if (reading || ended || stream.destroyed) return;
        reading = true;
        try {
          while (index < items.length) {
            if (stream.destroyed) {
              reading = false;
              return;
            }
            const value = items[index++];
            if (isThenable(value)) {
              void value.then(
                (resolved) => {
                  reading = false;
                  if (stream.destroyed) return;
                  if (resolved === null) {
                    pushNullError();
                    return;
                  }
                  if (stream.push(resolved)) pumpArray();
                },
                (error) => {
                  reading = false;
                  stream.destroy(failure(error));
                },
              );
              return;
            }
            if (value === null) {
              reading = false;
              pushNullError();
              return;
            }
            if (!stream.push(value)) {
              reading = false;
              return;
            }
          }
          ended = true;
          reading = false;
          stream.push(null);
        } catch (error) {
          reading = false;
          stream.destroy(failure(error));
        }
      };
      const stream = new Readable({
        objectMode: true,
        highWaterMark: 1,
        ...options,
        read(): void {
          pumpArray();
        },
        destroy(error, destroyed): void {
          ended = true;
          destroyed(error);
        },
      });
      return stream;
    }

    let iteratorObj: unknown;
    let isAsync = false;
    if (typeof source === "string" || Buffer.isBuffer(source)) {
      let yielded = false;
      iteratorObj = {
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
        isAsync = true;
        iteratorObj = Reflect.apply(asyncMethod, source, []);
      } else {
        const syncMethod: unknown = Reflect.get(source, Symbol.iterator);
        if (typeof syncMethod === "function") {
          iteratorObj = Reflect.apply(syncMethod, source, []);
        } else {
          throw invalidArgument("iterable", "an iterable", source);
        }
      }
    } else {
      throw invalidArgument("iterable", "an iterable", source);
    }

    const nextMethod = optionFn(optionObject(iteratorObj), "next");
    if (nextMethod === undefined)
      throw invalidArgument("iterable", "an iterable", source);

    let ended = false;
    let reading = false;
    const pushNullError = (): void => {
      stream.destroy(
        codedError(
          new TypeError("May not write null values to stream"),
          "ERR_STREAM_NULL_VALUES",
        ),
      );
    };
    const pumpAsync = async (): Promise<void> => {
      if (reading || ended || stream.destroyed) return;
      reading = true;
      try {
        for (;;) {
          if (stream.destroyed) return;
          const rawNext: unknown = await Reflect.apply(
            nextMethod,
            iteratorObj,
            [],
          );
          if (stream.destroyed) return;
          const next = readIteratorResult(rawNext);
          if (next === undefined || next.done) {
            ended = true;
            stream.push(null);
            return;
          }
          const raw = next.value;
          const value = isThenable(raw) ? await raw : raw;
          if (stream.destroyed) return;
          if (value === null) {
            pushNullError();
            return;
          }
          if (!stream.push(value)) return;
        }
      } catch (error) {
        stream.destroy(failure(error));
      } finally {
        reading = false;
      }
    };
    const pumpSync = (): void => {
      if (reading || ended || stream.destroyed) return;
      reading = true;
      try {
        for (;;) {
          if (stream.destroyed) {
            reading = false;
            return;
          }
          const rawNext: unknown = Reflect.apply(nextMethod, iteratorObj, []);
          if (isThenable(rawNext)) {
            void rawNext.then(
              (resolved) => {
                reading = false;
                if (stream.destroyed) return;
                const next = readIteratorResult(resolved);
                if (next === undefined || next.done) {
                  ended = true;
                  stream.push(null);
                  return;
                }
                const val = next.value;
                if (isThenable(val)) {
                  void val.then(
                    (inner) => {
                      if (stream.destroyed) return;
                      if (inner === null) {
                        pushNullError();
                        return;
                      }
                      if (stream.push(inner)) pumpSync();
                    },
                    (err) => stream.destroy(failure(err)),
                  );
                  return;
                }
                if (val === null) {
                  pushNullError();
                  return;
                }
                if (stream.push(val)) pumpSync();
              },
              (err) => {
                reading = false;
                stream.destroy(failure(err));
              },
            );
            return;
          }
          const next = readIteratorResult(rawNext);
          if (next === undefined || next.done) {
            ended = true;
            reading = false;
            stream.push(null);
            return;
          }
          const value = next.value;
          if (isThenable(value)) {
            void value.then(
              (resolved) => {
                reading = false;
                if (stream.destroyed) return;
                if (resolved === null) {
                  pushNullError();
                  return;
                }
                if (stream.push(resolved)) pumpSync();
              },
              (error) => {
                reading = false;
                stream.destroy(failure(error));
              },
            );
            return;
          }
          if (value === null) {
            reading = false;
            pushNullError();
            return;
          }
          if (!stream.push(value)) {
            reading = false;
            return;
          }
        }
      } catch (error) {
        reading = false;
        stream.destroy(failure(error));
      }
    };

    const stream = new Readable({
      objectMode: true,
      highWaterMark: 1,
      ...options,
      read(): void {
        if (isAsync) void pumpAsync();
        else pumpSync();
      },
      destroy(error, destroyed): void {
        if (ended) {
          destroyed(error);
          return;
        }
        ended = true;
        const ret = optionFn(optionObject(iteratorObj), "return");
        if (ret === undefined) {
          destroyed(error);
          return;
        }
        void (async (): Promise<void> => {
          try {
            await Reflect.apply(ret, iteratorObj, []);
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
Object.defineProperty(ReadableBase, "name", {
  value: "Readable",
  configurable: true,
});
makePrototypeEnumerable(ReadableBase.prototype);

export type Readable<T = unknown> = ReadableBase<T>;
export const Readable: typeof ReadableBase = new Proxy(ReadableBase, {
  apply(_target, thisArg, argList): ReadableBase | undefined {
    const options = readReadableOptions(argList[0]);
    if (!(thisArg instanceof ReadableBase)) return new ReadableBase(options);
    Reflect.apply(Stream, thisArg, [options]);
    initReadableFields(thisArg, options);
    return undefined;
  },
});

export type TransformCallback = (error?: Error | null, chunk?: unknown) => void;
export interface DuplexOptions extends StreamOptions {
  readonly encoding?: string | null | undefined;
  readonly readableHighWaterMark?: number | undefined;
  readonly writableHighWaterMark?: number | undefined;
  readonly readableObjectMode?: boolean | undefined;
  readonly writableObjectMode?: boolean | undefined;
  readonly defaultEncoding?: string | undefined;
  readonly decodeStrings?: boolean | undefined;
  readonly allowHalfOpen?: boolean | undefined;
  readonly read?: ((size: number) => void) | undefined;
  readonly write?:
    | ((chunk: Chunk, encoding: string | undefined, done: Completion) => void)
    | undefined;
  readonly writev?:
    ((chunks: WritevChunk[], done: Completion) => void) | undefined;
  readonly final?: ((done: Completion) => void) | undefined;
}

interface DuplexState {
  readonly owner: object;
  readonly sink: Writable;
  readonly writeHook: DuplexOptions["write"];
  readonly writevHook: DuplexOptions["writev"];
  readonly finalHook: DuplexOptions["final"];
}
function resolveDuplexWritev(
  stream: DuplexBase,
  state: DuplexState,
): DuplexOptions["writev"] {
  if (state.writevHook !== undefined) return state.writevHook;
  const candidate: unknown = Reflect.get(stream, "_writev");
  if (typeof candidate === "function") {
    return (chunks, done): void => {
      Reflect.apply(candidate, stream, [chunks, done]);
    };
  }
  return undefined;
}
function initDuplexFields(target: DuplexBase, options: DuplexOptions): void {
  target.allowHalfOpen = options.allowHalfOpen !== false;
  target.endOnPipe = true;
  const hasWritev =
    options.writev !== undefined ||
    typeof Reflect.get(target, "_writev") === "function";
  const sink = new Writable({
    highWaterMark: options.writableHighWaterMark ?? options.highWaterMark,
    objectMode: options.writableObjectMode ?? options.objectMode,
    defaultEncoding: options.defaultEncoding,
    decodeStrings: options.decodeStrings,
    autoDestroy: false,
    emitClose: false,
    write: (chunk, encoding, done): void =>
      target._write(chunk, encoding, done),
    ...(hasWritev
      ? {
          writev: (chunks: WritevChunk[], done: Completion): void => {
            const fn = resolveDuplexWritev(target, state);
            if (fn !== undefined) fn.call(target, chunks, done);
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
    final: (done): void => target._final(done),
  });
  const sinkState = getWritableState(sink);
  sinkState.ownerStream = target;
  if (!isStreamConstructed(target))
    afterStreamConstructed(target, () => pumpWritable(sink, sinkState));
  const state: DuplexState = attachHidden(target, "_tintDuplex", {
    owner: target,
    sink,
    writeHook: options.write,
    writevHook: options.writev,
    finalHook: options.final,
  });
  sink.on("drain", () => {
    target.emit("drain");
  });
  sink.on("prefinish", () => {
    target.emit("prefinish");
  });
  sink.on("finish", () => {
    target.emit("finish");
    if (target.autoDestroy && target.readableEnded) target.destroy();
  });
  sink.on("error", (error) => {
    target.destroy(failure(error));
  });
  target.once("end", () => {
    if (target.allowHalfOpen) return;
    turn(() => {
      if (!target.allowHalfOpen && !target.writableEnded && !target.destroyed)
        target.end();
    });
  });
}
function getDuplexState(stream: DuplexBase): DuplexState {
  const existing = stream._tintDuplex;
  if (existing !== undefined && existing.owner === stream) return existing;
  initDuplexFields(stream, {});
  const created = stream._tintDuplex;
  if (created === undefined) throw new Error("Missing Duplex state");
  return created;
}

class DuplexBase extends Readable {
  allowHalfOpen = true;
  endOnPipe = true;
  _tintDuplex?: DuplexState | undefined;
  constructor(options: DuplexOptions = {}) {
    super({
      ...options,
      highWaterMark: options.readableHighWaterMark ?? options.highWaterMark,
      objectMode: options.readableObjectMode ?? options.objectMode,
    });
    initDuplexFields(this, options);
  }
  _write(chunk: unknown, encoding: string | undefined, done: Completion): void {
    const state = getDuplexState(this);
    if (state.writeHook !== undefined) {
      state.writeHook.call(this, chunk, encoding, done);
      return;
    }
    const writev = resolveDuplexWritev(this, state);
    if (writev !== undefined) {
      writev.call(this, [{ chunk, encoding: encoding ?? "utf8" }], done);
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
    const state = getDuplexState(this);
    if (state.finalHook !== undefined) state.finalHook.call(this, done);
    else done();
  }
  get writable(): boolean {
    return getDuplexState(this).sink.writable;
  }
  get _writableState(): {
    readonly ended: boolean;
    readonly ending: boolean;
    readonly finished: boolean;
    readonly destroyed: boolean;
    readonly closed: boolean;
    readonly errored: unknown;
    readonly objectMode: boolean;
    readonly highWaterMark: number;
    readonly length: number;
  } {
    const self = this;
    return {
      get ended() {
        return self.writableEnded;
      },
      get ending() {
        return self.writableEnded;
      },
      get finished() {
        return self.writableFinished;
      },
      get destroyed() {
        return self.destroyed;
      },
      get closed() {
        return self.closed;
      },
      get errored() {
        return self.errored;
      },
      get objectMode() {
        return self.writableObjectMode;
      },
      get highWaterMark() {
        return self.writableHighWaterMark;
      },
      get length() {
        return self.writableLength;
      },
    };
  }
  get writableEnded(): boolean {
    return getDuplexState(this).sink.writableEnded;
  }
  get writableFinished(): boolean {
    return getDuplexState(this).sink.writableFinished;
  }
  get writableNeedDrain(): boolean {
    return getDuplexState(this).sink.writableNeedDrain;
  }
  get writableLength(): number {
    return getDuplexState(this).sink.writableLength;
  }
  get writableHighWaterMark(): number {
    return getDuplexState(this).sink.writableHighWaterMark;
  }
  get writableObjectMode(): boolean {
    return getDuplexState(this).sink.writableObjectMode;
  }
  get writableCorked(): number {
    return getDuplexState(this).sink.writableCorked;
  }
  get writableAborted(): boolean {
    return getDuplexState(this).sink.writableAborted;
  }
  cork(): void {
    getDuplexState(this).sink.cork();
  }
  uncork(): void {
    getDuplexState(this).sink.uncork();
  }
  write(
    chunk: unknown,
    encoding?: string | Completion,
    callback?: Completion,
  ): boolean {
    return getDuplexState(this).sink.write(chunk, encoding, callback);
  }
  end(
    chunk?: unknown,
    encoding?: string | Completion,
    callback?: Completion,
  ): DuplexBase {
    getDuplexState(this).sink.end(chunk, encoding, callback);
    return this;
  }
  setDefaultEncoding(encoding: string): DuplexBase {
    getDuplexState(this).sink.setDefaultEncoding(encoding);
    return this;
  }
  override destroy(error?: Error | null): DuplexBase {
    super.destroy(error);
    getDuplexState(this).sink.destroy(error);
    return this;
  }
  static override from(source: unknown): DuplexBase {
    return duplexFrom(source);
  }
  static override fromWeb(
    pair: unknown,
    options: DuplexOptions = {},
  ): DuplexBase {
    return duplexFromWeb(pair, options);
  }
}
Object.defineProperty(DuplexBase, "toWeb", {
  value: duplexToWeb,
  writable: true,
  configurable: true,
});
Object.defineProperty(DuplexBase, "name", {
  value: "Duplex",
  configurable: true,
});
makePrototypeEnumerable(DuplexBase.prototype);

export type Duplex = DuplexBase;
export const Duplex: typeof DuplexBase = new Proxy(DuplexBase, {
  apply(_target, thisArg, argList): DuplexBase | undefined {
    const options = readDuplexOptions(argList[0]);
    if (!(thisArg instanceof DuplexBase)) return new DuplexBase(options);
    Reflect.apply(Readable, thisArg, [
      {
        ...options,
        highWaterMark: options.readableHighWaterMark ?? options.highWaterMark,
        objectMode: options.readableObjectMode ?? options.objectMode,
      },
    ]);
    initDuplexFields(thisArg, options);
    return undefined;
  },
});

const ordinaryHasInstance: unknown = Reflect.get(
  Object.getPrototypeOf(() => {}),
  Symbol.hasInstance,
);
Object.defineProperty(WritableBase, Symbol.hasInstance, {
  value(this: unknown, object: unknown): boolean {
    if (
      typeof ordinaryHasInstance === "function" &&
      Boolean(Reflect.apply(ordinaryHasInstance, this, [object]))
    )
      return true;
    if (this !== WritableBase && this !== Writable) return false;
    return object instanceof Duplex;
  },
});

export interface TransformOptions extends DuplexOptions {
  readonly transform?:
    | ((
        chunk: unknown,
        encoding: string | undefined,
        done: TransformCallback,
      ) => void)
    | undefined;
  readonly flush?: ((done: TransformCallback) => void) | undefined;
}

interface TransformState {
  readonly owner: object;
  readonly transformHook: TransformOptions["transform"];
  readonly flushHook: TransformOptions["flush"];
  waiting: Completion | undefined;
  transforming: boolean;
  writecb: Completion | undefined;
  beforeReadableLength: number;
  readonly afterTransform: TransformCallback;
}
function initTransformFields(
  target: TransformBase,
  options: TransformOptions,
): TransformState {
  const state: TransformState = {
    owner: target,
    transformHook: options.transform,
    flushHook: options.flush,
    waiting: undefined,
    transforming: false,
    writecb: undefined,
    beforeReadableLength: 0,
    afterTransform(error?: Error | null, item?: unknown): void {
      if (!state.transforming) {
        if (!target.destroyed) target.destroy(multipleCallbackError());
        return;
      }
      state.transforming = false;
      const done = state.writecb;
      state.writecb = undefined;
      if (error !== undefined && error !== null) {
        done?.(error);
        return;
      }
      if (item !== undefined && item !== null) target.push(item);
      if (
        target.readableLength > state.beforeReadableLength &&
        target.readableLength >= target.readableHighWaterMark &&
        !target.destroyed
      )
        state.waiting = done;
      else done?.();
    },
  };
  return attachHidden(target, "_tintTransform", state);
}
function getTransformState(stream: TransformBase): TransformState {
  const existing = stream._tintTransform;
  if (existing !== undefined && existing.owner === stream) return existing;
  return initTransformFields(stream, {});
}

class TransformBase extends Duplex {
  _tintTransform?: TransformState | undefined;
  constructor(options: TransformOptions = {}) {
    super(options);
    initTransformFields(this, options);
  }
  override _write(
    chunk: unknown,
    encoding: string | undefined,
    done: Completion,
  ): void {
    const state = getTransformState(this);
    state.transforming = true;
    state.writecb = done;
    state.beforeReadableLength = this.readableLength;
    this._transform(chunk, encoding, state.afterTransform);
  }
  override _final(done: Completion): void {
    let called = false;
    this._flush((error, item) => {
      if (called) {
        if (!this.destroyed) this.destroy(multipleCallbackError());
        return;
      }
      called = true;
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
    const state = getTransformState(this);
    const waiting = state.waiting;
    state.waiting = undefined;
    waiting?.();
  }
  _transform(
    chunk: unknown,
    encoding: string | undefined,
    done: TransformCallback,
  ): void {
    const state = getTransformState(this);
    if (state.transformHook !== undefined)
      state.transformHook.call(this, chunk, encoding, done);
    else
      done(
        codedError(
          new Error("_transform() is not implemented"),
          "ERR_METHOD_NOT_IMPLEMENTED",
        ),
      );
  }
  _flush(done: TransformCallback): void {
    const state = getTransformState(this);
    if (state.flushHook !== undefined) state.flushHook.call(this, done);
    else done();
  }
  override destroy(error?: Error | null): TransformBase {
    const state = getTransformState(this);
    state.waiting = undefined;
    state.transforming = false;
    state.writecb = undefined;
    super.destroy(error);
    return this;
  }
}
Object.defineProperty(TransformBase, "name", {
  value: "Transform",
  configurable: true,
});
makePrototypeEnumerable(TransformBase.prototype);

export type Transform = TransformBase;
export const Transform: typeof TransformBase = new Proxy(TransformBase, {
  apply(_target, thisArg, argList): TransformBase | undefined {
    const options = readTransformOptions(argList[0]);
    if (!(thisArg instanceof TransformBase)) return new TransformBase(options);
    Reflect.apply(Duplex, thisArg, [options]);
    initTransformFields(thisArg, options);
    return undefined;
  },
});

class PassThroughBase extends Transform {
  constructor(options: TransformOptions = {}) {
    super(options);
  }
  override _transform(
    chunk: unknown,
    _encoding: string | undefined,
    done: TransformCallback,
  ): void {
    done(null, chunk);
  }
}
Object.defineProperty(PassThroughBase, "name", {
  value: "PassThrough",
  configurable: true,
});
makePrototypeEnumerable(PassThroughBase.prototype);

export type PassThrough = PassThroughBase;
export const PassThrough: typeof PassThroughBase = new Proxy(PassThroughBase, {
  apply(_target, thisArg, argList): PassThroughBase | undefined {
    const options = readTransformOptions(argList[0]);
    if (!(thisArg instanceof PassThroughBase))
      return new PassThroughBase(options);
    Reflect.apply(Transform, thisArg, [options]);
    return undefined;
  },
});

function isWebReadableStream(value: unknown): boolean {
  if (value instanceof WebReadableStream) return true;
  const obj = optionObject(value);
  return obj !== undefined && optionFn(obj, "getReader") !== undefined;
}
function isWebWritableStream(value: unknown): boolean {
  if (value instanceof WebWritableStream) return true;
  const obj = optionObject(value);
  return obj !== undefined && optionFn(obj, "getWriter") !== undefined;
}
function isWebTransformStream(value: unknown): boolean {
  if (value instanceof WebTransformStream) return true;
  const obj = optionObject(value);
  if (obj === undefined) return false;
  return (
    isWebReadableStream(Reflect.get(obj, "readable")) &&
    isWebWritableStream(Reflect.get(obj, "writable"))
  );
}
function isDuplexPairObject(value: unknown): boolean {
  const obj = optionObject(value);
  if (obj === undefined || value instanceof Stream) return false;
  const r: unknown = Reflect.get(obj, "readable");
  const w: unknown = Reflect.get(obj, "writable");
  const hasR =
    r !== undefined &&
    (r instanceof Readable ||
      isWebReadableStream(r) ||
      isIterableOrAsyncIterable(r));
  const hasW =
    w !== undefined && (w instanceof Writable || isWebWritableStream(w));
  return hasR || hasW;
}
function isIterableOrAsyncIterable(value: unknown): boolean {
  if (typeof value === "string") return true;
  if (
    value === null ||
    value === undefined ||
    (typeof value !== "object" && typeof value !== "function")
  )
    return false;
  return (
    typeof Reflect.get(value, Symbol.asyncIterator) === "function" ||
    typeof Reflect.get(value, Symbol.iterator) === "function"
  );
}
function isGeneratorLike(value: unknown): boolean {
  const obj = optionObject(value);
  if (obj === undefined) return false;
  return (
    optionFn(obj, "next") !== undefined &&
    (typeof Reflect.get(obj, Symbol.asyncIterator) === "function" ||
      typeof Reflect.get(obj, Symbol.iterator) === "function")
  );
}
function isBlobLike(value: unknown): boolean {
  const obj = optionObject(value);
  if (obj === undefined || value instanceof Stream) return false;
  return (
    optionFn(obj, "stream") !== undefined &&
    optionFn(obj, "arrayBuffer") !== undefined
  );
}

function readableFromOutput(value: unknown): Readable {
  if (value instanceof Readable) return value;
  if (isWebReadableStream(value))
    return Readable.fromWeb(value, { objectMode: true });
  if (isIterableOrAsyncIterable(value)) return Readable.from(value);
  return Readable.from(value === undefined || value === null ? [] : [value]);
}

function duplexFromPair(
  readable: Readable | undefined,
  writable: Writable | Duplex | undefined,
  options: DuplexOptions = {},
): DuplexBase {
  let readWaiting = false;
  const duplex = new Duplex({
    readableObjectMode:
      options.readableObjectMode ??
      options.objectMode ??
      (readable !== undefined ? readable.readableObjectMode : true),
    writableObjectMode:
      options.writableObjectMode ??
      options.objectMode ??
      (writable !== undefined ? writable.writableObjectMode : true),
    readableHighWaterMark: options.readableHighWaterMark,
    writableHighWaterMark: options.writableHighWaterMark,
    allowHalfOpen: options.allowHalfOpen,
    read(): void {
      if (readable === undefined) {
        duplex.push(null);
        return;
      }
      if (readWaiting) {
        readWaiting = false;
        readable.resume();
      } else {
        readable.resume();
      }
    },
    write(chunk, encoding, done): void {
      if (writable === undefined) {
        done(
          codedError(
            new Error("Stream is not writable"),
            "ERR_STREAM_DESTROYED",
          ),
        );
        return;
      }
      let settled = false;
      const finishWrite = (err?: Error | null): void => {
        if (settled) return;
        settled = true;
        done(err);
      };
      const ok = writable.write(chunk, encoding, (err) => {
        if (err !== undefined && err !== null) finishWrite(err);
        else if (ok) finishWrite();
      });
      if (!ok) {
        writable.once("drain", () => finishWrite());
      }
    },
    final(done): void {
      if (writable === undefined) {
        done();
        return;
      }
      if (writable.writableFinished) {
        done();
        return;
      }
      let settled = false;
      const finish = (err?: Error | null): void => {
        if (settled) return;
        settled = true;
        writable.off("finish", onFinish);
        writable.off("error", onError);
        writable.off("close", onClose);
        done(err);
      };
      const onFinish = (): void => finish();
      const onError = (err: unknown): void => finish(failure(err));
      const onClose = (): void =>
        finish(
          writable.errored ??
            (writable.writableFinished ? undefined : premature()),
        );
      writable.once("finish", onFinish);
      writable.once("error", onError);
      writable.once("close", onClose);
      writable.end();
    },
    destroy(error, done): void {
      if (readable !== undefined && !readable.destroyed)
        readable.destroy(error);
      if (writable !== undefined && !writable.destroyed)
        writable.destroy(error);
      done(error);
    },
  });
  if (readable !== undefined) {
    readable.pause();
    readable.on("data", (chunk: unknown) => {
      if (duplex.destroyed) return;
      if (!duplex.push(chunk)) {
        readWaiting = true;
        readable.pause();
      }
    });
    readable.once("end", () => {
      if (!duplex.destroyed) duplex.push(null);
    });
    readable.once("error", (err: unknown) => {
      duplex.destroy(failure(err));
    });
    readable.once("close", () => {
      if (!duplex.destroyed && !readable.readableEnded)
        duplex.destroy(readable.errored ?? premature());
    });
  } else {
    duplex.push(null);
  }
  if (writable !== undefined) {
    writable.once("error", (err: unknown) => {
      duplex.destroy(failure(err));
    });
  } else {
    const sink = getDuplexState(duplex).sink;
    sink.writableEnded = true;
    sink.writableFinished = true;
  }
  return duplex;
}

function duplexFromWeb(pair: unknown, options: DuplexOptions = {}): DuplexBase {
  const obj = optionObject(pair);
  if (obj === undefined) throw invalidArgument("pair", "an object", pair);
  const rawReadable: unknown = Reflect.get(obj, "readable");
  const rawWritable: unknown = Reflect.get(obj, "writable");
  if (!isWebReadableStream(rawReadable))
    throw invalidArgument(
      "pair.readable",
      "an instance of ReadableStream",
      rawReadable,
    );
  if (!isWebWritableStream(rawWritable))
    throw invalidArgument(
      "pair.writable",
      "an instance of WritableStream",
      rawWritable,
    );
  const r = Readable.fromWeb(rawReadable, {
    objectMode: options.readableObjectMode ?? options.objectMode,
    highWaterMark: options.readableHighWaterMark ?? options.highWaterMark,
    encoding: options.encoding,
  });
  const w = Writable.fromWeb(rawWritable, {
    objectMode: options.writableObjectMode ?? options.objectMode,
    highWaterMark: options.writableHighWaterMark ?? options.highWaterMark,
    decodeStrings: options.decodeStrings,
    defaultEncoding: options.defaultEncoding,
  });
  return duplexFromPair(r, w, options);
}

function duplexToWeb(
  streamDuplex: DuplexBase,
  options?: {
    readonly strategy?: {
      readonly highWaterMark?: number;
      readonly size?: (chunk: unknown) => number;
    };
  },
): {
  readonly readable: WebReadableStream<unknown>;
  readonly writable: WebWritableStream<unknown>;
} {
  if (!(streamDuplex instanceof Duplex))
    throw invalidArgument(
      "streamDuplex",
      "an instance of Duplex",
      streamDuplex,
    );
  return {
    readable: Readable.toWeb(streamDuplex, options),
    writable: Writable.toWeb(streamDuplex),
  };
}

function duplexFrom(source: unknown): DuplexBase {
  if (source instanceof Duplex) return source;
  if (source instanceof Readable) return duplexFromPair(source, undefined);
  if (source instanceof Writable) return duplexFromPair(undefined, source);
  if (typeof source === "string" || Buffer.isBuffer(source)) {
    const bytes =
      typeof source === "string" ? Buffer.from(source, "utf8") : source;
    let pushed = false;
    const d = new Duplex({
      read(): void {
        if (!pushed) {
          pushed = true;
          d.push(bytes);
          d.push(null);
        }
      },
    });
    const sink = getDuplexState(d).sink;
    sink.writableEnded = true;
    sink.writableFinished = true;
    return d;
  }
  if (source instanceof Uint8Array) {
    const bytes = Buffer.from(
      source.buffer,
      source.byteOffset,
      source.byteLength,
    );
    return duplexFrom(bytes);
  }
  if (isBlobLike(source)) {
    const streamFn = optionFn(optionObject(source), "stream");
    if (streamFn !== undefined) {
      const webR: unknown = Reflect.apply(streamFn, source, []);
      return duplexFromPair(Readable.fromWeb(webR), undefined);
    }
  }
  if (isWebTransformStream(source)) {
    return duplexFromWeb(source);
  }
  if (isWebReadableStream(source)) {
    return duplexFromPair(Readable.fromWeb(source), undefined);
  }
  if (isWebWritableStream(source)) {
    return duplexFromPair(undefined, Writable.fromWeb(source));
  }
  if (isDuplexPairObject(source)) {
    const obj = optionObject(source);
    const rawR: unknown =
      obj !== undefined ? Reflect.get(obj, "readable") : undefined;
    const rawW: unknown =
      obj !== undefined ? Reflect.get(obj, "writable") : undefined;
    let r: Readable | undefined;
    if (rawR !== undefined) {
      if (rawR instanceof Readable) r = rawR;
      else if (isWebReadableStream(rawR)) r = Readable.fromWeb(rawR);
      else if (isIterableOrAsyncIterable(rawR)) r = Readable.from(rawR);
      else throw invalidArgument("body.readable", "a readable stream", rawR);
    }
    let w: Writable | Duplex | undefined;
    if (rawW !== undefined) {
      if (rawW instanceof Writable) w = rawW;
      else if (isWebWritableStream(rawW)) w = Writable.fromWeb(rawW);
      else throw invalidArgument("body.writable", "a writable stream", rawW);
    }
    return duplexFromPair(r, w);
  }
  if (typeof source === "function") {
    const input = new PassThrough({ objectMode: true });
    const ac = new AbortController();
    let outputReadable: Readable | undefined;
    let started = false;
    let ended = false;
    let reading = false;
    const out = new Duplex({
      objectMode: true,
      write(chunk, encoding, done): void {
        if (!started) start();
        const ok = input.write(chunk, encoding, (err) => {
          if (err !== undefined && err !== null) done(err);
          else if (ok) done();
        });
        if (!ok) input.once("drain", () => done());
      },
      final(done): void {
        if (!started) start();
        input.end(() => done());
      },
      read(): void {
        if (!started) start();
        if (outputReadable !== undefined && !reading) {
          reading = true;
          outputReadable.resume();
        }
      },
      destroy(error, done): void {
        if (!ac.signal.aborted) ac.abort(error ?? undefined);
        if (!input.destroyed) input.destroy(error);
        if (outputReadable !== undefined && !outputReadable.destroyed)
          outputReadable.destroy(error);
        done(error);
      },
    });
    const attachOutput = (r: Readable): void => {
      outputReadable = r;
      r.pause();
      r.on("data", (chunk: unknown) => {
        if (out.destroyed) return;
        if (!out.push(chunk)) {
          reading = false;
          r.pause();
        }
      });
      r.once("end", () => {
        ended = true;
        if (!out.destroyed) out.push(null);
      });
      r.once("error", (err: unknown) => {
        out.destroy(failure(err));
      });
      if (!out.destroyed && !ended) {
        reading = true;
        r.resume();
      }
    };
    const start = (): void => {
      if (started) return;
      started = true;
      try {
        const res: unknown = Reflect.apply(source, undefined, [
          input,
          { signal: ac.signal },
        ]);
        if (isThenable(res)) {
          void res.then(
            (resolved) => {
              if (out.destroyed) return;
              attachOutput(readableFromOutput(resolved));
            },
            (err: unknown) => out.destroy(failure(err)),
          );
        } else {
          attachOutput(readableFromOutput(res));
        }
      } catch (err) {
        out.destroy(failure(err));
      }
    };
    return out;
  }
  if (isThenable(source)) {
    let started = false;
    const d = new Duplex({
      objectMode: true,
      read(): void {
        if (started) return;
        started = true;
        void source.then(
          (value) => {
            if (d.destroyed) return;
            if (value !== undefined && value !== null) d.push(value);
            d.push(null);
          },
          (err: unknown) => d.destroy(failure(err)),
        );
      },
    });
    const sink = getDuplexState(d).sink;
    sink.writableEnded = true;
    sink.writableFinished = true;
    return d;
  }
  if (isIterableOrAsyncIterable(source)) {
    return duplexFromPair(Readable.from(source), undefined);
  }
  throw invalidArgument(
    "body",
    "a stream, iterable, async iterable, function, or promise",
    source,
  );
}

export function duplexPair(options: DuplexOptions = {}): [Duplex, Duplex] {
  let cb0: Completion | undefined;
  let cb1: Completion | undefined;
  let peer0: Duplex | undefined;
  let peer1: Duplex | undefined;
  const side0 = new Duplex({
    ...options,
    read(): void {
      const done = cb1;
      cb1 = undefined;
      done?.();
    },
    write(chunk, _encoding, done): void {
      if (peer1 === undefined || peer1.destroyed) {
        done(
          peer1?.errored ??
            codedError(
              new Error("Stream was destroyed"),
              "ERR_STREAM_DESTROYED",
            ),
        );
        return;
      }
      if (peer1.push(chunk)) done();
      else cb0 = done;
    },
    final(done): void {
      if (peer1 !== undefined && !peer1.destroyed) peer1.push(null);
      done();
    },
    destroy(error, done): void {
      const pending = cb0;
      cb0 = undefined;
      pending?.(error);
      if (error !== null && peer1 !== undefined && !peer1.destroyed)
        peer1.destroy(error);
      done(error);
    },
  });
  const side1 = new Duplex({
    ...options,
    read(): void {
      const done = cb0;
      cb0 = undefined;
      done?.();
    },
    write(chunk, _encoding, done): void {
      if (peer0 === undefined || peer0.destroyed) {
        done(
          peer0?.errored ??
            codedError(
              new Error("Stream was destroyed"),
              "ERR_STREAM_DESTROYED",
            ),
        );
        return;
      }
      if (peer0.push(chunk)) done();
      else cb1 = done;
    },
    final(done): void {
      if (peer0 !== undefined && !peer0.destroyed) peer0.push(null);
      done();
    },
    destroy(error, done): void {
      const pending = cb1;
      cb1 = undefined;
      pending?.(error);
      if (error !== null && peer0 !== undefined && !peer0.destroyed)
        peer0.destroy(error);
      done(error);
    },
  });
  peer0 = side0;
  peer1 = side1;
  return [side0, side1];
}

export function compose(...streams: unknown[]): Duplex {
  if (streams.length === 0)
    throw codedError(
      new TypeError('The "streams" argument must not be empty'),
      "ERR_MISSING_ARGS",
    );
  if (streams.length === 1) return Duplex.from(streams[0]);
  const ac = new AbortController();
  const managed: Stream[] = [];
  const firstStage = streams[0];
  let headWritable: Writable | Duplex | undefined;
  let current: Readable;
  if (firstStage instanceof Duplex) {
    headWritable = firstStage;
    current = firstStage;
    managed.push(firstStage);
  } else if (
    isWebTransformStream(firstStage) ||
    isDuplexPairObject(firstStage)
  ) {
    const d = Duplex.from(firstStage);
    headWritable = d;
    current = d;
    managed.push(d);
  } else if (typeof firstStage === "function") {
    const d = Duplex.from(firstStage);
    headWritable = d;
    current = d;
    managed.push(d);
  } else if (firstStage instanceof Readable) {
    current = firstStage;
    managed.push(firstStage);
  } else if (isWebReadableStream(firstStage)) {
    current = Readable.fromWeb(firstStage, { objectMode: true });
    managed.push(current);
  } else if (isIterableOrAsyncIterable(firstStage)) {
    current = Readable.from(firstStage);
    managed.push(current);
  } else {
    throw invalidArgument("streams[0]", "a stream or function", firstStage);
  }

  let tailReadable: Readable | undefined;
  for (let i = 1; i < streams.length; i++) {
    const stage = streams[i];
    const isLast = i === streams.length - 1;
    if (stage instanceof Duplex) {
      current.pipe(stage);
      managed.push(stage);
      current = stage;
      if (isLast) tailReadable = stage;
    } else if (isWebTransformStream(stage)) {
      const d = Duplex.fromWeb(stage, { objectMode: true });
      current.pipe(d);
      managed.push(d);
      current = d;
      if (isLast) tailReadable = d;
    } else if (isDuplexPairObject(stage)) {
      const d = Duplex.from(stage);
      current.pipe(d);
      managed.push(d);
      current = d;
      if (isLast) tailReadable = d;
    } else if (typeof stage === "function") {
      const res: unknown = Reflect.apply(stage, undefined, [
        current,
        { signal: ac.signal },
      ]);
      const nextR = isThenable(res)
        ? new Readable({
            objectMode: true,
            read(): void {
              // pumped below
            },
          })
        : readableFromOutput(res);
      if (isThenable(res)) {
        void res.then(
          (resolved) => {
            const inner = readableFromOutput(resolved);
            inner.on("data", (c: unknown) => nextR.push(c));
            inner.once("end", () => nextR.push(null));
            inner.once("error", (err: unknown) => nextR.destroy(failure(err)));
          },
          (err: unknown) => nextR.destroy(failure(err)),
        );
      }
      managed.push(nextR);
      current = nextR;
      if (isLast) tailReadable = nextR;
    } else if (isLast && stage instanceof Writable) {
      current.pipe(stage);
      managed.push(stage);
      tailReadable = undefined;
    } else if (isLast && isWebWritableStream(stage)) {
      const w = Writable.fromWeb(stage, { objectMode: true });
      current.pipe(w);
      managed.push(w);
      tailReadable = undefined;
    } else {
      throw invalidArgument(
        "streams[" + String(i) + "]",
        "a stream or function",
        stage,
      );
    }
  }

  const out = duplexFromPair(tailReadable, headWritable);
  const propagateError = (err: unknown): void => {
    const cause = failure(err);
    if (!ac.signal.aborted) ac.abort(cause);
    for (const s of managed) if (!s.destroyed) s.destroy(cause);
    if (!out.destroyed) out.destroy(cause);
  };
  for (const s of managed) {
    s.on("error", propagateError);
  }
  out.once("close", () => {
    if (!ac.signal.aborted) ac.abort();
    if (out.errored !== null) {
      for (const s of managed) if (!s.destroyed) s.destroy(out.errored);
    }
  });
  return out;
}

export function isDestroyed(stream: unknown): boolean | null {
  if (stream instanceof Stream) return stream.destroyed;
  return null;
}
export function isReadable(stream: unknown): boolean | null {
  if (stream instanceof Readable)
    return !stream.destroyed && stream.readable && !stream.readableEnded;
  if (stream instanceof WebReadableStream)
    return !isReadableStreamDisturbed(stream);
  return null;
}
export function isWritable(stream: unknown): boolean | null {
  if (stream instanceof Writable)
    return !stream.destroyed && stream.writable && !stream.writableEnded;
  return null;
}
export function isErrored(stream: unknown): boolean {
  if (stream instanceof Stream) return stream.errored !== null;
  const obj = optionObject(stream);
  if (obj === undefined) return false;
  return Boolean(
    Reflect.get(obj, "errored") ??
    Reflect.get(obj, "readableErrored") ??
    Reflect.get(obj, "writableErrored"),
  );
}
export function isDisturbed(stream: unknown): boolean {
  if (stream instanceof Readable) {
    const state = getReadableState(stream);
    return state.disturbed || stream.readableDidRead || stream.readableEnded;
  }
  if (stream instanceof WebReadableStream)
    return isReadableStreamDisturbed(stream);
  return false;
}
export function destroy(stream: unknown, error?: Error | null): void {
  if (stream === null || stream === undefined) return;
  if (stream instanceof Stream) {
    if (!stream.destroyed) stream.destroy(error);
    return;
  }
  const obj = optionObject(stream);
  if (obj === undefined) return;
  const destroyFn = optionFn(obj, "destroy");
  if (destroyFn !== undefined) {
    Reflect.apply(destroyFn, obj, [error]);
    return;
  }
  const closeFn = optionFn(obj, "close");
  if (closeFn !== undefined) Reflect.apply(closeFn, obj, []);
}

export interface FinishedOptions {
  readonly readable?: boolean;
  readonly writable?: boolean;
  readonly error?: boolean;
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
  if (options.error !== false) stream.on("error", error);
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

function isPipelineOptionsObject(value: unknown): boolean {
  if (value === null || value === undefined || typeof value !== "object")
    return false;
  if (
    value instanceof Stream ||
    isWebReadableStream(value) ||
    isWebWritableStream(value) ||
    isWebTransformStream(value) ||
    isDuplexPairObject(value) ||
    isIterableOrAsyncIterable(value)
  )
    return false;
  return true;
}

function parsePipelineOptions(raw: unknown): PipelineOptions {
  if (raw === undefined) return {};
  if (typeof raw !== "object" || raw === null)
    throw invalidArgument("options", "an object", raw);
  const signal: unknown = Reflect.get(raw, "signal");
  const end: unknown = Reflect.get(raw, "end");
  if (signal !== undefined && !(signal instanceof AbortSignal))
    throw invalidArgument(
      "options.signal",
      "an instance of AbortSignal",
      signal,
    );
  return {
    ...(signal === undefined ? {} : { signal }),
    end: end !== false,
  };
}

function pump(
  source: Readable,
  destination: WritableStream,
  options: PipelineOptions = {},
  middle: readonly Duplex[] = [],
  extraManaged: readonly Stream[] = [],
  controller?: AbortController,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const stages = [source, ...middle, destination];
    const allManaged: Stream[] = [...extraManaged, ...stages];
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
        if (controller !== undefined && !controller.signal.aborted)
          controller.abort(error);
        for (const stage of allManaged) stage?.destroy(error);
        void Promise.all(allManaged.map((stage) => stage.waitClosed())).then(
          () => {
            for (const dispose of cleanup) dispose?.();
            reject(error);
          },
        );
      } else {
        for (const extra of extraManaged) {
          if (extra !== undefined && !extra.destroyed) extra.destroy();
        }
        for (const dispose of cleanup) dispose?.();
        resolve();
      }
    }
    for (const extra of extraManaged) {
      const onExtraError = (cause: unknown): void =>
        finishPipeline(failure(cause));
      extra.on("error", onExtraError);
      cleanup.push(() => extra.off("error", onExtraError));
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

function invokeStageFunctionToReadable(
  fn: Function,
  args: unknown[],
): Readable {
  const res: unknown = Reflect.apply(fn, undefined, args);
  if (isThenable(res)) {
    let inner: Readable | undefined;
    const out = new Readable({
      objectMode: true,
      read(): void {
        inner?.resume();
      },
      destroy(error, done): void {
        if (inner !== undefined && !inner.destroyed) inner.destroy(error);
        done(error);
      },
    });
    void res.then(
      (resolved) => {
        if (out.destroyed) return;
        const r = readableFromOutput(resolved);
        inner = r;
        r.on("data", (chunk: unknown) => {
          if (!out.push(chunk)) r.pause();
        });
        r.once("end", () => out.push(null));
        r.once("error", (err: unknown) => out.destroy(failure(err)));
      },
      (err: unknown) => out.destroy(failure(err)),
    );
    return out;
  }
  return readableFromOutput(res);
}

function runPipeline(
  rawStages: unknown[],
  options: PipelineOptions = {},
): { stream: WritableStream | undefined; completion: Promise<unknown> } {
  if (rawStages.length < 2)
    throw codedError(
      new TypeError("Pipeline requires at least 2 streams"),
      "ERR_MISSING_ARGS",
    );

  const ac = new AbortController();
  const externalSignal = options.signal;
  let extAbortSub: Record<symbol, () => void> | undefined;
  if (externalSignal !== undefined) {
    if (externalSignal.aborted) ac.abort(externalSignal.reason);
    else
      extAbortSub = addAbortListener(externalSignal, () =>
        ac.abort(externalSignal.reason),
      );
  }

  // Fast path: pure Node Readable + Duplex... + Writable
  const fastFirst = rawStages[0];
  const fastLast = rawStages[rawStages.length - 1];
  if (
    (fastFirst instanceof Readable || isIterableOrAsyncIterable(fastFirst)) &&
    fastLast instanceof Writable
  ) {
    const fastMiddle: Duplex[] = [];
    let middleOk = true;
    for (let i = 1; i < rawStages.length - 1; i++) {
      const s = rawStages[i];
      if (s instanceof Duplex) {
        fastMiddle.push(s);
      } else {
        middleOk = false;
        break;
      }
    }
    if (middleOk) {
      extAbortSub?.[Symbol.dispose]?.();
      const input =
        fastFirst instanceof Readable ? fastFirst : Readable.from(fastFirst);
      return {
        stream: fastLast,
        completion: pump(input, fastLast, options, fastMiddle),
      };
    }
  }

  // General path: supports functions, generators, async generators, Web streams, pairs
  const priorStreams: Stream[] = [];
  let segmentSource: Readable;
  let segmentMiddle: Duplex[] = [];
  const firstStage = rawStages[0];
  if (typeof firstStage === "function") {
    segmentSource = invokeStageFunctionToReadable(firstStage, [
      { signal: ac.signal },
    ]);
  } else if (firstStage instanceof Readable) {
    segmentSource = firstStage;
  } else if (isWebReadableStream(firstStage)) {
    segmentSource = Readable.fromWeb(firstStage, { objectMode: true });
  } else if (isIterableOrAsyncIterable(firstStage)) {
    segmentSource = Readable.from(firstStage);
  } else {
    extAbortSub?.[Symbol.dispose]?.();
    throw invalidArgument(
      "source",
      "a readable stream, iterable, async iterable, or function",
      firstStage,
    );
  }

  const pipeSegment = (): Readable => {
    let curr: Readable = segmentSource;
    for (let i = 0; i < segmentMiddle.length; i++) {
      const m = segmentMiddle[i];
      if (m === undefined) continue;
      curr.pipe(m);
      priorStreams.push(curr);
      curr = m;
    }
    return curr;
  };

  for (let i = 1; i < rawStages.length - 1; i++) {
    const stage = rawStages[i];
    if (stage instanceof Duplex) {
      segmentMiddle.push(stage);
    } else if (isWebTransformStream(stage)) {
      segmentMiddle.push(Duplex.fromWeb(stage, { objectMode: true }));
    } else if (isDuplexPairObject(stage)) {
      segmentMiddle.push(Duplex.from(stage));
    } else if (typeof stage === "function") {
      const upstream = pipeSegment();
      priorStreams.push(upstream);
      segmentSource = invokeStageFunctionToReadable(stage, [
        upstream,
        { signal: ac.signal },
      ]);
      segmentMiddle = [];
    } else {
      extAbortSub?.[Symbol.dispose]?.();
      throw invalidArgument("stream", "a transform stream or function", stage);
    }
  }

  const lastStage = rawStages[rawStages.length - 1];
  if (typeof lastStage === "function") {
    const upstream = pipeSegment();
    const allUpstream: Stream[] = [...priorStreams, upstream];
    const completion = (async (): Promise<unknown> => {
      let streamError: Error | undefined;
      const onErr = (cause: unknown): void => {
        if (streamError === undefined) streamError = failure(cause);
        if (!ac.signal.aborted) ac.abort(streamError);
      };
      for (const s of allUpstream) s.on("error", onErr);
      try {
        if (externalSignal !== undefined && externalSignal.aborted)
          throw abortError(externalSignal.reason);
        const result: unknown = await Reflect.apply(lastStage, undefined, [
          upstream,
          { signal: ac.signal },
        ]);
        if (isGeneratorLike(result)) {
          const nextFn = optionFn(optionObject(result), "next");
          if (nextFn !== undefined) {
            for (;;) {
              const step = readIteratorResult(
                await Reflect.apply(nextFn, result, []),
              );
              if (step === undefined || step.done) break;
              if (ac.signal.aborted)
                throw externalSignal !== undefined && externalSignal.aborted
                  ? abortError(externalSignal.reason)
                  : (streamError ?? abortError(ac.signal.reason));
            }
          }
          if (streamError !== undefined) throw streamError;
          return undefined;
        }
        if (streamError !== undefined) throw streamError;
        if (externalSignal !== undefined && externalSignal.aborted)
          throw abortError(externalSignal.reason);
        return result;
      } catch (err) {
        const cause = failure(err);
        if (!ac.signal.aborted) ac.abort(cause);
        for (const s of allUpstream) if (!s.destroyed) s.destroy(cause);
        await Promise.all(allUpstream.map((s) => s.waitClosed()));
        throw cause;
      } finally {
        extAbortSub?.[Symbol.dispose]?.();
        for (const s of allUpstream) {
          s.off("error", onErr);
          if (!s.destroyed) s.destroy();
        }
      }
    })();
    return { stream: undefined, completion };
  }

  let destination: WritableStream;
  if (lastStage instanceof Writable) {
    destination = lastStage;
  } else if (isWebWritableStream(lastStage)) {
    destination = Writable.fromWeb(lastStage, { objectMode: true });
  } else {
    extAbortSub?.[Symbol.dispose]?.();
    throw invalidArgument(
      "destination",
      "a writable stream or function",
      lastStage,
    );
  }

  const completion = pump(
    segmentSource,
    destination,
    options,
    segmentMiddle,
    priorStreams,
    ac,
  ).finally(() => {
    extAbortSub?.[Symbol.dispose]?.();
  });
  return { stream: destination, completion };
}

export function pipeline(...args: unknown[]): WritableStream | undefined {
  const callback = args.pop();
  if (typeof callback !== "function")
    throw invalidArgument("callback", "of type function", callback);
  const stages =
    args.length === 1 && Array.isArray(args[0]) ? args[0].slice() : args;
  const result = runPipeline(stages);
  void result.completion.then(
    (value: unknown) => callback(undefined, value),
    (error: unknown) => callback(failure(error)),
  );
  return result.stream;
}

function finishedPromise(
  stream: Readable | Writable,
  options: FinishedOptions = {},
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    finished(stream, options, (error): void => {
      if (error !== undefined && error !== null) reject(error);
      else resolve();
    });
  });
}

function pipelinePromise(...args: unknown[]): Promise<unknown> {
  try {
    let stages: unknown[];
    let options: PipelineOptions | undefined;
    if (args.length >= 1 && Array.isArray(args[0])) {
      stages = args[0].slice();
      if (args.length > 1 && args[1] !== undefined)
        options = parsePipelineOptions(args[1]);
    } else {
      stages = args.slice();
      if (
        stages.length > 0 &&
        isPipelineOptionsObject(stages[stages.length - 1])
      ) {
        options = parsePipelineOptions(stages.pop());
      }
    }
    return runPipeline(stages, options).completion;
  } catch (error) {
    return Promise.reject(error);
  }
}

export const promises = {
  finished: finishedPromise,
  pipeline: pipelinePromise,
};

const streams = Object.assign(Stream, {
  Stream,
  Readable,
  Writable,
  Duplex,
  Transform,
  PassThrough,
  finished,
  pipeline,
  compose,
  duplexPair,
  addAbortSignal,
  destroy,
  isReadable,
  isWritable,
  isErrored,
  isDisturbed,
  isDestroyed,
  getDefaultHighWaterMark,
  setDefaultHighWaterMark,
  promises,
});
export default streams;
