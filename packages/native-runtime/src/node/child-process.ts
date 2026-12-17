import { Buffer } from "node:buffer";
import { fileURLToPath } from "./url.ts";
import {
  abortError,
  codedError,
  invalidArgument,
  invalidProperty,
  outOfRange,
} from "./coded-errors.ts";
import { EventEmitter, addAbortListener } from "./events.ts";
import { channel, tracingChannel } from "./diagnostics-channel.ts";

const onChildProcess = channel("child_process");
const childProcessSpawnTrace = tracingChannel("child_process.spawn");
import { c, call, constants, pathArgument, systemError } from "./fs-common.ts";
import {
  executablePath,
  isDarwinTarget,
  launchProcess,
  pipeWrite,
  pipeFailure,
  pollBufferSize,
  pollProcess,
  pollProcessExtra,
  pollProcessSet,
  processSignal,
  processSignalName,
  signalProcess,
  waitProcess,
} from "./posix-process.ts";
import {
  failed,
  hangup,
  peerEOF,
  readReady,
  watch,
  watchProcessExit,
  writeReady,
  type Watch,
} from "./net-readiness.ts";
import { schedulingFunction } from "./scheduling.ts";
import { Readable, Writable, type Completion } from "./stream.ts";

function nextTurn(callback: () => void): void {
  const schedule = schedulingFunction("setImmediate");
  if (typeof schedule === "function") schedule(callback);
  else setTimeout(callback, 0);
}

export interface StdioStream {
  readonly fd: number;
}
type Stdio =
  | "pipe"
  | "ignore"
  | "inherit"
  | "ipc"
  | number
  | StdioStream
  | null
  | undefined;
export interface SpawnOptions {
  cwd?: string | URL;
  env?: Readonly<Record<string, unknown>>;
  argv0?: string;
  stdio?: Stdio | readonly Stdio[];
  detached?: boolean;
  uid?: number;
  gid?: number;
  serialization?: "json" | "advanced";
  windowsVerbatimArguments?: boolean;
  windowsHide?: boolean;
  input?: string | ArrayBufferView;
  encoding?: string;
  timeout?: number;
  maxBuffer?: number;
  killSignal?: number | string;
  shell?: boolean | string;
  signal?: AbortSignal;
}
interface Request {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: SpawnOptions;
  readonly program: string;
  readonly argv0: string;
  readonly arguments: readonly string[];
}

function unknownSignal(signal: unknown): TypeError {
  return Object.assign(new TypeError("Unknown signal: " + String(signal)), {
    code: "ERR_UNKNOWN_SIGNAL",
  });
}

function invalidArgValue(
  name: string,
  value: unknown,
  reason?: string,
): TypeError {
  const text =
    reason !== undefined
      ? "The property '" + name + "' " + reason + ". Received " + String(value)
      : "The argument '" + name + "' is invalid. Received " + String(value);
  return codedError(new TypeError(text), "ERR_INVALID_ARG_VALUE");
}

function featureUnavailable(message: string): Error {
  return Object.assign(new Error(message), {
    code: "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM",
  });
}

function request(
  command: string,
  args?: string[] | SpawnOptions,
  options?: SpawnOptions,
  shell = false,
): Request {
  if (typeof command !== "string" || command === "" || command.includes("\0"))
    throw invalidArgument(
      "file",
      "a nonempty string without null bytes",
      command,
    );
  const argv: readonly string[] = Array.isArray(args) ? args : [];
  const config: SpawnOptions =
    Array.isArray(args) || args === undefined
      ? (options ?? {})
      : Object.assign({}, args);
  for (const arg of argv)
    if (typeof arg !== "string" || arg.includes("\0"))
      throw invalidArgument("args", "strings without null bytes", arg);
  if (config.argv0 !== undefined) {
    if (typeof config.argv0 !== "string")
      throw invalidProperty("options.argv0", "of type string", config.argv0);
    if (config.argv0.includes("\0"))
      throw invalidArgValue(
        "options.argv0",
        config.argv0,
        "must be a string without null bytes",
      );
  }
  if (config.detached !== undefined && typeof config.detached !== "boolean")
    throw invalidProperty(
      "options.detached",
      "of type boolean",
      config.detached,
    );
  if (
    config.windowsHide !== undefined &&
    typeof config.windowsHide !== "boolean"
  )
    throw invalidProperty(
      "options.windowsHide",
      "of type boolean",
      config.windowsHide,
    );
  if (
    config.windowsVerbatimArguments !== undefined &&
    typeof config.windowsVerbatimArguments !== "boolean"
  )
    throw invalidProperty(
      "options.windowsVerbatimArguments",
      "of type boolean",
      config.windowsVerbatimArguments,
    );
  if (config.uid !== undefined) {
    if (typeof config.uid !== "number")
      throw invalidProperty("options.uid", "of type number", config.uid);
    if (!Number.isInteger(config.uid))
      throw outOfRange("options.uid", "an integer", config.uid);
    throw featureUnavailable(
      "The uid option is not supported on this platform",
    );
  }
  if (config.gid !== undefined) {
    if (typeof config.gid !== "number")
      throw invalidProperty("options.gid", "of type number", config.gid);
    if (!Number.isInteger(config.gid))
      throw outOfRange("options.gid", "an integer", config.gid);
    throw featureUnavailable(
      "The gid option is not supported on this platform",
    );
  }
  const selected = config.shell ?? shell;
  if (!selected)
    return {
      command,
      args: argv,
      options: config,
      program: command,
      argv0: config.argv0 ?? command,
      arguments: argv,
    };
  const shellProgram = typeof selected === "string" ? selected : "/bin/sh";
  return {
    command,
    args: argv,
    options: config,
    program: shellProgram,
    argv0: config.argv0 ?? shellProgram,
    arguments: ["-c", [command, ...argv].join(" ")],
  };
}

