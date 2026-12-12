import {
  open,
  access,
  read,
  write,
  pread,
  pwrite,
  readv,
  writev,
  preadv,
  pwritev,
  stat,
  lstat,
  fstat,
  statfs,
  fsync,
  fdatasync,
  realpath,
  mkdtemp,
  truncate,
  ftruncate,
  mkdir,
  rmdir,
  link,
  symlink,
  readlink,
  chmod,
  chown,
  fchown,
  lchown,
  utimensat,
  futimens,
  scandir,
  free,
  hasDataSync,
  ErrnoSlot,
  PointerSlot,
  TimePair,
  iovec,
  F_OK,
  R_OK,
  W_OK,
  X_OK,
  O_RDONLY,
  O_WRONLY,
  O_RDWR,
  O_CREAT,
  O_EXCL,
  O_TRUNC,
  O_APPEND,
  O_SYNC,
  O_DSYNC,
  O_NONBLOCK,
  O_NOFOLLOW,
  O_DIRECTORY,
  O_NOCTTY,
  O_CLOEXEC,
  S_IFMT,
  S_IFREG,
  S_IFDIR,
  S_IFCHR,
  S_IFBLK,
  S_IFIFO,
  S_IFLNK,
  S_IFSOCK,
  S_IRUSR,
  S_IWUSR,
  S_IXUSR,
  S_IRGRP,
  S_IWGRP,
  S_IXGRP,
  S_IROTH,
  S_IWOTH,
  S_IXOTH,
  PATH_MAX,
  TINT_IS_DARWIN,
  TINT_CWD_FD,
  AT_SYMLINK_NOFOLLOW,
  EPERM,
  ENOENT,
  ESRCH,
  EINTR,
  EIO,
  ENXIO,
  E2BIG,
  ENOEXEC,
  EBADF,
  ECHILD,
  ENOMEM,
  EACCES,
  EFAULT,
  EBUSY,
  EEXIST,
  EXDEV,
  ENODEV,
  ENOTDIR,
  EISDIR,
  EINVAL,
  ENFILE,
  EMFILE,
  ENOTTY,
  ETXTBSY,
  EFBIG,
  ENOSPC,
  ESPIPE,
  EROFS,
  EMLINK,
  EPIPE,
  EDOM,
  ERANGE,
  EAGAIN,
  EDEADLK,
  ENAMETOOLONG,
  ENOLCK,
  ENOSYS,
  ENOTEMPTY,
  ELOOP,
  ENODATA,
  EPROTO,
  EOVERFLOW,
  EILSEQ,
  ENOTSOCK,
  EDESTADDRREQ,
  EMSGSIZE,
  EPROTOTYPE,
  ENOPROTOOPT,
  EPROTONOSUPPORT,
  ESOCKTNOSUPPORT,
  ENOTSUP,
  EAFNOSUPPORT,
  EADDRINUSE,
  EADDRNOTAVAIL,
  ENETDOWN,
  ENETUNREACH,
  ECONNABORTED,
  ECONNRESET,
  ENOBUFS,
  EISCONN,
  ENOTCONN,
  ESHUTDOWN,
  ETIMEDOUT,
  ECONNREFUSED,
  EHOSTDOWN,
  EHOSTUNREACH,
  EALREADY,
  EINPROGRESS,
  ESTALE,
  EDQUOT,
  ECANCELED,
  TINT_EFTYPE,
  DT_UNKNOWN,
  DT_REG,
  DT_DIR,
  DT_BLK,
  DT_CHR,
  DT_FIFO,
  DT_LNK,
  DT_SOCK,
  TINT_STAT_SIZEOF,
  TINT_STATFS_SIZEOF,
  TINT_DIRENT_RECLEN,
  TINT_DIRENT_NAMLEN,
  TINT_DIRENT_TYPE,
  TINT_DIRENT_NAME,
  TINT_STAT_ATIME,
  TINT_STAT_MTIME,
  TINT_STAT_CTIME,
  TINT_STAT_BIRTHTIME,
  TINT_STAT_DEV,
  TINT_STAT_DEV_WIDTH,
  TINT_STAT_MODE,
  TINT_STAT_MODE_WIDTH,
  TINT_STAT_NLINK,
  TINT_STAT_NLINK_WIDTH,
  TINT_STAT_INO,
  TINT_STAT_INO_WIDTH,
  TINT_STAT_UID,
  TINT_STAT_UID_WIDTH,
  TINT_STAT_GID,
  TINT_STAT_GID_WIDTH,
  TINT_STAT_RDEV,
  TINT_STAT_RDEV_WIDTH,
  TINT_STAT_SIZE,
  TINT_STAT_SIZE_WIDTH,
  TINT_STAT_BLKSIZE,
  TINT_STAT_BLKSIZE_WIDTH,
  TINT_STAT_BLOCKS,
  TINT_STAT_BLOCKS_WIDTH,
  TINT_STATFS_TYPE,
  TINT_STATFS_TYPE_WIDTH,
  TINT_STATFS_BSIZE,
  TINT_STATFS_BSIZE_WIDTH,
  TINT_STATFS_BLOCKS,
  TINT_STATFS_BLOCKS_WIDTH,
  TINT_STATFS_BFREE,
  TINT_STATFS_BFREE_WIDTH,
  TINT_STATFS_BAVAIL,
  TINT_STATFS_BAVAIL_WIDTH,
  TINT_STATFS_FILES,
  TINT_STATFS_FILES_WIDTH,
  TINT_STATFS_FFREE,
  TINT_STATFS_FFREE_WIDTH,
  TINT_STATFS_FRSIZE,
  TINT_STATFS_FRSIZE_WIDTH,
} from "tint:c/posix-fs";
import {
  __error,
  __errno_location,
  hasDarwinErrno,
  hasLinuxErrno,
} from "tint:c/posix-fs-errno";
import { close, fchmod, rename, unlink } from "tint:c/libsystem";
import { Cell, DynamicScalarFrame } from "tint:c/dl";
import { pthread_self } from "tint:c/ffi-callbacks";
import { allocate, address, callbackState, external, release } from "tint:ffi";
import {
  allocateCallbackStub,
  bytesAt,
  callScalarForeignCallbacks,
  cStringAt,
  findSymbol,
  findSymbolWords,
  foreignFunction,
  invoke,
  openLibrary,
  openProgram,
  releaseCallbackStub,
  resultHigh,
  resultLow,
  resultNumber,
  rethrowCallbackFailure,
  setBytes,
  setNumber,
  setWords,
  viewAt,
  type CallbackDispatcher,
  type ForeignFunction,
  type ForeignType,
  type LibraryHandle,
  type SymbolAddress,
} from "tint:ffi/unsafe";
import {
  callObjectValue,
  exoticSlots,
  getProperty,
  lengthOfArrayLike,
  programRealmCore,
  typedArrayElementWidth,
  viewObjectValue,
  type ScriptPropertyKey,
} from "@tint/js-runtime/objects";
import { submitRawBlockingJob } from "./crypto-jobs.ts";

