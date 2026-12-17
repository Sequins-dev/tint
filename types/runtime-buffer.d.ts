/** Public ESM and byte-view contracts for Tint's installed `node:buffer` API. */
declare module "node:buffer" {
  export type BufferEncoding =
    | "ascii"
    | "utf8"
    | "utf-8"
    | "utf16le"
    | "utf-16le"
    | "ucs2"
    | "ucs-2"
    | "base64"
    | "base64url"
    | "latin1"
    | "binary"
    | "hex";

  export type TranscodeEncoding =
    | "ascii"
    | "utf8"
    | "utf-8"
    | "utf16le"
    | "utf-16le"
    | "ucs2"
    | "ucs-2"
    | "latin1"
    | "binary";

  export type BufferEncodingInput =
    BufferEncoding | Uppercase<BufferEncoding> | (string & {});

  export type BufferTypedArray =
    | Int8Array
    | Uint8Array
    | Uint8ClampedArray
    | Int16Array
    | Uint16Array
    | Int32Array
    | Uint32Array
    | Float32Array
    | Float64Array;

  export interface Buffer<
    TArrayBuffer extends ArrayBufferLike = ArrayBufferLike,
  > extends Uint8Array<TArrayBuffer> {
    subarray(start?: number, end?: number): Buffer<TArrayBuffer>;
    slice(start?: number, end?: number): Buffer<ArrayBuffer>;
    toString(
      encoding?: BufferEncodingInput,
      start?: number,
      end?: number,
    ): string;
    compare(
      target: Uint8Array,
      targetStart?: number,
      targetEnd?: number,
      sourceStart?: number,
      sourceEnd?: number,
    ): -1 | 0 | 1;
    equals(otherBuffer: Uint8Array): boolean;
    copy(
      target: Uint8Array,
      targetStart?: number,
      sourceStart?: number,
      sourceEnd?: number,
    ): number;
    fill(
      value: string | Uint8Array | number,
      offset?: number,
      end?: number,
      encoding?: BufferEncodingInput,
    ): this;
    fill(value: string, encoding?: BufferEncodingInput): this;
    fill(value: string, offset: number, encoding?: BufferEncodingInput): this;
    write(string: string, encoding?: BufferEncodingInput): number;
    write(
      string: string,
      offset: number,
      encoding?: BufferEncodingInput,
    ): number;
    write(
      string: string,
      offset: number,
      length: number,
      encoding?: BufferEncodingInput,
    ): number;
    indexOf(
      value: string | number | Uint8Array,
      byteOffset?: number,
      encoding?: BufferEncodingInput,
    ): number;
    indexOf(value: string, encoding: BufferEncodingInput): number;
    lastIndexOf(
      value: string | number | Uint8Array,
      byteOffset?: number,
      encoding?: BufferEncodingInput,
    ): number;
    lastIndexOf(value: string, encoding: BufferEncodingInput): number;
    includes(
      value: string | number | Uint8Array,
      byteOffset?: number,
      encoding?: BufferEncodingInput,
    ): boolean;
    includes(value: string, encoding: BufferEncodingInput): boolean;
    swap16(): this;
    swap32(): this;
    swap64(): this;
    toJSON(): { type: "Buffer"; data: number[] };

    readInt8(offset?: number): number;
    writeInt8(value: number, offset?: number): number;
    readUInt8(offset?: number): number;
    readUint8(offset?: number): number;
    writeUInt8(value: number, offset?: number): number;
    writeUint8(value: number, offset?: number): number;

    readIntLE(offset: number, byteLength: number): number;
    readIntBE(offset: number, byteLength: number): number;
    writeIntLE(value: number, offset: number, byteLength: number): number;
    writeIntBE(value: number, offset: number, byteLength: number): number;
    readUIntLE(offset: number, byteLength: number): number;
    readUintLE(offset: number, byteLength: number): number;
    readUIntBE(offset: number, byteLength: number): number;
    readUintBE(offset: number, byteLength: number): number;
    writeUIntLE(value: number, offset: number, byteLength: number): number;
    writeUintLE(value: number, offset: number, byteLength: number): number;
    writeUIntBE(value: number, offset: number, byteLength: number): number;
    writeUintBE(value: number, offset: number, byteLength: number): number;

    readInt16LE(offset?: number): number;
    readInt16BE(offset?: number): number;
    writeInt16LE(value: number, offset?: number): number;
    writeInt16BE(value: number, offset?: number): number;
    readUInt16LE(offset?: number): number;
    readUint16LE(offset?: number): number;
    readUInt16BE(offset?: number): number;
    readUint16BE(offset?: number): number;
    writeUInt16LE(value: number, offset?: number): number;
    writeUint16LE(value: number, offset?: number): number;
    writeUInt16BE(value: number, offset?: number): number;
    writeUint16BE(value: number, offset?: number): number;

    readInt32LE(offset?: number): number;
    readInt32BE(offset?: number): number;
    writeInt32LE(value: number, offset?: number): number;
    writeInt32BE(value: number, offset?: number): number;
    readUInt32LE(offset?: number): number;
    readUint32LE(offset?: number): number;
    readUInt32BE(offset?: number): number;
    readUint32BE(offset?: number): number;
    writeUInt32LE(value: number, offset?: number): number;
    writeUint32LE(value: number, offset?: number): number;
    writeUInt32BE(value: number, offset?: number): number;
    writeUint32BE(value: number, offset?: number): number;

    readFloatLE(offset?: number): number;
    readFloatBE(offset?: number): number;
    writeFloatLE(value: number, offset?: number): number;
    writeFloatBE(value: number, offset?: number): number;
    readDoubleLE(offset?: number): number;
    readDoubleBE(offset?: number): number;
    writeDoubleLE(value: number, offset?: number): number;
    writeDoubleBE(value: number, offset?: number): number;

    readBigInt64LE(offset?: number): bigint;
    readBigInt64BE(offset?: number): bigint;
    writeBigInt64LE(value: bigint, offset?: number): number;
    writeBigInt64BE(value: bigint, offset?: number): number;
    readBigUInt64LE(offset?: number): bigint;
    readBigUint64LE(offset?: number): bigint;
    readBigUInt64BE(offset?: number): bigint;
    readBigUint64BE(offset?: number): bigint;
    writeBigUInt64LE(value: bigint, offset?: number): number;
    writeBigUint64LE(value: bigint, offset?: number): number;
    writeBigUInt64BE(value: bigint, offset?: number): number;
    writeBigUint64BE(value: bigint, offset?: number): number;
  }
  export interface BufferConstructor {
    readonly prototype: Buffer;
    poolSize: number;
    alloc(
      size: number,
      fill?: string | Uint8Array | number,
      encoding?: BufferEncodingInput,
    ): Buffer<ArrayBuffer>;
    allocUnsafe(size: number, alignment?: number): Buffer<ArrayBuffer>;
    allocUnsafeSlow(size: number, alignment?: number): Buffer<ArrayBuffer>;
    from(value: string, encoding?: BufferEncodingInput): Buffer<ArrayBuffer>;
    from<TArrayBuffer extends ArrayBufferLike>(
      value: TArrayBuffer,
      byteOffset?: number,
      length?: number,
    ): Buffer<TArrayBuffer>;
    from(
      value:
        | Uint8Array
        | ArrayLike<number>
        | { readonly type: "Buffer"; readonly data: readonly number[] },
    ): Buffer<ArrayBuffer>;
    from(
      value:
        | { valueOf(): string | object }
        | { [Symbol.toPrimitive](hint: "string"): string },
      encoding?: BufferEncodingInput,
    ): Buffer<ArrayBuffer>;
    copyBytesFrom(
      view: BufferTypedArray | ArrayBufferView,
      offset?: number,
      length?: number,
    ): Buffer<ArrayBuffer>;
    concat(
      list: readonly Uint8Array[],
      totalLength?: number,
    ): Buffer<ArrayBuffer>;
    compare(buf1: Uint8Array, buf2: Uint8Array): -1 | 0 | 1;
    byteLength(
      string: string | ArrayBufferView | ArrayBufferLike,
      encoding?: BufferEncodingInput,
    ): number;
    isEncoding(encoding: unknown): encoding is BufferEncoding;
    isBuffer(value: unknown): value is Buffer;
  }

