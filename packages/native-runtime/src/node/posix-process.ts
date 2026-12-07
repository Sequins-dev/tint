import {
  isatty,
  tcgetattr,
  tcsetattr,
  cfmakeraw,
  ioctl$winsize,
  winsize,
  TINT_TERMIOS_SIZE,
  TCSANOW,
  TIOCGWINSZ,
  TINT_ACTIONS_SIZE,
  TintPointerSlot,
  pipe,
  socketpair,
  setsockopt,
  send,
  TINT_NOSIGPIPE,
  TINT_NOSIGNAL,
  AF_UNIX,
  SOCK_STREAM,
  SOL_SOCKET,
  EPIPE,
  poll,
  pollfd,
  waitpid,
  kill,
  posix_spawnp,
  posix_spawn_file_actions_init,
  posix_spawn_file_actions_destroy,
  posix_spawn_file_actions_addclose,
  posix_spawn_file_actions_adddup2,
  posix_spawn_file_actions_addchdir_np,
  fcntl$get,
  fcntl$set,
  F_GETFL,
  F_SETFL,
  F_GETFD,
  F_SETFD,
  FD_CLOEXEC,
  WNOHANG,
  POLLIN,
  POLLOUT,
} from "tint:c/posix-process";
import { open, O_RDWR, O_NONBLOCK } from "tint:c/posix-fs";
import { close } from "tint:c/libsystem";
import { dlsym, TARGET_AAPCS64 } from "tint:c/dl";
import { address, allocate, release } from "tint:ffi";
import {
  closeLibrary,
  cStringAt,
  findSymbol,
  foreignFunction,
  invoke,
  openProgram,
  resultNumber,
  setNumber,
  viewAt,
  type ForeignFunction,
  type ForeignType,
  type LibraryHandle,
} from "tint:ffi/unsafe";
import { bytes as byteView } from "./fs-syscalls.ts";

export function isDarwinTarget(): boolean {
  return TARGET_AAPCS64 === 0;
}

export function terminal(fd: number): boolean {
  return isatty(fd) === 1;
}
export function terminalState(
  fd: number,
  value: unknown,
  set: boolean,
): number {
  return set
    ? tcsetattr(fd, TCSANOW, byteView(value))
    : tcgetattr(fd, byteView(value));
}
export function terminalSize(): number {
  return TINT_TERMIOS_SIZE;
}
export function terminalRaw(fd: number, value: unknown): number {
  cfmakeraw(byteView(value));
  return tcsetattr(fd, TCSANOW, byteView(value));
}
export function terminalWindow(fd: number, value: unknown): number {
  const bytes = byteView(value);
  const storage = new Uint8Array(winsize.size);
  const status = ioctl$winsize(fd, TIOCGWINSZ, storage);
  if (status >= 0) {
    const result = winsize.view(storage);
    const output = new DataView(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    );
    output.setUint32(0, result.ws_col, true);
    output.setUint32(4, result.ws_row, true);
  }
  return status;
}

export function processSignal(name: string): number {
  const darwin = isDarwinTarget();
  switch (name) {
    case "SIGHUP":
      return 1;
    case "SIGINT":
      return 2;
    case "SIGQUIT":
      return 3;
    case "SIGILL":
      return 4;
    case "SIGTRAP":
      return 5;
    case "SIGABRT":
    case "SIGIOT":
      return 6;
    case "SIGBUS":
      return darwin ? 10 : 7;
    case "SIGFPE":
      return 8;
    case "SIGKILL":
      return 9;
    case "SIGUSR1":
      return darwin ? 30 : 10;
    case "SIGSEGV":
      return 11;
    case "SIGUSR2":
      return darwin ? 31 : 12;
    case "SIGPIPE":
      return 13;
    case "SIGALRM":
      return 14;
    case "SIGTERM":
      return 15;
    case "SIGSTKFLT":
      return darwin ? -1 : 16;
    case "SIGCHLD":
      return darwin ? 20 : 17;
    case "SIGCONT":
      return darwin ? 19 : 18;
    case "SIGSTOP":
      return darwin ? 17 : 19;
    case "SIGTSTP":
      return darwin ? 18 : 20;
    case "SIGTTIN":
      return 21;
    case "SIGTTOU":
      return 22;
    case "SIGURG":
      return darwin ? 16 : 23;
    case "SIGXCPU":
      return 24;
    case "SIGXFSZ":
      return 25;
    case "SIGVTALRM":
      return 26;
    case "SIGPROF":
      return 27;
    case "SIGWINCH":
      return 28;
    case "SIGIO":
      return darwin ? 23 : 29;
    case "SIGPOLL":
      return darwin ? -1 : 29;
    case "SIGINFO":
      return darwin ? 29 : -1;
    case "SIGPWR":
      return darwin ? -1 : 30;
    case "SIGSYS":
      return darwin ? 12 : 31;
    case "SIGUNUSED":
      return darwin ? -1 : 31;
  }
  return -1;
}

