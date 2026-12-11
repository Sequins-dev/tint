import { Buffer } from "node:buffer";
import { abortError, codedError, fsSystemError } from "./coded-errors.ts";
import {
  call,
  checked,
  constants,
  ERR_EEXIST,
  ERR_EIO,
  ERR_EISDIR,
  ERR_ELOOP,
  ERR_ENAMETOOLONG,
  ERR_ENOENT,
  ERR_ENOSYS,
  ERR_ENOTDIR,
  ERR_ENOTSUP,
  ERR_EINVAL,
  fd,
  FileKind,
  fsFileTooLarge,
  fsInvalidArgType,
  fsInvalidArgValue,
  fsInvalidPropType,
  fsOutOfRange,
  integer,
  IS_DARWIN,
  joinBytes,
  mode,
  openFlags,
  PATH_MAX,
  pathArgument,
  utf8Decoder,
  type PathArgument,
  type PathLike,
} from "./fs-common.ts";
import { fsScan, fsScanNames, fsVector } from "./fs-syscalls.ts";
import {
  callAsync,
  checkedAsync,
  fsCopyFileOffload,
  fsPromise,
  scanAsync,
  vectorAsync,
} from "./fs-turn.ts";
import {
  fstatFdAsync,
  fstatFdSync,
  fstatSync,
  lstatSync,
  statfsPathAsync,
  statfsPathSync,
  statfsSync,
  statPathAsync,
  statPathSync,
  statSync,
  validateStatOptions,
  Stats,
  BigIntStats,
  StatFs,
} from "./fs-stats.ts";
import { dirname, resolve, sep } from "./path.ts";

export {
  constants,
  fstatSync,
  lstatSync,
  statSync,
  statfsSync,
  Stats,
  BigIntStats,
  StatFs,
};

const K_IO_MAX_LENGTH = 0x7fffffff;
const K_READ_FILE_UNKNOWN_BUFFER_LENGTH = 8192;

export type Position = number | bigint | null;
export type Bytes = ArrayBufferView;
export interface ReadOptions {
  offset?: number | undefined;
  length?: number | undefined;
  position?: Position | undefined;
}
export interface FileReadOptions extends ReadOptions {
  buffer?: Bytes;
}
export interface FileOptions {
  encoding?: string | null;
  flag?: string | number;
  mode?: string | number;
  flush?: boolean;
  signal?: AbortSignal;
}
export type FileEncoding = FileOptions | string | null;
export interface DirectoryOptions {
  encoding?: string | null | undefined;
  withFileTypes?: boolean;
  recursive?: boolean | undefined;
}

export function validatePosition(value: unknown): number {
  if (value === null || value === undefined) return -1;
  if (typeof value === "bigint") {
    const offset = Number(value);
    return integer(offset, "position", -1, Number.MAX_SAFE_INTEGER);
  }
  return integer(value, "position", -1, Number.MAX_SAFE_INTEGER);
}

export function byteWindow(view: unknown, name = "buffer"): Uint8Array {
  if (view instanceof Uint8Array) return view;
  if (ArrayBuffer.isView(view))
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  throw fsInvalidArgType(
    name,
    "an instance of Buffer, TypedArray, or DataView",
    view,
  );
}

export function validateFileData(data: unknown, selected?: string): Uint8Array {
  if (typeof data === "string") return Buffer.from(data, selected);
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data))
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw fsInvalidArgType(
    "data",
    "of type string or an instance of Buffer, TypedArray, or DataView",
    data,
  );
}

function rangeFromObject(bytes: Uint8Array, settings: object): Uint8Array {
  const rawOffset: unknown = Reflect.get(settings, "offset");
  const rawLength: unknown = Reflect.get(settings, "length");
  const start = integer(rawOffset ?? 0, "offset", 0, bytes.length);
  const length = integer(
    rawLength ?? bytes.length - start,
    "length",
    0,
    bytes.length - start,
  );
  return start === 0 && length === bytes.length
    ? bytes
    : bytes.subarray(start, start + length);
}

export function validateReadRange(
  buffer: unknown,
  offset: unknown,
  length: unknown,
  at: unknown,
  argCount: number,
): { readonly slice: Uint8Array; readonly where: number } {
  const bytes = byteWindow(buffer);
  if (typeof offset === "object" && offset !== null) {
    const slice = rangeFromObject(bytes, offset);
    return {
      slice,
      where: validatePosition(Reflect.get(offset, "position")),
    };
  }
  if (argCount <= 3) {
    if (offset === undefined || offset === null)
      return { slice: bytes, where: -1 };
    throw fsInvalidArgType("options", "of type object", offset);
  }
  const start =
    offset === undefined || offset === null
      ? 0
      : integer(offset, "offset", 0, bytes.length);
  const len =
    length === undefined || length === null
      ? 0
      : integer(length, "length", 0, bytes.length - start);
  const where = validatePosition(at);
  const slice =
    start === 0 && len === bytes.length
      ? bytes
      : bytes.subarray(start, start + len);
  return { slice, where };
}

export function validateWriteArgs(
  data: unknown,
  offset: unknown,
  length: unknown,
  at: unknown,
): { readonly slice: Uint8Array; readonly where: number } {
  if (typeof data === "string") {
    const enc =
      typeof length === "string" ? validateEncoding(length) : undefined;
    const bytes = Buffer.from(data, enc);
    const rawWhere: unknown =
      typeof offset === "object" && offset !== null
        ? Reflect.get(offset, "position")
        : offset;
    return { slice: bytes, where: validatePosition(rawWhere) };
  }
  const bytes = byteWindow(data);
  if (typeof offset === "object" && offset !== null) {
    const slice = rangeFromObject(bytes, offset);
    return {
      slice,
      where: validatePosition(Reflect.get(offset, "position")),
    };
  }
  const start =
    offset === undefined || offset === null
      ? 0
      : integer(offset, "offset", 0, bytes.length);
  const len =
    length === undefined || length === null
      ? bytes.length - start
      : integer(length, "length", 0, bytes.length - start);
  const slice =
    start === 0 && len === bytes.length
      ? bytes
      : bytes.subarray(start, start + len);
  return { slice, where: validatePosition(at) };
}

export function validateFileOptions(options: unknown): {
  readonly encoding: unknown;
  readonly flag: unknown;
  readonly mode: unknown;
  readonly flush: boolean;
  readonly signal: unknown;
} {
  if (options == null)
    return {
      encoding: undefined,
      flag: undefined,
      mode: undefined,
      flush: false,
      signal: undefined,
    };
  if (typeof options === "string")
    return {
      encoding: options,
      flag: undefined,
      mode: undefined,
      flush: false,
      signal: undefined,
    };
  if (typeof options !== "object" || Array.isArray(options))
    throw fsInvalidArgType("options", "of type object or string", options);
  const flush: unknown = Reflect.get(options, "flush");
  if (flush !== undefined && typeof flush !== "boolean")
    throw fsInvalidPropType("options.flush", "of type boolean", flush);
  return {
    encoding: Reflect.get(options, "encoding"),
    flag: Reflect.get(options, "flag"),
    mode: Reflect.get(options, "mode"),
    flush: flush === true,
    signal: Reflect.get(options, "signal"),
  };
}

export function validateEncoding(
  value: unknown,
  allowBuffer = false,
): string | undefined {
  if (value == null) return undefined;
  if (typeof value !== "string")
    throw fsInvalidArgValue("encoding", value, "is invalid encoding");
  if (value === "buffer") {
    if (allowBuffer) return value;
    throw codedError(
      new TypeError("Unknown encoding: buffer"),
      "ERR_UNKNOWN_ENCODING",
    );
  }
  if (!Buffer.isEncoding(value))
    throw fsInvalidArgValue("encoding", value, "is invalid encoding");
  return value;
}

export function validateDirectoryOptions(options: unknown): {
  readonly encoding: unknown;
  readonly withFileTypes: boolean;
  readonly recursive: boolean;
} {
  if (options === undefined || options === null)
    return { encoding: undefined, withFileTypes: false, recursive: false };
  if (typeof options === "string")
    return { encoding: options, withFileTypes: false, recursive: false };
  if (typeof options !== "object" || Array.isArray(options))
    throw fsInvalidArgType("options", "of type object or string", options);
  return {
    encoding: Reflect.get(options, "encoding"),
    withFileTypes: Reflect.get(options, "withFileTypes") === true,
    recursive: Reflect.get(options, "recursive") === true,
  };
}

export function validateSymlinkType(type: unknown): void {
  if (
    type === undefined ||
    type === null ||
    type === "dir" ||
    type === "file" ||
    type === "junction"
  )
    return;
  throw fsInvalidArgValue(
    "type",
    type,
    "must be one of: 'dir', 'file', 'junction', null, undefined",
  );
}

export function validateMkdirOptions(options: unknown): {
  readonly recursive: boolean;
  readonly permissions: number;
} {
  if (options === undefined || options === null)
    return { recursive: false, permissions: 0o777 };
  if (typeof options === "number" || typeof options === "string")
    return { recursive: false, permissions: mode(options, 0o777, "mode") };
  if (typeof options !== "object" || Array.isArray(options))
    throw fsInvalidArgType("options", "of type object", options);
  const recursive = validateBooleanProperty(
    Reflect.get(options, "recursive"),
    "options.recursive",
    false,
  );
  const permissions = mode(Reflect.get(options, "mode"), 0o777, "options.mode");
  return { recursive, permissions };
}

export function validateTruncateLength(length: unknown): number {
  if (length === undefined || length === null) return 0;
  return Math.max(
    0,
    integer(length, "len", -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
  );
}

export function validateOwner(value: unknown, key: string): number {
  const parsed = integer(value, key, -1, 0xffffffff);
  return parsed === -1 ? 0xffffffff : parsed;
}

export function validateTimeSeconds(value: unknown, name: string): number {
  const time =
    value instanceof Date
      ? value.getTime() / 1000
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : value;
  if (typeof time !== "number" || !Number.isFinite(time))
    throw fsInvalidArgType(
      name,
      "of type number or string or an instance of Date",
      value,
    );
  return time < 0 && !(value instanceof Date) ? Date.now() / 1000 : time;
}

export function validateVectorViews(views: unknown): Uint8Array[] {
  if (!Array.isArray(views))
    throw fsInvalidArgType("buffers", "an instance of Array", views);
  const windows: Uint8Array[] = [];
  for (let i = 0; i < views.length; i++)
    windows.push(byteWindow(views[i], "buffers[" + String(i) + "]"));
  return windows;
}

function encoded(
  bytes: Uint8Array,
  selected: string | undefined,
  defaultEncoding?: string,
): string | Buffer {
  if (
    selected === "buffer" ||
    (selected === undefined && defaultEncoding === undefined)
  )
    return Buffer.from(bytes);
  const effective = selected ?? defaultEncoding;
  if (effective === "utf8" || effective === "utf-8")
    return utf8Decoder.decode(bytes);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
    effective,
  );
}

