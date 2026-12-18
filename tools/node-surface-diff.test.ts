import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import { osModule } from "./native-os-fixtures.ts";
import {
  nodeProcessModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";
import { nodeSurfaceDiffSource } from "./node-surface-diff-fixture.ts";

const runtime = "packages/native-runtime/src/node/";

interface SurfaceSnapshot {
  readonly modules: Record<string, Record<string, string>>;
  readonly globals: Record<string, string>;
  readonly prototypes: Record<string, boolean>;
}

async function collectNodeSurface(): Promise<SurfaceSnapshot> {
  const js = stripTypeScriptTypes(nodeSurfaceDiffSource);
  const mod = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { collectSurface(): SurfaceSnapshot };
  return mod.collectSurface();
}

test("Node.js API surface reflection fixture runs cleanly in Node.js", async () => {
  const nodeSnap = await collectNodeSurface();
  assert.equal(Object.keys(nodeSnap.modules).length, 34);
  assert.ok(Object.keys(nodeSnap.globals).length >= 25);
  for (const [label, ok] of Object.entries(nodeSnap.prototypes)) {
    assert.equal(ok, true, `Node.js prototype invariant failed: ${label}`);
  }
});

test("Tint native API surface aligns with Node.js across 34 core built-in modules, globals, and prototypes", async () => {
  const nodeSnap = await collectNodeSurface();
  const binary = sharedFixtureImage(
    "node-surface-diff",
    [nodeSurfaceDiffSource, osModule],
    () =>
      prepareHostedFixture(
        nodeSurfaceDiffSource,
        "node-surface-diff",
        [
          ["node:assert", runtime + "assert.ts"],
          ["node:assert/strict", runtime + "assert-strict.ts"],
          ["node:async_hooks", runtime + "async-hooks.ts"],
          ["node:buffer", runtime + "buffer.ts"],
          ["node:console", runtime + "console.ts"],
          ["node:constants", runtime + "constants.ts"],
          ["node:diagnostics_channel", runtime + "diagnostics-channel.ts"],
          ["node:events", runtime + "events.ts"],
          ["node:fs", runtime + "fs.ts"],
          ["node:fs/promises", runtime + "fs-promises.ts"],
          ["node:module", runtime + "module.ts"],
          ["node:os", osModule],
          ["node:path", runtime + "path.ts"],
          ["node:path/posix", runtime + "path-posix.ts"],
          ["node:path/win32", runtime + "path-win32.ts"],
          ["node:perf_hooks", runtime + "perf-hooks.ts"],
          ["node:process", nodeProcessModule],
          ["node:punycode", runtime + "punycode.ts"],
          ["node:querystring", runtime + "querystring.ts"],
          ["node:readline", runtime + "readline.ts"],
          ["node:readline/promises", runtime + "readline-promises.ts"],
          ["node:stream", runtime + "stream.ts"],
          ["node:stream/consumers", runtime + "stream-consumers.ts"],
          ["node:stream/promises", runtime + "stream-promises.ts"],
          ["node:stream/web", runtime + "stream-web.ts"],
          ["node:string_decoder", runtime + "string-decoder.ts"],
          ["node:sys", runtime + "sys.ts"],
          ["node:timers", runtime + "timers.ts"],
          ["node:timers/promises", runtime + "timers-promises.ts"],
          ["node:tty", runtime + "tty.ts"],
          ["node:url", runtime + "url.ts"],
          ["node:util", runtime + "util.ts"],
          ["node:util/types", runtime + "util-types.ts"],
          ["node:v8", runtime + "v8.ts"],
        ],
        [],
        [],
        [],
        {
          nodeEventLoop: true,
          optimization: "none",
          managedBytes: 134217728,
          allocationCapacity: 1048576,
        },
      ),
  );
  const [result] = runNativeSuiteCase(binary, [], {
    cleanup: false,
    expectedStatus: 42,
    runs: 1,
  });
  if (result === undefined) {
    assert.equal(process.env.TINT_BUILD_ONLY, "1", "expected native result");
    return;
  }
  const line = result.stdout
    .split(/\r?\n/)
    .find((l) => l.startsWith("SURFACE_JSON:"));
  assert.ok(
    line !== undefined,
    `missing SURFACE_JSON in stdout:\n${result.stdout}`,
  );
  const tintSnap = JSON.parse(
    line.slice("SURFACE_JSON:".length),
  ) as SurfaceSnapshot;

  // 1. Prototype inheritance must match Node.js 100%.
  const protoMismatches: string[] = [];
  for (const [label, expected] of Object.entries(nodeSnap.prototypes)) {
    const actual = tintSnap.prototypes[label];
    if (actual !== expected) {
      protoMismatches.push(
        `${label}: Node=${String(expected)}, Tint=${String(actual)}`,
      );
    }
  }
  assert.deepEqual(protoMismatches, [], "prototype inheritance mismatches");

  // 2. Web/Node globals present in Node.js must exist with matching typeof in Tint.
  //    (`Buffer` and `process` are injected on demand when referenced as free globals,
  //     and are reflected directly under `node:buffer` / `node:process` above.)
  const globalMismatches: string[] = [];
  for (const [name, nodeType] of Object.entries(nodeSnap.globals)) {
    if (nodeType === "undefined" || name === "Buffer" || name === "process") {
      continue;
    }
    const tintType = tintSnap.globals[name];
    if (tintType !== nodeType) {
      globalMismatches.push(
        `${name}: Node=${nodeType}, Tint=${String(tintType)}`,
      );
    }
  }
  assert.deepEqual(globalMismatches, [], "globalThis typeof mismatches");

  // 3. Every export present in BOTH Node.js and Tint must agree on typeof,
  //    and total export coverage across the 34 modules must stay above floor.
  const typeMismatches: string[] = [];
  let nodeTotal = 0;
  let tintMatched = 0;
  for (const [modName, nodeExports] of Object.entries(nodeSnap.modules)) {
    const tintExports = tintSnap.modules[modName];
    assert.ok(tintExports !== undefined, `missing module ${modName} in Tint`);
    for (const [key, nodeType] of Object.entries(nodeExports)) {
      nodeTotal += 1;
      const tintType = tintExports[key];
      if (tintType === undefined) continue;
      if (tintType !== nodeType) {
        typeMismatches.push(
          `${modName}.${key}: Node=${nodeType}, Tint=${tintType}`,
        );
      } else {
        tintMatched += 1;
      }
    }
  }
  assert.deepEqual(typeMismatches, [], "module export typeof mismatches");

  const pct = nodeTotal > 0 ? (tintMatched / nodeTotal) * 100 : 0;
  assert.ok(
    pct >= 65,
    `expected >= 65% Node.js export surface coverage across 34 modules, got ${tintMatched}/${nodeTotal} (${pct.toFixed(1)}%)`,
  );
});
