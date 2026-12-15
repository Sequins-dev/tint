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
import { loadCitgmManifest } from "./citgm-runner.ts";
import { summarizeCompatReport } from "./compat-ci-summary.ts";
import { wrapScriptAsEsmModule } from "./compat-harness-helpers.ts";
import {
  discoverNodeCoreCategoryFiles,
  loadNodeCoreManifest,
} from "./node-core-suite-runner.ts";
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
      join(parallel, "test-demo-domain.js"),
      "const domain = require('domain');\ndomain.create();\n",
    );
    writeFileSync(
      join(parallel, "test-demo-fixture.js"),
      "const fixtures = require('../common/fixtures');\nfixtures.path('a');\n",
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
      8,
      "every discovered file stays in the denominator",
    );

    const byFile = new Map(results.map((r) => [r.file, r]));
    assert.equal(byFile.get("test-demo-public.js")?.runnable, true);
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
      byFile.get("test-demo-vm.js")?.skipReason,
      "excluded-v8-or-vm",
    );
    assert.equal(
      byFile.get("test-demo-domain.js")?.skipReason,
      "excluded-deprecated-domain",
    );
    assert.equal(
      byFile.get("test-demo-fixture.js")?.skipReason,
      "excluded-common-helper-or-fixture",
    );
    assert.equal(
      byFile.get("test-demo-esm.mjs")?.skipReason,
      "excluded-esm-common-mjs",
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
    "wpt-extra",
    "citgm",
    "node-core",
    "test262",
  ]) {
    assert.ok(
      suiteOptions.includes(opt),
      `daily.yml workflow_dispatch suite input must include "${opt}"`,
    );
  }
  assert.ok(parsed.jobs?.["wpt-wintertc"] !== undefined);
  assert.ok(parsed.jobs?.["wpt-extra"] !== undefined);
  assert.ok(parsed.jobs?.["citgm"] !== undefined);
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
