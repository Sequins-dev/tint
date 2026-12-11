import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";
import { nativeArtifact, runNativeBatch } from "./native-target-runner.ts";

const jsGrammarFixture = `
function f(...args) { return args.length; }
const a = 1, b = 2, c = 3, d = 4;
function attempt(label, fn) {
  try { console.log(label + "=" + String(fn())); }
  catch (e) { console.log(label + "=threw " + e.name); }
}
export function run() {
  attempt("two-args", () => f(a < b, c > (d)));
  attempt("relational-chain", () => a < b > (c));
  attempt("template", () => f(a < b, c > \`t\`));
  attempt("new-chain", () => { class A {} return new A < b > (c); });
  attempt("optional-chain", () => { const o = { p: 1 }; return o?.p < b > (c); });
  attempt("asi-chain", () => {
    const r = a < b >
      c;
    return r;
  });
  attempt("type-asi", () => {
    let type = 0, Total = 0;
    type
    Total = 5;
    return Total;
  });
  attempt("satisfies-asi", () => {
    let x = 1, satisfies = 2;
    x
    satisfies = 3;
    return satisfies;
  });
  return 42;
}
`;

function runInNode(source: string): string {
  const dir = mkdtempSync(join(tmpdir(), "tint-js-grammar-node-"));
  try {
    const modPath = join(dir, "fixture.mjs");
    writeFileSync(modPath, source);
    const runnerPath = join(dir, "run.mjs");
    writeFileSync(
      runnerPath,
      'import { run } from "./fixture.mjs";\nconst code = run();\nif (code !== 42) process.exit(1);\n',
    );
    const res = spawnSync(process.execPath, [runnerPath], {
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    return res.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function verifyHostedFixtureOutput(
  path: string,
  expectedStatus: number,
  expectedStdout: string,
): void {
  const artifact = nativeArtifact(
    nativeFixtureTarget().name,
    path,
    path + ".manifest.json",
  );
  const mode = process.env.TINT_BUILD_ONLY;
  if (mode === "1" || mode === "defer-admission") return;
  try {
    const [result] = runNativeBatch([{ artifact }]);
    assert.ok(result !== undefined);
    assert.equal(result.kind, "exited", JSON.stringify(result));
    if (result.kind !== "exited") return;
    assert.equal(result.status, expectedStatus, JSON.stringify(result));
    assert.equal(result.stdout, expectedStdout);
  } finally {
    if (process.env.TINT_KEEP_NATIVE !== "1")
      rmSync(dirname(path), { recursive: true, force: true });
  }
}

test("JavaScript hosted fixture matches Node on generic-call and ASI grammar ambiguities", () => {
  const expected = runInNode(jsGrammarFixture);
  assert.equal(
    expected,
    [
      "two-args=2",
      "relational-chain=false",
      "template=2",
      "new-chain=false",
      "optional-chain=false",
      "asi-chain=false",
      "type-asi=5",
      "satisfies-asi=3",
    ].join("\n") + "\n",
  );

  const path = prepareHostedFixture(
    jsGrammarFixture,
    "js-source-grammar",
    [],
    [],
    [],
    [],
    {
      managedBytes: 4194304,
      allocationCapacity: 65536,
      language: "javascript",
    },
  );
  verifyHostedFixtureOutput(path, 42, expected);
});

test("mixed TS entry importing a .js module parses each with its own grammar", () => {
  const jsDep = `
function f(...args) { return args.length; }
const a = 1, b = 2, c = 3, d = 4;
export function jsCount() {
  return f(a < b, c > (d));
}
`;
  const tsEntry = `
import { jsCount } from "./dep.js";
function id<T>(x: T): T { return x; }
export function run(): number {
  const fromTs: number = id<number>(40);
  const fromJs: number = jsCount();
  console.log("sum=" + String(fromTs + fromJs));
  return fromTs + fromJs;
}
`;
  const path = prepareHostedFixture(
    tsEntry,
    "mixed-ts-js-grammar",
    [["./dep.js", "dep.js"]],
    [],
    [],
    [],
    {
      managedBytes: 4194304,
      allocationCapacity: 65536,
      replaySources: [{ id: "dep.js", text: jsDep, dependencies: new Map() }],
    },
  );
  verifyHostedFixtureOutput(path, 42, "sum=42\n");
});

function runTsInNode(modules: Record<string, string>, entry: string): string {
  const dir = mkdtempSync(join(tmpdir(), "tint-ts-grammar-node-"));
  try {
    for (const [name, source] of Object.entries(modules)) {
      const transpiled = ts.transpileModule(source, {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
        },
        fileName: name,
      });
      writeFileSync(
        join(dir, name.replace(/\.ts$/, ".mjs")),
        transpiled.outputText,
      );
    }
    const runnerPath = join(dir, "run.mjs");
    writeFileSync(
      runnerPath,
      `import { run } from "./${entry.replace(/\.ts$/, ".mjs")}";\nconst code = run();\nif (code !== 42) process.exit(1);\n`,
    );
    const res = spawnSync(process.execPath, [runnerPath], {
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    return res.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("TypeScript decorated exports, contextual ASI, default interface, multi-index, and tuple rest match Node", () => {
  const decDefaultMod = `
const order: string[] = [];
function tag(label: string) {
  return function <T extends new (...a: any[]) => any>(value: T, ctx: ClassDecoratorContext): T {
    order.push(label + ":" + String(ctx.name));
    return value;
  };
}
export default @tag("outer") @tag("inner") class Foo { static n: number = 1; } export const sameRef = Foo;
export function checkDefault(): string {
  return String(Foo.n) + "," + typeof Foo + "," + String(Foo === sameRef) + "," + order.join(">");
}
`;
  const decExportMod = `
const log: string[] = [];
function mark(label: string) {
  return function <T extends new (...a: any[]) => any>(value: T, ctx: ClassDecoratorContext): T {
    log.push(label + ":" + String(ctx.name));
    return value;
  };
}
@mark("a1") @mark("a2") export class First {}
export @mark("b1") @mark("b2") class Second {}
@mark("c1") @mark("c2") export default class Third {}
export function checkDecoratedExports(): string {
  return [
    First.name,
    Second.name,
    Third.name,
    typeof First,
    typeof Second,
    typeof Third,
    log.join(","),
  ].join("|");
}
`;
  const defaultIfaceMod = `
export default interface Shape {
  a: number;
  b: number;
}
export function sumShape(): number {
  const s: Shape = { a: 1, b: 3 };
  return s.a + s.b;
}
`;
  const entrySource = `
import DefFoo, { checkDefault, sameRef } from "./dec-default.mjs";
import DefThird, { First, Second, checkDecoratedExports } from "./dec-export.mjs";
import { sumShape } from "./default-iface.mjs";

interface DualIndex {
  [k: string]: unknown;
  [i: number]: string;
}
type InlineDual = {
  [k: string]: unknown;
  [i: number]: string;
};

function takeTupleRest(...args: [a: number, b?: string]): string {
  return String(args[0]) + "/" + String(args[1] ?? "none") + "/" + String(args.length);
}

export function run(): number {
  console.log("dec-default=" + checkDefault() + "," + String(DefFoo === sameRef));
  console.log("dec-export=" + checkDecoratedExports() + "," + String(typeof DefThird) + "," + First.name + "," + Second.name);
  console.log("default-iface=" + String(sumShape()));

  let type = 0, Total = 0;
  type
  Total = 5;
  let declare = 1;
  declare
  function afterDeclare(): number { return 7; }
  let x = 1, as = 2, satisfies = 3;
  x
  as = 4;
  x
  satisfies = 6;
  console.log("ts-asi=" + String(Total) + "," + String(afterDeclare()) + "," + String(as) + "," + String(satisfies));

  const d: DualIndex = { 0: "zero", extra: 1 };
  const e: InlineDual = { 0: "z", extra: 2 };
  console.log("multi-index=" + String(d[0]) + "," + String(d["extra"]) + "," + String(e[0]) + "," + String(e["extra"]));

  console.log("tuple-rest=" + takeTupleRest(1, "x") + ";" + takeTupleRest(2));
  return 42;
}
`;
  const expected = runTsInNode(
    {
      "dec-default.ts": decDefaultMod,
      "dec-export.ts": decExportMod,
      "default-iface.ts": defaultIfaceMod,
      "entry.ts": entrySource,
    },
    "entry.ts",
  );
  assert.equal(
    expected,
    [
      "dec-default=1,function,true,inner:Foo>outer:Foo,true",
      "dec-export=First|Second|Third|function|function|function|a2:First,a1:First,b2:Second,b1:Second,c2:Third,c1:Third,function,First,Second",
      "default-iface=4",
      "ts-asi=5,7,4,6",
      "multi-index=zero,1,z,2",
      "tuple-rest=1/x/2;2/none/1",
    ].join("\n") + "\n",
  );

  const path = prepareHostedFixture(
    entrySource,
    "ts-decorated-exports-and-gaps",
    [
      ["./dec-default.mjs", "dec-default.ts"],
      ["./dec-export.mjs", "dec-export.ts"],
      ["./default-iface.mjs", "default-iface.ts"],
    ],
    [],
    [],
    [],
    {
      managedBytes: 8388608,
      allocationCapacity: 131072,
      replaySources: [
        { id: "dec-default.ts", text: decDefaultMod, dependencies: new Map() },
        { id: "dec-export.ts", text: decExportMod, dependencies: new Map() },
        {
          id: "default-iface.ts",
          text: defaultIfaceMod,
          dependencies: new Map(),
        },
      ],
    },
  );
  verifyHostedFixtureOutput(path, 42, expected);
});
