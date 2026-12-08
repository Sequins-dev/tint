// Checked boundary between the stream/realm implementation and OpenSSL.
// Memory passed through a call that can invoke a callback stays external.
import {
  BIO_read,
  BIO_write,
  SSL_set_alpn_protos,
  SSL_SESSION_get_id,
  X509_NAME_get_text_by_NID,
  TintTlsCallbacks_alpn,
  TintTlsCallbacks_sni,
  TintTlsCallbacks_verify,
  TintTlsCallbacks_session,
} from "tint:c/openssl-tls";
import { allocate, address, release } from "tint:ffi";
import {
  bytesAt,
  cStringAt,
  closeLibrary,
  findSymbol,
  foreignFunction,
  invoke,
  openLibrary,
  registerOptionalLibrary,
  resultNumber,
  setNumber,
  type ForeignFunction,
  type ForeignType,
} from "tint:ffi/unsafe";
import {
  callObjectValueOrThrow,
  programRealmCore,
} from "@tint/js-runtime/objects";
import { sha256 } from "@tint/foundation/binary/sha256";
import { encodeUTF8 } from "@tint/foundation/text/text-encoding";
import { systemOpenSSL } from "./openssl.ts";
import { bytes } from "./fs-syscalls.ts";
import { adoptNodeBuffer } from "./buffer.ts";
import { codedError } from "./errors.ts";

const voidType: ForeignType = { kind: "void" };
const pointerType: ForeignType = { kind: "pointer", pointee: voidType };
const intType: ForeignType = { kind: "scalar", scalar: "i32" };

let loaded = false;
let ctxSet1CertStoreFn: ForeignFunction | undefined = undefined;
let x509StoreNewFn: ForeignFunction | undefined = undefined;
let x509StoreDefaultPathsFn: ForeignFunction | undefined = undefined;
let x509StoreFreeFn: ForeignFunction | undefined = undefined;
let defaultCertStore = 0;

export function loadTLS(): void {
  if (loaded) return;
  const crypto = systemOpenSSL();
  const base = crypto.path.lastIndexOf("/") + 1;
  const name = crypto.path.slice(base);
  if (name !== "libcrypto.so.3" && name !== "libcrypto.3.dylib")
    throw codedError(
      "libssl must be alongside the selected OpenSSL 3 libcrypto",
      "ERR_NO_CRYPTO",
    );
  const path = crypto.path.slice(0, base) + "libssl" + name.slice(9);
  const tls = openLibrary(path);
  try {
    if (
      findSymbol(tls, "OPENSSL_version_major") !==
      findSymbol(crypto.handle, "OPENSSL_version_major")
    )
      throw codedError(
        "libssl and libcrypto resolve to different OpenSSL providers",
        "ERR_NO_CRYPTO",
      );
    findSymbol(tls, "SSL_do_handshake");
    const set1Sym = findSymbol(tls, "SSL_CTX_set1_cert_store");
    const storeNewSym = findSymbol(crypto.handle, "X509_STORE_new");
    const storePathsSym = findSymbol(
      crypto.handle,
      "X509_STORE_set_default_paths",
    );
    const storeFreeSym = findSymbol(crypto.handle, "X509_STORE_free");
    if (
      set1Sym !== 0 &&
      storeNewSym !== 0 &&
      storePathsSym !== 0 &&
      storeFreeSym !== 0
    ) {
      ctxSet1CertStoreFn = foreignFunction(set1Sym, {
        parameters: [pointerType, pointerType],
        result: voidType,
        fixedParameters: 2,
        callClass: "leaf",
        errno: "none",
      });
      x509StoreNewFn = foreignFunction(storeNewSym, {
        parameters: [],
        result: pointerType,
        fixedParameters: 0,
        callClass: "leaf",
        errno: "none",
      });
      x509StoreDefaultPathsFn = foreignFunction(storePathsSym, {
        parameters: [pointerType],
        result: intType,
        fixedParameters: 1,
        callClass: "leaf",
        errno: "none",
      });
      x509StoreFreeFn = foreignFunction(storeFreeSym, {
        parameters: [pointerType],
        result: voidType,
        fixedParameters: 1,
        callClass: "leaf",
        errno: "none",
      });
    }
    registerOptionalLibrary("tint:system-openssl-tls", tls);
    loaded = true;
  } catch (failure) {
    closeLibrary(tls);
    throw failure;
  }
}

/** Attach the process-wide cached default OpenSSL trust store to `ctx` via
 * `SSL_CTX_set1_cert_store` (which increments the store's reference count). */
