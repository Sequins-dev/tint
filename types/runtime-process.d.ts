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

  export const argv: string[];
  export const argv0: string;
  export const arch: string;
  export const platform: string;
  export const pid: number;
  export function cwd(): string;
  export function uptime(): number;
  export function nextTick<Args extends unknown[]>(
    callback: (...args: Args) => void,
    ...args: Args
  ): void;
  const process: {
    argv: typeof argv;
    argv0: typeof argv0;
    arch: typeof arch;
    platform: typeof platform;
    pid: typeof pid;
    exitCode: number | undefined;
    cwd: typeof cwd;
    uptime: typeof uptime;
    nextTick: typeof nextTick;
    readonly stdin: typeof stdin;
    readonly stdout: typeof stdout;
    readonly stderr: typeof stderr;
  };
  export default process;
}
