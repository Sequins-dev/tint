declare module "node:zlib" {
  import type { Buffer } from "node:buffer";
  import type { Completion, StreamOptions, Transform } from "node:stream";
  export type ZlibInput = string | ArrayBuffer | ArrayBufferView;
  export interface ZlibOptions extends StreamOptions {
    readableHighWaterMark?: number;
    writableHighWaterMark?: number;
    flush?: number;
    finishFlush?: number;
    chunkSize?: number;
    maxOutputLength?: number;
    info?: boolean;
    level?: number;
    windowBits?: number;
    memLevel?: number;
    strategy?: number;
    dictionary?: ArrayBuffer | ArrayBufferView;
    params?: Record<number, number | boolean>;
    pledgedSrcSize?: number;
    rejectGarbageAfterEnd?: boolean;
  }
  export class ZlibBase extends Transform<string | Uint8Array, Buffer> {
    readonly bytesWritten: number;
    flush(callback?: Completion): void;
    flush(kind: number, callback?: Completion): void;
    params(level: number, strategy: number, callback?: Completion): void;
    reset(): void;
    close(callback?: Completion): void;
  }
  export interface ZlibResult {
    readonly buffer: Buffer;
    readonly engine: ZlibBase;
  }
  type Callback<T> = (error: Error | null, result: T) => void;
  interface Sync {
    (input: ZlibInput, options?: ZlibOptions & { info?: false }): Buffer;
    (input: ZlibInput, options: ZlibOptions & { info: true }): ZlibResult;
    (input: ZlibInput, options?: ZlibOptions): Buffer | ZlibResult;
  }
  interface Async {
    (input: ZlibInput, callback: Callback<Buffer>): void;
    (
      input: ZlibInput,
      options: ZlibOptions & { info?: false },
      callback: Callback<Buffer>,
    ): void;
    (
      input: ZlibInput,
      options: ZlibOptions & { info: true },
      callback: Callback<ZlibResult>,
    ): void;
    (
      input: ZlibInput,
      options: ZlibOptions,
      callback: Callback<Buffer | ZlibResult>,
    ): void;
  }
  export const constants: Readonly<Record<string, number>>;
  export const codes: Readonly<Record<string, number | string>>;
  export function crc32(
    input: string | ArrayBufferView,
    value?: number,
  ): number;
  export class Deflate extends ZlibBase {
    constructor(options?: ZlibOptions);
  }
  export function createDeflate(options?: ZlibOptions): Deflate;
  export const deflateSync: Sync;
  export const deflate: Async;
  export class Inflate extends ZlibBase {
    constructor(options?: ZlibOptions);
  }
  export function createInflate(options?: ZlibOptions): Inflate;
  export const inflateSync: Sync;
  export const inflate: Async;
  export class Gzip extends ZlibBase {
    constructor(options?: ZlibOptions);
  }
  export function createGzip(options?: ZlibOptions): Gzip;
  export const gzipSync: Sync;
  export const gzip: Async;
  export class Gunzip extends ZlibBase {
    constructor(options?: ZlibOptions);
  }
  export function createGunzip(options?: ZlibOptions): Gunzip;
  export const gunzipSync: Sync;
  export const gunzip: Async;
  export class DeflateRaw extends ZlibBase {
    constructor(options?: ZlibOptions);
  }
  export function createDeflateRaw(options?: ZlibOptions): DeflateRaw;
  export const deflateRawSync: Sync;
  export const deflateRaw: Async;
  export class InflateRaw extends ZlibBase {
    constructor(options?: ZlibOptions);
  }
  export function createInflateRaw(options?: ZlibOptions): InflateRaw;
  export const inflateRawSync: Sync;
  export const inflateRaw: Async;
  export class Unzip extends ZlibBase {
    constructor(options?: ZlibOptions);
  }
  export function createUnzip(options?: ZlibOptions): Unzip;
  export const unzipSync: Sync;
  export const unzip: Async;
  export class BrotliCompress extends ZlibBase {
    constructor(options?: ZlibOptions);
  }
  export function createBrotliCompress(options?: ZlibOptions): BrotliCompress;
  export const brotliCompressSync: Sync;
  export const brotliCompress: Async;
  export class BrotliDecompress extends ZlibBase {
    constructor(options?: ZlibOptions);
  }
  export function createBrotliDecompress(
    options?: ZlibOptions,
  ): BrotliDecompress;
  export const brotliDecompressSync: Sync;
  export const brotliDecompress: Async;
  export class ZstdCompress extends ZlibBase {
    constructor(options?: ZlibOptions);
  }
  export function createZstdCompress(options?: ZlibOptions): ZstdCompress;
  export const zstdCompressSync: Sync;
  export const zstdCompress: Async;
  export class ZstdDecompress extends ZlibBase {
    constructor(options?: ZlibOptions);
  }
  export function createZstdDecompress(options?: ZlibOptions): ZstdDecompress;
  export const zstdDecompressSync: Sync;
  export const zstdDecompress: Async;
  const zlib: Omit<typeof import("node:zlib"), "default">;
  export default zlib;
}
