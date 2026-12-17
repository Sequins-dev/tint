declare module "node:crypto" {
  import type { Buffer } from "node:buffer";
  import type {
    Transform,
    TransformOptions,
    Writable,
    WritableOptions,
  } from "node:stream";
  type Input = string | ArrayBufferView;
  type Bytes = string | ArrayBuffer | ArrayBufferView;
  export interface HashOptions extends TransformOptions<Input, Buffer> {
    outputLength?: number;
    encoding?: string;
  }
  export interface Digest extends Transform<Input, Buffer> {
    update(data: Input, inputEncoding?: string): this;
    digest(): Buffer;
    digest(encoding: "buffer"): Buffer;
    digest(encoding: string): string;
  }
  export class Hash extends Transform<Input, Buffer> implements Digest {
    constructor(algorithm: string, options?: HashOptions);
    copy(options?: HashOptions): Hash;
    update(data: Input, inputEncoding?: string): this;
    digest(): Buffer;
    digest(encoding: "buffer"): Buffer;
    digest(encoding: string): string;
  }
  export class Hmac extends Transform<Input, Buffer> implements Digest {
    constructor(
      algorithm: string,
      key: Bytes | KeyObject,
      options?: HashOptions,
    );
    update(data: Input, inputEncoding?: string): this;
    digest(): Buffer;
    digest(encoding: "buffer"): Buffer;
    digest(encoding: string): string;
  }
  export function createHash(algorithm: string, options?: HashOptions): Hash;
  export function createHmac(
    algorithm: string,
    key: Bytes | KeyObject,
    options?: HashOptions,
  ): Hmac;

  export interface CipherOptions extends TransformOptions<Input, Buffer> {
    authTagLength?: number;
    encoding?: string;
  }
  export interface SetAADOptions {
    plaintextLength?: number;
    encoding?: string;
  }
  export class Cipheriv extends Transform<Input, Buffer> {
    constructor(
      algorithm: string,
      key: Bytes | KeyObject,
      iv: Bytes | null,
      options?: CipherOptions,
    );
    update(data: Input, inputEncoding?: string): Buffer;
    update(
      data: Input,
      inputEncoding: string | undefined,
      outputEncoding: string,
    ): string;
    final(): Buffer;
    final(outputEncoding: string): string;
    setAutoPadding(autoPadding?: boolean): this;
    setAAD(buffer: Input, options?: string | SetAADOptions): this;
    getAuthTag(): Buffer;
  }
  export class Decipheriv extends Transform<Input, Buffer> {
    constructor(
      algorithm: string,
      key: Bytes | KeyObject,
      iv: Bytes | null,
      options?: CipherOptions,
    );
    update(data: Input, inputEncoding?: string): Buffer;
    update(
      data: Input,
      inputEncoding: string | undefined,
      outputEncoding: string,
    ): string;
    final(): Buffer;
    final(outputEncoding: string): string;
    setAutoPadding(autoPadding?: boolean): this;
    setAAD(buffer: Input, options?: string | SetAADOptions): this;
    setAuthTag(tag: ArrayBufferView): this;
  }
  export function createCipheriv(
    algorithm: string,
    key: Bytes | KeyObject,
    iv: Bytes | null,
    options?: CipherOptions,
  ): Cipheriv;
  export function createDecipheriv(
    algorithm: string,
    key: Bytes | KeyObject,
    iv: Bytes | null,
    options?: CipherOptions,
  ): Decipheriv;

  export interface JsonWebKey {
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
    [key: string]: unknown;
  }
  export interface KeyExportOptions {
    format?: "pem" | "der" | "jwk" | "buffer";
    type?: "pkcs1" | "spki" | "pkcs8" | "sec1";
    cipher?: string;
    passphrase?: Bytes;
  }
  export interface AsymmetricKeyDetails {
    modulusLength?: number;
    publicExponent?: bigint;
    hashAlgorithm?: string;
    mgf1HashAlgorithm?: string;
    saltLength?: number;
    namedCurve?: string;
  }
  export class KeyObject {
    readonly type: "secret" | "public" | "private";
    readonly symmetricKeySize: number | undefined;
    readonly asymmetricKeyType: string | undefined;
    readonly asymmetricKeyDetails: AsymmetricKeyDetails | undefined;
    export(options?: { format?: "buffer" }): Buffer;
    export(options: { format: "jwk" }): JsonWebKey;
    export(options: {
      type: "pkcs1" | "spki" | "pkcs8" | "sec1";
      format: "pem";
      cipher?: string;
      passphrase?: Bytes;
    }): string;
    export(options: {
      type: "pkcs1" | "spki" | "pkcs8" | "sec1";
      format: "der";
      cipher?: string;
      passphrase?: Bytes;
    }): Buffer;
    export(options?: KeyExportOptions): Buffer | string | JsonWebKey;
    equals(otherKeyObject: KeyObject): boolean;
    static from(key: CryptoKey): KeyObject;
  }
  export function createSecretKey(key: Bytes, encoding?: string): KeyObject;
  export interface KeyInputObject {
    key: Bytes | KeyObject | JsonWebKey;
    format?: "pem" | "der" | "jwk";
    type?: "pkcs1" | "spki" | "pkcs8" | "sec1";
    passphrase?: Bytes;
    encoding?: string;
    padding?: number;
    saltLength?: number;
    dsaEncoding?: "der" | "ieee-p1363";
    oaepHash?: string;
    oaepLabel?: Bytes;
  }
  export type SigningKey = Bytes | KeyObject | KeyInputObject;
  export function createPublicKey(key: SigningKey): KeyObject;
  export function createPrivateKey(key: SigningKey): KeyObject;
  export interface KeyPairOptions {
    modulusLength?: number;
    publicExponent?: number;
    hashAlgorithm?: string;
    mgf1HashAlgorithm?: string;
    saltLength?: number;
    namedCurve?: string;
    paramEncoding?: "named" | "explicit";
    publicKeyEncoding?: KeyExportOptions;
    privateKeyEncoding?: KeyExportOptions;
  }
  export function generateKeyPairSync(
    type: string,
    options?: KeyPairOptions,
  ): {
    publicKey: KeyObject | Buffer | string | JsonWebKey;
    privateKey: KeyObject | Buffer | string | JsonWebKey;
  };
  export function generateKeyPair(
    type: string,
    options: KeyPairOptions,
    callback: (
      err: Error | null,
      publicKey: KeyObject | Buffer | string | JsonWebKey,
      privateKey: KeyObject | Buffer | string | JsonWebKey,
    ) => void,
  ): void;
  export function generateKeyPair(
    type: string,
    callback: (
      err: Error | null,
      publicKey: KeyObject | Buffer | string | JsonWebKey,
      privateKey: KeyObject | Buffer | string | JsonWebKey,
    ) => void,
  ): void;
  export function sign(
    algorithm: string | null | undefined,
    data: Bytes,
    key: SigningKey,
  ): Buffer;
  export function sign(
    algorithm: string | null | undefined,
    data: Bytes,
    key: SigningKey,
    callback: (error: Error | null, signature: Buffer) => void,
  ): void;
  export function verify(
    algorithm: string | null | undefined,
    data: Bytes,
    key: SigningKey,
    signature: Bytes,
  ): boolean;
  export function verify(
    algorithm: string | null | undefined,
    data: Bytes,
    key: SigningKey,
    signature: Bytes,
    callback: (error: Error | null, result: boolean) => void,
  ): void;
  export function publicEncrypt(key: SigningKey, buffer: Bytes): Buffer;
  export function privateDecrypt(key: SigningKey, buffer: Bytes): Buffer;
  export class ECDH {
    generateKeys(): Buffer;
    generateKeys(
      encoding: string,
      format?: "compressed" | "uncompressed" | "hybrid",
    ): string;
    generateKeys(
      encoding: null | undefined,
      format?: "compressed" | "uncompressed" | "hybrid",
    ): Buffer;
    computeSecret(otherPublicKey: Bytes): Buffer;
    computeSecret(otherPublicKey: string, inputEncoding: string): Buffer;
    computeSecret(
      otherPublicKey: Bytes,
      inputEncoding: null | undefined,
      outputEncoding: string,
    ): string;
    computeSecret(
      otherPublicKey: string,
      inputEncoding: string,
      outputEncoding: string,
    ): string;
    getPublicKey(): Buffer;
    getPublicKey(
      encoding: string,
      format?: "compressed" | "uncompressed" | "hybrid",
    ): string;
    getPublicKey(
      encoding: null | undefined,
      format?: "compressed" | "uncompressed" | "hybrid",
    ): Buffer;
    getPrivateKey(): Buffer;
    getPrivateKey(encoding: string): string;
    setPrivateKey(privateKey: Bytes, encoding?: string): void;
  }
  export function createECDH(curveName: string): ECDH;
  export function diffieHellman(options: {
    privateKey: KeyObject;
    publicKey: KeyObject;
  }): Buffer;
  export class Sign extends Writable<Input> {
    constructor(algorithm: string, options?: WritableOptions<Input>);
    update(data: Input, inputEncoding?: string): this;
    sign(privateKey: SigningKey): Buffer;
    sign(privateKey: SigningKey, outputEncoding: string): string;
  }
  export class Verify extends Writable<Input> {
    constructor(algorithm: string, options?: WritableOptions<Input>);
    update(data: Input, inputEncoding?: string): this;
    verify(
      publicKey: SigningKey,
      signature: Input,
      signatureEncoding?: string,
    ): boolean;
  }
  export function createSign(
    algorithm: string,
    options?: WritableOptions<Input>,
  ): Sign;
  export function createVerify(
    algorithm: string,
    options?: WritableOptions<Input>,
  ): Verify;
  export function randomBytes(size: number): Buffer;
  export function randomBytes(
    size: number,
    callback: (error: Error | null, bytes: Buffer) => void,
  ): void;
  export function randomFillSync<T extends ArrayBufferView | ArrayBuffer>(
    buffer: T,
    offset?: number,
    size?: number,
  ): T;
  export function randomFill<T extends ArrayBufferView | ArrayBuffer>(
    buffer: T,
    callback: (error: Error | null, buf: T) => void,
  ): void;
  export function randomFill<T extends ArrayBufferView | ArrayBuffer>(
    buffer: T,
    offset: number,
    callback: (error: Error | null, buf: T) => void,
  ): void;
  export function randomFill<T extends ArrayBufferView | ArrayBuffer>(
    buffer: T,
    offset: number,
    size: number,
    callback: (error: Error | null, buf: T) => void,
  ): void;
  export function randomInt(max: number): number;
  export function randomInt(min: number, max: number): number;
  export function randomInt(
    max: number,
    callback: (error: Error | null, value: number) => void,
  ): void;
  export function randomInt(
    min: number,
    max: number,
    callback: (error: Error | null, value: number) => void,
  ): void;
  export function getRandomValues<T extends ArrayBufferView>(typedArray: T): T;
  export function timingSafeEqual(a: Bytes, b: Bytes): boolean;
  export function pbkdf2Sync(
    password: Bytes,
    salt: Bytes,
    iterations: number,
    keylen: number,
    digest: string,
  ): Buffer;
  export function pbkdf2(
    password: Bytes,
    salt: Bytes,
    iterations: number,
    keylen: number,
    digest: string,
    callback: (error: Error | null, bytes: Buffer) => void,
  ): void;
  export interface ScryptOptions {
    cost?: number;
    blockSize?: number;
    parallelization?: number;
    N?: number;
    r?: number;
    p?: number;
    maxmem?: number;
  }
  export function scryptSync(
    password: Bytes,
    salt: Bytes,
    keylen: number,
    options?: ScryptOptions,
  ): Buffer;
  export function scrypt(
    password: Bytes,
    salt: Bytes,
    keylen: number,
    callback: (error: Error | null, derivedKey: Buffer) => void,
  ): void;
  export function scrypt(
    password: Bytes,
    salt: Bytes,
    keylen: number,
    options: ScryptOptions,
    callback: (error: Error | null, derivedKey: Buffer) => void,
  ): void;
  export function hkdfSync(
    digest: string,
    ikm: Bytes,
    salt: Bytes,
    info: Bytes,
    keylen: number,
  ): ArrayBuffer;
  export function hkdf(
    digest: string,
    ikm: Bytes,
    salt: Bytes,
    info: Bytes,
    keylen: number,
    callback: (error: Error | null, derivedKey: ArrayBuffer) => void,
  ): void;
  export function getHashes(): string[];
  export function getCiphers(): string[];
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
  export function getCipherInfo(
    nameOrNid: string | number,
    options?: CipherInfoOptions,
  ): CipherInfo | undefined;
  export function generateKeySync(
    type: "hmac" | "aes",
    options: { readonly length: number },
  ): KeyObject;
  export function generateKey(
    type: "hmac" | "aes",
    options: { readonly length: number },
    callback: (err: Error | null, key?: KeyObject) => void,
  ): void;
  export function getCurves(): string[];
  export interface GeneratePrimeOptions {
    add?: ArrayBuffer | ArrayBufferView | bigint;
    rem?: ArrayBuffer | ArrayBufferView | bigint;
    safe?: boolean;
    bigint?: boolean;
  }
  export interface CheckPrimeOptions {
    checks?: number;
  }
  export function generatePrimeSync(
    size: number,
    options?: GeneratePrimeOptions & { bigint?: false },
  ): ArrayBuffer;
  export function generatePrimeSync(
    size: number,
    options: GeneratePrimeOptions & { bigint: true },
  ): bigint;
  export function generatePrimeSync(
    size: number,
    options?: GeneratePrimeOptions,
  ): ArrayBuffer | bigint;
  export function generatePrime(
    size: number,
    callback: (err: Error | null, prime: ArrayBuffer) => void,
  ): void;
  export function generatePrime(
    size: number,
    options: GeneratePrimeOptions & { bigint?: false },
    callback: (err: Error | null, prime: ArrayBuffer) => void,
  ): void;
  export function generatePrime(
    size: number,
    options: GeneratePrimeOptions & { bigint: true },
    callback: (err: Error | null, prime: bigint) => void,
  ): void;
  export function generatePrime(
    size: number,
    options: GeneratePrimeOptions,
    callback: (err: Error | null, prime: ArrayBuffer | bigint) => void,
  ): void;
  export function checkPrimeSync(
    candidate: ArrayBuffer | ArrayBufferView | bigint,
    options?: CheckPrimeOptions,
  ): boolean;
  export function checkPrime(
    candidate: ArrayBuffer | ArrayBufferView | bigint,
    callback: (err: Error | null, result: boolean) => void,
  ): void;
  export function checkPrime(
    candidate: ArrayBuffer | ArrayBufferView | bigint,
    options: CheckPrimeOptions,
    callback: (err: Error | null, result: boolean) => void,
  ): void;
  export class DiffieHellmanGroup {
    constructor(name: string);
    readonly verifyError: number;
    generateKeys(): Buffer;
    generateKeys(encoding: string): string;
    computeSecret(otherPublicKey: Bytes): Buffer;
    computeSecret(otherPublicKey: string, inputEncoding: string): Buffer;
    computeSecret(
      otherPublicKey: Bytes,
      inputEncoding: null | undefined,
      outputEncoding: string,
    ): string;
    computeSecret(
      otherPublicKey: string,
      inputEncoding: string,
      outputEncoding: string,
    ): string;
    getPrime(): Buffer;
    getPrime(encoding: string): string;
    getGenerator(): Buffer;
    getGenerator(encoding: string): string;
    getPublicKey(): Buffer;
    getPublicKey(encoding: string): string;
    getPrivateKey(): Buffer;
    getPrivateKey(encoding: string): string;
  }
  export class DiffieHellman {
    constructor(primeLength: number, generator?: number);
    constructor(
      prime: Bytes,
      primeEncoding?: string | number | Bytes,
      generator?: number | Bytes | string,
      generatorEncoding?: string,
    );
    readonly verifyError: number;
    generateKeys(): Buffer;
    generateKeys(encoding: string): string;
    computeSecret(otherPublicKey: Bytes): Buffer;
    computeSecret(otherPublicKey: string, inputEncoding: string): Buffer;
    computeSecret(
      otherPublicKey: Bytes,
      inputEncoding: null | undefined,
      outputEncoding: string,
    ): string;
    computeSecret(
      otherPublicKey: string,
      inputEncoding: string,
      outputEncoding: string,
    ): string;
    getPrime(): Buffer;
    getPrime(encoding: string): string;
    getGenerator(): Buffer;
    getGenerator(encoding: string): string;
    getPublicKey(): Buffer;
    getPublicKey(encoding: string): string;
    getPrivateKey(): Buffer;
    getPrivateKey(encoding: string): string;
    setPublicKey(publicKey: Bytes, encoding?: string): void;
    setPrivateKey(privateKey: Bytes, encoding?: string): void;
  }
  export function createDiffieHellman(
    primeLength: number,
    generator?: number,
  ): DiffieHellman;
  export function createDiffieHellman(
    prime: Bytes,
    primeEncoding?: string | number | Bytes,
    generator?: number | Bytes | string,
    generatorEncoding?: string,
  ): DiffieHellman;
  export function createDiffieHellmanGroup(name: string): DiffieHellmanGroup;
  export function getDiffieHellman(groupName: string): DiffieHellmanGroup;
  export interface X509CheckOptions {
    subject?: "default" | "always" | "never";
    wildcards?: boolean;
    partialWildcards?: boolean;
    multiLabelWildcards?: boolean;
    singleLabelSubdomains?: boolean;
  }
  export class X509Certificate {
    constructor(buffer: Bytes);
    readonly ca: boolean;
    readonly fingerprint: string;
    readonly fingerprint256: string;
    readonly fingerprint512: string;
    readonly infoAccess: string | undefined;
    readonly issuer: string;
    readonly issuerCertificate: X509Certificate | undefined;
    readonly keyUsage: string[] | undefined;
    readonly publicKey: KeyObject;
    readonly raw: Buffer;
    readonly serialNumber: string;
    readonly subject: string;
    readonly subjectAltName: string | undefined;
    readonly validFrom: string;
    readonly validFromDate: Date;
    readonly validTo: string;
    readonly validToDate: Date;
    checkEmail(email: string, options?: X509CheckOptions): string | undefined;
    checkHost(name: string, options?: X509CheckOptions): string | undefined;
    checkIP(ip: string, options?: X509CheckOptions): string | undefined;
    checkIssued(otherCert: X509Certificate): boolean;
    checkPrivateKey(privateKey: KeyObject): boolean;
    verify(publicKey: KeyObject): boolean;
    toString(): string;
    toJSON(): string;
  }
  export interface CertificateInstance {
    exportChallenge(spkac: Bytes, encoding?: string): Buffer;
    exportPublicKey(spkac: Bytes, encoding?: string): Buffer;
    verifySpkac(spkac: Bytes): boolean;
  }
  export interface CertificateConstructor {
    new (): CertificateInstance;
    (): CertificateInstance;
    exportChallenge(spkac: Bytes, encoding?: string): Buffer;
    exportPublicKey(spkac: Bytes, encoding?: string): Buffer;
    verifySpkac(spkac: Bytes): boolean;
  }
  export const Certificate: CertificateConstructor;
  export class CryptoKey {
    readonly type: "secret" | "public" | "private";
    readonly extractable: boolean;
    readonly algorithm: Record<string, unknown>;
    readonly usages: string[];
  }
  export interface CryptoKeyPair {
    publicKey: CryptoKey;
    privateKey: CryptoKey;
  }
  export class SubtleCrypto {
    digest(
      algorithm: string | { name: string },
      data: ArrayBuffer | ArrayBufferView,
    ): Promise<ArrayBuffer>;
    generateKey(
      algorithm: string | Record<string, unknown>,
      extractable: boolean,
      keyUsages: string[],
    ): Promise<CryptoKey | CryptoKeyPair>;
    importKey(
      format: "raw" | "pkcs8" | "spki" | "jwk",
      keyData: ArrayBuffer | ArrayBufferView | JsonWebKey,
      algorithm: string | Record<string, unknown>,
      extractable: boolean,
      keyUsages: string[],
    ): Promise<CryptoKey>;
    exportKey(format: "jwk", key: CryptoKey): Promise<JsonWebKey>;
    exportKey(
      format: "raw" | "pkcs8" | "spki",
      key: CryptoKey,
    ): Promise<ArrayBuffer>;
    exportKey(
      format: "raw" | "pkcs8" | "spki" | "jwk",
      key: CryptoKey,
    ): Promise<ArrayBuffer | JsonWebKey>;
    encrypt(
      algorithm: string | Record<string, unknown>,
      key: CryptoKey,
      data: ArrayBuffer | ArrayBufferView,
    ): Promise<ArrayBuffer>;
    decrypt(
      algorithm: string | Record<string, unknown>,
      key: CryptoKey,
      data: ArrayBuffer | ArrayBufferView,
    ): Promise<ArrayBuffer>;
    sign(
      algorithm: string | Record<string, unknown>,
      key: CryptoKey,
      data: ArrayBuffer | ArrayBufferView,
    ): Promise<ArrayBuffer>;
    verify(
      algorithm: string | Record<string, unknown>,
      key: CryptoKey,
      signature: ArrayBuffer | ArrayBufferView,
      data: ArrayBuffer | ArrayBufferView,
    ): Promise<boolean>;
    deriveBits(
      algorithm: string | Record<string, unknown>,
      baseKey: CryptoKey,
      length?: number | null,
    ): Promise<ArrayBuffer>;
    deriveKey(
      algorithm: string | Record<string, unknown>,
      baseKey: CryptoKey,
      derivedKeyAlgorithm: string | Record<string, unknown>,
      extractable: boolean,
      keyUsages: string[],
    ): Promise<CryptoKey>;
    wrapKey(
      format: "raw" | "pkcs8" | "spki" | "jwk",
      key: CryptoKey,
      wrappingKey: CryptoKey,
      wrapAlgorithm: string | Record<string, unknown>,
    ): Promise<ArrayBuffer>;
    unwrapKey(
      format: "raw" | "pkcs8" | "spki" | "jwk",
      wrappedKey: ArrayBuffer | ArrayBufferView,
      unwrappingKey: CryptoKey,
      unwrapAlgorithm: string | Record<string, unknown>,
      unwrappedKeyAlgorithm: string | Record<string, unknown>,
      extractable: boolean,
      keyUsages: string[],
    ): Promise<CryptoKey>;
  }
  export class Crypto {
    readonly subtle: SubtleCrypto;
    getRandomValues<T extends ArrayBufferView>(typedArray: T): T;
    randomUUID(): `${string}-${string}-${string}-${string}-${string}`;
  }
  export const subtle: SubtleCrypto;
  export const webcrypto: Crypto;
  export const constants: Readonly<Record<string, number | string>>;
  export function hash(
    algorithm: string,
    data: string | ArrayBufferView,
  ): string;
  export function hash(
    algorithm: string,
    data: string | ArrayBufferView,
    outputEncoding:
      "buffer" | { outputEncoding: "buffer"; outputLength?: number },
  ): Buffer;
  export function hash(
    algorithm: string,
    data: string | ArrayBufferView,
    outputEncoding?:
      string | { outputEncoding?: string; outputLength?: number },
  ): string | Buffer;
  export function randomUUID(options?: {
    disableEntropyCache?: boolean;
  }): `${string}-${string}-${string}-${string}-${string}`;
  const crypto: {
    Hash: typeof Hash;
    Hmac: typeof Hmac;
    Cipheriv: typeof Cipheriv;
    Decipheriv: typeof Decipheriv;
    Sign: typeof Sign;
    Verify: typeof Verify;
    KeyObject: typeof KeyObject;
    ECDH: typeof ECDH;
    DiffieHellman: typeof DiffieHellman;
    DiffieHellmanGroup: typeof DiffieHellmanGroup;
    X509Certificate: typeof X509Certificate;
    Certificate: typeof Certificate;
    createCipheriv: typeof createCipheriv;
    createDecipheriv: typeof createDecipheriv;
    createSign: typeof createSign;
    createVerify: typeof createVerify;
    createHash: typeof createHash;
    createHmac: typeof createHmac;
    createSecretKey: typeof createSecretKey;
    createPublicKey: typeof createPublicKey;
    createPrivateKey: typeof createPrivateKey;
    generateKeyPair: typeof generateKeyPair;
    generateKeyPairSync: typeof generateKeyPairSync;
    sign: typeof sign;
    verify: typeof verify;
    publicEncrypt: typeof publicEncrypt;
    privateDecrypt: typeof privateDecrypt;
    createECDH: typeof createECDH;
    createDiffieHellman: typeof createDiffieHellman;
    createDiffieHellmanGroup: typeof createDiffieHellmanGroup;
    getDiffieHellman: typeof getDiffieHellman;
    diffieHellman: typeof diffieHellman;
    generatePrime: typeof generatePrime;
    generatePrimeSync: typeof generatePrimeSync;
    checkPrime: typeof checkPrime;
    checkPrimeSync: typeof checkPrimeSync;
    randomBytes: typeof randomBytes;
    randomFill: typeof randomFill;
    randomFillSync: typeof randomFillSync;
    randomInt: typeof randomInt;
    getRandomValues: typeof getRandomValues;
    timingSafeEqual: typeof timingSafeEqual;
    pbkdf2: typeof pbkdf2;
    pbkdf2Sync: typeof pbkdf2Sync;
    scrypt: typeof scrypt;
    scryptSync: typeof scryptSync;
    hkdf: typeof hkdf;
    hkdfSync: typeof hkdfSync;
    getHashes: typeof getHashes;
    getCiphers: typeof getCiphers;
    getCurves: typeof getCurves;
    constants: typeof constants;
    hash: typeof hash;
    randomUUID: typeof randomUUID;
    webcrypto: typeof webcrypto;
    subtle: typeof subtle;
  };
  export default crypto;
}
