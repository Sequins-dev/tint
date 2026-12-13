import { installArrayFromAsync } from "./array-from-async.ts";
import {
  createArrayFactoryHelpers,
  installArraySyncFactories,
} from "./array-sync-factories.ts";
import type { ErrorRealm } from "./errors.ts";
import type { ObjectHooks, OrdinaryObject } from "./operations.ts";
import type { ScriptPropertyKey } from "./symbols.ts";

/** Constructor-generic factories share construction and property semantics;
 * iterable traversal retains its distinct IteratorClose boundary. */
export function installArrayFactories(
  constructor: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  const helpers = installArraySyncFactories(constructor, realm, hooks);
  installArrayFromAsync(constructor, realm, hooks, helpers);
}

export function installArrayFromAsyncFactory(
  constructor: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  installArrayFromAsync(
    constructor,
    realm,
    hooks,
    createArrayFactoryHelpers(realm, hooks),
  );
}
