declare module "node:child_process" {
  import type { Buffer } from "node:buffer";
  import { EventEmitter } from "node:events";
  import type { Readable, Writable } from "node:stream";

  export type Stdio = "pipe" | "ignore" | "inherit" | number | null | undefined;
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
  interface ChildEvents {
    spawn: [];
    exit: [code: number | null, signal: string | null];
    close: [code: number | null, signal: string | null];
    error: [error: Error];
  }
  export class ChildProcess extends EventEmitter<ChildEvents> {
    constructor();
    readonly pid: number | undefined;
    readonly exitCode: number | null;
    readonly signalCode: string | null;
    readonly killed: boolean;
    readonly stdin: Writable | null;
    readonly stdout: Readable<Buffer> | null;
    readonly stderr: Readable<Buffer> | null;
    kill(signal?: number | string): boolean;
    ref(): this;
    unref(): this;
    [Symbol.dispose](): void;
  }
  export interface SpawnSyncResult<T extends Buffer | string = Buffer> {
    pid: number;
    status: number | null;
    signal: string | null;
    output: (T | null)[];
    stdout: T | null;
    stderr: T | null;
    error?: Error;
  }
  export function spawn(command: string, options?: SpawnOptions): ChildProcess;
  export function spawn(
    command: string,
    args: readonly string[],
    options?: SpawnOptions,
  ): ChildProcess;
  export function spawnSync(
    command: string,
    options?: SpawnOptions & { encoding?: "buffer" },
  ): SpawnSyncResult<Buffer>;
  export function spawnSync(
    command: string,
    args: readonly string[],
    options?: SpawnOptions & { encoding?: "buffer" },
  ): SpawnSyncResult<Buffer>;
  export function spawnSync(
    command: string,
    options: SpawnOptions & { encoding: string },
  ): SpawnSyncResult<string>;
  export function spawnSync(
    command: string,
    args: readonly string[],
    options: SpawnOptions & { encoding: string },
  ): SpawnSyncResult<string>;
  export function spawnSync(
    command: string,
    args?: readonly string[] | SpawnOptions,
    options?: SpawnOptions,
  ): SpawnSyncResult<Buffer | string>;
  export type ExecCallback<T extends Buffer | string = string> = (
    error: Error | null,
    stdout: T,
    stderr: T,
  ) => void;
  export function exec(command: string, callback?: ExecCallback): ChildProcess;
  export function exec(
    command: string,
    options: SpawnOptions & { encoding: "buffer" },
    callback?: ExecCallback<Buffer>,
  ): ChildProcess;
  export function exec(
    command: string,
    options: SpawnOptions,
    callback?: ExecCallback,
  ): ChildProcess;
  export function execFile(file: string, callback?: ExecCallback): ChildProcess;
  export function execFile(
    file: string,
    args: readonly string[],
    callback?: ExecCallback,
  ): ChildProcess;
  export function execFile(
    file: string,
    options: SpawnOptions & { encoding: "buffer" },
    callback?: ExecCallback<Buffer>,
  ): ChildProcess;
  export function execFile(
    file: string,
    args: readonly string[],
    options: SpawnOptions & { encoding: "buffer" },
    callback?: ExecCallback<Buffer>,
  ): ChildProcess;
  export function execFile(
    file: string,
    options: SpawnOptions,
    callback?: ExecCallback,
  ): ChildProcess;
  export function execFile(
    file: string,
    args: readonly string[],
    options: SpawnOptions,
    callback?: ExecCallback,
  ): ChildProcess;
  export function execSync(
    command: string,
    options?: SpawnOptions & { encoding?: "buffer" },
  ): Buffer;
  export function execSync(
    command: string,
    options: SpawnOptions & { encoding: string },
  ): string;
  export function execFileSync(
    file: string,
    options?: SpawnOptions & { encoding?: "buffer" },
  ): Buffer;
  export function execFileSync(
    file: string,
    args: readonly string[],
    options?: SpawnOptions & { encoding?: "buffer" },
  ): Buffer;
  export function execFileSync(
    file: string,
    options: SpawnOptions & { encoding: string },
  ): string;
  export function execFileSync(
    file: string,
    args: readonly string[],
    options: SpawnOptions & { encoding: string },
  ): string;
  const childProcess: Omit<typeof import("node:child_process"), "default">;
  export default childProcess;
}
