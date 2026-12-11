import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse as parseYaml } from "yaml";
import {
  compilerMappingsForTarget,
  projectFiles,
  projectMappings,
  runtimeSources,
} from "@tint/compiler/cli";
import { expandForeignInputs } from "@tint/compiler/native";
import { linuxAArch64Target } from "@tint/platform/target";
import { loadSourceGraph, type SourceInput } from "@tint/typescript/modules";
import {
  computeCiCacheKeys,
  defaultCiTargets,
  verifyCompilerAttestation,
  verifyCompilerBinaryAttestation,
  writeCompilerAttestation,
  writeCompilerBinaryAttestation,
} from "./gate/ci-cache-keys.ts";
import {
  computeBundleCacheDigest,
  createBundleDependencyIndex,
  traceBundleSourceFiles,
  type BundleCacheDigestOptions,
} from "./tint-test-runner.ts";

function mutate(path: string): Map<string, Uint8Array> {
  const original = readFileSync(path);
  const edited = Buffer.concat([original, Buffer.from("\n// 1-byte-edit\n")]);
  return new Map([[path, new Uint8Array(edited)]]);
}

const baseline = computeCiCacheKeys();

test("computeCiCacheKeys is deterministic and distinct per target", () => {
  const second = computeCiCacheKeys();
  assert.deepEqual(second, baseline);
  const mac = baseline.targets["macos-arm64"]!;
  const x64 = baseline.targets["linux-x86-64"]!;
  const arm = baseline.targets["linux-arm64"]!;
  for (const entry of [mac, x64, arm]) {
    assert.match(entry.stage1Sha256, /^[a-f0-9]{64}$/);
    assert.match(entry.jsLowerSha256, /^[a-f0-9]{64}$/);
    assert.match(entry.compilerSha256, /^[a-f0-9]{64}$/);
    assert.match(entry.fixtureCacheSha256, /^[a-f0-9]{64}$/);
    assert.ok(entry.stage1ModuleCount > 350);
    assert.ok(entry.jsLowerModuleCount > 150);
    assert.ok(entry.compilerModuleCount > entry.stage1ModuleCount);
    assert.notEqual(entry.stage1Sha256, entry.jsLowerSha256);
    assert.notEqual(entry.stage1Sha256, entry.compilerSha256);
    assert.notEqual(entry.jsLowerSha256, entry.compilerSha256);
  }
  assert.notEqual(mac.stage1Sha256, x64.stage1Sha256);
  assert.notEqual(mac.stage1Sha256, arm.stage1Sha256);
  assert.notEqual(x64.stage1Sha256, arm.stage1Sha256);
  assert.notEqual(mac.jsLowerSha256, x64.jsLowerSha256);
  assert.notEqual(mac.jsLowerSha256, arm.jsLowerSha256);
  assert.notEqual(x64.jsLowerSha256, arm.jsLowerSha256);
  assert.notEqual(mac.compilerSha256, x64.compilerSha256);
  assert.notEqual(mac.compilerSha256, arm.compilerSha256);
  assert.notEqual(x64.compilerSha256, arm.compilerSha256);
});

test("1-byte edit to any stage1 compiler, codegen, ir, or bootstrap file invalidates stage1Sha256, jsLowerSha256, and compilerSha256", () => {
  const stage1Files = [
    "packages/compiler/src/cli.ts",
    "packages/codegen/src/aarch64/isa.ts",
    "packages/ir/src/storage/bytes.ts",
    "packages/native-runtime/src/node/errors.ts",
    "tools/bootstrap-compiler.ts",
    "tools/gate/jobs.sh",
  ];
  const singleTarget = [defaultCiTargets[0]!];
  for (const file of stage1Files) {
    const updated = computeCiCacheKeys({
      targets: singleTarget,
      fileOverrides: mutate(file),
    });
    const id = singleTarget[0]!.id;
    assert.notEqual(
      updated.targets[id]!.stage1Sha256,
      baseline.targets[id]!.stage1Sha256,
      `${file} must invalidate ${id} stage1Sha256`,
    );
    assert.notEqual(
      updated.targets[id]!.jsLowerSha256,
      baseline.targets[id]!.jsLowerSha256,
      `${file} must invalidate ${id} jsLowerSha256`,
    );
    assert.notEqual(
      updated.targets[id]!.compilerSha256,
      baseline.targets[id]!.compilerSha256,
      `${file} must invalidate ${id} compilerSha256`,
    );
    assert.notEqual(
      updated.targets[id]!.fixtureCacheSha256,
      baseline.targets[id]!.fixtureCacheSha256,
      `${file} must invalidate ${id} fixtureCacheSha256`,
    );
  }
});

