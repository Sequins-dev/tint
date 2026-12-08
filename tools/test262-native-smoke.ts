// Single-stage Test262 smoke compiled natively by stage1 (--spec, zero Node
// compilation) and executed directly (zero LLDB). Runs unchanged Test262 files
// and harnesses across strict + sloppy Scripts, runtime-negative TDZ errors,
// and parse-negative SyntaxErrors (never evaluated).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { projectBuildRequest } from "@tint/compiler/cli";
import { expandForeignInputs } from "@tint/compiler/native";
import { nativeTargetNamed } from "@tint/platform/target";
import { encodeModule } from "@tint/typescript/syntax";
import type { SourceModule } from "@tint/typescript/modules/model";
import { nativeFixtureTarget } from "./native-host-target.ts";
import { test262Source } from "./test262-checkout.ts";
import {
  executionPlan,
  judgeExecution,
  type ExecutionOutcome,
  type ExecutionPlan,
} from "./test262-execution.ts";
import {
  loadNativeModule,
  nativeBatchConfiguration,
  nativeBatchImageRequest,
  nativeExitOutcome,
  nativeTestResources,
  nativeVariantRoute,
  prepareConfiguredBatch,
  prepareNativeScripts,
  test262ScriptHost,
  type NativeTestCase,
} from "./test262-native.ts";
import { nativeSyntaxBatchModules } from "./test262-native-syntax.ts";
import {
  syntaxVariants,
  testMetadata,
  type SyntaxVariant,
  type TestMetadata,
} from "./test262.ts";
import { workspaceSources } from "./workspace-sources.ts";

/** Curated unchanged Test262 files exercising strict + sloppy Scripts,
 * expressions, closures + default params, try/catch/throw, runtime-negative
 * ReferenceError (TDZ), and parse-negative SyntaxError (never evaluated). */
export const test262SmokeFiles: readonly string[] = [
  "language/expressions/addition/S11.6.1_A2.1_T1.js",
  "language/expressions/arrow-function/dflt-params-ref-prior.js",
  "language/statements/throw/S12.13_A1.js",
  "language/statements/const/global-use-before-initialization-in-prior-statement.js",
  "language/statements/let/syntax/identifier-let-disallowed-as-boundname.js",
];

function usage(): never {
  throw Error(
    "Usage: node tools/test262-native-smoke.ts [<test262-checkout>] [--stage1 PATH] [--target TARGET] [--runtime-cache-dir DIR] [--build-only DIR | --run-only DIR]",
  );
}

const args = process.argv.slice(2);
let checkoutDir: string | undefined;
let stage1Path = process.env.TINT_NATIVE_COMPILER;
let targetName: string | undefined;
let runtimeCacheDir = process.env.TINT_FIXTURE_CACHE_DIRECTORY;
let buildOnlyDir: string | undefined;
let runOnlyDir: string | undefined;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--stage1") {
    stage1Path = args[++i];
    if (!stage1Path) usage();
  } else if (arg === "--target") {
    targetName = args[++i];
    if (!targetName) usage();
  } else if (arg === "--runtime-cache-dir") {
    runtimeCacheDir = args[++i];
    if (!runtimeCacheDir) usage();
  } else if (arg === "--build-only") {
    buildOnlyDir = args[++i];
    if (!buildOnlyDir) usage();
  } else if (arg === "--run-only") {
    runOnlyDir = args[++i];
    if (!runOnlyDir) usage();
  } else if (arg?.startsWith("--")) {
    usage();
  } else if (checkoutDir === undefined) {
    checkoutDir = arg;
  } else {
    usage();
  }
}

if (buildOnlyDir !== undefined && runOnlyDir !== undefined) usage();
if (runOnlyDir === undefined && (!checkoutDir || !stage1Path)) usage();
const resolvedCheckout =
  checkoutDir === undefined ? undefined : resolve(checkoutDir);
