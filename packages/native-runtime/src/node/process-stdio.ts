import process, {
  cwd,
  emit,
  getStoredExitCode,
  installProcessRuntimeHooks,
  listenerCount,
  pid,
  setStoredExitCode,
  validateExitCode,
  type CpuUsage,
} from "./process.ts";
import { codedError, invalidArgument, outOfRange } from "./coded-errors.ts";
import {
  DescriptorReadable,
  DescriptorWritable,
  WorkerStdioReadable,
  WorkerStdioWritable,
} from "./descriptor-streams.ts";
import { uvErrno } from "./os.ts";
import { invalidateCurrentDirectory } from "./path-cwd.ts";
import {
  abortProcess,
  changeDirectory,
  effectiveGroupId,
  effectiveUserId,
  executablePath,
  getEnvValue,
  groupId,
  isDarwinTarget,
  listEnvKeysText,
  monotonicTimeText,
  parentProcessId,
  processElapsedSecondsSinceStart,
  processGroupsText,
  processResourceUsageText,
  processSignal,
  processUmask,
  residentMemoryBytes,
  setEnvValue,
  setSignalDisposition,
  signalProcess,
  terminateProcess,
  unsetEnvValue,
  userId,
  type ProcessResourceUsage,
} from "./posix-process.ts";
import {
  schedulingFunction,
  setProcessWarningEmitter,
  setWorkerEnvSnapshot,
  workerProcessEnvMode,
  workerProcessEnvObject,
  workerStdioInputStart,
  workerStdioInputSubscribe,
  workerStdioOutput,
} from "./scheduling.ts";
import { isatty, ReadStream, WriteStream } from "./tty.ts";
import { monotonicMilliseconds } from "../intrinsics/clock.ts";
import { readFileSync } from "./fs-sync.ts";
import type { PathLike } from "./fs-common.ts";

export interface EmitWarningOptions {
  readonly type?: string;
  readonly code?: string;
  readonly detail?: string;
  readonly ctor?: (...args: unknown[]) => unknown;
}

export interface MemoryUsage {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
}

export interface MemoryUsageFn {
  (): MemoryUsage;
  rss(): number;
}

export interface HrtimeFn {
  (time?: [number, number]): [number, number];
  bigint(): bigint;
}

export type { CpuUsage, ProcessResourceUsage };

export {
  argv,
  argv0,
  execArgv,
  arch,
  platform,
  pid,
  title,
  version,
  versions,
  release,
  nextTick,
  cwd,
  uptime,
  threadCpuUsage,
  exit,
  on,
  addListener,
  once,
  prependListener,
  prependOnceListener,
  off,
  removeListener,
  removeAllListeners,
  listeners,
  rawListeners,
  listenerCount,
  eventNames,
  setMaxListeners,
  getMaxListeners,
  emit,
} from "./process.ts";

const resolvedExecPath = executablePath();
export const execPath: string =
  resolvedExecPath.length > 0 ? resolvedExecPath : process.argv0;
export const ppid: number = parentProcessId();

function createProcessEnv(): Record<string, string | undefined> {
  const target: Record<string, string | undefined> = {};
  return new Proxy(target, {
    get(obj, prop, receiver): unknown {
      if (typeof prop === "symbol") return Reflect.get(obj, prop, receiver);
      const value = getEnvValue(prop);
      if (value !== undefined) return value;
      return Reflect.get(obj, prop, receiver);
    },
    set(obj, prop, value, receiver): boolean {
      if (typeof prop === "symbol")
        return Reflect.set(obj, prop, value, receiver);
      if (typeof value === "symbol")
        throw new TypeError("Cannot convert a Symbol value to a string");
      setEnvValue(prop, String(value));
      return true;
    },
    deleteProperty(obj, prop): boolean {
      if (typeof prop === "symbol") return Reflect.deleteProperty(obj, prop);
      unsetEnvValue(prop);
      return true;
    },
    has(obj, prop): boolean {
      if (typeof prop === "symbol") return Reflect.has(obj, prop);
      return getEnvValue(prop) !== undefined || Reflect.has(obj, prop);
    },
    ownKeys(): string[] {
      const raw = listEnvKeysText();
      return raw.length === 0 ? [] : raw.split("\0");
    },
    getOwnPropertyDescriptor(_obj, prop): PropertyDescriptor | undefined {
      if (typeof prop === "symbol") return undefined;
      const value = getEnvValue(prop);
      if (value === undefined) return undefined;
      return {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      };
    },
    defineProperty(obj, prop, descriptor): boolean {
      if (typeof prop === "symbol")
        return Reflect.defineProperty(obj, prop, descriptor);
      if ("value" in descriptor) {
        const value: unknown = descriptor.value;
        if (typeof value === "symbol")
          throw new TypeError("Cannot convert a Symbol value to a string");
        setEnvValue(prop, String(value));
      }
      return true;
    },
  });
}