test("1-byte edit to packages/js-engine/* invalidates jsLowerSha256 and compilerSha256 WITHOUT changing stage1Sha256", () => {
  const jsEngineFiles = [
    "packages/js-engine/src/lower-cli.ts",
    "packages/js-engine/src/lowering/index.ts",
    "packages/js-engine/src/program/index.ts",
  ];
  for (const file of jsEngineFiles) {
    const updated = computeCiCacheKeys({
      fileOverrides: mutate(file),
    });
    for (const id of ["macos-arm64", "linux-x86-64", "linux-arm64"]) {
      assert.equal(
        updated.targets[id]!.stage1Sha256,
        baseline.targets[id]!.stage1Sha256,
        `${file} edit must preserve ${id} stage1Sha256`,
      );
      assert.notEqual(
        updated.targets[id]!.jsLowerSha256,
        baseline.targets[id]!.jsLowerSha256,
        `${file} edit must invalidate ${id} jsLowerSha256`,
      );
      assert.notEqual(
        updated.targets[id]!.compilerSha256,
        baseline.targets[id]!.compilerSha256,
        `${file} edit must invalidate ${id} compilerSha256`,
      );
      assert.notEqual(
        updated.targets[id]!.fixtureCacheSha256,
        baseline.targets[id]!.fixtureCacheSha256,
        `${file} edit must invalidate ${id} fixtureCacheSha256`,
      );
    }
  }
});

test("1-byte edit to packages/native-runtime/src/node/fs.ts preserves stage1/jsLower/compilerSha256 but invalidates fixture-cache", () => {
  const updated = computeCiCacheKeys({
    fileOverrides: mutate("packages/native-runtime/src/node/fs.ts"),
  });
  for (const id of ["macos-arm64", "linux-x86-64", "linux-arm64"]) {
    assert.equal(
      updated.targets[id]!.stage1Sha256,
      baseline.targets[id]!.stage1Sha256,
      `node/fs.ts edit should preserve ${id} stage1Sha256`,
    );
    assert.equal(
      updated.targets[id]!.jsLowerSha256,
      baseline.targets[id]!.jsLowerSha256,
      `node/fs.ts edit should preserve ${id} jsLowerSha256`,
    );
    assert.equal(
      updated.targets[id]!.compilerSha256,
      baseline.targets[id]!.compilerSha256,
      `node/fs.ts edit should preserve ${id} compilerSha256`,
    );
    assert.notEqual(
      updated.targets[id]!.fixtureCacheSha256,
      baseline.targets[id]!.fixtureCacheSha256,
      `node/fs.ts edit must invalidate ${id} fixtureCacheSha256`,
    );
  }
});

test("1-byte edit to packages/js-runtime/src/objects/index.ts preserves stage1/jsLower/compilerSha256 but invalidates fixture-cache", () => {
  const updated = computeCiCacheKeys({
    fileOverrides: mutate("packages/js-runtime/src/objects/index.ts"),
  });
  for (const id of ["macos-arm64", "linux-x86-64", "linux-arm64"]) {
    assert.equal(
      updated.targets[id]!.stage1Sha256,
      baseline.targets[id]!.stage1Sha256,
    );
    assert.equal(
      updated.targets[id]!.jsLowerSha256,
      baseline.targets[id]!.jsLowerSha256,
    );
    assert.equal(
      updated.targets[id]!.compilerSha256,
      baseline.targets[id]!.compilerSha256,
    );
    assert.notEqual(
      updated.targets[id]!.fixtureCacheSha256,
      baseline.targets[id]!.fixtureCacheSha256,
    );
  }
});

