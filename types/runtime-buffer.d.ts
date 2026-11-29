/** Byte view contracts used by the runtime modules that return Node Buffers. */
declare module "node:buffer" {
  interface Buffer extends Uint8Array {
    toString(encoding?: string, start?: number, end?: number): string;
  }
  const Buffer: {
    alloc(size: number): Buffer;
    from(value: string, encoding?: string): Buffer;
    from(value: Uint8Array | readonly number[]): Buffer;
    from(value: ArrayBufferLike, byteOffset?: number, length?: number): Buffer;
    concat(list: readonly Uint8Array[], totalLength?: number): Buffer;
    isEncoding(encoding: unknown): boolean;
    isBuffer(value: unknown): value is Buffer;
  };
}
