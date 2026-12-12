import { invalidArgument, outOfRange } from "./coded-errors.ts";
import { channel, type Channel } from "./diagnostics-channel.ts";
import { processId } from "./process-host.ts";
import { schedulingFunction } from "./scheduling.ts";
import {
  formatWithOptions,
  inspect,
  type InspectOptions,
} from "./util-inspect.ts";

interface Writer {
  write(text: string): unknown;
}
interface ConsoleOptions {
  readonly stdout: Writer;
  readonly stderr?: Writer;
  readonly ignoreErrors?: boolean;
  readonly colorMode?: boolean | "auto";
  readonly inspectOptions?: InspectOptions | Map<Writer, InspectOptions>;
  readonly groupIndentation?: number;
}

const monotonicClock = schedulingFunction("monotonicTime");

function highResNow(): number {
  if (typeof monotonicClock === "function") {
    const value: unknown = Reflect.apply(monotonicClock, undefined, []);
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return Date.now();
}

function isWriter(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "write") === "function"
  );
}
function toLabel(value: unknown): string {
  if (typeof value === "symbol")
    throw invalidArgument("label", "convertible to a string", value);
  return String(value);
}

function formatTime(ms: number): string {
  if (ms < 0) ms = 0;
  if (ms < 1000) return String(Number(ms.toFixed(3))) + "ms";
  if (ms < 60000) return String(Number((ms / 1000).toFixed(3))) + "s";
  const totalSeconds = Math.floor(ms / 1000);
  const remMs = Math.round(ms - totalSeconds * 1000);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  const msStr = String(remMs).padStart(3, "0");
  const secStr = String(seconds).padStart(2, "0");
  if (hours > 0) {
    return (
      String(hours) +
      ":" +
      String(minutes).padStart(2, "0") +
      ":" +
      secStr +
      "." +
      msStr +
      " (h:mm:ss.mmm)"
    );
  }
  return String(minutes) + ":" + secStr + "." + msStr + " (m:ss.mmm)";
}

/** Strip ANSI CSI/OSC escape sequences before measuring display width. */
function stripVTControlCharacters(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code === 0x1b && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next === 0x5b) {
        // CSI sequence: ESC [ ... final byte 0x40-0x7E
        i += 2;
        while (i < input.length) {
          const c = input.charCodeAt(i);
          if (c >= 0x40 && c <= 0x7e) break;
          i++;
        }
        continue;
      }
      if (next === 0x5d) {
        // OSC sequence: ESC ] ... BEL or ST (ESC \)
        i += 2;
        while (i < input.length) {
          const c = input.charCodeAt(i);
          if (c === 0x07) break;
          if (
            c === 0x1b &&
            i + 1 < input.length &&
            input.charCodeAt(i + 1) === 0x5c
          ) {
            i++;
            break;
          }
          i++;
        }
        continue;
      }
    }
    out += input.charAt(i);
  }
  return out;
}

function isFullWidthCodePoint(cp: number): boolean {
  if (cp < 0x1100) return false;
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x3247 && cp !== 0x303f) ||
    (cp >= 0x3250 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0xa4c6) ||
    (cp >= 0xa960 && cp <= 0xa97c) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6b) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1b000 && cp <= 0x1b001) ||
    (cp >= 0x1f200 && cp <= 0x1f251) ||
    (cp >= 0x1f300 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function isZeroWidthCodePoint(cp: number): boolean {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d ||
    cp === 0xfeff
  );
}

function getStringWidth(text: string): number {
  const clean = stripVTControlCharacters(text);
  let width = 0;
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    let cp = code;
    if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      i + 1 < clean.length &&
      clean.charCodeAt(i + 1) >= 0xdc00 &&
      clean.charCodeAt(i + 1) <= 0xdfff
    ) {
      cp =
        0x10000 + ((code - 0xd800) << 10) + (clean.charCodeAt(i + 1) - 0xdc00);
      i++;
    }
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0) || isZeroWidthCodePoint(cp))
      continue;
    width += isFullWidthCodePoint(cp) ? 2 : 1;
  }
  return width;
}