export function processSignalName(signal: number): string {
  const darwin = isDarwinTarget();
  switch (signal) {
    case 1:
      return "SIGHUP";
    case 2:
      return "SIGINT";
    case 3:
      return "SIGQUIT";
    case 4:
      return "SIGILL";
    case 5:
      return "SIGTRAP";
    case 6:
      return "SIGABRT";
    case 7:
      return darwin ? "" : "SIGBUS";
    case 8:
      return "SIGFPE";
    case 9:
      return "SIGKILL";
    case 10:
      return darwin ? "SIGBUS" : "SIGUSR1";
    case 11:
      return "SIGSEGV";
    case 12:
      return darwin ? "SIGSYS" : "SIGUSR2";
    case 13:
      return "SIGPIPE";
    case 14:
      return "SIGALRM";
    case 15:
      return "SIGTERM";
    case 16:
      return darwin ? "SIGURG" : "SIGSTKFLT";
    case 17:
      return darwin ? "SIGSTOP" : "SIGCHLD";
    case 18:
      return darwin ? "SIGTSTP" : "SIGCONT";
    case 19:
      return darwin ? "SIGCONT" : "SIGSTOP";
    case 20:
      return darwin ? "SIGCHLD" : "SIGTSTP";
    case 21:
      return "SIGTTIN";
    case 22:
      return "SIGTTOU";
    case 23:
      return darwin ? "SIGIO" : "SIGURG";
    case 24:
      return "SIGXCPU";
    case 25:
      return "SIGXFSZ";
    case 26:
      return "SIGVTALRM";
    case 27:
      return "SIGPROF";
    case 28:
      return "SIGWINCH";
    case 29:
      return darwin ? "SIGINFO" : "SIGIO";
    case 30:
      return darwin ? "SIGUSR1" : "SIGPWR";
    case 31:
      return darwin ? "SIGUSR2" : "SIGSYS";
  }
  return "";
}

