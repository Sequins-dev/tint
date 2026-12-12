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
import { schedulingFunction } from "./scheduling.ts";
import {
  oneShotHash,
  createStreamDigest,
  copyStreamDigest,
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
  finishSignStateEx,
  finishVerifyStateEx,
  destroySignatureState,
  randomBytes as random,
  randomBytesAsync,
  randomFillSyncHost,
  randomFillAsyncHost,
  timingSafeEqualHost,
  validateDigestAlgorithm,
  deriveKey,
  deriveKeyAsync,
  deriveScryptSync,
  deriveScryptAsync,
  deriveHkdfSync,
  deriveHkdfAsync,
  supportedHashes,
  supportedCiphers,
  adoptPKeyHost,
  attachPKeyOwner,
  importPrivateKeyPemHost,
  importPublicKeyPemHost,
  importPrivateKeyDerHost,
  importPublicKeyDerHost,
  derivePublicKeyHost,
  importRsaJwkHost,
  importEcJwkHost,
  importOkpJwkHost,
  pkeyInfoJson,
  pkeyEqualsHost,
  exportPublicKeyHost,
  exportPrivateKeyHost,
  exportJwkJsonHost,
  generateKeyPairSyncHost,
  generateKeyPairAsyncHost,
  oneShotSignHost,
  oneShotVerifyHost,
  publicEncryptHost,
  privateDecryptHost,
  diffieHellmanHost,
  createEcdhHost,
  ecdhGenerateKeysHost,
  ecdhGetPublicKeyHost,
  ecdhGetPrivateKeyHost,
  ecdhSetPrivateKeyHost,
  ecdhComputeSecretHost,
  type CipherLifetime,
  type PKeyLifetime,
  type EcdhLifetime,
} from "./crypto-stream-host.ts";
import type { DigestLifetime } from "./crypto.ts";

type Input = string | ArrayBufferView;
type Bytes = Input | ArrayBuffer;
type EventName = string | symbol;
type Listener = (...args: unknown[]) => unknown;
type WritableTarget = Writable | Duplex;

function describeReceived(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return "type string ('" + value + "')";
  if (typeof value === "number") return "type number (" + String(value) + ")";
  if (typeof value === "boolean")
    return value ? "type boolean (true)" : "type boolean (false)";
  if (typeof value === "bigint") return "type bigint (" + String(value) + "n)";
  if (typeof value === "symbol") return "type symbol (" + String(value) + ")";
  if (typeof value === "function")
    return value.name ? "[function " + value.name + "]" : "type function";
  if (Array.isArray(value)) return "an instance of Array";
  if (value instanceof ArrayBuffer) return "an instance of ArrayBuffer";
  if (
    typeof SharedArrayBuffer === "function" &&
    value instanceof SharedArrayBuffer
  )
    return "an instance of SharedArrayBuffer";
  if (value instanceof DataView) return "an instance of DataView";
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    const ctor = proto !== null ? proto.constructor : undefined;
    if (
      typeof ctor === "function" &&
      typeof ctor.name === "string" &&
      ctor.name.length > 0
    )
      return "an instance of " + ctor.name;
  }
  return "an instance of Object";
}

function cryptoCodedError<E extends Error>(
  error: E,
  code: string,
): E & { code: string } {
  return Object.assign(error, { code });
}

function invalidArg(name: string, expected: string, value: unknown): TypeError {
  return cryptoCodedError(
    new TypeError(
      'The "' +
        name +
        '" argument must be ' +
        expected +
        ". Received " +
        describeReceived(value),
    ),
    "ERR_INVALID_ARG_TYPE",
  );
}

function outOfRangeErr(
  name: string,
  range: string,
  value: unknown,
): RangeError {
  return cryptoCodedError(
    new RangeError(
      'The value of "' +
        name +
        '" is out of range. It must be ' +
        range +
        ". Received " +
        String(value),
    ),
    "ERR_OUT_OF_RANGE",
  );
}

function bytes(value: unknown, encoding?: string): Buffer {
  if (typeof value === "string") {
    const normalized =
      encoding !== undefined && bufferEncoding(encoding) !== undefined
        ? encoding
        : "utf8";
    return Buffer.from(value, normalized);
  }
  if (ArrayBuffer.isView(value))
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  throw invalidArg(
    "data",
    "of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView",
    value,
  );
}

function algorithmName(
  algorithm: unknown,
  argName: string = "algorithm",
): string {
  if (typeof algorithm !== "string")
    throw invalidArg(argName, "of type string", algorithm);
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
  return cryptoCodedError(
    new Error("Invalid state for operation " + operation),
    "ERR_CRYPTO_INVALID_STATE",
  );
}

function turn(callback: () => void): void {
  const immediate = schedulingFunction("setImmediate");
  if (typeof immediate === "function") immediate(callback);
  else void Promise.resolve().then(callback);
}

function validateOutputLength(options?: HashOptions): number | undefined {
  if (options === undefined || options === null) return undefined;
  const raw = options.outputLength;
  if (raw === undefined) return undefined;
  if (typeof raw !== "number")
    throw invalidArg("options.outputLength", "of type number", raw);
  if (!Number.isInteger(raw))
    throw outOfRangeErr("options.outputLength", "an integer", raw);
  if (raw < 0 || raw > 2147483647)
    throw outOfRangeErr("options.outputLength", ">= 0 && <= 2147483647", raw);
  return raw;
}

