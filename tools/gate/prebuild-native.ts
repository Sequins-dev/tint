// Pre-compiles heavy, host-independent sharedFixtureImage suites into
// TINT_FIXTURE_CACHE_DIRECTORY without executing them. In CI, each target runs
// this natively via stage1 + tint-js-lower (using dedicated heavy/light lanes
// and serialized m2p2-node-vm on 7 GiB hosts so two 2.5-3.2 GiB builds never
// overlap in swap) so downstream native shards reuse every heavy image and
// execute 100% of native tests natively under LLDB.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";
import { nativeTestConcurrency } from "../check-test-files.ts";

interface PrebuildTask {
  readonly name: string;
  readonly args: readonly string[];
  /** Needs exclusive host memory on 7 GiB runners (e.g. m2p2-node-vm). */
  readonly exclusiveOnSmallHost?: boolean;
  /** Large 2.5+ GiB stage1 suite; serialized in its own dedicated heavy lane on
   * 7 GiB hosts so two heavy builds never overlap and thrash swap while lighter
   * suites drain concurrently in a second lane. */
  readonly heavyOnSmallHost?: boolean;
}

// Ordered heaviest-first so concurrent workers finish close together on 16 GiB hosts.
const allTasks: readonly PrebuildTask[] = [
  {
    name: "m2p2-node-vm",
    args: ["--test", "tools/node-vm-runtime.test.ts"],
    exclusiveOnSmallHost: true,
  },
  {
    name: "node-m3-suite",
    args: [
      "--input-type=module",
      "-e",
      'import { runNodeCoreSuiteCase } from "./tools/node-core-suite.ts"; runNodeCoreSuiteCase("m3p5-compression");',
    ],
    heavyOnSmallHost: true,
  },
  {
    name: "node-net-core-suite",
    args: [
      "--input-type=module",
      "-e",
      'import { runNodeNetSuiteCase } from "./tools/node-net-suite.ts"; runNodeNetSuiteCase("m4p2-http-mixed");',
    ],
    heavyOnSmallHost: true,
  },
  {
    name: "node-crypto-public",
    args: [
      "--input-type=module",
      "-e",
      'import { verifyCryptoPublicFixture } from "./tools/build-node-crypto-async-fixture.ts"; verifyCryptoPublicFixture();',
    ],
    heavyOnSmallHost: true,
  },
  {
    name: "node-crypto-conformance-suite",
    args: [
      "--input-type=module",
      "-e",
      'import { rmSync } from "node:fs"; import { dirname } from "node:path"; import { prepareCryptoConformanceFixture } from "./tools/node-crypto-native-conformance.ts"; const root = process.env.TINT_CI_NODE_SOURCE_ROOT; if (root) { const prepared = prepareCryptoConformanceFixture(root); if (prepared) rmSync(dirname(prepared.image), { recursive: true, force: true }); }',
    ],
  },
  {
    name: "general-realm-suite",
    args: ["--test", "tools/native-general-elements.test.ts"],
  },
  {
    name: "realm-array-projection-suite",
    args: ["--test", "tools/native-realm-array-projection.test.ts"],
  },
  {
    name: "devtools-fixture",
    args: [
      "--input-type=module",
      "-e",
      'import { buildDevToolsFixture } from "./tools/devtools-fixture.ts"; buildDevToolsFixture();',
    ],
  },
];

function runTask(task: PrebuildTask): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(process.execPath, task.args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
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
  const filter = process.argv.slice(2);
  const selected =
    filter.length === 0
      ? [...allTasks]
      : allTasks.filter((task) => filter.includes(task.name));
  if (selected.length === 0) {
    throw new Error(
      `No matching prebuild tasks for ${filter.join(", ")} (available: ${allTasks.map((task) => task.name).join(", ")})`,
    );
  }
  // On 7 GiB hosts (e.g. macOS arm64 CI), each heavy stage1 suite peaks at
  // 2.5-2.7 GiB RSS and m2p2-node-vm peaks at ~3.2 GiB. Running two heavy
  // builds concurrently exceeds physical RAM and thrashes swap (1.8-2.2x
  // slowdown per suite), while serializing all 8 tasks exceeds the 45m budget.
  // Run heavy stage1 builds strictly one-at-a-time in a dedicated heavy lane
  // while lighter suites (0.5-1.8 GiB) drain sequentially in a parallel light
  // lane (combined RSS <= 4.5 GiB, zero swap), then run exclusive tasks alone.
  const smallHost = totalmem() < 10 * 1024 * 1024 * 1024;
  const cacheDir = process.env.TINT_FIXTURE_CACHE_DIRECTORY;
  const usedLog =
    filter.length === 0 && cacheDir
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
    const exclusive = selected.filter(
      (task) => task.exclusiveOnSmallHost === true,
    );
    const heavy = selected
      .filter(
        (task) =>
          task.exclusiveOnSmallHost !== true && task.heavyOnSmallHost === true,
      )
      // Run lighter heavy suites (node-crypto-public, node-net-core-suite)
      // while the light lane drains, saving the highest-RSS build
      // (node-m3-suite) for last when it has the 7 GiB host to itself.
      .reverse();
    const light = selected
      .filter(
        (task) =>
          task.exclusiveOnSmallHost !== true && task.heavyOnSmallHost !== true,
      )
      // Drain the smallest suites first so general-realm-suite runs alongside
      // node-net-core-suite rather than overlapping node-m3-suite.
      .sort((a, b) =>
        a.name === "general-realm-suite"
          ? 1
          : b.name === "general-realm-suite"
            ? -1
            : 0,
      );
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
    for (const task of exclusive) {
      await runTask(task);
    }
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

await main();
