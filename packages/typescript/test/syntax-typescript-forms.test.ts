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

test("enums become objects built by an immediately invoked arrow", () => {
  const module = parse("export enum E { A, B = 5, C }");
  const statement = module.statements[0];
  assert.ok(statement?.kind === "variable" && statement.exported);
  const value = initializer(statement);
  assert.ok(
    value.kind === "call" &&
      value.callee.kind === "group" &&
      value.callee.expression.kind === "arrow",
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
