import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyUpdate,
  valueField,
  getField,
} from "@tint/js-runtime/descriptors";
import { bindHostRecordViews } from "./ordinary-object-host-record-views.ts";
import type {
  ObjectHooks,
  OrdinaryObject,
  ProxyState,
} from "../src/objects/operations.ts";
import type { ObjectShapeContract } from "../src/objects/property-contracts.ts";
import type { ClassField } from "../src/objects/classes.ts";
import { primitiveContractBit } from "@tint/foundation/values/primitive-contract";
import type { ScriptPropertyKey } from "../src/objects/symbols.ts";

const views = bindHostRecordViews();
const { objectPrototype } = await import("../src/objects/index.ts");
after(() => views.deregister());

const operations = await import("../src/objects/operations.ts");
const { createArrayObject } = await import("../src/objects/arrays.ts");
const {
  createScriptMap,
  scriptMapSetFast,
  scriptSetAddFast,
  setScriptMap,
  addScriptSet,
  deleteScriptMap,
  clearScriptMap,
  getScriptMap,
  hasScriptMap,
} = await import("../src/objects/collection-data.ts");
const { createErrorRealm } = await import("../src/objects/errors.ts");
const {
  attachClassFieldContract,
  enrollObjectPropertyContract,
  projectPropertyContract,
} = await import("../src/objects/property-contracts.ts");
const values = await import("../src/objects/values.ts");
const { createRecordView } = await import("../src/objects/record-views.ts");
const {
  enterDerivedReadonlyScope,
  exitDerivedReadonlyScope,
  finishReadonlyClassFields,
  freezeReadonlyClassFields,
  initializeClassFields,
  verifyDerivedDeferredFields,
} = await import("../src/objects/classes.ts");
const { createPrivateName, getPrivateElement, setPrivateElement } =
  await import("../src/objects/private-elements.ts");
const {
  getPrivateObjectValueOrThrow,
  setPrivateObjectValueOrThrow,
  hasPrivateObjectValueOrThrow,
} = await import("../src/objects/private-values.ts");

const hooks: ObjectHooks<unknown> = {
  undefinedValue: undefined,
  sameValue: Object.is,
  call: () => undefined,
};

test("storage contract guards direct sets, effective descriptors and deletions", () => {
  const object = operations.createObject<string, unknown>(undefined);
  operations.createDataProperty(object, "required", 1, hooks);
  // Cell caches hold descriptors of dictionary-mode objects (the global
  // object's).
  operations.useDictionaryProperties(object);
  const cache = operations.createPropertyCellCache<string, unknown>();
  assert.ok(operations.refreshPropertyCell(object, "required", cache));
  const receiver = { object, value: object };
  assert.equal(typeof operations.attachPropertyContract, "function");
  operations.attachPropertyContract(object, {
    schemas: [],
    beforeDefine(_key, descriptor) {
      if (descriptor.accessor || typeof descriptor.value !== "number")
        throw new TypeError("number data property required");
    },
    canDelete(key) {
      return key !== "required";
    },
  });
  assert.equal(operations.cachedPropertyCell(object, cache), undefined);
  assert.equal(
    operations.refreshPropertyCell(object, "required", cache),
    undefined,
  );
  assert.throws(
    () => operations.setProperty(object, "required", "bad", receiver, hooks),
    TypeError,
  );
  assert.throws(
    () =>
      operations.defineOwnProperty(
        object,
        "new",
        emptyUpdate(undefined),
        hooks,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      operations.defineOwnProperty(
        object,
        "required",
        {
          ...emptyUpdate(undefined),
          fields: getField,
        },
        hooks,
      ),
    TypeError,
  );
  assert.equal(operations.getOwnProperty(object, "required")?.value, 1);
  assert.equal(operations.getOwnProperty(object, "new"), undefined);
  assert.equal(operations.deleteProperty(object, "required"), false);
  assert.equal(
    operations.setProperty(object, "required", 2, receiver, hooks),
    true,
  );
  assert.equal(operations.getOwnProperty(object, "required")?.value, 2);
});

test("a rejected ECMAScript change does not invoke the storage contract", () => {
  const object = operations.createObject<string, unknown>(undefined);
  operations.defineOwnProperty(
    object,
    "nonwritable",
    {
      ...emptyUpdate<unknown>(undefined),
      fields: valueField,
      value: 1,
    },
    hooks,
  );
  assert.equal(typeof operations.attachPropertyContract, "function");
  operations.attachPropertyContract(object, {
    schemas: [],
    beforeDefine() {
      assert.fail("must skip guard for rejected writes");
    },
    canDelete() {
      assert.fail("must skip guard for rejected deletions");
    },
  });
  assert.equal(
    operations.defineOwnProperty(
      object,
      "nonwritable",
      {
        ...emptyUpdate<unknown>(undefined),
        fields: valueField,
        value: "bad",
      },
      hooks,
    ),
    "rejected",
  );
  assert.equal(operations.deleteProperty(object, "nonwritable"), false);
});

test("typed shapes conjoin fixed and index rules and reject an accessor at admission", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const schema: ObjectShapeContract = {
    root: 2,
    types: [
      { kind: "string" },
      { kind: "literal", value: "ready" },
      {
        kind: "object",
        readonlyIndex: false,
        stringIndex: 0,
        fields: [{ name: "mode", value: 1, readonly: false, required: true }],
      },
    ],
  };
  const object = operations.createObject<ScriptPropertyKey, unknown>(prototype);
  const existingAccessor = operations.createObject<ScriptPropertyKey, unknown>(
    prototype,
  );
  operations.createAccessorProperty(
    existingAccessor,
    "mode",
    undefined,
    false,
    hooks,
  );
  const isRealmTypeError = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "internalFlags" in error &&
    objectPrototype(error as OrdinaryObject<ScriptPropertyKey, unknown>) ===
      realm.prototypes.get("type");
  assert.throws(
    () => enrollObjectPropertyContract(existingAccessor, schema, realm),
    isRealmTypeError,
  );
  assert.equal(
    existingAccessor.internalRareSlots?.internalColdSlots
      ?.internalPropertyContract,
    undefined,
  );
  operations.createDataProperty(object, "mode", "ready", hooks);
  enrollObjectPropertyContract(object, schema, realm);
  const contract =
    object.internalRareSlots?.internalColdSlots?.internalPropertyContract;
  enrollObjectPropertyContract(object, schema, realm);
  assert.equal(
    contract,
    object.internalRareSlots?.internalColdSlots?.internalPropertyContract,
  );
  assert.throws(
    () =>
      operations.setProperty(
        object,
        "mode",
        "busy",
        { object, value: object },
        hooks,
      ),
    isRealmTypeError,
  );
  assert.equal(operations.getOwnProperty(object, "mode")?.value, "ready");
  assert.equal(operations.deleteProperty(object, "mode"), false);
  assert.ok(operations.createDataProperty(object, "another", "open", hooks));
  assert.equal(operations.deleteProperty(object, "another"), true);
});

