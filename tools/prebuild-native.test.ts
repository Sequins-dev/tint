import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  allPrebuildTasks,
  parsePrebuildArgs,
  selectPrebuildTasks,
} from "./gate/prebuild-native.ts";
import { sharedFixtureImage } from "./hosted-fixture.ts";

const repoRoot = join(import.meta.dirname, "..");

test("selectPrebuildTasks covers every task exactly once for shard counts 1..4", () => {
  const expectedNames = allPrebuildTasks.map((task) => task.name).sort();
  for (const count of [1, 2, 3, 4]) {
    const seen: string[] = [];
    for (let index = 1; index <= count; index++) {
      const shardTasks = selectPrebuildTasks(allPrebuildTasks, {
        filter: [],
        shard: { index, count },
      });
      for (const task of shardTasks) {
        seen.push(task.name);
      }
    }
    assert.deepEqual(
      [...seen].sort(),
      expectedNames,
      `shard count ${String(count)} must cover all prebuild tasks without duplicates or omissions`,
    );
    assert.equal(new Set(seen).size, expectedNames.length);
  }
});

test("selectPrebuildTasks produces the expected balanced 3-shard partition", () => {
  const shard1 = selectPrebuildTasks(allPrebuildTasks, {
    filter: [],
    shard: { index: 1, count: 3 },
  }).map((task) => task.name);
  const shard2 = selectPrebuildTasks(allPrebuildTasks, {
    filter: [],
    shard: { index: 2, count: 3 },
  }).map((task) => task.name);
  const shard3 = selectPrebuildTasks(allPrebuildTasks, {
    filter: [],
    shard: { index: 3, count: 3 },
  }).map((task) => task.name);

  assert.deepEqual(shard1, ["node-m3-suite", "devtools-fixture"]);
  assert.deepEqual(shard2, [
    "node-net-core-suite",
    "node-crypto-conformance-suite",
  ]);
  assert.deepEqual(shard3, [
    "node-crypto-public",
    "general-realm-suite",
    "realm-array-projection-suite",
  ]);
});

test("parsePrebuildArgs supports --shard, TINT_GATE_PREBUILD_SHARD fallback, and task filters", () => {
  assert.deepEqual(parsePrebuildArgs(["--shard=2/3"]), {
    filter: [],
    shard: { index: 2, count: 3 },
  });
  assert.deepEqual(parsePrebuildArgs(["--shard", "1/3", "devtools-fixture"]), {
    filter: ["devtools-fixture"],
    shard: { index: 1, count: 3 },
  });
  assert.deepEqual(parsePrebuildArgs([], "3/3"), {
    filter: [],
    shard: { index: 3, count: 3 },
  });
  assert.deepEqual(parsePrebuildArgs(["--shard=1/2"], "3/3"), {
    filter: [],
    shard: { index: 1, count: 2 },
  });
  assert.throws(() => parsePrebuildArgs(["--shard"]), /requires/);
  assert.throws(() => parsePrebuildArgs(["--unknown"]), /Unknown/);
});

test("tint-test-suites.json bundleWeights covers all tintStandard packages and balances 4 shards", () => {
  const manifest = JSON.parse(
    readFileSync(join(repoRoot, "tools/gate/tint-test-suites.json"), "utf8"),
  ) as {
    tintStandard: string[];
    bundleWeights: Record<string, number>;
  };
  const packages = new Set(
    manifest.tintStandard.map((file) => {
      const match = /^packages\/([^/]+)\//.exec(file);
      assert.ok(match !== null, `unexpected tintStandard path: ${file}`);
      return match[1]!;
    }),
  );
  for (const pkg of packages) {
    assert.ok(
      typeof manifest.bundleWeights[pkg] === "number" &&
        manifest.bundleWeights[pkg] > 0,
      `missing positive bundleWeight for package ${pkg}`,
    );
  }
  const ordered = [...packages].sort(
    (a, b) =>
      manifest.bundleWeights[b]! - manifest.bundleWeights[a]! ||
      a.localeCompare(b),
  );
  const loads = [0, 0, 0, 0];
  for (const pkg of ordered) {
    let best = 0;
    for (let i = 1; i < loads.length; i++) {
      if (loads[i]! < loads[best]!) best = i;
    }
    loads[best] = loads[best]! + manifest.bundleWeights[pkg]!;
  }
  const maxLoad = Math.max(...loads);
  const minLoad = Math.min(...loads);
  assert.ok(
    maxLoad - minLoad <= 120,
    `expected balanced 4-shard bundle loads, got ${JSON.stringify(loads)}`,
  );
});

