import { Buffer } from "node:buffer";
import {
  Transform,
  Writable,
  type Completion,
  type TransformCallback,
  type TransformOptions,
  type WritableOptions,
} from "./stream.ts";
import { codedError, invalidArgument } from "./coded-errors.ts";
import { schedulingFunction } from "./scheduling.ts";
import {
  createStreamDigest,
  writeStreamDigest,
  finishStreamDigest,
  destroyStreamDigest,
  createCipherState,
  closeCipherState,
  cipherData,
  cipherPadding,
  cipherAAD,
  cipherTag,
  validateSignatureDigest,
  signBytes,
  verifyBytes,
  randomBytes as random,
  deriveKey,
} from "./crypto-stream-host.ts";
import type { DigestLifetime } from "./crypto.ts";

type Input = string | ArrayBufferView;
type Bytes = Input | ArrayBuffer;
function bytes(value: unknown, encoding?: string): Buffer {
  if (typeof value === "string") return Buffer.from(value, encoding);
  if (ArrayBuffer.isView(value))
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  throw invalidArgument(
    "data",
    "a string, Buffer, TypedArray or DataView",
    value,
  );
}
function algorithmName(algorithm: string): string {
  if (typeof algorithm !== "string")
    throw invalidArgument("algorithm", "a string", algorithm);
  return algorithm;
}
function asBuffer(data: unknown): Buffer {
  if (!Buffer.isBuffer(data)) throw new Error("Invalid native crypto result");
  return data;
}
function formatted(
  data: unknown,
  encoding: string | undefined,
): Buffer | string {
  const result = asBuffer(data);
  return encoding === undefined || encoding === "buffer"
    ? result
    : result.toString(encoding);
}
function errorValue(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
function invalidState(operation: string): Error {
  return codedError(
    new Error("Invalid state for operation " + operation),
    "ERR_CRYPTO_INVALID_STATE",
  );
}
function turn(callback: () => void): void {
  const immediate = schedulingFunction("setImmediate");
  if (typeof immediate === "function") immediate(callback);
  else void Promise.resolve().then(callback);
}

export interface HashOptions extends TransformOptions {
  readonly outputLength?: number;
  readonly encoding?: string;
}
class DigestStream extends Transform {
  readonly #state: DigestLifetime;
  constructor(
    algorithm: string,
    key: Buffer | undefined,
    options: HashOptions = {},
  ) {
    super(options);
    this.#state = createStreamDigest(algorithmName(algorithm), key, this);
  }
  update(data: Input, encoding?: string): DigestStream {
    writeStreamDigest(this.#state, bytes(data, encoding));
    return this;
  }
  digest(encoding?: string): Buffer | string {
    const output = finishStreamDigest(
      this.#state,
      encoding === "buffer" ? undefined : encoding,
    );
    return typeof output === "string" ? output : asBuffer(output);
  }
  override _transform(
    chunk: unknown,
    _encoding: string,
    done: TransformCallback,
  ): void {
    try {
      writeStreamDigest(this.#state, bytes(chunk));
    } catch (error) {
      done(errorValue(error));
      return;
    }
    done();
  }
  override _flush(done: TransformCallback): void {
    let digest: Buffer | string;
    try {
      digest = this.digest();
    } catch (error) {
      done(errorValue(error));
      return;
    }
    done(undefined, digest);
  }
  override _destroy(error: Error | null, done: Completion): void {
    destroyStreamDigest(this.#state);
    done(error);
  }
}
export class Hash extends DigestStream {
  constructor(algorithm: string, options?: HashOptions) {
    super(algorithm, undefined, options);
  }
}
export class Hmac extends DigestStream {
  constructor(algorithm: string, key: Bytes, options?: HashOptions) {
    super(algorithm, bytes(key, options?.encoding), options);
  }
}
export function createHash(algorithm: string, options?: HashOptions): Hash {
  return new Hash(algorithm, options);
}
export function createHmac(
  algorithm: string,
  key: Bytes,
  options?: HashOptions,
): Hmac {
  return new Hmac(algorithm, key, options);
}
export function hash(
  algorithm: string,
  data: Input,
  output: string | { outputEncoding?: string } = "hex",
): Buffer | string {
  const encoding =
    typeof output === "string" ? output : (output.outputEncoding ?? "hex");
  if (encoding !== "buffer" && !Buffer.isEncoding(encoding))
    throw codedError(
      new TypeError("Unknown encoding: " + encoding),
      "ERR_UNKNOWN_ENCODING",
    );
  return createHash(algorithm).update(data).digest(encoding);
}

export interface CipherOptions extends TransformOptions {
  readonly authTagLength?: number;
  readonly encoding?: string;
}
class CipherStream extends Transform {
  #state: number;
  readonly #aead: boolean;
  readonly #encrypt: boolean;
  readonly #tagSize: number;
  #authTag: Buffer | undefined = undefined;
  constructor(
    algorithm: string,
    key: Bytes,
    iv: Bytes | null,
    encrypt: boolean,
    options: CipherOptions = {},
  ) {
    super(options);
    const name = algorithmName(algorithm);
    const mode = name.toLowerCase();
    this.#aead = mode.endsWith("-gcm") || mode === "chacha20-poly1305";
    this.#encrypt = encrypt;
    this.#tagSize = options.authTagLength ?? 16;
    if (
      options.authTagLength !== undefined &&
      (!Number.isInteger(this.#tagSize) ||
        this.#tagSize < 4 ||
        this.#tagSize > 16)
    )
      throw codedError(
        new TypeError("Invalid authentication tag length"),
        "ERR_CRYPTO_INVALID_AUTH_TAG",
      );
    this.#state = createCipherState(
      name,
      bytes(key, options.encoding),
      iv === null ? Buffer.alloc(0) : bytes(iv),
      encrypt,
      mode.endsWith("-gcm"),
    );
  }
  #active(operation: string): number {
    if (this.#state === 0) throw invalidState(operation);
    return this.#state;
  }
  #dispose(): void {
    const state = this.#state;
    if (state !== 0) {
      this.#state = 0;
      closeCipherState(state);
    }
  }
  update(
    data: Input,
    inputEncoding?: string,
    outputEncoding?: string,
  ): Buffer | string {
    return formatted(
      cipherData(
        this.#active("update"),
        bytes(data, inputEncoding),
        false,
        this.#aead,
      ),
      outputEncoding,
    );
  }
  final(outputEncoding?: string): Buffer | string {
    const state = this.#active("final");
    try {
      const tail = cipherData(state, Buffer.alloc(0), true, this.#aead);
      if (this.#aead && this.#encrypt) {
        const tag = Buffer.alloc(this.#tagSize);
        cipherTag(state, tag, true);
        this.#authTag = tag;
      }
      return formatted(tail, outputEncoding);
    } finally {
      this.#dispose();
    }
  }
  setAutoPadding(autoPadding: boolean = true): CipherStream {
    cipherPadding(this.#active("setAutoPadding"), autoPadding);
    return this;
  }
  setAAD(data: Input): CipherStream {
    if (!this.#aead) throw invalidState("setAAD");
    cipherAAD(this.#active("setAAD"), bytes(data));
    return this;
  }
  getAuthTag(): Buffer {
    const tag = this.#authTag;
    if (tag === undefined) throw invalidState("getAuthTag");
    return tag;
  }
  setAuthTag(tag: ArrayBufferView): CipherStream {
    if (!this.#aead || this.#encrypt) throw invalidState("setAuthTag");
    cipherTag(this.#active("setAuthTag"), bytes(tag), false);
    return this;
  }
  override _transform(
    chunk: unknown,
    _encoding: string,
    done: TransformCallback,
  ): void {
    let output: unknown;
    try {
      output = cipherData(
        this.#active("update"),
        bytes(chunk),
        false,
        this.#aead,
      );
    } catch (error) {
      done(errorValue(error));
      return;
    }
    done(undefined, asBuffer(output));
  }
  override _flush(done: TransformCallback): void {
    let output: Buffer | string;
    try {
      output = this.final();
    } catch (error) {
      done(errorValue(error));
      return;
    }
    done(undefined, output);
  }
  override _destroy(error: Error | null, done: Completion): void {
    this.#dispose();
    done(error);
  }
}
export class Cipheriv extends CipherStream {
  constructor(
    algorithm: string,
    key: Bytes,
    iv: Bytes | null,
    options?: CipherOptions,
  ) {
    super(algorithm, key, iv, true, options);
  }
}
export class Decipheriv extends CipherStream {
  constructor(
    algorithm: string,
    key: Bytes,
    iv: Bytes | null,
    options?: CipherOptions,
  ) {
    super(algorithm, key, iv, false, options);
  }
}
export function createCipheriv(
  algorithm: string,
  key: Bytes,
  iv: Bytes | null,
  options?: CipherOptions,
): Cipheriv {
  return new Cipheriv(algorithm, key, iv, options);
}
export function createDecipheriv(
  algorithm: string,
  key: Bytes,
  iv: Bytes | null,
  options?: CipherOptions,
): Decipheriv {
  return new Decipheriv(algorithm, key, iv, options);
}

type Key =
  | Bytes
  | {
      key: Bytes;
      passphrase?: string;
      padding?: number;
      saltLength?: number;
      dsaEncoding?: string;
    };
function keyBytes(value: Key): Buffer {
  const settings =
    typeof value === "object" && value !== null && "key" in value
      ? value
      : undefined;
  const key = bytes(settings === undefined ? value : settings.key);
  if (
    key.toString().includes("ENCRYPTED") ||
    settings?.passphrase !== undefined ||
    settings?.padding !== undefined ||
    settings?.saltLength !== undefined ||
    (settings?.dsaEncoding !== undefined && settings.dsaEncoding !== "der")
  )
    throw codedError(
      new Error("Unsupported PEM key options"),
      "ERR_CRYPTO_UNSUPPORTED_OPERATION",
    );
  return key;
}
class SignatureStream extends Writable {
  readonly #algorithm: string;
  readonly #pending = new Array<Buffer>();
  #finalized = false;
  constructor(algorithm: string, options?: WritableOptions) {
    super({ ...options, autoDestroy: false });
    this.#algorithm = algorithmName(algorithm);
    validateSignatureDigest(this.#algorithm);
  }
  update(data: Input, encoding?: string): SignatureStream {
    if (this.#finalized) throw invalidState("update");
    this.#pending.push(Buffer.from(bytes(data, encoding)));
    return this;
  }
  message(): Buffer {
    if (this.#finalized) throw invalidState("signature");
    this.#finalized = true;
    return Buffer.concat(this.#pending.splice(0));
  }
  algorithm(): string {
    return this.#algorithm;
  }
  override _write(chunk: unknown, _encoding: string, done: Completion): void {
    try {
      this.update(bytes(chunk));
    } catch (error) {
      done(errorValue(error));
      return;
    }
    done();
  }
  override _destroy(error: Error | null, done: Completion): void {
    this.#pending.length = 0;
    this.#finalized = true;
    done(error);
  }
}
export class Sign extends SignatureStream {
  sign(privateKey: Key, encoding?: string): Buffer | string {
    return formatted(
      signBytes(this.algorithm(), this.message(), keyBytes(privateKey)),
      encoding,
    );
  }
}
export class Verify extends SignatureStream {
  verify(publicKey: Key, signature: Input, encoding?: string): boolean {
    return verifyBytes(
      this.algorithm(),
      this.message(),
      keyBytes(publicKey),
      bytes(signature, encoding),
    );
  }
}
export function createSign(algorithm: string, options?: WritableOptions): Sign {
  return new Sign(algorithm, options);
}
export function createVerify(
  algorithm: string,
  options?: WritableOptions,
): Verify {
  return new Verify(algorithm, options);
}

export function randomBytes(
  size: number,
  callback?: (error: Error | null, data?: Buffer) => void,
): Buffer | undefined {
  if (typeof size !== "number") throw invalidArgument("size", "a number", size);
  if (callback === undefined) return asBuffer(random(size));
  if (typeof callback !== "function")
    throw invalidArgument("callback", "a function", callback);
  if (!(size >= 0 && size <= 2147483647))
    throw codedError(new RangeError("Invalid size"), "ERR_OUT_OF_RANGE");
  turn(() => {
    let data: Buffer;
    try {
      data = asBuffer(random(size));
    } catch (error) {
      callback(errorValue(error));
      return;
    }
    callback(null, data);
  });
  return undefined;
}
export function randomUUID(options?: {
  disableEntropyCache?: boolean;
}): string {
  if (
    options !== undefined &&
    (options === null || typeof options !== "object" || Array.isArray(options))
  )
    throw invalidArgument("options", "an object", options);
  if (
    options?.disableEntropyCache !== undefined &&
    typeof options.disableEntropyCache !== "boolean"
  )
    throw invalidArgument(
      "options.disableEntropyCache",
      "a boolean",
      options.disableEntropyCache,
    );
  const data = asBuffer(random(16));
  data[6] = ((data[6] ?? 0) & 15) | 64;
  data[8] = ((data[8] ?? 0) & 63) | 128;
  const value = asBuffer(data).toString("hex");
  return (
    value.slice(0, 8) +
    "-" +
    value.slice(8, 12) +
    "-" +
    value.slice(12, 16) +
    "-" +
    value.slice(16, 20) +
    "-" +
    value.slice(20)
  );
}
export function pbkdf2(
  password: Bytes,
  salt: Bytes,
  iterations: number,
  size: number,
  digest: string,
  callback: (error: Error | null, data?: Buffer) => void,
): void {
  if (typeof callback !== "function")
    throw invalidArgument("callback", "a function", callback);
  if (
    !Number.isInteger(iterations) ||
    iterations < 1 ||
    iterations > 2147483647
  )
    throw codedError(new RangeError("Invalid iterations"), "ERR_OUT_OF_RANGE");
  if (!Number.isInteger(size) || size < 0 || size > 2147483647)
    throw codedError(new RangeError("Invalid key length"), "ERR_OUT_OF_RANGE");
  const input = bytes(password);
  const seasoning = bytes(salt);
  const name = algorithmName(digest);
  turn(() => {
    let data: Buffer;
    try {
      data = asBuffer(deriveKey(input, seasoning, iterations, size, name));
    } catch (error) {
      callback(errorValue(error));
      return;
    }
    callback(null, data);
  });
}
export default {
  Hash,
  Hmac,
  Cipheriv,
  Decipheriv,
  Sign,
  Verify,
  createHash,
  createHmac,
  createCipheriv,
  createDecipheriv,
  createSign,
  createVerify,
  hash,
  randomBytes,
  randomUUID,
  pbkdf2,
};