export function signalProcess(pid: number, signal: number): number {
  return kill(pid, signal);
}
export function pipeWrite(descriptor: number, value: unknown): number {
  const bytes = byteView(value);
  return send(descriptor, bytes, bytes.length, TINT_NOSIGNAL);
}
export function pipeFailure(): number {
  return -EPIPE;
}
export function waitProcess(
  pid: number,
  value: unknown,
  nonblocking: boolean,
): number {
  return waitpid(pid, byteView(value), nonblocking ? WNOHANG : 0);
}
export function pollProcess(
  descriptor: number,
  writing: boolean,
  timeout: number,
): number {
  const data = new Uint8Array(pollfd.size);
  const entry = pollfd.view(data);
  entry.fd = descriptor;
  entry.events = writing ? POLLOUT : POLLIN;
  return poll(data, 1, timeout);
}
export function pollBufferSize(): number {
  return pollfd.size * 3;
}
export function pollProcessSet(
  buffer: unknown,
  writer: number,
  out: number,
  err: number,
  timeout: number,
): number {
  const bytes = byteView(buffer);
  const step = pollfd.size;
  let count = 0;
  if (writer >= 0) {
    const entry = pollfd.view(bytes.subarray(count * step, (count + 1) * step));
    entry.fd = writer;
    entry.events = POLLOUT;
    entry.revents = 0;
    count++;
  }
  if (out >= 0) {
    const entry = pollfd.view(bytes.subarray(count * step, (count + 1) * step));
    entry.fd = out;
    entry.events = POLLIN;
    entry.revents = 0;
    count++;
  }
  if (err >= 0) {
    const entry = pollfd.view(bytes.subarray(count * step, (count + 1) * step));
    entry.fd = err;
    entry.events = POLLIN;
    entry.revents = 0;
    count++;
  }
  if (count === 0) return 0;
  return poll(bytes, count, timeout);
}
export function pollProcessExtra(
  writer: number,
  readerList: string,
  timeout: number,
): number {
  const active: number[] = [];
  if (readerList.length > 0) {
    for (const part of readerList.split(",")) {
      const fd = Number(part);
      if (fd >= 0) active.push(fd);
    }
  }
  const total = (writer >= 0 ? 1 : 0) + active.length;
  if (total === 0) return 0;
  const step = pollfd.size;
  const bytes = new Uint8Array(step * total);
  let count = 0;
  if (writer >= 0) {
    const entry = pollfd.view(bytes.subarray(0, step));
    entry.fd = writer;
    entry.events = POLLOUT;
    entry.revents = 0;
    count++;
  }
  for (let i = 0; i < active.length; i++) {
    const fd = active[i];
    if (fd === undefined) break;
    const entry = pollfd.view(bytes.subarray(count * step, (count + 1) * step));
    entry.fd = fd;
    entry.events = POLLIN;
    entry.revents = 0;
    count++;
  }
  return poll(bytes, count, timeout);
}
function vector(encoded: string): Uint8Array {
  const strings = encoded.split("\0");
  const text = new TextEncoder();
  const values = strings.map((item) => text.encode(item));
  const size = (values.length + 1) * TintPointerSlot.size;
  const storage = allocate(
    size + values.reduce((count, item) => count + item.length + 1, 0),
  );
  storage.fill(0);
  const base = address(storage);
  let cursor = size;
  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    if (value === undefined) break;
    viewAt(TintPointerSlot, base + index * TintPointerSlot.size).value =
      base + cursor;
    storage.set(value, cursor);
    cursor += value.length + 1;
  }
  return storage;
}
function inheritedEnvironment(): number {
  const darwin = isDarwinTarget();
  const symbol = dlsym(
    { low: darwin ? 4294967294 : 0, high: darwin ? 4294967295 : 0 },
    "environ",
  );
  const slot = symbol.low + symbol.high * 4294967296;
  return slot === 0 ? 0 : viewAt(TintPointerSlot, slot).value;
}

interface SpawnAttrBindings {
  readonly library: LibraryHandle;
  readonly init: ForeignFunction;
  readonly destroy: ForeignFunction;
  readonly setflags: ForeignFunction;
  readonly setpgroup: ForeignFunction;
}

function bindSpawnAttr(
  library: LibraryHandle,
  name: string,
  parameters: readonly ForeignType[],
): ForeignFunction {
  return foreignFunction(findSymbol(library, name), {
    parameters,
    result: { kind: "scalar", scalar: "i32" },
    fixedParameters: parameters.length,
    callClass: "leaf",
    errno: "none",
  });
}

function openSpawnAttrBindings(): SpawnAttrBindings {
  const library = openProgram();
  const pointerType: ForeignType = {
    kind: "pointer",
    pointee: { kind: "void" },
  };
  const i32Type: ForeignType = { kind: "scalar", scalar: "i32" };
  const i16Type: ForeignType = { kind: "scalar", scalar: "i16" };
  return {
    library,
    init: bindSpawnAttr(library, "posix_spawnattr_init", [pointerType]),
    destroy: bindSpawnAttr(library, "posix_spawnattr_destroy", [pointerType]),
    setflags: bindSpawnAttr(library, "posix_spawnattr_setflags", [
      pointerType,
      i16Type,
    ]),
    setpgroup: bindSpawnAttr(library, "posix_spawnattr_setpgroup", [
      pointerType,
      i32Type,
    ]),
  };
}

