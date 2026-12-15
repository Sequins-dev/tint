import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadCitgmManifest } from "./citgm-runner.ts";
import { writeTintNodeShim } from "./tint-node-shim.ts";

export interface UpstreamCitgmLookupEntry {
  readonly repo?: string;
  readonly head?: boolean;
  readonly prefix?: string;
  readonly tags?: string | readonly string[];
  readonly scripts?: readonly string[];
  readonly install?: readonly string[];
  readonly envVar?: Readonly<Record<string, string | boolean | number>>;
  readonly yarn?: boolean;
  readonly pnpm?: boolean;
  readonly npm?: boolean;
  readonly skip?: boolean | string | readonly (boolean | string)[];
  readonly flaky?: boolean | string | readonly string[];
  readonly timeout?: number;
}

export type FullCitgmStatus =
  | "pass"
  | "fail"
  | "compile-error"
  | "install-error"
  | "timeout"
  | "no-test-script";

export interface FullCitgmPackageOutcome {
  readonly package: string;
  readonly version: string | null;
  readonly status: FullCitgmStatus;
  readonly nativeAddon: boolean;
  readonly scripts: readonly string[];
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly error?: string;
  readonly outputTail?: string;
}

export interface FullCitgmReport {
  readonly source: string;
  readonly citgmCommit: string;
  readonly mode: "full-unmodified";
  readonly shard?: { readonly index: number; readonly total: number };
  readonly totalCatalogPackages: number;
  readonly attemptedPackages: number;
  readonly passedPackages: number;
  readonly failedPackages: number;
  readonly generatedAt: string;
  readonly packages: readonly FullCitgmPackageOutcome[];
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");

/** Fetch pinned `nodejs/citgm` on demand (no git submodule) and return its
 * directory containing `lib/lookup.json`. */
export function ensureCitgmUpstreamCheckout(
  workDir: string,
  repoUrl: string,
  commit: string,
): string {
  const dir = resolve(workDir, "citgm-upstream");
  if (existsSync(join(dir, ".git"))) {
    try {
      const head = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).trim();
      if (head === commit && existsSync(join(dir, "lib", "lookup.json"))) {
        return dir;
      }
    } catch {
      // Re-fetch below.
    }
    rmSync(dir, { recursive: true, force: true });
  }
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["remote", "add", "origin", repoUrl], {
    cwd: dir,
    stdio: "ignore",
  });
  execFileSync("git", ["fetch", "--depth", "1", "origin", commit], {
    cwd: dir,
    stdio: "inherit",
  });
  execFileSync("git", ["checkout", "--detach", "FETCH_HEAD"], {
    cwd: dir,
    stdio: "ignore",
  });
  return dir;
}

/** Read ALL entries from upstream `nodejs/citgm/lib/lookup.json` without
 * exclusions. */
export function loadUpstreamCitgmLookup(
  citgmDir: string,
): Readonly<Record<string, UpstreamCitgmLookupEntry>> {
  const lookupPath = join(citgmDir, "lib", "lookup.json");
  return JSON.parse(readFileSync(lookupPath, "utf8")) as Record<
    string,
    UpstreamCitgmLookupEntry
  >;
}

/** Partition sorted package names cleanly into disjoint covering shards. */
export function selectCitgmShard(
  allNames: readonly string[],
  shardIndex: number,
  shardTotal: number,
): readonly string[] {
  if (
    !Number.isInteger(shardIndex) ||
    !Number.isInteger(shardTotal) ||
    shardTotal < 1 ||
    shardIndex < 1 ||
    shardIndex > shardTotal
  ) {
    throw new Error(`Invalid shard ${shardIndex}/${shardTotal}`);
  }
  return allNames.filter((_, idx) => (idx % shardTotal) + 1 === shardIndex);
}

function isNativeTag(entry: UpstreamCitgmLookupEntry): boolean {
  if (typeof entry.tags === "string") return entry.tags === "native";
  if (Array.isArray(entry.tags)) return entry.tags.includes("native");
  return false;
}

