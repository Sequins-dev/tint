import { test } from "node:test";
import assert from "node:assert/strict";
import { darwinAArch64Target, linuxAArch64Target } from "@tint/platform/target";
import type { FileHost } from "@tint/platform/files/service";
import {
  loadEntrySourceGraph,
  normalizePosixPath,
} from "../src/entry-loader.ts";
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
