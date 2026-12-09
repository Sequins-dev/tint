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
    constructor(algorithm: string, key: Bytes, options?: HashOptions);
    update(data: Input, inputEncoding?: string): this;
    digest(): Buffer;
    digest(encoding: "buffer"): Buffer;
    digest(encoding: string): string;
  }
  export function createHash(algorithm: string, options?: HashOptions): Hash;
  export function createHmac(
    algorithm: string,
    key: Bytes,
    options?: HashOptions,
  ): Hmac;

  export interface CipherOptions extends TransformOptions<Input, Buffer> {
    authTagLength?: number;
    encoding?: string;
  }
  export class Cipheriv extends Transform<Input, Buffer> {
    constructor(
      algorithm: string,
      key: Bytes,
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
    setAAD(buffer: ArrayBufferView): this;
    getAuthTag(): Buffer;
  }
  export class Decipheriv extends Transform<Input, Buffer> {
    constructor(
      algorithm: string,
      key: Bytes,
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
    setAAD(buffer: ArrayBufferView): this;
    setAuthTag(tag: ArrayBufferView): this;
  }
  export function createCipheriv(
    algorithm: string,
    key: Bytes,
    iv: Bytes | null,
    options?: CipherOptions,
  ): Cipheriv;
  export function createDecipheriv(
    algorithm: string,
    key: Bytes,
    iv: Bytes | null,
    options?: CipherOptions,
  ): Decipheriv;

  export type SigningKey = Bytes | { key: Bytes; dsaEncoding?: "der" };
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
    createCipheriv: typeof createCipheriv;
    createDecipheriv: typeof createDecipheriv;
    createSign: typeof createSign;
    createVerify: typeof createVerify;
    createHash: typeof createHash;
    createHmac: typeof createHmac;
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
    constants: typeof constants;
    hash: typeof hash;
    randomUUID: typeof randomUUID;
  };
  export default crypto;
}
