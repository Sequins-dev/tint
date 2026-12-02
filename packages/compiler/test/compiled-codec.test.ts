import assert from "node:assert/strict";
import test from "node:test";
import {
  compileMacOSProgram,
  compileX64Program,
  linkMacOSProgram,
  linkX64Program,
} from "../src/build.ts";
import {
  decodeCompiledMacOSProgram,
  decodeCompiledRuntimeUnits,
  decodeCompiledUnitHost,
  decodeCompiledX64Program,
  decodeCompiledX64RuntimeUnit,
  encodeCompiledMacOSProgram,
  encodeCompiledRuntimeUnits,
  encodeCompiledX64Program,
  encodeCompiledX64RuntimeUnit,
} from "../src/compiled-codec.ts";
import { projectBuildRequest, projectRoots } from "../src/project.ts";
import { darwinAArch64Target, linuxX86_64Target } from "@tint/platform/target";
import { createSourceTextView } from "@tint/source/text";
import { parseModule } from "@tint/typescript/syntax";
import { workspaceModules } from "../../../tools/workspace-sources.ts";

function sampleRequest(
  target: typeof darwinAArch64Target | typeof linuxX86_64Target,
) {
  const entryText =
    'export function run(): number { const s = "hello\\ud800world"; return s.length + 31; }';
  const parsed = parseModule(createSourceTextView(entryText));
  assert.ok(parsed.ok);
  const modules = [
    ...workspaceModules(projectRoots()),
    {
      id: "entry.ts",
      module: parsed.value,
      dependencies: new Map<string, string>(),
    },
  ];
  const base = projectBuildRequest(modules, () => {});
  return {
    ...base,
    target,
    entry: "entry.ts",
    start: "run",
    identifier: "compiled-codec-test",
    managedBytes: 4194304,
    allocationCapacity: 65536,
    rootCapacity: 4096,
    stackBytes: target.arch === "x86_64" ? 4194304 : 1048576,
    runtimeEntry: "initializeGenerationalRuntime" as const,
  };
}

test("compiled-codec round-trips AArch64 runtime units and compiled program byte-identically", () => {
  const request = sampleRequest(darwinAArch64Target);
  let capturedUnits:
    Parameters<typeof encodeCompiledRuntimeUnits>[1] | undefined;
  const compiled = compileMacOSProgram({
    ...request,
    runtimeUnits: (_inputs, compile) => {
      const result = compile();
      if (result.ok) {
        const { allocatorSource: _ignored, ...stored } = result.value;
        capturedUnits = stored;
      }
      return result;
    },
  });
  assert.ok(compiled.ok, JSON.stringify(compiled));
  assert.ok(capturedUnits !== undefined);

  const encodedUnits = encodeCompiledRuntimeUnits("rt-key-1", capturedUnits);
  assert.ok(encodedUnits !== undefined);
  const decodedUnits = decodeCompiledRuntimeUnits(encodedUnits);
  assert.ok(decodedUnits !== undefined);
  assert.equal(decodedUnits.key, "rt-key-1");
  assert.deepEqual(
    decodedUnits.units.allocator.code,
    capturedUnits.allocator.code,
  );
  assert.deepEqual(
    decodedUnits.units.runtime.native.code,
    capturedUnits.runtime.native.code,
  );

  const { allocatorSource, ...storedProgram } = compiled.value;
  const encodedProgram = encodeCompiledMacOSProgram(
    "prog-key-1",
    storedProgram,
  );
  assert.ok(encodedProgram !== undefined);
  const decodedProgram = decodeCompiledMacOSProgram(encodedProgram);
  assert.ok(decodedProgram !== undefined);
  assert.equal(decodedProgram.key, "prog-key-1");

  const viaDispatch = decodeCompiledUnitHost(encodedProgram);
  assert.ok(viaDispatch !== undefined);
  assert.equal(viaDispatch.key, "prog-key-1");

  const originalImage = linkMacOSProgram(compiled.value, request);
  const restoredImage = linkMacOSProgram(
    { ...decodedProgram.program, allocatorSource },
    request,
  );
  assert.ok(originalImage.ok);
  assert.ok(restoredImage.ok);
  assert.deepEqual(restoredImage.value, originalImage.value);

  // Reject wrong kind or truncated bytes.
  assert.equal(decodeCompiledRuntimeUnits(encodedProgram), undefined);
  assert.equal(decodeCompiledMacOSProgram(encodedUnits), undefined);
  assert.equal(
    decodeCompiledUnitHost(encodedProgram.subarray(0, 12)),
    undefined,
  );
});

test("compiled-codec round-trips Linux x86-64 runtime unit and compiled program byte-identically", () => {
  const request = sampleRequest(linuxX86_64Target);
  let capturedUnit:
    Parameters<typeof encodeCompiledX64RuntimeUnit>[1] | undefined;
  const compiled = compileX64Program({
    ...request,
    x64RuntimeUnit: (_inputs, compile) => {
      const result = compile();
      if (result.ok) capturedUnit = result.value;
      return result;
    },
  });
  assert.ok(compiled.ok, JSON.stringify(compiled));
  assert.ok(capturedUnit !== undefined);

  const encodedUnit = encodeCompiledX64RuntimeUnit("x64-rt-key", capturedUnit);
  assert.ok(encodedUnit !== undefined);
  const decodedUnit = decodeCompiledX64RuntimeUnit(encodedUnit);
  assert.ok(decodedUnit !== undefined);
  assert.equal(decodedUnit.key, "x64-rt-key");
  assert.deepEqual(decodedUnit.unit.native.code, capturedUnit.native.code);
  assert.deepEqual(decodedUnit.unit.native.data, capturedUnit.native.data);

  const encodedProgram = encodeCompiledX64Program(
    "x64-prog-key",
    compiled.value,
  );
  assert.ok(encodedProgram !== undefined);
  const decodedProgram = decodeCompiledX64Program(encodedProgram);
  assert.ok(decodedProgram !== undefined);
  assert.equal(decodedProgram.key, "x64-prog-key");

  const viaDispatch = decodeCompiledUnitHost(encodedProgram);
  assert.ok(viaDispatch !== undefined);
  assert.equal(viaDispatch.key, "x64-prog-key");

  const originalImage = linkX64Program(compiled.value, request);
  const restoredImage = linkX64Program(decodedProgram.program, request);
  assert.ok(originalImage.ok);
  assert.ok(restoredImage.ok);
  assert.deepEqual(restoredImage.value, originalImage.value);

  assert.equal(decodeCompiledX64RuntimeUnit(encodedProgram), undefined);
  assert.equal(decodeCompiledX64Program(encodedUnit), undefined);
});