function safePackageDirName(name: string): string {
  return name.replace(/^@/, "at-").replace(/[^a-zA-Z0-9._-]/g, "__");
}

function fetchAndInstallPackage(
  pkgName: string,
  entry: UpstreamCitgmLookupEntry,
  packagesDir: string,
  skipInstall: boolean,
  timeoutMs: number,
):
  | { readonly ok: true; readonly dir: string; readonly version: string | null }
  | { readonly ok: false; readonly error: string } {
  const pkgDir = join(packagesDir, safePackageDirName(pkgName));
  const pkgJsonPath = join(pkgDir, "package.json");

  if (!existsSync(pkgJsonPath)) {
    mkdirSync(packagesDir, { recursive: true });
    rmSync(pkgDir, { recursive: true, force: true });
    mkdirSync(pkgDir, { recursive: true });

    let fetched = false;
    if (entry.head === true && entry.repo !== undefined) {
      const cloneRes = spawnSync(
        "git",
        ["clone", "--depth", "1", entry.repo, pkgDir],
        { encoding: "utf8", timeout: timeoutMs },
      );
      fetched = cloneRes.status === 0 && existsSync(pkgJsonPath);
    }

    if (!fetched) {
      rmSync(pkgDir, { recursive: true, force: true });
      mkdirSync(pkgDir, { recursive: true });
      const packDir = join(packagesDir, ".tarballs");
      mkdirSync(packDir, { recursive: true });
      const packRes = spawnSync(
        "npm",
        ["pack", pkgName, "--pack-destination", packDir, "--silent"],
        { encoding: "utf8", timeout: timeoutMs },
      );
      if (packRes.status !== 0) {
        return {
          ok: false,
          error: `npm pack failed: ${(packRes.stderr || packRes.stdout).trim().slice(0, 300)}`,
        };
      }
      const tgzName = packRes.stdout
        .trim()
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.endsWith(".tgz"))
        .pop();
      if (!tgzName) {
        return {
          ok: false,
          error: `npm pack produced no tarball for ${pkgName}`,
        };
      }
      const tgzPath = join(packDir, tgzName);
      const untar = spawnSync(
        "tar",
        ["-xzf", tgzPath, "--strip-components=1", "-C", pkgDir],
        { encoding: "utf8", timeout: timeoutMs },
      );
      rmSync(tgzPath, { force: true });
      if (untar.status !== 0 || !existsSync(pkgJsonPath)) {
        return {
          ok: false,
          error: `tar extract failed: ${(untar.stderr || untar.stdout).trim().slice(0, 300)}`,
        };
      }
    }
  }

  let version: string | null = null;
  try {
    const parsed = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
      version?: string;
    };
    version = typeof parsed.version === "string" ? parsed.version : null;
  } catch {
    return { ok: false, error: "invalid package.json" };
  }

  if (!skipInstall && !existsSync(join(pkgDir, "node_modules"))) {
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (entry.envVar !== undefined) {
      for (const [k, v] of Object.entries(entry.envVar)) {
        env[k] = String(v);
      }
    }
    const installArgs = entry.install
      ? [...entry.install]
      : ["install", "--no-audit", "--no-fund", "--legacy-peer-deps"];
    const pm = entry.pnpm ? "pnpm" : entry.yarn ? "yarn" : "npm";
    const installRes = spawnSync(pm, installArgs, {
      cwd: pkgDir,
      encoding: "utf8",
      env,
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
    });
    if (installRes.status !== 0) {
      const detail = (installRes.stderr || installRes.stdout)
        .trim()
        .slice(-300);
      return {
        ok: false,
        error: `${pm} install failed (exit ${installRes.status ?? "signal"}): ${detail}`,
      };
    }
  }

  return { ok: true, dir: pkgDir, version };
}

