// System OpenSSL selected by the Node crypto adapter. Bind against the chosen
// handle so opaque contexts and their deleters always use the same library.
import { TARGET_AAPCS64 } from "tint:c/dl";
import {
  closeLibrary,
  cStringAt,
  findSymbol,
  foreignFunction,
  invoke,
  openLibrary,
  openProgram,
  registerOptionalLibrary,
  resultNumber,
  setBytes,
  setNumber,
  type ForeignFunction,
  type ForeignType,
  type LibraryHandle,
} from "tint:ffi/unsafe";
import {
  createUTF8Decoder,
  decodeUTF8,
  encodeUTF8,
} from "@tint/foundation/text/text-encoding";
import { codedError } from "./errors.ts";

const voidType: ForeignType = { kind: "void" };
const pointer: ForeignType = { kind: "pointer", pointee: voidType };
const integer: ForeignType = { kind: "scalar", scalar: "i32" };
const major: ForeignType = { kind: "scalar", scalar: "u32" };
const i64Type: ForeignType = { kind: "scalar", scalar: "i64" };
const u64Type: ForeignType = { kind: "scalar", scalar: "u64" };
const usizeType: ForeignType = { kind: "scalar", scalar: "usize" };

function bind(
  library: LibraryHandle,
  name: string,
  result: ForeignType,
  parameters: readonly ForeignType[],
): ForeignFunction {
  return foreignFunction(findSymbol(library, name), {
    parameters,
    result,
    fixedParameters: parameters.length,
    callClass: "leaf",
    errno: "none",
  });
}

function environment(name: string): string | undefined {
  const program = openProgram();
  try {
    const getenv = bind(program, "getenv", pointer, [pointer]);
    setBytes(getenv, 0, encodeUTF8(name + String.fromCharCode(0)));
    invoke(getenv);
    const value = resultNumber(getenv);
    return value === 0 ? undefined : cStringAt(value);
  } finally {
    closeLibrary(program);
  }
}

function resolveMacLibrary(path: string): string {
  if (
    !path.startsWith("/") ||
    !path.endsWith("/libcrypto.3.dylib") ||
    path.startsWith("/usr/lib/") ||
    path.includes(String.fromCharCode(0))
  )
    throw new Error(
      "expected an absolute path to libcrypto.3.dylib outside /usr/lib",
    );
  const program = openProgram();
  try {
    const realpath = bind(program, "realpath", pointer, [pointer, pointer]);
    const result = new Uint8Array(1024); // PATH_MAX on Darwin.
    setBytes(realpath, 0, encodeUTF8(path + String.fromCharCode(0)));
    setBytes(realpath, 1, result);
    invoke(realpath);
    if (resultNumber(realpath) === 0)
      throw new Error("could not resolve library path");
    let end = 0;
    while (end < result.length && result[end] !== 0) end++;
    const filename = decodeUTF8(
      createUTF8Decoder(false, true),
      result.subarray(0, end),
    );
    if (
      filename === undefined ||
      filename.startsWith("/usr/lib/") ||
      !filename.endsWith("/libcrypto.3.dylib")
    )
      throw new Error("library path does not resolve to an OpenSSL 3 dylib");
    return filename;
  } finally {
    closeLibrary(program);
  }
}

export interface OpenSSL {
  readonly handle: LibraryHandle;
  readonly path: string;
  readonly libraryContext: number;
  readonly digestFetch: ForeignFunction;
  readonly digestFree: ForeignFunction;
  readonly digestIsA: ForeignFunction;
  readonly digestName: ForeignFunction;
  readonly digestSize: ForeignFunction;
  readonly mdCtxCopyEx: ForeignFunction;
  readonly digestFinalXOF: ForeignFunction;
  readonly clearErrors: ForeignFunction;
  readonly errGetError: ForeignFunction;
  readonly errErrorStringN: ForeignFunction;
  readonly errLibErrorString: ForeignFunction;
  readonly errReasonErrorString: ForeignFunction;
  readonly pbkdf2: ForeignFunction;
  readonly pbeScrypt: ForeignFunction;
  readonly hmacOneShot: ForeignFunction;
  readonly cryptoMemcmp: ForeignFunction;
  readonly randBytesEx: ForeignFunction;
  readonly setThreadContext: ForeignFunction;
  readonly signFinal: ForeignFunction;
  readonly verifyFinal: ForeignFunction;
  readonly bioCtrl: ForeignFunction;
  readonly pemReadBioRSAPublicKey: ForeignFunction;
  readonly rsaFree: ForeignFunction;
  readonly pkeyNew: ForeignFunction;
  readonly pkeySet1RSA: ForeignFunction;
  readonly pemReadBioX509: ForeignFunction;
  readonly x509GetPubkey: ForeignFunction;
  readonly x509Free: ForeignFunction;
}

