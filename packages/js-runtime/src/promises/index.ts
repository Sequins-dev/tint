export type PromiseCompletion<Value> =
  | { readonly kind: "normal"; readonly value: Value }
  | { readonly kind: "throw"; readonly value: Value };
export interface PromiseResolvingFunctions<Value> {
  readonly resolve: (value: Value) => void;
  readonly reject: (reason: Value) => void;
}
export interface AsyncContextSnapshot {
  readonly value: unknown;
}
/** Cold fields of a `PromiseReaction` only allocated when an async context,
 * rejection handler, internal await callbacks, or non-derived capability are
 * attached. */
export interface PromiseReactionCold<Value> {
  readonly asyncContext: AsyncContextSnapshot | undefined;
  readonly onRejected: Value | undefined;
  readonly internalFulfilled: ((value: Value) => void) | undefined;
  readonly internalRejected: ((reason: Value) => void) | undefined;
  /** Resolving functions of any other result capability. */
  readonly capability: PromiseResolvingFunctions<Value> | undefined;
}
/** One `then` or `await` registration: fulfillment handler and the promise it
 * settles, in the FIFO list of the promise it observes. */
export interface PromiseReaction<Value> {
  /** The observed promise, whose settled state and result the job reads. */
  readonly source: PromiseRecord<Value>;
  /** Callable fulfillment handler only; undefined passes settlement on. */
  readonly onFulfilled: Value | undefined;
  /** The promise `then` returned, when only this reaction can resolve it. */
  readonly derived: PromiseRecord<Value> | undefined;
  readonly cold: PromiseReactionCold<Value> | undefined;
  next: PromiseReaction<Value> | undefined;
}
export const promiseStatePending = 0;
export const promiseStateFulfilled = 1;
export const promiseStateRejected = 2;
export const promiseStateMask = 3;
export const promiseFlagHandled = 4;
export const promiseFlagResolved = 8;

export function promiseRecordState<Value>(
  record: PromiseRecord<Value> | undefined,
): "pending" | "fulfilled" | "rejected" | undefined {
  if (record === undefined) return undefined;
  const state = record.flags & promiseStateMask;
  return state === promiseStatePending
    ? "pending"
    : state === promiseStateFulfilled
      ? "fulfilled"
      : "rejected";
}

export interface PromiseAsyncInfo {
  readonly asyncId: number;
  readonly triggerAsyncId: number;
}

