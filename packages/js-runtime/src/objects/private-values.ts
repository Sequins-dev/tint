import type { ScriptPropertyKey } from "./symbols.ts";
import type { OrdinaryObject, ObjectHooks } from "./operations.ts";
import { createRuntimeError, type ErrorRealm } from "./errors.ts";
import { viewObjectValue } from "./values.ts";
import {
  findPrivateElement,
  hasPrivateElement,
  type PrivateName,
} from "./private-elements.ts";

const emptyArgs: readonly unknown[] = [];

export function getPrivateObjectValue(
  value: unknown,
  name: PrivateName,
  hooks: ObjectHooks<unknown>,
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): { readonly error: "none" | "type"; readonly value: unknown } {
  const object = viewObjectValue(value, witness);
  const element =
    object === undefined
      ? undefined
      : findPrivateElement<ScriptPropertyKey, unknown>(object, name);
  if (element === undefined) return { error: "type", value: undefined };
  if (element.kind !== "accessor")
    return { error: "none", value: element.value };
  const getter = element.get;
  if (getter === undefined) return { error: "type", value: undefined };
  return { error: "none", value: hooks.call(getter, value, emptyArgs) };
}
export function getPrivateObjectValueOrThrow(
  value: unknown,
  name: PrivateName,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): unknown {
  const object = viewObjectValue(value, realm.objectPrototype);
  const element =
    object === undefined
      ? undefined
      : findPrivateElement<ScriptPropertyKey, unknown>(object, name);
  if (element === undefined) throw createRuntimeError(realm, "type");
  if (element.kind !== "accessor") return element.value;
  const getter = element.get;
  if (getter === undefined) throw createRuntimeError(realm, "type");
  return hooks.call(getter, value, emptyArgs);
}
export function setPrivateObjectValue(
  receiver: unknown,
  name: PrivateName,
  value: unknown,
  hooks: ObjectHooks<unknown>,
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): "none" | "type" {
  const object = viewObjectValue(receiver, witness);
  const element =
    object === undefined
      ? undefined
      : findPrivateElement<ScriptPropertyKey, unknown>(object, name);
  if (element === undefined || element.kind === "method") return "type";
  if (element.kind === "field") {
    const accepts = element.acceptsValue;
    if (accepts !== undefined && !accepts(value)) return "type";
    element.value = value;
    return "none";
  }
  const setter = element.set;
  if (setter === undefined) return "type";
  hooks.call(setter, receiver, [value]);
  return "none";
}
export function setPrivateObjectValueOrThrow(
  receiver: unknown,
  name: PrivateName,
  value: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): void {
  const object = viewObjectValue(receiver, realm.objectPrototype);
  const element =
    object === undefined
      ? undefined
      : findPrivateElement<ScriptPropertyKey, unknown>(object, name);
  if (element === undefined || element.kind === "method")
    throw createRuntimeError(realm, "type");
  if (element.kind === "field") {
    const accepts = element.acceptsValue;
    if (accepts !== undefined && !accepts(value))
      throw createRuntimeError(realm, "type");
    element.value = value;
    return;
  }
  const setter = element.set;
  if (setter === undefined) throw createRuntimeError(realm, "type");
  hooks.call(setter, receiver, [value]);
}
export function hasPrivateObjectValue(
  value: unknown,
  name: PrivateName,
  hooks: ObjectHooks<unknown>,
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): { readonly error: "none" | "type"; readonly value: boolean } {
  const object = viewObjectValue(value, witness);
  if (object === undefined) return { error: "type", value: false };
  return {
    error: "none",
    value: hasPrivateElement<ScriptPropertyKey, unknown>(object, name),
  };
}
export function hasPrivateObjectValueOrThrow(
  value: unknown,
  name: PrivateName,
  realm: ErrorRealm,
): boolean {
  const object = viewObjectValue(value, realm.objectPrototype);
  if (object === undefined) throw createRuntimeError(realm, "type");
  return hasPrivateElement<ScriptPropertyKey, unknown>(object, name);
}
