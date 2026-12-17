/** Application-facing POSIX filesystem API. */
declare module "node:fs" {
  import type { Buffer } from "node:buffer";
  import { EventEmitter } from "node:events";
  import { Readable, Writable } from "node:stream";

  export type PathLike = string | Buffer | Uint8Array | URL;
  export type FileMode = string | number;
  export type Position = number | bigint | null;
  export type FileData = string | ArrayBufferView;
  export type TimeLike = string | number | Date;
  export interface SystemError extends Error {
    code: string;
    errno: number;
    syscall: string;
    path?: string;
    dest?: string;
  }

  export interface FileType {
    isFile(): boolean;
    isDirectory(): boolean;
    isBlockDevice(): boolean;
    isCharacterDevice(): boolean;
    isSymbolicLink(): boolean;
    isFIFO(): boolean;
    isSocket(): boolean;
  }

  class StatFields<T extends number | bigint> implements FileType {
    readonly dev: T;
    readonly ino: T;
    readonly mode: T;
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
    isFile(): boolean;
    isDirectory(): boolean;
    isBlockDevice(): boolean;
    isCharacterDevice(): boolean;
    isSymbolicLink(): boolean;
    isFIFO(): boolean;
    isSocket(): boolean;
  }

  export class Stats extends StatFields<number> {}
  export class BigIntStats extends StatFields<bigint> {
    readonly atimeNs: bigint;
    readonly mtimeNs: bigint;
    readonly ctimeNs: bigint;
    readonly birthtimeNs: bigint;
  }
  export class StatFs<T extends number | bigint = number> {
    private constructor();
    readonly type: T;
    readonly bsize: T;
    readonly blocks: T;
    readonly bfree: T;
    readonly bavail: T;
    readonly files: T;
    readonly ffree: T;
    readonly frsize: T;
  }
  export class Dirent<
    Name extends string | Buffer = string,
  > implements FileType {
    private constructor();
    readonly name: Name;
    readonly parentPath: string;
    isFile(): boolean;
    isDirectory(): boolean;
    isBlockDevice(): boolean;
    isCharacterDevice(): boolean;
    isSymbolicLink(): boolean;
    isFIFO(): boolean;
    isSocket(): boolean;
  }
  export class Dir<Name extends string | Buffer = string> {
    private constructor();
    readonly path: string;
    readSync(): Dirent<Name> | null;
    closeSync(): void;
    read(): Promise<Dirent<Name> | null>;
    read(callback: ResultCallback<Dirent<Name> | null>): void;
    close(): Promise<void>;
    close(callback: VoidCallback): void;
    [Symbol.dispose](): void;
    [Symbol.asyncIterator](): AsyncIterableIterator<Dirent<Name>>;
    [Symbol.asyncDispose](): Promise<void>;
  }
  export const constants: Readonly<{
    F_OK: number;
    R_OK: number;
    W_OK: number;
    X_OK: number;
    O_RDONLY: number;
    O_WRONLY: number;
    O_RDWR: number;
    O_CREAT: number;
    O_EXCL: number;
    O_TRUNC: number;
    O_APPEND: number;
    O_SYNC: number;
    O_DSYNC: number;
    O_NONBLOCK: number;
    O_NOFOLLOW: number;
    O_DIRECTORY: number;
    O_NOCTTY: number;
    S_IFMT: number;
    S_IFREG: number;
    S_IFDIR: number;
    S_IFCHR: number;
    S_IFBLK: number;
    S_IFIFO: number;
    S_IFLNK: number;
    S_IFSOCK: number;
    S_IRWXU: number;
    S_IRUSR: number;
    S_IWUSR: number;
    S_IXUSR: number;
    S_IRWXG: number;
    S_IRGRP: number;
    S_IWGRP: number;
    S_IXGRP: number;
    S_IRWXO: number;
    S_IROTH: number;
    S_IWOTH: number;
    S_IXOTH: number;
    COPYFILE_EXCL: 1;
    COPYFILE_FICLONE: 2;
    COPYFILE_FICLONE_FORCE: 4;
  }>;

