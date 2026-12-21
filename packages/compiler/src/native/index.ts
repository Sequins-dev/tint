export { managedDirectCallDeclarations } from "./managed-closure-uses.ts";
import { nativeTargetLayout } from "./target-layout.ts";
import {
  eventLoopGlobals,
  eventLoopNodeBuiltinForDependency,
  usesScopedGlobals,
} from "../general-globals.ts";
import type { NativeServiceBinding } from "./service-unit-link.ts";
import {
  describeFunctionDebug,
  describeHeapRecords,
  type DebugHeapRecord,
  type ProgramFunctionDebug,
} from "./debug-functions.ts";
import type { ManagedIdentityShape } from "./managed-imports.ts";
import { managedSurfaceContract } from "./managed-directory-reader.ts";
import {
  createManagedTypeContractIndex,
  managedFunctionType,
} from "./managed-contracts.ts";
export {
  linkNativeServiceModules,
  type NativeServiceBinding,
  type NativeServiceLink,
  type NativeServiceLinking,
} from "./service-unit-link.ts";
export {
  compileNativeServiceUnit,
  compileX64NativeServiceUnit,
  type NativeServiceUnit,
  type X64NativeServiceUnit,
  type NativeServiceCompilation,
} from "./service-unit.ts";
import {
  resolveRuntimeEntryBindings,
  rejectHostRuntimeEntries,
} from "./managed-runtime-entries.ts";
import { materializeManagedRuntimeProviders } from "./managed-runtimes.ts";
import {
  validRuntimeNamespace,
  dynamicObjectRuntimeSource,
  optionalBuiltinRuntimes,
  nativeArrayDetachModule,
  nativeValueViewsModule,
  nativeWeakModule,
  type RuntimeSource,
} from "./runtime-contracts.ts";
import {
  prepareManagedSurfaceExports,
  materializeManagedSurfaceExports,
  type ManagedSurfaceAOTPlan,
  type ManagedSurfaceRequest,
  type ManagedSurfaceRuntimeExports,
} from "./managed-aot.ts";
import {
  verifyManagedSurfacePhysicalAgreement,
  type SerializedManagedSurfaceDirectory,
} from "./managed-directory-data.ts";
import type { ManagedSurfacePhysicalFacts } from "./managed-directory.ts";
export type { RuntimeSource } from "./runtime-contracts.ts";
export {
  boundaryNumber,
  boundaryString,
  boundaryBoolean,
  boundaryUndefined,
  boundaryNull,
  boundaryUnknown,
  type BoundaryExport,
  type BoundaryField,
  type BoundaryRecord,
  type BoundaryRecordUse,
  type DynamicBoundaryType,
  type FallbackTrigger,
  type GeneralFallbackClass,
  type GeneralFallbackFunction,
  type GeneralLowering,
  type GeneralProgram,
  type GeneralProgramRequest,
  type GeneralProgramValue,
  type ModuleConstructorBinding,
  type NativeHostBinding,
  type NativeRecordBinding,
  type NativeWeakBinding,
  type SourceDiagnostic,
  type TypedBoundaryModule,
  type WorkerEvaluation,
} from "./boundary.ts";
import type {
  FallbackTrigger,
  GeneralFallbackClass,
  GeneralFallbackFunction,
  GeneralLowering,
  GeneralProgram,
  GeneralProgramRequest,
  GeneralProgramValue,
  ModuleConstructorBinding,
  NativeHostBinding,
  NativeRecordBinding,
  NativeWeakBinding,
  SourceDiagnostic,
  WorkerEvaluation,
} from "./boundary.ts";
import { pruneUnusedModules, reachableModules } from "./module-pruning.ts";
import type { PosixHostABI } from "@tint/abi/host";
import {
  darwinAArch64Target,
  type AArch64Target,
  type NativeTarget,
} from "@tint/platform/target";
import {
  emitModule as emitX64,
  type X64Module,
  type X64SignpostSite,
} from "@tint/codegen/x86_64/scalar";
import type { PosixHostFacts } from "@tint/abi/host";
import { createSourceTextView } from "@tint/source/text";
import {
  bindingIdentifiers,
  parseModule,
  visitModule,
  syntaxHash,
  type Span as SyntaxSpan,
} from "@tint/typescript/syntax";
import {
  createKeyIndex,
  type KeyIndex,
} from "@tint/foundation/collections/key-index";
import {
  optimizeModuleVersion,
  pruneClosedModule,
  type ClosedPruning,
  pruneModuleReferences,
  lowerReferenceLists,
  referenceListWorkBudget,
  traceModuleReferences,
  unboundedWork,
  type ReferenceListRuntime,
  type ReferenceListAlias,
  type FunctionCohortExecutor,
  type ModuleVersion,
  type OptimizationObserver,
  type OptimizationRemark,
  type PassEvent,
  type PassStatistics,
} from "@tint/ir/optimization";
import {
  bindHostOperations,
  bindForeignCalls,
  dynamicForeignCall,
  dynamicScalarCall,
  type ForeignOperand,
  type ForeignBinding,
  bindWeakOperations,
  type WeakOperation,
  type WeakBinding,
  type HostOperation,
  type HostBinding,
  type ModuleIR,
  type ScalarType,
  type FunctionIR,
  type Span,
  functionHeader,
} from "@tint/ir/scalar";
import {
  createEmissionStore,
  emissionStorage,
  type BuildStorage,
} from "../spill-files.ts";
import type { FunctionStore } from "@tint/ir/storage";
import {
  addFixedFfiPlans,
  ffiMemoryModule,
  fixedFfiCallArities,
  fixedFfiCallEntry,
  mixedFfiCallEntry,
  recognizeStaticFfi,
  makeStaticFfiModule,
  staticFfiEntry,
  staticFfiModule,
  staticFfiNumberEntry,
  hasStaticFfiBytesEntry,
  hasStaticFfiNumberEntry,
  staticFfiBytesEntry,
} from "./foreign/static-ffi.ts";
import {
  bindModule,
  type Binding as BoundBinding,
  type FunctionBinding,
} from "@tint/typescript/binding";
import {
  checkClosureModule,
  withRealmGlobals,
  type CheckedClosures,
  type ClosureFallback,
} from "@tint/typescript/checker";
import {
  closeGeneralPartition,
  type BoundaryRecord,
  type TypedBoundaryModule,
} from "./general-partition.ts";
import {
  lowerTypedAsyncModule,
  moduleHasAsyncFunction,
} from "./async-lowering.ts";
import {
  linkModules,
  locateSource,
  locateSourceRange,
  specializeModule,
  prepareModuleInstance,
  prepareModuleInvocation,
  prepareNativeGlobals,
  type NativeConstructor,
  type ModuleInstanceExport,
  type ModuleInstanceFallback,
  type LinkFallback,
  type LinkedExport,
  type SourceRange,
  type SpecializationCapability,
  type TopLevelModuleEntry,
} from "@tint/ts-native/modules";
import {
  appendSourceModules,
  requestModules,
  type ModuleRequest,
  type SourcePosition,
  type SourceModuleLoader,
  type LoadResult,
  type LoadSourceGraphLoaderResult,
} from "@tint/typescript/modules";
import type { SourceModule } from "@tint/typescript/modules/model";
import {
  prepareObservedCollectionRuntimes,
  type CollectionRuntimeObservation,
  type RuntimeModuleTransform,
  type RuntimeModuleTransformResult,
  type RuntimeSyntaxTransform,
} from "@tint/ts-native/runtime";
import {
  lowerModuleEntries,
  insertDynamicObjectRuntime,
  usesDynamicObjectRuntime,
  usesRealmGlobals,
  usesRealmInstanceof,
  type ModuleEntryOptions,
  type RecordOperation,
  type FunctionAddressBinding,
} from "@tint/ts-native/closure/lowering";
import type { PreparedLoweringExecutor } from "@tint/ts-native/scalar";
import {
  emitModule,
  emitModuleFromStore,
  openPreparedEmission,
  type EmissionBodies,
  type EmissionRange,
  type FragmentPlan,
  type PreparedEmissionStart,
  type CodegenAnalysis,
  type Emission,
  type EmissionOptions,
  type NativeModule,
  type ManagedFunctionEntryBinding,
  type EmissionFormHints,
} from "@tint/codegen/aarch64/scalar";
import type { SpillBackend } from "@tint/ir/storage";
import type {
  ImportDeclaration,
  Module,
  Statement,
} from "@tint/typescript/syntax";
import {
  foreignDeclaration,
  foreignCall,
  foreignRuntimeBindings,
  foreignRuntimeModules,
  foreignViewRegistry,
  selectX64ForeignRuntime,
  type ForeignLibrary,
  type NativeForeignBinding,
  type NativeForeignMemoryBinding,
} from "./foreign/index.ts";
export {
  expandForeignInputs,
  prepareForeignLibrary,
  parseForeignDeclarations,
  expandForeignLibrary,
  foreignDeclarationInput,
  linkedForeignLibrary,
  foreignRuntimeBindings,
  foreignRuntimeModules,
  type ForeignLibrary,
  type NativeForeignBinding,
  type NativeForeignMemoryBinding,
  type ForeignInputs,
  type ForeignInputsResult,
  type ForeignLibraryResult,
  type ForeignStub,
} from "./foreign/index.ts";

/** Bodyless calls authorized by the compiler's native service composition. */
export interface NativeServiceImport {
  readonly module: string;
  readonly name: string;
  /** Omitted for a surface factory: the contract then names the surface's
   * directory as this compilation publishes it, so slots can be reserved
   * before that directory exists. */
  readonly contract?: string;
  /** A managed factory must exactly match this host-owned surface frame. */
  readonly surface?: string;
}
export interface CompileRequest extends ModuleRequest {
  readonly moduleConstructors?: readonly ModuleConstructorBinding[];
  readonly workerEvaluation?: readonly WorkerEvaluation[];
  readonly workerModules?: readonly string[] | undefined;
  readonly storage?: BuildStorage;
  readonly serviceImports?: readonly NativeServiceImport[];
  readonly managedSurfaces?: readonly ManagedSurfaceRequest[];
  /** The target's host policy (NativeTarget.hostABI). Builds pass their
   * target's; direct callers (tests and tools) default to darwin-aarch64. */
  readonly hostABI?: PosixHostABI;
  /** The target implements FEAT_JSCVT (Darwin arm64 targets: all Apple
   * silicon), so codegen may convert to ToInt32 with FJCVTZS. */
  readonly jsConvert?: boolean;
  readonly recordBindings?: readonly NativeRecordBinding[];
  readonly weakBindings?: readonly NativeWeakBinding[];
  /** Executable hosts select whether the runtime processes weak slots. */
  readonly nodeFfiWeakProcessing?: boolean;
  readonly nodeFfiRealmModules?: ReadonlySet<string>;
  readonly nodeFfiFixedArities?: readonly number[];
  /** Require the hosted context's optional linear-allocation state at byte 56. */
  readonly linearAllocation?: boolean;
  readonly generationalBarriers?: boolean;
  /** BuildRequest.trustedExecutableCode: the image's trust boundary for code
   * it publishes and calls at run time. */
  readonly trustedExecutableCode?: boolean;
  /** One-shot executable entry; no external calls may enter another native function. */
  readonly closedProgram?: boolean;
  /** Experimental: authorize bundled SparseList semantics for representation
   * rewriting. Requires closedProgram and a successful private-header proof. */
  readonly denseReferenceLists?: boolean;
  readonly optimization?: "none" | "basic" | "compact";
  readonly debugSymbols?: boolean;
  /** Diagnostics: throw origins call the hosted trace-capture routine, and
   * the result carries the function and line ranges (as with debugSymbols)
   * for the image's stack-trace table. */
  readonly stackTraces?: boolean;
  /** Return function symbols and line ranges (as with debugSymbols) without
   * changing the emitted code. */
  readonly symbols?: boolean;
  /** Record per-IR-operation code ranges (analysis tooling only). */
  readonly operationRanges?: boolean;
  /** Analysis tooling: receives the program's scalar IR before and after
   * optimization (the module emission consumes). */
  readonly onScalarIR?: (
    stage: "lowered" | "optimized",
    module: ModuleIR,
  ) => void;
  /** Diagnostics: observes the program's optimization (pass events and
   * remarks). Observation never changes the emitted program. */
  readonly optimizationObserver?: ProgramOptimizationObserver;
  /** Diagnostics (miscompile bisection): stop the program's optimization
   * after this many reported passes (see ProgramOptimizationObserver). */
  readonly optimizationPassLimit?: number;
  readonly functionCohort?: FunctionCohortExecutor;
  /** Coordinator hook invoked after typed lowering returns, before the
   * optimization observer or first optimizer pass runs. */
  readonly afterLowering?: (() => void) | undefined;
  /** Opt-in worker executor for compact prepared-`lowerFunction` batches. */
  readonly preparedLowering?: PreparedLoweringExecutor | undefined;
  /** Starting branch and address forms for the program's emission. */
  readonly emissionFormHints?: EmissionFormHints;
  /** The emitted code will be placed at a 4 KiB aligned address (hosted
   * images align every module), enabling two-instruction local addresses. */
  readonly pageAlignedCode?: boolean;
  /** Emit with every far-reach form (EmissionOptions.forceFarReach). */
  readonly forceFarReach?: boolean;
  /** Maximum instances in each application/runtime specialization pass. */
  readonly maxSpecializations?: number;
  /** Explicit capabilities for exports of declared trusted runtime modules. */
  readonly hostBindings?: readonly NativeHostBinding[];
  /** Expanded C binding modules (docs/native-ffi.md). Each one the program
   * loads becomes a trusted runtime module whose stubs bind to c-calls. */
  readonly foreignLibraries?: readonly ForeignLibrary[];
  /** Explicit c-call capabilities for exports of declared runtime modules. */
  readonly foreignBindings?: readonly NativeForeignBinding[];
  /** Explicit external-storage primitive capabilities (c-memory). */
  readonly foreignMemoryBindings?: readonly NativeForeignMemoryBinding[];
  readonly entry: string;
  readonly exports: readonly string[];
  /** Optional one-shot export invocation after initialization. */
  readonly start?: string | undefined;
  /** Runtime templates and their dependencies remain outside application module state. */
  readonly runtimes: readonly RuntimeSource[];
  /** General (full JavaScript semantics) lowering for application code the
   * typed pipeline cannot specialize. Without it, such programs fail. */
  readonly generalLowering?: GeneralLowering;
  /** Refuse the general fallback: a typed rejection fails the compilation
   * even when `generalLowering` is present. Builds whose performance depends
   * on staying typed (the compiler self-build, benchmarks) set it, so a
   * construct the typed pipeline rejects cannot silently cost them typed
   * specialization. */
  readonly requireTyped?: boolean;
}
/** An optimization remark with its span resolved to an original source file
 * (UTF-16 offsets in that file; line and column when the module supplies
 * source positions, as for debug line tables). */
export interface LocatedRemark extends OptimizationRemark {
  readonly file?: string;
  readonly line?: number;
  readonly column?: number;
}
/** Observes a program's optimization: every pass event in order (dense
 * reference-list lowering, unreachable-function removal and the optimizer's
 * pipeline) and located remarks. `begin` receives the program before the
 * first pass. */
export interface ProgramOptimizationObserver {
  /** Source names (`module:function`) of generated function names, before
   * `begin`. Derived functions extend a generated name (`$direct` twins,
   * `:sparse` list clones). */
  readonly functionNames?: (names: ReadonlyMap<string, string>) => void;
  readonly begin?: (module: ModuleIR) => void;
  readonly pass?: (event: PassEvent) => void;
  readonly remark?: (remark: LocatedRemark) => void;
  /** When true, `pass` inspects only statistics/budgetExhausted (never
   * intermediate modules), enabling AOT multi-pass function cohorts. */
  readonly statisticsOnly?: boolean;
}
interface GeneralFallback {
  readonly modules: readonly string[];
  readonly reason: string;
  readonly functions?: readonly GeneralFallbackFunction[];
  readonly classes?: readonly GeneralFallbackClass[];
}
export interface SourceLineRange {
  readonly offset: number;
  readonly byteLength: number;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly statement?: boolean | undefined;
}
export interface PublishedManagedSurface {
  readonly name: string;
  readonly digest: string;
  /** The published directory, for compiling separately linked units
   * against this program's surface. */
  readonly directory: SerializedManagedSurfaceDirectory;
  readonly signatures: number;
  readonly records: number;
  readonly runtimeSlots: number;
  readonly runtimeTargets: number;
  readonly runtimeSignatures: number;
}
export interface CompiledX64HostedProgram {
  readonly ok: true;
  readonly native: X64Module;
  readonly lines: readonly SourceLineRange[];
  readonly functionNames: ReadonlyMap<string, string>;
  readonly parameterNames: ReadonlyMap<string, string>;
  readonly serviceIdentities: readonly NativeServiceBinding[];
  readonly managedSurfaces?: readonly PublishedManagedSurface[];
  readonly invocation: number;
  readonly returnType: "number" | "boolean" | "void" | "reference" | "general";
}
export interface CompiledProgram {
  /** Compiler-issued semantic identities in this program's permanent metadata. */
  readonly serviceIdentities?: readonly NativeServiceBinding[];
  readonly managedSurfaces?: readonly PublishedManagedSurface[];
  readonly optimization: readonly PassStatistics[];
  readonly lines: readonly SourceLineRange[];
  /** Debug builds: source variables and inline scopes by function. */
  readonly debugFunctions?: readonly ProgramFunctionDebug[];
  /** Debug builds: every record layout as a heap object type, by record
   * index (the index word before each descriptor). */
  readonly debugRecords?: readonly DebugHeapRecord[];
  readonly symbols: readonly {
    readonly byteLength: number;
    readonly name: string;
    readonly offset: number;
  }[];
  readonly native: NativeModule;
  /** Native function index. Calling it creates an instance and returns its export record. */
  readonly initializer: number;
  readonly entry: number | undefined;
  readonly exports: readonly string[];
  /** Present when application modules were compiled with general semantics
   * because the typed pipeline rejected them (visible fallback). */
  readonly general?: GeneralFallback;
}
export type Compilation =
  | { readonly ok: true; readonly value: CompiledProgram }
  | {
      readonly ok: false;
      readonly error: CompilationError;
    };
function failure(stage: string, message: string, module?: string): Compilation {
  return {
    ok: false,
    error:
      module === undefined ? { stage, message } : { stage, message, module },
  };
}
interface CompilationError {
  readonly stage: string;
  readonly message: string;
  /** The module the failure is attributed to, when known. */
  readonly module?: string;
  readonly location?: {
    readonly module: string;
    readonly start: number;
    readonly end: number;
  };
  readonly diagnostic?: string;
  readonly sourceDiagnostics?: readonly SourceDiagnostic[];
  readonly fallback?: FallbackTrigger;
  readonly preventsFallback?: boolean;
  readonly needsDynamicRealm?: boolean;
  readonly needsBindingRealm?: boolean;
  readonly needsRealmGlobals?: boolean;
  readonly needsGeneralCalls?: boolean;
  readonly nativeProjections?: readonly string[];
  readonly needsBuiltins?: readonly string[] | undefined;
}
/** A compiler-issued identity that foreign code binds by contract. */
interface IdentityPlan {
  readonly shape: ManagedIdentityShape;
  readonly contract: string;
  record: number | undefined;
  function: number | undefined;
}
/** Source names of generated functions, for debug symbols and diagnostics. */
interface FunctionSourceNames {
  /** `module:sourceName` (closures: `module:closure@offset`) by generated name. */
  readonly names: Map<string, string>;
  /** Source binding names by module:start:end of their declaration. */
  readonly variables: Map<string, string>;
  readonly positions: Map<string, SourcePosition>;
}
/** The front-end facts dense reference-list lowering needs. */
interface ReferenceListPlan {
  readonly bindings: readonly ReferenceListRuntime[];
  /** `module:start:end` of each lowered entry's source declaration. */
  readonly origins: readonly (string | undefined)[];
}
/** What optimization and emission need from the front end: the lowered IR
 * and compact source facts. Syntax, binding and checker results stay in the
 * front end's frame and become collectable when it returns (unoptimized
 * hosts keep a frame's dead locals alive until it returns). Later stages
 * replace `ir.module`, so only its current version stays reachable. */
interface TypedProgram {
  readonly workerFunctions?: ReadonlySet<string>;
  readonly ir: ModuleVersion;
  initializer: number;
  invocation: number;
  /** Linker ranges, for locating spans in their source modules. */
  ranges: readonly SourceRange[];
  serviceImports: ManagedFunctionEntryBinding[];
  readonly identityPlans: readonly IdentityPlan[];
  surfaceRecordWitnesses: readonly number[];
  readonly surfacePlans: readonly ManagedSurfaceAOTPlan[];
  readonly surfaceRuntimes: readonly ManagedSurfaceRuntimeExports[];
  /** Present when observers, debug information or symbols need them. */
  readonly sourceNames: FunctionSourceNames | undefined;
  referenceLists: ReferenceListPlan | undefined;
}
interface CompilationFailure {
  readonly ok: false;
  readonly error: CompilationError;
}
function stageFailure(
  stage: string,
  message: string,
  module?: string,
): CompilationFailure {
  return {
    ok: false,
    error:
      module === undefined ? { stage, message } : { stage, message, module },
  };
}
/** What lowering needs from linking, specialization and checking; the
 * linked and intermediate syntax stays in checkTypedProgram's frame. */
interface NodeErrorNames {
  readonly coded: string | undefined;
  readonly type: string | undefined;
  readonly range: string | undefined;
  readonly system: string | undefined;
  readonly info: string | undefined;
}
interface CheckedTypedProgram {
  readonly nodeErrors: NodeErrorNames | undefined;
  readonly checked: CheckedClosures;
  readonly options: ModuleEntryOptions;
  readonly exports: readonly LinkedExport[];
  readonly ranges: readonly SourceRange[];
  readonly runtimeNamespacesByModule: Map<string, string>;
  readonly surfacePlans: readonly ManagedSurfaceAOTPlan[];
  readonly surfaceFunctions: readonly (readonly string[])[];
  readonly surfaceRuntimes: readonly ManagedSurfaceRuntimeExports[];
  readonly initializerName: string;
  readonly entryName: string;
}
/** What specialization and checking need from linking; the linked syntax
 * and its binding stay in linkTypedProgram's frame. */
interface LinkedTypedProgram {
  readonly application: Module;
  readonly exports: readonly LinkedExport[];
  readonly ranges: readonly SourceRange[];
  readonly sourceNames: ReadonlyMap<string, string> | undefined;
  readonly helpers: Map<string, string>;
  readonly runtimeNamespacesByModule: Map<string, string>;
  readonly retainedRuntimeExports: readonly string[];
  readonly retainedRuntimeModules: Set<string>;
  readonly surfacePlans: readonly ManagedSurfaceAOTPlan[];
}
type TypedLinking =
  | { readonly ok: true; readonly value: LinkedTypedProgram }
  | CompilationFailure;
type TypedChecking =
  | { readonly ok: true; readonly value: CheckedTypedProgram }
  | CompilationFailure;
type TypedLowering =
  { readonly ok: true; readonly value: TypedProgram } | CompilationFailure;
/** Pure closed-program compilation. Source loading and executable packaging
 * are host concerns. Application code the typed pipeline rejects compiles
 * with general JavaScript semantics when the request provides a general
 * lowering; the fallback is reported in `general`. */
/** Loaded C binding modules are trusted runtimes (their stubs are bound
 * below); unloaded ones add nothing to the program. */
