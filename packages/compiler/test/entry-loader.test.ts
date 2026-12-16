import { test } from "node:test";
import assert from "node:assert/strict";
import { darwinAArch64Target, linuxAArch64Target } from "@tint/platform/target";
import type { FileHost } from "@tint/platform/files/service";
import {
  loadEntrySourceGraph,
  normalizePosixPath,
} from "../src/entry-loader.ts";
import {
  channelGlobals,
  consoleGlobals,
  eventLoopCoreGlobals,
  eventLoopGlobals,
  networkGlobals,
  performanceGlobals,
  streamGlobals,
} from "../src/general-globals.ts";
import { projectMappings } from "../src/catalog.ts";

function memoryFileHost(
  files: Record<string, string>,
  links: Record<string, string> = {},
): FileHost<number> {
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
    readLink(path: string) {
      const target = links[path];
      if (target === undefined)
        return {
          ok: false as const,
          error: { kind: "host" as const, code: "EINVAL", interrupted: false },
        };
      return { ok: true as const, value: target };
    },
  };
}

test("loadEntrySourceGraph resolves relative, .js->.ts, node_modules, and node:* imports", () => {
  const host = memoryFileHost({
    "/app/main.ts": `
      import { greet } from "./util.js";
      import { join } from "node:path";
      import { platform } from "node:os";
      import { createServer } from "node:http";
      import { double } from "demo-pkg";
      console.log(greet(join("a", "b")), platform(), typeof createServer, double(21));
    `,
    "/app/util.ts": `export function greet(name: string): string { return "hi " + name; }\n`,
    "/app/node_modules/demo-pkg/package.json": JSON.stringify({
      name: "demo-pkg",
      exports: { ".": { import: "./dist/index.mjs" } },
    }),
    "/app/node_modules/demo-pkg/dist/index.mjs": `export function double(n) { return n * 2; }\n`,
  });

  const darwin = loadEntrySourceGraph(host, "/app/main.ts", {
    target: darwinAArch64Target,
    mappings: projectMappings(),
  });
  assert.equal(darwin.ok, true);
  if (!darwin.ok) return;
  assert.equal(darwin.value.entryId, "/app/main.ts");
  assert.equal(darwin.value.modules.length, 3);
  assert.equal(darwin.value.usesNodeBuiltins, true);
  assert.equal(darwin.value.usesNodeEventLoop, true);
  const mainDeps = darwin.value.modules[0]?.dependencies;
  assert.equal(mainDeps?.get("./util.js"), "/app/util.ts");
  assert.equal(
    mainDeps?.get("node:path"),
    "packages/native-runtime/src/node/path.ts",
  );
  assert.equal(
    mainDeps?.get("node:os"),
    "packages/native-runtime/src/node/os-darwin.ts",
  );
  assert.equal(
    mainDeps?.get("demo-pkg"),
    "/app/node_modules/demo-pkg/dist/index.mjs",
  );

  const linux = loadEntrySourceGraph(host, "/app/main.ts", {
    target: linuxAArch64Target,
    mappings: projectMappings(),
  });
  assert.equal(linux.ok, true);
  if (!linux.ok) return;
  assert.equal(
    linux.value.modules[0]?.dependencies.get("node:os"),
    "packages/native-runtime/src/node/os-linux.ts",
  );
  assert.equal(normalizePosixPath("/a/b/../c/./d.ts"), "/a/c/d.ts");
});

