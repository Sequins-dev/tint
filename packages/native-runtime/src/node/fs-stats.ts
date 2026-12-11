import {
  c,
  call,
  checked,
  ERR_ENOENT,
  ERR_ENOTDIR,
  fd,
  FileKind,
  fsInvalidArgType,
  pathArgument,
  pathBytesScratch,
  type PathArgument,
  type PathLike,
} from "./fs-common.ts";
import { callAsync } from "./fs-turn.ts";

const STAT_SIZEOF = c("TINT_STAT_SIZEOF");
const STATFS_SIZEOF = c("TINT_STATFS_SIZEOF");

const STAT_DEV = c("TINT_STAT_DEV");
const STAT_DEV_WIDTH = c("TINT_STAT_DEV_WIDTH");
const STAT_MODE = c("TINT_STAT_MODE");
const STAT_MODE_WIDTH = c("TINT_STAT_MODE_WIDTH");
const STAT_NLINK = c("TINT_STAT_NLINK");
const STAT_NLINK_WIDTH = c("TINT_STAT_NLINK_WIDTH");
const STAT_INO = c("TINT_STAT_INO");
const STAT_INO_WIDTH = c("TINT_STAT_INO_WIDTH");
const STAT_UID = c("TINT_STAT_UID");
const STAT_UID_WIDTH = c("TINT_STAT_UID_WIDTH");
const STAT_GID = c("TINT_STAT_GID");
const STAT_GID_WIDTH = c("TINT_STAT_GID_WIDTH");
const STAT_RDEV = c("TINT_STAT_RDEV");
const STAT_RDEV_WIDTH = c("TINT_STAT_RDEV_WIDTH");
const STAT_SIZE = c("TINT_STAT_SIZE");
const STAT_SIZE_WIDTH = c("TINT_STAT_SIZE_WIDTH");
const STAT_BLKSIZE = c("TINT_STAT_BLKSIZE");
const STAT_BLKSIZE_WIDTH = c("TINT_STAT_BLKSIZE_WIDTH");
const STAT_BLOCKS = c("TINT_STAT_BLOCKS");
const STAT_BLOCKS_WIDTH = c("TINT_STAT_BLOCKS_WIDTH");
const STAT_ATIME = c("TINT_STAT_ATIME");
const STAT_MTIME = c("TINT_STAT_MTIME");
const STAT_CTIME = c("TINT_STAT_CTIME");
const STAT_BIRTHTIME = c("TINT_STAT_BIRTHTIME");

const STATFS_TYPE = c("TINT_STATFS_TYPE");
const STATFS_TYPE_WIDTH = c("TINT_STATFS_TYPE_WIDTH");
const STATFS_BSIZE = c("TINT_STATFS_BSIZE");
const STATFS_BSIZE_WIDTH = c("TINT_STATFS_BSIZE_WIDTH");
const STATFS_BLOCKS = c("TINT_STATFS_BLOCKS");
const STATFS_BLOCKS_WIDTH = c("TINT_STATFS_BLOCKS_WIDTH");
const STATFS_BFREE = c("TINT_STATFS_BFREE");
const STATFS_BFREE_WIDTH = c("TINT_STATFS_BFREE_WIDTH");
const STATFS_BAVAIL = c("TINT_STATFS_BAVAIL");
const STATFS_BAVAIL_WIDTH = c("TINT_STATFS_BAVAIL_WIDTH");
const STATFS_FILES = c("TINT_STATFS_FILES");
const STATFS_FILES_WIDTH = c("TINT_STATFS_FILES_WIDTH");
const STATFS_FFREE = c("TINT_STATFS_FFREE");
const STATFS_FFREE_WIDTH = c("TINT_STATFS_FFREE_WIDTH");
const STATFS_FRSIZE = c("TINT_STATFS_FRSIZE");
const STATFS_FRSIZE_WIDTH = c("TINT_STATFS_FRSIZE_WIDTH");

const statScratch = new Uint8Array(STAT_SIZEOF);
const statScratchView = new DataView(statScratch.buffer);
const statU16 = new Uint16Array(statScratch.buffer);
const statU32 = new Uint32Array(statScratch.buffer);
const statI32 = new Int32Array(statScratch.buffer);
const statfsScratch = new Uint8Array(STATFS_SIZEOF);
const statfsScratchView = new DataView(statfsScratch.buffer);

