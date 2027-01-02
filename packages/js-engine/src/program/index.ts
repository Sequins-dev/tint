import {
  channelGlobals,
  consoleGlobals,
  eventLoopGlobals,
  eventLoopNodeBuiltinForDependency,
  networkGlobals,
  performanceGlobals,
  streamGlobals,
  usesScopedGlobals,
} from "@tint/compiler/general-globals";
import {
  boundaryBoolean,
  boundaryNull,
  boundaryNumber,
  boundaryString,
  boundaryUndefined,
  boundaryUnknown,
  type GeneralLowering,
  type GeneralProgram,
  type GeneralProgramValue,
  type GeneralProgramRequest,
  type NativeForeignMemoryBinding,
  type NativeHostBinding,
  type NativeRecordBinding,
  type NativeWeakBinding,
  type RuntimeSource,
  type BoundaryRecord,
  type BoundaryRecordUse,
  type WorkerEvaluation,
} from "@tint/compiler/native/boundary";
import {
  nodeBuiltins,
  nodeProcessStateSource,
  registeredNodeBuiltins,
} from "@tint/source/resolver";
import { createSourceTextView } from "@tint/source/text";
import {
  eraseTypeSyntax,
  rewriteModule,
  type Expression,
  type ImportDeclaration,
  type Module,
  parseModule,
  type Span,
  type Statement,
  type TypeNode,
  typeOnlyDeclarations,
} from "@tint/typescript/syntax";
import type { SourceModule } from "@tint/typescript/modules/model";
import {
  createSharedContractRulePool,
  lowerSourceTextModule,
  propertyCacheBindings,
  propertyCacheNames,
  activationBindings,
  activationNames,
  globalCellBindings,
  globalCellNames,
} from "../lowering/index.ts";
import {
  moduleHasAnnotatedDecoratedMethod,
  moduleHasExplicitAnnotations,
  type ImportedTypeDeclaration,
} from "../lowering/type-contracts.ts";
import {
  createGeneralIntrinsicPlan,
  type ClosedWorldIntrinsicPlan,
} from "./intrinsics.ts";
import {
  planFunctionFallback,
  planTypedCompanions,
  type FunctionFallbackPlan,
} from "./function-fallback.ts";
import { planNestedCompanions } from "./nested-fallback.ts";
import {
  concatImports,
  concatStatements,
  copyStringMap,
  encodeFilePathURI,
  quoteString,
  quoteStringArray,
  stringMap,
} from "./format-literal.ts";

const networkFetchTypeGlobals = [
  "Request",
  "Response",
  "Blob",
  "File",
  "FileReader",
  "FormData",
  "URLPattern",
  "Navigator",
  "navigator",
  "Storage",
  "localStorage",
  "sessionStorage",
];
const networkFetchGlobals = ["fetch"];
const networkWebSocketGlobals = ["WebSocket"];
const networkEventSourceGlobals = ["EventSource"];
const networkEventGlobals = ["CloseEvent"];

const networkSubmodulePaths = {
  fetchTypes: "packages/native-runtime/src/node/web-fetch-types.ts",
  fetch: "packages/native-runtime/src/node/web-fetch.ts",
  webSocket: "packages/native-runtime/src/node/web-socket.ts",
  eventSource: "packages/native-runtime/src/node/web-event-source.ts",
  events: "packages/native-runtime/src/node/web-network-events.ts",
  httpClient: "packages/native-runtime/src/node/http-client.ts",
  https: "packages/native-runtime/src/node/https.ts",
  net: "packages/native-runtime/src/node/net.ts",
  perf: "packages/native-runtime/src/node/perf-hooks.ts",
  dc: "packages/native-runtime/src/node/diagnostics-channel.ts",
  decode: "packages/native-runtime/src/node/web-fetch-decode.ts",
};

interface NetworkPreludeTargets {
  readonly fetchTypes: number;
  readonly fetch: number;
  readonly webSocket: number;
  readonly eventSource: number;
  readonly events: number;
  readonly httpClient: number;
  readonly https: number;
  readonly net: number;
  readonly perf: number;
  readonly dc: number;
  readonly decode: number;
}
/** Module IDs of the JavaScript runtime the general lowering targets. */
export interface GeneralRuntimeModules {
  readonly objects: string;
  readonly modules: string;
  readonly globalEnvironment: string;
  readonly environmentRecords: string;
}
export interface GeneralLoweringOptions {
  readonly runtime: GeneralRuntimeModules;
  readonly nativeScriptCalls?: boolean;
  /** The Annex B [[IsHTMLDDA]] host capability (B.3.6): true when the host
   * creates such objects, as Test262's `$262.IsHTMLDDA` does. General
   * program hosts create none, so by default their modules lower `x == null`
   * as a tag test without the brand check and exclude such objects when
   * they initialize: a host that marks one beside them (markHTMLDDAObject)
   * fails instead of changing loose equality. */
  readonly htmlDDAObjects?: boolean;
  /** Enables the limited function fallback route for validated fixtures. */
  readonly functionFallback?: boolean;
  /** A host function `(fd: number, bytes: Uint8Array) => number`, exposed to
   * general code as `console.log`/`console.error` and used to report
   * uncaught exceptions. Without it, console output is discarded. */
  readonly output?: { readonly module: string; readonly name: string };
  /** The Node personality and the reactor of the executable's target. */
  readonly nodeEventLoop?: {
    readonly globals: string;
    readonly driver: string;
    readonly clock: string;
    readonly reactor: string;
    /** Optional memory intrinsic module (`idleCollectGarbage`) wired to
     * `idle-collect` so the event loop runs advisory idle memory reduction
     * before blocking. */
    readonly memory?: string;
    /** Realm-owned implementation shared by the Web globals and Node module. */
    readonly console?: string;
    readonly performance?: string;
    readonly webStreams?: string;
    readonly webNetwork?: string;
    readonly webChannels?: string;
  };
  readonly nodeWorkers?: GeneralNodeWorkers;
  /** Set false to disable auto-enabling the blocking helper pool for
   * source-backed node:crypto, node:zlib and DNS when threaded startup is disabled. */
  readonly blockingPool?: boolean;
  /** A JIT-enabled embedding supplies the managed Script service. */
  readonly nodeVm?: {
    readonly module: string;
    readonly service: string;
  };
  /** Optional managed Script service for runtime `eval` in the program realm. */
  readonly evalService?: {
    readonly evaluator: string;
    readonly service: string;
  };
  /** Optional host weak-slot module (`createWeakSlot`, `weakSlotKey`,
   * `weakSlotValue`, `setWeakSlotValue`, `clearWeakSlot`), wired only when
   * `WeakMap`/`WeakSet` (or dynamic global access) is referenced. */
  readonly weakStorage?: string;
  /** Optional native shared-block backing for `SharedArrayBuffer` in
   * single-isolate general programs (wired only when `SharedArrayBuffer` or
   * dynamic global access is referenced and `nodeWorkers` is absent). */
  readonly sharedMemory?: {
    readonly sharedBlocks: string;
    readonly sharedAtomics: string;
    readonly memory: string;
    readonly adoptExternal: string;
  };
  /** Optional host wall-clock and local time-zone modules for `Date`
   * (wired only when `Date` or dynamic global access is referenced). */
  readonly dateTime?: {
    readonly clock: string;
    readonly fs: string;
    readonly files: string;
    readonly tzif: string;
    readonly timeZonePath: string;
  };
  /** Optional host entropy module (`randomUint32`, `randomNumber`), wired
   * only when `Math` (or dynamic global access / `node:vm`) is referenced. */
  readonly random?: string;
}
export interface GeneralNodeWorkers {
  readonly host: string;
  readonly threadHost: string;
  readonly lifecycle: string;
  readonly shared: string;
  readonly typedBindings?: string;
  readonly stackBytes: number;
  readonly managedBytes: number;
  readonly nodeHosted?: boolean;
}
const workerExports: readonly string[] = [
  "BroadcastChannel",
  "MessageChannel",
  "MessagePort",
  "SHARE_ENV",
  "Worker",
  "getEnvironmentData",
  "isInternalThread",
  "isMainThread",
  "isMarkedAsUntransferable",
  "locks",
  "markAsUncloneable",
  "markAsUntransferable",
  "moveMessagePortToContext",
  "parentPort",
  "postMessageToThread",
  "receiveMessageOnPort",
  "resourceLimits",
  "setEnvironmentData",
  "threadId",
  "threadName",
  "workerData",
];
const vmExports: readonly string[] = [
  "Script",
  "compileFunction",
  "constants",
  "createContext",
  "createScript",
  "isContext",
  "measureMemory",
  "runInContext",
  "runInNewContext",
  "runInThisContext",
];

/** The general lowering used when the typed pipeline rejects a program: each
 * application module has its TypeScript syntax erased and lowers to runtime
 * helper calls with full JavaScript semantics, linked as module records by a
 * generated typed host that creates the realm, loads, links and evaluates the
 * entry, calls its start export and drains jobs. */
export function createGeneralLowering(
  options: GeneralLoweringOptions,
): GeneralLowering {
  const runtime = options.runtime;
  const runtimeModules = [
    runtime.objects,
    runtime.modules,
    runtime.globalEnvironment,
    runtime.environmentRecords,
  ];
  if (options.output !== undefined) runtimeModules.push(options.output.module);
  const eventLoop = options.nodeEventLoop;
  if (eventLoop !== undefined)
    runtimeModules.push(
      eventLoop.globals,
      eventLoop.driver,
      eventLoop.clock,
      eventLoop.reactor,
    );
  const workers = options.nodeWorkers;
  if (workers !== undefined) {
    if (eventLoop === undefined)
      throw "node:worker_threads requires a Node event loop";
    runtimeModules.push(
      workers.host,
      workers.threadHost,
      workers.lifecycle,
      workers.shared,
    );
    if (workers.typedBindings !== undefined)
      runtimeModules.push(workers.typedBindings);
  }
  if (options.weakStorage !== undefined)
    runtimeModules.push(options.weakStorage);
  if (options.sharedMemory !== undefined)
    runtimeModules.push(options.sharedMemory.sharedBlocks);
  if (options.dateTime !== undefined)
    runtimeModules.push(
      options.dateTime.clock,
      options.dateTime.fs,
      options.dateTime.files,
      options.dateTime.tzif,
    );
  if (options.random !== undefined) runtimeModules.push(options.random);
  const consoleModule = eventLoop?.console;
  const perfModule = eventLoop?.performance;
  const streamsModule = eventLoop?.webStreams;
  const networkModule = eventLoop?.webNetwork;
  const channelsModule =
    workers === undefined ? eventLoop?.webChannels : undefined;
  const globalPreludes: {
    readonly module: string;
    readonly neededBy: (source: SourceModule) => boolean;
  }[] = [];
  if (consoleModule !== undefined) {
    runtimeModules.push(consoleModule);
    globalPreludes.push({
      module: consoleModule,
      neededBy: (source: SourceModule) =>
        usesScopedGlobals(source, consoleGlobals),
    });
  }
  if (perfModule !== undefined) {
    runtimeModules.push(perfModule);
    globalPreludes.push({
      module: perfModule,
      neededBy: (source: SourceModule) =>
        usesScopedGlobals(source, performanceGlobals),
    });
  }
  if (streamsModule !== undefined) {
    runtimeModules.push(streamsModule);
    globalPreludes.push({
      module: streamsModule,
      neededBy: (source: SourceModule) =>
        usesScopedGlobals(source, streamGlobals),
    });
  }
  if (networkModule !== undefined) {
    runtimeModules.push(networkModule);
    globalPreludes.push({
      module: networkModule,
      neededBy: (source: SourceModule) =>
        usesScopedGlobals(source, networkGlobals),
    });
  }
  if (channelsModule !== undefined) {
    runtimeModules.push(channelsModule);
    globalPreludes.push({
      module: channelsModule,
      neededBy: (source: SourceModule) =>
        usesScopedGlobals(source, channelGlobals),
    });
  }
  const syntheticModules: string[] = [];
  if (workers !== undefined)
    syntheticModules.push(nodeBuiltins.workers.specifier);
  const optNodeVm = options.nodeVm;
  if (optNodeVm !== undefined) {
    runtimeModules.push(optNodeVm.module);
    syntheticModules.push(nodeBuiltins.vm.specifier);
  }
  const optEvalService = options.evalService;
  if (optEvalService !== undefined) {
    runtimeModules.push(optEvalService.evaluator);
  }
  const objectViews = [
      "viewObjectValue",
      "viewSymbolValue",
      "viewBigIntValue",
      "viewTypeofObject",
    ],
    referrerViews = ["viewModuleRecord", "viewScriptRecord"];
  const recordBindings: NativeRecordBinding[] = [];
  for (const name of objectViews)
    recordBindings.push({ module: runtime.objects, name, operation: "view" });
  // Generated property caches compare shapes and load and store values
  // inline.
  for (const binding of propertyCacheBindings(runtime.objects))
    recordBindings.push(binding);
  // Native script entries keep activation records in their frames.
  for (const binding of activationBindings(runtime.objects))
    recordBindings.push(binding);
  // Cached global identifier reads check epochs inline.
  for (const binding of globalCellBindings(runtime.globalEnvironment))
    recordBindings.push(binding);
  if (optEvalService !== undefined || optNodeVm !== undefined)
    recordBindings.push({
      module: runtime.globalEnvironment,
      name: "viewDirectEvalSite",
      operation: "view",
    });
  for (const name of referrerViews)
    recordBindings.push({ module: runtime.modules, name, operation: "view" });
  const globalExports: string[] = [];
  for (const name of globalCellNames)
    if (name !== undefined) globalExports.push(name);
  const objectExports: string[] = [];
  for (const name of objectViews)
    if (name !== undefined) objectExports.push(name);
  for (const name of propertyCacheNames)
    if (name !== undefined) objectExports.push(name);
  for (const name of activationNames)
    if (name !== undefined) objectExports.push(name);
  objectExports.push(
    "objectTypeof",
    "generalValueTypeof",
    "callGeneralValue",
    "constructGeneralValue",
    "realmErrorOperation",
  );
  const loweringRuntimes: RuntimeSource[] = [
    {
      module: runtime.modules,
      namespace: "general-module-views",
      retainedExports: referrerViews,
    },
    {
      module: runtime.globalEnvironment,
      namespace: "general-global-views",
      retainedExports: globalExports,
    },
    {
      module: runtime.objects,
      namespace: "general-object-views",
      retainedExports: objectExports,
    },
  ];
  let lowering: GeneralLowering = {
    runtimeModules,
    recordBindings,
    runtimes: loweringRuntimes,
    lower: (request: GeneralProgramRequest): GeneralProgram =>
      lowerGeneralProgram(request, options),
  };
  if (globalPreludes.length !== 0) lowering = { ...lowering, globalPreludes };
  if (syntheticModules.length !== 0)
    lowering = { ...lowering, syntheticModules };
  if (workers?.typedBindings !== undefined)
    lowering = {
      ...lowering,
      prepareTypedWorkers: (
        request: GeneralProgramRequest,
        typedGuests: boolean,
      ): GeneralProgram =>
        lowerGeneralProgram(request, options, true, typedGuests),
    };
  if (options.nodeEventLoop !== undefined)
    lowering = {
      ...lowering,
      prepareTypedEventLoop: (request: GeneralProgramRequest): GeneralProgram =>
        lowerGeneralProgram(request, options, false, false, true),
    };
  return lowering;
}

function isVoidStartFunction(source: SourceModule, name: string): boolean {
  for (const statement of source.module.statements) {
    if (
      statement !== undefined &&
      statement.kind === "function" &&
      statement.exported &&
      statement.name === name
    ) {
      const returnType = statement.returnType;
      return (
        returnType !== undefined &&
        returnType.kind === "named" &&
        returnType.name === "void"
      );
    }
  }
  return false;
}

/** A typed Worker entry (docs/design-worker-runtime.md): the host calls `start`
 * in that Worker's isolate; it evaluates the entry and the modules of its
 * graph that use the Worker bindings. */
interface TypedGuestPlan {
  readonly entry: string;
  readonly start: SourceModule;
  readonly deferred: readonly string[];
}

