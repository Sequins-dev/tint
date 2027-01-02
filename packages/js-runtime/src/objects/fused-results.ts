import type { ScriptPropertyKey } from "./symbols.ts";
import type { ObjectHooks, OrdinaryObject } from "./operations.ts";
import { throwIfRuntimeError, type ErrorRealm } from "./errors.ts";
import {
  binaryObjectValueOperation,
  unaryObjectValueOperation,
} from "./arithmetic.ts";
import { objectPropertyKey, stringValue } from "./coercion.ts";
import {
  callObjectValue,
  describeRuntimeValue,
  getObjectValueProperty,
  getObjectValuePropertyWithReceiver,
  setObjectValueProperty,
  setObjectValuePropertyWithReceiver,
  sloppyCallReceiver,
  deleteObjectValueProperty,
  viewObjectValue,
} from "./values.ts";
import { constructObjectValue } from "./functions.ts";

// Fused result completion for runtime-compiled Script entries. Each helper runs
// one runtime operation and completes its result exactly like the lowered
// `throwIfRuntimeError($errors, result.error)` sequence: "none" continues,
// "unsupported" rejects the execution, and any other error throws the
// engine-created error. A lowered site is then one call that returns the value,
// instead of a result record, an out-of-line check and two field reads, which
// keeps the per-site native code small. Semantics are identical to the unfused
// sequence; AOT Scripts keep their inline checks.

export function binaryObjectValueOperationOrThrow(
  operator: string,
  left: unknown,
  right: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): unknown {
  const result = binaryObjectValueOperation(
    operator,
    left,
    right,
    hooks,
    realm,
  );
  throwIfRuntimeError(realm, result.error);
  return result.value;
}

export function unaryObjectValueOperationOrThrow(
  operator: string,
  value: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): unknown {
  const result = unaryObjectValueOperation(operator, value, hooks, realm);
  throwIfRuntimeError(realm, result.error);
  return result.value;
}

export function objectPropertyKeyOrThrow(
  base: unknown,
  key: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): ScriptPropertyKey {
  const result = objectPropertyKey(base, key, hooks, realm);
  throwIfRuntimeError(realm, result.error);
  return result.value;
}

export function stringValueOrThrow(
  value: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): string {
  const result = stringValue(value, hooks, realm);
  throwIfRuntimeError(realm, result.error);
  return result.value;
}

function propertyKeyText(key: ScriptPropertyKey): string {
  if (typeof key === "string") return key;
  const description = key.description;
  return description === undefined ? "Symbol()" : "Symbol(" + description + ")";
}

export function getObjectValuePropertyOrThrow(
  value: unknown,
  key: ScriptPropertyKey,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): unknown {
  const result = getObjectValueProperty(value, key, hooks, realm);
  if (result.error !== "none") {
    const message =
      value === null || value === undefined
        ? "Cannot read properties of " +
          (value === null ? "null" : "undefined") +
          " (reading '" +
          propertyKeyText(key) +
          "')"
        : undefined;
    throwIfRuntimeError(realm, result.error, message);
  }
  return result.value;
}

export function getObjectValuePropertyWithReceiverOrThrow(
  base: unknown,
  key: ScriptPropertyKey,
  receiver: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): unknown {
  const result = getObjectValuePropertyWithReceiver(
    base,
    key,
    receiver,
    hooks,
    realm,
  );
  if (result.error !== "none") {
    const message =
      base === null || base === undefined
        ? "Cannot read properties of " +
          (base === null ? "null" : "undefined") +
          " (reading '" +
          propertyKeyText(key) +
          "')"
        : undefined;
    throwIfRuntimeError(realm, result.error, message);
  }
  return result.value;
}

export function setObjectValuePropertyOrThrow(
  base: unknown,
  key: ScriptPropertyKey,
  value: unknown,
  strict: boolean,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): void {
  const error = setObjectValueProperty(base, key, value, strict, hooks, realm);
  if (error !== "none") {
    const message =
      base === null || base === undefined
        ? "Cannot set properties of " +
          (base === null ? "null" : "undefined") +
          " (setting '" +
          propertyKeyText(key) +
          "')"
        : undefined;
    throwIfRuntimeError(realm, error, message);
  }
}

export function setObjectValuePropertyWithReceiverOrThrow(
  base: unknown,
  key: ScriptPropertyKey,
  value: unknown,
  receiver: unknown,
  strict: boolean,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): void {
  const error = setObjectValuePropertyWithReceiver(
    base,
    key,
    value,
    receiver,
    strict,
    hooks,
    realm,
  );
  if (error !== "none") {
    const message =
      base === null || base === undefined
        ? "Cannot set properties of " +
          (base === null ? "null" : "undefined") +
          " (setting '" +
          propertyKeyText(key) +
          "')"
        : undefined;
    throwIfRuntimeError(realm, error, message);
  }
}

export function sloppyCallReceiverOrThrow(
  value: unknown,
  globalThis: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): unknown {
  const result = sloppyCallReceiver(value, globalThis, hooks, realm);
  throwIfRuntimeError(realm, result.error);
  return result.value;
}

export function deleteObjectValuePropertyOrThrow(
  base: unknown,
  key: ScriptPropertyKey,
  strict: boolean,
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
): boolean {
  const result = deleteObjectValueProperty(base, key, strict, witness);
  if (result.error !== "none") {
    const message =
      base === null || base === undefined
        ? "Cannot convert undefined or null to object"
        : undefined;
    throwIfRuntimeError(realm, result.error, message);
  }
  return result.value;
}

export function callObjectValueOrThrow(
  value: unknown,
  receiver: unknown,
  arguments_: readonly unknown[],
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
): unknown {
  const object = viewObjectValue(value, witness);
  if (object !== undefined) {
    const rare = object.internalRareSlots;
    const implementation = rare?.internalCall;
    const cold = object.internalRegisterCall?.cold;
    if (
      implementation !== undefined &&
      cold?.listInvoke === undefined &&
      cold?.listScript === undefined &&
      rare?.internalTailInvoke === undefined &&
      rare?.internalColdSlots?.internalTailDispatch === undefined
    ) {
      const context = rare?.internalExecutionContext;
      if (context === undefined) return implementation(receiver, arguments_);
      const contextCall = context.call;
      if (contextCall !== undefined)
        return contextCall(implementation, receiver, arguments_);
      return context.run((): unknown => implementation(receiver, arguments_));
    }
  }
  const result = callObjectValue(value, receiver, arguments_, witness);
  if (result.error !== "none")
    throwIfRuntimeError(
      realm,
      result.error,
      describeRuntimeValue(value) + " is not a function",
    );
  return result.value;
}

/** The realm comes first: as `(value, arguments, witness, realm) => unknown`
 * a source function's `(receiver, arguments, callee, newTarget)` callback
 * would be assignable to this helper, and managed JIT entries reject
 * callbacks whose type crosses surface signature classes. */
export function constructObjectValueOrThrow(
  realm: ErrorRealm,
  value: unknown,
  arguments_: readonly unknown[],
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): unknown {
  const result = constructObjectValue(value, arguments_, witness);
  if (result.error !== "none")
    throwIfRuntimeError(
      realm,
      result.error,
      describeRuntimeValue(value) + " is not a constructor",
    );
  return result.value;
}
