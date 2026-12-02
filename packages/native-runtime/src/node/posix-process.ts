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
  F_SETFD,
  FD_CLOEXEC,
  WNOHANG,
  POLLIN,
  POLLOUT,
  SIGTERM,
  SIGKILL,
  SIGINT,
  SIGHUP,
  SIGSTOP,
  SIGCONT,
} from "tint:c/posix-process";
import { open, O_RDWR, O_NONBLOCK } from "tint:c/posix-fs";
import { close } from "tint:c/libsystem";
import { dlsym, TARGET_AAPCS64 } from "tint:c/dl";
import { address, allocate, release } from "tint:ffi";
import { cStringAt, viewAt } from "tint:ffi/unsafe";
import { bytes as byteView } from "./fs-syscalls.ts";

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
  switch (name) {
    case "SIGTERM":
      return SIGTERM;
    case "SIGKILL":
      return SIGKILL;
    case "SIGINT":
      return SIGINT;
    case "SIGHUP":
      return SIGHUP;
    case "SIGSTOP":
      return SIGSTOP;
    case "SIGCONT":
      return SIGCONT;
  }
  return -1;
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
  const darwin = TARGET_AAPCS64 === 0;
  const symbol = dlsym(
    { low: darwin ? 4294967294 : 0, high: darwin ? 4294967295 : 0 },
    "environ",
  );
  const slot = symbol.low + symbol.high * 4294967296;
  return slot === 0 ? 0 : viewAt(TintPointerSlot, slot).value;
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
): string {
  const actions = new Uint8Array(TINT_ACTIONS_SIZE);
  const initialized = posix_spawn_file_actions_init(actions);
  if (initialized !== 0) return String(-initialized);
  const readers = [-1, -1, -1];
  const childFds: number[] = [];
  const parentFds: number[] = [];
  let started = false;
  let argv: Uint8Array | undefined;
  let env: Uint8Array | undefined;
  try {
    const options = descriptors.split(",");
    for (let index = 0; index < 3; index++) {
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
        if (parent > 2) {
          const status = fcntl$set(parent, F_SETFD, FD_CLOEXEC);
          if (status < 0) return String(status);
        }
        if (descriptor > 2) {
          const status = fcntl$set(descriptor, F_SETFD, FD_CLOEXEC);
          if (status < 0) return String(status);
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
        const attempt = posix_spawn_file_actions_addclose(actions, parent);
        if (attempt !== 0) return String(-attempt);
        const flags = fcntl$get(parent, F_GETFL);
        if (flags < 0) return String(flags);
        const set = fcntl$set(parent, F_SETFL, flags | O_NONBLOCK);
        if (set < 0) return String(set);
      } else if (kind === -2) {
        descriptor = open(new TextEncoder().encode("/dev/null\0"), O_RDWR, 0);
        if (descriptor < 0) return String(descriptor);
        childFds.push(descriptor);
      }
      if (descriptor !== index) {
        const status = posix_spawn_file_actions_adddup2(
          actions,
          descriptor,
          index,
        );
        if (status !== 0) return String(-status);
      }
      if (kind < 0 && descriptor > 2) {
        const status = posix_spawn_file_actions_addclose(actions, descriptor);
        if (status !== 0) return String(-status);
      }
    }
    if (cwd !== "") {
      const status = posix_spawn_file_actions_addchdir_np(actions, cwd);
      if (status !== 0) return String(-status);
    }
    argv = vector(argumentText);
    if (!inheritEnv)
      env = envText === "" ? allocate(TintPointerSlot.size) : vector(envText);
    if (env !== undefined && envText === "") env.fill(0);
    const environment =
      env === undefined ? inheritedEnvironment() : address(env);
    const pid = new Uint8Array(4);
    const status = posix_spawnp(pid, command, actions, 0, argv, environment);
    if (status !== 0) return String(-status);
    started = true;
    return (
      String(new DataView(pid.buffer).getInt32(0, true)) +
      "," +
      readers.join(",")
    );
  } finally {
    posix_spawn_file_actions_destroy(actions);
    if (argv !== undefined) release(argv);
    if (env !== undefined) release(env);
    for (const fd of childFds) close(fd);
    if (!started) for (const fd of parentFds) close(fd);
  }
}
