import {
  builtinFunction,
  builtinProperty,
  createObject,
  exoticSlots,
  hasPrototype,
  objectFlagExtensible,
  programRealmCore,
  viewObjectValue,
  wellKnownSymbol,
  type ObjectCall,
  type OrdinaryObject,
  type ScriptPropertyKey,
} from "@tint/js-runtime/objects";

type RealmObject = OrdinaryObject<ScriptPropertyKey, unknown>;

function predicate(
  name: string,
  test: (object: RealmObject) => boolean,
): RealmObject {
  const core = programRealmCore();
  const body: ObjectCall<unknown> = (_receiver, args): unknown => {
    const object = viewObjectValue(args[0], core.object);
    return object !== undefined && test(object);
  };
  return builtinFunction(
    core.realm.functionPrototype,
    name,
    1,
    body,
    core.hooks,
  );
}

function typedArrayPredicate(name: string, kind: string): RealmObject {
  return predicate(name, (object): boolean => {
    const data = exoticSlots(object).internalTypedArrayData;
    return data !== undefined && data.kind === kind;
  });
}

function primitiveBoxPredicate(name: string, kind: string): RealmObject {
  return predicate(name, (object): boolean => {
    const data = exoticSlots(object).internalPrimitiveData;
    return data !== undefined && data.kind === kind;
  });
}

function weakCollectionPredicate(name: string, kind: string): RealmObject {
  return predicate(name, (object): boolean => {
    const data = exoticSlots(object).internalWeakData;
    return data !== undefined && data.kind === kind;
  });
}

export const isAnyArrayBuffer: unknown = predicate(
  "isAnyArrayBuffer",
  (object): boolean => {
    const slots = exoticSlots(object);
    return (
      slots.internalArrayBufferData !== undefined ||
      slots.internalSharedArrayBufferData !== undefined
    );
  },
);

export const isArgumentsObject: unknown = predicate(
  "isArgumentsObject",
  (object): boolean => {
    const rare = object.internalRareSlots;
    return rare !== undefined && rare.internalArgumentsData;
  },
);

export const isArrayBuffer: unknown = predicate(
  "isArrayBuffer",
  (object): boolean =>
    exoticSlots(object).internalArrayBufferData !== undefined,
);

export const isArrayBufferView: unknown = predicate(
  "isArrayBufferView",
  (object): boolean => exoticSlots(object).internalArrayBufferView,
);

export const isAsyncFunction: unknown = predicate(
  "isAsyncFunction",
  (object): boolean => {
    const rare = object.internalRareSlots;
    if (rare === undefined || rare.internalCall === undefined) return false;
    if (exoticSlots(object).internalProxyData !== undefined) return false;
    const realm = programRealmCore().realm;
    return (
      hasPrototype<ScriptPropertyKey, unknown>(
        object,
        realm.asyncFunctionPrototype,
      ) ||
      hasPrototype<ScriptPropertyKey, unknown>(
        object,
        realm.asyncGeneratorFunctionPrototype,
      )
    );
  },
);

export const isBigInt64Array: unknown = typedArrayPredicate(
  "isBigInt64Array",
  "BigInt64",
);
export const isBigIntObject: unknown = primitiveBoxPredicate(
  "isBigIntObject",
  "bigint",
);
export const isBigUint64Array: unknown = typedArrayPredicate(
  "isBigUint64Array",
  "BigUint64",
);
export const isBooleanObject: unknown = primitiveBoxPredicate(
  "isBooleanObject",
  "boolean",
);

export const isBoxedPrimitive: unknown = predicate(
  "isBoxedPrimitive",
  (object): boolean => exoticSlots(object).internalPrimitiveData !== undefined,
);

export const isDataView: unknown = predicate(
  "isDataView",
  (object): boolean => exoticSlots(object).internalDataViewData !== undefined,
);

export const isDate: unknown = predicate(
  "isDate",
  (object): boolean => exoticSlots(object).internalDateValue !== undefined,
);

export const isFloat16Array: unknown = typedArrayPredicate(
  "isFloat16Array",
  "Float16",
);
export const isFloat32Array: unknown = typedArrayPredicate(
  "isFloat32Array",
  "Float32",
);
export const isFloat64Array: unknown = typedArrayPredicate(
  "isFloat64Array",
  "Float64",
);

export const isGeneratorFunction: unknown = predicate(
  "isGeneratorFunction",
  (object): boolean => {
    const rare = object.internalRareSlots;
    if (rare === undefined || rare.internalCall === undefined) return false;
    if (exoticSlots(object).internalProxyData !== undefined) return false;
    const realm = programRealmCore().realm;
    return (
      hasPrototype<ScriptPropertyKey, unknown>(
        object,
        realm.generatorFunctionPrototype,
      ) ||
      hasPrototype<ScriptPropertyKey, unknown>(
        object,
        realm.asyncGeneratorFunctionPrototype,
      )
    );
  },
);

export const isGeneratorObject: unknown = predicate(
  "isGeneratorObject",
  (object): boolean => {
    const slots = exoticSlots(object);
    return (
      slots.internalGeneratorData !== undefined ||
      slots.internalAsyncGeneratorData !== undefined
    );
  },
);

export const isInt8Array: unknown = typedArrayPredicate("isInt8Array", "Int8");
export const isInt16Array: unknown = typedArrayPredicate(
  "isInt16Array",
  "Int16",
);
export const isInt32Array: unknown = typedArrayPredicate(
  "isInt32Array",
  "Int32",
);

export const isMap: unknown = predicate(
  "isMap",
  (object): boolean => exoticSlots(object).internalMapData !== undefined,
);