test("array contracts validate existing packed elements and guard later writes", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const isRealmTypeError = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "internalFlags" in error &&
    objectPrototype(error as OrdinaryObject<ScriptPropertyKey, unknown>) ===
      realm.prototypes.get("type");

  const schema: ObjectShapeContract = {
    root: 1,
    types: [
      { kind: "number" },
      { kind: "array-elements", element: 0, readonly: false },
    ],
  };
  const array = createArrayObject(
    0,
    realm.arrayPrototype,
    realm.arrayHooks,
    hooks,
  );
  operations.createDataProperty(array, "0", 7, hooks);
  operations.createDataProperty(array, "1", "bad", hooks);
  assert.throws(
    () => enrollObjectPropertyContract(array, schema, realm),
    isRealmTypeError,
  );
  assert.equal(
    array.internalRareSlots?.internalColdSlots?.internalPropertyContract,
    undefined,
  );
  assert.ok(array.internalArrayElements);
  operations.createDataProperty(array, "1", 8, hooks);
  enrollObjectPropertyContract(array, schema, realm);
  assert.throws(
    () =>
      operations.setProperty(
        array,
        "0",
        false,
        { object: array, value: array },
        hooks,
      ),
    isRealmTypeError,
  );
  assert.throws(
    () => operations.createDataProperty(array, "2", "bad", hooks),
    isRealmTypeError,
  );
  assert.equal(operations.getOwnProperty(array, "length")?.value, 2);
  assert.equal(operations.getOwnProperty(array, "0")?.value, 7);
  assert.equal(operations.getOwnProperty(array, "2"), undefined);
  assert.ok(operations.createDataProperty(array, "2", 42, hooks));
  assert.ok(operations.deleteProperty(array, "2"));
  assert.equal(operations.getOwnProperty(array, "length")?.value, 3);
  assert.ok(operations.createDataProperty(array, "metadata", "open", hooks));
});

test("contracted shapes and packed arrays defer dictionary unpacking until mutation and reject cached stores", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const isRealmTypeError = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "internalFlags" in error &&
    objectPrototype(error as OrdinaryObject<ScriptPropertyKey, unknown>) ===
      realm.prototypes.get("type");

  const obj = operations.createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  operations.createDataProperty(obj, "a", 1, hooks);
  operations.createDataProperty(obj, "b", "ok", hooks);
  const originalShape = obj.internalShape;
  assert.ok(originalShape);

  const schemaA: ObjectShapeContract = {
    root: 0,
    types: [
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [
          { name: "a", value: 1, required: true, readonly: false },
          { name: "b", value: 2, required: true, readonly: false },
        ],
      },
      { kind: "number" },
      { kind: "string" },
    ],
  };
  // Structurally identical schema with reordered fields & distinct types array.
  const schemaB: ObjectShapeContract = {
    root: 0,
    types: [
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [
          { name: "b", value: 1, required: true, readonly: false },
          { name: "a", value: 2, required: true, readonly: false },
        ],
      },
      { kind: "string" },
      { kind: "number" },
    ],
  };

  enrollObjectPropertyContract(obj, schemaA, realm);
  // Stays in fast shape mode on a distinct contracted shape until mutated.
  assert.equal(
    (obj.internalFlags & operations.objectFlagDictionary) === 0,
    true,
  );
  assert.notEqual(obj.internalShape, originalShape);
  assert.equal(obj.internalRareSlots?.properties, undefined);
  // Cached store must refuse contracted objects.
  const storeCache = operations.createScriptPropertyCache();
  assert.equal(
    operations.storeCachedScriptProperty(obj, "a", "bad", storeCache, 0),
    false,
  );
  // Structurally equivalent schema hits attached() O(1) without re-enrolling.
  const beforeContract =
    obj.internalRareSlots?.internalColdSlots?.internalPropertyContract;
  enrollObjectPropertyContract(obj, schemaB, realm);
  assert.equal(
    obj.internalRareSlots?.internalColdSlots?.internalPropertyContract,
    beforeContract,
  );
  // Invalid write transitions lazily to dictionary mode and throws TypeError.
  assert.throws(
    () =>
      operations.setProperty(
        obj,
        "a",
        "bad",
        { object: obj, value: obj },
        hooks,
      ),
    isRealmTypeError,
  );
  assert.equal(operations.getOwnProperty(obj, "a")?.value, 1);
  assert.equal(operations.deleteProperty(obj, "a"), false);
  assert.equal(
    operations.setProperty(obj, "a", 42, { object: obj, value: obj }, hooks),
    true,
  );
  assert.equal(operations.getOwnProperty(obj, "a")?.value, 42);

  // Packed arrays defer unpacking to internalContractedElements until mutated.
  const arr = createArrayObject(
    0,
    realm.arrayPrototype,
    realm.arrayHooks,
    hooks,
  );
  operations.createDataProperty(arr, "0", 10, hooks);
  operations.createDataProperty(arr, "1", 20, hooks);
  const arrSchema: ObjectShapeContract = {
    root: 0,
    types: [
      { kind: "array-elements", element: 1, readonly: false },
      { kind: "number" },
    ],
  };
  enrollObjectPropertyContract(arr, arrSchema, realm);
  assert.equal(arr.internalArrayElements, undefined);
  assert.ok(
    arr.internalRareSlots?.internalColdSlots?.internalContractedElements,
  );
  assert.equal(arr.internalRareSlots?.properties, undefined);
  assert.equal(operations.getOwnProperty(arr, "1")?.value, 20);
  assert.equal(operations.getOwnProperty(arr, "length")?.value, 2);
  assert.throws(
    () =>
      operations.setProperty(
        arr,
        "0",
        "bad",
        { object: arr, value: arr },
        hooks,
      ),
    isRealmTypeError,
  );
  // Valid and rejected packed-element writes keep contracted arrays packed.
  assert.ok(
    arr.internalRareSlots?.internalColdSlots?.internalContractedElements,
  );
  assert.equal(operations.getOwnProperty(arr, "0")?.value, 10);
  operations.setProperty(arr, "2", 30, { object: arr, value: arr }, hooks);
  assert.ok(
    arr.internalRareSlots?.internalColdSlots?.internalContractedElements,
  );
  assert.equal(operations.getOwnProperty(arr, "2")?.value, 30);
  assert.equal(operations.getOwnProperty(arr, "length")?.value, 3);
});

