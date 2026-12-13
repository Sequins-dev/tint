// Blocking helper pool jobs for node:crypto (PBKDF2, scrypt, HKDF, randomBytes)
// and node:zlib. The request mailbox carries a tagged decimal address, while
// the owner isolate retains ownership of every native payload allocation.
import { address, allocate, release } from "tint:ffi";
import {
  bytesAt,
  cStringAt,
  invoke,
  resultNumber,
  setBytes,
  setNumber,
} from "tint:ffi/unsafe";
import { encodeUTF8 } from "@tint/foundation/text/text-encoding";
import type { NativeBlockingPool } from "../blocking-pool.ts";
import type { EventLoop, EventLoopHandle } from "../event-loop.ts";
import { codedError, codedRangeError } from "./errors.ts";
import {
  checkPrimeBytes,
  deriveHkdfBytes,
  deriveScryptBytes,
  digestName,
  disposeAddress,
  fetchDigest,
  generateEvpKeyPair,
  generatePrimeBytes,
  readOpenSSLError,
  systemOpenSSL,
} from "./openssl.ts";

type Callback = (error: unknown, result: Uint8Array | undefined) => void;
export type JobCallback = (
  errorCode: string | null,
  errorMessage: string | null,
  result: Uint8Array | undefined,
) => void;

export interface RawBlockingCompletion {
  onComplete(failed: boolean, result: string): void;
  onAbort(): void;
}

interface PendingEntry {
  readonly hold: EventLoopHandle;
  readonly completion: RawBlockingCompletion;
}

export interface CryptoJobs {
  readonly pool: NativeBlockingPool;
  readonly loop: EventLoop;
  readonly pending: Map<number, PendingEntry>;
  receive(): void;
  close(): void;
}

const pbkdf2HeaderSize = 16;
const scryptHeaderSize = 56;
const hkdfHeaderSize = 32;
const randomHeaderSize = 8;
const keygenHeaderSize = 48;
const primeGenHeaderSize = 32;
const primeCheckHeaderSize = 16;

export type BoolJobCallback = (
  errorCode: string | null,
  errorMessage: string | null,
  result: boolean,
) => void;

export type KeygenJobCallback = (
  errorCode: string | null,
  errorMessage: string | null,
  pkeyAddress: number,
) => void;

let active: CryptoJobs | undefined = undefined;

function readWord(bytes: Uint8Array, at: number): number {
  return (
    (bytes[at] ?? 0) +
    (bytes[at + 1] ?? 0) * 256 +
    (bytes[at + 2] ?? 0) * 65536 +
    (bytes[at + 3] ?? 0) * 16777216
  );
}

function writeWord(bytes: Uint8Array, at: number, value: number): void {
  bytes[at] = value & 255;
  bytes[at + 1] = (value >>> 8) & 255;
  bytes[at + 2] = (value >>> 16) & 255;
  bytes[at + 3] = value >>> 24;
}

function readWord64(bytes: Uint8Array, at: number): number {
  const low = readWord(bytes, at);
  const high = readWord(bytes, at + 4);
  return low + high * 4294967296;
}

function writeWord64(bytes: Uint8Array, at: number, value: number): void {
  const low = value >>> 0;
  const high = Math.floor(value / 4294967296) >>> 0;
  writeWord(bytes, at, low);
  writeWord(bytes, at + 4, high);
}

function wipeAndRelease(bytes: Uint8Array): void {
  for (let i = 0; i < bytes.length; i++) bytes[i] = 0;
  release(bytes);
}

export function hasBlockingJobs(): boolean {
  return active !== undefined;
}

export function initializeCryptoJobs(
  loop: EventLoop,
  pool: NativeBlockingPool,
): CryptoJobs {
  if (active !== undefined)
    throw new Error("crypto jobs are already initialized");
  const pending = new Map<number, PendingEntry>();
  const jobs: CryptoJobs = {
    pool,
    loop,
    pending,
    receive(): void {
      for (;;) {
        const reply = pool.receive();
        if (reply === undefined) return;
        loop.enqueuePending((): void => {
          const entry = pending.get(reply.id);
          if (entry === undefined) return; // Session closed before delivery.
          pending.delete(reply.id);
          try {
            entry.completion.onComplete(reply.failed, reply.result);
          } finally {
            entry.hold.close();
          }
        });
      }
    },
    close(): void {
      if (active !== jobs) return;
      pool.abort();
      active = undefined;
      for (const [id, entry] of pending) {
        pending.delete(id);
        try {
          entry.completion.onAbort();
        } finally {
          entry.hold.close();
        }
      }
    },
  };
  active = jobs;
  return jobs;
}

