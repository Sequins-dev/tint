import sync, {
  cpAsync,
  type Bytes,
  type CopyOptions,
  type FileEncoding,
  type FileReadOptions,
  type Position,
  type ReadOptions,
  type Time,
} from "./fs-sync.ts";
import type { StatOptions } from "./fs-stats.ts";
import { checkFsSignal, defaultRead, fsPromise } from "./fs-turn.ts";
import { systemError, c, type PathLike } from "./fs-common.ts";
import {
  createReadStream,
  createWriteStream,
  type FileStreamOptions,
} from "./fs-streams.ts";
import { ReadableStream } from "./stream-web.ts";
import { watchEvents } from "./fs-watch.ts";

export { watchEvents as watch };

function asPromise<A extends unknown[], R>(operation: (...args: A) => R) {
  return (...args: A): Promise<R> => fsPromise(() => operation(...args));
}

export const stat = asPromise(sync.statSync);
export const lstat = asPromise(sync.lstatSync);
export const statfs = asPromise(sync.statfsSync);
export const access = asPromise(sync.accessSync);
export const mkdir = asPromise(sync.mkdirSync);
export const mkdtemp = asPromise(sync.mkdtempSync);
export const opendir = asPromise(sync.opendirSync);
export const readdir = asPromise(sync.readdirSync);
export const rmdir = asPromise(sync.rmdirSync);
export const rm = asPromise(sync.rmSync);
export const unlink = asPromise(sync.unlinkSync);
export const rename = asPromise(sync.renameSync);
export const copyFile = asPromise(sync.copyFileSync);
export function cp(
  src: PathLike,
  dest: PathLike,
  options?: CopyOptions,
): Promise<void> {
  return cpAsync(src, dest, options);
}
export const link = asPromise(sync.linkSync);
export const symlink = asPromise(sync.symlinkSync);
export const readlink = asPromise(sync.readlinkSync);
export const realpath = asPromise(sync.realpathSync);
export const truncate = asPromise(sync.truncateSync);
export const chmod = asPromise(sync.chmodSync);
export const chown = asPromise(sync.chownSync);
export const lchown = asPromise(sync.lchownSync);
export const utimes = asPromise(sync.utimesSync);
export const lutimes = asPromise(sync.lutimesSync);

type WriteData = Bytes | string;

function fileOperation<T>(options: unknown, operation: () => T): Promise<T> {
  return fsPromise(() => {
    checkFsSignal(options);
    return operation();
  });
}

export function readFile(path: PathLike | FileHandle, options?: FileEncoding) {
  if (path instanceof FileHandle) return path.readFile(options);
  return fileOperation(options, () => sync.readFileSync(path, options));
}

export function writeFile(
  path: PathLike | FileHandle,
  data: WriteData,
  options?: FileEncoding,
): Promise<void> {
  if (path instanceof FileHandle) return path.writeFile(data, options);
  return fileOperation(options, () => sync.writeFileSync(path, data, options));
}

export function appendFile(
  path: PathLike | FileHandle,
  data: WriteData,
  options?: FileEncoding,
): Promise<void> {
  if (path instanceof FileHandle) return path.appendFile(data, options);
  return fileOperation(options, () => sync.appendFileSync(path, data, options));
}

