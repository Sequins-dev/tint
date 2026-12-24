import { arrayElementCount, readArrayElement } from "./array-elements.ts";
import { arrayLikeValues, createArrayFromList } from "./array-like.ts";
import { callObject, constructObject, isCallableObject } from "./call.ts";
import { propertyKeyValue } from "./coercion.ts";
import {
  toPropertyDescriptor,
  fromPropertyDescriptor,
  type DescriptorKeys,
} from "./descriptors.ts";
import {
  createRuntimeError,
  rejectUnsupportedExecution,
  type ErrorRealm,
} from "./errors.ts";
import {
  builtinFunction,
  builtinProperty,
  builtinRegisterFunction,
} from "./intrinsics.ts";
import {
  createObject,
  getProperty,
  setProperty,
  hasProperty,
  deleteProperty,
  getOwnProperty,
  defineOwnProperty,
  getPrototype,
  setPrototype,
  isExtensible,
  preventExtensions,
  ownKeys,
  type OrdinaryObject,
  type ObjectHooks,
  type ObjectCall,
} from "./operations.ts";
import {
  wellKnownSymbol,
  scriptPropertyKeyOrder,
  type ScriptPropertyKey,
} from "./symbols.ts";
import {
  callRegisterObjectValue,
  callWideRegisterObjectValue,
  scriptBoolean,
  viewObjectValue,
} from "./values.ts";

/** Reflect exposes internal-method results without Object's primitive boxing or
 * its conversion of false mutation results to exceptions. */
