import { Buffer } from "node:buffer";
import { abortError } from "./coded-errors.ts";
import { EventEmitter } from "./events.ts";
import {
  constants as fsConstants,
  fsInvalidArgType,
  integer,
  mode as validateMode,
  openFlags,
  pathArgument,
  type PathLike,
} from "./fs-common.ts";
import sync, {
  cpAsync,
  fstatFdSync,
  performAccessSync,
  performChmodSync,
  performCloseSync,
  performCopyFileSync,
  performFchmodSync,
  performFchownSync,
  performFtruncateSync,
  performFutimesSync,
  performMkdirSync,
  performMkdtempSync,
  performOpendirSync,
  performOpenSync,
  performOwnershipSync,
  performReaddirSync,
  performReadFileSync,
  performReadlinkSync,
  performReadSync,
  performRealpathSync,
  performRmdirSync,
  performRmSync,
  performTimesSync,
  performTruncateSync,
  performTwoPathsSync,
  performUnlinkSync,
  performVectorSync,
  performWriteFileSync,
  performWriteSync,
  readFileDescriptorSync,
  statfsPathSync,
  statPathSync,
  validateDirectoryOptions,
  validateEncoding,
  validateFileData,
  validateFileOptions,
  validateMkdirOptions,
  validateOpendirOptions,
  validateOwner,
  validatePosition,
  validateReadRange,
  validateRmOptions,
  validateStatOptions,
  validateSymlinkType,
  validateTimeSeconds,
  validateTruncateLength,
  validateVectorViews,
  validateWriteArgs,
  writeAllBytesSync,
  type Bytes,
  type CopyOptions,
  type DirectoryOptions,
  type FileEncoding,
  type FileReadOptions,
  type Position,
  type ReadOptions,
  type Time,
} from "./fs-sync.ts";
import type { StatOptions } from "./fs-stats.ts";
import { defaultRead, fsPromise, validateFsSignal } from "./fs-turn.ts";
import {
  createReadStream,
  createWriteStream,
  type FileStreamOptions,
} from "./fs-streams.ts";
import { createInterface, type Interface } from "./readline.ts";
import { ReadableStream } from "./stream-web.ts";
import { watchEvents } from "./fs-watch.ts";

export { watchEvents as watch };

export type PromiseWriteData =
  Bytes | string | Iterable<string | Bytes> | AsyncIterable<string | Bytes>;

function closedHandleError(syscall: string): Error {
  return Object.assign(new Error("file closed"), {
    code: "EBADF",
    syscall,
  });
}

function isIterableData(
  value: unknown,
): value is Iterable<unknown> | AsyncIterable<unknown> {
  if (
    value === null ||
    (typeof value !== "object" && typeof value !== "function")
  )
    return false;
  return (
    typeof Reflect.get(value, Symbol.asyncIterator) === "function" ||
    typeof Reflect.get(value, Symbol.iterator) === "function"
  );
}

function normalizeChunk(chunk: unknown, selected?: string): Uint8Array {
  if (typeof chunk === "string") return Buffer.from(chunk, selected);
  if (chunk instanceof Uint8Array) return chunk;
  if (ArrayBuffer.isView(chunk))
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  throw fsInvalidArgType(
    "data",
    "of type string or an instance of Buffer, TypedArray, or DataView",
    chunk,
  );
}

async function writeIterableToDescriptor(
  handle: number,
  iterable: Iterable<unknown> | AsyncIterable<unknown>,
  selected: string | undefined,
  signal: AbortSignal | undefined,
  flush: boolean,
): Promise<void> {
  if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
  for await (const chunk of iterable) {
    if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
    const bytes = normalizeChunk(chunk, selected);
    if (bytes.length > 0)
      await fsPromise(() => writeAllBytesSync(handle, bytes));
  }
  if (flush) await fsPromise(() => sync.fsyncSync(handle));
}

export function stat(path: PathLike, options?: StatOptions) {
  try {
    const source = pathArgument(path);
    const validated = validateStatOptions(options);
    return fsPromise(() =>
      statPathSync("stat", source, validated.bigint, true),
    );
  } catch (error) {
    return Promise.reject(error);
  }
}

export function lstat(path: PathLike, options?: StatOptions) {
  try {
    const source = pathArgument(path);
    const validated = validateStatOptions(options);
    return fsPromise(() =>
      statPathSync("lstat", source, validated.bigint, true),
    );
  } catch (error) {
    return Promise.reject(error);
  }
}

