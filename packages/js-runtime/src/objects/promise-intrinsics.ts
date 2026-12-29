import { speciesConstructor } from "./species.ts";
import { constructorPrototype } from "./functions.ts";
import { combinePromises } from "./promise-combinators.ts";
import {
  createFulfilledPromiseRecord,
  createPromiseRecord,
  initializePromise,
  performDerivedPromiseThen,
  performPromiseThen,
  promiseFlagHandled,
  promiseFlagResolved,
  promiseStateFulfilled,
  promiseStateMask,
  promiseStatePending,
  rejectOwnedPromise,
  rejectPromiseDirect,
  resolvePromiseDirect,
  type PromiseReaction,
  type PromiseRecord,
} from "../promises/index.ts";
import {
  createConstructorObject,
  createObject,
  createDataProperty,
  createShapedPromiseObject,
  createShapedSharedSourceFunction,
  createSharedCallableRareSlots,
  ensureRareSlots,
  promiseData,
  getProperty,
  defineOwnProperty,
  type ObjectCall,
  type ObjectHooks,
  type ObjectRegisterEntry,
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
  builtinExecutionContext,
  builtinFunctionMetadata,
  builtinFunction,
  builtinRegisterFunction,
  builtinProperty,
  createBuiltinWithRegisterEntry,
} from "./intrinsics.ts";
import { callObject, isCallableObject } from "./call.ts";
import {
  callRegisterObjectValue,
  viewObjectValue,
  getObjectValueProperty,
} from "./values.ts";
import { createPromiseObject, createScriptPromiseHooks } from "./promises.ts";
import {
  hasDefaultPromiseSpecies,
  newPromiseCapability,
  promiseResolve,
} from "./promise-capability.ts";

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
  const delegatedResolveCall: ObjectCall<unknown> = (): unknown => {
    throw "DELEGATED_LIST_CALL_INVARIANT";
  };
  const resolveRegisterEntry: ObjectRegisterEntry<unknown> = {
    context: builtinExecutionContext(realm),
    scriptInvoke: undefined,
    constructible: false,
    ignoresSecondArg: false,
    cold: {
      traceName: "",
      callerPolicy: "opaque",
      forwardingTag: 0,
      keepsCallerScript: true,
      invokeWide: undefined,
      invoke: (callee, _receiver, _newTarget, count, first): unknown => {
        const fn = viewObjectValue(callee, realm.objectPrototype);
        const target = fn?.internalPromiseData;
        if (
          target !== undefined &&
          (target.flags & promiseFlagResolved) === 0
        ) {
          target.flags |= promiseFlagResolved;
          const val = count > 0 ? first : undefined;
          if (
            target.firstReaction === undefined &&
            target.fastDerived === undefined &&
            target.asyncInfo === undefined &&
            (val === undefined ||
              val === null ||
              typeof val === "number" ||
              typeof val === "string" ||
              typeof val === "boolean")
          ) {
            target.result = val;
            target.flags =
              (target.flags & ~promiseStateMask) | promiseStateFulfilled;
            return undefined;
          }
          resolvePromiseDirect<unknown>(target, val, protocol, undefined);
        }
        return undefined;
      },
      listInvoke: (_receiver, args, callee, _newTarget): unknown => {
        const fn = viewObjectValue(callee, realm.objectPrototype);
        const target = fn?.internalPromiseData;
        if (
          target !== undefined &&
          (target.flags & promiseFlagResolved) === 0
        ) {
          target.flags |= promiseFlagResolved;
          resolvePromiseDirect<unknown>(target, args[0], protocol, undefined);
        }
        return undefined;
      },
      constructInvoke: undefined,
    },
  };
  const rejectRegisterEntry: ObjectRegisterEntry<unknown> = {
    context: builtinExecutionContext(realm),
    scriptInvoke: undefined,
    constructible: false,
    ignoresSecondArg: false,
    cold: {
      traceName: "",
      callerPolicy: "opaque",
      forwardingTag: 0,
      keepsCallerScript: true,
      invokeWide: undefined,
      invoke: (callee, _receiver, _newTarget, count, first): unknown => {
        const fn = viewObjectValue(callee, realm.objectPrototype);
        const target = fn?.internalPromiseData;
        if (
          target !== undefined &&
          (target.flags & promiseFlagResolved) === 0
        ) {
          target.flags |= promiseFlagResolved;
          rejectPromiseDirect<unknown>(
            target,
            count > 0 ? first : undefined,
            protocol,
          );
        }
        return undefined;
      },
      listInvoke: (_receiver, args, callee, _newTarget): unknown => {
        const fn = viewObjectValue(callee, realm.objectPrototype);
        const target = fn?.internalPromiseData;
        if (
          target !== undefined &&
          (target.flags & promiseFlagResolved) === 0
        ) {
          target.flags |= promiseFlagResolved;
          rejectPromiseDirect<unknown>(target, args[0], protocol);
        }
        return undefined;
      },
      constructInvoke: undefined,
    },
  };
  const sharedResolveRare = createSharedCallableRareSlots(
    delegatedResolveCall,
    realm.functionPrototype.internalRareSlots?.internalExecutionContext,
    resolveRegisterEntry,
    "",
  );
  const sharedRejectRare = createSharedCallableRareSlots(
    delegatedResolveCall,
    realm.functionPrototype.internalRareSlots?.internalExecutionContext,
    rejectRegisterEntry,
    "",
  );
  function constructPromise(
    executor: unknown,
    newTarget: unknown,
  ): OrdinaryObject<ScriptPropertyKey, unknown> {
    const executorObj = viewObjectValue(executor, realm.objectPrototype);
    if (!isCallableObject<ScriptPropertyKey, unknown>(executorObj))
      return typeError();
    let promise: OrdinaryObject<ScriptPropertyKey, unknown>;
    let record: PromiseRecord<unknown>;
    const fastShape =
      newTarget === constructor && !realm.agent.asyncHooksActive
        ? realm.promiseObjectShape
        : undefined;
    if (fastShape !== undefined) {
      record = createPromiseRecord<unknown>(undefined, undefined);
      promise = createShapedPromiseObject(
        realm.promisePrototype,
        fastShape,
        record,
      );
    } else {
      const prototype =
        newTarget === constructor
          ? realm.promisePrototype
          : constructorPrototype(newTarget, "promise", realm, hooks);
      promise = createPromiseObject(prototype, realm);
      const found = promiseData(promise);
      if (found === undefined) throw "PROMISE_ALLOCATION_INVARIANT";
      record = found;
      initializePromise<unknown>(record, protocol);
    }
    const fnShape = realm.builtinFunctionShape;
    const resolve =
      fnShape !== undefined
        ? createShapedSharedSourceFunction(
            fnShape,
            realm.builtinFunctionFlags,
            1,
            "",
            sharedResolveRare,
          )
        : createBuiltinWithRegisterEntry(
            realm,
            "",
            1,
            delegatedResolveCall,
            resolveRegisterEntry,
            hooks,
          );
    resolve.internalPromiseData = record;
    const execReg = executorObj?.internalRareSlots?.internalRegisterCall;
    const ignoresSecond = execReg !== undefined && execReg.ignoresSecondArg;
    let reject: unknown = undefined;
    if (!ignoresSecond) {
      const rejectFn =
        fnShape !== undefined
          ? createShapedSharedSourceFunction(
              fnShape,
              realm.builtinFunctionFlags,
              1,
              "",
              sharedRejectRare,
            )
          : createBuiltinWithRegisterEntry(
              realm,
              "",
              1,
              delegatedResolveCall,
              rejectRegisterEntry,
              hooks,
            );
      rejectFn.internalPromiseData = record;
      reject = rejectFn;
    }
    try {
      const scriptInvoke = execReg?.scriptInvoke;
      const runScript = realm.agent.invokeScriptEntry;
      const active = realm.agent.activeContext;
      if (
        execReg !== undefined &&
        scriptInvoke !== undefined &&
        runScript !== undefined &&
        active !== undefined &&
        active.realm === execReg.context.realm &&
        active.scriptOrModule === execReg.context.scriptOrModule
      ) {
        runScript(
          scriptInvoke,
          executor,
          undefined,
          ignoresSecond ? 1 : 2,
          resolve,
          reject,
        );
      } else {
        callRegisterObjectValue(
          realm,
          ignoresSecond ? 1 : 2,
          executor,
          undefined,
          resolve,
          reject,
        );
      }
    } catch (error) {
      if ((record.flags & promiseFlagResolved) === 0) {
        record.flags |= promiseFlagResolved;
        rejectPromiseDirect<unknown>(
          record,
          rejectEngineAbort(realm, error),
          protocol,
        );
      }
    }
    return promise;
  }
  const constructor: OrdinaryObject<ScriptPropertyKey, unknown> =
    createConstructorObject<ScriptPropertyKey, unknown>(
      realm.functionPrototype,
      (receiver, args): unknown => typeError(),
      (args, newTarget): unknown => constructPromise(args[0], newTarget),
    );
  ensureRareSlots<ScriptPropertyKey, unknown>(
    constructor,
  ).internalRegisterCall = {
    context: builtinExecutionContext(realm),
    scriptInvoke: undefined,
    constructible: true,
    ignoresSecondArg: false,
    cold: {
      traceName: "Promise",
      callerPolicy: "opaque",
      forwardingTag: 0,
      keepsCallerScript: true,
      invoke: undefined,
      invokeWide: undefined,
      listInvoke: undefined,
      constructInvoke: (_callee, newTarget, count, first): unknown =>
        constructPromise(count > 0 ? first : undefined, newTarget),
    },
  };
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
  realm.promiseSpeciesGetter = species;
  function performThen(
    receiver: unknown,
    onFulfilled: unknown,
    onRejected: unknown,
  ): unknown {
    const promise = viewObjectValue(receiver, realm.objectPrototype);
    if (promise === undefined) return typeError();
    const record = promiseData(promise);
    if (record === undefined) return typeError();
    const selected = hasDefaultPromiseSpecies(promise, realm)
      ? constructor
      : speciesConstructor(promise, constructor, realm, hooks);
    if (selected === constructor) {
      const fastShape = !realm.agent.asyncHooksActive
        ? realm.promiseObjectShape
        : undefined;
      if (
        fastShape !== undefined &&
        (record.flags & promiseStateMask) === promiseStatePending
      ) {
        const derivedRecord = createPromiseRecord<unknown>(
          undefined,
          undefined,
        );
        const derived = createShapedPromiseObject(
          realm.promisePrototype,
          fastShape,
          derivedRecord,
        );
        const asyncContext = realm.agent.asyncContext;
        const rejected =
          onRejected !== undefined &&
          isCallableObject<ScriptPropertyKey, unknown>(
            viewObjectValue(onRejected, realm.objectPrototype),
          )
            ? onRejected
            : undefined;
        const fulfilled =
          onFulfilled !== undefined &&
          isCallableObject<ScriptPropertyKey, unknown>(
            viewObjectValue(onFulfilled, realm.objectPrototype),
          )
            ? onFulfilled
            : undefined;
        if (
          asyncContext === undefined &&
          rejected === undefined &&
          record.fastDerived === undefined &&
          record.firstReaction === undefined
        ) {
          record.fastFulfilled = fulfilled;
          record.fastDerived = derivedRecord;
          record.flags |= promiseFlagHandled;
          return derived;
        }
        const reaction: PromiseReaction<unknown> = {
          source: record,
          onFulfilled: fulfilled,
          derived: derivedRecord,
          cold:
            asyncContext === undefined && rejected === undefined
              ? undefined
              : {
                  asyncContext,
                  onRejected: rejected,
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
      const derived = createPromiseObject(realm.promisePrototype, realm);
      const derivedRecord = promiseData(derived);
      if (derivedRecord === undefined) throw "PROMISE_ALLOCATION_INVARIANT";
      performDerivedPromiseThen<unknown>(
        record,
        onFulfilled,
        onRejected,
        derivedRecord,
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
  realm.promiseThen = then;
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
      const rejected = createPromiseObject(realm.promisePrototype, realm);
      const record = promiseData(rejected);
      if (record === undefined) throw "PROMISE_ALLOCATION_INVARIANT";
      initializePromise<unknown>(record, protocol);
      rejectOwnedPromise<unknown>(record, reason, protocol);
      return rejected;
    }
    const capability = newPromiseCapability(receiver, realm, hooks);
    capability.reject(reason);
    return capability.promise;
  }
  const resolveMethod = builtinRegisterFunction(
    realm.functionPrototype,
    realm,
    "resolve",
    1,
    (receiver, args): unknown =>
      promiseResolve(receiver, args[0], realm, hooks),
    (callee, receiver, newTarget, count, first, second): unknown => {
      const val = count > 0 ? first : undefined;
      if (
        receiver === constructor &&
        !realm.agent.asyncHooksActive &&
        (val === undefined ||
          val === null ||
          typeof val === "number" ||
          typeof val === "string" ||
          typeof val === "boolean")
      ) {
        const shape = realm.promiseObjectShape;
        if (shape !== undefined) {
          return createShapedPromiseObject(
            realm.promisePrototype,
            shape,
            createFulfilledPromiseRecord<unknown>(undefined, val),
          );
        }
      }
      return promiseResolve(receiver, val, realm, hooks);
    },
    hooks,
  );
  realm.promiseResolve = resolveMethod;
  builtinProperty(constructor, "resolve", resolveMethod, true, true, hooks);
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