test("tuple, map and set contracts validate existing entries and guard writes", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const isRealmTypeError = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "internalFlags" in error &&
    objectPrototype(error as OrdinaryObject<ScriptPropertyKey, unknown>) ===
      realm.prototypes.get("type");

  // Tuple contract: length, positional types, delete denial, out-of-bounds denial
  const tupleSchema: ObjectShapeContract = {
    root: 2,
    types: [
      { kind: "number" },
      { kind: "string" },
      { kind: "tuple", elements: [0, 1], readonly: false },
    ],
  };
  const pair = createArrayObject(
    0,
    realm.arrayPrototype,
    realm.arrayHooks,
    hooks,
  );
  operations.createDataProperty(pair, "0", 1, hooks);
  assert.throws(
    () => enrollObjectPropertyContract(pair, tupleSchema, realm),
    isRealmTypeError,
  );
  operations.createDataProperty(pair, "1", "ok", hooks);
  enrollObjectPropertyContract(pair, tupleSchema, realm);
  assert.throws(
    () =>
      operations.setProperty(
        pair,
        "0",
        "bad",
        { object: pair, value: pair },
        hooks,
      ),
    isRealmTypeError,
  );
  assert.throws(
    () =>
      operations.setProperty(
        pair,
        "2",
        99,
        { object: pair, value: pair },
        hooks,
      ),
    isRealmTypeError,
  );
  assert.equal(operations.deleteProperty(pair, "0"), false);
  assert.equal(
    operations.setProperty(pair, "0", 42, { object: pair, value: pair }, hooks),
    true,
  );

  // Map<string, number> contract
  const mapSchema: ObjectShapeContract = {
    root: 2,
    types: [
      { kind: "string" },
      { kind: "number" },
      { kind: "map", key: 0, value: 1, readonly: false },
    ],
  };
  const mapObj = operations.createObject<ScriptPropertyKey, unknown>(
    realm.mapPrototype,
  );
  const mapData = createScriptMap();
  operations.ensureExoticSlots(mapObj).internalMapData = mapData;
  setScriptMap(mapData, "a", 1);
  enrollObjectPropertyContract(mapObj, mapSchema, realm);
  assert.throws(() => setScriptMap(mapData, "b", "bad"), isRealmTypeError);
  assert.throws(() => setScriptMap(mapData, 99, 2), isRealmTypeError);
  assert.equal(scriptMapSetFast(mapData, 1, 2), false);
  setScriptMap(mapData, "b", 2);
  assert.equal(getScriptMap(mapData, "b"), 2);
  assert.equal(hasScriptMap(mapData, 99), false);

  // ReadonlyMap rejects writes, deletes, and clears
  const roMapSchema: ObjectShapeContract = {
    root: 2,
    types: [
      { kind: "string" },
      { kind: "number" },
      { kind: "map", key: 0, value: 1, readonly: true },
    ],
  };
  enrollObjectPropertyContract(mapObj, roMapSchema, realm);
  assert.throws(() => setScriptMap(mapData, "c", 3), isRealmTypeError);
  assert.throws(() => deleteScriptMap(mapData, "a"), isRealmTypeError);
  assert.throws(() => clearScriptMap(mapData), isRealmTypeError);

  // Set<number> contract
  const setSchema: ObjectShapeContract = {
    root: 1,
    types: [{ kind: "number" }, { kind: "set", element: 0, readonly: false }],
  };
  const setObj = operations.createObject<ScriptPropertyKey, unknown>(
    realm.setPrototype,
  );
  const setData = createScriptMap();
  operations.ensureExoticSlots(setObj).internalSetData = setData;
  addScriptSet(setData, 1);
  enrollObjectPropertyContract(setObj, setSchema, realm);
  assert.throws(() => addScriptSet(setData, "bad"), isRealmTypeError);
  assert.equal(scriptSetAddFast(setData, 1), false);
  addScriptSet(setData, 2);
  assert.equal(hasScriptMap(setData, 2), true);
});