const resolvedStage1 =
  stage1Path === undefined ? undefined : resolve(stage1Path);
const maybeTarget =
  targetName !== undefined
    ? nativeTargetNamed(targetName)
    : nativeFixtureTarget();
if (maybeTarget === undefined)
  throw Error("unknown target: " + String(targetName));
const target = maybeTarget;

const harnessRoot =
  resolvedCheckout === undefined ? "" : resolve(resolvedCheckout, "harness");
const repoRoot = resolve(".");
const scratch = mkdtempSync(join(tmpdir(), "tint-test262-stage1-smoke-"));

interface SmokeCaseRecord {
  readonly file: string;
  readonly variant: SyntaxVariant;
  readonly metadata: TestMetadata;
  readonly plan: ExecutionPlan;
}

interface SmokeBundleManifest {
  readonly version: 1;
  readonly target: string;
  readonly execCompileMs: number;
  readonly syntaxCompileMs: number;
  readonly executionCases: readonly {
    readonly file: string;
    readonly variant: SyntaxVariant;
    readonly metadata: TestMetadata;
  }[];
  readonly syntaxCases: readonly {
    readonly file: string;
    readonly variant: SyntaxVariant;
    readonly metadata: TestMetadata;
  }[];
}

function serializeSpecModules(
  modules: readonly SourceModule[],
  prefix: string,
): {
  readonly id: string;
  readonly astFile: string;
  readonly dependencies: readonly [string, string][];
}[] {
  return modules.map((mod, index) => {
    const astFile = `${prefix}-${index}.ast`;
    writeFileSync(join(scratch, astFile), encodeModule(mod.module));
    return {
      id: mod.id,
      astFile,
      dependencies: [...mod.dependencies.entries()],
    };
  });
}

function compileWithStage1Async(
  specPath: string,
  outputPath: string,
): Promise<number> {
  const started = performance.now();
  const cliArgs = [
    "--spec",
    specPath,
    outputPath,
    "--target",
    target.name,
    "--runtime-root",
    repoRoot,
  ];
  if (runtimeCacheDir !== undefined && runtimeCacheDir.length > 0) {
    mkdirSync(runtimeCacheDir, { recursive: true });
    cliArgs.push("--runtime-cache-dir", runtimeCacheDir);
  }
  return new Promise<number>((resolveCompile, rejectCompile) => {
    const child = spawn(resolvedStage1!, cliArgs, {
      env: { ...process.env, TZ: "UTC" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 600000);
    child.stdout?.on("data", (chunk: unknown) => {
      stdoutChunks.push(String(chunk));
    });
    child.stderr?.on("data", (chunk: unknown) => {
      stderrChunks.push(String(chunk));
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      rejectCompile(
        Error(`stage1 launch failed (${resolvedStage1}): ${error.message}`),
      );
    });
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        rejectCompile(
          Error(
            `stage1 compile timed out after 600000ms:\n${stdoutChunks.join("")}${stderrChunks.join("")}`,
          ),
        );
        return;
      }
      if (status !== 0) {
        rejectCompile(
          Error(
            `stage1 compile failed (status=${String(status)} signal=${String(signal)}):\n${stdoutChunks.join("")}${stderrChunks.join("")}`,
          ),
        );
        return;
      }
      resolveCompile(Math.round(performance.now() - started));
    });
  });
}

function runNativeCaseDirectly(
  binary: string,
  index: number,
): ExecutionOutcome {
  const run = spawnSync(binary, [String(index)], {
    env: { ...process.env, TZ: "UTC" },
    encoding: "utf8",
    timeout: 30000,
    killSignal: "SIGKILL",
  });
  if (run.error !== undefined) {
    const code = (run.error as NodeJS.ErrnoException).code;
    if (code === "ETIMEDOUT") return { kind: "timeout" };
    return { kind: "crash", detail: run.error.message };
  }
  if (run.signal !== null) {
    return { kind: "crash", detail: "signal " + run.signal };
  }
  if (run.status === null) {
    return { kind: "crash", detail: "no exit status" };
  }
  return nativeExitOutcome(run.status);
}

