import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";

const source = String.raw`
import readline, { createInterface } from "node:readline";
import promises from "node:readline/promises";
import { Readable, Writable } from "node:stream";

export async function run(): Promise<number> {
  if (readline.createInterface !== createInterface || readline.promises !== promises) return 1;
  const input = new Readable({ read() {} });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const collected = [];
  const consumed = (async () => {
    for await (const line of lines) collected.push(line);
  })();
  input.push("one\r");
  input.push("\ntwo\nthree");
  input.push(null);
  await consumed;
  if (collected.join("|") !== "one|two|three") return 2;
  const next = new Readable({ read() {} });
  const prompt = new Writable({ write(chunk, encoding, done) { done(); } });
  const questions = promises.createInterface({ input: next, output: prompt });
  const answer = questions.question("Ready? ");
  next.push("yes\n");
  if (await answer !== "yes") return 3;
  const controller = new AbortController();
  const canceled = questions.question("Again? ", { signal: controller.signal });
  controller.abort("stop");
  try { await canceled; return 4; }
  catch (error) { if (error.code !== "ABORT_ERR") return 5; }
  questions.close();
  return 42;
}
`;

test("readline matches Node line splitting and questions", () => {
  const js = source.replace("run(): Promise<number>", "run()");
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    ["--input-type=module", "-e", js + "\nconsole.log(await run());"],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^42\s*$/);
});

test("native readline shares line parsing and promise questions", () => {
  verifyHostedFixture(
    source,
    "m3p3-readline",
    [
      ["node:readline", "packages/native-runtime/src/node/readline.ts"],
      [
        "node:readline/promises",
        "packages/native-runtime/src/node/readline-promises.ts",
      ],
      ["node:stream", "packages/native-runtime/src/node/stream.ts"],
    ],
    [],
    [],
    [],
    { nodeEventLoop: true, managedBytes: 67108864, allocationCapacity: 524288 },
  );
});
