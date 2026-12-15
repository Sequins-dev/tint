// Native arm64/x64 validation of Tint's automatic, isolated CommonJS
// compatibility layer:
//
// 1. Mixed ESM/TS + CJS + JSON + Node built-in app:
//    - ESM importing CJS default + statically scanned named exports (including
//      re-export chains `module.exports = require("./core")`)
//    - Lazy / conditional `require()` (unreached branches never execute)
//    - Circular `require()` partial `exports` semantics
//    - Sloppy mode by default (octal literal `0755`) vs `"use strict"` CJS
//    - Top-level `this === exports`, top-level `return`, `arguments.length === 5`
//    - `__filename`, `__dirname`, `module.loaded`, `require.resolve`,
//      `require.cache` deletion + re-evaluation, optional `try`-guarded `require`
//    - JSON `require("./config.json")`
//    - CJS requiring ESM (`require("./esm-helper.mjs")`) and Node built-ins
//      (`require("path") === require("node:path")`, `require("events")`)
//    - Per-file outer-scope legacy Node global injection (`Buffer`, `process`,
//      `global`) with ZERO ESM global taint on `globalThis`!
// 2. Pure TS/ESM app with `requireTyped: true`:
//    - Proves pure TS/ESM builds produce zero `$cjs:*` modules and retain full
//      typed native compilation with zero general fallback.
import assert from "node:assert/strict";
import test from "node:test";
import { loadEntrySourceGraph } from "@tint/compiler/cli";
import type { FileHost } from "@tint/platform/files/service";
import { verifyHostedFixture } from "./hosted-fixture.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";

function memoryFileHost(files: Record<string, string>): FileHost<number> {
  const handles = new Map<
    number,
    { readonly bytes: Uint8Array; offset: number }
  >();
  let nextHandle = 1;
  const notFound = {
    ok: false as const,
    error: { kind: "host" as const, code: "ENOENT", interrupted: false },
  };
  return {
    openRead(path: string) {
      const text = files[path];
      if (text === undefined) return notFound;
      const handle = nextHandle++;
      handles.set(handle, {
        bytes: new TextEncoder().encode(text),
        offset: 0,
      });
      return { ok: true, value: handle };
    },
    createTemporary() {
      return notFound;
    },
    read(handle: number, destination: Uint8Array) {
      const entry = handles.get(handle);
      if (entry === undefined) return notFound;
      const remaining = entry.bytes.length - entry.offset;
      if (remaining <= 0) return { ok: true, value: 0 };
      const count = Math.min(remaining, destination.length);
      destination.set(
        entry.bytes.subarray(entry.offset, entry.offset + count),
        0,
      );
      entry.offset += count;
      return { ok: true, value: count };
    },
    write() {
      return notFound;
    },
    setPermissions() {
      return { ok: true, value: undefined };
    },
    close(handle: number) {
      handles.delete(handle);
      return { ok: true, value: undefined };
    },
    replace() {
      return notFound;
    },
    remove() {
      return notFound;
    },
  };
}

