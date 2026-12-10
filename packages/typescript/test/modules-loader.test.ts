import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createSourceGraphCache,
  loadSourceGraph,
} from "../src/modules/index.ts";
const input = (id: string, packageId: string, text: string) => ({
  id,
  packageId,
  bytes: new TextEncoder().encode(text),
});
test("loads reachable runtime and type imports with deterministic module identities", () => {
  const sources = [
    input(
      "app/main.ts",
      "app",
      'import {value} from "@lib/core";import type {Item} from "./types.ts";export function run():number{return value();}',
    ),
    input("lib/index.ts", "lib", "export function value():number{return 42;}"),
    input("app/types.ts", "app", "export interface Item {value:number}"),
    input("unused.ts", "unused", "this is not parsed"),
  ];
  const mappings = [
    { packageId: "app", specifier: "@lib/core", target: "lib/index.ts" },
  ];
  const loaded = loadSourceGraph(sources, mappings, ["app/main.ts"]);
  assert.ok(loaded.ok, JSON.stringify(loaded));
  assert.deepEqual(
    loaded.value.map((m) => m.id),
    ["app/main.ts", "lib/index.ts", "app/types.ts"],
  );
  assert.equal(loaded.value[0]?.dependencies.get("@lib/core"), "lib/index.ts");
  const reordered = loadSourceGraph([...sources].reverse(), mappings, [
    "app/main.ts",
  ]);
  assert.ok(reordered.ok);
  const structure = (modules: typeof loaded.value) =>
    modules.map(({ sourcePosition, ...module }) => ({
      ...module,
      position: sourcePosition?.(0),
    }));
  assert.deepEqual(structure(reordered.value), structure(loaded.value));
});
test("loading reports decoding, catalog, parsing and import failures", () => {
  const invalid = loadSourceGraph(
    [{ id: "a.ts", packageId: "a", bytes: new Uint8Array([255]) }],
    [],
    ["a.ts"],
  );
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.equal(invalid.error.stage, "decode");
    assert.equal(invalid.error.offsetKind, "byte");
  }
  const duplicate = loadSourceGraph(
    [input("a.ts", "a", ""), input("a.ts", "a", "")],
    [],
    ["a.ts"],
  );
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.equal(duplicate.error.stage, "catalog");
  for (const text of ['import "./missing.ts";', "export function {"])
    assert.equal(
      loadSourceGraph([input("a.ts", "a", text)], [], ["a.ts"]).ok,
      false,
    );
  assert.equal(loadSourceGraph([], [], ["missing.ts"]).ok, false);
});

test("loaded source positions preserve CRLF and UTF-16 columns", () => {
  const text = "// 😀\r\nexport function run():number{return 42;}";
  const result = loadSourceGraph(
    [input("main.ts", "main", text)],
    [],
    ["main.ts"],
  );
  assert.ok(result.ok);
  const positionAt = result.value[0]?.sourcePosition;
  assert.ok(positionAt);
  assert.deepEqual(positionAt(text.indexOf("export")), { line: 2, column: 1 });
  assert.deepEqual(positionAt(text.indexOf("return")), { line: 2, column: 30 });
  assert.equal(positionAt(-1), undefined);
});

test("source loading preserves structured RegExp capacity diagnostics", () => {
  const result = loadSourceGraph(
    [input("main.ts", "app", "const x=/a{9007199254740992}/;")],
    [],
    ["main.ts"],
  );
  assert.ok(!result.ok);
  assert.equal(result.error.stage, "parse");
  assert.equal(result.error.syntax?.code, "LIMIT");
  assert.equal(result.error.syntax?.feature, "regexp-literals");
  assert.equal(
    result.error.syntax?.message,
    "quantifier exceeds exact integer capacity",
  );
});
test("a source graph cache reuses decoded and parsed inputs only for the same input objects", () => {
  const inputs = [
      input("app/main.ts", "app", 'import {f} from "./lib.ts";f();'),
      input("app/lib.ts", "app", "export function f(){}"),
    ],
    cache = createSourceGraphCache();
  const first = loadSourceGraph(inputs, [], ["app/main.ts"], cache);
  assert.ok(first.ok);
  assert.equal(cache.sources.size, 2);
  assert.equal(cache.modules.size, 2);
  // A narrower root reuses the parse of the shared module.
  const second = loadSourceGraph(inputs, [], ["app/lib.ts"], cache);
  assert.ok(second.ok);
  assert.equal(second.value[0]?.module, first.value[1]?.module);
  assert.deepEqual(
    second.value.map((module) => module.id),
    ["app/lib.ts"],
  );
  // Equal bytes in different input objects are decoded and parsed again.
  const copies = inputs.map((item) => ({ ...item }));
  const third = loadSourceGraph(copies, [], ["app/main.ts"], cache);
  assert.ok(third.ok);
  assert.notEqual(third.value[0]?.module, first.value[0]?.module);
  assert.deepEqual(
    third.value.map((module) => [module.id, [...module.dependencies]]),
    first.value.map((module) => [module.id, [...module.dependencies]]),
  );
  // Without a cache the result is the same graph.
  const uncached = loadSourceGraph(inputs, [], ["app/main.ts"]);
  assert.ok(uncached.ok);
  assert.deepEqual(
    uncached.value.map((module) => module.id),
    first.value.map((module) => module.id),
  );
});

