import { exoticSlots, getProperty, type ObjectHooks } from "./operations.ts";
import { scriptBoolean, viewObjectValue } from "./values.ts";
import { wellKnownSymbol, type ScriptPropertyKey } from "./symbols.ts";
import type { ErrorRealm } from "./errors.ts";

/** ECMAScript IsRegExp abstract operation (without pulling in the RegExp parser). */
export function isRegExpValue(
  value: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): boolean {
  const object = viewObjectValue(value, realm.objectPrototype);
  if (object === undefined) return false;
  const matcher = getProperty<ScriptPropertyKey, unknown>(
    object,
    wellKnownSymbol(realm.symbolRegistry, "match"),
    value,
    hooks,
  );
  return matcher === undefined
    ? exoticSlots(object).internalRegExpData !== undefined
    : scriptBoolean(matcher, realm.objectPrototype);
}