export function submitRawBlockingJob(
  request: string,
  completion: RawBlockingCompletion,
): boolean {
  const jobs = active;
  if (jobs === undefined) return false;
  const hold = jobs.loop.retain();
  let submitted = false;
  try {
    const result = jobs.pool.submit(request);
    if (!result.ok)
      throw codedError(
        "crypto helper pool is full",
        "ERR_CRYPTO_OPERATION_FAILED",
      );
    submitted = true;
    jobs.pending.set(result.value, { hold, completion });
    return true;
  } finally {
    if (!submitted) hold.close();
  }
}

function requireInteger(value: number, minimum: number, name: string): void {
  if (!Number.isInteger(value) || value < minimum || value > 2147483647)
    throw codedRangeError(
      'The value of "' +
        name +
        '" is out of range. It must be >= ' +
        String(minimum) +
        " && <= 2147483647. Received " +
        String(value),
      "ERR_OUT_OF_RANGE",
    );
}

export function pbkdf2(
  password: string | Uint8Array,
  salt: string | Uint8Array,
  iterations: number,
  keyLength: number,
  digest: string,
  callback: Callback,
): void {
  requireInteger(iterations, 1, "iterations");
  requireInteger(keyLength, 0, "keylen");
  if (active === undefined)
    throw codedError(
      "node:crypto pbkdf2 requires the Node blocking pool",
      "ERR_CRYPTO_UNSUPPORTED_OPERATION",
    );
  const ffi = systemOpenSSL();
  const digestHandle = fetchDigest(ffi, digestName(digest));
  if (digestHandle === 0)
    throw codedError("Invalid digest: " + digest, "ERR_CRYPTO_INVALID_DIGEST");
  disposeAddress(ffi.digestFree, digestHandle);

  const passBytes =
    typeof password === "string" ? encodeUTF8(password) : password;
  const saltBytes = typeof salt === "string" ? encodeUTF8(salt) : salt;
  const digestBytes = encodeUTF8(digestName(digest) + String.fromCharCode(0));
  const saltOffset = pbkdf2HeaderSize + digestBytes.length + passBytes.length;
  const resultOffset = saltOffset + saltBytes.length;
  const payload = allocate(Math.max(1, resultOffset + keyLength));
  let submitted = false;
  try {
    writeWord(payload, 0, iterations);
    writeWord(payload, 4, keyLength);
    writeWord(payload, 8, saltOffset);
    writeWord(payload, 12, resultOffset);
    payload.set(digestBytes, pbkdf2HeaderSize);
    payload.set(passBytes, pbkdf2HeaderSize + digestBytes.length);
    payload.set(saltBytes, saltOffset);
    submitted = submitRawBlockingJob(String(address(payload)), {
      onComplete(failed: boolean, result: string): void {
        try {
          if (failed) {
            callback(
              codedError(result, "ERR_CRYPTO_OPERATION_FAILED"),
              undefined,
            );
            return;
          }
          const output = new Uint8Array(keyLength);
          if (keyLength > 0)
            output.set(
              payload.subarray(resultOffset, resultOffset + keyLength),
            );
          callback(null, output);
        } finally {
          wipeAndRelease(payload);
        }
      },
      onAbort(): void {
        wipeAndRelease(payload);
      },
    });
  } finally {
    if (!submitted) wipeAndRelease(payload);
  }
}

