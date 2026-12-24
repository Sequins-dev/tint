import { spawn, spawnSync } from "node:child_process";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { totalmem } from "node:os";

const manifest = JSON.parse(
  readFileSync(new URL("./check-test-files.json", import.meta.url), "utf8"),
) as {
  concurrent: string[];
  memory: string[];
  native: string[];
  nativeDarwin: string[];
  host: string[];
};

const tintSuitesManifest = JSON.parse(
  readFileSync(
    new URL("./gate/tint-test-suites.json", import.meta.url),
    "utf8",
  ),
) as {
  tintStandard: string[];
  tintHighHeap: string[];
  tintOptimized: string[];
  nodeOracles: Record<string, string[]>;
};

/** Measured seconds per test file on the CI runners, used only to balance
 * shards (see docs/validation-gate.md). Stale or missing entries cost
 * balance, never coverage. */
const shardCosts = JSON.parse(
  readFileSync(new URL("./gate/test-costs.json", import.meta.url), "utf8"),
) as Record<string, number>;

export function checkTestFiles(): string[] {
  return globSync(["packages/*/test/*.test.ts", "tools/*.test.ts"]).sort();
}

export function classifiedCheckTests(files = checkTestFiles()) {
  const { concurrent, memory, native, nativeDarwin, host } = manifest;
  const exclusive = [...memory, ...native].sort();
  const classified = new Set<string>();
  for (const file of [...concurrent, ...exclusive]) {
    if (classified.has(file)) throw Error("Duplicate check test: " + file);
    classified.add(file);
  }
  const unitPool = new Set<string>([...concurrent, ...memory]);
  const hostSeen = new Set<string>();
  for (const file of host) {
    if (hostSeen.has(file)) throw Error("Duplicate host check test: " + file);
    if (!unitPool.has(file))
      throw Error("Host check test must be in concurrent or memory: " + file);
    hostSeen.add(file);
  }
  const nativePool = new Set<string>(native);
  const nativeDarwinSeen = new Set<string>();
  for (const file of nativeDarwin) {
    if (nativeDarwinSeen.has(file))
      throw Error("Duplicate nativeDarwin check test: " + file);
    if (!nativePool.has(file))
      throw Error("nativeDarwin check test must be in native: " + file);
    nativeDarwinSeen.add(file);
  }
  const found = new Set(files);
  const unclassified = files.filter((file) => !classified.has(file));
  const stale = [...classified].filter((file) => !found.has(file));
  if (unclassified.length || stale.length)
    throw Error(
      [
        ...unclassified.map((file) => "Unclassified check test: " + file),
        ...stale.map((file) => "Missing classified check test: " + file),
      ].join("\n"),
    );
  return { concurrent, exclusive, memory, native, nativeDarwin, host };
}

export function classifiedTintTestSuites(files = checkTestFiles()) {
  const { concurrent, memory } = classifiedCheckTests(files);
  const unitPool = new Set<string>([...concurrent, ...memory]);
  const memorySet = new Set<string>(memory);
  const seen = new Set<string>();
  const addChecked = (label: string, list: readonly string[]): string[] => {
    for (const file of list) {
      if (seen.has(file))
        throw Error(`Duplicate Tint suite test (${label}): ${file}`);
      if (!unitPool.has(file))
        throw Error(
          `Tint suite test (${label}) is not in concurrent/memory: ${file}`,
        );
      seen.add(file);
    }
    return [...list];
  };
  const tintStandard = addChecked(
    "tintStandard",
    tintSuitesManifest.tintStandard,
  );
  const tintHighHeap = addChecked(
    "tintHighHeap",
    tintSuitesManifest.tintHighHeap,
  );
  const tintOptimized = addChecked(
    "tintOptimized",
    tintSuitesManifest.tintOptimized,
  );
  const nodeOracleAll: string[] = [];
  for (const [category, list] of Object.entries(
    tintSuitesManifest.nodeOracles,
  )) {
    nodeOracleAll.push(...addChecked("nodeOracles." + category, list));
  }
  const missing = [...unitPool].filter((file) => !seen.has(file)).sort();
  if (missing.length > 0) {
    throw Error(
      missing
        .map((file) => "Unclassified Tint/Node suite test: " + file)
        .join("\n"),
    );
  }
  nodeOracleAll.sort();
  const nodeOraclesConcurrent = nodeOracleAll.filter(
    (file) => !memorySet.has(file),
  );
  const nodeOraclesMemory = nodeOracleAll.filter((file) => memorySet.has(file));
  return {
    tintStandard,
    tintHighHeap,
    tintOptimized,
    nodeOracles: nodeOracleAll,
    nodeOraclesConcurrent,
    nodeOraclesMemory,
  };
}

