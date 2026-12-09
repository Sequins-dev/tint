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
import {
  MAP_ANONYMOUS,
  MAP_PRIVATE,
  PROT_READ,
  PROT_WRITE,
  getpagesize,
  memcpy,
  memcpy$into,
  mmap,
  munmap,
} from "tint:c/memory";
import { allocate, release, address, stableBytes, type View } from "tint:ffi";
import {
  bytesAt,
  openLibrary,
  registerOptionalLibrary,
  cStringAt,
} from "tint:ffi/unsafe";
import { byteStorageData } from "@tint/js-runtime/bytes";
import { encodeUTF8 } from "@tint/foundation/text/text-encoding";
import { bytes } from "./fs-syscalls.ts";
import { adoptNodeBuffer } from "./buffer.ts";
import {
  callObjectValue,
  exoticSlots,
  programRealmCore,
  projectArrayBufferViewRange,
  typedArrayElementWidth,
  viewObjectValue,
  type ProgramRealmCore,
} from "@tint/js-runtime/objects";
import {
  codedError,
  codedRangeError,
  type NativeCodedError,
} from "./errors.ts";
import { hasBlockingJobs, submitRawBlockingJob } from "./crypto-jobs.ts";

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
  return recordError(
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
    throw recordError(cStringAt(ZSTD_getErrorName(status)), code, id);
  }
  return status.low + status.high * 4294967296;
}
function inflateMode(mode: number): boolean {
  return mode === 2 || mode === 4 || mode === 6 || mode === 7;
}

// Persistent per-isolate native scratch blocks (non-moving external memory) so
// repeated sync/stream calls avoid malloc/mmap/munmap churn.
const maxReusableScratch = 4194304; // 4 MiB
const initialOutputScratch = 65536; // 64 KiB
const maxStepOutput = 2147483647; // zlib uInt / int32 cap
const maxStreamCache = 16;

interface HostState {
  workspaceBlock: Uint8Array | undefined;
  workspaceAddr: number;
  emptyBlock: Uint8Array | undefined;
  emptyAddr: number;
  inputScratchBlock: Uint8Array | undefined;
  inputScratchAddr: number;
  outputScratchBlock: Uint8Array | undefined;
  outputScratchAddr: number;
  outputScratchBusy: boolean;
  readonly cachedStreamKeys: number[];
  readonly cachedStreamBlocks: (Uint8Array | undefined)[];
  stepUsed: number;
  stepOutput: number;
  stepEnd: boolean;
  stepMore: boolean;
  lastPumpConsumed: number;
  lastPumpEnded: boolean;
  lastErrCode: string;
  lastErrErrno: number;
  lastErrMessage: string;
}

let hostState: HostState | undefined = undefined;
function stateOf(): HostState {
  const existing = hostState;
  if (existing !== undefined) return existing;
  const created: HostState = {
    workspaceBlock: undefined,
    workspaceAddr: 0,
    emptyBlock: undefined,
    emptyAddr: 0,
    inputScratchBlock: undefined,
    inputScratchAddr: 0,
    outputScratchBlock: undefined,
    outputScratchAddr: 0,
    outputScratchBusy: false,
    cachedStreamKeys: [],
    cachedStreamBlocks: [],
    stepUsed: 0,
    stepOutput: 0,
    stepEnd: false,
    stepMore: false,
    lastPumpConsumed: 0,
    lastPumpEnded: false,
    lastErrCode: "",
    lastErrErrno: 0,
    lastErrMessage: "",
  };
  hostState = created;
  return created;
}

function recordError(
  message: string,
  code: string,
  errno: number,
): NativeCodedError {
  const host = stateOf();
  host.lastErrCode = code;
  host.lastErrErrno = errno;
  host.lastErrMessage = message;
  return codedError(message, code, errno);
}

function ensureWorkspace(host: HostState): Uint8Array {
  const existing = host.workspaceBlock;
  if (existing !== undefined) return existing;
  const created = allocate(64);
  host.workspaceBlock = created;
  host.workspaceAddr = address(created);
  return created;
}

function ensureEmptyAddr(host: HostState): number {
  if (host.emptyBlock === undefined) {
    const created = allocate(16);
    host.emptyBlock = created;
    host.emptyAddr = address(created);
  }
  return host.emptyAddr;
}

function ensureInputScratch(host: HostState, minBytes: number): Uint8Array {
  const existing = host.inputScratchBlock;
  if (existing !== undefined && existing.length >= minBytes) return existing;
  let size = existing !== undefined ? existing.length : 65536;
  while (size < minBytes) size *= 2;
  if (size > maxReusableScratch) size = minBytes;
  const created = allocate(size);
  if (existing !== undefined) release(existing);
  host.inputScratchBlock = created;
  host.inputScratchAddr = address(created);
  return created;
}

function ensureOutputScratch(host: HostState, minBytes: number): Uint8Array {
  const existing = host.outputScratchBlock;
  if (existing !== undefined && existing.length >= minBytes) return existing;
  let size = existing !== undefined ? existing.length : initialOutputScratch;
  while (size < minBytes) size *= 2;
  if (size > maxReusableScratch) size = maxReusableScratch;
  const created = allocate(size);
  if (existing !== undefined) release(existing);
  host.outputScratchBlock = created;
  host.outputScratchAddr = address(created);
  return created;
}

function growOutputScratch(
  host: HostState,
  buffered: number,
  targetCap: number,
  temp: boolean,
  current: Uint8Array,
): Uint8Array {
  let nextCap = current.length * 2;
  if (nextCap < targetCap) nextCap = targetCap;
  if (nextCap > maxReusableScratch) nextCap = maxReusableScratch;
  const next = allocate(nextCap);
  const nextAddr: number = address(next);
  if (buffered > 0) memcpy$into(nextAddr, current, buffered);
  release(current);
  if (!temp) {
    host.outputScratchBlock = next;
    host.outputScratchAddr = nextAddr;
  }
  return next;
}

interface InputSlice {
  readonly backing: Uint8Array;
  readonly offset: number;
  readonly length: number;
  readonly shared: boolean;
}

function resolveInputSlice(
  core: ProgramRealmCore,
  value: unknown,
): InputSlice | undefined {
  if (typeof value === "string") {
    const encoded = encodeUTF8(value);
    return {
      backing: encoded,
      offset: 0,
      length: encoded.length,
      shared: false,
    };
  }
  const view = viewObjectValue(value, core.object);
  if (view === undefined) return undefined;
  const slots = exoticSlots(view);
  const typed = slots.internalTypedArrayData;
  if (typed !== undefined) {
    const storage = typed.storage;
    if (storage.kind === "ordinary") {
      const data = storage.data;
      const count = typed.length;
      if (data !== undefined && count !== undefined) {
        const byteLength = count * typedArrayElementWidth(typed.kind);
        const offset = typed.byteOffset;
        if (offset + byteLength <= data.length)
          return { backing: data, offset, length: byteLength, shared: false };
      }
    }
  }
  const range = projectArrayBufferViewRange(view, "seq-cst");
  if (range !== undefined) {
    const data = range.bytes;
    if (data !== undefined)
      return {
        backing: data,
        offset: range.byteOffset,
        length: range.byteLength,
        shared: range.kind !== "ordinary",
      };
  }
  const bufferStorage = slots.internalArrayBufferData;
  if (bufferStorage !== undefined) {
    const data = byteStorageData(bufferStorage);
    if (data !== undefined)
      return { backing: data, offset: 0, length: data.length, shared: false };
  }
  return undefined;
}