function requireInt32Range(
  value: unknown,
  name: string,
  min: number,
  max: number,
): number {
  if (typeof value !== "number")
    throw invalidArg(name, "of type number", value);
  if (!Number.isInteger(value)) throw outOfRangeErr(name, "an integer", value);
  if (value < min || value > max)
    throw outOfRangeErr(
      name,
      ">= " + String(min) + " && <= " + String(max),
      value,
    );
  return value;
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
    _encoding: string | undefined,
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
  _write(
    _chunk: unknown,
    _encoding: string | undefined,
    done: Completion,
  ): void {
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

const copySentinel = Symbol("copyHash");

export interface HashOptions extends TransformOptions {
  readonly outputLength?: number;
  readonly encoding?: string;
}

class DigestStream extends LazyTransform {
  readonly #state: DigestLifetime;
  constructor(
    algorithm: string | symbol,
    key: Bytes | undefined,
    options?: HashOptions,
    clonedFrom?: DigestLifetime,
  ) {
    super(options);
    if (algorithm === copySentinel && clonedFrom !== undefined) {
      const outputLength = validateOutputLength(options);
      this.#state = copyStreamDigest(clonedFrom, outputLength, this);
      return;
    }
    const outputLength =
      key === undefined ? validateOutputLength(options) : undefined;
    this.#state = createStreamDigest(
      algorithm,
      key,
      options === undefined ? undefined : options.encoding,
      outputLength,
      this,
    );
  }
  _digestState(): DigestLifetime {
    return this.#state;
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
    encoding: string | undefined,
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
  constructor(
    algorithm: string | symbol,
    options?: HashOptions,
    clonedFrom?: DigestLifetime,
  ) {
    super(algorithm, undefined, options, clonedFrom);
  }
  copy(options?: HashOptions): Hash {
    return new Hash(copySentinel, options, this._digestState());
  }
}

export class Hmac extends DigestStream {
  constructor(
    algorithm: string,
    key: Bytes | KeyObject,
    options?: HashOptions,
  ) {
    super(algorithm, unwrapSecretKey(key, "key"), options);
  }
}

export function createHash(algorithm: string, options?: HashOptions): Hash {
  return new Hash(algorithm, options);
}

export function createHmac(
  algorithm: string,
  key: Bytes | KeyObject,
  options?: HashOptions,
): Hmac {
  return new Hmac(algorithm, key, options);
}

export function hash(
  algorithm: string,
  data: Input,
  output: string | { outputEncoding?: string; outputLength?: number } = "hex",
): Buffer | string {
  const encoding =
    typeof output === "string" ? output : (output.outputEncoding ?? "hex");
  const outputLength =
    typeof output === "object" &&
    output !== null &&
    output.outputLength !== undefined
      ? validateOutputLength({ outputLength: output.outputLength })
      : undefined;
  const result = oneShotHash(algorithm, data, encoding, outputLength);
  if (typeof result === "string" || Buffer.isBuffer(result)) return result;
  throw new Error("Invalid native crypto result");
}

function isValidGcmTagLength(length: number): boolean {
  return length === 4 || length === 8 || (length >= 12 && length <= 16);
}

export interface CipherOptions extends TransformOptions {
  readonly authTagLength?: number;
  readonly encoding?: string;
}

class CipherStream extends LazyTransform {
  #state: CipherLifetime | undefined;
  readonly #aead: boolean;
  readonly #gcm: boolean;
  readonly #encrypt: boolean;
  readonly #tagSize: number;
  readonly #explicitTagSize: number | undefined;
  #authTag: Buffer | undefined = undefined;
  #authTagSet = false;
  #decoder: StringDecoder | undefined = undefined;
  constructor(
    algorithm: string,
    key: Bytes | KeyObject,
    iv: Bytes | null,
    encrypt: boolean,
    options?: CipherOptions,
  ) {
    super(options);
    const resolvedKey = unwrapSecretKey(key, "key");
    const name = algorithmName(algorithm);
    const mode = name.toLowerCase();
    const gcm = mode.endsWith("-gcm");
    const chacha = mode === "chacha20-poly1305";
    this.#gcm = gcm;
    this.#aead = gcm || chacha;
    this.#encrypt = encrypt;
    const tagLength = options?.authTagLength;
    this.#explicitTagSize = tagLength;
    this.#tagSize = tagLength ?? 16;
    if (tagLength !== undefined) {
      if (typeof tagLength !== "number" || !Number.isInteger(tagLength))
        throw cryptoCodedError(
          new TypeError(
            "Invalid authentication tag length: " + String(tagLength),
          ),
          "ERR_CRYPTO_INVALID_AUTH_TAG",
        );
      if (
        (gcm && !isValidGcmTagLength(tagLength)) ||
        (chacha && tagLength !== 16) ||
        (!gcm && !chacha && (tagLength < 4 || tagLength > 16))
      )
        throw cryptoCodedError(
          new TypeError(
            "Invalid authentication tag length: " + String(tagLength),
          ),
          "ERR_CRYPTO_INVALID_AUTH_TAG",
        );
    }
    this.#state = createCipherState(
      name,
      resolvedKey,
      options?.encoding,
      iv,
      encrypt,
      gcm,
      this,
    );
  }
  #active(operation: string): CipherLifetime {
    const state = this.#state;
    if (state === undefined) {
      if (operation === "update")
        throw new Error("Trying to add data in unsupported state");
      if (operation === "final")
        throw cryptoCodedError(
          new Error("Invalid state"),
          "ERR_CRYPTO_INVALID_STATE",
        );
      throw invalidState(operation);
    }
    return state;
  }
  #dispose(): void {
    const state = this.#state;
    if (state !== undefined) {
      this.#state = undefined;
      closeCipherState(state);
    }
  }
  #decoderFor(encoding: string | undefined): StringDecoder | undefined {
    if (encoding === undefined || encoding === "buffer") return undefined;
    const normalized =
      typeof encoding === "string" ? bufferEncoding(encoding) : undefined;
    if (normalized === undefined)
      throw cryptoCodedError(
        new TypeError("Unknown encoding: " + String(encoding)),
        "ERR_UNKNOWN_ENCODING",
      );
    let decoder = this.#decoder;
    if (decoder === undefined) {
      decoder = new StringDecoder(normalized);
      this.#decoder = decoder;
    } else if (decoder.encoding !== normalized) {
      throw cryptoCodedError(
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
    if (!this.#aead || this.#encrypt || this.#authTagSet)
      throw invalidState("setAuthTag");
    cipherSetTag(
      this.#active("setAuthTag"),
      tag,
      this.#gcm,
      this.#explicitTagSize,
    );
    this.#authTagSet = true;
    return this;
  }
  override _transform(
    chunk: unknown,
    encoding: string | undefined,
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
    key: Bytes | KeyObject,
    iv: Bytes | null,
    options?: CipherOptions,
  ) {
    super(algorithm, key, iv, true, options);
  }
}

export class Decipheriv extends CipherStream {
  constructor(
    algorithm: string,
    key: Bytes | KeyObject,
    iv: Bytes | null,
    options?: CipherOptions,
  ) {
    super(algorithm, key, iv, false, options);
  }
}

export function createCipheriv(
  algorithm: string,
  key: Bytes | KeyObject,
  iv: Bytes | null,
  options?: CipherOptions,
): Cipheriv {
  return new Cipheriv(algorithm, key, iv, options);
}

export function createDecipheriv(
  algorithm: string,
  key: Bytes | KeyObject,
  iv: Bytes | null,
  options?: CipherOptions,
): Decipheriv {
  return new Decipheriv(algorithm, key, iv, options);
}

export interface KeyInputObject {
  readonly key: Bytes | KeyObject | Record<string, unknown>;
  readonly format?: "pem" | "der" | "jwk";
  readonly type?: "pkcs1" | "spki" | "pkcs8" | "sec1";
  readonly passphrase?: Bytes;
  readonly encoding?: string;
  readonly padding?: number;
  readonly saltLength?: number;
  readonly dsaEncoding?: "der" | "ieee-p1363";
  readonly oaepHash?: string;
  readonly oaepLabel?: Bytes;
}

type Key = Bytes | KeyObject | KeyInputObject;

interface ResolvedKey {
  readonly pkeyState: PKeyLifetime | undefined;
  readonly keyValue: unknown;
  readonly passphrase: Bytes | undefined;
  readonly padding: number | undefined;
  readonly saltLength: number | undefined;
  readonly dsaEncoding: string | undefined;
  readonly oaepHash: string | undefined;
  readonly oaepLabel: Bytes | undefined;
}

function resolveKeyInput(value: Key, isPrivate: boolean): ResolvedKey {
  if (value instanceof KeyObject) {
    if (isPrivate) {
      if (!(value instanceof PrivateKeyObject))
        throw cryptoCodedError(
          new TypeError(
            "Invalid key object type " + value.type + ", expected private.",
          ),
          "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE",
        );
      return {
        pkeyState: value._pkeyState(),
        keyValue: undefined,
        passphrase: undefined,
        padding: undefined,
        saltLength: undefined,
        dsaEncoding: undefined,
        oaepHash: undefined,
        oaepLabel: undefined,
      };
    }
    if (!(value instanceof AsymmetricKeyObject))
      throw cryptoCodedError(
        new TypeError(
          "Invalid key object type " +
            value.type +
            ", expected public or private.",
        ),
        "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE",
      );
    return {
      pkeyState: value._pkeyState(),
      keyValue: undefined,
      passphrase: undefined,
      padding: undefined,
      saltLength: undefined,
      dsaEncoding: undefined,
      oaepHash: undefined,
      oaepLabel: undefined,
    };
  }
  const isSettings =
    typeof value === "object" &&
    value !== null &&
    !ArrayBuffer.isView(value) &&
    !(value instanceof ArrayBuffer) &&
    "key" in value;
  if (!isSettings) {
    return {
      pkeyState: undefined,
      keyValue: value,
      passphrase: undefined,
      padding: undefined,
      saltLength: undefined,
      dsaEncoding: undefined,
      oaepHash: undefined,
      oaepLabel: undefined,
    };
  }
  const opts = value;
  if (
    opts.dsaEncoding !== undefined &&
    opts.dsaEncoding !== "der" &&
    opts.dsaEncoding !== "ieee-p1363"
  )
    throw cryptoCodedError(
      new TypeError(
        "The value of 'dsaEncoding' is invalid. Received '" +
          String(opts.dsaEncoding) +
          "'",
      ),
      "ERR_INVALID_ARG_VALUE",
    );
  const inner = opts.key;
  if (inner instanceof KeyObject) {
    const base = resolveKeyInput(inner, isPrivate);
    return {
      ...base,
      padding: opts.padding,
      saltLength: opts.saltLength,
      dsaEncoding: opts.dsaEncoding,
      oaepHash: opts.oaepHash,
      oaepLabel: opts.oaepLabel,
    };
  }
  if (opts.format === "der" || opts.format === "jwk") {
    const imported = isPrivate ? createPrivateKey(opts) : createPublicKey(opts);
    if (!(imported instanceof AsymmetricKeyObject))
      throw invalidState("importKey");
    return {
      pkeyState: imported._pkeyState(),
      keyValue: undefined,
      passphrase: undefined,
      padding: opts.padding,
      saltLength: opts.saltLength,
      dsaEncoding: opts.dsaEncoding,
      oaepHash: opts.oaepHash,
      oaepLabel: opts.oaepLabel,
    };
  }
  const rawKey =
    typeof inner === "string" && opts.encoding !== undefined
      ? Buffer.from(inner, opts.encoding)
      : inner;
  return {
    pkeyState: undefined,
    keyValue: rawKey,
    passphrase: opts.passphrase,
    padding: opts.padding,
    saltLength: opts.saltLength,
    dsaEncoding: opts.dsaEncoding,
    oaepHash: opts.oaepHash,
    oaepLabel: opts.oaepLabel,
  };
}

class SignatureStream extends LazyWritable {
  readonly #state: DigestLifetime;
  readonly #algorithm: string;
  constructor(algorithm: string, options?: WritableOptions) {
    super(options, false);
    const name = algorithmName(algorithm);
    this.#algorithm = name;
    this.#state = createSignatureState(name, this);
  }
  update(data: Input, encoding?: string): SignatureStream {
    writeSignatureState(this.#state, data, encoding);
    return this;
  }
  _signatureState(): DigestLifetime {
    return this.#state;
  }
  _signatureAlgorithm(): string {
    return this.#algorithm;
  }
  override _write(
    chunk: unknown,
    encoding: string | undefined,
    done: Completion,
  ): void {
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
    const resolved = resolveKeyInput(privateKey, true);
    return asBufferOrString(
      finishSignStateEx(
        this._signatureState(),
        this._signatureAlgorithm(),
        resolved.pkeyState,
        resolved.keyValue,
        resolved.passphrase,
        resolved.padding,
        resolved.saltLength,
        resolved.dsaEncoding,
        encoding,
      ),
    );
  }
}

export class Verify extends SignatureStream {
  verify(publicKey: Key, signature: Input, encoding?: string): boolean {
    const resolved = resolveKeyInput(publicKey, false);
    return finishVerifyStateEx(
      this._signatureState(),
      this._signatureAlgorithm(),
      resolved.pkeyState,
      resolved.keyValue,
      resolved.passphrase,
      signature,
      encoding,
      resolved.padding,
      resolved.saltLength,
      resolved.dsaEncoding,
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
  if (typeof size !== "number")
    throw invalidArg("size", "of type number", size);
  if (callback !== undefined && typeof callback !== "function")
    throw invalidArg("callback", "of type function", callback);
  if (!(size >= 0 && size <= 2147483647))
    throw outOfRangeErr("size", ">= 0 && <= 2147483647", size);
  if (callback === undefined) return asBuffer(random(size));
  const len = Math.floor(size);
  if (randomBytesAsync(len, callback)) return undefined;
  turn(() => {
    let data: Buffer;
    try {
      data = asBuffer(random(len));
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
    throw invalidArg("options", "of type object", options);
  if (
    options?.disableEntropyCache !== undefined &&
    typeof options.disableEntropyCache !== "boolean"
  )
    throw invalidArg(
      "options.disableEntropyCache",
      "of type boolean",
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

function resolveFillRange(
  buf: unknown,
  offset: unknown,
  size: unknown,
): { readonly byteOffset: number; readonly byteLength: number } {
  let totalBytes = 0;
  let elementBytes = 1;
  if (ArrayBuffer.isView(buf)) {
    totalBytes = buf.byteLength;
    const bpe: unknown = Reflect.get(buf, "BYTES_PER_ELEMENT");
    if (typeof bpe === "number" && bpe > 1) elementBytes = bpe;
  } else if (buf instanceof ArrayBuffer) {
    totalBytes = buf.byteLength;
  } else {
    throw invalidArg(
      "buf",
      "an instance of ArrayBuffer or ArrayBufferView",
      buf,
    );
  }
  const off = offset === undefined ? 0 : offset;
  if (typeof off !== "number")
    throw invalidArg("offset", "of type number", off);
  if (!Number.isInteger(off)) throw outOfRangeErr("offset", "an integer", off);
  const byteOffset = off * elementBytes;
  if (byteOffset < 0 || byteOffset > totalBytes)
    throw outOfRangeErr(
      "offset",
      ">= 0 && <= " + String(totalBytes),
      byteOffset,
    );
  const maxRemaining = totalBytes - byteOffset;
  let byteLength: number;
  if (size === undefined) {
    byteLength = maxRemaining;
  } else {
    if (typeof size !== "number")
      throw invalidArg("size", "of type number", size);
    if (!Number.isInteger(size))
      throw outOfRangeErr("size", "an integer", size);
    byteLength = size * elementBytes;
    if (byteLength < 0 || byteLength > 2147483647)
      throw outOfRangeErr("size", ">= 0 && <= 2147483647", byteLength);
    if (byteLength + byteOffset > totalBytes)
      throw outOfRangeErr(
        "size + offset",
        "<= " + String(totalBytes),
        byteLength + byteOffset,
      );
  }
  return { byteOffset, byteLength };
}

export function randomFillSync<T extends ArrayBufferView | ArrayBuffer>(
  buffer: T,
  offset?: number,
  size?: number,
): T {
  const { byteOffset, byteLength } = resolveFillRange(buffer, offset, size);
  randomFillSyncHost(buffer, byteOffset, byteLength);
  return buffer;
}

export function randomFill<T extends ArrayBufferView | ArrayBuffer>(
  buffer: T,
  offsetOrCallback: number | ((error: Error | null, buf?: T) => void),
  sizeOrCallback?: number | ((error: Error | null, buf?: T) => void),
  callback?: (error: Error | null, buf?: T) => void,
): void {
  let offset: unknown = undefined;
  let size: unknown = undefined;
  let done: ((error: Error | null, buf?: T) => void) | undefined = undefined;
  if (typeof offsetOrCallback === "function") {
    done = offsetOrCallback;
  } else if (typeof sizeOrCallback === "function") {
    offset = offsetOrCallback;
    done = sizeOrCallback;
  } else {
    offset = offsetOrCallback;
    size = sizeOrCallback;
    done = callback;
  }
  if (typeof done !== "function")
    throw invalidArg("callback", "of type function", done);
  const { byteOffset, byteLength } = resolveFillRange(buffer, offset, size);
  if (randomFillAsyncHost(buffer, byteOffset, byteLength, done)) return;
  const finish = done;
  turn(() => {
    try {
      randomFillSyncHost(buffer, byteOffset, byteLength);
    } catch (error) {
      finish(errorValue(error));
      return;
    }
    finish(null, buffer);
  });
}

const RAND_MAX = 0xffff_ffff_ffff; // 2^48 - 1 = 281474976710655

function validateRandomIntBounds(
  minVal: unknown,
  maxVal: unknown,
): { readonly min: number; readonly range: number } {
  if (typeof minVal !== "number" || !Number.isSafeInteger(minVal))
    throw invalidArg("min", "a safe integer", minVal);
  if (typeof maxVal !== "number" || !Number.isSafeInteger(maxVal))
    throw invalidArg("max", "a safe integer", maxVal);
  if (maxVal <= minVal)
    throw outOfRangeErr(
      "max",
      'greater than the value of "min" (' + String(minVal) + ")",
      maxVal,
    );
  const range = maxVal - minVal;
  if (range > RAND_MAX)
    throw outOfRangeErr("max - min", "<= " + String(RAND_MAX), range);
  return { min: minVal, range };
}

function sampleRandomIntSync(min: number, range: number): number {
  const limit = Math.floor(0x1_0000_0000_0000 / range) * range;
  for (;;) {
    const b = asBuffer(random(6));
    const value =
      (b[0] ?? 0) * 0x10000000000 +
      (b[1] ?? 0) * 0x100000000 +
      ((b[2] ?? 0) * 0x1000000 +
        (b[3] ?? 0) * 0x10000 +
        (b[4] ?? 0) * 0x100 +
        (b[5] ?? 0));
    if (value < limit) return min + (value % range);
  }
}

export function randomInt(
  minOrMax: number,
  maxOrCallback?: number | ((error: Error | null, value?: number) => void),
  callback?: (error: Error | null, value?: number) => void,
): number | undefined {
  let minVal: unknown;
  let maxVal: unknown;
  let done: ((error: Error | null, value?: number) => void) | undefined =
    undefined;
  if (typeof maxOrCallback === "function") {
    minVal = 0;
    maxVal = minOrMax;
    done = maxOrCallback;
  } else if (maxOrCallback === undefined) {
    minVal = 0;
    maxVal = minOrMax;
  } else {
    minVal = minOrMax;
    maxVal = maxOrCallback;
    done = callback;
  }
  if (done !== undefined && typeof done !== "function")
    throw invalidArg("callback", "of type function", done);
  const { min, range } = validateRandomIntBounds(minVal, maxVal);
  if (done === undefined) return sampleRandomIntSync(min, range);
  const finish = done;
  turn(() => {
    let value: number;
    try {
      value = sampleRandomIntSync(min, range);
    } catch (error) {
      finish(errorValue(error));
      return;
    }
    finish(null, value);
  });
  return undefined;
}

function isIntegerTypedArray(value: unknown): value is ArrayBufferView {
  return (
    value instanceof Int8Array ||
    value instanceof Uint8Array ||
    value instanceof Uint8ClampedArray ||
    value instanceof Int16Array ||
    value instanceof Uint16Array ||
    value instanceof Int32Array ||
    value instanceof Uint32Array ||
    (typeof BigInt64Array === "function" && value instanceof BigInt64Array) ||
    (typeof BigUint64Array === "function" && value instanceof BigUint64Array)
  );
}

function makeDomException(message: string, name: string, code: number): Error {
  const DomCtor: unknown = Reflect.get(globalThis, "DOMException");
  if (typeof DomCtor === "function") {
    const created: unknown = Reflect.construct(DomCtor, [message, name]);
    if (created instanceof Error) return created;
  }
  const err = new Error(message);
  err.name = name;
  return Object.assign(err, { code });
}

export function getRandomValues<T extends ArrayBufferView>(typedArray: T): T {
  if (!isIntegerTypedArray(typedArray))
    throw makeDomException(
      "The data argument must be an integer-type TypedArray",
      "TypeMismatchError",
      17,
    );
  if (typedArray.byteLength > 65536)
    throw makeDomException(
      "The requested length exceeds 65,536 bytes",
      "QuotaExceededError",
      22,
    );
  randomFillSyncHost(typedArray, 0, typedArray.byteLength);
  return typedArray;
}

export function timingSafeEqual(a: Bytes, b: Bytes): boolean {
  return timingSafeEqualHost(a, b);
}

export function pbkdf2Sync(
  password: Bytes,
  salt: Bytes,
  iterations: number,
  keylen: number,
  digest: string,
): Buffer {
  const name = algorithmName(digest, "digest");
  requireInt32Range(iterations, "iterations", 1, 2147483647);
  requireInt32Range(keylen, "keylen", 0, 2147483647);
  validateDigestAlgorithm(name);
  return asBuffer(deriveKey(password, salt, iterations, keylen, name));
}

export function pbkdf2(
  password: Bytes,
  salt: Bytes,
  iterations: number,
  keylen: number,
  digest: string,
  callback: (error: Error | null, data?: Buffer) => void,
): void {
  const name = algorithmName(digest, "digest");
  requireInt32Range(iterations, "iterations", 1, 2147483647);
  requireInt32Range(keylen, "keylen", 0, 2147483647);
  if (typeof callback !== "function")
    throw invalidArg("callback", "of type function", callback);
  validateDigestAlgorithm(name);
  if (deriveKeyAsync(password, salt, iterations, keylen, name, callback))
    return;
  const input = bytes(password);
  const seasoning = bytes(salt);
  turn(() => {
    let data: Buffer;
    try {
      data = asBuffer(deriveKey(input, seasoning, iterations, keylen, name));
    } catch (error) {
      callback(errorValue(error));
      return;
    }
    callback(null, data);
  });
}

export interface ScryptOptions {
  readonly cost?: number;
  readonly blockSize?: number;
  readonly parallelization?: number;
  readonly N?: number;
  readonly r?: number;
  readonly p?: number;
  readonly maxmem?: number;
}

function incompatibleOptionPair(a: string, b: string): TypeError {
  return cryptoCodedError(
    new TypeError(
      'Option "' +
        a +
        '" cannot be used in combination with option "' +
        b +
        '"',
    ),
    "ERR_INCOMPATIBLE_OPTION_PAIR",
  );
}

function parseScryptOptions(options?: ScryptOptions): {
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly maxmem: number;
} {
  let N = 16384;
  let r = 8;
  let p = 1;
  let maxmem = 32 * 1024 * 1024;
  if (options !== undefined && options !== null) {
    if (typeof options !== "object" || Array.isArray(options))
      throw invalidArg("options", "of type object", options);
    if (options.N !== undefined && options.cost !== undefined)
      throw incompatibleOptionPair("N", "cost");
    if (options.r !== undefined && options.blockSize !== undefined)
      throw incompatibleOptionPair("r", "blockSize");
    if (options.p !== undefined && options.parallelization !== undefined)
      throw incompatibleOptionPair("p", "parallelization");
    const rawN = options.N ?? options.cost;
    const rawR = options.r ?? options.blockSize;
    const rawP = options.p ?? options.parallelization;
    if (rawN !== undefined) {
      if (typeof rawN !== "number")
        throw invalidArg("N", "of type number", rawN);
      N = rawN;
    }
    if (rawR !== undefined) {
      if (typeof rawR !== "number")
        throw invalidArg("r", "of type number", rawR);
      r = rawR;
    }
    if (rawP !== undefined) {
      if (typeof rawP !== "number")
        throw invalidArg("p", "of type number", rawP);
      p = rawP;
    }
    if (options.maxmem !== undefined) {
      if (typeof options.maxmem !== "number")
        throw invalidArg("maxmem", "of type number", options.maxmem);
      maxmem = options.maxmem;
    }
  }
  const isPow2 = N > 1 && Number.isInteger(N) && (N & (N - 1)) === 0;
  if (
    !isPow2 ||
    !Number.isInteger(r) ||
    r <= 0 ||
    !Number.isInteger(p) ||
    p <= 0 ||
    !Number.isInteger(maxmem) ||
    maxmem < 0
  )
    throw cryptoCodedError(
      new RangeError("Invalid scrypt params"),
      "ERR_CRYPTO_INVALID_SCRYPT_PARAMS",
    );
  return { N, r, p, maxmem };
}

export function scryptSync(
  password: Bytes,
  salt: Bytes,
  keylen: number,
  options?: ScryptOptions,
): Buffer {
  requireInt32Range(keylen, "keylen", 0, 2147483647);
  const { N, r, p, maxmem } = parseScryptOptions(options);
  return asBuffer(deriveScryptSync(password, salt, keylen, N, r, p, maxmem));
}

export function scrypt(
  password: Bytes,
  salt: Bytes,
  keylen: number,
  optionsOrCallback:
    ScryptOptions | ((error: Error | null, derivedKey?: Buffer) => void),
  callback?: (error: Error | null, derivedKey?: Buffer) => void,
): void {
  const options =
    typeof optionsOrCallback === "function" ? undefined : optionsOrCallback;
  const cb =
    typeof optionsOrCallback === "function" ? optionsOrCallback : callback;
  if (typeof cb !== "function")
    throw invalidArg("callback", "of type function", cb);
  requireInt32Range(keylen, "keylen", 0, 2147483647);
  const { N, r, p, maxmem } = parseScryptOptions(options);
  if (deriveScryptAsync(password, salt, keylen, N, r, p, maxmem, cb)) return;
  turn(() => {
    let data: Buffer;
    try {
      data = asBuffer(
        deriveScryptSync(password, salt, keylen, N, r, p, maxmem),
      );
    } catch (error) {
      cb(errorValue(error));
      return;
    }
    cb(null, data);
  });
}

export function hkdfSync(
  digest: string,
  ikm: Bytes,
  salt: Bytes,
  info: Bytes,
  keylen: number,
): ArrayBuffer {
  const name = algorithmName(digest, "digest");
  requireInt32Range(keylen, "keylen", 0, 2147483647);
  const result = deriveHkdfSync(name, ikm, salt, info, keylen);
  if (!(result instanceof ArrayBuffer))
    throw new Error("Invalid native crypto result");
  return result;
}

export function hkdf(
  digest: string,
  ikm: Bytes,
  salt: Bytes,
  info: Bytes,
  keylen: number,
  callback: (error: Error | null, derivedKey?: ArrayBuffer) => void,
): void {
  const name = algorithmName(digest, "digest");
  requireInt32Range(keylen, "keylen", 0, 2147483647);
  if (typeof callback !== "function")
    throw invalidArg("callback", "of type function", callback);
  if (deriveHkdfAsync(name, ikm, salt, info, keylen, callback)) return;
  turn(() => {
    let result: unknown;
    try {
      result = deriveHkdfSync(name, ikm, salt, info, keylen);
    } catch (error) {
      callback(errorValue(error));
      return;
    }
    if (!(result instanceof ArrayBuffer)) {
      callback(new Error("Invalid native crypto result"));
      return;
    }
    callback(null, result);
  });
}

function toStringArray(raw: unknown): string[] {
  const out: string[] = [];
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i++) {
      const item: unknown = raw[i];
      if (typeof item === "string") out.push(item);
    }
  }
  return out;
}

export function getHashes(): string[] {
  return toStringArray(supportedHashes());
}

export function getCiphers(): string[] {
  return toStringArray(supportedCiphers());
}

const defaultCipherListValue =
  "TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-SHA256:DHE-RSA-AES128-SHA256:ECDHE-RSA-AES256-SHA384:DHE-RSA-AES256-SHA384:ECDHE-RSA-AES256-SHA256:DHE-RSA-AES256-SHA256:HIGH:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA";

export const constants: Readonly<Record<string, number | string>> =
  Object.freeze({
    OPENSSL_VERSION_NUMBER: 1074790400,
    SSL_OP_ALL: 2147485760,
    SSL_OP_ALLOW_NO_DHE_KEX: 1024,
    SSL_OP_ALLOW_UNSAFE_LEGACY_RENEGOTIATION: 262144,
    SSL_OP_CIPHER_SERVER_PREFERENCE: 4194304,
    SSL_OP_CISCO_ANYCONNECT: 32768,
    SSL_OP_COOKIE_EXCHANGE: 8192,
    SSL_OP_CRYPTOPRO_TLSEXT_BUG: 2147483648,
    SSL_OP_DONT_INSERT_EMPTY_FRAGMENTS: 2048,
    SSL_OP_LEGACY_SERVER_CONNECT: 4,
    SSL_OP_NO_COMPRESSION: 131072,
    SSL_OP_NO_ENCRYPT_THEN_MAC: 524288,
    SSL_OP_NO_QUERY_MTU: 4096,
    SSL_OP_NO_RENEGOTIATION: 1073741824,
    SSL_OP_NO_SESSION_RESUMPTION_ON_RENEGOTIATION: 65536,
    SSL_OP_NO_SSLv2: 0,
    SSL_OP_NO_SSLv3: 33554432,
    SSL_OP_NO_TICKET: 16384,
    SSL_OP_NO_TLSv1: 67108864,
    SSL_OP_NO_TLSv1_1: 268435456,
    SSL_OP_NO_TLSv1_2: 134217728,
    SSL_OP_NO_TLSv1_3: 536870912,
    SSL_OP_PRIORITIZE_CHACHA: 2097152,
    SSL_OP_TLS_ROLLBACK_BUG: 8388608,
    DH_CHECK_P_NOT_SAFE_PRIME: 2,
    DH_CHECK_P_NOT_PRIME: 1,
    DH_UNABLE_TO_CHECK_GENERATOR: 4,
    DH_NOT_SUITABLE_GENERATOR: 8,
    RSA_PKCS1_PADDING: 1,
    RSA_SSLV23_PADDING: 2,
    RSA_NO_PADDING: 3,
    RSA_PKCS1_OAEP_PADDING: 4,
    RSA_X931_PADDING: 5,
    RSA_PKCS1_PSS_PADDING: 6,
    RSA_PSS_SALTLEN_DIGEST: -1,
    RSA_PSS_SALTLEN_MAX_SIGN: -2,
    RSA_PSS_SALTLEN_AUTO: -2,
    defaultCoreCipherList: defaultCipherListValue,
    TLS1_VERSION: 769,
    TLS1_1_VERSION: 770,
    TLS1_2_VERSION: 771,
    TLS1_3_VERSION: 772,
    POINT_CONVERSION_COMPRESSED: 2,
    POINT_CONVERSION_UNCOMPRESSED: 4,
    POINT_CONVERSION_HYBRID: 6,
    defaultCipherList: defaultCipherListValue,
  });

// ---------------------------------------------------------------------------
// P1: KeyObject, SecretKeyObject, PublicKeyObject, PrivateKeyObject
// ---------------------------------------------------------------------------

const keyObjectSentinel = Symbol("KeyObject");

export interface KeyExportOptions {
  readonly format?: "pem" | "der" | "jwk" | "buffer";
  readonly type?: "pkcs1" | "spki" | "pkcs8" | "sec1";
  readonly cipher?: string;
  readonly passphrase?: Bytes;
}

export interface AsymmetricKeyDetails {
  readonly modulusLength?: number;
  readonly publicExponent?: bigint;
  readonly hashAlgorithm?: string;
  readonly mgf1HashAlgorithm?: string;
  readonly saltLength?: number;
  readonly namedCurve?: string;
}

export interface JsonWebKey {
  readonly kty?: string;
  readonly crv?: string;
  readonly x?: string;
  readonly y?: string;
  readonly d?: string;
  readonly n?: string;
  readonly e?: string;
  readonly p?: string;
  readonly q?: string;
  readonly dp?: string;
  readonly dq?: string;
  readonly qi?: string;
  readonly k?: string;
  readonly [key: string]: unknown;
}

function jwkStringProp(obj: object, key: string): string | undefined {
  const val: unknown = Reflect.get(obj, key);
  return typeof val === "string" ? val : undefined;
}

interface MutableAsymmetricKeyDetails {
  modulusLength?: number;
  publicExponent?: bigint;
  hashAlgorithm?: string;
  mgf1HashAlgorithm?: string;
  saltLength?: number;
  namedCurve?: string;
}

function parsePKeyDetails(json: string): {
  readonly type: string | undefined;
  readonly details: AsymmetricKeyDetails;
} {
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== "object" || parsed === null)
    return { type: undefined, details: {} };
  const keyType = jwkStringProp(parsed, "type");
  const details: MutableAsymmetricKeyDetails = {};
  const modLen: unknown = Reflect.get(parsed, "modulusLength");
  if (typeof modLen === "number") details.modulusLength = modLen;
  const expHex = jwkStringProp(parsed, "publicExponentHex");
  if (expHex !== undefined && expHex.length > 0)
    details.publicExponent = BigInt("0x" + expHex);
  const hashAlg = jwkStringProp(parsed, "hashAlgorithm");
  if (hashAlg !== undefined) details.hashAlgorithm = hashAlg;
  const mgf1Alg = jwkStringProp(parsed, "mgf1HashAlgorithm");
  if (mgf1Alg !== undefined) details.mgf1HashAlgorithm = mgf1Alg;
  const saltLen: unknown = Reflect.get(parsed, "saltLength");
  if (typeof saltLen === "number") details.saltLength = saltLen;
  const namedCurve = jwkStringProp(parsed, "namedCurve");
  if (namedCurve !== undefined) details.namedCurve = namedCurve;
  return { type: keyType, details };
}

function parseExportedJwk(json: string): JsonWebKey {
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== "object" || parsed === null)
    throw new Error("Invalid native JWK result");
  const out: {
    kty?: string;
    crv?: string;
    x?: string;
    y?: string;
    d?: string;
    n?: string;
    e?: string;
    p?: string;
    q?: string;
    dp?: string;
    dq?: string;
    qi?: string;
    k?: string;
  } = {};
  const kty = jwkStringProp(parsed, "kty");
  if (kty !== undefined) out.kty = kty;
  const crv = jwkStringProp(parsed, "crv");
  if (crv !== undefined) out.crv = crv;
  const x = jwkStringProp(parsed, "x");
  if (x !== undefined) out.x = x;
  const y = jwkStringProp(parsed, "y");
  if (y !== undefined) out.y = y;
  const d = jwkStringProp(parsed, "d");
  if (d !== undefined) out.d = d;
  const n = jwkStringProp(parsed, "n");
  if (n !== undefined) out.n = n;
  const e = jwkStringProp(parsed, "e");
  if (e !== undefined) out.e = e;
  const p = jwkStringProp(parsed, "p");
  if (p !== undefined) out.p = p;
  const q = jwkStringProp(parsed, "q");
  if (q !== undefined) out.q = q;
  const dp = jwkStringProp(parsed, "dp");
  if (dp !== undefined) out.dp = dp;
  const dq = jwkStringProp(parsed, "dq");
  if (dq !== undefined) out.dq = dq;
  const qi = jwkStringProp(parsed, "qi");
  if (qi !== undefined) out.qi = qi;
  const k = jwkStringProp(parsed, "k");
  if (k !== undefined) out.k = k;
  return out;
}

export class KeyObject {
  readonly #kind: "secret" | "public" | "private";
  constructor(sentinel: unknown, kind?: "secret" | "public" | "private") {
    if (sentinel !== keyObjectSentinel || kind === undefined)
      throw cryptoCodedError(
        new TypeError(
          "The argument 'type' is invalid. Received " +
            describeReceived(sentinel),
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    this.#kind = kind;
  }
  get type(): "secret" | "public" | "private" {
    return this.#kind;
  }
  get symmetricKeySize(): number | undefined {
    return undefined;
  }
  get asymmetricKeyType(): string | undefined {
    return undefined;
  }
  get asymmetricKeyDetails(): AsymmetricKeyDetails | undefined {
    return undefined;
  }
  export(_options?: KeyExportOptions): Buffer | string | JsonWebKey {
    throw invalidState("export");
  }
  equals(_otherKeyObject: KeyObject): boolean {
    throw invalidState("equals");
  }
}

class SecretKeyObject extends KeyObject {
  readonly #key: Buffer;
  constructor(sentinel: unknown, keyBytes: Buffer) {
    super(sentinel, "secret");
    this.#key = keyBytes;
  }
  _secretBytes(): Buffer {
    return this.#key;
  }
  override get symmetricKeySize(): number {
    return this.#key.byteLength;
  }
  override export(options?: KeyExportOptions): Buffer | JsonWebKey {
    if (options !== undefined && options !== null) {
      if (typeof options !== "object" || Array.isArray(options))
        throw invalidArg("options", "of type object", options);
      if (options.format === "jwk") {
        return {
          kty: "oct",
          k: this.#key.toString("base64url"),
        };
      }
      if (options.format !== undefined && options.format !== "buffer")
        throw cryptoCodedError(
          new TypeError(
            "The argument 'options.format' is invalid. Received '" +
              String(options.format) +
              "'",
          ),
          "ERR_INVALID_ARG_VALUE",
        );
    }
    return Buffer.from(this.#key);
  }
  override equals(otherKeyObject: KeyObject): boolean {
    if (!(otherKeyObject instanceof KeyObject))
      throw invalidArg(
        "otherKeyObject",
        "an instance of KeyObject",
        otherKeyObject,
      );
    if (!(otherKeyObject instanceof SecretKeyObject)) return false;
    const otherBytes = otherKeyObject._secretBytes();
    if (this.#key.byteLength !== otherBytes.byteLength) return false;
    if (this.#key.byteLength === 0) return true;
    return timingSafeEqualHost(this.#key, otherBytes);
  }
}

class AsymmetricKeyObject extends KeyObject {
  readonly #state: PKeyLifetime;
  #cachedInfo:
    | {
        readonly type: string | undefined;
        readonly details: AsymmetricKeyDetails;
      }
    | undefined = undefined;
  constructor(
    sentinel: unknown,
    kind: "public" | "private",
    state: PKeyLifetime,
  ) {
    super(sentinel, kind);
    this.#state = state;
    attachPKeyOwner(state, this);
  }
  _pkeyState(): PKeyLifetime {
    return this.#state;
  }
  #info(): {
    readonly type: string | undefined;
    readonly details: AsymmetricKeyDetails;
  } {
    let info = this.#cachedInfo;
    if (info === undefined) {
      info = parsePKeyDetails(pkeyInfoJson(this.#state));
      this.#cachedInfo = info;
    }
    return info;
  }
  override get asymmetricKeyType(): string | undefined {
    return this.#info().type;
  }
  override get asymmetricKeyDetails(): AsymmetricKeyDetails {
    return { ...this.#info().details };
  }
  override equals(otherKeyObject: KeyObject): boolean {
    if (!(otherKeyObject instanceof KeyObject))
      throw invalidArg(
        "otherKeyObject",
        "an instance of KeyObject",
        otherKeyObject,
      );
    if (otherKeyObject.type !== this.type) return false;
    if (!(otherKeyObject instanceof AsymmetricKeyObject)) return false;
    return pkeyEqualsHost(this.#state, otherKeyObject._pkeyState());
  }
}

class PublicKeyObject extends AsymmetricKeyObject {
  constructor(sentinel: unknown, state: PKeyLifetime) {
    super(sentinel, "public", state);
  }
  override export(options?: KeyExportOptions): Buffer | string | JsonWebKey {
    if (
      options === undefined ||
      options === null ||
      typeof options !== "object" ||
      Array.isArray(options)
    )
      throw invalidArg("options", "of type object", options);
    const format = options.format ?? "pem";
    if (format === "jwk") {
      return parseExportedJwk(exportJwkJsonHost(this._pkeyState(), false));
    }
    if (format !== "pem" && format !== "der")
      throw cryptoCodedError(
        new TypeError(
          "The argument 'options.format' is invalid. Received '" +
            String(format) +
            "'",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    const keyType = options.type;
    if (keyType !== "spki" && keyType !== "pkcs1")
      throw cryptoCodedError(
        new TypeError(
          "The argument 'options.type' is invalid. Received " +
            describeReceived(keyType),
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    return asBufferOrString(
      exportPublicKeyHost(this._pkeyState(), format, keyType),
    );
  }
}

class PrivateKeyObject extends AsymmetricKeyObject {
  constructor(sentinel: unknown, state: PKeyLifetime) {
    super(sentinel, "private", state);
  }
  override export(options?: KeyExportOptions): Buffer | string | JsonWebKey {
    if (
      options === undefined ||
      options === null ||
      typeof options !== "object" ||
      Array.isArray(options)
    )
      throw invalidArg("options", "of type object", options);
    const format = options.format ?? "pem";
    if (format === "jwk") {
      return parseExportedJwk(exportJwkJsonHost(this._pkeyState(), true));
    }
    if (format !== "pem" && format !== "der")
      throw cryptoCodedError(
        new TypeError(
          "The argument 'options.format' is invalid. Received '" +
            String(format) +
            "'",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    const keyType = options.type;
    if (keyType !== "pkcs8" && keyType !== "pkcs1" && keyType !== "sec1")
      throw cryptoCodedError(
        new TypeError(
          "The argument 'options.type' is invalid. Received " +
            describeReceived(keyType),
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    const cipher = options.cipher;
    const passphrase = options.passphrase;
    if (cipher !== undefined && passphrase === undefined)
      throw cryptoCodedError(
        new TypeError("The argument 'options.passphrase' must be specified"),
        "ERR_MISSING_OPTION",
      );
    if (passphrase !== undefined && cipher === undefined)
      throw cryptoCodedError(
        new TypeError("The argument 'options.cipher' must be specified"),
        "ERR_MISSING_OPTION",
      );
    return asBufferOrString(
      exportPrivateKeyHost(
        this._pkeyState(),
        format,
        keyType,
        cipher,
        passphrase,
      ),
    );
  }
}

function unwrapSecretKey(key: Bytes | KeyObject, _argName: string): Bytes {
  if (key instanceof KeyObject) {
    if (key instanceof SecretKeyObject) return key._secretBytes();
    throw cryptoCodedError(
      new TypeError(
        "Invalid key object type " + key.type + ", expected secret.",
      ),
      "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE",
    );
  }
  return key;
}

export function createSecretKey(key: Bytes, encoding?: string): KeyObject {
  let raw: Buffer;
  if (typeof key === "string") {
    const enc = encoding ?? "utf8";
    if (bufferEncoding(enc) === undefined)
      throw cryptoCodedError(
        new TypeError("Unknown encoding: " + enc),
        "ERR_UNKNOWN_ENCODING",
      );
    raw = Buffer.from(key, enc);
  } else if (ArrayBuffer.isView(key)) {
    raw = Buffer.from(
      new Uint8Array(key.buffer, key.byteOffset, key.byteLength),
    );
  } else if (key instanceof ArrayBuffer) {
    raw = Buffer.from(new Uint8Array(key));
  } else {
    throw invalidArg(
      "key",
      "of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView",
      key,
    );
  }
  return new SecretKeyObject(keyObjectSentinel, raw);
}

// ---------------------------------------------------------------------------
// P2: createPublicKey, createPrivateKey, generateKeyPair(Sync),
// one-shot sign/verify, publicEncrypt/privateDecrypt, ECDH, diffieHellman
// ---------------------------------------------------------------------------

function importJwkToPKey(jwk: object, isPrivate: boolean): PKeyLifetime {
  const kty = jwkStringProp(jwk, "kty");
  if (kty === "RSA") {
    const n = jwkStringProp(jwk, "n");
    const e = jwkStringProp(jwk, "e");
    if (n === undefined || e === undefined)
      throw cryptoCodedError(
        new TypeError("Invalid RSA JWK: missing n or e"),
        "ERR_CRYPTO_INVALID_JWK",
      );
    const d = jwkStringProp(jwk, "d");
    if (isPrivate && d === undefined)
      throw cryptoCodedError(
        new TypeError("Invalid RSA private JWK: missing d"),
        "ERR_CRYPTO_INVALID_JWK",
      );
    return importRsaJwkHost(
      isPrivate,
      n,
      e,
      isPrivate ? d : undefined,
      isPrivate ? jwkStringProp(jwk, "p") : undefined,
      isPrivate ? jwkStringProp(jwk, "q") : undefined,
      isPrivate ? jwkStringProp(jwk, "dp") : undefined,
      isPrivate ? jwkStringProp(jwk, "dq") : undefined,
      isPrivate ? jwkStringProp(jwk, "qi") : undefined,
      undefined,
    );
  }
  if (kty === "EC") {
    const crv = jwkStringProp(jwk, "crv");
    const x = jwkStringProp(jwk, "x");
    const y = jwkStringProp(jwk, "y");
    if (crv === undefined || x === undefined || y === undefined)
      throw cryptoCodedError(
        new TypeError("Invalid EC JWK: missing crv, x, or y"),
        "ERR_CRYPTO_INVALID_JWK",
      );
    const d = jwkStringProp(jwk, "d");
    if (isPrivate && d === undefined)
      throw cryptoCodedError(
        new TypeError("Invalid EC private JWK: missing d"),
        "ERR_CRYPTO_INVALID_JWK",
      );
    return importEcJwkHost(crv, x, y, isPrivate ? d : undefined, undefined);
  }
  if (kty === "OKP") {
    const crv = jwkStringProp(jwk, "crv");
    if (crv === undefined)
      throw cryptoCodedError(
        new TypeError("Invalid OKP JWK: missing crv"),
        "ERR_CRYPTO_INVALID_JWK",
      );
    const raw = isPrivate ? jwkStringProp(jwk, "d") : jwkStringProp(jwk, "x");
    if (raw === undefined)
      throw cryptoCodedError(
        new TypeError(
          isPrivate
            ? "Invalid OKP private JWK: missing d"
            : "Invalid OKP public JWK: missing x",
        ),
        "ERR_CRYPTO_INVALID_JWK",
      );
    return importOkpJwkHost(crv, isPrivate, raw, undefined);
  }
  throw cryptoCodedError(
    new TypeError("Unsupported JWK kty: " + String(kty)),
    "ERR_CRYPTO_INVALID_JWK",
  );
}

export function createPublicKey(key: Key): KeyObject {
  if (key instanceof KeyObject) {
    if (key instanceof PrivateKeyObject) {
      const derived = derivePublicKeyHost(key._pkeyState(), undefined);
      return new PublicKeyObject(keyObjectSentinel, derived);
    }
    throw cryptoCodedError(
      new TypeError(
        "Invalid key object type " + key.type + ", expected private.",
      ),
      "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE",
    );
  }
  if (
    typeof key === "object" &&
    key !== null &&
    !ArrayBuffer.isView(key) &&
    !(key instanceof ArrayBuffer)
  ) {
    const format = key.format ?? "pem";
    if (format === "jwk") {
      const jwk = key.key;
      if (typeof jwk !== "object" || jwk === null)
        throw invalidArg("key.key", "of type object", jwk);
      const state = importJwkToPKey(jwk, false);
      return new PublicKeyObject(keyObjectSentinel, state);
    }
    if (format === "der") {
      const keyType = key.type;
      if (keyType !== "spki" && keyType !== "pkcs1")
        throw cryptoCodedError(
          new TypeError(
            "The argument 'key.type' is invalid. Received " +
              describeReceived(keyType),
          ),
          "ERR_INVALID_ARG_VALUE",
        );
      const state = importPublicKeyDerHost(key.key, keyType, undefined);
      return new PublicKeyObject(keyObjectSentinel, state);
    }
    if (format !== "pem")
      throw cryptoCodedError(
        new TypeError(
          "The argument 'key.format' is invalid. Received '" +
            String(format) +
            "'",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    const rawKey =
      typeof key.key === "string" && key.encoding !== undefined
        ? Buffer.from(key.key, key.encoding)
        : key.key;
    const state = importPublicKeyPemHost(rawKey, key.passphrase, undefined);
    return new PublicKeyObject(keyObjectSentinel, state);
  }
  const state = importPublicKeyPemHost(key, undefined, undefined);
  return new PublicKeyObject(keyObjectSentinel, state);
}

export function createPrivateKey(key: Key): KeyObject {
  if (key instanceof KeyObject) {
    throw invalidArg(
      "key",
      "of type string or an instance of Buffer, TypedArray, DataView, or Object",
      key,
    );
  }
  if (
    typeof key === "object" &&
    key !== null &&
    !ArrayBuffer.isView(key) &&
    !(key instanceof ArrayBuffer)
  ) {
    const format = key.format ?? "pem";
    if (format === "jwk") {
      const jwk = key.key;
      if (typeof jwk !== "object" || jwk === null)
        throw invalidArg("key.key", "of type object", jwk);
      const state = importJwkToPKey(jwk, true);
      return new PrivateKeyObject(keyObjectSentinel, state);
    }
    if (format === "der") {
      const keyType = key.type;
      if (keyType !== "pkcs8" && keyType !== "pkcs1" && keyType !== "sec1")
        throw cryptoCodedError(
          new TypeError(
            "The argument 'key.type' is invalid. Received " +
              describeReceived(keyType),
          ),
          "ERR_INVALID_ARG_VALUE",
        );
      const state = importPrivateKeyDerHost(
        key.key,
        keyType,
        key.passphrase,
        undefined,
      );
      return new PrivateKeyObject(keyObjectSentinel, state);
    }
    if (format !== "pem")
      throw cryptoCodedError(
        new TypeError(
          "The argument 'key.format' is invalid. Received '" +
            String(format) +
            "'",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    const rawKey =
      typeof key.key === "string" && key.encoding !== undefined
        ? Buffer.from(key.key, key.encoding)
        : key.key;
    const state = importPrivateKeyPemHost(rawKey, key.passphrase, undefined);
    return new PrivateKeyObject(keyObjectSentinel, state);
  }
  const state = importPrivateKeyPemHost(key, undefined, undefined);
  return new PrivateKeyObject(keyObjectSentinel, state);
}

export interface KeyPairOptions {
  readonly modulusLength?: number;
  readonly publicExponent?: number;
  readonly hashAlgorithm?: string;
  readonly mgf1HashAlgorithm?: string;
  readonly saltLength?: number;
  readonly namedCurve?: string;
  readonly paramEncoding?: "named" | "explicit";
  readonly publicKeyEncoding?: KeyExportOptions;
  readonly privateKeyEncoding?: KeyExportOptions;
}

interface ParsedKeyPairParams {
  readonly type: string;
  readonly modulusLength: number;
  readonly publicExponent: number;
  readonly namedCurve: string;
  readonly paramEncoding: string;
  readonly hashAlgorithm: string;
  readonly mgf1HashAlgorithm: string;
  readonly saltLength: number;
  readonly publicKeyEncoding: KeyExportOptions | undefined;
  readonly privateKeyEncoding: KeyExportOptions | undefined;
}

function parseKeyPairParams(
  type: string,
  options?: KeyPairOptions,
): ParsedKeyPairParams {
  if (typeof type !== "string")
    throw invalidArg("type", "of type string", type);
  if (
    type !== "rsa" &&
    type !== "rsa-pss" &&
    type !== "ec" &&
    type !== "ed25519" &&
    type !== "x25519" &&
    type !== "ed448" &&
    type !== "x448"
  )
    throw cryptoCodedError(
      new TypeError("The argument 'type' is invalid. Received '" + type + "'"),
      "ERR_INVALID_ARG_VALUE",
    );
  const opts = options ?? {};
  let modulusLength = 0;
  let publicExponent = 0x10001;
  let namedCurve = "";
  let paramEncoding = "named";
  let hashAlgorithm = "";
  let mgf1HashAlgorithm = "";
  let saltLength = -1;
  if (type === "rsa" || type === "rsa-pss") {
    const ml = opts.modulusLength;
    if (typeof ml !== "number" || !Number.isInteger(ml) || ml < 256)
      throw invalidArg("options.modulusLength", "of type number", ml);
    modulusLength = ml;
    if (opts.publicExponent !== undefined) {
      if (
        typeof opts.publicExponent !== "number" ||
        !Number.isInteger(opts.publicExponent) ||
        opts.publicExponent < 3
      )
        throw invalidArg(
          "options.publicExponent",
          "of type number",
          opts.publicExponent,
        );
      publicExponent = opts.publicExponent;
    }
    if (type === "rsa-pss") {
      if (opts.hashAlgorithm !== undefined) hashAlgorithm = opts.hashAlgorithm;
      if (opts.mgf1HashAlgorithm !== undefined)
        mgf1HashAlgorithm = opts.mgf1HashAlgorithm;
      if (opts.saltLength !== undefined) saltLength = opts.saltLength;
    }
  } else if (type === "ec") {
    const curve = opts.namedCurve;
    if (typeof curve !== "string" || curve.length === 0)
      throw invalidArg("options.namedCurve", "of type string", curve);
    namedCurve = curve;
    if (opts.paramEncoding !== undefined) paramEncoding = opts.paramEncoding;
  }
  return {
    type,
    modulusLength,
    publicExponent,
    namedCurve,
    paramEncoding,
    hashAlgorithm,
    mgf1HashAlgorithm,
    saltLength,
    publicKeyEncoding: opts.publicKeyEncoding,
    privateKeyEncoding: opts.privateKeyEncoding,
  };
}

function finalizeKeyPair(
  privLifetime: PKeyLifetime,
  publicKeyEncoding: KeyExportOptions | undefined,
  privateKeyEncoding: KeyExportOptions | undefined,
): {
  readonly publicKey: KeyObject | Buffer | string | JsonWebKey;
  readonly privateKey: KeyObject | Buffer | string | JsonWebKey;
} {
  const privObj = new PrivateKeyObject(keyObjectSentinel, privLifetime);
  const pubLifetime = derivePublicKeyHost(privLifetime, undefined);
  const pubObj = new PublicKeyObject(keyObjectSentinel, pubLifetime);
  const publicKey =
    publicKeyEncoding !== undefined ? pubObj.export(publicKeyEncoding) : pubObj;
  const privateKey =
    privateKeyEncoding !== undefined
      ? privObj.export(privateKeyEncoding)
      : privObj;
  return { publicKey, privateKey };
}

export function generateKeyPairSync(
  type: string,
  options?: KeyPairOptions,
): {
  readonly publicKey: KeyObject | Buffer | string | JsonWebKey;
  readonly privateKey: KeyObject | Buffer | string | JsonWebKey;
} {
  const params = parseKeyPairParams(type, options);
  const privLifetime = generateKeyPairSyncHost(
    params.type,
    params.modulusLength,
    params.publicExponent,
    params.namedCurve,
    params.paramEncoding,
    params.hashAlgorithm,
    params.mgf1HashAlgorithm,
    params.saltLength,
  );
  return finalizeKeyPair(
    privLifetime,
    params.publicKeyEncoding,
    params.privateKeyEncoding,
  );
}

export function generateKeyPair(
  type: string,
  optionsOrCallback:
    | KeyPairOptions
    | ((
        err: Error | null,
        publicKey?: KeyObject | Buffer | string | JsonWebKey,
        privateKey?: KeyObject | Buffer | string | JsonWebKey,
      ) => void),
  callback?: (
    err: Error | null,
    publicKey?: KeyObject | Buffer | string | JsonWebKey,
    privateKey?: KeyObject | Buffer | string | JsonWebKey,
  ) => void,
): void {
  const options =
    typeof optionsOrCallback === "function" ? undefined : optionsOrCallback;
  const cb =
    typeof optionsOrCallback === "function" ? optionsOrCallback : callback;
  if (typeof cb !== "function")
    throw invalidArg("callback", "of type function", cb);
  const params = parseKeyPairParams(type, options);
  const finish = cb;
  const submitted = generateKeyPairAsyncHost(
    params.type,
    params.modulusLength,
    params.publicExponent,
    params.namedCurve,
    params.paramEncoding,
    params.hashAlgorithm,
    params.mgf1HashAlgorithm,
    params.saltLength,
    (err: unknown, pkeyAddress: unknown): void => {
      if (err !== null && err !== undefined) {
        finish(errorValue(err));
        return;
      }
      if (typeof pkeyAddress !== "number" || pkeyAddress === 0) {
        finish(new Error("Key pair generation failed"));
        return;
      }
      let pair: {
        readonly publicKey: KeyObject | Buffer | string | JsonWebKey;
        readonly privateKey: KeyObject | Buffer | string | JsonWebKey;
      };
      try {
        const privLifetime = adoptPKeyHost(pkeyAddress);
        pair = finalizeKeyPair(
          privLifetime,
          params.publicKeyEncoding,
          params.privateKeyEncoding,
        );
      } catch (error) {
        finish(errorValue(error));
        return;
      }
      finish(null, pair.publicKey, pair.privateKey);
    },
  );
  if (submitted) return;
  turn(() => {
    let pair: {
      readonly publicKey: KeyObject | Buffer | string | JsonWebKey;
      readonly privateKey: KeyObject | Buffer | string | JsonWebKey;
    };
    try {
      const privLifetime = generateKeyPairSyncHost(
        params.type,
        params.modulusLength,
        params.publicExponent,
        params.namedCurve,
        params.paramEncoding,
        params.hashAlgorithm,
        params.mgf1HashAlgorithm,
        params.saltLength,
      );
      pair = finalizeKeyPair(
        privLifetime,
        params.publicKeyEncoding,
        params.privateKeyEncoding,
      );
    } catch (error) {
      finish(errorValue(error));
      return;
    }
    finish(null, pair.publicKey, pair.privateKey);
  });
}

export function sign(
  algorithm: string | null | undefined,
  data: Bytes,
  key: Key,
  callback?: (error: Error | null, signature?: Buffer) => void,
): Buffer | undefined {
  if (
    algorithm !== null &&
    algorithm !== undefined &&
    typeof algorithm !== "string"
  )
    throw invalidArg(
      "algorithm",
      "of type string, null, or undefined",
      algorithm,
    );
  const alg = algorithm === null ? undefined : algorithm;
  const resolved = resolveKeyInput(key, true);
  if (callback !== undefined) {
    if (typeof callback !== "function")
      throw invalidArg("callback", "of type function", callback);
    const finish = callback;
    turn(() => {
      let sig: Buffer;
      try {
        sig = asBuffer(
          oneShotSignHost(
            alg,
            data,
            resolved.pkeyState,
            resolved.keyValue,
            resolved.passphrase,
            resolved.padding,
            resolved.saltLength,
            resolved.dsaEncoding,
          ),
        );
      } catch (error) {
        finish(errorValue(error));
        return;
      }
      finish(null, sig);
    });
    return undefined;
  }
  return asBuffer(
    oneShotSignHost(
      alg,
      data,
      resolved.pkeyState,
      resolved.keyValue,
      resolved.passphrase,
      resolved.padding,
      resolved.saltLength,
      resolved.dsaEncoding,
    ),
  );
}

export function verify(
  algorithm: string | null | undefined,
  data: Bytes,
  key: Key,
  signature: Bytes,
  callback?: (error: Error | null, result?: boolean) => void,
): boolean | undefined {
  if (
    algorithm !== null &&
    algorithm !== undefined &&
    typeof algorithm !== "string"
  )
    throw invalidArg(
      "algorithm",
      "of type string, null, or undefined",
      algorithm,
    );
  const alg = algorithm === null ? undefined : algorithm;
  const resolved = resolveKeyInput(key, false);
  if (callback !== undefined) {
    if (typeof callback !== "function")
      throw invalidArg("callback", "of type function", callback);
    const finish = callback;
    turn(() => {
      let ok: boolean;
      try {
        ok = oneShotVerifyHost(
          alg,
          data,
          resolved.pkeyState,
          resolved.keyValue,
          resolved.passphrase,
          signature,
          resolved.padding,
          resolved.saltLength,
          resolved.dsaEncoding,
        );
      } catch (error) {
        finish(errorValue(error));
        return;
      }
      finish(null, ok);
    });
    return undefined;
  }
  return oneShotVerifyHost(
    alg,
    data,
    resolved.pkeyState,
    resolved.keyValue,
    resolved.passphrase,
    signature,
    resolved.padding,
    resolved.saltLength,
    resolved.dsaEncoding,
  );
}

export function publicEncrypt(key: Key, buffer: Bytes): Buffer {
  const resolved = resolveKeyInput(key, false);
  const padding = resolved.padding ?? 4; // RSA_PKCS1_OAEP_PADDING
  return asBuffer(
    publicEncryptHost(
      resolved.pkeyState,
      resolved.keyValue,
      resolved.passphrase,
      buffer,
      padding,
      resolved.oaepHash,
      resolved.oaepLabel,
    ),
  );
}

export function privateDecrypt(key: Key, buffer: Bytes): Buffer {
  const resolved = resolveKeyInput(key, true);
  const padding = resolved.padding ?? 4; // RSA_PKCS1_OAEP_PADDING
  return asBuffer(
    privateDecryptHost(
      resolved.pkeyState,
      resolved.keyValue,
      resolved.passphrase,
      buffer,
      padding,
      resolved.oaepHash,
      resolved.oaepLabel,
    ),
  );
}

function parseEcdhFormat(format?: string): number {
  if (format === undefined || format === "uncompressed") return 4;
  if (format === "compressed") return 2;
  if (format === "hybrid") return 6;
  throw cryptoCodedError(
    new TypeError("Invalid ECDH format: " + String(format)),
    "ERR_CRYPTO_ECDH_INVALID_FORMAT",
  );
}

export class ECDH {
  readonly #state: EcdhLifetime;
  constructor(curveName: string) {
    if (typeof curveName !== "string")
      throw invalidArg("curveName", "of type string", curveName);
    this.#state = createEcdhHost(curveName, this);
  }
  generateKeys(encoding?: string | null, format?: string): Buffer | string {
    const enc = encoding === null ? undefined : encoding;
    const form = parseEcdhFormat(format);
    return asBufferOrString(ecdhGenerateKeysHost(this.#state, enc, form));
  }
  computeSecret(
    otherPublicKey: Bytes,
    inputEncoding?: string | null,
    outputEncoding?: string | null,
  ): Buffer | string {
    const inEnc = inputEncoding === null ? undefined : inputEncoding;
    const outEnc = outputEncoding === null ? undefined : outputEncoding;
    return asBufferOrString(
      ecdhComputeSecretHost(this.#state, otherPublicKey, inEnc, outEnc),
    );
  }
  getPublicKey(encoding?: string | null, format?: string): Buffer | string {
    const enc = encoding === null ? undefined : encoding;
    const form = parseEcdhFormat(format);
    return asBufferOrString(ecdhGetPublicKeyHost(this.#state, enc, form));
  }
  getPrivateKey(encoding?: string | null): Buffer | string {
    const enc = encoding === null ? undefined : encoding;
    return asBufferOrString(ecdhGetPrivateKeyHost(this.#state, enc));
  }
  setPrivateKey(privateKey: Bytes, encoding?: string | null): void {
    const enc = encoding === null ? undefined : encoding;
    ecdhSetPrivateKeyHost(this.#state, privateKey, enc);
  }
}

export function createECDH(curveName: string): ECDH {
  return new ECDH(curveName);
}

export function diffieHellman(options: {
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
}): Buffer {
  if (options === undefined || options === null || typeof options !== "object")
    throw invalidArg("options", "of type object", options);
  const { privateKey, publicKey } = options;
  if (!(privateKey instanceof KeyObject))
    throw invalidArg(
      "options.privateKey",
      "an instance of KeyObject",
      privateKey,
    );
  if (!(privateKey instanceof PrivateKeyObject))
    throw cryptoCodedError(
      new TypeError(
        "Invalid key object type " + privateKey.type + ", expected private.",
      ),
      "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE",
    );
  if (!(publicKey instanceof KeyObject))
    throw invalidArg(
      "options.publicKey",
      "an instance of KeyObject",
      publicKey,
    );
  if (!(publicKey instanceof PublicKeyObject))
    throw cryptoCodedError(
      new TypeError(
        "Invalid key object type " + publicKey.type + ", expected public.",
      ),
      "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE",
    );
  return asBuffer(
    diffieHellmanHost(privateKey._pkeyState(), publicKey._pkeyState()),
  );
}

export default {
  Hash,
  Hmac,
  Cipheriv,
  Decipheriv,
  Sign,
  Verify,
  KeyObject,
  ECDH,
  createHash,
  createHmac,
  createCipheriv,
  createDecipheriv,
  createSign,
  createVerify,
  createSecretKey,
  createPublicKey,
  createPrivateKey,
  generateKeyPair,
  generateKeyPairSync,
  sign,
  verify,
  publicEncrypt,
  privateDecrypt,
  createECDH,
  diffieHellman,
  hash,
  randomBytes,
  randomUUID,
  randomInt,
  randomFill,
  randomFillSync,
  getRandomValues,
  timingSafeEqual,
  pbkdf2,
  pbkdf2Sync,
  scrypt,
  scryptSync,
  hkdf,
  hkdfSync,
  getHashes,
  getCiphers,
  constants,
};
