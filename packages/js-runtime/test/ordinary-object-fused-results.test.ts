import { test } from "node:test";
import assert from "node:assert/strict";
import type {
  ArrayObjectHooks,
  ObjectHooks,
  ScriptPropertyKey,
} from "../src/objects/index.ts";
import { bindHostRecordViews } from "./ordinary-object-host-record-views.ts";
// Record views must be bound before the runtime modules load.
bindHostRecordViews();
const { objectPrototype } = await import("../src/objects/index.ts");
const {
  createScriptAgent,
  enterScriptContext,
  leaveScriptContext,
  runScriptContext,
  createObject,
  installErrorIntrinsics,
  viewObjectValue,
  binaryObjectValueOperationOrThrow,
  objectPropertyKeyOrThrow,
  getObjectValuePropertyOrThrow,
  setObjectValuePropertyOrThrow,
  callObjectValueOrThrow,
  deleteObjectValuePropertyOrThrow,
  createDataProperty,
  createErrorRealm,
  createRetainedSourceFunction,
  createSymbolValue,
  getOwnProperty,
  createArrayObject,
  scriptPropertyKeyOrder,
  packedAnyElement,
  absentElementValue,
} = await import("../src/objects/index.ts");

const hooks: ObjectHooks<unknown> = {
  undefinedValue: undefined,
  sameValue: Object.is,
  call: () => undefined,
};
const arrayHooks: ArrayObjectHooks<ScriptPropertyKey, unknown> = {
  lengthKey: "length",
  index: scriptPropertyKeyOrder,
  indexKey: (index: number): ScriptPropertyKey => String(index),
  numberPayload: (value: unknown): number | undefined =>
    typeof value === "number" ? value : undefined,
  toNumber: Number,
  fromNumber: (value: number): unknown => value,
  fromGeneral: (value: unknown): unknown => value,
  rangeError: (): unknown => new RangeError(),
};
function realm() {
  const object = createObject<ScriptPropertyKey, unknown>(undefined);
  const created = createErrorRealm(object, hooks);
  installErrorIntrinsics(object, created, hooks);
  return { object, realm: created };
}
function thrown(action: () => unknown): unknown {
  let value: unknown = "not thrown";
  try {
    action();
  } catch (error) {
    value = error;
  }
  return value;
}

test("fused results return the value and throw the realm's error like throwIfRuntimeError", () => {
  const { object, realm: errors } = realm();
  assert.equal(
    binaryObjectValueOperationOrThrow("+", "foo", 1, hooks, errors),
    "foo1",
  );
  const target = createObject<ScriptPropertyKey, unknown>(undefined);
  assert.equal(objectPropertyKeyOrThrow(target, 7, hooks, errors), "7");
  // A nullish base is a TypeError created in the operation's realm.
  const error = thrown(() =>
    objectPropertyKeyOrThrow(undefined, "x", hooks, errors),
  );
  assert.equal(
    ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
      viewObjectValue(error, object),
    ),
    errors.prototypes.get("type"),
  );
  assert.equal(errors.unsupported, false);
  createDataProperty<ScriptPropertyKey, unknown>(target, "x", 1, hooks);
  assert.equal(getObjectValuePropertyOrThrow(target, "x", hooks, errors), 1);
  setObjectValuePropertyOrThrow(target, "x", 2, true, hooks, errors);
  assert.equal(getObjectValuePropertyOrThrow(target, "x", hooks, errors), 2);
  assert.equal(
    deleteObjectValuePropertyOrThrow(target, "x", true, object, errors),
    true,
  );
  const reading = thrown(() =>
    getObjectValuePropertyOrThrow(null, "x", hooks, errors),
  );
  assert.equal(
    ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
      viewObjectValue(reading, object),
    ),
    errors.prototypes.get("type"),
  );
  // Calling a non-callable is the same TypeError the unfused check throws.
  const calling = thrown(() =>
    callObjectValueOrThrow(target, undefined, [], object, errors),
  );
  assert.equal(
    ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
      viewObjectValue(calling, object),
    ),
    errors.prototypes.get("type"),
  );
});

