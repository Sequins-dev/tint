import { test } from "node:test";
import assert from "node:assert/strict";
import { createSourceTextView } from "@tint/source/text";
import {
  eraseTypeSyntax,
  parseModule,
  parseScript,
  type Expression,
  type Module,
  type Statement,
} from "@tint/typescript/syntax";

function parse(text: string): Module {
  const parsed = parseModule(createSourceTextView(text));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.value;
}
function initializer(statement: Statement | undefined): Expression {
  assert.ok(statement?.kind === "variable");
  const declaration = statement.declarations[0];
  assert.ok(
    declaration !== undefined &&
      declaration.kind !== "object-binding" &&
      declaration.kind !== "array-binding",
  );
  assert.ok(declaration.initializer !== undefined);
  return declaration.initializer;
}

test("as, as const and non-null assertions wrap their operand", () => {
  const module = parse(
    "const a = x as number[]; const b = y!.z; const c = { k: 1 } as const;",
  );
  const a = initializer(module.statements[0]);
  assert.equal(a.kind, "satisfies");
  assert.ok(
    a.kind === "satisfies" && a.assertion === "as" && a.type.kind === "array",
  );
  const b = initializer(module.statements[1]);
  assert.ok(
    b.kind === "member" &&
      b.object.kind === "satisfies" &&
      b.object.assertion === "non-null",
  );
  const c = initializer(module.statements[2]);
  assert.ok(
    c.kind === "satisfies" &&
      c.type.kind === "named" &&
      c.type.name === "unknown",
  );
});

test("JavaScript keeps rejecting TypeScript assertions", () => {
  assert.equal(parseScript(createSourceTextView("var a = x as y;")).ok, false);
});

test("member modifiers retain abstract/declare in the AST and vanish under type erasure", () => {
  const module = parse(
    "abstract class A { private readonly x = 1; declare y: number; abstract m(): void; protected abstract z: string; abstract override n2(): number; abstract get g(): number; abstract set g(v: number); static declare s: string; static override readonly w = 2; n?: number; o!: string; }",
  );
  const statement = module.statements[0];
  assert.ok(statement?.kind === "class");
  assert.equal(statement.definition.abstract, true);
  const parsedSummary = statement.definition.elements.map((element) =>
    element.kind === "static-block" || element.key.kind !== "string"
      ? "?"
      : `${element.key.value}:${element.kind}:${element.ambient ?? "concrete"}`,
  );
  assert.deepEqual(parsedSummary, [
    "x:field:concrete",
    "y:field:declare",
    "m:method:abstract",
    "z:field:abstract",
    "n2:method:abstract",
    "g:get:abstract",
    "g:set:abstract",
    "s:field:declare",
    "w:field:concrete",
    "n:field:concrete",
    "o:field:concrete",
  ]);
  for (const element of statement.definition.elements) {
    if (element.kind === "static-block" || element.ambient === undefined)
      continue;
    if (element.kind === "field") assert.equal(element.initializer, undefined);
    else assert.equal(element.body, undefined);
  }
  const erased = eraseTypeSyntax(module);
  const erasedStmt = erased.statements[0];
  assert.ok(erasedStmt?.kind === "class");
  assert.equal(erasedStmt.definition.abstract, undefined);
  const erasedNames = erasedStmt.definition.elements.map((element) =>
    element.kind === "static-block" || element.key.kind !== "string"
      ? "?"
      : element.key.value,
  );
  assert.deepEqual(erasedNames, ["x", "w", "n", "o"]);

  // Invalid abstract/declare bodies and initializers fail at parse time.
  assert.equal(
    parseModule(
      createSourceTextView("abstract class Bad { abstract m(): void {} }"),
    ).ok,
    false,
  );
  assert.equal(
    parseModule(
      createSourceTextView("abstract class Bad { abstract x: number = 1; }"),
    ).ok,
    false,
  );
  assert.equal(
    parseModule(createSourceTextView("class Bad { declare x: number = 1; }"))
      .ok,
    false,
  );
});