export const isMapIterator: unknown = predicate(
  "isMapIterator",
  (object): boolean =>
    exoticSlots(object).internalMapIteratorData !== undefined,
);

export const isModuleNamespaceObject: unknown = predicate(
  "isModuleNamespaceObject",
  (object): boolean => {
    if (
      object.prototype !== undefined ||
      object.internalMethods === undefined ||
      object.internalArrayElements !== undefined ||
      (object.internalFlags & objectFlagExtensible) !== 0
    )
      return false;
    if (exoticSlots(object).internalProxyData !== undefined) return false;
    const properties = object.internalRareSlots?.properties;
    if (properties === undefined) return false;
    const tagKey = wellKnownSymbol(
      programRealmCore().realm.symbolRegistry,
      "toStringTag",
    );
    const descriptor = properties.get(tagKey);
    if (
      descriptor === undefined ||
      descriptor.accessor ||
      descriptor.writable ||
      descriptor.configurable
    )
      return false;
    return (
      descriptor.value === "Module" || descriptor.value === "Deferred Module"
    );
  },
);

export const isNativeError: unknown = predicate(
  "isNativeError",
  (object): boolean => exoticSlots(object).internalErrorData,
);

export const isNumberObject: unknown = primitiveBoxPredicate(
  "isNumberObject",
  "number",
);

export const isPromise: unknown = predicate(
  "isPromise",
  (object): boolean => exoticSlots(object).internalPromiseData !== undefined,
);

export const isProxy: unknown = predicate(
  "isProxy",
  (object): boolean => exoticSlots(object).internalProxyData !== undefined,
);

export const isRegExp: unknown = predicate(
  "isRegExp",
  (object): boolean => exoticSlots(object).internalRegExpData !== undefined,
);

export const isSet: unknown = predicate(
  "isSet",
  (object): boolean => exoticSlots(object).internalSetData !== undefined,
);

export const isSetIterator: unknown = predicate(
  "isSetIterator",
  (object): boolean =>
    exoticSlots(object).internalSetIteratorData !== undefined,
);

export const isSharedArrayBuffer: unknown = predicate(
  "isSharedArrayBuffer",
  (object): boolean =>
    exoticSlots(object).internalSharedArrayBufferData !== undefined,
);

export const isStringObject: unknown = primitiveBoxPredicate(
  "isStringObject",
  "string",
);

export const isSymbolObject: unknown = primitiveBoxPredicate(
  "isSymbolObject",
  "symbol",
);

export const isTypedArray: unknown = predicate(
  "isTypedArray",
  (object): boolean => exoticSlots(object).internalTypedArrayData !== undefined,
);

export const isUint8Array: unknown = typedArrayPredicate(
  "isUint8Array",
  "Uint8",
);
export const isUint8ClampedArray: unknown = typedArrayPredicate(
  "isUint8ClampedArray",
  "Uint8Clamped",
);
export const isUint16Array: unknown = typedArrayPredicate(
  "isUint16Array",
  "Uint16",
);
export const isUint32Array: unknown = typedArrayPredicate(
  "isUint32Array",
  "Uint32",
);

export const isWeakMap: unknown = weakCollectionPredicate("isWeakMap", "map");
export const isWeakSet: unknown = weakCollectionPredicate("isWeakSet", "set");

const core = programRealmCore();
const typesModule = createObject<ScriptPropertyKey, unknown>(
  core.realm.objectPrototype,
);
const hooks = core.hooks;
function publish(name: string, value: unknown): void {
  builtinProperty(typesModule, name, value, true, true, hooks);
}
publish("isAnyArrayBuffer", isAnyArrayBuffer);
publish("isArgumentsObject", isArgumentsObject);
publish("isArrayBuffer", isArrayBuffer);
publish("isArrayBufferView", isArrayBufferView);
publish("isAsyncFunction", isAsyncFunction);
publish("isBigInt64Array", isBigInt64Array);
publish("isBigIntObject", isBigIntObject);
publish("isBigUint64Array", isBigUint64Array);
publish("isBooleanObject", isBooleanObject);
publish("isBoxedPrimitive", isBoxedPrimitive);
publish("isDataView", isDataView);
publish("isDate", isDate);
publish("isFloat16Array", isFloat16Array);
publish("isFloat32Array", isFloat32Array);
publish("isFloat64Array", isFloat64Array);
publish("isGeneratorFunction", isGeneratorFunction);
publish("isGeneratorObject", isGeneratorObject);
publish("isInt8Array", isInt8Array);
publish("isInt16Array", isInt16Array);
publish("isInt32Array", isInt32Array);
publish("isMap", isMap);
publish("isMapIterator", isMapIterator);
publish("isModuleNamespaceObject", isModuleNamespaceObject);
publish("isNativeError", isNativeError);
publish("isNumberObject", isNumberObject);
publish("isPromise", isPromise);
publish("isProxy", isProxy);
publish("isRegExp", isRegExp);
publish("isSet", isSet);
publish("isSetIterator", isSetIterator);
publish("isSharedArrayBuffer", isSharedArrayBuffer);
publish("isStringObject", isStringObject);
publish("isSymbolObject", isSymbolObject);
publish("isTypedArray", isTypedArray);
publish("isUint8Array", isUint8Array);
publish("isUint8ClampedArray", isUint8ClampedArray);
publish("isUint16Array", isUint16Array);
publish("isUint32Array", isUint32Array);
publish("isWeakMap", isWeakMap);
publish("isWeakSet", isWeakSet);

const typesDefault: unknown = typesModule;
export { typesDefault as default };