test("class-field schema contracts guard literal unions, optional deletes, readonly and private fields", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const isRealmTypeError = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "internalFlags" in error &&
    objectPrototype(error as OrdinaryObject<ScriptPropertyKey, unknown>) ===
      realm.prototypes.get("type");

  const holder = operations.createObject<ScriptPropertyKey, unknown>(prototype);
  const kindSchema: ObjectShapeContract = {
    root: 2,
    types: [
      { kind: "literal", value: "a" },
      { kind: "literal", value: "b" },
      { kind: "union", members: [0, 1] },
    ],
  };
  const privateKind = createPrivateName("#kind");
  const fields: ClassField[] = [
    {
      name: "count",
      initialize: () => 0,
      contract: primitiveContractBit("number"),
    },
    {
      name: "label",
      initialize: () => undefined,
      contract: primitiveContractBit("string"),
      optional: true,
      deferred: true,
    },
    {
      name: "kind",
      initialize: () => "a",
      schema: kindSchema,
    },
    {
      name: "fixed",
      initialize: () => 7,
      contract: primitiveContractBit("number"),
      readonly: true,
    },
    {
      name: "#kind",
      privateName: privateKind,
      initialize: () => "a",
      schema: kindSchema,
    },
  ];
  initializeClassFields(holder, fields, realm, hooks);

  // Readonly field is still writable during construction, frozen afterwards.
  assert.equal(
    operations.setProperty(
      holder,
      "fixed",
      9,
      { object: holder, value: holder },
      hooks,
    ),
    true,
  );
  freezeReadonlyClassFields(holder, fields, realm);
  assert.throws(
    () =>
      operations.setProperty(
        holder,
        "fixed",
        10,
        { object: holder, value: holder },
        hooks,
      ),
    isRealmTypeError,
  );
  assert.equal(operations.deleteProperty(holder, "fixed"), false);

  // Required field cannot be deleted; optional field CAN be deleted and stays contracted.
  assert.equal(operations.deleteProperty(holder, "count"), false);
  assert.equal(
    operations.setProperty(
      holder,
      "label",
      "q",
      { object: holder, value: holder },
      hooks,
    ),
    true,
  );
  assert.equal(operations.deleteProperty(holder, "label"), true);
  assert.equal(operations.getOwnProperty(holder, "label"), undefined);
  assert.throws(
    () =>
      operations.setProperty(
        holder,
        "label",
        123,
        { object: holder, value: holder },
        hooks,
      ),
    isRealmTypeError,
  );
  assert.equal(
    operations.setProperty(
      holder,
      "label",
      "again",
      { object: holder, value: holder },
      hooks,
    ),
    true,
  );

  // Literal union field rejects foreign literals and accepts valid ones.
  assert.throws(
    () =>
      operations.setProperty(
        holder,
        "kind",
        "zzz",
        { object: holder, value: holder },
        hooks,
      ),
    isRealmTypeError,
  );
  assert.equal(operations.getOwnProperty(holder, "kind")?.value, "a");
  assert.equal(
    operations.setProperty(
      holder,
      "kind",
      "b",
      { object: holder, value: holder },
      hooks,
    ),
    true,
  );

  // Private field schema predicate validates writes.
  const got = getPrivateElement(
    { object: holder, value: holder },
    privateKind,
    hooks,
  );
  assert.equal(got.error, "none");
  assert.equal(got.value, "a");
  assert.equal(
    setPrivateElement(
      { object: holder, value: holder },
      privateKind,
      "zzz",
      hooks,
    ),
    "type",
  );
  assert.equal(
    setPrivateElement(
      { object: holder, value: holder },
      privateKind,
      "b",
      hooks,
    ),
    "none",
  );

  // Direct attachClassFieldContract rejects accessor redefinition.
  const target = operations.createObject<ScriptPropertyKey, unknown>(prototype);
  operations.createDataProperty(target, "v", "a", hooks);
  attachClassFieldContract(target, "v", 0, realm, kindSchema, false);
  assert.throws(
    () =>
      operations.defineOwnProperty(
        target,
        "v",
        { ...emptyUpdate(undefined), fields: getField },
        hooks,
      ),
    isRealmTypeError,
  );
});

test("contracted packed arrays remain readable via readableArrayElements and getProperty", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const strings = createArrayObject<ScriptPropertyKey, unknown>(
    0,
    realm.arrayPrototype,
    realm.arrayHooks,
    hooks,
  );
  operations.createDataProperty(strings, "0", "--flag", hooks);
  operations.createDataProperty(strings, "1", "value", hooks);
  const readonlyStrings: ObjectShapeContract = {
    root: 1,
    types: [
      { kind: "string" },
      { kind: "array-elements", element: 0, readonly: true },
    ],
  };
  enrollObjectPropertyContract(strings, readonlyStrings, realm);
  assert.equal(strings.internalArrayElements, undefined);
  assert.notEqual(
    strings.internalRareSlots?.internalColdSlots?.internalContractedElements,
    undefined,
  );
  assert.equal(
    operations.readableArrayElements(strings),
    strings.internalRareSlots?.internalColdSlots?.internalContractedElements,
  );
  assert.equal(operations.getProperty(strings, "0", strings, hooks), "--flag");
  assert.equal(operations.getProperty(strings, "1", strings, hooks), "value");
  assert.equal(operations.getProperty(strings, "length", strings, hooks), 2);
});

test("derived construction defers readonly freeze and re-verifies deferred override fields", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const isRealmTypeError = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "internalFlags" in error &&
    objectPrototype(error as OrdinaryObject<ScriptPropertyKey, unknown>) ===
      realm.prototypes.get("type");

  const boolOrUndef: ObjectShapeContract = {
    root: 2,
    types: [
      { kind: "literal", value: true },
      { kind: "undefined" },
      { kind: "union", members: [0, 1] },
    ],
  };
  const baseFields: ClassField[] = [
    {
      name: "isTTY",
      initialize: () => undefined,
      schema: boolOrUndef,
      readonly: true,
    },
    {
      name: "mode",
      initialize: () => 42,
      contract: primitiveContractBit("number"),
      readonly: true,
    },
  ];
  const subFields: ClassField[] = [
    { name: "isTTY", initialize: () => true, readonly: true },
    {
      name: "mode",
      initialize: () => undefined,
      deferred: true,
      readonly: true,
    },
  ];
  const baseCtor = operations.createObject<ScriptPropertyKey, unknown>(
    prototype,
  );
  const subCtor = operations.createObject<ScriptPropertyKey, unknown>(
    prototype,
  );

  // Derived overrides readonly isTTY with `true` and redeclares deferred `mode`
  // assigned in the derived constructor body.
  const inst = operations.createObject<ScriptPropertyKey, unknown>(prototype);
  const frame = enterDerivedReadonlyScope(subCtor, subCtor);
  try {
    initializeClassFields(inst, baseFields, realm, hooks);
    finishReadonlyClassFields(inst, baseFields, realm, subCtor, baseCtor);
    initializeClassFields(inst, subFields, realm, hooks);
    operations.setProperty(
      inst,
      "mode",
      99,
      { object: inst, value: inst },
      hooks,
    );
    verifyDerivedDeferredFields(frame, inst);
    finishReadonlyClassFields(inst, subFields, realm, subCtor, subCtor);
  } finally {
    exitDerivedReadonlyScope(frame, inst);
  }
  assert.equal(operations.getOwnProperty(inst, "isTTY")?.value, true);
  assert.equal(operations.getOwnProperty(inst, "mode")?.value, 99);
  assert.throws(
    () =>
      operations.setProperty(
        inst,
        "isTTY",
        undefined,
        { object: inst, value: inst },
        hooks,
      ),
    isRealmTypeError,
  );
  assert.throws(
    () =>
      operations.setProperty(
        inst,
        "mode",
        100,
        { object: inst, value: inst },
        hooks,
      ),
    isRealmTypeError,
  );

  // A derived class that declares a deferred override field but fails to
  // assign it before finishing construction MUST fail contract verification.
  const badInst = operations.createObject<ScriptPropertyKey, unknown>(
    prototype,
  );
  const badFrame = enterDerivedReadonlyScope(subCtor, subCtor);
  assert.throws(() => {
    try {
      initializeClassFields(badInst, baseFields, realm, hooks);
      finishReadonlyClassFields(badInst, baseFields, realm, subCtor, baseCtor);
      initializeClassFields(
        badInst,
        [{ name: "mode", initialize: () => undefined, deferred: true }],
        realm,
        hooks,
      );
      verifyDerivedDeferredFields(badFrame, badInst);
    } finally {
      exitDerivedReadonlyScope(badFrame, undefined);
    }
  }, isRealmTypeError);
});

