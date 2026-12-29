import {
  findBinding,
  hasBinding,
  getBindingValue,
  setMutableBinding,
  deleteBinding,
  setPendingErrorMessage,
  type DeclarativeEnvironment,
  type BindingResult,
  type BindingError,
} from "../records/index.ts";
import {
  setProperty,
  isOrdinaryPrototypeChain,
  findOrdinaryProperty,
  ordinaryGetOwnProperty,
  getObjectValuePropertyOrThrow,
  warmGlobalChain,
  writePropertyCell,
  viewObjectValue,
  useDictionaryProperties,
  propertyEpoch,
  globalConstantEpoch,
  objectFlagDictionary,
  objectFlagGlobalStructure,
  objectFlagUsedAsPrototype,
  throwIfRuntimeError,
  type ErrorRealm,
  type GlobalChainCache,
  type GlobalConstantEpoch,
  type PropertyEpoch,
  type ScriptPropertyKey,
} from "../../objects/index.ts";
import type { Descriptor } from "../../descriptors/index.ts";
import {
  hasGlobalBinding,
  getGlobalBinding,
  setGlobalBinding,
  deleteGlobalBinding,
  type GlobalEnvironment,
} from "./record.ts";

import {
  hasObjectBinding,
  getObjectBinding,
  setObjectBinding,
  deleteObjectBinding,
  type ObjectEnvironment,
} from "./object.ts";

/** A chain of declarative and object scopes ending in one global environment. */
export interface EnvironmentScope<Key, Value> {
  readonly global: GlobalEnvironment<Key, Value>;
  readonly object: ObjectEnvironment<Key, Value> | undefined;
  readonly declarative: DeclarativeEnvironment<Value> | undefined;
  readonly outer: EnvironmentScope<Key, Value> | undefined;
}
/** Resolution precedes RHS evaluation. Keep this record rather than resolving
 * the name again after user code has run. Undefined scope means unresolvable. */
export interface BindingReference<Key, Value> {
  readonly global: GlobalEnvironment<Key, Value>;
  readonly scope: EnvironmentScope<Key, Value> | undefined;
  readonly name: string;
  readonly strict: boolean;
  readonly cache: GlobalIdentifierCache<Key, Value> | undefined;
}
/** Per-site inline cache for an identifier the binder left to the global
 * record. It holds the global object's own data property cell for the name,
 * and stays valid while the global object's own property layout and the set
 * of global lexical bindings are unchanged (see internalPropertyEpoch and
 * lexicalEpoch). Enclosing declarative and with scopes are still consulted
 * first; the cache replaces only the final global-object step. */
export interface GlobalIdentifierCache<Key, Value> {
  global: GlobalEnvironment<Key, Value> | undefined;
  lexicalEpoch: number;
  objectEpoch: number;
  /** Shared global/prototype structure epoch box; initialized at creation so
   * direct top-level global probes validate coldness, lexical shadowing, and
   * global-object structural changes with one 64-bit comparison. */
  readonly epochRef: PropertyEpoch;
  /** `propertyEpoch.propertyEpochTick` when `cell` was recorded for this cache's global
   * object, or `-1` when cold or invalidated. */
  epoch: number;
  cell: Descriptor<Value> | undefined;
  /** The site's reference to the global record, reused while it names the
   * same scope; a cache belongs to one site, so name and strictness agree. */
  reference: BindingReference<Key, Value> | undefined;
}
export function createGlobalIdentifierCache<
  Key,
  Value,
>(): GlobalIdentifierCache<Key, Value> {
  return {
    global: undefined,
    lexicalEpoch: 0,
    objectEpoch: 0,
    epochRef: propertyEpoch,
    epoch: -1,
    cell: undefined,
    reference: undefined,
  };
}
/** The cached cell when it still is the global binding for the site's name:
 * no global lexical binding was created or deleted, and the global object's
 * own property was neither removed nor redefined. */