export interface OpenSSLErrorInfo {
  readonly message: string;
  readonly code: string;
  readonly library: string | undefined;
  readonly reason: string | undefined;
}

function loadLibrary(path: string): OpenSSL {
  const resolved = TARGET_AAPCS64 === 0 ? resolveMacLibrary(path) : path;
  const library = openLibrary(resolved);
  try {
    const version = bind(library, "OPENSSL_version_major", major, []);
    invoke(version);
    if (resultNumber(version) !== 3)
      throw new Error("expected OpenSSL major version 3");
    const contextNew = bind(library, "OSSL_LIB_CTX_new", pointer, []);
    const contextFree = bind(library, "OSSL_LIB_CTX_free", voidType, [pointer]);
    const loadProvider = bind(library, "OSSL_PROVIDER_load", pointer, [
      pointer,
      pointer,
    ]);
    for (const symbol of [
      "RAND_bytes_ex",
      "EVP_get_digestbyname",
      "EVP_md_null",
      "EVP_MD_CTX_new",
      "EVP_MD_CTX_free",
      "EVP_MD_CTX_reset",
      "EVP_MD_get_flags",
      "EVP_DigestInit_ex2",
      "EVP_DigestUpdate",
      "EVP_DigestFinal_ex",
      "HMAC_CTX_new",
      "HMAC_CTX_free",
      "HMAC_CTX_reset",
      "HMAC_Init_ex",
      "HMAC_Update",
      "HMAC_Final",
      "EVP_SignFinal",
      "EVP_VerifyFinal",
    ]) {
      if (symbol === undefined || findSymbol(library, symbol) === 0)
        throw new Error("OpenSSL symbol is unavailable");
    }
    const backend: OpenSSL = {
      handle: library,
      path: resolved,
      libraryContext: 0,
      digestFetch: bind(library, "EVP_MD_fetch", pointer, [
        pointer,
        pointer,
        pointer,
      ]),
      digestFree: bind(library, "EVP_MD_free", voidType, [pointer]),
      digestIsA: bind(library, "EVP_MD_is_a", integer, [pointer, pointer]),
      digestName: bind(library, "EVP_MD_get0_name", pointer, [pointer]),
      digestSize: bind(library, "EVP_MD_get_size", integer, [pointer]),
      mdCtxCopyEx: bind(library, "EVP_MD_CTX_copy_ex", integer, [
        pointer,
        pointer,
      ]),
      digestFinalXOF: bind(library, "EVP_DigestFinalXOF", integer, [
        pointer,
        pointer,
        usizeType,
      ]),
      clearErrors: bind(library, "ERR_clear_error", voidType, []),
      errGetError: bind(library, "ERR_get_error", u64Type, []),
      errErrorStringN: bind(library, "ERR_error_string_n", voidType, [
        u64Type,
        pointer,
        usizeType,
      ]),
      errLibErrorString: bind(library, "ERR_lib_error_string", pointer, [
        u64Type,
      ]),
      errReasonErrorString: bind(library, "ERR_reason_error_string", pointer, [
        u64Type,
      ]),
      pbkdf2: bind(library, "PKCS5_PBKDF2_HMAC", integer, [
        pointer,
        integer,
        pointer,
        integer,
        integer,
        pointer,
        integer,
        pointer,
      ]),
      pbeScrypt: bind(library, "EVP_PBE_scrypt", integer, [
        pointer,
        usizeType,
        pointer,
        usizeType,
        u64Type,
        u64Type,
        u64Type,
        u64Type,
        pointer,
        usizeType,
      ]),
      hmacOneShot: bind(library, "HMAC", pointer, [
        pointer,
        pointer,
        integer,
        pointer,
        usizeType,
        pointer,
        pointer,
      ]),
      cryptoMemcmp: bind(library, "CRYPTO_memcmp", integer, [
        pointer,
        pointer,
        usizeType,
      ]),
      randBytesEx: bind(library, "RAND_bytes_ex", integer, [
        pointer,
        pointer,
        usizeType,
        major,
      ]),
      setThreadContext: bind(library, "OSSL_LIB_CTX_set0_default", pointer, [
        pointer,
      ]),
      signFinal: bind(library, "EVP_SignFinal", integer, [
        pointer,
        pointer,
        pointer,
        pointer,
      ]),
      verifyFinal: bind(library, "EVP_VerifyFinal", integer, [
        pointer,
        pointer,
        major,
        pointer,
      ]),
      bioCtrl: bind(library, "BIO_ctrl", i64Type, [
        pointer,
        integer,
        i64Type,
        pointer,
      ]),
      pemReadBioRSAPublicKey: bind(
        library,
        "PEM_read_bio_RSAPublicKey",
        pointer,
        [pointer, pointer, pointer, pointer],
      ),
      rsaFree: bind(library, "RSA_free", voidType, [pointer]),
      pkeyNew: bind(library, "EVP_PKEY_new", pointer, []),
      pkeySet1RSA: bind(library, "EVP_PKEY_set1_RSA", integer, [
        pointer,
        pointer,
      ]),
      pemReadBioX509: bind(library, "PEM_read_bio_X509", pointer, [
        pointer,
        pointer,
        pointer,
        pointer,
      ]),
      x509GetPubkey: bind(library, "X509_get_pubkey", pointer, [pointer]),
      x509Free: bind(library, "X509_free", voidType, [pointer]),
    };
    invoke(contextNew);
    const context = resultNumber(contextNew);
    if (context === 0)
      throw new Error("could not create OpenSSL library context");
    try {
      setNumber(loadProvider, 0, context);
      setBytes(loadProvider, 1, encodeUTF8("default\0"));
      invoke(loadProvider);
      if (resultNumber(loadProvider) === 0) {
        invoke(backend.clearErrors);
        throw new Error("could not load the OpenSSL default provider");
      }
    } catch (error) {
      disposeAddress(contextFree, context);
      throw error;
    }
    registerOptionalLibrary("tint:system-openssl3", library);
    return { ...backend, libraryContext: context };
  } catch (error) {
    closeLibrary(library);
    throw error;
  }
}

