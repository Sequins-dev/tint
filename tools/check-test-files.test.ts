import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  checkTestArguments,
  classifiedCheckTests,
  classifiedTintTestSuites,
  checkTestFiles,
  groupNativeTestUnits,
  nativeTestConcurrency,
  parseCheckTestShard,
  planNativeExecutionLanes,
  shardCheckTests,
} from "./check-test-files.ts";
import {
  crossBuildExcluded,
  crossBuildExcludedFollowers,
} from "./gate/cross-build-native.ts";

test("every workspace check test has exactly one resource classification", () => {
  const files = checkTestFiles();
  const { concurrent, exclusive } = classifiedCheckTests(files);
  assert.deepEqual([...concurrent, ...exclusive].sort(), files);
});

test("Tint native node:test suites and Node oracles form an exact partition of unit tests", () => {
  const files = checkTestFiles();
  const { concurrent, memory } = classifiedCheckTests(files);
  const suites = classifiedTintTestSuites(files);
  assert.ok(suites.tintStandard.length > 0);
  assert.ok(Array.isArray(suites.tintHighHeap));
  assert.ok(Array.isArray(suites.tintOptimized));
  const combined = [
    ...suites.tintStandard,
    ...suites.tintHighHeap,
    ...suites.tintOptimized,
    ...suites.nodeOracles,
  ].sort();
  assert.deepEqual(combined, [...concurrent, ...memory].sort());
  assert.deepEqual(
    [...suites.nodeOraclesConcurrent, ...suites.nodeOraclesMemory].sort(),
    suites.nodeOracles,
  );
  assert.deepEqual(checkTestArguments("node-oracles-concurrent", "2"), [
    "--test",
    ...suites.nodeOraclesConcurrent,
  ]);
  assert.deepEqual(checkTestArguments("node-oracles-memory", "2"), [
    "--test",
    ...suites.nodeOraclesMemory,
  ]);
});

test("the check rejects an unclassified file before starting any test", () => {
  assert.throws(
    () => classifiedCheckTests([...checkTestFiles(), "tools/new-test.test.ts"]),
    /unclassified.*tools\/new-test\.test\.ts/i,
  );
});

test("native and standalone exclusive checks pass the configured Node test concurrency", () => {
  const { native, nativeDarwin, exclusive, memory, concurrent, host } =
    classifiedCheckTests();
  assert.deepEqual(checkTestArguments("native", "2"), [
    "--test",
    "--test-concurrency=2",
    ...native,
  ]);
  assert.ok(nativeDarwin.length > 0);
  const nativePool = new Set(native);
  for (const file of nativeDarwin) assert.ok(nativePool.has(file));
  assert.deepEqual(checkTestArguments("native-darwin", "2"), [
    "--test",
    "--test-concurrency=2",
    ...nativeDarwin,
  ]);
  assert.deepEqual(checkTestArguments("exclusive", "4"), [
    "--test",
    "--test-concurrency=4",
    ...exclusive,
  ]);
  assert.deepEqual(checkTestArguments("memory", "2"), ["--test", ...memory]);
  assert.deepEqual(checkTestArguments("concurrent", "2"), [
    "--test",
    ...concurrent,
  ]);
  assert.ok(host.length > 0);
  const unitPool = new Set([...concurrent, ...memory]);
  for (const file of host) assert.ok(unitPool.has(file));
  assert.deepEqual(checkTestArguments("host", "2"), ["--test", ...host]);
});

test("native concurrency defaults to two and rejects invalid overrides", () => {
  assert.equal(nativeTestConcurrency(undefined), "2");
  for (const value of ["", "0", "-1", "1.5", " 2", "9007199254740992"]) {
    assert.throws(
      () => nativeTestConcurrency(value),
      /TINT_GATE_NATIVE_CONCURRENCY/,
    );
  }
});

test("shards partition a group: every file runs in exactly one shard", () => {
  const { native, memory } = classifiedCheckTests();
  for (const group of [native, memory])
    for (let count = 1; count <= 4; count++) {
      const shards = Array.from({ length: count }, (_, index) =>
        shardCheckTests(group, { index: index + 1, count }),
      );
      assert.deepEqual(shards.flat().sort(), [...group].sort());
      for (const shard of shards) assert.ok(shard.length > 0);
    }
});