test("loadEntrySourceGraph discovers static import(), deduplicates workspace files, and resolves @tint/* package exports", () => {
  const host = memoryFileHost({
    "/repo/packages/demo/test/a.test.ts": `
      import { helper } from "../src/helper.ts";
      import { lower } from "@tint/js-engine/lowering";
      export { helper };
      const lazy = await import("./b.ts");
      const missing = await import("./does-not-exist.ts");
      console.log(helper, lower, lazy, missing);
    `,
    "/repo/packages/demo/test/b.ts": `export const value = 42;\n`,
    "/repo/packages/demo/src/helper.ts": `export const helper = 1;\n`,
    "/repo/packages/js-engine/package.json": JSON.stringify({
      name: "@tint/js-engine",
      exports: {
        "./lowering": {
          types: "./dist/lowering/index.d.ts",
          import: "./dist/lowering/index.js",
        },
      },
    }),
  });

  const workspaceFileIds = new Set<string>([
    "packages/demo/src/helper.ts",
    "packages/js-engine/src/lowering/index.ts",
  ]);

  const loaded = loadEntrySourceGraph(
    host,
    "/repo/packages/demo/test/a.test.ts",
    {
      target: darwinAArch64Target,
      mappings: [],
      workspaceRoot: "/repo",
      workspaceFileIds,
    },
  );
  assert.equal(loaded.ok, true);
  if (!loaded.ok) return;
  assert.equal(loaded.value.modules.length, 2);
  const entryDeps = loaded.value.modules[0]?.dependencies;
  assert.equal(
    entryDeps?.get("../src/helper.ts"),
    "packages/demo/src/helper.ts",
  );
  assert.equal(
    entryDeps?.get("@tint/js-engine/lowering"),
    "packages/js-engine/src/lowering/index.ts",
  );
  assert.equal(entryDeps?.get("./b.ts"), "/repo/packages/demo/test/b.ts");
  assert.equal(entryDeps?.get("./does-not-exist.ts"), undefined);
  assert.deepEqual(loaded.value.workspaceRoots, [
    "packages/demo/src/helper.ts",
    "packages/js-engine/src/lowering/index.ts",
  ]);
});

test("loadEntrySourceGraph uses JavaScript grammar for .js/.mjs, auto-loads .cjs, and rejects .cts", () => {
  const host = memoryFileHost({
    "/app/entry.js": `
      import { val } from "./helper.mjs";
      import { pkgVal } from "js-pkg";
      export const r = f(a < b, c > (d), val, pkgVal);
    `,
    "/app/helper.mjs": `export const val = a < b > (c);\n`,
    "/app/node_modules/js-pkg/package.json": JSON.stringify({
      name: "js-pkg",
      exports: { ".": { import: "./index.js" } },
    }),
    "/app/node_modules/js-pkg/index.js": `export const pkgVal = a < b > (c);\n`,
  });

  const loaded = loadEntrySourceGraph(host, "/app/entry.js", {
    target: darwinAArch64Target,
    mappings: [],
  });
  assert.equal(loaded.ok, true, JSON.stringify(loaded));
  if (!loaded.ok) return;
  assert.equal(loaded.value.modules.length, 3);
  const entryExport = loaded.value.modules[0]?.module.statements.find(
    (s) => s.kind === "variable",
  );
  assert.ok(entryExport?.kind === "variable");
  const entryCall = entryExport.declarations[0]?.initializer;
  assert.ok(entryCall?.kind === "call");
  assert.equal(entryCall.arguments.length, 4);
  assert.equal(entryCall.arguments[0]?.kind, "binary");
  assert.equal(entryCall.arguments[1]?.kind, "binary");

  for (const mod of loaded.value.modules.slice(1)) {
    const stmt = mod.module.statements[0];
    assert.ok(stmt?.kind === "variable", mod.id);
    assert.equal(stmt.declarations[0]?.initializer?.kind, "binary", mod.id);
  }

  // .cjs entries, relative imports, and node_modules CJS packages load automatically;
  // .cts remains explicitly rejected.
  const cjsHost = memoryFileHost({
    "/app/main.cjs": "module.exports = 1;\n",
    "/app/main.cts": "export = 1;\n",
    "/app/imports-cjs.js": 'import "./dep.cjs";\n',
    "/app/dep.cjs": "module.exports = 2;\n",
    "/app/imports-cjs-pkg.js": 'import "cjs-pkg";\n',
    "/app/node_modules/cjs-pkg/package.json": JSON.stringify({
      name: "cjs-pkg",
      main: "./index.cjs",
    }),
    "/app/node_modules/cjs-pkg/index.cjs": "module.exports = 3;\n",
  });
  for (const entry of [
    "/app/main.cjs",
    "/app/imports-cjs.js",
    "/app/imports-cjs-pkg.js",
  ]) {
    const result = loadEntrySourceGraph(cjsHost, entry, {
      target: darwinAArch64Target,
      mappings: [],
    });
    assert.equal(result.ok, true, entry);
  }
  const ctsRejected = loadEntrySourceGraph(cjsHost, "/app/main.cts", {
    target: darwinAArch64Target,
    mappings: [],
  });
  assert.equal(ctsRejected.ok, false);
  if (!ctsRejected.ok)
    assert.match(ctsRejected.error, /CommonJS modules are not supported/);
});

