import {
  createFulfilledPromiseRecord,
  createPromiseRecord,
  promiseFlagHandled,
  promiseStateMask,
  promiseStatePending,
  type PromiseReaction,
  type PromiseResolvingFunctions,
} from "../promises/index.ts";
import {
  allocShapedPromiseShell,
  createShapedPromiseObject,
  createSizedObject,
  promiseData,
  propertyEpoch,
  setPromiseData,
  getOwnProperty,
  objectFlagDictionary,
  objectPrototype,
  type OrdinaryObject,
  type ObjectHooks,
  getProperty,
} from "./operations.ts";
import { wellKnownSymbol, type ScriptPropertyKey } from "./symbols.ts";
import { createRuntimeError, type ErrorRealm } from "./errors.ts";
import { builtinFunction } from "./intrinsics.ts";
import { callObject, constructObject, isCallableObject } from "./call.ts";
import { callRegisterObjectValue, viewObjectValue } from "./values.ts";

export interface ScriptPromiseCapability extends PromiseResolvingFunctions<unknown> {
  readonly promise: unknown;
  readonly resolveFunction: unknown;
  readonly rejectFunction: unknown;
}

/** NewPromiseCapability accepts any constructor; its result need not be branded
 * as a native Promise. Captured callbacks are always called with undefined this. */
export function newPromiseCapability(
  constructor: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): ScriptPromiseCapability {
  const target = viewObjectValue(constructor, realm.objectPrototype);
  if (
    target === undefined ||
    target.internalRareSlots?.internalConstruct === undefined
  )
    throw createRuntimeError(realm, "type");
  const captured: { resolve: unknown; reject: unknown } = {
    resolve: undefined,
    reject: undefined,
  };
  const executor = builtinFunction(
    realm.functionPrototype,
    "",
    2,
    (receiver, args): unknown => {
      if (captured.resolve !== undefined || captured.reject !== undefined)
        throw createRuntimeError(realm, "type");
      captured.resolve = args[0];
      captured.reject = args[1];
      return undefined;
    },
    hooks,
  );
  const result = constructObject<ScriptPropertyKey, unknown>(
    target,
    [executor],
    { object: target, value: constructor },
    undefined,
  );
  if (result.error !== "none") throw createRuntimeError(realm, "type");
  const resolve = viewObjectValue(captured.resolve, realm.objectPrototype);
  const reject = viewObjectValue(captured.reject, realm.objectPrototype);
  if (
    !isCallableObject<ScriptPropertyKey, unknown>(resolve) ||
    !isCallableObject<ScriptPropertyKey, unknown>(reject)
  )
    throw createRuntimeError(realm, "type");
  return {
    promise: result.value,
    resolveFunction: captured.resolve,
    rejectFunction: captured.reject,
    resolve: (value): void => {
      const completion = callObject<ScriptPropertyKey, unknown>(
        resolve,
        undefined,
        [value],
        undefined,
      );
      if (completion.error !== "none") throw createRuntimeError(realm, "type");
    },
    reject: (reason): void => {
      const completion = callObject<ScriptPropertyKey, unknown>(
        reject,
        undefined,
        [reason],
        undefined,
      );
      if (completion.error !== "none") throw createRuntimeError(realm, "type");
    },
  };
}

/** Whether SpeciesConstructor(promise, %Promise%) is %Promise% without running
 * any script: the promise has no own properties and the realm's
 * Promise.prototype.constructor and Promise[@@species] are the initial ones.
 * The two epochs cover every change to either property. */
