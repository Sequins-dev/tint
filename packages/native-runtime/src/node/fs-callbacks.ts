import {
  constants,
  fd,
  fsInvalidArgType,
  integer,
  mode,
  openFlags,
  pathArgument,
  type PathLike,
} from "./fs-common.ts";
import {
  existsAsync,
  fstatFdAsync,
  performAccessAsync,
  performChmodAsync,
  performCloseAsync,
  performCopyFileAsync,
  performCpAsync,
  performFchmodAsync,
  performFchownAsync,
  performFdatasyncAsync,
  performFsyncAsync,
  performFtruncateAsync,
  performFutimesAsync,
  performMkdirAsync,
  performMkdtempAsync,
  performOpendirAsync,
  performOpenAsync,
  performOwnershipAsync,
  performReaddirAsync,
  performReadFileAsync,
  performReadlinkAsync,
  performReadAsync,
  performRealpathNativeAsync,
  performRealpathAsync,
  performRmdirAsync,
  performRmAsync,
  performTimesAsync,
  performTruncateAsync,
  performTwoPathsAsync,
  performUnlinkAsync,
  performVectorAsync,
  performWriteFileAsync,
  performWriteAsync,
  statfsPathAsync,
  statPathAsync,
  validateCopyOptions,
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
  type CopyOptions,
} from "./fs-sync.ts";
import { defaultRead, fsNextTick, validateFsSignal } from "./fs-turn.ts";

type Callback = (...args: unknown[]) => void;

function takeCallback(args: unknown[]): Callback {
  const callback = args.pop();
  if (typeof callback !== "function")
    throw fsInvalidArgType("callback", "of type function", callback);
  return (...values: unknown[]): void => {
    Reflect.apply(callback, undefined, values);
  };
}

function defaultCloseCallback(error?: unknown): void {
  if (error != null) throw error;
}

function submit(
  callback: Callback,
  task: Promise<unknown>,
  value: boolean,
  buffer?: unknown,
): void {
  task.then(
    (result) => {
      // Deliver outside the Promise reaction so callback throws surface as
      // uncaughtException rather than unhandledRejection.
      fsNextTick(() => {
        if (buffer !== undefined) callback(null, result, buffer);
        else if (value) callback(null, result);
        else callback(null);
      });
    },
    (error: unknown) => {
      fsNextTick(() => {
        if (buffer === undefined) callback(error);
        else callback(error, 0, buffer);
      });
    },
  );
}

export function open(...args: unknown[]): void {
  const callback = takeCallback(args);
  const file = pathArgument(args[0]);
  const flags = openFlags(args.length > 1 ? args[1] : "r");
  const permissions = mode(
    args.length > 2 ? args[2] : undefined,
    0o666,
    "mode",
  );
  submit(callback, performOpenAsync(file, flags, permissions), true);
}

export function close(handle: number, callback?: unknown): void {
  const descriptor = fd(handle);
  let done: Callback;
  if (callback === undefined) done = defaultCloseCallback;
  else if (typeof callback === "function")
    done = (...values: unknown[]): void => {
      Reflect.apply(callback, undefined, values);
    };
  else throw fsInvalidArgType("callback", "of type function", callback);
  submit(done, performCloseAsync(descriptor), false);
}

export function stat(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const options = validateStatOptions(args[1]);
  submit(callback, statPathAsync("stat", source, options.bigint, true), true);
}

export function lstat(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const options = validateStatOptions(args[1]);
  submit(callback, statPathAsync("lstat", source, options.bigint, true), true);
}

export function fstat(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const options = validateStatOptions(args[1]);
  submit(callback, fstatFdAsync(descriptor, options.bigint), true);
}

export function statfs(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const options = validateStatOptions(args[1]);
  submit(callback, statfsPathAsync(source, options.bigint), true);
}

export function access(...args: unknown[]): void {
  const callback = takeCallback(args);
  const file = pathArgument(args[0]);
  const flags = integer(
    args.length > 1 && args[1] !== undefined ? args[1] : constants.F_OK,
    "mode",
    0,
    7,
  );
  submit(callback, performAccessAsync(file, flags), false);
}