test("eventLoopGlobals derives directly from canonical runtime and prelude global lists", () => {
  const expected = [
    ...eventLoopCoreGlobals,
    ...performanceGlobals,
    ...streamGlobals,
    ...networkGlobals,
    ...channelGlobals,
  ];
  assert.deepEqual(eventLoopGlobals, expected);
  for (const name of consoleGlobals) {
    assert.equal(
      eventLoopGlobals.includes(name),
      false,
      `${name} should not force event-loop linking`,
    );
  }
  for (const coreName of [
    "setTimeout",
    "clearTimeout",
    "setInterval",
    "clearInterval",
    "setImmediate",
    "clearImmediate",
    "queueMicrotask",
  ]) {
    assert.equal(eventLoopCoreGlobals.includes(coreName), true, coreName);
  }
});

test("loadEntrySourceGraph auto-detects unshadowed event-loop globals and skips shadowed or unrelated ones", () => {
  // Every canonical event-loop global referenced bare or via static globalThis
  // must enable usesNodeEventLoop and record the explicit reference.
  for (const name of eventLoopGlobals) {
    const bareHost = memoryFileHost({
      "/app/main.ts": `export const ref = typeof ${name};\n`,
    });
    const bare = loadEntrySourceGraph(bareHost, "/app/main.ts", {
      target: darwinAArch64Target,
      mappings: [],
    });
    assert.equal(bare.ok, true, name);
    if (!bare.ok) continue;
    assert.equal(bare.value.usesNodeEventLoop, true, `bare ${name}`);
    assert.deepEqual(
      bare.value.eventLoopGlobalReferences,
      [{ moduleId: "/app/main.ts", name }],
      `bare ref ${name}`,
    );

    const staticRealmHost = memoryFileHost({
      "/app/main.ts": `export const ref = globalThis.${name};\n`,
    });
    const staticRealm = loadEntrySourceGraph(staticRealmHost, "/app/main.ts", {
      target: darwinAArch64Target,
      mappings: [],
    });
    assert.equal(staticRealm.ok, true, `globalThis.${name}`);
    if (!staticRealm.ok) continue;
    assert.equal(
      staticRealm.value.usesNodeEventLoop,
      true,
      `globalThis.${name}`,
    );
    assert.deepEqual(
      staticRealm.value.eventLoopGlobalReferences,
      [{ moduleId: "/app/main.ts", name }],
      `globalThis.${name} ref`,
    );
  }

  // Ambient `declare` declarations do not shadow runtime globals (ev-min.ts pattern).
  const ambientHost = memoryFileHost({
    "/app/ev-min.ts": `
      declare const console: { log(...values: unknown[]): void };
      declare function queueMicrotask(callback: () => void): void;
      declare function setTimeout(callback: () => void, ms: number): unknown;
      export function run(): number {
        queueMicrotask(() => {});
        setTimeout(() => console.log("ok"), 0);
        return 42;
      }
    `,
  });
  const ambient = loadEntrySourceGraph(ambientHost, "/app/ev-min.ts", {
    target: darwinAArch64Target,
    mappings: [],
  });
  assert.equal(ambient.ok, true);
  if (ambient.ok) {
    assert.equal(ambient.value.usesNodeEventLoop, true);
    assert.deepEqual(ambient.value.eventLoopGlobalReferences, [
      { moduleId: "/app/ev-min.ts", name: "queueMicrotask" },
      { moduleId: "/app/ev-min.ts", name: "setTimeout" },
    ]);
  }

  // Indexed / `in` / type-asserted globalThis accesses also detect the global.
  for (const [source, expectedName] of [
    [`export const x = globalThis["setImmediate"];\n`, "setImmediate"],
    [`export const x = "fetch" in globalThis;\n`, "fetch"],
    [
      `export const x = (globalThis as Record<string, unknown>).ReadableStream;\n`,
      "ReadableStream",
    ],
  ] as const) {
    const loaded = loadEntrySourceGraph(
      memoryFileHost({ "/app/main.ts": source }),
      "/app/main.ts",
      { target: darwinAArch64Target, mappings: [] },
    );
    assert.equal(loaded.ok, true, source);
    if (loaded.ok) {
      assert.equal(loaded.value.usesNodeEventLoop, true, source);
      assert.deepEqual(
        loaded.value.eventLoopGlobalReferences,
        [{ moduleId: "/app/main.ts", name: expectedName }],
        source,
      );
    }
  }

  // Transitive dependency references propagate to the loaded graph.
  const transitiveHost = memoryFileHost({
    "/app/main.ts": `import { schedule } from "./helper.ts"; export const run = () => schedule();\n`,
    "/app/helper.ts": `export function schedule() { setTimeout(() => {}, 0); return 42; }\n`,
  });
  const transitive = loadEntrySourceGraph(transitiveHost, "/app/main.ts", {
    target: darwinAArch64Target,
    mappings: [],
  });
  assert.equal(transitive.ok, true);
  if (transitive.ok) {
    assert.equal(transitive.value.usesNodeEventLoop, true);
    assert.deepEqual(transitive.value.eventLoopGlobalReferences, [
      { moduleId: "/app/helper.ts", name: "setTimeout" },
    ]);
  }

  // Locally shadowed bindings and loop-free globals do NOT trigger usesNodeEventLoop.
  for (const source of [
    `function setTimeout() { return 1; } export const x = setTimeout();\n`,
    `const queueMicrotask = (fn: () => void) => fn(); export const x = queueMicrotask(() => {});\n`,
    `export function f(fetch: unknown, performance: unknown) { return [fetch, performance]; }\n`,
    `export function f(globalThis: { setTimeout: () => number }) { return globalThis.setTimeout(); }\n`,
    `console.log("hello"); export function run(): number { return 42; }\n`,
    `export const x = structuredClone({ a: 1 });\n`,
    `export const x = globalThis.Math.abs(-1) + (typeof globalThis.console === "object" ? 1 : 0);\n`,
    `export const has = "process" in globalThis;\n`,
  ]) {
    const loaded = loadEntrySourceGraph(
      memoryFileHost({ "/app/main.ts": source }),
      "/app/main.ts",
      { target: darwinAArch64Target, mappings: [] },
    );
    assert.equal(loaded.ok, true, source);
    if (loaded.ok) {
      assert.equal(loaded.value.usesNodeEventLoop, false, source);
      assert.deepEqual(loaded.value.eventLoopGlobalReferences, [], source);
    }
  }

  // Dynamic global access conservatively enables usesNodeEventLoop without
  // recording a false explicit global name.
  for (const source of [
    `export function get(key: string) { return (globalThis as Record<string, unknown>)[key]; }\n`,
    `export const realm = globalThis;\n`,
    `export function run(code: string) { return eval(code); }\n`,
    `export const fn = new Function("return 1");\n`,
    `export const ev = globalThis.eval;\n`,
    `export const Fn = globalThis.Function;\n`,
  ]) {
    const loaded = loadEntrySourceGraph(
      memoryFileHost({ "/app/main.ts": source }),
      "/app/main.ts",
      { target: darwinAArch64Target, mappings: [] },
    );
    assert.equal(loaded.ok, true, source);
    if (loaded.ok) {
      assert.equal(loaded.value.usesNodeEventLoop, true, source);
      assert.deepEqual(loaded.value.eventLoopGlobalReferences, [], source);
    }
  }
});

