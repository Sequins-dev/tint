// Cross-compiles standalone native test binaries for a target OS (e.g.
// darwin-aarch64 on an ubuntu-24.04-arm runner) into TINT_FIXTURE_CACHE_DIRECTORY
// with TINT_BUILD_ONLY=1 so the target host only needs to execute precompiled
// binaries. Exports only cache entries created/used by this shard into
// `--export-dir` so shard artifacts stay compact and non-overlapping.
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  classifiedCheckTests,
  groupNativeTestUnits,
  nativeTestConcurrency,
  parseCheckTestShard,
  shardCheckTests,
  type NativeExecutionUnit,
} from "../check-test-files.ts";

/** Pure followers of suites already prebuilt by `tools/gate/prebuild-native.ts`
 * or by the leader file kept in the cross-build pool (`node-http2`, `node-events`).
 * None of these files may trigger a fresh native build on macOS CI. */
export const crossBuildExcludedFollowers = new Set<string>([
  "tools/native-general-elements.test.ts",
  "tools/native-general-intrinsics.test.ts",
  "tools/native-general-numbers.test.ts",
  "tools/native-general-property-caches.test.ts",
  "tools/native-realm-array-projection.test.ts",
  "tools/node-assert-console-text-os-parity.test.ts",
  "tools/node-child-process-parity.test.ts",
  "tools/node-crypto-zlib-parity.test.ts",
  // tools/node-fs-async.test.ts (fs-blocking-pool-native) builds a standalone
  // fixture; Slice 2 will re-add it here once folded into node-fs-core-suite.
  "tools/node-fs-parity-and-perf.test.ts",
  "tools/node-fs-sync.test.ts",
  // tools/node-http.test.ts (node-http-als-keepalive) and
  // tools/node-secure-network.test.ts (node-tls-verification-parity) still
  // build standalone fixtures; Slice 2 will re-add them here once folded into
  // node-net-core-suite.
  "tools/node-module-runtime.test.ts",
  "tools/node-network.test.ts",
  "tools/node-observability.test.ts",
  "tools/node-path-url.test.ts",
  "tools/node-process-timers-console.test.ts",
  "tools/node-process-tty-runtime.test.ts",
  "tools/node-readline-runtime.test.ts",
  "tools/node-sqlite-runtime.test.ts",
  "tools/node-streams-events-parity.test.ts",
  "tools/node-streams.test.ts",
  "tools/node-test-runtime.test.ts",
  "tools/node-url-path-util-parity.test.ts",
  "tools/node-util-assert-codecs.test.ts",
  "tools/node-web-network.test.ts",
  "tools/node-websocket.test.ts",
]);

/** Native test files skipped during Linux->Darwin cross-build because they
 * either invoke host-only toolchains (`clang`, `lldb`), are x86-64/Linux-only,
 * run fast unit checks without compiling Tint images, or are pure followers of
 * suites already prebuilt by `tools/gate/prebuild-native.ts`. */
export const crossBuildExcluded = new Set<string>([
  // Host-only clang / lldb / Darwin-only / x86-64-only / pure unit checks.
  "packages/abi/test/c-abi-oracle.test.ts",
  "packages/image/test/elf-linux.test.ts",
  "packages/image/test/elf-x86-64.test.ts",
  "tools/c-bindgen.test.ts",
  "tools/devtools-c.test.ts",
  "tools/devtools-profiler.test.ts",
  "tools/devtools-tint-plugin.test.ts",
  "tools/devtools-tint.test.ts",
  "tools/large-image.test.ts",
  "tools/native-debugger-session.test.ts",
  "tools/native-ffi.test.ts",
  "tools/native-heap-arm-inflight.test.ts",
  "tools/native-process-launch.test.ts",
  "tools/native-run-control.test.ts",
  "tools/native-target-runner.test.ts",
  "tools/native-variant-selection.test.ts",
  "tools/native-weak.test.ts",
  "tools/native-x64-ffi.test.ts",
  "tools/node-ffi.test.ts",
  "tools/perf-profile.test.ts",
  "tools/runtime-diagnostics.test.ts",
  "tools/test262-native-extract.test.ts",
  "tools/test262-native-heartbeat.test.ts",
  "tools/test262-node.test.ts",
  "tools/x64-hosted.test.ts",
  "tools/x64-scalar.test.ts",
  ...crossBuildExcludedFollowers,
]);

function runChild(
  label: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  return new Promise((resolveRun, rejectRun) => {
    const started = performance.now();
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
    let output = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      output += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      output += chunk;
    });
    child.on("error", rejectRun);
    child.on("close", (code, signal) => {
      const elapsed = ((performance.now() - started) / 1000).toFixed(1);
      if (code === 0 && signal === null) {
        console.log(`cross-build ${label} ok ${elapsed}s`);
        resolveRun();
      } else {
        rejectRun(
          new Error(
            `cross-build ${label} failed (code=${String(code)} signal=${String(signal)} ${elapsed}s):\n${output}`,
          ),
        );
      }
    });
  });
}

