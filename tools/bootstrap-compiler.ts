import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { writeNodeExecutable } from "./node-file-host.ts";
import { dirname, resolve } from "node:path";
import { nativeManagedBytesLimit } from "@tint/abi/host";
import { loadSourceGraphLoader } from "@tint/typescript/modules";
import { expandForeignInputs } from "@tint/compiler/native";
import { nativeTargetNamed } from "@tint/platform/target";
import { nativeArtifact, runNativeBatch } from "./native-target-runner.ts";
import { nodeHostTarget } from "./native-host-target.ts";
import { functionStorageFromEnvironment } from "./emission-storage.ts";
import {
  buildMacOSProgram,
  type ImageOperationRange,
} from "@tint/compiler/build";
import { pathToFileURL } from "node:url";
import { formatModule } from "./ir-dump/format.ts";
import type { ModuleIR } from "@tint/ir/scalar";
import type { PassEvent, PassStatistics } from "@tint/ir/optimization";
import * as currentProject from "@tint/compiler/cli";
import {
  createBuildObservation,
  observabilityOptions,
} from "./observability/build-observer.ts";
const separator = process.argv.indexOf("--", 2);
const bootstrapArgv =
  separator < 0 ? process.argv : process.argv.slice(0, separator);
const inferiorArguments =
  separator < 0 ? [] : process.argv.slice(separator + 1);
const run = bootstrapArgv.includes("--run");
const jsLower = bootstrapArgv.includes("--js-lower");
if (separator >= 0 && !run)
  throw Error("-- requires --run for inferior arguments");
const output = resolve(bootstrapArgv[2] ?? ".tint-bootstrap/stage1");
const snapshotFlag = bootstrapArgv.indexOf("--snapshot");
const snapshotArgument =
  snapshotFlag < 0 ? undefined : bootstrapArgv[snapshotFlag + 1];
if (
  snapshotFlag >= 0 &&
  (snapshotArgument === undefined || snapshotArgument.startsWith("--"))
)
  throw Error("--snapshot requires a new source directory");
const snapshot =
  snapshotArgument === undefined ? undefined : resolve(snapshotArgument);
const heapFlag = bootstrapArgv.indexOf("--managed-bytes");
const heapArgument = heapFlag < 0 ? undefined : bootstrapArgv[heapFlag + 1];
const managedBytes =
  heapArgument === undefined ? undefined : Number(heapArgument);
if (
  heapFlag >= 0 &&
  (managedBytes === undefined ||
    !Number.isSafeInteger(managedBytes) ||
    managedBytes <= 0 ||
    managedBytes > nativeManagedBytesLimit ||
    managedBytes % 16 !== 0)
)
  throw Error(
    "--managed-bytes requires a positive, 16-byte-aligned extent within the managed heap limit",
  );
const capacityFlag = bootstrapArgv.indexOf("--allocation-capacity");
const capacityArgument =
  capacityFlag < 0 ? undefined : bootstrapArgv[capacityFlag + 1];
const allocationCapacity =
  capacityArgument === undefined ? undefined : Number(capacityArgument);
if (
  capacityFlag >= 0 &&
  (allocationCapacity === undefined ||
    !Number.isSafeInteger(allocationCapacity) ||
    allocationCapacity <= 0 ||
    allocationCapacity > 0xffffffff)
)
  throw Error("--allocation-capacity requires a positive uint32 count");
// The compiler image runs on the target it is built for: default to Node's.
const targetFlag = bootstrapArgv.indexOf("--target");
const selectedTarget =
  targetFlag < 0
    ? nodeHostTarget()
    : nativeTargetNamed(bootstrapArgv[targetFlag + 1] ?? "");
if (selectedTarget === undefined)
  throw Error(
    "unknown or missing --target: " + (bootstrapArgv[targetFlag + 1] ?? ""),
  );
const target = selectedTarget;
const rootFlag = bootstrapArgv.indexOf("--source-root");
const rootArgument = rootFlag < 0 ? undefined : bootstrapArgv[rootFlag + 1];
if (
  rootFlag >= 0 &&
  (rootArgument === undefined || rootArgument.startsWith("--"))
)
  throw Error("--source-root requires an input directory");
const sourceRoot = resolve(rootArgument ?? ".");
// Sources beyond the catalog's, for a frozen source root whose catalog must
// not change (frozen-workload.ts --runtime-tree): build inputs only, not
// files the program itself knows about.
const extraInputs = bootstrapArgv.flatMap((item, index) => {
  if (item !== "--extra-input") return [];
  const id = bootstrapArgv[index + 1];
  const packageId = /^packages\/([^/]+)\/src\/.+\.ts$/.exec(id ?? "")?.[1];
  if (id === undefined || packageId === undefined || id.includes(".."))
    throw Error("--extra-input requires a packages/<name>/src/*.ts source");
  return [{ id, packageId }];
});
if (extraInputs.length > 0 && rootFlag < 0)
  throw Error("--extra-input requires --source-root");
