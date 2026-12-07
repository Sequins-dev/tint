import {
  arch,
  availableParallelism,
  captureCpus,
  cpuSnapshotAt,
  freemem,
  getPriorityRaw,
  homedir,
  hostname,
  loadAveragesSnapshot,
  networkInterfaces,
  release,
  setPriorityRaw,
  throwInvalidArgType,
  throwOutOfRange,
  tmpdir,
  totalmem,
  uptime,
  userInfo,
  version,
} from "./os-linux-host.ts";
import {
  describeOsArg,
  priorityConstants,
  uvUdpReuseAddr,
  type CpuInfo,
} from "./os.ts";

export {
  arch,
  availableParallelism,
  freemem,
  homedir,
  hostname,
  networkInterfaces,
  release,
  tmpdir,
  totalmem,
  uptime,
  userInfo,
  version,
};
export function loadavg(): number[] {
  const snapshot = loadAveragesSnapshot();
  return [snapshot.one, snapshot.five, snapshot.fifteen];
}
export function cpus(): CpuInfo[] {
  const count = captureCpus();
  const list: CpuInfo[] = [];
  for (let i = 0; i < count; i++) {
    const item = cpuSnapshotAt(i);
    list.push({
      model: item.model,
      speed: item.speed,
      times: {
        user: item.user,
        nice: item.nice,
        sys: item.sys,
        idle: item.idle,
        irq: item.irq,
      },
    });
  }
  return list;
}
export function getPriority(pid?: unknown): number {
  const actualPid = pid === undefined ? 0 : pid;
  if (typeof actualPid !== "number") {
    throwInvalidArgType("pid", "of type number", describeOsArg(actualPid));
    return 0;
  }
  if (!Number.isInteger(actualPid)) {
    throwOutOfRange("pid", "an integer", String(actualPid));
    return 0;
  }
  if (actualPid < -2147483648 || actualPid > 2147483647) {
    throwOutOfRange(
      "pid",
      ">= -2147483648 && <= 2147483647",
      String(actualPid),
    );
    return 0;
  }
  return getPriorityRaw(actualPid);
}
export function setPriority(pid?: unknown, priority?: unknown): void {
  if (priority === undefined) {
    if (typeof pid !== "number") {
      throwInvalidArgType("priority", "of type number", describeOsArg(pid));
      return;
    }
    if (!Number.isInteger(pid)) {
      throwOutOfRange("priority", "an integer", String(pid));
      return;
    }
    if (pid < -20 || pid > 19) {
      throwOutOfRange("priority", ">= -20 && <= 19", String(pid));
      return;
    }
    setPriorityRaw(0, pid);
    return;
  }
  if (typeof pid !== "number") {
    throwInvalidArgType("pid", "of type number", describeOsArg(pid));
    return;
  }
  if (!Number.isInteger(pid)) {
    throwOutOfRange("pid", "an integer", String(pid));
    return;
  }
  if (pid < -2147483648 || pid > 2147483647) {
    throwOutOfRange("pid", ">= -2147483648 && <= 2147483647", String(pid));
    return;
  }
  if (typeof priority !== "number") {
    throwInvalidArgType("priority", "of type number", describeOsArg(priority));
    return;
  }
  if (!Number.isInteger(priority)) {
    throwOutOfRange("priority", "an integer", String(priority));
    return;
  }
  if (priority < -20 || priority > 19) {
    throwOutOfRange("priority", ">= -20 && <= 19", String(priority));
    return;
  }
  setPriorityRaw(pid, priority);
}
export const EOL = "\n";
export const devNull = "/dev/null";
export function machine(): string {
  return arch() === "arm64" ? "aarch64" : "x86_64";
}
export function platform(): string {
  return "linux";
}
export function type(): string {
  return "Linux";
}
export function endianness(): string {
  return "LE";
}

