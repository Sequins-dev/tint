import {
  ERR_clear_error,
  EVP_get_cipherbyname,
  EVP_CIPHER_CTX_new,
  EVP_CIPHER_CTX_free,
  EVP_CIPHER_get_key_length,
  EVP_CIPHER_get_iv_length,
  EVP_CipherInit_ex2,
  EVP_CipherUpdate,
  EVP_CipherUpdate$aad,
  EVP_CipherFinal_ex,
  EVP_CIPHER_CTX_ctrl,
  EVP_CIPHER_CTX_ctrl$null,
  EVP_CIPHER_CTX_set_padding,
  BIO_new_mem_buf,
  BIO_free,
  PEM_read_bio_PrivateKey,
  PEM_read_bio_PUBKEY,
  EVP_PKEY_free,
  EVP_PKEY_get_size,
  EVP_get_digestbyname,
  PKCS5_PBKDF2_HMAC,
  RAND_bytes_ex,
} from "tint:c/openssl3";
import { allocate, release, address } from "tint:ffi";
import { memcpy$into } from "tint:c/memory";
import { asciiEndOfText, copyLatin1 } from "@tint/foundation/text/latin1";
import {
  createUTF8Decoder,
  decodeUTF8,
  encodeUTF8,
} from "@tint/foundation/text/text-encoding";
import { writeUTF8Bytes } from "@tint/foundation/text/utf8";
import { byteStorageData } from "@tint/js-runtime/bytes";
import {
  adoptArrayBuffer,
  builtinProperty,
  callObjectValue,
  createArrayFromList,
  createCodedRuntimeError,
  createDataProperty,
  createRuntimeError,
  exoticSlots,
  getProperty,
  isArrayValue,
  isCallableObject,
  programRealmCore,
  projectArrayBufferViewRange,
  typedArrayElementWidth,
  viewObjectValue,
  type OrdinaryObject,
  type ProgramRealmCore,
  type ScriptPropertyKey,
} from "@tint/js-runtime/objects";
import { createWeakSlot, weakSlotKey } from "../intrinsics/weak.ts";
import {
  bufferBytes,
  bufferEncoding,
  bufferText,
  type NodeBufferEncoding,
} from "./buffer-codecs.ts";
import { adoptNodeBuffer } from "./buffer.ts";
import {
  createEcdhKey,
  curveToJwkCrv,
  deriveHkdfBytes,
  derivePublicPkey,
  deriveScryptBytes,
  derToIeeeP1363,
  digestName,
  digestSignWithOptions,
  digestSize,
  digestVerifyWithOptions,
  disposeAddress,
  ecCurveCoordSize,
  ecdhComputeSecret,
  ecdhGenerateKeys,
  ecdhGetPrivateKey,
  ecdhGetPublicKey,
  ecdhSetPrivateKey,
  ecOrderByteLength,
  EVP_PKEY_DH,
  EVP_PKEY_DSA,
  EVP_PKEY_EC,
  EVP_PKEY_ED25519,
  EVP_PKEY_ED448,
  EVP_PKEY_RSA,
  EVP_PKEY_RSA_PSS,
  EVP_PKEY_X25519,
  EVP_PKEY_X448,
  exportPrivateKeyDer,
  exportPrivateKeyPem,
  exportPublicKeyDer,
  exportPublicKeyPem,
  fetchDigest,
  generateEvpKeyPair,
  ieeeP1363ToDer,
  importEcJwk,
  importOkpJwk,
  importRsaJwk,
  loadPrivateKeyDer,
  loadPrivateKeyPem,
  loadPublicKeyDer,
  loadPublicKeyPem,
  oneShotSign,
  oneShotVerify,
  pkeyBaseId,
  pkeyBits,
  pkeyDeriveSecret,
  pkeyEquals,
  pkeyGetBnBytes,
  pkeyGetIntParam,
  pkeyGetRawPrivate,
  pkeyGetRawPublic,
  pkeyGetUtf8Param,
  pkeyPrivateDecrypt,
  pkeyPublicEncrypt,
  readOpenSSLError,
  readPublicKeyFallback,
  resetBio,
  signFinal,
  systemOpenSSL,
  timingSafeCompare,
  verifyFinal,
  type OpenSSL,
} from "./openssl.ts";
import {
  consumeLastCryptoError,
  copyDigest,
  digestFinished,
  finishDigestAs,
  freeDigest,
  openDigestWithOptions,
  randomBytes as nativeRandom,
  recycleDigest,
  resolveDigest,
  trackDigest,
  updateDigest,
  type DigestLifetime,
} from "./crypto.ts";
import {
  hasBlockingJobs,
  submitHkdfJob,
  submitKeygenJob,
  submitPbkdf2Job,
  submitRandomBytesJob,
  submitScryptJob,
} from "./crypto-jobs.ts";

type RealmObject = OrdinaryObject<ScriptPropertyKey, unknown>;

const emptyBytes = new Uint8Array(0);
const keyScratch = new Uint8Array(4096);
const cipherOutScratch = new Uint8Array(4096 + 64);
const cipherOutLen = new Uint8Array(4);
const cipherOutLenView = new DataView(cipherOutLen.buffer);
const signatureOutLen = new Uint8Array(4);
const signatureOutLenView = new DataView(signatureOutLen.buffer);

let cipherParamBlock: Uint8Array | undefined = undefined;
let cipherParamBase = 0;
let recentCipherName: string | undefined = undefined;
let recentCipher = 0;

/** Tracked native EVP_CIPHER_CTX lifetime so abandoned ciphers are swept and
 * freed on GC as well as at isolate exit. */
export interface CipherLifetime {
  address: number;
  owner: unknown;
}

let cipherLifetimes: CipherLifetime[] = [];
let cipherSweepAt = 256;
let pendingCipher: CipherLifetime | undefined = undefined;
let pendingCipherOwner: unknown = undefined;

function settlePendingCipher(): void {
  const lifetime = pendingCipher;
  if (lifetime === undefined) return;
  const owner = pendingCipherOwner;
  pendingCipher = undefined;
  pendingCipherOwner = undefined;
  if (lifetime.address === 0) return;
  lifetime.owner = createWeakSlot(owner, undefined, false);
  const last = cipherLifetimes.length - 1;
  const previous = last < 0 ? undefined : cipherLifetimes[last];
  if (previous !== undefined && previous.address === 0)
    cipherLifetimes[last] = lifetime;
  else cipherLifetimes.push(lifetime);
}

function sweepCiphers(force: boolean = false): void {
  if (!force && cipherLifetimes.length < cipherSweepAt) return;
  const live: CipherLifetime[] = [];
  for (const lifetime of cipherLifetimes) {
    if (lifetime === undefined) throw "cipher lifetime invariant";
    if (lifetime.address === 0) continue;
    if (weakSlotKey(lifetime.owner) === undefined) {
      EVP_CIPHER_CTX_free(lifetime.address);
      lifetime.address = 0;
    } else live.push(lifetime);
  }
  cipherLifetimes = live;
  cipherSweepAt = Math.max(256, live.length * 2);
}

function trackCipher(lifetime: CipherLifetime, owner: unknown): void {
  settlePendingCipher();
  pendingCipher = lifetime;
  pendingCipherOwner = owner;
}

export function closeCipherContexts(): void {
  const pending = pendingCipher;
  pendingCipher = undefined;
  pendingCipherOwner = undefined;
  if (pending !== undefined && pending.address !== 0) {
    EVP_CIPHER_CTX_free(pending.address);
    pending.address = 0;
  }
  for (const lifetime of cipherLifetimes) {
    if (lifetime === undefined) throw "cipher lifetime invariant";
    if (lifetime.address === 0) continue;
    EVP_CIPHER_CTX_free(lifetime.address);
    lifetime.address = 0;
  }
  cipherLifetimes = [];
  cipherSweepAt = 256;
  closePKeyContexts();
  closeEcdhContexts();
}

export interface PKeyLifetime {
  address: number;
  owner: unknown;
}

let pkeyLifetimes: PKeyLifetime[] = [];
let pkeySweepAt = 256;

function sweepPKeys(force: boolean = false): void {
  if (!force && pkeyLifetimes.length < pkeySweepAt) return;
  const live: PKeyLifetime[] = [];
  for (const lifetime of pkeyLifetimes) {
    if (lifetime === undefined || lifetime.address === 0) continue;
    if (
      lifetime.owner !== undefined &&
      weakSlotKey(lifetime.owner) === undefined
    ) {
      EVP_PKEY_free(lifetime.address);
      lifetime.address = 0;
    } else live.push(lifetime);
  }
  pkeyLifetimes = live;
  pkeySweepAt = Math.max(256, live.length * 2);
}

function trackPKey(addr: number, owner: unknown): PKeyLifetime {
  sweepPKeys();
  const lifetime: PKeyLifetime = {
    address: addr,
    owner:
      owner === undefined ? undefined : createWeakSlot(owner, undefined, false),
  };
  pkeyLifetimes.push(lifetime);
  return lifetime;
}

export function attachPKeyOwner(state: PKeyLifetime, owner: unknown): void {
  state.owner = createWeakSlot(owner, undefined, false);
}

function closePKeyContexts(): void {
  for (const lifetime of pkeyLifetimes) {
    if (lifetime !== undefined && lifetime.address !== 0) {
      EVP_PKEY_free(lifetime.address);
      lifetime.address = 0;
    }
  }
  pkeyLifetimes = [];
  pkeySweepAt = 256;
}

export interface EcdhLifetime {
  address: number;
  owner: unknown;
}

let ecdhLifetimes: EcdhLifetime[] = [];
let ecdhSweepAt = 256;

function sweepEcdh(force: boolean = false): void {
  if (!force && ecdhLifetimes.length < ecdhSweepAt) return;
  const ffi = systemOpenSSL();
  const live: EcdhLifetime[] = [];
  for (const lifetime of ecdhLifetimes) {
    if (lifetime === undefined || lifetime.address === 0) continue;
    if (
      lifetime.owner !== undefined &&
      weakSlotKey(lifetime.owner) === undefined
    ) {
      disposeAddress(ffi.ecKeyFree, lifetime.address);
      lifetime.address = 0;
    } else live.push(lifetime);
  }
  ecdhLifetimes = live;
  ecdhSweepAt = Math.max(256, live.length * 2);
}

function trackEcdh(addr: number, owner: unknown): EcdhLifetime {
  sweepEcdh();
  const lifetime: EcdhLifetime = {
    address: addr,
    owner:
      owner === undefined ? undefined : createWeakSlot(owner, undefined, false),
  };
  ecdhLifetimes.push(lifetime);
  return lifetime;
}

function closeEcdhContexts(): void {
  if (ecdhLifetimes.length === 0) return;
  const ffi = systemOpenSSL();
  for (const lifetime of ecdhLifetimes) {
    if (lifetime !== undefined && lifetime.address !== 0) {
      disposeAddress(ffi.ecKeyFree, lifetime.address);
      lifetime.address = 0;
    }
  }
  ecdhLifetimes = [];
  ecdhSweepAt = 256;
}