export function hasDefaultPromiseSpecies(
  promise: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
): boolean {
  const constructor = realm.promiseConstructor;
  if (constructor === undefined) return false;
  const promiseShape = realm.promiseObjectShape;
  const epoch = propertyEpoch.propertyEpochTick;
  const ctorRare = constructor.internalRareSlots;
  const constructorEpoch =
    ctorRare === undefined ? 0 : ctorRare.internalPropertyEpoch;
  if (
    promiseShape !== undefined &&
    promise.internalShape === promiseShape &&
    realm.cleanPromiseSpeciesEpoch === epoch &&
    realm.cleanPromiseSpeciesCtorEpoch === constructorEpoch
  )
    return true;
  if (
    objectPrototype<ScriptPropertyKey, unknown>(promise) !==
      realm.promisePrototype ||
    (promise.internalFlags & objectFlagDictionary) !== 0
  )
    return false;
  const shape = promise.internalShape;
  if (shape !== undefined && shape.keys.length !== 0) return false;
  if (
    realm.cleanPromiseSpeciesEpoch === epoch &&
    realm.cleanPromiseSpeciesCtorEpoch === constructorEpoch
  )
    return true;
  const inherited = getOwnProperty<ScriptPropertyKey, unknown>(
    realm.promisePrototype,
    "constructor",
  );
  if (
    inherited === undefined ||
    inherited.accessor ||
    inherited.value !== constructor
  )
    return false;
  const species = getOwnProperty<ScriptPropertyKey, unknown>(
    constructor,
    wellKnownSymbol(realm.symbolRegistry, "species"),
  );
  if (species === undefined || species.get !== realm.promiseSpeciesGetter)
    return false;
  realm.cleanPromiseSpeciesEpoch = epoch;
  realm.cleanPromiseSpeciesCtorEpoch = constructorEpoch;
  return true;
}

function verifyCleanPromiseIntrinsicSlow(
  realm: ErrorRealm,
  constructor: OrdinaryObject<ScriptPropertyKey, unknown>,
): boolean {
  const inherited = getOwnProperty<ScriptPropertyKey, unknown>(
    realm.promisePrototype,
    "constructor",
  );
  if (
    inherited === undefined ||
    inherited.accessor ||
    inherited.value !== constructor
  )
    return false;
  const species = getOwnProperty<ScriptPropertyKey, unknown>(
    constructor,
    wellKnownSymbol(realm.symbolRegistry, "species"),
  );
  if (species === undefined || species.get !== realm.promiseSpeciesGetter)
    return false;
  realm.cleanPromiseSpeciesEpoch = propertyEpoch.propertyEpochTick;
  const ctorRare = constructor.internalRareSlots;
  realm.cleanPromiseSpeciesCtorEpoch =
    ctorRare === undefined ? 0 : ctorRare.internalPropertyEpoch;
  return true;
}

/** Whether `ctor` is the realm's intrinsic `%Promise%`, async hooks are
 * inactive, `Promise.prototype.constructor` and `Promise[@@species]` are
 * unmodified, and (when `method !== undefined`) `method` is the intrinsic
 * `%Promise.resolve%`. */
export function isCleanPromiseIntrinsic(
  realm: ErrorRealm,
  ctor: unknown,
  method: unknown,
): boolean {
  const constructor = realm.promiseConstructor;
  if (
    constructor === undefined ||
    ctor !== constructor ||
    realm.agent.asyncHooksActive ||
    (method !== undefined && method !== realm.promiseResolve)
  )
    return false;
  const ctorRare = constructor.internalRareSlots;
  if (
    realm.cleanPromiseSpeciesEpoch === propertyEpoch.propertyEpochTick &&
    realm.cleanPromiseSpeciesCtorEpoch ===
      (ctorRare === undefined ? 0 : ctorRare.internalPropertyEpoch)
  )
    return true;
  return verifyCleanPromiseIntrinsicSlow(realm, constructor);
}

