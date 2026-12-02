import { Buffer } from "node:buffer";
import {
  codedError,
  fsSystemError,
  invalidArgument,
  outOfRange,
} from "./coded-errors.ts";
import {
  c,
  call,
  checked,
  constants,
  fd,
  FileKind,
  integer,
  joinBytes,
  mode,
  openFlags,
  pathArgument,
  type PathLike,
} from "./fs-common.ts";
import { fsScan, fsVector } from "./fs-syscalls.ts";
import { fsPromise } from "./fs-turn.ts";
import {
  fstatSync,
  lstatSync,
  statSync,
  statfsSync,
  Stats,
  BigIntStats,
  StatFs,
} from "./fs-stats.ts";
import { currentDirectory } from "./path-cwd.ts";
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
interface FileOptions {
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

function position(value: Position | undefined): number {
  if (value === null || value === undefined) return -1;
  const offset = typeof value === "bigint" ? Number(value) : value;
  return integer(offset, "position", -1, Number.MAX_SAFE_INTEGER);
}
function window(view: Bytes): Uint8Array {
  if (!ArrayBuffer.isView(view))
    throw invalidArgument("buffer", "an ArrayBuffer view", view);
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}
function range(buffer: Bytes, settings: ReadOptions): Uint8Array {
  const bytes = window(buffer);
  const start = integer(settings.offset ?? 0, "offset", 0, bytes.length);
  const length = integer(
    settings.length ?? bytes.length - start,
    "length",
    0,
    bytes.length - start,
  );
  return bytes.subarray(start, start + length);
}
function fileOptions(options: FileEncoding | undefined): FileOptions {
  if (options == null) return {};
  if (typeof options === "string") return { encoding: options };
  if (typeof options !== "object" || Array.isArray(options))
    throw invalidArgument("options", "an object or string", options);
  if (options.flush !== undefined && typeof options.flush !== "boolean")
    throw invalidArgument("options.flush", "a boolean", options.flush);
  return options;
}
function encoding(
  value: string | null | undefined,
  allowBuffer = false,
): string | undefined {
  if (value == null) return undefined;
  if (typeof value !== "string")
    throw invalidArgument("encoding", "a string", value);
  if (!(allowBuffer && value === "buffer") && !Buffer.isEncoding(value))
    throw codedError(
      new TypeError("Unknown encoding: " + value),
      "ERR_UNKNOWN_ENCODING",
    );
  return value;
}
function encoded(
  bytes: Uint8Array,
  selected: string | undefined,
  defaultEncoding?: string,
): string | Buffer {
  const buffer = Buffer.from(bytes);
  if (
    selected === "buffer" ||
    (selected === undefined && defaultEncoding === undefined)
  )
    return buffer;
  return buffer.toString(selected ?? defaultEncoding);
}

export function openSync(
  path: PathLike,
  flags: string | number = "r",
  permissions?: string | number,
): number {
  const file = pathArgument(path);
  return checked(
    call("open", file.bytes, openFlags(flags), mode(permissions, 0o666)),
    "open",
    file,
  );
}
export function closeSync(handle: number): void {
  checked(call("close", fd(handle)), "close");
}
export function accessSync(
  path: PathLike,
  flags: number = constants.F_OK,
): void {
  const file = pathArgument(path);
  checked(
    call("access", file.bytes, integer(flags, "mode", 0, 7)),
    "access",
    file,
  );
}
export function existsSync(path: PathLike): boolean {
  try {
    accessSync(path);
    return true;
  } catch {
    return false;
  }
}
export function readSync(
  handle: number,
  buffer: Bytes,
  offset?: number | ReadOptions,
  length?: number,
  at?: Position,
): number {
  const settings: ReadOptions =
    typeof offset === "object" && offset !== null
      ? offset
      : { offset, length, position: at };
  const bytes = range(buffer, settings);
  return checked(
    call("read", fd(handle), bytes, position(settings.position)),
    "read",
  );
}
export function writeSync(
  handle: number,
  data: Bytes | string,
  offset?: number | ReadOptions | bigint | null,
  length?: number | string,
  at?: Position,
): number {
  if (typeof data === "string") {
    const bytes = Buffer.from(
      data,
      encoding(typeof length === "string" ? length : undefined),
    );
    const where =
      typeof offset === "object" && offset !== null ? offset.position : offset;
    return checked(call("write", fd(handle), bytes, position(where)), "write");
  }
  const settings: ReadOptions =
    typeof offset === "object" && offset !== null
      ? offset
      : {
          offset: typeof offset === "number" ? offset : undefined,
          length: typeof length === "number" ? length : undefined,
          position: at,
        };
  return checked(
    call(
      "write",
      fd(handle),
      range(data, settings),
      position(settings.position),
    ),
    "write",
  );
}
function vector(
  handle: number,
  views: readonly Bytes[],
  at: Position | undefined,
  writing: boolean,
): number {
  const descriptor = fd(handle);
  const where = position(at);
  if (!Array.isArray(views))
    throw invalidArgument("buffers", "an array", views);
  const windows = views.map(window);
  if (windows.length === 0) return 0;
  const lengths = windows.map((item) => item.length);
  const flat = new Uint8Array(
    lengths.reduce((total, length) => total + length, 0),
  );
  if (writing) {
    let offset = 0;
    for (const item of windows) {
      flat.set(item, offset);
      offset += item.length;
    }
  }
  const count = checked(
    fsVector(descriptor, flat, lengths.join(","), where, writing),
    writing ? "writev" : "readv",
  );
  if (!writing) {
    let offset = 0;
    for (const item of windows) {
      if (offset === count) break;
      const copied = Math.min(item.length, count - offset);
      item.set(flat.subarray(offset, offset + copied));
      offset += copied;
    }
  }
  return count;
}
export function readvSync(
  handle: number,
  buffers: readonly Bytes[],
  at?: Position,
): number {
  return vector(handle, buffers, at, false);
}
export function writevSync(
  handle: number,
  buffers: readonly Bytes[],
  at?: Position,
): number {
  return vector(handle, buffers, at, true);
}
export function fsyncSync(handle: number): void {
  checked(call("fsync", fd(handle)), "fsync");
}
export function fdatasyncSync(handle: number): void {
  checked(call("fdatasync", fd(handle)), "fdatasync");
}
export function ftruncateSync(handle: number, length = 0): void {
  checked(
    call(
      "ftruncate",
      fd(handle),
      Math.max(
        0,
        integer(
          length,
          "len",
          -Number.MAX_SAFE_INTEGER,
          Number.MAX_SAFE_INTEGER,
        ),
      ),
    ),
    "ftruncate",
  );
}
export function truncateSync(path: PathLike | number, length = 0): void {
  if (typeof path === "number") {
    ftruncateSync(path, length);
    return;
  }
  const file = pathArgument(path);
  checked(
    call(
      "truncate",
      file.bytes,
      Math.max(
        0,
        integer(
          length,
          "len",
          -Number.MAX_SAFE_INTEGER,
          Number.MAX_SAFE_INTEGER,
        ),
      ),
    ),
    "truncate",
    file,
  );
}

export function readFileSync(
  path: PathLike | number,
  options?: FileEncoding,
): string | Buffer {
  const settings = fileOptions(options);
  const selected = encoding(settings.encoding);
  const opened = typeof path !== "number";
  const handle =
    typeof path === "number" ? fd(path) : openSync(path, settings.flag ?? "r");
  try {
    if (fstatSync(handle).isDirectory()) checked(-c("EISDIR"), "read");
    const blocks: Uint8Array[] = [];
    for (;;) {
      const chunk = new Uint8Array(65536);
      const bytes = readSync(handle, chunk);
      if (bytes === 0) break;
      blocks.push(chunk.subarray(0, bytes));
    }
    const result = Buffer.concat(blocks);
    return selected === undefined ? result : result.toString(selected);
  } finally {
    if (opened) closeSync(handle);
  }
}
function writeAll(handle: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.length) {
    const count = writeSync(handle, bytes, offset);
    if (count === 0) checked(-c("EIO"), "write");
    offset += count;
  }
}
function writeFile(
  path: PathLike | number,
  data: Bytes | string,
  options: FileEncoding | undefined,
  append: boolean,
): void {
  const settings = fileOptions(options);
  const selected = encoding(settings.encoding);
  const bytes =
    typeof data === "string" ? Buffer.from(data, selected) : window(data);
  const opened = typeof path !== "number";
  const handle =
    typeof path === "number"
      ? fd(path)
      : openSync(path, settings.flag ?? (append ? "a" : "w"), settings.mode);
  try {
    writeAll(handle, bytes);
    if (settings.flush === true) fsyncSync(handle);
  } finally {
    if (opened) closeSync(handle);
  }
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

export function mkdirSync(
  path: PathLike,
  options?: { recursive?: boolean; mode?: string | number } | number | string,
): string | undefined {
  const source = pathArgument(path);
  const settings =
    typeof options === "object" && options !== null
      ? options
      : { mode: options, recursive: false };
  const permissions = mode(settings.mode, 0o777);
  const status = call("mkdir", source.bytes, permissions);
  if (settings.recursive !== true) {
    checked(status, "mkdir", source);
    return undefined;
  }
  if (status >= 0) return source.text;
  if (
    status === -c("EEXIST") &&
    statSync(path, { throwIfNoEntry: false })?.isDirectory() === true
  )
    return undefined;
  if (status !== -c("ENOENT")) checked(status, "mkdir", source);
  const parent = dirname(source.text);
  if (parent === source.text) checked(status, "mkdir", source);
  const first = mkdirSync(parent, { recursive: true, mode: permissions });
  const retried = call("mkdir", source.bytes, permissions);
  if (
    retried === -c("EEXIST") &&
    statSync(path, { throwIfNoEntry: false })?.isDirectory() === true
  )
    return first;
  checked(retried, "mkdir", source);
  return first ?? source.text;
}

export function mkdtempSync(
  prefix: PathLike,
  options?: string | { encoding?: string | null },
): string | Buffer {
  const source = pathArgument(prefix, "prefix");
  const selected = encoding(
    typeof options === "string" ? options : options?.encoding,
    true,
  );
  const template = new Uint8Array(source.bytes.length + 6);
  const length = source.bytes.length - 1;
  template.set(source.bytes.subarray(0, length));
  template.fill(88, length, length + 6);
  checked(call("mkdtemp", template), "mkdtemp", source);
  return encoded(template.subarray(0, -1), selected, "utf8");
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
function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const limit = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < limit; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}
function scan(path: PathLike): Entry[] {
  const source = pathArgument(path);
  let bytes: Uint8Array;
  let length = 4096;
  for (;;) {
    bytes = new Uint8Array(length);
    length = checked(fsScan(source.bytes, bytes), "scandir", source);
    if (length <= bytes.length) break;
  }
  const result: Entry[] = [];
  const bare = source.bytes.subarray(0, -1);
  for (let i = 0; i < length;) {
    const kind = bytes[i] ?? 0;
    const width = (bytes[i + 1] ?? 0) + (bytes[i + 2] ?? 0) * 256;
    const name = bytes.subarray(i + 3, i + 3 + width);
    i += 3 + width;
    if (
      name[0] === 46 &&
      (name.length === 1 || (name.length === 2 && name[1] === 46))
    )
      continue;
    const known = directoryMode(kind);
    result.push({
      name,
      mode:
        known === 0
          ? Number(lstatSync(joinBytes(bare, name))?.mode ?? 0)
          : known,
    });
  }
  // Match libuv's uv__fs_scandir_sort (strcmp byte order).
  result.sort((a, b) => compareBytes(a.name, b.name));
  return result;
}

export class Dirent extends FileKind {
  constructor(
    readonly name: string | Buffer,
    readonly parentPath: string,
    kind: number,
  ) {
    super(kind);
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
      throw invalidArgument("callback", "a function", callback);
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
      throw invalidArgument("callback", "a function", callback);
    const result = fsPromise(() => this.closeSync());
    if (callback === undefined) return result;
    result.then(() => callback(null), callback);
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
  *[Symbol.iterator](): IterableIterator<Dirent> {
    for (;;) {
      const entry = this.readSync();
      if (entry === null) return;
      yield entry;
    }
  }
}
type DirectoryResult = string | Buffer | Dirent;
interface QueueItem {
  readonly path: PathLike;
  readonly relative: Uint8Array | undefined;
}
function list(
  root: PathLike,
  options: DirectoryOptions,
  selected: string | undefined,
  followSymlinks: boolean,
): DirectoryResult[] {
  const items: DirectoryResult[] = [];
  const queue: QueueItem[] = [{ path: root, relative: undefined }];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    if (current === undefined) break;
    const source = pathArgument(current.path);
    const bare = source.bytes.subarray(0, -1);
    for (const entry of scan(current.path)) {
      const complete =
        current.relative === undefined
          ? entry.name
          : joinBytes(current.relative, entry.name);
      if (options.withFileTypes === true)
        items.push(
          new Dirent(
            encoded(entry.name, selected, "utf8"),
            source.text,
            entry.mode,
          ),
        );
      else items.push(encoded(complete, selected, "utf8"));
      if (options.recursive === true) {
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
        if (recurse) queue.push({ path: child, relative: complete });
      }
    }
  }
  return items;
}
export function readdirSync(
  path: PathLike,
  options?: DirectoryOptions | string | null,
): DirectoryResult[] {
  const settings =
    typeof options === "string" ? { encoding: options } : (options ?? {});
  return list(path, settings, encoding(settings.encoding, true), true);
}
export function opendirSync(
  path: PathLike,
  options?: DirectoryOptions & { bufferSize?: number },
): Dir {
  const source = pathArgument(path);
  if (options?.bufferSize !== undefined)
    integer(options.bufferSize, "bufferSize", 1, 0xffffffff);
  const selected = encoding(options?.encoding, true);
  const entries = list(
    path,
    {
      encoding: selected,
      withFileTypes: true,
      recursive: options?.recursive,
    },
    selected,
    false,
  );
  return new Dir(
    source.text,
    entries.filter((entry) => entry instanceof Dirent),
  );
}
export function rmdirSync(path: PathLike): void {
  const source = pathArgument(path);
  checked(call("rmdir", source.bytes), "rmdir", source);
}
export function unlinkSync(path: PathLike): void {
  const source = pathArgument(path);
  checked(call("unlink", source.bytes), "unlink", source);
}
function validateBooleanProperty(
  value: unknown,
  name: string,
  fallback: boolean,
): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    let received: string;
    if (value === null) received = "null";
    else if (typeof value === "object") received = "an instance of Object";
    else received = "type " + typeof value + " (" + String(value) + ")";
    throw codedError(
      new TypeError(
        'The "' +
          name +
          '" property must be of type boolean. Received ' +
          received,
      ),
      "ERR_INVALID_ARG_TYPE",
    );
  }
  return value;
}