// A frozen source root brings its own project description (catalog, roots
// and build request): its file set predates or postdates the current one.
const project: Pick<
  typeof currentProject,
  "projectFiles" | "projectMappings" | "projectRoots" | "projectBuildRequest"
> &
  Partial<
    Pick<
      typeof currentProject,
      | "compilerBuildRequest"
      | "compilerMappingsForTarget"
      | "projectModuleLoader"
      | "loadCompilerSourceGraph"
    >
  > =
  rootArgument === undefined
    ? currentProject
    : {
        ...((await import(
          pathToFileURL(resolve(sourceRoot, "packages/compiler/src/catalog.ts"))
            .href
        )) as Pick<typeof currentProject, "projectFiles" | "projectMappings">),
        ...((await import(
          pathToFileURL(resolve(sourceRoot, "packages/compiler/src/project.ts"))
            .href
        )) as Pick<
          typeof currentProject,
          "projectRoots" | "projectBuildRequest"
        > &
          Partial<
            Pick<
              typeof currentProject,
              | "compilerBuildRequest"
              | "compilerMappingsForTarget"
              | "projectModuleLoader"
              | "loadCompilerSourceGraph"
            >
          >),
      };
const started = performance.now();
function report(stage: string) {
  console.log(
    `[${((performance.now() - started) / 1000).toFixed(1)}s] ${stage}`,
  );
}
report("sources");
const catalogued = project.projectFiles();
for (const { id } of extraInputs)
  if (catalogued.some((file) => file.id === id))
    throw Error("--extra-input is already in the catalog: " + id);
const inputs = [...catalogued, ...extraInputs].map((file) => ({
  ...file,
  bytes: new Uint8Array(readFileSync(resolve(sourceRoot, file.id))),
}));
if (snapshot !== undefined) {
  // A unique directory prevents accidentally changing the source of an older profile.
  mkdirSync(snapshot);
  for (const input of inputs) {
    const path = resolve(snapshot, input.id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, input.bytes);
  }
}
report("parse");
// C binding declarations become generated modules, as the native CLI loads
// them (docs/native-ffi.md); frozen roots that predate them have none.
const foreign = expandForeignInputs(inputs, target.c);
if (!foreign.ok) throw Error(foreign.error);
const libraries = foreign.value.libraries;
const baseMappings =
  project.compilerMappingsForTarget === undefined
    ? project.projectMappings()
    : project.compilerMappingsForTarget(
        project.projectMappings(),
        target,
        libraries,
      );
const mappings = [...baseMappings, ...foreign.value.mappings];
const jsLowerOverride = jsLower
  ? ({
      entry: "packages/js-engine/src/lower-cli.ts",
      threadedEntry: "",
      start: "main",
      identifier: "tint-js-lower",
    } as const)
  : undefined;
const graph =
  project.loadCompilerSourceGraph === undefined
    ? loadSourceGraphLoader(
        foreign.value.inputs,
        mappings,
        project.projectRoots(),
      )
    : jsLowerOverride === undefined
      ? project.loadCompilerSourceGraph(foreign.value.inputs, mappings)
      : project.loadCompilerSourceGraph(
          foreign.value.inputs,
          mappings,
          undefined,
          jsLowerOverride.entry,
          false,
        );
if (!graph.ok) throw Error(JSON.stringify(graph.error));
const loader = graph.value;
// Older frozen projects accept parsed modules when selecting their bindings.
// Keep that temporary load in this frame, then pass the loader to the build.
function createRequest() {
  const build = project.compilerBuildRequest ?? project.projectBuildRequest;
  if (project.projectModuleLoader === true)
    return jsLowerOverride === undefined
      ? build([], report, libraries, loader)
      : build([], report, libraries, loader, jsLowerOverride);
  const request = build(loader.load(), report, libraries);
  return { ...request, modules: [], moduleLoader: loader };
}
const request = createRequest();
// Compiler observability (docs/compiler-observability.md): --pass-stats,
// --code-size, TINT_PASS_STATS, TINT_CODE_SIZE, TINT_DUMP_PASSES,
// TINT_REMARKS and TINT_OPT_PASS_LIMIT write <output>.* reports.
const observation = createBuildObservation(
  observabilityOptions(process.env, bootstrapArgv),
);
// The compiler's own self-build must apply dense-reference-lists so typed
// `T[]` bindings stay dense vectors rather than silently falling back to the
// sparse-list radix trie. Observing pass statistics alone leaves emitted bytes
// identical.
const requireDenseLists =
  !jsLower &&
  snapshot === undefined &&
  observation.request.optimizationPassLimit === undefined &&
  request.optimization !== "none";