function cachedGlobalCell<Key, Value>(
  global: GlobalEnvironment<Key, Value>,
  cache: GlobalIdentifierCache<Key, Value>,
): Descriptor<Value> | undefined {
  if (
    cache.global === global &&
    cache.lexicalEpoch === global.lexicalEpoch &&
    cache.objectEpoch === global.objectRareSlots.internalPropertyEpoch
  ) {
    const cell = cache.cell;
    // Re-sync the direct-mode epoch when an unrelated prototype mutation
    // bumped `propertyEpoch` while this global binding itself stayed valid.
    if (cell !== undefined) cache.epoch = propertyEpoch.propertyEpochTick;
    return cell;
  }
  return undefined;
}
/** A reference to the global record for a cached site. References are
 * immutable, so one per site serves every resolution that reaches the same
 * global scope from the same Script global. */
function globalReference<Key, Value>(
  start: EnvironmentScope<Key, Value>,
  scope: EnvironmentScope<Key, Value>,
  name: string,
  strict: boolean,
  cache: GlobalIdentifierCache<Key, Value>,
): BindingReference<Key, Value> {
  const existing = cache.reference;
  if (
    existing !== undefined &&
    existing.scope === scope &&
    existing.global === start.global &&
    existing.strict === strict
  )
    return existing;
  const reference: BindingReference<Key, Value> = {
    global: start.global,
    scope,
    name,
    strict,
    cache,
  };
  cache.reference = reference;
  return reference;
}
/** Record the global object's own data property for name after a full
 * lookup, unless a global lexical binding shadows it. */
function refreshGlobalCell<Key, Value>(
  global: GlobalEnvironment<Key, Value>,
  name: string,
  cache: GlobalIdentifierCache<Key, Value>,
): void {
  if (hasBinding<Value>(global.lexical, name)) {
    cache.global = undefined;
    cache.cell = undefined;
    cache.epoch = -1;
  } else recordGlobalCell<Key, Value>(global, global.keyForName(name), cache);
}
/** Cache the global object's own data property for key; the caller has
 * established that no global lexical binding shadows it. */
