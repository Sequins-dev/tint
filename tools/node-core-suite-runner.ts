import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FileHost } from "@tint/platform/files/service";
import { loadEntrySourceGraph } from "../packages/compiler/dist/cli.js";
import {
  buildNativeCompatBinary,
  ensureSparseCheckout,
} from "./compat-harness-helpers.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";
import { createNodeFileHost } from "./node-file-host.ts";

export interface NodeCoreCategorySpec {
  readonly prefix: string;
  readonly nodeEventLoop: boolean;
  readonly dir?: string;
  readonly allowV8OrVm?: boolean;
  readonly allowChildProcess?: boolean;
  readonly allowEsm?: boolean;
  /** When true, exclude files already matched by sibling categories in the same `dir`. */
  readonly excludeCovered?: boolean;
}

export interface NodeCoreManifest {
  readonly source: string;
  readonly repoUrl: string;
  readonly tag: string;
  readonly commit: string;
  readonly defaultCheckoutDir: string;
  readonly sparsePaths: readonly string[];
  readonly categories: Readonly<Record<string, NodeCoreCategorySpec>>;
}

export interface NodeCoreFileClassification {
  readonly file: string;
  readonly category: string;
  readonly dir?: string;
  readonly runnable: boolean;
  readonly skipReason?: string;
}

export interface NodeCoreFileOutcome {
  readonly file: string;
  readonly category: string;
  readonly status:
    | "pass"
    | "fail"
    | "load-error"
    | "compile-error"
    | "crash"
    | "timeout"
    | "skipped";
  readonly skipReason?: string;
  readonly error?: string;
}

export interface NodeCoreCategoryReport {
  readonly category: string;
  readonly totalDiscovered: number;
  readonly runnable: number;
  readonly skipped: number;
  readonly skipBreakdown: Readonly<Record<string, number>>;
  readonly passed: number;
  readonly failed: number;
  readonly buildMs: number;
  readonly outcomes: readonly NodeCoreFileOutcome[];
}

const here = dirname(fileURLToPath(import.meta.url));
export const defaultNodeCoreManifestPath = resolve(
  here,
  "node-core-manifest.json",
);

export function loadNodeCoreManifest(
  manifestPath = defaultNodeCoreManifestPath,
): NodeCoreManifest {
  return JSON.parse(readFileSync(manifestPath, "utf8")) as NodeCoreManifest;
}

/** Deterministically select a balanced shard of categories (1-based index). */
export function selectNodeCoreShard(
  categories: readonly string[],
  shardIndex: number,
  shardTotal: number,
): string[] {
  if (
    !Number.isInteger(shardIndex) ||
    !Number.isInteger(shardTotal) ||
    shardTotal < 1 ||
    shardIndex < 1 ||
    shardIndex > shardTotal
  ) {
    throw new Error(
      `Invalid shard ${shardIndex}/${shardTotal}; expected 1 <= index <= total`,
    );
  }
  return categories.filter((_, i) => i % shardTotal === shardIndex - 1);
}

function matchesNodeCoreCategoryFile(file: string, prefix: string): boolean {
  return (
    (file.startsWith(prefix + "-") ||
      file === prefix + ".js" ||
      file === prefix + ".mjs" ||
      file === prefix + ".cjs") &&
    (file.endsWith(".js") || file.endsWith(".mjs") || file.endsWith(".cjs"))
  );
}

/** Mechanically classify Node.js `test/*` tests
 * to separate public-API tests from internal/CLI/V8-specific tests while
 * keeping every file in the inventory denominator. */