function renderCliTable(
  head: readonly string[],
  columns: readonly (readonly string[])[],
): string {
  const colCount = head.length;
  const rowCount = columns[0]?.length ?? 0;
  const widths: number[] = [];
  for (let c = 0; c < colCount; c++) {
    let maxW = getStringWidth(head[c] ?? "");
    const col = columns[c];
    if (col !== undefined) {
      for (let r = 0; r < rowCount; r++) {
        const cell = col[r] ?? "";
        const lines = cell.split("\n");
        for (let l = 0; l < lines.length; l++) {
          const w = getStringWidth(lines[l] ?? "");
          if (w > maxW) maxW = w;
        }
      }
    }
    widths.push(maxW);
  }

  function border(left: string, mid: string, right: string): string {
    let line = left;
    for (let c = 0; c < colCount; c++) {
      if (c > 0) line += mid;
      line += "─".repeat((widths[c] ?? 0) + 2);
    }
    return line + right;
  }

  function rowLine(cells: readonly string[]): string {
    let line = "│";
    for (let c = 0; c < colCount; c++) {
      const text = cells[c] ?? "";
      const pad = Math.max(0, (widths[c] ?? 0) - getStringWidth(text));
      line += " " + text + " ".repeat(pad) + " │";
    }
    return line;
  }

  const out: string[] = [
    border("┌", "┬", "┐"),
    rowLine(head),
    border("├", "┼", "┤"),
  ];
  for (let r = 0; r < rowCount; r++) {
    const splitCells: string[][] = [];
    let maxLines = 1;
    for (let c = 0; c < colCount; c++) {
      const parts = (columns[c]?.[r] ?? "").split("\n");
      splitCells.push(parts);
      if (parts.length > maxLines) maxLines = parts.length;
    }
    for (let l = 0; l < maxLines; l++) {
      const lineCells: string[] = [];
      for (let c = 0; c < colCount; c++)
        lineCells.push(splitCells[c]?.[l] ?? "");
      out.push(rowLine(lineCells));
    }
  }
  out.push(border("└", "┴", "┘"));
  return out.join("\n");
}

function streamHasColors(stream: Writer): boolean {
  const isTTY: unknown = Reflect.get(stream, "isTTY");
  if (!isTTY) return false;
  const getColorDepth: unknown = Reflect.get(stream, "getColorDepth");
  if (typeof getColorDepth === "function") {
    const depth: unknown = Reflect.apply(getColorDepth, stream, []);
    return typeof depth === "number" && depth > 2;
  }
  const hasColors: unknown = Reflect.get(stream, "hasColors");
  if (typeof hasColors === "function")
    return Boolean(Reflect.apply(hasColors, stream, []));
  return true;
}

// The host owns the existing realm console and line sinks. Keep the
// object identity and upgrade its methods when the Node module is loaded.
const logLine = console.log;
const errorLine = console.error;

function emitWarningMessage(message: string): void {
  const proc: unknown = Reflect.get(globalThis, "process");
  if (typeof proc === "object" && proc !== null) {
    const emit: unknown = Reflect.get(proc, "emitWarning");
    if (typeof emit === "function") {
      Reflect.apply(emit, proc, [message]);
      return;
    }
  }
  errorLine("(node:" + String(processId()) + ") Warning: " + message);
}

let consoleLogChannel: Channel | undefined = undefined;
let consoleInfoChannel: Channel | undefined = undefined;
let consoleDebugChannel: Channel | undefined = undefined;
let consoleWarnChannel: Channel | undefined = undefined;
let consoleErrorChannel: Channel | undefined = undefined;

function getConsoleChannel(
  name: "log" | "info" | "debug" | "warn" | "error",
): Channel {
  switch (name) {
    case "log":
      return (consoleLogChannel ??= channel("console.log"));
    case "info":
      return (consoleInfoChannel ??= channel("console.info"));
    case "debug":
      return (consoleDebugChannel ??= channel("console.debug"));
    case "warn":
      return (consoleWarnChannel ??= channel("console.warn"));
    case "error":
      return (consoleErrorChannel ??= channel("console.error"));
  }
}

