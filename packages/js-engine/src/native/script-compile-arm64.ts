import { prepareManagedSurfaceEntry } from "@tint/compiler/native/managed-jit-arm64";
import {
  linkManagedSurfaceModule,
  type ManagedSurfaceEntryRequest,
} from "@tint/compiler/native/script-service";
import { engineCodeFunctions } from "./code-storage.ts";
import {
  createScriptEntryCompilerForTarget,
  type ScriptBackendResult,
  type ScriptEntryCompilerHost,
  type ScriptEntryCompilerLimits,
  type ScriptEntrySurface,
} from "./script-compile-core.ts";
import type { Module } from "@tint/typescript/syntax";
import type {
  ScriptEntryCompilation,
  ScriptEntryShape,
} from "../script-evaluation.ts";

function compileScriptEntry(
  request: ManagedSurfaceEntryRequest,
  host: ScriptEntryCompilerHost,
  maximum: number,
): ScriptBackendResult {
  const prepared = prepareManagedSurfaceEntry(request);
  if (!prepared.ok) return { ok: false, stage: prepared.error.stage };
  const entry = prepared.value,
    native = entry.native;
  if (native.code.length > maximum) return { ok: false, stage: "budget" };
  return {
    ok: true,
    entryOffset: entry.entryOffset,
    functions: engineCodeFunctions(native.functions),
    linked: linkManagedSurfaceModule(
      request.read,
      native,
      host.readWord,
      host.domain(),
    ),
  };
}

export function createScriptEntryCompiler(
  surface: ScriptEntrySurface,
  host: ScriptEntryCompilerHost,
  limits: ScriptEntryCompilerLimits,
): (module: Module, shape?: ScriptEntryShape) => ScriptEntryCompilation {
  return createScriptEntryCompilerForTarget(
    surface,
    host,
    limits,
    (request, compilerHost, maximum) =>
      compileScriptEntry(request, compilerHost, maximum),
  );
}
