import type { BindingSpec, FunctionSpec, ParameterSpec } from "../spec.ts";

function call(
  name: string,
  parameters: Readonly<Record<string, ParameterSpec>> = {},
): FunctionSpec {
  return { name, parameters, result: "OrErrno" };
}
const path = { name: "path", as: "CStringBytes" } satisfies ParameterSpec;
const from = { name: "from", as: "CStringBytes" } satisfies ParameterSpec;
const to = { name: "to", as: "CStringBytes" } satisfies ParameterSpec;
const bytes = { name: "buffer", as: "Ptr" } satisfies ParameterSpec;
const record = { name: "record", as: "Address" } satisfies ParameterSpec;
const timestampFields = ["ATIME", "MTIME", "CTIME", "BIRTHTIME"];
const statFields = [
  "DEV",
  "MODE",
  "NLINK",
  "INO",
  "UID",
  "GID",
  "RDEV",
  "SIZE",
  "BLKSIZE",
  "BLOCKS",
];
const fsFields = [
  "TYPE",
  "BSIZE",
  "BLOCKS",
  "BFREE",
  "BAVAIL",
  "FILES",
  "FFREE",
];
function fields(prefix: string, name: string, keys: string[]): string {
  return keys
    .map((key) => {
      const field = prefix + "_" + key.toLowerCase();
      return (
        "#define TINT_" +
        name +
        "_" +
        key +
        " offsetof(struct " +
        name.toLowerCase() +
        ", " +
        field +
        ")\n" +
        "#define TINT_" +
        name +
        "_" +
        key +
        "_WIDTH sizeof(((struct " +
        name.toLowerCase() +
        " *)0)->" +
        field +
        ")"
      );
    })
    .join("\n");
}

