import {
  buildMacOSProgram,
  compileMacOSProgram,
  compileX64Program,
  type BuildRequest,
  type BuildResult,
  type CompiledRuntimeUnits,
  type CompiledRuntimeUnitsResult,
  type CompiledX64RuntimeUnit,
  type CompiledX64RuntimeUnitResult,
  type RuntimeUnitInputs,
  type X64RuntimeUnitInputs,
} from "./build.ts";
import {
  decodeCompiledRuntimeUnits,
  decodeCompiledX64RuntimeUnit,
  encodeCompiledMacOSProgram,
  encodeCompiledRuntimeUnits,
  encodeCompiledX64Program,
  encodeCompiledX64RuntimeUnit,
} from "./compiled-codec.ts";
import { sha256 } from "@tint/foundation/binary/sha256";
import {
  expandForeignInputs,
  foreignRuntimeBindings,
  foreignRuntimeModules,
  prepareForeignLibrary,
  type ForeignLibrary,
  type GeneralLowering,
  type NativeHostBinding,
  type ProgramOptimizationObserver,
  type RuntimeSource,
} from "./native/index.ts";
import type { ModuleIR } from "@tint/ir/scalar";
import { nativeHostTarget, targetFileHost } from "@tint/platform/host";
import { nativeTargetNamed, type NativeTarget } from "@tint/platform/target";
import {
  readFile,
  publishFile,
  type FileHost,
} from "@tint/platform/files/service";
import { runNativeProcess } from "@tint/platform/spawn";
import { writeAll } from "@tint/platform/io/sync";
import type { ImportMapping } from "@tint/source/resolver";
import { createSourceText } from "@tint/source/text";
import { decodeModule, parseModule } from "@tint/typescript/syntax";
import {
  createSourceGraphCache,
  isCommonJsModuleId,
  loadSourceGraph,
  loadSourceGraphLoader,
  sourceLanguageForId,
  type SourceGraphCache,
  type SourceInput,
  type SourceModuleLoader,
} from "@tint/typescript/modules";
import type { SourceModule } from "@tint/typescript/modules/model";
import {
  argumentCount,
  argumentByteLength,
  copyArgument,
} from "@tint/native-runtime/intrinsics/process";
import { monotonicMilliseconds } from "@tint/native-runtime/intrinsics/clock";
import { setManagedSoftLimit } from "@tint/native-runtime/intrinsics/memory";
import {
  formatPassJSON,
  formatPassTable,
  type PassEvent,
  type PassReport,
} from "@tint/ir/optimization";
import { projectFiles, projectMappings } from "./catalog.ts";
import {
  compilerBuildRequest,
  compilerMappingsForTarget,
  loadCompilerSourceGraph,
  projectBuildRequest,
  runtimeSources,
  type CompilerEntryOverride,
} from "./project.ts";
import {
  dynamicObjectRuntimeModule,
  nativeArrayDetachModule,
  nativeValueViewsModule,
  nativeWeakModule,
  optionalBuiltinRuntimes,
} from "./native/runtime-contracts.ts";
import {
  compilerUsage,
  parseCompilerArguments,
  type CompilerArguments,
} from "./cli-arguments.ts";
import { computeCompilerSoftOldLimitBytes } from "./parallel-policy.ts";
import {
  formatBuildMetaJSON,
  formatCliErrorJSON,
  parseCliBatchSpec,
  parseCliBuildSpec,
  type CliBatchItem,
  type CliBuildSpec,
} from "./build-spec.ts";
import {
  dirnamePosixPath,
  joinPosixPath,
  loadEntrySourceGraph,
} from "./entry-loader.ts";
import {
  findDisabledEventLoopGlobalError,
  formatDisabledEventLoopGlobalError,
} from "./general-globals.ts";
export {
  loadEntrySourceGraph,
  type EntryLoadOptions,
  type EntryLoadResult,
  type LoadedEntryGraph,
} from "./entry-loader.ts";
import type {
  CliGeneralLoweringFactory,
  CliGeneralOptions,
} from "./cli-general.ts";
import {
  decodeGeneralRpcResponse,
  encodeGeneralRpcRequest,
  preludeNeededByKind,
  type GeneralDescribeResponse,
  type GeneralRpcRequest,
  type GeneralRpcResponse,
} from "./general-protocol.ts";
import type {
  GeneralProgram,
  GeneralProgramRequest,
} from "./native/boundary.ts";

export {
  projectRoots,
  loadCompilerSourceGraph,
  projectModuleLoader,
  projectBuildRequest,
  compilerBuildRequest,
  compilerMappingsForTarget,
  runtimeSources,
  type CompilerEntryOverride,
} from "./project.ts";
export { projectFiles, projectMappings } from "./catalog.ts";
export type {
  CliGeneralOptions,
  CliGeneralLoweringFactory,
} from "./cli-general.ts";

export interface ParallelBuildOptions {
  readonly workers: number;
  readonly spillDirectory: string;
  readonly workerHeapBytes: number;
  readonly memoryBudgetBytes: number | undefined;
  readonly reportStats: boolean;
  readonly parallelLowering?: boolean;
  readonly host: FileHost<number>;
  readonly report: (message: string) => void;
}

const maxInputFileBytes = 67108864;
const maxGeneralRpcBytes = 1073741824;
let generalRpcSequence = 0;

function fileExists(host: FileHost<number>, path: string): boolean {
  const opened = host.openRead(path);
  if (!opened.ok) return false;
  host.close(opened.value);
  return true;
}

function resolveJsLowerBinary(
  parsed: CompilerArguments,
  host: FileHost<number>,
): string | undefined {
  if (parsed.jsLower !== undefined && parsed.jsLower.length > 0)
    return parsed.jsLower;
  const selfPath = argument(0);
  if (selfPath !== undefined && selfPath.length > 0) {
    const sibling = joinPosixPath(dirnamePosixPath(selfPath), "tint-js-lower");
    if (fileExists(host, sibling)) return sibling;
  }
  return undefined;
}

function invokeGeneralRpc(
  lowererPath: string,
  rpc: GeneralRpcRequest,
  host: FileHost<number>,
  spillDir: string,
): GeneralRpcResponse {
  generalRpcSequence++;
  const prefix =
    spillDir +
    (spillDir.endsWith("/") ? "" : "/") +
    ".tint-js-lower-" +
    String(generalRpcSequence);
  const reqPath = prefix + ".req.bin";
  const resPath = prefix + ".res.bin";
  const encoded = encodeGeneralRpcRequest(rpc);
  const wrote = publishFile<number>(host, reqPath, encoded, false);
  if (!wrote.ok) {
    return {
      kind: "error",
      message: "cannot write js-lower request: " + wrote.error.operation,
    };
  }
  try {
    const spawned = runNativeProcess(lowererPath, [reqPath, resPath]);
    if (!spawned.ok) return { kind: "error", message: spawned.error };
    if (spawned.status !== 0)
      return {
        kind: "error",
        message: "tint-js-lower exited with status " + String(spawned.status),
      };
    const loaded = readFile<number>(host, resPath, maxGeneralRpcBytes);
    if (!loaded.ok)
      return {
        kind: "error",
        message: "cannot read js-lower response: " + loaded.error.operation,
      };
    return decodeGeneralRpcResponse(loaded.value);
  } finally {
    host.remove(reqPath);
    host.remove(resPath);
  }
}

function reattachSourcePositions(
  request: GeneralProgramRequest,
  result: GeneralProgram,
): GeneralProgram {
  if (!result.ok) return result;
  const positions = new Map<
    string,
    (
      offset: number,
    ) => { readonly line: number; readonly column: number } | undefined
  >();
  for (let i = 0; i < request.available.length; i++) {
    const mod = request.available[i];
    if (mod !== undefined && mod.sourcePosition !== undefined)
      positions.set(mod.id, mod.sourcePosition);
  }
  for (let i = 0; i < request.modules.length; i++) {
    const mod = request.modules[i];
    if (mod !== undefined && mod.sourcePosition !== undefined)
      positions.set(mod.id, mod.sourcePosition);
  }
  if (positions.size === 0) return result;
  const updated: SourceModule[] = [];
  for (let i = 0; i < result.value.modules.length; i++) {
    const mod = result.value.modules[i];
    if (mod === undefined) continue;
    const pos = positions.get(mod.id);
    updated.push(pos === undefined ? mod : { ...mod, sourcePosition: pos });
  }
  return { ok: true, value: { ...result.value, modules: updated } };
}

