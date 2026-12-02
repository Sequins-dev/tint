import { runGeneralLowererCli } from "@tint/compiler/general-host";
import { createCliGeneralLowering } from "./cli-general.ts";

export function main(): number {
  return runGeneralLowererCli(createCliGeneralLowering);
}
