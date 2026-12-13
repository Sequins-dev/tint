import {
  Transform,
  type Completion,
  type TransformCallback,
} from "./stream.ts";
import {
  constants as zlibConstants,
  createBrotliDecompress,
  createGunzip,
  createInflate,
  createInflateRaw,
  type ZlibBase,
} from "./zlib-public.ts";

export type SupportedContentCoding = "gzip" | "deflate" | "br";

// Streaming deflate decoder matching Node/undici: inspects the first wire byte
// lazily to pick zlib-wrapped inflate ((b0 & 0x0f) === 0x08) vs raw deflate
// without buffering the full response body, handling headers split across chunks.
class DeflateDecoder extends Transform {
  #inner: ZlibBase | null = null;
  #pending: TransformCallback | null = null;
  #flushCallback: TransformCallback | null = null;
  #failed: Error | null = null;

  #finishPending(error?: Error | null): void {
    const pending = this.#pending;
    const flush = this.#flushCallback;
    this.#pending = null;
    this.#flushCallback = null;
    if (pending !== null) pending(error ?? null);
    else if (flush !== null) flush(error ?? null);
  }

  #ensureInner(firstByte: number): ZlibBase {
    if (this.#inner !== null) return this.#inner;
    const options = {
      flush: zlibConstants.Z_SYNC_FLUSH,
      finishFlush: zlibConstants.Z_SYNC_FLUSH,
    };
    const inner: ZlibBase =
      (firstByte & 0x0f) === 0x08
        ? createInflate(options)
        : createInflateRaw(options);
    this.#inner = inner;
    inner.on("data", (piece: unknown) => {
      if (
        !this.destroyed &&
        piece instanceof Uint8Array &&
        piece.byteLength > 0
      )
        this.push(piece);
    });
    inner.once("error", (error: unknown) => {
      const normalized =
        error instanceof Error ? error : new Error(String(error));
      this.#failed = normalized;
      if (this.#pending !== null || this.#flushCallback !== null) {
        this.#finishPending(normalized);
      } else if (!this.destroyed) {
        this.destroy(normalized);
      }
    });
    inner.once("end", () => {
      const flush = this.#flushCallback;
      if (flush !== null) {
        this.#flushCallback = null;
        flush(this.#failed);
      }
    });
    return inner;
  }

  override _transform(
    chunk: unknown,
    _encoding: string | undefined,
    callback: TransformCallback,
  ): void {
    if (this.#failed !== null) {
      callback(this.#failed);
      return;
    }
    const bytes =
      chunk instanceof Uint8Array
        ? chunk
        : typeof chunk === "string"
          ? new TextEncoder().encode(chunk)
          : null;
    if (bytes === null) {
      callback(new TypeError("Expected HTTP response bytes"));
      return;
    }
    if (bytes.byteLength === 0) {
      callback();
      return;
    }
    const inner = this.#ensureInner(bytes[0] ?? 0);
    this.#pending = callback;
    inner.write(bytes, (error?: Error | null) => {
      const done = this.#pending;
      if (done === null) return;
      this.#pending = null;
      done(error ?? this.#failed);
    });
  }

  override _flush(callback: TransformCallback): void {
    if (this.#failed !== null) {
      callback(this.#failed);
      return;
    }
    const inner = this.#inner;
    if (inner === null || inner.readableEnded) {
      callback();
      return;
    }
    this.#flushCallback = callback;
    inner.end();
  }

  override _destroy(error: Error | null, callback: Completion): void {
    this.#pending = null;
    this.#flushCallback = null;
    const inner = this.#inner;
    this.#inner = null;
    if (inner !== null && !inner.destroyed) inner.destroy();
    callback(error);
  }
}

export function createContentDecoder(
  coding: SupportedContentCoding,
): Transform {
  if (coding === "gzip")
    return createGunzip({
      flush: zlibConstants.Z_SYNC_FLUSH,
      finishFlush: zlibConstants.Z_SYNC_FLUSH,
    });
  if (coding === "deflate") return new DeflateDecoder();
  if (coding === "br")
    return createBrotliDecompress({
      flush: zlibConstants.BROTLI_OPERATION_FLUSH,
      finishFlush: zlibConstants.BROTLI_OPERATION_FLUSH,
    });
  throw new TypeError("Unsupported content coding");
}
