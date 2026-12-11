import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { arch, platform, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";

interface ShardSpec {
  readonly index: number;
  readonly count: number;
}

interface RunnerOptions {
  readonly stage1: string;
  readonly jsLower: string | undefined;
  readonly target: string | undefined;
  readonly runtimeRoot: string;
  readonly runtimeCacheDir: string | undefined;
  readonly bundleCacheDir: string | undefined;
  readonly cacheKey: string | undefined;
  readonly workDir: string | undefined;
  readonly concurrency: number;
  readonly compileConcurrency: number;
  readonly maxBundleFiles: number;
  readonly bundleMode: "per-package" | "pack";
  readonly shard: ShardSpec | undefined;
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
  readonly compileOnly: boolean;
  readonly compileEachOnError: boolean;
  readonly measureRss: boolean;
  readonly quiet: boolean;
  readonly timeoutMs: number;
  readonly packages: readonly string[];
  readonly allPackages: boolean;
  readonly excludes: ReadonlySet<string>;
  readonly files: readonly string[];
  readonly manifestPath: string | undefined;
  readonly suiteName: string | undefined;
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
  readonly status: number | null;
  readonly signal: string | null;
  readonly durationMs: number;
  readonly peakRssBytes: number | undefined;
  readonly stderr: string;
}

const sha256K: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function sha256Hex(text: string): string {
  const encoded = new TextEncoder().encode(text);
  const bitLen = encoded.length * 8;
  const paddedLen = Math.ceil((encoded.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(encoded);
  buf[encoded.length] = 0x80;
  const hi = Math.floor(bitLen / 4294967296);
  const lo = bitLen >>> 0;
  buf[paddedLen - 8] = (hi >>> 24) & 0xff;
  buf[paddedLen - 7] = (hi >>> 16) & 0xff;
  buf[paddedLen - 6] = (hi >>> 8) & 0xff;
  buf[paddedLen - 5] = hi & 0xff;
  buf[paddedLen - 4] = (lo >>> 24) & 0xff;
  buf[paddedLen - 3] = (lo >>> 16) & 0xff;
  buf[paddedLen - 2] = (lo >>> 8) & 0xff;
  buf[paddedLen - 1] = lo & 0xff;
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Int32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const p = offset + i * 4;
      w[i] =
        (buf[p]! << 24) |
        (buf[p + 1]! << 16) |
        (buf[p + 2]! << 8) |
        buf[p + 3]! |
        0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^
        ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^
        (w[i - 15]! >>> 3);
      const s1 =
        ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^
        ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^
        (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + (sha256K[i] ?? 0) + w[i]!) | 0;
      const S0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }
    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }
  const words = [h0, h1, h2, h3, h4, h5, h6, h7];
  let out = "";
  for (const word of words) {
    out += (word >>> 0).toString(16).padStart(8, "0");
  }
  return out;
}

function parseShardSpec(raw: string): ShardSpec {
  const slash = raw.indexOf("/");
  if (slash <= 0 || slash === raw.length - 1) {
    throw new Error(`--shard requires INDEX/COUNT, got: ${raw}`);
  }
  const index = Number(raw.slice(0, slash));
  const count = Number(raw.slice(slash + 1));
  if (
    !Number.isSafeInteger(index) ||
    !Number.isSafeInteger(count) ||
    index < 1 ||
    count < 1 ||
    index > count
  ) {
    throw new Error(`--shard requires 1 <= INDEX <= COUNT, got: ${raw}`);
  }
  return { index, count };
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
  let target: string | undefined;
  let runtimeRoot = process.cwd();
  let runtimeCacheDir: string | undefined;
  let bundleCacheDir: string | undefined;
  let cacheKey: string | undefined;
  let workDir: string | undefined;
  let concurrency = 4;
  let compileConcurrency = 1;
  let maxBundleFiles = 128;
  let bundleMode: "per-package" | "pack" = "per-package";
  let shard: ShardSpec | undefined;
  let managedBytes = 68719475712;
  let allocationCapacity = 536870912;
  let rootCapacity = 262144;
  let stackBytes = 67108864;
  let optimization: "none" | "basic" | "compact" = "none";
  let workers = 0;
  const testNamePatterns: string[] = [];
  let timesFile = readEnv("TINT_GATE_TEST_FILE_TIMES");
  let jsonReport: string | undefined;
  let keepWorkDir = false;
  let compileOnly = false;
  let compileEachOnError = false;
  let measureRss = false;
  let quiet = false;
  let timeoutMs = 120000;
  const packages: string[] = [];
  let allPackages = false;
  const excludes = new Set<string>();
  const files: string[] = [];
  let manifestPath: string | undefined;
  let suiteName: string | undefined;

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
    else if (arg === "--target") target = next();
    else if (arg === "--runtime-root") runtimeRoot = next();
    else if (arg === "--runtime-cache-dir") runtimeCacheDir = next();
    else if (arg === "--bundle-cache-dir") bundleCacheDir = next();
    else if (arg === "--cache-key") cacheKey = next();
    else if (arg === "--work-dir") workDir = next();
    else if (arg === "--concurrency")
      concurrency = parsePositiveInt(next(), arg);
    else if (arg === "--max-bundle-files")
      maxBundleFiles = parsePositiveInt(next(), arg);
    else if (arg === "--shard") shard = parseShardSpec(next());
    else if (arg.startsWith("--shard="))
      shard = parseShardSpec(arg.slice("--shard=".length));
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
    else if (arg === "--compile-only") compileOnly = true;
    else if (arg === "--compile-each-on-error") compileEachOnError = true;
    else if (arg === "--measure-rss") measureRss = true;
    else if (arg === "--quiet") quiet = true;
    else if (arg === "--timeout-ms") timeoutMs = parsePositiveInt(next(), arg);
    else if (arg === "--package") packages.push(next());
    else if (arg === "--all-packages") allPackages = true;
    else if (arg === "--exclude") excludes.add(next());
    else if (arg === "--exclude-file") loadExcludeList(next(), excludes);
    else if (arg === "--manifest") manifestPath = next();
    else if (arg === "--suite") suiteName = next();
    else if (arg.startsWith("--")) throw new Error(`unknown option: ${arg}`);
    else files.push(arg);
  }

  return {
    stage1: resolve(stage1),
    jsLower: jsLower === undefined ? undefined : resolve(jsLower),
    target,
    runtimeRoot: resolve(runtimeRoot),
    runtimeCacheDir:
      runtimeCacheDir === undefined ? undefined : resolve(runtimeCacheDir),
    bundleCacheDir:
      bundleCacheDir === undefined ? undefined : resolve(bundleCacheDir),
    cacheKey,
    workDir: workDir === undefined ? undefined : resolve(workDir),
    concurrency,
    compileConcurrency,
    maxBundleFiles,
    bundleMode,
    shard,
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
    compileOnly,
    compileEachOnError,
    measureRss,
    quiet,
    timeoutMs,
    packages,
    allPackages,
    excludes,
    files,
    manifestPath:
      manifestPath === undefined ? undefined : resolve(manifestPath),
    suiteName,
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
  if (options.manifestPath !== undefined && options.suiteName !== undefined) {
    const manifest = JSON.parse(
      readFileSync(options.manifestPath, "utf8"),
    ) as Record<string, unknown>;
    const suite = manifest[options.suiteName];
    if (!Array.isArray(suite)) {
      throw new Error(
        `suite '${options.suiteName}' not found as array in ${options.manifestPath}`,
      );
    }
    for (const item of suite) {
      if (typeof item === "string" && item.length > 0) add(item);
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
  if (options.target !== undefined) {
    stageArgs.push("--target", options.target);
  }
  if (options.runtimeCacheDir !== undefined) {
    mkdirSync(options.runtimeCacheDir, { recursive: true });
    stageArgs.push("--runtime-cache-dir", options.runtimeCacheDir);
  }
  if (options.workers > 0) {
    stageArgs.push(
      "--workers",
      String(options.workers),
      "--worker-heap-mb",
      "2048",
    );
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
        status: code,
        signal,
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
  if (options.target !== undefined) {
    stageArgs.push("--target", options.target);
  }
  if (options.runtimeCacheDir !== undefined) {
    mkdirSync(options.runtimeCacheDir, { recursive: true });
    stageArgs.push("--runtime-cache-dir", options.runtimeCacheDir);
  }
  if (options.workers > 0) {
    stageArgs.push(
      "--workers",
      String(options.workers),
      "--worker-heap-mb",
      "2048",
    );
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
    status: result.status,
    signal: result.signal,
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

function summarizeCompileError(
  stderr: string,
  status?: number | null,
  signal?: string | null,
): string {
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
  const summary = lines.slice(-5).join(" | ");
  const exitTag =
    status !== undefined || signal !== undefined
      ? `exit=${String(status ?? null)} signal=${String(signal ?? null)}`
      : "";
  if (summary.length > 0 && exitTag.length > 0)
    return `${summary} (${exitTag})`;
  if (summary.length > 0) return summary;
  return exitTag.length > 0 ? `compile failed (${exitTag})` : "compile failed";
}

function loadManifestWeights(
  manifestPath: string | undefined,
  field: "bundleWeights" | "fileWeights",
): Map<string, number> {
  const weights = new Map<string, number>();
  if (manifestPath === undefined) return weights;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<
    string,
    unknown
  >;
  const raw = manifest[field];
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return weights;
  }
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      weights.set(key, value);
    }
  }
  return weights;
}

function selectShardBundles(
  bundles: readonly BundleSpec[],
  shard: ShardSpec | undefined,
  bundleWeights?: ReadonlyMap<string, number>,
): BundleSpec[] {
  if (shard === undefined) return [...bundles];
  const weightOf = (bundle: BundleSpec): number =>
    bundleWeights?.get(bundle.name) ??
    bundleWeights?.get(bundle.group) ??
    Math.max(1, bundle.files.length);
  const ordered = [...bundles].sort(
    (a, b) =>
      weightOf(b) - weightOf(a) ||
      b.files.length - a.files.length ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
  const loads: number[] = [];
  for (let i = 0; i < shard.count; i++) loads.push(0);
  const selected: BundleSpec[] = [];
  for (const bundle of ordered) {
    let best = 0;
    for (let i = 1; i < loads.length; i++) {
      if ((loads[i] ?? 0) < (loads[best] ?? 0)) best = i;
    }
    loads[best] = (loads[best] ?? 0) + weightOf(bundle);
    if (best === shard.index - 1) selected.push(bundle);
  }
  return selected.sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
}

const bundleCoreNativeRuntimeRoots: readonly string[] = [
  "packages/native-runtime/src/index.ts",
  "packages/native-runtime/src/allocators/region/index.ts",
  "packages/native-runtime/src/intrinsics/weak.ts",
  "packages/native-runtime/src/intrinsics/value-views.ts",
  "packages/native-runtime/src/intrinsics/native-array-detach.ts",
  "packages/native-runtime/src/values/dynamic-object.ts",
  "packages/foundation/src/collections/number-list.ts",
  "packages/foundation/src/collections/linked-map.ts",
  "packages/foundation/src/collections/compact-map.ts",
  "packages/foundation/src/collections/compact-number-map.ts",
  "packages/foundation/src/collections/number-key-map.ts",
  "packages/foundation/src/collections/number-number-map.ts",
  "packages/foundation/src/collections/string-key-map.ts",
  "packages/foundation/src/collections/string-number-map.ts",
  "packages/foundation/src/collections/sparse-list.ts",
  "packages/foundation/src/collections/linked-set.ts",
  "packages/foundation/src/collections/compact-set.ts",
  "packages/foundation/src/collections/number-key-set.ts",
  "packages/native-runtime/src/values/index.ts",
  "packages/native-runtime/src/values/bigint.ts",
  "packages/foundation/src/numeric/number-string-cache.ts",
  "packages/foundation/src/numeric/number-text/index.ts",
  "packages/foundation/src/binary/sha256-rounds.ts",
  "packages/foundation/src/collections/indexed-sort.ts",
  "packages/foundation/src/collections/list-sort.ts",
  "packages/foundation/src/text/latin1.ts",
  "packages/foundation/src/text/utf8.ts",
  "packages/foundation/src/text/text-encoding/index.ts",
  "packages/native-runtime/src/intrinsics/fs.ts",
  "packages/native-runtime/src/intrinsics/process.ts",
  "packages/native-runtime/src/intrinsics/console.ts",
  "packages/foundation/src/numeric/math.ts",
  "packages/foundation/src/numeric/number-format.ts",
  "packages/foundation/src/binary/data-view.ts",
  "packages/foundation/src/text/string-builtins.ts",
  "packages/foundation/src/unicode/casing/compact.ts",
  "packages/foundation/src/unicode/normalization/index.ts",
  "packages/js-runtime/src/objects/index.ts",
  "packages/js-runtime/src/modules/index.ts",
  "packages/js-runtime/src/environments/global/index.ts",
  "packages/js-runtime/src/environments/records/index.ts",
  "packages/native-runtime/src/shared-blocks.ts",
  "packages/native-runtime/src/intrinsics/clock.ts",
  "packages/platform/src/files/service.ts",
  "packages/foundation/src/chrono/tzif/index.ts",
  "packages/native-runtime/src/intrinsics/random.ts",
  "packages/native-runtime/src/node/event-loop-globals.ts",
  "packages/native-runtime/src/event-loop-reactor.ts",
  "packages/native-runtime/src/node/perf-hooks.ts",
  "packages/native-runtime/src/node/stream-web.ts",
  "packages/native-runtime/src/node/web-network.ts",
  "packages/native-runtime/src/node/process-stdio.ts",
];

const bundleBlockingJobsTriggers: readonly string[] = [
  "packages/native-runtime/src/node/crypto-streams.ts",
  "packages/native-runtime/src/node/zlib-public.ts",
  "packages/native-runtime/src/node/net-host.ts",
];

const bundleBlockingJobsRoots: readonly string[] = [
  "packages/native-runtime/src/intrinsics/shared-atomics.ts",
  "packages/native-runtime/src/node/crypto-host.ts",
];

const bundleFfiSysvTriggers: readonly string[] = [
  "packages/native-runtime/src/ffi/unsafe.ts",
  "packages/native-runtime/src/ffi/index.ts",
  "packages/native-runtime/src/node/ffi.ts",
];

const bundleFfiSysvModule = "packages/native-runtime/src/ffi/dynamic-sysv.ts";

const bundleWorkerRoots: readonly string[] = [
  "packages/native-runtime/src/node/worker-host.ts",
  "packages/native-runtime/src/worker-lifecycle.ts",
  "packages/platform/src/workers.ts",
  "packages/native-runtime/src/node/worker-threads-native.ts",
];

const bundleResolveSuffixes: readonly string[] = [
  ".ts",
  ".mts",
  ".js",
  ".mjs",
  "/index.ts",
  "/index.mts",
  "/index.js",
  "/index.mjs",
];

function inferTargetOs(target: string | undefined): "darwin" | "linux" {
  if (target !== undefined) {
    if (target.startsWith("darwin") || target.startsWith("macos")) {
      return "darwin";
    }
    if (target.startsWith("linux")) return "linux";
  }
  return platform() === "darwin" ? "darwin" : "linux";
}

function inferTargetArch(target: string | undefined): "aarch64" | "x86_64" {
  if (target !== undefined) {
    if (target.includes("x86_64") || target.includes("x86-64")) {
      return "x86_64";
    }
    if (target.includes("aarch64") || target.includes("arm64")) {
      return "aarch64";
    }
  }
  return arch() === "x64" ? "x86_64" : "aarch64";
}

function normalizeRepoRelativePath(relPath: string): string {
  const normalized = relPath.replace(/\\/g, "/");
  return normalized.startsWith("./") ? normalized.slice(2) : normalized;
}

function isIdentCharCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 36 // $
  );
}

function skipAsciiWhitespace(text: string, pos: number): number {
  const len = text.length;
  while (pos < len) {
    const code = text.charCodeAt(pos);
    if (code === 32 || code === 9 || code === 10 || code === 13) {
      pos++;
    } else {
      break;
    }
  }
  return pos;
}

function readQuotedLiteral(
  text: string,
  pos: number,
): { readonly value: string; readonly end: number } | undefined {
  if (pos >= text.length) return undefined;
  const quote = text.charCodeAt(pos);
  if (quote !== 34 && quote !== 39) return undefined; // " or '
  const close = text.indexOf(quote === 34 ? '"' : "'", pos + 1);
  if (close < 0) return undefined;
  const value = text.slice(pos + 1, close);
  if (value.length === 0 || value.includes("\n") || value.includes("\r")) {
    return undefined;
  }
  return { value, end: close + 1 };
}

function extractImportSpecifiers(text: string): readonly string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (specifier: string): void => {
    if (!seen.has(specifier)) {
      seen.add(specifier);
      found.push(specifier);
    }
  };

  let pos = 0;
  while (true) {
    const idx = text.indexOf("from", pos);
    if (idx < 0) break;
    pos = idx + 4;
    if (idx > 0 && isIdentCharCode(text.charCodeAt(idx - 1))) continue;
    const after = skipAsciiWhitespace(text, pos);
    const literal = readQuotedLiteral(text, after);
    if (literal !== undefined) {
      add(literal.value);
      pos = literal.end;
    }
  }

  pos = 0;
  while (true) {
    const idx = text.indexOf("import", pos);
    if (idx < 0) break;
    pos = idx + 6;
    if (idx > 0 && isIdentCharCode(text.charCodeAt(idx - 1))) continue;
    const after = skipAsciiWhitespace(text, pos);
    if (after >= text.length) break;
    const nextCode = text.charCodeAt(after);
    if (nextCode === 34 || nextCode === 39) {
      const literal = readQuotedLiteral(text, after);
      if (literal !== undefined) {
        add(literal.value);
        pos = literal.end;
      }
    } else if (nextCode === 40) {
      // '(' -> dynamic import("...")
      const argStart = skipAsciiWhitespace(text, after + 1);
      const literal = readQuotedLiteral(text, argStart);
      if (literal !== undefined) {
        add(literal.value);
        pos = literal.end;
      }
    }
  }

  return found;
}

function resolvePackageExportCondition(node: unknown): string | undefined {
  if (typeof node === "string") return node;
  if (node === null || typeof node !== "object" || Array.isArray(node)) {
    return undefined;
  }
  const obj = node as Record<string, unknown>;
  for (const key of ["tint", "import", "node", "default"]) {
    const found = resolvePackageExportCondition(obj[key]);
    if (found !== undefined) return found;
  }
  return undefined;
}

interface CachedSourceEntry {
  readonly specifiers: readonly string[];
  sha256: string | undefined;
}

export interface BundleDependencyIndex {
  readonly runtimeRoot: string;
  readonly targetOs: "darwin" | "linux";
  readonly targetArch: "aarch64" | "x86_64";
  readonly fileOverrides: ReadonlyMap<string, string> | undefined;
  readonly fileCache: Map<string, CachedSourceEntry>;
  readonly directDepsCache: Map<string, readonly string[]>;
  readonly packageExportsCache: Map<string, ReadonlyMap<string, string> | null>;
  readonly dirFilesCache: Map<string, readonly string[]>;
  readonly nodeBuiltins: ReadonlyMap<string, string>;
}

function readIndexFile(
  index: BundleDependencyIndex,
  relPath: string,
): string | undefined {
  const normalized = normalizeRepoRelativePath(relPath);
  const override = index.fileOverrides?.get(normalized);
  if (override !== undefined) return override;
  const abs = resolve(index.runtimeRoot, normalized);
  if (!existsSync(abs)) return undefined;
  try {
    if (!statSync(abs).isFile()) return undefined;
    return readFileSync(abs, "utf8");
  } catch {
    return undefined;
  }
}

function indexFileExists(
  index: BundleDependencyIndex,
  relPath: string,
): boolean {
  const normalized = normalizeRepoRelativePath(relPath);
  if (index.fileOverrides?.has(normalized)) return true;
  const abs = resolve(index.runtimeRoot, normalized);
  if (!existsSync(abs)) return false;
  try {
    return statSync(abs).isFile();
  } catch {
    return false;
  }
}

function collectDirectoryFiles(
  index: BundleDependencyIndex,
  relDir: string,
): readonly string[] {
  const normalized = normalizeRepoRelativePath(relDir);
  const cached = index.dirFilesCache.get(normalized);
  if (cached !== undefined) return cached;
  const found: string[] = [];
  const absDir = resolve(index.runtimeRoot, normalized);
  if (existsSync(absDir)) {
    const stack: string[] = [normalized];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) continue;
      const currentAbs = resolve(index.runtimeRoot, current);
      let entries: string[];
      try {
        entries = readdirSync(currentAbs);
      } catch {
        continue;
      }
      for (const name of entries) {
        if (name === undefined || name.startsWith(".")) continue;
        const childRel = `${current}/${name}`;
        const childAbs = resolve(index.runtimeRoot, childRel);
        try {
          const st = statSync(childAbs);
          if (st.isDirectory()) stack.push(childRel);
          else if (st.isFile()) found.push(childRel);
        } catch {
          // Ignore unreadable entries.
        }
      }
    }
  }
  found.sort();
  index.dirFilesCache.set(normalized, found);
  return found;
}

