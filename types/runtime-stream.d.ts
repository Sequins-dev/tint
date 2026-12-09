declare module "node:stream" {
  import type { Buffer } from "node:buffer";
  import { EventEmitter } from "node:events";
  export type Completion = (error?: Error | null) => void;
  export interface StreamOptions {
    objectMode?: boolean;
    highWaterMark?: number;
    emitClose?: boolean;
    autoDestroy?: boolean;
    signal?: AbortSignal;
    construct?(callback: Completion): void;
    destroy?(error: Error | null, callback: Completion): void;
  }
  export interface ArrayOptions {
    concurrency?: number;
    highWaterMark?: number;
    signal?: AbortSignal;
  }
  interface WebReadableStreamLike<T = unknown> extends AsyncIterable<T> {
    readonly locked: boolean;
    getReader(): {
      read(): Promise<
        { done: false; value: T } | { done: true; value: undefined }
      >;
      cancel(reason?: unknown): Promise<void>;
      releaseLock(): void;
    };
    cancel(reason?: unknown): Promise<void>;
  }
  interface WebWritableStreamLike<T = unknown> {
    readonly locked: boolean;
    getWriter(): {
      readonly ready: Promise<void>;
      write(chunk: T): Promise<void>;
      close(): Promise<void>;
      abort(reason?: unknown): Promise<void>;
      releaseLock(): void;
    };
    abort(reason?: unknown): Promise<void>;
    close(): Promise<void>;
  }
  interface WebTransformStreamLike<I = unknown, O = unknown> {
    readonly readable: WebReadableStreamLike<O>;
    readonly writable: WebWritableStreamLike<I>;
  }
  interface StreamEvents {
    error: [Error];
    close: [];
  }
  interface ReadableEvents<T> extends StreamEvents {
    data: [T];
    readable: [];
    end: [];
    pause: [];
    resume: [];
  }
  interface WritableEvents extends StreamEvents {
    drain: [];
    prefinish: [];
    finish: [];
    pipe: [Readable<unknown>];
    unpipe: [Readable<unknown>];
  }
  export class Stream<
    Events extends Record<keyof Events, unknown[]> = StreamEvents,
  > extends EventEmitter<Events> {
    constructor(options?: StreamOptions);
    readonly constructed: boolean;
    readonly destroyed: boolean;
    readonly closed: boolean;
    readonly errored: Error | null;
    destroy(error?: Error | null): this;
  }
  export interface ReadableOptions<T = unknown> extends StreamOptions {
    encoding?: string | null;
    read?(this: Readable<T>, size: number): void;
  }
  export class Readable<
    T = unknown,
    Events extends Record<keyof Events, unknown[]> = {},
  >
    extends Stream<ReadableEvents<T> & Events>
    implements AsyncIterable<T>
  {
    constructor(options?: ReadableOptions<T>);
    static from(
      source: string,
      options?: ReadableOptions<string>,
    ): Readable<string>;
    static from(
      source: Buffer,
      options?: ReadableOptions<Buffer>,
    ): Readable<Buffer>;
    static from<T>(
      source: Iterable<T> | AsyncIterable<T>,
      options?: ReadableOptions<Awaited<T>>,
    ): Readable<Awaited<T>>;
    static fromWeb<T = unknown>(
      readableStream: WebReadableStreamLike<T>,
      options?: ReadableOptions<T>,
    ): Readable<T>;
    static toWeb<T = unknown>(
      streamReadable: Readable<T>,
      options?: {
        strategy?: { highWaterMark?: number; size?(chunk: T): number };
      },
    ): WebReadableStreamLike<T>;
    readonly readable: boolean;
    readonly readableAborted: boolean;
    readonly readableDidRead: boolean;
    readonly readableEncoding: string | null;
    readonly readableHighWaterMark: number;
    readonly readableObjectMode: boolean;
    readonly readableLength: number;
    readonly readableEnded: boolean;
    readonly readableFlowing: boolean | null;
    push(chunk: T | null | undefined, encoding?: string): boolean;
    unshift(chunk: T | null | undefined, encoding?: string): void;
    read(size?: number): T | null;
    setEncoding(encoding: string): this;
    pause(): this;
    resume(): this;
    isPaused(): boolean;
    wrap(stream: EventEmitter): this;
    pipe<W extends Writable<T> | Duplex<T, unknown>>(
      destination: W,
      options?: { end?: boolean },
    ): W;
    unpipe(destination?: Writable<T> | Duplex<T, unknown>): this;
    iterator(options?: { destroyOnReturn?: boolean }): AsyncIterableIterator<T>;
    [Symbol.asyncIterator](): AsyncIterableIterator<T>;
    map<U>(
      fn: (data: T, options?: { signal: AbortSignal }) => U | Promise<U>,
      options?: ArrayOptions,
    ): Readable<U>;
    filter(
      fn: (data: T, options?: { signal: AbortSignal }) => unknown,
      options?: ArrayOptions,
    ): Readable<T>;
    flatMap<U>(
      fn: (
        data: T,
        options?: { signal: AbortSignal },
      ) =>
        | Iterable<U>
        | AsyncIterable<U>
        | Promise<Iterable<U> | AsyncIterable<U>>,
      options?: ArrayOptions,
    ): Readable<U>;
    drop(limit: number, options?: ArrayOptions): Readable<T>;
    take(limit: number, options?: ArrayOptions): Readable<T>;
    toArray(options?: ArrayOptions): Promise<T[]>;
    forEach(
      fn: (data: T, options?: { signal: AbortSignal }) => unknown,
      options?: ArrayOptions,
    ): Promise<void>;
    some(
      fn: (data: T, options?: { signal: AbortSignal }) => unknown,
      options?: ArrayOptions,
    ): Promise<boolean>;
    every(
      fn: (data: T, options?: { signal: AbortSignal }) => unknown,
      options?: ArrayOptions,
    ): Promise<boolean>;
    find(
      fn: (data: T, options?: { signal: AbortSignal }) => unknown,
      options?: ArrayOptions,
    ): Promise<T | undefined>;
    reduce<U = T>(
      fn: (
        previous: U,
        data: T,
        options?: { signal: AbortSignal },
      ) => U | Promise<U>,
      initial?: U,
      options?: ArrayOptions,
    ): Promise<U>;
    compose(stream: unknown, options?: { signal?: AbortSignal }): Duplex;
  }
  export interface WritevChunk<T = unknown> {
    chunk: T;
    encoding: string;
  }
  export interface WritableOptions<T = unknown> extends StreamOptions {
    defaultEncoding?: string;
    decodeStrings?: boolean;
    write?(
      this: Writable<T>,
      chunk: T,
      encoding: string,
      done: Completion,
    ): void;
    writev?(
      this: Writable<T>,
      chunks: WritevChunk<T>[],
      done: Completion,
    ): void;
    final?(this: Writable<T>, done: Completion): void;
  }
  export class Writable<
    T = unknown,
    Events extends Record<keyof Events, unknown[]> = {},
  > extends Stream<WritableEvents & Events> {
    constructor(options?: WritableOptions<T>);
    static fromWeb<T = unknown>(
      writableStream: WebWritableStreamLike<T>,
      options?: WritableOptions<T>,
    ): Writable<T>;
    static toWeb<T = unknown>(
      streamWritable: Writable<T> | Duplex<T, unknown>,
    ): WebWritableStreamLike<T>;
    readonly writable: boolean;
    readonly writableAborted: boolean;
    readonly writableHighWaterMark: number;
    readonly writableObjectMode: boolean;
    readonly writableLength: number;
    readonly writableNeedDrain: boolean;
    readonly writableCorked: number;
    readonly writableEnded: boolean;
    readonly writableFinished: boolean;
    setDefaultEncoding(encoding: string): this;
    cork(): void;
    uncork(): void;
    write(
      chunk: T,
      encoding?: string | Completion,
      callback?: Completion,
    ): boolean;
    end(
      chunk?: T | Completion,
      encoding?: string | Completion,
      callback?: Completion,
    ): this;
  }
  export type TransformCallback<T = unknown> = (
    error?: Error | null,
    chunk?: T,
  ) => void;
  export interface DuplexOptions<
    I = unknown,
    O = unknown,
  > extends StreamOptions {
    encoding?: string | null;
    readableHighWaterMark?: number;
    writableHighWaterMark?: number;
    readableObjectMode?: boolean;
    writableObjectMode?: boolean;
    defaultEncoding?: string;
    decodeStrings?: boolean;
    allowHalfOpen?: boolean;
    read?(this: Duplex<I, O>, size: number): void;
    write?(
      this: Duplex<I, O>,
      chunk: I,
      encoding: string,
      done: Completion,
    ): void;
    writev?(
      this: Duplex<I, O>,
      chunks: WritevChunk<I>[],
      done: Completion,
    ): void;
    final?(this: Duplex<I, O>, done: Completion): void;
  }
  export interface TransformOptions<
    I = unknown,
    O = unknown,
  > extends DuplexOptions<I, O> {
    transform?(
      this: Transform<I, O>,
      chunk: I,
      encoding: string,
      callback: TransformCallback<O>,
    ): void;
    flush?(this: Transform<I, O>, callback: TransformCallback<O>): void;
  }
  export interface Duplex<
    I = unknown,
    O = unknown,
    Events extends Record<keyof Events, unknown[]> = {},
  > extends Readable<O, Events> {
    allowHalfOpen: boolean;
    readonly writable: boolean;
    readonly writableAborted: boolean;
    readonly writableHighWaterMark: number;
    readonly writableObjectMode: boolean;
    readonly writableLength: number;
    readonly writableNeedDrain: boolean;
    readonly writableCorked: number;
    readonly writableEnded: boolean;
    readonly writableFinished: boolean;
    cork(): void;
    uncork(): void;
    write(
      chunk: I,
      encoding?: string | Completion,
      callback?: Completion,
    ): boolean;
    end(
      chunk?: I | Completion,
      encoding?: string | Completion,
      callback?: Completion,
    ): this;
    setDefaultEncoding(encoding: string): this;
  }
  export interface DuplexConstructor {
    new <
      I = unknown,
      O = unknown,
      Events extends Record<keyof Events, unknown[]> = {},
    >(
      options?: DuplexOptions<I, O>,
    ): Duplex<I, O, Events>;
    prototype: Duplex<any, any, any>;
    from(source: unknown): Duplex;
    fromWeb<I = unknown, O = unknown>(
      pair: WebTransformStreamLike<I, O>,
      options?: DuplexOptions<I, O>,
    ): Duplex<I, O>;
    toWeb<I = unknown, O = unknown>(
      streamDuplex: Duplex<I, O>,
      options?: {
        strategy?: { highWaterMark?: number; size?(chunk: O): number };
      },
    ): WebTransformStreamLike<I, O>;
  }
  export const Duplex: DuplexConstructor;
  export class Transform<I = unknown, O = unknown> extends Duplex<I, O> {
    constructor(options?: TransformOptions<I, O>);
  }
  export class PassThrough<T = unknown> extends Transform<T, T> {
    constructor(options?: TransformOptions<T, T>);
  }
  export interface FinishedOptions {
    readable?: boolean;
    writable?: boolean;
    error?: boolean;
    signal?: AbortSignal;
    cleanup?: boolean;
  }
  export interface PipelineOptions {
    signal?: AbortSignal;
    end?: boolean;
  }
  export type PipelineFunctionStage = (...args: any[]) => unknown;
  export type PipelineStage =
    | Readable
    | Writable
    | Duplex
    | WebReadableStreamLike
    | WebWritableStreamLike
    | WebTransformStreamLike
    | Iterable<unknown>
    | AsyncIterable<unknown>
    | PipelineFunctionStage;
  export function addAbortSignal<S>(signal: AbortSignal, stream: S): S;
  export function getDefaultHighWaterMark(objectMode: boolean): number;
  export function setDefaultHighWaterMark(
    objectMode: boolean,
    value: number,
  ): void;
  export function isReadable(stream: unknown): boolean | null;
  export function isWritable(stream: unknown): boolean | null;
  export function isErrored(stream: unknown): boolean;
  export function isDisturbed(stream: unknown): boolean;
  export function isDestroyed(stream: unknown): boolean | null;
  export function destroy(stream: unknown, error?: Error | null): void;
  export function duplexPair<T = unknown>(
    options?: DuplexOptions<T, T>,
  ): [Duplex<T, T>, Duplex<T, T>];
  export function compose(...streams: PipelineStage[]): Duplex;
  export function finished<T>(
    stream: Readable<T> | Writable<T>,
    callback: Completion,
  ): () => void;
  export function finished<T>(
    stream: Readable<T> | Writable<T>,
    options: FinishedOptions,
    callback: Completion,
  ): () => void;
  export function pipeline<T, W extends Writable<NoInfer<T>>>(
    source: Readable<T> | Iterable<T> | AsyncIterable<T>,
    destination: W,
    callback: Completion,
  ): W;
  export function pipeline<T, W extends Duplex<NoInfer<T>, unknown>>(
    source: Readable<T> | Iterable<T> | AsyncIterable<T>,
    destination: W,
    callback: Completion,
  ): W;
  export function pipeline<T, W extends Writable | Duplex>(
    source: Readable<T> | Iterable<T> | AsyncIterable<T>,
    transform: Duplex<NoInfer<T>, unknown>,
    ...stages: [...Duplex[], W, Completion]
  ): W;
  export function pipeline(
    streams: readonly PipelineStage[],
    callback: (error?: Error | null, value?: unknown) => void,
  ): Writable | Duplex | undefined;
  export function pipeline(
    source: PipelineStage,
    ...stages: [
      ...PipelineStage[],
      (error?: Error | null, value?: unknown) => void,
    ]
  ): Writable | Duplex | undefined;
  export const promises: {
    finished<T>(
      stream: Readable<T> | Writable<T>,
      options?: FinishedOptions,
    ): Promise<void>;
    pipeline<T>(
      source: Readable<T> | Iterable<T> | AsyncIterable<T>,
      destination: Writable<NoInfer<T>>,
      options?: PipelineOptions,
    ): Promise<void>;
    pipeline<T>(
      source: Readable<T> | Iterable<T> | AsyncIterable<T>,
      destination: Duplex<NoInfer<T>, unknown>,
      options?: PipelineOptions,
    ): Promise<void>;
    pipeline<T>(
      source: Readable<T> | Iterable<T> | AsyncIterable<T>,
      transform: Duplex<NoInfer<T>, unknown>,
      ...stages:
        | [...Duplex[], Writable | Duplex]
        | [...Duplex[], Writable | Duplex, PipelineOptions]
    ): Promise<void>;
    pipeline(
      streams: readonly PipelineStage[],
      options?: PipelineOptions,
    ): Promise<unknown>;
    pipeline(
      source: PipelineStage,
      destination: PipelineFunctionStage | WebWritableStreamLike,
      options?: PipelineOptions,
    ): Promise<unknown>;
    pipeline(
      source: PipelineFunctionStage | WebReadableStreamLike,
      destination: PipelineStage,
      options?: PipelineOptions,
    ): Promise<unknown>;
    pipeline(
      source: PipelineStage,
      stage1: PipelineStage,
      ...stages:
        | [PipelineStage, ...PipelineStage[]]
        | [PipelineStage, ...PipelineStage[], PipelineOptions]
    ): Promise<unknown>;
  };
  const stream: typeof Stream & {
    Stream: typeof Stream;
    Readable: typeof Readable;
    Writable: typeof Writable;
    Duplex: typeof Duplex;
    Transform: typeof Transform;
    PassThrough: typeof PassThrough;
    addAbortSignal: typeof addAbortSignal;
    compose: typeof compose;
    destroy: typeof destroy;
    duplexPair: typeof duplexPair;
    finished: typeof finished;
    getDefaultHighWaterMark: typeof getDefaultHighWaterMark;
    isDestroyed: typeof isDestroyed;
    isDisturbed: typeof isDisturbed;
    isErrored: typeof isErrored;
    isReadable: typeof isReadable;
    isWritable: typeof isWritable;
    pipeline: typeof pipeline;
    promises: typeof promises;
    setDefaultHighWaterMark: typeof setDefaultHighWaterMark;
  };
  export default stream;
}