function lowerGeneralProgram(
  original: GeneralProgramRequest,
  options: GeneralLoweringOptions,
  typedWorkerEntry: boolean = false,
  typedGuests: boolean = false,
  typedEventLoopEntry: boolean = false,
): GeneralProgram {
  const runtime = options.runtime;
  const workers = options.nodeWorkers;
  const available = new Map<string, SourceModule>();
  for (const module of original.available) {
    if (module === undefined) throw "general module invariant";
    available.set(module.id, module);
  }
  const used = new Set<string>();
  if (original.availableIds !== undefined) {
    for (const id of original.availableIds) if (id !== undefined) used.add(id);
  } else {
    for (const [id] of available) used.add(id);
  }
  function fresh(base: string): string {
    let id = base;
    while (used.has(id)) id += "$";
    used.add(id);
    return id;
  }
  const hostId = fresh("$general-host:" + original.entry);
  function applicationGraph(roots: readonly string[]): Set<string> {
    const seen = new Set<string>();
    const queue = roots.slice();
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i];
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      const source = available.get(id);
      if (source === undefined) continue;
      for (const [, dependency] of source.dependencies)
        if (!seen.has(dependency)) queue.push(dependency);
    }
    return seen;
  }
  const typedGraph =
    typedWorkerEntry || typedEventLoopEntry
      ? applicationGraph([original.entry])
      : undefined;
  if (
    typedWorkerEntry &&
    typedGraph !== undefined &&
    !typedGraph.has(nodeBuiltins.workers.specifier)
  )
    return { ok: false, error: "entry graph does not use node:worker_threads" };
  // Only the modules that depend on the worker bindings need to move into
  // the checked entry's evaluation scope. Shared runtime modules such as
  // source text and syntax must remain accessible to the host too.
  function workerDependents(graph: Set<string>): Set<string> {
    const dependents = new Set<string>();
    const importers = new Map<string, string[]>();
    for (const source of original.modules) {
      if (source === undefined || !graph.has(source.id)) continue;
      for (const [, dependency] of source.dependencies) {
        const found = importers.get(dependency);
        if (found === undefined) importers.set(dependency, [source.id]);
        else found.push(source.id);
      }
    }
    const pending: string[] = [nodeBuiltins.workers.specifier];
    for (let index = 0; index < pending.length; index++) {
      const id = pending[index];
      if (id === undefined || dependents.has(id)) continue;
      dependents.add(id);
      for (const importer of importers.get(id) ?? [])
        if (importer !== undefined) pending.push(importer);
    }
    return dependents;
  }
  const typedWorkerModules =
    !typedWorkerEntry || typedGraph === undefined
      ? new Set<string>()
      : workerDependents(typedGraph);
  const typedEventLoopModules: string[] = [];
  if (typedEventLoopEntry && typedGraph !== undefined) {
    const importers = new Map<string, string[]>();
    const deferred = new Set<string>();
    const pending: string[] = [];
    for (const id of typedGraph) {
      const source = available.get(id);
      if (source === undefined) continue;
      let touchesEventLoop =
        usesScopedGlobals(source, eventLoopGlobals) ||
        (options.nodeEventLoop?.console !== undefined &&
          usesScopedGlobals(source, consoleGlobals));
      for (const [specifier, dependency] of source.dependencies) {
        if (
          eventLoopNodeBuiltinForDependency(specifier, dependency) !== undefined
        )
          touchesEventLoop = true;
        const found = importers.get(dependency);
        if (found === undefined) importers.set(dependency, [source.id]);
        else found.push(source.id);
      }
      if (touchesEventLoop) pending.push(source.id);
    }
    if (!pending.includes(original.entry)) pending.push(original.entry);
    for (let index = 0; index < pending.length; index++) {
      const id = pending[index];
      if (id === undefined || deferred.has(id)) continue;
      deferred.add(id);
      for (const importer of importers.get(id) ?? [])
        if (importer !== undefined) pending.push(importer);
    }
    for (const id of deferred) typedEventLoopModules.push(id);
  }
  const typedGuestPlans: TypedGuestPlan[] = [];
  const typedGuestModules: string[] = [];
  if (typedGuests) {
    const planned = planTypedGuests();
    if (planned !== undefined) return { ok: false, error: planned };
  }
  /** Plans each Worker entry as a typed start function, or explains why the
   * entries keep the general guest path. */
  function planTypedGuests(): string | undefined {
    if (typedGraph === undefined)
      return "typed Worker entries require a typed main entry";
    const entries = original.workerEntries ?? [];
    const claimed = new Map<string, string>();
    for (const id of typedWorkerModules)
      if (id !== nodeBuiltins.workers.specifier)
        claimed.set(id, original.entry);
    // A module reached from one Worker entry alone evaluates only in that
    // Worker's isolates, as under Node; shared modules initialize in every
    // isolate, as the main entry's do.
    const reached = new Map<string, number>();
    for (const id of typedGraph) reached.set(id, 1);
    const graphs: Set<string>[] = [];
    for (const entry of entries) {
      if (entry === undefined) throw "worker entry invariant";
      const graph = applicationGraph([entry]);
      graphs.push(graph);
      for (const id of graph) reached.set(id, (reached.get(id) ?? 0) + 1);
    }
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index],
        graph = graphs[index];
      if (entry === undefined || graph === undefined)
        throw "worker entry invariant";
      if (entry === original.entry || !available.has(entry))
        return "Worker entry " + entry + " is not an application module";
      for (const source of original.modules) {
        if (source === undefined) throw "general module invariant";
        for (const [, dependency] of source.dependencies)
          if (dependency === entry)
            return "Worker entry " + entry + " is imported by " + source.id;
      }
      const deferred: string[] = [entry];
      for (const id of workerDependents(graph))
        if (id !== nodeBuiltins.workers.specifier && id !== entry)
          deferred.push(id);
      for (const source of original.modules)
        if (
          source !== undefined &&
          graph.has(source.id) &&
          reached.get(source.id) === 1 &&
          !deferred.includes(source.id)
        )
          deferred.push(source.id);
      for (const id of deferred) {
        const owner = claimed.get(id);
        if (owner !== undefined)
          return (
            "module " +
            id +
            " uses the Worker bindings in the graphs of " +
            owner +
            " and " +
            entry
          );
        claimed.set(id, entry);
      }
      for (const source of original.modules)
        if (
          source !== undefined &&
          graph.has(source.id) &&
          !typedGuestModules.includes(source.id)
        )
          typedGuestModules.push(source.id);
      const text =
        'import "./worker-entry";\nexport function start(): number { return 0; }\n';
      const parsed = parseModule(createSourceTextView(text));
      if (!parsed.ok) throw "typed Worker start invariant";
      const dependencies = new Map<string, string>();
      dependencies.set("./worker-entry", entry);
      typedGuestPlans.push({
        entry,
        start: {
          id: fresh("$typed-worker:" + entry),
          module: parsed.value,
          dependencies,
        },
        deferred,
      });
    }
    return undefined;
  }
  const guestGraph = typedWorkerEntry
    ? applicationGraph(original.workerEntries ?? [])
    : undefined;
  const mixed =
    options.functionFallback === true &&
    workers === undefined &&
    original.start !== undefined
      ? planFunctionFallback(
          original,
          fresh("$typed:" + original.entry),
          hostId,
          () => fresh("$general:" + original.entry),
        )
      : undefined;
  const primitive = mixed?.primitive;
  const selected = original.trigger?.owner;
  if (primitive !== undefined && mixed !== undefined && selected !== undefined)
    return {
      ok: true,
      value: {
        modules: [mixed.typed, primitive.entry, primitive.host],
        entry: primitive.host.id,
        usesRealm: false,
        functions: [
          {
            module: selected.module,
            start: selected.start,
            end: selected.end,
            name: mixed.name,
          },
        ],
      },
    };
  const companions =
    mixed === undefined &&
    options.functionFallback === true &&
    workers === undefined
      ? (planNestedCompanions(
          original,
          fresh(
            "$nested:" + (original.trigger?.owner.module ?? original.entry),
          ),
          runtime.objects,
        ) ??
        planTypedCompanions(
          original,
          fresh("$typed:" + (original.trigger?.owner.module ?? original.entry)),
        ))
      : undefined;
  let request: GeneralProgramRequest = original;
  if (guestGraph !== undefined) {
    request = {
      ...original,
      modules: typedGuests
        ? []
        : original.modules.filter(
            (source) => source !== undefined && guestGraph.has(source.id),
          ),
    };
  } else if (mixed !== undefined) {
    request = {
      ...original,
      modules: [mixed.general],
      boundaries: mixed.boundary.exports.length === 0 ? [] : [mixed.boundary],
    };
  } else if (companions !== undefined) {
    const nextBoundaries = original.boundaries.slice();
    nextBoundaries.push(companions.boundary);
    request = {
      ...original,
      modules: original.modules.map((module) =>
        module !== undefined && module.id === companions.general.id
          ? companions.general
          : module,
      ),
      boundaries: nextBoundaries,
    };
  }
  const typeOnly = new Map<string, Set<string>>();
  function typeNames(id: string): Set<string> | undefined {
    const known = typeOnly.get(id);
    if (known !== undefined) return known;
    const module = available.get(id);
    if (module === undefined) return undefined;
    const names = typeOnlyDeclarations(module.module);
    // Re-exported types (export type {...} or export {T} of a type) are
    // types too; a value of the same name is not.
    for (const statement of module.module.statements) {
      if (statement === undefined || statement.kind !== "export") continue;
      const declaration = statement.declaration;
      for (const binding of declaration.bindings ?? [])
        if (binding !== undefined && (declaration.typeOnly || binding.typeOnly))
          names.add(binding.exported);
    }
    typeOnly.set(id, names);
    return names;
  }
  const runtimeDependencies = stringMap([
    { key: "@tint/js-runtime/objects", value: runtime.objects },
    { key: "@tint/js-runtime/modules", value: runtime.modules },
    {
      key: "@tint/js-runtime/environments/global",
      value: runtime.globalEnvironment,
    },
    {
      key: "@tint/js-runtime/environments/records",
      value: runtime.environmentRecords,
    },
  ]);
  const generated: SourceModule[] = [];
  const workerModules: string[] | undefined =
    workers === undefined ? undefined : [];
  if (mixed !== undefined) generated.push(mixed.typed);
  if (companions !== undefined) generated.push(companions.typed);
  const installers = createGeneralIntrinsicPlan();
  const typedEntry =
    typedWorkerEntry || typedEventLoopEntry
      ? available.get(original.entry)
      : undefined;
  const typedBindings = typedWorkerEntry ? workers?.typedBindings : undefined;
  if (
    typedWorkerEntry &&
    (typedEntry === undefined || typedBindings === undefined)
  )
    return { ok: false, error: "missing typed Worker entry or module binding" };
  if (
    typedEventLoopEntry &&
    (typedEntry === undefined ||
      options.nodeEventLoop === undefined ||
      original.start === undefined)
  )
    return { ok: false, error: "missing typed event-loop entry" };
  if (typedEventLoopEntry && typedGraph !== undefined) {
    for (const id of typedGraph) {
      const source = available.get(id);
      if (source !== undefined)
        installers.addModule(eraseTypeSyntax(source.module));
    }
  }
  const checkMethodCalls = request.modules.some(
    (module) =>
      module !== undefined &&
      !module.id.startsWith("packages/native-runtime/src/") &&
      moduleHasAnnotatedDecoratedMethod(module.module),
  );
  const contractPoolId = fresh("$general-contracts:" + request.entry);
  const contractPool = createSharedContractRulePool(contractPoolId);
  let usesContractPool = false;
  // Lower dependencies before dependents so defining modules populate
  // shared contract rules with full type visibility before importers reuse them.
  const moduleIndexById = new Map<string, number>();
  for (let i = 0; i < request.modules.length; i++) {
    const mod = request.modules[i];
    if (mod !== undefined) moduleIndexById.set(mod.id, i);
  }
  const lowerOrder: number[] = [];
  const visitState: number[] = [];
  for (let i = 0; i < request.modules.length; i++) visitState.push(0);
  function visitLowerOrder(idx: number): void {
    if (visitState[idx] !== 0) return;
    visitState[idx] = 1;
    const mod = request.modules[idx];
    if (mod !== undefined) {
      for (const [, target] of mod.dependencies) {
        const depIdx = moduleIndexById.get(target);
        if (depIdx !== undefined) visitLowerOrder(depIdx);
      }
    }
    visitState[idx] = 2;
    lowerOrder.push(idx);
  }
  for (let i = 0; i < request.modules.length; i++) visitLowerOrder(i);
  let imports = "",
    creates = "",
    edges = "",
    usesImportMeta = false;
  for (let orderPos = 0; orderPos < lowerOrder.length; orderPos++) {
    const index = lowerOrder[orderPos];
    if (index === undefined) throw "general module invariant";
    const source = request.modules[index];
    if (source === undefined) throw "general module invariant";
    const erased = eraseTypeSyntax(source.module, {
      typeExport: (specifier: string, name: string): boolean => {
        const target = source.dependencies.get(specifier);
        if (target === undefined) return false;
        return typeNames(target)?.has(name) ?? false;
      },
    });
    const checkModuleContracts =
      !source.id.startsWith("packages/native-runtime/src/") &&
      (mixed === undefined || mixed.ordinaryEntries !== undefined) &&
      moduleHasExplicitAnnotations(source.module);
    const importedTypes: ImportedTypeDeclaration[] = [];
    const importedClasses: string[] = [];
    if (checkModuleContracts) {
      const seenImportedModules = new Set<string>();
      for (const declaration of source.module.imports) {
        if (declaration === undefined) continue;
        const targetId = source.dependencies.get(declaration.specifier);
        if (targetId === undefined) continue;
        const targetModule = available.get(targetId);
        if (targetModule === undefined) continue;
        const localByExport = new Map<string, string>();
        for (const stmt of targetModule.module.statements) {
          if (stmt === undefined) continue;
          if (stmt.kind === "export" && stmt.declaration.source === undefined) {
            for (const b of stmt.declaration.bindings ?? []) {
              if (b !== undefined) localByExport.set(b.exported, b.local);
            }
          }
        }
        let importedTypeFromTarget = false;
        for (const binding of declaration.bindings) {
          if (binding === undefined || binding.namespace) continue;
          const targetName =
            localByExport.get(binding.imported) ?? binding.imported;
          for (const stmt of targetModule.module.statements) {
            if (stmt === undefined) continue;
            if (
              (stmt.kind === "interface" || stmt.kind === "type-alias") &&
              stmt.name === targetName
            ) {
              importedTypes.push({
                local: binding.local,
                statement: stmt,
                owner: targetId,
              });
              importedTypeFromTarget = true;
            } else if (
              stmt.kind === "class" &&
              stmt.name === targetName &&
              !declaration.typeOnly &&
              !binding.typeOnly
            ) {
              importedClasses.push(binding.local);
            }
          }
        }
        if (importedTypeFromTarget && !seenImportedModules.has(targetId)) {
          seenImportedModules.add(targetId);
          const alreadyLocal = new Set<string>();
          for (const entry of importedTypes) {
            if (entry !== undefined) alreadyLocal.add(entry.local);
          }
          for (const stmt of targetModule.module.statements) {
            if (
              stmt !== undefined &&
              (stmt.kind === "interface" || stmt.kind === "type-alias") &&
              !alreadyLocal.has(stmt.name)
            ) {
              importedTypes.push({
                local: stmt.name,
                statement: stmt,
                owner: targetId,
              });
            }
          }
        }
      }
    }
    const lowered = lowerSourceTextModule(
      erased,
      undefined,
      mixed?.numericCalls,
      checkModuleContracts,
      checkMethodCalls,
      source.module,
      options.nativeScriptCalls === true,
      options.htmlDDAObjects === true,
      options.evalService !== undefined,
      importedTypes.length === 0 ? undefined : importedTypes,
      importedClasses.length === 0 ? undefined : importedClasses,
      contractPool,
      source.id,
      options.nativeScriptCalls === true,
    );
    if (!lowered.ok)
      return {
        ok: false,
        error:
          source.id +
          ":" +
          String(lowered.error.start) +
          ":" +
          String(lowered.error.end) +
          ": " +
          lowered.error.message,
      };
    installers.addModule(erased);
    let importsContractPool = false;
    for (const imp of lowered.value.imports) {
      if (imp === undefined) continue;
      if (imp.specifier === contractPoolId) {
        importsContractPool = true;
        usesContractPool = true;
      }
      if (
        !usesImportMeta &&
        imp.specifier === "@tint/js-runtime/modules" &&
        imp.bindings.some(
          (binding) =>
            binding !== undefined && binding.imported === "getActiveImportMeta",
        )
      ) {
        usesImportMeta = true;
      }
    }
    const id = fresh("$general:" + source.id);
    workerModules?.push(id);
    const numericImports = mixed?.numericImports;
    const dependencies =
      numericImports === undefined && !importsContractPool
        ? runtimeDependencies
        : copyStringMap(runtimeDependencies);
    if (importsContractPool) dependencies.set(contractPoolId, contractPoolId);
    if (mixed !== undefined && numericImports !== undefined)
      dependencies.set(mixed.typed.id, mixed.typed.id);
    generated.push({
      id,
      module:
        numericImports === undefined
          ? lowered.value
          : {
              ...lowered.value,
              imports: concatImports(
                numericImports.imports,
                lowered.value.imports,
              ),
              statements: concatStatements(
                numericImports.statements,
                lowered.value.statements,
              ),
            },
      dependencies,
      ...(source.sourcePosition === undefined
        ? {}
        : { sourcePosition: source.sourcePosition }),
    });
    imports +=
      "import {create as create" + index + "} from " + quoteString(id) + ";\n";
    creates +=
      "  case " +
      index +
      ": return create" +
      index +
      "(global,realm," +
      index +
      ");\n";
    for (const [specifier, target] of source.dependencies) {
      let targetIndex = request.modules.findIndex(
        (module) => module !== undefined && module.id === target,
      );
      if (targetIndex < 0) {
        const boundary = request.boundaries.findIndex(
          (module) => module !== undefined && module.id === target,
        );
        if (boundary >= 0) targetIndex = request.modules.length + boundary;
      }
      if (workers !== undefined && target === nodeBuiltins.workers.specifier)
        targetIndex = request.modules.length + request.boundaries.length;
      if (targetIndex >= 0)
        edges +=
          " edges.set(" +
          quoteString(index + "\u0000" + specifier) +
          "," +
          targetIndex +
          ");\n";
    }
  }
  if (usesContractPool && contractPool.rules.length > 0) {
    generated.push({
      id: contractPoolId,
      module: buildSharedContractRulesModule(contractPool.rules),
      dependencies: stringMap([
        { key: "@tint/js-runtime/objects", value: runtime.objects },
      ]),
    });
    workerModules?.push(contractPoolId);
  }
  // Typed modules used by general code: synthetic module records whose
  // functions are checked entries. Each argument is checked against its
  // declared primitive type (an explicit cast); a failed check throws a
  // TypeError instead of entering typed code with an ill-typed value.
  let boundaryImports = "";
  const viewsId = fresh("$general-views:" + request.entry);
  // Record types cross as JavaScript views (docs/unified-pipeline.md, the
  // value bridge): one view per record, cached in the record's view slot.
  const adapters = recordAdapters(request.records ?? []);
  const nodeErrorModule = "packages/native-runtime/src/node/errors.ts";
  const hasNodeErrors =
    original.availableIds?.includes(nodeErrorModule) ??
    available.has(nodeErrorModule);
  const nodeTypeErrorModule = "packages/native-runtime/src/node/type-error.ts";
  const hasNodeTypeErrors = available.has(nodeTypeErrorModule);
  const errors = errorAdapters(
    request.boundaries.length !== 0,
    hasNodeErrors,
    hasNodeTypeErrors,
  );
  boundaryImports += adapters.imports + errors.imports;
  const dynamicDeclarations = new Set<string>();
  for (let k = 0; k < request.boundaries.length; k++) {
    const boundary = request.boundaries[k];
    if (boundary === undefined) throw "general boundary invariant";
    const index = request.modules.length + k;
    const exportNames: string[] = [];
    const callableViews = new Map<string, string>();
    let body = "";
    for (let i = 0; i < boundary.exports.length; i++) {
      const item = boundary.exports[i];
      if (item === undefined) throw "general boundary invariant";
      const local = "typed" + k + "_" + i;
      boundaryImports +=
        "import {" +
        item.name +
        " as " +
        local +
        "} from " +
        quoteString(boundary.id) +
        ";\n";
      exportNames.push(item.name);
      let value = "toRealmError(" + local + ")";
      if (item.kind === "function") {
        const existing = callableViews.get(item.local);
        if (existing !== undefined) {
          body +=
            "setSyntheticModuleExport(module," +
            quoteString(item.name) +
            "," +
            existing +
            ");";
          continue;
        }
        const arity = item.parameters.length;
        const positional = arity <= typedExportRegisters;
        const argument = (p: number): string =>
          positional ? "a" + p : "args[" + p + "]";
        const checks: string[] = [];
        for (let p = 0; p < item.parameters.length; p++) {
          const classes = item.parameters[p];
          if (classes === undefined) throw "general boundary invariant";
          const use = item.records?.parameters[p];
          if (use !== undefined && use.dynamic !== undefined)
            dynamicDeclarations.add(use.dynamic.declarations);
          checks.push(fromGeneral(argument(p), classes, use, adapters.index));
        }
        const call =
          "{try{return " +
          toGeneral(
            local + "(" + checks.join(",") + ")",
            item.records?.result,
            adapters.index,
          ) +
          ";}catch(error){throw toRealmError(error);}}";
        value = positional
          ? typedExportFunction(item.name, arity, call)
          : "createCallableObject<ScriptPropertyKey,unknown>(realm.functionPrototype,(receiver:unknown,args:readonly unknown[]):unknown=>" +
            call +
            ",realm.executionContext)";
        const view = "view" + i;
        body += "const " + view + ":unknown=" + value + ";";
        callableViews.set(item.local, view);
        value = view;
      }
      body +=
        "setSyntheticModuleExport(module," +
        quoteString(item.name) +
        "," +
        value +
        ");";
    }
    creates +=
      "  case " +
      index +
      ": return createSyntheticModule(realm," +
      quoteStringArray(exportNames) +
      ",(module:ModuleRecord):void=>{" +
      body +
      "},undefined);\n";
  }
  imports += boundaryImports;
  const hostStart = request.start ?? "$tintStart";
  const processIndex = request.modules.findIndex(
    (module) =>
      module !== undefined &&
      (module.id === nodeBuiltins.process.source ||
        module.id === nodeProcessStateSource),
  );
  const requestStart = request.start;
  if (mixed !== undefined && requestStart !== undefined)
    imports +=
      "import {" +
      requestStart +
      " as $tintTypedStart} from " +
      quoteString(mixed.typed.id) +
      ";\n";
  for (const declarations of dynamicDeclarations)
    imports += declarations + "\n";
  const entryIndex = request.modules.findIndex(
    (module) => module !== undefined && module.id === request.entry,
  );
  if (entryIndex < 0 && typedEntry === undefined)
    return { ok: false, error: "entry module is not lowered" };
  const output = options.output;
  const eventLoop = options.nodeEventLoop;
  // Worker filenames resolve to module records, or to typed entries' indices.
  const names: string[] = [];
  if (typedGuests) {
    for (const entry of original.workerEntries ?? [])
      if (entry !== undefined) names.push(entry);
  } else {
    for (const module of request.modules)
      if (module !== undefined) names.push(module.id);
  }
  const eventsIndex = request.modules.findIndex(
    (module) =>
      module !== undefined && module.id === nodeBuiltins.events.source,
  );
  const streamIndex = request.modules.findIndex(
    (module) =>
      module !== undefined && module.id === nodeBuiltins.stream.source,
  );
  const moduleCount = request.modules.length + request.boundaries.length;
  const vmIndex = moduleCount + (workers === undefined ? 0 : 1);
  if (workers !== undefined) {
    let exports = "";
    for (const name of workerExports) {
      if (name === undefined) continue;
      exports +=
        "setSyntheticModuleExport(module," +
        quoteString(name) +
        ",workers." +
        name +
        ");createDataProperty<ScriptPropertyKey,unknown>(defaultWorkers," +
        quoteString(name) +
        ",workers." +
        name +
        ",hooks);";
    }
    const workerExportNames: string[] = ["default"];
    for (const name of workerExports)
      if (name !== undefined) workerExportNames.push(name);
    const attachEvents =
      eventsIndex < 0
        ? ""
        : "workers.attachEventEmitterProvider(attachWorkerEvents);if(records[" +
          String(eventsIndex) +
          "]!==undefined)attachWorkerEvents();";
    const attachStream =
      streamIndex < 0
        ? ""
        : "workers.attachStreamProvider(()=>{const stMod=evaluatePreludeModule(" +
          String(streamIndex) +
          ');const stNs=getModuleNamespace(stMod);const rObj=viewObjectValue(getProperty<ScriptPropertyKey,unknown>(stNs,"Readable",stNs,hooks),object);const wObj=viewObjectValue(getProperty<ScriptPropertyKey,unknown>(stNs,"Writable",stNs,hooks),object);return rObj!==undefined&&wObj!==undefined?{Readable:rObj,Writable:wObj}:undefined;});';
    creates +=
      "  case " +
      moduleCount +
      ": return createSyntheticModule(realm," +
      quoteStringArray(workerExportNames) +
      ",(module:ModuleRecord):void=>{" +
      attachEvents +
      attachStream +
      "const defaultWorkers=createObject<ScriptPropertyKey,unknown>(realm.objectPrototype);" +
      exports +
      'setSyntheticModuleExport(module,"default",defaultWorkers);},undefined);\n';
  }
  if (options.nodeVm !== undefined) {
    const vmExportNames: string[] = ["default"];
    let vmSetters = "";
    for (const name of vmExports) {
      if (name === undefined) continue;
      vmExportNames.push(name);
      vmSetters +=
        "setSyntheticModuleExport(module," +
        quoteString(name) +
        ",getProperty<ScriptPropertyKey,unknown>(vm," +
        quoteString(name) +
        ",vm,hooks));";
    }
    creates +=
      "  case " +
      vmIndex +
      ": return createSyntheticModule(realm," +
      quoteStringArray(vmExportNames) +
      ",(module:ModuleRecord):void=>{const vm=createNodeVm(program,programScriptService()" +
      (options.random === undefined ? "" : ",():number=>randomNumber()") +
      ");" +
      'setSyntheticModuleExport(module,"default",vm);' +
      vmSetters +
      "},undefined);\n";
  }
  const selectedInstallers = installers.installers().slice();
  if (
    (workers !== undefined || typedEventLoopEntry) &&
    !selectedInstallers.includes("installPromiseIntrinsics")
  )
    selectedInstallers.push("installPromiseIntrinsics");
  if (
    workers !== undefined &&
    !selectedInstallers.includes("installWebEventIntrinsics")
  )
    selectedInstallers.push("installWebEventIntrinsics");
  const typedStartVoid =
    typedEventLoopEntry &&
    typedEntry !== undefined &&
    requestStart !== undefined
      ? isVoidStartFunction(typedEntry, requestStart)
      : false;
  if (
    typedEventLoopEntry &&
    typedEntry !== undefined &&
    requestStart !== undefined
  ) {
    imports +=
      "import {" +
      requestStart +
      " as typedStart} from " +
      quoteString(typedEntry.id) +
      ";\n";
  }
  if (
    workers !== undefined &&
    !selectedInstallers.includes("installMapIntrinsics")
  )
    selectedInstallers.push("installMapIntrinsics");
  if (
    typedEntry !== undefined &&
    typedBindings !== undefined &&
    typedGraph !== undefined &&
    requestStart !== undefined
  ) {
    for (const source of original.modules) {
      if (
        source === undefined ||
        (!typedGraph.has(source.id) && !typedGuestModules.includes(source.id))
      )
        continue;
      const dependencies = new Map<string, string>();
      let usesWorker = false;
      for (const [specifier, target] of source.dependencies) {
        if (target === nodeBuiltins.workers.specifier) {
          usesWorker = true;
          dependencies.set(specifier, typedBindings);
        } else dependencies.set(specifier, target);
      }
      if (usesWorker) generated.push({ ...source, dependencies });
    }
    imports +=
      "import {" +
      requestStart +
      " as typedStart} from " +
      quoteString(typedEntry.id) +
      ";\n";
    imports +=
      'import {initializeWorkerThreads} from "typed-worker-bindings";\n';
    for (let k = 0; k < typedGuestPlans.length; k++) {
      const plan = typedGuestPlans[k];
      if (plan === undefined) throw "typed Worker plan invariant";
      generated.push(plan.start);
      imports +=
        "import {start as typedWorker" +
        k +
        "} from " +
        quoteString(plan.start.id) +
        ";\n";
    }
  }
  const useSharedMemory =
    workers === undefined &&
    options.sharedMemory !== undefined &&
    selectedInstallers.includes("installSharedArrayBufferIntrinsics");
  const useWeakStorage =
    options.weakStorage !== undefined &&
    (selectedInstallers.includes("installWeakCollectionIntrinsics") ||
      selectedInstallers.includes("installWeakRefIntrinsics") ||
      selectedInstallers.includes("installFinalizationRegistryIntrinsics") ||
      selectedInstallers.includes("installWebEventIntrinsics") ||
      useSharedMemory);
  const useDateTime = options.dateTime !== undefined && installers.usesDate();
  const useRandom =
    options.random !== undefined &&
    (selectedInstallers.includes("installMathIntrinsics") ||
      options.nodeVm !== undefined);
  const consoleModule = eventLoop?.console;
  const consoleIndex =
    consoleModule === undefined
      ? -1
      : request.modules.findIndex((module) => module?.id === consoleModule);
  const perfModule = eventLoop?.performance;
  const perfIndex =
    perfModule === undefined
      ? -1
      : request.modules.findIndex((module) => module?.id === perfModule);
  const streamsModule = eventLoop?.webStreams;
  const streamsIndex =
    streamsModule === undefined
      ? -1
      : request.modules.findIndex((module) => module?.id === streamsModule);
  const networkModule = eventLoop?.webNetwork;
  const networkIndex =
    networkModule === undefined
      ? -1
      : request.modules.findIndex((module) => module?.id === networkModule);
  const channelsModule =
    workers === undefined ? eventLoop?.webChannels : undefined;
  const channelsIndex =
    channelsModule === undefined
      ? -1
      : request.modules.findIndex((module) => module?.id === channelsModule);
  let networkTargets: NetworkPreludeTargets | undefined = undefined;
  if (networkIndex >= 0) {
    const findTarget = (id: string): number => {
      const mod = request.modules.findIndex((module) => module?.id === id);
      if (mod >= 0) return mod;
      const boundary = request.boundaries.findIndex(
        (module) => module?.id === id,
      );
      return boundary >= 0 ? request.modules.length + boundary : -1;
    };
    const fetchTypes = findTarget(networkSubmodulePaths.fetchTypes);
    const fetch = findTarget(networkSubmodulePaths.fetch);
    const webSocket = findTarget(networkSubmodulePaths.webSocket);
    const eventSource = findTarget(networkSubmodulePaths.eventSource);
    const events = findTarget(networkSubmodulePaths.events);
    const httpClient = findTarget(networkSubmodulePaths.httpClient);
    const https = findTarget(networkSubmodulePaths.https);
    const net = findTarget(networkSubmodulePaths.net);
    const perf = findTarget(networkSubmodulePaths.perf);
    const dc = findTarget(networkSubmodulePaths.dc);
    const decode = findTarget(networkSubmodulePaths.decode);
    if (
      fetchTypes >= 0 &&
      fetch >= 0 &&
      webSocket >= 0 &&
      eventSource >= 0 &&
      events >= 0
    ) {
      networkTargets = {
        fetchTypes,
        fetch,
        webSocket,
        eventSource,
        events,
        httpClient,
        https,
        net,
        perf,
        dc,
        decode,
      };
    }
  }
  const moduleHooks = request.modules.some(
    (source) => source?.id === nodeBuiltins.module.source,
  );
  const hookUrls = moduleHooks
    ? moduleHookUrls(
        request,
        workers !== undefined,
        options.nodeVm !== undefined,
      )
    : undefined;
  const importMetaUrls = usesImportMeta
    ? moduleHookUrls(request, false, false).slice(0, request.modules.length)
    : undefined;
  const useDynamicFunctionService = options.evalService !== undefined;
  const useEvalService =
    useDynamicFunctionService &&
    selectedInstallers.includes("installEvalIntrinsic");
  const usesCryptoStreams = request.modules.some(
    (source) =>
      source !== undefined &&
      source.id === "packages/native-runtime/src/node/crypto-streams.ts",
  );
  const usesZlibPublic = request.modules.some(
    (source) =>
      source !== undefined &&
      source.id === "packages/native-runtime/src/node/zlib-public.ts",
  );
  const dnsModule = "packages/native-runtime/src/node/net-host.ts";
  // Key fs off fs-promises.ts (imported by node:fs and node:fs/promises), not
  // fs-turn.ts, because process-stdio -> descriptor-streams -> fs-sync pulls
  // fs-turn.ts into every Node program even when node:fs is unused.
  const fsPromisesModule = "packages/native-runtime/src/node/fs-promises.ts";
  const fsJobsModule = "packages/native-runtime/src/node/fs-syscalls.ts";
  const blockingModule = "packages/native-runtime/src/node/crypto-host.ts";
  // The resolver host is usually typed, so a general importer sees it only
  // as a boundary.
  const usesDns =
    request.modules.some((source) => source?.id === dnsModule) ||
    request.boundaries.some((source) => source?.id === dnsModule);
  const usesFs = request.modules.some(
    (source) => source?.id === fsPromisesModule,
  );
  const blockingJobs =
    eventLoop !== undefined &&
    options.blockingPool !== false &&
    (usesCryptoStreams || usesZlibPublic || usesDns || usesFs)
      ? {
          jobs: blockingModule,
          dns: usesDns,
          fs: usesFs,
          compression: usesZlibPublic,
          cipherCleanup: usesCryptoStreams,
          digestCleanup: usesCryptoStreams,
        }
      : undefined;
  const useIdleMemory =
    eventLoop !== undefined && eventLoop.memory !== undefined;
  const useGcTrace = useIdleMemory && options.sharedMemory !== undefined;
  const rawClosedWorldPlan = installers.closedWorldPlan();
  const closedWorldPlan =
    rawClosedWorldPlan.closedWorld &&
    options.evalService === undefined &&
    options.nodeVm === undefined &&
    workers === undefined &&
    request.boundaries.length === 0 &&
    mixed === undefined &&
    companions === undefined &&
    !typedWorkerEntry
      ? rawClosedWorldPlan
      : undefined;
  const text = generalHostSource(
    imports,
    creates,
    edges,
    vmIndex + (options.nodeVm === undefined ? 0 : 1),
    entryIndex,
    hostStart,
    request.start,
    processIndex,
    output !== undefined,
    selectedInstallers,
    adapters.functions + errors.functions,
    eventLoop !== undefined,
    workers,
    names,
    mixed,
    typedWorkerEntry,
    typedGuestPlans.length,
    useWeakStorage,
    useSharedMemory,
    useDateTime ? options.dateTime?.timeZonePath : undefined,
    options.nodeVm === undefined ? undefined : vmIndex,
    perfIndex,
    streamsIndex,
    networkIndex,
    consoleIndex,
    hookUrls,
    importMetaUrls,
    useRandom,
    useEvalService,
    useDynamicFunctionService,
    blockingJobs,
    useIdleMemory,
    useGcTrace,
    closedWorldPlan,
    networkTargets,
    eventsIndex,
    streamIndex,
    channelsIndex,
    typedEventLoopEntry,
    typedStartVoid,
    options.nativeScriptCalls === true,
  );
  const parsed = parseModule(createSourceTextView(text));
  if (!parsed.ok)
    return {
      ok: false,
      error:
        "general host: " +
        parsed.error.message +
        " at " +
        String(parsed.error.start),
    };
  const hostModule: Module =
    options.nativeScriptCalls === true
      ? rewriteModule(parsed.value, {
          expression: (mapped: Expression): Expression => {
            if (mapped.kind === "call") {
              const callee = mapped.callee;
              if (
                callee.kind === "identifier" &&
                (callee.name === "__tintScriptCall" ||
                  callee.name === "__tintScriptListCall")
              ) {
                const entryArg = mapped.arguments[0];
                const calleeArg = mapped.arguments[1];
                const receiverArg = mapped.arguments[2];
                if (
                  entryArg === undefined ||
                  calleeArg === undefined ||
                  receiverArg === undefined
                )
                  throw "HOST_SCRIPT_CALL_INVARIANT";
                if (callee.name === "__tintScriptListCall") {
                  const newTargetArg = mapped.arguments[3];
                  const argsArg = mapped.arguments[4];
                  if (newTargetArg === undefined || argsArg === undefined)
                    throw "HOST_SCRIPT_CALL_INVARIANT";
                  return {
                    ...mapped,
                    callee: entryArg,
                    scriptCall: true,
                    arguments: [calleeArg, receiverArg, newTargetArg, argsArg],
                  };
                }
                const undef: Expression = {
                  kind: "identifier",
                  name: "undefined",
                  start: mapped.start,
                  end: mapped.end,
                };
                const callArgs: Expression[] = [
                  calleeArg,
                  receiverArg,
                  undef,
                  undef,
                ];
                for (let i = 3; i < mapped.arguments.length; i++) {
                  const arg = mapped.arguments[i];
                  if (arg !== undefined) callArgs.push(arg);
                }
                return {
                  ...mapped,
                  callee: entryArg,
                  scriptCall: true,
                  arguments: callArgs,
                };
              }
            }
            return mapped;
          },
        })
      : parsed.value;
  const hostDependencies = stringMap([
    { key: "objects", value: runtime.objects },
    { key: "modules", value: runtime.modules },
    { key: "global", value: runtime.globalEnvironment },
  ]);
  if (output !== undefined) hostDependencies.set("output", output.module);
  if (blockingJobs !== undefined) {
    hostDependencies.set("node-crypto-jobs", blockingJobs.jobs);
    if (blockingJobs.dns) hostDependencies.set("node-dns-jobs", dnsModule);
    if (blockingJobs.fs) hostDependencies.set("node-fs-jobs", fsJobsModule);
    if (blockingJobs.compression)
      hostDependencies.set(
        "node-compression-jobs",
        "packages/native-runtime/src/node/compression-host.ts",
      );
    if (blockingJobs.cipherCleanup)
      hostDependencies.set(
        "node-crypto-cleanup",
        "packages/native-runtime/src/node/crypto-stream-host.ts",
      );
    if (blockingJobs.digestCleanup)
      hostDependencies.set(
        "node-crypto-digests",
        "packages/native-runtime/src/node/crypto.ts",
      );
  }
  if (hookUrls !== undefined)
    hostDependencies.set(
      "node-module-host",
      "packages/native-runtime/src/node/module-host.ts",
    );
  const optNodeVm = options.nodeVm;
  if (optNodeVm !== undefined) {
    hostDependencies.set("node-vm", optNodeVm.module);
    hostDependencies.set("script-service", optNodeVm.service);
  }
  const optEvalService = options.evalService;
  if (useDynamicFunctionService && optEvalService !== undefined) {
    hostDependencies.set("evaluator", optEvalService.evaluator);
    hostDependencies.set("script-service", optEvalService.service);
  }
  if (eventLoop !== undefined) {
    hostDependencies.set("node-event-globals", eventLoop.globals);
    hostDependencies.set("node-event-driver", eventLoop.driver);
    hostDependencies.set("node-event-clock", eventLoop.clock);
    hostDependencies.set("node-event-reactor", eventLoop.reactor);
    if (eventLoop.memory !== undefined)
      hostDependencies.set("node-event-memory", eventLoop.memory);
    if (useGcTrace && options.sharedMemory !== undefined)
      hostDependencies.set(
        "node-event-atomics",
        options.sharedMemory.sharedAtomics,
      );
  }
  if (workers !== undefined) {
    hostDependencies.set("worker-host", workers.host);
    hostDependencies.set("worker-platform", workers.threadHost);
    hostDependencies.set("worker-lifecycle", workers.lifecycle);
    hostDependencies.set("worker-shared", workers.shared);
  }
  const capabilityRuntimes: RuntimeSource[] = [];
  if (useDynamicFunctionService || optNodeVm !== undefined) {
    capabilityRuntimes.push({
      module: runtime.globalEnvironment,
      namespace: "general-direct-eval-site",
      retainedExports: ["viewDirectEvalSite"],
    });
  }
  const capabilityHostBindings: NativeHostBinding[] = [];
  const capabilityWeakBindings: NativeWeakBinding[] = [];
  const capabilityForeignMemoryBindings: NativeForeignMemoryBinding[] = [];
  if (
    selectedInstallers.includes("installFinalizationRegistryIntrinsics") &&
    useWeakStorage
  ) {
    capabilityRuntimes.push({
      module: runtime.objects,
      namespace: "general-finalization",
      retainedExports: ["viewWeakRegistryOwner"],
    });
  }
  if (useWeakStorage && options.weakStorage !== undefined) {
    const weak = options.weakStorage;
    hostDependencies.set("weak-storage", weak);
    capabilityRuntimes.push({
      module: weak,
      namespace: "general-weak-storage",
      retainedExports: [
        "createWeakSlot",
        "weakSlotKey",
        "weakSlotValue",
        "setWeakSlotValue",
        "clearWeakSlot",
      ],
    });
    capabilityWeakBindings.push(
      { module: weak, name: "createWeakSlot", operation: "new" },
      { module: weak, name: "weakSlotKey", operation: "key" },
      { module: weak, name: "weakSlotValue", operation: "value" },
      { module: weak, name: "setWeakSlotValue", operation: "set-value" },
      { module: weak, name: "clearWeakSlot", operation: "clear" },
    );
  }
  if (useSharedMemory && options.sharedMemory !== undefined) {
    const sm = options.sharedMemory;
    hostDependencies.set("shared-blocks", sm.sharedBlocks);
    hostDependencies.set("shared-memory", sm.memory);
    capabilityRuntimes.push(
      {
        module: sm.sharedAtomics,
        namespace: "general-shared-atomics",
        retainedExports: [
          "readSharedUnsigned",
          "writeSharedUnsigned",
          "readSharedWord64",
          "writeSharedWord64",
          "compareExchangeSharedWord64",
          "compareExchangeSharedUnsigned",
        ],
      },
      {
        module: sm.memory,
        namespace: "general-shared-memory",
        retainedExports: ["mapMemory", "unmapMemory", "collectGarbage"],
      },
      {
        module: sm.adoptExternal,
        namespace: "general-shared-adopt",
        retainedExports: ["adoptExternal"],
      },
    );
    capabilityHostBindings.push(
      {
        module: sm.sharedAtomics,
        name: "readSharedUnsigned",
        operation: "shared-read-unsigned",
      },
      {
        module: sm.sharedAtomics,
        name: "writeSharedUnsigned",
        operation: "shared-write-unsigned",
      },
      {
        module: sm.sharedAtomics,
        name: "readSharedWord64",
        operation: "shared-read-word64",
      },
      {
        module: sm.sharedAtomics,
        name: "writeSharedWord64",
        operation: "shared-write-word64",
      },
      {
        module: sm.sharedAtomics,
        name: "compareExchangeSharedWord64",
        operation: "shared-compare-exchange-word64",
      },
      {
        module: sm.sharedAtomics,
        name: "compareExchangeSharedUnsigned",
        operation: "shared-compare-exchange-unsigned",
      },
      { module: sm.memory, name: "mapMemory", operation: "memory-map" },
      { module: sm.memory, name: "unmapMemory", operation: "memory-unmap" },
      {
        module: sm.memory,
        name: "collectGarbage",
        operation: "collect-garbage",
      },
    );
    capabilityForeignMemoryBindings.push({
      module: sm.adoptExternal,
      name: "adoptExternal",
      operation: "adopt",
    });
  }
  if (useDateTime && options.dateTime !== undefined) {
    const dt = options.dateTime;
    hostDependencies.set("date-clock", dt.clock);
    hostDependencies.set("date-fs", dt.fs);
    hostDependencies.set("date-files", dt.files);
    hostDependencies.set("date-tzif", dt.tzif);
    capabilityRuntimes.push({
      module: dt.clock,
      namespace: "general-wall-clock",
      retainedExports: ["wallClockMilliseconds"],
    });
    capabilityHostBindings.push({
      module: dt.clock,
      name: "wallClockMilliseconds",
      operation: "wall-clock-time",
    });
  }
  if (
    useIdleMemory &&
    eventLoop !== undefined &&
    eventLoop.memory !== undefined
  ) {
    const memoryModule = eventLoop.memory;
    const neededExports = useGcTrace
      ? ["idleCollectGarbage", "currentContextDomain", "readMemoryWord"]
      : ["idleCollectGarbage"];
    const existing = capabilityRuntimes.findIndex(
      (entry) => entry !== undefined && entry.module === memoryModule,
    );
    if (existing >= 0) {
      const prior = capabilityRuntimes[existing];
      if (prior !== undefined) {
        const priorExports = prior.retainedExports;
        const exports: string[] = [];
        if (priorExports !== undefined) {
          for (let i = 0; i < priorExports.length; i++) {
            const name = priorExports[i];
            if (name !== undefined) exports.push(name);
          }
        }
        for (const needed of neededExports) {
          if (!exports.includes(needed)) exports.push(needed);
        }
        capabilityRuntimes[existing] = {
          module: prior.module,
          namespace: prior.namespace,
          retainedExports: exports,
        };
      }
    } else {
      capabilityRuntimes.push({
        module: memoryModule,
        namespace: "node-event-memory",
        retainedExports: neededExports,
      });
    }
    const pushBinding = (
      module: string,
      name: string,
      operation: NativeHostBinding["operation"],
    ): void => {
      if (
        !capabilityHostBindings.some(
          (binding) => binding.module === module && binding.name === name,
        )
      ) {
        capabilityHostBindings.push({ module, name, operation });
      }
    };
    pushBinding(memoryModule, "idleCollectGarbage", "idle-collect");
    const sharedMemory = options.sharedMemory;
    if (useGcTrace && sharedMemory !== undefined) {
      pushBinding(memoryModule, "currentContextDomain", "context-domain");
      pushBinding(memoryModule, "readMemoryWord", "memory-read-word");
      const atomicsModule = sharedMemory.sharedAtomics;
      const existingAtomics = capabilityRuntimes.findIndex(
        (entry) => entry !== undefined && entry.module === atomicsModule,
      );
      if (existingAtomics >= 0) {
        const prior = capabilityRuntimes[existingAtomics];
        if (prior !== undefined) {
          const exports = (prior.retainedExports ?? []).slice();
          if (!exports.includes("writeSharedWord64"))
            exports.push("writeSharedWord64");
          capabilityRuntimes[existingAtomics] = {
            module: prior.module,
            namespace: prior.namespace,
            retainedExports: exports,
          };
        }
      } else {
        capabilityRuntimes.push({
          module: atomicsModule,
          namespace: "node-event-atomics",
          retainedExports: ["writeSharedWord64"],
        });
      }
      pushBinding(atomicsModule, "writeSharedWord64", "shared-write-word64");
    }
  }
  if (useRandom && options.random !== undefined) {
    const rand = options.random;
    hostDependencies.set("host-random", rand);
    capabilityRuntimes.push({
      module: rand,
      namespace: "general-random",
      retainedExports: ["randomUint32"],
    });
    capabilityHostBindings.push({
      module: rand,
      name: "randomUint32",
      operation: "random-word",
    });
  }
  if (typedBindings !== undefined)
    hostDependencies.set("typed-worker-bindings", typedBindings);
  if (typedEntry !== undefined)
    hostDependencies.set(typedEntry.id, typedEntry.id);
  for (const module of generated)
    if (module !== undefined) hostDependencies.set(module.id, module.id);
  for (const boundary of request.boundaries)
    if (boundary !== undefined) hostDependencies.set(boundary.id, boundary.id);
  for (const record of request.records ?? [])
    if (record !== undefined)
      hostDependencies.set(record.module, record.module);
  if ((request.records ?? []).length !== 0 || errors.stubs !== "")
    hostDependencies.set("views", viewsId);
  generated.push({
    id: hostId,
    module: hostModule,
    dependencies: hostDependencies,
  });
  const records = request.records ?? [];
  const owner = original.trigger?.owner;
  const unitName = mixed?.name ?? companions?.name;
  function buildProgramResult(
    recordBindingsList?: readonly NativeRecordBinding[],
    extraRuntimes?: readonly RuntimeSource[],
  ): GeneralProgram {
    let value: GeneralProgramValue = {
      modules: generated,
      entry: hostId,
    };
    if (unitName !== undefined && owner !== undefined) {
      const unitEntry = {
        module: owner.module,
        name: unitName,
        start: owner.start,
        end: owner.end,
      };
      if (companions?.kind === "class")
        value = { ...value, classes: [unitEntry] };
      else value = { ...value, functions: [unitEntry] };
    }
    if (capabilityHostBindings.length !== 0)
      value = { ...value, hostBindings: capabilityHostBindings };
    if (capabilityWeakBindings.length !== 0)
      value = { ...value, weakBindings: capabilityWeakBindings };
    if (capabilityForeignMemoryBindings.length !== 0)
      value = {
        ...value,
        foreignMemoryBindings: capabilityForeignMemoryBindings,
      };
    if (recordBindingsList !== undefined)
      value = { ...value, recordBindings: recordBindingsList };
    if (extraRuntimes !== undefined && extraRuntimes.length !== 0)
      value = { ...value, runtimes: extraRuntimes };
    else if (capabilityRuntimes.length !== 0)
      value = { ...value, runtimes: capabilityRuntimes };
    if (
      recordBindingsList === undefined &&
      typedBindings !== undefined &&
      typedGraph !== undefined &&
      typedEntry !== undefined &&
      requestStart !== undefined
    ) {
      value = {
        ...value,
        workerEvaluation: workerEvaluations(
          typedEntry.id,
          requestStart,
          typedWorkerModules,
          typedGuestPlans,
        ),
        moduleConstructors: [
          {
            module: typedBindings,
            name: "Worker",
            factory: "constructWorker",
          },
        ],
      };
    }
    if (
      typedEventLoopEntry &&
      typedEntry !== undefined &&
      requestStart !== undefined &&
      typedEventLoopModules.length > 0
    ) {
      value = {
        ...value,
        workerEvaluation: [
          {
            entry: typedEntry.id,
            start: requestStart,
            modules: typedEventLoopModules,
          },
        ],
      };
    }
    if (typedGuests) value = { ...value, workerModules: typedGuestModules };
    else if (workerModules !== undefined) value = { ...value, workerModules };
    return { ok: true, value };
  }
  if (records.length === 0 && errors.stubs === "") return buildProgramResult();
  if (typedGuests)
    return { ok: false, error: "typed Worker entries require no boundaries" };
  const viewsParsed = parseModule(
    createSourceTextView(adapters.stubs + errors.stubs),
  );
  if (!viewsParsed.ok)
    return {
      ok: false,
      error: "general views: " + viewsParsed.error.message,
    };
  const viewsDependencies = new Map<string, string>();
  if (hasNodeErrors) viewsDependencies.set("node-errors", nodeErrorModule);
  if (hasNodeTypeErrors)
    viewsDependencies.set("node-type-error", nodeTypeErrorModule);
  for (const record of records)
    if (record !== undefined)
      viewsDependencies.set(record.module, record.module);
  generated.push({
    id: viewsId,
    module: viewsParsed.value,
    dependencies: viewsDependencies,
  });
  const viewSlots: NativeRecordBinding[] = [];
  for (const binding of errors.bindings) {
    if (binding !== undefined)
      viewSlots.push({
        module: viewsId,
        name: binding.name,
        operation: binding.operation,
      });
  }
  for (let i = 0; i < records.length; i++) {
    viewSlots.push({
      module: viewsId,
      name: "viewSlot" + i,
      operation: "view-slot",
    });
    viewSlots.push({
      module: viewsId,
      name: "setViewSlot" + i,
      operation: "set-view-slot",
    });
  }
  const retainedExports: string[] = [];
  for (const binding of viewSlots)
    if (binding !== undefined) retainedExports.push(binding.name);
  if (errors.stubs !== "") retainedExports.push("nativeErrorReceiver");
  if (
    selectedInstallers.includes("installFinalizationRegistryIntrinsics") &&
    useWeakStorage
  )
    viewSlots.push({
      module: runtime.objects,
      name: "viewWeakRegistryOwner",
      operation: "view",
    });
  const allViewRuntimes: RuntimeSource[] = [
    { module: viewsId, namespace: "general-record-views", retainedExports },
  ];
  for (const rt of capabilityRuntimes)
    if (rt !== undefined) allViewRuntimes.push(rt);
  return buildProgramResult(viewSlots, allViewRuntimes);
}

