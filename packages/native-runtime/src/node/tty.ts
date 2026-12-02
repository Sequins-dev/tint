import {
  terminal,
  terminalRaw,
  terminalSize,
  terminalState,
  terminalWindow,
} from "./posix-process.ts";
import { checked } from "./fs-common.ts";
import { type Completion } from "./stream.ts";
import {
  DescriptorReadable,
  DescriptorWritable,
} from "./descriptor-streams.ts";
import { watchSignal, type Watch } from "./net-readiness.ts";
import {
  clearLine,
  clearScreenDown,
  cursorTo,
  moveCursor,
} from "./readline.ts";

// SIGWINCH is 28 on Darwin, Linux arm64, and Linux x86-64.
const SIGWINCH = 28;
const resizeListeners = new Set<() => void>();
let winchWatch: Watch | undefined = undefined;

function subscribeWinch(listener: () => void): void {
  resizeListeners.add(listener);
  if (winchWatch === undefined) {
    try {
      winchWatch = watchSignal(SIGWINCH, () => {
        for (const callback of resizeListeners) callback();
      });
      winchWatch.unref();
    } catch {
      winchWatch = undefined;
    }
  }
}

function unsubscribeWinch(listener: () => void): void {
  resizeListeners.delete(listener);
  if (resizeListeners.size === 0 && winchWatch !== undefined) {
    const current = winchWatch;
    winchWatch = undefined;
    current.close();
  }
}

export function isatty(value: unknown): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 2147483647 &&
    terminal(value)
  );
}

export class ReadStream extends DescriptorReadable {
  override readonly isTTY = true;
  isRaw = false;
  #normal: Uint8Array | undefined;
  constructor(descriptor: number, options: { highWaterMark?: number } = {}) {
    super(descriptor, options);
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
  override _destroy(error: Error | null, done: Completion): void {
    if (this.isRaw) {
      try {
        this.setRawMode(false);
      } catch (err) {
        super._destroy(
          error ?? (err instanceof Error ? err : new Error(String(err))),
          done,
        );
        return;
      }
    }
    super._destroy(error, done);
  }
}

type Environment = Record<string, string | undefined>;
export class WriteStream extends DescriptorWritable {
  override readonly isTTY = true;
  columns: number | undefined;
  rows: number | undefined;
  #onWinch: (() => void) | undefined = undefined;
  constructor(descriptor: number, inherited: boolean = false) {
    super(descriptor, inherited);
    checked(
      terminalState(this.fd, new Uint8Array(terminalSize()), false),
      "uv_tty_init",
    );
    this.#refresh(false);
    const onWinch = (): void => this.#refresh(true);
    this.#onWinch = onWinch;
    subscribeWinch(onWinch);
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
  override _destroy(error: Error | null, done: Completion): void {
    if (this.#onWinch !== undefined) {
      unsubscribeWinch(this.#onWinch);
      this.#onWinch = undefined;
    }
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