function createIsolatedEnv(
  initial: Map<string, string>,
): Record<string, string | undefined> {
  const target: Record<string, string | undefined> = {};
  setWorkerEnvSnapshot((): Record<string, string> => {
    const copy: Record<string, string> = {};
    for (const [k, v] of initial) copy[k] = v;
    return copy;
  });
  return new Proxy(target, {
    get(obj, prop, receiver): unknown {
      if (typeof prop === "symbol") return Reflect.get(obj, prop, receiver);
      const value = initial.get(prop);
      if (value !== undefined) return value;
      return Reflect.get(obj, prop, receiver);
    },
    set(obj, prop, value, receiver): boolean {
      if (typeof prop === "symbol")
        return Reflect.set(obj, prop, value, receiver);
      if (typeof value === "symbol")
        throw new TypeError("Cannot convert a Symbol value to a string");
      initial.set(prop, String(value));
      return true;
    },
    deleteProperty(obj, prop): boolean {
      if (typeof prop === "symbol") return Reflect.deleteProperty(obj, prop);
      initial.delete(prop);
      return true;
    },
    has(obj, prop): boolean {
      if (typeof prop === "symbol") return Reflect.has(obj, prop);
      return initial.has(prop) || Reflect.has(obj, prop);
    },
    ownKeys(): string[] {
      const keys: string[] = [];
      for (const key of initial.keys()) keys.push(key);
      return keys;
    },
    getOwnPropertyDescriptor(_obj, prop): PropertyDescriptor | undefined {
      if (typeof prop === "symbol") return undefined;
      const value = initial.get(prop);
      if (value === undefined) return undefined;
      return {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      };
    },
    defineProperty(obj, prop, descriptor): boolean {
      if (typeof prop === "symbol")
        return Reflect.defineProperty(obj, prop, descriptor);
      if ("value" in descriptor) {
        const value: unknown = descriptor.value;
        if (typeof value === "symbol")
          throw new TypeError("Cannot convert a Symbol value to a string");
        initial.set(prop, String(value));
      }
      return true;
    },
  });
}

function initProcessEnv(): Record<string, string | undefined> {
  const mode = workerProcessEnvMode();
  if (mode === "copy") {
    const map = new Map<string, string>();
    const raw = workerProcessEnvObject();
    if (raw !== null && raw !== undefined && typeof raw === "object") {
      const keys = Object.keys(raw);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (key === undefined) continue;
        map.set(key, String(Reflect.get(raw, key)));
      }
    }
    return createIsolatedEnv(map);
  }
  if (mode === "inherit") {
    const map = new Map<string, string>();
    const raw = listEnvKeysText();
    if (raw.length > 0) {
      const keys = raw.split("\0");
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (key === undefined || key.length === 0) continue;
        const value = getEnvValue(key);
        if (value !== undefined) map.set(key, value);
      }
    }
    return createIsolatedEnv(map);
  }
  return createProcessEnv();
}

export const env: Record<string, string | undefined> = initProcessEnv();

const workerStdinSubscribe = workerStdioInputSubscribe();
const workerStdoutWrite = workerStdioOutput(1);
const workerStderrWrite = workerStdioOutput(2);

export const stdin: DescriptorReadable | WorkerStdioReadable =
  typeof workerStdinSubscribe === "function"
    ? new WorkerStdioReadable(workerStdinSubscribe, workerStdioInputStart())
    : isatty(0)
      ? new ReadStream(0)
      : new DescriptorReadable(0);