export function liveCipherContextCount(): number {
  settlePendingCipher();
  sweepCiphers(true);
  let count = 0;
  for (const lifetime of cipherLifetimes) {
    if (lifetime !== undefined && lifetime.address !== 0) count++;
  }
  return count;
}

function throwKindError(
  kind: "error" | "type" | "range",
  message: string,
  code: string,
): never {
  const core = programRealmCore();
  throw createCodedRuntimeError(
    core.realm,
    core.hooks,
    kind,
    message,
    code,
    undefined,
    kind === "range" && code === "ERR_OUT_OF_RANGE",
  );
}

function typeError(message: string, code: string): never {
  return throwKindError("type", message, code);
}

function rangeError(message: string, code: string): never {
  return throwKindError("range", message, code);
}

function plainCodedError(message: string, code: string): never {
  return throwKindError("error", message, code);
}

function buildOpenSSLRealmError(
  core: ProgramRealmCore,
  message: string,
  code: string,
  library: string | undefined,
  reason: string | undefined,
): RealmObject {
  const error = createRuntimeError(core.realm, "error");
  builtinProperty(error, "message", message, true, true, core.hooks);
  if (library !== undefined)
    createDataProperty<ScriptPropertyKey, unknown>(
      error,
      "library",
      library,
      core.hooks,
    );
  if (reason !== undefined)
    createDataProperty<ScriptPropertyKey, unknown>(
      error,
      "reason",
      reason,
      core.hooks,
    );
  createDataProperty<ScriptPropertyKey, unknown>(
    error,
    "code",
    code,
    core.hooks,
  );
  return error;
}

function throwOpenSSLError(
  fallbackMessage: string,
  fallbackCode: string,
  fallbackLib?: string,
  fallbackReason?: string,
): never {
  const core = programRealmCore();
  const info = readOpenSSLError(systemOpenSSL());
  if (info !== undefined) {
    throw buildOpenSSLRealmError(
      core,
      info.message,
      info.code,
      info.library,
      info.reason,
    );
  }
  ERR_clear_error();
  throw buildOpenSSLRealmError(
    core,
    fallbackMessage,
    fallbackCode,
    fallbackLib,
    fallbackReason,
  );
}

function describeReceivedValue(core: ProgramRealmCore, value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return "type string ('" + value + "')";
  if (typeof value === "number") return "type number (" + String(value) + ")";
  if (typeof value === "boolean")
    return value ? "type boolean (true)" : "type boolean (false)";
  if (typeof value === "bigint") return "type bigint (" + String(value) + "n)";
  if (typeof value === "symbol") return "type symbol (" + String(value) + ")";
  const view = viewObjectValue(value, core.object);
  if (view !== undefined) {
    if (isCallableObject<ScriptPropertyKey, unknown>(view)) {
      const name = getProperty<ScriptPropertyKey, unknown>(
        view,
        "name",
        view,
        core.hooks,
      );
      return typeof name === "string" && name.length > 0
        ? "[function " + name + "]"
        : "type function";
    }
    if (isArrayValue(value, core.realm)) return "an instance of Array";
    const slots = exoticSlots(view);
    if (slots.internalArrayBufferData !== undefined)
      return "an instance of ArrayBuffer";
    if (slots.internalSharedArrayBufferData !== undefined)
      return "an instance of SharedArrayBuffer";
    if (slots.internalDataViewData !== undefined)
      return "an instance of DataView";
    const ctor = getProperty<ScriptPropertyKey, unknown>(
      view,
      "constructor",
      view,
      core.hooks,
    );
    const ctorObj = viewObjectValue(ctor, core.object);
    if (ctorObj !== undefined) {
      const ctorName = getProperty<ScriptPropertyKey, unknown>(
        ctorObj,
        "name",
        ctorObj,
        core.hooks,
      );
      if (typeof ctorName === "string" && ctorName.length > 0)
        return "an instance of " + ctorName;
    }
  }
  return "an instance of Object";
}

function invalidArgType(
  core: ProgramRealmCore,
  argument: string,
  expected: string,
  value: unknown,
): never {
  return typeError(
    'The "' +
      argument +
      '" argument must be ' +
      expected +
      ". Received " +
      describeReceivedValue(core, value),
    "ERR_INVALID_ARG_TYPE",
  );
}

function invokeRealmCallback(
  callback: unknown,
  args: readonly unknown[],
): void {
  const core = programRealmCore();
  const called = callObjectValue(callback, undefined, args, core.object);
  if (called.error !== "none") throw called.value;
}

function adaptCryptoFailure(error: unknown): never {
  const last = consumeLastCryptoError();
  if (last !== undefined) {
    const code = last.code;
    const message = last.message;
    const core = programRealmCore();
    if (code === "ERR_CRYPTO_INVALID_DIGEST")
      typeError(message, "ERR_CRYPTO_INVALID_DIGEST");
    if (code === "ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH")
      throw buildOpenSSLRealmError(
        core,
        message,
        code,
        "digital envelope routines",
        "not XOF or invalid length",
      );
    if (code === "ERR_OSSL_EVP_UNSUPPORTED")
      throw buildOpenSSLRealmError(
        core,
        message,
        code,
        "digital envelope routines",
        "unsupported",
      );
    if (code === "ERR_CRYPTO_HASH_FINALIZED")
      plainCodedError(message, "ERR_CRYPTO_HASH_FINALIZED");
    if (code === "ERR_OUT_OF_RANGE") rangeError(message, "ERR_OUT_OF_RANGE");
    if (code === "ERR_INVALID_ARG_VALUE")
      typeError(message, "ERR_INVALID_ARG_VALUE");
  }
  throw error;
}

function typedArrayBytes(object: RealmObject): Uint8Array | undefined {
  const exotic = object.internalRareSlots?.internalExoticSlots;
  const data = exotic === undefined ? undefined : exotic.internalTypedArrayData;
  if (data === undefined) return undefined;
  const storage = data.storage;
  const length = data.length;
  if (storage.kind !== "ordinary" || length === undefined) return undefined;
  const raw = storage.data;
  if (raw === undefined) return undefined;
  const start = data.byteOffset;
  const kind = data.kind;
  const width =
    kind === "Uint8" || kind === "Uint8Clamped" || kind === "Int8"
      ? 1
      : typedArrayElementWidth(kind);
  const end = start + length * width;
  if (end > raw.length) return undefined;
  return start === 0 && end === raw.length ? raw : raw.subarray(start, end);
}

function borrowInput(
  value: unknown,
  allowArrayBuffer: boolean,
  argName: string = "data",
): string | Uint8Array {
  if (typeof value === "string") return value;
  const core = programRealmCore();
  const view = viewObjectValue(value, core.object);
  if (view !== undefined) {
    const direct = typedArrayBytes(view);
    if (direct !== undefined) return direct;
    const range = projectArrayBufferViewRange(view);
    if (range !== undefined) {
      const raw = range.bytes;
      if (raw !== undefined) {
        if (range.byteOffset === 0 && range.byteLength === raw.length)
          return raw;
        return raw.subarray(
          range.byteOffset,
          range.byteOffset + range.byteLength,
        );
      }
    }
    if (allowArrayBuffer) {
      const storage = exoticSlots(view).internalArrayBufferData;
      if (storage !== undefined) {
        const raw = byteStorageData(storage);
        if (raw !== undefined) return raw;
      }
    }
  }
  const expected = allowArrayBuffer
    ? "of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView"
    : "of type string or an instance of Buffer, TypedArray, or DataView";
  return invalidArgType(core, argName, expected, value);
}

interface ByteSlice {
  readonly bytes: Uint8Array;
  readonly length: number;
}

/** Encode a string into the shared scratch buffer when it fits, avoiding a
 * transient allocation for synchronous OpenSSL calls. */
function encodeStringWindow(
  value: string,
  encoding: string | undefined,
  scratch: Uint8Array,
): ByteSlice {
  const name: NodeBufferEncoding =
    encoding === undefined || encoding === "utf8"
      ? "utf8"
      : (bufferEncoding(encoding) ?? "utf8");
  if (name === "utf8") {
    const length = value.length;
    if (length === 0) return { bytes: emptyBytes, length: 0 };
    if (
      length <= scratch.length &&
      asciiEndOfText(value, 0, length) === length
    ) {
      copyLatin1(value, 0, length, scratch, 0);
      return { bytes: scratch, length };
    }
    if (length * 3 <= scratch.length) {
      const written = writeUTF8Bytes(value, 0, length, scratch, 0);
      return { bytes: scratch, length: written };
    }
    const encoded = encodeUTF8(value);
    return { bytes: encoded, length: encoded.length };
  }
  const decoded = bufferBytes(value, name);
  return { bytes: decoded, length: decoded.length };
}

function borrowByteSlice(
  value: unknown,
  encoding: string | undefined,
  allowArrayBuffer: boolean,
  scratch: Uint8Array,
  argName: string = "data",
): ByteSlice {
  const input = borrowInput(value, allowArrayBuffer, argName);
  if (typeof input === "string")
    return encodeStringWindow(input, encoding, scratch);
  return { bytes: input, length: input.length };
}

function copyToBytes(
  value: unknown,
  allowArrayBuffer: boolean,
  argName: string,
): Uint8Array {
  const input = borrowInput(value, allowArrayBuffer, argName);
  if (typeof input === "string") return encodeUTF8(input);
  return input;
}

function borrowWritableBuffer(
  value: unknown,
  argName: string,
  allowArrayBuffer: boolean,
): Uint8Array {
  const core = programRealmCore();
  const view = viewObjectValue(value, core.object);
  if (view !== undefined) {
    const direct = typedArrayBytes(view);
    if (direct !== undefined) return direct;
    const range = projectArrayBufferViewRange(view);
    if (range !== undefined) {
      const raw = range.bytes;
      if (raw !== undefined) {
        return range.byteOffset === 0 && range.byteLength === raw.length
          ? raw
          : raw.subarray(range.byteOffset, range.byteOffset + range.byteLength);
      }
    }
    if (allowArrayBuffer) {
      const storage = exoticSlots(view).internalArrayBufferData;
      if (storage !== undefined) {
        const raw = byteStorageData(storage);
        if (raw !== undefined) return raw;
      }
    }
  }
  return invalidArgType(
    core,
    argName,
    allowArrayBuffer
      ? "an instance of ArrayBuffer or ArrayBufferView"
      : "an instance of ArrayBuffer, Buffer, TypedArray, or DataView",
    value,
  );
}

function formatBufferOutput(
  raw: Uint8Array,
  outputEncoding: string | undefined,
): unknown {
  if (outputEncoding !== undefined && outputEncoding !== "buffer") {
    const enc = bufferEncoding(outputEncoding);
    if (enc === undefined)
      typeError("Unknown encoding: " + outputEncoding, "ERR_UNKNOWN_ENCODING");
    return bufferText(raw, enc);
  }
  return adoptNodeBuffer(programRealmCore(), raw);
}

export function randomBytes(length: number): unknown {
  return adoptNodeBuffer(programRealmCore(), nativeRandom(length));
}

