import bufferDefault, {
  Buffer,
  constants,
  INSPECT_MAX_BYTES,
  isAscii,
  isUtf8,
  kMaxLength,
  kStringMaxLength,
  transcode,
  type BufferEncoding,
} from "node:buffer";

const allocated: Buffer = Buffer.alloc(16);
const filled: Buffer = Buffer.alloc(4, "ab", "utf8");
const unsafe: Buffer = Buffer.allocUnsafe(8);
const aligned: Buffer = Buffer.allocUnsafeSlow(16, 16);
const fromText: Buffer = Buffer.from("hello", "utf8");
const fromBytes: Buffer = Buffer.from(new Uint8Array([1, 2, 3]));
const fromNumbers: Buffer = Buffer.from([1, 2, 3]);
const fromJson: Buffer = Buffer.from({ type: "Buffer", data: [1, 255] });
const fromArrayBuffer: Buffer = Buffer.from(new ArrayBuffer(8), 2, 4);
const copiedView: Buffer = Buffer.copyBytesFrom(new Uint16Array([1, 2]), 0, 2);
const joined: Buffer = Buffer.concat([fromText, filled], 8);
const order: -1 | 0 | 1 = Buffer.compare(fromText, filled);
const byteCount: number = Buffer.byteLength("é", "utf8");
const isBuf: boolean = Buffer.isBuffer(allocated);

declare const maybeEncoding: unknown;
if (Buffer.isEncoding(maybeEncoding)) {
  const checked: BufferEncoding = maybeEncoding;
  void checked;
}

const sub: Buffer = allocated.subarray(0, 8);
const sliced: Buffer = allocated.slice(0, 8);
const asHex: string = sub.toString("hex", 0, 4);
const cmp: -1 | 0 | 1 = sub.compare(sliced, 0, 4, 0, 4);
const eq: boolean = sub.equals(sliced);
const copied: number = sub.copy(allocated, 8, 0, 4);
const refilled: Buffer = sub.fill("x", 0, 4, "ascii").fill("y", "utf8");
const written: number = allocated.write("ok", 0, 2, "utf8");
const idx: number = allocated.indexOf("ok", 0, "utf8");
const lastIdx: number = allocated.lastIndexOf(0x6f);
const hasBytes: boolean = allocated.includes(fromBytes);
const swapped: Buffer = allocated.swap16().swap32().swap64();
const json: { type: "Buffer"; data: number[] } = allocated.toJSON();

const next8: number = allocated.writeInt8(-1, 0);
const v8: number = allocated.readInt8(0);
const nextU8: number = allocated.writeUint8(255, 1);
const vu8: number = allocated.readUInt8(1);
const next16: number = allocated.writeUInt16BE(0x1234, 0);
const v16: number = allocated.readUint16BE(0);
const next32: number = allocated.writeUInt32BE(42, 0);
const v32: number = allocated.readUInt32BE(0);
const nextVar: number = allocated.writeIntBE(-0x102030, 0, 3);
const vVar: number = allocated.readIntBE(0, 3);
const nextF32: number = allocated.writeFloatLE(1.5, 0);
const vF32: number = allocated.readFloatLE(0);
const nextF64: number = allocated.writeDoubleBE(-0, 8);
const vF64: number = allocated.readDoubleBE(8);
const nextBigSigned: number = allocated.writeBigInt64LE(-1n, 0);
const vBigSigned: bigint = allocated.readBigInt64LE(0);
const nextBigUnsigned: number = allocated.writeBigUInt64BE(42n, 8);
const vBigUnsigned: bigint = allocated.readBigUint64BE(8);

const utf8Ok: boolean = isUtf8(filled);
const asciiOk: boolean = isAscii(new ArrayBuffer(4));
const transcoded: Buffer = transcode(copiedView, "utf8", "utf16le");
const defaultMatches: typeof Buffer = bufferDefault.Buffer;
const maxLen: number = constants.MAX_LENGTH + kMaxLength;
const maxStr: number = constants.MAX_STRING_LENGTH + kStringMaxLength;
const inspectMax: number = INSPECT_MAX_BYTES;

void [
  unsafe,
  aligned,
  fromNumbers,
  fromJson,
  fromArrayBuffer,
  joined,
  order,
  byteCount,
  isBuf,
  asHex,
  cmp,
  eq,
  copied,
  refilled,
  written,
  idx,
  lastIdx,
  hasBytes,
  swapped,
  json,
  next8,
  v8,
  nextU8,
  vu8,
  next16,
  v16,
  next32,
  v32,
  nextVar,
  vVar,
  nextF32,
  vF32,
  nextF64,
  vF64,
  nextBigSigned,
  vBigSigned,
  nextBigUnsigned,
  vBigUnsigned,
  utf8Ok,
  asciiOk,
  transcoded,
  defaultMatches,
  maxLen,
  maxStr,
  inspectMax,
];

// @ts-expect-error BigInt writers require bigint, not number.
allocated.writeBigInt64LE(42, 0);
// @ts-expect-error Number writers require number, not bigint.
allocated.writeUInt32BE(42n, 0);
// @ts-expect-error Variable-width readers require both offset and byteLength.
allocated.readIntBE(0);
// @ts-expect-error transcode rejects non-transcode encodings like hex.
transcode(fromText, "hex", "utf8");
// @ts-expect-error transcode requires a Uint8Array/Buffer source, not string.
transcode("hello", "utf8", "ascii");