/** The deferred evaluation scopes: the main entry's, then each typed Worker
 * entry's start function. */
function workerEvaluations(
  entry: string,
  start: string,
  mainModules: Set<string>,
  guests: readonly TypedGuestPlan[],
): WorkerEvaluation[] {
  const modules: string[] = [];
  for (const id of mainModules) modules.push(id);
  const evaluations: WorkerEvaluation[] = [{ entry, start, modules }];
  for (const guest of guests) {
    if (guest === undefined) throw "typed Worker plan invariant";
    const deferred: string[] = [guest.start.id];
    for (const id of guest.deferred) deferred.push(id);
    evaluations.push({
      entry: guest.start.id,
      start: "start",
      modules: deferred,
    });
  }
  return evaluations;
}
/** The retained stubs see only native layout identities and traced slots.
 * Publication lives in the host, where the shared realm is available. */
interface ErrorRecordBinding {
  readonly name: string;
  readonly operation: NativeRecordBinding["operation"];
}

function errorAdapters(
  enabled: boolean,
  nodeErrors: boolean,
  nodeTypeErrors: boolean,
): {
  imports: string;
  functions: string;
  stubs: string;
  bindings: ErrorRecordBinding[];
} {
  const bindings: ErrorRecordBinding[] = [];
  if (!enabled) return { imports: "", functions: "", stubs: "", bindings };
  const imports: string[] = [];
  let stubs = "",
    lookup = "",
    publish = "";
  function adapter(layout: string, suffix: string, initializer: string): void {
    const project = "project" + suffix,
      get = "get" + suffix + "View",
      set = "set" + suffix + "View";
    imports.push(project, get, set);
    stubs += `export function ${project}(value:unknown):${layout}|undefined { throw "UNBOUND_ERROR_PROJECTION"; }
export function ${get}(error:${layout}):unknown { throw "UNBOUND_ERROR_VIEW_SLOT"; }
export function ${set}(error:${layout}, view:unknown):void { throw "UNBOUND_ERROR_VIEW_SLOT"; }
`;
    bindings.push(
      { name: project, operation: "view" },
      { name: get, operation: "view-slot" },
      { name: set, operation: "set-view-slot" },
    );
    lookup += `{const native=${project}(value);if(native!==undefined){
 const cached=${get}(native);return cached===undefined?value:cached;
 }}\n`;
    publish += `{const native=${project}(value);if(native!==undefined){
 const cached=${get}(native);if(cached!==undefined)return cached;
 const program=programRealm();
 const view:unknown=${initializer};
 ${set}(native,view);return view;
 }}\n`;
  }
  for (const [kind, intrinsic] of [
    ["Error", "error"],
    ["TypeError", "type"],
    ["RangeError", "range"],
    ["ReferenceError", "reference"],
  ]) {
    if (kind === undefined || intrinsic === undefined)
      throw "native error adapter invariant";
    const layout = "Native" + kind;
    // The flag's name partitions otherwise identical physical layouts.
    const flag = "has" + kind + "Message";
    stubs += `export interface ${layout} { readonly message: string; readonly ${flag}: boolean }\n`;
    adapter(
      layout,
      kind,
      `createNativeErrorView(program.realm,program.hooks,${quoteString(intrinsic)},native.message,native.${flag},value,program.object)`,
    );
  }
  let factories = "createNativeErrorView,prepareRealmErrorArgument";
  if (nodeErrors || nodeTypeErrors) factories += ",createNativeCodedErrorView";
  if (nodeErrors) {
    factories += ",createNativeSystemErrorView";
    stubs +=
      'import type {NativeCodedError,NativeCodedRangeError,NativeSystemError} from "node-errors";\n';
    adapter(
      "NativeCodedError",
      "NativeCodedError",
      'createNativeCodedErrorView(program.realm,program.hooks,"error",native.message,native.code,native.errno,false,value,program.object,native.syscall)',
    );
    adapter(
      "NativeCodedRangeError",
      "NativeCodedRangeError",
      'createNativeCodedErrorView(program.realm,program.hooks,"range",native.message,native.code,undefined,native.rangeErrorCodeFirst,value,program.object)',
    );
    adapter(
      "NativeSystemError",
      "NativeSystemError",
      "createNativeSystemErrorView(program.realm,program.hooks,native.message,native.info.errno,native.info.code,native.info.message,native.info.syscall,value,program.object)",
    );
  }
  if (nodeTypeErrors) {
    stubs += 'import type {NativeCodedTypeError} from "node-type-error";\n';
    adapter(
      "NativeCodedTypeError",
      "NativeCodedTypeError",
      'createNativeCodedErrorView(program.realm,program.hooks,"type",native.message,native.code,undefined,false,value,program.object)',
    );
  }
  stubs += `export function nativeErrorReceiver(value:unknown):unknown {
${lookup}return value;
}\n`;
  return {
    imports: `import {${imports.join(",")}} from "views";\nimport {${factories}} from "objects";\n`,
    // Only objects are errors: other values, such as most results of typed
    // exports, skip the class tests.
    functions: `function publishRealmError(value:unknown):unknown {
${publish}return value;
}
function toRealmError(value:unknown):unknown {
return typeof value==="object"&&value!==null?publishRealmError(value):value;
}
function fromRealmError(value:unknown):unknown {
 const program=programRealm();
 return prepareRealmErrorArgument(value,program.realm,program.hooks,program.object);
}\n`,
    stubs,
    bindings,
  };
}