let selected: OpenSSL | undefined = undefined;

export function systemOpenSSL(): OpenSSL {
  const loaded = selected;
  if (loaded !== undefined) return loaded;
  const mac = TARGET_AAPCS64 === 0;
  const candidates: string[] = [];
  const override = environment("TINT_OPENSSL_LIBRARY");
  if (override !== undefined) candidates.push(override);
  else if (mac) {
    const brewPrefix = environment("HOMEBREW_PREFIX");
    if (
      brewPrefix !== undefined &&
      brewPrefix !== "/opt/homebrew" &&
      brewPrefix !== "/usr/local"
    )
      candidates.push(brewPrefix + "/opt/openssl@3/lib/libcrypto.3.dylib");
    candidates.push("/opt/homebrew/opt/openssl@3/lib/libcrypto.3.dylib");
    candidates.push("/usr/local/opt/openssl@3/lib/libcrypto.3.dylib");
    candidates.push("/opt/local/libexec/openssl3/lib/libcrypto.3.dylib");
  } else candidates.push("libcrypto.so.3");
  let failures = "";
  for (const path of candidates) {
    if (path === undefined) throw "OpenSSL candidate invariant";
    try {
      const backend = loadLibrary(path);
      selected = backend;
      return backend;
    } catch (error) {
      failures +=
        " " +
        path +
        ": " +
        (error instanceof Error ? error.message : "loader failed");
    }
  }
  const guidance = mac
    ? "Install Homebrew openssl@3 or set TINT_OPENSSL_LIBRARY."
    : "Install the distribution package providing libcrypto.so.3.";
  throw codedError(
    "node:crypto requires OpenSSL 3. " + guidance + failures,
    "ERR_NO_CRYPTO",
  );
}

