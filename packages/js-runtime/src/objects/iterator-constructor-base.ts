import {
  createObject,
  createConstructorObject,
  getOwnProperty,
  createDataProperty,
  setProperty,
  type OrdinaryObject,
  type ObjectHooks,
} from "./operations.ts";
import { viewObjectValue } from "./values.ts";
import { constructorPrototype } from "./functions.ts";
import {
  builtinFunction,
  builtinProperty,
  builtinAccessor,
  builtinFunctionMetadata,
} from "./intrinsics.ts";
import { wellKnownSymbol, type ScriptPropertyKey } from "./symbols.ts";
import { createRuntimeError, type ErrorRealm } from "./errors.ts";

/** Abstract Iterator base constructor and prototype accessors, without helper methods. */
export function installIteratorConstructorBase(
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const prototype = realm.iteratorPrototype;
  const constructor: OrdinaryObject<ScriptPropertyKey, unknown> =
    createConstructorObject<ScriptPropertyKey, unknown>(
      realm.functionPrototype,
      (receiver, args): unknown => {
        throw createRuntimeError(realm, "type");
      },
      (args, target): unknown => {
        if (target === constructor) throw createRuntimeError(realm, "type");
        return createObject<ScriptPropertyKey, unknown>(
          constructorPrototype(target, "iterator", realm, hooks),
        );
      },
    );
  builtinFunctionMetadata(constructor, "Iterator", 0, hooks);
  builtinProperty(constructor, "prototype", prototype, false, false, hooks);
  builtinProperty(global, "Iterator", constructor, true, true, hooks);

  function inherited(
    key: ScriptPropertyKey,
    name: string,
    value: unknown,
  ): void {
    builtinAccessor(
      prototype,
      key,
      builtinFunction(
        realm.functionPrototype,
        "get " + name,
        0,
        (receiver, args): unknown => value,
        hooks,
      ),
      builtinFunction(
        realm.functionPrototype,
        "set " + name,
        1,
        (receiver, args): unknown => {
          const object = viewObjectValue(receiver, realm.objectPrototype);
          if (object === undefined || object === prototype)
            throw createRuntimeError(realm, "type");
          const accepted =
            getOwnProperty<ScriptPropertyKey, unknown>(object, key) ===
            undefined
              ? createDataProperty<ScriptPropertyKey, unknown>(
                  object,
                  key,
                  args[0],
                  hooks,
                )
              : setProperty<ScriptPropertyKey, unknown>(
                  object,
                  key,
                  args[0],
                  { object, value: receiver },
                  hooks,
                );
          if (!accepted) throw createRuntimeError(realm, "type");
          return undefined;
        },
        hooks,
      ),
      hooks,
    );
  }
  inherited("constructor", "constructor", constructor);
  inherited(
    wellKnownSymbol(realm.symbolRegistry, "toStringTag"),
    "[Symbol.toStringTag]",
    "Iterator",
  );
  return constructor;
}