/** Return the process environment encoded as NUL-separated `KEY=VALUE` lines. */
export function readEnvironmentText(): string {
  const envp = inheritedEnvironment();
  if (envp === 0) return "";
  let out = "";
  for (let offset = 0; ; offset += TintPointerSlot.size) {
    const entryAddress = viewAt(TintPointerSlot, envp + offset).value;
    if (entryAddress === 0) break;
    if (out.length > 0) out += "\0";
    out += cStringAt(entryAddress);
  }
  return out;
}

/** Return errno or the pid and the parent's standard descriptors. */
export function launchProcess(
  command: string,
  argumentText: string,
  envText: string,
  inheritEnv: boolean,
  cwd: string,
  descriptors: string,
  detached: boolean,
): string {
  const actions = new Uint8Array(TINT_ACTIONS_SIZE);
  const initialized = posix_spawn_file_actions_init(actions);
  if (initialized !== 0) return String(-initialized);
  const options = descriptors.split(",");
  const count = options.length;
  const readers: number[] = [];
  const sources: number[] = [];
  for (let i = 0; i < count; i++) {
    readers.push(-1);
    sources.push(-1);
  }
  const childFds: number[] = [];
  const parentFds: number[] = [];
  const closeInChild: number[] = [];
  const darwin = isDarwinTarget();
  const dupFdCloexec = darwin ? 67 : 1030;
  let started = false;
  let argv: Uint8Array | undefined;
  let env: Uint8Array | undefined;
  let attr: Uint8Array | undefined;
  let attrAddr = 0;
  let attrInitialized = false;
  let attrBindings: SpawnAttrBindings | undefined;
  try {
    // Pass 1: create pipes, socketpairs, and /dev/null descriptors.
    for (let index = 0; index < count; index++) {
      const kind = Number(options[index] ?? "-1");
      let descriptor = kind;
      if (kind === -1) {
        const ends = new Uint8Array(8);
        const status =
          index === 0 ? socketpair(AF_UNIX, SOCK_STREAM, 0, ends) : pipe(ends);
        if (status < 0) return String(status);
        const view = new DataView(ends.buffer);
        const reading = view.getInt32(0, true);
        const writing = view.getInt32(4, true);
        descriptor = index === 0 ? reading : writing;
        const parent = index === 0 ? writing : reading;
        childFds.push(descriptor);
        parentFds.push(parent);
        readers[index] = parent;
        if (parent >= count) {
          const cloexec = fcntl$set(parent, F_SETFD, FD_CLOEXEC);
          if (cloexec < 0) return String(cloexec);
        }
        if (descriptor >= count) {
          const cloexec = fcntl$set(descriptor, F_SETFD, FD_CLOEXEC);
          if (cloexec < 0) return String(cloexec);
          closeInChild.push(descriptor);
        }
        if (index === 0 && TINT_NOSIGPIPE !== 0) {
          const enabled = new Uint8Array(4);
          enabled[0] = 1;
          const configured = setsockopt(
            parent,
            SOL_SOCKET,
            TINT_NOSIGPIPE,
            enabled,
            enabled.length,
          );
          if (configured < 0) return String(configured);
        }
        if (parent >= count) closeInChild.push(parent);
        const flags = fcntl$get(parent, F_GETFL);
        if (flags < 0) return String(flags);
        const set = fcntl$set(parent, F_SETFL, flags | O_NONBLOCK);
        if (set < 0) return String(set);
      } else if (kind === -2) {
        descriptor = open(new TextEncoder().encode("/dev/null\0"), O_RDWR, 0);
        if (descriptor < 0) return String(descriptor);
        childFds.push(descriptor);
        if (descriptor >= count) {
          const cloexec = fcntl$set(descriptor, F_SETFD, FD_CLOEXEC);
          if (cloexec < 0) return String(cloexec);
          closeInChild.push(descriptor);
        }
      }
      sources[index] = descriptor;
    }
    // Pass 2: duplicate any source fd < count that would be clobbered or has
    // FD_CLOEXEC set when self-mapped, moving it to a temporary fd >= count.
    for (let index = 0; index < count; index++) {
      const descriptor = sources[index] ?? -1;
      if (descriptor < 0 || descriptor >= count) continue;
      let needsDup = descriptor !== index;
      if (!needsDup) {
        const fdFlags = fcntl$get(descriptor, F_GETFD);
        if (fdFlags >= 0 && (fdFlags & FD_CLOEXEC) !== 0) needsDup = true;
      }
      if (needsDup) {
        const tmp = fcntl$set(descriptor, dupFdCloexec, count);
        if (tmp < 0) return String(tmp);
        childFds.push(tmp);
        closeInChild.push(tmp);
        sources[index] = tmp;
      }
    }
    // Pass 3: emit non-clobbering dup2 actions for every target fd 0..count-1.
    for (let index = 0; index < count; index++) {
      const descriptor = sources[index] ?? -1;
      if (descriptor !== index) {
        const status = posix_spawn_file_actions_adddup2(
          actions,
          descriptor,
          index,
        );
        if (status !== 0) return String(-status);
      }
    }
    // Pass 4: close temporary and pipe descriptors >= count in the child.
    const closedSet = new Set<number>();
    for (let i = 0; i < closeInChild.length; i++) {
      const fd = closeInChild[i];
      if (fd === undefined || fd < count || closedSet.has(fd)) continue;
      closedSet.add(fd);
      const status = posix_spawn_file_actions_addclose(actions, fd);
      if (status !== 0) return String(-status);
    }
    if (cwd !== "") {
      const status = posix_spawn_file_actions_addchdir_np(actions, cwd);
      if (status !== 0) return String(-status);
    }
    if (detached) {
      attrBindings = openSpawnAttrBindings();
      attr = allocate(darwin ? 8 : 512);
      attr.fill(0);
      attrAddr = address(attr);
      setNumber(attrBindings.init, 0, attrAddr);
      invoke(attrBindings.init);
      const attrInitStatus = resultNumber(attrBindings.init);
      if (attrInitStatus !== 0) return String(-attrInitStatus);
      attrInitialized = true;
      const setsidFlag = darwin ? 0x400 : 0x80;
      setNumber(attrBindings.setflags, 0, attrAddr);
      setNumber(attrBindings.setflags, 1, setsidFlag);
      invoke(attrBindings.setflags);
      const flagsStatus = resultNumber(attrBindings.setflags);
      if (flagsStatus !== 0) {
        setNumber(attrBindings.setflags, 0, attrAddr);
        setNumber(attrBindings.setflags, 1, 0x2);
        invoke(attrBindings.setflags);
        const pgFlagStatus = resultNumber(attrBindings.setflags);
        if (pgFlagStatus !== 0) return String(-pgFlagStatus);
        setNumber(attrBindings.setpgroup, 0, attrAddr);
        setNumber(attrBindings.setpgroup, 1, 0);
        invoke(attrBindings.setpgroup);
        const pgStatus = resultNumber(attrBindings.setpgroup);
        if (pgStatus !== 0) return String(-pgStatus);
      }
    }
    argv = vector(argumentText);
    if (!inheritEnv)
      env = envText === "" ? allocate(TintPointerSlot.size) : vector(envText);
    if (env !== undefined && envText === "") env.fill(0);
    const environment =
      env === undefined ? inheritedEnvironment() : address(env);
    const pid = new Uint8Array(4);
    const status = posix_spawnp(
      pid,
      command,
      actions,
      attrAddr,
      argv,
      environment,
    );
    if (status !== 0) return String(-status);
    started = true;
    return (
      String(new DataView(pid.buffer).getInt32(0, true)) +
      "," +
      readers.join(",")
    );
  } finally {
    posix_spawn_file_actions_destroy(actions);
    if (attrInitialized && attrAddr !== 0 && attrBindings !== undefined) {
      setNumber(attrBindings.destroy, 0, attrAddr);
      invoke(attrBindings.destroy);
    }
    if (attrBindings !== undefined) closeLibrary(attrBindings.library);
    if (attr !== undefined) release(attr);
    if (argv !== undefined) release(argv);
    if (env !== undefined) release(env);
    for (const fd of childFds) close(fd);
    if (!started) for (const fd of parentFds) close(fd);
  }
}