test("loadEntrySourceGraph automatically loads CJS, JSON, dual packages, and injects only referenced legacy globals", () => {
  const host = memoryFileHost({
    "/app/package.json": JSON.stringify({ name: "app", type: "module" }),
    "/app/main.ts": `
      import pkg, { greet, version } from "legacy-pkg";
      import { fromSub } from "./sub.cjs";
      console.log(pkg, greet, version, fromSub);
    `,
    "/app/sub.cjs": `
      "use strict";
      const cfg = require("./config.json");
      let optional;
      try { optional = require("not-installed-optional"); } catch {}
      exports.fromSub = cfg.answer + (optional ? 1 : 0);
    `,
    "/app/config.json": JSON.stringify({ answer: 42 }),
    "/app/node_modules/legacy-pkg/package.json": JSON.stringify({
      name: "legacy-pkg",
      main: "./index.js",
      exports: {
        ".": {
          require: "./cjs.js",
          default: "./index.js",
        },
        "./*": "./lib/*.js",
      },
    }),
    "/app/node_modules/legacy-pkg/index.js": `
      module.exports = require("./lib/core");
    `,
    "/app/node_modules/legacy-pkg/lib/core.js": `
      const { join } = require("path");
      const raw = Buffer.from("ok");
      exports.greet = () => join("a", raw.toString());
      exports.version = 1;
    `,
  });

  const loaded = loadEntrySourceGraph(host, "/app/main.ts", {
    target: darwinAArch64Target,
    mappings: [],
  });
  assert.equal(loaded.ok, true, JSON.stringify(loaded));
  if (!loaded.ok) return;

  const ids = loaded.value.modules.map((m) => m.id);
  assert.ok(ids.includes("/app/main.ts"));
  assert.ok(ids.includes("/app/sub.cjs"));
  assert.ok(ids.includes("$cjs-factory:/app/sub.cjs"));
  assert.ok(ids.includes("$cjs-factory:/app/config.json"));
  assert.ok(ids.includes("/app/node_modules/legacy-pkg/index.js"));
  assert.ok(ids.includes("$cjs-factory:/app/node_modules/legacy-pkg/index.js"));
  assert.ok(
    ids.includes("$cjs-factory:/app/node_modules/legacy-pkg/lib/core.js"),
  );
  assert.ok(ids.includes("$cjs:runtime"));
  // No module referenced `global`, so `$cjs:global` is not emitted.
  assert.equal(ids.includes("$cjs:global"), false);
  // `sub.cjs` never referenced Buffer/process/timers, so its factory does not import them.
  const subFactory = loaded.value.modules.find(
    (m) => m.id === "$cjs-factory:/app/sub.cjs",
  );
  assert.ok(subFactory !== undefined);
  assert.equal(subFactory.dependencies.has("node:buffer"), false);
  assert.equal(subFactory.dependencies.has("node:process"), false);
  assert.equal(subFactory.dependencies.has("node:timers"), false);
  // `core.js` referenced `Buffer` (and `require("path")`), but NOT `process` or `setImmediate`.
  const coreFactory = loaded.value.modules.find(
    (m) => m.id === "$cjs-factory:/app/node_modules/legacy-pkg/lib/core.js",
  );
  assert.ok(coreFactory !== undefined);
  assert.equal(
    coreFactory.dependencies.get("node:buffer"),
    "packages/native-runtime/src/node/buffer.ts",
  );
  assert.equal(
    coreFactory.dependencies.get("node:path"),
    "packages/native-runtime/src/node/path.ts",
  );
  assert.equal(coreFactory.dependencies.has("node:process"), false);
  assert.equal(loaded.value.usesNodeEventLoop, false);

  // `legacy-pkg/index.js` re-exported `./lib/core`, so its ESM facade exposes `greet` and `version`.
  const pkgFacade = loaded.value.modules.find(
    (m) => m.id === "/app/node_modules/legacy-pkg/index.js",
  );
  assert.ok(pkgFacade !== undefined);
  const exportedNames = pkgFacade.module.statements
    .filter((s) => s.kind === "variable" && s.exported)
    .flatMap((s) =>
      s.kind === "variable"
        ? s.declarations.map((d) =>
            d.kind !== "object-binding" && d.kind !== "array-binding"
              ? d.name
              : "",
          )
        : [],
    );
  assert.deepEqual(exportedNames, ["greet", "version"]);

  // Pure ESM builds emit zero `$cjs:*` modules.
  const pureEsmHost = memoryFileHost({
    "/app/main.ts": `import { x } from "./lib.ts"; export const y: number = x + 1;\n`,
    "/app/lib.ts": `export const x: number = 41;\n`,
  });
  const pureLoaded = loadEntrySourceGraph(pureEsmHost, "/app/main.ts", {
    target: darwinAArch64Target,
    mappings: [],
  });
  assert.equal(pureLoaded.ok, true);
  if (!pureLoaded.ok) return;
  assert.deepEqual(
    pureLoaded.value.modules.map((m) => m.id),
    ["/app/main.ts", "/app/lib.ts"],
  );

  // `.cts` remains explicitly rejected.
  const ctsHost = memoryFileHost({
    "/app/main.cts": "export = 1;\n",
  });
  const ctsResult = loadEntrySourceGraph(ctsHost, "/app/main.cts", {
    target: darwinAArch64Target,
    mappings: [],
  });
  assert.equal(ctsResult.ok, false);
});