test("a source module loader selects IDs and parses fresh syntax on each load", async () => {
  const loaders = await import("../src/modules/index.ts");
  assert.equal(typeof loaders.createSourceModuleLoader, "function");
  const dependencies = new Map([["./lib.ts", "lib.ts"]]);
  const loader = loaders.createSourceModuleLoader([
    { id: "main.ts", text: 'import "./lib.ts";', dependencies },
    { id: "lib.ts", text: "export const value = 1;", dependencies: new Map() },
  ]);
  assert.deepEqual(loader.ids, ["main.ts", "lib.ts"]);
  const all = loader.load();
  const subset = loader.load(["lib.ts", "missing.ts"]);
  assert.deepEqual(
    subset.map((module) => module.id),
    ["lib.ts"],
  );
  assert.deepEqual(subset[0]?.module, all[1]?.module);
  assert.notEqual(subset[0]?.module, all[1]?.module);
  assert.equal(all[0]?.dependencies.get("./lib.ts"), "lib.ts");
  assert.deepEqual(loader.load([]), []);
});

test("source graphs select JavaScript grammar for .js/.mjs and TypeScript grammar for .ts/.mts", () => {
  const ambiguous = "const r = f(a < b, c > (d));";
  const jsGraph = loadSourceGraph(
    [
      input("app/main.js", "app", 'import "@app/dep";\n' + ambiguous),
      input("app/dep.mjs", "app", ambiguous),
    ],
    [{ packageId: "app", specifier: "@app/dep", target: "app/dep.mjs" }],
    ["app/main.js"],
  );
  assert.ok(jsGraph.ok, JSON.stringify(jsGraph));
  for (const mod of jsGraph.value) {
    const stmt = mod.module.statements.find((s) => s.kind === "variable");
    assert.ok(stmt?.kind === "variable");
    const init = stmt.declarations[0]?.initializer;
    assert.ok(init?.kind === "call");
    assert.equal(init.arguments.length, 2, mod.id);
    assert.equal(init.arguments[0]?.kind, "binary", mod.id);
    assert.equal(init.arguments[1]?.kind, "binary", mod.id);
  }

  const tsGraph = loadSourceGraph(
    [
      input("app/main.ts", "app", 'import "@app/dep";\n' + ambiguous),
      input("app/dep.mts", "app", ambiguous),
    ],
    [{ packageId: "app", specifier: "@app/dep", target: "app/dep.mts" }],
    ["app/main.ts"],
  );
  assert.ok(tsGraph.ok, JSON.stringify(tsGraph));
  for (const mod of tsGraph.value) {
    const stmt = mod.module.statements.find((s) => s.kind === "variable");
    assert.ok(stmt?.kind === "variable");
    const init = stmt.declarations[0]?.initializer;
    assert.ok(init?.kind === "call");
    assert.equal(init.arguments.length, 1, mod.id);
    assert.equal(init.arguments[0]?.kind, "call", mod.id);
  }

  // Explicit language override on SourceInput and SourceModuleText.
  const explicit = loadSourceGraph(
    [{ ...input("virtual", "app", ambiguous), language: "javascript" }],
    [],
    ["virtual"],
  );
  assert.ok(explicit.ok, JSON.stringify(explicit));
  const explicitStmt = explicit.value[0]?.module.statements[0];
  assert.ok(explicitStmt?.kind === "variable");
  const explicitInit = explicitStmt.declarations[0]?.initializer;
  assert.ok(explicitInit?.kind === "call");
  assert.equal(explicitInit.arguments.length, 2);
});

test("JavaScript modules in a source graph reject TypeScript-only syntax", () => {
  for (const text of [
    "let x: number = 1;",
    "const x = <number>y;",
    "enum E { A }",
    "interface I { a: number }",
    "declare const x: number;",
    'import type { T } from "./a.js";',
    "const x = y!;",
  ]) {
    const loaded = loadSourceGraph(
      [input("app/main.js", "app", text)],
      [],
      ["app/main.js"],
    );
    assert.equal(loaded.ok, false, text);
    if (!loaded.ok) {
      assert.equal(loaded.error.stage, "parse", text);
      assert.equal(loaded.error.syntax?.code, "SYNTAX_ERROR", text);
    }
  }
});

test("source graphs and loaders reject .cjs and .cts modules with an explicit diagnostic", async () => {
  const loaders = await import("../src/modules/index.ts");
  for (const id of ["app/main.cjs", "app/main.cts"]) {
    const rootLoaded = loadSourceGraph(
      [input(id, "app", "export const x = 1;")],
      [],
      [id],
    );
    assert.equal(rootLoaded.ok, false, id);
    if (!rootLoaded.ok) {
      assert.equal(rootLoaded.error.stage, "resolve");
      assert.match(
        rootLoaded.error.message,
        /CommonJS modules are not supported/,
      );
    }
    assert.throws(
      () =>
        loaders.createSourceModuleLoader([
          { id, text: "export const x = 1;", dependencies: new Map() },
        ]),
      /CommonJS modules are not supported/,
    );
  }

  const cjsImport = loadSourceGraph(
    [
      input("app/main.js", "app", 'import "./helper.cjs";'),
      input("app/helper.cjs", "app", "module.exports = 1;"),
    ],
    [],
    ["app/main.js"],
  );
  assert.equal(cjsImport.ok, false);
  if (!cjsImport.ok) {
    assert.equal(cjsImport.error.stage, "resolve");
    assert.match(cjsImport.error.message, /CommonJS modules are not supported/);
  }
});