export function submitPbkdf2Job(
  passBytes: Uint8Array,
  saltBytes: Uint8Array,
  iterations: number,
  keyLength: number,
  digest: string,
  callback: JobCallback,
): boolean {
  if (active === undefined) return false;
  const digestBytes = encodeUTF8(digestName(digest) + String.fromCharCode(0));
  const saltOffset = pbkdf2HeaderSize + digestBytes.length + passBytes.length;
  const resultOffset = saltOffset + saltBytes.length;
  const payload = allocate(Math.max(1, resultOffset + keyLength));
  let submitted = false;
  try {
    writeWord(payload, 0, iterations);
    writeWord(payload, 4, keyLength);
    writeWord(payload, 8, saltOffset);
    writeWord(payload, 12, resultOffset);
    payload.set(digestBytes, pbkdf2HeaderSize);
    payload.set(passBytes, pbkdf2HeaderSize + digestBytes.length);
    payload.set(saltBytes, saltOffset);
    submitted = submitRawBlockingJob(String(address(payload)), {
      onComplete(failed: boolean, result: string): void {
        try {
          if (failed) {
            callback("ERR_CRYPTO_OPERATION_FAILED", result, undefined);
            return;
          }
          const output = new Uint8Array(keyLength);
          if (keyLength > 0)
            output.set(
              payload.subarray(resultOffset, resultOffset + keyLength),
            );
          callback(null, null, output);
        } finally {
          wipeAndRelease(payload);
        }
      },
      onAbort(): void {
        wipeAndRelease(payload);
      },
    });
    return submitted;
  } finally {
    if (!submitted) wipeAndRelease(payload);
  }
}

export function submitScryptJob(
  passBytes: Uint8Array,
  saltBytes: Uint8Array,
  keyLength: number,
  N: number,
  r: number,
  p: number,
  maxmem: number,
  callback: JobCallback,
): boolean {
  if (active === undefined) return false;
  const passOffset = scryptHeaderSize;
  const saltOffset = passOffset + passBytes.length;
  const resultOffset = saltOffset + saltBytes.length;
  const payload = allocate(Math.max(1, resultOffset + keyLength));
  let submitted = false;
  try {
    writeWord(payload, 0, passOffset);
    writeWord(payload, 4, passBytes.length);
    writeWord(payload, 8, saltOffset);
    writeWord(payload, 12, saltBytes.length);
    writeWord(payload, 16, resultOffset);
    writeWord(payload, 20, keyLength);
    writeWord64(payload, 24, N);
    writeWord64(payload, 32, r);
    writeWord64(payload, 40, p);
    writeWord64(payload, 48, maxmem);
    if (passBytes.length > 0) payload.set(passBytes, passOffset);
    if (saltBytes.length > 0) payload.set(saltBytes, saltOffset);
    submitted = submitRawBlockingJob("s:" + String(address(payload)), {
      onComplete(failed: boolean, result: string): void {
        try {
          if (failed) {
            const sep = result.indexOf("\x00");
            const code =
              sep > 0
                ? result.slice(0, sep)
                : "ERR_CRYPTO_INVALID_SCRYPT_PARAMS";
            const msg = sep > 0 ? result.slice(sep + 1) : result;
            callback(code, msg, undefined);
            return;
          }
          const output = new Uint8Array(keyLength);
          if (keyLength > 0)
            output.set(
              payload.subarray(resultOffset, resultOffset + keyLength),
            );
          callback(null, null, output);
        } finally {
          wipeAndRelease(payload);
        }
      },
      onAbort(): void {
        wipeAndRelease(payload);
      },
    });
    return submitted;
  } finally {
    if (!submitted) wipeAndRelease(payload);
  }
}