export function randomBytesAsync(size: number, callback: unknown): boolean {
  if (!hasBlockingJobs()) return false;
  return submitRandomBytesJob(
    size,
    (
      errorCode: string | null,
      errorMessage: string | null,
      result: Uint8Array | undefined,
    ): void => {
      const core = programRealmCore();
      if (errorCode !== null) {
        const err = createCodedRuntimeError(
          core.realm,
          core.hooks,
          "error",
          errorMessage ?? "Random generation failed",
          errorCode,
          undefined,
          false,
        );
        invokeRealmCallback(callback, [err]);
        return;
      }
      invokeRealmCallback(callback, [
        null,
        adoptNodeBuffer(core, result ?? new Uint8Array(0)),
      ]);
    },
  );
}

export function randomFillSyncHost(
  target: unknown,
  byteOffset: number,
  byteLength: number,
): void {
  const buf = borrowWritableBuffer(target, "buf", true);
  if (byteLength === 0) return;
  const ffi = systemOpenSSL();
  const slice =
    byteOffset === 0 && byteLength === buf.length
      ? buf
      : buf.subarray(byteOffset, byteOffset + byteLength);
  if (RAND_bytes_ex(ffi.libraryContext, slice, byteLength, 0) !== 1)
    throwOpenSSLError(
      "Random generation failed",
      "ERR_CRYPTO_OPERATION_FAILED",
    );
}

export function randomFillAsyncHost(
  target: unknown,
  byteOffset: number,
  byteLength: number,
  callback: unknown,
): boolean {
  const buf = borrowWritableBuffer(target, "buf", true);
  if (!hasBlockingJobs()) return false;
  return submitRandomBytesJob(
    byteLength,
    (
      errorCode: string | null,
      errorMessage: string | null,
      result: Uint8Array | undefined,
    ): void => {
      const core = programRealmCore();
      if (errorCode !== null) {
        const err = createCodedRuntimeError(
          core.realm,
          core.hooks,
          "error",
          errorMessage ?? "Random generation failed",
          errorCode,
          undefined,
          false,
        );
        invokeRealmCallback(callback, [err]);
        return;
      }
      if (result !== undefined && byteLength > 0)
        buf.set(result.subarray(0, byteLength), byteOffset);
      invokeRealmCallback(callback, [null, target]);
    },
  );
}

function tryBorrowBytes(
  core: ProgramRealmCore,
  value: unknown,
  allowArrayBuffer: boolean,
): Uint8Array | undefined {
  const view = viewObjectValue(value, core.object);
  if (view === undefined) return undefined;
  const direct = typedArrayBytes(view);
  if (direct !== undefined) return direct;
  const range = projectArrayBufferViewRange(view);
  if (range !== undefined) {
    const raw = range.bytes;
    if (raw !== undefined) {
      return range.byteOffset === 0 && range.byteLength === raw.length
        ? raw
        : raw.subarray(range.byteOffset, range.byteOffset + range.byteLength);
    }
  }
  if (allowArrayBuffer) {
    const storage = exoticSlots(view).internalArrayBufferData;
    if (storage !== undefined) return byteStorageData(storage);
  }
  return undefined;
}

export function timingSafeEqualHost(a: unknown, b: unknown): boolean {
  const core = programRealmCore();
  const bytesA = tryBorrowBytes(core, a, true);
  if (bytesA === undefined)
    typeError(
      'The "buf1" argument must be an instance of ArrayBuffer, Buffer, TypedArray, or DataView.',
      "ERR_INVALID_ARG_TYPE",
    );
  const bytesB = tryBorrowBytes(core, b, true);
  if (bytesB === undefined)
    typeError(
      'The "buf2" argument must be an instance of ArrayBuffer, Buffer, TypedArray, or DataView.',
      "ERR_INVALID_ARG_TYPE",
    );
  if (bytesA.length !== bytesB.length)
    rangeError(
      "Input buffers must have the same byte length",
      "ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH",
    );
  return (
    timingSafeCompare(systemOpenSSL(), bytesA, bytesB, bytesA.length) === 0
  );
}

function requireAlgorithm(algorithm: unknown): string {
  if (typeof algorithm !== "string")
    return invalidArgType(
      programRealmCore(),
      "algorithm",
      "of type string",
      algorithm,
    );
  return algorithm;
}

export function oneShotHash(
  algorithm: unknown,
  data: unknown,
  encoding: string | undefined,
  outputLength?: number,
): unknown {
  const name = requireAlgorithm(algorithm);
  const outEncoding =
    encoding === undefined || encoding === "buffer" ? undefined : encoding;
  if (outEncoding !== undefined && bufferEncoding(outEncoding) === undefined)
    typeError("Unknown encoding: " + outEncoding, "ERR_UNKNOWN_ENCODING");
  const input = borrowInput(data, false);
  let state: DigestLifetime;
  try {
    state = openDigestWithOptions(
      name,
      undefined,
      0,
      false,
      true,
      outputLength,
    );
  } catch (error) {
    adaptCryptoFailure(error);
  }
  try {
    updateDigest(state, input, undefined);
    const result = finishDigestAs(state, outEncoding);
    return typeof result === "string"
      ? result
      : adoptNodeBuffer(programRealmCore(), result);
  } catch (error) {
    freeDigest(state);
    adaptCryptoFailure(error);
  }
}

export function createStreamDigest(
  algorithm: unknown,
  key: unknown,
  keyEncoding: string | undefined,
  outputLength: number | undefined,
  owner: unknown,
): DigestLifetime {
  const name = requireAlgorithm(algorithm);
  try {
    if (key === undefined) {
      const result = openDigestWithOptions(
        name,
        undefined,
        0,
        false,
        true,
        outputLength,
      );
      trackDigest(result, owner);
      return result;
    }
    const slice = borrowByteSlice(key, keyEncoding, true, keyScratch, "key");
    const result = openDigestWithOptions(
      name,
      slice.bytes,
      slice.length,
      true,
      false,
      undefined,
    );
    trackDigest(result, owner);
    return result;
  } catch (error) {
    adaptCryptoFailure(error);
  }
}

export function isStreamDigestXof(state: DigestLifetime): boolean {
  return state.xof;
}

export function copyStreamDigest(
  state: DigestLifetime,
  outputLength: number | undefined,
  owner: unknown,
): DigestLifetime {
  try {
    const copied = copyDigest(state, outputLength);
    trackDigest(copied, owner);
    return copied;
  } catch (error) {
    adaptCryptoFailure(error);
  }
}

export function writeStreamDigest(
  state: DigestLifetime,
  data: unknown,
  encoding: string | undefined,
): void {
  const input = borrowInput(data, false);
  try {
    updateDigest(state, input, encoding);
  } catch (error) {
    adaptCryptoFailure(error);
  }
}

export function finishStreamDigest(
  state: DigestLifetime,
  encoding: string | undefined,
): unknown {
  let result: string | Uint8Array;
  try {
    result = finishDigestAs(
      state,
      encoding === "buffer" ? undefined : encoding,
    );
  } catch (error) {
    adaptCryptoFailure(error);
  }
  return typeof result === "string"
    ? result
    : adoptNodeBuffer(programRealmCore(), result);
}

export function destroyStreamDigest(state: DigestLifetime): void {
  freeDigest(state);
}

function resolveCipher(algorithm: string): number {
  if (algorithm === recentCipherName) return recentCipher;
  systemOpenSSL();
  const cipher = EVP_get_cipherbyname(algorithm);
  if (cipher === 0)
    plainCodedError("Unknown cipher", "ERR_CRYPTO_UNKNOWN_CIPHER");
  recentCipherName = algorithm;
  recentCipher = cipher;
  return cipher;
}

function cipherScratchBlock(): Uint8Array {
  let block = cipherParamBlock;
  if (block === undefined) {
    block = allocate(128);
    cipherParamBlock = block;
    cipherParamBase = address(block);
  }
  return block;
}

export function createCipherState(
  algorithm: string,
  keyValue: unknown,
  keyEncoding: string | undefined,
  ivValue: unknown,
  encrypt: boolean,
  variableIV: boolean,
  owner: unknown,
): CipherLifetime {
  sweepCiphers();
  const cipher = resolveCipher(algorithm);
  const keySlice = borrowByteSlice(
    keyValue,
    keyEncoding,
    true,
    keyScratch,
    "key",
  );
  const key = keySlice.bytes;
  const keyLen = keySlice.length;
  let iv: Uint8Array = emptyBytes;
  let ivLen = 0;
  if (ivValue !== null && ivValue !== undefined) {
    const ivInput = borrowInput(ivValue, true, "iv");
    if (typeof ivInput === "string") {
      const encoded = encodeUTF8(ivInput);
      iv = encoded;
      ivLen = encoded.length;
    } else {
      iv = ivInput;
      ivLen = ivInput.length;
    }
  }
  if (keyLen !== EVP_CIPHER_get_key_length(cipher))
    rangeError("Invalid key length", "ERR_CRYPTO_INVALID_KEYLEN");
  if (
    (!variableIV && ivLen !== EVP_CIPHER_get_iv_length(cipher)) ||
    (variableIV && ivLen === 0)
  )
    typeError("Invalid initialization vector", "ERR_CRYPTO_INVALID_IV");
  const ctx: number = EVP_CIPHER_CTX_new();
  if (ctx === 0)
    plainCodedError(
      "Cipher context allocation failed",
      "ERR_CRYPTO_INVALID_STATE",
    );
  const total = keyLen + ivLen;
  const reuse = total <= 128;
  const block = reuse ? cipherScratchBlock() : allocate(Math.max(1, total));
  const base: number = reuse ? cipherParamBase : address(block);
  const direction = encrypt ? 1 : 0;
  try {
    if (keyLen > 0) memcpy$into(base, key, keyLen);
    if (ivLen > 0) memcpy$into(base + keyLen, iv, ivLen);
    if (
      EVP_CipherInit_ex2(ctx, cipher, 0, 0, direction, 0) !== 1 ||
      (variableIV && EVP_CIPHER_CTX_ctrl$null(ctx, 9, ivLen, 0) !== 1) ||
      EVP_CipherInit_ex2(
        ctx,
        0,
        base,
        ivLen === 0 ? 0 : base + keyLen,
        direction,
        0,
      ) !== 1
    )
      throwOpenSSLError(
        "Cipher initialization failed",
        "ERR_CRYPTO_INVALID_STATE",
      );
    const lifetime: CipherLifetime = { address: ctx, owner: undefined };
    trackCipher(lifetime, owner);
    return lifetime;
  } catch (error) {
    EVP_CIPHER_CTX_free(ctx);
    throw error;
  } finally {
    if (reuse) block.fill(0, 0, total);
    else {
      block.fill(0);
      release(block);
    }
  }
}

export function closeCipherState(state: CipherLifetime): void {
  const ctx = state.address;
  if (ctx !== 0) {
    state.address = 0;
    EVP_CIPHER_CTX_free(ctx);
  }
}

