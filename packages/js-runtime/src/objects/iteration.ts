import {
  callRegisterObjectValue,
  scriptBoolean,
  viewObjectValue,
  getObjectValueProperty,
  callObjectValue,
} from "./values.ts";
import {
  getIteratorFromMethod,
  iteratorStep,
  iteratorStepValue,
  iteratorClose,
  type IteratorRecord,
  type IteratorHooks,
  type IteratorStep,
} from "../iterators/index.ts";
import { arrayElementCount, readArrayElement } from "./array-elements.ts";
import {
  createDataProperty,
  defineOwnProperty,
  exoticSlots,
  getOwnProperty,
  getProperty,
  objectPrototype,
  propertyEpoch,
  type OrdinaryObject,
  type ObjectHooks,
} from "./operations.ts";
import { createArrayFromList } from "./array-like.ts";
import { createArrayIterator } from "./iterator-intrinsics.ts";
import { isCallableObject } from "./call.ts";
import { wellKnownSymbol, type ScriptPropertyKey } from "./symbols.ts";
import {
  createRuntimeError,
  rejectEngineAbort,
  rejectUnsupportedExecution,
  type ErrorRealm,
} from "./errors.ts";

export interface ScriptIterator {
  record: IteratorRecord<unknown>;
  readonly hooks: IteratorHooks<unknown>;
  packedArray: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  packedIndex: number;
  realm: ErrorRealm | undefined;
}
/** Validate a receiver before arguments, without observing its next property. */
export function getScriptIteratorUnstarted(
  value: unknown,
  realm: ErrorRealm,
  objectHooks: ObjectHooks<unknown>,
): ScriptIterator {
  const hooks = createScriptIteratorHooks(realm, objectHooks);
  if (!hooks.isObject(value))
    throw createRuntimeError(realm, "type", "Iterator must be an object");
  return {
    record: { iterator: value, nextMethod: undefined, done: false },
    hooks,
    packedArray: undefined,
    packedIndex: 0,
    realm: undefined,
  };
}
/** Capture a direct iterator without consulting its iterable method. */
export function getScriptIteratorDirect(
  value: unknown,
  realm: ErrorRealm,
  objectHooks: ObjectHooks<unknown>,
): ScriptIterator {
  const hooks = createScriptIteratorHooks(realm, objectHooks);
  if (!hooks.isObject(value))
    throw createRuntimeError(realm, "type", "Iterator must be an object");
  return {
    record: {
      iterator: value,
      nextMethod: hooks.get(value, "next"),
      done: false,
    },
    hooks,
    packedArray: undefined,
    packedIndex: 0,
    realm: undefined,
  };
}
/** Callback validation precedes GetIteratorDirect and closes on failure. */
export function getScriptCallbackIterator(
  value: unknown,
  callback: unknown,
  realm: ErrorRealm,
  objectHooks: ObjectHooks<unknown>,
): ScriptIterator {
  const pending = getScriptIteratorUnstarted(value, realm, objectHooks);
  const hooks = pending.hooks;
  if (!hooks.isCallable(callback)) {
    const error = createRuntimeError(
      realm,
      "type",
      "Callback is not a function",
    );
    closeScriptIterator(pending, true);
    throw error;
  }
  return {
    record: {
      iterator: value,
      nextMethod: hooks.get(value, "next"),
      done: false,
    },
    hooks,
    packedArray: undefined,
    packedIndex: 0,
    realm: undefined,
  };
}

export function createScriptIteratorHooks(
  realm: ErrorRealm,
  objectHooks: ObjectHooks<unknown>,
): IteratorHooks<unknown> {
  const cached = realm.scriptIteratorHooks;
  if (cached !== undefined && objectHooks === realm.objectHooks) {
    return cached;
  }
  const built: IteratorHooks<unknown> = {
    undefinedValue: undefined,
    get: (object, key): unknown => {
      const result = getObjectValueProperty(object, key, objectHooks, realm);
      if (result.error === "unsupported")
        return rejectUnsupportedExecution(realm);
      if (result.error !== "none")
        throw createRuntimeError(
          realm,
          "type",
          "Cannot read properties of " +
            (object === null ? "null" : "undefined") +
            " (reading '" +
            (typeof key === "string" ? key : "Symbol(...)") +
            "')",
        );
      return result.value;
    },
    call: (method, receiver, args): unknown => {
      if (args.length === 0)
        return callRegisterObjectValue(
          realm,
          0,
          method,
          receiver,
          undefined,
          undefined,
        );
      const result = callObjectValue(
        method,
        receiver,
        args,
        realm.objectPrototype,
      );
      if (result.error !== "none")
        throw createRuntimeError(realm, "type", "Value is not a function");
      return result.value;
    },
    isObject: (object): boolean =>
      viewObjectValue(object, realm.objectPrototype) !== undefined,
    isCallable: (method): boolean =>
      isCallableObject<ScriptPropertyKey, unknown>(
        viewObjectValue(method, realm.objectPrototype),
      ),
    isNullish: (item): boolean => item === null || item === undefined,
    truthy: (item): boolean => scriptBoolean(item, realm.objectPrototype),
    typeError: (): unknown =>
      createRuntimeError(realm, "type", "Value is not iterable"),
    checkError: (error): void => {
      rejectEngineAbort(realm, error);
    },
  };
  if (objectHooks === realm.objectHooks) {
    realm.scriptIteratorHooks = built;
  }
  return built;
}