export function submitHkdfJob(
  digest: string,
  ikmBytes: Uint8Array,
  saltBytes: Uint8Array,
  infoBytes: Uint8Array,
  keyLength: number,
  callback: JobCallback,
): boolean {
  if (active === undefined) return false;
  const digestBytes = encodeUTF8(digestName(digest) + String.fromCharCode(0));
  const ikmOffset = hkdfHeaderSize + digestBytes.length;
  const saltOffset = ikmOffset + ikmBytes.length;
  const infoOffset = saltOffset + saltBytes.length;
  const resultOffset = infoOffset + infoBytes.length;
  const payload = allocate(Math.max(1, resultOffset + keyLength));
  let submitted = false;
  try {
    writeWord(payload, 0, ikmOffset);
    writeWord(payload, 4, ikmBytes.length);
    writeWord(payload, 8, saltOffset);
    writeWord(payload, 12, saltBytes.length);
    writeWord(payload, 16, infoOffset);
    writeWord(payload, 20, infoBytes.length);
    writeWord(payload, 24, resultOffset);
    writeWord(payload, 28, keyLength);
    payload.set(digestBytes, hkdfHeaderSize);
    if (ikmBytes.length > 0) payload.set(ikmBytes, ikmOffset);
    if (saltBytes.length > 0) payload.set(saltBytes, saltOffset);
    if (infoBytes.length > 0) payload.set(infoBytes, infoOffset);
    submitted = submitRawBlockingJob("h:" + String(address(payload)), {
      onComplete(failed: boolean, result: string): void {
        try {
          if (failed) {
            callback("ERR_CRYPTO_OPERATION_FAILED", result, undefined);
            return;
          }
          const output = new Uint8Array(keyLength);
          if (keyLength > 0)
            output.set(
              payload.subarray(resultOffset, resultOffset + keyLength),
            );
          callback(null, null, output);
        } finally {
          wipeAndRelease(payload);
        }
      },
      onAbort(): void {
        wipeAndRelease(payload);
      },
    });
    return submitted;
  } finally {
    if (!submitted) wipeAndRelease(payload);
  }
}

export function submitRandomBytesJob(
  size: number,
  callback: JobCallback,
): boolean {
  if (active === undefined) return false;
  const length = Math.floor(size);
  const payload = allocate(
    Math.max(randomHeaderSize, randomHeaderSize + length),
  );
  let submitted = false;
  try {
    writeWord(payload, 0, length);
    writeWord(payload, 4, 0);
    submitted = submitRawBlockingJob("r:" + String(address(payload)), {
      onComplete(failed: boolean, result: string): void {
        try {
          if (failed) {
            callback("ERR_CRYPTO_OPERATION_FAILED", result, undefined);
            return;
          }
          const output = new Uint8Array(length);
          if (length > 0)
            output.set(
              payload.subarray(randomHeaderSize, randomHeaderSize + length),
            );
          callback(null, null, output);
        } finally {
          wipeAndRelease(payload);
        }
      },
      onAbort(): void {
        wipeAndRelease(payload);
      },
    });
    return submitted;
  } finally {
    if (!submitted) wipeAndRelease(payload);
  }
}

function performPbkdf2Job(base: number): string {
  const header = bytesAt(base, pbkdf2HeaderSize);
  const iterations = readWord(header, 0);
  const keyLength = readWord(header, 4);
  const saltOffset = readWord(header, 8);
  const resultOffset = readWord(header, 12);
  const name = cStringAt(base + pbkdf2HeaderSize);
  const passOffset = pbkdf2HeaderSize + encodeUTF8(name).length + 1;
  const ffi = systemOpenSSL();
  const digest = fetchDigest(ffi, name);
  if (digest === 0) throw "PBKDF2 digest is unavailable";
  setNumber(ffi.setThreadContext, 0, ffi.libraryContext);
  invoke(ffi.setThreadContext);
  const previous = resultNumber(ffi.setThreadContext);
  try {
    setNumber(ffi.pbkdf2, 0, base + passOffset);
    setNumber(ffi.pbkdf2, 1, saltOffset - passOffset);
    setNumber(ffi.pbkdf2, 2, base + saltOffset);
    setNumber(ffi.pbkdf2, 3, resultOffset - saltOffset);
    setNumber(ffi.pbkdf2, 4, iterations);
    setNumber(ffi.pbkdf2, 5, digest);
    setNumber(ffi.pbkdf2, 6, keyLength);
    setNumber(ffi.pbkdf2, 7, base + resultOffset);
    invoke(ffi.pbkdf2);
    if (resultNumber(ffi.pbkdf2) !== 1) throw "PBKDF2 failed";
    return "";
  } finally {
    setNumber(ffi.setThreadContext, 0, previous);
    invoke(ffi.setThreadContext);
    disposeAddress(ffi.digestFree, digest);
    invoke(ffi.clearErrors);
  }
}

