import { constants as fsConstants } from "./fs-common.ts";
import { priorityConstants } from "./os.ts";
import { isDarwinTarget } from "./posix-process.ts";

const darwin = isDarwinTarget();

const errnoConstants: Record<string, number> = {
  E2BIG: 7,
  EACCES: 13,
  EADDRINUSE: darwin ? 48 : 98,
  EADDRNOTAVAIL: darwin ? 49 : 99,
  EAFNOSUPPORT: darwin ? 47 : 97,
  EAGAIN: darwin ? 35 : 11,
  EALREADY: darwin ? 37 : 114,
  EBADF: 9,
  EBUSY: 16,
  ECANCELED: darwin ? 89 : 125,
  ECHILD: 10,
  ECONNABORTED: darwin ? 53 : 103,
  ECONNREFUSED: darwin ? 61 : 111,
  ECONNRESET: darwin ? 54 : 104,
  EDEADLK: darwin ? 11 : 35,
  EEXIST: 17,
  EFAULT: 14,
  EFBIG: 27,
  EHOSTUNREACH: darwin ? 65 : 113,
  EINPROGRESS: darwin ? 36 : 115,
  EINTR: 4,
  EINVAL: 22,
  EIO: 5,
  EISCONN: darwin ? 56 : 106,
  EISDIR: 21,
  ELOOP: darwin ? 62 : 40,
  EMFILE: 24,
  EMLINK: 31,
  EMSGSIZE: darwin ? 40 : 90,
  ENAMETOOLONG: darwin ? 63 : 36,
  ENETDOWN: darwin ? 50 : 100,
  ENETUNREACH: darwin ? 51 : 101,
  ENFILE: 23,
  ENOBUFS: darwin ? 55 : 105,
  ENODEV: 19,
  ENOENT: 2,
  ENOEXEC: 8,
  ENOMEM: 12,
  ENOSPC: 28,
  ENOSYS: darwin ? 78 : 38,
  ENOTCONN: darwin ? 57 : 107,
  ENOTDIR: 20,
  ENOTEMPTY: darwin ? 66 : 39,
  ENOTSOCK: darwin ? 38 : 88,
  ENOTSUP: darwin ? 45 : 95,
  ENOTTY: 25,
  ENXIO: 6,
  EOPNOTSUPP: darwin ? 102 : 95,
  EOVERFLOW: darwin ? 84 : 75,
  EPERM: 1,
  EPIPE: 32,
  EPROTO: darwin ? 100 : 71,
  EPROTONOSUPPORT: darwin ? 43 : 93,
  ERANGE: 34,
  EROFS: 30,
  ESPIPE: 29,
  ESRCH: 3,
  ETIMEDOUT: darwin ? 60 : 110,
  EWOULDBLOCK: darwin ? 35 : 11,
  EXDEV: 18,
};

const signalConstants: Record<string, number> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGILL: 4,
  SIGTRAP: 5,
  SIGABRT: 6,
  SIGIOT: 6,
  SIGBUS: darwin ? 10 : 7,
  SIGFPE: 8,
  SIGKILL: 9,
  SIGUSR1: darwin ? 30 : 10,
  SIGSEGV: 11,
  SIGUSR2: darwin ? 31 : 12,
  SIGPIPE: 13,
  SIGALRM: 14,
  SIGTERM: 15,
  SIGCHLD: darwin ? 20 : 17,
  SIGCONT: darwin ? 19 : 18,
  SIGSTOP: darwin ? 17 : 19,
  SIGTSTP: darwin ? 18 : 20,
  SIGTTIN: 21,
  SIGTTOU: 22,
  SIGURG: darwin ? 16 : 23,
  SIGXCPU: 24,
  SIGXFSZ: 25,
  SIGVTALRM: 26,
  SIGPROF: 27,
  SIGWINCH: 28,
  SIGIO: darwin ? 23 : 29,
  SIGSYS: darwin ? 12 : 31,
};

const combined: Record<string, number> = Object.assign(
  Object.create(null),
  errnoConstants,
  signalConstants,
  priorityConstants,
  fsConstants,
);

export const O_RDONLY: number = fsConstants.O_RDONLY;
export const O_WRONLY: number = fsConstants.O_WRONLY;
export const O_RDWR: number = fsConstants.O_RDWR;
export const O_CREAT: number = fsConstants.O_CREAT;
export const O_EXCL: number = fsConstants.O_EXCL;
export const O_TRUNC: number = fsConstants.O_TRUNC;
export const O_APPEND: number = fsConstants.O_APPEND;
export const F_OK: number = fsConstants.F_OK;
export const R_OK: number = fsConstants.R_OK;
export const W_OK: number = fsConstants.W_OK;
export const X_OK: number = fsConstants.X_OK;
export const S_IFMT: number = fsConstants.S_IFMT;
export const S_IFREG: number = fsConstants.S_IFREG;
export const S_IFDIR: number = fsConstants.S_IFDIR;
export const S_IFCHR: number = fsConstants.S_IFCHR;
export const S_IFBLK: number = fsConstants.S_IFBLK;
export const S_IFIFO: number = fsConstants.S_IFIFO;
export const S_IFLNK: number = fsConstants.S_IFLNK;
export const S_IFSOCK: number = fsConstants.S_IFSOCK;
export const ENOENT: number = errnoConstants.ENOENT ?? 2;
export const EACCES: number = errnoConstants.EACCES ?? 13;
export const EEXIST: number = errnoConstants.EEXIST ?? 17;
export const EINVAL: number = errnoConstants.EINVAL ?? 22;
export const SIGINT: number = signalConstants.SIGINT ?? 2;
export const SIGTERM: number = signalConstants.SIGTERM ?? 15;
export const SIGKILL: number = signalConstants.SIGKILL ?? 9;

export default combined;