/** Generated target constants, in one bridge call. */
export function fsConfiguration(): string {
  return [
    "F_OK=" + String(F_OK),
    "R_OK=" + String(R_OK),
    "W_OK=" + String(W_OK),
    "X_OK=" + String(X_OK),
    "O_RDONLY=" + String(O_RDONLY),
    "O_WRONLY=" + String(O_WRONLY),
    "O_RDWR=" + String(O_RDWR),
    "O_CREAT=" + String(O_CREAT),
    "O_EXCL=" + String(O_EXCL),
    "O_TRUNC=" + String(O_TRUNC),
    "O_APPEND=" + String(O_APPEND),
    "O_SYNC=" + String(O_SYNC),
    "O_DSYNC=" + String(O_DSYNC),
    "O_NONBLOCK=" + String(O_NONBLOCK),
    "O_NOFOLLOW=" + String(O_NOFOLLOW),
    "O_DIRECTORY=" + String(O_DIRECTORY),
    "O_NOCTTY=" + String(O_NOCTTY),
    "S_IFMT=" + String(S_IFMT),
    "S_IFREG=" + String(S_IFREG),
    "S_IFDIR=" + String(S_IFDIR),
    "S_IFCHR=" + String(S_IFCHR),
    "S_IFBLK=" + String(S_IFBLK),
    "S_IFIFO=" + String(S_IFIFO),
    "S_IFLNK=" + String(S_IFLNK),
    "S_IFSOCK=" + String(S_IFSOCK),
    "S_IRUSR=" + String(S_IRUSR),
    "S_IWUSR=" + String(S_IWUSR),
    "S_IXUSR=" + String(S_IXUSR),
    "S_IRGRP=" + String(S_IRGRP),
    "S_IWGRP=" + String(S_IWGRP),
    "S_IXGRP=" + String(S_IXGRP),
    "S_IROTH=" + String(S_IROTH),
    "S_IWOTH=" + String(S_IWOTH),
    "S_IXOTH=" + String(S_IXOTH),
    "PATH_MAX=" + String(PATH_MAX),
    "TINT_IS_DARWIN=" + String(TINT_IS_DARWIN),
    "TINT_CWD_FD=" + String(TINT_CWD_FD),
    "AT_SYMLINK_NOFOLLOW=" + String(AT_SYMLINK_NOFOLLOW),
    "EPERM=" + String(EPERM),
    "ENOENT=" + String(ENOENT),
    "ESRCH=" + String(ESRCH),
    "EINTR=" + String(EINTR),
    "EIO=" + String(EIO),
    "ENXIO=" + String(ENXIO),
    "E2BIG=" + String(E2BIG),
    "ENOEXEC=" + String(ENOEXEC),
    "EBADF=" + String(EBADF),
    "ECHILD=" + String(ECHILD),
    "ENOMEM=" + String(ENOMEM),
    "EACCES=" + String(EACCES),
    "EFAULT=" + String(EFAULT),
    "EBUSY=" + String(EBUSY),
    "EEXIST=" + String(EEXIST),
    "EXDEV=" + String(EXDEV),
    "ENODEV=" + String(ENODEV),
    "ENOTDIR=" + String(ENOTDIR),
    "EISDIR=" + String(EISDIR),
    "EINVAL=" + String(EINVAL),
    "ENFILE=" + String(ENFILE),
    "EMFILE=" + String(EMFILE),
    "ENOTTY=" + String(ENOTTY),
    "ETXTBSY=" + String(ETXTBSY),
    "EFBIG=" + String(EFBIG),
    "ENOSPC=" + String(ENOSPC),
    "ESPIPE=" + String(ESPIPE),
    "EROFS=" + String(EROFS),
    "EMLINK=" + String(EMLINK),
    "EPIPE=" + String(EPIPE),
    "EDOM=" + String(EDOM),
    "ERANGE=" + String(ERANGE),
    "EAGAIN=" + String(EAGAIN),
    "EDEADLK=" + String(EDEADLK),
    "ENAMETOOLONG=" + String(ENAMETOOLONG),
    "ENOLCK=" + String(ENOLCK),
    "ENOSYS=" + String(ENOSYS),
    "ENOTEMPTY=" + String(ENOTEMPTY),
    "ELOOP=" + String(ELOOP),
    "ENODATA=" + String(ENODATA),
    "EPROTO=" + String(EPROTO),
    "EOVERFLOW=" + String(EOVERFLOW),
    "EILSEQ=" + String(EILSEQ),
    "ENOTSOCK=" + String(ENOTSOCK),
    "EDESTADDRREQ=" + String(EDESTADDRREQ),
    "EMSGSIZE=" + String(EMSGSIZE),
    "EPROTOTYPE=" + String(EPROTOTYPE),
    "ENOPROTOOPT=" + String(ENOPROTOOPT),
    "EPROTONOSUPPORT=" + String(EPROTONOSUPPORT),
    "ESOCKTNOSUPPORT=" + String(ESOCKTNOSUPPORT),
    "ENOTSUP=" + String(ENOTSUP),
    "EAFNOSUPPORT=" + String(EAFNOSUPPORT),
    "EADDRINUSE=" + String(EADDRINUSE),
    "EADDRNOTAVAIL=" + String(EADDRNOTAVAIL),
    "ENETDOWN=" + String(ENETDOWN),
    "ENETUNREACH=" + String(ENETUNREACH),
    "ECONNABORTED=" + String(ECONNABORTED),
    "ECONNRESET=" + String(ECONNRESET),
    "ENOBUFS=" + String(ENOBUFS),
    "EISCONN=" + String(EISCONN),
    "ENOTCONN=" + String(ENOTCONN),
    "ESHUTDOWN=" + String(ESHUTDOWN),
    "ETIMEDOUT=" + String(ETIMEDOUT),
    "ECONNREFUSED=" + String(ECONNREFUSED),
    "EHOSTDOWN=" + String(EHOSTDOWN),
    "EHOSTUNREACH=" + String(EHOSTUNREACH),
    "EALREADY=" + String(EALREADY),
    "EINPROGRESS=" + String(EINPROGRESS),
    "ESTALE=" + String(ESTALE),
    "EDQUOT=" + String(EDQUOT),
    "ECANCELED=" + String(ECANCELED),
    "TINT_EFTYPE=" + String(TINT_EFTYPE),
    "DT_UNKNOWN=" + String(DT_UNKNOWN),
    "DT_REG=" + String(DT_REG),
    "DT_DIR=" + String(DT_DIR),
    "DT_BLK=" + String(DT_BLK),
    "DT_CHR=" + String(DT_CHR),
    "DT_FIFO=" + String(DT_FIFO),
    "DT_LNK=" + String(DT_LNK),
    "DT_SOCK=" + String(DT_SOCK),
    "TINT_STAT_SIZEOF=" + String(TINT_STAT_SIZEOF),
    "TINT_STATFS_SIZEOF=" + String(TINT_STATFS_SIZEOF),
    "TINT_DIRENT_TYPE=" + String(TINT_DIRENT_TYPE),
    "TINT_DIRENT_NAME=" + String(TINT_DIRENT_NAME),
    "TINT_STAT_ATIME=" + String(TINT_STAT_ATIME),
    "TINT_STAT_MTIME=" + String(TINT_STAT_MTIME),
    "TINT_STAT_CTIME=" + String(TINT_STAT_CTIME),
    "TINT_STAT_BIRTHTIME=" + String(TINT_STAT_BIRTHTIME),
    "TINT_STAT_DEV=" + String(TINT_STAT_DEV),
    "TINT_STAT_DEV_WIDTH=" + String(TINT_STAT_DEV_WIDTH),
    "TINT_STAT_MODE=" + String(TINT_STAT_MODE),
    "TINT_STAT_MODE_WIDTH=" + String(TINT_STAT_MODE_WIDTH),
    "TINT_STAT_NLINK=" + String(TINT_STAT_NLINK),
    "TINT_STAT_NLINK_WIDTH=" + String(TINT_STAT_NLINK_WIDTH),
    "TINT_STAT_INO=" + String(TINT_STAT_INO),
    "TINT_STAT_INO_WIDTH=" + String(TINT_STAT_INO_WIDTH),
    "TINT_STAT_UID=" + String(TINT_STAT_UID),
    "TINT_STAT_UID_WIDTH=" + String(TINT_STAT_UID_WIDTH),
    "TINT_STAT_GID=" + String(TINT_STAT_GID),
    "TINT_STAT_GID_WIDTH=" + String(TINT_STAT_GID_WIDTH),
    "TINT_STAT_RDEV=" + String(TINT_STAT_RDEV),
    "TINT_STAT_RDEV_WIDTH=" + String(TINT_STAT_RDEV_WIDTH),
    "TINT_STAT_SIZE=" + String(TINT_STAT_SIZE),
    "TINT_STAT_SIZE_WIDTH=" + String(TINT_STAT_SIZE_WIDTH),
    "TINT_STAT_BLKSIZE=" + String(TINT_STAT_BLKSIZE),
    "TINT_STAT_BLKSIZE_WIDTH=" + String(TINT_STAT_BLKSIZE_WIDTH),
    "TINT_STAT_BLOCKS=" + String(TINT_STAT_BLOCKS),
    "TINT_STAT_BLOCKS_WIDTH=" + String(TINT_STAT_BLOCKS_WIDTH),
    "TINT_STATFS_TYPE=" + String(TINT_STATFS_TYPE),
    "TINT_STATFS_TYPE_WIDTH=" + String(TINT_STATFS_TYPE_WIDTH),
    "TINT_STATFS_BSIZE=" + String(TINT_STATFS_BSIZE),
    "TINT_STATFS_BSIZE_WIDTH=" + String(TINT_STATFS_BSIZE_WIDTH),
    "TINT_STATFS_BLOCKS=" + String(TINT_STATFS_BLOCKS),
    "TINT_STATFS_BLOCKS_WIDTH=" + String(TINT_STATFS_BLOCKS_WIDTH),
    "TINT_STATFS_BFREE=" + String(TINT_STATFS_BFREE),
    "TINT_STATFS_BFREE_WIDTH=" + String(TINT_STATFS_BFREE_WIDTH),
    "TINT_STATFS_BAVAIL=" + String(TINT_STATFS_BAVAIL),
    "TINT_STATFS_BAVAIL_WIDTH=" + String(TINT_STATFS_BAVAIL_WIDTH),
    "TINT_STATFS_FILES=" + String(TINT_STATFS_FILES),
    "TINT_STATFS_FILES_WIDTH=" + String(TINT_STATFS_FILES_WIDTH),
    "TINT_STATFS_FFREE=" + String(TINT_STATFS_FFREE),
    "TINT_STATFS_FFREE_WIDTH=" + String(TINT_STATFS_FFREE_WIDTH),
    "TINT_STATFS_FRSIZE=" + String(TINT_STATFS_FRSIZE),
    "TINT_STATFS_FRSIZE_WIDTH=" + String(TINT_STATFS_FRSIZE_WIDTH),
  ].join("\n");
}

function number(value: unknown): number {
  if (typeof value !== "number") throw new TypeError("Expected a number");
  return value;
}

/** Borrow a realm byte window for the duration of a pinned foreign call. */
export function bytes(value: unknown): Uint8Array {
  const object = viewObjectValue(value, programRealmCore().object);
  if (object !== undefined) {
    const data = exoticSlots(object).internalTypedArrayData;
    if (data === undefined) throw new TypeError("Expected a typed array");
    const backing = data.storage;
    if (backing.kind === "ordinary") {
      const storage = backing.data;
      const length = data.length;
      if (storage !== undefined && length !== undefined) {
        const offset = data.byteOffset;
        const end = offset + length * typedArrayElementWidth(data.kind);
        if (end <= storage.length)
          return offset === 0 && end === storage.length
            ? storage
            : storage.subarray(offset, end);
      }
    }
  }
  throw new TypeError("Expected a live byte window");
}

