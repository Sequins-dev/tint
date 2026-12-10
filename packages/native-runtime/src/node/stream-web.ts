import { addAbortListener } from "./events.ts";
import { codedError } from "./coded-errors.ts";
import { StreamChange } from "./stream-state.ts";
import { disturbReadableStream } from "./stream-web-disturbance.ts";

interface Strategy<T> {
  readonly highWaterMark?: number;
  readonly size?: (chunk: T) => number;
}
function highWater(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (Number.isNaN(Number(value)) || value < 0)
    throw new RangeError("Invalid highWaterMark");
  return Number(value);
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
  readonly start?: (controller: ReadableStreamDefaultController<T>) => unknown;
  readonly pull?: (controller: ReadableStreamDefaultController<T>) => unknown;
  readonly cancel?: (reason: unknown) => unknown;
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

export class ReadableStream<T = unknown> {
  static from<U>(
    iterable: Iterable<U> | AsyncIterable<U>,
  ): ReadableStream<Awaited<U>> {
    if (iterable === null || iterable === undefined)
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
  readonly #closed = deferred();
  readonly #controller: ReadableStreamDefaultController<T>;
  #length = 0;
  #state: "readable" | "closed" | "errored" = "readable";
  #reason: unknown;
  #reader: ReadableStreamDefaultReader<T> | undefined;
  #closing = false;
  #started = false;
  #pulling = false;
  #pullAgain = false;
  constructor(source: UnderlyingSource<T> = {}, strategy: Strategy<T> = {}) {
    const sourceType: unknown =
      source !== null && typeof source === "object"
        ? Reflect.get(source, "type")
        : undefined;
    if (sourceType !== undefined) {
      if (sourceType === "bytes")
        throw codedError(
          new TypeError(
            "ReadableStream byte streams (type: 'bytes') are not supported",
          ),
          "ERR_INVALID_ARG_VALUE",
        );
      throw codedError(
        new RangeError(
          "The property 'source.type' is invalid. Received '" +
            String(sourceType) +
            "'",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    this.#source = source;
    this.#strategy = strategy;
    this.#mark = highWater(strategy.highWaterMark, 1);
    this.#controller = new ReadableStreamDefaultController<T>(this);
    const started = source.start?.(this.#controller);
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
  get locked(): boolean {
    return this.#reader !== undefined;
  }
  getReader(options?: {
    readonly mode?: unknown;
  }): ReadableStreamDefaultReader<T> {
    if (options !== undefined && options !== null) {
      if (typeof options !== "object")
        throw codedError(
          new TypeError('The "options" argument must be of type object'),
          "ERR_INVALID_ARG_TYPE",
        );
      const mode: unknown = Reflect.get(options, "mode");
      if (mode === "byob")
        throw codedError(
          new TypeError("The argument 'stream' must be a byte stream."),
          "ERR_INVALID_ARG_VALUE",
        );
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
  acquire(reader: ReadableStreamDefaultReader<T>): Promise<void> {
    if (this.locked) throw new TypeError("ReadableStream is locked");
    this.#reader = reader;
    return this.#closed.promise;
  }
  release(reader: ReadableStreamDefaultReader<T>): void {
    if (this.#reader === reader) {
      this.#reader = undefined;
      this.#rejectPendingReads(new TypeError("Reader was released"));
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
      this.#pulling = true;
      let result: unknown;
      try {
        result = this.#source.pull(this.#controller);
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
    if (this.#reader !== reader || this.#state === "errored") return undefined;
    const entry = this.#queueShift();
    if (entry === undefined) return undefined;
    disturbReadableStream(this);
    this.#length -= entry.size;
    this.#closeIfDrained();
    this.#pull();
    return { value: entry.value };
  }
  readFor(reader: ReadableStreamDefaultReader<T>): Promise<StreamRead<T>> {
    disturbReadableStream(this);
    if (this.#reader !== reader)
      return Promise.reject(new TypeError("Reader was released"));
    if (this.#state === "errored") return Promise.reject(this.#reason);
    const entry = this.#queueShift();
    if (entry !== undefined) {
      this.#length -= entry.size;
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
  async cancel(reason?: unknown): Promise<void> {
    if (this.locked) throw new TypeError("ReadableStream is locked");
    await this.cancelSource(reason);
  }
  async cancelSource(reason: unknown): Promise<void> {
    disturbReadableStream(this);
    if (this.#state === "closed") return;
    if (this.#state === "errored") throw this.#reason;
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
  values(
    options: { readonly preventCancel?: boolean } = {},
  ): AsyncIterableIterator<T | undefined> {
    const preventCancel = options.preventCancel === true;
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
      async return(reason?: unknown): Promise<IteratorResult<T | undefined>> {
        if (!finished) {
          finished = true;
          try {
            if (!preventCancel) await reader.cancel(reason);
          } finally {
            reader.releaseLock();
          }
        }
        return { done: true, value: undefined };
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
    if (this.locked || transform.writable.locked)
      throw new TypeError("Stream is locked");
    void this.pipeTo(transform.writable, options).catch(() => {});
    return transform.readable;
  }
  pipeTo(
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
    const preventClose = options.preventClose === true;
    const preventAbort = options.preventAbort === true;
    const preventCancel = options.preventCancel === true;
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
    const onAbort = (): void => {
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
        onAbort();
        return done.promise;
      }
      subscription = addAbortListener(signal, onAbort);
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
    void stream.acquire(this).then(closed.resolve, closed.reject);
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
    if (this.#stream === undefined) return;
    this.#stream.release(this);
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
  constructor(stream: WritableStream<T>) {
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
    this.#sink = sink;
    this.#strategy = strategy;
    this.#mark = highWater(strategy.highWaterMark, 1);
    this.#controller = new WritableStreamDefaultController<T>(this);
    this.#pressured = this.#mark === 0;
    if (!this.#pressured) this.#ready.resolve();
    void Promise.resolve(sink.start?.(this.#controller)).then(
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
        this.#length -= req.size;
        req.reject?.(error);
      }
    }
  }
  #notifyDrained(): void {
    if (this.#drainWaiters.length === 0) return;
    const waiters = this.#drainWaiters.slice();
    this.#drainWaiters.length = 0;
    for (const wake of waiters) wake();
  }
  #completeWriteOk(req: WriteRequest<T>): void {
    this.#length -= req.size;
    if (
      this.#pressured &&
      this.#length < this.#mark &&
      this.#state === "writable"
    ) {
      this.#pressured = false;
      this.#ready.resolve();
    }
    req.resolve?.();
  }
  #completeWriteError(req: WriteRequest<T>, error: unknown): void {
    this.#length -= req.size;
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
    this.#closed.reject(error);
    if (!this.#pressured) this.#ready = deferred();
    this.#ready.reject(error);
    this.#failQueuedWrites(error);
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
}

export class TransformStreamDefaultController<T = unknown> {
  readonly #readable: ReadableStreamDefaultController<T>;
  readonly #failure: (error: unknown) => void;
  readonly #terminate: () => void;
  constructor(
    readable: ReadableStreamDefaultController<T>,
    failure: (error: unknown) => void,
    terminate: () => void,
  ) {
    this.#readable = readable;
    this.#failure = failure;
    this.#terminate = terminate;
  }
  get desiredSize(): number | null {
    return this.#readable.desiredSize;
  }
  enqueue(chunk: T): void {
    this.#readable.enqueue(chunk);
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
        cancel: fail,
      },
      { highWaterMark: 0, ...readableStrategy },
    );
    const readable = readController;
    if (readable === undefined) throw new Error("Missing transform controller");
    const controller = new TransformStreamDefaultController<O>(
      readable,
      fail,
      terminate,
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
            demanded = false;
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
        abort: fail,
      },
      writableStrategy,
    );
  }
}

const web = {
  ReadableStream,
  ReadableStreamDefaultReader,
  ReadableStreamDefaultController,
  WritableStream,
  WritableStreamDefaultWriter,
  WritableStreamDefaultController,
  CountQueuingStrategy,
  ByteLengthQueuingStrategy,
  TransformStream,
  TransformStreamDefaultController,
};
export default web;
