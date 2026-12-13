/** Explicitly imported process state for the current native program.
 *
 * In a standalone Tint native executable, `argv` reflects the OS `argc`/`argv`
 * vector passed to `main(argc, argv)`: `argv[0]` is the executable path and
 * `argv[1..]` are the command-line arguments (matching POSIX `argv`, Tint's
 * self-hosted CLI, and `node -e`, whereas `node script.js arg1` inserts the
 * script path at `argv[1]` so user arguments start at `argv[2]`).
 *
 * `exitCode` starts as `undefined` (exiting `0` when unset); assigning an
 * integer or integer string sets the native process exit status unless
 * overridden by an uncaught error or unsettled top-level promise. */
import {
  processArgumentAt,
  processArgumentCount,
  processArchitecture,
  processId,
  processPlatform,
} from "./process-host.ts";
import { currentDirectory } from "./path-cwd.ts";
import { monotonicMilliseconds } from "../intrinsics/clock.ts";
import {
  notifyWorkerMessageListeners,
  schedulingFunction,
  setProcessWarningDispatch,
  workerProcessArgvAt,
  workerProcessArgvCount,
  workerProcessExecArgvAt,
  workerProcessExecArgvCount,
} from "./scheduling.ts";

export interface CpuUsage {
  user: number;
  system: number;
}

export interface ProcessVersions {
  readonly node: string;
  readonly tint: string;
}

export interface ProcessRelease {
  readonly name: string;
  readonly lts: string;
  readonly sourceUrl: string;
  readonly headersUrl: string;
}

export type ProcessEventListener = (...args: unknown[]) => void;

export interface ProcessRuntimeHooks {
  readonly terminate?: ((code: number) => never) | undefined;
  readonly onAddListener?:
    ((event: string, countAfter: number) => void) | undefined;
  readonly onRemoveListener?:
    ((event: string, countAfter: number) => void) | undefined;
  readonly createExitCodeError?:
    | ((kind: "range" | "type", message: string, code: string) => Error)
    | undefined;
  readonly startMonotonicMs?: number | undefined;
}

function makeCodedError(
  kind: "range" | "type",
  message: string,
  code: string,
): Error {
  const factory = runtimeHooks?.createExitCodeError;
  if (factory !== undefined) return factory(kind, message, code);
  return kind === "range" ? new RangeError(message) : new TypeError(message);
}

function describeExitCodeValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return "type string ('" + value + "')";
  if (typeof value === "number") return "type number (" + String(value) + ")";
  if (typeof value === "boolean") return "type boolean (" + String(value) + ")";
  if (typeof value === "function") return "type function";
  return "an instance of Object";
}

export function validateExitCode(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  let numeric: number;
  if (typeof value === "number") {
    numeric = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      throw makeCodedError(
        "type",
        'The "code" argument must be of type number. Received ' +
          describeExitCodeValue(value),
        "ERR_INVALID_ARG_TYPE",
      );
    }
    const parsed = Number(trimmed);
    if (Number.isNaN(parsed)) {
      throw makeCodedError(
        "type",
        'The "code" argument must be of type number. Received ' +
          describeExitCodeValue(value),
        "ERR_INVALID_ARG_TYPE",
      );
    }
    numeric = parsed;
  } else {
    throw makeCodedError(
      "type",
      'The "code" argument must be of type number. Received ' +
        describeExitCodeValue(value),
      "ERR_INVALID_ARG_TYPE",
    );
  }
  if (!Number.isInteger(numeric)) {
    throw makeCodedError(
      "range",
      'The value of "code" is out of range. It must be an integer. Received ' +
        String(numeric),
      "ERR_OUT_OF_RANGE",
    );
  }
  return numeric;
}

export interface NativeProcess {
  argv: string[];
  exitCode: number | undefined;
  readonly argv0: string;
  execPath: string;
  execArgv: string[];
  readonly arch: string;
  readonly platform: string;
  readonly pid: number;
  ppid: number;
  title: string;
  readonly version: string;
  readonly versions: ProcessVersions;
  readonly release: ProcessRelease;
  readonly cwd: () => string;
  readonly uptime: () => number;
  readonly threadCpuUsage: (previous?: CpuUsage) => CpuUsage;
  readonly exit: (code?: number | string | null) => never;
  readonly nextTick: unknown;
  readonly on: (event: string, listener: ProcessEventListener) => NativeProcess;
  readonly addListener: (
    event: string,
    listener: ProcessEventListener,
  ) => NativeProcess;
  readonly once: (
    event: string,
    listener: ProcessEventListener,
  ) => NativeProcess;
  readonly prependListener: (
    event: string,
    listener: ProcessEventListener,
  ) => NativeProcess;
  readonly prependOnceListener: (
    event: string,
    listener: ProcessEventListener,
  ) => NativeProcess;
  readonly off: (
    event: string,
    listener: ProcessEventListener,
  ) => NativeProcess;
  readonly removeListener: (
    event: string,
    listener: ProcessEventListener,
  ) => NativeProcess;
  readonly removeAllListeners: (event?: string) => NativeProcess;
  readonly listeners: (event: string) => ProcessEventListener[];
  readonly rawListeners: (event: string) => ProcessEventListener[];
  readonly listenerCount: (event: string) => number;
  readonly eventNames: () => string[];
  readonly setMaxListeners: (n: number) => NativeProcess;
  readonly getMaxListeners: () => number;
  readonly emit: (event: string, ...args: unknown[]) => boolean;
}