function loadNodeBuiltinMap(
  runtimeRoot: string,
  targetOs: "darwin" | "linux",
  fileOverrides?: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  const resolverPath = "packages/source/src/resolver.ts";
  let text = fileOverrides?.get(resolverPath);
  if (text === undefined) {
    const abs = resolve(runtimeRoot, resolverPath);
    if (existsSync(abs)) {
      text = readFileSync(abs, "utf8");
    }
  }
  if (text !== undefined) {
    const entryPattern =
      /specifier:\s*["'](node:[^"']+)["']\s*,\s*source:\s*["']([^"']+)["']/g;
    let match: RegExpExecArray | null = entryPattern.exec(text);
    while (match !== null) {
      const specifier = match[1];
      const source = match[2];
      if (specifier !== undefined && source !== undefined) {
        map.set(specifier, source);
      }
      match = entryPattern.exec(text);
    }
  }
  map.set("node:os", `packages/native-runtime/src/node/os-${targetOs}.ts`);
  map.set("node:vm", "packages/js-engine/src/node-vm.ts");
  return map;
}

export function createBundleDependencyIndex(
  runtimeRoot: string,
  target?: string,
  fileOverrides?: ReadonlyMap<string, string>,
): BundleDependencyIndex {
  const targetOs = inferTargetOs(target);
  const targetArch = inferTargetArch(target);
  const resolvedRoot = resolve(runtimeRoot);
  return {
    runtimeRoot: resolvedRoot,
    targetOs,
    targetArch,
    fileOverrides,
    fileCache: new Map(),
    directDepsCache: new Map(),
    packageExportsCache: new Map(),
    dirFilesCache: new Map(),
    nodeBuiltins: loadNodeBuiltinMap(resolvedRoot, targetOs, fileOverrides),
  };
}

