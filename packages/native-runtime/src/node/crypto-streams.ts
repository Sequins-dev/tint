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
  finishSignState,
  finishVerifyState,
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
  type CipherLifetime,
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
    key: Bytes,
    iv: Bytes | null,
    encrypt: boolean,
    options?: CipherOptions,
  ) {
    super(options);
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
      key,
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
    throw cryptoCodedError(
      new Error("Unsupported PEM key options"),
      "ERR_CRYPTO_UNSUPPORTED_OPERATION",
    );
  const encrypted =
    typeof key === "string"
      ? key.includes("ENCRYPTED")
      : bytes(key).toString().includes("ENCRYPTED");
  if (encrypted)
    throw cryptoCodedError(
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