function validateRmOptions(options: unknown): {
  readonly force: boolean;
  readonly recursive: boolean;
  readonly maxRetries: number;
  readonly retryDelay: number;
} {
  if (options === undefined)
    return { force: false, recursive: false, maxRetries: 0, retryDelay: 100 };
  if (options === null || typeof options !== "object" || Array.isArray(options))
    throw invalidArgument("options", "of type object", options);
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
      throw invalidArgument("options.maxRetries", "of type number", rawRetries);
    if (
      !Number.isInteger(rawRetries) ||
      rawRetries < 0 ||
      rawRetries > 4294967295
    )
      throw outOfRange(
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
      throw invalidArgument("options.retryDelay", "of type number", rawDelay);
    if (!Number.isInteger(rawDelay) || rawDelay < 0 || rawDelay > 2147483647)
      throw outOfRange("options.retryDelay", ">= 0 && <= 2147483647", rawDelay);
    retryDelay = rawDelay;
  }
  return { force, recursive, maxRetries, retryDelay };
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
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info === undefined) {
    if (validated.force) return;
    checked(-c("ENOENT"), "lstat", source);
    return;
  }
  if (!info.isDirectory()) {
    unlinkSync(path);
    return;
  }
  if (!validated.recursive)
    throw fsSystemError("ERR_FS_EISDIR", "Path is a directory", {
      code: "EISDIR",
      message: "is a directory",
      path: source.text,
      syscall: "rm",
      errno: c("EISDIR"),
    });
  interface RmFrame {
    readonly target: PathLike;
    readonly bare: Uint8Array;
    readonly entered: boolean;
  }
  const stack: RmFrame[] = [
    { target: path, bare: source.bytes.subarray(0, -1), entered: false },
  ];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) break;
    if (frame.entered) {
      rmdirSync(frame.target);
      continue;
    }
    stack.push({ target: frame.target, bare: frame.bare, entered: true });
    for (const child of scan(frame.target)) {
      const childBytes = joinBytes(frame.bare, child.name);
      const childInfo = lstatSync(childBytes, { throwIfNoEntry: false });
      if (childInfo === undefined) {
        if (validated.force) continue;
        checked(-c("ENOENT"), "lstat", pathArgument(childBytes));
        return;
      }
      if (childInfo.isDirectory()) {
        stack.push({
          target: childBytes,
          bare: childBytes,
          entered: false,
        });
      } else {
        unlinkSync(childBytes);
      }
    }
  }
}

