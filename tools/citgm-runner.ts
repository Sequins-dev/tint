import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEntrySourceGraph } from "../packages/compiler/dist/cli.js";
import {
  buildNativeCompatBinary,
  ensureSparseCheckout,
} from "./compat-harness-helpers.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";
import { createNodeFileHost } from "./node-file-host.ts";

export type CitgmAdapter = "assert" | "tape" | "tap" | "mocha";

export interface CitgmPackageSpec {
  readonly repoUrl: string;
  readonly commit: string;
  readonly adapter: CitgmAdapter;
  readonly testFiles?: readonly string[];
  readonly testDir?: string;
  readonly excludePatterns?: readonly string[];
  readonly nodeEventLoop: boolean;
}

export interface CitgmManifest {
  readonly source: string;
  readonly citgmRepoUrl: string;
  readonly citgmCommit: string;
  readonly defaultWorkDir: string;
  readonly catalogClassification: {
    readonly totalPackages: number;
    readonly nativeAddons: readonly string[];
    readonly wasm: readonly string[];
    readonly heavyRunnersOrCli: readonly string[];
  };
  readonly packages: Readonly<Record<string, CitgmPackageSpec>>;
}

export interface CitgmFileOutcome {
  readonly file: string;
  readonly status: "pass" | "fail" | "load-error" | "crash" | "timeout";
  readonly passedCases: number;
  readonly failedCases: number;
  readonly failures: readonly string[];
  readonly error?: string;
}

export interface CitgmPackageReport {
  readonly package: string;
  readonly commit: string;
  readonly adapter: CitgmAdapter;
  readonly totalFiles: number;
  readonly filesPassed: number;
  readonly filesFailed: number;
  readonly casesPassed: number;
  readonly casesFailed: number;
  readonly buildMs: number;
  readonly outcomes: readonly CitgmFileOutcome[];
}

const here = dirname(fileURLToPath(import.meta.url));
export const defaultCitgmManifestPath = resolve(here, "citgm-manifest.json");

export function loadCitgmManifest(
  manifestPath = defaultCitgmManifestPath,
): CitgmManifest {
  return JSON.parse(readFileSync(manifestPath, "utf8")) as CitgmManifest;
}

/** Lightweight CJS shim for `tape` backed by `node:assert`, so unchanged
 * upstream CITGM tests that `require('tape')` run natively in-process. */