declare module "node:stream/promises" {
  import type {
    FinishedOptions,
    PipelineFunctionStage,
    PipelineOptions,
    PipelineStage,
    Readable,
    Duplex,
    Writable,
  } from "node:stream";
  export function finished<T>(
    stream: Readable<T> | Writable<T>,
    options?: FinishedOptions,
  ): Promise<void>;
  export function pipeline<T>(
    source: Readable<T> | Iterable<T> | AsyncIterable<T>,
    destination: Writable<NoInfer<T>>,
    options?: PipelineOptions,
  ): Promise<void>;
  export function pipeline<T>(
    source: Readable<T> | Iterable<T> | AsyncIterable<T>,
    destination: Duplex<NoInfer<T>, unknown>,
    options?: PipelineOptions,
  ): Promise<void>;
  export function pipeline<T>(
    source: Readable<T> | Iterable<T> | AsyncIterable<T>,
    transform: Duplex<NoInfer<T>, unknown>,
    ...stages:
      | [...Duplex[], Writable | Duplex]
      | [...Duplex[], Writable | Duplex, PipelineOptions]
  ): Promise<void>;
  export function pipeline(
    streams: readonly PipelineStage[],
    options?: PipelineOptions,
  ): Promise<unknown>;
  export function pipeline(
    source: PipelineStage,
    destination:
      | PipelineFunctionStage
      | { readonly locked: boolean; getWriter(): unknown },
    options?: PipelineOptions,
  ): Promise<unknown>;
  export function pipeline(
    source:
      | PipelineFunctionStage
      | { readonly locked: boolean; getReader(): unknown },
    destination: PipelineStage,
    options?: PipelineOptions,
  ): Promise<unknown>;
  export function pipeline(
    source: PipelineStage,
    stage1: PipelineStage,
    ...stages:
      | [PipelineStage, ...PipelineStage[]]
      | [PipelineStage, ...PipelineStage[], PipelineOptions]
  ): Promise<unknown>;
  const streamPromises: {
    finished: typeof finished;
    pipeline: typeof pipeline;
  };
  export default streamPromises;
}

declare module "node:stream/consumers" {
  import type { Buffer } from "node:buffer";
  export type ConsumerInput =
    AsyncIterable<unknown> | Iterable<unknown> | { getReader(): unknown };
  export interface ConsumerBlobLike {
    readonly size: number;
    readonly type: string;
    text(): Promise<string>;
    bytes(): Promise<Uint8Array>;
    arrayBuffer(): Promise<ArrayBuffer>;
    slice(start?: number, end?: number, type?: string): ConsumerBlobLike;
  }
  export function arrayBuffer(stream: ConsumerInput): Promise<ArrayBuffer>;
  export function blob(stream: ConsumerInput): Promise<ConsumerBlobLike>;
  export function buffer(stream: ConsumerInput): Promise<Buffer>;
  export function bytes(stream: ConsumerInput): Promise<Uint8Array>;
  export function json(stream: ConsumerInput): Promise<unknown>;
  export function text(stream: ConsumerInput): Promise<string>;
  const streamConsumers: {
    arrayBuffer: typeof arrayBuffer;
    blob: typeof blob;
    buffer: typeof buffer;
    bytes: typeof bytes;
    json: typeof json;
    text: typeof text;
  };
  export default streamConsumers;
}
