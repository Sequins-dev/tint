import { test } from "node:test";
import assert from "node:assert/strict";
import { createSourceTextView } from "@tint/source/text";
import {
  decodeModule,
  encodeModule,
  eraseTypeSyntax,
  parseModule,
  parseScript,
  rewriteModule,
  syntaxKey,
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

  // Parameter property grammar diagnostics: TS1187 (binding pattern),
  // TS1317 (rest parameter), unsupported parameter decorators, and TS2401
  // (missing/nested super() in derived constructors with parameter properties).
  const badDestructured = parseModule(
    createSourceTextView(
      "class Bad { constructor(public { a }: { a: number }) {} }",
    ),
  );
  assert.equal(badDestructured.ok, false);
  if (!badDestructured.ok)
    assert.match(badDestructured.error.message, /binding pattern/i);

  const badArrayPattern = parseModule(
    createSourceTextView(
      "class Bad { constructor(readonly [a]: [number]) {} }",
    ),
  );
  assert.equal(badArrayPattern.ok, false);
  if (!badArrayPattern.ok)
    assert.match(badArrayPattern.error.message, /binding pattern/i);

  const badRest = parseModule(
    createSourceTextView(
      "class Bad { constructor(public ...rest: number[]) {} }",
    ),
  );
  assert.equal(badRest.ok, false);
  if (!badRest.ok) assert.match(badRest.error.message, /rest parameter/i);

  const badDecorator = parseModule(
    createSourceTextView("class Bad { constructor(@dec public x: number) {} }"),
  );
  assert.equal(badDecorator.ok, false);
  if (!badDecorator.ok) {
    assert.equal(badDecorator.error.code, "UNSUPPORTED_SYNTAX");
    assert.match(badDecorator.error.message, /parameter decorators/i);
  }

  for (const nested of [
    "class Bad extends Base { constructor(public x: number, c: boolean) { if (c) super(); else super(); } }",
    "class Bad extends Base { constructor(public x: number) { return {} as any; } }",
  ]) {
    const res = parseModule(createSourceTextView(nested));
    assert.equal(res.ok, false, nested);
    if (!res.ok) assert.match(res.error.message, /root-level statement/i);
  }

  // Ordinary parameters literally named `readonly` / `override` still parse.
  const literalNames = parseModule(
    createSourceTextView(
      "class Ok { constructor(readonly: boolean, override = false) {} }",
    ),
  );
  assert.ok(literalNames.ok, JSON.stringify(literalNames));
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

function assertRoundTrips(text: string): Module {
  const mod = parse(text);
  assert.deepEqual(rewriteModule(mod, {}), mod, text);
  const encoded = encodeModule(mod);
  const decoded = decodeModule(encoded);
  assert.equal(syntaxKey(decoded), syntaxKey(mod), text);
  assert.deepEqual(decodeModule(encodeModule(decoded)), decoded, text);
  return mod;
}

test("function overload signatures parse, round-trip, erase, and enforce TS2391", () => {
  const mod = assertRoundTrips(`
    function f(a: string): string;
    function f(a: number): number;
    function f(a: string | number): string | number { return a; }

    export function g(x: string): string;
    export function g(x: any) { return x; }

    export default function h(x: number): number;
    export default function h(x: any) { return x; }
  `);
  const s0 = mod.statements[0];
  assert.ok(s0?.kind === "function" && s0.overloads?.length === 2);
  const s1 = mod.statements[1];
  assert.ok(
    s1?.kind === "function" && s1.exported && s1.overloads?.length === 1,
  );
  const s2 = mod.statements[2];
  assert.ok(s2?.kind === "export-default" && s2.overloads?.length === 1);
  const erased = eraseTypeSyntax(mod);
  assert.ok(
    erased.statements[0]?.kind === "function" &&
      erased.statements[0].overloads === undefined,
  );
  assert.ok(
    erased.statements[2]?.kind === "export-default" &&
      erased.statements[2].overloads === undefined,
  );

  // Anonymous export default function overloads and block-scoped overloads.
  assertRoundTrips(`
    export default function (a: string): string;
    export default function (a: any) { return a; }
  `);
  assertRoundTrips(`
    function outer() {
      function inner(x: string): string;
      function inner(x: any) { return x; }
      return inner("ok");
    }
  `);

  // TS2391 negative cases: missing or mismatched implementation.
  for (const bad of [
    "function f(a: string): string;",
    "function f(a: string): string;\nconst x = 1;",
    "function f(a: string): string;\nfunction g(a: any) { return a; }",
    "export function f(a: string): string;\nfunction f(a: any) { return a; }",
    "export default function f(a: string): string;\nexport default function g(a: any) { return a; }",
    "export default function (a: string): string;\nconst x = 1;",
  ]) {
    const res = parseModule(createSourceTextView(bad));
    assert.equal(res.ok, false, bad);
    if (!res.ok)
      assert.match(res.error.message, /Function implementation is missing/);
  }
});

test("namespaces, dotted namespaces, module keyword, and import aliases parse, round-trip, and erase", () => {
  const mod = assertRoundTrips(`
    namespace TypesOnly {
      export interface Foo { a: number }
      export type Bar = string;
    }
    namespace N {
      export let count = 0;
      export function inc() { count++; return count; }
      export class Box { v = count; }
    }
    namespace A.B {
      export const x = 10;
    }
    module M {
      export const y = 20;
    }
    import X = A.B.x;
    import T = TypesOnly.Foo;
    export const out = X + M.y + N.inc();
  `);
  const erased = eraseTypeSyntax(mod);
  // TypesOnly and import T = TypesOnly.Foo are erased completely.
  assert.ok(!JSON.stringify(erased).includes('"TypesOnly"'));
  assert.ok(!JSON.stringify(erased).includes('"name":"T"'));
  // Instantiated namespaces lower to var + IIFE; no raw namespace/import-equals remains.
  assert.ok(
    !erased.statements.some(
      (s) => s.kind === "namespace" || s.kind === "import-equals",
    ),
  );

  // CommonJS and UMD forms fail explicitly as UNSUPPORTED_SYNTAX with ESM guidance.
  for (const [src, pattern] of [
    ['import fs = require("fs");', /ESM/],
    ['export import fs = require("fs");', /ESM/],
    ["export = value;", /ESM/],
    ["export as namespace MyLib;", /ESM/],
  ] as const) {
    const res = parseModule(createSourceTextView(src));
    assert.equal(res.ok, false, src);
    if (!res.ok) {
      assert.equal(res.error.code, "UNSUPPORTED_SYNTAX", src);
      assert.match(res.error.message, pattern, src);
    }
  }
});

test("angle-bracket assertions, instantiation expressions, and definite variable bindings parse and erase", () => {
  const mod = assertRoundTrips(`
    let q!: number;
    var r!: string;
    const a = <number>(1 as unknown);
    const b = <string>r;
    const c = <const>[1, 2];
    const arrow = <T>(x: T) => x;
    const constArrow = <const T>(x: T) => x;
    const f = id<number>;
    const g = obj.id<number>;
    const h = id<number>.bind(null);
    const arr = [id<number>, id<string>];
    const eq = id<number> === id<string>;
    const cmp1 = a < b > c;
    const cmp2 = a < b >= c;
    const cmp3 = a < b > -1;
  `);
  const erased = eraseTypeSyntax(mod);
  // All assertions and instantiation expressions erase to their underlying expression.
  const hasSatisfies = JSON.stringify(erased).includes('"kind":"satisfies"');
  assert.equal(hasSatisfies, false);

  // Invalid definite assignment forms reject cleanly.
  assert.equal(
    parseModule(createSourceTextView("let q!: number = 1;")).ok,
    false,
  );
  assert.equal(
    parseModule(createSourceTextView("const q!: number = 1;")).ok,
    false,
  );
});

test("full TypeScript 6.0.3 type grammar parses, round-trips through rewrite/codec/key, and erases", () => {
  const mod = assertRoundTrips(`
    type Cond<X> = X extends string ? 1 : 2;
    type CondNested<X> = X extends string ? 1 : X extends number ? 2 : 3;
    type Unwrap<X> = X extends Array<infer E> ? E : never;
    type UnwrapStr<X> = X extends Array<infer E extends string> ? E : never;
    type FnRet<F> = F extends (...args: any[]) => infer R ? R : never;
    type MappedBasic<T> = { [K in keyof T]: T[K] };
    type MappedFull<T> = { -readonly [K in keyof T as \`get_\${string & K}\`]-?: T[K] };
    type KeyofObj = keyof { a: 1 };
    const o = { a: 1 };
    type TypeofObj = typeof o;
    type Tpl = \`a\${string}\${number}z\`;
    type TplPlain = \`abc\`;
    type TupleNamed = [a: number, b?: string];
    type TupleOpt = [number, string?];
    type TupleRest = [number, ...string[]];
    type TupleNamedRest = [a: number, ...rest: string[]];
    type ImpType = import("./x").Y;
    type ImpAttr = import("./x", { with: { "resolution-mode": "import" } }).Y;
    type TypeofImp = typeof import("./x");
    type AbsCtor = abstract new () => object;
    type AbsCtorUnion = (abstract new <T>(x: T) => T) | null;
    type ObjAccessors = {
      m(): void;
      new (): ObjAccessors;
      (): void;
      get x(): number;
      set x(v: number);
      get: number;
    };
    type BigLit = 1n | -1n | 0n;
    function isS(x: unknown): x is string { return typeof x === "string"; }
    const isN = (x: unknown): x is number => typeof x === "number";
    class Guard {
      m(): this { return this; }
      isG(): this is Guard { return true; }
      assertG(): asserts this is Guard {}
    }
    function assertStr(x: unknown): asserts x is string {}
    function assertTruthy(x: unknown): asserts x {}
    function withConst<const T>(x: T) { return x; }
    interface Variance<in out T, in U, out V, out> {
      t: T;
      u(x: U): void;
      v(): V;
      o: out;
    }
    declare const multi: number
      | string
      & { tag: true };
    declare function multiFn(
      a: number,
      b: string
    ): number | string;
    declare module "shorthand-ambient";
    export const ok = isS("a") && isN(1) && withConst(o).a === 1;
  `);
  const kinds = new Set<string>();
  rewriteModule(mod, {
    type(mapped) {
      kinds.add(mapped.kind);
      return mapped;
    },
  });
  for (const expected of [
    "conditional",
    "infer",
    "mapped",
    "type-operator",
    "type-query",
    "template-literal",
    "tuple",
    "import-type",
    "this-type",
    "bigint-literal",
    "type-predicate",
  ])
    assert.ok(kinds.has(expected), `missing type kind ${expected}`);
  const erased = eraseTypeSyntax(mod);
  assert.ok(erased.statements.length > 0);
});

test("contextual keyword ASI for type, declare, as, satisfies, interface, abstract, namespace", () => {
  for (const language of ["typescript", "javascript"] as const) {
    const parsed = parseModule(
      createSourceTextView("let type = 0, Total = 0;\ntype\nTotal = 5;\n"),
      language,
    );
    assert.ok(parsed.ok, `${language}: type ASI`);
    assert.equal(parsed.value.statements.length, 3);
    assert.equal(parsed.value.statements[1]?.kind, "expression");
    assert.equal(parsed.value.statements[2]?.kind, "expression");
    const erased = eraseTypeSyntax(parsed.value);
    assert.equal(erased.statements.length, 3);
    assert.equal(erased.statements[2]?.kind, "expression");

    for (const snippet of [
      "let declare = 1;\ndeclare\nfunction g() { return 1; }\n",
      "let declare = 1;\ndeclare\nclass K {}\n",
      "let x = 1, as = 2;\nx\nas\n;\n",
      "let x = 1, satisfies = 2;\nx\nsatisfies\n;\n",
      "let abstract = 1;\nabstract\nclass C {}\n",
      "let namespace = 1;\nnamespace\nconst n = 2;\n",
      "let module = 1;\nmodule\nconst m = 2;\n",
    ]) {
      const p = parseModule(createSourceTextView(snippet), language);
      assert.ok(p.ok, `${language}: ${snippet}`);
      assert.equal(p.value.statements[1]?.kind, "expression");
    }
  }
});

test("export default interface, multiple index signatures, and tuple rest parse and erase", () => {
  const mod = parse(`
    export default interface Shape<T> {
      readonly id: T;
      [k: string]: unknown;
      [i: number]: string;
    }
    type Multi = {
      [k: string]: unknown;
      [i: number]: string;
      [s: symbol]: boolean;
      [p: \`k_\${string}\`]: number;
    };
    function f(...args: [a: number, b?: string]): number {
      return args.length;
    }
    function g(...[a, b]: [number, string]): number {
      return a + b.length;
    }
    type TupleRestFn = (...args: [number, string?]) => void;
    export const n = f(1, "x") + g(2, "ab");
  `);
  const iface = mod.statements[0];
  assert.equal(iface?.kind, "interface");
  if (iface?.kind === "interface") {
    assert.equal(iface.name, "Shape");
    assert.equal(iface.exported, true);
    assert.equal(iface.indexSignatures?.length, 2);
  }
  const alias = mod.statements[1];
  assert.equal(alias?.kind, "type-alias");
  if (alias?.kind === "type-alias" && alias.type.kind === "object") {
    assert.equal(alias.type.indexSignatures?.length, 4);
  }
  const erased = eraseTypeSyntax(mod);
  assert.equal(erased.statements[0]?.kind, "empty");
  assert.equal(erased.statements[1]?.kind, "empty");

  // export default interface is rejected in JavaScript mode
  assert.equal(
    parseModule(
      createSourceTextView("export default interface I {}\n"),
      "javascript",
    ).ok,
    false,
  );
});
