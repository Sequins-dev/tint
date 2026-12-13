import { test } from "node:test";
import assert from "node:assert/strict";
import { createSourceText } from "@tint/source/text";
import { parseModule, type Module } from "@tint/typescript/syntax";
import {
  closedWorldIntrinsics,
  generalIntrinsics,
  intrinsicInstallers,
} from "../src/program/intrinsics.ts";

function parse(text: string): Module {
  const bytes = new TextEncoder().encode(text),
    decoded = createSourceText(bytes, bytes.length);
  assert.ok(decoded.ok);
  const parsed = parseModule(decoded.value);
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.value;
}
const core = [
  "installErrorIntrinsics",
  "installArrayIntrinsics",
  "installObjectIntrinsics",
  "installFunctionIntrinsics",
  "installPrimitiveIntrinsics",
  "installIteratorConstructor",
  "installSymbolIntrinsics",
];
function extra(text: string): string[] {
  return generalIntrinsics([parse(text)]).filter(
    (installer) => !core.includes(installer),
  );
}

test("plain code installs only the core, in installation order", () => {
  const selected = generalIntrinsics([
    parse(
      "export function run() { let t = 0; for (const x of [1, 2]) t += x; return `${t}`.length; }",
    ),
  ]);
  assert.deepEqual(
    selected,
    intrinsicInstallers.filter((installer) => core.includes(installer)),
  );
});

test("named globals select their installers", () => {
  assert.deepEqual(extra("export const m = new Map(), s = new Set();"), [
    "installMapIntrinsics",
    "installSetIntrinsics",
  ]);
  assert.deepEqual(extra("export const b = new Uint8Array(2);"), [
    "installArrayBufferIntrinsics",
    "installTypedArrayIntrinsics",
  ]);
  assert.deepEqual(
    extra("export const v = new DataView(new ArrayBuffer(1));"),
    ["installArrayBufferIntrinsics", "installDataViewIntrinsics"],
  );
  assert.deepEqual(extra("export const x = Math.max(1, 2);"), [
    "installMathIntrinsics",
  ]);
  assert.deepEqual(extra("export const r = Reflect.has({}, 'a');"), [
    "installReflectIntrinsics",
  ]);
  assert.deepEqual(extra("export const w = new WeakMap();"), [
    "installWeakCollectionIntrinsics",
  ]);
  assert.deepEqual(extra("export const s = new SharedArrayBuffer(16);"), [
    "installArrayBufferIntrinsics",
    "installSharedArrayBufferIntrinsics",
  ]);
  assert.deepEqual(extra("export const a = Atomics.isLockFree(4);"), [
    "installAtomicsIntrinsics",
  ]);
});

test("a local binding of the same name does not select the global", () => {
  assert.deepEqual(
    extra("const Map = 1; export function run() { return Map; }"),
    [],
  );
});

test("syntax that creates objects selects their installers", () => {
  assert.deepEqual(extra("export const r = /a/g;"), [
    "installRegExpIntrinsics",
  ]);
  for (const text of [
    "export async function f() { return 1; }",
    "export const f = async () => 1;",
    "export const o = { async m() { return 1; } };",
    "export class C { async m() { return 1; } }",
    "export async function* g() { yield 1; }",
    "export const p = import('./x.js');",
    "export const v = await 1;",
    "export async function f(xs) { for await (const x of xs) {} }",
  ])
    assert.deepEqual(extra(text), ["installPromiseIntrinsics"], text);
  assert.deepEqual(extra("export function f(r) { using x = r; }"), [
    "installDisposableStackIntrinsics",
  ]);
  assert.deepEqual(extra("export async function f(r) { await using x = r; }"), [
    "installAsyncDisposableStackIntrinsics",
    "installPromiseIntrinsics",
  ]);
});

test("member operations that create objects select their installers", () => {
  assert.deepEqual(extra("export const m = 'abc'.match('b');"), [
    "installRegExpIntrinsics",
  ]);
  assert.deepEqual(extra("export const a = Array.fromAsync([1]);"), [
    "installPromiseIntrinsics",
  ]);
});

test("dynamic access to globals installs everything", () => {
  for (const text of [
    "export const g = globalThis;",
    "export const v = eval('1');",
    "export const f = Function('return 1');",
    "import vm from 'node:vm'; export const x = vm;",
    "export { createContext } from 'node:vm';",
    "export const p = import('node:vm');",
  ])
    assert.deepEqual(
      generalIntrinsics([parse(text)]),
      intrinsicInstallers,
      text,
    );
});

