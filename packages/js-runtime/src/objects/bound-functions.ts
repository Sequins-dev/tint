import {
  ensureColdSlots,
  getPrototype,
  createCallableObject,
  createConstructorObject,
  type OrdinaryObject,
  type ObjectCall,
  type ObjectCallDispatch,
} from "./operations.ts";
import { invokeObjectCallRaw } from "./call.ts";
/** Bound call/construct capabilities. Metadata belongs to the language embedding. */
export function createBoundFunction<Key, Value>(
  target: OrdinaryObject<Key, Value>,
  receiver: Value,
  prefix: readonly Value[],
  undefinedValue: Value,
  box: (object: OrdinaryObject<Key, Value>) => Value,
  sameValue: (left: Value, right: Value) => boolean,
): OrdinaryObject<Key, Value> {
  const call = target.internalRareSlots?.internalCall;
  if (call === undefined) throw "BOUND_CALLABLE_INVARIANT";
  const construct = target.internalRareSlots?.internalConstruct;
  const boundArgs = prefix.slice();
  function argumentsFor(args: readonly Value[]): Value[] {
    const values = boundArgs.slice();
    for (let index = 0; index < args.length; index++) {
      const value = args[index];
      values.push(value === undefined ? undefinedValue : value);
    }
    return values;
  }
  const invoke: ObjectCall<Value> = (ignored, args): Value =>
    invokeObjectCallRaw<Key, Value>(
      target,
      receiver,
      argumentsFor(args),
      undefinedValue,
    );
  const bound: OrdinaryObject<Key, Value> =
    construct === undefined
      ? createCallableObject<Key, Value>(
          getPrototype<Key, Value>(target),
          invoke,
          target.internalRareSlots?.internalExecutionContext,
        )
      : createConstructorObject<Key, Value>(
          getPrototype<Key, Value>(target),
          invoke,
          (args, newTarget): Value =>
            construct(
              argumentsFor(args),
              sameValue(newTarget, box(bound)) ? box(target) : newTarget,
            ),
          target.internalRareSlots?.internalExecutionContext,
        );
  const cold = ensureColdSlots<Key, Value>(bound);
  cold.internalBoundTarget = target;
  // A bound call forwards without owning a source execution context. Return
  // the next step so repeated tail calls do not retain a forwarding frame.
  cold.internalTailDispatch = (
    ignored,
    args,
  ): ObjectCallDispatch<Key, Value> => ({
    kind: "call",
    target,
    receiver,
    arguments: argumentsFor(args),
  });
  return bound;
}