export function cipherData(
  state: CipherLifetime,
  value: unknown,
  inputEncoding: string | undefined,
  final: boolean,
  aead: boolean,
  outputEncoding: string | undefined,
): unknown {
  const ctx = state.address;
  let data: Uint8Array = emptyBytes;
  let dataLen = 0;
  if (!final) {
    const slice = borrowByteSlice(value, inputEncoding, false, keyScratch);
    data = slice.bytes;
    dataLen = slice.length;
  }
  const useScratch = dataLen <= 4096;
  const out = useScratch ? cipherOutScratch : new Uint8Array(dataLen + 64);
  ERR_clear_error();
  const status = final
    ? EVP_CipherFinal_ex(ctx, out, cipherOutLen)
    : EVP_CipherUpdate(ctx, out, cipherOutLen, data, dataLen);
  if (status !== 1) {
    if (final && aead)
      throwOpenSSLError(
        "error:1C800064:Provider routines::bad decrypt",
        "ERR_OSSL_BAD_DECRYPT",
        "Provider routines",
        "bad decrypt",
      );
    throwOpenSSLError(
      final
        ? "error:1C800064:Provider routines::bad decrypt"
        : "Cipher update failed",
      final ? "ERR_OSSL_BAD_DECRYPT" : "ERR_CRYPTO_INVALID_STATE",
      final ? "Provider routines" : undefined,
      final ? "bad decrypt" : undefined,
    );
  }
  const written = cipherOutLenView.getUint32(0, true);
  if (outputEncoding !== undefined && outputEncoding !== "buffer") {
    const enc = bufferEncoding(outputEncoding);
    if (enc === undefined)
      typeError("Unknown encoding: " + outputEncoding, "ERR_UNKNOWN_ENCODING");
    return bufferText(out.subarray(0, written), enc);
  }
  if (useScratch) {
    const result = new Uint8Array(written);
    if (written > 0) result.set(out.subarray(0, written));
    return adoptNodeBuffer(programRealmCore(), result);
  }
  return adoptNodeBuffer(programRealmCore(), out.subarray(0, written));
}

export function cipherPadding(state: CipherLifetime, enabled: boolean): void {
  if (EVP_CIPHER_CTX_set_padding(state.address, enabled ? 1 : 0) !== 1)
    throwOpenSSLError("Cannot set auto padding", "ERR_CRYPTO_INVALID_STATE");
}

export function cipherAAD(
  state: CipherLifetime,
  value: unknown,
  encoding: string | undefined,
): void {
  const slice = borrowByteSlice(value, encoding, false, keyScratch);
  if (
    EVP_CipherUpdate$aad(
      state.address,
      0,
      cipherOutLen,
      slice.bytes,
      slice.length,
    ) !== 1
  )
    throwOpenSSLError(
      "Invalid state for operation setAAD",
      "ERR_CRYPTO_INVALID_STATE",
    );
}

export function cipherGetTag(state: CipherLifetime, size: number): unknown {
  const tag = new Uint8Array(size);
  if (EVP_CIPHER_CTX_ctrl(state.address, 16, size, tag) !== 1)
    plainCodedError(
      "Invalid state for operation getAuthTag",
      "ERR_CRYPTO_INVALID_STATE",
    );
  return adoptNodeBuffer(programRealmCore(), tag);
}

export function cipherSetTag(
  state: CipherLifetime,
  value: unknown,
  gcm: boolean,
  expectedLength: number | undefined,
): void {
  const slice = borrowByteSlice(value, undefined, false, keyScratch, "buffer");
  const len = slice.length;
  if (expectedLength !== undefined) {
    if (len !== expectedLength)
      typeError(
        "Invalid authentication tag length: " + String(len),
        "ERR_CRYPTO_INVALID_AUTH_TAG",
      );
  } else if (gcm) {
    if (len !== 4 && len !== 8 && (len < 12 || len > 16))
      typeError(
        "Invalid authentication tag length: " + String(len),
        "ERR_CRYPTO_INVALID_AUTH_TAG",
      );
  } else if (len !== 16) {
    typeError(
      "Invalid authentication tag length: " + String(len),
      "ERR_CRYPTO_INVALID_AUTH_TAG",
    );
  }
  if (EVP_CIPHER_CTX_ctrl(state.address, 17, len, slice.bytes) !== 1)
    typeError(
      "Invalid authentication tag length: " + String(len),
      "ERR_CRYPTO_INVALID_AUTH_TAG",
    );
}

function pem(value: unknown, privateKey: boolean): number {
  const ffi = systemOpenSSL();
  const slice = borrowByteSlice(value, undefined, true, keyScratch, "key");
  const keyLen = slice.length;
  const block = allocate(Math.max(1, keyLen));
  const base: number = address(block);
  let bio = 0;
  try {
    if (keyLen > 0) memcpy$into(base, slice.bytes, keyLen);
    bio = BIO_new_mem_buf(base, keyLen);
    if (bio === 0) throwOpenSSLError("Cannot read key", "ERR_OSSL_UNSUPPORTED");
    ERR_clear_error();
    if (privateKey) {
      const result = PEM_read_bio_PrivateKey(bio, 0, 0, 0);
      if (result === 0)
        throwOpenSSLError("Cannot read PEM key", "ERR_OSSL_UNSUPPORTED");
      return result;
    }
    // Node's preparePublicOrPrivateKey order for verification:
    // 1. SPKI PUBLIC KEY, 2. Private key (derives public key),
    // 3. PKCS#1 RSA PUBLIC KEY, 4. X.509 CERTIFICATE.
    let result = PEM_read_bio_PUBKEY(bio, 0, 0, 0);
    if (result !== 0) return result;
    ERR_clear_error();
    resetBio(ffi, bio);
    result = PEM_read_bio_PrivateKey(bio, 0, 0, 0);
    if (result !== 0) return result;
    result = readPublicKeyFallback(ffi, bio);
    if (result !== 0) return result;
    return throwOpenSSLError("Cannot read PEM key", "ERR_OSSL_UNSUPPORTED");
  } finally {
    if (bio !== 0) BIO_free(bio);
    block.fill(0);
    release(block);
  }
}

export function createSignatureState(
  algorithm: string,
  owner: unknown,
): DigestLifetime {
  try {
    const result = openDigestWithOptions(
      algorithm,
      undefined,
      0,
      true,
      false,
      undefined,
    );
    trackDigest(result, owner);
    return result;
  } catch (error) {
    adaptCryptoFailure(error);
  }
}

export function writeSignatureState(
  state: DigestLifetime,
  data: unknown,
  encoding: string | undefined,
): void {
  if (digestFinished(state))
    plainCodedError(
      "Invalid state for operation update",
      "ERR_CRYPTO_INVALID_STATE",
    );
  const input = borrowInput(data, false);
  try {
    updateDigest(state, input, encoding);
  } catch (error) {
    adaptCryptoFailure(error);
  }
}

export function finishSignState(
  state: DigestLifetime,
  keyValue: unknown,
  outputEncoding: string | undefined,
): unknown {
  if (digestFinished(state))
    plainCodedError(
      "Invalid state for operation signature",
      "ERR_CRYPTO_INVALID_STATE",
    );
  let key = 0;
  try {
    key = pem(keyValue, true);
    const size = EVP_PKEY_get_size(key);
    const out = new Uint8Array(size);
    signatureOutLenView.setUint32(0, size, true);
    ERR_clear_error();
    if (
      signFinal(systemOpenSSL(), state.address, out, signatureOutLen, key) !== 1
    )
      throwOpenSSLError("Signing failed", "ERR_CRYPTO_INVALID_STATE");
    const written = signatureOutLenView.getUint32(0, true);
    const result = written === out.length ? out : out.subarray(0, written);
    return formatBufferOutput(result, outputEncoding);
  } finally {
    if (key !== 0) EVP_PKEY_free(key);
    recycleDigest(state);
  }
}

export function finishVerifyState(
  state: DigestLifetime,
  keyValue: unknown,
  signatureValue: unknown,
  signatureEncoding: string | undefined,
): boolean {
  if (digestFinished(state))
    plainCodedError(
      "Invalid state for operation signature",
      "ERR_CRYPTO_INVALID_STATE",
    );
  let key = 0;
  try {
    key = pem(keyValue, false);
    const sigSlice = borrowByteSlice(
      signatureValue,
      signatureEncoding,
      false,
      keyScratch,
      "signature",
    );
    const status = verifyFinal(
      systemOpenSSL(),
      state.address,
      sigSlice.bytes,
      sigSlice.length,
      key,
    );
    if (status !== 1) ERR_clear_error();
    return status === 1;
  } finally {
    if (key !== 0) EVP_PKEY_free(key);
    recycleDigest(state);
  }
}

export function destroySignatureState(state: DigestLifetime): void {
  freeDigest(state);
}

export function validateDigestAlgorithm(algorithm: string): number {
  const ffi = systemOpenSSL();
  let md: number;
  try {
    md = resolveDigest(algorithm, true, false);
  } catch (error) {
    adaptCryptoFailure(error);
  }
  return digestSize(ffi, md);
}

export function deriveKey(
  passwordValue: unknown,
  saltValue: unknown,
  iterations: number,
  size: number,
  algorithm: string,
): unknown {
  let digest: number;
  try {
    digest = resolveDigest(algorithm, true, false);
  } catch (error) {
    adaptCryptoFailure(error);
  }
  const password = copyToBytes(passwordValue, true, "password");
  const salt = copyToBytes(saltValue, true, "salt");
  const result = new Uint8Array(size);
  ERR_clear_error();
  if (
    PKCS5_PBKDF2_HMAC(
      password,
      password.length,
      salt,
      salt.length,
      iterations,
      digest,
      size,
      result,
    ) !== 1
  )
    throwOpenSSLError("PBKDF2 failed", "ERR_CRYPTO_OPERATION_FAILED");
  return adoptNodeBuffer(programRealmCore(), result);
}

export function deriveKeyAsync(
  passwordValue: unknown,
  saltValue: unknown,
  iterations: number,
  size: number,
  algorithm: string,
  callback: unknown,
): boolean {
  validateDigestAlgorithm(algorithm);
  const password = copyToBytes(passwordValue, true, "password");
  const salt = copyToBytes(saltValue, true, "salt");
  if (!hasBlockingJobs()) return false;
  return submitPbkdf2Job(
    password,
    salt,
    iterations,
    size,
    algorithm,
    (
      errorCode: string | null,
      errorMessage: string | null,
      result: Uint8Array | undefined,
    ): void => {
      const core = programRealmCore();
      if (errorCode !== null) {
        const err = createCodedRuntimeError(
          core.realm,
          core.hooks,
          "error",
          errorMessage ?? "PBKDF2 failed",
          errorCode,
          undefined,
          false,
        );
        invokeRealmCallback(callback, [err]);
        return;
      }
      invokeRealmCallback(callback, [
        null,
        adoptNodeBuffer(core, result ?? new Uint8Array(0)),
      ]);
    },
  );
}

export function deriveScryptSync(
  passwordValue: unknown,
  saltValue: unknown,
  keylen: number,
  N: number,
  r: number,
  p: number,
  maxmem: number,
): unknown {
  const password = copyToBytes(passwordValue, true, "password");
  const salt = copyToBytes(saltValue, true, "salt");
  const out = new Uint8Array(keylen);
  const ffi = systemOpenSSL();
  ERR_clear_error();
  const status = deriveScryptBytes(
    ffi,
    password,
    password.length,
    salt,
    salt.length,
    N,
    r,
    p,
    maxmem,
    out,
    keylen,
  );
  if (status !== 1) {
    const info = readOpenSSLError(ffi);
    rangeError(
      info !== undefined
        ? "Invalid scrypt params: " + info.message
        : "Invalid scrypt params",
      "ERR_CRYPTO_INVALID_SCRYPT_PARAMS",
    );
  }
  return adoptNodeBuffer(programRealmCore(), out);
}

