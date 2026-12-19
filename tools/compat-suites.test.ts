import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { parse as parseYaml } from "yaml";
import { selectCitgmShard } from "./citgm-full.ts";
import { loadCitgmManifest } from "./citgm-runner.ts";
import {
  mergeFullCitgmReports,
  mergeNodeCoreReports,
  summarizeCompatReport,
  type FullCitgmReportJson,
  type NodeCoreReportJson,
} from "./compat-ci-summary.ts";
import { wrapScriptAsEsmModule } from "./compat-harness-helpers.ts";
import {
  COMPARATIVE_GROUPS,
  formatComparativeMarkdown,
  geometricMean,
  mergeComparativeReports,
  summarizeSamples,
  type ComparativeReport,
} from "./comparative-bench.ts";
import {
  discoverNodeCoreCategoryFiles,
  loadNodeCoreManifest,
  selectNodeCoreShard,
} from "./node-core-suite-runner.ts";
import { parseNodeCliArgs } from "./tint-node-shim.ts";
import {
  loadWptManifest,
  parseWptMeta,
  resolveWptScriptPath,
} from "./wpt-wintertc.ts";
import { expandWptSubTemplate, startWptTestServer } from "./wpt-test-server.ts";
import { buildTest262ShardEntries } from "./test262-shard-manifest.ts";

const sha40 = /^[0-9a-f]{40}$/;

test("compatibility suite manifests pin commits and fetch on demand without git submodules", () => {
  assert.equal(
    existsSync(resolve(".gitmodules")),
    false,
    "compatibility suites must not use git submodules",
  );

  const wpt = loadWptManifest();
  assert.match(wpt.commit, sha40);
  assert.ok(wpt.defaultCheckoutDir.startsWith(".tint-bootstrap/"));
  assert.ok(Object.keys(wpt.slices).length >= 15);
  assert.ok(wpt.sparsePaths.includes("/resources/testharness.js"));

  const citgm = loadCitgmManifest();
  assert.match(citgm.citgmCommit, sha40);
  assert.ok(citgm.defaultWorkDir.startsWith(".tint-bootstrap/"));
  assert.ok(citgm.catalogClassification.totalPackages >= 70);
  for (const [name, pkg] of Object.entries(citgm.packages)) {
    assert.match(
      pkg.commit,
      sha40,
      `CITGM package ${name} commit must be 40-hex SHA`,
    );
  }

  const nodeCore = loadNodeCoreManifest();
  assert.match(nodeCore.commit, sha40);
  assert.ok(nodeCore.defaultCheckoutDir.startsWith(".tint-bootstrap/"));
  assert.ok(Object.keys(nodeCore.categories).length >= 15);
  assert.ok(nodeCore.sparsePaths.includes("/test/parallel"));
});

test("parseWptMeta and resolveWptScriptPath parse WPT headers accurately", () => {
  const meta = parseWptMeta(`
// META: global=window,worker,shadowrealm
// META: title=Encoding smoke
// META: timeout=long
// META: script=/common/utils.js
// META: script=./resources/helper.js
// META: variant=?a=1
// META: variant=?b=2
test(() => {}, "ok");
`);
  assert.deepEqual(meta.globals, ["window", "worker", "shadowrealm"]);
  assert.equal(meta.title, "Encoding smoke");
  assert.equal(meta.timeout, "long");
  assert.deepEqual(meta.scripts, ["/common/utils.js", "./resources/helper.js"]);
  assert.deepEqual(meta.variants, ["?a=1", "?b=2"]);

  const root = "/tmp/fake-wpt";
  assert.equal(
    resolveWptScriptPath(
      root,
      "encoding/textdecoder.any.js",
      "/common/utils.js",
    ),
    resolve(root, "common/utils.js"),
  );
  assert.equal(
    resolveWptScriptPath(
      root,
      "encoding/textdecoder.any.js",
      "./resources/helper.js",
    ),
    resolve(root, "encoding/resources/helper.js"),
  );
});

