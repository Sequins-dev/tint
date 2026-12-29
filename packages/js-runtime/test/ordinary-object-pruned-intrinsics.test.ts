import assert from "node:assert/strict";
import { test } from "node:test";
import * as objects from "../src/objects/index.ts";

const hooks: objects.ObjectHooks<unknown> = {
  undefinedValue: undefined,
  sameValue: Object.is,
  call: () => undefined,
};

function createTestRealm() {
  const root = objects.createObject<objects.ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = objects.createErrorRealm(root, hooks);
  return { root, realm };
}

test("installPrunedMethod installs a spec-shaped stub that throws a realm TypeError", () => {
  const { realm } = createTestRealm();
  const target = objects.createObject<objects.ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  objects.installPrunedMethod(
    target,
    "normalize",
    0,
    realm,
    hooks,
    "String.prototype.normalize",
  );
  const desc = objects.getOwnProperty(target, "normalize");
  assert.ok(desc);
  assert.equal(desc.writable, true);
  assert.equal(desc.enumerable, false);
  assert.equal(desc.configurable, true);
  const fn = desc.value as objects.OrdinaryObject<
    objects.ScriptPropertyKey,
    unknown
  >;
  assert.equal(objects.objectPrototype(fn), realm.functionPrototype);
  assert.equal(objects.getOwnProperty(fn, "name")?.value, "normalize");
  assert.equal(objects.getOwnProperty(fn, "length")?.value, 0);
  assert.equal(fn.internalRareSlots?.internalConstruct, undefined);

  let thrown: unknown;
  try {
    fn.internalRareSlots?.internalCall?.(undefined, []);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown && typeof thrown === "object");
  const errorObj = thrown as objects.OrdinaryObject<
    objects.ScriptPropertyKey,
    unknown
  >;
  assert.equal(objects.objectPrototype(errorObj), realm.prototypes.get("type"));
  assert.equal(
    objects.getOwnProperty(errorObj, "message")?.value,
    "pruned intrinsic: String.prototype.normalize",
  );
});

test("installPrunedMethods installs every listed method with its own failure message", () => {
  const { realm } = createTestRealm();
  const target = objects.createObject<objects.ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  objects.installPrunedMethods(
    target,
    "Number.prototype",
    ["toFixed", "toLocaleString"],
    [1, 0],
    realm,
    hooks,
  );
  for (const [name, length] of [
    ["toFixed", 1],
    ["toLocaleString", 0],
  ] as const) {
    const fn = objects.getOwnProperty(target, name)
      ?.value as objects.OrdinaryObject<objects.ScriptPropertyKey, unknown>;
    assert.ok(fn, name);
    assert.equal(objects.getOwnProperty(fn, "name")?.value, name);
    assert.equal(objects.getOwnProperty(fn, "length")?.value, length);
    let thrown: unknown;
    try {
      fn.internalRareSlots?.internalCall?.(undefined, []);
    } catch (error) {
      thrown = error;
    }
    const errorObj = thrown as objects.OrdinaryObject<
      objects.ScriptPropertyKey,
      unknown
    >;
    assert.equal(
      objects.objectPrototype(errorObj),
      realm.prototypes.get("type"),
    );
    assert.equal(
      objects.getOwnProperty(errorObj, "message")?.value,
      `pruned intrinsic: Number.prototype.${name}`,
    );
  }
});

test("modular primitive, array, and iterator sub-installers match full installers", () => {
  const full = createTestRealm();
  objects.installArrayIntrinsics(full.root, full.realm, hooks);
  objects.installPrimitiveIntrinsics(full.root, full.realm, hooks);
  objects.installIteratorConstructor(full.root, full.realm, hooks);

  const modular = createTestRealm();
  const arrayCtor = objects.installArrayCoreIntrinsics(
    modular.root,
    modular.realm,
    hooks,
  );
  objects.installArraySyncFactories(arrayCtor, modular.realm, hooks);
  objects.installArrayFromAsyncFactory(arrayCtor, modular.realm, hooks);
  objects.installArrayPrototypeCoreMethods(modular.realm, hooks);
  objects.installArrayComposition(modular.realm, hooks);
  objects.installArrayCopying(modular.realm, hooks);
  objects.installArraySorting(modular.realm, hooks);

  objects.installCorePrimitiveIntrinsics(modular.root, modular.realm, hooks);
  objects.installNumberFormattingBasic(modular.realm, hooks);
  objects.installNumberLocaleString(modular.realm, hooks);
  objects.installStringRegExpMethods(modular.realm, hooks);
  objects.installStringHTMLMethods(modular.realm, hooks);
  objects.installStringBasicCasingMethods(modular.realm, hooks);
  objects.installStringLocaleCasingMethods(modular.realm, hooks);
  objects.installStringLocaleCompare(modular.realm, hooks);
  objects.installStringNormalizeMethod(modular.realm, hooks);
  objects.installDateIntrinsics(modular.root, modular.realm, hooks);
  objects.installBigIntIntrinsics(modular.root, modular.realm, hooks);
  objects.installURIIntrinsics(modular.root, modular.realm, hooks);
  const json = objects.installJSONCore(modular.root, modular.realm, hooks);
  objects.installJSONParseMethod(json, modular.realm, hooks);
  objects.installJSONStringifyMethod(json, modular.realm, hooks);

  const iteratorCtor = objects.installIteratorConstructorBase(
    modular.root,
    modular.realm,
    hooks,
  );
  objects.installIteratorFrom(iteratorCtor, modular.realm, hooks);
  objects.installIteratorConsumers(modular.realm, hooks);
  objects.installIteratorSearch(modular.realm, hooks);
  objects.installIteratorHelpers(modular.realm, hooks, iteratorCtor);

  const sortedStringKeys = (
    obj: objects.OrdinaryObject<objects.ScriptPropertyKey, unknown>,
  ) =>
    objects
      .ownKeys(obj, objects.scriptPropertyKeyOrder)
      .filter((k): k is string => typeof k === "string")
      .sort();

  assert.deepEqual(
    sortedStringKeys(modular.realm.arrayPrototype),
    sortedStringKeys(full.realm.arrayPrototype),
  );
  assert.deepEqual(
    sortedStringKeys(modular.realm.numberPrototype),
    sortedStringKeys(full.realm.numberPrototype),
  );
  assert.deepEqual(
    sortedStringKeys(modular.realm.stringPrototype),
    sortedStringKeys(full.realm.stringPrototype),
  );
  assert.deepEqual(
    sortedStringKeys(modular.realm.iteratorPrototype),
    sortedStringKeys(full.realm.iteratorPrototype),
  );
  const fullJson = objects.getOwnProperty(full.root, "JSON")!
    .value as objects.OrdinaryObject<objects.ScriptPropertyKey, unknown>;
  assert.deepEqual(sortedStringKeys(json), sortedStringKeys(fullJson));
});
