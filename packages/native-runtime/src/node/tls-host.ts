import { Buffer } from "node:buffer";
import {
  BIO_ctrl_pending,
  BIO_free,
  BIO_new,
  BIO_new_mem_buf,
  BIO_s_mem,
  ERR_clear_error,
  ERR_get_error,
  ERR_reason_error_string,
  EVP_PKEY_free,
  NID_commonName,
  NID_subject_alt_name,
  OPENSSL_sk_num,
  OPENSSL_sk_value,
  PEM_read_bio_PrivateKey,
  PEM_read_bio_X509_AUX,
  SSL_CIPHER_get_name,
  SSL_CIPHER_get_version,
  SSL_CIPHER_standard_name,
  SSL_CTRL_EXTRA_CHAIN_CERT,
  SSL_CTRL_SET_MAX_PROTO_VERSION,
  SSL_CTRL_SET_MIN_PROTO_VERSION,
  SSL_CTRL_SET_SESS_CACHE_MODE,
  SSL_CTRL_SET_TLSEXT_HOSTNAME,
  SSL_CTRL_SET_TLSEXT_SERVERNAME_CB,
  SSL_CTX_callback_ctrl,
  SSL_CTX_check_private_key,
  SSL_CTX_ctrl,
  SSL_CTX_free,
  SSL_CTX_get_cert_store,
  SSL_CTX_new,
  SSL_CTX_sess_set_new_cb,
  SSL_CTX_set_alpn_select_cb,
  SSL_CTX_set_default_verify_paths,
  SSL_CTX_use_PrivateKey,
  SSL_CTX_use_certificate,
  SSL_ERROR_WANT_READ,
  SSL_ERROR_WANT_WRITE,
  SSL_ERROR_ZERO_RETURN,
  SSL_SESS_CACHE_BOTH,
  SSL_TLSEXT_ERR_ALERT_FATAL,
  SSL_TLSEXT_ERR_NOACK,
  SSL_TLSEXT_ERR_OK,
  SSL_VERIFY_FAIL_IF_NO_PEER_CERT,
  SSL_VERIFY_NONE,
  SSL_VERIFY_PEER,
  SSL_ctrl,
  SSL_do_handshake,
  SSL_free,
  SSL_get0_alpn_selected,
  SSL_get1_peer_certificate,
  SSL_get_ciphers,
  SSL_get_current_cipher,
  SSL_get_error,
  SSL_get_servername,
  SSL_get_verify_result,
  SSL_get_version,
  SSL_new,
  SSL_read,
  SSL_set_SSL_CTX,
  SSL_set_accept_state,
  SSL_set_bio,
  SSL_set_connect_state,
  SSL_set_verify,
  SSL_shutdown,
  SSL_write,
  TLS1_1_VERSION,
  TLS1_2_VERSION,
  TLS1_3_VERSION,
  TLS1_VERSION,
  TLSEXT_NAMETYPE_host_name,
  TLS_method,
  X509V3_EXT_print,
  X509_CHECK_FLAG_NO_PARTIAL_WILDCARDS,
  X509_STORE_add_cert,
  X509_V_OK,
  X509_check_host,
  X509_check_ip_asc,
  X509_free,
  X509_get_ext,
  X509_get_ext_by_NID,
  X509_get_issuer_name,
  X509_get_subject_name,
  X509_verify_cert_error_string,
  d2i_X509,
  i2d_SSL_SESSION,
  i2d_X509,
} from "tint:c/openssl-tls";
import {
  loadTLS,
  applyDefaultCertStore,
  tlsAllocate,
  tlsRelease,
  tlsAddress,
  addressBytes,
  tlsCopyOut,
  tlsCopyIn,
  bioReadBuffer,
  tlsText,
  bioRead,
  bioWrite,
  alpnProtocols,
  sessionId,
  nameEntry,
  registerAlpn,
  registerSni,
  registerVerify,
  registerSession,
  setAlpnSelection,
} from "./tls-bindings.ts";
import { isIP } from "./net.ts";
import { invalidArgument } from "./coded-errors.ts";

