import { addAbortListener } from "./abort-listener.ts";
import { codedError } from "./coded-errors.ts";
import { disturbReadableStream } from "./stream-web-disturbance.ts";

const origPromiseThen = Promise.prototype.then;
const origFunctionCall = origPromiseThen.call;
const noop = (): void => {};
const AsyncGeneratorPrototype: object | null = Object.getPrototypeOf(
  Object.getPrototypeOf((async function* (): AsyncGenerator<never> {})()),
);
const AsyncIteratorPrototype: object | null =
  AsyncGeneratorPrototype !== null
    ? Object.getPrototypeOf(AsyncGeneratorPrototype)
    : null;
function safePromiseReact<T>(
  promise: Promise<T>,
  onFulfilled?: ((value: T) => unknown) | null,
  onRejected?: ((error: unknown) => unknown) | null,
): void {
  if (promise.then === origPromiseThen) {
    void promise.then(onFulfilled, onRejected);
  } else {
    void Reflect.apply(origPromiseThen, promise, [onFulfilled, onRejected]);
  }
}
function resolvedOrPromise(result: unknown): Promise<unknown> {
  return result === undefined ? resolvedVoid : Promise.resolve(result);
}
function isValidAbortSignal(value: unknown): value is AbortSignal {
  if (!(value instanceof AbortSignal)) return false;
  try {
    void value.aborted;
    return true;
  } catch {
    return false;
  }
}
interface NormalizedPipeOptions {
  readonly preventAbort: boolean;
  readonly preventCancel: boolean;
  readonly preventClose: boolean;
  readonly signal: AbortSignal | undefined;
}
function extractPipeOptions(options: unknown): NormalizedPipeOptions {
  if (options === undefined || options === null) {
    return {
      preventAbort: false,
      preventCancel: false,
      preventClose: false,
      signal: undefined,
    };
  }
  if (!isObject(options)) {
    throw new TypeError("StreamPipeOptions must be an object");
  }
  // Per WebIDL dictionary member conversion, keys are read in lexicographic order:
  // preventAbort, preventCancel, preventClose, signal.
  const preventAbort = Boolean(Reflect.get(options, "preventAbort"));
  const preventCancel = Boolean(Reflect.get(options, "preventCancel"));
  const preventClose = Boolean(Reflect.get(options, "preventClose"));
  const rawSignal: unknown = Reflect.get(options, "signal");
  let signal: AbortSignal | undefined;
  if (rawSignal !== undefined) {
    if (!isValidAbortSignal(rawSignal)) {
      throw codedError(
        new TypeError('The "options.signal" argument must be an AbortSignal'),
        "ERR_INVALID_ARG_TYPE",
      );
    }
    signal = rawSignal;
  }
  return { preventAbort, preventCancel, preventClose, signal };
}

interface Strategy<T> {
  readonly highWaterMark?: number;
  readonly size?: (chunk: T) => number;
}
function highWater(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  const num = Number(value);
  if (Number.isNaN(num) || num < 0)
    throw new RangeError("Invalid highWaterMark");
  return num;
}
function extractStrategy<T>(
  raw: unknown,
  defaultHighWaterMark: number,
  disallowSize: boolean = false,
): { readonly strategy: Strategy<T>; readonly mark: number } {
  if (raw === undefined || raw === null) {
    return {
      strategy: { highWaterMark: defaultHighWaterMark },
      mark: defaultHighWaterMark,
    };
  }
  if (typeof raw !== "object" && typeof raw !== "function") {
    throw new TypeError("Queuing strategy must be an object");
  }
  // Per WebIDL QueuingStrategy dictionary, properties are read in lexicographic
  // order: `highWaterMark` then `size` (Wait: `bad-strategies.any.js` checks
  // "invalid size beats invalid highWaterMark", meaning `size` type-validation
  // happens at IDL conversion BEFORE `ExtractHighWaterMark` RangeError!).
  const rawHwm: unknown = Reflect.get(raw, "highWaterMark");
  const hwmNumber = rawHwm === undefined ? undefined : Number(rawHwm);
  const rawSize: unknown = Reflect.get(raw, "size");
  if (rawSize !== undefined && typeof rawSize !== "function") {
    throw new TypeError("strategy.size must be a function");
  }
  if (disallowSize && rawSize !== undefined) {
    throw codedError(
      new RangeError(
        "The property 'strategy.size' is invalid for a byte stream",
      ),
      "ERR_INVALID_ARG_VALUE",
    );
  }
  const mark = highWater(hwmNumber, defaultHighWaterMark);
  if (typeof rawSize === "function") {
    const sizeFn = (chunk: T): number =>
      Number(Reflect.apply(rawSize, undefined, [chunk]));
    return {
      strategy: { highWaterMark: mark, size: sizeFn },
      mark,
    };
  }
  return { strategy: { highWaterMark: mark }, mark };
}
function extractOptionalCallback(
  obj: object,
  key: string,
): ((...args: unknown[]) => unknown) | undefined {
  const val: unknown = Reflect.get(obj, key);
  if (val === undefined) return undefined;
  if (typeof val !== "function") {
    throw new TypeError("Property '" + key + "' must be a function");
  }
  return (...args: unknown[]): unknown => Reflect.apply(val, obj, args);
}
function extractOptionalCallback1(
  obj: object,
  key: string,
): ((a: unknown) => unknown) | undefined {
  const val: unknown = Reflect.get(obj, key);
  if (val === undefined) return undefined;
  if (typeof val !== "function") {
    throw new TypeError("Property '" + key + "' must be a function");
  }
  return (a: unknown): unknown =>
    val.call === origFunctionCall
      ? val.call(obj, a)
      : Reflect.apply(val, obj, [a]);
}
function extractOptionalCallback2(
  obj: object,
  key: string,
): ((a: unknown, b: unknown) => unknown) | undefined {
  const val: unknown = Reflect.get(obj, key);
  if (val === undefined) return undefined;
  if (typeof val !== "function") {
    throw new TypeError("Property '" + key + "' must be a function");
  }
  return (a: unknown, b: unknown): unknown =>
    val.call === origFunctionCall
      ? val.call(obj, a, b)
      : Reflect.apply(val, obj, [a, b]);
}
function sizeOf<T>(chunk: T | undefined, strategy: Strategy<T>): number {
  const size =
    strategy.size === undefined
      ? 1
      : Number(Reflect.apply(strategy.size, undefined, [chunk]));
  if (!Number.isFinite(size) || size < 0)
    throw new RangeError("Invalid chunk size");
  return size;
}
interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
  isSettled(): boolean;
}
function deferred(): Deferred {
  let resolveFn: (() => void) | undefined;
  let rejectFn: ((error: unknown) => void) | undefined;
  let settled = false;
  let promiseRef: Promise<void> | undefined;
  const promise = new Promise<void>((complete, fail) => {
    resolveFn = () => {
      if (!settled) {
        settled = true;
        complete();
      }
    };
    rejectFn = (error: unknown) => {
      if (!settled) {
        settled = true;
        if (promiseRef !== undefined) safePromiseReact(promiseRef, null, noop);
        fail(error);
      }
    };
  });
  promiseRef = promise;
  if (resolveFn === undefined || rejectFn === undefined)
    throw new Error("Deferred initialization invariant");
  return {
    promise,
    resolve: resolveFn,
    reject: rejectFn,
    isSettled: () => settled,
  };
}
function resolvedDeferred(): Deferred {
  const d = deferred();
  d.resolve();
  return d;
}
function rejectedDeferred(error: unknown): Deferred {
  const d = deferred();
  d.reject(error);
  return d;
}
interface QueueEntry<T> {
  readonly value: T;
  readonly size: number;
}
interface InternalReadCallbacks<T> {
  readonly onChunk: (chunk: T) => void;
  readonly onDone: () => void;
  readonly onError: (error: unknown) => void;
}
interface ReadRequest<T> {
  readonly reader: ReadableStreamDefaultReader<T>;
  readonly resolve: (result: StreamRead<T>) => void;
  readonly reject: (error: unknown) => void;
  readonly internal?: InternalReadCallbacks<T>;
}
export type BYOBStreamRead<V extends ArrayBufferView = ArrayBufferView> =
  | { readonly value: V; readonly done: false }
  | { readonly value: V | undefined; readonly done: true };
interface ByteReadRequest {
  readonly resolve: (result: StreamRead<Uint8Array>) => void;
  readonly reject: (error: unknown) => void;
}
interface ReadIntoRequest {
  readonly reader: ReadableStreamBYOBReader;
  readonly resolve: (result: BYOBStreamRead<ArrayBufferView>) => void;
  readonly reject: (error: unknown) => void;
}
interface ByteQueueEntry {
  readonly buffer: ArrayBuffer;
  byteOffset: number;
  byteLength: number;
}
type ViewFactory = (
  buffer: ArrayBuffer,
  byteOffset: number,
  bytesFilled: number,
) => ArrayBufferView;
interface PullIntoDescriptor {
  buffer: ArrayBuffer;
  readonly bufferByteLength: number;
  readonly byteOffset: number;
  readonly byteLength: number;
  bytesFilled: number;
  readonly minimumFill: number;
  readonly elementSize: number;
  readonly createView: ViewFactory;
  readerType: "default" | "byob" | "none";
}
interface ByteStreamHost {
  readonly state: () => "readable" | "closed" | "errored";
  readonly hasDefaultReader: () => boolean;
  readonly hasBYOBReader: () => boolean;
  readonly getNumReadRequests: () => number;
  readonly getNumReadIntoRequests: () => number;
  readonly addReadRequest: (request: ByteReadRequest) => void;
  readonly addReadIntoRequest: (request: ReadIntoRequest) => void;
  readonly fulfillReadRequest: (chunk: Uint8Array, done: boolean) => void;
  readonly fulfillReadIntoRequest: (
    chunk: ArrayBufferView,
    done: boolean,
  ) => void;
  readonly closeStream: () => void;
  readonly errorStream: (error: unknown) => void;
}
interface BYOBReadableStream {
  _state(): "readable" | "closed" | "errored";
  _reason(): unknown;
  _isByteStream(): boolean;
  acquire(reader: ReadableStreamBYOBReader): Promise<void>;
  _releaseBYOB(reader: ReadableStreamBYOBReader): void;
  _readIntoFor(
    reader: ReadableStreamBYOBReader,
    view: ArrayBufferView,
    min: number,
  ): Promise<BYOBStreamRead<ArrayBufferView>>;
  cancelSource(reason: unknown): Promise<void>;
}
const internalToken = Symbol("stream-web-internal");
export function isDetachedBuffer(buffer: ArrayBufferLike): boolean {
  if (
    typeof SharedArrayBuffer !== "undefined" &&
    buffer instanceof SharedArrayBuffer
  )
    return false;
  return Reflect.get(buffer, "detached") === true;
}
function isTransferableArrayBuffer(
  buffer: ArrayBufferLike,
): buffer is ArrayBuffer {
  if (
    typeof SharedArrayBuffer !== "undefined" &&
    buffer instanceof SharedArrayBuffer
  )
    return false;
  if (!(buffer instanceof ArrayBuffer)) return false;
  return Reflect.get(buffer, "detached") !== true;
}
function transferArrayBuffer(buffer: ArrayBuffer): ArrayBuffer {
  const fn: unknown = Reflect.get(buffer, "transfer");
  if (typeof fn !== "function")
    throw new TypeError("ArrayBuffer.prototype.transfer is not available");
  const result: unknown = Reflect.apply(fn, buffer, []);
  if (!(result instanceof ArrayBuffer))
    throw new TypeError("ArrayBuffer transfer failed");
  return result;
}
function cloneAsUint8Array(view: ArrayBufferView): Uint8Array {
  const copy = new Uint8Array(view.byteLength);
  copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return copy;
}
function getViewDescriptorInfo(view: ArrayBufferView): {
  readonly createView: ViewFactory;
  readonly elementSize: number;
} {
  if (view instanceof DataView)
    return {
      createView: (b, o, n) => new DataView(b, o, n),
      elementSize: 1,
    };
  if (view instanceof Uint8Array)
    return {
      createView: (b, o, n) => new Uint8Array(b, o, n),
      elementSize: 1,
    };
  if (view instanceof Int8Array)
    return {
      createView: (b, o, n) => new Int8Array(b, o, n),
      elementSize: 1,
    };
  if (view instanceof Uint8ClampedArray)
    return {
      createView: (b, o, n) => new Uint8ClampedArray(b, o, n),
      elementSize: 1,
    };
  if (view instanceof Int16Array)
    return {
      createView: (b, o, n) => new Int16Array(b, o, n / 2),
      elementSize: 2,
    };
  if (view instanceof Uint16Array)
    return {
      createView: (b, o, n) => new Uint16Array(b, o, n / 2),
      elementSize: 2,
    };
  if (view instanceof Int32Array)
    return {
      createView: (b, o, n) => new Int32Array(b, o, n / 4),
      elementSize: 4,
    };
  if (view instanceof Uint32Array)
    return {
      createView: (b, o, n) => new Uint32Array(b, o, n / 4),
      elementSize: 4,
    };
  if (view instanceof Float32Array)
    return {
      createView: (b, o, n) => new Float32Array(b, o, n / 4),
      elementSize: 4,
    };
  if (view instanceof Float64Array)
    return {
      createView: (b, o, n) => new Float64Array(b, o, n / 8),
      elementSize: 8,
    };
  if (view instanceof BigInt64Array)
    return {
      createView: (b, o, n) => new BigInt64Array(b, o, n / 8),
      elementSize: 8,
    };
  if (view instanceof BigUint64Array)
    return {
      createView: (b, o, n) => new BigUint64Array(b, o, n / 8),
      elementSize: 8,
    };
  const elementSize = Number(Reflect.get(view, "BYTES_PER_ELEMENT") ?? 1);
  const ctor = view.constructor;
  return {
    createView: (b, o, n): ArrayBufferView => {
      const built: unknown = Reflect.construct(ctor, [b, o, n / elementSize]);
      if (!ArrayBuffer.isView(built))
        throw new TypeError("Failed to construct ArrayBufferView");
      return built;
    },
    elementSize,
  };
}
function createViewFromDescriptor(
  desc: PullIntoDescriptor,
  bytesFilled: number,
): ArrayBufferView {
  return desc.createView(desc.buffer, desc.byteOffset, bytesFilled);
}
function validatePositiveInteger(value: unknown, label: string): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0 || Math.trunc(num) !== num)
    throw codedError(
      new TypeError("The property '" + label + "' must be a positive integer"),
      "ERR_INVALID_ARG_VALUE",
    );
  return num;
}
function validateNonNegativeInteger(value: unknown, label: string): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || Math.trunc(num) !== num)
    throw codedError(
      new TypeError(
        "The argument '" + label + "' must be a non-negative integer",
      ),
      "ERR_INVALID_ARG_VALUE",
    );
  return num;
}
interface WriteRequest<T> {
  readonly chunk: T | undefined;
  readonly size: number;
  readonly resolve: (() => void) | undefined;
  readonly reject: ((error: unknown) => void) | undefined;
}
const resolvedVoid: Promise<void> = Promise.resolve();
function isObject(value: unknown): value is object {
  return (
    value !== null && (typeof value === "object" || typeof value === "function")
  );
}
function isThenable(value: unknown): value is PromiseLike<unknown> {
  return isObject(value) && typeof Reflect.get(value, "then") === "function";
}

export interface UnderlyingSource<T> {
  readonly type?: undefined;
  readonly start?:
    ((controller: ReadableStreamDefaultController<T>) => unknown) | undefined;
  readonly pull?:
    ((controller: ReadableStreamDefaultController<T>) => unknown) | undefined;
  readonly cancel?: ((reason: unknown) => unknown) | undefined;
}
export interface UnderlyingByteSource {
  readonly type: "bytes";
  readonly start?: (controller: ReadableByteStreamController) => unknown;
  readonly pull?: (controller: ReadableByteStreamController) => unknown;
  readonly cancel?: (reason: unknown) => unknown;
  readonly autoAllocateChunkSize?: number;
}
export type StreamRead<T> =
  | { readonly value: T; readonly done: false }
  | { readonly value: undefined; readonly done: true };