export function disposeAddress(fn: ForeignFunction, address: number): void {
  setNumber(fn, 0, address);
  invoke(fn);
}

export function fetchDigest(ffi: OpenSSL, algorithm: string): number {
  invoke(ffi.clearErrors);
  setNumber(ffi.digestFetch, 0, ffi.libraryContext);
  setBytes(ffi.digestFetch, 1, encodeUTF8(algorithm + String.fromCharCode(0)));
  setBytes(ffi.digestFetch, 2, encodeUTF8("provider=default\0"));
  invoke(ffi.digestFetch);
  const digest = resultNumber(ffi.digestFetch);
  setNumber(ffi.digestFetch, 1, 0);
  setNumber(ffi.digestFetch, 2, 0);
  if (digest === 0) invoke(ffi.clearErrors);
  return digest;
}

export function findDigestAlias(
  ffi: OpenSSL,
  digests: readonly number[],
  name: Uint8Array,
): number {
  if (digests.length === 0) return 0;
  let match = 0;
  setBytes(ffi.digestIsA, 1, name);
  try {
    for (const digest of digests) {
      if (digest === undefined) throw "digest cache invariant";
      setNumber(ffi.digestIsA, 0, digest);
      invoke(ffi.digestIsA);
      if (resultNumber(ffi.digestIsA) === 1) {
        match = digest;
        break;
      }
    }
  } finally {
    setNumber(ffi.digestIsA, 1, 0);
  }
  return match;
}

export function registeredDigestName(
  ffi: OpenSSL,
  digest: number,
): string | undefined {
  setNumber(ffi.digestName, 0, digest);
  invoke(ffi.digestName);
  const address = resultNumber(ffi.digestName);
  return address === 0 ? undefined : cStringAt(address);
}

export function signFinal(
  ffi: OpenSSL,
  ctx: number,
  out: Uint8Array,
  outLen: Uint8Array,
  pkey: number,
): number {
  setNumber(ffi.signFinal, 0, ctx);
  setBytes(ffi.signFinal, 1, out);
  setBytes(ffi.signFinal, 2, outLen);
  setNumber(ffi.signFinal, 3, pkey);
  try {
    invoke(ffi.signFinal);
    return resultNumber(ffi.signFinal);
  } finally {
    setNumber(ffi.signFinal, 1, 0);
    setNumber(ffi.signFinal, 2, 0);
  }
}

const emptyVerifySignature = new Uint8Array(1);

export function verifyFinal(
  ffi: OpenSSL,
  ctx: number,
  sig: Uint8Array,
  sigLen: number,
  pkey: number,
): number {
  setNumber(ffi.verifyFinal, 0, ctx);
  setBytes(ffi.verifyFinal, 1, sigLen === 0 ? emptyVerifySignature : sig);
  setNumber(ffi.verifyFinal, 2, sigLen);
  setNumber(ffi.verifyFinal, 3, pkey);
  try {
    invoke(ffi.verifyFinal);
    return resultNumber(ffi.verifyFinal);
  } finally {
    setNumber(ffi.verifyFinal, 1, 0);
  }
}

/** Node's OpenSSL bindings pass digest names as C strings. */
export function digestName(value: string): string {
  const end = value.indexOf(String.fromCharCode(0));
  return end === -1 ? value : value.slice(0, end);
}

const errTextScratch = new Uint8Array(256);
const emptyByteScratch = new Uint8Array(1);
const hmacLenScratch = new Uint8Array(4);

