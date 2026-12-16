import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEntrySourceGraph } from "../packages/compiler/dist/cli.js";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";
import { createNodeFileHost } from "./node-file-host.ts";

export interface ParsedNodeCliArgs {
  readonly mode: "file" | "eval" | "print" | "test" | "version" | "help";
  readonly entry?: string;
  readonly code?: string;
  readonly requires: readonly string[];
  readonly testTargets: readonly string[];
  readonly scriptArgs: readonly string[];
}

const flagsTakingValue = new Set([
  "-r",
  "--require",
  "--import",
  "-e",
  "--eval",
  "-p",
  "--print",
  "--conditions",
  "-C",
  "--loader",
  "--experimental-loader",
  "--input-type",
  "--test-reporter",
  "--test-reporter-destination",
  "--test-name-pattern",
  "--test-concurrency",
  "--test-timeout",
  "--test-shard",
  "--max-old-space-size",
  "--unhandled-rejections",
  "--dns-result-order",
  "--inspect",
  "--inspect-brk",
  "--diagnostic-dir",
  "--redirect-warnings",
  "--env-file",
]);

/** Parse standard `node` CLI arguments so unmodified package test scripts and
 * `#!/usr/bin/env node` binaries run through Tint's native compiler/runtime. */
export function parseNodeCliArgs(args: readonly string[]): ParsedNodeCliArgs {
  const requires: string[] = [];
  const testTargets: string[] = [];
  let evalCode: string | undefined;
  let printCode: string | undefined;
  let testMode = false;

  let i = 0;
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === "--") {
      i++;
      break;
    }
    if (arg === "-v" || arg === "--version") {
      return {
        mode: "version",
        requires,
        testTargets,
        scriptArgs: [],
      };
    }
    if (arg === "-h" || arg === "--help") {
      return {
        mode: "help",
        requires,
        testTargets,
        scriptArgs: [],
      };
    }
    if (arg === "-e" || arg === "--eval") {
      evalCode = args[++i] ?? "";
      i++;
      continue;
    }
    if (arg.startsWith("--eval=")) {
      evalCode = arg.slice("--eval=".length);
      i++;
      continue;
    }
    if (arg === "-p" || arg === "--print") {
      printCode = args[++i] ?? "";
      i++;
      continue;
    }
    if (arg.startsWith("--print=")) {
      printCode = arg.slice("--print=".length);
      i++;
      continue;
    }
    if (arg === "-r" || arg === "--require" || arg === "--import") {
      const mod = args[++i];
      if (mod !== undefined) requires.push(mod);
      i++;
      continue;
    }
    if (arg.startsWith("--require=")) {
      requires.push(arg.slice("--require=".length));
      i++;
      continue;
    }
    if (arg.startsWith("--import=")) {
      requires.push(arg.slice("--import=".length));
      i++;
      continue;
    }
    if (arg === "--test") {
      testMode = true;
      i++;
      continue;
    }
    if (arg.startsWith("-")) {
      if (flagsTakingValue.has(arg)) {
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    break;
  }

  const remaining = args.slice(i);
  if (evalCode !== undefined) {
    return {
      mode: "eval",
      code: evalCode,
      requires,
      testTargets,
      scriptArgs: remaining,
    };
  }
  if (printCode !== undefined) {
    return {
      mode: "print",
      code: printCode,
      requires,
      testTargets,
      scriptArgs: remaining,
    };
  }
  if (testMode) {
    return {
      mode: "test",
      requires,
      testTargets: remaining,
      scriptArgs: [],
    };
  }
  const entry = remaining[0];
  if (entry === undefined) {
    return {
      mode: "help",
      requires,
      testTargets,
      scriptArgs: [],
    };
  }
  return {
    mode: "file",
    entry,
    requires,
    testTargets,
    scriptArgs: remaining.slice(1),
  };
}