export interface PromiseRecord<Value> {
  promise: Value;
  /** Bitfield: bits 0..1 = state (0 pending, 1 fulfilled, 2 rejected),
   * bit 2 (4) = handled, bit 3 (8) = resolved. */
  flags: number;
  /** Settled value/reason once settled; while pending with `fastDerived` set,
   * holds the inline fast-path fulfillment handler (`onFulfilled`) so we avoid
   * a separate 16-byte `fastFulfilled` field and extra clear store. */
  result: Value;
  /** Reactions of a pending promise, in registration order. */
  firstReaction: PromiseReaction<Value> | undefined;
  lastReaction: PromiseReaction<Value> | undefined;
  /** Inline fast-path first reaction target for `pending.then(onFulfilled)`
   * with no rejection handler or async context, avoiding a PromiseReaction
   * allocation. When defined, `result` stores `onFulfilled`. */
  fastDerived: PromiseRecord<Value> | undefined;
  asyncInfo: PromiseAsyncInfo | undefined;
}
export interface PromiseHooks<Value> {
  readonly sameValue: (left: Value, right: Value) => boolean;
  readonly isObject: (value: Value) => boolean;
  readonly isCallable: (value: Value) => boolean;
  readonly getThen: (value: Value) => PromiseCompletion<Value>;
  readonly callThen: (
    method: Value,
    receiver: Value,
    functions: PromiseResolvingFunctions<Value>,
  ) => PromiseCompletion<Value>;
  readonly callHandler: (
    handler: Value,
    value: Value,
  ) => PromiseCompletion<Value>;
  /** Direct handler invocation that returns the normal value or throws on
   * abrupt completion, avoiding a `{ kind, value }` completion allocation. */
  readonly callHandlerRaw?: (handler: Value, value: Value) => Value;
  readonly typeError: () => Value;
  /** Capture the job realm from callback (or null for an absent handler), and
   * the active Script/module, before placing the job on the host's FIFO queue. */
  readonly captureAsyncContext?: () => AsyncContextSnapshot;
  readonly enqueue: (
    job: () => void,
    callback: Value | undefined,
    asyncContext?: AsyncContextSnapshot,
  ) => void;
  /** Queue `runPromiseReactionJob(reaction)` without a job closure; the host
   * otherwise receives one through enqueue. */
  readonly enqueueReaction?: (
    reaction: PromiseReaction<Value>,
    callback: Value | undefined,
    asyncContext: AsyncContextSnapshot | undefined,
  ) => void;
  /** True when `reaction` can run inline immediately inside the current
   * empty-queue same-context drain turn instead of round-tripping through
   * the job queue. */
  readonly canContinueReaction?: (
    reaction: PromiseReaction<Value> | undefined,
    callback: Value | undefined,
  ) => boolean;
  readonly rejectionTracker: (
    promise: PromiseRecord<Value>,
    operation: "reject" | "handle",
  ) => void;
  /** The reason a promise is rejected with: throws for an engine abort, which
   * must not settle a promise, and converts a stack overflow. */
  readonly checkRejection?: (reason: unknown) => Value;
  readonly onPromiseInit?: (promise: PromiseRecord<Value>) => void;
  readonly onPromiseResolve?: (promise: PromiseRecord<Value>) => void;
  readonly runPromiseReaction?: (
    promise: PromiseRecord<Value>,
    action: () => void,
  ) => void;
}
export function createPromiseRecord<Value>(
  promise: Value,
  undefinedValue: Value,
): PromiseRecord<Value> {
  return {
    promise,
    flags: promiseStatePending,
    result: undefinedValue,
    firstReaction: undefined,
    lastReaction: undefined,
    fastDerived: undefined,
    asyncInfo: undefined,
  };
}
export function createFulfilledPromiseRecord<Value>(
  promise: Value,
  value: Value,
): PromiseRecord<Value> {
  return {
    promise,
    flags: promiseStateFulfilled,
    result: value,
    firstReaction: undefined,
    lastReaction: undefined,
    fastDerived: undefined,
    asyncInfo: undefined,
  };
}
/** Announce a new promise to the host's async hooks, once. */
export function initializePromise<Value>(
  promise: PromiseRecord<Value>,
  hooks: PromiseHooks<Value>,
): void {
  if (promise.asyncInfo !== undefined) return;
  const onPromiseInit = hooks.onPromiseInit;
  if (onPromiseInit !== undefined) onPromiseInit(promise);
}
export function createResolvingFunctions<Value>(
  promise: PromiseRecord<Value>,
  hooks: PromiseHooks<Value>,
  acceptsFulfillment?: (value: Value) => boolean,
): PromiseResolvingFunctions<Value> {
  initializePromise<Value>(promise, hooks);
  let alreadyResolved = false;
  function reject(reason: Value): void {
    if (alreadyResolved) return;
    alreadyResolved = true;
    settle<Value>(promise, "rejected", reason, hooks);
  }
  function resolve(resolution: Value): void {
    if (alreadyResolved) return;
    alreadyResolved = true;
    resolvePromise<Value>(promise, resolution, hooks, acceptsFulfillment);
  }
  return { resolve, reject };
}
/** Resolve a promise whose resolving functions no script code ever receives,
 * so its record alone carries [[AlreadyResolved]]. */