function opensslLibraryPrefix(library: string | undefined): string {
  if (library === undefined) return "";
  switch (library) {
    case "digital envelope routines":
      return "EVP_";
    case "rsa routines":
      return "RSA_";
    case "elliptic curve routines":
      return "EC_";
    case "PEM routines":
      return "PEM_";
    case "x509 certificate routines":
      return "X509_";
    case "asn1 encoding routines":
      return "ASN1_";
    case "BIO routines":
      return "BIO_";
    case "bignum routines":
      return "BN_";
    case "Provider routines":
    case "common libcrypto routines":
      return "";
    default:
      return "";
  }
}

function normalizeOpenSSLReason(reason: string): string {
  let out = "";
  let prevUnderscore = false;
  for (let i = 0; i < reason.length; i++) {
    const code = reason.charCodeAt(i);
    if (code >= 97 && code <= 122) {
      out += String.fromCharCode(code - 32);
      prevUnderscore = false;
    } else if ((code >= 65 && code <= 90) || (code >= 48 && code <= 57)) {
      out += String.fromCharCode(code);
      prevUnderscore = false;
    } else if (!prevUnderscore && out.length > 0) {
      out += "_";
      prevUnderscore = true;
    }
  }
  if (out.endsWith("_")) out = out.slice(0, out.length - 1);
  return out;
}

export function readOpenSSLError(ffi: OpenSSL): OpenSSLErrorInfo | undefined {
  invoke(ffi.errGetError);
  const codeNum = resultNumber(ffi.errGetError);
  if (codeNum === 0) return undefined;
  errTextScratch.fill(0);
  setNumber(ffi.errErrorStringN, 0, codeNum);
  setBytes(ffi.errErrorStringN, 1, errTextScratch);
  setNumber(ffi.errErrorStringN, 2, errTextScratch.length);
  try {
    invoke(ffi.errErrorStringN);
  } finally {
    setNumber(ffi.errErrorStringN, 1, 0);
  }
  let end = 0;
  while (end < errTextScratch.length && errTextScratch[end] !== 0) end++;
  const message =
    decodeUTF8(
      createUTF8Decoder(false, true),
      errTextScratch.subarray(0, end),
    ) ?? "OpenSSL error";
  setNumber(ffi.errLibErrorString, 0, codeNum);
  invoke(ffi.errLibErrorString);
  const libPtr = resultNumber(ffi.errLibErrorString);
  const library = libPtr === 0 ? undefined : cStringAt(libPtr);
  setNumber(ffi.errReasonErrorString, 0, codeNum);
  invoke(ffi.errReasonErrorString);
  const reasonPtr = resultNumber(ffi.errReasonErrorString);
  const reason = reasonPtr === 0 ? undefined : cStringAt(reasonPtr);
  invoke(ffi.clearErrors);
  const code =
    reason === undefined
      ? "ERR_OSSL_UNSUPPORTED"
      : "ERR_OSSL_" +
        opensslLibraryPrefix(library) +
        normalizeOpenSSLReason(reason);
  return { message, code, library, reason };
}

export function digestSize(ffi: OpenSSL, md: number): number {
  setNumber(ffi.digestSize, 0, md);
  invoke(ffi.digestSize);
  return resultNumber(ffi.digestSize);
}

export function copyDigestContext(
  ffi: OpenSSL,
  dest: number,
  source: number,
): number {
  setNumber(ffi.mdCtxCopyEx, 0, dest);
  setNumber(ffi.mdCtxCopyEx, 1, source);
  invoke(ffi.mdCtxCopyEx);
  return resultNumber(ffi.mdCtxCopyEx);
}

export function finishDigestXOF(
  ffi: OpenSSL,
  ctx: number,
  out: Uint8Array,
  length: number,
): number {
  setNumber(ffi.digestFinalXOF, 0, ctx);
  setBytes(ffi.digestFinalXOF, 1, length === 0 ? emptyByteScratch : out);
  setNumber(ffi.digestFinalXOF, 2, length);
  try {
    invoke(ffi.digestFinalXOF);
    return resultNumber(ffi.digestFinalXOF);
  } finally {
    setNumber(ffi.digestFinalXOF, 1, 0);
  }
}

