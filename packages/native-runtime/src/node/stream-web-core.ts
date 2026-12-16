import { addAbortListener } from "./abort-listener.ts";
import { codedError } from "./coded-errors.ts";
import { StreamChange } from "./stream-state.ts";
import { disturbReadableStream } from "./stream-web-disturbance.ts";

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
    return { strategy: {}, mark: defaultHighWaterMark };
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
}
function deferred(): Deferred {
  let resolve = (): void => {};
  let reject = (_error: unknown): void => {};
  const promise = new Promise<void>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}
interface QueueEntry<T> {
  readonly value: T;
  readonly size: number;
}
interface ReadRequest<T> {
  readonly reader: ReadableStreamDefaultReader<T>;
  readonly resolve: (result: StreamRead<T>) => void;
  readonly reject: (error: unknown) => void;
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
  readonly start?: (controller: ReadableStreamDefaultController<T>) => unknown;
  readonly pull?: (controller: ReadableStreamDefaultController<T>) => unknown;
  readonly cancel?: (reason: unknown) => unknown;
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
    while (this.#pendingPullIntos.length > 0) {
      if (this.#queueTotalSize === 0) return;
      const desc = this.#pendingPullIntos[0];
      if (desc === undefined) return;
      if (this.#fillPullIntoDescriptorFromQueue(desc)) {
        this.#shiftPendingPullInto();
        this.#commitPullIntoDescriptor(desc);
      }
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
  constructor(source: UnderlyingByteSource, strategy?: Strategy<Uint8Array>);
  constructor(source?: UnderlyingSource<T>, strategy?: Strategy<T>);
  constructor(
    source: UnderlyingSource<T> | UnderlyingByteSource = {},
    strategy: Strategy<T> = {},
  ) {
    // Per WHATWG Streams: QueuingStrategy is converted at the WebIDL layer
    // before underlyingSource is converted in prose.
    if (
      strategy !== undefined &&
      strategy !== null &&
      typeof strategy !== "object" &&
      typeof strategy !== "function"
    ) {
      throw new TypeError("Queuing strategy must be an object");
    }
    const rawHwm: unknown =
      strategy === undefined || strategy === null
        ? undefined
        : Reflect.get(strategy, "highWaterMark");
    const hwmNumber = rawHwm === undefined ? undefined : Number(rawHwm);
    const rawSize: unknown =
      strategy === undefined || strategy === null
        ? undefined
        : Reflect.get(strategy, "size");
    if (rawSize !== undefined && typeof rawSize !== "function") {
      throw new TypeError("strategy.size must be a function");
    }
    const sourceObj: object =
      source === undefined || source === null
        ? {}
        : typeof source === "object" || typeof source === "function"
          ? source
          : {};
    const sourceType: unknown = Reflect.get(sourceObj, "type");
    if (sourceType !== undefined && sourceType !== "bytes") {
      throw codedError(
        new TypeError(
          "The property 'source.type' is invalid. Received '" +
            String(sourceType) +
            "'",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    if (sourceType === "bytes") {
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
      void Promise.resolve(started).then(
        (): void => byteController._onStarted(),
        (error: unknown): void => byteController._error(error),
      );
      return;
    }
    const startFn = extractOptionalCallback(sourceObj, "start");
    const pullFn = extractOptionalCallback(sourceObj, "pull");
    const cancelFn = extractOptionalCallback(sourceObj, "cancel");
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
      ...(startFn === undefined ? {} : { start: (c) => startFn(c) }),
      ...(pullFn === undefined ? {} : { pull: (c) => pullFn(c) }),
      ...(cancelFn === undefined ? {} : { cancel: (r) => cancelFn(r) }),
    };
    this.#mark = mark;
    const defaultController = new ReadableStreamDefaultController<T>(this);
    this.#controller = defaultController;
    this.#byteController = undefined;
    const started = this.#source.start?.(defaultController);
    void Promise.resolve(started).then(
      (): void => {
        this.#started = true;
        this.#pull();
      },
      (error: unknown): void => this.errorSource(error),
    );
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
    if (this.#reader instanceof ReadableStreamDefaultReader)
      this.#resolvePendingByteReadsDone();
  }
  _errorFromByteController(error: unknown): void {
    if (this.#state !== "readable") return;
    this.#state = "errored";
    this.#reason = error;
    this.#closed.reject(error);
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
      if (typeof options !== "object")
        throw codedError(
          new TypeError('The "options" argument must be of type object'),
          "ERR_INVALID_ARG_TYPE",
        );
      const mode: unknown = Reflect.get(options, "mode");
      if (mode === "byob") {
        return new ReadableStreamBYOBReader(this);
      }
      if (mode !== undefined)
        throw codedError(
          new TypeError(
            "The property 'options.mode' is invalid. Received '" +
              String(mode) +
              "'",
          ),
          "ERR_INVALID_ARG_VALUE",
        );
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
      req?.resolve({ value: undefined, done: true });
    }
  }
  #rejectPendingReads(error: unknown): void {
    while (this.#pendingHead < this.#pendingReads.length) {
      const req = this.#shiftPendingRead();
      req?.reject(error);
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
    if (this.#pulling) {
      this.#pullAgain = true;
      return;
    }
    for (;;) {
      if (
        !this.#started ||
        this.#closing ||
        this.#state !== "readable" ||
        (this.#pendingCount() === 0 && this.#length >= this.#mark) ||
        this.#source.pull === undefined
      )
        return;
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
      if (!isThenable(result)) {
        this.#pulling = false;
        if (!this.#pullAgain) return;
        this.#pullAgain = false;
        continue;
      }
      void Promise.resolve(result).then(
        (): void => {
          this.#pulling = false;
          if (this.#pullAgain) {
            this.#pullAgain = false;
            this.#pull();
          }
        },
        (error: unknown): void => {
          this.#pulling = false;
          this.errorSource(error);
        },
      );
      return;
    }
  }
  enqueue(chunk: T): void {
    if (this.#closing || this.#state !== "readable")
      throw new TypeError("ReadableStream cannot enqueue");
    const waiter = this.#shiftPendingRead();
    if (waiter !== undefined) {
      waiter.resolve({ value: chunk, done: false });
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
    this.#resolvePendingReadsDone();
  }
  errorSource(error: unknown): void {
    if (this.#state !== "readable") return;
    this.#state = "errored";
    this.#reason = error;
    this.#queueClear();
    this.#length = 0;
    this.#closed.reject(error);
    this.#rejectPendingReads(error);
  }
  _tryReadSync(
    reader: ReadableStreamDefaultReader<T>,
  ): { readonly value: T } | undefined {
    if (this.#byteController !== undefined) return undefined;
    if (this.#reader !== reader || this.#state === "errored") return undefined;
    const entry = this.#queueShift();
    if (entry === undefined) return undefined;
    disturbReadableStream(this);
    this.#length =
      this.#queueLength() === 0 ? 0 : Math.max(0, this.#length - entry.size);
    this.#closeIfDrained();
    this.#pull();
    return { value: entry.value };
  }
  readFor(reader: ReadableStreamDefaultReader<T>): Promise<StreamRead<T>> {
    disturbReadableStream(this);
    if (this.#reader !== reader)
      return Promise.reject(new TypeError("Reader was released"));
    if (this.#state === "errored") return Promise.reject(this.#reason);
    const byteController = this.#byteController;
    if (byteController !== undefined) {
      if (this.#state === "closed")
        return Promise.resolve({ value: undefined, done: true });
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
      this.#length =
        this.#queueLength() === 0 ? 0 : Math.max(0, this.#length - entry.size);
      this.#closeIfDrained();
      this.#pull();
      return Promise.resolve({ value: entry.value, done: false });
    }
    if (this.#state === "closed")
      return Promise.resolve({ value: undefined, done: true });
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
    const reader = new ReadableStreamDefaultReader<T>(this);
    const cancellation = deferred();
    let pulling: Promise<void> | undefined;
    let canceledLeft = false;
    let canceledRight = false;
    let leftReason: unknown;
    let rightReason: unknown;

    function sourceFailed(error: unknown): void {
      left.errorSource(error);
      right.errorSource(error);
      if (!canceledLeft || !canceledRight) cancellation.resolve();
    }
    const source = this;
    async function forward(): Promise<void> {
      let result: StreamRead<T>;
      try {
        result = await reader.read();
      } catch (error) {
        sourceFailed(error);
        return;
      }
      // A source error can follow fulfillment of its read before this job runs.
      if (source.#state === "errored") {
        sourceFailed(source.#reason);
      } else if (result.done) {
        if (!canceledLeft) left.closeSource();
        if (!canceledRight) right.closeSource();
        if (!canceledLeft || !canceledRight) cancellation.resolve();
      } else {
        if (!canceledLeft) left.enqueue(result.value);
        if (!canceledRight) right.enqueue(result.value);
      }
    }
    function pull(): Promise<void> {
      // Both controllers recheck their demand after the shared read completes.
      return (pulling ??= forward().finally(() => {
        pulling = undefined;
      }));
    }
    function cancelBranch(): Promise<void> {
      if (canceledLeft && canceledRight)
        void reader
          .cancel([leftReason, rightReason])
          .then(cancellation.resolve, cancellation.reject);
      return cancellation.promise;
    }
    const left = new ReadableStream<T>({
      pull,
      cancel(reason): Promise<void> {
        canceledLeft = true;
        leftReason = reason;
        return cancelBranch();
      },
    });
    const right = new ReadableStream<T>({
      pull,
      cancel(reason): Promise<void> {
        canceledRight = true;
        rightReason = reason;
        return cancelBranch();
      },
    });
    void this.#closed.promise.catch(sourceFailed);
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
  values(
    options: { readonly preventCancel?: boolean } = {},
  ): AsyncIterableIterator<T | undefined> {
    const preventCancel = Boolean(options.preventCancel);
    const reader = this.getReader();
    let finished = false;
    const iterator: AsyncIterableIterator<T | undefined> = {
      [Symbol.asyncIterator](): AsyncIterableIterator<T | undefined> {
        return iterator;
      },
      async next(): Promise<IteratorResult<T | undefined>> {
        if (finished) return { done: true, value: undefined };
        try {
          const result = await reader.read();
          if (result.done) {
            finished = true;
            reader.releaseLock();
            return { done: true, value: undefined };
          }
          return { done: false, value: result.value };
        } catch (error) {
          finished = true;
          reader.releaseLock();
          throw error;
        }
      },
      return(
        reason?: unknown,
      ): Promise<IteratorResult<T | undefined, unknown>> {
        if (!finished) {
          finished = true;
          if (!preventCancel) {
            const cancelPromise = reader.cancel(reason);
            reader.releaseLock();
            return cancelPromise.then(() => ({ done: true, value: reason }));
          }
          reader.releaseLock();
        }
        return Promise.resolve({ done: true, value: reason });
      },
    };
    return iterator;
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
    if (!(this instanceof ReadableStream))
      throw new TypeError("Illegal invocation");
    if (
      transform === null ||
      (typeof transform !== "object" && typeof transform !== "function")
    ) {
      throw new TypeError(
        "Failed to execute 'pipeThrough' on 'ReadableStream': parameter 1 is not an object.",
      );
    }
    const readable: unknown = Reflect.get(transform, "readable");
    const writable: unknown = Reflect.get(transform, "writable");
    if (!(readable instanceof ReadableStream)) {
      throw new TypeError(
        "Failed to execute 'pipeThrough' on 'ReadableStream': readable must be a ReadableStream.",
      );
    }
    if (!(writable instanceof WritableStream)) {
      throw new TypeError(
        "Failed to execute 'pipeThrough' on 'ReadableStream': writable must be a WritableStream.",
      );
    }
    if (
      options !== undefined &&
      options !== null &&
      typeof options !== "object" &&
      typeof options !== "function"
    ) {
      throw new TypeError(
        "Failed to execute 'pipeThrough' on 'ReadableStream': options must be an object.",
      );
    }
    const signal: unknown =
      options === undefined || options === null
        ? undefined
        : Reflect.get(options, "signal");
    if (signal !== undefined && !(signal instanceof AbortSignal)) {
      throw codedError(
        new TypeError('The "options.signal" argument must be an AbortSignal'),
        "ERR_INVALID_ARG_TYPE",
      );
    }
    if (this.locked) throw new TypeError("ReadableStream is locked");
    if (writable.locked) throw new TypeError("WritableStream is locked");
    void this.#pipeTo(writable, options).catch(() => {});
    return readable;
  }
  pipeTo(
    destination: WritableStream<T>,
    options: PipeOptions = {},
  ): Promise<void> {
    return this.#pipeTo(destination, options);
  }
  #pipeTo(
    destination: WritableStream<T>,
    options: PipeOptions = {},
  ): Promise<void> {
    if (!(destination instanceof WritableStream))
      return Promise.reject(
        new TypeError("Destination must be a WritableStream"),
      );
    let reader: ReadableStreamDefaultReader<T>;
    try {
      reader = this.getReader();
    } catch (error) {
      return Promise.reject(error);
    }
    let writer: WritableStreamDefaultWriter<T>;
    try {
      writer = destination.getWriter();
    } catch (error) {
      reader.releaseLock();
      return Promise.reject(error);
    }
    const preventClose = Boolean(options.preventClose);
    const preventAbort = Boolean(options.preventAbort);
    const preventCancel = Boolean(options.preventCancel);
    const signal = options.signal;
    if (signal !== undefined && !(signal instanceof AbortSignal)) {
      reader.releaseLock();
      writer.releaseLock();
      return Promise.reject(
        codedError(
          new TypeError('The "options.signal" argument must be an AbortSignal'),
          "ERR_INVALID_ARG_TYPE",
        ),
      );
    }
    disturbReadableStream(this);
    const done = deferred();
    let shuttingDown = false;
    let sourceClosed = false;
    let reading = false;
    let onReadDone: (() => void) | undefined;
    let subscription: Record<symbol, () => void> | undefined;
    const finalize = (isError: boolean, error?: unknown): void => {
      subscription?.[Symbol.dispose]?.();
      subscription = undefined;
      writer.releaseLock();
      reader.releaseLock();
      if (isError) done.reject(error);
      else done.resolve();
    };
    const waitForWrite = (): Promise<void> =>
      destination._state() === "writable"
        ? destination._waitIdle()
        : resolvedVoid;
    const shutdownWithAction = (
      action: () => Promise<void>,
      originalIsError: boolean,
      originalError?: unknown,
    ): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      void waitForWrite().then(() => {
        void action().then(
          () => finalize(originalIsError, originalError),
          (newError: unknown) => finalize(true, newError),
        );
      });
    };
    const shutdown = (isError: boolean, error?: unknown): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      void waitForWrite().then(() => finalize(isError, error));
    };
    const onAbort = (fromEvent: boolean): void => {
      if (
        fromEvent &&
        (shuttingDown ||
          this._state() === "closed" ||
          this._state() === "errored")
      ) {
        return;
      }
      const error = signal?.reason;
      const actions: (() => Promise<void>)[] = [];
      if (!preventAbort)
        actions.push(() =>
          destination._state() === "writable"
            ? writer.abort(error)
            : resolvedVoid,
        );
      if (!preventCancel)
        actions.push(() =>
          this._state() === "readable" ? reader.cancel(error) : resolvedVoid,
        );
      shutdownWithAction(
        () => Promise.all(actions.map((run) => run())).then(() => {}),
        true,
        error,
      );
    };
    if (signal !== undefined) {
      if (signal.aborted) {
        onAbort(false);
        return done.promise;
      }
      subscription = addAbortListener(signal, () => onAbort(true));
    }
    const onSourceErrored = (error: unknown): void => {
      if (!preventAbort)
        shutdownWithAction(() => writer.abort(error), true, error);
      else shutdown(true, error);
    };
    const onDestErrored = (error: unknown): void => {
      if (!preventCancel)
        shutdownWithAction(() => reader.cancel(error), true, error);
      else shutdown(true, error);
    };
    const onSourceClosed = (): void => {
      sourceClosed = true;
      const finish = (): void => {
        if (!preventClose) shutdownWithAction(() => writer.close(), false);
        else shutdown(false);
      };
      if (reading) onReadDone = finish;
      else finish();
    };
    const onDestClosed = (): void => {
      const error = new TypeError(
        "Cannot pipe to a closing or closed WritableStream",
      );
      if (!preventCancel)
        shutdownWithAction(() => reader.cancel(error), true, error);
      else shutdown(true, error);
    };
    if (this._state() === "errored") onSourceErrored(this._reason());
    else void reader.closed.then(() => {}, onSourceErrored);
    if (destination._state() === "errored")
      onDestErrored(destination._reason());
    else void writer.closed.then(() => {}, onDestErrored);
    if (this._state() === "closed") onSourceClosed();
    else void reader.closed.then(onSourceClosed, () => {});
    if (destination._state() === "closing" || destination._state() === "closed")
      onDestClosed();
    else void writer.closed.then(onDestClosed, () => {});

    const pump = async (): Promise<void> => {
      while (!shuttingDown && !sourceClosed) {
        if (destination._isPressured()) {
          try {
            await writer.ready;
          } catch {
            return;
          }
          if (shuttingDown || sourceClosed) return;
        }
        let batched = 0;
        while (
          !shuttingDown &&
          !sourceClosed &&
          !destination._isPressured() &&
          batched < 64
        ) {
          const syncChunk = this._tryReadSync(reader);
          if (syncChunk === undefined) break;
          destination._writeFromPipe(syncChunk.value);
          batched++;
        }
        if (shuttingDown || sourceClosed) return;
        if (destination._isPressured()) continue;
        if (batched >= 64) {
          await resolvedVoid;
          continue;
        }
        reading = true;
        let result: StreamRead<T>;
        try {
          result = await reader.read();
        } catch {
          reading = false;
          const finish = onReadDone;
          onReadDone = undefined;
          finish?.();
          return;
        }
        if (shuttingDown || result.done) {
          reading = false;
          const finish = onReadDone;
          onReadDone = undefined;
          finish?.();
          return;
        }
        destination._writeFromPipe(result.value);
        reading = false;
        if (onReadDone !== undefined) {
          const finish = onReadDone;
          onReadDone = undefined;
          finish();
        }
      }
    };
    if (!shuttingDown && !sourceClosed) void pump();
    return done.promise;
  }
}

export class ReadableStreamDefaultReader<T = unknown> {
  #stream: ReadableStream<T> | undefined;
  #closed = deferred();
  constructor(stream: ReadableStream<T>) {
    this.#stream = stream;
    const closed = this.#closed;
    const streamClosed = stream.acquire(this);
    const st = stream._state();
    if (st === "closed") {
      closed.resolve();
    } else if (st === "errored") {
      closed.reject(stream._reason());
    } else {
      void streamClosed.then(closed.resolve, closed.reject);
    }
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
  releaseLock(): void {
    const stream = this.#stream;
    if (stream === undefined) return;
    const wasReadable = stream._state() === "readable";
    stream.release(this);
    this.#stream = undefined;
    const error = new TypeError("Reader was released");
    if (wasReadable) {
      this.#closed.reject(error);
    } else {
      const released = deferred();
      released.reject(error);
      this.#closed = released;
    }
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
    void stream.acquire(this).then(closed.resolve, closed.reject);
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
    if (this.#stream === undefined) return;
    this.#stream._releaseBYOB(this);
    this.#stream = undefined;
    const error = new TypeError("Reader was released");
    this.#closed.reject(error);
    const released = deferred();
    released.reject(error);
    this.#closed = released;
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
  readonly #controller: WritableStreamDefaultController<T>;
  readonly #strategy: Strategy<T>;
  readonly #mark: number;
  readonly #closed = deferred();
  #ready = deferred();
  readonly #writeQueue: (WriteRequest<T> | undefined)[] = [];
  #writeHead = 0;
  readonly #drainWaiters: (() => void)[] = [];
  #started = false;
  #inFlight = false;
  #closePending: Deferred | undefined;
  #abortPending:
    { readonly reason: unknown; readonly deferred: Deferred } | undefined;
  #writer: WritableStreamDefaultWriter<T> | undefined;
  #state: "writable" | "closing" | "closed" | "errored" = "writable";
  #reason: unknown;
  #length = 0;
  #pressured = false;
  constructor(sink: UnderlyingSink<T> = {}, strategy: Strategy<T> = {}) {
    const extractedStrategy = extractStrategy<T>(strategy, 1, false);
    const sinkObj: object =
      sink === undefined || sink === null
        ? {}
        : typeof sink === "object" || typeof sink === "function"
          ? sink
          : {};
    const sinkType: unknown = Reflect.get(sinkObj, "type");
    if (sinkType !== undefined) {
      throw codedError(
        new RangeError("Invalid sink type: " + String(sinkType)),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    const startFn = extractOptionalCallback(sinkObj, "start");
    const writeFn = extractOptionalCallback(sinkObj, "write");
    const closeFn = extractOptionalCallback(sinkObj, "close");
    const abortFn = extractOptionalCallback(sinkObj, "abort");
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
    this.#pressured = this.#mark === 0;
    if (!this.#pressured) this.#ready.resolve();
    const started = this.#sink.start?.(this.#controller);
    void Promise.resolve(started).then(
      (): void => {
        this.#started = true;
        this.#advance();
      },
      (error: unknown): void => {
        this.#started = true;
        this.errorSink(error);
        this.#advance();
      },
    );
  }
  _state(): "writable" | "closing" | "closed" | "errored" {
    return this.#state;
  }
  _reason(): unknown {
    return this.#reason;
  }
  _isPressured(): boolean {
    return this.#pressured;
  }
  _waitIdle(): Promise<void> {
    if (!this.#inFlight && this.#writeHead >= this.#writeQueue.length)
      return resolvedVoid;
    return new Promise<void>((resolve) => {
      this.#drainWaiters.push(resolve);
    });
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
  get closedPromise(): Promise<void> {
    return this.#closed.promise;
  }
  get readyPromise(): Promise<void> {
    return this.#ready.promise;
  }
  get desired(): number | null {
    if (this.#state === "errored") return null;
    return this.#state === "closed" ? 0 : this.#mark - this.#length;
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
        this.#length =
          this.#writeHead >= this.#writeQueue.length
            ? 0
            : Math.max(0, this.#length - req.size);
        req.reject?.(error);
      }
    }
    this.#length = 0;
  }
  #notifyDrained(): void {
    if (this.#drainWaiters.length === 0) return;
    const waiters = this.#drainWaiters.slice();
    this.#drainWaiters.length = 0;
    for (const wake of waiters) wake();
  }
  #completeWriteOk(req: WriteRequest<T>): void {
    this.#length =
      this.#writeHead >= this.#writeQueue.length
        ? 0
        : Math.max(0, this.#length - req.size);
    req.resolve?.();
    if (
      this.#pressured &&
      this.#length < this.#mark &&
      this.#state === "writable"
    ) {
      this.#pressured = false;
      this.#ready.resolve();
    }
  }
  #completeWriteError(req: WriteRequest<T>, error: unknown): void {
    this.#length =
      this.#writeHead >= this.#writeQueue.length
        ? 0
        : Math.max(0, this.#length - req.size);
    this.errorSink(error);
    req.reject?.(error);
    this.#failQueuedWrites(this.#reason);
    if (this.#closePending !== undefined) {
      const pending = this.#closePending;
      this.#closePending = undefined;
      pending.reject(this.#reason);
    }
    this.#notifyDrained();
  }
  #finishClose(closeDef: Deferred): void {
    if (this.#state === "errored") {
      closeDef.reject(this.#reason);
      this.#notifyDrained();
      return;
    }
    this.#inFlight = true;
    let result: unknown;
    try {
      result = this.#sink.close?.();
    } catch (error) {
      this.#inFlight = false;
      this.errorSink(error);
      closeDef.reject(error);
      this.#notifyDrained();
      return;
    }
    const done = (): void => {
      this.#inFlight = false;
      if (this.#state === "errored") {
        closeDef.reject(this.#reason);
      } else {
        this.#state = "closed";
        this.#closed.resolve();
        closeDef.resolve();
      }
      this.#notifyDrained();
      this.#advance();
    };
    const fail = (error: unknown): void => {
      this.#inFlight = false;
      this.errorSink(error);
      closeDef.reject(error);
      this.#notifyDrained();
      this.#advance();
    };
    if (isThenable(result)) void Promise.resolve(result).then(done, fail);
    else done();
  }
  #finishAbort(reason: unknown, abortDef: Deferred): void {
    this.#inFlight = true;
    let result: unknown;
    try {
      result = this.#sink.abort?.(reason);
    } catch (error) {
      this.#inFlight = false;
      abortDef.reject(error);
      this.#notifyDrained();
      return;
    }
    const done = (): void => {
      this.#inFlight = false;
      abortDef.resolve();
      this.#notifyDrained();
    };
    const fail = (error: unknown): void => {
      this.#inFlight = false;
      abortDef.reject(error);
      this.#notifyDrained();
    };
    if (isThenable(result)) void Promise.resolve(result).then(done, fail);
    else done();
  }
  #advance(): void {
    if (!this.#started || this.#inFlight) return;
    for (;;) {
      if (this.#abortPending !== undefined) {
        const pending = this.#abortPending;
        this.#abortPending = undefined;
        this.#finishAbort(pending.reason, pending.deferred);
        return;
      }
      if (this.#state === "errored") {
        this.#failQueuedWrites(this.#reason);
        if (this.#closePending !== undefined) {
          const pending = this.#closePending;
          this.#closePending = undefined;
          pending.reject(this.#reason);
        }
        this.#notifyDrained();
        return;
      }
      const req = this.#shiftWrite();
      if (req === undefined) {
        if (this.#closePending !== undefined) {
          const closeDef = this.#closePending;
          this.#closePending = undefined;
          this.#finishClose(closeDef);
          return;
        }
        this.#notifyDrained();
        return;
      }
      this.#inFlight = true;
      let result: unknown;
      try {
        // An omitted write argument is delivered to the underlying sink.
        result =
          this.#sink.write === undefined
            ? undefined
            : Reflect.apply(this.#sink.write, this.#sink, [
                req.chunk,
                this.#controller,
              ]);
      } catch (error) {
        this.#inFlight = false;
        this.#completeWriteError(req, error);
        continue;
      }
      if (isThenable(result)) {
        void Promise.resolve(result).then(
          (): void => {
            this.#inFlight = false;
            this.#completeWriteOk(req);
            this.#advance();
          },
          (error: unknown): void => {
            this.#inFlight = false;
            this.#completeWriteError(req, error);
            this.#advance();
          },
        );
        return;
      }
      this.#inFlight = false;
      this.#completeWriteOk(req);
    }
  }
  errorSink(error: unknown): void {
    if (this.#state === "errored" || this.#state === "closed") return;
    this.#state = "errored";
    this.#reason = error;
    if (!this.#pressured) this.#ready = deferred();
    this.#ready.reject(error);
    this.#failQueuedWrites(error);
    this.#closed.reject(error);
    if (!this.#inFlight) this.#notifyDrained();
  }
  _writeFromPipe(chunk: T | undefined): void {
    if (this.#state !== "writable") return;
    let size: number;
    try {
      size = sizeOf(chunk, this.#strategy);
    } catch (error) {
      this.errorSink(error);
      return;
    }
    this.#length += size;
    if (!this.#pressured && this.#length >= this.#mark) {
      this.#pressured = true;
      this.#ready = deferred();
    }
    this.#writeQueue.push({
      chunk,
      size,
      resolve: undefined,
      reject: undefined,
    });
    this.#advance();
  }
  writeSink(chunk: T | undefined): Promise<void> {
    if (this.#state === "errored") return Promise.reject(this.#reason);
    if (this.#state !== "writable")
      return Promise.reject(new TypeError("WritableStream is closing"));
    let size: number;
    try {
      size = sizeOf(chunk, this.#strategy);
    } catch (error) {
      this.errorSink(error);
      return Promise.reject(error);
    }
    this.#length += size;
    if (!this.#pressured && this.#length >= this.#mark) {
      this.#pressured = true;
      this.#ready = deferred();
    }
    let settled = false;
    let failed = false;
    let failReason: unknown;
    let resolvePromise: (() => void) | undefined;
    let rejectPromise: ((error: unknown) => void) | undefined;
    this.#writeQueue.push({
      chunk,
      size,
      resolve: (): void => {
        if (resolvePromise !== undefined) resolvePromise();
        else settled = true;
      },
      reject: (error: unknown): void => {
        if (rejectPromise !== undefined) rejectPromise(error);
        else {
          settled = true;
          failed = true;
          failReason = error;
        }
      },
    });
    this.#advance();
    if (settled) return failed ? Promise.reject(failReason) : resolvedVoid;
    return new Promise<void>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
  }
  close(): Promise<void> {
    if (this.locked)
      return Promise.reject(new TypeError("WritableStream is locked"));
    return this.closeSink();
  }
  closeSink(): Promise<void> {
    if (this.#state === "errored") return Promise.reject(this.#reason);
    if (this.#state !== "writable")
      return Promise.reject(new TypeError("WritableStream is closing"));
    this.#state = "closing";
    this.#ready.resolve();
    const closeDef = deferred();
    this.#closePending = closeDef;
    this.#advance();
    return closeDef.promise;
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
    this.errorSink(reason);
    const abortDef = deferred();
    this.#abortPending = { reason, deferred: abortDef };
    this.#advance();
    return abortDef.promise;
  }
}
export class WritableStreamDefaultWriter<T = unknown> {
  #stream: WritableStream<T> | undefined;
  readonly #released = deferred();
  constructor(stream: WritableStream<T>) {
    this.#stream = stream;
    stream.acquire(this);
  }
  get closed(): Promise<void> {
    return this.#stream?.closedPromise ?? this.#released.promise;
  }
  get ready(): Promise<void> {
    return this.#stream?.readyPromise ?? this.#released.promise;
  }
  get desiredSize(): number | null {
    const stream = this.#stream;
    if (stream === undefined) throw new TypeError("Writer was released");
    return stream.desired;
  }
  write(chunk?: T): Promise<void> {
    if (this.#stream === undefined)
      return Promise.reject(new TypeError("Writer was released"));
    return this.#stream.writeSink(chunk);
  }
  close(): Promise<void> {
    if (this.#stream === undefined)
      return Promise.reject(new TypeError("Writer was released"));
    return this.#stream.closeSink();
  }
  abort(reason?: unknown): Promise<void> {
    if (this.#stream === undefined)
      return Promise.reject(new TypeError("Writer was released"));
    return this.#stream.abortSink(reason);
  }
  releaseLock(): void {
    if (this.#stream === undefined) return;
    this.#stream.release(this);
    this.#stream = undefined;
    this.#released.reject(new TypeError("Writer was released"));
  }
}

export class CountQueuingStrategy {
  readonly highWaterMark: number;
  constructor(init: { readonly highWaterMark: number }) {
    this.highWaterMark = Number(init.highWaterMark);
  }
  size(): number {
    return 1;
  }
}
export class ByteLengthQueuingStrategy {
  readonly highWaterMark: number;
  constructor(init: { readonly highWaterMark: number }) {
    this.highWaterMark = Number(init.highWaterMark);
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
}

export class TransformStreamDefaultController<T = unknown> {
  readonly #readable: ReadableStreamDefaultController<T>;
  readonly #failure: (error: unknown) => void;
  readonly #terminate: () => void;
  readonly #onEnqueue: (() => void) | undefined;
  constructor(
    readable: ReadableStreamDefaultController<T>,
    failure: (error: unknown) => void,
    terminate: () => void,
    onEnqueue?: () => void,
  ) {
    this.#readable = readable;
    this.#failure = failure;
    this.#terminate = terminate;
    this.#onEnqueue = onEnqueue;
  }
  get desiredSize(): number | null {
    return this.#readable.desiredSize;
  }
  enqueue(chunk: T): void {
    this.#readable.enqueue(chunk);
    this.#onEnqueue?.();
  }
  error(reason?: unknown): void {
    this.#failure(reason);
  }
  terminate(): void {
    this.#terminate();
  }
}

export class TransformStream<I = unknown, O = I> {
  readonly readable: ReadableStream<O>;
  readonly writable: WritableStream<I>;
  constructor(
    transformer: Transformer<I, O> = {},
    writableStrategy: Strategy<I> = {},
    readableStrategy: Strategy<O> = {},
  ) {
    const changed = new StreamChange();
    let readController: ReadableStreamDefaultController<O> | undefined;
    let writeController: WritableStreamDefaultController<I> | undefined;
    let demanded = false;
    let failed = false;
    let terminated = false;
    let readableClosing = false;
    let reason: unknown;
    function fail(error: unknown): void {
      if (failed) return;
      failed = true;
      reason = error;
      if (!terminated) readController?.error(error);
      writeController?.error(error);
      changed.notify();
    }
    function terminate(): void {
      if (!readableClosing && !failed) {
        readableClosing = true;
        try {
          readController?.close();
        } catch {
          /* Readable may already be closing or closed. */
        }
      }
      if (failed || terminated) return;
      terminated = true;
      reason = codedError(
        new TypeError("Invalid state: TransformStream has been terminated"),
        "ERR_INVALID_STATE",
      );
      writeController?.error(reason);
      changed.notify();
    }
    this.readable = new ReadableStream<O>(
      {
        start(controller): void {
          readController = controller;
        },
        pull(): void {
          demanded = true;
          changed.notify();
        },
        cancel(cancelReason: unknown): unknown {
          const result = transformer.cancel?.(cancelReason);
          fail(cancelReason);
          return result;
        },
      },
      { highWaterMark: 0, ...readableStrategy },
    );
    const readable = readController;
    if (readable === undefined) throw new Error("Missing transform controller");
    const controller = new TransformStreamDefaultController<O>(
      readable,
      fail,
      terminate,
      () => {
        if ((readable.desiredSize ?? 0) <= 0) demanded = false;
      },
    );
    this.writable = new WritableStream<I>(
      {
        start(sink): unknown {
          writeController = sink;
          sink.signal.addEventListener(
            "abort",
            () => fail(sink.signal.reason),
            { once: true },
          );
          return transformer.start?.(controller);
        },
        write(chunk): unknown {
          const runTransform = (): unknown => {
            if (failed || terminated) throw reason;
            try {
              if (transformer.transform === undefined) {
                Reflect.apply(controller.enqueue, controller, [chunk]);
                return undefined;
              }
              const res = transformer.transform(chunk, controller);
              if (!isThenable(res)) return undefined;
              return Promise.resolve(res).catch((error: unknown) => {
                fail(error);
                throw error;
              });
            } catch (error) {
              fail(error);
              throw error;
            }
          };
          if (
            demanded ||
            failed ||
            terminated ||
            (readable.desiredSize ?? 0) > 0
          )
            return runTransform();
          return (async (): Promise<void> => {
            while (
              !demanded &&
              !failed &&
              !terminated &&
              (readable.desiredSize ?? 0) <= 0
            )
              await changed.wait();
            await runTransform();
          })();
        },
        async close(): Promise<void> {
          try {
            await transformer.flush?.(controller);
            if (failed) throw reason;
            if (!terminated && !readableClosing) {
              readableClosing = true;
              readable.close();
            }
          } catch (error) {
            fail(error);
            throw error;
          }
        },
        abort(abortReason: unknown): unknown {
          const result = transformer.cancel?.(abortReason);
          fail(abortReason);
          return result;
        },
      },
      writableStrategy,
    );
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