test("parameter properties assign after super in derived constructors", () => {
  const module = parse(
    "class B extends A { constructor(public a: number, private readonly b = 2) { super(); log(); } }",
  );
  const statement = module.statements[0];
  assert.ok(statement?.kind === "class");
  const constructor = statement.definition.elements[0];
  assert.ok(
    constructor !== undefined &&
      constructor.kind === "method" &&
      constructor.body !== undefined,
  );
  const body = constructor.body.statements.map((s) =>
    s.kind === "expression"
      ? s.expression.kind === "assignment" &&
        s.expression.target.kind === "member"
        ? "this." + s.expression.target.property
        : s.expression.kind === "call" && s.expression.callee.kind === "super"
          ? "super"
          : "call"
      : s.kind,
  );
  assert.deepEqual(body, ["super", "this.a", "this.b", "call"]);
});

test("enums emit var/let declarations and tsc-compatible IIFE initializers", () => {
  const module = parse("export enum E { A, B = 5, C }");
  assert.equal(module.statements.length, 2);
  const decl = module.statements[0];
  assert.ok(
    decl?.kind === "variable" &&
      decl.mode === "var" &&
      decl.exported &&
      decl.declarations.length === 1 &&
      decl.declarations[0]?.kind !== "object-binding" &&
      decl.declarations[0]?.kind !== "array-binding" &&
      decl.declarations[0]?.name === "E" &&
      decl.declarations[0]?.initializer === undefined,
  );
  const iife = module.statements[1];
  assert.ok(
    iife?.kind === "expression" &&
      iife.expression.kind === "call" &&
      iife.expression.callee.kind === "group" &&
      iife.expression.callee.expression.kind === "function-expression",
  );
});

