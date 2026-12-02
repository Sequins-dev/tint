import { Buffer } from "node:buffer";
import { bufferEncoding } from "./buffer-encoding.ts";
import { StringDecoder } from "./string-decoder.ts";
import {
  Duplex,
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
  oneShotHash,
  createStreamDigest,
  writeStreamDigest,
  finishStreamDigest,
  destroyStreamDigest,
  createCipherState,
  closeCipherState,
  cipherData,
  cipherPadding,
  cipherAAD,
  cipherGetTag,
  cipherSetTag,
  createSignatureState,
  writeSignatureState,
  finishSignState,
  finishVerifyState,
  destroySignatureState,
  randomBytes as random,
  deriveKey,
} from "./crypto-stream-host.ts";
import type { DigestLifetime } from "./crypto.ts";

type Input = string | ArrayBufferView;
type Bytes = Input | ArrayBuffer;
type EventName = string | symbol;
type Listener = (...args: unknown[]) => unknown;
type WritableTarget = Writable | Duplex;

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
function asBufferOrString(data: unknown): Buffer | string {
  return typeof data === "string" ? data : asBuffer(data);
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

/** Lazy Transform base matching Node's LazyTransform: keeps Transform.prototype
 * on the prototype chain so `instanceof Transform` holds, while deferring the
 * backing Transform/Duplex/EventEmitter allocation until stream APIs are used. */
class LazyTransform {
  readonly #options: TransformOptions | undefined;
  #stream: Transform | undefined = undefined;
  constructor(options?: TransformOptions) {
    this.#options = options;
    if (
      options !== undefined &&
      (options.signal !== undefined ||
        options.destroy !== undefined ||
        options.transform !== undefined ||
        options.flush !== undefined)
    )
      this._stream();
  }
  _stream(): Transform {
    let stream = this.#stream;
    if (stream === undefined) {
      const options = this.#options;
      stream = new Transform({
        ...options,
        transform: (chunk, encoding, done): void => {
          this._transform(chunk, encoding, done);
        },
        flush: (done): void => {
          this._flush(done);
        },
        destroy: (error, done): void => {
          this._destroy(error, done);
        },
      });
      this.#stream = stream;
    }
    return stream;
  }
  _transform(
    _chunk: unknown,
    _encoding: string,
    done: TransformCallback,
  ): void {
    done();
  }
  _flush(done: TransformCallback): void {
    done();
  }
  _destroy(error: Error | null, done: Completion): void {
    done(error);
  }
  get destroyed(): boolean {
    return this.#stream === undefined ? false : this.#stream.destroyed;
  }
  get closed(): boolean {
    return this.#stream === undefined ? false : this.#stream.closed;
  }
  get errored(): Error | null {
    return this.#stream === undefined ? null : this.#stream.errored;
  }
  get autoDestroy(): boolean {
    return this._stream().autoDestroy;
  }
  get emitClose(): boolean {
    return this._stream().emitClose;
  }
  get allowHalfOpen(): boolean {
    return this._stream().allowHalfOpen;
  }
  set allowHalfOpen(value: boolean) {
    this._stream().allowHalfOpen = value;
  }
  get readable(): boolean {
    return this._stream().readable;
  }
  get readableEnded(): boolean {
    return this._stream().readableEnded;
  }
  get readableFlowing(): boolean | null {
    return this._stream().readableFlowing;
  }
  get readableLength(): number {
    return this._stream().readableLength;
  }
  get readableHighWaterMark(): number {
    return this._stream().readableHighWaterMark;
  }
  get readableObjectMode(): boolean {
    return this._stream().readableObjectMode;
  }
  get writable(): boolean {
    return this._stream().writable;
  }
  get writableEnded(): boolean {
    return this._stream().writableEnded;
  }
  get writableFinished(): boolean {
    return this._stream().writableFinished;
  }
  get writableNeedDrain(): boolean {
    return this._stream().writableNeedDrain;
  }
  get writableLength(): number {
    return this._stream().writableLength;
  }
  get writableHighWaterMark(): number {
    return this._stream().writableHighWaterMark;
  }
  get writableObjectMode(): boolean {
    return this._stream().writableObjectMode;
  }
  addListener(name: EventName, listener: Listener): LazyTransform {
    this._stream().addListener(name, listener);
    return this;
  }
  on(name: EventName, listener: Listener): LazyTransform {
    this._stream().on(name, listener);
    return this;
  }
  once(name: EventName, listener: Listener): LazyTransform {
    this._stream().once(name, listener);
    return this;
  }
  prependListener(name: EventName, listener: Listener): LazyTransform {
    this._stream().prependListener(name, listener);
    return this;
  }
  prependOnceListener(name: EventName, listener: Listener): LazyTransform {
    this._stream().prependOnceListener(name, listener);
    return this;
  }
  removeListener(name: EventName, listener: Listener): LazyTransform {
    this._stream().removeListener(name, listener);
    return this;
  }
  off(name: EventName, listener: Listener): LazyTransform {
    this._stream().off(name, listener);
    return this;
  }
  removeAllListeners(name?: EventName): LazyTransform {
    this._stream().removeAllListeners(name);
    return this;
  }
  emit(name: EventName, ...args: unknown[]): boolean {
    return this._stream().emit(name, ...args);
  }
  rawListeners(name: EventName): Listener[] {
    return this._stream().rawListeners(name);
  }
  listeners(name: EventName): Listener[] {
    return this._stream().listeners(name);
  }
  listenerCount(name: EventName, listener?: Listener): number {
    return this._stream().listenerCount(name, listener);
  }
  eventNames(): EventName[] {
    return this._stream().eventNames();
  }
  setMaxListeners(value: number): LazyTransform {
    this._stream().setMaxListeners(value);
    return this;
  }
  getMaxListeners(): number {
    return this._stream().getMaxListeners();
  }
  setEncoding(encoding: string): LazyTransform {
    this._stream().setEncoding(encoding);
    return this;
  }
  setDefaultEncoding(encoding: string): LazyTransform {
    this._stream().setDefaultEncoding(encoding);
    return this;
  }
  push(chunk: unknown, encoding?: string): boolean {
    return this._stream().push(chunk, encoding);
  }
  read(): unknown {
    return this._stream().read();
  }
  pause(): LazyTransform {
    this._stream().pause();
    return this;
  }
  resume(): LazyTransform {
    this._stream().resume();
    return this;
  }
  isPaused(): boolean {
    return this._stream().isPaused();
  }
  pipe<W extends WritableTarget>(
    destination: W,
    options?: { readonly end?: boolean },
  ): W {
    return this._stream().pipe(destination, options);
  }
  unpipe(destination?: WritableTarget): LazyTransform {
    this._stream().unpipe(destination);
    return this;
  }
  write(
    chunk: unknown,
    encoding?: string | Completion,
    callback?: Completion,
  ): boolean {
    return this._stream().write(chunk, encoding, callback);
  }
  end(
    chunk?: unknown,
    encoding?: string | Completion,
    callback?: Completion,
  ): LazyTransform {
    this._stream().end(chunk, encoding, callback);
    return this;
  }
  destroy(error?: Error | null): LazyTransform {
    this._stream().destroy(error);
    return this;
  }
  waitClosed(): Promise<void> {
    return this._stream().waitClosed();
  }
  [Symbol.asyncIterator](): AsyncIterableIterator<unknown> {
    return this._stream()[Symbol.asyncIterator]();
  }
}
Object.setPrototypeOf(LazyTransform.prototype, Transform.prototype);

/** Lazy Writable base for Sign and Verify (`instanceof Writable`). */
class LazyWritable {
  readonly #options: WritableOptions | undefined;
  readonly #autoDestroy: boolean;
  #stream: Writable | undefined = undefined;
  constructor(options?: WritableOptions, autoDestroy: boolean = true) {
    this.#options = options;
    this.#autoDestroy = autoDestroy;
    if (
      options !== undefined &&
      (options.signal !== undefined ||
        options.destroy !== undefined ||
        options.write !== undefined ||
        options.final !== undefined)
    )
      this._stream();
  }
  _stream(): Writable {
    let stream = this.#stream;
    if (stream === undefined) {
      const options = this.#options;
      stream = new Writable({
        ...options,
        autoDestroy: this.#autoDestroy,
        write: (chunk, encoding, done): void => {
          this._write(chunk, encoding, done);
        },
        destroy: (error, done): void => {
          this._destroy(error, done);
        },
      });
      this.#stream = stream;
    }
    return stream;
  }
  _write(_chunk: unknown, _encoding: string, done: Completion): void {
    done();
  }
  _destroy(error: Error | null, done: Completion): void {
    done(error);
  }
  get destroyed(): boolean {
    return this.#stream === undefined ? false : this.#stream.destroyed;
  }
  get closed(): boolean {
    return this.#stream === undefined ? false : this.#stream.closed;
  }
  get errored(): Error | null {
    return this.#stream === undefined ? null : this.#stream.errored;
  }
  get autoDestroy(): boolean {
    return this._stream().autoDestroy;
  }
  get emitClose(): boolean {
    return this._stream().emitClose;
  }
  get endOnPipe(): boolean {
    return this._stream().endOnPipe;
  }
  set endOnPipe(value: boolean) {
    this._stream().endOnPipe = value;
  }
  get writable(): boolean {
    return this._stream().writable;
  }
  get writableEnded(): boolean {
    return this._stream().writableEnded;
  }
  get writableFinished(): boolean {
    return this._stream().writableFinished;
  }
  get writableNeedDrain(): boolean {
    return this._stream().writableNeedDrain;
  }
  get writableLength(): number {
    return this._stream().writableLength;
  }
  get writableHighWaterMark(): number {
    return this._stream().writableHighWaterMark;
  }
  get writableObjectMode(): boolean {
    return this._stream().writableObjectMode;
  }
  addListener(name: EventName, listener: Listener): LazyWritable {
    this._stream().addListener(name, listener);
    return this;
  }
  on(name: EventName, listener: Listener): LazyWritable {
    this._stream().on(name, listener);
    return this;
  }
  once(name: EventName, listener: Listener): LazyWritable {
    this._stream().once(name, listener);
    return this;
  }
  prependListener(name: EventName, listener: Listener): LazyWritable {
    this._stream().prependListener(name, listener);
    return this;
  }
  prependOnceListener(name: EventName, listener: Listener): LazyWritable {
    this._stream().prependOnceListener(name, listener);
    return this;
  }
  removeListener(name: EventName, listener: Listener): LazyWritable {
    this._stream().removeListener(name, listener);
    return this;
  }
  off(name: EventName, listener: Listener): LazyWritable {
    this._stream().off(name, listener);
    return this;
  }
  removeAllListeners(name?: EventName): LazyWritable {
    this._stream().removeAllListeners(name);
    return this;
  }
  emit(name: EventName, ...args: unknown[]): boolean {
    return this._stream().emit(name, ...args);
  }
  rawListeners(name: EventName): Listener[] {
    return this._stream().rawListeners(name);
  }
  listeners(name: EventName): Listener[] {
    return this._stream().listeners(name);
  }
  listenerCount(name: EventName, listener?: Listener): number {
    return this._stream().listenerCount(name, listener);
  }
  eventNames(): EventName[] {
    return this._stream().eventNames();
  }
  setMaxListeners(value: number): LazyWritable {
    this._stream().setMaxListeners(value);
    return this;
  }
  getMaxListeners(): number {
    return this._stream().getMaxListeners();
  }
  setDefaultEncoding(encoding: string): LazyWritable {
    this._stream().setDefaultEncoding(encoding);
    return this;
  }
  write(
    chunk: unknown,
    encoding?: string | Completion,
    callback?: Completion,
  ): boolean {
    return this._stream().write(chunk, encoding, callback);
  }
  end(
    chunk?: unknown,
    encoding?: string | Completion,
    callback?: Completion,
  ): LazyWritable {
    this._stream().end(chunk, encoding, callback);
    return this;
  }
  destroy(error?: Error | null): LazyWritable {
    this._stream().destroy(error);
    return this;
  }
  waitClosed(): Promise<void> {
    return this._stream().waitClosed();
  }
}
Object.setPrototypeOf(LazyWritable.prototype, Writable.prototype);

export interface HashOptions extends TransformOptions {
  readonly outputLength?: number;
  readonly encoding?: string;
}
class DigestStream extends LazyTransform {
  readonly #state: DigestLifetime;
  constructor(
    algorithm: string,
    key: Bytes | undefined,
    options?: HashOptions,
  ) {
    super(options);
    this.#state = createStreamDigest(
      algorithm,
      key,
      options === undefined ? undefined : options.encoding,
      this,
    );
  }
  update(data: Input, encoding?: string): DigestStream {
    writeStreamDigest(this.#state, data, encoding);
    return this;
  }
  digest(encoding?: string): Buffer | string {
    const result = finishStreamDigest(this.#state, encoding);
    if (typeof result === "string" || Buffer.isBuffer(result)) return result;
    throw new Error("Invalid native crypto result");
  }
  override _transform(
    chunk: unknown,
    encoding: string,
    done: TransformCallback,
  ): void {
    try {
      writeStreamDigest(
        this.#state,
        chunk,
        encoding === "buffer" ? undefined : encoding,
      );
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
    super(algorithm, key, options);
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
  const result = oneShotHash(algorithm, data, encoding);
  if (typeof result === "string" || Buffer.isBuffer(result)) return result;
  throw new Error("Invalid native crypto result");
}

export interface CipherOptions extends TransformOptions {
  readonly authTagLength?: number;
  readonly encoding?: string;
}
class CipherStream extends LazyTransform {
  #state: number;
  readonly #aead: boolean;
  readonly #encrypt: boolean;
  readonly #tagSize: number;
  #authTag: Buffer | undefined = undefined;
  #decoder: StringDecoder | undefined = undefined;
  constructor(
    algorithm: string,
    key: Bytes,
    iv: Bytes | null,
    encrypt: boolean,
    options?: CipherOptions,
  ) {
    super(options);
    const name = algorithmName(algorithm);
    const mode = name.toLowerCase();
    const gcm = mode.endsWith("-gcm");
    this.#aead = gcm || mode === "chacha20-poly1305";
    this.#encrypt = encrypt;
    const tagLength = options?.authTagLength;
    this.#tagSize = tagLength ?? 16;
    if (
      tagLength !== undefined &&
      (!Number.isInteger(tagLength) || tagLength < 4 || tagLength > 16)
    )
      throw codedError(
        new TypeError("Invalid authentication tag length"),
        "ERR_CRYPTO_INVALID_AUTH_TAG",
      );
    this.#state = createCipherState(
      name,
      key,
      options?.encoding,
      iv,
      encrypt,
      gcm,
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
  #decoderFor(encoding: string | undefined): StringDecoder | undefined {
    if (encoding === undefined || encoding === "buffer") return undefined;
    const normalized =
      typeof encoding === "string" ? bufferEncoding(encoding) : undefined;
    if (normalized === undefined)
      throw codedError(
        new TypeError("Unknown encoding: " + String(encoding)),
        "ERR_UNKNOWN_ENCODING",
      );
    let decoder = this.#decoder;
    if (decoder === undefined) {
      decoder = new StringDecoder(normalized);
      this.#decoder = decoder;
    } else if (decoder.encoding !== normalized) {
      throw codedError(
        new TypeError(
          "The argument 'outputEncoding' cannot be changed from '" +
            decoder.encoding +
            "'. Received '" +
            encoding +
            "'",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    return decoder;
  }
  update(
    data: Input,
    inputEncoding?: string,
    outputEncoding?: string,
  ): Buffer | string {
    const state = this.#active("update");
    const decoder = this.#decoderFor(outputEncoding);
    const output = asBuffer(
      cipherData(state, data, inputEncoding, false, this.#aead, undefined),
    );
    return decoder === undefined ? output : decoder.write(output);
  }
  final(outputEncoding?: string): Buffer | string {
    const state = this.#active("final");
    try {
      const decoder = this.#decoderFor(outputEncoding);
      const tail = asBuffer(
        cipherData(state, undefined, undefined, true, this.#aead, undefined),
      );
      if (this.#aead && this.#encrypt)
        this.#authTag = asBuffer(cipherGetTag(state, this.#tagSize));
      return decoder === undefined ? tail : decoder.end(tail);
    } finally {
      this.#dispose();
    }
  }
  setAutoPadding(autoPadding: boolean = true): CipherStream {
    cipherPadding(this.#active("setAutoPadding"), autoPadding);
    return this;
  }
  setAAD(data: Input, encoding?: string): CipherStream {
    if (!this.#aead) throw invalidState("setAAD");
    cipherAAD(this.#active("setAAD"), data, encoding);
    return this;
  }
  getAuthTag(): Buffer {
    const tag = this.#authTag;
    if (tag === undefined) throw invalidState("getAuthTag");
    return tag;
  }
  setAuthTag(tag: ArrayBufferView): CipherStream {
    if (!this.#aead || this.#encrypt) throw invalidState("setAuthTag");
    cipherSetTag(this.#active("setAuthTag"), tag);
    return this;
  }
  override _transform(
    chunk: unknown,
    encoding: string,
    done: TransformCallback,
  ): void {
    let output: unknown;
    try {
      output = cipherData(
        this.#active("update"),
        chunk,
        encoding === "buffer" ? undefined : encoding,
        false,
        this.#aead,
        undefined,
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
function unwrapKey(value: Key): Bytes {
  const isSettings =
    typeof value === "object" && value !== null && "key" in value;
  const key: Bytes = isSettings ? value.key : value;
  if (
    isSettings &&
    (value.passphrase !== undefined ||
      value.padding !== undefined ||
      value.saltLength !== undefined ||
      (value.dsaEncoding !== undefined && value.dsaEncoding !== "der"))
  )
    throw codedError(
      new Error("Unsupported PEM key options"),
      "ERR_CRYPTO_UNSUPPORTED_OPERATION",
    );
  const encrypted =
    typeof key === "string"
      ? key.includes("ENCRYPTED")
      : bytes(key).toString().includes("ENCRYPTED");
  if (encrypted)
    throw codedError(
      new Error("Unsupported PEM key options"),
      "ERR_CRYPTO_UNSUPPORTED_OPERATION",
    );
  return key;
}
class SignatureStream extends LazyWritable {
  readonly #state: DigestLifetime;
  constructor(algorithm: string, options?: WritableOptions) {
    super(options, false);
    this.#state = createSignatureState(algorithmName(algorithm), this);
  }
  update(data: Input, encoding?: string): SignatureStream {
    writeSignatureState(this.#state, data, encoding);
    return this;
  }
  _signatureState(): DigestLifetime {
    return this.#state;
  }
  override _write(chunk: unknown, encoding: string, done: Completion): void {
    try {
      writeSignatureState(
        this.#state,
        chunk,
        encoding === "buffer" ? undefined : encoding,
      );
    } catch (error) {
      done(errorValue(error));
      return;
    }
    done();
  }
  override _destroy(error: Error | null, done: Completion): void {
    destroySignatureState(this.#state);
    done(error);
  }
}
export class Sign extends SignatureStream {
  sign(privateKey: Key, encoding?: string): Buffer | string {
    return asBufferOrString(
      finishSignState(this._signatureState(), unwrapKey(privateKey), encoding),
    );
  }
}
export class Verify extends SignatureStream {
  verify(publicKey: Key, signature: Input, encoding?: string): boolean {
    return finishVerifyState(
      this._signatureState(),
      unwrapKey(publicKey),
      signature,
      encoding,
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
