import {
  createFulfilledPromiseRecord,
  initializePromise,
  promiseFlagHandled,
  promiseStateFulfilled,
  promiseStateMask,
  rejectOwnedPromise,
  resolveOwnedPromise,
  type PromiseRecord,
  type PromiseResolvingFunctions,
  type PromiseHooks,
} from "../promises/index.ts";
import {
  runGeneratorSteps,
  type GeneratorOutcome,
  type GeneratorResumeKind,
  type GeneratorStep,
} from "../iterators/index.ts";
import type { GeneratorContinuation } from "./generators.ts";
import { awaitScriptValue } from "./await.ts";
import {
  createFulfilledPromiseObject,
  createPromiseObject,
  createScriptPromiseHooks,
} from "./promises.ts";
import {
  createCallableObject,
  createShapedPromiseObject,
  ensureRareSlots,
  promiseData,
  type OrdinaryObject,
  type ObjectHooks,
  type ObjectRegisterCall,
  type ObjectScriptCall,
} from "./operations.ts";
import { builtinProperty } from "./intrinsics.ts";
import {
  createSourceExecutionContext,
  enqueueScriptJobDirectArg,
  functionExecutionContext,
  enterExecutionName,
  leaveExecutionName,
} from "./jobs.ts";
import { hasDefaultPromiseSpecies } from "./promise-capability.ts";
import { makeMethod } from "./methods.ts";
import type { SourceFunctionCall } from "./functions.ts";
import { rejectEngineAbort, type ErrorRealm } from "./errors.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import { primitiveContractPredicate, viewObjectValue } from "./values.ts";

const emptyAsyncArgs: readonly unknown[] = [];

type AsyncBody = (
  receiver: unknown,
  args: readonly unknown[],
  callee: unknown,
  record: PromiseRecord<unknown>,
  protocol: PromiseHooks<unknown>,
  acceptsFulfillment: ((value: unknown) => boolean) | undefined,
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
  const protocol = createScriptPromiseHooks(
    realm,
    hooks,
    (promise, operation): void =>
      realm.promiseRejectionTracker(promise, operation),
  );
  const agent = realm.agent;
  let self: OrdinaryObject<ScriptPropertyKey, unknown> | undefined = undefined;
  const invokeList = (receiver: unknown, args: readonly unknown[]): unknown => {
    let result: unknown;
    try {
      result = implementation(receiver, args, self, undefined);
    } catch (error) {
      const promise = createPromiseObject(realm.promisePrototype, realm);
      const record = promiseData(promise);
      if (record === undefined) throw "ASYNC_PROMISE_INVARIANT";
      initializePromise<unknown>(record, protocol);
      rejectOwnedPromise<unknown>(
        record,
        rejectEngineAbort(realm, error),
        protocol,
      );
      return promise;
    }
    if (
      !agent.asyncHooksActive &&
      (result === undefined ||
        result === null ||
        typeof result === "number" ||
        typeof result === "string" ||
        typeof result === "boolean")
    ) {
      return createFulfilledPromiseObject(
        realm.promisePrototype,
        result,
        realm,
      );
    }
    const promise = createPromiseObject(realm.promisePrototype, realm);
    const record = promiseData(promise);
    if (record === undefined) throw "ASYNC_PROMISE_INVARIANT";
    initializePromise<unknown>(record, protocol);
    try {
      resolveOwnedPromise<unknown>(record, result, protocol, undefined);
    } catch (error) {
      rejectOwnedPromise<unknown>(
        record,
        rejectEngineAbort(realm, error),
        protocol,
      );
    }
    return promise;
  };
  const fn = createCallableObject<ScriptPropertyKey, unknown>(
    realm.asyncFunctionPrototype,
    invokeList,
    createSourceExecutionContext(realm),
  );
  const entryContext = functionExecutionContext(realm);
  ensureRareSlots<ScriptPropertyKey, unknown>(fn).internalRegisterCall = {
    context: entryContext,
    scriptInvoke: undefined,
    constructible: false,
    ignoresSecondArg: false,
    cold: {
      traceName: name,
      callerPolicy: "opaque",
      forwardingTag: 0,
      keepsCallerScript: false,
      invokeWide: undefined,
      listInvoke: undefined,
      constructInvoke: undefined,
      invoke: (
        _callee,
        receiver,
        _newTarget,
        count,
        first,
        second,
      ): unknown => {
        const trace = enterExecutionName(
          agent,
          name,
          entryContext.scriptOrModule,
        );
        try {
          const args: readonly unknown[] =
            count === 0
              ? emptyAsyncArgs
              : count === 1
                ? [first]
                : [first, second];
          return invokeList(receiver, args);
        } finally {
          leaveExecutionName(agent, trace);
        }
      },
    },
  };
  self = fn;
  if (home !== undefined) makeMethod<ScriptPropertyKey, unknown>(fn, home);
  builtinProperty(fn, "length", length, false, true, hooks);
  builtinProperty(fn, "name", name, false, true, hooks);
  return fn;
}

