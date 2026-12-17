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
import { processWarningEmitter, schedulingFunction } from "./scheduling.ts";
import {
  determineSpecificType as describeReceived,
  invalidArgument as invalidArg,
  outOfRange as outOfRangeErr,
} from "./coded-errors.ts";
import {
  oneShotHash,
  createStreamDigest,
  copyStreamDigest,
  writeStreamDigest,
  finishStreamDigest,
  destroyStreamDigest,
  createCipherState,
  closeCipherState,
  cipherCcmPlaintextLength,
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
  supportedCurves,
  generatePrimeSyncHost,
  generatePrimeAsyncHost,
  checkPrimeSyncHost,
  checkPrimeAsyncHost,
  createDhByLengthHost,
  createDhByGroupHost,
  createDhFromParamsHost,
  dhVerifyErrorHost,
  dhGenerateKeysHost,
  dhGetPrimeHost,
  dhGetGeneratorHost,
  dhGetPublicKeyHost,
  dhGetPrivateKeyHost,
  dhSetPublicKeyHost,
  dhSetPrivateKeyHost,
  dhComputeSecretHost,
  parseX509Host,
  x509ToPemHost,
  x509ToDerHost,
  x509FingerprintHost,
  x509SerialNumberHost,
  x509SubjectHost,
  x509IssuerHost,
  x509ValidFromHost,
  x509ValidToHost,
  x509IsCaHost,
  x509PublicKeyHost,
  x509SubjectAltNameHost,
  x509InfoAccessHost,
  x509KeyUsageHost,
  x509CheckHostHost,
  x509CheckEmailHost,
  x509CheckIPHost,
  x509CheckIssuedHost,
  x509CheckPrivateKeyHost,
  x509VerifyHost,
  spkacVerifyHost,
  spkacExportPublicKeyHost,
  spkacExportChallengeHost,
  importEcRawPublicKeyHost,
  exportEcRawPublicKeyHost,
  importOkpRawPublicKeyHost,
  exportOkpRawPublicKeyHost,
  type CipherLifetime,
  type PKeyLifetime,
  type EcdhLifetime,
  type DhLifetime,
  type X509Lifetime,
} from "./crypto-stream-host.ts";

type Input = string | ArrayBufferView;
type Bytes = Input | ArrayBuffer;
type EventName = string | symbol;
type Listener = (...args: unknown[]) => unknown;
type WritableTarget = Writable | Duplex;

function cryptoCodedError<E extends Error>(
  error: E,
  code: string,
): E & { code: string } {
  return Object.assign(error, { code });
}

const SHAKE_DEFAULT_LENGTH_DEPRECATION_MESSAGE =
  "Creating SHAKE128/256 digests without an explicit options.outputLength is deprecated.";
let warnedShakeDefaultLength = false;

function isShakeDefaultLengthAlgorithm(algorithm: string): boolean {
  const len = algorithm.length;
  if (len !== 8 && len !== 9) return false;
  if ((algorithm.charCodeAt(0) | 32) !== 115) return false;
  const lower = algorithm.toLowerCase();
  return (
    lower === "shake128" ||
    lower === "shake256" ||
    lower === "shake-128" ||
    lower === "shake-256"
  );
}

