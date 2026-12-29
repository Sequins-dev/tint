import {
  createFulfilledPromiseRecord,
  createPromiseRecord,
  promiseFlagHandled,
  promiseFlagResolved,
  promiseStateFulfilled,
  promiseStateMask,
  promiseStatePending,
  rejectOwnedPromise,
  resolveOwnedPromise,
  runPromiseReactionJob,
  type PromiseReaction,
  type PromiseRecord,
  type PromiseHooks,
  type PromiseCompletion,
  type PromiseResolvingFunctions,
} from "../promises/index.ts";
import {
  allocShapedPromiseShell,
  createSizedObject,
  createSizedObjectWithRoot,
  getProperty,
  objectFlagDictionary,
  setPromiseData,
  type OrdinaryObject,
  type ObjectHooks,
  type ObjectScriptCall,
} from "./operations.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import {
  createRuntimeError,
  rejectEngineAbort,
  type ErrorRealm,
} from "./errors.ts";
import { builtinRegisterFunction } from "./intrinsics.ts";
import { isCallableObject } from "./call.ts";
import { callRegisterObjectValue, viewObjectValue } from "./values.ts";
import {
  enqueueScriptJobDirect,
  enqueueScriptJobWithContext,
  enqueueScriptReaction,
} from "./jobs.ts";
import { getFunctionRealm } from "./function-realms.ts";

export interface ScriptResolvingFunctions {
  readonly resolve: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly reject: OrdinaryObject<ScriptPropertyKey, unknown>;
}

/** Only actual Promise allocations carry the private brand; prototypes do not.
 * Promises rarely get own properties, so they reserve no inline slots. */
export function createPromiseObject(
  prototype: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm?: ErrorRealm,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  if (realm !== undefined && prototype === realm.promisePrototype) {
    const shape = realm.promiseObjectShape;
    if (shape !== undefined) {
      const promise = allocShapedPromiseShell(shape);
      promise.internalPromiseData = createPromiseRecord<unknown>(
        promise,
        undefined,
      );
      return promise;
    }
    const promise = createSizedObject(prototype, 0);
    if (
      (promise.internalFlags & objectFlagDictionary) === 0 &&
      promise.internalShape !== undefined
    )
      realm.promiseObjectShape = promise.internalShape;
    setPromiseData(promise, createPromiseRecord<unknown>(promise, undefined));
    return promise;
  }
  const promise = createSizedObject(prototype, 0);
  setPromiseData(promise, createPromiseRecord<unknown>(promise, undefined));
  return promise;
}

/** Allocate a Promise that is already fulfilled (no pending->fulfilled transition). */
export function createFulfilledPromiseObject(
  prototype: OrdinaryObject<ScriptPropertyKey, unknown>,
  value: unknown,
  realm?: ErrorRealm,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  if (realm !== undefined && prototype === realm.promisePrototype) {
    const shape = realm.promiseObjectShape;
    if (shape !== undefined) {
      const promise = allocShapedPromiseShell(shape);
      promise.internalPromiseData = createFulfilledPromiseRecord<unknown>(
        promise,
        value,
      );
      return promise;
    }
    const promise = createSizedObject(prototype, 0);
    if (
      (promise.internalFlags & objectFlagDictionary) === 0 &&
      promise.internalShape !== undefined
    )
      realm.promiseObjectShape = promise.internalShape;
    setPromiseData(
      promise,
      createFulfilledPromiseRecord<unknown>(promise, value),
    );
    return promise;
  }
  const promise = createSizedObject(prototype, 0);
  setPromiseData(
    promise,
    createFulfilledPromiseRecord<unknown>(promise, value),
  );
  return promise;
}

