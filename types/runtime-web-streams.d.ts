declare const TransformStream: typeof import("node:stream/web").TransformStream;
declare const TransformStreamDefaultController: typeof import("node:stream/web").TransformStreamDefaultController;
declare const ReadableStream: typeof import("node:stream/web").ReadableStream;
declare const WritableStream: typeof import("node:stream/web").WritableStream;
declare const ReadableStreamDefaultReader: typeof import("node:stream/web").ReadableStreamDefaultReader;
declare const ReadableStreamBYOBReader: typeof import("node:stream/web").ReadableStreamBYOBReader;
declare const ReadableStreamBYOBRequest: typeof import("node:stream/web").ReadableStreamBYOBRequest;
declare const WritableStreamDefaultWriter: typeof import("node:stream/web").WritableStreamDefaultWriter;
declare const ReadableStreamDefaultController: typeof import("node:stream/web").ReadableStreamDefaultController;
declare const ReadableByteStreamController: typeof import("node:stream/web").ReadableByteStreamController;
declare const WritableStreamDefaultController: typeof import("node:stream/web").WritableStreamDefaultController;
declare const CountQueuingStrategy: typeof import("node:stream/web").CountQueuingStrategy;
declare const ByteLengthQueuingStrategy: typeof import("node:stream/web").ByteLengthQueuingStrategy;
declare const TextEncoderStream: typeof import("node:stream/web").TextEncoderStream;
declare const TextDecoderStream: typeof import("node:stream/web").TextDecoderStream;
declare const CompressionStream: typeof import("node:stream/web").CompressionStream;
declare const DecompressionStream: typeof import("node:stream/web").DecompressionStream;

declare module "node:stream/web" {
  export interface QueuingStrategy<T> {
    highWaterMark?: number;
    size?(chunk: T): number;
  }
  export interface UnderlyingSource<T> {
    type?: undefined;
    start?(controller: ReadableStreamDefaultController<T>): unknown;
    pull?(controller: ReadableStreamDefaultController<T>): unknown;
    cancel?(reason: unknown): unknown;
  }
  export interface UnderlyingByteSource {
    type: "bytes";
    start?(controller: ReadableByteStreamController): unknown;
    pull?(controller: ReadableByteStreamController): unknown;
    cancel?(reason: unknown): unknown;
    autoAllocateChunkSize?: number;
  }
  export interface UnderlyingSink<T> {
    start?(controller: WritableStreamDefaultController<T>): unknown;
    write?(chunk: T, controller: WritableStreamDefaultController<T>): unknown;
    close?(): unknown;
    abort?(reason: unknown): unknown;
  }
  export interface PipeOptions {
    preventAbort?: boolean;
    preventCancel?: boolean;
    preventClose?: boolean;
    signal?: AbortSignal;
  }
  export type ReadableStreamReadResult<T> =
    { done: false; value: T } | { done: true; value: undefined };
  export type ReadableStreamBYOBReadResult<
    T extends ArrayBufferView = ArrayBufferView,
  > = { done: false; value: T } | { done: true; value: T | undefined };
  export class ReadableStream<T = unknown> implements AsyncIterable<T> {
    constructor(
      source: UnderlyingByteSource,
      strategy?: { highWaterMark?: number },
    );
    constructor(source?: UnderlyingSource<T>, strategy?: QueuingStrategy<T>);
    readonly locked: boolean;
    getReader(options: { mode: "byob" }): ReadableStreamBYOBReader;
    getReader(options?: { mode?: undefined }): ReadableStreamDefaultReader<T>;
    cancel(reason?: unknown): Promise<void>;
    pipeTo(
      destination: WritableStream<T>,
      options?: PipeOptions,
    ): Promise<void>;
    pipeThrough<U>(
      transform: { writable: WritableStream<T>; readable: ReadableStream<U> },
      options?: PipeOptions,
    ): ReadableStream<U>;
    tee(): [ReadableStream<T>, ReadableStream<T>];
    values(options?: { preventCancel?: boolean }): AsyncIterableIterator<T>;
    [Symbol.asyncIterator](): AsyncIterableIterator<T>;
  }
  export class ReadableStreamDefaultController<T = unknown> {
    private constructor();
    readonly desiredSize: number | null;
    enqueue(chunk: T): void;
    close(): void;
    error(reason?: unknown): void;
  }
  export class ReadableStreamBYOBRequest {
    private constructor();
    readonly view: Uint8Array | null;
    respond(bytesWritten: number): void;
    respondWithNewView(view: ArrayBufferView): void;
  }
  export class ReadableByteStreamController {
    private constructor();
    readonly byobRequest: ReadableStreamBYOBRequest | null;
    readonly desiredSize: number | null;
    close(): void;
    enqueue(chunk: ArrayBufferView): void;
    error(reason?: unknown): void;
  }
  export class ReadableStreamDefaultReader<T = unknown> {
    constructor(stream: ReadableStream<T>);
    readonly closed: Promise<void>;
    read(): Promise<ReadableStreamReadResult<T>>;
    cancel(reason?: unknown): Promise<void>;
    releaseLock(): void;
  }
  export class ReadableStreamBYOBReader {
    constructor(stream: ReadableStream<Uint8Array>);
    readonly closed: Promise<void>;
    read<T extends ArrayBufferView>(
      view: T,
      options?: { min?: number },
    ): Promise<ReadableStreamBYOBReadResult<T>>;
    cancel(reason?: unknown): Promise<void>;
    releaseLock(): void;
  }
  export class WritableStream<T = unknown> {
    constructor(sink?: UnderlyingSink<T>, strategy?: QueuingStrategy<T>);
    readonly locked: boolean;
    getWriter(): WritableStreamDefaultWriter<T>;
    abort(reason?: unknown): Promise<void>;
    close(): Promise<void>;
  }
  export class WritableStreamDefaultController<T = unknown> {
    private constructor();
    readonly signal: AbortSignal;
    error(reason?: unknown): void;
  }
  export class WritableStreamDefaultWriter<T = unknown> {
    constructor(stream: WritableStream<T>);
    readonly closed: Promise<void>;
    readonly ready: Promise<void>;
    readonly desiredSize: number | null;
    write(chunk?: T): Promise<void>;
    close(): Promise<void>;
    abort(reason?: unknown): Promise<void>;
    releaseLock(): void;
  }
  export class CountQueuingStrategy implements QueuingStrategy<unknown> {
    constructor(options: { highWaterMark: number });
    readonly highWaterMark: number;
    size(): number;
  }
  export class ByteLengthQueuingStrategy implements QueuingStrategy<{
    byteLength: number;
  }> {
    constructor(options: { highWaterMark: number });
    readonly highWaterMark: number;
    size(chunk: { byteLength: number }): number;
  }