export function deriveScryptAsync(
  passwordValue: unknown,
  saltValue: unknown,
  keylen: number,
  N: number,
  r: number,
  p: number,
  maxmem: number,
  callback: unknown,
): boolean {
  const password = copyToBytes(passwordValue, true, "password");
  const salt = copyToBytes(saltValue, true, "salt");
  if (!hasBlockingJobs()) return false;
  return submitScryptJob(
    password,
    salt,
    keylen,
    N,
    r,
    p,
    maxmem,
    (
      errorCode: string | null,
      errorMessage: string | null,
      result: Uint8Array | undefined,
    ): void => {
      const core = programRealmCore();
      if (errorCode !== null) {
        const err = createCodedRuntimeError(
          core.realm,
          core.hooks,
          "range",
          errorMessage ?? "Invalid scrypt params",
          errorCode,
          undefined,
          false,
        );
        invokeRealmCallback(callback, [err]);
        return;
      }
      invokeRealmCallback(callback, [
        null,
        adoptNodeBuffer(core, result ?? new Uint8Array(0)),
      ]);
    },
  );
}

export function deriveHkdfSync(
  algorithm: string,
  ikmValue: unknown,
  saltValue: unknown,
  infoValue: unknown,
  keylen: number,
): unknown {
  const ffi = systemOpenSSL();
  const hashLen = validateDigestAlgorithm(algorithm);
  if (keylen > hashLen * 255)
    rangeError("Invalid key length", "ERR_CRYPTO_INVALID_KEYLEN");
  const ikm = copyToBytes(ikmValue, true, "ikm");
  const salt = copyToBytes(saltValue, true, "salt");
  const info = copyToBytes(infoValue, true, "info");
  const out = new Uint8Array(keylen);
  const digest = resolveDigest(algorithm, true, false);
  if (
    !deriveHkdfBytes(
      ffi,
      digest,
      ikm,
      ikm.length,
      salt,
      salt.length,
      info,
      info.length,
      out,
      keylen,
    )
  )
    throwOpenSSLError("HKDF failed", "ERR_CRYPTO_OPERATION_FAILED");
  return adoptArrayBuffer(out, programRealmCore().realm);
}

export function deriveHkdfAsync(
  algorithm: string,
  ikmValue: unknown,
  saltValue: unknown,
  infoValue: unknown,
  keylen: number,
  callback: unknown,
): boolean {
  const hashLen = validateDigestAlgorithm(algorithm);
  if (keylen > hashLen * 255)
    rangeError("Invalid key length", "ERR_CRYPTO_INVALID_KEYLEN");
  const ikm = copyToBytes(ikmValue, true, "ikm");
  const salt = copyToBytes(saltValue, true, "salt");
  const info = copyToBytes(infoValue, true, "info");
  if (!hasBlockingJobs()) return false;
  return submitHkdfJob(
    algorithm,
    ikm,
    salt,
    info,
    keylen,
    (
      errorCode: string | null,
      errorMessage: string | null,
      result: Uint8Array | undefined,
    ): void => {
      const core = programRealmCore();
      if (errorCode !== null) {
        const err = createCodedRuntimeError(
          core.realm,
          core.hooks,
          "error",
          errorMessage ?? "HKDF failed",
          errorCode,
          undefined,
          false,
        );
        invokeRealmCallback(callback, [err]);
        return;
      }
      invokeRealmCallback(callback, [
        null,
        adoptArrayBuffer(result ?? new Uint8Array(0), core.realm),
      ]);
    },
  );
}

const candidateHashes: readonly string[] = [
  "RSA-MD5",
  "RSA-RIPEMD160",
  "RSA-SHA1",
  "RSA-SHA1-2",
  "RSA-SHA224",
  "RSA-SHA256",
  "RSA-SHA3-224",
  "RSA-SHA3-256",
  "RSA-SHA3-384",
  "RSA-SHA3-512",
  "RSA-SHA384",
  "RSA-SHA512",
  "RSA-SHA512/224",
  "RSA-SHA512/256",
  "RSA-SM3",
  "blake2b-512",
  "blake2b512",
  "blake2s-256",
  "blake2s256",
  "cshake-128",
  "cshake-256",
  "cshake-keccak-128",
  "cshake-keccak-256",
  "cshake128",
  "cshake256",
  "id-rsassa-pkcs1-v1_5-with-sha3-224",
  "id-rsassa-pkcs1-v1_5-with-sha3-256",
  "id-rsassa-pkcs1-v1_5-with-sha3-384",
  "id-rsassa-pkcs1-v1_5-with-sha3-512",
  "keccak-224",
  "keccak-256",
  "keccak-384",
  "keccak-512",
  "keccak-kmac-128",
  "keccak-kmac-256",
  "keccak-kmac128",
  "keccak-kmac256",
  "md5",
  "md5-sha1",
  "md5WithRSAEncryption",
  "ripemd",
  "ripemd-160",
  "ripemd160",
  "ripemd160WithRSA",
  "rmd160",
  "sha-1",
  "sha-224",
  "sha-256",
  "sha-256/192",
  "sha-384",
  "sha-512",
  "sha-512/224",
  "sha-512/256",
  "sha1",
  "sha1WithRSAEncryption",
  "sha2-224",
  "sha2-256",
  "sha2-256/192",
  "sha2-384",
  "sha2-512",
  "sha2-512/224",
  "sha2-512/256",
  "sha224",
  "sha224WithRSAEncryption",
  "sha256",
  "sha256-192",
  "sha256WithRSAEncryption",
  "sha3-224",
  "sha3-256",
  "sha3-384",
  "sha3-512",
  "sha384",
  "sha384WithRSAEncryption",
  "sha512",
  "sha512-224",
  "sha512-224WithRSAEncryption",
  "sha512-256",
  "sha512-256WithRSAEncryption",
  "sha512WithRSAEncryption",
  "shake-128",
  "shake-256",
  "shake128",
  "shake256",
  "sm3",
  "sm3WithRSAEncryption",
  "ssl3-md5",
  "ssl3-sha1",
];

const candidateCiphers: readonly string[] = [
  "aes-128-cbc",
  "aes-128-cbc-cts",
  "aes-128-ccm",
  "aes-128-cfb",
  "aes-128-cfb1",
  "aes-128-cfb8",
  "aes-128-ctr",
  "aes-128-ecb",
  "aes-128-gcm",
  "aes-128-gcm-siv",
  "aes-128-ocb",
  "aes-128-ofb",
  "aes-128-siv",
  "aes-128-wrap",
  "aes-128-wrap-inv",
  "aes-128-wrap-pad",
  "aes-128-wrap-pad-inv",
  "aes-128-xts",
  "aes-192-cbc",
  "aes-192-cbc-cts",
  "aes-192-ccm",
  "aes-192-cfb",
  "aes-192-cfb1",
  "aes-192-cfb8",
  "aes-192-ctr",
  "aes-192-ecb",
  "aes-192-gcm",
  "aes-192-gcm-siv",
  "aes-192-ocb",
  "aes-192-ofb",
  "aes-192-siv",
  "aes-192-wrap",
  "aes-192-wrap-inv",
  "aes-192-wrap-pad",
  "aes-192-wrap-pad-inv",
  "aes-256-cbc",
  "aes-256-cbc-cts",
  "aes-256-ccm",
  "aes-256-cfb",
  "aes-256-cfb1",
  "aes-256-cfb8",
  "aes-256-ctr",
  "aes-256-ecb",
  "aes-256-gcm",
  "aes-256-gcm-siv",
  "aes-256-ocb",
  "aes-256-ofb",
  "aes-256-siv",
  "aes-256-wrap",
  "aes-256-wrap-inv",
  "aes-256-wrap-pad",
  "aes-256-wrap-pad-inv",
  "aes-256-xts",
  "aes128",
  "aes128-wrap",
  "aes128-wrap-inv",
  "aes128-wrap-pad",
  "aes128-wrap-pad-inv",
  "aes192",
  "aes192-wrap",
  "aes192-wrap-inv",
  "aes192-wrap-pad",
  "aes192-wrap-pad-inv",
  "aes256",
  "aes256-wrap",
  "aes256-wrap-inv",
  "aes256-wrap-pad",
  "aes256-wrap-pad-inv",
  "aria-128-cbc",
  "aria-128-ccm",
  "aria-128-cfb",
  "aria-128-cfb1",
  "aria-128-cfb8",
  "aria-128-ctr",
  "aria-128-ecb",
  "aria-128-gcm",
  "aria-128-ofb",
  "aria-192-cbc",
  "aria-192-ccm",
  "aria-192-cfb",
  "aria-192-cfb1",
  "aria-192-cfb8",
  "aria-192-ctr",
  "aria-192-ecb",
  "aria-192-gcm",
  "aria-192-ofb",
  "aria-256-cbc",
  "aria-256-ccm",
  "aria-256-cfb",
  "aria-256-cfb1",
  "aria-256-cfb8",
  "aria-256-ctr",
  "aria-256-ecb",
  "aria-256-gcm",
  "aria-256-ofb",
  "aria128",
  "aria192",
  "aria256",
  "camellia-128-cbc",
  "camellia-128-cbc-cts",
  "camellia-128-cfb",
  "camellia-128-cfb1",
  "camellia-128-cfb8",
  "camellia-128-ctr",
  "camellia-128-ecb",
  "camellia-128-ofb",
  "camellia-192-cbc",
  "camellia-192-cbc-cts",
  "camellia-192-cfb",
  "camellia-192-cfb1",
  "camellia-192-cfb8",
  "camellia-192-ctr",
  "camellia-192-ecb",
  "camellia-192-ofb",
  "camellia-256-cbc",
  "camellia-256-cbc-cts",
  "camellia-256-cfb",
  "camellia-256-cfb1",
  "camellia-256-cfb8",
  "camellia-256-ctr",
  "camellia-256-ecb",
  "camellia-256-ofb",
  "camellia128",
  "camellia192",
  "camellia256",
  "chacha20",
  "chacha20-poly1305",
  "des-ede",
  "des-ede-cbc",
  "des-ede-cfb",
  "des-ede-ecb",
  "des-ede-ofb",
  "des-ede3",
  "des-ede3-cbc",
  "des-ede3-cfb",
  "des-ede3-cfb1",
  "des-ede3-cfb8",
  "des-ede3-ecb",
  "des-ede3-ofb",
  "des3",
  "des3-wrap",
  "id-aes128-ccm",
  "id-aes128-gcm",
  "id-aes128-wrap",
  "id-aes128-wrap-pad",
  "id-aes192-ccm",
  "id-aes192-gcm",
  "id-aes192-wrap",
  "id-aes192-wrap-pad",
  "id-aes256-ccm",
  "id-aes256-gcm",
  "id-aes256-wrap",
  "id-aes256-wrap-pad",
  "id-smime-alg-cms3deswrap",
  "sm4",
  "sm4-cbc",
  "sm4-ccm",
  "sm4-cfb",
  "sm4-cfb128",
  "sm4-ctr",
  "sm4-ecb",
  "sm4-gcm",
  "sm4-ofb",
  "sm4-ofb128",
  "sm4-xts",
];

