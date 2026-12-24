import {
  runClassInitializers,
  type ClassFieldDecoration,
} from "./class-decorators.ts";
import {
  createFunctionRealmContext,
  functionExecutionContext,
  enterExecutionName,
  leaveExecutionName,
  enterSourceCall,
  exitSourceCall,
} from "./jobs.ts";
import { propertyFunctionName } from "./symbols.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import {
  addPrivateField,
  addPrivateFieldFresh,
  addPrivateMethod,
  addPrivateAccessor,
  type PrivateName,
  type PrivateMethod,
} from "./private-elements.ts";
import {
  createObject,
  createCallableObject,
  createConstructorObject,
  createDataProperty,
  defineOwnProperty,
  ensureExoticSlots,
  isExtensible,
  type OrdinaryObject,
  type ObjectHooks,
  type ObjectCall,
  type ObjectScriptCall,
  type ObjectExecutionContext,
} from "./operations.ts";
import {
  acceptsPrimitiveContract,
  checkPrimitiveContract,
  createPrototypeInstance,
  primitiveContractPredicate,
  viewObjectValue,
  callObjectValue,
} from "./values.ts";
import {
  acceptsPropertyContractValue,
  attachCachedClassFieldSchema,
  buildClassFieldSchema,
  defineDeferredClassFieldPlaceholder,
  projectPropertyContract,
  verifyClassFieldContracts,
  type ObjectShapeContract,
} from "./property-contracts.ts";
import { makeMethod } from "./methods.ts";
import { constructorPrototype } from "./functions.ts";
import { createRuntimeError, type ErrorRealm } from "./errors.ts";
import { functionMetadata, builtinProperty } from "./intrinsics.ts";
import {
  getPrivateObjectValueOrThrow,
  setPrivateObjectValueOrThrow,
} from "./private-values.ts";

const emptyFieldArgs: readonly unknown[] = [];

/** Evaluated public field key and initializer, capturing its lexical environment.
 * Keys are prepared once during class definition; initializers run per instance. */
export interface ClassField {
  readonly privateName?: PrivateName;
  readonly name: ScriptPropertyKey;
  readonly initialize: ObjectCall<unknown>;
  readonly decoration?: ClassFieldDecoration;
  readonly contract?: number;
  readonly schema?: ObjectShapeContract;
  readonly optional?: boolean;
  readonly readonly?: boolean;
  readonly deferred?: boolean;
  readonly contractOnly?: boolean;
  cachedAccepts?: ((candidate: unknown) => boolean) | undefined;
  cachedFieldSchema?: ObjectShapeContract | undefined;
  cachedReadonlySchema?: ObjectShapeContract | undefined;
}

export type ClassPrivateMethod = PrivateMethod<unknown>;

export function checkClassMethodResult(
  implementation: ObjectCall<unknown>,
  realm: ErrorRealm,
  allowed: number,
  schema?: ObjectShapeContract,
): ObjectCall<unknown> {
  if (schema !== undefined) {
    const activeSchema: ObjectShapeContract = schema;
    return (receiver: unknown, args: readonly unknown[]): unknown =>
      projectPropertyContract(
        implementation(receiver, args),
        activeSchema,
        realm,
        false,
      );
  }
  return (receiver: unknown, args: readonly unknown[]): unknown =>
    checkPrimitiveContract(realm, implementation(receiver, args), allowed);
}

/** Auto-accessor closures share an anonymous private backing field. Public
 * accessors are installed at definition time; private pairs are installed by
 * InitializeInstanceElements before the backing field is initialized. */