function twoPaths(operation: string, path: PathLike, dest: PathLike): void {
  const from = pathArgument(path);
  const to = pathArgument(dest, "dest");
  checked(call(operation, from.bytes, to.bytes), operation, from, to);
}
export function renameSync(oldPath: PathLike, newPath: PathLike): void {
  twoPaths("rename", oldPath, newPath);
}
export function linkSync(existingPath: PathLike, newPath: PathLike): void {
  twoPaths("link", existingPath, newPath);
}
export function symlinkSync(
  target: PathLike,
  path: PathLike,
  _type?: "file" | "dir" | "junction",
): void {
  twoPaths("symlink", target, path);
}
export function readlinkSync(
  path: PathLike,
  options?: string | { encoding?: string | null },
): string | Buffer {
  const source = pathArgument(path);
  const selected = encoding(
    typeof options === "string" ? options : options?.encoding,
    true,
  );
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
  checked(-c("ENAMETOOLONG"), "readlink", source);
  throw new Error("Invalid readlink result");
}

function realpath(
  path: PathLike,
  options?: string | { encoding?: string | null },
): string | Buffer {
  const input = pathArgument(path);
  const selected = encoding(
    typeof options === "string" ? options : options?.encoding,
    true,
  );
  const absolute = input.text.startsWith("/")
    ? input.text
    : currentDirectory() + "/" + input.text;
  if (input.text === "") checked(-c("ENOENT"), "realpath", input);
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
      if (++links > 40) checked(-c("ELOOP"), "realpath", input);
      const target = readlinkSync(next);
      if (typeof target !== "string") throw new Error("Invalid symbolic link");
      if (target.startsWith("/")) resolved.length = 0;
      pending = [...target.split("/"), ...pending];
    } else {
      if (pending.length > 0 && info?.isDirectory() !== true)
        checked(-c("ENOTDIR"), "realpath", input);
      resolved.push(part);
    }
  }
  return encoded(Buffer.from("/" + resolved.join("/")), selected, "utf8");
}
export const realpathSync = Object.assign(realpath, {
  native(
    path: PathLike,
    options?: string | { encoding?: string | null },
  ): string | Buffer {
    const source = pathArgument(path);
    const selected = encoding(
      typeof options === "string" ? options : options?.encoding,
      true,
    );
    const output = new Uint8Array(c("PATH_MAX"));
    checked(call("realpath", source.bytes, output), "realpath", source);
    const end = output.indexOf(0);
    return encoded(
      output.subarray(0, end < 0 ? output.length : end),
      selected,
      "utf8",
    );
  },
});