let cachedHashes: readonly unknown[] | undefined = undefined;
let cachedCiphers: readonly unknown[] | undefined = undefined;

export function supportedHashes(): unknown {
  const core = programRealmCore();
  if (cachedHashes === undefined) {
    const ffi = systemOpenSSL();
    const list: unknown[] = [];
    for (let i = 0; i < candidateHashes.length; i++) {
      const name = candidateHashes[i];
      if (name === undefined) continue;
      const byName = EVP_get_digestbyname(encodeUTF8(name + "\0"));
      if (byName !== 0) {
        list.push(name);
      } else {
        const fetched = fetchDigest(ffi, digestName(name));
        if (fetched !== 0) {
          disposeAddress(ffi.digestFree, fetched);
          list.push(name);
        }
      }
    }
    cachedHashes = list;
  }
  return createArrayFromList(
    cachedHashes,
    0,
    core.realm.arrayPrototype,
    core.realm,
    core.hooks,
  );
}

export function supportedCiphers(): unknown {
  const core = programRealmCore();
  if (cachedCiphers === undefined) {
    systemOpenSSL();
    const list: unknown[] = [];
    for (let i = 0; i < candidateCiphers.length; i++) {
      const name = candidateCiphers[i];
      if (name === undefined) continue;
      if (EVP_get_cipherbyname(name) !== 0) list.push(name);
    }
    cachedCiphers = list;
  }
  return createArrayFromList(
    cachedCiphers,
    0,
    core.realm.arrayPrototype,
    core.realm,
    core.hooks,
  );
}

// ---------------------------------------------------------------------------
// P1 + P2: KeyObject, Asymmetric Keys, Sign/Verify Options, Encrypt/Decrypt,
// ECDH, and Diffie-Hellman host bindings
// ---------------------------------------------------------------------------

function optionalPassphraseBytes(passphrase: unknown): Uint8Array | undefined {
  if (passphrase === undefined || passphrase === null) return undefined;
  return copyToBytes(passphrase, true, "passphrase");
}

function resolveTransientPkey(
  ffi: OpenSSL,
  pkeyState: PKeyLifetime | undefined,
  keyValue: unknown,
  passphrase: unknown,
  isPrivate: boolean,
): { readonly pkey: number; readonly owned: boolean } {
  if (pkeyState !== undefined) {
    if (pkeyState.address === 0)
      plainCodedError("KeyObject is invalid", "ERR_CRYPTO_INVALID_STATE");
    return { pkey: pkeyState.address, owned: false };
  }
  const keyBytes = copyToBytes(keyValue, true, "key");
  const pass = optionalPassphraseBytes(passphrase);
  const pkey = isPrivate
    ? loadPrivateKeyPem(ffi, keyBytes, pass)
    : loadPublicKeyPem(ffi, keyBytes, pass);
  if (pkey === 0)
    throwOpenSSLError("Cannot read PEM key", "ERR_OSSL_UNSUPPORTED");
  return { pkey, owned: true };
}

export function importPrivateKeyPemHost(
  data: unknown,
  passphrase: unknown,
  owner: unknown,
): PKeyLifetime {
  const ffi = systemOpenSSL();
  const keyBytes = copyToBytes(data, true, "key");
  const pass = optionalPassphraseBytes(passphrase);
  const pkey = loadPrivateKeyPem(ffi, keyBytes, pass);
  if (pkey === 0)
    throwOpenSSLError("Cannot read private PEM key", "ERR_OSSL_UNSUPPORTED");
  return trackPKey(pkey, owner);
}

export function importPublicKeyPemHost(
  data: unknown,
  passphrase: unknown,
  owner: unknown,
): PKeyLifetime {
  const ffi = systemOpenSSL();
  const keyBytes = copyToBytes(data, true, "key");
  const pass = optionalPassphraseBytes(passphrase);
  const pkey = loadPublicKeyPem(ffi, keyBytes, pass);
  if (pkey === 0)
    throwOpenSSLError("Cannot read public PEM key", "ERR_OSSL_UNSUPPORTED");
  return trackPKey(pkey, owner);
}

export function importPrivateKeyDerHost(
  data: unknown,
  keyType: string,
  passphrase: unknown,
  owner: unknown,
): PKeyLifetime {
  const ffi = systemOpenSSL();
  const keyBytes = copyToBytes(data, true, "key");
  const pass = optionalPassphraseBytes(passphrase);
  const pkey = loadPrivateKeyDer(ffi, keyBytes, keyType, pass);
  if (pkey === 0)
    throwOpenSSLError("Cannot read private DER key", "ERR_OSSL_UNSUPPORTED");
  return trackPKey(pkey, owner);
}

export function importPublicKeyDerHost(
  data: unknown,
  keyType: string,
  owner: unknown,
): PKeyLifetime {
  const ffi = systemOpenSSL();
  const keyBytes = copyToBytes(data, true, "key");
  const pkey = loadPublicKeyDer(ffi, keyBytes, keyType);
  if (pkey === 0)
    throwOpenSSLError("Cannot read public DER key", "ERR_OSSL_UNSUPPORTED");
  return trackPKey(pkey, owner);
}

export function derivePublicKeyHost(
  privState: PKeyLifetime,
  owner: unknown,
): PKeyLifetime {
  const ffi = systemOpenSSL();
  const derived = derivePublicPkey(ffi, privState.address);
  if (derived === 0)
    throwOpenSSLError("Cannot derive public key", "ERR_OSSL_UNSUPPORTED");
  return trackPKey(derived, owner);
}

function b64uOpt(value: string | undefined): Uint8Array | undefined {
  if (value === undefined || value.length === 0) return undefined;
  return bufferBytes(value, "base64url");
}

export function importRsaJwkHost(
  isPrivate: boolean,
  n: string,
  e: string,
  d: string | undefined,
  p: string | undefined,
  q: string | undefined,
  dp: string | undefined,
  dq: string | undefined,
  qi: string | undefined,
  owner: unknown,
): PKeyLifetime {
  const ffi = systemOpenSSL();
  const pkey = importRsaJwk(
    ffi,
    isPrivate,
    bufferBytes(n, "base64url"),
    bufferBytes(e, "base64url"),
    b64uOpt(d),
    b64uOpt(p),
    b64uOpt(q),
    b64uOpt(dp),
    b64uOpt(dq),
    b64uOpt(qi),
  );
  if (pkey === 0)
    throwOpenSSLError("Invalid RSA JWK", "ERR_CRYPTO_INVALID_JWK");
  return trackPKey(pkey, owner);
}

export function importEcJwkHost(
  curve: string,
  x: string,
  y: string,
  d: string | undefined,
  owner: unknown,
): PKeyLifetime {
  const ffi = systemOpenSSL();
  const pkey = importEcJwk(
    ffi,
    curve,
    bufferBytes(x, "base64url"),
    bufferBytes(y, "base64url"),
    b64uOpt(d),
  );
  if (pkey === 0) throwOpenSSLError("Invalid EC JWK", "ERR_CRYPTO_INVALID_JWK");
  return trackPKey(pkey, owner);
}

export function importOkpJwkHost(
  crv: string,
  isPrivate: boolean,
  rawB64u: string,
  owner: unknown,
): PKeyLifetime {
  const ffi = systemOpenSSL();
  let nid = 0;
  if (crv === "Ed25519") nid = EVP_PKEY_ED25519;
  else if (crv === "Ed448") nid = EVP_PKEY_ED448;
  else if (crv === "X25519") nid = EVP_PKEY_X25519;
  else if (crv === "X448") nid = EVP_PKEY_X448;
  else typeError("Invalid JWK crv: " + crv, "ERR_CRYPTO_INVALID_JWK");
  const pkey = importOkpJwk(
    ffi,
    nid,
    isPrivate,
    bufferBytes(rawB64u, "base64url"),
  );
  if (pkey === 0)
    throwOpenSSLError("Invalid OKP JWK", "ERR_CRYPTO_INVALID_JWK");
  return trackPKey(pkey, owner);
}

function pkeyTypeName(baseId: number): string | undefined {
  switch (baseId) {
    case EVP_PKEY_RSA:
      return "rsa";
    case EVP_PKEY_RSA_PSS:
      return "rsa-pss";
    case EVP_PKEY_DSA:
      return "dsa";
    case EVP_PKEY_EC:
      return "ec";
    case EVP_PKEY_ED25519:
      return "ed25519";
    case EVP_PKEY_ED448:
      return "ed448";
    case EVP_PKEY_X25519:
      return "x25519";
    case EVP_PKEY_X448:
      return "x448";
    case EVP_PKEY_DH:
      return "dh";
    default:
      return undefined;
  }
}

function normalizeOpenSSLDigestName(name: string): string {
  const lower = name.toLowerCase();
  switch (lower) {
    case "sha2-224":
      return "sha224";
    case "sha2-256":
      return "sha256";
    case "sha2-384":
      return "sha384";
    case "sha2-512":
      return "sha512";
    case "sha2-512/224":
      return "sha512-224";
    case "sha2-512/256":
      return "sha512-256";
    default:
      return lower;
  }
}

export function pkeyInfoJson(state: PKeyLifetime): string {
  const ffi = systemOpenSSL();
  const pkey = state.address;
  const baseId = pkeyBaseId(ffi, pkey);
  const type = pkeyTypeName(baseId);
  const parts: string[] = [];
  if (type !== undefined) parts.push('"type":' + JSON.stringify(type));
  if (baseId === EVP_PKEY_RSA || baseId === EVP_PKEY_RSA_PSS) {
    const bits = pkeyBits(ffi, pkey);
    parts.push('"modulusLength":' + String(bits));
    const eBytes = pkeyGetBnBytes(ffi, pkey, "e");
    if (eBytes !== undefined) {
      parts.push(
        '"publicExponentHex":' + JSON.stringify(bufferText(eBytes, "hex")),
      );
    }
    if (baseId === EVP_PKEY_RSA_PSS) {
      const md = pkeyGetUtf8Param(ffi, pkey, "digest");
      if (md !== undefined)
        parts.push(
          '"hashAlgorithm":' + JSON.stringify(normalizeOpenSSLDigestName(md)),
        );
      const mgf1 = pkeyGetUtf8Param(ffi, pkey, "mgf1-digest");
      if (mgf1 !== undefined)
        parts.push(
          '"mgf1HashAlgorithm":' +
            JSON.stringify(normalizeOpenSSLDigestName(mgf1)),
        );
      const saltLen = pkeyGetIntParam(ffi, pkey, "saltlen");
      if (saltLen !== undefined) parts.push('"saltLength":' + String(saltLen));
    }
  } else if (baseId === EVP_PKEY_EC) {
    const curve = pkeyGetUtf8Param(ffi, pkey, "group");
    if (curve !== undefined)
      parts.push('"namedCurve":' + JSON.stringify(curve));
  }
  return "{" + parts.join(",") + "}";
}

