// Pre-compiles heavy, host-independent sharedFixtureImage suites into
// TINT_FIXTURE_CACHE_DIRECTORY without executing them. In CI, each target runs
// this natively via stage1 + tint-js-lower (with m2p2-node-vm serialized on
// 7 GiB hosts to avoid swap) so downstream native shards reuse every heavy
// image and execute 100% of native tests natively under LLDB.
import { spawn } from "node:child_process";
import { totalmem } from "node:os";
import { nativeTestConcurrency } from "../check-test-files.ts";

interface PrebuildTask {
  readonly name: string;
  readonly args: readonly string[];
  /** Needs exclusive host memory on 7 GiB runners (e.g. Node-compiled m2p2-node-vm). */
  readonly exclusiveOnSmallHost?: boolean;
}

// Ordered heaviest-first so concurrent workers finish close together.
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
  },
  {
    name: "node-net-core-suite",
    args: [
      "--input-type=module",
      "-e",
      'import { runNodeNetSuiteCase } from "./tools/node-net-suite.ts"; runNodeNetSuiteCase("m4p2-http-mixed");',
    ],
  },
  {
    name: "node-crypto-public",
    args: [
      "--input-type=module",
      "-e",
      'import { verifyCryptoPublicFixture } from "./tools/build-node-crypto-async-fixture.ts"; verifyCryptoPublicFixture();',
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
  const smallHost = totalmem() < 10 * 1024 * 1024 * 1024;
  const exclusive = smallHost
    ? selected.filter((task) => task.exclusiveOnSmallHost === true)
    : [];
  const concurrent = smallHost
    ? selected.filter((task) => task.exclusiveOnSmallHost !== true)
    : selected;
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
          await runTask(concurrent[index]!);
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
}

await main();