export function performOpenSync(
  file: PathArgument,
  flags: number,
  permissions: number,
): number {
  return checked(call("open", file.bytes, flags, permissions), "open", file);
}

export function openSync(
  path: PathLike,
  flags: string | number = "r",
  permissions?: string | number,
): number {
  const file = pathArgument(path);
  const parsedFlags = openFlags(flags);
  const parsedMode = mode(permissions, 0o666, "mode");
  return performOpenSync(file, parsedFlags, parsedMode);
}

export function performCloseSync(handle: number): void {
  checked(call("close", handle), "close");
}

export function closeSync(handle: number): void {
  performCloseSync(fd(handle));
}

export function performAccessSync(file: PathArgument, flags: number): void {
  checked(call("access", file.bytes, flags), "access", file);
}

export function accessSync(
  path: PathLike,
  flags: number = constants.F_OK,
): void {
  const file = pathArgument(path);
  const parsed = integer(flags, "mode", 0, 7);
  performAccessSync(file, parsed);
}

export function existsSync(path: PathLike): boolean {
  try {
    accessSync(path);
    return true;
  } catch {
    return false;
  }
}

export function performReadSync(
  handle: number,
  slice: Uint8Array,
  where: number,
): number {
  if (slice.length === 0) return 0;
  return checked(call("read", handle, slice, where), "read");
}

export function readSync(
  handle: number,
  buffer: Bytes,
  offset?: number | ReadOptions,
  length?: number,
  at?: Position,
): number {
  const descriptor = fd(handle);
  const { slice, where } = validateReadRange(
    buffer,
    offset,
    length,
    at,
    arguments.length,
  );
  return performReadSync(descriptor, slice, where);
}

export function performWriteSync(
  handle: number,
  slice: Uint8Array,
  where: number,
): number {
  return checked(call("write", handle, slice, where), "write");
}

export function writeSync(
  handle: number,
  data: Bytes | string,
  offset?: number | ReadOptions | bigint | null,
  length?: number | string,
  at?: Position,
): number {
  const descriptor = fd(handle);
  const { slice, where } = validateWriteArgs(data, offset, length, at);
  return performWriteSync(descriptor, slice, where);
}

export function performVectorSync(
  descriptor: number,
  windows: readonly Uint8Array[],
  where: number,
  writing: boolean,
): number {
  if (windows.length === 0) return 0;
  return checked(
    fsVector(descriptor, windows, where, writing),
    writing ? "writev" : "readv",
  );
}

export function readvSync(
  handle: number,
  buffers: readonly Bytes[],
  at?: Position,
): number {
  const descriptor = fd(handle);
  const windows = validateVectorViews(buffers);
  const where = validatePosition(at);
  return performVectorSync(descriptor, windows, where, false);
}

export function writevSync(
  handle: number,
  buffers: readonly Bytes[],
  at?: Position,
): number {
  const descriptor = fd(handle);
  const windows = validateVectorViews(buffers);
  const where = validatePosition(at);
  return performVectorSync(descriptor, windows, where, true);
}

export function fsyncSync(handle: number): void {
  checked(call("fsync", fd(handle)), "fsync");
}

export function fdatasyncSync(handle: number): void {
  checked(call("fdatasync", fd(handle)), "fdatasync");
}

export function performFtruncateSync(handle: number, length: number): void {
  checked(call("ftruncate", handle, length), "ftruncate");
}

export function ftruncateSync(handle: number, length = 0): void {
  performFtruncateSync(fd(handle), validateTruncateLength(length));
}

export function performTruncateSync(
  target: PathArgument | number,
  length: number,
): void {
  if (typeof target === "number") {
    performFtruncateSync(target, length);
    return;
  }
  checked(call("truncate", target.bytes, length), "truncate", target);
}

export function truncateSync(path: PathLike | number, length = 0): void {
  const target = typeof path === "number" ? fd(path) : pathArgument(path);
  const parsed = validateTruncateLength(length);
  performTruncateSync(target, parsed);
}

export function readFileDescriptorSync(
  handle: number,
  selected: string | undefined,
): string | Buffer {
  const info = fstatFdSync(handle, false);
  if (info.isDirectory()) checked(-ERR_EISDIR, "read");
  const size = Number(info.size);
  if (info.isFile() && size > 0) {
    if (size > K_IO_MAX_LENGTH) throw fsFileTooLarge(size);
    const buffer = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      const target = offset === 0 ? buffer : buffer.subarray(offset);
      const count = checked(call("read", handle, target, -1), "read");
      if (count === 0) break;
      offset += count;
    }
    const result = offset < size ? buffer.subarray(0, offset) : buffer;
    return selected === undefined ? result : result.toString(selected);
  }
  const first = Buffer.allocUnsafe(K_READ_FILE_UNKNOWN_BUFFER_LENGTH);
  const firstCount = checked(call("read", handle, first, -1), "read");
  if (firstCount === 0) return selected === undefined ? Buffer.alloc(0) : "";
  const second = Buffer.allocUnsafe(65536);
  const secondCount = checked(call("read", handle, second, -1), "read");
  if (secondCount === 0) {
    let result: Buffer;
    if (firstCount === first.length) result = first;
    else {
      result = Buffer.allocUnsafe(firstCount);
      result.set(first.subarray(0, firstCount));
    }
    return selected === undefined ? result : result.toString(selected);
  }
  const blocks: Uint8Array[] = [
    first.subarray(0, firstCount),
    second.subarray(0, secondCount),
  ];
  let total = firstCount + secondCount;
  for (;;) {
    const chunk = Buffer.allocUnsafe(65536);
    const count = checked(call("read", handle, chunk, -1), "read");
    if (count === 0) break;
    total += count;
    if (total > K_IO_MAX_LENGTH) throw fsFileTooLarge(total);
    blocks.push(chunk.subarray(0, count));
  }
  const result = Buffer.concat(blocks, total);
  return selected === undefined ? result : result.toString(selected);
}

export function performReadFileSync(
  target: PathArgument | number,
  flags: number,
  selected: string | undefined,
): string | Buffer {
  const opened = typeof target !== "number";
  const handle =
    typeof target === "number" ? target : performOpenSync(target, flags, 0o666);
  try {
    return readFileDescriptorSync(handle, selected);
  } finally {
    if (opened) performCloseSync(handle);
  }
}

export function readFileSync(
  path: PathLike | number,
  options?: FileEncoding,
): string | Buffer {
  const settings = validateFileOptions(options);
  const selected = validateEncoding(settings.encoding);
  const flags = openFlags(settings.flag ?? "r");
  const target = typeof path === "number" ? fd(path) : pathArgument(path);
  return performReadFileSync(target, flags, selected);
}

export function writeAllBytesSync(handle: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.length) {
    const slice = offset === 0 ? bytes : bytes.subarray(offset);
    const count = checked(call("write", handle, slice, -1), "write");
    if (count === 0) checked(-ERR_EIO, "write");
    offset += count;
  }
}

export function performWriteFileSync(
  target: PathArgument | number,
  bytes: Uint8Array,
  flags: number,
  permissions: number,
  flush: boolean,
): void {
  const opened = typeof target !== "number";
  const handle =
    typeof target === "number"
      ? target
      : performOpenSync(target, flags, permissions);
  try {
    writeAllBytesSync(handle, bytes);
    if (flush) checked(call("fsync", handle), "fsync");
  } finally {
    if (opened) performCloseSync(handle);
  }
}

function writeFile(
  path: PathLike | number,
  data: Bytes | string,
  options: FileEncoding | undefined,
  append: boolean,
): void {
  const settings = validateFileOptions(options);
  const selected = validateEncoding(settings.encoding);
  const bytes = validateFileData(data, selected);
  const flags = openFlags(settings.flag ?? (append ? "a" : "w"));
  const permissions = mode(settings.mode, 0o666, "options.mode");
  const target = typeof path === "number" ? fd(path) : pathArgument(path);
  performWriteFileSync(
    target,
    bytes,
    flags,
    permissions,
    settings.flush === true,
  );
}

export function writeFileSync(
  path: PathLike | number,
  data: Bytes | string,
  options?: FileEncoding,
): void {
  writeFile(path, data, options, false);
}

export function appendFileSync(
  path: PathLike | number,
  data: Bytes | string,
  options?: FileEncoding,
): void {
  writeFile(path, data, options, true);
}

export function performMkdirSync(
  source: PathArgument,
  recursive: boolean,
  permissions: number,
): string | undefined {
  const status = call("mkdir", source.bytes, permissions);
  if (!recursive) {
    checked(status, "mkdir", source);
    return undefined;
  }
  if (status >= 0) return source.text;
  if (
    status === -ERR_EEXIST &&
    statPathSync("stat", source, false, false)?.isDirectory() === true
  )
    return undefined;
  if (status !== -ERR_ENOENT) checked(status, "mkdir", source);
  const parent = dirname(source.text);
  if (parent === source.text) checked(status, "mkdir", source);
  const first = performMkdirSync(pathArgument(parent), true, permissions);
  const retried = call("mkdir", source.bytes, permissions);
  if (
    retried === -ERR_EEXIST &&
    statPathSync("stat", source, false, false)?.isDirectory() === true
  )
    return first;
  checked(retried, "mkdir", source);
  return first ?? source.text;
}

export function mkdirSync(
  path: PathLike,
  options?: { recursive?: boolean; mode?: string | number } | number | string,
): string | undefined {
  const source = pathArgument(path);
  const { recursive, permissions } = validateMkdirOptions(options);
  return performMkdirSync(source, recursive, permissions);
}

export function performMkdtempSync(
  source: PathArgument,
  selected: string | undefined,
): string | Buffer {
  const template = new Uint8Array(source.bytes.length + 6);
  const length = source.bytes.length - 1;
  template.set(source.bytes.subarray(0, length));
  template.fill(88, length, length + 6);
  const templateArg: PathArgument = {
    bytes: template,
    text: source.text + "XXXXXX",
  };
  checked(call("mkdtemp", template), "mkdtemp", templateArg);
  return encoded(template.subarray(0, -1), selected, "utf8");
}

export function mkdtempSync(
  prefix: PathLike,
  options?: string | { encoding?: string | null },
): string | Buffer {
  const source = pathArgument(prefix, "prefix");
  const settings = validateDirectoryOptions(options);
  const selected = validateEncoding(settings.encoding, true);
  return performMkdtempSync(source, selected);
}

function directoryMode(kind: number): number {
  switch (kind) {
    case 8:
      return constants.S_IFREG;
    case 4:
      return constants.S_IFDIR;
    case 6:
      return constants.S_IFBLK;
    case 2:
      return constants.S_IFCHR;
    case 1:
      return constants.S_IFIFO;
    case 10:
      return constants.S_IFLNK;
    case 12:
      return constants.S_IFSOCK;
    default:
      return 0;
  }
}

interface Entry {
  readonly name: Uint8Array;
  readonly mode: number;
}

const scanScratch = new Uint8Array(65536);
const scanNameScratch = new Uint8Array(65536);