test("installer requirements accumulate in installation order across replayed modules", async () => {
  const { createGeneralIntrinsicPlan } =
    await import("../src/program/intrinsics.ts");
  const plan = createGeneralIntrinsicPlan();
  const a = parse("export const promise = Promise.resolve(1);");
  const b = parse("export const map = new Map();");
  plan.addModule(a);
  plan.addModule(b);
  plan.addModule(a);
  assert.deepEqual(plan.installers(), generalIntrinsics([a, b]));
  plan.addModule(parse("export const realm = globalThis;"));
  assert.deepEqual(plan.installers(), intrinsicInstallers);
});

test("usesDate stays false until Date or dynamic global access is referenced", async () => {
  const { createGeneralIntrinsicPlan } =
    await import("../src/program/intrinsics.ts");
  const plain = createGeneralIntrinsicPlan();
  plain.addModule(parse("export function run() { return 1 + 2; }"));
  assert.equal(plain.usesDate(), false);
  const shadowed = createGeneralIntrinsicPlan();
  shadowed.addModule(parse("const Date = 1; export const x = Date;"));
  assert.equal(shadowed.usesDate(), false);
  const direct = createGeneralIntrinsicPlan();
  direct.addModule(parse("export const d = new Date(2024, 0, 15);"));
  assert.equal(direct.usesDate(), true);
  const dynamic = createGeneralIntrinsicPlan();
  dynamic.addModule(parse("export const g = globalThis;"));
  assert.equal(dynamic.usesDate(), true);
});

test("node:worker_threads imports and MessageEvent select installWebEventIntrinsics", () => {
  assert.deepEqual(
    extra(
      'import { MessageChannel } from "node:worker_threads"; export const c = MessageChannel;',
    ),
    ["installWebEventIntrinsics"],
  );
  assert.deepEqual(
    extra(
      'import { MessagePort } from "worker_threads"; export const p = MessagePort;',
    ),
    ["installWebEventIntrinsics"],
  );
  assert.deepEqual(extra('export const e = new MessageEvent("message");'), [
    "installWebEventIntrinsics",
  ]);
});

test("general lowering wires weak, shared-memory, and date capabilities selectively", async () => {
  const { createGeneralLowering } = await import("../src/program/index.ts");
  const lowering = createGeneralLowering({
    runtime: {
      objects: "objects",
      modules: "modules",
      globalEnvironment: "global",
      environmentRecords: "records",
    },
    weakStorage: "weak-mod",
    sharedMemory: {
      sharedBlocks: "shared-blocks-mod",
      sharedAtomics: "shared-atomics-mod",
      memory: "memory-mod",
      adoptExternal: "ffi-primitives-mod",
    },
    dateTime: {
      clock: "clock-mod",
      fs: "fs-mod",
      files: "files-mod",
      tzif: "tzif-mod",
      timeZonePath: "/etc/localtime",
    },
    random: "random-mod",
  });
  function lowerOne(source: string) {
    const main = { id: "main", module: parse(source), dependencies: new Map() };
    const result = lowering.lower({
      modules: [main],
      available: [main],
      entry: "main",
      start: "run",
      boundaries: [],
    });
    assert.ok(result.ok, JSON.stringify(result));
    return result.value;
  }
  const plain = lowerOne("export function run() { return 1 + 2; }");
  assert.equal(plain.weakBindings, undefined);
  assert.equal(plain.hostBindings, undefined);
  assert.equal(plain.foreignMemoryBindings, undefined);
  assert.equal(plain.runtimes, undefined);

  const weak = lowerOne("export function run() { return new WeakMap(); }");
  assert.equal(weak.weakBindings?.length, 5);
  assert.equal(weak.hostBindings, undefined);
  assert.equal(weak.foreignMemoryBindings, undefined);

  const webEvents = lowerOne(
    "export function run() { return AbortSignal.any([]); }",
  );
  assert.equal(webEvents.weakBindings?.length, 5);
  assert.equal(webEvents.hostBindings, undefined);
  assert.equal(webEvents.foreignMemoryBindings, undefined);

  const sab = lowerOne(
    "export function run() { return new SharedArrayBuffer(16); }",
  );
  assert.equal(sab.weakBindings?.length, 5);
  assert.equal(sab.hostBindings?.length, 9);
  assert.equal(sab.foreignMemoryBindings?.length, 1);

  const date = lowerOne(
    "export function run() { return new Date(2024, 0, 15).getFullYear(); }",
  );
  assert.equal(date.weakBindings, undefined);
  assert.equal(date.foreignMemoryBindings, undefined);
  assert.deepEqual(date.hostBindings, [
    {
      module: "clock-mod",
      name: "wallClockMilliseconds",
      operation: "wall-clock-time",
    },
  ]);

  const rand = lowerOne("export function run() { return Math.random(); }");
  assert.equal(rand.weakBindings, undefined);
  assert.equal(rand.foreignMemoryBindings, undefined);
  assert.deepEqual(rand.hostBindings, [
    {
      module: "random-mod",
      name: "randomUint32",
      operation: "random-word",
    },
  ]);
});

