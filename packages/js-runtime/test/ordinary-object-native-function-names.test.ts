import assert from "node:assert/strict";
import { test } from "node:test";
import * as objects from "../src/objects/index.ts";

test("native function initial names survive public name redefinition", () => {
  const hooks: objects.ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: () => undefined,
  };
  const root = objects.createObject<objects.ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = objects.createErrorRealm(root, hooks);
  objects.installSetIntrinsics(root, realm, hooks);
  objects.installErrorIntrinsics(root, realm, hooks);
  for (const [object, name] of [
    [objects.getOwnProperty(root, "Set")!.value, "Set"],
    [objects.getOwnProperty(root, "Error")!.value, "Error"],
    [objects.getOwnProperty(realm.setPrototype, "add")!.value, "add"],
    [realm.functionPrototype, ""],
    [realm.throwTypeError, ""],
  ] as const) {
    const fn = object as objects.OrdinaryObject<
      objects.ScriptPropertyKey,
      unknown
    >;
    assert.equal(objects.initialName(fn), name);
    if (fn !== realm.throwTypeError) {
      objects.defineOwnProperty(
        fn,
        "name",
        {
          fields: 1,
          value: "changed",
          writable: false,
          enumerable: false,
          configurable: true,
          get: undefined,
          set: undefined,
        },
        hooks,
      );
      assert.equal(objects.initialName(fn), name);
    }
  }
});

test("source methods retain source text without acquiring a built-in initial name", () => {
  const hooks: objects.ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: () => undefined,
  };
  const realm = objects.createErrorRealm(
    objects.createObject<objects.ScriptPropertyKey, unknown>(undefined),
    hooks,
  );
  const method = objects.createClassMethod(
    realm.objectPrototype,
    "method",
    0,
    () => 42,
    realm,
    hooks,
    "method /* exact */ () { return 42; }",
  );
  assert.equal(objects.initialName(method), undefined);
  assert.equal(
    method.internalRareSlots?.internalExoticSlots?.internalSourceText,
    "method /* exact */ () { return 42; }",
  );
  assert.equal(objects.retainFunctionSource(method, "replacement"), method);
  assert.equal(
    method.internalRareSlots?.internalExoticSlots?.internalSourceText,
    "replacement",
  );
});

test("Function.prototype and the intrinsic thrower create length before name", () => {
  const hooks: objects.ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: () => undefined,
  };
  const root = objects.createObject<objects.ScriptPropertyKey, unknown>(
      undefined,
    ),
    realm = objects.createErrorRealm(root, hooks);
  for (const fn of [realm.functionPrototype, realm.throwTypeError]) {
    const keys = objects.ownKeys(fn, () => -1),
      length = keys.indexOf("length");
    assert.ok(length >= 0);
    assert.equal(keys.indexOf("name"), length + 1);
  }
  assert.deepEqual(
    objects.ownKeys(realm.functionPrototype, () => -1).slice(0, 2),
    ["length", "name"],
  );
});

test("shaped builtin register functions report capacity 2 and spill extra properties", () => {
  const hooks: objects.ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: () => undefined,
  };
  const root = objects.createObject<objects.ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = objects.createErrorRealm(root, hooks);
  const first = objects.builtinRegisterFunction(
    realm.functionPrototype,
    realm,
    "first",
    1,
    () => 1,
    () => 1,
    hooks,
  );
  const second = objects.builtinRegisterFunction(
    realm.functionPrototype,
    realm,
    "second",
    2,
    () => 2,
    () => 2,
    hooks,
  );
  assert.equal(objects.objectInlineCapacity(first), 2);
  assert.equal(objects.objectInlineCapacity(second), 2);
  assert.equal(second.internalShape, first.internalShape);
  objects.builtinProperty(second, "extra", 99, false, true, hooks);
  assert.equal(objects.getOwnProperty(second, "extra")?.value, 99);
  assert.notEqual(second.internalRareSlots?.internalValues, undefined);
  assert.equal(objects.getOwnProperty(second, "length")?.value, 2);
  assert.equal(objects.getOwnProperty(second, "name")?.value, "second");
});

test("shaped non-constructible source functions and iterator results report capacity 2 and spill cleanly", () => {
  const hooks: objects.ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: () => undefined,
  };
  const root = objects.createObject<objects.ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = objects.createErrorRealm(root, hooks);
  const fn1 = objects.createSourceFunction(
    () => 1,
    false,
    realm,
    hooks,
    "fn1",
    1,
  );
  const fn2 = objects.createSourceFunction(
    () => 2,
    false,
    realm,
    hooks,
    "fn2",
    2,
  );
  assert.equal(objects.objectInlineCapacity(fn1), 2);
  assert.equal(objects.objectInlineCapacity(fn2), 2);
  assert.equal(fn2.internalShape, fn1.internalShape);
  assert.equal(objects.initialName(fn2), undefined);
  objects.createDataProperty(fn2, "extra", 77, hooks);
  assert.equal(objects.getOwnProperty(fn2, "extra")?.value, 77);
  assert.notEqual(fn2.internalRareSlots?.internalValues, undefined);

  const it1 = objects.createIteratorResult(10, false, realm, hooks);
  const it2 = objects.createIteratorResult(20, true, realm, hooks);
  assert.equal(objects.objectInlineCapacity(it1), 2);
  assert.equal(objects.objectInlineCapacity(it2), 2);
  assert.equal(it2.internalShape, it1.internalShape);
  objects.createDataProperty(it2, "extra", 88, hooks);
  assert.equal(objects.getOwnProperty(it2, "extra")?.value, 88);
  assert.notEqual(it2.internalRareSlots?.internalValues, undefined);
});