function scanPath(
  source: PathArgument,
  syscall = "scandir",
  includePath = true,
): Entry[] {
  let bytes: Uint8Array = scanScratch;
  let length = checked(
    fsScan(source.bytes, bytes),
    syscall,
    includePath ? source : undefined,
  );
  if (length > bytes.length) {
    bytes = new Uint8Array(length);
    length = checked(
      fsScan(source.bytes, bytes),
      syscall,
      includePath ? source : undefined,
    );
  }
  const result: Entry[] = [];
  const bare = source.bytes.subarray(0, -1);
  for (let i = 0; i < length;) {
    const kind = bytes[i] ?? 0;
    const width = (bytes[i + 1] ?? 0) + ((bytes[i + 2] ?? 0) << 8);
    const name = bytes.subarray(i + 3, i + 3 + width);
    i += 3 + width;
    const known = directoryMode(kind);
    result.push({
      name,
      mode:
        known === 0
          ? Number(lstatSync(joinBytes(bare, name))?.mode ?? 0)
          : known,
    });
  }
  return result;
}

function scanUtf8Names(
  source: PathArgument,
  syscall = "scandir",
  includePath = true,
): string[] {
  let bytes: Uint8Array = scanScratch;
  let length = checked(
    fsScanNames(source.bytes, bytes),
    syscall,
    includePath ? source : undefined,
  );
  if (length === 0) return [];
  if (length > bytes.length) {
    bytes = new Uint8Array(length);
    length = checked(
      fsScanNames(source.bytes, bytes),
      syscall,
      includePath ? source : undefined,
    );
    if (length === 0) return [];
  }
  return utf8Decoder.decode(bytes.subarray(0, length)).split("\0");
}

function scanUtf8Dirents(
  source: PathArgument,
  syscall = "scandir",
  includePath = true,
): Dirent[] {
  let bytes: Uint8Array = scanScratch;
  let length = checked(
    fsScan(source.bytes, bytes),
    syscall,
    includePath ? source : undefined,
  );
  if (length === 0) return [];
  if (length > bytes.length) {
    bytes = new Uint8Array(length);
    length = checked(
      fsScan(source.bytes, bytes),
      syscall,
      includePath ? source : undefined,
    );
    if (length === 0) return [];
  }
  const kinds: number[] = [];
  const bare = source.bytes.subarray(0, -1);
  let nameBuf: Uint8Array =
    length <= scanNameScratch.length ? scanNameScratch : new Uint8Array(length);
  let nameOffset = 0;
  for (let i = 0; i < length;) {
    const kind = bytes[i] ?? 0;
    const width = (bytes[i + 1] ?? 0) + ((bytes[i + 2] ?? 0) << 8);
    const nameStart = i + 3;
    const nameEnd = nameStart + width;
    i = nameEnd;
    if (kinds.length > 0) nameBuf[nameOffset++] = 0;
    nameBuf.set(bytes.subarray(nameStart, nameEnd), nameOffset);
    nameOffset += width;
    const known = directoryMode(kind);
    kinds.push(
      known === 0
        ? Number(
            lstatSync(joinBytes(bare, bytes.subarray(nameStart, nameEnd)))
              ?.mode ?? 0,
          )
        : known,
    );
  }
  const names = utf8Decoder.decode(nameBuf.subarray(0, nameOffset)).split("\0");
  const parent = source.text;
  const items: Dirent[] = [];
  for (let i = 0; i < kinds.length; i++) {
    const name = names[i];
    const modeValue = kinds[i];
    if (name !== undefined && modeValue !== undefined)
      items.push(new Dirent(name, parent, modeValue));
  }
  return items;
}

export class Dirent extends FileKind {
  readonly name: string | Buffer;
  readonly parentPath: string;
  readonly #kind: number;
  constructor(name: string | Buffer, parentPath: string, kind: number) {
    super();
    this.name = name;
    this.parentPath = parentPath;
    this.#kind = kind;
  }
  protected override _kindMode(): number {
    return this.#kind;
  }
}

export class Dir {
  readonly path: string;
  readonly #entries: readonly Dirent[];
  #offset = 0;
  #closed = false;
  constructor(path: string, entries: readonly Dirent[]) {
    this.path = path;
    this.#entries = entries;
  }
  #check(): void {
    if (this.#closed)
      throw codedError(
        new Error("Directory handle was closed"),
        "ERR_DIR_CLOSED",
      );
  }
  readSync(): Dirent | null {
    this.#check();
    const entry = this.#entries[this.#offset];
    if (entry === undefined) return null;
    this.#offset++;
    return entry;
  }
  closeSync(): void {
    this.#check();
    this.#closed = true;
  }
  read(): Promise<Dirent | null>;
  read(callback: (error: unknown, entry?: Dirent | null) => void): void;
  read(
    callback?: (error: unknown, entry?: Dirent | null) => void,
  ): Promise<Dirent | null> | void {
    if (callback !== undefined && typeof callback !== "function")
      throw fsInvalidArgType("callback", "of type function", callback);
    const result = fsPromise(() => this.readSync());
    if (callback === undefined) return result;
    result.then(
      (entry) => callback(null, entry),
      (error) => callback(error),
    );
  }
  close(): Promise<void>;
  close(callback: (error: unknown) => void): void;
  close(callback?: (error: unknown) => void): Promise<void> | void {
    if (callback !== undefined && typeof callback !== "function")
      throw fsInvalidArgType("callback", "of type function", callback);
    const result = fsPromise(() => this.closeSync());
    if (callback === undefined) return result;
    result.then(() => callback(null), callback);
  }
  [Symbol.dispose](): void {
    if (!this.#closed) this.closeSync();
  }
  async [Symbol.asyncDispose](): Promise<void> {
    if (!this.#closed) await this.close();
  }
  async *[Symbol.asyncIterator](): AsyncIterableIterator<Dirent> {
    try {
      for (;;) {
        const entry = await this.read();
        if (entry === null) return;
        yield entry;
      }
    } finally {
      await this[Symbol.asyncDispose]();
    }
  }
}

type DirectoryResult = string | Buffer | Dirent;
interface QueueItem {
  readonly source: PathArgument;
  readonly relative: Uint8Array | undefined;
}

interface ListFlags {
  readonly withFileTypes?: boolean;
  readonly recursive?: boolean | undefined;
}

function listPath(
  root: PathArgument,
  options: ListFlags,
  selected: string | undefined,
  followSymlinks: boolean,
  syscall = "scandir",
  includePath = true,
): DirectoryResult[] {
  const withFileTypes = options.withFileTypes === true;
  const recursive = options.recursive === true;
  const isUtf8 =
    selected === undefined || selected === "utf8" || selected === "utf-8";

  if (!recursive) {
    if (isUtf8) {
      return withFileTypes
        ? scanUtf8Dirents(root, syscall, includePath)
        : scanUtf8Names(root, syscall, includePath);
    }
    const entries = scanPath(root, syscall, includePath);
    const items: DirectoryResult[] = [];
    if (withFileTypes) {
      const parent = root.text;
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (entry === undefined) continue;
        items.push(
          new Dirent(encoded(entry.name, selected, "utf8"), parent, entry.mode),
        );
      }
    } else {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (entry !== undefined)
          items.push(encoded(entry.name, selected, "utf8"));
      }
    }
    return items;
  }

  const items: DirectoryResult[] = [];
  const queue: QueueItem[] = [{ source: root, relative: undefined }];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    if (current === undefined) break;
    const source = current.source;
    const bare = source.bytes.subarray(0, -1);
    const entries = scanPath(
      source,
      head === 0 ? syscall : "scandir",
      head === 0 ? includePath : true,
    );
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry === undefined) continue;
      const complete =
        current.relative === undefined
          ? entry.name
          : joinBytes(current.relative, entry.name);
      if (withFileTypes)
        items.push(
          new Dirent(
            encoded(entry.name, selected, "utf8"),
            source.text,
            entry.mode,
          ),
        );
      else items.push(encoded(complete, selected, "utf8"));
      const child = joinBytes(bare, entry.name);
      let recurse = entry.mode === constants.S_IFDIR;
      if (!recurse && followSymlinks && entry.mode === constants.S_IFLNK) {
        try {
          const target = statSync(child, { throwIfNoEntry: false });
          recurse = target !== undefined && target.isDirectory();
        } catch {
          recurse = false;
        }
      }
      if (recurse) {
        // Copy entry.name out of scanScratch before the next scan overwrites it.
        const savedRelative =
          current.relative === undefined
            ? new Uint8Array(entry.name)
            : complete;
        queue.push({ source: pathArgument(child), relative: savedRelative });
      }
    }
  }
  return items;
}

export function performReaddirSync(
  source: PathArgument,
  settings: ListFlags,
  selected: string | undefined,
): DirectoryResult[] {
  return listPath(source, settings, selected, true);
}

export function readdirSync(
  path: PathLike,
  options?: DirectoryOptions | string | null,
): DirectoryResult[] {
  const source = pathArgument(path);
  const settings = validateDirectoryOptions(options);
  const selected = validateEncoding(settings.encoding, true);
  return performReaddirSync(source, settings, selected);
}

export function validateOpendirOptions(options: unknown): {
  readonly encoding: string | undefined;
  readonly recursive: boolean;
} {
  if (options === undefined || options === null)
    return { encoding: undefined, recursive: false };
  if (typeof options !== "object" || Array.isArray(options))
    throw fsInvalidArgType("options", "of type object", options);
  const bufferSize: unknown = Reflect.get(options, "bufferSize");
  if (bufferSize !== undefined)
    integer(bufferSize, "options.bufferSize", 1, 0xffffffff);
  const selected = validateEncoding(Reflect.get(options, "encoding"), true);
  const recursive = validateBooleanProperty(
    Reflect.get(options, "recursive"),
    "options.recursive",
    false,
  );
  return { encoding: selected, recursive };
}

export function performOpendirSync(
  source: PathArgument,
  selected: string | undefined,
  recursive: boolean,
): Dir {
  const entries = listPath(
    source,
    {
      withFileTypes: true,
      recursive,
    },
    selected,
    false,
    "opendir",
    false,
  );
  return new Dir(
    source.text,
    entries.filter((entry) => entry instanceof Dirent),
  );
}

export function opendirSync(
  path: PathLike,
  options?: DirectoryOptions & { bufferSize?: number },
): Dir {
  const source = pathArgument(path);
  const validated = validateOpendirOptions(options);
  return performOpendirSync(source, validated.encoding, validated.recursive);
}

export function performRmdirSync(source: PathArgument): void {
  checked(call("rmdir", source.bytes), "rmdir", source);
}

export function rmdirSync(path: PathLike): void {
  performRmdirSync(pathArgument(path));
}

export function performUnlinkSync(source: PathArgument): void {
  checked(call("unlink", source.bytes), "unlink", source);
}

export function unlinkSync(path: PathLike): void {
  performUnlinkSync(pathArgument(path));
}

function validateBooleanProperty(
  value: unknown,
  name: string,
  fallback: boolean,
): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean")
    throw fsInvalidPropType(name, "of type boolean", value);
  return value;
}