export const stdout: DescriptorWritable | WorkerStdioWritable =
  typeof workerStdoutWrite === "function"
    ? new WorkerStdioWritable(1, workerStdoutWrite)
    : isatty(1)
      ? new WriteStream(1, true)
      : new DescriptorWritable(1, true);
export const stderr: DescriptorWritable | WorkerStdioWritable =
  typeof workerStderrWrite === "function"
    ? new WorkerStdioWritable(2, workerStderrWrite)
    : isatty(2)
      ? new WriteStream(2, true)
      : new DescriptorWritable(2, true);

const SIGNAL_EVENT = 64;
const activeSignalWatches = new Map<number, { close(): void }>();

function isDefaultIgnoreSignalDarwin(sig: number): boolean {
  // SIGURG(16), SIGCONT(19), SIGCHLD(20), SIGWINCH(28), SIGINFO(29)
  return sig === 16 || sig === 19 || sig === 20 || sig === 28 || sig === 29;
}

function handleAddSignalListener(event: string, countAfter: number): void {
  if (!event.startsWith("SIG")) return;
  const sig = processSignal(event);
  if (sig <= 0) return;
  if (event === "SIGKILL" || event === "SIGSTOP") {
    throw Object.assign(new Error("uv_signal_start EINVAL"), {
      code: "EINVAL",
      errno: -22,
      syscall: "uv_signal_start",
    });
  }
  if (countAfter !== 1 || activeSignalWatches.has(sig)) return;
  const watchFD = schedulingFunction("watchFD");
  if (typeof watchFD !== "function") return;
  const darwin = isDarwinTarget();
  if (darwin && !isDefaultIgnoreSignalDarwin(sig)) {
    setSignalDisposition(sig, true);
  }
  const watch: unknown = Reflect.apply(watchFD, undefined, [
    sig,
    SIGNAL_EVENT,
    (): void => {
      emit(event, event, sig);
    },
  ]);
  if (watch !== null && watch !== undefined && typeof watch === "object") {
    const closeFn: unknown = Reflect.get(watch, "close");
    if (typeof closeFn === "function") {
      activeSignalWatches.set(sig, {
        close: (): void => {
          Reflect.apply(closeFn, watch, []);
        },
      });
    }
  }
}

function handleRemoveSignalListener(event: string, countAfter: number): void {
  if (countAfter !== 0 || !event.startsWith("SIG")) return;
  const sig = processSignal(event);
  if (sig <= 0) return;
  const watch = activeSignalWatches.get(sig);
  if (watch === undefined) return;
  activeSignalWatches.delete(sig);
  watch.close();
  if (isDarwinTarget() && !isDefaultIgnoreSignalDarwin(sig)) {
    setSignalDisposition(sig, false);
  }
}

const osElapsedAtInit = processElapsedSecondsSinceStart();
const calibratedStartMs =
  osElapsedAtInit >= 0
    ? monotonicMilliseconds() - osElapsedAtInit * 1000
    : undefined;

installProcessRuntimeHooks({
  terminate: (code: number): never => {
    terminateProcess(code);
    throw new Error("unreachable after exit");
  },
  onAddListener: handleAddSignalListener,
  onRemoveListener: handleRemoveSignalListener,
  createExitCodeError: (kind, message, code): Error =>
    Object.assign(
      kind === "range" ? new RangeError(message) : new TypeError(message),
      { code },
    ),
  startMonotonicMs: calibratedStartMs,
});

function readMonotonicParts(): [number, number] {
  const parts = monotonicTimeText().split(",");
  return [Number(parts[0] ?? "0"), Number(parts[1] ?? "0")];
}

function hrtimeImpl(time?: [number, number]): [number, number] {
  const [sec, nsec] = readMonotonicParts();
  if (time === undefined) return [sec, nsec];
  if (!Array.isArray(time)) {
    throw invalidArgument("time", "an instance of Array", time);
  }
  if (time.length !== 2) {
    throw outOfRange("time", "2", time.length);
  }
  let diffSec = sec - Number(time[0]);
  let diffNsec = nsec - Number(time[1]);
  if (diffNsec < 0) {
    diffSec -= 1;
    diffNsec += 1000000000;
  }
  return [diffSec, diffNsec];
}

