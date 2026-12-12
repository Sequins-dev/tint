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
import { schedulingFunction, setProcessWarningDispatch } from "./scheduling.ts";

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
};
function dispatchWarning(warning: unknown): boolean {
  return emit("warning", warning);
}
setProcessWarningDispatch(dispatchWarning);
export { processObject as default };
