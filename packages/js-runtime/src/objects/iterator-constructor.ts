import { installIteratorSearch } from "./iterator-search.ts";
import { installIteratorFrom } from "./iterator-from.ts";
import { installIteratorConsumers } from "./iterator-consumers.ts";
import { installIteratorHelpers } from "./iterator-helpers.ts";
import { installIteratorConstructorBase } from "./iterator-constructor-base.ts";
import type { OrdinaryObject, ObjectHooks } from "./operations.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import type { ErrorRealm } from "./errors.ts";

/** Abstract Iterator base; concrete iterators and subclasses share its prototype.
 * Prototype intrinsics such as [Symbol.iterator] and [Symbol.dispose] are
 * installed with the realm by installIteratorIntrinsics. */
export function installIteratorConstructor(
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  const constructor = installIteratorConstructorBase(global, realm, hooks);
  installIteratorFrom(constructor, realm, hooks);
  installIteratorConsumers(realm, hooks);
  installIteratorSearch(realm, hooks);
  installIteratorHelpers(realm, hooks, constructor);
}