function classicCacheKey(
  mode: number,
  window: number,
  level: number,
  memory: number,
  strategy: number,
): number {
  return (
    (((((mode << 6) | (window + 16)) << 4) | (level + 1)) << 7) |
    (memory << 3) |
    strategy
  );
}

function initClassicBlock(
  mode: number,
  window: number,
  level: number,
  memory: number,
  strategy: number,
): Uint8Array {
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
  return block;
}

function disposeClassicBlock(mode: number, block: Uint8Array): void {
  const stream = z_stream.view(block);
  if (inflateMode(mode)) inflateEnd(stream);
  else deflateEnd(stream);
  release(block);
}

function acquireCachedClassic(
  host: HostState,
  mode: number,
  window: number,
  level: number,
  memory: number,
  strategy: number,
): Uint8Array {
  const key = classicCacheKey(mode, window, level, memory, strategy);
  const keys = host.cachedStreamKeys;
  const blocks = host.cachedStreamBlocks;
  for (let i = 0; i < keys.length; i++) {
    if (keys[i] === key) {
      const existing = blocks[i];
      if (existing !== undefined) {
        blocks[i] = undefined;
        const stream = z_stream.view(existing);
        const status = inflateMode(mode)
          ? inflateReset(stream)
          : deflateReset(stream);
        if (status === 0) return existing;
        disposeClassicBlock(mode, existing);
        break;
      }
    }
  }
  return initClassicBlock(mode, window, level, memory, strategy);
}

function returnCachedClassic(
  host: HostState,
  mode: number,
  window: number,
  level: number,
  memory: number,
  strategy: number,
  block: Uint8Array,
): void {
  const key = classicCacheKey(mode, window, level, memory, strategy);
  const keys = host.cachedStreamKeys;
  const blocks = host.cachedStreamBlocks;
  for (let i = 0; i < keys.length; i++) {
    if (keys[i] === key && blocks[i] === undefined) {
      blocks[i] = block;
      return;
    }
  }
  if (keys.length < maxStreamCache) {
    keys.push(key);
    blocks.push(block);
    return;
  }
  disposeClassicBlock(mode, block);
}

export function openClassic(
  mode: number,
  window: number,
  level: number,
  memory: number,
  strategy: number,
  dictionary: unknown,
): unknown {
  const block = initClassicBlock(mode, window, level, memory, strategy);
  const inflating = inflateMode(mode);
  const stream = z_stream.view(block);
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
    disposeClassicBlock(mode, block);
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
    disposeClassicBlock(mode, bytes(storage));
  } else if (mode === 8) BrotliEncoderDestroyInstance(state);
  else if (mode === 9) BrotliDecoderDestroyInstance(state);
  else if (mode === 10) ZSTD_freeCCtx(state);
  else ZSTD_freeDCtx(state);
}
export function crc32(input: unknown, initial: number): number {
  classic();
  const core = programRealmCore();
  const slice = resolveInputSlice(core, input);
  if (slice === undefined) {
    const data = bytes(input);
    return data.length === 0 ? initial : checksum(initial, data, data.length);
  }
  if (slice.length === 0) return initial;
  const data =
    slice.offset === 0 && slice.length === slice.backing.length
      ? slice.backing
      : slice.backing.subarray(slice.offset, slice.offset + slice.length);
  return checksum(initial, data, slice.length);
}

function runClassicStep(
  host: HostState,
  mode: number,
  stream: View<z_stream>,
  input: number,
  available: number,
  output: number,
  capacity: number,
  operation: number,
  dictionary: Uint8Array | undefined,
  level: number,
  strategy: number,
): void {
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
    const set = inflateSetDictionary(stream, dictionary, dictionary.length);
    if (set !== 0) {
      stream.next_in = 0;
      stream.next_out = 0;
      throw recordError("Bad dictionary", "Z_NEED_DICT", 2);
    }
    status = inflate(stream, operation);
  }
  if (status === 2) {
    stream.next_in = 0;
    stream.next_out = 0;
    throw recordError("Missing dictionary", "Z_NEED_DICT", 2);
  }
  if (status !== 0 && status !== 1 && status !== -5) {
    const error = zlibError(stream, status, "Zlib error");
    stream.next_in = 0;
    stream.next_out = 0;
    throw error;
  }
  host.stepUsed = available - stream.avail_in;
  host.stepOutput = capacity - stream.avail_out;
  host.stepEnd = status === 1;
  host.stepMore = stream.avail_out === 0;
  stream.next_in = 0;
  stream.next_out = 0;
}

export function resetClassic(mode: number, storage: unknown): void {
  const stream = z_stream.view(bytes(storage));
  const status = inflateMode(mode)
    ? inflateReset(stream)
    : deflateReset(stream);
  if (status !== 0) throw zlibError(stream, status, "Reset failed");
}

function runBrotliStep(
  host: HostState,
  mode: number,
  state: number,
  workspace: Uint8Array,
  position: number,
  input: number,
  available: number,
  output: number,
  capacity: number,
  operation: number,
): void {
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
      throw recordError(
        "Brotli encoding failed",
        "ERR_BROTLI_COMPRESSION_FAILED",
        0,
      );
    const error = BrotliDecoderGetErrorCode(state);
    const name = cStringAt(BrotliDecoderErrorString(error));
    throw recordError("Decompression failed", "ERR_" + name, error);
  }
  host.stepUsed = available - a.available;
  host.stepOutput = capacity - b.available;
  host.stepEnd =
    mode === 8 ? BrotliEncoderIsFinished(state) !== 0 : status === 1;
  host.stepMore = mode === 8 ? b.available === 0 : status === 3;
}

function runZstdStep(
  host: HostState,
  mode: number,
  state: number,
  workspace: Uint8Array,
  position: number,
  input: number,
  available: number,
  output: number,
  capacity: number,
  operation: number,
): void {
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
  host.stepUsed = a.pos;
  host.stepOutput = b.pos;
  host.stepEnd = remaining === 0 && (mode === 11 || operation === 2);
  host.stepMore =
    mode === 10 ? operation !== 0 && remaining !== 0 : b.pos === capacity;
}

/** Core native pump shared by streaming `codecChunks` and one-shot codecs.
 * Avoids copying external inputs, reuses persistent native input/output scratch
 * blocks, and writes directly into a growing native output window so outputs up
 * to 4 MiB are copied once into the returned Buffer. */