const timePairScratch = new Uint8Array(TimePair.size);
const scanSlotScratch = new Uint8Array(PointerSlot.size);

function timePair(a: number, b: number): Uint8Array {
  const pair = TimePair.view(timePairScratch);
  const first = Math.floor(a);
  const second = Math.floor(b);
  pair.first.tv_sec = first;
  pair.first.tv_nsec = Math.floor((a - first) * 1e9);
  pair.second.tv_sec = second;
  pair.second.tv_nsec = Math.floor((b - second) * 1e9);
  return timePairScratch;
}

function errnoAddress(): number {
  if (hasDarwinErrno()) return __error();
  if (hasLinuxErrno()) return __errno_location();
  throw "FS_ERRNO_UNAVAILABLE";
}

function lastError(pointer: number): number {
  const value = viewAt(ErrnoSlot, pointer).value;
  return value > 0 ? -value : -EIO;
}

export function fsCall(
  operation: string,
  a: unknown,
  b: unknown,
  c: unknown,
): number {
  switch (operation) {
    case "realpath": {
      const path = bytes(a);
      const destination = bytes(b);
      const errno = errnoAddress();
      if (realpath(path, destination) === 0) return lastError(errno);
      return 0;
    }
    case "mkdtemp": {
      const template = bytes(a);
      const errno = errnoAddress();
      if (mkdtemp(template) === 0) return lastError(errno);
      return 0;
    }
    case "open":
      // Match libuv's uv__fs_open: every fs descriptor is opened close-on-exec.
      return open(bytes(a), number(b) | O_CLOEXEC, number(c));
    case "access":
      return access(bytes(a), number(b));
    case "close":
      return close(number(a));
    case "read": {
      const target = bytes(b);
      const position = number(c);
      return position < 0
        ? read(number(a), target, target.length)
        : pread(number(a), target, target.length, position);
    }
    case "write": {
      const source = bytes(b);
      const position = number(c);
      return position < 0
        ? write(number(a), source, source.length)
        : pwrite(number(a), source, source.length, position);
    }
    case "stat":
      return stat(bytes(a), bytes(b));
    case "lstat":
      return lstat(bytes(a), bytes(b));
    case "fstat":
      return fstat(number(a), bytes(b));
    case "statfs":
      return statfs(bytes(a), bytes(b));
    case "truncate":
      return truncate(bytes(a), number(b));
    case "ftruncate":
      return ftruncate(number(a), number(b));
    case "fsync":
      return fsync(number(a));
    case "fdatasync":
      return hasDataSync() ? fdatasync(number(a)) : fsync(number(a));
    case "mkdir":
      return mkdir(bytes(a), number(b));
    case "rmdir":
      return rmdir(bytes(a));
    case "unlink":
      return unlink(bytes(a));
    case "rename":
      return rename(bytes(a), bytes(b));
    case "link":
      return link(bytes(a), bytes(b));
    case "symlink":
      return symlink(bytes(a), bytes(b));
    case "readlink": {
      const target = bytes(b);
      return readlink(bytes(a), target, target.length);
    }
    case "chmod":
      return chmod(bytes(a), number(b));
    case "fchmod":
      return fchmod(number(a), number(b));
    case "chown":
      return chown(bytes(a), number(b), number(c));
    case "lchown":
      return lchown(bytes(a), number(b), number(c));
    case "fchown":
      return fchown(number(a), number(b), number(c));
    case "utimes":
    case "lutimes":
      return utimensat(
        -TINT_CWD_FD,
        bytes(a),
        timePair(number(b), number(c)),
        operation === "lutimes" ? AT_SYMLINK_NOFOLLOW : 0,
      );
    case "futimes":
      return futimens(number(a), timePair(number(b), number(c)));
  }
  throw "FS_SYSCALL_INVARIANT";
}

const vectorScratchLimit = 262144;
let vectorScratch: Uint8Array | undefined = undefined;
let vectorScratchCapacity = 0;

/** Scatter/gather directly between realm byte windows and a single native loan,
 * avoiding intermediate JS flattening and reusing scratch storage for hot I/O. */
export function fsVector(
  fd: number,
  values: unknown,
  position: number,
  writing: boolean,
): number {
  const core = programRealmCore();
  const list = viewObjectValue(values, core.object);
  if (list === undefined) throw new TypeError("Expected a view list");
  const count = lengthOfArrayLike(list, core.realm, core.hooks);
  if (count === 0) return 0;
  const slices: Uint8Array[] = [];
  let total: number = 0;
  for (let i = 0; i < count; i++) {
    const item = getProperty<ScriptPropertyKey, unknown>(
      list,
      String(i),
      list,
      core.hooks,
    );
    const slice = bytes(item);
    if (slice.length > 0) {
      slices.push(slice);
      total += slice.length;
    }
  }
  if (total === 0) return 0;
  if (slices.length === 1) {
    const only = slices[0];
    if (only === undefined) return 0;
    if (writing)
      return position < 0
        ? write(fd, only, only.length)
        : pwrite(fd, only, only.length, position);
    return position < 0
      ? read(fd, only, only.length)
      : pread(fd, only, only.length, position);
  }
  const header = iovec.size;
  const needed = header + total;
  let storage: Uint8Array;
  let owned = false;
  if (needed <= vectorScratchLimit) {
    if (vectorScratch === undefined || vectorScratchCapacity < needed) {
      if (vectorScratch !== undefined) release(vectorScratch);
      const nextSize = needed > 65536 ? needed : 65536;
      vectorScratch = allocate(nextSize);
      vectorScratchCapacity = nextSize;
    }
    storage = vectorScratch;
  } else {
    storage = allocate(needed);
    owned = true;
  }
  try {
    const at: number = address(storage);
    const entry = iovec.view(storage);
    entry.iov_base = at + header;
    entry.iov_len = total;
    if (writing) {
      let offset = header;
      for (let i = 0; i < slices.length; i++) {
        const slice = slices[i];
        if (slice === undefined) continue;
        storage.set(slice, offset);
        offset += slice.length;
      }
    }
    let result = 0;
    if (writing)
      result = position < 0 ? writev(fd, at, 1) : pwritev(fd, at, 1, position);
    else result = position < 0 ? readv(fd, at, 1) : preadv(fd, at, 1, position);
    if (!writing && result > 0) {
      let offset = 0;
      for (let i = 0; i < slices.length; i++) {
        if (offset >= result) break;
        const slice = slices[i];
        if (slice === undefined) continue;
        const remaining = result - offset;
        const copied = slice.length < remaining ? slice.length : remaining;
        slice.set(storage.subarray(header + offset, header + offset + copied));
        offset += copied;
      }
    }
    return result;
  } finally {
    if (owned) release(storage);
  }
}

function readPointer64LE(tableBytes: Uint8Array, index: number): number {
  const base = index * 8;
  const lo =
    (tableBytes[base] ?? 0) +
    (tableBytes[base + 1] ?? 0) * 256 +
    (tableBytes[base + 2] ?? 0) * 65536 +
    (tableBytes[base + 3] ?? 0) * 16777216;
  const hi =
    (tableBytes[base + 4] ?? 0) +
    (tableBytes[base + 5] ?? 0) * 256 +
    (tableBytes[base + 6] ?? 0) * 65536 +
    (tableBytes[base + 7] ?? 0) * 16777216;
  return lo + hi * 4294967296;
}

interface ScanRecord {
  readonly kind: number;
  readonly name: Uint8Array;
}

function compareNativeBytes(a: Uint8Array, b: Uint8Array): number {
  const alen = a.length;
  const blen = b.length;
  const limit = alen < blen ? alen : blen;
  for (let i = 0; i < limit; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av - bv;
  }
  return alen - blen;
}

function sortScanRecords(
  records: ScanRecord[],
  left: number,
  right: number,
): void {
  if (right - left <= 16) {
    for (let i = left + 1; i <= right; i++) {
      const current = records[i];
      if (current === undefined) continue;
      let j = i - 1;
      while (j >= left) {
        const prev = records[j];
        if (
          prev === undefined ||
          compareNativeBytes(prev.name, current.name) <= 0
        )
          break;
        records[j + 1] = prev;
        j--;
      }
      records[j + 1] = current;
    }
    return;
  }
  const mid = (left + right) >>> 1;
  const pivot = records[mid];
  if (pivot === undefined) return;
  let i = left;
  let j = right;
  while (i <= j) {
    while (i <= right) {
      const item = records[i];
      if (item === undefined || compareNativeBytes(item.name, pivot.name) >= 0)
        break;
      i++;
    }
    while (j >= left) {
      const item = records[j];
      if (item === undefined || compareNativeBytes(item.name, pivot.name) <= 0)
        break;
      j--;
    }
    if (i <= j) {
      const tmp = records[i];
      const other = records[j];
      if (tmp !== undefined && other !== undefined) {
        records[i] = other;
        records[j] = tmp;
      }
      i++;
      j--;
    }
  }
  if (left < j) sortScanRecords(records, left, j);
  if (i < right) sortScanRecords(records, i, right);
}