test("native automatic CommonJS runs mixed ESM/CJS with wrapper-scoped legacy globals and zero ESM taint", () => {
  const target = nativeFixtureTarget();
  const host = memoryFileHost({
    "/app/package.json": JSON.stringify({
      name: "cjs-native-test",
      type: "module",
    }),
    "/app/main.ts": `
      import process from "node:process";
      import pkg, { answer, greet } from "legacy-pkg";
      import semantics from "./semantics.cjs";
      import cycle from "./cycle-a.cjs";
      import legacyGlobals from "./legacy-globals.cjs";
      import shadowed from "./shadowed-buffer.cjs";

      export function start(): number {
        // 1. ESM globals MUST remain completely untainted even though CJS used Buffer/process/global!
        if ("Buffer" in globalThis) return 1;
        if ("process" in globalThis) return 2;
        if ("global" in globalThis) return 3;
        if (typeof (globalThis as Record<string, unknown>).Buffer !== "undefined") return 5;

        // 2. ESM -> CJS default + named exports (including re-export chain & JSON)
        if (answer !== 42 || pkg.answer !== 42) return 10;
        if (greet("tint") !== "a/tint:42") return 11;

        // 3. CJS semantics: lazy require, sloppy vs strict, top-level return, this === exports,
        //    arguments.length === 5, cache invalidation, optional missing require, require(esm), node:* builtins
        if (semantics.neverRan !== true) return 20;
        if (semantics.octal !== 493) return 21;
        if (semantics.strictThisUndefined !== true) return 22;
        if (semantics.topThisIsExports !== true) return 23;
        if (semantics.argCount !== 5) return 24;
        if (semantics.earlyReturned !== true) return 25;
        if (semantics.reloadedCount !== 2) return 26;
        if (semantics.missingCode !== "MODULE_NOT_FOUND") return 27;
        if (semantics.esmValue !== "from-esm") return 28;
        if (semantics.samePathBuiltin !== true) return 29;
        if (semantics.eventEmitted !== "ping") return 30;
        if (semantics.filename !== "/app/semantics.cjs" || semantics.dirname !== "/app") return 31;

        // 4. Circular require sees partial exports
        if (cycle.first !== 1 || cycle.fromB !== 1 || cycle.second !== 2) return 40;

        // 5. Per-file legacy globals in CJS work via wrapper scope & CJS global Proxy
        if (legacyGlobals.bufText !== "hello") return 50;
        if (legacyGlobals.sameProcess !== true) return 51;
        if (legacyGlobals.globalSelf !== true) return 52;
        if (legacyGlobals.globalBufferMatch !== true) return 53;
        if (legacyGlobals.platform !== process.platform) return 54;
        if ((globalThis as Record<string, unknown>).cjsSharedFlag !== 777) return 55;
        if (legacyGlobals.bufferEnumerable !== true) return 56;
        if (legacyGlobals.captureStackOk !== true) return 57;
        if (legacyGlobals.fnToStringOk !== true) return 58;

        // 6. Shadowing Buffer with top-level let in CJS works cleanly
        if (shadowed !== "local-buffer") return 60;

        return 42;
      }
    `,
    "/app/never.cjs": `
      globalThis.__shouldNeverRun = true;
      module.exports = "bad";
    `,
    "/app/counter.cjs": `
      globalThis.__counter = (globalThis.__counter || 0) + 1;
      module.exports = globalThis.__counter;
    `,
    "/app/strict-check.cjs": `
      "use strict";
      module.exports = (function() { return this === undefined; })();
    `,
    "/app/early-return.cjs": `
      exports.ok = true;
      return;
      exports.ok = false;
    `,
    "/app/esm-helper.mjs": `
      export const label = "from-esm";
    `,
    "/app/semantics.cjs": `
      const topThisIsExports = this === exports;
      const argCount = arguments.length;
      if (false) require("./never.cjs");
      const octal = 0755;
      const strictThisUndefined = require("./strict-check.cjs");
      const early = require("./early-return.cjs");

      const firstLoad = require("./counter.cjs");
      const secondCached = require("./counter.cjs");
      delete require.cache[require.resolve("./counter.cjs")];
      const reloadedCount = require("./counter.cjs");

      let missingCode = "";
      try {
        require("non-existent-optional-dep");
      } catch (err) {
        missingCode = err && err.code ? err.code : "no-code";
      }

      const esmHelper = require("./esm-helper.mjs");
      const p1 = require("path");
      const p2 = require("node:path");
      const EventEmitter = require("events");
      let eventEmitted = "";
      const ee = new EventEmitter();
      ee.on("ev", (v) => { eventEmitted = v; });
      ee.emit("ev", "ping");

      module.exports = {
        neverRan: globalThis.__shouldNeverRun !== true,
        octal,
        strictThisUndefined,
        topThisIsExports,
        argCount,
        earlyReturned: early.ok === true,
        reloadedCount: firstLoad === 1 && secondCached === 1 ? reloadedCount : -1,
        missingCode,
        esmValue: esmHelper.label,
        samePathBuiltin: p1 === p2 && p1.join("x", "y") === "x/y",
        eventEmitted,
        filename: __filename,
        dirname: __dirname,
      };
    `,
    "/app/cycle-a.cjs": `
      exports.first = 1;
      const b = require("./cycle-b.cjs");
      exports.fromB = b.seenA;
      exports.second = 2;
    `,
    "/app/cycle-b.cjs": `
      const a = require("./cycle-a.cjs");
      exports.seenA = a.first;
    `,
    "/app/legacy-globals.cjs": `
      const nodeProcess = require("node:process");
      const nodeBuffer = require("buffer");
      const buf = Buffer.from("hello", "utf8");
      global.cjsSharedFlag = 777;
      const bufKeys = Object.keys(Buffer);
      const modKeys = Object.keys(nodeBuffer);
      const bufferEnumerable =
        bufKeys.includes("isBuffer") &&
        bufKeys.includes("from") &&
        bufKeys.includes("alloc") &&
        modKeys.includes("Buffer") &&
        modKeys.includes("constants");
      const stackTarget = {};
      Error.captureStackTrace(stackTarget);
      const captureStackOk = typeof stackTarget.stack === "string" && stackTarget.stack.length > 0;
      function aotFn() { return 1; }
      const fnToStringOk = typeof Function.prototype.toString.call(aotFn) === "string";
      module.exports = {
        bufText: buf.toString("utf8"),
        sameProcess: process === nodeProcess,
        globalSelf: global.global === global,
        globalBufferMatch: global.Buffer === Buffer,
        platform: global.process.platform,
        bufferEnumerable,
        captureStackOk,
        fnToStringOk,
      };
    `,
    "/app/shadowed-buffer.cjs": `
      let Buffer = "local-buffer";
      module.exports = Buffer;
    `,
    "/app/node_modules/legacy-pkg/package.json": JSON.stringify({
      name: "legacy-pkg",
      main: "./index.js",
    }),
    "/app/node_modules/legacy-pkg/index.js": `
      module.exports = require("./lib/core");
    `,
    "/app/node_modules/legacy-pkg/lib/core.js": `
      const path = require("path");
      const cfg = require("./config.json");
      exports.answer = cfg.answer;
      exports.greet = function(name) {
        return path.join("a", name + ":" + cfg.answer);
      };
    `,
    "/app/node_modules/legacy-pkg/lib/config.json": JSON.stringify({
      answer: 42,
    }),
  });

  const loaded = loadEntrySourceGraph(host, "/app/main.ts", {
    target,
    mappings: [],
  });
  assert.equal(loaded.ok, true, JSON.stringify(loaded));
  if (!loaded.ok) return;
  assert.equal(loaded.value.usesNodeEventLoop, false);

  verifyHostedFixture(
    `import { start as run } from "./entry";\nexport function start(): number { return run(); }\n`,
    "commonjs-compat-mixed",
    [["./entry", loaded.value.entryId]],
    loaded.value.modules,
    [],
    [],
    {
      managedBytes: 64 * 1024 * 1024,
      allocationCapacity: 524288,
      nodeEventLoop: loaded.value.usesNodeEventLoop,
      start: "start",
    },
  );
});

test("pure TS/ESM keeps full typed compilation with zero fallback", () => {
  const target = nativeFixtureTarget();
  const host = memoryFileHost({
    "/app/main.ts": `
      import { add } from "./math.ts";
      export function start(): number {
        return add(20, 22);
      }
    `,
    "/app/math.ts": `
      export function add(a: number, b: number): number {
        return a + b;
      }
    `,
  });

  const loaded = loadEntrySourceGraph(host, "/app/main.ts", {
    target,
    mappings: [],
  });
  assert.equal(loaded.ok, true, JSON.stringify(loaded));
  if (!loaded.ok) return;
  assert.equal(loaded.value.usesNodeEventLoop, false);
  assert.equal(
    loaded.value.modules.some((m) => m.id.startsWith("$cjs")),
    false,
  );

  verifyHostedFixture(
    `import { start as run } from "./entry";\nexport function start(): number { return run(); }\n`,
    "commonjs-compat-pure-typed",
    [["./entry", loaded.value.entryId]],
    loaded.value.modules,
    [],
    [],
    {
      managedBytes: 4 * 1024 * 1024,
      allocationCapacity: 65536,
      requireTyped: true,
      start: "start",
    },
  );
});
