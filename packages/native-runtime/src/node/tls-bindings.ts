// Checked boundary between the stream/realm implementation and OpenSSL.
// Memory passed through a call that can invoke a callback stays external.
import {
  BIO_read,
  BIO_write,
  SSL_set_alpn_protos,
  SSL_SESSION_get_id,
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
  type LibraryHandle,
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

let tlsLibrary: LibraryHandle | undefined = undefined;
const tlsFunctions = new Map<string, ForeignFunction>();

function tlsForeignType(kind: string): ForeignType {
  if (kind === "p") return pointerType;
  if (kind === "i") return intType;
  return voidType;
}

// Keep the trusted binding boundary primitive. Certificate objects and
// ownership decisions live in tls-host.ts.
export function tlsInvoke(
  name: string,
  signature: string,
  a: number,
  b: number,
  c: number,
  d: number,
): number {
  let fn = tlsFunctions.get(name);
  if (fn === undefined) {
    const library = tlsLibrary;
    if (library === undefined) throw new Error("OpenSSL TLS is unavailable");
    const symbol = findSymbol(library, name);
    if (symbol === 0)
      throw new Error("OpenSSL TLS symbol is unavailable: " + name);
    const parameters: ForeignType[] = [];
    for (let i = 1; i < signature.length; i++)
      parameters.push(tlsForeignType(signature.charAt(i)));
    fn = foreignFunction(symbol, {
      parameters,
      result: tlsForeignType(signature.charAt(0)),
      fixedParameters: parameters.length,
      callClass: "leaf",
      errno: "none",
    });
    tlsFunctions.set(name, fn);
  }
  if (signature.length > 1) setNumber(fn, 0, a);
  if (signature.length > 2) setNumber(fn, 1, b);
  if (signature.length > 3) setNumber(fn, 2, c);
  if (signature.length > 4) setNumber(fn, 3, d);
  invoke(fn);
  return signature.charAt(0) === "v" ? 0 : resultNumber(fn);
}

export function loadTLS(): void {
  if (tlsLibrary !== undefined) return;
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
    registerOptionalLibrary("tint:system-openssl-tls", tls);
    tlsLibrary = tls;
  } catch (failure) {
    closeLibrary(tls);
    throw failure;
  }
}

export function tlsPointerAt(base: number): number {
  const window = bytesAt(base, 8);
  return Number(
    new DataView(window.buffer, window.byteOffset, 8).getBigUint64(0, true),
  );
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
