import { createRuntimeError, type ErrorRealm } from "./errors.ts";
import { builtinFunction, builtinProperty } from "./intrinsics.ts";
import type { ObjectHooks, OrdinaryObject } from "./operations.ts";
import type { ScriptPropertyKey } from "./symbols.ts";

/** Explicit failure thrown if a closed-world pruned intrinsic stub is invoked. */
export function prunedIntrinsicError(realm: ErrorRealm, name: string): unknown {
  return createRuntimeError(realm, "type", "pruned intrinsic: " + name);
}

/** Install a single explicit failing stub for a pruned built-in method. */
export function installPrunedMethod(
  target: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: string,
  length: number,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  label: string = name,
): void {
  builtinProperty(
    target,
    name,
    builtinFunction(
      realm.functionPrototype,
      name,
      length,
      (): unknown => {
        throw prunedIntrinsicError(realm, label);
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
}

/** Install explicit failing stubs for a batch of pruned built-in methods. */
export function installPrunedMethods(
  target: OrdinaryObject<ScriptPropertyKey, unknown>,
  prefix: string,
  names: readonly string[],
  lengths: readonly number[],
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const length = lengths[i];
    if (name === undefined || length === undefined) continue;
    installPrunedMethod(
      target,
      name,
      length,
      realm,
      hooks,
      prefix === "" ? name : prefix + "." + name,
    );
  }
}