function loadPackageExports(
  index: BundleDependencyIndex,
  pkgName: string,
): ReadonlyMap<string, string> | null {
  const cached = index.packageExportsCache.get(pkgName);
  if (cached !== undefined) return cached;
  const manifestPath = `packages/${pkgName}/package.json`;
  const text = readIndexFile(index, manifestPath);
  if (text === undefined) {
    index.packageExportsCache.set(pkgName, null);
    return null;
  }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const rawExports = parsed["exports"];
    const map = new Map<string, string>();
    if (typeof rawExports === "string") {
      map.set(".", rawExports);
    } else if (
      rawExports !== null &&
      typeof rawExports === "object" &&
      !Array.isArray(rawExports)
    ) {
      for (const [key, value] of Object.entries(
        rawExports as Record<string, unknown>,
      )) {
        const resolved = resolvePackageExportCondition(value);
        if (resolved !== undefined) map.set(key, resolved);
      }
    }
    index.packageExportsCache.set(pkgName, map);
    return map;
  } catch {
    index.packageExportsCache.set(pkgName, null);
    return null;
  }
}

function resolveCandidateFile(
  index: BundleDependencyIndex,
  relCandidate: string,
): string | undefined {
  const normalized = normalizeRepoRelativePath(relCandidate);
  if (normalized.startsWith("..")) return undefined;
  if (indexFileExists(index, normalized)) return normalized;
  if (normalized.endsWith(".js")) {
    const tsPath = normalized.slice(0, normalized.length - 3) + ".ts";
    if (indexFileExists(index, tsPath)) return tsPath;
  } else if (normalized.endsWith(".mjs")) {
    const mtsPath = normalized.slice(0, normalized.length - 4) + ".mts";
    if (indexFileExists(index, mtsPath)) return mtsPath;
  }
  for (const suffix of bundleResolveSuffixes) {
    const withSuffix = normalized + suffix;
    if (indexFileExists(index, withSuffix)) return withSuffix;
  }
  return undefined;
}