function stdioEntry(value: unknown, index: number): number {
  if (value === null || value === undefined || value === "pipe") return -1;
  if (value === "ignore") return -2;
  if (value === "inherit") return index;
  if (value === "ipc") return -1;
  if (typeof value === "number") {
    if (Number.isInteger(value) && value >= 0) return value;
    throw invalidArgument(
      "stdio",
      "pipe, inherit, ignore, a stream, or a descriptor",
      value,
    );
  }
  if (typeof value === "object") {
    if ("fd" in value) {
      const descriptor = value.fd;
      if (
        typeof descriptor === "number" &&
        Number.isInteger(descriptor) &&
        descriptor >= 0
      )
        return descriptor;
    }
    throw invalidArgValue("stdio", value);
  }
  throw invalidArgument(
    "stdio",
    "pipe, inherit, ignore, a stream, or a descriptor",
    value,
  );
}

function normalizeStdio(selected: unknown): number[] {
  if (selected === undefined || selected === null) return [-1, -1, -1];
  if (typeof selected === "string") {
    if (selected === "pipe") return [-1, -1, -1];
    if (selected === "ignore") return [-2, -2, -2];
    if (selected === "inherit") return [0, 1, 2];
    throw invalidArgValue("stdio", selected);
  }
  if (Array.isArray(selected)) {
    const count = Math.max(3, selected.length);
    const result: number[] = [];
    for (let index = 0; index < count; index++)
      result.push(stdioEntry(selected[index], index));
    return result;
  }
  throw invalidArgValue("stdio", selected);
}

function resolveExecutableInPath(
  program: string,
  searchPath: string,
  cwd: string | undefined,
): { readonly path: string; readonly error: number } {
  const dirs = searchPath.split(":");
  const statBuf = new Uint8Array(c("TINT_STAT_SIZEOF"));
  const statView = new DataView(statBuf.buffer);
  const modeOffset = c("TINT_STAT_MODE");
  const modeWidth = c("TINT_STAT_MODE_WIDTH");
  let lastErrno = -c("ENOENT");
  for (let i = 0; i < dirs.length; i++) {
    const rawDir = dirs[i];
    if (rawDir === undefined) continue;
    let dir = rawDir === "" ? "." : rawDir;
    if (!dir.startsWith("/") && cwd !== undefined && cwd !== "") {
      dir = cwd.endsWith("/") ? cwd + dir : cwd + "/" + dir;
    }
    const candidate = dir.endsWith("/") ? dir + program : dir + "/" + program;
    const pathBytes = pathArgument(candidate).bytes;
    const st = call("stat", pathBytes, statBuf);
    if (st === 0) {
      const mode =
        modeWidth === 2
          ? statView.getUint16(modeOffset, true)
          : modeWidth === 4
            ? statView.getUint32(modeOffset, true)
            : Number(statView.getBigUint64(modeOffset, true));
      if ((mode & constants.S_IFMT) !== constants.S_IFDIR) {
        if (call("access", pathBytes, constants.X_OK) === 0)
          return { path: candidate, error: 0 };
      }
      lastErrno = -c("EACCES");
    } else if (st === -c("EACCES")) {
      lastErrno = -c("EACCES");
    }
  }
  return { path: "", error: lastErrno };
}

function start(task: Request, fds: readonly number[]): number[] {
  const env = task.options.env;
  const inheritEnv = env === undefined || env === null;
  const values: string[] = [];
  let customPath: string | undefined;
  if (!inheritEnv && typeof env === "object") {
    for (const key in env) {
      const raw = env[key];
      if (raw !== undefined) {
        const text = String(raw);
        if (key.includes("\0"))
          throw invalidArgValue(
            "options.env['" + key + "']",
            key,
            "must be a string without null bytes",
          );
        if (text.includes("\0"))
          throw invalidArgValue(
            "options.env['" + key + "']",
            text,
            "must be a string without null bytes",
          );
        values.push(key + "=" + text);
        if (key === "PATH") customPath = text;
      }
    }
  }
  const cwdValue = task.options.cwd;
  const cwd = cwdValue instanceof URL ? fileURLToPath(cwdValue) : cwdValue;
  if (cwd !== undefined) {
    if (typeof cwd !== "string") throw invalidArgument("cwd", "a string", cwd);
    if (cwd.includes("\0"))
      throw invalidArgValue(
        "options.cwd",
        cwd,
        "must be a string without null bytes",
      );
  }
  let executable = task.program;
  if (!inheritEnv && !executable.includes("/")) {
    const resolved = resolveExecutableInPath(
      executable,
      customPath ?? "/usr/bin:/bin",
      cwd,
    );
    if (resolved.error < 0) return [resolved.error];
    executable = resolved.path;
  }
  return launchProcess(
    executable,
    [task.argv0, ...task.arguments].join("\0"),
    values.join("\0"),
    inheritEnv,
    cwd ?? "",
    fds.join(","),
    task.options.detached === true,
  )
    .split(",")
    .map((value) => Number(value));
}