function scanSortedBytes(
  pathBytes: Uint8Array,
  destination: Uint8Array,
  namesOnly: boolean,
  slotStorage: Uint8Array,
): number {
  const slot = PointerSlot.view(slotStorage);
  const count = scandir(pathBytes, slot, 0, 0);
  if (count < 0) return count;
  const table = slot.value;
  if (count === 0) {
    if (table !== 0) free(table);
    return 0;
  }
  const tableBytes = bytesAt(table, count * PointerSlot.size);
  try {
    const records: ScanRecord[] = [];
    for (let i = 0; i < count; i++) {
      const entry = readPointer64LE(tableBytes, i);
      const header = bytesAt(entry, TINT_DIRENT_NAME);
      const kind = header[TINT_DIRENT_TYPE] ?? 0;
      let length = 0;
      let name: Uint8Array;
      if (TINT_DIRENT_NAMLEN > 0) {
        // Darwin struct dirent carries a uint16 d_namlen (up to 1023 bytes).
        length =
          (header[TINT_DIRENT_NAMLEN] ?? 0) +
          (header[TINT_DIRENT_NAMLEN + 1] ?? 0) * 256;
        name = bytesAt(entry + TINT_DIRENT_NAME, length);
      } else {
        // Linux struct dirent has no d_namlen; d_reclen bounds the record.
        const reclen =
          (header[TINT_DIRENT_RECLEN] ?? 0) +
          (header[TINT_DIRENT_RECLEN + 1] ?? 0) * 256;
        const cap = reclen > TINT_DIRENT_NAME ? reclen - TINT_DIRENT_NAME : 0;
        const raw = bytesAt(entry + TINT_DIRENT_NAME, cap);
        while (length < cap && (raw[length] ?? 0) !== 0) length++;
        name = raw.subarray(0, length);
      }
      if (
        (length === 1 && (name[0] ?? 0) === 46) ||
        (length === 2 && (name[0] ?? 0) === 46 && (name[1] ?? 0) === 46)
      )
        continue;
      records.push({ kind, name });
    }
    if (records.length > 1) sortScanRecords(records, 0, records.length - 1);
    let offset = 0;
    if (namesOnly) {
      for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (rec === undefined) continue;
        const len = rec.name.length;
        const sep = i > 0 ? 1 : 0;
        if (offset + sep + len <= destination.length) {
          if (sep === 1) destination[offset] = 0;
          destination.set(rec.name, offset + sep);
        }
        offset += sep + len;
      }
    } else {
      for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (rec === undefined) continue;
        const len = rec.name.length;
        if (offset + len + 3 <= destination.length) {
          destination[offset] = rec.kind;
          destination[offset + 1] = len & 255;
          destination[offset + 2] = len >>> 8;
          destination.set(rec.name, offset + 3);
        }
        offset += len + 3;
      }
    }
    return offset;
  } finally {
    for (let i = 0; i < count; i++) free(readPointer64LE(tableBytes, i));
    free(table);
  }
}

function scanSorted(
  path: unknown,
  output: unknown,
  namesOnly: boolean,
): number {
  return scanSortedBytes(
    bytes(path),
    bytes(output),
    namesOnly,
    scanSlotScratch,
  );
}

/** scandir's pointer table and every dirent belong to libc. Return a sorted packed
 * byte stream so filenames never pass through a UTF-8 decoder at the ABI. */
export function fsScan(path: unknown, output: unknown): number {
  return scanSorted(path, output, false);
}

/** Return sorted NUL-delimited filenames for single-buffer UTF-8 readdir decoding. */
export function fsScanNames(path: unknown, output: unknown): number {
  return scanSorted(path, output, true);
}

// ---------------------------------------------------------------------------
// Off-isolate blocking-pool filesystem jobs.
// Helper threads never access the isolate heap or module-level scratch buffers;
// all inputs and outputs travel through isolate-owned native payloads.
// ---------------------------------------------------------------------------

const FS_HEADER_SIZE = 40;

const OP_OPEN = 1;
const OP_CLOSE = 2;
const OP_ACCESS = 3;
const OP_READ = 4;
const OP_WRITE = 5;
const OP_STAT = 6;
const OP_LSTAT = 7;
const OP_FSTAT = 8;
const OP_STATFS = 9;
const OP_TRUNCATE = 10;
const OP_FTRUNCATE = 11;
const OP_FSYNC = 12;
const OP_FDATASYNC = 13;
const OP_MKDIR = 14;
const OP_MKDTEMP = 15;
const OP_RMDIR = 16;
const OP_UNLINK = 17;
const OP_RENAME = 18;
const OP_LINK = 19;
const OP_SYMLINK = 20;
const OP_READLINK = 21;
const OP_REALPATH = 22;
const OP_CHMOD = 23;
const OP_FCHMOD = 24;
const OP_CHOWN = 25;
const OP_LCHOWN = 26;
const OP_FCHOWN = 27;
const OP_UTIMES = 28;
const OP_LUTIMES = 29;
const OP_FUTIMES = 30;
const OP_SCANDIR = 31;
const OP_COPYFILE = 32;

function readU32(buf: Uint8Array, at: number): number {
  return (
    (buf[at] ?? 0) +
    (buf[at + 1] ?? 0) * 256 +
    (buf[at + 2] ?? 0) * 65536 +
    (buf[at + 3] ?? 0) * 16777216
  );
}

function writeU32(buf: Uint8Array, at: number, value: number): void {
  buf[at] = value & 255;
  buf[at + 1] = (value >>> 8) & 255;
  buf[at + 2] = (value >>> 16) & 255;
  buf[at + 3] = (value >>> 24) & 255;
}

function readU64(buf: Uint8Array, at: number): number {
  return readU32(buf, at) + readU32(buf, at + 4) * 4294967296;
}

function writeU64(buf: Uint8Array, at: number, value: number): void {
  writeU32(buf, at, value >>> 0);
  writeU32(buf, at + 4, Math.floor(value / 4294967296) >>> 0);
}

function readStatFieldUnsigned(
  buf: Uint8Array,
  at: number,
  width: number,
): number {
  if (width === 2) return (buf[at] ?? 0) + (buf[at + 1] ?? 0) * 256;
  if (width === 4) return readU32(buf, at);
  return readU64(buf, at);
}

function equalSlice(
  a: Uint8Array,
  aOffset: number,
  b: Uint8Array,
  bOffset: number,
  width: number,
): boolean {
  for (let i = 0; i < width; i++) {
    if ((a[aOffset + i] ?? 0) !== (b[bOffset + i] ?? 0)) return false;
  }
  return true;
}

function performCopyFileOnHelper(
  srcBytes: Uint8Array,
  destBytes: Uint8Array,
  flags: number,
): number {
  // COPYFILE_FICLONE_FORCE = 4
  if ((flags & 4) !== 0) return TINT_IS_DARWIN !== 0 ? -ENOSYS : -ENOTSUP;
  const input = open(srcBytes, O_RDONLY | O_CLOEXEC, 0);
  if (input < 0) return input;
  try {
    const before = new Uint8Array(TINT_STAT_SIZEOF);
    const beforeStatus = fstat(input, before);
    if (beforeStatus < 0) return beforeStatus;
    const beforeMode = readStatFieldUnsigned(
      before,
      TINT_STAT_MODE,
      TINT_STAT_MODE_WIDTH,
    );
    if ((beforeMode & S_IFMT) === S_IFDIR)
      return TINT_IS_DARWIN !== 0 ? -ENOTSUP : -EISDIR;
    // COPYFILE_EXCL = 1
    const openMode =
      O_WRONLY | O_CREAT | ((flags & 1) !== 0 ? O_EXCL : 0) | O_CLOEXEC;
    const output = open(destBytes, openMode, beforeMode & 0o777);
    if (output < 0) return output;
    try {
      const after = new Uint8Array(TINT_STAT_SIZEOF);
      const afterStatus = fstat(output, after);
      if (afterStatus < 0) return afterStatus;
      if (
        equalSlice(
          before,
          TINT_STAT_DEV,
          after,
          TINT_STAT_DEV,
          TINT_STAT_DEV_WIDTH,
        ) &&
        equalSlice(
          before,
          TINT_STAT_INO,
          after,
          TINT_STAT_INO,
          TINT_STAT_INO_WIDTH,
        )
      )
        return 0;
      const truncStatus = ftruncate(output, 0);
      if (truncStatus < 0) return truncStatus;
      const chunk = new Uint8Array(65536);
      for (;;) {
        let count: number = -EINTR;
        while (count === -EINTR) count = read(input, chunk, chunk.length);
        if (count < 0) return count;
        if (count === 0) break;
        let written: number = 0;
        while (written < count) {
          const slice =
            written === 0
              ? chunk.subarray(0, count)
              : chunk.subarray(written, count);
          let step: number = -EINTR;
          while (step === -EINTR) step = write(output, slice, slice.length);
          if (step < 0) return step;
          if (step === 0) return -EIO;
          written += step;
        }
      }
      const chmodStatus = fchmod(output, beforeMode & 0o777);
      if (chmodStatus < 0) return chmodStatus;
      return 0;
    } finally {
      close(output);
    }
  } finally {
    close(input);
  }
}