function pumpCodec(
  host: HostState,
  core: ProgramRealmCore,
  mode: number,
  state: number,
  classicStorage: Uint8Array | undefined,
  slice: InputSlice,
  operation: number,
  chunkSize: number,
  limit: number,
  dictionaryBytes: Uint8Array | undefined,
  level: number,
  strategy: number,
  member: boolean,
): unknown {
  const dataLen = slice.length;
  const backing = slice.backing;
  const sliceOffset = slice.offset;

  let inputAddr = 0;
  let tempInput: Uint8Array | undefined = undefined;
  if (dataLen === 0) {
    inputAddr = ensureEmptyAddr(host);
  } else if (!slice.shared && stableBytes(backing)) {
    try {
      inputAddr = address(backing) + sliceOffset;
    } catch {
      inputAddr = 0;
    }
  }
  if (inputAddr === 0) {
    if (dataLen <= maxReusableScratch) {
      ensureInputScratch(host, dataLen);
      inputAddr = host.inputScratchAddr;
    } else {
      tempInput = allocate(dataLen);
      inputAddr = address(tempInput);
    }
    const source =
      sliceOffset === 0 && dataLen === backing.length
        ? backing
        : backing.subarray(sliceOffset, sliceOffset + dataLen);
    memcpy$into(inputAddr, source, dataLen);
  }

  const workspace = mode > 7 ? ensureWorkspace(host) : undefined;
  const wsAddr = mode > 7 ? host.workspaceAddr : 0;

  let outBlock: Uint8Array;
  let outAddr: number;
  let tempOut = false;
  const initialMin = Math.min(
    maxReusableScratch,
    Math.max(initialOutputScratch, chunkSize),
  );
  if (!host.outputScratchBusy) {
    host.outputScratchBusy = true;
    outBlock = ensureOutputScratch(host, initialMin);
    outAddr = host.outputScratchAddr;
  } else {
    tempOut = true;
    outBlock = allocate(initialMin);
    outAddr = address(outBlock);
  }

  const stream =
    classicStorage !== undefined ? z_stream.view(classicStorage) : undefined;
  let chunks: Uint8Array[] | undefined = undefined;
  let consumed = 0;
  let total = 0;
  let buffered = 0;
  let ended = false;

  try {
    for (;;) {
      let availOut = outBlock.length - buffered;
      if (availOut === 0) {
        if (outBlock.length < maxReusableScratch && total < limit) {
          outBlock = growOutputScratch(
            host,
            buffered,
            Math.min(maxReusableScratch, outBlock.length * 2),
            tempOut,
            outBlock,
          );
          outAddr = tempOut ? address(outBlock) : host.outputScratchAddr;
          availOut = outBlock.length - buffered;
        } else {
          const chunk = new Uint8Array(buffered);
          memcpy(chunk, outAddr, buffered);
          if (chunks === undefined) chunks = [chunk];
          else chunks.push(chunk);
          buffered = 0;
          availOut = outBlock.length;
        }
      }
      const remainingLimit = limit - total;
      let stepCap = availOut;
      if (remainingLimit < maxStepOutput && stepCap > remainingLimit + 1)
        stepCap = remainingLimit + 1;
      if (stepCap > maxStepOutput) stepCap = maxStepOutput;
      if (stepCap < 1) stepCap = 1;

      const remainingIn = dataLen - consumed;
      const inCap = remainingIn > maxStepOutput ? maxStepOutput : remainingIn;
      if (stream !== undefined) {
        runClassicStep(
          host,
          mode,
          stream,
          inputAddr + consumed,
          inCap,
          outAddr + buffered,
          stepCap,
          operation,
          dictionaryBytes,
          level,
          strategy,
        );
      } else if (mode <= 9) {
        if (workspace === undefined) throw "compression workspace invariant";
        runBrotliStep(
          host,
          mode,
          state,
          workspace,
          wsAddr,
          inputAddr + consumed,
          inCap,
          outAddr + buffered,
          stepCap,
          operation,
        );
      } else {
        if (workspace === undefined) throw "compression workspace invariant";
        runZstdStep(
          host,
          mode,
          state,
          workspace,
          wsAddr,
          inputAddr + consumed,
          inCap,
          outAddr + buffered,
          stepCap,
          operation,
        );
      }

      consumed += host.stepUsed;
      total += host.stepOutput;
      buffered += host.stepOutput;
      if (total > limit)
        throw codedRangeError(
          "Cannot create a Buffer larger than " + String(limit) + " bytes",
          "ERR_BUFFER_TOO_LARGE",
        );
      ended = host.stepEnd;
      if (ended && consumed < dataLen) {
        if (
          member &&
          stream !== undefined &&
          (backing[sliceOffset + consumed] ?? 0) !== 0
        ) {
          const resetStatus = inflateMode(mode)
            ? inflateReset(stream)
            : deflateReset(stream);
          if (resetStatus !== 0)
            throw zlibError(stream, resetStatus, "Reset failed");
          ended = false;
          continue;
        }
        if (mode === 11) continue; // Zstd accepts concatenated frames.
      }
      if (
        ended ||
        (!host.stepMore && consumed === dataLen) ||
        (host.stepUsed === 0 && host.stepOutput === 0)
      )
        break;
    }

    host.lastPumpConsumed = consumed;
    host.lastPumpEnded = ended;

    const result = new Uint8Array(total);
    if (chunks === undefined) {
      if (total > 0) memcpy(result, outAddr, total);
    } else {
      let offset = 0;
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        if (chunk === undefined) throw "compression chunk invariant";
        result.set(chunk, offset);
        offset += chunk.length;
      }
      if (buffered > 0) memcpy(result.subarray(offset), outAddr, buffered);
    }
    return adoptNodeBuffer(core, result);
  } finally {
    if (tempOut) release(outBlock);
    else host.outputScratchBusy = false;
    if (tempInput !== undefined) release(tempInput);
  }
}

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
  const host = stateOf();
  const core = programRealmCore();
  const slice = resolveInputSlice(core, input);
  const resolved: InputSlice =
    slice !== undefined
      ? slice
      : {
          backing: bytes(input),
          offset: 0,
          length: bytes(input).length,
          shared: false,
        };
  const classicStorage = mode <= 7 ? bytes(storage) : undefined;
  const dictBytes = dictionary === undefined ? undefined : bytes(dictionary);
  const output = pumpCodec(
    host,
    core,
    mode,
    state,
    classicStorage,
    resolved,
    operation,
    chunkSize,
    limit,
    dictBytes,
    level,
    strategy,
    member,
  );
  const status = new DataView(bytes(flags).buffer);
  status.setUint32(0, host.lastPumpConsumed, true);
  status.setUint32(4, host.lastPumpEnded ? 1 : 0, true);
  return output;
}

/** Direct one-shot classic zlib execution without a Transform shell. Reuses a
 * per-isolate cached z_stream (via deflateReset/inflateReset) when no
 * dictionary is specified. Returns undefined if `input` is not a valid ZlibInput. */