/** Wrap a non-suspending async function's normal return value in a fulfilled
 * Promise, fast-pathing primitives when async hooks are inactive. */
export function resolveDirectAsyncResult(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  result: unknown,
): unknown {
  if (
    !realm.agent.asyncHooksActive &&
    (typeof result === "number" ||
      result === undefined ||
      result === null ||
      typeof result === "string" ||
      typeof result === "boolean")
  ) {
    const shape = realm.promiseObjectShape;
    if (shape !== undefined) {
      return createShapedPromiseObject(
        realm.promisePrototype,
        shape,
        createFulfilledPromiseRecord<unknown>(undefined, result),
      );
    }
    return createFulfilledPromiseObject(realm.promisePrototype, result, realm);
  }
  const protocol = createScriptPromiseHooks(
    realm,
    hooks,
    (promise, operation): void =>
      realm.promiseRejectionTracker(promise, operation),
  );
  const promise = createPromiseObject(realm.promisePrototype, realm);
  const record = promiseData(promise);
  if (record === undefined) throw "ASYNC_PROMISE_INVARIANT";
  initializePromise<unknown>(record, protocol);
  try {
    resolveOwnedPromise<unknown>(record, result, protocol, undefined);
  } catch (error) {
    rejectOwnedPromise<unknown>(
      record,
      rejectEngineAbort(realm, error),
      protocol,
    );
  }
  return promise;
}

/** Wrap a non-suspending async function's thrown value in a rejected Promise. */
export function rejectDirectAsyncError(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  error: unknown,
): unknown {
  const protocol = createScriptPromiseHooks(
    realm,
    hooks,
    (promise, operation): void =>
      realm.promiseRejectionTracker(promise, operation),
  );
  const promise = createPromiseObject(realm.promisePrototype, realm);
  const record = promiseData(promise);
  if (record === undefined) throw "ASYNC_PROMISE_INVARIANT";
  initializePromise<unknown>(record, protocol);
  rejectOwnedPromise<unknown>(
    record,
    rejectEngineAbort(realm, error),
    protocol,
  );
  return promise;
}

/** Register-call boundary for a non-suspending async body with at most two
 * fixed parameters and no arguments binding (zero per-call args array). */