test("contracted packed arrays stay packed across writes/pop/shrink, optional fields accept undefined, and prototype getters are not invoked", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const isRealmTypeError = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "internalFlags" in error &&
    objectPrototype(error as OrdinaryObject<ScriptPropertyKey, unknown>) ===
      realm.prototypes.get("type");

  // 1. Mutable contracted packed array stays packed across push, pop, and length shrink.
  const arraySchema: ObjectShapeContract = {
    root: 1,
    types: [
      { kind: "number" },
      { kind: "array-elements", element: 0, readonly: false },
    ],
  };
  const list = createArrayObject(
    0,
    realm.arrayPrototype,
    realm.arrayHooks,
    hooks,
  );
  operations.createDataProperty(list, "0", 1, hooks);
  enrollObjectPropertyContract(list, arraySchema, realm);
  assert.ok(
    list.internalRareSlots?.internalColdSlots?.internalContractedElements,
  );
  operations.setProperty(list, "1", 2, { object: list, value: list }, hooks);
  operations.setProperty(list, "2", 3, { object: list, value: list }, hooks);
  assert.ok(
    list.internalRareSlots?.internalColdSlots?.internalContractedElements,
  );
  assert.equal(operations.getOwnProperty(list, "2")?.value, 3);
  assert.throws(
    () =>
      operations.setProperty(
        list,
        "2",
        "bad",
        { object: list, value: list },
        hooks,
      ),
    isRealmTypeError,
  );
  assert.equal(operations.deleteProperty(list, "2"), true);
  operations.setProperty(
    list,
    "length",
    2,
    { object: list, value: list },
    hooks,
  );
  assert.ok(
    list.internalRareSlots?.internalColdSlots?.internalContractedElements,
  );
  assert.equal(operations.getOwnProperty(list, "length")?.value, 2);

  // 2. Optional object field accepts explicit undefined.
  const optSchema: ObjectShapeContract = {
    root: 1,
    types: [
      { kind: "number" },
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [{ name: "opt", value: 0, required: false, readonly: false }],
      },
    ],
  };
  const withUndef = operations.createObject<ScriptPropertyKey, unknown>(
    prototype,
  );
  operations.createDataProperty(withUndef, "opt", undefined, hooks);
  enrollObjectPropertyContract(withUndef, optSchema, realm);
  operations.setProperty(
    withUndef,
    "opt",
    undefined,
    { object: withUndef, value: withUndef },
    hooks,
  );
  assert.throws(
    () =>
      operations.setProperty(
        withUndef,
        "opt",
        "bad",
        { object: withUndef, value: withUndef },
        hooks,
      ),
    isRealmTypeError,
  );

  // 3. Prototype getters satisfy required interface fields without invoking getters.
  let getterCalls = 0;
  const protoWithGetter = operations.createObject<ScriptPropertyKey, unknown>(
    prototype,
  );
  const getterFn = operations.createCallableObject<ScriptPropertyKey, unknown>(
    prototype,
    () => {
      getterCalls++;
      return 123;
    },
  );
  operations.createAccessorProperty(
    protoWithGetter,
    "size",
    getterFn,
    false,
    hooks,
  );
  const inst = operations.createObject<ScriptPropertyKey, unknown>(
    protoWithGetter,
  );
  const ifaceSchema: ObjectShapeContract = {
    root: 1,
    types: [
      { kind: "number" },
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [{ name: "size", value: 0, required: true, readonly: true }],
      },
    ],
  };
  enrollObjectPropertyContract(inst, ifaceSchema, realm);
  assert.equal(getterCalls, 0);
});