export function prepareClassAutoAccessor(
  target: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: ScriptPropertyKey,
  storage: PrivateName,
  privateName: PrivateName | undefined,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): {
  readonly name: PrivateName;
  readonly kind: "accessor";
  readonly get: unknown;
  readonly set: unknown;
} {
  const getter = createClassMethod(
    target,
    "get " + propertyFunctionName(name),
    0,
    (receiver, _args): unknown =>
      getPrivateObjectValueOrThrow(receiver, storage, hooks, realm),
    realm,
    hooks,
  );
  const setter = createClassMethod(
    target,
    "set " + propertyFunctionName(name),
    1,
    (receiver, args): unknown => {
      setPrivateObjectValueOrThrow(receiver, storage, args[0], hooks, realm);
      return undefined;
    },
    realm,
    hooks,
  );
  if (
    privateName === undefined &&
    defineOwnProperty<ScriptPropertyKey, unknown>(
      target,
      name,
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
    throw createRuntimeError(realm, "type");
  return {
    name: privateName ?? storage,
    kind: "accessor",
    get: getter,
    set: setter,
  };
}

/** Install methods and complete accessor pairs before any instance/static fields.
 * Stage 3 nonextensible-applies-to-private: a non-empty batch first requires
 * ? IsExtensible(receiver), observed once even for several methods; an empty
 * batch never queries the receiver. */
export function initializeClassPrivateMethods(
  receiver: OrdinaryObject<ScriptPropertyKey, unknown>,
  methods: readonly ClassPrivateMethod[],
  realm: ErrorRealm,
): void {
  if (
    methods.length !== 0 &&
    !isExtensible<ScriptPropertyKey, unknown>(receiver)
  )
    throw createRuntimeError(realm, "type");
  for (const method of methods) {
    if (method === undefined) throw "PRIVATE_METHOD_INVARIANT";
    const error =
      method.kind === "method"
        ? addPrivateMethod<ScriptPropertyKey, unknown>(
            receiver,
            method.name,
            method.value,
          )
        : addPrivateAccessor<ScriptPropertyKey, unknown>(
            receiver,
            method.name,
            method.get,
            method.set,
          );
    if (error !== "none") throw createRuntimeError(realm, error);
  }
}

/** Shared instance/static field semantics: DefineOwnProperty, never setter assignment. */
export function initializeClassFields(
  receiver: OrdinaryObject<ScriptPropertyKey, unknown>,
  fields: readonly ClassField[],
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  const initialRare = receiver.internalRareSlots;
  const initialElements =
    initialRare === undefined ? undefined : initialRare.internalPrivateElements;
  let expectedPrivateCount =
    initialElements === undefined ? 0 : initialElements.length;
  let privateFresh = expectedPrivateCount === 0;
  for (const field of fields) {
    if (field === undefined) throw "CLASS_FIELD_INVARIANT";
    const privateName = field.privateName;
    const contract = field.contract ?? 0;
    const schema = field.schema;
    if (field.contractOnly === true) {
      if (
        privateName === undefined &&
        (contract !== 0 || schema !== undefined)
      ) {
        let fieldSchema = field.cachedFieldSchema;
        if (fieldSchema === undefined) {
          fieldSchema = buildClassFieldSchema(
            field.name,
            contract,
            schema,
            field.optional,
          );
          field.cachedFieldSchema = fieldSchema;
        }
        attachCachedClassFieldSchema(receiver, fieldSchema, realm);
      }
      continue;
    }
    let value = field.initialize(receiver, emptyFieldArgs);
    if (privateFresh) {
      const rareNow = receiver.internalRareSlots;
      const elemsNow =
        rareNow === undefined ? undefined : rareNow.internalPrivateElements;
      const countNow = elemsNow === undefined ? 0 : elemsNow.length;
      if (countNow !== expectedPrivateCount) privateFresh = false;
    }
    const decoration = field.decoration;
    if (decoration !== undefined) {
      privateFresh = false;
      for (const initializer of decoration.initializers) {
        const result = callObjectValue(
          initializer,
          receiver,
          [value],
          realm.objectPrototype,
        );
        if (result.error !== "none")
          throw createRuntimeError(realm, result.error);
        value = result.value;
      }
    }
    const skipInitial =
      (field.deferred === true || field.optional === true) &&
      value === undefined;
    if (!skipInitial) {
      if (schema !== undefined)
        projectPropertyContract(value, schema, realm, true, false);
      else if (contract !== 0) checkPrimitiveContract(realm, value, contract);
    }
    if (privateName !== undefined) {
      let accepts = field.cachedAccepts;
      if (accepts === undefined && (schema !== undefined || contract !== 0)) {
        if (schema !== undefined) {
          const activeSchema: ObjectShapeContract = schema;
          const isOptional = field.optional === true;
          accepts = (candidate: unknown): boolean =>
            (isOptional && candidate === undefined) ||
            acceptsPropertyContractValue(candidate, activeSchema, realm, true);
        } else {
          accepts =
            field.optional === true
              ? (candidate: unknown): boolean =>
                  candidate === undefined ||
                  acceptsPrimitiveContract(candidate, contract)
              : primitiveContractPredicate(contract);
        }
        field.cachedAccepts = accepts;
      }
      const addError = privateFresh
        ? addPrivateFieldFresh<ScriptPropertyKey, unknown>(
            receiver,
            privateName,
            value,
            accepts,
          )
        : addPrivateField<ScriptPropertyKey, unknown>(
            receiver,
            privateName,
            value,
            accepts,
          );
      if (addError !== "none") throw createRuntimeError(realm, "type");
      if (privateFresh) expectedPrivateCount++;
    } else if (
      field.deferred === true &&
      value === undefined &&
      receiver.internalRareSlots?.internalPropertyContract !== undefined &&
      pendingReadonlyFrames.length > 0
    ) {
      if (!defineDeferredClassFieldPlaceholder(receiver, field.name, hooks))
        throw createRuntimeError(realm, "type");
      const frame = pendingReadonlyFrames[pendingReadonlyFrames.length - 1];
      if (frame !== undefined) {
        let checks = frame.deferredChecks;
        if (checks === undefined) {
          checks = [];
          frame.deferredChecks = checks;
        }
        checks.push({ object: receiver, name: field.name, realm });
      }
    } else if (
      !createDataProperty<ScriptPropertyKey, unknown>(
        receiver,
        field.name,
        value,
        hooks,
      )
    )
      throw createRuntimeError(realm, "type");
    if (privateName === undefined && (contract !== 0 || schema !== undefined)) {
      let fieldSchema = field.cachedFieldSchema;
      if (fieldSchema === undefined) {
        fieldSchema = buildClassFieldSchema(
          field.name,
          contract,
          schema,
          field.optional,
        );
        field.cachedFieldSchema = fieldSchema;
      }
      attachCachedClassFieldSchema(receiver, fieldSchema, realm);
    }
    if (decoration !== undefined)
      runClassInitializers(decoration.extraInitializers, receiver, realm);
  }
}

export function freezeReadonlyClassFields(
  receiver: OrdinaryObject<ScriptPropertyKey, unknown>,
  fields: readonly ClassField[],
  realm: ErrorRealm,
): void {
  for (const field of fields) {
    if (field === undefined) throw "CLASS_FIELD_INVARIANT";
    if (field.readonly !== true || field.privateName !== undefined) continue;
    let readonlySchema = field.cachedReadonlySchema;
    if (readonlySchema === undefined) {
      readonlySchema = buildClassFieldSchema(
        field.name,
        0,
        undefined,
        field.optional,
        true,
      );
      field.cachedReadonlySchema = readonlySchema;
    }
    attachCachedClassFieldSchema(receiver, readonlySchema, realm);
  }
}

interface PendingReadonlyEntry {
  readonly object: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly fields: readonly ClassField[];
  readonly realm: ErrorRealm;
}
interface PendingDeferredCheck {
  readonly object: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly name: ScriptPropertyKey;
  readonly realm: ErrorRealm;
}
export interface PendingReadonlyFrame {
  readonly target: OrdinaryObject<ScriptPropertyKey, unknown>;
  entries: PendingReadonlyEntry[] | undefined;
  deferredChecks: PendingDeferredCheck[] | undefined;
}
const pendingReadonlyFrames: PendingReadonlyFrame[] = [];

/** Open a deferred contract scope for the outermost derived constructor so base
 * and intermediate constructors called via super() do not freeze readonly
 * fields before derived `override readonly` fields initialize, and so deferred
 * uninitialized overrides are re-verified after construction completes. */
export function enterDerivedReadonlyScope(
  target: OrdinaryObject<ScriptPropertyKey, unknown> | undefined,
  constructor: OrdinaryObject<ScriptPropertyKey, unknown>,
): PendingReadonlyFrame | undefined {
  if (target !== constructor) return undefined;
  const frame: PendingReadonlyFrame = {
    target: constructor,
    entries: undefined,
    deferredChecks: undefined,
  };
  pendingReadonlyFrames.push(frame);
  return frame;
}

export function verifyDerivedDeferredFields(
  frame: PendingReadonlyFrame | undefined,
  resultValue: unknown,
): void {
  if (frame === undefined) return;
  const checks = frame.deferredChecks;
  if (checks === undefined) return;
  for (let i = 0; i < checks.length; i++) {
    const check = checks[i];
    if (check !== undefined && check.object === resultValue) {
      verifyClassFieldContracts(check.object, check.name, check.realm);
    }
  }
}

export function exitDerivedReadonlyScope(
  frame: PendingReadonlyFrame | undefined,
  resultValue: unknown,
): void {
  if (frame === undefined) return;
  pendingReadonlyFrames.pop();
  const entries = frame.entries;
  if (entries === undefined) return;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry !== undefined && entry.object === resultValue) {
      freezeReadonlyClassFields(entry.object, entry.fields, entry.realm);
    }
  }
}