function createSubprocessGeneralLoweringFactory(
  lowererPath: string,
  host: FileHost<number>,
  spillDir: string,
  describeCache: Map<string, GeneralDescribeResponse>,
): CliGeneralLoweringFactory {
  return (
    targetOS: "darwin" | "linux",
    targetArch: "aarch64" | "x86_64",
    options: CliGeneralOptions,
  ): GeneralLowering => {
    const cacheKey =
      targetOS +
      ":" +
      targetArch +
      ":" +
      String(options.functionFallback === true) +
      ":" +
      (options.nativeScriptCalls === true
        ? "1"
        : options.nativeScriptCalls === false
          ? "0"
          : "") +
      ":" +
      String(options.htmlDDAObjects === true) +
      ":" +
      String(options.nodeEventLoop === true) +
      ":" +
      (options.nodeVm?.service ?? "") +
      ":" +
      (options.nodeWorkers === undefined
        ? ""
        : String(options.nodeWorkers.managedBytes) +
          "/" +
          String(options.nodeWorkers.stackBytes) +
          "/" +
          String(options.nodeWorkers.nodeHosted)) +
      ":" +
      (options.timeZonePath ?? "");
    let described = describeCache.get(cacheKey);
    if (described === undefined) {
      const response = invokeGeneralRpc(
        lowererPath,
        { kind: "describe", targetOS, targetArch, options },
        host,
        spillDir,
      );
      if (response.kind === "error") throw response.message;
      if (response.kind !== "describe")
        throw "tint-js-lower returned unexpected describe response";
      described = response.value;
      describeCache.set(cacheKey, described);
    }
    const globalPreludes: {
      readonly module: string;
      readonly neededBy: (module: SourceModule) => boolean;
    }[] = [];
    for (let i = 0; i < described.globalPreludes.length; i++) {
      const entry = described.globalPreludes[i];
      if (entry === undefined) continue;
      const entryKind = entry.kind;
      globalPreludes.push({
        module: entry.module,
        neededBy: (source: SourceModule): boolean =>
          preludeNeededByKind(entryKind, source),
      });
    }
    let lowering: GeneralLowering = {
      runtimeModules: described.runtimeModules,
      recordBindings: described.recordBindings,
      runtimes: described.runtimes,
      lower: (request: GeneralProgramRequest): GeneralProgram => {
        const res = invokeGeneralRpc(
          lowererPath,
          { kind: "lower", targetOS, targetArch, options, request },
          host,
          spillDir,
        );
        if (res.kind === "error") return { ok: false, error: res.message };
        if (res.kind !== "program")
          return {
            ok: false,
            error: "tint-js-lower returned unexpected lower response",
          };
        return reattachSourcePositions(request, res.result);
      },
    };
    if (globalPreludes.length > 0) lowering = { ...lowering, globalPreludes };
    if (described.syntheticModules.length > 0)
      lowering = { ...lowering, syntheticModules: described.syntheticModules };
    if (described.hasPrepareTypedWorkers) {
      lowering = {
        ...lowering,
        prepareTypedWorkers: (
          request: GeneralProgramRequest,
          typedGuests: boolean,
        ): GeneralProgram => {
          const res = invokeGeneralRpc(
            lowererPath,
            {
              kind: "prepare-typed-workers",
              targetOS,
              targetArch,
              options,
              request,
              typedGuests,
            },
            host,
            spillDir,
          );
          if (res.kind === "error") return { ok: false, error: res.message };
          if (res.kind !== "program")
            return {
              ok: false,
              error:
                "tint-js-lower returned unexpected prepareTypedWorkers response",
            };
          return reattachSourcePositions(request, res.result);
        },
      };
    }
    if (described.hasPrepareTypedEventLoop) {
      lowering = {
        ...lowering,
        prepareTypedEventLoop: (
          request: GeneralProgramRequest,
        ): GeneralProgram => {
          const res = invokeGeneralRpc(
            lowererPath,
            {
              kind: "prepare-typed-event-loop",
              targetOS,
              targetArch,
              options,
              request,
            },
            host,
            spillDir,
          );
          if (res.kind === "error") return { ok: false, error: res.message };
          if (res.kind !== "program")
            return {
              ok: false,
              error:
                "tint-js-lower returned unexpected prepareTypedEventLoop response",
            };
          return reattachSourcePositions(request, res.result);
        },
      };
    }
    return lowering;
  };
}
const eventLoopClockModule = "packages/native-runtime/src/intrinsics/clock.ts";
const sharedBlocksModule = "packages/native-runtime/src/shared-blocks.ts";
const nodeIsolateStackBytes = 16777216;
const cryptoMemoryModule = "packages/native-runtime/src/intrinsics/memory.ts";
const cryptoSharedModule =
  "packages/native-runtime/src/intrinsics/shared-atomics.ts";

const cryptoHostBindings: readonly NativeHostBinding[] = [
  { module: cryptoMemoryModule, name: "mapMemory", operation: "memory-map" },
  {
    module: cryptoMemoryModule,
    name: "unmapMemory",
    operation: "memory-unmap",
  },
  {
    module: cryptoMemoryModule,
    name: "startNativeThread",
    operation: "thread-start",
  },
  {
    module: cryptoMemoryModule,
    name: "joinNativeThread",
    operation: "thread-join",
  },
  {
    module: cryptoMemoryModule,
    name: "hostedThreadEntry",
    operation: "hosted-thread-entry",
  },
  {
    module: cryptoMemoryModule,
    name: "parkNativeWord",
    operation: "word-park",
  },
  {
    module: cryptoMemoryModule,
    name: "wakeNativeWord",
    operation: "word-wake",
  },
  {
    module: cryptoSharedModule,
    name: "readSharedUnsigned",
    operation: "shared-read-unsigned",
  },
  {
    module: cryptoSharedModule,
    name: "writeSharedUnsigned",
    operation: "shared-write-unsigned",
  },
  {
    module: cryptoSharedModule,
    name: "readSharedWord64",
    operation: "shared-read-word64",
  },
  {
    module: cryptoSharedModule,
    name: "writeSharedWord64",
    operation: "shared-write-word64",
  },
  {
    module: cryptoSharedModule,
    name: "compareExchangeSharedWord64",
    operation: "shared-compare-exchange-word64",
  },
];

const cryptoHostRuntimes: readonly RuntimeSource[] = [
  {
    module: cryptoSharedModule,
    namespace: "crypto-blocking-pool",
    retainedExports: [
      "readSharedUnsigned",
      "writeSharedUnsigned",
      "readSharedWord64",
      "writeSharedWord64",
      "compareExchangeSharedWord64",
    ],
  },
];

