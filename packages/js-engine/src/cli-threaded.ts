import { runThreadedCompilerCli } from "@tint/compiler/cli-threaded";
import { createCliGeneralLowering } from "./cli.ts";

export function main(): number {
  return mainThreaded(0);
}

export function mainThreaded(workerArgument: number): number {
  return runThreadedCompilerCli(workerArgument, createCliGeneralLowering);
}
