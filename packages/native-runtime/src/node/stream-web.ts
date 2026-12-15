import { codedError } from "./coded-errors.ts";
import {
  closeCodec,
  codecChunks,
  openClassic,
  openCodec,
  setCodecParameter,
} from "./compression-host.ts";
import {
  ByteLengthQueuingStrategy,
  CountQueuingStrategy,
  isDetachedBuffer,
  ReadableByteStreamController,
  ReadableStream,
  ReadableStreamBYOBReader,
  ReadableStreamBYOBRequest,
  ReadableStreamDefaultController,
  ReadableStreamDefaultReader,
  TextDecoderStream,
  TextEncoderStream,
  TransformStream,
  TransformStreamDefaultController,
  WritableStream,
  WritableStreamDefaultController,
  WritableStreamDefaultWriter,
  type StreamBufferSource,
} from "./stream-web-core.ts";

export {
  ByteLengthQueuingStrategy,
  CountQueuingStrategy,
  ReadableByteStreamController,
  ReadableStream,
  ReadableStreamBYOBReader,
  ReadableStreamBYOBRequest,
  ReadableStreamDefaultController,
  ReadableStreamDefaultReader,
  TextDecoderStream,
  TextEncoderStream,
  TransformStream,
  TransformStreamDefaultController,
  WritableStream,
  WritableStreamDefaultController,
  WritableStreamDefaultWriter,
  type BYOBStreamRead,
  type StreamBufferSource,
  type StreamRead,
  type TextDecoderStreamOptions,
  type Transformer,
  type UnderlyingByteSource,
  type UnderlyingSink,
  type UnderlyingSource,
} from "./stream-web-core.ts";

export type CompressionFormat = "gzip" | "deflate" | "deflate-raw" | "brotli";

interface CompressionSpec {
  readonly mode: number;
  readonly window: number;
  readonly processOp: number;
  readonly finishOp: number;
}

const compressionChunkSize = 16384;
const compressionMaxOutput = 9007199254740991;
const compressionEmptyInput = new Uint8Array(0);
const compressionTextEncoder = new TextEncoder();

function resolveCompressionFormat(
  ctorName: "CompressionStream" | "DecompressionStream",
  format: unknown,
  decompress: boolean,
): CompressionSpec {
  if (typeof format === "symbol")
    throw new TypeError("Cannot convert a Symbol value to a string");
  if (format === "gzip") {
    return {
      mode: decompress ? 4 : 3,
      window: 31,
      processOp: 0,
      finishOp: 4,
    };
  }
  if (format === "deflate") {
    return {
      mode: decompress ? 2 : 1,
      window: 15,
      processOp: 0,
      finishOp: 4,
    };
  }
  if (format === "deflate-raw") {
    return {
      mode: decompress ? 6 : 5,
      window: -15,
      processOp: 0,
      finishOp: 4,
    };
  }
  if (format === "brotli") {
    return {
      mode: decompress ? 9 : 8,
      window: 0,
      processOp: 0,
      finishOp: 2,
    };
  }
  throw codedError(
    new TypeError(
      "Failed to construct '" +
        ctorName +
        "': 1st argument '" +
        String(format) +
        "' is not a valid enum value of type CompressionFormat.",
    ),
    "ERR_INVALID_ARG_VALUE",
  );
}

