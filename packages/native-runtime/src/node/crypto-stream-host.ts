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
} from "tint:c/openssl3";
import { allocate, release, address } from "tint:ffi";
import { memcpy$into } from "tint:c/memory";
import { asciiEndOfText, copyLatin1 } from "@tint/foundation/text/latin1";
import { encodeUTF8 } from "@tint/foundation/text/text-encoding";
import { writeUTF8Bytes } from "@tint/foundation/text/utf8";
import { byteStorageData } from "@tint/js-runtime/bytes";
import {
  createCodedRuntimeError,
  exoticSlots,
  programRealmCore,
  projectArrayBufferViewRange,
  typedArrayElementWidth,
  viewObjectValue,
  type OrdinaryObject,
  type ScriptPropertyKey,
} from "@tint/js-runtime/objects";
import {
  bufferBytes,
  bufferEncoding,
  bufferText,
  type NodeBufferEncoding,
} from "./buffer-codecs.ts";
import { adoptNodeBuffer } from "./buffer.ts";
import { codedError } from "./errors.ts";
import { signFinal, systemOpenSSL, verifyFinal } from "./openssl.ts";
import {
  digestFinished,
  finishDigestAs,
  freeDigest,
  openDigest,
  openDigestWithKey,
  randomBytes as nativeRandom,
  recycleDigest,
  trackDigest,
  updateDigest,
  type DigestLifetime,
} from "./crypto.ts";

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

function typeError(message: string, code: string): never {
  const core = programRealmCore();
  throw createCodedRuntimeError(
    core.realm,
    core.hooks,
    "type",
    message,
    code,
    undefined,
    false,
  );
}