export function chmodSync(path: PathLike, permissions: string | number): void {
  const source = pathArgument(path);
  checked(call("chmod", source.bytes, mode(permissions, 0)), "chmod", source);
}
export function fchmodSync(handle: number, permissions: string | number): void {
  checked(call("fchmod", fd(handle), mode(permissions, 0)), "fchmod");
}
function owner(value: number, key: string): number {
  return integer(value, key, -1, 0xffffffff) === -1 ? 0xffffffff : value;
}
function ownership(
  operation: string,
  path: PathLike,
  uid: number,
  gid: number,
): void {
  const source = pathArgument(path);
  checked(
    call(operation, source.bytes, owner(uid, "uid"), owner(gid, "gid")),
    operation,
    source,
  );
}
export function chownSync(path: PathLike, uid: number, gid: number): void {
  ownership("chown", path, uid, gid);
}
export function lchownSync(path: PathLike, uid: number, gid: number): void {
  ownership("lchown", path, uid, gid);
}
export function fchownSync(handle: number, uid: number, gid: number): void {
  checked(
    call("fchown", fd(handle), owner(uid, "uid"), owner(gid, "gid")),
    "fchown",
  );
}
export type Time = Date | string | number;
function seconds(value: Time, name: string): number {
  const time =
    value instanceof Date
      ? value.getTime() / 1000
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : value;
  if (typeof time !== "number" || !Number.isFinite(time))
    throw invalidArgument(name, "a Date or timestamp", value);
  return time < 0 && !(value instanceof Date) ? Date.now() / 1000 : time;
}
function times(operation: string, path: PathLike, a: Time, m: Time): void {
  const source = pathArgument(path);
  checked(
    call(operation, source.bytes, seconds(a, "atime"), seconds(m, "mtime")),
    operation,
    source,
  );
}
export function utimesSync(path: PathLike, a: Time, m: Time): void {
  times("utimes", path, a, m);
}
export function lutimesSync(path: PathLike, a: Time, m: Time): void {
  times("lutimes", path, a, m);
}
export function futimesSync(handle: number, a: Time, m: Time): void {
  checked(
    call("futimes", fd(handle), seconds(a, "atime"), seconds(m, "mtime")),
    "futimes",
  );
}