export function pkeyEqualsHost(a: PKeyLifetime, b: PKeyLifetime): boolean {
  const ffi = systemOpenSSL();
  return pkeyEquals(ffi, a.address, b.address) === 1;
}

export function exportPublicKeyHost(
  state: PKeyLifetime,
  format: string,
  keyType: string,
): unknown {
  const ffi = systemOpenSSL();
  if (format === "pem") {
    const raw = exportPublicKeyPem(ffi, state.address, keyType);
    if (raw === undefined)
      throwOpenSSLError("Failed to export public key", "ERR_OSSL_UNSUPPORTED");
    return (
      decodeUTF8(createUTF8Decoder(false, true), raw) ?? bufferText(raw, "utf8")
    );
  }
  const raw = exportPublicKeyDer(ffi, state.address, keyType);
  if (raw === undefined)
    throwOpenSSLError("Failed to export public key", "ERR_OSSL_UNSUPPORTED");
  return adoptNodeBuffer(programRealmCore(), raw);
}

export function exportPrivateKeyHost(
  state: PKeyLifetime,
  format: string,
  keyType: string,
  cipher: string | undefined,
  passphrase: unknown,
): unknown {
  const ffi = systemOpenSSL();
  const pass = optionalPassphraseBytes(passphrase);
  if (format === "pem") {
    const raw = exportPrivateKeyPem(ffi, state.address, keyType, cipher, pass);
    if (raw === undefined)
      throwOpenSSLError("Failed to export private key", "ERR_OSSL_UNSUPPORTED");
    return (
      decodeUTF8(createUTF8Decoder(false, true), raw) ?? bufferText(raw, "utf8")
    );
  }
  const raw = exportPrivateKeyDer(ffi, state.address, keyType, cipher, pass);
  if (raw === undefined)
    throwOpenSSLError("Failed to export private key", "ERR_OSSL_UNSUPPORTED");
  return adoptNodeBuffer(programRealmCore(), raw);
}

export function exportJwkJsonHost(
  state: PKeyLifetime,
  isPrivate: boolean,
): string {
  const ffi = systemOpenSSL();
  const pkey = state.address;
  const baseId = pkeyBaseId(ffi, pkey);
  const fields: string[] = [];
  if (baseId === EVP_PKEY_RSA || baseId === EVP_PKEY_RSA_PSS) {
    const n = pkeyGetBnBytes(ffi, pkey, "n");
    const e = pkeyGetBnBytes(ffi, pkey, "e");
    if (n === undefined || e === undefined)
      throwOpenSSLError("Failed to export RSA JWK", "ERR_CRYPTO_INVALID_JWK");
    fields.push('"kty":"RSA"');
    fields.push('"n":' + JSON.stringify(bufferText(n, "base64url")));
    fields.push('"e":' + JSON.stringify(bufferText(e, "base64url")));
    if (isPrivate) {
      const d = pkeyGetBnBytes(ffi, pkey, "d");
      const p = pkeyGetBnBytes(ffi, pkey, "rsa-factor1");
      const q = pkeyGetBnBytes(ffi, pkey, "rsa-factor2");
      const dp = pkeyGetBnBytes(ffi, pkey, "rsa-exponent1");
      const dq = pkeyGetBnBytes(ffi, pkey, "rsa-exponent2");
      const qi = pkeyGetBnBytes(ffi, pkey, "rsa-coefficient1");
      if (d !== undefined)
        fields.push('"d":' + JSON.stringify(bufferText(d, "base64url")));
      if (p !== undefined)
        fields.push('"p":' + JSON.stringify(bufferText(p, "base64url")));
      if (q !== undefined)
        fields.push('"q":' + JSON.stringify(bufferText(q, "base64url")));
      if (dp !== undefined)
        fields.push('"dp":' + JSON.stringify(bufferText(dp, "base64url")));
      if (dq !== undefined)
        fields.push('"dq":' + JSON.stringify(bufferText(dq, "base64url")));
      if (qi !== undefined)
        fields.push('"qi":' + JSON.stringify(bufferText(qi, "base64url")));
    }
    return "{" + fields.join(",") + "}";
  }
  if (baseId === EVP_PKEY_EC) {
    const curve = pkeyGetUtf8Param(ffi, pkey, "group");
    if (curve === undefined)
      throwOpenSSLError("Failed to export EC JWK", "ERR_CRYPTO_INVALID_JWK");
    const coordSize = ecCurveCoordSize(curve);
    const pad = coordSize > 0 ? coordSize : undefined;
    const x = pkeyGetBnBytes(ffi, pkey, "qx", pad);
    const y = pkeyGetBnBytes(ffi, pkey, "qy", pad);
    if (x === undefined || y === undefined)
      throwOpenSSLError("Failed to export EC JWK", "ERR_CRYPTO_INVALID_JWK");
    fields.push('"kty":"EC"');
    fields.push('"x":' + JSON.stringify(bufferText(x, "base64url")));
    fields.push('"y":' + JSON.stringify(bufferText(y, "base64url")));
    fields.push('"crv":' + JSON.stringify(curveToJwkCrv(curve)));
    if (isPrivate) {
      const d = pkeyGetBnBytes(ffi, pkey, "priv", pad);
      if (d !== undefined)
        fields.push('"d":' + JSON.stringify(bufferText(d, "base64url")));
    }
    return "{" + fields.join(",") + "}";
  }
  if (
    baseId === EVP_PKEY_ED25519 ||
    baseId === EVP_PKEY_ED448 ||
    baseId === EVP_PKEY_X25519 ||
    baseId === EVP_PKEY_X448
  ) {
    const crv =
      baseId === EVP_PKEY_ED25519
        ? "Ed25519"
        : baseId === EVP_PKEY_ED448
          ? "Ed448"
          : baseId === EVP_PKEY_X25519
            ? "X25519"
            : "X448";
    const pub = pkeyGetRawPublic(ffi, pkey);
    if (pub === undefined)
      throwOpenSSLError("Failed to export OKP JWK", "ERR_CRYPTO_INVALID_JWK");
    fields.push('"kty":"OKP"');
    fields.push('"crv":' + JSON.stringify(crv));
    fields.push('"x":' + JSON.stringify(bufferText(pub, "base64url")));
    if (isPrivate) {
      const priv = pkeyGetRawPrivate(ffi, pkey);
      if (priv !== undefined)
        fields.push('"d":' + JSON.stringify(bufferText(priv, "base64url")));
    }
    return "{" + fields.join(",") + "}";
  }
  plainCodedError(
    "JWK export is not supported for this key type",
    "ERR_CRYPTO_JWK_UNSUPPORTED_KEY_TYPE",
  );
}

export function generateKeyPairSyncHost(
  type: string,
  modulusLength: number,
  publicExponent: number,
  namedCurve: string,
  paramEncoding: string,
  hashAlgorithm: string,
  mgf1HashAlgorithm: string,
  saltLength: number,
): PKeyLifetime {
  const ffi = systemOpenSSL();
  const pkey = generateEvpKeyPair(
    ffi,
    type,
    modulusLength,
    publicExponent,
    namedCurve,
    paramEncoding,
    hashAlgorithm,
    mgf1HashAlgorithm,
    saltLength,
  );
  if (pkey === 0)
    throwOpenSSLError(
      "Key pair generation failed",
      "ERR_CRYPTO_OPERATION_FAILED",
    );
  return trackPKey(pkey, undefined);
}

export function adoptPKeyHost(pkeyAddress: number): PKeyLifetime {
  if (pkeyAddress === 0)
    plainCodedError("KeyObject is invalid", "ERR_CRYPTO_INVALID_STATE");
  return trackPKey(pkeyAddress, undefined);
}

export function generateKeyPairAsyncHost(
  type: string,
  modulusLength: number,
  publicExponent: number,
  namedCurve: string,
  paramEncoding: string,
  hashAlgorithm: string,
  mgf1HashAlgorithm: string,
  saltLength: number,
  callback: unknown,
): boolean {
  if (!hasBlockingJobs()) return false;
  return submitKeygenJob(
    type,
    modulusLength,
    publicExponent,
    namedCurve,
    paramEncoding,
    hashAlgorithm,
    mgf1HashAlgorithm,
    saltLength,
    (
      errorCode: string | null,
      errorMessage: string | null,
      pkeyAddress: number,
    ): void => {
      const core = programRealmCore();
      if (errorCode !== null || pkeyAddress === 0) {
        const err = createCodedRuntimeError(
          core.realm,
          core.hooks,
          "error",
          errorMessage ?? "Key pair generation failed",
          errorCode ?? "ERR_CRYPTO_OPERATION_FAILED",
          undefined,
          false,
        );
        invokeRealmCallback(callback, [err]);
        return;
      }
      invokeRealmCallback(callback, [null, pkeyAddress]);
    },
  );
}

export function finishSignStateEx(
  state: DigestLifetime,
  algorithm: string,
  pkeyState: PKeyLifetime | undefined,
  keyValue: unknown,
  passphrase: unknown,
  padding: number | undefined,
  saltLength: number | undefined,
  dsaEncoding: string | undefined,
  outputEncoding: string | undefined,
): unknown {
  if (digestFinished(state))
    plainCodedError(
      "Invalid state for operation signature",
      "ERR_CRYPTO_INVALID_STATE",
    );
  const ffi = systemOpenSSL();
  let resolved: { readonly pkey: number; readonly owned: boolean } | undefined =
    undefined;
  try {
    resolved = resolveTransientPkey(ffi, pkeyState, keyValue, passphrase, true);
    const pkey = resolved.pkey;
    let sig: Uint8Array;
    if (padding !== undefined || saltLength !== undefined) {
      const raw = digestSignWithOptions(
        ffi,
        state.address,
        algorithm,
        pkey,
        padding,
        saltLength,
      );
      if (raw === undefined)
        throwOpenSSLError("Signing failed", "ERR_CRYPTO_OPERATION_FAILED");
      sig = raw;
    } else {
      const size = EVP_PKEY_get_size(pkey);
      const out = new Uint8Array(size);
      signatureOutLenView.setUint32(0, size, true);
      ERR_clear_error();
      if (signFinal(ffi, state.address, out, signatureOutLen, pkey) !== 1)
        throwOpenSSLError("Signing failed", "ERR_CRYPTO_INVALID_STATE");
      const written = signatureOutLenView.getUint32(0, true);
      sig = written === out.length ? out : out.subarray(0, written);
    }
    if (dsaEncoding === "ieee-p1363" && pkeyBaseId(ffi, pkey) === EVP_PKEY_EC) {
      const coordLen = ecOrderByteLength(ffi, pkey);
      const converted = derToIeeeP1363(sig, coordLen);
      if (converted === undefined)
        plainCodedError(
          "Invalid ECDSA signature",
          "ERR_CRYPTO_OPERATION_FAILED",
        );
      sig = converted;
    }
    return formatBufferOutput(sig, outputEncoding);
  } finally {
    if (resolved !== undefined && resolved.owned) EVP_PKEY_free(resolved.pkey);
    recycleDigest(state);
  }
}

