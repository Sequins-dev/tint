// Verbatim module erasure: unused value imports (named, namespace, default),
// inline type-only imports (`import { type T } from ...`), and inline type-only
// re-exports (`export { type T } from ...`) preserve their module requests and
// side effects in ECMAScript evaluation order (including cycles and thrown
// errors), while `import type` and `export type` declarations are fully erased.
// Node computes the expected traces from the same source files; the native
// binary runs each case lazily in its own isolated LLDB process.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import ts from "typescript";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import {
  cleanupNativeBinary,
  generalRunDispatcher,
  nodeProcessModule,
  parseFixtureModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";

interface InlineModule {
  readonly file: string;
  readonly id: string;
  readonly text: string;
  readonly deps?: readonly [string, string][];
}

const sharedModules: readonly InlineModule[] = [
  {
    file: "side-a.ts",
    id: "fixture:side-a",
    text: `const g = globalThis as { __tintOrder?: string[] };
(g.__tintOrder ??= []).push("a");
export const marker: number = 1;
export const second: number = 2;`,
  },
  {
    file: "side-b.ts",
    id: "fixture:side-b",
    text: `const g = globalThis as { __tintOrder?: string[] };
(g.__tintOrder ??= []).push("b");
export const unusedNs: number = 2;`,
  },
  {
    file: "side-c.ts",
    id: "fixture:side-c",
    text: `const g = globalThis as { __tintOrder?: string[] };
(g.__tintOrder ??= []).push("c");
export default 3;`,
  },
  {
    file: "side-d.ts",
    id: "fixture:side-d",
    text: `const g = globalThis as { __tintOrder?: string[] };
(g.__tintOrder ??= []).push("d");
export type InlineT = number;`,
  },
  {
    file: "side-e.ts",
    id: "fixture:side-e",
    text: `const g = globalThis as { __tintOrder?: string[] };
(g.__tintOrder ??= []).push("e");
export type ReExportT = string;`,
  },
  {
    file: "side-skipped.ts",
    id: "fixture:side-skipped",
    text: `const g = globalThis as { __tintOrder?: string[] };
(g.__tintOrder ??= []).push("skipped");
export type SkippedT = number;`,
  },
  {
    file: "side-skipped-reexport.ts",
    id: "fixture:side-skipped-reexport",
    text: `const g = globalThis as { __tintOrder?: string[] };
(g.__tintOrder ??= []).push("skipped-reexport");
export type SkippedReExportT = string;`,
  },
  {
    file: "typed-entry.ts",
    id: "fixture:typed-entry",
    text: `import { marker } from "./side-a.ts";
import * as ns from "./side-b.ts";
import def from "./side-c.ts";
import { type InlineT } from "./side-d.ts";
export { type ReExportT } from "./side-e.ts";
import { second } from "./side-a.ts";
import type { SkippedT } from "./side-skipped.ts";
export type { SkippedReExportT } from "./side-skipped-reexport.ts";
export type KeepTypes = InlineT | SkippedT;
const g = globalThis as { __tintOrder?: string[] };
(g.__tintOrder ??= []).push("typed-entry");
export function trace(): string {
  return (g.__tintOrder ?? []).join(",");
}`,
    deps: [
      ["./side-a.ts", "fixture:side-a"],
      ["./side-b.ts", "fixture:side-b"],
      ["./side-c.ts", "fixture:side-c"],
      ["./side-d.ts", "fixture:side-d"],
      ["./side-e.ts", "fixture:side-e"],
      ["./side-skipped.ts", "fixture:side-skipped"],
      ["./side-skipped-reexport.ts", "fixture:side-skipped-reexport"],
    ],
  },
  {
    file: "untyped-a.ts",
    id: "fixture:untyped-a",
    text: `(globalThis.__tintUntypedOrder ??= []).push("ua");
export const marker = 1;
export const second = 2;`,
  },
  {
    file: "untyped-b.ts",
    id: "fixture:untyped-b",
    text: `(globalThis.__tintUntypedOrder ??= []).push("ub");
export const unusedNs = 2;`,
  },
  {
    file: "untyped-c.ts",
    id: "fixture:untyped-c",
    text: `(globalThis.__tintUntypedOrder ??= []).push("uc");
export default 3;`,
  },
  {
    file: "untyped-entry.ts",
    id: "fixture:untyped-entry",
    text: `import { marker } from "./untyped-a.ts";
import * as ns from "./untyped-b.ts";
import def from "./untyped-c.ts";
import { second } from "./untyped-a.ts";
(globalThis.__tintUntypedOrder ??= []).push("untyped-entry");
export function trace() {
  return (globalThis.__tintUntypedOrder ?? []).join(",");
}`,
    deps: [
      ["./untyped-a.ts", "fixture:untyped-a"],
      ["./untyped-b.ts", "fixture:untyped-b"],
      ["./untyped-c.ts", "fixture:untyped-c"],
    ],
  },
  {
    file: "cycle-a.ts",
    id: "fixture:cycle-a",
    text: `import { fromB } from "./cycle-b.ts";
(globalThis.__tintCycleOrder ??= []).push("cycle-a");
export const fromA = 1;`,
    deps: [["./cycle-b.ts", "fixture:cycle-b"]],
  },
  {
    file: "cycle-b.ts",
    id: "fixture:cycle-b",
    text: `import { fromA } from "./cycle-a.ts";
(globalThis.__tintCycleOrder ??= []).push("cycle-b");
export const fromB = 2;`,
    deps: [["./cycle-a.ts", "fixture:cycle-a"]],
  },
  {
    file: "cycle-entry.ts",
    id: "fixture:cycle-entry",
    text: `import { fromA } from "./cycle-a.ts";
(globalThis.__tintCycleOrder ??= []).push("cycle-entry");
export function trace() {
  return (globalThis.__tintCycleOrder ?? []).join(",");
}`,
    deps: [["./cycle-a.ts", "fixture:cycle-a"]],
  },
  {
    file: "throwing-mod.ts",
    id: "fixture:throwing-mod",
    text: `export const marker = 1;
throw new Error("boom-unused");`,
  },
  {
    file: "throwing-entry.ts",
    id: "fixture:throwing-entry",
    text: `import { marker } from "./throwing-mod.ts";
export const reached = true;`,
    deps: [["./throwing-mod.ts", "fixture:throwing-mod"]],
  },
  {
    file: "throwing-inline-mod.ts",
    id: "fixture:throwing-inline-mod",
    text: `export type BoomT = number;
throw new Error("boom-inline-type");`,
  },
  {
    file: "throwing-inline-entry.ts",
    id: "fixture:throwing-inline-entry",
    text: `import { type BoomT } from "./throwing-inline-mod.ts";
export type Alias = BoomT;
export const reached = true;`,
    deps: [["./throwing-inline-mod.ts", "fixture:throwing-inline-mod"]],
  },
  {
    file: "throwing-skipped-mod.ts",
    id: "fixture:throwing-skipped-mod",
    text: `export type SkippedBoomT = number;
throw new Error("boom-must-not-run");`,
  },
  {
    file: "type-only-skips-throwing-entry.ts",
    id: "fixture:type-only-skips-throwing-entry",
    text: `import type { SkippedBoomT } from "./throwing-skipped-mod.ts";
export type { SkippedBoomT } from "./throwing-skipped-mod.ts";
export function trace(): string {
  return "ok";
}`,
    deps: [["./throwing-skipped-mod.ts", "fixture:throwing-skipped-mod"]],
  },
];