function discoverNodeTestFiles(
  cwd: string,
  targets: readonly string[],
): string[] {
  const roots =
    targets.length > 0 ? targets.map((t) => resolve(cwd, t)) : [cwd];
  const files: string[] = [];
  const walk = (target: string): void => {
    if (!existsSync(target)) return;
    const st = statSync(target);
    if (st.isFile()) {
      files.push(target);
      return;
    }
    if (!st.isDirectory()) return;
    for (const entry of readdirSync(target, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = join(target, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (
        entry.isFile() &&
        /(?:^test[-.]|\.test\.|[-_]test\.)(?:[cm]?js|[cm]?ts)$/.test(entry.name)
      ) {
        files.push(full);
      }
    }
  };
  for (const r of roots) walk(r);
  return [...new Set(files)].sort();
}

function resolveEntryPath(cwd: string, rawEntry: string): string {
  const candidate = resolve(cwd, rawEntry);
  if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  for (const ext of [".js", ".cjs", ".mjs", ".ts", ".mts"]) {
    const withExt = candidate + ext;
    if (existsSync(withExt) && statSync(withExt).isFile()) return withExt;
  }
  for (const idx of ["index.js", "index.cjs", "index.mjs", "index.ts"]) {
    const withIdx = join(candidate, idx);
    if (existsSync(withIdx) && statSync(withIdx).isFile()) return withIdx;
  }
  return candidate;
}

/** Create an executable `node` shim script inside `binDir` that routes all
 * `node` / `#!/usr/bin/env node` invocations through this Tint native launcher. */
export function writeTintNodeShim(
  binDir: string,
  options: {
    readonly repoRoot: string;
    readonly cacheDir: string;
    readonly hostNodePath?: string;
  },
): string {
  mkdirSync(binDir, { recursive: true });
  mkdirSync(options.cacheDir, { recursive: true });
  const shimPath = join(binDir, "node");
  const launcherPath = resolve(options.repoRoot, "tools/tint-node-shim.ts");
  const hostNode = options.hostNodePath ?? process.execPath;
  const script = `#!/usr/bin/env bash
set -euo pipefail
export TINT_SHIM_REPO_ROOT=${JSON.stringify(options.repoRoot)}
export TINT_SHIM_CACHE_DIR=${JSON.stringify(options.cacheDir)}
export TINT_SHIM_NODE_PATH=${JSON.stringify(shimPath)}
exec ${JSON.stringify(hostNode)} --max-old-space-size=8192 ${JSON.stringify(launcherPath)} "$@"
`;
  writeFileSync(shimPath, script, { encoding: "utf8", mode: 0o755 });
  chmodSync(shimPath, 0o755);
  return shimPath;
}

function compileAndRunEntry(
  entryFile: string,
  scriptArgs: readonly string[],
  requires: readonly string[],
  repoRoot: string,
  cacheDir: string,
): number {
  const prevCwd = process.cwd();
  let actualEntry = entryFile;
  let tempDir: string | undefined;

  if (requires.length > 0) {
    tempDir = mkdtempSync(join(tmpdir(), "tint-node-req-"));
    actualEntry = join(tempDir, "entry.cjs");
    const lines = requires.map((r) => `require(${JSON.stringify(r)});`);
    lines.push(`require(${JSON.stringify(entryFile)});`);
    writeFileSync(actualEntry, lines.join("\n") + "\n", "utf8");
  }

  try {
    // Tint's compiler resolves runtime modules relative to repoRoot.
    process.chdir(repoRoot);
    const target = nativeFixtureTarget();
    const host = createNodeFileHost();
    const loaded = loadEntrySourceGraph(host, actualEntry, {
      target,
      mappings: [],
    });
    if (!loaded.ok) {
      process.stderr.write(`tint-node compile error: ${loaded.error}\n`);
      return 2;
    }

    const hash = createHash("sha256");
    hash.update(target.name);
    hash.update("\0");
    hash.update(loaded.value.entryId);
    for (const mod of loaded.value.modules) {
      hash.update("\0");
      hash.update(mod.id);
      hash.update("\0");
      hash.update(String(mod.module.end));
    }
    if (existsSync(actualEntry)) {
      hash.update("\0");
      hash.update(readFileSync(actualEntry));
    }
    const key = hash.digest("hex").slice(0, 24);
    const cachedBin = join(cacheDir, `tint-bin-${key}`);

    let binaryPath = cachedBin;
    if (!existsSync(cachedBin)) {
      const prepared = prepareHostedFixture(
        'import "./entry";\n',
        `citgm-node-${key}`,
        [["./entry", loaded.value.entryId]],
        loaded.value.modules,
        [],
        [],
        {
          managedBytes: 512 * 1024 * 1024,
          allocationCapacity: 4 * 1024 * 1024,
          stackBytes: 8 * 1024 * 1024,
          nodeEventLoop: true,
          threaded: true,
          optimization: "none",
        },
      );
      mkdirSync(cacheDir, { recursive: true });
      const bytes = readFileSync(prepared);
      writeFileSync(cachedBin, bytes, { mode: 0o755 });
      chmodSync(cachedBin, 0o755);
      rmSync(dirname(prepared), { recursive: true, force: true });
      binaryPath = cachedBin;
    }

    process.chdir(prevCwd);
    const execResult = spawnSync(binaryPath, [entryFile, ...scriptArgs], {
      cwd: prevCwd,
      stdio: "inherit",
      env: process.env,
    });
    if (execResult.error) {
      process.stderr.write(
        `tint-node exec error: ${execResult.error.message}\n`,
      );
      return 1;
    }
    if (execResult.signal) {
      process.stderr.write(
        `tint-node terminated by signal ${execResult.signal}\n`,
      );
      return 128;
    }
    return execResult.status ?? 1;
  } catch (err: unknown) {
    process.chdir(prevCwd);
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`tint-node error: ${msg}\n`);
    return 2;
  } finally {
    process.chdir(prevCwd);
    if (tempDir !== undefined) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

function main(): void {
  const args = process.argv.slice(2);
  const parsed = parseNodeCliArgs(args);
  const repoRoot =
    process.env.TINT_SHIM_REPO_ROOT ??
    resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const cacheDir =
    process.env.TINT_SHIM_CACHE_DIR ??
    resolve(repoRoot, ".tint-bootstrap/citgm/bin-cache");

  if (parsed.mode === "version") {
    process.stdout.write(`${process.version}\n`);
    process.exit(0);
  }
  if (parsed.mode === "help") {
    process.stdout.write("tint-node native execution shim\n");
    process.exit(0);
  }

  const cwd = process.cwd();
  if (parsed.mode === "eval" || parsed.mode === "print") {
    const dir = mkdtempSync(join(tmpdir(), "tint-node-eval-"));
    try {
      const file = join(dir, "eval.cjs");
      const body =
        parsed.mode === "print"
          ? `console.log(${parsed.code ?? "undefined"});\n`
          : `${parsed.code ?? ""}\n`;
      writeFileSync(file, body, "utf8");
      const code = compileAndRunEntry(
        file,
        parsed.scriptArgs,
        parsed.requires,
        repoRoot,
        cacheDir,
      );
      process.exit(code);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  if (parsed.mode === "test") {
    const files = discoverNodeTestFiles(cwd, parsed.testTargets);
    if (files.length === 0) {
      process.stderr.write("tint-node --test: no test files discovered\n");
      process.exit(1);
    }
    let exitCode = 0;
    for (const file of files) {
      const code = compileAndRunEntry(
        file,
        [],
        parsed.requires,
        repoRoot,
        cacheDir,
      );
      if (code !== 0) exitCode = code;
    }
    process.exit(exitCode);
  }

  const rawEntry = parsed.entry!;
  const resolved = resolveEntryPath(cwd, rawEntry);
  if (!existsSync(resolved)) {
    process.stderr.write(`tint-node: cannot find module '${rawEntry}'\n`);
    process.exit(1);
  }
  const realEntry = realpathSync(resolved);
  const ext = extname(realEntry);
  let targetFile = realEntry;
  let tempFile: string | undefined;
  // Many `node_modules/.bin/*` scripts have no file extension (`#!/usr/bin/env node`).
  // Mirror them next to the real target so relative `require()` calls resolve against
  // the package's own directory tree just like Node.js.
  if (
    ext !== ".js" &&
    ext !== ".cjs" &&
    ext !== ".mjs" &&
    ext !== ".ts" &&
    ext !== ".mts"
  ) {
    const content = readFileSync(realEntry, "utf8").replace(/^#!.*\r?\n/, "");
    const looksEsm = /^\s*(?:import|export)\s/m.test(content);
    tempFile = join(
      dirname(realEntry),
      `.tint-entry-${process.pid}-${Date.now()}${looksEsm ? ".mjs" : ".cjs"}`,
    );
    writeFileSync(tempFile, content, "utf8");
    targetFile = tempFile;
  }
  try {
    const code = compileAndRunEntry(
      targetFile,
      parsed.scriptArgs,
      parsed.requires,
      repoRoot,
      cacheDir,
    );
    process.exit(code);
  } finally {
    if (tempFile !== undefined) {
      rmSync(tempFile, { force: true });
    }
  }
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