export function statfs(path: PathLike, options?: { bigint?: boolean }) {
  try {
    const source = pathArgument(path);
    const validated = validateStatOptions(options);
    return fsPromise(() => statfsPathSync(source, validated.bigint));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function access(
  path: PathLike,
  flags: number = fsConstants.F_OK,
): Promise<void> {
  try {
    const source = pathArgument(path);
    const parsed = integer(flags, "mode", 0, 7);
    return fsPromise(() => performAccessSync(source, parsed));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function mkdir(
  path: PathLike,
  options?: { recursive?: boolean; mode?: string | number } | number | string,
): Promise<string | undefined> {
  try {
    const source = pathArgument(path);
    const { recursive, permissions } = validateMkdirOptions(options);
    return fsPromise(() => performMkdirSync(source, recursive, permissions));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function mkdtemp(
  prefix: PathLike,
  options?: string | { encoding?: string | null },
) {
  try {
    const source = pathArgument(prefix, "prefix");
    const settings = validateDirectoryOptions(options);
    const selected = validateEncoding(settings.encoding, true);
    return fsPromise(() => performMkdtempSync(source, selected));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function opendir(
  path: PathLike,
  options?: DirectoryOptions & { bufferSize?: number },
) {
  try {
    const source = pathArgument(path);
    const validated = validateOpendirOptions(options);
    return fsPromise(() =>
      performOpendirSync(source, validated.encoding, validated.recursive),
    );
  } catch (error) {
    return Promise.reject(error);
  }
}

export function readdir(
  path: PathLike,
  options?: DirectoryOptions | string | null,
) {
  try {
    const source = pathArgument(path);
    const settings = validateDirectoryOptions(options);
    const selected = validateEncoding(settings.encoding, true);
    return fsPromise(() => performReaddirSync(source, settings, selected));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function rmdir(path: PathLike): Promise<void> {
  try {
    const source = pathArgument(path);
    return fsPromise(() => performRmdirSync(source));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function rm(
  path: PathLike,
  options?: {
    recursive?: boolean;
    force?: boolean;
    maxRetries?: number;
    retryDelay?: number;
  },
): Promise<void> {
  try {
    const source = pathArgument(path);
    const validated = validateRmOptions(options);
    return fsPromise(() => performRmSync(source, validated));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function unlink(path: PathLike): Promise<void> {
  try {
    const source = pathArgument(path);
    return fsPromise(() => performUnlinkSync(source));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function rename(oldPath: PathLike, newPath: PathLike): Promise<void> {
  try {
    const from = pathArgument(oldPath, "oldPath");
    const to = pathArgument(newPath, "newPath");
    return fsPromise(() => performTwoPathsSync("rename", from, to));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function copyFile(
  src: PathLike,
  dest: PathLike,
  flags = 0,
): Promise<void> {
  try {
    const source = pathArgument(src, "src");
    const target = pathArgument(dest, "dest");
    const parsed = integer(flags, "mode", 0, 7);
    return fsPromise(() => performCopyFileSync(source, target, parsed));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function cp(
  src: PathLike,
  dest: PathLike,
  options?: CopyOptions,
): Promise<void> {
  return cpAsync(src, dest, options);
}

export function link(existingPath: PathLike, newPath: PathLike): Promise<void> {
  try {
    const from = pathArgument(existingPath, "existingPath");
    const to = pathArgument(newPath, "newPath");
    return fsPromise(() => performTwoPathsSync("link", from, to));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function symlink(
  target: PathLike,
  path: PathLike,
  type?: "file" | "dir" | "junction" | null,
): Promise<void> {
  try {
    const from = pathArgument(target, "target");
    const to = pathArgument(path, "path");
    validateSymlinkType(type);
    return fsPromise(() => performTwoPathsSync("symlink", from, to));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function readlink(
  path: PathLike,
  options?: string | { encoding?: string | null },
) {
  try {
    const source = pathArgument(path);
    const settings = validateDirectoryOptions(options);
    const selected = validateEncoding(settings.encoding, true);
    return fsPromise(() => performReadlinkSync(source, selected));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function realpath(
  path: PathLike,
  options?: string | { encoding?: string | null },
) {
  try {
    const source = pathArgument(path);
    const settings = validateDirectoryOptions(options);
    const selected = validateEncoding(settings.encoding, true);
    return fsPromise(() => performRealpathSync(source, selected));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function truncate(path: PathLike, length = 0): Promise<void> {
  try {
    const source = pathArgument(path);
    const parsed = validateTruncateLength(length);
    return fsPromise(() => performTruncateSync(source, parsed));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function chmod(
  path: PathLike,
  permissions: string | number,
): Promise<void> {
  try {
    const source = pathArgument(path);
    const parsed = validateMode(permissions, undefined, "mode");
    return fsPromise(() => performChmodSync(source, parsed));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function chown(path: PathLike, uid: number, gid: number): Promise<void> {
  try {
    const source = pathArgument(path);
    const u = validateOwner(uid, "uid");
    const g = validateOwner(gid, "gid");
    return fsPromise(() => performOwnershipSync("chown", source, u, g));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function lchown(
  path: PathLike,
  uid: number,
  gid: number,
): Promise<void> {
  try {
    const source = pathArgument(path);
    const u = validateOwner(uid, "uid");
    const g = validateOwner(gid, "gid");
    return fsPromise(() => performOwnershipSync("lchown", source, u, g));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function utimes(path: PathLike, a: Time, m: Time): Promise<void> {
  try {
    const source = pathArgument(path);
    const atime = validateTimeSeconds(a, "atime");
    const mtime = validateTimeSeconds(m, "mtime");
    return fsPromise(() => performTimesSync("utimes", source, atime, mtime));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function lutimes(path: PathLike, a: Time, m: Time): Promise<void> {
  try {
    const source = pathArgument(path);
    const atime = validateTimeSeconds(a, "atime");
    const mtime = validateTimeSeconds(m, "mtime");
    return fsPromise(() => performTimesSync("lutimes", source, atime, mtime));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function readFile(path: PathLike | FileHandle, options?: FileEncoding) {
  if (path instanceof FileHandle) return path.readFile(options);
  try {
    const source = pathArgument(path);
    const settings = validateFileOptions(options);
    const selected = validateEncoding(settings.encoding);
    const flags = openFlags(settings.flag ?? "r");
    const signal = validateFsSignal(settings);
    return fsPromise(() => {
      if (signal !== undefined && signal.aborted)
        throw abortError(signal.reason);
      return performReadFileSync(source, flags, selected);
    });
  } catch (error) {
    return Promise.reject(error);
  }
}

async function writeFilePath(
  path: PathLike,
  data: PromiseWriteData,
  options: FileEncoding | undefined,
  append: boolean,
): Promise<void> {
  const source = pathArgument(path);
  const settings = validateFileOptions(options);
  const selected = validateEncoding(settings.encoding);
  const flags = openFlags(settings.flag ?? (append ? "a" : "w"));
  const permissions = validateMode(settings.mode, 0o666, "options.mode");
  const signal = validateFsSignal(settings);
  const flush = settings.flush === true;

  if (typeof data === "string" || ArrayBuffer.isView(data)) {
    const bytes = validateFileData(data, selected);
    await fsPromise(() => {
      if (signal !== undefined && signal.aborted)
        throw abortError(signal.reason);
      performWriteFileSync(source, bytes, flags, permissions, flush);
    });
    return;
  }

  if (isIterableData(data)) {
    if (signal !== undefined && signal.aborted) throw abortError(signal.reason);
    const handle = await fsPromise(() => {
      if (signal !== undefined && signal.aborted)
        throw abortError(signal.reason);
      return performOpenSync(source, flags, permissions);
    });
    try {
      await writeIterableToDescriptor(handle, data, selected, signal, flush);
    } finally {
      await fsPromise(() => performCloseSync(handle));
    }
    return;
  }

  throw fsInvalidArgType(
    "data",
    "of type string or an instance of Buffer, TypedArray, or DataView",
    data,
  );
}

export function writeFile(
  path: PathLike | FileHandle,
  data: PromiseWriteData,
  options?: FileEncoding,
): Promise<void> {
  if (path instanceof FileHandle) return path.writeFile(data, options);
  return writeFilePath(path, data, options, false);
}

export function appendFile(
  path: PathLike | FileHandle,
  data: PromiseWriteData,
  options?: FileEncoding,
): Promise<void> {
  if (path instanceof FileHandle) return path.appendFile(data, options);
  return writeFilePath(path, data, options, true);
}

class FileHandle extends EventEmitter<{ close: [] }> {
  #descriptor: number;
  #pending = 0;
  #closing: Promise<void> | undefined;
  #finish: (() => void) | undefined;
  constructor(fd: number) {
    super();
    this.#descriptor = fd;
  }
  get fd(): number {
    return this.#descriptor;
  }
  #checkOpen(syscall: string): number {
    const descriptor = this.#descriptor;
    if (descriptor === -1 || this.#closing !== undefined)
      throw closedHandleError(syscall);
    return descriptor;
  }
  #operate<T>(syscall: string, operation: (fd: number) => T): Promise<T> {
    const descriptor = this.#descriptor;
    if (descriptor === -1 || this.#closing !== undefined)
      return Promise.reject(closedHandleError(syscall));
    this.#pending++;
    return fsPromise(() => operation(descriptor)).finally(() => {
      this.#pending--;
      if (this.#pending === 0) this.#finish?.();
    });
  }
  _attachStream(): (autoClose: boolean) => Promise<void> {
    this.#pending++;
    let released = false;
    return async (autoClose: boolean): Promise<void> => {
      if (released) return;
      released = true;
      this.#pending--;
      if (this.#pending === 0) this.#finish?.();
      if (autoClose) await this.close();
    };
  }
  createReadStream(options?: FileStreamOptions) {
    this.#checkOpen("read");
    return createReadStream(undefined, {
      ...options,
      fd: this,
    });
  }
  createWriteStream(options?: FileStreamOptions) {
    this.#checkOpen("write");
    return createWriteStream(undefined, {
      ...options,
      fd: this,
    });
  }
  readLines(options?: FileStreamOptions): Interface {
    return createInterface({
      input: this.createReadStream(options),
      crlfDelay: Infinity,
    });
  }
  readableWebStream(
    options: { autoClose?: boolean; type?: "bytes" } = {},
  ): ReadableStream<Uint8Array> {
    this.#checkOpen("read");
    const handle = this;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        const buffer = Buffer.allocUnsafe(65536);
        try {
          const result = await handle.read(buffer);
          if (result.bytesRead === 0) {
            if (options.autoClose === true) await handle.close();
            controller.close();
          } else if (result.bytesRead === buffer.length) {
            controller.enqueue(
              new Uint8Array(
                buffer.buffer,
                buffer.byteOffset,
                buffer.byteLength,
              ),
            );
          } else {
            const copy = new Uint8Array(result.bytesRead);
            copy.set(buffer.subarray(0, result.bytesRead));
            controller.enqueue(copy);
          }
        } catch (error) {
          if (options.autoClose === true) await handle.close();
          controller.error(error);
        }
      },
      async cancel() {
        if (options.autoClose === true) await handle.close();
      },
    });
  }
  close(): Promise<void> {
    if (this.#closing !== undefined) return this.#closing;
    if (this.#descriptor === -1) return Promise.resolve();
    const descriptor = this.#descriptor;
    this.#closing = new Promise<void>((resolve, reject) => {
      this.#finish = () => {
        this.#finish = undefined;
        this.#descriptor = -1;
        fsPromise(() => performCloseSync(descriptor)).then(
          () => {
            this.emit("close");
            resolve();
          },
          (error) => reject(error),
        );
      };
      if (this.#pending === 0) this.#finish();
    });
    return this.#closing;
  }
  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }
  read(
    bufferOrOptions?: Bytes | FileReadOptions,
    offset?: number | ReadOptions,
    length?: number,
    position?: Position,
  ) {
    try {
      this.#checkOpen("read");
      const buffer = defaultRead(bufferOrOptions);
      const { slice, where } = ArrayBuffer.isView(bufferOrOptions)
        ? validateReadRange(
            buffer,
            offset,
            length,
            position,
            arguments.length + 1,
          )
        : validateReadRange(buffer, bufferOrOptions, undefined, undefined, 3);
      return this.#operate("read", (descriptor) => ({
        bytesRead: performReadSync(descriptor, slice, where),
        buffer,
      }));
    } catch (error) {
      return Promise.reject(error);
    }
  }
  write(
    buffer: Bytes | string,
    offset?: number | ReadOptions | bigint | null,
    length?: number | string,
    position?: Position,
  ) {
    try {
      this.#checkOpen("write");
      const { slice, where } = validateWriteArgs(
        buffer,
        offset,
        length,
        position,
      );
      return this.#operate("write", (descriptor) => ({
        bytesWritten: performWriteSync(descriptor, slice, where),
        buffer,
      }));
    } catch (error) {
      return Promise.reject(error);
    }
  }
  readv(buffers: readonly Bytes[], position?: Position) {
    try {
      this.#checkOpen("readv");
      const windows = validateVectorViews(buffers);
      const where = validatePosition(position);
      return this.#operate("readv", (descriptor) => ({
        bytesRead: performVectorSync(descriptor, windows, where, false),
        buffers,
      }));
    } catch (error) {
      return Promise.reject(error);
    }
  }
  writev(buffers: readonly Bytes[], position?: Position) {
    try {
      this.#checkOpen("writev");
      const windows = validateVectorViews(buffers);
      const where = validatePosition(position);
      return this.#operate("writev", (descriptor) => ({
        bytesWritten: performVectorSync(descriptor, windows, where, true),
        buffers,
      }));
    } catch (error) {
      return Promise.reject(error);
    }
  }
  stat(options?: StatOptions) {
    try {
      this.#checkOpen("fstat");
      const validated = validateStatOptions(options);
      return this.#operate("fstat", (descriptor) =>
        fstatFdSync(descriptor, validated.bigint),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  }
  truncate(length?: number) {
    try {
      this.#checkOpen("ftruncate");
      const parsed = validateTruncateLength(length);
      return this.#operate("ftruncate", (descriptor) =>
        performFtruncateSync(descriptor, parsed),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  }
  sync() {
    return this.#operate("fsync", (descriptor) => sync.fsyncSync(descriptor));
  }
  datasync() {
    return this.#operate("fdatasync", (descriptor) =>
      sync.fdatasyncSync(descriptor),
    );
  }
  chmod(permissions: number | string) {
    try {
      this.#checkOpen("fchmod");
      const parsed = validateMode(permissions, undefined, "mode");
      return this.#operate("fchmod", (descriptor) =>
        performFchmodSync(descriptor, parsed),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  }
  chown(uid: number, gid: number) {
    try {
      this.#checkOpen("fchown");
      const u = validateOwner(uid, "uid");
      const g = validateOwner(gid, "gid");
      return this.#operate("fchown", (descriptor) =>
        performFchownSync(descriptor, u, g),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  }
  utimes(atime: Time, mtime: Time) {
    try {
      this.#checkOpen("futimes");
      const a = validateTimeSeconds(atime, "atime");
      const m = validateTimeSeconds(mtime, "mtime");
      return this.#operate("futimes", (descriptor) =>
        performFutimesSync(descriptor, a, m),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  }
  readFile(options?: FileEncoding) {
    try {
      this.#checkOpen("readFile");
      const settings = validateFileOptions(options);
      const selected = validateEncoding(settings.encoding);
      const signal = validateFsSignal(settings);
      return this.#operate("readFile", (descriptor) => {
        if (signal !== undefined && signal.aborted)
          throw abortError(signal.reason);
        return readFileDescriptorSync(descriptor, selected);
      });
    } catch (error) {
      return Promise.reject(error);
    }
  }
  async #writeHandleData(
    data: PromiseWriteData,
    options?: FileEncoding,
  ): Promise<void> {
    const descriptor = this.#checkOpen("writeFile");
    const settings = validateFileOptions(options);
    const selected = validateEncoding(settings.encoding);
    const signal = validateFsSignal(settings);
    const flush = settings.flush === true;

    if (typeof data === "string" || ArrayBuffer.isView(data)) {
      const bytes = validateFileData(data, selected);
      await this.#operate("writeFile", (fd) => {
        if (signal !== undefined && signal.aborted)
          throw abortError(signal.reason);
        writeAllBytesSync(fd, bytes);
        if (flush) sync.fsyncSync(fd);
      });
      return;
    }

    if (isIterableData(data)) {
      this.#pending++;
      try {
        await writeIterableToDescriptor(
          descriptor,
          data,
          selected,
          signal,
          flush,
        );
      } finally {
        this.#pending--;
        if (this.#pending === 0) this.#finish?.();
      }
      return;
    }

    throw fsInvalidArgType(
      "data",
      "of type string or an instance of Buffer, TypedArray, or DataView",
      data,
    );
  }
  writeFile(data: PromiseWriteData, options?: FileEncoding): Promise<void> {
    return this.#writeHandleData(data, options);
  }
  appendFile(data: PromiseWriteData, options?: FileEncoding): Promise<void> {
    return this.#writeHandleData(data, options);
  }
}

export function open(
  path: PathLike,
  flags: string | number = "r",
  permissions?: string | number,
): Promise<FileHandle> {
  try {
    const source = pathArgument(path);
    const parsedFlags = openFlags(flags);
    const parsedMode = validateMode(permissions, 0o666, "mode");
    return fsPromise(
      () => new FileHandle(performOpenSync(source, parsedFlags, parsedMode)),
    );
  } catch (error) {
    return Promise.reject(error);
  }
}

export const constants = sync.constants;

export default {
  constants,
  open,
  readFile,
  writeFile,
  appendFile,
  watch: watchEvents,
  stat,
  lstat,
  statfs,
  access,
  mkdir,
  mkdtemp,
  opendir,
  readdir,
  rmdir,
  rm,
  unlink,
  rename,
  copyFile,
  cp,
  link,
  symlink,
  readlink,
  realpath,
  truncate,
  chmod,
  chown,
  lchown,
  utimes,
  lutimes,
};