interface SideEffectCase {
  readonly name: string;
  readonly title: string;
  readonly body: string;
  readonly deps: readonly [string, string][];
}

const cases: readonly SideEffectCase[] = [
  {
    name: "typed-order",
    title:
      "typed unused imports and inline type imports preserve evaluation order while import/export type skip evaluation",
    body: `export async function trace() {
  const mod = await import("./typed-entry.ts");
  return mod.trace();
}`,
    deps: [["./typed-entry.ts", "fixture:typed-entry"]],
  },
  {
    name: "untyped-order",
    title:
      "untyped unused named, namespace, and default imports preserve side effects and order",
    body: `export async function trace() {
  const mod = await import("./untyped-entry.ts");
  return mod.trace();
}`,
    deps: [["./untyped-entry.ts", "fixture:untyped-entry"]],
  },
  {
    name: "cycle-order",
    title: "cycles formed via unused imports match ECMAScript evaluation order",
    body: `export async function trace() {
  const mod = await import("./cycle-entry.ts");
  return mod.trace();
}`,
    deps: [["./cycle-entry.ts", "fixture:cycle-entry"]],
  },
  {
    name: "throwing-unused-import",
    title:
      "unused import of a throwing module rejects evaluation with that error",
    body: `export async function trace() {
  try {
    await import("./throwing-entry.ts");
    return "no-throw";
  } catch (error) {
    return (error instanceof Error ? "Error:" : "Other:") + String(error && error.message);
  }
}`,
    deps: [["./throwing-entry.ts", "fixture:throwing-entry"]],
  },
  {
    name: "throwing-inline-type-import",
    title:
      "inline type-only import of a throwing module still evaluates and rejects",
    body: `export async function trace() {
  try {
    await import("./throwing-inline-entry.ts");
    return "no-throw";
  } catch (error) {
    return (error instanceof Error ? "Error:" : "Other:") + String(error && error.message);
  }
}`,
    deps: [["./throwing-inline-entry.ts", "fixture:throwing-inline-entry"]],
  },
  {
    name: "type-only-skips-throwing",
    title:
      "import type and export type do not evaluate a throwing target module",
    body: `export async function trace() {
  const mod = await import("./type-only-skips-throwing-entry.ts");
  return mod.trace();
}`,
    deps: [
      [
        "./type-only-skips-throwing-entry.ts",
        "fixture:type-only-skips-throwing-entry",
      ],
    ],
  },
];

