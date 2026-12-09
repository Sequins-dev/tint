// Typed classes declared at module scope (docs/design-typed-classes.md, C1
// steps 1 and 2, C2 inheritance): module instances evaluate each class
// statement in their initializer, where its contract resolves; closure lowering
// defines it there with one closure per member. Each source runs in Node for
// the expected trace and natively under LLDB through the shared typed-classes
// argv-dispatched suites (`typed-classes-suite`, `typed-classes-gc-suite`,
// `typed-classes-fallback-suite`).
import assert from "node:assert/strict";
import test from "node:test";
import {
  expectedForTypedClassCase,
  expectedTrace,
  runTypedClassSuiteCase,
  typedClassSources,
} from "./native-typed-classes-suite.ts";

test("typed classes follow JavaScript evaluation and object semantics", async () => {
  const expected = await expectedForTypedClassCase("semantics");
  assert.match(
    expected,
    /^static created;after class late;first;label;body 1;/,
  );
  await runTypedClassSuiteCase("semantics");
});

test("typed class construction propagates exceptions and survives collection", async () => {
  const expected = await expectedForTypedClassCase("collection");
  assert.match(expected, /^a;c;body;x;field;/);
  await runTypedClassSuiteCase("collection");
});

test("object literals typed as a class stay plain objects", async () => {
  const expected = await expectedForTypedClassCase("literal");
  assert.equal(expected, "1,20,true,false,26");
  await runTypedClassSuiteCase("literal");
});

test("fields read before their first assignment read undefined on the typed path", async () => {
  const expected = await expectedForTypedClassCase("unproven");
  assert.equal(
    expected,
    "undefined,undefined,undefined,true,NaN,undefined,no,undefined|1,l,true,false,2,string,yes,l|undefined:n|2|NaN|4|true",
  );
  await runTypedClassSuiteCase("unproven");
});

test("an undefined read returned through a number result throws a TypeError", async () => {
  assert.equal(
    await expectedTrace(typedClassSources.unprovenContract),
    "undefined,1",
  );
  await runTypedClassSuiteCase("unproven-contract");
});

test("base constructors dispatching to subclass overrides take the general path", async () => {
  const expected = await expectedForTypedClassCase("uninitialized");
  assert.equal(expected, "undefined,derived");
  await runTypedClassSuiteCase("uninitialized");
});

test("constructors calling their own methods stay typed", async () => {
  const expected = await expectedForTypedClassCase("constructor-methods");
  assert.equal(expected, "57,open account:ada");
  await runTypedClassSuiteCase("constructor-methods");
});

test("optional fields and properties are deleted on the typed path", async () => {
  const expected = await expectedForTypedClassCase("delete");
  assert.equal(
    expected,
    "true,true,true,false,false,false|true,true,true,true|false,false,false,true,true,true|true,false,true,false,true,false,again|true|false,true|true,7|a",
  );
  await runTypedClassSuiteCase("delete");
});

test("TypeScript-only class syntax compiles on the general path", async () => {
  const expected = await expectedForTypedClassCase("typescript-syntax");
  assert.equal(expected, "9|box:9|6|-1|true|false");
  await runTypedClassSuiteCase("typescript-syntax");
});

test("class accessors call their getters and setters on the typed path", async () => {
  const expected = await expectedForTypedClassCase("accessors");
  assert.equal(
    expected,
    "212|10|10C|undefinedC|scale:imperial|no reading|true|10C|10C|get;set 32;get;set 50;",
  );
  await runTypedClassSuiteCase("accessors");
});

test("class values escaping to general code build and run on the general path", async () => {
  const expected = await expectedForTypedClassCase("escape");
  assert.equal(expected, 'x,y|7|3|7|{"x":3,"y":4}');
  await runTypedClassSuiteCase("escape");
});

test("class instances implement interfaces with methods on the typed path", async () => {
  const expected = await expectedForTypedClassCase("interface-methods");
  assert.equal(expected, "square,circle,literal|54|4");
  await runTypedClassSuiteCase("interface-methods");
});

test("object-literal methods read this through an interface on the typed path", async () => {
  const expected = await expectedForTypedClassCase("literal-methods");
  assert.equal(expected, "literal:12|tally:13|14");
  await runTypedClassSuiteCase("literal-methods");
});

test("derived class inheritance follows JavaScript semantics on the typed path", async () => {
  await expectedForTypedClassCase("inheritance");
  await runTypedClassSuiteCase("inheritance");
});

test("derived class inherited accessors, statics, parameter properties, and single-literal discriminants follow JavaScript semantics on the typed path", async () => {
  await expectedForTypedClassCase("inheritance-accessors-statics");
  await runTypedClassSuiteCase("inheritance-accessors-statics");
});

test("derived class super errors, exceptions and GC survival work on the typed path", async () => {
  await expectedForTypedClassCase("inheritance-errors-gc");
  await runTypedClassSuiteCase("inheritance-errors-gc");
});

test("fieldless base class hierarchy dispatch, overrides, super calls, prototype mutations, own overrides, and extracted methods work on the typed path", async () => {
  await expectedForTypedClassCase("hierarchy-dispatch");
  await runTypedClassSuiteCase("hierarchy-dispatch");
});

test("unsupported derived constructor return takes the general path", async () => {
  const expected = await expectedForTypedClassCase("inheritance-fallback");
  assert.equal(expected, "70:true:false");
  await runTypedClassSuiteCase("inheritance-fallback");
});

test("parameter properties use ES2022 define semantics, key order, and frozen-prototype safety", async () => {
  const expected = await expectedForTypedClassCase("parameter-properties");
  assert.equal(
    expected,
    'own=true|value=5|log=|stamp={"name":"n","b":"bee","created":1}|frozenOwn=true|frozenVal=9|ro={"value":7,"tail":2}|ret=13:false',
  );
  await runTypedClassSuiteCase("parameter-properties");
});