/** Execute one off-isolate filesystem request on a blocking-pool helper thread. */
export function performFsJob(request: string): string {
  const base = Number(request);
  const header = bytesAt(base, FS_HEADER_SIZE);
  const op = readU32(header, 0);
  const arg1 = readU32(header, 4) | 0;
  const arg2 = readU32(header, 8);
  const arg3 = readU32(header, 12);
  const posOrLen = readU64(header, 16);
  const buf1Offset = readU32(header, 24);
  const buf1Len = readU32(header, 28);
  const buf2Offset = readU32(header, 32);
  const buf2Len = readU32(header, 36);

  let status: number = -EIO;
  switch (op) {
    case OP_OPEN:
      status = open(
        bytesAt(base + buf1Offset, buf1Len),
        arg1 | O_CLOEXEC,
        arg2,
      );
      break;
    case OP_CLOSE:
      status = close(arg1);
      break;
    case OP_ACCESS:
      status = access(bytesAt(base + buf1Offset, buf1Len), arg2);
      break;
    case OP_READ: {
      const target = bytesAt(base + buf2Offset, buf2Len);
      status =
        arg3 === 0
          ? read(arg1, target, buf2Len)
          : pread(arg1, target, buf2Len, posOrLen);
      break;
    }
    case OP_WRITE: {
      const source = bytesAt(base + buf1Offset, buf1Len);
      status =
        arg3 === 0
          ? write(arg1, source, buf1Len)
          : pwrite(arg1, source, buf1Len, posOrLen);
      break;
    }
    case OP_STAT:
      status = stat(
        bytesAt(base + buf1Offset, buf1Len),
        bytesAt(base + buf2Offset, buf2Len),
      );
      break;
    case OP_LSTAT:
      status = lstat(
        bytesAt(base + buf1Offset, buf1Len),
        bytesAt(base + buf2Offset, buf2Len),
      );
      break;
    case OP_FSTAT:
      status = fstat(arg1, bytesAt(base + buf2Offset, buf2Len));
      break;
    case OP_STATFS:
      status = statfs(
        bytesAt(base + buf1Offset, buf1Len),
        bytesAt(base + buf2Offset, buf2Len),
      );
      break;
    case OP_TRUNCATE:
      status = truncate(bytesAt(base + buf1Offset, buf1Len), posOrLen);
      break;
    case OP_FTRUNCATE:
      status = ftruncate(arg1, posOrLen);
      break;
    case OP_FSYNC:
      status = fsync(arg1);
      break;
    case OP_FDATASYNC:
      status = hasDataSync() ? fdatasync(arg1) : fsync(arg1);
      break;
    case OP_MKDIR:
      status = mkdir(bytesAt(base + buf1Offset, buf1Len), arg2);
      break;
    case OP_MKDTEMP: {
      const errno = errnoAddress();
      status =
        mkdtemp(bytesAt(base + buf1Offset, buf1Len)) === 0
          ? lastError(errno)
          : 0;
      break;
    }
    case OP_RMDIR:
      status = rmdir(bytesAt(base + buf1Offset, buf1Len));
      break;
    case OP_UNLINK:
      status = unlink(bytesAt(base + buf1Offset, buf1Len));
      break;
    case OP_RENAME:
      status = rename(
        bytesAt(base + buf1Offset, buf1Len),
        bytesAt(base + buf2Offset, buf2Len),
      );
      break;
    case OP_LINK:
      status = link(
        bytesAt(base + buf1Offset, buf1Len),
        bytesAt(base + buf2Offset, buf2Len),
      );
      break;
    case OP_SYMLINK:
      status = symlink(
        bytesAt(base + buf1Offset, buf1Len),
        bytesAt(base + buf2Offset, buf2Len),
      );
      break;
    case OP_READLINK:
      status = readlink(
        bytesAt(base + buf1Offset, buf1Len),
        bytesAt(base + buf2Offset, buf2Len),
        buf2Len,
      );
      break;
    case OP_REALPATH: {
      const errno = errnoAddress();
      status =
        realpath(
          bytesAt(base + buf1Offset, buf1Len),
          bytesAt(base + buf2Offset, buf2Len),
        ) === 0
          ? lastError(errno)
          : 0;
      break;
    }
    case OP_CHMOD:
      status = chmod(bytesAt(base + buf1Offset, buf1Len), arg2);
      break;
    case OP_FCHMOD:
      status = fchmod(arg1, arg2);
      break;
    case OP_CHOWN:
      status = chown(bytesAt(base + buf1Offset, buf1Len), arg2, arg3);
      break;
    case OP_LCHOWN:
      status = lchown(bytesAt(base + buf1Offset, buf1Len), arg2, arg3);
      break;
    case OP_FCHOWN:
      status = fchown(arg1, arg2, arg3);
      break;
    case OP_UTIMES:
      status = utimensat(
        -TINT_CWD_FD,
        bytesAt(base + buf1Offset, buf1Len),
        bytesAt(base + buf2Offset, buf2Len),
        0,
      );
      break;
    case OP_LUTIMES:
      status = utimensat(
        -TINT_CWD_FD,
        bytesAt(base + buf1Offset, buf1Len),
        bytesAt(base + buf2Offset, buf2Len),
        AT_SYMLINK_NOFOLLOW,
      );
      break;
    case OP_FUTIMES:
      status = futimens(arg1, bytesAt(base + buf2Offset, buf2Len));
      break;
    case OP_SCANDIR:
      status = scanSortedBytes(
        bytesAt(base + buf1Offset, buf1Len),
        bytesAt(base + buf2Offset, buf2Len),
        arg3 !== 0,
        new Uint8Array(PointerSlot.size),
      );
      break;
    case OP_COPYFILE:
      status = performCopyFileOnHelper(
        bytesAt(base + buf1Offset, buf1Len),
        bytesAt(base + buf2Offset, buf2Len),
        arg1,
      );
      break;
    default:
      throw "FS_ASYNC_OP_INVARIANT";
  }
  return String(status);
}

let fsJobsEnabled: boolean = false;

/** Called once on the loop thread by the generated host when the blocking pool
 * dispatches filesystem jobs. */
export function enableFsJobs(): void {
  fsJobsEnabled = true;
}

function invokeDone(done: unknown, status: number): void {
  const called = callObjectValue(
    done,
    undefined,
    [status],
    programRealmCore().object,
  );
  if (called.error !== "none") throw called.value;
}

function writeTimePairInto(
  dest: Uint8Array,
  offset: number,
  a: number,
  b: number,
): void {
  const pair = TimePair.view(dest.subarray(offset, offset + TimePair.size));
  const first = Math.floor(a);
  const second = Math.floor(b);
  pair.first.tv_sec = first;
  pair.first.tv_nsec = Math.floor((a - first) * 1e9);
  pair.second.tv_sec = second;
  pair.second.tv_nsec = Math.floor((b - second) * 1e9);
}

function submitFsPayload(
  payload: Uint8Array,
  done: unknown,
  onCopyOut?: (status: number) => void,
): boolean {
  let submitted: boolean = false;
  try {
    submitted = submitRawBlockingJob("f:" + String(address(payload)), {
      onComplete(failed: boolean, result: string): void {
        let status: number = -EIO;
        try {
          if (!failed) {
            status = Number(result);
            if (onCopyOut !== undefined) onCopyOut(status);
          }
        } finally {
          release(payload);
        }
        invokeDone(done, status);
      },
      onAbort(): void {
        release(payload);
      },
    });
    return submitted;
  } catch {
    return false;
  } finally {
    if (!submitted) release(payload);
  }
}

/** Submit a single POSIX filesystem syscall to the off-isolate blocking pool.
 * Returns true if queued (and `done(status)` will fire asynchronously on the
 * event loop), or false if the blocking pool is disabled/saturated. */