export const hrtime: HrtimeFn = Object.assign(hrtimeImpl, {
  bigint: (): bigint => {
    const [sec, nsec] = readMonotonicParts();
    return BigInt(sec) * 1000000000n + BigInt(nsec);
  },
});

function memoryUsageImpl(): MemoryUsage {
  return {
    rss: residentMemoryBytes(),
    heapTotal: 0,
    heapUsed: 0,
    external: 0,
    arrayBuffers: 0,
  };
}

export const memoryUsage: MemoryUsageFn = Object.assign(memoryUsageImpl, {
  rss: (): number => residentMemoryBytes(),
});

export function resourceUsage(): ProcessResourceUsage {
  const parts = processResourceUsageText().split(",");
  return {
    userCPUTime: Number(parts[0] ?? "0"),
    systemCPUTime: Number(parts[1] ?? "0"),
    maxRSS: Number(parts[2] ?? "0"),
    sharedMemorySize: Number(parts[3] ?? "0"),
    unsharedDataSize: Number(parts[4] ?? "0"),
    unsharedStackSize: Number(parts[5] ?? "0"),
    minorPageFault: Number(parts[6] ?? "0"),
    majorPageFault: Number(parts[7] ?? "0"),
    swappedOut: Number(parts[8] ?? "0"),
    fsRead: Number(parts[9] ?? "0"),
    fsWrite: Number(parts[10] ?? "0"),
    ipcSent: Number(parts[11] ?? "0"),
    ipcReceived: Number(parts[12] ?? "0"),
    signalsCount: Number(parts[13] ?? "0"),
    voluntaryContextSwitches: Number(parts[14] ?? "0"),
    involuntaryContextSwitches: Number(parts[15] ?? "0"),
  };
}

export function cpuUsage(previous?: CpuUsage): CpuUsage {
  const usage = resourceUsage();
  const user = usage.userCPUTime;
  const system = usage.systemCPUTime;
  if (previous === undefined) return { user, system };
  if (typeof previous !== "object" || previous === null) {
    throw invalidArgument("prevValue", "of type object", previous);
  }
  const prevUser = previous.user;
  const prevSystem = previous.system;
  if (typeof prevUser !== "number") {
    throw invalidArgument("prevValue.user", "of type number", prevUser);
  }
  if (!Number.isFinite(prevUser) || prevUser < 0) {
    throw outOfRange("prevValue.user", ">= 0", prevUser);
  }
  if (typeof prevSystem !== "number") {
    throw invalidArgument("prevValue.system", "of type number", prevSystem);
  }
  if (!Number.isFinite(prevSystem) || prevSystem < 0) {
    throw outOfRange("prevValue.system", ">= 0", prevSystem);
  }
  return { user: user - prevUser, system: system - prevSystem };
}

export function chdir(directory: string): void {
  if (typeof directory !== "string") {
    throw invalidArgument("directory", "of type string", directory);
  }
  let from = "";
  try {
    from = cwd();
  } catch (_ignored) {
    from = "";
  }
  const status = changeDirectory(directory);
  if (status < 0) {
    const rawErrno = -status;
    const info = uvErrno(rawErrno, !isDarwinTarget());
    const message =
      info.code +
      ": " +
      info.description +
      ", chdir '" +
      from +
      "' -> '" +
      directory +
      "'";
    throw Object.assign(new Error(message), {
      errno: status,
      code: info.code,
      syscall: "chdir",
      path: from,
      dest: directory,
    });
  }
  invalidateCurrentDirectory();
}