test("1-byte edit to tools/gate/prebuild-native.ts, tools/node-crypto-conformance.ts, or nodeSourceSha256 invalidates only fixtureCacheSha256", () => {
  const singleTarget = [defaultCiTargets[0]!];
  const id = singleTarget[0]!.id;
  for (const file of [
    "tools/gate/prebuild-native.ts",
    "tools/node-crypto-conformance.ts",
  ]) {
    const updated = computeCiCacheKeys({
      targets: singleTarget,
      fileOverrides: mutate(file),
    });
    assert.equal(
      updated.targets[id]!.compilerSha256,
      baseline.targets[id]!.compilerSha256,
    );
    assert.notEqual(
      updated.targets[id]!.fixtureCacheSha256,
      baseline.targets[id]!.fixtureCacheSha256,
    );
  }
  const updatedTarball = computeCiCacheKeys({
    targets: singleTarget,
    nodeSourceSha256: "different-node-tarball-sha",
  });
  assert.equal(
    updatedTarball.targets[id]!.compilerSha256,
    baseline.targets[id]!.compilerSha256,
  );
  assert.notEqual(
    updatedTarball.targets[id]!.fixtureCacheSha256,
    baseline.targets[id]!.fixtureCacheSha256,
  );
});

test("1-byte edit to an unrelated test file preserves both cache keys", () => {
  const updated = computeCiCacheKeys({
    fileOverrides: mutate("tools/node-http.test.ts"),
  });
  assert.deepEqual(updated, baseline);
});