function performScryptJob(base: number): string {
  const header = bytesAt(base, scryptHeaderSize);
  const passOffset = readWord(header, 0);
  const passLen = readWord(header, 4);
  const saltOffset = readWord(header, 8);
  const saltLen = readWord(header, 12);
  const resultOffset = readWord(header, 16);
  const keyLen = readWord(header, 20);
  const N = readWord64(header, 24);
  const r = readWord64(header, 32);
  const p = readWord64(header, 40);
  const maxmem = readWord64(header, 48);
  const ffi = systemOpenSSL();
  const empty = new Uint8Array(0);
  const pass = passLen > 0 ? bytesAt(base + passOffset, passLen) : empty;
  const salt = saltLen > 0 ? bytesAt(base + saltOffset, saltLen) : empty;
  const out = keyLen > 0 ? bytesAt(base + resultOffset, keyLen) : empty;
  const status = deriveScryptBytes(
    ffi,
    pass,
    passLen,
    salt,
    saltLen,
    N,
    r,
    p,
    maxmem,
    out,
    keyLen,
  );
  if (status !== 1) {
    const info = readOpenSSLError(ffi);
    const msg =
      info !== undefined
        ? "Invalid scrypt params: " + info.message
        : "Invalid scrypt params";
    throw "ERR_CRYPTO_INVALID_SCRYPT_PARAMS\0" + msg;
  }
  return "";
}

function performHkdfJob(base: number): string {
  const header = bytesAt(base, hkdfHeaderSize);
  const ikmOffset = readWord(header, 0);
  const ikmLen = readWord(header, 4);
  const saltOffset = readWord(header, 8);
  const saltLen = readWord(header, 12);
  const infoOffset = readWord(header, 16);
  const infoLen = readWord(header, 20);
  const resultOffset = readWord(header, 24);
  const keyLen = readWord(header, 28);
  const name = cStringAt(base + hkdfHeaderSize);
  const ffi = systemOpenSSL();
  const digest = fetchDigest(ffi, name);
  if (digest === 0) throw "HKDF digest is unavailable";
  try {
    const empty = new Uint8Array(0);
    const ikm = ikmLen > 0 ? bytesAt(base + ikmOffset, ikmLen) : empty;
    const salt = saltLen > 0 ? bytesAt(base + saltOffset, saltLen) : empty;
    const info = infoLen > 0 ? bytesAt(base + infoOffset, infoLen) : empty;
    const out = keyLen > 0 ? bytesAt(base + resultOffset, keyLen) : empty;
    if (
      !deriveHkdfBytes(
        ffi,
        digest,
        ikm,
        ikmLen,
        salt,
        saltLen,
        info,
        infoLen,
        out,
        keyLen,
      )
    )
      throw "HKDF failed";
    return "";
  } finally {
    disposeAddress(ffi.digestFree, digest);
    invoke(ffi.clearErrors);
  }
}

function performRandomBytesJob(base: number): string {
  const header = bytesAt(base, randomHeaderSize);
  const length = readWord(header, 0);
  if (length === 0) return "";
  const ffi = systemOpenSSL();
  const out = bytesAt(base + randomHeaderSize, length);
  setNumber(ffi.randBytesEx, 0, ffi.libraryContext);
  setBytes(ffi.randBytesEx, 1, out);
  setNumber(ffi.randBytesEx, 2, length);
  setNumber(ffi.randBytesEx, 3, 0);
  try {
    invoke(ffi.randBytesEx);
    if (resultNumber(ffi.randBytesEx) !== 1) throw "Random generation failed";
    return "";
  } finally {
    setNumber(ffi.randBytesEx, 1, 0);
    invoke(ffi.clearErrors);
  }
}