function nodeExpectations(): Record<string, string> {
  const directory = mkdtempSync(join(tmpdir(), "tint-import-side-effects-"));
  try {
    for (const mod of sharedModules)
      writeFileSync(join(directory, mod.file), mod.text);
    for (const entry of cases)
      writeFileSync(join(directory, `case-${entry.name}.ts`), entry.body);
    writeFileSync(
      join(directory, "runner.mjs"),
      `const out = {};
for (const name of ${JSON.stringify(cases.map((entry) => entry.name))}) {
  const mod = await import("./case-" + name + ".ts");
  out[name] = await mod.trace();
}
console.log(JSON.stringify(out));
`,
    );
    const run = spawnSync(
      process.execPath,
      ["--experimental-transform-types", "--no-warnings", "runner.mjs"],
      { cwd: directory, encoding: "utf8", env: { ...process.env, TZ: "UTC" } },
    );
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout) as Record<string, string>;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

let suiteBinary: string | undefined;
function sideEffectSuiteBinary(): string {
  if (suiteBinary !== undefined) return suiteBinary;
  const expected = nodeExpectations();
  assert.equal(expected["typed-order"], "a,b,c,d,e,typed-entry");
  assert.equal(expected["untyped-order"], "ua,ub,uc,untyped-entry");
  assert.equal(expected["cycle-order"], "cycle-b,cycle-a,cycle-entry");
  assert.equal(expected["throwing-unused-import"], "Error:boom-unused");
  assert.equal(
    expected["throwing-inline-type-import"],
    "Error:boom-inline-type",
  );
  assert.equal(expected["type-only-skips-throwing"], "ok");

  const caseEntries = cases.map((entry) => {
    const specifier = `./case-${entry.name}.ts`;
    const id = `fixture:case-${entry.name}`;
    const text =
      entry.body +
      `\nexport async function run() {\n  return (await trace()) === ${JSON.stringify(expected[entry.name])} ? 42 : 1;\n}\n`;
    return {
      name: entry.name,
      specifier,
      id,
      text,
      deps: entry.deps,
    };
  });
  const dispatcher = generalRunDispatcher(caseEntries);
  const modules = [
    ...sharedModules.map((mod) =>
      parseFixtureModule(mod.id, mod.text, mod.deps ?? []),
    ),
    ...caseEntries.map((entry) =>
      parseFixtureModule(entry.id, entry.text, entry.deps),
    ),
  ];
  suiteBinary = sharedFixtureImage(
    "module-side-effect-imports-suite",
    [
      dispatcher,
      ...sharedModules.map((mod) => mod.text),
      ...caseEntries.map((entry) => entry.text),
    ],
    () =>
      prepareHostedFixture(
        dispatcher,
        "module-side-effect-imports-suite",
        [
          ["node:process", nodeProcessModule],
          ...caseEntries.map(({ specifier, id }): [string, string] => [
            specifier,
            id,
          ]),
        ],
        modules,
        [],
        [],
        {
          nodeEventLoop: false,
          managedBytes: 67108864,
          allocationCapacity: 1048576,
        },
      ),
  );
  return suiteBinary;
}

after(() => {
  cleanupNativeBinary(suiteBinary);
});

for (const entry of cases)
  test(entry.title, () => {
    runNativeSuiteCase(sideEffectSuiteBinary(), [entry.name]);
  });

const tsSyntaxAndTypesFixture = `
// Function overloads (top-level & exported)
function format(x: number): string;
function format(x: string): string;
function format(x: number | string): string {
  return typeof x === "number" ? "n:" + x : "s:" + x;
}
export function double(x: number): number;
export function double(x: string): string;
export function double(x: number | string): number | string {
  return typeof x === "number" ? x * 2 : x + x;
}

// Non-instantiated namespace (pure types, erased)
namespace TypesOnly {
  export interface Box { v: number }
  export type Pair = [first: number, second?: string];
}
import BoxAlias = TypesOnly.Box;

// Instantiated namespaces, dotted namespaces, module keyword, merging
namespace Counter {
  export let value = 0;
  export function inc(step: number): number {
    value += step;
    return value;
  }
  export function snapshot(): { value: number } {
    return { value };
  }
}
namespace Counter {
  export const offset = 3;
}
namespace Deep.Leaf {
  export const factor = 4;
}
module LegacyMod {
  export const bonus = 5;
}
function greet(name: string): string {
  return greet.prefix + name;
}
namespace greet {
  export const prefix = "hi-";
}
class Tagged {
  id: number;
  constructor(id: number) { this.id = id; }
}
namespace Tagged {
  export const kind = "T";
}
enum Color { Red = 1, Blue = 2 }
namespace Color {
  export function describe(c: Color): string {
    return Color[c] + ":" + c;
  }
}
import factor = Deep.Leaf.factor;

// Merged namespace unqualified cross-block references (all member kinds,
// shadowing, privacy, nested A.B.C merges, forward refs, destructuring writes)
enum MergedEnumShadow { Outer = 99 }
namespace Geo {
  const secret = 777;
  export const unit = "m";
  export let count = 1;
  export var total = 2;
  export const { dx, dy } = { dx: 3, dy: 4 };
  export function scale(n: number): number { return n * 2; }
  export class Box {
    readonly v: number;
    constructor(v: number) { this.v = v; }
  }
  export enum Kind { A = 10 }
  export namespace Sub {
    export const tag = "sub";
  }
  export function peekSecret(): number { return secret; }
  export function readLater(): number { return laterVal; }
}
namespace Geo {
  export const extra = unit + "!";
  export const fromFn = scale(5);
  export const fromClass = new Box(8).v;
  export const fromEnumA = Kind.A;
  export import SubTag = Sub.tag;
  export const fromSub = Sub.tag + ":" + SubTag;
  export const laterVal = 42;
  export function mutateAll(): string {
    count = 6;
    total += 3;
    count++;
    [count, total] = [total, count];
    ({ count } = { count: count + 10 });
    const snap = { count, total };
    return [snap.count, snap.total, dx + dy, typeof unit, typeof secret].join(",");
  }
}
namespace Geo {
  export enum Kind { B = 20 }
  export const fromMergedEnum = Kind.A + Kind.B;
}
namespace GeoShadow {
  export const v = 1;
  export function f(): number { return 2; }
}
namespace GeoShadow {
  const v = 10;
  function f(): number { return 20; }
  export const out = v + f();
  export function paramShadow(v: number): number { return v; }
}
namespace NestedA {
  export const top = 100;
  export const shadowed = 1;
}
namespace NestedA.B.C {
  export const base = 7;
  export const shadowed = 2;
}
namespace NestedA.B {
  export namespace C {
    export const combined = base + top + shadowed;
  }
}
namespace NestedA {
  export namespace B.C {
    export const finalVal = combined;
  }
}

// Definite assignment, angle-bracket assertions, instantiation expressions
let deferred!: number;
function initDeferred(): void { deferred = 7; }
initDeferred();
const castNum = <number>(11 as unknown);
function identity<const T>(x: T): T { return x; }
const numId = identity<number>;

// Full TS 6.0.3 type grammar in annotations only
type Cond<X> = X extends string ? 1 : 2;
type Elem<X> = X extends Array<infer E extends number> ? E : never;
type Mapped<T> = { -readonly [K in keyof T as \`k_\${string & K}\`]-?: T[K] };
type Tpl = \`v_\${number}\`;
type Big = 1n | -1n;
type AbsCtor = abstract new () => object;
type ObjSig = { get x(): number; set x(v: number); (): void };
interface Variance<in out T> { value: T }
declare const ambientMulti: number
  | string;
function isStr(x: unknown): x is string { return typeof x === "string"; }
function assertNum(x: unknown): asserts x is number {
  if (typeof x !== "number") throw new Error("not number");
}
const arrowGuard = (x: unknown): x is number => typeof x === "number";

const box: BoxAlias = { v: 1 };
assertNum(castNum);
const summary = [
  format(1),
  format("a"),
  double(6),
  double("x"),
  Counter.inc(2),
  Counter.snapshot().value,
  Counter.offset,
  factor,
  LegacyMod.bonus,
  greet("tint"),
  new Tagged(9).id + Tagged.kind,
  Color.describe(Color.Blue),
  deferred,
  castNum,
  numId(13),
  isStr("ok"),
  arrowGuard(box.v),
  MergedEnumShadow.Outer,
  Geo.extra,
  Geo.fromFn,
  Geo.fromClass,
  Geo.fromEnumA,
  Geo.fromMergedEnum,
  Geo.fromSub,
  Geo.peekSecret(),
  Geo.readLater(),
  Geo.mutateAll(),
  GeoShadow.out,
  GeoShadow.paramShadow(55),
  NestedA.B.C.finalVal,
].join("|");
console.log(summary);
`;

test("TS declaration syntax, namespaces, overloads, assertions, instantiation expressions, and type grammar match tsc 6.0.3 natively", () => {
  const transpiled = ts.transpileModule(tsSyntaxAndTypesFixture, {
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
    },
  });
  assert.equal(transpiled.diagnostics?.length ?? 0, 0);
  const directory = mkdtempSync(join(tmpdir(), "tint-ts-syntax-diff-"));
  let nodeOutput = "";
  try {
    const file = join(directory, "fixture.mjs");
    writeFileSync(file, transpiled.outputText);
    const run = spawnSync(process.execPath, [file], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    nodeOutput = run.stdout.trim();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  assert.equal(
    nodeOutput,
    "n:1|s:a|12|xx|2|2|3|4|5|hi-tint|9T|Blue:2|7|11|13|true|true|99|m!|10|8|10|30|sub:sub|777|42|15,7,7,string,undefined|30|55|109",
  );

  const binary = prepareHostedFixture(
    tsSyntaxAndTypesFixture,
    "ts-syntax-and-types-diff",
    [],
    [],
    [],
    [],
    {
      managedBytes: 67108864,
      allocationCapacity: 524288,
    },
  );
  const results = runNativeSuiteCase(binary, [], {
    cleanup: true,
    expectedStatus: 0,
    runs: 1,
  });
  for (const res of results) {
    assert.equal(res.kind, "exited");
    if (res.kind === "exited") {
      assert.equal(res.stdout.trim(), nodeOutput);
    }
  }
});