test("wrapScriptAsEsmModule preserves classic sloppy vs strict script semantics", () => {
  // Classic sloppy-mode script using `with` (illegal in ES modules, legal in scripts).
  const sloppy = wrapScriptAsEsmModule(
    "test-sloppy.js",
    "var o = { x: 1 }; with (o) { x = 2; }\n",
    ["self"],
  );
  assert.equal(sloppy.ok, true);
  if (sloppy.ok) {
    assert.equal(sloppy.module.id, "test-sloppy.js");
    assert.equal(sloppy.module.module.statements.length, 1);
    assert.equal(sloppy.module.module.statements[0]?.kind, "variable");
  }

  const strict = wrapScriptAsEsmModule(
    "test-strict.js",
    '"use strict"; const y = 42;\n',
    ["self", "fetch"],
  );
  assert.equal(strict.ok, true);
  if (strict.ok) {
    assert.equal(strict.module.id, "test-strict.js");
    assert.equal(strict.module.module.statements.length, 1);
  }
});

test("discoverNodeCoreCategoryFiles separates public-API tests from internal/CLI/V8 tests while keeping all in denominator", () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-node-core-classify-"));
  try {
    const parallel = join(dir, "test/parallel");
    mkdirSync(parallel, { recursive: true });

    writeFileSync(
      join(parallel, "test-demo-public.js"),
      "'use strict';\nconst assert = require('node:assert');\nassert.strictEqual(1, 1);\n",
    );
    writeFileSync(
      join(parallel, "test-demo-internals.js"),
      "// Flags: --expose-internals\nconst { kState } = require('internal/demo');\n",
    );
    writeFileSync(
      join(parallel, "test-demo-flags.js"),
      "// Flags: --pending-deprecation\nrequire('../common');\n",
    );
    writeFileSync(
      join(parallel, "test-demo-spawn.js"),
      "const { spawnSync } = require('node:child_process');\nspawnSync(process.execPath, ['-e', '1']);\n",
    );
    writeFileSync(
      join(parallel, "test-demo-vm.js"),
      "const vm = require('node:vm');\nvm.runInNewContext('1 + 1');\n",
    );
    writeFileSync(
      join(parallel, "test-demo-inspector.js"),
      "const inspector = require('node:inspector');\ninspector.url();\n",
    );
    writeFileSync(
      join(parallel, "test-demo-domain.js"),
      "const domain = require('domain');\ndomain.create();\n",
    );
    writeFileSync(
      join(parallel, "test-demo-fixture.js"),
      "const fixtures = require('../common/fixtures');\nfixtures.path('a');\n",
    );
    writeFileSync(
      join(parallel, "test-demo-internet.js"),
      "const internet = require('../common/internet');\ninternet.addresses;\n",
    );
    writeFileSync(
      join(parallel, "test-demo-esm.mjs"),
      "import '../common/index.mjs';\n",
    );

    const results = discoverNodeCoreCategoryFiles(dir, "demo", {
      prefix: "test-demo",
      nodeEventLoop: false,
    });
    assert.equal(
      results.length,
      10,
      "every discovered file stays in the denominator",
    );

    const byFile = new Map(results.map((r) => [r.file, r]));
    assert.equal(byFile.get("test-demo-public.js")?.runnable, true);
    assert.equal(
      byFile.get("test-demo-fixture.js")?.runnable,
      true,
      "common/fixtures is now shimmed and runnable",
    );
    assert.equal(
      byFile.get("test-demo-vm.js")?.runnable,
      true,
      "node:vm is now runnable by default",
    );
    assert.equal(
      byFile.get("test-demo-esm.mjs")?.runnable,
      true,
      "ESM .mjs tests are now runnable by default",
    );
    assert.equal(
      byFile.get("test-demo-internals.js")?.skipReason,
      "excluded-internals",
    );
    assert.equal(
      byFile.get("test-demo-flags.js")?.skipReason,
      "excluded-node-flags",
    );
    assert.equal(
      byFile.get("test-demo-spawn.js")?.skipReason,
      "excluded-cli-spawn",
    );
    assert.equal(
      byFile.get("test-demo-inspector.js")?.skipReason,
      "excluded-v8-or-vm",
    );
    assert.equal(
      byFile.get("test-demo-domain.js")?.skipReason,
      "excluded-deprecated-domain",
    );
    assert.equal(
      byFile.get("test-demo-internet.js")?.skipReason,
      "excluded-common-helper-or-fixture",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("daily CI workflow is valid YAML with WPT, extra WPT, CITGM, Node core, and full Test262 jobs using pinned actions", () => {
  assert.equal(
    existsSync(resolve(".github/workflows/weekly.yml")),
    false,
    "weekly.yml should be replaced by daily.yml",
  );
  const workflowText = readFileSync(
    resolve(".github/workflows/daily.yml"),
    "utf8",
  );
  const parsed = parseYaml(workflowText) as {
    on?: {
      schedule?: { cron: string }[];
      workflow_dispatch?: {
        inputs?: { suite?: { options?: string[] } };
      };
    };
    jobs?: Record<string, { runs_on?: string; "runs-on"?: string }>;
  };
  assert.ok(
    Array.isArray(parsed.on?.schedule) &&
      parsed.on.schedule.some((s) => s.cron === "0 8 * * *"),
    "daily.yml must run on a daily cron schedule",
  );
  assert.ok(parsed.on?.workflow_dispatch !== undefined);
  const suiteOptions =
    parsed.on?.workflow_dispatch?.inputs?.suite?.options ?? [];
  for (const opt of [
    "all",
    "wpt",
    "wpt-extended",
    "wpt-extra",
    "citgm",
    "citgm-full",
    "node-core",
    "test262",
  ]) {
    assert.ok(
      suiteOptions.includes(opt),
      `daily.yml workflow_dispatch suite input must include "${opt}"`,
    );
  }
  assert.ok(parsed.jobs?.["wpt-wintertc"] !== undefined);
  assert.ok(parsed.jobs?.["wpt-wintertc-extended"] !== undefined);
  assert.ok(parsed.jobs?.["wpt-extra"] !== undefined);
  assert.ok(parsed.jobs?.["citgm"] !== undefined);
  assert.ok(parsed.jobs?.["citgm-full"] !== undefined);
  assert.ok(parsed.jobs?.["citgm-full-summary"] !== undefined);
  assert.ok(parsed.jobs?.["node-core"] !== undefined);
  assert.ok(parsed.jobs?.["test262-full"] !== undefined);
  // Every external action in daily.yml must be SHA-pinned, matching ci.yml conventions.
  for (const match of workflowText.matchAll(/uses:\s*([^\s#]+)/g)) {
    const ref = match[1]!;
    if (ref.startsWith("./")) continue;
    assert.match(
      ref,
      /@[0-9a-f]{40}$/,
      `workflow action ${ref} must be pinned to a 40-hex commit SHA`,
    );
  }
});

test("buildTest262ShardEntries partitions variants into disjoint covering shards", () => {
  const items = Array.from({ length: 19 }, (_, i) => ({
    path: `language/test-${i}.js`,
    variant: (i % 2 === 0 ? "sloppy" : "strict") as "sloppy" | "strict",
    sha256: String(i).padStart(64, "0"),
  }));
  const seen = new Set<string>();
  let total = 0;
  for (let shard = 1; shard <= 8; shard++) {
    const part = buildTest262ShardEntries(items, shard, 8);
    total += part.length;
    for (const entry of part) {
      const key = `${entry.path}:${entry.variant}`;
      assert.equal(seen.has(key), false, `duplicate shard entry ${key}`);
      seen.add(key);
    }
  }
  assert.equal(total, items.length);
  assert.equal(seen.size, items.length);
});

test("summarizeCompatReport formats baseline summaries and detects regression floor violations", () => {
  const wpt = summarizeCompatReport({
    kind: "wpt",
    reportPath: resolve("docs/results/wpt-wintertc-v3.json"),
    baselinePath: resolve("docs/results/wpt-wintertc-v3.json"),
    assertPassing: [
      "abort",
      "atob",
      "console",
      "encoding",
      "events",
      "hr-time",
      "microtask",
      "timers",
      "url",
    ],
  });
  assert.deepEqual(wpt.errors, []);
  assert.ok(wpt.passedCount >= 14876);
  assert.ok(wpt.markdown.includes("WinterTC WPT Compatibility"));

  const wptExtra = summarizeCompatReport({
    kind: "wpt",
    reportPath: resolve("docs/results/wpt-extra-v2.json"),
    baselinePath: resolve("docs/results/wpt-extra-v2.json"),
    assertPassing: ["user-timing", "performance-timeline", "websockets"],
    minPassed: 240,
  });
  assert.deepEqual(wptExtra.errors, []);
  assert.ok(wptExtra.passedCount >= 245);
  assert.ok(wptExtra.markdown.includes("Extra WPT Compatibility"));

  const wptRegressed = summarizeCompatReport({
    kind: "wpt",
    reportPath: resolve("docs/results/wpt-wintertc-baseline-v1.json"),
    assertPassing: ["atob"],
  });
  assert.equal(wptRegressed.errors.length, 1);

  const citgm = summarizeCompatReport({
    kind: "citgm",
    reportPath: resolve("docs/results/citgm-v2.json"),
    baselinePath: resolve("docs/results/citgm-v2.json"),
    assertPassing: [
      "inherits",
      "isarray",
      "minimist",
      "on-finished",
      "end-of-stream",
      "semver",
    ],
  });
  assert.deepEqual(citgm.errors, []);
  assert.equal(citgm.passedCount, 23497);
  assert.ok(citgm.markdown.includes("CITGM Compatibility"));

  const nodeCore = summarizeCompatReport({
    kind: "node-core",
    reportPath: resolve("docs/results/node-core-baseline-v1.json"),
    baselinePath: resolve("docs/results/node-core-baseline-v1.json"),
    minPassed: 50,
  });
  assert.deepEqual(nodeCore.errors, []);
  assert.ok(nodeCore.passedCount >= 70);
  assert.ok(
    nodeCore.markdown.includes("Node.js Core Public-API Compatibility"),
  );

  const nodeCoreFloorFail = summarizeCompatReport({
    kind: "node-core",
    reportPath: resolve("docs/results/node-core-baseline-v1.json"),
    minPassed: 999,
  });
  assert.equal(nodeCoreFloorFail.errors.length, 1);
});

test("local WPT test server serves SSE, template substitution, and RFC 6455 WebSockets", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-wpt-srv-"));
  try {
    mkdirSync(join(dir, "eventsource/resources"), { recursive: true });
    writeFileSync(
      join(dir, "eventsource/resources/accept.event_stream"),
      "data: {{headers[accept]}}\n\n",
    );

    const server = await startWptTestServer({ wptRoot: dir });
    try {
      assert.equal(
        expandWptSubTemplate("ws://{{host}}:{{ports[ws][0]}}", server),
        `ws://localhost:${server.wsPort}`,
      );

      // `?pipe=sub` template substitution + `.event_stream` MIME type
      const acceptRes = await fetch(
        `${server.baseUrl}/eventsource/resources/accept.event_stream?pipe=sub`,
        { headers: { accept: "text/event-stream" } },
      );
      assert.equal(acceptRes.status, 200);
      assert.equal(acceptRes.headers.get("content-type"), "text/event-stream");
      assert.equal(await acceptRes.text(), "data: text/event-stream\n\n");

      // Raw byte preservation for UTF-16 BOM percent-encoding in message.py
      const bomRes = await fetch(
        `${server.baseUrl}/eventsource/resources/message.py?message=%FF%FEdata%3A1`,
      );
      const bomBytes = new Uint8Array(await bomRes.arrayBuffer());
      assert.equal(bomBytes[0], 0xff);
      assert.equal(bomBytes[1], 0xfe);

      // UTF-8 Last-Event-ID header round-trip without double-encoding
      const idRes = await fetch(
        `${server.baseUrl}/eventsource/resources/last-event-id.py`,
        { headers: { "last-event-id": "\xe2\x80\xa6" } },
      );
      assert.equal(await idRes.text(), "data: \u2026\n\n");

      // RFC 6455 WebSocket echo + subprotocol selection
      const ws = new WebSocket(`${server.wsUrl}/echo`, "echo");
      const echoed = await new Promise<{ protocol: string; data: unknown }>(
        (resolveMsg, rejectMsg) => {
          ws.onopen = () => ws.send("hello-wpt");
          ws.onmessage = (ev) => {
            const out = { protocol: ws.protocol, data: ev.data };
            ws.close(1000, "done");
            resolveMsg(out);
          };
          ws.onerror = () => rejectMsg(new Error("ws error"));
        },
      );
      assert.equal(echoed.protocol, "echo");
      assert.equal(echoed.data, "hello-wpt");

      // Wrong Sec-WebSocket-Accept key rejection
      const badWs = new WebSocket(`${server.wsUrl}/wrong_accept_key`);
      const failed = await new Promise<boolean>((resolveFail) => {
        badWs.onopen = () => resolveFail(false);
        badWs.onerror = () => resolveFail(true);
      });
      assert.equal(failed, true);
    } finally {
      await server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extended WinterTC WPT manifest and v1 baseline cover all 18 ECMA-429 groups", () => {
  const manifest = loadWptManifest();
  const wintertcSlices = Object.keys(manifest.slices);
  assert.equal(wintertcSlices.length, 18);
  assert.equal(manifest.slices["webcrypto"]?.allowSecureContext, true);
  assert.equal(manifest.slices["urlpattern"]?.allowSecureContext, true);

  const extended = summarizeCompatReport({
    kind: "wpt",
    reportPath: resolve("docs/results/wpt-wintertc-extended-v2.json"),
    baselinePath: resolve("docs/results/wpt-wintertc-extended-v1.json"),
    assertPassing: ["fileapi", "urlpattern"],
    minPassed: 15000,
  });
  assert.deepEqual(extended.errors, []);
  assert.ok(extended.passedCount >= 15600);
  assert.ok(extended.markdown.includes("`webcrypto`"));
  assert.ok(extended.markdown.includes("`streams`"));
  assert.ok(extended.markdown.includes("`urlpattern`"));
});

test("parseNodeCliArgs handles standard node flags, eval/print, test mode, and script args", () => {
  const fileMode = parseNodeCliArgs([
    "--no-warnings",
    "-r",
    "./preload.js",
    "--require=./extra.cjs",
    "test.js",
    "--flag",
    "val",
  ]);
  assert.equal(fileMode.mode, "file");
  assert.equal(fileMode.entry, "test.js");
  assert.deepEqual(fileMode.requires, ["./preload.js", "./extra.cjs"]);
  assert.deepEqual(fileMode.scriptArgs, ["--flag", "val"]);

  const evalMode = parseNodeCliArgs(["-e", "console.log(1)", "arg1"]);
  assert.equal(evalMode.mode, "eval");
  assert.equal(evalMode.code, "console.log(1)");

  const printMode = parseNodeCliArgs(["--print=2 + 2"]);
  assert.equal(printMode.mode, "print");
  assert.equal(printMode.code, "2 + 2");

  const testMode = parseNodeCliArgs(["--test", "test/a.js", "test/b.js"]);
  assert.equal(testMode.mode, "test");
  assert.deepEqual(testMode.testTargets, ["test/a.js", "test/b.js"]);

  const versionMode = parseNodeCliArgs(["-v"]);
  assert.equal(versionMode.mode, "version");
});

test("selectCitgmShard and citgm-full summary merge shards without dropping packages from denominator", () => {
  const all = Array.from(
    { length: 76 },
    (_, i) => `pkg-${String(i).padStart(2, "0")}`,
  );
  const seen = new Set<string>();
  for (let s = 1; s <= 4; s++) {
    const part = selectCitgmShard(all, s, 4);
    assert.equal(part.length, 19);
    for (const name of part) {
      assert.equal(seen.has(name), false);
      seen.add(name);
    }
  }
  assert.equal(seen.size, 76);

  const dir = mkdtempSync(join(tmpdir(), "tint-citgm-full-merge-"));
  try {
    const shard1: FullCitgmReportJson = {
      source: "https://github.com/nodejs/citgm.git",
      citgmCommit: "09cae90a3c32e9dd2e46166339b9a4b1510c6065",
      mode: "full-unmodified",
      shard: { index: 1, total: 2 },
      totalCatalogPackages: 4,
      attemptedPackages: 2,
      passedPackages: 1,
      failedPackages: 1,
      packages: [
        {
          package: "isarray",
          version: "2.0.5",
          status: "pass",
          nativeAddon: false,
          scripts: ["npm test"],
          exitCode: 0,
          durationMs: 1200,
        },
        {
          package: "bcrypt",
          version: "5.1.1",
          status: "install-error",
          nativeAddon: true,
          scripts: ["npm test"],
          exitCode: 1,
          durationMs: 3000,
          error: "node-gyp build failed",
        },
      ],
    };
    const shard2: FullCitgmReportJson = {
      source: "https://github.com/nodejs/citgm.git",
      citgmCommit: "09cae90a3c32e9dd2e46166339b9a4b1510c6065",
      mode: "full-unmodified",
      shard: { index: 2, total: 2 },
      totalCatalogPackages: 4,
      attemptedPackages: 2,
      passedPackages: 1,
      failedPackages: 1,
      packages: [
        {
          package: "inherits",
          version: "2.0.4",
          status: "pass",
          nativeAddon: false,
          scripts: ["npm test"],
          exitCode: 0,
          durationMs: 900,
        },
        {
          package: "undici",
          version: "6.0.0",
          status: "compile-error",
          nativeAddon: false,
          scripts: ["npm test"],
          exitCode: 1,
          durationMs: 4100,
          error: "unsupported syntax",
        },
      ],
    };
    writeFileSync(join(dir, "shard-1.json"), JSON.stringify(shard1));
    writeFileSync(join(dir, "shard-2.json"), JSON.stringify(shard2));

    const merged = mergeFullCitgmReports([shard1, shard2]);
    assert.equal(merged.totalCatalogPackages, 4);
    assert.equal(merged.attemptedPackages, 4);
    assert.equal(merged.passedPackages, 2);
    assert.equal(merged.failedPackages, 2);

    const outPath = join(dir, "out", "merged.json");
    const summary = summarizeCompatReport({
      kind: "citgm-full",
      mergeDir: dir,
      outReportPath: outPath,
      assertPassing: ["isarray", "inherits"],
      minPassed: 2,
    });
    assert.deepEqual(summary.errors, []);
    assert.equal(summary.passedCount, 2);
    assert.equal(summary.totalCount, 4);
    assert.ok(summary.markdown.includes("Full Upstream CITGM Compatibility"));
    assert.ok(summary.markdown.includes("2/4 upstream packages passed"));
    assert.ok(existsSync(outPath));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("comparative benchmark suite uses only public APIs, merges canonically, and validates weekly-bench.yml", () => {
  assert.equal(COMPARATIVE_GROUPS.length, 14);
  for (const group of COMPARATIVE_GROUPS) {
    for (const entry of group.entries) {
      const fullPath = resolve(entry.file);
      assert.ok(existsSync(fullPath), `missing benchmark entry ${entry.file}`);
      const src = readFileSync(fullPath, "utf8");
      assert.equal(
        src.includes("@tint/"),
        false,
        `comparative benchmark ${entry.file} must not import internal @tint/* APIs`,
      );
    }
  }
  for (const harnessFile of [
    "benchmarks/comparative/harness.ts",
    "benchmarks/comparative/harness-sync.ts",
  ]) {
    const src = readFileSync(resolve(harnessFile), "utf8");
    assert.equal(
      src.includes("@tint/"),
      false,
      `${harnessFile} must use public APIs only`,
    );
  }

  const stat = summarizeSamples([10, 20, 30, 40, 50]);
  assert.equal(stat.median, 30);
  assert.equal(stat.iqr, 20);
  assert.ok(Math.abs(geometricMean([4, 9]) - 6) < 1e-9);

  const mkReport = (group: string, speedup: number): ComparativeReport => ({
    protocol: "tint-comparative-bench-v1",
    generatedAt: "2026-01-01T00:00:00.000Z",
    rounds: 3,
    optimization: "basic",
    environment: {
      platform: "linux",
      arch: "arm64",
      osRelease: "6.8.0",
      cpu: "Neoverse",
      nodeVersion: "v24.12.0",
    },
    overallGeoMeanSpeedup: speedup,
    fasterCount: speedup >= 1 ? 1 : 0,
    totalCases: 1,
    groups: [
      {
        group,
        buildMs: 1200,
        binarySizeBytes: 2 * 1024 * 1024,
        geoMeanSpeedup: speedup,
        cases: [
          {
            group,
            variant: "default",
            name: `${group}-case`,
            operations: 100,
            checksum: "abc",
            equivalenceVerified: true,
            nodeMedianMs: 10 * speedup,
            nodeIqrMs: 1,
            tintMedianMs: 10,
            tintIqrMs: 1,
            speedup,
            sampleCount: 3,
          },
        ],
      },
    ],
  });
  const merged = mergeComparativeReports([
    mkReport("zlib", 1.0),
    mkReport("startup", 16.0),
  ]);
  assert.deepEqual(
    merged.groups.map((g) => g.group),
    ["startup", "zlib"],
    "merged reports must follow canonical COMPARATIVE_GROUPS order",
  );
  assert.ok(Math.abs(merged.overallGeoMeanSpeedup - 4.0) < 1e-9);
  const md = formatComparativeMarkdown(merged);
  assert.ok(md.includes("Weekly Comparative Benchmarks"));
  assert.ok(md.includes("4.00x"));

  const wfText = readFileSync(
    resolve(".github/workflows/weekly-bench.yml"),
    "utf8",
  );
  const parsed = parseYaml(wfText) as {
    on?: {
      schedule?: { cron: string }[];
      workflow_dispatch?: {
        inputs?: { group?: { options?: string[] } };
      };
    };
    jobs?: Record<string, unknown>;
  };
  assert.ok(
    Array.isArray(parsed.on?.schedule) &&
      parsed.on.schedule.some((s) => s.cron === "0 6 * * 0"),
    "weekly-bench.yml must run on a weekly Sunday cron schedule",
  );
  const groupOptions =
    parsed.on?.workflow_dispatch?.inputs?.group?.options ?? [];
  assert.ok(groupOptions.includes("all"));
  for (const g of COMPARATIVE_GROUPS) {
    assert.ok(
      groupOptions.includes(g.name),
      `weekly-bench.yml must include group "${g.name}"`,
    );
  }
  assert.ok(parsed.jobs?.["plan"] !== undefined);
  assert.ok(parsed.jobs?.["benchmark"] !== undefined);
  assert.ok(parsed.jobs?.["scorecard"] !== undefined);
  for (const match of wfText.matchAll(/uses:\s*([^\s#]+)/g)) {
    const ref = match[1]!;
    if (ref.startsWith("./")) continue;
    assert.match(
      ref,
      /@[0-9a-f]{40}$/,
      `weekly-bench.yml action ${ref} must be SHA-pinned`,
    );
  }
});

test("node-core manifest covers expanded categories, sharding partitions cleanly, and shard reports merge", () => {
  const manifest = loadNodeCoreManifest();
  const names = Object.keys(manifest.categories);
  assert.ok(
    names.length >= 131,
    `expected >= 131 node-core categories, got ${names.length}`,
  );
  for (const expected of [
    "stream",
    "zlib",
    "http",
    "https",
    "http2",
    "net",
    "tls",
    "fs",
    "crypto",
    "child-process",
    "cluster",
    "v8",
    "vm",
    "sqlite",
    "test-runner",
    "es-module",
    "event-emitter",
    "async-hooks",
    "perf-hooks",
    "webcrypto",
    "sequential",
    "async-hooks-suite",
    "module-hooks",
    "parallel-other",
    "test-runner-suite",
    "pummel",
    "client-proxy",
    "pseudo-tty",
    "wasi",
    "wpt-suite",
    "known-issues",
    "report",
    "abort-suite",
    "system-ca",
  ]) {
    assert.ok(
      manifest.categories[expected] !== undefined,
      `missing node-core category ${expected}`,
    );
  }

  const seen = new Set<string>();
  for (let s = 1; s <= 8; s++) {
    const shard = selectNodeCoreShard(names, s, 8);
    assert.ok(shard.length > 0);
    for (const c of shard) {
      assert.equal(seen.has(c), false, `duplicate category ${c} across shards`);
      seen.add(c);
    }
  }
  assert.equal(seen.size, names.length);

  const dir = mkdtempSync(join(tmpdir(), "tint-node-core-merge-"));
  try {
    const s1: NodeCoreReportJson = {
      source: "nodejs/node",
      nodeTag: "v24.12.0",
      categories: [
        {
          category: "v8",
          totalDiscovered: 12,
          runnable: 10,
          skipped: 2,
          passed: 8,
          failed: 2,
        },
      ],
    };
    const s2: NodeCoreReportJson = {
      source: "nodejs/node",
      nodeTag: "v24.12.0",
      categories: [
        {
          category: "es-module",
          totalDiscovered: 50,
          runnable: 20,
          skipped: 30,
          passed: 15,
          failed: 5,
        },
      ],
    };
    const merged = mergeNodeCoreReports([s1, s2]);
    assert.deepEqual(
      merged.categories.map((c) => c.category),
      ["es-module", "v8"],
    );
    writeFileSync(join(dir, "s1.json"), JSON.stringify(s1));
    writeFileSync(join(dir, "s2.json"), JSON.stringify(s2));
    const summary = summarizeCompatReport({
      kind: "node-core",
      mergeDir: dir,
      minPassed: 20,
    });
    assert.equal(summary.passedCount, 23);
    assert.equal(summary.totalCount, 30);
    assert.deepEqual(summary.errors, []);
    assert.ok(summary.markdown.includes("`es-module`"));
    assert.ok(summary.markdown.includes("`v8`"));

    // Verify allowV8OrVm / allowChildProcess / allowEsm / custom dir discovery
    const esmDir = join(dir, "test/es-module");
    mkdirSync(esmDir, { recursive: true });
    writeFileSync(
      join(esmDir, "test-esm-ok.mjs"),
      "import '../common/index.mjs';\n",
    );
    const esmDiscovered = discoverNodeCoreCategoryFiles(dir, "es-module", {
      dir: "test/es-module",
      prefix: "test-esm",
      nodeEventLoop: true,
      allowEsm: true,
    });
    assert.equal(esmDiscovered.length, 1);
    assert.equal(esmDiscovered[0]?.runnable, true);
    assert.equal(esmDiscovered[0]?.dir, "test/es-module");

    // Verify excludeCovered catch-all excludes sibling prefixes without duplicates
    const parallelDir = join(dir, "test/parallel");
    mkdirSync(parallelDir, { recursive: true });
    writeFileSync(join(parallelDir, "test-foo-one.js"), "1 + 1;\n");
    writeFileSync(join(parallelDir, "test-bar-two.js"), "2 + 2;\n");
    const miniManifest = {
      ...manifest,
      categories: {
        foo: { prefix: "test-foo", nodeEventLoop: false },
        other: { prefix: "test", excludeCovered: true, nodeEventLoop: true },
      },
    };
    const otherDiscovered = discoverNodeCoreCategoryFiles(
      dir,
      "other",
      miniManifest.categories.other,
      miniManifest,
    );
    assert.deepEqual(
      otherDiscovered.map((d) => d.file),
      ["test-bar-two.js"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
