import { installArraySorting } from "./array-sorting.ts";
import { installArrayCopying } from "./array-copying.ts";
import { installArrayComposition } from "./array-composition.ts";
import { installArrayPrototypeCoreMethods } from "./array-prototype-methods.ts";
import type { ObjectHooks } from "./operations.ts";
import type { ErrorRealm } from "./errors.ts";

/** Generic array algorithms use the same property capabilities as source access. */
export function installArrayPrototype(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  installArrayComposition(realm, hooks);
  installArrayCopying(realm, hooks);
  installArraySorting(realm, hooks);
  installArrayPrototypeCoreMethods(realm, hooks);
}
