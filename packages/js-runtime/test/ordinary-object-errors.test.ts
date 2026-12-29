import type {
  ObjectHooks,
  ObjectShapeContract,
  OrdinaryObject,
  ScriptPropertyKey,
} from "@tint/js-runtime/objects";
import { test } from "node:test";
import assert from "node:assert/strict";
import { primitiveContractBit } from "@tint/foundation/values/primitive-contract";
import { bindHostRecordViews } from "./ordinary-object-host-record-views.ts";
bindHostRecordViews();
const { objectPrototype } = await import("../src/objects/index.ts");
const objects = await import("../src/objects/index.ts");
const errors = await import("../src/objects/errors.ts");
const records = await import("../src/environments/records/index.ts");
const scopes = await import("../src/environments/global/index.ts");
const hooks: ObjectHooks<unknown> = {
  undefinedValue: undefined,
  sameValue: Object.is,
  call: () => {
    throw new Error("unexpected user call");
  },
};
test("runtime errors use realm-local prototypes and non-enumerable inherited names", () => {
  assert.equal(typeof objects.createErrorRealm, "function");
  const root = objects.createObject<ScriptPropertyKey, unknown>(undefined);
  const realm = objects.createErrorRealm(root, hooks);
  const other = objects.createErrorRealm(root, hooks);
  for (const [kind, name] of [
    ["type", "TypeError"],
    ["reference", "ReferenceError"],
    ["syntax", "SyntaxError"],
  ]) {
    const error = objects.createRuntimeError(realm, kind!);
    const second = objects.createRuntimeError(realm, kind!);
    assert.notEqual(error, second);
    assert.equal(objectPrototype(error), objectPrototype(second));
    assert.notEqual(
      objectPrototype(error),
      objectPrototype(objects.createRuntimeError(other, kind!)),
    );
    assert.equal(objects.getOwnProperty(error, "name"), undefined);
    assert.equal(objects.getProperty(error, "name", error, hooks), name);
    assert.equal(objects.getProperty(error, "message", error, hooks), "");
    const descriptor = objects.getOwnProperty(objectPrototype(error)!, "name")!;
    assert.equal(descriptor.writable, true);
    assert.equal(descriptor.configurable, true);
    assert.equal(descriptor.enumerable, false);
    const proto1 = objectPrototype(error);
    const proto2 = proto1 === undefined ? undefined : objectPrototype(proto1);
    assert.equal(
      proto2 === undefined ? undefined : objectPrototype(proto2),
      root,
    );
  }
});

test("unsupported execution throws an uncatchable engine abort and records its reason", () => {
  const realm = objects.createErrorRealm(
    objects.createObject<ScriptPropertyKey, unknown>(undefined),
    hooks,
  );
  assert.equal(typeof objects.rejectUnsupportedExecution, "function");
  let caught: unknown;
  try {
    objects.rejectUnsupportedExecution(realm, "missing host feature");
  } catch (error) {
    caught = error;
  }
  assert.equal(objects.isUnsupportedExecutionAbort(caught), true);
  assert.equal(objects.isEngineAbort(realm, caught), true);
  assert.equal(realm.unsupportedReason, "missing host feature");
  assert.throws(
    () => objects.rejectEngineAbort(realm, caught),
    (error) => error === caught,
  );
  assert.deepEqual(objects.finishScriptExecution(realm, "none", 42), {
    error: "unsupported",
    value: undefined,
  });
});

