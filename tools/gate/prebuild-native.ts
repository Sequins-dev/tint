// Pre-compiles heavy, host-independent sharedFixtureImage suites into
// TINT_FIXTURE_CACHE_DIRECTORY without executing them. In CI, each target runs
// this natively via stage1 + tint-js-lower (with m2p2-node-vm serialized on
// 7 GiB hosts to avoid swap) so downstream native shards reuse every heavy
// image and execute 100% of native tests natively under LLDB.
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
  /** Large 2+ GiB suite; interleaved with lighter suites on 7 GiB hosts to
   * avoid pairing two peak-RSS builds simultaneously. */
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

function runTask(
  task: PrebuildTask,
  extraEnv?: Readonly<Record<string, string>>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(process.execPath, task.args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        ...extraEnv,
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
  const smallHost = totalmem() < 10 * 1024 * 1024 * 1024;
  const exclusive = smallHost
    ? selected.filter((task) => task.exclusiveOnSmallHost === true)
    : [];
  const rawConcurrent = smallHost
    ? selected.filter((task) => task.exclusiveOnSmallHost !== true)
    : selected;
  // On 7 GiB hosts (e.g. macOS arm64 CI), interleave the 2+ GiB suites with
  // lighter suites so slot 1 runs a heavy suite while slot 2 drains lighter
  // ones instead of peaking two 2.4 GiB builds together into swap.
  const concurrent = smallHost
    ? (() => {
        const heavy = rawConcurrent.filter(
          (task) => task.heavyOnSmallHost === true,
        );
        const light = rawConcurrent.filter(
          (task) => task.heavyOnSmallHost !== true,
        );
        const firstHeavy = heavy.shift();
        return [...(firstHeavy ? [firstHeavy] : []), ...light, ...heavy];
      })()
    : rawConcurrent;
  // On arm64 small hosts, parallel worker emission (2 workers, 2048 MiB heap)
  // lowers peak RSS via GC + wire spilling while saturating the 3rd core on
  // concurrent suites. Keep exclusive m2p2-node-vm serial (its >128 dispatch
  // families fall back to serial placement).
  const smallHostArm64 = smallHost && process.arch === "arm64";
  const concurrentEnv: Readonly<Record<string, string>> | undefined =
    smallHostArm64 && process.env.TINT_NATIVE_COMPILER_WORKERS === undefined
      ? {
          TINT_NATIVE_COMPILER_WORKERS: "2",
          TINT_NATIVE_COMPILER_WORKER_HEAP_MB: "2048",
        }
      : undefined;
  const cacheDir = process.env.TINT_FIXTURE_CACHE_DIRECTORY;
  const usedLog =
    filter.length === 0 && cacheDir
      ? join(cacheDir, ".used-images.log")
      : undefined;
  if (usedLog) {
    rmSync(usedLog, { force: true });
    process.env.TINT_FIXTURE_CACHE_USED_LOG = usedLog;
  }
  if (concurrent.length > 0) {
    const concurrency = Math.min(
      Number(nativeTestConcurrency(process.env.TINT_GATE_NATIVE_CONCURRENCY)),
      concurrent.length,
    );
    let nextIndex = 0;
    let failure: unknown;
    const worker = async (): Promise<void> => {
      while (failure === undefined) {
        const index = nextIndex++;
        if (index >= concurrent.length) return;
        try {
          await runTask(concurrent[index]!, concurrentEnv);
        } catch (error) {
          failure ??= error;
          return;
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (failure !== undefined) throw failure;
  }
  for (const task of exclusive) {
    await runTask(task);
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