export function createScriptResolvingFunctions(
  functions: PromiseResolvingFunctions<unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): ScriptResolvingFunctions {
  return {
    resolve: builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "",
      1,
      (receiver, args): unknown => {
        functions.resolve(args[0]);
        return undefined;
      },
      (callee, receiver, newTarget, count, first, second): unknown => {
        functions.resolve(count > 0 ? first : undefined);
        return undefined;
      },
      hooks,
    ),
    reject: builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "",
      1,
      (receiver, args): unknown => {
        functions.reject(args[0]);
        return undefined;
      },
      (callee, receiver, newTarget, count, first, second): unknown => {
        functions.reject(count > 0 ? first : undefined);
        return undefined;
      },
      hooks,
    ),
  };
}

/** Adapt the representation-independent protocol to ordinary Script operations.
 * Resolution functions and thenable jobs can execute in different realms; errors
 * and fresh resolving functions use the currently entered realm in that agent. */
export function createScriptPromiseHooks(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  rejectionTracker: (
    promise: PromiseRecord<unknown>,
    operation: "reject" | "handle",
  ) => void,
): PromiseHooks<unknown> {
  function currentRealm(): ErrorRealm {
    const active = realm.agent.activeContext;
    return active === undefined ? realm : active.realm;
  }
  /** NewPromiseReactionJob/NewPromiseResolveThenableJob: GetFunctionRealm
   * follows bound and callable Proxy targets; a revoked Proxy falls back to the
   * realm current at enqueue. Built-ins without a realm context also resolve
   * to that current realm. */
  function jobRealm(
    callback: OrdinaryObject<ScriptPropertyKey, unknown>,
  ): ErrorRealm {
    const reg = callback.internalRareSlots?.internalRegisterCall;
    if (reg !== undefined) return reg.context.realm;
    try {
      return getFunctionRealm(callback, realm);
    } catch {
      return currentRealm();
    }
  }
  function typeError(): unknown {
    return createRuntimeError(currentRealm(), "type");
  }
  function invokeRegister(
    method: unknown,
    receiver: unknown,
    count: number,
    first: unknown,
    second: unknown,
  ): PromiseCompletion<unknown> {
    try {
      return {
        kind: "normal",
        value: callRegisterObjectValue(
          currentRealm(),
          count,
          method,
          receiver,
          first,
          second,
        ),
      };
    } catch (value) {
      return { kind: "throw", value: rejectEngineAbort(currentRealm(), value) };
    }
  }
  const protocol: PromiseHooks<unknown> = {
    sameValue: hooks.sameValue,
    isObject: (value): boolean =>
      viewObjectValue(value, realm.objectPrototype) !== undefined,
    isCallable: (value): boolean =>
      isCallableObject<ScriptPropertyKey, unknown>(
        viewObjectValue(value, realm.objectPrototype),
      ),
    getThen: (value): PromiseCompletion<unknown> => {
      try {
        const object = viewObjectValue(value, realm.objectPrototype);
        if (object === undefined) return { kind: "throw", value: typeError() };
        return {
          kind: "normal",
          value: getProperty<ScriptPropertyKey, unknown>(
            object,
            "then",
            value,
            hooks,
          ),
        };
      } catch (value) {
        return {
          kind: "throw",
          value: rejectEngineAbort(currentRealm(), value),
        };
      }
    },
    callThen: (method, receiver, functions): PromiseCompletion<unknown> => {
      const pair = createScriptResolvingFunctions(
        functions,
        currentRealm(),
        hooks,
      );
      return invokeRegister(method, receiver, 2, pair.resolve, pair.reject);
    },
    callHandler: (handler, value): PromiseCompletion<unknown> =>
      invokeRegister(handler, undefined, 1, value, undefined),
    callHandlerRaw: (handler, value): unknown => {
      const obj = viewObjectValue(handler, realm.objectPrototype);
      const entry = obj?.internalRareSlots?.internalRegisterCall;
      const scriptInvoke = entry?.scriptInvoke;
      const runScript1 = realm.agent.invokeScriptEntry1;
      const active = realm.agent.activeContext;
      if (
        entry !== undefined &&
        scriptInvoke !== undefined &&
        runScript1 !== undefined &&
        active !== undefined &&
        active.realm === entry.context.realm &&
        active.scriptOrModule === entry.context.scriptOrModule
      )
        return runScript1(scriptInvoke, handler, undefined, value);
      return callRegisterObjectValue(
        active === undefined ? realm : active.realm,
        1,
        handler,
        undefined,
        value,
        undefined,
      );
    },
    typeError,
    captureAsyncContext: () => realm.agent.asyncContext,
    enqueue: (job, callback, asyncContext): void => {
      const object = viewObjectValue(callback, realm.objectPrototype);
      const targetAsync = asyncContext ?? realm.agent.asyncContext;
      if (object === undefined) {
        enqueueScriptJobWithContext(realm.agent, job, undefined, targetAsync);
      } else {
        enqueueScriptJobDirect(realm.agent, job, jobRealm(object), targetAsync);
      }
    },
    enqueueReaction: (reaction, callback, asyncContext): void => {
      const object = viewObjectValue(callback, realm.objectPrototype);
      enqueueScriptReaction(
        realm.agent,
        runReaction,
        reaction,
        object === undefined ? undefined : jobRealm(object),
        asyncContext ?? realm.agent.asyncContext,
      );
    },
    canContinueReaction: (reaction, callback): boolean => {
      const agent = realm.agent;
      const queue = agent.jobs;
      if (
        !queue.fastActive ||
        queue.fastHasJob ||
        queue.head !== undefined ||
        agent.keptAlive.length !== 0 ||
        agent.activeContext !== queue.fastContext
      )
        return false;
      const targetAsync = reaction?.cold?.asyncContext ?? agent.asyncContext;
      if (targetAsync !== queue.fastAsyncContext) return false;
      const object = viewObjectValue(callback, realm.objectPrototype);
      const targetRealm = object === undefined ? undefined : jobRealm(object);
      return targetRealm !== undefined && targetRealm === queue.fastRealm;
    },
    rejectionTracker,
    checkRejection: (reason): unknown =>
      rejectEngineAbort(currentRealm(), reason),
    onPromiseInit: (promise): void => {
      const agent = realm.agent;
      if (!agent.asyncHooksActive) return;
      const asyncId = agent.nextAsyncId++;
      const triggerAsyncId = agent.executionAsyncId;
      promise.asyncInfo = { asyncId, triggerAsyncId };
      const dispatcher = agent.asyncHookDispatcher;
      if (dispatcher !== undefined)
        dispatcher.init(asyncId, "PROMISE", triggerAsyncId, promise.promise);
    },
    onPromiseResolve: (promise): void => {
      const agent = realm.agent;
      if (!agent.asyncHooksActive) return;
      const asyncInfo = promise.asyncInfo;
      if (asyncInfo === undefined) return;
      const dispatcher = agent.asyncHookDispatcher;
      if (dispatcher !== undefined)
        dispatcher.promiseResolve(asyncInfo.asyncId);
    },
    runPromiseReaction: (promise, action): void => {
      const asyncInfo = promise.asyncInfo;
      if (asyncInfo === undefined) {
        action();
        return;
      }
      const agent = realm.agent;
      const prevAsyncId = agent.executionAsyncId;
      const prevTriggerId = agent.triggerAsyncId;
      const prevResource = agent.executionAsyncResource;
      agent.executionAsyncId = asyncInfo.asyncId;
      agent.triggerAsyncId = asyncInfo.triggerAsyncId;
      agent.executionAsyncResource = promise.promise;
      const dispatcher = agent.asyncHooksActive
        ? agent.asyncHookDispatcher
        : undefined;
      if (dispatcher !== undefined) dispatcher.before(asyncInfo.asyncId);
      try {
        action();
      } finally {
        const afterDispatcher = agent.asyncHooksActive
          ? agent.asyncHookDispatcher
          : undefined;
        if (afterDispatcher !== undefined)
          afterDispatcher.after(asyncInfo.asyncId);
        agent.executionAsyncId = prevAsyncId;
        agent.triggerAsyncId = prevTriggerId;
        agent.executionAsyncResource = prevResource;
      }
    },
  };
  function runReaction(initial: PromiseReaction<unknown>): void {
    const agent = realm.agent;
    const runScript1 = agent.invokeScriptEntry1;
    if (runScript1 === undefined) {
      runPromiseReactionJob<unknown>(initial, protocol);
      return;
    }
    const queue = agent.jobs;
    let reaction: PromiseReaction<unknown> | undefined = initial;
    let fastSource: PromiseRecord<unknown> = initial.source;
    let fastHandler: unknown = undefined;
    let fastDerivedTarget: PromiseRecord<unknown> | undefined = undefined;
    let fastValue: unknown = undefined;
    let cachedHandler: unknown = undefined;
    let cachedScriptInvoke: ObjectScriptCall<unknown> | undefined = undefined;
    let cachedContext = agent.activeContext;
    let cachedRealm: ErrorRealm | undefined = undefined;
    for (;;) {
      let promise: PromiseRecord<unknown>;
      let handler: unknown;
      let derived: PromiseRecord<unknown> | undefined;
      let value: unknown;
      if (reaction !== undefined) {
        promise = reaction.source;
        if (
          promise.asyncInfo !== undefined ||
          reaction.cold !== undefined ||
          (promise.flags & promiseStateMask) !== promiseStateFulfilled ||
          reaction.onFulfilled === undefined
        ) {
          runPromiseReactionJob<unknown>(reaction, protocol);
          return;
        }
        handler = reaction.onFulfilled;
        derived = reaction.derived;
        value = promise.result;
      } else {
        promise = fastSource;
        handler = fastHandler;
        derived = fastDerivedTarget;
        value = fastValue;
        if (handler === undefined) {
          if (derived !== undefined)
            resolveOwnedPromise<unknown>(derived, value, protocol);
          return;
        }
      }
      const active = agent.activeContext;
      if (active === undefined) {
        runPromiseReactionJob<unknown>(
          reaction ?? {
            source: promise,
            onFulfilled: handler,
            derived,
            cold: undefined,
            next: undefined,
          },
          protocol,
        );
        return;
      }
      let scriptInvoke: ObjectScriptCall<unknown> | undefined =
        cachedScriptInvoke;
      if (
        handler !== cachedHandler ||
        scriptInvoke === undefined ||
        active !== cachedContext
      ) {
        const obj = viewObjectValue(handler, realm.objectPrototype);
        const entry = obj?.internalRareSlots?.internalRegisterCall;
        scriptInvoke = entry?.scriptInvoke;
        if (
          entry === undefined ||
          scriptInvoke === undefined ||
          active.realm !== entry.context.realm ||
          active.scriptOrModule !== entry.context.scriptOrModule
        ) {
          runPromiseReactionJob<unknown>(
            reaction ?? {
              source: promise,
              onFulfilled: handler,
              derived,
              cold: undefined,
              next: undefined,
            },
            protocol,
          );
          return;
        }
        cachedHandler = handler;
        cachedScriptInvoke = scriptInvoke;
        cachedContext = active;
        cachedRealm = entry.context.realm;
      }
      let result: unknown;
      try {
        result = runScript1(scriptInvoke, handler, undefined, value);
      } catch (reason) {
        const checked = rejectEngineAbort(currentRealm(), reason);
        if (derived !== undefined)
          rejectOwnedPromise<unknown>(derived, checked, protocol);
        else if (reaction !== undefined) {
          const cap = reaction.cold?.capability;
          if (cap !== undefined) cap.reject(checked);
        }
        return;
      }
      const derivedFlags = derived !== undefined ? derived.flags : -1;
      const derivedPendingHandled = derivedFlags === promiseFlagHandled;
      if (
        derived !== undefined &&
        (derivedPendingHandled || derivedFlags === promiseStatePending) &&
        derived.asyncInfo === undefined &&
        (result === undefined ||
          result === null ||
          typeof result === "number" ||
          typeof result === "string" ||
          typeof result === "boolean")
      ) {
        derived.flags = derivedPendingHandled
          ? promiseFlagHandled | promiseFlagResolved | promiseStateFulfilled
          : promiseFlagResolved | promiseStateFulfilled;
        const nextFastDerived = derived.fastDerived;
        const nextFastFulfilled: unknown =
          nextFastDerived !== undefined ? derived.result : undefined;
        derived.result = result;
        let nextReaction: PromiseReaction<unknown> | undefined =
          derived.firstReaction;
        if (nextFastDerived !== undefined) {
          derived.fastDerived = undefined;
          if (
            nextReaction === undefined &&
            queue.fastActive &&
            !queue.fastHasJob &&
            queue.head === undefined &&
            agent.keptAlive.length === 0 &&
            agent.activeContext === queue.fastContext &&
            agent.asyncContext === queue.fastAsyncContext
          ) {
            let targetRealm: ErrorRealm | undefined;
            if (nextFastFulfilled === cachedHandler) {
              targetRealm = cachedRealm;
            } else {
              const nextObj = viewObjectValue(
                nextFastFulfilled,
                realm.objectPrototype,
              );
              const nextRare = nextObj?.internalRareSlots;
              const nextEntry = nextRare?.internalRegisterCall;
              const nextInvoke = nextEntry?.scriptInvoke;
              targetRealm =
                nextEntry !== undefined
                  ? nextEntry.context.realm
                  : nextObj === undefined
                    ? undefined
                    : jobRealm(nextObj);
              if (
                nextEntry !== undefined &&
                nextInvoke !== undefined &&
                active.realm === nextEntry.context.realm &&
                active.scriptOrModule === nextEntry.context.scriptOrModule
              ) {
                cachedHandler = nextFastFulfilled;
                cachedScriptInvoke = nextInvoke;
                cachedContext = active;
                cachedRealm = targetRealm;
              }
            }
            if (targetRealm !== undefined && targetRealm === queue.fastRealm) {
              reaction = undefined;
              fastSource = derived;
              fastHandler = nextFastFulfilled;
              fastDerivedTarget = nextFastDerived;
              fastValue = result;
              continue;
            }
          }
          const nextObj = viewObjectValue(
            nextFastFulfilled,
            realm.objectPrototype,
          );
          enqueueScriptReaction(
            agent,
            runReaction,
            {
              source: derived,
              onFulfilled: nextFastFulfilled,
              derived: nextFastDerived,
              cold: undefined,
              next: undefined,
            },
            nextObj === undefined ? undefined : jobRealm(nextObj),
            agent.asyncContext,
          );
        }
        if (nextReaction !== undefined) {
          derived.firstReaction = undefined;
          derived.lastReaction = undefined;
          while (nextReaction !== undefined) {
            const after: PromiseReaction<unknown> | undefined =
              nextReaction.next;
            nextReaction.next = undefined;
            const nextCb = nextReaction.onFulfilled;
            const nextObj = viewObjectValue(nextCb, realm.objectPrototype);
            enqueueScriptReaction(
              agent,
              runReaction,
              nextReaction,
              nextObj === undefined ? undefined : jobRealm(nextObj),
              nextReaction.cold?.asyncContext ?? agent.asyncContext,
            );
            nextReaction = after;
          }
        }
        return;
      }
      if (derived !== undefined)
        resolveOwnedPromise<unknown>(derived, result, protocol);
      else if (reaction !== undefined) {
        const cap = reaction.cold?.capability;
        if (cap !== undefined) cap.resolve(result);
      }
      return;
    }
  }
  return protocol;
}