test("lowered result completion continues, rejects or throws exactly like inline checks", () => {
  const root = objects.createObject<ScriptPropertyKey, unknown>(undefined);
  const realm = objects.createErrorRealm(root, hooks);
  assert.equal(objects.throwIfRuntimeError(realm, "none"), undefined);
  assert.equal(realm.unsupported, false);
  for (const [kind, name] of [
    ["reference", "ReferenceError"],
    ["type", "TypeError"],
  ]) {
    let thrown: unknown;
    try {
      objects.throwIfRuntimeError(realm, kind!);
    } catch (error) {
      thrown = error;
    }
    const error = thrown as OrdinaryObject<ScriptPropertyKey, unknown>;
    assert.equal(
      objectPrototype(error),
      objectPrototype(objects.createRuntimeError(realm, kind!)),
    );
    assert.equal(objects.getProperty(error, "name", error, hooks), name);
    assert.equal(realm.unsupported, false);
  }
  // Unknown kinds remain engine invariants, never fabricated JavaScript errors.
  assert.throws(
    () => objects.throwIfRuntimeError(realm, "not-a-kind"),
    (error) => error === "UNKNOWN_RUNTIME_ERROR_KIND",
  );
  let payload: unknown = "unset";
  try {
    objects.throwIfRuntimeError(realm, "unsupported");
  } catch (error) {
    payload = error;
  }
  assert.equal(objects.isUnsupportedExecutionAbort(payload), true);
  assert.equal(objects.isEngineAbort(realm, payload), true);
  assert.equal(realm.unsupported, true);
  assert.deepEqual(objects.finishScriptExecution(realm, "none", 1), {
    error: "unsupported",
    value: undefined,
  });
});

test("Error intrinsics expose realm-local constructors and standard property attributes", () => {
  assert.equal(typeof objects.installErrorIntrinsics, "function");
  const root = objects.createObject<ScriptPropertyKey, unknown>(undefined);
  const realm = objects.createErrorRealm(root, hooks);
  const global = objects.createObject<ScriptPropertyKey, unknown>(root);
  objects.installErrorIntrinsics(global, realm, hooks);
  const errorConstructor = realm.constructors.get("error")!;
  for (const [kind, name] of [
    ["error", "Error"],
    ["type", "TypeError"],
    ["reference", "ReferenceError"],
    ["syntax", "SyntaxError"],
    ["range", "RangeError"],
    ["eval", "EvalError"],
    ["uri", "URIError"],
  ]) {
    const constructor = realm.constructors.get(kind!)!;
    assert.equal(
      objects.getProperty(global, name!, global, hooks),
      constructor,
    );
    assert.equal(
      objectPrototype(constructor),
      kind === "error" ? realm.functionPrototype : errorConstructor,
    );
    assert.equal(objects.getOwnProperty(constructor, "name")?.value, name);
    assert.equal(objects.getOwnProperty(constructor, "length")?.value, 1);
    const prototype = realm.prototypes.get(kind!)!;
    assert.equal(
      objects.getOwnProperty(constructor, "prototype")?.value,
      prototype,
    );
    assert.equal(
      objects.getOwnProperty(constructor, "prototype")?.writable,
      false,
    );
    assert.equal(
      objects.getOwnProperty(constructor, "prototype")?.configurable,
      false,
    );
    assert.equal(
      objects.getOwnProperty(prototype, "constructor")?.value,
      constructor,
    );
    assert.equal(objects.getOwnProperty(global, name!)?.enumerable, false);
    assert.equal(objects.getOwnProperty(global, name!)?.writable, true);
    assert.equal(
      objects.exoticSlots(objects.createRuntimeError(realm, kind!))
        .internalErrorData,
      true,
    );
    assert.equal(objects.exoticSlots(prototype).internalErrorData, false);
  }
});

test("each realm owns one non-extensible ThrowTypeError intrinsic", () => {
  const root = objects.createObject<ScriptPropertyKey, unknown>(undefined);
  const realm = objects.createErrorRealm(root, hooks);
  const other = objects.createErrorRealm(root, hooks);
  assert.ok(realm.throwTypeError);
  assert.notEqual(realm.throwTypeError, other.throwTypeError);
  assert.equal(objectPrototype(realm.throwTypeError), realm.functionPrototype);
  assert.equal((realm.throwTypeError.internalFlags & 1) !== 0, false);
  for (const [key, value] of [
    ["name", ""],
    ["length", 0],
  ] as const) {
    const descriptor = objects.getOwnProperty(realm.throwTypeError, key)!;
    assert.equal(descriptor.value, value);
    assert.equal(descriptor.writable, false);
    assert.equal(descriptor.enumerable, false);
    assert.equal(descriptor.configurable, false);
  }
  let first: unknown;
  let second: unknown;
  try {
    realm.throwTypeError.internalRareSlots!.internalCall!(undefined, []);
  } catch (error) {
    first = error;
  }
  try {
    realm.throwTypeError.internalRareSlots!.internalCall!(42, [1]);
  } catch (error) {
    second = error;
  }
  assert.ok(first);
  assert.notEqual(first, second);
  assert.equal(
    objectPrototype(first as OrdinaryObject<ScriptPropertyKey, unknown>),
    realm.prototypes.get("type"),
  );
  assert.equal(
    objects.exoticSlots(first as OrdinaryObject<ScriptPropertyKey, unknown>)
      .internalErrorData,
    true,
  );
});