export function createRegisterSourceAsyncFunction(
  implementation: ObjectRegisterCall<unknown> | undefined,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  name: string = "",
  length: number = 0,
  home: OrdinaryObject<ScriptPropertyKey, unknown> | undefined = undefined,
  scriptInvoke?: ObjectScriptCall<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const agent = realm.agent;
  let self: OrdinaryObject<ScriptPropertyKey, unknown> | undefined = undefined;
  const entryContext = functionExecutionContext(realm);
  if (implementation === undefined) {
    if (scriptInvoke === undefined) throw "ASYNC_SCRIPT_INVOKE_INVARIANT";
    const invokeScript = scriptInvoke;
    const fn = createCallableObject<ScriptPropertyKey, unknown>(
      realm.asyncFunctionPrototype,
      (receiver, args): unknown =>
        invokeScript(self, receiver, undefined, args),
      createSourceExecutionContext(realm),
    );
    ensureRareSlots<ScriptPropertyKey, unknown>(fn).internalRegisterCall = {
      context: entryContext,
      scriptInvoke: invokeScript,
      constructible: false,
      ignoresSecondArg: false,
      cold: {
        traceName: name,
        callerPolicy: "opaque",
        forwardingTag: 0,
        keepsCallerScript: false,
        invokeWide: undefined,
        listInvoke: undefined,
        constructInvoke: undefined,
        invoke: (
          _callee,
          receiver,
          _newTarget,
          count,
          first,
          second,
        ): unknown => {
          const trace = enterExecutionName(
            agent,
            name,
            entryContext.scriptOrModule,
          );
          try {
            const args: readonly unknown[] =
              count === 0
                ? emptyAsyncArgs
                : count === 1
                  ? [first]
                  : [first, second];
            return invokeScript(self, receiver, undefined, args);
          } finally {
            leaveExecutionName(agent, trace);
          }
        },
      },
    };
    self = fn;
    if (home !== undefined) makeMethod<ScriptPropertyKey, unknown>(fn, home);
    builtinProperty(fn, "length", length, false, true, hooks);
    builtinProperty(fn, "name", name, false, true, hooks);
    return fn;
  }
  const registerImpl = implementation;
  const protocol = createScriptPromiseHooks(
    realm,
    hooks,
    (promise, operation): void =>
      realm.promiseRejectionTracker(promise, operation),
  );
  const invokeReg = (
    receiver: unknown,
    count: number,
    first: unknown,
    second: unknown,
  ): unknown => {
    let result: unknown;
    try {
      result = registerImpl(self, receiver, undefined, count, first, second);
    } catch (error) {
      const promise = createPromiseObject(realm.promisePrototype, realm);
      const record = promiseData(promise);
      if (record === undefined) throw "ASYNC_PROMISE_INVARIANT";
      initializePromise<unknown>(record, protocol);
      rejectOwnedPromise<unknown>(
        record,
        rejectEngineAbort(realm, error),
        protocol,
      );
      return promise;
    }
    if (
      !agent.asyncHooksActive &&
      (result === undefined ||
        result === null ||
        typeof result === "number" ||
        typeof result === "string" ||
        typeof result === "boolean")
    ) {
      return createFulfilledPromiseObject(
        realm.promisePrototype,
        result,
        realm,
      );
    }
    const promise = createPromiseObject(realm.promisePrototype, realm);
    const record = promiseData(promise);
    if (record === undefined) throw "ASYNC_PROMISE_INVARIANT";
    initializePromise<unknown>(record, protocol);
    try {
      resolveOwnedPromise<unknown>(record, result, protocol, undefined);
    } catch (error) {
      rejectOwnedPromise<unknown>(
        record,
        rejectEngineAbort(realm, error),
        protocol,
      );
    }
    return promise;
  };
  const fn = createCallableObject<ScriptPropertyKey, unknown>(
    realm.asyncFunctionPrototype,
    (receiver, args): unknown =>
      invokeReg(receiver, args.length, args[0], args[1]),
    createSourceExecutionContext(realm),
  );
  ensureRareSlots<ScriptPropertyKey, unknown>(fn).internalRegisterCall = {
    context: entryContext,
    scriptInvoke,
    constructible: false,
    ignoresSecondArg: false,
    cold: {
      traceName: name,
      callerPolicy: "opaque",
      forwardingTag: 0,
      keepsCallerScript: false,
      invokeWide: undefined,
      listInvoke: undefined,
      constructInvoke: undefined,
      invoke: (
        _callee,
        receiver,
        _newTarget,
        count,
        first,
        second,
      ): unknown => {
        const trace = enterExecutionName(
          agent,
          name,
          entryContext.scriptOrModule,
        );
        let result: unknown;
        try {
          result = registerImpl(
            self,
            receiver,
            undefined,
            count,
            first,
            second,
          );
        } catch (error) {
          leaveExecutionName(agent, trace);
          const promise = createPromiseObject(realm.promisePrototype, realm);
          const record = promiseData(promise);
          if (record === undefined) throw "ASYNC_PROMISE_INVARIANT";
          initializePromise<unknown>(record, protocol);
          rejectOwnedPromise<unknown>(
            record,
            rejectEngineAbort(realm, error),
            protocol,
          );
          return promise;
        }
        leaveExecutionName(agent, trace);
        if (
          !agent.asyncHooksActive &&
          (result === undefined ||
            result === null ||
            typeof result === "number" ||
            typeof result === "string" ||
            typeof result === "boolean")
        ) {
          const shape = realm.promiseObjectShape;
          if (shape !== undefined) {
            return createShapedPromiseObject(
              realm.promisePrototype,
              shape,
              createFulfilledPromiseRecord<unknown>(undefined, result),
            );
          }
          return createFulfilledPromiseObject(
            realm.promisePrototype,
            result,
            realm,
          );
        }
        const promise = createPromiseObject(realm.promisePrototype, realm);
        const record = promiseData(promise);
        if (record === undefined) throw "ASYNC_PROMISE_INVARIANT";
        initializePromise<unknown>(record, protocol);
        try {
          resolveOwnedPromise<unknown>(record, result, protocol, undefined);
        } catch (error) {
          rejectOwnedPromise<unknown>(
            record,
            rejectEngineAbort(realm, error),
            protocol,
          );
        }
        return promise;
      },
    },
  };
  self = fn;
  if (home !== undefined) makeMethod<ScriptPropertyKey, unknown>(fn, home);
  builtinProperty(fn, "length", length, false, true, hooks);
  builtinProperty(fn, "name", name, false, true, hooks);
  return fn;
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
    (receiver, args, _callee, record, protocol, acceptsFulfillment): void => {
      resolveOwnedPromise<unknown>(
        record,
        implementation(receiver, args),
        protocol,
        acceptsFulfillment,
      );
    },
    realm,
    hooks,
    name,
    length,
    undefined,
    delegate,
  );
}

