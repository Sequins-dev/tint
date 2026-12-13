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

test("loadEntrySourceGraph uses JavaScript grammar for .js/.mjs and rejects .cjs/.cts", () => {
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

  // .cjs / .cts entries, relative imports, and node_modules targets are rejected.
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
    "/app/main.cts",
    "/app/imports-cjs.js",
    "/app/imports-cjs-pkg.js",
  ]) {
    const result = loadEntrySourceGraph(cjsHost, entry, {
      target: darwinAArch64Target,
      mappings: [],
    });
    assert.equal(result.ok, false, entry);
    if (!result.ok)
      assert.match(result.error, /CommonJS modules are not supported/, entry);
  }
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
