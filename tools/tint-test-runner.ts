import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { platform, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";

interface RunnerOptions {
  readonly stage1: string;
  readonly jsLower: string | undefined;
  readonly runtimeRoot: string;
  readonly runtimeCacheDir: string | undefined;
  readonly workDir: string | undefined;
  readonly concurrency: number;
  readonly compileConcurrency: number;
  readonly maxBundleFiles: number;
  readonly bundleMode: "per-package" | "pack";
  readonly managedBytes: number;
  readonly allocationCapacity: number;
  readonly rootCapacity: number;
  readonly stackBytes: number;
  readonly optimization: "none" | "basic" | "compact";
  readonly workers: number;
  readonly testNamePatterns: readonly string[];
  readonly timesFile: string | undefined;
  readonly jsonReport: string | undefined;
  readonly keepWorkDir: boolean;
  readonly compileEachOnError: boolean;
  readonly measureRss: boolean;
  readonly quiet: boolean;
  readonly timeoutMs: number;
  readonly packages: readonly string[];
  readonly allPackages: boolean;
  readonly excludes: ReadonlySet<string>;
  readonly files: readonly string[];
}

interface BundleSpec {
  readonly name: string;
  readonly group: string;
  readonly files: readonly string[];
  readonly entryPath: string;
  readonly binaryPath: string;
}

interface FileRunResult {
  readonly file: string;
  readonly group: string;
  readonly bundle: string;
  readonly ok: boolean;
  readonly status: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly tests: number;
  readonly suites: number;
  readonly pass: number;
  readonly fail: number;
  readonly skipped: number;
  readonly todo: number;
  readonly compileError?: string | undefined;
  readonly output?: string | undefined;
}

interface BatchCompileResult {
  readonly ok: boolean;
  readonly durationMs: number;
  readonly peakRssBytes: number | undefined;
  readonly stderr: string;
}

function isNodeRuntime(): boolean {
  const proc = process as unknown as {
    readonly versions?: { readonly node?: unknown; readonly tint?: unknown };
  };
  return (
    typeof proc.versions?.tint !== "string" &&
    typeof proc.versions?.node === "string"
  );
}

function readEnv(name: string): string | undefined {
  const proc = process as unknown as {
    readonly env?: Record<string, string | undefined>;
  };
  return proc.env?.[name];
}

function parsePositiveInt(raw: string, flag: string): number {
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${flag} requires a positive integer, got: ${raw}`);
  }
  return parsed;
}

function loadExcludeList(filePath: string, target: Set<string>): void {
  const text = readFileSync(filePath, "utf8").trim();
  if (text.length === 0) return;
  if (text.startsWith("[")) {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed))
      throw new Error(`exclude file must be a JSON array: ${filePath}`);
    for (const item of parsed) {
      if (typeof item === "string" && item.length > 0) target.add(item);
    }
    return;
  }
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length > 0 && !trimmed.startsWith("#")) target.add(trimmed);
  }
}

function parseArgs(argv: readonly string[]): RunnerOptions {
  let stage1 = ".tint-bootstrap/stage1";
  let jsLower: string | undefined;
  let runtimeRoot = process.cwd();
  let runtimeCacheDir: string | undefined;
  let workDir: string | undefined;
  let concurrency = 4;
  let compileConcurrency = 1;
  let maxBundleFiles = 64;
  let bundleMode: "per-package" | "pack" = "per-package";
  let managedBytes = 2147483648;
  let allocationCapacity = 33554432;
  let rootCapacity = 262144;
  let stackBytes = 67108864;
  let optimization: "none" | "basic" | "compact" = "none";
  let workers = 0;
  const testNamePatterns: string[] = [];
  let timesFile = readEnv("TINT_GATE_TEST_FILE_TIMES");
  let jsonReport: string | undefined;
  let keepWorkDir = false;
  let compileEachOnError = false;
  let measureRss = false;
  let quiet = false;
  let timeoutMs = 120000;
  const packages: string[] = [];
  let allPackages = false;
  const excludes = new Set<string>();
  const files: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    const next = (): string => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`missing value for ${arg}`);
      return value;
    };
    if (arg === "--stage1") stage1 = next();
    else if (arg === "--js-lower") jsLower = next();
    else if (arg === "--runtime-root") runtimeRoot = next();
    else if (arg === "--runtime-cache-dir") runtimeCacheDir = next();
    else if (arg === "--work-dir") workDir = next();
    else if (arg === "--concurrency")
      concurrency = parsePositiveInt(next(), arg);
    else if (arg === "--max-bundle-files")
      maxBundleFiles = parsePositiveInt(next(), arg);
    else if (arg === "--bundle-mode") {
      const value = next();
      if (value !== "per-package" && value !== "pack") {
        throw new Error(`invalid --bundle-mode: ${value}`);
      }
      bundleMode = value;
    } else if (arg === "--files-from") {
      const listPath = next();
      const text = readFileSync(listPath, "utf8");
      for (const line of text.split("\n")) {
        const trimmed = line.trim();
        if (trimmed.length > 0 && !trimmed.startsWith("#")) files.push(trimmed);
      }
    } else if (arg === "--managed-bytes")
      managedBytes = parsePositiveInt(next(), arg);
    else if (arg === "--allocation-capacity")
      allocationCapacity = parsePositiveInt(next(), arg);
    else if (arg === "--root-capacity")
      rootCapacity = parsePositiveInt(next(), arg);
    else if (arg === "--stack-bytes")
      stackBytes = parsePositiveInt(next(), arg);
    else if (arg === "--optimization") {
      const value = next();
      if (value !== "none" && value !== "basic" && value !== "compact") {
        throw new Error(`invalid --optimization: ${value}`);
      }
      optimization = value;
    } else if (arg === "--workers") {
      const parsed = Number(next());
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 64) {
        throw new Error(`--workers requires an integer in 0..64`);
      }
      workers = parsed;
    } else if (arg === "--compile-concurrency") {
      compileConcurrency = parsePositiveInt(next(), arg);
    } else if (arg === "--test-name-pattern") testNamePatterns.push(next());
    else if (arg.startsWith("--test-name-pattern="))
      testNamePatterns.push(arg.slice("--test-name-pattern=".length));
    else if (arg === "--times-file") timesFile = next();
    else if (arg === "--json-report") jsonReport = next();
    else if (arg === "--keep-work-dir") keepWorkDir = true;
    else if (arg === "--compile-each-on-error") compileEachOnError = true;
    else if (arg === "--measure-rss") measureRss = true;
    else if (arg === "--quiet") quiet = true;
    else if (arg === "--timeout-ms") timeoutMs = parsePositiveInt(next(), arg);
    else if (arg === "--package") packages.push(next());
    else if (arg === "--all-packages") allPackages = true;
    else if (arg === "--exclude") excludes.add(next());
    else if (arg === "--exclude-file") loadExcludeList(next(), excludes);
    else if (arg.startsWith("--")) throw new Error(`unknown option: ${arg}`);
    else files.push(arg);
  }

  return {
    stage1: resolve(stage1),
    jsLower: jsLower === undefined ? undefined : resolve(jsLower),
    runtimeRoot: resolve(runtimeRoot),
    runtimeCacheDir:
      runtimeCacheDir === undefined ? undefined : resolve(runtimeCacheDir),
    workDir: workDir === undefined ? undefined : resolve(workDir),
    concurrency,
    compileConcurrency,
    maxBundleFiles,
    bundleMode,
    managedBytes,
    allocationCapacity,
    rootCapacity,
    stackBytes,
    optimization,
    workers,
    testNamePatterns,
    timesFile,
    jsonReport,
    keepWorkDir,
    compileEachOnError,
    measureRss,
    quiet,
    timeoutMs,
    packages,
    allPackages,
    excludes,
    files,
  };
}

function listPackageTestFiles(root: string, pkgName: string): string[] {
  const testDir = join(root, "packages", pkgName, "test");
  if (!existsSync(testDir)) return [];
  const entries = readdirSync(testDir);
  const found: string[] = [];
  for (const name of entries) {
    if (name !== undefined && name.endsWith(".test.ts")) {
      found.push(`packages/${pkgName}/test/${name}`);
    }
  }
  found.sort();
  return found;
}

function listAllPackages(root: string): string[] {
  const pkgsDir = join(root, "packages");
  const entries = readdirSync(pkgsDir);
  const found: string[] = [];
  for (const name of entries) {
    if (
      name !== undefined &&
      existsSync(join(pkgsDir, name, "package.json")) &&
      existsSync(join(pkgsDir, name, "test"))
    ) {
      found.push(name);
    }
  }
  found.sort();
  return found;
}

function resolveSelectedFiles(options: RunnerOptions): string[] {
  const seen = new Set<string>();
  const selected: string[] = [];
  function add(rel: string): void {
    const normalized = rel.startsWith("./") ? rel.slice(2) : rel;
    if (options.excludes.has(normalized) || seen.has(normalized)) return;
    seen.add(normalized);
    selected.push(normalized);
  }

  const pkgNames = options.allPackages
    ? listAllPackages(options.runtimeRoot)
    : options.packages;
  for (const pkg of pkgNames) {
    for (const file of listPackageTestFiles(options.runtimeRoot, pkg)) {
      add(file);
    }
  }
  for (const file of options.files) {
    const abs = resolve(file);
    const rel = relative(options.runtimeRoot, abs);
    add(rel);
  }
  return selected;
}

function groupNameForFile(relFile: string): string {
  if (relFile.startsWith("packages/")) {
    const slash = relFile.indexOf("/", "packages/".length);
    if (slash > 0) return relFile.slice("packages/".length, slash);
  }
  if (relFile.startsWith("tools/")) return "tools";
  return "misc";
}

function buildDispatcherSource(
  runtimeRoot: string,
  files: readonly string[],
): string {
  const branches: string[] = [];
  for (const file of files) {
    const absPath = resolve(runtimeRoot, file);
    branches.push(
      `  case ${JSON.stringify(file)}:\n    await import(${JSON.stringify(absPath)});\n    break;`,
    );
  }
  return `import process, { argv } from "node:process";
switch (argv[1]) {
${branches.join("\n")}
  default:
    console.error("unknown test file: " + String(argv[1]));
    process.exitCode = 99;
    break;
}
`;
}

function createBundles(
  files: readonly string[],
  workDir: string,
  runtimeRoot: string,
  maxBundleFiles: number,
  bundleMode: "per-package" | "pack",
): BundleSpec[] {
  if (bundleMode === "pack") {
    const sorted = [...files].sort();
    const totalChunks = Math.ceil(sorted.length / maxBundleFiles);
    const bundles: BundleSpec[] = [];
    for (let chunk = 0; chunk < totalChunks; chunk++) {
      const slice = sorted.slice(
        chunk * maxBundleFiles,
        (chunk + 1) * maxBundleFiles,
      );
      const name = totalChunks === 1 ? "pack" : `pack-${String(chunk + 1)}`;
      const entryPath = join(workDir, `${name}.entry.ts`);
      const binaryPath = join(workDir, `${name}.bin`);
      writeFileSync(entryPath, buildDispatcherSource(runtimeRoot, slice));
      bundles.push({
        name,
        group: "pack",
        files: slice,
        entryPath,
        binaryPath,
      });
    }
    return bundles;
  }
  const byGroup = new Map<string, string[]>();
  for (const file of files) {
    const group = groupNameForFile(file);
    let list = byGroup.get(group);
    if (list === undefined) {
      list = [];
      byGroup.set(group, list);
    }
    list.push(file);
  }
  const groups = [...byGroup.keys()].sort();
  const bundles: BundleSpec[] = [];
  for (const group of groups) {
    const groupFiles = byGroup.get(group) ?? [];
    const totalChunks = Math.ceil(groupFiles.length / maxBundleFiles);
    for (let chunk = 0; chunk < totalChunks; chunk++) {
      const slice = groupFiles.slice(
        chunk * maxBundleFiles,
        (chunk + 1) * maxBundleFiles,
      );
      const name = totalChunks === 1 ? group : `${group}-${String(chunk + 1)}`;
      const entryPath = join(workDir, `${name}.entry.ts`);
      const binaryPath = join(workDir, `${name}.bin`);
      writeFileSync(entryPath, buildDispatcherSource(runtimeRoot, slice));
      bundles.push({
        name,
        group,
        files: slice,
        entryPath,
        binaryPath,
      });
    }
  }
  return bundles;
}

function parsePeakRssBytes(stderr: string): number | undefined {
  // macOS `/usr/bin/time -l`: `<bytes>  maximum resident set size`
  const macMatch = /(\d+)\s+maximum resident set size/.exec(stderr);
  if (macMatch !== null && macMatch[1] !== undefined) {
    return Number(macMatch[1]);
  }
  // GNU `/usr/bin/time -v`: `Maximum resident set size (kbytes): <kb>`
  const linuxMatch = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(
    stderr,
  );
  if (linuxMatch !== null && linuxMatch[1] !== undefined) {
    return Number(linuxMatch[1]) * 1024;
  }
  return undefined;
}

function compileBatchAsync(
  bundles: readonly BundleSpec[],
  options: RunnerOptions,
  batchPath: string,
): Promise<BatchCompileResult> {
  const builds = bundles.map((bundle) => ({
    entry: bundle.entryPath,
    output: bundle.binaryPath,
    managedBytes: options.managedBytes,
    allocationCapacity: options.allocationCapacity,
    rootCapacity: options.rootCapacity,
    stackBytes: options.stackBytes,
    optimization: options.optimization,
    nodeEventLoop: true,
  }));
  writeFileSync(
    batchPath,
    JSON.stringify({ runtimeRoot: options.runtimeRoot, builds }, null, 2),
  );
  const stageArgs: string[] = ["--batch", batchPath];
  if (options.jsLower !== undefined) {
    stageArgs.push("--js-lower", options.jsLower);
  }
  if (options.runtimeCacheDir !== undefined) {
    mkdirSync(options.runtimeCacheDir, { recursive: true });
    stageArgs.push("--runtime-cache-dir", options.runtimeCacheDir);
  }
  if (options.workers > 0) {
    stageArgs.push("--workers", String(options.workers));
  }
  const spillDir = batchPath + ".spill";
  mkdirSync(spillDir, { recursive: true });
  stageArgs.push("--spill-dir", spillDir);

  let command = options.stage1;
  let args = stageArgs;
  if (options.measureRss) {
    if (platform() === "darwin") {
      command = "/usr/bin/time";
      args = ["-l", options.stage1, ...stageArgs];
    } else {
      command = "/usr/bin/time";
      args = ["-v", options.stage1, ...stageArgs];
    }
  }

  const started = Date.now();
  return new Promise((resolveResult) => {
    const child = spawn(command, args, {
      cwd: options.runtimeRoot,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stderrChunks: string[] = [];
    child.stderr?.on("data", (chunk: unknown) => {
      stderrChunks.push(String(chunk));
    });
    child.stdout?.on("data", () => {
      // Drain stdout so the compiler never blocks on pipe backpressure.
    });
    child.on("close", (code: number | null, signal: string | null) => {
      const durationMs = Date.now() - started;
      const stderr = stderrChunks.join("");
      const peakRssBytes = options.measureRss
        ? parsePeakRssBytes(stderr)
        : undefined;
      resolveResult({
        ok: code === 0 && signal === null,
        durationMs,
        peakRssBytes,
        stderr,
      });
    });
  });
}

function compileBatch(
  bundles: readonly BundleSpec[],
  options: RunnerOptions,
  batchPath: string,
): BatchCompileResult {
  const builds = bundles.map((bundle) => ({
    entry: bundle.entryPath,
    output: bundle.binaryPath,
    managedBytes: options.managedBytes,
    allocationCapacity: options.allocationCapacity,
    rootCapacity: options.rootCapacity,
    stackBytes: options.stackBytes,
    optimization: options.optimization,
    nodeEventLoop: true,
  }));
  writeFileSync(
    batchPath,
    JSON.stringify({ runtimeRoot: options.runtimeRoot, builds }, null, 2),
  );
  const stageArgs: string[] = ["--batch", batchPath];
  if (options.jsLower !== undefined) {
    stageArgs.push("--js-lower", options.jsLower);
  }
  if (options.runtimeCacheDir !== undefined) {
    mkdirSync(options.runtimeCacheDir, { recursive: true });
    stageArgs.push("--runtime-cache-dir", options.runtimeCacheDir);
  }
  if (options.workers > 0) {
    stageArgs.push("--workers", String(options.workers));
  }
  const spillDir = batchPath + ".spill";
  mkdirSync(spillDir, { recursive: true });
  stageArgs.push("--spill-dir", spillDir);

  let command = options.stage1;
  let args = stageArgs;
  if (options.measureRss) {
    if (platform() === "darwin") {
      command = "/usr/bin/time";
      args = ["-l", options.stage1, ...stageArgs];
    } else {
      command = "/usr/bin/time";
      args = ["-v", options.stage1, ...stageArgs];
    }
  }

  const started = Date.now();
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const durationMs = Date.now() - started;
  const stderr = typeof result.stderr === "string" ? result.stderr : "";
  const peakRssBytes = options.measureRss
    ? parsePeakRssBytes(stderr)
    : undefined;
  return {
    ok: result.status === 0 && result.signal === null,
    durationMs,
    peakRssBytes,
    stderr,
  };
}

function parseTapSummary(stdout: string): {
  readonly tests: number;
  readonly suites: number;
  readonly pass: number;
  readonly fail: number;
  readonly skipped: number;
  readonly todo: number;
} {
  let tests = 0;
  let suites = 0;
  let pass = 0;
  let fail = 0;
  let skipped = 0;
  let todo = 0;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("# tests ")) tests = Number(line.slice(8)) || tests;
    else if (line.startsWith("# suites "))
      suites = Number(line.slice(9)) || suites;
    else if (line.startsWith("# pass ")) pass = Number(line.slice(7)) || pass;
    else if (line.startsWith("# fail ")) fail = Number(line.slice(7)) || fail;
    else if (line.startsWith("# skipped "))
      skipped = Number(line.slice(10)) || skipped;
    else if (line.startsWith("# todo ")) todo = Number(line.slice(7)) || todo;
  }
  return { tests, suites, pass, fail, skipped, todo };
}

function runOneTestFile(
  binaryPath: string,
  file: string,
  group: string,
  bundle: string,
  options: RunnerOptions,
): Promise<FileRunResult> {
  return new Promise((resolveResult) => {
    const args: string[] = [file];
    for (const pattern of options.testNamePatterns) {
      args.push("--test-name-pattern=" + pattern);
    }
    const started = Date.now();
    const child = spawn(binaryPath, args, {
      cwd: options.runtimeRoot,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs);

    child.stdout?.on("data", (chunk: unknown) => {
      stdoutChunks.push(String(chunk));
    });
    child.stderr?.on("data", (chunk: unknown) => {
      stderrChunks.push(String(chunk));
    });
    child.on("error", (error: unknown) => {
      clearTimeout(timer);
      const durationMs = Date.now() - started;
      resolveResult({
        file,
        group,
        bundle,
        ok: false,
        status: null,
        signal: null,
        timedOut,
        durationMs,
        tests: 0,
        suites: 0,
        pass: 0,
        fail: 1,
        skipped: 0,
        todo: 0,
        output: String(error),
      });
    });
    child.on("close", (status: number | null, signal: string | null) => {
      clearTimeout(timer);
      const durationMs = Date.now() - started;
      const stdout = stdoutChunks.join("");
      const stderr = stderrChunks.join("");
      const summary = parseTapSummary(stdout);
      const ok =
        !timedOut && status === 0 && signal === null && summary.fail === 0;
      const failCount = ok ? 0 : Math.max(1, summary.fail);
      resolveResult({
        file,
        group,
        bundle,
        ok,
        status,
        signal,
        timedOut,
        durationMs,
        tests: summary.tests > 0 ? summary.tests : ok ? 1 : failCount,
        suites: summary.suites,
        pass: summary.pass,
        fail: failCount,
        skipped: summary.skipped,
        todo: summary.todo,
        output: ok
          ? undefined
          : (stdout + (stderr.length > 0 ? "\n" + stderr : "")).trim(),
      });
    });
  });
}

async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let cursor = 0;
  const laneCount = Math.min(Math.max(1, concurrency), items.length);
  const lanes: Promise<void>[] = [];
  for (let lane = 0; lane < laneCount; lane++) {
    lanes.push(
      (async () => {
        while (true) {
          const index = cursor++;
          if (index >= items.length) break;
          const item = items[index];
          if (item !== undefined) results[index] = await worker(item);
        }
      })(),
    );
  }
  await Promise.all(lanes);
  return results;
}

function summarizeCompileError(stderr: string): string {
  const lines = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith("sources") &&
        !line.startsWith("parse") &&
        !line.startsWith("batch [") &&
        !line.startsWith("wrote ") &&
        !line.startsWith("general fallback for ") &&
        !/^\d+\.\d+\s+real\b/.test(line) &&
        !/maximum resident set size/.test(line),
    );
  return lines.slice(-5).join(" | ") || "compile failed";
}

async function main(): Promise<void> {
  const argv = process.argv.slice(isNodeRuntime() ? 2 : 1);
  const options = parseArgs(argv);
  const files = resolveSelectedFiles(options);
  if (files.length === 0) {
    console.error("tint-test-runner: no test files selected");
    process.exitCode = 1;
    return;
  }

  const ownedWorkDir = options.workDir === undefined;
  const workDir =
    options.workDir ?? mkdtempSync(join(tmpdir(), "tint-test-runner-"));
  mkdirSync(workDir, { recursive: true });

  const totalStart = Date.now();
  const bundles = createBundles(
    files,
    workDir,
    options.runtimeRoot,
    options.maxBundleFiles,
    options.bundleMode,
  );
  const batchPath = join(workDir, "batch.json");
  let compileDurationMs = 0;
  let peakRssBytes: number | undefined;
  const runnableTasks: {
    readonly binaryPath: string;
    readonly file: string;
    readonly group: string;
    readonly bundle: string;
  }[] = [];
  const compileFailures: FileRunResult[] = [];

  try {
    let batchCompile: BatchCompileResult;
    if (options.compileConcurrency > 1 && bundles.length > 1) {
      const compileStart = Date.now();
      const perBundle = await runPool(
        bundles,
        options.compileConcurrency,
        async (bundle) => {
          const singleBatchPath = join(workDir, `${bundle.name}.batch.json`);
          const res = await compileBatchAsync(
            [bundle],
            options,
            singleBatchPath,
          );
          if (!res.ok && !options.quiet) {
            console.error(
              `tint-test-runner: bundle ${bundle.name} failed in ${res.durationMs}ms: ${summarizeCompileError(res.stderr)}`,
            );
          }
          return { bundle, res };
        },
      );
      const durationMs = Date.now() - compileStart;
      let allOk = true;
      const failedStderrs: string[] = [];
      let maxRss: number | undefined;
      for (const item of perBundle) {
        if (item === undefined) continue;
        if (
          item.res.peakRssBytes !== undefined &&
          (maxRss === undefined || item.res.peakRssBytes > maxRss)
        ) {
          maxRss = item.res.peakRssBytes;
        }
        if (!item.res.ok) {
          allOk = false;
          failedStderrs.push(
            `--- ${item.bundle.name} (${item.res.durationMs}ms) ---\n${item.res.stderr}`,
          );
        }
      }
      batchCompile = {
        ok: allOk,
        durationMs,
        peakRssBytes: maxRss,
        stderr: failedStderrs.join("\n"),
      };
    } else {
      batchCompile = compileBatch(bundles, options, batchPath);
    }
    compileDurationMs += batchCompile.durationMs;
    peakRssBytes = batchCompile.peakRssBytes;

    if (batchCompile.ok) {
      for (const bundle of bundles) {
        for (const file of bundle.files) {
          runnableTasks.push({
            binaryPath: bundle.binaryPath,
            file,
            group: bundle.group,
            bundle: bundle.name,
          });
        }
      }
    } else if (!options.compileEachOnError) {
      console.error(
        `tint-test-runner: batch compile failed in ${batchCompile.durationMs}ms:\n${batchCompile.stderr}`,
      );
      process.exitCode = 1;
      return;
    } else {
      // Retry each bundle individually, and split any failing bundle into
      // single-file builds so every compilable test still runs.
      for (let b = 0; b < bundles.length; b++) {
        const bundle = bundles[b];
        if (bundle === undefined) continue;
        if (existsSync(bundle.binaryPath)) {
          for (const file of bundle.files) {
            runnableTasks.push({
              binaryPath: bundle.binaryPath,
              file,
              group: bundle.group,
              bundle: bundle.name,
            });
          }
          continue;
        }
        const retryBatch = join(workDir, `retry-bundle-${b}.json`);
        const retry = compileBatch([bundle], options, retryBatch);
        compileDurationMs += retry.durationMs;
        if (
          retry.peakRssBytes !== undefined &&
          (peakRssBytes === undefined || retry.peakRssBytes > peakRssBytes)
        ) {
          peakRssBytes = retry.peakRssBytes;
        }
        if (retry.ok) {
          for (const file of bundle.files) {
            runnableTasks.push({
              binaryPath: bundle.binaryPath,
              file,
              group: bundle.group,
              bundle: bundle.name,
            });
          }
          continue;
        }
        for (let f = 0; f < bundle.files.length; f++) {
          const file = bundle.files[f];
          if (file === undefined) continue;
          const singleEntry = join(workDir, `single-${b}-${f}.entry.ts`);
          const singleBin = join(workDir, `single-${b}-${f}.bin`);
          writeFileSync(
            singleEntry,
            buildDispatcherSource(options.runtimeRoot, [file]),
          );
          const singleBundle: BundleSpec = {
            name: `${bundle.name}-f${f}`,
            group: bundle.group,
            files: [file],
            entryPath: singleEntry,
            binaryPath: singleBin,
          };
          const singleCompile = compileBatch(
            [singleBundle],
            options,
            join(workDir, `single-${b}-${f}.batch.json`),
          );
          compileDurationMs += singleCompile.durationMs;
          if (
            singleCompile.peakRssBytes !== undefined &&
            (peakRssBytes === undefined ||
              singleCompile.peakRssBytes > peakRssBytes)
          ) {
            peakRssBytes = singleCompile.peakRssBytes;
          }
          if (singleCompile.ok) {
            runnableTasks.push({
              binaryPath: singleBin,
              file,
              group: bundle.group,
              bundle: singleBundle.name,
            });
          } else {
            compileFailures.push({
              file,
              group: bundle.group,
              bundle: singleBundle.name,
              ok: false,
              status: null,
              signal: null,
              timedOut: false,
              durationMs: 0,
              tests: 0,
              suites: 0,
              pass: 0,
              fail: 1,
              skipped: 0,
              todo: 0,
              compileError: summarizeCompileError(singleCompile.stderr),
            });
          }
        }
      }
    }

    const execStart = Date.now();
    const runResults = await runPool(
      runnableTasks,
      options.concurrency,
      (task) =>
        runOneTestFile(
          task.binaryPath,
          task.file,
          task.group,
          task.bundle,
          options,
        ),
    );
    const execDurationMs = Date.now() - execStart;
    const allResults = [...runResults, ...compileFailures].sort((a, b) =>
      a.file < b.file ? -1 : a.file > b.file ? 1 : 0,
    );

    let totalTests = 0;
    let totalSuites = 0;
    let totalPass = 0;
    let totalFail = 0;
    let totalSkipped = 0;
    let totalTodo = 0;
    let filesPassed = 0;
    let filesFailed = 0;

    for (const res of allResults) {
      totalTests += res.tests;
      totalSuites += res.suites;
      totalPass += res.pass;
      totalFail += res.fail;
      totalSkipped += res.skipped;
      totalTodo += res.todo;
      if (res.ok) {
        filesPassed++;
        if (!options.quiet) {
          console.log(`✔ ${res.file} (${res.pass} pass, ${res.durationMs}ms)`);
        }
      } else {
        filesFailed++;
        const reason =
          res.compileError !== undefined
            ? `compile error: ${res.compileError}`
            : res.timedOut
              ? `timed out after ${options.timeoutMs}ms`
              : `exit=${String(res.status)} signal=${String(res.signal)}`;
        console.log(`✖ ${res.file} (${reason}, ${res.durationMs}ms)`);
        if (
          res.output !== undefined &&
          res.output.length > 0 &&
          !options.quiet
        ) {
          const lines = res.output.split("\n").slice(-20);
          for (const line of lines) console.log("  " + line);
        }
      }
    }

    const totalDurationMs = Date.now() - totalStart;
    if (options.timesFile !== undefined && options.timesFile.length > 0) {
      mkdirSync(dirname(resolve(options.timesFile)), { recursive: true });
      const rows = allResults.map(
        (res) => `${res.file}\t${res.tests}\t${res.durationMs}\n`,
      );
      writeFileSync(options.timesFile, rows.join(""));
    }

    if (options.jsonReport !== undefined && options.jsonReport.length > 0) {
      mkdirSync(dirname(resolve(options.jsonReport)), { recursive: true });
      writeFileSync(
        options.jsonReport,
        JSON.stringify(
          {
            filesTotal: allResults.length,
            filesPassed,
            filesFailed,
            bundlesCount: bundles.length,
            compileDurationMs,
            execDurationMs,
            totalDurationMs,
            peakRssBytes: peakRssBytes ?? null,
            totals: {
              tests: totalTests,
              suites: totalSuites,
              pass: totalPass,
              fail: totalFail,
              skipped: totalSkipped,
              todo: totalTodo,
            },
            results: allResults,
          },
          null,
          2,
        ) + "\n",
      );
    }

    console.log(
      `# tint-test-runner: files ${filesPassed}/${allResults.length} passed, bundles=${bundles.length}, compile=${compileDurationMs}ms, exec=${execDurationMs}ms` +
        (peakRssBytes === undefined
          ? ""
          : `, peakRss=${Math.round(peakRssBytes / (1024 * 1024))}MiB`),
    );
    console.log(`ℹ tests ${totalTests}`);
    console.log(`ℹ suites ${totalSuites}`);
    console.log(`ℹ pass ${totalPass}`);
    console.log(`ℹ fail ${totalFail}`);
    console.log(`ℹ cancelled 0`);
    console.log(`ℹ skipped ${totalSkipped}`);
    console.log(`ℹ todo ${totalTodo}`);
    console.log(`ℹ duration_ms ${totalDurationMs}`);

    if (filesFailed > 0 || totalFail > 0) {
      process.exitCode = 1;
    }
  } finally {
    if (ownedWorkDir && !options.keepWorkDir) {
      rmSync(workDir, { recursive: true, force: true });
    }
  }
}

void main();
