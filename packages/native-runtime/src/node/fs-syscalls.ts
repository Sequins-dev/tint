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
import { allocate, address, release } from "tint:ffi";
import { bytesAt, viewAt } from "tint:ffi/unsafe";
import {
  exoticSlots,
  getProperty,
  lengthOfArrayLike,
  programRealmCore,
  typedArrayElementWidth,
  viewObjectValue,
  type ScriptPropertyKey,
} from "@tint/js-runtime/objects";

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
  let total = 0;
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

function scanSorted(
  path: unknown,
  output: unknown,
  namesOnly: boolean,
): number {
  const destination = bytes(output);
  const slot = PointerSlot.view(scanSlotScratch);
  const count = scandir(bytes(path), slot, 0, 0);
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

/** scandir's pointer table and every dirent belong to libc. Return a sorted packed
 * byte stream so filenames never pass through a UTF-8 decoder at the ABI. */
export function fsScan(path: unknown, output: unknown): number {
  return scanSorted(path, output, false);
}

/** Return sorted NUL-delimited filenames for single-buffer UTF-8 readdir decoding. */
export function fsScanNames(path: unknown, output: unknown): number {
  return scanSorted(path, output, true);
}
