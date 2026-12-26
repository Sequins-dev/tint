import type { OrdinaryObject, Receiver } from "./operations.ts";
import { setPendingErrorMessage } from "../environments/records/index.ts";

export function isCallableObject<Key, Value>(
  object: OrdinaryObject<Key, Value> | undefined,
): boolean {
  return (
    object !== undefined && object.internalRareSlots?.internalCall !== undefined
  );
}

/** Stateless call dispatch for retained helpers (`callGeneralValue`) that must
 * not depend on module-instance state or mutate pending error diagnostics. */
export function callObjectCore<Key, Value>(
  object: OrdinaryObject<Key, Value> | undefined,
  receiver: Value,
  arguments_: readonly Value[],
  undefinedValue: Value,
): { readonly error: "none" | "type"; readonly value: Value } {
  let target = object;
  let currentReceiver = receiver;
  let currentArguments = arguments_;
  while (true) {
    if (target === undefined) return { error: "type", value: undefinedValue };
    const implementation = target.internalRareSlots?.internalCall;
    if (implementation === undefined)
      return { error: "type", value: undefinedValue };
    const rare = target.internalRareSlots;
    const dispatch = rare === undefined ? undefined : rare.internalTailDispatch;
    if (dispatch !== undefined) {
      const step = dispatch(currentReceiver, currentArguments);
      if (step.kind === "return") return { error: "none", value: step.value };
      target = step.target;
      currentReceiver = step.receiver;
      currentArguments = step.arguments;
      continue;
    }
    const context = target.internalRareSlots?.internalExecutionContext;
    const callReceiver = currentReceiver;
    const callArguments = currentArguments;
    const contextCall = context === undefined ? undefined : context.call;
    const value =
      context === undefined
        ? implementation(callReceiver, callArguments)
        : contextCall !== undefined
          ? contextCall(implementation, callReceiver, callArguments)
          : context.run((): Value =>
              implementation(callReceiver, callArguments),
            );
    return { error: "none", value };
  }
}

/** The embedding converts the type error to the current realm's exception.
 * An exception from the implementation propagates without interception. */
export function callObject<Key, Value>(
  object: OrdinaryObject<Key, Value> | undefined,
  receiver: Value,
  arguments_: readonly Value[],
  undefinedValue: Value,
): { readonly error: "none" | "type"; readonly value: Value } {
  const result = callObjectCore<Key, Value>(
    object,
    receiver,
    arguments_,
    undefinedValue,
  );
  if (result.error !== "none")
    setPendingErrorMessage("Value is not a function");
  return result;
}

/** Stateless construct dispatch for retained helpers (`constructGeneralValue`)
 * that must not depend on module-instance state or mutate pending diagnostics. */
export function constructObjectCore<Key, Value>(
  object: OrdinaryObject<Key, Value> | undefined,
  arguments_: readonly Value[],
  newTarget: Receiver<Key, Value>,
  undefinedValue: Value,
): { readonly error: "none" | "type"; readonly value: Value } {
  if (object === undefined || newTarget.object === undefined)
    return { error: "type", value: undefinedValue };
  const implementation = object.internalRareSlots?.internalConstruct;
  if (
    implementation === undefined ||
    newTarget.object.internalRareSlots?.internalConstruct === undefined
  )
    return { error: "type", value: undefinedValue };
  const context = object.internalRareSlots?.internalExecutionContext;
  const fastConstruct = context === undefined ? undefined : context.construct;
  const value =
    context === undefined
      ? implementation(arguments_, newTarget.value)
      : fastConstruct !== undefined
        ? fastConstruct(implementation, arguments_, newTarget.value)
        : context.run((): Value => implementation(arguments_, newTarget.value));
  return { error: "none", value };
}

export function constructObject<Key, Value>(
  object: OrdinaryObject<Key, Value> | undefined,
  arguments_: readonly Value[],
  newTarget: Receiver<Key, Value>,
  undefinedValue: Value,
): { readonly error: "none" | "type"; readonly value: Value } {
  const result = constructObjectCore<Key, Value>(
    object,
    arguments_,
    newTarget,
    undefinedValue,
  );
  if (result.error !== "none")
    setPendingErrorMessage("Value is not a constructor");
  return result;
}
