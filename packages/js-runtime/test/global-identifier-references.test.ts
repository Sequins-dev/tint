import { test } from "node:test";
import assert from "node:assert/strict";
import { bindHostRecordViews } from "./ordinary-object-host-record-views.ts";
bindHostRecordViews();
const { createObject, createDataProperty } =
  await import("@tint/js-runtime/objects");
import type { ObjectHooks } from "@tint/js-runtime/objects";
const runtime = await import("../src/environments/global/index.ts");
const {
  bumpPropertyEpoch,
  cachedGlobalChain,
  createErrorRealm,
  createGlobalChainCache,
  propertyEpoch,
  setProperty,
} = await import("../src/objects/index.ts");
import type { ScriptPropertyKey } from "../src/objects/index.ts";
const { numberBinaryOperation } = await import("../src/objects/operators.ts");
const { numberPower } = await import("../src/objects/number-power.ts");

function setup() {
  const object = createObject<string, unknown>(undefined);
  const hooks: ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: () => {
      throw new Error("unexpected call");
    },
  };
  const global = runtime.createGlobalEnvironment(
    object,
    object,
    object,
    (name: string) => name,
    hooks,
  );
  return { object, hooks, global, scope: runtime.createGlobalScope(global) };
}

test("a warm global identifier site reuses one immutable reference per write", () => {
  const { object, hooks, scope } = setup();
  createDataProperty(object, "x", 1, hooks);
  const cache = runtime.createGlobalIdentifierCache<string, unknown>();
  const cold = runtime.resolveBinding(scope, "x", false, cache);
  const warm = runtime.resolveBinding(scope, "x", false, cache);
  const again = runtime.resolveBinding(scope, "x", false, cache);
  assert.equal(cold.scope, scope);
  assert.equal(warm, again);
  assert.equal(runtime.putBindingReference(warm, 5), "none");
  assert.equal(runtime.getBindingReference(again).value, 5);
  // Deleting the property invalidates the cell; resolution is unresolvable
  // and allocates a fresh reference again.
  assert.equal(runtime.deleteBindingReference(warm), true);
  const missing = runtime.resolveBinding(scope, "x", true, cache);
  assert.equal(missing.scope, undefined);
  assert.notEqual(missing, warm);
  assert.equal(runtime.putBindingReference(missing, 1), "reference");
});

test("cachedDirectGlobalIdentifierCell re-arms after an unrelated propertyEpoch bump", () => {
  const object = createObject<ScriptPropertyKey, unknown>(undefined);
  const hooks: ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: () => {
      throw new Error("unexpected call");
    },
  };
  const global = runtime.createGlobalEnvironment(
    object,
    object,
    object,
    (name: string): ScriptPropertyKey => name,
    hooks,
  );
  const scope = runtime.createGlobalScope(global);
  createDataProperty(object, "k", 99, hooks);
  const cache = runtime.createGlobalIdentifierCache<
    ScriptPropertyKey,
    unknown
  >();
  assert.equal(runtime.cachedDirectGlobalIdentifierCell(cache), undefined);
  const first = runtime.resolveBinding(scope, "k", false, cache);
  assert.equal(runtime.getBindingReference(first).value, 99);
  const warmed = runtime.cachedDirectGlobalIdentifierCell(cache);
  assert.notEqual(warmed, undefined);
  assert.equal(warmed?.value, 99);
  // An unrelated prototype mutation bumps propertyEpoch without altering the
  // global object or global lexical environment; the direct probe misses once
  // and the slow path re-arms cache.epoch so subsequent direct probes hit.
  bumpPropertyEpoch();
  assert.equal(runtime.cachedDirectGlobalIdentifierCell(cache), undefined);
  const rearmedRef = runtime.resolveBinding(scope, "k", false, cache);
  assert.equal(runtime.getBindingReference(rearmedRef).value, 99);
  const rearmed = runtime.cachedDirectGlobalIdentifierCell(cache);
  assert.notEqual(rearmed, undefined);
  assert.equal(rearmed?.value, 99);
  // Deleting the global property still invalidates the direct probe permanently.
  assert.equal(runtime.deleteBindingReference(rearmedRef), true);
  assert.equal(runtime.cachedDirectGlobalIdentifierCell(cache), undefined);
});