function recordGlobalCell<Key, Value>(
  global: GlobalEnvironment<Key, Value>,
  key: Key,
  cache: GlobalIdentifierCache<Key, Value>,
): void {
  const object = global.object;
  const rare = object.internalRareSlots;
  if (
    (object.internalFlags & objectFlagDictionary) === 0 ||
    object.internalRareSlots?.internalMethods !== undefined ||
    (rare !== undefined &&
      (rare.internalColdSlots?.internalDataAliases !== undefined ||
        rare.internalColdSlots?.internalPropertyContract !== undefined))
  ) {
    cache.global = undefined;
    cache.cell = undefined;
    cache.epoch = -1;
    return;
  }
  const properties = object.internalRareSlots?.properties;
  const descriptor = properties === undefined ? undefined : properties.get(key);
  if (descriptor === undefined || descriptor.accessor) {
    cache.global = undefined;
    cache.cell = undefined;
    cache.epoch = -1;
    return;
  }
  if ((object.internalFlags & objectFlagGlobalStructure) === 0)
    object.internalFlags |= objectFlagGlobalStructure;
  cache.global = global;
  cache.lexicalEpoch = global.lexicalEpoch;
  cache.objectEpoch = global.objectRareSlots.internalPropertyEpoch;
  cache.epoch = propertyEpoch.propertyEpochTick;
  cache.cell = descriptor;
}
export function createGlobalScope<Key, Value>(
  global: GlobalEnvironment<Key, Value>,
): EnvironmentScope<Key, Value> {
  return {
    global,
    declarative: undefined,
    object: undefined,
    outer: undefined,
  };
}
export function createDeclarativeScope<Key, Value>(
  outer: EnvironmentScope<Key, Value>,
  declarative: DeclarativeEnvironment<Value>,
): EnvironmentScope<Key, Value> {
  return { global: outer.global, declarative, object: undefined, outer };
}
export function createObjectScope<Key, Value>(
  outer: EnvironmentScope<Key, Value>,
  object: ObjectEnvironment<Key, Value>,
): EnvironmentScope<Key, Value> {
  return { global: outer.global, declarative: undefined, object, outer };
}
export function getBindingThisValue<Key, Value>(
  reference: BindingReference<Key, Value>,
): Value {
  const scope = reference.scope;
  if (scope !== undefined) {
    const object = scope.object;
    if (object !== undefined && object.withEnvironment)
      return object.objectValue;
  }
  return reference.global.hooks.undefinedValue;
}
export function resolveBinding<Key, Value>(
  start: EnvironmentScope<Key, Value>,
  name: string,
  strict: boolean,
  cache: GlobalIdentifierCache<Key, Value> | undefined = undefined,
): BindingReference<Key, Value> {
  let scope: EnvironmentScope<Key, Value> | undefined = start;
  while (scope !== undefined) {
    const record = scope.declarative;
    if (record !== undefined) {
      if (hasBinding<Value>(record, name)) break;
    } else if (scope.object !== undefined) {
      if (hasObjectBinding<Key, Value>(scope.object, name)) break;
    } else {
      // A live cached cell is an own data property of an ordinary global
      // object, so HasBinding is true and unobservable.
      if (cache !== undefined) {
        if (cachedGlobalCell<Key, Value>(scope.global, cache) !== undefined)
          return globalReference<Key, Value>(start, scope, name, strict, cache);
      }
      if (hasGlobalBinding<Key, Value>(scope.global, name)) {
        if (cache !== undefined)
          refreshGlobalCell<Key, Value>(scope.global, name, cache);
        break;
      }
    }
    scope = scope.outer;
  }
  return { global: start.global, scope, name, strict, cache };
}
export function getBindingReference<Key, Value>(
  reference: BindingReference<Key, Value>,
): BindingResult<Value> {
  const scope = reference.scope;
  if (scope === undefined) {
    setPendingErrorMessage(reference.name + " is not defined");
    return { error: "reference", value: reference.global.hooks.undefinedValue };
  }
  if (scope.object !== undefined)
    return getObjectBinding<Key, Value>(
      scope.object,
      reference.name,
      reference.strict,
    );
  const record = scope.declarative;
  if (record === undefined && reference.cache !== undefined) {
    const cell = cachedGlobalCell<Key, Value>(scope.global, reference.cache);
    if (cell !== undefined && !cell.accessor)
      return { error: "none", value: cell.value };
  }
  return record === undefined
    ? getGlobalBinding<Key, Value>(
        scope.global,
        reference.name,
        reference.strict,
      )
    : getBindingValue<Value>(record, reference.name);
}
export function putBindingReference<Key, Value>(
  reference: BindingReference<Key, Value>,
  value: Value,
): BindingError {
  // A cached site still naming a live, writable global data cell (revalidated
  // here, after the right-hand side ran) takes OrdinarySet's in-place update.
  const cache = reference.cache,
    scope = reference.scope;
  if (cache !== undefined && scope !== undefined) {
    if (scope.declarative === undefined && scope.object === undefined) {
      const cell = cachedGlobalCell<Key, Value>(scope.global, cache);
      if (cell !== undefined && cell.writable) {
        writePropertyCell<Value>(cell, value);
        if (
          (scope.global.object.internalFlags & objectFlagUsedAsPrototype) !==
          0
        )
          propertyEpoch.propertyEpochTick++;
        return "none";
      }
    }
  }
  return putReferenceValue<Key, Value>(reference, value);
}
function putReferenceValue<Key, Value>(
  reference: BindingReference<Key, Value>,
  value: Value,
): BindingError {
  const scope = reference.scope;
  if (scope === undefined) {
    if (reference.strict) {
      setPendingErrorMessage(reference.name + " is not defined");
      return "reference";
    }
    // An unresolvable reference writes to the global object, even if RHS
    // evaluation has since created a same-named global lexical binding.
    const global = reference.global;
    setProperty<Key, Value>(
      global.object,
      global.keyForName(reference.name),
      value,
      { value: global.objectValue, object: global.object },
      global.hooks,
    );
    return "none";
  }
  if (scope.object !== undefined)
    return setObjectBinding<Key, Value>(
      scope.object,
      reference.name,
      value,
      reference.strict,
    );
  const record = scope.declarative;
  return record === undefined
    ? setGlobalBinding<Key, Value>(
        scope.global,
        reference.name,
        value,
        reference.strict,
      )
    : setMutableBinding<Value>(record, reference.name, value, reference.strict);
}

/** typeof exempts an unresolvable reference, but not TDZ or accessor errors. */
export function getBindingReferenceForTypeof<Key, Value>(
  reference: BindingReference<Key, Value>,
): BindingResult<Value> {
  if (reference.scope === undefined)
    return { error: "none", value: reference.global.hooks.undefinedValue };
  return getBindingReference<Key, Value>(reference);
}