const tapeShimSource = `'use strict';
const assert = require('node:assert');
const g = globalThis;
function getState() {
  if (!g.__tintCitgmState) {
    g.__tintCitgmState = { passed: 0, failed: 0, failures: [], pending: [] };
  }
  return g.__tintCitgmState;
}
function makeT(name, state) {
  let ended = false;
  let planned = -1;
  let count = 0;
  let resolveEnd;
  const donePromise = new Promise((r) => { resolveEnd = r; });
  function record(ok, msg) {
    count++;
    if (ok) {
      state.passed++;
    } else {
      state.failed++;
      if (state.failures.length < 25) state.failures.push(name + ': ' + String(msg || 'assertion failed'));
    }
    if (planned >= 0 && count >= planned && !ended) {
      ended = true;
      resolveEnd();
    }
  }
  const t = {
    plan(n) { planned = n; if (n === 0 && !ended) { ended = true; resolveEnd(); } },
    end(err) {
      if (err) record(false, err && err.message ? err.message : String(err));
      if (!ended) { ended = true; resolveEnd(); }
    },
    pass(msg) { record(true, msg); },
    fail(msg) { record(false, msg || 'fail'); },
    ok(v, msg) { record(Boolean(v), msg || 'expected truthy'); },
    true(v, msg) { record(Boolean(v), msg || 'expected truthy'); },
    assert(v, msg) { record(Boolean(v), msg || 'expected truthy'); },
    notOk(v, msg) { record(!v, msg || 'expected falsy'); },
    false(v, msg) { record(!v, msg || 'expected falsy'); },
    notok(v, msg) { record(!v, msg || 'expected falsy'); },
    error(err, msg) { record(!err, msg || (err && err.message ? err.message : String(err))); },
    ifError(err, msg) { t.error(err, msg); },
    ifErr(err, msg) { t.error(err, msg); },
    iferror(err, msg) { t.error(err, msg); },
    equal(a, b, msg) { record(a === b || (Number.isNaN(a) && Number.isNaN(b)), msg || ('expected ' + String(a) + ' === ' + String(b))); },
    equals(a, b, msg) { t.equal(a, b, msg); },
    isEqual(a, b, msg) { t.equal(a, b, msg); },
    strictEqual(a, b, msg) { t.equal(a, b, msg); },
    strictEquals(a, b, msg) { t.equal(a, b, msg); },
    is(a, b, msg) { t.equal(a, b, msg); },
    notEqual(a, b, msg) { record(a !== b, msg || ('expected ' + String(a) + ' !== ' + String(b))); },
    notEquals(a, b, msg) { t.notEqual(a, b, msg); },
    notStrictEqual(a, b, msg) { t.notEqual(a, b, msg); },
    isNotEqual(a, b, msg) { t.notEqual(a, b, msg); },
    isNot(a, b, msg) { t.notEqual(a, b, msg); },
    deepEqual(a, b, msg) {
      try { assert.deepStrictEqual(a, b); record(true, msg); }
      catch (e) { record(false, msg || (e && e.message ? e.message : 'deepEqual failed')); }
    },
    deepEquals(a, b, msg) { t.deepEqual(a, b, msg); },
    isEquivalent(a, b, msg) { t.deepEqual(a, b, msg); },
    same(a, b, msg) { t.deepEqual(a, b, msg); },
    deepLooseEqual(a, b, msg) {
      try { assert.deepEqual(a, b); record(true, msg); }
      catch (e) { record(false, msg || (e && e.message ? e.message : 'deepLooseEqual failed')); }
    },
    looseEqual(a, b, msg) { t.deepLooseEqual(a, b, msg); },
    notDeepEqual(a, b, msg) {
      try { assert.notDeepStrictEqual(a, b); record(true, msg); }
      catch (e) { record(false, msg || 'notDeepEqual failed'); }
    },
    notSame(a, b, msg) { t.notDeepEqual(a, b, msg); },
    throws(fn, expected, msg) {
      try {
        if (expected !== undefined) assert.throws(fn, expected);
        else assert.throws(fn);
        record(true, msg);
      } catch (e) {
        record(false, msg || (e && e.message ? e.message : 'throws failed'));
      }
    },
    doesNotThrow(fn, msg) {
      try { fn(); record(true, msg); }
      catch (e) { record(false, msg || (e && e.message ? e.message : 'unexpected throw')); }
    },
    match(str, re, msg) {
      record(typeof str === 'string' && re.test(str), msg || 'match failed');
    },
    doesNotMatch(str, re, msg) {
      record(typeof str === 'string' && !re.test(str), msg || 'doesNotMatch failed');
    },
    comment() {},
    test(subName, subCb) {
      if (typeof subName === 'function') { subCb = subName; subName = 'subtest'; }
      runTest(name + ' > ' + subName, subCb);
    },
    _done: donePromise,
  };
  return t;
}
function runTest(name, opts, cb) {
  if (typeof name === 'function') { cb = name; name = 'anonymous'; opts = {}; }
  else if (typeof opts === 'function') { cb = opts; opts = {}; }
  if (typeof cb !== 'function') return;
  const state = getState();
  const p = (async () => {
    const t = makeT(String(name), state);
    try {
      const res = cb(t);
      if (res && typeof res.then === 'function') {
        await res;
        t.end();
      } else {
        await Promise.race([
          t._done,
          new Promise((r) => setTimeout(r, 3000)),
        ]);
      }
    } catch (err) {
      t.end(err);
    }
  })();
  state.pending.push(p);
}
runTest.skip = function skip() {};
runTest.only = runTest;
runTest.test = runTest;
module.exports = runTest;
`;

