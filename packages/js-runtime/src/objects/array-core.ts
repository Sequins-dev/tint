import type { ProgramRealmCore } from "./program-realm-core.ts";
import { joinIndexedProperties } from "./join-indexed-properties.ts";
import { createArrayFromList, lengthOfArrayLike } from "./array-like.ts";
import { wellKnownSymbol, type ScriptPropertyKey } from "./symbols.ts";
import {
  createConstructorObject,
  createDataProperty,
  createObject,
  defineOwnProperty,
  getProperty,
  type OrdinaryObject,
  type ObjectHooks,
} from "./operations.ts";
import { createArrayObject } from "./arrays.ts";
import {
  builtinFunctionMetadata,
  builtinFunction,
  builtinProperty,
} from "./intrinsics.ts";
import { constructorPrototype } from "./functions.ts";
import { isCallableObject } from "./call.ts";
import { objectValueTag } from "./object-prototype.ts";
import { isArrayValue, viewObjectValue } from "./values.ts";
import { toObjectValue } from "./boxing.ts";
import { stringValue } from "./coercion.ts";
import {
  createRuntimeError,
  rejectUnsupportedExecution,
  type ErrorRealm,
} from "./errors.ts";

/** Core Array constructor, Symbol.species, Array.isArray, and fundamental
 * prototype properties (`toString`, `join`, `[Symbol.unscopables]`). */
export function installArrayCoreIntrinsics(
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  function build(
    args: readonly unknown[],
    prototype: OrdinaryObject<ScriptPropertyKey, unknown>,
  ): OrdinaryObject<ScriptPropertyKey, unknown> {
    const first = args[0];
    if (args.length === 1 && typeof first === "number")
      return createArrayObject<ScriptPropertyKey, unknown>(
        first,
        prototype,
        realm.arrayHooks,
        hooks,
      );
    return createArrayFromList(args, 0, prototype, realm, hooks);
  }
  const constructor: OrdinaryObject<ScriptPropertyKey, unknown> =
    createConstructorObject<ScriptPropertyKey, unknown>(
      realm.functionPrototype,
      (receiver, args): unknown => build(args, realm.arrayPrototype),
      (args, target): unknown =>
        build(
          args,
          target === constructor
            ? realm.arrayPrototype
            : constructorPrototype(target, "array", realm, hooks),
        ),
    );
  realm.arrayConstructor = constructor;
  const species = builtinFunction(
    realm.functionPrototype,
    "get [Symbol.species]",
    0,
    (receiver, args): unknown => receiver,
    hooks,
  );
  realm.arraySpeciesGetter = species;
  if (
    defineOwnProperty<ScriptPropertyKey, unknown>(
      constructor,
      wellKnownSymbol(realm.symbolRegistry, "species"),
      {
        fields: 52,
        value: undefined,
        writable: false,
        get: species,
        set: undefined,
        enumerable: false,
        configurable: true,
      },
      hooks,
    ) !== "accepted"
  )
    throw "ARRAY_SPECIES_INVARIANT";
  builtinFunctionMetadata(constructor, "Array", 1, hooks);
  builtinProperty(
    constructor,
    "prototype",
    realm.arrayPrototype,
    false,
    false,
    hooks,
  );
  builtinProperty(
    realm.arrayPrototype,
    "constructor",
    constructor,
    true,
    true,
    hooks,
  );
  const isArray = builtinFunction(
    realm.functionPrototype,
    "isArray",
    1,
    (receiver, args): unknown => isArrayValue(args[0], realm),
    hooks,
  );
  builtinProperty(constructor, "isArray", isArray, true, true, hooks);
  builtinProperty(global, "Array", constructor, true, true, hooks);
  realm.intrinsicFunctions.array = constructor;

  const unscopables = createObject<ScriptPropertyKey, unknown>(undefined);
  for (const name of [
    "at",
    "copyWithin",
    "entries",
    "fill",
    "find",
    "findIndex",
    "findLast",
    "findLastIndex",
    "flat",
    "flatMap",
    "includes",
    "keys",
    "toReversed",
    "toSorted",
    "toSpliced",
    "values",
  ]) {
    if (name === undefined) throw "ARRAY_UNSCOPABLES_INVARIANT";
    createDataProperty<ScriptPropertyKey, unknown>(
      unscopables,
      name,
      true,
      hooks,
    );
  }
  builtinProperty(
    realm.arrayPrototype,
    wellKnownSymbol(realm.symbolRegistry, "unscopables"),
    unscopables,
    false,
    true,
    hooks,
  );

  const toString = builtinFunction(
    realm.functionPrototype,
    "toString",
    0,
    (receiver, args): unknown => {
      const object = toObjectValue(receiver, realm, hooks);
      const method = getProperty<ScriptPropertyKey, unknown>(
        object,
        "join",
        object,
        hooks,
      );
      const callable = viewObjectValue(method, realm.objectPrototype);
      if (isCallableObject<ScriptPropertyKey, unknown>(callable))
        return hooks.call(method, object, []);
      return objectValueTag(object, realm, hooks);
    },
    hooks,
  );
  builtinProperty(
    realm.arrayPrototype,
    "toString",
    toString,
    true,
    true,
    hooks,
  );

  const join = builtinFunction(
    realm.functionPrototype,
    "join",
    1,
    (receiver, args): unknown => {
      const object = toObjectValue(receiver, realm, hooks);
      const length = lengthOfArrayLike(object, realm, hooks);
      let separator = ",";
      if (args[0] !== undefined) {
        const converted = stringValue(args[0], hooks, realm);
        if (converted.error === "unsupported")
          rejectUnsupportedExecution(realm);
        if (converted.error === "type") throw createRuntimeError(realm, "type");
        separator = converted.value;
      }
      return joinIndexedProperties(
        object,
        length,
        separator,
        undefined,
        [],
        realm,
        hooks,
      );
    },
    hooks,
  );
  builtinProperty(realm.arrayPrototype, "join", join, true, true, hooks);
  return constructor;
}

export function installProgramArrayCoreIntrinsics(
  core: ProgramRealmCore,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const existing = core.realm.arrayConstructor;
  if (existing !== undefined) return existing;
  return installArrayCoreIntrinsics(core.object, core.realm, core.hooks);
}