/** GetValue(ResolveBinding(name)) for an identifier read, in one runtime call.
 * Resolution and the read are adjacent, so no user code can run between them;
 * abrupt results complete exactly as lowered result checks do. */
/** The cached global data cell of a site whose scope is the global record
 * itself, as getIdentifierValue checks first; undefined when the cache is
 * cold or stale, and the caller then calls getIdentifierValue. Native code
 * binds this to IR global-cell. */
export function cachedGlobalIdentifierCell(
  start: EnvironmentScope<ScriptPropertyKey, unknown>,
  cache: GlobalIdentifierCache<ScriptPropertyKey, unknown>,
): Descriptor<unknown> | undefined {
  if (start.declarative !== undefined || start.object !== undefined)
    return undefined;
  const global = start.global;
  return cache.global === global &&
    cache.lexicalEpoch === global.lexicalEpoch &&
    cache.objectEpoch === global.objectRareSlots.internalPropertyEpoch
    ? cache.cell
    : undefined;
}

/** Fast direct global data cell probe for sites statically guaranteed to
 * resolve directly against a single script/module execution's top-level global
 * scope (no `with` or direct `eval`). Because `recordGlobalCell` marks the
 * global object with `objectFlagGlobalStructure`, any global lexical
 * declaration/deletion or global-object structural change (delete,
 * defineProperty, accessor conversion) increments `propertyEpoch.propertyEpochTick`,
 * making a single epoch comparison sufficient. Native code binds this to
 * direct-mode IR `global-cell`. */
export function cachedDirectGlobalIdentifierCell(
  cache: GlobalIdentifierCache<ScriptPropertyKey, unknown>,
): Descriptor<unknown> | undefined {
  return cache.epoch === cache.epochRef.propertyEpochTick
    ? cache.cell
    : undefined;
}

/** Cold miss handler for a `GlobalChainCache`: evaluates `rootName.k0...kn`
 * with full ECMAScript identifier + property semantics, then warms `site` if
 * the root is an unshadowed own data property of `global.object` and every
 * traversed hop is a safe ordinary namespace object. */
export function resolveGlobalChain(
  start: EnvironmentScope<ScriptPropertyKey, unknown>,
  rootName: string,
  keys: readonly ScriptPropertyKey[],
  strict: boolean,
  realm: ErrorRealm,
  site: GlobalChainCache,
): unknown {
  let current: unknown = getIdentifierValue<ScriptPropertyKey, unknown>(
    start,
    rootName,
    strict,
    realm,
    false,
    undefined,
  );
  const hooks = start.global.hooks;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key === undefined) continue;
    current = getObjectValuePropertyOrThrow(current, key, hooks, realm);
  }
  if (
    site.chainEpoch !== -2 &&
    start.declarative === undefined &&
    start.object === undefined
  ) {
    const global = start.global;
    const globalObj = global.object;
    if (
      findBinding<unknown>(global.lexical, rootName) === undefined &&
      globalObj.internalRareSlots?.internalMethods === undefined &&
      globalObj.internalRareSlots?.internalColdSlots?.internalDataAliases ===
        undefined
    ) {
      const cell = ordinaryGetOwnProperty<ScriptPropertyKey, unknown>(
        globalObj,
        global.keyForName(rootName),
      );
      if (cell !== undefined && !cell.accessor)
        warmGlobalChain(globalObj, cell, cell.value, keys, realm, site);
    }
  }
  return current;
}

/** Verify and watch a top-level classic-script primitive global constant
 * (`var STATE_HELD = 4`) or watched namespace object primitive property
 * (`var Direction = new Object(); Direction.FORWARD = 1`). Sets
 * `cell.watchState |= 1` (and for namespace properties, puts the namespace
 * object in dictionary mode and marks both the global root cell and the own
 * property cell with `watchState |= 1`) plus `objectFlagGlobalStructure` so
 * any future mutation, deletion, `defineProperty`, object reassignment, or
 * global lexical shadowing bumps `globalConstantEpoch.propertyEpochTick`.
 * Arms `site.constEpoch = globalConstantEpoch.propertyEpochTick` once all
 * `totalCount` watched constants in the script have been verified cleanly. */