/** Lightweight CJS shim for `tap` backed by `node:assert`. */
const tapShimSource = `'use strict';
const assert = require('node:assert');
const g = globalThis;
function getState() {
  if (!g.__tintCitgmState) {
    g.__tintCitgmState = { passed: 0, failed: 0, failures: [], pending: [] };
  }
  return g.__tintCitgmState;
}
function tapMatches(found, wanted) {
  if (wanted === Number) return typeof found === 'number';
  if (wanted === String) return typeof found === 'string';
  if (wanted === Boolean) return typeof found === 'boolean';
  if (wanted === Function) return typeof found === 'function';
  if (wanted === Array) return Array.isArray(found);
  if (wanted === RegExp) return found instanceof RegExp;
  if (wanted === Object) return found !== null && typeof found === 'object';
  if (typeof wanted === 'function') return found instanceof wanted;
  if (wanted instanceof RegExp) return typeof found === 'string' && wanted.test(found);
  if (typeof wanted === 'string' && typeof found === 'string') return found.indexOf(wanted) !== -1;
  if (wanted && typeof wanted === 'object') {
    if (!found || typeof found !== 'object') return false;
    if (Array.isArray(wanted)) {
      if (!Array.isArray(found) || found.length !== wanted.length) return false;
      for (let i = 0; i < wanted.length; i++) {
        if (!tapMatches(found[i], wanted[i])) return false;
      }
      return true;
    }
    for (const k of Object.keys(wanted)) {
      if (!tapMatches(found[k], wanted[k])) return false;
    }
    return true;
  }
  return found === wanted || (Number.isNaN(found) && Number.isNaN(wanted));
}
function makeTapT(name) {
  let ended = false;
  let planned = -1;
  let resolveEnd;
  const donePromise = new Promise((r) => { resolveEnd = r; });
  const base = {
    plan(n) { planned = n; },
    end() { if (!ended) { ended = true; resolveEnd(); } },
    pass(msg) { getState().passed++; },
    fail(msg) {
      const s = getState();
      s.failed++;
      if (s.failures.length < 25) s.failures.push(name + ': ' + String(msg || 'fail'));
    },
    ok(v, msg) { v ? base.pass(msg) : base.fail(msg || 'expected ok'); },
    notOk(v, msg) { !v ? base.pass(msg) : base.fail(msg || 'expected notOk'); },
    equal(a, b, msg) { (a === b || (Number.isNaN(a) && Number.isNaN(b))) ? base.pass(msg) : base.fail(msg || ('expected ' + String(a) + ' === ' + String(b))); },
    strictEqual(a, b, msg) { base.equal(a, b, msg); },
    equals(a, b, msg) { base.equal(a, b, msg); },
    is(a, b, msg) { base.equal(a, b, msg); },
    not(a, b, msg) { (a !== b) ? base.pass(msg) : base.fail(msg || ('expected ' + String(a) + ' !== ' + String(b))); },
    notEqual(a, b, msg) { base.not(a, b, msg); },
    notStrictEqual(a, b, msg) { base.not(a, b, msg); },
    same(a, b, msg) { try { assert.deepEqual(a, b); base.pass(msg); } catch (e) { base.fail(msg || e.message); } },
    strictSame(a, b, msg) { try { assert.deepStrictEqual(a, b); base.pass(msg); } catch (e) { base.fail(msg || e.message); } },
    notSame(a, b, msg) { try { assert.notDeepEqual(a, b); base.pass(msg); } catch (e) { base.fail(msg || e.message); } },
    has(found, wanted, msg) {
      if (wanted && typeof wanted === 'object' && found && typeof found === 'object') {
        let ok = true;
        for (const k of Object.keys(wanted)) {
          if (found[k] !== wanted[k]) ok = false;
        }
        base.ok(ok, msg || 'has failed');
      } else {
        base.equal(found, wanted, msg);
      }
    },
    throws(fn, expected, msg) {
      try {
        if (typeof expected === 'string') assert.throws(fn);
        else if (expected !== undefined) assert.throws(fn, expected);
        else assert.throws(fn);
        base.pass(msg);
      } catch (e) { base.fail(msg || e.message); }
    },
    doesNotThrow(fn, msg) { try { fn(); base.pass(msg); } catch (e) { base.fail(msg || e.message); } },
    match(a, b, msg) {
      base.ok(tapMatches(a, b), msg || ('match failed: ' + String(a) + ' vs ' + String(b)));
    },
    notMatch(a, b, msg) {
      base.ok(!tapMatches(a, b), msg || ('notMatch failed: ' + String(a) + ' vs ' + String(b)));
    },
    type(val, typ, msg) {
      if (typeof typ === 'string') base.equal(typeof val, typ, msg);
      else if (typeof typ === 'function') base.ok(val instanceof typ, msg || 'instanceof failed');
      else base.pass(msg);
    },
    teardown() {},
    comment() {},
    test(subName, opts, cb) {
      if (typeof subName === 'function') { cb = subName; subName = 'subtest'; }
      else if (typeof opts === 'function') { cb = opts; }
      return runTap(name + ' > ' + String(subName), cb);
    },
    _done: donePromise,
  };
  return base;
}
function runTap(name, opts, cb) {
  if (typeof name === 'function') { cb = name; name = 'tap'; }
  else if (typeof opts === 'function') { cb = opts; }
  if (typeof cb !== 'function') return Promise.resolve();
  const state = getState();
  const p = (async () => {
    const t = makeTapT(String(name));
    try {
      const res = cb(t);
      if (res && typeof res.then === 'function') {
        await res;
      } else {
        await Promise.race([t._done, Promise.resolve()]);
      }
    } catch (err) {
      t.fail(err && err.message ? err.message : String(err));
    }
  })();
  state.pending.push(p);
  return p;
}
const rootT = makeTapT('root');
rootT.test = runTap;
rootT.skip = () => Promise.resolve();
rootT.only = runTap;
module.exports = rootT;
`;