test("closedWorldIntrinsics prunes unreferenced sub-installers in closed programs", () => {
  const jsonOnly = closedWorldIntrinsics([
    parse(
      "const obj = JSON.parse('{\"a\":1}'); export function run() { return obj.a; }",
    ),
  ]);
  assert.equal(jsonOnly.closedWorld, true);
  assert.equal(jsonOnly.json, true);
  assert.equal(jsonOnly.jsonParse, true);
  assert.equal(jsonOnly.jsonStringify, false);
  assert.equal(jsonOnly.date, false);
  assert.equal(jsonOnly.bigInt, false);
  assert.equal(jsonOnly.uri, false);
  assert.equal(jsonOnly.numberFormattingBasic, false);
  assert.equal(jsonOnly.numberLocaleString, false);
  assert.equal(jsonOnly.stringRegExp, false);
  assert.equal(jsonOnly.stringHTML, false);
  assert.equal(jsonOnly.stringBasicCasing, false);
  assert.equal(jsonOnly.stringLocaleCasing, false);
  assert.equal(jsonOnly.stringLocaleCompare, false);
  assert.equal(jsonOnly.stringNormalize, false);
  assert.equal(jsonOnly.arrayPrototypeCore, false);
  assert.equal(jsonOnly.arrayComposition, false);
  assert.equal(jsonOnly.arrayCopying, false);
  assert.equal(jsonOnly.arraySorting, false);
  assert.equal(jsonOnly.arraySyncFactories, false);
  assert.equal(jsonOnly.arrayFromAsync, false);
  assert.equal(jsonOnly.iteratorFrom, false);
  assert.equal(jsonOnly.iteratorConsumers, false);
  assert.equal(jsonOnly.iteratorSearch, false);
  assert.equal(jsonOnly.iteratorHelpers, false);

  const protoCalls = closedWorldIntrinsics([
    parse(
      'export function run(xs, s, n) { return xs.map((x) => x * 2).toSorted().concat([9]) && s.toUpperCase().normalize("NFC") && n.toFixed(2) && 1n; }',
    ),
  ]);
  assert.equal(protoCalls.closedWorld, true);
  assert.equal(protoCalls.arrayPrototypeCore, true);
  assert.equal(protoCalls.arrayCopying, true);
  assert.equal(protoCalls.arrayComposition, true);
  assert.equal(protoCalls.arraySorting, false);
  assert.equal(protoCalls.stringBasicCasing, true);
  assert.equal(protoCalls.stringLocaleCasing, false);
  assert.equal(protoCalls.stringNormalize, true);
  assert.equal(protoCalls.stringLocaleCompare, false);
  assert.equal(protoCalls.numberFormattingBasic, true);
  assert.equal(protoCalls.numberLocaleString, false);
  assert.equal(protoCalls.bigInt, true);

  const localeAndUri = closedWorldIntrinsics([
    parse(
      'export function run(s, n) { return encodeURI(s) + s.localeCompare("b") + s.toLocaleLowerCase() + n.toLocaleString(); }',
    ),
  ]);
  assert.equal(localeAndUri.closedWorld, true);
  assert.equal(localeAndUri.uri, true);
  assert.equal(localeAndUri.stringLocaleCompare, true);
  assert.equal(localeAndUri.stringLocaleCasing, true);
  assert.equal(localeAndUri.numberLocaleString, true);
});

