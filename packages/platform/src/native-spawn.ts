import { runPosixProcess } from "@tint/native-runtime/process-spawn";
import type { NativeSpawnResult } from "./spawn.ts";

/** Native implementation of `@tint/platform/spawn` backed by POSIX
 * `posix_spawnp` + `waitpid` in `@tint/native-runtime/process-spawn`. */
export function runNativeProcess(
  command: string,
  args: readonly string[],
): NativeSpawnResult {
  return runPosixProcess(command, args);
}
