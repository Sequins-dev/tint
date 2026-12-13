import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { runCompilerCliWithHost } from "@tint/compiler/cli";
import { createCliGeneralLowering } from "@tint/js-engine/cli";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { nativeFixtureBuildOnlyMode } from "./gate/native-fixture.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";
import { nativeArtifact, runNativeBatch } from "./native-target-runner.ts";
import { createNodeFileHost } from "./node-file-host.ts";

const buildOnly = process.env.TINT_BUILD_ONLY === "1";
process.env.TINT_BUILD_ONLY = nativeFixtureBuildOnlyMode();
const fixtureTarget = nativeFixtureTarget();

const evMinSource = `declare const console: { log(...values: unknown[]): void };
declare function queueMicrotask(callback: () => void): void;
declare function setTimeout(callback: () => void, ms: number): unknown;
export function run(): number {
  const order: string[] = [];
  Promise.resolve().then(() => order.push("then"));
  queueMicrotask(() => order.push("micro"));
  setTimeout(() => console.log("timeout:" + order.join(",")), 0);
  console.log("sync");
  return 42;
}
`;

function runNodeReference(source: string): {
  readonly stdout: string;
  readonly status: number;
} {
  const oracle = process.env.TINT_NODE_EVENT_LOOP_ORACLE ?? process.execPath;
  const script = stripTypeScriptTypes(source) + "\nprocess.exitCode = run();\n";
  const result = spawnSync(oracle, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 10000,
  });
  assert.ifError(result.error);
  return {
    stdout: result.stdout,
    status: result.status ?? -1,
  };
}