function readScratchUnsigned(at: number, width: number): number {
  if (width === 4) return statU32[at >>> 2] ?? 0;
  if (width === 2) return statU16[at >>> 1] ?? 0;
  const idx = at >>> 2;
  const lo = statU32[idx] ?? 0;
  const hi = statU32[idx + 1] ?? 0;
  if (hi === 0) return lo;
  if (hi < 0x200000) return hi * 4294967296 + lo;
  return Number(statScratchView.getBigUint64(at, true));
}

function readScratchSigned(at: number, width: number): number {
  if (width === 4) return statI32[at >>> 2] ?? 0;
  const idx = at >>> 2;
  const lo = statU32[idx] ?? 0;
  const hi = statI32[idx + 1] ?? 0;
  if (hi === 0) return lo;
  if (hi >= -0x200000 && hi < 0x200000) return hi * 4294967296 + lo;
  return Number(statScratchView.getBigInt64(at, true));
}

function readScratchTimeMs(at: number): number {
  if (at === 0) return 0;
  const idx = at >>> 2;
  const secLo = statU32[idx] ?? 0;
  const secHi = statI32[idx + 1] ?? 0;
  const sec = secHi === 0 ? secLo : secHi * 4294967296 + secLo;
  const nsecLo = statU32[idx + 2] ?? 0;
  const nsecHi = statI32[idx + 3] ?? 0;
  const nsec = nsecHi === 0 ? nsecLo : nsecHi * 4294967296 + nsecLo;
  return sec * 1e3 + nsec / 1e6;
}

const STAT_FROM_SCRATCH = {};

function statsFromScratch(): Stats {
  return new Stats(STAT_FROM_SCRATCH);
}

function readSigned64Num(view: DataView, at: number): number {
  const lo = view.getUint32(at, true);
  const hi = view.getInt32(at + 4, true);
  if (hi === 0) return lo;
  if (hi >= -0x200000 && hi < 0x200000) return hi * 4294967296 + lo;
  return Number(view.getBigInt64(at, true));
}

function readUnsignedNum(view: DataView, at: number, width: number): number {
  if (width === 4) return view.getUint32(at, true);
  if (width === 2) return view.getUint16(at, true);
  if (width === 8) {
    const lo = view.getUint32(at, true);
    const hi = view.getUint32(at + 4, true);
    if (hi === 0) return lo;
    if (hi < 0x200000) return hi * 4294967296 + lo;
    return Number(view.getBigUint64(at, true));
  }
  throw new Error("Invalid filesystem field width");
}

function readSignedNum(view: DataView, at: number, width: number): number {
  if (width === 8) return readSigned64Num(view, at);
  if (width === 4) return view.getInt32(at, true);
  if (width === 2) return view.getInt16(at, true);
  throw new Error("Invalid filesystem field width");
}

function readUnsignedBig(view: DataView, at: number, width: number): bigint {
  if (width === 8) return view.getBigUint64(at, true);
  if (width === 4) return BigInt(view.getUint32(at, true));
  if (width === 2) return BigInt(view.getUint16(at, true));
  throw new Error("Invalid filesystem field width");
}

function readSignedBig(view: DataView, at: number, width: number): bigint {
  if (width === 8) return view.getBigInt64(at, true);
  if (width === 4) return BigInt(view.getInt32(at, true));
  if (width === 2) return BigInt(view.getInt16(at, true));
  throw new Error("Invalid filesystem field width");
}

function readTimeMs(view: DataView, at: number): number {
  if (at === 0) return 0;
  const sec = readSigned64Num(view, at);
  const nsec = readSigned64Num(view, at + 8);
  return sec * 1e3 + nsec / 1e6;
}

function readTimeNs(view: DataView, at: number): bigint {
  if (at === 0) return 0n;
  return (
    view.getBigInt64(at, true) * 1000000000n + view.getBigInt64(at + 8, true)
  );
}

