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
} from "./os-darwin-host.ts";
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
  return arch() === "arm64" ? "arm64" : "x86_64";
}
export function platform(): string {
  return "darwin";
}
export function type(): string {
  return "Darwin";
}
export function endianness(): string {
  return "LE";
}

export const constants = {
  UV_UDP_REUSEADDR: uvUdpReuseAddr,
  dlopen: {
    RTLD_LAZY: 1,
    RTLD_NOW: 2,
    RTLD_GLOBAL: 8,
    RTLD_LOCAL: 4,
  },
  errno: {
    E2BIG: 7,
    EACCES: 13,
    EADDRINUSE: 48,
    EADDRNOTAVAIL: 49,
    EAFNOSUPPORT: 47,
    EAGAIN: 35,
    EALREADY: 37,
    EBADF: 9,
    EBADMSG: 94,
    EBUSY: 16,
    ECANCELED: 89,
    ECHILD: 10,
    ECONNABORTED: 53,
    ECONNREFUSED: 61,
    ECONNRESET: 54,
    EDEADLK: 11,
    EDESTADDRREQ: 39,
    EDOM: 33,
    EDQUOT: 69,
    EEXIST: 17,
    EFAULT: 14,
    EFBIG: 27,
    EHOSTUNREACH: 65,
    EIDRM: 90,
    EILSEQ: 92,
    EINPROGRESS: 36,
    EINTR: 4,
    EINVAL: 22,
    EIO: 5,
    EISCONN: 56,
    EISDIR: 21,
    ELOOP: 62,
    EMFILE: 24,
    EMLINK: 31,
    EMSGSIZE: 40,
    EMULTIHOP: 95,
    ENAMETOOLONG: 63,
    ENETDOWN: 50,
    ENETRESET: 52,
    ENETUNREACH: 51,
    ENFILE: 23,
    ENOBUFS: 55,
    ENODATA: 96,
    ENODEV: 19,
    ENOENT: 2,
    ENOEXEC: 8,
    ENOLCK: 77,
    ENOLINK: 97,
    ENOMEM: 12,
    ENOMSG: 91,
    ENOPROTOOPT: 42,
    ENOSPC: 28,
    ENOSR: 98,
    ENOSTR: 99,
    ENOSYS: 78,
    ENOTCONN: 57,
    ENOTDIR: 20,
    ENOTEMPTY: 66,
    ENOTSOCK: 38,
    ENOTSUP: 45,
    ENOTTY: 25,
    ENXIO: 6,
    EOPNOTSUPP: 102,
    EOVERFLOW: 84,
    EPERM: 1,
    EPIPE: 32,
    EPROTO: 100,
    EPROTONOSUPPORT: 43,
    EPROTOTYPE: 41,
    ERANGE: 34,
    EROFS: 30,
    ESPIPE: 29,
    ESRCH: 3,
    ESTALE: 70,
    ETIME: 101,
    ETIMEDOUT: 60,
    ETXTBSY: 26,
    EWOULDBLOCK: 35,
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
    SIGBUS: 10,
    SIGFPE: 8,
    SIGKILL: 9,
    SIGUSR1: 30,
    SIGSEGV: 11,
    SIGUSR2: 31,
    SIGPIPE: 13,
    SIGALRM: 14,
    SIGTERM: 15,
    SIGCHLD: 20,
    SIGCONT: 19,
    SIGSTOP: 17,
    SIGTSTP: 18,
    SIGTTIN: 21,
    SIGTTOU: 22,
    SIGURG: 16,
    SIGXCPU: 24,
    SIGXFSZ: 25,
    SIGVTALRM: 26,
    SIGPROF: 27,
    SIGWINCH: 28,
    SIGIO: 23,
    SIGINFO: 29,
    SIGSYS: 12,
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