export function mkdir(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const { recursive, permissions } = validateMkdirOptions(args[1]);
  submit(callback, performMkdirAsync(source, recursive, permissions), true);
}

export function mkdtemp(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0], "prefix");
  const settings = validateDirectoryOptions(args[1]);
  const selected = validateEncoding(settings.encoding, true);
  submit(callback, performMkdtempAsync(source, selected), true);
}

export function opendir(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const validated = validateOpendirOptions(args[1]);
  submit(
    callback,
    performOpendirAsync(source, validated.encoding, validated.recursive),
    true,
  );
}

export function readdir(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const settings = validateDirectoryOptions(args[1]);
  const selected = validateEncoding(settings.encoding, true);
  submit(callback, performReaddirAsync(source, settings, selected), true);
}

export function rmdir(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  submit(callback, performRmdirAsync(source), false);
}

export function rm(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const validated = validateRmOptions(args[1]);
  submit(callback, performRmAsync(source, validated), false);
}

export function unlink(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  submit(callback, performUnlinkAsync(source), false);
}

export function rename(...args: unknown[]): void {
  const callback = takeCallback(args);
  const from = pathArgument(args[0], "oldPath");
  const to = pathArgument(args[1], "newPath");
  submit(callback, performTwoPathsAsync("rename", from, to), false);
}

export function copyFile(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0], "src");
  const target = pathArgument(args[1], "dest");
  const flags = integer(
    args.length > 2 && args[2] !== undefined ? args[2] : 0,
    "mode",
    0,
    7,
  );
  submit(callback, performCopyFileAsync(source, target, flags), false);
}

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
  const source = pathArgument(src, "src").text;
  const destination = pathArgument(dest, "dest").text;
  const rawOptions =
    maybeCallback === undefined && typeof optionsOrCallback === "function"
      ? undefined
      : optionsOrCallback;
  const validated = validateCopyOptions(rawOptions);
  submit(callback, performCpAsync(source, destination, validated), false);
}

export function link(...args: unknown[]): void {
  const callback = takeCallback(args);
  const from = pathArgument(args[0], "existingPath");
  const to = pathArgument(args[1], "newPath");
  submit(callback, performTwoPathsAsync("link", from, to), false);
}

export function symlink(...args: unknown[]): void {
  const callback = takeCallback(args);
  const from = pathArgument(args[0], "target");
  const to = pathArgument(args[1], "path");
  validateSymlinkType(args[2]);
  submit(callback, performTwoPathsAsync("symlink", from, to), false);
}

export function readlink(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const settings = validateDirectoryOptions(args[1]);
  const selected = validateEncoding(settings.encoding, true);
  submit(callback, performReadlinkAsync(source, selected), true);
}

export function truncate(...args: unknown[]): void {
  const callback = takeCallback(args);
  const target =
    typeof args[0] === "number" ? fd(args[0]) : pathArgument(args[0]);
  const length = validateTruncateLength(args[1]);
  submit(callback, performTruncateAsync(target, length), false);
}

export function ftruncate(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const length = validateTruncateLength(args[1]);
  submit(callback, performFtruncateAsync(descriptor, length), false);
}

export function fsync(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  submit(callback, performFsyncAsync(descriptor), false);
}

export function fdatasync(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  submit(callback, performFdatasyncAsync(descriptor), false);
}

export function chmod(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const permissions = mode(args[1], undefined, "mode");
  submit(callback, performChmodAsync(source, permissions), false);
}

export function fchmod(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const permissions = mode(args[1], undefined, "mode");
  submit(callback, performFchmodAsync(descriptor, permissions), false);
}

export function chown(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const uid = validateOwner(args[1], "uid");
  const gid = validateOwner(args[2], "gid");
  submit(callback, performOwnershipAsync("chown", source, uid, gid), false);
}

export function lchown(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const uid = validateOwner(args[1], "uid");
  const gid = validateOwner(args[2], "gid");
  submit(callback, performOwnershipAsync("lchown", source, uid, gid), false);
}