export function umask(mask?: number | string): number {
  if (mask === undefined) return processUmask(-1);
  let parsed: number;
  if (typeof mask === "string") {
    const trimmed = mask.trim();
    if (!/^[0-7]+$/.test(trimmed)) {
      throw codedError(
        new TypeError(
          'The argument "mask" must be a 32-bit unsigned integer or an octal string. Received ' +
            JSON.stringify(mask),
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    parsed = Number.parseInt(trimmed, 8);
  } else if (typeof mask === "number") {
    if (!Number.isInteger(mask) || mask < 0 || mask > 0xffffffff) {
      throw outOfRange("mask", ">= 0 && <= 4294967295", mask);
    }
    parsed = mask;
  } else {
    throw invalidArgument("mask", "of type number or string", mask);
  }
  return processUmask(parsed);
}

export function kill(pidValue: number, signal?: string | number): true {
  if (typeof pidValue !== "number" || !Number.isInteger(pidValue)) {
    throw invalidArgument("pid", "of type number", pidValue);
  }
  let sigNum = 15; // SIGTERM
  if (signal !== undefined) {
    if (typeof signal === "number") {
      if (!Number.isInteger(signal) || signal < 0) {
        throw codedError(
          new TypeError("Unknown signal: " + String(signal)),
          "ERR_UNKNOWN_SIGNAL",
        );
      }
      sigNum = signal;
    } else if (typeof signal === "string") {
      if (/^\d+$/.test(signal)) {
        sigNum = Number(signal);
      } else {
        const resolved = processSignal(signal);
        if (resolved < 0) {
          throw codedError(
            new TypeError("Unknown signal: " + signal),
            "ERR_UNKNOWN_SIGNAL",
          );
        }
        sigNum = resolved;
      }
    } else {
      throw invalidArgument("signal", "of type string or number", signal);
    }
  }
  const status = signalProcess(pidValue, sigNum);
  if (status < 0) {
    const rawErrno = -status;
    const info = uvErrno(rawErrno, !isDarwinTarget());
    throw Object.assign(new Error("kill " + info.code), {
      errno: status,
      code: info.code,
      syscall: "kill",
    });
  }
  return true;
}

export function getuid(): number {
  return userId();
}

export function geteuid(): number {
  return effectiveUserId();
}

export function getgid(): number {
  return groupId();
}

export function getegid(): number {
  return effectiveGroupId();
}

export function getgroups(): number[] {
  const raw = processGroupsText();
  if (raw.length === 0) return [];
  return raw.split(",").map((part) => Number(part));
}

export function abort(): never {
  abortProcess();
  throw new Error("unreachable after abort");
}

export function reallyExit(code?: number | string | null): never {
  const validated =
    code === undefined ? getStoredExitCode() : validateExitCode(code);
  const exitStatus = validated === undefined ? 0 : validated;
  terminateProcess(exitStatus);
  throw new Error("unreachable after reallyExit");
}

function parseDotEnvContent(content: string): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  let pos = 0;
  const len = text.length;
  while (pos < len) {
    // Skip leading whitespace and blank lines
    while (
      pos < len &&
      (text[pos] === " " ||
        text[pos] === "\t" ||
        text[pos] === "\r" ||
        text[pos] === "\n")
    ) {
      pos++;
    }
    if (pos >= len) break;
    // Comment line
    if (text[pos] === "#") {
      while (pos < len && text[pos] !== "\n") pos++;
      continue;
    }
    // Find end of line for key
    const lineStart = pos;
    let eqPos = -1;
    let nlPos = pos;
    while (nlPos < len && text[nlPos] !== "\n" && text[nlPos] !== "\r") {
      if (eqPos < 0 && text[nlPos] === "=") eqPos = nlPos;
      nlPos++;
    }
    if (eqPos < 0) {
      pos = nlPos + 1;
      continue;
    }
    let key = text.slice(lineStart, eqPos).trim();
    if (key.startsWith("export ") || key.startsWith("export\t")) {
      key = key.slice(7).trim();
    }
    if (key.length === 0) {
      pos = nlPos + 1;
      continue;
    }
    let valPos = eqPos + 1;
    while (valPos < len && (text[valPos] === " " || text[valPos] === "\t")) {
      valPos++;
    }
    const quote = valPos < len ? text[valPos] : "";
    let value = "";
    if (quote === '"' || quote === "'" || quote === "`") {
      valPos++;
      let out = "";
      while (valPos < len && text[valPos] !== quote) {
        if (quote === '"' && text[valPos] === "\\" && valPos + 1 < len) {
          const next = text[valPos + 1];
          if (next === "n") out += "\n";
          else if (next === "r") out += "\r";
          else if (next === "t") out += "\t";
          else if (next === '"') out += '"';
          else if (next === "\\") out += "\\";
          else out += "\\" + next;
          valPos += 2;
        } else {
          out += text[valPos];
          valPos++;
        }
      }
      if (valPos < len && text[valPos] === quote) valPos++;
      // Advance to end of line after closing quote
      while (valPos < len && text[valPos] !== "\n") valPos++;
      pos = valPos + 1;
      value = out;
    } else {
      let raw = text.slice(valPos, nlPos);
      // Strip inline comment preceded by whitespace or at start
      const hashIdx = raw.indexOf("#");
      if (hashIdx === 0) {
        raw = "";
      } else if (hashIdx > 0) {
        for (let i = 0; i < raw.length; i++) {
          if (
            raw[i] === "#" &&
            (i === 0 || raw[i - 1] === " " || raw[i - 1] === "\t")
          ) {
            raw = raw.slice(0, i);
            break;
          }
        }
      }
      value = raw.trim();
      pos = nlPos + 1;
    }
    entries.push([key, value]);
  }
  return entries;
}

export function loadEnvFile(path: PathLike = ".env"): void {
  const raw = readFileSync(path, "utf8");
  const text = typeof raw === "string" ? raw : String(raw);
  const pairs = parseDotEnvContent(text);
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i];
    if (pair === undefined) continue;
    const key = pair[0];
    const value = pair[1];
    if (env[key] === undefined) {
      env[key] = value;
    }
  }
}