test("shards balance measured costs, heaviest files first", () => {
  const files = ["a", "b", "c", "d", "e"];
  const costs = { a: 10, b: 7, c: 6, d: 4 };
  // e has no cost and weighs the median recorded cost, 7: a | b, e | c to
  // the lighter first shard | d to the lighter second (16 against 14).
  assert.deepEqual(shardCheckTests(files, { index: 1, count: 2 }, costs), [
    "a",
    "c",
  ]);
  assert.deepEqual(shardCheckTests(files, { index: 2, count: 2 }, costs), [
    "b",
    "e",
    "d",
  ]);
  assert.deepEqual(
    checkTestArguments("native", "2", { index: 1, count: 1 }),
    checkTestArguments("native", "2")
      .slice(0, 2)
      .concat(
        shardCheckTests(classifiedCheckTests().native, { index: 1, count: 1 }),
      ),
  );
});

test("shards keep shared-image suites on the same shard", () => {
  const { native } = classifiedCheckTests();
  const groups = [
    [
      "tools/native-general-cross-module-calls.test.ts",
      "tools/native-general-elements.test.ts",
      "tools/native-general-intrinsics.test.ts",
      "tools/native-general-numbers.test.ts",
      "tools/native-general-property-caches.test.ts",
      "tools/node-buffer-codecs.test.ts",
    ],
    [
      "tools/node-assert-console-text-os-parity.test.ts",
      "tools/node-events.test.ts",
      "tools/node-module-runtime.test.ts",
      "tools/node-observability.test.ts",
      "tools/node-path-url.test.ts",
      "tools/node-process-timers-console.test.ts",
      "tools/node-stream-coverage-parity.test.ts",
      "tools/node-streams-events-parity.test.ts",
      "tools/node-streams.test.ts",
      "tools/node-test-runtime.test.ts",
      "tools/node-url-path-util-parity.test.ts",
      "tools/node-util-assert-codecs.test.ts",
    ],
    [
      "tools/node-child-process-parity.test.ts",
      "tools/node-compression-streams.test.ts",
      "tools/node-crypto-zlib-parity.test.ts",
      "tools/node-fs-async.test.ts",
      "tools/node-fs-parity-and-perf.test.ts",
      "tools/node-fs-sync.test.ts",
      "tools/node-process-tty-runtime.test.ts",
      "tools/node-readline-runtime.test.ts",
      "tools/node-sqlite-runtime.test.ts",
      "tools/node-sqlite-surface.test.ts",
    ],
    [
      "tools/node-http.test.ts",
      "tools/node-network.test.ts",
      "tools/node-secure-network.test.ts",
    ],
    [
      "tools/node-http-tls-perf.test.ts",
      "tools/node-http2.test.ts",
      "tools/node-web-apis-parity-and-perf.test.ts",
      "tools/node-web-network.test.ts",
      "tools/node-websocket.test.ts",
    ],
    [
      "tools/native-typed-classes.test.ts",
      "tools/native-typed-classes-c3.test.ts",
    ],
    [
      "tools/devtools-tint.test.ts",
      "tools/devtools-tint-plugin.test.ts",
      "tools/devtools-profiler.test.ts",
    ],
  ];
  for (const group of groups)
    for (let count = 1; count <= 8; count++) {
      const shards = Array.from({ length: count }, (_, index) =>
        shardCheckTests(native, { index: index + 1, count }),
      );
      const containing = shards.filter((shard) =>
        group.some((file) => shard.includes(file)),
      );
      assert.equal(containing.length, 1);
      for (const file of group) assert.ok(containing[0]!.includes(file));
    }
});

test("shard arguments are INDEX/COUNT with 1 <= INDEX <= COUNT", () => {
  assert.deepEqual(parseCheckTestShard("2/3"), { index: 2, count: 3 });
  for (const value of ["0/3", "4/3", "1", "1/0", "a/b", "1/3/2", " 1/3"])
    assert.throws(() => parseCheckTestShard(value), /INDEX\/COUNT/);
});

test("shard costs count a file's image work, or its wall time without images", async () => {
  const { nativeFileCosts } = await import("./gate/native-costs.ts");
  const line = (event: object) => JSON.stringify(event);
  const journal = [
    line({ phase: "worker-start", worker: 1, file: "a.test.ts", at: 0 }),
    line({ phase: "worker-start", worker: 2, file: "b.test.ts", at: 0 }),
    line({ phase: "memory-wait", worker: 1, elapsedMs: 90_000 }),
    line({ phase: "build", worker: 1, elapsedMs: 20_000 }),
    line({ phase: "lock-wait", worker: 1, elapsedMs: 50_000 }),
    line({ phase: "admission", worker: 1, elapsedMs: 3_000 }),
    line({ phase: "execution", worker: 1, elapsedMs: 4_400 }),
    line({ phase: "worker-end", worker: 1, at: 200_000 }),
    line({ phase: "worker-end", worker: 2, at: 12_000 }),
  ].join("\n");
  assert.deepEqual(
    nativeFileCosts([journal]),
    new Map([
      ["a.test.ts", 27],
      ["b.test.ts", 12],
    ]),
  );
});

