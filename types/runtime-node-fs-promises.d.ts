declare module "node:fs/promises" {
  import type { Buffer } from "node:buffer";
  import { EventEmitter } from "node:events";
  import type { Interface } from "node:readline";
  import type {
    AsyncFileOptions,
    BigIntStats,
    CopyOptions,
    Dir,
    DirectoryOptions,
    Dirent,
    EncodingOption,
    FileData,
    FileMode,
    FileReadOptions,
    FileStreamOptions,
    MkdirOptions,
    PathLike,
    Position,
    ReadOptions,
    ReadStream,
    RemoveOptions,
    StatFs,
    Stats,
    TimeLike,
    WatchEvent,
    WatchOptions,
    WriteStream,
  } from "node:fs";
  import type { ReadableStream } from "node:stream/web";
  type FileOptions = AsyncFileOptions | string | null;
  type PromiseFileData =
    | FileData
    | Iterable<string | ArrayBufferView>
    | AsyncIterable<string | ArrayBufferView>;
  interface ReadResult<T> {
    bytesRead: number;
    buffer: T;
  }
  interface WriteResult<T> {
    bytesWritten: number;
    buffer: T;
  }
  interface ReadvResult<T> {
    bytesRead: number;
    buffers: T;
  }
  interface WritevResult<T> {
    bytesWritten: number;
    buffers: T;
  }
  class FileHandle extends EventEmitter<{ close: [] }> {
    private constructor();
    readonly fd: number;
    read(): Promise<ReadResult<Buffer>>;
    read(options: FileReadOptions): Promise<ReadResult<ArrayBufferView>>;
    read<T extends ArrayBufferView>(
      buffer: T,
      options?: ReadOptions,
    ): Promise<ReadResult<T>>;
    read<T extends ArrayBufferView>(
      buffer: T,
      offset: number,
      length: number,
      position: Position,
    ): Promise<ReadResult<T>>;
    write<T extends ArrayBufferView>(
      buffer: T,
      options?: ReadOptions,
    ): Promise<WriteResult<T>>;
    write<T extends ArrayBufferView>(
      buffer: T,
      offset: number,
      length: number,
      position: Position,
    ): Promise<WriteResult<T>>;
    write(
      buffer: string,
      position?: Position,
      encoding?: string,
    ): Promise<WriteResult<string>>;
    readv<T extends readonly ArrayBufferView[]>(
      buffers: T,
      position?: Position,
    ): Promise<ReadvResult<T>>;
    writev<T extends readonly ArrayBufferView[]>(
      buffers: T,
      position?: Position,
    ): Promise<WritevResult<T>>;
    readFile(
      options?: (AsyncFileOptions & { encoding?: null }) | null,
    ): Promise<Buffer>;
    readFile(
      options: string | (AsyncFileOptions & { encoding: string }),
    ): Promise<string>;
    readFile(options: FileOptions): Promise<Buffer | string>;
    writeFile(data: PromiseFileData, options?: FileOptions): Promise<void>;
    appendFile(data: PromiseFileData, options?: FileOptions): Promise<void>;
    stat(options?: { bigint?: false }): Promise<Stats>;
    stat(options: { bigint: true }): Promise<BigIntStats>;
    truncate(length?: number): Promise<void>;
    sync(): Promise<void>;
    datasync(): Promise<void>;
    chmod(mode: FileMode): Promise<void>;
    chown(uid: number, gid: number): Promise<void>;
    utimes(atime: TimeLike, mtime: TimeLike): Promise<void>;
    createReadStream(options?: FileStreamOptions): ReadStream;
    createWriteStream(options?: FileStreamOptions): WriteStream;
    readLines(options?: FileStreamOptions): Interface;
    readableWebStream(options?: {
      type?: "bytes";
      autoClose?: boolean;
    }): ReadableStream<Uint8Array>;
    close(): Promise<void>;
    [Symbol.asyncDispose](): Promise<void>;
  }
  export type { FileHandle };
  export const constants: typeof import("node:fs").constants;
  export function open(
    path: PathLike,
    flags?: FileMode,
    mode?: FileMode,
  ): Promise<FileHandle>;
  export function readFile(
    path: PathLike | FileHandle,
    options?: (AsyncFileOptions & { encoding?: null }) | null,
  ): Promise<Buffer>;
  export function readFile(
    path: PathLike | FileHandle,
    options: string | (AsyncFileOptions & { encoding: string }),
  ): Promise<string>;
  export function readFile(
    path: PathLike | FileHandle,
    options: FileOptions,
  ): Promise<Buffer | string>;
  export function writeFile(
    path: PathLike | FileHandle,
    data: PromiseFileData,
    options?: FileOptions,
  ): Promise<void>;
  export function appendFile(
    path: PathLike | FileHandle,
    data: PromiseFileData,
    options?: FileOptions,
  ): Promise<void>;
  export function access(path: PathLike, mode?: number): Promise<void>;
  export function mkdir(
    path: PathLike,
    options?: MkdirOptions | FileMode,
  ): Promise<string | undefined>;
  export function mkdtemp(
    prefix: PathLike,
    options?: EncodingOption | string,
  ): Promise<string | Buffer>;
  export function opendir(
    path: PathLike,
    options?: DirectoryOptions,
  ): Promise<Dir<string | Buffer>>;
  export function readdir(
    path: PathLike,
    options?: DirectoryOptions | string,
  ): Promise<string[] | Buffer[] | Dirent<string | Buffer>[]>;
  export function rmdir(path: PathLike): Promise<void>;
  export function rm(path: PathLike, options?: RemoveOptions): Promise<void>;
  export function unlink(path: PathLike): Promise<void>;
  export function rename(oldPath: PathLike, newPath: PathLike): Promise<void>;
  export function copyFile(
    source: PathLike,
    destination: PathLike,
    mode?: number,
  ): Promise<void>;
  export function cp(
    source: PathLike,
    destination: PathLike,
    options?: CopyOptions,
  ): Promise<void>;
  export function link(
    existingPath: PathLike,
    newPath: PathLike,
  ): Promise<void>;
  export function symlink(
    target: PathLike,
    path: PathLike,
    type?: "file" | "dir" | "junction",
  ): Promise<void>;
  export function truncate(path: PathLike, length?: number): Promise<void>;
  export function chmod(path: PathLike, mode: FileMode): Promise<void>;
  export function chown(
    path: PathLike,
    uid: number,
    gid: number,
  ): Promise<void>;
  export function lchown(
    path: PathLike,
    uid: number,
    gid: number,
  ): Promise<void>;
  export function utimes(
    path: PathLike,
    atime: TimeLike,
    mtime: TimeLike,
  ): Promise<void>;
  export function lutimes(
    path: PathLike,
    atime: TimeLike,
    mtime: TimeLike,
  ): Promise<void>;
  export function stat(
    path: PathLike,
    options?: { bigint?: false },
  ): Promise<Stats>;
  export function stat(
    path: PathLike,
    options: { bigint: true },
  ): Promise<BigIntStats>;
  export function lstat(
    path: PathLike,
    options?: { bigint?: false },
  ): Promise<Stats>;
  export function lstat(
    path: PathLike,
    options: { bigint: true },
  ): Promise<BigIntStats>;
  export function statfs(
    path: PathLike,
    options?: { bigint?: false },
  ): Promise<StatFs>;
  export function statfs(
    path: PathLike,
    options: { bigint: true },
  ): Promise<StatFs<bigint>>;
  export function readlink(
    path: PathLike,
    options: "buffer" | { encoding: "buffer" },
  ): Promise<Buffer>;
  export function readlink(
    path: PathLike,
    options?: string | { encoding?: string | null },
  ): Promise<string>;
  export function realpath(
    path: PathLike,
    options: "buffer" | { encoding: "buffer" },
  ): Promise<Buffer>;
  export function realpath(
    path: PathLike,
    options?: string | { encoding?: string | null },
  ): Promise<string>;
  export function watch(
    path: PathLike,
    options: WatchOptions & { encoding: "buffer" },
  ): AsyncIterableIterator<WatchEvent<Buffer>>;
  export function watch(
    path: PathLike,
    options?: WatchOptions,
  ): AsyncIterableIterator<WatchEvent>;
  export interface GlobOptions {
    readonly cwd?: PathLike;
    readonly exclude?:
      ((entry: string | Dirent) => boolean) | readonly string[];
    readonly withFileTypes?: boolean;
  }
  export interface AsyncDisposableTempDir {
    readonly path: string;
    remove(): Promise<void>;
    [Symbol.asyncDispose](): Promise<void>;
  }
  export function glob(
    pattern: string | readonly string[],
    options?: GlobOptions,
  ): AsyncIterableIterator<string | Dirent>;
  export function mkdtempDisposable(
    prefix: PathLike,
    options?: string | { readonly encoding?: string | null },
  ): Promise<AsyncDisposableTempDir>;
  const promises: Omit<
    typeof import("node:fs/promises"),
    "default" | "FileHandle"
  >;
  export default promises;
}
