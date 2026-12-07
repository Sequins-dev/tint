import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { createHostedSourceValidator } from "./source-validation.ts";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";
import { nativeArtifact, runNativeBatch } from "./native-target-runner.ts";

const enumFixtureSource = `
declare const console: { log(...args: unknown[]): void };
declare enum AmbientOnly { Hidden = 1 }
const enum ConstObj { X = 7, S = "k" }

function peekEarly(): unknown { return Merged; }
const earlyValue = peekEarly();

enum S { A = "a", B = A, C = "x" + "y", D = \`hi\`, E = "n" + 1 }
enum M { M = 3, P = M, Q = M + 1 }
function dyn(): number { return 9; }
enum MC { MC = dyn(), P = MC, Q = MC + 1 }
enum U { "a-b" = 1, "c-d" = "z", π = 3, τ = π, FromS = S.A, FromConst = ConstObj.S }
enum NumOps {
  Neg = -5,
  Next,
  Bit = (1 << 3) | 2,
  Inv = ~0,
  Inf = 1 / 0,
  NegInf = -1 / 0,
  NotNum = 0 / 0,
}
export enum Merged { First = 10, Label = "lbl" }
export enum Merged { Second = 20, Sum = First + Second, Copy = Label }
export { Merged as MergedAlias };

function shadowed(): number {
  const Outer = 99;
  enum Local {
    A = 5,
    B = ((A: number) => A)(12) + A + Outer,
  }
  return Local.B;
}

function blockMerged(): string {
  let out = "";
  {
    enum B { X = 1 }
    enum B { Y = X + 1 }
    out += Object.keys(B).join(",") + ":" + String(B.X + B.Y);
  }
  {
    enum B { Z = "only" }
    out += "|" + Object.keys(B).join(",") + ":" + B.Z;
  }
  return out;
}

export function run(): number {
  const lines = [
    "S=" + Object.keys(S).join(",") + "|" + String((S as Record<string, unknown>)["a"]) + "|" + String((S as Record<string, unknown>)["xy"]) + "|" + S.B + "|" + S.C + "|" + S.D + "|" + S.E,
    "M=" + Object.keys(M).join(",") + "|" + String(M.M) + "|" + String(M.P) + "|" + String(M.Q) + "|" + String(M[3]) + "|" + String(M[4]),
    "MC=" + Object.keys(MC).join(",") + "|" + String(MC.MC) + "|" + String(MC.P) + "|" + String(MC.Q),
    "U=" + Object.keys(U).join(",") + "|" + String(U["a-b"]) + "|" + String(U[1]) + "|" + String(U.τ) + "|" + U.FromS + "|" + U.FromConst + "|" + String((U as Record<string, unknown>)["a"]),
    "NumOps=" + Object.keys(NumOps).join(",") + "|" + String(NumOps.Neg) + "|" + String(NumOps.Next) + "|" + String(NumOps.Bit) + "|" + String(NumOps.Inv) + "|" + String(NumOps.Inf) + "|" + String(NumOps.NegInf) + "|" + String(NumOps.NotNum),
    "Merged=" + String(earlyValue) + "|" + Object.keys(Merged).join(",") + "|" + String(Merged.Sum) + "|" + Merged.Copy + "|" + String((Merged as Record<string, unknown>)["lbl"]),
    "Shadowed=" + String(shadowed()),
    "Block=" + blockMerged(),
    "Const=" + String(ConstObj.X) + "|" + ConstObj.S,
  ];
  for (let i = 0; i < lines.length; i++) console.log(lines[i]);
  return 42;
}
`;

function runTscReference(source: string): string {
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      preserveConstEnums: true,
    },
  });
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      transpiled.outputText +
        "\nconst code = run(); if (code !== 42) process.exit(code);",
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(child.status, 0, child.stderr);
  return child.stdout;
}

test("native enum object shapes match tsc 6.0.3 emit under Node", () => {
  const expected = runTscReference(enumFixtureSource);
  const validateSource = createHostedSourceValidator([
    {
      id: "fixture",
      text: enumFixtureSource,
      dependencies: new Map(),
      unchecked: false,
    },
  ]);
  const imagePath = sharedFixtureImage(
    "enum-semantics-parity",
    [enumFixtureSource],
    () =>
      prepareHostedFixture(
        enumFixtureSource,
        "enum-semantics-parity",
        [],
        [],
        [],
        [],
        {
          managedBytes: 67108864,
          allocationCapacity: 1048576,
          validateSource,
        },
      ),
  );
  if (process.env.TINT_BUILD_ONLY === "1") return;
  try {
    const artifact = nativeArtifact(
      nativeFixtureTarget().name,
      imagePath,
      imagePath + ".manifest.json",
    );
    const results = runNativeBatch([{ artifact }]);
    const first = results[0];
    assert.ok(
      first !== undefined && first.kind === "exited" && first.status === 42,
      JSON.stringify(first),
    );
    assert.equal(first.stdout, expected);
  } finally {
    if (process.env.TINT_KEEP_NATIVE !== "1")
      rmSync(dirname(imagePath), { recursive: true, force: true });
  }
});

test("validated builds report TS1061 for auto-increment after a string enum member", () => {
  const validateSource = createHostedSourceValidator([
    {
      id: "fixture",
      text: 'enum Bad { A = "a", B }\nexport function run(): number { return 42; }',
      dependencies: new Map(),
      unchecked: false,
    },
  ]);
  const diagnostics = validateSource("fixture");
  assert.ok(
    diagnostics.some((d) => d.code === "TS1061"),
    JSON.stringify(diagnostics),
  );
});