  export interface StatOptions {
    bigint?: boolean;
    throwIfNoEntry?: boolean;
  }
  interface StatFunction {
    (
      path: PathLike,
      options?: { bigint?: false; throwIfNoEntry?: true },
    ): Stats;
    (
      path: PathLike,
      options: { bigint: true; throwIfNoEntry?: true },
    ): BigIntStats;
    (
      path: PathLike,
      options: { bigint: true; throwIfNoEntry: false },
    ): BigIntStats | undefined;
    (
      path: PathLike,
      options: { bigint?: false; throwIfNoEntry: false },
    ): Stats | undefined;
    (path: PathLike, options: StatOptions): Stats | BigIntStats | undefined;
  }
  export const statSync: StatFunction;
  export const lstatSync: StatFunction;
  export function fstatSync(fd: number, options?: { bigint?: false }): Stats;
  export function fstatSync(fd: number, options: { bigint: true }): BigIntStats;
  export function fstatSync(
    fd: number,
    options: { bigint: boolean },
  ): Stats | BigIntStats;
  export function statfsSync(
    path: PathLike,
    options?: { bigint?: false },
  ): StatFs<number>;
  export function statfsSync(
    path: PathLike,
    options: { bigint: true },
  ): StatFs<bigint>;
  export function statfsSync(
    path: PathLike,
    options: { bigint: boolean },
  ): StatFs<number> | StatFs<bigint>;

  export interface ReadOptions {
    offset?: number;
    length?: number;
    position?: Position;
  }
  export interface FileReadOptions extends ReadOptions {
    buffer?: ArrayBufferView;
  }
  export interface FileOptions {
    encoding?: string | null;
    flag?: string | number;
    mode?: FileMode;
    flush?: boolean;
  }
  export function existsSync(path: PathLike): boolean;
  export function accessSync(path: PathLike, mode?: number): void;
  export function openSync(
    path: PathLike,
    flags?: string | number,
    mode?: FileMode,
  ): number;
  export function closeSync(fd: number): void;
  export function readSync(
    fd: number,
    buffer: ArrayBufferView,
    options?: ReadOptions,
  ): number;
  export function readSync(
    fd: number,
    buffer: ArrayBufferView,
    offset: number,
    length: number,
    position: Position,
  ): number;
  export function writeSync(
    fd: number,
    buffer: ArrayBufferView,
    options?: ReadOptions,
  ): number;
  export function writeSync(
    fd: number,
    buffer: ArrayBufferView,
    offset: number,
    length?: number,
    position?: Position,
  ): number;
  export function writeSync(
    fd: number,
    data: string,
    position?: Position,
    encoding?: string,
  ): number;
  export function readvSync(
    fd: number,
    buffers: readonly ArrayBufferView[],
    position?: Position,
  ): number;
  export function writevSync(
    fd: number,
    buffers: readonly ArrayBufferView[],
    position?: Position,
  ): number;
  export function fsyncSync(fd: number): void;
  export function fdatasyncSync(fd: number): void;
  export function truncateSync(path: PathLike | number, len?: number): void;
  export function ftruncateSync(fd: number, len?: number): void;
  export function readFileSync(
    path: PathLike | number,
    options?: { encoding?: null; flag?: string | number } | null,
  ): Buffer;
  export function readFileSync(
    path: PathLike | number,
    options: string | { encoding: string; flag?: string | number },
  ): string;
  export function readFileSync(
    path: PathLike | number,
    options: FileOptions,
  ): Buffer | string;
  export function writeFileSync(
    path: PathLike | number,
    data: FileData,
    options?: FileOptions | string | null,
  ): void;
  export function appendFileSync(
    path: PathLike | number,
    data: FileData,
    options?: FileOptions | string | null,
  ): void;