function withForeignRuntimes(
  request: CompileRequest,
  signedChar: boolean = request.hostABI?.os !== "linux",
  additionalRoots: readonly string[] = [],
): CompileRequest {
  const libraries = request.foreignLibraries ?? [];
  const loader = request.moduleLoader;
  const ids = new Set<string>();
  if (loader !== undefined) {
    for (const id of loader.ids) if (id !== undefined) ids.add(id);
  } else {
    for (const module of request.modules)
      if (module !== undefined) ids.add(module.id);
  }
  let nodeFfi = false,
    nodeBuffer = false,
    nodeUtilTypes = false,
    nodeProcess = false,
    nodeScheduling = false,
    nodePathCwd = false,
    nodeModuleHost = false,
    nodeFsSyscalls = false,
    nodePosixProcess = false,
    nodeSqlite = false,
    nodeCompression = false,
    nodeCryptoStreamHost = false,
    nodeNetHost = false,
    nodeTlsBindings = false;
  const scheduling = foreignRuntimeModules.nodeScheduling;
  const osDarwin = "packages/native-runtime/src/node/os-darwin-host.ts";
  const osLinux = "packages/native-runtime/src/node/os-linux-host.ts";
  let nodeOs: string | undefined = undefined;
  if (
    ids.has(foreignRuntimeModules.nodeFfi) ||
    ids.has(foreignRuntimeModules.nodeBuffer) ||
    ids.has(foreignRuntimeModules.nodeUtilTypes) ||
    ids.has(foreignRuntimeModules.nodeProcess) ||
    ids.has(foreignRuntimeModules.nodeProcessState) ||
    ids.has(foreignRuntimeModules.nodeProcessHost) ||
    ids.has(scheduling) ||
    ids.has(foreignRuntimeModules.nodeModuleHost) ||
    ids.has(foreignRuntimeModules.nodeFsSyscalls) ||
    ids.has(foreignRuntimeModules.nodePosixProcess) ||
    ids.has(foreignRuntimeModules.nodeSqlite) ||
    ids.has(foreignRuntimeModules.nodeCompression) ||
    ids.has(foreignRuntimeModules.nodeCryptoStreamHost) ||
    ids.has(foreignRuntimeModules.nodeNetHost) ||
    ids.has(foreignRuntimeModules.nodeTlsBindings) ||
    ids.has(foreignRuntimeModules.nodePathCwd) ||
    ids.has(osDarwin) ||
    ids.has(osLinux)
  ) {
    // The standalone collector can receive the application's source table
    // too. Authority follows the entry's imports, not source availability.
    const dependencies = new Map<string, ReadonlyMap<string, string>>();
    for (const source of request.modules) {
      if (source === undefined) throw "node source invariant";
      dependencies.set(source.id, source.dependencies);
    }
    const resolve =
      loader?.sourceDependencies ??
      ((id: string): ReadonlyMap<string, string> | undefined =>
        dependencies.get(id));
    const roots: string[] = [request.entry];
    for (const root of additionalRoots)
      if (root !== undefined) roots.push(root);
    const reachable = sourceDependencyClosure(roots, resolve);
    nodeFfi = reachable.includes(foreignRuntimeModules.nodeFfi);
    nodeBuffer = reachable.includes(foreignRuntimeModules.nodeBuffer);
    nodeUtilTypes = reachable.includes(foreignRuntimeModules.nodeUtilTypes);
    nodeProcess =
      reachable.includes(foreignRuntimeModules.nodeProcess) ||
      reachable.includes(foreignRuntimeModules.nodeProcessState) ||
      reachable.includes(foreignRuntimeModules.nodeProcessHost);
    nodeScheduling =
      reachable.includes(scheduling) ||
      (request.generalLowering?.globalPreludes !== undefined &&
        ids.has(scheduling));
    nodePathCwd = reachable.includes(foreignRuntimeModules.nodePathCwd);
    nodeModuleHost = reachable.includes(foreignRuntimeModules.nodeModuleHost);
    nodeFsSyscalls = reachable.includes(foreignRuntimeModules.nodeFsSyscalls);
    nodeSqlite = reachable.includes(foreignRuntimeModules.nodeSqlite);
    nodeNetHost = reachable.includes(foreignRuntimeModules.nodeNetHost);
    nodeTlsBindings = reachable.includes(foreignRuntimeModules.nodeTlsBindings);
    nodeCompression = reachable.includes(foreignRuntimeModules.nodeCompression);
    nodeCryptoStreamHost = reachable.includes(
      foreignRuntimeModules.nodeCryptoStreamHost,
    );
    nodePosixProcess = reachable.includes(
      foreignRuntimeModules.nodePosixProcess,
    );
    if (reachable.includes(osDarwin)) nodeOs = osDarwin;
    else if (reachable.includes(osLinux)) nodeOs = osLinux;
  }
  if (
    libraries.length === 0 &&
    !nodeFfi &&
    !nodeBuffer &&
    !nodeUtilTypes &&
    !nodeProcess &&
    !nodeScheduling &&
    !nodeModuleHost &&
    !nodeFsSyscalls &&
    !nodePosixProcess &&
    !nodeSqlite &&
    !nodeCompression &&
    !nodeCryptoStreamHost &&
    !nodeNetHost &&
    !nodeTlsBindings &&
    nodeOs === undefined &&
    !nodePathCwd
  )
    return request;
  const runtimes: RuntimeSource[] = request.runtimes.slice();
  if (
    nodeModuleHost &&
    !runtimes.some(
      (runtime) => runtime?.module === foreignRuntimeModules.nodeModuleHost,
    )
  )
    runtimes.push({
      module: foreignRuntimeModules.nodeModuleHost,
      namespace: "node-module-host",
      retainedExports: [],
    });
  if (
    nodeFsSyscalls &&
    !runtimes.some(
      (runtime) => runtime?.module === foreignRuntimeModules.nodeFsSyscalls,
    )
  )
    runtimes.push({
      module: foreignRuntimeModules.nodeFsSyscalls,
      namespace: "node-fs-syscalls",
      retainedExports: [],
    });
  if (
    nodePosixProcess &&
    !runtimes.some(
      (runtime) => runtime?.module === foreignRuntimeModules.nodePosixProcess,
    )
  )
    runtimes.push({
      module: foreignRuntimeModules.nodePosixProcess,
      namespace: "node-posix-process",
      retainedExports: [],
    });
  if (
    nodeSqlite &&
    !runtimes.some(
      (runtime) => runtime?.module === foreignRuntimeModules.nodeSqlite,
    )
  )
    runtimes.push({
      module: foreignRuntimeModules.nodeSqlite,
      namespace: "node-sqlite-host",
      retainedExports: [],
    });
  if (
    nodeCompression &&
    !runtimes.some(
      (runtime) => runtime?.module === foreignRuntimeModules.nodeCompression,
    )
  )
    runtimes.push({
      module: foreignRuntimeModules.nodeCompression,
      namespace: "node-compression-host",
      retainedExports: [],
    });
  if (
    nodeCryptoStreamHost &&
    !runtimes.some(
      (runtime) =>
        runtime?.module === foreignRuntimeModules.nodeCryptoStreamHost,
    )
  )
    runtimes.push({
      module: foreignRuntimeModules.nodeCryptoStreamHost,
      namespace: "node-crypto-stream-host",
      retainedExports: [],
    });
  if (
    nodeNetHost &&
    !runtimes.some(
      (runtime) => runtime?.module === foreignRuntimeModules.nodeNetHost,
    )
  )
    runtimes.push({
      module: foreignRuntimeModules.nodeNetHost,
      namespace: "node-net-host",
      retainedExports: [],
    });
  if (
    nodeTlsBindings &&
    !runtimes.some(
      (runtime) => runtime?.module === foreignRuntimeModules.nodeTlsBindings,
    )
  )
    runtimes.push({
      module: foreignRuntimeModules.nodeTlsBindings,
      namespace: "node-tls-bindings",
      retainedExports: [],
    });
  if (nodeOs !== undefined) {
    const host = nodeOs;
    if (!runtimes.some((runtime) => runtime?.module === host))
      runtimes.push({
        module: host,
        namespace: "node-os-host",
        retainedExports: [],
      });
  }
  if (
    nodePathCwd &&
    !runtimes.some(
      (runtime) => runtime?.module === foreignRuntimeModules.nodePathCwd,
    )
  )
    runtimes.push({
      module: foreignRuntimeModules.nodePathCwd,
      namespace: "node-path-cwd",
      retainedExports: [],
    });
  for (const library of libraries) {
    if (library === undefined) throw "foreign library invariant";
    if (
      !ids.has(library.id) ||
      runtimes.some(
        (runtime) => runtime !== undefined && runtime.module === library.id,
      )
    )
      continue;
    // The bound stubs are runtime entries; other declarations (wrappers,
    // Layout constants) initialize with the module.
    const retained: string[] = [];
    for (const stub of library.stubs) {
      if (stub === undefined) throw "foreign stub invariant";
      retained.push(stub.name);
    }
    let namespace = "c." + library.declaration.module.slice(7);
    for (
      let suffix = 2;
      runtimes.some(
        (runtime) => runtime !== undefined && runtime.namespace === namespace,
      );
      suffix++
    )
      namespace =
        "c." + library.declaration.module.slice(7) + "-" + String(suffix);
    runtimes.push({
      module: library.id,
      namespace,
      retainedExports: retained,
    });
  }
  if (
    !nodeFfi &&
    !nodeBuffer &&
    !nodeUtilTypes &&
    !nodeProcess &&
    !nodeScheduling
  )
    return { ...request, runtimes };
  const included = withNodeRuntimes(
    request,
    ids,
    runtimes,
    nodeFfi,
    nodeBuffer,
    nodeUtilTypes,
    nodeProcess,
    nodeScheduling,
  );
  return nodeFfi ? withStaticFfiRuntimes(included, signedChar) : included;
}

function withStaticFfiRuntimes(
  request: CompileRequest,
  signedChar: boolean,
): CompileRequest {
  const loader = request.moduleLoader;
  const direct = (
    dependencies: ReadonlyMap<string, string> | undefined,
  ): boolean => {
    return dependencies?.get("node:ffi") === foreignRuntimeModules.nodeFfi;
  };
  const edges = loader?.sourceDependencies;
  const sources =
    loader !== undefined && edges !== undefined
      ? requestModules(
          request,
          loader.ids.filter((id) => id !== undefined && direct(edges(id))),
        )
      : requestModules(request).filter(
          (source) => source !== undefined && direct(source.dependencies),
        );
  const weakProcessing = request.nodeFfiWeakProcessing !== false;
  const literalPlans = weakProcessing
    ? recognizeStaticFfi(sources, signedChar)
    : [];
  const trusted = new Set(request.runtimes.map((runtime) => runtime?.module));
  const application = generalApplicationModules(
    request,
    requestModules(
      request,
      edges === undefined
        ? undefined
        : sourceDependencyClosure([request.entry], (id) =>
            trusted.has(id) ? undefined : edges(id),
          ),
    ),
  );
  const arities =
    weakProcessing && application.ok
      ? fixedFfiCallArities(application.value)
      : [];
  if (weakProcessing && literalPlans.length === 0 && arities.length === 0)
    return request;
  const plans = addFixedFfiPlans(literalPlans, arities);
  const generated = makeStaticFfiModule(
    plans,
    weakProcessing,
    arities,
    request.hostABI !== undefined,
  );
  function replace(modules: readonly SourceModule[]): SourceModule[] {
    return modules.map((source) =>
      source?.id === generated.id ? generated : source,
    );
  }
  let moduleLoader: SourceModuleLoader | undefined;
  if (loader !== undefined) {
    function wrapFfiLoader(inner: SourceModuleLoader): SourceModuleLoader {
      const innerEdges = inner.sourceDependencies;
      const loadWithRoot = inner.loadWithRoot;
      const loadLoaderWithRoot = inner.loadLoaderWithRoot;
      return {
        ids: inner.ids,
        load: (ids): readonly SourceModule[] => replace(inner.load(ids)),
        ...(innerEdges === undefined ? {} : { sourceDependencies: innerEdges }),
        ...(loadWithRoot === undefined
          ? {}
          : {
              loadWithRoot: (root: string): LoadResult | undefined => {
                const loaded = loadWithRoot(root);
                return loaded?.ok === true
                  ? { ok: true, value: replace(loaded.value) }
                  : loaded;
              },
            }),
        ...(loadLoaderWithRoot === undefined
          ? {}
          : {
              loadLoaderWithRoot: (
                root: string,
              ): LoadSourceGraphLoaderResult | undefined => {
                const loaded = loadLoaderWithRoot(root);
                return loaded?.ok === true
                  ? { ok: true, value: wrapFfiLoader(loaded.value) }
                  : loaded;
              },
            }),
      };
    }
    moduleLoader = wrapFfiLoader(loader);
  }
  const entries: string[] = [];
  const bindings = request.foreignMemoryBindings?.slice() ?? [];
  for (let index = 0; index < plans.length; index++) {
    const plan = plans[index];
    if (plan === undefined) throw "static FFI plan invariant";
    if (!plan.typedOnly) {
      const name = staticFfiEntry(index);
      entries.push(name);
      bindings.push({
        module: staticFfiModule,
        name,
        operation: "call-static-scalar",
        staticSignature: plan.signature,
      });
    }
    if (hasStaticFfiNumberEntry(plan)) {
      const name = staticFfiNumberEntry(index);
      entries.push(name);
      bindings.push({
        module: staticFfiModule,
        name,
        operation: "call-direct-scalar",
        staticSignature: plan.signature,
      });
    }
    if (arities.includes(1) && hasStaticFfiBytesEntry(plan)) {
      const name = staticFfiBytesEntry(index);
      entries.push(name);
      bindings.push({
        module: staticFfiModule,
        name,
        operation: "call-direct-bytes",
        staticSignature: plan.signature,
      });
    }
  }
  const runtime: RuntimeSource = {
    module: staticFfiModule,
    namespace: "node-ffi-static",
    retainedExports: entries,
  };
  const runtimes = request.runtimes.slice();
  runtimes.push(runtime);
  return {
    ...request,
    modules: replace(request.modules),
    moduleLoader,
    runtimes,
    foreignMemoryBindings: bindings,
    nodeFfiFixedArities: arities,
  };
}

/** Resolve the reviewed runtime surfaces only when loaded. Their values pass
 * directly to the shared realm while byte and weak-slot primitives stay private. */
function withNodeRuntimes(
  request: CompileRequest,
  ids: ReadonlySet<string>,
  runtimes: RuntimeSource[],
  nodeFfi: boolean,
  nodeBuffer: boolean,
  nodeUtilTypes: boolean,
  nodeProcess: boolean,
  nodeScheduling: boolean,
): CompileRequest {
  function retain(runtime: RuntimeSource): void {
    if (!runtimes.some((existing) => existing?.module === runtime.module))
      runtimes.push(runtime);
  }
  const hostBindings = (request.hostBindings ?? []).slice();
  if (nodeScheduling)
    retain({
      module: foreignRuntimeModules.nodeScheduling,
      namespace: "node-scheduling",
      retainedExports: [],
    });
  if (nodeProcess) {
    const processModule = foreignRuntimeModules.processIntrinsics;
    retain({
      module: foreignRuntimeModules.nodeProcessHost,
      namespace: "node-process-host",
      retainedExports: [],
    });
    retain({
      module: processModule,
      namespace: "native-process",
    });
    const clock = "packages/native-runtime/src/intrinsics/clock.ts";
    retain({
      module: clock,
      namespace: "native-clock",
      retainedExports: ["monotonicMilliseconds"],
    });
    const processBindings: readonly NativeHostBinding[] = [
      {
        module: processModule,
        name: "argumentCount",
        operation: "argument-count",
      },
      {
        module: processModule,
        name: "argumentByteLength",
        operation: "argument-length",
      },
      {
        module: processModule,
        name: "copyArgument",
        operation: "argument-copy",
      },
      {
        module: clock,
        name: "monotonicMilliseconds",
        operation: "monotonic-time",
      },
    ];
    for (const binding of processBindings) {
      if (
        !hostBindings.some(
          (entry) =>
            entry?.module === binding.module && entry.name === binding.name,
        )
      )
        hostBindings.push(binding);
    }
  }
  const needsFfiBindings =
    nodeFfi || ids.has(foreignRuntimeModules.nodeFsSyscalls);
  if (!needsFfiBindings && !nodeBuffer && !nodeUtilTypes)
    return { ...request, runtimes, hostBindings };
  if (nodeFfi)
    retain({
      module: foreignRuntimeModules.nodeFfi,
      namespace: "node-ffi",
      retainedExports: [],
    });
  if (nodeBuffer)
    retain({
      module: foreignRuntimeModules.nodeBuffer,
      namespace: "node-buffer",
      retainedExports: [],
    });
  if (nodeUtilTypes)
    retain({
      module: foreignRuntimeModules.nodeUtilTypes,
      namespace: "node-util-types",
      retainedExports: [],
    });
  const recordBindings = (request.recordBindings ?? []).slice();
  // General compilation enrolls these same witnesses when that partition
  // starts. A standalone typed request needs them without a general host.
  if (request.generalLowering === undefined) {
    const objects = "packages/js-runtime/src/objects/index.ts";
    const views = ["viewObjectValue", "viewSymbolValue", "viewBigIntValue"];
    retain({
      module: objects,
      namespace: "node-object-views",
      retainedExports: views,
    });
    for (const name of views) {
      if (name === undefined) throw "node runtime view invariant";
      if (
        !recordBindings.some(
          (binding) => binding?.module === objects && binding.name === name,
        )
      )
        recordBindings.push({ module: objects, name, operation: "view" });
    }
  }
  if (!needsFfiBindings)
    return { ...request, runtimes, recordBindings, hostBindings };
  if (nodeFfi) {
    const unaryView = "viewUnaryNumberClosure";
    retain({
      module: nativeValueViewsModule,
      namespace: "native-value-views",
      retainedExports: [unaryView],
    });
    if (
      !recordBindings.some(
        (binding) =>
          binding?.module === nativeValueViewsModule &&
          binding.name === unaryView,
      )
    )
      recordBindings.push({
        module: nativeValueViewsModule,
        name: unaryView,
        operation: "view",
      });
    const finalizerView = "viewWeakRegistryOwner";
    if (!recordBindings.some((binding) => binding?.name === finalizerView)) {
      const values = "packages/js-runtime/src/objects/values.ts";
      retain({
        module: values,
        namespace: "node-ffi-finalization",
        retainedExports: [finalizerView],
      });
      recordBindings.push({
        module: values,
        name: finalizerView,
        operation: "view",
      });
    }
  }

  const ffi = foreignRuntimeBindings(ids);
  for (const runtime of ffi.runtimes) {
    if (runtime === undefined) throw "node FFI runtime invariant";
    retain(runtime);
  }
  for (const binding of ffi.hostBindings) {
    if (binding === undefined) throw "node FFI host binding invariant";
    if (
      !hostBindings.some(
        (entry) =>
          entry?.module === binding.module && entry.name === binding.name,
      )
    )
      hostBindings.push({
        module: binding.module,
        name: binding.name,
        operation: binding.operation,
      });
  }
  const foreignMemoryBindings = (request.foreignMemoryBindings ?? []).slice();
  for (const binding of ffi.memoryBindings) {
    if (binding === undefined) throw "node FFI memory binding invariant";
    if (
      !foreignMemoryBindings.some(
        (entry) =>
          entry?.module === binding.module && entry.name === binding.name,
      )
    )
      foreignMemoryBindings.push(binding);
  }
  const weakBindings = (request.weakBindings ?? []).slice();
  for (const binding of ffi.weakBindings) {
    if (binding === undefined) throw "node FFI weak binding invariant";
    if (
      !weakBindings.some(
        (entry) =>
          entry?.module === binding.module && entry.name === binding.name,
      )
    )
      weakBindings.push({
        module: binding.module,
        name: binding.name,
        operation: binding.operation,
      });
  }
  return {
    ...request,
    runtimes,
    recordBindings,
    hostBindings,
    foreignMemoryBindings,
    weakBindings,
  };
}
function withTypedNodeFfiRealm(request: CompileRequest): CompileRequest {
  if (!request.runtimes.some((runtime) => runtime?.namespace === "node-ffi"))
    return request;
  const values = "packages/js-runtime/src/objects/values.ts";
  const objects = "packages/js-runtime/src/objects/index.ts";
  const views = ["viewObjectValue", "viewSymbolValue", "viewBigIntValue"];
  const arities = request.nodeFfiFixedArities ?? [];
  const runtimes: RuntimeSource[] = request.runtimes.map((runtime) => {
    if (runtime?.module === staticFfiModule && arities.length !== 0) {
      const retained: string[] = runtime.retainedExports?.slice() ?? [];
      for (const arity of arities) {
        if (arity === undefined) throw "fixed FFI arity invariant";
        retained.push(fixedFfiCallEntry(arity));
        if (arity !== 0) retained.push(mixedFfiCallEntry(arity));
      }
      return {
        ...runtime,
        retainedExports: retained,
      };
    }
    if (runtime?.module !== values) return runtime;
    return {
      module: values,
      namespace: "general-object-views",
      retainedExports: [
        "viewWeakRegistryOwner",
        "viewTypeofObject",
        "generalValueTypeof",
        "callGeneralValue",
        "constructGeneralValue",
      ],
    };
  });
  if (!runtimes.some((runtime) => runtime?.module === objects))
    runtimes.push({
      module: objects,
      namespace: "node-object-views",
      retainedExports: views,
    });
  const recordBindings = request.recordBindings?.slice() ?? [];
  if (arities.length !== 0) {
    const witness = "viewTypedFfiCall";
    runtimes.push({
      module: ffiMemoryModule,
      namespace: "node-ffi-memory",
      retainedExports: [witness],
    });
    recordBindings.push({
      module: ffiMemoryModule,
      name: witness,
      operation: "view",
    });
  }
  for (const name of views) {
    if (name === undefined) throw "node runtime view invariant";
    if (
      !recordBindings.some(
        (binding) => binding?.module === objects && binding.name === name,
      )
    )
      recordBindings.push({ module: objects, name, operation: "view" });
  }
  recordBindings.push({
    module: values,
    name: "viewTypeofObject",
    operation: "view",
  });
  const dependencies = new Map<string, ReadonlyMap<string, string>>();
  for (const source of request.modules) {
    if (source === undefined) throw "node FFI source invariant";
    dependencies.set(source.id, source.dependencies);
  }
  const resolve =
    request.moduleLoader?.sourceDependencies ??
    ((id: string): ReadonlyMap<string, string> | undefined =>
      dependencies.get(id));
  const application = new Set<string>();
  for (const id of sourceDependencyClosure([request.entry], resolve))
    if (id !== undefined) application.add(id);
  const runtimeModules = sourceDependencyClosure(
    runtimes.map((source) => source.module),
    resolve,
  );
  for (const id of runtimeModules) if (id !== undefined) application.delete(id);
  return {
    ...request,
    runtimes,
    recordBindings,
    nodeFfiRealmModules: application,
  };
}
export type NativeBackendSelection =
  | { readonly ok: true; readonly target: AArch64Target }
  | { readonly ok: false; readonly error: CompilationError };

/** Select the backend before preparing inputs that need its ABI. */
export function selectNativeBackend(
  target: NativeTarget,
): NativeBackendSelection {
  if (target.arch === "aarch64") return { ok: true, target };
  return {
    ok: false,
    error: {
      stage: "emit",
      message: target.name + ": standalone native compilation requires slice 7",
    },
  };
}

/** Owned preparation inputs for an asynchronous AArch64 fragment emission. */
export interface PreparedEmissionPlan {
  readonly planRanges: (module: ModuleIR) => readonly EmissionRange[];
  readonly packets?: SpillBackend | undefined;
  readonly afterLowering?: (() => void) | undefined;
  readonly afterPreparation?: (() => void) | undefined;
  readonly functionCohort?: FunctionCohortExecutor | undefined;
  readonly preparedLowering?: PreparedLoweringExecutor | undefined;
}

/** An opened AArch64 program emission whose preparation wire and spill store
 * are owned until `finish` or `abort`. */
export interface OpenedNativeProgramEmission {
  readonly options: EmissionOptions;
  readonly ranges: readonly EmissionRange[];
  readonly rangeWeights: readonly number[];
  readonly start: PreparedEmissionStart;
  readonly emitSerial: () => Emission;
  readonly finish: (emission: Emission) => Compilation;
  readonly abort: () => void;
}

export type OpenedNativeProgramResult =
  | { readonly ok: true; readonly value: OpenedNativeProgramEmission }
  | CompilationFailure;

/** Compile for the selected output target, independently of the host. */
export function compileNativeProgram(
  request: CompileRequest,
  target: NativeTarget = darwinAArch64Target,
): Compilation {
  const backend = selectNativeBackend(target);
  if (!backend.ok) return { ok: false, error: backend.error };
  return compileArm64Program({
    ...request,
    hostABI: backend.target.hostABI,
    jsConvert: backend.target.os === "darwin",
  });
}

/** Prepare a typed AArch64 program up to its immutable fragment wire and
 * return an owned continuation for asynchronous worker dispatch and canonical
 * finalization. */
export function openNativeProgramEmission(
  original: CompileRequest,
  target: NativeTarget,
  plan: PreparedEmissionPlan,
): OpenedNativeProgramResult {
  const backend = selectNativeBackend(target);
  if (!backend.ok) return { ok: false, error: backend.error };
  const validateSource = original.generalLowering?.validateSource;
  if (validateSource !== undefined && original.requireTyped !== true) {
    const diagnostics = validateSource(original.entry);
    const first = diagnostics[0];
    if (first !== undefined)
      return {
        ok: false,
        error: {
          stage: "source",
          diagnostic: first.code,
          module: first.module,
          message:
            first.module +
            ":" +
            String(first.start) +
            ":" +
            String(first.end) +
            ": " +
            first.code +
            ": " +
            first.message,
          sourceDiagnostics: diagnostics,
        },
      };
  }
  const request = withForeignRuntimes({
    ...original,
    hostABI: backend.target.hostABI,
    jsConvert: backend.target.os === "darwin",
    ...(plan.afterLowering === undefined
      ? {}
      : { afterLowering: plan.afterLowering }),
    ...(plan.functionCohort === undefined
      ? {}
      : { functionCohort: plan.functionCohort }),
    ...(plan.preparedLowering === undefined
      ? {}
      : { preparedLowering: plan.preparedLowering }),
  });
  let guests: GeneralFallback | undefined = undefined;
  const typed = compileWithTypedWorkerEntry<OpenedNativeProgramEmission>(
    request,
    (source): OpenedNativeProgramResult => {
      const preparedRequest = withTypedNodeFfiRealm(source);
      const prepared = prepareTypedWithProgramRealm(
        preparedRequest,
        preparedRequest.nodeFfiRealmModules,
      );
      if (!prepared.ok) return prepared;
      return {
        ok: true,
        value: openPreparedProgramEmission(
          prepared.value,
          preparedRequest.storage,
          plan,
        ),
      };
    },
    (fallback: GeneralFallback): void => {
      guests = fallback;
    },
  );
  if (typed.ok) {
    const fallback = guests;
    if (fallback === undefined) return typed;
    const inner = typed.value;
    return {
      ok: true,
      value: {
        ...inner,
        finish: (emission: Emission): Compilation => {
          const done = inner.finish(emission);
          return done.ok
            ? { ok: true, value: { ...done.value, general: fallback } }
            : done;
        },
      },
    };
  }
  const lowering = request.generalLowering;
  if (lowering === undefined || typed.error.preventsFallback === true)
    return typed;
  const general = compileGeneralProgram<OpenedNativeProgramEmission>(
    request,
    lowering,
    typed.error,
    (source, realmTypeofModules): OpenedNativeProgramResult => {
      const prepared = prepareTypedWithProgramRealm(source, realmTypeofModules);
      if (!prepared.ok) return prepared;
      return {
        ok: true,
        value: openPreparedProgramEmission(
          prepared.value,
          source.storage,
          plan,
        ),
      };
    },
  );
  if (!general.ok) return general;
  const inner = general.value;
  const generalFallback = general.fallback;
  return {
    ok: true,
    value: {
      ...inner,
      finish: (emission: Emission): Compilation => {
        const done = inner.finish(emission);
        return done.ok
          ? { ok: true, value: { ...done.value, general: generalFallback } }
          : done;
      },
    },
  };
}

/** The dynamic-object runtime's companion capability: a buffer's detachment
 * detaches the native typed arrays the program realm projected over it. */
function addNativeArrayDetach(
  runtimes: RuntimeSource[],
  hostBindings: NativeHostBinding[],
): void {
  const name = "detachNativeArray";
  if (!runtimes.some((source) => source?.module === nativeArrayDetachModule))
    runtimes.push({
      module: nativeArrayDetachModule,
      namespace: "native-array-detach",
      retainedExports: [name],
    });
  if (
    !hostBindings.some(
      (binding) =>
        binding?.module === nativeArrayDetachModule && binding.name === name,
    )
  )
    hostBindings.push({
      module: nativeArrayDetachModule,
      name,
      operation: "native-array-detach",
    });
}

function withoutDynamicObjectRuntime(request: CompileRequest): {
  readonly explicit: RuntimeSource | undefined;
  readonly without: CompileRequest;
} {
  const explicit = request.runtimes.find(
    (source) => source?.namespace === "dynamic-object",
  );
  const without =
    explicit === undefined
      ? request
      : {
          ...request,
          runtimes: request.runtimes.filter((source) => source !== explicit),
        };
  return { explicit, without };
}