export function timingSafeCompare(
  ffi: OpenSSL,
  a: Uint8Array,
  b: Uint8Array,
  length: number,
): number {
  if (length === 0) return 0;
  setBytes(ffi.cryptoMemcmp, 0, a);
  setBytes(ffi.cryptoMemcmp, 1, b);
  setNumber(ffi.cryptoMemcmp, 2, length);
  try {
    invoke(ffi.cryptoMemcmp);
    return resultNumber(ffi.cryptoMemcmp);
  } finally {
    setNumber(ffi.cryptoMemcmp, 0, 0);
    setNumber(ffi.cryptoMemcmp, 1, 0);
  }
}

export function deriveScryptBytes(
  ffi: OpenSSL,
  pass: Uint8Array,
  passLen: number,
  salt: Uint8Array,
  saltLen: number,
  N: number,
  r: number,
  p: number,
  maxmem: number,
  out: Uint8Array,
  keyLen: number,
): number {
  setNumber(ffi.setThreadContext, 0, ffi.libraryContext);
  invoke(ffi.setThreadContext);
  const previous = resultNumber(ffi.setThreadContext);
  try {
    setBytes(ffi.pbeScrypt, 0, passLen === 0 ? emptyByteScratch : pass);
    setNumber(ffi.pbeScrypt, 1, passLen);
    setBytes(ffi.pbeScrypt, 2, saltLen === 0 ? emptyByteScratch : salt);
    setNumber(ffi.pbeScrypt, 3, saltLen);
    setNumber(ffi.pbeScrypt, 4, N);
    setNumber(ffi.pbeScrypt, 5, r);
    setNumber(ffi.pbeScrypt, 6, p);
    setNumber(ffi.pbeScrypt, 7, maxmem);
    setBytes(ffi.pbeScrypt, 8, keyLen === 0 ? emptyByteScratch : out);
    setNumber(ffi.pbeScrypt, 9, keyLen);
    invoke(ffi.pbeScrypt);
    return resultNumber(ffi.pbeScrypt);
  } finally {
    setNumber(ffi.pbeScrypt, 0, 0);
    setNumber(ffi.pbeScrypt, 2, 0);
    setNumber(ffi.pbeScrypt, 8, 0);
    setNumber(ffi.setThreadContext, 0, previous);
    invoke(ffi.setThreadContext);
  }
}

function hmacInto(
  ffi: OpenSSL,
  digest: number,
  key: Uint8Array,
  keyLen: number,
  data: Uint8Array,
  dataLen: number,
  out: Uint8Array,
): boolean {
  setNumber(ffi.hmacOneShot, 0, digest);
  setBytes(ffi.hmacOneShot, 1, keyLen === 0 ? emptyByteScratch : key);
  setNumber(ffi.hmacOneShot, 2, keyLen);
  setBytes(ffi.hmacOneShot, 3, dataLen === 0 ? emptyByteScratch : data);
  setNumber(ffi.hmacOneShot, 4, dataLen);
  setBytes(ffi.hmacOneShot, 5, out);
  setBytes(ffi.hmacOneShot, 6, hmacLenScratch);
  try {
    invoke(ffi.hmacOneShot);
    return resultNumber(ffi.hmacOneShot) !== 0;
  } finally {
    setNumber(ffi.hmacOneShot, 1, 0);
    setNumber(ffi.hmacOneShot, 3, 0);
    setNumber(ffi.hmacOneShot, 5, 0);
    setNumber(ffi.hmacOneShot, 6, 0);
  }
}