export function oneShotClassic(
  mode: number,
  input: unknown,
  window: number,
  level: number,
  memory: number,
  strategy: number,
  finishFlush: number,
  chunkSize: number,
  limit: number,
  dictionary: unknown,
  rejectGarbageAfterEnd: boolean,
): unknown {
  const host = stateOf();
  const core = programRealmCore();
  const slice = resolveInputSlice(core, input);
  if (slice === undefined) return undefined;

  const hasDict = dictionary !== undefined;
  let dictBytes: Uint8Array | undefined = undefined;
  if (hasDict) {
    const dictSlice = resolveInputSlice(core, dictionary);
    if (dictSlice === undefined) dictBytes = bytes(dictionary);
    else
      dictBytes =
        dictSlice.offset === 0 && dictSlice.length === dictSlice.backing.length
          ? dictSlice.backing
          : dictSlice.backing.subarray(
              dictSlice.offset,
              dictSlice.offset + dictSlice.length,
            );
  }

  const inflating = inflateMode(mode);
  const block = hasDict
    ? initClassicBlock(mode, window, level, memory, strategy)
    : acquireCachedClassic(host, mode, window, level, memory, strategy);
  let reusable = !hasDict;
  try {
    if (dictBytes !== undefined && (mode === 1 || mode === 5 || mode === 6)) {
      const stream = z_stream.view(block);
      const installed = inflating
        ? inflateSetDictionary(stream, dictBytes, dictBytes.length)
        : deflateSetDictionary(stream, dictBytes, dictBytes.length);
      if (installed !== 0) throw zlibError(stream, installed, "Bad dictionary");
    }
    const member =
      mode === 4 ||
      (mode === 7 &&
        slice.length > 0 &&
        (slice.backing[slice.offset] ?? 0) === 31);
    const output = pumpCodec(
      host,
      core,
      mode,
      0,
      block,
      slice,
      finishFlush,
      chunkSize,
      limit,
      dictBytes,
      level,
      strategy,
      member,
    );
    if (
      host.lastPumpEnded &&
      host.lastPumpConsumed < slice.length &&
      rejectGarbageAfterEnd
    )
      throw codedError(
        "Trailing garbage after compressed stream",
        "Z_DATA_ERROR",
        -3,
      );
    if (!host.lastPumpEnded && finishFlush === 4)
      throw codedError("unexpected end of file", "Z_BUF_ERROR", -5);
    return output;
  } catch (error) {
    reusable = false;
    throw error;
  } finally {
    if (reusable)
      returnCachedClassic(host, mode, window, level, memory, strategy, block);
    else disposeClassicBlock(mode, block);
  }
}

/** Fast path for one-shot classic/Brotli/Zstd calls with default options
 * (`options === undefined`). Returns undefined if `input` is not a valid ZlibInput. */
export function oneShotDefault(mode: number, input: unknown): unknown {
  if (mode <= 7) {
    const window =
      mode === 1
        ? 15
        : mode === 2
          ? 0
          : mode === 3
            ? 31
            : mode === 4
              ? 16
              : mode === 5 || mode === 6
                ? -15
                : 32;
    return oneShotClassic(
      mode,
      input,
      window,
      -1,
      8,
      0,
      4,
      16384,
      9007199254740991,
      undefined,
      false,
    );
  }
  const host = stateOf();
  const core = programRealmCore();
  const slice = resolveInputSlice(core, input);
  if (slice === undefined) return undefined;
  const state = openCodec(mode);
  try {
    const output = pumpCodec(
      host,
      core,
      mode,
      state,
      undefined,
      slice,
      2,
      16384,
      9007199254740991,
      undefined,
      -1,
      0,
      false,
    );
    if (!host.lastPumpEnded)
      throw codedError("unexpected end of file", "Z_BUF_ERROR", -5);
    return output;
  } finally {
    closeCodec(mode, state, undefined);
  }
}

/** Direct one-shot Brotli/Zstd execution with custom options (already applied to `state`). */
export function oneShotModern(
  mode: number,
  state: number,
  input: unknown,
  finishFlush: number,
  chunkSize: number,
  limit: number,
  rejectGarbageAfterEnd: boolean,
): unknown {
  const host = stateOf();
  const core = programRealmCore();
  const slice = resolveInputSlice(core, input);
  if (slice === undefined) return undefined;
  const output = pumpCodec(
    host,
    core,
    mode,
    state,
    undefined,
    slice,
    finishFlush,
    chunkSize,
    limit,
    undefined,
    -1,
    0,
    false,
  );
  if (
    host.lastPumpEnded &&
    host.lastPumpConsumed < slice.length &&
    rejectGarbageAfterEnd
  )
    throw codedError(
      "Trailing garbage after compressed stream",
      "Z_DATA_ERROR",
      -3,
    );
  if (!host.lastPumpEnded && finishFlush === 2)
    throw codedError("unexpected end of file", "Z_BUF_ERROR", -5);
  return output;
}

// ---------------------------------------------------------------------------
// Blocking-pool async compression & bounded chunked streaming
// ---------------------------------------------------------------------------

const anonymousPrivateFlags: number = MAP_PRIVATE | MAP_ANONYMOUS;
let cachedPageSize = 0;

function rawPages(byteLength: number): number {
  if (cachedPageSize === 0) cachedPageSize = getpagesize();
  const page = cachedPageSize;
  return Math.max(page, Math.ceil(byteLength / page) * page);
}

function rawMap(byteLength: number): {
  readonly addr: number;
  readonly mapped: number;
} {
  const mapped = rawPages(byteLength);
  const addr = mmap(
    0,
    mapped,
    PROT_READ | PROT_WRITE,
    anonymousPrivateFlags,
    -1,
    0,
  );
  if (addr < 0)
    throw "ERR_ZLIB_ALLOC\x000\x00Failed to allocate compression buffer";
  return { addr, mapped };
}

function readU32(buf: Uint8Array, at: number): number {
  return (
    (buf[at] ?? 0) +
    (buf[at + 1] ?? 0) * 256 +
    (buf[at + 2] ?? 0) * 65536 +
    (buf[at + 3] ?? 0) * 16777216
  );
}

function writeU32(buf: Uint8Array, at: number, value: number): void {
  const u = value >>> 0;
  buf[at] = u & 255;
  buf[at + 1] = (u >>> 8) & 255;
  buf[at + 2] = (u >>> 16) & 255;
  buf[at + 3] = u >>> 24;
}

function readI32(buf: Uint8Array, at: number): number {
  return readU32(buf, at) | 0;
}

function writeI32(buf: Uint8Array, at: number, value: number): void {
  writeU32(buf, at, value | 0);
}

function readU64(buf: Uint8Array, at: number): number {
  return readU32(buf, at) + readU32(buf, at + 4) * 4294967296;
}

function writeU64(buf: Uint8Array, at: number, value: number): void {
  writeU32(buf, at, value >>> 0);
  writeU32(buf, at + 4, Math.floor(value / 4294967296) >>> 0);
}

