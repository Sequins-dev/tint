// Deterministic content-addressed cache keys and attestation helpers for CI.
// Computes exact transitive source SHA-256s using the same module graph
// resolution as the compiler, so unrelated edits (e.g. packages/native-runtime/src/node/*
// or tools/*) safely hit verified caches while any 1-byte edit to a transitive
// input invalidates the corresponding cache key.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
  compilerMappingsForTarget,
  loadCompilerSourceGraph,
  projectFiles,
  projectMappings,
  projectRoots,
} from "@tint/compiler/cli";
import { expandForeignInputs } from "@tint/compiler/native";
import {
  darwinAArch64Target,
  linuxAArch64Target,
  linuxX86_64Target,
  nativeTargetNamed,
  type NativeTarget,
} from "@tint/platform/target";
import {
  loadSourceGraphLoader,
  type SourceInput,
} from "@tint/typescript/modules";
import {
  workspaceSourceIdentity,
  workspaceSources,
  type WorkspaceSourceSnapshot,
} from "../workspace-sources.ts";

export const ciCacheSchemaVersion = "ci-cache-keys-v1";

export interface CiTargetSpec {
  readonly id: string;
  readonly target: NativeTarget;
}

export const defaultCiTargets: readonly CiTargetSpec[] = [
  { id: "macos-arm64", target: darwinAArch64Target },
  { id: "linux-x86-64", target: linuxX86_64Target },
  { id: "linux-arm64", target: linuxAArch64Target },
];

export interface TargetCacheKeys {
  readonly id: string;
  readonly target: string;
  readonly compilerSha256: string;
  readonly compilerModuleCount: number;
  readonly test262HostSha256: string;
  readonly test262HostModuleCount: number;
  readonly fixtureCacheSha256: string;
}

export interface CiCacheKeysResult {
  readonly schemaVersion: string;
  readonly nodeVersion: string;
  readonly workspaceSourcesSha256: string;
  readonly targets: Readonly<Record<string, TargetCacheKeys>>;
}

export interface ComputeCiCacheKeysOptions {
  readonly rootDirectory?: string;
  readonly targets?: readonly CiTargetSpec[];
  readonly nodeVersion?: string;
  readonly test262Sha?: string;
  readonly nodeSourceSha256?: string;
  /** In-memory overrides keyed by POSIX repo-relative paths (for unit tests). */
  readonly fileOverrides?: ReadonlyMap<string, Uint8Array | string>;
}

export interface CompilerAttestation {
  readonly version: 1;
  readonly kind: "native-compiler-verified";
  readonly target: string;
  readonly compilerSha256: string;
  readonly stage1Sha256: string;
  readonly jsLowerSha256: string;
  readonly fixpointVerified: true;
}

export interface UnitHostAttestation {
  readonly version: 1;
  readonly kind: "test262-unit-host";
  readonly target: string;
  readonly test262HostSha256: string;
  readonly unitHostFile: string;
  readonly unitHostSha256: string;
}

const sha256Pattern = /^[a-f0-9]{64}$/;

function toBytes(value: Uint8Array | string): Uint8Array {
  return typeof value === "string"
    ? new TextEncoder().encode(value)
    : new Uint8Array(value);
}

function readRepoFile(
  rootDirectory: string,
  relativePath: string,
  overrides?: ReadonlyMap<string, Uint8Array | string>,
): Uint8Array {
  const override = overrides?.get(relativePath);
  if (override !== undefined) return toBytes(override);
  return new Uint8Array(readFileSync(join(rootDirectory, relativePath)));
}

function fileExistsInRepo(
  rootDirectory: string,
  relativePath: string,
  overrides?: ReadonlyMap<string, Uint8Array | string>,
): boolean {
  if (overrides?.has(relativePath)) return true;
  return existsSync(join(rootDirectory, relativePath));
}