/** Generated record adapters: per boundary record i, the view-slot binding
 * stubs `viewSlot<i>`/`setViewSlot<i>` (bound by record bindings),
 * `toGeneral<i>` (the record's cached view, created on first crossing) and
 * `fromGeneral<i>` (a view's record, after a checked downcast; any other
 * value is a TypeError, since the declared type is a contract). */
function recordAdapters(records: readonly BoundaryRecord[]): {
  readonly imports: string;
  readonly functions: string;
  /** The view-slot stubs: a runtime module, since record bindings bind
   * runtime exports. */
  readonly stubs: string;
  readonly index: ReadonlyMap<string, number>;
} {
  const index = new Map<string, number>();
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record === undefined) throw "boundary record invariant";
    index.set(record.key, i);
  }
  let imports = "",
    functions = "",
    stubs = "";
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record === undefined) throw "boundary record invariant";
    const type = "Record" + i;
    imports +=
      "import type {" +
      record.name +
      " as " +
      type +
      "} from " +
      quoteString(record.module) +
      ";\n";
    const keys: string[] = [],
      writable: string[] = [];
    let reads = "",
      writes = "";
    for (let f = 0; f < record.fields.length; f++) {
      const field = record.fields[f];
      if (field === undefined) throw "boundary field invariant";
      const access = "record." + field.name;
      keys.push(quoteString(field.name));
      writable.push(String(!field.readonly));
      reads +=
        "case " + f + ":return " + toGeneral(access, field.record, index) + ";";
      if (!field.readonly)
        writes +=
          "case " +
          f +
          ":" +
          access +
          "=" +
          fromGeneral("value", field.classes, field.record, index) +
          ";return;";
    }
    const fields =
      "{keys:[" +
      keys.join(",") +
      "],writable:[" +
      writable.join(",") +
      "],read:(field:number):unknown=>{switch(field){" +
      reads +
      "}return undefined;},write:(field:number,value:unknown):void=>{switch(field){" +
      writes +
      '}throw "RECORD_VIEW_READONLY";}}';
    stubs +=
      "import type {" +
      record.name +
      " as " +
      type +
      "} from " +
      quoteString(record.module) +
      ";\n" +
      "export function viewSlot" +
      i +
      "(record:" +
      type +
      '):unknown{throw "UNBOUND_VIEW_SLOT";}\n' +
      "export function setViewSlot" +
      i +
      "(record:" +
      type +
      ',view:unknown):void{throw "UNBOUND_VIEW_SLOT";}\n';
    imports +=
      "import {viewSlot" + i + ",setViewSlot" + i + '} from "views";\n';
    functions +=
      "function toGeneral" +
      i +
      "(record:" +
      type +
      "):unknown{\n" +
      " const cached=viewSlot" +
      i +
      "(record);if(cached!==undefined)return cached;\n" +
      " const realm=programRealm().realm;\n" +
      " const view:unknown=createRecordView(realm.objectPrototype,record," +
      fields +
      ");\n" +
      " setViewSlot" +
      i +
      "(record,view);return view;\n}\n" +
      "function fromGeneral" +
      i +
      "(value:unknown):" +
      type +
      "{\n" +
      " const realm=programRealm().realm;\n" +
      " const object=viewObjectValue(value,realm.objectPrototype);\n" +
      " const record=object===undefined?undefined:typedRecordOf(object);\n" +
      " if(record===undefined)return rejectArgument(realm);\n" +
      " try{return record as " +
      type +
      ";}catch(error){return rejectArgument(realm);}\n}\n";
  }
  return { imports, functions, stubs, index };
}

/** A typed value as a general one: records become their views. */
function toGeneral(
  value: string,
  record: BoundaryRecordUse | undefined,
  index: ReadonlyMap<string, number>,
): string {
  if (
    record === undefined ||
    record.error !== undefined ||
    record.dynamic !== undefined
  )
    return "toRealmError(" + value + ")";
  const i = index.get(record.key);
  if (i === undefined) throw "boundary record index invariant";
  return record.optional
    ? "((r:Record" +
        i +
        "|undefined):unknown=>r===undefined?undefined:toGeneral" +
        i +
        "(r))(" +
        value +
        ")"
    : "toGeneral" + i + "(" + value + ")";
}

/** A general value checked into its declared type: primitives by class,
 * records from their views. */
function fromGeneral(
  value: string,
  classes: number,
  record: BoundaryRecordUse | undefined,
  index: ReadonlyMap<string, number>,
): string {
  if (record === undefined)
    return (classes & boundaryUnknown) !== 0
      ? "fromRealmError(" + value + ")"
      : checkedArgument(value, classes);
  if (record.error !== undefined)
    return (
      "(fromRealmError(" +
      value +
      ") as " +
      record.error +
      (record.optional ? "|undefined" : "") +
      ")"
    );
  const dynamic = record.dynamic;
  if (dynamic !== undefined)
    return (
      "(" +
      value +
      " as " +
      dynamic.name +
      (record.optional ? "|undefined" : "") +
      ")"
    );
  const i = index.get(record.key);
  if (i === undefined) throw "boundary record index invariant";
  return record.optional
    ? "((a:unknown):Record" +
        i +
        "|undefined=>a===undefined?undefined:fromGeneral" +
        i +
        "(a))(" +
        value +
        ")"
    : "fromGeneral" + i + "(" + value + ")";
}