export function discoverNodeCoreCategoryFiles(
  nodeTestsRoot: string,
  category: string,
  spec: NodeCoreCategorySpec,
  manifest?: NodeCoreManifest,
): NodeCoreFileClassification[] {
  const relDir = spec.dir ?? "test/parallel";
  const testDir = resolve(nodeTestsRoot, relDir);
  if (!existsSync(testDir)) return [];
  const siblingPrefixes: string[] = [];
  if (spec.excludeCovered && manifest !== undefined) {
    for (const [otherName, otherSpec] of Object.entries(manifest.categories)) {
      if (otherName === category || otherSpec.excludeCovered) continue;
      if ((otherSpec.dir ?? "test/parallel") !== relDir) continue;
      siblingPrefixes.push(otherSpec.prefix);
    }
  }
  const files = readdirSync(testDir)
    .filter(
      (f) =>
        matchesNodeCoreCategoryFile(f, spec.prefix) &&
        !siblingPrefixes.some((p) => matchesNodeCoreCategoryFile(f, p)),
    )
    .sort((a, b) => a.localeCompare(b));

  const out: NodeCoreFileClassification[] = [];
  for (const file of files) {
    const source = readFileSync(resolve(testDir, file), "utf8");
    let skipReason: string | undefined;
    if (
      /--expose-internals|require\(["']internal\/|from\s+["']internal\/|process\.binding|internalBinding/.test(
        source,
      )
    ) {
      skipReason = "excluded-internals";
    } else if (/^\/\/\s*Flags:\s*\S/m.test(source)) {
      skipReason = "excluded-node-flags";
    } else if (/process\.execPath/.test(source)) {
      skipReason = "excluded-cli-spawn";
    } else if (/inspector|\bgc\s*\(/.test(source)) {
      skipReason = "excluded-v8-or-vm";
    } else if (
      /require\(["'](?:node:)?domain["']\)|from\s+["'](?:node:)?domain["']/.test(
        source,
      )
    ) {
      skipReason = "excluded-deprecated-domain";
    } else if (
      /common\/wpt|common\/internet|common\/dns|common\/shared-lib-util|common\/benchmark|common\/inspector/.test(
        source,
      )
    ) {
      skipReason = "excluded-common-helper-or-fixture";
    }
    out.push({
      file,
      category,
      ...(relDir === "test/parallel" ? {} : { dir: relDir }),
      runnable: skipReason === undefined,
      ...(skipReason === undefined ? {} : { skipReason }),
    });
  }
  return out;
}

/** Lightweight public-API implementation of Node's `test/common` helpers so
 * unchanged `require('../common')` calls in `test/parallel/*.js` execute
 * natively without dragging in Node's internal-heavy `test/common/index.js`. */
const nodeCommonShimSource = `'use strict';
const assert = require('node:assert');
const os = require('node:os');
const process = require('node:process');

const g = globalThis;
function getCalls() {
  if (!g.__tintNodeMustCalls) g.__tintNodeMustCalls = [];
  return g.__tintNodeMustCalls;
}
function noop() {}

function mustCall(fn, exact) {
  if (typeof fn !== 'function') {
    exact = fn;
    fn = noop;
  }
  if (exact === undefined) exact = 1;
  const entry = { fn, exact, actual: 0, minimum: -1, name: fn.name || '<anonymous>' };
  getCalls().push(entry);
  return function mustCallWrapper() {
    entry.actual++;
    return fn.apply(this, arguments);
  };
}

function mustCallAtLeast(fn, minimum) {
  if (typeof fn !== 'function') {
    minimum = fn;
    fn = noop;
  }
  if (minimum === undefined) minimum = 1;
  const entry = { fn, exact: -1, actual: 0, minimum, name: fn.name || '<anonymous>' };
  getCalls().push(entry);
  return function mustCallAtLeastWrapper() {
    entry.actual++;
    return fn.apply(this, arguments);
  };
}

function mustNotCall(msg) {
  return function mustNotCallWrapper() {
    assert.fail(typeof msg === 'function' ? msg() : (msg || 'function should not have been called'));
  };
}

function mustSucceed(fn, exact) {
  return mustCall(function(err) {
    assert.ifError(err);
    if (typeof fn === 'function') {
      const rest = [];
      for (let i = 1; i < arguments.length; i++) rest.push(arguments[i]);
      return fn.apply(this, rest);
    }
  }, exact);
}

function expectsError(validator, exact) {
  return mustCall(function(err) {
    assert.throws(() => { throw err; }, validator);
  }, exact);
}

function __resetMustCalls() {
  g.__tintNodeMustCalls = [];
}

function __verifyMustCalls() {
  const calls = getCalls();
  for (let i = 0; i < calls.length; i++) {
    const c = calls[i];
    if (c.exact >= 0 && c.actual !== c.exact) {
      throw new Error('mustCall(' + c.name + '): expected ' + c.exact + ' call(s), got ' + c.actual);
    }
    if (c.minimum >= 0 && c.actual < c.minimum) {
      throw new Error('mustCallAtLeast(' + c.name + '): expected at least ' + c.minimum + ' call(s), got ' + c.actual);
    }
  }
}

const isWindows = process.platform === 'win32';
const isMacOS = process.platform === 'darwin';
const isLinux = process.platform === 'linux';
const isAIX = false;
const isIBMi = false;
const isSunOS = false;
const isFreeBSD = false;
const isOpenBSD = false;
const isDumbTerminal = true;

module.exports = {
  mustCall,
  mustCallAtLeast,
  mustNotCall,
  mustSucceed,
  expectsError,
  mustNotMutateObjectDeep(obj) { return obj; },
  hasCrypto: true,
  hasIntl: true,
  hasIPv6: true,
  hasMultiLocalhost: false,
  isWindows,
  isMacOS,
  isOSX: isMacOS,
  isLinux,
  isAIX,
  isIBMi,
  isSunOS,
  isFreeBSD,
  isOpenBSD,
  isDumbTerminal,
  localhostIPv4: '127.0.0.1',
  localhostIPv6: '::1',
  PORT: 0,
  PIPE: os.tmpdir() + '/tint-node-test-' + process.pid + '.sock',
  platformTimeout(ms) { return ms; },
  allowGlobals() {},
  expectWarning() {},
  printSkipMessage() {},
  skip(msg) { throw Object.assign(new Error('SKIP: ' + String(msg || '')), { __tintSkip: true }); },
  invalidArgTypeHelper(input) {
    if (input == null) return ' Received ' + String(input);
    if (typeof input === 'function' && input.name) return ' Received function ' + input.name;
    if (typeof input === 'object') return ' Received an instance of ' + (input.constructor && input.constructor.name ? input.constructor.name : 'Object');
    return ' Received type ' + typeof input;
  },
  __resetMustCalls,
  __verifyMustCalls,
};
`;

const nodeCommonTmpdirShimSource = `'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const process = require('node:process');

const tmpPath = path.join(os.tmpdir(), 'tint-node-core-tmp-' + String(process.pid));
function refresh() {
  try { fs.rmSync(tmpPath, { recursive: true, force: true }); } catch {}
  fs.mkdirSync(tmpPath, { recursive: true });
}
module.exports = {
  path: tmpPath,
  refresh,
  resolve() {
    const parts = [tmpPath];
    for (let i = 0; i < arguments.length; i++) parts.push(arguments[i]);
    return path.resolve.apply(path, parts);
  },
  hasEnoughSpace() { return true; },
};
`;

const nodeCommonEsmShimSource = `import common from './index.js';
export const mustCall = common.mustCall;
export const mustCallAtLeast = common.mustCallAtLeast;
export const mustNotCall = common.mustNotCall;
export const mustSucceed = common.mustSucceed;
export const expectsError = common.expectsError;
export const mustNotMutateObjectDeep = common.mustNotMutateObjectDeep;
export const hasCrypto = common.hasCrypto;
export const hasIntl = common.hasIntl;
export const hasIPv6 = common.hasIPv6;
export const hasMultiLocalhost = common.hasMultiLocalhost;
export const isWindows = common.isWindows;
export const isMacOS = common.isMacOS;
export const isOSX = common.isOSX;
export const isLinux = common.isLinux;
export const isAIX = common.isAIX;
export const isIBMi = common.isIBMi;
export const isSunOS = common.isSunOS;
export const isFreeBSD = common.isFreeBSD;
export const isOpenBSD = common.isOpenBSD;
export const isDumbTerminal = common.isDumbTerminal;
export const localhostIPv4 = common.localhostIPv4;
export const localhostIPv6 = common.localhostIPv6;
export const PORT = common.PORT;
export const PIPE = common.PIPE;
export const platformTimeout = common.platformTimeout;
export const allowGlobals = common.allowGlobals;
export const expectWarning = common.expectWarning;
export const printSkipMessage = common.printSkipMessage;
export const skip = common.skip;
export const invalidArgTypeHelper = common.invalidArgTypeHelper;
export default common;
`;

const nodeCommonTmpdirEsmShimSource = `import tmpdir from './tmpdir.js';
export const path = tmpdir.path;
export const refresh = tmpdir.refresh;
export const resolve = tmpdir.resolve;
export const hasEnoughSpace = tmpdir.hasEnoughSpace;
export default tmpdir;
`;

function makeCommonFixturesShimSource(fixturesDir: string): string {
  return `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const fixturesDir = ${JSON.stringify(fixturesDir)};

function fixturesPath() {
  const parts = [fixturesDir];
  for (let i = 0; i < arguments.length; i++) parts.push(arguments[i]);
  return path.join.apply(path, parts);
}

function fileURL() {
  return pathToFileURL(fixturesPath.apply(null, arguments));
}

function readSync(args, enc) {
  const p = Array.isArray(args) ? fixturesPath.apply(null, args) : fixturesPath(args);
  return fs.readFileSync(p, enc);
}

function readKey(key, enc) {
  return readSync(['keys', key], enc);
}

module.exports = {
  fixturesDir,
  path: fixturesPath,
  fileURL,
  readSync,
  readKey,
};
`;
}

const nodeCommonFixturesEsmShimSource = `import fixtures from './fixtures.js';
export const fixturesDir = fixtures.fixturesDir;
export const path = fixtures.path;
export const fileURL = fixtures.fileURL;
export const readSync = fixtures.readSync;
export const readKey = fixtures.readKey;
export default fixtures;
`;

const nodeCommonTlsShimSource = `'use strict';
const fixtures = require('./fixtures');
module.exports = {
  readKey: fixtures.readKey,
  keys: {
    agent1: {
      key: fixtures.readKey('agent1-key.pem'),
      cert: fixtures.readKey('agent1-cert.pem'),
      ca: fixtures.readKey('ca1-cert.pem'),
    },
  },
};
`;

/** Wrap a FileHost so `test/common/index.js`, `test/common/index.mjs`,
 * `test/common/tmpdir.js`, `test/common/fixtures.{js,mjs}`, and
 * `test/common/tls.js` resolve transparently to our in-memory shim bytes
 * without touching a single byte of the checked-out upstream `nodejs/node` files. */
function createShimmedNodeTestHost(
  baseHost: FileHost<number>,
  nodeTestsRoot: string,
): FileHost<number> {
  const realRoot = resolve(nodeTestsRoot);
  const overrides = new Map<string, Uint8Array>();
  const enc = new TextEncoder();
  const commonIndex = resolve(realRoot, "test/common/index.js");
  const commonIndexMjs = resolve(realRoot, "test/common/index.mjs");
  const commonTmpdir = resolve(realRoot, "test/common/tmpdir.js");
  const commonTmpdirMjs = resolve(realRoot, "test/common/tmpdir.mjs");
  const commonFixtures = resolve(realRoot, "test/common/fixtures.js");
  const commonFixturesMjs = resolve(realRoot, "test/common/fixtures.mjs");
  const commonTls = resolve(realRoot, "test/common/tls.js");
  const rootPkgJson = resolve(realRoot, "package.json");
  overrides.set(commonIndex, enc.encode(nodeCommonShimSource));
  overrides.set(commonIndexMjs, enc.encode(nodeCommonEsmShimSource));
  overrides.set(commonTmpdir, enc.encode(nodeCommonTmpdirShimSource));
  overrides.set(commonTmpdirMjs, enc.encode(nodeCommonTmpdirEsmShimSource));
  overrides.set(
    commonFixtures,
    enc.encode(
      makeCommonFixturesShimSource(resolve(realRoot, "test/fixtures")),
    ),
  );
  overrides.set(commonFixturesMjs, enc.encode(nodeCommonFixturesEsmShimSource));
  overrides.set(commonTls, enc.encode(nodeCommonTlsShimSource));
  // Prevent module-format detection from walking up into Tint's root package.json
  // (`"type": "module"`) when sparse checkout omits upstream nodejs/node's package.json.
  overrides.set(rootPkgJson, enc.encode('{"type":"commonjs"}\n'));

  const virtualHandles = new Map<
    number,
    { readonly bytes: Uint8Array; offset: number }
  >();
  let nextVirtualHandle = -100000;

  return {
    openRead(path: string) {
      const normalized = resolve(path);
      const bytes = overrides.get(normalized);
      if (bytes !== undefined) {
        const handle = nextVirtualHandle--;
        virtualHandles.set(handle, { bytes, offset: 0 });
        return { ok: true, value: handle };
      }
      return baseHost.openRead(path);
    },
    createTemporary: baseHost.createTemporary,
    read(handle: number, destination: Uint8Array) {
      const v = virtualHandles.get(handle);
      if (v !== undefined) {
        const remaining = v.bytes.length - v.offset;
        if (remaining <= 0) return { ok: true, value: 0 };
        const count = Math.min(remaining, destination.length);
        destination.set(v.bytes.subarray(v.offset, v.offset + count), 0);
        v.offset += count;
        return { ok: true, value: count };
      }
      return baseHost.read(handle, destination);
    },
    write: baseHost.write,
    setPermissions: baseHost.setPermissions,
    close(handle: number) {
      if (virtualHandles.has(handle)) {
        virtualHandles.delete(handle);
        return { ok: true, value: undefined };
      }
      return baseHost.close(handle);
    },
    replace: baseHost.replace,
    remove: baseHost.remove,
    ...(baseHost.readLink === undefined ? {} : { readLink: baseHost.readLink }),
  };
}

export function runNodeCoreBatchNative(options: {
  readonly nodeTestsRoot: string;
  readonly label: string;
  readonly files: readonly NodeCoreFileClassification[];
  readonly nodeEventLoop: boolean;
  readonly relDir?: string;
  readonly timeoutMs?: number;
}): { readonly buildMs: number; readonly outcomes: NodeCoreFileOutcome[] } {
  const relDir = options.relDir ?? options.files[0]?.dir ?? "test/parallel";
  const testDir = resolve(options.nodeTestsRoot, relDir);
  const tempEntryPath = resolve(
    testDir,
    `.tint-node-core-batch-${options.label.replace(/[^a-zA-Z0-9_-]/g, "-")}.cjs`,
  );

  // Filter out any individual test that fails static loading so one unresolvable
  // helper doesn't block the rest of the batch.
  const target = nativeFixtureTarget();
  const shimmedHost = createShimmedNodeTestHost(
    createNodeFileHost(),
    options.nodeTestsRoot,
  );
  const loadErrors = new Map<string, string>();
  const loadable: NodeCoreFileClassification[] = [];

  for (const item of options.files) {
    const probe = loadEntrySourceGraph(
      shimmedHost,
      resolve(testDir, item.file),
      { target, mappings: [] },
    );
    if (!probe.ok) {
      loadErrors.set(item.file, probe.error);
    } else {
      loadable.push(item);
    }
  }

  if (loadable.length === 0) {
    return {
      buildMs: 0,
      outcomes: options.files.map((item) => ({
        file: item.file,
        category: item.category,
        status: "load-error",
        error: loadErrors.get(item.file) ?? "not loadable",
      })),
    };
  }

  const compileErrors = new Map<string, string>();
  let activeLoadable = [...loadable];
  let built: ReturnType<typeof buildNativeCompatBinary> | undefined;
  let totalBuildMs = 0;

  while (activeLoadable.length > 0 && built === undefined) {
    const entriesCode = activeLoadable
      .map(
        (item, i) =>
          `  { index: ${i}, file: ${JSON.stringify(item.file)}, category: ${JSON.stringify(item.category)}, run: function() { return ${item.file.endsWith(".mjs") ? `import(${JSON.stringify("./" + item.file)})` : `require(${JSON.stringify("./" + item.file)})`}; } },`,
      )
      .join("\n");

    const entrySource = `'use strict';
const process = require('node:process');
const common = require('../common');

const tests = [
${entriesCode}
];

async function runAll() {
  const startArg = process.argv[1];
  const start = startArg !== undefined ? Math.max(0, Number(startArg) || 0) : 0;
  for (let i = start; i < tests.length; i++) {
    const item = tests[i];
    console.log('NODE_TEST_START:' + String(i) + ':' + item.file);
    common.__resetMustCalls();
    let status = 'pass';
    let errMsg = '';
    try {
      const ret = item.run();
      if (ret && typeof ret.then === 'function') await ret;
      // Flush microtasks + a short macrotask turn so async callbacks settle.
      await Promise.resolve();
      await Promise.resolve();
      if (typeof setTimeout === 'function') {
        await new Promise((r) => setTimeout(r, 10));
      }
      common.__verifyMustCalls();
    } catch (err) {
      if (err && typeof err === 'object' && err.__tintSkip === true) {
        status = 'skipped';
        errMsg = err.message || 'skipped';
      } else {
        status = 'fail';
        errMsg = err && typeof err === 'object' && err.message
          ? (err.name ? err.name + ': ' : '') + String(err.message)
          : String(err);
      }
    }
    console.log('NODE_TEST_RESULT:' + JSON.stringify({
      file: item.file,
      category: item.category,
      status,
      error: errMsg,
    }));
  }
}

runAll().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
`;

    writeFileSync(tempEntryPath, entrySource, "utf8");
    const loaded = loadEntrySourceGraph(shimmedHost, tempEntryPath, {
      target,
      mappings: [],
    });
    rmSync(tempEntryPath, { force: true });

    if (!loaded.ok) {
      for (const item of activeLoadable) {
        loadErrors.set(item.file, loaded.error);
      }
      break;
    }

    try {
      built = buildNativeCompatBinary({
        name: `node-core-${options.label.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
        entrySource: 'import "./entry";\n',
        entryMappings: [["./entry", loaded.value.entryId]],
        extraModules: loaded.value.modules,
        nodeEventLoop: options.nodeEventLoop || loaded.value.usesNodeEventLoop,
        threaded: options.nodeEventLoop || loaded.value.usesNodeEventLoop,
        managedBytes: 512 * 1024 * 1024,
        allocationCapacity: 4 * 1024 * 1024,
        timeoutMs: options.timeoutMs ?? 60000,
        optimization: "none",
      });
      totalBuildMs += built.buildMs;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      let culprits = activeLoadable.filter((item) => msg.includes(item.file));
      if (culprits.length === 0) {
        const modMatch = /"module":"([^"]+)"/.exec(msg);
        if (modMatch?.[1]) {
          const badMod = modMatch[1];
          // Find every test module whose direct dependency map references `badMod`.
          const modDeps = new Map<string, readonly string[]>();
          for (const m of loaded.value.modules) {
            modDeps.set(m.id, [...m.dependencies.values()]);
          }
          const reachesBad = (startId: string): boolean => {
            const seen = new Set<string>();
            const stack = [startId];
            while (stack.length > 0) {
              const cur = stack.pop()!;
              if (cur === badMod) return true;
              if (seen.has(cur)) continue;
              seen.add(cur);
              for (const dep of modDeps.get(cur) ?? []) {
                if (dep === badMod) return true;
                if (!seen.has(dep)) stack.push(dep);
              }
            }
            return false;
          };
          culprits = activeLoadable.filter((item) => {
            const abs = resolve(testDir, item.file);
            return reachesBad(abs) || reachesBad(`$cjs-factory:${abs}`);
          });
        }
      }
      if (culprits.length > 0 && culprits.length < activeLoadable.length) {
        const culpritSet = new Set(culprits.map((c) => c.file));
        for (const c of culprits) {
          compileErrors.set(c.file, msg.slice(0, 400));
          console.log(
            `  [compile-error] isolating ${c.file}: ${msg.slice(0, 140)}`,
          );
        }
        activeLoadable = activeLoadable.filter((i) => !culpritSet.has(i.file));
        continue;
      }
      for (const item of activeLoadable) {
        compileErrors.set(item.file, msg.slice(0, 400));
      }
      break;
    }
  }

  const parsedByFile = new Map<string, NodeCoreFileOutcome>();
  if (built !== undefined) {
    try {
      let cursor = 0;
      while (cursor < activeLoadable.length) {
        const res = built.run([String(cursor)], options.timeoutMs ?? 60000);
        let lastStarted = cursor;
        for (const line of res.stdout.split(/\r?\n/)) {
          if (line.startsWith("NODE_TEST_START:")) {
            const rest = line.slice("NODE_TEST_START:".length);
            const colon = rest.indexOf(":");
            if (colon > 0) {
              const idxNum = Number(rest.slice(0, colon));
              if (Number.isInteger(idxNum)) lastStarted = idxNum;
            }
          } else if (line.startsWith("NODE_TEST_RESULT:")) {
            const data = JSON.parse(line.slice("NODE_TEST_RESULT:".length)) as {
              file: string;
              category: string;
              status: "pass" | "fail" | "skipped";
              error: string;
            };
            parsedByFile.set(data.file, {
              file: data.file,
              category: data.category,
              status: data.status,
              ...(data.error ? { error: data.error } : {}),
            });
          }
        }
        while (
          cursor < activeLoadable.length &&
          parsedByFile.has(activeLoadable[cursor]!.file)
        ) {
          cursor++;
        }
        if (cursor >= activeLoadable.length) break;
        const failedIdx = Math.max(cursor, lastStarted);
        const failedItem = activeLoadable[failedIdx];
        if (failedItem !== undefined && !parsedByFile.has(failedItem.file)) {
          parsedByFile.set(failedItem.file, {
            file: failedItem.file,
            category: failedItem.category,
            status: res.kind === "timed-out" ? "timeout" : "crash",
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
  }

  const outcomes: NodeCoreFileOutcome[] = [];
  for (const item of options.files) {
    const loadErr = loadErrors.get(item.file);
    if (loadErr !== undefined) {
      outcomes.push({
        file: item.file,
        category: item.category,
        status: "load-error",
        error: loadErr,
      });
      continue;
    }
    const compileErr = compileErrors.get(item.file);
    if (compileErr !== undefined) {
      outcomes.push({
        file: item.file,
        category: item.category,
        status: "compile-error",
        error: compileErr,
      });
      continue;
    }
    outcomes.push(
      parsedByFile.get(item.file) ?? {
        file: item.file,
        category: item.category,
        status: "crash",
        error: "missing outcome",
      },
    );
  }
  return { buildMs: totalBuildMs, outcomes };
}

function main(): void {
  const manifest = loadNodeCoreManifest();
  const args = process.argv.slice(2);
  let nodeTestsRoot = resolve(manifest.defaultCheckoutDir);
  const selectedCats: string[] = [];
  let reportPath: string | undefined;
  let limit: number | undefined;
  let batchSize = 80;
  let listOnly = false;
  let shardSpec: { readonly index: number; readonly total: number } | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--node-tests" && args[i + 1])
      nodeTestsRoot = resolve(args[++i]!);
    else if (arg === "--category" && args[i + 1]) selectedCats.push(args[++i]!);
    else if (arg === "--report" && args[i + 1])
      reportPath = resolve(args[++i]!);
    else if (arg === "--limit" && args[i + 1]) limit = Number(args[++i]!);
    else if (arg === "--batch" && args[i + 1]) batchSize = Number(args[++i]!);
    else if (arg === "--shard" && args[i + 1]) {
      const m = /^(\d+)\/(\d+)$/.exec(args[++i]!);
      if (!m) {
        throw new Error(
          "--shard must be formatted as <index>/<total> (1-based)",
        );
      }
      shardSpec = { index: Number(m[1]), total: Number(m[2]) };
    } else if (arg === "--list") listOnly = true;
  }

  ensureSparseCheckout({
    repoUrl: manifest.repoUrl,
    commit: manifest.commit,
    targetDir: nodeTestsRoot,
    sparsePaths: manifest.sparsePaths,
  });

  const baseCatNames =
    selectedCats.length === 0 || selectedCats.includes("all")
      ? Object.keys(manifest.categories)
      : selectedCats;
  const catNames =
    shardSpec !== undefined
      ? selectNodeCoreShard(baseCatNames, shardSpec.index, shardSpec.total)
      : baseCatNames;

  if (listOnly) {
    for (const name of catNames) {
      const spec = manifest.categories[name];
      if (!spec) throw new Error(`Unknown Node core category: ${name}`);
      const items = discoverNodeCoreCategoryFiles(
        nodeTestsRoot,
        name,
        spec,
        manifest,
      );
      const runnable = items.filter((i) => i.runnable).length;
      console.log(
        `${name.padEnd(20)} total=${String(items.length).padEnd(4)} runnable=${String(runnable).padEnd(4)} skipped=${items.length - runnable}`,
      );
    }
    return;
  }

  const infoByCat = new Map<
    string,
    {
      readonly all: readonly NodeCoreFileClassification[];
      readonly runnable: readonly NodeCoreFileClassification[];
      readonly skipped: readonly NodeCoreFileClassification[];
    }
  >();
  const runnableByDir = new Map<string, NodeCoreFileClassification[]>();
  let anyEventLoop = false;

  for (const name of catNames) {
    const spec = manifest.categories[name];
    if (!spec) throw new Error(`Unknown Node core category: ${name}`);
    const all = discoverNodeCoreCategoryFiles(
      nodeTestsRoot,
      name,
      spec,
      manifest,
    );
    const skipped = all.filter((i) => !i.runnable);
    let runnable = all.filter((i) => i.runnable);
    if (limit !== undefined) runnable = runnable.slice(0, limit);
    infoByCat.set(name, { all, runnable, skipped });
    const relDir = spec.dir ?? "test/parallel";
    let bucket = runnableByDir.get(relDir);
    if (bucket === undefined) {
      bucket = [];
      runnableByDir.set(relDir, bucket);
    }
    bucket.push(...runnable);
    if (spec.nodeEventLoop) anyEventLoop = true;
  }

  const outcomeByKey = new Map<string, NodeCoreFileOutcome>();
  let totalBuildMs = 0;
  let batchIndex = 0;
  for (const [relDir, dirRunnable] of runnableByDir) {
    for (let i = 0; i < dirRunnable.length; i += batchSize) {
      batchIndex += 1;
      const chunk = dirRunnable.slice(i, i + batchSize);
      const label =
        catNames.length === 1 ? catNames[0]! : `combined-${batchIndex}`;
      console.log(
        `\n=== Compiling Node core batch "${label}" (${chunk.length} files, ${relDir}) ===`,
      );
      const { buildMs, outcomes } = runNodeCoreBatchNative({
        nodeTestsRoot,
        label,
        files: chunk,
        relDir,
        nodeEventLoop: anyEventLoop,
      });
      totalBuildMs += buildMs;
      for (const o of outcomes) outcomeByKey.set(`${o.category}:${o.file}`, o);
    }
  }

  const reports: NodeCoreCategoryReport[] = [];
  for (const name of catNames) {
    const info = infoByCat.get(name)!;
    const skipBreakdown: Record<string, number> = {};
    const outcomes: NodeCoreFileOutcome[] = info.skipped.map((item) => {
      const reason = item.skipReason ?? "excluded";
      skipBreakdown[reason] = (skipBreakdown[reason] ?? 0) + 1;
      return {
        file: item.file,
        category: name,
        status: "skipped",
        skipReason: reason,
      };
    });
    for (const item of info.runnable) {
      const found = outcomeByKey.get(`${name}:${item.file}`);
      if (found !== undefined) outcomes.push(found);
    }
    let passed = 0;
    let failed = 0;
    for (const o of outcomes) {
      if (o.status === "pass") passed++;
      else if (o.status !== "skipped") failed++;
    }
    const report: NodeCoreCategoryReport = {
      category: name,
      totalDiscovered: info.all.length,
      runnable: info.runnable.length,
      skipped: info.skipped.length,
      skipBreakdown,
      passed,
      failed,
      buildMs: totalBuildMs,
      outcomes,
    };
    reports.push(report);
    console.log(
      `[NODE ${name.padEnd(20)}] passed: ${report.passed}/${report.runnable} (${report.skipped} excluded / ${report.totalDiscovered} total)`,
    );
  }

  const summary = {
    source: manifest.source,
    nodeTag: manifest.tag,
    nodeCommit: manifest.commit,
    generatedAt: new Date().toISOString(),
    categories: reports,
  };
  if (reportPath !== undefined) {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(summary, null, 2) + "\n", "utf8");
    console.log(`\nWrote Node core report: ${reportPath}`);
  }
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
