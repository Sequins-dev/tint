import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { deserialize, serialize } from "node:v8";
import { prepareDateTimeNativeService } from "./date-time-native-service.ts";
import { frozenNativeRunIdentity } from "./native-run-journal.ts";
import {
  workspaceModuleLoader,
  workspaceModules,
  workspaceSources,
  workspaceSourceIdentity,
} from "./workspace-sources.ts";
import { projectRoots, projectBuildRequest } from "@tint/compiler/cli";
import {
  eventLoopNodeBuiltinForDependency,
  findDisabledEventLoopGlobalError,
  usesEventLoopGlobals,
} from "@tint/compiler/general-globals";
import { createSourceText } from "@tint/source/text";
import {
  bindingIdentifiers,
  parseModule,
  type Module,
} from "@tint/typescript/syntax";
import {
  buildMacOSProgram,
  compileMacOSProgram,
  linkMacOSProgram,
  type BuildRequest,
  type CompiledRuntimeUnits,
  type CompiledRuntimeUnitsResult,
  type CompiledX64RuntimeUnit,
  type CompiledX64RuntimeUnitResult,
  type ImageOperationRange,
  type RuntimeUnitInputs,
  type X64RuntimeUnitInputs,
} from "@tint/compiler/build";
import type { SourceModule } from "@tint/typescript/modules/model";
import {
  createSourceModuleLoader,
  sourceLanguageForId,
  type SourceLanguage,
  type SourceModuleText,
} from "@tint/typescript/modules";
import type { ModuleIR } from "@tint/ir/scalar";
import { createGeneralLowering } from "@tint/js-engine/program";
import { formatModule } from "./ir-dump/format.ts";
import {
  createBuildObservation,
  observabilityOptions,
} from "./observability/build-observer.ts";
import {
  expandForeignInputs,
  foreignRuntimeBindings,
  foreignRuntimeModules,
  prepareForeignLibrary,
  type ForeignLibrary,
  type GeneralFallbackFunction,
  type GeneralFallbackClass,
  type NativeForeignBinding,
  type NativeForeignMemoryBinding,
  type NativeHostBinding,
  type NativeRecordBinding,
  type NativeWeakBinding,
  type RuntimeSource,
  type ManagedSurfaceRequest,
} from "@tint/compiler/native";
import {
  nativeFixtureTarget,
  nativeScriptCallsEnabled,
} from "./native-host-target.ts";
import { writeNodeExecutable } from "./node-file-host.ts";
import {
  buildNativeFixture,
  type NativeFixtureBuild,
} from "./gate/native-fixture.ts";
import { withGateLock } from "./gate/lock.ts";
import { nativeArtifact, runNativeBatch } from "./native-target-runner.ts";
import {
  cryptoHostBindings,
  cryptoHostRuntimes,
} from "./node-crypto-host-options.ts";
/** Build target and execution runner are selected independently. */
const fixtureTarget = nativeFixtureTarget();
import type { CLibraryManifestEntry } from "@tint/abi/c";
import type { WorkspaceSourceSnapshot } from "./workspace-sources.ts";
import {
  prepareProgramScriptService,
  programScriptServiceModule,
} from "./program-script-service.ts";
import { fixtureModuleSourceText } from "./native-suite-runner.ts";

const foreignSnapshots = new WeakMap<
  WorkspaceSourceSnapshot,
  {
    readonly snapshot: WorkspaceSourceSnapshot;
    readonly libraries: readonly ForeignLibrary[];
  }
>();
/** The captured snapshot with its C binding declarations expanded into
 * generated modules (docs/native-ffi.md), as the compiler CLI loads it. */
export function expandForeignSnapshot(captured: WorkspaceSourceSnapshot): {
  readonly snapshot: WorkspaceSourceSnapshot;
  readonly libraries: readonly ForeignLibrary[];
} {
  const cached = foreignSnapshots.get(captured);
  if (cached !== undefined) return cached;
  const expanded = expandForeignInputs(captured.inputs, fixtureTarget.c);
  if (!expanded.ok) throw Error(expanded.error);
  const result = {
    snapshot: {
      ...captured,
      inputs: expanded.value.inputs,
      mappings: [...captured.mappings, ...expanded.value.mappings],
    },
    libraries: expanded.value.libraries,
  };
  foreignSnapshots.set(captured, result);
  return result;
}
/** A fixture-local C binding declaration module (docs/native-ffi.md). */
export interface FixtureForeignDeclaration {
  readonly id: string;
  readonly text: string;
  /** Library manifest entries the declaration may use (e.g. an optional
   * library), as a build request's additions to `cLibraryManifest`. */
  readonly manifest?: readonly CLibraryManifestEntry[];
}

/** Builds in one process share the workspace parse and the compiled runtime
 * units while the workspace sources are unchanged; the images are the same.
 * TINT_FIXTURE_CACHE=0, read per build, starts every build from scratch. */
function fixtureCache(): boolean {
  return process.env.TINT_FIXTURE_CACHE !== "0";
}
/** Runtime unit compiles, reuses in this process and restores from the
 * gate's cache directory (see shareRuntimeUnits). */
export const fixtureCacheStatistics = { compiled: 0, shared: 0, restored: 0 };
/** Runtime units shared by every test process of one native batch: beside
 * its journal (TINT_GATE_NATIVE_IMAGES), or in TINT_FIXTURE_CACHE_DIRECTORY.
 * Standalone runs keep them in their process only. */
function fixtureCacheDirectory(): string | undefined {
  if (!fixtureCache()) return undefined;
  const directory = process.env.TINT_FIXTURE_CACHE_DIRECTORY;
  if (directory) return directory;
  const journal = process.env.TINT_GATE_NATIVE_IMAGES;
  return journal ? join(dirname(journal), "fixture-cache") : undefined;
}
/** Parsed workspace modules, by syntax tree, with the identity of the
 * captured sources they were parsed from: only those can be restored from
 * another process's cache entry. */
const snapshotSyntax = new WeakMap<object, string>();
function snapshotModules(
  roots: readonly string[],
  snapshot: WorkspaceSourceSnapshot,
  identity: string,
): readonly SourceModule[] {
  const modules = workspaceModules(roots, snapshot);
  for (const module of modules) snapshotSyntax.set(module.module, identity);
  return modules;
}
/** The cache file of runtime units compiled only from captured workspace
 * sources, or undefined when a fixture supplies or transforms one of them. */
function runtimeUnitsFile(inputs: RuntimeUnitInputs): string | undefined {
  const directory = fixtureCacheDirectory();
  const identity = snapshotSyntax.get(inputs.modules[0]?.module ?? {});
  if (
    directory === undefined ||
    identity === undefined ||
    inputs.allocator === undefined ||
    !inputs.modules.every(
      (source) => snapshotSyntax.get(source.module) === identity,
    )
  )
    return undefined;
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        "tint-fixture-runtime-units-v1",
        identity,
        fixtureTarget.name,
        inputs.key,
        inputs.allocator.id,
        inputs.modules.map((source) => [
          source.id,
          [...source.dependencies].sort(),
        ]),
      ]),
    )
    .digest("hex");
  return join(directory, "runtime-units-" + key + ".v8");
}
/** Restore runtime units from the cache file. The allocator source is not
 * cloneable (it may hold position callbacks); it comes from this build's
 * inputs, parsed from the same sources. */
function restoreRuntimeUnits(
  file: string,
  inputs: RuntimeUnitInputs,
): CompiledRuntimeUnitsResult | undefined {
  if (inputs.allocator === undefined || !existsSync(file)) return undefined;
  try {
    const entry = deserialize(readFileSync(file)) as {
      readonly file: string;
      readonly units: Omit<CompiledRuntimeUnits, "allocatorSource">;
    };
    const expected = basename(file);
    if (entry.file !== expected && entry.file !== file) return undefined;
    return {
      ok: true,
      value: { ...entry.units, allocatorSource: inputs.allocator },
    };
  } catch {
    // An unreadable entry is compiled again and replaced.
    return undefined;
  }
}
function storeRuntimeUnits(file: string, units: CompiledRuntimeUnits): void {
  mkdirSync(dirname(file), { recursive: true });
  const staging = file + "." + process.pid + ".tmp";
  const { allocatorSource: _source, ...stored } = units;
  writeFileSync(staging, serialize({ file: basename(file), units: stored }));
  renameSync(staging, file);
}
let currentWorkspace:
  | {
      readonly snapshot: WorkspaceSourceSnapshot;
      readonly identity: ReturnType<typeof workspaceSourceIdentity>;
    }
  | undefined;
/** Capture the workspace sources, keeping the previous snapshot object while
 * their identity is unchanged: parsed modules (workspaceModules) and expanded
 * C bindings (expandForeignSnapshot) are cached per snapshot object. */