export function finishReadonlyClassFields(
  receiver: OrdinaryObject<ScriptPropertyKey, unknown>,
  fields: readonly ClassField[],
  realm: ErrorRealm,
  newTarget: OrdinaryObject<ScriptPropertyKey, unknown> | undefined,
  constructor: OrdinaryObject<ScriptPropertyKey, unknown>,
): void {
  let hasReadonly = false;
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (
      field !== undefined &&
      field.readonly === true &&
      field.privateName === undefined
    ) {
      hasReadonly = true;
      break;
    }
  }
  if (!hasReadonly) return;
  if (newTarget !== undefined && newTarget !== constructor) {
    for (let i = pendingReadonlyFrames.length - 1; i >= 0; i--) {
      const frame = pendingReadonlyFrames[i];
      if (frame !== undefined && frame.target === newTarget) {
        let entries = frame.entries;
        if (entries === undefined) {
          entries = [];
          frame.entries = entries;
        }
        entries.push({ object: receiver, fields, realm });
        return;
      }
    }
  }
  freezeReadonlyClassFields(receiver, fields, realm);
}

/** Constructor execution receives the original construction target. */
export type BaseClassBody = (
  receiver: unknown,
  args: readonly unknown[],
  newTarget: unknown,
) => unknown;

/** Construction owns its source-context boundary so completion processing can
 * resume in the caller. Class [[Call]] creates its error in the defining realm. */
