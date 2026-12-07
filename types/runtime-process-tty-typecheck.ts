import { spawn, spawnSync, execFile } from "node:child_process";
import { isatty, WriteStream } from "node:tty";

export function childAndTerminal(fd: number, signal: AbortSignal): number {
  const child = spawn("cat", ["-n"], {
    signal,
    stdio: ["pipe", "pipe", "ignore"],
    argv0: "cat-custom",
    detached: false,
    windowsHide: true,
    windowsVerbatimArguments: false,
    serialization: "json",
  });
  const _spawnfile: string = child.spawnfile;
  const _spawnargs: string[] = child.spawnargs;
  const _connected: boolean = child.connected;
  const _stdioLen: number = child.stdio.length;
  void (_spawnfile && _spawnargs && _connected && _stdioLen);
  child.stdin?.write("input");
  child.once("exit", (code, signal) => {
    if (code !== null) code.toFixed();
    signal?.toUpperCase();
  });
  child[Symbol.dispose]();
  const syncResult = spawnSync("echo", ["output"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", { fd }],
  });
  const text: string | null = syncResult.stdout;
  const _output: (string | null)[] | null = syncResult.output;
  void _output;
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