let denseListsPass: PassStatistics | undefined;
const baseObserver = observation.request.optimizationObserver;
const optimizationObserver = requireDenseLists
  ? {
      ...baseObserver,
      ...(baseObserver === undefined ? { statisticsOnly: true } : {}),
      pass(event: PassEvent): void {
        if (event.statistics.pass === "dense-reference-lists")
          denseListsPass = event.statistics;
        baseObserver?.pass?.(event);
      },
    }
  : baseObserver;
// --operation-ranges writes <output>.operations.json (tools/op-cost).
let operationRanges: readonly ImageOperationRange[] | undefined;
// TINT_DUMP_IR=<substring> writes <output>.lowered.ir and <output>.optimized.ir
// for program functions whose names contain it ("" = all).
const dumps: [string, string][] = [];
const dumpFilter = process.env.TINT_DUMP_IR;
const storage = functionStorageFromEnvironment();
const built = buildMacOSProgram({
  ...request,
  target,
  ...(storage === undefined ? {} : { storage }),
  // The self-build (and the frozen workloads built from older project
  // sources) must stay typed: its speed is the compiler benchmark.
  requireTyped: true,
  managedBytes: managedBytes ?? request.managedBytes,
  allocationCapacity: allocationCapacity ?? request.allocationCapacity,
  ...(jsLower ? { rootCapacity: 131072, stackBytes: 16777216 } : {}),
  debugSymbols: bootstrapArgv.includes("--debug-symbols"),
  // --stack-traces: an uncaught throw prints its value and a symbolicated
  // trace (docs/runtime-diagnostics.md).
  ...(bootstrapArgv.includes("--stack-traces") ? { stackTraces: true } : {}),
  // --signposts: os_signpost GC and allocation intervals
  // (docs/runtime-diagnostics.md).
  ...(bootstrapArgv.includes("--signposts") ? { signposts: true } : {}),
  // Debug builds include heap introspection (docs/native-heap-profiling.md);
  // --no-heap-introspection keeps their code identical to default builds.
  ...(bootstrapArgv.includes("--no-heap-introspection")
    ? { heapIntrospection: false }
    : {}),
  debugDirectory: snapshot ?? sourceRoot,
  ...observation.request,
  ...(optimizationObserver === undefined ? {} : { optimizationObserver }),
  ...(bootstrapArgv.includes("--operation-ranges")
    ? {
        onOperationRanges: (ranges: readonly ImageOperationRange[]) => {
          operationRanges = ranges;
        },
      }
    : {}),
  ...(dumpFilter === undefined
    ? {}
    : {
        onScalarIR: (stage: "lowered" | "optimized", module: ModuleIR) => {
          dumps.push([stage, formatModule(module, dumpFilter || undefined)]);
        },
      }),
});
for (const [stage, text] of dumps)
  writeFileSync(output + "." + stage + ".ir", text);
if (!built.ok) throw Error(JSON.stringify(built.error));
if (
  requireDenseLists &&
  (denseListsPass === undefined ||
    denseListsPass.rewritten <= 0 ||
    (denseListsPass.fallbacks ?? 0) > 0)
)
  throw Error(
    "compiler self-build declined dense-reference-lists: " +
      JSON.stringify(denseListsPass ?? { missing: true }),
  );
mkdirSync(dirname(output), { recursive: true });
observation.finish(output);
writeNodeExecutable(output, built.value);
if (operationRanges !== undefined)
  writeFileSync(output + ".operations.json", JSON.stringify(operationRanges));
report(`wrote ${output} (${built.value.length} bytes)`);
if (run && process.env.TINT_BUILD_ONLY !== "1") {
  const manifest = output + ".manifest.json";
  writeFileSync(
    manifest,
    JSON.stringify(
      {
        kind: "tint-bootstrap-native-build",
        version: 1,
        target: target.name,
        imageSha256: createHash("sha256").update(built.value).digest("hex"),
        sourceRoot,
        snapshot,
        sources: inputs.map(({ id, bytes }) => ({
          id,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        })),
        arguments: bootstrapArgv.slice(2),
      },
      null,
      2,
    ) + "\n",
  );
  const artifact = nativeArtifact(target.name, output, manifest);
  const [result] = runNativeBatch([
    { artifact, args: inferiorArguments, timeoutMs: 600000 },
  ]);
  if (result === undefined)
    throw Error("bootstrap runner returned no observation");
  writeFileSync(output + ".run.json", JSON.stringify(result, null, 2) + "\n");
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  if (result.kind === "execution-unavailable")
    throw Error("execution unavailable: " + result.reason);
  if (result.kind !== "exited" || result.status !== 0)
    throw Error("bootstrap execution failed: see " + output + ".run.json");
}
