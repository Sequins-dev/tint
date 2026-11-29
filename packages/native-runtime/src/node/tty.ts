import { Buffer } from "node:buffer";
import {
  terminal,
  terminalRaw,
  terminalSize,
  terminalState,
  terminalWindow,
  pollProcess,
} from "./posix-process.ts";
import { checked, fd } from "./fs-common.ts";
import { readSync, writeSync } from "./fs-sync.ts";
import { Readable, Writable, type Completion } from "./stream.ts";
import {
  clearLine,
  clearScreenDown,
  cursorTo,
  moveCursor,
} from "./readline.ts";

export function isatty(value: unknown): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 2147483647 &&
    terminal(value)
  );
}

export class ReadStream extends Readable<Buffer> {
  readonly isTTY = true;
  isRaw = false;
  readonly fd: number;
  #normal: Uint8Array | undefined;
  constructor(descriptor: number, options: { highWaterMark?: number } = {}) {
    super(options);
    this.fd = fd(descriptor);
    checked(
      terminalState(this.fd, new Uint8Array(terminalSize()), false),
      "uv_tty_init",
    );
  }
  setRawMode(mode: boolean | "raw" | "io"): ReadStream {
    if (mode) {
      if (this.#normal === undefined) {
        const previous = new Uint8Array(terminalSize());
        checked(terminalState(this.fd, previous, false), "tcgetattr");
        this.#normal = previous;
      }
      checked(terminalRaw(this.fd, this.#normal.slice()), "tcsetattr");
    } else if (this.#normal !== undefined) {
      checked(terminalState(this.fd, this.#normal, true), "tcsetattr");
      this.#normal = undefined;
    }
    this.isRaw = Boolean(mode);
    return this;
  }
  override _read(size: number): void {
    const attempt = (): void => {
      if (this.destroyed) return;
      try {
        if (checked(pollProcess(this.fd, false, 0), "poll") === 0) {
          setTimeout(attempt, 10);
          return;
        }
        const bytes = Buffer.alloc(Math.max(size, 1));
        const count = readSync(this.fd, bytes);
        this.push(
          count === 0
            ? null
            : Buffer.from(bytes.buffer, bytes.byteOffset, count),
        );
      } catch (error) {
        this.destroy(error instanceof Error ? error : new Error(String(error)));
      }
    };
    setTimeout(attempt, 0);
  }
  override _destroy(error: Error | null, done: Completion): void {
    if (this.isRaw) {
      try {
        this.setRawMode(false);
      } catch (err) {
        done(error ?? (err instanceof Error ? err : new Error(String(err))));
        return;
      }
    }
    done(error);
  }
}

type Environment = Record<string, string | undefined>;
export class WriteStream extends Writable {
  readonly isTTY = true;
  readonly fd: number;
  columns: number | undefined;
  rows: number | undefined;
  #timer: TintTimerHandle | undefined;
  constructor(descriptor: number) {
    super();
    this.fd = fd(descriptor);
    checked(
      terminalState(this.fd, new Uint8Array(terminalSize()), false),
      "uv_tty_init",
    );
    this.#refresh(false);
    this.#timer = setInterval(() => this.#refresh(true), 100);
    this.#timer.unref();
  }
  #refresh(emit: boolean): void {
    const data = new Uint8Array(8);
    if (terminalWindow(this.fd, data) < 0) return;
    const view = new DataView(data.buffer);
    const columns = view.getUint32(0, true);
    const rows = view.getUint32(4, true);
    if (columns === this.columns && rows === this.rows) return;
    this.columns = columns;
    this.rows = rows;
    if (emit) this.emit("resize");
  }
  override _write(chunk: unknown, _encoding: string, done: Completion): void {
    try {
      if (!(chunk instanceof Uint8Array))
        throw new TypeError("Expected a byte stream chunk");
      let offset = 0;
      while (offset < chunk.length) {
        const count = writeSync(this.fd, chunk, offset);
        if (count === 0) throw new Error("Terminal write made no progress");
        offset += count;
      }
    } catch (error) {
      done(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    done();
  }
  override _destroy(error: Error | null, done: Completion): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    done(error);
  }
  getWindowSize(): [number | undefined, number | undefined] {
    return [this.columns, this.rows];
  }
  clearLine(dir: number, callback?: Completion): boolean {
    return clearLine(this, dir, callback);
  }
  clearScreenDown(callback?: Completion): boolean {
    return clearScreenDown(this, callback);
  }
  cursorTo(x: number, y?: number | Completion, callback?: Completion): boolean {
    return cursorTo(this, x, y, callback);
  }
  moveCursor(dx: number, dy: number, callback?: Completion): boolean {
    return moveCursor(this, dx, dy, callback);
  }
  getColorDepth(env: Environment = {}): number {
    const force = env.FORCE_COLOR;
    if (force !== undefined) {
      if (force === "0" || force === "false") return 1;
      return force === "3" ? 24 : force === "2" ? 8 : 4;
    }
    if (
      env.NO_COLOR !== undefined ||
      env.NODE_DISABLE_COLORS !== undefined ||
      env.TERM === "dumb"
    )
      return 1;
    if (env.COLORTERM === "truecolor" || env.COLORTERM === "24bit") return 24;
    return env.TERM?.includes("256color") === true ? 8 : 4;
  }
  hasColors(count?: number | Environment, env?: Environment): boolean {
    return (
      2 ** this.getColorDepth(typeof count === "object" ? count : env) >=
      (typeof count === "number" ? count : 16)
    );
  }
}

export default { isatty, ReadStream, WriteStream };