/** PromiseResolve is shared by the static method and finally's cleanup path. */
export function promiseResolve(
  constructor: unknown,
  value: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): unknown {
  if (viewObjectValue(constructor, realm.objectPrototype) === undefined)
    throw createRuntimeError(realm, "type");
  const promise = viewObjectValue(value, realm.objectPrototype);
  if (promise !== undefined && promiseData(promise) !== undefined) {
    if (
      constructor === realm.promiseConstructor &&
      hasDefaultPromiseSpecies(promise, realm)
    )
      return value;
    const actual = getProperty<ScriptPropertyKey, unknown>(
      promise,
      "constructor",
      value,
      hooks,
    );
    if (hooks.sameValue(actual, constructor)) return value;
  }
  if (
    constructor === realm.promiseConstructor &&
    !realm.agent.asyncHooksActive &&
    promise === undefined
  ) {
    const shape = realm.promiseObjectShape;
    if (shape !== undefined) {
      return createShapedPromiseObject(
        realm.promisePrototype,
        shape,
        createFulfilledPromiseRecord<unknown>(undefined, value),
      );
    }
    const resolved = createSizedObject(realm.promisePrototype, 0);
    if (
      (resolved.internalFlags & objectFlagDictionary) === 0 &&
      resolved.internalShape !== undefined
    )
      realm.promiseObjectShape = resolved.internalShape;
    setPromiseData(
      resolved,
      createFulfilledPromiseRecord<unknown>(resolved, value),
    );
    return resolved;
  }
  const capability = newPromiseCapability(constructor, realm, hooks);
  capability.resolve(value);
  return capability.promise;
}

/** Direct fast path for a 1-argument intrinsic `Promise.prototype.then(fn)`
 * call where the caller has already verified `method === realm.promiseThen`
 * and `onFulfilled` is a callable function in the current realm. */
export function performIntrinsicPromiseThen1(
  realm: ErrorRealm,
  receiver: unknown,
  onFulfilled: unknown,
): unknown {
  const promise = viewObjectValue(receiver, realm.objectPrototype);
  if (promise !== undefined) {
    const fastShape = !realm.agent.asyncHooksActive
      ? realm.promiseObjectShape
      : undefined;
    const ctor = realm.promiseConstructor;
    const ctorRare = ctor === undefined ? undefined : ctor.internalRareSlots;
    const fastMatched =
      fastShape !== undefined &&
      ctor !== undefined &&
      promise.internalShape === fastShape &&
      realm.cleanPromiseSpeciesEpoch === propertyEpoch.propertyEpochTick &&
      realm.cleanPromiseSpeciesCtorEpoch ===
        (ctorRare === undefined ? 0 : ctorRare.internalPropertyEpoch);
    const record = fastMatched
      ? promise.internalPromiseData
      : promiseData(promise);
    const flags = record !== undefined ? record.flags : -1;
    const isPendingUnhandled = flags === promiseStatePending;
    if (
      record !== undefined &&
      fastShape !== undefined &&
      (isPendingUnhandled ||
        flags === promiseFlagHandled ||
        (flags & promiseStateMask) === promiseStatePending) &&
      (fastMatched || hasDefaultPromiseSpecies(promise, realm))
    ) {
      const derived = allocShapedPromiseShell(fastShape);
      const derivedRecord = createPromiseRecord<unknown>(derived, undefined);
      derived.internalPromiseData = derivedRecord;
      const asyncContext = realm.agent.asyncContext;
      if (
        asyncContext === undefined &&
        record.fastDerived === undefined &&
        record.firstReaction === undefined
      ) {
        record.result = onFulfilled;
        record.fastDerived = derivedRecord;
        record.flags = isPendingUnhandled
          ? promiseFlagHandled
          : flags | promiseFlagHandled;
        return derived;
      }
      const reaction: PromiseReaction<unknown> = {
        source: record,
        onFulfilled,
        derived: derivedRecord,
        cold:
          asyncContext === undefined
            ? undefined
            : {
                asyncContext,
                onRejected: undefined,
                internalFulfilled: undefined,
                internalRejected: undefined,
                capability: undefined,
              },
        next: undefined,
      };
      const last = record.lastReaction;
      if (last === undefined) record.firstReaction = reaction;
      else last.next = reaction;
      record.lastReaction = reaction;
      record.flags |= promiseFlagHandled;
      return derived;
    }
  }
  return callRegisterObjectValue(
    realm,
    1,
    realm.promiseThen,
    receiver,
    onFulfilled,
    undefined,
  );
}
