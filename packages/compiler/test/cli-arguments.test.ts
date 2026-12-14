import { test } from "node:test";
import assert from "node:assert/strict";
import {
  darwinAArch64Target,
  linuxAArch64Target,
  linuxX86_64Target,
} from "@tint/platform/target";
import {
  compilerUsage,
  hasSourceFileExtension,
  parseCompilerArguments,
} from "../src/cli-arguments.ts";

test("the compiler targets its own host unless --target names another", () => {
  for (const host of [
    darwinAArch64Target,
    linuxAArch64Target,
    linuxX86_64Target,
  ]) {
    assert.deepEqual(parseCompilerArguments(["src", "out"], host), {
      mode: "project",
      root: "src",
      output: "out",
      runtimeRoot: undefined,
      start: undefined,
      optimization: undefined,
      requireTyped: false,
      nodeEventLoop: false,
      noNodeEventLoop: false,
      nodeWorkers: false,
      allowJit: false,
      allowDebugger: false,
      managedBytes: undefined,
      allocationCapacity: undefined,
      rootCapacity: undefined,
      stackBytes: undefined,
      debugSymbols: false,
      stackTraces: false,
      signposts: false,
      jitDebugInterface: false,
      forceFarReach: false,
      metaOutput: undefined,
      jsLower: undefined,
      runtimeCacheDirectory: undefined,
      compileOnly: false,
      cacheKey: undefined,
      passStatistics: false,
      target: host,
      workers: 0,
      spillDirectory: undefined,
      workerHeapMiB: 704,
      memoryBudgetMiB: undefined,
      workerStatistics: false,
      parallelLowering: false,
    });
  }
  const parallel = parseCompilerArguments(
    [
      "src",
      "out",
      "--workers",
      "2",
      "--spill-dir",
      "/tmp/spill",
      "--worker-heap-mb",
      "512",
      "--memory-budget-mb",
      "2800",
      "--worker-stats",
      "--parallel-lower-pilot",
    ],
    darwinAArch64Target,
  );
  assert.deepEqual(parallel, {
    mode: "project",
    root: "src",
    output: "out",
    runtimeRoot: undefined,
    start: undefined,
    optimization: undefined,
    requireTyped: false,
    nodeEventLoop: false,
    noNodeEventLoop: false,
    nodeWorkers: false,
    allowJit: false,
    allowDebugger: false,
    managedBytes: undefined,
    allocationCapacity: undefined,
    rootCapacity: undefined,
    stackBytes: undefined,
    debugSymbols: false,
    stackTraces: false,
    signposts: false,
    jitDebugInterface: false,
    forceFarReach: false,
    metaOutput: undefined,
    jsLower: undefined,
    runtimeCacheDirectory: undefined,
    compileOnly: false,
    cacheKey: undefined,
    passStatistics: false,
    target: darwinAArch64Target,
    workers: 2,
    spillDirectory: "/tmp/spill",
    workerHeapMiB: 512,
    memoryBudgetMiB: 2800,
    workerStatistics: true,
    parallelLowering: true,
  });
  const cross = parseCompilerArguments(
    ["src", "out", "--target", "linux-aarch64", "--debug-symbols"],
    darwinAArch64Target,
  );
  assert.equal(cross?.target, linuxAArch64Target);
  assert.equal(cross?.debugSymbols, true);
  assert.equal(
    parseCompilerArguments(
      ["src", "out", "--pass-stats", "--target", "darwin-aarch64"],
      linuxAArch64Target,
    )?.target,
    darwinAArch64Target,
  );
});