function captureWorkspace(): NonNullable<typeof currentWorkspace> {
  const snapshot = workspaceSources();
  const identity = workspaceSourceIdentity(snapshot);
  if (!fixtureCache()) return { snapshot, identity };
  if (currentWorkspace?.identity.sha256 !== identity.sha256)
    currentWorkspace = { snapshot, identity };
  return currentWorkspace;
}
/** Runtime units shared by this process's builds (BuildRequest.runtimeUnits).
 * The key holds the units' options and the identity of each parsed source
 * module they are compiled from, so a module parsed from another snapshot or
 * generated by a fixture is a different key. */
const sharedRuntimeUnits = new Map<string, CompiledRuntimeUnitsResult>();
const syntaxIds = new WeakMap<object, number>();
let nextSyntaxId = 0;
function shareRuntimeUnits(
  inputs: RuntimeUnitInputs,
  compile: () => CompiledRuntimeUnitsResult,
): CompiledRuntimeUnitsResult {
  const parts = [inputs.key];
  for (const source of inputs.modules) {
    let syntax = syntaxIds.get(source.module);
    if (syntax === undefined) {
      syntax = nextSyntaxId++;
      syntaxIds.set(source.module, syntax);
    }
    const dependencies = [...source.dependencies]
      .map(([specifier, id]) => specifier + ">" + id)
      .sort();
    parts.push(source.id + "#" + syntax + ":" + dependencies.join(","));
  }
  const key = parts.join("\n");
  const shared = sharedRuntimeUnits.get(key);
  if (shared !== undefined) {
    fixtureCacheStatistics.shared++;
    return shared;
  }
  const file = runtimeUnitsFile(inputs);
  const restored =
    file === undefined ? undefined : restoreRuntimeUnits(file, inputs);
  if (restored !== undefined) {
    fixtureCacheStatistics.restored++;
    sharedRuntimeUnits.set(key, restored);
    return restored;
  }
  fixtureCacheStatistics.compiled++;
  const units = compile();
  if (units.ok) {
    sharedRuntimeUnits.set(key, units);
    if (file !== undefined) storeRuntimeUnits(file, units.value);
  }
  return units;
}

function x64RuntimeUnitFile(inputs: X64RuntimeUnitInputs): string | undefined {
  const directory = fixtureCacheDirectory();
  const identity = snapshotSyntax.get(inputs.modules[0]?.module ?? {});
  if (
    directory === undefined ||
    identity === undefined ||
    !inputs.modules.every(
      (source) => snapshotSyntax.get(source.module) === identity,
    )
  )
    return undefined;
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        "tint-fixture-x64-runtime-unit-v1",
        identity,
        fixtureTarget.name,
        inputs.key,
        inputs.modules.map((source) => [
          source.id,
          [...source.dependencies].sort(),
        ]),
      ]),
    )
    .digest("hex");
  return join(directory, "x64-runtime-unit-" + key + ".v8");
}
function restoreX64RuntimeUnit(
  file: string,
): CompiledX64RuntimeUnitResult | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const entry = deserialize(readFileSync(file)) as {
      readonly file: string;
      readonly unit: CompiledX64RuntimeUnit;
    };
    const expected = basename(file);
    if (entry.file !== expected && entry.file !== file) return undefined;
    return { ok: true, value: entry.unit };
  } catch {
    return undefined;
  }
}
function storeX64RuntimeUnit(file: string, unit: CompiledX64RuntimeUnit): void {
  mkdirSync(dirname(file), { recursive: true });
  const staging = file + "." + process.pid + ".tmp";
  writeFileSync(staging, serialize({ file: basename(file), unit }));
  renameSync(staging, file);
}
const sharedX64RuntimeUnits = new Map<string, CompiledX64RuntimeUnitResult>();
function shareX64RuntimeUnit(
  inputs: X64RuntimeUnitInputs,
  compile: () => CompiledX64RuntimeUnitResult,
): CompiledX64RuntimeUnitResult {
  const parts = [inputs.key];
  for (const source of inputs.modules) {
    let syntax = syntaxIds.get(source.module);
    if (syntax === undefined) {
      syntax = nextSyntaxId++;
      syntaxIds.set(source.module, syntax);
    }
    const dependencies = [...source.dependencies]
      .map(([specifier, id]) => specifier + ">" + id)
      .sort();
    parts.push(source.id + "#" + syntax + ":" + dependencies.join(","));
  }
  const key = parts.join("\n");
  const shared = sharedX64RuntimeUnits.get(key);
  if (shared !== undefined) {
    fixtureCacheStatistics.shared++;
    return shared;
  }
  const file = x64RuntimeUnitFile(inputs);
  const restored = file === undefined ? undefined : restoreX64RuntimeUnit(file);
  if (restored !== undefined) {
    fixtureCacheStatistics.restored++;
    sharedX64RuntimeUnits.set(key, restored);
    return restored;
  }
  fixtureCacheStatistics.compiled++;
  const unit = compile();
  if (unit.ok) {
    sharedX64RuntimeUnits.set(key, unit);
    if (file !== undefined) storeX64RuntimeUnit(file, unit.value);
  }
  return unit;
}

/** Copy an image and its build records (manifest, source, run records) to a
 * new path. A copied manifest names the copied source; the image bytes, and
 * so the manifest's image hash, are unchanged. */
function copyFixtureImage(from: string, to: string): void {
  const prefix = basename(from) + ".";
  copyFileSync(from, to);
  chmodSync(to, 0o755);
  for (const file of readdirSync(dirname(from)))
    if (file.startsWith(prefix))
      copyFileSync(
        join(dirname(from), file),
        to + "." + file.slice(prefix.length),
      );
  const manifest = to + ".manifest.json";
  if (existsSync(manifest)) {
    const record = JSON.parse(readFileSync(manifest, "utf8"));
    if (typeof record.fixture === "string") {
      record.fixture = to + ".source.ts";
      writeFileSync(manifest, JSON.stringify(record, null, 2) + "\n");
    }
  }
}
/** Images of fixed fixtures, built once per process (see sharedFixtureImage). */
const sharedImages = new Map<string, string>();
/** Nesting depth inside `sharedFixtureImage`'s build callback so
 * `buildHostedFixture` does not duplicate shared-suite images under `spec-*`. */
let sharedFixtureBuildDepth = 0;

function recordFixtureCacheEvent(
  envVar: "TINT_FIXTURE_CACHE_USED_LOG" | "TINT_FIXTURE_CACHE_CREATED_LOG",
  entryName: string,
): void {
  const logPath = process.env[envVar];
  if (logPath) appendFileSync(logPath, entryName + "\n");
}

function sha256FileBytes(filePath: string): string {
  const bytes = readFileSync(filePath);
  const hash = createHash("sha256");
  for (let offset = 0; offset < bytes.length; offset += 0x4000000)
    hash.update(bytes.subarray(offset, offset + 0x4000000));
  return hash.digest("hex");
}
/** Build a fixture whose program and options never vary (`key`) once per
 * process, and once per native batch through its cache directory. Every
 * call returns a private copy of the image and its build records, which the
 * caller may delete. Build-affecting TINT_ variables are part of the key. */