export function resolveOwnedPromise<Value>(
  promise: PromiseRecord<Value>,
  resolution: Value,
  hooks: PromiseHooks<Value>,
  acceptsFulfillment?: (value: Value) => boolean,
): void {
  if ((promise.flags & promiseFlagResolved) !== 0) return;
  promise.flags |= promiseFlagResolved;
  resolvePromise<Value>(promise, resolution, hooks, acceptsFulfillment);
}
/** Reject a promise under the same condition as resolveOwnedPromise. */
export function rejectOwnedPromise<Value>(
  promise: PromiseRecord<Value>,
  reason: Value,
  hooks: PromiseHooks<Value>,
): void {
  if ((promise.flags & promiseFlagResolved) !== 0) return;
  promise.flags |= promiseFlagResolved;
  settle<Value>(promise, "rejected", reason, hooks);
}
/** Resolve a promise once the caller has already guarded [[AlreadyResolved]]. */
export function resolvePromiseDirect<Value>(
  promise: PromiseRecord<Value>,
  resolution: Value,
  hooks: PromiseHooks<Value>,
  acceptsFulfillment?: (value: Value) => boolean,
): void {
  resolvePromise<Value>(promise, resolution, hooks, acceptsFulfillment);
}
/** Reject a promise once the caller has already guarded [[AlreadyResolved]]. */
export function rejectPromiseDirect<Value>(
  promise: PromiseRecord<Value>,
  reason: Value,
  hooks: PromiseHooks<Value>,
): void {
  settle<Value>(promise, "rejected", reason, hooks);
}
function fulfillPromise<Value>(
  promise: PromiseRecord<Value>,
  value: Value,
  hooks: PromiseHooks<Value>,
  acceptsFulfillment: ((value: Value) => boolean) | undefined,
): void {
  if (acceptsFulfillment !== undefined && !acceptsFulfillment(value)) {
    settle<Value>(promise, "rejected", hooks.typeError(), hooks);
    return;
  }
  settle<Value>(promise, "fulfilled", value, hooks);
}
/** The steps of a promise resolve function past its [[AlreadyResolved]] test. */
function resolvePromise<Value>(
  promise: PromiseRecord<Value>,
  resolution: Value,
  hooks: PromiseHooks<Value>,
  acceptsFulfillment: ((value: Value) => boolean) | undefined,
): void {
  if (
    resolution === undefined ||
    resolution === null ||
    typeof resolution === "number" ||
    typeof resolution === "string" ||
    typeof resolution === "boolean" ||
    !hooks.isObject(resolution)
  ) {
    fulfillPromise<Value>(promise, resolution, hooks, acceptsFulfillment);
    return;
  }
  if (hooks.sameValue(resolution, promise.promise)) {
    settle<Value>(promise, "rejected", hooks.typeError(), hooks);
    return;
  }
  const then = hooks.getThen(resolution);
  if (then.kind === "throw") {
    settle<Value>(promise, "rejected", then.value, hooks);
    return;
  }
  const method = then.value;
  if (!hooks.isCallable(method)) {
    fulfillPromise<Value>(promise, resolution, hooks, acceptsFulfillment);
    return;
  }
  hooks.enqueue(
    (): void => {
      const functions = createResolvingFunctions<Value>(
        promise,
        hooks,
        acceptsFulfillment,
      );
      const completion = hooks.callThen(method, resolution, functions);
      if (completion.kind === "throw") functions.reject(completion.value);
    },
    method,
    hooks.captureAsyncContext?.(),
  );
}
export function performPromiseThen<Value>(
  promise: PromiseRecord<Value>,
  onFulfilled: Value,
  onRejected: Value,
  capability: PromiseResolvingFunctions<Value> | undefined,
  hooks: PromiseHooks<Value>,
): void {
  const asyncContext = hooks.captureAsyncContext?.();
  const rejected =
    onRejected !== undefined && hooks.isCallable(onRejected)
      ? onRejected
      : undefined;
  addReaction<Value>(
    {
      source: promise,
      onFulfilled:
        onFulfilled !== undefined && hooks.isCallable(onFulfilled)
          ? onFulfilled
          : undefined,
      derived: undefined,
      cold:
        asyncContext === undefined &&
        rejected === undefined &&
        capability === undefined
          ? undefined
          : {
              asyncContext,
              onRejected: rejected,
              internalFulfilled: undefined,
              internalRejected: undefined,
              capability,
            },
      next: undefined,
    },
    hooks,
  );
}
/** performPromiseThen for a new intrinsic promise that nothing else resolves:
 * the reaction settles its record without resolving functions. */
