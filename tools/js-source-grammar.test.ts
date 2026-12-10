import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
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
  try {
    const artifact = nativeArtifact(
      nativeFixtureTarget().name,
      path,
      path + ".manifest.json",
    );
    const [result] = runNativeBatch([{ artifact }]);
    assert.ok(result !== undefined);
    assert.equal(result.kind, "exited", JSON.stringify(result));
    if (result.kind !== "exited") return;
    assert.equal(result.status, 42, JSON.stringify(result));
    assert.equal(result.stdout, expected);
  } finally {
    rmSync(dirname(path), { recursive: true, force: true });
  }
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
  try {
    const artifact = nativeArtifact(
      nativeFixtureTarget().name,
      path,
      path + ".manifest.json",
    );
    const [result] = runNativeBatch([{ artifact }]);
    assert.ok(result !== undefined);
    assert.equal(result.kind, "exited", JSON.stringify(result));
    if (result.kind !== "exited") return;
    assert.equal(result.status, 42, JSON.stringify(result));
    assert.equal(result.stdout, "sum=42\n");
  } finally {
    rmSync(dirname(path), { recursive: true, force: true });
  }
});