export function classConstructorContext(
  realm: ErrorRealm,
): ObjectExecutionContext<unknown> {
  return createFunctionRealmContext(realm);
}

/** Base-class construction. Definition evaluation installs methods, initializes
 * the class binding, then executes static elements separately in source order. */
export function createBaseClass(
  name: string,
  length: number,
  body: BaseClassBody | undefined,
  fields: readonly ClassField[],
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  preparedPrototype:
    OrdinaryObject<ScriptPropertyKey, unknown> | undefined = undefined,
  privateMethods: readonly ClassPrivateMethod[] = [],
  initializers?: readonly unknown[],
  scriptInvoke?: ObjectScriptCall<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const resolvedPrototype: OrdinaryObject<ScriptPropertyKey, unknown> =
    preparedPrototype !== undefined
      ? preparedPrototype
      : createObject<ScriptPropertyKey, unknown>(realm.objectPrototype);
  const agent = realm.agent;
  const entryContext = functionExecutionContext(realm);
  const constructor: OrdinaryObject<ScriptPropertyKey, unknown> =
    createConstructorObject<ScriptPropertyKey, unknown>(
      realm.functionPrototype,
      (_receiver, _args): unknown => {
        throw createRuntimeError(realm, "type");
      },
      (args, newTarget): unknown => {
        // OrdinaryCreateFromConstructor precedes PrepareForOrdinaryCall, so its
        // abrupt completions (such as GetFunctionRealm of a revoked proxy
        // newTarget) are created in the caller's realm, not the class realm.
        // A class constructor's own "prototype" is non-writable and
        // non-configurable, so when newTarget === constructor use it directly.
        const instance = createPrototypeInstance(
          newTarget === constructor
            ? resolvedPrototype
            : constructorPrototype(newTarget, "object", realm, hooks),
          realm,
          fields.length,
        );
        const trace = enterExecutionName(
          agent,
          "",
          entryContext.scriptOrModule,
        );
        const barrier = enterSourceCall(agent, undefined);
        const previousContext = agent.activeContext;
        const previousDepth = agent.executionContextDepth;
        agent.executionContextDepth = previousDepth + 1;
        agent.activeContext = entryContext;
        try {
          // InitializeInstanceElements precedes parameter defaults and the body.
          if (privateMethods.length !== 0)
            initializeClassPrivateMethods(instance, privateMethods, realm);
          if (initializers !== undefined && initializers.length !== 0)
            runClassInitializers(initializers, instance, realm);
          if (fields.length !== 0)
            initializeClassFields(instance, fields, realm, hooks);
          const returned =
            body === undefined ? undefined : body(instance, args, newTarget);
          if (viewObjectValue(returned, realm.objectPrototype) === undefined) {
            if (fields.length !== 0)
              finishReadonlyClassFields(
                instance,
                fields,
                realm,
                viewObjectValue(newTarget, realm.objectPrototype),
                constructor,
              );
            return instance;
          }
          return returned;
        } finally {
          agent.executionContextDepth = previousDepth;
          agent.activeContext = previousContext;
          exitSourceCall(agent, barrier);
          leaveExecutionName(agent, trace);
        }
      },
      classConstructorContext(realm),
    );
  initializeClassConstructor(
    constructor,
    resolvedPrototype,
    name,
    length,
    hooks,
  );
  if (scriptInvoke !== undefined) {
    constructor.internalRegisterCall = {
      context: entryContext,
      traceName: name,
      callerPolicy: "opaque",
      constructible: true,
      forwardingTag: 0,
      keepsCallerScript: false,
      invoke: undefined,
      invokeWide: undefined,
      scriptInvoke,
    };
  }
  return constructor;
}