function resolveUpstreamScripts(
  pkgDir: string,
  entry: UpstreamCitgmLookupEntry,
): readonly string[] {
  const pkgJson = JSON.parse(
    readFileSync(join(pkgDir, "package.json"), "utf8"),
  ) as {
    scripts?: Record<string, string>;
  };
  const scripts = pkgJson.scripts ?? {};
  const requested = entry.scripts ?? ["test"];
  const commands: string[] = [];
  for (const item of requested) {
    const [scriptName, ...extra] = item.split(/\s+/);
    if (!scriptName) continue;
    const body = scripts[scriptName];
    if (body === undefined) continue;
    const suffix = extra.length > 0 ? " " + extra.join(" ") : "";
    commands.push(body + suffix);
  }
  return commands;
}

/** Run a single unmodified CITGM package's upstream test suite natively via
 * Tint's `node` shim (zero test edits, zero exclusions). */
export function runUpstreamCitgmPackage(options: {
  readonly name: string;
  readonly entry: UpstreamCitgmLookupEntry;
  readonly packagesDir: string;
  readonly tintNodeBinDir: string;
  readonly skipInstall: boolean;
  readonly timeoutMs: number;
}): FullCitgmPackageOutcome {
  const t0 = Date.now();
  const nativeAddon = isNativeTag(options.entry);
  const prepared = fetchAndInstallPackage(
    options.name,
    options.entry,
    options.packagesDir,
    options.skipInstall,
    Math.max(options.timeoutMs, 180000),
  );
  if (!prepared.ok) {
    return {
      package: options.name,
      version: null,
      status: "install-error",
      nativeAddon,
      scripts: [],
      exitCode: null,
      durationMs: Date.now() - t0,
      error: prepared.error,
    };
  }

  const commands = resolveUpstreamScripts(prepared.dir, options.entry);
  if (commands.length === 0) {
    return {
      package: options.name,
      version: prepared.version,
      status: "no-test-script",
      nativeAddon,
      scripts: [],
      exitCode: null,
      durationMs: Date.now() - t0,
      error: "package.json has no matching upstream test script",
    };
  }

  const pkgBinDir = join(prepared.dir, "node_modules", ".bin");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${options.tintNodeBinDir}:${pkgBinDir}:${process.env.PATH ?? ""}`,
    NODE: join(options.tintNodeBinDir, "node"),
    npm_package_name: options.name,
    npm_package_version: prepared.version ?? "",
    CI: "true",
  };
  if (options.entry.envVar !== undefined) {
    for (const [k, v] of Object.entries(options.entry.envVar)) {
      env[k] = String(v);
    }
  }

  const perScriptTimeout = Math.min(
    Math.max(options.timeoutMs, options.entry.timeout ?? options.timeoutMs),
    options.timeoutMs,
  );

  let combinedOut = "";
  for (const cmd of commands) {
    const res = spawnSync("/bin/sh", ["-c", cmd], {
      cwd: prepared.dir,
      encoding: "utf8",
      env,
      timeout: perScriptTimeout,
      maxBuffer: 32 * 1024 * 1024,
    });
    combinedOut += (res.stdout ?? "") + (res.stderr ?? "");
    if (
      res.error &&
      (res.error as NodeJS.ErrnoException).code === "ETIMEDOUT"
    ) {
      return {
        package: options.name,
        version: prepared.version,
        status: "timeout",
        nativeAddon,
        scripts: commands,
        exitCode: null,
        durationMs: Date.now() - t0,
        error: `timed out after ${perScriptTimeout}ms running: ${cmd}`,
        outputTail: combinedOut.trim().slice(-600),
      };
    }
    if (res.status !== 0) {
      const tail = combinedOut.trim().slice(-600);
      const status: FullCitgmStatus = tail.includes("tint-node compile error:")
        ? "compile-error"
        : "fail";
      return {
        package: options.name,
        version: prepared.version,
        status,
        nativeAddon,
        scripts: commands,
        exitCode: res.status,
        durationMs: Date.now() - t0,
        error: tail.split(/\r?\n/).slice(-3).join(" | ").slice(0, 300),
        outputTail: tail,
      };
    }
  }

  return {
    package: options.name,
    version: prepared.version,
    status: "pass",
    nativeAddon,
    scripts: commands,
    exitCode: 0,
    durationMs: Date.now() - t0,
  };
}

function main(): void {
  const manifest = loadCitgmManifest();
  const args = process.argv.slice(2);
  let workDir = resolve(manifest.defaultWorkDir);
  const selected: string[] = [];
  let shardSpec: string | undefined;
  let reportPath: string | undefined;
  let timeoutMs = 120000;
  let skipInstall = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--dir" && args[i + 1]) workDir = resolve(args[++i]!);
    else if (arg === "--pkg" && args[i + 1]) selected.push(args[++i]!);
    else if (arg === "--shard" && args[i + 1]) shardSpec = args[++i]!;
    else if (arg === "--report" && args[i + 1])
      reportPath = resolve(args[++i]!);
    else if (arg === "--timeout" && args[i + 1]) timeoutMs = Number(args[++i]!);
    else if (arg === "--skip-install") skipInstall = true;
  }

  const citgmDir = ensureCitgmUpstreamCheckout(
    workDir,
    manifest.citgmRepoUrl,
    manifest.citgmCommit,
  );
  const lookup = loadUpstreamCitgmLookup(citgmDir);
  const allCatalogNames = Object.keys(lookup).sort();

  let targetNames: readonly string[] = allCatalogNames;
  let shardInfo: { readonly index: number; readonly total: number } | undefined;
  if (selected.length > 0 && !selected.includes("all")) {
    for (const s of selected) {
      if (!(s in lookup)) {
        throw new Error(
          `Package "${s}" not found in upstream CITGM lookup.json`,
        );
      }
    }
    targetNames = selected;
  } else if (shardSpec !== undefined) {
    const [idxStr, totalStr] = shardSpec.split("/");
    const index = Number(idxStr);
    const total = Number(totalStr);
    targetNames = selectCitgmShard(allCatalogNames, index, total);
    shardInfo = { index, total };
  }

  const binDir = join(workDir, "tint-node-bin");
  const cacheDir = join(workDir, "bin-cache");
  const packagesDir = join(workDir, "full-packages");
  writeTintNodeShim(binDir, { repoRoot, cacheDir });

  console.log(
    `Running full upstream CITGM (${targetNames.length}/${allCatalogNames.length} packages, zero exclusions${shardInfo ? `, shard ${shardInfo.index}/${shardInfo.total}` : ""})`,
  );

  const outcomes: FullCitgmPackageOutcome[] = [];
  let passed = 0;
  for (const name of targetNames) {
    const entry = lookup[name]!;
    const res = runUpstreamCitgmPackage({
      name,
      entry,
      packagesDir,
      tintNodeBinDir: binDir,
      skipInstall,
      timeoutMs,
    });
    outcomes.push(res);
    if (res.status === "pass") passed++;
    const tag = res.nativeAddon ? " [native-addon]" : "";
    console.log(
      `[CITGM-FULL ${name.padEnd(22)}] ${res.status.padEnd(14)} (${(res.durationMs / 1000).toFixed(1)}s)${tag}${res.error ? " — " + res.error.slice(0, 120) : ""}`,
    );
  }

  const report: FullCitgmReport = {
    source: manifest.source,
    citgmCommit: manifest.citgmCommit,
    mode: "full-unmodified",
    ...(shardInfo === undefined ? {} : { shard: shardInfo }),
    totalCatalogPackages: allCatalogNames.length,
    attemptedPackages: outcomes.length,
    passedPackages: passed,
    failedPackages: outcomes.length - passed,
    generatedAt: new Date().toISOString(),
    packages: outcomes,
  };

  console.log(
    `\nFull CITGM summary: ${passed}/${outcomes.length} passed (${allCatalogNames.length} total catalog packages)`,
  );

  if (reportPath !== undefined) {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    console.log(`Wrote full CITGM report: ${reportPath}`);
  }
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