function expandDynamicObjectRealm(
  request: CompileRequest,
  without: CompileRequest,
  explicit: RuntimeSource | undefined,
  error: CompilationFailure["error"],
  realmTypeofModules?: ReadonlySet<string>,
):
  | {
      readonly ok: true;
      readonly request: CompileRequest;
      readonly realmModules: ReadonlySet<string> | undefined;
    }
  | { readonly ok: false; readonly failure: CompilationFailure } {
  const projections = error.nativeProjections ?? [];
  const callableViews = projections.includes("projectUnaryNumber");
  const generalCalls = error.needsGeneralCalls === true;
  const needGeneralViews = callableViews || generalCalls;
  const realmGlobals = error.needsRealmGlobals === true;
  const runtime =
    error.needsBindingRealm === true ||
    projections.length !== 0 ||
    realmGlobals ||
    explicit === undefined
      ? dynamicObjectRuntimeSource(
          error.needsBindingRealm,
          projections,
          realmGlobals,
        )
      : explicit;
  const module = runtime.module;
  const loader = request.moduleLoader;
  let expandedRequest = request;
  if (loader === undefined) {
    if (!request.modules.some((source) => source?.id === module))
      return { ok: false, failure: { ok: false, error } };
  } else if (!loader.ids.includes(module)) {
    const loadLoaderWithRoot = loader.loadLoaderWithRoot;
    if (loadLoaderWithRoot !== undefined) {
      const extended = loadLoaderWithRoot(module);
      if (extended === undefined)
        return { ok: false, failure: { ok: false, error } };
      if (!extended.ok)
        return {
          ok: false,
          failure: stageFailure(
            extended.error.stage,
            extended.error.message,
            extended.error.module,
          ),
        };
      expandedRequest = {
        ...request,
        modules: [],
        moduleLoader: extended.value,
      };
    } else {
      const loadWithRoot = loader.loadWithRoot;
      const expanded =
        loadWithRoot === undefined ? undefined : loadWithRoot(module);
      if (expanded === undefined)
        return { ok: false, failure: { ok: false, error } };
      if (!expanded.ok)
        return {
          ok: false,
          failure: stageFailure(
            expanded.error.stage,
            expanded.error.message,
            expanded.error.module,
          ),
        };
      expandedRequest = expandRequestModules(
        request,
        expanded.value,
        loadWithRoot,
      );
    }
  }
  const objects = "packages/js-runtime/src/objects/index.ts";
  const names: string[] = [
    "viewObjectValue",
    "viewSymbolValue",
    "viewBigIntValue",
  ];
  const runtimes = without.runtimes.filter(
    (source) => source?.namespace !== "dynamic-object",
  );
  runtimes.push(runtime);
  const hostBindings = (request.hostBindings ?? []).slice();
  addNativeArrayDetach(runtimes, hostBindings);
  const weakBindings = (request.weakBindings ?? []).slice();
  const bindings = (request.recordBindings ?? []).slice();
  const retained = names.slice();
  let realmModules = realmTypeofModules;
  if (needGeneralViews && request.nodeFfiRealmModules === undefined) {
    names.push("viewTypeofObject");
    retained.push(
      "viewTypeofObject",
      "generalValueTypeof",
      "callGeneralValue",
      "constructGeneralValue",
    );
    if (realmModules === undefined) {
      const dependencies = new Map<string, ReadonlyMap<string, string>>();
      for (const source of expandedRequest.modules) {
        if (source === undefined) throw "realm view source invariant";
        dependencies.set(source.id, source.dependencies);
      }
      const resolve =
        loader?.sourceDependencies ??
        ((id: string): ReadonlyMap<string, string> | undefined =>
          dependencies.get(id));
      const application = new Set<string>();
      for (const id of sourceDependencyClosure([request.entry], resolve))
        if (id !== undefined) application.add(id);
      const runtimeModules = sourceDependencyClosure(
        runtimes.map((source) => source.module),
        resolve,
      );
      for (const id of runtimeModules)
        if (id !== undefined) application.delete(id);
      realmModules = application;
    }
  }
  if (projections.length !== 0) {
    const witnesses: string[] = [];
    if (callableViews) witnesses.push("viewUnaryNumberClosure");
    if (projections.includes("projectNumberList"))
      witnesses.push("viewNumberList");
    const existing = runtimes.findIndex(
      (source) => source?.module === nativeValueViewsModule,
    );
    if (existing < 0)
      runtimes.push({
        module: nativeValueViewsModule,
        namespace: "native-value-views",
        retainedExports: witnesses,
      });
    for (const name of witnesses) {
      if (name === undefined) throw "native view witness invariant";
      if (
        !bindings.some(
          (binding) =>
            binding?.module === nativeValueViewsModule && binding.name === name,
        )
      )
        bindings.push({
          module: nativeValueViewsModule,
          name,
          operation: "view",
        });
    }
    if (!runtimes.some((source) => source?.module === nativeWeakModule))
      runtimes.push({
        module: nativeWeakModule,
        namespace: "native-view-weak",
      });
    const operations: readonly NativeWeakBinding[] = [
      { module: nativeWeakModule, name: "createWeakSlot", operation: "new" },
      { module: nativeWeakModule, name: "weakSlotKey", operation: "key" },
      { module: nativeWeakModule, name: "weakSlotValue", operation: "value" },
      {
        module: nativeWeakModule,
        name: "setWeakSlotValue",
        operation: "set-value",
      },
      { module: nativeWeakModule, name: "clearWeakSlot", operation: "clear" },
    ];
    for (const operation of operations) {
      if (operation === undefined) throw "native weak operation invariant";
      if (
        !weakBindings.some(
          (binding) =>
            binding?.module === operation.module &&
            binding.name === operation.name,
        )
      )
        weakBindings.push(operation);
    }
  }
  const hasGeneralViews = runtimes.some(
    (source) => source?.namespace === "general-object-views",
  );
  const existingObjectsIndex = runtimes.findIndex(
    (source) => source?.module === objects,
  );
  if (existingObjectsIndex < 0)
    runtimes.push({
      module: objects,
      namespace:
        needGeneralViews && !hasGeneralViews
          ? "general-object-views"
          : "dynamic-object-views",
      retainedExports: retained,
    });
  else if (needGeneralViews && !hasGeneralViews) {
    const existing = runtimes[existingObjectsIndex];
    if (existing !== undefined) {
      const merged = existing.retainedExports?.slice() ?? [];
      for (const name of retained)
        if (name !== undefined && !merged.includes(name)) merged.push(name);
      runtimes[existingObjectsIndex] = {
        module: objects,
        namespace: "general-object-views",
        retainedExports: merged,
      };
    }
  }
  for (const name of names) {
    if (name === undefined) throw "dynamic realm binding invariant";
    if (
      !bindings.some(
        (binding) => binding?.module === objects && binding.name === name,
      )
    )
      bindings.push({ module: objects, name, operation: "view" });
  }
  return {
    ok: true,
    request: {
      ...expandedRequest,
      runtimes,
      hostBindings,
      recordBindings: bindings,
      weakBindings,
    },
    realmModules,
  };
}

function missingBuiltinRuntimes(
  checked: CheckedClosures,
  helpers: ReadonlyMap<string, string>,
): readonly string[] {
  let needMath = false;
  let needNumberFormat = false;
  let needDataView = false;
  let needStringBuiltins = false;
  let needCasing = false;
  let needNormalization = false;
  let needDateUtc = false;
  checked.intrinsics.forEach((intrinsic, _expression) => {
    switch (intrinsic) {
      case "math-pow":
      case "math-exp":
      case "math-expm1":
      case "math-log":
      case "math-log2":
      case "math-log10":
      case "math-log1p":
      case "math-cbrt":
      case "math-sin":
      case "math-cos":
      case "math-tan":
      case "math-asin":
      case "math-acos":
      case "math-atan":
      case "math-atan2":
      case "math-sinh":
      case "math-cosh":
      case "math-tanh":
      case "math-asinh":
      case "math-acosh":
      case "math-atanh":
      case "math-hypot":
        needMath = true;
        break;
      case "data-view-new":
      case "data-view-buffer":
      case "data-view-byte-offset":
      case "data-view-byte-length":
      case "data-view-instanceof":
      case "data-view-get-int8":
      case "data-view-get-uint8":
      case "data-view-get-int16":
      case "data-view-get-uint16":
      case "data-view-get-int32":
      case "data-view-get-uint32":
      case "data-view-get-float16":
      case "data-view-get-float32":
      case "data-view-get-float64":
      case "data-view-get-bigint64":
      case "data-view-get-biguint64":
      case "data-view-set-int8":
      case "data-view-set-uint8":
      case "data-view-set-int16":
      case "data-view-set-uint16":
      case "data-view-set-int32":
      case "data-view-set-uint32":
      case "data-view-set-float16":
      case "data-view-set-float32":
      case "data-view-set-float64":
      case "data-view-set-bigint64":
      case "data-view-set-biguint64":
        needDataView = true;
        break;
      case "string-replace":
      case "string-replace-all":
        needStringBuiltins = true;
        break;
      case "string-to-lower":
      case "string-to-upper":
        needCasing = true;
        break;
      case "string-normalize":
        needNormalization = true;
        break;
      case "number-to-fixed":
      case "number-to-exponential":
      case "number-to-precision":
      case "number-to-string-radix":
        needNumberFormat = true;
        break;
      case "date-utc":
        needDateUtc = true;
        break;
    }
  });
  const missing: string[] = [];
  if (needMath && !helpers.has("math:mathPow")) missing.push("math");
  if (needNumberFormat && !helpers.has("number-format:formatNumberFixed"))
    missing.push("number-format");
  if (needDataView && !helpers.has("data-view:dataViewCreate"))
    missing.push("data-view");
  if (needStringBuiltins && !helpers.has("string-builtins:stringReplace"))
    missing.push("string-builtins");
  if (needCasing && !helpers.has("unicode-casing:unicodeLowercase"))
    missing.push("unicode-casing");
  if (
    needNormalization &&
    !helpers.has("unicode-normalization:normalizeString")
  )
    missing.push("unicode-normalization");
  if (needDateUtc && !helpers.has("date-utc:dateUtc")) missing.push("date-utc");
  return missing;
}

function mergeExpandedModules(
  existing: readonly SourceModule[],
  added: readonly SourceModule[],
): readonly SourceModule[] {
  if (existing.length === 0) return added;
  const merged: SourceModule[] = [];
  const seen = new Set<string>();
  for (const source of existing) {
    if (source === undefined) continue;
    seen.add(source.id);
    merged.push(source);
  }
  for (const source of added) {
    if (source === undefined || seen.has(source.id)) continue;
    seen.add(source.id);
    merged.push(source);
  }
  return merged;
}

function expandRequestModules(
  request: CompileRequest,
  expandedModules: readonly SourceModule[],
  baseLoadWithRoot: ((root: string) => LoadResult | undefined) | undefined,
): CompileRequest {
  const modules =
    request.modules.length === 0
      ? expandedModules
      : mergeExpandedModules(request.modules, expandedModules);
  let nextLoader: CompileRequest["moduleLoader"] = undefined;
  if (baseLoadWithRoot !== undefined) {
    const loadRoot = baseLoadWithRoot;
    const ids: string[] = [];
    for (const source of modules) {
      if (source !== undefined) ids.push(source.id);
    }
    nextLoader = {
      ids,
      load: (selected) => {
        if (selected === undefined) return modules;
        const result: SourceModule[] = [];
        for (const source of modules) {
          if (source !== undefined && selected.includes(source.id))
            result.push(source);
        }
        return result;
      },
      loadWithRoot: (root) => {
        const more = loadRoot(root);
        if (more === undefined || !more.ok) return more;
        return {
          ok: true,
          value: mergeExpandedModules(modules, more.value),
        };
      },
    };
  }
  return {
    ...request,
    modules,
    moduleLoader: nextLoader,
  };
}

function expandOptionalRuntimes(
  request: CompileRequest,
  current: CompileRequest,
  explicit: RuntimeSource | undefined,
  error: CompilationFailure["error"],
  realmTypeofModules?: ReadonlySet<string>,
):
  | {
      readonly ok: true;
      readonly request: CompileRequest;
      readonly realmModules: ReadonlySet<string> | undefined;
    }
  | { readonly ok: false; readonly failure: CompilationFailure } {
  let nextRequest = current;
  let sourceRequest = request;
  const needed = error.needsBuiltins ?? [];
  if (needed.length !== 0) {
    const runtimes = nextRequest.runtimes.slice();
    const initialLoader = nextRequest.moduleLoader;
    let activeLoader: CompileRequest["moduleLoader"] = initialLoader;
    let usedLazyLoader = false;
    let expandedModules: readonly SourceModule[] | undefined = undefined;
    for (const namespace of needed) {
      if (namespace === undefined) throw "optional builtin namespace invariant";
      const runtime = optionalBuiltinRuntimes.find(
        (candidate) => candidate?.namespace === namespace,
      );
      if (runtime === undefined)
        return { ok: false, failure: { ok: false, error } };
      const present =
        expandedModules !== undefined
          ? expandedModules.some((source) => source?.id === runtime.module)
          : activeLoader !== undefined
            ? activeLoader.ids.includes(runtime.module)
            : nextRequest.modules.some(
                (source) => source?.id === runtime.module,
              );
      if (!present) {
        const loadLoaderWithRoot =
          expandedModules === undefined
            ? activeLoader?.loadLoaderWithRoot
            : undefined;
        if (loadLoaderWithRoot !== undefined) {
          const extended = loadLoaderWithRoot(runtime.module);
          if (extended === undefined)
            return { ok: false, failure: { ok: false, error } };
          if (!extended.ok)
            return {
              ok: false,
              failure: stageFailure(
                extended.error.stage,
                extended.error.message,
                extended.error.module,
              ),
            };
          activeLoader = extended.value;
          usedLazyLoader = true;
        } else {
          const loadWithRoot = initialLoader?.loadWithRoot;
          const expanded =
            loadWithRoot === undefined
              ? undefined
              : loadWithRoot(runtime.module);
          if (expanded === undefined)
            return { ok: false, failure: { ok: false, error } };
          if (!expanded.ok)
            return {
              ok: false,
              failure: stageFailure(
                expanded.error.stage,
                expanded.error.message,
                expanded.error.module,
              ),
            };
          expandedModules =
            expandedModules === undefined
              ? expanded.value
              : mergeExpandedModules(expandedModules, expanded.value);
        }
      }
      if (!runtimes.some((existing) => existing?.namespace === namespace))
        runtimes.push(runtime);
    }
    if (usedLazyLoader && expandedModules === undefined) {
      nextRequest = {
        ...nextRequest,
        modules: [],
        moduleLoader: activeLoader,
      };
      sourceRequest = {
        ...sourceRequest,
        modules: [],
        moduleLoader: activeLoader,
      };
    } else if (expandedModules !== undefined) {
      const baseLoadWithRoot = initialLoader?.loadWithRoot;
      nextRequest = expandRequestModules(
        nextRequest,
        expandedModules,
        baseLoadWithRoot,
      );
      sourceRequest = expandRequestModules(
        sourceRequest,
        expandedModules,
        baseLoadWithRoot,
      );
    }
    nextRequest = { ...nextRequest, runtimes };
  }
  if (error.needsDynamicRealm === true)
    return expandDynamicObjectRealm(
      sourceRequest,
      nextRequest,
      explicit,
      error,
      realmTypeofModules,
    );
  return { ok: true, request: nextRequest, realmModules: realmTypeofModules };
}

function prepareTypedWithProgramRealm(
  request: CompileRequest,
  realmTypeofModules?: ReadonlySet<string>,
):
  | { readonly ok: true; readonly value: PreparedTypedProgram }
  | CompilationFailure {
  const { explicit, without } = withoutDynamicObjectRuntime(request);
  let active = without;
  let modules = realmTypeofModules;
  let result = prepareTypedProgram(active, modules);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (result.ok) return result;
    const error = result.error;
    const builtins = error.needsBuiltins;
    if (
      error.needsDynamicRealm !== true &&
      (builtins === undefined || builtins.length === 0)
    )
      return result;
    const expanded = expandOptionalRuntimes(
      request,
      active,
      explicit,
      error,
      modules,
    );
    if (!expanded.ok) return expanded.failure;
    active = expanded.request;
    modules = expanded.realmModules;
    result = prepareTypedProgram(active, modules);
  }
  return result;
}

function compileTypedWithProgramRealm(
  request: CompileRequest,
  realmTypeofModules?: ReadonlySet<string>,
): Compilation {
  const prepared = prepareTypedWithProgramRealm(request, realmTypeofModules);
  if (!prepared.ok) return prepared;
  const native = emitProgram(
    prepared.value.program.ir,
    prepared.value.storage,
    prepared.value.emissionOptions,
  );
  return prepared.value.finalize(native);
}

function lowerTypedWithProgramRealm(
  request: CompileRequest,
  realmTypeofModules?: ReadonlySet<string>,
  invokeDirectly: boolean = false,
): TypedLowering {
  const { explicit, without } = withoutDynamicObjectRuntime(request);
  let active = without;
  let modules = realmTypeofModules;
  let result = lowerTypedProgram(active, modules, invokeDirectly);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (result.ok) return result;
    const error = result.error;
    const builtins = error.needsBuiltins;
    if (
      error.needsDynamicRealm !== true &&
      (builtins === undefined || builtins.length === 0)
    )
      return result;
    const expanded = expandOptionalRuntimes(
      request,
      active,
      explicit,
      error,
      modules,
    );
    if (!expanded.ok) return expanded.failure;
    active = expanded.request;
    modules = expanded.realmModules;
    result = lowerTypedProgram(active, modules, invokeDirectly);
  }
  return result;
}
export function compileArm64Program(original: CompileRequest): Compilation {
  const validateSource = original.generalLowering?.validateSource;
  if (validateSource !== undefined && original.requireTyped !== true) {
    const diagnostics = validateSource(original.entry);
    const first = diagnostics[0];
    if (first !== undefined)
      return {
        ok: false,
        error: {
          stage: "source",
          diagnostic: first.code,
          module: first.module,
          message:
            first.module +
            ":" +
            String(first.start) +
            ":" +
            String(first.end) +
            ": " +
            first.code +
            ": " +
            first.message,
          sourceDiagnostics: diagnostics,
        },
      };
  }
  const request = withForeignRuntimes(original);
  // Worker entries that keep JavaScript semantics are a general fallback.
  let guests: GeneralFallback | undefined = undefined;
  const typed = compileWithTypedWorkerEntry<CompiledProgram>(
    request,
    (source): Compilation => {
      const prepared = withTypedNodeFfiRealm(source);
      return compileTypedWithProgramRealm(
        prepared,
        prepared.nodeFfiRealmModules,
      );
    },
    (fallback: GeneralFallback): void => {
      guests = fallback;
    },
  );
  if (typed.ok) {
    const fallback = guests;
    return fallback === undefined
      ? typed
      : { ok: true, value: { ...typed.value, general: fallback } };
  }
  const lowering = request.generalLowering;
  if (lowering === undefined || typed.error.preventsFallback === true)
    return typed;
  const general = compileGeneralProgram<CompiledProgram>(
    request,
    lowering,
    typed.error,
    (source, realmTypeofModules): Compilation =>
      compileTypedWithProgramRealm(source, realmTypeofModules),
  );
  if (!general.ok) return general;
  return {
    ok: true,
    value: { ...general.value, general: general.fallback },
  };
}

/** A typed worker entry is checked directly. Its Worker entries are tried as
 * typed start functions first, then as host-evaluated guest modules with
 * JavaScript semantics, and only then does the whole program use the general
 * lowering. */
function compileWithTypedWorkerEntry<T>(
  request: CompileRequest,
  compile: (
    request: CompileRequest,
  ) => { readonly ok: true; readonly value: T } | CompilationFailure,
  onGuestFallback?: (fallback: GeneralFallback) => void,
): { readonly ok: true; readonly value: T } | CompilationFailure {
  const lowering = request.generalLowering;
  const prepare = lowering?.prepareTypedWorkers;
  const guests = request.workerModules;
  const start = request.start;
  if (
    lowering === undefined ||
    guests === undefined ||
    prepare === undefined ||
    start === undefined
  ) {
    if (guests === undefined)
      return compileWithTypedEventLoopEntry<T>(
        request,
        compile,
        onGuestFallback,
      );
    return compile(request);
  }
  const available = requestModules(request);
  const application = generalApplicationModules(request, available);
  if (!application.ok) return stageFailure("worker-entry", application.error);
  const typedPreparation = prepare(
    {
      available,
      modules: application.value,
      entry: request.entry,
      start,
      boundaries: [],
      workerEntries: guests,
    },
    true,
  );
  const typedGuests = composeTypedWorkers<T>(
    request,
    compile,
    lowering,
    typedPreparation,
    available,
    guests,
  );
  let declined = !typedPreparation.ok
    ? typedPreparation.error
    : "typed Worker entries were not composed";
  if (typedGuests !== undefined) {
    if (typedGuests.ok) return typedGuests;
    declined = typedGuests.error.message;
  }
  if (request.requireTyped === true)
    return typedGuests ?? stageFailure("worker-entry", declined);
  const guestModules = composeTypedWorkers<T>(
    request,
    compile,
    lowering,
    prepare(
      {
        available,
        modules: application.value,
        entry: request.entry,
        start,
        boundaries: [],
        workerEntries: guests,
      },
      false,
    ),
    available,
    guests,
  );
  if (guestModules?.ok === true) {
    onGuestFallback?.({ modules: guests, reason: declined });
    return guestModules;
  }
  return compile(request);
}
/** A typed program that references Node event-loop globals, event-loop Node
 * built-ins, or Web-global preludes stays on the typed pipeline while a thin
 * host wrapper initializes the reactor event loop, installs core timer globals
 * and any needed lazy preludes, and drains the loop after `start` returns. */
function compileWithTypedEventLoopEntry<T>(
  request: CompileRequest,
  compile: (
    request: CompileRequest,
  ) => { readonly ok: true; readonly value: T } | CompilationFailure,
  onPreludeFallback?: (fallback: GeneralFallback) => void,
): { readonly ok: true; readonly value: T } | CompilationFailure {
  const lowering = request.generalLowering;
  const prepare = lowering?.prepareTypedEventLoop;
  const start = request.start;
  if (lowering === undefined || prepare === undefined) return compile(request);
  const baseAvailable = requestModules(request);
  const baseById = new Map<string, SourceModule>();
  for (const module of baseAvailable)
    if (module !== undefined) baseById.set(module.id, module);
  const appIds = sourceDependencyClosure(
    [request.entry],
    (id: string): ReadonlyMap<string, string> | undefined =>
      baseById.get(id)?.dependencies,
  );
  const appModules: SourceModule[] = [];
  for (const id of appIds) {
    const module = baseById.get(id);
    if (module !== undefined) appModules.push(module);
  }
  let needsEventLoop = false;
  for (const module of appModules) {
    if (module === undefined) continue;
    if (
      usesScopedGlobals(module, eventLoopGlobals) ||
      moduleHasAsyncFunction(module.module)
    ) {
      needsEventLoop = true;
      break;
    }
    for (const [specifier, dependency] of module.dependencies) {
      if (
        eventLoopNodeBuiltinForDependency(specifier, dependency) !== undefined
      ) {
        needsEventLoop = true;
        break;
      }
    }
    if (needsEventLoop) break;
  }
  if (!needsEventLoop) return compile(request);
  const preludes = lowering.globalPreludes ?? [];
  const neededPreludeRoots: string[] = [];
  for (const prelude of preludes) {
    if (
      prelude !== undefined &&
      appModules.some(
        (module) => module !== undefined && prelude.neededBy(module),
      )
    )
      neededPreludeRoots.push(prelude.module);
  }
  for (const root of neededPreludeRoots)
    if (appModules.some((module) => module?.id === root))
      return compile(request);
  let targetRequest = request;
  let available = baseAvailable;
  let preludeModules: readonly SourceModule[] = [];
  let preludeBoundaries: readonly TypedBoundaryModule[] = [];
  let preludeRecords: readonly BoundaryRecord[] | undefined;
  if (neededPreludeRoots.length > 0) {
    const loader = request.moduleLoader;
    const sourceDependencies = loader?.sourceDependencies;
    const preloadRoots: string[] = [request.entry];
    for (const root of neededPreludeRoots)
      if (root !== undefined) preloadRoots.push(root);
    for (const prelude of preludes) {
      if (
        prelude !== undefined &&
        !preloadRoots.includes(prelude.module) &&
        !prelude.module.includes("web-network")
      )
        preloadRoots.push(prelude.module);
    }
    const replayIds =
      sourceDependencies === undefined
        ? undefined
        : sourceDependencyClosure(preloadRoots, sourceDependencies);
    available = requestModules(request, replayIds);
    const initialTarget = withForeignRuntimes(
      request,
      undefined,
      neededPreludeRoots,
    );
    const preludeApp = generalApplicationModules(initialTarget, available);
    if (!preludeApp.ok) return compile(request);
    const activePreludeRoots: string[] = [];
    for (const prelude of preludes)
      if (
        prelude !== undefined &&
        preludeApp.value.some((module) => module?.id === prelude.module)
      )
        activePreludeRoots.push(prelude.module);
    targetRequest = withForeignRuntimes(request, undefined, activePreludeRoots);
    const byId = new Map<string, SourceModule>();
    for (const module of available)
      if (module !== undefined) byId.set(module.id, module);
    const preludeReachable = new Set<string>();
    for (const id of sourceDependencyClosure(
      activePreludeRoots,
      (id: string): ReadonlyMap<string, string> | undefined =>
        byId.get(id)?.dependencies,
    ))
      if (id !== undefined) preludeReachable.add(id);
    const preludeCandidates = preludeApp.value.filter(
      (module) =>
        module !== undefined &&
        preludeReachable.has(module.id) &&
        module.id !== request.entry,
    );
    const preludeSeed = new Set<string>();
    for (const id of activePreludeRoots)
      if (id !== undefined) preludeSeed.add(id);
    const partition = closeGeneralPartition(
      preludeCandidates,
      preludeSeed,
      preludeApp.trusted,
      available,
    );
    if (partition.blocked !== undefined) return compile(request);
    preludeModules = partition.general;
    preludeBoundaries = partition.boundaries;
    preludeRecords = partition.records;
  }
  let entryId = request.entry;
  let startName = start;
  if (startName === undefined) {
    let wrapperId = "__tint_typed_entry";
    while (available.some((m) => m?.id === wrapperId)) wrapperId += "$";
    const parsedWrapper = parseModule(
      createSourceTextView(
        'import "./app";\nexport function __tint_entry(): void {}\n',
      ),
    );
    if (!parsedWrapper.ok) return compile(request);
    const wrapperDeps = new Map<string, string>();
    wrapperDeps.set("./app", request.entry);
    const wrapperModule: SourceModule = {
      id: wrapperId,
      module: parsedWrapper.value,
      dependencies: wrapperDeps,
    };
    const nextAvailable = available.slice();
    nextAvailable.push(wrapperModule);
    available = nextAvailable;
    entryId = wrapperId;
    startName = "__tint_entry";
    targetRequest = {
      ...targetRequest,
      start: startName,
      exports: [startName],
    };
  }
  const prepared = prepare({
    available,
    modules: preludeModules,
    entry: entryId,
    start: startName,
    boundaries: preludeBoundaries,
    ...(preludeRecords === undefined ? {} : { records: preludeRecords }),
  });
  const composed = composeTypedWorkers<T>(
    targetRequest,
    compile,
    lowering,
    prepared,
    available,
    undefined,
  );
  if (composed === undefined) return compile(request);
  if (composed.ok) {
    if (preludeModules.length > 0) {
      const ids: string[] = [];
      for (const module of preludeModules)
        if (module !== undefined) ids.push(module.id);
      onPreludeFallback?.({
        modules: ids,
        reason: "lazy Web global prelude",
      });
    }
    return composed;
  }
  return composed;
}
/** Compiles one prepared typed-entry composition; undefined when preparation
 * itself declined. */
function composeTypedWorkers<T>(
  request: CompileRequest,
  compile: (
    request: CompileRequest,
  ) => { readonly ok: true; readonly value: T } | CompilationFailure,
  lowering: GeneralLowering,
  prepared: GeneralProgram,
  available: readonly SourceModule[],
  guests: readonly string[] | undefined,
): { readonly ok: true; readonly value: T } | CompilationFailure | undefined {
  if (!prepared.ok) return undefined;
  const program = prepared.value;
  const replaced = new Set(program.modules.map((source) => source.id));
  const modules: SourceModule[] = [];
  for (const source of available)
    if (source !== undefined && !replaced.has(source.id)) modules.push(source);
  for (const source of program.modules)
    if (source !== undefined) modules.push(source);
  const runtimes = request.runtimes.slice();
  const hostBindings = (request.hostBindings ?? []).slice();
  if (
    program.workerEvaluation !== undefined &&
    !runtimes.some((runtime) => runtime?.namespace === "dynamic-object")
  ) {
    runtimes.push(dynamicObjectRuntimeSource());
    addNativeArrayDetach(runtimes, hostBindings);
  }
  const recordBindings = (request.recordBindings ?? []).slice();
  const weakBindings = (request.weakBindings ?? []).slice();
  const foreignMemoryBindings = (request.foreignMemoryBindings ?? []).slice();
  for (const runtime of [...lowering.runtimes, ...(program.runtimes ?? [])])
    if (runtime !== undefined) mergeRuntimeSource(runtimes, runtime);
  for (const binding of [
    ...lowering.recordBindings,
    ...(program.recordBindings ?? []),
  ])
    if (
      binding !== undefined &&
      !recordBindings.some(
        (existing) =>
          existing.module === binding.module && existing.name === binding.name,
      )
    )
      recordBindings.push(binding);
  for (const binding of program.hostBindings ?? [])
    if (
      binding !== undefined &&
      !hostBindings.some(
        (existing) =>
          existing !== undefined &&
          existing.module === binding.module &&
          existing.name === binding.name,
      )
    )
      hostBindings.push(binding);
  for (const binding of program.weakBindings ?? [])
    if (
      binding !== undefined &&
      !weakBindings.some(
        (existing) =>
          existing !== undefined &&
          existing.module === binding.module &&
          existing.name === binding.name,
      )
    )
      weakBindings.push(binding);
  for (const binding of program.foreignMemoryBindings ?? [])
    if (
      binding !== undefined &&
      !foreignMemoryBindings.some(
        (existing) =>
          existing !== undefined &&
          existing.module === binding.module &&
          existing.name === binding.name,
      )
    )
      foreignMemoryBindings.push(binding);
  const baseLoadWithRoot = request.moduleLoader?.loadWithRoot;
  let composedLoader: CompileRequest["moduleLoader"] = undefined;
  if (baseLoadWithRoot !== undefined) {
    const loadRoot = baseLoadWithRoot;
    const ids: string[] = [];
    for (const source of modules) {
      if (source !== undefined) ids.push(source.id);
    }
    composedLoader = {
      ids,
      load: (selected) => {
        if (selected === undefined) return modules;
        const result: SourceModule[] = [];
        for (const source of modules) {
          if (source !== undefined && selected.includes(source.id))
            result.push(source);
        }
        return result;
      },
      loadWithRoot: (root) => {
        const more = loadRoot(root);
        if (more === undefined || !more.ok) return more;
        const filtered: SourceModule[] = [];
        for (const source of more.value) {
          if (source !== undefined && !replaced.has(source.id))
            filtered.push(source);
        }
        return {
          ok: true,
          value: mergeExpandedModules(modules, filtered),
        };
      },
    };
  }
  return compile({
    ...request,
    modules,
    moduleLoader: composedLoader,
    entry: program.entry,
    ...(program.workerModules !== undefined || guests !== undefined
      ? { workerModules: program.workerModules ?? guests }
      : {}),
    ...(program.moduleConstructors === undefined
      ? {}
      : { moduleConstructors: program.moduleConstructors }),
    ...(program.workerEvaluation === undefined
      ? {}
      : { workerEvaluation: program.workerEvaluation }),
    hostBindings,
    weakBindings,
    foreignMemoryBindings,
    recordBindings,
    runtimes,
  });
}

