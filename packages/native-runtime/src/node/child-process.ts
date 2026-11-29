import { Buffer } from "node:buffer";
import { fileURLToPath } from "./url.ts";
import { abortError, invalidArgument } from "./coded-errors.ts";
import { EventEmitter, addAbortListener } from "./events.ts";
import { c, call, systemError, type PathArgument } from "./fs-common.ts";
import {
  launchProcess,
  pipeWrite,
  pipeFailure,
  pollProcess,
  processSignal,
  signalProcess,
  waitProcess,
} from "./posix-process.ts";
import { Readable, Writable, type Completion } from "./stream.ts";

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
function collect(
  fd: number,
  chunks: Uint8Array[],
  current: number,
  limit: number,
): number {
  const bytes = new Uint8Array(65536);
  const size = call("read", fd, bytes, -1);
  if (wouldBlock(size)) return current;
  if (size <= 0) return -1;
  const kept = Math.min(size, Math.max(0, limit - current));
  if (kept > 0) chunks.push(bytes.subarray(0, kept));
  return current + size;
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
        if (written < input.length) {
          const count = pipeWrite(writer, input.subarray(written));
          if (count > 0) {
            written += count;
            activity = true;
          } else if (!wouldBlock(count)) written = input.length;
        }
        if (written >= input.length || reaped) {
          closeFd(writer);
          writer = -1;
          activity = true;
        }
      }
      if (out >= 0) {
        const count = collect(out, outChunks, outSize, limit);
        if (count < 0) {
          closeFd(out);
          out = -1;
          activity = true;
        } else if (count !== outSize) {
          outSize = count;
          activity = true;
        }
      }
      if (err >= 0) {
        const count = collect(err, errChunks, errSize, limit);
        if (count < 0) {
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
        closeFd(out);
        out = -1;
        closeFd(err);
        err = -1;
      }
      if (!activity && (!reaped || writer >= 0 || out >= 0 || err >= 0))
        pollProcess(out >= 0 ? out : err, false, 5);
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
  #readingStarted = false;
  constructor(descriptor: number) {
    super();
    this.#descriptor = descriptor;
  }
  override _read(size: number): void {
    this.#readingStarted = true;
    const attempt = (): void => {
      if (this.destroyed || this.#descriptor < 0) return;
      const bytes = Buffer.alloc(Math.max(1, size));
      const read = call("read", this.#descriptor, bytes, -1);
      if (wouldBlock(read)) setTimeout(attempt, 5);
      else if (read < 0) this.destroy(systemError(read, "read"));
      else if (read === 0) this.push(null);
      else this.push(Buffer.from(bytes.buffer, bytes.byteOffset, read));
    };
    setTimeout(attempt, 0);
  }
  drainUnconsumed(): void {
    if (!this.#readingStarted) this.resume();
  }
  override _destroy(error: Error | null, done: Completion): void {
    closeFd(this.#descriptor);
    this.#descriptor = -1;
    done(error);
  }
}
class InputPipe extends Writable {
  #descriptor: number;
  constructor(descriptor: number) {
    super();
    this.#descriptor = descriptor;
  }
  override _write(chunk: unknown, _encoding: string, done: Completion): void {
    if (!(chunk instanceof Uint8Array)) {
      done(new TypeError("Expected bytes"));
      return;
    }
    let offset = 0;
    const attempt = (): void => {
      if (this.destroyed) {
        done(new Error("Child input was closed"));
        return;
      }
      while (offset < chunk.length) {
        const count = pipeWrite(this.#descriptor, chunk.subarray(offset));
        if (wouldBlock(count)) {
          setTimeout(attempt, 5);
          return;
        }
        if (count <= 0) {
          done(pipeError(count === 0 ? -c("EIO") : count));
          return;
        }
        offset += count;
      }
      done();
    };
    setTimeout(attempt, 0);
  }
  override _destroy(error: Error | null, done: Completion): void {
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
  #timer: TintTimerHandle | undefined;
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
    setTimeout(() => {
      spawned = true;
      this.emit("spawn");
      if (signal?.aborted === true) abort();
    }, 0);
    if (signal !== undefined && !signal.aborted) {
      const subscription = addAbortListener(signal, abort);
      this.#cancel = () => subscription[Symbol.dispose]?.();
    }
    const deadline = Date.now() + timeout;
    const status = new Uint8Array(4);
    this.#timer = setInterval(() => {
      if (timeout > 0 && Date.now() >= deadline && !this.killed)
        this.kill(killSignal);
      const result = waitProcess(pid, status, true);
      if (result === 0 || wouldBlock(result)) return;
      if (this.#timer !== undefined) clearInterval(this.#timer);
      this.#timer = undefined;
      this.#cancel?.();
      this.#settled = true;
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
    }, 5);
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
    this.#timer?.ref();
    return this;
  }
  unref(): ChildProcess {
    this.#timer?.unref();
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
export default {
  ChildProcess,
  spawn,
  spawnSync,
  exec,
  execSync,
  execFile,
  execFileSync,
};
