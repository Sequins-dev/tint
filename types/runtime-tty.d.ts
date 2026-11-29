declare module "node:tty" {
  import type { Buffer } from "node:buffer";
  import { Readable, Writable, type Completion } from "node:stream";
  export function isatty(fd: number): boolean;
  export class ReadStream extends Readable<Buffer> {
    constructor(fd: number, options?: { highWaterMark?: number });
    readonly fd: number;
    readonly isTTY: true;
    readonly isRaw: boolean;
    setRawMode(mode: boolean | "raw" | "io"): this;
  }
  type Environment = Record<string, string | undefined>;
  export class WriteStream extends Writable {
    constructor(fd: number);
    readonly fd: number;
    readonly isTTY: true;
    readonly columns: number | undefined;
    readonly rows: number | undefined;
    on: Writable["on"] & ((event: "resize", listener: () => void) => this);
    once: Writable["once"] & ((event: "resize", listener: () => void) => this);
    getWindowSize(): [columns: number | undefined, rows: number | undefined];
    clearLine(direction: -1 | 0 | 1, callback?: Completion): boolean;
    clearScreenDown(callback?: Completion): boolean;
    cursorTo(
      x: number,
      y?: number | Completion,
      callback?: Completion,
    ): boolean;
    moveCursor(dx: number, dy: number, callback?: Completion): boolean;
    getColorDepth(env?: Environment): number;
    hasColors(count?: number | Environment, env?: Environment): boolean;
  }
  const tty: Omit<typeof import("node:tty"), "default">;
  export default tty;
}
