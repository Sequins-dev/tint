// Typed classes Phase C3 (docs/design-typed-classes.md): private elements
// (#field, #method, get #x / set #x, static #...), ergonomic brand checks
// (#x in expr), static initialization blocks (static { ... }), named and
// anonymous class expressions (with extends), GC survival, and explicit
// general-path fallbacks. Each fixture runs in Node for the expected trace
// and natively under LLDB through the shared typed-classes argv-dispatched
// suites (`typed-classes-suite`, `typed-classes-gc-suite`,
// `typed-classes-fallback-suite`).
import assert from "node:assert/strict";
import test from "node:test";
import {
  expectedForTypedClassCase,
  runTypedClassSuiteCase,
} from "./native-typed-classes-suite.ts";

test("private elements, accessors, static privates and brand checks follow JS semantics on the typed path", async () => {
  await expectedForTypedClassCase("c3-private");
  await runTypedClassSuiteCase("c3-private");
});

test("static initialization blocks and class expressions follow JS semantics on the typed path", async () => {
  await expectedForTypedClassCase("c3-static-expr");
  await runTypedClassSuiteCase("c3-static-expr");
});

test("private elements and brand checks survive GC under a small heap on the typed path", async () => {
  await expectedForTypedClassCase("c3-gc");
  await runTypedClassSuiteCase("c3-gc");
});

test("dynamic class expression heritage falls back explicitly to the general path", async () => {
  const expected = await expectedForTypedClassCase("c3-fallback");
  assert.equal(expected, "3:true");
  await runTypedClassSuiteCase("c3-fallback");
});

test("private base-class brand elision, derived TDZ, and dense/sparse numeric spread preserve JS semantics", async () => {
  await expectedForTypedClassCase("c3-brand-spread-edges");
  await runTypedClassSuiteCase("c3-brand-spread-edges");
});