export class Console {
  readonly #stdout: Writer;
  readonly #stderr: Writer;
  readonly #ignoreErrors: boolean;
  readonly #colorMode: boolean | "auto";
  readonly #inspectOptions:
    InspectOptions | Map<Writer, InspectOptions> | undefined;
  readonly #indentation: number;
  readonly #counts = new Map<string, number>();
  readonly #times = new Map<string, number>();
  #depth = 0;

  constructor(
    stdoutOrOptions: Writer | ConsoleOptions,
    stderr?: Writer,
    ignoreErrors?: boolean,
  ) {
    const options =
      typeof stdoutOrOptions === "object" &&
      stdoutOrOptions !== null &&
      "write" in stdoutOrOptions
        ? {
            stdout: stdoutOrOptions,
            stderr,
            ignoreErrors,
            colorMode: undefined,
            inspectOptions: undefined,
            groupIndentation: undefined,
          }
        : stdoutOrOptions;
    if (options === undefined || options === null || !isWriter(options.stdout))
      throw invalidArgument("stdout", "a writable stream", options?.stdout);
    const errors = options.stderr ?? options.stdout;
    if (!isWriter(errors))
      throw invalidArgument("stderr", "a writable stream", errors);
    const indentation = options.groupIndentation ?? 2;
    if (!Number.isInteger(indentation) || indentation < 0 || indentation > 1000)
      throw outOfRange(
        "groupIndentation",
        "an integer between 0 and 1000",
        indentation,
      );
    const mode = options.colorMode ?? "auto";
    if (mode !== "auto" && typeof mode !== "boolean")
      throw invalidArgument("colorMode", "a boolean or 'auto'", mode);
    this.#stdout = options.stdout;
    this.#stderr = errors;
    this.#ignoreErrors = options.ignoreErrors !== false;
    this.#colorMode = mode;
    this.#inspectOptions = options.inspectOptions;
    this.#indentation = indentation;

    // Node methods remain usable when detached from the instance.
    for (const name of [
      "log",
      "info",
      "debug",
      "warn",
      "error",
      "dir",
      "dirxml",
      "assert",
      "group",
      "groupCollapsed",
      "groupEnd",
      "count",
      "countReset",
      "time",
      "timeLog",
      "timeEnd",
      "trace",
      "table",
      "clear",
    ]) {
      if (name === undefined) continue;
      const method: unknown = Reflect.get(this, name);
      if (typeof method === "function")
        Object.defineProperty(this, name, {
          value: method.bind(this),
          enumerable: true,
          writable: true,
          configurable: true,
        });
    }
  }

