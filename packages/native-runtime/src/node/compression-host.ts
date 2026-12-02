import { TARGET_AAPCS64 } from "tint:c/dl";
import {
  z_stream,
  zlibVersion,
  deflateInit2_,
  deflate,
  deflateEnd,
  deflateReset,
  deflateParams,
  deflateSetDictionary,
  inflateInit2_,
  inflate,
  inflateEnd,
  inflateReset,
  inflateSetDictionary,
  crc32 as checksum,
} from "tint:c/compression-zlib";
import {
  BrotliEncoderCreateInstance,
  BrotliEncoderDestroyInstance,
  BrotliEncoderSetParameter,
  BrotliEncoderCompressStream,
  BrotliEncoderIsFinished,
  TintBrotliWindow,
} from "tint:c/brotlienc";
import {
  BrotliDecoderCreateInstance,
  BrotliDecoderDestroyInstance,
  BrotliDecoderSetParameter,
  BrotliDecoderDecompressStream,
  BrotliDecoderGetErrorCode,
  BrotliDecoderErrorString,
} from "tint:c/brotlidec";
import {
  ZSTD_inBuffer,
  ZSTD_outBuffer,
  type TintZstdResult,
  ZSTD_createCCtx,
  ZSTD_createDCtx,
  ZSTD_freeCCtx,
  ZSTD_freeDCtx,
  ZSTD_CCtx_setParameter,
  ZSTD_DCtx_setParameter,
  ZSTD_CCtx_setPledgedSrcSize,
  ZSTD_CCtx_loadDictionary,
  ZSTD_DCtx_loadDictionary,
  ZSTD_compressStream2,
  ZSTD_decompressStream,
  ZSTD_getErrorCode,
  ZSTD_getErrorName,
} from "tint:c/zstd";
import { memcpy, memcpy$into } from "tint:c/memory";
import { allocate, release, address, type View } from "tint:ffi";
import {
  openLibrary,
  registerOptionalLibrary,
  cStringAt,
} from "tint:ffi/unsafe";
import { bytes } from "./fs-syscalls.ts";
import { adoptNodeBuffer } from "./buffer.ts";
import { programRealmCore } from "@tint/js-runtime/objects";
import {
  codedError,
  codedRangeError,
  type NativeCodedError,
} from "./errors.ts";

const loaded = new Set<string>();
function library(
  name: string,
  file: string,
  formula: string,
  version: string,
): void {
  if (loaded.has(name)) return;
  const dylib = file + "." + version + ".dylib";
  const candidates =
    TARGET_AAPCS64 === 0
      ? [
          "/usr/lib/" + dylib,
          "/opt/homebrew/opt/" + formula + "/lib/" + dylib,
          "/usr/local/opt/" + formula + "/lib/" + dylib,
        ]
      : [file + ".so." + version, file + ".so"];
  for (const candidate of candidates) {
    try {
      registerOptionalLibrary(name, openLibrary(candidate));
      loaded.add(name);
      return;
    } catch {
      // Continue searching this target's dynamic library paths.
    }
  }
  throw codedError("Cannot load " + file, "ERR_ZLIB_INITIALIZATION_FAILED", 0);
}

