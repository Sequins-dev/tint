import sync, { cpAsync, type CopyOptions } from "./fs-sync.ts";
import { fd, pathArgument, type PathLike } from "./fs-common.ts";
import { invalidArgument } from "./coded-errors.ts";
import { checkFsSignal, defaultRead, fsTurn } from "./fs-turn.ts";

type Callback = (...args: unknown[]) => void;
function takeCallback(args: unknown[]): Callback {
  const callback = args.pop();
  if (typeof callback !== "function")
    throw invalidArgument("callback", "a function", callback);
  return (...values: unknown[]): void => {
    Reflect.apply(callback, undefined, values);
  };
}

function submit(
  callback: Callback,
  operation: () => unknown,
  value: boolean,
  buffer?: unknown,
): void {
  fsTurn(() => {
    let result: unknown;
    try {
      result = operation();
    } catch (error) {
      if (buffer === undefined) callback(error);
      else callback(error, 0, buffer);
      return;
    }
    if (buffer !== undefined) callback(null, result, buffer);
    else if (value) callback(null, result);
    else callback(null);
  });
}

function asCallback(
  operation: (...args: never[]) => unknown,
  output = false,
  kind = "path",
  checkOptions = false,
) {
  return (...args: unknown[]): void => {
    const callback = takeCallback(args);
    if (kind === "fd" || (kind === "pathOrFd" && typeof args[0] === "number"))
      fd(args[0]);
    else pathArgument(args[0]);
    if (kind === "pair") pathArgument(args[1], "dest");
    submit(
      callback,
      () => {
        if (checkOptions) checkFsSignal(args.at(-1));
        return Reflect.apply(operation, undefined, args);
      },
      output,
    );
  };
}

export const open = asCallback(sync.openSync, true);
export const close = asCallback(sync.closeSync, false, "fd");
export const stat = asCallback(sync.statSync, true);
export const lstat = asCallback(sync.lstatSync, true);
export const fstat = asCallback(sync.fstatSync, true, "fd");
export const statfs = asCallback(sync.statfsSync, true);
export const access = asCallback(sync.accessSync);
export const mkdir = asCallback(sync.mkdirSync, true);
export const mkdtemp = asCallback(sync.mkdtempSync, true);
export const opendir = asCallback(sync.opendirSync, true);
export const readdir = asCallback(sync.readdirSync, true);
export const rmdir = asCallback(sync.rmdirSync);
export const rm = asCallback(sync.rmSync);
export const unlink = asCallback(sync.unlinkSync);
export const rename = asCallback(sync.renameSync, false, "pair");
export const copyFile = asCallback(sync.copyFileSync, false, "pair");
export function cp(
  src: PathLike,
  dest: PathLike,
  optionsOrCallback?: CopyOptions | ((error: unknown) => void),
  maybeCallback?: (error: unknown) => void,
): void {
  const args: unknown[] =
    maybeCallback === undefined
      ? [src, dest, optionsOrCallback]
      : [src, dest, optionsOrCallback, maybeCallback];
  const callback = takeCallback(args);
  pathArgument(src);
  pathArgument(dest, "dest");
  const options =
    maybeCallback === undefined && typeof optionsOrCallback === "function"
      ? undefined
      : optionsOrCallback;
  cpAsync(src, dest, typeof options === "function" ? undefined : options).then(
    () => callback(null),
    (error: unknown) => callback(error),
  );
}
export const link = asCallback(sync.linkSync, false, "pair");
export const symlink = asCallback(sync.symlinkSync, false, "pair");
export const readlink = asCallback(sync.readlinkSync, true);
export const truncate = asCallback(sync.truncateSync, false, "pathOrFd");
export const ftruncate = asCallback(sync.ftruncateSync, false, "fd");
export const fsync = asCallback(sync.fsyncSync, false, "fd");
export const fdatasync = asCallback(sync.fdatasyncSync, false, "fd");
export const chmod = asCallback(sync.chmodSync);
export const fchmod = asCallback(sync.fchmodSync, false, "fd");
export const chown = asCallback(sync.chownSync);
export const lchown = asCallback(sync.lchownSync);
export const fchown = asCallback(sync.fchownSync, false, "fd");
export const utimes = asCallback(sync.utimesSync);
export const futimes = asCallback(sync.futimesSync, false, "fd");
export const lutimes = asCallback(sync.lutimesSync);
export const readFile = asCallback(sync.readFileSync, true, "pathOrFd", true);
export const writeFile = asCallback(
  sync.writeFileSync,
  false,
  "pathOrFd",
  true,
);
export const appendFile = asCallback(
  sync.appendFileSync,
  false,
  "pathOrFd",
  true,
);
export const realpath = Object.assign(asCallback(sync.realpathSync, true), {
  native: asCallback(sync.realpathSync.native, true),
});

export function exists(path: PathLike, callback: unknown): void {
  if (typeof callback !== "function")
    throw invalidArgument("callback", "a function", callback);
  fsTurn(() => callback(sync.existsSync(path)));
}

function descriptorCall(
  operation: (...args: never[]) => number,
  args: unknown[],
): void {
  const callback = takeCallback(args);
  fd(args[0]);
  submit(
    callback,
    () => Reflect.apply(operation, undefined, args),
    true,
    args[1],
  );
}

export function read(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const value = args[1];
  const buffer = defaultRead(value);
  submit(
    callback,
    () =>
      ArrayBuffer.isView(value)
        ? Reflect.apply(sync.readSync, undefined, [
            descriptor,
            buffer,
            ...args.slice(2),
          ])
        : Reflect.apply(sync.readSync, undefined, [descriptor, buffer, value]),
    true,
    buffer,
  );
}

export function write(...args: unknown[]): void {
  descriptorCall(sync.writeSync, args);
}

export function readv(...args: unknown[]): void {
  descriptorCall(sync.readvSync, args);
}

export function writev(...args: unknown[]): void {
  descriptorCall(sync.writevSync, args);
}

export default {
  open,
  close,
  stat,
  lstat,
  fstat,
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
  truncate,
  ftruncate,
  fsync,
  fdatasync,
  chmod,
  fchmod,
  chown,
  lchown,
  fchown,
  utimes,
  futimes,
  lutimes,
  exists,
  read,
  write,
  readv,
  writev,
  realpath,
  readFile,
  writeFile,
  appendFile,
};
