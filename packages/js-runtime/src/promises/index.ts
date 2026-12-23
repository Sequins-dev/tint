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
interface PromiseReaction<Value> {
  readonly asyncContext: AsyncContextSnapshot | undefined;
  readonly kind: "fulfill" | "reject";
  readonly handler: Value | undefined;
  readonly capability: PromiseResolvingFunctions<Value> | undefined;
  readonly internalHandler?: ((value: Value) => void) | undefined;
}
export interface PromiseRecord<Value> {
  readonly promise: Value;
  state: "pending" | "fulfilled" | "rejected";
  result: Value;
  fulfillReactions: PromiseReaction<Value>[] | undefined;
  rejectReactions: PromiseReaction<Value>[] | undefined;
  handled: boolean;
  asyncId: number;
  triggerAsyncId: number;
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
  readonly typeError: () => Value;
  /** Capture the job realm from callback (or null for an absent handler), and
   * the active Script/module, before placing the job on the host's FIFO queue. */
  readonly captureAsyncContext?: () => AsyncContextSnapshot;
  readonly enqueue: (
    job: () => void,
    callback: Value | undefined,
    asyncContext?: AsyncContextSnapshot,
  ) => void;
  readonly rejectionTracker: (
    promise: PromiseRecord<Value>,
    operation: "reject" | "handle",
  ) => void;
  /** The reason a promise is rejected with: throws for an engine abort, which
   * must not settle a promise, and converts a stack overflow. */
  readonly checkRejection?: (reason: Value) => Value;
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
    state: "pending",
    result: undefinedValue,
    fulfillReactions: undefined,
    rejectReactions: undefined,
    handled: false,
    asyncId: 0,
    triggerAsyncId: 0,
  };
}
export function createFulfilledPromiseRecord<Value>(
  promise: Value,
  value: Value,
): PromiseRecord<Value> {
  return {
    promise,
    state: "fulfilled",
    result: value,
    fulfillReactions: undefined,
    rejectReactions: undefined,
    handled: false,
    asyncId: 0,
    triggerAsyncId: 0,
  };
}
export function createResolvingFunctions<Value>(
  promise: PromiseRecord<Value>,
  hooks: PromiseHooks<Value>,
  acceptsFulfillment?: (value: Value) => boolean,
): PromiseResolvingFunctions<Value> {
  if (promise.asyncId === 0) {
    const onPromiseInit = hooks.onPromiseInit;
    if (onPromiseInit !== undefined) onPromiseInit(promise);
  }
  let alreadyResolved = false;
  function reject(reason: Value): void {
    if (alreadyResolved) return;
    alreadyResolved = true;
    settle<Value>(promise, "rejected", reason, hooks);
  }
  function fulfill(value: Value): void {
    if (acceptsFulfillment !== undefined && !acceptsFulfillment(value)) {
      settle<Value>(promise, "rejected", hooks.typeError(), hooks);
      return;
    }
    settle<Value>(promise, "fulfilled", value, hooks);
  }
  function resolve(resolution: Value): void {
    if (alreadyResolved) return;
    alreadyResolved = true;
    if (hooks.sameValue(resolution, promise.promise)) {
      settle<Value>(promise, "rejected", hooks.typeError(), hooks);
      return;
    }
    if (!hooks.isObject(resolution)) {
      fulfill(resolution);
      return;
    }
    const then = hooks.getThen(resolution);
    if (then.kind === "throw") {
      settle<Value>(promise, "rejected", then.value, hooks);
      return;
    }
    const method = then.value;
    if (!hooks.isCallable(method)) {
      fulfill(resolution);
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
  return { resolve, reject };
}
export function performPromiseThen<Value>(
  promise: PromiseRecord<Value>,
  onFulfilled: Value,
  onRejected: Value,
  capability: PromiseResolvingFunctions<Value> | undefined,
  hooks: PromiseHooks<Value>,
): void {
  const asyncContext = hooks.captureAsyncContext?.();
  if (promise.state === "pending") {
    const fulfill: PromiseReaction<Value> = {
      asyncContext,
      kind: "fulfill",
      handler: hooks.isCallable(onFulfilled) ? onFulfilled : undefined,
      capability,
    };
    const reject: PromiseReaction<Value> = {
      asyncContext,
      kind: "reject",
      handler: hooks.isCallable(onRejected) ? onRejected : undefined,
      capability,
    };
    let fulfills = promise.fulfillReactions;
    let rejects = promise.rejectReactions;
    if (fulfills === undefined || rejects === undefined) {
      fulfills = [fulfill];
      rejects = [reject];
      promise.fulfillReactions = fulfills;
      promise.rejectReactions = rejects;
    } else {
      fulfills.push(fulfill);
      rejects.push(reject);
    }
  } else if (promise.state === "fulfilled") {
    const fulfill: PromiseReaction<Value> = {
      asyncContext,
      kind: "fulfill",
      handler: hooks.isCallable(onFulfilled) ? onFulfilled : undefined,
      capability,
    };
    enqueueReaction<Value>(promise, fulfill, promise.result, hooks);
  } else {
    if (!promise.handled) hooks.rejectionTracker(promise, "handle");
    const reject: PromiseReaction<Value> = {
      asyncContext,
      kind: "reject",
      handler: hooks.isCallable(onRejected) ? onRejected : undefined,
      capability,
    };
    enqueueReaction<Value>(promise, reject, promise.result, hooks);
  }
  promise.handled = true;
}

/** Attach raw internal callbacks (e.g. for `await` on a pending Promise)
 * without allocating script function wrappers or a derived Promise. */
export function performInternalPromiseThen<Value>(
  promise: PromiseRecord<Value>,
  onFulfilled: (value: Value) => void,
  onRejected: (reason: Value) => void,
  hooks: PromiseHooks<Value>,
): void {
  const asyncContext = hooks.captureAsyncContext?.();
  if (promise.state === "pending") {
    const fulfill: PromiseReaction<Value> = {
      asyncContext,
      kind: "fulfill",
      handler: undefined,
      capability: undefined,
      internalHandler: onFulfilled,
    };
    const reject: PromiseReaction<Value> = {
      asyncContext,
      kind: "reject",
      handler: undefined,
      capability: undefined,
      internalHandler: onRejected,
    };
    let fulfills = promise.fulfillReactions;
    let rejects = promise.rejectReactions;
    if (fulfills === undefined || rejects === undefined) {
      fulfills = [fulfill];
      rejects = [reject];
      promise.fulfillReactions = fulfills;
      promise.rejectReactions = rejects;
    } else {
      fulfills.push(fulfill);
      rejects.push(reject);
    }
  } else if (promise.state === "fulfilled") {
    const fulfill: PromiseReaction<Value> = {
      asyncContext,
      kind: "fulfill",
      handler: undefined,
      capability: undefined,
      internalHandler: onFulfilled,
    };
    enqueueReaction<Value>(promise, fulfill, promise.result, hooks);
  } else {
    if (!promise.handled) hooks.rejectionTracker(promise, "handle");
    const reject: PromiseReaction<Value> = {
      asyncContext,
      kind: "reject",
      handler: undefined,
      capability: undefined,
      internalHandler: onRejected,
    };
    enqueueReaction<Value>(promise, reject, promise.result, hooks);
  }
  promise.handled = true;
}

function settle<Value>(
  promise: PromiseRecord<Value>,
  state: "fulfilled" | "rejected",
  settled: Value,
  hooks: PromiseHooks<Value>,
): void {
  if (promise.state !== "pending") throw "PROMISE_SETTLEMENT_INVARIANT";
  const checkRejection = hooks.checkRejection;
  const value =
    state === "rejected" && checkRejection !== undefined
      ? checkRejection(settled)
      : settled;
  const reactions =
    state === "fulfilled" ? promise.fulfillReactions : promise.rejectReactions;
  promise.result = value;
  promise.fulfillReactions = undefined;
  promise.rejectReactions = undefined;
  promise.state = state;
  if (promise.asyncId > 0) {
    const onPromiseResolve = hooks.onPromiseResolve;
    if (onPromiseResolve !== undefined) onPromiseResolve(promise);
  }
  if (state === "rejected" && !promise.handled)
    hooks.rejectionTracker(promise, "reject");
  if (reactions !== undefined) {
    for (let i = 0; i < reactions.length; i++) {
      const reaction = reactions[i];
      if (reaction === undefined) throw "PROMISE_REACTION_INVARIANT";
      enqueueReaction<Value>(promise, reaction, value, hooks);
    }
  }
}

function enqueueReaction<Value>(
  promise: PromiseRecord<Value>,
  reaction: PromiseReaction<Value>,
  value: Value,
  hooks: PromiseHooks<Value>,
): void {
  const internalHandler = reaction.internalHandler;
  const runReaction =
    internalHandler !== undefined
      ? (): void => {
          internalHandler(value);
        }
      : (): void => {
          const handler = reaction.handler;
          const capability = reaction.capability;
          if (handler === undefined) {
            if (capability === undefined) {
              if (reaction.kind === "reject")
                throw "PROMISE_INTERNAL_REACTION_INVARIANT";
            } else if (reaction.kind === "fulfill") {
              capability.resolve(value);
            } else {
              capability.reject(value);
            }
            return;
          }
          const completion = hooks.callHandler(handler, value);
          if (capability === undefined) {
            if (completion.kind === "throw")
              throw "PROMISE_INTERNAL_REACTION_INVARIANT";
          } else if (completion.kind === "throw")
            capability.reject(completion.value);
          else capability.resolve(completion.value);
        };
  const runPromiseReaction =
    promise.asyncId > 0 ? hooks.runPromiseReaction : undefined;
  hooks.enqueue(
    runPromiseReaction !== undefined
      ? (): void => {
          runPromiseReaction(promise, runReaction);
        }
      : runReaction,
    reaction.handler,
    reaction.asyncContext,
  );
}