export function finishVerifyStateEx(
  state: DigestLifetime,
  algorithm: string,
  pkeyState: PKeyLifetime | undefined,
  keyValue: unknown,
  passphrase: unknown,
  signatureValue: unknown,
  signatureEncoding: string | undefined,
  padding: number | undefined,
  saltLength: number | undefined,
  dsaEncoding: string | undefined,
): boolean {
  if (digestFinished(state))
    plainCodedError(
      "Invalid state for operation signature",
      "ERR_CRYPTO_INVALID_STATE",
    );
  const ffi = systemOpenSSL();
  let resolved: { readonly pkey: number; readonly owned: boolean } | undefined =
    undefined;
  try {
    resolved = resolveTransientPkey(
      ffi,
      pkeyState,
      keyValue,
      passphrase,
      false,
    );
    const pkey = resolved.pkey;
    const sigSlice = borrowByteSlice(
      signatureValue,
      signatureEncoding,
      false,
      keyScratch,
      "signature",
    );
    let sigBytes =
      sigSlice.length === sigSlice.bytes.length
        ? sigSlice.bytes
        : sigSlice.bytes.subarray(0, sigSlice.length);
    if (dsaEncoding === "ieee-p1363" && pkeyBaseId(ffi, pkey) === EVP_PKEY_EC) {
      const coordLen = ecOrderByteLength(ffi, pkey);
      const converted = ieeeP1363ToDer(sigBytes, coordLen);
      if (converted === undefined) return false;
      sigBytes = converted;
    }
    if (padding !== undefined || saltLength !== undefined) {
      const status = digestVerifyWithOptions(
        ffi,
        state.address,
        algorithm,
        pkey,
        sigBytes,
        padding,
        saltLength,
      );
      return status === 1;
    }
    const status = verifyFinal(
      ffi,
      state.address,
      sigBytes,
      sigBytes.length,
      pkey,
    );
    if (status !== 1) ERR_clear_error();
    return status === 1;
  } finally {
    if (resolved !== undefined && resolved.owned) EVP_PKEY_free(resolved.pkey);
    recycleDigest(state);
  }
}

export function oneShotSignHost(
  algorithm: string | undefined,
  data: unknown,
  pkeyState: PKeyLifetime | undefined,
  keyValue: unknown,
  passphrase: unknown,
  padding: number | undefined,
  saltLength: number | undefined,
  dsaEncoding: string | undefined,
): unknown {
  const ffi = systemOpenSSL();
  const input = copyToBytes(data, true, "data");
  let resolved: { readonly pkey: number; readonly owned: boolean } | undefined =
    undefined;
  try {
    resolved = resolveTransientPkey(ffi, pkeyState, keyValue, passphrase, true);
    const pkey = resolved.pkey;
    let sig = oneShotSign(ffi, algorithm, input, pkey, padding, saltLength);
    if (sig === undefined)
      throwOpenSSLError("Signing failed", "ERR_CRYPTO_OPERATION_FAILED");
    if (dsaEncoding === "ieee-p1363" && pkeyBaseId(ffi, pkey) === EVP_PKEY_EC) {
      const coordLen = ecOrderByteLength(ffi, pkey);
      const converted = derToIeeeP1363(sig, coordLen);
      if (converted === undefined)
        plainCodedError(
          "Invalid ECDSA signature",
          "ERR_CRYPTO_OPERATION_FAILED",
        );
      sig = converted;
    }
    return adoptNodeBuffer(programRealmCore(), sig);
  } finally {
    if (resolved !== undefined && resolved.owned) EVP_PKEY_free(resolved.pkey);
  }
}

export function oneShotVerifyHost(
  algorithm: string | undefined,
  data: unknown,
  pkeyState: PKeyLifetime | undefined,
  keyValue: unknown,
  passphrase: unknown,
  sigValue: unknown,
  padding: number | undefined,
  saltLength: number | undefined,
  dsaEncoding: string | undefined,
): boolean {
  const ffi = systemOpenSSL();
  const input = copyToBytes(data, true, "data");
  let sigBytes = copyToBytes(sigValue, true, "signature");
  let resolved: { readonly pkey: number; readonly owned: boolean } | undefined =
    undefined;
  try {
    resolved = resolveTransientPkey(
      ffi,
      pkeyState,
      keyValue,
      passphrase,
      false,
    );
    const pkey = resolved.pkey;
    if (dsaEncoding === "ieee-p1363" && pkeyBaseId(ffi, pkey) === EVP_PKEY_EC) {
      const coordLen = ecOrderByteLength(ffi, pkey);
      const converted = ieeeP1363ToDer(sigBytes, coordLen);
      if (converted === undefined) return false;
      sigBytes = converted;
    }
    const status = oneShotVerify(
      ffi,
      algorithm,
      input,
      pkey,
      sigBytes,
      padding,
      saltLength,
    );
    return status === 1;
  } finally {
    if (resolved !== undefined && resolved.owned) EVP_PKEY_free(resolved.pkey);
  }
}

export function publicEncryptHost(
  pkeyState: PKeyLifetime | undefined,
  keyValue: unknown,
  passphrase: unknown,
  data: unknown,
  padding: number,
  oaepHash: string | undefined,
  oaepLabel: unknown,
): unknown {
  const ffi = systemOpenSSL();
  const input = copyToBytes(data, true, "buffer");
  const label =
    oaepLabel === undefined || oaepLabel === null
      ? undefined
      : copyToBytes(oaepLabel, true, "oaepLabel");
  let resolved: { readonly pkey: number; readonly owned: boolean } | undefined =
    undefined;
  try {
    resolved = resolveTransientPkey(
      ffi,
      pkeyState,
      keyValue,
      passphrase,
      false,
    );
    const out = pkeyPublicEncrypt(
      ffi,
      resolved.pkey,
      input,
      padding,
      oaepHash,
      label,
    );
    if (out === undefined)
      throwOpenSSLError(
        "Public encryption failed",
        "ERR_CRYPTO_OPERATION_FAILED",
      );
    return adoptNodeBuffer(programRealmCore(), out);
  } finally {
    if (resolved !== undefined && resolved.owned) EVP_PKEY_free(resolved.pkey);
  }
}

export function privateDecryptHost(
  pkeyState: PKeyLifetime | undefined,
  keyValue: unknown,
  passphrase: unknown,
  data: unknown,
  padding: number,
  oaepHash: string | undefined,
  oaepLabel: unknown,
): unknown {
  const ffi = systemOpenSSL();
  const input = copyToBytes(data, true, "buffer");
  const label =
    oaepLabel === undefined || oaepLabel === null
      ? undefined
      : copyToBytes(oaepLabel, true, "oaepLabel");
  let resolved: { readonly pkey: number; readonly owned: boolean } | undefined =
    undefined;
  try {
    resolved = resolveTransientPkey(ffi, pkeyState, keyValue, passphrase, true);
    const out = pkeyPrivateDecrypt(
      ffi,
      resolved.pkey,
      input,
      padding,
      oaepHash,
      label,
    );
    if (out === undefined)
      throwOpenSSLError(
        "Private decryption failed",
        "ERR_CRYPTO_OPERATION_FAILED",
      );
    return adoptNodeBuffer(programRealmCore(), out);
  } finally {
    if (resolved !== undefined && resolved.owned) EVP_PKEY_free(resolved.pkey);
  }
}

export function diffieHellmanHost(
  privState: PKeyLifetime,
  pubState: PKeyLifetime,
): unknown {
  const ffi = systemOpenSSL();
  const out = pkeyDeriveSecret(ffi, privState.address, pubState.address);
  if (out === undefined)
    throwOpenSSLError("Diffie-Hellman failed", "ERR_CRYPTO_OPERATION_FAILED");
  return adoptNodeBuffer(programRealmCore(), out);
}

export function createEcdhHost(
  curveName: string,
  owner: unknown,
): EcdhLifetime {
  const ffi = systemOpenSSL();
  const ecKey = createEcdhKey(ffi, curveName);
  if (ecKey === 0)
    typeError("Invalid EC curve name", "ERR_CRYPTO_ECDH_INVALID_CURVE_NAME");
  return trackEcdh(ecKey, owner);
}

export function ecdhGenerateKeysHost(
  state: EcdhLifetime,
  encoding: string | undefined,
  form: number,
): unknown {
  const ffi = systemOpenSSL();
  if (!ecdhGenerateKeys(ffi, state.address))
    throwOpenSSLError(
      "Failed to generate ECDH keys",
      "ERR_CRYPTO_OPERATION_FAILED",
    );
  const pub = ecdhGetPublicKey(ffi, state.address, form);
  if (pub === undefined)
    throwOpenSSLError(
      "Failed to export ECDH public key",
      "ERR_CRYPTO_OPERATION_FAILED",
    );
  return formatBufferOutput(pub, encoding);
}

export function ecdhGetPublicKeyHost(
  state: EcdhLifetime,
  encoding: string | undefined,
  form: number,
): unknown {
  const ffi = systemOpenSSL();
  const pub = ecdhGetPublicKey(ffi, state.address, form);
  if (pub === undefined)
    plainCodedError(
      "Failed to get ECDH public key",
      "ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY",
    );
  return formatBufferOutput(pub, encoding);
}

export function ecdhGetPrivateKeyHost(
  state: EcdhLifetime,
  encoding: string | undefined,
): unknown {
  const ffi = systemOpenSSL();
  const priv = ecdhGetPrivateKey(ffi, state.address);
  if (priv === undefined)
    plainCodedError(
      "Failed to get ECDH private key",
      "ERR_CRYPTO_INVALID_STATE",
    );
  return formatBufferOutput(priv, encoding);
}

export function ecdhSetPrivateKeyHost(
  state: EcdhLifetime,
  privValue: unknown,
  encoding: string | undefined,
): void {
  const ffi = systemOpenSSL();
  const slice = borrowByteSlice(privValue, encoding, true, keyScratch, "key");
  const privBytes =
    slice.length === slice.bytes.length
      ? slice.bytes
      : slice.bytes.subarray(0, slice.length);
  if (!ecdhSetPrivateKey(ffi, state.address, privBytes))
    throwOpenSSLError(
      "Private key is not valid for specified curve.",
      "ERR_CRYPTO_INVALID_KEYVAL",
    );
}

export function ecdhComputeSecretHost(
  state: EcdhLifetime,
  otherPub: unknown,
  inputEncoding: string | undefined,
  outputEncoding: string | undefined,
): unknown {
  const ffi = systemOpenSSL();
  const slice = borrowByteSlice(
    otherPub,
    inputEncoding,
    true,
    keyScratch,
    "otherPublicKey",
  );
  const pubBytes =
    slice.length === slice.bytes.length
      ? slice.bytes
      : slice.bytes.subarray(0, slice.length);
  const secret = ecdhComputeSecret(ffi, state.address, pubBytes);
  if (secret === undefined)
    plainCodedError(
      "Public key is not valid for specified curve",
      "ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY",
    );
  return formatBufferOutput(secret, outputEncoding);
}
