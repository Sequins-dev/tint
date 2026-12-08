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
  writeFileSync,
} from "node:fs";
import { platform, tmpdir } from "node:os";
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

function computeBundleCachePath(
  bundle: BundleSpec,
  options: RunnerOptions,
): string | undefined {
  if (options.bundleCacheDir === undefined) return undefined;
  const parts: string[] = [
    "tint-bundle-cache-v1",
    options.cacheKey ?? "",
    options.target ?? "",
    options.optimization,
    String(options.managedBytes),
    String(options.allocationCapacity),
    String(options.rootCapacity),
    String(options.stackBytes),
    bundle.name,
  ];
  for (const file of bundle.files) {
    const abs = resolve(options.runtimeRoot, file);
    const content = readFileSync(abs, "utf8");
    parts.push(file, String(content.length), sha256Hex(content));
  }
  const digest = sha256Hex(parts.join("\0"));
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
    for (const bundle of bundles) {
      const cachePath = computeBundleCachePath(bundle, options);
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

void main();