test("native execution lanes dispatch heaviest-first and isolate heavy builds on 7 GiB hosts", () => {
  const files = [
    "tools/a-light.test.ts",
    "tools/z-heavy.test.ts",
    "tools/m-heavy.test.ts",
    "tools/node-websocket.test.ts",
    "tools/node-http2.test.ts",
    "tools/b-medium.test.ts",
  ];
  const costs = {
    "tools/a-light.test.ts": 10,
    "tools/z-heavy.test.ts": 1143,
    "tools/m-heavy.test.ts": 860,
    "tools/node-http2.test.ts": 1213,
    "tools/node-websocket.test.ts": 1,
    "tools/b-medium.test.ts": 250,
  };
  const units = groupNativeTestUnits(files, costs);
  // Shared-image group (node-http2 + node-websocket) stays sequential with leader first,
  // and units are ordered strictly heaviest-first rather than alphabetically.
  assert.deepEqual(
    units.map((unit) => unit.files),
    [
      ["tools/node-http2.test.ts", "tools/node-websocket.test.ts"],
      ["tools/z-heavy.test.ts"],
      ["tools/m-heavy.test.ts"],
      ["tools/b-medium.test.ts"],
      ["tools/a-light.test.ts"],
    ],
  );
  // 16 GiB host: single unified heaviest-first queue.
  const largeHost = planNativeExecutionLanes(files, 3, false, costs);
  assert.equal(largeHost.separateHeavyLane, false);
  assert.equal(largeHost.heavyQueue.length, 0);
  assert.equal(largeHost.lightQueue.length, 5);
  assert.deepEqual(largeHost.lightQueue[0]?.files, [
    "tools/node-http2.test.ts",
    "tools/node-websocket.test.ts",
  ]);
  // 7 GiB host: heavy (>475s) units isolated in dedicated lane, medium/light in light lane.
  const smallHost = planNativeExecutionLanes(files, 2, true, costs);
  assert.equal(smallHost.separateHeavyLane, true);
  assert.deepEqual(
    smallHost.heavyQueue.map((unit) => unit.files),
    [
      ["tools/node-http2.test.ts", "tools/node-websocket.test.ts"],
      ["tools/z-heavy.test.ts"],
      ["tools/m-heavy.test.ts"],
    ],
  );
  assert.deepEqual(
    smallHost.lightQueue.map((unit) => unit.files),
    [["tools/b-medium.test.ts"], ["tools/a-light.test.ts"]],
  );
});

test("crossBuildExcludedFollowers stay valid native tests and fresh follower builds fail prebuilt guard", () => {
  const nativePool = new Set(classifiedCheckTests().native);
  for (const file of crossBuildExcludedFollowers) {
    assert.ok(
      nativePool.has(file),
      `crossBuildExcluded follower must be in native: ${file}`,
    );
  }
  assert.ok(
    !crossBuildExcluded.has("tools/native-script-cases.test.ts"),
    "native-script-cases.test.ts must be cross-built and cached for macOS",
  );
  const dir = mkdtempSync(join(tmpdir(), "tint-prebuilt-guard-"));
  try {
    const journal = join(dir, "native-images.jsonl");
    writeFileSync(
      journal,
      [
        JSON.stringify({
          phase: "worker-start",
          worker: 42,
          file: "tools/node-fs-sync.test.ts",
          at: 0,
        }),
        JSON.stringify({
          phase: "build",
          worker: 42,
          fixture: "leaked-fixture",
          path: "/tmp/leaked",
          bytes: 1024,
        }),
      ].join("\n") + "\n",
    );
    const guard = spawnSync(
      process.execPath,
      ["tools/gate/native-fixture.ts", journal],
      {
        encoding: "utf8",
        env: { ...process.env, TINT_GATE_EXPECT_PREBUILT: "1" },
      },
    );
    assert.equal(guard.status, 1, guard.stdout + "\n" + guard.stderr);
    assert.match(
      guard.stdout,
      /crossBuildExcluded follower triggered a fresh native build: tools\/node-fs-sync\.test\.ts/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
