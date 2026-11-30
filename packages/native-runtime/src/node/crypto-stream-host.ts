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
  EVP_MD_CTX_new,
  EVP_MD_CTX_free,
  EVP_DigestSignInit,
  EVP_DigestVerifyInit,
  EVP_DigestSign,
  EVP_DigestVerify,
  PKCS5_PBKDF2_HMAC,
} from "tint:c/openssl3";
import { allocate, release, address } from "tint:ffi";
import { memcpy$into } from "tint:c/memory";
import { encodeUTF8 } from "@tint/foundation/text/text-encoding";
import { systemOpenSSL } from "./openssl.ts";
import { bytes } from "./fs-syscalls.ts";
import { adoptNodeBuffer } from "./buffer.ts";
import { programRealmCore } from "@tint/js-runtime/objects";
import { codedError } from "./errors.ts";
import {
  openDigest,
  trackDigest,
  updateDigest,
  finishDigestAs,
  freeDigest,
  type DigestLifetime,
  randomBytes as nativeRandom,
} from "./crypto.ts";

export function randomBytes(length: number): unknown {
  return adoptNodeBuffer(programRealmCore(), nativeRandom(length));
}

export function createStreamDigest(
  algorithm: string,
  key: unknown,
  owner: unknown,
): DigestLifetime {
  const result = openDigest(
    algorithm,
    key === undefined ? undefined : bytes(key),
  );
  trackDigest(result, owner);
  return result;
}
export function writeStreamDigest(state: DigestLifetime, data: unknown): void {
  updateDigest(state, bytes(data), undefined);
}
export function finishStreamDigest(
  state: DigestLifetime,
  encoding: string | undefined,
): unknown {
  const result = finishDigestAs(state, encoding);
  return typeof result === "string"
    ? result
    : adoptNodeBuffer(programRealmCore(), result);
}
export function destroyStreamDigest(state: DigestLifetime): void {
  freeDigest(state);
}

