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

export interface UnderlyingSource<T> {
  readonly start?: (controller: ReadableStreamDefaultController<T>) => unknown;
  readonly pull?: (controller: ReadableStreamDefaultController<T>) => unknown;
  readonly cancel?: (reason: unknown) => unknown;
}
export interface StreamRead<T> {
  readonly value: T | undefined;
  readonly done: boolean;
}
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
  readonly #source: UnderlyingSource<T>;
  readonly #strategy: Strategy<T>;
  readonly #mark: number;
  readonly #queue: (QueueEntry<T> | undefined)[] = [];
  #queueHead = 0;
  readonly #change = new StreamChange();
  readonly #closed = deferred();
  readonly #controller: ReadableStreamDefaultController<T>;
  #length = 0;
  #pending = 0;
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
      this.#change.notify();
    }
  }
  desiredSize(): number | null {
    if (this.#state === "errored") return null;
    return this.#state === "closed" ? 0 : this.#mark - this.#length;
  }
  #queueLength(): number {
    return this.#queue.length - this.#queueHead;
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
      (this.#pending <= this.#queueLength() && this.#length >= this.#mark) ||
      this.#source.pull === undefined
    )
      return;
    if (this.#pulling) {
      this.#pullAgain = true;
      return;
    }
    this.#pulling = true;
    let result: unknown;
    try {
      result = this.#source.pull(this.#controller);
    } catch (error) {
      this.errorSource(error);
      return;
    }
    void Promise.resolve(result).then(
      (): void => {
        this.#pulling = false;
        if (this.#pullAgain) {
          this.#pullAgain = false;
          this.#pull();
        }
      },
      (error: unknown): void => this.errorSource(error),
    );
  }
  enqueue(chunk: T): void {
    if (this.#closing || this.#state !== "readable")
      throw new TypeError("ReadableStream cannot enqueue");
    try {
      const size =
        this.#pending > this.#queueLength() ? 0 : sizeOf(chunk, this.#strategy);
      this.#queue.push({ value: chunk, size });
      this.#length += size;
      this.#change.notify();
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
    this.#change.notify();
  }
  errorSource(error: unknown): void {
    if (this.#state !== "readable") return;
    this.#state = "errored";
    this.#reason = error;
    this.#queueClear();
    this.#length = 0;
    this.#closed.reject(error);
    this.#change.notify();
  }
  async readFor(
    reader: ReadableStreamDefaultReader<T>,
  ): Promise<StreamRead<T>> {
    disturbReadableStream(this);
    this.#pending++;
    try {
      for (;;) {
        if (this.#reader !== reader) throw new TypeError("Reader was released");
        if (this.#state === "errored") throw this.#reason;
        const entry = this.#queueShift();
        if (entry !== undefined) {
          this.#length -= entry.size;
          this.#closeIfDrained();
          return { value: entry.value, done: false };
        }
        if (this.#state === "closed") return { value: undefined, done: true };
        const changed = this.#change.wait();
        this.#pull();
        await changed;
      }
    } finally {
      this.#pending--;
      this.#pull();
    }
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
    let currentRead: Promise<void> | undefined;
    let currentWrite: Promise<void> = Promise.resolve();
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
      destination._state() === "writable" ? currentWrite : Promise.resolve();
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
            : Promise.resolve(),
        );
      if (!preventCancel)
        actions.push(() =>
          this._state() === "readable"
            ? reader.cancel(error)
            : Promise.resolve(),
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
      if (currentRead !== undefined) void currentRead.then(finish);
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
        try {
          await writer.ready;
        } catch {
          return;
        }
        if (shuttingDown || sourceClosed) return;
        const readCycle = deferred();
        currentRead = readCycle.promise;
        let result: StreamRead<T>;
        try {
          result = await reader.read();
        } catch {
          currentRead = undefined;
          readCycle.resolve();
          return;
        }
        if (shuttingDown || result.done) {
          currentRead = undefined;
          readCycle.resolve();
          return;
        }
        const write = writer.write(result.value);
        currentWrite = write.catch(() => {});
        void write.catch(() => {});
        currentRead = undefined;
        readCycle.resolve();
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
  async read(): Promise<StreamRead<T>> {
    const stream = this.#stream;
    if (stream === undefined) throw new TypeError("Reader was released");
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
  #chain: Promise<void>;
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
    this.#chain = Promise.resolve(sink.start?.(this.#controller)).then(
      (): void => {},
      (error: unknown): void => this.errorSink(error),
    );
  }
  _state(): "writable" | "closing" | "closed" | "errored" {
    return this.#state;
  }
  _reason(): unknown {
    return this.#reason;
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
  errorSink(error: unknown): void {
    if (this.#state === "errored" || this.#state === "closed") return;
    this.#state = "errored";
    this.#reason = error;
    this.#closed.reject(error);
    if (!this.#pressured) this.#ready = deferred();
    this.#ready.reject(error);
  }
  async writeSink(chunk: T | undefined): Promise<void> {
    if (this.#state === "errored") throw this.#reason;
    if (this.#state !== "writable")
      throw new TypeError("WritableStream is closing");
    let size: number;
    try {
      size = sizeOf(chunk, this.#strategy);
    } catch (error) {
      this.errorSink(error);
      throw error;
    }
    this.#length += size;
    if (!this.#pressured && this.#length >= this.#mark) {
      this.#pressured = true;
      this.#ready = deferred();
    }
    const write = this.#chain.then(async () => {
      if (this.#state === "errored") throw this.#reason;
      try {
        // An omitted write argument is delivered to the underlying sink.
        if (this.#sink.write !== undefined)
          await Reflect.apply(this.#sink.write, this.#sink, [
            chunk,
            this.#controller,
          ]);
      } catch (error) {
        this.errorSink(error);
        throw error;
      } finally {
        this.#length -= size;
        if (
          this.#pressured &&
          this.#length < this.#mark &&
          this.#state === "writable"
        ) {
          this.#pressured = false;
          this.#ready.resolve();
        }
      }
    });
    this.#chain = write.catch(() => {});
    await write;
  }
  async close(): Promise<void> {
    if (this.locked) throw new TypeError("WritableStream is locked");
    await this.closeSink();
  }
  async closeSink(): Promise<void> {
    if (this.#state === "errored") throw this.#reason;
    if (this.#state !== "writable")
      throw new TypeError("WritableStream is closing");
    this.#state = "closing";
    this.#ready.resolve();
    await this.#chain;
    if (this.#closedStateIsError()) throw this.#reason;
    try {
      await this.#sink.close?.();
      if (this.#closedStateIsError()) throw this.#reason;
      this.#state = "closed";
      this.#closed.resolve();
    } catch (error) {
      this.errorSink(error);
      throw error;
    }
  }
  #closedStateIsError(): boolean {
    return this.#state === "errored";
  }
  async abort(reason?: unknown): Promise<void> {
    if (this.locked) throw new TypeError("WritableStream is locked");
    await this.abortSink(reason);
  }
  async abortSink(reason: unknown): Promise<void> {
    if (this.#state === "closed" || this.#state === "errored") return;
    this.#controller.interrupt(reason);
    this.errorSink(reason);
    await this.#chain;
    await this.#sink.abort?.(reason);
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
  async write(chunk?: T): Promise<void> {
    if (this.#stream === undefined) throw new TypeError("Writer was released");
    await this.#stream.writeSink(chunk);
  }
  async close(): Promise<void> {
    if (this.#stream === undefined) throw new TypeError("Writer was released");
    await this.#stream.closeSink();
  }
  async abort(reason?: unknown): Promise<void> {
    if (this.#stream === undefined) throw new TypeError("Writer was released");
    await this.#stream.abortSink(reason);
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
        async write(chunk): Promise<void> {
          while (
            !demanded &&
            !failed &&
            !terminated &&
            (readable.desiredSize ?? 0) <= 0
          )
            await changed.wait();
          if (failed || terminated) throw reason;
          demanded = false;
          try {
            if (transformer.transform === undefined)
              Reflect.apply(controller.enqueue, controller, [chunk]);
            else await transformer.transform(chunk, controller);
          } catch (error) {
            fail(error);
            throw error;
          }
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
