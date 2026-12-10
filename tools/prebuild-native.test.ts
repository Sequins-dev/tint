import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  allPrebuildTasks,
  parsePrebuildArgs,
  selectPrebuildTasks,
} from "./gate/prebuild-native.ts";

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

test("parsePrebuildArgs supports --shard, TINT_PREBUILD_SHARD fallback, and task filters", () => {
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
