import { invalidArgument } from "./coded-errors.ts";
import {
  c,
  call,
  checked,
  fd,
  FileKind,
  pathArgument,
  posixWord,
  type PathLike,
} from "./fs-common.ts";

function timestamp(view: DataView, field: string): bigint {
  const at = c("TINT_STAT_" + field);
  if (at === 0) return 0n;
  return (
    view.getBigInt64(at, true) * 1000000000n + view.getBigInt64(at + 8, true)
  );
}

class StatResult<T extends number | bigint> extends FileKind {
  override readonly mode: T;
  readonly dev: T;
  readonly ino: T;
  readonly nlink: T;
  readonly uid: T;
  readonly gid: T;
  readonly rdev: T;
  readonly size: T;
  readonly blksize: T;
  readonly blocks: T;
  readonly atimeMs: T;
  readonly mtimeMs: T;
  readonly ctimeMs: T;
  readonly birthtimeMs: T;
  readonly atime: Date;
  readonly mtime: Date;
  readonly ctime: Date;
  readonly birthtime: Date;

  constructor(
    view: DataView,
    toField: (v: bigint) => T,
    toTime: (v: bigint) => T,
  ) {
    const mode = toField(posixWord(view, "STAT", "MODE"));
    super(mode);
    this.mode = mode;
    this.dev = toField(posixWord(view, "STAT", "DEV"));
    this.ino = toField(posixWord(view, "STAT", "INO"));
    this.nlink = toField(posixWord(view, "STAT", "NLINK"));
    this.uid = toField(posixWord(view, "STAT", "UID"));
    this.gid = toField(posixWord(view, "STAT", "GID"));
    this.rdev = toField(posixWord(view, "STAT", "RDEV"));
    this.size = toField(posixWord(view, "STAT", "SIZE", true));
    this.blksize = toField(posixWord(view, "STAT", "BLKSIZE", true));
    this.blocks = toField(posixWord(view, "STAT", "BLOCKS", true));
    const a = timestamp(view, "ATIME"),
      m = timestamp(view, "MTIME");
    const ctime = timestamp(view, "CTIME"),
      birth = timestamp(view, "BIRTHTIME");
    this.atimeMs = toTime(a);
    this.mtimeMs = toTime(m);
    this.ctimeMs = toTime(ctime);
    this.birthtimeMs = toTime(birth);
    this.atime = new Date(Math.round(Number(a) / 1e6));
    this.mtime = new Date(Math.round(Number(m) / 1e6));
    this.ctime = new Date(Math.round(Number(ctime) / 1e6));
    this.birthtime = new Date(Math.round(Number(birth) / 1e6));
  }
}
export class Stats extends StatResult<number> {
  constructor(
    view: DataView = new DataView(new ArrayBuffer(c("TINT_STAT_SIZEOF"))),
  ) {
    super(
      view,
      (value) => Number(value),
      (value) => Number(value) / 1e6,
    );
  }
}
export class BigIntStats extends StatResult<bigint> {
  readonly atimeNs: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly birthtimeNs: bigint;
  constructor(
    view: DataView = new DataView(new ArrayBuffer(c("TINT_STAT_SIZEOF"))),
  ) {
    super(
      view,
      (value) => value,
      (value) => value / 1000000n,
    );
    this.atimeNs = timestamp(view, "ATIME");
    this.mtimeNs = timestamp(view, "MTIME");
    this.ctimeNs = timestamp(view, "CTIME");
    this.birthtimeNs = timestamp(view, "BIRTHTIME");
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
  constructor(view: DataView, convert: (word: bigint) => T) {
    this.type = convert(posixWord(view, "STATFS", "TYPE"));
    this.bsize = convert(posixWord(view, "STATFS", "BSIZE"));
    this.blocks = convert(posixWord(view, "STATFS", "BLOCKS"));
    this.bfree = convert(posixWord(view, "STATFS", "BFREE"));
    this.bavail = convert(posixWord(view, "STATFS", "BAVAIL"));
    this.files = convert(posixWord(view, "STATFS", "FILES"));
    this.ffree = convert(posixWord(view, "STATFS", "FFREE"));
  }
}

export interface StatOptions {
  bigint?: boolean;
  throwIfNoEntry?: boolean;
}
function stats(
  operation: string,
  value: PathLike | number,
  options?: StatOptions,
): Stats | BigIntStats | undefined {
  const bytes = new Uint8Array(c("TINT_STAT_SIZEOF"));
  let status: number;
  if (operation === "fstat" && typeof value === "number") {
    status = call(operation, fd(value), bytes);
    checked(status, operation);
  } else {
    if (typeof value === "number")
      throw invalidArgument("path", "a string, Buffer, or URL", value);
    const path = pathArgument(value);
    status = call(operation, path.bytes, bytes);
    if (
      (status === -c("ENOENT") || status === -c("ENOTDIR")) &&
      options?.throwIfNoEntry === false
    )
      return undefined;
    checked(status, operation, path);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return options?.bigint === true ? new BigIntStats(view) : new Stats(view);
}

export function statSync(
  path: PathLike,
  options?: StatOptions,
): Stats | BigIntStats | undefined {
  return stats("stat", path, options);
}
export function lstatSync(
  path: PathLike,
  options?: StatOptions,
): Stats | BigIntStats | undefined {
  return stats("lstat", path, options);
}
export function fstatSync(
  handle: number,
  options?: StatOptions,
): Stats | BigIntStats {
  const result = stats("fstat", fd(handle), options);
  if (result === undefined) throw new Error("Invalid fstat result");
  return result;
}
export function statfsSync(
  path: PathLike,
  options?: { bigint?: boolean },
): StatFs<number> | StatFs<bigint> {
  const source = pathArgument(path);
  const bytes = new Uint8Array(c("TINT_STATFS_SIZEOF"));
  checked(call("statfs", source.bytes, bytes), "statfs", source);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return options?.bigint === true
    ? new StatFs<bigint>(view, (value) => value)
    : new StatFs<number>(view, (value) => Number(value));
}