test("Proxy targets validate without invoking traps and observed objects invalidate cache on mutation", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const isRealmTypeError = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "internalFlags" in error &&
    objectPrototype(error as OrdinaryObject<ScriptPropertyKey, unknown>) ===
      realm.prototypes.get("type");

  // 1. Proxy wrapper unwraps to its target without invoking traps; revoked proxy rejects.
  const numbers = createArrayObject<ScriptPropertyKey, unknown>(
    0,
    realm.arrayPrototype,
    realm.arrayHooks,
    hooks,
  );
  operations.createDataProperty(numbers, "0", 10, hooks);
  operations.createDataProperty(numbers, "1", 20, hooks);
  const handler = operations.createObject<ScriptPropertyKey, unknown>(
    prototype,
  );
  const proxied = operations.createExoticObject<ScriptPropertyKey, unknown>(
    undefined,
    {},
  );
  const proxyState: ProxyState<ScriptPropertyKey, unknown> = {
    target: numbers,
    handler,
  };
  operations.ensureExoticSlots(proxied).internalProxyData = proxyState;
  const numArraySchema: ObjectShapeContract = {
    root: 1,
    types: [
      { kind: "number" },
      { kind: "array-elements", element: 0, readonly: true },
    ],
  };
  enrollObjectPropertyContract(proxied, numArraySchema, realm);
  // Revoking the proxy causes validation to throw TypeError.
  proxyState.handler = undefined;
  assert.throws(
    () => enrollObjectPropertyContract(proxied, numArraySchema, realm),
    isRealmTypeError,
  );

  // 2. Observed-only object restores fast mode on first write and bumps epoch only when observed as child.
  const rootObj = operations.createObject<ScriptPropertyKey, unknown>(
    prototype,
  );
  operations.createDataProperty(rootObj, "x", 1, hooks);
  const originalShape = rootObj.internalShape;
  assert.ok(originalShape);
  operations.observeObjectForContractCache(rootObj, false);
  assert.notEqual(
    rootObj.internalFlags & operations.objectFlagContractObserved,
    0,
  );
  assert.notEqual(rootObj.internalShape, originalShape);
  const epochBeforeRoot = operations.contractObservationEpoch.value;
  operations.setProperty(
    rootObj,
    "x",
    "any-value",
    { object: rootObj, value: rootObj },
    hooks,
  );
  assert.equal(operations.contractObservationEpoch.value, epochBeforeRoot);
  assert.equal(
    rootObj.internalFlags &
      (operations.objectFlagContracted | operations.objectFlagContractObserved),
    0,
  );
  assert.equal(rootObj.internalShape, originalShape);

  const childObj = operations.createObject<ScriptPropertyKey, unknown>(
    prototype,
  );
  operations.createDataProperty(childObj, "x", 1, hooks);
  operations.observeObjectForContractCache(childObj, true);
  const epochBeforeChild = operations.contractObservationEpoch.value;
  operations.setProperty(
    childObj,
    "x",
    "mutated",
    { object: childObj, value: childObj },
    hooks,
  );
  assert.equal(operations.contractObservationEpoch.value, epochBeforeChild + 1);

  // 3. Root-only observed Set invalidates itself on add without bumping global epoch,
  //    while child-observed Set bumps global epoch.
  const rootSet = operations.createObject<ScriptPropertyKey, unknown>(
    prototype,
  );
  const rootSetData = createScriptMap();
  operations.ensureExoticSlots(rootSet).internalSetData = rootSetData;
  addScriptSet(rootSetData, "a");
  operations.observeObjectForContractCache(rootSet, false);
  const epochBeforeSet = operations.contractObservationEpoch.value;
  addScriptSet(rootSetData, "b");
  assert.equal(operations.contractObservationEpoch.value, epochBeforeSet);

  const childSet = operations.createObject<ScriptPropertyKey, unknown>(
    prototype,
  );
  const childSetData = createScriptMap();
  operations.ensureExoticSlots(childSet).internalSetData = childSetData;
  operations.observeObjectForContractCache(childSet, true);
  addScriptSet(childSetData, "c");
  assert.equal(operations.contractObservationEpoch.value, epochBeforeSet + 1);
});

test("typed record views accept object contracts and enforce them on JS writes without stale caching", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const isRealmTypeError = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "internalFlags" in error &&
    objectPrototype(error as OrdinaryObject<ScriptPropertyKey, unknown>) ===
      realm.prototypes.get("type");
  const backing: { address: unknown; hmac: boolean } = {
    address: 42,
    hmac: false,
  };
  const view = createRecordView(prototype, backing, {
    keys: ["address", "hmac"],
    writable: [true, false],
    read(field) {
      return field === 0 ? backing.address : backing.hmac;
    },
    write(field, value) {
      if (field === 0) backing.address = value;
    },
  });
  const schema: ObjectShapeContract = {
    types: [
      { kind: "number" },
      { kind: "boolean" },
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [
          { name: "address", value: 0, required: true, readonly: false },
          { name: "hmac", value: 1, required: true, readonly: true },
        ],
      },
    ],
    root: 2,
  };

  // Enrolling validates initial fields and attaches the contract to guard JS writes.
  backing.address = "bad-initial";
  assert.throws(
    () => enrollObjectPropertyContract(view, schema, realm),
    isRealmTypeError,
  );
  backing.address = 99;
  enrollObjectPropertyContract(view, schema, realm);
  assert.equal(
    operations.setProperty(
      view,
      "address",
      123,
      { object: view, value: view },
      hooks,
    ),
    true,
  );
  assert.equal(backing.address, 123);
  assert.throws(
    () =>
      operations.setProperty(
        view,
        "address",
        "bad",
        { object: view, value: view },
        hooks,
      ),
    isRealmTypeError,
  );
  assert.equal(backing.address, 123);
});

test("enrolled objects preserve observation epoch across valid writes and invalidate on setPrototypeOf", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const leafSchema: ObjectShapeContract = {
    types: [
      { kind: "literal", value: true },
      { kind: "number" },
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [
          { name: "leaf", value: 0, required: true, readonly: true },
          { name: "present", value: 1, required: true, readonly: false },
        ],
      },
    ],
    root: 2,
  };

  const leaf = operations.createObject<ScriptPropertyKey, unknown>(prototype);
  operations.createDataProperty(leaf, "leaf", true, hooks);
  operations.createDataProperty(leaf, "present", 1, hooks);
  enrollObjectPropertyContract(leaf, leafSchema, realm);

  const epochBeforeWrite = operations.contractObservationEpoch.value;
  assert.equal(
    operations.setProperty(
      leaf,
      "present",
      7,
      { object: leaf, value: leaf },
      hooks,
    ),
    true,
  );
  assert.equal(operations.contractObservationEpoch.value, epochBeforeWrite);

  // Changing the prototype of an enrolled object invalidates the observation epoch.
  const otherProto = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  assert.equal(operations.setPrototype(leaf, otherProto), true);
  assert.equal(operations.contractObservationEpoch.value, epochBeforeWrite + 1);
});