function mergeRuntimeSource(
  runtimes: RuntimeSource[],
  runtime: RuntimeSource,
): void {
  const index = runtimes.findIndex(
    (existing) => existing !== undefined && existing.module === runtime.module,
  );
  if (index < 0) {
    runtimes.push(runtime);
    return;
  }
  const existing = runtimes[index];
  if (existing === undefined) return;
  const first = existing.retainedExports,
    second = runtime.retainedExports;
  if (first === undefined) return;
  if (second === undefined) {
    runtimes[index] = {
      module: existing.module,
      namespace: existing.namespace,
    };
    return;
  }
  const merged = first.slice();
  for (const name of second)
    if (name !== undefined && !merged.includes(name)) merged.push(name);
  runtimes[index] = { ...existing, retainedExports: merged };
}

type GeneralCompilation<T> =
  | {
      readonly ok: true;
      readonly value: T;
      readonly fallback: GeneralFallback;
    }
  | CompilationFailure;

function synthesizeValidatedTrigger(
  error: CompilationError,
  byId: Map<string, SourceModule>,
  fallbackModule: string,
): FallbackTrigger {
  const phase: FallbackTrigger["phase"] =
    error.stage === "link" ||
    error.stage === "check" ||
    error.stage === "specialize" ||
    error.stage === "runtime" ||
    error.stage === "lower"
      ? error.stage
      : "check";
  const moduleName = error.location?.module ?? error.module ?? fallbackModule;
  const source = byId.get(moduleName)?.module;
  const location = error.location ?? {
    module: moduleName,
    start: source?.start ?? 0,
    end: source?.end ?? 0,
  };
  let ownerKind: "function" | "class" | "module" = "module";
  let ownerStart = source?.start ?? location.start;
  let ownerEnd = source?.end ?? location.end;
  if (source !== undefined) {
    let bestWidth = -1;
    for (const statement of source.statements) {
      if (statement === undefined) continue;
      if (statement.kind !== "function" && statement.kind !== "class") continue;
      if (statement.start <= location.start && statement.end >= location.end) {
        const width = statement.end - statement.start;
        if (bestWidth < 0 || width < bestWidth) {
          bestWidth = width;
          ownerKind = statement.kind;
          ownerStart = statement.start;
          ownerEnd = statement.end;
        }
      }
    }
  }
  return {
    phase,
    code: error.diagnostic ?? "UNSUPPORTED",
    capability: "typed-rejection",
    location,
    owner: {
      kind: ownerKind,
      module: moduleName,
      start: ownerStart,
      end: ownerEnd,
    },
  };
}

function compileGeneralProgram<T>(
  original: CompileRequest,
  lowering: GeneralLowering,
  typedError: CompilationError,
  compile: (
    request: CompileRequest,
    realmTypeofModules: ReadonlySet<string> | undefined,
  ) => { readonly ok: true; readonly value: T } | CompilationFailure,
): GeneralCompilation<T> {
  if (original.requireTyped === true)
    return stageFailure(
      typedError.stage,
      typedError.message + " (typed compilation required)",
      typedError.module,
    );
  if (typedError.preventsFallback === true)
    return { ok: false, error: typedError };
  const validateSource = lowering.validateSource;
  const reason = typedError.stage + ": " + typedError.message;
  const start = original.start;
  if (start === undefined && original.closedProgram !== true)
    return stageFailure(
      typedError.stage,
      typedError.message + " (general fallback requires a start export)",
    );
  const hostStart = start ?? "$tintStart";
  const loader = original.moduleLoader;
  const sourceDependencies = loader?.sourceDependencies;
  const roots = [original.entry];
  for (const id of original.workerModules ?? [])
    if (id !== undefined) roots.push(id);
  const preludes = lowering.globalPreludes ?? [];
  for (const prelude of preludes) roots.push(prelude.module);
  const replayIds =
    sourceDependencies === undefined
      ? undefined
      : sourceDependencyClosure(roots, sourceDependencies);
  const available = requestModules(original, replayIds);
  const candidate = generalApplicationModules(original, available);
  if (!candidate.ok)
    return stageFailure(
      typedError.stage,
      typedError.message + " (general fallback: " + candidate.error + ")",
    );
  const preludeRoots: string[] = [];
  for (const prelude of preludes)
    if (candidate.value.some((module) => module.id === prelude.module))
      preludeRoots.push(prelude.module);
  const request =
    preludeRoots.length === 0
      ? original
      : withForeignRuntimes(original, undefined, preludeRoots);
  const application =
    request === original
      ? candidate
      : generalApplicationModules(request, available);
  if (!application.ok)
    return stageFailure(
      typedError.stage,
      typedError.message + " (general fallback: " + application.error + ")",
    );
  // Module-granular partition: the module a typed failure is attributed to
  // becomes general, with its importers and any typed module whose used
  // exports cannot cross a checked boundary; typed modules keep their
  // type-based compilation. Unattributed failures make the whole
  // application general.
  const seed = new Set<string>();
  const applicationIds = new Set<string>();
  for (const module of application.value) {
    if (module === undefined) continue;
    applicationIds.add(module.id);
    if (preludes.some((prelude) => prelude.module === module.id))
      seed.add(module.id);
    for (const [, dependency] of module.dependencies)
      if (lowering.syntheticModules?.includes(dependency) === true)
        seed.add(module.id);
  }
  const ownerModule = typedError.fallback?.owner.module ?? typedError.module;
  if (
    validateSource !== undefined &&
    ownerModule !== undefined &&
    !applicationIds.has(ownerModule)
  )
    return { ok: false, error: typedError };
  // The general runtime's representation views and retained exports join
  // the request's, without duplicates.
  const recordBindings: NativeRecordBinding[] = [],
    runtimes: RuntimeSource[] = [];
  for (const binding of request.recordBindings ?? [])
    if (binding !== undefined) recordBindings.push(binding);
  for (const binding of lowering.recordBindings)
    if (
      binding !== undefined &&
      !recordBindings.some(
        (existing) =>
          existing !== undefined &&
          existing.module === binding.module &&
          existing.name === binding.name,
      )
    )
      recordBindings.push(binding);
  for (const runtime of request.runtimes)
    if (runtime !== undefined) runtimes.push(runtime);
  for (const runtime of lowering.runtimes)
    if (
      runtime !== undefined &&
      !runtimes.some(
        (existing) =>
          existing !== undefined && existing.module === runtime.module,
      )
    )
      runtimes.push(runtime);
  // Engine dependencies already classify source-level JS through their own
  // helper. Their host-language typeof tests inspect raw representation (for
  // example, distinguishing a native engine abort from a thrown realm function).
  const rawTypeofModules = new Set<string>();
  const byId = new Map<string, SourceModule>();
  for (const module of available)
    if (module !== undefined) byId.set(module.id, module);
  const rawIds = sourceDependencyClosure(
    lowering.runtimeModules,
    sourceDependencies ??
      ((id: string): ReadonlyMap<string, string> | undefined =>
        byId.get(id)?.dependencies),
  );
  for (const id of rawIds) if (id !== undefined) rawTypeofModules.add(id);
  const availableIds =
    sourceDependencies === undefined ? undefined : loader?.ids;
  const realmTypeofModules = new Set<string>();
  if (availableIds === undefined) {
    for (const module of available)
      if (module !== undefined && !rawTypeofModules.has(module.id))
        realmTypeofModules.add(module.id);
  } else {
    for (const id of availableIds)
      if (id !== undefined && !rawTypeofModules.has(id))
        realmTypeofModules.add(id);
  }
  let error = typedError;
  const checkedBoundaries = new Set<string>();
  for (let attempt = 0; attempt <= application.value.length; attempt++) {
    const culprit = error.module;
    if (
      culprit === undefined ||
      !applicationIds.has(culprit) ||
      seed.has(culprit)
    )
      for (const id of applicationIds) seed.add(id);
    else seed.add(culprit);
    let partition = closeGeneralPartition(
      application.value,
      seed,
      application.trusted,
      available,
    );
    // The linker binds every declaration of an imported leaf. A structured
    // implicit-arguments rejection in that leaf will survive partitioning, so
    // close all such edges before replaying the full typed runtime graph.
    if (replayIds !== undefined) {
      for (;;) {
        if (partition.blocked !== undefined) break;
        let grew = false;
        for (const boundary of partition.boundaries) {
          if (boundary === undefined || checkedBoundaries.has(boundary.id))
            continue;
          checkedBoundaries.add(boundary.id);
          if (!applicationIds.has(boundary.id)) continue;
          const source = byId.get(boundary.id);
          if (source === undefined || source.module.imports.length !== 0)
            continue;
          const bound = bindModule(source.module, typedGlobals);
          if (
            !bound.ok &&
            bound.error.fallback?.capability === "arguments-object"
          ) {
            seed.add(boundary.id);
            grew = true;
          }
        }
        if (!grew) break;
        partition = closeGeneralPartition(
          application.value,
          seed,
          application.trusted,
          available,
        );
      }
    }
    if (partition.blocked !== undefined)
      return stageFailure(
        "general",
        "general code uses " +
          partition.blocked.exports +
          " of the trusted module " +
          partition.blocked.module +
          ", whose types cannot cross a checked boundary (typed: " +
          reason +
          ")",
      );
    for (const module of partition.general)
      if (module !== undefined) seed.add(module.id);
    const trigger =
      error.fallback ??
      (validateSource !== undefined
        ? synthesizeValidatedTrigger(error, byId, request.entry)
        : undefined);
    const lowered = lowering.lower({
      modules: partition.general,
      available,
      ...(availableIds === undefined ? {} : { availableIds }),
      entry: request.entry,
      ...(start === undefined ? {} : { start }),
      boundaries: partition.boundaries,
      sourceValidated: validateSource !== undefined,
      ...(trigger === undefined ? {} : { trigger }),
      ...(partition.records === undefined
        ? {}
        : { records: partition.records }),
    });
    if (!lowered.ok)
      return stageFailure(
        "general",
        lowered.error + " (typed: " + reason + ")",
      );
    const generated = lowered.value.modules;
    const modules: SourceModule[] = [];
    const replay =
      replayIds === undefined || loader === undefined
        ? undefined
        : appendSourceModules(loader, generated);
    if (replay === undefined) {
      for (const module of available)
        if (module !== undefined) modules.push(module);
      for (const module of generated)
        if (module !== undefined) modules.push(module);
    }
    const usesRealm = lowered.value.usesRealm !== false;
    const programBindings = usesRealm
        ? recordBindings.slice()
        : (request.recordBindings ?? []).slice(),
      programRuntimes = usesRealm ? runtimes.slice() : request.runtimes.slice(),
      programHostBindings = (request.hostBindings ?? []).slice(),
      programWeakBindings = (request.weakBindings ?? []).slice(),
      programForeignMemoryBindings = (
        request.foreignMemoryBindings ?? []
      ).slice();
    for (const binding of lowered.value.recordBindings ?? [])
      if (
        binding !== undefined &&
        !programBindings.some(
          (existing) =>
            existing !== undefined &&
            existing.module === binding.module &&
            existing.name === binding.name,
        )
      )
        programBindings.push(binding);
    for (const binding of lowered.value.hostBindings ?? [])
      if (
        binding !== undefined &&
        !programHostBindings.some(
          (existing) =>
            existing !== undefined &&
            existing.module === binding.module &&
            existing.name === binding.name,
        )
      )
        programHostBindings.push(binding);
    for (const binding of lowered.value.weakBindings ?? [])
      if (
        binding !== undefined &&
        !programWeakBindings.some(
          (existing) =>
            existing !== undefined &&
            existing.module === binding.module &&
            existing.name === binding.name,
        )
      )
        programWeakBindings.push(binding);
    for (const binding of lowered.value.foreignMemoryBindings ?? [])
      if (
        binding !== undefined &&
        !programForeignMemoryBindings.some(
          (existing) =>
            existing !== undefined &&
            existing.module === binding.module &&
            existing.name === binding.name,
        )
      )
        programForeignMemoryBindings.push(binding);
    for (const runtime of lowered.value.runtimes ?? [])
      if (runtime !== undefined) mergeRuntimeSource(programRuntimes, runtime);
    const compiled = compile(
      {
        ...request,
        recordBindings: programBindings,
        hostBindings: programHostBindings,
        weakBindings: programWeakBindings,
        foreignMemoryBindings: programForeignMemoryBindings,
        runtimes: programRuntimes,
        modules,
        moduleLoader: replay,
        entry: lowered.value.entry,
        start: hostStart,
        exports: [hostStart],
        workerModules: lowered.value.workerModules ?? request.workerModules,
      },
      usesRealm ? realmTypeofModules : undefined,
    );
    const generalIds: string[] = [];
    for (const module of partition.general)
      if (module !== undefined) generalIds.push(module.id);
    if (compiled.ok) {
      const functions = lowered.value.functions;
      const classes = lowered.value.classes;
      const general: GeneralFallback = {
        modules: generalIds,
        reason,
        ...(functions === undefined ? {} : { functions }),
        ...(classes === undefined ? {} : { classes }),
      };
      return {
        ok: true,
        value: compiled.value,
        fallback: general,
      };
    }
    if (compiled.error.preventsFallback === true) return compiled;
    if (validateSource !== undefined) {
      const culprit =
        compiled.error.fallback?.owner.module ?? compiled.error.module;
      if (
        culprit === undefined ||
        !applicationIds.has(culprit) ||
        seed.has(culprit)
      )
        return compiled;
    }
    if (seed.size === applicationIds.size)
      return stageFailure(
        "general " + compiled.error.stage,
        compiled.error.message + " (typed: " + reason + ")",
        compiled.error.module,
      );
    error = compiled.error;
  }
  throw "general partition did not converge";
}

function sourceDependencyClosure(
  roots: readonly string[],
  dependenciesOf: (id: string) => ReadonlyMap<string, string> | undefined,
): readonly string[] {
  const seen = new Set<string>(),
    queue = roots.slice(),
    order: string[] = [];
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index];
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
    const dependencies = dependenciesOf(id);
    if (dependencies === undefined) continue;
    for (const [, dependency] of dependencies) queue.push(dependency);
  }
  return order;
}
/** The modules reachable from the entry that the general lowering may
 * replace, and the trusted runtime and host-bound modules they import. Trusted
 * modules always stay typed: general code reaches them through checked
 * boundaries, and the walk does not enter them. */
function generalApplicationModules(
  request: CompileRequest,
  available: readonly SourceModule[],
):
  | {
      readonly ok: true;
      readonly value: readonly SourceModule[];
      readonly trusted: readonly SourceModule[];
    }
  | { readonly ok: false; readonly error: string } {
  const byId = new Map<string, SourceModule>();
  for (const module of available) {
    if (module === undefined) throw "general module invariant";
    byId.set(module.id, module);
  }
  // Portable pure-TS stdlib modules under packages/foundation/src/ may also be
  // registered in request.runtimes (or carry optional performance hostBindings)
  // for the typed runtime, but general user code can safely lower its own copy
  // of their portable TypeScript source while the typed runtime keeps using the
  // original intrinsic-bound typed modules.
  const isPortableFoundation = (id: string): boolean =>
    id.startsWith("packages/foundation/src/");
  const trusted = new Set<string>();
  for (const runtime of request.runtimes)
    if (runtime !== undefined && !isPortableFoundation(runtime.module))
      trusted.add(runtime.module);
  for (const binding of request.hostBindings ?? [])
    if (binding !== undefined && !isPortableFoundation(binding.module))
      trusted.add(binding.module);
  for (const binding of request.recordBindings ?? [])
    if (binding !== undefined) trusted.add(binding.module);
  for (const binding of request.weakBindings ?? [])
    if (binding !== undefined) trusted.add(binding.module);
  for (const binding of request.foreignBindings ?? [])
    if (binding !== undefined) trusted.add(binding.module);
  for (const binding of request.foreignMemoryBindings ?? [])
    if (binding !== undefined) trusted.add(binding.module);
  for (const service of request.serviceImports ?? [])
    if (service !== undefined) trusted.add(service.module);
  const result: SourceModule[] = [],
    imported: SourceModule[] = [],
    seen = new Set<string>();
  const queue = [request.entry];
  const preludes = request.generalLowering?.globalPreludes ?? [];
  if (request.generalLowering?.syntheticModules !== undefined)
    for (const id of request.workerModules ?? []) queue.push(id);
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index];
    if (id === undefined) throw "general queue invariant";
    if (seen.has(id)) continue;
    seen.add(id);
    if (request.generalLowering?.syntheticModules?.includes(id) === true)
      continue;
    const module = byId.get(id);
    if (module === undefined)
      return { ok: false, error: "missing module " + id };
    if (trusted.has(id)) {
      imported.push(module);
      continue;
    }
    result.push(module);
    for (const prelude of preludes)
      if (!seen.has(prelude.module) && prelude.neededBy(module))
        queue.push(prelude.module);
    for (const declaration of module.module.imports) {
      if (declaration === undefined) throw "general import invariant";
      if (declaration.typeOnly) continue;
      const dependency = module.dependencies.get(declaration.specifier);
      if (dependency !== undefined) queue.push(dependency);
    }
    for (const statement of module.module.statements) {
      if (statement === undefined || statement.kind !== "export") continue;
      const source = statement.declaration.source;
      if (source === undefined || source.typeOnly) continue;
      const dependency = module.dependencies.get(source.specifier);
      if (dependency !== undefined) queue.push(dependency);
    }
    visitModule(module.module, {
      expression: (original) => {
        if (original.kind === "import-call") {
          const specifier = original.specifier;
          if (specifier.kind === "string") {
            const dependency = module.dependencies.get(specifier.value);
            if (dependency !== undefined) queue.push(dependency);
          }
        }
      },
    });
  }
  return { ok: true, value: result, trusted: imported };
}
/** Globals of typed (non-general) programs. */
const baseTypedGlobals: readonly string[] = [
  "undefined",
  "NaN",
  "Infinity",
  "Array",
  "Object",
  "Boolean",
  "String",
  "Number",
  "BigInt",
  "parseInt",
  "parseFloat",
  "Math",
  "JSON",
  "Atomics",
  "Map",
  "Set",
  "Uint8Array",
  "Int8Array",
  "Uint8ClampedArray",
  "Uint16Array",
  "Int16Array",
  "Float16Array",
  "Uint32Array",
  "Int32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
  "ArrayBuffer",
  "SharedArrayBuffer",
  "DataView",
  "TextEncoder",
  "TextDecoder",
  "TypeError",
  "RangeError",
  "Error",
  "console",
];
const typedGlobals: readonly string[] = withRealmGlobals(baseTypedGlobals);
/** Links the program and prepares its globals and managed surfaces. */
function linkTypedProgram(request: CompileRequest): TypedLinking {
  const globals = typedGlobals;
  const modules = requestModules(request).slice();
  let entry = "$tint$compiler-entry";
  while (modules.some((m) => m !== undefined && m.id === entry)) entry += "$";
  const roots = [request.entry];
  for (const surface of request.managedSurfaces ?? []) {
    if (surface === undefined) throw "surface request invariant";
    const selectedModules = [surface.bind.module];
    for (const selection of surface.values) {
      if (selection === undefined) throw "surface selection invariant";
      selectedModules.push(selection.module);
    }
    for (const selection of surface.types) {
      if (selection === undefined) throw "surface type selection invariant";
      selectedModules.push(selection.module);
    }
    for (const id of selectedModules) {
      if (id === undefined) throw "surface module root invariant";
      if (!roots.includes(id)) roots.push(id);
    }
  }
  const runtimeNamespacesByModule = new Map<string, string>(),
    providersByNamespace = new Map<string, string>();
  for (const runtime of request.runtimes) {
    if (runtime === undefined) throw "runtime source invariant";
    if (runtimeNamespacesByModule.has(runtime.module))
      return stageFailure(
        "link",
        "duplicate runtime module: " + runtime.module,
      );
    if (!validRuntimeNamespace(runtime.namespace))
      return stageFailure(
        "link",
        "invalid runtime namespace: " + runtime.namespace,
      );
    if (providersByNamespace.has(runtime.namespace))
      return stageFailure(
        "link",
        "duplicate runtime namespace: " + runtime.namespace,
      );
    runtimeNamespacesByModule.set(runtime.module, runtime.namespace);
    providersByNamespace.set(runtime.namespace, runtime.module);
    if (runtime.namespace === "dynamic-object") roots.unshift(runtime.module);
    else roots.push(runtime.module);
  }
  // Runtime implementation dependencies must remain callable before the
  // application module instance exists. This does not grant host capabilities.
  const retainedRuntimeModules = new Set<string>();
  const runtimeQueue = request.runtimes
    .filter((runtime) => runtime.retainedExports === undefined)
    .map((runtime) => runtime.module);
  for (let index = 0; index < runtimeQueue.length; index++) {
    const id = runtimeQueue[index];
    if (id === undefined || retainedRuntimeModules.has(id)) continue;
    retainedRuntimeModules.add(id);
    const source = modules.find(
      (candidate) => candidate !== undefined && candidate.id === id,
    );
    if (source === undefined) continue;
    for (const declaration of source.module.imports) {
      if (declaration === undefined) throw "runtime import invariant";
      const dependency = source.dependencies.get(declaration.specifier);
      if (dependency !== undefined) runtimeQueue.push(dependency);
    }
  }
  const imports: ImportDeclaration[] = roots.map((specifier) => ({
    specifier,
    specifierSpan: { start: 0, end: 0 },
    bindings: [],
    typeOnly: false,
    start: 0,
    end: 0,
  }));
  const statements: Statement[] = imports.map((declaration) => ({
    kind: "import",
    declaration,
    start: 0,
    end: 0,
  }));
  const dependencies = new Map<string, string>();
  for (const root of roots) {
    if (root === undefined) throw "module root invariant";
    dependencies.set(root, root);
  }
  modules.push({
    id: entry,
    module: { statements, imports, start: 0, end: 0 },
    dependencies,
  });
  // Runtimes with retained exports are used only through those exports and
  // the request's bindings to them; unused modules they re-export are not
  // instantiated.
  const rootExports = new Map<string, string[]>();
  for (const runtime of request.runtimes) {
    if (runtime === undefined) throw "runtime source invariant";
    if (runtime.retainedExports !== undefined)
      rootExports.set(runtime.module, runtime.retainedExports.slice());
  }
  for (const constructor of request.moduleConstructors ?? []) {
    if (constructor === undefined) throw "module constructor invariant";
    const requested = rootExports.get(constructor.module);
    if (requested === undefined)
      rootExports.set(constructor.module, [
        constructor.name,
        constructor.factory,
      ]);
    else requested.push(constructor.name, constructor.factory);
  }
  // Managed surfaces select exports of their modules by name and publish
  // them; those modules stay entirely used.
  for (const surface of request.managedSurfaces ?? []) {
    if (surface === undefined) throw "surface request invariant";
    rootExports.delete(surface.bind.module);
    for (const selection of surface.values) {
      if (selection === undefined) throw "surface selection invariant";
      rootExports.delete(selection.module);
    }
    for (const selection of surface.types) {
      if (selection === undefined) throw "surface type selection invariant";
      rootExports.delete(selection.module);
    }
  }
  function retainBinding(module: string, name: string): void {
    rootExports.get(module)?.push(name);
  }
  for (const binding of request.hostBindings ?? []) {
    if (binding === undefined) throw "host binding invariant";
    retainBinding(binding.module, binding.name);
  }
  for (const binding of request.recordBindings ?? []) {
    if (binding === undefined) throw "record binding invariant";
    retainBinding(binding.module, binding.name);
  }
  for (const binding of request.weakBindings ?? []) {
    if (binding === undefined) throw "weak binding invariant";
    retainBinding(binding.module, binding.name);
  }
  for (const binding of request.serviceImports ?? []) {
    if (binding === undefined) throw "service import invariant";
    retainBinding(binding.module, binding.name);
  }
  for (const binding of request.foreignBindings ?? []) {
    if (binding === undefined) throw "foreign binding invariant";
    retainBinding(binding.module, binding.name);
  }
  for (const binding of request.foreignMemoryBindings ?? []) {
    if (binding === undefined) throw "foreign memory binding invariant";
    retainBinding(binding.module, binding.name);
  }
  const linked = linkModules(
    pruneUnusedModules(modules, entry, rootExports),
    entry,
    globals,
    {
      evaluation: "instance",
      origins: false,
      // Source binding names: callable views' `name`, and the binding a
      // temporal-dead-zone ReferenceError names.
      sourceNames: true,
      ...(request.workerEvaluation === undefined
        ? {}
        : { deferred: deferredModules(request.workerEvaluation) }),
    },
  );
  // Managed-surface layouts link only the runtimes; the application's input
  // syntax is otherwise dead here and must not stay reachable through the
  // surface stage (docs/compiler-memory.md, "Link").
  const surfaceModules =
    (request.managedSurfaces?.length ?? 0) === 0
      ? []
      : reachableModules(
          modules,
          request.runtimes.map((runtime) => runtime.module),
        );
  modules.length = 0;
  if (!linked.ok) {
    const diagnostic = linked.error;
    let fallback = diagnostic.fallback;
    if (fallback === undefined) {
      for (const id of request.generalLowering?.syntheticModules ?? []) {
        if (id === undefined) throw "synthetic module invariant";
        if (diagnostic.message === "unresolved module: " + id) {
          fallback = {
            capability: "module-evaluation",
            owner: { start: diagnostic.start, end: diagnostic.end },
            ownerKind: "module",
          };
          break;
        }
      }
    }
    if (fallback === undefined)
      return {
        ok: false,
        error: {
          stage: "link",
          message: diagnostic.message,
          module: diagnostic.module,
          ...(diagnostic.code === undefined
            ? {}
            : { diagnostic: diagnostic.code }),
          location: {
            module: diagnostic.module,
            start: diagnostic.start,
            end: diagnostic.end,
          },
        },
      };
    return {
      ok: false,
      error: {
        stage: "link",
        message: diagnostic.message,
        module: diagnostic.module,
        fallback: {
          phase: "link",
          code: diagnostic.code ?? "UNSUPPORTED",
          capability: fallback.capability,
          location: {
            module: diagnostic.module,
            start: diagnostic.start,
            end: diagnostic.end,
          },
          owner: {
            kind: fallback.ownerKind,
            module: diagnostic.module,
            start: fallback.owner.start,
            end: fallback.owner.end,
          },
        },
      },
    };
  }
  const retainedRuntimeExports: string[] = [];
  for (const runtime of request.runtimes) {
    if (runtime === undefined) throw "runtime source invariant";
    for (const name of runtime.retainedExports ?? []) {
      if (name === undefined) throw "retained runtime name invariant";
      const selected = linked.value.exports.find(
        (item) =>
          item !== undefined &&
          item.module === runtime.module &&
          item.namespace === "value" &&
          item.name === name,
      );
      if (selected === undefined)
        return stageFailure(
          "runtime",
          "retained runtime export is missing: " + name,
        );
      if (
        runtime.namespace !== "dynamic-object" &&
        !retainedRuntimeExports.includes(selected.linkedName)
      )
        retainedRuntimeExports.push(selected.linkedName);
    }
  }
  const helpers = new Map<string, string>();
  for (const item of linked.value.exports) {
    if (item === undefined) throw "linked export invariant";
    const namespace = runtimeNamespacesByModule.get(item.module);
    if (namespace !== undefined && item.namespace === "value")
      helpers.set(namespace + ":" + item.name, item.linkedName);
  }
  const bound = bindModule(linked.value.module, globals);
  if (!bound.ok) return stageFailure("bind", bound.error.message);
  const constructors: NativeConstructor[] = [];
  for (const name of ["TextEncoder", "TextDecoder"]) {
    if (name === undefined) throw "native constructor name invariant";
    const factory = helpers.get("text-encoding:createNative" + name);
    if (factory !== undefined) constructors.push({ global: name, factory });
  }
  const consoleLog = helpers.get("native-console:consoleLog"),
    consoleError = helpers.get("native-console:consoleError");
  const moduleConstructors: { name: string; factory: string }[] = [];
  for (const binding of request.moduleConstructors ?? []) {
    if (binding === undefined) throw "module constructor invariant";
    const constructor = linked.value.exports.find(
      (item) =>
        item !== undefined &&
        item.module === binding.module &&
        item.namespace === "value" &&
        item.name === binding.name,
    );
    const factory = linked.value.exports.find(
      (item) =>
        item !== undefined &&
        item.module === binding.module &&
        item.namespace === "value" &&
        item.name === binding.factory,
    );
    if (constructor === undefined || factory === undefined)
      return stageFailure(
        "globals",
        "missing module constructor or factory: " + binding.name,
      );
    moduleConstructors.push({
      name: constructor.linkedName,
      factory: factory.linkedName,
    });
  }
  const normalized = prepareNativeGlobals(
    linked.value.module,
    bound.value,
    constructors,
    consoleLog === undefined || consoleError === undefined
      ? undefined
      : { log: consoleLog, error: consoleError },
    moduleConstructors,
  );
  if (!normalized.ok) return stageFailure("globals", normalized.error);
  const workerEvaluation = request.workerEvaluation;
  const application =
    workerEvaluation === undefined
      ? normalized.value
      : deferWorkerEvaluation(
          normalized.value,
          linked.value.exports,
          linked.value.ranges,
          workerEvaluation,
        );
  if (application === undefined)
    return stageFailure(
      "worker-entry",
      "missing checked Worker entry function",
    );
  const surfaces = prepareManagedSurfaceExports(
    application,
    linked.value,
    request.managedSurfaces ?? [],
    surfaceModules,
    request.runtimes,
    retainedRuntimeModules,
    globals,
    request.maxSpecializations ?? 8192,
    request.generationalBarriers === true,
    request.recordBindings ?? [],
  );
  if (!surfaces.ok) return stageFailure("surface", surfaces.error);
  const surfacePlans = surfaces.value.plans;
  return {
    ok: true,
    value: {
      application: surfaces.value.module,
      exports: linked.value.exports,
      ranges: linked.value.ranges,
      sourceNames: linked.value.sourceNames,
      helpers,
      runtimeNamespacesByModule,
      retainedRuntimeExports,
      retainedRuntimeModules,
      surfacePlans,
    },
  };
}

