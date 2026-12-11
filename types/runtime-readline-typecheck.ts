import readline from "node:readline";
import promises, { Readline } from "node:readline/promises";
import { Readable, Writable } from "node:stream";

export async function readInput(signal: AbortSignal): Promise<string> {
  const input = new Readable({ read() {} });
  const output = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const callbacks = readline.createInterface({ input, output });
  callbacks.question("Ready? ", { signal }, (answer) => answer.toUpperCase());
  callbacks.on("line", (line) => line.toUpperCase());
  callbacks.on("error", (error) => error.message);
  const _line: string = callbacks.line;
  const _cursor: number = callbacks.cursor;
  const _pos: { rows: number; cols: number } = callbacks.getCursorPos();
  void _line;
  void _cursor;
  void _pos;
  callbacks[Symbol.dispose]();
  const positional = promises.createInterface(input, output);
  positional.close();
  const writer = new Readline(output, { autoCommit: false });
  await writer
    .cursorTo(1, 2)
    .moveCursor(1, -1)
    .clearLine(0)
    .clearScreenDown()
    .commit();
  const questions = promises.createInterface({ input, output, signal });
  const answer: string = await questions.question("Continue? ", { signal });
  questions.close();
  return answer;
}