export function error(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}
function text(pointer: number): string {
  return pointer === 0 ? "" : tlsText(pointer);
}
function opensslError(code = "ERR_SSL_PROTOCOL_ERROR"): Error {
  const detail = ERR_get_error();
  const message =
    detail === 0
      ? "OpenSSL operation failed"
      : text(ERR_reason_error_string(detail));
  ERR_clear_error();
  return error(code, message);
}
function requireOne(value: number): void {
  if (value !== 1) throw opensslError();
}
function requirePointer(value: number): number {
  if (value === 0) throw opensslError();
  return value;
}
function stableBuffer(length: number): Buffer {
  const value = tlsAllocate(length);
  if (!Buffer.isBuffer(value)) throw new TypeError("Invalid native TLS buffer");
  return value;
}
function copyBytes(base: number, length: number): Buffer {
  const value = addressBytes(base, length);
  if (!Buffer.isBuffer(value))
    throw new TypeError("Invalid native TLS byte window");
  return value;
}
function pointer(view: Uint8Array): number {
  return tlsAddress(view);
}
function withBytes<T>(bytes: Uint8Array, use: (base: number) => T): T {
  const storage = stableBuffer(Math.max(1, bytes.length));
  try {
    storage.set(bytes);
    return use(pointer(storage));
  } finally {
    tlsRelease(storage);
  }
}
function pemBio<T>(pem: string | Uint8Array, use: (bio: number) => T): T {
  const data = typeof pem === "string" ? Buffer.from(pem) : pem;
  return withBytes(data, (base) => {
    const bio = requirePointer(BIO_new_mem_buf(base, data.length));
    try {
      return use(bio);
    } finally {
      BIO_free(bio);
    }
  });
}
type Credential = string | Uint8Array;
export interface SecureContextOptions {
  key?: Credential;
  cert?: Credential | readonly Credential[];
  ca?: Credential | readonly Credential[];
  minVersion?: string;
  maxVersion?: string;
}
function certificates(input: Credential | readonly Credential[]): string[] {
  const list =
    typeof input === "string" || input instanceof Uint8Array ? [input] : input;
  const result: string[] = [];
  for (const item of list) {
    const pem = typeof item === "string" ? item : Buffer.from(item).toString();
    const matches = pem.match(
      /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
    );
    if (matches === null)
      throw error("ERR_OSSL_PEM_NO_START_LINE", "Invalid certificate PEM");
    result.push(...matches);
  }
  return result;
}
function parseCertificate<T>(pem: string, use: (certificate: number) => T): T {
  return pemBio(pem, (bio) => {
    const certificate = requirePointer(PEM_read_bio_X509_AUX(bio, 0, 0, 0));
    try {
      return use(certificate);
    } finally {
      X509_free(certificate);
    }
  });
}
function protocol(value: string): number {
  switch (value) {
    case "TLSv1":
      return TLS1_VERSION;
    case "TLSv1.1":
      return TLS1_1_VERSION;
    case "TLSv1.2":
      return TLS1_2_VERSION;
    case "TLSv1.3":
      return TLS1_3_VERSION;
    default:
      throw error(
        "ERR_TLS_INVALID_PROTOCOL_VERSION",
        "Unsupported TLS version: " + value,
      );
  }
}
export const DEFAULT_MIN_VERSION = "TLSv1.2";
export const DEFAULT_MAX_VERSION = "TLSv1.3";