function formatWorkerError(error: unknown): string {
  if (typeof error === "string") return error;
  const host = stateOf();
  if (host.lastErrCode.length > 0) {
    const formatted =
      host.lastErrCode +
      "\x00" +
      String(host.lastErrErrno) +
      "\x00" +
      host.lastErrMessage;
    host.lastErrCode = "";
    host.lastErrErrno = 0;
    host.lastErrMessage = "";
    return formatted;
  }
  if (error instanceof Error) return "Z_UNKNOWN\x000\x00" + error.message;
  return "Z_UNKNOWN\x000\x00Compression failed";
}

function ensureModeLibrary(mode: number): void {
  if (mode <= 7) classic();
  else if (mode === 8)
    library("tint:system-brotlienc", "libbrotlienc", "brotli", "1");
  else if (mode === 9)
    library("tint:system-brotlidec", "libbrotlidec", "brotli", "1");
  else library("tint:system-zstd", "libzstd", "zstd", "1");
}

function invokeJsCallback(callback: unknown, args: readonly unknown[]): void {
  const core = programRealmCore();
  const called = callObjectValue(callback, undefined, args, core.object);
  if (called.error !== "none") throw called.value;
}

/** Synchronously run one bounded `chunkSize` step (fallback when blocking pool
 * is unavailable). Writes [used, produced, ended, more] into `flags` (16 bytes). */
export function codecStepSync(
  mode: number,
  state: number,
  storage: unknown,
  input: unknown,
  inOffset: number,
  inLength: number,
  operation: number,
  chunkSize: number,
  limitRemaining: number,
  flags: unknown,
  dictionary: unknown,
  level: number,
  strategy: number,
  member: boolean,
): unknown {
  const host = stateOf();
  const core = programRealmCore();
  const slice = resolveInputSlice(core, input);
  const resolved: InputSlice =
    slice !== undefined
      ? slice
      : {
          backing: bytes(input),
          offset: 0,
          length: bytes(input).length,
          shared: false,
        };
  const backing = resolved.backing;
  const totalOffset = resolved.offset + inOffset;
  let inputAddr = 0;
  let tempInput: Uint8Array | undefined = undefined;
  if (inLength === 0) {
    inputAddr = ensureEmptyAddr(host);
  } else if (!resolved.shared && stableBytes(backing)) {
    try {
      inputAddr = address(backing) + totalOffset;
    } catch {
      inputAddr = 0;
    }
  }
  if (inputAddr === 0) {
    if (inLength <= maxReusableScratch) {
      ensureInputScratch(host, inLength);
      inputAddr = host.inputScratchAddr;
    } else {
      tempInput = allocate(inLength);
      inputAddr = address(tempInput);
    }
    memcpy$into(
      inputAddr,
      backing.subarray(totalOffset, totalOffset + inLength),
      inLength,
    );
  }
  const classicStorage = mode <= 7 ? bytes(storage) : undefined;
  const stream =
    classicStorage !== undefined ? z_stream.view(classicStorage) : undefined;
  const dictBytes = dictionary === undefined ? undefined : bytes(dictionary);
  const workspace = mode > 7 ? ensureWorkspace(host) : undefined;
  const wsAddr = mode > 7 ? host.workspaceAddr : 0;
  const cap = Math.max(
    1,
    Math.min(chunkSize, maxStepOutput, limitRemaining + 1),
  );
  let outBlock: Uint8Array;
  let outAddr: number;
  let tempOut = false;
  if (!host.outputScratchBusy && cap <= maxReusableScratch) {
    host.outputScratchBusy = true;
    outBlock = ensureOutputScratch(host, cap);
    outAddr = host.outputScratchAddr;
  } else {
    tempOut = true;
    outBlock = allocate(cap);
    outAddr = address(outBlock);
  }
  try {
    const inCap = inLength > maxStepOutput ? maxStepOutput : inLength;
    if (stream !== undefined) {
      runClassicStep(
        host,
        mode,
        stream,
        inputAddr,
        inCap,
        outAddr,
        cap,
        operation,
        dictBytes,
        level,
        strategy,
      );
    } else if (mode <= 9) {
      if (workspace === undefined) throw "compression workspace invariant";
      runBrotliStep(
        host,
        mode,
        state,
        workspace,
        wsAddr,
        inputAddr,
        inCap,
        outAddr,
        cap,
        operation,
      );
    } else {
      if (workspace === undefined) throw "compression workspace invariant";
      runZstdStep(
        host,
        mode,
        state,
        workspace,
        wsAddr,
        inputAddr,
        inCap,
        outAddr,
        cap,
        operation,
      );
    }
    let ended = host.stepEnd;
    if (ended && host.stepUsed < inLength) {
      if (
        member &&
        stream !== undefined &&
        (backing[totalOffset + host.stepUsed] ?? 0) !== 0
      ) {
        const resetStatus = inflateMode(mode)
          ? inflateReset(stream)
          : deflateReset(stream);
        if (resetStatus !== 0)
          throw zlibError(stream, resetStatus, "Reset failed");
        ended = false;
      } else if (mode === 11) {
        ended = false;
      }
    }
    const status = new DataView(bytes(flags).buffer);
    status.setUint32(0, host.stepUsed, true);
    status.setUint32(4, host.stepOutput, true);
    status.setUint32(8, ended ? 1 : 0, true);
    status.setUint32(12, host.stepMore ? 1 : 0, true);
    const out = new Uint8Array(host.stepOutput);
    if (host.stepOutput > 0) memcpy(out, outAddr, host.stepOutput);
    return adoptNodeBuffer(core, out);
  } finally {
    if (tempOut) release(outBlock);
    else host.outputScratchBusy = false;
    if (tempInput !== undefined) release(tempInput);
  }
}

// Header size for async step descriptor: 96 bytes
const stepHeaderSize = 96;

/** Submit an async bounded-chunk streaming write to the blocking helper pool.
 * Produces chunks of at most `chunkSize` bytes and invokes `onChunk(buffer)`
 * for each piece without concatenating, then invokes `onDone(errCode, errErrno,
 * errMsg, consumed, ended)`. Returns false if the blocking pool is inactive. */
