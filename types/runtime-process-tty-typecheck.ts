import { spawn, spawnSync, execFile } from "node:child_process";
import { isatty, WriteStream } from "node:tty";

export function childAndTerminal(fd: number, signal: AbortSignal): number {
  const child = spawn("cat", ["-n"], {
    signal,
    stdio: ["pipe", "pipe", "ignore"],
  });
  child.stdin?.write("input");
  child.once("exit", (code, signal) => {
    if (code !== null) code.toFixed();
    signal?.toUpperCase();
  });
  child[Symbol.dispose]();
  const text: string | null = spawnSync("echo", ["output"], {
    encoding: "utf8",
  }).stdout;
  execFile("echo", ["world"], (error, output) => {
    if (error === null) output.toUpperCase();
  });
  if (isatty(fd)) {
    const output = new WriteStream(fd);
    output.once("resize", () => output.getWindowSize());
    output.cursorTo(0, 0);
  }
  return text?.length ?? 0;
}