export function watchGlobalConstant(
  global: GlobalEnvironment<ScriptPropertyKey, unknown>,
  name: string,
  expected: unknown,
  site: GlobalConstantEpoch,
  totalCount: number,
  propertyName: string | undefined = undefined,
): void {
  if (site.constEpoch === -2) return;
  const globalObj = global.object;
  if (
    findBinding<unknown>(global.lexical, name) !== undefined ||
    globalObj.internalRareSlots?.internalMethods !== undefined ||
    globalObj.internalRareSlots?.internalColdSlots?.internalDataAliases !==
      undefined
  ) {
    site.constEpoch = -2;
    return;
  }
  if ((globalObj.internalFlags & objectFlagDictionary) === 0)
    useDictionaryProperties<ScriptPropertyKey, unknown>(globalObj);
  const cell = ordinaryGetOwnProperty<ScriptPropertyKey, unknown>(
    globalObj,
    global.keyForName(name),
  );
  if (cell === undefined || cell.accessor) {
    site.constEpoch = -2;
    return;
  }
  const watchState = cell.watchState ?? 0;
  if (watchState >= 8) {
    site.constEpoch = -2;
    return;
  }
  if (propertyName === undefined) {
    if (!global.hooks.sameValue(cell.value, expected)) {
      site.constEpoch = -2;
      return;
    }
    if ((globalObj.internalFlags & objectFlagGlobalStructure) === 0)
      globalObj.internalFlags |= objectFlagGlobalStructure;
    if ((watchState & 1) === 0) cell.watchState = watchState | 1;
  } else {
    const nsObj = viewObjectValue(cell.value);
    if (
      nsObj === undefined ||
      nsObj.internalRareSlots?.internalMethods !== undefined ||
      nsObj.internalArrayElements !== undefined ||
      nsObj.internalRareSlots?.internalColdSlots?.internalDataAliases !==
        undefined ||
      nsObj.internalRareSlots?.internalColdSlots?.internalContractedElements !==
        undefined
    ) {
      site.constEpoch = -2;
      return;
    }
    if ((nsObj.internalFlags & objectFlagDictionary) === 0)
      useDictionaryProperties<ScriptPropertyKey, unknown>(nsObj);
    const propCell = ordinaryGetOwnProperty<ScriptPropertyKey, unknown>(
      nsObj,
      global.keyForName(propertyName),
    );
    if (
      propCell === undefined ||
      propCell.accessor ||
      !global.hooks.sameValue(propCell.value, expected)
    ) {
      site.constEpoch = -2;
      return;
    }
    const propWatch = propCell.watchState ?? 0;
    if (propWatch >= 8) {
      site.constEpoch = -2;
      return;
    }
    if ((globalObj.internalFlags & objectFlagGlobalStructure) === 0)
      globalObj.internalFlags |= objectFlagGlobalStructure;
    if ((watchState & 1) === 0) cell.watchState = watchState | 1;
    if ((propWatch & 1) === 0) propCell.watchState = propWatch | 1;
  }
  const epoch = globalConstantEpoch.propertyEpochTick;
  if (site.watchedCount === 0) site.watchEpoch = epoch;
  else if (site.watchEpoch !== epoch) {
    site.constEpoch = -2;
    return;
  }
  site.watchedCount = site.watchedCount + 1;
  if (site.watchedCount === totalCount) site.constEpoch = epoch;
}
export function getIdentifierValue<Key, Value>(
  start: EnvironmentScope<Key, Value>,
  name: string,
  strict: boolean,
  realm: ErrorRealm,
  forTypeof: boolean,
  cache: GlobalIdentifierCache<Key, Value> | undefined = undefined,
): Value {
  // A site at Script top level starts at the global scope itself: with a live
  // cell no lexical binding shadows the name, so the cell is the binding.
  if (
    cache !== undefined &&
    start.declarative === undefined &&
    start.object === undefined
  ) {
    const cell = cachedGlobalCell<Key, Value>(start.global, cache);
    if (cell !== undefined) return cell.value;
  }
  return lookupIdentifierValue<Key, Value>(
    start,
    name,
    strict,
    realm,
    forTypeof,
    cache,
  );
}
function lookupIdentifierValue<Key, Value>(
  start: EnvironmentScope<Key, Value>,
  name: string,
  strict: boolean,
  realm: ErrorRealm,
  forTypeof: boolean,
  cache: GlobalIdentifierCache<Key, Value> | undefined,
): Value {
  // Declarative records resolve and read with one lookup and no reference or
  // result record; object (with) and global scopes keep HasBinding before
  // GetBindingValue, since those lookups can run user code.
  let scope: EnvironmentScope<Key, Value> | undefined = start;
  while (scope !== undefined) {
    const record = scope.declarative;
    if (record !== undefined) {
      const binding = findBinding<Value>(record, name);
      if (binding !== undefined) {
        if (binding.initialized) return binding.value;
        throwIfRuntimeError(
          realm,
          "reference",
          "Cannot access '" + name + "' before initialization",
        );
        throw "IDENTIFIER_REFERENCE_INVARIANT";
      }
    } else if (scope.object === undefined) {
      // Global record: lexical declarations, then one walk of an all-ordinary
      // global prototype chain, where HasProperty is unobservable. An exotic
      // object anywhere on the chain takes the specified two-step path.
      const global = scope.global;
      if (cache !== undefined) {
        const cell = cachedGlobalCell<Key, Value>(global, cache);
        if (cell !== undefined) return cell.value;
      }
      const lexical = findBinding<Value>(global.lexical, name);
      if (lexical !== undefined) {
        if (lexical.initialized) return lexical.value;
        throwIfRuntimeError(
          realm,
          "reference",
          "Cannot access '" + name + "' before initialization",
        );
        throw "IDENTIFIER_REFERENCE_INVARIANT";
      }
      if (isOrdinaryPrototypeChain<Key, Value>(global.object)) {
        const key = global.keyForName(name);
        const descriptor = findOrdinaryProperty<Key, Value>(global.object, key);
        if (descriptor !== undefined) {
          if (!descriptor.accessor) {
            // No lexical binding shadows name, so an own data property of
            // the global object is this site's binding until invalidated.
            if (cache !== undefined)
              recordGlobalCell<Key, Value>(global, key, cache);
            return descriptor.value;
          }
          const hooks = global.hooks;
          if (hooks.sameValue(descriptor.get, hooks.undefinedValue))
            return hooks.undefinedValue;
          return hooks.call(descriptor.get, global.objectValue, []);
        }
      } else if (hasGlobalBinding<Key, Value>(global, name)) {
        const result = getBindingReference<Key, Value>({
          global: start.global,
          scope,
          name,
          strict,
          cache: undefined,
        });
        throwIfRuntimeError(realm, result.error);
        return result.value;
      }
    } else if (hasObjectBinding<Key, Value>(scope.object, name)) {
      const result = getBindingReference<Key, Value>({
        global: start.global,
        scope,
        name,
        strict,
        cache: undefined,
      });
      throwIfRuntimeError(realm, result.error);
      return result.value;
    }
    scope = scope.outer;
  }
  if (forTypeof) return start.global.hooks.undefinedValue;
  throwIfRuntimeError(realm, "reference", name + " is not defined");
  throw "IDENTIFIER_REFERENCE_INVARIANT";
}