export function copyFileSync(src: PathLike, dest: PathLike, flags = 0): void {
  const source = pathArgument(src);
  const target = pathArgument(dest, "dest");
  integer(flags, "mode", 0, 7);
  if ((flags & constants.COPYFILE_FICLONE_FORCE) !== 0)
    checked(-c("ENOTSUP"), "copyfile", source, target);
  const input = checked(
    call("open", source.bytes, constants.O_RDONLY, 0),
    "copyfile",
    source,
    target,
  );
  try {
    const before = fstatSync(input, { bigint: true });
    if (before.isDirectory()) checked(-c("EISDIR"), "copyfile", source, target);
    const mode =
      constants.O_WRONLY |
      constants.O_CREAT |
      ((flags & constants.COPYFILE_EXCL) !== 0 ? constants.O_EXCL : 0);
    const output = checked(
      call("open", target.bytes, mode, Number(before.mode) & 0o777),
      "copyfile",
      source,
      target,
    );
    try {
      const after = fstatSync(output, { bigint: true });
      if (before.dev === after.dev && before.ino === after.ino) return;
      ftruncateSync(output);
      const buffer = new Uint8Array(65536);
      for (;;) {
        const count = readSync(input, buffer);
        if (count === 0) break;
        writeAll(output, buffer.subarray(0, count));
      }
      fchmodSync(output, Number(before.mode) & 0o777);
    } finally {
      closeSync(output);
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
    closeSync(input);
  }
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

interface ValidatedCopyOptions {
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

function validateCopyOptions(options: unknown): ValidatedCopyOptions {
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
    throw invalidArgument("options", "of type object", options);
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
      throw invalidArgument("options.mode", "of type number", rawMode);
    copyMode = integer(rawMode, "options.mode", 0, 7);
  }
  const rawFilter: unknown = Reflect.get(options, "filter");
  if (rawFilter !== undefined && typeof rawFilter !== "function")
    throw invalidArgument("options.filter", "of type function", rawFilter);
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
    errno: c("EEXIST"),
    code: "EEXIST",
  });
}

