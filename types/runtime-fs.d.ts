/** Application-facing synchronous POSIX filesystem API. */
declare module "node:fs" {
  import type { Buffer } from "node:buffer";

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
  export class Dir<Name extends string | Buffer = string> implements Iterable<
    Dirent<Name>
  > {
    private constructor();
    readonly path: string;
    readSync(): Dirent<Name> | null;
    closeSync(): void;
    [Symbol.iterator](): IterableIterator<Dirent<Name>>;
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
  interface EncodingOption {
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
    filter?: (src: string, dest: string) => boolean;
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
  const fs: Omit<typeof import("node:fs"), "default">;
  export default fs;
}