test("entry, spec, and batch modes parse general AOT compiler flags", () => {
  const host = darwinAArch64Target;
  const direct = parseCompilerArguments(
    [
      "app/main.ts",
      "build/app",
      "--runtime-root",
      "/repo/tint",
      "--start",
      "run",
      "--optimization",
      "compact",
      "--require-typed",
      "--managed-bytes",
      "16777216",
      "--allocation-capacity",
      "131072",
      "--root-capacity",
      "8192",
      "--stack-bytes",
      "4194304",
      "--allow-debugger",
      "--stack-traces",
      "--meta-output",
      "build/app.meta.json",
    ],
    host,
  );
  assert.equal(direct?.mode, "entry");
  assert.equal(direct?.root, "app/main.ts");
  assert.equal(direct?.output, "build/app");
  assert.equal(direct?.runtimeRoot, "/repo/tint");
  assert.equal(direct?.start, "run");
  assert.equal(direct?.optimization, "compact");
  assert.equal(direct?.requireTyped, true);
  assert.equal(direct?.managedBytes, 16777216);
  assert.equal(direct?.allocationCapacity, 131072);
  assert.equal(direct?.rootCapacity, 8192);
  assert.equal(direct?.stackBytes, 4194304);
  assert.equal(direct?.allowDebugger, true);
  assert.equal(direct?.stackTraces, true);
  assert.equal(direct?.metaOutput, "build/app.meta.json");

  const mjs = parseCompilerArguments(["hello.mjs", "hello"], host);
  assert.equal(mjs?.mode, "entry");

  const explicitEntry = parseCompilerArguments(
    ["--entry", "script", "out", "--node-event-loop"],
    host,
  );
  assert.equal(explicitEntry?.mode, "entry");
  assert.equal(explicitEntry?.root, "script");
  assert.equal(explicitEntry?.nodeEventLoop, true);
  assert.equal(explicitEntry?.noNodeEventLoop, false);

  const optedOutEntry = parseCompilerArguments(
    ["--entry", "script", "out", "--no-node-event-loop"],
    host,
  );
  assert.equal(optedOutEntry?.mode, "entry");
  assert.equal(optedOutEntry?.root, "script");
  assert.equal(optedOutEntry?.nodeEventLoop, false);
  assert.equal(optedOutEntry?.noNodeEventLoop, true);

  const cjsEntry = parseCompilerArguments(["app/main.cjs", "build/app"], host);
  assert.equal(cjsEntry?.mode, "entry");
  assert.equal(cjsEntry?.root, "app/main.cjs");

  const spec = parseCompilerArguments(
    [
      "--spec",
      "build.json",
      "out/bin",
      "--target",
      "linux-x86_64",
      "--workers",
      "3",
      "--runtime-cache-dir",
      "/tmp/rt-cache",
      "--compile-only",
      "--cache-key",
      "unit-host-key-v2",
    ],
    host,
  );
  assert.equal(spec?.mode, "spec");
  assert.equal(spec?.root, "build.json");
  assert.equal(spec?.output, "out/bin");
  assert.equal(spec?.target, linuxX86_64Target);
  assert.equal(spec?.workers, 3);
  assert.equal(spec?.runtimeCacheDirectory, "/tmp/rt-cache");
  assert.equal(spec?.compileOnly, true);
  assert.equal(spec?.cacheKey, "unit-host-key-v2");

  const batch = parseCompilerArguments(
    ["--batch", "fixtures.json", "--workers", "2"],
    host,
  );
  assert.equal(batch?.mode, "batch");
  assert.equal(batch?.root, "fixtures.json");
  assert.equal(batch?.output, "");
  assert.equal(batch?.workers, 2);

  const largeHeap = parseCompilerArguments(
    ["src", "out", "--managed-bytes", "17179869184"],
    host,
  );
  assert.equal(largeHeap?.managedBytes, 17179869184);

  const maxHeap = parseCompilerArguments(
    ["src", "out", "--managed-bytes", "68719475712"],
    host,
  );
  assert.equal(maxHeap?.managedBytes, 68719475712);
});

test("compiler usage lists Linux x86-64 as a standard target", () => {
  assert.match(compilerUsage, /--target <target>[^\n]*linux-x86_64/);
  assert.doesNotMatch(compilerUsage, /linux-x86_64 target is experimental/);
});

test("compiler argument errors are usage errors", () => {
  const host = darwinAArch64Target;
  for (const args of [
    [],
    ["src"],
    ["--spec"],
    ["--spec", "build.json"],
    ["--spec", "build.json", "--workers", "2"],
    ["--entry", "app.ts"],
    ["--batch"],
    ["--unknown", "out"],
    ["src", "out", "--target"],
    ["src", "out", "--target", "darwin-arm64"],
    ["src", "out", "--target", "linux-aarch64", "--target", "linux-aarch64"],
    ["src", "out", "--debug-symbols", "--debug-symbols"],
    ["src", "out", "--pass-stats", "--pass-stats"],
    ["src", "out", "--workers"],
    ["src", "out", "--workers", "-1"],
    ["src", "out", "--workers", "abc"],
    ["src", "out", "--workers", "65"],
    ["src", "out", "--workers", "1", "--workers", "2"],
    ["src", "out", "--spill-dir"],
    ["src", "out", "--spill-dir", ""],
    ["src", "out", "--worker-heap-mb", "32"],
    ["src", "out", "--worker-heap-mb", "4096"],
    ["src", "out", "--memory-budget-mb", "64"],
    ["src", "out", "--worker-stats", "--worker-stats"],
    ["src", "out", "--parallel-lower-pilot", "--parallel-lower-pilot"],
    ["src", "out", "--optimization", "fast"],
    ["src", "out", "--managed-bytes", "15"],
    ["src", "out", "--managed-bytes", "0"],
    ["src", "out", "--managed-bytes", "68719475728"],
    ["src", "out", "--runtime-cache-dir"],
    ["src", "out", "--runtime-cache-dir", ""],
    ["src", "out", "--compile-only", "--compile-only"],
    ["src", "out", "--cache-key"],
    ["src", "out", "--cache-key", "a", "--cache-key", "b"],
    ["app.ts", "out", "--no-node-event-loop", "--no-node-event-loop"],
    ["app.ts", "out", "--node-event-loop", "--no-node-event-loop"],
    ["app.ts", "out", "--no-node-event-loop", "--node-event-loop"],
    ["app.ts", "out", "--node-workers", "--no-node-event-loop"],
    ["app.ts", "out", "--no-node-event-loop", "--node-workers"],
    ["src", "out", "extra"],
  ])
    assert.equal(parseCompilerArguments(args, host), undefined, args.join(" "));
});

test("hasSourceFileExtension accepts TS/JS/CJS entry extensions and excludes .cts and directories", () => {
  for (const path of ["a.ts", "a.mts", "a.js", "a.mjs", "a.cjs"])
    assert.equal(hasSourceFileExtension(path), true, path);
  for (const path of ["a.cts", "dir"])
    assert.equal(hasSourceFileExtension(path), false, path);
});