export function fchown(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const uid = validateOwner(args[1], "uid");
  const gid = validateOwner(args[2], "gid");
  submit(callback, performFchownAsync(descriptor, uid, gid), false);
}

export function utimes(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const a = validateTimeSeconds(args[1], "atime");
  const m = validateTimeSeconds(args[2], "mtime");
  submit(callback, performTimesAsync("utimes", source, a, m), false);
}

export function futimes(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const a = validateTimeSeconds(args[1], "atime");
  const m = validateTimeSeconds(args[2], "mtime");
  submit(callback, performFutimesAsync(descriptor, a, m), false);
}

export function lutimes(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const a = validateTimeSeconds(args[1], "atime");
  const m = validateTimeSeconds(args[2], "mtime");
  submit(callback, performTimesAsync("lutimes", source, a, m), false);
}

export function readFile(...args: unknown[]): void {
  const callback = takeCallback(args);
  const target =
    typeof args[0] === "number" ? fd(args[0]) : pathArgument(args[0]);
  const settings = validateFileOptions(args[1]);
  const selected = validateEncoding(settings.encoding);
  const flags = openFlags(settings.flag ?? "r");
  const signal = validateFsSignal(settings);
  submit(callback, performReadFileAsync(target, flags, selected, signal), true);
}

function submitWriteFile(args: unknown[], append: boolean): void {
  const callback = takeCallback(args);
  const target =
    typeof args[0] === "number" ? fd(args[0]) : pathArgument(args[0]);
  const settings = validateFileOptions(args[2]);
  const selected = validateEncoding(settings.encoding);
  const bytes = validateFileData(args[1], selected);
  const flags = openFlags(settings.flag ?? (append ? "a" : "w"));
  const permissions = mode(settings.mode, 0o666, "options.mode");
  const signal = validateFsSignal(settings);
  const flush = settings.flush === true;
  submit(
    callback,
    performWriteFileAsync(target, bytes, flags, permissions, flush, signal),
    false,
  );
}

export function writeFile(...args: unknown[]): void {
  submitWriteFile(args, false);
}

export function appendFile(...args: unknown[]): void {
  submitWriteFile(args, true);
}

function realpathCallback(...args: unknown[]): void {
  const callback = takeCallback(args);
  const input = pathArgument(args[0]);
  const settings = validateDirectoryOptions(args[1]);
  const selected = validateEncoding(settings.encoding, true);
  submit(callback, performRealpathAsync(input, selected), true);
}

function realpathNativeCallback(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const settings = validateDirectoryOptions(args[1]);
  const selected = validateEncoding(settings.encoding, true);
  submit(callback, performRealpathNativeAsync(source, selected), true);
}

export const realpath = Object.assign(realpathCallback, {
  native: realpathNativeCallback,
});

export function exists(path: PathLike, callback: unknown): void {
  if (typeof callback !== "function")
    throw fsInvalidArgType("callback", "of type function", callback);
  void existsAsync(path).then((present) => {
    fsNextTick(() => {
      Reflect.apply(callback, undefined, [present]);
    });
  });
}

export function read(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const value = args[1];
  const buffer = defaultRead(value);
  const { slice, where } = ArrayBuffer.isView(value)
    ? validateReadRange(buffer, args[2], args[3], args[4], args.length)
    : validateReadRange(buffer, value, undefined, undefined, 3);
  submit(callback, performReadAsync(descriptor, slice, where), true, buffer);
}

export function write(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const data = args[1];
  const { slice, where } = validateWriteArgs(data, args[2], args[3], args[4]);
  submit(callback, performWriteAsync(descriptor, slice, where), true, data);
}

export function readv(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const buffers = args[1];
  const windows = validateVectorViews(buffers);
  const where = validatePosition(args[2]);
  submit(
    callback,
    performVectorAsync(descriptor, windows, where, false),
    true,
    buffers,
  );
}

export function writev(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const buffers = args[1];
  const windows = validateVectorViews(buffers);
  const where = validatePosition(args[2]);
  submit(
    callback,
    performVectorAsync(descriptor, windows, where, true),
    true,
    buffers,
  );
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