test("Error.isError exposes a nonconstructible unary method", () => {
  const global = objects.createObject<ScriptPropertyKey, unknown>(undefined);
  const realm = objects.createErrorRealm(global, hooks);
  objects.installErrorIntrinsics(global, realm, hooks);
  const constructor = realm.constructors.get("error")!;
  const descriptor = objects.getOwnProperty(constructor, "isError");
  assert.ok(descriptor);
  assert.equal(descriptor.enumerable, false);
  assert.equal(descriptor.writable, true);
  assert.equal(descriptor.configurable, true);
  const method = descriptor.value as OrdinaryObject<ScriptPropertyKey, unknown>;
  assert.equal(objects.getOwnProperty(method, "length")?.value, 1);
  assert.equal(objects.getOwnProperty(method, "name")?.value, "isError");
  assert.equal(method.internalRareSlots?.internalConstruct, undefined);
});

test("SuppressedError owns a ternary constructor and non-enumerable failure values", () => {
  const global = objects.createObject<ScriptPropertyKey, unknown>(undefined),
    realm = objects.createErrorRealm(global, hooks);
  objects.installErrorIntrinsics(global, realm, hooks);
  const constructor = realm.constructors.get("suppressed");
  assert.ok(constructor);
  assert.equal(objects.getOwnProperty(constructor, "length")?.value, 3);
  assert.equal(
    objects.getOwnProperty(constructor, "name")?.value,
    "SuppressedError",
  );
  assert.equal(objectPrototype(constructor), realm.constructors.get("error"));
  assert.ok(constructor.internalRareSlots?.internalCall);
  const error = constructor.internalRareSlots?.internalCall(
    undefined,
    [19, 42],
  ) as OrdinaryObject<ScriptPropertyKey, unknown>;
  assert.equal(objectPrototype(error), realm.prototypes.get("suppressed"));
  assert.equal(objects.exoticSlots(error).internalErrorData, true);
  assert.equal(objects.getOwnProperty(error, "message"), undefined);
  assert.equal(objects.getOwnProperty(error, "cause"), undefined);
  for (const [key, value] of [
    ["error", 19],
    ["suppressed", 42],
  ] as const) {
    const descriptor = objects.getOwnProperty(error, key);
    assert.ok(descriptor);
    assert.equal(descriptor.value, value);
    assert.equal(descriptor.enumerable, false);
    assert.equal(descriptor.writable, true);
    assert.equal(descriptor.configurable, true);
  }
});

