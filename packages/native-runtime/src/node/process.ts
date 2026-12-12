/** Explicitly imported process state for the current native program.
 *
 * In a standalone Tint native executable, `argv` reflects the OS `argc`/`argv`
 * vector passed to `main(argc, argv)`: `argv[0]` is the executable path and
 * `argv[1..]` are the command-line arguments (matching POSIX `argv`, Tint's
 * self-hosted CLI, and `node -e`, whereas `node script.js arg1` inserts the
 * script path at `argv[1]` so user arguments start at `argv[2]`).
 *
 * `exitCode` starts as `undefined` (exiting `0` when unset); assigning an
 * integer such as `process.exitCode = 42` sets the native process exit status
 * unless overridden by an uncaught error or unsettled top-level promise. */
import {
  processArgumentAt,
  processArgumentCount,
  processArchitecture,
  processId,
  processPlatform,
} from "./process-host.ts";
import { currentDirectory } from "./path-cwd.ts";
import { monotonicMilliseconds } from "../intrinsics/clock.ts";
import { schedulingFunction, setProcessWarningEmitter } from "./scheduling.ts";

export interface EmitWarningOptions {
  readonly type?: string;
  readonly code?: string;
  readonly detail?: string;
  readonly ctor?: (...args: unknown[]) => unknown;
}

export interface CpuUsage {
  user: number;
  system: number;
}

export interface ProcessVersions {
  readonly node: string;
  readonly tint: string;
}

export type ProcessEventListener = (...args: unknown[]) => void;

export interface NativeProcess {
  argv: string[];
  exitCode: number | undefined;
  readonly argv0: string;
  readonly execPath: string;
  readonly arch: string;
  readonly platform: string;
  readonly pid: number;
  readonly version: string;
  readonly versions: ProcessVersions;
  readonly cwd: () => string;
  readonly uptime: () => number;
  readonly threadCpuUsage: (previous?: CpuUsage) => CpuUsage;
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
  readonly listenerCount: (event: string) => number;
  readonly emit: (event: string, ...args: unknown[]) => boolean;
  readonly emitWarning: (
    warning: string | Error,
    typeOrOptions?: string | EmitWarningOptions,
    code?: string,
  ) => void;
}

interface ProcessListenerRecord {
  readonly listener: ProcessEventListener;
  readonly once: boolean;
}

const eventListeners = new Map<string, ProcessListenerRecord[]>();

function addProcessListener(
  event: string,
  listener: ProcessEventListener,
  onceFlag: boolean,
): NativeProcess {
  let list = eventListeners.get(event);
  if (list === undefined) {
    list = [];
    eventListeners.set(event, list);
  }
  list.push({ listener, once: onceFlag });
  return processObject;
}

export function on(
  event: string,
  listener: ProcessEventListener,
): NativeProcess {
  return addProcessListener(event, listener, false);
}

export function addListener(
  event: string,
  listener: ProcessEventListener,
): NativeProcess {
  return addProcessListener(event, listener, false);
}

export function once(
  event: string,
  listener: ProcessEventListener,
): NativeProcess {
  return addProcessListener(event, listener, true);
}

export function removeListener(
  event: string,
  listener: ProcessEventListener,
): NativeProcess {
  const list = eventListeners.get(event);
  if (list === undefined) return processObject;
  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i];
    if (entry !== undefined && entry.listener === listener) {
      list.splice(i, 1);
      break;
    }
  }
  if (list.length === 0) eventListeners.delete(event);
  return processObject;
}

export function off(
  event: string,
  listener: ProcessEventListener,
): NativeProcess {
  return removeListener(event, listener);
}

export function removeAllListeners(event?: string): NativeProcess {
  if (event === undefined) eventListeners.clear();
  else eventListeners.delete(event);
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

export function listenerCount(event: string): number {
  const list = eventListeners.get(event);
  return list === undefined ? 0 : list.length;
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
  return values;
}

export const argv: string[] = readProcessArgv();
export const argv0: string = argv[0] ?? "";
export const execPath: string = argv0;
export const arch: string = processArchitecture();
export const platform: string = processPlatform();
export const pid: number = processId();
export const version: string = "v24.0.0";
export const versions: ProcessVersions = { node: "24.0.0", tint: "0.0.0" };
export const nextTick: unknown = schedulingFunction("nextTick");
const started = monotonicMilliseconds();
export function cwd(): string {
  return currentDirectory();
}
export function uptime(): number {
  return (monotonicMilliseconds() - started) / 1000;
}
export function threadCpuUsage(previous?: CpuUsage): CpuUsage {
  const micros = Math.round((monotonicMilliseconds() - started) * 1000);
  if (previous === undefined) return { user: micros, system: 0 };
  return { user: micros - previous.user, system: -previous.system };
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
      globalProc !== processObject &&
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

const processObject: NativeProcess = {
  argv,
  exitCode: undefined,
  argv0,
  execPath,
  arch,
  platform,
  pid,
  version,
  versions,
  cwd,
  uptime,
  threadCpuUsage,
  nextTick,
  on,
  addListener,
  once,
  off,
  removeListener,
  removeAllListeners,
  listeners,
  listenerCount,
  emit,
  emitWarning,
};
setProcessWarningEmitter(emitWarning);
export { processObject as default };
