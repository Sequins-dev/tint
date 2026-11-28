import { createScriptEntryCompiler as createArm64Compiler } from "./script-compile-arm64.ts";
import { createScriptEntryCompiler as createX64Compiler } from "./script-compile-x64.ts";
import type {
  ScriptEntryCompilerHost,
  ScriptEntryCompilerLimits,
  ScriptEntrySurface,
} from "./script-compile-core.ts";
import type { Module } from "@tint/typescript/syntax";
import type {
  ScriptEntryCompilation,
  ScriptEntryShape,
} from "../script-evaluation.ts";

export type {
  ScriptEntryCompilerHost,
  ScriptEntryCompilerLimits,
  ScriptEntrySurface,
} from "./script-compile-core.ts";
export const scriptEntrySupportsTemplateSites = true;
export const scriptEntrySupportsLiteralTables = true;
export {
  abstractScriptLiterals,
  defaultMaxSharedScriptEntries,
} from "./script-compile-core.ts";

export function createScriptEntryCompiler(
  surface: ScriptEntrySurface,
  host: ScriptEntryCompilerHost,
  limits: ScriptEntryCompilerLimits,
): (module: Module, shape?: ScriptEntryShape) => ScriptEntryCompilation {
  if (host.storage.architecture === "x86_64")
    return createX64Compiler(surface, host, limits);
  return createArm64Compiler(surface, host, limits);
}