test("compiler attestation verifies integrity and rejects tampering", () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-ci-attestation-"));
  try {
    const stage1 = join(dir, "stage1");
    const jsLower = join(dir, "tint-js-lower");
    writeFileSync(stage1, "stage1-binary-bytes");
    writeFileSync(jsLower, "js-lower-binary-bytes");

    const compilerSha = "a".repeat(64);
    const writtenCompiler = writeCompilerAttestation(
      dir,
      "darwin-aarch64",
      compilerSha,
      stage1,
      jsLower,
    );
    const verifiedCompiler = verifyCompilerAttestation(
      dir,
      "darwin-aarch64",
      compilerSha,
    );
    assert.deepEqual(verifiedCompiler, writtenCompiler);
    assert.throws(
      () => verifyCompilerAttestation(dir, "linux-aarch64", compilerSha),
      /target mismatch/,
    );
    assert.throws(
      () => verifyCompilerAttestation(dir, "darwin-aarch64", "b".repeat(64)),
      /hash mismatch/,
    );
    writeFileSync(stage1, "tampered-stage1-bytes");
    assert.throws(
      () => verifyCompilerAttestation(dir, "darwin-aarch64", compilerSha),
      /stage1 SHA-256 mismatch/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("per-binary compiler attestations verify integrity independently and reject tampering", () => {
  for (const [binary, fileName] of [
    ["stage1", "stage1"],
    ["js-lower", "tint-js-lower"],
  ] as const) {
    const dir = mkdtempSync(join(tmpdir(), `tint-ci-${binary}-attestation-`));
    try {
      const binaryPath = join(dir, fileName);
      writeFileSync(binaryPath, `${binary}-binary-bytes`);
      const inputSha = (binary === "stage1" ? "a" : "c").repeat(64);
      const written = writeCompilerBinaryAttestation(
        dir,
        binary,
        "darwin-aarch64",
        inputSha,
        binaryPath,
      );
      const verified = verifyCompilerBinaryAttestation(
        dir,
        binary,
        "darwin-aarch64",
        inputSha,
      );
      assert.deepEqual(verified, written);
      const otherBinary = binary === "stage1" ? "js-lower" : "stage1";
      assert.throws(
        () =>
          verifyCompilerBinaryAttestation(
            dir,
            otherBinary,
            "darwin-aarch64",
            inputSha,
          ),
        /Missing or empty|not a valid v1/,
      );
      assert.throws(
        () =>
          verifyCompilerBinaryAttestation(
            dir,
            binary,
            "linux-aarch64",
            inputSha,
          ),
        /target mismatch/,
      );
      assert.throws(
        () =>
          verifyCompilerBinaryAttestation(
            dir,
            binary,
            "darwin-aarch64",
            "b".repeat(64),
          ),
        /hash mismatch/,
      );
      writeFileSync(binaryPath, `tampered-${binary}-bytes`);
      assert.throws(
        () =>
          verifyCompilerBinaryAttestation(
            dir,
            binary,
            "darwin-aarch64",
            inputSha,
          ),
        /SHA-256 mismatch/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("ci-cache-keys CLI emits split stage1/js-lower outputs and CI workflows wire them independently", () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-ci-cache-keys-out-"));
  try {
    const ghOutputPath = join(dir, "github-output.txt");
    execFileSync(
      process.execPath,
      ["tools/gate/ci-cache-keys.ts", "--github-output", ghOutputPath],
      { encoding: "utf8" },
    );
    const outputs = new Map<string, string>();
    for (const line of readFileSync(ghOutputPath, "utf8").trim().split("\n")) {
      const eq = line.indexOf("=");
      assert.ok(eq > 0, `expected key=value line, got ${line}`);
      outputs.set(line.slice(0, eq), line.slice(eq + 1));
    }
    assert.equal(
      outputs.get("workspace-sources-sha256"),
      baseline.workspaceSourcesSha256,
    );
    assert.equal(
      outputs.get("tint-test-runner-sha256"),
      baseline.tintTestRunnerSha256,
    );
    for (const id of ["macos-arm64", "linux-x86-64", "linux-arm64"]) {
      const entry = baseline.targets[id]!;
      assert.equal(outputs.get(`${id}-stage1-sha256`), entry.stage1Sha256);
      assert.equal(outputs.get(`${id}-js-lower-sha256`), entry.jsLowerSha256);
      assert.equal(outputs.get(`${id}-compiler-sha256`), entry.compilerSha256);
      assert.equal(
        outputs.get(`${id}-fixture-cache-sha256`),
        entry.fixtureCacheSha256,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  for (const workflowPath of [
    ".github/workflows/gate.yml",
    ".github/workflows/ci.yml",
    ".github/workflows/warm-cache.yml",
  ]) {
    const text = readFileSync(workflowPath, "utf8");
    assert.doesNotThrow(
      () => parseYaml(text),
      `${workflowPath} must be valid YAML`,
    );
    assert.ok(
      text.includes("native-stage1-v1-"),
      `${workflowPath} must use independent native-stage1-v1 cache keys`,
    );
    assert.ok(
      text.includes("native-js-lower-v1-"),
      `${workflowPath} must use independent native-js-lower-v1 cache keys`,
    );
    assert.ok(
      !text.includes("native-compiler-v2-"),
      `${workflowPath} must not retain merged native-compiler-v2 cache keys`,
    );
  }
});

test("tintTestRunnerSha256 invalidates on runner and transitive runtime edits, preserves on unrelated packages", () => {
  const singleTarget = [defaultCiTargets[0]!];
  const mustInvalidate = [
    "tools/tint-test-runner.ts",
    "packages/native-runtime/src/node/child-process.ts",
    "packages/native-runtime/src/node/fs.ts",
    "packages/js-runtime/src/objects/index.ts",
    "packages/foundation/src/text/utf8.ts",
    "packages/platform/src/darwin/fs.ts",
    "packages/platform/src/linux/reactor.ts",
  ];
  for (const file of mustInvalidate) {
    const updated = computeCiCacheKeys({
      targets: singleTarget,
      fileOverrides: mutate(file),
    });
    assert.notEqual(
      updated.tintTestRunnerSha256,
      baseline.tintTestRunnerSha256,
      `${file} must invalidate tintTestRunnerSha256`,
    );
  }

  const mustPreserve = [
    "packages/ir/src/storage/bytes.ts",
    "packages/typescript/src/syntax/parser.ts",
    "packages/codegen/src/aarch64/isa.ts",
    "packages/compiler/src/cli.ts",
    "packages/image/src/executable.ts",
    "packages/source/src/text.ts",
    "packages/native-runtime/src/node/http2.ts",
    "tools/node-http.test.ts",
  ];
  for (const file of mustPreserve) {
    const updated = computeCiCacheKeys({
      targets: singleTarget,
      fileOverrides: mutate(file),
    });
    assert.equal(
      updated.tintTestRunnerSha256,
      baseline.tintTestRunnerSha256,
      `${file} should preserve tintTestRunnerSha256`,
    );
  }
});

function loadTintStandardBundles(): ReadonlyMap<string, readonly string[]> {
  const manifest = JSON.parse(
    readFileSync("tools/gate/tint-test-suites.json", "utf8"),
  ) as { readonly tintStandard: readonly string[] };
  const byGroup = new Map<string, string[]>();
  for (const file of manifest.tintStandard) {
    const group = file.startsWith("packages/")
      ? file.slice("packages/".length, file.indexOf("/", "packages/".length))
      : "tools";
    let list = byGroup.get(group);
    if (list === undefined) {
      list = [];
      byGroup.set(group, list);
    }
    list.push(file);
  }
  return byGroup;
}

const bundleDigestOptions: BundleCacheDigestOptions = {
  cacheKey: "stage1-sha:js-lower-sha",
  target: "linux-aarch64",
  optimization: "none",
  managedBytes: 68719475712,
  allocationCapacity: 536870912,
  rootCapacity: 262144,
  stackBytes: 67108864,
};

function mutateText(path: string): Map<string, string> {
  const original = readFileSync(path, "utf8");
  return new Map([[path, original + "\n// 1-byte-edit\n"]]);
}

test("tint-test-runner per-bundle cache keys are sound and selective", () => {
  const bundles = loadTintStandardBundles();
  const baseIndex = createBundleDependencyIndex(".", "linux-aarch64");
  const pureJsIndex = createBundleDependencyIndex(
    ".",
    "linux-aarch64",
    new Map(),
  );
  const baseDigests = new Map<string, string>();
  for (const [name, files] of bundles) {
    const digest = computeBundleCacheDigest(
      name,
      files,
      bundleDigestOptions,
      baseIndex,
    );
    const pureJsDigest = computeBundleCacheDigest(
      name,
      files,
      bundleDigestOptions,
      pureJsIndex,
    );
    assert.equal(
      digest,
      pureJsDigest,
      `batch sha256 and pure-JS sha256 must match for ${name}`,
    );
    baseDigests.set(name, digest);
  }

  const digestsWithEdit = (editedPath: string): Map<string, string> => {
    const editedIndex = createBundleDependencyIndex(
      ".",
      "linux-aarch64",
      mutateText(editedPath),
    );
    const out = new Map<string, string>();
    for (const [name, files] of bundles) {
      out.set(
        name,
        computeBundleCacheDigest(name, files, bundleDigestOptions, editedIndex),
      );
    }
    return out;
  };

  // 1. Editing packages/ir/src/storage/bytes.ts invalidates ir, preserves
  // independent bundles (foundation, js-runtime, abi, bench, native-runtime, platform, source).
  const irEdited = digestsWithEdit("packages/ir/src/storage/bytes.ts");
  assert.notEqual(irEdited.get("ir"), baseDigests.get("ir"));
  for (const unaffected of [
    "foundation",
    "js-runtime",
    "abi",
    "bench",
    "native-runtime",
    "platform",
    "source",
  ]) {
    assert.equal(
      irEdited.get(unaffected),
      baseDigests.get(unaffected),
      `editing packages/ir/src/storage/bytes.ts must preserve ${unaffected} bundle`,
    );
  }

  // 2. Editing packages/typescript/src/syntax/parser.ts invalidates ONLY typescript.
  const tsEdited = digestsWithEdit("packages/typescript/src/syntax/parser.ts");
  assert.notEqual(tsEdited.get("typescript"), baseDigests.get("typescript"));
  for (const [name] of bundles) {
    if (name === "typescript") continue;
    assert.equal(
      tsEdited.get(name),
      baseDigests.get(name),
      `editing packages/typescript/src/syntax/parser.ts must preserve ${name} bundle`,
    );
  }

  // 3. Editing packages/image/src/executable.ts invalidates ONLY image.
  const imageEdited = digestsWithEdit("packages/image/src/executable.ts");
  assert.notEqual(imageEdited.get("image"), baseDigests.get("image"));
  for (const [name] of bundles) {
    if (name === "image") continue;
    assert.equal(
      imageEdited.get(name),
      baseDigests.get(name),
      `editing packages/image/src/executable.ts must preserve ${name} bundle`,
    );
  }

  // 4. Editing a cross-directory relative test helper invalidates its consumer (ir) only.
  const helperEdited = digestsWithEdit("tools/owned-closure-fixture.ts");
  assert.notEqual(helperEdited.get("ir"), baseDigests.get("ir"));
  assert.equal(helperEdited.get("foundation"), baseDigests.get("foundation"));

  // 5. Editing packages/compiler/src/cli.ts or unused node/http2.ts preserves
  // all tintStandard bundles (compiler changes are tracked via stage1/js-lower cacheKey).
  for (const unrelated of [
    "packages/compiler/src/cli.ts",
    "packages/native-runtime/src/node/http2.ts",
  ]) {
    const edited = digestsWithEdit(unrelated);
    for (const [name] of bundles) {
      assert.equal(
        edited.get(name),
        baseDigests.get(name),
        `editing ${unrelated} must preserve ${name} bundle`,
      );
    }
  }

  // 6. Soundness: editing general-mode runtime prelude or test harness modules
  // invalidates EVERY tintStandard bundle.
  for (const sharedRuntimeFile of [
    "packages/js-runtime/src/objects/index.ts",
    "packages/native-runtime/src/node/test.ts",
    "packages/native-runtime/src/node/assert-strict.ts",
  ]) {
    const edited = digestsWithEdit(sharedRuntimeFile);
    for (const [name] of bundles) {
      assert.notEqual(
        edited.get(name),
        baseDigests.get(name),
        `editing ${sharedRuntimeFile} must invalidate ${name} bundle`,
      );
    }
  }
});

test("tint-test-runner dependency tracer is a 100% superset of compiler general runtime graph", () => {
  const target = linuxAArch64Target;
  const inputs: SourceInput[] = projectFiles().map((file) => ({
    ...file,
    bytes: new Uint8Array(readFileSync(file.id)),
  }));
  const foreign = expandForeignInputs(inputs, target.c);
  assert.ok(foreign.ok, foreign.ok ? "" : foreign.error);
  const mappings = [
    ...compilerMappingsForTarget(
      projectMappings(),
      target,
      foreign.value.libraries,
    ),
    ...foreign.value.mappings,
  ];
  const generalRoots = [
    "packages/native-runtime/src/index.ts",
    "packages/native-runtime/src/allocators/region/index.ts",
    "packages/native-runtime/src/intrinsics/weak.ts",
    "packages/native-runtime/src/intrinsics/value-views.ts",
    "packages/native-runtime/src/intrinsics/native-array-detach.ts",
    "packages/native-runtime/src/values/dynamic-object.ts",
    ...runtimeSources().map((s) => s.module),
    "packages/foundation/src/numeric/math.ts",
    "packages/foundation/src/numeric/number-format.ts",
    "packages/foundation/src/binary/data-view.ts",
    "packages/foundation/src/text/string-builtins.ts",
    "packages/foundation/src/unicode/casing/compact.ts",
    "packages/foundation/src/unicode/normalization/index.ts",
    "packages/js-runtime/src/objects/index.ts",
    "packages/js-runtime/src/modules/index.ts",
    "packages/js-runtime/src/environments/global/index.ts",
    "packages/js-runtime/src/environments/records/index.ts",
    "packages/native-runtime/src/intrinsics/fs.ts",
    "packages/native-runtime/src/shared-blocks.ts",
    "packages/native-runtime/src/intrinsics/clock.ts",
    "packages/platform/src/linux/fs.ts",
    "packages/platform/src/files/service.ts",
    "packages/foundation/src/chrono/tzif/index.ts",
    "packages/native-runtime/src/intrinsics/random.ts",
    "packages/native-runtime/src/node/event-loop-globals.ts",
    "packages/native-runtime/src/event-loop-reactor.ts",
    "packages/native-runtime/src/node/perf-hooks.ts",
    "packages/native-runtime/src/node/stream-web.ts",
    "packages/native-runtime/src/node/web-network.ts",
    "packages/platform/src/linux/reactor.ts",
    "packages/native-runtime/src/node/process-stdio.ts",
  ];
  const runtimeGraph = loadSourceGraph(
    foreign.value.inputs,
    mappings,
    generalRoots,
  );
  assert.ok(
    runtimeGraph.ok,
    runtimeGraph.ok ? "" : JSON.stringify(runtimeGraph.error),
  );
  const compilerRuntimeIds = runtimeGraph.value.map((mod) => mod.id);

  const bundles = loadTintStandardBundles();
  const index = createBundleDependencyIndex(".", "linux-aarch64");
  for (const [name, files] of bundles) {
    const traced = new Set(traceBundleSourceFiles(files, index));
    for (const id of compilerRuntimeIds) {
      assert.ok(
        traced.has(id),
        `bundle ${name} tracer missing compiler general runtime module ${id}`,
      );
    }
  }
});
