import {
  readEnvironmentText,
  terminal,
  terminalRaw,
  terminalSize,
  terminalState,
  terminalWindow,
} from "./posix-process.ts";
import { checked } from "./fs-common.ts";
import { invalidArgument, outOfRange } from "./coded-errors.ts";
import process from "./process.ts";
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

const COLORS_2 = 1;
const COLORS_16 = 4;
const COLORS_256 = 8;
const COLORS_16m = 24;

const TERM_ENVS: ReadonlyMap<string, number> = new Map<string, number>([
  ["eterm", COLORS_16],
  ["cons25", COLORS_16],
  ["console", COLORS_16],
  ["cygwin", COLORS_16],
  ["dtterm", COLORS_16],
  ["gnome", COLORS_16],
  ["hurd", COLORS_16],
  ["jfbterm", COLORS_16],
  ["konsole", COLORS_16],
  ["kterm", COLORS_16],
  ["mlterm", COLORS_16],
  ["mosh", COLORS_16m],
  ["putty", COLORS_16],
  ["st", COLORS_16],
  ["rxvt-unicode-24bit", COLORS_16m],
  ["terminator", COLORS_16m],
  ["xterm-kitty", COLORS_16m],
]);

const CI_ENVS_MAP: ReadonlyMap<string, number> = new Map<string, number>([
  ["APPVEYOR", COLORS_256],
  ["BUILDKITE", COLORS_256],
  ["CIRCLECI", COLORS_16m],
  ["DRONE", COLORS_256],
  ["GITEA_ACTIONS", COLORS_16m],
  ["GITHUB_ACTIONS", COLORS_16m],
  ["GITLAB_CI", COLORS_256],
  ["TRAVIS", COLORS_256],
]);

const TERM_ENVS_REG_EXP: readonly RegExp[] = [
  /ansi/,
  /color/,
  /linux/,
  /direct/,
  /^con[0-9]*x[0-9]/,
  /^rxvt/,
  /^screen/,
  /^xterm/,
  /^vt100/,
  /^vt220/,
];

const TEAMCITY_VERSION_RE = /^(9\.(0*[1-9]\d*)\.|\d{2,}\.)/;
const ITERM_PRE_V3_RE = /^[0-2]\./;
const TRUECOLOR_RE = /truecolor/;
const XTERM_256_RE = /^xterm-256/;

let fallbackEnv: Environment | undefined = undefined;
let warnedDeactivatedColors = false;

function defaultProcessEnv(): object {
  const existing: unknown = Reflect.get(process, "env");
  if (typeof existing === "object" && existing !== null) return existing;
  const globalProc: unknown = Reflect.get(globalThis, "process");
  if (typeof globalProc === "object" && globalProc !== null) {
    const globalEnv: unknown = Reflect.get(globalProc, "env");
    if (typeof globalEnv === "object" && globalEnv !== null) return globalEnv;
  }
  if (fallbackEnv === undefined) {
    const parsed: Environment = {};
    const raw = readEnvironmentText();
    if (raw.length > 0) {
      for (const entry of raw.split("\0")) {
        const eq = entry.indexOf("=");
        if (eq > 0) parsed[entry.slice(0, eq)] = entry.slice(eq + 1);
      }
    }
    fallbackEnv = parsed;
  }
  return fallbackEnv;
}

function emitWarningMessage(message: string): void {
  const emit: unknown = Reflect.get(process, "emitWarning");
  if (typeof emit === "function") {
    Reflect.apply(emit, process, [message, "Warning"]);
    return;
  }
  const globalProc: unknown = Reflect.get(globalThis, "process");
  if (typeof globalProc === "object" && globalProc !== null) {
    const globalEmit: unknown = Reflect.get(globalProc, "emitWarning");
    if (typeof globalEmit === "function") {
      Reflect.apply(globalEmit, globalProc, [message, "Warning"]);
      return;
    }
  }
  console.error("(node:" + String(process.pid) + ") Warning: " + message);
}

function warnOnDeactivatedColors(env: object): void {
  if (warnedDeactivatedColors) return;
  let name = "";
  const disableColors: unknown = Reflect.get(env, "NODE_DISABLE_COLORS");
  if (disableColors !== undefined && disableColors !== "")
    name = "NODE_DISABLE_COLORS";
  const noColor: unknown = Reflect.get(env, "NO_COLOR");
  if (noColor !== undefined && noColor !== "") {
    if (name !== "") name += "' and '";
    name += "NO_COLOR";
  }
  if (name !== "") {
    emitWarningMessage(
      "The '" +
        name +
        "' env is ignored due to the 'FORCE_COLOR' env being set.",
    );
    warnedDeactivatedColors = true;
  }
}