export interface ValidatedRmOptions {
  readonly force: boolean;
  readonly recursive: boolean;
  readonly maxRetries: number;
  readonly retryDelay: number;
}

export function validateRmOptions(options: unknown): ValidatedRmOptions {
  if (options === undefined)
    return { force: false, recursive: false, maxRetries: 0, retryDelay: 100 };
  if (options === null || typeof options !== "object" || Array.isArray(options))
    throw fsInvalidArgType("options", "of type object", options);
  const force = validateBooleanProperty(
    Reflect.get(options, "force"),
    "options.force",
    false,
  );
  const recursive = validateBooleanProperty(
    Reflect.get(options, "recursive"),
    "options.recursive",
    false,
  );
  const rawRetries: unknown = Reflect.get(options, "maxRetries");
  let maxRetries = 0;
  if (rawRetries !== undefined) {
    if (typeof rawRetries !== "number")
      throw fsInvalidArgType(
        "options.maxRetries",
        "of type number",
        rawRetries,
      );
    if (
      !Number.isInteger(rawRetries) ||
      rawRetries < 0 ||
      rawRetries > 4294967295
    )
      throw fsOutOfRange(
        "options.maxRetries",
        ">= 0 && <= 4294967295",
        rawRetries,
      );
    maxRetries = rawRetries;
  }
  const rawDelay: unknown = Reflect.get(options, "retryDelay");
  let retryDelay = 100;
  if (rawDelay !== undefined) {
    if (typeof rawDelay !== "number")
      throw fsInvalidArgType("options.retryDelay", "of type number", rawDelay);
    if (!Number.isInteger(rawDelay) || rawDelay < 0 || rawDelay > 2147483647)
      throw fsOutOfRange(
        "options.retryDelay",
        ">= 0 && <= 2147483647",
        rawDelay,
      );
    retryDelay = rawDelay;
  }
  return { force, recursive, maxRetries, retryDelay };
}

export function performRmSync(
  source: PathArgument,
  validated: ValidatedRmOptions,
): void {
  const info = statPathSync("lstat", source, false, false);
  if (info === undefined) {
    if (validated.force) return;
    checked(-ERR_ENOENT, "lstat", source);
    return;
  }
  if (!info.isDirectory()) {
    performUnlinkSync(source);
    return;
  }
  if (!validated.recursive)
    throw fsSystemError("ERR_FS_EISDIR", "Path is a directory", {
      code: "EISDIR",
      message: "is a directory",
      path: source.text,
      syscall: "rm",
      errno: ERR_EISDIR,
    });
  interface RmFrame {
    readonly source: PathArgument;
    readonly bare: Uint8Array;
    readonly entered: boolean;
  }
  const stack: RmFrame[] = [
    { source, bare: source.bytes.subarray(0, -1), entered: false },
  ];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) break;
    if (frame.entered) {
      performRmdirSync(frame.source);
      continue;
    }
    stack.push({ source: frame.source, bare: frame.bare, entered: true });
    for (const child of scanPath(frame.source)) {
      const childBytes = joinBytes(frame.bare, child.name);
      const childArg = pathArgument(childBytes);
      const childInfo = statPathSync("lstat", childArg, false, false);
      if (childInfo === undefined) {
        if (validated.force) continue;
        checked(-ERR_ENOENT, "lstat", childArg);
        return;
      }
      if (childInfo.isDirectory()) {
        stack.push({
          source: childArg,
          bare: childBytes,
          entered: false,
        });
      } else {
        performUnlinkSync(childArg);
      }
    }
  }
}

export function rmSync(
  path: PathLike,
  options?: {
    recursive?: boolean;
    force?: boolean;
    maxRetries?: number;
    retryDelay?: number;
  },
): void {
  const source = pathArgument(path);
  const validated = validateRmOptions(options);
  performRmSync(source, validated);
}

export function performTwoPathsSync(
  operation: string,
  from: PathArgument,
  to: PathArgument,
): void {
  checked(call(operation, from.bytes, to.bytes), operation, from, to);
}

export function renameSync(oldPath: PathLike, newPath: PathLike): void {
  performTwoPathsSync(
    "rename",
    pathArgument(oldPath, "oldPath"),
    pathArgument(newPath, "newPath"),
  );
}

export function linkSync(existingPath: PathLike, newPath: PathLike): void {
  performTwoPathsSync(
    "link",
    pathArgument(existingPath, "existingPath"),
    pathArgument(newPath, "newPath"),
  );
}

export function symlinkSync(
  target: PathLike,
  path: PathLike,
  type?: "file" | "dir" | "junction" | null,
): void {
  const from = pathArgument(target, "target");
  const to = pathArgument(path, "path");
  validateSymlinkType(type);
  performTwoPathsSync("symlink", from, to);
}

export function performReadlinkSync(
  source: PathArgument,
  selected: string | undefined,
): string | Buffer {
  for (let size = 256; size <= 1048576; size *= 2) {
    const buffer = new Uint8Array(size);
    const count = checked(
      call("readlink", source.bytes, buffer),
      "readlink",
      source,
    );
    if (count < size)
      return encoded(buffer.subarray(0, count), selected, "utf8");
  }
  checked(-ERR_ENAMETOOLONG, "readlink", source);
  throw new Error("Invalid readlink result");
}

export function readlinkSync(
  path: PathLike,
  options?: string | { encoding?: string | null },
): string | Buffer {
  const source = pathArgument(path);
  const settings = validateDirectoryOptions(options);
  const selected = validateEncoding(settings.encoding, true);
  return performReadlinkSync(source, selected);
}

export function performRealpathSync(
  input: PathArgument,
  selected: string | undefined,
): string | Buffer {
  if (input.text === "") checked(-ERR_ENOENT, "realpath", input);
  // Node's JS realpath resolves '.' and '..' lexically before symlink walking.
  const absolute = resolve(input.text);
  let pending = absolute.split("/");
  const resolved: string[] = [];
  let links = 0;
  while (pending.length > 0) {
    const part = pending.shift();
    if (part === undefined || part === "" || part === ".") continue;
    if (part === "..") {
      resolved.pop();
      continue;
    }
    const next = "/" + [...resolved, part].join("/");
    const info = lstatSync(next);
    if (info?.isSymbolicLink() === true) {
      if (++links > 40) checked(-ERR_ELOOP, "realpath", input);
      const target = readlinkSync(next);
      if (typeof target !== "string") throw new Error("Invalid symbolic link");
      if (target.startsWith("/")) resolved.length = 0;
      pending = [...target.split("/"), ...pending];
    } else {
      if (pending.length > 0 && info?.isDirectory() !== true)
        checked(-ERR_ENOTDIR, "realpath", input);
      resolved.push(part);
    }
  }
  const finalPath = "/" + resolved.join("/");
  if (selected === undefined || selected === "utf8" || selected === "utf-8")
    return finalPath;
  return encoded(Buffer.from(finalPath), selected, "utf8");
}

export function performRealpathNativeSync(
  source: PathArgument,
  selected: string | undefined,
): string | Buffer {
  const output = new Uint8Array(PATH_MAX);
  checked(call("realpath", source.bytes, output), "realpath", source);
  const end = output.indexOf(0);
  return encoded(
    output.subarray(0, end < 0 ? output.length : end),
    selected,
    "utf8",
  );
}

function realpath(
  path: PathLike,
  options?: string | { encoding?: string | null },
): string | Buffer {
  const input = pathArgument(path);
  const settings = validateDirectoryOptions(options);
  const selected = validateEncoding(settings.encoding, true);
  return performRealpathSync(input, selected);
}

export const realpathSync = Object.assign(realpath, {
  native(
    path: PathLike,
    options?: string | { encoding?: string | null },
  ): string | Buffer {
    const source = pathArgument(path);
    const settings = validateDirectoryOptions(options);
    const selected = validateEncoding(settings.encoding, true);
    return performRealpathNativeSync(source, selected);
  },
});

export function performChmodSync(
  source: PathArgument,
  permissions: number,
): void {
  checked(call("chmod", source.bytes, permissions), "chmod", source);
}

export function chmodSync(path: PathLike, permissions: string | number): void {
  const source = pathArgument(path);
  const parsed = mode(permissions, undefined, "mode");
  performChmodSync(source, parsed);
}

export function performFchmodSync(handle: number, permissions: number): void {
  checked(call("fchmod", handle, permissions), "fchmod");
}

export function fchmodSync(handle: number, permissions: string | number): void {
  const descriptor = fd(handle);
  const parsed = mode(permissions, undefined, "mode");
  performFchmodSync(descriptor, parsed);
}

export function performOwnershipSync(
  operation: "chown" | "lchown",
  source: PathArgument,
  uid: number,
  gid: number,
): void {
  checked(call(operation, source.bytes, uid, gid), operation, source);
}

export function chownSync(path: PathLike, uid: number, gid: number): void {
  performOwnershipSync(
    "chown",
    pathArgument(path),
    validateOwner(uid, "uid"),
    validateOwner(gid, "gid"),
  );
}

export function lchownSync(path: PathLike, uid: number, gid: number): void {
  performOwnershipSync(
    "lchown",
    pathArgument(path),
    validateOwner(uid, "uid"),
    validateOwner(gid, "gid"),
  );
}

export function performFchownSync(
  handle: number,
  uid: number,
  gid: number,
): void {
  checked(call("fchown", handle, uid, gid), "fchown");
}

export function fchownSync(handle: number, uid: number, gid: number): void {
  performFchownSync(
    fd(handle),
    validateOwner(uid, "uid"),
    validateOwner(gid, "gid"),
  );
}

export type Time = Date | string | number;

export function performTimesSync(
  operation: "utimes" | "lutimes",
  source: PathArgument,
  a: number,
  m: number,
): void {
  checked(call(operation, source.bytes, a, m), operation, source);
}

export function utimesSync(path: PathLike, a: Time, m: Time): void {
  performTimesSync(
    "utimes",
    pathArgument(path),
    validateTimeSeconds(a, "atime"),
    validateTimeSeconds(m, "mtime"),
  );
}

export function lutimesSync(path: PathLike, a: Time, m: Time): void {
  performTimesSync(
    "lutimes",
    pathArgument(path),
    validateTimeSeconds(a, "atime"),
    validateTimeSeconds(m, "mtime"),
  );
}

export function performFutimesSync(handle: number, a: number, m: number): void {
  checked(call("futimes", handle, a, m), "futimes");
}

export function futimesSync(handle: number, a: Time, m: Time): void {
  performFutimesSync(
    fd(handle),
    validateTimeSeconds(a, "atime"),
    validateTimeSeconds(m, "mtime"),
  );
}