function classic(): void {
  library("tint:system-zlib", "libz", "zlib", "1");
}
function zlibError(
  stream: View<z_stream>,
  status: number,
  fallback: string,
): NativeCodedError {
  const codes = [
    "Z_VERSION_ERROR",
    "Z_BUF_ERROR",
    "Z_MEM_ERROR",
    "Z_DATA_ERROR",
    "Z_STREAM_ERROR",
    "Z_ERRNO",
    "Z_OK",
    "Z_STREAM_END",
    "Z_NEED_DICT",
  ];
  return codedError(
    stream.msg === 0 ? fallback : cStringAt(stream.msg),
    codes[status + 6] ?? "Z_UNKNOWN",
    status,
  );
}
function zstdStatus(status: TintZstdResult): number {
  if (status.high === 4294967295) {
    const id = ZSTD_getErrorCode(status);
    // Stable zstd_errors.h categories used by Node's zlib binding.
    const code =
      id === 10
        ? "ZSTD_error_prefix_unknown"
        : id === 20
          ? "ZSTD_error_corruption_detected"
          : id === 22
            ? "ZSTD_error_checksum_wrong"
            : id === 32
              ? "ZSTD_error_dictionary_wrong"
              : id === 40
                ? "ZSTD_error_parameter_unsupported"
                : id === 42
                  ? "ZSTD_error_parameter_outOfBound"
                  : id === 72
                    ? "ZSTD_error_srcSize_wrong"
                    : "ZSTD_error_GENERIC";
    throw codedError(cStringAt(ZSTD_getErrorName(status)), code, id);
  }
  return status.low + status.high * 4294967296;
}
function inflateMode(mode: number): boolean {
  return mode === 2 || mode === 4 || mode === 6 || mode === 7;
}
export function openClassic(
  mode: number,
  window: number,
  level: number,
  memory: number,
  strategy: number,
  dictionary: unknown,
): unknown {
  classic();
  const block = allocate(z_stream.size);
  const stream = z_stream.view(block);
  const inflating = inflateMode(mode);
  const status = inflating
    ? inflateInit2_(stream, window, zlibVersion(), z_stream.size)
    : deflateInit2_(
        stream,
        level,
        8,
        window,
        memory,
        strategy,
        zlibVersion(),
        z_stream.size,
      );
  if (status !== 0) {
    const error = zlibError(stream, status, "Initialization failed");
    release(block);
    throw error;
  }
  try {
    // Node installs dictionaries at init only for DEFLATE, DEFLATERAW and
    // INFLATERAW; GZIP ignores dictionary and INFLATE/UNZIP install on Z_NEED_DICT.
    if (dictionary !== undefined && (mode === 1 || mode === 5 || mode === 6)) {
      const value = bytes(dictionary);
      const installed = inflating
        ? inflateSetDictionary(stream, value, value.length)
        : deflateSetDictionary(stream, value, value.length);
      if (installed !== 0) throw zlibError(stream, installed, "Bad dictionary");
    }
    return adoptNodeBuffer(programRealmCore(), block);
  } catch (error) {
    if (inflating) inflateEnd(stream);
    else deflateEnd(stream);
    release(block);
    throw error;
  }
}
export function openCodec(mode: number): number {
  let state = 0;
  if (mode === 8) {
    library("tint:system-brotlienc", "libbrotlienc", "brotli", "1");
    state = BrotliEncoderCreateInstance(0, 0, 0);
  } else if (mode === 9) {
    library("tint:system-brotlidec", "libbrotlidec", "brotli", "1");
    state = BrotliDecoderCreateInstance(0, 0, 0);
  } else {
    library("tint:system-zstd", "libzstd", "zstd", "1");
    state = mode === 10 ? ZSTD_createCCtx() : ZSTD_createDCtx();
  }
  if (state === 0)
    throw codedError("Initialization failed", "ERR_ZLIB_INITIALIZATION_FAILED");
  return state;
}
export function setCodecParameter(
  mode: number,
  state: number,
  name: number,
  value: number,
): void {
  if (mode === 10 || mode === 11) {
    const status =
      mode === 10
        ? ZSTD_CCtx_setParameter(state, name, value)
        : ZSTD_DCtx_setParameter(state, name, value);
    if (status.high === 4294967295)
      throw codedError(
        "Setting parameter failed",
        "ERR_ZLIB_INITIALIZATION_FAILED",
      );
    return;
  }
  if (
    (mode === 8
      ? BrotliEncoderSetParameter(state, name, value)
      : BrotliDecoderSetParameter(state, name, value)) === 0
  )
    throw codedError("Initialization failed", "ERR_ZLIB_INITIALIZATION_FAILED");
}
export function setZstdInput(
  mode: number,
  state: number,
  pledged: number,
  dictionary: unknown,
): void {
  if (mode === 10 && pledged >= 0)
    zstdStatus(ZSTD_CCtx_setPledgedSrcSize(state, pledged));
  if (dictionary === undefined) return;
  const data = bytes(dictionary);
  zstdStatus(
    mode === 10
      ? ZSTD_CCtx_loadDictionary(state, data, data.length)
      : ZSTD_DCtx_loadDictionary(state, data, data.length),
  );
}
export function closeCodec(
  mode: number,
  state: number,
  storage: unknown,
): void {
  if (mode <= 7) {
    const block = bytes(storage);
    const stream = z_stream.view(block);
    if (inflateMode(mode)) inflateEnd(stream);
    else deflateEnd(stream);
    release(block);
  } else if (mode === 8) BrotliEncoderDestroyInstance(state);
  else if (mode === 9) BrotliDecoderDestroyInstance(state);
  else if (mode === 10) ZSTD_freeCCtx(state);
  else ZSTD_freeDCtx(state);
}
export function crc32(input: unknown, initial: number): number {
  classic();
  const data = bytes(input);
  return data.length === 0 ? initial : checksum(initial, data, data.length);
}