  export function mkdirSync(
    path: PathLike,
    options?: FileMode | { mode?: FileMode; recursive?: false },
  ): undefined;
  export function mkdirSync(
    path: PathLike,
    options: { mode?: FileMode; recursive?: boolean },
  ): string | undefined;
  interface BufferEncodingOption {
    encoding: "buffer";
  }
  export interface EncodingOption {
    encoding?: string | null;
  }
  export function mkdtempSync(
    prefix: PathLike,
    options: "buffer" | BufferEncodingOption,
  ): Buffer;
  export function mkdtempSync(
    prefix: PathLike,
    options?: string | EncodingOption,
  ): string;
  export interface DirectoryOptions extends EncodingOption {
    recursive?: boolean;
    withFileTypes?: boolean;
    bufferSize?: number;
  }
  export function opendirSync(
    path: PathLike,
    options: DirectoryOptions & BufferEncodingOption,
  ): Dir<Buffer>;
  export function opendirSync(path: PathLike, options?: DirectoryOptions): Dir;
  export function readdirSync(
    path: PathLike,
    options: DirectoryOptions & BufferEncodingOption & { withFileTypes: true },
  ): Dirent<Buffer>[];
  export function readdirSync(
    path: PathLike,
    options: DirectoryOptions & { withFileTypes: true },
  ): Dirent[];
  export function readdirSync(
    path: PathLike,
    options:
      | "buffer"
      | (BufferEncodingOption & { recursive?: boolean; withFileTypes?: false }),
  ): Buffer[];
  export function readdirSync(
    path: PathLike,
    options?:
      | string
      | null
      | (EncodingOption & { recursive?: boolean; withFileTypes?: false }),
  ): string[];
  export function rmdirSync(path: PathLike): void;
  export interface RemoveOptions {
    recursive?: boolean;
    force?: boolean;
    maxRetries?: number;
    retryDelay?: number;
  }
  export function rmSync(path: PathLike, options?: RemoveOptions): void;
  export function unlinkSync(path: PathLike): void;
  export function renameSync(oldPath: PathLike, newPath: PathLike): void;
  export function copyFileSync(
    src: PathLike,
    dest: PathLike,
    mode?: number,
  ): void;
  export interface CopyOptions {
    recursive?: boolean;
    dereference?: boolean;
    force?: boolean;
    errorOnExist?: boolean;
    preserveTimestamps?: boolean;
    verbatimSymlinks?: boolean;
    mode?: number;
    filter?: (src: string, dest: string) => boolean | Promise<boolean>;
  }
  export function cpSync(
    src: PathLike,
    dest: PathLike,
    options?: CopyOptions,
  ): void;
  export function linkSync(existingPath: PathLike, newPath: PathLike): void;
  export function symlinkSync(
    target: PathLike,
    path: PathLike,
    type?: "file" | "dir" | "junction",
  ): void;
  interface PathEncodingFunction {
    (path: PathLike, options: "buffer" | BufferEncodingOption): Buffer;
    (path: PathLike, options?: string | EncodingOption): string;
  }
  export const readlinkSync: PathEncodingFunction;
  export const realpathSync: PathEncodingFunction & {
    native: PathEncodingFunction;
  };
  export function chmodSync(path: PathLike, mode: FileMode): void;
  export function fchmodSync(fd: number, mode: FileMode): void;
  export function chownSync(path: PathLike, uid: number, gid: number): void;
  export function lchownSync(path: PathLike, uid: number, gid: number): void;
  export function fchownSync(fd: number, uid: number, gid: number): void;
  export function utimesSync(
    path: PathLike,
    atime: TimeLike,
    mtime: TimeLike,
  ): void;
  export function futimesSync(
    fd: number,
    atime: TimeLike,
    mtime: TimeLike,
  ): void;
  export function lutimesSync(
    path: PathLike,
    atime: TimeLike,
    mtime: TimeLike,
  ): void;