export function performCopyFileSync(
  source: PathArgument,
  target: PathArgument,
  flags: number,
): void {
  if ((flags & constants.COPYFILE_FICLONE_FORCE) !== 0)
    checked(IS_DARWIN ? -ERR_ENOSYS : -ERR_ENOTSUP, "copyfile", source, target);
  const input = checked(
    call("open", source.bytes, constants.O_RDONLY, 0),
    "copyfile",
    source,
    target,
  );
  try {
    const before = fstatFdSync(input, true);
    if (before.isDirectory())
      checked(
        IS_DARWIN ? -ERR_ENOTSUP : -ERR_EISDIR,
        "copyfile",
        source,
        target,
      );
    const openMode =
      constants.O_WRONLY |
      constants.O_CREAT |
      ((flags & constants.COPYFILE_EXCL) !== 0 ? constants.O_EXCL : 0);
    const output = checked(
      call("open", target.bytes, openMode, Number(before.mode) & 0o777),
      "copyfile",
      source,
      target,
    );
    try {
      const after = fstatFdSync(output, true);
      if (before.dev === after.dev && before.ino === after.ino) return;
      performFtruncateSync(output, 0);
      const buffer = Buffer.allocUnsafe(65536);
      for (;;) {
        const count = checked(call("read", input, buffer, -1), "read");
        if (count === 0) break;
        writeAllBytesSync(output, buffer.subarray(0, count));
      }
      performFchmodSync(output, Number(before.mode) & 0o777);
    } finally {
      performCloseSync(output);
    }
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "errno" in error &&
      typeof error.errno === "number"
    )
      checked(error.errno, "copyfile", source, target);
    throw error;
  } finally {
    performCloseSync(input);
  }
}

export function copyFileSync(src: PathLike, dest: PathLike, flags = 0): void {
  const source = pathArgument(src, "src");
  const target = pathArgument(dest, "dest");
  const parsedFlags = integer(flags, "mode", 0, 7);
  performCopyFileSync(source, target, parsedFlags);
}

export interface CopyOptions {
  recursive?: boolean;
  dereference?: boolean;
  force?: boolean;
  errorOnExist?: boolean;
  preserveTimestamps?: boolean;
  verbatimSymlinks?: boolean;
  mode?: number;
  filter?: (source: string, destination: string) => boolean | Promise<boolean>;
}

export interface ValidatedCopyOptions {
  readonly recursive: boolean;
  readonly dereference: boolean;
  readonly force: boolean;
  readonly errorOnExist: boolean;
  readonly preserveTimestamps: boolean;
  readonly verbatimSymlinks: boolean;
  readonly mode: number;
  readonly filter:
    ((source: string, destination: string) => unknown) | undefined;
}

export function validateCopyOptions(options: unknown): ValidatedCopyOptions {
  if (options === undefined)
    return {
      recursive: false,
      dereference: false,
      force: true,
      errorOnExist: false,
      preserveTimestamps: false,
      verbatimSymlinks: false,
      mode: 0,
      filter: undefined,
    };
  if (options === null || typeof options !== "object" || Array.isArray(options))
    throw fsInvalidArgType("options", "of type object", options);
  const recursive = validateBooleanProperty(
    Reflect.get(options, "recursive"),
    "options.recursive",
    false,
  );
  const dereference = validateBooleanProperty(
    Reflect.get(options, "dereference"),
    "options.dereference",
    false,
  );
  const force = validateBooleanProperty(
    Reflect.get(options, "force"),
    "options.force",
    true,
  );
  const errorOnExist = validateBooleanProperty(
    Reflect.get(options, "errorOnExist"),
    "options.errorOnExist",
    false,
  );
  const preserveTimestamps = validateBooleanProperty(
    Reflect.get(options, "preserveTimestamps"),
    "options.preserveTimestamps",
    false,
  );
  const verbatimSymlinks = validateBooleanProperty(
    Reflect.get(options, "verbatimSymlinks"),
    "options.verbatimSymlinks",
    false,
  );
  const rawMode: unknown = Reflect.get(options, "mode");
  let copyMode = 0;
  if (rawMode !== undefined) {
    if (typeof rawMode !== "number")
      throw fsInvalidArgType("options.mode", "of type number", rawMode);
    copyMode = integer(rawMode, "options.mode", 0, 7);
  }
  const rawFilter: unknown = Reflect.get(options, "filter");
  if (rawFilter !== undefined && typeof rawFilter !== "function")
    throw fsInvalidArgType("options.filter", "of type function", rawFilter);
  const filter =
    typeof rawFilter === "function"
      ? (s: string, d: string): unknown =>
          Reflect.apply(rawFilter, options, [s, d])
      : undefined;
  return {
    recursive,
    dereference,
    force,
    errorOnExist,
    preserveTimestamps,
    verbatimSymlinks,
    mode: copyMode,
    filter,
  };
}

function ensureTrailingSep(value: string): string {
  return value.endsWith(sep) ? value : value + sep;
}

type CpStat = Stats | BigIntStats;

function areIdentical(srcStat: CpStat, destStat: CpStat): boolean {
  return srcStat.ino === destStat.ino && srcStat.dev === destStat.dev;
}

function isSrcSubdir(src: string, dest: string): boolean {
  const srcParts = resolve(src)
    .split(sep)
    .filter((segment) => segment.length > 0);
  const destParts = resolve(dest)
    .split(sep)
    .filter((segment) => segment.length > 0);
  return srcParts.every((part, index) => destParts[index] === part);
}

function cpErrorEexist(dest: string): Error {
  return fsSystemError("ERR_FS_CP_EEXIST", "Target already exists", {
    message: dest + " already exists",
    path: dest,
    syscall: "cp",
    errno: ERR_EEXIST,
    code: "EEXIST",
  });
}

function cpErrorSame(src: string, asyncMode: boolean): Error {
  if (asyncMode)
    return fsSystemError("ERR_FS_CP_EINVAL", "Invalid src or dest", {
      message: "src and dest cannot be the same",
      path: src,
      syscall: "cp",
      errno: ERR_EINVAL,
      code: "EINVAL",
    });
  return codedError(
    new Error("src and dest cannot be the same " + src),
    "ERR_FS_CP_EINVAL",
  );
}

function cpErrorSubdir(src: string, dest: string, asyncMode: boolean): Error {
  if (asyncMode)
    return fsSystemError("ERR_FS_CP_EINVAL", "Invalid src or dest", {
      message: "cannot copy " + src + " to a subdirectory of self " + dest,
      path: dest,
      syscall: "cp",
      errno: ERR_EINVAL,
      code: "EINVAL",
    });
  return codedError(
    new Error(
      "Cannot copy " +
        ensureTrailingSep(src) +
        " to a subdirectory of self " +
        dest,
    ),
    "ERR_FS_CP_EINVAL",
  );
}

function cpErrorIsDir(src: string, asyncMode: boolean): Error {
  if (asyncMode)
    return fsSystemError("ERR_FS_EISDIR", "Path is a directory", {
      message: src + " is a directory (not copied)",
      path: src,
      syscall: "cp",
      errno: ERR_EISDIR,
      code: "EISDIR",
    });
  return codedError(
    new Error(
      "Recursive option not enabled, cannot copy a directory: " +
        ensureTrailingSep(src),
    ),
    "ERR_FS_EISDIR",
  );
}

function cpErrorDirToNonDir(
  src: string,
  dest: string,
  asyncMode: boolean,
): Error {
  if (asyncMode)
    return fsSystemError(
      "ERR_FS_CP_DIR_TO_NON_DIR",
      "Cannot overwrite non-directory with directory",
      {
        message:
          "cannot overwrite non-directory " + dest + " with directory " + src,
        path: dest,
        syscall: "cp",
        errno: ERR_EISDIR,
        code: "EISDIR",
      },
    );
  return codedError(
    new Error(
      "Cannot overwrite non-directory " + dest + " with directory " + src,
    ),
    "ERR_FS_CP_DIR_TO_NON_DIR",
  );
}

function cpErrorNonDirToDir(
  src: string,
  dest: string,
  asyncMode: boolean,
): Error {
  if (asyncMode)
    return fsSystemError(
      "ERR_FS_CP_NON_DIR_TO_DIR",
      "Cannot overwrite directory with non-directory",
      {
        message:
          "cannot overwrite directory " + dest + " with non-directory " + src,
        path: dest,
        syscall: "cp",
        errno: ERR_ENOTDIR,
        code: "ENOTDIR",
      },
    );
  return codedError(
    new Error(
      "Cannot overwrite directory " + dest + " with non-directory " + src,
    ),
    "ERR_FS_CP_NON_DIR_TO_DIR",
  );
}

function cpErrorSymlinkToSubdir(
  src: string,
  dest: string,
  asyncMode: boolean,
): Error {
  if (asyncMode)
    return fsSystemError(
      "ERR_FS_CP_SYMLINK_TO_SUBDIRECTORY",
      "Cannot overwrite symlink in subdirectory of self",
      {
        message: "cannot overwrite " + dest + " with " + src,
        path: dest,
        syscall: "cp",
        errno: ERR_EINVAL,
        code: "EINVAL",
      },
    );
  return codedError(
    new Error("Cannot overwrite " + dest + " with " + src),
    "ERR_FS_CP_SYMLINK_TO_SUBDIRECTORY",
  );
}

function cpErrorSpecial(
  srcStat: CpStat,
  dest: string,
  asyncMode: boolean,
): Error {
  if (srcStat.isFIFO()) {
    if (asyncMode)
      return fsSystemError("ERR_FS_CP_FIFO_PIPE", "Cannot copy a FIFO pipe", {
        message: "cannot copy a FIFO pipe: " + dest,
        path: dest,
        syscall: "cp",
        errno: ERR_EINVAL,
        code: "EINVAL",
      });
    return codedError(
      new Error("Cannot copy a FIFO pipe: " + dest),
      "ERR_FS_CP_FIFO_PIPE",
    );
  }
  if (srcStat.isSocket()) {
    if (asyncMode)
      return fsSystemError("ERR_FS_CP_SOCKET", "Cannot copy a socket file", {
        message: "cannot copy a socket file: " + dest,
        path: dest,
        syscall: "cp",
        errno: ERR_EINVAL,
        code: "EINVAL",
      });
    return codedError(
      new Error("Cannot copy a socket file: " + dest),
      "ERR_FS_CP_SOCKET",
    );
  }
  if (asyncMode)
    return fsSystemError(
      "ERR_FS_CP_UNKNOWN",
      "Cannot copy an unknown file type",
      {
        message: "cannot copy " + dest,
        path: dest,
        syscall: "cp",
        errno: ERR_EINVAL,
        code: "EINVAL",
      },
    );
  return codedError(new Error("Cannot copy " + dest), "ERR_FS_CP_UNKNOWN");
}

function checkCpParentPaths(
  src: string,
  srcStat: CpStat,
  dest: string,
  asyncMode: boolean,
): void {
  let cursor = resolve(dest);
  for (;;) {
    const parent = dirname(cursor);
    if (parent === cursor) return;
    const parentStat = statSync(parent, {
      bigint: true,
      throwIfNoEntry: false,
    });
    if (parentStat !== undefined && areIdentical(srcStat, parentStat))
      throw cpErrorSubdir(src, dest, asyncMode);
    cursor = parent;
  }
}