export function fsCallAsync(
  operation: string,
  a: unknown,
  b: unknown,
  c: unknown,
  done: unknown,
): boolean {
  if (!fsJobsEnabled) return false;
  let op: number = 0;
  let arg1: number = 0;
  let arg2: number = 0;
  let arg3: number = 0;
  let posOrLen: number = 0;
  let in1: Uint8Array | undefined = undefined;
  let in2: Uint8Array | undefined = undefined;
  let outBuf: Uint8Array | undefined = undefined;
  let copyOutKind: number = 0; // 0: none, 1: full outBuf on >=0, 2: status bytes on >0, 3: in1 in-place (mkdtemp) on ===0
  let timeA: number = 0;
  let timeB: number = 0;
  let hasTime: boolean = false;

  switch (operation) {
    case "open":
      op = OP_OPEN;
      in1 = bytes(a);
      arg1 = number(b);
      arg2 = number(c);
      break;
    case "close":
      op = OP_CLOSE;
      arg1 = number(a);
      break;
    case "access":
      op = OP_ACCESS;
      in1 = bytes(a);
      arg2 = number(b);
      break;
    case "read": {
      op = OP_READ;
      arg1 = number(a);
      outBuf = bytes(b);
      const pos = number(c);
      if (pos >= 0) {
        arg3 = 1;
        posOrLen = pos;
      }
      copyOutKind = 2;
      break;
    }
    case "write": {
      op = OP_WRITE;
      arg1 = number(a);
      in1 = bytes(b);
      const pos = number(c);
      if (pos >= 0) {
        arg3 = 1;
        posOrLen = pos;
      }
      break;
    }
    case "stat":
      op = OP_STAT;
      in1 = bytes(a);
      outBuf = bytes(b);
      copyOutKind = 1;
      break;
    case "lstat":
      op = OP_LSTAT;
      in1 = bytes(a);
      outBuf = bytes(b);
      copyOutKind = 1;
      break;
    case "fstat":
      op = OP_FSTAT;
      arg1 = number(a);
      outBuf = bytes(b);
      copyOutKind = 1;
      break;
    case "statfs":
      op = OP_STATFS;
      in1 = bytes(a);
      outBuf = bytes(b);
      copyOutKind = 1;
      break;
    case "truncate":
      op = OP_TRUNCATE;
      in1 = bytes(a);
      posOrLen = number(b);
      break;
    case "ftruncate":
      op = OP_FTRUNCATE;
      arg1 = number(a);
      posOrLen = number(b);
      break;
    case "fsync":
      op = OP_FSYNC;
      arg1 = number(a);
      break;
    case "fdatasync":
      op = OP_FDATASYNC;
      arg1 = number(a);
      break;
    case "mkdir":
      op = OP_MKDIR;
      in1 = bytes(a);
      arg2 = number(b);
      break;
    case "mkdtemp":
      op = OP_MKDTEMP;
      in1 = bytes(a);
      outBuf = in1;
      copyOutKind = 3;
      break;
    case "rmdir":
      op = OP_RMDIR;
      in1 = bytes(a);
      break;
    case "unlink":
      op = OP_UNLINK;
      in1 = bytes(a);
      break;
    case "rename":
      op = OP_RENAME;
      in1 = bytes(a);
      in2 = bytes(b);
      break;
    case "link":
      op = OP_LINK;
      in1 = bytes(a);
      in2 = bytes(b);
      break;
    case "symlink":
      op = OP_SYMLINK;
      in1 = bytes(a);
      in2 = bytes(b);
      break;
    case "readlink":
      op = OP_READLINK;
      in1 = bytes(a);
      outBuf = bytes(b);
      copyOutKind = 2;
      break;
    case "realpath":
      op = OP_REALPATH;
      in1 = bytes(a);
      outBuf = bytes(b);
      copyOutKind = 1;
      break;
    case "chmod":
      op = OP_CHMOD;
      in1 = bytes(a);
      arg2 = number(b);
      break;
    case "fchmod":
      op = OP_FCHMOD;
      arg1 = number(a);
      arg2 = number(b);
      break;
    case "chown":
      op = OP_CHOWN;
      in1 = bytes(a);
      arg2 = number(b);
      arg3 = number(c);
      break;
    case "lchown":
      op = OP_LCHOWN;
      in1 = bytes(a);
      arg2 = number(b);
      arg3 = number(c);
      break;
    case "fchown":
      op = OP_FCHOWN;
      arg1 = number(a);
      arg2 = number(b);
      arg3 = number(c);
      break;
    case "utimes":
      op = OP_UTIMES;
      in1 = bytes(a);
      timeA = number(b);
      timeB = number(c);
      hasTime = true;
      break;
    case "lutimes":
      op = OP_LUTIMES;
      in1 = bytes(a);
      timeA = number(b);
      timeB = number(c);
      hasTime = true;
      break;
    case "futimes":
      op = OP_FUTIMES;
      arg1 = number(a);
      timeA = number(b);
      timeB = number(c);
      hasTime = true;
      break;
    default:
      throw "FS_SYSCALL_INVARIANT";
  }

  const buf1Len = in1 !== undefined ? in1.length : 0;
  const buf2Len = hasTime
    ? TimePair.size
    : in2 !== undefined
      ? in2.length
      : copyOutKind === 1 || copyOutKind === 2
        ? outBuf !== undefined
          ? outBuf.length
          : 0
        : 0;
  const buf1Offset = FS_HEADER_SIZE;
  const buf2Offset = buf1Offset + buf1Len;
  const totalBytes = Math.max(FS_HEADER_SIZE, buf2Offset + buf2Len);
  const payload = allocate(totalBytes);
  writeU32(payload, 0, op);
  writeU32(payload, 4, arg1 >>> 0);
  writeU32(payload, 8, arg2 >>> 0);
  writeU32(payload, 12, arg3 >>> 0);
  writeU64(payload, 16, posOrLen);
  writeU32(payload, 24, buf1Offset);
  writeU32(payload, 28, buf1Len);
  writeU32(payload, 32, buf2Offset);
  writeU32(payload, 36, buf2Len);
  if (in1 !== undefined && buf1Len > 0) payload.set(in1, buf1Offset);
  if (hasTime) writeTimePairInto(payload, buf2Offset, timeA, timeB);
  else if (in2 !== undefined && buf2Len > 0) payload.set(in2, buf2Offset);

  const dest = outBuf;
  const kind = copyOutKind;
  if (dest === undefined) return submitFsPayload(payload, done);
  if (kind === 0) return submitFsPayload(payload, done);
  const target: Uint8Array = dest;
  return submitFsPayload(payload, done, (status: number): void => {
    if (kind === 1 && status >= 0 && buf2Len > 0) {
      target.set(payload.subarray(buf2Offset, buf2Offset + buf2Len));
    } else if (kind === 2 && status > 0) {
      const count = status < target.length ? status : target.length;
      target.set(payload.subarray(buf2Offset, buf2Offset + count));
    } else if (kind === 3 && status === 0 && buf1Len > 0) {
      target.set(payload.subarray(buf1Offset, buf1Offset + buf1Len));
    }
  });
}

/** Off-isolate scatter/gather readv/writev. */
export function fsVectorAsync(
  fd: number,
  values: unknown,
  position: number,
  writing: boolean,
  done: unknown,
): boolean {
  if (!fsJobsEnabled) return false;
  const core = programRealmCore();
  const list = viewObjectValue(values, core.object);
  if (list === undefined) throw new TypeError("Expected a view list");
  const count = lengthOfArrayLike(list, core.realm, core.hooks);
  const slices: Uint8Array[] = [];
  let total: number = 0;
  for (let i = 0; i < count; i++) {
    const item = getProperty<ScriptPropertyKey, unknown>(
      list,
      String(i),
      list,
      core.hooks,
    );
    const slice = bytes(item);
    if (slice.length > 0) {
      slices.push(slice);
      total += slice.length;
    }
  }
  const payload = allocate(FS_HEADER_SIZE + total);
  writeU32(payload, 0, writing ? OP_WRITE : OP_READ);
  writeU32(payload, 4, fd >>> 0);
  writeU32(payload, 8, 0);
  writeU32(payload, 12, position >= 0 ? 1 : 0);
  writeU64(payload, 16, position >= 0 ? position : 0);
  if (writing) {
    writeU32(payload, 24, FS_HEADER_SIZE);
    writeU32(payload, 28, total);
    writeU32(payload, 32, FS_HEADER_SIZE);
    writeU32(payload, 36, 0);
    let offset: number = FS_HEADER_SIZE;
    for (let i = 0; i < slices.length; i++) {
      const slice = slices[i];
      if (slice === undefined) continue;
      payload.set(slice, offset);
      offset += slice.length;
    }
  } else {
    writeU32(payload, 24, FS_HEADER_SIZE);
    writeU32(payload, 28, 0);
    writeU32(payload, 32, FS_HEADER_SIZE);
    writeU32(payload, 36, total);
  }
  return submitFsPayload(
    payload,
    done,
    writing
      ? undefined
      : (status: number): void => {
          if (status <= 0) return;
          let offset: number = 0;
          for (let i = 0; i < slices.length; i++) {
            if (offset >= status) break;
            const slice = slices[i];
            if (slice === undefined) continue;
            const remaining = status - offset;
            const copied = slice.length < remaining ? slice.length : remaining;
            slice.set(
              payload.subarray(
                FS_HEADER_SIZE + offset,
                FS_HEADER_SIZE + offset + copied,
              ),
            );
            offset += copied;
          }
        },
  );
}

/** Off-isolate sorted directory scan. */
export function fsScanAsync(
  path: unknown,
  output: unknown,
  namesOnly: boolean,
  done: unknown,
): boolean {
  if (!fsJobsEnabled) return false;
  const pathBytes = bytes(path);
  const destination = bytes(output);
  const buf1Offset = FS_HEADER_SIZE;
  const buf1Len = pathBytes.length;
  const buf2Offset = buf1Offset + buf1Len;
  const buf2Len = destination.length;
  const payload = allocate(Math.max(FS_HEADER_SIZE, buf2Offset + buf2Len));
  writeU32(payload, 0, OP_SCANDIR);
  writeU32(payload, 4, 0);
  writeU32(payload, 8, 0);
  writeU32(payload, 12, namesOnly ? 1 : 0);
  writeU64(payload, 16, 0);
  writeU32(payload, 24, buf1Offset);
  writeU32(payload, 28, buf1Len);
  writeU32(payload, 32, buf2Offset);
  writeU32(payload, 36, buf2Len);
  if (buf1Len > 0) payload.set(pathBytes, buf1Offset);
  return submitFsPayload(payload, done, (status: number): void => {
    if (status > 0 && buf2Len > 0) {
      const count = status < buf2Len ? status : buf2Len;
      destination.set(payload.subarray(buf2Offset, buf2Offset + count));
    }
  });
}