interface Hooks {
  selectALPN: (offer: Uint8Array) => number;
  serverName: (name: string) => SecureContext | undefined;
  session: (id: Buffer, session: Buffer) => void;
  sniError?: Error;
  alternate?: SecureContext | undefined;
}
const connections = new Map<number, Hooks>();
interface CallbackAddresses {
  alpn: number;
  sni: number;
  verify: number;
  session: number;
}
let callbacks: CallbackAddresses | undefined;
function serialize(
  value: number,
  encode: (value: number, output: number) => number,
): Buffer {
  const length = encode(value, 0);
  if (length <= 0) return Buffer.alloc(0);
  const storage = stableBuffer(length + 8);
  try {
    const start = pointer(storage);
    new DataView(storage.buffer).setBigUint64(0, BigInt(start + 8), true);
    if (encode(value, start) !== length) return Buffer.alloc(0);
    return Buffer.from(storage.subarray(8));
  } finally {
    tlsRelease(storage);
  }
}
function callbackAddresses(): CallbackAddresses {
  if (callbacks !== undefined) return callbacks;
  const alpn = registerAlpn(
    (
      connection: number,
      out: number,
      outLength: number,
      input: number,
      length: number,
      _argument: number,
    ): number => {
      const hooks = connections.get(connection);
      if (hooks === undefined) return SSL_TLSEXT_ERR_NOACK;
      const offer = copyBytes(input, length);
      const at = hooks.selectALPN(offer);
      if (at < 0) return SSL_TLSEXT_ERR_NOACK;
      const size = offer[at] ?? 0;
      if (size === 0 || at + size >= length) return SSL_TLSEXT_ERR_ALERT_FATAL;
      setAlpnSelection(out, outLength, input + at + 1, size);
      return SSL_TLSEXT_ERR_OK;
    },
  );
  const sni = registerSni(
    (connection: number, _alert: number, _arg: number): number => {
      const hooks = connections.get(connection);
      if (hooks === undefined) return SSL_TLSEXT_ERR_NOACK;
      try {
        const name = text(
          SSL_get_servername(connection, TLSEXT_NAMETYPE_host_name),
        );
        if (name === "") return SSL_TLSEXT_ERR_NOACK;
        const context = hooks.serverName(name);
        if (context !== undefined) {
          requirePointer(SSL_set_SSL_CTX(connection, context._handle));
          context._retain();
          hooks.alternate?._release();
          hooks.alternate = context;
        }
        return SSL_TLSEXT_ERR_OK;
      } catch (failure) {
        hooks.sniError =
          failure instanceof Error
            ? failure
            : error("ERR_TLS_SNI_CALLBACK", String(failure));
        return SSL_TLSEXT_ERR_ALERT_FATAL;
      }
    },
  );
  const verify = registerVerify();
  const session = registerSession(
    (connection: number, value: number): number => {
      const hooks = connections.get(connection);
      if (hooks !== undefined) {
        const id = sessionId(value);
        if (!Buffer.isBuffer(id)) return 0;
        const data = serialize(value, i2d_SSL_SESSION);
        if (data.length !== 0)
          queueMicrotask(() => {
            hooks.session(id, data);
          });
      }
      return 0;
    },
  );
  callbacks = { alpn, sni, verify, session };
  return callbacks;
}
const cleanup = new FinalizationRegistry<number>((handle) => {
  SSL_CTX_free(handle);
});
export class SecureContext {
  readonly _handle: number;
  #refs = 0;
  #pinned = true;
  #freed = false;
  constructor(options: SecureContextOptions = {}) {
    loadTLS();
    ERR_clear_error();
    const handle = requirePointer(SSL_CTX_new(TLS_method()));
    try {
      const minimum = protocol(options.minVersion ?? DEFAULT_MIN_VERSION);
      const maximum = protocol(options.maxVersion ?? DEFAULT_MAX_VERSION);
      if (minimum > maximum)
        throw error(
          "ERR_TLS_INVALID_PROTOCOL_VERSION",
          "Minimum TLS version is greater than maximum version",
        );
      requireOne(
        SSL_CTX_ctrl(handle, SSL_CTRL_SET_MIN_PROTO_VERSION, minimum, 0),
      );
      requireOne(
        SSL_CTX_ctrl(handle, SSL_CTRL_SET_MAX_PROTO_VERSION, maximum, 0),
      );
      if (options.ca === undefined) {
        if (!applyDefaultCertStore(handle))
          SSL_CTX_set_default_verify_paths(handle);
      } else
        for (const pem of certificates(options.ca)) {
          parseCertificate(pem, (certificate) => {
            requireOne(
              X509_STORE_add_cert(SSL_CTX_get_cert_store(handle), certificate),
            );
          });
        }
      if (options.cert !== undefined) {
        const chain = certificates(options.cert);
        const first = chain.shift();
        if (first !== undefined)
          parseCertificate(first, (certificate) => {
            requireOne(SSL_CTX_use_certificate(handle, certificate));
          });
        for (const pem of chain)
          pemBio(pem, (bio) => {
            const certificate = requirePointer(
              PEM_read_bio_X509_AUX(bio, 0, 0, 0),
            );
            if (
              SSL_CTX_ctrl(
                handle,
                SSL_CTRL_EXTRA_CHAIN_CERT,
                0,
                certificate,
              ) !== 1
            ) {
              X509_free(certificate);
              throw opensslError();
            }
          });
      }
      if (options.key !== undefined) {
        const key =
          typeof options.key === "string"
            ? options.key
            : Buffer.from(options.key).toString();
        // OpenSSL's default PEM password callback would read interactively.
        if (
          key.includes("BEGIN ENCRYPTED PRIVATE KEY") ||
          /Proc-Type:[^\r\n]*ENCRYPTED/i.test(key)
        )
          throw error(
            "ERR_TLS_ENCRYPTED_KEY",
            "Encrypted PEM keys are unsupported",
          );
        pemBio(key, (bio) => {
          const privateKey = requirePointer(
            PEM_read_bio_PrivateKey(bio, 0, 0, 0),
          );
          try {
            requireOne(SSL_CTX_use_PrivateKey(handle, privateKey));
          } finally {
            EVP_PKEY_free(privateKey);
          }
        });
      }
      if (options.cert !== undefined && options.key !== undefined)
        requireOne(SSL_CTX_check_private_key(handle));
      const hooks = callbackAddresses();
      SSL_CTX_set_alpn_select_cb(handle, hooks.alpn, 0);
      SSL_CTX_callback_ctrl(
        handle,
        SSL_CTRL_SET_TLSEXT_SERVERNAME_CB,
        hooks.sni,
      );
      SSL_CTX_ctrl(
        handle,
        SSL_CTRL_SET_SESS_CACHE_MODE,
        SSL_SESS_CACHE_BOTH,
        0,
      );
      SSL_CTX_sess_set_new_cb(handle, hooks.session);
      this._handle = handle;
      cleanup.register(this, handle, this);
    } catch (failure) {
      SSL_CTX_free(handle);
      throw failure;
    }
  }
  _retain(): void {
    this.#refs++;
  }
  _release(): void {
    this.#refs--;
    if (this.#refs <= 0 && !this.#pinned) this.#dispose();
  }
  _unpin(): void {
    this.#pinned = false;
    if (this.#refs <= 0) this.#dispose();
  }
  #dispose(): void {
    if (this.#freed) return;
    this.#freed = true;
    cleanup.unregister(this);
    SSL_CTX_free(this._handle);
  }
}

export interface Certificate {
  subject?: { CN?: string };
  issuer?: { CN?: string };
  subjectaltname?: string;
  raw?: Buffer;
}
export interface Cipher {
  name: string;
  standardName: string;
  version: string;
}
function commonName(name: number): { CN?: string } {
  if (name === 0) return {};
  const output = Buffer.alloc(1024);
  const n = nameEntry(name, NID_commonName, output);
  return n < 0
    ? {}
    : { CN: output.subarray(0, Math.min(n, output.length - 1)).toString() };
}
function certificateInfo(certificate: number): Certificate {
  const result: Certificate = {
    subject: commonName(X509_get_subject_name(certificate)),
    issuer: commonName(X509_get_issuer_name(certificate)),
    raw: serialize(certificate, i2d_X509),
  };
  const index = X509_get_ext_by_NID(certificate, NID_subject_alt_name, -1);
  if (index >= 0) {
    const bio = requirePointer(BIO_new(BIO_s_mem()));
    try {
      if (X509V3_EXT_print(bio, X509_get_ext(certificate, index), 0, 0) === 1) {
        const output = Buffer.alloc(BIO_ctrl_pending(bio));
        const size = bioRead(bio, output, output.length);
        if (size > 0)
          result.subjectaltname = output.subarray(0, size).toString();
      }
    } finally {
      BIO_free(bio);
    }
  }
  return result;
}
function mismatch(host: string, cert: Certificate): Error {
  return Object.assign(
    error(
      "ERR_TLS_CERT_ALTNAME_INVALID",
      "Hostname/IP does not match certificate's altnames: " + host,
    ),
    { host, cert },
  );
}
function matchesName(certificate: number, host: string): boolean {
  const ip = isIP(host);
  return ip !== 0
    ? X509_check_ip_asc(certificate, host, 0) === 1
    : X509_check_host(
        certificate,
        host,
        0,
        X509_CHECK_FLAG_NO_PARTIAL_WILDCARDS,
        0,
      ) === 1;
}
function wildcard(pattern: string, host: string): boolean {
  const name = pattern.toLowerCase().replace(/\.$/, "");
  const value = host.toLowerCase().replace(/\.$/, "");
  const dot = value.indexOf(".");
  return (
    name === value ||
    (name.startsWith("*.") &&
      name.slice(2).includes(".") &&
      dot > 0 &&
      value.slice(dot + 1) === name.slice(2))
  );
}
export function checkServerIdentity(
  host: string,
  cert: Certificate,
): Error | undefined {
  if (typeof host !== "string" || host.includes("\0"))
    throw invalidArgument("host", "a hostname string", host);
  const raw = cert.raw;
  if (raw !== undefined && raw.length > 0) {
    loadTLS();
    const memory = stableBuffer(raw.length + 8);
    try {
      memory.set(raw, 8);
      const base = pointer(memory);
      new DataView(memory.buffer).setBigUint64(0, BigInt(base + 8), true);
      const parsed = d2i_X509(0, base, raw.length);
      if (parsed !== 0) {
        try {
          return matchesName(parsed, host) ? undefined : mismatch(host, cert);
        } finally {
          X509_free(parsed);
        }
      }
      ERR_clear_error();
      return mismatch(host, cert);
    } finally {
      tlsRelease(memory);
    }
  }
  const alternatives = cert.subjectaltname?.split(", ") ?? [];
  const ip = isIP(host);
  if (ip !== 0) {
    return alternatives.some((entry) => entry === "IP Address:" + host)
      ? undefined
      : mismatch(host, cert);
  }
  const names = alternatives
    .filter((entry) => entry.startsWith("DNS:"))
    .map((entry) => entry.slice(4));
  const cn = cert.subject?.CN;
  if (
    (names.length === 0 && cn !== undefined && wildcard(cn, host)) ||
    names.some((name) => wildcard(name, host))
  )
    return undefined;
  return mismatch(host, cert);
}
function verifyCode(status: number): string {
  switch (status) {
    case 9:
      return "CERT_NOT_YET_VALID";
    case 10:
      return "CERT_HAS_EXPIRED";
    case 18:
      return "DEPTH_ZERO_SELF_SIGNED_CERT";
    case 19:
      return "SELF_SIGNED_CERT_IN_CHAIN";
    case 20:
      return "UNABLE_TO_GET_ISSUER_CERT_LOCALLY";
    case 21:
      return "UNABLE_TO_VERIFY_LEAF_SIGNATURE";
    case 23:
      return "CERT_REVOKED";
    default:
      return "ERR_TLS_CERTIFICATE_VERIFY_FAILED";
  }
}
export function getCiphers(): string[] {
  const context = new SecureContext();
  const connection = requirePointer(SSL_new(context._handle));
  try {
    const ciphers = SSL_get_ciphers(connection);
    const names: string[] = [];
    for (let index = 0; index < OPENSSL_sk_num(ciphers); index++)
      names.push(
        text(
          SSL_CIPHER_get_name(OPENSSL_sk_value(ciphers, index)),
        ).toLowerCase(),
      );
    return Array.from(new Set(names)).sort();
  } finally {
    SSL_free(connection);
    context._unpin();
  }
}
const tlsScratchSize = 65536;
const tlsOutputChunkLimit = 131072;
let sharedScratch: Buffer | undefined = undefined;
let sharedScratchAddress = 0;
function ensureScratch(): Buffer {
  if (sharedScratch === undefined) {
    sharedScratch = stableBuffer(tlsScratchSize);
    sharedScratchAddress = pointer(sharedScratch);
  }
  return sharedScratch;
}

export class NativeTLS {
  readonly #ssl: number;
  readonly #input: number;
  readonly #output: number;
  readonly #hooks: Hooks;
  readonly #context: SecureContext;
  #closed = false;
  constructor(
    context: SecureContext,
    server: boolean,
    sni: string,
    verify: boolean,
    requireCert: boolean,
    strict: boolean,
    alpn: Uint8Array,
    hooks: Hooks,
  ) {
    this.#context = context;
    this.#hooks = hooks;
    context._retain();
    ERR_clear_error();
    const connection = SSL_new(context._handle);
    if (connection === 0) {
      context._release();
      throw opensslError();
    }
    let input = 0,
      output = 0;
    let owned = false;
    try {
      input = requirePointer(BIO_new(BIO_s_mem()));
      output = requirePointer(BIO_new(BIO_s_mem()));
      SSL_set_bio(connection, input, output);
      owned = true;
      SSL_set_verify(
        connection,
        verify
          ? SSL_VERIFY_PEER |
              (requireCert && strict ? SSL_VERIFY_FAIL_IF_NO_PEER_CERT : 0)
          : SSL_VERIFY_NONE,
        strict ? 0 : callbackAddresses().verify,
      );
      if (server) SSL_set_accept_state(connection);
      else {
        SSL_set_connect_state(connection);
        if (sni !== "") {
          const data = Buffer.from(sni + "\0");
          const scratch = ensureScratch();
          if (data.length <= scratch.length) {
            tlsCopyIn(scratch, 0, data, 0, data.length);
            requireOne(
              SSL_ctrl(
                connection,
                SSL_CTRL_SET_TLSEXT_HOSTNAME,
                TLSEXT_NAMETYPE_host_name,
                sharedScratchAddress,
              ),
            );
          } else {
            withBytes(data, (base) => {
              requireOne(
                SSL_ctrl(
                  connection,
                  SSL_CTRL_SET_TLSEXT_HOSTNAME,
                  TLSEXT_NAMETYPE_host_name,
                  base,
                ),
              );
            });
          }
        }
        if (
          alpn.length !== 0 &&
          alpnProtocols(connection, alpn, alpn.length) !== 0
        )
          throw error("ERR_TLS_ALPN_INVALID", "Invalid ALPN protocol list");
      }
      this.#ssl = connection;
      this.#input = input;
      this.#output = output;
      connections.set(connection, hooks);
    } catch (failure) {
      SSL_free(connection);
      if (!owned) {
        if (input !== 0) BIO_free(input);
        if (output !== 0) BIO_free(output);
      }
      context._release();
      throw failure;
    }
  }
  #status(result: number): number {
    if (result > 0) return result;
    const code = SSL_get_error(this.#ssl, result);
    if (code === SSL_ERROR_WANT_READ || code === SSL_ERROR_WANT_WRITE)
      return -1;
    if (code === SSL_ERROR_ZERO_RETURN) return 0;
    throw this.#hooks.sniError ?? this.verifyError() ?? opensslError();
  }
  handshake(): boolean {
    ERR_clear_error();
    return this.#status(SSL_do_handshake(this.#ssl)) === 1;
  }
  input(bytes: Uint8Array): void {
    if (bioWrite(this.#input, bytes, bytes.length) !== bytes.length)
      throw opensslError();
  }
  output(): Buffer | null {
    const pending = BIO_ctrl_pending(this.#output);
    if (pending === 0) return null;
    const n = pending > tlsOutputChunkLimit ? tlsOutputChunkLimit : pending;
    const result = bioReadBuffer(this.#output, n);
    if (!Buffer.isBuffer(result)) throw opensslError();
    return result;
  }
  read(): Buffer | null | undefined {
    const scratch = ensureScratch();
    ERR_clear_error();
    const count = this.#status(
      SSL_read(this.#ssl, sharedScratchAddress, scratch.length),
    );
    if (count === 0) return null;
    if (count < 0) return undefined;
    const result = tlsCopyOut(scratch, count);
    if (!Buffer.isBuffer(result))
      throw new TypeError("Invalid native TLS buffer");
    return result;
  }
  write(bytes: Uint8Array, offset = 0, length = bytes.length - offset): number {
    const scratch = ensureScratch();
    const count = length > scratch.length ? scratch.length : length;
    if (count === 0) return 0;
    tlsCopyIn(scratch, 0, bytes, offset, count);
    ERR_clear_error();
    return this.#status(SSL_write(this.#ssl, sharedScratchAddress, count));
  }
  writeBatch(
    chunks: readonly Uint8Array[],
    startIndex: number,
    startOffset: number,
  ): number {
    const scratch = ensureScratch();
    let packed = 0;
    let index = startIndex;
    let offset = startOffset;
    while (index < chunks.length && packed < scratch.length) {
      const part = chunks[index];
      if (part === undefined) break;
      const avail = part.length - offset;
      if (avail > 0) {
        const room = scratch.length - packed;
        const take = avail < room ? avail : room;
        tlsCopyIn(scratch, packed, part, offset, take);
        packed += take;
        if (take < avail) break;
      }
      index++;
      offset = 0;
    }
    if (packed === 0) return 0;
    ERR_clear_error();
    return this.#status(SSL_write(this.#ssl, sharedScratchAddress, packed));
  }
  shutdown(): void {
    ERR_clear_error();
    const result = SSL_shutdown(this.#ssl);
    if (result < 0) this.#status(result);
  }
  get alpn(): string | false {
    const output = ensureScratch();
    SSL_get0_alpn_selected(
      this.#ssl,
      sharedScratchAddress,
      sharedScratchAddress + 8,
    );
    const view = new DataView(output.buffer, output.byteOffset, 16);
    const size = view.getUint32(8, true);
    return size === 0
      ? false
      : copyBytes(Number(view.getBigUint64(0, true)), size).toString();
  }
  hasPeerCertificate(): boolean {
    const certificate = SSL_get1_peer_certificate(this.#ssl);
    if (certificate === 0) return false;
    X509_free(certificate);
    return true;
  }
  verifyPeerIdentity(host: string): Error | undefined {
    const certificate = SSL_get1_peer_certificate(this.#ssl);
    if (certificate === 0)
      return error(
        "ERR_TLS_PEER_DID_NOT_RETURN_A_CERTIFICATE",
        "Peer did not return a certificate",
      );
    try {
      if (typeof host !== "string" || host.includes("\0"))
        throw invalidArgument("host", "a hostname string", host);
      if (matchesName(certificate, host)) return undefined;
      return mismatch(host, certificateInfo(certificate));
    } finally {
      X509_free(certificate);
    }
  }
  getPeerCertificate(): Certificate {
    const certificate = SSL_get1_peer_certificate(this.#ssl);
    if (certificate === 0) return {};
    try {
      return certificateInfo(certificate);
    } finally {
      X509_free(certificate);
    }
  }
  verifyError(): Error | undefined {
    const status = SSL_get_verify_result(this.#ssl);
    return status === X509_V_OK
      ? undefined
      : error(verifyCode(status), text(X509_verify_cert_error_string(status)));
  }
  getCipher(): Cipher | undefined {
    const value = SSL_get_current_cipher(this.#ssl);
    if (value === 0) return undefined;
    return {
      name: text(SSL_CIPHER_get_name(value)),
      standardName: text(SSL_CIPHER_standard_name(value)),
      version: text(SSL_CIPHER_get_version(value)),
    };
  }
  getProtocol(): string {
    return text(SSL_get_version(this.#ssl));
  }
  get servername(): string {
    return text(SSL_get_servername(this.#ssl, TLSEXT_NAMETYPE_host_name));
  }
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    connections.delete(this.#ssl);
    SSL_free(this.#ssl);
    const alternate = this.#hooks.alternate;
    this.#hooks.alternate = undefined;
    alternate?._release();
    this.#context._release();
  }
}