  export interface Transformer<I, O> {
    start?(controller: TransformStreamDefaultController<O>): unknown;
    transform?(
      chunk: I,
      controller: TransformStreamDefaultController<O>,
    ): unknown;
    flush?(controller: TransformStreamDefaultController<O>): unknown;
    cancel?(reason: unknown): unknown;
  }
  export class TransformStream<I = unknown, O = I> {
    constructor(
      transformer?: Transformer<I, O>,
      writableStrategy?: QueuingStrategy<I>,
      readableStrategy?: QueuingStrategy<O>,
    );
    readonly readable: ReadableStream<O>;
    readonly writable: WritableStream<I>;
  }
  export class TransformStreamDefaultController<T = unknown> {
    private constructor();
    readonly desiredSize: number | null;
    enqueue(chunk: T): void;
    error(reason?: unknown): void;
    terminate(): void;
  }
  export interface TextDecoderStreamOptions {
    readonly fatal?: boolean;
    readonly ignoreBOM?: boolean;
  }
  export class TextEncoderStream {
    constructor();
    readonly encoding: string;
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<string>;
  }
  export class TextDecoderStream {
    constructor(label?: string, options?: TextDecoderStreamOptions);
    readonly encoding: string;
    readonly fatal: boolean;
    readonly ignoreBOM: boolean;
    readonly readable: ReadableStream<string>;
    readonly writable: WritableStream<ArrayBufferView | ArrayBuffer>;
  }
  export type CompressionFormat = "gzip" | "deflate" | "deflate-raw" | "brotli";
  export class CompressionStream {
    constructor(format: CompressionFormat);
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<ArrayBufferView | ArrayBuffer>;
  }
  export class DecompressionStream {
    constructor(format: CompressionFormat);
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<ArrayBufferView | ArrayBuffer>;
  }
  const web: {
    TransformStream: typeof TransformStream;
    TransformStreamDefaultController: typeof TransformStreamDefaultController;
    ReadableStream: typeof ReadableStream;
    ReadableStreamDefaultController: typeof ReadableStreamDefaultController;
    ReadableByteStreamController: typeof ReadableByteStreamController;
    ReadableStreamDefaultReader: typeof ReadableStreamDefaultReader;
    ReadableStreamBYOBReader: typeof ReadableStreamBYOBReader;
    ReadableStreamBYOBRequest: typeof ReadableStreamBYOBRequest;
    WritableStream: typeof WritableStream;
    WritableStreamDefaultController: typeof WritableStreamDefaultController;
    WritableStreamDefaultWriter: typeof WritableStreamDefaultWriter;
    CountQueuingStrategy: typeof CountQueuingStrategy;
    ByteLengthQueuingStrategy: typeof ByteLengthQueuingStrategy;
    TextEncoderStream: typeof TextEncoderStream;
    TextDecoderStream: typeof TextDecoderStream;
    CompressionStream: typeof CompressionStream;
    DecompressionStream: typeof DecompressionStream;
  };
  export default web;
}