function ensurePackageCheckout(
  workDir: string,
  name: string,
  spec: CitgmPackageSpec,
): string {
  const pkgDir = resolve(workDir, name);
  ensureSparseCheckout({
    repoUrl: spec.repoUrl,
    commit: spec.commit,
    targetDir: pkgDir,
    sparsePaths: ["/*"],
  });

  // Install runtime dependencies (only if package.json declares non-empty `dependencies`).
  // Use `npm install` rather than `pnpm install` so it never walks up to Tint's
  // root `pnpm-workspace.yaml` or blocks on an interactive workspace prompt.
  const pkgJsonPath = resolve(pkgDir, "package.json");
  const depsMarker = resolve(pkgDir, "node_modules/.tint-deps-installed");
  if (existsSync(pkgJsonPath)) {
    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
      dependencies?: Record<string, string>;
    };
    const depCount = Object.keys(pkgJson.dependencies ?? {}).length;
    if (depCount > 0 && !existsSync(depsMarker)) {
      execFileSync(
        "npm",
        [
          "install",
          "--omit=dev",
          "--ignore-scripts",
          "--no-package-lock",
          "--no-audit",
          "--no-fund",
        ],
        { cwd: pkgDir, stdio: ["ignore", "pipe", "pipe"] },
      );
      mkdirSync(resolve(pkgDir, "node_modules"), { recursive: true });
      writeFileSync(depsMarker, "ok\n", "utf8");
    }
  }

  // Install lightweight in-process test-runner shims inside `.tint-bootstrap/citgm/<pkg>/node_modules`
  // when needed by upstream test files (`tape` / `tap`).
  if (spec.adapter === "tape" || spec.adapter === "tap") {
    const tapeDir = resolve(pkgDir, "node_modules/tape");
    mkdirSync(tapeDir, { recursive: true });
    writeFileSync(
      resolve(tapeDir, "package.json"),
      JSON.stringify({ name: "tape", main: "index.js" }),
      "utf8",
    );
    writeFileSync(resolve(tapeDir, "index.js"), tapeShimSource, "utf8");
  }
  if (spec.adapter === "tap") {
    const tapDir = resolve(pkgDir, "node_modules/tap");
    mkdirSync(tapDir, { recursive: true });
    writeFileSync(
      resolve(tapDir, "package.json"),
      JSON.stringify({ name: "tap", main: "index.js" }),
      "utf8",
    );
    writeFileSync(resolve(tapDir, "index.js"), tapShimSource, "utf8");
  }

  return pkgDir;
}

