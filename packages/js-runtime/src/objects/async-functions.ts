import {
  initializePromise,
  rejectOwnedPromise,
  resolveOwnedPromise,
  type PromiseResolvingFunctions,
  type PromiseHooks,
} from "../promises/index.ts";
import type { GeneratorResumeKind } from "../iterators/index.ts";
import type { GeneratorContinuation } from "./generators.ts";
import { awaitScriptValue } from "./await.ts";
import { createPromiseObject, createScriptPromiseHooks } from "./promises.ts";
import {
  createCallableObject,
  promiseData,
  type OrdinaryObject,
  type ObjectHooks,
} from "./operations.ts";
import { builtinProperty } from "./intrinsics.ts";
import { createSourceExecutionContext } from "./jobs.ts";
import { makeMethod } from "./methods.ts";
import type { SourceFunctionCall } from "./functions.ts";
import { rejectEngineAbort, type ErrorRealm } from "./errors.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import { primitiveContractPredicate } from "./values.ts";

type AsyncBody = (
  receiver: unknown,
  args: readonly unknown[],
  callee: unknown,
  finish: (normal: boolean, value: unknown) => void,
  protocol: PromiseHooks<unknown>,
) => void;

/** Direct call boundary for an async body proven not to suspend. */
export function createSourceAsyncFunction(
  implementation: SourceFunctionCall,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  name: string = "",
  length: number = 0,
  home: OrdinaryObject<ScriptPropertyKey, unknown> | undefined = undefined,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  return createAsyncFunction(
    (receiver, args, callee, finish, protocol): void => {
      finish(true, implementation(receiver, args, callee, undefined));
    },
    realm,
    hooks,
    name,
    length,
    home,
    undefined,
  );
}

/** Dynamic async bodies can supply a carrier-owned promise without adding
 * promise adoption jobs. Undefined selects the existing non-suspending body. */
export function createSourceAsyncDispatchFunction(
  delegate: (
    receiver: unknown,
    args: readonly unknown[],
    callee: unknown,
  ) => OrdinaryObject<ScriptPropertyKey, unknown> | undefined,
  implementation: (receiver: unknown, args: readonly unknown[]) => unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  name: string = "",
  length: number = 0,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  return createAsyncFunction(
    (receiver, args, _callee, finish, _protocol): void => {
      finish(true, implementation(receiver, args));
    },
    realm,
    hooks,
    name,
    length,
    undefined,
    delegate,
  );
}

/** Native segments use the generator continuation contract. A yield carries the
 * awaited value directly; it is not an observable iterator-result object. */
export function createSourceAsyncContinuationFunction(
  initialize: (
    receiver: unknown,
    args: readonly unknown[],
    callee: unknown,
    newTarget: unknown,
  ) => GeneratorContinuation,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  name: string = "",
  length: number = 0,
  home: OrdinaryObject<ScriptPropertyKey, unknown> | undefined = undefined,
  fulfillmentContract: number = 0,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  return createAsyncFunction(
    (receiver, args, callee, finish, protocol): void => {
      const active = realm.agent.activeContext;
      const scriptOrModule =
        active === undefined ? undefined : active.scriptOrModule;
      const initial = initialize(receiver, args, callee, undefined);
      driveAsyncContinuation(
        initial,
        finish,
        realm,
        hooks,
        protocol,
        scriptOrModule,
      );
    },
    realm,
    hooks,
    name,
    length,
    home,
    undefined,
    fulfillmentContract,
  );
}

/** Drive an existing continuation with the caller's resolving functions. This
 * keeps async functions and module execution on the same await/job protocol. */
export function runAsyncContinuation(
  initial: GeneratorContinuation,
  functions: PromiseResolvingFunctions<unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  protocol: PromiseHooks<unknown>,
  scriptOrModule: unknown,
): void {
  driveAsyncContinuation(
    initial,
    (normal, value): void => {
      if (normal) functions.resolve(value);
      else functions.reject(value);
    },
    realm,
    hooks,
    protocol,
    scriptOrModule,
  );
}