function isCleanArrayIterator(realm: ErrorRealm): boolean {
  const arrayValues = realm.arrayValues;
  const arrayIteratorNext = realm.arrayIteratorNext;
  if (arrayValues === undefined || arrayIteratorNext === undefined)
    return false;
  const epoch = propertyEpoch.propertyEpochTick;
  if (realm.cleanArrayIteratorEpoch === epoch) return true;
  const arrProto = realm.arrayPrototype;
  const arrIterProto = realm.arrayIteratorPrototype;
  const iterProto = realm.iteratorPrototype;
  const objProto = realm.objectPrototype;
  if (
    objectPrototype<ScriptPropertyKey, unknown>(arrProto) !== objProto ||
    objectPrototype<ScriptPropertyKey, unknown>(arrIterProto) !== iterProto ||
    objectPrototype<ScriptPropertyKey, unknown>(iterProto) !== objProto
  ) {
    return false;
  }
  const iterKey = wellKnownSymbol(realm.symbolRegistry, "iterator");
  const iterDesc = getOwnProperty<ScriptPropertyKey, unknown>(
    arrProto,
    iterKey,
  );
  if (
    iterDesc === undefined ||
    iterDesc.accessor ||
    iterDesc.value !== arrayValues
  )
    return false;
  const nextDesc = getOwnProperty<ScriptPropertyKey, unknown>(
    arrIterProto,
    "next",
  );
  if (
    nextDesc === undefined ||
    nextDesc.accessor ||
    nextDesc.value !== arrayIteratorNext
  )
    return false;
  if (
    getOwnProperty<ScriptPropertyKey, unknown>(arrIterProto, "return") !==
      undefined ||
    getOwnProperty<ScriptPropertyKey, unknown>(iterProto, "return") !==
      undefined ||
    getOwnProperty<ScriptPropertyKey, unknown>(objProto, "return") !== undefined
  ) {
    return false;
  }
  realm.cleanArrayIteratorEpoch = epoch;
  return true;
}

export function materializePackedArrayIterator(iterator: ScriptIterator): void {
  const array = iterator.packedArray;
  const realm = iterator.realm;
  if (array === undefined || realm === undefined) return;
  const iterObj = createArrayIterator(array, "value", realm);
  const state = exoticSlots(iterObj).internalArrayIteratorData;
  if (state !== undefined) state.index = iterator.packedIndex ?? 0;
  iterator.record = {
    iterator: iterObj,
    nextMethod: iterator.hooks.get(iterObj, "next"),
    done: false,
  };
  iterator.packedArray = undefined;
}

