import { EventEmitter, addAbortListener, on } from "./events.ts";
import {
  abortError,
  codedError,
  invalidArgument,
  outOfRange,
} from "./coded-errors.ts";
import { Readable, Writable } from "./stream.ts";
import { StringDecoder } from "./string-decoder.ts";

export const CSI = "\x1b[";

export function csiClearLine(direction: number): string {
  return CSI + (direction < 0 ? "1K" : direction > 0 ? "0K" : "2K");
}

export function csiClearScreenDown(): string {
  return CSI + "0J";
}

export function csiCursorTo(x: number, y?: number): string {
  return (
    CSI +
    (typeof y === "number"
      ? String(y + 1) + ";" + String(x + 1) + "H"
      : String(x + 1) + "G")
  );
}

export function csiMoveCursor(dx: number, dy: number): string {
  const x = dx === 0 ? "" : CSI + String(Math.abs(dx)) + (dx > 0 ? "C" : "D");
  const y = dy === 0 ? "" : CSI + String(Math.abs(dy)) + (dy > 0 ? "B" : "A");
  return x + y;
}

export interface CursorPos {
  rows: number;
  cols: number;
}

export interface InterfaceOptions {
  input: Readable;
  output?: Writable | undefined;
  terminal?: boolean | undefined;
  prompt?: string | undefined;
  completer?: ((line: string) => unknown) | undefined;
  history?: string[] | undefined;
  historySize?: number | undefined;
  crlfDelay?: number | undefined;
  signal?: AbortSignal | undefined;
}
export interface QuestionOptions {
  signal?: AbortSignal;
}

function isInterfaceOptions(
  value: InterfaceOptions | Readable,
): value is InterfaceOptions {
  return "input" in value && value.input !== undefined;
}

function normalizeOptions(
  inputOrOptions: InterfaceOptions | Readable,
  output?: Writable,
  completer?: InterfaceOptions["completer"],
  terminal?: boolean,
): InterfaceOptions {
  if (inputOrOptions === null || typeof inputOrOptions !== "object")
    throw invalidArgument("options", "an object", inputOrOptions);
  if (isInterfaceOptions(inputOrOptions)) return inputOrOptions;
  return {
    input: inputOrOptions,
    output,
    completer,
    terminal,
  };
}

export class InterfaceCore extends EventEmitter {
  readonly input: Readable;
  readonly output: Writable | undefined;
  readonly terminal: boolean;
  readonly history: string[];
  readonly #limit: number;
  readonly #completer: InterfaceOptions["completer"];
  readonly #crlfDelay: number;
  readonly #decoder = new StringDecoder("utf8");
  #prompt: string;
  #carriageReturn: number | undefined;
  #answer: ((line: string) => void) | undefined;
  #rejected: ((error: Error) => void) | undefined;
  #releaseQuestion: (() => void) | undefined;
  #releaseSignal: (() => void) | undefined;
  line = "";
  cursor = 0;
  closed = false;
  paused = false;

  readonly #data = (chunk: unknown): void => {
    if (typeof chunk === "string") this.write(chunk);
    else if (ArrayBuffer.isView(chunk)) this.write(this.#decoder.write(chunk));
  };

  readonly #end = (): void => {
    this.write(this.#decoder.end());
    if (this.line !== "") this.#line();
    this.close();
  };