function argument(index: number): string | undefined {
  const length = argumentByteLength(index);
  if (length < 0) return undefined;
  const bytes = new Uint8Array(length);
  if (copyArgument(index, bytes) !== length) return undefined;
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function parentDirectory(path: string): string {
  const slash = path.lastIndexOf("/");
  if (slash < 0) return ".";
  return slash === 0 ? "/" : path.slice(0, slash);
}

function mergeRuntimes(
  runtimes: readonly RuntimeSource[],
): readonly RuntimeSource[] {
  const merged: RuntimeSource[] = [];
  for (const runtime of runtimes) {
    if (runtime === undefined) continue;
    let existingIndex = -1;
    for (let i = 0; i < merged.length; i++) {
      const candidate = merged[i];
      if (candidate !== undefined && candidate.module === runtime.module) {
        existingIndex = i;
        break;
      }
    }
    if (existingIndex < 0) {
      merged.push(runtime);
      continue;
    }
    const existing = merged[existingIndex];
    if (existing === undefined) continue;
    const first = existing.retainedExports;
    const second = runtime.retainedExports;
    if (first === undefined || second === undefined) {
      merged[existingIndex] = {
        module: existing.module,
        namespace: existing.namespace,
      };
    } else {
      const combined = first.slice();
      for (const name of second)
        if (name !== undefined && !combined.includes(name)) combined.push(name);
      merged[existingIndex] = {
        module: existing.module,
        namespace: existing.namespace,
        retainedExports: combined,
      };
    }
  }
  return merged;
}

interface WorkspaceSnapshot {
  readonly root: string;
  readonly target: NativeTarget;
  readonly inputs: readonly SourceInput[];
  readonly fileIds: ReadonlySet<string>;
  readonly mappings: readonly ImportMapping[];
  readonly compilerMappings: readonly ImportMapping[];
  readonly foreignLibraries: readonly ForeignLibrary[];
  readonly graphCache: SourceGraphCache;
  readonly runtimeUnitsCache: Map<string, CompiledRuntimeUnits>;
  readonly x64RuntimeUnitCache: Map<string, CompiledX64RuntimeUnit>;
}

function loadWorkspaceSnapshot(
  host: FileHost<number>,
  root: string,
  target: NativeTarget,
  report: (message: string) => void,
): WorkspaceSnapshot | undefined {
  const inputs: SourceInput[] = [];
  for (const file of projectFiles()) {
    if (file === undefined) throw "project file invariant";
    const path = root + (root.endsWith("/") ? "" : "/") + file.id;
    const loaded = readFile<number>(host, path, maxInputFileBytes);
    if (!loaded.ok) {
      report("cannot read " + file.id + ": " + loaded.error.operation);
      return undefined;
    }
    inputs.push({
      id: file.id,
      packageId: file.packageId,
      bytes: loaded.value,
    });
  }
  const foreign = expandForeignInputs(inputs, target.c);
  if (!foreign.ok) {
    report("foreign bindings: " + foreign.error);
    return undefined;
  }
  const baseMappings = projectMappings();
  const mappings: ImportMapping[] = [];
  for (const mapping of baseMappings) {
    if (mapping !== undefined) mappings.push(mapping);
  }
  for (const mapping of foreign.value.mappings) {
    if (mapping !== undefined) mappings.push(mapping);
  }
  const compilerMappings = compilerMappingsForTarget(
    baseMappings,
    target,
    foreign.value.libraries,
  );
  for (const mapping of foreign.value.mappings) {
    if (mapping !== undefined) compilerMappings.push(mapping);
  }
  const fileIds = new Set<string>();
  for (const input of foreign.value.inputs) {
    if (input !== undefined) fileIds.add(input.id);
  }
  return {
    root,
    target,
    inputs: foreign.value.inputs,
    fileIds,
    mappings,
    compilerMappings,
    foreignLibraries: foreign.value.libraries,
    graphCache: createSourceGraphCache(),
    runtimeUnitsCache: new Map<string, CompiledRuntimeUnits>(),
    x64RuntimeUnitCache: new Map<string, CompiledX64RuntimeUnit>(),
  };
}

const hexDigits = "0123456789abcdef";
function sha256Hex(bytes: Uint8Array): string {
  const digest = sha256(bytes);
  const parts: string[] = [];
  for (let i = 0; i < digest.length; i++) {
    const b = digest[i] ?? 0;
    parts.push(hexDigits.charAt((b >>> 4) & 0xf) + hexDigits.charAt(b & 0xf));
  }
  return parts.join("");
}

function runtimeUnitsCacheKey(
  targetName: string,
  inputsKey: string,
  modules: readonly SourceModule[],
  localModuleIds: ReadonlySet<string>,
  inputsById: ReadonlyMap<string, SourceInput>,
): string | undefined {
  const parts: string[] = ["tint-runtime-units-bin-v1", targetName, inputsKey];
  for (const source of modules) {
    if (source === undefined || localModuleIds.has(source.id)) return undefined;
    const raw = inputsById.get(source.id);
    if (raw === undefined) return undefined;
    const deps: string[] = [];
    for (const [specifier, target] of source.dependencies)
      deps.push(specifier + ">" + target);
    deps.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    parts.push(source.id + "@" + sha256Hex(raw.bytes) + ":" + deps.join(","));
  }
  return parts.join("\n");
}

function createPassObserver(
  passReports: PassReport[],
): ProgramOptimizationObserver {
  let passClock = 0;
  let timed = true;
  function clock(): number {
    if (!timed) return 0;
    try {
      return monotonicMilliseconds();
    } catch (error) {
      timed = false;
      return 0;
    }
  }
  return {
    statisticsOnly: true,
    begin: (_input: ModuleIR): void => {
      passClock = clock();
    },
    pass: (event: PassEvent): void => {
      const now = clock();
      if (timed)
        passReports.push({
          statistics: event.statistics,
          budgetExhausted: event.budgetExhausted,
          milliseconds: now - passClock,
        });
      else
        passReports.push({
          statistics: event.statistics,
          budgetExhausted: event.budgetExhausted,
        });
      passClock = clock();
    },
  };
}

function executeBuildRequest(
  request: BuildRequest,
  output: string,
  parsed: CompilerArguments,
  host: FileHost<number>,
  report: (message: string) => void,
  buildParallel:
    | ((request: BuildRequest, options: ParallelBuildOptions) => BuildResult)
    | undefined,
  metaOutput: string | undefined,
  onGeneralFallbackCapture?: {
    reason: string | undefined;
    modules: readonly string[] | undefined;
  },
): number {
  const passReports: PassReport[] = [];
  let effectiveRequest: BuildRequest = parsed.passStatistics
    ? { ...request, optimizationObserver: createPassObserver(passReports) }
    : request;
  if (parsed.workers === 0 && effectiveRequest.storage === undefined) {
    effectiveRequest = {
      ...effectiveRequest,
      storage: {
        policy: "budget",
        byteBudget: 67108864,
        minIRSize: 2500000,
        directory: parsed.spillDirectory ?? parentDirectory(output),
        files: host,
      },
    };
  }
  if (parsed.compileOnly) {
    const targetArch = effectiveRequest.target?.arch ?? "aarch64";
    const cacheKey = parsed.cacheKey ?? "";
    let encoded: Uint8Array | undefined;
    if (targetArch === "x86_64") {
      const compiled = compileX64Program(effectiveRequest);
      if (!compiled.ok) {
        const err = compiled.error;
        report(
          err.stage +
            ": " +
            formatCliErrorJSON(err.stage, err.module, err.message),
        );
        return 1;
      }
      encoded = encodeCompiledX64Program(cacheKey, compiled.value);
    } else {
      const compiled = compileMacOSProgram(effectiveRequest);
      if (!compiled.ok) {
        const err = compiled.error;
        report(
          err.stage +
            ": " +
            formatCliErrorJSON(err.stage, err.module, err.message),
        );
        return 1;
      }
      encoded = encodeCompiledMacOSProgram(cacheKey, compiled.value);
    }
    if (encoded === undefined) {
      report(
        "compile-only: compiled artifact contains unsupported debug/plan fields",
      );
      return 1;
    }
    const published = publishFile<number>(host, output, encoded, false);
    if (!published.ok) {
      report("cannot publish compiled artifact: " + published.error.operation);
      return 1;
    }
    if (metaOutput !== undefined) {
      const metaText = formatBuildMetaJSON({
        bytes: encoded.length,
        generalFallback: onGeneralFallbackCapture?.reason,
        generalModules: onGeneralFallbackCapture?.modules,
      });
      const wroteMeta = publishFile<number>(
        host,
        metaOutput,
        new TextEncoder().encode(metaText),
        false,
      );
      if (!wroteMeta.ok) {
        report("cannot publish build metadata: " + wroteMeta.error.operation);
        return 1;
      }
    }
    report("wrote " + output + " (" + String(encoded.length) + " bytes)");
    return 0;
  }
  let built: BuildResult;
  if (parsed.workers > 0) {
    if (buildParallel !== undefined) {
      const targetArch = effectiveRequest.target?.arch ?? "aarch64";
      if (targetArch !== "aarch64") {
        report(
          "parallel-emission: unavailable on this target; falling back to serial build",
        );
        built = buildMacOSProgram(effectiveRequest);
      } else {
        built = buildParallel(effectiveRequest, {
          workers: parsed.workers,
          spillDirectory: parsed.spillDirectory ?? parentDirectory(output),
          workerHeapBytes: parsed.workerHeapMiB * 1048576,
          memoryBudgetBytes:
            parsed.memoryBudgetMiB === undefined
              ? undefined
              : parsed.memoryBudgetMiB * 1048576,
          reportStats: parsed.workerStatistics,
          parallelLowering: parsed.parallelLowering,
          host,
          report,
        });
      }
    } else {
      report(
        "parallel-emission: unavailable on this target; falling back to serial build",
      );
      built = buildMacOSProgram(effectiveRequest);
    }
  } else {
    built = buildMacOSProgram(effectiveRequest);
  }
  if (!built.ok) {
    const err = built.error;
    report(
      err.stage + ": " + formatCliErrorJSON(err.stage, err.module, err.message),
    );
    return 1;
  }
  const published = publishFile<number>(host, output, built.value, true);
  if (!published.ok) {
    report("cannot publish executable: " + published.error.operation);
    return 1;
  }
  if (metaOutput !== undefined) {
    const metaText = formatBuildMetaJSON({
      bytes: built.value.length,
      generalFallback: onGeneralFallbackCapture?.reason,
      generalModules: onGeneralFallbackCapture?.modules,
    });
    const wroteMeta = publishFile<number>(
      host,
      metaOutput,
      new TextEncoder().encode(metaText),
      false,
    );
    if (!wroteMeta.ok) {
      report("cannot publish build metadata: " + wroteMeta.error.operation);
      return 1;
    }
  }
  if (parsed.passStatistics) {
    report(formatPassTable(passReports));
    const statistics = publishFile<number>(
      host,
      output + ".pass-stats.json",
      new TextEncoder().encode(formatPassJSON(passReports)),
      false,
    );
    if (!statistics.ok) {
      report("cannot publish pass statistics: " + statistics.error.operation);
      return 1;
    }
  }
  report("wrote " + output + " (" + built.value.length + " bytes)");
  return 0;
}

function buildCompilerPreset(
  workspace: WorkspaceSnapshot,
  spec: CliBuildSpec | undefined,
  output: string,
  metaOutput: string | undefined,
  parsed: CompilerArguments,
  host: FileHost<number>,
  report: (message: string) => void,
  buildParallel:
    | ((request: BuildRequest, options: ParallelBuildOptions) => BuildResult)
    | undefined,
): number {
  const extraRoots: string[] = [];
  const entryOverride = spec?.entry;
  const specThreadedEntry = spec?.threadedEntry;
  const includeThreaded =
    spec?.threaded === false
      ? false
      : specThreadedEntry !== undefined
        ? specThreadedEntry.length > 0
        : entryOverride === undefined;
  if (
    includeThreaded &&
    specThreadedEntry !== undefined &&
    specThreadedEntry.length > 0
  )
    extraRoots.push(specThreadedEntry);
  const graph = loadCompilerSourceGraph(
    workspace.inputs,
    workspace.compilerMappings,
    extraRoots.length === 0 ? undefined : extraRoots,
    entryOverride,
    includeThreaded,
  );
  if (!graph.ok) {
    report("source graph: " + graph.error.message);
    return 1;
  }
  let override: CompilerEntryOverride | undefined;
  if (spec !== undefined) {
    const specStart = spec.start;
    override = {
      entry: spec.entry,
      threadedEntry: includeThreaded ? spec.threadedEntry : "",
      start: typeof specStart === "string" ? specStart : undefined,
      threadedStart: spec.threadedStart,
      identifier: spec.identifier,
    };
  }
  const baseRequest = compilerBuildRequest(
    [],
    report,
    workspace.foreignLibraries,
    graph.value,
    override,
  );
  let request: BuildRequest = {
    ...baseRequest,
    target: workspace.target,
    debugSymbols: parsed.debugSymbols || spec?.debugSymbols === true,
    debugDirectory: spec?.debugDirectory ?? workspace.root,
  };
  const opt = parsed.optimization ?? spec?.optimization;
  if (opt !== undefined) request = { ...request, optimization: opt };
  const managed = parsed.managedBytes ?? spec?.managedBytes;
  if (managed !== undefined) request = { ...request, managedBytes: managed };
  const allocCap = parsed.allocationCapacity ?? spec?.allocationCapacity;
  if (allocCap !== undefined)
    request = { ...request, allocationCapacity: allocCap };
  const rootCap = parsed.rootCapacity ?? spec?.rootCapacity;
  if (rootCap !== undefined) request = { ...request, rootCapacity: rootCap };
  const stack = parsed.stackBytes ?? spec?.stackBytes;
  if (stack !== undefined) request = { ...request, stackBytes: stack };
  return executeBuildRequest(
    request,
    output,
    parsed,
    host,
    report,
    buildParallel,
    metaOutput,
  );
}

interface PreparedProgramSpec {
  readonly buildRequest: BuildRequest;
  readonly fallbackCapture: {
    reason: string | undefined;
    modules: readonly string[] | undefined;
  };
}

function prepareProgramSpecRequest(
  workspace: WorkspaceSnapshot,
  spec: CliBuildSpec,
  specDir: string,
  extraParsedModules: readonly SourceModule[],
  parsed: CompilerArguments,
  host: FileHost<number>,
  report: (message: string) => void,
  createGeneral: CliGeneralLoweringFactory | undefined,
  shareRuntimeUnits: boolean,
): PreparedProgramSpec | undefined {
  const buildTarget = workspace.target;
  const entry = spec.entry;
  if (entry === undefined || entry.length === 0) {
    report("build spec: missing entry module");
    return undefined;
  }

  const foreignLibraries: ForeignLibrary[] = workspace.foreignLibraries.slice();
  const foreignModules: SourceModule[] = [];
  const foreignDependencyIds: string[] = [];
  for (const decl of spec.foreignDeclarations) {
    if (decl === undefined) continue;
    const prepared = prepareForeignLibrary(
      decl.id,
      decl.text,
      buildTarget.c,
      decl.manifest,
    );
    if (!prepared.ok) {
      report("foreign declaration " + decl.id + ": " + prepared.error);
      return undefined;
    }
    const generatedBytes = new TextEncoder().encode(prepared.value.text);
    const generatedSource = createSourceText(
      generatedBytes,
      generatedBytes.length,
    );
    if (!generatedSource.ok) {
      report("foreign declaration " + decl.id + ": decode failed");
      return undefined;
    }
    const generatedModule = parseModule(generatedSource.value);
    if (!generatedModule.ok) {
      report(
        "foreign declaration " + decl.id + ": " + generatedModule.error.message,
      );
      return undefined;
    }
    foreignLibraries.push(prepared.value.library);
    const deps = new Map<string, string>();
    if (prepared.value.text.includes('from "tint:ffi/unsafe"')) {
      deps.set("tint:ffi/unsafe", foreignRuntimeModules.unsafe);
      if (!foreignDependencyIds.includes(foreignRuntimeModules.unsafe))
        foreignDependencyIds.push(foreignRuntimeModules.unsafe);
    }
    if (prepared.value.text.includes('from "tint:ffi"')) {
      deps.set("tint:ffi", foreignRuntimeModules.index);
      if (!foreignDependencyIds.includes(foreignRuntimeModules.index))
        foreignDependencyIds.push(foreignRuntimeModules.index);
    }
    foreignModules.push({
      id: decl.id,
      module: generatedModule.value,
      dependencies: deps,
    });
  }

  const parsedSpecModules: SourceModule[] = [];
  for (const mod of extraParsedModules) {
    if (mod !== undefined) parsedSpecModules.push(mod);
  }
  for (const specMod of spec.extraModules) {
    if (specMod === undefined) continue;
    const modText = specMod.text;
    const modFile = specMod.file;
    const modAstFile = specMod.astFile;
    const deps = new Map<string, string>();
    for (const dep of specMod.dependencies) {
      if (dep !== undefined) deps.set(dep.specifier, dep.target);
    }
    if (modAstFile !== undefined) {
      const filePath = joinPosixPath(specDir, modAstFile);
      const loaded = readFile<number>(host, filePath, maxInputFileBytes);
      if (!loaded.ok) {
        report(
          "cannot read module AST " +
            modAstFile +
            ": " +
            loaded.error.operation,
        );
        return undefined;
      }
      parsedSpecModules.push({
        id: specMod.id,
        module: decodeModule(loaded.value),
        dependencies: deps,
      });
      continue;
    }
    let bytes: Uint8Array;
    if (modText !== undefined) {
      bytes = new TextEncoder().encode(modText);
    } else if (modFile !== undefined) {
      const filePath = joinPosixPath(specDir, modFile);
      const loaded = readFile<number>(host, filePath, maxInputFileBytes);
      if (!loaded.ok) {
        report("cannot read module " + modFile + ": " + loaded.error.operation);
        return undefined;
      }
      bytes = loaded.value;
    } else {
      report("module " + specMod.id + " has neither text, file, nor astFile");
      return undefined;
    }
    const sourceText = createSourceText(bytes, bytes.length);
    if (!sourceText.ok) {
      report("decode " + specMod.id + ": " + sourceText.error.kind);
      return undefined;
    }
    const languageId = modFile ?? specMod.id;
    if (isCommonJsModuleId(specMod.id) || isCommonJsModuleId(languageId)) {
      report("CommonJS modules are not supported: " + languageId);
      return undefined;
    }
    const parsedMod = parseModule(
      sourceText.value,
      sourceLanguageForId(languageId),
    );
    if (!parsedMod.ok) {
      report("parse " + specMod.id + ": " + parsedMod.error.message);
      return undefined;
    }
    const view = sourceText.value;
    parsedSpecModules.push({
      id: specMod.id,
      module: parsedMod.value,
      dependencies: deps,
      sourcePosition: (offset: number) => {
        const position = view.positionAt(offset);
        return position.ok ? position.value : undefined;
      },
    });
  }

  const localModules: SourceModule[] = [];
  for (const mod of foreignModules) localModules.push(mod);
  for (const mod of parsedSpecModules) localModules.push(mod);

  const localModuleIds = new Set<string>();
  for (const mod of localModules) localModuleIds.add(mod.id);

  const requireTyped = parsed.requireTyped || spec.requireTyped === true;
  const specGeneral = spec.general;
  let generalSpec: CliGeneralOptions | undefined;
  if (specGeneral === null) generalSpec = undefined;
  else if (specGeneral !== undefined) generalSpec = specGeneral;
  else if (!requireTyped) generalSpec = {};
  if (generalSpec !== undefined && !requireTyped) {
    const disabledBy = parsed.noNodeEventLoop
      ? "--no-node-event-loop"
      : generalSpec.nodeEventLoop === false
        ? "nodeEventLoop: false"
        : undefined;
    if (disabledBy !== undefined) {
      if (generalSpec.nodeWorkers !== undefined) {
        report(
          "node:worker_threads requires the Node event loop (disabled by " +
            disabledBy +
            ")",
        );
        return undefined;
      }
      const globalError = findDisabledEventLoopGlobalError(
        localModules,
        disabledBy,
      );
      if (globalError !== undefined) {
        report(globalError);
        return undefined;
      }
      if (parsed.noNodeEventLoop && generalSpec.nodeEventLoop === true) {
        generalSpec = {
          functionFallback: generalSpec.functionFallback,
          nativeScriptCalls: generalSpec.nativeScriptCalls,
          htmlDDAObjects: generalSpec.htmlDDAObjects,
          nodeEventLoop: false,
          nodeVm: generalSpec.nodeVm,
          nodeWorkers: generalSpec.nodeWorkers,
          timeZonePath: generalSpec.timeZonePath,
        };
      }
    }
  }
  let general: GeneralLowering | undefined;
  if (generalSpec !== undefined && createGeneral !== undefined) {
    general = createGeneral(buildTarget.os, buildTarget.arch, generalSpec);
  }
  const needsNodeLoop =
    generalSpec?.nodeEventLoop === true ||
    generalSpec?.nodeWorkers !== undefined;
  const eventLoop = needsNodeLoop && general !== undefined;

  const allLocalDependencies: string[] = [];
  for (const mod of localModules) {
    for (const [, depTarget] of mod.dependencies) {
      if (!allLocalDependencies.includes(depTarget))
        allLocalDependencies.push(depTarget);
    }
  }
  const sysvDynamic =
    buildTarget.arch === "x86_64" &&
    (foreignDependencyIds.includes(foreignRuntimeModules.unsafe) ||
      allLocalDependencies.includes(foreignRuntimeModules.nodeFfi) ||
      allLocalDependencies.includes(foreignRuntimeModules.unsafe) ||
      allLocalDependencies.includes(foreignRuntimeModules.index));

  const roots: string[] = [];
  function pushRoot(id: string): void {
    if (!roots.includes(id)) roots.push(id);
  }
  // Programs need only the runtime and allocator roots, never the compiler's
  // own CLI graph. Single builds defer dynamic-object and optional stdlib
  // runtimes to loadLoaderWithRoot so small typed programs parse ~66 modules
  // instead of ~809.
  pushRoot("packages/native-runtime/src/index.ts");
  pushRoot("packages/native-runtime/src/allocators/region/index.ts");
  pushRoot(nativeWeakModule);
  pushRoot(nativeValueViewsModule);
  pushRoot(nativeArrayDetachModule);
  const specRuntimeModule = spec.runtimeModule;
  if (specRuntimeModule !== undefined && !localModuleIds.has(specRuntimeModule))
    pushRoot(specRuntimeModule);
  for (const source of runtimeSources()) {
    if (source !== undefined) pushRoot(source.module);
  }
  // Worker composition materializes the module array and drops the lazy
  // moduleLoader, so include dynamic-object and optional builtin runtimes up
  // front whenever worker modules or nodeWorkers are enabled.
  if (
    shareRuntimeUnits ||
    generalSpec?.nodeWorkers !== undefined ||
    (spec.workerModules !== undefined && spec.workerModules.length > 0)
  ) {
    pushRoot(dynamicObjectRuntimeModule);
    for (const source of optionalBuiltinRuntimes) {
      if (source !== undefined) pushRoot(source.module);
    }
  }
  if (!localModuleIds.has(entry)) pushRoot(entry);
  if (general !== undefined) {
    for (const id of general.runtimeModules) {
      if (id !== undefined) pushRoot(id);
    }
  }
  const cryptoHostModule = "packages/native-runtime/src/node/crypto-host.ts";
  const cryptoStreamsModule =
    "packages/native-runtime/src/node/crypto-streams.ts";
  const zlibPublicModule = "packages/native-runtime/src/node/zlib-public.ts";
  // Hostname lookups and async fs operations run on the blocking pool.
  // Key fs off fs-promises.ts (imported by node:fs and node:fs/promises), not
  // fs-turn.ts, because process-stdio -> descriptor-streams -> fs-sync pulls
  // fs-turn.ts into every Node program even when node:fs is unused.
  const netHostModule = "packages/native-runtime/src/node/net-host.ts";
  const fsPromisesModule = "packages/native-runtime/src/node/fs-promises.ts";
  const webNetworkModule = "packages/native-runtime/src/node/web-network.ts";
  const syntheticModules = general?.syntheticModules ?? [];
  const networkPrelude = general?.globalPreludes?.find(
    (prelude) => prelude !== undefined && prelude.module === webNetworkModule,
  );
  let usesBlockingJobs =
    eventLoop &&
    spec.threaded !== false &&
    (allLocalDependencies.includes(cryptoStreamsModule) ||
      allLocalDependencies.includes(zlibPublicModule) ||
      allLocalDependencies.includes(
        "packages/native-runtime/src/node/web-fetch.ts",
      ) ||
      allLocalDependencies.includes(
        "packages/native-runtime/src/node/web-socket.ts",
      ) ||
      allLocalDependencies.includes(webNetworkModule) ||
      (networkPrelude !== undefined &&
        localModules.some(
          (mod) => mod !== undefined && networkPrelude.neededBy(mod),
        )));
  // Check transitive workspace dependencies of application modules only
  // (excluding general.runtimeModules so unrequested globalPreludes like
  // web-network.ts do not falsely enable threaded startup).
  if (!usesBlockingJobs && eventLoop && spec.threaded !== false) {
    const appWorkspaceRoots: string[] = [];
    if (!localModuleIds.has(entry)) appWorkspaceRoots.push(entry);
    for (const depId of allLocalDependencies) {
      if (
        depId !== undefined &&
        !localModuleIds.has(depId) &&
        !syntheticModules.includes(depId) &&
        !appWorkspaceRoots.includes(depId)
      )
        appWorkspaceRoots.push(depId);
    }
    if (appWorkspaceRoots.length > 0) {
      const appGraph = loadSourceGraphLoader(
        workspace.inputs,
        workspace.mappings,
        appWorkspaceRoots,
      );
      if (
        appGraph.ok &&
        (appGraph.value.ids.includes(cryptoStreamsModule) ||
          appGraph.value.ids.includes(zlibPublicModule) ||
          appGraph.value.ids.includes(netHostModule) ||
          appGraph.value.ids.includes(fsPromisesModule))
      ) {
        usesBlockingJobs = true;
      }
    }
  }
  if (usesBlockingJobs) {
    pushRoot(cryptoSharedModule);
    pushRoot(cryptoHostModule);
  }
  if (eventLoop) pushRoot(eventLoopClockModule);
  for (const runtime of spec.runtimes) {
    if (runtime !== undefined && !localModuleIds.has(runtime.module))
      pushRoot(runtime.module);
  }
  for (const binding of spec.hostBindings) {
    if (binding !== undefined && !localModuleIds.has(binding.module))
      pushRoot(binding.module);
  }
  for (const binding of spec.recordBindings) {
    if (binding !== undefined && !localModuleIds.has(binding.module))
      pushRoot(binding.module);
  }
  for (const binding of spec.weakBindings) {
    if (binding !== undefined && !localModuleIds.has(binding.module))
      pushRoot(binding.module);
  }
  for (const binding of spec.foreignBindings) {
    if (binding !== undefined && !localModuleIds.has(binding.module))
      pushRoot(binding.module);
  }
  for (const binding of spec.foreignMemoryBindings) {
    if (binding !== undefined && !localModuleIds.has(binding.module))
      pushRoot(binding.module);
  }
  for (const depId of allLocalDependencies) {
    if (
      depId !== undefined &&
      !localModuleIds.has(depId) &&
      !syntheticModules.includes(depId)
    )
      pushRoot(depId);
  }
  for (const depId of foreignDependencyIds) {
    if (depId !== undefined) pushRoot(depId);
  }
  for (const surface of spec.managedSurfaces) {
    if (surface === undefined) continue;
    if (!localModuleIds.has(surface.bind.module)) pushRoot(surface.bind.module);
    for (const v of surface.values)
      if (v !== undefined && !localModuleIds.has(v.module)) pushRoot(v.module);
    for (const t of surface.types)
      if (t !== undefined && !localModuleIds.has(t.module)) pushRoot(t.module);
  }
  for (const slot of spec.serviceSlots) {
    if (slot !== undefined && !localModuleIds.has(slot.bind.module))
      pushRoot(slot.bind.module);
  }
  if (sysvDynamic) pushRoot(foreignRuntimeModules.sysv);

  let modules: SourceModule[] = [];
  let moduleLoader: SourceModuleLoader | undefined;
  let workspaceIds: readonly string[];
  if (shareRuntimeUnits) {
    let workspaceGraph = loadSourceGraph(
      workspace.inputs,
      workspace.mappings,
      roots,
      workspace.graphCache,
    );
    if (!workspaceGraph.ok) {
      const err = workspaceGraph.error;
      report(
        "workspace graph: " +
          formatCliErrorJSON(err.stage, err.module, err.message),
      );
      return undefined;
    }
    if (
      buildTarget.arch === "x86_64" &&
      !sysvDynamic &&
      workspaceGraph.value.some(
        (mod) => mod !== undefined && mod.id === foreignRuntimeModules.unsafe,
      ) &&
      !workspaceGraph.value.some(
        (mod) => mod !== undefined && mod.id === foreignRuntimeModules.sysv,
      )
    ) {
      pushRoot(foreignRuntimeModules.sysv);
      workspaceGraph = loadSourceGraph(
        workspace.inputs,
        workspace.mappings,
        roots,
        workspace.graphCache,
      );
      if (!workspaceGraph.ok) {
        const err = workspaceGraph.error;
        report(
          "workspace graph: " +
            formatCliErrorJSON(err.stage, err.module, err.message),
        );
        return undefined;
      }
    }
    const ids: string[] = [];
    for (const mod of workspaceGraph.value) {
      if (mod !== undefined) {
        modules.push(mod);
        ids.push(mod.id);
      }
    }
    for (const mod of localModules) modules.push(mod);
    workspaceIds = ids;
  } else {
    let workspaceLoader = loadSourceGraphLoader(
      workspace.inputs,
      workspace.mappings,
      roots,
    );
    if (!workspaceLoader.ok) {
      const err = workspaceLoader.error;
      report(
        "workspace graph: " +
          formatCliErrorJSON(err.stage, err.module, err.message),
      );
      return undefined;
    }
    if (
      buildTarget.arch === "x86_64" &&
      !sysvDynamic &&
      workspaceLoader.value.ids.includes(foreignRuntimeModules.unsafe) &&
      !workspaceLoader.value.ids.includes(foreignRuntimeModules.sysv)
    ) {
      pushRoot(foreignRuntimeModules.sysv);
      workspaceLoader = loadSourceGraphLoader(
        workspace.inputs,
        workspace.mappings,
        roots,
      );
      if (!workspaceLoader.ok) {
        const err = workspaceLoader.error;
        report(
          "workspace graph: " +
            formatCliErrorJSON(err.stage, err.module, err.message),
        );
        return undefined;
      }
    }
    const baseLoader = workspaceLoader.value;
    workspaceIds = baseLoader.ids;
    const localMap = new Map<string, SourceModule>();
    for (const mod of localModules) localMap.set(mod.id, mod);
    function combineWithLocal(
      inner: SourceModuleLoader,
      activeRoots: readonly string[],
    ): SourceModuleLoader {
      const allIds: string[] = [];
      for (const id of inner.ids) {
        if (id !== undefined && !localMap.has(id)) allIds.push(id);
      }
      for (const mod of localModules) allIds.push(mod.id);
      const innerSourceDeps = inner.sourceDependencies;
      return {
        ids: allIds,
        sourceDependencies: (id: string) => {
          const local = localMap.get(id);
          if (local !== undefined) return local.dependencies;
          return innerSourceDeps === undefined
            ? undefined
            : innerSourceDeps(id);
        },
        load: (selected?: readonly string[]) => {
          if (selected === undefined) {
            const loaded: SourceModule[] = [];
            for (const mod of inner.load()) {
              if (mod !== undefined && !localMap.has(mod.id)) loaded.push(mod);
            }
            for (const mod of localModules) loaded.push(mod);
            return loaded;
          }
          const workspaceSelected: string[] = [];
          const result: SourceModule[] = [];
          for (const id of selected) {
            if (id === undefined) continue;
            const local = localMap.get(id);
            if (local !== undefined) result.push(local);
            else workspaceSelected.push(id);
          }
          if (workspaceSelected.length > 0) {
            for (const mod of inner.load(workspaceSelected)) {
              if (mod !== undefined) result.push(mod);
            }
          }
          return result;
        },
        loadWithRoot: (root: string) => {
          if (!workspace.inputs.some((input) => input?.id === root))
            return undefined;
          const nextRoots = activeRoots.slice();
          if (!nextRoots.includes(root)) nextRoots.push(root);
          const extended = loadSourceGraph(
            workspace.inputs,
            workspace.mappings,
            nextRoots,
            workspace.graphCache,
          );
          if (!extended.ok) return extended;
          const combined: SourceModule[] = [];
          for (const mod of extended.value) {
            if (mod !== undefined && !localMap.has(mod.id)) combined.push(mod);
          }
          for (const mod of localModules) combined.push(mod);
          return { ok: true, value: combined };
        },
        loadLoaderWithRoot: (root: string) => {
          if (!workspace.inputs.some((input) => input?.id === root))
            return undefined;
          const nextRoots = activeRoots.slice();
          if (!nextRoots.includes(root)) nextRoots.push(root);
          const extended = loadSourceGraphLoader(
            workspace.inputs,
            workspace.mappings,
            nextRoots,
          );
          if (!extended.ok) return extended;
          return {
            ok: true,
            value: combineWithLocal(extended.value, nextRoots),
          };
        },
      };
    }
    moduleLoader = combineWithLocal(baseLoader, roots);
  }

  const base = projectBuildRequest(
    modules,
    (_stage: string): void => {},
    foreignLibraries,
    moduleLoader,
  );
  const runtimeEntry: "initializeRuntime" | "initializeGenerationalRuntime" =
    spec.runtimeEntry ??
    base.runtimeEntry ??
    (buildTarget.arch === "x86_64"
      ? "initializeGenerationalRuntime"
      : "initializeRuntime");

  // Mirror hosted-fixture.ts FFI root filtering so non-SAB programs stay free
  // of FFI runtime retention.
  const hasExplicitSharedBlocks =
    generalSpec?.nodeWorkers !== undefined ||
    usesBlockingJobs ||
    allLocalDependencies.includes(sharedBlocksModule) ||
    spec.runtimes.some(
      (rt) => rt !== undefined && rt.module === sharedBlocksModule,
    );
  let ffiModuleIds: Set<string>;
  if (hasExplicitSharedBlocks || !roots.includes(sharedBlocksModule)) {
    ffiModuleIds = new Set<string>();
    for (const id of workspaceIds) ffiModuleIds.add(id);
    for (const id of localModuleIds) ffiModuleIds.add(id);
  } else {
    const filteredRoots: string[] = [];
    for (const id of roots)
      if (id !== sharedBlocksModule) filteredRoots.push(id);
    ffiModuleIds = new Set<string>();
    if (shareRuntimeUnits) {
      const ffiGraph = loadSourceGraph(
        workspace.inputs,
        workspace.mappings,
        filteredRoots,
        workspace.graphCache,
      );
      if (ffiGraph.ok) {
        for (const mod of ffiGraph.value)
          if (mod !== undefined) ffiModuleIds.add(mod.id);
      } else {
        for (const id of workspaceIds) ffiModuleIds.add(id);
      }
    } else {
      const ffiGraph = loadSourceGraphLoader(
        workspace.inputs,
        workspace.mappings,
        filteredRoots,
      );
      if (ffiGraph.ok) {
        for (const id of ffiGraph.value.ids)
          if (id !== undefined) ffiModuleIds.add(id);
      } else {
        for (const id of workspaceIds) ffiModuleIds.add(id);
      }
    }
    for (const id of localModuleIds) ffiModuleIds.add(id);
  }
  const ffi = foreignRuntimeBindings(ffiModuleIds);

  const allRuntimes: RuntimeSource[] = [];
  for (const rt of base.runtimes) if (rt !== undefined) allRuntimes.push(rt);
  for (const rt of spec.runtimes) if (rt !== undefined) allRuntimes.push(rt);
  for (const rt of ffi.runtimes) if (rt !== undefined) allRuntimes.push(rt);
  if (usesBlockingJobs) {
    for (const rt of cryptoHostRuntimes)
      if (rt !== undefined) allRuntimes.push(rt);
  }
  if (eventLoop) {
    allRuntimes.push({
      module: eventLoopClockModule,
      namespace: "node-event-loop-clock",
      retainedExports: ["monotonicMilliseconds"],
    });
  }

  const allowJit = parsed.allowJit || spec.allowJit === true;
  const hostBindings: NativeHostBinding[] = [];
  const seenHostBindings = new Set<string>();
  function pushHostBinding(binding: NativeHostBinding): void {
    const key = binding.module + "\0" + binding.name;
    if (seenHostBindings.has(key)) return;
    seenHostBindings.add(key);
    hostBindings.push(binding);
  }
  for (const binding of base.hostBindings) {
    if (
      binding !== undefined &&
      !spec.omittedHostOperations.includes(binding.operation)
    )
      pushHostBinding(binding);
  }
  for (const binding of spec.hostBindings) {
    if (binding !== undefined) pushHostBinding(binding);
  }
  for (const binding of ffi.hostBindings) {
    if (
      binding !== undefined &&
      (allowJit || !binding.operation.startsWith("executable-"))
    )
      pushHostBinding(binding);
  }
  if (usesBlockingJobs) {
    for (const binding of cryptoHostBindings) {
      if (binding !== undefined) pushHostBinding(binding);
    }
  }
  if (eventLoop) {
    pushHostBinding({
      module: eventLoopClockModule,
      name: "monotonicMilliseconds",
      operation: "monotonic-time",
    });
  }

  const foreignBindings = (base.foreignBindings ?? []).slice();
  for (const fb of spec.foreignBindings) {
    if (fb !== undefined) foreignBindings.push(fb);
  }
  const foreignMemoryBindings = ffi.memoryBindings.slice();
  for (const fmb of spec.foreignMemoryBindings) {
    if (fmb !== undefined) foreignMemoryBindings.push(fmb);
  }
  const weakBindings = spec.weakBindings.slice();
  for (const wb of ffi.weakBindings) {
    if (wb !== undefined) weakBindings.push(wb);
  }

  const fallbackCapture: {
    reason: string | undefined;
    modules: readonly string[] | undefined;
  } = { reason: undefined, modules: undefined };

  const runtimeCacheDir = parsed.runtimeCacheDirectory;
  const useRuntimeCache = shareRuntimeUnits || runtimeCacheDir !== undefined;
  let inputsById: Map<string, SourceInput> | undefined;
  if (useRuntimeCache) {
    inputsById = new Map<string, SourceInput>();
    for (const input of workspace.inputs) {
      if (input !== undefined) inputsById.set(input.id, input);
    }
  }
  const inputBytesLookup = inputsById;

  const runtimeUnitsHandler =
    useRuntimeCache && inputBytesLookup !== undefined
      ? (
          inputs: RuntimeUnitInputs,
          compile: () => CompiledRuntimeUnitsResult,
        ): CompiledRuntimeUnitsResult => {
          const allocator = inputs.allocator;
          if (allocator === undefined) return compile();
          const key = runtimeUnitsCacheKey(
            buildTarget.name,
            inputs.key,
            inputs.modules,
            localModuleIds,
            inputBytesLookup,
          );
          if (key === undefined) return compile();
          const existing = workspace.runtimeUnitsCache.get(key);
          if (existing !== undefined) {
            return {
              ok: true,
              value: { ...existing, allocatorSource: allocator },
            };
          }
          let cachePath: string | undefined;
          if (runtimeCacheDir !== undefined) {
            const digest = sha256Hex(new TextEncoder().encode(key));
            cachePath = joinPosixPath(
              runtimeCacheDir,
              "runtime-units-" + digest + ".bin",
            );
            const loaded = readFile<number>(host, cachePath, maxInputFileBytes);
            if (loaded.ok) {
              const decoded = decodeCompiledRuntimeUnits(loaded.value);
              if (decoded !== undefined && decoded.key === key) {
                const restored: CompiledRuntimeUnits = {
                  ...decoded.units,
                  allocatorSource: allocator,
                };
                if (shareRuntimeUnits)
                  workspace.runtimeUnitsCache.set(key, restored);
                return { ok: true, value: restored };
              }
            }
          }
          const compiled = compile();
          if (compiled.ok) {
            if (shareRuntimeUnits)
              workspace.runtimeUnitsCache.set(key, compiled.value);
            if (cachePath !== undefined) {
              const encoded = encodeCompiledRuntimeUnits(key, compiled.value);
              if (encoded !== undefined)
                publishFile<number>(host, cachePath, encoded, false);
            }
          }
          return compiled;
        }
      : undefined;

  const x64RuntimeUnitHandler =
    useRuntimeCache && inputBytesLookup !== undefined
      ? (
          inputs: X64RuntimeUnitInputs,
          compile: () => CompiledX64RuntimeUnitResult,
        ): CompiledX64RuntimeUnitResult => {
          const key = runtimeUnitsCacheKey(
            buildTarget.name,
            inputs.key,
            inputs.modules,
            localModuleIds,
            inputBytesLookup,
          );
          if (key === undefined) return compile();
          const existing = workspace.x64RuntimeUnitCache.get(key);
          if (existing !== undefined) return { ok: true, value: existing };
          let cachePath: string | undefined;
          if (runtimeCacheDir !== undefined) {
            const digest = sha256Hex(new TextEncoder().encode(key));
            cachePath = joinPosixPath(
              runtimeCacheDir,
              "x64-runtime-unit-" + digest + ".bin",
            );
            const loaded = readFile<number>(host, cachePath, maxInputFileBytes);
            if (loaded.ok) {
              const decoded = decodeCompiledX64RuntimeUnit(loaded.value);
              if (decoded !== undefined && decoded.key === key) {
                if (shareRuntimeUnits)
                  workspace.x64RuntimeUnitCache.set(key, decoded.unit);
                return { ok: true, value: decoded.unit };
              }
            }
          }
          const compiled = compile();
          if (compiled.ok) {
            if (shareRuntimeUnits)
              workspace.x64RuntimeUnitCache.set(key, compiled.value);
            if (cachePath !== undefined) {
              const encoded = encodeCompiledX64RuntimeUnit(key, compiled.value);
              if (encoded !== undefined)
                publishFile<number>(host, cachePath, encoded, false);
            }
          }
          return compiled;
        }
      : undefined;

  const optimization = parsed.optimization ?? spec.optimization;
  const specStartValue = spec.start;
  const start =
    parsed.start !== undefined
      ? parsed.start
      : typeof specStartValue === "string"
        ? specStartValue
        : undefined;
  const stackBytes =
    parsed.stackBytes ??
    spec.stackBytes ??
    (usesBlockingJobs
      ? nodeIsolateStackBytes
      : buildTarget.arch === "x86_64"
        ? 4194304
        : 1048576);

  let buildRequest: BuildRequest = {
    ...base,
    target: buildTarget,
    threaded:
      spec.threaded ??
      (usesBlockingJobs || generalSpec?.nodeWorkers !== undefined),
    nodeWorkerLibrary: spec.nodeWorkerLibrary === true,
    threadExitPipe: spec.threadExitPipe ?? false,
    forceFarReach: parsed.forceFarReach || spec.forceFarReach === true,
    allowDebugger: parsed.allowDebugger || spec.allowDebugger === true,
    allowJit,
    trustedExecutableCode: spec.trustedExecutableCode === true,
    runtimes: mergeRuntimes(allRuntimes),
    recordBindings: spec.recordBindings,
    weakBindings,
    foreignMemoryBindings,
    managedSurfaces: spec.managedSurfaces,
    hostBindings,
    foreignBindings,
    runtimeModule: spec.runtimeModule ?? base.runtimeModule,
    runtimeEntry,
    entry,
    start,
    managedBytes: parsed.managedBytes ?? spec.managedBytes ?? 4194304,
    controlBytes: spec.controlBytes ?? base.controlBytes,
    allocationCapacity:
      parsed.allocationCapacity ?? spec.allocationCapacity ?? 65536,
    rootCapacity: parsed.rootCapacity ?? spec.rootCapacity ?? 4096,
    stackBytes,
    identifier: spec.identifier ?? "tint-program",
    debugSymbols: parsed.debugSymbols || spec.debugSymbols === true,
    stackTraces: parsed.stackTraces || spec.stackTraces === true,
    signposts: parsed.signposts || spec.signposts === true,
    jitDebugInterface:
      parsed.jitDebugInterface || spec.jitDebugInterface === true,
  };
  const specDebugDirectory = spec.debugDirectory;
  if (specDebugDirectory !== undefined)
    buildRequest = { ...buildRequest, debugDirectory: specDebugDirectory };
  if (spec.serviceSlots.length > 0) {
    const slots: {
      readonly bind: { readonly module: string; readonly name: string };
      readonly contract?: string;
      readonly surface: string;
    }[] = [];
    for (const slot of spec.serviceSlots) {
      if (slot === undefined) continue;
      if (slot.contract !== undefined) {
        slots.push({
          bind: slot.bind,
          contract: slot.contract,
          surface: slot.surface,
        });
      } else {
        slots.push({ bind: slot.bind, surface: slot.surface });
      }
    }
    buildRequest = { ...buildRequest, serviceSlots: slots };
  }
  if (runtimeUnitsHandler !== undefined)
    buildRequest = { ...buildRequest, runtimeUnits: runtimeUnitsHandler };
  if (x64RuntimeUnitHandler !== undefined)
    buildRequest = { ...buildRequest, x64RuntimeUnit: x64RuntimeUnitHandler };
  if (optimization !== undefined)
    buildRequest = { ...buildRequest, optimization };
  const specWorkerModules = spec.workerModules;
  if (specWorkerModules !== undefined)
    buildRequest = { ...buildRequest, workerModules: specWorkerModules };
  const specMachOLayout = spec.machOLayout;
  if (specMachOLayout !== undefined) {
    let layout: { compactVMLimit?: number; signedChunkBytes?: number } = {};
    const compactVMLimit = specMachOLayout.compactVMLimit;
    if (compactVMLimit !== undefined) layout = { ...layout, compactVMLimit };
    const signedChunkBytes = specMachOLayout.signedChunkBytes;
    if (signedChunkBytes !== undefined)
      layout = { ...layout, signedChunkBytes };
    buildRequest = { ...buildRequest, machOLayout: layout };
  }
  if (requireTyped) buildRequest = { ...buildRequest, requireTyped: true };
  if (general !== undefined) {
    buildRequest = {
      ...buildRequest,
      generalLowering: general,
      onGeneralFallback: (fallbackMods: readonly string[], reason: string) => {
        fallbackCapture.reason = reason;
        fallbackCapture.modules = fallbackMods;
        report(
          "general fallback for " +
            fallbackMods.join(", ") +
            " (" +
            reason +
            ")",
        );
      },
    };
  }
  const specDenseRefLists = spec.denseReferenceLists;
  if (specDenseRefLists !== undefined)
    buildRequest = { ...buildRequest, denseReferenceLists: specDenseRefLists };
  const specMaxSpec = spec.maxSpecializations;
  if (specMaxSpec !== undefined)
    buildRequest = { ...buildRequest, maxSpecializations: specMaxSpec };
  const specSymbols = spec.symbols;
  if (specSymbols !== undefined)
    buildRequest = { ...buildRequest, symbols: specSymbols };
  const specHeapIntrospection = spec.heapIntrospection;
  if (specHeapIntrospection !== undefined)
    buildRequest = {
      ...buildRequest,
      heapIntrospection: specHeapIntrospection,
    };

  return { buildRequest, fallbackCapture };
}

function buildProgramSpec(
  workspace: WorkspaceSnapshot,
  spec: CliBuildSpec,
  specDir: string,
  extraParsedModules: readonly SourceModule[],
  output: string,
  metaOutput: string | undefined,
  parsed: CompilerArguments,
  host: FileHost<number>,
  report: (message: string) => void,
  buildParallel:
    | ((request: BuildRequest, options: ParallelBuildOptions) => BuildResult)
    | undefined,
  createGeneral: CliGeneralLoweringFactory | undefined,
  shareRuntimeUnits: boolean,
): number {
  const prepared = prepareProgramSpecRequest(
    workspace,
    spec,
    specDir,
    extraParsedModules,
    parsed,
    host,
    report,
    createGeneral,
    shareRuntimeUnits,
  );
  if (prepared === undefined) return 1;
  return executeBuildRequest(
    prepared.buildRequest,
    output,
    parsed,
    host,
    report,
    buildParallel,
    metaOutput,
    prepared.fallbackCapture,
  );
}

export interface ProgramSpecBuildRequestOptions {
  readonly specPath: string;
  readonly target: NativeTarget;
  readonly host: FileHost<number>;
  readonly report: (message: string) => void;
  readonly runtimeRoot?: string;
  readonly createGeneral?: CliGeneralLoweringFactory;
}

/** Construct the exact BuildRequest that `stage1 --spec <specPath> <output>`
 * passes to `buildMacOSProgram`, so Node and native stage1 build byte-identical
 * images from the same spec file. */
export function prepareProgramSpecBuildRequest(
  options: ProgramSpecBuildRequestOptions,
): BuildRequest | undefined {
  const host = options.host;
  const report = options.report;
  const specLoaded = readFile<number>(
    host,
    options.specPath,
    maxInputFileBytes,
  );
  if (!specLoaded.ok) {
    report(
      "cannot read spec " +
        options.specPath +
        ": " +
        specLoaded.error.operation,
    );
    return undefined;
  }
  const specText = new TextDecoder("utf-8", { fatal: true }).decode(
    specLoaded.value,
  );
  const decoded = parseCliBuildSpec(specText);
  if (!decoded.ok) {
    report("spec error: " + decoded.error);
    return undefined;
  }
  const spec = decoded.value;
  const specDir = dirnamePosixPath(options.specPath);
  const specRuntimeRoot = spec.runtimeRoot;
  const runtimeRoot =
    options.runtimeRoot ??
    (specRuntimeRoot !== undefined
      ? specRuntimeRoot.startsWith("/") || specDir === "."
        ? specRuntimeRoot
        : joinPosixPath(specDir, specRuntimeRoot)
      : ".");
  const workspace = loadWorkspaceSnapshot(
    host,
    runtimeRoot,
    options.target,
    report,
  );
  if (workspace === undefined) return undefined;
  const parsedArgs = parseCompilerArguments(
    ["--spec", options.specPath, "out", "--target", options.target.name],
    options.target,
  );
  if (parsedArgs === undefined) {
    report(compilerUsage);
    return undefined;
  }
  const prepared = prepareProgramSpecRequest(
    workspace,
    spec,
    specDir,
    [],
    parsedArgs,
    host,
    report,
    options.createGeneral,
    false,
  );
  if (prepared === undefined) return undefined;
  return prepared.buildRequest;
}

function buildEntryFile(
  workspace: WorkspaceSnapshot,
  entryPath: string,
  output: string,
  metaOutput: string | undefined,
  parsed: CompilerArguments,
  host: FileHost<number>,
  report: (message: string) => void,
  buildParallel:
    | ((request: BuildRequest, options: ParallelBuildOptions) => BuildResult)
    | undefined,
  createGeneral: CliGeneralLoweringFactory | undefined,
  shareRuntimeUnits: boolean,
  overrides?: CliBatchItem,
): number {
  const loaded = loadEntrySourceGraph(host, entryPath, {
    target: workspace.target,
    mappings: workspace.mappings,
    workspaceRoot: workspace.root,
    workspaceFileIds: workspace.fileIds,
  });
  if (!loaded.ok) {
    report(loaded.error);
    return 1;
  }
  const disabledEventLoop =
    parsed.noNodeEventLoop ||
    (overrides?.nodeEventLoop === false && !parsed.nodeEventLoop);
  const disabledBy = parsed.noNodeEventLoop
    ? "--no-node-event-loop"
    : "nodeEventLoop: false";
  if (disabledEventLoop) {
    if (
      parsed.nodeWorkers ||
      overrides?.nodeWorkers === true ||
      loaded.value.usesNodeWorkers
    ) {
      report(
        "node:worker_threads requires the Node event loop (disabled by " +
          disabledBy +
          ")",
      );
      return 1;
    }
    const firstGlobal = loaded.value.eventLoopGlobalReferences[0];
    if (firstGlobal !== undefined) {
      report(
        formatDisabledEventLoopGlobalError(
          firstGlobal.name,
          firstGlobal.moduleId,
          disabledBy,
        ),
      );
      return 1;
    }
    const firstBuiltin = loaded.value.eventLoopNodeBuiltins[0];
    if (firstBuiltin !== undefined) {
      report(
        "module '" +
          firstBuiltin +
          "' requires the Node event loop (disabled by " +
          disabledBy +
          ")",
      );
      return 1;
    }
  }
  const needsEventLoop =
    !disabledEventLoop &&
    (parsed.nodeEventLoop ||
      overrides?.nodeEventLoop === true ||
      parsed.nodeWorkers ||
      overrides?.nodeWorkers === true ||
      loaded.value.usesNodeEventLoop ||
      loaded.value.usesNodeWorkers ||
      loaded.value.usesNodeCrypto);
  const needsWorkers =
    parsed.nodeWorkers ||
    overrides?.nodeWorkers === true ||
    loaded.value.usesNodeWorkers;
  const needsCrypto = loaded.value.usesNodeCrypto;
  const managedBytes =
    parsed.managedBytes ?? overrides?.managedBytes ?? 4294967296;
  const capacity = Math.floor(managedBytes / 1024) * 512;
  const requiredWords = Math.ceil(capacity / 8 / 32);
  const youngCapacity = Math.min(
    268435456,
    Math.max(512, Math.floor(capacity / 2048) * 512),
  );
  const requiredMarks = Math.ceil((capacity - youngCapacity) / 64);
  const defaultAllocationCapacity =
    Math.ceil(Math.max(1048576, requiredMarks, requiredWords) / 65536) * 65536;
  const stackBytes =
    parsed.stackBytes ??
    overrides?.stackBytes ??
    (needsCrypto || needsWorkers ? nodeIsolateStackBytes : 4194304);
  const generalOptions: CliGeneralOptions | null = parsed.requireTyped
    ? null
    : {
        nodeEventLoop: needsEventLoop,
        nodeWorkers: needsWorkers
          ? {
              managedBytes,
              stackBytes,
              nodeHosted: false,
            }
          : undefined,
      };
  const entrySpec: CliBuildSpec = {
    preset: "program",
    entry: loaded.value.entryId,
    start: parsed.start ?? null,
    identifier: "tint-app",
    extraModules: [],
    foreignDeclarations: [],
    runtimes: [],
    hostBindings: [],
    omittedHostOperations: [],
    recordBindings: [],
    weakBindings: [],
    foreignBindings: [],
    foreignMemoryBindings: [],
    managedSurfaces: [],
    serviceSlots: [],
    managedBytes,
    allocationCapacity:
      parsed.allocationCapacity ??
      overrides?.allocationCapacity ??
      defaultAllocationCapacity,
    rootCapacity: parsed.rootCapacity ?? overrides?.rootCapacity ?? 65536,
    stackBytes,
    optimization: parsed.optimization ?? overrides?.optimization,
    allowJit: parsed.allowJit || overrides?.allowJit === true,
    general: generalOptions,
  };
  return buildProgramSpec(
    workspace,
    entrySpec,
    dirnamePosixPath(entryPath),
    loaded.value.modules,
    output,
    metaOutput,
    parsed,
    host,
    report,
    buildParallel,
    createGeneral,
    shareRuntimeUnits,
  );
}

export interface CompilerCliHostOptions {
  readonly host: FileHost<number>;
  readonly hostTarget: NativeTarget;
  readonly report: (message: string) => void;
  readonly buildParallel?:
    | ((request: BuildRequest, options: ParallelBuildOptions) => BuildResult)
    | undefined;
  readonly createGeneral?: CliGeneralLoweringFactory | undefined;
  readonly configureMemory?: boolean | undefined;
}

export function runCompilerCliWithHost(
  args: readonly string[],
  options: CompilerCliHostOptions,
): number {
  const host = options.host;
  const hostTarget = options.hostTarget;
  const report = options.report;
  const buildParallel = options.buildParallel;
  const createGeneral = options.createGeneral;
  const parsed = parseCompilerArguments(args, hostTarget);
  if (parsed === undefined) {
    report(compilerUsage);
    return 64;
  }

  if (options.configureMemory !== false) {
    setManagedSoftLimit(
      computeCompilerSoftOldLimitBytes(
        parsed.memoryBudgetMiB === undefined
          ? undefined
          : parsed.memoryBudgetMiB * 1048576,
        parsed.workers,
        parsed.workerHeapMiB * 1048576,
      ),
    );
  }

  const parsedArgs = parsed;
  const describeCache = new Map<string, GeneralDescribeResponse>();
  function effectiveCreateGeneral(
    outputPath: string,
  ): CliGeneralLoweringFactory | undefined {
    if (createGeneral !== undefined) return createGeneral;
    const lowerer = resolveJsLowerBinary(parsedArgs, host);
    if (lowerer === undefined) return undefined;
    const spillDir =
      parsedArgs.spillDirectory ??
      (outputPath.length > 0 ? parentDirectory(outputPath) : ".");
    return createSubprocessGeneralLoweringFactory(
      lowerer,
      host,
      spillDir,
      describeCache,
    );
  }

  if (
    (parsed.mode === "project" && isCommonJsModuleId(parsed.root)) ||
    (parsed.mode === "entry" && parsed.root.endsWith(".cts"))
  ) {
    report("CommonJS modules are not supported: " + parsed.root);
    return 1;
  }

  if (parsed.mode === "project") {
    report("sources");
    const workspace = loadWorkspaceSnapshot(
      host,
      parsed.root,
      parsed.target,
      report,
    );
    if (workspace === undefined) return 1;
    report("parse");
    return buildCompilerPreset(
      workspace,
      undefined,
      parsed.output,
      parsed.metaOutput,
      parsed,
      host,
      report,
      buildParallel,
    );
  }

  if (parsed.mode === "entry") {
    const runtimeRoot = parsed.runtimeRoot ?? ".";
    report("sources");
    const workspace = loadWorkspaceSnapshot(
      host,
      runtimeRoot,
      parsed.target,
      report,
    );
    if (workspace === undefined) return 1;
    report("parse");
    return buildEntryFile(
      workspace,
      parsed.root,
      parsed.output,
      parsed.metaOutput,
      parsed,
      host,
      report,
      buildParallel,
      effectiveCreateGeneral(parsed.output),
      false,
    );
  }

  if (parsed.mode === "spec") {
    const specLoaded = readFile<number>(host, parsed.root, maxInputFileBytes);
    if (!specLoaded.ok) {
      report(
        "cannot read spec " + parsed.root + ": " + specLoaded.error.operation,
      );
      return 1;
    }
    const specText = new TextDecoder("utf-8", { fatal: true }).decode(
      specLoaded.value,
    );
    const decoded = parseCliBuildSpec(specText);
    if (!decoded.ok) {
      report("spec error: " + decoded.error);
      return 1;
    }
    const spec = decoded.value;
    const specTargetName = spec.target;
    const effectiveTarget =
      specTargetName !== undefined && !args.includes("--target")
        ? nativeTargetNamed(specTargetName)
        : parsed.target;
    if (effectiveTarget === undefined) {
      report("unknown target in spec: " + (specTargetName ?? ""));
      return 1;
    }
    const specDir = dirnamePosixPath(parsed.root);
    const specRuntimeRoot = spec.runtimeRoot;
    const runtimeRoot =
      parsed.runtimeRoot ??
      (specRuntimeRoot !== undefined
        ? specRuntimeRoot.startsWith("/") || specDir === "."
          ? specRuntimeRoot
          : joinPosixPath(specDir, specRuntimeRoot)
        : ".");
    report("sources");
    const workspace = loadWorkspaceSnapshot(
      host,
      runtimeRoot,
      effectiveTarget,
      report,
    );
    if (workspace === undefined) return 1;
    report("parse");
    const metaOutput = parsed.metaOutput ?? spec.metaOutput;
    if (spec.preset === "compiler") {
      return buildCompilerPreset(
        workspace,
        spec,
        parsed.output,
        metaOutput,
        parsed,
        host,
        report,
        buildParallel,
      );
    }
    return buildProgramSpec(
      workspace,
      spec,
      dirnamePosixPath(parsed.root),
      [],
      parsed.output,
      metaOutput,
      parsed,
      host,
      report,
      buildParallel,
      effectiveCreateGeneral(parsed.output),
      false,
    );
  }

  // Batch mode: share workspace snapshot, parsed ASTs, and compiled runtime units.
  const batchLoaded = readFile<number>(host, parsed.root, maxInputFileBytes);
  if (!batchLoaded.ok) {
    report(
      "cannot read batch " + parsed.root + ": " + batchLoaded.error.operation,
    );
    return 1;
  }
  const batchText = new TextDecoder("utf-8", { fatal: true }).decode(
    batchLoaded.value,
  );
  const decodedBatch = parseCliBatchSpec(batchText);
  if (!decodedBatch.ok) {
    report("batch error: " + decodedBatch.error);
    return 1;
  }
  const batch = decodedBatch.value;
  const batchDir = dirnamePosixPath(parsed.root);
  const batchTargetName = batch.target;
  const batchTarget =
    batchTargetName !== undefined && !args.includes("--target")
      ? nativeTargetNamed(batchTargetName)
      : parsed.target;
  if (batchTarget === undefined) {
    report("unknown target in batch: " + (batchTargetName ?? ""));
    return 1;
  }
  const batchRuntimeRoot = batch.runtimeRoot;
  const runtimeRoot =
    parsed.runtimeRoot ??
    (batchRuntimeRoot !== undefined
      ? batchRuntimeRoot.startsWith("/") || batchDir === "."
        ? batchRuntimeRoot
        : joinPosixPath(batchDir, batchRuntimeRoot)
      : ".");
  report("sources");
  const workspace = loadWorkspaceSnapshot(
    host,
    runtimeRoot,
    batchTarget,
    report,
  );
  if (workspace === undefined) return 1;

  for (let itemIndex = 0; itemIndex < batch.builds.length; itemIndex++) {
    const item = batch.builds[itemIndex];
    if (item === undefined) continue;
    const itemEntry = item.entry;
    if (itemEntry !== undefined) {
      const entryPath =
        itemEntry.startsWith("/") || batchDir === "."
          ? itemEntry
          : joinPosixPath(batchDir, itemEntry);
      report(
        "batch [" +
          String(itemIndex + 1) +
          "/" +
          String(batch.builds.length) +
          "] " +
          item.output,
      );
      const status = buildEntryFile(
        workspace,
        entryPath,
        item.output,
        item.metaOutput,
        parsed,
        host,
        report,
        buildParallel,
        effectiveCreateGeneral(item.output),
        true,
        item,
      );
      if (status !== 0) return status;
      continue;
    }
    let spec: CliBuildSpec;
    let specDir = batchDir;
    const itemSpec = item.spec;
    const itemSpecFile = item.specFile;
    if (itemSpec !== undefined) {
      spec = itemSpec;
    } else if (itemSpecFile !== undefined) {
      const specPath = joinPosixPath(batchDir, itemSpecFile);
      const loadedSpec = readFile<number>(host, specPath, maxInputFileBytes);
      if (!loadedSpec.ok) {
        report(
          "cannot read spec " + specPath + ": " + loadedSpec.error.operation,
        );
        return 1;
      }
      const parsedSpec = parseCliBuildSpec(
        new TextDecoder("utf-8", { fatal: true }).decode(loadedSpec.value),
      );
      if (!parsedSpec.ok) {
        report("spec error (" + specPath + "): " + parsedSpec.error);
        return 1;
      }
      spec = parsedSpec.value;
      specDir = dirnamePosixPath(specPath);
    } else {
      report("batch item " + String(itemIndex) + " missing spec");
      return 1;
    }
    report(
      "batch [" +
        String(itemIndex + 1) +
        "/" +
        String(batch.builds.length) +
        "] " +
        item.output,
    );
    const metaOutput = item.metaOutput ?? spec.metaOutput;
    const status =
      spec.preset === "compiler"
        ? buildCompilerPreset(
            workspace,
            spec,
            item.output,
            metaOutput,
            parsed,
            host,
            report,
            buildParallel,
          )
        : buildProgramSpec(
            workspace,
            spec,
            specDir,
            [],
            item.output,
            metaOutput,
            parsed,
            host,
            report,
            buildParallel,
            effectiveCreateGeneral(item.output),
            true,
          );
    if (status !== 0) return status;
  }
  return 0;
}

export function main(): number {
  return runCompilerCli(undefined);
}

export function runCompilerCli(
  buildParallel:
    | ((request: BuildRequest, options: ParallelBuildOptions) => BuildResult)
    | undefined,
  createGeneral?: CliGeneralLoweringFactory,
): number {
  // The compiler's own execution host: the target it was compiled for. It
  // selects the file host (errno names and values) and the default target.
  const hostTarget = nativeHostTarget();
  const host = targetFileHost(hostTarget);
  const oomMessageBytes = new TextEncoder().encode(
    "compiler ran out of managed heap\n",
  );
  function report(message: string): void {
    const bytes = new TextEncoder().encode(message + "\n");
    writeAll((buffer) => host.write(2, buffer), bytes);
  }
  try {
    const args: string[] = [];
    const count = argumentCount();
    for (let index = 1; index < count; index++) {
      const value = argument(index);
      if (value === undefined) {
        report("invalid compiler arguments");
        return 64;
      }
      args.push(value);
    }
    return runCompilerCliWithHost(args, {
      host,
      hostTarget,
      report,
      buildParallel,
      createGeneral,
    });
  } catch (error) {
    if (typeof error === "function") {
      writeAll((buffer) => host.write(2, buffer), oomMessageBytes);
    } else if (typeof error === "string") {
      report(error);
    } else {
      report(
        "compiler threw an unexpected exception (typeof=" + typeof error + ")",
      );
    }
    return 1;
  }
}