interface ProcessListenerRecord {
  readonly listener: ProcessEventListener;
  readonly once: boolean;
}

const eventListeners = new Map<string, ProcessListenerRecord[]>();
const registeredEventNames: string[] = [];
let maxListeners = 10;
let runtimeHooks: ProcessRuntimeHooks | undefined = undefined;
let storedExitCode: number | undefined = undefined;
let exitEventEmitted = false;
let processStartMs = monotonicMilliseconds();

export function installProcessRuntimeHooks(hooks: ProcessRuntimeHooks): void {
  runtimeHooks = hooks;
  if (
    hooks.startMonotonicMs !== undefined &&
    Number.isFinite(hooks.startMonotonicMs)
  ) {
    processStartMs = hooks.startMonotonicMs;
  }
}

function addProcessListener(
  event: string,
  listener: ProcessEventListener,
  onceFlag: boolean,
  prepend: boolean,
): NativeProcess {
  let list = eventListeners.get(event);
  if (list === undefined) {
    list = [];
    eventListeners.set(event, list);
    registeredEventNames.push(event);
  }
  const activeList = list;
  const hook = runtimeHooks?.onAddListener;
  if (hook !== undefined) {
    try {
      hook(event, activeList.length + 1);
    } catch (error) {
      if (activeList.length === 0) {
        eventListeners.delete(event);
        const idx = registeredEventNames.indexOf(event);
        if (idx >= 0) registeredEventNames.splice(idx, 1);
      }
      throw error;
    }
  }
  const record: ProcessListenerRecord = { listener, once: onceFlag };
  if (prepend) activeList.unshift(record);
  else activeList.push(record);
  if (event === "workerMessage")
    notifyWorkerMessageListeners(activeList.length);
  return processObject;
}

export function on(
  event: string,
  listener: ProcessEventListener,
): NativeProcess {
  return addProcessListener(event, listener, false, false);
}

export function addListener(
  event: string,
  listener: ProcessEventListener,
): NativeProcess {
  return addProcessListener(event, listener, false, false);
}

export function once(
  event: string,
  listener: ProcessEventListener,
): NativeProcess {
  return addProcessListener(event, listener, true, false);
}

export function prependListener(
  event: string,
  listener: ProcessEventListener,
): NativeProcess {
  return addProcessListener(event, listener, false, true);
}

export function prependOnceListener(
  event: string,
  listener: ProcessEventListener,
): NativeProcess {
  return addProcessListener(event, listener, true, true);
}

export function removeListener(
  event: string,
  listener: ProcessEventListener,
): NativeProcess {
  const list = eventListeners.get(event);
  if (list === undefined) return processObject;
  let removed = false;
  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i];
    if (entry !== undefined && entry.listener === listener) {
      list.splice(i, 1);
      removed = true;
      break;
    }
  }
  if (list.length === 0) {
    eventListeners.delete(event);
    const idx = registeredEventNames.indexOf(event);
    if (idx >= 0) registeredEventNames.splice(idx, 1);
  }
  if (removed) {
    if (event === "workerMessage") notifyWorkerMessageListeners(list.length);
    const hook = runtimeHooks?.onRemoveListener;
    if (hook !== undefined) hook(event, list.length);
  }
  return processObject;
}

export function off(
  event: string,
  listener: ProcessEventListener,
): NativeProcess {
  return removeListener(event, listener);
}

export function removeAllListeners(event?: string): NativeProcess {
  const hook = runtimeHooks?.onRemoveListener;
  if (event === undefined) {
    const names = eventNames();
    const hadWorkerMessage = eventListeners.has("workerMessage");
    eventListeners.clear();
    registeredEventNames.length = 0;
    if (hadWorkerMessage) notifyWorkerMessageListeners(0);
    if (hook !== undefined) {
      for (let i = 0; i < names.length; i++) {
        const name = names[i];
        if (name !== undefined) hook(name, 0);
      }
    }
  } else {
    const had = eventListeners.delete(event);
    const idx = registeredEventNames.indexOf(event);
    if (idx >= 0) registeredEventNames.splice(idx, 1);
    if (had && event === "workerMessage") notifyWorkerMessageListeners(0);
    if (had && hook !== undefined) hook(event, 0);
  }
  return processObject;
}

export function listeners(event: string): ProcessEventListener[] {
  const list = eventListeners.get(event);
  const out: ProcessEventListener[] = [];
  if (list === undefined) return out;
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (entry !== undefined) out.push(entry.listener);
  }
  return out;
}