try {
  if (runOnlyDir !== undefined) {
    const bundleDir = resolve(runOnlyDir);
    const manifestPath = join(bundleDir, "smoke-manifest.json");
    assert.ok(
      existsSync(manifestPath),
      `Missing Test262 smoke manifest: ${manifestPath}`,
    );
    const manifest = JSON.parse(
      readFileSync(manifestPath, "utf8"),
    ) as SmokeBundleManifest;
    assert.equal(manifest.version, 1);
    assert.equal(
      manifest.target,
      target.name,
      `Test262 smoke bundle target mismatch: bundle=${manifest.target} expected=${target.name}`,
    );
    const execBinary = join(bundleDir, "smoke-exec");
    const syntaxBinary = join(bundleDir, "smoke-syntax");
    if (manifest.executionCases.length > 0) {
      assert.ok(existsSync(execBinary), `Missing smoke binary: ${execBinary}`);
      chmodSync(execBinary, 0o755);
    }
    if (manifest.syntaxCases.length > 0) {
      assert.ok(
        existsSync(syntaxBinary),
        `Missing smoke binary: ${syntaxBinary}`,
      );
      chmodSync(syntaxBinary, 0o755);
    }
    const results: {
      readonly file: string;
      readonly variant: SyntaxVariant;
      readonly kind: "execution" | "syntax";
      readonly passed: boolean;
      readonly outcome: ExecutionOutcome;
    }[] = [];
    const runStarted = performance.now();
    for (let i = 0; i < manifest.executionCases.length; i++) {
      const entry = manifest.executionCases[i]!;
      const outcome = runNativeCaseDirectly(execBinary, i);
      const verdict = judgeExecution(entry.metadata, outcome);
      results.push({
        file: entry.file,
        variant: entry.variant,
        kind: "execution",
        passed: verdict === "pass",
        outcome,
      });
    }
    for (let i = 0; i < manifest.syntaxCases.length; i++) {
      const entry = manifest.syntaxCases[i]!;
      const outcome = runNativeCaseDirectly(syntaxBinary, i);
      const verdict = judgeExecution(entry.metadata, outcome);
      results.push({
        file: entry.file,
        variant: entry.variant,
        kind: "syntax",
        passed: verdict === "pass",
        outcome,
      });
    }
    const runMs = Math.round(performance.now() - runStarted);
    const passed = results.filter((r) => r.passed).length;
    const total = results.length;
    const report = {
      compiler: "stage1",
      target: target.name,
      totals: { passed, failed: total - passed, total },
      timingsMs: {
        execCompileMs: manifest.execCompileMs,
        syntaxCompileMs: manifest.syntaxCompileMs,
        runMs,
      },
      cases: results,
    };
    console.log(JSON.stringify(report, null, 2));
    assert.equal(total, 10, `expected 10 smoke variants, got ${total}`);
    assert.equal(passed, total, `Test262 smoke failures: ${total - passed}`);
  } else {
    const executionCases: {
      readonly record: SmokeCaseRecord;
      readonly prepared: NativeTestCase;
    }[] = [];
    const syntaxCases: SmokeCaseRecord[] = [];
    const harnessCache = new Map<string, string>();
    const loadHarness = (name: string): string => {
      let text = harnessCache.get(name);
      if (text === undefined) {
        text = test262Source(resolve(harnessRoot, name)).source;
        harnessCache.set(name, text);
      }
      return text;
    };

    for (const rel of test262SmokeFiles) {
      const fullPath = resolve(resolvedCheckout!, "test", rel);
      const { source } = test262Source(fullPath);
      const metadata = testMetadata(source);
      for (const variant of syntaxVariants(metadata)) {
        const plan = executionPlan(source, variant, metadata);
        const route = nativeVariantRoute(metadata, variant, false);
        const record: SmokeCaseRecord = { file: rel, variant, metadata, plan };
        if (route === "syntax") {
          syntaxCases.push(record);
        } else {
          const harness = plan.harness.map((name) => ({
            filename: name,
            source: loadHarness(name),
          }));
          const prepared = prepareNativeScripts(
            plan,
            variant,
            harness,
            test262ScriptHost,
          );
          if (!prepared.ok) {
            throw Error(
              `Failed to prepare Test262 script ${rel} (${variant}): ${JSON.stringify(prepared.outcome)}`,
            );
          }
          executionCases.push({
            record,
            prepared: { scripts: prepared.modules, asynchronous: false },
          });
        }
      }
    }

    const snapshot = workspaceSources();
    const results: {
      readonly file: string;
      readonly variant: SyntaxVariant;
      readonly kind: "execution" | "syntax";
      readonly passed: boolean;
      readonly outcome: ExecutionOutcome;
    }[] = [];
    let execCompileMs = 0;
    let syntaxCompileMs = 0;
    let runMs = 0;

    let execBinary: string | undefined;
    let execSpecPath: string | undefined;
    if (executionCases.length > 0) {
      const config = nativeBatchConfiguration(snapshot, false, false);
      const batchInputs = prepareConfiguredBatch(
        executionCases.map((entry) => entry.prepared),
        false,
        config,
      );
      const batchModules = batchInputs.map(loadNativeModule);
      const baseRequest = nativeBatchImageRequest(
        snapshot,
        false,
        undefined,
        config,
      )(batchInputs);

      const foreign = expandForeignInputs(snapshot.inputs, target.c);
      if (!foreign.ok)
        throw Error("expandForeignInputs failed: " + foreign.error);
      const presetBase = projectBuildRequest(
        [],
        () => {},
        foreign.value.libraries,
      );
      const presetForeignKeys = new Set(
        (presetBase.foreignBindings ?? []).map(
          (binding) => binding.module + "\0" + binding.name,
        ),
      );
      const hostBindings = (baseRequest.hostBindings ?? []).filter(
        (binding) =>
          !presetForeignKeys.has(binding.module + "\0" + binding.name),
      );

      execSpecPath = join(scratch, "smoke-exec.spec.json");
      execBinary = join(scratch, "smoke-exec");
      const execSpec = {
        preset: "program",
        runtimeRoot: repoRoot,
        target: target.name,
        entry: "test262-host",
        start: "run",
        identifier: "tint-test262-smoke-exec",
        requireTyped: true,
        general: null,
        allowJit: baseRequest.allowJit === true,
        trustedExecutableCode: baseRequest.trustedExecutableCode === true,
        runtimeEntry: "initializeGenerationalRuntime",
        denseReferenceLists: false,
        maxSpecializations: nativeTestResources.maxSpecializations,
        managedBytes: nativeTestResources.managedBytes,
        allocationCapacity: nativeTestResources.allocationCapacity,
        rootCapacity: nativeTestResources.rootCapacity,
        stackBytes: nativeTestResources.stackBytes,
        runtimes: baseRequest.runtimes,
        hostBindings,
        recordBindings: baseRequest.recordBindings ?? [],
        weakBindings: [],
        extraModules: serializeSpecModules(batchModules, "exec"),
      };
      writeFileSync(execSpecPath, JSON.stringify(execSpec));
    }

    let syntaxBinary: string | undefined;
    let syntaxSpecPath: string | undefined;
    if (syntaxCases.length > 0) {
      const syntaxModules = nativeSyntaxBatchModules(
        syntaxCases.map((entry) => entry.plan),
      );
      syntaxSpecPath = join(scratch, "smoke-syntax.spec.json");
      syntaxBinary = join(scratch, "smoke-syntax");
      const syntaxSpec = {
        preset: "program",
        runtimeRoot: repoRoot,
        target: target.name,
        entry: "test262-syntax-host",
        start: "run",
        identifier: "tint-test262-smoke-syntax",
        requireTyped: true,
        general: null,
        managedBytes: 16777216,
        allocationCapacity: 262144,
        extraModules: serializeSpecModules(syntaxModules, "syntax"),
      };
      writeFileSync(syntaxSpecPath, JSON.stringify(syntaxSpec));
    }

    [execCompileMs, syntaxCompileMs] = await Promise.all([
      execSpecPath !== undefined && execBinary !== undefined
        ? compileWithStage1Async(execSpecPath, execBinary)
        : Promise.resolve(0),
      syntaxSpecPath !== undefined && syntaxBinary !== undefined
        ? compileWithStage1Async(syntaxSpecPath, syntaxBinary)
        : Promise.resolve(0),
    ]);

    if (buildOnlyDir !== undefined) {
      const outDir = resolve(buildOnlyDir);
      mkdirSync(outDir, { recursive: true });
      if (execBinary !== undefined) {
        copyFileSync(execBinary, join(outDir, "smoke-exec"));
        chmodSync(join(outDir, "smoke-exec"), 0o755);
      }
      if (syntaxBinary !== undefined) {
        copyFileSync(syntaxBinary, join(outDir, "smoke-syntax"));
        chmodSync(join(outDir, "smoke-syntax"), 0o755);
      }
      const manifest: SmokeBundleManifest = {
        version: 1,
        target: target.name,
        execCompileMs,
        syntaxCompileMs,
        executionCases: executionCases.map(({ record }) => ({
          file: record.file,
          variant: record.variant,
          metadata: record.metadata,
        })),
        syntaxCases: syntaxCases.map((record) => ({
          file: record.file,
          variant: record.variant,
          metadata: record.metadata,
        })),
      };
      writeFileSync(
        join(outDir, "smoke-manifest.json"),
        JSON.stringify(manifest, null, 2) + "\n",
      );
      console.log(
        JSON.stringify(
          {
            compiler: "stage1",
            mode: "build-only",
            target: target.name,
            outDir,
            totals: {
              execution: manifest.executionCases.length,
              syntax: manifest.syntaxCases.length,
            },
            timingsMs: { execCompileMs, syntaxCompileMs },
          },
          null,
          2,
        ),
      );
    } else {
      if (executionCases.length > 0 && execBinary !== undefined) {
        const runStarted = performance.now();
        for (let i = 0; i < executionCases.length; i++) {
          const entry = executionCases[i]!;
          const outcome = runNativeCaseDirectly(execBinary, i);
          const verdict = judgeExecution(entry.record.metadata, outcome);
          results.push({
            file: entry.record.file,
            variant: entry.record.variant,
            kind: "execution",
            passed: verdict === "pass",
            outcome,
          });
        }
        runMs += Math.round(performance.now() - runStarted);
      }

      if (syntaxCases.length > 0 && syntaxBinary !== undefined) {
        const runStarted = performance.now();
        for (let i = 0; i < syntaxCases.length; i++) {
          const entry = syntaxCases[i]!;
          const outcome = runNativeCaseDirectly(syntaxBinary, i);
          const verdict = judgeExecution(entry.metadata, outcome);
          results.push({
            file: entry.file,
            variant: entry.variant,
            kind: "syntax",
            passed: verdict === "pass",
            outcome,
          });
        }
        runMs += Math.round(performance.now() - runStarted);
      }

      const passed = results.filter((r) => r.passed).length;
      const total = results.length;
      const report = {
        compiler: "stage1",
        target: target.name,
        totals: { passed, failed: total - passed, total },
        timingsMs: { execCompileMs, syntaxCompileMs, runMs },
        cases: results,
      };
      console.log(JSON.stringify(report, null, 2));
      assert.equal(total, 10, `expected 10 smoke variants, got ${total}`);
      assert.equal(passed, total, `Test262 smoke failures: ${total - passed}`);
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