/** GetValue(reference) completed like a lowered result check, for
 * runtime-compiled entries (see fused-results.ts in objects). */
export function getBindingReferenceOrThrow<Key, Value>(
  reference: BindingReference<Key, Value>,
  realm: ErrorRealm,
): Value {
  const result = getBindingReference<Key, Value>(reference);
  throwIfRuntimeError(realm, result.error);
  return result.value;
}

/** PutValue(reference, value) completed like a lowered result check. */
export function putBindingReferenceOrThrow<Key, Value>(
  reference: BindingReference<Key, Value>,
  value: Value,
  realm: ErrorRealm,
): void {
  throwIfRuntimeError(realm, putBindingReference<Key, Value>(reference, value));
}

/** Delete the resolved binding without GetValue, including an uninitialized binding.
 * Strict identifier deletion is an early syntax error, handled before execution. */
export function deleteBindingReference<Key, Value>(
  reference: BindingReference<Key, Value>,
): boolean {
  const scope = reference.scope;
  if (scope === undefined) return true;
  if (scope.object !== undefined)
    return deleteObjectBinding<Key, Value>(scope.object, reference.name);
  const record = scope.declarative;
  return record === undefined
    ? deleteGlobalBinding<Key, Value>(scope.global, reference.name)
    : deleteBinding<Value>(record, reference.name);
}