  export interface AsyncFileOptions extends FileOptions {
    signal?: AbortSignal;
  }
  export interface MkdirOptions {
    recursive?: boolean;
    mode?: FileMode;
  }
  export type VoidCallback = (error: SystemError | null) => void;
  export type ResultCallback<Result> = (
    error: SystemError | null,
    result: Result,
  ) => void;
  export type CountCallback<T> = (
    error: SystemError | null,
    count: number,
    value: T,
  ) => void;
  export function open(path: PathLike, callback: ResultCallback<number>): void;
  export function open(
    path: PathLike,
    flags: FileMode,
    callback: ResultCallback<number>,
  ): void;
  export function open(
    path: PathLike,
    flags: FileMode,
    mode: FileMode,
    callback: ResultCallback<number>,
  ): void;
  export function close(fd: number, callback?: VoidCallback): void;
  export function access(path: PathLike, callback: VoidCallback): void;
  export function access(
    path: PathLike,
    mode: number,
    callback: VoidCallback,
  ): void;
  export function mkdir(
    path: PathLike,
    callback: ResultCallback<string | undefined>,
  ): void;
  export function mkdir(
    path: PathLike,
    options: MkdirOptions | FileMode,
    callback: ResultCallback<string | undefined>,
  ): void;
  export function mkdtemp(
    prefix: PathLike,
    callback: ResultCallback<string | Buffer>,
  ): void;
  export function mkdtemp(
    prefix: PathLike,
    options: EncodingOption | string,
    callback: ResultCallback<string | Buffer>,
  ): void;
  export function opendir(
    path: PathLike,
    callback: ResultCallback<Dir<string | Buffer>>,
  ): void;
  export function opendir(
    path: PathLike,
    options: DirectoryOptions,
    callback: ResultCallback<Dir<string | Buffer>>,
  ): void;
  export function readdir(
    path: PathLike,
    callback: ResultCallback<string[] | Buffer[] | Dirent<string | Buffer>[]>,
  ): void;
  export function readdir(
    path: PathLike,
    options: DirectoryOptions | string,
    callback: ResultCallback<string[] | Buffer[] | Dirent<string | Buffer>[]>,
  ): void;
  export function rmdir(path: PathLike, callback: VoidCallback): void;
  export function rm(path: PathLike, callback: VoidCallback): void;
  export function rm(
    path: PathLike,
    options: RemoveOptions,
    callback: VoidCallback,
  ): void;
  export function unlink(path: PathLike, callback: VoidCallback): void;
  export function rename(
    oldPath: PathLike,
    newPath: PathLike,
    callback: VoidCallback,
  ): void;
  export function copyFile(
    source: PathLike,
    destination: PathLike,
    callback: VoidCallback,
  ): void;
  export function copyFile(
    source: PathLike,
    destination: PathLike,
    mode: number,
    callback: VoidCallback,
  ): void;
  export function cp(
    source: PathLike,
    destination: PathLike,
    callback: VoidCallback,
  ): void;
  export function cp(
    source: PathLike,
    destination: PathLike,
    options: CopyOptions,
    callback: VoidCallback,
  ): void;
  export function link(
    existingPath: PathLike,
    newPath: PathLike,
    callback: VoidCallback,
  ): void;
  export function symlink(
    target: PathLike,
    path: PathLike,
    callback: VoidCallback,
  ): void;
  export function symlink(
    target: PathLike,
    path: PathLike,
    type: "file" | "dir" | "junction",
    callback: VoidCallback,
  ): void;
  export function truncate(
    path: PathLike | number,
    callback: VoidCallback,
  ): void;
  export function truncate(
    path: PathLike | number,
    length: number,
    callback: VoidCallback,
  ): void;
  export function ftruncate(fd: number, callback: VoidCallback): void;
  export function ftruncate(
    fd: number,
    length: number,
    callback: VoidCallback,
  ): void;
  export function fsync(fd: number, callback: VoidCallback): void;
  export function fdatasync(fd: number, callback: VoidCallback): void;
  export function chmod(
    path: PathLike,
    mode: FileMode,
    callback: VoidCallback,
  ): void;
  export function fchmod(
    fd: number,
    mode: FileMode,
    callback: VoidCallback,
  ): void;
  export function chown(
    path: PathLike,
    uid: number,
    gid: number,
    callback: VoidCallback,
  ): void;
  export function lchown(
    path: PathLike,
    uid: number,
    gid: number,
    callback: VoidCallback,
  ): void;
  export function fchown(
    fd: number,
    uid: number,
    gid: number,
    callback: VoidCallback,
  ): void;
  export function utimes(
    path: PathLike,
    atime: TimeLike,
    mtime: TimeLike,
    callback: VoidCallback,
  ): void;
  export function lutimes(
    path: PathLike,
    atime: TimeLike,
    mtime: TimeLike,
    callback: VoidCallback,
  ): void;
  export function futimes(
    fd: number,
    atime: TimeLike,
    mtime: TimeLike,
    callback: VoidCallback,
  ): void;
  export function exists(
    path: PathLike,
    callback: (exists: boolean) => void,
  ): void;
  export function stat(path: PathLike, callback: ResultCallback<Stats>): void;
  export function stat(
    path: PathLike,
    options: { bigint?: false },
    callback: ResultCallback<Stats>,
  ): void;
  export function stat(
    path: PathLike,
    options: { bigint: true },
    callback: ResultCallback<BigIntStats>,
  ): void;
  export function lstat(path: PathLike, callback: ResultCallback<Stats>): void;
  export function lstat(
    path: PathLike,
    options: { bigint?: false },
    callback: ResultCallback<Stats>,
  ): void;
  export function lstat(
    path: PathLike,
    options: { bigint: true },
    callback: ResultCallback<BigIntStats>,
  ): void;
  export function fstat(path: number, callback: ResultCallback<Stats>): void;
  export function fstat(
    path: number,
    options: { bigint?: false },
    callback: ResultCallback<Stats>,
  ): void;
  export function fstat(
    path: number,
    options: { bigint: true },
    callback: ResultCallback<BigIntStats>,
  ): void;
  export function statfs(
    path: PathLike,
    callback: ResultCallback<StatFs>,
  ): void;
  export function statfs(
    path: PathLike,
    options: { bigint?: false },
    callback: ResultCallback<StatFs>,
  ): void;
  export function statfs(
    path: PathLike,
    options: { bigint: true },
    callback: ResultCallback<StatFs<bigint>>,
  ): void;