export function performDerivedPromiseThen<Value>(
  promise: PromiseRecord<Value>,
  onFulfilled: Value,
  onRejected: Value,
  derived: PromiseRecord<Value>,
  hooks: PromiseHooks<Value>,
): void {
  initializePromise<Value>(derived, hooks);
  const asyncContext = hooks.captureAsyncContext?.();
  const rejected =
    onRejected !== undefined && hooks.isCallable(onRejected)
      ? onRejected
      : undefined;
  addReaction<Value>(
    {
      source: promise,
      onFulfilled:
        onFulfilled !== undefined && hooks.isCallable(onFulfilled)
          ? onFulfilled
          : undefined,
      derived,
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
    },
    hooks,
  );
}

/** Attach raw internal callbacks (e.g. for `await` on a pending Promise)
 * without allocating script function wrappers or a derived Promise. */
export function performInternalPromiseThen<Value>(
  promise: PromiseRecord<Value>,
  onFulfilled: (value: Value) => void,
  onRejected: (reason: Value) => void,
  hooks: PromiseHooks<Value>,
): void {
  addReaction<Value>(
    {
      source: promise,
      onFulfilled: undefined,
      derived: undefined,
      cold: {
        asyncContext: hooks.captureAsyncContext?.(),
        onRejected: undefined,
        internalFulfilled: onFulfilled,
        internalRejected: onRejected,
        capability: undefined,
      },
      next: undefined,
    },
    hooks,
  );
}

function addReaction<Value>(
  reaction: PromiseReaction<Value>,
  hooks: PromiseHooks<Value>,
): void {
  const promise = reaction.source;
  const flags = promise.flags;
  if ((flags & promiseStateMask) === promiseStatePending) {
    const last = promise.lastReaction;
    if (last === undefined) promise.firstReaction = reaction;
    else last.next = reaction;
    promise.lastReaction = reaction;
  } else {
    if (
      (flags & promiseStateMask) === promiseStateRejected &&
      (flags & promiseFlagHandled) === 0
    )
      hooks.rejectionTracker(promise, "handle");
    enqueueReaction<Value>(reaction, hooks);
  }
  promise.flags |= promiseFlagHandled;
}

function settle<Value>(
  promise: PromiseRecord<Value>,
  state: "fulfilled" | "rejected",
  settled: Value,
  hooks: PromiseHooks<Value>,
): void {
  if ((promise.flags & promiseStateMask) !== promiseStatePending)
    throw "PROMISE_SETTLEMENT_INVARIANT";
  const checkRejection = hooks.checkRejection;
  const value =
    state === "rejected" && checkRejection !== undefined
      ? checkRejection(settled)
      : settled;
  const fastDerived = promise.fastDerived;
  const fastFulfilled: Value | undefined =
    fastDerived !== undefined ? promise.result : undefined;
  let reaction = promise.firstReaction;
  promise.result = value;
  promise.fastDerived = undefined;
  promise.firstReaction = undefined;
  promise.lastReaction = undefined;
  const nextState =
    state === "fulfilled" ? promiseStateFulfilled : promiseStateRejected;
  promise.flags = (promise.flags & ~promiseStateMask) | nextState;
  if (promise.asyncInfo !== undefined) {
    const onPromiseResolve = hooks.onPromiseResolve;
    if (onPromiseResolve !== undefined) onPromiseResolve(promise);
  }
  if (state === "rejected" && (promise.flags & promiseFlagHandled) === 0)
    hooks.rejectionTracker(promise, "reject");
  if (fastDerived !== undefined) {
    enqueueReaction<Value>(
      {
        source: promise,
        onFulfilled: fastFulfilled,
        derived: fastDerived,
        cold: undefined,
        next: undefined,
      },
      hooks,
    );
  }
  while (reaction !== undefined) {
    // Unlinked, so a queued reaction does not retain the ones after it.
    const next: PromiseReaction<Value> | undefined = reaction.next;
    reaction.next = undefined;
    enqueueReaction<Value>(reaction, hooks);
    reaction = next;
  }
}

