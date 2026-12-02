import { runCompilerCli } from "./cli.ts";
import type { CliGeneralLoweringFactory } from "./cli-general.ts";
import {
  buildParallelMacOSProgram,
  runFragmentWorker,
} from "./parallel-emission.ts";

export function runThreadedCompilerCli(
  workerArgument: number,
  createGeneral?: CliGeneralLoweringFactory,
): number {
  if (workerArgument !== 0) return runFragmentWorker(workerArgument);
  return runCompilerCli(buildParallelMacOSProgram, createGeneral);
}

export function main(): number {
  return mainThreaded(0);
}

export function mainThreaded(workerArgument: number): number {
  return runThreadedCompilerCli(workerArgument);
}