function defineDateProp(target: object, name: string, value: Date): Date {
  Object.defineProperty(target, name, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
  return value;
}

class StatResult<T extends number | bigint> extends FileKind {
  readonly dev: T;
  readonly mode: T;
  readonly nlink: T;
  readonly uid: T;
  readonly gid: T;
  readonly rdev: T;
  readonly blksize: T;
  readonly ino: T;
  readonly size: T;
  readonly blocks: T;
  readonly atimeMs: T;
  readonly mtimeMs: T;
  readonly ctimeMs: T;
  readonly birthtimeMs: T;

  constructor(
    dev: T,
    mode: T,
    nlink: T,
    uid: T,
    gid: T,
    rdev: T,
    blksize: T,
    ino: T,
    size: T,
    blocks: T,
    atimeMs: T,
    mtimeMs: T,
    ctimeMs: T,
    birthtimeMs: T,
  ) {
    super();
    this.dev = dev;
    this.mode = mode;
    this.nlink = nlink;
    this.uid = uid;
    this.gid = gid;
    this.rdev = rdev;
    this.blksize = blksize;
    this.ino = ino;
    this.size = size;
    this.blocks = blocks;
    this.atimeMs = atimeMs;
    this.mtimeMs = mtimeMs;
    this.ctimeMs = ctimeMs;
    this.birthtimeMs = birthtimeMs;
  }

  protected override _kindMode(): number {
    return Number(this.mode);
  }

  get atime(): Date {
    return defineDateProp(
      this,
      "atime",
      new Date(Math.round(Number(this.atimeMs))),
    );
  }
  set atime(value: Date) {
    defineDateProp(this, "atime", value);
  }

  get mtime(): Date {
    return defineDateProp(
      this,
      "mtime",
      new Date(Math.round(Number(this.mtimeMs))),
    );
  }
  set mtime(value: Date) {
    defineDateProp(this, "mtime", value);
  }

  get ctime(): Date {
    return defineDateProp(
      this,
      "ctime",
      new Date(Math.round(Number(this.ctimeMs))),
    );
  }
  set ctime(value: Date) {
    defineDateProp(this, "ctime", value);
  }

  get birthtime(): Date {
    return defineDateProp(
      this,
      "birthtime",
      new Date(Math.round(Number(this.birthtimeMs))),
    );
  }
  set birthtime(value: Date) {
    defineDateProp(this, "birthtime", value);
  }
}

export class Stats extends StatResult<number> {
  constructor(view?: DataView | object) {
    if (view === STAT_FROM_SCRATCH) {
      super(
        readScratchUnsigned(STAT_DEV, STAT_DEV_WIDTH),
        readScratchUnsigned(STAT_MODE, STAT_MODE_WIDTH),
        readScratchUnsigned(STAT_NLINK, STAT_NLINK_WIDTH),
        readScratchUnsigned(STAT_UID, STAT_UID_WIDTH),
        readScratchUnsigned(STAT_GID, STAT_GID_WIDTH),
        readScratchUnsigned(STAT_RDEV, STAT_RDEV_WIDTH),
        readScratchSigned(STAT_BLKSIZE, STAT_BLKSIZE_WIDTH),
        readScratchUnsigned(STAT_INO, STAT_INO_WIDTH),
        readScratchSigned(STAT_SIZE, STAT_SIZE_WIDTH),
        readScratchSigned(STAT_BLOCKS, STAT_BLOCKS_WIDTH),
        readScratchTimeMs(STAT_ATIME),
        readScratchTimeMs(STAT_MTIME),
        readScratchTimeMs(STAT_CTIME),
        readScratchTimeMs(STAT_BIRTHTIME),
      );
      return;
    }
    if (view === undefined || !(view instanceof DataView)) {
      super(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
      return;
    }
    super(
      readUnsignedNum(view, STAT_DEV, STAT_DEV_WIDTH),
      readUnsignedNum(view, STAT_MODE, STAT_MODE_WIDTH),
      readUnsignedNum(view, STAT_NLINK, STAT_NLINK_WIDTH),
      readUnsignedNum(view, STAT_UID, STAT_UID_WIDTH),
      readUnsignedNum(view, STAT_GID, STAT_GID_WIDTH),
      readUnsignedNum(view, STAT_RDEV, STAT_RDEV_WIDTH),
      readSignedNum(view, STAT_BLKSIZE, STAT_BLKSIZE_WIDTH),
      readUnsignedNum(view, STAT_INO, STAT_INO_WIDTH),
      readSignedNum(view, STAT_SIZE, STAT_SIZE_WIDTH),
      readSignedNum(view, STAT_BLOCKS, STAT_BLOCKS_WIDTH),
      readTimeMs(view, STAT_ATIME),
      readTimeMs(view, STAT_MTIME),
      readTimeMs(view, STAT_CTIME),
      readTimeMs(view, STAT_BIRTHTIME),
    );
  }
}

export class BigIntStats extends StatResult<bigint> {
  readonly atimeNs: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly birthtimeNs: bigint;

  constructor(view?: DataView) {
    if (view === undefined) {
      super(0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n);
      this.atimeNs = 0n;
      this.mtimeNs = 0n;
      this.ctimeNs = 0n;
      this.birthtimeNs = 0n;
      return;
    }
    const atimeNs = readTimeNs(view, STAT_ATIME);
    const mtimeNs = readTimeNs(view, STAT_MTIME);
    const ctimeNs = readTimeNs(view, STAT_CTIME);
    const birthtimeNs = readTimeNs(view, STAT_BIRTHTIME);
    super(
      readUnsignedBig(view, STAT_DEV, STAT_DEV_WIDTH),
      readUnsignedBig(view, STAT_MODE, STAT_MODE_WIDTH),
      readUnsignedBig(view, STAT_NLINK, STAT_NLINK_WIDTH),
      readUnsignedBig(view, STAT_UID, STAT_UID_WIDTH),
      readUnsignedBig(view, STAT_GID, STAT_GID_WIDTH),
      readUnsignedBig(view, STAT_RDEV, STAT_RDEV_WIDTH),
      readSignedBig(view, STAT_BLKSIZE, STAT_BLKSIZE_WIDTH),
      readUnsignedBig(view, STAT_INO, STAT_INO_WIDTH),
      readSignedBig(view, STAT_SIZE, STAT_SIZE_WIDTH),
      readSignedBig(view, STAT_BLOCKS, STAT_BLOCKS_WIDTH),
      atimeNs / 1000000n,
      mtimeNs / 1000000n,
      ctimeNs / 1000000n,
      birthtimeNs / 1000000n,
    );
    this.atimeNs = atimeNs;
    this.mtimeNs = mtimeNs;
    this.ctimeNs = ctimeNs;
    this.birthtimeNs = birthtimeNs;
  }
}

export class StatFs<T extends bigint | number = number> {
  readonly type: T;
  readonly bsize: T;
  readonly blocks: T;
  readonly bfree: T;
  readonly bavail: T;
  readonly files: T;
  readonly ffree: T;
  readonly frsize: T;

  constructor(
    type: T,
    bsize: T,
    blocks: T,
    bfree: T,
    bavail: T,
    files: T,
    ffree: T,
    frsize: T,
  ) {
    this.type = type;
    this.bsize = bsize;
    this.blocks = blocks;
    this.bfree = bfree;
    this.bavail = bavail;
    this.files = files;
    this.ffree = ffree;
    this.frsize = frsize;
  }
}

function readStatFsNumber(view: DataView): StatFs<number> {
  return new StatFs<number>(
    readUnsignedNum(view, STATFS_TYPE, STATFS_TYPE_WIDTH),
    readUnsignedNum(view, STATFS_BSIZE, STATFS_BSIZE_WIDTH),
    readUnsignedNum(view, STATFS_BLOCKS, STATFS_BLOCKS_WIDTH),
    readUnsignedNum(view, STATFS_BFREE, STATFS_BFREE_WIDTH),
    readUnsignedNum(view, STATFS_BAVAIL, STATFS_BAVAIL_WIDTH),
    readUnsignedNum(view, STATFS_FILES, STATFS_FILES_WIDTH),
    readUnsignedNum(view, STATFS_FFREE, STATFS_FFREE_WIDTH),
    readUnsignedNum(view, STATFS_FRSIZE, STATFS_FRSIZE_WIDTH),
  );
}

function readStatFsBigInt(view: DataView): StatFs<bigint> {
  return new StatFs<bigint>(
    readUnsignedBig(view, STATFS_TYPE, STATFS_TYPE_WIDTH),
    readUnsignedBig(view, STATFS_BSIZE, STATFS_BSIZE_WIDTH),
    readUnsignedBig(view, STATFS_BLOCKS, STATFS_BLOCKS_WIDTH),
    readUnsignedBig(view, STATFS_BFREE, STATFS_BFREE_WIDTH),
    readUnsignedBig(view, STATFS_BAVAIL, STATFS_BAVAIL_WIDTH),
    readUnsignedBig(view, STATFS_FILES, STATFS_FILES_WIDTH),
    readUnsignedBig(view, STATFS_FFREE, STATFS_FFREE_WIDTH),
    readUnsignedBig(view, STATFS_FRSIZE, STATFS_FRSIZE_WIDTH),
  );
}

export interface StatOptions {
  bigint?: boolean;
  throwIfNoEntry?: boolean;
}

export function validateStatOptions(options: unknown): {
  readonly bigint: boolean;
  readonly throwIfNoEntry: boolean;
} {
  if (options === undefined || options === null)
    return { bigint: false, throwIfNoEntry: true };
  if (typeof options !== "object" || Array.isArray(options))
    throw fsInvalidArgType("options", "of type object", options);
  return {
    bigint: Reflect.get(options, "bigint") === true,
    throwIfNoEntry: Reflect.get(options, "throwIfNoEntry") !== false,
  };
}

export function statPathSync(
  operation: "stat" | "lstat",
  path: PathArgument,
  bigint: boolean,
  throwIfNoEntry: boolean,
): Stats | BigIntStats | undefined {
  const status = call(operation, path.bytes, statScratch);
  if ((status === -ERR_ENOENT || status === -ERR_ENOTDIR) && !throwIfNoEntry)
    return undefined;
  checked(status, operation, path);
  return bigint ? new BigIntStats(statScratchView) : statsFromScratch();
}

export function fstatFdSync(
  handle: number,
  bigint: boolean,
): Stats | BigIntStats {
  checked(call("fstat", handle, statScratch), "fstat");
  return bigint ? new BigIntStats(statScratchView) : statsFromScratch();
}

export function statfsPathSync(
  source: PathArgument,
  bigint: boolean,
): StatFs<number> | StatFs<bigint> {
  checked(call("statfs", source.bytes, statfsScratch), "statfs", source);
  return bigint
    ? readStatFsBigInt(statfsScratchView)
    : readStatFsNumber(statfsScratchView);
}

export async function statPathAsync(
  operation: "stat" | "lstat",
  path: PathArgument,
  bigint: boolean,
  throwIfNoEntry: boolean,
): Promise<Stats | BigIntStats | undefined> {
  const buffer = new Uint8Array(STAT_SIZEOF);
  const status = await callAsync(operation, path.bytes, buffer);
  if ((status === -ERR_ENOENT || status === -ERR_ENOTDIR) && !throwIfNoEntry)
    return undefined;
  checked(status, operation, path);
  const view = new DataView(buffer.buffer);
  return bigint ? new BigIntStats(view) : new Stats(view);
}

export async function fstatFdAsync(
  handle: number,
  bigint: boolean,
): Promise<Stats | BigIntStats> {
  const buffer = new Uint8Array(STAT_SIZEOF);
  const status = await callAsync("fstat", handle, buffer);
  checked(status, "fstat");
  const view = new DataView(buffer.buffer);
  return bigint ? new BigIntStats(view) : new Stats(view);
}

export async function statfsPathAsync(
  source: PathArgument,
  bigint: boolean,
): Promise<StatFs<number> | StatFs<bigint>> {
  const buffer = new Uint8Array(STATFS_SIZEOF);
  const status = await callAsync("statfs", source.bytes, buffer);
  checked(status, "statfs", source);
  const view = new DataView(buffer.buffer);
  return bigint ? readStatFsBigInt(view) : readStatFsNumber(view);
}

export function statSync(
  path: PathLike,
  options?: StatOptions,
): Stats | BigIntStats | undefined {
  if (options === undefined) {
    const rawBytes = pathBytesScratch(path);
    const status = call("stat", rawBytes, statScratch);
    if (status >= 0) return statsFromScratch();
    checked(status, "stat", pathArgument(path));
  }
  const source = pathArgument(path);
  const validated = validateStatOptions(options);
  return statPathSync(
    "stat",
    source,
    validated.bigint,
    validated.throwIfNoEntry,
  );
}

export function lstatSync(
  path: PathLike,
  options?: StatOptions,
): Stats | BigIntStats | undefined {
  if (options === undefined) {
    const rawBytes = pathBytesScratch(path);
    const status = call("lstat", rawBytes, statScratch);
    if (status >= 0) return statsFromScratch();
    checked(status, "lstat", pathArgument(path));
  }
  const source = pathArgument(path);
  const validated = validateStatOptions(options);
  return statPathSync(
    "lstat",
    source,
    validated.bigint,
    validated.throwIfNoEntry,
  );
}

export function fstatSync(
  handle: number,
  options?: StatOptions,
): Stats | BigIntStats {
  const descriptor = fd(handle);
  const validated = validateStatOptions(options);
  return fstatFdSync(descriptor, validated.bigint);
}

export function statfsSync(
  path: PathLike,
  options?: { bigint?: boolean },
): StatFs<number> | StatFs<bigint> {
  const source = pathArgument(path);
  const validated = validateStatOptions(options);
  return statfsPathSync(source, validated.bigint);
}