test("enterScriptContext and leaveScriptContext are runScriptContext's two halves", () => {
  const agent = createScriptAgent(),
    outer = { realm: realm().realm, scriptOrModule: "outer" },
    inner = { realm: realm().realm, scriptOrModule: "inner" };
  runScriptContext(agent, outer, () => {
    const depth = agent.executionContextDepth;
    const frame = enterScriptContext(agent, inner);
    assert.ok(agent.activeContext === inner);
    assert.equal(agent.executionContextDepth, depth + 1);
    const failure = {};
    assert.throws(
      () => {
        try {
          throw failure;
        } finally {
          leaveScriptContext(agent, frame);
        }
      },
      (value) => value === failure,
    );
    assert.ok(agent.activeContext === outer);
    assert.equal(agent.executionContextDepth, depth);
    return undefined;
  });
  assert.equal(agent.activeContext, undefined);
});

test("createRetainedSourceFunction names from a property key and keeps its source", () => {
  const { object, realm: errors } = realm();
  const named = createRetainedSourceFunction(
    () => 1,
    false,
    errors,
    hooks,
    "m",
    0,
    undefined,
    "visible",
    "m() {}",
  );
  assert.equal(
    named.internalRareSlots?.internalExoticSlots?.internalSourceText,
    "m() {}",
  );
  assert.equal(getOwnProperty(named, "name")?.value, "m");
  const symbolic = createRetainedSourceFunction(
    () => 1,
    false,
    errors,
    hooks,
    createSymbolValue("s"),
    0,
    object,
    "visible",
    "[s]() {}",
  );
  assert.equal(getOwnProperty(symbolic, "name")?.value, "[s]");
});

test("packedAnyElement reads packed number and general elements and misses on holes, bounds, and non-arrays", () => {
  const { realm: errors } = realm();

  const nums = createArrayObject<ScriptPropertyKey, unknown>(
    0,
    errors.arrayPrototype,
    arrayHooks,
    hooks,
  );
  assert.equal(createDataProperty(nums, "0", 10.5, hooks), true);
  assert.equal(createDataProperty(nums, "1", -0, hooks), true);
  assert.equal(packedAnyElement(errors, nums, 0), 10.5);
  assert.ok(Object.is(packedAnyElement(errors, nums, 1), -0));
  assert.equal(
    absentElementValue(packedAnyElement(errors, nums, 2), errors),
    true,
  );
  assert.equal(
    absentElementValue(packedAnyElement(errors, nums, -1), errors),
    true,
  );

  const mixed = createArrayObject<ScriptPropertyKey, unknown>(
    0,
    errors.arrayPrototype,
    arrayHooks,
    hooks,
  );
  const item = createObject<ScriptPropertyKey, unknown>(undefined);
  assert.equal(createDataProperty(mixed, "0", item, hooks), true);
  assert.equal(createDataProperty(mixed, "1", "ok", hooks), true);
  assert.equal(createDataProperty(mixed, "2", true, hooks), true);
  assert.equal(createDataProperty(mixed, "3", null, hooks), true);
  assert.equal(createDataProperty(mixed, "4", undefined, hooks), true);
  assert.equal(createDataProperty(mixed, "5", 7, hooks), true);
  assert.equal(packedAnyElement(errors, mixed, 0), item);
  assert.equal(packedAnyElement(errors, mixed, 1), "ok");
  assert.equal(packedAnyElement(errors, mixed, 2), true);
  assert.equal(packedAnyElement(errors, mixed, 3), null);
  const undefVal = packedAnyElement(errors, mixed, 4);
  assert.equal(absentElementValue(undefVal, errors), false);
  assert.equal(undefVal, undefined);
  assert.equal(packedAnyElement(errors, mixed, 5), 7);
  assert.equal(
    absentElementValue(packedAnyElement(errors, mixed, 6), errors),
    true,
  );

  const sparse = createArrayObject<ScriptPropertyKey, unknown>(
    0,
    errors.arrayPrototype,
    arrayHooks,
    hooks,
  );
  assert.equal(createDataProperty(sparse, "0", "a", hooks), true);
  assert.equal(createDataProperty(sparse, "2", "c", hooks), true);
  assert.equal(
    absentElementValue(packedAnyElement(errors, sparse, 1), errors),
    true,
  );

  assert.equal(
    absentElementValue(packedAnyElement(errors, item, 0), errors),
    true,
  );
  assert.equal(
    absentElementValue(packedAnyElement(errors, "abc", 0), errors),
    true,
  );
});
