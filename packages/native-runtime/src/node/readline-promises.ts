import {
  invalidArgument,
  invalidProperty,
  outOfRange,
} from "./coded-errors.ts";
import { Readable, Writable } from "./stream.ts";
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

export type { CursorPos, InterfaceOptions, QuestionOptions };

export interface ReadlineOptions {
  autoCommit?: boolean | undefined;
}

function validateInteger(name: string, value: unknown): number {
  if (typeof value !== "number")
    throw invalidArgument(name, "of type number", value);
  if (!Number.isInteger(value)) throw outOfRange(name, "an integer", value);
  return value;
}

export class Readline {
  readonly #stream: Writable;
  readonly #autoCommit: boolean;
  readonly #todo: string[] = [];

  constructor(stream: Writable, options?: ReadlineOptions | null) {
    if (!(stream instanceof Writable))
      throw invalidArgument("stream", "an instance of Writable", stream);
    this.#stream = stream;
    let autoCommit = false;
    if (options !== undefined && options !== null) {
      if (typeof options !== "object")
        throw invalidArgument("options", "an object", options);
      if (options.autoCommit !== undefined) {
        if (typeof options.autoCommit !== "boolean")
          throw invalidProperty(
            "options.autoCommit",
            "of type boolean",
            options.autoCommit,
          );
        autoCommit = options.autoCommit;
      }
    }
    this.#autoCommit = autoCommit;
  }

  #enqueue(sequence: string): this {
    if (this.#autoCommit) this.#stream.write(sequence);
    else this.#todo.push(sequence);
    return this;
  }

  clearLine(dir: number): this {
    if (typeof dir !== "number")
      throw invalidArgument("dir", "of type number", dir);
    if (Number.isNaN(dir) || dir < -1 || dir > 1)
      throw outOfRange("dir", ">= -1 && <= 1", dir);
    return this.#enqueue(csiClearLine(dir));
  }

  clearScreenDown(): this {
    return this.#enqueue(csiClearScreenDown());
  }

  cursorTo(x: number, y?: number): this {
    const col = validateInteger("x", x);
    const row = y === undefined ? undefined : validateInteger("y", y);
    return this.#enqueue(csiCursorTo(col, row));
  }

  moveCursor(dx: number, dy: number): this {
    const colDelta = validateInteger("dx", dx);
    const rowDelta = validateInteger("dy", dy);
    return this.#enqueue(csiMoveCursor(colDelta, rowDelta));
  }

  rollback(): this {
    this.#todo.length = 0;
    return this;
  }

  commit(): Promise<void> {
    const data = this.#todo.join("");
    this.#todo.length = 0;
    return new Promise<void>((resolve) => {
      this.#stream.write(data, () => resolve());
    });
  }
}

export class Interface extends InterfaceCore {
  question(query: string, options?: QuestionOptions): Promise<string> {
    return new Promise<string>((resolve, reject) =>
      this.ask(query, options, resolve, reject),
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

export default { Interface, Readline, createInterface };
