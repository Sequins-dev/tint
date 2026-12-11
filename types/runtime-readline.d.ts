declare module "node:readline" {
  import { EventEmitter } from "node:events";
  import type { Completion, Readable, Writable } from "node:stream";
  export interface InterfaceOptions {
    input: Readable;
    output?: Writable;
    terminal?: boolean;
    prompt?: string;
    completer?: (line: string) => [matches: string[], substring: string];
    history?: string[];
    historySize?: number;
    crlfDelay?: number;
    signal?: AbortSignal;
  }
  export interface QuestionOptions {
    signal?: AbortSignal;
  }
  export interface CursorPos {
    rows: number;
    cols: number;
  }
  export interface Key {
    name?: string;
    sequence?: string;
    ctrl?: boolean;
    meta?: boolean;
    shift?: boolean;
  }
  interface InterfaceEvents {
    line: [line: string];
    close: [];
    pause: [];
    resume: [];
    history: [history: string[]];
    SIGINT: [];
    error: [error: Error];
  }
  export class InterfaceCore
    extends EventEmitter<InterfaceEvents>
    implements AsyncIterable<string>
  {
    constructor(options: InterfaceOptions);
    constructor(
      input: Readable,
      output?: Writable,
      completer?: InterfaceOptions["completer"],
      terminal?: boolean,
    );
    readonly input: Readable;
    readonly output: Writable | undefined;
    readonly terminal: boolean;
    readonly history: string[];
    readonly line: string;
    readonly cursor: number;
    readonly closed: boolean;
    readonly paused: boolean;
    setPrompt(prompt: string): void;
    getPrompt(): string;
    getCursorPos(): CursorPos;
    prompt(preserveCursor?: boolean): void;
    pause(): this;
    resume(): this;
    close(): void;
    write(data?: string | Uint8Array, key?: Key): void;
    [Symbol.asyncIterator](): AsyncIterableIterator<string>;
    [Symbol.dispose](): void;
  }
  export class Interface extends InterfaceCore {
    question(query: string, callback: (answer: string) => void): void;
    question(
      query: string,
      options: QuestionOptions,
      callback: (answer: string) => void,
    ): void;
  }
  export function createInterface(options: InterfaceOptions): Interface;
  export function createInterface(
    input: Readable,
    output?: Writable,
    completer?: InterfaceOptions["completer"],
    terminal?: boolean,
  ): Interface;
  export function clearLine(
    stream: Writable | null | undefined,
    direction: -1 | 0 | 1,
    callback?: Completion,
  ): boolean;
  export function clearScreenDown(
    stream: Writable | null | undefined,
    callback?: Completion,
  ): boolean;
  export function cursorTo(
    stream: Writable | null | undefined,
    x: number,
    y?: number | Completion,
    callback?: Completion,
  ): boolean;
  export function moveCursor(
    stream: Writable | null | undefined,
    dx: number,
    dy: number,
    callback?: Completion,
  ): boolean;
  export function emitKeypressEvents(
    input: Readable,
    interfaceInstance?: Interface,
  ): void;
  const readline: Omit<
    typeof import("node:readline"),
    "default" | "InterfaceCore"
  >;
  export default readline;
}

declare module "node:readline/promises" {
  import type { Readable, Writable } from "node:stream";
  import {
    InterfaceCore,
    type CursorPos,
    type InterfaceOptions,
    type QuestionOptions,
  } from "node:readline";
  export type { CursorPos, InterfaceOptions, QuestionOptions };
  export interface ReadlineOptions {
    autoCommit?: boolean;
  }
  export class Readline {
    constructor(stream: Writable, options?: ReadlineOptions | null);
    clearLine(dir: -1 | 0 | 1): this;
    clearScreenDown(): this;
    cursorTo(x: number, y?: number): this;
    moveCursor(dx: number, dy: number): this;
    rollback(): this;
    commit(): Promise<void>;
  }
  export class Interface extends InterfaceCore {
    question(query: string, options?: QuestionOptions): Promise<string>;
  }
  export function createInterface(options: InterfaceOptions): Interface;
  export function createInterface(
    input: Readable,
    output?: Writable,
    completer?: InterfaceOptions["completer"],
    terminal?: boolean,
  ): Interface;
  const readline: Omit<typeof import("node:readline/promises"), "default">;
  export default readline;
}