function readEntrySet(logPath: string): Set<string> {
  if (!existsSync(logPath)) return new Set();
  return new Set(
    readFileSync(logPath, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
  );
}

function isExportableEntry(name: string): boolean {
  return (
    name.startsWith("image-") ||
    name.startsWith("spec-") ||
    name.startsWith("jit-debug-")
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let shardArg: string | undefined;
  let exportDir: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--shard") {
      shardArg = args[++i];
    } else if (arg.startsWith("--shard=")) {
      shardArg = arg.slice("--shard=".length);
    } else if (arg === "--export-dir") {
      exportDir = args[++i];
    } else {
      throw Error("Unknown argument: " + arg);
    }
  }

  const cacheDir = process.env.TINT_FIXTURE_CACHE_DIRECTORY;
  if (!cacheDir) {
    throw Error("TINT_FIXTURE_CACHE_DIRECTORY must be set");
  }
  mkdirSync(cacheDir, { recursive: true });
  const resolvedCacheDir = resolve(cacheDir);
  const resolvedExportDir =
    exportDir === undefined ? undefined : resolve(exportDir);

  // Record base entries already present from native-prebuild so we never
  // re-export those shared suites in every shard artifact.
  const baseEntries = new Set<string>(
    readdirSync(resolvedCacheDir).filter(isExportableEntry),
  );

  // Seed cacheDir with any previously cached entries restored into exportDir
  // (e.g. from actions/cache) so unchanged builds hit in milliseconds.
  const seededFromExport = new Set<string>();
  if (resolvedExportDir !== undefined && existsSync(resolvedExportDir)) {
    for (const entry of readdirSync(resolvedExportDir)) {
      if (!isExportableEntry(entry)) continue;
      const dst = join(resolvedCacheDir, entry);
      if (!existsSync(dst)) {
        cpSync(join(resolvedExportDir, entry), dst, { recursive: true });
      }
      seededFromExport.add(entry);
    }
  }

  const allCrossFiles = classifiedCheckTests().native.filter(
    (file) => !crossBuildExcluded.has(file),
  );
  const shard =
    shardArg === undefined ? undefined : parseCheckTestShard(shardArg);
  const selectedFiles =
    shard === undefined ? allCrossFiles : shardCheckTests(allCrossFiles, shard);
  const units: NativeExecutionUnit[] = groupNativeTestUnits(selectedFiles);

  const scratch = mkdtempSync(join(tmpdir(), "tint-cross-build-"));
  const usedLog = join(scratch, "used.log");
  const createdLog = join(scratch, "created.log");

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    TINT_BUILD_ONLY: "1",
    TINT_FIXTURE_CACHE: "1",
    TINT_FIXTURE_CACHE_DIRECTORY: resolvedCacheDir,
    TINT_FIXTURE_CACHE_USED_LOG: usedLog,
    TINT_FIXTURE_CACHE_CREATED_LOG: createdLog,
  };

  interface BuildJob {
    readonly label: string;
    readonly run: () => Promise<void>;
  }

  const jobs: BuildJob[] = [];
  // Prebuild verify-hosted-jit-debug on shard 1 (or single unsharded run).
  if (shard === undefined || shard.index === 1) {
    jobs.push({
      label: "verify-hosted-jit-debug",
      run: async () => {
        const jitOut = join(scratch, "jit-debug-out");
        await runChild(
          "verify-hosted-jit-debug",
          ["tools/verify-hosted-jit-debug.ts", jitOut],
          childEnv,
        );
        rmSync(jitOut, { recursive: true, force: true });
      },
    });
  }
  for (const unit of units) {
    jobs.push({
      label: unit.files.join(","),
      run: async () => {
        for (const file of unit.files) {
          await runChild(file, ["--test", file], childEnv);
        }
      },
    });
  }

  const concurrency = Math.min(
    Number(nativeTestConcurrency(process.env.TINT_GATE_NATIVE_CONCURRENCY)),
    Math.max(1, jobs.length),
  );
  let nextIndex = 0;
  let failure: unknown;
  const worker = async (): Promise<void> => {
    while (failure === undefined) {
      const index = nextIndex++;
      if (index >= jobs.length) return;
      try {
        await jobs[index]!.run();
      } catch (error) {
        failure ??= error;
        return;
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (failure !== undefined) throw failure;

    if (resolvedExportDir !== undefined) {
      mkdirSync(resolvedExportDir, { recursive: true });
      const used = readEntrySet(usedLog);
      const created = readEntrySet(createdLog);
      // Export every entry created during this run plus any seeded entry from
      // this shard's restored cache that was actually used (pruning stale ones).
      const toKeep = new Set<string>();
      for (const entry of created) {
        if (isExportableEntry(entry) && !baseEntries.has(entry)) {
          toKeep.add(entry);
        }
      }
      for (const entry of used) {
        if (
          isExportableEntry(entry) &&
          !baseEntries.has(entry) &&
          seededFromExport.has(entry)
        ) {
          toKeep.add(entry);
        }
      }
      let exported = 0;
      for (const entry of toKeep) {
        const src = join(resolvedCacheDir, entry);
        const dst = join(resolvedExportDir, entry);
        if (existsSync(src) && !existsSync(dst)) {
          cpSync(src, dst, { recursive: true });
          exported++;
        }
      }
      // Prune stale entries from exportDir so cross-run caches stay bounded.
      let pruned = 0;
      for (const entry of readdirSync(resolvedExportDir)) {
        if (isExportableEntry(entry) && !toKeep.has(entry)) {
          rmSync(join(resolvedExportDir, entry), {
            recursive: true,
            force: true,
          });
          pruned++;
        }
      }
      console.log(
        `cross-build summary: jobs=${jobs.length} totalExported=${toKeep.size} newlyCopied=${exported} pruned=${pruned}`,
      );
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main();
}