export const constants = {
  UV_UDP_REUSEADDR: uvUdpReuseAddr,
  dlopen: {
    RTLD_LAZY: 1,
    RTLD_NOW: 2,
    RTLD_GLOBAL: 256,
    RTLD_LOCAL: 0,
    RTLD_DEEPBIND: 8,
  },
  errno: {
    E2BIG: 7,
    EACCES: 13,
    EADDRINUSE: 98,
    EADDRNOTAVAIL: 99,
    EAFNOSUPPORT: 97,
    EAGAIN: 11,
    EALREADY: 114,
    EBADF: 9,
    EBADMSG: 74,
    EBUSY: 16,
    ECANCELED: 125,
    ECHILD: 10,
    ECONNABORTED: 103,
    ECONNREFUSED: 111,
    ECONNRESET: 104,
    EDEADLK: 35,
    EDESTADDRREQ: 89,
    EDOM: 33,
    EDQUOT: 122,
    EEXIST: 17,
    EFAULT: 14,
    EFBIG: 27,
    EHOSTUNREACH: 113,
    EIDRM: 43,
    EILSEQ: 84,
    EINPROGRESS: 115,
    EINTR: 4,
    EINVAL: 22,
    EIO: 5,
    EISCONN: 106,
    EISDIR: 21,
    ELOOP: 40,
    EMFILE: 24,
    EMLINK: 31,
    EMSGSIZE: 90,
    EMULTIHOP: 72,
    ENAMETOOLONG: 36,
    ENETDOWN: 100,
    ENETRESET: 102,
    ENETUNREACH: 101,
    ENFILE: 23,
    ENOBUFS: 105,
    ENODATA: 61,
    ENODEV: 19,
    ENOENT: 2,
    ENOEXEC: 8,
    ENOLCK: 37,
    ENOLINK: 67,
    ENOMEM: 12,
    ENOMSG: 42,
    ENOPROTOOPT: 92,
    ENOSPC: 28,
    ENOSR: 63,
    ENOSTR: 60,
    ENOSYS: 38,
    ENOTCONN: 107,
    ENOTDIR: 20,
    ENOTEMPTY: 39,
    ENOTSOCK: 88,
    ENOTSUP: 95,
    ENOTTY: 25,
    ENXIO: 6,
    EOPNOTSUPP: 95,
    EOVERFLOW: 75,
    EPERM: 1,
    EPIPE: 32,
    EPROTO: 71,
    EPROTONOSUPPORT: 93,
    EPROTOTYPE: 91,
    ERANGE: 34,
    EROFS: 30,
    ESPIPE: 29,
    ESRCH: 3,
    ESTALE: 116,
    ETIME: 62,
    ETIMEDOUT: 110,
    ETXTBSY: 26,
    EWOULDBLOCK: 11,
    EXDEV: 18,
  },
  signals: {
    SIGHUP: 1,
    SIGINT: 2,
    SIGQUIT: 3,
    SIGILL: 4,
    SIGTRAP: 5,
    SIGABRT: 6,
    SIGIOT: 6,
    SIGBUS: 7,
    SIGFPE: 8,
    SIGKILL: 9,
    SIGUSR1: 10,
    SIGSEGV: 11,
    SIGUSR2: 12,
    SIGPIPE: 13,
    SIGALRM: 14,
    SIGTERM: 15,
    SIGSTKFLT: 16,
    SIGCHLD: 17,
    SIGCONT: 18,
    SIGSTOP: 19,
    SIGTSTP: 20,
    SIGTTIN: 21,
    SIGTTOU: 22,
    SIGURG: 23,
    SIGXCPU: 24,
    SIGXFSZ: 25,
    SIGVTALRM: 26,
    SIGPROF: 27,
    SIGWINCH: 28,
    SIGIO: 29,
    SIGPOLL: 29,
    SIGPWR: 30,
    SIGSYS: 31,
  },
  priority: priorityConstants,
};

const os = {
  EOL,
  arch,
  availableParallelism,
  constants,
  cpus,
  devNull,
  endianness,
  freemem,
  getPriority,
  homedir,
  hostname,
  loadavg,
  machine,
  networkInterfaces,
  platform,
  release,
  setPriority,
  tmpdir,
  totalmem,
  type,
  uptime,
  userInfo,
  version,
};
export { os as default };