function errnoCode(status: number): string {
  const num = -status;
  const darwin = isDarwinTarget();
  switch (num) {
    case 1:
      return "EPERM";
    case 2:
      return "ENOENT";
    case 3:
      return "ESRCH";
    case 4:
      return "EINTR";
    case 5:
      return "EIO";
    case 6:
      return "ENXIO";
    case 7:
      return "E2BIG";
    case 8:
      return "ENOEXEC";
    case 9:
      return "EBADF";
    case 12:
      return "ENOMEM";
    case 13:
      return "EACCES";
    case 14:
      return "EFAULT";
    case 16:
      return "EBUSY";
    case 17:
      return "EEXIST";
    case 18:
      return "EXDEV";
    case 19:
      return "ENODEV";
    case 20:
      return "ENOTDIR";
    case 21:
      return "EISDIR";
    case 22:
      return "EINVAL";
    case 23:
      return "ENFILE";
    case 24:
      return "EMFILE";
    case 26:
      return "ETXTBSY";
    case 32:
      return "EPIPE";
    default:
      if (num === (darwin ? 35 : 11)) return "EAGAIN";
      if (num === (darwin ? 63 : 36)) return "ENAMETOOLONG";
      if (num === (darwin ? 62 : 40)) return "ELOOP";
      if (num === (darwin ? 78 : 38)) return "ENOSYS";
      if (num === (darwin ? 60 : 110)) return "ETIMEDOUT";
      if (num === (darwin ? 55 : 105)) return "ENOBUFS";
      return systemError(status, "spawn").code;
  }
}

function errnoForCode(code: "ETIMEDOUT" | "ENOBUFS"): number {
  const darwin = isDarwinTarget();
  if (code === "ETIMEDOUT") return darwin ? -60 : -110;
  return darwin ? -55 : -105;
}

function failure(
  task: Request,
  status: number,
  name: "spawn" | "spawnSync" | "waitpid" = "spawn",
): Error {
  const code = errnoCode(status);
  const syscall = name === "waitpid" ? "waitpid" : name + " " + task.program;
  return Object.assign(new Error(syscall + " " + code), {
    errno: status,
    code,
    syscall,
    path: task.program,
    spawnargs: [...task.arguments],
  });
}

function spawnCodeFailure(
  task: Request,
  code: "ETIMEDOUT" | "ENOBUFS",
  name: "spawn" | "spawnSync" = "spawnSync",
): Error {
  const errno = errnoForCode(code);
  const syscall = name + " " + task.program;
  return Object.assign(new Error(syscall + " " + code), {
    errno,
    code,
    syscall,
    path: task.program,
    spawnargs: [...task.arguments],
  });
}

function signum(signal: unknown, allowZero = false): number {
  if (signal === undefined) return processSignal("SIGTERM");
  if (typeof signal === "number") {
    if (allowZero && signal === 0) return 0;
    if (
      Number.isInteger(signal) &&
      signal > 0 &&
      processSignalName(signal) !== ""
    )
      return signal;
    throw unknownSignal(signal);
  }
  if (typeof signal === "string") {
    const result = processSignal(signal.toUpperCase());
    if (result > 0) return result;
    throw unknownSignal(signal);
  }
  throw unknownSignal(signal);
}

function killSignalOption(signal: unknown): number {
  if (signal === undefined || signal === null) return processSignal("SIGTERM");
  if (typeof signal !== "string" && typeof signal !== "number")
    throw invalidProperty(
      "options.killSignal",
      "one of type string or number",
      signal,
    );
  return signum(signal, false);
}

function signalName(signal: number): string {
  const name = processSignalName(signal);
  return name !== "" ? name : "SIG" + String(signal);
}
function readStatus(data: Uint8Array): {
  code: number | null;
  signal: string | null;
} {
  const value = new DataView(data.buffer).getInt32(0, true);
  const signal = value & 127;
  return {
    code: signal === 0 ? (value >>> 8) & 255 : null,
    signal: signal === 0 ? null : signalName(signal),
  };
}
function pipeError(status: number): Error {
  const error = systemError(status, "write");
  if (status === pipeFailure())
    return Object.assign(error, { code: "EPIPE", message: "write EPIPE" });
  return error;
}
function exception(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
function wouldBlock(result: number): boolean {
  return result === -c("EAGAIN") || result === -c("EINTR");
}
function closeFd(fd: number): void {
  if (fd >= 0) call("close", fd);
}
function writeAllFd(fd: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.length) {
    const count = call("write", fd, bytes.subarray(offset), -1);
    if (count > 0) {
      offset += count;
    } else if (count === -c("EINTR")) {
      continue;
    } else if (count === -c("EAGAIN")) {
      pollProcess(fd, true, 50);
    } else {
      break;
    }
  }
}
function encode(bytes: Buffer, encoding: string | undefined): Buffer | string {
  return encoding === undefined || encoding === "buffer"
    ? bytes
    : bytes.toString(encoding);
}
function inputBytes(input: SpawnOptions["input"]): Uint8Array {
  if (input === undefined) return new Uint8Array(0);
  if (typeof input === "string") return Buffer.from(input);
  if (!ArrayBuffer.isView(input))
    throw invalidArgument("input", "a string or ArrayBuffer view", input);
  return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
}
function drainSyncFd(
  fd: number,
  scratch: Uint8Array,
  chunks: Uint8Array[],
  current: number,
  limit: number,
): number {
  let total = current;
  while (true) {
    const size = call("read", fd, scratch, -1);
    if (wouldBlock(size)) return total;
    if (size <= 0) return -(total + 1);
    const kept = Math.min(size, Math.max(0, limit - total));
    if (kept > 0) chunks.push(scratch.slice(0, kept));
    total += size;
    if (total > limit) return total;
  }
}
export interface SpawnSyncResult {
  pid: number;
  status: number | null;
  signal: string | null;
  output: (Buffer | string | null)[] | null;
  stdout: Buffer | string | null | undefined;
  stderr: Buffer | string | null | undefined;
  error?: Error;
}