  export function read(fd: number, callback: CountCallback<Buffer>): void;
  export function read(
    fd: number,
    options: FileReadOptions,
    callback: CountCallback<ArrayBufferView>,
  ): void;
  export function read<T extends ArrayBufferView>(
    fd: number,
    buffer: T,
    callback: CountCallback<T>,
  ): void;
  export function read<T extends ArrayBufferView>(
    fd: number,
    buffer: T,
    options: ReadOptions,
    callback: CountCallback<T>,
  ): void;
  export function read<T extends ArrayBufferView>(
    fd: number,
    buffer: T,
    offset: number,
    length: number,
    position: Position,
    callback: CountCallback<T>,
  ): void;
  export function write<T extends FileData>(
    fd: number,
    buffer: T,
    callback: CountCallback<T>,
  ): void;
  export function write<T extends ArrayBufferView>(
    fd: number,
    buffer: T,
    offset: number,
    length: number,
    position: Position,
    callback: CountCallback<T>,
  ): void;
  export function write(
    fd: number,
    data: string,
    position: Position,
    callback: CountCallback<string>,
  ): void;
  export function write(
    fd: number,
    data: string,
    position: Position,
    encoding: string,
    callback: CountCallback<string>,
  ): void;
  export function readv<T extends readonly ArrayBufferView[]>(
    fd: number,
    buffers: T,
    callback: CountCallback<T>,
  ): void;
  export function readv<T extends readonly ArrayBufferView[]>(
    fd: number,
    buffers: T,
    position: Position,
    callback: CountCallback<T>,
  ): void;
  export function writev<T extends readonly ArrayBufferView[]>(
    fd: number,
    buffers: T,
    callback: CountCallback<T>,
  ): void;
  export function writev<T extends readonly ArrayBufferView[]>(
    fd: number,
    buffers: T,
    position: Position,
    callback: CountCallback<T>,
  ): void;
  export function readFile(
    path: PathLike | number,
    callback: ResultCallback<Buffer>,
  ): void;
  export function readFile(
    path: PathLike | number,
    options: AsyncFileOptions & { encoding?: null },
    callback: ResultCallback<Buffer>,
  ): void;
  export function readFile(
    path: PathLike | number,
    options: string | (AsyncFileOptions & { encoding: string }),
    callback: ResultCallback<string>,
  ): void;
  export function readFile(
    path: PathLike | number,
    options: AsyncFileOptions | null,
    callback: ResultCallback<Buffer | string>,
  ): void;
  export function writeFile(
    path: PathLike | number,
    data: FileData,
    callback: VoidCallback,
  ): void;
  export function writeFile(
    path: PathLike | number,
    data: FileData,
    options: AsyncFileOptions | string | null,
    callback: VoidCallback,
  ): void;
  export function appendFile(
    path: PathLike | number,
    data: FileData,
    callback: VoidCallback,
  ): void;
  export function appendFile(
    path: PathLike | number,
    data: FileData,
    options: AsyncFileOptions | string | null,
    callback: VoidCallback,
  ): void;
  interface AsyncPathEncodingFunction {
    (path: PathLike, callback: ResultCallback<string>): void;
    (
      path: PathLike,
      options: "buffer" | BufferEncodingOption,
      callback: ResultCallback<Buffer>,
    ): void;
    (
      path: PathLike,
      options: string | EncodingOption,
      callback: ResultCallback<string>,
    ): void;
  }
  export const readlink: AsyncPathEncodingFunction;
  export const realpath: AsyncPathEncodingFunction & {
    native: AsyncPathEncodingFunction;
  };