/** Most parameters a typed export's view takes positionally
 * (ObjectWideRegisterCall). */
const typedExportRegisters: number = 6;

/** The general view of a typed export: `body`, over the actuals `a0`, `a1`, …,
 * in the narrowest register call form holding `arity` parameters. */
function typedExportFunction(
  name: string,
  arity: number,
  body: string,
): string {
  const wide = arity > 2;
  let parameters = "";
  for (let p = 0; p < (wide ? typedExportRegisters : 2); p++)
    parameters += ",a" + p + ":unknown";
  return (
    (wide ? "createWideTypedExportFunction" : "createTypedExportFunction") +
    "(realm," +
    quoteString(name) +
    ",(callee:unknown,receiver:unknown,newTarget:unknown,count:number" +
    parameters +
    "):unknown=>" +
    body +
    ")"
  );
}

/** A checked argument: the value narrowed to its declared primitive
 * classes, or a TypeError. */
function checkedArgument(value: string, classes: number): string {
  // `unknown` parameters take any value unchanged, keeping its identity.
  if ((classes & boundaryUnknown) !== 0) return value;
  // A variable is tested in place; a list element is bound first.
  const operand = value.endsWith("]") ? "a" : value;
  let expression = "rejectArgument(realm)";
  const tests: readonly {
    readonly bit: number;
    readonly test: string;
    readonly result: string;
  }[] = [
    { bit: boundaryNull, test: operand + "===null", result: "null" },
    {
      bit: boundaryUndefined,
      test: operand + "===undefined",
      result: "undefined",
    },
    {
      bit: boundaryBoolean,
      test: "typeof " + operand + '==="boolean"',
      result: operand,
    },
    {
      bit: boundaryString,
      test: "typeof " + operand + '==="string"',
      result: operand,
    },
    {
      bit: boundaryNumber,
      test: "typeof " + operand + '==="number"',
      result: operand,
    },
  ];
  const types: string[] = [];
  for (const item of tests) {
    if (item === undefined) continue;
    const bit = item.bit;
    if ((classes & bit) !== 0) {
      expression = item.test + "?" + item.result + ":" + expression;
      types.push(
        bit === boundaryNull
          ? "null"
          : bit === boundaryUndefined
            ? "undefined"
            : bit === boundaryBoolean
              ? "boolean"
              : bit === boundaryString
                ? "string"
                : "number",
      );
    }
  }
  if (operand === value) return "(" + expression + ")";
  return (
    "((a:unknown):" + types.join("|") + "=>" + expression + ")(" + value + ")"
  );
}

/** Arguments installers take after `(global object, realm, hooks)`. */
const installerArguments: ReadonlyMap<string, string> = stringMap([
  { key: "installTypedArrayIntrinsics", value: ',"little"' },
]);

/** The typed host for a general program. Module records are created on
 * first request and resolved per referrer, as the source graph resolved
 * them; the start export's result (a number, or undefined for 0) is the
 * exit status, and an uncaught exception or rejected evaluation exits 1. */
/** Each typed Worker isolate runs its entry's start function, then its loop. */
function typedGuestDispatch(count: number): string {
  if (count === 0) return "";
  let cases = "";
  for (let k = 0; k < count; k++)
    cases += "case " + k + ":status=typedWorker" + k + "();break;";
  return (
    "{if(control?.stopRequested()!==true)session.notifyOnline();let status=0;switch(moduleId){" +
    cases +
    'default:throw "unknown typed Worker entry";}events.loop.run("callback");return failed?1:status;}'
  );
}
/** Hook URLs name captured records, including the same built-ins that the
 * ordinary static and dynamic loader resolves. */
function moduleHookUrls(
  request: GeneralProgramRequest,
  workers: boolean,
  vm: boolean,
): string[] {
  const builtinById = new Map<string, string>();
  const canonical = new Set<string>();
  for (const builtin of registeredNodeBuiltins) {
    if (builtin === undefined) continue;
    canonical.add(builtin.specifier);
    if (builtin.source !== undefined)
      builtinById.set(builtin.source, builtin.specifier);
  }
  for (const source of request.modules) {
    if (source === undefined) continue;
    for (const [specifier, id] of source.dependencies)
      if (canonical.has(specifier)) builtinById.set(id, specifier);
  }
  const urls: string[] = [];
  for (const source of request.modules) {
    if (source === undefined) continue;
    const id = source.id;
    urls.push(
      builtinById.get(id) ??
        "file://" + (id.startsWith("/") ? "" : "/") + encodeFilePathURI(id),
    );
  }
  for (const source of request.boundaries) {
    if (source === undefined) continue;
    const id = source.id;
    urls.push(
      builtinById.get(id) ??
        "file://" + (id.startsWith("/") ? "" : "/") + encodeFilePathURI(id),
    );
  }
  if (workers) urls.push(nodeBuiltins.workers.specifier);
  if (vm) urls.push(nodeBuiltins.vm.specifier);
  return urls;
}

