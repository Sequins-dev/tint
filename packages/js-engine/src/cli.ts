import { runCompilerCli } from "@tint/compiler/cli";
import { createCliGeneralLowering } from "./cli-general.ts";

export { createCliGeneralLowering } from "./cli-general.ts";

export function main(): number {
  return runCompilerCli(undefined, createCliGeneralLowering);
}
