import {
  awaitScriptValue,
  beginScriptAsyncIteratorClose,
  createPromiseObject,
  createScriptPromiseHooks,
  promiseData,
  finishScriptAsyncIteratorClose,
  finishScriptAsyncIteratorStep,
  getScriptAsyncIterator,
  installProgramErrorIntrinsics,
  installProgramPromiseIntrinsics,
  isUnsupportedExecutionAbort,
  nextScriptAsyncIterator,
  programRealmCore,
  runScriptContext,
  type ProgramRealmCore,
} from "@tint/js-runtime/objects";
import {
  initializePromise,
  rejectOwnedPromise,
  resolveOwnedPromise,
  type PromiseHooks,
  type PromiseRecord,
} from "@tint/js-runtime/promises";

let asyncCore: ProgramRealmCore | undefined = undefined;
let asyncProtocol: PromiseHooks<unknown> | undefined = undefined;

function ensureAsyncRealm(): {
  readonly core: ProgramRealmCore;
  readonly protocol: PromiseHooks<unknown>;
} {
  if (asyncCore !== undefined && asyncProtocol !== undefined)
    return { core: asyncCore, protocol: asyncProtocol };
  const core = programRealmCore();
  core.realm.allowNativeValues = true;
  installProgramErrorIntrinsics(core);
  installProgramPromiseIntrinsics(core);
  const protocol = createScriptPromiseHooks(
    core.realm,
    core.hooks,
    (promise, operation): void =>
      core.realm.promiseRejectionTracker(promise, operation),
  );
  asyncCore = core;
  asyncProtocol = protocol;
  return { core, protocol };
}

/** Resolve a typed async function's return value into an intrinsic Promise. */
export function asyncResolve(value: unknown): unknown {
  const { core, protocol } = ensureAsyncRealm();
  const promise = createPromiseObject(core.realm.promisePrototype);
  const record = promiseData(promise);
  if (record === undefined) throw "TYPED_ASYNC_PROMISE_INVARIANT";
  initializePromise<unknown>(record, protocol);
  resolveOwnedPromise<unknown>(record, value, protocol);
  return promise;
}

/** Reject a typed async function's thrown error into an intrinsic Promise. */
export function asyncReject(reason: unknown): unknown {
  if (isUnsupportedExecutionAbort(reason)) throw reason;
  const { core, protocol } = ensureAsyncRealm();
  const promise = createPromiseObject(core.realm.promisePrototype);
  const record = promiseData(promise);
  if (record === undefined) throw "TYPED_ASYNC_PROMISE_INVARIANT";
  initializePromise<unknown>(record, protocol);
  rejectOwnedPromise<unknown>(record, reason, protocol);
  return promise;
}

/** Drive a compiled typed async state machine.
 * `step(kind, value, box)` returns `0` when finished (resolving `box[0]`) or
 * `1` when suspending on `box[0]` (`kind === 0` for normal/fulfilled resume,
 * `kind === 1` for rejected await resume). Any uncaught throw rejects the
 * returned Promise. */
export function asyncRun(
  step: (kind: number, value: unknown, box: unknown[]) => number,
): unknown {
  const { core, protocol } = ensureAsyncRealm();
  const realm = core.realm;
  const hooks = core.hooks;
  const promise = createPromiseObject(realm.promisePrototype);
  const data = promiseData(promise);
  if (data === undefined) throw "TYPED_ASYNC_PROMISE_INVARIANT";
  const record: PromiseRecord<unknown> = data;
  initializePromise<unknown>(record, protocol);
  const active = realm.agent.activeContext;
  const context = {
    realm,
    scriptOrModule: active === undefined ? undefined : active.scriptOrModule,
  };
  const box: unknown[] = [undefined];
  let finished = false;
  const onFulfilled = (resolved: unknown): void => resume(0, resolved);
  const onRejected = (rejected: unknown): void => resume(1, rejected);
  function resume(kind: number, value: unknown): void {
    const agent = realm.agent;
    const previousContext = agent.activeContext;
    agent.activeContext = context;
    try {
      try {
        let currentKind = kind;
        let currentValue = value;
        while (!finished) {
          const status = step(currentKind, currentValue, box);
          const payload = box[0];
          box[0] = undefined;
          if (status === 0) {
            finished = true;
            resolveOwnedPromise<unknown>(record, payload, protocol);
            return;
          }
          try {
            awaitScriptValue(
              payload,
              onFulfilled,
              onRejected,
              realm,
              hooks,
              protocol,
            );
          } catch (error) {
            if (isUnsupportedExecutionAbort(error)) throw error;
            currentKind = 1;
            currentValue = error;
            continue;
          }
          return;
        }
      } catch (error) {
        finished = true;
        if (isUnsupportedExecutionAbort(error)) throw error;
        rejectOwnedPromise<unknown>(record, error, protocol);
      }
    } finally {
      agent.activeContext = previousContext;
    }
  }
  resume(0, undefined);
  return promise;
}

/** Open an async iterator for a typed `for await` loop.
 * The returned stepper handles:
 * - action 0: call `.next()`, store awaitable in `out[0]`, return false
 * - action 1: finish step with `value`, store step value in `out[0]`, return `done`
 * - action 2: begin close, store awaitable in `out[0]`, return `needed`
 * - action 3: finish close with `value`, return false */
export function asyncIteratorOpen(
  iterable: unknown,
): (action: number, value: unknown, out: unknown[]) => boolean {
  const { core } = ensureAsyncRealm();
  const iterator = getScriptAsyncIterator(iterable, core.realm, core.hooks);
  return (action: number, value: unknown, out: unknown[]): boolean => {
    if (action === 0) {
      out[0] = nextScriptAsyncIterator(iterator);
      return false;
    }
    if (action === 1) {
      const step = finishScriptAsyncIteratorStep(iterator, value);
      out[0] = step.value;
      return step.done;
    }
    if (action === 2) {
      const close = beginScriptAsyncIteratorClose(iterator);
      out[0] = close.value;
      return close.needed;
    }
    finishScriptAsyncIteratorClose(iterator, value);
    return false;
  };
}