/** Evaluate Worker-dependent root modules once their host has installed the
 * isolate's Worker bindings. */
function deferredModules(
  evaluations: readonly WorkerEvaluation[],
): readonly string[] {
  const modules: string[] = [];
  for (const evaluation of evaluations)
    if (evaluation !== undefined)
      for (const id of evaluation.modules) modules.push(id);
  return modules;
}
function stripDirectTwinSuffix(name: string): string {
  if (name.endsWith("$direct$ref")) return name.slice(0, -11);
  if (name.endsWith("$direct")) return name.slice(0, -7);
  return name;
}
/** Worker application functions poll for stop requests at their safepoints
 * (the emitters match a devirtualized `$direct` / `$direct$ref` twin by its
 * closure's name). Inlining stays within each class so runtime helpers never
 * gain polls. */
function interruptibleInlining(
  workerFunctions: ReadonlySet<string> | undefined,
): { readonly interruptible?: (fn: FunctionIR) => boolean } {
  const names = workerFunctions;
  if (names === undefined) return {};
  return {
    interruptible: (fn: FunctionIR): boolean =>
      names.has(stripDirectTwinSuffix(fn.name)),
  };
}
function deferWorkerEvaluation(
  module: Module,
  exports: readonly LinkedExport[],
  ranges: readonly SourceRange[],
  evaluations: readonly WorkerEvaluation[],
): Module | undefined {
  const wrappers: string[] = [];
  const bodies: Statement[][] = [];
  const found: (Statement | undefined)[] = [];
  const scopes = new Map<string, number>();
  for (let index = 0; index < evaluations.length; index++) {
    const evaluation = evaluations[index];
    if (evaluation === undefined) throw "worker evaluation invariant";
    const entry = exports.find(
      (item) =>
        item !== undefined &&
        item.module === evaluation.entry &&
        item.namespace === "value" &&
        item.name === evaluation.start,
    );
    if (entry === undefined) return undefined;
    wrappers.push(entry.linkedName);
    bodies.push([]);
    found.push(undefined);
    for (const id of evaluation.modules) {
      if (scopes.has(id)) return undefined;
      scopes.set(id, index);
    }
  }
  const declarations: Statement[] = [];
  for (const statement of module.statements) {
    if (statement === undefined) throw "worker evaluation statement invariant";
    const origin = locateSourceRange(ranges, statement);
    const scope = origin === undefined ? undefined : scopes.get(origin.module);
    if (
      scope === undefined ||
      statement.kind === "interface" ||
      statement.kind === "type-alias"
    ) {
      declarations.push(statement);
      continue;
    }
    const body = bodies[scope];
    if (body === undefined) throw "worker evaluation scope invariant";
    body.push(statement);
    if (statement.kind === "function" && statement.name === wrappers[scope])
      found[scope] = statement;
  }
  const end = module.end;
  for (let index = 0; index < wrappers.length; index++) {
    const wrapper = found[index],
      body = bodies[index],
      name = wrappers[index];
    if (
      wrapper?.kind !== "function" ||
      body === undefined ||
      name === undefined
    )
      return undefined;
    body.push({
      kind: "return",
      expression: {
        kind: "call",
        callee: { kind: "identifier", name, start: end, end },
        arguments: [],
        start: end,
        end,
      },
      start: end,
      end,
    });
    const scopedBody: Statement = {
      kind: "block",
      statements: body,
      start: module.start,
      end,
    };
    declarations.push({
      ...wrapper,
      start: module.start,
      end,
      body: scopedBody,
    });
  }
  return { ...module, statements: declarations };
}
/** Specializes the application; its binding dies with this frame. */
function specializeApplication(
  application: Module,
  maxSpecializations: number,
  ranges: readonly SourceRange[],
): { readonly ok: true; readonly value: Module } | CompilationFailure {
  const bound = bindModule(application, typedGlobals);
  if (!bound.ok) return stageFailure("bind", bound.error.message);
  const specialized = specializeModule(application, bound.value, {
    maxSpecializations,
  });
  if (!specialized.ok) {
    const diagnostic = specialized.error;
    const fallback = diagnostic.fallback;
    const location = locateSourceRange(ranges, diagnostic);
    const owner =
      fallback === undefined
        ? undefined
        : locateSourceRange(ranges, fallback.owner);
    if (fallback === undefined || location === undefined || owner === undefined)
      return {
        ok: false,
        error: {
          stage: "specialize",
          message: diagnostic.message,
          ...(location === undefined
            ? {}
            : { module: location.module, location }),
        },
      };
    return {
      ok: false,
      error: {
        stage: "specialize",
        message: diagnostic.message,
        module: owner.module,
        fallback: {
          phase: "specialize",
          code: "UNSUPPORTED",
          capability: fallback.capability,
          location,
          owner: {
            kind: fallback.ownerKind,
            module: owner.module,
            start: owner.start,
            end: owner.end,
          },
        },
      },
    };
  }
  return { ok: true, value: specialized.value.module };
}
/** Checks the first specialization and prepares the source for instantiation.
 * The collection pass consumes the checked graph through its observation. */
function checkApplication(
  linkedProgram: LinkedTypedProgram,
  request: CompileRequest,
  callHelper: string | undefined,
  mixed: boolean,
):
  | {
      readonly ok: true;
      readonly value: {
        readonly instanceSource: Module;
        readonly observation: CollectionRuntimeObservation;
        readonly callsGeneral: boolean;
        readonly nodeErrors: NodeErrorNames | undefined;
      };
    }
  | CompilationFailure {
  const specialized = specializeApplication(
    linkedProgram.application,
    request.maxSpecializations ?? 8192,
    linkedProgram.ranges,
  );
  if (!specialized.ok) return { ok: false, error: specialized.error };
  const realmImports = new Map<string, "callable" | "value">();
  for (const exported of linkedProgram.exports) {
    if (exported === undefined || exported.namespace !== "value") continue;
    if (exported.module === foreignRuntimeModules.nodeFfi) {
      if (exported.name !== "suffix")
        realmImports.set(
          exported.linkedName,
          exported.name === "default" ||
            exported.name === "types" ||
            exported.name === "DynamicLibrary"
            ? "value"
            : "callable",
        );
    } else if (exported.module === foreignRuntimeModules.nodeBuffer) {
      if (
        exported.name === "Buffer" ||
        exported.name === "constants" ||
        exported.name === "default"
      )
        realmImports.set(
          exported.linkedName,
          exported.name === "Buffer" ? "callable" : "value",
        );
    } else if (exported.module === foreignRuntimeModules.nodeUtilTypes) {
      realmImports.set(
        exported.linkedName,
        exported.name === "default" ? "value" : "callable",
      );
    }
  }
  let realmBufferSpans:
    { readonly start: number; readonly end: number }[] | undefined = undefined;
  const ffiModules = request.nodeFfiRealmModules;
  if (ffiModules !== undefined) {
    realmBufferSpans = [];
    for (const range of linkedProgram.ranges) {
      if (range !== undefined && ffiModules.has(range.module))
        realmBufferSpans.push({ start: range.start, end: range.end });
    }
  }
  const checked = checkClosureModule(specialized.value, {
    realmImports:
      request.nodeFfiRealmModules === undefined && realmImports.size === 0
        ? undefined
        : realmImports,
    realmBufferSpans,
    cViews: foreignViewRegistry(
      request.foreignLibraries ?? [],
      linkedProgram.exports,
    ),
  });
  if (!checked.ok) {
    const location = locateSourceRange(linkedProgram.ranges, checked.error);
    const message =
      (location === undefined
        ? ""
        : location.module +
          ":" +
          String(location.start) +
          ":" +
          String(location.end) +
          ": ") + checked.error.message;
    const fallback = checked.error.fallback;
    const owner =
      fallback === undefined
        ? undefined
        : locateSourceRange(linkedProgram.ranges, fallback.owner);
    const trigger: FallbackTrigger | undefined =
      fallback === undefined || location === undefined || owner === undefined
        ? undefined
        : {
            phase: "check",
            code: checked.error.code,
            capability: fallback.capability,
            location,
            owner: {
              kind: fallback.ownerKind,
              module: owner.module,
              start: owner.start,
              end: owner.end,
            },
          };
    return {
      ok: false,
      error: {
        stage: "check",
        message,
        diagnostic: checked.error.code,
        ...(location === undefined
          ? {}
          : { module: location.module, location }),
        ...(trigger === undefined ? {} : { fallback: trigger }),
        ...(checked.error.preventsFallback === true
          ? { preventsFallback: true }
          : {}),
      },
    };
  }
  const helpers = linkedProgram.helpers,
    application = linkedProgram.application,
    hasDynamicRuntime = helpers.has("dynamic-object:create");
  const dynamic = usesDynamicObjectRuntime(checked.value, mixed);
  const nativeProjections: string[] = [];
  checked.value.nativeCallableViews?.forEach((_value, _site) => {
    if (!nativeProjections.includes("projectUnaryNumber"))
      nativeProjections.push("projectUnaryNumber");
  });
  checked.value.nativeCallbackViews?.forEach((_value, _site) => {
    if (!nativeProjections.includes("projectNativeCallback"))
      nativeProjections.push("projectNativeCallback");
  });
  checked.value.nativeListViews?.forEach((_value, _site) => {
    if (!nativeProjections.includes("projectNumberList"))
      nativeProjections.push("projectNumberList");
  });
  checked.value.nativeRecordViews?.forEach((_value, _site) => {
    if (!nativeProjections.includes("projectNativeRecord"))
      nativeProjections.push("projectNativeRecord");
  });
  checked.value.intrinsics.forEach((intrinsic, _node) => {
    if (
      intrinsic === "bigint-from-string" &&
      !nativeProjections.includes("bigIntFromStringOrThrow")
    )
      nativeProjections.push("bigIntFromStringOrThrow");
    else if (
      intrinsic === "json-parse" &&
      !nativeProjections.includes("jsonParse")
    )
      nativeProjections.push("jsonParse");
    else if (
      intrinsic === "json-stringify" &&
      !nativeProjections.includes("jsonStringify")
    )
      nativeProjections.push("jsonStringify");
    else if (
      intrinsic === "regexp-literal" &&
      !nativeProjections.includes("regexpLiteral")
    )
      nativeProjections.push("regexpLiteral");
    else if (
      intrinsic === "string-replace-regexp" &&
      !nativeProjections.includes("stringReplaceRegExp")
    )
      nativeProjections.push("stringReplaceRegExp");
    else if (
      intrinsic === "string-replace-all-regexp" &&
      !nativeProjections.includes("stringReplaceAllRegExp")
    )
      nativeProjections.push("stringReplaceAllRegExp");
    else if (
      intrinsic === "string-search-regexp" &&
      !nativeProjections.includes("stringSearchRegExp")
    )
      nativeProjections.push("stringSearchRegExp");
    else if (
      intrinsic === "string-split-regexp" &&
      !nativeProjections.includes("stringSplitRegExp")
    )
      nativeProjections.push("stringSplitRegExp");
  });
  if (checked.value.hasAsyncFunctions === true) {
    for (const helperName of ["asyncResolve", "asyncReject", "asyncRun"]) {
      if (!nativeProjections.includes(helperName))
        nativeProjections.push(helperName);
    }
    if (
      checked.value.hasForAwait === true &&
      !nativeProjections.includes("asyncIteratorOpen")
    ) {
      nativeProjections.push("asyncIteratorOpen");
    }
  }
  // Retained runtime functions can dispatch through attached error views
  // without capturing the program instance's realm closures.
  function canCaptureErrorRealm(site: Span): boolean {
    const origin = locateSourceRange(linkedProgram.ranges, site);
    return (
      origin === undefined ||
      !linkedProgram.retainedRuntimeModules.has(origin.module)
    );
  }
  const realmGlobals = usesRealmGlobals(
    checked.value,
    mixed || dynamic,
    canCaptureErrorRealm,
  );
  const realmInstanceof = usesRealmInstanceof(
    checked.value,
    mixed || dynamic,
    canCaptureErrorRealm,
  );
  let usesGeneralCalls = false;
  checked.value.intrinsics.forEach((intrinsic, _expression) => {
    if (intrinsic === "general-call" || intrinsic === "general-construct")
      usesGeneralCalls = true;
  });
  const missingGeneralCalls =
    usesGeneralCalls &&
    (!helpers.has("general-object-views:callGeneralValue") ||
      !helpers.has("general-object-views:constructGeneralValue"));
  const missingBuiltins = missingBuiltinRuntimes(checked.value, helpers);
  const missingProjection = nativeProjections.some(
    (name) => name !== undefined && !helpers.has("dynamic-object:" + name),
  );
  const missingRealmGlobals =
    realmGlobals && !helpers.has("dynamic-object:realmGlobal");
  const needsDynamic =
    (!hasDynamicRuntime &&
      (dynamic ||
        realmInstanceof ||
        usesGeneralCalls ||
        nativeProjections.length !== 0)) ||
    (hasDynamicRuntime &&
      (missingProjection || missingRealmGlobals || missingGeneralCalls));
  if (needsDynamic || missingBuiltins.length !== 0)
    return {
      ok: false,
      error: {
        stage: "lower",
        message: needsDynamic
          ? realmInstanceof
            ? "UNSUPPORTED: instanceof requires the program realm runtime"
            : "UNSUPPORTED: dynamic-key objects require the program realm runtime"
          : "UNSUPPORTED: typed builtins require optional runtime modules",
        ...(needsDynamic ? { needsDynamicRealm: true } : {}),
        ...(needsDynamic && realmGlobals ? { needsRealmGlobals: true } : {}),
        ...(needsDynamic && usesGeneralCalls
          ? { needsGeneralCalls: true }
          : {}),
        ...(needsDynamic && nativeProjections.length > 0
          ? { nativeProjections }
          : {}),
        ...(needsDynamic && checked.value.needsBindingRealm === true
          ? { needsBindingRealm: true }
          : {}),
        needsBuiltins: missingBuiltins.length > 0 ? missingBuiltins : undefined,
      },
    };
  let loweredApplication = application;
  if (checked.value.hasAsyncFunctions === true) {
    const resolveHelper = helpers.get("dynamic-object:asyncResolve");
    const rejectHelper = helpers.get("dynamic-object:asyncReject");
    const runHelper = helpers.get("dynamic-object:asyncRun");
    if (
      resolveHelper === undefined ||
      rejectHelper === undefined ||
      runHelper === undefined
    )
      throw "typed async runtime helper invariant";
    loweredApplication = lowerTypedAsyncModule(application, checked.value, {
      resolve: resolveHelper,
      reject: rejectHelper,
      run: runHelper,
      iteratorOpen: helpers.get("dynamic-object:asyncIteratorOpen"),
    });
  }
  const instanceSource = hasDynamicRuntime
    ? insertDynamicObjectRuntime(
        loweredApplication,
        checked.value,
        helpers,
        realmInstanceof,
        mixed,
        canCaptureErrorRealm,
        linkedProgram.sourceNames,
      )
    : loweredApplication;
  let callsGeneral = false;
  if (callHelper !== undefined)
    checked.value.intrinsics.forEach((intrinsic, _expression) => {
      if (intrinsic === "general-call" || intrinsic === "general-construct")
        callsGeneral = true;
    });
  // Carry only linked names across collection preparation. The final checker
  // assigns fresh type IDs, and the observation releases the first graph.
  function nodeErrorName(
    name: string,
    module: string = "packages/native-runtime/src/node/errors.ts",
  ): string | undefined {
    return linkedProgram.exports.find(
      (item) =>
        item !== undefined &&
        item.module === module &&
        item.namespace === "type" &&
        item.name === name,
    )?.linkedName;
  }
  const coded = nodeErrorName("NativeCodedError"),
    type = nodeErrorName(
      "NativeCodedTypeError",
      "packages/native-runtime/src/node/type-error.ts",
    ),
    range = nodeErrorName("NativeCodedRangeError"),
    system = nodeErrorName("NativeSystemError");
  const nodeErrors: NodeErrorNames | undefined =
    coded === undefined &&
    type === undefined &&
    range === undefined &&
    system === undefined
      ? undefined
      : { coded, type, range, system, info: nodeErrorName("SystemErrorInfo") };
  return {
    ok: true,
    value: {
      instanceSource,
      observation: { checked: checked.value },
      callsGeneral,
      nodeErrors,
    },
  };
}
/** Specializes and checks the linked program; returns what lowering needs. */
function checkTypedProgram(
  request: CompileRequest,
  mixed: boolean,
  invokeDirectly: boolean,
): TypedChecking {
  const linking = linkTypedProgram(request);
  if (!linking.ok) return { ok: false, error: linking.error };
  const linkedProgram = linking.value,
    globals = typedGlobals,
    exports = linkedProgram.exports,
    ranges = linkedProgram.ranges,
    helpers = linkedProgram.helpers,
    runtimeNamespacesByModule = linkedProgram.runtimeNamespacesByModule,
    retainedRuntimeExports = linkedProgram.retainedRuntimeExports,
    retainedRuntimeModules = linkedProgram.retainedRuntimeModules,
    surfacePlans = linkedProgram.surfacePlans;
  const callHelper = helpers.get("general-object-views:callGeneralValue");
  const constructHelper = helpers.get(
    "general-object-views:constructGeneralValue",
  );
  const classifierHelper = helpers.get(
    "general-object-views:generalValueTypeof",
  );
  const fixedFfiHelpers: string[] = [];
  if (request.nodeFfiRealmModules !== undefined)
    for (const arity of request.nodeFfiFixedArities ?? []) {
      if (arity === undefined) throw "fixed FFI arity invariant";
      const helper = helpers.get("node-ffi-static:" + fixedFfiCallEntry(arity));
      if (helper !== undefined) fixedFfiHelpers.push(helper);
      const mixedFfi = helpers.get(
        "node-ffi-static:" + mixedFfiCallEntry(arity),
      );
      if (mixedFfi !== undefined) fixedFfiHelpers.push(mixedFfi);
    }
  const retainClassifier =
    classifierHelper !== undefined &&
    (helpers.has("dynamic-object:projectUnaryNumber") ||
      request.nodeFfiRealmModules !== undefined);
  const checked = checkApplication(linkedProgram, request, callHelper, mixed);
  if (!checked.ok) return { ok: false, error: checked.error };
  const callsGeneral = checked.value.callsGeneral,
    nodeErrors = checked.value.nodeErrors;
  let initializerName = "",
    entryName = "";
  const start = request.start;
  let surfaceFunctions: readonly (readonly string[])[] = [];
  let surfaceRuntimes: readonly ManagedSurfaceRuntimeExports[] = [];
  let instanceFallback: ModuleInstanceFallback | undefined;
  function finalizeModuleInstance(
    module: Module,
    generatedRetain: readonly string[],
    generatedExclude: readonly string[],
  ): RuntimeModuleTransformResult {
    const retained: string[] = callsGeneral
        ? retainedRuntimeExports.slice()
        : retainedRuntimeExports.filter(
            (name) => name !== callHelper && name !== constructHelper,
          ),
      generatedNames = new Set<string>();
    for (const name of generatedRetain) {
      if (name === undefined) throw "surface retain invariant";
      retained.push(name);
      generatedNames.add(name);
    }
    for (const name of generatedExclude) {
      if (name === undefined) throw "surface exclude invariant";
      generatedNames.add(name);
    }
    for (const statement of module.statements) {
      if (statement === undefined) throw "module statement invariant";
      if (
        (statement.kind === "function" ||
          statement.kind === "type-alias" ||
          statement.kind === "interface" ||
          statement.kind === "class") &&
        generatedNames.has(statement.name)
      )
        continue;
      const origin = locateSourceRange(ranges, statement);
      if (origin === undefined || !retainedRuntimeModules.has(origin.module))
        continue;
      if (statement.kind === "function") retained.push(statement.name);
      else if (statement.kind === "variable")
        for (const declaration of statement.declarations) {
          if (declaration === undefined) throw "runtime declaration invariant";
          for (const identifier of bindingIdentifiers(declaration)) {
            if (identifier === undefined) throw "binding identifier invariant";
            retained.push(identifier.name);
          }
        }
    }
    const selected: ModuleInstanceExport[] = [];
    for (const name of request.exports) {
      if (name === undefined) throw "selected export invariant";
      const found = exports.find(
        (item) =>
          item !== undefined &&
          item.module === request.entry &&
          item.namespace === "value" &&
          item.name === name,
      );
      if (
        found === undefined ||
        !module.statements.some(
          (s) =>
            s !== undefined &&
            s.kind === "function" &&
            s.name === found.linkedName,
        )
      )
        return {
          ok: false,
          error: "selected export is not a concrete function: " + name,
        };
      selected.push({ name, local: found.linkedName });
    }
    const bound = bindModule(module, globals);
    if (!bound.ok) return { ok: false, error: bound.error.message };
    if (
      (callsGeneral && callHelper !== undefined) ||
      retainClassifier ||
      (classifierHelper !== undefined && retained.includes(classifierHelper)) ||
      fixedFfiHelpers.length !== 0
    ) {
      // Realm calls use specialized dependencies. Close the stateless
      // classifier and call entries after specialization.
      const functionNames = new Map<Span, string>();
      for (const statement of module.statements)
        if (statement?.kind === "function")
          functionNames.set(statement, statement.name);
      const dependencies = new Map<string, Set<string>>();
      for (const reference of bound.value.references) {
        if (reference === undefined || reference.binding === undefined)
          continue;
        const target = bound.value.bindings[reference.binding];
        if (target?.kind !== "function" || target.owner !== undefined) continue;
        let caller = bound.value.scopes[reference.scope]?.owner;
        if (caller === undefined) continue;
        let fn = bound.value.functions[caller];
        while (fn !== undefined && fn.parent !== undefined) {
          caller = fn.parent;
          fn = bound.value.functions[caller];
        }
        const name = fn === undefined ? undefined : functionNames.get(fn.node);
        if (name === undefined) continue;
        const known = dependencies.get(name);
        const names = known ?? new Set<string>();
        names.add(target.name);
        if (known === undefined) dependencies.set(name, names);
      }
      const pending = fixedFfiHelpers.slice();
      if (callsGeneral && callHelper !== undefined) pending.push(callHelper);
      if (callsGeneral && constructHelper !== undefined)
        pending.push(constructHelper);
      if (
        classifierHelper !== undefined &&
        (retainClassifier || retained.includes(classifierHelper))
      )
        pending.push(classifierHelper);
      const seen = new Set(pending);
      for (let index = 0; index < pending.length; index++) {
        const root = pending[index];
        if (root === undefined) throw "realm call dependency invariant";
        if (!retained.includes(root)) retained.push(root);
        const names = dependencies.get(root);
        if (names === undefined) continue;
        for (const dependency of names) {
          if (dependency === undefined || seen.has(dependency)) continue;
          seen.add(dependency);
          pending.push(dependency);
        }
      }
    }
    let topLevelEntry: TopLevelModuleEntry | undefined;
    if (
      request.closedProgram === true &&
      start === undefined &&
      selected.length === 0
    ) {
      const processExport = exports.find(
        (item) =>
          item !== undefined &&
          (item.module === foreignRuntimeModules.nodeProcess ||
            item.module === foreignRuntimeModules.nodeProcessState) &&
          item.namespace === "value" &&
          item.name === "default",
      );
      let exitCodeObject: string | undefined;
      if (processExport !== undefined) {
        const targetName = processExport.linkedName;
        for (const statement of module.statements) {
          if (statement === undefined || statement.kind !== "variable")
            continue;
          for (const declaration of statement.declarations) {
            if (declaration === undefined) continue;
            for (const identifier of bindingIdentifiers(declaration))
              if (identifier !== undefined && identifier.name === targetName)
                exitCodeObject = targetName;
          }
        }
      }
      topLevelEntry = exitCodeObject === undefined ? {} : { exitCodeObject };
    }
    const instance = prepareModuleInstance(
      module,
      bound.value,
      selected,
      retained,
      topLevelEntry === undefined && invokeDirectly,
      topLevelEntry,
    );
    if (!instance.ok) {
      instanceFallback = instance.fallback;
      return { ok: false, error: instance.error };
    }
    initializerName = instance.value.initializer.name;
    if (invokeDirectly || topLevelEntry !== undefined) {
      entryName = initializerName;
      return { ok: true, value: instance.value.module };
    }
    if (start !== undefined) {
      const invocation = prepareModuleInvocation(instance.value, start);
      if (!invocation.ok) return invocation;
      entryName = invocation.value.entry.name;
      return { ok: true, value: invocation.value.module };
    }
    return { ok: true, value: instance.value.module };
  }
  const hasSurfacePlans = surfacePlans.length !== 0;
  const transform: RuntimeModuleTransform | undefined = hasSurfacePlans
    ? (inputModule, context) => {
        const retainedValues = new Set<string>();
        for (const name of retainedRuntimeExports) {
          if (name === undefined) throw "retained surface value invariant";
          retainedValues.add(name);
        }
        for (const statement of inputModule.statements) {
          if (statement === undefined || statement.kind !== "function")
            continue;
          const origin = locateSourceRange(ranges, statement);
          if (origin !== undefined && retainedRuntimeModules.has(origin.module))
            retainedValues.add(statement.name);
        }
        const materialized = materializeManagedSurfaceExports(
          inputModule,
          surfacePlans,
          context,
          retainedValues,
        );
        if (!materialized.ok) return materialized;
        surfaceFunctions = materialized.value.functions;
        surfaceRuntimes = materialized.value.runtimes;
        return finalizeModuleInstance(
          materialized.value.module,
          materialized.value.generated.retain,
          materialized.value.generated.exclude,
        );
      }
    : undefined;
  const syntaxTransform: RuntimeSyntaxTransform | undefined = hasSurfacePlans
    ? undefined
    : (inputModule) => finalizeModuleInstance(inputModule, [], []);
  const prepared = prepareObservedCollectionRuntimes(
    checked.value.instanceSource,
    checked.value.observation,
    helpers,
    globals,
    transform,
    request.maxSpecializations ?? 8192,
    (request.managedSurfaces?.length ?? 0) === 0
      ? undefined
      : (types) => {
          const compared = createManagedTypeContractIndex(types);
          return (left, right): boolean => {
            if (!compared.ok) return false;
            const result = compared.value.matches(left, right);
            return result.ok && result.value;
          };
        },
    undefined,
    (request.managedSurfaces?.length ?? 0) === 0 &&
      (request.serviceImports?.length ?? 0) === 0,
    syntaxTransform,
  );
  if (!prepared.ok) {
    const diagnostic = prepared.diagnostic;
    const site = instanceFallback?.location ?? diagnostic;
    const fallback = instanceFallback ?? diagnostic?.fallback;
    if (diagnostic !== undefined && diagnostic.preventsFallback === true)
      return {
        ok: false,
        error: {
          stage: "runtime",
          message: prepared.error,
          diagnostic: diagnostic.code,
          preventsFallback: true,
        },
      };
    if (site !== undefined && fallback !== undefined) {
      const location = locateSourceRange(ranges, site);
      const owner = locateSourceRange(ranges, fallback.owner);
      if (location !== undefined && owner !== undefined)
        return {
          ok: false,
          error: {
            stage: "runtime",
            message: prepared.error,
            module: location.module,
            fallback: {
              phase: "runtime",
              code: diagnostic?.code ?? "UNSUPPORTED",
              capability: fallback.capability,
              location,
              owner: {
                kind: fallback.ownerKind,
                module: owner.module,
                start: owner.start,
                end: owner.end,
              },
            },
          },
        };
    }
    return stageFailure("runtime", prepared.error);
  }
  return {
    ok: true,
    value: {
      checked: prepared.value.checked,
      nodeErrors,
      options: {
        ...prepared.value.options,
        sourceNames: linkedProgram.sourceNames,
      },
      exports,
      ranges,
      runtimeNamespacesByModule,
      surfacePlans,
      surfaceFunctions,
      surfaceRuntimes,
      initializerName,
      entryName,
    },
  };
}
function realmTypeofSourcePredicate(
  ranges: readonly SourceRange[],
  modules: ReadonlySet<string>,
): (span: Span) => boolean {
  return (span): boolean => {
    const origin = locateSourceRange(ranges, span);
    return origin !== undefined && modules.has(origin.module);
  };
}
/** Lowers the checked program and binds its host, foreign and weak
 * operations. Returns the IR with the compact facts later stages need. */