interface PipeOptions {
  readonly preventAbort?: boolean;
  readonly preventCancel?: boolean;
  readonly preventClose?: boolean;
  readonly signal?: AbortSignal;
}

class ReadableStreamAsyncIterator<T> {
  readonly #stream: ReadableStream<T>;
  readonly #reader: ReadableStreamDefaultReader<T>;
  readonly #preventCancel: boolean;
  #finished = false;
  #ongoing: Promise<unknown> | undefined;

  constructor(stream: ReadableStream<T>, preventCancel: boolean) {
    this.#stream = stream;
    this.#reader = new ReadableStreamDefaultReader<T>(stream);
    this.#preventCancel = preventCancel;
  }

  #enqueueOp<R>(op: () => Promise<R>): Promise<R> {
    const prev = this.#ongoing;
    let runPromise: Promise<R>;
    if (prev === undefined) {
      runPromise = op();
    } else {
      runPromise = new Promise<R>((resolve, reject) => {
        const runNext = (): void => {
          safePromiseReact(
            op(),
            (val) => resolve(val),
            (err) => reject(err),
          );
        };
        safePromiseReact(prev, runNext, runNext);
      });
    }
    const tracked = runPromise;
    this.#ongoing = tracked;
    safePromiseReact(
      tracked,
      () => {
        if (this.#ongoing === tracked) this.#ongoing = undefined;
      },
      () => {
        if (this.#ongoing === tracked) this.#ongoing = undefined;
      },
    );
    return runPromise;
  }

  next(): Promise<IteratorResult<T | undefined>> {
    return this.#enqueueOp<IteratorResult<T | undefined>>(() => {
      if (this.#finished) {
        return Promise.resolve({ value: undefined, done: true });
      }
      return new Promise<IteratorResult<T | undefined>>((resolve, reject) => {
        this.#stream._readInternal(this.#reader, {
          onChunk: (chunk: T): void => {
            safePromiseReact(
              resolvedVoid,
              () => resolve({ value: chunk, done: false }),
              null,
            );
          },
          onDone: (): void => {
            this.#finished = true;
            this.#reader._releaseInternal();
            resolve({ value: undefined, done: true });
          },
          onError: (error: unknown): void => {
            this.#finished = true;
            this.#reader._releaseInternal();
            reject(error);
          },
        });
      });
    });
  }

  return(reason?: unknown): Promise<IteratorResult<T | undefined, unknown>> {
    return this.#enqueueOp<IteratorResult<T | undefined, unknown>>(() => {
      if (this.#finished) {
        return Promise.resolve({ value: reason, done: true });
      }
      this.#finished = true;
      if (!this.#preventCancel) {
        const cancelPromise = this.#stream.cancelSource(reason);
        this.#reader._releaseInternal();
        return new Promise<IteratorResult<T | undefined, unknown>>(
          (resolve, reject) => {
            safePromiseReact(
              cancelPromise,
              () => resolve({ value: reason, done: true }),
              (err: unknown) => reject(err),
            );
          },
        );
      }
      this.#reader._releaseInternal();
      return Promise.resolve({ value: reason, done: true });
    });
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<T | undefined> {
    return this;
  }
}
if (AsyncIteratorPrototype !== null) {
  Object.setPrototypeOf(
    ReadableStreamAsyncIterator.prototype,
    AsyncIteratorPrototype,
  );
  // AsyncIteratorPrototype already provides [Symbol.asyncIterator]() returning `this`.
  Reflect.deleteProperty(
    ReadableStreamAsyncIterator.prototype,
    Symbol.asyncIterator,
  );
  Reflect.deleteProperty(ReadableStreamAsyncIterator.prototype, "constructor");
  Object.defineProperty(ReadableStreamAsyncIterator.prototype, "next", {
    enumerable: true,
  });
  Object.defineProperty(ReadableStreamAsyncIterator.prototype, "return", {
    enumerable: true,
  });
}

export class ReadableStreamDefaultController<T = unknown> {
  readonly #stream: ReadableStream<T>;
  constructor(stream: ReadableStream<T>) {
    this.#stream = stream;
  }
  get desiredSize(): number | null {
    return this.#stream.desiredSize();
  }
  enqueue(chunk: T): void {
    this.#stream.enqueue(chunk);
  }
  close(): void {
    this.#stream.closeSource();
  }
  error(error?: unknown): void {
    this.#stream.errorSource(error);
  }
}

export class ReadableStreamBYOBRequest {
  #controller: ReadableByteStreamController | undefined;
  #view: Uint8Array | null;
  constructor(
    token: symbol,
    controller: ReadableByteStreamController,
    view: Uint8Array,
  ) {
    if (token !== internalToken)
      throw codedError(
        new TypeError("Illegal constructor"),
        "ERR_ILLEGAL_CONSTRUCTOR",
      );
    this.#controller = controller;
    this.#view = view;
  }
  get view(): Uint8Array | null {
    return this.#view;
  }
  respond(bytesWritten: number): void {
    const controller = this.#controller;
    if (controller === undefined)
      throw codedError(
        new TypeError("This BYOB request has been invalidated"),
        "ERR_INVALID_STATE",
      );
    if (this.#view === null || isDetachedBuffer(this.#view.buffer))
      throw codedError(
        new TypeError("The BYOB request view buffer is detached"),
        "ERR_INVALID_STATE",
      );
    const written = validateNonNegativeInteger(bytesWritten, "bytesWritten");
    controller._respond(written);
  }
  respondWithNewView(view: ArrayBufferView): void {
    const controller = this.#controller;
    if (controller === undefined)
      throw codedError(
        new TypeError("This BYOB request has been invalidated"),
        "ERR_INVALID_STATE",
      );
    if (!ArrayBuffer.isView(view))
      throw codedError(
        new TypeError('The "view" argument must be an ArrayBufferView'),
        "ERR_INVALID_ARG_TYPE",
      );
    if (isDetachedBuffer(view.buffer))
      throw codedError(
        new TypeError("The view buffer is detached"),
        "ERR_INVALID_STATE",
      );
    controller._respondWithNewView(view);
  }
  _invalidate(): void {
    this.#controller = undefined;
    this.#view = null;
  }
}

export class ReadableByteStreamController {
  readonly #host: ByteStreamHost;
  #source: UnderlyingByteSource | undefined;
  readonly #strategyHWM: number;
  readonly #autoAllocateChunkSize: number | undefined;
  readonly #queue: ByteQueueEntry[] = [];
  #queueTotalSize = 0;
  readonly #pendingPullIntos: PullIntoDescriptor[] = [];
  #byobRequest: ReadableStreamBYOBRequest | null = null;
  #started = false;
  #closeRequested = false;
  #pulling = false;
  #pullAgain = false;

  constructor(
    token: symbol,
    host: ByteStreamHost,
    source: UnderlyingByteSource,
    highWaterMark: number,
    autoAllocateChunkSize: number | undefined,
  ) {
    if (token !== internalToken)
      throw codedError(
        new TypeError("Illegal constructor"),
        "ERR_ILLEGAL_CONSTRUCTOR",
      );
    this.#host = host;
    this.#source = source;
    this.#strategyHWM = highWaterMark;
    this.#autoAllocateChunkSize = autoAllocateChunkSize;
  }

  get byobRequest(): ReadableStreamBYOBRequest | null {
    if (this.#byobRequest === null) {
      const first = this.#pendingPullIntos[0];
      if (first !== undefined) {
        const view = new Uint8Array(
          first.buffer,
          first.byteOffset + first.bytesFilled,
          first.byteLength - first.bytesFilled,
        );
        this.#byobRequest = new ReadableStreamBYOBRequest(
          internalToken,
          this,
          view,
        );
      }
    }
    return this.#byobRequest;
  }

  get desiredSize(): number | null {
    const state = this.#host.state();
    if (state === "errored") return null;
    if (state === "closed") return 0;
    return this.#strategyHWM - this.#queueTotalSize;
  }

  close(): void {
    if (this.#closeRequested)
      throw codedError(
        new TypeError("Controller is already closed"),
        "ERR_INVALID_STATE",
      );
    if (this.#host.state() !== "readable")
      throw codedError(
        new TypeError("ReadableStream is not readable"),
        "ERR_INVALID_STATE",
      );
    if (this.#queueTotalSize > 0) {
      this.#closeRequested = true;
      return;
    }
    const first = this.#pendingPullIntos[0];
    if (first !== undefined) {
      if (first.bytesFilled % first.elementSize !== 0) {
        const err = new TypeError(
          "Insufficient bytes to fill elements in the given buffer",
        );
        this._error(err);
        throw err;
      }
    }
    this.#clearAlgorithms();
    this.#host.closeStream();
  }

  enqueue(chunk: ArrayBufferView): void {
    if (!ArrayBuffer.isView(chunk))
      throw codedError(
        new TypeError('The "chunk" argument must be an ArrayBufferView'),
        "ERR_INVALID_ARG_TYPE",
      );
    if (chunk.byteLength === 0)
      throw codedError(
        new TypeError("chunk must have non-zero byteLength"),
        "ERR_INVALID_ARG_VALUE",
      );
    if (chunk.buffer.byteLength === 0)
      throw codedError(
        new TypeError("chunk buffer must have non-zero byteLength"),
        "ERR_INVALID_ARG_VALUE",
      );
    if (this.#closeRequested)
      throw codedError(
        new TypeError("Controller is already closed"),
        "ERR_INVALID_STATE",
      );
    if (this.#host.state() !== "readable")
      throw codedError(
        new TypeError("ReadableStream is not readable"),
        "ERR_INVALID_STATE",
      );
    const buffer = chunk.buffer;
    const byteOffset = chunk.byteOffset;
    const byteLength = chunk.byteLength;
    if (!isTransferableArrayBuffer(buffer))
      throw new TypeError("The chunk buffer is detached or not transferable");
    const transferredBuffer = transferArrayBuffer(buffer);
    const first = this.#pendingPullIntos[0];
    if (first !== undefined) {
      if (isDetachedBuffer(first.buffer))
        throw new TypeError("The BYOB request view buffer is detached");
      this.#invalidateBYOBRequest();
      first.buffer = transferArrayBuffer(first.buffer);
      if (first.readerType === "none")
        this.#enqueueDetachedPullIntoToQueue(first);
    }
    if (this.#host.hasDefaultReader()) {
      this.#processReadRequestsUsingQueue();
      if (this.#host.getNumReadRequests() === 0) {
        this.#enqueueChunkToQueue(transferredBuffer, byteOffset, byteLength);
      } else {
        if (this.#pendingPullIntos.length > 0) this.#shiftPendingPullInto();
        const transferredView = new Uint8Array(
          transferredBuffer,
          byteOffset,
          byteLength,
        );
        this.#host.fulfillReadRequest(transferredView, false);
      }
    } else if (this.#host.hasBYOBReader()) {
      this.#enqueueChunkToQueue(transferredBuffer, byteOffset, byteLength);
      this.#processPullIntoDescriptorsUsingQueue();
    } else {
      this.#enqueueChunkToQueue(transferredBuffer, byteOffset, byteLength);
    }
    this.#callPullIfNeeded();
  }

  error(error?: unknown): void {
    this._error(error);
  }

  _onStarted(): void {
    this.#started = true;
    this.#pulling = false;
    this.#pullAgain = false;
    this.#callPullIfNeeded();
  }

  _error(error: unknown): void {
    if (this.#host.state() !== "readable") return;
    this.#clearPendingPullIntos();
    this.#resetQueue();
    this.#clearAlgorithms();
    this.#host.errorStream(error);
  }

  _cancelSteps(reason: unknown): Promise<void> {
    this.#clearPendingPullIntos();
    this.#resetQueue();
    const cancelFn = this.#source?.cancel;
    const source = this.#source;
    this.#clearAlgorithms();
    if (cancelFn === undefined) return resolvedVoid;
    let result: unknown;
    try {
      result = Reflect.apply(cancelFn, source, [reason]);
    } catch (error) {
      return Promise.reject(error);
    }
    return Promise.resolve(result).then(() => undefined);
  }

  _releaseSteps(): void {
    const first = this.#pendingPullIntos[0];
    if (first !== undefined) {
      first.readerType = "none";
      this.#pendingPullIntos.length = 1;
    }
  }

  _pullSteps(readRequest: ByteReadRequest): void {
    if (this.#queueTotalSize > 0) {
      this.#fillReadRequestFromQueue(readRequest);
      return;
    }
    const autoAllocate = this.#autoAllocateChunkSize;
    if (autoAllocate !== undefined) {
      let buffer: ArrayBuffer;
      try {
        buffer = new ArrayBuffer(autoAllocate);
      } catch (error) {
        readRequest.reject(error);
        return;
      }
      this.#pendingPullIntos.push({
        buffer,
        bufferByteLength: autoAllocate,
        byteOffset: 0,
        byteLength: autoAllocate,
        bytesFilled: 0,
        minimumFill: 1,
        elementSize: 1,
        createView: (b, o, n) => new Uint8Array(b, o, n),
        readerType: "default",
      });
    }
    this.#host.addReadRequest(readRequest);
    this.#callPullIfNeeded();
  }

  _pullInto(
    view: ArrayBufferView,
    min: number,
    readIntoRequest: ReadIntoRequest,
  ): void {
    const { createView, elementSize } = getViewDescriptorInfo(view);
    const minimumFill = min * elementSize;
    const byteOffset = view.byteOffset;
    const byteLength = view.byteLength;
    let transferredBuffer: ArrayBuffer;
    try {
      if (!isTransferableArrayBuffer(view.buffer))
        throw new TypeError("The view buffer is detached or not transferable");
      transferredBuffer = transferArrayBuffer(view.buffer);
    } catch (error) {
      readIntoRequest.reject(error);
      return;
    }
    const desc: PullIntoDescriptor = {
      buffer: transferredBuffer,
      bufferByteLength: transferredBuffer.byteLength,
      byteOffset,
      byteLength,
      bytesFilled: 0,
      minimumFill,
      elementSize,
      createView,
      readerType: "byob",
    };
    if (this.#pendingPullIntos.length > 0) {
      this.#pendingPullIntos.push(desc);
      this.#host.addReadIntoRequest(readIntoRequest);
      return;
    }
    if (this.#host.state() === "closed") {
      const emptyView = createViewFromDescriptor(desc, 0);
      readIntoRequest.resolve({ value: emptyView, done: true });
      return;
    }
    if (this.#queueTotalSize > 0) {
      if (this.#fillPullIntoDescriptorFromQueue(desc)) {
        const filledView = createViewFromDescriptor(desc, desc.bytesFilled);
        this.#handleQueueDrain();
        readIntoRequest.resolve({ value: filledView, done: false });
        return;
      }
      if (this.#closeRequested) {
        const err = new TypeError(
          "Insufficient bytes to fill elements in the given buffer",
        );
        this._error(err);
        readIntoRequest.reject(err);
        return;
      }
    }
    this.#pendingPullIntos.push(desc);
    this.#host.addReadIntoRequest(readIntoRequest);
    this.#callPullIfNeeded();
  }

  _respond(bytesWritten: number): void {
    const first = this.#pendingPullIntos[0];
    if (first === undefined)
      throw codedError(
        new TypeError("No pending BYOB request"),
        "ERR_INVALID_STATE",
      );
    const state = this.#host.state();
    if (state === "closed") {
      if (bytesWritten !== 0)
        throw new TypeError("bytesWritten must be 0 when the stream is closed");
    } else {
      if (bytesWritten === 0)
        throw new TypeError(
          "bytesWritten must be greater than 0 when the stream is readable",
        );
      if (first.bytesFilled + bytesWritten > first.byteLength)
        throw new RangeError("bytesWritten is out of range");
    }
    first.buffer = transferArrayBuffer(first.buffer);
    this.#respondInternal(bytesWritten, first);
  }

  _respondWithNewView(view: ArrayBufferView): void {
    const first = this.#pendingPullIntos[0];
    if (first === undefined)
      throw codedError(
        new TypeError("No pending BYOB request"),
        "ERR_INVALID_STATE",
      );
    const state = this.#host.state();
    if (state === "closed") {
      if (view.byteLength !== 0)
        throw new TypeError("The view must be empty when the stream is closed");
    } else {
      if (view.byteLength === 0)
        throw new TypeError(
          "The view must be non-empty when the stream is readable",
        );
    }
    if (first.byteOffset + first.bytesFilled !== view.byteOffset)
      throw new RangeError(
        "The region specified by view does not match byobRequest",
      );
    if (first.bufferByteLength !== view.buffer.byteLength)
      throw new RangeError(
        "The buffer of view has different capacity than byobRequest",
      );
    if (first.bytesFilled + view.byteLength > first.byteLength)
      throw new RangeError(
        "The region specified by view is larger than byobRequest",
      );
    const viewByteLength = view.byteLength;
    if (!isTransferableArrayBuffer(view.buffer))
      throw new TypeError("The view buffer is detached or not transferable");
    first.buffer = transferArrayBuffer(view.buffer);
    this.#respondInternal(viewByteLength, first);
  }

  #respondInternal(
    bytesWritten: number,
    firstDescriptor: PullIntoDescriptor,
  ): void {
    this.#invalidateBYOBRequest();
    if (this.#host.state() === "closed") {
      this.#respondInClosedState(firstDescriptor);
    } else {
      this.#respondInReadableState(bytesWritten, firstDescriptor);
    }
    this.#callPullIfNeeded();
  }

  #respondInClosedState(firstDescriptor: PullIntoDescriptor): void {
    if (firstDescriptor.readerType === "none") this.#shiftPendingPullInto();
    if (this.#host.hasBYOBReader()) {
      while (this.#host.getNumReadIntoRequests() > 0) {
        const pullInto = this.#shiftPendingPullInto();
        if (pullInto === undefined) break;
        this.#commitPullIntoDescriptor(pullInto);
      }
    }
  }

  #respondInReadableState(
    bytesWritten: number,
    pullIntoDescriptor: PullIntoDescriptor,
  ): void {
    this.#fillHeadPullIntoDescriptor(bytesWritten, pullIntoDescriptor);
    if (pullIntoDescriptor.readerType === "none") {
      this.#enqueueDetachedPullIntoToQueue(pullIntoDescriptor);
      this.#processPullIntoDescriptorsUsingQueue();
      return;
    }
    if (pullIntoDescriptor.bytesFilled < pullIntoDescriptor.minimumFill) return;
    this.#shiftPendingPullInto();
    const remainderSize =
      pullIntoDescriptor.bytesFilled % pullIntoDescriptor.elementSize;
    if (remainderSize > 0) {
      const end =
        pullIntoDescriptor.byteOffset + pullIntoDescriptor.bytesFilled;
      const remainder = pullIntoDescriptor.buffer.slice(
        end - remainderSize,
        end,
      );
      this.#enqueueChunkToQueue(remainder, 0, remainder.byteLength);
    }
    pullIntoDescriptor.bytesFilled -= remainderSize;
    this.#commitPullIntoDescriptor(pullIntoDescriptor);
    this.#processPullIntoDescriptorsUsingQueue();
  }

  #commitPullIntoDescriptor(desc: PullIntoDescriptor): void {
    const done = this.#host.state() === "closed";
    if (desc.readerType === "default") {
      const filledView = new Uint8Array(
        desc.buffer,
        desc.byteOffset,
        desc.bytesFilled,
      );
      this.#host.fulfillReadRequest(filledView, done);
    } else {
      const filledView = createViewFromDescriptor(desc, desc.bytesFilled);
      this.#host.fulfillReadIntoRequest(filledView, done);
    }
  }