let uncaughtExceptionCaptureCallback: ((err: unknown) => void) | null = null;

export function setUncaughtExceptionCaptureCallback(
  fn: ((err: unknown) => void) | null,
): void {
  if (fn === null) {
    uncaughtExceptionCaptureCallback = null;
    return;
  }
  if (typeof fn !== "function") {
    throw invalidArgument("fn", "a function or null", fn);
  }
  if (uncaughtExceptionCaptureCallback !== null) {
    throw codedError(
      new Error(
        "process.setUncaughtExceptionCaptureCallback() was called while a capture callback was already set",
      ),
      "ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET",
    );
  }
  uncaughtExceptionCaptureCallback = fn;
}

export function hasUncaughtExceptionCaptureCallback(): boolean {
  return uncaughtExceptionCaptureCallback !== null;
}

let sourceMapsEnabledFlag = false;

export function setSourceMapsEnabled(val: boolean): void {
  if (typeof val !== "boolean") {
    throw invalidArgument("val", "of type boolean", val);
  }
  sourceMapsEnabledFlag = val;
}

export function getActiveResourcesInfo(): string[] {
  const resources: string[] = [];
  if (activeSignalWatches.size > 0) {
    for (let i = 0; i < activeSignalWatches.size; i++) {
      resources.push("SignalWrap");
    }
  }
  return resources;
}

export function constrainedMemory(): number {
  return 0;
}

export function availableMemory(): number {
  const rss = residentMemoryBytes();
  return rss > 0 ? rss : 0;
}

export const features = Object.freeze({
  inspector: false,
  debug: false,
  uv: false,
  ipv6: true,
  tls_alpn: true,
  tls_sni: true,
  tls_ocsp: false,
  tls: true,
  cached_builtins: true,
  require_module: true,
  typescript: "strip",
});

export function getBuiltinModule(id: string): unknown {
  if (typeof id !== "string") return undefined;
  const bare = id.startsWith("node:") ? id.slice(5) : id;
  if (bare === "process") return processWithStdio;
  const reg: unknown = Reflect.get(
    globalThis,
    Symbol.for("tint.node.builtinRegistry"),
  );
  if (reg instanceof Map) {
    if (reg.has(id)) return reg.get(id);
    if (reg.has(bare)) return reg.get(bare);
    const prefixed = "node:" + bare;
    if (reg.has(prefixed)) return reg.get(prefixed);
  }
  return undefined;
}