test("CI workflows decouple cross-build from cross-prebuild and preserve native shard counts", () => {
  const ciYml = readFileSync(
    join(repoRoot, ".github/workflows/ci.yml"),
    "utf8",
  );
  const gateYml = readFileSync(
    join(repoRoot, ".github/workflows/gate.yml"),
    "utf8",
  );
  assert.match(ciYml, /^\s*bootstrap-linux-arm64:/m);
  assert.match(
    ciYml,
    /cross-host-compiler-artifact:\s*linux-arm64-native-compiler/,
  );
  assert.match(
    ciYml,
    /prebuilt-compiler-artifact:\s*linux-arm64-native-compiler/,
  );
  assert.match(ciYml, /cross-build-shard-count:\s*4/);
  assert.match(
    gateYml,
    /cross-build:\s*\n\s*needs:\s*\[cross-host-bootstrap\]/,
  );
  assert.match(gateYml, /node-oracles:[\s\S]*?shard:\s*\[1, 2, 3\]/);
  assert.match(gateYml, /TINT_CI_FIXTURE_CACHE_SHARD_COUNT:/);
  assert.match(gateYml, /TINT_CI_CROSS_SHARD_COUNT:/);
});

const sharedFixtureExcludedExact = new Set([
  "TINT_BUILD_ONLY",
  "TINT_KEEP_NATIVE",
  "TINT_NATIVE_TARGET",
  "TINT_NATIVE_RUNNER",
  "TINT_JS_LOWER",
  "TINT_X64_HOSTED_RUNNER",
  "TINT_X64_RUNNER_TEST",
  "TINT_X64_SCALAR_RUNNER",
]);

function isExcludedFromSharedFixtureKey(variable: string): boolean {
  return (
    variable.startsWith("TINT_CI_") ||
    variable.startsWith("TINT_GATE_") ||
    variable.startsWith("TINT_FIXTURE_") ||
    variable.startsWith("TINT_NATIVE_COMPILER") ||
    sharedFixtureExcludedExact.has(variable)
  );
}

test("sharedFixtureImage ignores TINT_GATE_PREBUILD_SHARD and native compiler worker vars", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "tint-prebuild-cache-key-"));
  const cacheDir = join(tempRoot, "fixture-cache");
  const usedLog = join(tempRoot, "used.log");
  const envKeys = [
    "TINT_FIXTURE_CACHE",
    "TINT_FIXTURE_CACHE_DIRECTORY",
    "TINT_FIXTURE_CACHE_USED_LOG",
    "TINT_GATE_PREBUILD_SHARD",
    "TINT_NATIVE_COMPILER_WORKERS",
    "TINT_NATIVE_COMPILER_WORKER_HEAP_MB",
  ] as const;
  const saved = new Map<string, string | undefined>(
    envKeys.map((key) => [key, process.env[key]]),
  );
  let buildCount = 0;
  const fakeBuild = (): string => {
    buildCount++;
    const dir = mkdtempSync(join(tempRoot, "built-"));
    const binary = join(dir, "prebuild-key-fixture");
    writeFileSync(binary, "stub-image");
    writeFileSync(binary + ".manifest.json", '{"fixture":"stub"}\n');
    return binary;
  };
  try {
    delete process.env.TINT_FIXTURE_CACHE;
    process.env.TINT_FIXTURE_CACHE_DIRECTORY = cacheDir;
    process.env.TINT_FIXTURE_CACHE_USED_LOG = usedLog;
    process.env.TINT_GATE_PREBUILD_SHARD = "1/3";
    process.env.TINT_NATIVE_COMPILER_WORKERS = "2";
    process.env.TINT_NATIVE_COMPILER_WORKER_HEAP_MB = "2048";

    const first = sharedFixtureImage(
      "prebuild-key-fixture",
      ["cache-key-regression"],
      fakeBuild,
    );
    rmSync(dirname(first), { recursive: true, force: true });
    assert.equal(buildCount, 1);

    delete process.env.TINT_GATE_PREBUILD_SHARD;
    delete process.env.TINT_NATIVE_COMPILER_WORKERS;
    delete process.env.TINT_NATIVE_COMPILER_WORKER_HEAP_MB;

    const second = sharedFixtureImage(
      "prebuild-key-fixture",
      ["cache-key-regression"],
      fakeBuild,
    );
    rmSync(dirname(second), { recursive: true, force: true });
    assert.equal(
      buildCount,
      1,
      "unsetting TINT_GATE_PREBUILD_SHARD and worker vars must hit the exact same sharedFixtureImage cache entry",
    );

    const imageDirs = readdirSync(cacheDir).filter((entry) =>
      entry.startsWith("image-"),
    );
    assert.equal(imageDirs.length, 1);

    const usedEntries = readFileSync(usedLog, "utf8")
      .trim()
      .split("\n")
      .filter((line) => line.length > 0);
    assert.equal(usedEntries.length, 2);
    assert.equal(usedEntries[0], usedEntries[1]);
    assert.equal(usedEntries[0], imageDirs[0]);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("tools/gate/ci.sh exports no unexcluded TINT_* vars during prebuild or cross-build", () => {
  const ciSh = readFileSync(join(repoRoot, "tools/gate/ci.sh"), "utf8");
  assert.doesNotMatch(
    ciSh,
    /\bTINT_PREBUILD_SHARD\b/,
    "tools/gate/ci.sh must use TINT_GATE_PREBUILD_SHARD, never TINT_PREBUILD_SHARD",
  );
  const sectionStarts = [
    /^/m,
    /^unpack_native_compiler\(\) \{/m,
    /^unpack_host_compiler\(\) \{/m,
    /^merge_fixture_cache_shards\(\) \{/m,
    /^  native-prebuild\)/m,
    /^  cross-prebuild\)/m,
    /^  cross-build\)/m,
  ];
  const exported = new Set<string>();
  for (const [index, pattern] of sectionStarts.entries()) {
    const match = pattern.exec(ciSh);
    assert.ok(match !== null, `missing expected section ${String(pattern)}`);
    const start = match.index;
    const rest = ciSh.slice(start);
    const endMatch =
      index === 0
        ? /^case "\$job" in/m.exec(rest)
        : index <= 3
          ? /^\}/m.exec(rest)
          : /^    ;;/m.exec(rest);
    assert.ok(endMatch !== null, `unterminated section ${String(pattern)}`);
    const slice = rest.slice(0, endMatch.index);
    for (const exp of slice.matchAll(/\bexport\s+(TINT_[A-Z0-9_]+)/g)) {
      exported.add(exp[1]!);
    }
  }
  const leaked = [...exported].filter(
    (variable) => !isExcludedFromSharedFixtureKey(variable),
  );
  assert.deepEqual(
    leaked,
    [],
    `prebuild/cross-build must not export build-unrelated TINT_* vars that poison sharedFixtureImage: ${leaked.join(", ")}`,
  );
});