export function submitKeygenJob(
  type: string,
  modulusLength: number,
  publicExponent: number,
  namedCurve: string,
  paramEncoding: string,
  hashAlgorithm: string,
  mgf1HashAlgorithm: string,
  saltLength: number,
  callback: KeygenJobCallback,
): boolean {
  if (active === undefined) return false;
  const typeBytes = encodeUTF8(type + "\0");
  const curveBytes = encodeUTF8(namedCurve + "\0");
  const encBytes = encodeUTF8(paramEncoding + "\0");
  const hashBytes = encodeUTF8(hashAlgorithm + "\0");
  const mgf1Bytes = encodeUTF8(mgf1HashAlgorithm + "\0");
  const typeOff = keygenHeaderSize;
  const curveOff = typeOff + typeBytes.length;
  const encOff = curveOff + curveBytes.length;
  const hashOff = encOff + encBytes.length;
  const mgf1Off = hashOff + hashBytes.length;
  const total = mgf1Off + mgf1Bytes.length;
  const payload = allocate(Math.max(keygenHeaderSize, total));
  let submitted = false;
  try {
    writeWord(payload, 0, modulusLength);
    writeWord(payload, 4, publicExponent);
    writeWord(payload, 8, saltLength < 0 ? 0xffffffff : saltLength);
    writeWord(payload, 12, typeOff);
    writeWord(payload, 16, curveOff);
    writeWord(payload, 20, encOff);
    writeWord(payload, 24, hashOff);
    writeWord(payload, 28, mgf1Off);
    writeWord64(payload, 32, 0); // output pkey address
    writeWord64(payload, 40, 0);
    payload.set(typeBytes, typeOff);
    payload.set(curveBytes, curveOff);
    payload.set(encBytes, encOff);
    payload.set(hashBytes, hashOff);
    payload.set(mgf1Bytes, mgf1Off);
    submitted = submitRawBlockingJob("k:" + String(address(payload)), {
      onComplete(failed: boolean, result: string): void {
        try {
          if (failed) {
            const sep = result.indexOf("\x00");
            const code =
              sep > 0 ? result.slice(0, sep) : "ERR_CRYPTO_OPERATION_FAILED";
            const msg = sep > 0 ? result.slice(sep + 1) : result;
            callback(code, msg, 0);
            return;
          }
          const pkey = readWord64(payload, 32);
          callback(null, null, pkey);
        } finally {
          wipeAndRelease(payload);
        }
      },
      onAbort(): void {
        const pkey = readWord64(payload, 32);
        if (pkey !== 0) disposeAddress(systemOpenSSL().pkeyFree, pkey);
        wipeAndRelease(payload);
      },
    });
    return submitted;
  } finally {
    if (!submitted) wipeAndRelease(payload);
  }
}

function performKeygenJob(base: number): string {
  const header = bytesAt(base, keygenHeaderSize);
  const modulusLength = readWord(header, 0);
  const publicExponent = readWord(header, 4);
  const rawSalt = readWord(header, 8);
  const saltLength = rawSalt === 0xffffffff ? -1 : rawSalt;
  const typeOff = readWord(header, 12);
  const curveOff = readWord(header, 16);
  const encOff = readWord(header, 20);
  const hashOff = readWord(header, 24);
  const mgf1Off = readWord(header, 28);
  const type = cStringAt(base + typeOff);
  const namedCurve = cStringAt(base + curveOff);
  const paramEncoding = cStringAt(base + encOff);
  const hashAlgorithm = cStringAt(base + hashOff);
  const mgf1HashAlgorithm = cStringAt(base + mgf1Off);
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
  if (pkey === 0) {
    const info = readOpenSSLError(ffi);
    const code = info !== undefined ? info.code : "ERR_CRYPTO_OPERATION_FAILED";
    const msg =
      info !== undefined ? info.message : "Key pair generation failed";
    throw code + "\0" + msg;
  }
  writeWord64(header, 32, pkey);
  return "";
}

export function submitGeneratePrimeJob(
  bits: number,
  safe: boolean,
  addBytes: Uint8Array | undefined,
  remBytes: Uint8Array | undefined,
  callback: JobCallback,
): boolean {
  if (active === undefined) return false;
  const addLen = addBytes === undefined ? 0 : addBytes.length;
  const remLen = remBytes === undefined ? 0 : remBytes.length;
  const resultLen = Math.max(1, (bits + 7) >> 3);
  const addOff = primeGenHeaderSize;
  const remOff = addOff + addLen;
  const resOff = remOff + remLen;
  const payload = allocate(Math.max(primeGenHeaderSize, resOff + resultLen));
  let submitted = false;
  try {
    writeWord(payload, 0, bits);
    writeWord(payload, 4, safe ? 1 : 0);
    writeWord(payload, 8, addOff);
    writeWord(payload, 12, addLen);
    writeWord(payload, 16, remOff);
    writeWord(payload, 20, remLen);
    writeWord(payload, 24, resOff);
    writeWord(payload, 28, resultLen);
    if (addBytes !== undefined && addLen > 0) payload.set(addBytes, addOff);
    if (remBytes !== undefined && remLen > 0) payload.set(remBytes, remOff);
    submitted = submitRawBlockingJob("p:" + String(address(payload)), {
      onComplete(failed: boolean, result: string): void {
        try {
          if (failed) {
            callback("ERR_CRYPTO_OPERATION_FAILED", result, undefined);
            return;
          }
          const output = new Uint8Array(resultLen);
          output.set(payload.subarray(resOff, resOff + resultLen));
          callback(null, null, output);
        } finally {
          wipeAndRelease(payload);
        }
      },
      onAbort(): void {
        wipeAndRelease(payload);
      },
    });
    return submitted;
  } finally {
    if (!submitted) wipeAndRelease(payload);
  }
}