export function codecStreamAsync(
  mode: number,
  state: number,
  storage: unknown,
  input: unknown,
  operation: number,
  chunkSize: number,
  limit: number,
  dictionary: unknown,
  level: number,
  strategy: number,
  member: boolean,
  onChunk: unknown,
  onDone: unknown,
): boolean {
  if (!hasBlockingJobs()) return false;
  const core = programRealmCore();
  const slice = resolveInputSlice(core, input);
  const resolved: InputSlice =
    slice !== undefined
      ? slice
      : {
          backing: bytes(input),
          offset: 0,
          length: bytes(input).length,
          shared: false,
        };
  const dataLen = resolved.length;
  const backing = resolved.backing;
  const sliceOffset = resolved.offset;
  const classicStorage = mode <= 7 ? bytes(storage) : undefined;
  const stateAddr =
    classicStorage !== undefined ? address(classicStorage) : state;
  const dictBytes = dictionary === undefined ? undefined : bytes(dictionary);
  const dictLen = dictBytes === undefined ? 0 : dictBytes.length;

  let pinnedInputAddr = 0;
  let needInputCopy = false;
  if (dataLen === 0) {
    pinnedInputAddr = ensureEmptyAddr(stateOf());
  } else if (!resolved.shared && stableBytes(backing)) {
    try {
      pinnedInputAddr = address(backing) + sliceOffset;
    } catch {
      pinnedInputAddr = 0;
    }
  }
  if (dataLen > 0 && pinnedInputAddr === 0) needInputCopy = true;

  const outOffset = stepHeaderSize;
  const dictOffset = outOffset + chunkSize;
  const inOffset = dictOffset + dictLen;
  const totalBytes = inOffset + (needInputCopy ? dataLen : 0);
  const payload = allocate(Math.max(stepHeaderSize, totalBytes));
  const payloadBase: number = address(payload);
  const outAddr = payloadBase + outOffset;
  const dictAddr = dictLen > 0 ? payloadBase + dictOffset : 0;
  const inputBaseAddr = needInputCopy
    ? payloadBase + inOffset
    : pinnedInputAddr;
  if (dictBytes !== undefined && dictLen > 0)
    payload.set(dictBytes, dictOffset);
  if (needInputCopy) {
    const src =
      sliceOffset === 0 && dataLen === backing.length
        ? backing
        : backing.subarray(sliceOffset, sliceOffset + dataLen);
    payload.set(src, inOffset);
  }

  let consumed = 0;
  let totalProduced = 0;
  let released = false;
  const cleanup = (): void => {
    if (!released) {
      released = true;
      release(payload);
    }
  };

  // Hold strong reference to `input`, `storage`, `dictionary` across async steps.
  const keepAliveInput = input;
  const keepAliveStorage = storage;
  const keepAliveDict = dictionary;

  function submitNextStep(): void {
    const remainingIn = dataLen - consumed;
    const inCap = remainingIn > maxStepOutput ? maxStepOutput : remainingIn;
    const remainingLimit = limit - totalProduced;
    let outCap = chunkSize;
    if (remainingLimit < maxStepOutput && outCap > remainingLimit + 1)
      outCap = remainingLimit + 1;
    if (outCap > maxStepOutput) outCap = maxStepOutput;
    if (outCap < 1) outCap = 1;

    writeU32(payload, 0, mode);
    writeI32(payload, 4, operation);
    writeI32(payload, 8, level);
    writeI32(payload, 12, strategy);
    writeU32(payload, 16, member ? 1 : 0);
    writeU32(payload, 20, inCap);
    writeU32(payload, 24, outCap);
    writeU32(payload, 28, dictLen);
    writeU64(payload, 32, stateAddr);
    writeU64(
      payload,
      40,
      dataLen === 0 ? inputBaseAddr : inputBaseAddr + consumed,
    );
    writeU64(payload, 48, outAddr);
    writeU64(payload, 56, dictAddr);
    writeU32(payload, 64, 0);
    writeU32(payload, 68, 0);
    writeU32(payload, 72, 0);
    writeU32(payload, 76, 0);
    writeU32(payload, 80, remainingIn);

    let ok = false;
    try {
      ok = submitRawBlockingJob("z:s:" + String(payloadBase), {
        onComplete(failed: boolean, result: string): void {
          void keepAliveInput;
          void keepAliveStorage;
          void keepAliveDict;
          if (failed) {
            cleanup();
            const first = result.indexOf("\0");
            const second = first >= 0 ? result.indexOf("\0", first + 1) : -1;
            const errCode = first >= 0 ? result.slice(0, first) : "Z_UNKNOWN";
            const errErrno =
              second > first ? Number(result.slice(first + 1, second)) : 0;
            const errMsg = second >= 0 ? result.slice(second + 1) : result;
            invokeJsCallback(onDone, [
              errCode,
              errErrno,
              errMsg,
              consumed,
              false,
            ]);
            return;
          }
          const used = readU32(payload, 64);
          const produced = readU32(payload, 68);
          let ended = readU32(payload, 72) !== 0;
          const more = readU32(payload, 76) !== 0;
          consumed += used;
          totalProduced += produced;
          if (totalProduced > limit) {
            cleanup();
            invokeJsCallback(onDone, [
              "ERR_BUFFER_TOO_LARGE",
              0,
              "Cannot create a Buffer larger than " + String(limit) + " bytes",
              consumed,
              ended,
            ]);
            return;
          }
          if (produced > 0) {
            const piece = new Uint8Array(produced);
            memcpy(piece, outAddr, produced);
            try {
              invokeJsCallback(onChunk, [
                adoptNodeBuffer(programRealmCore(), piece),
              ]);
            } catch (err) {
              cleanup();
              throw err;
            }
          }
          if (
            !ended &&
            (more || consumed < dataLen) &&
            !(used === 0 && produced === 0)
          ) {
            submitNextStep();
            return;
          }
          cleanup();
          invokeJsCallback(onDone, ["", 0, "", consumed, ended]);
        },
        onAbort(): void {
          cleanup();
        },
      });
    } finally {
      if (!ok) cleanup();
    }
  }

  submitNextStep();
  return true;
}

// Header size for async one-shot descriptor: 112 bytes
const oneShotHeaderSize = 112;

/** Submit a full one-shot async compression/decompression job to the blocking
 * helper pool. Returns false if the blocking pool is not initialized. */