function statForCp(
  path: string,
  dereference: boolean,
  throwIfNoEntry: boolean,
): CpStat | undefined {
  return dereference
    ? statSync(path, { bigint: true, throwIfNoEntry })
    : lstatSync(path, { bigint: true, throwIfNoEntry });
}

function checkCpPaths(
  src: string,
  dest: string,
  options: ValidatedCopyOptions,
  asyncMode: boolean,
): { readonly srcStat: CpStat; readonly destStat: CpStat | undefined } {
  const srcStat = statForCp(src, options.dereference, true);
  if (srcStat === undefined)
    checked(
      -ERR_ENOENT,
      options.dereference ? "stat" : "lstat",
      pathArgument(src),
    );
  if (srcStat === undefined) throw new Error("Missing source stat");
  const destStat = statForCp(dest, options.dereference, false);
  if (destStat !== undefined && areIdentical(srcStat, destStat))
    throw cpErrorSame(src, asyncMode);
  if (
    srcStat.isDirectory() &&
    destStat !== undefined &&
    !destStat.isDirectory()
  )
    throw cpErrorDirToNonDir(src, dest, asyncMode);
  if (
    !srcStat.isDirectory() &&
    destStat !== undefined &&
    destStat.isDirectory()
  )
    throw cpErrorNonDirToDir(src, dest, asyncMode);
  if (srcStat.isDirectory() && isSrcSubdir(src, dest))
    throw cpErrorSubdir(src, dest, asyncMode);
  return { srcStat, destStat };
}

function copySingleFile(
  srcStat: CpStat,
  destStat: CpStat | undefined,
  src: string,
  dest: string,
  options: ValidatedCopyOptions,
): void {
  if (destStat !== undefined) {
    if (!options.force) {
      if (options.errorOnExist) throw cpErrorEexist(dest);
      return;
    }
    unlinkSync(dest);
  }
  copyFileSync(src, dest, options.mode);
  if (options.preserveTimestamps)
    utimesSync(dest, srcStat.atime, srcStat.mtime);
}

function copySingleLink(
  destStat: CpStat | undefined,
  src: string,
  dest: string,
  options: ValidatedCopyOptions,
  asyncMode: boolean,
): void {
  const rawTarget = readlinkSync(src);
  if (typeof rawTarget !== "string") throw new Error("Invalid symbolic link");
  const target = options.verbatimSymlinks
    ? rawTarget
    : resolve(dirname(src), rawTarget);
  if (destStat === undefined) {
    symlinkSync(target, dest);
    return;
  }
  if (!options.force) {
    if (options.errorOnExist) throw cpErrorEexist(dest);
    return;
  }
  if (destStat.isSymbolicLink()) {
    const existingTarget = readlinkSync(dest);
    if (typeof existingTarget === "string") {
      const resolvedDestTarget = resolve(dirname(dest), existingTarget);
      if (isSrcSubdir(target, resolvedDestTarget))
        throw cpErrorSymlinkToSubdir(src, dest, asyncMode);
    }
  }
  unlinkSync(dest);
  symlinkSync(target, dest);
}

function evalSyncFilter(
  filter: (source: string, destination: string) => unknown,
  src: string,
  dest: string,
): boolean {
  const result: unknown = filter(src, dest);
  if (
    result instanceof Promise ||
    (typeof result === "object" &&
      result !== null &&
      typeof Reflect.get(result, "then") === "function")
  ) {
    throw codedError(
      new TypeError(
        'Expected boolean to be returned from the "filter" function but got an instance of Promise.',
      ),
      "ERR_INVALID_RETURN_VALUE",
    );
  }
  return Boolean(result);
}

function copyEntrySync(
  srcStat: CpStat,
  destStat: CpStat | undefined,
  src: string,
  dest: string,
  options: ValidatedCopyOptions,
  topLevel: boolean,
): void {
  if (srcStat.isFile()) {
    copySingleFile(srcStat, destStat, src, dest, options);
    return;
  }
  if (srcStat.isDirectory()) {
    if (!options.recursive) throw cpErrorIsDir(src, false);
    if (destStat === undefined) mkdirSync(dest, { recursive: true });
    for (const item of readdirSync(src)) {
      if (typeof item !== "string") continue;
      const srcChild = src + sep + item;
      const destChild = dest + sep + item;
      if (
        options.filter !== undefined &&
        !evalSyncFilter(options.filter, srcChild, destChild)
      )
        continue;
      const childPaths = checkCpPaths(srcChild, destChild, options, false);
      copyEntrySync(
        childPaths.srcStat,
        childPaths.destStat,
        srcChild,
        destChild,
        options,
        false,
      );
    }
    chmodSync(dest, Number(srcStat.mode) & 0o777);
    if (options.preserveTimestamps)
      utimesSync(dest, srcStat.atime, srcStat.mtime);
    return;
  }
  if (srcStat.isSymbolicLink()) {
    copySingleLink(destStat, src, dest, options, false);
    return;
  }
  if (topLevel) throw cpErrorSpecial(srcStat, dest, false);
}

export function cpSync(
  src: PathLike,
  dest: PathLike,
  options?: CopyOptions,
): void {
  const source = pathArgument(src, "src").text;
  const destination = pathArgument(dest, "dest").text;
  const validated = validateCopyOptions(options);
  if (
    validated.filter !== undefined &&
    !evalSyncFilter(validated.filter, source, destination)
  )
    return;
  const { srcStat, destStat } = checkCpPaths(
    source,
    destination,
    validated,
    false,
  );
  checkCpParentPaths(source, srcStat, destination, false);
  const parent = dirname(destination);
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true });
  copyEntrySync(srcStat, destStat, source, destination, validated, true);
}

async function statForCpAsync(
  path: string,
  dereference: boolean,
  throwIfNoEntry: boolean,
): Promise<CpStat | undefined> {
  return statPathAsync(
    dereference ? "stat" : "lstat",
    pathArgument(path),
    true,
    throwIfNoEntry,
  );
}

async function checkCpParentPathsAsync(
  src: string,
  srcStat: CpStat,
  dest: string,
): Promise<void> {
  let cursor = resolve(dest);
  for (;;) {
    const parent = dirname(cursor);
    if (parent === cursor) return;
    const parentStat = await statPathAsync(
      "stat",
      pathArgument(parent),
      true,
      false,
    );
    if (parentStat !== undefined && areIdentical(srcStat, parentStat))
      throw cpErrorSubdir(src, dest, true);
    cursor = parent;
  }
}

async function checkCpPathsAsync(
  src: string,
  dest: string,
  options: ValidatedCopyOptions,
): Promise<{
  readonly srcStat: CpStat;
  readonly destStat: CpStat | undefined;
}> {
  const srcStat = await statForCpAsync(src, options.dereference, true);
  if (srcStat === undefined)
    checked(
      -ERR_ENOENT,
      options.dereference ? "stat" : "lstat",
      pathArgument(src),
    );
  if (srcStat === undefined) throw new Error("Missing source stat");
  const destStat = await statForCpAsync(dest, options.dereference, false);
  if (destStat !== undefined && areIdentical(srcStat, destStat))
    throw cpErrorSame(src, true);
  if (
    srcStat.isDirectory() &&
    destStat !== undefined &&
    !destStat.isDirectory()
  )
    throw cpErrorDirToNonDir(src, dest, true);
  if (
    !srcStat.isDirectory() &&
    destStat !== undefined &&
    destStat.isDirectory()
  )
    throw cpErrorNonDirToDir(src, dest, true);
  if (srcStat.isDirectory() && isSrcSubdir(src, dest))
    throw cpErrorSubdir(src, dest, true);
  return { srcStat, destStat };
}

async function copySingleFileAsync(
  srcStat: CpStat,
  destStat: CpStat | undefined,
  src: string,
  dest: string,
  options: ValidatedCopyOptions,
): Promise<void> {
  if (destStat !== undefined) {
    if (!options.force) {
      if (options.errorOnExist) throw cpErrorEexist(dest);
      return;
    }
    await performUnlinkAsync(pathArgument(dest));
  }
  await performCopyFileAsync(
    pathArgument(src, "src"),
    pathArgument(dest, "dest"),
    options.mode,
  );
  if (options.preserveTimestamps) {
    await performTimesAsync(
      "utimes",
      pathArgument(dest),
      validateTimeSeconds(srcStat.atime, "atime"),
      validateTimeSeconds(srcStat.mtime, "mtime"),
    );
  }
}

async function copySingleLinkAsync(
  destStat: CpStat | undefined,
  src: string,
  dest: string,
  options: ValidatedCopyOptions,
): Promise<void> {
  const rawTarget = await performReadlinkAsync(pathArgument(src), undefined);
  if (typeof rawTarget !== "string") throw new Error("Invalid symbolic link");
  const target = options.verbatimSymlinks
    ? rawTarget
    : resolve(dirname(src), rawTarget);
  if (destStat === undefined) {
    await performTwoPathsAsync(
      "symlink",
      pathArgument(target, "target"),
      pathArgument(dest, "path"),
    );
    return;
  }
  if (!options.force) {
    if (options.errorOnExist) throw cpErrorEexist(dest);
    return;
  }
  if (destStat.isSymbolicLink()) {
    const existingTarget = await performReadlinkAsync(
      pathArgument(dest),
      undefined,
    );
    if (typeof existingTarget === "string") {
      const resolvedDestTarget = resolve(dirname(dest), existingTarget);
      if (isSrcSubdir(target, resolvedDestTarget))
        throw cpErrorSymlinkToSubdir(src, dest, true);
    }
  }
  await performUnlinkAsync(pathArgument(dest));
  await performTwoPathsAsync(
    "symlink",
    pathArgument(target, "target"),
    pathArgument(dest, "path"),
  );
}

async function copyEntryAsync(
  srcStat: CpStat,
  destStat: CpStat | undefined,
  src: string,
  dest: string,
  options: ValidatedCopyOptions,
): Promise<void> {
  if (srcStat.isFile()) {
    await copySingleFileAsync(srcStat, destStat, src, dest, options);
    return;
  }
  if (srcStat.isDirectory()) {
    if (!options.recursive) throw cpErrorIsDir(src, true);
    if (destStat === undefined)
      await performMkdirAsync(pathArgument(dest), true, 0o777);
    const entries = await performReaddirAsync(
      pathArgument(src),
      { withFileTypes: false, recursive: false },
      undefined,
    );
    for (const item of entries) {
      if (typeof item !== "string") continue;
      const srcChild = src + sep + item;
      const destChild = dest + sep + item;
      if (options.filter !== undefined) {
        const include = await options.filter(srcChild, destChild);
        if (!include) continue;
      }
      const childPaths = await checkCpPathsAsync(srcChild, destChild, options);
      await copyEntryAsync(
        childPaths.srcStat,
        childPaths.destStat,
        srcChild,
        destChild,
        options,
      );
    }
    await performChmodAsync(pathArgument(dest), Number(srcStat.mode) & 0o777);
    if (options.preserveTimestamps) {
      await performTimesAsync(
        "utimes",
        pathArgument(dest),
        validateTimeSeconds(srcStat.atime, "atime"),
        validateTimeSeconds(srcStat.mtime, "mtime"),
      );
    }
    return;
  }
  if (srcStat.isSymbolicLink()) {
    await copySingleLinkAsync(destStat, src, dest, options);
    return;
  }
  throw cpErrorSpecial(srcStat, dest, true);
}