function windowsColorDepth(): number {
  return COLORS_16;
}

function validateCountInteger(value: unknown): number {
  if (typeof value !== "number")
    throw invalidArgument("count", "of type number", value);
  if (!Number.isInteger(value)) throw outOfRange("count", "an integer", value);
  if (value < 2 || value > Number.MAX_SAFE_INTEGER) {
    throw outOfRange(
      "count",
      ">= 2 && <= " + String(Number.MAX_SAFE_INTEGER),
      value,
    );
  }
  return value;
}

function getColorDepth(env: object = defaultProcessEnv()): number {
  const forceColor: unknown = Reflect.get(env, "FORCE_COLOR");
  if (forceColor !== undefined) {
    switch (forceColor) {
      case "":
      case "1":
      case "true":
        warnOnDeactivatedColors(env);
        return COLORS_16;
      case "2":
        warnOnDeactivatedColors(env);
        return COLORS_256;
      case "3":
        warnOnDeactivatedColors(env);
        return COLORS_16m;
      default:
        return COLORS_2;
    }
  }

  const disableColors: unknown = Reflect.get(env, "NODE_DISABLE_COLORS");
  const noColor: unknown = Reflect.get(env, "NO_COLOR");
  const term: unknown = Reflect.get(env, "TERM");
  if (
    (disableColors !== undefined && disableColors !== "") ||
    (noColor !== undefined && noColor !== "") ||
    term === "dumb"
  ) {
    return COLORS_2;
  }

  if (process.platform === "win32") return windowsColorDepth();

  if (Reflect.get(env, "TMUX")) return COLORS_16m;

  if (Object.hasOwn(env, "TF_BUILD") && Object.hasOwn(env, "AGENT_NAME"))
    return COLORS_16;

  if (Object.hasOwn(env, "CI")) {
    for (const [envName, colors] of CI_ENVS_MAP) {
      if (Object.hasOwn(env, envName)) return colors;
    }
    if (Reflect.get(env, "CI_NAME") === "codeship") return COLORS_256;
    return COLORS_2;
  }

  if ("TEAMCITY_VERSION" in env) {
    return TEAMCITY_VERSION_RE.test(
      String(Reflect.get(env, "TEAMCITY_VERSION")),
    )
      ? COLORS_16
      : COLORS_2;
  }

  switch (Reflect.get(env, "TERM_PROGRAM")) {
    case "iTerm.app": {
      const version: unknown = Reflect.get(env, "TERM_PROGRAM_VERSION");
      if (!version || ITERM_PRE_V3_RE.test(String(version))) {
        return COLORS_256;
      }
      return COLORS_16m;
    }
    case "HyperTerm":
    case "MacTerm":
      return COLORS_16m;
    case "Apple_Terminal":
      return COLORS_256;
  }

  const colorTerm: unknown = Reflect.get(env, "COLORTERM");
  if (colorTerm === "truecolor" || colorTerm === "24bit") return COLORS_16m;

  if (term) {
    const termText = String(term);
    if (TRUECOLOR_RE.test(termText)) return COLORS_16m;
    if (XTERM_256_RE.test(termText)) return COLORS_256;
    const termEnv = termText.toLowerCase();
    const mapped = TERM_ENVS.get(termEnv);
    if (mapped !== undefined) return mapped;
    for (const pattern of TERM_ENVS_REG_EXP) {
      if (pattern.test(termEnv)) return COLORS_16;
    }
  }

  if (colorTerm) return COLORS_16;
  return COLORS_2;
}

function hasColors(count?: unknown, env?: object): boolean {
  let targetCount: number;
  let targetEnv: object | undefined = env;
  if (
    targetEnv === undefined &&
    (count === undefined || (typeof count === "object" && count !== null))
  ) {
    targetEnv = count === undefined ? undefined : count;
    targetCount = 16;
  } else {
    targetCount = validateCountInteger(count);
  }
  return targetCount <= 2 ** getColorDepth(targetEnv);
}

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
  getColorDepth(env?: Environment): number {
    return getColorDepth(env);
  }
  hasColors(count?: unknown, env?: Environment): boolean {
    return hasColors(count, env);
  }
}

export default { isatty, ReadStream, WriteStream };
