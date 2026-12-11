// Pre-compiles heavy, host-independent sharedFixtureImage suites into
// TINT_FIXTURE_CACHE_DIRECTORY without executing them. In CI, each target runs
// this natively via stage1 + tint-js-lower (using dedicated heavy/light lanes
// on 7 GiB hosts so two 2.5+ GiB builds never overlap in swap) so downstream
// native shards reuse every shared heavy image and execute 100% of native tests
// natively under LLDB. Single-file builds like m2p2-node-vm run in their own
// balanced native shard instead of blocking all shards serially here.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";
import {
  nativeTestConcurrency,
  parseCheckTestShard,
  type CheckTestShard,
} from "../check-test-files.ts";

export interface PrebuildTask {
  readonly name: string;
  readonly args: readonly string[];
  /** Relative compile cost used for balanced greedy shard partitioning. */
  readonly weight: number;
  /** Large 2.4+ GiB stage1 suite; serialized in its own dedicated heavy lane on
   * 7 GiB hosts so two heavy builds never overlap and thrash swap while lighter
   * suites drain concurrently in a second lane. */
  readonly heavyOnSmallHost?: boolean;
  /** Optional per-task environment overrides (e.g. TZ: "UTC" to match
   * downstream conformance runners' sharedFixtureImage hash). */
  readonly env?: Readonly<Record<string, string>>;
}

// Ordered heaviest-first so concurrent workers finish close together on 16 GiB hosts.
export const allPrebuildTasks: readonly PrebuildTask[] = [
  {
    name: "node-m3-suite",
    weight: 450,
    args: [
      "--input-type=module",
      "-e",
      'import { runNodeCoreSuiteCase } from "./tools/node-core-suite.ts"; runNodeCoreSuiteCase("m3p5-compression");',
    ],
    heavyOnSmallHost: true,
  },
  {
    name: "node-net-core-suite",
    weight: 400,
    args: [
      "--input-type=module",
      "-e",
      'import { runNodeNetSuiteCase } from "./tools/node-net-suite.ts"; runNodeNetSuiteCase("m4p2-http-mixed");',
    ],
    heavyOnSmallHost: true,
  },
  {
    name: "node-crypto-public",
    weight: 260,
    args: [
      "--input-type=module",
      "-e",
      'import { verifyCryptoPublicFixture } from "./tools/build-node-crypto-async-fixture.ts"; verifyCryptoPublicFixture();',
    ],
    heavyOnSmallHost: true,
  },
  {
    name: "general-realm-suite",
    weight: 220,
    args: ["--test", "tools/native-general-elements.test.ts"],
    heavyOnSmallHost: true,
  },
  {
    name: "node-crypto-conformance-suite",
    weight: 180,
    args: [
      "--input-type=module",
      "-e",
      'import { rmSync } from "node:fs"; import { dirname } from "node:path"; import { prepareCryptoConformanceFixture } from "./tools/node-crypto-native-conformance.ts"; const root = process.env.TINT_CI_NODE_SOURCE_ROOT; if (root) { const prepared = prepareCryptoConformanceFixture(root); if (prepared) rmSync(dirname(prepared.image), { recursive: true, force: true }); }',
    ],
    // Must match `.github/workflows/gate.yml`'s `TZ: UTC` on `Run pinned Node crypto cases`
    // so `sharedFixtureImage`'s `nativeTimeZonePath()` digest hits the prebuilt image.
    env: { TZ: "UTC" },
  },
  {
    name: "devtools-fixture",
    weight: 150,
    args: [
      "--input-type=module",
      "-e",
      'import { buildDevToolsFixture } from "./tools/devtools-fixture.ts"; buildDevToolsFixture();',
    ],
  },
  {
    name: "realm-array-projection-suite",
    weight: 100,
    args: ["--test", "tools/native-realm-array-projection.test.ts"],
  },
];

export interface PrebuildCliOptions {
  readonly filter: readonly string[];
  readonly shard?: CheckTestShard;
}