function runBuiltBinary(
  path: string,
  targetName: "darwin-aarch64" | "linux-aarch64" | "linux-x86_64",
): {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
} {
  const manifestPath = path + ".manifest.json";
  const artifact = nativeArtifact(
    targetName,
    path,
    existsSync(manifestPath) ? manifestPath : undefined,
  );
  const [result] = runNativeBatch([{ artifact }]);
  assert.ok(result !== undefined, "missing native run result");
  if (result.kind === "execution-unavailable")
    throw Error("execution unavailable: " + result.reason);
  assert.equal(result.kind, "exited", JSON.stringify(result));
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

test("hosted fixture auto-detects event-loop globals on default options and matches Node output", () => {
  const nodeRef = runNodeReference(evMinSource);
  assert.equal(nodeRef.status, 42);
  assert.equal(nodeRef.stdout, "sync\ntimeout:then,micro\n");

  const image = prepareHostedFixture(
    evMinSource,
    "ev-min-autodetect",
    [],
    [],
    [],
    [],
    {
      managedBytes: 67108864,
      allocationCapacity: 1048576,
      optimization: "none",
    },
  );
  try {
    if (buildOnly) return;
    const run = runBuiltBinary(image, fixtureTarget.name);
    assert.equal(run.status, nodeRef.status, run.stderr);
    assert.equal(run.stdout, nodeRef.stdout, run.stderr);
  } finally {
    rmSync(dirname(image), { recursive: true, force: true });
  }
});

test("hosted fixture with nodeEventLoop: false fails at build time naming the event-loop global", () => {
  for (const [source, expectedName] of [
    [
      `export function run() { setTimeout(() => {}, 0); return 42; }\n`,
      "setTimeout",
    ],
    [evMinSource, "queueMicrotask"],
    [`export function run() { return typeof fetch; }\n`, "fetch"],
    [
      `export function run() { return typeof ReadableStream; }\n`,
      "ReadableStream",
    ],
    [`export function run() { return performance.now(); }\n`, "performance"],
  ] as const) {
    assert.throws(
      () =>
        prepareHostedFixture(source, "ev-optout-fail", [], [], [], [], {
          nodeEventLoop: false,
          managedBytes: 67108864,
          allocationCapacity: 1048576,
        }),
      new RegExp(`event-loop global '${expectedName}'.*nodeEventLoop: false`),
      `expected build-time diagnostic naming ${expectedName}`,
    );
  }
});

test("CLI entry build auto-detects event-loop globals without flags and --no-node-event-loop fails with a clear diagnostic", () => {
  const nodeRef = runNodeReference(evMinSource);
  assert.equal(nodeRef.status, 42);
  assert.equal(nodeRef.stdout, "sync\ntimeout:then,micro\n");

  const dir = mkdtempSync(join(tmpdir(), "tint-cli-ev-autodetect-"));
  try {
    const entryPath = join(dir, "ev-min.ts");
    const setTimeoutOnlyPath = join(dir, "set-timeout-only.ts");
    const timersImportPath = join(dir, "timers-import.ts");
    const outPath = join(dir, "ev-min");
    const optOutPath = join(dir, "ev-opt-out");
    writeFileSync(entryPath, evMinSource);
    writeFileSync(
      setTimeoutOnlyPath,
      `export function run(): number { setTimeout(() => {}, 0); return 42; }\n`,
    );
    writeFileSync(
      timersImportPath,
      `import { setTimeout as t } from "node:timers"; t(() => {}, 0);\n`,
    );

    const target = fixtureTarget;
    const host = createNodeFileHost();
    const nativeCompiler = process.env.TINT_NATIVE_COMPILER;
    const runtimeRoot =
      process.env.TINT_NATIVE_COMPILER_RUNTIME_ROOT ?? process.cwd();

    const invokeCli = (
      cliArgs: readonly string[],
    ): { readonly status: number; readonly output: string } => {
      if (nativeCompiler !== undefined && nativeCompiler.length > 0) {
        const fullArgs = [...cliArgs, "--target", target.name];
        const jsLower = process.env.TINT_JS_LOWER;
        if (jsLower !== undefined && jsLower.length > 0)
          fullArgs.push("--js-lower", jsLower);
        const cacheDir =
          process.env.TINT_FIXTURE_CACHE_DIRECTORY ??
          process.env.TINT_FIXTURE_CACHE_DIR;
        if (cacheDir !== undefined && cacheDir.length > 0)
          fullArgs.push("--runtime-cache-dir", cacheDir);
        const run = spawnSync(nativeCompiler, fullArgs, {
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
        });
        assert.ifError(run.error);
        return {
          status: run.status ?? -1,
          output: (run.stderr ?? "") + (run.stdout ?? ""),
        };
      }
      const messages: string[] = [];
      const status = runCompilerCliWithHost(cliArgs, {
        host,
        hostTarget: target,
        report: (msg) => messages.push(msg),
        createGeneral: createCliGeneralLowering,
        configureMemory: false,
      });
      return { status, output: messages.join("\n") };
    };

    // Explicit opt-out: bare setTimeout fails at build time naming setTimeout.
    const optOut = invokeCli([
      setTimeoutOnlyPath,
      optOutPath,
      "--start",
      "run",
      "--runtime-root",
      runtimeRoot,
      "--managed-bytes",
      "67108864",
      "--allocation-capacity",
      "1048576",
      "--no-node-event-loop",
    ]);
    assert.equal(optOut.status, 1, optOut.output);
    assert.equal(existsSync(optOutPath), false);
    assert.match(
      optOut.output,
      /event-loop global 'setTimeout'.*--no-node-event-loop/,
    );

    // Explicit opt-out: node:timers import fails at build time naming node:timers.
    const builtinOptOut = invokeCli([
      timersImportPath,
      optOutPath,
      "--runtime-root",
      runtimeRoot,
      "--no-node-event-loop",
    ]);
    assert.equal(builtinOptOut.status, 1, builtinOptOut.output);
    assert.match(
      builtinOptOut.output,
      /module 'node:timers' requires the Node event loop \(disabled by --no-node-event-loop\)/,
    );

    // Default CLI invocation (no --node-event-loop flag) builds and runs matching Node.
    const cli = invokeCli([
      entryPath,
      outPath,
      "--start",
      "run",
      "--runtime-root",
      runtimeRoot,
      "--managed-bytes",
      "67108864",
      "--allocation-capacity",
      "1048576",
      "--optimization",
      "none",
    ]);
    assert.equal(cli.status, 0, cli.output);
    assert.equal(existsSync(outPath), true);
    if (buildOnly) return;
    const run = runBuiltBinary(outPath, target.name);
    assert.equal(run.status, nodeRef.status, run.stderr);
    assert.equal(run.stdout, nodeRef.stdout, run.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