function cryptoError(message: string, code: string): never {
  ERR_clear_error();
  throw codedError(message, code, 0);
}
export function createCipherState(
  algorithm: string,
  keyValue: unknown,
  ivValue: unknown,
  encrypt: boolean,
  variableIV: boolean,
): number {
  systemOpenSSL();
  const cipher = EVP_get_cipherbyname(algorithm);
  if (cipher === 0) cryptoError("Unknown cipher", "ERR_CRYPTO_UNKNOWN_CIPHER");
  const key = bytes(keyValue);
  const iv = bytes(ivValue);
  if (key.length !== EVP_CIPHER_get_key_length(cipher))
    cryptoError("Invalid key length", "ERR_CRYPTO_INVALID_KEYLEN");
  if (
    (!variableIV && iv.length !== EVP_CIPHER_get_iv_length(cipher)) ||
    (variableIV && iv.length === 0)
  )
    cryptoError("Invalid initialization vector", "ERR_CRYPTO_INVALID_IV");
  const ctx: number = EVP_CIPHER_CTX_new();
  if (ctx === 0)
    cryptoError("Cipher context allocation failed", "ERR_CRYPTO_INVALID_STATE");
  const block = allocate(Math.max(1, key.length + iv.length));
  const base: number = address(block);
  const direction = encrypt ? 1 : 0;
  try {
    if (key.length > 0) memcpy$into(base, key, key.length);
    if (iv.length > 0) memcpy$into(base + key.length, iv, iv.length);
    if (
      EVP_CipherInit_ex2(ctx, cipher, 0, 0, direction, 0) !== 1 ||
      (variableIV && EVP_CIPHER_CTX_ctrl$null(ctx, 9, iv.length, 0) !== 1) ||
      EVP_CipherInit_ex2(
        ctx,
        0,
        base,
        iv.length === 0 ? 0 : base + key.length,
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
    block.fill(0);
    release(block);
  }
}
export function closeCipherState(ctx: number): void {
  EVP_CIPHER_CTX_free(ctx);
}
export function cipherData(
  ctx: number,
  value: unknown,
  final: boolean,
  aead: boolean,
): unknown {
  const data = bytes(value);
  const out = new Uint8Array(data.length + 64);
  const length = new Uint8Array(4);
  const status = final
    ? EVP_CipherFinal_ex(ctx, out, length)
    : EVP_CipherUpdate(ctx, out, length, data, data.length);
  if (status !== 1)
    cryptoError(
      final
        ? aead
          ? "Unsupported state or unable to authenticate data"
          : "bad decrypt"
        : "Cipher update failed",
      final && !aead ? "ERR_OSSL_BAD_DECRYPT" : "ERR_CRYPTO_INVALID_STATE",
    );
  return adoptNodeBuffer(
    programRealmCore(),
    out.subarray(0, new DataView(length.buffer).getUint32(0, true)),
  );
}
export function cipherPadding(ctx: number, enabled: boolean): void {
  if (EVP_CIPHER_CTX_set_padding(ctx, enabled ? 1 : 0) !== 1)
    cryptoError("Cannot set auto padding", "ERR_CRYPTO_INVALID_STATE");
}
export function cipherAAD(ctx: number, value: unknown): void {
  const data = bytes(value);
  if (EVP_CipherUpdate$aad(ctx, 0, new Uint8Array(4), data, data.length) !== 1)
    cryptoError(
      "Invalid state for operation setAAD",
      "ERR_CRYPTO_INVALID_STATE",
    );
}
export function cipherTag(ctx: number, value: unknown, get: boolean): void {
  const data = bytes(value);
  if (EVP_CIPHER_CTX_ctrl(ctx, get ? 16 : 17, data.length, data) !== 1)
    cryptoError("Invalid authentication tag", "ERR_CRYPTO_INVALID_AUTH_TAG");
}

function digestForSignature(algorithm: string): number {
  systemOpenSSL();
  const digest = EVP_get_digestbyname(encodeUTF8(algorithm + "\0"));
  if (digest === 0)
    cryptoError("Invalid digest: " + algorithm, "ERR_CRYPTO_INVALID_DIGEST");
  return digest;
}
export function validateSignatureDigest(algorithm: string): void {
  digestForSignature(algorithm);
}
function pem(value: unknown, privateKey: boolean): number {
  const key = bytes(value);
  const block = allocate(Math.max(1, key.length));
  const base: number = address(block);
  let bio = 0;
  try {
    if (key.length > 0) memcpy$into(base, key, key.length);
    bio = BIO_new_mem_buf(base, key.length);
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
export function signBytes(
  algorithm: string,
  inputValue: unknown,
  keyValue: unknown,
): unknown {
  const digest = digestForSignature(algorithm);
  const input = bytes(inputValue);
  const key = pem(keyValue, true);
  const ctx = EVP_MD_CTX_new();
  try {
    if (ctx === 0 || EVP_DigestSignInit(ctx, 0, digest, 0, key) !== 1)
      cryptoError("Signing initialization failed", "ERR_CRYPTO_INVALID_STATE");
    const length = new Uint8Array(8);
    const size = EVP_PKEY_get_size(key);
    const out = new Uint8Array(size);
    const view = new DataView(length.buffer);
    view.setUint32(0, size, true);
    if (EVP_DigestSign(ctx, out, length, input, input.length) !== 1)
      cryptoError("Signing failed", "ERR_CRYPTO_INVALID_STATE");
    return adoptNodeBuffer(
      programRealmCore(),
      out.subarray(0, view.getUint32(0, true)),
    );
  } finally {
    if (ctx !== 0) EVP_MD_CTX_free(ctx);
    EVP_PKEY_free(key);
  }
}
export function verifyBytes(
  algorithm: string,
  inputValue: unknown,
  keyValue: unknown,
  signatureValue: unknown,
): boolean {
  const digest = digestForSignature(algorithm);
  const input = bytes(inputValue);
  const signature = bytes(signatureValue);
  const key = pem(keyValue, false);
  const ctx = EVP_MD_CTX_new();
  try {
    if (ctx === 0 || EVP_DigestVerifyInit(ctx, 0, digest, 0, key) !== 1)
      cryptoError(
        "Verification initialization failed",
        "ERR_CRYPTO_INVALID_STATE",
      );
    const status = EVP_DigestVerify(
      ctx,
      signature,
      signature.length,
      input,
      input.length,
    );
    if (status !== 1) ERR_clear_error();
    return status === 1;
  } finally {
    if (ctx !== 0) EVP_MD_CTX_free(ctx);
    EVP_PKEY_free(key);
  }
}

export function deriveKey(
  passwordValue: unknown,
  saltValue: unknown,
  iterations: number,
  size: number,
  algorithm: string,
): unknown {
  const digest = digestForSignature(algorithm);
  const password = bytes(passwordValue);
  const salt = bytes(saltValue);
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