function synchronous(task: Request, inheritStderr = false): SpawnSyncResult {
  const input = inputBytes(task.options.input);
  const killSignal = killSignalOption(task.options.killSignal);
  const fds = normalizeStdio(task.options.stdio);
  const limit = task.options.maxBuffer ?? 1048576;
  const time = task.options.timeout ?? 0;
  const launched = start(task, fds);
  const pid = launched[0] ?? -1;
  if (pid < 0)
    return {
      pid: 0,
      output: null,
      stdout: undefined,
      stderr: undefined,
      status: null,
      signal: null,
      error: failure(task, pid, "spawnSync"),
    };
  let writer = launched[1] ?? -1;
  const readerCount = Math.max(2, fds.length - 1);
  const activeReaders: number[] = [];
  const initialReaders: number[] = [];
  const readerChunks: Uint8Array[][] = [];
  const readerSizes: number[] = [];
  for (let i = 0; i < readerCount; i++) {
    const fd = launched[i + 2] ?? -1;
    activeReaders.push(fd);
    initialReaders.push(fd);
    readerChunks.push([]);
    readerSizes.push(0);
  }
  let written = 0;
  const status = new Uint8Array(4);
  const readBuf = new Uint8Array(65536);
  const pollBuf = new Uint8Array(pollBufferSize());
  const end = Date.now() + time;
  let reaped = false;
  let error: Error | undefined;
  const hasOpenReader = (): boolean => {
    for (let i = 0; i < activeReaders.length; i++)
      if ((activeReaders[i] ?? -1) >= 0) return true;
    return false;
  };
  const exceededBuffer = (): boolean => {
    for (let i = 0; i < readerSizes.length; i++)
      if ((readerSizes[i] ?? 0) > limit) return true;
    return false;
  };
  try {
    while (!reaped || writer >= 0 || hasOpenReader()) {
      let activity = false;
      if (!reaped) {
        const ready = waitProcess(pid, status, true);
        if (ready > 0 || (ready < 0 && !wouldBlock(ready))) {
          reaped = true;
          activity = true;
        }
      }
      if (writer >= 0) {
        while (written < input.length && !reaped) {
          const count = pipeWrite(writer, input.subarray(written));
          if (count > 0) {
            written += count;
            activity = true;
          } else if (wouldBlock(count)) {
            break;
          } else {
            written = input.length;
            break;
          }
        }
        if (written >= input.length || reaped) {
          closeFd(writer);
          writer = -1;
          activity = true;
        }
      }
      for (let i = 0; i < activeReaders.length; i++) {
        const fd = activeReaders[i] ?? -1;
        if (fd < 0) continue;
        const chunks = readerChunks[i];
        const prev = readerSizes[i] ?? 0;
        if (chunks === undefined) continue;
        const count = drainSyncFd(fd, readBuf, chunks, prev, limit);
        if (count < 0) {
          readerSizes[i] = -count - 1;
          closeFd(fd);
          activeReaders[i] = -1;
          activity = true;
        } else if (count !== prev) {
          readerSizes[i] = count;
          activity = true;
        }
      }
      if (
        error === undefined &&
        ((time > 0 && Date.now() >= end && !reaped) || exceededBuffer())
      ) {
        const code = exceededBuffer() ? "ENOBUFS" : "ETIMEDOUT";
        error = spawnCodeFailure(task, code, "spawnSync");
        if (!reaped) signalProcess(pid, killSignal);
        closeFd(writer);
        writer = -1;
        for (let i = 0; i < activeReaders.length; i++) {
          closeFd(activeReaders[i] ?? -1);
          activeReaders[i] = -1;
        }
      }
      const openReader = hasOpenReader();
      if (!activity && (!reaped || writer >= 0 || openReader)) {
        if (writer >= 0 || openReader) {
          const waitMs = time > 0 ? Math.max(1, end - Date.now()) : -1;
          if (activeReaders.length === 2) {
            pollProcessSet(
              pollBuf,
              writer,
              activeReaders[0] ?? -1,
              activeReaders[1] ?? -1,
              waitMs,
            );
          } else {
            pollProcessExtra(writer, activeReaders.join(","), waitMs);
          }
        } else if (!reaped) {
          if (time === 0) {
            const waited = waitProcess(pid, status, false);
            if (waited > 0 || (waited < 0 && !wouldBlock(waited)))
              reaped = true;
          } else {
            const remaining = end - Date.now();
            if (remaining > 0) pollProcess(-1, false, Math.min(5, remaining));
          }
        }
      }
    }
  } finally {
    closeFd(writer);
    for (let i = 0; i < activeReaders.length; i++)
      closeFd(activeReaders[i] ?? -1);
    if (!reaped) {
      signalProcess(pid, processSignal("SIGKILL"));
      waitProcess(pid, status, false);
    }
  }
  const code = readStatus(status);
  const rawOutputs: (Buffer | null)[] = [];
  for (let i = 0; i < initialReaders.length; i++) {
    const fd = initialReaders[i] ?? -1;
    const chunks = readerChunks[i];
    rawOutputs.push(
      fd < 0 || chunks === undefined ? null : Buffer.concat(chunks),
    );
  }
  const rawStderr = rawOutputs[1] ?? null;
  if (inheritStderr && rawStderr !== null && rawStderr.length > 0)
    writeAllFd(2, rawStderr);
  const encodedOutputs: (Buffer | string | null)[] = [null];
  for (let i = 0; i < rawOutputs.length; i++) {
    const buf = rawOutputs[i] ?? null;
    encodedOutputs.push(
      buf === null ? null : encode(buf, task.options.encoding),
    );
  }
  const stdout = encodedOutputs[1] ?? null;
  const stderr = encodedOutputs[2] ?? null;
  return {
    pid,
    status: code.code,
    signal: code.signal,
    stdout,
    stderr,
    output: encodedOutputs,
    ...(error === undefined ? {} : { error }),
  };
}