/** Mutable step cell for suspending async functions, allowing
 * `driveAsyncContinuation` to invoke the active segment directly without an
 * intermediate wrapper closure on every `await`. */
export interface AsyncStepCell {
  step: GeneratorStep<unknown>;
}

/** Suspending async function backed by a mutable step cell. */
export function createSourceAsyncCellFunction(
  initialize: (
    receiver: unknown,
    args: readonly unknown[],
    callee: unknown,
    newTarget: unknown,
  ) => AsyncStepCell,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  name: string = "",
  length: number = 0,
  home: OrdinaryObject<ScriptPropertyKey, unknown> | undefined = undefined,
  fulfillmentContract: number = 0,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  return createAsyncFunction(
    (receiver, args, callee, record, protocol, acceptsFulfillment): void => {
      const active = realm.agent.activeContext;
      const scriptOrModule =
        active === undefined ? undefined : active.scriptOrModule;
      const cell = initialize(receiver, args, callee, undefined);
      driveAsyncContinuation(
        undefined,
        cell,
        record,
        undefined,
        acceptsFulfillment,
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
    (receiver, args, callee, record, protocol, acceptsFulfillment): void => {
      const active = realm.agent.activeContext;
      const scriptOrModule =
        active === undefined ? undefined : active.scriptOrModule;
      const initial = initialize(receiver, args, callee, undefined);
      driveAsyncContinuation(
        initial,
        undefined,
        record,
        undefined,
        acceptsFulfillment,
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
    undefined,
    undefined,
    functions,
    undefined,
    realm,
    hooks,
    protocol,
    scriptOrModule,
  );
}

function driveAsyncContinuation(
  initial: GeneratorContinuation | undefined,
  initialCell: AsyncStepCell | undefined,
  record: PromiseRecord<unknown> | undefined,
  functions: PromiseResolvingFunctions<unknown> | undefined,
  acceptsFulfillment: ((value: unknown) => boolean) | undefined,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  protocol: PromiseHooks<unknown>,
  scriptOrModule: unknown,
): void {
  const context = { realm, scriptOrModule };
  const agent = realm.agent;
  let continuation: GeneratorContinuation | undefined = initial;
  let cell: AsyncStepCell | undefined = initialCell;
  let started = false;
  function step(resumeKind: GeneratorResumeKind, resumeValue: unknown): void {
    const activeCell = cell;
    const segment = continuation;
    if (activeCell === undefined && segment === undefined) return;
    const queue = agent.jobs;
    const keptAlive = agent.keptAlive;
    const canFastInline =
      started &&
      queue.fastActive &&
      queue.fastRealm === realm &&
      queue.fastScriptOrModule === scriptOrModule;
    const prevInline = queue.fastInlineAwait;
    queue.fastInlineAwait = canFastInline;
    let kind = resumeKind;
    let value = resumeValue;
    try {
      if (activeCell !== undefined && canFastInline) {
        while (true) {
          const raw = activeCell.step(kind, value);
          if (raw.kind === "yield") {
            const awaited = raw.result;
            if (
              !agent.asyncHooksActive &&
              (typeof awaited === "number" ||
                awaited === undefined ||
                awaited === null ||
                typeof awaited === "string" ||
                typeof awaited === "boolean")
            ) {
              if (
                !queue.fastHasJob &&
                queue.head === undefined &&
                queue.fastAsyncContext === agent.asyncContext &&
                keptAlive.length === 0
              ) {
                kind = "next";
                value = awaited;
                continue;
              }
              enqueueScriptJobDirectArg(
                agent,
                onFulfilled,
                awaited,
                realm,
                agent.asyncContext,
              );
              return;
            }
            const object = viewObjectValue(awaited, realm.objectPrototype);
            if (object !== undefined) {
              const pRecord = promiseData(object);
              if (
                pRecord !== undefined &&
                pRecord.asyncInfo === undefined &&
                (pRecord.flags & promiseStateMask) === promiseStateFulfilled &&
                hasDefaultPromiseSpecies(object, realm)
              ) {
                pRecord.flags |= promiseFlagHandled;
                if (
                  !queue.fastHasJob &&
                  queue.head === undefined &&
                  queue.fastAsyncContext === agent.asyncContext &&
                  keptAlive.length === 0
                ) {
                  kind = "next";
                  value = pRecord.result;
                  continue;
                }
                enqueueScriptJobDirectArg(
                  agent,
                  onFulfilled,
                  pRecord.result,
                  realm,
                  agent.asyncContext,
                );
                return;
              }
            }
            try {
              awaitScriptValue(
                awaited,
                onFulfilled,
                onRejected,
                realm,
                hooks,
                protocol,
              );
              return;
            } catch (error) {
              kind = "throw";
              value = rejectEngineAbort(realm, error);
              continue;
            }
          }
          const outcome =
            raw.kind === "return" ? raw : runGeneratorSteps<unknown>(raw);
          if (outcome.kind === "return") {
            continuation = undefined;
            cell = undefined;
            if (record !== undefined)
              resolveOwnedPromise<unknown>(
                record,
                outcome.value,
                protocol,
                acceptsFulfillment,
              );
            else if (functions !== undefined) functions.resolve(outcome.value);
            return;
          }
          const awaited = outcome.result;
          try {
            awaitScriptValue(
              awaited,
              onFulfilled,
              onRejected,
              realm,
              hooks,
              protocol,
            );
            return;
          } catch (error) {
            kind = "throw";
            value = rejectEngineAbort(realm, error);
          }
        }
      }
      while (true) {
        let outcome: GeneratorOutcome<unknown>;
        if (activeCell !== undefined) {
          const raw = activeCell.step(kind, value);
          outcome =
            raw.kind === "yield" || raw.kind === "return"
              ? raw
              : runGeneratorSteps<unknown>(raw);
        } else if (segment !== undefined) {
          outcome = segment(kind, value);
        } else {
          return;
        }
        if (outcome.kind === "return") {
          continuation = undefined;
          cell = undefined;
          if (record !== undefined)
            resolveOwnedPromise<unknown>(
              record,
              outcome.value,
              protocol,
              acceptsFulfillment,
            );
          else if (functions !== undefined) functions.resolve(outcome.value);
          return;
        }
        const awaited = outcome.result;
        if (
          !agent.asyncHooksActive &&
          (typeof awaited === "number" ||
            awaited === undefined ||
            awaited === null ||
            typeof awaited === "string" ||
            typeof awaited === "boolean")
        ) {
          if (
            canFastInline &&
            !queue.fastHasJob &&
            queue.head === undefined &&
            queue.fastAsyncContext === agent.asyncContext &&
            agent.keptAlive.length === 0
          ) {
            kind = "next";
            value = awaited;
            continue;
          }
          enqueueScriptJobDirectArg(
            agent,
            onFulfilled,
            awaited,
            realm,
            agent.asyncContext,
          );
          return;
        }
        const object = viewObjectValue(awaited, realm.objectPrototype);
        if (object !== undefined) {
          const pRecord = promiseData(object);
          if (
            pRecord !== undefined &&
            pRecord.asyncInfo === undefined &&
            (pRecord.flags & promiseStateMask) === promiseStateFulfilled &&
            hasDefaultPromiseSpecies(object, realm)
          ) {
            pRecord.flags |= promiseFlagHandled;
            if (
              canFastInline &&
              !queue.fastHasJob &&
              queue.head === undefined &&
              queue.fastAsyncContext === agent.asyncContext &&
              agent.keptAlive.length === 0
            ) {
              kind = "next";
              value = pRecord.result;
              continue;
            }
            enqueueScriptJobDirectArg(
              agent,
              onFulfilled,
              pRecord.result,
              realm,
              agent.asyncContext,
            );
            return;
          }
        }
        try {
          awaitScriptValue(
            awaited,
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
      cell = undefined;
      const rejected = rejectEngineAbort(realm, error);
      if (record !== undefined)
        rejectOwnedPromise<unknown>(record, rejected, protocol);
      else if (functions !== undefined) functions.reject(rejected);
    } finally {
      queue.fastInlineAwait = prevInline;
    }
  }
  // One pair serves every await of this call.
  const onFulfilled: (value: unknown) => void = (value: unknown): void => {
    const previous = agent.activeContext;
    if (
      previous === context ||
      (previous !== undefined &&
        previous.realm === realm &&
        previous.scriptOrModule === scriptOrModule)
    ) {
      step("next", value);
      return;
    }
    const depth = agent.executionContextDepth;
    agent.executionContextDepth = depth + 1;
    agent.activeContext = context;
    try {
      step("next", value);
    } finally {
      agent.executionContextDepth = depth;
      agent.activeContext = previous;
    }
  };
  const onRejected: (reason: unknown) => void = (reason: unknown): void => {
    const previous = agent.activeContext;
    if (
      previous === context ||
      (previous !== undefined &&
        previous.realm === realm &&
        previous.scriptOrModule === scriptOrModule)
    ) {
      step("throw", reason);
      return;
    }
    const depth = agent.executionContextDepth;
    agent.executionContextDepth = depth + 1;
    agent.activeContext = context;
    try {
      step("throw", reason);
    } finally {
      agent.executionContextDepth = depth;
      agent.activeContext = previous;
    }
  };
  onFulfilled(undefined);
  started = true;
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
  const invokeList = (receiver: unknown, args: readonly unknown[]): unknown => {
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
    try {
      if (failed) rejectOwnedPromise<unknown>(record, failure, protocol);
      else
        body(
          receiver,
          args,
          identity.value,
          record,
          protocol,
          acceptsFulfillment,
        );
    } catch (error) {
      rejectOwnedPromise<unknown>(
        record,
        rejectEngineAbort(realm, error),
        protocol,
      );
    }
    return promise;
  };
  const fn = createCallableObject<ScriptPropertyKey, unknown>(
    realm.asyncFunctionPrototype,
    invokeList,
    createSourceExecutionContext(realm),
  );
  const entryContext = functionExecutionContext(realm);
  const agent = realm.agent;
  ensureRareSlots<ScriptPropertyKey, unknown>(fn).internalRegisterCall = {
    context: entryContext,
    scriptInvoke: undefined,
    constructible: false,
    ignoresSecondArg: false,
    cold: {
      traceName: name,
      callerPolicy: "opaque",
      forwardingTag: 0,
      keepsCallerScript: false,
      invokeWide: undefined,
      listInvoke: undefined,
      constructInvoke: undefined,
      invoke: (
        _callee,
        receiver,
        _newTarget,
        count,
        first,
        second,
      ): unknown => {
        const trace = enterExecutionName(
          agent,
          name,
          entryContext.scriptOrModule,
        );
        try {
          const args: readonly unknown[] =
            count === 0
              ? emptyAsyncArgs
              : count === 1
                ? [first]
                : [first, second];
          return invokeList(receiver, args);
        } finally {
          leaveExecutionName(agent, trace);
        }
      },
    },
  };
  identity.value = fn;
  if (home !== undefined) makeMethod<ScriptPropertyKey, unknown>(fn, home);
  builtinProperty(fn, "length", length, false, true, hooks);
  builtinProperty(fn, "name", name, false, true, hooks);
  return fn;
}
