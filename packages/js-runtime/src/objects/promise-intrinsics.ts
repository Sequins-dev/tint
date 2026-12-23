import { speciesConstructor } from "./species.ts";
import { constructorPrototype } from "./functions.ts";
import { combinePromises } from "./promise-combinators.ts";
import {
  createResolvingFunctions,
  performPromiseThen,
  type PromiseRecord,
} from "../promises/index.ts";
import {
  createConstructorObject,
  createObject,
  createDataProperty,
  exoticSlots,
  getOwnProperty,
  getProperty,
  defineOwnProperty,
  objectFlagDictionary,
  type ObjectHooks,
  type OrdinaryObject,
} from "./operations.ts";
import { wellKnownSymbol, type ScriptPropertyKey } from "./symbols.ts";
import {
  createRuntimeError,
  rejectEngineAbort,
  rejectUnsupportedExecution,
  type ErrorRealm,
} from "./errors.ts";
import type { ProgramRealmCore } from "./program-realm-core.ts";
import {
  builtinFunctionMetadata,
  builtinFunction,
  builtinRegisterFunction,
  builtinProperty,
} from "./intrinsics.ts";
import { callObject, isCallableObject } from "./call.ts";
import {
  callRegisterObjectValue,
  viewObjectValue,
  getObjectValueProperty,
} from "./values.ts";
import {
  createPromiseObject,
  createScriptPromiseHooks,
  createScriptResolvingFunctions,
} from "./promises.ts";
import { newPromiseCapability, promiseResolve } from "./promise-capability.ts";