export function oneShotAsync(
  mode: number,
  state: number,
  storage: unknown,
  input: unknown,
  window: number,
  level: number,
  memory: number,
  strategy: number,
  finishFlush: number,
  chunkSize: number,
  limit: number,
  dictionary: unknown,
  rejectGarbageAfterEnd: boolean,
  hasPreopened: boolean,
  callback: unknown,
): boolean {
  if (!hasBlockingJobs()) return false;
  const core = programRealmCore();
  const slice = resolveInputSlice(core, input);
  const resolved: InputSlice =
    slice !== undefined
      ? slice
      : {
          backing: bytes(input),
          offset: 0,
          length: bytes(input).length,
          shared: false,
        };
  const dataLen = resolved.length;
  const backing = resolved.backing;
  const sliceOffset = resolved.offset;
  const classicStorage = hasPreopened && mode <= 7 ? bytes(storage) : undefined;
  const stateAddr =
    classicStorage !== undefined
      ? address(classicStorage)
      : hasPreopened
        ? state
        : 0;
  let dictBytes: Uint8Array | undefined = undefined;
  if (dictionary !== undefined) {
    const dictSlice = resolveInputSlice(core, dictionary);
    if (dictSlice === undefined) dictBytes = bytes(dictionary);
    else
      dictBytes =
        dictSlice.offset === 0 && dictSlice.length === dictSlice.backing.length
          ? dictSlice.backing
          : dictSlice.backing.subarray(
              dictSlice.offset,
              dictSlice.offset + dictSlice.length,
            );
  }
  const dictLen = dictBytes === undefined ? 0 : dictBytes.length;

  let pinnedInputAddr = 0;
  let needInputCopy = false;
  if (dataLen === 0) {
    pinnedInputAddr = ensureEmptyAddr(stateOf());
  } else if (!resolved.shared && stableBytes(backing)) {
    try {
      pinnedInputAddr = address(backing) + sliceOffset;
    } catch {
      pinnedInputAddr = 0;
    }
  }
  if (dataLen > 0 && pinnedInputAddr === 0) needInputCopy = true;

  const dictOffset = oneShotHeaderSize;
  const inOffset = dictOffset + dictLen;
  const totalBytes = inOffset + (needInputCopy ? dataLen : 0);
  const payload = allocate(Math.max(oneShotHeaderSize, totalBytes));
  const payloadBase: number = address(payload);
  const dictAddr = dictLen > 0 ? payloadBase + dictOffset : 0;
  const inputBaseAddr = needInputCopy
    ? payloadBase + inOffset
    : pinnedInputAddr;
  if (dictBytes !== undefined && dictLen > 0)
    payload.set(dictBytes, dictOffset);
  if (needInputCopy) {
    const src =
      sliceOffset === 0 && dataLen === backing.length
        ? backing
        : backing.subarray(sliceOffset, sliceOffset + dataLen);
    payload.set(src, inOffset);
  }

  writeU32(payload, 0, mode);
  writeI32(payload, 4, window);
  writeI32(payload, 8, level);
  writeI32(payload, 12, memory);
  writeI32(payload, 16, strategy);
  writeI32(payload, 20, finishFlush);
  writeU32(payload, 24, chunkSize);
  writeU32(payload, 28, dataLen);
  writeU32(payload, 32, dictLen);
  writeU32(
    payload,
    36,
    (rejectGarbageAfterEnd ? 1 : 0) | (hasPreopened ? 2 : 0),
  );
  writeU64(payload, 40, limit);
  writeU64(payload, 48, stateAddr);
  writeU64(payload, 56, inputBaseAddr);
  writeU64(payload, 64, dictAddr);
  // Output fields: [72..79] outAddr, [80..87] outMapped, [88..95] outLen, [96..103] consumed
  writeU64(payload, 72, 0);
  writeU64(payload, 80, 0);
  writeU64(payload, 88, 0);
  writeU64(payload, 96, 0);

  const keepAliveInput = input;
  const keepAliveStorage = storage;
  const keepAliveDict = dictionary;

  let submitted = false;
  try {
    submitted = submitRawBlockingJob("z:o:" + String(payloadBase), {
      onComplete(failed: boolean, result: string): void {
        void keepAliveInput;
        void keepAliveStorage;
        void keepAliveDict;
        const outAddr = readU64(payload, 72);
        const outMapped = readU64(payload, 80);
        const outLen = readU64(payload, 88);
        const consumed = readU64(payload, 96);
        try {
          if (failed) {
            if (outAddr !== 0 && outMapped > 0) munmap(outAddr, outMapped);
            const first = result.indexOf("\0");
            const second = first >= 0 ? result.indexOf("\0", first + 1) : -1;
            const errCode = first >= 0 ? result.slice(0, first) : "Z_UNKNOWN";
            const errErrno =
              second > first ? Number(result.slice(first + 1, second)) : 0;
            const errMsg = second >= 0 ? result.slice(second + 1) : result;
            invokeJsCallback(callback, [
              errCode,
              errErrno,
              errMsg,
              undefined,
              consumed,
            ]);
            return;
          }
          const output = new Uint8Array(outLen);
          if (outLen > 0 && outAddr !== 0) memcpy(output, outAddr, outLen);
          if (outAddr !== 0 && outMapped > 0) munmap(outAddr, outMapped);
          invokeJsCallback(callback, [
            "",
            0,
            "",
            adoptNodeBuffer(programRealmCore(), output),
            consumed,
          ]);
        } finally {
          release(payload);
        }
      },
      onAbort(): void {
        const outAddr = readU64(payload, 72);
        const outMapped = readU64(payload, 80);
        if (outAddr !== 0 && outMapped > 0) munmap(outAddr, outMapped);
        release(payload);
      },
    });
    return submitted;
  } finally {
    if (!submitted) release(payload);
  }
}

function performStepJob(base: number): string {
  const header = bytesAt(base, stepHeaderSize);
  const mode = readU32(header, 0);
  const operation = readI32(header, 4);
  const level = readI32(header, 8);
  const strategy = readI32(header, 12);
  const member = readU32(header, 16) !== 0;
  const inCap = readU32(header, 20);
  const outCap = readU32(header, 24);
  const dictLen = readU32(header, 28);
  const stateAddr = readU64(header, 32);
  const inAddr = readU64(header, 40);
  const outAddr = readU64(header, 48);
  const dictAddr = readU64(header, 56);
  const totalRemainingIn = readU32(header, 80);

  ensureModeLibrary(mode);
  const host = stateOf();
  const dictBytes =
    dictLen > 0 && dictAddr !== 0 ? bytesAt(dictAddr, dictLen) : undefined;

  try {
    if (mode <= 7) {
      const stream = z_stream.view(bytesAt(stateAddr, z_stream.size));
      runClassicStep(
        host,
        mode,
        stream,
        inAddr,
        inCap,
        outAddr,
        outCap,
        operation,
        dictBytes,
        level,
        strategy,
      );
      let ended = host.stepEnd;
      if (ended && host.stepUsed < totalRemainingIn && member) {
        const nextByte = bytesAt(inAddr + host.stepUsed, 1)[0] ?? 0;
        if (nextByte !== 0) {
          const resetStatus = inflateMode(mode)
            ? inflateReset(stream)
            : deflateReset(stream);
          if (resetStatus !== 0)
            throw zlibError(stream, resetStatus, "Reset failed");
          ended = false;
        }
      }
      writeU32(header, 64, host.stepUsed);
      writeU32(header, 68, host.stepOutput);
      writeU32(header, 72, ended ? 1 : 0);
      writeU32(header, 76, host.stepMore ? 1 : 0);
      return "";
    }
    const workspace = ensureWorkspace(host);
    const wsAddr = host.workspaceAddr;
    if (mode <= 9) {
      runBrotliStep(
        host,
        mode,
        stateAddr,
        workspace,
        wsAddr,
        inAddr,
        inCap,
        outAddr,
        outCap,
        operation,
      );
    } else {
      runZstdStep(
        host,
        mode,
        stateAddr,
        workspace,
        wsAddr,
        inAddr,
        inCap,
        outAddr,
        outCap,
        operation,
      );
    }
    let ended = host.stepEnd;
    if (ended && host.stepUsed < totalRemainingIn && mode === 11) {
      ended = false;
    }
    writeU32(header, 64, host.stepUsed);
    writeU32(header, 68, host.stepOutput);
    writeU32(header, 72, ended ? 1 : 0);
    writeU32(header, 76, host.stepMore ? 1 : 0);
    return "";
  } catch (error) {
    throw formatWorkerError(error);
  }
}

