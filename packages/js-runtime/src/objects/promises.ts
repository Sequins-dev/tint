import {
  createFulfilledPromiseRecord,
  createPromiseRecord,
  runPromiseReactionJob,
  type PromiseReaction,
  type PromiseRecord,
  type PromiseHooks,
  type PromiseCompletion,
  type PromiseResolvingFunctions,
} from "../promises/index.ts";
import {
  createShapedPromiseObject,
  createSizedObject,
  createSizedObjectWithRoot,
  ensureRareSlots,
  getProperty,
  objectFlagDictionary,
  type OrdinaryObject,
  type ObjectHooks,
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
      return createShapedPromiseObject(
        prototype,
        shape,
        createPromiseRecord<unknown>(undefined, undefined),
      );
    }
    const promise = createSizedObject(prototype, 0);
    if (
      (promise.internalFlags & objectFlagDictionary) === 0 &&
      promise.internalShape !== undefined
    )
      realm.promiseObjectShape = promise.internalShape;
    ensureRareSlots<ScriptPropertyKey, unknown>(promise).internalPromiseData =
      createPromiseRecord<unknown>(promise, undefined);
    return promise;
  }
  const promise = createSizedObject(prototype, 0);
  ensureRareSlots<ScriptPropertyKey, unknown>(promise).internalPromiseData =
    createPromiseRecord<unknown>(promise, undefined);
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
      return createShapedPromiseObject(
        prototype,
        shape,
        createFulfilledPromiseRecord<unknown>(undefined, value),
      );
    }
    const promise = createSizedObject(prototype, 0);
    if (
      (promise.internalFlags & objectFlagDictionary) === 0 &&
      promise.internalShape !== undefined
    )
      realm.promiseObjectShape = promise.internalShape;
    ensureRareSlots<ScriptPropertyKey, unknown>(promise).internalPromiseData =
      createFulfilledPromiseRecord<unknown>(promise, value);
    return promise;
  }
  const promise = createSizedObject(prototype, 0);
  ensureRareSlots<ScriptPropertyKey, unknown>(promise).internalPromiseData =
    createFulfilledPromiseRecord<unknown>(promise, value);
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
    const reg = callback.internalRegisterCall;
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
      const entry = obj?.internalRegisterCall;
      const scriptInvoke = entry?.scriptInvoke;
      const runScript = realm.agent.invokeScriptEntry;
      const active = realm.agent.activeContext;
      if (
        entry !== undefined &&
        scriptInvoke !== undefined &&
        runScript !== undefined &&
        active !== undefined &&
        active.realm === entry.context.realm &&
        active.scriptOrModule === entry.context.scriptOrModule
      )
        return runScript(scriptInvoke, handler, undefined, 1, value, undefined);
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
        agent.registries.length !== 0 ||
        agent.activeContext !== queue.fastContext
      )
        return false;
      const targetAsync = reaction.asyncContext ?? agent.asyncContext;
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
      promise.asyncId = asyncId;
      promise.triggerAsyncId = triggerAsyncId;
      const dispatcher = agent.asyncHookDispatcher;
      if (dispatcher !== undefined)
        dispatcher.init(asyncId, "PROMISE", triggerAsyncId, promise.promise);
    },
    onPromiseResolve: (promise): void => {
      const agent = realm.agent;
      if (!agent.asyncHooksActive) return;
      const dispatcher = agent.asyncHookDispatcher;
      if (dispatcher !== undefined) dispatcher.promiseResolve(promise.asyncId);
    },
    runPromiseReaction: (promise, action): void => {
      const agent = realm.agent;
      const prevAsyncId = agent.executionAsyncId;
      const prevTriggerId = agent.triggerAsyncId;
      const prevResource = agent.executionAsyncResource;
      agent.executionAsyncId = promise.asyncId;
      agent.triggerAsyncId = promise.triggerAsyncId;
      agent.executionAsyncResource = promise.promise;
      const dispatcher = agent.asyncHooksActive
        ? agent.asyncHookDispatcher
        : undefined;
      if (dispatcher !== undefined) dispatcher.before(promise.asyncId);
      try {
        action();
      } finally {
        const afterDispatcher = agent.asyncHooksActive
          ? agent.asyncHookDispatcher
          : undefined;
        if (afterDispatcher !== undefined)
          afterDispatcher.after(promise.asyncId);
        agent.executionAsyncId = prevAsyncId;
        agent.triggerAsyncId = prevTriggerId;
        agent.executionAsyncResource = prevResource;
      }
    },
  };
  function runReaction(reaction: PromiseReaction<unknown>): void {
    runPromiseReactionJob<unknown>(reaction, protocol);
  }
  return protocol;
}