test("GlobalChainCache invalidates on watched global root mutation via propertyEpoch and stops thrashing on mutable globals", () => {
  const objectPrototype = createObject<ScriptPropertyKey, unknown>(undefined);
  const hooks: ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: () => {
      throw new Error("unexpected call");
    },
  };
  const realm = createErrorRealm(objectPrototype, hooks);
  const object = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  const global = runtime.createGlobalEnvironment(
    object,
    object,
    object,
    (name: string): ScriptPropertyKey => name,
    realm.objectHooks,
  );
  const scope = runtime.createGlobalScope(global);
  const ns1 = createObject<ScriptPropertyKey, unknown>(realm.objectPrototype);
  createDataProperty(ns1, "X", 10, realm.objectHooks);
  const ns2 = createObject<ScriptPropertyKey, unknown>(realm.objectPrototype);
  createDataProperty(ns2, "X", 20, realm.objectHooks);
  createDataProperty(object, "NS", ns1, realm.objectHooks);

  const site = createGlobalChainCache();
  assert.equal(cachedGlobalChain(site), site);
  assert.equal(
    runtime.resolveGlobalChain(scope, "NS", ["X"], false, realm, site),
    10,
  );
  // Warmed site hits via epoch comparison alone.
  assert.equal(cachedGlobalChain(site), 10);

  // Overwriting the global root in place via putBindingReference bumps
  // propertyEpoch through Descriptor.watchState and invalidates the chain cache.
  const epochBefore = propertyEpoch.propertyEpochTick;
  const ref = runtime.resolveBinding(scope, "NS", false);
  assert.equal(runtime.putBindingReference(ref, ns2), "none");
  assert.ok(propertyEpoch.propertyEpochTick > epochBefore);
  assert.equal(cachedGlobalChain(site), site);
  assert.equal(
    runtime.resolveGlobalChain(scope, "NS", ["X"], false, realm, site),
    20,
  );
  assert.equal(cachedGlobalChain(site), 20);

  // Repeated root reassignments trip the thrash cap so further writes to a
  // mutable global do not keep bumping propertyEpoch.
  for (let i = 0; i < 6; i++) {
    setProperty(
      object,
      "NS",
      i % 2 === 0 ? ns1 : ns2,
      { value: object, object },
      realm.objectHooks,
    );
    runtime.resolveGlobalChain(scope, "NS", ["X"], false, realm, site);
  }
  assert.equal(site.chainEpoch, -2);
  const stableEpoch = propertyEpoch.propertyEpochTick;
  setProperty(object, "NS", ns1, { value: object, object }, realm.objectHooks);
  assert.equal(propertyEpoch.propertyEpochTick, stableEpoch);
});

test("Number operators dispatch by spelling with JavaScript results", () => {
  const values = [
    0,
    -0,
    1,
    -1,
    2.5,
    -7,
    31,
    33,
    NaN,
    Infinity,
    -Infinity,
    2 ** 31,
  ];
  const operators: [string, (a: number, b: number) => number | boolean][] = [
    ["+", (a, b) => a + b],
    ["-", (a, b) => a - b],
    ["*", (a, b) => a * b],
    ["/", (a, b) => a / b],
    ["%", (a, b) => a % b],
    // Exponentiation keeps the runtime's own correctly rounded numberPower.
    ["**", numberPower],
    ["<", (a, b) => a < b],
    [">", (a, b) => a > b],
    ["<=", (a, b) => a <= b],
    [">=", (a, b) => a >= b],
    ["&", (a, b) => a & b],
    ["|", (a, b) => a | b],
    ["^", (a, b) => a ^ b],
    ["<<", (a, b) => a << b],
    [">>", (a, b) => a >> b],
    [">>>", (a, b) => a >>> b],
  ];
  for (const [operator, reference] of operators)
    for (const a of values)
      for (const b of values)
        assert.ok(
          Object.is(numberBinaryOperation(operator, a, b), reference(a, b)),
          `${a} ${operator} ${b}`,
        );
  assert.throws(() => numberBinaryOperation("==", 1, 1));
});
