import type { ScriptPropertyKey } from "./symbols.ts";
import type { ErrorRealm } from "./errors.ts";
import type { ScriptExecutionContext } from "./jobs.ts";
import {
  createCallableObject,
  createShapedBuiltinFunction,
  createSizedCallableObject,
  defineHiddenProperty,
  defineOwnProperty,
  ensureRareSlots,
  objectFlagDictionary,
  type OrdinaryObject,
  type ObjectHooks,
  type ObjectCall,
  type ObjectRegisterCall,
  type ObjectRegisterEntry,
  type ObjectWideRegisterCall,
} from "./operations.ts";

/** Standard non-enumerable intrinsic property on an embedding-owned object. */
export function builtinProperty(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: ScriptPropertyKey,
  value: unknown,
  writable: boolean,
  configurable: boolean,
  hooks: ObjectHooks<unknown>,
): void {
  if (
    defineHiddenProperty<ScriptPropertyKey, unknown>(
      object,
      name,
      value,
      writable,
      configurable,
      hooks,
    ) !== "accepted"
  )
    throw "INTRINSIC_PROPERTY_INVARIANT";
}
/** Built-in function metadata has observable insertion order: length, then name. */
export function functionMetadata(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: string,
  length: number,
  hooks: ObjectHooks<unknown>,
): void {
  builtinProperty(object, "length", length, false, true, hooks);
  builtinProperty(object, "name", name, false, true, hooks);
}
/** Built-ins retain their original name for Function.prototype.toString. */
export function builtinFunctionMetadata(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: string,
  length: number,
  hooks: ObjectHooks<unknown>,
): void {
  ensureRareSlots<ScriptPropertyKey, unknown>(object).internalInitialName =
    name;
  functionMetadata(object, name, length, hooks);
}
export function builtinFunction(
  prototype: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: string,
  length: number,
  implementation: ObjectCall<unknown>,
  hooks: ObjectHooks<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const fn = createCallableObject<ScriptPropertyKey, unknown>(
    prototype,
    implementation,
  );
  builtinFunctionMetadata(fn, name, length, hooks);
  return fn;
}

/** A builtin that also handles 0–2 positional arguments in registers without
 * allocating an arguments array. Calls with more arguments, `.call`/`.apply`,
 * or foreign wrappers still enter `implementation`. */
/** The execution context built-in functions of `realm` enter with; they keep
 * their caller's active Script or module. */
export function builtinExecutionContext(
  realm: ErrorRealm,
): ScriptExecutionContext {
  const existing = realm.builtinContext;
  if (existing !== undefined) return existing;
  const context: ScriptExecutionContext = { realm, scriptOrModule: undefined };
  realm.builtinContext = context;
  return context;
}
export function createBuiltinWithRegisterEntry(
  realm: ErrorRealm,
  name: string,
  length: number,
  implementation: ObjectCall<unknown>,
  registerCall: ObjectRegisterEntry<unknown>,
  hooks: ObjectHooks<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const prototype = realm.functionPrototype;
  const shape = realm.builtinFunctionShape;
  if (shape !== undefined) {
    return createShapedBuiltinFunction(
      shape,
      prototype,
      realm.builtinFunctionFlags,
      length,
      name,
      implementation,
      registerCall,
    );
  }
  const fn = createSizedCallableObject(
    prototype,
    2,
    name,
    implementation,
    registerCall,
  );
  functionMetadata(fn, name, length, hooks);
  if (
    (fn.internalFlags & objectFlagDictionary) === 0 &&
    fn.internalShape !== undefined
  ) {
    realm.builtinFunctionShape = fn.internalShape;
    realm.builtinFunctionFlags = fn.internalFlags;
  }
  return fn;
}
export function builtinRegisterFunction(
  prototype: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  name: string,
  length: number,
  implementation: ObjectCall<unknown>,
  invoke: ObjectRegisterCall<unknown>,
  hooks: ObjectHooks<unknown>,
  invokeWide?: ObjectWideRegisterCall<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const registerCall: ObjectRegisterEntry<unknown> = {
    context: builtinExecutionContext(realm),
    scriptInvoke: undefined,
    constructible: false,
    ignoresSecondArg: false,
    cold: {
      traceName: name,
      callerPolicy: "opaque",
      invoke,
      invokeWide,
      forwardingTag: 0,
      keepsCallerScript: true,
      listInvoke: undefined,
      constructInvoke: undefined,
    },
  };
  if (prototype === realm.functionPrototype) {
    const shape = realm.builtinFunctionShape;
    if (shape !== undefined) {
      return createShapedBuiltinFunction(
        shape,
        prototype,
        realm.builtinFunctionFlags,
        length,
        name,
        implementation,
        registerCall,
      );
    }
    const fn = createSizedCallableObject(
      prototype,
      2,
      name,
      implementation,
      registerCall,
    );
    functionMetadata(fn, name, length, hooks);
    if (
      (fn.internalFlags & objectFlagDictionary) === 0 &&
      fn.internalShape !== undefined
    ) {
      realm.builtinFunctionShape = fn.internalShape;
      realm.builtinFunctionFlags = fn.internalFlags;
    }
    return fn;
  }
  const fn = builtinFunction(prototype, name, length, implementation, hooks);
  ensureRareSlots<ScriptPropertyKey, unknown>(fn).internalRegisterCall =
    registerCall;
  return fn;
}

/** Standard configurable, non-enumerable intrinsic accessor descriptor. */
export function builtinAccessor(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  key: ScriptPropertyKey,
  getter: unknown,
  setter: unknown,
  hooks: ObjectHooks<unknown>,
): void {
  if (
    defineOwnProperty<ScriptPropertyKey, unknown>(
      object,
      key,
      {
        fields: 60,
        value: undefined,
        writable: false,
        get: getter,
        set: setter,
        enumerable: false,
        configurable: true,
      },
      hooks,
    ) !== "accepted"
  )
    throw "INTRINSIC_ACCESSOR_INVARIANT";
}