export function parsePrebuildArgs(
  argv: readonly string[],
  envShard?: string,
): PrebuildCliOptions {
  const filter: string[] = [];
  let shardText =
    envShard !== undefined && envShard.length > 0 ? envShard : undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--shard") {
      const value = argv[++i];
      if (value === undefined) {
        throw new Error("--shard requires an INDEX/COUNT value");
      }
      shardText = value;
    } else if (arg.startsWith("--shard=")) {
      shardText = arg.slice("--shard=".length);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown prebuild option: ${arg}`);
    } else {
      filter.push(arg);
    }
  }
  return {
    filter,
    ...(shardText === undefined
      ? {}
      : { shard: parseCheckTestShard(shardText) }),
  };
}

/** Partitions prebuild tasks across shards using longest-processing-time-first
 * bin packing so every task belongs to exactly one shard. */
export function selectPrebuildTasks(
  tasks: readonly PrebuildTask[],
  options: PrebuildCliOptions,
): PrebuildTask[] {
  const base =
    options.filter.length === 0
      ? [...tasks]
      : tasks.filter((task) => options.filter.includes(task.name));
  if (options.shard === undefined) return base;
  const ordered = [...base].sort(
    (a, b) =>
      b.weight - a.weight || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
  const loads = new Array<number>(options.shard.count).fill(0);
  const selected: PrebuildTask[] = [];
  for (const task of ordered) {
    let best = 0;
    for (let i = 1; i < loads.length; i++) {
      if (loads[i]! < loads[best]!) best = i;
    }
    loads[best] = loads[best]! + task.weight;
    if (best === options.shard.index - 1) {
      selected.push(task);
    }
  }
  return selected;
}

function runTask(task: PrebuildTask): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(process.execPath, task.args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        ...task.env,
        TINT_BUILD_ONLY: "defer-admission",
      },
    });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      output += chunk;
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      const elapsed = ((performance.now() - started) / 1000).toFixed(1);
      if (code === 0 && signal === null) {
        console.log(`prebuild ${task.name} ok ${elapsed}s`);
        resolve();
      } else {
        reject(
          new Error(
            `prebuild ${task.name} failed (code=${String(code)} signal=${String(signal)} ${elapsed}s):\n${output}`,
          ),
        );
      }
    });
  });
}

async function main(): Promise<void> {
  const options = parsePrebuildArgs(
    process.argv.slice(2),
    process.env.TINT_GATE_PREBUILD_SHARD,
  );
  const selected = selectPrebuildTasks(allPrebuildTasks, options);
  if (selected.length === 0) {
    if (options.filter.length > 0) {
      throw new Error(
        `No matching prebuild tasks for ${options.filter.join(", ")} (available: ${allPrebuildTasks.map((task) => task.name).join(", ")})`,
      );
    }
    console.log(
      `prebuild shard ${String(options.shard?.index)}/${String(options.shard?.count)} has 0 tasks (no-op)`,
    );
    return;
  }
  if (options.shard !== undefined) {
    console.log(
      `prebuild shard ${String(options.shard.index)}/${String(options.shard.count)}: ${selected.map((task) => task.name).join(", ")}`,
    );
  }
  // On 7 GiB hosts (e.g. macOS arm64 CI), each heavy stage1 suite peaks at
  // 2.4-2.8 GiB RSS. Running two heavy builds concurrently exceeds physical RAM
  // and thrashes swap (1.8-2.2x slowdown per suite). Run heavy stage1 builds
  // strictly one-at-a-time in a dedicated heavy lane while lighter suites
  // (0.5-1.8 GiB) drain sequentially in a parallel light lane (combined RSS
  // <= 4.5 GiB, zero swap).
  const smallHost = totalmem() < 10 * 1024 * 1024 * 1024;
  const cacheDir = process.env.TINT_FIXTURE_CACHE_DIRECTORY;
  const usedLog =
    options.filter.length === 0 && cacheDir
      ? join(cacheDir, ".used-images.log")
      : undefined;
  if (usedLog) {
    rmSync(usedLog, { force: true });
    process.env.TINT_FIXTURE_CACHE_USED_LOG = usedLog;
  }
  const configuredConcurrency = Number(
    nativeTestConcurrency(process.env.TINT_GATE_NATIVE_CONCURRENCY),
  );
  if (smallHost) {
    const heavy = selected
      .filter((task) => task.heavyOnSmallHost === true)
      // Run lighter heavy suites (general-realm-suite, node-crypto-public,
      // node-net-core-suite) while the light lane drains, saving the highest-RSS
      // build (node-m3-suite) for last when it has the 7 GiB host to itself.
      .reverse();
    const light = selected.filter((task) => task.heavyOnSmallHost !== true);
    let failure: unknown;
    const runLane = async (tasks: readonly PrebuildTask[]): Promise<void> => {
      for (const task of tasks) {
        if (failure !== undefined) return;
        try {
          await runTask(task);
        } catch (error) {
          failure ??= error;
          return;
        }
      }
    };
    if (configuredConcurrency >= 2 && heavy.length > 0 && light.length > 0) {
      await Promise.all([runLane(heavy), runLane(light)]);
    } else {
      await runLane([...heavy, ...light]);
    }
    if (failure !== undefined) throw failure;
  } else {
    const concurrency = Math.min(configuredConcurrency, selected.length);
    let nextIndex = 0;
    let failure: unknown;
    const worker = async (): Promise<void> => {
      while (failure === undefined) {
        const index = nextIndex++;
        if (index >= selected.length) return;
        try {
          await runTask(selected[index]!);
        } catch (error) {
          failure ??= error;
          return;
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (failure !== undefined) throw failure;
  }
  if (usedLog && cacheDir && existsSync(usedLog)) {
    const used = new Set(
      readFileSync(usedLog, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    );
    rmSync(usedLog, { force: true });
    let pruned = 0;
    for (const entry of readdirSync(cacheDir, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        entry.name.startsWith("image-") &&
        !used.has(entry.name)
      ) {
        rmSync(join(cacheDir, entry.name), { recursive: true, force: true });
        pruned++;
      }
    }
    if (pruned > 0) {
      console.log(
        `prebuild pruned ${pruned} stale cached suite image(s); kept ${used.size}`,
      );
    }
  }
}

if (import.meta.main) {
  await main();
}