/** RFC 5869 HKDF (Extract + Expand) over OpenSSL's one-shot HMAC. */
export function deriveHkdfBytes(
  ffi: OpenSSL,
  digest: number,
  ikm: Uint8Array,
  ikmLen: number,
  salt: Uint8Array,
  saltLen: number,
  info: Uint8Array,
  infoLen: number,
  out: Uint8Array,
  keyLen: number,
): boolean {
  const hashLen = digestSize(ffi, digest);
  if (hashLen <= 0 || keyLen > hashLen * 255) return false;
  if (keyLen === 0) return true;
  const prk = new Uint8Array(hashLen);
  const extractKey = saltLen === 0 ? new Uint8Array(hashLen) : salt;
  const extractKeyLen = saltLen === 0 ? hashLen : saltLen;
  if (!hmacInto(ffi, digest, extractKey, extractKeyLen, ikm, ikmLen, prk)) {
    prk.fill(0);
    return false;
  }
  const block = new Uint8Array(hashLen);
  const input = new Uint8Array(hashLen + infoLen + 1);
  let written = 0;
  let counter = 1;
  try {
    while (written < keyLen) {
      let inputLen = 0;
      if (counter > 1) {
        input.set(block, 0);
        inputLen = hashLen;
      }
      if (infoLen > 0) {
        input.set(
          infoLen === info.length ? info : info.subarray(0, infoLen),
          inputLen,
        );
        inputLen += infoLen;
      }
      input[inputLen] = counter;
      inputLen += 1;
      if (!hmacInto(ffi, digest, prk, hashLen, input, inputLen, block))
        return false;
      const take = Math.min(hashLen, keyLen - written);
      out.set(block.subarray(0, take), written);
      written += take;
      counter++;
    }
    return true;
  } finally {
    prk.fill(0);
    block.fill(0);
    input.fill(0);
  }
}

export function resetBio(ffi: OpenSSL, bio: number): void {
  setNumber(ffi.bioCtrl, 0, bio);
  setNumber(ffi.bioCtrl, 1, 1); // BIO_CTRL_RESET
  setNumber(ffi.bioCtrl, 2, 0);
  setNumber(ffi.bioCtrl, 3, 0);
  invoke(ffi.bioCtrl);
}

export function readPublicKeyFallback(ffi: OpenSSL, bio: number): number {
  // Try PKCS#1 RSA PUBLIC KEY
  resetBio(ffi, bio);
  invoke(ffi.clearErrors);
  setNumber(ffi.pemReadBioRSAPublicKey, 0, bio);
  setNumber(ffi.pemReadBioRSAPublicKey, 1, 0);
  setNumber(ffi.pemReadBioRSAPublicKey, 2, 0);
  setNumber(ffi.pemReadBioRSAPublicKey, 3, 0);
  invoke(ffi.pemReadBioRSAPublicKey);
  const rsa = resultNumber(ffi.pemReadBioRSAPublicKey);
  if (rsa !== 0) {
    invoke(ffi.pkeyNew);
    const pkey = resultNumber(ffi.pkeyNew);
    if (pkey !== 0) {
      setNumber(ffi.pkeySet1RSA, 0, pkey);
      setNumber(ffi.pkeySet1RSA, 1, rsa);
      invoke(ffi.pkeySet1RSA);
      const ok = resultNumber(ffi.pkeySet1RSA);
      disposeAddress(ffi.rsaFree, rsa);
      if (ok === 1) return pkey;
    } else {
      disposeAddress(ffi.rsaFree, rsa);
    }
  }
  // Try X.509 CERTIFICATE
  resetBio(ffi, bio);
  invoke(ffi.clearErrors);
  setNumber(ffi.pemReadBioX509, 0, bio);
  setNumber(ffi.pemReadBioX509, 1, 0);
  setNumber(ffi.pemReadBioX509, 2, 0);
  setNumber(ffi.pemReadBioX509, 3, 0);
  invoke(ffi.pemReadBioX509);
  const cert = resultNumber(ffi.pemReadBioX509);
  if (cert !== 0) {
    setNumber(ffi.x509GetPubkey, 0, cert);
    invoke(ffi.x509GetPubkey);
    const pubkey = resultNumber(ffi.x509GetPubkey);
    disposeAddress(ffi.x509Free, cert);
    if (pubkey !== 0) return pubkey;
  }
  return 0;
}