test("loadEntrySourceGraph resolves pnpm-style symlinked node_modules via readLink", () => {
  const realPkgA = "/app/node_modules/.pnpm/pkg-a@1.0.0/node_modules/pkg-a";
  const realPkgB = "/app/node_modules/.pnpm/pkg-b@2.0.0/node_modules/pkg-b";
  const pkgAJson = JSON.stringify({ name: "pkg-a", main: "index.js" });
  const pkgAIndex = `const b = require("pkg-b"); module.exports = { value: b.num + 1 };\n`;
  const pkgBJson = JSON.stringify({ name: "pkg-b", main: "index.js" });
  const pkgBIndex = `module.exports = { num: 41 };\n`;

  const host = memoryFileHost(
    {
      "/app/main.ts": `import a from "pkg-a";\nexport const out = a.value;\n`,
      "/app/node_modules/pkg-a/package.json": pkgAJson,
      "/app/node_modules/pkg-a/index.js": pkgAIndex,
      [`${realPkgA}/package.json`]: pkgAJson,
      [`${realPkgA}/index.js`]: pkgAIndex,
      "/app/node_modules/.pnpm/pkg-a@1.0.0/node_modules/pkg-b/package.json":
        pkgBJson,
      "/app/node_modules/.pnpm/pkg-a@1.0.0/node_modules/pkg-b/index.js":
        pkgBIndex,
      [`${realPkgB}/package.json`]: pkgBJson,
      [`${realPkgB}/index.js`]: pkgBIndex,
    },
    {
      "/app/node_modules/pkg-a": ".pnpm/pkg-a@1.0.0/node_modules/pkg-a",
      "/app/node_modules/.pnpm/pkg-a@1.0.0/node_modules/pkg-b":
        "../../pkg-b@2.0.0/node_modules/pkg-b",
    },
  );

  const loaded = loadEntrySourceGraph(host, "/app/main.ts", {
    target: darwinAArch64Target,
    mappings: [],
  });
  assert.equal(loaded.ok, true, loaded.ok ? "" : loaded.error);
  if (!loaded.ok) return;
  const ids = new Set(loaded.value.modules.map((m) => m.id));
  assert.equal(ids.has(`$cjs-factory:${realPkgA}/index.js`), true);
  assert.equal(ids.has(`$cjs-factory:${realPkgB}/index.js`), true);
  assert.equal(ids.has(`${realPkgA}/index.js`), true);
});

test("loadEntrySourceGraph resolves relative CJS directory require('../') via package.json#main", () => {
  const host = memoryFileHost({
    "/app/package.json": JSON.stringify({
      name: "parent-pkg",
      main: "./dist/entry.js",
    }),
    "/app/dist/entry.js": `exports.answer = 42;\n`,
    "/app/register/index.js": `const parent = require("../"); const sub = require("./sub/"); module.exports = parent.answer + sub.delta;\n`,
    "/app/register/sub/package.json": JSON.stringify({
      name: "sub-pkg",
      main: "lib/main",
    }),
    "/app/register/sub/lib/main.js": `exports.delta = 8;\n`,
  });

  const loaded = loadEntrySourceGraph(host, "/app/register/index.js", {
    target: darwinAArch64Target,
    mappings: [],
  });
  assert.equal(loaded.ok, true, loaded.ok ? "" : loaded.error);
  if (!loaded.ok) return;
  const ids = new Set(loaded.value.modules.map((m) => m.id));
  assert.equal(ids.has("$cjs-factory:/app/register/index.js"), true);
  assert.equal(ids.has("$cjs-factory:/app/dist/entry.js"), true);
  assert.equal(ids.has("$cjs-factory:/app/register/sub/lib/main.js"), true);
});