export default {
  library: "posix-fs",
  summary: ["Synchronous filesystem calls for the public ESM node:fs surface."],
  targets: ["darwin-arm64", "linux-arm64", "linux-x86_64"],
  headers: {
    "darwin-arm64": [
      "stddef.h",
      "errno.h",
      "limits.h",
      "unistd.h",
      "fcntl.h",
      "sys/stat.h",
      "sys/mount.h",
      "sys/uio.h",
      "dirent.h",
      "stdio.h",
    ],
    "linux-arm64": [
      "stddef.h",
      "errno.h",
      "limits.h",
      "unistd.h",
      "fcntl.h",
      "sys/stat.h",
      "sys/vfs.h",
      "sys/uio.h",
      "dirent.h",
      "stdio.h",
    ],
    "linux-x86_64": [
      "stddef.h",
      "errno.h",
      "limits.h",
      "unistd.h",
      "fcntl.h",
      "sys/stat.h",
      "sys/vfs.h",
      "sys/uio.h",
      "dirent.h",
      "stdio.h",
    ],
  },
  defines: ["_GNU_SOURCE"],
  prelude: `
#if defined(__APPLE__)
/* Bind the base libSystem symbol, which is also exported on Darwin. */
#define realpath tint_sdk_realpath
#endif
#include <stdlib.h>
#if defined(__APPLE__)
#undef realpath
extern char *realpath(const char *path, char *output);
#endif
typedef struct ErrnoSlot { int value; } ErrnoSlot;
typedef struct PointerSlot { void *value; } PointerSlot;
typedef struct TimePair { struct timespec first; struct timespec second; } TimePair;
#if defined(__APPLE__)
extern int fdatasync(int fd);
#define TINT_IS_DARWIN 1
#define TINT_STAT_ATIME offsetof(struct stat, st_atimespec)
#define TINT_STAT_MTIME offsetof(struct stat, st_mtimespec)
#define TINT_STAT_CTIME offsetof(struct stat, st_ctimespec)
#define TINT_STAT_BIRTHTIME offsetof(struct stat, st_birthtimespec)
#define TINT_DIRENT_NAMLEN offsetof(struct dirent, d_namlen)
#define TINT_STATFS_FRSIZE offsetof(struct statfs, f_bsize)
#define TINT_STATFS_FRSIZE_WIDTH sizeof(((struct statfs *)0)->f_bsize)
#else
#define TINT_IS_DARWIN 0
#define TINT_STAT_ATIME offsetof(struct stat, st_atim)
#define TINT_STAT_MTIME offsetof(struct stat, st_mtim)
#define TINT_STAT_CTIME offsetof(struct stat, st_ctim)
#define TINT_STAT_BIRTHTIME 0
#define TINT_DIRENT_NAMLEN 0
#define TINT_STATFS_FRSIZE offsetof(struct statfs, f_frsize)
#define TINT_STATFS_FRSIZE_WIDTH sizeof(((struct statfs *)0)->f_frsize)
#endif
#ifdef EFTYPE
#define TINT_EFTYPE EFTYPE
#else
#define TINT_EFTYPE 0
#endif
#define TINT_CWD_FD (-AT_FDCWD)
#define TINT_STAT_SIZEOF sizeof(struct stat)
#define TINT_STATFS_SIZEOF sizeof(struct statfs)
#define TINT_DIRENT_RECLEN offsetof(struct dirent, d_reclen)
#define TINT_DIRENT_TYPE offsetof(struct dirent, d_type)
#define TINT_DIRENT_NAME offsetof(struct dirent, d_name)
${fields("st", "STAT", statFields)}
${fields("f", "STATFS", fsFields)}
`,
  aliases: ["mode_t"],
  records: ["ErrnoSlot", "PointerSlot", "timespec", "TimePair", "iovec"],
  functions: [
    { ...call("open", { 0: path, 1: { name: "flags" } }), variadic: ["int"] },
    call("access", { 0: path }),
    call("read", { 1: bytes }),
    call("write", { 1: bytes }),
    call("pread", { 1: bytes }),
    call("pwrite", { 1: bytes }),
    call("readv", { 1: record }),
    call("writev", { 1: record }),
    call("preadv", { 1: record }),
    call("pwritev", { 1: record }),
    call("stat", { 0: path, 1: bytes }),
    call("lstat", { 0: path, 1: bytes }),
    call("fstat", { 1: bytes }),
    call("statfs", { 0: path, 1: bytes }),
    call("fsync"),
    call("fdatasync"),
    { name: "realpath", parameters: { 0: path, 1: bytes } },
    { name: "mkdtemp", parameters: { 0: bytes } },
    call("truncate", { 0: path }),
    call("ftruncate"),
    call("mkdir", { 0: path }),
    call("rmdir", { 0: path }),
    call("link", { 0: from, 1: to }),
    call("symlink", { 0: from, 1: to }),
    call("readlink", { 0: path, 1: bytes }),
    call("chmod", { 0: path }),
    call("chown", { 0: path }),
    call("fchown"),
    call("lchown", { 0: path }),
    call("utimensat", { 1: path, 2: { name: "times", as: "Ptr" } }),
    call("futimens", { 1: { name: "times", as: "Ptr" } }),
    {
      ...call("scandir", {
        0: path,
        1: { name: "table", as: "Ptr", pointee: "PointerSlot" },
        2: { name: "filter", as: "Address" },
        3: { name: "compare", as: "Address" },
      }),
      callClass: "leaf",
    },
    { name: "free", parameters: { 0: { name: "address", as: "Address" } } },
  ],
  availability: [{ name: "hasDataSync", function: "fdatasync" }],
  constants: [
    "F_OK",
    "R_OK",
    "W_OK",
    "X_OK",
    "O_RDONLY",
    "O_WRONLY",
    "O_RDWR",
    "O_CREAT",
    "O_EXCL",
    "O_TRUNC",
    "O_APPEND",
    "O_SYNC",
    "O_DSYNC",
    "O_NONBLOCK",
    "O_NOFOLLOW",
    "O_DIRECTORY",
    "O_NOCTTY",
    "O_CLOEXEC",
    "S_IFMT",
    "S_IFREG",
    "S_IFDIR",
    "S_IFCHR",
    "S_IFBLK",
    "S_IFIFO",
    "S_IFLNK",
    "S_IFSOCK",
    "S_IRUSR",
    "S_IWUSR",
    "S_IXUSR",
    "S_IRGRP",
    "S_IWGRP",
    "S_IXGRP",
    "S_IROTH",
    "S_IWOTH",
    "S_IXOTH",
    "PATH_MAX",
    "TINT_IS_DARWIN",
    "TINT_CWD_FD",
    "AT_SYMLINK_NOFOLLOW",
    "EPERM",
    "ENOENT",
    "ESRCH",
    "EINTR",
    "EIO",
    "ENXIO",
    "E2BIG",
    "ENOEXEC",
    "EBADF",
    "ECHILD",
    "ENOMEM",
    "EACCES",
    "EFAULT",
    "EBUSY",
    "EEXIST",
    "EXDEV",
    "ENODEV",
    "ENOTDIR",
    "EISDIR",
    "EINVAL",
    "ENFILE",
    "EMFILE",
    "ENOTTY",
    "ETXTBSY",
    "EFBIG",
    "ENOSPC",
    "ESPIPE",
    "EROFS",
    "EMLINK",
    "EPIPE",
    "EDOM",
    "ERANGE",
    "EAGAIN",
    "EDEADLK",
    "ENAMETOOLONG",
    "ENOLCK",
    "ENOSYS",
    "ENOTEMPTY",
    "ELOOP",
    "ENODATA",
    "EPROTO",
    "EOVERFLOW",
    "EILSEQ",
    "ENOTSOCK",
    "EDESTADDRREQ",
    "EMSGSIZE",
    "EPROTOTYPE",
    "ENOPROTOOPT",
    "EPROTONOSUPPORT",
    "ESOCKTNOSUPPORT",
    "ENOTSUP",
    "EAFNOSUPPORT",
    "EADDRINUSE",
    "EADDRNOTAVAIL",
    "ENETDOWN",
    "ENETUNREACH",
    "ECONNABORTED",
    "ECONNRESET",
    "ENOBUFS",
    "EISCONN",
    "ENOTCONN",
    "ESHUTDOWN",
    "ETIMEDOUT",
    "ECONNREFUSED",
    "EHOSTDOWN",
    "EHOSTUNREACH",
    "EALREADY",
    "EINPROGRESS",
    "ESTALE",
    "EDQUOT",
    "ECANCELED",
    "TINT_EFTYPE",
    "DT_UNKNOWN",
    "DT_REG",
    "DT_DIR",
    "DT_BLK",
    "DT_CHR",
    "DT_FIFO",
    "DT_LNK",
    "DT_SOCK",
    "TINT_STAT_SIZEOF",
    "TINT_STATFS_SIZEOF",
    "TINT_DIRENT_RECLEN",
    "TINT_DIRENT_NAMLEN",
    "TINT_DIRENT_TYPE",
    "TINT_DIRENT_NAME",
    ...timestampFields.map((key) => "TINT_STAT_" + key),
    ...statFields.flatMap((key) => [
      "TINT_STAT_" + key,
      "TINT_STAT_" + key + "_WIDTH",
    ]),
    ...fsFields.flatMap((key) => [
      "TINT_STATFS_" + key,
      "TINT_STATFS_" + key + "_WIDTH",
    ]),
    "TINT_STATFS_FRSIZE",
    "TINT_STATFS_FRSIZE_WIDTH",
  ],
} satisfies BindingSpec;