export function installPromiseIntrinsics(
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  rejectionTracker: (
    promise: PromiseRecord<unknown>,
    operation: "reject" | "handle",
  ) => void,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const existing = realm.promiseConstructor;
  if (existing !== undefined) {
    builtinProperty(global, "Promise", existing, true, true, hooks);
    return existing;
  }
  realm.promiseRejectionTracker = rejectionTracker;
  const protocol = createScriptPromiseHooks(
    realm,
    hooks,
    (promise, operation): void =>
      realm.promiseRejectionTracker(promise, operation),
  );
  function typeError(): never {
    throw createRuntimeError(realm, "type");
  }
  function invoke(
    fn: unknown,
    receiver: unknown,
    args: readonly unknown[],
  ): unknown {
    const result = callObject<ScriptPropertyKey, unknown>(
      viewObjectValue(fn, realm.objectPrototype),
      receiver,
      args,
      undefined,
    );
    if (result.error !== "none") return typeError();
    return result.value;
  }
  const constructor = createConstructorObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    (receiver, args): unknown => typeError(),
    (args, newTarget): unknown => {
      const executor = args[0];
      if (
        !isCallableObject<ScriptPropertyKey, unknown>(
          viewObjectValue(executor, realm.objectPrototype),
        )
      )
        return typeError();
      const prototype = constructorPrototype(
        newTarget,
        "promise",
        realm,
        hooks,
      );
      const promise = createPromiseObject(prototype);
      const record = exoticSlots(promise).internalPromiseData;
      if (record === undefined) throw "PROMISE_ALLOCATION_INVARIANT";
      const functions = createResolvingFunctions<unknown>(record, protocol);
      const pair = createScriptResolvingFunctions(functions, realm, hooks);
      try {
        callRegisterObjectValue(
          realm,
          2,
          executor,
          undefined,
          pair.resolve,
          pair.reject,
        );
      } catch (error) {
        functions.reject(rejectEngineAbort(realm, error));
      }
      return promise;
    },
  );
  realm.promiseConstructor = constructor;
  builtinFunctionMetadata(constructor, "Promise", 1, hooks);
  builtinProperty(
    constructor,
    "prototype",
    realm.promisePrototype,
    false,
    false,
    hooks,
  );
  builtinProperty(
    realm.promisePrototype,
    "constructor",
    constructor,
    true,
    true,
    hooks,
  );
  builtinProperty(
    realm.promisePrototype,
    wellKnownSymbol(realm.symbolRegistry, "toStringTag"),
    "Promise",
    false,
    true,
    hooks,
  );
  const species = builtinFunction(
    realm.functionPrototype,
    "get [Symbol.species]",
    0,
    (receiver, args): unknown => receiver,
    hooks,
  );
  const speciesSymbol = wellKnownSymbol(realm.symbolRegistry, "species");
  if (
    defineOwnProperty<ScriptPropertyKey, unknown>(
      constructor,
      speciesSymbol,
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
    throw "PROMISE_SPECIES_INVARIANT";
  function isDefaultPromiseSpecies(
    promise: OrdinaryObject<ScriptPropertyKey, unknown>,
  ): boolean {
    if (
      promise.prototype !== realm.promisePrototype ||
      promise.internalShape !== undefined ||
      (promise.internalFlags & objectFlagDictionary) !== 0
    )
      return false;
    const protoCtor = getOwnProperty<ScriptPropertyKey, unknown>(
      realm.promisePrototype,
      "constructor",
    );
    if (
      protoCtor === undefined ||
      protoCtor.get !== undefined ||
      protoCtor.value !== constructor
    )
      return false;
    const speciesDesc = getOwnProperty<ScriptPropertyKey, unknown>(
      constructor,
      speciesSymbol,
    );
    return speciesDesc !== undefined && speciesDesc.get === species;
  }
  function performThen(
    receiver: unknown,
    onFulfilled: unknown,
    onRejected: unknown,
  ): unknown {
    const promise = viewObjectValue(receiver, realm.objectPrototype);
    if (promise === undefined) return typeError();
    const record = exoticSlots(promise).internalPromiseData;
    if (record === undefined) return typeError();
    const selected = isDefaultPromiseSpecies(promise)
      ? constructor
      : speciesConstructor(promise, constructor, realm, hooks);
    if (selected === constructor) {
      const derived = createPromiseObject(realm.promisePrototype);
      const derivedRecord = exoticSlots(derived).internalPromiseData;
      if (derivedRecord === undefined) throw "PROMISE_ALLOCATION_INVARIANT";
      const capability = createResolvingFunctions<unknown>(
        derivedRecord,
        protocol,
      );
      performPromiseThen<unknown>(
        record,
        onFulfilled,
        onRejected,
        capability,
        protocol,
      );
      return derived;
    }
    const capability = newPromiseCapability(selected, realm, hooks);
    performPromiseThen<unknown>(
      record,
      onFulfilled,
      onRejected,
      capability,
      protocol,
    );
    return capability.promise;
  }
  const then = builtinRegisterFunction(
    realm.functionPrototype,
    realm,
    "then",
    2,
    (receiver, args): unknown => performThen(receiver, args[0], args[1]),
    (callee, receiver, newTarget, count, first, second): unknown =>
      performThen(
        receiver,
        count > 0 ? first : undefined,
        count > 1 ? second : undefined,
      ),
    hooks,
  );
  builtinProperty(realm.promisePrototype, "then", then, true, true, hooks);
  function performCatch(receiver: unknown, onRejected: unknown): unknown {
    const method = getObjectValueProperty(receiver, "then", hooks, realm);
    if (method.error === "unsupported") rejectUnsupportedExecution(realm);
    if (method.error !== "none") return typeError();
    return callRegisterObjectValue(
      realm,
      2,
      method.value,
      receiver,
      undefined,
      onRejected,
    );
  }
  builtinProperty(
    realm.promisePrototype,
    "catch",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "catch",
      1,
      (receiver, args): unknown => performCatch(receiver, args[0]),
      (callee, receiver, newTarget, count, first, second): unknown =>
        performCatch(receiver, count > 0 ? first : undefined),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  function invokeThen(receiver: unknown, args: readonly unknown[]): unknown {
    const method = getObjectValueProperty(receiver, "then", hooks, realm);
    if (method.error === "unsupported") rejectUnsupportedExecution(realm);
    if (method.error !== "none") return typeError();
    return invoke(method.value, receiver, args);
  }
  builtinProperty(
    realm.promisePrototype,
    "finally",
    builtinFunction(
      realm.functionPrototype,
      "finally",
      1,
      (receiver, args): unknown => {
        const object = viewObjectValue(receiver, realm.objectPrototype);
        if (object === undefined) return typeError();
        const selected = speciesConstructor(object, constructor, realm, hooks);
        const callback = args[0];
        if (
          !isCallableObject<ScriptPropertyKey, unknown>(
            viewObjectValue(callback, realm.objectPrototype),
          )
        )
          return invokeThen(receiver, [callback, callback]);
        function handler(
          rejected: boolean,
        ): OrdinaryObject<ScriptPropertyKey, unknown> {
          return builtinFunction(
            realm.functionPrototype,
            "",
            1,
            (ignored, values): unknown => {
              const value = values[0];
              const result = invoke(callback, undefined, []);
              const promise = promiseResolve(selected, result, realm, hooks);
              const continuation = builtinFunction(
                realm.functionPrototype,
                "",
                0,
                (receiver, args): unknown => {
                  if (rejected) throw value;
                  return value;
                },
                hooks,
              );
              return invokeThen(promise, [continuation]);
            },
            hooks,
          );
        }
        return invokeThen(receiver, [handler(false), handler(true)]);
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
  function performReject(receiver: unknown, reason: unknown): unknown {
    if (receiver === constructor) {
      const rejected = createPromiseObject(realm.promisePrototype);
      const record = exoticSlots(rejected).internalPromiseData;
      if (record === undefined) throw "PROMISE_ALLOCATION_INVARIANT";
      const functions = createResolvingFunctions<unknown>(record, protocol);
      functions.reject(reason);
      return rejected;
    }
    const capability = newPromiseCapability(receiver, realm, hooks);
    capability.reject(reason);
    return capability.promise;
  }
  builtinProperty(
    constructor,
    "resolve",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "resolve",
      1,
      (receiver, args): unknown =>
        promiseResolve(receiver, args[0], realm, hooks),
      (callee, receiver, newTarget, count, first, second): unknown =>
        promiseResolve(receiver, count > 0 ? first : undefined, realm, hooks),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(
    constructor,
    "reject",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "reject",
      1,
      (receiver, args): unknown => performReject(receiver, args[0]),
      (callee, receiver, newTarget, count, first, second): unknown =>
        performReject(receiver, count > 0 ? first : undefined),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(
    constructor,
    "try",
    builtinFunction(
      realm.functionPrototype,
      "try",
      1,
      (receiver, args): unknown => {
        if (viewObjectValue(receiver, realm.objectPrototype) === undefined)
          return typeError();
        // The callback runs before the constructor is consulted; a normal
        // result goes through PromiseResolve, so same-constructor promises
        // are returned unwrapped.
        let value: unknown;
        try {
          value = invoke(args[0], undefined, args.slice(1));
        } catch (reason) {
          const failure = rejectEngineAbort(realm, reason);
          const capability = newPromiseCapability(receiver, realm, hooks);
          capability.reject(failure);
          return capability.promise;
        }
        return promiseResolve(receiver, value, realm, hooks);
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(
    constructor,
    "race",
    builtinFunction(
      realm.functionPrototype,
      "race",
      1,
      (receiver, args): unknown =>
        combinePromises("race", receiver, args[0], realm, hooks),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(
    constructor,
    "all",
    builtinFunction(
      realm.functionPrototype,
      "all",
      1,
      (receiver, args): unknown =>
        combinePromises("all", receiver, args[0], realm, hooks),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(
    constructor,
    "allSettled",
    builtinFunction(
      realm.functionPrototype,
      "allSettled",
      1,
      (receiver, args): unknown =>
        combinePromises("allSettled", receiver, args[0], realm, hooks),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(
    constructor,
    "allKeyed",
    builtinFunction(
      realm.functionPrototype,
      "allKeyed",
      1,
      (receiver, args): unknown =>
        combinePromises("allKeyed", receiver, args[0], realm, hooks),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(
    constructor,
    "allSettledKeyed",
    builtinFunction(
      realm.functionPrototype,
      "allSettledKeyed",
      1,
      (receiver, args): unknown =>
        combinePromises("allSettledKeyed", receiver, args[0], realm, hooks),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(
    constructor,
    "any",
    builtinFunction(
      realm.functionPrototype,
      "any",
      1,
      (receiver, args): unknown =>
        combinePromises("any", receiver, args[0], realm, hooks),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(
    constructor,
    "withResolvers",
    builtinFunction(
      realm.functionPrototype,
      "withResolvers",
      0,
      (receiver, args): unknown => {
        const capability = newPromiseCapability(receiver, realm, hooks);
        const result = createObject<ScriptPropertyKey, unknown>(
          realm.objectPrototype,
        );
        if (
          !createDataProperty<ScriptPropertyKey, unknown>(
            result,
            "promise",
            capability.promise,
            hooks,
          ) ||
          !createDataProperty<ScriptPropertyKey, unknown>(
            result,
            "resolve",
            capability.resolveFunction,
            hooks,
          ) ||
          !createDataProperty<ScriptPropertyKey, unknown>(
            result,
            "reject",
            capability.rejectFunction,
            hooks,
          )
        )
          throw "PROMISE_CAPABILITY_RESULT_INVARIANT";
        return result;
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(global, "Promise", constructor, true, true, hooks);
  return constructor;
}

export function installProgramPromiseIntrinsics(core: ProgramRealmCore): void {
  const { object, realm, hooks } = core;
  if (realm.promiseConstructor === undefined)
    installPromiseIntrinsics(
      object,
      realm,
      hooks,
      realm.promiseRejectionTracker,
    );
  core.installed.add("installPromiseIntrinsics");
}