export async function cpAsync(
  src: PathLike,
  dest: PathLike,
  options?: CopyOptions,
): Promise<void> {
  const source = pathArgument(src, "src").text;
  const destination = pathArgument(dest, "dest").text;
  const validated = validateCopyOptions(options);
  return performCpAsync(source, destination, validated);
}

export async function performCpAsync(
  source: string,
  destination: string,
  validated: ValidatedCopyOptions,
): Promise<void> {
  if (validated.filter !== undefined) {
    const include = await validated.filter(source, destination);
    if (!include) return;
  }
  const { srcStat, destStat } = await checkCpPathsAsync(
    source,
    destination,
    validated,
  );
  await checkCpParentPathsAsync(source, srcStat, destination);
  const parent = dirname(destination);
  if (!(await existsAsync(parent)))
    await performMkdirAsync(pathArgument(parent), true, 0o777);
  await copyEntryAsync(srcStat, destStat, source, destination, validated);
}

// ---------------------------------------------------------------------------
// Off-isolate asynchronous filesystem operations (blocking-pool backed).
// ---------------------------------------------------------------------------

const K_ASYNC_READ_CHUNK_SIGNAL = 512 * 1024;
const K_ASYNC_READ_CHUNK_NOSIGNAL = 4 * 1024 * 1024;

export function performOpenAsync(
  file: PathArgument,
  flags: number,
  permissions: number,
): Promise<number> {
  return checkedAsync("open", file.bytes, flags, permissions, "open", file);
}

export async function performCloseAsync(handle: number): Promise<void> {
  await checkedAsync("close", handle, undefined, undefined, "close");
}

export async function performAccessAsync(
  file: PathArgument,
  flags: number,
): Promise<void> {
  await checkedAsync("access", file.bytes, flags, undefined, "access", file);
}

export async function existsAsync(path: PathLike): Promise<boolean> {
  let file: PathArgument;
  try {
    file = pathArgument(path);
  } catch {
    return false;
  }
  return (await callAsync("access", file.bytes, constants.F_OK)) === 0;
}

export function performReadAsync(
  handle: number,
  slice: Uint8Array,
  where: number,
): Promise<number> {
  return checkedAsync("read", handle, slice, where, "read");
}

export function performWriteAsync(
  handle: number,
  slice: Uint8Array,
  where: number,
): Promise<number> {
  return checkedAsync("write", handle, slice, where, "write");
}

export async function performVectorAsync(
  handle: number,
  windows: Uint8Array[],
  where: number,
  writing: boolean,
): Promise<number> {
  const status = await vectorAsync(handle, windows, where, writing);
  return checked(status, writing ? "write" : "read");
}

export async function performFsyncAsync(handle: number): Promise<void> {
  await checkedAsync("fsync", handle, undefined, undefined, "fsync");
}

export async function performFdatasyncAsync(handle: number): Promise<void> {
  await checkedAsync("fdatasync", handle, undefined, undefined, "fdatasync");
}

export async function performFtruncateAsync(
  handle: number,
  length: number,
): Promise<void> {
  await checkedAsync("ftruncate", handle, length, undefined, "ftruncate");
}

export async function performTruncateAsync(
  target: PathArgument | number,
  length: number,
): Promise<void> {
  if (typeof target === "number") {
    await performFtruncateAsync(target, length);
    return;
  }
  await checkedAsync(
    "truncate",
    target.bytes,
    length,
    undefined,
    "truncate",
    target,
  );
}

export async function readFileDescriptorAsync(
  handle: number,
  selected: string | undefined,
  signal?: AbortSignal,
): Promise<string | Buffer> {
  if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
  const info = await fstatFdAsync(handle, false);
  if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
  if (info.isDirectory()) checked(-ERR_EISDIR, "read");
  const size = Number(info.size);
  const chunkSize =
    signal !== undefined
      ? K_ASYNC_READ_CHUNK_SIGNAL
      : K_ASYNC_READ_CHUNK_NOSIGNAL;
  if (info.isFile() && size > 0) {
    if (size > K_IO_MAX_LENGTH) throw fsFileTooLarge(size);
    const buffer = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      if (signal !== undefined && signal.aborted)
        throw abortError(signal.reason);
      const end = Math.min(size, offset + chunkSize);
      const target =
        offset === 0 && end === size ? buffer : buffer.subarray(offset, end);
      const count = await checkedAsync("read", handle, target, -1, "read");
      if (signal !== undefined && signal.aborted)
        throw abortError(signal.reason);
      if (count === 0) break;
      offset += count;
    }
    const result = offset < size ? buffer.subarray(0, offset) : buffer;
    return selected === undefined ? result : result.toString(selected);
  }
  const first = Buffer.allocUnsafe(K_READ_FILE_UNKNOWN_BUFFER_LENGTH);
  const firstCount = await checkedAsync("read", handle, first, -1, "read");
  if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
  if (firstCount === 0) return selected === undefined ? Buffer.alloc(0) : "";
  const second = Buffer.allocUnsafe(65536);
  const secondCount = await checkedAsync("read", handle, second, -1, "read");
  if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
  if (secondCount === 0) {
    let result: Buffer;
    if (firstCount === first.length) result = first;
    else {
      result = Buffer.allocUnsafe(firstCount);
      result.set(first.subarray(0, firstCount));
    }
    return selected === undefined ? result : result.toString(selected);
  }
  const blocks: Uint8Array[] = [
    first.subarray(0, firstCount),
    second.subarray(0, secondCount),
  ];
  let total = firstCount + secondCount;
  for (;;) {
    if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
    const chunk = Buffer.allocUnsafe(65536);
    const count = await checkedAsync("read", handle, chunk, -1, "read");
    if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
    if (count === 0) break;
    total += count;
    if (total > K_IO_MAX_LENGTH) throw fsFileTooLarge(total);
    blocks.push(chunk.subarray(0, count));
  }
  const result = Buffer.concat(blocks, total);
  return selected === undefined ? result : result.toString(selected);
}

export async function performReadFileAsync(
  target: PathArgument | number,
  flags: number,
  selected: string | undefined,
  signal?: AbortSignal,
): Promise<string | Buffer> {
  if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
  const opened = typeof target !== "number";
  const handle =
    typeof target === "number"
      ? target
      : await performOpenAsync(target, flags, 0o666);
  try {
    return await readFileDescriptorAsync(handle, selected, signal);
  } finally {
    if (opened) await performCloseAsync(handle);
  }
}

export async function writeAllBytesAsync(
  handle: number,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<void> {
  const chunkSize =
    signal !== undefined
      ? K_ASYNC_READ_CHUNK_SIGNAL
      : K_ASYNC_READ_CHUNK_NOSIGNAL;
  let offset = 0;
  while (offset < bytes.length) {
    if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
    const end = Math.min(bytes.length, offset + chunkSize);
    const slice =
      offset === 0 && end === bytes.length
        ? bytes
        : bytes.subarray(offset, end);
    const count = await checkedAsync("write", handle, slice, -1, "write");
    if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
    if (count === 0) checked(-ERR_EIO, "write");
    offset += count;
  }
}

export async function performWriteFileAsync(
  target: PathArgument | number,
  bytes: Uint8Array,
  flags: number,
  permissions: number,
  flush: boolean,
  signal?: AbortSignal,
): Promise<void> {
  if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
  const opened = typeof target !== "number";
  const handle =
    typeof target === "number"
      ? target
      : await performOpenAsync(target, flags, permissions);
  try {
    await writeAllBytesAsync(handle, bytes, signal);
    if (flush) await performFsyncAsync(handle);
  } finally {
    if (opened) await performCloseAsync(handle);
  }
}

export async function performMkdirAsync(
  source: PathArgument,
  recursive: boolean,
  permissions: number,
): Promise<string | undefined> {
  const status = await callAsync("mkdir", source.bytes, permissions);
  if (status === 0) return recursive ? source.text : undefined;
  if (!recursive) checked(status, "mkdir", source);
  if (
    status === -ERR_EEXIST &&
    (await statPathAsync("stat", source, false, false))?.isDirectory() === true
  )
    return undefined;
  if (status !== -ERR_ENOENT) checked(status, "mkdir", source);
  const parent = dirname(source.text);
  if (parent === source.text) checked(status, "mkdir", source);
  const first = await performMkdirAsync(
    pathArgument(parent),
    true,
    permissions,
  );
  const retried = await callAsync("mkdir", source.bytes, permissions);
  if (
    retried === -ERR_EEXIST &&
    (await statPathAsync("stat", source, false, false))?.isDirectory() === true
  )
    return first;
  checked(retried, "mkdir", source);
  return first ?? source.text;
}

export async function performMkdtempAsync(
  source: PathArgument,
  selected: string | undefined,
): Promise<string | Buffer> {
  const template = new Uint8Array(source.bytes.length + 6);
  const length = source.bytes.length - 1;
  template.set(source.bytes.subarray(0, length));
  template.fill(88, length, length + 6);
  const templateArg: PathArgument = {
    bytes: template,
    text: source.text + "XXXXXX",
  };
  await checkedAsync(
    "mkdtemp",
    template,
    undefined,
    undefined,
    "mkdtemp",
    templateArg,
  );
  return encoded(template.subarray(0, -1), selected, "utf8");
}

async function scanPathAsync(
  source: PathArgument,
  syscall = "scandir",
  includePath = true,
): Promise<Entry[]> {
  let bytes = new Uint8Array(65536);
  let length = checked(
    await scanAsync(source.bytes, bytes, false),
    syscall,
    includePath ? source : undefined,
  );
  if (length > bytes.length) {
    bytes = new Uint8Array(length);
    length = checked(
      await scanAsync(source.bytes, bytes, false),
      syscall,
      includePath ? source : undefined,
    );
  }
  const result: Entry[] = [];
  const bare = source.bytes.subarray(0, -1);
  for (let i = 0; i < length;) {
    const kind = bytes[i] ?? 0;
    const width = (bytes[i + 1] ?? 0) + ((bytes[i + 2] ?? 0) << 8);
    const name = bytes.subarray(i + 3, i + 3 + width);
    i += 3 + width;
    const known = directoryMode(kind);
    let modeValue = known;
    if (modeValue === 0) {
      const info = await statPathAsync(
        "lstat",
        pathArgument(joinBytes(bare, name)),
        false,
        false,
      );
      modeValue = Number(info?.mode ?? 0);
    }
    result.push({ name, mode: modeValue });
  }
  return result;
}

async function scanUtf8NamesAsync(
  source: PathArgument,
  syscall = "scandir",
  includePath = true,
): Promise<string[]> {
  let bytes = new Uint8Array(65536);
  let length = checked(
    await scanAsync(source.bytes, bytes, true),
    syscall,
    includePath ? source : undefined,
  );
  if (length === 0) return [];
  if (length > bytes.length) {
    bytes = new Uint8Array(length);
    length = checked(
      await scanAsync(source.bytes, bytes, true),
      syscall,
      includePath ? source : undefined,
    );
    if (length === 0) return [];
  }
  return utf8Decoder.decode(bytes.subarray(0, length)).split("\0");
}

async function listPathAsync(
  root: PathArgument,
  options: ListFlags,
  selected: string | undefined,
  followSymlinks: boolean,
  syscall = "scandir",
  includePath = true,
): Promise<DirectoryResult[]> {
  const withFileTypes = options.withFileTypes === true;
  const recursive = options.recursive === true;
  const isUtf8 =
    selected === undefined || selected === "utf8" || selected === "utf-8";

  if (!recursive) {
    if (isUtf8 && !withFileTypes) {
      return scanUtf8NamesAsync(root, syscall, includePath);
    }
    const entries = await scanPathAsync(root, syscall, includePath);
    const items: DirectoryResult[] = [];
    if (withFileTypes) {
      const parent = root.text;
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (entry === undefined) continue;
        items.push(
          new Dirent(encoded(entry.name, selected, "utf8"), parent, entry.mode),
        );
      }
    } else {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (entry !== undefined)
          items.push(encoded(entry.name, selected, "utf8"));
      }
    }
    return items;
  }

  const items: DirectoryResult[] = [];
  const queue: QueueItem[] = [{ source: root, relative: undefined }];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    if (current === undefined) break;
    const source = current.source;
    const bare = source.bytes.subarray(0, -1);
    const entries = await scanPathAsync(
      source,
      head === 0 ? syscall : "scandir",
      head === 0 ? includePath : true,
    );
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry === undefined) continue;
      const complete =
        current.relative === undefined
          ? entry.name
          : joinBytes(current.relative, entry.name);
      if (withFileTypes)
        items.push(
          new Dirent(
            encoded(entry.name, selected, "utf8"),
            source.text,
            entry.mode,
          ),
        );
      else items.push(encoded(complete, selected, "utf8"));
      const child = joinBytes(bare, entry.name);
      let recurse = entry.mode === constants.S_IFDIR;
      if (!recurse && followSymlinks && entry.mode === constants.S_IFLNK) {
        try {
          const target = await statPathAsync(
            "stat",
            pathArgument(child),
            false,
            false,
          );
          recurse = target !== undefined && target.isDirectory();
        } catch {
          recurse = false;
        }
      }
      if (recurse) {
        const savedRelative =
          current.relative === undefined
            ? new Uint8Array(entry.name)
            : complete;
        queue.push({ source: pathArgument(child), relative: savedRelative });
      }
    }
  }
  return items;
}

