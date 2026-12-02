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
  TINT_CWD_FD,
  AT_SYMLINK_NOFOLLOW,
  EPERM,
  ENOENT,
  EINTR,
  EIO,
  EBADF,
  ENOMEM,
  EACCES,
  EEXIST,
  EXDEV,
  ENOTDIR,
  EISDIR,
  EINVAL,
  EFBIG,
  ENOSPC,
  EROFS,
  ENAMETOOLONG,
  ENOTEMPTY,
  ELOOP,
  EMFILE,
  ENFILE,
  ENOSYS,
  ENOTSUP,
  ENXIO,
  EBUSY,
  EAGAIN,
  EFAULT,
  EOVERFLOW,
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
  programRealmCore,
  typedArrayElementWidth,
  viewObjectValue,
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
    "TINT_CWD_FD=" + String(TINT_CWD_FD),
    "AT_SYMLINK_NOFOLLOW=" + String(AT_SYMLINK_NOFOLLOW),
    "EPERM=" + String(EPERM),
    "ENOENT=" + String(ENOENT),
    "EINTR=" + String(EINTR),
    "EIO=" + String(EIO),
    "EBADF=" + String(EBADF),
    "ENOMEM=" + String(ENOMEM),
    "EACCES=" + String(EACCES),
    "EEXIST=" + String(EEXIST),
    "EXDEV=" + String(EXDEV),
    "ENOTDIR=" + String(ENOTDIR),
    "EISDIR=" + String(EISDIR),
    "EINVAL=" + String(EINVAL),
    "EFBIG=" + String(EFBIG),
    "ENOSPC=" + String(ENOSPC),
    "EROFS=" + String(EROFS),
    "ENAMETOOLONG=" + String(ENAMETOOLONG),
    "ENOTEMPTY=" + String(ENOTEMPTY),
    "ELOOP=" + String(ELOOP),
    "EMFILE=" + String(EMFILE),
    "ENFILE=" + String(ENFILE),
    "ENOSYS=" + String(ENOSYS),
    "ENOTSUP=" + String(ENOTSUP),
    "ENXIO=" + String(ENXIO),
    "EBUSY=" + String(EBUSY),
    "EAGAIN=" + String(EAGAIN),
    "EFAULT=" + String(EFAULT),
    "EOVERFLOW=" + String(EOVERFLOW),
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

function timePair(a: number, b: number): Uint8Array {
  const result = new Uint8Array(TimePair.size);
  const pair = TimePair.view(result);
  const first = Math.floor(a);
  const second = Math.floor(b);
  pair.first.tv_sec = first;
  pair.first.tv_nsec = Math.floor((a - first) * 1e9);
  pair.second.tv_sec = second;
  pair.second.tv_nsec = Math.floor((b - second) * 1e9);
  return result;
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

/** Flatten the managed views into one non-moving loan. Every address stored
 * in the iovec is valid through the call, even if the collector runs. */
export function fsVector(
  fd: number,
  value: unknown,
  lengths: string,
  position: number,
  writing: boolean,
): number {
  const data = bytes(value);
  const sizes = lengths.split(",");
  const header = sizes.length * iovec.size;
  const storage = allocate(header + Math.max(data.length, 1));
  try {
    const at: number = address(storage);
    let offset = header;
    for (let i = 0; i < sizes.length; i++) {
      const entry = viewAt(iovec, at + i * iovec.size);
      const length = sizes[i];
      if (length === undefined) throw "FS_VECTOR_LENGTH_INVARIANT";
      const size = Number(length);
      entry.iov_base = at + offset;
      entry.iov_len = size;
      offset += size;
    }
    if (writing) storage.set(data, header);
    let result = 0;
    if (writing)
      result =
        position < 0
          ? writev(fd, at, sizes.length)
          : pwritev(fd, at, sizes.length, position);
    else
      result =
        position < 0
          ? readv(fd, at, sizes.length)
          : preadv(fd, at, sizes.length, position);
    if (!writing && result > 0)
      data.set(storage.subarray(header, header + result));
    return result;
  } finally {
    release(storage);
  }
}

/** scandir's pointer table and every dirent belong to libc. Return a packed
 * byte stream so filenames never pass through a UTF-8 decoder at the ABI. */
export function fsScan(path: unknown, output: unknown): number {
  const destination = bytes(output);
  const slot = PointerSlot.view(new Uint8Array(PointerSlot.size));
  const count = scandir(bytes(path), slot, 0, 0);
  if (count < 0) return count;
  const table = slot.value;
  let offset = 0;
  try {
    for (let i = 0; i < count; i++) {
      const entry = viewAt(PointerSlot, table + i * PointerSlot.size).value;
      const kind = bytesAt(entry + TINT_DIRENT_TYPE, 1)[0] ?? 0;
      let length = 0;
      let name: Uint8Array;
      if (TINT_DIRENT_NAMLEN > 0) {
        // Darwin struct dirent carries a uint16 d_namlen (up to 1023 bytes).
        const lenBytes = bytesAt(entry + TINT_DIRENT_NAMLEN, 2);
        length = (lenBytes[0] ?? 0) + (lenBytes[1] ?? 0) * 256;
        name = bytesAt(entry + TINT_DIRENT_NAME, length);
      } else {
        // Linux struct dirent has no d_namlen; d_reclen bounds the record.
        const recBytes = bytesAt(entry + TINT_DIRENT_RECLEN, 2);
        const reclen = (recBytes[0] ?? 0) + (recBytes[1] ?? 0) * 256;
        const cap = reclen > TINT_DIRENT_NAME ? reclen - TINT_DIRENT_NAME : 0;
        const raw = bytesAt(entry + TINT_DIRENT_NAME, cap);
        while (length < cap && (raw[length] ?? 0) !== 0) length++;
        name = raw.subarray(0, length);
      }
      if (offset + length + 3 <= destination.length) {
        destination[offset] = kind;
        destination[offset + 1] = length & 255;
        destination[offset + 2] = length >>> 8;
        destination.set(name, offset + 3);
      }
      offset += length + 3;
    }
    return offset;
  } finally {
    for (let i = 0; i < count; i++)
      free(viewAt(PointerSlot, table + i * PointerSlot.size).value);
    free(table);
  }
}