function maybeWarnShakeDefaultLength(
  algorithm: string,
  outputLength: number | undefined,
): void {
  if (outputLength !== undefined || warnedShakeDefaultLength) return;
  if (!isShakeDefaultLengthAlgorithm(algorithm)) return;
  warnedShakeDefaultLength = true;
  const sink = processWarningEmitter();
  if (typeof sink === "function") {
    Reflect.apply(sink, undefined, [
      SHAKE_DEFAULT_LENGTH_DEPRECATION_MESSAGE,
      "DeprecationWarning",
      "DEP0198",
    ]);
    return;
  }
  const proc: unknown = Reflect.get(globalThis, "process");
  if (typeof proc === "object" && proc !== null) {
    const emitWarning: unknown = Reflect.get(proc, "emitWarning");
    if (typeof emitWarning === "function") {
      Reflect.apply(emitWarning, proc, [
        SHAKE_DEFAULT_LENGTH_DEPRECATION_MESSAGE,
        "DeprecationWarning",
        "DEP0198",
      ]);
    }
  }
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
  readonly #state: number;
  constructor(
    algorithm: string | symbol,
    key: Bytes | undefined,
    options?: HashOptions,
    clonedFrom?: number,
    isHmac: boolean = false,
  ) {
    super(options);
    if (algorithm === copySentinel && clonedFrom !== undefined) {
      const outputLength = validateOutputLength(options);
      this.#state = copyStreamDigest(clonedFrom, outputLength, this);
      return;
    }
    const outputLength = !isHmac ? validateOutputLength(options) : undefined;
    this.#state = createStreamDigest(
      algorithm,
      key,
      options === undefined ? undefined : options.encoding,
      outputLength,
      this,
      isHmac,
    );
    if (!isHmac && typeof algorithm === "string") {
      maybeWarnShakeDefaultLength(algorithm, outputLength);
    }
  }
  _digestState(): number {
    return this.#state;
  }
  update(data: Input, encoding?: string): DigestStream {
    writeStreamDigest(this.#state, data, encoding);
    return this;
  }
  digest(encoding?: string): Buffer | string {
    const enc = encoding ? String(encoding) : undefined;
    const result = finishStreamDigest(this.#state, enc);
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
    clonedFrom?: number,
  ) {
    super(algorithm, undefined, options, clonedFrom, false);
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
    super(algorithm, unwrapSecretKey(key, "key"), options, undefined, true);
  }
  override digest(encoding?: string): Buffer | string {
    const enc = encoding ? String(encoding) : undefined;
    const result = finishStreamDigest(this._digestState(), enc, true);
    if (typeof result === "string" || Buffer.isBuffer(result)) return result;
    throw new Error("Invalid native crypto result");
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
  if (typeof algorithm === "string") {
    maybeWarnShakeDefaultLength(algorithm, outputLength);
  }
  if (typeof result === "string" || Buffer.isBuffer(result)) return result;
  throw new Error("Invalid native crypto result");
}

function isValidGcmTagLength(length: number): boolean {
  return length === 4 || length === 8 || (length >= 12 && length <= 16);
}

function isValidCcmTagLength(length: number): boolean {
  return length >= 4 && length <= 16 && length % 2 === 0;
}

function isValidOcbTagLength(length: number): boolean {
  return length >= 1 && length <= 16;
}

export interface CipherOptions extends TransformOptions {
  readonly authTagLength?: number;
  readonly encoding?: string;
}

export interface SetAADOptions {
  readonly plaintextLength?: number;
  readonly encoding?: string;
}

class CipherStream extends LazyTransform {
  #state: CipherLifetime | undefined;
  readonly #aead: boolean;
  readonly #aeadMode: number; // 0=none, 1=gcm, 2=ccm, 3=ocb, 4=chacha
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
    const ccm = mode.endsWith("-ccm");
    const ocb = mode.endsWith("-ocb");
    const chacha = mode === "chacha20-poly1305";
    const aeadMode = gcm ? 1 : ccm ? 2 : ocb ? 3 : chacha ? 4 : 0;
    this.#aeadMode = aeadMode;
    this.#aead = aeadMode !== 0;
    this.#encrypt = encrypt;
    const tagLength = options === undefined ? undefined : options.authTagLength;
    if ((ccm || ocb) && tagLength === undefined) {
      throw cryptoCodedError(
        new TypeError("authTagLength required for " + name),
        "ERR_CRYPTO_INVALID_AUTH_TAG",
      );
    }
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
        (ccm && !isValidCcmTagLength(tagLength)) ||
        (ocb && !isValidOcbTagLength(tagLength)) ||
        (chacha && tagLength !== 16) ||
        (aeadMode === 0 && (tagLength < 4 || tagLength > 16))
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
      options === undefined ? undefined : options.encoding,
      iv,
      encrypt,
      aeadMode,
      ccm || ocb ? this.#tagSize : 0,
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
      cipherData(
        state,
        data,
        inputEncoding,
        false,
        this.#aead,
        this.#aeadMode === 2 && !this.#encrypt,
        undefined,
      ),
    );
    return decoder === undefined ? output : decoder.write(output);
  }
  final(outputEncoding?: string): Buffer | string {
    const state = this.#active("final");
    try {
      const decoder = this.#decoderFor(outputEncoding);
      const tail = asBuffer(
        cipherData(
          state,
          undefined,
          undefined,
          true,
          this.#aead,
          this.#aeadMode === 2 && !this.#encrypt,
          undefined,
        ),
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
  setAAD(data: Input, options?: string | SetAADOptions): CipherStream {
    if (!this.#aead) throw invalidState("setAAD");
    let encoding: string | undefined = undefined;
    let plaintextLength: number | undefined = undefined;
    if (typeof options === "string") {
      encoding = options;
    } else if (options !== undefined && options !== null) {
      if (typeof options !== "object" || Array.isArray(options))
        throw invalidArg("options", "of type object", options);
      encoding = options.encoding;
      plaintextLength = options.plaintextLength;
    }
    const state = this.#active("setAAD");
    if (this.#aeadMode === 2) {
      if (plaintextLength === undefined) {
        throw cryptoCodedError(
          new TypeError(
            "options.plaintextLength required for CCM mode with AAD",
          ),
          "ERR_MISSING_ARGS",
        );
      }
      requireInt32Range(
        plaintextLength,
        "options.plaintextLength",
        0,
        2147483647,
      );
      cipherCcmPlaintextLength(state, plaintextLength);
    }
    cipherAAD(state, data, encoding);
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
      this.#aeadMode,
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
        this.#aeadMode === 2 && !this.#encrypt,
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
  readonly #state: number;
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
  _signatureState(): number {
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

export class QuotaExceededError extends DOMException {
  readonly quota: number | null;
  readonly requested: number | null;
  constructor(
    message: string = "",
    options?: {
      readonly quota?: number | null;
      readonly requested?: number | null;
    },
  ) {
    super(message, "QuotaExceededError");
    this.quota = options?.quota ?? null;
    this.requested = options?.requested ?? null;
  }
}

if (Reflect.get(globalThis, "QuotaExceededError") === undefined) {
  Object.defineProperty(globalThis, "QuotaExceededError", {
    value: QuotaExceededError,
    writable: true,
    enumerable: false,
    configurable: true,
  });
}

export function getRandomValues<T extends ArrayBufferView>(typedArray: T): T {
  if (!isIntegerTypedArray(typedArray))
    throw makeDomException(
      "The data argument must be an integer-type TypedArray",
      "TypeMismatchError",
      17,
    );
  if (typedArray.byteLength > 65536)
    throw new QuotaExceededError("The requested length exceeds 65,536 bytes");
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
  if (typeof digest === "function")
    throw invalidArg("digest", "of type string", undefined);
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

export interface CipherInfo {
  readonly name: string;
  readonly nid: number;
  readonly blockSize?: number;
  readonly ivLength?: number;
  readonly keyLength: number;
  readonly mode: string;
}

export interface CipherInfoOptions {
  readonly keyLength?: number;
  readonly ivLength?: number;
}

const cipherInfoTable: readonly CipherInfo[] = [
  {
    name: "aes-128-cbc",
    nid: 419,
    blockSize: 16,
    ivLength: 16,
    keyLength: 16,
    mode: "cbc",
  },
  {
    name: "aes-192-cbc",
    nid: 423,
    blockSize: 16,
    ivLength: 16,
    keyLength: 24,
    mode: "cbc",
  },
  {
    name: "aes-256-cbc",
    nid: 427,
    blockSize: 16,
    ivLength: 16,
    keyLength: 32,
    mode: "cbc",
  },
  {
    name: "aes-128-ctr",
    nid: 904,
    blockSize: 1,
    ivLength: 16,
    keyLength: 16,
    mode: "ctr",
  },
  {
    name: "aes-192-ctr",
    nid: 905,
    blockSize: 1,
    ivLength: 16,
    keyLength: 24,
    mode: "ctr",
  },
  {
    name: "aes-256-ctr",
    nid: 906,
    blockSize: 1,
    ivLength: 16,
    keyLength: 32,
    mode: "ctr",
  },
  {
    name: "aes-128-gcm",
    nid: 895,
    blockSize: 1,
    ivLength: 12,
    keyLength: 16,
    mode: "gcm",
  },
  {
    name: "aes-192-gcm",
    nid: 898,
    blockSize: 1,
    ivLength: 12,
    keyLength: 24,
    mode: "gcm",
  },
  {
    name: "aes-256-gcm",
    nid: 901,
    blockSize: 1,
    ivLength: 12,
    keyLength: 32,
    mode: "gcm",
  },
  { name: "aes-128-ecb", nid: 418, blockSize: 16, keyLength: 16, mode: "ecb" },
  { name: "aes-192-ecb", nid: 422, blockSize: 16, keyLength: 24, mode: "ecb" },
  { name: "aes-256-ecb", nid: 426, blockSize: 16, keyLength: 32, mode: "ecb" },
  {
    name: "aes-128-cfb",
    nid: 421,
    blockSize: 1,
    ivLength: 16,
    keyLength: 16,
    mode: "cfb",
  },
  {
    name: "aes-192-cfb",
    nid: 425,
    blockSize: 1,
    ivLength: 16,
    keyLength: 24,
    mode: "cfb",
  },
  {
    name: "aes-256-cfb",
    nid: 429,
    blockSize: 1,
    ivLength: 16,
    keyLength: 32,
    mode: "cfb",
  },
  {
    name: "aes-128-ofb",
    nid: 420,
    blockSize: 1,
    ivLength: 16,
    keyLength: 16,
    mode: "ofb",
  },
  {
    name: "aes-192-ofb",
    nid: 424,
    blockSize: 1,
    ivLength: 16,
    keyLength: 24,
    mode: "ofb",
  },
  {
    name: "aes-256-ofb",
    nid: 428,
    blockSize: 1,
    ivLength: 16,
    keyLength: 32,
    mode: "ofb",
  },
  {
    name: "aes-128-ccm",
    nid: 896,
    blockSize: 1,
    ivLength: 12,
    keyLength: 16,
    mode: "ccm",
  },
  {
    name: "aes-192-ccm",
    nid: 899,
    blockSize: 1,
    ivLength: 12,
    keyLength: 24,
    mode: "ccm",
  },
  {
    name: "aes-256-ccm",
    nid: 902,
    blockSize: 1,
    ivLength: 12,
    keyLength: 32,
    mode: "ccm",
  },
  {
    name: "aes-128-ocb",
    nid: 958,
    blockSize: 16,
    ivLength: 12,
    keyLength: 16,
    mode: "ocb",
  },
  {
    name: "aes-192-ocb",
    nid: 959,
    blockSize: 16,
    ivLength: 12,
    keyLength: 24,
    mode: "ocb",
  },
  {
    name: "aes-256-ocb",
    nid: 960,
    blockSize: 16,
    ivLength: 12,
    keyLength: 32,
    mode: "ocb",
  },
  {
    name: "aes-128-xts",
    nid: 913,
    blockSize: 1,
    ivLength: 16,
    keyLength: 32,
    mode: "xts",
  },
  {
    name: "aes-256-xts",
    nid: 914,
    blockSize: 1,
    ivLength: 16,
    keyLength: 64,
    mode: "xts",
  },
  {
    name: "chacha20-poly1305",
    nid: 1018,
    blockSize: 1,
    ivLength: 12,
    keyLength: 32,
    mode: "stream",
  },
  {
    name: "chacha20",
    nid: 1019,
    blockSize: 1,
    ivLength: 16,
    keyLength: 32,
    mode: "stream",
  },
  {
    name: "des-ede3-cbc",
    nid: 44,
    blockSize: 8,
    ivLength: 8,
    keyLength: 24,
    mode: "cbc",
  },
  { name: "des-ede3", nid: 33, blockSize: 8, keyLength: 24, mode: "ecb" },
  {
    name: "camellia-128-cbc",
    nid: 751,
    blockSize: 16,
    ivLength: 16,
    keyLength: 16,
    mode: "cbc",
  },
  {
    name: "camellia-192-cbc",
    nid: 752,
    blockSize: 16,
    ivLength: 16,
    keyLength: 24,
    mode: "cbc",
  },
  {
    name: "camellia-256-cbc",
    nid: 753,
    blockSize: 16,
    ivLength: 16,
    keyLength: 32,
    mode: "cbc",
  },
];

export function getCipherInfo(
  nameOrNid: string | number,
  options?: CipherInfoOptions,
): CipherInfo | undefined {
  if (typeof nameOrNid !== "string" && typeof nameOrNid !== "number") {
    throw invalidArg("nameOrNid", "of type string or number", nameOrNid);
  }
  if (
    options !== undefined &&
    (options === null || typeof options !== "object" || Array.isArray(options))
  ) {
    throw invalidArg("options", "of type object", options);
  }
  let found: CipherInfo | undefined = undefined;
  if (typeof nameOrNid === "string") {
    const lower = nameOrNid.toLowerCase();
    for (let i = 0; i < cipherInfoTable.length; i++) {
      const entry = cipherInfoTable[i];
      if (entry !== undefined && entry.name === lower) {
        found = entry;
        break;
      }
    }
  } else {
    for (let i = 0; i < cipherInfoTable.length; i++) {
      const entry = cipherInfoTable[i];
      if (entry !== undefined && entry.nid === nameOrNid) {
        found = entry;
        break;
      }
    }
  }
  if (found === undefined) return undefined;
  if (options !== undefined) {
    if (options.keyLength !== undefined) {
      if (
        typeof options.keyLength !== "number" ||
        !Number.isInteger(options.keyLength)
      ) {
        throw invalidArg("options.keyLength", "an integer", options.keyLength);
      }
      if (options.keyLength !== found.keyLength) return undefined;
    }
    if (options.ivLength !== undefined) {
      if (
        typeof options.ivLength !== "number" ||
        !Number.isInteger(options.ivLength)
      ) {
        throw invalidArg("options.ivLength", "an integer", options.ivLength);
      }
      const expectedIv = found.ivLength ?? 0;
      if (
        found.mode === "gcm" ||
        found.mode === "ccm" ||
        found.mode === "ocb"
      ) {
        if (options.ivLength < 1) return undefined;
      } else if (options.ivLength !== expectedIv) {
        return undefined;
      }
    }
  }
  return { ...found };
}

export function generateKeySync(
  type: "hmac" | "aes",
  options: { readonly length: number },
): KeyObject {
  if (type !== "hmac" && type !== "aes") {
    throw cryptoCodedError(
      new TypeError(
        'The argument "type" must be "hmac" or "aes". Received ' + String(type),
      ),
      "ERR_INVALID_ARG_VALUE",
    );
  }
  if (
    options === null ||
    options === undefined ||
    typeof options !== "object"
  ) {
    throw invalidArg("options", "of type object", options);
  }
  const length = options.length;
  if (typeof length !== "number" || !Number.isInteger(length)) {
    throw invalidArg("options.length", "an integer", length);
  }
  if (type === "aes") {
    if (length !== 128 && length !== 192 && length !== 256) {
      throw cryptoCodedError(
        new RangeError(
          'The property "options.length" must be 128, 192, or 256. Received ' +
            String(length),
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    const bytes = randomBytes(length / 8);
    if (bytes === undefined)
      throw new Error("Failed to generate AES key bytes");
    return createSecretKey(bytes);
  }
  if (length < 8 || length > 2147483647) {
    throw cryptoCodedError(
      new RangeError(
        'The property "options.length" must be >= 8 and <= 2147483647. Received ' +
          String(length),
      ),
      "ERR_OUT_OF_RANGE",
    );
  }
  const bytes = randomBytes(Math.ceil(length / 8));
  if (bytes === undefined) throw new Error("Failed to generate HMAC key bytes");
  return createSecretKey(bytes);
}

export function generateKey(
  type: "hmac" | "aes",
  options: { readonly length: number },
  callback: (err: Error | null, key?: KeyObject) => void,
): void {
  if (typeof callback !== "function") {
    throw invalidArg("callback", "of type function", callback);
  }
  // Validate synchronously, matching Node.js
  const key = generateKeySync(type, options);
  void Promise.resolve().then(() => {
    callback(null, key);
  });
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
  static from(key: CryptoKey): KeyObject {
    if (!(key instanceof CryptoKey))
      throw invalidArg("key", "an instance of CryptoKey", key);
    return key._keyObject();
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

// ---------------------------------------------------------------------------
// P3: getCurves, generatePrime / checkPrime, DiffieHellman / Group,
// X509Certificate, Certificate
// ---------------------------------------------------------------------------

export function getCurves(): string[] {
  return toStringArray(supportedCurves());
}

export interface GeneratePrimeOptions {
  readonly add?: ArrayBuffer | ArrayBufferView | bigint;
  readonly rem?: ArrayBuffer | ArrayBufferView | bigint;
  readonly safe?: boolean;
  readonly bigint?: boolean;
}

export interface CheckPrimeOptions {
  readonly checks?: number;
}

function bigintToUnsignedBuffer(value: bigint, argName: string): Buffer {
  if (value < 0n) throw outOfRangeErr(argName, ">= 0", value);
  if (value === 0n) return Buffer.alloc(1);
  let hex = value.toString(16);
  if (hex.length % 2 !== 0) hex = "0" + hex;
  return Buffer.from(hex, "hex");
}

function arrayBufferToBigInt(ab: ArrayBuffer): bigint {
  const hex = Buffer.from(ab).toString("hex");
  return hex.length === 0 ? 0n : BigInt("0x" + hex);
}

function normalizePrimeParam(
  value: unknown,
  argName: string,
): ArrayBuffer | ArrayBufferView | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "bigint") return bigintToUnsignedBuffer(value, argName);
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value;
  throw invalidArg(
    argName,
    "an instance of ArrayBuffer, Buffer, TypedArray, DataView, or bigint",
    value,
  );
}

function parseGeneratePrimeArgs(
  size: unknown,
  options: GeneratePrimeOptions | undefined,
): {
  readonly bits: number;
  readonly safe: boolean;
  readonly asBigInt: boolean;
  readonly add: ArrayBuffer | ArrayBufferView | undefined;
  readonly rem: ArrayBuffer | ArrayBufferView | undefined;
} {
  const bits = requireInt32Range(size, "size", 2, 2147483647);
  let safe = false;
  let asBigInt = false;
  let add: ArrayBuffer | ArrayBufferView | undefined = undefined;
  let rem: ArrayBuffer | ArrayBufferView | undefined = undefined;
  if (options !== undefined && options !== null) {
    if (typeof options !== "object" || Array.isArray(options))
      throw invalidArg("options", "of type object", options);
    if (options.safe !== undefined) {
      if (typeof options.safe !== "boolean")
        throw invalidArg("options.safe", "of type boolean", options.safe);
      safe = options.safe;
    }
    if (options.bigint !== undefined) {
      if (typeof options.bigint !== "boolean")
        throw invalidArg("options.bigint", "of type boolean", options.bigint);
      asBigInt = options.bigint;
    }
    add = normalizePrimeParam(options.add, "options.add");
    rem = normalizePrimeParam(options.rem, "options.rem");
  }
  if (safe && bits < 3) throw outOfRangeErr("size", ">= 3", bits);
  return { bits, safe, asBigInt, add, rem };
}

export function generatePrimeSync(
  size: number,
  options?: GeneratePrimeOptions,
): ArrayBuffer | bigint {
  const parsed = parseGeneratePrimeArgs(size, options);
  const raw = generatePrimeSyncHost(
    parsed.bits,
    parsed.safe,
    parsed.add,
    parsed.rem,
  );
  if (!(raw instanceof ArrayBuffer))
    throw new Error("Invalid native prime result");
  return parsed.asBigInt ? arrayBufferToBigInt(raw) : raw;
}

export function generatePrime(
  size: number,
  optionsOrCallback:
    | GeneratePrimeOptions
    | ((err: Error | null, prime?: ArrayBuffer | bigint) => void),
  callback?: (err: Error | null, prime?: ArrayBuffer | bigint) => void,
): void {
  let options: GeneratePrimeOptions | undefined = undefined;
  let cb:
    ((err: Error | null, prime?: ArrayBuffer | bigint) => void) | undefined =
    undefined;
  if (typeof optionsOrCallback === "function") {
    cb = optionsOrCallback;
  } else {
    options = optionsOrCallback;
    cb = callback;
  }
  if (typeof cb !== "function")
    throw invalidArg("callback", "of type function", cb);
  const parsed = parseGeneratePrimeArgs(size, options);
  const finish = cb;
  const wrapped = (err: Error | null, raw?: unknown): void => {
    if (err !== null) {
      finish(err);
      return;
    }
    if (!(raw instanceof ArrayBuffer)) {
      finish(new Error("Invalid native prime result"));
      return;
    }
    finish(null, parsed.asBigInt ? arrayBufferToBigInt(raw) : raw);
  };
  if (
    generatePrimeAsyncHost(
      parsed.bits,
      parsed.safe,
      parsed.add,
      parsed.rem,
      wrapped,
    )
  )
    return;
  turn(() => {
    let result: ArrayBuffer | bigint;
    try {
      const raw = generatePrimeSyncHost(
        parsed.bits,
        parsed.safe,
        parsed.add,
        parsed.rem,
      );
      if (!(raw instanceof ArrayBuffer))
        throw new Error("Invalid native prime result");
      result = parsed.asBigInt ? arrayBufferToBigInt(raw) : raw;
    } catch (error) {
      finish(errorValue(error));
      return;
    }
    finish(null, result);
  });
}

function parseCheckPrimeArgs(
  candidate: unknown,
  options: CheckPrimeOptions | undefined,
): {
  readonly candidateBytes: ArrayBuffer | ArrayBufferView | null;
  readonly trivialResult: boolean | undefined;
  readonly checks: number;
} {
  let checks = 0;
  if (options !== undefined && options !== null) {
    if (typeof options !== "object" || Array.isArray(options))
      throw invalidArg("options", "of type object", options);
    if (options.checks !== undefined) {
      checks = requireInt32Range(
        options.checks,
        "options.checks",
        0,
        2147483647,
      );
    }
  }
  if (typeof candidate === "bigint") {
    if (candidate < 0n) throw outOfRangeErr("candidate", ">= 0", candidate);
    if (candidate < 2n)
      return { candidateBytes: null, trivialResult: false, checks };
    return {
      candidateBytes: bigintToUnsignedBuffer(candidate, "candidate"),
      trivialResult: undefined,
      checks,
    };
  }
  if (ArrayBuffer.isView(candidate) || candidate instanceof ArrayBuffer) {
    return { candidateBytes: candidate, trivialResult: undefined, checks };
  }
  throw invalidArg(
    "candidate",
    "an instance of ArrayBuffer, Buffer, TypedArray, DataView, or bigint",
    candidate,
  );
}

export function checkPrimeSync(
  candidate: ArrayBuffer | ArrayBufferView | bigint,
  options?: CheckPrimeOptions,
): boolean {
  const parsed = parseCheckPrimeArgs(candidate, options);
  if (parsed.trivialResult !== undefined) return parsed.trivialResult;
  return checkPrimeSyncHost(parsed.candidateBytes, parsed.checks);
}

export function checkPrime(
  candidate: ArrayBuffer | ArrayBufferView | bigint,
  optionsOrCallback:
    CheckPrimeOptions | ((err: Error | null, result?: boolean) => void),
  callback?: (err: Error | null, result?: boolean) => void,
): void {
  let options: CheckPrimeOptions | undefined = undefined;
  let cb: ((err: Error | null, result?: boolean) => void) | undefined =
    undefined;
  if (typeof optionsOrCallback === "function") {
    cb = optionsOrCallback;
  } else {
    options = optionsOrCallback;
    cb = callback;
  }
  if (typeof cb !== "function")
    throw invalidArg("callback", "of type function", cb);
  const parsed = parseCheckPrimeArgs(candidate, options);
  const finish = cb;
  if (parsed.trivialResult !== undefined) {
    const val = parsed.trivialResult;
    turn(() => finish(null, val));
    return;
  }
  if (checkPrimeAsyncHost(parsed.candidateBytes, parsed.checks, finish)) return;
  turn(() => {
    let ok: boolean;
    try {
      ok = checkPrimeSyncHost(parsed.candidateBytes, parsed.checks);
    } catch (error) {
      finish(errorValue(error));
      return;
    }
    finish(null, ok);
  });
}

function uintToMinimalBuffer(value: number): Buffer {
  if (value <= 0 || !Number.isInteger(value))
    throw outOfRangeErr("generator", "> 0", value);
  let hex = value.toString(16);
  if (hex.length % 2 !== 0) hex = "0" + hex;
  return Buffer.from(hex, "hex");
}

export class DiffieHellmanGroup {
  readonly #state: DhLifetime;
  #verifyError: number | undefined = undefined;
  constructor(name: string) {
    if (typeof name !== "string")
      throw invalidArg("name", "of type string", name);
    this.#state = createDhByGroupHost(name, this);
  }
  get verifyError(): number {
    if (this.#verifyError === undefined)
      this.#verifyError = dhVerifyErrorHost(this.#state);
    return this.#verifyError;
  }
  generateKeys(encoding?: string | null): Buffer | string {
    const enc = encoding === null ? undefined : encoding;
    return asBufferOrString(dhGenerateKeysHost(this.#state, enc));
  }
  computeSecret(
    otherPublicKey: Bytes,
    inputEncoding?: string | null,
    outputEncoding?: string | null,
  ): Buffer | string {
    const inEnc = inputEncoding === null ? undefined : inputEncoding;
    const outEnc = outputEncoding === null ? undefined : outputEncoding;
    return asBufferOrString(
      dhComputeSecretHost(this.#state, otherPublicKey, inEnc, outEnc),
    );
  }
  getPrime(encoding?: string | null): Buffer | string {
    const enc = encoding === null ? undefined : encoding;
    return asBufferOrString(dhGetPrimeHost(this.#state, enc));
  }
  getGenerator(encoding?: string | null): Buffer | string {
    const enc = encoding === null ? undefined : encoding;
    return asBufferOrString(dhGetGeneratorHost(this.#state, enc));
  }
  getPublicKey(encoding?: string | null): Buffer | string {
    const enc = encoding === null ? undefined : encoding;
    return asBufferOrString(dhGetPublicKeyHost(this.#state, enc));
  }
  getPrivateKey(encoding?: string | null): Buffer | string {
    const enc = encoding === null ? undefined : encoding;
    return asBufferOrString(dhGetPrivateKeyHost(this.#state, enc));
  }
}

export class DiffieHellman {
  readonly #state: DhLifetime;
  #verifyError: number | undefined = undefined;
  constructor(
    sizeOrKey: number | Bytes,
    keyEncoding?: string | number | Bytes,
    generator?: number | Bytes | string,
    genEncoding?: string,
  ) {
    if (typeof sizeOrKey === "number") {
      if (!Number.isInteger(sizeOrKey))
        throw outOfRangeErr("sizeOrKey", "an integer", sizeOrKey);
      let gen = 2;
      if (keyEncoding !== undefined) {
        if (typeof keyEncoding !== "number" || !Number.isInteger(keyEncoding))
          throw invalidArg("generator", "of type number", keyEncoding);
        gen = keyEncoding;
      }
      this.#state = createDhByLengthHost(sizeOrKey, gen, this);
    } else {
      let primeEnc: string | undefined = undefined;
      let genVal: unknown = undefined;
      let genEnc: string | undefined = undefined;
      if (typeof sizeOrKey === "string" && typeof keyEncoding === "string") {
        primeEnc = keyEncoding;
        genVal = generator;
        genEnc = genEncoding;
      } else {
        genVal = keyEncoding;
        genEnc = typeof generator === "string" ? generator : undefined;
      }
      if (genVal === undefined) {
        genVal = Buffer.from([2]);
        genEnc = undefined;
      } else if (typeof genVal === "number") {
        genVal = uintToMinimalBuffer(genVal);
        genEnc = undefined;
      }
      this.#state = createDhFromParamsHost(
        sizeOrKey,
        primeEnc,
        genVal,
        genEnc,
        this,
      );
    }
  }
  get verifyError(): number {
    if (this.#verifyError === undefined)
      this.#verifyError = dhVerifyErrorHost(this.#state);
    return this.#verifyError;
  }
  generateKeys(encoding?: string | null): Buffer | string {
    const enc = encoding === null ? undefined : encoding;
    return asBufferOrString(dhGenerateKeysHost(this.#state, enc));
  }
  computeSecret(
    otherPublicKey: Bytes,
    inputEncoding?: string | null,
    outputEncoding?: string | null,
  ): Buffer | string {
    const inEnc = inputEncoding === null ? undefined : inputEncoding;
    const outEnc = outputEncoding === null ? undefined : outputEncoding;
    return asBufferOrString(
      dhComputeSecretHost(this.#state, otherPublicKey, inEnc, outEnc),
    );
  }
  getPrime(encoding?: string | null): Buffer | string {
    const enc = encoding === null ? undefined : encoding;
    return asBufferOrString(dhGetPrimeHost(this.#state, enc));
  }
  getGenerator(encoding?: string | null): Buffer | string {
    const enc = encoding === null ? undefined : encoding;
    return asBufferOrString(dhGetGeneratorHost(this.#state, enc));
  }
  getPublicKey(encoding?: string | null): Buffer | string {
    const enc = encoding === null ? undefined : encoding;
    return asBufferOrString(dhGetPublicKeyHost(this.#state, enc));
  }
  getPrivateKey(encoding?: string | null): Buffer | string {
    const enc = encoding === null ? undefined : encoding;
    return asBufferOrString(dhGetPrivateKeyHost(this.#state, enc));
  }
  setPublicKey(publicKey: Bytes, encoding?: string | null): void {
    const enc = encoding === null ? undefined : encoding;
    dhSetPublicKeyHost(this.#state, publicKey, enc);
  }
  setPrivateKey(privateKey: Bytes, encoding?: string | null): void {
    const enc = encoding === null ? undefined : encoding;
    dhSetPrivateKeyHost(this.#state, privateKey, enc);
  }
}

export function createDiffieHellman(
  sizeOrKey: number | Bytes,
  keyEncoding?: string | number | Bytes,
  generator?: number | Bytes | string,
  genEncoding?: string,
): DiffieHellman {
  return new DiffieHellman(sizeOrKey, keyEncoding, generator, genEncoding);
}

export function createDiffieHellmanGroup(name: string): DiffieHellmanGroup {
  return new DiffieHellmanGroup(name);
}

export function getDiffieHellman(groupName: string): DiffieHellmanGroup {
  return new DiffieHellmanGroup(groupName);
}

export interface X509CheckOptions {
  readonly subject?: "default" | "always" | "never";
  readonly wildcards?: boolean;
  readonly partialWildcards?: boolean;
  readonly multiLabelWildcards?: boolean;
  readonly singleLabelSubdomains?: boolean;
}

function parseX509CheckFlags(
  options: X509CheckOptions | undefined,
  allowHostFlags: boolean,
): number {
  let flags = 0;
  if (options === undefined || options === null) return flags;
  if (typeof options !== "object" || Array.isArray(options))
    throw invalidArg("options", "of type object", options);
  if (options.subject !== undefined) {
    if (options.subject === "always") flags |= 0x1;
    else if (options.subject === "never") flags |= 0x20;
    else if (options.subject !== "default")
      throw cryptoCodedError(
        new TypeError(
          "The argument 'options.subject' is invalid. Received '" +
            String(options.subject) +
            "'",
        ),
        "ERR_INVALID_ARG_VALUE",
      );
  }
  if (allowHostFlags) {
    if (options.wildcards === false) flags |= 0x2;
    if (options.partialWildcards === false) flags |= 0x4;
    if (options.multiLabelWildcards === true) flags |= 0x8;
    if (options.singleLabelSubdomains === true) flags |= 0x10;
  }
  return flags;
}

const asn1Months: readonly string[] = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function parseAsn1TimeDate(text: string): Date {
  // OpenSSL ASN1_TIME_print format: "Mon DD HH:MM:SS YYYY GMT"
  const parts = text.trim().split(/\s+/);
  if (parts.length >= 4) {
    const monthIdx = asn1Months.indexOf(parts[0] ?? "");
    const day = Number(parts[1]);
    const timeParts = (parts[2] ?? "").split(":");
    const year = Number(parts[3]);
    if (
      monthIdx >= 0 &&
      Number.isInteger(day) &&
      Number.isInteger(year) &&
      timeParts.length === 3
    ) {
      const hour = Number(timeParts[0]);
      const minute = Number(timeParts[1]);
      const second = Number(timeParts[2]);
      if (
        Number.isInteger(hour) &&
        Number.isInteger(minute) &&
        Number.isInteger(second)
      ) {
        return new Date(Date.UTC(year, monthIdx, day, hour, minute, second));
      }
    }
  }
  return new Date(text);
}

export class X509Certificate {
  readonly #state: X509Lifetime;
  #publicKey: KeyObject | undefined = undefined;
  #raw: Buffer | undefined = undefined;
  #pem: string | undefined = undefined;
  constructor(buffer: Bytes) {
    this.#state = parseX509Host(buffer, this);
  }
  _x509State(): X509Lifetime {
    return this.#state;
  }
  get ca(): boolean {
    return x509IsCaHost(this.#state);
  }
  get fingerprint(): string {
    return x509FingerprintHost(this.#state, "sha1");
  }
  get fingerprint256(): string {
    return x509FingerprintHost(this.#state, "sha256");
  }
  get fingerprint512(): string {
    return x509FingerprintHost(this.#state, "sha512");
  }
  get infoAccess(): string | undefined {
    return x509InfoAccessHost(this.#state);
  }
  get issuer(): string {
    return x509IssuerHost(this.#state);
  }
  get issuerCertificate(): X509Certificate | undefined {
    return undefined;
  }
  get keyUsage(): string[] | undefined {
    const raw = x509KeyUsageHost(this.#state);
    if (raw === undefined) return undefined;
    return toStringArray(raw);
  }
  get publicKey(): KeyObject {
    if (this.#publicKey === undefined) {
      const pkeyState = x509PublicKeyHost(this.#state);
      this.#publicKey = new PublicKeyObject(keyObjectSentinel, pkeyState);
    }
    return this.#publicKey;
  }
  get raw(): Buffer {
    if (this.#raw === undefined)
      this.#raw = asBuffer(x509ToDerHost(this.#state));
    return Buffer.from(this.#raw);
  }
  get serialNumber(): string {
    return x509SerialNumberHost(this.#state);
  }
  get subject(): string {
    return x509SubjectHost(this.#state);
  }
  get subjectAltName(): string | undefined {
    return x509SubjectAltNameHost(this.#state);
  }
  get validFrom(): string {
    return x509ValidFromHost(this.#state);
  }
  get validFromDate(): Date {
    return parseAsn1TimeDate(this.validFrom);
  }
  get validTo(): string {
    return x509ValidToHost(this.#state);
  }
  get validToDate(): Date {
    return parseAsn1TimeDate(this.validTo);
  }
  checkEmail(email: string, options?: X509CheckOptions): string | undefined {
    if (typeof email !== "string")
      throw invalidArg("email", "of type string", email);
    const flags = parseX509CheckFlags(options, false);
    return x509CheckEmailHost(this.#state, email, flags);
  }
  checkHost(name: string, options?: X509CheckOptions): string | undefined {
    if (typeof name !== "string")
      throw invalidArg("name", "of type string", name);
    const flags = parseX509CheckFlags(options, true);
    return x509CheckHostHost(this.#state, name, flags);
  }
  checkIP(ip: string, _options?: X509CheckOptions): string | undefined {
    if (typeof ip !== "string") throw invalidArg("ip", "of type string", ip);
    return x509CheckIPHost(this.#state, ip, 0);
  }
  checkIssued(otherCert: X509Certificate): boolean {
    if (!(otherCert instanceof X509Certificate))
      throw invalidArg(
        "otherCert",
        "an instance of X509Certificate",
        otherCert,
      );
    return x509CheckIssuedHost(this.#state, otherCert._x509State());
  }
  checkPrivateKey(privateKey: KeyObject): boolean {
    if (!(privateKey instanceof KeyObject))
      throw invalidArg("privateKey", "an instance of KeyObject", privateKey);
    if (!(privateKey instanceof PrivateKeyObject))
      throw cryptoCodedError(
        new TypeError(
          "Invalid key object type " + privateKey.type + ", expected private.",
        ),
        "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE",
      );
    return x509CheckPrivateKeyHost(this.#state, privateKey._pkeyState());
  }
  verify(publicKey: KeyObject): boolean {
    if (!(publicKey instanceof KeyObject))
      throw invalidArg("publicKey", "an instance of KeyObject", publicKey);
    if (!(publicKey instanceof PublicKeyObject))
      throw cryptoCodedError(
        new TypeError(
          "Invalid key object type " + publicKey.type + ", expected public.",
        ),
        "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE",
      );
    return x509VerifyHost(this.#state, publicKey._pkeyState());
  }
  toString(): string {
    if (this.#pem === undefined) this.#pem = x509ToPemHost(this.#state);
    return this.#pem;
  }
  toJSON(): string {
    return this.toString();
  }
}

function spkacExportChallengeFn(spkac: Bytes, encoding?: string): Buffer {
  return asBuffer(spkacExportChallengeHost(spkac, encoding));
}

function spkacExportPublicKeyFn(spkac: Bytes, encoding?: string): Buffer {
  return asBuffer(spkacExportPublicKeyHost(spkac, encoding));
}

function spkacVerifyFn(spkac: Bytes): boolean {
  return spkacVerifyHost(spkac, undefined);
}

class CertificateInstanceImpl {
  exportChallenge(spkac: Bytes, encoding?: string): Buffer {
    return spkacExportChallengeFn(spkac, encoding);
  }
  exportPublicKey(spkac: Bytes, encoding?: string): Buffer {
    return spkacExportPublicKeyFn(spkac, encoding);
  }
  verifySpkac(spkac: Bytes): boolean {
    return spkacVerifyFn(spkac);
  }
}

function CertificateFactory(): CertificateInstanceImpl {
  return new CertificateInstanceImpl();
}
CertificateFactory.prototype = CertificateInstanceImpl.prototype;
CertificateInstanceImpl.prototype.constructor = CertificateFactory;

export const Certificate = Object.assign(CertificateFactory, {
  exportChallenge: spkacExportChallengeFn,
  exportPublicKey: spkacExportPublicKeyFn,
  verifySpkac: spkacVerifyFn,
});

// ---------------------------------------------------------------------------
// P3: WebCrypto (CryptoKey, SubtleCrypto, webcrypto / subtle)
// ---------------------------------------------------------------------------

function domNotSupported(message: string): Error {
  return makeDomException(message, "NotSupportedError", 9);
}

function domDataError(message: string): Error {
  return makeDomException(message, "DataError", 0);
}

function domInvalidAccess(message: string): Error {
  return makeDomException(message, "InvalidAccessError", 15);
}

function domOperationError(message: string): Error {
  return makeDomException(message, "OperationError", 0);
}

function domSyntaxError(message: string): Error {
  return makeDomException(message, "SyntaxError", 12);
}

function bufferSourceBytes(value: unknown, argName: string): Buffer {
  if (ArrayBuffer.isView(value)) {
    const buf = value.buffer;
    if (Reflect.get(buf, "detached") === true || value.byteLength === 0) {
      return Buffer.alloc(0);
    }
    return Buffer.from(buf, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) {
    if (Reflect.get(value, "detached") === true || value.byteLength === 0) {
      return Buffer.alloc(0);
    }
    return Buffer.from(value);
  }
  throw invalidArg(
    argName,
    "an instance of ArrayBuffer, Buffer, TypedArray, or DataView",
    value,
  );
}

function bufferToArrayBuffer(buf: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(buf.byteLength);
  if (buf.byteLength > 0) out.set(buf);
  return out.buffer;
}

const cryptoKeySentinel = Symbol("CryptoKey");

export interface CryptoKeyPair {
  readonly publicKey: CryptoKey;
  readonly privateKey: CryptoKey;
}

export class CryptoKey {
  readonly #type: "secret" | "public" | "private";
  readonly #extractable: boolean;
  readonly #algorithm: Record<string, unknown>;
  readonly #usages: readonly string[];
  readonly #keyObj: KeyObject;
  constructor(
    sentinel: unknown,
    type?: "secret" | "public" | "private",
    extractable?: boolean,
    algorithm?: Record<string, unknown>,
    usages?: readonly string[],
    keyObj?: KeyObject,
  ) {
    if (
      sentinel !== cryptoKeySentinel ||
      type === undefined ||
      extractable === undefined ||
      algorithm === undefined ||
      usages === undefined ||
      keyObj === undefined
    ) {
      throw new TypeError("Illegal constructor");
    }
    this.#type = type;
    this.#extractable = extractable;
    this.#algorithm = algorithm;
    this.#usages = Object.freeze([...usages]);
    this.#keyObj = keyObj;
  }
  get type(): "secret" | "public" | "private" {
    return this.#type;
  }
  get extractable(): boolean {
    return this.#extractable;
  }
  get algorithm(): Record<string, unknown> {
    return this.#algorithm;
  }
  get usages(): readonly string[] {
    return this.#usages;
  }
  _keyObject(): KeyObject {
    return this.#keyObj;
  }
}

function cloneKeyAlgorithm(
  alg: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const keys = Object.keys(alg);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === undefined) continue;
    const v: unknown = Reflect.get(alg, k);
    if (v instanceof Uint8Array) {
      out[k] = new Uint8Array(v);
    } else if (v !== null && typeof v === "object") {
      const nested: Record<string, unknown> = {};
      const nKeys = Object.keys(v);
      for (let j = 0; j < nKeys.length; j++) {
        const nk = nKeys[j];
        if (nk !== undefined) nested[nk] = Reflect.get(v, nk);
      }
      out[k] = nested;
    } else {
      out[k] = v;
    }
  }
  return out;
}

Object.defineProperty(CryptoKey.prototype, Symbol.for("tint.web.cloneExport"), {
  value(this: CryptoKey): readonly [string, CryptoKey] {
    return [
      "custom",
      new CryptoKey(
        cryptoKeySentinel,
        this.type,
        this.extractable,
        cloneKeyAlgorithm(this.algorithm),
        this.usages,
        this._keyObject(),
      ),
    ];
  },
  writable: false,
  enumerable: false,
  configurable: true,
});

interface NormalizedAlgorithm {
  readonly name: string;
  readonly raw: object;
}

const canonicalAlgorithms: Readonly<Record<string, string>> = {
  "sha-1": "SHA-1",
  "sha-256": "SHA-256",
  "sha-384": "SHA-384",
  "sha-512": "SHA-512",
  "aes-cbc": "AES-CBC",
  "aes-ctr": "AES-CTR",
  "aes-gcm": "AES-GCM",
  "aes-kw": "AES-KW",
  hmac: "HMAC",
  "rsassa-pkcs1-v1_5": "RSASSA-PKCS1-v1_5",
  "rsa-pss": "RSA-PSS",
  "rsa-oaep": "RSA-OAEP",
  ecdsa: "ECDSA",
  ecdh: "ECDH",
  ed25519: "Ed25519",
  ed448: "Ed448",
  x25519: "X25519",
  x448: "X448",
  pbkdf2: "PBKDF2",
  hkdf: "HKDF",
};

function asciiLowerCase(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    out +=
      code >= 0x41 && code <= 0x5a
        ? String.fromCharCode(code + 32)
        : (value[i] ?? "");
  }
  return out;
}

function normalizeWebCryptoAlgorithm(alg: unknown): NormalizedAlgorithm {
  if (typeof alg === "string") {
    const canonical = canonicalAlgorithms[asciiLowerCase(alg)];
    if (canonical === undefined)
      throw domNotSupported("Unrecognized algorithm name: " + alg);
    return { name: canonical, raw: { name: canonical } };
  }
  if ((typeof alg === "object" && alg !== null) || typeof alg === "function") {
    const rawName: unknown = Reflect.get(alg, "name");
    if (rawName === undefined)
      throw new TypeError("Algorithm name must be specified");
    const nameStr = String(rawName);
    const canonical = canonicalAlgorithms[asciiLowerCase(nameStr)];
    if (canonical === undefined)
      throw domNotSupported("Unrecognized algorithm name: " + nameStr);
    return { name: canonical, raw: alg };
  }
  throw new TypeError("Algorithm must be a string or an object");
}

function enforceUintRange(
  value: unknown,
  max: number,
  fieldName: string,
): number {
  if (value === undefined) {
    throw new TypeError(fieldName + " is required");
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new TypeError(fieldName + " must be a finite number");
  }
  const truncated = Math.trunc(num);
  if (truncated < 0 || truncated > max) {
    throw new TypeError(fieldName + " is out of range");
  }
  return truncated;
}

function webCryptoHashToOpenSSL(alg: unknown): {
  readonly canonical: string;
  readonly openssl: string;
  readonly blockBits: number;
} {
  if (alg === undefined) throw new TypeError("hash algorithm is required");
  const norm = normalizeWebCryptoAlgorithm(alg);
  if (norm.name === "SHA-1")
    return { canonical: "SHA-1", openssl: "sha1", blockBits: 512 };
  if (norm.name === "SHA-256")
    return { canonical: "SHA-256", openssl: "sha256", blockBits: 512 };
  if (norm.name === "SHA-384")
    return { canonical: "SHA-384", openssl: "sha384", blockBits: 1024 };
  if (norm.name === "SHA-512")
    return { canonical: "SHA-512", openssl: "sha512", blockBits: 1024 };
  throw domNotSupported("Unrecognized digest algorithm: " + norm.name);
}

function webCryptoCurveToOpenSSL(curve: unknown): {
  readonly canonical: string;
  readonly openssl: string;
} {
  if (curve === undefined) throw new TypeError("namedCurve is required");
  const curveStr = String(curve);
  if (curveStr === "P-256")
    return { canonical: "P-256", openssl: "prime256v1" };
  if (curveStr === "P-384") return { canonical: "P-384", openssl: "secp384r1" };
  if (curveStr === "P-521") return { canonical: "P-521", openssl: "secp521r1" };
  throw domNotSupported("Unsupported namedCurve: " + curveStr);
}

const validWebCryptoKeyUsages = new Set([
  "encrypt",
  "decrypt",
  "sign",
  "verify",
  "deriveKey",
  "deriveBits",
  "wrapKey",
  "unwrapKey",
  "encapsulateKey",
  "encapsulateBits",
  "decapsulateKey",
  "decapsulateBits",
]);

function normalizeUsages(
  usages: unknown,
  allowed: readonly string[],
  allowEmpty: boolean,
): string[] {
  if (
    usages === null ||
    (typeof usages !== "object" && typeof usages !== "function")
  ) {
    throw new TypeError("keyUsages must be an iterable");
  }
  const iterFn: unknown = Reflect.get(usages, Symbol.iterator);
  if (typeof iterFn !== "function") {
    throw new TypeError("keyUsages must be an iterable");
  }
  const iterator: unknown = Reflect.apply(iterFn, usages, []);
  if (iterator === null || typeof iterator !== "object") {
    throw new TypeError("keyUsages must be an iterable");
  }
  const nextFn: unknown = Reflect.get(iterator, "next");
  if (typeof nextFn !== "function") {
    throw new TypeError("keyUsages must be an iterable");
  }
  const items: string[] = [];
  for (;;) {
    const step: unknown = Reflect.apply(nextFn, iterator, []);
    if (step === null || typeof step !== "object") break;
    if (Reflect.get(step, "done") === true) break;
    const item = String(Reflect.get(step, "value"));
    if (!validWebCryptoKeyUsages.has(item)) {
      throw new TypeError("Invalid keyUsage: " + item);
    }
    items.push(item);
  }
  const unique: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item === undefined) continue;
    if (!allowed.includes(item))
      throw domSyntaxError("Unsupported key usage: " + item);
    if (!unique.includes(item)) unique.push(item);
  }
  if (!allowEmpty && unique.length === 0)
    throw domSyntaxError("Usages cannot be empty when creating a key");
  return unique;
}

function requireCryptoKey(
  key: unknown,
  expectedAlg: string,
  requiredUsage: string,
  expectedType?: "secret" | "public" | "private",
): CryptoKey {
  if (!(key instanceof CryptoKey))
    throw invalidArg("key", "an instance of CryptoKey", key);
  const keyAlgName = Reflect.get(key.algorithm, "name");
  if (keyAlgName !== expectedAlg)
    throw domInvalidAccess(
      "Key algorithm mismatch: expected " +
        expectedAlg +
        ", got " +
        String(keyAlgName),
    );
  if (expectedType !== undefined && key.type !== expectedType)
    throw domInvalidAccess(
      "Invalid key type: expected " + expectedType + ", got " + key.type,
    );
  if (!key.usages.includes(requiredUsage))
    throw domInvalidAccess(
      'Key does not support the "' + requiredUsage + '" operation',
    );
  return key;
}

function parsePublicExponentBytes(value: unknown): {
  readonly num: number;
  readonly bytes: Uint8Array;
} {
  if (!(value instanceof Uint8Array))
    throw new TypeError("publicExponent must be a Uint8Array");
  if (value.length === 0)
    throw domOperationError("publicExponent must be a non-empty Uint8Array");
  let start = 0;
  while (start < value.length - 1 && (value[start] ?? 0) === 0) start++;
  const trimmed = value.subarray(start);
  if (trimmed.length > 4)
    throw domOperationError("publicExponent is too large");
  let num = 0;
  for (let i = 0; i < trimmed.length; i++) {
    num = num * 256 + (trimmed[i] ?? 0);
  }
  if (num < 3 || num % 2 === 0)
    throw domOperationError("Invalid publicExponent");
  const copy = new Uint8Array(trimmed.length);
  copy.set(trimmed);
  return { num, bytes: copy };
}

function bigintToMinimalBytes(value: bigint): Uint8Array {
  let hex = value.toString(16);
  if (hex.length % 2 !== 0) hex = "0" + hex;
  const buf = Buffer.from(hex, "hex");
  const out = new Uint8Array(buf.length);
  out.set(buf);
  return out;
}

function aesCipherName(keyBytes: number, mode: string): string {
  const bits = keyBytes * 8;
  if (bits !== 128 && bits !== 192 && bits !== 256)
    throw domOperationError("Invalid AES key length: " + String(bits));
  return "aes-" + String(bits) + "-" + mode;
}

/** Increment the rightmost `counterBits` (1..128) of a 16-byte counter block in place. */
function incrementCounterBlock(block: Uint8Array, counterBits: number): void {
  let remaining = counterBits;
  let byteIdx = 15;
  while (remaining >= 8 && byteIdx >= 0) {
    const next = ((block[byteIdx] ?? 0) + 1) & 0xff;
    block[byteIdx] = next;
    if (next !== 0) return;
    byteIdx--;
    remaining -= 8;
  }
  if (remaining > 0 && byteIdx >= 0) {
    const mask = (1 << remaining) - 1;
    const cur = block[byteIdx] ?? 0;
    const low = ((cur & mask) + 1) & mask;
    block[byteIdx] = (cur & ~mask) | low;
  }
}

function aesCtrCrypt(
  keyBytes: Buffer,
  counterInit: Buffer,
  counterBits: number,
  input: Buffer,
): Buffer {
  if (counterInit.length !== 16)
    throw domOperationError("AES-CTR counter must be 16 bytes");
  if (
    typeof counterBits !== "number" ||
    !Number.isInteger(counterBits) ||
    counterBits < 1 ||
    counterBits > 128
  )
    throw domOperationError("AES-CTR length must be between 1 and 128");
  if (input.length === 0) return Buffer.alloc(0);
  const blockCount = Math.ceil(input.length / 16);
  if (counterBits < 32 && blockCount > Math.pow(2, counterBits))
    throw domOperationError("AES-CTR counter overflow");
  const counterBlocks = Buffer.alloc(blockCount * 16);
  const ctr = new Uint8Array(16);
  ctr.set(counterInit);
  for (let i = 0; i < blockCount; i++) {
    counterBlocks.set(ctr, i * 16);
    incrementCounterBlock(ctr, counterBits);
  }
  const ecb = createCipheriv(
    aesCipherName(keyBytes.length, "ecb"),
    keyBytes,
    null,
  );
  ecb.setAutoPadding(false);
  const keystream = Buffer.concat([
    asBuffer(ecb.update(counterBlocks)),
    asBuffer(ecb.final()),
  ]);
  const out = Buffer.alloc(input.length);
  for (let i = 0; i < input.length; i++) {
    out[i] = (input[i] ?? 0) ^ (keystream[i] ?? 0);
  }
  return out;
}

function aesEcbBlock(
  keyBytes: Buffer,
  block: Buffer,
  encrypt: boolean,
): Buffer {
  const alg = aesCipherName(keyBytes.length, "ecb");
  const c = encrypt
    ? createCipheriv(alg, keyBytes, null)
    : createDecipheriv(alg, keyBytes, null);
  c.setAutoPadding(false);
  return Buffer.concat([asBuffer(c.update(block)), asBuffer(c.final())]);
}

function xorCounter64(buf: Uint8Array, t: number): void {
  let val = t;
  for (let idx = 7; idx >= 0 && val > 0; idx--) {
    buf[idx] = (buf[idx] ?? 0) ^ (val & 0xff);
    val = Math.floor(val / 256);
  }
}

/** RFC 3394 AES Key Wrap. */
function aesKwWrap(keyBytes: Buffer, plaintext: Buffer): Buffer {
  if (plaintext.length < 16 || plaintext.length % 8 !== 0)
    throw domOperationError(
      "AES-KW plaintext length must be a multiple of 8 bytes (>= 16)",
    );
  const n = plaintext.length / 8;
  const a = new Uint8Array(8);
  a.fill(0xa6);
  const r: Uint8Array[] = [];
  for (let i = 0; i < n; i++) {
    const chunk = new Uint8Array(8);
    chunk.set(plaintext.subarray(i * 8, (i + 1) * 8));
    r.push(chunk);
  }
  const blockIn = Buffer.alloc(16);
  for (let j = 0; j < 6; j++) {
    for (let i = 0; i < n; i++) {
      const ri = r[i];
      if (ri === undefined) throw domOperationError("AES-KW wrap invariant");
      blockIn.set(a, 0);
      blockIn.set(ri, 8);
      const b = aesEcbBlock(keyBytes, blockIn, true);
      a.set(b.subarray(0, 8));
      xorCounter64(a, n * j + i + 1);
      ri.set(b.subarray(8, 16));
    }
  }
  const out = Buffer.alloc((n + 1) * 8);
  out.set(a, 0);
  for (let i = 0; i < n; i++) {
    const ri = r[i];
    if (ri !== undefined) out.set(ri, (i + 1) * 8);
  }
  return out;
}

/** RFC 3394 AES Key Unwrap. */
function aesKwUnwrap(keyBytes: Buffer, ciphertext: Buffer): Buffer {
  if (ciphertext.length < 24 || ciphertext.length % 8 !== 0)
    throw domOperationError(
      "AES-KW ciphertext length must be a multiple of 8 bytes (>= 24)",
    );
  const n = ciphertext.length / 8 - 1;
  const a = new Uint8Array(8);
  a.set(ciphertext.subarray(0, 8));
  const r: Uint8Array[] = [];
  for (let i = 0; i < n; i++) {
    const chunk = new Uint8Array(8);
    chunk.set(ciphertext.subarray((i + 1) * 8, (i + 2) * 8));
    r.push(chunk);
  }
  const blockIn = Buffer.alloc(16);
  for (let j = 5; j >= 0; j--) {
    for (let i = n - 1; i >= 0; i--) {
      const ri = r[i];
      if (ri === undefined) throw domOperationError("AES-KW unwrap invariant");
      xorCounter64(a, n * j + i + 1);
      blockIn.set(a, 0);
      blockIn.set(ri, 8);
      const b = aesEcbBlock(keyBytes, blockIn, false);
      a.set(b.subarray(0, 8));
      ri.set(b.subarray(8, 16));
    }
  }
  let diff = 0;
  for (let i = 0; i < 8; i++) diff |= (a[i] ?? 0) ^ 0xa6;
  if (diff !== 0) throw domOperationError("AES-KW integrity check failed");
  const out = Buffer.alloc(n * 8);
  for (let i = 0; i < n; i++) {
    const ri = r[i];
    if (ri !== undefined) out.set(ri, i * 8);
  }
  return out;
}

function jwkAlgForKey(key: CryptoKey): string | undefined {
  const algName = Reflect.get(key.algorithm, "name");
  if (algName === "AES-CBC") {
    const len = Reflect.get(key.algorithm, "length");
    if (len === 128) return "A128CBC";
    if (len === 192) return "A192CBC";
    if (len === 256) return "A256CBC";
  } else if (algName === "AES-CTR") {
    const len = Reflect.get(key.algorithm, "length");
    if (len === 128) return "A128CTR";
    if (len === 192) return "A192CTR";
    if (len === 256) return "A256CTR";
  } else if (algName === "AES-GCM") {
    const len = Reflect.get(key.algorithm, "length");
    if (len === 128) return "A128GCM";
    if (len === 192) return "A192GCM";
    if (len === 256) return "A256GCM";
  } else if (algName === "AES-KW") {
    const len = Reflect.get(key.algorithm, "length");
    if (len === 128) return "A128KW";
    if (len === 192) return "A192KW";
    if (len === 256) return "A256KW";
  } else if (algName === "HMAC") {
    const hashObj = Reflect.get(key.algorithm, "hash");
    const hName =
      typeof hashObj === "object" && hashObj !== null
        ? Reflect.get(hashObj, "name")
        : undefined;
    if (hName === "SHA-1") return "HS1";
    if (hName === "SHA-256") return "HS256";
    if (hName === "SHA-384") return "HS384";
    if (hName === "SHA-512") return "HS512";
  } else if (algName === "RSASSA-PKCS1-v1_5") {
    const hashObj = Reflect.get(key.algorithm, "hash");
    const hName =
      typeof hashObj === "object" && hashObj !== null
        ? Reflect.get(hashObj, "name")
        : undefined;
    if (hName === "SHA-1") return "RS1";
    if (hName === "SHA-256") return "RS256";
    if (hName === "SHA-384") return "RS384";
    if (hName === "SHA-512") return "RS512";
  } else if (algName === "RSA-PSS") {
    const hashObj = Reflect.get(key.algorithm, "hash");
    const hName =
      typeof hashObj === "object" && hashObj !== null
        ? Reflect.get(hashObj, "name")
        : undefined;
    if (hName === "SHA-1") return "PS1";
    if (hName === "SHA-256") return "PS256";
    if (hName === "SHA-384") return "PS384";
    if (hName === "SHA-512") return "PS512";
  } else if (algName === "RSA-OAEP") {
    const hashObj = Reflect.get(key.algorithm, "hash");
    const hName =
      typeof hashObj === "object" && hashObj !== null
        ? Reflect.get(hashObj, "name")
        : undefined;
    if (hName === "SHA-1") return "RSA-OAEP";
    if (hName === "SHA-256") return "RSA-OAEP-256";
    if (hName === "SHA-384") return "RSA-OAEP-384";
    if (hName === "SHA-512") return "RSA-OAEP-512";
  } else if (algName === "Ed25519" || algName === "Ed448") {
    return algName;
  }
  return undefined;
}

function validateJwkMetadata(
  jwk: object,
  extractable: boolean,
  usages: readonly string[],
  expectedUse: "enc" | "sig" | undefined,
): void {
  const ext = Reflect.get(jwk, "ext");
  if (ext === false && extractable)
    throw domDataError("JWK is not extractable");
  const keyOps = Reflect.get(jwk, "key_ops");
  if (keyOps !== undefined) {
    if (!Array.isArray(keyOps)) throw domDataError("Invalid JWK key_ops");
    const seenOps = new Set<unknown>();
    for (const op of keyOps) {
      if (seenOps.has(op)) throw domDataError("Duplicate JWK key_ops entry");
      seenOps.add(op);
    }
    for (const u of usages) {
      if (!keyOps.includes(u))
        throw domDataError('JWK key_ops does not include "' + u + '"');
    }
  }
  const use = Reflect.get(jwk, "use");
  if (
    expectedUse !== undefined &&
    typeof use === "string" &&
    use !== expectedUse &&
    usages.length > 0
  ) {
    throw domDataError('JWK "use" mismatch');
  }
}

function generateKeyPairPromise(
  type: string,
  options: KeyPairOptions,
): Promise<{ readonly publicKey: KeyObject; readonly privateKey: KeyObject }> {
  return new Promise((resolve, reject) => {
    generateKeyPair(type, options, (err, pub, priv) => {
      if (err !== null) {
        reject(domOperationError(err.message));
        return;
      }
      if (!(pub instanceof KeyObject) || !(priv instanceof KeyObject)) {
        reject(domOperationError("Failed to generate key pair"));
        return;
      }
      resolve({ publicKey: pub, privateKey: priv });
    });
  });
}

function pbkdf2Promise(
  password: Buffer,
  salt: Buffer,
  iterations: number,
  keylen: number,
  digest: string,
): Promise<Buffer> {
  return Promise.resolve().then(() => {
    try {
      return pbkdf2Sync(password, salt, iterations, keylen, digest);
    } catch (err) {
      throw domOperationError(errorValue(err).message);
    }
  });
}

function hkdfPromise(
  digest: string,
  ikm: Buffer,
  salt: Buffer,
  info: Buffer,
  keylen: number,
): Promise<ArrayBuffer> {
  return Promise.resolve().then(() => {
    try {
      return hkdfSync(digest, ikm, salt, info, keylen);
    } catch (err) {
      throw domOperationError(errorValue(err).message);
    }
  });
}

function secretKeyBytes(key: CryptoKey): Buffer {
  const keyObj = key._keyObject();
  if (!(keyObj instanceof SecretKeyObject))
    throw domInvalidAccess("Expected a secret key");
  return keyObj._secretBytes();
}

function promiseTry<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return Promise.resolve(fn());
  } catch (err) {
    return Promise.reject(err);
  }
}

function importAesWebKey(
  name: string,
  format: string,
  keyData: unknown,
  ext: boolean,
  keyUsages: string[],
): CryptoKey {
  const allowed =
    name === "AES-KW"
      ? ["wrapKey", "unwrapKey"]
      : ["encrypt", "decrypt", "wrapKey", "unwrapKey"];
  const usages = normalizeUsages(keyUsages, allowed, false);
  let raw: Buffer;
  if (format === "raw") {
    raw = bufferSourceBytes(keyData, "keyData");
  } else if (format === "jwk") {
    if (typeof keyData !== "object" || keyData === null)
      throw domDataError("JWK must be an object");
    const jwk: object = keyData;
    if (Reflect.get(jwk, "kty") !== "oct")
      throw domDataError('AES JWK "kty" must be "oct"');
    const k = Reflect.get(jwk, "k");
    if (typeof k !== "string") throw domDataError('Missing JWK "k"');
    validateJwkMetadata(jwk, ext, usages, "enc");
    raw = Buffer.from(k, "base64url");
  } else {
    throw domNotSupported("Unsupported format for " + name + ": " + format);
  }
  const bitLen = raw.length * 8;
  if (bitLen !== 128 && bitLen !== 192 && bitLen !== 256)
    throw domDataError("AES key length must be 128, 192, or 256 bits");
  return new CryptoKey(
    cryptoKeySentinel,
    "secret",
    ext,
    { name, length: bitLen },
    usages,
    createSecretKey(raw),
  );
}

function importHmacWebKey(
  norm: NormalizedAlgorithm,
  format: string,
  keyData: unknown,
  ext: boolean,
  keyUsages: string[],
): CryptoKey {
  const usages = normalizeUsages(keyUsages, ["sign", "verify"], false);
  const h = webCryptoHashToOpenSSL(Reflect.get(norm.raw, "hash"));
  let raw: Buffer;
  if (format === "raw") {
    raw = bufferSourceBytes(keyData, "keyData");
  } else if (format === "jwk") {
    if (typeof keyData !== "object" || keyData === null)
      throw domDataError("JWK must be an object");
    const jwk: object = keyData;
    if (Reflect.get(jwk, "kty") !== "oct")
      throw domDataError('HMAC JWK "kty" must be "oct"');
    const k = Reflect.get(jwk, "k");
    if (typeof k !== "string") throw domDataError('Missing JWK "k"');
    validateJwkMetadata(jwk, ext, usages, "sig");
    raw = Buffer.from(k, "base64url");
  } else {
    throw domNotSupported("Unsupported format for HMAC: " + format);
  }
  if (raw.length === 0) throw domDataError("HMAC key must not be empty");
  const rawLen = Reflect.get(norm.raw, "length");
  let bitLen = raw.length * 8;
  if (rawLen !== undefined) {
    if (
      typeof rawLen !== "number" ||
      !Number.isInteger(rawLen) ||
      rawLen > bitLen ||
      rawLen <= bitLen - 8
    )
      throw domDataError("Invalid HMAC length parameter");
    bitLen = rawLen;
  }
  return new CryptoKey(
    cryptoKeySentinel,
    "secret",
    ext,
    { name: "HMAC", hash: { name: h.canonical }, length: bitLen },
    usages,
    createSecretKey(raw),
  );
}

function importRsaWebKey(
  name: string,
  norm: NormalizedAlgorithm,
  format: string,
  keyData: unknown,
  ext: boolean,
  keyUsages: string[],
): CryptoKey {
  const isOaep = name === "RSA-OAEP";
  const h = webCryptoHashToOpenSSL(Reflect.get(norm.raw, "hash"));
  let keyObj: KeyObject;
  let keyType: "public" | "private";
  if (format === "spki") {
    const der = bufferSourceBytes(keyData, "keyData");
    try {
      keyObj = createPublicKey({ key: der, format: "der", type: "spki" });
    } catch (err) {
      throw domDataError(errorValue(err).message);
    }
    keyType = "public";
  } else if (format === "pkcs8") {
    const der = bufferSourceBytes(keyData, "keyData");
    try {
      keyObj = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
    } catch (err) {
      throw domDataError(errorValue(err).message);
    }
    keyType = "private";
  } else if (format === "jwk") {
    if (typeof keyData !== "object" || keyData === null)
      throw domDataError("JWK must be an object");
    const jwk: object = keyData;
    if (Reflect.get(jwk, "kty") !== "RSA")
      throw domDataError('RSA JWK "kty" must be "RSA"');
    const isPriv = Reflect.get(jwk, "d") !== undefined;
    keyType = isPriv ? "private" : "public";
    const allowedForType = isOaep
      ? isPriv
        ? ["decrypt", "unwrapKey"]
        : ["encrypt", "wrapKey"]
      : isPriv
        ? ["sign"]
        : ["verify"];
    const checkedUsages = normalizeUsages(keyUsages, allowedForType, !isPriv);
    validateJwkMetadata(jwk, ext, checkedUsages, isOaep ? "enc" : "sig");
    try {
      const state = importJwkToPKey(jwk, isPriv);
      keyObj = isPriv
        ? new PrivateKeyObject(keyObjectSentinel, state)
        : new PublicKeyObject(keyObjectSentinel, state);
    } catch (err) {
      throw domDataError(errorValue(err).message);
    }
  } else {
    throw domNotSupported("Unsupported format for " + name + ": " + format);
  }
  if (
    keyObj.asymmetricKeyType !== "rsa" &&
    keyObj.asymmetricKeyType !== "rsa-pss"
  )
    throw domDataError("Key is not an RSA key");
  const allowed = isOaep
    ? keyType === "private"
      ? ["decrypt", "unwrapKey"]
      : ["encrypt", "wrapKey"]
    : keyType === "private"
      ? ["sign"]
      : ["verify"];
  const usages = normalizeUsages(keyUsages, allowed, keyType === "public");
  const details = keyObj.asymmetricKeyDetails;
  const modLen = details === undefined ? undefined : details.modulusLength;
  const pubExp =
    details === undefined || details.publicExponent === undefined
      ? new Uint8Array([1, 0, 1])
      : bigintToMinimalBytes(details.publicExponent);
  return new CryptoKey(
    cryptoKeySentinel,
    keyType,
    ext,
    {
      name,
      modulusLength: modLen,
      publicExponent: pubExp,
      hash: { name: h.canonical },
    },
    usages,
    keyObj,
  );
}

function importEcWebKey(
  name: string,
  norm: NormalizedAlgorithm,
  format: string,
  keyData: unknown,
  ext: boolean,
  keyUsages: string[],
): CryptoKey {
  const isEcdsa = name === "ECDSA";
  const curve = webCryptoCurveToOpenSSL(Reflect.get(norm.raw, "namedCurve"));
  let keyObj: KeyObject;
  let keyType: "public" | "private";
  if (format === "raw") {
    const raw = bufferSourceBytes(keyData, "keyData");
    try {
      const pkeyState = importEcRawPublicKeyHost(curve.openssl, raw);
      keyObj = new PublicKeyObject(keyObjectSentinel, pkeyState);
    } catch (err) {
      throw domDataError(errorValue(err).message);
    }
    keyType = "public";
  } else if (format === "spki") {
    const der = bufferSourceBytes(keyData, "keyData");
    try {
      keyObj = createPublicKey({ key: der, format: "der", type: "spki" });
    } catch (err) {
      throw domDataError(errorValue(err).message);
    }
    keyType = "public";
  } else if (format === "pkcs8") {
    const der = bufferSourceBytes(keyData, "keyData");
    try {
      keyObj = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
    } catch (err) {
      throw domDataError(errorValue(err).message);
    }
    keyType = "private";
  } else if (format === "jwk") {
    if (typeof keyData !== "object" || keyData === null)
      throw domDataError("JWK must be an object");
    const jwk: object = keyData;
    if (Reflect.get(jwk, "kty") !== "EC")
      throw domDataError('EC JWK "kty" must be "EC"');
    if (Reflect.get(jwk, "crv") !== curve.canonical)
      throw domDataError("EC JWK curve mismatch");
    const isPriv = Reflect.get(jwk, "d") !== undefined;
    keyType = isPriv ? "private" : "public";
    const allowedForType = isEcdsa
      ? isPriv
        ? ["sign"]
        : ["verify"]
      : isPriv
        ? ["deriveKey", "deriveBits"]
        : [];
    const checkedUsages = normalizeUsages(keyUsages, allowedForType, !isPriv);
    validateJwkMetadata(jwk, ext, checkedUsages, isEcdsa ? "sig" : "enc");
    try {
      const state = importJwkToPKey(jwk, isPriv);
      keyObj = isPriv
        ? new PrivateKeyObject(keyObjectSentinel, state)
        : new PublicKeyObject(keyObjectSentinel, state);
    } catch (err) {
      throw domDataError(errorValue(err).message);
    }
  } else {
    throw domNotSupported("Unsupported format for " + name + ": " + format);
  }
  if (keyObj.asymmetricKeyType !== "ec")
    throw domDataError("Key is not an EC key");
  const keyCurve =
    keyObj.asymmetricKeyDetails === undefined
      ? undefined
      : keyObj.asymmetricKeyDetails.namedCurve;
  if (keyCurve !== undefined && keyCurve !== curve.openssl)
    throw domDataError("EC key namedCurve mismatch");
  if (format === "spki" && keyObj instanceof PublicKeyObject) {
    // Normalize compressed EC SPKI points to canonical uncompressed form so
    // subsequent SPKI exports match uncompressed SEC1 encoding.
    try {
      const uncompressedRaw = asBuffer(
        exportEcRawPublicKeyHost(keyObj._pkeyState()),
      );
      const pkeyState = importEcRawPublicKeyHost(
        curve.openssl,
        uncompressedRaw,
      );
      keyObj = new PublicKeyObject(keyObjectSentinel, pkeyState);
    } catch {
      /* Preserve original key object if raw re-import is unavailable. */
    }
  }
  const allowed = isEcdsa
    ? keyType === "private"
      ? ["sign"]
      : ["verify"]
    : keyType === "private"
      ? ["deriveKey", "deriveBits"]
      : [];
  const usages = normalizeUsages(keyUsages, allowed, keyType === "public");
  return new CryptoKey(
    cryptoKeySentinel,
    keyType,
    ext,
    { name, namedCurve: curve.canonical },
    usages,
    keyObj,
  );
}

function importOkpWebKey(
  name: string,
  format: string,
  keyData: unknown,
  ext: boolean,
  keyUsages: string[],
): CryptoKey {
  const isSign = name === "Ed25519" || name === "Ed448";
  const expectedKeyType = name.toLowerCase();
  let keyObj: KeyObject;
  let keyType: "public" | "private";
  if (format === "raw") {
    const raw = bufferSourceBytes(keyData, "keyData");
    try {
      const pkeyState = importOkpRawPublicKeyHost(name, raw);
      keyObj = new PublicKeyObject(keyObjectSentinel, pkeyState);
    } catch (err) {
      throw domDataError(errorValue(err).message);
    }
    keyType = "public";
  } else if (format === "spki") {
    const der = bufferSourceBytes(keyData, "keyData");
    try {
      keyObj = createPublicKey({ key: der, format: "der", type: "spki" });
    } catch (err) {
      throw domDataError(errorValue(err).message);
    }
    keyType = "public";
  } else if (format === "pkcs8") {
    const der = bufferSourceBytes(keyData, "keyData");
    try {
      keyObj = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
    } catch (err) {
      throw domDataError(errorValue(err).message);
    }
    keyType = "private";
  } else if (format === "jwk") {
    if (typeof keyData !== "object" || keyData === null)
      throw domDataError("JWK must be an object");
    const jwk: object = keyData;
    if (Reflect.get(jwk, "kty") !== "OKP")
      throw domDataError('OKP JWK "kty" must be "OKP"');
    if (Reflect.get(jwk, "crv") !== name)
      throw domDataError("OKP JWK curve mismatch");
    const algVal = Reflect.get(jwk, "alg");
    if (algVal !== undefined) {
      if (isSign) {
        if (algVal !== "EdDSA" && algVal !== name) {
          throw domDataError("Invalid OKP JWK alg");
        }
      } else {
        throw domDataError("Invalid OKP JWK alg");
      }
    }
    const xVal = Reflect.get(jwk, "x");
    if (typeof xVal !== "string") {
      throw domDataError('Missing OKP JWK "x"');
    }
    const isPriv = Reflect.get(jwk, "d") !== undefined;
    keyType = isPriv ? "private" : "public";
    const allowedForType = isSign
      ? isPriv
        ? ["sign"]
        : ["verify"]
      : isPriv
        ? ["deriveKey", "deriveBits"]
        : [];
    const checkedUsages = normalizeUsages(keyUsages, allowedForType, !isPriv);
    validateJwkMetadata(jwk, ext, checkedUsages, isSign ? "sig" : undefined);
    try {
      const state = importJwkToPKey(jwk, isPriv);
      if (isPriv) {
        const derivedPub = derivePublicKeyHost(state, undefined);
        const derivedRaw = asBuffer(exportOkpRawPublicKeyHost(derivedPub));
        const expectedRaw = Buffer.from(xVal, "base64url");
        if (
          derivedRaw.length !== expectedRaw.length ||
          !derivedRaw.equals(expectedRaw)
        ) {
          throw domDataError("OKP JWK public/private key mismatch");
        }
      }
      keyObj = isPriv
        ? new PrivateKeyObject(keyObjectSentinel, state)
        : new PublicKeyObject(keyObjectSentinel, state);
    } catch (err) {
      throw domDataError(errorValue(err).message);
    }
  } else {
    throw domNotSupported("Unsupported format for " + name + ": " + format);
  }
  if (keyObj.asymmetricKeyType !== expectedKeyType)
    throw domDataError("Key type mismatch: expected " + expectedKeyType);
  const allowed = isSign
    ? keyType === "private"
      ? ["sign"]
      : ["verify"]
    : keyType === "private"
      ? ["deriveKey", "deriveBits"]
      : [];
  const usages = normalizeUsages(keyUsages, allowed, keyType === "public");
  return new CryptoKey(
    cryptoKeySentinel,
    keyType,
    ext,
    { name },
    usages,
    keyObj,
  );
}

function subtleEncryptSync(
  algorithm: unknown,
  key: CryptoKey,
  data: unknown,
): ArrayBuffer {
  const norm = normalizeWebCryptoAlgorithm(algorithm);
  const name = norm.name;
  const input = bufferSourceBytes(data, "data");
  if (name === "AES-CBC") {
    const k = requireCryptoKey(key, "AES-CBC", "encrypt", "secret");
    const iv = bufferSourceBytes(Reflect.get(norm.raw, "iv"), "algorithm.iv");
    if (iv.length !== 16)
      throw domOperationError("AES-CBC iv must be 16 bytes");
    const rawKey = secretKeyBytes(k);
    const cipher = createCipheriv(
      aesCipherName(rawKey.length, "cbc"),
      rawKey,
      iv,
    );
    const out = Buffer.concat([
      asBuffer(cipher.update(input)),
      asBuffer(cipher.final()),
    ]);
    return bufferToArrayBuffer(out);
  }
  if (name === "AES-CTR") {
    const k = requireCryptoKey(key, "AES-CTR", "encrypt", "secret");
    const counter = bufferSourceBytes(
      Reflect.get(norm.raw, "counter"),
      "algorithm.counter",
    );
    const counterBits = Reflect.get(norm.raw, "length");
    if (typeof counterBits !== "number")
      throw domOperationError("AES-CTR length must be a number");
    const out = aesCtrCrypt(secretKeyBytes(k), counter, counterBits, input);
    return bufferToArrayBuffer(out);
  }
  if (name === "AES-GCM") {
    const k = requireCryptoKey(key, "AES-GCM", "encrypt", "secret");
    const iv = bufferSourceBytes(Reflect.get(norm.raw, "iv"), "algorithm.iv");
    if (iv.length === 0)
      throw domOperationError("AES-GCM iv must not be empty");
    const rawTagBits = Reflect.get(norm.raw, "tagLength");
    const tagBits = rawTagBits === undefined ? 128 : rawTagBits;
    if (
      tagBits !== 32 &&
      tagBits !== 64 &&
      tagBits !== 96 &&
      tagBits !== 104 &&
      tagBits !== 112 &&
      tagBits !== 120 &&
      tagBits !== 128
    )
      throw domOperationError("Invalid AES-GCM tagLength: " + String(tagBits));
    const tagBytes = tagBits / 8;
    const rawKey = secretKeyBytes(k);
    const cipher = createCipheriv(
      aesCipherName(rawKey.length, "gcm"),
      rawKey,
      iv,
      { authTagLength: tagBytes },
    );
    const aadVal = Reflect.get(norm.raw, "additionalData");
    if (aadVal !== undefined) {
      cipher.setAAD(bufferSourceBytes(aadVal, "algorithm.additionalData"));
    }
    const ct = Buffer.concat([
      asBuffer(cipher.update(input)),
      asBuffer(cipher.final()),
    ]);
    const tag = cipher.getAuthTag();
    return bufferToArrayBuffer(Buffer.concat([ct, tag]));
  }
  if (name === "RSA-OAEP") {
    const k = requireCryptoKey(key, "RSA-OAEP", "encrypt", "public");
    const h = webCryptoHashToOpenSSL(Reflect.get(k.algorithm, "hash"));
    const labelVal = Reflect.get(norm.raw, "label");
    const label =
      labelVal === undefined
        ? undefined
        : bufferSourceBytes(labelVal, "algorithm.label");
    try {
      const keyInput: KeyInputObject =
        label !== undefined
          ? {
              key: k._keyObject(),
              padding: 4,
              oaepHash: h.openssl,
              oaepLabel: label,
            }
          : {
              key: k._keyObject(),
              padding: 4,
              oaepHash: h.openssl,
            };
      const out = publicEncrypt(keyInput, input);
      return bufferToArrayBuffer(out);
    } catch (err) {
      throw domOperationError(errorValue(err).message);
    }
  }
  throw domNotSupported("encrypt is not supported for " + name);
}

function subtleDecryptSync(
  algorithm: unknown,
  key: CryptoKey,
  data: unknown,
): ArrayBuffer {
  const norm = normalizeWebCryptoAlgorithm(algorithm);
  const name = norm.name;
  const input = bufferSourceBytes(data, "data");
  if (name === "AES-CBC") {
    const k = requireCryptoKey(key, "AES-CBC", "decrypt", "secret");
    const iv = bufferSourceBytes(Reflect.get(norm.raw, "iv"), "algorithm.iv");
    if (iv.length !== 16)
      throw domOperationError("AES-CBC iv must be 16 bytes");
    const rawKey = secretKeyBytes(k);
    try {
      const decipher = createDecipheriv(
        aesCipherName(rawKey.length, "cbc"),
        rawKey,
        iv,
      );
      const out = Buffer.concat([
        asBuffer(decipher.update(input)),
        asBuffer(decipher.final()),
      ]);
      return bufferToArrayBuffer(out);
    } catch (err) {
      throw domOperationError(errorValue(err).message);
    }
  }
  if (name === "AES-CTR") {
    const k = requireCryptoKey(key, "AES-CTR", "decrypt", "secret");
    const counter = bufferSourceBytes(
      Reflect.get(norm.raw, "counter"),
      "algorithm.counter",
    );
    const counterBits = Reflect.get(norm.raw, "length");
    if (typeof counterBits !== "number")
      throw domOperationError("AES-CTR length must be a number");
    const out = aesCtrCrypt(secretKeyBytes(k), counter, counterBits, input);
    return bufferToArrayBuffer(out);
  }
  if (name === "AES-GCM") {
    const k = requireCryptoKey(key, "AES-GCM", "decrypt", "secret");
    const iv = bufferSourceBytes(Reflect.get(norm.raw, "iv"), "algorithm.iv");
    if (iv.length === 0)
      throw domOperationError("AES-GCM iv must not be empty");
    const rawTagBits = Reflect.get(norm.raw, "tagLength");
    const tagBits = rawTagBits === undefined ? 128 : rawTagBits;
    if (
      tagBits !== 32 &&
      tagBits !== 64 &&
      tagBits !== 96 &&
      tagBits !== 104 &&
      tagBits !== 112 &&
      tagBits !== 120 &&
      tagBits !== 128
    )
      throw domOperationError("Invalid AES-GCM tagLength: " + String(tagBits));
    const tagBytes = tagBits / 8;
    if (input.length < tagBytes)
      throw domOperationError("Ciphertext is shorter than auth tag length");
    const ct = input.subarray(0, input.length - tagBytes);
    const tag = input.subarray(input.length - tagBytes);
    const rawKey = secretKeyBytes(k);
    try {
      const decipher = createDecipheriv(
        aesCipherName(rawKey.length, "gcm"),
        rawKey,
        iv,
        { authTagLength: tagBytes },
      );
      decipher.setAuthTag(tag);
      const aadVal = Reflect.get(norm.raw, "additionalData");
      if (aadVal !== undefined) {
        decipher.setAAD(bufferSourceBytes(aadVal, "algorithm.additionalData"));
      }
      const out = Buffer.concat([
        asBuffer(decipher.update(ct)),
        asBuffer(decipher.final()),
      ]);
      return bufferToArrayBuffer(out);
    } catch (err) {
      throw domOperationError(errorValue(err).message);
    }
  }
  if (name === "RSA-OAEP") {
    const k = requireCryptoKey(key, "RSA-OAEP", "decrypt", "private");
    const h = webCryptoHashToOpenSSL(Reflect.get(k.algorithm, "hash"));
    const labelVal = Reflect.get(norm.raw, "label");
    const label =
      labelVal === undefined
        ? undefined
        : bufferSourceBytes(labelVal, "algorithm.label");
    try {
      const keyInput: KeyInputObject =
        label !== undefined
          ? {
              key: k._keyObject(),
              padding: 4,
              oaepHash: h.openssl,
              oaepLabel: label,
            }
          : {
              key: k._keyObject(),
              padding: 4,
              oaepHash: h.openssl,
            };
      const out = privateDecrypt(keyInput, input);
      return bufferToArrayBuffer(out);
    } catch (err) {
      throw domOperationError(errorValue(err).message);
    }
  }
  throw domNotSupported("decrypt is not supported for " + name);
}

function subtleSignSync(
  algorithm: unknown,
  key: CryptoKey,
  data: unknown,
): ArrayBuffer {
  const norm = normalizeWebCryptoAlgorithm(algorithm);
  const name = norm.name;
  const input = bufferSourceBytes(data, "data");
  if (name === "HMAC") {
    const k = requireCryptoKey(key, "HMAC", "sign", "secret");
    const h = webCryptoHashToOpenSSL(Reflect.get(k.algorithm, "hash"));
    const mac = createHmac(h.openssl, secretKeyBytes(k)).update(input).digest();
    if (!Buffer.isBuffer(mac)) throw domOperationError("HMAC sign failed");
    return bufferToArrayBuffer(mac);
  }
  if (name === "RSASSA-PKCS1-v1_5") {
    const k = requireCryptoKey(key, "RSASSA-PKCS1-v1_5", "sign", "private");
    const h = webCryptoHashToOpenSSL(Reflect.get(k.algorithm, "hash"));
    const sig = sign(h.openssl, input, { key: k._keyObject(), padding: 1 });
    if (!Buffer.isBuffer(sig)) throw domOperationError("RSA sign failed");
    return bufferToArrayBuffer(sig);
  }
  if (name === "RSA-PSS") {
    const k = requireCryptoKey(key, "RSA-PSS", "sign", "private");
    const h = webCryptoHashToOpenSSL(Reflect.get(k.algorithm, "hash"));
    const saltLength = Reflect.get(norm.raw, "saltLength");
    if (
      typeof saltLength !== "number" ||
      !Number.isInteger(saltLength) ||
      saltLength < 0
    )
      throw domOperationError("Invalid RSA-PSS saltLength");
    const sig = sign(h.openssl, input, {
      key: k._keyObject(),
      padding: 6,
      saltLength,
    });
    if (!Buffer.isBuffer(sig)) throw domOperationError("RSA-PSS sign failed");
    return bufferToArrayBuffer(sig);
  }
  if (name === "ECDSA") {
    const k = requireCryptoKey(key, "ECDSA", "sign", "private");
    const h = webCryptoHashToOpenSSL(Reflect.get(norm.raw, "hash"));
    const sig = sign(h.openssl, input, {
      key: k._keyObject(),
      dsaEncoding: "ieee-p1363",
    });
    if (!Buffer.isBuffer(sig)) throw domOperationError("ECDSA sign failed");
    return bufferToArrayBuffer(sig);
  }
  if (name === "Ed25519" || name === "Ed448") {
    const k = requireCryptoKey(key, name, "sign", "private");
    const sig = sign(null, input, k._keyObject());
    if (!Buffer.isBuffer(sig)) throw domOperationError(name + " sign failed");
    return bufferToArrayBuffer(sig);
  }
  throw domNotSupported("sign is not supported for " + name);
}

function subtleVerifySync(
  algorithm: unknown,
  key: CryptoKey,
  signature: unknown,
  data: unknown,
): boolean {
  const norm = normalizeWebCryptoAlgorithm(algorithm);
  const name = norm.name;
  const sig = bufferSourceBytes(signature, "signature");
  const input = bufferSourceBytes(data, "data");
  if (name === "HMAC") {
    const k = requireCryptoKey(key, "HMAC", "verify", "secret");
    const h = webCryptoHashToOpenSSL(Reflect.get(k.algorithm, "hash"));
    const expected = createHmac(h.openssl, secretKeyBytes(k))
      .update(input)
      .digest();
    if (!Buffer.isBuffer(expected) || expected.length !== sig.length)
      return false;
    return timingSafeEqual(expected, sig);
  }
  if (name === "RSASSA-PKCS1-v1_5") {
    const k = requireCryptoKey(key, "RSASSA-PKCS1-v1_5", "verify", "public");
    const h = webCryptoHashToOpenSSL(Reflect.get(k.algorithm, "hash"));
    return (
      verify(h.openssl, input, { key: k._keyObject(), padding: 1 }, sig) ===
      true
    );
  }
  if (name === "RSA-PSS") {
    const k = requireCryptoKey(key, "RSA-PSS", "verify", "public");
    const h = webCryptoHashToOpenSSL(Reflect.get(k.algorithm, "hash"));
    const saltLength = Reflect.get(norm.raw, "saltLength");
    if (
      typeof saltLength !== "number" ||
      !Number.isInteger(saltLength) ||
      saltLength < 0
    )
      throw domOperationError("Invalid RSA-PSS saltLength");
    return (
      verify(
        h.openssl,
        input,
        { key: k._keyObject(), padding: 6, saltLength },
        sig,
      ) === true
    );
  }
  if (name === "ECDSA") {
    const k = requireCryptoKey(key, "ECDSA", "verify", "public");
    const h = webCryptoHashToOpenSSL(Reflect.get(norm.raw, "hash"));
    return (
      verify(
        h.openssl,
        input,
        { key: k._keyObject(), dsaEncoding: "ieee-p1363" },
        sig,
      ) === true
    );
  }
  if (name === "Ed25519" || name === "Ed448") {
    const k = requireCryptoKey(key, name, "verify", "public");
    if (name === "Ed25519") {
      if (sig.length !== 64) return false;
      const keyObj = k._keyObject();
      if (keyObj instanceof PublicKeyObject) {
        const pubBytes = asBuffer(
          exportOkpRawPublicKeyHost(keyObj._pkeyState()),
        );
        if (
          isEd25519SmallOrderPoint(pubBytes) ||
          isEd25519SmallOrderPoint(sig.subarray(0, 32))
        ) {
          return false;
        }
      }
    }
    return verify(null, input, k._keyObject(), sig) === true;
  }
  throw domNotSupported("verify is not supported for " + name);
}

const ED25519_SMALL_ORDER_POINTS_HEX = new Set([
  "0100000000000000000000000000000000000000000000000000000000000000",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "0000000000000000000000000000000000000000000000000000000000000080",
  "0000000000000000000000000000000000000000000000000000000000000000",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85",
  "0100000000000000000000000000000000000000000000000000000000000080",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
  "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
  "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
  "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
]);

function isEd25519SmallOrderPoint(point: Uint8Array): boolean {
  if (point.length !== 32) return false;
  let hex = "";
  for (let i = 0; i < 32; i++) {
    const b = point[i] ?? 0;
    hex += (b < 16 ? "0" : "") + b.toString(16);
  }
  return ED25519_SMALL_ORDER_POINTS_HEX.has(hex);
}

function subtleExportKeySync(
  format: string,
  key: CryptoKey,
): ArrayBuffer | JsonWebKey {
  if (!(key instanceof CryptoKey))
    throw invalidArg("key", "an instance of CryptoKey", key);
  const algName = Reflect.get(key.algorithm, "name");
  if (algName === "HKDF" || algName === "PBKDF2") {
    throw domNotSupported("exportKey is not supported for " + String(algName));
  }
  if (!key.extractable) throw domInvalidAccess("Key is not extractable");
  const keyObj = key._keyObject();
  if (format === "raw") {
    if (keyObj instanceof SecretKeyObject) {
      return bufferToArrayBuffer(keyObj._secretBytes());
    }
    if (keyObj instanceof PublicKeyObject) {
      const asym = keyObj.asymmetricKeyType;
      if (asym === "ec") {
        const buf = asBuffer(exportEcRawPublicKeyHost(keyObj._pkeyState()));
        return bufferToArrayBuffer(buf);
      }
      if (
        asym === "ed25519" ||
        asym === "ed448" ||
        asym === "x25519" ||
        asym === "x448"
      ) {
        const buf = asBuffer(exportOkpRawPublicKeyHost(keyObj._pkeyState()));
        return bufferToArrayBuffer(buf);
      }
    }
    throw domInvalidAccess('Key cannot be exported as "raw"');
  }
  if (format === "spki") {
    if (!(keyObj instanceof PublicKeyObject))
      throw domInvalidAccess('Only public keys can be exported as "spki"');
    const der = keyObj.export({ format: "der", type: "spki" });
    if (!Buffer.isBuffer(der)) throw domOperationError("SPKI export failed");
    return bufferToArrayBuffer(der);
  }
  if (format === "pkcs8") {
    if (!(keyObj instanceof PrivateKeyObject))
      throw domInvalidAccess('Only private keys can be exported as "pkcs8"');
    const der = keyObj.export({ format: "der", type: "pkcs8" });
    if (!Buffer.isBuffer(der)) throw domOperationError("PKCS8 export failed");
    return bufferToArrayBuffer(der);
  }
  if (format === "jwk") {
    const exported = keyObj.export({ format: "jwk" });
    if (
      typeof exported !== "object" ||
      exported === null ||
      Buffer.isBuffer(exported)
    )
      throw domOperationError("JWK export failed");
    const alg = jwkAlgForKey(key);
    const out: JsonWebKey =
      alg !== undefined
        ? {
            ...exported,
            alg,
            key_ops: [...key.usages],
            ext: key.extractable,
          }
        : {
            ...exported,
            key_ops: [...key.usages],
            ext: key.extractable,
          };
    return out;
  }
  throw new TypeError("Invalid export format: " + String(format));
}

function subtleImportKeySync(
  format: string,
  keyData: unknown,
  algorithm: unknown,
  extractable: boolean,
  keyUsages: string[],
): CryptoKey {
  if (
    format !== "raw" &&
    format !== "pkcs8" &&
    format !== "spki" &&
    format !== "jwk"
  )
    throw new TypeError("Invalid key format: " + String(format));
  const norm = normalizeWebCryptoAlgorithm(algorithm);
  const name = norm.name;
  const ext = Boolean(extractable);
  if (
    name === "AES-CBC" ||
    name === "AES-CTR" ||
    name === "AES-GCM" ||
    name === "AES-KW"
  )
    return importAesWebKey(name, format, keyData, ext, keyUsages);
  if (name === "HMAC")
    return importHmacWebKey(norm, format, keyData, ext, keyUsages);
  if (name === "PBKDF2" || name === "HKDF") {
    if (format !== "raw")
      throw domNotSupported(name + " only supports raw key format");
    if (ext) throw domSyntaxError(name + " keys cannot be extractable");
    const usages = normalizeUsages(
      keyUsages,
      ["deriveKey", "deriveBits"],
      false,
    );
    const raw = bufferSourceBytes(keyData, "keyData");
    return new CryptoKey(
      cryptoKeySentinel,
      "secret",
      false,
      { name },
      usages,
      createSecretKey(raw),
    );
  }
  if (name === "RSASSA-PKCS1-v1_5" || name === "RSA-PSS" || name === "RSA-OAEP")
    return importRsaWebKey(name, norm, format, keyData, ext, keyUsages);
  if (name === "ECDSA" || name === "ECDH")
    return importEcWebKey(name, norm, format, keyData, ext, keyUsages);
  if (
    name === "Ed25519" ||
    name === "Ed448" ||
    name === "X25519" ||
    name === "X448"
  )
    return importOkpWebKey(name, format, keyData, ext, keyUsages);
  throw domNotSupported("importKey is not supported for " + name);
}

function subtleGenerateKeyImpl(
  algorithm: unknown,
  extractable: boolean,
  keyUsages: string[],
): CryptoKey | Promise<CryptoKeyPair> {
  const norm = normalizeWebCryptoAlgorithm(algorithm);
  const name = norm.name;
  if (
    name === "AES-CBC" ||
    name === "AES-CTR" ||
    name === "AES-GCM" ||
    name === "AES-KW"
  ) {
    const length = enforceUintRange(
      Reflect.get(norm.raw, "length"),
      65535,
      "algorithm.length",
    );
    if (length !== 128 && length !== 192 && length !== 256)
      throw domOperationError("AES key length must be 128, 192, or 256 bits");
    const allowed =
      name === "AES-KW"
        ? ["wrapKey", "unwrapKey"]
        : ["encrypt", "decrypt", "wrapKey", "unwrapKey"];
    const usages = normalizeUsages(keyUsages, allowed, false);
    const rawKey = asBuffer(randomBytes(length / 8));
    return new CryptoKey(
      cryptoKeySentinel,
      "secret",
      Boolean(extractable),
      { name, length },
      usages,
      createSecretKey(rawKey),
    );
  }
  if (name === "HMAC") {
    const h = webCryptoHashToOpenSSL(Reflect.get(norm.raw, "hash"));
    const rawLen = Reflect.get(norm.raw, "length");
    let bitLen = h.blockBits;
    if (rawLen !== undefined) {
      bitLen = enforceUintRange(rawLen, 0xffffffff, "algorithm.length");
    }
    const usages = normalizeUsages(keyUsages, ["sign", "verify"], false);
    if (bitLen === 0) throw domOperationError("Invalid HMAC key length");
    const rawKey = asBuffer(randomBytes(Math.ceil(bitLen / 8)));
    return new CryptoKey(
      cryptoKeySentinel,
      "secret",
      Boolean(extractable),
      { name: "HMAC", hash: { name: h.canonical }, length: bitLen },
      usages,
      createSecretKey(rawKey),
    );
  }
  if (
    name === "RSASSA-PKCS1-v1_5" ||
    name === "RSA-PSS" ||
    name === "RSA-OAEP"
  ) {
    const modulusLength = enforceUintRange(
      Reflect.get(norm.raw, "modulusLength"),
      0xffffffff,
      "algorithm.modulusLength",
    );
    const exp = parsePublicExponentBytes(
      Reflect.get(norm.raw, "publicExponent"),
    );
    const h = webCryptoHashToOpenSSL(Reflect.get(norm.raw, "hash"));
    const isOaep = name === "RSA-OAEP";
    const allowed = isOaep
      ? ["encrypt", "decrypt", "wrapKey", "unwrapKey"]
      : ["sign", "verify"];
    const allUsages = normalizeUsages(keyUsages, allowed, false);
    const pubUsages = allUsages.filter((u) =>
      isOaep ? u === "encrypt" || u === "wrapKey" : u === "verify",
    );
    const privUsages = allUsages.filter((u) =>
      isOaep ? u === "decrypt" || u === "unwrapKey" : u === "sign",
    );
    if (privUsages.length === 0)
      throw domSyntaxError("Private key usages cannot be empty");
    if (modulusLength < 256 || modulusLength > 16384)
      throw domOperationError("Invalid RSA modulusLength");
    const keyAlg: Record<string, unknown> = {
      name,
      modulusLength,
      publicExponent: exp.bytes,
      hash: { name: h.canonical },
    };
    const ext = Boolean(extractable);
    return generateKeyPairPromise("rsa", {
      modulusLength,
      publicExponent: exp.num,
    }).then((pair) => ({
      publicKey: new CryptoKey(
        cryptoKeySentinel,
        "public",
        true,
        keyAlg,
        pubUsages,
        pair.publicKey,
      ),
      privateKey: new CryptoKey(
        cryptoKeySentinel,
        "private",
        ext,
        keyAlg,
        privUsages,
        pair.privateKey,
      ),
    }));
  }
  if (name === "ECDSA" || name === "ECDH") {
    const curve = webCryptoCurveToOpenSSL(Reflect.get(norm.raw, "namedCurve"));
    const isEcdsa = name === "ECDSA";
    const allowed = isEcdsa ? ["sign", "verify"] : ["deriveKey", "deriveBits"];
    const allUsages = normalizeUsages(keyUsages, allowed, false);
    const pubUsages = isEcdsa ? allUsages.filter((u) => u === "verify") : [];
    const privUsages = isEcdsa
      ? allUsages.filter((u) => u === "sign")
      : allUsages;
    if (privUsages.length === 0)
      throw domSyntaxError("Private key usages cannot be empty");
    const keyAlg: Record<string, unknown> = {
      name,
      namedCurve: curve.canonical,
    };
    const ext = Boolean(extractable);
    return generateKeyPairPromise("ec", { namedCurve: curve.openssl }).then(
      (pair) => ({
        publicKey: new CryptoKey(
          cryptoKeySentinel,
          "public",
          true,
          keyAlg,
          pubUsages,
          pair.publicKey,
        ),
        privateKey: new CryptoKey(
          cryptoKeySentinel,
          "private",
          ext,
          keyAlg,
          privUsages,
          pair.privateKey,
        ),
      }),
    );
  }
  if (
    name === "Ed25519" ||
    name === "Ed448" ||
    name === "X25519" ||
    name === "X448"
  ) {
    const isSign = name === "Ed25519" || name === "Ed448";
    const allowed = isSign ? ["sign", "verify"] : ["deriveKey", "deriveBits"];
    const allUsages = normalizeUsages(keyUsages, allowed, false);
    const pubUsages = isSign ? allUsages.filter((u) => u === "verify") : [];
    const privUsages = isSign
      ? allUsages.filter((u) => u === "sign")
      : allUsages;
    if (privUsages.length === 0)
      throw domSyntaxError("Private key usages cannot be empty");
    const keyAlg: Record<string, unknown> = { name };
    const ext = Boolean(extractable);
    return generateKeyPairPromise(name.toLowerCase(), {}).then((pair) => ({
      publicKey: new CryptoKey(
        cryptoKeySentinel,
        "public",
        true,
        keyAlg,
        pubUsages,
        pair.publicKey,
      ),
      privateKey: new CryptoKey(
        cryptoKeySentinel,
        "private",
        ext,
        keyAlg,
        privUsages,
        pair.privateKey,
      ),
    }));
  }
  throw domNotSupported("generateKey is not supported for " + name);
}

function subtleDeriveBitsImpl(
  algorithm: unknown,
  baseKey: CryptoKey,
  length: number | null | undefined,
  requiredUsage: "deriveBits" | "deriveKey",
): ArrayBuffer | Promise<ArrayBuffer> {
  const norm = normalizeWebCryptoAlgorithm(algorithm);
  const name = norm.name;
  if (name === "PBKDF2") {
    const k = requireCryptoKey(baseKey, "PBKDF2", requiredUsage, "secret");
    if (
      typeof length !== "number" ||
      !Number.isInteger(length) ||
      length < 0 ||
      length % 8 !== 0
    )
      throw domOperationError(
        "PBKDF2 length must be a non-negative multiple of 8",
      );
    if (length === 0) return new ArrayBuffer(0);
    const salt = bufferSourceBytes(
      Reflect.get(norm.raw, "salt"),
      "algorithm.salt",
    );
    const iterations = Reflect.get(norm.raw, "iterations");
    if (
      typeof iterations !== "number" ||
      !Number.isInteger(iterations) ||
      iterations <= 0
    )
      throw domOperationError("PBKDF2 iterations must be a positive integer");
    const h = webCryptoHashToOpenSSL(Reflect.get(norm.raw, "hash"));
    return pbkdf2Promise(
      secretKeyBytes(k),
      salt,
      iterations,
      length / 8,
      h.openssl,
    ).then((derived) => bufferToArrayBuffer(derived));
  }
  if (name === "HKDF") {
    const k = requireCryptoKey(baseKey, "HKDF", requiredUsage, "secret");
    if (
      typeof length !== "number" ||
      !Number.isInteger(length) ||
      length < 0 ||
      length % 8 !== 0
    )
      throw domOperationError(
        "HKDF length must be a non-negative multiple of 8",
      );
    if (length === 0) return new ArrayBuffer(0);
    const salt = bufferSourceBytes(
      Reflect.get(norm.raw, "salt"),
      "algorithm.salt",
    );
    const info = bufferSourceBytes(
      Reflect.get(norm.raw, "info"),
      "algorithm.info",
    );
    const h = webCryptoHashToOpenSSL(Reflect.get(norm.raw, "hash"));
    return hkdfPromise(h.openssl, secretKeyBytes(k), salt, info, length / 8);
  }
  if (name === "ECDH" || name === "X25519" || name === "X448") {
    const peerKey = Reflect.get(norm.raw, "public");
    if (!(peerKey instanceof CryptoKey))
      throw new TypeError("algorithm.public must be a CryptoKey");
    const k = requireCryptoKey(baseKey, name, requiredUsage, "private");
    if (peerKey.type !== "public")
      throw domInvalidAccess("algorithm.public must be a public CryptoKey");
    if (Reflect.get(peerKey.algorithm, "name") !== name)
      throw domInvalidAccess("Peer key algorithm mismatch");
    if (
      name === "ECDH" &&
      Reflect.get(peerKey.algorithm, "namedCurve") !==
        Reflect.get(k.algorithm, "namedCurve")
    )
      throw domInvalidAccess("ECDH namedCurve mismatch");
    let secret: Buffer;
    try {
      secret = diffieHellman({
        privateKey: k._keyObject(),
        publicKey: peerKey._keyObject(),
      });
    } catch (err) {
      throw domOperationError(errorValue(err).message);
    }
    if (length === null || length === undefined) {
      return bufferToArrayBuffer(secret);
    }
    if (!Number.isInteger(length) || length < 0)
      throw domOperationError("Invalid deriveBits length");
    if (length === 0) return new ArrayBuffer(0);
    if (length > secret.length * 8)
      throw domOperationError("Derived bit length exceeds secret size");
    const byteLen = Math.ceil(length / 8);
    const out = new Uint8Array(byteLen);
    out.set(secret.subarray(0, byteLen));
    const remBits = length % 8;
    if (remBits !== 0) {
      const mask = 0xff << (8 - remBits);
      out[byteLen - 1] = (out[byteLen - 1] ?? 0) & mask;
    }
    return out.buffer;
  }
  throw domNotSupported("deriveBits is not supported for " + name);
}

export class SubtleCrypto {
  digest(algorithm: unknown, data: unknown): Promise<ArrayBuffer> {
    return promiseTry(() => {
      const h = webCryptoHashToOpenSSL(algorithm);
      const input = bufferSourceBytes(data, "data");
      const result = createHash(h.openssl).update(input).digest();
      if (!Buffer.isBuffer(result)) throw domOperationError("Digest failed");
      return bufferToArrayBuffer(result);
    });
  }

  generateKey(
    algorithm: unknown,
    extractable: boolean,
    keyUsages: string[],
  ): Promise<CryptoKey | CryptoKeyPair> {
    return promiseTry<CryptoKey | CryptoKeyPair>(() =>
      subtleGenerateKeyImpl(algorithm, extractable, keyUsages),
    );
  }

  importKey(
    format: string,
    keyData: unknown,
    algorithm: unknown,
    extractable: boolean,
    keyUsages: string[],
  ): Promise<CryptoKey> {
    return promiseTry(() =>
      subtleImportKeySync(format, keyData, algorithm, extractable, keyUsages),
    );
  }

  exportKey(format: string, key: CryptoKey): Promise<ArrayBuffer | JsonWebKey> {
    return promiseTry(() => subtleExportKeySync(format, key));
  }

  encrypt(
    algorithm: unknown,
    key: CryptoKey,
    data: unknown,
  ): Promise<ArrayBuffer> {
    return promiseTry(() => subtleEncryptSync(algorithm, key, data));
  }

  decrypt(
    algorithm: unknown,
    key: CryptoKey,
    data: unknown,
  ): Promise<ArrayBuffer> {
    return promiseTry(() => subtleDecryptSync(algorithm, key, data));
  }

  sign(
    algorithm: unknown,
    key: CryptoKey,
    data: unknown,
  ): Promise<ArrayBuffer> {
    return promiseTry(() => subtleSignSync(algorithm, key, data));
  }

  verify(
    algorithm: unknown,
    key: CryptoKey,
    signature: unknown,
    data: unknown,
  ): Promise<boolean> {
    return promiseTry(() => subtleVerifySync(algorithm, key, signature, data));
  }

  deriveBits(
    algorithm: unknown,
    baseKey: CryptoKey,
    length?: number | null,
  ): Promise<ArrayBuffer> {
    return promiseTry(() =>
      subtleDeriveBitsImpl(algorithm, baseKey, length, "deriveBits"),
    );
  }

  deriveKey(
    algorithm: unknown,
    baseKey: CryptoKey,
    derivedKeyAlgorithm: unknown,
    extractable: boolean,
    keyUsages: string[],
  ): Promise<CryptoKey> {
    return promiseTry(() => {
      const derivedNorm = normalizeWebCryptoAlgorithm(derivedKeyAlgorithm);
      const derivedName = derivedNorm.name;
      let bitLength: number;
      if (
        derivedName === "AES-CBC" ||
        derivedName === "AES-CTR" ||
        derivedName === "AES-GCM" ||
        derivedName === "AES-KW"
      ) {
        const len = Reflect.get(derivedNorm.raw, "length");
        if (len !== 128 && len !== 192 && len !== 256)
          throw domOperationError(
            "Derived AES key length must be 128, 192, or 256",
          );
        bitLength = len;
      } else if (derivedName === "HMAC") {
        const h = webCryptoHashToOpenSSL(Reflect.get(derivedNorm.raw, "hash"));
        const rawLen = Reflect.get(derivedNorm.raw, "length");
        if (rawLen !== undefined) {
          if (
            typeof rawLen !== "number" ||
            !Number.isInteger(rawLen) ||
            rawLen <= 0
          )
            throw domOperationError("Invalid derived HMAC key length");
          bitLength = rawLen;
        } else {
          bitLength = h.blockBits;
        }
      } else {
        throw domNotSupported(
          "deriveKey target algorithm is not supported: " + derivedName,
        );
      }
      return Promise.resolve(
        subtleDeriveBitsImpl(algorithm, baseKey, bitLength, "deriveKey"),
      ).then((bits) =>
        subtleImportKeySync(
          "raw",
          bits,
          derivedKeyAlgorithm,
          extractable,
          keyUsages,
        ),
      );
    });
  }

  wrapKey(
    format: string,
    key: CryptoKey,
    wrappingKey: CryptoKey,
    wrapAlgorithm: unknown,
  ): Promise<ArrayBuffer> {
    return promiseTry(() => {
      const exported = subtleExportKeySync(format, key);
      let rawBytes: Buffer;
      if (format === "jwk") {
        rawBytes = Buffer.from(JSON.stringify(exported), "utf8");
      } else if (exported instanceof ArrayBuffer) {
        rawBytes = Buffer.from(exported);
      } else {
        throw domOperationError("Unexpected exportKey result");
      }
      const norm = normalizeWebCryptoAlgorithm(wrapAlgorithm);
      if (norm.name === "AES-KW") {
        const wk = requireCryptoKey(wrappingKey, "AES-KW", "wrapKey", "secret");
        return bufferToArrayBuffer(aesKwWrap(secretKeyBytes(wk), rawBytes));
      }
      const wk = requireCryptoKey(wrappingKey, norm.name, "wrapKey");
      const proxyKey = new CryptoKey(
        cryptoKeySentinel,
        wk.type,
        wk.extractable,
        wk.algorithm,
        ["encrypt"],
        wk._keyObject(),
      );
      return subtleEncryptSync(wrapAlgorithm, proxyKey, rawBytes);
    });
  }

  unwrapKey(
    format: string,
    wrappedKey: unknown,
    unwrappingKey: CryptoKey,
    unwrapAlgorithm: unknown,
    unwrappedKeyAlgorithm: unknown,
    extractable: boolean,
    keyUsages: string[],
  ): Promise<CryptoKey> {
    return promiseTry(() => {
      const wrapped = bufferSourceBytes(wrappedKey, "wrappedKey");
      const norm = normalizeWebCryptoAlgorithm(unwrapAlgorithm);
      let unwrappedAb: ArrayBuffer;
      if (norm.name === "AES-KW") {
        const uk = requireCryptoKey(
          unwrappingKey,
          "AES-KW",
          "unwrapKey",
          "secret",
        );
        unwrappedAb = bufferToArrayBuffer(
          aesKwUnwrap(secretKeyBytes(uk), wrapped),
        );
      } else {
        const uk = requireCryptoKey(unwrappingKey, norm.name, "unwrapKey");
        const proxyKey = new CryptoKey(
          cryptoKeySentinel,
          uk.type,
          uk.extractable,
          uk.algorithm,
          ["decrypt"],
          uk._keyObject(),
        );
        unwrappedAb = subtleDecryptSync(unwrapAlgorithm, proxyKey, wrapped);
      }
      if (format === "jwk") {
        let parsed: unknown;
        try {
          parsed = JSON.parse(Buffer.from(unwrappedAb).toString("utf8"));
        } catch (_err) {
          throw domDataError("Unwrapped JWK is not valid JSON");
        }
        return subtleImportKeySync(
          "jwk",
          parsed,
          unwrappedKeyAlgorithm,
          extractable,
          keyUsages,
        );
      }
      return subtleImportKeySync(
        format,
        unwrappedAb,
        unwrappedKeyAlgorithm,
        extractable,
        keyUsages,
      );
    });
  }
}

export class Crypto {
  readonly #subtle: SubtleCrypto;
  constructor(subtleInstance: SubtleCrypto) {
    this.#subtle = subtleInstance;
  }
  get subtle(): SubtleCrypto {
    return this.#subtle;
  }
  getRandomValues<T extends ArrayBufferView>(typedArray: T): T {
    return getRandomValues(typedArray);
  }
  randomUUID(): string {
    return randomUUID();
  }
}

Object.defineProperty(CryptoKey.prototype, Symbol.toStringTag, {
  value: "CryptoKey",
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(
  CryptoKey.prototype,
  Symbol.for("tint.crypto.CryptoKey"),
  {
    value: true,
    writable: false,
    enumerable: false,
    configurable: true,
  },
);
Object.defineProperty(
  KeyObject.prototype,
  Symbol.for("tint.crypto.KeyObject"),
  {
    value: true,
    writable: false,
    enumerable: false,
    configurable: true,
  },
);
Object.defineProperty(SubtleCrypto.prototype, Symbol.toStringTag, {
  value: "SubtleCrypto",
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(Crypto.prototype, Symbol.toStringTag, {
  value: "Crypto",
  writable: false,
  enumerable: false,
  configurable: true,
});

export const subtle = new SubtleCrypto();
export const webcrypto = new Crypto(subtle);

if (typeof Reflect.get(globalThis, "crypto") === "undefined") {
  Object.defineProperty(globalThis, "crypto", {
    value: webcrypto,
    writable: false,
    enumerable: true,
    configurable: true,
  });
}
if (typeof Reflect.get(globalThis, "CryptoKey") === "undefined") {
  Object.defineProperty(globalThis, "CryptoKey", {
    value: CryptoKey,
    writable: true,
    enumerable: false,
    configurable: true,
  });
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
  DiffieHellman,
  DiffieHellmanGroup,
  X509Certificate,
  Certificate,
  createHash,
  createHmac,
  createCipheriv,
  createDecipheriv,
  createSign,
  createVerify,
  createSecretKey,
  createPublicKey,
  createPrivateKey,
  generateKey,
  generateKeySync,
  generateKeyPair,
  generateKeyPairSync,
  sign,
  verify,
  publicEncrypt,
  privateDecrypt,
  createECDH,
  createDiffieHellman,
  createDiffieHellmanGroup,
  getDiffieHellman,
  diffieHellman,
  generatePrime,
  generatePrimeSync,
  checkPrime,
  checkPrimeSync,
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
  getCipherInfo,
  getCurves,
  constants,
  webcrypto,
  subtle,
};