function cryptoError(message: string, code: string): never {
  ERR_clear_error();
  throw codedError(message, code, 0);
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
  return typeError(
    'The "data" argument must be of type a string, Buffer, TypedArray or DataView',
    "ERR_INVALID_ARG_TYPE",
  );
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
): ByteSlice {
  const input = borrowInput(value, allowArrayBuffer);
  if (typeof input === "string")
    return encodeStringWindow(input, encoding, scratch);
  return { bytes: input, length: input.length };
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

function requireAlgorithm(algorithm: unknown): string {
  if (typeof algorithm !== "string")
    return typeError(
      'The "algorithm" argument must be of type a string',
      "ERR_INVALID_ARG_TYPE",
    );
  return algorithm;
}

export function oneShotHash(
  algorithm: unknown,
  data: unknown,
  encoding: string | undefined,
): unknown {
  const name = requireAlgorithm(algorithm);
  const outEncoding =
    encoding === undefined || encoding === "buffer" ? undefined : encoding;
  if (outEncoding !== undefined && bufferEncoding(outEncoding) === undefined)
    typeError("Unknown encoding: " + outEncoding, "ERR_UNKNOWN_ENCODING");
  const input = borrowInput(data, false);
  const state = openDigest(name, undefined);
  try {
    updateDigest(state, input, undefined);
    const result = finishDigestAs(state, outEncoding);
    return typeof result === "string"
      ? result
      : adoptNodeBuffer(programRealmCore(), result);
  } catch (error) {
    freeDigest(state);
    throw error;
  }
}

export function createStreamDigest(
  algorithm: unknown,
  key: unknown,
  keyEncoding: string | undefined,
  owner: unknown,
): DigestLifetime {
  const name = requireAlgorithm(algorithm);
  if (key === undefined) {
    const result = openDigest(name, undefined);
    trackDigest(result, owner);
    return result;
  }
  const slice = borrowByteSlice(key, keyEncoding, true, keyScratch);
  const result = openDigestWithKey(name, slice.bytes, slice.length, true);
  trackDigest(result, owner);
  return result;
}

export function writeStreamDigest(
  state: DigestLifetime,
  data: unknown,
  encoding: string | undefined,
): void {
  const input = borrowInput(data, false);
  updateDigest(state, input, encoding);
}

export function finishStreamDigest(
  state: DigestLifetime,
  encoding: string | undefined,
): unknown {
  const result = finishDigestAs(
    state,
    encoding === "buffer" ? undefined : encoding,
  );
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
  if (cipher === 0) cryptoError("Unknown cipher", "ERR_CRYPTO_UNKNOWN_CIPHER");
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
): number {
  const cipher = resolveCipher(algorithm);
  const keySlice = borrowByteSlice(keyValue, keyEncoding, true, keyScratch);
  const key = keySlice.bytes;
  const keyLen = keySlice.length;
  let iv: Uint8Array = emptyBytes;
  let ivLen = 0;
  if (ivValue !== null && ivValue !== undefined) {
    const ivInput = borrowInput(ivValue, true);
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
    cryptoError("Invalid key length", "ERR_CRYPTO_INVALID_KEYLEN");
  if (
    (!variableIV && ivLen !== EVP_CIPHER_get_iv_length(cipher)) ||
    (variableIV && ivLen === 0)
  )
    cryptoError("Invalid initialization vector", "ERR_CRYPTO_INVALID_IV");
  const ctx: number = EVP_CIPHER_CTX_new();
  if (ctx === 0)
    cryptoError("Cipher context allocation failed", "ERR_CRYPTO_INVALID_STATE");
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
      cryptoError("Cipher initialization failed", "ERR_CRYPTO_INVALID_STATE");
    return ctx;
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

export function closeCipherState(ctx: number): void {
  EVP_CIPHER_CTX_free(ctx);
}

export function cipherData(
  ctx: number,
  value: unknown,
  inputEncoding: string | undefined,
  final: boolean,
  aead: boolean,
  outputEncoding: string | undefined,
): unknown {
  let data: Uint8Array = emptyBytes;
  let dataLen = 0;
  if (!final) {
    const slice = borrowByteSlice(value, inputEncoding, false, keyScratch);
    data = slice.bytes;
    dataLen = slice.length;
  }
  const useScratch = dataLen <= 4096;
  const out = useScratch ? cipherOutScratch : new Uint8Array(dataLen + 64);
  const status = final
    ? EVP_CipherFinal_ex(ctx, out, cipherOutLen)
    : EVP_CipherUpdate(ctx, out, cipherOutLen, data, dataLen);
  if (status !== 1)
    cryptoError(
      final
        ? aead
          ? "Unsupported state or unable to authenticate data"
          : "bad decrypt"
        : "Cipher update failed",
      final && !aead ? "ERR_OSSL_BAD_DECRYPT" : "ERR_CRYPTO_INVALID_STATE",
    );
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

export function cipherPadding(ctx: number, enabled: boolean): void {
  if (EVP_CIPHER_CTX_set_padding(ctx, enabled ? 1 : 0) !== 1)
    cryptoError("Cannot set auto padding", "ERR_CRYPTO_INVALID_STATE");
}

export function cipherAAD(
  ctx: number,
  value: unknown,
  encoding: string | undefined,
): void {
  const slice = borrowByteSlice(value, encoding, false, keyScratch);
  if (
    EVP_CipherUpdate$aad(ctx, 0, cipherOutLen, slice.bytes, slice.length) !== 1
  )
    cryptoError(
      "Invalid state for operation setAAD",
      "ERR_CRYPTO_INVALID_STATE",
    );
}

export function cipherGetTag(ctx: number, size: number): unknown {
  const tag = new Uint8Array(size);
  if (EVP_CIPHER_CTX_ctrl(ctx, 16, size, tag) !== 1)
    cryptoError("Invalid authentication tag", "ERR_CRYPTO_INVALID_AUTH_TAG");
  return adoptNodeBuffer(programRealmCore(), tag);
}

export function cipherSetTag(ctx: number, value: unknown): void {
  const slice = borrowByteSlice(value, undefined, false, keyScratch);
  if (EVP_CIPHER_CTX_ctrl(ctx, 17, slice.length, slice.bytes) !== 1)
    cryptoError("Invalid authentication tag", "ERR_CRYPTO_INVALID_AUTH_TAG");
}

function digestForSignature(algorithm: string): number {
  systemOpenSSL();
  const digest = EVP_get_digestbyname(encodeUTF8(algorithm + "\0"));
  if (digest === 0)
    cryptoError("Invalid digest: " + algorithm, "ERR_CRYPTO_INVALID_DIGEST");
  return digest;
}

function pem(value: unknown, privateKey: boolean): number {
  const slice = borrowByteSlice(value, undefined, true, keyScratch);
  const keyLen = slice.length;
  const block = allocate(Math.max(1, keyLen));
  const base: number = address(block);
  let bio = 0;
  try {
    if (keyLen > 0) memcpy$into(base, slice.bytes, keyLen);
    bio = BIO_new_mem_buf(base, keyLen);
    if (bio === 0) cryptoError("Cannot read key", "ERR_OSSL_UNSUPPORTED");
    const result = privateKey
      ? PEM_read_bio_PrivateKey(bio, 0, 0, 0)
      : PEM_read_bio_PUBKEY(bio, 0, 0, 0);
    if (result === 0)
      cryptoError("Cannot read PEM key", "ERR_OSSL_UNSUPPORTED");
    return result;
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
  const result = openDigestWithKey(algorithm, undefined, 0, true);
  trackDigest(result, owner);
  return result;
}

export function writeSignatureState(
  state: DigestLifetime,
  data: unknown,
  encoding: string | undefined,
): void {
  if (digestFinished(state))
    cryptoError(
      "Invalid state for operation update",
      "ERR_CRYPTO_INVALID_STATE",
    );
  const input = borrowInput(data, false);
  updateDigest(state, input, encoding);
}

export function finishSignState(
  state: DigestLifetime,
  keyValue: unknown,
  outputEncoding: string | undefined,
): unknown {
  if (digestFinished(state))
    cryptoError(
      "Invalid state for operation signature",
      "ERR_CRYPTO_INVALID_STATE",
    );
  let key = 0;
  try {
    key = pem(keyValue, true);
    const size = EVP_PKEY_get_size(key);
    const out = new Uint8Array(size);
    signatureOutLenView.setUint32(0, size, true);
    if (
      signFinal(systemOpenSSL(), state.address, out, signatureOutLen, key) !== 1
    )
      cryptoError("Signing failed", "ERR_CRYPTO_INVALID_STATE");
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
    cryptoError(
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

export function deriveKey(
  passwordValue: unknown,
  saltValue: unknown,
  iterations: number,
  size: number,
  algorithm: string,
): unknown {
  const digest = digestForSignature(algorithm);
  const passwordInput = borrowInput(passwordValue, true);
  const password =
    typeof passwordInput === "string"
      ? encodeUTF8(passwordInput)
      : passwordInput;
  const saltInput = borrowInput(saltValue, true);
  const salt =
    typeof saltInput === "string" ? encodeUTF8(saltInput) : saltInput;
  const result = new Uint8Array(size);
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
    cryptoError("PBKDF2 failed", "ERR_CRYPTO_INVALID_STATE");
  return adoptNodeBuffer(programRealmCore(), result);
}