test("merge_directory_tree in tools/gate/ci.sh merges top-level files and shared subdirectories across shards", () => {
  const ciSh = readFileSync(join(repoRoot, "tools/gate/ci.sh"), "utf8");
  const fnMatch = /^merge_directory_tree\(\) \{[\s\S]*?^\}/m.exec(ciSh);
  assert.ok(
    fnMatch !== null,
    "expected merge_directory_tree helper in tools/gate/ci.sh",
  );
  const tempRoot = mkdtempSync(join(tmpdir(), "tint-merge-shards-"));
  try {
    const shard1 = join(tempRoot, "shard1");
    const shard2 = join(tempRoot, "shard2");
    const dest = join(tempRoot, "dest");
    mkdirSync(join(shard1, "image-aaa"), { recursive: true });
    mkdirSync(join(shard1, "shared-sub", "nested"), { recursive: true });
    writeFileSync(join(shard1, "runtime-1.v8"), "rt1");
    writeFileSync(join(shard1, "image-aaa", "suite"), "img1");
    writeFileSync(join(shard1, "shared-sub", "a.txt"), "from-1");
    writeFileSync(join(shard1, "shared-sub", "nested", "x.txt"), "nested-1");
    writeFileSync(join(shard1, "lock-1"), "lock");

    mkdirSync(join(shard2, "image-bbb"), { recursive: true });
    mkdirSync(join(shard2, "shared-sub", "nested"), { recursive: true });
    writeFileSync(join(shard2, "runtime-2.v8"), "rt2");
    writeFileSync(join(shard2, "image-bbb", "suite"), "img2");
    writeFileSync(join(shard2, "shared-sub", "b.txt"), "from-2");
    writeFileSync(join(shard2, "shared-sub", "nested", "y.txt"), "nested-2");
    writeFileSync(join(shard2, "lock-2"), "lock");

    const script = `${fnMatch[0]}\nmerge_directory_tree "$1" "$3"\nmerge_directory_tree "$2" "$3"\n`;
    const run = spawnSync(
      "sh",
      ["-eu", "-c", script, "sh", shard1, shard2, dest],
      {
        encoding: "utf8",
      },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readFileSync(join(dest, "runtime-1.v8"), "utf8"), "rt1");
    assert.equal(readFileSync(join(dest, "runtime-2.v8"), "utf8"), "rt2");
    assert.equal(
      readFileSync(join(dest, "image-aaa", "suite"), "utf8"),
      "img1",
    );
    assert.equal(
      readFileSync(join(dest, "image-bbb", "suite"), "utf8"),
      "img2",
    );
    assert.equal(
      readFileSync(join(dest, "shared-sub", "a.txt"), "utf8"),
      "from-1",
    );
    assert.equal(
      readFileSync(join(dest, "shared-sub", "b.txt"), "utf8"),
      "from-2",
    );
    assert.equal(
      readFileSync(join(dest, "shared-sub", "nested", "x.txt"), "utf8"),
      "nested-1",
    );
    assert.equal(
      readFileSync(join(dest, "shared-sub", "nested", "y.txt"), "utf8"),
      "nested-2",
    );
    assert.equal(existsSync(join(dest, "lock-1")), false);
    assert.equal(existsSync(join(dest, "lock-2")), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
