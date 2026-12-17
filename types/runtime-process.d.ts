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
  export interface MemoryUsage {
    rss: number;
    heapTotal: number;
    heapUsed: number;
    external: number;
    arrayBuffers: number;
  }
  export interface ResourceUsage {
    userCPUTime: number;
    systemCPUTime: number;
    maxRSS: number;
    sharedMemorySize: number;
    unsharedDataSize: number;
    unsharedStackSize: number;
    minorPageFault: number;
    majorPageFault: number;
    swappedOut: number;
    fsRead: number;
    fsWrite: number;
    ipcSent: number;
    ipcReceived: number;
    signalsCount: number;
    voluntaryContextSwitches: number;
    involuntaryContextSwitches: number;
  }
  export interface ProcessRelease {
    readonly name: string;
    readonly lts: string;
    readonly sourceUrl: string;
    readonly headersUrl: string;
  }
  export interface EmitWarningOptions {
    readonly type?: string;
    readonly code?: string;
    readonly detail?: string;
    readonly ctor?: (...args: unknown[]) => unknown;
  }
  export interface HrtimeFn {
    (time?: [number, number]): [number, number];
    bigint(): bigint;
  }
  export interface MemoryUsageFn {
    (): MemoryUsage;
    rss(): number;
  }

  export const argv: string[];
  export const argv0: string;
  export const execPath: string;
  export const execArgv: string[];
  export const env: Record<string, string | undefined>;
  export const arch: string;
  export const platform: string;
  export const pid: number;
  export const ppid: number;
  export const title: string;
  export const version: string;
  export const versions: { readonly node: string; readonly tint: string };
  export const release: ProcessRelease;
  export function cwd(): string;
  export function chdir(directory: string): void;
  export function umask(mask?: number | string): number;
  export function kill(pid: number, signal?: string | number): true;
  export function getuid(): number;
  export function geteuid(): number;
  export function getgid(): number;
  export function getegid(): number;
  export function getgroups(): number[];
  export function abort(): never;
  export function exit(code?: number | string | null): never;
  export function reallyExit(code?: number | string | null): never;
  export function loadEnvFile(path?: string | URL | Uint8Array): void;
  export function getBuiltinModule(id: string): unknown;
  export function setUncaughtExceptionCaptureCallback(
    fn: ((err: unknown) => void) | null,
  ): void;
  export function hasUncaughtExceptionCaptureCallback(): boolean;
  export function setSourceMapsEnabled(val: boolean): void;
  export function getActiveResourcesInfo(): string[];
  export function constrainedMemory(): number;
  export function availableMemory(): number;
  export const features: Readonly<{
    inspector: boolean;
    debug: boolean;
    uv: boolean;
    ipv6: boolean;
    tls_alpn: boolean;
    tls_sni: boolean;
    tls_ocsp: boolean;
    tls: boolean;
    cached_builtins: boolean;
    require_module: boolean;
    typescript: string;
  }>;
  export function uptime(): number;
  export const hrtime: HrtimeFn;
  export const memoryUsage: MemoryUsageFn;
  export function cpuUsage(previous?: CpuUsage): CpuUsage;
  export function threadCpuUsage(previous?: CpuUsage): CpuUsage;
  export function resourceUsage(): ResourceUsage;
  export function emitWarning(
    warning: string | Error,
    typeOrOptions?: string | EmitWarningOptions,
    code?: string,
  ): void;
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
  export function prependListener(
    event: string,
    listener: ProcessEventListener,
  ): typeof process;
  export function prependOnceListener(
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
  export function rawListeners(event: string): ProcessEventListener[];
  export function listenerCount(event: string): number;
  export function eventNames(): string[];
  export function setMaxListeners(n: number): typeof process;
  export function getMaxListeners(): number;
  export function emit(event: string, ...args: unknown[]): boolean;
  const process: {
    argv: typeof argv;
    argv0: typeof argv0;
    execPath: typeof execPath;
    execArgv: typeof execArgv;
    env: typeof env;
    arch: typeof arch;
    platform: typeof platform;
    pid: typeof pid;
    ppid: typeof ppid;
    title: typeof title;
    version: typeof version;
    versions: typeof versions;
    release: typeof release;
    get exitCode(): number | undefined;
    set exitCode(value: number | string | null | undefined);
    cwd: typeof cwd;
    chdir: typeof chdir;
    umask: typeof umask;
    kill: typeof kill;
    getuid: typeof getuid;
    geteuid: typeof geteuid;
    getgid: typeof getgid;
    getegid: typeof getegid;
    getgroups: typeof getgroups;
    abort: typeof abort;
    exit: typeof exit;
    reallyExit: typeof reallyExit;
    loadEnvFile: typeof loadEnvFile;
    getBuiltinModule: typeof getBuiltinModule;
    setUncaughtExceptionCaptureCallback: typeof setUncaughtExceptionCaptureCallback;
    hasUncaughtExceptionCaptureCallback: typeof hasUncaughtExceptionCaptureCallback;
    readonly sourceMapsEnabled: boolean;
    setSourceMapsEnabled: typeof setSourceMapsEnabled;
    getActiveResourcesInfo: typeof getActiveResourcesInfo;
    constrainedMemory: typeof constrainedMemory;
    availableMemory: typeof availableMemory;
    features: typeof features;
    uptime: typeof uptime;
    hrtime: typeof hrtime;
    memoryUsage: typeof memoryUsage;
    cpuUsage: typeof cpuUsage;
    threadCpuUsage: typeof threadCpuUsage;
    resourceUsage: typeof resourceUsage;
    emitWarning: typeof emitWarning;
    nextTick: typeof nextTick;
    on: typeof on;
    addListener: typeof addListener;
    once: typeof once;
    prependListener: typeof prependListener;
    prependOnceListener: typeof prependOnceListener;
    off: typeof off;
    removeListener: typeof removeListener;
    removeAllListeners: typeof removeAllListeners;
    listeners: typeof listeners;
    rawListeners: typeof rawListeners;
    listenerCount: typeof listenerCount;
    eventNames: typeof eventNames;
    setMaxListeners: typeof setMaxListeners;
    getMaxListeners: typeof getMaxListeners;
    emit: typeof emit;
    readonly stdin: typeof stdin;
    readonly stdout: typeof stdout;
    readonly stderr: typeof stderr;
  };
  export default process;
}