/** Off-isolate whole-file copy in a single blocking-pool job. */
export function fsCopyFileAsync(
  src: unknown,
  dest: unknown,
  flags: number,
  done: unknown,
): boolean {
  if (!fsJobsEnabled) return false;
  const srcBytes = bytes(src);
  const destBytes = bytes(dest);
  const buf1Offset = FS_HEADER_SIZE;
  const buf1Len = srcBytes.length;
  const buf2Offset = buf1Offset + buf1Len;
  const buf2Len = destBytes.length;
  const payload = allocate(Math.max(FS_HEADER_SIZE, buf2Offset + buf2Len));
  writeU32(payload, 0, OP_COPYFILE);
  writeU32(payload, 4, flags >>> 0);
  writeU32(payload, 8, 0);
  writeU32(payload, 12, 0);
  writeU64(payload, 16, 0);
  writeU32(payload, 24, buf1Offset);
  writeU32(payload, 28, buf1Len);
  writeU32(payload, 32, buf2Offset);
  writeU32(payload, 36, buf2Len);
  if (buf1Len > 0) payload.set(srcBytes, buf1Offset);
  if (buf2Len > 0) payload.set(destBytes, buf2Offset);
  return submitFsPayload(payload, done);
}

// --- Kernel filesystem watch bindings (Darwin kqueue/FSEvents, Linux inotify) ---

const DARWIN_O_EVTONLY = 0x8000;
const LINUX_IN_NONBLOCK = 0x800;
const LINUX_IN_CLOEXEC = 0x80000;

/** Open a file descriptor suitable for kernel vnode watching. */
export function fsWatchOpen(path: unknown): number {
  const flags =
    TINT_IS_DARWIN !== 0 ? DARWIN_O_EVTONLY | O_CLOEXEC : O_RDONLY | O_CLOEXEC;
  return open(bytes(path), flags, 0);
}

interface LinuxInotifyBindings {
  readonly init1: ForeignFunction;
  readonly addWatch: ForeignFunction;
  readonly rmWatch: ForeignFunction;
}

let inotifyBindings: LinuxInotifyBindings | undefined = undefined;
let inotifyUnavailable = false;

function getInotifyBindings(): LinuxInotifyBindings | undefined {
  if (TINT_IS_DARWIN !== 0 || inotifyUnavailable) return undefined;
  if (inotifyBindings !== undefined) return inotifyBindings;
  try {
    const lib = openProgram();
    const ptrType: ForeignType = { kind: "pointer", pointee: { kind: "void" } };
    const i32Type: ForeignType = { kind: "scalar", scalar: "i32" };
    const u32Type: ForeignType = { kind: "scalar", scalar: "u32" };
    inotifyBindings = {
      init1: foreignFunction(findSymbol(lib, "inotify_init1"), {
        parameters: [i32Type],
        result: i32Type,
        fixedParameters: 1,
        callClass: "leaf",
        errno: "negated-result",
      }),
      addWatch: foreignFunction(findSymbol(lib, "inotify_add_watch"), {
        parameters: [i32Type, ptrType, u32Type],
        result: i32Type,
        fixedParameters: 3,
        callClass: "leaf",
        errno: "negated-result",
      }),
      rmWatch: foreignFunction(findSymbol(lib, "inotify_rm_watch"), {
        parameters: [i32Type, i32Type],
        result: i32Type,
        fixedParameters: 2,
        callClass: "leaf",
        errno: "negated-result",
      }),
    };
    return inotifyBindings;
  } catch {
    inotifyUnavailable = true;
    return undefined;
  }
}

/** Create a non-blocking, close-on-exec Linux inotify instance. */
export function fsInotifyInit(): number {
  const bindings = getInotifyBindings();
  if (bindings === undefined) return -ENOSYS;
  setNumber(bindings.init1, 0, LINUX_IN_NONBLOCK | LINUX_IN_CLOEXEC);
  invoke(bindings.init1);
  return resultNumber(bindings.init1);
}

/** Add a Linux inotify watch descriptor for `path` with `mask`. */
export function fsInotifyAddWatch(
  fd: number,
  path: unknown,
  mask: number,
): number {
  const bindings = getInotifyBindings();
  if (bindings === undefined) return -ENOSYS;
  setNumber(bindings.addWatch, 0, fd);
  setBytes(bindings.addWatch, 1, bytes(path));
  setNumber(bindings.addWatch, 2, mask >>> 0);
  invoke(bindings.addWatch);
  return resultNumber(bindings.addWatch);
}

/** Remove a Linux inotify watch descriptor. */
export function fsInotifyRmWatch(fd: number, wd: number): number {
  const bindings = getInotifyBindings();
  if (bindings === undefined) return -ENOSYS;
  setNumber(bindings.rmWatch, 0, fd);
  setNumber(bindings.rmWatch, 1, wd);
  invoke(bindings.rmWatch);
  return resultNumber(bindings.rmWatch);
}

// Darwin FSEvents bindings (loaded dynamically from system frameworks).
const CF_STRING_ENCODING_UTF8 = 0x08000100;
const FS_EVENT_CREATE_FLAGS = 0x10 | 0x02 | 0x04; // FileEvents | NoDefer | WatchRoot

interface DarwinFsEventsBindings {
  readonly cfLib: LibraryHandle;
  readonly csLib: LibraryHandle;
  readonly cfStringCreateWithCString: ForeignFunction;
  readonly cfArrayCreate: ForeignFunction;
  readonly cfRelease: ForeignFunction;
  readonly cfRunLoopGetCurrent: ForeignFunction;
  readonly fsEventsGetCurrentEventId: ForeignFunction;
  readonly fsEventStreamCreate: ForeignFunction;
  readonly fsEventStreamScheduleWithRunLoop: ForeignFunction;
  readonly fsEventStreamStart: ForeignFunction;
  readonly fsEventStreamStop: ForeignFunction;
  readonly fsEventStreamInvalidate: ForeignFunction;
  readonly fsEventStreamRelease: ForeignFunction;
  readonly cfTypeArrayCallBacks: number;
  readonly cfRunLoopDefaultMode: number;
  readonly cfRunLoopRunInMode: SymbolAddress;
  readonly runLoopFrame: Uint8Array;
}

interface DarwinFsEventStreamEntry {
  readonly stream: number;
  readonly stub: number;
}

let fsEventsBindings: DarwinFsEventsBindings | undefined = undefined;
let fsEventsUnavailable = false;
let nextFsEventId = 1;
const fsEventStreams = new Map<number, DarwinFsEventStreamEntry>();
const fsEventsPending: string[] = [];
const cfArraySlotScratch = new Uint8Array(PointerSlot.size);

const fsEventsDispatcher: CallbackDispatcher = (
  id: number,
  frameAddress: number,
  _a1: number,
  _a2: number,
  _a3: number,
  _a4: number,
  _a5: number,
  _a6: number,
): number => {
  if (frameAddress === 0) return 0;
  // ARM64 runtime callback frame stores x0..x7 starting at byte offset 64:
  // x2 = numEvents, x3 = eventPaths (char **), x4 = eventFlags (uint32_t *).
  const regs = bytesAt(frameAddress + 64, 48);
  const numEvents = readPointer64LE(regs, 2);
  const eventPaths = readPointer64LE(regs, 3);
  const eventFlags = readPointer64LE(regs, 4);
  if (numEvents <= 0 || eventPaths === 0 || eventFlags === 0) return 0;
  const pathsBytes = bytesAt(eventPaths, numEvents * PointerSlot.size);
  const flagsBytes = bytesAt(eventFlags, numEvents * 4);
  for (let i = 0; i < numEvents; i++) {
    const pathPtr = readPointer64LE(pathsBytes, i);
    if (pathPtr === 0) continue;
    const base = i * 4;
    const flags =
      ((flagsBytes[base] ?? 0) |
        ((flagsBytes[base + 1] ?? 0) << 8) |
        ((flagsBytes[base + 2] ?? 0) << 16) |
        ((flagsBytes[base + 3] ?? 0) << 24)) >>>
      0;
    const path = cStringAt(pathPtr);
    fsEventsPending.push(String(id), String(flags), path);
  }
  return 0;
};