function performGeneratePrimeJob(base: number): string {
  const header = bytesAt(base, primeGenHeaderSize);
  const bits = readWord(header, 0);
  const safe = readWord(header, 4) !== 0;
  const addOff = readWord(header, 8);
  const addLen = readWord(header, 12);
  const remOff = readWord(header, 16);
  const remLen = readWord(header, 20);
  const resOff = readWord(header, 24);
  const resLen = readWord(header, 28);
  const add = addLen > 0 ? bytesAt(base + addOff, addLen) : undefined;
  const rem = remLen > 0 ? bytesAt(base + remOff, remLen) : undefined;
  const ffi = systemOpenSSL();
  const prime = generatePrimeBytes(ffi, bits, safe, add, rem);
  if (prime === undefined) throw "Prime generation failed";
  const out = bytesAt(base + resOff, resLen);
  out.set(prime.subarray(0, Math.min(resLen, prime.length)));
  return "";
}

export function submitCheckPrimeJob(
  candidateBytes: Uint8Array,
  checks: number,
  callback: BoolJobCallback,
): boolean {
  if (active === undefined) return false;
  const candLen = candidateBytes.length;
  const payload = allocate(
    Math.max(primeCheckHeaderSize, primeCheckHeaderSize + candLen),
  );
  let submitted = false;
  try {
    writeWord(payload, 0, checks);
    writeWord(payload, 4, primeCheckHeaderSize);
    writeWord(payload, 8, candLen);
    writeWord(payload, 12, 0);
    if (candLen > 0) payload.set(candidateBytes, primeCheckHeaderSize);
    submitted = submitRawBlockingJob("c:" + String(address(payload)), {
      onComplete(failed: boolean, result: string): void {
        try {
          if (failed) {
            callback("ERR_CRYPTO_OPERATION_FAILED", result, false);
            return;
          }
          callback(null, null, readWord(payload, 12) !== 0);
        } finally {
          wipeAndRelease(payload);
        }
      },
      onAbort(): void {
        wipeAndRelease(payload);
      },
    });
    return submitted;
  } finally {
    if (!submitted) wipeAndRelease(payload);
  }
}

function performCheckPrimeJob(base: number): string {
  const header = bytesAt(base, primeCheckHeaderSize);
  const checks = readWord(header, 0);
  const candOff = readWord(header, 4);
  const candLen = readWord(header, 8);
  const cand =
    candLen > 0 ? bytesAt(base + candOff, candLen) : new Uint8Array(0);
  const ffi = systemOpenSSL();
  const res = checkPrimeBytes(ffi, cand, checks);
  if (res < 0) throw "Prime check failed";
  writeWord(header, 12, res === 1 ? 1 : 0);
  return "";
}

export function performCryptoJob(request: string): string {
  if (request.startsWith("s:"))
    return performScryptJob(Number(request.slice(2)));
  if (request.startsWith("h:")) return performHkdfJob(Number(request.slice(2)));
  if (request.startsWith("r:"))
    return performRandomBytesJob(Number(request.slice(2)));
  if (request.startsWith("k:"))
    return performKeygenJob(Number(request.slice(2)));
  if (request.startsWith("p:"))
    return performGeneratePrimeJob(Number(request.slice(2)));
  if (request.startsWith("c:"))
    return performCheckPrimeJob(Number(request.slice(2)));
  return performPbkdf2Job(Number(request));
}