export function spawnSync(
  command: string,
  args?: string[] | SpawnOptions,
  options?: SpawnOptions,
): SpawnSyncResult {
  return synchronous(request(command, args, options));
}
function syncOutput(task: Request): Buffer | string | null {
  const result = synchronous(task, task.options.stdio === undefined);
  if (result.error !== undefined || result.status !== 0) {
    const error =
      result.error ??
      new Error(
        "Command failed: " +
          [task.command, ...task.args].join(" ") +
          "\n" +
          String(result.stderr ?? ""),
      );
    throw Object.assign(error, result);
  }
  return result.stdout ?? null;
}
export function execFileSync(
  command: string,
  args?: string[] | SpawnOptions,
  options?: SpawnOptions,
): Buffer | string | null {
  return syncOutput(request(command, args, options));
}
export function execSync(
  command: string,
  options?: SpawnOptions,
): Buffer | string | null {
  return syncOutput(request(command, undefined, options, true));
}

class OutputPipe extends Readable<Buffer> {
  #descriptor: number;
  #watch: Watch | undefined = undefined;
  #scratch: Uint8Array | undefined = undefined;
  #readWanted = false;
  #readingStarted = false;
  #referenced = true;
  #eof = false;
  constructor(descriptor: number) {
    super();
    this.#descriptor = descriptor;
  }
  attach(descriptor: number): void {
    this.#descriptor = descriptor;
  }
  override _read(_size: number): void {
    this.#readingStarted = true;
    this.#readWanted = true;
    if (this.destroyed || this.#descriptor < 0 || this.#eof) return;
    if (this.#watch === undefined) {
      this.#watch = watch(this.#descriptor, readReady, (ready) =>
        this.#onReady(ready),
      );
      if (!this.#referenced) this.#watch.unref();
    } else {
      this.#watch.update(readReady);
    }
  }
  #onReady(_ready: number): void {
    if (this.destroyed || this.#descriptor < 0 || !this.#readWanted) return;
    let scratch = this.#scratch;
    if (scratch === undefined) {
      scratch = new Uint8Array(65536);
      this.#scratch = scratch;
    }
    for (
      let attempt = 0;
      attempt < 16 &&
      this.#readWanted &&
      !this.destroyed &&
      this.#descriptor >= 0;
      attempt++
    ) {
      const read = call("read", this.#descriptor, scratch, -1);
      if (wouldBlock(read)) break;
      if (read < 0) {
        this.destroy(systemError(read, "read"));
        return;
      }
      if (read === 0) {
        this.#eof = true;
        this.#readWanted = false;
        this.#closeWatch();
        this.push(null);
        this.read(0);
        return;
      }
      const chunk = Buffer.alloc(read);
      chunk.set(scratch.subarray(0, read));
      this.#readWanted = this.push(chunk);
    }
    if (!this.destroyed && this.#watch !== undefined)
      this.#watch.update(this.#readWanted && !this.#eof ? readReady : 0);
  }
  setReferenced(referenced: boolean): void {
    this.#referenced = referenced;
    if (referenced) this.#watch?.ref();
    else this.#watch?.unref();
  }
  drainUnconsumed(): void {
    if (!this.#readingStarted) this.resume();
  }
  #closeWatch(): void {
    const current = this.#watch;
    this.#watch = undefined;
    current?.close();
  }
  override _destroy(error: Error | null, done: Completion): void {
    this.#readWanted = false;
    this.#closeWatch();
    this.#scratch = undefined;
    closeFd(this.#descriptor);
    this.#descriptor = -1;
    done(error);
  }
}

interface PendingWrite {
  readonly bytes: Uint8Array;
  offset: number;
  readonly done: Completion;
}

class InputPipe extends Writable {
  #descriptor: number;
  #watch: Watch | undefined = undefined;
  #pending: PendingWrite | undefined = undefined;
  #referenced = true;
  constructor(descriptor: number) {
    super();
    this.#descriptor = descriptor;
  }
  attach(descriptor: number): void {
    this.#descriptor = descriptor;
  }
  override _write(
    chunk: unknown,
    _encoding: string | undefined,
    done: Completion,
  ): void {
    if (!(chunk instanceof Uint8Array)) {
      done(new TypeError("Expected bytes"));
      return;
    }
    if (this.destroyed || this.#descriptor < 0) {
      done(new Error("Child input was closed"));
      return;
    }
    this.#pending = { bytes: chunk, offset: 0, done };
    this.#flush();
  }
  #flush(): void {
    const pending = this.#pending;
    if (pending === undefined || this.destroyed || this.#descriptor < 0) return;
    while (pending.offset < pending.bytes.length) {
      const count = pipeWrite(
        this.#descriptor,
        pending.bytes.subarray(pending.offset),
      );
      if (wouldBlock(count)) {
        if (this.#watch === undefined) {
          this.#watch = watch(this.#descriptor, writeReady, (ready) => {
            if ((ready & (writeReady | hangup | failed | peerEOF)) !== 0)
              this.#flush();
          });
        } else {
          this.#watch.update(writeReady);
        }
        if (this.#referenced) this.#watch.ref();
        else this.#watch.unref();
        return;
      }
      if (count <= 0) {
        this.#pending = undefined;
        this.#watch?.update(0);
        this.#watch?.unref();
        pending.done(pipeError(count === 0 ? -c("EIO") : count));
        return;
      }
      pending.offset += count;
    }
    this.#pending = undefined;
    this.#watch?.update(0);
    this.#watch?.unref();
    pending.done();
  }
  setReferenced(referenced: boolean): void {
    this.#referenced = referenced;
    if (referenced && this.#pending !== undefined) this.#watch?.ref();
    else this.#watch?.unref();
  }
  override _destroy(error: Error | null, done: Completion): void {
    this.#pending = undefined;
    const current = this.#watch;
    this.#watch = undefined;
    current?.close();
    closeFd(this.#descriptor);
    this.#descriptor = -1;
    done(error);
  }
}

export class ChildProcess extends EventEmitter {
  pid: number | undefined;
  exitCode: number | null = null;
  signalCode: string | null = null;
  killed = false;
  connected = false;
  channel: { readonly fd: number } | undefined = undefined;
  spawnfile = "";
  spawnargs: string[] = [];
  stdin: Writable | null = null;
  stdout: Readable<Buffer> | null = null;
  stderr: Readable<Buffer> | null = null;
  stdio: (Writable | Readable<Buffer> | null)[] = [null, null, null];
  #ipcStream: OutputPipe | undefined = undefined;
  #ipcBuffer = "";
  #exitWatch: Watch | undefined = undefined;
  #fallbackTimer: TintTimerHandle | undefined = undefined;
  #timeoutTimer: TintTimerHandle | undefined = undefined;
  #referenced = true;
  #cancel: (() => void) | undefined;
  #settled = false;
  #pipes = 0;
  #closed = false;
  constructor(task?: Request) {
    super();
    if (task === undefined) return;
    const signal = task.options.signal;
    if (signal !== undefined && !(signal instanceof AbortSignal))
      throw invalidArgument("options.signal", "an AbortSignal", signal);
    const timeout = task.options.timeout ?? 0;
    const killSignal = killSignalOption(task.options.killSignal);
    const fds = normalizeStdio(task.options.stdio);
    const ipcIndex = Array.isArray(task.options.stdio)
      ? task.options.stdio.indexOf("ipc")
      : -1;
    this.spawnfile = task.program;
    this.spawnargs = [task.argv0, ...task.arguments];
    this.connected = false;
    if (onChildProcess.hasSubscribers)
      onChildProcess.publish({ process: this });
    const streams: (InputPipe | OutputPipe | null)[] = [];
    for (let i = 0; i < fds.length; i++) {
      if (fds[i] === -1) {
        streams.push(i === 0 ? new InputPipe(-1) : new OutputPipe(-1));
      } else {
        streams.push(null);
      }
    }
    this.stdio = streams;
    const s0 = streams[0] ?? null;
    const s1 = streams[1] ?? null;
    const s2 = streams[2] ?? null;
    this.stdin = s0 instanceof InputPipe ? s0 : null;
    this.stdout = s1 instanceof OutputPipe ? s1 : null;
    this.stderr = s2 instanceof OutputPipe ? s2 : null;
    const values = childProcessSpawnTrace.hasSubscribers
      ? childProcessSpawnTrace.traceSync(() => start(task, fds), {
          process: this,
          options: task.options,
        })
      : start(task, fds);
    const pid = values[0] ?? -1;
    if (pid < 0) {
      setTimeout(() => {
        try {
          this.emit("error", failure(task, pid, "spawn"));
        } finally {
          for (const stream of streams) stream?.destroy();
          this.#settled = true;
          this.exitCode = pid;
          this.#finish();
        }
      }, 0);
      return;
    }
    this.pid = pid;
    for (let i = 0; i < streams.length; i++) {
      const stream = streams[i];
      const descriptor = values[i + 1] ?? -1;
      if (stream === null || stream === undefined) continue;
      if (descriptor >= 0) stream.attach(descriptor);
      if (i === ipcIndex && stream instanceof OutputPipe) {
        this.connected = true;
        this.channel = { fd: descriptor };
        this.#ipcStream = stream;
        this.stdio[i] = null;
        stream.on("data", (chunk: unknown) => {
          const text =
            typeof chunk === "string"
              ? chunk
              : chunk instanceof Uint8Array
                ? Buffer.from(
                    chunk.buffer,
                    chunk.byteOffset,
                    chunk.byteLength,
                  ).toString("utf8")
                : String(chunk);
          this.#ipcBuffer += text;
          let nl = this.#ipcBuffer.indexOf("\n");
          while (nl >= 0) {
            const line = this.#ipcBuffer.slice(0, nl);
            this.#ipcBuffer = this.#ipcBuffer.slice(nl + 1);
            if (line.length > 0) {
              try {
                const parsed: unknown = JSON.parse(line);
                this.emit("message", parsed, undefined);
              } catch {
                // Ignore non-JSON lines on IPC channel
              }
            }
            nl = this.#ipcBuffer.indexOf("\n");
          }
        });
      }
      this.#pipes++;
      stream.once("close", () => {
        this.#pipes--;
        this.#finish();
      });
    }
    let spawned = false;
    let aborted = false;
    const abort = (): void => {
      if (!spawned || aborted) return;
      aborted = true;
      if (this.kill(killSignal)) this.emit("error", abortError(signal?.reason));
    };
    const emitSpawn = (): void => {
      if (spawned) return;
      spawned = true;
      this.emit("spawn");
      if (signal?.aborted === true) abort();
    };
    nextTurn(emitSpawn);
    if (signal !== undefined && !signal.aborted) {
      const subscription = addAbortListener(signal, abort);
      this.#cancel = () => subscription[Symbol.dispose]?.();
    }
    const status = new Uint8Array(4);
    const reap = (): void => {
      if (this.#settled) return;
      const result = waitProcess(pid, status, true);
      if (result === 0 || wouldBlock(result)) return;
      this.#clearExitTracking();
      this.#cancel?.();
      this.#settled = true;
      emitSpawn();
      if (result > 0) {
        const exit = readStatus(status);
        this.exitCode = exit.code;
        this.signalCode = exit.signal;
        this.emit("exit", exit.code, exit.signal);
      } else this.emit("error", failure(task, result, "waitpid"));
      this.stdin?.destroy();
      for (let i = 1; i < streams.length; i++) {
        const stream = streams[i];
        if (stream instanceof OutputPipe) stream.drainUnconsumed();
      }
      this.#finish();
    };
    if (timeout > 0) {
      this.#timeoutTimer = setTimeout(() => {
        this.#timeoutTimer = undefined;
        if (!this.#settled && !this.killed) this.kill(killSignal);
      }, timeout);
      this.#timeoutTimer.unref();
    }
    try {
      this.#exitWatch = watchProcessExit(pid, reap);
      // Cover the race where the child already exited before the watch registered.
      nextTurn(reap);
    } catch {
      this.#fallbackTimer = setInterval(reap, 5);
    }
  }
  #clearExitTracking(): void {
    const watchHandle = this.#exitWatch;
    this.#exitWatch = undefined;
    watchHandle?.close();
    if (this.#fallbackTimer !== undefined) clearInterval(this.#fallbackTimer);
    this.#fallbackTimer = undefined;
    if (this.#timeoutTimer !== undefined) clearTimeout(this.#timeoutTimer);
    this.#timeoutTimer = undefined;
  }
  #finish(): void {
    if (this.#settled && this.connected) {
      this.disconnect();
    }
    if (this.#settled && this.#pipes === 0 && !this.#closed) {
      this.#closed = true;
      this.emit("close", this.exitCode, this.signalCode);
    }
  }
  send(
    message: unknown,
    sendHandleOrCallback?: unknown,
    optionsOrCallback?: unknown,
    callback?: (error: Error | null) => void,
  ): boolean {
    const cb =
      typeof sendHandleOrCallback === "function"
        ? sendHandleOrCallback
        : typeof optionsOrCallback === "function"
          ? optionsOrCallback
          : callback;
    if (message === undefined) {
      throw invalidArgument("message", "not undefined", message);
    }
    if (!this.connected) {
      const err = codedError(
        new Error("Channel closed"),
        "ERR_IPC_CHANNEL_CLOSED",
      );
      if (typeof cb === "function") {
        nextTurn(() => {
          Reflect.apply(cb, undefined, [err]);
        });
      } else {
        nextTurn(() => {
          this.emit("error", err);
        });
      }
      return false;
    }
    // Serialize message to verify it is JSON-serializable in json mode.
    JSON.stringify(message);
    if (typeof cb === "function") {
      nextTurn(() => {
        Reflect.apply(cb, undefined, [null]);
      });
    }
    return true;
  }
  disconnect(): void {
    if (!this.connected) return;
    this.connected = false;
    this.channel = undefined;
    const ipc = this.#ipcStream;
    this.#ipcStream = undefined;
    if (ipc !== undefined) ipc.destroy();
    nextTurn(() => {
      this.emit("disconnect");
    });
  }
  kill(signal?: string | number): boolean {
    const number = signum(signal, true);
    if (this.pid === undefined || this.#settled) return false;
    const status = signalProcess(this.pid, number);
    if (status < 0) return false;
    this.killed = true;
    return true;
  }
  ref(): ChildProcess {
    this.#referenced = true;
    this.#exitWatch?.ref();
    this.#fallbackTimer?.ref();
    for (const stream of this.stdio) {
      if (stream instanceof InputPipe) stream.setReferenced(true);
      else if (stream instanceof OutputPipe) stream.setReferenced(true);
    }
    return this;
  }
  unref(): ChildProcess {
    this.#referenced = false;
    this.#exitWatch?.unref();
    this.#fallbackTimer?.unref();
    for (const stream of this.stdio) {
      if (stream instanceof InputPipe) stream.setReferenced(false);
      else if (stream instanceof OutputPipe) stream.setReferenced(false);
    }
    return this;
  }
  [Symbol.dispose](): void {
    if (!this.killed) this.kill();
  }
}

export function spawn(
  command: string,
  args?: string[] | SpawnOptions,
  options?: SpawnOptions,
): ChildProcess {
  return new ChildProcess(request(command, args, options));
}
type ExecCallback = (
  error: Error | null,
  stdout: Buffer | string,
  stderr: Buffer | string,
) => void;
function execute(task: Request, callback?: ExecCallback): ChildProcess {
  const child = new ChildProcess(task);
  const cmd = [task.command, ...task.args].join(" ");
  const output: Uint8Array[] = [],
    errors: Uint8Array[] = [];
  let failed: Error | undefined,
    outSize = 0,
    errSize = 0;
  const limit = task.options.maxBuffer ?? 1048576;
  const encoding = task.options.encoding ?? "utf8";
  child.stdout?.on("data", (value: unknown) => {
    if (!(value instanceof Uint8Array)) return;
    output.push(value.subarray(0, Math.max(0, limit - outSize)));
    outSize += value.length;
    if (outSize > limit && failed === undefined) {
      failed = Object.assign(
        new RangeError("stdout maxBuffer length exceeded"),
        { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", cmd },
      );
      child.kill(task.options.killSignal);
    }
  });
  child.stderr?.on("data", (value: unknown) => {
    if (!(value instanceof Uint8Array)) return;
    errors.push(value.subarray(0, Math.max(0, limit - errSize)));
    errSize += value.length;
    if (errSize > limit && failed === undefined) {
      failed = Object.assign(
        new RangeError("stderr maxBuffer length exceeded"),
        { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", cmd },
      );
      child.kill(task.options.killSignal);
    }
  });
  child.on("error", (error: unknown) => {
    failed = exception(error);
  });
  child.once("close", () => {
    const stdout = encode(Buffer.concat(output), encoding),
      stderr = encode(Buffer.concat(errors), encoding);
    if (failed === undefined && child.exitCode !== 0) {
      failed = Object.assign(
        new Error("Command failed: " + cmd + "\n" + String(stderr)),
        {
          code: child.exitCode,
          killed: child.killed,
          signal: child.signalCode,
          cmd,
        },
      );
    } else if (failed !== undefined && !("cmd" in failed)) {
      Object.assign(failed, { cmd });
    }
    callback?.(failed ?? null, stdout, stderr);
  });
  return child;
}
export function execFile(
  command: string,
  args?: string[] | SpawnOptions | ExecCallback,
  options?: SpawnOptions | ExecCallback,
  callback?: ExecCallback,
): ChildProcess {
  const cb =
    typeof args === "function"
      ? args
      : typeof options === "function"
        ? options
        : callback;
  return execute(
    request(
      command,
      typeof args === "function" ? undefined : args,
      typeof options === "function" ? undefined : options,
    ),
    cb,
  );
}
export function exec(
  command: string,
  options?: SpawnOptions | ExecCallback,
  callback?: ExecCallback,
): ChildProcess {
  return execute(
    request(
      command,
      undefined,
      typeof options === "function" ? undefined : options,
      true,
    ),
    typeof options === "function" ? options : callback,
  );
}

const promisifyCustom = Symbol.for("nodejs.util.promisify.custom");

interface ExecPromiseResult {
  readonly stdout: string | Buffer;
  readonly stderr: string | Buffer;
}

function promisifyExecTask(
  run: (callback: ExecCallback) => ChildProcess,
): Promise<ExecPromiseResult> {
  let child: ChildProcess | undefined;
  const promise = new Promise<ExecPromiseResult>((resolve, reject) => {
    child = run((error, stdout, stderr) => {
      if (error !== null) {
        if (typeof error === "object") Object.assign(error, { stdout, stderr });
        reject(error);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
  if (child !== undefined) {
    Object.defineProperty(promise, "child", {
      value: child,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return promise;
}

Object.defineProperty(exec, promisifyCustom, {
  value: function exec(
    command: string,
    options?: SpawnOptions,
  ): Promise<ExecPromiseResult> {
    return promisifyExecTask((cb) =>
      execute(request(command, undefined, options, true), cb),
    );
  },
  writable: false,
  enumerable: false,
  configurable: false,
});

Object.defineProperty(execFile, promisifyCustom, {
  value: function execFile(
    command: string,
    args?: string[] | SpawnOptions,
    options?: SpawnOptions,
  ): Promise<ExecPromiseResult> {
    return promisifyExecTask((cb) =>
      execute(request(command, args, options), cb),
    );
  },
  writable: false,
  enumerable: false,
  configurable: false,
});

export interface ForkOptions extends SpawnOptions {
  execPath?: string;
  execArgv?: readonly string[];
  silent?: boolean;
}

export function fork(
  modulePath: string | URL,
  args?: string[] | ForkOptions,
  options?: ForkOptions,
): ChildProcess {
  let resolvedModulePath: string;
  if (modulePath instanceof URL) {
    resolvedModulePath = fileURLToPath(modulePath);
  } else if (typeof modulePath === "string") {
    resolvedModulePath = modulePath;
  } else {
    throw invalidArgument(
      "modulePath",
      "of type string or an instance of URL",
      modulePath,
    );
  }
  let forkArgs: string[];
  let forkOptions: ForkOptions;
  if (Array.isArray(args)) {
    forkArgs = [];
    for (let i = 0; i < args.length; i++) {
      forkArgs.push(String(args[i]));
    }
    forkOptions = options ?? {};
  } else if (
    args !== undefined &&
    typeof args === "object" &&
    args !== null &&
    !Array.isArray(args)
  ) {
    forkArgs = [];
    forkOptions = args;
  } else {
    forkArgs = [];
    forkOptions = options ?? {};
  }
  const execPath =
    typeof forkOptions.execPath === "string" && forkOptions.execPath.length > 0
      ? forkOptions.execPath
      : executablePath();
  const execArgv = Array.isArray(forkOptions.execArgv)
    ? [...forkOptions.execArgv]
    : [];
  const spawnStdio: readonly Stdio[] =
    forkOptions.stdio !== undefined
      ? Array.isArray(forkOptions.stdio)
        ? forkOptions.stdio.includes("ipc")
          ? forkOptions.stdio
          : [...forkOptions.stdio, "ipc"]
        : [forkOptions.stdio, forkOptions.stdio, forkOptions.stdio, "ipc"]
      : forkOptions.silent === true
        ? ["pipe", "pipe", "pipe", "ipc"]
        : ["inherit", "inherit", "inherit", "ipc"];
  const spawnOpts: SpawnOptions = {
    ...forkOptions,
    stdio: spawnStdio,
  };
  return spawn(
    execPath,
    [...execArgv, resolvedModulePath, ...forkArgs],
    spawnOpts,
  );
}

export default {
  ChildProcess,
  spawn,
  spawnSync,
  exec,
  execSync,
  execFile,
  execFileSync,
  fork,
};