  export interface FileStreamOptions {
    fd?: number | import("node:fs/promises").FileHandle;
    flags?: FileMode;
    mode?: FileMode;
    start?: number;
    end?: number;
    encoding?: string | null;
    highWaterMark?: number;
    autoClose?: boolean;
    emitClose?: boolean;
    signal?: AbortSignal;
    flush?: boolean;
  }
  export class ReadStream extends Readable<Buffer | string> {
    constructor(path?: PathLike | null, options?: FileStreamOptions | string);
    readonly fd: number | null;
    readonly path: string | Buffer | Uint8Array | undefined;
    readonly pending: boolean;
    readonly bytesRead: number;
    close(callback?: VoidCallback): void;
  }
  export class WriteStream extends Writable {
    constructor(path?: PathLike | null, options?: FileStreamOptions | string);
    readonly fd: number | null;
    readonly path: string | Buffer | Uint8Array | undefined;
    readonly pending: boolean;
    readonly bytesWritten: number;
    close(callback?: VoidCallback): void;
  }
  export function createReadStream(
    path?: PathLike | null,
    options?: FileStreamOptions | string,
  ): ReadStream;
  export function createWriteStream(
    path?: PathLike | null,
    options?: FileStreamOptions | string,
  ): WriteStream;

  export interface WatchOptions {
    persistent?: boolean;
    recursive?: boolean;
    encoding?: string;
    signal?: AbortSignal;
  }
  export interface WatchEvent<Name = string> {
    eventType: "change" | "rename";
    filename: Name | null;
  }
  export type WatchListener<Name = string> = (
    eventType: WatchEvent["eventType"],
    filename: Name | null,
  ) => void;
  export class FSWatcher<Name = string> extends EventEmitter<{
    change: Parameters<WatchListener<Name>>;
    error: [Error];
    close: [];
  }> {
    private constructor();
    close(): void;
    ref(): this;
    unref(): this;
  }
  export function watch(path: PathLike, listener?: WatchListener): FSWatcher;
  export function watch(
    path: PathLike,
    options: "buffer" | (WatchOptions & { encoding: "buffer" }),
    listener?: WatchListener<Buffer>,
  ): FSWatcher<Buffer>;
  export function watch(
    path: PathLike,
    options: string | WatchOptions,
    listener?: WatchListener,
  ): FSWatcher;
  export interface StatWatchOptions {
    bigint?: boolean;
    persistent?: boolean;
    interval?: number;
  }
  export type StatListener = (current: Stats, previous: Stats) => void;
  export type BigIntStatListener = (
    current: BigIntStats,
    previous: BigIntStats,
  ) => void;
  export class StatWatcher extends EventEmitter<{
    change: [Stats | BigIntStats, Stats | BigIntStats];
    stop: [];
  }> {
    private constructor();
    ref(): this;
    unref(): this;
  }
  export function watchFile(
    path: PathLike,
    listener: StatListener,
  ): StatWatcher;
  export function watchFile(
    path: PathLike,
    options: StatWatchOptions & { bigint: true },
    listener: BigIntStatListener,
  ): StatWatcher;
  export function watchFile(
    path: PathLike,
    options: StatWatchOptions & { bigint?: false },
    listener: StatListener,
  ): StatWatcher;
  export function watchFile(
    path: PathLike,
    options: StatWatchOptions,
    listener: StatListener | BigIntStatListener,
  ): StatWatcher;
  export function unwatchFile(
    path: PathLike,
    listener?: StatListener | BigIntStatListener,
  ): void;
  export interface GlobOptions {
    readonly cwd?: PathLike;
    readonly exclude?:
      ((entry: string | Dirent) => boolean) | readonly string[];
    readonly withFileTypes?: boolean;
  }
  export interface DisposableTempDir {
    readonly path: string;
    remove(): void;
    [Symbol.dispose](): void;
  }
  export function globSync(
    pattern: string | readonly string[],
    options?: GlobOptions,
  ): (string | Dirent)[];
  export function glob(
    pattern: string | readonly string[],
    callback: (err: Error | null, matches: (string | Dirent)[]) => void,
  ): void;
  export function glob(
    pattern: string | readonly string[],
    options: GlobOptions,
    callback: (err: Error | null, matches: (string | Dirent)[]) => void,
  ): void;
  export function mkdtempDisposableSync(
    prefix: PathLike,
    options?: string | { readonly encoding?: string | null },
  ): DisposableTempDir;
  export function openAsBlob(
    path: PathLike,
    options?: { readonly type?: string },
  ): Promise<Blob>;
  export { ReadStream as FileReadStream, WriteStream as FileWriteStream };
  export const promises: typeof import("node:fs/promises").default;
  const fs: Omit<typeof import("node:fs"), "default">;
  export default fs;
}