function lowerTypedProgram(
  request: CompileRequest,
  realmTypeofModules?: ReadonlySet<string>,
  invokeDirectly: boolean = false,
): TypedLowering {
  const front = checkTypedProgram(
    request,
    realmTypeofModules !== undefined,
    invokeDirectly,
  );
  if (!front.ok) return { ok: false, error: front.error };
  const checkedProgram = front.value,
    nativeChecked = checkedProgram.checked,
    exports = checkedProgram.exports,
    ranges = checkedProgram.ranges,
    runtimeNamespacesByModule = checkedProgram.runtimeNamespacesByModule,
    surfacePlans = checkedProgram.surfacePlans,
    surfaceFunctions = checkedProgram.surfaceFunctions,
    surfaceRuntimes = checkedProgram.surfaceRuntimes,
    initializerName = checkedProgram.initializerName,
    entryName = checkedProgram.entryName,
    start = request.start;
  const functionByNode = createKeyIndex<SyntaxSpan, FunctionBinding>(
    syntaxHash,
  );
  const topLevelFunctionByNode = createKeyIndex<SyntaxSpan, FunctionBinding>(
    syntaxHash,
  );
  for (const fn of nativeChecked.bindings.functions) {
    if (fn === undefined) continue;
    if (functionByNode.get(fn.node) === undefined)
      functionByNode.set(fn.node, fn);
    if (
      fn.parent === undefined &&
      topLevelFunctionByNode.get(fn.node) === undefined
    )
      topLevelFunctionByNode.set(fn.node, fn);
  }
  const topLevelFunctionDeclByName = new Map<string, Statement>();
  for (const statement of nativeChecked.module.statements) {
    if (
      statement !== undefined &&
      statement.kind === "function" &&
      !topLevelFunctionDeclByName.has(statement.name)
    )
      topLevelFunctionDeclByName.set(statement.name, statement);
  }
  const valueExportByKey = new Map<string, LinkedExport>();
  for (const item of exports) {
    if (item !== undefined && item.namespace === "value") {
      const key = item.module + "\0" + item.name;
      if (!valueExportByKey.has(key)) valueExportByKey.set(key, item);
    }
  }
  const surfaceSources = new Map<string, number>();
  if (surfacePlans.length !== 0)
    visitModule(nativeChecked.module, {
      statement: (original) => {
        if (original.kind === "function") {
          const name = original.name;
          const fn = functionByNode.get(original);
          if (fn !== undefined) surfaceSources.set(name, fn.id);
        }
      },
    });
  const runtimeSources = new Map<string, number>();
  for (const statement of nativeChecked.module.statements) {
    if (statement === undefined || statement.kind !== "function") continue;
    const fn = topLevelFunctionByNode.get(statement);
    if (fn !== undefined) runtimeSources.set(statement.name, fn.id);
  }
  const functionAddressBindings: FunctionAddressBinding[] = [];
  for (const state of surfaceRuntimes) {
    if (state === undefined) throw "surface runtime state invariant";
    const bindings = resolveRuntimeEntryBindings(
      nativeChecked,
      state.entries.stubs,
    );
    if (!bindings.ok) return stageFailure("surface", bindings.error);
    for (const binding of bindings.value) {
      if (binding === undefined) throw "surface address binding invariant";
      functionAddressBindings.push(binding);
    }
  }
  const initializerDeclaration =
    topLevelFunctionDeclByName.get(initializerName);
  const entryDeclaration = topLevelFunctionDeclByName.get(entryName);
  const entries: number[] = [];
  const entryIndexByFunctionId = new Map<number, number>();
  let initializer = -1,
    invocation = -1;
  for (const fn of nativeChecked.bindings.functions) {
    if (fn === undefined) throw "checked function invariant";
    if (fn.parent !== undefined) continue;
    if (fn.node === initializerDeclaration) initializer = entries.length;
    if (fn.node === entryDeclaration) invocation = entries.length;
    if (!entryIndexByFunctionId.has(fn.id))
      entryIndexByFunctionId.set(fn.id, entries.length);
    entries.push(fn.id);
  }
  if (initializer < 0)
    return stageFailure("lower", "module initializer is missing");
  if ((start !== undefined || entryName !== "") && invocation < 0)
    return stageFailure("lower", "module invocation is missing");
  const recordBindings: {
    function: number;
    operation: RecordOperation;
    field?: string | undefined;
    count?: number | undefined;
    siteField?: string | undefined;
    entries?: number | undefined;
  }[] = [];
  for (const plan of surfacePlans) {
    if (plan === undefined) throw "surface plan invariant";
    for (const name of plan.records) {
      if (name === undefined) throw "surface identity name invariant";
      const source = surfaceSources.get(name);
      const fn =
        source === undefined
          ? undefined
          : nativeChecked.bindings.functions[source];
      if (fn === undefined)
        return stageFailure(
          "surface",
          "surface identity stub is missing: " + name,
        );
      recordBindings.push({ function: fn.id, operation: "identity" });
    }
  }
  for (const binding of request.recordBindings ?? []) {
    if (binding === undefined) throw "record binding invariant";
    if (!runtimeNamespacesByModule.has(binding.module))
      return stageFailure(
        "record-binding",
        "record bindings require a declared runtime module",
      );
    const module = binding.module,
      name = binding.name;
    const exported = exports.find(
      (item) =>
        item !== undefined &&
        item.module === module &&
        item.namespace === "value" &&
        item.name === name,
    );
    if (exported === undefined)
      return stageFailure(
        "record-binding",
        "record binding export is missing: " + name,
      );
    const linkedName = exported.linkedName;
    const declaration = topLevelFunctionDeclByName.get(linkedName);
    const fn =
      declaration === undefined
        ? undefined
        : topLevelFunctionByNode.get(declaration);
    if (fn === undefined)
      return stageFailure(
        "record-binding",
        "record binding requires a module function: " + name,
      );
    recordBindings.push({
      function: fn.id,
      operation: binding.operation,
      field: binding.field,
      count: binding.count,
      siteField: binding.siteField,
      entries: binding.entries,
    });
  }
  const serviceSources: {
    readonly function: number;
    readonly name: string;
    readonly contract: string;
  }[] = [];
  const serviceNames = new Set<number>();
  for (const binding of request.serviceImports ?? []) {
    const surfaceName = binding?.surface,
      surfacePlan =
        surfaceName === undefined
          ? undefined
          : surfacePlans.find(
              (plan) =>
                plan !== undefined && plan.directory.name === surfaceName,
            ),
      contract =
        binding?.contract ??
        (surfacePlan === undefined
          ? undefined
          : "tint.service.factory.v1/" +
            surfacePlan.directory.name +
            "/" +
            surfacePlan.directory.digest);
    if (
      binding === undefined ||
      contract === undefined ||
      !runtimeNamespacesByModule.has(binding.module) ||
      contract.length === 0 ||
      contract.includes("\0")
    )
      return stageFailure(
        "service-import",
        "service imports require an authorized runtime export and contract",
      );
    const exported = valueExportByKey.get(binding.module + "\0" + binding.name);
    const declaration =
      exported === undefined
        ? undefined
        : topLevelFunctionDeclByName.get(exported.linkedName);
    const fn =
      declaration === undefined
        ? undefined
        : topLevelFunctionByNode.get(declaration);
    if (fn === undefined || serviceNames.has(fn.id))
      return stageFailure(
        "service-import",
        "missing or duplicate service entry",
      );
    if (binding.surface !== undefined) {
      const plan = surfacePlans.find(
          (plan) =>
            plan !== undefined && plan.directory.name === binding.surface,
        ),
        frameName = plan?.directory.frame,
        frame =
          frameName === undefined
            ? undefined
            : plan?.surface.types.find(
                (type) => type !== undefined && type.name === frameName,
              )?.type;
      const frameType =
        frame?.kind === "named"
          ? nativeChecked.typeNames.get(frame.name)
          : undefined;
      const id = managedFunctionType(nativeChecked, fn.id),
        type = id === undefined ? undefined : nativeChecked.types[id];
      if (
        plan === undefined ||
        contract !==
          "tint.service.factory.v1/" +
            plan.directory.name +
            "/" +
            plan.directory.digest ||
        frameType === undefined ||
        type?.kind !== "function" ||
        type.parameters.length !== 1 ||
        type.receiver !== undefined ||
        nativeChecked.types[type.result]?.kind !== "unknown"
      )
        return stageFailure(
          "service-import",
          "factory differs from its host surface",
        );
      const parameter = type.parameters[0],
        compare = createManagedTypeContractIndex(nativeChecked.types);
      if (parameter === undefined || !compare.ok)
        return stageFailure("service-import", "factory frame is unavailable");
      const match = compare.value.matches(parameter, frameType);
      if (!match.ok || !match.value)
        return stageFailure("service-import", "factory frame contract differs");
    }
    serviceNames.add(fn.id);
    serviceSources.push({
      function: fn.id,
      name: binding.module + ":" + binding.name,
      contract,
    });
  }
  function realmHelper(name: string, namespace: string): number | undefined {
    if (realmTypeofModules === undefined) return undefined;
    const item = exports.find(
      (item) =>
        item !== undefined &&
        item.namespace === "value" &&
        item.name === name &&
        runtimeNamespacesByModule.get(item.module) === namespace,
    );
    return item === undefined ? undefined : runtimeSources.get(item.linkedName);
  }
  const classifierSource = realmHelper(
    "generalValueTypeof",
    "general-object-views",
  );
  const callSource = realmHelper("callGeneralValue", "general-object-views");
  const constructSource = realmHelper(
    "constructGeneralValue",
    "general-object-views",
  );
  const fixedFfiCalls = new Map<number, number>();
  const mixedFfiCalls = new Map<number, number>();
  if (request.nodeFfiRealmModules !== undefined) {
    for (const arity of request.nodeFfiFixedArities ?? []) {
      if (arity === undefined) throw "fixed FFI arity invariant";
      const entry = realmHelper(fixedFfiCallEntry(arity), "node-ffi-static");
      if (entry !== undefined) fixedFfiCalls.set(arity, entry);
      const mixedEntry = realmHelper(
        mixedFfiCallEntry(arity),
        "node-ffi-static",
      );
      if (mixedEntry !== undefined) mixedFfiCalls.set(arity, mixedEntry);
    }
  }
  const errorView = realmHelper("nativeErrorReceiver", "general-record-views");
  const errorOperation = realmHelper(
    "realmErrorOperation",
    "general-object-views",
  );
  const errorSlot = realmHelper("getErrorView", "general-record-views");
  const typeErrorSlot = realmHelper("getTypeErrorView", "general-record-views");
  const rangeErrorSlot = realmHelper(
    "getRangeErrorView",
    "general-record-views",
  );
  const referenceErrorSlot = realmHelper(
    "getReferenceErrorView",
    "general-record-views",
  );
  if (
    errorView !== undefined &&
    (errorOperation === undefined ||
      errorSlot === undefined ||
      typeErrorSlot === undefined ||
      rangeErrorSlot === undefined ||
      referenceErrorSlot === undefined)
  )
    return stageFailure(
      "record-binding",
      "incomplete mixed native error views",
    );
  function nodeErrorType(name: string | undefined): number | undefined {
    return name === undefined ? undefined : nativeChecked.typeNames.get(name);
  }
  const nodeErrors = checkedProgram.nodeErrors;
  const lowered = lowerModuleEntries(
    nativeChecked,
    entries,
    nativeTargetLayout,
    65536,
    {
      ...checkedProgram.options,
      realmTypeof:
        classifierSource === undefined || realmTypeofModules === undefined
          ? undefined
          : {
              function: classifierSource,
              applies: realmTypeofSourcePredicate(ranges, realmTypeofModules),
            },
      realmCall: callSource,
      fixedFfiCalls: fixedFfiCalls.size === 0 ? undefined : fixedFfiCalls,
      mixedFfiCalls: mixedFfiCalls.size === 0 ? undefined : mixedFfiCalls,
      realmConstruct: constructSource,
      realmErrors:
        realmTypeofModules === undefined ||
        errorView === undefined ||
        errorOperation === undefined ||
        errorSlot === undefined ||
        typeErrorSlot === undefined ||
        rangeErrorSlot === undefined ||
        referenceErrorSlot === undefined
          ? undefined
          : {
              view: errorView,
              operation: errorOperation,
              error: errorSlot,
              typeError: typeErrorSlot,
              rangeError: rangeErrorSlot,
              referenceError: referenceErrorSlot,
              applies: realmTypeofSourcePredicate(ranges, realmTypeofModules),
            },
      nodeErrorTypes:
        nodeErrors === undefined
          ? undefined
          : {
              coded: nodeErrorType(nodeErrors.coded),
              type: nodeErrorType(nodeErrors.type),
              range: nodeErrorType(nodeErrors.range),
              system: nodeErrorType(nodeErrors.system),
              info: nodeErrorType(nodeErrors.info),
            },
      recordBindings,
      functionAddressBindings,
      importedFunctions: serviceSources.map((source) => source.function),
      debug: request.debugSymbols ?? false,
      ...(request.preparedLowering === undefined
        ? {}
        : { preparedLowering: request.preparedLowering }),
    },
  );
  if (!lowered.ok) {
    const fallback = lowered.fallback;
    if (fallback !== undefined) {
      const location = locateSourceRange(ranges, fallback.location);
      const owner = locateSourceRange(ranges, fallback.owner);
      if (location !== undefined && owner !== undefined)
        return {
          ok: false,
          error: {
            stage: "lower",
            message:
              location.module +
              ":" +
              String(location.start) +
              ":" +
              String(location.end) +
              ": " +
              lowered.error,
            module: location.module,
            preventsFallback: true,
            fallback: {
              phase: "lower",
              code: "UNSUPPORTED",
              capability: fallback.capability,
              location,
              owner: {
                kind: "function",
                module: owner.module,
                start: owner.start,
                end: owner.end,
              },
            },
          },
        };
      return {
        ok: false,
        error: {
          stage: "lower",
          message: lowered.error,
          preventsFallback: true,
        },
      };
    }
    let message = lowered.error,
      culprit: string | undefined,
      errorLocation:
        | {
            readonly module: string;
            readonly start: number;
            readonly end: number;
          }
        | undefined;
    const marker = message.lastIndexOf("(source "),
      colon = message.indexOf(":", marker),
      close = message.indexOf(")", colon);
    if (marker >= 0 && colon > marker && close > colon) {
      const start = Number(message.slice(marker + 8, colon)),
        end = Number(message.slice(colon + 1, close));
      if (
        Number.isSafeInteger(start) &&
        Number.isSafeInteger(end) &&
        start > 0 &&
        end >= start
      ) {
        const location = locateSourceRange(ranges, { start, end });
        if (location !== undefined) {
          culprit = location.module;
          errorLocation = location;
          message =
            location.module +
            ":" +
            String(location.start) +
            ":" +
            String(location.end) +
            ": " +
            message;
        }
      }
    }
    return {
      ok: false,
      error: {
        stage: "lower",
        message,
        ...(culprit === undefined ? {} : { module: culprit }),
        ...(errorLocation === undefined ? {} : { location: errorLocation }),
      },
    };
  }
  const serviceImports: ManagedFunctionEntryBinding[] = [];
  for (const source of serviceSources) {
    if (source === undefined) throw "service source invariant";
    const id = lowered.value.entries.indexOf(source.function),
      fn = lowered.value.module.functions[id];
    if (fn === undefined || fn.import !== true)
      return stageFailure(
        "service-import",
        "service entry is absent from lowering",
      );
    const parameters: ScalarType[] = [];
    for (const slot of fn.parameters) {
      const type = fn.slots[slot ?? -1];
      if (type === undefined)
        return stageFailure("service-import", "missing entry parameter");
      parameters.push(type);
    }
    serviceImports.push({
      function: id,
      name: source.name,
      contract: source.contract,
      parameters,
      returnType: fn.returnType,
    });
  }
  const surfaceRecordWitnesses: number[] = [];
  const identityPlans: IdentityPlan[] = [];
  if (surfacePlans.length !== 0) {
    const loweredModule = lowered.value;
    function surfaceFunction(name: string): FunctionIR | undefined {
      const source = surfaceSources.get(name);
      const index =
        source === undefined ? -1 : loweredModule.entries.indexOf(source);
      return index < 0 ? undefined : loweredModule.module.functions[index];
    }
    for (let index = 0; index < surfacePlans.length; index++) {
      const plan = surfacePlans[index],
        functions = surfaceFunctions[index];
      if (plan === undefined || functions === undefined)
        throw "surface lowering plan invariant";
      const records: ManagedSurfacePhysicalFacts["records"][number][] = [],
        signatures: ManagedSurfacePhysicalFacts["signatures"][number][] = [];
      for (
        let recordIndex = 0;
        recordIndex < plan.directory.records.length;
        recordIndex++
      ) {
        const expected = plan.directory.records[recordIndex],
          name = plan.records[recordIndex];
        if (expected === undefined || name === undefined)
          throw "surface record mapping invariant";
        const fn = surfaceFunction(name);
        // The witness that addresses this record keeps it through pruning.
        if (fn !== undefined) surfaceRecordWitnesses.push(fn.id);
        let record: number | undefined = undefined;
        for (const block of fn?.blocks ?? []) {
          if (block === undefined) throw "surface identity block invariant";
          for (const op of block.instructions) {
            if (op === undefined)
              throw "surface identity instruction invariant";
            if (op.kind === "record-descriptor-address") record = op.record;
          }
        }
        const layout =
          record === undefined
            ? undefined
            : loweredModule.module.records?.[record];
        if (layout === undefined)
          return stageFailure(
            "surface",
            "missing AOT layout: " + expected.alias,
          );
        identityPlans.push({
          contract: managedSurfaceContract(
            plan.directory.name,
            plan.directory.digest,
            "record",
            recordIndex,
          ),
          shape: {
            role: "record",
            parameters: [],
            returnType: undefined,
            recordLayout: expected.layout,
          },
          record,
          function: undefined,
        });
        for (const alias of [expected.alias, ...expected.aliases]) {
          if (alias === undefined) throw "surface record alias invariant";
          records.push({ alias, layout });
        }
      }
      for (const expected of plan.directory.signatures) {
        if (expected === undefined) throw "surface signature invariant";
        const name = functions[expected.function],
          fn = name === undefined ? undefined : surfaceFunction(name);
        if (fn === undefined)
          return stageFailure("surface", "missing AOT ABI: " + expected.alias);
        identityPlans.push({
          contract: managedSurfaceContract(
            plan.directory.name,
            plan.directory.digest,
            "fn",
            plan.directory.signatures.indexOf(expected),
          ),
          shape: {
            role: "signature",
            parameters: expected.parameters,
            returnType: expected.returnType,
          },
          record: undefined,
          function: fn.id,
        });
        const parameters: ScalarType[] = [];
        for (const slot of fn.parameters) {
          if (slot === undefined) throw "surface parameter invariant";
          const type = fn.slots[slot];
          if (type === undefined)
            return stageFailure("surface", "missing AOT parameter");
          parameters.push(type);
        }
        for (const alias of [expected.alias, ...expected.aliases]) {
          if (alias === undefined) throw "surface signature alias invariant";
          signatures.push({ alias, parameters, returnType: fn.returnType });
        }
      }
      const state = surfaceRuntimes[index];
      if (state === undefined) throw "surface runtime state invariant";
      const runtimes = materializeManagedRuntimeProviders(
        state.names,
        (name: string) => {
          const source = runtimeSources.get(name),
            id =
              source === undefined ? -1 : loweredModule.entries.indexOf(source),
            fn = id < 0 ? undefined : loweredModule.module.functions[id];
          if (fn === undefined) return undefined;
          const parameters: ScalarType[] = [];
          for (const slot of fn.parameters) {
            if (slot === undefined) throw "runtime parameter invariant";
            const type = fn.slots[slot];
            if (type === undefined) return undefined;
            parameters.push(type);
          }
          return { parameters, returnType: fn.returnType };
        },
      );
      if (!runtimes.ok) return stageFailure("surface", runtimes.error);
      const runtimeTargets: string[] = [];
      for (const provider of state.names.providers) {
        if (provider === undefined) throw "service runtime provider invariant";
        for (const name of provider.targets) {
          if (name === undefined) throw "service runtime target invariant";
          runtimeTargets.push(name);
        }
      }
      let runtimeSlot = 0;
      for (const provider of plan.directory.runtimes) {
        if (provider === undefined) throw "service provider invariant";
        for (const operation of provider.operations) {
          if (operation === undefined) throw "service operation invariant";
          const name = runtimeTargets[runtimeSlot],
            source = name === undefined ? undefined : runtimeSources.get(name),
            id =
              source === undefined ? -1 : loweredModule.entries.indexOf(source);
          if (id < 0)
            return stageFailure(
              "surface",
              "missing native service runtime entry",
            );
          identityPlans.push({
            contract: managedSurfaceContract(
              plan.directory.name,
              plan.directory.digest,
              "runtime",
              runtimeSlot,
            ),
            shape: {
              role: "function-entry",
              parameters: operation.parameters,
              returnType: operation.returnType,
            },
            record: undefined,
            function: id,
          });
          runtimeSlot++;
        }
      }
      const agreement = verifyManagedSurfacePhysicalAgreement(plan.directory, {
        records,
        signatures,
        runtimes: runtimes.value,
      });
      if (!agreement.ok) return stageFailure("surface", agreement.error);
    }
  }
  // Resolve by the exported declaration identity after module linking, never by
  // source spelling alone. Host and managed capabilities share this lookup.
  function runtimeEntry(module: string, name: string): number | undefined {
    if (!runtimeNamespacesByModule.has(module)) return undefined;
    const exported = valueExportByKey.get(module + "\0" + name);
    if (exported === undefined) return undefined;
    const declaration = topLevelFunctionDeclByName.get(exported.linkedName);
    if (declaration === undefined) return undefined;
    const fn = topLevelFunctionByNode.get(declaration);
    if (fn === undefined) return undefined;
    return entryIndexByFunctionId.get(fn.id);
  }
  const hostBindings: HostBinding[] = [];
  for (const binding of request.hostBindings ?? []) {
    if (binding === undefined) throw "native host binding invariant";
    if (!runtimeNamespacesByModule.has(binding.module))
      return stageFailure(
        "host",
        "host bindings require a declared runtime module",
      );
    const index = runtimeEntry(binding.module, binding.name);
    if (index === undefined)
      return stageFailure(
        "host",
        "host bindings require a module entry exported by a declared runtime: " +
          binding.name,
      );
    hostBindings.push({ function: index, operation: binding.operation });
  }
  const foreignBindings: ForeignBinding[] = [];
  for (const binding of request.foreignBindings ?? []) {
    if (binding === undefined) throw "native foreign binding invariant";
    const index = runtimeEntry(binding.module, binding.name);
    if (index === undefined)
      return stageFailure(
        "host",
        "foreign bindings require a module entry exported by a declared runtime: " +
          binding.name,
      );
    const declaration = foreignDeclaration(
      request.foreignLibraries ?? [],
      binding.library,
      binding.declaration,
    );
    if (declaration === undefined)
      return stageFailure(
        "host",
        "unknown foreign declaration " +
          binding.library +
          " " +
          binding.declaration,
      );
    foreignBindings.push({ function: index, call: foreignCall(declaration) });
  }
  for (const binding of request.foreignMemoryBindings ?? []) {
    if (binding === undefined) throw "native foreign memory binding invariant";
    const index = runtimeEntry(binding.module, binding.name);
    if (index === undefined)
      return stageFailure(
        "host",
        "foreign memory bindings require a module entry exported by a declared runtime: " +
          binding.name,
      );
    const operation = binding.operation;
    if (
      operation === "call-direct-scalar" ||
      operation === "call-direct-bytes"
    ) {
      const signature = binding.staticSignature;
      if (signature === undefined)
        return stageFailure(
          "host",
          "direct FFI call requires a fixed prototype",
        );
      const operands: ForeignOperand[] = signature.parameters.map(
        (_parameter): ForeignOperand =>
          operation === "call-direct-bytes" ? "bytes" : "number",
      );
      foreignBindings.push({
        function: index,
        call: {
          symbol: binding.name,
          signature,
          operands,
          result: signature.result.kind === "void" ? "void" : "number",
          indirect: true,
        },
      });
      continue;
    }
    if (operation === "call-static-scalar") {
      const signature = binding.staticSignature;
      if (signature === undefined)
        return stageFailure(
          "host",
          "static FFI call requires a fixed prototype",
        );
      foreignBindings.push({
        function: index,
        call: dynamicScalarCall(false, signature),
      });
      continue;
    }
    foreignBindings.push(
      operation === "call" ||
        operation === "call-callbacks" ||
        operation === "call-scalar" ||
        operation === "call-scalar-callbacks"
        ? {
            function: index,
            call:
              operation === "call-scalar" ||
              operation === "call-scalar-callbacks"
                ? dynamicScalarCall(operation === "call-scalar-callbacks")
                : dynamicForeignCall(operation === "call-callbacks"),
          }
        : {
            function: index,
            memory: {
              operation,
              type: { kind: "void" },
              offset: 0,
              minimum: 0,
              callback: binding.staticSignature,
            },
          },
    );
  }
  for (const library of request.foreignLibraries ?? []) {
    if (library === undefined) throw "foreign library invariant";
    if (!runtimeNamespacesByModule.has(library.id)) continue;
    for (const stub of library.stubs) {
      if (stub === undefined) throw "foreign stub invariant";
      const index = runtimeEntry(library.id, stub.name);
      if (index === undefined)
        return stageFailure("host", "missing foreign stub " + stub.name);
      foreignBindings.push({
        function: index,
        call: stub.call,
        memory: stub.memory,
      });
    }
  }
  for (const binding of foreignBindings) {
    if (binding === undefined) throw "foreign binding invariant";
    if (hostBindings.some((item) => item.function === binding.function))
      return stageFailure(
        "host",
        "function has conflicting host and foreign bindings",
      );
  }
  const weakBindings: WeakBinding[] = [];
  for (const binding of request.weakBindings ?? []) {
    if (binding === undefined) throw "native weak binding invariant";
    const index = runtimeEntry(binding.module, binding.name);
    if (index === undefined)
      return stageFailure(
        "weak",
        "weak bindings require a module entry exported by a declared runtime: " +
          binding.name,
      );
    if (hostBindings.some((item) => item.function === index))
      return stageFailure(
        "weak",
        "function has conflicting host and weak bindings",
      );
    weakBindings.push({ function: index, operation: binding.operation });
  }
  const hostIdentities: { readonly function: number }[] = [];
  for (const binding of hostBindings) {
    if (binding === undefined) throw "host binding invariant";
    hostIdentities.push({ function: binding.function });
  }
  for (const binding of weakBindings) {
    if (binding === undefined) throw "weak binding invariant";
    hostIdentities.push({ function: binding.function });
  }
  for (const binding of foreignBindings) {
    if (binding === undefined) throw "foreign binding invariant";
    hostIdentities.push({ function: binding.function });
  }
  const authority = rejectHostRuntimeEntries(
    functionAddressBindings,
    lowered.value.entries,
    hostIdentities,
  );
  if (!authority.ok) return stageFailure("surface", authority.error);
  const hostBound = bindHostOperations(lowered.value.module, hostBindings);
  if (!hostBound.ok) return stageFailure("host", hostBound.error);
  const hosted = bindForeignCalls(hostBound.value, foreignBindings);
  if (!hosted.ok) return stageFailure("host", hosted.error);
  const weak = bindWeakOperations(hosted.value, weakBindings);
  if (!weak.ok) return stageFailure("weak", weak.error);
  const workerModules = request.workerModules;
  const workerFunctions =
    workerModules === undefined ? undefined : new Set<string>();
  let functionBindingByNode: KeyIndex<SyntaxSpan, BoundBinding> | undefined;
  function getFunctionBindingByNode(): KeyIndex<SyntaxSpan, BoundBinding> {
    if (functionBindingByNode !== undefined) return functionBindingByNode;
    const table = createKeyIndex<SyntaxSpan, BoundBinding>(syntaxHash);
    for (const candidate of nativeChecked.bindings.bindings) {
      if (
        candidate !== undefined &&
        candidate.kind === "function" &&
        table.get(candidate.node) === undefined
      )
        table.set(candidate.node, candidate);
    }
    functionBindingByNode = table;
    return table;
  }
  if (workerModules !== undefined && workerFunctions !== undefined) {
    const bindingByNode = getFunctionBindingByNode();
    for (const fn of nativeChecked.bindings.functions) {
      if (fn === undefined) throw "worker function invariant";
      const origin = locateSourceRange(ranges, fn.node);
      if (origin === undefined || !workerModules.includes(origin.module))
        continue;
      const binding = bindingByNode.get(fn.node);
      workerFunctions.add(
        binding === undefined ? "closure_" + fn.id : binding.name + "$" + fn.id,
      );
    }
    if (workerFunctions.size === 0)
      return stageFailure("worker", "worker modules have no managed functions");
  }
  /** `module:sourceName` (closures: `module:closure@offset`) of each
   * generated function name, for debug symbols and diagnostics. */
  function functionSourceNames(): FunctionSourceNames {
    const originalNames = new Map<string, string>(),
      variables = new Map<string, string>();
    const positions = new Map<string, SourcePosition>();
    const names = new Map<string, string>();
    for (const source of requestModules(request)) {
      if (source === undefined) throw "debug source invariant";
      const position = source.sourcePosition;
      if (position === undefined) positions.delete(source.id);
      else positions.set(source.id, position);
      const boundSource = bindModule(source.module, typedGlobals);
      // Modules outside the typed globals (JavaScript compiled with general
      // semantics) keep generated function names.
      if (!boundSource.ok) continue;
      for (const binding of boundSource.value.bindings) {
        if (binding === undefined) throw "debug binding invariant";
        const key =
          source.id + ":" + binding.node.start + ":" + binding.node.end;
        if (binding.kind === "function") originalNames.set(key, binding.name);
        variables.set(key, binding.name);
      }
    }
    const bindingByNode = getFunctionBindingByNode();
    for (const fn of nativeChecked.bindings.functions) {
      if (fn === undefined) throw "debug function invariant";
      const binding = bindingByNode.get(fn.node);
      const generated =
        binding === undefined ? "closure_" + fn.id : binding.name + "$" + fn.id;
      const origin = locateSourceRange(ranges, fn.node);
      if (origin !== undefined) {
        const sourceName =
          originalNames.get(
            origin.module + ":" + origin.start + ":" + origin.end,
          ) ?? "closure@" + origin.start;
        names.set(generated, origin.module + ":" + sourceName);
      }
    }
    return { names, variables, positions };
  }
  const observer = request.optimizationObserver;
  const describeSources =
    (observer !== undefined && observer.functionNames !== undefined) ||
    request.debugSymbols === true ||
    request.stackTraces === true ||
    request.symbols === true;
  // Dense list lowering keys each entry by its source declaration; the
  // checked program is unavailable once this front end returns.
  let referenceLists: ReferenceListPlan | undefined = undefined;
  if (
    request.denseReferenceLists &&
    surfacePlans.length === 0 &&
    request.closedProgram &&
    invocation >= 0 &&
    request.optimization !== "none"
  ) {
    const nativeIds = new Uint32Array(nativeChecked.bindings.functions.length);
    for (let i = 0; i < entries.length; i++) {
      const id = entries[i];
      if (id === undefined) throw "list native entry invariant";
      nativeIds[id] = i + 1;
    }
    function nativeId(source: number): number {
      return (nativeIds[source] ?? 0) - 1;
    }
    const bindings: ReferenceListRuntime[] = [];
    for (const binding of checkedProgram.options.lists ?? []) {
      if (binding === undefined) throw "list binding invariant";
      const runtime = binding.runtime,
        fn = nativeChecked.bindings.functions[runtime.create];
      const origin =
        fn === undefined ? undefined : locateSourceRange(ranges, fn.node);
      if (
        origin === undefined ||
        runtimeNamespacesByModule.get(origin.module) !== "sparse-list"
      )
        continue;
      const has = runtime.has,
        remove = runtime.delete,
        resize = runtime.resize;
      if (has === undefined || remove === undefined || resize === undefined)
        continue;
      bindings.push({
        create: nativeId(runtime.create),
        read: nativeId(runtime.read),
        write: nativeId(runtime.write),
        push: nativeId(runtime.push),
        length: nativeId(runtime.length),
        has: nativeId(has),
        delete: nativeId(remove),
        resize: nativeId(resize),
      });
    }
    const origins: (string | undefined)[] = [];
    for (let id = 0; id < entries.length; id++) {
      const source = entries[id],
        fn =
          source === undefined
            ? undefined
            : nativeChecked.bindings.functions[source];
      const origin =
        fn === undefined ? undefined : locateSourceRange(ranges, fn.node);
      origins.push(
        origin === undefined
          ? undefined
          : origin.module + ":" + origin.start + ":" + origin.end,
      );
    }
    referenceLists = { bindings, origins };
  }
  return {
    ok: true,
    value: {
      ir: { module: weak.value },
      ranges,
      initializer,
      invocation,
      serviceImports,
      identityPlans,
      surfaceRecordWitnesses,
      surfacePlans,
      surfaceRuntimes,
      sourceNames: describeSources ? functionSourceNames() : undefined,
      ...(workerFunctions === undefined ? {} : { workerFunctions }),
      referenceLists,
    },
  };
}
/** Lowers dense reference lists (bundled SparseList semantics) in the
 * program's IR. A separate frame keeps the pre-lowering IR collectable. */