function enqueueReaction<Value>(
  reaction: PromiseReaction<Value>,
  hooks: PromiseHooks<Value>,
): void {
  const cold = reaction.cold;
  const handler =
    (reaction.source.flags & promiseStateMask) === promiseStateFulfilled
      ? reaction.onFulfilled
      : cold?.onRejected;
  const asyncContext = cold?.asyncContext;
  const enqueueDirect = hooks.enqueueReaction;
  if (enqueueDirect !== undefined) {
    enqueueDirect(reaction, handler, asyncContext);
    return;
  }
  hooks.enqueue(
    (): void => runPromiseReactionJob<Value>(reaction, hooks),
    handler,
    asyncContext,
  );
}
/** NewPromiseReactionJob's steps for a reaction whose source has settled. */
export function runPromiseReactionJob<Value>(
  reaction: PromiseReaction<Value>,
  hooks: PromiseHooks<Value>,
): void {
  const promise = reaction.source;
  const runPromiseReaction =
    promise.asyncInfo !== undefined ? hooks.runPromiseReaction : undefined;
  if (runPromiseReaction === undefined) runReaction<Value>(reaction, hooks);
  else
    runPromiseReaction(promise, (): void =>
      runReaction<Value>(reaction, hooks),
    );
}
function runReaction<Value>(
  initial: PromiseReaction<Value>,
  hooks: PromiseHooks<Value>,
): void {
  const callHandlerRaw = hooks.callHandlerRaw;
  const checkRejection = hooks.checkRejection;
  const canContinue = hooks.canContinueReaction;
  let reaction: PromiseReaction<Value> | undefined = initial;
  let fastSource: PromiseRecord<Value> = initial.source;
  let fastHandler: Value | undefined = undefined;
  let fastDerivedTarget: PromiseRecord<Value> | undefined = undefined;
  for (;;) {
    let promise: PromiseRecord<Value>;
    let handler: Value | undefined;
    let derived: PromiseRecord<Value> | undefined;
    if (reaction !== undefined) {
      promise = reaction.source;
      const fulfilled =
        (promise.flags & promiseStateMask) === promiseStateFulfilled;
      const cold = reaction.cold;
      if (cold !== undefined) {
        const internalHandler = fulfilled
          ? cold.internalFulfilled
          : cold.internalRejected;
        if (internalHandler !== undefined) {
          internalHandler(promise.result);
          return;
        }
      }
      handler = fulfilled ? reaction.onFulfilled : cold?.onRejected;
      if (handler === undefined) {
        completeReaction<Value>(reaction, fulfilled, promise.result, hooks);
        return;
      }
      derived = reaction.derived;
    } else {
      promise = fastSource;
      handler = fastHandler;
      derived = fastDerivedTarget;
      if (handler === undefined) {
        if (derived !== undefined)
          resolveOwnedPromise<Value>(derived, promise.result, hooks);
        return;
      }
    }
    const value = promise.result;
    if (callHandlerRaw !== undefined && checkRejection !== undefined) {
      let result: Value;
      try {
        result = callHandlerRaw(handler, value);
      } catch (reason) {
        const checked = checkRejection(reason);
        if (reaction !== undefined)
          completeReaction<Value>(reaction, false, checked, hooks);
        else if (derived !== undefined)
          rejectOwnedPromise<Value>(derived, checked, hooks);
        return;
      }
      if (
        derived !== undefined &&
        (derived.flags & (promiseFlagResolved | promiseStateMask)) ===
          promiseStatePending &&
        derived.asyncInfo === undefined &&
        (result === undefined ||
          result === null ||
          typeof result === "number" ||
          typeof result === "string" ||
          typeof result === "boolean")
      ) {
        derived.flags |= promiseFlagResolved | promiseStateFulfilled;
        const nextFastDerived = derived.fastDerived;
        const nextFastFulfilled: Value | undefined =
          nextFastDerived !== undefined ? derived.result : undefined;
        derived.result = result;
        let nextReaction: PromiseReaction<Value> | undefined =
          derived.firstReaction;
        if (nextFastDerived !== undefined) {
          derived.fastDerived = undefined;
          if (
            nextReaction === undefined &&
            canContinue !== undefined &&
            canContinue(undefined, nextFastFulfilled)
          ) {
            reaction = undefined;
            fastSource = derived;
            fastHandler = nextFastFulfilled;
            fastDerivedTarget = nextFastDerived;
            continue;
          }
          enqueueReaction<Value>(
            {
              source: derived,
              onFulfilled: nextFastFulfilled,
              derived: nextFastDerived,
              cold: undefined,
              next: undefined,
            },
            hooks,
          );
        }
        if (nextReaction !== undefined) {
          derived.firstReaction = undefined;
          derived.lastReaction = undefined;
          if (
            nextFastDerived === undefined &&
            nextReaction.next === undefined &&
            canContinue !== undefined &&
            canContinue(nextReaction, nextReaction.onFulfilled)
          ) {
            reaction = nextReaction;
            continue;
          }
          while (nextReaction !== undefined) {
            const after: PromiseReaction<Value> | undefined = nextReaction.next;
            nextReaction.next = undefined;
            enqueueReaction<Value>(nextReaction, hooks);
            nextReaction = after;
          }
        }
        return;
      }
      if (reaction !== undefined)
        completeReaction<Value>(reaction, true, result, hooks);
      else if (derived !== undefined)
        resolveOwnedPromise<Value>(derived, result, hooks);
      return;
    }
    const completion = hooks.callHandler(handler, value);
    if (reaction !== undefined) {
      completeReaction<Value>(
        reaction,
        completion.kind === "normal",
        completion.value,
        hooks,
      );
    } else if (derived !== undefined) {
      if (completion.kind === "normal")
        resolveOwnedPromise<Value>(derived, completion.value, hooks);
      else rejectOwnedPromise<Value>(derived, completion.value, hooks);
    }
    return;
  }
}
function completeReaction<Value>(
  reaction: PromiseReaction<Value>,
  normal: boolean,
  value: Value,
  hooks: PromiseHooks<Value>,
): void {
  const derived = reaction.derived;
  if (derived !== undefined) {
    if (normal) {
      if (
        (derived.flags & (promiseFlagResolved | promiseStateMask)) ===
          promiseStatePending &&
        derived.asyncInfo === undefined &&
        (value === undefined ||
          value === null ||
          typeof value === "number" ||
          typeof value === "string" ||
          typeof value === "boolean")
      ) {
        derived.flags |= promiseFlagResolved | promiseStateFulfilled;
        const nextFastDerived = derived.fastDerived;
        const nextFastFulfilled: Value | undefined =
          nextFastDerived !== undefined ? derived.result : undefined;
        derived.result = value;
        if (nextFastDerived !== undefined) {
          derived.fastDerived = undefined;
          enqueueReaction<Value>(
            {
              source: derived,
              onFulfilled: nextFastFulfilled,
              derived: nextFastDerived,
              cold: undefined,
              next: undefined,
            },
            hooks,
          );
        }
        let nextReaction: PromiseReaction<Value> | undefined =
          derived.firstReaction;
        if (nextReaction !== undefined) {
          derived.firstReaction = undefined;
          derived.lastReaction = undefined;
          while (nextReaction !== undefined) {
            const after: PromiseReaction<Value> | undefined = nextReaction.next;
            nextReaction.next = undefined;
            enqueueReaction<Value>(nextReaction, hooks);
            nextReaction = after;
          }
        }
        return;
      }
      resolveOwnedPromise<Value>(derived, value, hooks);
    } else rejectOwnedPromise<Value>(derived, value, hooks);
    return;
  }
  const capability = reaction.cold?.capability;
  if (capability === undefined) {
    if (!normal) throw "PROMISE_INTERNAL_REACTION_INVARIANT";
  } else if (normal) capability.resolve(value);
  else capability.reject(value);
}