export function performReaddirAsync(
  source: PathArgument,
  settings: ListFlags,
  selected: string | undefined,
): Promise<DirectoryResult[]> {
  return listPathAsync(source, settings, selected, true);
}

export async function performOpendirAsync(
  source: PathArgument,
  selected: string | undefined,
  recursive: boolean,
): Promise<Dir> {
  const entries = await listPathAsync(
    source,
    {
      withFileTypes: true,
      recursive,
    },
    selected,
    false,
    "opendir",
    false,
  );
  return new Dir(
    source.text,
    entries.filter((entry) => entry instanceof Dirent),
  );
}

export async function performRmdirAsync(source: PathArgument): Promise<void> {
  await checkedAsync(
    "rmdir",
    source.bytes,
    undefined,
    undefined,
    "rmdir",
    source,
  );
}

export async function performUnlinkAsync(source: PathArgument): Promise<void> {
  await checkedAsync(
    "unlink",
    source.bytes,
    undefined,
    undefined,
    "unlink",
    source,
  );
}

export async function performRmAsync(
  source: PathArgument,
  validated: ValidatedRmOptions,
): Promise<void> {
  const info = await statPathAsync("lstat", source, false, false);
  if (info === undefined) {
    if (validated.force) return;
    checked(-ERR_ENOENT, "lstat", source);
    return;
  }
  if (!info.isDirectory()) {
    await performUnlinkAsync(source);
    return;
  }
  if (!validated.recursive)
    throw fsSystemError("ERR_FS_EISDIR", "Path is a directory", {
      code: "EISDIR",
      message: "is a directory",
      path: source.text,
      syscall: "rm",
      errno: ERR_EISDIR,
    });
  interface RmFrame {
    readonly source: PathArgument;
    readonly bare: Uint8Array;
    readonly entered: boolean;
  }
  const stack: RmFrame[] = [
    { source, bare: source.bytes.subarray(0, -1), entered: false },
  ];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) break;
    if (frame.entered) {
      await performRmdirAsync(frame.source);
      continue;
    }
    stack.push({ source: frame.source, bare: frame.bare, entered: true });
    for (const child of await scanPathAsync(frame.source)) {
      const childBytes = joinBytes(frame.bare, child.name);
      const childArg = pathArgument(childBytes);
      const childInfo = await statPathAsync("lstat", childArg, false, false);
      if (childInfo === undefined) {
        if (validated.force) continue;
        checked(-ERR_ENOENT, "lstat", childArg);
        return;
      }
      if (childInfo.isDirectory()) {
        stack.push({
          source: childArg,
          bare: childBytes,
          entered: false,
        });
      } else {
        await performUnlinkAsync(childArg);
      }
    }
  }
}

export async function performTwoPathsAsync(
  operation: string,
  from: PathArgument,
  to: PathArgument,
): Promise<void> {
  await checkedAsync(
    operation,
    from.bytes,
    to.bytes,
    undefined,
    operation,
    from,
    to,
  );
}

export async function performReadlinkAsync(
  source: PathArgument,
  selected: string | undefined,
): Promise<string | Buffer> {
  for (let size = 256; size <= 1048576; size *= 2) {
    const buffer = new Uint8Array(size);
    const count = await checkedAsync(
      "readlink",
      source.bytes,
      buffer,
      undefined,
      "readlink",
      source,
    );
    if (count < size)
      return encoded(buffer.subarray(0, count), selected, "utf8");
  }
  checked(-ERR_ENAMETOOLONG, "readlink", source);
  throw new Error("Invalid readlink result");
}

export async function performRealpathAsync(
  input: PathArgument,
  selected: string | undefined,
): Promise<string | Buffer> {
  if (input.text === "") checked(-ERR_ENOENT, "realpath", input);
  const absolute = resolve(input.text);
  let pending = absolute.split("/");
  const resolved: string[] = [];
  let links = 0;
  while (pending.length > 0) {
    const part = pending.shift();
    if (part === undefined || part === "" || part === ".") continue;
    if (part === "..") {
      resolved.pop();
      continue;
    }
    const next = "/" + [...resolved, part].join("/");
    const info = await statPathAsync("lstat", pathArgument(next), false, true);
    if (info?.isSymbolicLink() === true) {
      if (++links > 40) checked(-ERR_ELOOP, "realpath", input);
      const target = await performReadlinkAsync(pathArgument(next), undefined);
      if (typeof target !== "string") throw new Error("Invalid symbolic link");
      if (target.startsWith("/")) resolved.length = 0;
      pending = [...target.split("/"), ...pending];
    } else {
      if (pending.length > 0 && info?.isDirectory() !== true)
        checked(-ERR_ENOTDIR, "realpath", input);
      resolved.push(part);
    }
  }
  const finalPath = "/" + resolved.join("/");
  if (selected === undefined || selected === "utf8" || selected === "utf-8")
    return finalPath;
  return encoded(Buffer.from(finalPath), selected, "utf8");
}

export async function performRealpathNativeAsync(
  source: PathArgument,
  selected: string | undefined,
): Promise<string | Buffer> {
  const output = new Uint8Array(PATH_MAX);
  await checkedAsync(
    "realpath",
    source.bytes,
    output,
    undefined,
    "realpath",
    source,
  );
  const end = output.indexOf(0);
  return encoded(
    output.subarray(0, end < 0 ? output.length : end),
    selected,
    "utf8",
  );
}

export async function performChmodAsync(
  source: PathArgument,
  permissions: number,
): Promise<void> {
  await checkedAsync(
    "chmod",
    source.bytes,
    permissions,
    undefined,
    "chmod",
    source,
  );
}

export async function performFchmodAsync(
  handle: number,
  permissions: number,
): Promise<void> {
  await checkedAsync("fchmod", handle, permissions, undefined, "fchmod");
}

export async function performOwnershipAsync(
  operation: "chown" | "lchown",
  source: PathArgument,
  uid: number,
  gid: number,
): Promise<void> {
  await checkedAsync(operation, source.bytes, uid, gid, operation, source);
}

export async function performFchownAsync(
  handle: number,
  uid: number,
  gid: number,
): Promise<void> {
  await checkedAsync("fchown", handle, uid, gid, "fchown");
}

export async function performTimesAsync(
  operation: "utimes" | "lutimes",
  source: PathArgument,
  a: number,
  m: number,
): Promise<void> {
  await checkedAsync(operation, source.bytes, a, m, operation, source);
}

export async function performFutimesAsync(
  handle: number,
  a: number,
  m: number,
): Promise<void> {
  await checkedAsync("futimes", handle, a, m, "futimes");
}

export function performCopyFileAsync(
  source: PathArgument,
  target: PathArgument,
  flags: number,
): Promise<void> {
  return new Promise<void>((resolvePromise, rejectPromise) => {
    const submitted = fsCopyFileOffload(
      source.bytes,
      target.bytes,
      flags,
      (status: number) => {
        try {
          checked(status, "copyfile", source, target);
          resolvePromise();
        } catch (error) {
          rejectPromise(error);
        }
      },
    );
    if (!submitted) {
      fsPromise(() => performCopyFileSync(source, target, flags)).then(
        resolvePromise,
        rejectPromise,
      );
    }
  });
}

export {
  validateStatOptions,
  statPathSync,
  fstatFdSync,
  statfsPathSync,
  statPathAsync,
  fstatFdAsync,
  statfsPathAsync,
};

export default {
  constants,
  Stats,
  BigIntStats,
  StatFs,
  Dirent,
  Dir,
  openSync,
  closeSync,
  accessSync,
  existsSync,
  statSync,
  lstatSync,
  fstatSync,
  statfsSync,
  readSync,
  writeSync,
  readvSync,
  writevSync,
  fsyncSync,
  fdatasyncSync,
  truncateSync,
  ftruncateSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  opendirSync,
  readdirSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  renameSync,
  copyFileSync,
  cpSync,
  linkSync,
  symlinkSync,
  readlinkSync,
  realpathSync,
  chmodSync,
  fchmodSync,
  chownSync,
  lchownSync,
  fchownSync,
  utimesSync,
  futimesSync,
  lutimesSync,
};