function driveAsyncContinuation(
  initial: GeneratorContinuation,
  finish: (normal: boolean, value: unknown) => void,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  protocol: PromiseHooks<unknown>,
  scriptOrModule: unknown,
): void {
  const context = { realm, scriptOrModule };
  let continuation: GeneratorContinuation | undefined = initial;
  // One pair serves every await of this call.
  const onFulfilled = (value: unknown): void => resume("next", value);
  const onRejected = (reason: unknown): void => resume("throw", reason);
  function resume(resumeKind: GeneratorResumeKind, resumeValue: unknown): void {
    const agent = realm.agent;
    const previous = agent.activeContext;
    const depth = agent.executionContextDepth;
    agent.executionContextDepth = depth + 1;
    agent.activeContext = context;
    let kind = resumeKind;
    let value = resumeValue;
    try {
      while (true) {
        const segment = continuation;
        if (segment === undefined) return;
        const outcome = segment(kind, value);
        if (outcome.kind === "return") {
          continuation = undefined;
          finish(true, outcome.value);
          return;
        }
        try {
          awaitScriptValue(
            outcome.result,
            onFulfilled,
            onRejected,
            realm,
            hooks,
            protocol,
          );
          return;
        } catch (error) {
          // Setup can fail before suspension; preserve local catch/finally.
          kind = "throw";
          value = rejectEngineAbort(realm, error);
        }
      }
    } catch (error) {
      continuation = undefined;
      finish(false, rejectEngineAbort(realm, error));
    } finally {
      agent.executionContextDepth = depth;
      agent.activeContext = previous;
    }
  }
  resume("next", undefined);
}

function createAsyncFunction(
  body: AsyncBody,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  name: string,
  length: number,
  home: OrdinaryObject<ScriptPropertyKey, unknown> | undefined,
  delegate:
    | ((
        receiver: unknown,
        args: readonly unknown[],
        callee: unknown,
      ) => OrdinaryObject<ScriptPropertyKey, unknown> | undefined)
    | undefined,
  fulfillmentContract: number = 0,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const protocol = createScriptPromiseHooks(
    realm,
    hooks,
    (promise, operation): void =>
      realm.promiseRejectionTracker(promise, operation),
  );
  const identity: { value: unknown } = { value: undefined };
  const acceptsFulfillment = primitiveContractPredicate(fulfillmentContract);
  const fn = createCallableObject<ScriptPropertyKey, unknown>(
    realm.asyncFunctionPrototype,
    (receiver, args): unknown => {
      let failed = false;
      let failure: unknown = undefined;
      try {
        if (delegate !== undefined) {
          const promise = delegate(receiver, args, identity.value);
          if (promise !== undefined) return promise;
        }
      } catch (error) {
        failed = true;
        failure = rejectEngineAbort(realm, error);
      }
      const promise = createPromiseObject(realm.promisePrototype, realm);
      const record = promiseData(promise);
      if (record === undefined) throw "ASYNC_PROMISE_INVARIANT";
      initializePromise<unknown>(record, protocol);
      const finish = (normal: boolean, value: unknown): void => {
        if (normal)
          resolveOwnedPromise<unknown>(
            record,
            value,
            protocol,
            acceptsFulfillment,
          );
        else rejectOwnedPromise<unknown>(record, value, protocol);
      };
      try {
        if (failed) finish(false, failure);
        else body(receiver, args, identity.value, finish, protocol);
      } catch (error) {
        finish(false, rejectEngineAbort(realm, error));
      }
      return promise;
    },
    createSourceExecutionContext(realm),
  );
  identity.value = fn;
  if (home !== undefined) makeMethod<ScriptPropertyKey, unknown>(fn, home);
  builtinProperty(fn, "length", length, false, true, hooks);
  builtinProperty(fn, "name", name, false, true, hooks);
  return fn;
}