interface Window {
  used: number;
  output: number;
  end: boolean;
  more: boolean;
}
function classicStep(
  mode: number,
  storage: Uint8Array,
  input: number,
  available: number,
  output: number,
  capacity: number,
  operation: number,
  dictionary: unknown,
  level: number,
  strategy: number,
): Window {
  const stream = z_stream.view(storage);
  stream.next_in = input;
  stream.avail_in = available;
  stream.next_out = output;
  stream.avail_out = capacity;
  const inflating = inflateMode(mode);
  let status =
    operation < 0
      ? deflateParams(stream, level, strategy)
      : inflating
        ? inflate(stream, operation)
        : deflate(stream, operation);
  if (status === 2 && dictionary !== undefined) {
    const data = bytes(dictionary);
    const set = inflateSetDictionary(stream, data, data.length);
    if (set !== 0) throw codedError("Bad dictionary", "Z_NEED_DICT", 2);
    status = inflate(stream, operation);
  }
  if (status === 2) throw codedError("Missing dictionary", "Z_NEED_DICT", 2);
  if (status !== 0 && status !== 1 && status !== -5)
    throw zlibError(stream, status, "Zlib error");
  const result = {
    used: available - stream.avail_in,
    output: capacity - stream.avail_out,
    end: status === 1,
    more: stream.avail_out === 0,
  };
  stream.next_in = 0;
  stream.next_out = 0;
  return result;
}
export function resetClassic(mode: number, storage: unknown): void {
  const stream = z_stream.view(bytes(storage));
  const status = inflateMode(mode)
    ? inflateReset(stream)
    : deflateReset(stream);
  if (status !== 0) throw zlibError(stream, status, "Reset failed");
}
function brotliStep(
  mode: number,
  state: number,
  workspace: Uint8Array,
  input: number,
  available: number,
  output: number,
  capacity: number,
  operation: number,
): Window {
  const position: number = address(workspace);
  const a = TintBrotliWindow.view(workspace);
  const b = TintBrotliWindow.view(workspace.subarray(TintBrotliWindow.size));
  a.next = input;
  a.available = available;
  b.next = output;
  b.available = capacity;
  const other = position + TintBrotliWindow.size;
  // The LP64 window consists of one size_t followed by one pointer.
  const status =
    mode === 8
      ? BrotliEncoderCompressStream(
          state,
          operation,
          position,
          position + 8,
          other,
          other + 8,
          0,
        )
      : BrotliDecoderDecompressStream(
          state,
          position,
          position + 8,
          other,
          other + 8,
          0,
        );
  if (status === 0) {
    if (mode === 8)
      throw codedError(
        "Brotli encoding failed",
        "ERR_BROTLI_COMPRESSION_FAILED",
        0,
      );
    const error = BrotliDecoderGetErrorCode(state);
    const name = cStringAt(BrotliDecoderErrorString(error));
    throw codedError("Decompression failed", "ERR_" + name, error);
  }
  return {
    used: available - a.available,
    output: capacity - b.available,
    end: mode === 8 ? BrotliEncoderIsFinished(state) !== 0 : status === 1,
    more: mode === 8 ? b.available === 0 : status === 3,
  };
}
function zstdStep(
  mode: number,
  state: number,
  workspace: Uint8Array,
  input: number,
  available: number,
  output: number,
  capacity: number,
  operation: number,
): Window {
  const position: number = address(workspace);
  const a = ZSTD_inBuffer.view(workspace);
  const b = ZSTD_outBuffer.view(workspace.subarray(ZSTD_inBuffer.size));
  a.src = input;
  a.size = available;
  a.pos = 0;
  b.dst = output;
  b.size = capacity;
  b.pos = 0;
  const out = position + ZSTD_inBuffer.size;
  const remaining = zstdStatus(
    mode === 10
      ? ZSTD_compressStream2(state, out, position, operation)
      : ZSTD_decompressStream(state, out, position),
  );
  return {
    used: a.pos,
    output: b.pos,
    end: remaining === 0 && (mode === 11 || operation === 2),
    more: mode === 10 ? operation !== 0 && remaining !== 0 : b.pos === capacity,
  };
}