function getDarwinFsEventsBindings(): DarwinFsEventsBindings | undefined {
  if (TINT_IS_DARWIN === 0 || fsEventsUnavailable) return undefined;
  if (fsEventsBindings !== undefined) return fsEventsBindings;
  try {
    const cfLib = openLibrary(
      "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation",
    );
    const csLib = openLibrary(
      "/System/Library/Frameworks/CoreServices.framework/CoreServices",
    );
    const ptrType: ForeignType = { kind: "pointer", pointee: { kind: "void" } };
    const voidType: ForeignType = { kind: "void" };
    const u8Type: ForeignType = { kind: "scalar", scalar: "u8" };
    const u32Type: ForeignType = { kind: "scalar", scalar: "u32" };
    const u64Type: ForeignType = { kind: "scalar", scalar: "u64" };
    const isizeType: ForeignType = { kind: "scalar", scalar: "isize" };
    const f64Type: ForeignType = { kind: "scalar", scalar: "f64" };
    const defaultModePtr = findSymbol(cfLib, "kCFRunLoopDefaultMode");
    const cfRunLoopDefaultMode = readPointer64LE(
      bytesAt(defaultModePtr, PointerSlot.size),
      0,
    );
    if (cfRunLoopDefaultMode === 0) {
      fsEventsUnavailable = true;
      return undefined;
    }
    const cfRunLoopRunInMode = findSymbolWords(cfLib, "CFRunLoopRunInMode");
    const runLoopFrame = external(DynamicScalarFrame.size);
    const frameView = DynamicScalarFrame.view(runLoopFrame);
    frameView.target.low = cfRunLoopRunInMode.low;
    frameView.target.high = cfRunLoopRunInMode.high;
    frameView.stackBytes = 0;

    fsEventsBindings = {
      cfLib,
      csLib,
      cfStringCreateWithCString: foreignFunction(
        findSymbol(cfLib, "CFStringCreateWithCString"),
        {
          parameters: [ptrType, ptrType, u32Type],
          result: ptrType,
          fixedParameters: 3,
          callClass: "leaf",
          errno: "none",
        },
      ),
      cfArrayCreate: foreignFunction(findSymbol(cfLib, "CFArrayCreate"), {
        parameters: [ptrType, ptrType, isizeType, ptrType],
        result: ptrType,
        fixedParameters: 4,
        callClass: "leaf",
        errno: "none",
      }),
      cfRelease: foreignFunction(findSymbol(cfLib, "CFRelease"), {
        parameters: [ptrType],
        result: voidType,
        fixedParameters: 1,
        callClass: "leaf",
        errno: "none",
      }),
      cfRunLoopGetCurrent: foreignFunction(
        findSymbol(cfLib, "CFRunLoopGetCurrent"),
        {
          parameters: [],
          result: ptrType,
          fixedParameters: 0,
          callClass: "leaf",
          errno: "none",
        },
      ),
      fsEventsGetCurrentEventId: foreignFunction(
        findSymbol(csLib, "FSEventsGetCurrentEventId"),
        {
          parameters: [],
          result: u64Type,
          fixedParameters: 0,
          callClass: "leaf",
          errno: "none",
        },
      ),
      fsEventStreamCreate: foreignFunction(
        findSymbol(csLib, "FSEventStreamCreate"),
        {
          parameters: [
            ptrType,
            ptrType,
            ptrType,
            ptrType,
            u64Type,
            f64Type,
            u32Type,
          ],
          result: ptrType,
          fixedParameters: 7,
          callClass: "leaf",
          errno: "none",
        },
      ),
      fsEventStreamScheduleWithRunLoop: foreignFunction(
        findSymbol(csLib, "FSEventStreamScheduleWithRunLoop"),
        {
          parameters: [ptrType, ptrType, ptrType],
          result: voidType,
          fixedParameters: 3,
          callClass: "leaf",
          errno: "none",
        },
      ),
      fsEventStreamStart: foreignFunction(
        findSymbol(csLib, "FSEventStreamStart"),
        {
          parameters: [ptrType],
          result: u8Type,
          fixedParameters: 1,
          callClass: "leaf",
          errno: "none",
        },
      ),
      fsEventStreamStop: foreignFunction(
        findSymbol(csLib, "FSEventStreamStop"),
        {
          parameters: [ptrType],
          result: voidType,
          fixedParameters: 1,
          callClass: "leaf",
          errno: "none",
        },
      ),
      fsEventStreamInvalidate: foreignFunction(
        findSymbol(csLib, "FSEventStreamInvalidate"),
        {
          parameters: [ptrType],
          result: voidType,
          fixedParameters: 1,
          callClass: "leaf",
          errno: "none",
        },
      ),
      fsEventStreamRelease: foreignFunction(
        findSymbol(csLib, "FSEventStreamRelease"),
        {
          parameters: [ptrType],
          result: voidType,
          fixedParameters: 1,
          callClass: "leaf",
          errno: "none",
        },
      ),
      cfTypeArrayCallBacks: findSymbol(cfLib, "kCFTypeArrayCallBacks"),
      cfRunLoopDefaultMode,
      cfRunLoopRunInMode,
      runLoopFrame,
    };
    return fsEventsBindings;
  } catch {
    fsEventsUnavailable = true;
    return undefined;
  }
}

/** Start a Darwin FSEvents stream for `path` (NUL-terminated UTF-8 bytes).
 * Returns a positive watcher ID, or -1 if FSEvents is unavailable or failed. */
export function fsEventsOpen(path: unknown): number {
  const b = getDarwinFsEventsBindings();
  if (b === undefined) return -1;
  callbackState();
  const pathBytes = bytes(path);
  const id = nextFsEventId++;
  const stub = allocateCallbackStub(id, pthread_self(), false);
  if (stub <= 0) return -1;

  let cfStr = 0;
  let cfArr = 0;
  let stream = 0;
  try {
    setNumber(b.cfStringCreateWithCString, 0, 0);
    setBytes(b.cfStringCreateWithCString, 1, pathBytes);
    setNumber(b.cfStringCreateWithCString, 2, CF_STRING_ENCODING_UTF8);
    invoke(b.cfStringCreateWithCString);
    cfStr = resultNumber(b.cfStringCreateWithCString);
    if (cfStr === 0) {
      releaseCallbackStub(stub);
      return -1;
    }

    PointerSlot.view(cfArraySlotScratch).value = cfStr;
    setNumber(b.cfArrayCreate, 0, 0);
    setBytes(b.cfArrayCreate, 1, cfArraySlotScratch);
    setNumber(b.cfArrayCreate, 2, 1);
    setNumber(b.cfArrayCreate, 3, b.cfTypeArrayCallBacks);
    invoke(b.cfArrayCreate);
    cfArr = resultNumber(b.cfArrayCreate);
    if (cfArr === 0) {
      releaseCallbackStub(stub);
      return -1;
    }

    invoke(b.fsEventsGetCurrentEventId);
    const sinceLow = resultLow(b.fsEventsGetCurrentEventId);
    const sinceHigh = resultHigh(b.fsEventsGetCurrentEventId);

    setNumber(b.fsEventStreamCreate, 0, 0);
    setNumber(b.fsEventStreamCreate, 1, stub);
    setNumber(b.fsEventStreamCreate, 2, 0);
    setNumber(b.fsEventStreamCreate, 3, cfArr);
    setWords(b.fsEventStreamCreate, 4, sinceLow, sinceHigh);
    setNumber(b.fsEventStreamCreate, 5, 0.01);
    setNumber(b.fsEventStreamCreate, 6, FS_EVENT_CREATE_FLAGS);
    invoke(b.fsEventStreamCreate);
    stream = resultNumber(b.fsEventStreamCreate);
    if (stream === 0) {
      releaseCallbackStub(stub);
      return -1;
    }

    invoke(b.cfRunLoopGetCurrent);
    const runLoop = resultNumber(b.cfRunLoopGetCurrent);
    setNumber(b.fsEventStreamScheduleWithRunLoop, 0, stream);
    setNumber(b.fsEventStreamScheduleWithRunLoop, 1, runLoop);
    setNumber(b.fsEventStreamScheduleWithRunLoop, 2, b.cfRunLoopDefaultMode);
    invoke(b.fsEventStreamScheduleWithRunLoop);

    setNumber(b.fsEventStreamStart, 0, stream);
    invoke(b.fsEventStreamStart);
    const started = resultNumber(b.fsEventStreamStart);
    if (started === 0) {
      setNumber(b.fsEventStreamInvalidate, 0, stream);
      invoke(b.fsEventStreamInvalidate);
      setNumber(b.fsEventStreamRelease, 0, stream);
      invoke(b.fsEventStreamRelease);
      releaseCallbackStub(stub);
      return -1;
    }

    fsEventStreams.set(id, { stream, stub });
    return id;
  } finally {
    if (cfArr !== 0) {
      setNumber(b.cfRelease, 0, cfArr);
      invoke(b.cfRelease);
    }
    if (cfStr !== 0) {
      setNumber(b.cfRelease, 0, cfStr);
      invoke(b.cfRelease);
    }
  }
}

/** Drain ready Darwin FSEvents on the current thread's CFRunLoop without blocking.
 * Returns "" when idle, or NUL-separated triples: id, flags, path. */
export function fsEventsPoll(): string {
  const b = fsEventsBindings;
  if (b === undefined || fsEventStreams.size === 0) return "";
  fsEventsPending.length = 0;
  const frame = b.runLoopFrame;
  Cell.view(frame.subarray(0, 8)).address = b.cfRunLoopDefaultMode;
  Cell.view(frame.subarray(8, 16)).u64 = 0;
  Cell.view(frame.subarray(64, 72)).f64 = 0;
  callScalarForeignCallbacks(callbackState(), fsEventsDispatcher, frame);
  rethrowCallbackFailure();
  if (fsEventsPending.length === 0) return "";
  const encoded = fsEventsPending.join("\0");
  fsEventsPending.length = 0;
  return encoded;
}

/** Stop and release a Darwin FSEvents stream and its callback stub. */
export function fsEventsClose(id: number): void {
  const entry = fsEventStreams.get(id);
  if (entry === undefined) return;
  fsEventStreams.delete(id);
  const b = fsEventsBindings;
  if (b !== undefined) {
    setNumber(b.fsEventStreamStop, 0, entry.stream);
    invoke(b.fsEventStreamStop);
    setNumber(b.fsEventStreamInvalidate, 0, entry.stream);
    invoke(b.fsEventStreamInvalidate);
    setNumber(b.fsEventStreamRelease, 0, entry.stream);
    invoke(b.fsEventStreamRelease);
  }
  releaseCallbackStub(entry.stub);
}