  #fillHeadPullIntoDescriptor(
    size: number,
    pullIntoDescriptor: PullIntoDescriptor,
  ): void {
    pullIntoDescriptor.bytesFilled += size;
  }

  #enqueueChunkToQueue(
    buffer: ArrayBuffer,
    byteOffset: number,
    byteLength: number,
  ): void {
    this.#queue.push({ buffer, byteOffset, byteLength });
    this.#queueTotalSize += byteLength;
  }

  #enqueueClonedChunkToQueue(
    buffer: ArrayBuffer,
    byteOffset: number,
    byteLength: number,
  ): void {
    const cloned = buffer.slice(byteOffset, byteOffset + byteLength);
    this.#enqueueChunkToQueue(cloned, 0, byteLength);
  }

  #enqueueDetachedPullIntoToQueue(desc: PullIntoDescriptor): void {
    if (desc.bytesFilled > 0)
      this.#enqueueClonedChunkToQueue(
        desc.buffer,
        desc.byteOffset,
        desc.bytesFilled,
      );
    this.#shiftPendingPullInto();
  }

  #fillPullIntoDescriptorFromQueue(desc: PullIntoDescriptor): boolean {
    const maxBytesToCopy = Math.min(
      this.#queueTotalSize,
      desc.byteLength - desc.bytesFilled,
    );
    const maxBytesFilled = desc.bytesFilled + maxBytesToCopy;
    let totalBytesToCopyRemaining = maxBytesToCopy;
    let ready = false;
    const remainderBytes = maxBytesFilled % desc.elementSize;
    const maxAlignedBytes = maxBytesFilled - remainderBytes;
    if (maxAlignedBytes >= desc.minimumFill) {
      totalBytesToCopyRemaining = maxAlignedBytes - desc.bytesFilled;
      ready = true;
    }
    const dest = new Uint8Array(desc.buffer);
    while (totalBytesToCopyRemaining > 0) {
      const head = this.#queue[0];
      if (head === undefined) break;
      const bytesToCopy = Math.min(totalBytesToCopyRemaining, head.byteLength);
      const destStart = desc.byteOffset + desc.bytesFilled;
      dest.set(
        new Uint8Array(head.buffer, head.byteOffset, bytesToCopy),
        destStart,
      );
      if (head.byteLength === bytesToCopy) {
        this.#queue.shift();
      } else {
        head.byteOffset += bytesToCopy;
        head.byteLength -= bytesToCopy;
      }
      this.#queueTotalSize -= bytesToCopy;
      this.#fillHeadPullIntoDescriptor(bytesToCopy, desc);
      totalBytesToCopyRemaining -= bytesToCopy;
    }
    return ready;
  }

  #fillReadRequestFromQueue(readRequest: ByteReadRequest): void {
    const entry = this.#queue.shift();
    if (entry === undefined) return;
    this.#queueTotalSize -= entry.byteLength;
    this.#handleQueueDrain();
    const view = new Uint8Array(
      entry.buffer,
      entry.byteOffset,
      entry.byteLength,
    );
    readRequest.resolve({ value: view, done: false });
  }

  #processReadRequestsUsingQueue(): void {
    while (this.#host.getNumReadRequests() > 0) {
      if (this.#queueTotalSize === 0) return;
      const entry = this.#queue.shift();
      if (entry === undefined) return;
      this.#queueTotalSize -= entry.byteLength;
      this.#handleQueueDrain();
      const view = new Uint8Array(
        entry.buffer,
        entry.byteOffset,
        entry.byteLength,
      );
      this.#host.fulfillReadRequest(view, false);
    }
  }

  #processPullIntoDescriptorsUsingQueue(): void {
    const filled: PullIntoDescriptor[] = [];
    while (this.#pendingPullIntos.length > 0) {
      if (this.#queueTotalSize === 0) break;
      const desc = this.#pendingPullIntos[0];
      if (desc === undefined) break;
      if (this.#fillPullIntoDescriptorFromQueue(desc)) {
        const shifted = this.#shiftPendingPullInto();
        if (shifted !== undefined) filled.push(shifted);
      } else {
        break;
      }
    }
    for (const desc of filled) {
      this.#commitPullIntoDescriptor(desc);
    }
  }

  #handleQueueDrain(): void {
    if (this.#queueTotalSize === 0 && this.#closeRequested) {
      this.#clearAlgorithms();
      this.#host.closeStream();
    } else {
      this.#callPullIfNeeded();
    }
  }

  #shiftPendingPullInto(): PullIntoDescriptor | undefined {
    this.#invalidateBYOBRequest();
    return this.#pendingPullIntos.shift();
  }

  #invalidateBYOBRequest(): void {
    if (this.#byobRequest !== null) {
      this.#byobRequest._invalidate();
      this.#byobRequest = null;
    }
  }

  #clearPendingPullIntos(): void {
    this.#invalidateBYOBRequest();
    this.#pendingPullIntos.length = 0;
  }

  #resetQueue(): void {
    this.#queue.length = 0;
    this.#queueTotalSize = 0;
  }

  #clearAlgorithms(): void {
    this.#source = undefined;
  }

  #shouldCallPull(): boolean {
    if (this.#host.state() !== "readable") return false;
    if (this.#closeRequested) return false;
    if (!this.#started) return false;
    if (this.#host.hasDefaultReader() && this.#host.getNumReadRequests() > 0)
      return true;
    if (this.#host.hasBYOBReader() && this.#host.getNumReadIntoRequests() > 0)
      return true;
    const desired = this.desiredSize;
    return desired !== null && desired > 0;
  }

  #callPullIfNeeded(): void {
    if (!this.#shouldCallPull()) return;
    if (this.#pulling) {
      this.#pullAgain = true;
      return;
    }
    const pullFn = this.#source?.pull;
    if (pullFn === undefined) return;
    this.#pulling = true;
    let result: unknown;
    try {
      result = Reflect.apply(pullFn, this.#source, [this]);
    } catch (error) {
      this.#pulling = false;
      this._error(error);
      return;
    }
    void Promise.resolve(result).then(
      (): void => {
        this.#pulling = false;
        if (this.#pullAgain) {
          this.#pullAgain = false;
          this.#callPullIfNeeded();
        }
      },
      (error: unknown): void => {
        this.#pulling = false;
        this._error(error);
      },
    );
  }
}

export class ReadableStream<T = unknown> {
  static from<U>(
    iterable: Iterable<U> | AsyncIterable<U>,
  ): ReadableStream<Awaited<U>> {
    if (
      iterable === null ||
      (typeof iterable !== "object" && typeof iterable !== "function")
    )
      throw new TypeError("The argument must be iterable");
    const source = Object(iterable);
    const iteratorMethod: unknown =
      Reflect.get(source, Symbol.asyncIterator, iterable) ??
      Reflect.get(source, Symbol.iterator, iterable);
    if (typeof iteratorMethod !== "function")
      throw Object.assign(new TypeError("The argument must be iterable"), {
        code: "ERR_ARG_NOT_ITERABLE",
      });
    const iterator: unknown = Reflect.apply(iteratorMethod, iterable, []);
    if (!isObject(iterator))
      throw codedError(
        new TypeError(
          "Invalid state: The iterator method must return an object",
        ),
        "ERR_INVALID_STATE",
      );
    const next: unknown = Reflect.get(iterator, "next");
    const stream = new ReadableStream<Awaited<U>>(
      {
        async pull(controller): Promise<void> {
          if (typeof next !== "function")
            throw new TypeError("The iterator next method must be callable");
          const result: unknown = await Reflect.apply(next, iterator, []);
          if (result === null || typeof result !== "object")
            throw codedError(
              new TypeError(
                "Invalid state: The iterator next result must be an object",
              ),
              "ERR_INVALID_STATE",
            );
          if (Reflect.get(result, "done")) {
            if (stream.#state === "readable") controller.close();
          } else {
            // Per WHATWG Streams ReadableStreamFromIterable + WebIDL
            // async_sequence ("get the next value"), reacting to the iterator
            // result promise adopts promise/thenable chunks from either kind
            // of iterator.
            const value: unknown = Reflect.get(result, "value");
            const chunk = isObject(value) ? await value : value;
            if (stream.#state === "readable")
              Reflect.apply(controller.enqueue, controller, [chunk]);
          }
        },
        async cancel(reason): Promise<void> {
          const method: unknown = Reflect.get(iterator, "return");
          if (method === undefined) return;
          if (typeof method !== "function")
            throw new TypeError("The iterator return method must be callable");
          const result: unknown = await Reflect.apply(method, iterator, [
            reason,
          ]);
          if (result === null || typeof result !== "object")
            throw codedError(
              new TypeError(
                "Invalid state: The iterator return result must be an object",
              ),
              "ERR_INVALID_STATE",
            );
        },
      },
      { highWaterMark: 0 },
    );
    return stream;
  }

  readonly #source: UnderlyingSource<T>;
  readonly #strategy: Strategy<T>;
  readonly #mark: number;
  readonly #queue: (QueueEntry<T> | undefined)[] = [];
  #queueHead = 0;
  readonly #pendingReads: (ReadRequest<T> | undefined)[] = [];
  #pendingHead = 0;
  readonly #pendingByteReads: (ByteReadRequest | undefined)[] = [];
  #pendingByteHead = 0;
  readonly #pendingReadIntos: (ReadIntoRequest | undefined)[] = [];
  #pendingReadIntoHead = 0;
  readonly #closed = deferred();
  readonly #controller: ReadableStreamDefaultController<T> | undefined;
  readonly #byteController: ReadableByteStreamController | undefined;
  #length = 0;
  #state: "readable" | "closed" | "errored" = "readable";
  #reason: unknown;
  #reader:
    ReadableStreamDefaultReader<T> | ReadableStreamBYOBReader | undefined;
  #closing = false;
  #started = false;
  #pulling = false;
  #pullAgain = false;
  readonly #onPullFulfilled = (): void => {
    this.#pulling = false;
    if (this.#pullAgain) {
      this.#pullAgain = false;
      this.#pull();
    }
  };
  readonly #onPullRejected = (error: unknown): void => {
    this.#pulling = false;
    this.errorSource(error);
  };
  constructor(source: UnderlyingByteSource, strategy?: Strategy<Uint8Array>);
  constructor(source?: UnderlyingSource<T>, strategy?: Strategy<T>);
  constructor(
    source?: UnderlyingSource<T> | UnderlyingByteSource,
    strategy?: Strategy<T>,
  ) {
    // Per WHATWG Streams: QueuingStrategy is converted at the WebIDL layer
    // before underlyingSource is converted in prose.
    let hwmNumber: number | undefined;
    let rawSize: unknown;
    if (strategy !== undefined && strategy !== null) {
      if (!isObject(strategy)) {
        throw new TypeError("Queuing strategy must be an object");
      }
      const rawHwm: unknown = Reflect.get(strategy, "highWaterMark");
      hwmNumber = rawHwm === undefined ? undefined : Number(rawHwm);
      rawSize = Reflect.get(strategy, "size");
      if (rawSize !== undefined && typeof rawSize !== "function") {
        throw new TypeError("strategy.size must be a function");
      }
    }
    if (source === null || (source !== undefined && !isObject(source))) {
      throw new TypeError("Underlying source must be an object");
    }
    const sourceObj: object | undefined = source;
    const rawSourceType: unknown =
      sourceObj === undefined ? undefined : Reflect.get(sourceObj, "type");
    const sourceType =
      rawSourceType === undefined ? undefined : String(rawSourceType);
    if (sourceType !== undefined && sourceType !== "bytes") {
      throw codedError(
        new TypeError(
          "The property 'source.type' is invalid. Received '" +
            sourceType +
            "'",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    if (sourceType === "bytes" && sourceObj !== undefined) {
      if (rawSize !== undefined)
        throw codedError(
          new RangeError(
            "The property 'strategy.size' is invalid for a byte stream",
          ),
          "ERR_INVALID_ARG_VALUE",
        );
      const startFn = extractOptionalCallback(sourceObj, "start");
      const pullFn = extractOptionalCallback(sourceObj, "pull");
      const cancelFn = extractOptionalCallback(sourceObj, "cancel");
      const autoAllocateRaw: unknown = Reflect.get(
        sourceObj,
        "autoAllocateChunkSize",
      );
      const autoAllocateChunkSize =
        autoAllocateRaw === undefined
          ? undefined
          : validatePositiveInteger(
              autoAllocateRaw,
              "source.autoAllocateChunkSize",
            );
      const mark = highWater(hwmNumber, 0);
      this.#strategy = { highWaterMark: mark };
      this.#source = {};
      this.#mark = mark;
      this.#controller = undefined;
      const normalizedByteSource: UnderlyingByteSource = {
        type: "bytes",
        ...(autoAllocateChunkSize === undefined
          ? {}
          : { autoAllocateChunkSize }),
        ...(startFn === undefined ? {} : { start: (c) => startFn(c) }),
        ...(pullFn === undefined ? {} : { pull: (c) => pullFn(c) }),
        ...(cancelFn === undefined ? {} : { cancel: (r) => cancelFn(r) }),
      };
      const host: ByteStreamHost = {
        state: () => this.#state,
        hasDefaultReader: () =>
          this.#reader instanceof ReadableStreamDefaultReader,
        hasBYOBReader: () => this.#reader instanceof ReadableStreamBYOBReader,
        getNumReadRequests: () =>
          this.#pendingByteReads.length - this.#pendingByteHead,
        getNumReadIntoRequests: () =>
          this.#pendingReadIntos.length - this.#pendingReadIntoHead,
        addReadRequest: (request: ByteReadRequest): void => {
          this.#pendingByteReads.push(request);
        },
        addReadIntoRequest: (request: ReadIntoRequest): void => {
          this.#pendingReadIntos.push(request);
        },
        fulfillReadRequest: (chunk: Uint8Array, done: boolean): void => {
          const req = this.#shiftPendingByteRead();
          if (req === undefined) return;
          if (done) req.resolve({ value: undefined, done: true });
          else req.resolve({ value: chunk, done: false });
        },
        fulfillReadIntoRequest: (
          chunk: ArrayBufferView,
          done: boolean,
        ): void => {
          const req = this.#shiftPendingReadInto();
          if (req === undefined) return;
          if (done) req.resolve({ value: chunk, done: true });
          else req.resolve({ value: chunk, done: false });
        },
        closeStream: (): void => this._closeFromByteController(),
        errorStream: (error: unknown): void =>
          this._errorFromByteController(error),
      };
      const byteController = new ReadableByteStreamController(
        internalToken,
        host,
        normalizedByteSource,
        mark,
        autoAllocateChunkSize,
      );
      this.#byteController = byteController;
      const started = normalizedByteSource.start?.(byteController);
      safePromiseReact(
        Promise.resolve(started),
        (): void => byteController._onStarted(),
        (error: unknown): void => byteController._error(error),
      );
      return;
    }
    const startFn =
      sourceObj === undefined
        ? undefined
        : extractOptionalCallback1(sourceObj, "start");
    const pullFn =
      sourceObj === undefined
        ? undefined
        : extractOptionalCallback1(sourceObj, "pull");
    const cancelFn =
      sourceObj === undefined
        ? undefined
        : extractOptionalCallback1(sourceObj, "cancel");
    const mark = highWater(hwmNumber, 1);
    this.#strategy =
      typeof rawSize === "function"
        ? {
            highWaterMark: mark,
            size: (chunk: T): number =>
              Number(Reflect.apply(rawSize, undefined, [chunk])),
          }
        : { highWaterMark: mark };
    this.#source = {
      ...(startFn === undefined ? {} : { start: startFn }),
      ...(pullFn === undefined ? {} : { pull: pullFn }),
      ...(cancelFn === undefined ? {} : { cancel: cancelFn }),
    };
    this.#mark = mark;
    const defaultController = new ReadableStreamDefaultController<T>(this);
    this.#controller = defaultController;
    this.#byteController = undefined;
    const started = startFn?.(defaultController);
    safePromiseReact(
      Promise.resolve(started),
      (): void => {
        this.#started = true;
        this.#pull();
      },
      (error: unknown): void => this.errorSource(error),
    );
  }
  static _isReadableStream<R = unknown>(
    value: unknown,
  ): value is ReadableStream<R> {
    return isObject(value) && #reader in value;
  }
  _canCloseOrEnqueue(): boolean {
    return this.#state === "readable" && !this.#closing;
  }
  _state(): "readable" | "closed" | "errored" {
    return this.#state;
  }
  _reason(): unknown {
    return this.#reason;
  }
  _isByteStream(): boolean {
    return this.#byteController !== undefined;
  }
  _closeFromByteController(): void {
    if (this.#state !== "readable") return;
    this.#state = "closed";
    this.#closed.resolve();
    this.#reader?._resolveClosed();
    if (this.#reader instanceof ReadableStreamDefaultReader)
      this.#resolvePendingByteReadsDone();
  }
  _errorFromByteController(error: unknown): void {
    if (this.#state !== "readable") return;
    this.#state = "errored";
    this.#reason = error;
    this.#closed.reject(error);
    this.#reader?._rejectClosed(error);
    this.#rejectPendingByteReads(error);
    this.#rejectPendingReadIntos(error);
  }
  get locked(): boolean {
    return this.#reader !== undefined;
  }
  getReader(options: { readonly mode: "byob" }): ReadableStreamBYOBReader;
  getReader(options?: {
    readonly mode?: undefined;
  }): ReadableStreamDefaultReader<T>;
  getReader(options?: {
    readonly mode?: unknown;
  }): ReadableStreamDefaultReader<T> | ReadableStreamBYOBReader;
  getReader(options?: {
    readonly mode?: unknown;
  }): ReadableStreamDefaultReader<T> | ReadableStreamBYOBReader {
    if (options !== undefined && options !== null) {
      if (!isObject(options))
        throw codedError(
          new TypeError('The "options" argument must be of type object'),
          "ERR_INVALID_ARG_TYPE",
        );
      const rawMode: unknown = Reflect.get(options, "mode");
      if (rawMode !== undefined) {
        const mode = String(rawMode);
        if (mode === "byob") {
          return new ReadableStreamBYOBReader(this);
        }
        throw codedError(
          new TypeError(
            "The property 'options.mode' is invalid. Received '" + mode + "'",
          ),
          "ERR_INVALID_ARG_VALUE",
        );
      }
    }
    return new ReadableStreamDefaultReader<T>(this);
  }
  acquire(
    reader: ReadableStreamDefaultReader<T> | ReadableStreamBYOBReader,
  ): Promise<void> {
    if (this.locked)
      throw codedError(
        new TypeError("ReadableStream is locked"),
        "ERR_INVALID_STATE",
      );
    this.#reader = reader;
    return this.#closed.promise;
  }
  release(reader: ReadableStreamDefaultReader<T>): void {
    if (this.#reader === reader) {
      this.#byteController?._releaseSteps();
      this.#reader = undefined;
      const err = new TypeError("Reader was released");
      this.#rejectPendingReads(err);
      this.#rejectPendingByteReads(err);
    }
  }
  _releaseBYOB(reader: ReadableStreamBYOBReader): void {
    if (this.#reader === reader) {
      this.#byteController?._releaseSteps();
      this.#reader = undefined;
      this.#rejectPendingReadIntos(new TypeError("Reader was released"));
    }
  }
  desiredSize(): number | null {
    if (this.#state === "errored") return null;
    return this.#state === "closed" ? 0 : this.#mark - this.#length;
  }
  #queueLength(): number {
    return this.#queue.length - this.#queueHead;
  }
  #pendingCount(): number {
    return this.#pendingReads.length - this.#pendingHead;
  }
  #shiftPendingRead(): ReadRequest<T> | undefined {
    if (this.#pendingHead >= this.#pendingReads.length) return undefined;
    const req = this.#pendingReads[this.#pendingHead];
    this.#pendingReads[this.#pendingHead] = undefined;
    this.#pendingHead++;
    if (this.#pendingHead >= this.#pendingReads.length) {
      this.#pendingReads.length = 0;
      this.#pendingHead = 0;
    } else if (
      this.#pendingHead >= 64 &&
      this.#pendingHead * 2 >= this.#pendingReads.length
    ) {
      this.#pendingReads.splice(0, this.#pendingHead);
      this.#pendingHead = 0;
    }
    return req;
  }
  #resolvePendingReadsDone(): void {
    while (this.#pendingHead < this.#pendingReads.length) {
      const req = this.#shiftPendingRead();
      if (req === undefined) continue;
      if (req.internal !== undefined) req.internal.onDone();
      else req.resolve({ value: undefined, done: true });
    }
  }
  #rejectPendingReads(error: unknown): void {
    while (this.#pendingHead < this.#pendingReads.length) {
      const req = this.#shiftPendingRead();
      if (req === undefined) continue;
      if (req.internal !== undefined) req.internal.onError(error);
      else req.reject(error);
    }
  }
  #shiftPendingByteRead(): ByteReadRequest | undefined {
    if (this.#pendingByteHead >= this.#pendingByteReads.length)
      return undefined;
    const req = this.#pendingByteReads[this.#pendingByteHead];
    this.#pendingByteReads[this.#pendingByteHead] = undefined;
    this.#pendingByteHead++;
    if (this.#pendingByteHead >= this.#pendingByteReads.length) {
      this.#pendingByteReads.length = 0;
      this.#pendingByteHead = 0;
    } else if (
      this.#pendingByteHead >= 64 &&
      this.#pendingByteHead * 2 >= this.#pendingByteReads.length
    ) {
      this.#pendingByteReads.splice(0, this.#pendingByteHead);
      this.#pendingByteHead = 0;
    }
    return req;
  }
  #resolvePendingByteReadsDone(): void {
    while (this.#pendingByteHead < this.#pendingByteReads.length) {
      const req = this.#shiftPendingByteRead();
      req?.resolve({ value: undefined, done: true });
    }
  }
  #rejectPendingByteReads(error: unknown): void {
    while (this.#pendingByteHead < this.#pendingByteReads.length) {
      const req = this.#shiftPendingByteRead();
      req?.reject(error);
    }
  }
  #shiftPendingReadInto(): ReadIntoRequest | undefined {
    if (this.#pendingReadIntoHead >= this.#pendingReadIntos.length)
      return undefined;
    const req = this.#pendingReadIntos[this.#pendingReadIntoHead];
    this.#pendingReadIntos[this.#pendingReadIntoHead] = undefined;
    this.#pendingReadIntoHead++;
    if (this.#pendingReadIntoHead >= this.#pendingReadIntos.length) {
      this.#pendingReadIntos.length = 0;
      this.#pendingReadIntoHead = 0;
    } else if (
      this.#pendingReadIntoHead >= 64 &&
      this.#pendingReadIntoHead * 2 >= this.#pendingReadIntos.length
    ) {
      this.#pendingReadIntos.splice(0, this.#pendingReadIntoHead);
      this.#pendingReadIntoHead = 0;
    }
    return req;
  }
  #resolvePendingReadIntosDone(): void {
    while (this.#pendingReadIntoHead < this.#pendingReadIntos.length) {
      const req = this.#shiftPendingReadInto();
      req?.resolve({ value: undefined, done: true });
    }
  }
  #rejectPendingReadIntos(error: unknown): void {
    while (this.#pendingReadIntoHead < this.#pendingReadIntos.length) {
      const req = this.#shiftPendingReadInto();
      req?.reject(error);
    }
  }
  #queueShift(): QueueEntry<T> | undefined {
    if (this.#queueHead >= this.#queue.length) return undefined;
    const entry = this.#queue[this.#queueHead];
    this.#queue[this.#queueHead] = undefined;
    this.#queueHead++;
    if (this.#queueHead >= this.#queue.length) {
      this.#queue.length = 0;
      this.#queueHead = 0;
    } else if (
      this.#queueHead >= 64 &&
      this.#queueHead * 2 >= this.#queue.length
    ) {
      this.#queue.splice(0, this.#queueHead);
      this.#queueHead = 0;
    }
    return entry;
  }
  #queueClear(): void {
    this.#queue.length = 0;
    this.#queueHead = 0;
  }
  #pull(): void {
    if (
      !this.#started ||
      this.#closing ||
      this.#state !== "readable" ||
      (this.#pendingCount() === 0 && this.#length >= this.#mark) ||
      this.#source.pull === undefined
    ) {
      return;
    }
    if (this.#pulling) {
      this.#pullAgain = true;
      return;
    }
    const controller = this.#controller;
    if (controller === undefined) return;
    this.#pulling = true;
    let result: unknown;
    try {
      result = this.#source.pull(controller);
    } catch (error) {
      this.#pulling = false;
      this.errorSource(error);
      return;
    }
    safePromiseReact(
      resolvedOrPromise(result),
      this.#onPullFulfilled,
      this.#onPullRejected,
    );
  }
  enqueue(chunk: T): void {
    if (this.#closing || this.#state !== "readable")
      throw new TypeError("ReadableStream cannot enqueue");
    const waiter = this.#shiftPendingRead();
    if (waiter !== undefined) {
      if (waiter.internal !== undefined) waiter.internal.onChunk(chunk);
      else waiter.resolve({ value: chunk, done: false });
      this.#pull();
      return;
    }
    try {
      const size = sizeOf(chunk, this.#strategy);
      this.#queue.push({ value: chunk, size });
      this.#length += size;
      this.#pull();
    } catch (error) {
      this.errorSource(error);
      throw error;
    }
  }
  closeSource(): void {
    if (this.#closing || this.#state !== "readable")
      throw new TypeError("ReadableStream cannot close");
    this.#closing = true;
    this.#closeIfDrained();
  }
  #closeIfDrained(): void {
    if (!this.#closing || this.#queueLength() !== 0) return;
    this.#state = "closed";
    this.#closed.resolve();
    this.#reader?._resolveClosed();
    this.#resolvePendingReadsDone();
  }
  errorSource(error: unknown): void {
    if (this.#state !== "readable") return;
    this.#state = "errored";
    this.#reason = error;
    this.#queueClear();
    this.#length = 0;
    this.#closed.reject(error);
    this.#reader?._rejectClosed(error);
    this.#rejectPendingReads(error);
  }
  _tryReadSync(
    reader: ReadableStreamDefaultReader<T>,
  ): { readonly value: T } | undefined {
    if (this.#byteController !== undefined) return undefined;
    if (this.#reader !== reader || this.#state !== "readable") return undefined;
    const entry = this.#queueShift();
    if (entry === undefined) return undefined;
    disturbReadableStream(this);
    this.#length -= entry.size;
    if (this.#length < 0) this.#length = 0;
    this.#closeIfDrained();
    this.#pull();
    return { value: entry.value };
  }
  _readInternal(
    reader: ReadableStreamDefaultReader<T>,
    callbacks: InternalReadCallbacks<T>,
  ): void {
    disturbReadableStream(this);
    if (this.#reader !== reader) {
      callbacks.onError(new TypeError("Reader was released"));
      return;
    }
    if (this.#state === "errored") {
      callbacks.onError(this.#reason);
      return;
    }
    if (this.#state === "closed") {
      callbacks.onDone();
      return;
    }
    const byteController = this.#byteController;
    if (byteController !== undefined) {
      byteController._pullSteps({
        resolve: (result: StreamRead<Uint8Array>): void => {
          if (result.done) callbacks.onDone();
          else Reflect.apply(callbacks.onChunk, undefined, [result.value]);
        },
        reject: callbacks.onError,
      });
      return;
    }
    const entry = this.#queueShift();
    if (entry !== undefined) {
      this.#length -= entry.size;
      if (this.#length < 0) this.#length = 0;
      this.#closeIfDrained();
      callbacks.onChunk(entry.value);
      this.#pull();
      return;
    }
    this.#pendingReads.push({
      reader,
      resolve: noop,
      reject: noop,
      internal: callbacks,
    });
    this.#pull();
  }
  readFor(reader: ReadableStreamDefaultReader<T>): Promise<StreamRead<T>> {
    disturbReadableStream(this);
    if (this.#reader !== reader)
      return Promise.reject(new TypeError("Reader was released"));
    if (this.#state === "errored") return Promise.reject(this.#reason);
    if (this.#state === "closed")
      return Promise.resolve({ value: undefined, done: true });
    const byteController = this.#byteController;
    if (byteController !== undefined) {
      return new Promise<StreamRead<T>>((resolve, reject) => {
        byteController._pullSteps({
          resolve: (result: StreamRead<Uint8Array>): void => {
            Reflect.apply(resolve, undefined, [result]);
          },
          reject,
        });
      });
    }
    const entry = this.#queueShift();
    if (entry !== undefined) {
      this.#length -= entry.size;
      if (this.#length < 0) this.#length = 0;
      this.#closeIfDrained();
      this.#pull();
      return Promise.resolve({ value: entry.value, done: false });
    }
    return new Promise<StreamRead<T>>((resolve, reject) => {
      this.#pendingReads.push({ reader, resolve, reject });
      this.#pull();
    });
  }
  _readIntoFor(
    reader: ReadableStreamBYOBReader,
    view: ArrayBufferView,
    min: number,
  ): Promise<BYOBStreamRead<ArrayBufferView>> {
    disturbReadableStream(this);
    if (this.#reader !== reader)
      return Promise.reject(new TypeError("Reader was released"));
    if (this.#state === "errored") return Promise.reject(this.#reason);
    const byteController = this.#byteController;
    if (byteController === undefined)
      return Promise.reject(new TypeError("Stream is not a byte stream"));
    return new Promise<BYOBStreamRead<ArrayBufferView>>((resolve, reject) => {
      byteController._pullInto(view, min, { reader, resolve, reject });
    });
  }
  async cancel(reason?: unknown): Promise<void> {
    if (this.locked) throw new TypeError("ReadableStream is locked");
    await this.cancelSource(reason);
  }
  async cancelSource(reason: unknown): Promise<void> {
    disturbReadableStream(this);
    if (this.#state === "closed") return;
    if (this.#state === "errored") throw this.#reason;
    if (this.#byteController !== undefined) {
      this._closeFromByteController();
      this.#resolvePendingReadIntosDone();
      await this.#byteController._cancelSteps(reason);
      return;
    }
    this.#closing = true;
    this.#queueClear();
    this.#length = 0;
    this.#closeIfDrained();
    await this.#source.cancel?.(reason);
  }
  tee(): [ReadableStream<T>, ReadableStream<T>] {
    if (!isObject(this) || !(#reader in this))
      throw Object.assign(
        new TypeError('Value of "this" must be a ReadableStream'),
        {
          code: "ERR_INVALID_THIS",
        },
      );
    if (this.#reader !== undefined)
      throw codedError(
        new TypeError("Invalid state: ReadableStream is locked"),
        "ERR_INVALID_STATE",
      );
    if (this.#byteController !== undefined) {
      return this.#teeByteStream();
    }
    const source = this;
    const reader = new ReadableStreamDefaultReader<T>(source);
    const cancellation = deferred();
    let reading = false;
    let readAgain = false;
    let canceled1 = false;
    let canceled2 = false;
    let reason1: unknown;
    let reason2: unknown;

    function sourceFailed(error: unknown): void {
      left.errorSource(error);
      right.errorSource(error);
      if (!canceled1 || !canceled2) cancellation.resolve();
    }
    function pullAlgorithm(): Promise<void> {
      if (reading) {
        readAgain = true;
        return resolvedVoid;
      }
      reading = true;
      source._readInternal(reader, {
        onChunk(chunk: T): void {
          safePromiseReact(resolvedVoid, () => {
            readAgain = false;
            if (!canceled1 && left.#state === "readable" && !left.#closing) {
              left.enqueue(chunk);
            }
            if (!canceled2 && right.#state === "readable" && !right.#closing) {
              right.enqueue(chunk);
            }
            reading = false;
            if (readAgain) void pullAlgorithm();
          });
        },
        onDone(): void {
          reading = false;
          if (!canceled1 && left.#state === "readable" && !left.#closing) {
            left.closeSource();
          }
          if (!canceled2 && right.#state === "readable" && !right.#closing) {
            right.closeSource();
          }
          if (!canceled1 || !canceled2) cancellation.resolve();
        },
        onError(): void {
          reading = false;
        },
      });
      return resolvedVoid;
    }
    function cancelBranch(): Promise<void> {
      if (canceled1 && canceled2) {
        safePromiseReact(
          source.cancelSource([reason1, reason2]),
          () => cancellation.resolve(),
          (err: unknown) => cancellation.reject(err),
        );
      }
      return cancellation.promise;
    }
    const left = new ReadableStream<T>({
      type: undefined,
      start: undefined,
      pull: pullAlgorithm,
      cancel(reason): Promise<void> {
        canceled1 = true;
        reason1 = reason;
        return cancelBranch();
      },
    });
    const right = new ReadableStream<T>({
      type: undefined,
      start: undefined,
      pull: pullAlgorithm,
      cancel(reason): Promise<void> {
        canceled2 = true;
        reason2 = reason;
        return cancelBranch();
      },
    });
    safePromiseReact(reader.closed, null, sourceFailed);
    return [left, right];
  }
  #teeByteStream(): [ReadableStream<T>, ReadableStream<T>] {
    const source = this;
    let reader: ReadableStreamDefaultReader<T> | ReadableStreamBYOBReader =
      source.getReader();
    let reading = false;
    let readAgainForBranch1 = false;
    let readAgainForBranch2 = false;
    let canceled1 = false;
    let canceled2 = false;
    let reason1: unknown;
    let reason2: unknown;
    const cancelPromise = deferred();
    let branch1Controller: ReadableByteStreamController | undefined;
    let branch2Controller: ReadableByteStreamController | undefined;

    function forwardReaderError(
      thisReader: ReadableStreamDefaultReader<T> | ReadableStreamBYOBReader,
    ): void {
      void thisReader.closed.catch((reason: unknown) => {
        if (thisReader !== reader) return;
        branch1Controller?.error(reason);
        branch2Controller?.error(reason);
        if (!canceled1 || !canceled2) cancelPromise.resolve();
      });
    }

    function cancelWithCloneError(error: unknown): void {
      branch1Controller?.error(error);
      branch2Controller?.error(error);
      void source.cancelSource(error).then(
        () => cancelPromise.resolve(),
        (cancelErr: unknown) => cancelPromise.reject(cancelErr),
      );
    }

    function pullWithDefaultReader(): void {
      if (reader instanceof ReadableStreamBYOBReader) {
        reader.releaseLock();
        reader = source.getReader();
        forwardReaderError(reader);
      }
      const b1 = branch1Controller;
      const b2 = branch2Controller;
      if (b1 === undefined || b2 === undefined) return;
      void reader.read().then(
        (result) => {
          readAgainForBranch1 = false;
          readAgainForBranch2 = false;
          if (result.done) {
            if (!canceled1) b1.close();
            if (!canceled2) b2.close();
            if (b1.byobRequest !== null) b1.byobRequest.respond(0);
            if (b2.byobRequest !== null) b2.byobRequest.respond(0);
            if (!canceled1 || !canceled2) cancelPromise.resolve();
            return;
          }
          const rawValue: unknown = result.value;
          if (!ArrayBuffer.isView(rawValue)) {
            cancelWithCloneError(
              new TypeError("Byte stream chunk must be an ArrayBufferView"),
            );
            return;
          }
          const chunk1 = rawValue;
          let chunk2: ArrayBufferView = rawValue;
          if (!canceled1 && !canceled2) {
            try {
              chunk2 = cloneAsUint8Array(rawValue);
            } catch (cloneErr) {
              cancelWithCloneError(cloneErr);
              return;
            }
          }
          if (!canceled1) b1.enqueue(chunk1);
          if (!canceled2) b2.enqueue(chunk2);
          reading = false;
          if (readAgainForBranch1) void pull1Algorithm();
          else if (readAgainForBranch2) void pull2Algorithm();
        },
        () => {
          reading = false;
        },
      );
    }

    function pullWithBYOBReader(view: Uint8Array, forBranch2: boolean): void {
      if (reader instanceof ReadableStreamDefaultReader) {
        reader.releaseLock();
        reader = source.getReader({ mode: "byob" });
        forwardReaderError(reader);
      }
      const b1 = branch1Controller;
      const b2 = branch2Controller;
      if (b1 === undefined || b2 === undefined) return;
      const byobController = forBranch2 ? b2 : b1;
      const otherController = forBranch2 ? b1 : b2;
      void reader.read(view).then(
        (result) => {
          readAgainForBranch1 = false;
          readAgainForBranch2 = false;
          const byobCanceled = forBranch2 ? canceled2 : canceled1;
          const otherCanceled = forBranch2 ? canceled1 : canceled2;
          if (result.done) {
            if (!byobCanceled) byobController.close();
            if (!otherCanceled) otherController.close();
            const returnedView = result.value;
            if (returnedView !== undefined && !byobCanceled) {
              byobController.byobRequest?.respondWithNewView(returnedView);
            }
            if (!otherCanceled && otherController.byobRequest !== null) {
              otherController.byobRequest.respond(0);
            }
            if (!byobCanceled || !otherCanceled) cancelPromise.resolve();
            return;
          }
          const value = result.value;
          if (!otherCanceled) {
            let clonedChunk: Uint8Array;
            try {
              clonedChunk = cloneAsUint8Array(value);
            } catch (cloneErr) {
              cancelWithCloneError(cloneErr);
              return;
            }
            if (!byobCanceled) {
              byobController.byobRequest?.respondWithNewView(value);
            }
            otherController.enqueue(clonedChunk);
          } else if (!byobCanceled) {
            byobController.byobRequest?.respondWithNewView(value);
          }
          reading = false;
          if (readAgainForBranch1) void pull1Algorithm();
          else if (readAgainForBranch2) void pull2Algorithm();
        },
        () => {
          reading = false;
        },
      );
    }

    function pull1Algorithm(): Promise<void> {
      if (reading) {
        readAgainForBranch1 = true;
        return resolvedVoid;
      }
      reading = true;
      const byobRequest = branch1Controller?.byobRequest ?? null;
      if (byobRequest === null || byobRequest.view === null) {
        pullWithDefaultReader();
      } else {
        pullWithBYOBReader(byobRequest.view, false);
      }
      return resolvedVoid;
    }

    function pull2Algorithm(): Promise<void> {
      if (reading) {
        readAgainForBranch2 = true;
        return resolvedVoid;
      }
      reading = true;
      const byobRequest = branch2Controller?.byobRequest ?? null;
      if (byobRequest === null || byobRequest.view === null) {
        pullWithDefaultReader();
      } else {
        pullWithBYOBReader(byobRequest.view, true);
      }
      return resolvedVoid;
    }

    function cancel1Algorithm(reason: unknown): Promise<void> {
      canceled1 = true;
      reason1 = reason;
      if (canceled2) {
        void reader
          .cancel([reason1, reason2])
          .then(cancelPromise.resolve, cancelPromise.reject);
      }
      return cancelPromise.promise;
    }

    function cancel2Algorithm(reason: unknown): Promise<void> {
      canceled2 = true;
      reason2 = reason;
      if (canceled1) {
        void reader
          .cancel([reason1, reason2])
          .then(cancelPromise.resolve, cancelPromise.reject);
      }
      return cancelPromise.promise;
    }

    const branch1 = new ReadableStream<T>({
      type: "bytes",
      start(controller): void {
        branch1Controller = controller;
      },
      pull: pull1Algorithm,
      cancel: cancel1Algorithm,
    });
    const branch2 = new ReadableStream<T>({
      type: "bytes",
      start(controller): void {
        branch2Controller = controller;
      },
      pull: pull2Algorithm,
      cancel: cancel2Algorithm,
    });
    forwardReaderError(reader);
    return [branch1, branch2];
  }
  values(options?: {
    readonly preventCancel?: boolean;
  }): AsyncIterableIterator<T | undefined> {
    if (!(this instanceof ReadableStream)) {
      throw new TypeError("Illegal invocation");
    }
    let preventCancel = false;
    if (options !== undefined && options !== null) {
      if (!isObject(options)) {
        throw new TypeError("options must be an object");
      }
      preventCancel = Boolean(Reflect.get(options, "preventCancel"));
    }
    return new ReadableStreamAsyncIterator<T>(this, preventCancel);
  }
  [Symbol.asyncIterator](): AsyncIterableIterator<T | undefined> {
    return this.values();
  }
  pipeThrough<U>(
    transform: {
      readonly writable: WritableStream<T>;
      readonly readable: ReadableStream<U>;
    },
    options?: PipeOptions,
  ): ReadableStream<U> {
    if (!ReadableStream._isReadableStream(this))
      throw new TypeError("Illegal invocation");
    if (!isObject(transform)) {
      throw new TypeError(
        "Failed to execute 'pipeThrough' on 'ReadableStream': parameter 1 is not an object.",
      );
    }
    const readable: unknown = Reflect.get(transform, "readable");
    if (!ReadableStream._isReadableStream<U>(readable)) {
      throw new TypeError(
        "Failed to execute 'pipeThrough' on 'ReadableStream': readable must be a ReadableStream.",
      );
    }
    const writable: unknown = Reflect.get(transform, "writable");
    if (!WritableStream._isWritableStream(writable)) {
      throw new TypeError(
        "Failed to execute 'pipeThrough' on 'ReadableStream': writable must be a WritableStream.",
      );
    }
    const normalizedOptions = extractPipeOptions(options);
    if (this.locked) throw new TypeError("ReadableStream is locked");
    if (writable.locked) throw new TypeError("WritableStream is locked");
    safePromiseReact(
      this.#pipeToInternal(writable, normalizedOptions),
      null,
      () => {},
    );
    return readable;
  }
  pipeTo(destination: WritableStream<T>, options?: PipeOptions): Promise<void> {
    if (!ReadableStream._isReadableStream(this))
      return Promise.reject(new TypeError("Illegal invocation"));
    if (!WritableStream._isWritableStream(destination))
      return Promise.reject(
        new TypeError("Destination must be a WritableStream"),
      );
    let normalizedOptions: NormalizedPipeOptions;
    try {
      normalizedOptions = extractPipeOptions(options);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.#pipeToInternal(destination, normalizedOptions);
  }
  #pipeToInternal(
    destination: WritableStream<T>,
    options: NormalizedPipeOptions,
  ): Promise<void> {
    if (this.locked) {
      return Promise.reject(new TypeError("ReadableStream is locked"));
    }
    if (destination.locked) {
      return Promise.reject(new TypeError("WritableStream is locked"));
    }
    const reader = new ReadableStreamDefaultReader<T>(this);
    const writer = new WritableStreamDefaultWriter<T>(destination);
    const { preventAbort, preventCancel, preventClose, signal } = options;
    disturbReadableStream(this);
    const done = deferred();
    let shuttingDown = false;
    let currentWrite: Promise<void> = resolvedVoid;
    let subscription: Record<symbol, () => void> | undefined;

    const finalize = (isError: boolean, error?: unknown): void => {
      subscription?.[Symbol.dispose]?.();
      subscription = undefined;
      writer._releaseInternal();
      reader._releaseInternal();
      if (isError) done.reject(error);
      else done.resolve();
    };
    const waitForWrite = (): Promise<void> => currentWrite;
    const shutdownWithAction = (
      action: () => Promise<void>,
      originalIsError: boolean,
      originalError?: unknown,
    ): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      const doAction = (): void => {
        safePromiseReact(
          action(),
          () => finalize(originalIsError, originalError),
          (newError: unknown) => finalize(true, newError),
        );
      };
      if (
        destination._state() === "writable" &&
        !destination._closeQueuedOrInFlight()
      ) {
        safePromiseReact(waitForWrite(), doAction, doAction);
      } else {
        doAction();
      }
    };
    const shutdown = (isError: boolean, error?: unknown): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      const doFinalize = (): void => finalize(isError, error);
      if (
        destination._state() === "writable" &&
        !destination._closeQueuedOrInFlight()
      ) {
        safePromiseReact(waitForWrite(), doFinalize, doFinalize);
      } else {
        doFinalize();
      }
    };
    const onAbort = (): void => {
      const error = signal?.reason;
      const actions: (() => Promise<void>)[] = [];
      if (!preventAbort) {
        actions.push(() =>
          destination._state() === "writable"
            ? destination.abortSink(error)
            : resolvedVoid,
        );
      }
      if (!preventCancel) {
        actions.push(() =>
          this._state() === "readable"
            ? this.cancelSource(error)
            : resolvedVoid,
        );
      }
      shutdownWithAction(
        () =>
          new Promise<void>((resolve, reject) => {
            if (actions.length === 0) {
              resolve();
              return;
            }
            let remaining = actions.length;
            let rejected = false;
            for (const run of actions) {
              safePromiseReact(
                run(),
                () => {
                  remaining--;
                  if (remaining === 0 && !rejected) resolve();
                },
                (err: unknown) => {
                  if (!rejected) {
                    rejected = true;
                    reject(err);
                  }
                },
              );
            }
          }),
        true,
        error,
      );
    };
    if (signal !== undefined) {
      if (signal.aborted) {
        onAbort();
        return done.promise;
      }
      subscription = addAbortListener(signal, () => {
        if (shuttingDown) return;
        onAbort();
      });
    }
    const onSourceErrored = (error: unknown): void => {
      if (!preventAbort)
        shutdownWithAction(() => destination.abortSink(error), true, error);
      else shutdown(true, error);
    };
    const onDestErrored = (error: unknown): void => {
      if (!preventCancel)
        shutdownWithAction(() => this.cancelSource(error), true, error);
      else shutdown(true, error);
    };
    const onSourceClosed = (): void => {
      if (!preventClose)
        shutdownWithAction(
          () => destination._closeWithErrorPropagation(),
          false,
        );
      else shutdown(false);
    };
    const onDestClosed = (): void => {
      const error = new TypeError(
        "Cannot pipe to a closing or closed WritableStream",
      );
      if (!preventCancel)
        shutdownWithAction(() => this.cancelSource(error), true, error);
      else shutdown(true, error);
    };

    const destState = destination._state();
    const srcState = this._state();
    // Per WHATWG ReadableStreamPipeTo step 14: check already-settled states in spec order:
    // 1. source errored, 2. dest errored/erroring, 3. source closed, 4. dest closing/closed.
    if (srcState === "errored") {
      onSourceErrored(this._reason());
    } else if (destState === "errored" || destState === "erroring") {
      onDestErrored(destination._reason());
    } else if (srcState === "closed") {
      onSourceClosed();
    } else if (destState === "closed" || destination._closeQueuedOrInFlight()) {
      onDestClosed();
    } else {
      safePromiseReact(reader.closed, onSourceClosed, onSourceErrored);
      safePromiseReact(writer.closed, onDestClosed, onDestErrored);
      // Also react if destination transitions to erroring or closing mid-pipe:
      destination._onErroring((err: unknown) => {
        if (!shuttingDown) onDestErrored(err);
      });
      destination._onClosing(() => {
        if (!shuttingDown) onDestClosed();
      });
    }

    const readCallbacks: InternalReadCallbacks<T> = {
      onChunk: (chunk: T): void => {
        if (shuttingDown) return;
        currentWrite = destination.writeSink(chunk);
        if (
          destination._state() !== "writable" ||
          destination._closeQueuedOrInFlight()
        ) {
          safePromiseReact(currentWrite, null, noop);
        }
        pumpNext();
      },
      onDone: noop,
      onError: noop,
    };
    const stepAfterReady = (): void => {
      if (shuttingDown) return;
      this._readInternal(reader, readCallbacks);
    };
    const pumpNext = (): void => {
      if (shuttingDown) return;
      if (destination._isPressured()) {
        safePromiseReact(writer.ready, stepAfterReady, noop);
      } else {
        safePromiseReact(resolvedVoid, stepAfterReady, null);
      }
    };
    if (!shuttingDown) {
      safePromiseReact(resolvedVoid, pumpNext, null);
    }
    return done.promise;
  }
}

export class ReadableStreamDefaultReader<T = unknown> {
  #stream: ReadableStream<T> | undefined;
  #closed = deferred();
  constructor(stream: ReadableStream<T>) {
    this.#stream = stream;
    const closed = this.#closed;
    stream.acquire(this);
    const st = stream._state();
    if (st === "closed") {
      closed.resolve();
    } else if (st === "errored") {
      closed.reject(stream._reason());
    }
  }
  _resolveClosed(): void {
    this.#closed.resolve();
  }
  _rejectClosed(error: unknown): void {
    this.#closed.reject(error);
  }
  get closed(): Promise<void> {
    return this.#closed.promise;
  }
  read(): Promise<StreamRead<T>> {
    const stream = this.#stream;
    if (stream === undefined)
      return Promise.reject(new TypeError("Reader was released"));
    return stream.readFor(this);
  }
  async cancel(reason?: unknown): Promise<void> {
    const stream = this.#stream;
    if (stream === undefined) throw new TypeError("Reader was released");
    await stream.cancelSource(reason);
  }
  _releaseInternal(): void {
    const stream = this.#stream;
    if (stream === undefined) return;
    const wasReadable = stream._state() === "readable";
    stream.release(this);
    this.#stream = undefined;
    const error = new TypeError("Reader was released");
    if (wasReadable) {
      this.#closed.reject(error);
    } else {
      this.#closed = rejectedDeferred(error);
    }
  }
  releaseLock(): void {
    this._releaseInternal();
  }
}

export class ReadableStreamBYOBReader {
  #stream: BYOBReadableStream | undefined;
  #closed = deferred();
  constructor(stream: BYOBReadableStream) {
    if (!(stream instanceof ReadableStream))
      throw codedError(
        new TypeError(
          'The "stream" argument must be an instance of ReadableStream',
        ),
        "ERR_INVALID_ARG_TYPE",
      );
    if (!stream._isByteStream())
      throw codedError(
        new TypeError("The argument 'stream' must be a byte stream."),
        "ERR_INVALID_ARG_VALUE",
      );
    this.#stream = stream;
    const closed = this.#closed;
    stream.acquire(this);
    const st = stream._state();
    if (st === "closed") {
      closed.resolve();
    } else if (st === "errored") {
      closed.reject(stream._reason());
    }
  }
  _resolveClosed(): void {
    this.#closed.resolve();
  }
  _rejectClosed(error: unknown): void {
    this.#closed.reject(error);
  }
  get closed(): Promise<void> {
    return this.#closed.promise;
  }
  read(
    view: ArrayBufferView,
    options?: { readonly min?: number },
  ): Promise<BYOBStreamRead<ArrayBufferView>> {
    if (!ArrayBuffer.isView(view))
      return Promise.reject(
        codedError(
          new TypeError('The "view" argument must be an ArrayBufferView'),
          "ERR_INVALID_ARG_TYPE",
        ),
      );
    if (view.byteLength === 0)
      return Promise.reject(
        codedError(
          new TypeError("view must have non-zero byteLength"),
          "ERR_INVALID_ARG_VALUE",
        ),
      );
    if (view.buffer.byteLength === 0)
      return Promise.reject(
        codedError(
          new TypeError("view buffer must have non-zero byteLength"),
          "ERR_INVALID_ARG_VALUE",
        ),
      );
    if (isDetachedBuffer(view.buffer))
      return Promise.reject(
        codedError(
          new TypeError("The view buffer is detached"),
          "ERR_INVALID_STATE",
        ),
      );
    let min = 1;
    if (options !== undefined) {
      if (options === null || typeof options !== "object")
        return Promise.reject(
          codedError(
            new TypeError('The "options" argument must be of type object'),
            "ERR_INVALID_ARG_TYPE",
          ),
        );
      const rawMin: unknown = Reflect.get(options, "min");
      if (rawMin !== undefined) {
        try {
          min = validatePositiveInteger(rawMin, "options.min");
        } catch (error) {
          return Promise.reject(error);
        }
        const { elementSize } = getViewDescriptorInfo(view);
        if (min > view.byteLength / elementSize)
          return Promise.reject(
            codedError(
              new RangeError(
                "options.min must be less than or equal to the view length",
              ),
              "ERR_OUT_OF_RANGE",
            ),
          );
      }
    }
    const stream = this.#stream;
    if (stream === undefined)
      return Promise.reject(new TypeError("Reader was released"));
    return stream._readIntoFor(this, view, min);
  }
  async cancel(reason?: unknown): Promise<void> {
    const stream = this.#stream;
    if (stream === undefined) throw new TypeError("Reader was released");
    await stream.cancelSource(reason);
  }
  releaseLock(): void {
    const stream = this.#stream;
    if (stream === undefined) return;
    const wasReadable = stream._state() === "readable";
    stream._releaseBYOB(this);
    this.#stream = undefined;
    const error = new TypeError("Reader was released");
    if (wasReadable) {
      this.#closed.reject(error);
    } else {
      this.#closed = rejectedDeferred(error);
    }
  }
}

export interface UnderlyingSink<T> {
  readonly start?: (controller: WritableStreamDefaultController<T>) => unknown;
  readonly write?: (
    chunk: T,
    controller: WritableStreamDefaultController<T>,
  ) => unknown;
  readonly close?: () => unknown;
  readonly abort?: (reason: unknown) => unknown;
}
export class WritableStreamDefaultController<T = unknown> {
  readonly #stream: WritableStream<T>;
  readonly #signal = new AbortController();
  constructor(token: symbol, stream: WritableStream<T>) {
    if (token !== internalToken) {
      throw codedError(
        new TypeError("Illegal constructor"),
        "ERR_ILLEGAL_CONSTRUCTOR",
      );
    }
    this.#stream = stream;
  }
  get signal(): AbortSignal {
    return this.#signal.signal;
  }
  error(error?: unknown): void {
    this.#stream.errorSink(error);
  }
  interrupt(reason: unknown): void {
    this.#signal.abort(reason);
  }
}

export class WritableStream<T = unknown> {
  readonly #sink: UnderlyingSink<T>;
  readonly #writeFn:
    | ((
        chunk: T | undefined,
        controller: WritableStreamDefaultController<T>,
      ) => unknown)
    | undefined;
  readonly #controller: WritableStreamDefaultController<T>;
  readonly #strategy: Strategy<T>;
  readonly #mark: number;
  readonly #writeQueue: (WriteRequest<T> | undefined)[] = [];
  #writeHead = 0;
  #started = false;
  #inFlightWriteRequest: WriteRequest<T> | undefined;
  #closeRequest: Deferred | undefined;
  #inFlightCloseRequest: Deferred | undefined;
  #pendingAbortRequest:
    | {
        readonly deferred: Deferred;
        readonly reason: unknown;
        readonly wasAlreadyErroring: boolean;
      }
    | undefined;
  #writer: WritableStreamDefaultWriter<T> | undefined;
  #state: "writable" | "erroring" | "errored" | "closed" = "writable";
  #storedError: unknown;
  #length = 0;
  #backpressure = false;
  readonly #onErroringListeners: ((error: unknown) => void)[] = [];
  readonly #onClosingListeners: (() => void)[] = [];
  readonly #onWriteFulfilled = (): void => {
    this.#finishInFlightWrite();
    this.#advanceQueueIfNeeded();
  };
  readonly #onWriteRejected = (error: unknown): void => {
    this.#finishInFlightWriteWithError(error);
  };

  constructor(sink?: UnderlyingSink<T>, strategy?: Strategy<T>) {
    const extractedStrategy = extractStrategy<T>(strategy, 1, false);
    if (sink === null || (sink !== undefined && !isObject(sink))) {
      throw new TypeError("Underlying sink must be an object");
    }
    const sinkObj: object | undefined = sink;
    const sinkType: unknown =
      sinkObj === undefined ? undefined : Reflect.get(sinkObj, "type");
    if (sinkType !== undefined) {
      throw codedError(
        new RangeError("Invalid sink type: " + String(sinkType)),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    const startFn =
      sinkObj === undefined
        ? undefined
        : extractOptionalCallback1(sinkObj, "start");
    const writeFn =
      sinkObj === undefined
        ? undefined
        : extractOptionalCallback2(sinkObj, "write");
    const closeFn =
      sinkObj === undefined
        ? undefined
        : extractOptionalCallback(sinkObj, "close");
    const abortFn =
      sinkObj === undefined
        ? undefined
        : extractOptionalCallback1(sinkObj, "abort");
    this.#writeFn = writeFn;
    this.#sink = {
      ...(startFn === undefined ? {} : { start: (c) => startFn(c) }),
      ...(writeFn === undefined ? {} : { write: (ch, c) => writeFn(ch, c) }),
      ...(closeFn === undefined ? {} : { close: () => closeFn() }),
      ...(abortFn === undefined ? {} : { abort: (r) => abortFn(r) }),
    };
    this.#strategy = extractedStrategy.strategy;
    this.#mark = extractedStrategy.mark;
    this.#controller = new WritableStreamDefaultController<T>(
      internalToken,
      this,
    );
    this.#backpressure = this.#mark <= 0;
    const started = this.#sink.start?.(this.#controller);
    safePromiseReact(
      Promise.resolve(started),
      (): void => {
        this.#started = true;
        this.#advanceQueueIfNeeded();
      },
      (error: unknown): void => {
        this.#started = true;
        this.#dealWithRejection(error);
      },
    );
  }
  static _isWritableStream(value: unknown): value is WritableStream<unknown> {
    return isObject(value) && #writer in value;
  }
  _state(): "writable" | "erroring" | "errored" | "closed" {
    return this.#state;
  }
  _reason(): unknown {
    return this.#storedError;
  }
  _isPressured(): boolean {
    return this.#backpressure;
  }
  _closeQueuedOrInFlight(): boolean {
    return (
      this.#closeRequest !== undefined ||
      this.#inFlightCloseRequest !== undefined
    );
  }
  _onErroring(cb: (error: unknown) => void): void {
    this.#onErroringListeners.push(cb);
  }
  _onClosing(cb: () => void): void {
    this.#onClosingListeners.push(cb);
  }
  #notifyErroring(error: unknown): void {
    if (this.#onErroringListeners.length === 0) return;
    const list = this.#onErroringListeners.slice();
    this.#onErroringListeners.length = 0;
    for (const cb of list) cb(error);
  }
  #notifyClosing(): void {
    if (this.#onClosingListeners.length === 0) return;
    const list = this.#onClosingListeners.slice();
    this.#onClosingListeners.length = 0;
    for (const cb of list) cb();
  }
  get locked(): boolean {
    return this.#writer !== undefined;
  }
  getWriter(): WritableStreamDefaultWriter<T> {
    return new WritableStreamDefaultWriter<T>(this);
  }
  acquire(writer: WritableStreamDefaultWriter<T>): void {
    if (this.locked) throw new TypeError("WritableStream is locked");
    this.#writer = writer;
  }
  release(writer: WritableStreamDefaultWriter<T>): void {
    if (this.#writer === writer) this.#writer = undefined;
  }
  get desired(): number | null {
    if (this.#state === "errored" || this.#state === "erroring") return null;
    if (this.#state === "closed") return 0;
    return this.#mark - this.#length;
  }
  #hasOperationMarkedInFlight(): boolean {
    return (
      this.#inFlightWriteRequest !== undefined ||
      this.#inFlightCloseRequest !== undefined
    );
  }
  #getBackpressure(): boolean {
    const desired = this.desired;
    return desired !== null && desired <= 0;
  }
  #updateBackpressure(backpressure: boolean): void {
    if (this.#writer !== undefined && backpressure !== this.#backpressure) {
      if (backpressure) {
        this.#writer._resetReady();
      } else {
        this.#writer._resolveReady();
      }
    }
    this.#backpressure = backpressure;
  }
  #shiftWrite(): WriteRequest<T> | undefined {
    if (this.#writeHead >= this.#writeQueue.length) return undefined;
    const req = this.#writeQueue[this.#writeHead];
    this.#writeQueue[this.#writeHead] = undefined;
    this.#writeHead++;
    if (this.#writeHead >= this.#writeQueue.length) {
      this.#writeQueue.length = 0;
      this.#writeHead = 0;
    } else if (
      this.#writeHead >= 64 &&
      this.#writeHead * 2 >= this.#writeQueue.length
    ) {
      this.#writeQueue.splice(0, this.#writeHead);
      this.#writeHead = 0;
    }
    return req;
  }
  #failQueuedWrites(error: unknown): void {
    while (this.#writeHead < this.#writeQueue.length) {
      const req = this.#shiftWrite();
      if (req !== undefined) {
        req.reject?.(error);
      }
    }
    this.#length = 0;
  }
  #rejectCloseAndClosedPromiseIfNeeded(): void {
    if (this.#closeRequest !== undefined) {
      const req = this.#closeRequest;
      this.#closeRequest = undefined;
      req.reject(this.#storedError);
    }
    if (this.#writer !== undefined) {
      this.#writer._rejectClosed(this.#storedError);
    }
  }
  #startErroring(reason: unknown): void {
    this.#state = "erroring";
    this.#storedError = reason;
    this.#notifyErroring(reason);
    if (this.#writer !== undefined) {
      this.#writer._ensureReadyRejected(reason);
    }
    if (!this.#hasOperationMarkedInFlight() && this.#started) {
      this.#finishErroring();
    }
  }
  #finishErroring(): void {
    this.#state = "errored";
    const storedError = this.#storedError;
    this.#failQueuedWrites(storedError);
    if (this.#pendingAbortRequest === undefined) {
      this.#rejectCloseAndClosedPromiseIfNeeded();
      return;
    }
    const abortRequest = this.#pendingAbortRequest;
    this.#pendingAbortRequest = undefined;
    if (abortRequest.wasAlreadyErroring) {
      abortRequest.deferred.reject(storedError);
      this.#rejectCloseAndClosedPromiseIfNeeded();
      return;
    }
    let result: unknown;
    try {
      result = this.#sink.abort?.(abortRequest.reason);
    } catch (error) {
      abortRequest.deferred.reject(error);
      this.#rejectCloseAndClosedPromiseIfNeeded();
      return;
    }
    safePromiseReact(
      Promise.resolve(result),
      (): void => {
        abortRequest.deferred.resolve();
        this.#rejectCloseAndClosedPromiseIfNeeded();
      },
      (error: unknown): void => {
        abortRequest.deferred.reject(error);
        this.#rejectCloseAndClosedPromiseIfNeeded();
      },
    );
  }
  #dealWithRejection(error: unknown): void {
    if (this.#state === "writable") {
      this.#startErroring(error);
      return;
    }
    if (this.#state === "erroring") {
      this.#finishErroring();
    }
  }
  #finishInFlightWrite(): void {
    const req = this.#inFlightWriteRequest;
    if (req === undefined) return;
    this.#inFlightWriteRequest = undefined;
    this.#length -= req.size;
    if (this.#length < 0) this.#length = 0;
    req.resolve?.();
    if (this.#state === "writable" && !this._closeQueuedOrInFlight()) {
      const bp = this.#getBackpressure();
      if (bp !== this.#backpressure) this.#updateBackpressure(bp);
    }
  }
  #finishInFlightWriteWithError(error: unknown): void {
    const req = this.#inFlightWriteRequest;
    if (req !== undefined) {
      this.#inFlightWriteRequest = undefined;
      this.#length -= req.size;
      if (this.#length < 0) this.#length = 0;
      req.reject?.(error);
    }
    this.#dealWithRejection(error);
  }
  #finishInFlightClose(): void {
    const req = this.#inFlightCloseRequest;
    if (req === undefined) return;
    this.#inFlightCloseRequest = undefined;
    const wasErroring = this.#state === "erroring";
    const pendingAbort = wasErroring ? this.#pendingAbortRequest : undefined;
    if (wasErroring) {
      this.#storedError = undefined;
      this.#pendingAbortRequest = undefined;
    }
    req.resolve();
    if (pendingAbort !== undefined) {
      pendingAbort.deferred.resolve();
    }
    this.#state = "closed";
    if (this.#writer !== undefined) {
      this.#writer._resolveClosed();
    }
  }
  #finishInFlightCloseWithError(error: unknown): void {
    const req = this.#inFlightCloseRequest;
    if (req !== undefined) {
      this.#inFlightCloseRequest = undefined;
      const pendingAbort =
        this.#state === "erroring" ? this.#pendingAbortRequest : undefined;
      if (pendingAbort !== undefined) {
        this.#pendingAbortRequest = undefined;
      }
      req.reject(error);
      if (pendingAbort !== undefined) {
        pendingAbort.deferred.reject(error);
      }
    }
    this.#dealWithRejection(error);
  }
  #advanceQueueIfNeeded(): void {
    if (!this.#started) return;
    if (this.#inFlightWriteRequest !== undefined) return;
    if (this.#state === "erroring") {
      this.#finishErroring();
      return;
    }
    if (this.#inFlightCloseRequest !== undefined) return;
    const req = this.#shiftWrite();
    if (req === undefined) {
      if (this.#closeRequest !== undefined) {
        const closeDef = this.#closeRequest;
        this.#closeRequest = undefined;
        this.#inFlightCloseRequest = closeDef;
        let result: unknown;
        try {
          result = this.#sink.close?.();
        } catch (error) {
          this.#finishInFlightCloseWithError(error);
          return;
        }
        safePromiseReact(
          Promise.resolve(result),
          (): void => this.#finishInFlightClose(),
          (error: unknown): void => this.#finishInFlightCloseWithError(error),
        );
      }
      return;
    }
    this.#inFlightWriteRequest = req;
    let result: unknown;
    try {
      const writeFn = this.#writeFn;
      result =
        writeFn === undefined
          ? undefined
          : writeFn(req.chunk, this.#controller);
    } catch (error) {
      this.#finishInFlightWriteWithError(error);
      return;
    }
    safePromiseReact(
      resolvedOrPromise(result),
      this.#onWriteFulfilled,
      this.#onWriteRejected,
    );
  }
  errorSink(error: unknown): void {
    if (this.#state !== "writable") return;
    this.#startErroring(error);
  }
  writeSink(
    chunk: T | undefined,
    writer?: WritableStreamDefaultWriter<T>,
  ): Promise<void> {
    if (this.#state === "errored" || this.#state === "erroring") {
      return Promise.reject(this.#storedError);
    }
    if (this.#state === "closed" || this._closeQueuedOrInFlight()) {
      return Promise.reject(new TypeError("WritableStream is closing"));
    }
    let size: number;
    try {
      size = sizeOf(chunk, this.#strategy);
    } catch (error) {
      this.errorSink(error);
      return Promise.reject(error);
    }
    // Re-check writer lock & stream state after reentrant strategy.size()!
    if (writer !== undefined && this.#writer !== writer) {
      return Promise.reject(new TypeError("Writer was released"));
    }
    const postSizeState: string = this.#state;
    if (postSizeState === "errored" || postSizeState === "erroring") {
      return Promise.reject(this.#storedError);
    }
    if (postSizeState === "closed" || this._closeQueuedOrInFlight()) {
      return Promise.reject(new TypeError("WritableStream is closing"));
    }
    const writeDef = deferred();
    this.#writeQueue.push({
      chunk,
      size,
      resolve: writeDef.resolve,
      reject: writeDef.reject,
    });
    this.#length += size;
    if (!this._closeQueuedOrInFlight() && this.#state === "writable") {
      const bp = this.#getBackpressure();
      if (bp !== this.#backpressure) this.#updateBackpressure(bp);
    }
    this.#advanceQueueIfNeeded();
    return writeDef.promise;
  }
  close(): Promise<void> {
    if (this.locked)
      return Promise.reject(new TypeError("WritableStream is locked"));
    if (this._closeQueuedOrInFlight())
      return Promise.reject(new TypeError("WritableStream is already closing"));
    return this.closeSink();
  }
  closeSink(): Promise<void> {
    if (this.#state === "closed" || this.#state === "errored")
      return Promise.reject(
        new TypeError("WritableStream is closed or errored"),
      );
    if (this._closeQueuedOrInFlight())
      return Promise.reject(new TypeError("WritableStream is already closing"));
    const closeDef = deferred();
    this.#closeRequest = closeDef;
    this.#notifyClosing();
    if (
      this.#writer !== undefined &&
      this.#backpressure &&
      this.#state === "writable"
    ) {
      this.#writer._resolveReady();
    }
    this.#advanceQueueIfNeeded();
    return closeDef.promise;
  }
  _closeWithErrorPropagation(): Promise<void> {
    if (this._closeQueuedOrInFlight() || this.#state === "closed") {
      return resolvedVoid;
    }
    if (this.#state === "errored" || this.#state === "erroring") {
      return Promise.reject(this.#storedError);
    }
    return this.closeSink();
  }
  abort(reason?: unknown): Promise<void> {
    if (this.locked)
      return Promise.reject(new TypeError("WritableStream is locked"));
    return this.abortSink(reason);
  }
  abortSink(reason: unknown): Promise<void> {
    if (this.#state === "closed" || this.#state === "errored")
      return resolvedVoid;
    this.#controller.interrupt(reason);
    const postInterruptState: string = this.#state;
    if (postInterruptState === "closed" || postInterruptState === "errored")
      return resolvedVoid;
    if (this.#pendingAbortRequest !== undefined)
      return this.#pendingAbortRequest.deferred.promise;
    let wasAlreadyErroring = false;
    let abortReason = reason;
    if (this.#state === "erroring") {
      wasAlreadyErroring = true;
      abortReason = undefined;
    }
    const abortDef = deferred();
    this.#pendingAbortRequest = {
      deferred: abortDef,
      reason: abortReason,
      wasAlreadyErroring,
    };
    if (!wasAlreadyErroring) {
      this.#startErroring(abortReason);
    }
    return abortDef.promise;
  }
}

export class WritableStreamDefaultWriter<T = unknown> {
  #stream: WritableStream<T> | undefined;
  #closed: Deferred;
  #ready: Deferred;
  constructor(stream: WritableStream<T>) {
    if (!(stream instanceof WritableStream)) {
      throw new TypeError("Argument must be a WritableStream");
    }
    stream.acquire(this);
    this.#stream = stream;
    const state = stream._state();
    if (state === "writable") {
      if (!stream._closeQueuedOrInFlight() && stream._isPressured()) {
        this.#ready = deferred();
      } else {
        this.#ready = resolvedDeferred();
      }
      this.#closed = deferred();
    } else if (state === "erroring") {
      this.#ready = rejectedDeferred(stream._reason());
      this.#closed = deferred();
    } else if (state === "closed") {
      this.#ready = resolvedDeferred();
      this.#closed = resolvedDeferred();
    } else {
      const storedError = stream._reason();
      this.#ready = rejectedDeferred(storedError);
      this.#closed = rejectedDeferred(storedError);
    }
  }
  _resolveClosed(): void {
    this.#closed.resolve();
  }
  _rejectClosed(error: unknown): void {
    this.#closed.reject(error);
  }
  _resolveReady(): void {
    this.#ready.resolve();
  }
  _resetReady(): void {
    this.#ready = deferred();
  }
  _ensureReadyRejected(error: unknown): void {
    if (!this.#ready.isSettled()) {
      this.#ready.reject(error);
    } else {
      this.#ready = rejectedDeferred(error);
    }
  }
  get closed(): Promise<void> {
    return this.#closed.promise;
  }
  get ready(): Promise<void> {
    return this.#ready.promise;
  }
  get desiredSize(): number | null {
    const stream = this.#stream;
    if (stream === undefined) throw new TypeError("Writer was released");
    return stream.desired;
  }
  write(chunk?: T): Promise<void> {
    const stream = this.#stream;
    if (stream === undefined)
      return Promise.reject(new TypeError("Writer was released"));
    return stream.writeSink(chunk, this);
  }
  close(): Promise<void> {
    const stream = this.#stream;
    if (stream === undefined)
      return Promise.reject(new TypeError("Writer was released"));
    return stream.closeSink();
  }
  abort(reason?: unknown): Promise<void> {
    const stream = this.#stream;
    if (stream === undefined)
      return Promise.reject(new TypeError("Writer was released"));
    return stream.abortSink(reason);
  }
  _releaseInternal(): void {
    const stream = this.#stream;
    if (stream === undefined) return;
    const releasedError = new TypeError("Writer was released");
    // Per WHATWG WritableStreamDefaultWriterEnsureReadyPromiseRejected / ClosedPromiseRejected:
    // reject ready BEFORE closed!
    if (!this.#ready.isSettled()) {
      this.#ready.reject(releasedError);
    } else {
      this.#ready = rejectedDeferred(releasedError);
    }
    if (!this.#closed.isSettled()) {
      this.#closed.reject(releasedError);
    } else {
      this.#closed = rejectedDeferred(releasedError);
    }
    stream.release(this);
    this.#stream = undefined;
  }
  releaseLock(): void {
    this._releaseInternal();
  }
}

export class CountQueuingStrategy {
  readonly highWaterMark: number;
  constructor(init: { readonly highWaterMark: number }) {
    if (!isObject(init)) {
      throw new TypeError("QueuingStrategyInit must be an object");
    }
    const rawHwm: unknown = Reflect.get(init, "highWaterMark");
    if (rawHwm === undefined) {
      throw new TypeError("highWaterMark is required");
    }
    this.highWaterMark = Number(rawHwm);
  }
  size(): number {
    return 1;
  }
}
export class ByteLengthQueuingStrategy {
  readonly highWaterMark: number;
  constructor(init: { readonly highWaterMark: number }) {
    if (!isObject(init)) {
      throw new TypeError("QueuingStrategyInit must be an object");
    }
    const rawHwm: unknown = Reflect.get(init, "highWaterMark");
    if (rawHwm === undefined) {
      throw new TypeError("highWaterMark is required");
    }
    this.highWaterMark = Number(rawHwm);
  }
  size(chunk: { readonly byteLength: number }): number {
    return chunk.byteLength;
  }
}

export interface Transformer<I, O> {
  readonly start?: (controller: TransformStreamDefaultController<O>) => unknown;
  readonly transform?: (
    chunk: I,
    controller: TransformStreamDefaultController<O>,
  ) => unknown;
  readonly flush?: (controller: TransformStreamDefaultController<O>) => unknown;
  readonly cancel?: (reason: unknown) => unknown;
  readonly readableType?: undefined;
  readonly writableType?: undefined;
}

export class TransformStreamDefaultController<T = unknown> {
  readonly #readable: ReadableStreamDefaultController<T>;
  readonly #enqueue: (chunk: T) => void;
  readonly #failure: (error: unknown) => void;
  readonly #terminate: () => void;
  constructor(
    readable: ReadableStreamDefaultController<T>,
    enqueue: (chunk: T) => void,
    failure: (error: unknown) => void,
    terminate: () => void,
  ) {
    this.#readable = readable;
    this.#enqueue = enqueue;
    this.#failure = failure;
    this.#terminate = terminate;
  }
  get desiredSize(): number | null {
    return this.#readable.desiredSize;
  }
  enqueue(chunk: T): void {
    this.#enqueue(chunk);
  }
  error(reason?: unknown): void {
    this.#failure(reason);
  }
  terminate(): void {
    this.#terminate();
  }
}

export class TransformStream<I = unknown, O = I> {
  readonly #readable: ReadableStream<O>;
  readonly #writable: WritableStream<I>;
  constructor(
    transformer?: Transformer<I, O>,
    writableStrategy?: Strategy<I>,
    readableStrategy?: Strategy<O>,
  ) {
    if (
      transformer === null ||
      (transformer !== undefined && !isObject(transformer))
    ) {
      throw new TypeError("Transformer must be an object");
    }
    const txObj: object | undefined = transformer;
    if (txObj !== undefined) {
      if (Reflect.get(txObj, "readableType") !== undefined) {
        throw new RangeError("Invalid readableType");
      }
      if (Reflect.get(txObj, "writableType") !== undefined) {
        throw new RangeError("Invalid writableType");
      }
    }
    const readableStratExtracted = extractStrategy<O>(readableStrategy, 0);
    const writableStratExtracted = extractStrategy<I>(writableStrategy, 1);
    const startFn =
      txObj === undefined
        ? undefined
        : extractOptionalCallback1(txObj, "start");
    const transformFn =
      txObj === undefined
        ? undefined
        : extractOptionalCallback2(txObj, "transform");
    const flushFn =
      txObj === undefined
        ? undefined
        : extractOptionalCallback1(txObj, "flush");
    const cancelFn =
      txObj === undefined
        ? undefined
        : extractOptionalCallback1(txObj, "cancel");

    const startDef = deferred();
    let backpressure = false;
    let backpressureChangeDef: Deferred | undefined;
    let readController: ReadableStreamDefaultController<O> | undefined;
    let writeController: WritableStreamDefaultController<I> | undefined;
    let cancelPromise: Promise<void> | undefined;
    let finishPromise: Deferred | undefined;

    function setBackpressure(newBackpressure: boolean): void {
      if (backpressureChangeDef !== undefined) {
        backpressureChangeDef.resolve();
      }
      backpressureChangeDef = deferred();
      backpressure = newBackpressure;
    }

    function errorWritableAndUnblockWrite(error: unknown): void {
      writeController?.error(error);
      if (backpressure) setBackpressure(false);
    }

    function errorBoth(error: unknown): void {
      readController?.error(error);
      errorWritableAndUnblockWrite(error);
    }

    function terminate(): void {
      try {
        readController?.close();
      } catch {
        /* Readable may already be closing or closed. */
      }
      const err = codedError(
        new TypeError("Invalid state: TransformStream has been terminated"),
        "ERR_INVALID_STATE",
      );
      errorWritableAndUnblockWrite(err);
    }

    function enqueueChunk(chunk: O): void {
      const rc = readController;
      if (rc === undefined) return;
      if (!readable._canCloseOrEnqueue()) {
        throw new TypeError("ReadableStream cannot enqueue");
      }
      try {
        rc.enqueue(chunk);
      } catch (error) {
        errorWritableAndUnblockWrite(error);
        throw readable._state() === "errored" ? readable._reason() : error;
      }
      const desired = rc.desiredSize;
      const newBp = desired === null || desired <= 0;
      if (newBp !== backpressure) setBackpressure(true);
    }

    function performCancel(reason: unknown): Promise<void> {
      if (cancelFn === undefined) return resolvedVoid;
      let res: unknown;
      try {
        res = cancelFn(reason);
      } catch (error) {
        return Promise.reject(error);
      }
      return new Promise<void>((resolve, reject) => {
        safePromiseReact(
          Promise.resolve(res),
          () => resolve(),
          (err: unknown) => reject(err),
        );
      });
    }

    const readable = new ReadableStream<O>(
      {
        start(c): Promise<void> {
          readController = c;
          return startDef.promise;
        },
        pull(): Promise<void> {
          if (backpressure) setBackpressure(false);
          return backpressureChangeDef !== undefined
            ? backpressureChangeDef.promise
            : resolvedVoid;
        },
        cancel(reason: unknown): Promise<void> {
          if (finishPromise !== undefined) return finishPromise.promise;
          finishPromise = deferred();
          cancelPromise = performCancel(reason);
          safePromiseReact(
            cancelPromise,
            (): void => {
              if (writable._state() === "errored") {
                finishPromise?.reject(writable._reason());
              } else {
                errorWritableAndUnblockWrite(reason);
                finishPromise?.resolve();
              }
            },
            (err: unknown): void => {
              errorWritableAndUnblockWrite(err);
              finishPromise?.reject(err);
            },
          );
          return finishPromise.promise;
        },
      },
      readableStratExtracted.strategy,
    );

    const rc = readController;
    if (rc === undefined) throw new Error("Missing transform controller");

    const controller = new TransformStreamDefaultController<O>(
      rc,
      enqueueChunk,
      errorBoth,
      terminate,
    );

    const runTransform = (chunk: I): Promise<void> => {
      let res: unknown;
      try {
        if (transformFn === undefined) {
          Reflect.apply(controller.enqueue, controller, [chunk]);
          return resolvedVoid;
        }
        res = transformFn(chunk, controller);
      } catch (error) {
        errorBoth(error);
        return Promise.reject(error);
      }
      if (res === undefined) return resolvedVoid;
      return new Promise<void>((resolve, reject) => {
        safePromiseReact(
          Promise.resolve(res),
          () => resolve(),
          (err: unknown) => {
            errorBoth(err);
            reject(err);
          },
        );
      });
    };

    const writable = new WritableStream<I>(
      {
        start(c): Promise<void> {
          writeController = c;
          return startDef.promise;
        },
        write(chunk: I): Promise<void> {
          if (!backpressure) return runTransform(chunk);
          const waitBp = backpressureChangeDef;
          if (waitBp === undefined) return runTransform(chunk);
          return new Promise<void>((resolve, reject) => {
            safePromiseReact(
              waitBp.promise,
              (): void => {
                if (writable._state() === "erroring") {
                  reject(writable._reason());
                  return;
                }
                const txPromise = runTransform(chunk);
                if (txPromise === resolvedVoid) {
                  resolve();
                  return;
                }
                safePromiseReact(txPromise, resolve, reject);
              },
              reject,
            );
          });
        },
        close(): Promise<void> {
          if (finishPromise !== undefined) return finishPromise.promise;
          finishPromise = deferred();
          let flushResult: unknown;
          try {
            flushResult = flushFn?.(controller);
          } catch (error) {
            errorBoth(error);
            finishPromise.reject(error);
            return finishPromise.promise;
          }
          safePromiseReact(
            Promise.resolve(flushResult),
            (): void => {
              if (readable._state() === "errored") {
                finishPromise?.reject(readable._reason());
              } else {
                try {
                  rc.close();
                } catch {
                  /* Readable may already be closing/closed via terminate(). */
                }
                finishPromise?.resolve();
              }
            },
            (err: unknown): void => {
              errorBoth(err);
              finishPromise?.reject(err);
            },
          );
          return finishPromise.promise;
        },
        abort(reason: unknown): Promise<void> {
          if (finishPromise !== undefined) return finishPromise.promise;
          finishPromise = deferred();
          cancelPromise = performCancel(reason);
          safePromiseReact(
            cancelPromise,
            (): void => {
              if (readable._state() === "errored") {
                finishPromise?.reject(readable._reason());
              } else {
                rc.error(reason);
                finishPromise?.resolve();
              }
            },
            (err: unknown): void => {
              rc.error(err);
              finishPromise?.reject(err);
            },
          );
          return finishPromise.promise;
        },
      },
      writableStratExtracted.strategy,
    );

    const initialDesired = rc.desiredSize;
    setBackpressure(initialDesired === null || initialDesired <= 0);

    this.#readable = readable;
    this.#writable = writable;

    let startResult: unknown;
    try {
      startResult = startFn?.(controller);
    } catch (error) {
      throw error;
    }
    safePromiseReact(
      Promise.resolve(startResult),
      () => startDef.resolve(),
      (err: unknown) => {
        startDef.reject(err);
      },
    );
  }
  get readable(): ReadableStream<O> {
    if (!(this instanceof TransformStream)) {
      throw new TypeError("Illegal invocation");
    }
    return this.#readable;
  }
  get writable(): WritableStream<I> {
    if (!(this instanceof TransformStream)) {
      throw new TypeError("Illegal invocation");
    }
    return this.#writable;
  }
}

export class TextEncoderStream {
  readonly #transform: TransformStream<string, Uint8Array>;
  readonly #encoder = new TextEncoder();
  #pendingHighSurrogate: string | null = null;

  constructor() {
    this.#transform = new TransformStream<string, Uint8Array>({
      transform: (
        chunk: string,
        controller: TransformStreamDefaultController<Uint8Array>,
      ): void => {
        let input = typeof chunk === "string" ? chunk : String(chunk);
        if (input.length === 0) return;
        if (this.#pendingHighSurrogate !== null) {
          const first = input.charCodeAt(0);
          if (first >= 0xdc00 && first <= 0xdfff) {
            input = this.#pendingHighSurrogate + input;
          } else {
            input = "\uFFFD" + input;
          }
          this.#pendingHighSurrogate = null;
        }
        const last = input.charCodeAt(input.length - 1);
        if (last >= 0xd800 && last <= 0xdbff) {
          this.#pendingHighSurrogate = input.slice(-1);
          input = input.slice(0, -1);
        }
        if (input.length === 0) return;
        const encoded = this.#encoder.encode(input);
        if (encoded.byteLength > 0) controller.enqueue(encoded);
      },
      flush: (
        controller: TransformStreamDefaultController<Uint8Array>,
      ): void => {
        if (this.#pendingHighSurrogate !== null) {
          this.#pendingHighSurrogate = null;
          controller.enqueue(new Uint8Array([0xef, 0xbf, 0xbd]));
        }
      },
    });
  }

  get encoding(): string {
    return "utf-8";
  }

  get readable(): ReadableStream<Uint8Array> {
    return this.#transform.readable;
  }

  get writable(): WritableStream<string> {
    return this.#transform.writable;
  }
}

export type StreamBufferSource = ArrayBufferView | ArrayBuffer;

function isStreamBufferSource(value: unknown): value is StreamBufferSource {
  if (ArrayBuffer.isView(value)) return true;
  if (value instanceof ArrayBuffer) return true;
  if (
    typeof SharedArrayBuffer !== "undefined" &&
    value instanceof SharedArrayBuffer
  )
    return true;
  return false;
}

export interface TextDecoderStreamOptions {
  readonly fatal?: boolean;
  readonly ignoreBOM?: boolean;
}

export class TextDecoderStream {
  readonly #decoder: TextDecoder;
  readonly #transform: TransformStream<StreamBufferSource, string>;

  constructor(label: string = "utf-8", options: TextDecoderStreamOptions = {}) {
    this.#decoder = new TextDecoder(label, options);
    this.#transform = new TransformStream<StreamBufferSource, string>({
      transform: (
        chunk: StreamBufferSource,
        controller: TransformStreamDefaultController<string>,
      ): void => {
        if (!isStreamBufferSource(chunk)) {
          throw codedError(
            new TypeError(
              'The "chunk" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.',
            ),
            "ERR_INVALID_ARG_TYPE",
          );
        }
        const text = this.#decoder.decode(chunk, { stream: true });
        if (text.length > 0) controller.enqueue(text);
      },
      flush: (controller: TransformStreamDefaultController<string>): void => {
        const text = this.#decoder.decode();
        if (text.length > 0) controller.enqueue(text);
      },
    });
  }

  get encoding(): string {
    return this.#decoder.encoding;
  }

  get fatal(): boolean {
    return this.#decoder.fatal;
  }

  get ignoreBOM(): boolean {
    return this.#decoder.ignoreBOM;
  }

  get readable(): ReadableStream<string> {
    return this.#transform.readable;
  }

  get writable(): WritableStream<StreamBufferSource> {
    return this.#transform.writable;
  }
}

const streamCloneExportSymbol = Symbol.for("tint.web.cloneExport");
const streamTransferCheckSymbol = Symbol.for("tint.web.transferCheck");
const streamTransferDetachSymbol = Symbol.for("tint.web.transferDetach");

function uncloneableStream(): readonly [string, string, Uint8Array] {
  return ["uncloneable", "", new Uint8Array(0)];
}

Object.defineProperty(ReadableStream.prototype, streamCloneExportSymbol, {
  value: uncloneableStream,
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(ReadableStream.prototype, streamTransferCheckSymbol, {
  value(this: ReadableStream<unknown>): boolean {
    if (!(this instanceof ReadableStream) || this.locked) {
      throw new DOMException(
        "Cannot transfer a locked ReadableStream",
        "DataCloneError",
      );
    }
    return true;
  },
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(ReadableStream.prototype, streamTransferDetachSymbol, {
  value(this: ReadableStream<unknown>): ReadableStream<unknown> {
    if (!(this instanceof ReadableStream) || this.locked) {
      throw new DOMException(
        "Cannot transfer a locked ReadableStream",
        "DataCloneError",
      );
    }
    const reader = this.getReader();
    return new ReadableStream({
      async pull(controller): Promise<void> {
        const result = await reader.read();
        if (result.done) {
          controller.close();
          return;
        }
        controller.enqueue(result.value);
      },
      cancel(reason): Promise<void> {
        return reader.cancel(reason);
      },
    });
  },
  writable: false,
  enumerable: false,
  configurable: true,
});

Object.defineProperty(WritableStream.prototype, streamCloneExportSymbol, {
  value: uncloneableStream,
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(WritableStream.prototype, streamTransferCheckSymbol, {
  value(this: WritableStream<unknown>): boolean {
    if (!(this instanceof WritableStream) || this.locked) {
      throw new DOMException(
        "Cannot transfer a locked WritableStream",
        "DataCloneError",
      );
    }
    return true;
  },
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(WritableStream.prototype, streamTransferDetachSymbol, {
  value(this: WritableStream<unknown>): WritableStream<unknown> {
    if (!(this instanceof WritableStream) || this.locked) {
      throw new DOMException(
        "Cannot transfer a locked WritableStream",
        "DataCloneError",
      );
    }
    const writer = this.getWriter();
    return new WritableStream({
      write(chunk): Promise<void> {
        return writer.write(chunk);
      },
      close(): Promise<void> {
        return writer.close();
      },
      abort(reason): Promise<void> {
        return writer.abort(reason);
      },
    });
  },
  writable: false,
  enumerable: false,
  configurable: true,
});

Object.defineProperty(TransformStream.prototype, streamCloneExportSymbol, {
  value: uncloneableStream,
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(TransformStream.prototype, streamTransferCheckSymbol, {
  value(this: TransformStream<unknown, unknown>): boolean {
    if (
      !(this instanceof TransformStream) ||
      this.readable.locked ||
      this.writable.locked
    ) {
      throw new DOMException(
        "Cannot transfer a locked TransformStream",
        "DataCloneError",
      );
    }
    return true;
  },
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(TransformStream.prototype, streamTransferDetachSymbol, {
  value(
    this: TransformStream<unknown, unknown>,
  ): TransformStream<unknown, unknown> {
    if (
      !(this instanceof TransformStream) ||
      this.readable.locked ||
      this.writable.locked
    ) {
      throw new DOMException(
        "Cannot transfer a locked TransformStream",
        "DataCloneError",
      );
    }
    const origReader = this.readable.getReader();
    const origWriter = this.writable.getWriter();
    const out = new TransformStream<unknown, unknown>({
      async transform(chunk, controller): Promise<void> {
        await origWriter.write(chunk);
        const res = await origReader.read();
        if (!res.done) controller.enqueue(res.value);
      },
      async flush(controller): Promise<void> {
        await origWriter.close();
        for (;;) {
          const res = await origReader.read();
          if (res.done) break;
          controller.enqueue(res.value);
        }
      },
    });
    return out;
  },
  writable: false,
  enumerable: false,
  configurable: true,
});

const streamToStringTags: readonly (readonly [object, string])[] = [
  [ReadableStream.prototype, "ReadableStream"],
  [ReadableStreamDefaultReader.prototype, "ReadableStreamDefaultReader"],
  [ReadableStreamBYOBReader.prototype, "ReadableStreamBYOBReader"],
  [
    ReadableStreamDefaultController.prototype,
    "ReadableStreamDefaultController",
  ],
  [ReadableByteStreamController.prototype, "ReadableByteStreamController"],
  [ReadableStreamBYOBRequest.prototype, "ReadableStreamBYOBRequest"],
  [WritableStream.prototype, "WritableStream"],
  [WritableStreamDefaultWriter.prototype, "WritableStreamDefaultWriter"],
  [
    WritableStreamDefaultController.prototype,
    "WritableStreamDefaultController",
  ],
  [TransformStream.prototype, "TransformStream"],
  [
    TransformStreamDefaultController.prototype,
    "TransformStreamDefaultController",
  ],
  [CountQueuingStrategy.prototype, "CountQueuingStrategy"],
  [ByteLengthQueuingStrategy.prototype, "ByteLengthQueuingStrategy"],
  [TextEncoderStream.prototype, "TextEncoderStream"],
  [TextDecoderStream.prototype, "TextDecoderStream"],
];
for (const [proto, tag] of streamToStringTags) {
  Object.defineProperty(proto, Symbol.toStringTag, {
    value: tag,
    writable: false,
    enumerable: false,
    configurable: true,
  });
}