function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function hashFileList(
  hash: ReturnType<typeof createHash>,
  label: string,
  rootDirectory: string,
  paths: readonly string[],
  overrides?: ReadonlyMap<string, Uint8Array | string>,
): void {
  const sorted = [...new Set(paths)].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  hash.update(JSON.stringify([label, sorted.length]));
  for (const relPath of sorted) {
    const bytes = readRepoFile(rootDirectory, relPath, overrides);
    hash.update(JSON.stringify([relPath, bytes.length])).update(bytes);
  }
}

/** Traces local relative imports (./ and ../) starting from `entries` so host
 * tool scripts and their helper modules are automatically covered. */
export function traceLocalImports(
  rootDirectory: string,
  entries: readonly string[],
  overrides?: ReadonlyMap<string, Uint8Array | string>,
): string[] {
  const visited = new Set<string>();
  const queue = [...entries];
  const importPattern =
    /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']|import\(\s*["'](\.[^"']+)["']\s*\)|new\s+URL\(\s*["'](\.[^"']+)["']\s*,\s*import\.meta\.url\s*\)/g;
  const resolvedRoot = resolve(rootDirectory);
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    if (!fileExistsInRepo(rootDirectory, current, overrides)) continue;
    visited.add(current);
    const text = new TextDecoder().decode(
      readRepoFile(rootDirectory, current, overrides),
    );
    const baseDir = dirname(resolve(resolvedRoot, current));
    for (const match of text.matchAll(importPattern)) {
      const specifier = match[1] ?? match[2] ?? match[3];
      if (specifier === undefined) continue;
      const candidate = relative(
        resolvedRoot,
        resolve(baseDir, specifier),
      ).replace(/\\/g, "/");
      if (
        !candidate.startsWith("..") &&
        !visited.has(candidate) &&
        fileExistsInRepo(rootDirectory, candidate, overrides) &&
        (overrides?.has(candidate) ||
          statSync(join(rootDirectory, candidate)).isFile())
      ) {
        queue.push(candidate);
      }
    }
  }
  return [...visited].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function applyOverridesToSnapshot(
  snapshot: WorkspaceSourceSnapshot,
  overrides?: ReadonlyMap<string, Uint8Array | string>,
): WorkspaceSourceSnapshot {
  if (overrides === undefined || overrides.size === 0) return snapshot;
  let changed = false;
  const inputs: SourceInput[] = snapshot.inputs.map((input) => {
    const override = overrides.get(input.id);
    if (override === undefined) return input;
    changed = true;
    return { ...input, bytes: toBytes(override) };
  });
  return changed ? { ...snapshot, inputs } : snapshot;
}

function hashGraphModules(
  hash: ReturnType<typeof createHash>,
  label: string,
  ids: Iterable<string>,
  inputsById: ReadonlyMap<string, SourceInput>,
): number {
  const sortedIds = [...new Set(ids)].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  hash.update(JSON.stringify([label, sortedIds.length]));
  for (const id of sortedIds) {
    const input = inputsById.get(id);
    if (input === undefined) {
      throw Error(`ci-cache-keys: missing input for resolved module ${id}`);
    }
    hash
      .update(JSON.stringify([input.id, input.packageId, input.bytes.length]))
      .update(input.bytes);
  }
  return sortedIds.length;
}

const commonEnvFiles = ["package.json", "pnpm-lock.yaml"] as const;

const compilerBootstrapToolEntries = [
  "tools/bootstrap-compiler.ts",
  "tools/gate/jobs.sh",
] as const;

const test262HostToolEntries = ["tools/test262-native-run.ts"] as const;

const fixturePrebuildToolEntries = [
  "tools/gate/prebuild-native.ts",
  "tools/hosted-fixture.ts",
  "tools/native-suite-runner.ts",
  "tools/node-core-suite.ts",
  "tools/node-net-suite.ts",
  "tools/build-node-crypto-async-fixture.ts",
  "tools/node-crypto-native-conformance.ts",
  "tools/devtools-fixture.ts",
  "tools/node-vm-runtime.test.ts",
  "tools/native-general-elements.test.ts",
  "tools/native-realm-array-projection.test.ts",
] as const;

export function computeCiCacheKeys(
  options: ComputeCiCacheKeysOptions = {},
): CiCacheKeysResult {
  const rootDirectory = options.rootDirectory ?? ".";
  const targets = options.targets ?? defaultCiTargets;
  const nodeVersion = options.nodeVersion ?? process.version;
  const test262Sha = options.test262Sha ?? process.env.TEST262_SHA ?? "";
  const nodeSourceSha256 =
    options.nodeSourceSha256 ?? process.env.TINT_CI_NODE_SOURCE_SHA256 ?? "";
  const overrides = options.fileOverrides;

  const baseSnapshot = applyOverridesToSnapshot(
    workspaceSources(rootDirectory),
    overrides,
  );
  const workspaceIdentity = workspaceSourceIdentity(baseSnapshot);

  // Project catalog inputs for stage1 + tint-js-lower (matches bootstrap-compiler.ts).
  const catalogInputs: SourceInput[] = projectFiles().map((file) => ({
    ...file,
    bytes: readRepoFile(rootDirectory, file.id, overrides),
  }));

  const bootstrapTools = traceLocalImports(
    rootDirectory,
    compilerBootstrapToolEntries,
    overrides,
  );
  const test262Tools = traceLocalImports(
    rootDirectory,
    test262HostToolEntries,
    overrides,
  );
  const prebuildTools = traceLocalImports(
    rootDirectory,
    fixturePrebuildToolEntries,
    overrides,
  );

  const results: Record<string, TargetCacheKeys> = {};

  for (const spec of targets) {
    const { id, target } = spec;

    // 1. Compiler + tint-js-lower transitive closure (stage1, stage2, tint-js-lower).
    const compilerForeign = expandForeignInputs(catalogInputs, target.c);
    if (!compilerForeign.ok) {
      throw Error(
        `ci-cache-keys(${id}): expandForeignInputs failed: ${compilerForeign.error}`,
      );
    }
    const compilerMappings = [
      ...compilerMappingsForTarget(
        projectMappings(),
        target,
        compilerForeign.value.libraries,
      ),
      ...compilerForeign.value.mappings,
    ];
    const stage1Graph = loadCompilerSourceGraph(
      compilerForeign.value.inputs,
      compilerMappings,
    );
    if (!stage1Graph.ok) {
      throw Error(
        `ci-cache-keys(${id}): stage1 graph failed: ${JSON.stringify(stage1Graph.error)}`,
      );
    }
    const jsLowerGraph = loadCompilerSourceGraph(
      compilerForeign.value.inputs,
      compilerMappings,
      undefined,
      "packages/js-engine/src/lower-cli.ts",
      false,
    );
    if (!jsLowerGraph.ok) {
      throw Error(
        `ci-cache-keys(${id}): tint-js-lower graph failed: ${JSON.stringify(jsLowerGraph.error)}`,
      );
    }
    const compilerUnion = new Set<string>([
      ...stage1Graph.value.ids,
      ...jsLowerGraph.value.ids,
    ]);
    const compilerInputsById = new Map<string, SourceInput>();
    for (const input of compilerForeign.value.inputs) {
      compilerInputsById.set(input.id, input);
    }
    const compilerRelevantMappings = compilerMappings
      .filter((mapping) => compilerUnion.has(mapping.target))
      .sort((a, b) =>
        a.packageId !== b.packageId
          ? a.packageId < b.packageId
            ? -1
            : 1
          : a.specifier !== b.specifier
            ? a.specifier < b.specifier
              ? -1
              : 1
            : a.target < b.target
              ? -1
              : a.target > b.target
                ? 1
                : 0,
      );
    const compilerRelevantLibraries = compilerForeign.value.libraries
      .filter((library) => compilerUnion.has(library.id))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    const compilerHash = createHash("sha256");
    compilerHash.update(
      JSON.stringify([
        ciCacheSchemaVersion,
        "compiler",
        target.name,
        nodeVersion,
      ]),
    );
    hashFileList(
      compilerHash,
      "env-files",
      rootDirectory,
      commonEnvFiles,
      overrides,
    );
    hashFileList(
      compilerHash,
      "bootstrap-tools",
      rootDirectory,
      bootstrapTools,
      overrides,
    );
    compilerHash.update(
      JSON.stringify(["compiler-mappings", compilerRelevantMappings]),
    );
    compilerHash.update(
      JSON.stringify(["compiler-libraries", compilerRelevantLibraries]),
    );
    const compilerModuleCount = hashGraphModules(
      compilerHash,
      "compiler-modules",
      compilerUnion,
      compilerInputsById,
    );
    const compilerSha256 = compilerHash.digest("hex");

    // 2. Test262 unit-host transitive closure (excludes packages/native-runtime/src/node/*).
    // Reuse the target's already-expanded foreign inputs if catalogInputs match snapshot.
    const test262Foreign =
      catalogInputs.length === baseSnapshot.inputs.length
        ? compilerForeign
        : expandForeignInputs(baseSnapshot.inputs, target.c);
    if (!test262Foreign.ok) {
      throw Error(
        `ci-cache-keys(${id}): test262 expandForeignInputs failed: ${test262Foreign.error}`,
      );
    }
    const test262Mappings = [
      ...baseSnapshot.mappings,
      ...test262Foreign.value.mappings,
    ];
    const test262Roots = [
      ...projectRoots().filter(
        (root) => root !== "packages/compiler/src/cli.ts",
      ),
      "packages/compiler/src/native/index.ts",
      "packages/native-runtime/src/shared-blocks.ts",
      "packages/native-runtime/src/intrinsics/shared-atomics.ts",
      "packages/native-runtime/src/intrinsics/memory.ts",
      "packages/native-runtime/src/intrinsics/clock.ts",
      "packages/native-runtime/src/intrinsics/random.ts",
      "packages/native-runtime/src/intrinsics/weak.ts",
      "packages/native-runtime/src/intrinsics/value-views.ts",
      "packages/js-engine/src/dynamic-function.ts",
      "packages/js-engine/src/native/code-storage.ts",
      "packages/js-engine/src/script-evaluation.ts",
      "packages/js-runtime/src/objects/date-time-service-factory.ts",
      "packages/js-runtime/src/environments/global/index.ts",
      "packages/platform/src/" + target.os + "/fs.ts",
      "packages/platform/src/files/service.ts",
      "packages/foundation/src/chrono/tzif/index.ts",
      "packages/foundation/src/chrono/time-zone-identifiers/index.ts",
    ];
    const test262Graph = loadSourceGraphLoader(
      test262Foreign.value.inputs,
      test262Mappings,
      test262Roots,
    );
    if (!test262Graph.ok) {
      throw Error(
        `ci-cache-keys(${id}): test262-host graph failed: ${JSON.stringify(test262Graph.error)}`,
      );
    }
    const test262InputsById = new Map<string, SourceInput>();
    for (const input of test262Foreign.value.inputs) {
      test262InputsById.set(input.id, input);
    }
    const test262ModuleSet = new Set<string>(test262Graph.value.ids);
    const test262RelevantMappings = test262Mappings
      .filter((mapping) => test262ModuleSet.has(mapping.target))
      .sort((a, b) =>
        a.packageId !== b.packageId
          ? a.packageId < b.packageId
            ? -1
            : 1
          : a.specifier !== b.specifier
            ? a.specifier < b.specifier
              ? -1
              : 1
            : a.target < b.target
              ? -1
              : a.target > b.target
                ? 1
                : 0,
      );

    const test262Hash = createHash("sha256");
    test262Hash.update(
      JSON.stringify([
        ciCacheSchemaVersion,
        "test262-host",
        target.name,
        compilerSha256,
        test262Sha,
      ]),
    );
    hashFileList(
      test262Hash,
      "test262-tools",
      rootDirectory,
      test262Tools,
      overrides,
    );
    test262Hash.update(
      JSON.stringify(["test262-mappings", test262RelevantMappings]),
    );
    const test262HostModuleCount = hashGraphModules(
      test262Hash,
      "test262-modules",
      test262ModuleSet,
      test262InputsById,
    );
    const test262HostSha256 = test262Hash.digest("hex");

    // 3. Fixture prebuild cache key (exact workspace sources + compiler + prebuild suites + pinned Node source SHA).
    const fixtureHash = createHash("sha256");
    fixtureHash.update(
      JSON.stringify([
        ciCacheSchemaVersion,
        "fixture-cache",
        target.name,
        compilerSha256,
        workspaceIdentity.sha256,
        nodeSourceSha256,
      ]),
    );
    hashFileList(
      fixtureHash,
      "prebuild-tools",
      rootDirectory,
      prebuildTools,
      overrides,
    );
    const fixtureCacheSha256 = fixtureHash.digest("hex");

    results[id] = {
      id,
      target: target.name,
      compilerSha256,
      compilerModuleCount,
      test262HostSha256,
      test262HostModuleCount,
      fixtureCacheSha256,
    };
  }

  return {
    schemaVersion: ciCacheSchemaVersion,
    nodeVersion,
    workspaceSourcesSha256: workspaceIdentity.sha256,
    targets: results,
  };
}

export function writeCompilerAttestation(
  directory: string,
  target: string,
  compilerSha256: string,
  stage1Path: string,
  jsLowerPath: string,
): CompilerAttestation {
  if (!sha256Pattern.test(compilerSha256)) {
    throw Error("Invalid compilerSha256: " + compilerSha256);
  }
  const attestation: CompilerAttestation = {
    version: 1,
    kind: "native-compiler-verified",
    target,
    compilerSha256,
    stage1Sha256: sha256File(stage1Path),
    jsLowerSha256: sha256File(jsLowerPath),
    fixpointVerified: true,
  };
  writeFileSync(
    join(directory, "attestation.json"),
    JSON.stringify(attestation, null, 2) + "\n",
  );
  return attestation;
}

export function verifyCompilerAttestation(
  directory: string,
  expectedTarget: string,
  expectedCompilerSha256: string,
): CompilerAttestation {
  const attestationPath = join(directory, "attestation.json");
  const stage1Path = join(directory, "stage1");
  const jsLowerPath = join(directory, "tint-js-lower");
  for (const required of [attestationPath, stage1Path, jsLowerPath]) {
    if (!existsSync(required) || statSync(required).size === 0) {
      throw Error("Missing or empty compiler cache artifact: " + required);
    }
  }
  const raw: unknown = JSON.parse(readFileSync(attestationPath, "utf8"));
  if (typeof raw !== "object" || raw === null) {
    throw Error("Invalid compiler attestation JSON");
  }
  const attestation = raw as Partial<CompilerAttestation>;
  if (
    attestation.version !== 1 ||
    attestation.kind !== "native-compiler-verified" ||
    attestation.fixpointVerified !== true
  ) {
    throw Error("Compiler attestation is not a verified v1 fixpoint record");
  }
  if (attestation.target !== expectedTarget) {
    throw Error(
      `Compiler attestation target mismatch: got ${String(attestation.target)}, expected ${expectedTarget}`,
    );
  }
  if (
    !sha256Pattern.test(expectedCompilerSha256) ||
    attestation.compilerSha256 !== expectedCompilerSha256
  ) {
    throw Error(
      `Compiler attestation hash mismatch: got ${String(attestation.compilerSha256)}, expected ${expectedCompilerSha256}`,
    );
  }
  const actualStage1 = sha256File(stage1Path);
  if (actualStage1 !== attestation.stage1Sha256) {
    throw Error(
      `Cached stage1 SHA-256 mismatch: disk=${actualStage1} attestation=${String(attestation.stage1Sha256)}`,
    );
  }
  const actualJsLower = sha256File(jsLowerPath);
  if (actualJsLower !== attestation.jsLowerSha256) {
    throw Error(
      `Cached tint-js-lower SHA-256 mismatch: disk=${actualJsLower} attestation=${String(attestation.jsLowerSha256)}`,
    );
  }
  return attestation as CompilerAttestation;
}

export function writeUnitHostAttestation(
  directory: string,
  target: string,
  test262HostSha256: string,
  unitHostFilePath: string,
): UnitHostAttestation {
  if (!sha256Pattern.test(test262HostSha256)) {
    throw Error("Invalid test262HostSha256: " + test262HostSha256);
  }
  const unitHostFile = basename(unitHostFilePath);
  const attestation: UnitHostAttestation = {
    version: 1,
    kind: "test262-unit-host",
    target,
    test262HostSha256,
    unitHostFile,
    unitHostSha256: sha256File(unitHostFilePath),
  };
  writeFileSync(
    join(directory, "attestation.json"),
    JSON.stringify(attestation, null, 2) + "\n",
  );
  return attestation;
}

export function verifyUnitHostAttestation(
  directory: string,
  expectedTarget: string,
  expectedTest262HostSha256: string,
): UnitHostAttestation {
  const attestationPath = join(directory, "attestation.json");
  if (!existsSync(attestationPath)) {
    throw Error("Missing unit-host attestation: " + attestationPath);
  }
  const raw: unknown = JSON.parse(readFileSync(attestationPath, "utf8"));
  if (typeof raw !== "object" || raw === null) {
    throw Error("Invalid unit-host attestation JSON");
  }
  const attestation = raw as Partial<UnitHostAttestation>;
  if (attestation.version !== 1 || attestation.kind !== "test262-unit-host") {
    throw Error("Unit-host attestation is not a valid v1 record");
  }
  if (attestation.target !== expectedTarget) {
    throw Error(
      `Unit-host attestation target mismatch: got ${String(attestation.target)}, expected ${expectedTarget}`,
    );
  }
  if (
    !sha256Pattern.test(expectedTest262HostSha256) ||
    attestation.test262HostSha256 !== expectedTest262HostSha256
  ) {
    throw Error(
      `Unit-host attestation hash mismatch: got ${String(attestation.test262HostSha256)}, expected ${expectedTest262HostSha256}`,
    );
  }
  if (
    typeof attestation.unitHostFile !== "string" ||
    attestation.unitHostFile.length === 0 ||
    attestation.unitHostFile.includes("/") ||
    attestation.unitHostFile.includes("..")
  ) {
    throw Error("Invalid unitHostFile in attestation");
  }
  const hostFilePath = join(directory, attestation.unitHostFile);
  if (!existsSync(hostFilePath) || statSync(hostFilePath).size === 0) {
    throw Error("Missing or empty cached unit-host binary: " + hostFilePath);
  }
  const actualSha = sha256File(hostFilePath);
  if (actualSha !== attestation.unitHostSha256) {
    throw Error(
      `Cached unit-host SHA-256 mismatch: disk=${actualSha} attestation=${String(attestation.unitHostSha256)}`,
    );
  }
  return attestation as UnitHostAttestation;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const subcommand = args[0];
  if (subcommand === "write-compiler-attestation") {
    const [, dir, target, compilerSha256, stage1Path, jsLowerPath] = args;
    if (!dir || !target || !compilerSha256 || !stage1Path || !jsLowerPath) {
      throw Error(
        "Usage: ci-cache-keys.ts write-compiler-attestation <dir> <target> <compiler-sha256> <stage1> <js-lower>",
      );
    }
    const written = writeCompilerAttestation(
      dir,
      target,
      compilerSha256,
      stage1Path,
      jsLowerPath,
    );
    console.log(JSON.stringify(written));
  } else if (subcommand === "verify-compiler-attestation") {
    const [, dir, target, compilerSha256] = args;
    if (!dir || !target || !compilerSha256) {
      throw Error(
        "Usage: ci-cache-keys.ts verify-compiler-attestation <dir> <target> <compiler-sha256>",
      );
    }
    const verified = verifyCompilerAttestation(dir, target, compilerSha256);
    console.log(JSON.stringify(verified));
  } else if (subcommand === "write-unit-host-attestation") {
    const [, dir, target, test262HostSha256, unitHostFilePath] = args;
    if (!dir || !target || !test262HostSha256 || !unitHostFilePath) {
      throw Error(
        "Usage: ci-cache-keys.ts write-unit-host-attestation <dir> <target> <test262-host-sha256> <unit-host-file>",
      );
    }
    const written = writeUnitHostAttestation(
      dir,
      target,
      test262HostSha256,
      unitHostFilePath,
    );
    console.log(JSON.stringify(written));
  } else if (subcommand === "verify-unit-host-attestation") {
    const [, dir, target, test262HostSha256] = args;
    if (!dir || !target || !test262HostSha256) {
      throw Error(
        "Usage: ci-cache-keys.ts verify-unit-host-attestation <dir> <target> <test262-host-sha256>",
      );
    }
    const verified = verifyUnitHostAttestation(dir, target, test262HostSha256);
    console.log(JSON.stringify(verified));
  } else {
    let targetName: string | undefined;
    let githubOutputPath: string | undefined;
    let jsonMode = false;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === "--target") {
        targetName = args[++i];
      } else if (arg === "--github-output") {
        githubOutputPath = args[++i];
      } else if (arg === "--emit-github-output") {
        githubOutputPath = process.env.GITHUB_OUTPUT;
      } else if (arg === "--json") {
        jsonMode = true;
      } else if (arg !== "compute") {
        throw Error("Unknown argument: " + arg);
      }
    }
    let targets = defaultCiTargets;
    if (targetName !== undefined) {
      const matched = defaultCiTargets.find(
        (item) => item.id === targetName || item.target.name === targetName,
      );
      if (matched !== undefined) {
        targets = [matched];
      } else {
        const named = nativeTargetNamed(targetName);
        if (named === undefined) throw Error("Unknown target: " + targetName);
        targets = [{ id: named.name, target: named }];
      }
    }
    const result = computeCiCacheKeys({ targets });
    if (githubOutputPath) {
      const lines = [
        `workspace-sources-sha256=${result.workspaceSourcesSha256}`,
      ];
      for (const entry of Object.values(result.targets)) {
        lines.push(`${entry.id}-compiler-sha256=${entry.compilerSha256}`);
        lines.push(
          `${entry.id}-test262-host-sha256=${entry.test262HostSha256}`,
        );
        lines.push(
          `${entry.id}-fixture-cache-sha256=${entry.fixtureCacheSha256}`,
        );
      }
      appendFileSync(githubOutputPath, lines.join("\n") + "\n");
    }
    if (jsonMode) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `ci-cache-keys schema=${result.schemaVersion} node=${result.nodeVersion} workspace=${result.workspaceSourcesSha256}`,
      );
      for (const entry of Object.values(result.targets)) {
        console.log(
          `  ${entry.id} (${entry.target}): compiler=${entry.compilerSha256} (${entry.compilerModuleCount} modules) test262-host=${entry.test262HostSha256} (${entry.test262HostModuleCount} modules) fixture-cache=${entry.fixtureCacheSha256}`,
        );
      }
    }
  }
}
