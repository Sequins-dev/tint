import type { ProgramRealmCore } from "./program-realm-core.ts";
import { installArrayCoreIntrinsics } from "./array-core.ts";
import { installArrayFactories } from "./array-factories.ts";
import { installArrayPrototype } from "./array-prototype.ts";
import type { OrdinaryObject, ObjectHooks } from "./operations.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import type { ErrorRealm } from "./errors.ts";

/** Array constructor and identity operations. Prototype algorithms and iterator
 * intrinsics are installed separately as their runtime capabilities become available. */
export function installArrayIntrinsics(
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  const constructor = installArrayCoreIntrinsics(global, realm, hooks);
  installArrayPrototype(realm, hooks);
  installArrayFactories(constructor, realm, hooks);
}

export function installProgramArrayIntrinsics(core: ProgramRealmCore): void {
  if (core.realm.arrayConstructor !== undefined) return;
  installArrayIntrinsics(core.object, core.realm, core.hooks);
}