export function installReflectIntrinsics(
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  const reflect = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  const keys: DescriptorKeys<ScriptPropertyKey> = {
    value: "value",
    writable: "writable",
    get: "get",
    set: "set",
    enumerable: "enumerable",
    configurable: "configurable",
  };
  function object(value: unknown): OrdinaryObject<ScriptPropertyKey, unknown> {
    const result = viewObjectValue(value, realm.objectPrototype);
    if (result === undefined) throw createRuntimeError(realm, "type");
    return result;
  }
  function key(value: unknown): ScriptPropertyKey {
    const result = propertyKeyValue(value, hooks, realm);
    if (result.error === "unsupported") rejectUnsupportedExecution(realm);
    if (result.error !== "none") throw createRuntimeError(realm, "type");
    return result.value;
  }
  function install(
    name: string,
    length: number,
    call: ObjectCall<unknown>,
  ): void {
    builtinProperty(
      reflect,
      name,
      builtinFunction(realm.functionPrototype, name, length, call, hooks),
      true,
      true,
      hooks,
    );
  }
  const reflectGet = builtinRegisterFunction(
    realm.functionPrototype,
    realm,
    "get",
    2,
    (_receiver, args): unknown => {
      const target = object(args[0]),
        property = key(args[1]);
      return getProperty<ScriptPropertyKey, unknown>(
        target,
        property,
        args.length > 2 ? args[2] : args[0],
        hooks,
      );
    },
    (_callee, _receiver, _newTarget, _count, first, second): unknown =>
      getProperty<ScriptPropertyKey, unknown>(
        object(first),
        key(second),
        first,
        hooks,
      ),
    hooks,
    (_callee, _receiver, _newTarget, _count, first, second, third): unknown =>
      getProperty<ScriptPropertyKey, unknown>(
        object(first),
        key(second),
        third,
        hooks,
      ),
  );
  builtinProperty(reflect, "get", reflectGet, true, true, hooks);
  install("set", 3, (receiver, args): unknown => {
    const target = object(args[0]),
      property = key(args[1]);
    const value = args.length > 3 ? args[3] : args[0];
    return setProperty<ScriptPropertyKey, unknown>(
      target,
      property,
      args[2],
      { object: viewObjectValue(value, realm.objectPrototype), value },
      hooks,
    );
  });
  builtinProperty(
    reflect,
    "has",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "has",
      2,
      (_receiver, args): unknown => {
        const target = object(args[0]);
        return hasProperty<ScriptPropertyKey, unknown>(target, key(args[1]));
      },
      (_callee, _receiver, _newTarget, _count, first, second): unknown =>
        hasProperty<ScriptPropertyKey, unknown>(object(first), key(second)),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  install("deleteProperty", 2, (receiver, args): unknown => {
    const target = object(args[0]);
    return deleteProperty<ScriptPropertyKey, unknown>(target, key(args[1]));
  });
  install("getOwnPropertyDescriptor", 2, (receiver, args): unknown => {
    const target = object(args[0]),
      property = key(args[1]);
    return fromPropertyDescriptor<ScriptPropertyKey, unknown>(
      getOwnProperty<ScriptPropertyKey, unknown>(target, property),
      realm.objectPrototype,
      keys,
      hooks,
      (value): unknown => value,
    );
  });
  install("defineProperty", 3, (receiver, args): unknown => {
    const target = object(args[0]),
      property = key(args[1]);
    const source = object(args[2]);
    const descriptor = toPropertyDescriptor<ScriptPropertyKey, unknown>(
      source,
      args[2],
      keys,
      hooks,
      (value): boolean => scriptBoolean(value, realm.objectPrototype),
      (value): boolean =>
        isCallableObject<ScriptPropertyKey, unknown>(
          viewObjectValue(value, realm.objectPrototype),
        ),
    );
    if (descriptor.error !== "none") throw createRuntimeError(realm, "type");
    return (
      defineOwnProperty<ScriptPropertyKey, unknown>(
        target,
        property,
        descriptor.update,
        hooks,
      ) === "accepted"
    );
  });
  install("ownKeys", 1, (receiver, args): unknown => {
    const target = object(args[0]),
      values: unknown[] = [];
    for (const key of ownKeys<ScriptPropertyKey, unknown>(
      target,
      scriptPropertyKeyOrder,
    ))
      values.push(key);
    return createArrayFromList(values, 0, realm.arrayPrototype, realm, hooks);
  });
  install("getPrototypeOf", 1, (receiver, args): unknown => {
    const prototype = getPrototype<ScriptPropertyKey, unknown>(object(args[0]));
    return prototype === undefined ? null : prototype;
  });
  install("setPrototypeOf", 2, (receiver, args): unknown => {
    const target = object(args[0]);
    const prototype = args[1] === null ? undefined : object(args[1]);
    return setPrototype<ScriptPropertyKey, unknown>(target, prototype);
  });
  install("isExtensible", 1, (receiver, args): unknown =>
    isExtensible<ScriptPropertyKey, unknown>(object(args[0])),
  );
  install("preventExtensions", 1, (receiver, args): unknown =>
    preventExtensions<ScriptPropertyKey, unknown>(object(args[0])),
  );
  const reflectApply = builtinRegisterFunction(
    realm.functionPrototype,
    realm,
    "apply",
    3,
    (_receiver, args): unknown => {
      const target = object(args[0]);
      if (target.internalRareSlots?.internalCall === undefined)
        throw createRuntimeError(realm, "type");
      const list = arrayLikeValues(args[2], realm, hooks);
      const result = callObject<ScriptPropertyKey, unknown>(
        target,
        args[1],
        list,
        undefined,
      );
      if (result.error !== "none") throw createRuntimeError(realm, "type");
      return result.value;
    },
    (_callee, _receiver, _newTarget, _count, first, _second): unknown => {
      const target = object(first);
      if (target.internalRareSlots?.internalCall === undefined)
        throw createRuntimeError(realm, "type");
      throw createRuntimeError(realm, "type");
    },
    hooks,
    (_callee, _receiver, _newTarget, _count, first, second, third): unknown => {
      const target = object(first);
      if (target.internalRareSlots?.internalCall === undefined)
        throw createRuntimeError(realm, "type");
      const listObj = viewObjectValue(third, realm.objectPrototype);
      const elements =
        listObj === undefined ? undefined : listObj.internalArrayElements;
      if (elements !== undefined) {
        const len = elements.length;
        if (len === arrayElementCount<ScriptPropertyKey, unknown>(elements)) {
          if (len === 0)
            return callRegisterObjectValue(
              realm,
              0,
              target,
              second,
              undefined,
              undefined,
            );
          if (len === 1)
            return callRegisterObjectValue(
              realm,
              1,
              target,
              second,
              readArrayElement<ScriptPropertyKey, unknown>(elements, 0),
              undefined,
            );
          if (len === 2)
            return callRegisterObjectValue(
              realm,
              2,
              target,
              second,
              readArrayElement<ScriptPropertyKey, unknown>(elements, 0),
              readArrayElement<ScriptPropertyKey, unknown>(elements, 1),
            );
          if (len === 3)
            return callWideRegisterObjectValue(
              realm,
              3,
              target,
              second,
              readArrayElement<ScriptPropertyKey, unknown>(elements, 0),
              readArrayElement<ScriptPropertyKey, unknown>(elements, 1),
              readArrayElement<ScriptPropertyKey, unknown>(elements, 2),
              undefined,
              undefined,
              undefined,
            );
        }
      }
      const list = arrayLikeValues(third, realm, hooks);
      const result = callObject<ScriptPropertyKey, unknown>(
        target,
        second,
        list,
        undefined,
      );
      if (result.error !== "none") throw createRuntimeError(realm, "type");
      return result.value;
    },
  );
  builtinProperty(reflect, "apply", reflectApply, true, true, hooks);
  install("construct", 2, (receiver, args): unknown => {
    const target = object(args[0]);
    if (target.internalRareSlots?.internalConstruct === undefined)
      throw createRuntimeError(realm, "type");
    const newTarget = args.length > 2 ? args[2] : args[0],
      newObject = object(newTarget);
    if (newObject.internalRareSlots?.internalConstruct === undefined)
      throw createRuntimeError(realm, "type");
    const list = arrayLikeValues(args[1], realm, hooks);
    const result = constructObject<ScriptPropertyKey, unknown>(
      target,
      list,
      { object: newObject, value: newTarget },
      undefined,
    );
    if (result.error !== "none") throw createRuntimeError(realm, "type");
    return result.value;
  });
  builtinProperty(
    reflect,
    wellKnownSymbol(realm.symbolRegistry, "toStringTag"),
    "Reflect",
    false,
    true,
    hooks,
  );
  builtinProperty(global, "Reflect", reflect, true, true, hooks);
}