// All pointers stored in C are backed by separately allocated, non-moving
// storage. The input and output windows last for the entire pump. The caller
// owns the codec until closeCodec, including across separate writes.
export function codecChunks(
  mode: number,
  state: number,
  storage: unknown,
  input: unknown,
  operation: number,
  chunkSize: number,
  limit: number,
  flags: unknown,
  dictionary: unknown,
  level: number,
  strategy: number,
  member: boolean,
): unknown {
  const data = bytes(input);
  const status = new DataView(bytes(flags).buffer);
  const block = allocate(Math.max(1, data.length) + chunkSize);
  const workspace = allocate(64);
  const base: number = address(block);
  const output = base + Math.max(1, data.length);
  const chunks: Uint8Array[] = [];
  let consumed = 0;
  let total = 0;
  let ended = false;
  try {
    if (data.length > 0) memcpy$into(base, data, data.length);
    const classicStorage = mode <= 7 ? bytes(storage) : undefined;
    for (;;) {
      const remaining = data.length - consumed;
      const result =
        classicStorage !== undefined
          ? classicStep(
              mode,
              classicStorage,
              base + consumed,
              remaining,
              output,
              chunkSize,
              operation,
              dictionary,
              level,
              strategy,
            )
          : mode <= 9
            ? brotliStep(
                mode,
                state,
                workspace,
                base + consumed,
                remaining,
                output,
                chunkSize,
                operation,
              )
            : zstdStep(
                mode,
                state,
                workspace,
                base + consumed,
                remaining,
                output,
                chunkSize,
                operation,
              );
      consumed += result.used;
      total += result.output;
      if (total > limit)
        throw codedRangeError(
          "Cannot create a Buffer larger than " + String(limit) + " bytes",
          "ERR_BUFFER_TOO_LARGE",
        );
      if (result.output > 0) {
        const chunk = new Uint8Array(result.output);
        memcpy(chunk, output, result.output);
        chunks.push(chunk);
      }
      ended = result.end;
      if (ended && consumed < data.length) {
        if (member && (data[consumed] ?? 0) !== 0) {
          resetClassic(mode, storage);
          continue;
        }
        if (mode === 11) continue; // Zstd accepts concatenated frames.
      }
      if (
        ended ||
        (!result.more && consumed === data.length) ||
        (result.used === 0 && result.output === 0)
      )
        break;
    }
    status.setUint32(0, consumed, true);
    status.setUint32(4, ended ? 1 : 0, true);
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      if (chunk === undefined) throw "compression chunk invariant";
      result.set(chunk, offset);
      offset += chunk.length;
    }
    return adoptNodeBuffer(programRealmCore(), result);
  } finally {
    release(workspace);
    release(block);
  }
}