export function emitWarning(
  warning: string | Error,
  typeOrOptions?: string | EmitWarningOptions,
  code?: string,
): void {
  let warningObj: Error;
  if (typeof warning === "object" && warning !== null) {
    warningObj = warning;
  } else {
    let warningType = "Warning";
    let warningCode: string | undefined = code;
    let warningDetail: string | undefined = undefined;
    if (typeof typeOrOptions === "string") {
      if (typeOrOptions.length > 0) warningType = typeOrOptions;
    } else if (
      typeOrOptions !== undefined &&
      typeOrOptions !== null &&
      typeof typeOrOptions === "object"
    ) {
      if (
        typeof typeOrOptions.type === "string" &&
        typeOrOptions.type.length > 0
      )
        warningType = typeOrOptions.type;
      if (typeof typeOrOptions.code === "string")
        warningCode = typeOrOptions.code;
      if (typeof typeOrOptions.detail === "string")
        warningDetail = typeOrOptions.detail;
    }
    const err = new Error(String(warning));
    err.name = warningType;
    if (warningCode !== undefined) Reflect.set(err, "code", warningCode);
    if (warningDetail !== undefined) Reflect.set(err, "detail", warningDetail);
    warningObj = err;
  }
  if (listenerCount("warning") === 0) {
    const globalProc: unknown = Reflect.get(globalThis, "process");
    if (
      globalProc !== processWithStdio &&
      globalProc !== process &&
      globalProc !== null &&
      globalProc !== undefined &&
      typeof globalProc === "object"
    ) {
      const globalEmit: unknown = Reflect.get(globalProc, "emitWarning");
      if (typeof globalEmit === "function") {
        Reflect.apply(globalEmit, globalProc, [warningObj]);
        return;
      }
    }
  }
  const deliver = (): void => {
    const handled = emit("warning", warningObj);
    if (!handled) {
      const consoleObj: unknown = Reflect.get(globalThis, "console");
      if (
        consoleObj !== null &&
        consoleObj !== undefined &&
        typeof consoleObj === "object"
      ) {
        const errFn: unknown = Reflect.get(consoleObj, "error");
        if (typeof errFn === "function") {
          const codeValue: unknown = Reflect.get(warningObj, "code");
          const codeTag =
            typeof codeValue === "string" && codeValue.length > 0
              ? "[" + codeValue + "] "
              : "";
          Reflect.apply(errFn, consoleObj, [
            "(node:" +
              pid +
              ") " +
              codeTag +
              warningObj.name +
              ": " +
              warningObj.message,
          ]);
        }
      }
    }
  };
  const tick = schedulingFunction("nextTick");
  if (typeof tick === "function") Reflect.apply(tick, undefined, [deliver]);
  else void Promise.resolve().then(deliver);
}

process.execPath = execPath;
process.ppid = ppid;

Object.defineProperty(process, "exitCode", {
  enumerable: true,
  configurable: true,
  get(): number | undefined {
    return getStoredExitCode();
  },
  set(value: unknown): void {
    setStoredExitCode(validateExitCode(value));
  },
});

Object.defineProperty(process, "sourceMapsEnabled", {
  enumerable: true,
  configurable: true,
  get(): boolean {
    return sourceMapsEnabledFlag;
  },
});

const processWithStdio = Object.assign(process, {
  env,
  stdin,
  stdout,
  stderr,
  hrtime,
  memoryUsage,
  cpuUsage,
  resourceUsage,
  chdir,
  umask,
  kill,
  getuid,
  geteuid,
  getgid,
  getegid,
  getgroups,
  abort,
  reallyExit,
  loadEnvFile,
  getBuiltinModule,
  setUncaughtExceptionCaptureCallback,
  hasUncaughtExceptionCaptureCallback,
  setSourceMapsEnabled,
  getActiveResourcesInfo,
  constrainedMemory,
  availableMemory,
  features,
  emitWarning,
});
setProcessWarningEmitter(
  (
    warning: string | Error,
    typeOrOptions?: string | EmitWarningOptions,
    code?: string,
  ): void => {
    const current: unknown = Reflect.get(processWithStdio, "emitWarning");
    if (typeof current === "function") {
      const args: unknown[] =
        code !== undefined
          ? [warning, typeOrOptions, code]
          : typeOrOptions !== undefined
            ? [warning, typeOrOptions]
            : [warning];
      Reflect.apply(current, processWithStdio, args);
      return;
    }
    emitWarning(warning, typeOrOptions, code);
  },
);
export { processWithStdio as default };