test("closedWorldIntrinsics falls back to open-world when prototypes or dynamic access are observable", () => {
  const openWorldCases = [
    "export const g = globalThis;",
    "export const v = eval('1');",
    "export const f = Function('return 1');",
    "export const r = Reflect.ownKeys({});",
    "export const p = new Proxy({}, {});",
    "export const i = Intl.NumberFormat;",
    "export const t = Temporal.Now;",
    "export const k = Object.getOwnPropertyNames(Array.prototype);",
    "export const d = Object.getOwnPropertyDescriptors(String.prototype);",
    "export const m = Array.prototype;",
    "export function f(o, k) { return o[k]; }",
    "export function f(o) { const out = []; for (const k in o) out.push(k); return out; }",
    "export function f(o) { return { ...o }; }",
    "export function f(o) { const { a, ...rest } = o; return rest; }",
    "export function f(o, k) { const { [k]: v } = o; return v; }",
  ];
  for (const text of openWorldCases) {
    const plan = closedWorldIntrinsics([parse(text)]);
    assert.equal(plan.closedWorld, false, text);
    assert.equal(plan.stringLocaleCompare, true, text);
    assert.equal(plan.stringNormalize, true, text);
    assert.equal(plan.numberLocaleString, true, text);
    assert.equal(plan.arrayPrototypeCore, true, text);
    assert.equal(plan.iteratorHelpers, true, text);
  }
  // Numeric literal indexing stays closed-world (does not observe prototype method names).
  const numericIndex = closedWorldIntrinsics([
    parse("export function f(xs) { return xs[0] + xs[1]; }"),
  ]);
  assert.equal(numericIndex.closedWorld, true);
  // String literal indexing stays closed-world and records the member name.
  const stringIndex = closedWorldIntrinsics([
    parse('export function f(s) { return s["normalize"](); }'),
  ]);
  assert.equal(stringIndex.closedWorld, true);
  assert.equal(stringIndex.stringNormalize, true);
  assert.equal(stringIndex.stringLocaleCompare, false);
});

test("general lowering emits modular sub-installers and pruned stubs for closed-world programs only", async () => {
  const { createGeneralLowering } = await import("../src/program/index.ts");
  const lowering = createGeneralLowering({
    runtime: {
      objects: "objects",
      modules: "modules",
      globalEnvironment: "global",
      environmentRecords: "records",
    },
  });
  function hostImports(source: string): string[] {
    const main = { id: "main", module: parse(source), dependencies: new Map() };
    const result = lowering.lower({
      modules: [main],
      available: [main],
      entry: "main",
      start: "run",
      boundaries: [],
    });
    assert.ok(result.ok, JSON.stringify(result));
    const host = result.value.modules.find((m) => m.id === result.value.entry);
    assert.ok(host);
    const names: string[] = [];
    for (const imp of host.module.imports) {
      if (host.dependencies.get(imp.specifier) === "objects") {
        for (const binding of imp.bindings) {
          if (!binding.typeOnly && !binding.namespace)
            names.push(binding.imported);
        }
      }
    }
    return names;
  }

  const closedImports = hostImports(
    "const x = JSON.parse('{\"n\":1}'); export function run() { return x.n; }",
  );
  assert.ok(closedImports.includes("installCorePrimitiveIntrinsics"));
  assert.ok(closedImports.includes("installJSONCore"));
  assert.ok(closedImports.includes("installJSONParseMethod"));
  assert.ok(closedImports.includes("installProgramArrayCoreIntrinsics"));
  assert.ok(closedImports.includes("installIteratorConstructorBase"));
  assert.ok(closedImports.includes("installPrunedMethod"));
  assert.ok(closedImports.includes("installPrunedMethods"));
  assert.ok(!closedImports.includes("installPrimitiveIntrinsics"));
  assert.ok(!closedImports.includes("installProgramArrayIntrinsics"));
  assert.ok(!closedImports.includes("installIteratorConstructor"));
  assert.ok(!closedImports.includes("installJSONStringifyMethod"));
  assert.ok(!closedImports.includes("installStringLocaleCompare"));
  assert.ok(!closedImports.includes("installNumberLocaleString"));

  const openImports = hostImports(
    "export function run() { return Object.getOwnPropertyNames(Array.prototype).length; }",
  );
  assert.ok(openImports.includes("installPrimitiveIntrinsics"));
  assert.ok(openImports.includes("installProgramArrayIntrinsics"));
  assert.ok(openImports.includes("installIteratorConstructor"));
  assert.ok(!openImports.includes("installPrunedMethod"));
  assert.ok(!openImports.includes("installPrunedMethods"));
});
