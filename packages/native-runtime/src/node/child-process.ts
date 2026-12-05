import { Buffer } from "node:buffer";
import { fileURLToPath } from "./url.ts";
import { abortError, invalidArgument } from "./coded-errors.ts";
import { EventEmitter, addAbortListener } from "./events.ts";
import { c, call, systemError, type PathArgument } from "./fs-common.ts";
import {
  launchProcess,
  pipeWrite,
  pipeFailure,
  pollBufferSize,
  pollProcess,
  pollProcessSet,
  processSignal,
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

type Stdio = "pipe" | "ignore" | "inherit" | number | null | undefined;
export interface SpawnOptions {
  cwd?: string | URL;
  env?: Record<string, string | undefined>;
  stdio?: Stdio | readonly Stdio[];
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
  readonly arguments: readonly string[];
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
  const config =
    Array.isArray(args) || args === undefined
      ? (options ?? {})
      : Object.assign({}, args);
  for (const arg of argv)
    if (typeof arg !== "string" || arg.includes("\0"))
      throw invalidArgument("args", "strings without null bytes", arg);
  const selected = config.shell ?? shell;
  if (!selected)
    return {
      command,
      args: argv,
      options: config,
      program: command,
      arguments: argv,
    };
  return {
    command,
    args: argv,
    options: config,
    program: typeof selected === "string" ? selected : "/bin/sh",
    arguments: ["-c", [command, ...argv].join(" ")],
  };
}

function stdio(value: Stdio, index: number): number {
  if (value == null || value === "pipe") return -1;
  if (value === "ignore") return -2;
  if (value === "inherit") return index;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0)
    return value;
  throw invalidArgument(
    "stdio",
    "pipe, inherit, ignore, or a descriptor",
    value,
  );
}

function start(task: Request): number[] {
  const env = task.options.env;
  const values: string[] = [];
  if (env !== undefined)
    for (const key of Object.keys(env)) {
      const value = env[key];
      if (value !== undefined) {
        if (key.includes("\0") || value.includes("\0"))
          throw invalidArgument("env", "values without null bytes", env);
        values.push(key + "=" + value);
      }
    }
  const selected = task.options.stdio;
  const fds = [0, 1, 2].map((index) =>
    stdio(Array.isArray(selected) ? selected[index] : selected, index),
  );
  const cwdValue = task.options.cwd;
  const cwd = cwdValue instanceof URL ? fileURLToPath(cwdValue) : cwdValue;
  if (cwd !== undefined && typeof cwd !== "string")
    throw invalidArgument("cwd", "a string", cwd);
  return launchProcess(
    task.program,
    [task.program, ...task.arguments].join("\0"),
    values.join("\0"),
    env === undefined,
    cwd ?? "",
    fds.join(","),
  )
    .split(",")
    .map((value) => Number(value));
}
function failure(task: Request, status: number, name = "spawn"): Error {
  const path: PathArgument = { text: task.command, bytes: new Uint8Array(0) };
  return Object.assign(systemError(status, name, path), {
    spawnargs: task.args,
  });
}
function signum(signal: number | string | undefined): number {
  if (signal === undefined) return processSignal("SIGTERM");
  if (
    typeof signal === "number" &&
    Number.isInteger(signal) &&
    signal >= 0 &&
    signal <= 64
  )
    return signal;
  if (typeof signal === "string") {
    const result = processSignal(signal.toUpperCase());
    if (result >= 0) return result;
  }
  throw invalidArgument("signal", "a valid signal", signal);
}
function signalName(signal: number): string {
  for (const name of [
    "SIGHUP",
    "SIGINT",
    "SIGKILL",
    "SIGTERM",
    "SIGSTOP",
    "SIGCONT",
  ])
    if (processSignal(name) === signal) return name;
  return "SIG" + String(signal);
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
  output: (Buffer | string | null)[];
  stdout: Buffer | string | null;
  stderr: Buffer | string | null;
  error?: Error;
}