  readonly #error = (error: unknown): void => {
    this.emit("error", error);
  };

  constructor(
    inputOrOptions: InterfaceOptions | Readable,
    output?: Writable,
    completer?: InterfaceOptions["completer"],
    terminal?: boolean,
  ) {
    super();
    const options = normalizeOptions(
      inputOrOptions,
      output,
      completer,
      terminal,
    );
    const historySize = options.historySize;
    if (historySize !== undefined) {
      if (typeof historySize !== "number")
        throw invalidArgument("size", "of type number", historySize);
      if (Number.isNaN(historySize) || historySize < 0)
        throw outOfRange("size", ">= 0", historySize);
    }
    this.input = options.input;
    this.output = options.output;
    const resolvedOutput = this.output;
    this.terminal =
      options.terminal ??
      (resolvedOutput !== undefined &&
        "isTTY" in resolvedOutput &&
        resolvedOutput.isTTY === true);
    this.#completer = options.completer;
    this.history = options.history ?? [];
    this.#limit = historySize ?? 30;
    this.#crlfDelay = Math.max(100, options.crlfDelay ?? 100);
    this.#prompt = options.prompt ?? "> ";
    this.input.on("data", this.#data);
    this.input.on("end", this.#end);
    this.input.on("error", this.#error);
    const signal = options.signal;
    if (signal !== undefined) {
      if (signal.aborted) queueMicrotask(() => this.close());
      else {
        const subscription = addAbortListener(signal, () => this.close());
        this.#releaseSignal = () => subscription[Symbol.dispose]?.();
      }
    }
  }

  setPrompt(value: string): void {
    this.#prompt = value;
  }
  getPrompt(): string {
    return this.#prompt;
  }
  getCursorPos(): CursorPos {
    const output = this.output;
    const rawColumns: unknown =
      output !== undefined && "columns" in output
        ? Reflect.get(output, "columns")
        : undefined;
    const columns =
      typeof rawColumns === "number" && rawColumns > 0 ? rawColumns : Infinity;
    const text = this.#prompt + this.line.slice(0, this.cursor);
    const lines = text.split("\n");
    let rows = 0;
    let cols = 0;
    for (let i = 0; i < lines.length; i++) {
      const length = (lines[i] ?? "").length;
      if (i < lines.length - 1) {
        rows +=
          columns === Infinity ? 1 : Math.max(1, Math.ceil(length / columns));
      } else if (columns === Infinity) {
        cols = length;
      } else {
        rows += Math.floor(length / columns);
        cols = length % columns;
      }
    }
    return { rows, cols };
  }
  prompt(_preserveCursor?: boolean): void {
    this.resume();
    this.output?.write(this.#prompt);
  }
  pause(): InterfaceCore {
    if (!this.paused && !this.closed) {
      this.paused = true;
      this.input.pause();
      this.emit("pause");
    }
    return this;
  }
  resume(): InterfaceCore {
    if (this.paused && !this.closed) {
      this.paused = false;
      this.input.resume();
      this.emit("resume");
    }
    return this;
  }
  close(): void {
    if (this.closed) return;
    this.pause();
    this.closed = true;
    this.input.removeListener("data", this.#data);
    this.input.removeListener("end", this.#end);
    this.input.removeListener("error", this.#error);
    this.#releaseSignal?.();
    this.#cancel(abortError(undefined));
    this.emit("close");
  }
  [Symbol.dispose](): void {
    this.close();
  }

  #cancel(error: Error): void {
    const reject = this.#rejected;
    this.#clearQuestion();
    reject?.(error);
  }
  #clearQuestion(): void {
    this.#answer = undefined;
    this.#rejected = undefined;
    this.#releaseQuestion?.();
    this.#releaseQuestion = undefined;
  }
  protected ask(
    query: string,
    options: QuestionOptions | undefined,
    answer: (line: string) => void,
    reject?: (error: Error) => void,
  ): void {
    const signal = options?.signal;
    if (signal !== undefined && !(signal instanceof AbortSignal))
      throw invalidArgument("options.signal", "an AbortSignal", signal);
    if (signal?.aborted === true) {
      reject?.(abortError(signal.reason));
      return;
    }
    if (this.closed)
      throw codedError(new Error("readline was closed"), "ERR_USE_AFTER_CLOSE");
    if (this.#answer !== undefined) return;
    this.#answer = answer;
    this.#rejected = reject;
    if (signal !== undefined) {
      const subscription = addAbortListener(signal, () =>
        this.#cancel(abortError(signal.reason)),
      );
      this.#releaseQuestion = () => subscription[Symbol.dispose]?.();
    }
    this.resume();
    this.output?.write(query);
  }

  #emitLine(text: string): void {
    if (
      this.terminal &&
      this.#limit > 0 &&
      text.trim() !== "" &&
      this.history[0] !== text
    ) {
      this.history.unshift(text);
      if (this.history.length > this.#limit) this.history.length = this.#limit;
      this.emit("history", this.history);
    }
    const answer = this.#answer;
    if (answer === undefined) this.emit("line", text);
    else {
      this.#clearQuestion();
      answer(text);
    }
  }
  #line(): void {
    const text = this.line;
    this.line = "";
    this.cursor = 0;
    this.#emitLine(text);
  }
  write(
    data?: string | Uint8Array,
    key?: { name?: string; ctrl?: boolean },
  ): void {
    if (this.closed) return;
    if (key?.ctrl === true && key.name === "c") {
      if (this.listenerCount("SIGINT") > 0) this.emit("SIGINT");
      else this.close();
      return;
    }
    if (key?.name === "return" || key?.name === "enter") {
      this.#line();
      return;
    }
    if (data === undefined) return;
    const text = typeof data === "string" ? data : this.#decoder.write(data);
    if (!this.terminal) {
      const len = text.length;
      if (len === 0) return;
      let pos = 0;
      if (this.#carriageReturn !== undefined) {
        const cr = this.#carriageReturn;
        this.#carriageReturn = undefined;
        if (text.charCodeAt(0) === 10 && Date.now() - cr <= this.#crlfDelay)
          pos = 1;
      }
      let nextLF = text.indexOf("\n", pos);
      let nextCR = text.indexOf("\r", pos);
      while (nextLF !== -1 || nextCR !== -1) {
        if (this.closed) return;
        const isCR = nextCR !== -1 && (nextLF === -1 || nextCR < nextLF);
        const end = isCR ? nextCR : nextLF;
        const segment = text.slice(pos, end);
        const line = this.line === "" ? segment : this.line + segment;
        this.line = "";
        this.cursor = 0;
        if (isCR) {
          if (end + 1 < len && text.charCodeAt(end + 1) === 10) {
            pos = end + 2;
            if (nextLF === end + 1) nextLF = text.indexOf("\n", pos);
            nextCR = text.indexOf("\r", pos);
          } else {
            pos = end + 1;
            if (pos === len) this.#carriageReturn = Date.now();
            nextCR = text.indexOf("\r", pos);
          }
        } else {
          pos = end + 1;
          nextLF = text.indexOf("\n", pos);
        }
        this.#emitLine(line);
      }
      if (!this.closed && pos < len) {
        const tail = text.slice(pos);
        this.line = this.line === "" ? tail : this.line + tail;
        this.cursor = this.line.length;
      }
      return;
    }
    for (const char of text) {
      if (this.closed) return;
      const cr = this.#carriageReturn;
      this.#carriageReturn = undefined;
      if (
        char === "\n" &&
        cr !== undefined &&
        Date.now() - cr <= this.#crlfDelay
      )
        continue;
      if (char === "\r" || char === "\n") {
        if (char === "\r") this.#carriageReturn = Date.now();
        this.#line();
      } else if (char === "\t" && this.#completer !== undefined) {
        const result = this.#completer(this.line);
        if (
          Array.isArray(result) &&
          Array.isArray(result[0]) &&
          typeof result[1] === "string"
        ) {
          const choices: unknown[] = result[0];
          const match = choices.length === 1 ? choices[0] : undefined;
          if (typeof match === "string" && match.startsWith(result[1])) {
            this.line += match.slice(result[1].length);
            this.cursor = this.line.length;
          }
        }
      } else if (char === "\b" || char === "\x7f") {
        const units = [...this.line];
        units.pop();
        this.line = units.join("");
        this.cursor = this.line.length;
      } else if (char === "\x03") {
        if (this.listenerCount("SIGINT") > 0) this.emit("SIGINT");
        else this.close();
      } else {
        this.line += char;
        this.cursor = this.line.length;
      }
    }
  }
  async *[Symbol.asyncIterator](): AsyncIterableIterator<string> {
    if (this.closed) return;
    try {
      for await (const [line] of on(this, "line", {
        close: ["close"],
        highWaterMark: 1024,
      }))
        if (typeof line === "string") yield line;
    } finally {
      this.close();
    }
  }
}
