declare module "node:process" {
  import type { Buffer } from "node:buffer";
  import type { Readable, Writable } from "node:stream";

  export interface StandardInput extends Readable<Buffer> {
    readonly fd: 0;
    readonly isTTY?: true;
    readonly isRaw?: boolean;
    setRawMode?(mode: boolean): this;
    ref(): this;
    unref(): this;
  }
  export interface StandardOutput extends Writable<string | Uint8Array> {
    readonly fd: 1 | 2;
    readonly isTTY?: true;
    readonly columns?: number;
    readonly rows?: number;
  }
  export const stdin: StandardInput;
  export const stdout: StandardOutput & { readonly fd: 1 };
  export const stderr: StandardOutput & { readonly fd: 2 };

  export interface CpuUsage {
    user: number;
    system: number;
  }
  export const argv: string[];
  export const argv0: string;
  export const execPath: string;
  export const env: Record<string, string | undefined>;
  export const arch: string;
  export const platform: string;
  export const pid: number;
  export const version: string;
  export const versions: { readonly node: string; readonly tint: string };
  export function cwd(): string;
  export function uptime(): number;
  export function threadCpuUsage(previous?: CpuUsage): CpuUsage;
  export function nextTick<Args extends unknown[]>(
    callback: (...args: Args) => void,
    ...args: Args
  ): void;
  export type ProcessEventListener = (...args: unknown[]) => void;
  export function on(
    event: string,
    listener: ProcessEventListener,
  ): typeof process;
  export function addListener(
    event: string,
    listener: ProcessEventListener,
  ): typeof process;
  export function once(
    event: string,
    listener: ProcessEventListener,
  ): typeof process;
  export function off(
    event: string,
    listener: ProcessEventListener,
  ): typeof process;
  export function removeListener(
    event: string,
    listener: ProcessEventListener,
  ): typeof process;
  export function removeAllListeners(event?: string): typeof process;
  export function listeners(event: string): ProcessEventListener[];
  export function listenerCount(event: string): number;
  export function emit(event: string, ...args: unknown[]): boolean;
  const process: {
    argv: typeof argv;
    argv0: typeof argv0;
    execPath: typeof execPath;
    env: typeof env;
    arch: typeof arch;
    platform: typeof platform;
    pid: typeof pid;
    version: typeof version;
    versions: typeof versions;
    exitCode: number | undefined;
    cwd: typeof cwd;
    uptime: typeof uptime;
    threadCpuUsage: typeof threadCpuUsage;
    nextTick: typeof nextTick;
    on: typeof on;
    addListener: typeof addListener;
    once: typeof once;
    off: typeof off;
    removeListener: typeof removeListener;
    removeAllListeners: typeof removeAllListeners;
    listeners: typeof listeners;
    listenerCount: typeof listenerCount;
    emit: typeof emit;
    readonly stdin: typeof stdin;
    readonly stdout: typeof stdout;
    readonly stderr: typeof stderr;
  };
  export default process;
}