function generalHostSource(
  imports: string,
  creates: string,
  edges: string,
  count: number,
  entry: number,
  hostStart: string,
  startExport: string | undefined,
  processIndex: number,
  output: boolean,
  installers: readonly string[],
  adapters: string,
  nodeEventLoop: boolean,
  workers: GeneralNodeWorkers | undefined,
  names: readonly string[],
  mixed?: FunctionFallbackPlan,
  typedWorkerEntry: boolean = false,
  typedGuests: number = 0,
  useWeakStorage: boolean = false,
  useSharedMemory: boolean = false,
  dateTimeZonePath?: string,
  vmIndex?: number,
  perfIndex: number = -1,
  streamsIndex: number = -1,
  networkIndex: number = -1,
  consoleIndex: number = -1,
  hookUrls?: readonly string[],
  importMetaUrls?: readonly string[],
  useRandom: boolean = false,
  useEvalService: boolean = false,
  useDynamicFunctionService: boolean = false,
  blockingJobs?: {
    readonly jobs: string;
    readonly compression: boolean;
    readonly dns: boolean;
    readonly fs: boolean;
    readonly cipherCleanup: boolean;
    readonly digestCleanup: boolean;
  },
  useIdleMemory: boolean = false,
  useGcTrace: boolean = false,
  closedWorld?: ClosedWorldIntrinsicPlan,
  networkTargets?: NetworkPreludeTargets,
  eventsIndex: number = -1,
  streamIndex: number = -1,
  channelsIndex: number = -1,
  typedEventLoopEntry: boolean = false,
  typedStartVoid: boolean = false,
  nativeScriptCalls: boolean = false,
): string {
  let installs = "";
  let installedWeakStorage = false;
  const programInstallers: string[] = [];
  function addProgramImport(name: string): void {
    if (!programInstallers.includes(name)) programInstallers.push(name);
  }
  function emitPrunedOne(
    target: string,
    name: string,
    length: number,
    label: string,
  ): void {
    addProgramImport("installPrunedMethod");
    installs +=
      " installPrunedMethod(" +
      target +
      "," +
      quoteString(name) +
      "," +
      String(length) +
      ",realm,hooks," +
      quoteString(label) +
      ");\n";
  }
  function emitPrunedMany(
    target: string,
    prefix: string,
    names: readonly string[],
    lengths: readonly number[],
  ): void {
    addProgramImport("installPrunedMethods");
    let lengthLiterals = "";
    for (let i = 0; i < lengths.length; i++) {
      const len = lengths[i];
      if (len === undefined) continue;
      if (i > 0) lengthLiterals += ",";
      lengthLiterals += String(len);
    }
    installs +=
      " installPrunedMethods(" +
      target +
      "," +
      quoteString(prefix) +
      "," +
      quoteStringArray(names) +
      ",[" +
      lengthLiterals +
      "],realm,hooks);\n";
  }
  for (const installer of installers) {
    if (installer === undefined) throw "general installer invariant";
    if (installer === "installPromiseIntrinsics") {
      installs += " installProgramPromiseIntrinsics(core);\n";
      addProgramImport("installProgramPromiseIntrinsics");
      continue;
    }
    if (installer === "installObjectIntrinsics") {
      installs += " installProgramObjectIntrinsics(core);\n";
      continue;
    }
    if (installer === "installArrayIntrinsics") {
      if (closedWorld !== undefined) {
        addProgramImport("installProgramArrayCoreIntrinsics");
        installs +=
          " {const arrayCtor=installProgramArrayCoreIntrinsics(core);\n";
        if (closedWorld.arrayPrototypeCore) {
          addProgramImport("installArrayPrototypeCoreMethods");
          installs += " installArrayPrototypeCoreMethods(realm,hooks);\n";
        } else {
          emitPrunedMany(
            "realm.arrayPrototype",
            "Array.prototype",
            [
              "push",
              "pop",
              "shift",
              "unshift",
              "splice",
              "at",
              "slice",
              "fill",
              "copyWithin",
              "reverse",
              "indexOf",
              "lastIndexOf",
              "includes",
              "find",
              "findIndex",
              "findLast",
              "findLastIndex",
              "every",
              "some",
              "forEach",
              "reduce",
              "reduceRight",
              "filter",
              "map",
              "toLocaleString",
            ],
            [
              1, 0, 0, 1, 2, 1, 2, 1, 2, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
              1, 1, 0,
            ],
          );
        }
        if (closedWorld.arrayComposition) {
          addProgramImport("installArrayComposition");
          installs += " installArrayComposition(realm,hooks);\n";
        } else {
          emitPrunedMany(
            "realm.arrayPrototype",
            "Array.prototype",
            ["concat", "flat", "flatMap"],
            [1, 0, 1],
          );
        }
        if (closedWorld.arrayCopying) {
          addProgramImport("installArrayCopying");
          installs += " installArrayCopying(realm,hooks);\n";
        } else {
          emitPrunedMany(
            "realm.arrayPrototype",
            "Array.prototype",
            ["toReversed", "toSorted", "toSpliced", "with"],
            [0, 1, 2, 2],
          );
        }
        if (closedWorld.arraySorting) {
          addProgramImport("installArraySorting");
          installs += " installArraySorting(realm,hooks);\n";
        } else {
          emitPrunedOne(
            "realm.arrayPrototype",
            "sort",
            1,
            "Array.prototype.sort",
          );
        }
        if (closedWorld.arraySyncFactories) {
          addProgramImport("installArraySyncFactories");
          installs += " installArraySyncFactories(arrayCtor,realm,hooks);\n";
        } else {
          emitPrunedMany("arrayCtor", "Array", ["of", "from"], [0, 1]);
        }
        if (closedWorld.arrayFromAsync) {
          addProgramImport("installArrayFromAsyncFactory");
          installs += " installArrayFromAsyncFactory(arrayCtor,realm,hooks);\n";
        } else {
          emitPrunedOne("arrayCtor", "fromAsync", 1, "Array.fromAsync");
        }
        installs += ' }\n core.installed.add("installArrayIntrinsics");\n';
        continue;
      }
      installs += " installProgramArrayIntrinsics(core);\n";
      addProgramImport("installProgramArrayIntrinsics");
      continue;
    }
    if (installer === "installArrayBufferIntrinsics") {
      installs += " installProgramArrayBufferIntrinsics(core);\n";
      addProgramImport("installProgramArrayBufferIntrinsics");
      continue;
    }
    if (installer === "installTypedArrayIntrinsics") {
      installs += " installProgramTypedArrayIntrinsics(core);\n";
      addProgramImport("installProgramTypedArrayIntrinsics");
      continue;
    }
    if (installer === "installSharedArrayBufferIntrinsics") {
      if (workers !== undefined || !useSharedMemory) continue;
      addProgramImport("installSharedArrayBufferIntrinsics");
      addProgramImport("rejectUnsupportedExecution");
      installs += useWeakStorage
        ? ' {const shared=createNativeSharedBlockService(nativeSharedMemoryHost(),{pageSize:16384,maxBlocks:Number.MAX_SAFE_INTEGER,maxReservedBytes:Number.MAX_SAFE_INTEGER},nativeSharedAtomicMemoryHost(),undefined,{createWeakSlot:(key:unknown,value:unknown,ephemeron:boolean):unknown=>createWeakSlot(key,value,ephemeron),weakSlotKey:(cell:unknown):unknown=>weakSlotKey(cell),collectGarbage:():void=>{collectGarbage();}});if(!shared.ok)rejectUnsupportedExecution(realm);else installSharedArrayBufferIntrinsics(object,realm,hooks,shared.value);}\n core.installed.add("installSharedArrayBufferIntrinsics");\n'
        : ' {const shared=createNativeSharedBlockService(nativeSharedMemoryHost(),{pageSize:16384,maxBlocks:Number.MAX_SAFE_INTEGER,maxReservedBytes:Number.MAX_SAFE_INTEGER},nativeSharedAtomicMemoryHost());if(!shared.ok)rejectUnsupportedExecution(realm);else installSharedArrayBufferIntrinsics(object,realm,hooks,shared.value);}\n core.installed.add("installSharedArrayBufferIntrinsics");\n';
      continue;
    }
    if (installer === "installAtomicsIntrinsics") {
      if (workers !== undefined) continue;
      addProgramImport("installAtomicsIntrinsics");
      installs +=
        ' installAtomicsIntrinsics(object,realm,hooks,{lockFree1:true,lockFree2:true,lockFree8:true});\n core.installed.add("installAtomicsIntrinsics");\n';
      continue;
    }
    if (
      useWeakStorage &&
      !installedWeakStorage &&
      (installer === "installWeakCollectionIntrinsics" ||
        installer === "installWeakRefIntrinsics" ||
        installer === "installFinalizationRegistryIntrinsics" ||
        installer === "installWebEventIntrinsics")
    ) {
      installedWeakStorage = true;
      installs +=
        " if(realm.agent.weakStorage===undefined)realm.agent.weakStorage={create:(key:unknown,value:unknown,ephemeron:boolean):unknown=>createWeakSlot(key,value,ephemeron),key:(cell:unknown):unknown=>weakSlotKey(cell),value:(cell:unknown):unknown=>weakSlotValue(cell),setValue:(cell:unknown,value:unknown):void=>{setWeakSlotValue(cell,value);},clear:(cell:unknown):void=>{clearWeakSlot(cell);}};\n";
    }
    if (
      installer === "installPrimitiveIntrinsics" &&
      dateTimeZonePath !== undefined
    ) {
      addProgramImport("installDateTimeZone");
      installs +=
        " realm.wallClockMilliseconds=():number=>wallClockMilliseconds();\n" +
        " {const tzBytes=readFile<number>(createNativeFileHost()," +
        quoteString(dateTimeZonePath) +
        ",1048576);if(tzBytes.ok){const tzZone=createTzifZone(tzBytes.value);if(tzZone.ok)installDateTimeZone(realm,tzZone.value);}}\n";
    }
    if (
      installer === "installPrimitiveIntrinsics" &&
      closedWorld !== undefined
    ) {
      if (closedWorld.date) {
        addProgramImport("installDateIntrinsics");
        installs += " installDateIntrinsics(object,realm,hooks);\n";
      }
      if (closedWorld.bigInt) {
        addProgramImport("installBigIntIntrinsics");
        installs += " installBigIntIntrinsics(object,realm,hooks);\n";
      }
      if (closedWorld.uri) {
        addProgramImport("installURIIntrinsics");
        installs += " installURIIntrinsics(object,realm,hooks);\n";
      }
      if (closedWorld.json) {
        addProgramImport("installJSONCore");
        installs += " {const jsonObj=installJSONCore(object,realm,hooks);\n";
        if (closedWorld.jsonStringify) {
          addProgramImport("installJSONStringifyMethod");
          installs += " installJSONStringifyMethod(jsonObj,realm,hooks);\n";
        } else {
          emitPrunedOne("jsonObj", "stringify", 3, "JSON.stringify");
        }
        if (closedWorld.jsonParse) {
          addProgramImport("installJSONParseMethod");
          installs += " installJSONParseMethod(jsonObj,realm,hooks);\n";
        } else {
          emitPrunedOne("jsonObj", "parse", 2, "JSON.parse");
        }
        installs += " }\n";
      }
      addProgramImport("installCorePrimitiveIntrinsics");
      installs += " installCorePrimitiveIntrinsics(object,realm,hooks);\n";
      if (closedWorld.numberFormattingBasic) {
        addProgramImport("installNumberFormattingBasic");
        installs += " installNumberFormattingBasic(realm,hooks);\n";
      } else {
        emitPrunedMany(
          "realm.numberPrototype",
          "Number.prototype",
          ["toFixed", "toExponential", "toPrecision"],
          [1, 1, 1],
        );
      }
      if (closedWorld.numberLocaleString) {
        addProgramImport("installNumberLocaleString");
        installs += " installNumberLocaleString(realm,hooks);\n";
      } else {
        emitPrunedOne(
          "realm.numberPrototype",
          "toLocaleString",
          0,
          "Number.prototype.toLocaleString",
        );
      }
      if (closedWorld.stringRegExp) {
        addProgramImport("installStringRegExpMethods");
        installs += " installStringRegExpMethods(realm,hooks);\n";
      } else {
        emitPrunedMany(
          "realm.stringPrototype",
          "String.prototype",
          ["split", "replace", "replaceAll", "match", "matchAll", "search"],
          [2, 2, 2, 1, 1, 1],
        );
      }
      if (closedWorld.stringHTML) {
        addProgramImport("installStringHTMLMethods");
        installs += " installStringHTMLMethods(realm,hooks);\n";
      } else {
        emitPrunedMany(
          "realm.stringPrototype",
          "String.prototype",
          [
            "anchor",
            "big",
            "blink",
            "bold",
            "fixed",
            "fontcolor",
            "fontsize",
            "italics",
            "link",
            "small",
            "strike",
            "sub",
            "sup",
          ],
          [1, 0, 0, 0, 0, 1, 1, 0, 1, 0, 0, 0, 0],
        );
      }
      if (closedWorld.stringBasicCasing) {
        addProgramImport("installStringBasicCasingMethods");
        installs += " installStringBasicCasingMethods(realm,hooks);\n";
      } else {
        emitPrunedMany(
          "realm.stringPrototype",
          "String.prototype",
          ["toLowerCase", "toUpperCase"],
          [0, 0],
        );
      }
      if (closedWorld.stringLocaleCasing) {
        addProgramImport("installStringLocaleCasingMethods");
        installs += " installStringLocaleCasingMethods(realm,hooks);\n";
      } else {
        emitPrunedMany(
          "realm.stringPrototype",
          "String.prototype",
          ["toLocaleLowerCase", "toLocaleUpperCase"],
          [0, 0],
        );
      }
      if (closedWorld.stringLocaleCompare) {
        addProgramImport("installStringLocaleCompare");
        installs += " installStringLocaleCompare(realm,hooks);\n";
      } else {
        emitPrunedOne(
          "realm.stringPrototype",
          "localeCompare",
          1,
          "String.prototype.localeCompare",
        );
      }
      if (closedWorld.stringNormalize) {
        addProgramImport("installStringNormalizeMethod");
        installs += " installStringNormalizeMethod(realm,hooks);\n";
      } else {
        emitPrunedOne(
          "realm.stringPrototype",
          "normalize",
          0,
          "String.prototype.normalize",
        );
      }
      installs += ' core.installed.add("installPrimitiveIntrinsics");\n';
      continue;
    }
    if (
      installer === "installIteratorConstructor" &&
      closedWorld !== undefined
    ) {
      addProgramImport("installIteratorConstructorBase");
      installs +=
        " {const iteratorCtor=installIteratorConstructorBase(object,realm,hooks);\n";
      if (closedWorld.iteratorFrom) {
        addProgramImport("installIteratorFrom");
        installs += " installIteratorFrom(iteratorCtor,realm,hooks);\n";
      } else {
        emitPrunedOne("iteratorCtor", "from", 1, "Iterator.from");
      }
      if (closedWorld.iteratorConsumers) {
        addProgramImport("installIteratorConsumers");
        installs += " installIteratorConsumers(realm,hooks);\n";
      } else {
        emitPrunedMany(
          "realm.iteratorPrototype",
          "Iterator.prototype",
          ["toArray", "forEach", "some", "every", "find", "reduce"],
          [0, 1, 1, 1, 1, 1],
        );
      }
      if (closedWorld.iteratorSearch) {
        addProgramImport("installIteratorSearch");
        installs += " installIteratorSearch(realm,hooks);\n";
      } else {
        emitPrunedMany(
          "realm.iteratorPrototype",
          "Iterator.prototype",
          ["includes", "join"],
          [1, 1],
        );
      }
      if (closedWorld.iteratorHelpers) {
        addProgramImport("installIteratorHelpers");
        installs += " installIteratorHelpers(realm,hooks,iteratorCtor);\n";
      } else {
        emitPrunedMany(
          "realm.iteratorPrototype",
          "Iterator.prototype",
          ["map", "filter", "flatMap", "take", "drop", "chunks", "windows"],
          [1, 1, 1, 1, 1, 1, 1],
        );
        emitPrunedMany(
          "iteratorCtor",
          "Iterator",
          ["concat", "zip", "zipKeyed"],
          [0, 1, 1],
        );
      }
      installs += ' }\n core.installed.add("installIteratorConstructor");\n';
      continue;
    }
    addProgramImport(installer);
    const extraArgs =
      installer === "installMathIntrinsics"
        ? useRandom
          ? ",():number=>randomNumber()"
          : ",undefined"
        : (installerArguments.get(installer) ?? "");
    installs +=
      " " +
      installer +
      "(object,realm,hooks" +
      extraArgs +
      ");\n core.installed.add(" +
      quoteString(installer) +
      ");\n";
  }
  const stdioDecl =
    workers === undefined
      ? ""
      : "let activeWorkerStdio:((fd:number,text:string)=>boolean)|undefined=undefined;\n";
  const stdioGuard =
    workers === undefined
      ? ""
      : "if(activeWorkerStdio!==undefined&&activeWorkerStdio(fd,text))return;";
  const write = output
    ? `${stdioDecl}function emit(fd:number,text:string):void{${stdioGuard}const bytes=new TextEncoder().encode(text);let offset=0;while(offset<bytes.length){const written=writeOutput(fd,bytes.subarray(offset));if(written===-4)continue;if(written<=0)return;offset+=written;}}`
    : `${stdioDecl}function emit(fd:number,text:string):void{${stdioGuard}}`;
  const eventImports = nodeEventLoop
    ? `import {installNodeEventLoopGlobals,drainPendingGcEntries} from "node-event-globals";
import {createReactorEventLoop,type ReactorEventLoop} from "node-event-driver";
import {monotonicMilliseconds} from "node-event-clock";${useIdleMemory ? (useGcTrace ? '\nimport {idleCollectGarbage,currentContextDomain,readMemoryWord} from "node-event-memory";\nimport {writeSharedWord64} from "node-event-atomics";' : '\nimport {idleCollectGarbage} from "node-event-memory";') : ""}
import {createReactor${workers === undefined && blockingJobs === undefined ? "" : ",signalReactor"}} from "node-event-reactor";`
    : "";
  const hostedByNode = workers?.nodeHosted === true;
  const threadHostFactory = hostedByNode
    ? "createNodeHostedWorkerThreadHost"
    : "createNativeWorkerThreadHost";
  const workerImports =
    workers === undefined
      ? ""
      : `
import {startNodeWorkerHost,reportWorkerError,resolveWorkerModuleId,type NodeWorkerSession} from "worker-host";
import {${threadHostFactory}} from "worker-platform";
import {runNativeWorker,type NativeWorkerTurnControl} from "worker-lifecycle";
import {nativeSharedMemoryHost,nativeWaiterParkingHost,type NativeSharedMemoryHost,type NativeWaiterParkingHost} from "worker-shared";`;
  const workerRegistry =
    workers === undefined
      ? ""
      : `
 const workerNames:readonly string[]=${quoteStringArray(names)};
 const session=startNodeWorkerHost({global:object,realm,reactor:events,
  memory,parking,threads:${threadHostFactory}(${hostedByNode ? "broker" : ""}),threadId,control,
  managedBytes:${workers.managedBytes},stackBytes:${workers.stackBytes},
  hasEvalService:realm.evalCompiler!==undefined,
  now:():number=>monotonicMilliseconds(),
  lookup:(filename:string):number|undefined=>resolveWorkerModuleId(filename,workerNames,readProcessCwd())
 });
 workerHost=session;
 const workers=session.exports;
 builtinProperty(object,"MessageChannel",workers.MessageChannel,true,true,hooks);
 builtinProperty(object,"MessagePort",workers.MessagePort,true,true,hooks);
 builtinProperty(object,"BroadcastChannel",workers.BroadcastChannel,true,true,hooks);
 {const navObj=viewObjectValue(getProperty<ScriptPropertyKey,unknown>(object,"navigator",object,hooks),object);if(navObj!==undefined)builtinProperty(navObj,"locks",workers.locks,true,true,hooks);}
 workers.attachWorkerMessageEmitter((value:unknown,sourceThreadId:number):boolean=>{
  let proc=processObject();
  if(proc===undefined)proc=viewObjectValue(getProperty<ScriptPropertyKey,unknown>(object,"process",object,hooks),object);
  if(proc===undefined)return false;
  const lcFn=getProperty<ScriptPropertyKey,unknown>(proc,"listenerCount",proc,hooks);
  const lcArgs:unknown[]=["workerMessage"];
  const lcRes=callObjectValue(lcFn,proc,lcArgs,object);
  const lcVal=lcRes.value;
  if(lcRes.error!=="none"||typeof lcVal!=="number"||lcVal<=0)return false;
  const emitFn=getProperty<ScriptPropertyKey,unknown>(proc,"emit",proc,hooks);
  const emitArgs:unknown[]=["workerMessage",value,sourceThreadId];
  const emitRes=callObjectValue(emitFn,proc,emitArgs,object);
  if(emitRes.error!=="none")throw emitRes.value;
  return emitRes.value===true;
 });
 activeWorkerStdio=(fd:number,text:string):boolean=>workers.writeStdio(fd,text);
 ${typedWorkerEntry ? 'initializeWorkerThreads(workers,realm);if(threadId===0){const status=typedStart();events.loop.run("callback");return failed?1:status;}' + typedGuestDispatch(typedGuests) : ""}`;
  const workerEventsSync =
    workers === undefined || eventsIndex < 0
      ? ""
      : "if(workerEventsSyncFn!==undefined&&records[" +
        String(eventsIndex) +
        ']?.status==="evaluated")workerEventsSyncFn();';
  const drainJobs =
    "drainScriptJobs(realm.agent,rethrowScriptJobError,undefined,true);";
  const drainCheckpoint =
    workers === undefined
      ? drainJobs
      : `${workerEventsSync}workerHost?.checkpointAtomicWaits();do{${workerEventsSync}${drainJobs}}while((workerHost?.checkpointAtomicWaits()??0)>0);`;
  const hasJobs = blockingJobs !== undefined;
  const helperCall =
    "runCryptoBlockingHelper(argument,signalReactor," +
    (blockingJobs?.compression === true
      ? "performCompressionJob"
      : "undefined") +
    "," +
    (blockingJobs?.dns === true ? "performDnsJob" : "undefined") +
    (blockingJobs?.fs === true ? ",performFsJob)" : ")");
  const eventSetup = nodeEventLoop
    ? `${workers === undefined ? "" : "let workerHost:NodeWorkerSession|undefined=undefined;const noopWake=():void=>{};" + (eventsIndex < 0 ? "" : "let workerEventsSyncFn:(()=>void)|undefined=undefined;")}
 ${!hasJobs ? "" : "let cryptoJobs:CryptoJobs|undefined=undefined;"}
 const rethrowScriptJobError=(error:unknown):void=>{throw error;};
 const events:ReactorEventLoop=createReactorEventLoop({
  createReactor:()=>createReactor(),
  now:():number=>monotonicMilliseconds(),
  startTime:processStartMonotonic,
  drainMicrotasks:():void=>{${drainCheckpoint}drainPendingGcEntries();},
  processRejections:():boolean=>processRejections(),
  onWake:():void=>{${!hasJobs ? "" : "cryptoJobs?.receive();"}${workers === undefined ? "" : "events.loop.enqueueIO(noopWake);"}},${useIdleMemory ? "\n  onIdle:():void=>{idleCollectGarbage();}," : ""}${workers === undefined ? "" : "\n  stopRequested:():boolean=>control?.stopRequested()===true"}
 });
 function runLoop(entry:"callback"|"microtask"):boolean{
  for(;;){
   try{events.loop.run(entry);return true;}
   catch(error){
    if(failed)return false;
    if(isFatalEngineAbort(error))throw error;
    if(isUnsupportedExecutionAbort(error)||realm.unsupported)throw error;
    if(!handleUncaught(error,"uncaughtException"))return false;
   }
  }
 }
 try {
  installNodeEventLoopGlobals(events.loop,object,realm,hooks,events${useGcTrace ? ",{domain:():number=>currentContextDomain(),readWord:(a:number,b:number,c:number):number=>readMemoryWord(a,b,c),writeWord:(a:number,b:number,c:number,d:number):number=>writeSharedWord64(a,b,c,1,d,0)}" : ""});
  ${!hasJobs ? "" : "cryptoJobs=createCryptoJobHost(events);" + (blockingJobs?.dns === true ? "enableLookupJobs();" : "") + (blockingJobs?.fs === true ? "enableFsJobs();" : "")}
  ${workerRegistry}`
    : `function drainAll():boolean{
  for(;;){
   try{
    drainScriptJobs(realm.agent,(error:unknown):void=>{if(!handleUncaught(error,"uncaughtException"))throw error;},undefined,true);
   }catch(error){
    if(failed)return false;
    if(isFatalEngineAbort(error))throw error;
    if(isUnsupportedExecutionAbort(error)||realm.unsupported)throw error;
    if(!handleUncaught(error,"uncaughtException"))return false;
   }
   try{
    if(!processRejections())return !failed;
   }catch(error){
    if(failed)return false;
    if(isFatalEngineAbort(error))throw error;
    if(isUnsupportedExecutionAbort(error)||realm.unsupported)throw error;
    if(!handleUncaught(error,"unhandledRejection"))return false;
   }
  }
 }
 try {`;
  const closeWorkers =
    workers === undefined
      ? ""
      : "activeWorkerStdio=undefined;workerHost?.close();";
  const closeEventsAndWorkers =
    workers === undefined
      ? "events.close();"
      : "try{" + closeWorkers + "}finally{events.close();}";
  const closeCiphers =
    blockingJobs !== undefined && blockingJobs.cipherCleanup
      ? "try{closeCipherContexts();}finally{" + closeEventsAndWorkers + "}"
      : closeEventsAndWorkers;
  const closeDigests =
    blockingJobs !== undefined && blockingJobs.digestCleanup
      ? "try{closeDigestContexts();}finally{" + closeCiphers + "}"
      : closeCiphers;
  const closeAll = hasJobs
    ? "try{cryptoJobs?.close();}finally{" + closeDigests + "}"
    : closeDigests;
  const rethrowWorkerFailure =
    workers === undefined ? "" : "if(control!==undefined)throw error;";
  const eventCleanup = nodeEventLoop
    ? `} catch(error){if(failed){${rethrowWorkerFailure}notifyExit(fatalStatus);return fatalStatus;}if(isFatalEngineAbort(error))throw error;if(isUnsupportedExecutionAbort(error)||realm.unsupported)return reportUnsupported();handleUncaught(error,"uncaughtException");const s=failed?fatalStatus:1;notifyExit(s);return s;} finally{${closeAll}}`
    : `} catch(error){if(failed){${rethrowWorkerFailure}notifyExit(fatalStatus);return fatalStatus;}if(isFatalEngineAbort(error))throw error;if(isUnsupportedExecutionAbort(error)||realm.unsupported)return reportUnsupported();handleUncaught(error,"uncaughtException");const s=failed?fatalStatus:1;notifyExit(s);return s;}`;
  const supportsAsyncEntry = nodeEventLoop;
  const nodeCryptoImport =
    (!hasJobs
      ? ""
      : `import {createCryptoJobHost,runCryptoBlockingHelper,type CryptoJobs} from "node-crypto-jobs";\n`) +
    (blockingJobs?.dns === true
      ? `import {enableLookupJobs,performDnsJob} from "node-dns-jobs";\n`
      : "") +
    (blockingJobs?.fs === true
      ? `import {enableFsJobs,performFsJob} from "node-fs-jobs";\n`
      : "") +
    (blockingJobs !== undefined && blockingJobs.compression
      ? `import {performCompressionJob} from "node-compression-jobs";\n`
      : "") +
    (blockingJobs !== undefined && blockingJobs.cipherCleanup
      ? `import {closeCipherContexts} from "node-crypto-cleanup";\n`
      : "") +
    (blockingJobs !== undefined && blockingJobs.digestCleanup
      ? `import {closeDigestContexts} from "node-crypto-digests";\n`
      : "");
  const moduleHooksImport =
    hookUrls === undefined
      ? ""
      : 'import {initializeModuleHooks,hasModuleHookDispatcher,runModuleHookDispatcher} from "node-module-host";';
  const builtinSpecifiers: string[] = [];
  for (const builtin of registeredNodeBuiltins)
    if (builtin !== undefined) builtinSpecifiers.push(builtin.specifier);
  builtinSpecifiers.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const moduleHooksSetup =
    hookUrls === undefined
      ? ""
      : `initializeModuleHooks(${quoteString(builtinSpecifiers.join("\n"))});
 const urls:readonly string[]=${quoteStringArray(hookUrls)};
 const byUrl=new Map<string,number>();
 for(let i=0;i<urls.length;i++){const url=urls[i];if(url!==undefined)byUrl.set(url,i);}
 function resolveCaptured(specifier:string,parentURL:string|undefined):string|undefined{
  const index=parentURL===undefined?undefined:byUrl.get(parentURL);
  const target=index===undefined?undefined:edges.get(String(index)+"\\u0000"+specifier);
  return target===undefined?(byUrl.has(specifier)?specifier:undefined):urls[target];
 }
 function isLoaded(url:string):boolean{
  const index=byUrl.get(url);
  return index!==undefined&&record(index).status!=="new";
 }`;
  const customizedImport =
    hookUrls === undefined
      ? ""
      : `if(payload.kind==="dynamic"&&hasModuleHookDispatcher()){
   const from=referrer.kind==="module"?referrer.hostDefined:undefined;
   let target:number|undefined=undefined;
   try {
    const url=runModuleHookDispatcher(request,typeof from==="number"?urls[from]:undefined,resolveCaptured,isLoaded,object,realm,hooks);
    if(typeof url==="string")target=byUrl.get(url);
   }catch(error){
    if(realm.unsupported)throw error;
    finishCustomizedDynamicImport(referrer,payload,{ok:false,error});return;
   }
   if(target===undefined){finishCustomizedDynamicImport(referrer,payload,{ok:false,error:missingModuleError(request.specifier,from)});return;}
   finishCustomizedDynamicImport(referrer,payload,{ok:true,module:record(target)});return;
  }`;
  const builtinResolution =
    (vmIndex === undefined
      ? ""
      : `if(request.specifier===${quoteString(nodeBuiltins.vm.specifier)}){
   finishLoadingImportedModule(referrer,request,payload,{ok:true,module:record(${vmIndex})});return;
  }`) +
    (perfIndex < 0
      ? ""
      : `if(request.specifier===${quoteString(nodeBuiltins.perfHooks.specifier)}){
   finishLoadingImportedModule(referrer,request,payload,{ok:true,module:record(${perfIndex})});return;
  }`) +
    (consoleIndex < 0
      ? ""
      : `if(request.specifier===${quoteString(nodeBuiltins.console.specifier)}){
   finishLoadingImportedModule(referrer,request,payload,{ok:true,module:record(${consoleIndex})});return;
  }`);
  const entryWrapper =
    workers === undefined
      ? !hasJobs
        ? `export function ${hostStart}():number {`
        : `export function ${hostStart}(argument:number):number {
 if(argument!==0)return ${helperCall};`
      : `export function ${hostStart}(argument:number${hostedByNode ? ",broker:number" : ""}):number {
 const memory=nativeSharedMemoryHost(),parking=nativeWaiterParkingHost(signalReactor);
 if(argument===0)return runIsolate(${entry},0,undefined,memory,parking${hostedByNode ? ",broker" : ""});
 ${!hasJobs ? "" : `if(argument%2===0)return ${helperCall};`}
 return runNativeWorker(memory,parking,argument,
  (moduleId:number,threadId:number,control:NativeWorkerTurnControl):number=>
   runIsolate(moduleId,threadId,control,memory,parking${hostedByNode ? ",broker" : ""}));
}
function runIsolate(moduleId:number,threadId:number,control:NativeWorkerTurnControl|undefined,memory:NativeSharedMemoryHost,parking:NativeWaiterParkingHost${hostedByNode ? ",broker:number" : ""}):number{`;
  const workerError =
    workers === undefined
      ? ""
      : `
  const activeControl=control;
  if(activeControl!==undefined){
   if(activeControl.stopRequested())return;
   if(activeControl.heapExhausted()||typeof error==="function")throw error;
   reportWorkerError(activeControl,error,realm);
   return;
  }`;
  const argumentNames: string[] = [];
  const mixedArity = mixed?.arity ?? 0;
  for (let index = 0; index < mixedArity; index++)
    argumentNames.push("arg" + String(index));
  const undefinedPlaceholders: string[] = [];
  const sigParts: string[] = [];
  const captureParts: string[] = [];
  for (let index = 0; index < argumentNames.length; index++) {
    const name = argumentNames[index];
    if (name === undefined) continue;
    undefinedPlaceholders.push("undefined");
    sigParts.push(name + ":number");
    captureParts.push("mixedArguments[" + String(index) + "]=" + name + ";");
  }
  const argumentsSource =
    mixed?.rest === true
      ? "const mixedArguments:unknown[]=[undefined];"
      : argumentNames.length === 0
        ? "const mixedArguments:readonly unknown[]=[];"
        : "const mixedArguments:unknown[]=[" +
          undefinedPlaceholders.join(",") +
          "];";
  const signature =
    mixed?.rest === true ? "...values:number[]" : sigParts.join(",");
  const captureArguments =
    mixed?.rest === true
      ? "mixedArguments[0]=values.length;"
      : captureParts.join("");
  let ordinaryAdapters: string[] | undefined;
  const mixedOrdinary = mixed?.ordinaryEntries;
  if (mixedOrdinary !== undefined) {
    ordinaryAdapters = [];
    for (const entry of mixedOrdinary) {
      if (entry === undefined) continue;
      const arguments_: string[] = [];
      const parameters: string[] = [];
      for (let i = 0; i < entry.parameters.length; i++) {
        const argName = "arg" + String(i);
        const paramType = entry.parameters[i];
        arguments_.push(argName);
        if (paramType !== undefined) parameters.push(argName + ":" + paramType);
      }
      if (entry.rest !== undefined)
        parameters.push("...values:" + entry.rest + "[]");
      ordinaryAdapters.push(`export function ${entry.adapter}(${parameters.join(",")}):${entry.result} {
 const program=programRealm();
 const args:unknown[]=[${arguments_.join(",")}];
 ${entry.rest === undefined ? "" : "for(let i=0;i<values.length;i++)args.push(values[i]);"}
 const value=callObjectValue(mixedCallable,undefined,args,program.object).value;
 ${entry.result === "unknown" ? "" : "if(typeof value!==" + quoteString(entry.result) + ")rejectArgument(program.realm);"}
 return value;
}`);
    }
  }
  const mixedAdapter =
    mixed === undefined
      ? ""
      : ordinaryAdapters !== undefined
        ? "let mixedCallable:unknown=undefined;\n" + ordinaryAdapters.join("\n")
        : `
let mixedCallable:unknown=undefined;
${argumentsSource}
export function $tintCallUnit(${signature}):number {
 const program=programRealm();
 ${captureArguments}
 const value=callObjectValue(mixedCallable,undefined,mixedArguments,program.object).value;
 if(typeof value!=="number")rejectArgument(program.realm);
 return value;
}
`;
  const processHelpers =
    processIndex < 0
      ? `function processObject():OrdinaryObject<ScriptPropertyKey,unknown>|undefined{return undefined;}
 function processListenerCount(_event:string):number{return 0;}
 function emitProcess1(_event:string,_arg0:unknown):boolean{return false;}
 function emitProcess2(_event:string,_arg0:unknown,_arg1:unknown):boolean{return false;}
 function notifyExit(_code:number):void{}
 function readProcessExitCode():number{return 0;}
 function readProcessCwd():string|undefined{return undefined;}`
      : `function processObject():OrdinaryObject<ScriptPropertyKey,unknown>|undefined{
  const rec=records[${processIndex}];
  if(rec===undefined)return undefined;
  if(rec.status!=="evaluated")return undefined;
  const ns=getModuleNamespace(rec);
  const def=getProperty<ScriptPropertyKey,unknown>(ns,"default",ns,hooks);
  return viewObjectValue(def,object);
 }
 function readProcessCwd():string|undefined{
  const proc=processObject();
  if(proc===undefined)return undefined;
  const fn=getProperty<ScriptPropertyKey,unknown>(proc,"cwd",proc,hooks);
  const res=callObjectValue(fn,proc,[],object);
  const val=res.value;
  return res.error==="none"&&typeof val==="string"?val:undefined;
 }
 function processListenerCount(event:string):number{
  const proc=processObject();
  if(proc===undefined)return 0;
  const fn=getProperty<ScriptPropertyKey,unknown>(proc,"listenerCount",proc,hooks);
  const args:unknown[]=[event];
  const res=callObjectValue(fn,proc,args,object);
  const value=res.value;
  return res.error==="none"&&typeof value==="number"?value:0;
 }
 function emitProcess1(event:string,arg0:unknown):boolean{
  const proc=processObject();
  if(proc===undefined)return false;
  const fn=getProperty<ScriptPropertyKey,unknown>(proc,"emit",proc,hooks);
  const args:unknown[]=[event,arg0];
  const res=callObjectValue(fn,proc,args,object);
  if(res.error!=="none")throw res.value;
  return res.value===true;
 }
 function emitProcess2(event:string,arg0:unknown,arg1:unknown):boolean{
  const proc=processObject();
  if(proc===undefined)return false;
  const fn=getProperty<ScriptPropertyKey,unknown>(proc,"emit",proc,hooks);
  const args:unknown[]=[event,arg0,arg1];
  const res=callObjectValue(fn,proc,args,object);
  if(res.error!=="none")throw res.value;
  return res.value===true;
 }
 function notifyExit(code:number):void{
  if(exitEmitted)return;
  exitEmitted=true;
  try{if(processListenerCount("exit")>0)emitProcess1("exit",code);}catch(_ignored){}
 }
 function readProcessExitCode():number{
  try{
   const proc=processObject();
   if(proc===undefined)return 0;
   const code=getProperty<ScriptPropertyKey,unknown>(proc,"exitCode",proc,hooks);
   return typeof code==="number"?code|0:0;
  }catch(error){if(isFatalEngineAbort(error))throw error;report(error);return 1;}
 }`;
  const exitCodeExpr = processIndex < 0 ? "0" : "readProcessExitCode()";
  const invoke =
    mixed === undefined
      ? startExport === undefined
        ? `
 ${nodeEventLoop ? 'if(!runLoop("callback")){notifyExit(fatalStatus);return fatalStatus;}' : "if(!drainAll()){notifyExit(fatalStatus);return fatalStatus;}"}
 if(realm.unsupported)return reportUnsupported();
 if(failed){notifyExit(fatalStatus);return fatalStatus;}
 if(!drainBeforeExit()){if(realm.unsupported)return reportUnsupported();notifyExit(fatalStatus);return fatalStatus;}
 {const exitCode=${exitCodeExpr};notifyExit(exitCode);return exitCode;}
`
        : `
 const namespace=getModuleNamespace(root);
 const main=getProperty<ScriptPropertyKey,unknown>(namespace,${quoteString(startExport)},namespace,hooks);
 let result:{readonly error:string;readonly value:unknown}={error:"none",value:undefined};
 try{result=callObjectValue(main,undefined,[],object);}catch(error){if(isFatalEngineAbort(error))throw error;if(isUnsupportedExecutionAbort(error)||realm.unsupported)return reportUnsupported();if(!handleUncaught(error,"uncaughtException")){notifyExit(fatalStatus);return fatalStatus;}}
 if(realm.unsupported)return reportUnsupported();
 if(result.error!=="none"){if(!handleUncaught(result.value,"uncaughtException")){notifyExit(fatalStatus);return fatalStatus;}}
 ignorePromise(result.value);
 ${nodeEventLoop ? 'if(!runLoop("callback")){notifyExit(fatalStatus);return fatalStatus;}' : "if(!drainAll()){notifyExit(fatalStatus);return fatalStatus;}"}
 if(realm.unsupported)return reportUnsupported();
 if(failed){notifyExit(fatalStatus);return fatalStatus;}
 if(!drainBeforeExit()){if(realm.unsupported)return reportUnsupported();notifyExit(fatalStatus);return fatalStatus;}
 const value=result.value;
 if(typeof value==="number"){notifyExit(value);return value;}
 const promise=viewObjectValue(value,object)?.internalPromiseData;
 if(promise!==undefined){
  if(promise.state==="rejected"){if(!handleUncaught(promise.result,"unhandledRejection")){notifyExit(fatalStatus);return fatalStatus;}}
  else if(promise.state==="pending"){emit(2,"entry promise did not settle\\n");notifyExit(1);return 1;}
  else{const status=promise.result;if(typeof status==="number"){notifyExit(status);return status;}}
 }
 {const exitCode=${exitCodeExpr};notifyExit(exitCode);return exitCode;}
`
      : `
 const namespace=getModuleNamespace(root);
 mixedCallable=getProperty<ScriptPropertyKey,unknown>(namespace,${quoteString(mixed.name)},namespace,hooks);
 let code=0;
 try{code=$tintTypedStart();}catch(error){if(isFatalEngineAbort(error))throw error;if(isUnsupportedExecutionAbort(error)||realm.unsupported)return reportUnsupported();if(!handleUncaught(error,"uncaughtException")){notifyExit(fatalStatus);return fatalStatus;}}
 ${nodeEventLoop ? 'if(!runLoop("callback")){notifyExit(fatalStatus);return fatalStatus;}' : "if(!drainAll()){notifyExit(fatalStatus);return fatalStatus;}"}
 if(failed){notifyExit(fatalStatus);return fatalStatus;}
 notifyExit(code);
 return code;
`;
  const capabilityImports =
    (useWeakStorage
      ? 'import {createWeakSlot,weakSlotKey,weakSlotValue,setWeakSlotValue,clearWeakSlot} from "weak-storage";\n'
      : "") +
    (useSharedMemory
      ? 'import {createNativeSharedBlockService,nativeSharedMemoryHost,nativeSharedAtomicMemoryHost} from "shared-blocks";\nimport {collectGarbage} from "shared-memory";\n'
      : "") +
    (dateTimeZonePath !== undefined
      ? 'import {wallClockMilliseconds} from "date-clock";\nimport {createNativeFileHost} from "date-fs";\nimport {readFile} from "date-files";\nimport {createTzifZone} from "date-tzif";\n'
      : "") +
    (useRandom ? 'import {randomNumber} from "host-random";\n' : "");
  const hasScriptService = vmIndex !== undefined || useDynamicFunctionService;
  const evalImports = useDynamicFunctionService
    ? useEvalService
      ? 'import {createIndirectEvaluator,createDirectEvaluator,createScriptDynamicFunctionCompiler,type ScriptEvaluationHost} from "evaluator";\n'
      : 'import {createScriptDynamicFunctionCompiler,type ScriptEvaluationHost} from "evaluator";\n'
    : "";
  const evalObjectImports = useEvalService
    ? ",installEvalCompiler,installDirectEvalCompiler"
    : "";
  const nodeVmImport =
    vmIndex === undefined
      ? ""
      : useDynamicFunctionService
        ? 'import {createNodeVm} from "node-vm";'
        : 'import {createNodeVm,installRealmScriptCompilers,type ScriptEvaluationHost} from "node-vm";';
  const scriptServiceImport = hasScriptService
    ? 'import {createProgramScriptService} from "script-service";'
    : "";
  const sharedScriptService = hasScriptService
    ? "\nlet sharedScriptService:ScriptEvaluationHost|undefined=undefined;\nfunction programScriptService():ScriptEvaluationHost{if(sharedScriptService===undefined)sharedScriptService=createProgramScriptService();return sharedScriptService;}\n"
    : "";
  const evalSetup = useDynamicFunctionService
    ? " const evalService=programScriptService();\n" +
      (useEvalService
        ? " installEvalCompiler(realm,createIndirectEvaluator({realm,global},evalService));\n installDirectEvalCompiler(realm,createDirectEvaluator({realm,global},evalService));\n"
        : "") +
      " realm.dynamicFunctionCompiler=createScriptDynamicFunctionCompiler({realm,global},evalService);\n"
    : vmIndex !== undefined
      ? " installRealmScriptCompilers({realm,global},programScriptService());\n"
      : "";
  const hasLazyPreludes =
    consoleIndex >= 0 ||
    perfIndex >= 0 ||
    streamsIndex >= 0 ||
    networkIndex >= 0 ||
    channelsIndex >= 0;
  const hasModuleEvaluator =
    hasLazyPreludes ||
    (workers !== undefined && (eventsIndex >= 0 || streamIndex >= 0));
  const hasNamedLazyPreludes =
    perfIndex >= 0 ||
    streamsIndex >= 0 ||
    networkIndex >= 0 ||
    channelsIndex >= 0;
  const lazyPreludeImports =
    (hasLazyPreludes ? ",defineOwnProperty,getOwnProperty" : "") +
    (networkTargets !== undefined ? ",registeredSymbol" : "");
  const lazyPreludeHelper = !hasModuleEvaluator
    ? ""
    : `function evaluatePreludeModule(index:number):ModuleRecord{
  const prelude=record(index);
  if(prelude.status==="new"){
   const loadP=loadRequestedModules(prelude,hooks,undefined);
   ignorePromise(loadP);
   const loaded=settledModulePromise(loadP,realm);
   if(loaded.kind==="rejected")throw loaded.error;
   if(loaded.kind==="pending")throw "GENERAL_GLOBAL_PRELUDE_LOAD";
  }
  if(prelude.status==="unlinked"){
   const linked=linkModule(prelude);
   if(!linked.ok)throw linked.error;
  }
  if(prelude.status==="linked"){
   const evalP=evaluateModule(prelude,hooks);
   ignorePromise(evalP);
   const evaluated=settledModulePromise(evalP,realm);
   if(evaluated.kind==="rejected")throw evaluated.error;
   if(evaluated.kind==="pending")throw "GENERAL_GLOBAL_PRELUDE_ASYNC";
  }
  return prelude;
 }${
   consoleIndex < 0
     ? ""
     : `
 function installLazyConsole(index:number):void{
  const bootstrap=getProperty<ScriptPropertyKey,unknown>(object,"console",object,hooks);
  let consoleGetter:unknown=undefined;
  const getter=createCallableObject<ScriptPropertyKey,unknown>(realm.functionPrototype,(_receiver:unknown,_args:readonly unknown[]):unknown=>{
   const existing=getOwnProperty<ScriptPropertyKey,unknown>(object,"console");
   if(existing!==undefined&&existing.accessor&&existing.get===consoleGetter)
    createDataProperty<ScriptPropertyKey,unknown>(object,"console",bootstrap,hooks);
   evaluatePreludeModule(index);
   return getProperty<ScriptPropertyKey,unknown>(object,"console",object,hooks);
  },realm.executionContext);
  consoleGetter=getter;
  const setter=createCallableObject<ScriptPropertyKey,unknown>(realm.functionPrototype,(receiver:unknown,args:readonly unknown[]):unknown=>{
   const val=args.length>0?args[0]:undefined;
   const target=viewObjectValue(receiver,object);
   if(target!==undefined)createDataProperty<ScriptPropertyKey,unknown>(target,"console",val,hooks);
   return undefined;
  },realm.executionContext);
  defineOwnProperty<ScriptPropertyKey,unknown>(object,"console",{fields:60,value:undefined,writable:false,get:getter,set:setter,enumerable:true,configurable:true},hooks);
 }`
 }${
   !hasNamedLazyPreludes
     ? ""
     : `
 function installLazyPrelude(index:number,names:readonly string[],prerequisite?:()=>void):()=>void{
  const getters:unknown[]=[];
  let namespace:OrdinaryObject<ScriptPropertyKey,unknown>|undefined=undefined;
  function ensure():OrdinaryObject<ScriptPropertyKey,unknown>{
   if(namespace!==undefined)return namespace;
   if(prerequisite!==undefined)prerequisite();
   const prelude=evaluatePreludeModule(index);
   const ns=getModuleNamespace(prelude);
   namespace=ns;
   for(let i=0;i<names.length;i++){
    const prop=names[i];
    if(prop===undefined)continue;
    const existing=getOwnProperty<ScriptPropertyKey,unknown>(object,prop);
    if(existing===undefined||!existing.accessor||existing.get!==getters[i])continue;
    const val=getProperty<ScriptPropertyKey,unknown>(ns,prop,ns,hooks);
    if(prop==="performance")createDataProperty<ScriptPropertyKey,unknown>(object,prop,val,hooks);
    else builtinProperty(object,prop,val,true,true,hooks);
   }
   return ns;
  }
  for(let i=0;i<names.length;i++){
   const name=names[i];
   if(name===undefined)continue;
   const enumerable=name==="performance";
   const getter=createCallableObject<ScriptPropertyKey,unknown>(realm.functionPrototype,(_receiver:unknown,_args:readonly unknown[]):unknown=>{
    const ns=ensure();
    return getProperty<ScriptPropertyKey,unknown>(ns,name,ns,hooks);
   },realm.executionContext);
   const setter=createCallableObject<ScriptPropertyKey,unknown>(realm.functionPrototype,(receiver:unknown,args:readonly unknown[]):unknown=>{
    const val=args.length>0?args[0]:undefined;
    const target=viewObjectValue(receiver,object);
    if(target===object){
     if(enumerable)createDataProperty<ScriptPropertyKey,unknown>(object,name,val,hooks);
     else builtinProperty(object,name,val,true,true,hooks);
    }else if(target!==undefined){
     createDataProperty<ScriptPropertyKey,unknown>(target,name,val,hooks);
    }
    return undefined;
   },realm.executionContext);
   getters.push(getter);
   defineOwnProperty<ScriptPropertyKey,unknown>(object,name,{fields:60,value:undefined,writable:false,get:getter,set:setter,enumerable,configurable:true},hooks);
  }
  return ():void=>{ensure();};
 }`
 }`;
  return `${imports}import {createGlobalEnvironment,type GlobalEnvironment} from "global";
import {createSyntheticModule,setSyntheticModuleExport,loadRequestedModules,finishLoadingImportedModule,finishCustomizedDynamicImport,linkModule,evaluateModule,settledModulePromise,getModuleNamespace,type ModuleRecord,type ModuleRequest,type ModuleReferrer,type ModuleLoadPayload} from "modules";
import {createObject,createCallableObject,createTypedExportFunction,createWideTypedExportFunction,createDataProperty,builtinProperty,wellKnownSymbol,programRealmCore,installProgramObjectIntrinsics,createRuntimeError,createUnhandledRejectionError,formatUncaughtError,isEngineAbort,isUnsupportedExecutionAbort,rejectEngineAbort,getProperty,callObjectValue,stringValue,drainScriptJobs,installGlobalProperties,createRecordView,typedRecordOf,viewObjectValue${lazyPreludeImports},${programInstallers.join(",")}${evalObjectImports},type ErrorRealm,type ScriptPropertyKey,type ObjectHooks,type OrdinaryObject,type PromiseRecord${nativeScriptCalls ? ",type ObjectScriptCall" : ""}} from "objects";
${output ? 'import {write as writeOutput} from "output";' : ""}
${capabilityImports}${eventImports}
${moduleHooksImport}
${workerImports}
${nodeCryptoImport}
${nodeVmImport}
${scriptServiceImport}
${evalImports}${write}${sharedScriptService}
function rejectArgument(realm:ErrorRealm):never{throw createRuntimeError(realm,"type");}
${
  nativeScriptCalls
    ? `function $invokeScriptEntry(entry:ObjectScriptCall<unknown>,callee:unknown,receiver:unknown,count:number,a0:unknown,a1:unknown):unknown{
 if(count===0)return __tintScriptCall(entry,callee,receiver);
 if(count===1)return __tintScriptCall(entry,callee,receiver,a0);
 return __tintScriptCall(entry,callee,receiver,a0,a1);
}
function $invokeScriptEntry1(entry:ObjectScriptCall<unknown>,callee:unknown,receiver:unknown,a0:unknown):unknown{
 return __tintScriptCall(entry,callee,receiver,a0);
}
function $invokeScriptEntry2(entry:ObjectScriptCall<unknown>,callee:unknown,receiver:unknown,a0:unknown,a1:unknown):unknown{
 return __tintScriptCall(entry,callee,receiver,a0,a1);
}
function $invokeWideScriptEntry(entry:ObjectScriptCall<unknown>,callee:unknown,receiver:unknown,count:number,a0:unknown,a1:unknown,a2:unknown,a3:unknown,a4:unknown,a5:unknown):unknown{
 if(count<=2){
  if(count===0)return __tintScriptCall(entry,callee,receiver);
  if(count===1)return __tintScriptCall(entry,callee,receiver,a0);
  return __tintScriptCall(entry,callee,receiver,a0,a1);
 }
 if(count===3)return __tintScriptCall(entry,callee,receiver,a0,a1,a2);
 if(count===4)return __tintScriptCall(entry,callee,receiver,a0,a1,a2,a3);
 if(count===5)return __tintScriptCall(entry,callee,receiver,a0,a1,a2,a3,a4);
 return __tintScriptCall(entry,callee,receiver,a0,a1,a2,a3,a4,a5);
}
function $invokeListScriptEntry(entry:ObjectScriptCall<unknown>,callee:unknown,receiver:unknown,newTarget:unknown,args:readonly unknown[]):unknown{
 return __tintScriptListCall(entry,callee,receiver,newTarget,args);
}
`
    : ""
}function describe(value:unknown,hooks:ObjectHooks<unknown>,realm:ErrorRealm):string{
 try{const converted=stringValue(value,hooks,realm);if(converted.error==="none")return converted.value;}catch(error){}
 return "<unprintable value>";
}
interface ProgramRealm{readonly global:GlobalEnvironment<ScriptPropertyKey,unknown>;readonly realm:ErrorRealm;readonly hooks:ObjectHooks<unknown>;readonly object:OrdinaryObject<ScriptPropertyKey,unknown>;}
let current:ProgramRealm|undefined=undefined;
/** The program's realm, created on first use with the intrinsics the
 * program can reach. */
export function programRealm():ProgramRealm{
 if(current!==undefined)return current;
 const core=programRealmCore(${workers === undefined ? "" : "true"}),object=core.object,hooks=core.hooks,realm=core.realm;
 realm.bufferMaxBytes=Number.MAX_SAFE_INTEGER;${nativeScriptCalls ? "\n realm.agent.invokeScriptEntry=$invokeScriptEntry;\n realm.agent.invokeScriptEntry1=$invokeScriptEntry1;\n realm.agent.invokeScriptEntry2=$invokeScriptEntry2;\n realm.agent.invokeWideScriptEntry=$invokeWideScriptEntry;\n realm.agent.invokeListScriptEntry=$invokeListScriptEntry;" : ""}
 const global=createGlobalEnvironment<ScriptPropertyKey,unknown>(object,object,object,(name:string):ScriptPropertyKey=>name,hooks);
 installGlobalProperties(object,object,hooks);
${installs}${evalSetup} const consoleProto=createObject<ScriptPropertyKey,unknown>(realm.objectPrototype);
 const console=createObject<ScriptPropertyKey,unknown>(consoleProto);
 function printer(fd:number):unknown{return createCallableObject<ScriptPropertyKey,unknown>(realm.functionPrototype,(receiver:unknown,args:readonly unknown[]):unknown=>{let line="";for(let i=0;i<args.length;i++){if(i>0)line+=" ";line+=describe(args[i],hooks,realm);}emit(fd,line+"\\n");return undefined;},realm.executionContext);}
 createDataProperty<ScriptPropertyKey,unknown>(console,"log",printer(1),hooks);createDataProperty<ScriptPropertyKey,unknown>(console,"error",printer(2),hooks);
 builtinProperty(console,wellKnownSymbol(realm.symbolRegistry,"toStringTag"),"console",false,true,hooks);
 builtinProperty(object,"console",console,true,true,hooks);
 const created:ProgramRealm={global,realm,hooks,object};
 current=created;
 return created;
}
${adapters}${mixedAdapter}${entryWrapper}
 ${nodeEventLoop ? "const processStartMonotonic=monotonicMilliseconds();\n " : ""}const program=programRealm();
 const global=program.global,realm=program.realm,hooks=program.hooks,object=program.object;
 let failed=false;
 let fatalStatus=1;
 let exitEmitted=false;
 const records:(ModuleRecord|undefined)[]=[];for(let i=0;i<${count};i++)records.push(undefined);
 const ignoredRejections=new Set<PromiseRecord<unknown>>();
 const pendingRejectionSet=new Set<PromiseRecord<unknown>>();
 const pendingRejectionOrder:PromiseRecord<unknown>[]=[];
 const reportedRejections=new Set<PromiseRecord<unknown>>();
 const handledRejectionQueue:PromiseRecord<unknown>[]=[];
 function ignorePromise(value:unknown):void{
  const rec=viewObjectValue(value,object)?.internalPromiseData;
  if(rec!==undefined){ignoredRejections.add(rec);pendingRejectionSet.delete(rec);}
 }
 function isFatalEngineAbort(error:unknown):boolean{
  return isEngineAbort(realm,error)&&!isUnsupportedExecutionAbort(error);
 }
 ${processHelpers}
 function report(error:unknown):void{if(isFatalEngineAbort(error))throw error;if(failed)return;failed=true;${workerError}emit(2,formatUncaughtError(error,hooks,realm));}
 function reportUnsupported():number{failed=true;const reason=realm.unsupportedReason??"unimplemented runtime operation";${workers === undefined ? "" : 'const activeControl=control;if(activeControl!==undefined){if(activeControl.stopRequested())return 70;throw "Unsupported execution: "+reason;}'}emit(2,"Unsupported execution: "+reason+"\\n");return 70;}
 function handleUncaught(error:unknown,origin:string):boolean{
  if(isFatalEngineAbort(error))throw error;
  if(isUnsupportedExecutionAbort(error)||realm.unsupported)throw error;
  const value=rejectEngineAbort(realm,error);
  if(processListenerCount("uncaughtException")>0){
   try{emitProcess2("uncaughtException",value,origin);return true;}
   catch(handlerError){
    if(isFatalEngineAbort(handlerError))throw handlerError;
    if(isUnsupportedExecutionAbort(handlerError)||realm.unsupported)throw handlerError;
    fatalStatus=7;
    report(rejectEngineAbort(realm,handlerError));
    return false;
   }
  }
  report(value);
  return false;
 }
 realm.promiseRejectionTracker=(promise:PromiseRecord<unknown>,operation:"reject"|"handle"):void=>{
  if(operation==="reject"){
   if(!ignoredRejections.has(promise)&&!pendingRejectionSet.has(promise)){
    pendingRejectionSet.add(promise);
    pendingRejectionOrder.push(promise);
   }
  }else{
   if(pendingRejectionSet.delete(promise))return;
   if(reportedRejections.delete(promise))handledRejectionQueue.push(promise);
  }
 };
 function processRejections():boolean{
  let ran=false;
  while(handledRejectionQueue.length>0){
   const handled=handledRejectionQueue.slice();
   handledRejectionQueue.length=0;
   ran=true;
   for(let i=0;i<handled.length;i++){
    const p=handled[i];
    if(p!==undefined&&processListenerCount("rejectionHandled")>0)
     emitProcess1("rejectionHandled",p.promise);
   }
  }
  if(pendingRejectionOrder.length===0)return ran;
  const batch=pendingRejectionOrder.slice();
  pendingRejectionOrder.length=0;
  for(let i=0;i<batch.length;i++){
   const p=batch[i];
   if(p===undefined||!pendingRejectionSet.delete(p)||p.handled)continue;
   ran=true;
   reportedRejections.add(p);
   if(processListenerCount("unhandledRejection")>0){
    emitProcess2("unhandledRejection",p.result,p.promise);
   }else{
    const err=createUnhandledRejectionError(realm,hooks,p.result);
    if(!handleUncaught(err,"unhandledRejection"))throw err;
   }
  }
  return ran;
 }
 ${eventSetup}
 ${
   processIndex < 0
     ? "function drainBeforeExit():boolean{return true;}"
     : `function drainBeforeExit():boolean{
  while(!failed&&!realm.unsupported&&processListenerCount("beforeExit")>0){
   const code=readProcessExitCode();
   try{emitProcess1("beforeExit",code);}
   catch(error){
    if(failed)return false;
    if(isFatalEngineAbort(error))throw error;
    if(isUnsupportedExecutionAbort(error)||realm.unsupported)throw error;
    if(!handleUncaught(error,"uncaughtException"))return false;
   }
   if(failed||realm.unsupported)return false;
   const hasWork=${nodeEventLoop ? "events.loop.isAlive()||realm.agent.jobs.size>0" : "realm.agent.jobs.size>0"};
   if(!hasWork)break;
   if(!${nodeEventLoop ? 'runLoop("callback")' : "drainAll()"})return false;
  }
  return !failed;
 }`
 }
 function create(index:number):ModuleRecord{
  switch(index){
${creates}  }
  throw "GENERAL_HOST_MODULE_INDEX";
 }
 function record(index:number):ModuleRecord{const existing=records[index];if(existing!==undefined)return existing;const created=create(index);records[index]=created;return created;}
 const edges=new Map<string,number>();
${edges}
 ${moduleHooksSetup}
 ${
   importMetaUrls === undefined
     ? ""
     : (hookUrls === undefined
         ? `const importMetaUrls:readonly string[]=${quoteStringArray(importMetaUrls)};\n `
         : "") +
       `realm.importMetaUrl=(hostDefined:unknown):string|undefined=>typeof hostDefined==="number"?${hookUrls !== undefined ? "urls" : "importMetaUrls"}[hostDefined]:undefined;`
 }
 function missingModuleError(specifier:string,from:unknown):OrdinaryObject<ScriptPropertyKey,unknown>{
  const metaUrl=realm.importMetaUrl;
  const parent=metaUrl===undefined?undefined:metaUrl(from);
  const kind=specifier.startsWith("./")||specifier.startsWith("../")||specifier.startsWith("/")||specifier.startsWith("file:")?"module":"package";
  const message=parent===undefined?"Cannot find "+kind+" '"+specifier+"'":"Cannot find "+kind+" '"+specifier+"' imported from "+parent;
  const err=createRuntimeError(realm,"error",message);
  createDataProperty<ScriptPropertyKey,unknown>(err,"code","ERR_MODULE_NOT_FOUND",hooks);
  return err;
 }
 realm.moduleLoader=(referrer:ModuleReferrer,request:ModuleRequest,hostDefined:unknown,payload:ModuleLoadPayload):void=>{
  ${customizedImport}
  ${builtinResolution}
  const from=referrer.kind==="module"?referrer.hostDefined:undefined;
  const target=typeof from==="number"?edges.get(String(from)+"\\u0000"+request.specifier):undefined;
  if(target===undefined){finishLoadingImportedModule(referrer,request,payload,{ok:false,error:missingModuleError(request.specifier,from)});return;}
  finishLoadingImportedModule(referrer,request,payload,{ok:true,module:record(target)});
 };
 ${lazyPreludeHelper}${
   workers === undefined || eventsIndex < 0
     ? ""
     : `\n function attachWorkerEvents():void{if(workerEventsSyncFn===undefined)return;workerEventsSyncFn=undefined;const evMod=evaluatePreludeModule(${eventsIndex});const evNs=getModuleNamespace(evMod);const eeCtor=viewObjectValue(getProperty<ScriptPropertyKey,unknown>(evNs,"EventEmitter",evNs,hooks),object);if(eeCtor!==undefined){const eeProto=viewObjectValue(getProperty<ScriptPropertyKey,unknown>(eeCtor,"prototype",eeCtor,hooks),object);if(eeProto!==undefined)workers.attachEventEmitter(eeCtor,eeProto);}}\n workerEventsSyncFn=attachWorkerEvents;`
 }
 ${consoleIndex < 0 ? "" : `installLazyConsole(${consoleIndex});`}
 ${perfIndex < 0 ? "" : `${networkIndex >= 0 && networkTargets === undefined ? "const ensurePerfPrelude=" : ""}installLazyPrelude(${perfIndex},${quoteStringArray(performanceGlobals)});`}
 ${lazyGlobalPreludeSource(streamsIndex, streamGlobals)}
 ${lazyGlobalPreludeSource(channelsIndex, channelGlobals)}
 ${
   networkTargets !== undefined
     ? [
         `builtinProperty(object,registeredSymbol(realm.symbolRegistry,"tint.network.loadModule"),createCallableObject<ScriptPropertyKey,unknown>(realm.functionPrototype,(_receiver:unknown,args:readonly unknown[]):unknown=>{const key=args.length>0?args[0]:undefined;let idx=-1;if(key==="http")idx=${networkTargets.httpClient};else if(key==="https")idx=${networkTargets.https};else if(key==="net")idx=${networkTargets.net};else if(key==="perf")idx=${networkTargets.perf};else if(key==="dc")idx=${networkTargets.dc};else if(key==="decode")idx=${networkTargets.decode};if(idx<0)return undefined;return getModuleNamespace(evaluatePreludeModule(idx));},realm.executionContext),false,true,hooks);`,
         lazyGlobalPreludeSource(
           networkTargets.fetchTypes,
           networkFetchTypeGlobals,
         ),
         lazyGlobalPreludeSource(networkTargets.fetch, networkFetchGlobals),
         lazyGlobalPreludeSource(
           networkTargets.webSocket,
           networkWebSocketGlobals,
         ),
         lazyGlobalPreludeSource(
           networkTargets.eventSource,
           networkEventSourceGlobals,
         ),
         lazyGlobalPreludeSource(networkTargets.events, networkEventGlobals),
       ].join("\n ")
     : lazyGlobalPreludeSource(
         networkIndex,
         networkGlobals,
         perfIndex < 0 ? undefined : "ensurePerfPrelude",
       )
 }
 ${
   typedEventLoopEntry
     ? `let status=0;
 try{${typedStartVoid ? "typedStart();" : "status=typedStart();"}}catch(error){if(isFatalEngineAbort(error))throw error;if(isUnsupportedExecutionAbort(error)||realm.unsupported)return reportUnsupported();if(!handleUncaught(error,"uncaughtException")){notifyExit(fatalStatus);return fatalStatus;}}
 if(realm.unsupported)return reportUnsupported();
 if(!runLoop("callback")){notifyExit(fatalStatus);return fatalStatus;}
 if(realm.unsupported)return reportUnsupported();
 if(failed){notifyExit(fatalStatus);return fatalStatus;}
 if(!drainBeforeExit()){if(realm.unsupported)return reportUnsupported();notifyExit(fatalStatus);return fatalStatus;}
 notifyExit(status);
 return status;`
     : `${workers === undefined ? "" : "if(threadId!==0&&control?.stopRequested()!==true)workerHost?.notifyOnline();"}
 ${
   workers === undefined
     ? ""
     : `if(threadId!==0&&workers.isEvalMode()){
  const compiler=realm.evalCompiler;
  if(compiler===undefined){report(createRuntimeError(realm,"error","Worker eval service is unavailable"));notifyExit(1);return 1;}
  try{compiler(workers.evalSource()??"");}catch(error){if(isFatalEngineAbort(error))throw error;if(isUnsupportedExecutionAbort(error)||realm.unsupported)return reportUnsupported();if(!handleUncaught(error,"uncaughtException")){notifyExit(fatalStatus);return fatalStatus;}}
  try{events.loop.checkpoint("microtask");}catch(error){if(failed){notifyExit(fatalStatus);return fatalStatus;}if(isFatalEngineAbort(error))throw error;if(isUnsupportedExecutionAbort(error)||realm.unsupported)return reportUnsupported();if(!handleUncaught(error,"uncaughtException")){notifyExit(fatalStatus);return fatalStatus;}}
  if(realm.unsupported)return reportUnsupported();
  if(failed){notifyExit(fatalStatus);return fatalStatus;}
  if(!runLoop("callback")){notifyExit(fatalStatus);return fatalStatus;}
  return failed?fatalStatus:0;
 }`
 }
 const root=record(${workers === undefined ? String(entry) : "moduleId"});
 const loadPromise=loadRequestedModules(root,hooks,undefined);
 ignorePromise(loadPromise);
 const loaded=settledModulePromise(loadPromise,realm);
 if(loaded.kind==="rejected"){report(loaded.error);notifyExit(1);return 1;}
 const linked=linkModule(root);
 if(!linked.ok){report(linked.error);notifyExit(1);return 1;}
 const evaluation=evaluateModule(root,hooks);
 ignorePromise(evaluation);
 ${nodeEventLoop ? 'try{events.loop.checkpoint("microtask");}catch(error){if(failed){notifyExit(fatalStatus);return fatalStatus;}if(isFatalEngineAbort(error))throw error;if(isUnsupportedExecutionAbort(error)||realm.unsupported)return reportUnsupported();if(!handleUncaught(error,"uncaughtException")){notifyExit(fatalStatus);return fatalStatus;}}' : "if(!drainAll()){notifyExit(fatalStatus);return fatalStatus;}"}
 ${supportsAsyncEntry ? "let" : "const"} evaluated=settledModulePromise(evaluation,realm);
 ${supportsAsyncEntry ? 'if(evaluated.kind==="pending"){if(!runLoop("microtask")){notifyExit(fatalStatus);return fatalStatus;}evaluated=settledModulePromise(evaluation,realm);}' : ""}
 if(evaluated.kind==="rejected"){if(realm.unsupported)return reportUnsupported();if(!handleUncaught(evaluated.error,"uncaughtException")){notifyExit(fatalStatus);return fatalStatus;}}
 if(evaluated.kind==="pending"){emit(2,"module evaluation did not settle\\n");notifyExit(1);return 1;}
 if(realm.unsupported)return reportUnsupported();
 if(failed){notifyExit(fatalStatus);return fatalStatus;}
 ${workers === undefined ? "" : 'if(threadId!==0){if(!runLoop("callback")){notifyExit(fatalStatus);return fatalStatus;}return failed?fatalStatus:0;}'}
 ${invoke}`
 }
 ${eventCleanup}
}
`;
}