  export const Buffer: BufferConstructor;
  export function SlowBuffer(size: number): Buffer<ArrayBuffer>;
  export function atob(data: string): string;
  export function btoa(data: string): string;
  export interface BufferBlobLike {
    readonly size: number;
    readonly type: string;
    text(): Promise<string>;
    bytes(): Promise<Uint8Array>;
    arrayBuffer(): Promise<ArrayBuffer>;
  }
  export const Blob: {
    new (
      parts?: Iterable<unknown>,
      options?: { type?: string; endings?: "transparent" | "native" },
    ): BufferBlobLike;
  };
  export const File: {
    new (
      parts: Iterable<unknown>,
      name: string,
      options?: {
        type?: string;
        endings?: "transparent" | "native";
        lastModified?: number;
      },
    ): BufferBlobLike & {
      readonly name: string;
      readonly lastModified: number;
    };
  };
  export function resolveObjectURL(id: string): BufferBlobLike | undefined;
  export const kMaxLength: number;
  export const kStringMaxLength: number;
  export const INSPECT_MAX_BYTES: number;
  export const constants: {
    readonly MAX_LENGTH: number;
    readonly MAX_STRING_LENGTH: number;
  };
  export function isUtf8(input: ArrayBufferView | ArrayBufferLike): boolean;
  export function isAscii(input: ArrayBufferView | ArrayBufferLike): boolean;
  export function transcode(
    source: Uint8Array,
    fromEnc: TranscodeEncoding | Uppercase<TranscodeEncoding>,
    toEnc: TranscodeEncoding | Uppercase<TranscodeEncoding>,
  ): Buffer<ArrayBuffer>;

  const bufferModule: {
    Buffer: BufferConstructor;
    SlowBuffer: typeof SlowBuffer;
    atob: typeof atob;
    btoa: typeof btoa;
    Blob: typeof Blob;
    File: typeof File;
    resolveObjectURL: typeof resolveObjectURL;
    constants: typeof constants;
    kMaxLength: number;
    kStringMaxLength: number;
    INSPECT_MAX_BYTES: number;
    isUtf8: typeof isUtf8;
    isAscii: typeof isAscii;
    transcode: typeof transcode;
  };
  export default bufferModule;
}