export function rawListeners(event: string): ProcessEventListener[] {
  return listeners(event);
}

export function listenerCount(event: string): number {
  const list = eventListeners.get(event);
  return list === undefined ? 0 : list.length;
}

export function eventNames(): string[] {
  const names: string[] = [];
  for (let i = 0; i < registeredEventNames.length; i++) {
    const name = registeredEventNames[i];
    if (name !== undefined) names.push(name);
  }
  return names;
}

export function setMaxListeners(n: number): NativeProcess {
  if (typeof n !== "number" || Number.isNaN(n) || n < 0) {
    throw makeCodedError(
      "range",
      'The value of "n" is out of range. It must be >= 0. Received ' +
        String(n),
      "ERR_OUT_OF_RANGE",
    );
  }
  maxListeners = n;
  return processObject;
}

export function getMaxListeners(): number {
  return maxListeners;
}

export function emit(event: string, ...args: unknown[]): boolean {
  const list = eventListeners.get(event);
  if (list === undefined || list.length === 0) return false;
  const snapshot: ProcessListenerRecord[] = [];
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (entry !== undefined) snapshot.push(entry);
  }
  for (let i = 0; i < snapshot.length; i++) {
    const entry = snapshot[i];
    if (entry === undefined) continue;
    if (entry.once) removeListener(event, entry.listener);
    entry.listener(...args);
  }
  return true;
}

function readProcessArgv(): string[] {
  const count = processArgumentCount();
  const values: string[] = [];
  for (let index = 0; index < count; index++) {
    const value = processArgumentAt(index);
    if (value !== undefined) values.push(value);
  }
  const workerCount = workerProcessArgvCount();
  if (workerCount >= 0) {
    const out: string[] = [values[0] ?? ""];
    for (let i = 0; i < workerCount; i++) {
      const entry = workerProcessArgvAt(i);
      if (entry !== undefined) out.push(entry);
    }
    return out;
  }
  return values;
}

function readProcessExecArgv(): string[] {
  const workerCount = workerProcessExecArgvCount();
  if (workerCount >= 0) {
    const out: string[] = [];
    for (let i = 0; i < workerCount; i++) {
      const entry = workerProcessExecArgvAt(i);
      if (entry !== undefined) out.push(entry);
    }
    return out;
  }
  return [];
}

export const argv: string[] = readProcessArgv();
export const argv0: string = argv[0] ?? "";
export const execPath: string = argv0;
export const execArgv: string[] = readProcessExecArgv();
export const arch: string = processArchitecture();
export const platform: string = processPlatform();
export const pid: number = processId();
export const ppid: number = 0;
export const title: string = argv0;
export const version: string = "v26.13.1";
export const versions: ProcessVersions = { node: "26.13.1", tint: "0.0.0" };
export const release: ProcessRelease = {
  name: "node",
  lts: "Lithium",
  sourceUrl:
    "https://nodejs.org/download/release/v26.13.1/node-v26.13.1.tar.gz",
  headersUrl:
    "https://nodejs.org/download/release/v26.13.1/node-v26.13.1-headers.tar.gz",
};
export const nextTick: unknown = schedulingFunction("nextTick");

export function cwd(): string {
  return currentDirectory();
}

export function uptime(): number {
  const elapsed = (monotonicMilliseconds() - processStartMs) / 1000;
  return elapsed >= 0 ? elapsed : 0;
}

export function threadCpuUsage(previous?: CpuUsage): CpuUsage {
  const micros = Math.round((monotonicMilliseconds() - processStartMs) * 1000);
  if (previous === undefined) return { user: micros, system: 0 };
  return { user: micros - previous.user, system: -previous.system };
}

export function getStoredExitCode(): number | undefined {
  return storedExitCode;
}

export function setStoredExitCode(code: number | undefined): void {
  storedExitCode = code;
}

export function exit(code?: number | string | null): never {
  if (code !== undefined && code !== null) {
    const validated = validateExitCode(code);
    storedExitCode = validated;
    processObject.exitCode = validated;
  } else if (processObject.exitCode !== undefined) {
    storedExitCode = validateExitCode(processObject.exitCode);
  }
  const finalCode = storedExitCode ?? 0;
  if (!exitEventEmitted) {
    exitEventEmitted = true;
    try {
      emit("exit", finalCode);
    } catch (_ignored) {
      // Node terminates even if an exit listener throws.
    }
  }
  const terminator = runtimeHooks?.terminate;
  if (terminator !== undefined) terminator(finalCode);
  throw new Error("process.exit(" + String(finalCode) + ")");
}

const processObject: NativeProcess = {
  argv,
  exitCode: undefined,
  argv0,
  execPath,
  execArgv,
  arch,
  platform,
  pid,
  ppid,
  title,
  version,
  versions,
  release,
  cwd,
  uptime,
  threadCpuUsage,
  exit,
  nextTick,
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
};
function dispatchWarning(warning: unknown): boolean {
  return emit("warning", warning);
}
setProcessWarningDispatch(dispatchWarning);
export { processObject as default };