test("Option 3 ContractView preserves identity while enforcing declared-type provenance and call-boundary return types", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const isRealmTypeError = (error: unknown): boolean =>
    ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
      values.viewObjectValue(error, prototype),
    ) === realm.prototypes.get("type");
  const pointInterfaceSchema: ObjectShapeContract = {
    root: 1,
    types: [
      { kind: "number" },
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [{ name: "x", value: 0, required: true, readonly: false }],
      },
    ],
  };
  // type PointLit = { x: number } (implicit index signature)
  const pointLiteralSchema: ObjectShapeContract = {
    root: 1,
    types: [
      { kind: "number" },
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        implicitIndex: true,
        fields: [{ name: "x", value: 0, required: true, readonly: false }],
      },
    ],
  };
  // { [k: string]: number }
  const stringIndexSchema: ObjectShapeContract = {
    root: 1,
    types: [
      { kind: "number" },
      {
        kind: "object",
        stringIndex: 0,
        readonlyIndex: false,
        fields: [],
      },
    ],
  };

  const record = operations.createObject<ScriptPropertyKey, unknown>(prototype);
  operations.createDataProperty(record, "x", 1, hooks);

  const alias = projectPropertyContract(
    record,
    pointInterfaceSchema,
    realm,
    true,
  );
  const litAlias = projectPropertyContract(
    record,
    pointLiteralSchema,
    realm,
    true,
  );

  // ECMAScript identity is preserved across open alias and contract views.
  assert.equal(values.scriptStrictEqual(record, alias), true);
  assert.equal(values.scriptSameValue(record, alias), true);
  assert.equal(values.scriptStrictEqual(alias, litAlias), true);

  // Open `record` satisfies `{ [k: string]: number }`, while interface-typed `alias`
  // is rejected (matching TS2345), and type-literal `litAlias` is accepted.
  projectPropertyContract(record, stringIndexSchema, realm, false);
  assert.throws(
    () => projectPropertyContract(alias, stringIndexSchema, realm, false),
    isRealmTypeError,
  );
  // Forwarding through an unannotated variable preserves the declared type ID.
  const forwarded: unknown = alias;
  assert.throws(
    () => projectPropertyContract(forwarded, stringIndexSchema, realm, false),
    isRealmTypeError,
  );
  projectPropertyContract(litAlias, stringIndexSchema, realm, false);

  // Method / function-typed field return-type check at call boundary through ContractView.
  const producerSchema: ObjectShapeContract = {
    root: 2,
    types: [
      { kind: "number" },
      { kind: "function", result: 0 },
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [{ name: "read", value: 1, required: true, readonly: false }],
      },
    ],
  };
  const badProducer = operations.createObject<ScriptPropertyKey, unknown>(
    prototype,
  );
  const badRead = operations.createCallableObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    () => "wrong",
  );
  operations.createDataProperty(badProducer, "read", badRead, hooks);
  const producerView = projectPropertyContract(
    badProducer,
    producerSchema,
    realm,
    true,
  );
  const producerViewObj = values.viewObjectValue(producerView, prototype);
  assert.ok(producerViewObj !== undefined);
  const readFn = operations.getProperty(
    producerViewObj,
    "read",
    producerViewObj,
    hooks,
  );
  assert.throws(
    () => values.callObjectValue(readFn, producerViewObj, [], prototype),
    isRealmTypeError,
  );
  // Writing a non-function into a method slot throws TypeError.
  assert.throws(
    () =>
      operations.setProperty(
        producerViewObj,
        "read",
        5,
        { object: producerViewObj, value: producerViewObj },
        hooks,
      ),
    isRealmTypeError,
  );

  // Unenrollable values: primitives and functions satisfy `{ length: number }`.
  const lenSchema: ObjectShapeContract = {
    root: 1,
    types: [
      { kind: "number" },
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [{ name: "length", value: 0, required: true, readonly: false }],
      },
    ],
  };
  assert.equal(projectPropertyContract("abc", lenSchema, realm, true), "abc");
  const fnVal = operations.createCallableObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    () => 0,
  );
  operations.createDataProperty(fnVal, "length", 2, hooks);
  const fnView = projectPropertyContract(fnVal, lenSchema, realm, true);
  assert.equal(values.scriptStrictEqual(fnView, fnVal), true);
  assert.throws(
    () => projectPropertyContract(null, lenSchema, realm, true),
    isRealmTypeError,
  );
  assert.throws(
    () => projectPropertyContract(123, lenSchema, realm, true),
    isRealmTypeError,
  );
});

test("ContractView union narrowing allows narrowed member admission while rejecting incompatible index and nested field unions", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const isRealmTypeError = (error: unknown): boolean =>
    ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
      values.viewObjectValue(error, prototype),
    ) === realm.prototypes.get("type");

  // interface Point { x: number }
  const pointSchema: ObjectShapeContract = {
    root: 1,
    types: [
      { kind: "number" },
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [{ name: "x", value: 0, required: true, readonly: false }],
      },
    ],
  };
  // Point | undefined
  const optionalPointSchema: ObjectShapeContract = {
    root: 3,
    types: [
      { kind: "number" },
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [{ name: "x", value: 0, required: true, readonly: false }],
      },
      { kind: "undefined" },
      { kind: "union", members: [1, 2] },
    ],
  };
  // { [k: string]: number }
  const stringIndexSchema: ObjectShapeContract = {
    root: 1,
    types: [
      { kind: "number" },
      { kind: "object", stringIndex: 0, readonlyIndex: false, fields: [] },
    ],
  };

  const pt = operations.createObject<ScriptPropertyKey, unknown>(prototype);
  operations.createDataProperty(pt, "x", 42, hooks);
  const optView = projectPropertyContract(
    pt,
    optionalPointSchema,
    realm,
    false,
  );
  // Narrowed `Point | undefined` -> `Point` succeeds.
  const narrowed = projectPropertyContract(optView, pointSchema, realm, false);
  assert.equal(values.scriptStrictEqual(narrowed, pt), true);
  // Interface provenance is still preserved: `Point | undefined` -> `{ [k: string]: number }` rejects.
  assert.throws(
    () => projectPropertyContract(optView, stringIndexSchema, realm, false),
    isRealmTypeError,
  );

  // Nested union field `{ x: number | string }` -> `{ x: number }` must still reject.
  const unionFieldSchema: ObjectShapeContract = {
    root: 3,
    types: [
      { kind: "number" },
      { kind: "string" },
      { kind: "union", members: [0, 1] },
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [{ name: "x", value: 2, required: true, readonly: false }],
      },
    ],
  };
  const unionFieldView = projectPropertyContract(
    pt,
    unionFieldSchema,
    realm,
    false,
  );
  assert.throws(
    () => projectPropertyContract(unionFieldView, pointSchema, realm, false),
    isRealmTypeError,
  );
});