function lowerProgramReferenceLists(
  program: TypedProgram,
  lists: ReferenceListPlan,
  remark: ((remark: OptimizationRemark) => void) | undefined,
  recordPass: (statistics: PassStatistics, after: ModuleIR) => boolean,
): void {
  const representation = program.ir.module,
    bindings = lists.bindings,
    origins = lists.origins;
  if (bindings.length === 0) return;
  const aliasKeys: (string | undefined)[] = [];
  function aliasLayout(id: number): string {
    const cached = aliasKeys[id];
    if (cached !== undefined) return cached;
    const fn = representation.functions[id];
    if (fn === undefined) return "missing";
    let key = "" + fn.returnType;
    for (const p of fn.parameters) {
      if (p === undefined) throw "list parameter invariant";
      const type = fn.slots[p];
      if (type === undefined) throw "list slot invariant";
      key = key + ":" + type;
    }
    const reachable = traceModuleReferences(representation, [id]);
    if (reachable === undefined) return "unproved:" + id;
    for (let layout = 0; layout < reachable.records.length; layout++)
      if (reachable.records[layout] === 1) key = key + ":" + layout;
    aliasKeys[id] = key;
    return key;
  }
  const aliases: ReferenceListAlias[] = [];
  const known = new Map<string, number>(),
    listOrigins = new Set<string>();
  for (const binding of bindings) {
    if (binding === undefined) throw "list binding invariant";
    for (const id of [
      binding.create,
      binding.read,
      binding.write,
      binding.push,
      binding.length,
      binding.has,
      binding.delete,
      binding.resize,
    ]) {
      if (id === undefined) throw "list method invariant";
      const origin = origins[id];
      if (origin !== undefined) {
        listOrigins.add(origin);
        const key = origin + ":" + aliasLayout(id);
        if (!known.has(key)) known.set(key, id);
      }
    }
  }
  for (let id = 0; id < origins.length; id++) {
    const origin = origins[id];
    if (origin === undefined || !listOrigins.has(origin)) continue;
    const canonical = known.get(origin + ":" + aliasLayout(id));
    if (canonical !== undefined && canonical !== id)
      aliases.push({ function: id, canonical });
  }
  const declinePrefix = "dense reference lists declined: ";
  let declineReason: string | undefined;
  const captureRemark = (entry: OptimizationRemark): void => {
    if (entry.outcome === "missed" && entry.message.startsWith(declinePrefix))
      declineReason = entry.message.slice(declinePrefix.length);
    if (remark !== undefined) remark(entry);
  };
  const loweredLists = lowerReferenceLists(
    representation,
    bindings,
    [program.initializer, program.invocation],
    referenceListWorkBudget(representation),
    aliases,
    captureRemark,
  );
  if (loweredLists === undefined) {
    recordPass(
      {
        phase: "scalar",
        pass: "dense-reference-lists",
        visited: 0,
        rewritten: 0,
        skipped: bindings.length,
        fallbacks: 1,
        ...(declineReason === undefined ? {} : { reason: declineReason }),
      },
      representation,
    );
    return;
  }
  program.ir.module = loweredLists.module;
  recordPass(
    {
      phase: "scalar",
      pass: "dense-reference-lists",
      visited: loweredLists.work,
      rewritten: loweredLists.rewritten,
    },
    program.ir.module,
  );
}
/** Replace the optimization owner's module so original bodies can be collected
 * before emission. Drop each decoded body as soon as it is packed so peak live
 * memory shrinks monotonically while building the packed store. */
function packEmissionIR(program: ModuleVersion, store: FunctionStore): void {
  const functions: FunctionIR[] = program.module.functions.slice();
  program.module = { ...program.module, functions };
  for (let index = 0; index < functions.length; index++) {
    const fn = functions[index];
    if (fn === undefined) throw "emission function invariant";
    store.put(fn);
    store.release(fn.id);
    functions[index] = functionHeader(fn);
  }
  store.seal();
}

/** Instructions plus blocks: the IR measure for automatic packing. */
function moduleIRSize(module: ModuleIR): number {
  let size = 0;
  for (const fn of module.functions) {
    if (fn === undefined) throw "emission function invariant";
    for (const block of fn.blocks) {
      if (block === undefined) throw "emission block invariant";
      size += 1 + block.instructions.length;
    }
  }
  return size;
}

/** Retire decoded bodies only after the shared analyses have consumed them.
 * During wire packing, each released body is packed into `store` and dropped
 * from `decoded` immediately so decoded IR shrinks as the contiguous wire grows.
 * A later branch-form retry or serial fallback reads the same normalized bodies
 * from `store`. */
function emitPreparedFragments(
  program: ModuleVersion,
  store: FunctionStore,
  options: EmissionOptions,
  plan: FragmentPlan,
): Emission {
  let decoded: (FunctionIR | undefined)[] = [];
  for (const fn of program.module.functions) decoded.push(fn);
  program.module = {
    ...program.module,
    functions: program.module.functions.map(functionHeader),
  };
  let packed = false,
    retiring = false;
  const bodies: EmissionBodies = {
    get: (id: number): FunctionIR => {
      if (packed) return store.get(id);
      const fn = decoded[id];
      if (fn !== undefined) return fn;
      return store.get(id);
    },
    put: (fn: FunctionIR): void => {
      if (packed || (retiring && decoded[fn.id] === undefined)) store.put(fn);
      else decoded[fn.id] = fn;
    },
    release: (id: number): void => {
      if (packed) {
        store.release(id);
        return;
      }
      if (retiring) {
        const fn = decoded[id];
        if (fn !== undefined) {
          store.put(fn);
          decoded[id] = undefined;
          store.release(id);
        }
      }
    },
  };
  return emitModuleFromStore(program.module, bodies, options, {
    ranges: plan.ranges,
    packets: plan.packets,
    execute: plan.execute,
    beforePack: (): void => {
      retiring = true;
    },
    afterPreparation: (): void => {
      if (packed) return;
      for (let id = 0; id < decoded.length; id++) {
        const fn = decoded[id];
        if (fn !== undefined) {
          store.put(fn);
          decoded[id] = undefined;
        }
      }
      store.seal();
      decoded = [];
      store.releaseAll();
      retiring = false;
      packed = true;
      plan.afterPreparation?.();
    },
  });
}

function emitProgram(
  program: ModuleVersion,
  storage: BuildStorage | undefined,
  options: EmissionOptions,
): Emission {
  // Small programs keep bodies decoded in memory: every emitter sweep would
  // otherwise decode each body again. Large ones pack unless told otherwise.
  const selected = emissionStorage(storage, moduleIRSize(program.module));
  if (selected === undefined) return emitModule(program.module, options);
  const store = createEmissionStore(selected);
  try {
    const planFragments = selected.planFragments;
    if (planFragments !== undefined)
      return emitPreparedFragments(
        program,
        store,
        options,
        planFragments(program.module),
      );
    packEmissionIR(program, store);
    return emitModuleFromStore(program.module, store, options);
  } finally {
    store.close();
  }
}

function lowerX64Program(
  source: CompileRequest,
  invokeDirectly: boolean,
  onGeneralFallback?: (modules: readonly string[], reason: string) => void,
): TypedLowering {
  const typed = compileWithTypedWorkerEntry<TypedProgram>(
    source,
    (input): TypedLowering => {
      const prepared = withTypedNodeFfiRealm(input);
      return lowerTypedWithProgramRealm(
        prepared,
        prepared.nodeFfiRealmModules,
        invokeDirectly,
      );
    },
    (fallback: GeneralFallback): void =>
      onGeneralFallback?.(fallback.modules, fallback.reason),
  );
  const lowering = source.generalLowering;
  if (
    typed.ok ||
    lowering === undefined ||
    typed.error.preventsFallback === true
  )
    return typed;
  const general = compileGeneralProgram<TypedProgram>(
    source,
    lowering,
    typed.error,
    (program, realmTypeofModules): TypedLowering =>
      lowerTypedWithProgramRealm(program, realmTypeofModules),
  );
  if (!general.ok) return general;
  if (onGeneralFallback !== undefined)
    onGeneralFallback(general.fallback.modules, general.fallback.reason);
  return { ok: true, value: general.value };
}

/** Use the normal typed linker and scalar IR for a closed hosted x86-64
 * application. The AArch64 Compilation contract carries backend-specific
 * metadata; keep the x86-64 emitter and entry linker on their own boundary. */
export function compileX64HostedProgram(
  request: CompileRequest,
  host: PosixHostFacts,
  options: {
    readonly runtime?: true;
    readonly forceFarReach?: boolean;
    readonly jitDebugInterface?: boolean;
    readonly generational?: boolean;
    readonly trustedExecutableCode?: boolean;
    readonly inlineAllocation?: boolean;
    readonly threaded?: boolean;
    readonly nodeWorkerLibrary?: boolean;
    readonly signposts?: readonly X64SignpostSite[];
    readonly allocationProbes?: boolean;
    readonly streamCodePlan?: boolean;
    readonly report?: (stage: string) => void;
    readonly onGeneralFallback?: (
      modules: readonly string[],
      reason: string,
    ) => void;
  } = {},
): CompilationFailure | CompiledX64HostedProgram {
  const selected =
    options.runtime === true ? request : selectX64ForeignRuntime(request);
  if (typeof selected === "string") return stageFailure("foreign", selected);
  const needSourceNames =
    request.debugSymbols === true || options.signposts !== undefined;
  const lowered = lowerX64Program(
    withForeignRuntimes(
      {
        ...request,
        // Recorded in managed-surface directories (the x86-64 emitter takes the
        // policy from options.generational).
        generationalBarriers: options.generational === true,
        moduleLoader: selected.moduleLoader,
        modules: selected.modules,
        symbols: needSourceNames,
      },
      true,
    ),
    options.runtime !== true && options.threaded !== true,
    options.onGeneralFallback,
  );
  if (!lowered.ok) return lowered;
  const program = lowered.value;
  const lists = program.referenceLists;
  program.referenceLists = undefined;
  if (!needSourceNames) program.ranges = [];
  if (lists !== undefined)
    lowerProgramReferenceLists(
      program,
      lists,
      undefined,
      (_stats, _module) => false,
    );
  const entry = program.ir.module.functions[program.invocation];
  if (entry === undefined)
    return stageFailure("entry", "linux-x86_64: missing entry");
  const returnType = entry.returnType;
  if (options.runtime === true) {
    const workspaces: readonly ScalarType[] = [
      "Uint32Array",
      "Uint32Array",
      "Uint32Array",
      "Float64Array",
      "Uint8Array",
      "Uint32Array",
      "Float64Array",
    ];
    if (
      returnType !== "reference" ||
      entry.parameters.length !== 8 + workspaces.length ||
      entry.parameters.some(
        (slot, index) =>
          slot === undefined ||
          entry.slots[slot] !== (index < 8 ? "number" : workspaces[index - 8]),
      )
    )
      return stageFailure(
        "entry",
        "linux-x86_64: invalid collector initializer signature",
      );
  } else if (
    returnType !== "number" &&
    returnType !== "boolean" &&
    returnType !== "void" &&
    returnType !== "general"
  )
    return stageFailure(
      "entry",
      "linux-x86_64: expected a Number, Boolean, void or general entry",
    );
  if (
    options.threaded === true &&
    (entry.parameters.length !== (options.nodeWorkerLibrary === true ? 2 : 1) ||
      entry.parameters.some(
        (slot) => slot === undefined || entry.slots[slot] !== "number",
      ))
  )
    return stageFailure(
      "entry",
      "linux-x86_64: threaded entry parameters must match the selected worker host",
    );
  const managed =
    program.serviceImports.length !== 0 || program.surfacePlans.length !== 0;
  const openRecords =
    program.serviceImports.length === 0 && program.surfacePlans.length !== 0
      ? openSurfaceRecords(program.identityPlans)
      : undefined;
  if (managed && request.closedProgram && request.optimization !== "none") {
    const reachable = pruneProgramEntries(program, program.ir.module);
    if (reachable !== undefined) program.ir.module = reachable.module;
  } else if (!managed) {
    // Keep the remapped module and release the superseded version before
    // optimization. The native compiler's managed heap is bounded.
    const reachable = pruneModuleReferences(
      program.ir.module,
      [program.invocation],
      unboundedWork,
    );
    if (reachable !== undefined) {
      program.invocation =
        (reachable.functionIds[program.invocation] ?? program.invocation + 1) -
        1;
      program.ir.module = reachable.module;
    }
  }
  const reportIR = request.onScalarIR,
    initial = reportIR === undefined ? undefined : program.ir.module;
  options.report?.("optimize");
  if (request.optimization !== "none")
    optimizeModuleVersion(program.ir, unboundedWork, {
      closedRecords: !managed || openRecords !== undefined,
      ...(openRecords === undefined ? {} : { openRecords }),
      entryFunctions: programEntryRoots(program),
      closedCalls: !managed,
      devirtualizeClosures: true,
      localOnly: request.optimization === "compact",
      ...interruptibleInlining(program.workerFunctions),
    });
  if (managed && request.closedProgram && request.optimization !== "none") {
    const reachable = pruneProgramEntries(program, program.ir.module);
    if (reachable !== undefined) program.ir.module = reachable.module;
  } else if (!managed && program.workerFunctions === undefined) {
    // Prune functions that became unreachable after inlining and release the
    // superseded module before x86-64 emission (matching the arm64 pipeline).
    const reachable = pruneModuleReferences(
      program.ir.module,
      [program.invocation],
      unboundedWork,
    );
    if (reachable !== undefined) {
      program.invocation =
        (reachable.functionIds[program.invocation] ?? program.invocation + 1) -
        1;
      program.ir.module = reachable.module;
    }
  }
  const invocation = program.invocation;
  if (reportIR !== undefined && initial !== undefined) {
    reportIR("lowered", initial);
    reportIR("optimized", program.ir.module);
  }
  const sourceNames = program.sourceNames;
  if (needSourceNames && sourceNames === undefined)
    throw "x64 foreign source names invariant";
  const signposts: X64SignpostSite[] = [];
  if (sourceNames !== undefined)
    for (const fn of program.ir.module.functions) {
      if (fn === undefined) throw "x64 signpost function invariant";
      // Devirtualization gives a closure a direct twin with the same source
      // and the same positional arguments, followed by its environment.
      const name = stripDirectTwinSuffix(fn.name);
      const source = sourceNames.names.get(name);
      if (source === undefined) continue;
      sourceNames.names.set(fn.name, source);
      const site = options.signposts?.find(
        (item) => item !== undefined && item.name === source,
      );
      if (site !== undefined) signposts.push({ ...site, name: fn.name });
    }
  const recordWitnesses: number[] = [],
    functionWitnesses: number[] = [];
  for (const plan of program.identityPlans) {
    if (plan === undefined) throw "service identity plan invariant";
    const record = plan.record,
      fn = plan.function;
    if (record !== undefined) recordWitnesses.push(record);
    if (fn !== undefined) functionWitnesses.push(fn);
  }
  options.report?.("emit");
  const emitFunctions: FunctionIR[] | undefined =
    reportIR === undefined ? program.ir.module.functions.slice() : undefined;
  const emitInput: ModuleIR =
    emitFunctions === undefined
      ? program.ir.module
      : { ...program.ir.module, functions: emitFunctions };
  if (emitFunctions !== undefined)
    program.ir.module = { ...program.ir.module, functions: [] };
  const releaseFunction =
    emitFunctions === undefined
      ? undefined
      : (id: number): void => {
          const fn = emitFunctions[id];
          if (fn !== undefined) emitFunctions[id] = functionHeader(fn);
        };
  const emitted = emitX64(
    emitInput,
    host,
    options.generational === true,
    options.inlineAllocation !== false,
    request.debugSymbols === true,
    signposts,
    options.allocationProbes === true,
    options.forceFarReach === true,
    managed
      ? {
          mode: "service",
          bindings: {
            version: 1,
            signatures: [],
            functions: program.serviceImports,
          },
          records: recordWitnesses,
          functions: functionWitnesses,
        }
      : undefined,
    options.jitDebugInterface === true,
    program.workerFunctions,
    options.trustedExecutableCode === true,
    releaseFunction,
    options.streamCodePlan === true && !managed,
  );
  if (!emitted.ok) {
    const message = emitted.error.message;
    return stageFailure(
      "emit",
      "linux-x86_64: " +
        (message.startsWith("x86-64 scalar: ")
          ? message.slice("x86-64 scalar: ".length)
          : message),
    );
  }
  const lines: SourceLineRange[] = [];
  const serviceIdentities: NativeServiceBinding[] = [];
  const native = emitted.value;
  const brand = native.functionDescriptor;
  if (program.surfacePlans.length !== 0 && brand !== undefined)
    serviceIdentities.push({
      name: "tint.function.v1",
      contract: "tint.function.v1",
      role: "function-brand",
      parameters: [],
      returnType: undefined,
      metadataOffset: brand.offset,
    });
  for (const plan of program.identityPlans) {
    if (plan === undefined) throw "service identity plan invariant";
    const record = plan.record,
      fn = plan.function;
    const metadata =
      plan.shape.role === "record"
        ? native.records.find(
            (item) => item !== undefined && item.record === record,
          )
        : native.signatures.find(
            (item) => item !== undefined && item.functions.includes(fn ?? -1),
          );
    if (metadata === undefined) continue;
    const entry = fn === undefined ? undefined : native.functions[fn];
    serviceIdentities.push({
      ...plan.shape,
      name: plan.contract,
      contract: plan.contract,
      metadataOffset: metadata.offset,
      ...(plan.shape.role !== "function-entry" || entry === undefined
        ? {}
        : { entryOffset: entry.offset }),
    });
  }
  const parameterNames = new Map<string, string>();
  if (request.debugSymbols === true && sourceNames !== undefined)
    for (const fn of emitted.value.functions) {
      if (fn === undefined) throw "x64 debug function invariant";
      for (const parameter of fn.frame?.parameters ?? []) {
        if (parameter === undefined) throw "x64 debug parameter invariant";
        const origin = locateSourceRange(program.ranges, parameter);
        if (origin === undefined) continue;
        const name = sourceNames.variables.get(
          origin.module + ":" + origin.start + ":" + origin.end,
        );
        if (name !== undefined)
          parameterNames.set(
            String(fn.id) + ":" + String(parameter.frameOffset),
            name,
          );
      }
    }
  if (sourceNames !== undefined)
    for (const span of emitted.value.sourceRanges) {
      if (span === undefined) throw "x64 source range invariant";
      const origin = locateSourceRange(program.ranges, span);
      if (origin === undefined) continue;
      const locate = sourceNames.positions.get(origin.module);
      const position = locate === undefined ? undefined : locate(origin.start);
      if (position === undefined) continue;
      lines.push({
        offset: span.offset,
        byteLength: span.byteLength,
        file: origin.module,
        line: position.line,
        column: position.column,
      });
    }
  const managedSurfaces = publishedManagedSurfaces(
    program.surfacePlans,
    program.surfaceRuntimes,
  );
  return {
    ok: true,
    native: emitted.value,
    invocation,
    returnType,
    lines,
    functionNames:
      sourceNames === undefined ? new Map<string, string>() : sourceNames.names,
    parameterNames,
    serviceIdentities,
    ...(managedSurfaces === undefined ? {} : { managedSurfaces }),
  };
}
function publishedManagedSurfaces(
  surfacePlans: readonly ManagedSurfaceAOTPlan[],
  surfaceRuntimes: readonly ManagedSurfaceRuntimeExports[],
): readonly PublishedManagedSurface[] | undefined {
  if (surfacePlans.length === 0) return undefined;
  const published: PublishedManagedSurface[] = [];
  for (let index = 0; index < surfacePlans.length; index++) {
    const plan = surfacePlans[index];
    if (plan === undefined) throw "published surface invariant";
    const stubs = surfaceRuntimes[index]?.entries.stubs;
    published.push({
      name: plan.directory.name,
      digest: plan.directory.digest,
      directory: plan.directory,
      signatures: plan.directory.signatures.length,
      records: plan.directory.records.length,
      runtimeSlots: surfaceRuntimes[index]?.entries.slots.length ?? 0,
      runtimeTargets: stubs?.entries.length ?? 0,
      runtimeSignatures:
        (stubs?.declarations.length ?? 0) - (stubs?.entries.length ?? 0),
    });
  }
  return published;
}

/** Record layout IDs exposed to dynamically compiled code through published
 * managed surfaces. Records outside this set are only constructed and mutated
 * by AOT code in this module. */