function discoverPackageTestFiles(
  pkgDir: string,
  spec: CitgmPackageSpec,
): string[] {
  if (spec.testFiles !== undefined) {
    return spec.testFiles.filter((f) => existsSync(resolve(pkgDir, f)));
  }
  const dir = resolve(pkgDir, spec.testDir ?? "test");
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  function walk(cur: string): void {
    const entries = readdirSync(cur, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const full = resolve(cur, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (
        entry.name.endsWith(".js") ||
        entry.name.endsWith(".cjs") ||
        entry.name.endsWith(".mjs")
      ) {
        const rel = relative(pkgDir, full).replaceAll("\\", "/");
        const excluded = (spec.excludePatterns ?? []).some((pat) =>
          rel.includes(pat),
        );
        if (!excluded) found.push(rel);
      }
    }
  }
  walk(dir);
  return found;
}

export function runCitgmPackage(options: {
  readonly workDir: string;
  readonly name: string;
  readonly spec: CitgmPackageSpec;
  readonly limit?: number;
}): CitgmPackageReport {
  const pkgDir = ensurePackageCheckout(
    options.workDir,
    options.name,
    options.spec,
  );
  let testFiles = discoverPackageTestFiles(pkgDir, options.spec);
  if (options.limit !== undefined)
    testFiles = testFiles.slice(0, options.limit);

  // Generate a temporary static test runner inside the gitignored checkout dir
  // so `loadEntrySourceGraph(...)` automatically discovers every test file
  // and its dependencies lazily without modifying any upstream file!
  const runnerFile = resolve(pkgDir, ".tint-citgm-entry.cjs");
  const testEntriesCode = testFiles
    .map(
      (f, i) =>
        `  { index: ${i}, file: ${JSON.stringify(f)}, load: function() { return require(${JSON.stringify("./" + f)}); } },`,
    )
    .join("\n");

  const entryScript = `'use strict';
const process = require('node:process');
const g = globalThis;

// Mocha-compatible BDD hooks for packages using describe/it/before/after
const mochaSuites = [];
let currentSuite = null;
function ensureSuite(name) {
  const suite = { name, tests: [], befores: [], afters: [], beforeEachs: [], afterEachs: [], children: [] };
  if (currentSuite) currentSuite.children.push(suite);
  else mochaSuites.push(suite);
  return suite;
}
g.describe = function describe(name, fn) {
  const prev = currentSuite;
  currentSuite = ensureSuite(String(name));
  try { fn(); } finally { currentSuite = prev; }
};
g.context = g.describe;
g.describe.skip = function() {};
g.describe.only = g.describe;
g.it = function it(name, fn) {
  if (!fn) return;
  const target = currentSuite || ensureSuite('root');
  target.tests.push({ name: String(name), fn });
};
g.specify = g.it;
g.it.skip = function() {};
g.it.only = g.it;
g.before = function before(fn) { (currentSuite || ensureSuite('root')).befores.push(fn); };
g.after = function after(fn) { (currentSuite || ensureSuite('root')).afters.push(fn); };
g.beforeEach = function beforeEach(fn) { (currentSuite || ensureSuite('root')).beforeEachs.push(fn); };
g.afterEach = function afterEach(fn) { (currentSuite || ensureSuite('root')).afterEachs.push(fn); };

function callHookOrTest(fn) {
  if (fn.length >= 1) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = typeof setTimeout === 'function'
        ? setTimeout(() => { if (!settled) { settled = true; reject(new Error('test timeout (2500ms)')); } }, 2500)
        : undefined;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined && typeof clearTimeout === 'function') clearTimeout(timer);
        if (err) reject(err); else resolve();
      };
      try {
        const res = fn(done);
        if (res && typeof res.then === 'function') res.then(() => done(), done);
      } catch (e) { done(e); }
    });
  }
  try {
    const res = fn();
    if (res && typeof res.then === 'function') return res;
    return Promise.resolve();
  } catch (e) {
    return Promise.reject(e);
  }
}

async function runMochaSuite(suite, prefix, inheritedBeforeEach, inheritedAfterEach, state) {
  const fullPrefix = prefix ? prefix + ' > ' + suite.name : suite.name;
  for (const h of suite.befores) await callHookOrTest(h);
  const bEach = inheritedBeforeEach.concat(suite.beforeEachs);
  const aEach = suite.afterEachs.concat(inheritedAfterEach);
  for (const tc of suite.tests) {
    try {
      for (const h of bEach) await callHookOrTest(h);
      await callHookOrTest(tc.fn);
      for (const h of aEach) await callHookOrTest(h);
      state.passed++;
    } catch (err) {
      state.failed++;
      if (state.failures.length < 25) {
        state.failures.push(fullPrefix + ' > ' + tc.name + ': ' + (err && err.message ? err.message : String(err)));
      }
    }
  }
  for (const child of suite.children) {
    await runMochaSuite(child, fullPrefix, bEach, aEach, state);
  }
  for (const h of suite.afters) await callHookOrTest(h);
}

const files = [
${testEntriesCode}
];

async function runAll() {
  const startArg = process.argv[1];
  const start = startArg !== undefined ? Math.max(0, Number(startArg) || 0) : 0;
  const savedObjectCreate = Object.create;
  for (let i = start; i < files.length; i++) {
    const item = files[i];
    // Isolate each test file's CJS module cache (matching tap/tape/mocha per-file execution)
    // while keeping our lightweight test-runner shims loaded.
    if (require.cache) {
      for (const k of Object.keys(require.cache)) {
        if (k.indexOf('/node_modules/tap/') === -1 && k.indexOf('/node_modules/tape/') === -1 && k.indexOf('.tint-citgm-entry.cjs') === -1) {
          delete require.cache[k];
        }
      }
    }
    Object.create = savedObjectCreate;
    console.log('CITGM_START:' + String(i) + ':' + item.file);
    mochaSuites.length = 0;
    currentSuite = null;
    const state = { passed: 0, failed: 0, failures: [], pending: [] };
    g.__tintCitgmState = state;
    try {
      item.load();
      while (state.pending.length > 0) {
        const batch = state.pending.splice(0);
        await Promise.all(batch);
      }
      for (const suite of mochaSuites) {
        await runMochaSuite(suite, '', [], [], state);
      }
      if (state.passed === 0 && state.failed === 0) {
        state.passed = 1;
      }
    } catch (err) {
      state.failed++;
      state.failures.push(err && err.message ? err.message : String(err));
    } finally {
      Object.create = savedObjectCreate;
    }
    console.log('CITGM_RESULT:' + JSON.stringify({
      file: item.file,
      passed: state.passed,
      failed: state.failed,
      failures: state.failures,
    }));
  }
}

runAll()
  .then(() => {
    process.exit(process.exitCode || 0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
`;
  writeFileSync(runnerFile, entryScript, "utf8");

  const target = nativeFixtureTarget();
  const host = createNodeFileHost();
  const loaded = loadEntrySourceGraph(host, runnerFile, {
    target,
    mappings: [],
  });
  rmSync(runnerFile, { force: true });

  if (!loaded.ok) {
    return {
      package: options.name,
      commit: options.spec.commit,
      adapter: options.spec.adapter,
      totalFiles: testFiles.length,
      filesPassed: 0,
      filesFailed: testFiles.length,
      casesPassed: 0,
      casesFailed: 0,
      buildMs: 0,
      outcomes: testFiles.map((file) => ({
        file,
        status: "load-error",
        passedCases: 0,
        failedCases: 0,
        failures: [],
        error: loaded.error,
      })),
    };
  }

  const built = buildNativeCompatBinary({
    name: `citgm-${options.name.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
    entrySource: 'import "./entry";\n',
    entryMappings: [["./entry", loaded.value.entryId]],
    extraModules: loaded.value.modules,
    nodeEventLoop: options.spec.nodeEventLoop || loaded.value.usesNodeEventLoop,
    threaded: options.spec.nodeEventLoop || loaded.value.usesNodeEventLoop,
    managedBytes: 512 * 1024 * 1024,
    allocationCapacity: 4 * 1024 * 1024,
    timeoutMs: 180000,
    optimization: "none",
  });

  const parsedByFile = new Map<string, CitgmFileOutcome>();
  try {
    let cursor = 0;
    while (cursor < testFiles.length) {
      const res = built.run([String(cursor)], 180000);
      let lastStarted = cursor;
      for (const line of res.stdout.split(/\r?\n/)) {
        if (line.startsWith("CITGM_START:")) {
          const rest = line.slice("CITGM_START:".length);
          const colon = rest.indexOf(":");
          if (colon > 0) {
            const idxNum = Number(rest.slice(0, colon));
            if (Number.isInteger(idxNum)) lastStarted = idxNum;
          }
        } else if (line.startsWith("CITGM_RESULT:")) {
          const data = JSON.parse(line.slice("CITGM_RESULT:".length)) as {
            file: string;
            passed: number;
            failed: number;
            failures: string[];
          };
          parsedByFile.set(data.file, {
            file: data.file,
            status: data.failed === 0 ? "pass" : "fail",
            passedCases: data.passed,
            failedCases: data.failed,
            failures: data.failures,
          });
        }
      }
      while (
        cursor < testFiles.length &&
        parsedByFile.has(testFiles[cursor]!)
      ) {
        cursor++;
      }
      if (cursor >= testFiles.length) break;
      const failedIdx = Math.max(cursor, lastStarted);
      const failedFile = testFiles[failedIdx];
      if (failedFile !== undefined && !parsedByFile.has(failedFile)) {
        parsedByFile.set(failedFile, {
          file: failedFile,
          status: res.kind === "timed-out" ? "timeout" : "crash",
          passedCases: 0,
          failedCases: 1,
          failures: [],
          error:
            res.kind === "exited"
              ? `exited ${res.status}: ${res.stderr.trim().slice(0, 300)}`
              : `${res.kind}: ${res.stderr.trim().slice(0, 300)}`,
        });
      }
      cursor = failedIdx + 1;
    }
  } finally {
    built.dispose();
  }

  const outcomes = testFiles.map(
    (file): CitgmFileOutcome =>
      parsedByFile.get(file) ?? {
        file,
        status: "crash",
        passedCases: 0,
        failedCases: 0,
        failures: [],
        error: "missing outcome",
      },
  );
  let filesPassed = 0;
  let filesFailed = 0;
  let casesPassed = 0;
  let casesFailed = 0;
  for (const o of outcomes) {
    if (o.status === "pass") filesPassed++;
    else filesFailed++;
    casesPassed += o.passedCases;
    casesFailed += o.failedCases;
  }

  return {
    package: options.name,
    commit: options.spec.commit,
    adapter: options.spec.adapter,
    totalFiles: testFiles.length,
    filesPassed,
    filesFailed,
    casesPassed,
    casesFailed,
    buildMs: built.buildMs,
    outcomes,
  };
}

function main(): void {
  const manifest = loadCitgmManifest();
  const args = process.argv.slice(2);
  let workDir = resolve(manifest.defaultWorkDir);
  const selected: string[] = [];
  let reportPath: string | undefined;
  let limit: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--dir" && args[i + 1]) workDir = resolve(args[++i]!);
    else if (arg === "--pkg" && args[i + 1]) selected.push(args[++i]!);
    else if (arg === "--report" && args[i + 1])
      reportPath = resolve(args[++i]!);
    else if (arg === "--limit" && args[i + 1]) limit = Number(args[++i]!);
  }

  const names =
    selected.length === 0 || selected.includes("all")
      ? Object.keys(manifest.packages)
      : selected;

  const reports: CitgmPackageReport[] = [];
  for (const name of names) {
    const spec = manifest.packages[name];
    if (!spec) throw new Error(`Unknown CITGM package: ${name}`);
    console.log(`\n=== CITGM package: ${name} (${spec.adapter}) ===`);
    const report = runCitgmPackage({
      workDir,
      name,
      spec,
      ...(limit === undefined ? {} : { limit }),
    });
    reports.push(report);
    console.log(
      `[CITGM ${name.padEnd(14)}] files: ${report.filesPassed}/${report.totalFiles} pass, cases: ${report.casesPassed}/${report.casesPassed + report.casesFailed} pass, build: ${(report.buildMs / 1000).toFixed(1)}s`,
    );
    for (const o of report.outcomes) {
      if (o.status !== "pass") {
        console.log(
          `  [${o.status}] ${o.file} (${o.passedCases} pass, ${o.failedCases} fail)${o.error ? " — " + o.error.slice(0, 120) : o.failures[0] ? " — " + o.failures[0].slice(0, 120) : ""}`,
        );
      }
    }
  }

  const summary = {
    source: manifest.source,
    citgmCommit: manifest.citgmCommit,
    catalogClassification: manifest.catalogClassification,
    generatedAt: new Date().toISOString(),
    packages: reports,
  };
  if (reportPath !== undefined) {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(summary, null, 2) + "\n", "utf8");
    console.log(`\nWrote CITGM report: ${reportPath}`);
  }
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
