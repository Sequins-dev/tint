import { abortError } from "./coded-errors.ts";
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
import sync, {
  fstatFdSync,
  performAccessSync,
  performChmodSync,
  performCloseSync,
  performCopyFileSync,
  performCpAsync,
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
  performRealpathNativeSync,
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
  statfsPathSync,
  statPathSync,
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
import { defaultRead, fsTurn, validateFsSignal } from "./fs-turn.ts";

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

export function open(...args: unknown[]): void {
  const callback = takeCallback(args);
  const file = pathArgument(args[0]);
  const flags = openFlags(args.length > 1 ? args[1] : "r");
  const permissions = mode(
    args.length > 2 ? args[2] : undefined,
    0o666,
    "mode",
  );
  submit(callback, () => performOpenSync(file, flags, permissions), true);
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
  submit(done, () => performCloseSync(descriptor), false);
}

export function stat(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const options = validateStatOptions(args[1]);
  submit(
    callback,
    () => statPathSync("stat", source, options.bigint, true),
    true,
  );
}

export function lstat(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const options = validateStatOptions(args[1]);
  submit(
    callback,
    () => statPathSync("lstat", source, options.bigint, true),
    true,
  );
}

export function fstat(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const options = validateStatOptions(args[1]);
  submit(callback, () => fstatFdSync(descriptor, options.bigint), true);
}

export function statfs(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const options = validateStatOptions(args[1]);
  submit(callback, () => statfsPathSync(source, options.bigint), true);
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
  submit(callback, () => performAccessSync(file, flags), false);
}

export function mkdir(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const { recursive, permissions } = validateMkdirOptions(args[1]);
  submit(
    callback,
    () => performMkdirSync(source, recursive, permissions),
    true,
  );
}

export function mkdtemp(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0], "prefix");
  const settings = validateDirectoryOptions(args[1]);
  const selected = validateEncoding(settings.encoding, true);
  submit(callback, () => performMkdtempSync(source, selected), true);
}

export function opendir(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const validated = validateOpendirOptions(args[1]);
  submit(
    callback,
    () => performOpendirSync(source, validated.encoding, validated.recursive),
    true,
  );
}

export function readdir(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const settings = validateDirectoryOptions(args[1]);
  const selected = validateEncoding(settings.encoding, true);
  submit(callback, () => performReaddirSync(source, settings, selected), true);
}

export function rmdir(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  submit(callback, () => performRmdirSync(source), false);
}

export function rm(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const validated = validateRmOptions(args[1]);
  submit(callback, () => performRmSync(source, validated), false);
}

export function unlink(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  submit(callback, () => performUnlinkSync(source), false);
}

export function rename(...args: unknown[]): void {
  const callback = takeCallback(args);
  const from = pathArgument(args[0], "oldPath");
  const to = pathArgument(args[1], "newPath");
  submit(callback, () => performTwoPathsSync("rename", from, to), false);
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
  submit(callback, () => performCopyFileSync(source, target, flags), false);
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
  performCpAsync(source, destination, validated).then(
    () => callback(null),
    (error: unknown) => callback(error),
  );
}

export function link(...args: unknown[]): void {
  const callback = takeCallback(args);
  const from = pathArgument(args[0], "existingPath");
  const to = pathArgument(args[1], "newPath");
  submit(callback, () => performTwoPathsSync("link", from, to), false);
}

export function symlink(...args: unknown[]): void {
  const callback = takeCallback(args);
  const from = pathArgument(args[0], "target");
  const to = pathArgument(args[1], "path");
  validateSymlinkType(args[2]);
  submit(callback, () => performTwoPathsSync("symlink", from, to), false);
}

export function readlink(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const settings = validateDirectoryOptions(args[1]);
  const selected = validateEncoding(settings.encoding, true);
  submit(callback, () => performReadlinkSync(source, selected), true);
}

export function truncate(...args: unknown[]): void {
  const callback = takeCallback(args);
  const target =
    typeof args[0] === "number" ? fd(args[0]) : pathArgument(args[0]);
  const length = validateTruncateLength(args[1]);
  submit(callback, () => performTruncateSync(target, length), false);
}

export function ftruncate(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const length = validateTruncateLength(args[1]);
  submit(callback, () => performFtruncateSync(descriptor, length), false);
}