class FileHandle {
  #descriptor: number;
  #pending = 0;
  #closing: Promise<void> | undefined;
  #finish: (() => void) | undefined;
  constructor(fd: number) {
    this.#descriptor = fd;
  }
  get fd(): number {
    return this.#descriptor;
  }
  #operate<T>(name: string, operation: (fd: number) => T): Promise<T> {
    const descriptor = this.#descriptor;
    if (descriptor === -1 || this.#closing !== undefined)
      return Promise.reject(systemError(-c("EBADF"), name));
    this.#pending++;
    return fsPromise(() => operation(descriptor)).finally(() => {
      this.#pending--;
      if (this.#pending === 0) this.#finish?.();
    });
  }
  createReadStream(options?: FileStreamOptions) {
    if (this.#descriptor === -1 || this.#closing !== undefined)
      throw systemError(-c("EBADF"), "read");
    const stream = createReadStream(undefined, {
      ...options,
      fd: this.#descriptor,
      autoClose: false,
    });
    this.#retainStream(stream, options?.autoClose !== false);
    return stream;
  }
  createWriteStream(options?: FileStreamOptions) {
    if (this.#descriptor === -1 || this.#closing !== undefined)
      throw systemError(-c("EBADF"), "write");
    const stream = createWriteStream(undefined, {
      ...options,
      fd: this.#descriptor,
      autoClose: false,
    });
    this.#retainStream(stream, options?.autoClose !== false);
    return stream;
  }
  #retainStream(
    stream: { waitClosed(): Promise<void> },
    autoClose: boolean,
  ): void {
    this.#pending++;
    void stream.waitClosed().then(() => {
      this.#pending--;
      if (this.#pending === 0) this.#finish?.();
      if (autoClose) void this.close();
    });
  }
  readableWebStream(
    options: { autoClose?: boolean; type?: "bytes" } = {},
  ): ReadableStream<Uint8Array> {
    if (this.#descriptor === -1 || this.#closing !== undefined)
      throw systemError(-c("EBADF"), "read");
    const handle = this;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        const buffer = new Uint8Array(65536);
        try {
          const result = await handle.read(buffer);
          if (result.bytesRead === 0) {
            if (options.autoClose === true) await handle.close();
            controller.close();
          } else controller.enqueue(buffer.subarray(0, result.bytesRead));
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
        fsPromise(() => sync.closeSync(descriptor)).then(resolve, reject);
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
    return this.#operate("read", (descriptor) => {
      const buffer = defaultRead(bufferOrOptions);
      const options = ArrayBuffer.isView(bufferOrOptions)
        ? offset
        : bufferOrOptions;
      return {
        bytesRead: sync.readSync(descriptor, buffer, options, length, position),
        buffer,
      };
    });
  }
  write(
    buffer: Bytes | string,
    offset?: number | ReadOptions | bigint | null,
    length?: number | string,
    position?: Position,
  ) {
    return this.#operate("write", (descriptor) => ({
      bytesWritten: sync.writeSync(
        descriptor,
        buffer,
        offset,
        length,
        position,
      ),
      buffer,
    }));
  }
  readv(buffers: readonly Bytes[], position?: Position) {
    return this.#operate("readv", (descriptor) => ({
      bytesRead: sync.readvSync(descriptor, buffers, position),
      buffers,
    }));
  }
  writev(buffers: readonly Bytes[], position?: Position) {
    return this.#operate("writev", (descriptor) => ({
      bytesWritten: sync.writevSync(descriptor, buffers, position),
      buffers,
    }));
  }
  stat(options?: StatOptions) {
    return this.#operate("stat", (descriptor) =>
      sync.fstatSync(descriptor, options),
    );
  }
  truncate(length?: number) {
    return this.#operate("truncate", (descriptor) =>
      sync.ftruncateSync(descriptor, length),
    );
  }
  sync() {
    return this.#operate("sync", (descriptor) => sync.fsyncSync(descriptor));
  }
  datasync() {
    return this.#operate("datasync", (descriptor) =>
      sync.fdatasyncSync(descriptor),
    );
  }
  chmod(mode: number | string) {
    return this.#operate("chmod", (descriptor) =>
      sync.fchmodSync(descriptor, mode),
    );
  }
  chown(uid: number, gid: number) {
    return this.#operate("chown", (descriptor) =>
      sync.fchownSync(descriptor, uid, gid),
    );
  }
  utimes(atime: Time, mtime: Time) {
    return this.#operate("utimes", (descriptor) =>
      sync.futimesSync(descriptor, atime, mtime),
    );
  }
  readFile(options?: FileEncoding) {
    return this.#operate("readFile", (descriptor) => {
      checkFsSignal(options);
      return sync.readFileSync(descriptor, options);
    });
  }
  writeFile(data: WriteData, options?: FileEncoding): Promise<void> {
    return this.#operate("writeFile", (descriptor) => {
      checkFsSignal(options);
      sync.writeFileSync(descriptor, data, options);
    });
  }
  appendFile(data: WriteData, options?: FileEncoding): Promise<void> {
    return this.#operate("appendFile", (descriptor) => {
      checkFsSignal(options);
      sync.appendFileSync(descriptor, data, options);
    });
  }
}

export function open(
  path: PathLike,
  flags?: string | number,
  mode?: string | number,
): Promise<FileHandle> {
  return fsPromise(() => new FileHandle(sync.openSync(path, flags, mode)));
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
