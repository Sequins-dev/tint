import { invalidArgument } from "./coded-errors.ts";
import { Readable, Writable, type Completion } from "./stream.ts";
import { StringDecoder } from "./string-decoder.ts";
import {
  InterfaceCore,
  csiClearLine,
  csiClearScreenDown,
  csiCursorTo,
  csiMoveCursor,
  type CursorPos,
  type InterfaceOptions,
  type QuestionOptions,
} from "./readline-core.ts";
import promises from "./readline-promises.ts";

export { promises };
export type { CursorPos, InterfaceOptions, QuestionOptions };

export class Interface extends InterfaceCore {
  question(
    query: string,
    options: QuestionOptions | ((answer: string) => void),
    callback?: (answer: string) => void,
  ): void {
    const answer = typeof options === "function" ? options : callback;
    if (typeof answer !== "function")
      throw invalidArgument("callback", "a function", answer);
    this.ask(
      query,
      typeof options === "function" ? undefined : options,
      answer,
    );
  }
}

export function createInterface(
  options: InterfaceOptions | Readable,
  output?: Writable,
  completer?: (line: string) => unknown,
  terminal?: boolean,
): Interface {
  return new Interface(options, output, completer, terminal);
}

function control(
  output: Writable | null | undefined,
  text: string,
  callback?: Completion,
): boolean {
  if (output == null) {
    if (callback !== undefined) queueMicrotask(() => callback(null));
    return true;
  }
  return output.write(text, callback);
}
export function clearLine(
  output: Writable | null | undefined,
  direction: number,
  callback?: Completion,
): boolean {
  return control(output, csiClearLine(direction), callback);
}
export function clearScreenDown(
  output: Writable | null | undefined,
  callback?: Completion,
): boolean {
  return control(output, csiClearScreenDown(), callback);
}
export function cursorTo(
  output: Writable | null | undefined,
  x: number,
  y?: number | Completion,
  callback?: Completion,
): boolean {
  return control(
    output,
    csiCursorTo(x, typeof y === "number" ? y : undefined),
    typeof y === "function" ? y : callback,
  );
}
export function moveCursor(
  output: Writable | null | undefined,
  dx: number,
  dy: number,
  callback?: Completion,
): boolean {
  return control(output, csiMoveCursor(dx, dy), callback);
}
const keypressInputs = new WeakSet<Readable>();
export function emitKeypressEvents(input: Readable): void {
  if (keypressInputs.has(input)) return;
  keypressInputs.add(input);
  const decoder = new StringDecoder("utf8");
  input.on("data", (chunk: unknown) => {
    const text =
      typeof chunk === "string"
        ? chunk
        : ArrayBuffer.isView(chunk)
          ? decoder.write(chunk)
          : "";
    for (const char of text) {
      const code = char.charCodeAt(0);
      const ctrl = code > 0 && code < 27 && char !== "\r" && char !== "\n";
      const name =
        char === "\r"
          ? "return"
          : char === "\n"
            ? "enter"
            : ctrl
              ? String.fromCharCode(code + 96)
              : char.toLowerCase();
      input.emit("keypress", char, {
        sequence: char,
        name,
        ctrl,
        meta: false,
        shift: !ctrl && char !== name,
      });
    }
  });
}

export default {
  Interface,
  createInterface,
  clearLine,
  clearScreenDown,
  cursorTo,
  moveCursor,
  emitKeypressEvents,
  promises,
};