function openSurfaceRecords(
  identityPlans: readonly IdentityPlan[],
): ReadonlySet<number> {
  const open = new Set<number>();
  for (const plan of identityPlans) {
    if (plan === undefined) throw "service identity plan invariant";
    const record = plan.record;
    if (record !== undefined) open.add(record);
  }
  return open;
}

interface PreparedTypedProgram {
  readonly program: TypedProgram;
  readonly storage: BuildStorage | undefined;
  readonly emissionOptions: EmissionOptions;
  readonly finalize: (native: Emission) => Compilation;
}

function rangeIRWeights(
  module: ModuleIR,
  ranges: readonly EmissionRange[],
): number[] {
  const weights: number[] = [];
  for (const range of ranges) {
    if (range === undefined) throw "emission range invariant";
    let weight = 0;
    for (let id = range.first; id < range.end; id++) {
      const fn = module.functions[id];
      if (fn === undefined) continue;
      for (const block of fn.blocks) {
        if (block === undefined) continue;
        weight += 1 + block.instructions.length;
      }
    }
    weights.push(weight);
  }
  return weights;
}

function openPreparedProgramEmission(
  prepared: PreparedTypedProgram,
  storage: BuildStorage | undefined,
  plan: PreparedEmissionPlan,
): OpenedNativeProgramEmission {
  const program = prepared.program.ir;
  const ranges = plan.planRanges(program.module);
  const rangeWeights = rangeIRWeights(program.module, ranges);
  // Only allocate a separate IR spill store when the caller explicitly requests
  // one; the parallel emission coordinator already keeps the packed wire bytes
  // available for serial fallback and otherwise avoids double-encoding bodies.
  const store: FunctionStore | undefined =
    storage !== undefined && storage.policy !== "memory"
      ? createEmissionStore(storage)
      : undefined;
  let closed = false;
  function closeStore(): void {
    if (closed) return;
    closed = true;
    if (store !== undefined) store.close();
  }
  try {
    let decoded: (FunctionIR | undefined)[] = [];
    for (const fn of program.module.functions) decoded.push(fn);
    program.module = {
      ...program.module,
      functions: program.module.functions.map(functionHeader),
    };
    let packed = false,
      retiring = false;
    const bodies: EmissionBodies = {
      get: (id: number): FunctionIR => {
        if (packed) {
          if (store !== undefined) return store.get(id);
          throw "prepared function body already retired";
        }
        const fn = decoded[id];
        if (fn !== undefined) return fn;
        if (store !== undefined) return store.get(id);
        throw "prepared function body already retired";
      },
      put: (fn: FunctionIR): void => {
        if (packed || (retiring && decoded[fn.id] === undefined)) {
          if (store !== undefined) store.put(fn);
          else throw "prepared function body already retired";
        } else decoded[fn.id] = fn;
      },
      release: (id: number): void => {
        if (packed) {
          if (store !== undefined) store.release(id);
          return;
        }
        if (retiring) {
          const fn = decoded[id];
          if (fn !== undefined) {
            if (store !== undefined) store.put(fn);
            decoded[id] = undefined;
            if (store !== undefined) store.release(id);
          }
        }
      },
    };
    const afterPreparation = plan.afterPreparation;
    const start = openPreparedEmission(
      program.module,
      bodies,
      prepared.emissionOptions,
      ranges,
      plan.packets,
      (): void => {
        retiring = true;
      },
      (): void => {
        if (packed) return;
        for (let id = 0; id < decoded.length; id++) {
          const fn = decoded[id];
          if (fn !== undefined) {
            if (store !== undefined) store.put(fn);
            decoded[id] = undefined;
          }
        }
        if (store !== undefined) store.seal();
        decoded = [];
        if (store !== undefined) store.releaseAll();
        retiring = false;
        packed = true;
        if (afterPreparation !== undefined) afterPreparation();
      },
    );
    if (start.kind === "serial" && !packed && store !== undefined) {
      for (let id = 0; id < decoded.length; id++) {
        const fn = decoded[id];
        if (fn !== undefined) {
          store.put(fn);
          decoded[id] = undefined;
        }
      }
      store.seal();
      decoded = [];
      store.releaseAll();
      retiring = false;
      packed = true;
    }
    return {
      options: prepared.emissionOptions,
      ranges,
      rangeWeights,
      start,
      emitSerial: (): Emission =>
        emitModuleFromStore(program.module, bodies, prepared.emissionOptions),
      finish: (emission: Emission): Compilation => {
        try {
          return prepared.finalize(emission);
        } finally {
          closeStore();
        }
      },
      abort: closeStore,
    };
  } catch (error) {
    closeStore();
    throw error;
  }
}

/** Preserve all managed entry identities while removing unreachable code.
 * Published entries and service units can call the witnessed functions. */
function programEntryRoots(program: TypedProgram): number[] {
  const foreign =
    program.surfacePlans.length !== 0 || program.serviceImports.length !== 0;
  const roots: number[] = [];
  if (program.initializer >= 0) roots.push(program.initializer);
  if (program.invocation >= 0) roots.push(program.invocation);
  if (foreign) {
    for (const plan of program.identityPlans) {
      if (plan === undefined) throw "service identity plan invariant";
      const fn = plan.function;
      if (fn !== undefined) roots.push(fn);
    }
    for (const witness of program.surfaceRecordWitnesses) {
      if (witness === undefined) throw "surface record witness invariant";
      roots.push(witness);
    }
    for (const binding of program.serviceImports) {
      if (binding === undefined) throw "service import invariant";
      roots.push(binding.function);
    }
  }
  return roots;
}
function pruneProgramEntries(
  program: TypedProgram,
  module: ModuleIR,
): ClosedPruning | undefined {
  const foreign =
    program.surfacePlans.length !== 0 || program.serviceImports.length !== 0;
  const roots = programEntryRoots(program);
  const result = pruneClosedModule(module, roots, unboundedWork, foreign);
  if (result === undefined) return undefined;
  for (const plan of program.identityPlans) {
    if (plan === undefined) throw "service identity plan invariant";
    const fn = plan.function,
      record = plan.record;
    if (
      (fn !== undefined && (result.functionIds[fn] ?? 0) === 0) ||
      (record !== undefined && (result.recordIds[record] ?? 0) === 0)
    )
      return undefined;
  }
  const init = result.functionIds[program.initializer],
    entry = result.functionIds[program.invocation];
  if (init === undefined || init === 0 || entry === undefined || entry === 0)
    throw "closed root mapping invariant";
  program.initializer = init - 1;
  program.invocation = entry - 1;
  program.surfaceRecordWitnesses = program.surfaceRecordWitnesses.map(
    (witness): number => (result.functionIds[witness] ?? 0) - 1,
  );
  program.serviceImports = program.serviceImports.map(
    (binding): ManagedFunctionEntryBinding => {
      if (binding === undefined) throw "service import invariant";
      return {
        ...binding,
        function: (result.functionIds[binding.function] ?? 0) - 1,
      };
    },
  );
  for (const plan of program.identityPlans) {
    if (plan === undefined) throw "service identity plan invariant";
    const fn = plan.function,
      record = plan.record;
    if (fn !== undefined) plan.function = (result.functionIds[fn] ?? 0) - 1;
    if (record !== undefined) plan.record = (result.recordIds[record] ?? 0) - 1;
  }
  return result;
}

function prepareTypedProgram(
  request: CompileRequest,
  realmTypeofModules?: ReadonlySet<string>,
):
  | { readonly ok: true; readonly value: PreparedTypedProgram }
  | CompilationFailure {
  // Only the lowered IR and compact source facts outlive the front end.
  const lowered = lowerTypedProgram(request, realmTypeofModules);
  if (!lowered.ok) return { ok: false, error: lowered.error };
  const program = lowered.value,
    ranges = program.ranges,
    surfacePlans = program.surfacePlans,
    surfaceRuntimes = program.surfaceRuntimes,
    identityPlans = program.identityPlans,
    sourceNames = program.sourceNames;
  // Front-end graphs and lowering scratch are now unreachable; let a native
  // coordinator reclaim them before optimization starts.
  const afterLowering = request.afterLowering;
  if (afterLowering !== undefined) afterLowering();
  const passes: PassStatistics[] = [];
  const observer = request.optimizationObserver,
    observePass = observer === undefined ? undefined : observer.pass,
    passLimit = request.optimizationPassLimit;
  /** Remarks with their spans resolved to source files. */
  function locatedRemarks(
    sink: (remark: LocatedRemark) => void,
  ): (remark: OptimizationRemark) => void {
    const byId = new Map<string, SourcePosition>();
    for (const source of requestModules(request)) {
      if (source === undefined) throw "remark source invariant";
      const position = source.sourcePosition;
      if (position === undefined) byId.delete(source.id);
      else byId.set(source.id, position);
    }
    return (remark: OptimizationRemark): void => {
      const origin =
        remark.end > remark.start
          ? locateSourceRange(ranges, {
              start: remark.start,
              end: remark.end,
            })
          : undefined;
      if (origin === undefined) {
        sink({
          pass: remark.pass,
          outcome: remark.outcome,
          function: remark.function,
          start: remark.start,
          end: remark.end,
          message: remark.message,
        });
        return;
      }
      const positionAt = byId.get(origin.module),
        position =
          positionAt === undefined ? undefined : positionAt(origin.start);
      sink({
        pass: remark.pass,
        outcome: remark.outcome,
        function: remark.function,
        start: origin.start,
        end: origin.end,
        message: remark.message,
        file: origin.module,
        ...(position === undefined
          ? {}
          : { line: position.line, column: position.column }),
      });
    };
  }
  const observeBegin = observer === undefined ? undefined : observer.begin,
    observeRemark = observer === undefined ? undefined : observer.remark,
    programRemark =
      observeRemark === undefined ? undefined : locatedRemarks(observeRemark),
    optimizationObserver: OptimizationObserver | undefined =
      observer === undefined
        ? undefined
        : {
            ...(observePass === undefined ? {} : { pass: observePass }),
            ...(programRemark === undefined ? {} : { remark: programRemark }),
            ...(observer.statisticsOnly === true
              ? { statisticsOnly: true }
              : {}),
          };
  /** Reports a compiler-level pass; true when the pass limit is reached. */
  function recordPass(statistics: PassStatistics, after: ModuleIR): boolean {
    passes.push(statistics);
    if (observePass !== undefined)
      observePass({ statistics, module: after, budgetExhausted: false });
    return passLimit !== undefined && passes.length >= passLimit;
  }
  function passesRemaining(): boolean {
    return passLimit === undefined || passes.length < passLimit;
  }
  const observeNames =
    observer === undefined ? undefined : observer.functionNames;
  if (observeNames !== undefined) {
    if (sourceNames === undefined) throw "observed source names invariant";
    observeNames(sourceNames.names);
  }
  if (observeBegin !== undefined) observeBegin(program.ir.module);
  const referenceLists = program.referenceLists;
  program.referenceLists = undefined;
  if (passesRemaining() && referenceLists !== undefined)
    lowerProgramReferenceLists(
      program,
      referenceLists,
      programRemark,
      recordPass,
    );
  function prune(module: ModuleIR): ModuleIR {
    if (
      !request.closedProgram ||
      program.invocation < 0 ||
      request.optimization === "none" ||
      !passesRemaining()
    )
      return module;
    const result = pruneProgramEntries(program, module);
    if (result === undefined) {
      recordPass(
        {
          phase: "scalar",
          pass: "remove-unreachable",
          visited: 0,
          rewritten: 0,
          skipped: module.functions.length,
        },
        module,
      );
      return module;
    }
    recordPass(
      {
        phase: "scalar",
        pass: "remove-unreachable",
        visited: result.work,
        rewritten: result.removedFunctions + result.removedRecords,
      },
      result.module,
    );
    return result.module;
  }
  // AOT is not work-limited: a capped budget silently dropped whole phases
  // (and every pass added later) once the program grew past it.
  // Avoid optimizing unreachable bodies; prune again after inlining removes calls.
  program.ir.module = prune(program.ir.module);
  const reportIR = request.onScalarIR,
    // Analysis tooling alone keeps the unoptimized IR alive.
    reachable = reportIR === undefined ? undefined : program.ir.module;
  // No foreign code (managed surfaces, service callers) enters the program,
  // constructs its records or supplies function values. When only managed
  // surfaces are present (dynamic eval / new Function / ShadowRealm), only the
  // record layouts published through `identityPlans` are open to JITted code;
  // AOT module-export and closure-environment records remain closed.
  const serviceImportCount = request.serviceImports?.length ?? 0;
  const closedWorld =
    request.closedProgram === true &&
    surfacePlans.length === 0 &&
    serviceImportCount === 0;
  const openRecords =
    request.closedProgram === true &&
    surfacePlans.length !== 0 &&
    serviceImportCount === 0
      ? openSurfaceRecords(identityPlans)
      : undefined;
  if (request.optimization !== "none" && passesRemaining()) {
    const optimized = optimizeModuleVersion(program.ir, unboundedWork, {
      devirtualizeClosures: request.closedProgram === true,
      localOnly: request.optimization === "compact",
      closedRecords: closedWorld || openRecords !== undefined,
      ...(openRecords === undefined ? {} : { openRecords }),
      entryFunctions: programEntryRoots(program),
      closedCalls: closedWorld,
      ...interruptibleInlining(program.workerFunctions),
      ...(optimizationObserver === undefined
        ? {}
        : { observer: optimizationObserver }),
      ...(passLimit === undefined
        ? {}
        : { passLimit: passLimit - passes.length }),
      ...(request.functionCohort === undefined ||
      passLimit !== undefined ||
      reportIR !== undefined
        ? {}
        : { functionCohort: request.functionCohort }),
    });
    for (const pass of optimized.passes) {
      if (pass === undefined) throw "optimization pass invariant";
      passes.push(pass);
    }
  }
  program.ir.module = prune(program.ir.module);
  const initializer = program.initializer,
    invocation = program.invocation,
    serviceImports = program.serviceImports;
  if (reportIR !== undefined && reachable !== undefined) {
    reportIR("lowered", reachable);
    reportIR("optimized", program.ir.module);
  }
  // Codegen analyses that still have size limits fall back to conservative
  // code; each fallback is a missed remark and counts in the emission pass.
  let analysisLimits = 0;
  const emissionOptions: EmissionOptions = {
    maxByteLength: Number.MAX_SAFE_INTEGER,
    unboundedAnalysis: request.optimization !== "none",
    fastEmission: request.optimization === "none",
    analysisLimit: (analysis: CodegenAnalysis, fn: FunctionIR): void => {
      analysisLimits++;
      if (programRemark !== undefined)
        programRemark({
          pass: "emit-native-code",
          outcome: "missed",
          function: fn.name,
          start: 0,
          end: 0,
          message:
            analysis +
            " exceeded its size limit (" +
            String(fn.blocks.length) +
            " blocks, " +
            String(fn.slots.length) +
            " slots): conservative code",
        });
    },
    hostABI: request.hostABI ?? darwinAArch64Target.hostABI,
    jsConvert: request.jsConvert === true,
    debugSpans: request.debugSymbols === true || request.stackTraces === true,
    throwTraces: request.stackTraces ?? false,
    operationRanges: request.operationRanges ?? false,
    linearAllocation: request.linearAllocation ?? false,
    generationalBarriers: request.generationalBarriers ?? false,
    trustedExecutableCode: request.trustedExecutableCode === true,
    managedABI:
      serviceImports.length === 0
        ? undefined
        : { version: 1, signatures: [], functions: serviceImports },
    closedRoots:
      request.closedProgram && invocation >= 0 ? [invocation] : undefined,
    formHints: request.emissionFormHints,
    pageAlignedCode: request.pageAlignedCode ?? false,
    forceFarReach: request.forceFarReach === true ? true : undefined,
    workerFunctions: program.workerFunctions,
  };
  function finalize(native: Emission): Compilation {
    const optimizedModule = program.ir.module;
    if (!native.ok) {
      const error = native.error;
      const invalid = optimizedModule.functions.find(
        (fn) => fn !== undefined && fn.id === error.function,
      );
      const location = error.span;
      const origin =
        location === undefined
          ? undefined
          : locateSourceRange(ranges, location);
      return failure(
        "emit",
        (origin === undefined
          ? invalid === undefined
            ? ""
            : invalid.name + ": "
          : origin.module + ":") +
          (origin !== undefined
            ? String(origin.start) + ":" + String(origin.end) + ": "
            : location === undefined
              ? ""
              : String(location.start) + ":" + String(location.end) + ": ") +
          error.message,
      );
    }
    if (observePass !== undefined)
      observePass({
        statistics: {
          phase: "codegen",
          pass: "emit-native-code",
          visited: optimizedModule.functions.length,
          rewritten: 0,
          skipped: analysisLimits,
        },
        module: optimizedModule,
        budgetExhausted: false,
      });
    const serviceIdentities: NativeServiceBinding[] = [],
      brand = native.value.functionDescriptor;
    if (surfacePlans.length !== 0 && brand !== undefined)
      serviceIdentities.push({
        name: "tint.function.v1",
        contract: "tint.function.v1",
        role: "function-brand",
        parameters: [],
        returnType: undefined,
        metadataOffset: brand.offset,
      });
    for (const plan of identityPlans) {
      if (plan === undefined) throw "service identity plan invariant";
      const recordId = plan.record,
        functionId = plan.function;
      const metadata =
        plan.shape.role === "record"
          ? recordId === undefined
            ? undefined
            : native.value.records.find(
                (record) => record !== undefined && record.record === recordId,
              )
          : functionId === undefined
            ? undefined
            : native.value.signatures.find(
                (signature) =>
                  signature !== undefined &&
                  signature.functions.includes(functionId ?? -1),
              );
      if (metadata === undefined) continue;
      const fn =
        functionId === undefined
          ? undefined
          : native.value.functions[functionId];
      serviceIdentities.push({
        ...plan.shape,
        name: plan.contract,
        contract: plan.contract,
        metadataOffset: metadata.offset,
        ...(plan.shape.role !== "function-entry" || fn === undefined
          ? {}
          : { entryOffset: fn.offset }),
      });
    }
    const symbols: { name: string; offset: number; byteLength: number }[] = [];
    const lines: SourceLineRange[] = [];
    let debugFunctions: readonly ProgramFunctionDebug[] = [];
    let debugRecords: readonly DebugHeapRecord[] = [];
    if (
      request.debugSymbols === true ||
      request.stackTraces === true ||
      request.symbols === true
    ) {
      if (sourceNames === undefined) throw "debug source names invariant";
      const names = sourceNames.names;
      // Linking renames bindings; variables keep their source names.
      const variableNames = sourceNames.variables,
        positions = sourceNames.positions;
      for (const range of native.value.sourceRanges) {
        if (range === undefined) throw "debug source range invariant";
        const origin = locateSourceRange(ranges, range);
        if (origin === undefined) continue;
        const positionAt = positions.get(origin.module);
        if (positionAt === undefined) continue;
        const position = positionAt(origin.start);
        if (position === undefined) continue;
        lines.push({
          offset: range.offset,
          byteLength: range.byteLength,
          file: origin.module,
          line: position.line,
          column: position.column,
          statement: range.cold === true ? false : undefined,
        });
      }
      for (const fn of native.value.functions) {
        if (fn === undefined) throw "debug native function invariant";
        if (fn.import === true) continue;
        const sourceName = names.get(fn.name);
        symbols.push({
          name:
            sourceName === undefined
              ? fn.name
              : sourceName + " [" + fn.name + "]",
          offset: fn.offset,
          byteLength: fn.byteLength,
        });
      }
      if (request.debugSymbols === true)
        debugRecords = describeHeapRecords(
          optimizedModule,
          (name) => names.get(name) ?? name,
        );
      debugFunctions = describeFunctionDebug(
        native.value,
        optimizedModule.records ?? [],
        (span) => {
          const origin = locateSourceRange(ranges, span);
          if (origin === undefined) return undefined;
          const positionAt = positions.get(origin.module);
          const position =
            positionAt === undefined ? undefined : positionAt(origin.start);
          return position === undefined
            ? undefined
            : {
                file: origin.module,
                line: position.line,
                column: position.column,
              };
        },
        (name) => names.get(name) ?? name,
        (span, fallback) => {
          const origin = locateSourceRange(ranges, span);
          return origin === undefined
            ? fallback
            : (variableNames.get(
                origin.module + ":" + origin.start + ":" + origin.end,
              ) ?? fallback);
        },
      );
    }
    const managedSurfaces = publishedManagedSurfaces(
      surfacePlans,
      surfaceRuntimes,
    );
    return {
      ok: true,
      value: {
        native: native.value,
        symbols,
        lines,
        ...(debugFunctions.length === 0 ? {} : { debugFunctions }),
        ...(debugRecords.length === 0 ? {} : { debugRecords }),
        optimization: passes,
        initializer,
        entry: invocation < 0 ? undefined : invocation,
        exports: request.exports.slice(),
        ...(serviceIdentities.length === 0 ? {} : { serviceIdentities }),
        ...(managedSurfaces === undefined ? {} : { managedSurfaces }),
      },
    };
  }
  return {
    ok: true,
    value: {
      program,
      storage: request.storage,
      emissionOptions,
      finalize,
    },
  };
}
export {
  prepareNativeFunctionEntry,
  type PreparedNativeFunctionEntry,
  type NativeEntryPreparationOptions,
  compileClosedFunction,
  compileX64ClosedNumberFunction,
  compileClosedDynamicFunction,
  compileManagedGlobalAccessDynamicFunction,
  compileManagedReceiverWriteDynamicFunction,
  type ManagedReceiverWriteDynamicFunctionCode,
  type ManagedReceiverWriteDynamicFunctionCompilation,
  type ManagedGlobalAccessDynamicFunctionCode,
  type ManagedGlobalAccessDynamicFunctionCompilation,
  type ClosedFunctionCompilation,
  type ClosedDynamicFunctionCompilation,
  type ClosedDynamicFunctionCode,
  type ClosedFunctionOptions,
} from "./closed-functions.ts";
export {
  resolveManagedPointers,
  resolveX64ManagedPointers,
  managedIdentityByteLength,
  sameManagedRecordLayout,
  type ManagedIdentityShape,
  type ManagedIdentityBinding,
  type ManagedIdentityReader,
  type ManagedPointerResolution,
} from "./managed-imports.ts";
export {
  reifyManagedSurfaceTypes,
  prepareManagedSurfaceTypes,
  createManagedSurfaceFactory,
  createManagedSurfaceReflectors,
  createManagedSurfaceWitnessFactory,
  type ManagedSurfaceWitnessFactory,
  type ManagedSurfaceReflectors,
  type ManagedSurfaceIdentityReflector,
  type ManagedSurfacePreparation,
  type ManagedSurfaceFactory,
  type ManagedSurfaceTypeDescription,
  type ManagedSurfaceTypeRequest,
  type PreparedManagedSurfaceTypes,
  type ManagedSurfaceTypeEntry,
  type ManagedSurfaceTypes,
} from "./managed-surfaces.ts";
export {
  adaptManagedSurfaceEntry,
  type ManagedSurfaceEntryAdaptation,
} from "./managed-entry.ts";
export {
  canonicalizeManagedSurfaceTypes,
  serializeManagedSurfaceTypes,
  restoreManagedSurfaceTypes,
  type SerializedManagedSurfaceTypes,
  type ManagedSurfaceSerialization,
} from "./managed-surface-text.ts";
export {
  planManagedSurfaceContracts,
  type ManagedSurfaceContractClass,
  type ManagedSurfaceContractPlan,
  type ManagedSurfaceContracts,
  createManagedTypeContractIndex,
  type ManagedTypeContractComparison,
  type ManagedTypeContractIndex,
  type ManagedTypeContracts,
  createManagedTypeContractCache,
  type ManagedTypeContractCache,
} from "./managed-contracts.ts";

export {
  planManagedSignatureGroups,
  type ManagedSignatureGroupRequest,
  type CheckedManagedSignatureGroup,
  type ManagedSignatureGroupPlan,
} from "./managed-contracts.ts";

export {
  lowerManagedSignatureGroups,
  type LoweredManagedSignatureGroups,
} from "./managed-contracts.ts";
export {
  resolveManagedSurfaceSelections,
  prepareManagedSurfaceTable,
  type ManagedSurfaceTypeArgument,
  type ManagedSurfaceSelection,
  type ManagedSurfaceSelectionPlan,
  type ManagedSurfaceSelections,
} from "./managed-selections.ts";
export {
  deriveManagedSurfacePhysicalFacts,
  type ManagedSurfaceLayoutRuntime,
  type ManagedSurfacePhysicalFacts,
  type ManagedSurfacePhysicalDerivation,
} from "./managed-directory.ts";
export {
  managedSurfaceDirectoryVersion,
  encodeManagedSurfaceDirectory,
  digestManagedSurfaceDirectory,
  createManagedSurfaceDirectory,
  verifyManagedSurfacePhysicalAgreement,
  type ManagedSurfacePhysicalAgreement,
  type ManagedSurfaceDirectoryData,
  type SerializedManagedSurfaceDirectory,
  type ManagedSurfaceExport,
  type ManagedSurfaceDirectoryEncoding,
  type ManagedSurfaceDirectoryDigest,
  type ManagedSurfaceDirectoryPreparation,
  type ManagedSurfaceDirectoryCreation,
} from "./managed-directory-data.ts";
export {
  createManagedSurfaceAnchors,
  resolveManagedSurfaceAnchors,
  materializeManagedSurfaceTable,
  type ManagedSurfaceTableMaterialization,
  type ManagedSurfaceAnchorEntry,
  type ManagedSurfaceAnchorCreation,
  type ManagedSurfaceAnchorResolution,
} from "./managed-anchors.ts";
export {
  materializeManagedSurfaceExport,
  type ManagedSurfaceExportMaterialization,
} from "./managed-export-body.ts";
export type { ManagedSurfaceRequest } from "./managed-aot.ts";
export {
  readManagedSurfaceDirectory,
  managedSurfaceContract,
  selectManagedIdentityBindings,
  linkManagedSurfaceModule,
  linkX64ManagedSurfaceModule,
  type ManagedIdentitySelection,
  type ManagedSurfaceDirectoryHost,
  type ManagedSurfaceDirectoryRead,
  type ManagedSurfaceDirectoryReading,
} from "./managed-directory-reader.ts";

export {
  createRuntimeEntryStubs,
  resolveRuntimeEntryBindings,
} from "./managed-runtime-entries.ts";
export type {
  RuntimeEntryPlan,
  RuntimeEntryStub,
  RuntimeEntryPlanResult,
  RuntimeEntryABI,
} from "./managed-runtime-entries.ts";

export {
  planManagedSurfaceRuntimes,
  createManagedRuntimeAnchors,
  resolveManagedCollectionNames,
  resolveManagedRuntimeNames,
  materializeManagedRuntimeProviders,
  prepareManagedRuntimeEntries,
} from "./managed-runtimes.ts";
export type {
  ManagedRuntimeTypeSource,
  ManagedSurfaceRuntimeKey,
  ManagedRuntimeProviderKey,
  ManagedSurfaceRuntimeCensus,
  ManagedRuntimeAnchorPlan,
  ManagedRuntimeNamePlan,
  ManagedRuntimeProvider,
  ManagedRuntimeEntrySlots,
  ManagedRuntimeOperationABI,
} from "./managed-runtimes.ts";

export { normalizeManagedSurfaceApplications } from "./managed-applications.ts";
export type { ManagedSurfaceApplicationNormalization } from "./managed-applications.ts";

export { declareManagedJitRuntime } from "./managed-jit-runtime.ts";
export {
  createManagedCollectionPlanCache,
  type ManagedCollectionPlanCache,
} from "./managed-jit-program.ts";
// Entries of one compiler share the surface's type declarations.
export {
  createInterfaceResolutionCache,
  type InterfaceResolutionCache,
} from "@tint/typescript/checker";
export {
  type ManagedSurfaceEntryRequest,
  type ManagedSurfaceEntryPreparation,
  type PreparedManagedSurfaceEntry,
} from "./managed-jit-entry.ts";

export { prepareManagedSurfaceEntry } from "./managed-jit-arm64.ts";
export { prepareX64ManagedSurfaceEntry } from "./managed-jit-x64.ts";