function lazyGlobalPreludeSource(
  index: number,
  names: readonly string[],
  prerequisite?: string,
): string {
  return index < 0 || names.length === 0
    ? ""
    : `installLazyPrelude(${index},${quoteStringArray(names)}${prerequisite === undefined ? "" : "," + prerequisite});`;
}

function buildSharedContractRulesModule(rules: readonly Expression[]): Module {
  const zero: Span = { start: 0, end: 0 };
  const chunkSize = 64;
  const statements: Statement[] = [];
  const initCalls: Statement[] = [];
  const propRuleArrayType: TypeNode = {
    start: 0,
    end: 0,
    kind: "array",
    element: { start: 0, end: 0, kind: "named", name: "PropertyValueRule" },
  };
  const voidType: TypeNode = { start: 0, end: 0, kind: "named", name: "void" };
  for (
    let offset = 0, chunk = 0;
    offset < rules.length;
    offset += chunkSize, chunk++
  ) {
    const fnName = "$init" + String(chunk);
    const bodyStmts: Statement[] = [];
    const end =
      offset + chunkSize < rules.length ? offset + chunkSize : rules.length;
    for (let i = offset; i < end; i++) {
      const ruleExpr = rules[i];
      if (ruleExpr === undefined) continue;
      const pushStmt: Statement = {
        start: 0,
        end: 0,
        kind: "expression",
        expression: {
          start: 0,
          end: 0,
          kind: "call",
          callee: {
            start: 0,
            end: 0,
            kind: "member",
            object: { start: 0, end: 0, kind: "identifier", name: "$t" },
            property: "push",
          },
          arguments: [ruleExpr],
          typeArguments: [],
        },
      };
      bodyStmts.push(pushStmt);
    }
    const fnStmt: Statement = {
      start: 0,
      end: 0,
      kind: "function",
      name: fnName,
      exported: false,
      parameters: [{ start: 0, end: 0, name: "$t", type: propRuleArrayType }],
      returnType: voidType,
      body: { start: 0, end: 0, kind: "block", statements: bodyStmts },
    };
    statements.push(fnStmt);
    const callStmt: Statement = {
      start: 0,
      end: 0,
      kind: "expression",
      expression: {
        start: 0,
        end: 0,
        kind: "call",
        callee: { start: 0, end: 0, kind: "identifier", name: fnName },
        arguments: [{ start: 0, end: 0, kind: "identifier", name: "$t" }],
        typeArguments: [],
      },
    };
    initCalls.push(callStmt);
  }
  const buildBodyStmts: Statement[] = [
    {
      start: 0,
      end: 0,
      kind: "variable",
      mode: "const",
      exported: false,
      declarations: [
        {
          start: 0,
          end: 0,
          name: "$t",
          type: propRuleArrayType,
          initializer: { start: 0, end: 0, kind: "array", elements: [] },
        },
      ],
    },
  ];
  for (let i = 0; i < initCalls.length; i++) {
    const callStmt = initCalls[i];
    if (callStmt !== undefined) buildBodyStmts.push(callStmt);
  }
  buildBodyStmts.push({
    start: 0,
    end: 0,
    kind: "return",
    expression: { start: 0, end: 0, kind: "identifier", name: "$t" },
  });
  const buildFn: Statement = {
    start: 0,
    end: 0,
    kind: "function",
    name: "$build",
    exported: false,
    parameters: [],
    returnType: propRuleArrayType,
    body: { start: 0, end: 0, kind: "block", statements: buildBodyStmts },
  };
  statements.push(buildFn);
  const exportCt: Statement = {
    start: 0,
    end: 0,
    kind: "variable",
    mode: "const",
    exported: true,
    declarations: [
      {
        start: 0,
        end: 0,
        name: "$ct",
        type: propRuleArrayType,
        initializer: {
          start: 0,
          end: 0,
          kind: "call",
          callee: { start: 0, end: 0, kind: "identifier", name: "$build" },
          arguments: [],
          typeArguments: [],
        },
      },
    ],
  };
  statements.push(exportCt);
  const importDecl: ImportDeclaration = {
    start: 0,
    end: 0,
    specifier: "@tint/js-runtime/objects",
    specifierSpan: zero,
    typeOnly: false,
    bindings: [
      {
        imported: "PropertyValueRule",
        local: "PropertyValueRule",
        namespace: false,
        typeOnly: true,
      },
    ],
  };
  const allStatements: Statement[] = [
    { start: 0, end: 0, kind: "import", declaration: importDecl },
  ];
  for (let i = 0; i < statements.length; i++) {
    const s = statements[i];
    if (s !== undefined) allStatements.push(s);
  }
  return rewriteModule(
    {
      start: 0,
      end: 0,
      imports: [importDecl],
      statements: allStatements,
    },
    { hashes: true },
  );
}