test("engine runtime errors populate V8-compatible diagnostic messages", () => {
  const global = objects.createObject<ScriptPropertyKey, unknown>(undefined);
  const realm = objects.createErrorRealm(global, hooks);
  objects.installErrorIntrinsics(global, realm, hooks);

  function captureMessage(fn: () => void): {
    name: unknown;
    message: unknown;
    stack: unknown;
  } {
    let caught: unknown;
    try {
      fn();
    } catch (error) {
      caught = error;
    }
    assert.ok(caught !== undefined, "expected error to be thrown");
    const err = caught as OrdinaryObject<ScriptPropertyKey, unknown>;
    return {
      name: objects.getProperty(err, "name", err, hooks),
      message: objects.getProperty(err, "message", err, hooks),
      stack: objects.exoticSlots(err).internalErrorStack,
    };
  }

  // Allocation-free default: omitting message defines no own message property.
  const bare = objects.createRuntimeError(realm, "type");
  assert.equal(objects.getOwnProperty(bare, "message"), undefined);

  // Explicit message sets own non-enumerable message and updates stack header.
  const explicit = objects.createRuntimeError(realm, "type", "custom reason");
  assert.equal(
    objects.getOwnProperty(explicit, "message")?.value,
    "custom reason",
  );
  assert.equal(objects.getOwnProperty(explicit, "message")?.enumerable, false);
  assert.match(
    String(objects.exoticSlots(explicit).internalErrorStack),
    /^TypeError: custom reason/,
  );

  // Unresolvable reference & TDZ & const assignment.
  const globalEnv = scopes.createGlobalEnvironment<ScriptPropertyKey, unknown>(
    global,
    global,
    global,
    (name) => name,
    hooks,
  );
  const rootScope = scopes.createGlobalScope(globalEnv);
  const blockRecord = records.createDeclarativeEnvironment<unknown>(undefined);
  records.createMutableBinding(blockRecord, "tdzValue", false);
  records.createImmutableBinding(blockRecord, "constValue", true);
  records.initializeBinding(blockRecord, "constValue", 1);
  const blockScope = scopes.createDeclarativeScope(rootScope, blockRecord);

  const missingRead = captureMessage(() =>
    scopes.getIdentifierValue(blockScope, "undeclaredVar", true, realm, false),
  );
  assert.equal(missingRead.name, "ReferenceError");
  assert.equal(missingRead.message, "undeclaredVar is not defined");

  const tdzRead = captureMessage(() =>
    scopes.getIdentifierValue(blockScope, "tdzValue", true, realm, false),
  );
  assert.equal(tdzRead.name, "ReferenceError");
  assert.equal(
    tdzRead.message,
    "Cannot access 'tdzValue' before initialization",
  );

  const constWrite = captureMessage(() =>
    scopes.putBindingReferenceOrThrow(
      scopes.resolveBinding(blockScope, "constValue", true),
      2,
      realm,
    ),
  );
  assert.equal(constWrite.name, "TypeError");
  assert.equal(constWrite.message, "Assignment to constant variable.");

  // Null / undefined property read & write.
  const readUndef = captureMessage(() =>
    objects.getObjectValuePropertyOrThrow(undefined, "p", hooks, realm),
  );
  assert.equal(readUndef.name, "TypeError");
  assert.equal(
    readUndef.message,
    "Cannot read properties of undefined (reading 'p')",
  );

  const readNull = captureMessage(() =>
    objects.getObjectValuePropertyOrThrow(null, "p", hooks, realm),
  );
  assert.equal(readNull.name, "TypeError");
  assert.equal(
    readNull.message,
    "Cannot read properties of null (reading 'p')",
  );

  const setUndef = captureMessage(() =>
    objects.setObjectValuePropertyOrThrow(
      undefined,
      "p",
      1,
      true,
      hooks,
      realm,
    ),
  );
  assert.equal(setUndef.name, "TypeError");
  assert.equal(
    setUndef.message,
    "Cannot set properties of undefined (setting 'p')",
  );

  // Read-only, getter-only, non-extensible writes and non-configurable delete.
  const frozen = objects.createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  objects.defineOwnProperty(
    frozen,
    "a",
    {
      fields: 51,
      value: 1,
      writable: false,
      enumerable: true,
      configurable: false,
      get: undefined,
      set: undefined,
    },
    hooks,
  );
  objects.preventExtensions(frozen);
  const roWrite = captureMessage(() =>
    objects.setObjectValuePropertyOrThrow(frozen, "a", 2, true, hooks, realm),
  );
  assert.equal(roWrite.name, "TypeError");
  assert.equal(
    roWrite.message,
    "Cannot assign to read only property 'a' of object '#<Object>'",
  );

  const nonExtWrite = captureMessage(() =>
    objects.setObjectValuePropertyOrThrow(frozen, "b", 2, true, hooks, realm),
  );
  assert.equal(nonExtWrite.name, "TypeError");
  assert.equal(
    nonExtWrite.message,
    "Cannot add property b, object is not extensible",
  );

  const nonConfigDel = captureMessage(() =>
    objects.deleteObjectValuePropertyOrThrow(
      frozen,
      "a",
      true,
      realm.objectPrototype,
      realm,
    ),
  );
  assert.equal(nonConfigDel.name, "TypeError");
  assert.equal(nonConfigDel.message, "Cannot delete property 'a' of #<Object>");

  const getterProto = objects.createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  const getterFn = objects.builtinFunction(
    realm.functionPrototype,
    "get g",
    0,
    () => 1,
    hooks,
  );
  objects.defineOwnProperty(
    getterProto,
    "g",
    {
      fields: 60,
      value: undefined,
      writable: false,
      enumerable: true,
      configurable: true,
      get: getterFn,
      set: undefined,
    },
    hooks,
  );
  const getterChild = objects.createObject<ScriptPropertyKey, unknown>(
    getterProto,
  );
  const getterWrite = captureMessage(() =>
    objects.setObjectValuePropertyOrThrow(
      getterChild,
      "g",
      2,
      true,
      hooks,
      realm,
    ),
  );
  assert.equal(getterWrite.name, "TypeError");
  assert.equal(
    getterWrite.message,
    "Cannot set property g of #<Object> which has only a getter",
  );

  // Non-callable & non-constructor.
  const notFn = captureMessage(() =>
    objects.callObjectValueOrThrow(
      undefined,
      undefined,
      [],
      realm.objectPrototype,
      realm,
    ),
  );
  assert.equal(notFn.name, "TypeError");
  assert.equal(notFn.message, "undefined is not a function");

  const notCtor = captureMessage(() =>
    objects.constructObjectValueOrThrow(realm, 42, [], realm.objectPrototype),
  );
  assert.equal(notCtor.name, "TypeError");
  assert.equal(notCtor.message, "42 is not a constructor");

  // Invalid array length.
  const badLen = captureMessage(() =>
    objects.createArrayObject(
      -1,
      realm.arrayPrototype,
      realm.arrayHooks,
      hooks,
    ),
  );
  assert.equal(badLen.name, "RangeError");
  assert.equal(badLen.message, "Invalid array length");

  // SuppressedError default text on disposal.
  const suppressed = errors.createSuppressedRuntimeError(
    realm,
    "e1",
    "e2",
    hooks,
  );
  assert.equal(
    objects.getProperty(suppressed, "message", suppressed, hooks),
    "An error was suppressed during disposal",
  );

  // `in` and `instanceof` operand errors.
  const inErr = captureMessage(() => {
    const res = objects.objectValueHasProperty("a", 123, hooks, realm);
    objects.throwIfRuntimeError(realm, res.error);
  });
  assert.equal(inErr.name, "TypeError");
  assert.equal(
    inErr.message,
    "Cannot use 'in' operator to search for 'a' in 123",
  );

  const instNonObj = captureMessage(() => {
    const res = objects.instanceOfValue(frozen, 123, hooks, realm);
    objects.throwIfRuntimeError(realm, res.error);
  });
  assert.equal(instNonObj.name, "TypeError");
  assert.equal(
    instNonObj.message,
    "Right-hand side of 'instanceof' is not an object",
  );

  const instNonCall = captureMessage(() => {
    const res = objects.instanceOfValue(frozen, frozen, hooks, realm);
    objects.throwIfRuntimeError(realm, res.error);
  });
  assert.equal(instNonCall.name, "TypeError");
  assert.equal(
    instNonCall.message,
    "Right-hand side of 'instanceof' is not callable",
  );

  // JSON.stringify BigInt and circular structure.
  const big = objects.createBigIntLiteral("1");
  const jsonBig = captureMessage(() =>
    objects.stringifyJSON(big, undefined, undefined, realm, hooks),
  );
  assert.equal(jsonBig.name, "TypeError");
  assert.equal(jsonBig.message, "Do not know how to serialize a BigInt");

  const cyclic = objects.createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  objects.createDataProperty(cyclic, "self", cyclic, hooks);
  const jsonCycle = captureMessage(() =>
    objects.stringifyJSON(cyclic, undefined, undefined, realm, hooks),
  );
  assert.equal(jsonCycle.name, "TypeError");
  assert.match(
    String(jsonCycle.message),
    /Converting circular structure to JSON/,
  );

  // Contract violation names the field and expected type.
  const contracted = objects.createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  objects.createDataProperty(contracted, "x", 1, hooks);
  const schema: ObjectShapeContract = {
    types: [
      { kind: "number" },
      {
        kind: "object",
        stringIndex: -1,
        readonlyIndex: false,
        fields: [{ name: "x", value: 0, required: true, readonly: false }],
      },
    ],
    root: 1,
  };
  objects.enrollObjectPropertyContract(contracted, schema, realm);
  const contractErr = captureMessage(() =>
    objects.setObjectValuePropertyOrThrow(
      contracted,
      "x",
      "bad",
      true,
      hooks,
      realm,
    ),
  );
  assert.equal(contractErr.name, "TypeError");
  assert.equal(
    contractErr.message,
    "Cannot assign string to 'x' (number) of contracted object",
  );

  // Register call helpers reject primitive and non-callable callees with messages.
  const callPrim = captureMessage(() =>
    objects.callRegisterObjectValue(realm, 1, 42, undefined, 1, undefined),
  );
  assert.equal(callPrim.name, "TypeError");
  assert.equal(callPrim.message, "42 is not a function");

  const callNull = captureMessage(() =>
    objects.callRegisterObjectValue(
      realm,
      0,
      null,
      undefined,
      undefined,
      undefined,
    ),
  );
  assert.equal(callNull.name, "TypeError");
  assert.equal(callNull.message, "null is not a function");

  const callWideObj = captureMessage(() =>
    objects.callWideRegisterObjectValue(
      realm,
      3,
      frozen,
      undefined,
      1,
      2,
      3,
      undefined,
      undefined,
      undefined,
    ),
  );
  assert.equal(callWideObj.name, "TypeError");
  assert.equal(callWideObj.message, "Value is not a function");

  const callWideUndef = captureMessage(() =>
    objects.callWideRegisterObjectValue(
      realm,
      3,
      undefined,
      undefined,
      1,
      2,
      3,
      undefined,
      undefined,
      undefined,
    ),
  );
  assert.equal(callWideUndef.name, "TypeError");
  assert.equal(callWideUndef.message, "undefined is not a function");

  // Primitive contract violations name the actual value type and allowed types.
  const primNumErr = captureMessage(() =>
    objects.checkPrimitiveContract(
      realm,
      "bad",
      primitiveContractBit("number"),
    ),
  );
  assert.equal(primNumErr.name, "TypeError");
  assert.equal(primNumErr.message, "Cannot assign string to contracted number");

  const primUnionErr = captureMessage(() =>
    objects.checkPrimitiveContract(
      realm,
      true,
      primitiveContractBit("number") | primitiveContractBit("null"),
    ),
  );
  assert.equal(primUnionErr.name, "TypeError");
  assert.equal(
    primUnionErr.message,
    "Cannot assign boolean to contracted number | null",
  );

  const tailPrim = objects.requestSourceTailCall(
    42,
    undefined,
    [1],
    realm.objectPrototype,
    realm,
  );
  assert.equal(tailPrim.error, "type");
  const tailPrimErr = captureMessage(() =>
    objects.throwIfRuntimeError(realm, tailPrim.error),
  );
  assert.equal(tailPrimErr.name, "TypeError");
  assert.equal(tailPrimErr.message, "42 is not a function");

  const tailObj = objects.requestSourceTailCall(
    frozen,
    undefined,
    [],
    realm.objectPrototype,
    realm,
  );
  assert.equal(tailObj.error, "type");
  const tailObjErr = captureMessage(() =>
    objects.throwIfRuntimeError(realm, tailObj.error),
  );
  assert.equal(tailObjErr.name, "TypeError");
  assert.equal(tailObjErr.message, "Value is not a function");

  // Direct property read helpers on null / undefined.
  const directReadNull = captureMessage(() =>
    objects.readObjectValueProperty(null, "k", hooks, realm),
  );
  assert.equal(directReadNull.name, "TypeError");
  assert.equal(
    directReadNull.message,
    "Cannot read properties of null (reading 'k')",
  );

  const dynReadUndef = captureMessage(() =>
    objects.readDynamicObjectProperty(undefined, 0, hooks, realm),
  );
  assert.equal(dynReadUndef.name, "TypeError");
  assert.equal(
    dynReadUndef.message,
    "Cannot read properties of undefined (reading '0')",
  );
});