export function fsync(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  submit(callback, () => sync.fsyncSync(descriptor), false);
}

export function fdatasync(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  submit(callback, () => sync.fdatasyncSync(descriptor), false);
}

export function chmod(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const permissions = mode(args[1], undefined, "mode");
  submit(callback, () => performChmodSync(source, permissions), false);
}

export function fchmod(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const permissions = mode(args[1], undefined, "mode");
  submit(callback, () => performFchmodSync(descriptor, permissions), false);
}

export function chown(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const uid = validateOwner(args[1], "uid");
  const gid = validateOwner(args[2], "gid");
  submit(
    callback,
    () => performOwnershipSync("chown", source, uid, gid),
    false,
  );
}

export function lchown(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const uid = validateOwner(args[1], "uid");
  const gid = validateOwner(args[2], "gid");
  submit(
    callback,
    () => performOwnershipSync("lchown", source, uid, gid),
    false,
  );
}

export function fchown(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const uid = validateOwner(args[1], "uid");
  const gid = validateOwner(args[2], "gid");
  submit(callback, () => performFchownSync(descriptor, uid, gid), false);
}

export function utimes(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const a = validateTimeSeconds(args[1], "atime");
  const m = validateTimeSeconds(args[2], "mtime");
  submit(callback, () => performTimesSync("utimes", source, a, m), false);
}

export function futimes(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const a = validateTimeSeconds(args[1], "atime");
  const m = validateTimeSeconds(args[2], "mtime");
  submit(callback, () => performFutimesSync(descriptor, a, m), false);
}

export function lutimes(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const a = validateTimeSeconds(args[1], "atime");
  const m = validateTimeSeconds(args[2], "mtime");
  submit(callback, () => performTimesSync("lutimes", source, a, m), false);
}

export function readFile(...args: unknown[]): void {
  const callback = takeCallback(args);
  const target =
    typeof args[0] === "number" ? fd(args[0]) : pathArgument(args[0]);
  const settings = validateFileOptions(args[1]);
  const selected = validateEncoding(settings.encoding);
  const flags = openFlags(settings.flag ?? "r");
  const signal = validateFsSignal(settings);
  submit(
    callback,
    () => {
      if (signal !== undefined && signal.aborted)
        throw abortError(signal.reason);
      return performReadFileSync(target, flags, selected);
    },
    true,
  );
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
    () => {
      if (signal !== undefined && signal.aborted)
        throw abortError(signal.reason);
      performWriteFileSync(target, bytes, flags, permissions, flush);
    },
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
  submit(callback, () => performRealpathSync(input, selected), true);
}

function realpathNativeCallback(...args: unknown[]): void {
  const callback = takeCallback(args);
  const source = pathArgument(args[0]);
  const settings = validateDirectoryOptions(args[1]);
  const selected = validateEncoding(settings.encoding, true);
  submit(callback, () => performRealpathNativeSync(source, selected), true);
}

export const realpath = Object.assign(realpathCallback, {
  native: realpathNativeCallback,
});

export function exists(path: PathLike, callback: unknown): void {
  if (typeof callback !== "function")
    throw fsInvalidArgType("callback", "of type function", callback);
  fsTurn(() => callback(sync.existsSync(path)));
}

export function read(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const value = args[1];
  const buffer = defaultRead(value);
  const { slice, where } = ArrayBuffer.isView(value)
    ? validateReadRange(buffer, args[2], args[3], args[4], args.length)
    : validateReadRange(buffer, value, undefined, undefined, 3);
  submit(
    callback,
    () => performReadSync(descriptor, slice, where),
    true,
    buffer,
  );
}

export function write(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const data = args[1];
  const { slice, where } = validateWriteArgs(data, args[2], args[3], args[4]);
  submit(
    callback,
    () => performWriteSync(descriptor, slice, where),
    true,
    data,
  );
}

export function readv(...args: unknown[]): void {
  const callback = takeCallback(args);
  const descriptor = fd(args[0]);
  const buffers = args[1];
  const windows = validateVectorViews(buffers);
  const where = validatePosition(args[2]);
  submit(
    callback,
    () => performVectorSync(descriptor, windows, where, false),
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
    () => performVectorSync(descriptor, windows, where, true),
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