export function getScriptIterator(
  value: unknown,
  realm: ErrorRealm,
  objectHooks: ObjectHooks<unknown>,
): ScriptIterator {
  const hooks = createScriptIteratorHooks(realm, objectHooks);
  const obj = viewObjectValue(value, realm.objectPrototype);
  if (
    obj !== undefined &&
    obj.internalArrayElements !== undefined &&
    objectPrototype<ScriptPropertyKey, unknown>(obj) === realm.arrayPrototype &&
    obj.internalRareSlots?.properties === undefined &&
    isCleanArrayIterator(realm)
  ) {
    return {
      record: { iterator: undefined, nextMethod: undefined, done: false },
      hooks,
      packedArray: obj,
      packedIndex: 0,
      realm,
    };
  }
  const method = getObjectValueProperty(
    value,
    wellKnownSymbol(realm.symbolRegistry, "iterator"),
    objectHooks,
    realm,
  );
  if (method.error === "unsupported") return rejectUnsupportedExecution(realm);
  if (method.error !== "none")
    throw createRuntimeError(
      realm,
      "type",
      (value === null ? "null" : "undefined") + " is not iterable",
    );
  return {
    record: getIteratorFromMethod<unknown>(value, method.value, hooks),
    hooks,
    packedArray: undefined,
    packedIndex: 0,
    realm: undefined,
  };
}
/** GetIteratorFlattenable accepts direct iterator objects as well as iterables. */
export function getScriptIteratorFlattenable(
  value: unknown,
  strings: "iterate" | "reject",
  realm: ErrorRealm,
  objectHooks: ObjectHooks<unknown>,
): ScriptIterator {
  const hooks = createScriptIteratorHooks(realm, objectHooks);
  if (
    !hooks.isObject(value) &&
    !(strings === "iterate" && typeof value === "string")
  )
    throw createRuntimeError(realm, "type", "Value is not iterable");
  const method = getObjectValueProperty(
    value,
    wellKnownSymbol(realm.symbolRegistry, "iterator"),
    objectHooks,
    realm,
  );
  if (method.error === "unsupported") return rejectUnsupportedExecution(realm);
  if (method.error !== "none")
    throw createRuntimeError(
      realm,
      "type",
      (value === null ? "null" : "undefined") + " is not iterable",
    );
  if (method.value !== undefined && method.value !== null)
    return {
      record: getIteratorFromMethod<unknown>(value, method.value, hooks),
      hooks,
      packedArray: undefined,
      packedIndex: 0,
      realm: undefined,
    };
  if (!hooks.isObject(value))
    throw createRuntimeError(realm, "type", "Iterator must be an object");
  return {
    record: {
      iterator: value,
      nextMethod: hooks.get(value, "next"),
      done: false,
    },
    hooks,
    packedArray: undefined,
    packedIndex: 0,
    realm: undefined,
  };
}
export function stepScriptIterator(
  iterator: ScriptIterator,
): IteratorStep<unknown> {
  if (iterator.record.done) return { done: true, value: undefined };
  const array = iterator.packedArray;
  if (array !== undefined) {
    const elements = array.internalArrayElements;
    const idx = iterator.packedIndex ?? 0;
    if (
      elements !== undefined &&
      elements.length ===
        arrayElementCount<ScriptPropertyKey, unknown>(elements)
    ) {
      if (idx >= elements.length) {
        iterator.record.done = true;
        iterator.packedArray = undefined;
        return { done: true, value: undefined };
      }
      iterator.packedIndex = idx + 1;
      return {
        done: false,
        value: readArrayElement<ScriptPropertyKey, unknown>(elements, idx),
      };
    }
    materializePackedArrayIterator(iterator);
  }
  return iteratorStepValue<unknown>(iterator.record, iterator.hooks);
}
export function skipScriptIterator(iterator: ScriptIterator): void {
  if (iterator.record.done) return;
  const array = iterator.packedArray;
  if (array !== undefined) {
    const elements = array.internalArrayElements;
    const idx = iterator.packedIndex ?? 0;
    if (
      elements !== undefined &&
      elements.length ===
        arrayElementCount<ScriptPropertyKey, unknown>(elements)
    ) {
      if (idx >= elements.length) {
        iterator.record.done = true;
        iterator.packedArray = undefined;
      } else {
        iterator.packedIndex = idx + 1;
      }
      return;
    }
    materializePackedArrayIterator(iterator);
  }
  iteratorStep<unknown>(iterator.record, iterator.hooks);
}
/** Consume the remaining values into a fresh array. The enclosing syntax owns
 * IteratorClose if creating a property completes abruptly. */
export function collectScriptIterator(
  iterator: ScriptIterator,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const result = createArrayFromList([], 0, realm.arrayPrototype, realm, hooks);
  let index = 0;
  while (true) {
    const step = stepScriptIterator(iterator);
    if (step.done) break;
    if (
      !createDataProperty<ScriptPropertyKey, unknown>(
        result,
        String(index),
        step.value,
        hooks,
      )
    )
      throw createRuntimeError(realm, "type");
    index++;
  }
  return result;
}
export function closeScriptIterator(
  iterator: ScriptIterator,
  throwing: boolean,
): void {
  if (iterator.record.done) return;
  iterator.record.done = true;
  if (iterator.packedArray !== undefined) {
    const realm = iterator.realm;
    if (realm !== undefined && isCleanArrayIterator(realm)) {
      iterator.packedArray = undefined;
      return;
    }
    materializePackedArrayIterator(iterator);
  }
  iteratorClose<unknown>(iterator.record, throwing, iterator.hooks);
}

export function appendScriptArraySpread(
  array: OrdinaryObject<ScriptPropertyKey, unknown>,
  start: number,
  iterable: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): number {
  const iterator = getScriptIterator(iterable, realm, hooks);
  let index = start;
  while (true) {
    const step = stepScriptIterator(iterator);
    if (step.done) break;
    if (
      !createDataProperty<ScriptPropertyKey, unknown>(
        array,
        String(index),
        step.value,
        hooks,
      )
    )
      throw createRuntimeError(realm, "type");
    index++;
  }
  return index;
}
export function finishScriptArray(
  array: OrdinaryObject<ScriptPropertyKey, unknown>,
  length: number,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  if (
    defineOwnProperty<ScriptPropertyKey, unknown>(
      array,
      "length",
      {
        fields: 1,
        value: length,
        writable: false,
        enumerable: false,
        configurable: false,
        get: undefined,
        set: undefined,
      },
      hooks,
    ) !== "accepted"
  )
    throw createRuntimeError(realm, "type");
}

/** Argument lists are internal native arrays, not observable Script arrays. */
export function appendScriptArguments(
  target: unknown[],
  iterable: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  const iterator = getScriptIterator(iterable, realm, hooks);
  while (true) {
    const step = stepScriptIterator(iterator);
    if (step.done) break;
    target.push(step.value);
  }
}
