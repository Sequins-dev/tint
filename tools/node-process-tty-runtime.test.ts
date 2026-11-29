import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";

const source = String.raw`
import children, { spawnSync, execFile, execSync, spawn } from "node:child_process";
import tty, { isatty } from "node:tty";
import { once } from "node:events";
import { clearLine, cursorTo, moveCursor } from "node:readline";
import { Writable } from "node:stream";
import { openSync, closeSync } from "node:fs";

export async function run(): Promise<number> {
  if (children.spawn !== spawn || tty.isatty !== isatty) return 1;
  const fd = openSync("/dev/null", "r");
  try { if (isatty(-1) || isatty(fd)) return 2; }
  finally { closeSync(fd); }
  let controls = "";
  const terminal = new Writable({ write(chunk, encoding, done) { controls += chunk.toString(); done(); } });
  clearLine(terminal, -1);
  cursorTo(terminal, 2, 3);
  moveCursor(terminal, -1, 2);
  const controlsWritten = once(terminal, "finish");
  terminal.end();
  await controlsWritten;
  if (controls !== "\x1b[1K\x1b[4;3H\x1b[1D\x1b[2B") return 3;
  const child = spawnSync("/bin/sh", ["-c", "printf output; printf failure >&2; exit 5"], { encoding: "utf8" });
  if (child.status !== 5 || child.stdout !== "output" || child.stderr !== "failure") return 4;
  const directory: string = "/tmp";
  const environment = spawnSync("/bin/sh", ["-c", "printf %s $PROBE"], { cwd: directory, env: { PROBE:"env" }, encoding:"utf8" });
  if (environment.stdout !== "env") return 5;
  if (execSync("/bin/cat", { input:"supplied", encoding:"utf8" }) !== "supplied") return 6;
  const timeout = spawnSync("/bin/sleep", ["1"], { timeout:30 });
  if (timeout.error?.code !== "ETIMEDOUT" || timeout.signal !== "SIGTERM") return 7;
  const missing = spawnSync("/tint-no-such-program");
  if (missing.error?.code !== "ENOENT" || missing.status !== null) return 8;
  const asyncChild = spawn("/bin/cat");
  const done = once(asyncChild, "close");
  let output = "";
  const read = (async () => { for await (const piece of asyncChild.stdout) output += piece.toString(); })();
  asyncChild.stdin.end("hello");
  const [code] = await done;
  await read;
  if (code !== 0 || output !== "hello") {
    console.log("cat exit=" + code + " output=" + JSON.stringify(output));
    return 9;
  }
  const result = await new Promise((resolve, reject) =>
    execFile("/bin/sh", ["-c", "printf ok"], (err, stdout) => err ? reject(err) : resolve(stdout)));
  if (result !== "ok") return 10;
  const terminated = spawn("/bin/sleep", ["1"], { stdio:"ignore" });
  const closed = once(terminated, "close");
  if (!terminated.kill("SIGTERM") || !terminated.killed) return 11;
  const [exit, signal] = await closed;
  return exit === null && signal === "SIGTERM" ? 42 : 12;
}
`;

test("process and terminal fixture matches Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(source) + "\nconsole.log(await run());",
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^42\s*$/);
});

test("native process and terminal modules share streams and POSIX status", () => {
  verifyHostedFixture(
    source,
    "m3p3-node-process-tty",
    [
      [
        "node:child_process",
        "packages/native-runtime/src/node/child-process.ts",
      ],
      ["node:tty", "packages/native-runtime/src/node/tty.ts"],
      ["node:events", "packages/native-runtime/src/node/events.ts"],
      ["node:readline", "packages/native-runtime/src/node/readline.ts"],
      ["node:stream", "packages/native-runtime/src/node/stream.ts"],
      ["node:fs", "packages/native-runtime/src/node/fs.ts"],
    ],
    [],
    [],
    [],
    {
      nodeEventLoop: true,
      managedBytes: 134217728,
      allocationCapacity: 1048576,
    },
  );
});