function getSourceEntry(
  index: BundleDependencyIndex,
  relPath: string,
): CachedSourceEntry | undefined {
  const normalized = normalizeRepoRelativePath(relPath);
  const cached = index.fileCache.get(normalized);
  if (cached !== undefined) return cached;
  const content = readIndexFile(index, normalized);
  if (content === undefined) return undefined;
  const entry: CachedSourceEntry = {
    specifiers: extractImportSpecifiers(content),
    sha256: index.fileOverrides !== undefined ? sha256Hex(content) : undefined,
  };
  index.fileCache.set(normalized, entry);
  return entry;
}

function batchHashFilesOnDisk(
  runtimeRoot: string,
  relPaths: readonly string[],
): Map<string, string> | undefined {
  if (relPaths.length === 0) return new Map();
  const cmd = platform() === "darwin" ? "/usr/bin/shasum" : "sha256sum";
  const baseArgs = platform() === "darwin" ? ["-a", "256", "--"] : ["--"];
  const resultMap = new Map<string, string>();
  const chunkSize = 256;
  for (let start = 0; start < relPaths.length; start += chunkSize) {
    const chunk = relPaths.slice(start, start + chunkSize);
    const res = spawnSync(cmd, [...baseArgs, ...chunk], {
      cwd: runtimeRoot,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    if (res.status !== 0 || typeof res.stdout !== "string") {
      return undefined;
    }
    for (const line of res.stdout.split("\n")) {
      if (line.length < 67) continue;
      const digest = line.slice(0, 64);
      const filePath = normalizeRepoRelativePath(line.slice(66));
      resultMap.set(filePath, digest);
    }
  }
  return resultMap;
}

function ensureFileHashes(
  index: BundleDependencyIndex,
  relPaths: readonly string[],
): void {
  const missing: string[] = [];
  for (const relPath of relPaths) {
    const normalized = normalizeRepoRelativePath(relPath);
    const entry = getSourceEntry(index, normalized);
    if (entry !== undefined && entry.sha256 === undefined) {
      missing.push(normalized);
    }
  }
  if (missing.length === 0) return;
  const batch =
    index.fileOverrides === undefined
      ? batchHashFilesOnDisk(index.runtimeRoot, missing)
      : undefined;
  for (const normalized of missing) {
    const entry = index.fileCache.get(normalized);
    if (entry === undefined || entry.sha256 !== undefined) continue;
    const fromBatch = batch?.get(normalized);
    if (fromBatch !== undefined) {
      entry.sha256 = fromBatch;
    } else {
      const content = readIndexFile(index, normalized);
      if (content !== undefined) {
        entry.sha256 = sha256Hex(content);
      }
    }
  }
}

function resolveDirectDependencies(
  index: BundleDependencyIndex,
  relPath: string,
): readonly string[] {
  const normalized = normalizeRepoRelativePath(relPath);
  const cached = index.directDepsCache.get(normalized);
  if (cached !== undefined) return cached;
  const entry = getSourceEntry(index, normalized);
  if (entry === undefined) {
    index.directDepsCache.set(normalized, []);
    return [];
  }
  const deps: string[] = [];
  const seen = new Set<string>();
  const addDep = (dep: string): void => {
    const clean = normalizeRepoRelativePath(dep);
    if (!clean.startsWith("..") && !seen.has(clean)) {
      seen.add(clean);
      deps.push(clean);
    }
  };
  const importerAbsDir = dirname(resolve(index.runtimeRoot, normalized));

  for (const specifier of entry.specifiers) {
    if (
      specifier.startsWith("./") ||
      specifier.startsWith("../") ||
      specifier.startsWith("/")
    ) {
      const targetAbs = specifier.startsWith("/")
        ? specifier
        : resolve(importerAbsDir, specifier);
      const targetRel = relative(index.runtimeRoot, targetAbs).replace(
        /\\/g,
        "/",
      );
      const resolved = resolveCandidateFile(index, targetRel);
      if (resolved !== undefined) addDep(resolved);
      continue;
    }

    if (specifier.startsWith("@tint/")) {
      const rest = specifier.slice("@tint/".length);
      const slash = rest.indexOf("/");
      const pkgName = slash < 0 ? rest : rest.slice(0, slash);
      const subpath = slash < 0 ? "" : rest.slice(slash + 1);
      if (pkgName.length === 0) continue;
      const manifestPath = `packages/${pkgName}/package.json`;
      if (indexFileExists(index, manifestPath)) addDep(manifestPath);
      const exportsMap = loadPackageExports(index, pkgName);
      const exportKey = subpath.length === 0 ? "." : `./${subpath}`;
      const targetRelative = exportsMap?.get(exportKey);
      let resolved: string | undefined;
      if (targetRelative !== undefined) {
        if (
          targetRelative.startsWith("./dist/") &&
          targetRelative.endsWith(".js")
        ) {
          const stem = targetRelative.slice(
            "./dist/".length,
            targetRelative.length - ".js".length,
          );
          resolved = resolveCandidateFile(
            index,
            `packages/${pkgName}/src/${stem}.ts`,
          );
        } else {
          resolved = resolveCandidateFile(
            index,
            normalizeRepoRelativePath(
              relative(
                index.runtimeRoot,
                resolve(
                  index.runtimeRoot,
                  `packages/${pkgName}`,
                  targetRelative,
                ),
              ),
            ),
          );
        }
      }
      if (resolved !== undefined) {
        addDep(resolved);
      } else {
        // Conservative fallback: hash the entire package src/ if an export
        // mapping cannot be resolved statically.
        for (const file of collectDirectoryFiles(
          index,
          `packages/${pkgName}/src`,
        )) {
          addDep(file);
        }
      }
      continue;
    }

    if (specifier.startsWith("node:")) {
      if (specifier === "node:worker_threads") {
        for (const workerFile of bundleWorkerRoots) {
          if (indexFileExists(index, workerFile)) addDep(workerFile);
        }
        continue;
      }
      const builtinSource = index.nodeBuiltins.get(specifier);
      if (
        builtinSource !== undefined &&
        indexFileExists(index, builtinSource)
      ) {
        addDep(builtinSource);
      } else {
        // Conservative fallback for any unmapped node:* specifier.
        for (const file of collectDirectoryFiles(
          index,
          "packages/native-runtime/src/node",
        )) {
          addDep(file);
        }
      }
      continue;
    }

    if (specifier.startsWith("tint:")) {
      if (specifier === "tint:ffi") {
        addDep("packages/native-runtime/src/ffi/index.ts");
      } else if (specifier === "tint:ffi/unsafe") {
        addDep("packages/native-runtime/src/ffi/unsafe.ts");
      } else if (specifier.startsWith("tint:c/")) {
        const headerName = specifier.slice("tint:c/".length);
        const nrHeader = `packages/native-runtime/src/c/${headerName}.d.ts`;
        const platHeader = `packages/platform/src/c/${headerName}.d.ts`;
        if (indexFileExists(index, nrHeader)) addDep(nrHeader);
        else if (indexFileExists(index, platHeader)) addDep(platHeader);
        else {
          for (const file of collectDirectoryFiles(
            index,
            "packages/native-runtime/src/c",
          )) {
            addDep(file);
          }
          for (const file of collectDirectoryFiles(
            index,
            "packages/platform/src/c",
          )) {
            addDep(file);
          }
        }
      } else {
        for (const file of collectDirectoryFiles(
          index,
          "packages/native-runtime/src/ffi",
        )) {
          addDep(file);
        }
      }
    }
  }

  index.directDepsCache.set(normalized, deps);
  return deps;
}

export function traceBundleSourceFiles(
  bundleFiles: readonly string[],
  index: BundleDependencyIndex,
): string[] {
  const visited = new Set<string>();
  const queue: string[] = [];
  const enqueue = (relPath: string): void => {
    const clean = normalizeRepoRelativePath(relPath);
    if (!visited.has(clean) && indexFileExists(index, clean)) {
      visited.add(clean);
      queue.push(clean);
    }
  };

  for (const file of bundleFiles) enqueue(file);
  for (const root of bundleCoreNativeRuntimeRoots) enqueue(root);
  enqueue(`packages/platform/src/${index.targetOs}/fs.ts`);
  enqueue(`packages/platform/src/${index.targetOs}/reactor.ts`);

  let blockingJobsAdded = false;
  let ffiSysvAdded = false;

  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    if (current === undefined) continue;
    for (const dep of resolveDirectDependencies(index, current)) {
      enqueue(dep);
    }
    if (!blockingJobsAdded && bundleBlockingJobsTriggers.includes(current)) {
      blockingJobsAdded = true;
      for (const root of bundleBlockingJobsRoots) enqueue(root);
    }
    if (
      !ffiSysvAdded &&
      index.targetArch === "x86_64" &&
      bundleFfiSysvTriggers.includes(current)
    ) {
      ffiSysvAdded = true;
      enqueue(bundleFfiSysvModule);
    }
  }

  return [...visited].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export interface BundleCacheDigestOptions {
  readonly cacheKey: string | undefined;
  readonly target: string | undefined;
  readonly optimization: string;
  readonly managedBytes: number;
  readonly allocationCapacity: number;
  readonly rootCapacity: number;
  readonly stackBytes: number;
}

export function computeBundleCacheDigest(
  bundleName: string,
  bundleFiles: readonly string[],
  options: BundleCacheDigestOptions,
  index: BundleDependencyIndex,
): string {
  const parts: string[] = [
    "tint-bundle-cache-v2",
    options.cacheKey ?? "",
    options.target ?? "",
    index.targetOs,
    index.targetArch,
    options.optimization,
    String(options.managedBytes),
    String(options.allocationCapacity),
    String(options.rootCapacity),
    String(options.stackBytes),
    bundleName,
    String(bundleFiles.length),
    ...bundleFiles,
  ];
  const transitiveFiles = traceBundleSourceFiles(bundleFiles, index);
  ensureFileHashes(index, transitiveFiles);
  parts.push("deps", String(transitiveFiles.length));
  for (const file of transitiveFiles) {
    const entry = getSourceEntry(index, file);
    if (entry !== undefined && entry.sha256 !== undefined) {
      parts.push(file, entry.sha256);
    }
  }
  return sha256Hex(parts.join("\0"));
}

function computeBundleCachePath(
  bundle: BundleSpec,
  options: RunnerOptions,
  depIndex: BundleDependencyIndex,
): string | undefined {
  if (options.bundleCacheDir === undefined) return undefined;
  const digest = computeBundleCacheDigest(
    bundle.name,
    bundle.files,
    options,
    depIndex,
  );
  return join(
    options.bundleCacheDir,
    `${bundle.name}-${digest.slice(0, 24)}.bin`,
  );
}

function saveCachedBundle(srcPath: string, cachePath: string): void {
  mkdirSync(dirname(cachePath), { recursive: true });
  const tmpPath = `${cachePath}.tmp-${String(process.pid)}-${String(Date.now())}`;
  copyFileSync(srcPath, tmpPath);
  chmodSync(tmpPath, 0o755);
  renameSync(tmpPath, cachePath);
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
  const allBundles = createBundles(
    files,
    workDir,
    options.runtimeRoot,
    options.maxBundleFiles,
    options.bundleMode,
  );
  const bundleWeights = loadManifestWeights(
    options.manifestPath,
    "bundleWeights",
  );
  const fileWeights = loadManifestWeights(options.manifestPath, "fileWeights");
  const bundles = selectShardBundles(allBundles, options.shard, bundleWeights);
  if (bundles.length === 0) {
    console.log(
      `# tint-test-runner: shard ${String(options.shard?.index)}/${String(options.shard?.count)} has 0 bundles (no-op)`,
    );
    return;
  }
  const batchPath = join(workDir, "batch.json");
  let compileDurationMs = 0;
  let peakRssBytes: number | undefined;
  let cacheHits = 0;
  const bundleCachePaths = new Map<string, string>();
  const bundlesToCompile: BundleSpec[] = [];
  const runnableTasks: {
    readonly binaryPath: string;
    readonly file: string;
    readonly group: string;
    readonly bundle: string;
  }[] = [];
  const compileFailures: FileRunResult[] = [];

  try {
    const depIndex =
      options.bundleCacheDir === undefined
        ? undefined
        : createBundleDependencyIndex(options.runtimeRoot, options.target);
    for (const bundle of bundles) {
      const cachePath =
        depIndex === undefined
          ? undefined
          : computeBundleCachePath(bundle, options, depIndex);
      if (cachePath !== undefined) {
        bundleCachePaths.set(bundle.name, cachePath);
        if (existsSync(cachePath)) {
          cacheHits++;
          for (const file of bundle.files) {
            runnableTasks.push({
              binaryPath: cachePath,
              file,
              group: bundle.group,
              bundle: bundle.name,
            });
          }
          continue;
        }
      }
      bundlesToCompile.push(bundle);
    }

    let batchCompile: BatchCompileResult = {
      ok: true,
      status: 0,
      signal: null,
      durationMs: 0,
      peakRssBytes: undefined,
      stderr: "",
    };
    if (bundlesToCompile.length === 0) {
      // Every bundle restored cleanly from the content-addressed bundle cache.
    } else if (options.compileConcurrency > 1 && bundlesToCompile.length > 1) {
      const compileStart = Date.now();
      const perBundle = await runPool(
        bundlesToCompile,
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
              `tint-test-runner: bundle ${bundle.name} failed in ${res.durationMs}ms: ${summarizeCompileError(res.stderr, res.status, res.signal)}`,
            );
          }
          return { bundle, res };
        },
      );
      const durationMs = Date.now() - compileStart;
      let allOk = true;
      let firstStatus: number | null = 0;
      let firstSignal: string | null = null;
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
          if (firstStatus === 0 && firstSignal === null) {
            firstStatus = item.res.status;
            firstSignal = item.res.signal;
          }
          failedStderrs.push(
            `--- ${item.bundle.name} (${item.res.durationMs}ms, exit=${String(item.res.status)} signal=${String(item.res.signal)}) ---\n${item.res.stderr}`,
          );
        }
      }
      batchCompile = {
        ok: allOk,
        status: firstStatus,
        signal: firstSignal,
        durationMs,
        peakRssBytes: maxRss,
        stderr: failedStderrs.join("\n"),
      };
    } else {
      batchCompile = compileBatch(bundlesToCompile, options, batchPath);
    }
    compileDurationMs += batchCompile.durationMs;
    peakRssBytes = batchCompile.peakRssBytes;

    if (batchCompile.ok) {
      for (const bundle of bundlesToCompile) {
        const cachePath = bundleCachePaths.get(bundle.name);
        if (cachePath !== undefined && existsSync(bundle.binaryPath)) {
          saveCachedBundle(bundle.binaryPath, cachePath);
        }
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
        `tint-test-runner: batch compile failed in ${batchCompile.durationMs}ms (exit=${String(batchCompile.status)} signal=${String(batchCompile.signal)}):\n${batchCompile.stderr}`,
      );
      process.exitCode = 1;
      return;
    } else {
      // Retry each bundle individually, and split any failing bundle into
      // single-file builds so every compilable test still runs.
      for (let b = 0; b < bundlesToCompile.length; b++) {
        const bundle = bundlesToCompile[b];
        if (bundle === undefined) continue;
        if (existsSync(bundle.binaryPath)) {
          const cachePath = bundleCachePaths.get(bundle.name);
          if (cachePath !== undefined) {
            saveCachedBundle(bundle.binaryPath, cachePath);
          }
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
          const cachePath = bundleCachePaths.get(bundle.name);
          if (cachePath !== undefined && existsSync(bundle.binaryPath)) {
            saveCachedBundle(bundle.binaryPath, cachePath);
          }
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
              compileError: summarizeCompileError(
                singleCompile.stderr,
                singleCompile.status,
                singleCompile.signal,
              ),
            });
          }
        }
      }
    }

    if (options.compileOnly) {
      const totalDurationMs = Date.now() - totalStart;
      console.log(
        `# tint-test-runner: compile-only bundles=${bundles.length}, cacheHits=${cacheHits}, compile=${compileDurationMs}ms, total=${totalDurationMs}ms`,
      );
      return;
    }

    // Dispatch heaviest test files first into the worker pool to minimize
    // tail latency; fall back to source length for unweighed files.
    const fileLengths = new Map<string, number>();
    for (const task of runnableTasks) {
      if (fileWeights.has(task.file) || fileLengths.has(task.file)) continue;
      try {
        fileLengths.set(
          task.file,
          readFileSync(resolve(options.runtimeRoot, task.file), "utf8").length,
        );
      } catch {
        fileLengths.set(task.file, 0);
      }
    }
    runnableTasks.sort((a, b) => {
      const weightDiff =
        (fileWeights.get(b.file) ?? 0) - (fileWeights.get(a.file) ?? 0);
      if (weightDiff !== 0) return weightDiff;
      const lengthDiff =
        (fileLengths.get(b.file) ?? 0) - (fileLengths.get(a.file) ?? 0);
      if (lengthDiff !== 0) return lengthDiff;
      return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
    });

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

    const formatFailureReason = (res: FileRunResult): string =>
      res.compileError !== undefined
        ? `compile error: ${res.compileError}`
        : res.timedOut
          ? `timed out after ${options.timeoutMs}ms`
          : `exit=${String(res.status)} signal=${String(res.signal)}`;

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
        console.log(
          `✖ ${res.file} (${formatFailureReason(res)}, ${res.durationMs}ms)`,
        );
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

    if (filesFailed > 0) {
      console.log(`# failed files (${filesFailed}):`);
      let printed = 0;
      for (const res of allResults) {
        if (res.ok) continue;
        printed++;
        if (printed > 12) {
          console.log(`#   ... and ${filesFailed - 12} more`);
          break;
        }
        console.log(
          `#   ✖ ${res.file} (${formatFailureReason(res)}, ${res.durationMs}ms)`,
        );
      }
    }

    console.log(
      `# tint-test-runner: files ${filesPassed}/${allResults.length} passed, bundles=${bundles.length}, cacheHits=${cacheHits}, compile=${compileDurationMs}ms, exec=${execDurationMs}ms` +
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

if (!isNodeRuntime() || import.meta.main) {
  void main();
}