export function sharedFixtureImage(
  name: string,
  key: readonly unknown[],
  build: () => string,
): string {
  if (!fixtureCache()) return build();
  const environment = Object.entries(process.env)
    .filter(
      ([variable]) =>
        variable.startsWith("TINT_") &&
        !variable.startsWith("TINT_CI_") &&
        !variable.startsWith("TINT_GATE_") &&
        !variable.startsWith("TINT_FIXTURE_") &&
        variable !== "TINT_BUILD_ONLY" &&
        variable !== "TINT_KEEP_NATIVE" &&
        variable !== "TINT_NATIVE_TARGET" &&
        variable !== "TINT_NATIVE_RUNNER" &&
        !variable.startsWith("TINT_NATIVE_COMPILER") &&
        variable !== "TINT_JS_LOWER" &&
        variable !== "TINT_X64_HOSTED_RUNNER" &&
        variable !== "TINT_X64_RUNNER_TEST" &&
        variable !== "TINT_X64_SCALAR_RUNNER",
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const id = createHash("sha256")
    .update(
      JSON.stringify([
        "tint-fixture-image-v2",
        captureWorkspace().identity.sha256,
        fixtureTarget.name,
        nativeTimeZonePath(),
        name,
        key,
        environment,
      ]),
    )
    .digest("hex");
  let kept = sharedImages.get(id);
  if (kept === undefined || !existsSync(kept)) {
    const cache = fixtureCacheDirectory();
    const stored =
      cache === undefined ? undefined : join(cache, "image-" + id, name);
    const prepare = (): string => {
      if (stored !== undefined && existsSync(stored + ".manifest.json"))
        return stored;
      sharedFixtureBuildDepth++;
      let built: string;
      try {
        built = build();
      } finally {
        sharedFixtureBuildDepth--;
      }
      const staging = mkdtempSync(
        join(
          cache ?? process.env.TINT_FIXTURE_TMPDIR ?? tmpdir(),
          "tint-shared-" + name + "-",
        ),
      );
      copyFixtureImage(built, join(staging, name));
      rmSync(dirname(built), { recursive: true, force: true });
      let location = join(staging, name);
      if (stored !== undefined)
        try {
          renameSync(staging, dirname(stored));
          location = stored;
          recordFixtureCacheEvent(
            "TINT_FIXTURE_CACHE_CREATED_LOG",
            "image-" + id,
          );
        } catch {
          // Another process stored the same image first; keep this copy.
        }
      if (location !== stored)
        process.once("exit", () =>
          rmSync(staging, { recursive: true, force: true }),
        );
      return location;
    };
    if (cache !== undefined) {
      mkdirSync(cache, { recursive: true });
      kept = withGateLock(
        [join(cache, "lock-" + id)],
        "shared-fixture",
        undefined,
        prepare,
      );
    } else kept = prepare();
    sharedImages.set(id, kept);
  }
  recordFixtureCacheEvent("TINT_FIXTURE_CACHE_USED_LOG", "image-" + id);
  const copy = join(
    mkdtempSync(
      join(
        process.env.TINT_FIXTURE_TMPDIR ?? tmpdir(),
        "tint-hosted-" + name + "-",
      ),
    ),
    name,
  );
  copyFixtureImage(kept, copy);
  return copy;
}

type GeneralLowering = ReturnType<typeof createGeneralLowering>;
let generalLowering: GeneralLowering | undefined;
let generalLoweringTimeZone: string | undefined;
let nodeGeneralLowering: GeneralLowering | undefined;
let nodeGeneralLoweringTimeZone: string | undefined;
const eventLoopClockModule = "packages/native-runtime/src/intrinsics/clock.ts";
const sharedBlocksModule = "packages/native-runtime/src/shared-blocks.ts";
const nodeIsolateStackBytes = 16777216;
function nativeTimeZonePath(): string {
  const requested = process.env.TZ;
  const name = requested?.startsWith(":") ? requested.slice(1) : requested;
  if (!name) return "/etc/localtime";
  return name.startsWith("/") ? name : "/usr/share/zoneinfo/" + name;
}
/** General (JavaScript-semantics) lowering for application code the typed
 * pipeline rejects, with console output through the hosted fs binding.
 * TINT_GENERAL_FALLBACK=0 disables retries while retaining the worker image
 * composition used by the typed path. Read per build: fixtures can set the
 * variable after importing this module. */
export function workspaceGeneralLowering(
  functionFallback = false,
  nodeEventLoop = false,
  workerImage?: {
    readonly managedBytes: number;
    readonly stackBytes: number;
    readonly nodeHosted: boolean;
  },
  nodeVm = false,
  evalService = false,
): GeneralLowering | undefined {
  if (process.env.TINT_GENERAL_FALLBACK === "0" && workerImage === undefined)
    return undefined;
  const timeZonePath = nativeTimeZonePath();
  const cached = nodeEventLoop ? nodeGeneralLowering : generalLowering;
  const cachedTimeZone = nodeEventLoop
    ? nodeGeneralLoweringTimeZone
    : generalLoweringTimeZone;
  if (
    !functionFallback &&
    workerImage === undefined &&
    !nodeVm &&
    !evalService &&
    cached !== undefined &&
    cachedTimeZone === timeZonePath
  )
    return cached;
  const lowering = createGeneralLowering({
    functionFallback,
    ...(nodeVm
      ? {
          nodeVm: {
            module: "packages/js-engine/src/node-vm.ts",
            service: programScriptServiceModule,
          },
        }
      : {}),
    ...(evalService
      ? {
          evalService: {
            evaluator: "packages/js-engine/src/script-evaluation.ts",
            service: programScriptServiceModule,
          },
        }
      : {}),
    nativeScriptCalls: nativeScriptCallsEnabled(),
    runtime: {
      objects: "packages/js-runtime/src/objects/index.ts",
      modules: "packages/js-runtime/src/modules/index.ts",
      globalEnvironment: "packages/js-runtime/src/environments/global/index.ts",
      environmentRecords:
        "packages/js-runtime/src/environments/records/index.ts",
    },
    output: {
      module: "packages/native-runtime/src/intrinsics/fs.ts",
      name: "write",
    },
    weakStorage: "packages/native-runtime/src/intrinsics/weak.ts",
    sharedMemory: {
      sharedBlocks: sharedBlocksModule,
      sharedAtomics: "packages/native-runtime/src/intrinsics/shared-atomics.ts",
      memory: "packages/native-runtime/src/intrinsics/memory.ts",
      adoptExternal: "packages/native-runtime/src/ffi/primitives.ts",
    },
    dateTime: {
      clock: eventLoopClockModule,
      fs: "packages/platform/src/" + fixtureTarget.os + "/fs.ts",
      files: "packages/platform/src/files/service.ts",
      tzif: "packages/foundation/src/chrono/tzif/index.ts",
      timeZonePath,
    },
    random: "packages/native-runtime/src/intrinsics/random.ts",
    ...(nodeEventLoop
      ? {
          nodeEventLoop: {
            globals: "packages/native-runtime/src/node/event-loop-globals.ts",
            driver: "packages/native-runtime/src/event-loop-reactor.ts",
            clock: eventLoopClockModule,
            memory: "packages/native-runtime/src/intrinsics/memory.ts",
            console: "packages/native-runtime/src/node/console.ts",
            performance: "packages/native-runtime/src/node/perf-hooks.ts",
            webStreams: "packages/native-runtime/src/node/stream-web.ts",
            webNetwork: "packages/native-runtime/src/node/web-network.ts",
            webChannels: "packages/native-runtime/src/node/web-channels.ts",
            reactor:
              "packages/platform/src/" + fixtureTarget.os + "/reactor.ts",
          },
        }
      : {}),
    ...(workerImage === undefined
      ? {}
      : {
          nodeWorkers: {
            host: "packages/native-runtime/src/node/worker-host.ts",
            shared: sharedBlocksModule,
            lifecycle: "packages/native-runtime/src/worker-lifecycle.ts",
            threadHost: "packages/platform/src/workers.ts",
            typedBindings:
              "packages/native-runtime/src/node/worker-threads-native.ts",
            managedBytes: workerImage.managedBytes,
            nodeHosted: workerImage.nodeHosted,
            stackBytes: workerImage.stackBytes,
          },
        }),
  });
  if (
    !functionFallback &&
    workerImage === undefined &&
    !nodeVm &&
    !evalService
  ) {
    if (nodeEventLoop) {
      nodeGeneralLowering = lowering;
      nodeGeneralLoweringTimeZone = timeZonePath;
    } else {
      generalLowering = lowering;
      generalLoweringTimeZone = timeZonePath;
    }
  }
  return lowering;
}

/** Build through the full hosted pipeline and run through the target runner.
 * Returns the image path (kept only with TINT_BUILD_ONLY=1 or
 * TINT_KEEP_NATIVE=1). */
/** One declaration per runtime module: a fixture's own and the ones its
 * imports bring (the FFI runtimes declare intrinsics/memory.ts, which shared
 * buffer fixtures also bind). The first namespace stands; retained exports
 * merge, and a whole-module declaration retains everything. */
function mergeRuntimes(
  runtimes: readonly RuntimeSource[],
): readonly RuntimeSource[] {
  const merged: RuntimeSource[] = [];
  for (const runtime of runtimes) {
    const at = merged.findIndex((entry) => entry.module === runtime.module);
    const existing = merged[at];
    if (existing === undefined) {
      merged.push(runtime);
      continue;
    }
    const first = existing.retainedExports,
      second = runtime.retainedExports;
    merged[at] =
      first === undefined || second === undefined
        ? { module: existing.module, namespace: existing.namespace }
        : {
            ...existing,
            retainedExports: [
              ...first,
              ...second.filter((name) => !first.includes(name)),
            ],
          };
  }
  return merged;
}
function moduleExportsName(module: Module, name: string): boolean {
  for (const statement of module.statements) {
    if (statement === undefined) continue;
    if (
      (statement.kind === "function" || statement.kind === "class") &&
      statement.exported === true &&
      statement.name === name
    )
      return true;
    if (statement.kind === "variable" && statement.exported === true) {
      for (const declaration of statement.declarations) {
        if (declaration === undefined) continue;
        for (const identifier of bindingIdentifiers(declaration))
          if (identifier?.name === name) return true;
      }
    }
    if (statement.kind === "export" && !statement.declaration.typeOnly) {
      for (const binding of statement.declaration.bindings ?? [])
        if (
          binding !== undefined &&
          !binding.typeOnly &&
          binding.exported === name
        )
          return true;
    }
  }
  return false;
}

function buildHostedFixture(
  text: string,
  name: string,
  dependencies: readonly [string, string][] = [],
  generatedModules: readonly SourceModule[] = [],
  recordBindings: readonly NativeRecordBinding[] = [],
  additionalRuntimes: readonly RuntimeSource[] = [],
  options: {
    readonly allowJit?: boolean;
    /** BuildRequest.trustedExecutableCode (a trust boundary; see
     * docs/native-code-loading.md). */
    readonly trustedExecutableCode?: boolean;
    readonly threaded?: boolean;
    readonly threadExitPipe?: boolean;
    readonly workerModules?: readonly string[];
    readonly hostBindings?: readonly NativeHostBinding[];
    /** Project bindings to leave out, so the bound functions keep their
     * portable bodies (e.g. cpu-sha256, forcing the portable SHA-256). */
    readonly omittedHostOperations?: readonly NativeHostBinding["operation"][];
    /** Fixture-local binding declarations and explicit c-call bindings. */
    readonly foreignDeclarations?: readonly FixtureForeignDeclaration[];
    readonly foreignBindings?: readonly NativeForeignBinding[];
    readonly foreignMemoryBindings?: readonly NativeForeignMemoryBinding[];
    readonly weakBindings?: readonly NativeWeakBinding[];
    readonly managedSurfaces?: readonly ManagedSurfaceRequest[];
    readonly nativeServices?: BuildRequest["nativeServices"];
    readonly nativeServiceIdentity?: {
      readonly nativeLinkingMode: "aot-native-services-v1";
      readonly nativeServiceUnitIndexSha256: string;
    };
    readonly runtimeModule?: string;
    readonly runtimeEntry?: Exclude<BuildRequest["runtimeEntry"], undefined>;
    readonly nurseryPolicy?: BuildRequest["nurseryPolicy"];
    readonly managedBytes: number;
    readonly allocationCapacity: number;
    readonly stackBytes?: number;
    readonly rootCapacity?: number;
    /** Fail instead of falling back to general semantics (benchmarks whose
     * measurements must be of typed code). */
    readonly requireTyped?: boolean;
    readonly nodeEventLoop?: boolean;
    readonly nodeWorkers?: boolean;
    readonly nodeVm?: boolean;
    readonly evalService?: boolean;
    readonly nodeWorkerLibrary?: boolean;
    /** Host validation over captured application sources, when supplied. */
    readonly validateSource?: GeneralLowering["validateSource"];
    readonly functionFallback?: boolean;
    /** Replay fixtures and these helper modules from captured source text. */
    readonly replaySources?: readonly SourceModuleText[];
    readonly optimization?: BuildRequest["optimization"];
    readonly onFallbackTrigger?: (
      trigger: NonNullable<Parameters<GeneralLowering["lower"]>[0]["trigger"]>,
    ) => void;
    /** Receives the general fallback when one was used (also reported on
     * stderr). */
    readonly onGeneralFallback?: (
      modules: readonly string[],
      reason: string,
    ) => void;
    /** Generic instantiation budget; defaults to the compiler project's. */
    readonly maxSpecializations?: number;
    /** Runtime diagnostics (docs/runtime-diagnostics.md); each defaults to
     * its TINT_STACK_TRACES / TINT_SIGNPOSTS / TINT_JIT_DEBUG variable. */
    readonly stackTraces?: boolean;
    readonly signposts?: boolean;
    readonly jitDebugInterface?: boolean;
    /** Heap introspection (docs/native-heap-profiling.md); defaults to
     * TINT_HEAP_INTROSPECTION, else to debug symbols. */
    readonly heapIntrospection?: boolean;
    /** Every far-reach code form (docs/large-images.md); defaults to
     * TINT_FORCE_FAR_REACH. */
    readonly forceFarReach?: boolean;
    /** Optional exported start function. Defaults to `"run"` when the entry
     * module exports `run`, otherwise `undefined` (pure top-level ESM module
     * execution exiting with `process.exitCode ?? 0`). */
    readonly start?: string | undefined;
    /** Verification-only gap before the compiled program. The ordinary
     * allocator, runtime, program, startup and writers still run unchanged. */
    readonly programPaddingBytes?: number;
    /** Source grammar for the entry fixture module (default: "typescript"). */
    readonly language?: SourceLanguage;
  } = {
    managedBytes: 4194304,
    allocationCapacity: 65536,
  },
): string | NativeFixtureBuild {
  const bytes = new TextEncoder().encode(text);
  const functionFallback =
    options.functionFallback === true && options.validateSource !== undefined;
  const workerImage =
    options.nodeWorkers === true
      ? {
          managedBytes: options.managedBytes,
          nodeHosted: options.nodeWorkerLibrary === true,
          stackBytes: options.stackBytes ?? nodeIsolateStackBytes,
        }
      : undefined;
  const replaySources = options.replaySources;
  const fixtureSource =
    options.language === "javascript" ? "fixture.js" : "fixture";
  const original =
    replaySources === undefined
      ? (() => {
          const source = createSourceText(bytes, bytes.length);
          assert.ok(source.ok);
          const parsed = parseModule(source.value, options.language);
          assert.ok(parsed.ok, JSON.stringify(parsed));
          return {
            id: fixtureSource,
            module: parsed.value,
            dependencies: new Map(dependencies),
            sourcePosition: (offset: number) => {
              const position = source.value.positionAt(offset);
              return position.ok ? position.value : undefined;
            },
          };
        })()
      : undefined;
  const scannedModules: SourceModule[] = [];
  if (original !== undefined) {
    scannedModules.push(original, ...generatedModules);
  } else if (replaySources !== undefined) {
    const parseForScan = (
      id: string,
      sourceBytes: Uint8Array,
      deps: ReadonlyMap<string, string>,
      language: SourceLanguage | undefined,
    ): SourceModule | undefined => {
      const source = createSourceText(sourceBytes, sourceBytes.length);
      if (!source.ok) return undefined;
      const parsed = parseModule(
        source.value,
        language ?? sourceLanguageForId(id),
      );
      if (!parsed.ok) return undefined;
      return { id, module: parsed.value, dependencies: deps };
    };
    const entryScan = parseForScan(
      fixtureSource,
      bytes,
      new Map(dependencies),
      options.language,
    );
    if (entryScan !== undefined) scannedModules.push(entryScan);
    for (const replay of replaySources) {
      const replayBytes = new TextEncoder().encode(replay.text);
      const scanned = parseForScan(
        replay.id,
        replayBytes,
        replay.dependencies,
        replay.language,
      );
      if (scanned !== undefined) scannedModules.push(scanned);
    }
  }
  const firstEventLoopBuiltin = (): string | undefined => {
    for (const [specifier, target] of dependencies) {
      const builtin = eventLoopNodeBuiltinForDependency(specifier, target);
      if (builtin !== undefined) return builtin;
    }
    for (const mod of scannedModules) {
      for (const [specifier, target] of mod.dependencies) {
        const builtin = eventLoopNodeBuiltinForDependency(specifier, target);
        if (builtin !== undefined) return builtin;
      }
    }
    return undefined;
  };
  let needsNodeLoop: boolean;
  if (options.nodeEventLoop === false) {
    if (workerImage !== undefined) {
      throw Error(
        "node:worker_threads requires the Node event loop (disabled by nodeEventLoop: false)",
      );
    }
    const globalError = findDisabledEventLoopGlobalError(
      scannedModules,
      "nodeEventLoop: false",
    );
    if (globalError !== undefined) throw Error(globalError);
    const builtin = firstEventLoopBuiltin();
    if (builtin !== undefined) {
      throw Error(
        "module '" +
          builtin +
          "' requires the Node event loop (disabled by nodeEventLoop: false)",
      );
    }
    needsNodeLoop = false;
  } else if (options.nodeEventLoop === true || workerImage !== undefined) {
    needsNodeLoop = true;
  } else if (options.requireTyped === true) {
    needsNodeLoop = false;
  } else {
    needsNodeLoop =
      scannedModules.some((mod) => usesEventLoopGlobals(mod)) ||
      firstEventLoopBuiltin() !== undefined;
  }
  const general = workspaceGeneralLowering(
    functionFallback,
    needsNodeLoop,
    workerImage,
    options.nodeVm,
    options.evalService,
  );
  const eventLoop = needsNodeLoop && general !== undefined;
  /** The general fallback's reason, when the program took it. */
  let generalFallback: string | undefined;
  let fallbackFunctions: readonly GeneralFallbackFunction[] | undefined;
  let fallbackClasses: readonly GeneralFallbackClass[] | undefined;
  const stackTraces =
      options.stackTraces ?? process.env.TINT_STACK_TRACES === "1",
    signposts = options.signposts ?? process.env.TINT_SIGNPOSTS === "1",
    jitDebugInterface =
      options.jitDebugInterface ?? process.env.TINT_JIT_DEBUG === "1";
  const heapVariable = process.env.TINT_HEAP_INTROSPECTION,
    heapIntrospection =
      options.heapIntrospection ??
      (heapVariable === undefined ? undefined : heapVariable === "1");
  const { snapshot: captured, identity: sourceSnapshot } = captureWorkspace();
  if ((options.nodeVm || options.evalService) && !options.allowJit)
    throw Error("node:vm/evalService requires executable-code support");
  const scriptService =
    options.nodeVm || options.evalService
      ? prepareProgramScriptService(captured, fixtureTarget.arch)
      : undefined;
  const serviceMode = process.env.TINT_HOSTED_NATIVE_SERVICES;
  if (
    serviceMode !== undefined &&
    serviceMode !== "aot" &&
    serviceMode !== "monolithic"
  )
    throw Error("TINT_HOSTED_NATIVE_SERVICES must be aot, monolithic or unset");
  const observability = observabilityOptions();
  const nativeCompiler = process.env.TINT_NATIVE_COMPILER;
  if (
    nativeCompiler !== undefined &&
    nativeCompiler.length > 0 &&
    replaySources === undefined &&
    serviceMode !== "aot" &&
    // m2p2-node-vm embeds both the full compiler/JIT (programScriptService) and
    // the general Node realm in one monolithic ModuleIR; Node compiles it
    // faster than serial stage1 (~26% faster with the widerProperty Bloom
    // filter), and it is prebuilt once into fixture-cache and reused by shards.
    options.nodeVm !== true &&
    options.evalService !== true &&
    options.validateSource === undefined &&
    options.onFallbackTrigger === undefined &&
    (options.nativeServices === undefined ||
      options.nativeServices.length === 0) &&
    (options.programPaddingBytes ?? 0) === 0 &&
    process.env.TINT_DUMP_IR === undefined &&
    process.env.TINT_OPERATION_RANGES !== "1" &&
    !observability.passStats &&
    !observability.codeSize &&
    observability.passDumps === undefined &&
    observability.remarks === undefined &&
    observability.passLimit === undefined
  ) {
    const serializedGenerated: {
      readonly id: string;
      readonly text: string;
      readonly dependencies: readonly [string, string][];
    }[] = [];
    let allGeneratedHaveText = true;
    for (const mod of generatedModules) {
      const modText = fixtureModuleSourceText(mod);
      if (modText === undefined) {
        allGeneratedHaveText = false;
        break;
      }
      serializedGenerated.push({
        id: mod.id,
        text: modText,
        dependencies: [...mod.dependencies],
      });
    }
    if (allGeneratedHaveText) {
      const entryStart =
        "start" in options
          ? options.start
          : original === undefined || moduleExportsName(original.module, "run")
            ? "run"
            : undefined;
      const maxSpecializations =
        options.maxSpecializations ?? scriptService?.maxSpecializations;
      const generalDisabled =
        process.env.TINT_GENERAL_FALLBACK === "0" && workerImage === undefined;
      const spec = {
        preset: "program" as const,
        target: fixtureTarget.name,
        entry: fixtureSource,
        start: entryStart ?? null,
        identifier: "tint-hosted-" + name,
        extraModules: [
          ...serializedGenerated,
          ...(scriptService?.extraModules ?? []),
          { id: fixtureSource, text, dependencies },
        ],
        foreignDeclarations: (options.foreignDeclarations ?? []).map(
          (decl) => ({
            id: decl.id,
            text: decl.text,
            ...(decl.manifest === undefined ? {} : { manifest: decl.manifest }),
          }),
        ),
        runtimes: [...additionalRuntimes, ...(scriptService?.runtimes ?? [])],
        hostBindings: [
          ...(options.hostBindings ?? []),
          ...(scriptService?.hostBindings ?? []),
        ],
        omittedHostOperations: options.omittedHostOperations ?? [],
        recordBindings: [
          ...recordBindings,
          ...(scriptService === undefined ? [] : [scriptService.view]),
        ],
        weakBindings: options.weakBindings ?? [],
        foreignBindings: options.foreignBindings ?? [],
        foreignMemoryBindings: options.foreignMemoryBindings ?? [],
        managedSurfaces: [
          ...(options.managedSurfaces ?? []),
          ...(scriptService === undefined ? [] : [scriptService.surface]),
        ],
        ...(options.workerModules === undefined
          ? {}
          : { workerModules: options.workerModules }),
        ...(options.runtimeModule === undefined
          ? {}
          : { runtimeModule: options.runtimeModule }),
        ...(options.runtimeEntry === undefined
          ? {}
          : { runtimeEntry: options.runtimeEntry }),
        ...(options.optimization === undefined
          ? {}
          : { optimization: options.optimization }),
        ...(options.threaded !== undefined
          ? { threaded: options.threaded }
          : {}),
        nodeWorkerLibrary: options.nodeWorkerLibrary === true,
        threadExitPipe: options.threadExitPipe ?? false,
        allowDebugger: true,
        allowJit: options.allowJit ?? false,
        trustedExecutableCode: options.trustedExecutableCode ?? false,
        requireTyped:
          options.requireTyped === true ||
          process.env.TINT_GENERAL_FALLBACK === "0",
        forceFarReach:
          options.forceFarReach ?? process.env.TINT_FORCE_FAR_REACH === "1",
        ...(process.env.TINT_FORCE_LARGE_IMAGE === "1"
          ? { machOLayout: { compactVMLimit: 1, signedChunkBytes: 65536 } }
          : {}),
        debugSymbols: process.env.TINT_DEBUG_SYMBOLS === "1",
        stackTraces,
        signposts,
        jitDebugInterface,
        ...(heapIntrospection === undefined ? {} : { heapIntrospection }),
        ...(maxSpecializations === undefined ? {} : { maxSpecializations }),
        managedBytes: options.managedBytes,
        allocationCapacity: options.allocationCapacity,
        rootCapacity: options.rootCapacity ?? 4096,
        ...(options.stackBytes !== undefined
          ? { stackBytes: options.stackBytes }
          : {}),
        general: generalDisabled
          ? null
          : {
              functionFallback,
              nativeScriptCalls: nativeScriptCallsEnabled(),
              nodeEventLoop: needsNodeLoop,
              ...(options.nodeVm
                ? { nodeVm: { service: programScriptServiceModule } }
                : {}),
              ...(workerImage === undefined
                ? {}
                : { nodeWorkers: workerImage }),
              timeZonePath: nativeTimeZonePath(),
            },
      };
      const cacheDir =
        fixtureCache() && sharedFixtureBuildDepth === 0
          ? fixtureCacheDirectory()
          : undefined;
      const specCacheId =
        cacheDir === undefined
          ? undefined
          : createHash("sha256")
              .update(
                JSON.stringify([
                  "tint-hosted-spec-v1",
                  sourceSnapshot.sha256,
                  spec,
                ]),
              )
              .digest("hex");
      const specStored =
        cacheDir !== undefined && specCacheId !== undefined
          ? join(cacheDir, "spec-" + specCacheId, name)
          : undefined;
      const replayGeneralMeta = (metaFile: string): void => {
        if (!existsSync(metaFile)) return;
        const meta = JSON.parse(readFileSync(metaFile, "utf8")) as {
          readonly generalFallback?: string;
          readonly generalModules?: readonly string[];
        };
        if (meta.generalFallback !== undefined) {
          generalFallback = meta.generalFallback;
          const fallbackModules = meta.generalModules ?? [];
          options.onGeneralFallback?.(fallbackModules, meta.generalFallback);
          process.stderr.write(
            "general fallback for " +
              fallbackModules.join(", ") +
              " (" +
              meta.generalFallback +
              ")\n",
          );
        }
      };
      if (
        specStored !== undefined &&
        specCacheId !== undefined &&
        existsSync(specStored + ".manifest.json")
      ) {
        const hitDir = mkdtempSync(
          join(
            process.env.TINT_FIXTURE_TMPDIR ?? tmpdir(),
            "tint-hosted-" + name + "-",
          ),
        );
        const hitPath = join(hitDir, name);
        copyFixtureImage(specStored, hitPath);
        replayGeneralMeta(specStored + ".meta.json");
        recordFixtureCacheEvent(
          "TINT_FIXTURE_CACHE_USED_LOG",
          "spec-" + specCacheId,
        );
        return generalFallback === undefined
          ? { path: hitPath, cacheHit: true }
          : { path: hitPath, generalFallback, cacheHit: true };
      }
      const directory = mkdtempSync(
        join(
          process.env.TINT_FIXTURE_TMPDIR ?? tmpdir(),
          "tint-hosted-" + name + "-",
        ),
      );
      const path = join(directory, name);
      const specPath = join(directory, ".build-spec.json");
      const metaPath = join(directory, ".build-meta.json");
      writeFileSync(specPath, JSON.stringify(spec));
      const runtimeRoot =
        process.env.TINT_NATIVE_COMPILER_RUNTIME_ROOT ?? process.cwd();
      const cliArgs = [
        "--spec",
        specPath,
        path,
        "--meta-output",
        metaPath,
        "--target",
        fixtureTarget.name,
        "--runtime-root",
        runtimeRoot,
      ];
      const jsLower = process.env.TINT_JS_LOWER;
      if (jsLower !== undefined && jsLower.length > 0)
        cliArgs.push("--js-lower", jsLower);
      const runtimeCacheDir = fixtureCacheDirectory();
      if (runtimeCacheDir !== undefined) {
        mkdirSync(runtimeCacheDir, { recursive: true });
        cliArgs.push("--runtime-cache-dir", runtimeCacheDir);
      }
      const workers = process.env.TINT_NATIVE_COMPILER_WORKERS;
      if (workers !== undefined && workers.length > 0)
        cliArgs.push("--workers", workers);
      const workerHeap = process.env.TINT_NATIVE_COMPILER_WORKER_HEAP_MB;
      if (workerHeap !== undefined && workerHeap.length > 0)
        cliArgs.push("--worker-heap-mb", workerHeap);
      const memoryBudget = process.env.TINT_NATIVE_COMPILER_MEMORY_BUDGET_MB;
      if (memoryBudget !== undefined && memoryBudget.length > 0)
        cliArgs.push("--memory-budget-mb", memoryBudget);
      const run = spawnSync(nativeCompiler, cliArgs, {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });
      if (run.error !== undefined) throw run.error;
      if (run.status !== 0) {
        rmSync(directory, { recursive: true, force: true });
        assert.fail(
          `native compiler (${nativeCompiler}) failed for ${name} (status=${String(run.status)} signal=${String(run.signal)}):\n${run.stderr}${run.stdout}`,
        );
      }
      const savedMeta = existsSync(metaPath)
        ? readFileSync(metaPath, "utf8")
        : undefined;
      replayGeneralMeta(metaPath);
      rmSync(specPath, { force: true });
      rmSync(metaPath, { force: true });
      const imageDigest = sha256FileBytes(path);
      const fixturePath = path + ".source.ts";
      writeFileSync(fixturePath, bytes, { flag: "wx" });
      const generated = generatedModules.map((module) => ({
        id: module.id,
        dependencies: [...module.dependencies],
        module: module.module,
      }));
      const { replaySources: _replaySources, ...manifestOptions } = options;
      writeFileSync(
        path + ".manifest.json",
        JSON.stringify(
          {
            kind: "tint-hosted-native-build",
            version: 1,
            compiler: "native",
            target: fixtureTarget.name,
            sourceSnapshot,
            imageSha256: imageDigest,
            fixture: fixturePath,
            fixtureSha256: createHash("sha256").update(bytes).digest("hex"),
            generatorArguments: process.argv.slice(1),
            generatedModulesSha256: createHash("sha256")
              .update(JSON.stringify(generated))
              .digest("hex"),
            options: manifestOptions,
            debugSymbols: process.env.TINT_DEBUG_SYMBOLS === "1",
            stackTraces,
            signposts,
            jitDebugInterface,
            ...(heapIntrospection === undefined ? {} : { heapIntrospection }),
          },
          null,
          2,
        ) + "\n",
        { flag: "wx" },
      );
      if (
        cacheDir !== undefined &&
        specCacheId !== undefined &&
        specStored !== undefined
      ) {
        mkdirSync(cacheDir, { recursive: true });
        withGateLock(
          [join(cacheDir, "lock-spec-" + specCacheId)],
          "spec-fixture",
          undefined,
          () => {
            if (existsSync(specStored + ".manifest.json")) return;
            const staging = mkdtempSync(
              join(cacheDir, "tint-spec-" + name + "-"),
            );
            copyFixtureImage(path, join(staging, name));
            if (savedMeta !== undefined) {
              writeFileSync(join(staging, name + ".meta.json"), savedMeta);
            }
            try {
              renameSync(staging, dirname(specStored));
              recordFixtureCacheEvent(
                "TINT_FIXTURE_CACHE_CREATED_LOG",
                "spec-" + specCacheId,
              );
            } catch {
              rmSync(staging, { recursive: true, force: true });
            }
          },
        );
        recordFixtureCacheEvent(
          "TINT_FIXTURE_CACHE_USED_LOG",
          "spec-" + specCacheId,
        );
      }
      return generalFallback === undefined ? path : { path, generalFallback };
    }
  }
  const foreign = expandForeignSnapshot(captured);
  const foreignLibraries: ForeignLibrary[] = [...foreign.libraries];
  const foreignModules: SourceModule[] = [];
  /** Runtime modules the generated binding modules import. */
  const dependencyIds: string[] = [];
  for (const declaration of options.foreignDeclarations ?? []) {
    const prepared = prepareForeignLibrary(
      declaration.id,
      declaration.text,
      fixtureTarget.c,
      declaration.manifest,
    );
    if (!prepared.ok) assert.fail(prepared.error);
    const generated = new TextEncoder().encode(prepared.value.text);
    const generatedSource = createSourceText(generated, generated.length);
    assert.ok(generatedSource.ok);
    const generatedModule = parseModule(generatedSource.value);
    assert.ok(generatedModule.ok, JSON.stringify(generatedModule));
    foreignLibraries.push(prepared.value.library);
    // Like a binding package's grant (expandForeignInputs): lazily loaded
    // optional libraries resolve through tint:ffi/unsafe, may-callback
    // wrappers take their callback state from tint:ffi.
    const dependencies = new Map<string, string>();
    for (const [specifier, id] of [
      ["tint:ffi/unsafe", foreignRuntimeModules.unsafe],
      ["tint:ffi", foreignRuntimeModules.index],
    ] as const)
      if (prepared.value.text.includes('from "' + specifier + '"')) {
        dependencies.set(specifier, id);
        if (!dependencyIds.includes(id)) dependencyIds.push(id);
      }
    foreignModules.push({
      id: declaration.id,
      module: generatedModule.value,
      dependencies,
    });
  }
  let serviceImage: ReturnType<typeof prepareDateTimeNativeService> | undefined;
  if (serviceMode === "aot") {
    const toolchain = frozenNativeRunIdentity(import.meta.url, sourceSnapshot);
    assert.ok(toolchain, "freeze the service fixture before compiling");
    serviceImage = prepareDateTimeNativeService(
      captured,
      toolchain,
      process.env.TINT_NATIVE_SERVICE_CACHE ??
        join(process.cwd(), ".tint-bootstrap/native-service-cache"),
      {
        generationalBarriers:
          (options.runtimeEntry ??
            projectBuildRequest([], () => {}).runtimeEntry) ===
          "initializeGenerationalRuntime",
      },
    );
  }
  const fixtureGenerated = [
    ...generatedModules,
    ...foreignModules,
    ...(scriptService?.modules ?? []),
  ];
  if (replaySources !== undefined)
    assert.ok(
      fixtureGenerated.length === 0 && serviceImage === undefined,
      "source replay fixtures must supply text for every application module",
    );
  const localModuleIds = new Set(
    (replaySources ?? fixtureGenerated).map((module) => module.id),
  );
  const allFixtureDependencies: string[] = [
    ...dependencies.map((dependency) => dependency[1]),
    ...(scriptService?.dependencies ?? []),
  ];
  for (const module of generatedModules) {
    for (const target of module.dependencies.values()) {
      if (!allFixtureDependencies.includes(target))
        allFixtureDependencies.push(target);
    }
  }
  const sysvDynamic =
    fixtureTarget.arch === "x86_64" &&
    (dependencyIds.includes(foreignRuntimeModules.unsafe) ||
      allFixtureDependencies.some(
        (target) =>
          target === foreignRuntimeModules.nodeFfi ||
          target === foreignRuntimeModules.unsafe ||
          target === foreignRuntimeModules.index,
      ));

  const networkPrelude = general?.globalPreludes?.find(
    (prelude) =>
      prelude.module === "packages/native-runtime/src/node/web-network.ts",
  );
  const localAppModules = [
    ...fixtureGenerated,
    ...(original === undefined ? [] : [original]),
  ];
  let usesBlockingJobs =
    eventLoop &&
    options.threaded !== false &&
    (allFixtureDependencies.includes(
      "packages/native-runtime/src/node/crypto-streams.ts",
    ) ||
      allFixtureDependencies.includes(
        "packages/native-runtime/src/node/zlib-public.ts",
      ) ||
      allFixtureDependencies.includes(
        "packages/native-runtime/src/node/web-fetch.ts",
      ) ||
      allFixtureDependencies.includes(
        "packages/native-runtime/src/node/web-socket.ts",
      ) ||
      allFixtureDependencies.includes(
        "packages/native-runtime/src/node/web-network.ts",
      ) ||
      (networkPrelude !== undefined && localAppModules.length > 0
        ? localAppModules.some((mod) => networkPrelude.neededBy(mod))
        : /\b(?:fetch|Headers|Request|Response|FormData|Blob|File|WebSocket|EventSource|MessageEvent|CloseEvent)\b/.test(
            text,
          )));
  if (!usesBlockingJobs && eventLoop && options.threaded !== false) {
    const appWorkspaceRoots = allFixtureDependencies.filter(
      (id) =>
        !localModuleIds.has(id) &&
        general?.syntheticModules?.includes(id) !== true,
    );
    if (appWorkspaceRoots.length > 0) {
      const appIds = workspaceModuleLoader(
        appWorkspaceRoots,
        foreign.snapshot,
      ).ids;
      if (
        appIds.includes("packages/native-runtime/src/node/crypto-streams.ts") ||
        appIds.includes("packages/native-runtime/src/node/zlib-public.ts") ||
        appIds.includes("packages/native-runtime/src/node/net-host.ts") ||
        appIds.includes("packages/native-runtime/src/node/fs-promises.ts")
      )
        usesBlockingJobs = true;
    }
  }

  const roots = [
    ...projectRoots(),
    ...(general?.runtimeModules ?? []),
    ...(usesBlockingJobs
      ? [
          "packages/native-runtime/src/node/crypto-host.ts",
          "packages/native-runtime/src/intrinsics/shared-atomics.ts",
        ]
      : []),
    // Requested runtimes load even when no application module imports them.
    ...additionalRuntimes
      .map((runtime) => runtime.module)
      .filter((id) => !localModuleIds.has(id) && !projectRoots().includes(id)),
    ...allFixtureDependencies.filter(
      (id) =>
        !localModuleIds.has(id) &&
        general?.syntheticModules?.includes(id) !== true,
    ),
    ...dependencyIds,
    ...(sysvDynamic ? [foreignRuntimeModules.sysv] : []),
  ];
  // A typed built-in can reach unsafe FFI transitively. The fixture's
  // explicitly imported roots alone do not expose that dependency.
  if (
    fixtureTarget.arch === "x86_64" &&
    !sysvDynamic &&
    workspaceModuleLoader(roots, foreign.snapshot).ids.includes(
      foreignRuntimeModules.unsafe,
    )
  )
    roots.push(foreignRuntimeModules.sysv);
  const replay = { loads: 0, modules: 0, utf16Units: 0 };
  const moduleLoader =
    replaySources === undefined
      ? undefined
      : (() => {
          const workspace = workspaceModuleLoader(roots, foreign.snapshot);
          const fixture = createSourceModuleLoader([
            ...replaySources,
            {
              id: fixtureSource,
              text,
              dependencies: new Map(dependencies),
              ...(options.language === undefined
                ? {}
                : { language: options.language }),
            },
          ]);
          const ids = [...workspace.ids, ...fixture.ids];
          assert.equal(
            new Set(ids).size,
            ids.length,
            "duplicate replay module",
          );
          return {
            ids,
            sourceDependencies: (id: string) =>
              fixture.sourceDependencies?.(id) ??
              workspace.sourceDependencies?.(id),
            load: (selected?: readonly string[]) => {
              const loaded = [
                ...workspace.load(selected),
                ...fixture.load(selected),
              ];
              replay.loads++;
              replay.modules += loaded.length;
              for (const module of loaded)
                replay.utf16Units += module.module.end;
              return loaded;
            },
          };
        })();
  const modules =
    original === undefined
      ? []
      : (() => {
          let workspace = snapshotModules(
            roots,
            foreign.snapshot,
            sourceSnapshot.sha256,
          );
          if (
            fixtureTarget.arch === "x86_64" &&
            workspace.some(
              (module) => module.id === foreignRuntimeModules.unsafe,
            ) &&
            !workspace.some(
              (module) => module.id === foreignRuntimeModules.sysv,
            )
          )
            workspace = snapshotModules(
              [...roots, foreignRuntimeModules.sysv],
              foreign.snapshot,
              sourceSnapshot.sha256,
            );
          const capturedModules: SourceModule[] = [
            ...workspace,
            ...fixtureGenerated,
            original,
          ];
          return (
            serviceImage?.transformModules(capturedModules) ?? capturedModules
          );
        })();
  const { runtimeEntry: defaultRuntimeEntry, ...request } = projectBuildRequest(
    modules,
    () => {},
    foreignLibraries,
    moduleLoader,
  );
  const runtimeEntry =
    options.runtimeEntry ??
    defaultRuntimeEntry ??
    (fixtureTarget.arch === "x86_64"
      ? "initializeGenerationalRuntime"
      : "initializeRuntime");
  // The tint:ffi runtime's capabilities when the program loads it. Exclude the
  // optional general SharedArrayBuffer helper when no worker or explicit
  // fixture dependency requests it, so non-SAB programs stay free of FFI
  // runtime retention; SAB programs bind adoptExternal selectively via
  // GeneralProgram.foreignMemoryBindings.
  const ffiRoots =
    workerImage !== undefined ||
    usesBlockingJobs ||
    allFixtureDependencies.includes(sharedBlocksModule) ||
    additionalRuntimes.some((runtime) => runtime.module === sharedBlocksModule)
      ? undefined
      : roots.filter((id) => id !== sharedBlocksModule);
  const ffi = foreignRuntimeBindings(
    ffiRoots === undefined
      ? new Set(moduleLoader?.ids ?? modules.map((module) => module.id))
      : new Set([
          ...workspaceModuleLoader(ffiRoots, foreign.snapshot).ids,
          ...localModuleIds,
        ]),
  );
  const nativeServices = [
    ...(options.nativeServices ?? []),
    ...(serviceImage?.services ?? []),
  ];
  // Analysis tooling: TINT_OPERATION_RANGES=1 writes <binary>.operations.json.
  let operationRanges: readonly ImageOperationRange[] | undefined;
  const dumps: [string, string][] = [];
  // Compiler observability (docs/compiler-observability.md): TINT_PASS_STATS,
  // TINT_CODE_SIZE, TINT_DUMP_PASSES, TINT_REMARKS and TINT_OPT_PASS_LIMIT.
  const observation = createBuildObservation(observability);
  const entryStart =
    "start" in options
      ? options.start
      : original === undefined || moduleExportsName(original.module, "run")
        ? "run"
        : undefined;
  const maxSpecializations =
    options.maxSpecializations ?? scriptService?.maxSpecializations;
  const buildRequest: BuildRequest = {
    ...observation.request,
    ...request,
    ...(fixtureCache()
      ? {
          runtimeUnits: shareRuntimeUnits,
          x64RuntimeUnit: shareX64RuntimeUnit,
        }
      : {}),
    target: fixtureTarget,
    ...(options.optimization === undefined
      ? {}
      : { optimization: options.optimization }),
    threaded: options.threaded ?? usesBlockingJobs,
    nodeWorkerLibrary: options.nodeWorkerLibrary === true,
    threadExitPipe: options.threadExitPipe ?? false,
    ...(options.workerModules === undefined
      ? {}
      : { workerModules: options.workerModules }),
    forceFarReach:
      options.forceFarReach ?? process.env.TINT_FORCE_FAR_REACH === "1",
    machOLayout:
      process.env.TINT_FORCE_LARGE_IMAGE === "1"
        ? { compactVMLimit: 1, signedChunkBytes: 65536 }
        : undefined,
    allowDebugger: true,
    allowJit: options.allowJit ?? false,
    trustedExecutableCode: options.trustedExecutableCode ?? false,
    runtimes: mergeRuntimes([
      ...request.runtimes,
      ...additionalRuntimes,
      ...ffi.runtimes,
      ...(usesBlockingJobs ? cryptoHostRuntimes : []),
      ...(eventLoop
        ? [
            {
              module: eventLoopClockModule,
              namespace: "node-event-loop-clock",
              retainedExports: ["monotonicMilliseconds"],
            },
          ]
        : []),
      ...(serviceImage?.runtimes ?? []),
      ...(scriptService?.runtimes ?? []),
    ]),
    recordBindings: [
      ...recordBindings,
      ...(serviceImage?.recordBindings ?? []),
      ...(scriptService === undefined ? [] : [scriptService.view]),
    ],
    weakBindings: [...(options.weakBindings ?? []), ...ffi.weakBindings],
    foreignMemoryBindings: [
      ...ffi.memoryBindings,
      ...(options.foreignMemoryBindings ?? []),
    ],
    managedSurfaces: [
      ...(options.managedSurfaces ?? []),
      ...(serviceImage === undefined ? [] : [serviceImage.surface]),
      ...(scriptService === undefined ? [] : [scriptService.surface]),
    ],
    nativeServices,
    hostBindings: [
      ...request.hostBindings.filter(
        (binding) =>
          options.omittedHostOperations?.includes(binding.operation) !== true,
      ),
      ...(options.hostBindings ?? []),
      ...(scriptService?.hostBindings ?? []),
      ...ffi.hostBindings.filter(
        (binding) =>
          options.allowJit === true ||
          !binding.operation.startsWith("executable-"),
      ),
      ...(!usesBlockingJobs
        ? []
        : cryptoHostBindings.filter(
            (binding) =>
              options.hostBindings?.some(
                (requested) =>
                  requested.module === binding.module &&
                  requested.name === binding.name,
              ) !== true,
          )),
      ...(eventLoop
        ? [
            {
              module: eventLoopClockModule,
              name: "monotonicMilliseconds",
              operation: "monotonic-time" as const,
            },
          ]
        : []),
    ],
    foreignBindings: [
      ...(request.foreignBindings ?? []),
      ...(options.foreignBindings ?? []),
    ],
    runtimeModule: options.runtimeModule ?? request.runtimeModule,
    ...(runtimeEntry === undefined ? {} : { runtimeEntry }),
    entry: fixtureSource,
    start: entryStart,
    ...(options.requireTyped === true ||
    process.env.TINT_GENERAL_FALLBACK === "0"
      ? { requireTyped: true }
      : {}),
    ...(general === undefined
      ? {}
      : {
          generalLowering: {
            ...general,
            ...(options.validateSource === undefined
              ? {}
              : { validateSource: options.validateSource }),
            ...(functionFallback || options.onFallbackTrigger !== undefined
              ? {
                  lower: (request: Parameters<GeneralLowering["lower"]>[0]) => {
                    if (request.trigger !== undefined)
                      options.onFallbackTrigger?.(request.trigger);
                    const lowered = general.lower(request);
                    fallbackFunctions = lowered.ok
                      ? lowered.value.functions
                      : undefined;
                    fallbackClasses = lowered.ok
                      ? lowered.value.classes
                      : undefined;
                    return lowered;
                  },
                }
              : {}),
          },
          onGeneralFallback: (modules: readonly string[], reason: string) => {
            generalFallback = reason;
            options.onGeneralFallback?.(modules, reason);
            process.stderr.write(
              "general fallback for " +
                modules.join(", ") +
                " (" +
                reason +
                ")\n",
            );
          },
        }),
    managedBytes: options.managedBytes,
    ...(options.nurseryPolicy === undefined
      ? {}
      : { nurseryPolicy: options.nurseryPolicy }),
    // Copying GC metadata needs a forwarding word per semispace allocation unit.
    allocationCapacity: options.allocationCapacity,
    rootCapacity: options.rootCapacity ?? 4096,
    // x86-64 stack frames spill more slots than arm64; the Node realm's module
    // initializer uses the Node isolate stack budget.
    stackBytes:
      options.stackBytes ??
      (usesBlockingJobs
        ? nodeIsolateStackBytes
        : fixtureTarget.arch === "x86_64"
          ? 4194304
          : 1048576),
    identifier: "tint-hosted-" + name,
    ...(maxSpecializations === undefined ? {} : { maxSpecializations }),
    debugSymbols: process.env.TINT_DEBUG_SYMBOLS === "1",
    // Runtime diagnostics (docs/runtime-diagnostics.md).
    stackTraces,
    signposts,
    jitDebugInterface,
    ...(heapIntrospection === undefined ? {} : { heapIntrospection }),
    // Analysis tooling: TINT_DUMP_IR=<substring> writes <binary>.lowered.ir and
    // <binary>.optimized.ir for functions whose names contain it ("" = all).
    ...(process.env.TINT_DUMP_IR === undefined
      ? {}
      : {
          onScalarIR: (stage: "lowered" | "optimized", module: ModuleIR) => {
            dumps.push([
              stage,
              formatModule(module, process.env.TINT_DUMP_IR || undefined),
            ]);
          },
        }),
    ...(process.env.TINT_OPERATION_RANGES === "1"
      ? {
          onOperationRanges: (ranges: readonly ImageOperationRange[]) => {
            operationRanges = ranges;
          },
        }
      : {}),
  };
  const padding = options.programPaddingBytes ?? 0;
  const built =
    padding === 0
      ? buildMacOSProgram(buildRequest)
      : (() => {
          assert.ok(
            Number.isSafeInteger(padding) &&
              padding > 0 &&
              padding % 4096 === 0,
          );
          const compiled = compileMacOSProgram(buildRequest);
          if (!compiled.ok) return compiled;
          const runtime = compiled.value.runtime;
          const code = new Uint8Array(runtime.native.code.length + padding);
          code.set(runtime.native.code);
          return linkMacOSProgram(
            {
              ...compiled.value,
              runtime: { ...runtime, native: { ...runtime.native, code } },
            },
            buildRequest,
          );
        })();
  if (!built.ok) assert.fail(JSON.stringify(built.error));
  const directory = mkdtempSync(
      join(
        process.env.TINT_FIXTURE_TMPDIR ?? tmpdir(),
        "tint-hosted-" + name + "-",
      ),
    ),
    path = join(directory, name);
  writeNodeExecutable(path, built.value, true);
  const imageHash = createHash("sha256");
  for (let offset = 0; offset < built.value.length; offset += 0x4000000)
    imageHash.update(built.value.subarray(offset, offset + 0x4000000));
  if (operationRanges !== undefined)
    writeFileSync(path + ".operations.json", JSON.stringify(operationRanges));
  observation.finish(path);
  for (const [stage, text] of dumps)
    writeFileSync(path + "." + stage + ".ir", text + "\n");
  const fixturePath = path + ".source.ts";
  writeFileSync(fixturePath, bytes, { flag: "wx" });
  const generated =
    replaySources === undefined
      ? generatedModules.map((module) => ({
          id: module.id,
          dependencies: [...module.dependencies],
          module: module.module,
        }))
      : replaySources.map((module) => ({
          id: module.id,
          dependencies: [...module.dependencies],
          text: module.text,
        }));
  const { replaySources: _replaySources, ...manifestOptions } = options;
  writeFileSync(
    path + ".manifest.json",
    JSON.stringify(
      {
        kind: "tint-hosted-native-build",
        version: 1,
        target: fixtureTarget.name,
        sourceSnapshot,
        imageSha256: imageHash.digest("hex"),
        fixture: fixturePath,
        fixtureSha256: createHash("sha256").update(bytes).digest("hex"),
        generatorArguments: process.argv.slice(1),
        generatedModulesSha256: createHash("sha256")
          .update(JSON.stringify(generated))
          .digest("hex"),
        ...(moduleLoader === undefined ? {} : { sourceReplay: replay }),
        ...(fallbackFunctions === undefined ? {} : { fallbackFunctions }),
        ...(fallbackClasses === undefined ? {} : { fallbackClasses }),
        options: {
          ...manifestOptions,
          ...(serviceImage === undefined
            ? {}
            : {
                nativeServiceIdentity: serviceImage.identity,
              }),
          ...(nativeServices.length === 0
            ? {}
            : {
                nativeServices: nativeServices.map((service) => ({
                  bind: service.bind,
                  unit: {
                    version: service.unit.version,
                    profile: service.unit.profile,
                    factoryContract: service.unit.factoryContract,
                    surface: service.unit.surface,
                    entryOffset: service.unit.entryOffset,
                    counts: service.unit.counts,
                    codeBytes: service.unit.native.code.length,
                    codeSha256: createHash("sha256")
                      .update(service.unit.native.code)
                      .digest("hex"),
                  },
                })),
              }),
        },
        ...(serviceImage === undefined
          ? {}
          : {
              nativeServiceSourceProjectionSha256: createHash("sha256")
                .update(
                  JSON.stringify(
                    modules.map((module) => ({
                      id: module.id,
                      module: module.module,
                      dependencies: [...module.dependencies],
                    })),
                  ),
                )
                .digest("hex"),
            }),
        debugSymbols: process.env.TINT_DEBUG_SYMBOLS === "1",
        // Truncated optimization changes the image (miscompile bisection).
        ...(observability.passLimit === undefined
          ? {}
          : { optimizationPassLimit: observability.passLimit }),
        stackTraces,
        signposts,
        jitDebugInterface,
        ...(heapIntrospection === undefined ? {} : { heapIntrospection }),
      },
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
  return generalFallback === undefined ? path : { path, generalFallback };
}

export function prepareHostedFixture(
  ...args: Parameters<typeof buildHostedFixture>
): string {
  const name = args[1];
  const path = buildNativeFixture(name, () => buildHostedFixture(...args));
  console.log(path);
  return path;
}

export function verifyHostedFixtureImage(
  path: string,
  name: string,
  _nodeWorkerLibrary = false,
  timeoutMs?: number,
): string {
  const mode = process.env.TINT_BUILD_ONLY;
  if (mode === "defer-admission" || mode === "1") return path;
  try {
    const artifact = nativeArtifact(
      fixtureTarget.name,
      path,
      path + ".manifest.json",
    );
    const invocation =
      timeoutMs === undefined ? { artifact } : { artifact, timeoutMs };
    const results = runNativeBatch([invocation, invocation]);
    writeFileSync(path + ".run.json", JSON.stringify(results, null, 2) + "\n");
    for (const result of results) {
      if (result.kind === "execution-unavailable")
        throw Error("execution unavailable: " + result.reason);
      assert.ok(
        result.kind === "exited" && result.status === 42,
        JSON.stringify(result),
      );
    }
    console.log("Verified native " + name + " twice.");
  } finally {
    if (process.env.TINT_KEEP_NATIVE !== "1")
      rmSync(dirname(path), { recursive: true, force: true });
  }
  return path;
}

export function verifyHostedFixture(
  ...args: Parameters<typeof buildHostedFixture>
): string {
  const name = args[1];
  const path = prepareHostedFixture(...args);
  return verifyHostedFixtureImage(
    path,
    name,
    args[6]?.nodeWorkerLibrary === true,
  );
}