test("enum emission handles string constants, member-first scoping, merging, unicode, and edge cases", () => {
  // String-valued constant members must not emit reverse mappings.
  const strMod = parse(
    `enum S { A = "a", B = A, C = "x" + "y", D = \`hi\`, E = "a" + 1 }`,
  );
  assert.equal(strMod.statements.length, 2);
  const strIife = strMod.statements[1];
  assert.ok(
    strIife?.kind === "expression" &&
      strIife.expression.kind === "call" &&
      strIife.expression.callee.kind === "group" &&
      strIife.expression.callee.expression.kind === "function-expression",
  );
  const strBody = strIife.expression.callee.expression.body.statements;
  assert.equal(strBody.length, 5);
  for (let i = 0; i < strBody.length; i++) {
    const stmt = strBody[i];
    assert.ok(
      stmt?.kind === "expression" &&
        stmt.expression.kind === "assignment" &&
        stmt.expression.target.kind === "index" &&
        stmt.expression.target.index.kind === "string" &&
        stmt.expression.value.kind === "string",
      `expected plain string assignment at index ${i}`,
    );
  }
  const values = strBody.map((s) =>
    s.kind === "expression" &&
    s.expression.kind === "assignment" &&
    s.expression.value.kind === "string"
      ? s.expression.value.value
      : "",
  );
  assert.deepEqual(values, ["a", "a", "xy", "hi", "a1"]);

  // Member sharing the enum's name resolves to the member before the enum object.
  const sameName = parse(`enum M { M = 3, P = M, Q = M + 1 }`);
  const mIife = sameName.statements[1];
  assert.ok(
    mIife?.kind === "expression" &&
      mIife.expression.kind === "call" &&
      mIife.expression.callee.kind === "group" &&
      mIife.expression.callee.expression.kind === "function-expression",
  );
  const mBody = mIife.expression.callee.expression.body.statements;
  const mValues = mBody.map((s) =>
    s.kind === "expression" &&
    s.expression.kind === "assignment" &&
    s.expression.target.kind === "index" &&
    s.expression.target.index.kind === "assignment" &&
    s.expression.target.index.value.kind === "number"
      ? s.expression.target.index.value.value
      : -1,
  );
  assert.deepEqual(mValues, [3, 3, 4]);

  // Computed member sharing the enum's name rewrites bare M to M["M"].
  const sameNameComputed = parse(
    `function f() { return 7; } enum M { M = f(), P = M }`,
  );
  const mcIife = sameNameComputed.statements[2];
  assert.ok(
    mcIife?.kind === "expression" &&
      mcIife.expression.kind === "call" &&
      mcIife.expression.callee.kind === "group" &&
      mcIife.expression.callee.expression.kind === "function-expression",
  );
  const mcBody = mcIife.expression.callee.expression.body.statements;
  const pStmt = mcBody[1];
  assert.ok(
    pStmt?.kind === "expression" &&
      pStmt.expression.kind === "assignment" &&
      pStmt.expression.target.kind === "index" &&
      pStmt.expression.target.index.kind === "assignment" &&
      pStmt.expression.target.index.value.kind === "index" &&
      pStmt.expression.target.index.value.object.kind === "identifier" &&
      pStmt.expression.target.index.value.object.name === "M" &&
      pStmt.expression.target.index.value.index.kind === "string" &&
      pStmt.expression.target.index.value.index.value === "M",
  );

  // Declaration merging emits one `var E` and two IIFEs; cross-block member reference resolves.
  const merged = parse(
    `export enum E { A = "a" }\nexport enum E { B = A, C = 2 }`,
  );
  assert.equal(merged.statements.length, 3);
  assert.ok(
    merged.statements[0]?.kind === "variable" &&
      merged.statements[0].mode === "var" &&
      merged.statements[0].exported,
  );
  assert.equal(merged.statements[1]?.kind, "expression");
  assert.equal(merged.statements[2]?.kind, "expression");

  // Block-scoped enums use `let` and merge only within the same block.
  const blockEnum = parse(
    `export function f() { { enum B { X = 1 } enum B { Y = X + 1 } } { enum B { Z = 3 } } }`,
  );
  const fn = blockEnum.statements[0];
  assert.ok(fn?.kind === "function" && fn.body.kind === "block");
  const firstBlock = fn.body.statements[0];
  const secondBlock = fn.body.statements[1];
  assert.ok(firstBlock?.kind === "block" && secondBlock?.kind === "block");
  assert.equal(firstBlock.statements.length, 3);
  assert.ok(
    firstBlock.statements[0]?.kind === "variable" &&
      firstBlock.statements[0].mode === "let",
  );
  assert.equal(secondBlock.statements.length, 2);
  assert.ok(
    secondBlock.statements[0]?.kind === "variable" &&
      secondBlock.statements[0].mode === "let",
  );

  // Unicode member names, non-identifier names, cross-enum string refs, and declare enum erasure.
  const cross = parse(
    `declare enum Ignored { X = 1 }
     const enum CE { K = "k" }
     enum U { "a-b" = 1, π = 3, τ = π, FromCE = CE.K }`,
  );
  assert.equal(cross.statements[0]?.kind, "empty");
  const uIife = cross.statements[4];
  assert.ok(
    uIife?.kind === "expression" &&
      uIife.expression.kind === "call" &&
      uIife.expression.callee.kind === "group" &&
      uIife.expression.callee.expression.kind === "function-expression",
  );
  const fromCeStmt = uIife.expression.callee.expression.body.statements[3];
  assert.ok(
    fromCeStmt?.kind === "expression" &&
      fromCeStmt.expression.kind === "assignment" &&
      fromCeStmt.expression.target.kind === "index" &&
      fromCeStmt.expression.target.index.kind === "string" &&
      fromCeStmt.expression.target.index.value === "FromCE" &&
      fromCeStmt.expression.value.kind === "string" &&
      fromCeStmt.expression.value.value === "k",
  );
});

test("ambient declarations leave no runtime statements", () => {
  const module = parse(
    "declare const p: { env: Record<string, string> };\ndeclare function f(x: number): void;\ndeclare global { interface W { x: number } }\nexport declare class C { m(): void; }\nconst z = 1;",
  );
  assert.deepEqual(
    module.statements.map((s) => s.kind),
    ["empty", "empty", "empty", "empty", "variable"],
  );
});