function performOneShotJob(base: number): string {
  const header = bytesAt(base, oneShotHeaderSize);
  const mode = readU32(header, 0);
  const window = readI32(header, 4);
  const level = readI32(header, 8);
  const memory = readI32(header, 12);
  const strategy = readI32(header, 16);
  const finishFlush = readI32(header, 20);
  const chunkSize = readU32(header, 24);
  const dataLen = readU32(header, 28);
  const dictLen = readU32(header, 32);
  const flags = readU32(header, 36);
  const rejectGarbageAfterEnd = (flags & 1) !== 0;
  const hasPreopened = (flags & 2) !== 0;
  const limit = readU64(header, 40);
  const preopenedAddr = readU64(header, 48);
  const inAddr = readU64(header, 56);
  const dictAddr = readU64(header, 64);

  ensureModeLibrary(mode);
  const host = stateOf();
  const dictBytes =
    dictLen > 0 && dictAddr !== 0 ? bytesAt(dictAddr, dictLen) : undefined;
  const hasDict = dictBytes !== undefined;

  let classicBlock: Uint8Array | undefined = undefined;
  let reusable = false;
  let modernState = 0;
  let ownsModern = false;
  let outAddr = 0;
  let outMapped = 0;

  try {
    let stream: View<z_stream> | undefined = undefined;
    if (mode <= 7) {
      if (hasPreopened) {
        stream = z_stream.view(bytesAt(preopenedAddr, z_stream.size));
      } else {
        classicBlock = hasDict
          ? initClassicBlock(mode, window, level, memory, strategy)
          : acquireCachedClassic(host, mode, window, level, memory, strategy);
        reusable = !hasDict;
        stream = z_stream.view(classicBlock);
        if (
          dictBytes !== undefined &&
          (mode === 1 || mode === 5 || mode === 6)
        ) {
          const installed = inflateMode(mode)
            ? inflateSetDictionary(stream, dictBytes, dictBytes.length)
            : deflateSetDictionary(stream, dictBytes, dictBytes.length);
          if (installed !== 0)
            throw zlibError(stream, installed, "Bad dictionary");
        }
      }
    } else if (hasPreopened) {
      modernState = preopenedAddr;
    } else {
      modernState = openCodec(mode);
      ownsModern = true;
    }

    const firstByte = dataLen > 0 ? (bytesAt(inAddr, 1)[0] ?? 0) : 0;
    const member =
      mode === 4 || (mode === 7 && dataLen > 0 && firstByte === 31);
    const workspace = mode > 7 ? ensureWorkspace(host) : undefined;
    const wsAddr = mode > 7 ? host.workspaceAddr : 0;

    const initialCap = Math.max(initialOutputScratch, chunkSize);
    const mapped = rawMap(initialCap);
    outAddr = mapped.addr;
    outMapped = mapped.mapped;

    let consumed = 0;
    let total = 0;
    let ended = false;

    for (;;) {
      let availOut = outMapped - total;
      if (availOut === 0) {
        const nextSize = outMapped * 2;
        const nextMap = rawMap(nextSize);
        if (total > 0)
          memcpy$into(nextMap.addr, bytesAt(outAddr, total), total);
        munmap(outAddr, outMapped);
        outAddr = nextMap.addr;
        outMapped = nextMap.mapped;
        availOut = outMapped - total;
      }
      const remainingLimit = limit - total;
      let stepCap = availOut;
      if (remainingLimit < maxStepOutput && stepCap > remainingLimit + 1)
        stepCap = remainingLimit + 1;
      if (stepCap > maxStepOutput) stepCap = maxStepOutput;
      if (stepCap < 1) stepCap = 1;

      const remainingIn = dataLen - consumed;
      const inCap = remainingIn > maxStepOutput ? maxStepOutput : remainingIn;
      if (stream !== undefined) {
        runClassicStep(
          host,
          mode,
          stream,
          inAddr + consumed,
          inCap,
          outAddr + total,
          stepCap,
          finishFlush,
          dictBytes,
          level,
          strategy,
        );
      } else if (mode <= 9) {
        if (workspace === undefined) throw "compression workspace invariant";
        runBrotliStep(
          host,
          mode,
          modernState,
          workspace,
          wsAddr,
          inAddr + consumed,
          inCap,
          outAddr + total,
          stepCap,
          finishFlush,
        );
      } else {
        if (workspace === undefined) throw "compression workspace invariant";
        runZstdStep(
          host,
          mode,
          modernState,
          workspace,
          wsAddr,
          inAddr + consumed,
          inCap,
          outAddr + total,
          stepCap,
          finishFlush,
        );
      }
      consumed += host.stepUsed;
      total += host.stepOutput;
      if (total > limit)
        throw (
          "ERR_BUFFER_TOO_LARGE\x000\x00Cannot create a Buffer larger than " +
          String(limit) +
          " bytes"
        );
      ended = host.stepEnd;
      if (ended && consumed < dataLen) {
        if (member && stream !== undefined) {
          const nextByte = bytesAt(inAddr + consumed, 1)[0] ?? 0;
          if (nextByte !== 0) {
            const resetStatus = inflateMode(mode)
              ? inflateReset(stream)
              : deflateReset(stream);
            if (resetStatus !== 0)
              throw zlibError(stream, resetStatus, "Reset failed");
            ended = false;
            continue;
          }
        }
        if (mode === 11) continue;
      }
      if (
        ended ||
        (!host.stepMore && consumed === dataLen) ||
        (host.stepUsed === 0 && host.stepOutput === 0)
      )
        break;
    }

    if (ended && consumed < dataLen && rejectGarbageAfterEnd)
      throw "Z_DATA_ERROR\0-3\0Trailing garbage after compressed stream";
    if (!ended && finishFlush === (mode <= 7 ? 4 : 2))
      throw "Z_BUF_ERROR\0-5\0unexpected end of file";

    writeU64(header, 72, outAddr);
    writeU64(header, 80, outMapped);
    writeU64(header, 88, total);
    writeU64(header, 96, consumed);
    // Ownership of (outAddr, outMapped) transfers to owner isolate on success.
    outAddr = 0;
    outMapped = 0;
    return "";
  } catch (error) {
    reusable = false;
    if (outAddr !== 0 && outMapped > 0) {
      munmap(outAddr, outMapped);
      outAddr = 0;
      outMapped = 0;
    }
    throw formatWorkerError(error);
  } finally {
    if (classicBlock !== undefined) {
      if (reusable)
        returnCachedClassic(
          host,
          mode,
          window,
          level,
          memory,
          strategy,
          classicBlock,
        );
      else disposeClassicBlock(mode, classicBlock);
    }
    if (ownsModern && modernState !== 0)
      closeCodec(mode, modernState, undefined);
  }
}

/** Blocking-pool dispatcher for `z:` jobs. */
export function performCompressionJob(request: string): string {
  if (request.startsWith("s:")) return performStepJob(Number(request.slice(2)));
  if (request.startsWith("o:"))
    return performOneShotJob(Number(request.slice(2)));
  throw "Z_UNKNOWN\x000\x00Unknown compression job";
}