function cpErrorSame(src: string, asyncMode: boolean): Error {
  if (asyncMode)
    return fsSystemError("ERR_FS_CP_EINVAL", "Invalid src or dest", {
      message: "src and dest cannot be the same",
      path: src,
      syscall: "cp",
      errno: c("EINVAL"),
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
      errno: c("EINVAL"),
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
      errno: c("EISDIR"),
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
        errno: c("EISDIR"),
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
        errno: c("ENOTDIR"),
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
        errno: c("EINVAL"),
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
        errno: c("EINVAL"),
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
        errno: c("EINVAL"),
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
        errno: c("EINVAL"),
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
      -c("ENOENT"),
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
  const source = pathArgument(src).text;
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

async function copyEntryAsync(
  srcStat: CpStat,
  destStat: CpStat | undefined,
  src: string,
  dest: string,
  options: ValidatedCopyOptions,
): Promise<void> {
  if (srcStat.isFile()) {
    await fsPromise(() =>
      copySingleFile(srcStat, destStat, src, dest, options),
    );
    return;
  }
  if (srcStat.isDirectory()) {
    if (!options.recursive) throw cpErrorIsDir(src, true);
    if (destStat === undefined)
      await fsPromise(() => mkdirSync(dest, { recursive: true }));
    const entries = await fsPromise(() => readdirSync(src));
    for (const item of entries) {
      if (typeof item !== "string") continue;
      const srcChild = src + sep + item;
      const destChild = dest + sep + item;
      if (options.filter !== undefined) {
        const include = await options.filter(srcChild, destChild);
        if (!include) continue;
      }
      const childPaths = await fsPromise(() =>
        checkCpPaths(srcChild, destChild, options, true),
      );
      await copyEntryAsync(
        childPaths.srcStat,
        childPaths.destStat,
        srcChild,
        destChild,
        options,
      );
    }
    await fsPromise(() => {
      chmodSync(dest, Number(srcStat.mode) & 0o777);
      if (options.preserveTimestamps)
        utimesSync(dest, srcStat.atime, srcStat.mtime);
    });
    return;
  }
  if (srcStat.isSymbolicLink()) {
    await fsPromise(() => copySingleLink(destStat, src, dest, options, true));
    return;
  }
  throw cpErrorSpecial(srcStat, dest, true);
}

export async function cpAsync(
  src: PathLike,
  dest: PathLike,
  options?: CopyOptions,
): Promise<void> {
  const source = pathArgument(src).text;
  const destination = pathArgument(dest, "dest").text;
  const validated = validateCopyOptions(options);
  if (validated.filter !== undefined) {
    const include = await validated.filter(source, destination);
    if (!include) return;
  }
  const { srcStat, destStat } = await fsPromise(() =>
    checkCpPaths(source, destination, validated, true),
  );
  await fsPromise(() => {
    checkCpParentPaths(source, srcStat, destination, true);
    const parent = dirname(destination);
    if (!existsSync(parent)) mkdirSync(parent, { recursive: true });
  });
  await copyEntryAsync(srcStat, destStat, source, destination, validated);
}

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