/** Shared base/derived class identity and standard property attributes. */
export function initializeClassConstructor(
  constructor: OrdinaryObject<ScriptPropertyKey, unknown>,
  prototype: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: string,
  length: number,
  hooks: ObjectHooks<unknown>,
): void {
  makeMethod<ScriptPropertyKey, unknown>(constructor, prototype);
  functionMetadata(constructor, name, length, hooks);
  builtinProperty(constructor, "prototype", prototype, false, false, hooks);
  builtinProperty(prototype, "constructor", constructor, true, true, hooks);
}

/** Callable creation is shared by public and private methods/accessors. */
export function createClassMethod(
  home: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: string,
  length: number,
  implementation: ObjectCall<unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  source?: string,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const method = createCallableObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    implementation,
  );
  functionMetadata(method, name, length, hooks);
  if (source !== undefined)
    ensureExoticSlots(method).internalSourceText = source;
  makeMethod<ScriptPropertyKey, unknown>(method, home);
  return method;
}

/** Method target is the instance prototype or the class constructor. */
export function defineClassMethod(
  target: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: ScriptPropertyKey,
  length: number,
  implementation: ObjectCall<unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  source?: string,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const method = createClassMethod(
    target,
    propertyFunctionName(name),
    length,
    implementation,
    realm,
    hooks,
    source,
  );
  defineClassMethodValue(target, name, method, realm, hooks);
  return method;
}

/** Install an already-created method, including generator/async functions,
 * with class data-property attributes. Creation owns its home-object binding. */
export function defineClassMethodValue(
  target: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: ScriptPropertyKey,
  method: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  if (
    defineOwnProperty<ScriptPropertyKey, unknown>(
      target,
      name,
      {
        fields: 51,
        value: method,
        writable: true,
        enumerable: false,
        configurable: true,
        get: undefined,
        set: undefined,
      },
      hooks,
    ) !== "accepted"
  )
    throw createRuntimeError(realm, "type");
}

/** Specify just one accessor half so repeated getter/setter definitions merge. */
export function defineClassAccessor(
  target: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: ScriptPropertyKey,
  setter: boolean,
  implementation: ObjectCall<unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  length: number = setter ? 1 : 0,
  source?: string,
): void {
  const accessor = createClassMethod(
    target,
    (setter ? "set " : "get ") + propertyFunctionName(name),
    length,
    implementation,
    realm,
    hooks,
    source,
  );
  if (
    defineOwnProperty<ScriptPropertyKey, unknown>(
      target,
      name,
      {
        fields: setter ? 56 : 52,
        value: undefined,
        writable: false,
        get: setter ? undefined : accessor,
        set: setter ? accessor : undefined,
        enumerable: false,
        configurable: true,
      },
      hooks,
    ) !== "accepted"
  )
    throw createRuntimeError(realm, "type");
}