function synchronous(task: Request): SpawnSyncResult {
  const input = inputBytes(task.options.input);
  const killSignal = signum(task.options.killSignal);
  const limit = task.options.maxBuffer ?? 1048576;
  const time = task.options.timeout ?? 0;
  const launched = start(task);
  const pid = launched[0] ?? -1;
  if (pid < 0)
    return {
      pid: 0,
      status: null,
      signal: null,
      output: [],
      stdout: null,
      stderr: null,
      error: failure(task, pid, "spawnSync"),
    };
  let writer = launched[1] ?? -1,
    out = launched[2] ?? -1,
    err = launched[3] ?? -1;
  const outChunks: Uint8Array[] = [],
    errChunks: Uint8Array[] = [];
  let outSize = 0,
    errSize = 0,
    written = 0;
  const status = new Uint8Array(4);
  const readBuf = new Uint8Array(65536);
  const pollBuf = new Uint8Array(pollBufferSize());
  const end = Date.now() + time;
  let reaped = false;
  let error: Error | undefined;
  try {
    while (!reaped || writer >= 0 || out >= 0 || err >= 0) {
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
      if (out >= 0) {
        const count = drainSyncFd(out, readBuf, outChunks, outSize, limit);
        if (count < 0) {
          outSize = -count - 1;
          closeFd(out);
          out = -1;
          activity = true;
        } else if (count !== outSize) {
          outSize = count;
          activity = true;
        }
      }
      if (err >= 0) {
        const count = drainSyncFd(err, readBuf, errChunks, errSize, limit);
        if (count < 0) {
          errSize = -count - 1;
          closeFd(err);
          err = -1;
          activity = true;
        } else if (count !== errSize) {
          errSize = count;
          activity = true;
        }
      }
      if (
        error === undefined &&
        ((time > 0 && Date.now() >= end && !reaped) ||
          outSize > limit ||
          errSize > limit)
      ) {
        const code =
          outSize > limit || errSize > limit ? "ENOBUFS" : "ETIMEDOUT";
        error = Object.assign(
          new Error("spawnSync " + task.command + " " + code),
          { code, syscall: "spawnSync", path: task.command },
        );
        if (!reaped) signalProcess(pid, killSignal);
        closeFd(writer);
        writer = -1;
        closeFd(out);
        out = -1;
        closeFd(err);
        err = -1;
      }
      if (!activity && (!reaped || writer >= 0 || out >= 0 || err >= 0)) {
        if (writer >= 0 || out >= 0 || err >= 0) {
          const waitMs = time > 0 ? Math.max(1, end - Date.now()) : -1;
          pollProcessSet(pollBuf, writer, out, err, waitMs);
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
    closeFd(out);
    closeFd(err);
    if (!reaped) {
      signalProcess(pid, processSignal("SIGKILL"));
      waitProcess(pid, status, false);
    }
  }
  const code = readStatus(status);
  const stdout =
    (launched[2] ?? -1) < 0
      ? null
      : encode(Buffer.concat(outChunks), task.options.encoding);
  const stderr =
    (launched[3] ?? -1) < 0
      ? null
      : encode(Buffer.concat(errChunks), task.options.encoding);
  return {
    pid,
    status: code.code,
    signal: code.signal,
    stdout,
    stderr,
    output: [null, stdout, stderr],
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
  const result = synchronous(task);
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
  return result.stdout;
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
  override _write(chunk: unknown, _encoding: string, done: Completion): void {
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
  stdin: Writable | null = null;
  stdout: Readable<Buffer> | null = null;
  stderr: Readable<Buffer> | null = null;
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
    const killSignal = signum(task.options.killSignal);
    const values = start(task);
    const pid = values[0] ?? -1;
    if (pid < 0) {
      setTimeout(() => {
        try {
          this.emit("error", failure(task, pid));
        } finally {
          this.#settled = true;
          this.exitCode = pid;
          this.#finish();
        }
      }, 0);
      return;
    }
    this.pid = pid;
    const stdin = values[1] ?? -1,
      stdout = values[2] ?? -1,
      stderr = values[3] ?? -1;
    if (stdin >= 0) this.stdin = new InputPipe(stdin);
    if (stdout >= 0) this.stdout = new OutputPipe(stdout);
    if (stderr >= 0) this.stderr = new OutputPipe(stderr);
    for (const stream of [this.stdin, this.stdout, this.stderr]) {
      if (stream === null) continue;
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
      if (this.stdout instanceof OutputPipe) this.stdout.drainUnconsumed();
      if (this.stderr instanceof OutputPipe) this.stderr.drainUnconsumed();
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
    if (this.#settled && this.#pipes === 0 && !this.#closed) {
      this.#closed = true;
      this.emit("close", this.exitCode, this.signalCode);
    }
  }
  kill(signal?: string | number): boolean {
    const number = signum(signal);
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
    if (this.stdin instanceof InputPipe) this.stdin.setReferenced(true);
    if (this.stdout instanceof OutputPipe) this.stdout.setReferenced(true);
    if (this.stderr instanceof OutputPipe) this.stderr.setReferenced(true);
    return this;
  }
  unref(): ChildProcess {
    this.#referenced = false;
    this.#exitWatch?.unref();
    this.#fallbackTimer?.unref();
    if (this.stdin instanceof InputPipe) this.stdin.setReferenced(false);
    if (this.stdout instanceof OutputPipe) this.stdout.setReferenced(false);
    if (this.stderr instanceof OutputPipe) this.stderr.setReferenced(false);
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
        { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" },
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
        { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" },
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
    if (failed === undefined && child.exitCode !== 0)
      failed = Object.assign(
        new Error(
          "Command failed: " +
            [task.command, ...task.args].join(" ") +
            "\n" +
            String(stderr),
        ),
        {
          code: child.exitCode,
          signal: child.signalCode,
          killed: child.killed,
        },
      );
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

export default {
  ChildProcess,
  spawn,
  spawnSync,
  exec,
  execSync,
  execFile,
  execFileSync,
};