export function applyDefaultCertStore(ctx: number): boolean {
  const set1 = ctxSet1CertStoreFn;
  const storeNew = x509StoreNewFn;
  const storePaths = x509StoreDefaultPathsFn;
  const storeFree = x509StoreFreeFn;
  if (
    set1 === undefined ||
    storeNew === undefined ||
    storePaths === undefined ||
    storeFree === undefined
  )
    return false;
  let store = defaultCertStore;
  if (store === 0) {
    invoke(storeNew);
    store = resultNumber(storeNew);
    if (store === 0) return false;
    setNumber(storePaths, 0, store);
    invoke(storePaths);
    if (resultNumber(storePaths) !== 1) {
      setNumber(storeFree, 0, store);
      invoke(storeFree);
      return false;
    }
    defaultCertStore = store;
  }
  setNumber(set1, 0, ctx);
  setNumber(set1, 1, store);
  invoke(set1);
  return true;
}

export function tlsAllocate(length: number): unknown {
  return adoptNodeBuffer(programRealmCore(), allocate(length));
}
export function tlsRelease(value: unknown): void {
  release(bytes(value));
}
export function tlsAddress(value: unknown): number {
  return address(bytes(value));
}
export function addressBytes(base: number, size: number): unknown {
  const result = new Uint8Array(size);
  result.set(bytesAt(base, size));
  return adoptNodeBuffer(programRealmCore(), result);
}
export function tlsCopyOut(source: unknown, count: number): unknown {
  const view = bytes(source);
  const out = new Uint8Array(count);
  out.set(view.subarray(0, count));
  return adoptNodeBuffer(programRealmCore(), out);
}
export function tlsCopyIn(
  dest: unknown,
  destOffset: number,
  source: unknown,
  srcOffset: number,
  count: number,
): void {
  const dst = bytes(dest);
  const src = bytes(source);
  dst.set(src.subarray(srcOffset, srcOffset + count), destOffset);
}
export function bioReadBuffer(bio: number, count: number): unknown {
  const out = new Uint8Array(count);
  const read = BIO_read(bio, out, count);
  if (read !== count) return read;
  return adoptNodeBuffer(programRealmCore(), out);
}
export function tlsText(base: number): string {
  return cStringAt(base);
}
export function bioRead(bio: number, output: unknown, count: number): number {
  return BIO_read(bio, bytes(output), count);
}
export function bioWrite(bio: number, input: unknown, count: number): number {
  return BIO_write(bio, bytes(input), count);
}
export function alpnProtocols(
  connection: number,
  input: unknown,
  count: number,
): number {
  return SSL_set_alpn_protos(connection, bytes(input), count);
}
export function nameEntry(name: number, nid: number, output: unknown): number {
  const data = bytes(output);
  return X509_NAME_get_text_by_NID(name, nid, data, data.length);
}
export function sessionId(session: number): unknown {
  const length = new Uint8Array(4);
  const value = SSL_SESSION_get_id(session, length);
  return addressBytes(value, new DataView(length.buffer).getUint32(0, true));
}
export function setAlpnSelection(
  out: number,
  outLength: number,
  base: number,
  length: number,
): void {
  const window = bytesAt(out, 8);
  const value = new DataView(window.buffer, window.byteOffset, 8);
  value.setUint32(0, base % 4294967296, true);
  value.setUint32(4, Math.floor(base / 4294967296), true);
  bytesAt(outLength, 1)[0] = length;
}
function invokeCallback(callback: unknown, args: unknown[]): number {
  const core = programRealmCore();
  const result = callObjectValueOrThrow(
    callback,
    undefined,
    args,
    core.object,
    core.realm,
  );
  if (typeof result !== "number")
    throw new TypeError("TLS callback did not return a number");
  return result;
}
export function registerAlpn(callback: unknown): number {
  return TintTlsCallbacks_alpn(
    (
      a: number,
      b: number,
      c: number,
      d: number,
      e: number,
      f: number,
    ): number => invokeCallback(callback, [a, b, c, d, e, f]),
  );
}
export function registerSni(callback: unknown): number {
  return TintTlsCallbacks_sni((a: number, b: number, c: number): number =>
    invokeCallback(callback, [a, b, c]),
  );
}
export function registerVerify(): number {
  return TintTlsCallbacks_verify((_a: number, _b: number): number => 1);
}
export function registerSession(callback: unknown): number {
  return TintTlsCallbacks_session((a: number, b: number): number =>
    invokeCallback(callback, [a, b]),
  );
}

const hexTable: string[] = [];
function ensureHexTable(): readonly string[] {
  if (hexTable.length === 0) {
    const digits = "0123456789abcdef";
    for (let i = 0; i < 256; i++)
      hexTable.push(digits.charAt(i >> 4) + digits.charAt(i & 15));
  }
  return hexTable;
}
export function policyDigest(policy: string): string {
  const digest = sha256(encodeUTF8(policy));
  const table = ensureHexTable();
  let result = "";
  for (let index = 0; index < digest.length; index++) {
    const pair = table[digest[index] ?? 0];
    if (pair !== undefined) result += pair;
  }
  return result;
}
