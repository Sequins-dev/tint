import readline from "node:readline";
import promises from "node:readline/promises";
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
  callbacks[Symbol.dispose]();
  const questions = promises.createInterface({ input, output, signal });
  const answer: string = await questions.question("Continue? ", { signal });
  questions.close();
  return answer;
}