function toCompressionInput(chunk: unknown): Uint8Array {
  if (chunk === null) {
    throw codedError(
      new TypeError("May not write null values to stream"),
      "ERR_STREAM_NULL_VALUES",
    );
  }
  if (typeof chunk === "string") return compressionTextEncoder.encode(chunk);
  if (ArrayBuffer.isView(chunk)) {
    if (isDetachedBuffer(chunk.buffer)) {
      throw codedError(
        new TypeError("Cannot process a detached ArrayBuffer"),
        "ERR_INVALID_STATE",
      );
    }
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  if (chunk instanceof ArrayBuffer) {
    if (isDetachedBuffer(chunk)) {
      throw codedError(
        new TypeError("Cannot process a detached ArrayBuffer"),
        "ERR_INVALID_STATE",
      );
    }
    return new Uint8Array(chunk);
  }
  if (
    typeof SharedArrayBuffer !== "undefined" &&
    chunk instanceof SharedArrayBuffer
  ) {
    return new Uint8Array(chunk);
  }
  throw codedError(
    new TypeError(
      'The "chunk" argument must be of type string or an instance of Buffer, TypedArray, or DataView.',
    ),
    "ERR_INVALID_ARG_TYPE",
  );
}

function toPlainUint8Array(value: unknown): Uint8Array {
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return compressionEmptyInput;
}

function toDecompressionError(error: unknown): TypeError {
  if (error instanceof TypeError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const code =
    error !== null && typeof error === "object"
      ? Reflect.get(error, "code")
      : undefined;
  const wrapped = new TypeError(message);
  if (typeof code === "string" && code.length > 0)
    return Object.assign(wrapped, { code });
  return wrapped;
}

function createCompressionTransform(
  spec: CompressionSpec,
  decompress: boolean,
): TransformStream<StreamBufferSource, Uint8Array> {
  const mode = spec.mode;
  let storage: unknown = undefined;
  let state = 0;
  let open = false;
  let ended = false;
  const flags = new Uint8Array(8);
  const flagView = new DataView(flags.buffer);

  if (mode <= 7) {
    storage = openClassic(mode, spec.window, -1, 8, 0, undefined);
  } else {
    state = openCodec(mode);
    // Enable RFC 7932 / WHATWG Compression Streams large-window Brotli decoding.
    if (mode === 9) setCodecParameter(mode, state, 1, 1);
  }
  open = true;

  function dispose(): void {
    if (!open) return;
    open = false;
    closeCodec(mode, state, storage);
    storage = undefined;
    state = 0;
  }

  function step(
    input: Uint8Array,
    operation: number,
  ): {
    readonly output: Uint8Array;
    readonly consumed: number;
    readonly finished: boolean;
  } {
    const raw = codecChunks(
      mode,
      state,
      storage,
      input,
      operation,
      compressionChunkSize,
      compressionMaxOutput,
      flags,
      undefined,
      -1,
      0,
      false,
    );
    const consumed = flagView.getUint32(0, true);
    const finished = flagView.getUint32(4, true) !== 0;
    return { output: toPlainUint8Array(raw), consumed, finished };
  }

  return new TransformStream<StreamBufferSource, Uint8Array>({
    transform(
      chunk: StreamBufferSource,
      controller: TransformStreamDefaultController<Uint8Array>,
    ): void {
      const input = toCompressionInput(chunk);
      if (input.byteLength === 0) return;
      if (decompress && ended) {
        dispose();
        throw codedError(
          new TypeError(
            "Trailing junk found after the end of the compressed stream",
          ),
          "ERR_TRAILING_JUNK_AFTER_STREAM_END",
        );
      }
      if (!open) {
        throw codedError(
          new TypeError("Compression stream is closed"),
          "ERR_STREAM_DESTROYED",
        );
      }
      try {
        const result = step(input, spec.processOp);
        if (result.finished) ended = true;
        if (result.output.byteLength > 0) controller.enqueue(result.output);
        if (decompress && ended && result.consumed < input.byteLength) {
          dispose();
          throw codedError(
            new TypeError(
              "Trailing junk found after the end of the compressed stream",
            ),
            "ERR_TRAILING_JUNK_AFTER_STREAM_END",
          );
        }
      } catch (error) {
        dispose();
        throw decompress ? toDecompressionError(error) : error;
      }
    },
    flush(controller: TransformStreamDefaultController<Uint8Array>): void {
      if (!open) return;
      try {
        if (!ended) {
          const result = step(compressionEmptyInput, spec.finishOp);
          if (result.finished) ended = true;
          if (result.output.byteLength > 0) controller.enqueue(result.output);
          if (decompress && !ended) {
            throw Object.assign(new TypeError("unexpected end of file"), {
              code: "Z_BUF_ERROR",
            });
          }
        }
      } catch (error) {
        throw decompress ? toDecompressionError(error) : error;
      } finally {
        dispose();
      }
    },
    cancel(): void {
      dispose();
    },
  });
}

export class CompressionStream {
  readonly #transform: TransformStream<StreamBufferSource, Uint8Array>;

  constructor(format: CompressionFormat) {
    const spec = resolveCompressionFormat("CompressionStream", format, false);
    this.#transform = createCompressionTransform(spec, false);
  }

  get readable(): ReadableStream<Uint8Array> {
    return this.#transform.readable;
  }

  get writable(): WritableStream<StreamBufferSource> {
    return this.#transform.writable;
  }

  get [Symbol.toStringTag](): string {
    return "CompressionStream";
  }
}

export class DecompressionStream {
  readonly #transform: TransformStream<StreamBufferSource, Uint8Array>;

  constructor(format: CompressionFormat) {
    const spec = resolveCompressionFormat("DecompressionStream", format, true);
    this.#transform = createCompressionTransform(spec, true);
  }

  get readable(): ReadableStream<Uint8Array> {
    return this.#transform.readable;
  }

  get writable(): WritableStream<StreamBufferSource> {
    return this.#transform.writable;
  }

  get [Symbol.toStringTag](): string {
    return "DecompressionStream";
  }
}

const web = {
  ReadableStream,
  ReadableStreamDefaultReader,
  ReadableStreamDefaultController,
  ReadableByteStreamController,
  ReadableStreamBYOBReader,
  ReadableStreamBYOBRequest,
  WritableStream,
  WritableStreamDefaultWriter,
  WritableStreamDefaultController,
  CountQueuingStrategy,
  ByteLengthQueuingStrategy,
  TransformStream,
  TransformStreamDefaultController,
  TextEncoderStream,
  TextDecoderStream,
  CompressionStream,
  DecompressionStream,
};
export default web;