  #options(stream: Writer): InspectOptions {
    const raw = this.#inspectOptions;
    const base: InspectOptions =
      raw instanceof Map ? (raw.get(stream) ?? {}) : (raw ?? {});
    if (base.colors !== undefined) return base;
    const colors =
      typeof this.#colorMode === "boolean"
        ? this.#colorMode
        : streamHasColors(stream);
    return Object.assign({}, base, { colors });
  }

  #write(stream: Writer, text: string): void {
    const indent = " ".repeat(this.#indentation * this.#depth);
    const line =
      indent +
      (indent === "" ? text : text.split("\n").join("\n" + indent)) +
      "\n";
    try {
      stream.write(line);
    } catch (error) {
      if (!this.#ignoreErrors) throw error;
    }
  }

  log(...args: unknown[]): void {
    const ch = getConsoleChannel("log");
    if (ch.hasSubscribers) ch.publish(args);
    this.#write(
      this.#stdout,
      formatWithOptions(this.#options(this.#stdout), ...args),
    );
  }
  info(...args: unknown[]): void {
    const ch = getConsoleChannel("info");
    if (ch.hasSubscribers) ch.publish(args);
    this.#write(
      this.#stdout,
      formatWithOptions(this.#options(this.#stdout), ...args),
    );
  }
  debug(...args: unknown[]): void {
    const ch = getConsoleChannel("debug");
    if (ch.hasSubscribers) ch.publish(args);
    this.#write(
      this.#stdout,
      formatWithOptions(this.#options(this.#stdout), ...args),
    );
  }
  warn(...args: unknown[]): void {
    const ch = getConsoleChannel("warn");
    if (ch.hasSubscribers) ch.publish(args);
    this.#write(
      this.#stderr,
      formatWithOptions(this.#options(this.#stderr), ...args),
    );
  }
  error(...args: unknown[]): void {
    const ch = getConsoleChannel("error");
    if (ch.hasSubscribers) ch.publish(args);
    this.#write(
      this.#stderr,
      formatWithOptions(this.#options(this.#stderr), ...args),
    );
  }
  dir(value: unknown, options?: InspectOptions): void {
    this.#write(
      this.#stdout,
      inspect(value, {
        ...this.#options(this.#stdout),
        customInspect: false,
        ...options,
      }),
    );
  }
  dirxml(...args: unknown[]): void {
    this.log(...args);
  }
  assert(condition?: unknown, ...args: unknown[]): void {
    if (condition) return;
    if (args.length === 0) this.warn("Assertion failed");
    else if (typeof args[0] === "string")
      this.warn("Assertion failed: " + args[0], ...args.slice(1));
    else this.warn("Assertion failed:", ...args);
  }
  group(...args: unknown[]): void {
    if (args.length > 0) this.log(...args);
    this.#depth++;
  }
  groupCollapsed(...args: unknown[]): void {
    this.group(...args);
  }
  groupEnd(): void {
    if (this.#depth > 0) this.#depth--;
  }
  count(label: unknown = "default"): void {
    const name = toLabel(label);
    const count = (this.#counts.get(name) ?? 0) + 1;
    this.#counts.set(name, count);
    this.log("%s: %d", name, count);
  }
  countReset(label: unknown = "default"): void {
    const name = toLabel(label);
    if (!this.#counts.has(name)) {
      emitWarningMessage("Count for '" + name + "' does not exist");
      return;
    }
    this.#counts.delete(name);
  }
  time(label: unknown = "default"): void {
    const name = toLabel(label);
    if (this.#times.has(name)) {
      emitWarningMessage(
        "Label '" + name + "' already exists for console.time()",
      );
      return;
    }
    this.#times.set(name, highResNow());
  }
  timeLog(label: unknown = "default", ...args: unknown[]): void {
    const name = toLabel(label);
    const start = this.#times.get(name);
    if (start === undefined) {
      emitWarningMessage("No such label '" + name + "' for console.timeLog()");
      return;
    }
    const elapsed = formatTime(highResNow() - start);
    if (args.length === 0) this.log("%s: %s", name, elapsed);
    else this.log("%s: %s", name, elapsed, ...args);
  }
  timeEnd(label: unknown = "default"): void {
    const name = toLabel(label);
    const start = this.#times.get(name);
    if (start === undefined) {
      emitWarningMessage("No such label '" + name + "' for console.timeEnd()");
      return;
    }
    this.#times.delete(name);
    this.log("%s: %s", name, formatTime(highResNow() - start));
  }
  trace(...args: unknown[]): void {
    const formatted = formatWithOptions(this.#options(this.#stderr), ...args);
    const heading = formatted.length > 0 ? "Trace: " + formatted : "Trace";
    const error = new Error(formatted);
    error.name = "Trace";
    const capture: unknown = Reflect.get(Error, "captureStackTrace");
    if (typeof capture === "function")
      Reflect.apply(capture, Error, [error, this.trace]);
    const stack = error.stack;
    if (typeof stack === "string" && stack.length > 0) {
      const newline = stack.indexOf("\n");
      const output = newline >= 0 ? heading + stack.slice(newline) : heading;
      this.#write(this.#stderr, output);
    } else {
      this.#write(this.#stderr, heading);
    }
  }
  table(tabularData: unknown, properties?: readonly string[]): void {
    if (properties !== undefined && !Array.isArray(properties))
      throw invalidArgument("properties", "an instance of Array", properties);
    if (tabularData === null || typeof tabularData !== "object") {
      this.log(tabularData);
      return;
    }
    const baseOpts = this.#options(this.#stdout);
    const cellOpts: InspectOptions = Object.assign({}, baseOpts, {
      depth: 1,
      maxArrayLength: 3,
    });
    const inspectCell = (v: unknown): string => inspect(v, cellOpts);

    if (tabularData instanceof Set) {
      const indices: string[] = [];
      const values: string[] = [];
      let idx = 0;
      for (const item of tabularData) {
        indices.push(String(idx++));
        values.push(inspectCell(item));
      }
      this.#write(
        this.#stdout,
        renderCliTable(["(iteration index)", "Values"], [indices, values]),
      );
      return;
    }

    if (tabularData instanceof Map) {
      const indices: string[] = [];
      const keys: string[] = [];
      const values: string[] = [];
      let idx = 0;
      for (const [k, v] of tabularData) {
        indices.push(String(idx++));
        keys.push(inspectCell(k));
        values.push(inspectCell(v));
      }
      this.#write(
        this.#stdout,
        renderCliTable(
          ["(iteration index)", "Key", "Values"],
          [indices, keys, values],
        ),
      );
      return;
    }

    const rowKeys = Object.keys(tabularData);
    const indexCol: string[] = [];
    const valuesCol: string[] = [];
    const map: Record<string, string[]> = Object.create(null);
    let hasPrimitives = false;

    if (properties !== undefined) {
      for (let i = 0; i < properties.length; i++) {
        const prop = String(properties[i]);
        if (!(prop in map)) map[prop] = [];
      }
    }

    for (let r = 0; r < rowKeys.length; r++) {
      const rowKey = rowKeys[r] ?? "";
      indexCol.push(rowKey);
      const item: unknown = Reflect.get(tabularData, rowKey);
      const isPrimitive = item === null || typeof item !== "object";
      if (isPrimitive) {
        hasPrimitives = true;
        valuesCol[r] = inspectCell(item);
      } else {
        const itemKeys =
          properties !== undefined
            ? properties.map((p) => String(p))
            : Object.keys(item);
        for (let k = 0; k < itemKeys.length; k++) {
          const key = itemKeys[k] ?? "";
          let col = map[key];
          if (col === undefined) {
            col = [];
            map[key] = col;
          }
          if (key in item) col[r] = inspectCell(Reflect.get(item, key));
        }
      }
    }

    const head: string[] = ["(index)"];
    const cols: string[][] = [indexCol];
    const colKeys =
      properties !== undefined
        ? properties.map((p) => String(p))
        : Object.keys(map);
    const seen = new Set<string>();
    for (let c = 0; c < colKeys.length; c++) {
      const key = colKeys[c] ?? "";
      if (seen.has(key)) continue;
      seen.add(key);
      head.push(key);
      const rawCol = map[key] ?? [];
      const filled: string[] = [];
      for (let r = 0; r < rowKeys.length; r++) filled.push(rawCol[r] ?? "");
      cols.push(filled);
    }
    if (hasPrimitives) {
      head.push("Values");
      const filled: string[] = [];
      for (let r = 0; r < rowKeys.length; r++) filled.push(valuesCol[r] ?? "");
      cols.push(filled);
    }
    this.#write(this.#stdout, renderCliTable(head, cols));
  }
  clear(): void {
    const isTTY: unknown = Reflect.get(this.#stdout, "isTTY");
    if (!isTTY) return;
    const proc: unknown = Reflect.get(globalThis, "process");
    if (typeof proc === "object" && proc !== null) {
      const env: unknown = Reflect.get(proc, "env");
      if (
        typeof env === "object" &&
        env !== null &&
        Reflect.get(env, "TERM") === "dumb"
      )
        return;
    }
    try {
      this.#stdout.write("\x1b[1;1H\x1b[0J");
    } catch (error) {
      if (!this.#ignoreErrors) throw error;
    }
  }
}

const logger = new Console({
  stdout: {
    write(text: string): void {
      logLine(text.slice(0, -1));
    },
  },
  stderr: {
    write(text: string): void {
      errorLine(text.slice(0, -1));
    },
  },
});

export const {
  log,
  info,
  debug,
  warn,
  error,
  dir,
  dirxml,
  assert,
  group,
  groupCollapsed,
  groupEnd,
  count,
  countReset,
  time,
  timeLog,
  timeEnd,
  trace,
  table,
  clear,
} = logger;
export default Object.assign(console, {
  Console,
  log,
  info,
  debug,
  warn,
  error,
  dir,
  dirxml,
  assert,
  group,
  groupCollapsed,
  groupEnd,
  count,
  countReset,
  time,
  timeLog,
  timeEnd,
  trace,
  table,
  clear,
});
