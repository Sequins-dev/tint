import { test } from "node:test";
import assert from "node:assert/strict";
import { createSourceText } from "@tint/source/text";
import {
  parseModule,
  parseScript,
  rewriteModule,
} from "../src/syntax/index.ts";
function parse(text: string) {
  const bytes = new TextEncoder().encode(text);
  const source = createSourceText(bytes, bytes.length);
  assert.ok(source.ok);
  return parseScript(source.value);
}
function parseMod(
  text: string,
  language: "typescript" | "javascript" = "typescript",
) {
  const bytes = new TextEncoder().encode(text);
  const source = createSourceText(bytes, bytes.length);
  assert.ok(source.ok);
  return parseModule(source.value, language);
}
test("decorators preserve class and element expressions through rewriting", () => {
  const result = parse(
    "@decorate class C { @factory(arg) accessor value = 1; @obj.method method(){} }",
  );
  assert.ok(result.ok, JSON.stringify(result));
  const node = result.value.statements[0];
  assert.equal(node?.kind, "class");
  if (node?.kind !== "class") return;
  assert.equal(node.definition.decorators?.length, 1);
  const field = node.definition.elements[0];
  assert.equal(field?.kind, "field");
  if (field?.kind === "field") assert.equal(field.accessor, true);
  const names: string[] = [];
  const rewritten = rewriteModule(result.value, {
    expression(node) {
      if (node.kind === "identifier") names.push(node.name);
      return node;
    },
  });
  assert.deepEqual(names, ["decorate", "factory", "arg", "obj"]);
  assert.deepEqual(rewritten.statements, result.value.statements);
  for (const text of [
    "let C = @dec class {};",
    "@yield class C {}",
    "@(fn()) class C {}",
    "class C { accessor x; static accessor y; accessor(){} }",
  ])
    assert.ok(parse(text).ok, text);
});
test("decorator grammar rejects invalid unparenthesized forms and element targets", () => {
  for (const text of [
    "@a[b] class C {}",
    "@a?.b class C {}",
    "@a()() class C {}",
    "@42 class C {}",
    "@dec function f(){}",
    "class C { @dec constructor(){} }",
    "class C { @dec static {} }",
    "class C { accessor method(){} }",
  ])
    assert.equal(parse(text).ok, false, text);
});
test("decorated exports accept before/after export in TS and JS modes", () => {
  for (const language of ["typescript", "javascript"] as const) {
    const afterNamed = parseMod("export @dec class C {}", language);
    assert.ok(afterNamed.ok, `${language}: export @dec class C {}`);
    const s1 = afterNamed.value.statements[0];
    assert.equal(s1?.kind, "class");
    if (s1?.kind === "class") {
      assert.equal(s1.exported, true);
      assert.equal(s1.name, "C");
      assert.equal(s1.definition.decorators?.length, 1);
    }

    const beforeNamed = parseMod("@dec export class C {}", language);
    assert.ok(beforeNamed.ok, `${language}: @dec export class C {}`);
    const s2 = beforeNamed.value.statements[0];
    assert.equal(s2?.kind, "class");
    if (s2?.kind === "class") {
      assert.equal(s2.exported, true);
      assert.equal(s2.name, "C");
      assert.equal(s2.definition.decorators?.length, 1);
    }

    const afterDefault = parseMod(
      "export default @d class Foo {} export const x = Foo;",
      language,
    );
    assert.ok(afterDefault.ok, `${language}: export default @d class Foo {}`);
    assert.equal(afterDefault.value.statements.length, 2);
    const s3 = afterDefault.value.statements[0];
    assert.equal(s3?.kind, "export-default");
    if (s3?.kind === "export-default") {
      assert.equal(s3.declaration, true);
      assert.equal(s3.value.kind, "class-expression");
      if (s3.value.kind === "class-expression") {
        assert.equal(s3.value.definition.name, "Foo");
        assert.equal(s3.value.definition.decorators?.length, 1);
      }
    }

    const beforeDefault = parseMod(
      "@d1 @d2 export default class Bar {} export const y = Bar;",
      language,
    );
    assert.ok(
      beforeDefault.ok,
      `${language}: @d1 @d2 export default class Bar {}`,
    );
    assert.equal(beforeDefault.value.statements.length, 2);
    const s4 = beforeDefault.value.statements[0];
    assert.equal(s4?.kind, "export-default");
    if (s4?.kind === "export-default") {
      assert.equal(s4.declaration, true);
      assert.equal(s4.value.kind, "class-expression");
      if (s4.value.kind === "class-expression") {
        assert.equal(s4.value.definition.name, "Bar");
        assert.equal(s4.value.definition.decorators?.length, 2);
      }
    }

    const anonDefault = parseMod("@d export default class {}", language);
    assert.ok(anonDefault.ok, `${language}: @d export default class {}`);
    const s5 = anonDefault.value.statements[0];
    assert.equal(s5?.kind, "export-default");
    if (s5?.kind === "export-default") {
      assert.equal(s5.declaration, true);
      assert.equal(s5.value.kind, "class-expression");
      if (s5.value.kind === "class-expression") {
        assert.equal(s5.value.definition.name, undefined);
        assert.equal(s5.value.definition.decorators?.length, 1);
      }
    }
  }

  for (const text of [
    "@d abstract class A {}",
    "export @d abstract class A {}",
    "@d export abstract class A {}",
    "export default @d abstract class A {}",
    "@d export default abstract class A {}",
  ]) {
    assert.ok(parseMod(text, "typescript").ok, `ts: ${text}`);
    assert.equal(parseMod(text, "javascript").ok, false, `js: ${text}`);
  }
});
test("decorated exports reject duplicate positions and non-class targets", () => {
  for (const language of ["typescript", "javascript"] as const) {
    for (const text of [
      "@a export @b class C {}",
      "@a export default @b class C {}",
      "@dec export function f() {}",
      "@dec export const x = 1;",
      "@dec export default function f() {}",
      "@dec export default 42;",
      "@dec export { C };",
      "export @dec function f() {}",
      "export default @dec function f() {}",
      "export default @dec 42;",
    ]) {
      assert.equal(parseMod(text, language).ok, false, `${language}: ${text}`);
    }
  }
  assert.equal(
    parseMod("@dec export default interface I {}", "typescript").ok,
    false,
  );
});