export function nativeTestConcurrency(value: string | undefined): string {
  const concurrency = value ?? "2";
  if (
    !/^[1-9][0-9]*$/.test(concurrency) ||
    !Number.isSafeInteger(Number(concurrency))
  ) {
    throw Error("TINT_GATE_NATIVE_CONCURRENCY must be a positive integer");
  }
  return concurrency;
}

export interface CheckTestShard {
  readonly index: number;
  readonly count: number;
}

/** Parses `INDEX/COUNT` (1-based), as in `--shard=2/3`. */
export function parseCheckTestShard(value: string): CheckTestShard {
  const match = /^([1-9][0-9]?)\/([1-9][0-9]?)$/.exec(value);
  const index = Number(match?.[1]),
    count = Number(match?.[2]);
  if (!match || index > count)
    throw Error("Expected a test shard INDEX/COUNT, got " + value);
  return { index, count };
}

/** Test files that share a single cached multi-case native binary via
 * `sharedFixtureImage`. Co-locating them in the same CI shard avoids
 * rebuilding the same full-realm image independently on every shard runner. */
const sharedFixtureGroups: readonly (readonly string[])[] = [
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

export interface NativeExecutionUnit {
  readonly files: readonly string[];
  readonly cost: number;
}

export interface NativeExecutionPlan {
  readonly heavyQueue: readonly NativeExecutionUnit[];
  readonly lightQueue: readonly NativeExecutionUnit[];
  readonly separateHeavyLane: boolean;
}

/** Threshold (seconds in test-costs.json) above which a native test unit is
 * treated as a high-RSS (>40 MB image / >2 GiB compiler) build on 7 GiB hosts. */
export const smallHostHeavyUnitCostSeconds = 475;

/** Groups test files into shared-fixture units (leader + cached followers)
 * ordered heaviest-first so shared images compile once without blocking another
 * worker on the image cache lock. */
export function groupNativeTestUnits(
  files: readonly string[],
  costs: Readonly<Record<string, number>> = shardCosts,
): NativeExecutionUnit[] {
  const known = files
    .map((file) => costs[file])
    .filter((cost) => cost !== undefined)
    .sort((a, b) => a - b);
  const fallback = known.length ? known[Math.floor(known.length / 2)]! : 1;
  const fileSet = new Set(files);
  const grouped = new Set<string>();
  const units: NativeExecutionUnit[] = [];
  for (const group of sharedFixtureGroups) {
    const present = group.filter((file) => fileSet.has(file));
    if (present.length > 1) {
      for (const file of present) grouped.add(file);
      const sorted = [...present].sort(
        (a, b) =>
          (costs[b] ?? fallback) - (costs[a] ?? fallback) || a.localeCompare(b),
      );
      const cost = sorted.reduce(
        (total, file) => total + (costs[file] ?? fallback),
        0,
      );
      units.push({ files: sorted, cost });
    }
  }
  for (const file of files) {
    if (grouped.has(file)) continue;
    units.push({ files: [file], cost: costs[file] ?? fallback });
  }
  units.sort(
    (a, b) => b.cost - a.cost || a.files[0]!.localeCompare(b.files[0]!),
  );
  return units;
}

/** Plans heaviest-first worker queues for native tests. On 7 GiB hosts
 * (`smallHost`, e.g. macOS CI with `memory-slots <= 2`), high-RSS builds run
 * strictly one-at-a-time in a dedicated heavy lane while lighter suites drain
 * concurrently in the remaining lane(s) to avoid swap thrashing. */
export function planNativeExecutionLanes(
  files: readonly string[],
  concurrency: number,
  smallHost: boolean,
  costs: Readonly<Record<string, number>> = shardCosts,
  heavyThresholdSeconds: number = smallHostHeavyUnitCostSeconds,
): NativeExecutionPlan {
  const units = groupNativeTestUnits(files, costs);
  if (!smallHost || concurrency < 2) {
    return {
      heavyQueue: [],
      lightQueue: units,
      separateHeavyLane: false,
    };
  }
  const heavyQueue: NativeExecutionUnit[] = [];
  const lightQueue: NativeExecutionUnit[] = [];
  for (const unit of units) {
    if (unit.cost >= heavyThresholdSeconds) heavyQueue.push(unit);
    else lightQueue.push(unit);
  }
  return {
    heavyQueue,
    lightQueue,
    separateHeavyLane: heavyQueue.length > 0,
  };
}

/**
 * Splits a group into `count` shards of similar measured cost: longest files
 * first, each to the currently lightest shard (ties to the lower shard). A
 * file without a recorded cost weighs the median recorded cost. Every file
 * lands in exactly one shard; each shard lists its heaviest files first so
 * they start before the light ones. Files belonging to a shared-image group
 * are scheduled together on one shard so the cached image builds once.
 */
export function shardCheckTests(
  files: readonly string[],
  shard: CheckTestShard,
  costs: Readonly<Record<string, number>> = shardCosts,
): string[] {
  const units = groupNativeTestUnits(files, costs);
  const loads = Array.from({ length: shard.count }, () => 0);
  const selected: string[] = [];
  for (const unit of units) {
    const lightest = loads.indexOf(Math.min(...loads));
    loads[lightest]! += unit.cost;
    if (lightest === shard.index - 1) selected.push(...unit.files);
  }
  return selected;
}

export function checkTestArguments(
  group: string | undefined,
  concurrency = process.env.TINT_GATE_NATIVE_CONCURRENCY,
  shard?: CheckTestShard,
): string[] {
  const tests = classifiedCheckTests();
  const tintSuites = classifiedTintTestSuites();
  const groups: Record<string, readonly string[]> = {
    ...tests,
    "native-darwin": tests.nativeDarwin,
    "node-oracles": tintSuites.nodeOracles,
    "node-oracles-concurrent": tintSuites.nodeOraclesConcurrent,
    "node-oracles-memory": tintSuites.nodeOraclesMemory,
  };
  if (group === undefined || !Object.hasOwn(groups, group))
    throw Error("Expected check test group: " + Object.keys(groups).join(", "));
  const all = groups[group]!;
  const files = shard === undefined ? all : shardCheckTests(all, shard);
  if (files.length === 0) throw Error("Empty check test group: " + group);
  const args = ["--test"];
  if (
    group === "native" ||
    group === "native-darwin" ||
    group === "exclusive"
  ) {
    args.push("--test-concurrency=" + nativeTestConcurrency(concurrency));
  }
  return [...args, ...files];
}

interface FileRunTiming {
  readonly file: string;
  readonly tests: number;
  readonly durationMs: number;
  readonly status: number;
}

function runOneNativeTestFile(
  file: string,
  preloadNativeWorker: boolean,
): Promise<FileRunTiming> {
  return new Promise((resolveRun, rejectRun) => {
    const args: string[] = [];
    if (preloadNativeWorker) {
      args.push(
        "--import=" + new URL("./gate/native-worker.ts", import.meta.url).href,
      );
    }
    args.push("--test", "--test-reporter=spec", file);
    const started = performance.now();
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", rejectRun);
    child.on("close", (code, signal) => {
      const durationMs = Math.round(performance.now() - started);
      const stdout = Buffer.concat(stdoutChunks);
      const stderr = Buffer.concat(stderrChunks);
      if (stdout.length > 0) process.stdout.write(stdout);
      if (stderr.length > 0) process.stderr.write(stderr);
      const text = stdout.toString("utf8");
      const testsMatch = /^ℹ tests (\d+)$/m.exec(text);
      const tests = testsMatch !== null ? Number(testsMatch[1]) : 1;
      const status = code === 0 && signal === null ? 0 : (code ?? 1);
      resolveRun({ file, tests, durationMs, status });
    });
  });
}

async function runNativeTestPool(
  files: readonly string[],
  concurrency: number,
  smallHost: boolean,
  preloadNativeWorker: boolean,
  timesPath: string | undefined,
): Promise<number> {
  const plan = planNativeExecutionLanes(files, concurrency, smallHost);
  const heavyQueue = [...plan.heavyQueue];
  const lightQueue = [...plan.lightQueue];
  const results: FileRunTiming[] = [];
  let exitCode = 0;

  const runUnit = async (unit: NativeExecutionUnit): Promise<void> => {
    for (const file of unit.files) {
      const result = await runOneNativeTestFile(file, preloadNativeWorker);
      results.push(result);
      if (result.status !== 0) exitCode = 1;
    }
  };

  if (plan.separateHeavyLane) {
    // Lane 0 serializes heavy (>40 MB) builds and helps drain light suites once
    // all heavy builds complete; remaining lane(s) drain light suites only so
    // two heavy builds never overlap in swap on 7 GiB hosts.
    const heavyLane = (async () => {
      while (heavyQueue.length > 0) {
        const unit = heavyQueue.shift();
        if (unit !== undefined) await runUnit(unit);
      }
      while (lightQueue.length > 0) {
        const unit = lightQueue.shift();
        if (unit !== undefined) await runUnit(unit);
      }
    })();
    const lightLaneCount = Math.min(
      Math.max(0, concurrency - 1),
      lightQueue.length,
    );
    const lightLanes = Array.from({ length: lightLaneCount }, () =>
      (async () => {
        while (lightQueue.length > 0) {
          const unit = lightQueue.shift();
          if (unit !== undefined) await runUnit(unit);
        }
      })(),
    );
    await Promise.all([heavyLane, ...lightLanes]);
  } else {
    const laneCount = Math.min(Math.max(1, concurrency), lightQueue.length);
    const lanes = Array.from({ length: laneCount }, () =>
      (async () => {
        while (lightQueue.length > 0) {
          const unit = lightQueue.shift();
          if (unit !== undefined) await runUnit(unit);
        }
      })(),
    );
    await Promise.all(lanes);
  }

  if (timesPath) {
    const sorted = [...results].sort((a, b) => a.file.localeCompare(b.file));
    writeFileSync(
      timesPath,
      sorted
        .map((row) => [row.file, row.tests, row.durationMs].join("\t") + "\n")
        .join(""),
    );
  }
  return exitCode;
}

if (import.meta.main) {
  const [group, ...options] = process.argv.slice(2);
  if (group === "native-concurrency") {
    console.log(
      nativeTestConcurrency(process.env.TINT_GATE_NATIVE_CONCURRENCY),
    );
  } else {
    let shard: CheckTestShard | undefined;
    for (const option of options) {
      if (option.startsWith("--shard=") && shard === undefined)
        shard = parseCheckTestShard(option.slice("--shard=".length));
      else throw Error("Unknown check test option: " + option);
    }
    const args = checkTestArguments(group, undefined, shard);
    const times = process.env.TINT_GATE_TEST_FILE_TIMES;
    if (
      group === "native" ||
      group === "native-darwin" ||
      group === "exclusive"
    ) {
      // `node --test` executes test files alphabetically, which can delay a
      // heavy file like node-vm-runtime until the tail of the shard. Dispatch
      // files heaviest-first via our own pool, separating heavy builds into a
      // single lane on 7 GiB hosts (`memory-slots <= 2`) to prevent swap thrash.
      const files = args.filter((arg) => !arg.startsWith("--"));
      const concurrency = Number(
        nativeTestConcurrency(process.env.TINT_GATE_NATIVE_CONCURRENCY),
      );
      const memorySlots = Number(process.env.TINT_GATE_MEMORY_SLOTS);
      const smallHost =
        totalmem() < 10 * 1024 * 1024 * 1024 ||
        (Number.isSafeInteger(memorySlots) && memorySlots <= 2);
      const preloadNativeWorker =
        (group === "native" || group === "native-darwin") &&
        Boolean(process.env.TINT_GATE_NATIVE_IMAGES);
      process.exitCode = await runNativeTestPool(
        files,
        concurrency,
        smallHost,
        preloadNativeWorker,
        times,
      );
    } else {
      // Per-file times balance CI shards; the spec output stays on stdout.
      if (times) {
        args.unshift(
          "--test-reporter=spec",
          "--test-reporter-destination=stdout",
          "--test-reporter=" +
            new URL("./gate/test-file-times.ts", import.meta.url).href,
          "--test-reporter-destination=" + times,
        );
      }
      const run = spawnSync(process.execPath, args, {
        stdio: "inherit",
      });
      if (run.error !== undefined) throw run.error;
      process.exitCode = run.status ?? 1;
    }
  }
}