test("cached class-field contract bundles share transitions across instances and enforce beforeSetValue", () => {
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const isRealmTypeError = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "internalFlags" in error &&
    objectPrototype(error as OrdinaryObject<ScriptPropertyKey, unknown>) ===
      realm.prototypes.get("type");

  const numBit = primitiveContractBit("number");
  const strBit = primitiveContractBit("string");
  const nullableStringSchema: ObjectShapeContract = {
    root: 2,
    types: [
      { kind: "string" },
      { kind: "null" },
      { kind: "union", members: [0, 1] },
    ],
  };
  const fields: readonly ClassField[] = [
    { name: "status", initialize: () => 200, contract: numBit },
    {
      name: "method",
      initialize: () => undefined,
      contract: strBit,
      optional: true,
    },
    { name: "tag", initialize: () => null, schema: nullableStringSchema },
    { name: "id", initialize: () => "req-1", contract: strBit, readonly: true },
  ];

  const a = operations.createObject<ScriptPropertyKey, unknown>(prototype);
  const b = operations.createObject<ScriptPropertyKey, unknown>(prototype);
  initializeClassFields(a, fields, realm, hooks);
  freezeReadonlyClassFields(a, fields, realm);
  initializeClassFields(b, fields, realm, hooks);
  freezeReadonlyClassFields(b, fields, realm);

  // Transition cache shares the exact same bundled PropertyWriteContract across instances.
  const contractA =
    a.internalRareSlots?.internalColdSlots?.internalPropertyContract;
  const contractB =
    b.internalRareSlots?.internalColdSlots?.internalPropertyContract;
  assert.ok(contractA !== undefined);
  assert.equal(contractA, contractB);
  assert.equal(typeof contractA.beforeSetValue, "function");

  // Valid writes succeed via beforeSetValue fast path, including uncontracted properties.
  assert.equal(
    operations.setProperty(b, "status", 204, { value: b, object: b }, hooks),
    true,
  );
  assert.equal(
    operations.setProperty(b, "method", "GET", { value: b, object: b }, hooks),
    true,
  );
  assert.equal(
    operations.setProperty(b, "tag", "ok", { value: b, object: b }, hooks),
    true,
  );
  assert.equal(
    operations.setProperty(b, "tag", null, { value: b, object: b }, hooks),
    true,
  );
  assert.equal(
    operations.setProperty(b, "extra", 123, { value: b, object: b }, hooks),
    true,
  );

  // Invalid primitive, union, readonly, and delete operations throw TypeError.
  assert.throws(
    () =>
      operations.setProperty(
        b,
        "status",
        "200",
        { value: b, object: b },
        hooks,
      ),
    isRealmTypeError,
  );
  assert.throws(
    () => operations.setProperty(b, "tag", 42, { value: b, object: b }, hooks),
    isRealmTypeError,
  );
  assert.throws(
    () =>
      operations.setProperty(b, "id", "req-2", { value: b, object: b }, hooks),
    isRealmTypeError,
  );
  assert.equal(operations.deleteProperty(b, "status"), false);
  assert.equal(operations.deleteProperty(b, "id"), false);
  assert.equal(operations.deleteProperty(b, "method"), true);
  assert.equal(operations.deleteProperty(b, "extra"), true);

  // Fused OrThrow private-value helpers enforce presence, value contracts, and receiver type.
  const priv = createPrivateName("#count");
  const missing = createPrivateName("#missing");
  initializeClassFields(
    b,
    [{ name: "", privateName: priv, initialize: () => 5, contract: numBit }],
    realm,
    hooks,
  );
  assert.equal(hasPrivateObjectValueOrThrow(b, priv, realm), true);
  assert.equal(hasPrivateObjectValueOrThrow(b, missing, realm), false);
  assert.equal(getPrivateObjectValueOrThrow(b, priv, hooks, realm), 5);
  setPrivateObjectValueOrThrow(b, priv, 12, hooks, realm);
  assert.equal(getPrivateObjectValueOrThrow(b, priv, hooks, realm), 12);
  assert.throws(
    () => setPrivateObjectValueOrThrow(b, priv, "bad", hooks, realm),
    isRealmTypeError,
  );
  assert.throws(
    () => getPrivateObjectValueOrThrow(b, missing, hooks, realm),
    isRealmTypeError,
  );
  assert.throws(
    () => hasPrivateObjectValueOrThrow(42, priv, realm),
    isRealmTypeError,
  );
});

test("private element access unwraps structural ContractView wrappers transparently", async () => {
  const privateElements = await import("../src/objects/private-elements.ts");
  const privateValues = await import("../src/objects/private-values.ts");
  const prototype = operations.createObject<ScriptPropertyKey, unknown>(
    undefined,
  );
  const realm = createErrorRealm(prototype, hooks);
  const instance = operations.createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  operations.createDataProperty(instance, "x", 1, hooks);
  const secret = privateElements.createPrivateName("#secret");
  assert.equal(
    privateElements.addPrivateField(instance, secret, "initial"),
    "none",
  );
  const schema: ObjectShapeContract = {
    root: 1,
    types: [
      { kind: "number" },
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [{ name: "x", value: 0, required: true, readonly: false }],
      },
    ],
  };
  const view = projectPropertyContract(instance, schema, realm, false);
  assert.notEqual(view, instance);
  assert.deepEqual(
    privateValues.hasPrivateObjectValue(
      view,
      secret,
      hooks,
      realm.objectPrototype,
    ),
    { error: "none", value: true },
  );
  assert.deepEqual(
    privateValues.getPrivateObjectValue(
      view,
      secret,
      hooks,
      realm.objectPrototype,
    ),
    { error: "none", value: "initial" },
  );
  assert.equal(
    privateValues.setPrivateObjectValue(
      view,
      secret,
      "updated",
      hooks,
      realm.objectPrototype,
    ),
    "none",
  );
  assert.deepEqual(
    privateValues.getPrivateObjectValue(
      instance,
      secret,
      hooks,
      realm.objectPrototype,
    ),
    { error: "none", value: "updated" },
  );
});
