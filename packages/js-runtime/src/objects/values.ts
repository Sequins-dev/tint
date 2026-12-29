import { primitiveContractBit } from "@tint/foundation/values/primitive-contract";
import { viewSymbolValue } from "./symbols.ts";
import {
  viewBigIntValue,
  bigIntToBoolean,
  bigIntToString,
  compareBigIntValues,
} from "./bigints.ts";
import { sameValue } from "./operators.ts";
import type { ScriptExecutionContext } from "./jobs.ts";
import { scriptPropertyKeyOrder } from "./symbols.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import type { Descriptor } from "../descriptors/index.ts";
import {
  allocOrdinaryObject0,
  allocOrdinaryObject1,
  allocOrdinaryObject2,
  allocOrdinaryObject3,
  allocOrdinaryObject4,
  allocOrdinaryObject5,
  allocOrdinaryObject6,
  allocOrdinaryObject7,
  createObject,
  createSizedObject,
  objectPrototype,
  createDataProperty,
  ensureColdSlots,
  ensureRareSlots,
  maxChildShapeKeys,
  objectInlineCapacityShift,
  ordinaryGetOwnProperty,
  findOrdinaryProperty,
  isOrdinaryPrototypeChain,
  propertyEpoch,
  prototypeChildShape,
  ensureExoticSlots,
  ensurePrototypeChildShape,
  ensurePrototypeChildShapeForCapacity,
  getProperty,
  setProperty,
  deleteProperty,
  setPrototype,
  markPrototype,
  cacheInheritedFirst,
  lookupCachedScriptProperty,
  lookupCachedStringPrimitiveProperty,
  cachedScriptPropertyValue,
  storeCachedScriptProperty,
  shapeKeyIndex,
  storedValue,
  computeShapeGroupSlots,
  inlineSlotBits,
  verifyInheritedMethodShape,
  type CallDispatchSite,
  type ConstructSite,
  type GlobalChainCache,
  type MethodDispatchSite,
  type PropertySpill,
  type ScriptPropertyCache,
  type ScriptShape,
  type ShapeGroupCache,
  type ObjectHooks,
  type ObjectRegisterCall,
  type ObjectScriptCall,
  type ObjectWideRegisterCall,
  type OrdinaryObject,
  objectFlagArrayData,
  objectFlagContractView,
  objectFlagDictionary,
  objectFlagExtensible,
  objectFlagGlobalStructure,
  objectFlagUsedAsPrototype,
  propertyAccessor,
  unwrapContractView,
} from "./operations.ts";
import { setPendingErrorMessage } from "../environments/records/index.ts";
import { arrayElementCount, readArrayElement } from "./array-elements.ts";
import { callObject, callObjectCore, constructObjectCore } from "./call.ts";
import { toObjectValue } from "./boxing.ts";
import {
  createRuntimeError,
  throwIfRuntimeError,
  type ErrorRealm,
} from "./errors.ts";
import {
  createPropertyEnumeration,
  type PropertyEnumeration,
} from "./enumeration.ts";

function describePrimitiveContractValueType(
  value: unknown,
  realm: ErrorRealm,
): string {
  if (value === null) return "null";
  const kind = typeof value;
  if (kind === "object") {
    if (viewBigIntValue(value) !== undefined) return "bigint";
    if (viewSymbolValue(value) !== undefined) return "symbol";
    const object = viewObjectValue(value, realm.objectPrototype);
    if (object?.internalRareSlots?.internalCall !== undefined)
      return "function";
    return "object";
  }
  return kind;
}

function describePrimitiveContractMask(allowed: number): string {
  const parts: string[] = [];
  if ((allowed & primitiveContractBit("number")) !== 0) parts.push("number");
  if ((allowed & primitiveContractBit("string")) !== 0) parts.push("string");
  if ((allowed & primitiveContractBit("boolean")) !== 0) parts.push("boolean");
  if ((allowed & primitiveContractBit("bigint")) !== 0) parts.push("bigint");
  if ((allowed & primitiveContractBit("symbol")) !== 0) parts.push("symbol");
  if ((allowed & primitiveContractBit("null")) !== 0) parts.push("null");
  if ((allowed & primitiveContractBit("undefined")) !== 0)
    parts.push("undefined");
  if ((allowed & primitiveContractBit("never")) !== 0) parts.push("never");
  return parts.length === 0 ? "never" : parts.join(" | ");
}

export function describeRuntimeValue(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  const symbol = viewSymbolValue(value);
  if (symbol !== undefined) {
    const description = symbol.description;
    return description === undefined
      ? "Symbol()"
      : "Symbol(" + description + ")";
  }
  const bigint = viewBigIntValue(value);
  if (bigint !== undefined) return bigIntToString(bigint, 10) ?? "BigInt";
  return "Value";
}

function propertyKeyText(key: ScriptPropertyKey): string {
  if (typeof key === "string") return key;
  const description = key.description;
  return description === undefined ? "Symbol()" : "Symbol(" + description + ")";
}

export function checkPrimitiveContract(
  realm: ErrorRealm,
  value: unknown,
  allowed: number,
): unknown {
  if (typeof value === "number") {
    if ((allowed & 8) !== 0) return value;
  } else if (typeof value === "string") {
    if ((allowed & 16) !== 0) return value;
  } else if (typeof value === "boolean") {
    if ((allowed & 4) !== 0) return value;
  } else if (value === undefined) {
    if ((allowed & 1) !== 0) return value;
  } else if (value === null) {
    if ((allowed & 2) !== 0) return value;
  } else if (acceptsPrimitiveContract(value, allowed)) {
    return value;
  }
  throw createRuntimeError(
    realm,
    "type",
    "Cannot assign " +
      describePrimitiveContractValueType(value, realm) +
      " to contracted " +
      describePrimitiveContractMask(allowed),
  );
}

export function acceptsPrimitiveContract(
  value: unknown,
  allowed: number,
): boolean {
  let kind = value === null ? "null" : typeof value;
  if (kind === "object") {
    if (
      (allowed & primitiveContractBit("bigint")) !== 0 &&
      viewBigIntValue(value) !== undefined
    )
      kind = "bigint";
    else if (
      (allowed & primitiveContractBit("symbol")) !== 0 &&
      viewSymbolValue(value) !== undefined
    )
      kind = "symbol";
  }
  return (allowed & primitiveContractBit(kind)) !== 0;
}

export function primitiveContractPredicate(
  allowed: number,
): ((value: unknown) => boolean) | undefined {
  if (allowed === 0) return undefined;
  return (value: unknown): boolean => acceptsPrimitiveContract(value, allowed);
}

export function checkPrimitiveRestArguments(
  realm: ErrorRealm,
  args: readonly unknown[],
  offset: number,
  allowed: number,
): void {
  for (let i = offset; i < args.length; i++)
    checkPrimitiveContract(realm, args[i], allowed);
}

/** Literal prototype setters bypass named properties and ignore primitive values. */
export function setObjectLiteralPrototype(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  value: unknown,
): void {
  if (value === null) {
    if (!setPrototype<ScriptPropertyKey, unknown>(object, undefined))
      throw "LITERAL_PROTOTYPE_INVARIANT";
    return;
  }
  const prototype = viewObjectValue(value, object);
  if (
    prototype !== undefined &&
    !setPrototype<ScriptPropertyKey, unknown>(object, prototype)
  )
    throw "LITERAL_PROTOTYPE_INVARIANT";
}

/** Nullish for-in sources are empty; other values use prototype-aware ToObject. */
export function enumerateObjectValue(
  value: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): {
  readonly error: "none" | "unsupported";
  readonly value: PropertyEnumeration<ScriptPropertyKey, unknown>;
} {
  let object: OrdinaryObject<ScriptPropertyKey, unknown> | undefined =
    undefined;
  if (value !== null && value !== undefined)
    object = toObjectValue(value, realm, hooks);
  const iterator = createPropertyEnumeration<ScriptPropertyKey, unknown>(
    object,
    (key): number => scriptPropertyKeyOrder(key),
  );
  return {
    error: "none",
    value: iterator,
  };
}

/** OrdinaryCreateFromConstructor(newTarget, "%Object.prototype%") for a
 * native entry's construction in its own realm, given the value of the
 * target's "prototype": an ordinary object with that prototype, or with the
 * realm's Object.prototype when the value is not an object. Constructs the
 * fast-mode object directly without generic createObject indirection. */
/** Allocate a constructor instance with `proto`, applying per-prototype
 * 8-allocation slack tracking (for non-Object.prototype prototypes) so
 * settled class and function constructors allocate exact inline-slot classes. */
export function createPrototypeInstance(
  proto: OrdinaryObject<ScriptPropertyKey, unknown> | undefined,
  realm: ErrorRealm,
  minCapacity: number = 0,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  if (proto === undefined)
    return createObject<ScriptPropertyKey, unknown>(undefined);
  if ((proto.internalFlags & objectFlagUsedAsPrototype) === 0)
    markPrototype<ScriptPropertyKey, unknown>(proto);
  const cold = proto.internalRareSlots?.internalColdSlots;
  if (cold !== undefined) {
    const settled = cold.internalSettledCapacity;
    if (settled >= 0) {
      if (settled === 0)
        return allocOrdinaryObject0(
          ensurePrototypeChildShapeForCapacity<ScriptPropertyKey, unknown>(
            proto,
            0,
            undefined,
          ),
          objectFlagExtensible | ((8 - 0) << objectInlineCapacityShift),
          undefined,
          undefined,
        );
      if (settled < 8) return createSizedObject(proto, settled);
    } else if (proto !== realm.objectPrototype) {
      const prev = cold.internalSlackSample;
      if (prev !== undefined) {
        if ((prev.internalFlags & objectFlagDictionary) !== 0) {
          cold.internalSlackMaxKeys = 8;
        } else {
          const prevShape = prev.internalShape;
          const prevKeys = prevShape === undefined ? 0 : prevShape.keys.length;
          if (prevKeys > cold.internalSlackMaxKeys)
            cold.internalSlackMaxKeys = prevKeys;
        }
      }
      if (minCapacity > cold.internalSlackMaxKeys)
        cold.internalSlackMaxKeys = minCapacity;
      const remaining = cold.internalSlackCount - 1;
      cold.internalSlackCount = remaining;
      if (remaining <= 0) {
        cold.internalSlackSample = undefined;
        const treeKeys = maxChildShapeKeys<ScriptPropertyKey, unknown>(
          proto.internalRareSlots?.internalChildShape,
        );
        const maxKeys =
          treeKeys > cold.internalSlackMaxKeys
            ? treeKeys
            : cold.internalSlackMaxKeys;
        const cap = maxKeys > 8 ? 8 : maxKeys;
        cold.internalSettledCapacity = cap;
        if (cap === 0)
          return allocOrdinaryObject0(
            ensurePrototypeChildShapeForCapacity<ScriptPropertyKey, unknown>(
              proto,
              0,
              undefined,
            ),
            objectFlagExtensible | ((8 - 0) << objectInlineCapacityShift),
            undefined,
            undefined,
          );
        if (cap < 8) return createSizedObject(proto, cap);
      }
    }
  } else if (proto !== realm.objectPrototype) {
    const created = ensureColdSlots<ScriptPropertyKey, unknown>(proto);
    created.internalSlackCount = 7;
    if (minCapacity > 0) created.internalSlackMaxKeys = minCapacity;
  }
  const instance: OrdinaryObject<ScriptPropertyKey, unknown> = {
    internalShape:
      proto.internalRareSlots?.internalChildShape ??
      ensurePrototypeChildShape<ScriptPropertyKey, unknown>(proto, undefined),
    internalFlags: objectFlagExtensible,
    internalArrayElements: undefined,
    internalRareSlots: undefined,
    internalPromiseData: undefined,
    internalValue0: undefined,
    internalValue1: undefined,
    internalValue2: undefined,
    internalValue3: undefined,
    internalValue4: undefined,
    internalValue5: undefined,
    internalValue6: undefined,
    internalValue7: undefined,
  };
  const coldAfter = proto.internalRareSlots?.internalColdSlots;
  if (
    coldAfter !== undefined &&
    coldAfter.internalSettledCapacity < 0 &&
    proto !== realm.objectPrototype
  )
    coldAfter.internalSlackSample = instance;
  return instance;
}
export function createSourceInstance(
  prototype: unknown,
  realm: ErrorRealm,
): unknown {
  const proto =
    viewObjectValue(prototype, realm.objectPrototype) ?? realm.objectPrototype;
  return createPrototypeInstance(proto, realm);
}

/** Side-effect-free ordinary own/inherited data property lookup on an object
 * with an entirely ordinary prototype chain. Marks every visited object as
 * used-as-prototype so any future mutation advances `propertyEpoch`. */
function readOrdinaryDataAndMark(
  start: OrdinaryObject<ScriptPropertyKey, unknown>,
  key: ScriptPropertyKey,
): { readonly ok: boolean; readonly value: unknown } {
  let cursor: OrdinaryObject<ScriptPropertyKey, unknown> | undefined = start;
  while (cursor !== undefined) {
    if (cursor.internalRareSlots?.internalMethods !== undefined)
      return { ok: false, value: undefined };
    if ((cursor.internalFlags & objectFlagUsedAsPrototype) === 0)
      markPrototype<ScriptPropertyKey, unknown>(cursor);
    const desc = ordinaryGetOwnProperty<ScriptPropertyKey, unknown>(
      cursor,
      key,
    );
    if (desc !== undefined) {
      if (desc.accessor) return { ok: false, value: undefined };
      return { ok: true, value: desc.value };
    }
    cursor = objectPrototype<ScriptPropertyKey, unknown>(cursor);
  }
  return { ok: false, value: undefined };
}

/** An object holding `keys` in creation order, as a constructor of `proto`
 * instances leaves it. Callers have checked that there are at most 8 keys. */
function constructProbe(
  proto: OrdinaryObject<ScriptPropertyKey, unknown>,
  keys: readonly ScriptPropertyKey[],
  realm: ErrorRealm,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  const probe = createSizedObject(proto, keys.length);
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (key === undefined) throw "CONSTRUCT_SITE_INVARIANT";
    if (
      !createDataProperty<ScriptPropertyKey, unknown>(
        probe,
        key,
        undefined,
        realm.objectHooks,
      )
    )
      return undefined;
  }
  return probe;
}

/** Verify and cache a constructor call site (direct or Prototype.js
 * `this.initialize.apply(this, arguments)` forwarding). Marks the constructor,
 * prototype chain, and (for forwarding) `initialize` / `Function.prototype`
 * chain with `markPrototype` so any mutation to `target.prototype`,
 * `proto.initialize`, `init.apply`, `Function.prototype.apply`, or any key in
 * `site.keys` on `proto`'s chain advances `propertyEpoch` and invalidates the
 * site. Returns true iff the site is warmed and safe for direct final-shape
 * allocation. Never invokes user code or mutates observable JS state. */
export function warmConstructSite(
  targetValue: unknown,
  expectedInit: OrdinaryObject<ScriptPropertyKey, unknown> | undefined,
  isForwarding: boolean,
  realm: ErrorRealm,
  site: ConstructSite,
): boolean {
  if (expectedInit === undefined) return false;
  const target = viewObjectValue(targetValue, realm.objectPrototype);
  if (
    target === undefined ||
    target.internalRareSlots?.internalMethods !== undefined
  )
    return false;
  if (isForwarding) {
    const reg = target.internalRareSlots?.internalRegisterCall;
    if (reg === undefined || reg.cold.forwardingTag !== 1) return false;
  } else if (target !== expectedInit) {
    return false;
  }
  const protoRead = readOrdinaryDataAndMark(target, "prototype");
  if (!protoRead.ok) return false;
  const proto = viewObjectValue(protoRead.value, realm.objectPrototype);
  if (proto === undefined) return false;
  if (isForwarding) {
    const initRead = readOrdinaryDataAndMark(proto, "initialize");
    if (!initRead.ok || initRead.value !== expectedInit) return false;
    const fnApply = realm.functionApply;
    if (fnApply === undefined) return false;
    const applyRead = readOrdinaryDataAndMark(expectedInit, "apply");
    if (!applyRead.ok || applyRead.value !== fnApply) return false;
  }
  const keys = site.constructKeys;
  if (keys.length > 8) return false;
  if (keys.length === 0) {
    if (proto.internalRareSlots?.internalMethods !== undefined) return false;
    if ((proto.internalFlags & objectFlagUsedAsPrototype) === 0)
      markPrototype<ScriptPropertyKey, unknown>(proto);
    const rootShape = ensurePrototypeChildShape<ScriptPropertyKey, unknown>(
      proto,
      undefined,
    );
    site.constructCtor = target;
    site.constructProto = proto;
    site.constructRoot = rootShape;
    site.constructShape = rootShape;
    site.constructEpoch = propertyEpoch.propertyEpochTick;
    return true;
  }
  let cursor: OrdinaryObject<ScriptPropertyKey, unknown> | undefined = proto;
  while (cursor !== undefined) {
    if (cursor.internalRareSlots?.internalMethods !== undefined) return false;
    if ((cursor.internalFlags & objectFlagUsedAsPrototype) === 0)
      markPrototype<ScriptPropertyKey, unknown>(cursor);
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      if (key === undefined) throw "CONSTRUCT_SITE_INVARIANT";
      const desc = ordinaryGetOwnProperty<ScriptPropertyKey, unknown>(
        cursor,
        key,
      );
      if (desc !== undefined && (desc.accessor || !desc.writable)) return false;
    }
    cursor = objectPrototype<ScriptPropertyKey, unknown>(cursor);
  }
  const probe = constructProbe(proto, keys, realm);
  if (probe === undefined) return false;
  const reached = probe.internalShape;
  const capacity = keys.length;
  if (
    (probe.internalFlags & objectFlagDictionary) !== 0 ||
    reached === undefined ||
    !reached.shared ||
    reached.inlineCapacity !== capacity ||
    reached.keys.length !== keys.length
  )
    return false;
  site.constructCtor = target;
  site.constructProto = proto;
  site.constructRoot = prototypeChildShape<ScriptPropertyKey, unknown>(
    proto,
    capacity,
  );
  site.constructShape = reached;
  site.constructEpoch = propertyEpoch.propertyEpochTick;
  return true;
}
/** Cache the method `key` that instances of a warm construct site inherit, as
 * the method site's first entry, which is the one generated code compares
 * with `site.constructShape`. This lets a scalar-replaced instance call the
 * method without being allocated for the lookup. Returns false, for the caller
 * to materialize the instance, when the method is absent, an accessor or
 * otherwise not cacheable. Never invokes user code. */
export function warmConstructedMethod(
  site: ConstructSite,
  key: string,
  realm: ErrorRealm,
  cache: ScriptPropertyCache,
): boolean {
  const proto = site.constructProto;
  const shape = site.constructShape;
  if (proto === undefined || shape === undefined) return false;
  const probe = constructProbe(proto, site.constructKeys, realm);
  if (probe === undefined || probe.internalShape !== shape) return false;
  const holder = lookupCachedScriptProperty(
    probe,
    key,
    cache,
    false,
    realm.agent.propertyStubCache,
    propertySlotWord(realm.objectPrototype),
  );
  if (holder === undefined || holder === probe) return false;
  const method = cache.foundValue;
  if (cache.foundIndex !== -1 || method === undefined) return false;
  cacheInheritedFirst(cache, shape, method);
  return true;
}

/** Verify and cache a static global-root member chain `root[keys[0]]...`.
 * Verifies every hop is an ordinary, non-exotic, non-array, non-aliased
 * namespace/function/prototype object whose resolved property is an ordinary
 * data property, BEFORE marking every visited object on every traversed
 * prototype chain with `markPrototype`. Never marks the global object itself
 * or user-class instances (objects whose prototype is neither `undefined`,
 * `Object.prototype`, `Function.prototype`, nor already a prototype). Caps
 * re-warms per site to prevent `propertyEpoch` thrashing on dynamic globals. */
/** Fast inline probe for a `GlobalChainCache`. Native code binds this to IR
 * `global-chain`; on miss it returns `site` (or the IR absent sentinel). */
export function cachedGlobalChain(site: GlobalChainCache): unknown {
  if (site.chainEpoch === site.chainEpochRef.propertyEpochTick)
    return site.chainValue;
  return site;
}

/** Whether `cachedGlobalChain` missed. Native code binds this to IR `absent-test`. */
export function absentGlobalChainValue(
  value: unknown,
  site: GlobalChainCache,
): boolean {
  return value === site;
}

/** Warm a `GlobalChainCache` for a static global-root member chain
 * (`A.B` .. `A.B.C.D`). Verifies every traversed object is an ordinary
 * non-exotic, non-array, non-aliased object and every property is a data
 * property BEFORE marking `globalObject` with `objectFlagGlobalStructure` and
 * each traversed namespace hop with `markPrototype`. Never marks `globalObject`
 * with `objectFlagUsedAsPrototype` or marks user-class instances. */
export function warmGlobalChain(
  globalObject: OrdinaryObject<ScriptPropertyKey, unknown>,
  cell: Descriptor<unknown>,
  rootValue: unknown,
  keys: readonly ScriptPropertyKey[],
  realm: ErrorRealm,
  site: GlobalChainCache,
): boolean {
  if (site.chainEpoch === -2) return false;
  const wasWarmed = site.chainEpoch >= 0;
  const keyCount = keys.length;
  if (keyCount === 0 || keyCount > 4) return false;
  const root = viewObjectValue(rootValue, realm.objectPrototype);
  if (root === undefined) return false;
  const visited: OrdinaryObject<ScriptPropertyKey, unknown>[] = [];
  let current: unknown = rootValue;
  for (let i = 0; i < keyCount; i++) {
    const key = keys[i];
    if (key === undefined) return false;
    const obj = viewObjectValue(current, realm.objectPrototype);
    if (obj === undefined) return false;
    const objProto = objectPrototype<ScriptPropertyKey, unknown>(obj);
    if (
      (obj.internalFlags & objectFlagUsedAsPrototype) === 0 &&
      objProto !== undefined &&
      objProto !== realm.objectPrototype &&
      objProto !== realm.functionPrototype
    )
      return false;
    let cursor: OrdinaryObject<ScriptPropertyKey, unknown> | undefined = obj;
    let found = false;
    let nextValue: unknown = undefined;
    while (cursor !== undefined) {
      if (
        cursor.internalRareSlots?.internalMethods !== undefined ||
        cursor.internalArrayElements !== undefined ||
        cursor.internalRareSlots?.internalColdSlots?.internalDataAliases !==
          undefined
      )
        return false;
      visited.push(cursor);
      const desc = ordinaryGetOwnProperty<ScriptPropertyKey, unknown>(
        cursor,
        key,
      );
      if (desc !== undefined) {
        if (desc.accessor) return false;
        found = true;
        nextValue = desc.value;
        break;
      }
      cursor = objectPrototype<ScriptPropertyKey, unknown>(cursor);
    }
    if (!found) return false;
    current = nextValue;
  }
  if (
    wasWarmed &&
    (site.chainCell !== cell ||
      site.chainRoot !== root ||
      site.chainValue !== current)
  ) {
    site.chainInvalidations++;
    if (site.chainInvalidations > 4) {
      site.chainEpoch = -2;
      site.chainCell = undefined;
      site.chainRoot = undefined;
      site.chainValue = undefined;
      return false;
    }
  }
  const watchState = cell.watchState ?? 0;
  if (watchState >= 8) {
    site.chainEpoch = -2;
    site.chainCell = undefined;
    site.chainRoot = undefined;
    site.chainValue = undefined;
    return false;
  }
  if ((globalObject.internalFlags & objectFlagGlobalStructure) === 0)
    globalObject.internalFlags |= objectFlagGlobalStructure;
  if ((watchState & 1) === 0) cell.watchState = watchState | 1;
  for (let i = 0; i < visited.length; i++) {
    const hop = visited[i];
    if (
      hop !== undefined &&
      (hop.internalFlags & objectFlagUsedAsPrototype) === 0
    )
      markPrototype<ScriptPropertyKey, unknown>(hop);
  }
  site.chainCell = cell;
  site.chainRoot = root;
  site.chainValue = current;
  site.chainEpoch = propertyEpoch.propertyEpochTick;
  return true;
}

/** Direct fixed-arity final-shape constructor allocators (0..8 own fields).
 * Callers guard with `warmConstructSite` (or its inline epoch/ctor fast check)
 * before evaluating constructor field values. When `recheckEpoch` is false,
 * the caller already proved no intervening code could mutate `propertyEpoch`. */
export function createConstructedObject0(
  site: ConstructSite,
  recheckEpoch: boolean,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  const proto = site.constructProto;
  const shape = site.constructShape;
  if (
    proto !== undefined &&
    shape !== undefined &&
    (!recheckEpoch ||
      site.constructEpoch === site.constructEpochRef.propertyEpochTick)
  )
    return {
      internalShape: shape,
      internalFlags: objectFlagExtensible,
      internalArrayElements: undefined,
      internalRareSlots: undefined,
      internalPromiseData: undefined,
      internalValue0: undefined,
      internalValue1: undefined,
      internalValue2: undefined,
      internalValue3: undefined,
      internalValue4: undefined,
      internalValue5: undefined,
      internalValue6: undefined,
      internalValue7: undefined,
    };
  return undefined;
}
export function createConstructedObject1(
  site: ConstructSite,
  v0: unknown,
  recheckEpoch: boolean,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  const proto = site.constructProto;
  const shape = site.constructShape;
  if (
    proto !== undefined &&
    shape !== undefined &&
    (!recheckEpoch ||
      site.constructEpoch === site.constructEpochRef.propertyEpochTick)
  )
    return allocOrdinaryObject1(
      shape,
      objectFlagExtensible | ((8 - 1) << objectInlineCapacityShift),
      v0,
    );
  return undefined;
}
export function createConstructedObject2(
  site: ConstructSite,
  v0: unknown,
  v1: unknown,
  recheckEpoch: boolean,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  const proto = site.constructProto;
  const shape = site.constructShape;
  if (
    proto !== undefined &&
    shape !== undefined &&
    (!recheckEpoch ||
      site.constructEpoch === site.constructEpochRef.propertyEpochTick)
  )
    return allocOrdinaryObject2(
      shape,
      objectFlagExtensible | ((8 - 2) << objectInlineCapacityShift),
      v0,
      v1,
    );
  return undefined;
}
export function createConstructedObject3(
  site: ConstructSite,
  v0: unknown,
  v1: unknown,
  v2: unknown,
  recheckEpoch: boolean,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  const proto = site.constructProto;
  const shape = site.constructShape;
  if (
    proto !== undefined &&
    shape !== undefined &&
    (!recheckEpoch ||
      site.constructEpoch === site.constructEpochRef.propertyEpochTick)
  )
    return allocOrdinaryObject3(
      shape,
      objectFlagExtensible | ((8 - 3) << objectInlineCapacityShift),
      v0,
      v1,
      v2,
    );
  return undefined;
}
export function createConstructedObject4(
  site: ConstructSite,
  v0: unknown,
  v1: unknown,
  v2: unknown,
  v3: unknown,
  recheckEpoch: boolean,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  const proto = site.constructProto;
  const shape = site.constructShape;
  if (
    proto !== undefined &&
    shape !== undefined &&
    (!recheckEpoch ||
      site.constructEpoch === site.constructEpochRef.propertyEpochTick)
  )
    return allocOrdinaryObject4(
      shape,
      objectFlagExtensible | ((8 - 4) << objectInlineCapacityShift),
      v0,
      v1,
      v2,
      v3,
    );
  return undefined;
}
export function createConstructedObject5(
  site: ConstructSite,
  v0: unknown,
  v1: unknown,
  v2: unknown,
  v3: unknown,
  v4: unknown,
  recheckEpoch: boolean,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  const proto = site.constructProto;
  const shape = site.constructShape;
  if (
    proto !== undefined &&
    shape !== undefined &&
    (!recheckEpoch ||
      site.constructEpoch === site.constructEpochRef.propertyEpochTick)
  )
    return allocOrdinaryObject5(
      shape,
      objectFlagExtensible | ((8 - 5) << objectInlineCapacityShift),
      v0,
      v1,
      v2,
      v3,
      v4,
    );
  return undefined;
}
export function createConstructedObject6(
  site: ConstructSite,
  v0: unknown,
  v1: unknown,
  v2: unknown,
  v3: unknown,
  v4: unknown,
  v5: unknown,
  recheckEpoch: boolean,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  const proto = site.constructProto;
  const shape = site.constructShape;
  if (
    proto !== undefined &&
    shape !== undefined &&
    (!recheckEpoch ||
      site.constructEpoch === site.constructEpochRef.propertyEpochTick)
  )
    return allocOrdinaryObject6(
      shape,
      objectFlagExtensible | ((8 - 6) << objectInlineCapacityShift),
      v0,
      v1,
      v2,
      v3,
      v4,
      v5,
    );
  return undefined;
}
export function createConstructedObject7(
  site: ConstructSite,
  v0: unknown,
  v1: unknown,
  v2: unknown,
  v3: unknown,
  v4: unknown,
  v5: unknown,
  v6: unknown,
  recheckEpoch: boolean,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  const proto = site.constructProto;
  const shape = site.constructShape;
  if (
    proto !== undefined &&
    shape !== undefined &&
    (!recheckEpoch ||
      site.constructEpoch === site.constructEpochRef.propertyEpochTick)
  )
    return allocOrdinaryObject7(
      shape,
      objectFlagExtensible | ((8 - 7) << objectInlineCapacityShift),
      v0,
      v1,
      v2,
      v3,
      v4,
      v5,
      v6,
    );
  return undefined;
}
export function createConstructedObject8(
  site: ConstructSite,
  v0: unknown,
  v1: unknown,
  v2: unknown,
  v3: unknown,
  v4: unknown,
  v5: unknown,
  v6: unknown,
  v7: unknown,
  recheckEpoch: boolean,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  const proto = site.constructProto;
  const shape = site.constructShape;
  if (
    proto !== undefined &&
    shape !== undefined &&
    (!recheckEpoch ||
      site.constructEpoch === site.constructEpochRef.propertyEpochTick)
  )
    return {
      internalShape: shape,
      internalFlags: objectFlagExtensible,
      internalArrayElements: undefined,
      internalRareSlots: undefined,
      internalPromiseData: undefined,
      internalValue0: v0,
      internalValue1: v1,
      internalValue2: v2,
      internalValue3: v3,
      internalValue4: v4,
      internalValue5: v5,
      internalValue6: v6,
      internalValue7: v7,
    };
  return undefined;
}

/** Side-effect-free cache warmer for an ordinary data property lookup on an
 * object with an ordinary prototype chain. Returns `cache` (absentPropertyValue)
 * without invoking any getter or exotic trap when the lookup cannot be cached
 * purely as an ordinary data read. */
export function warmOrdinaryDataProperty(
  value: unknown,
  key: string,
  realm: ErrorRealm,
  cache: ScriptPropertyCache,
): unknown {
  const object = viewObjectValue(value, realm.objectPrototype);
  if (
    object === undefined ||
    !isOrdinaryPrototypeChain<ScriptPropertyKey, unknown>(object)
  )
    return cache;
  const descriptor = findOrdinaryProperty<ScriptPropertyKey, unknown>(
    object,
    key,
  );
  if (descriptor === undefined || descriptor.accessor) return cache;
  return readCachedObjectValueProperty(
    value,
    key,
    realm.objectHooks,
    realm,
    cache,
  );
}

/** Native-only checked view, explicitly bound by the embedding build request.
 * The Script surface uses shared property keys and general unknown values. */
export function viewObjectValue(
  value: unknown,
  witness?: OrdinaryObject<ScriptPropertyKey, unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  throw "UNBOUND_OBJECT_VIEW";
}

/** Opaque reference brand for tag-5 identity comparisons against known
 * OrdinaryObject slots without dereferencing the heap descriptor. */
export interface ScriptObjectRef {
  readonly internalFlags?: number;
}

/** Extract the raw reference payload of a tag-5 general value without reading
 * its heap descriptor, or undefined for non-object tags. Only valid for
 * pointer-identity (`===`) comparisons against known OrdinaryObject values. */
export function objectReferenceOrUndefined(
  value: unknown,
): ScriptObjectRef | undefined {
  const object = viewObjectValue(value);
  if (object !== undefined) return object;
  if (viewBigIntValue(value) !== undefined) return {};
  if (viewSymbolValue(value) !== undefined) return {};
  return undefined;
}

/** Return `value` narrowed to `OrdinaryObject` iff `shape !== undefined`,
 * `value` is a tag-5 reference, and its word-0 (`internalShape`) equals `shape`.
 * Native code binds this to IR `shape-match` without a heap descriptor check. */
export function matchObjectShape(
  value: unknown,
  shape: ScriptShape | undefined,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  if (shape === undefined) return undefined;
  const object = viewObjectValue(value);
  if (object !== undefined && object.internalShape === shape) return object;
  return undefined;
}

/** Read inline fast-mode property slot `index` (`0..7`) of a proven
 * `OrdinaryObject`. Native code binds this to IR `record-slot-read`. */
export function readInlineSlot(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  index: number,
): unknown {
  switch (index) {
    case 0:
      return object.internalValue0;
    case 1:
      return object.internalValue1;
    case 2:
      return object.internalValue2;
    case 3:
      return object.internalValue3;
    case 4:
      return object.internalValue4;
    case 5:
      return object.internalValue5;
    case 6:
      return object.internalValue6;
    case 7:
      return object.internalValue7;
    default:
      throw "INLINE_SLOT_INDEX_INVARIANT";
  }
}

/** Write inline fast-mode property slot `index` (`0..7`) of a proven
 * `OrdinaryObject`. Native code binds this to IR `record-slot-write`. */
export function writeInlineSlot(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  index: number,
  value: unknown,
): void {
  switch (index) {
    case 0:
      object.internalValue0 = value;
      return;
    case 1:
      object.internalValue1 = value;
      return;
    case 2:
      object.internalValue2 = value;
      return;
    case 3:
      object.internalValue3 = value;
      return;
    case 4:
      object.internalValue4 = value;
      return;
    case 5:
      object.internalValue5 = value;
      return;
    case 6:
      object.internalValue6 = value;
      return;
    case 7:
      object.internalValue7 = value;
      return;
    default:
      throw "INLINE_SLOT_INDEX_INVARIANT";
  }
}

/** Warm a 2-entry `ShapeGroupCache` for `value`. Returns `value` narrowed to
 * `OrdinaryObject` on success (with its packed slot map in `cache.groupSlots0`)
 * or `undefined` when `value` cannot use direct inline slots. */
export function warmShapeGroup(
  value: unknown,
  cache: ShapeGroupCache,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  const object = viewObjectValue(value);
  if (object === undefined) {
    cache.groupMisses++;
    return undefined;
  }
  const shape = object.internalShape;
  if (shape === undefined) {
    cache.groupMisses++;
    return undefined;
  }
  if (cache.groupShape1 === shape) {
    const prevShape = cache.groupShape0;
    const prevSlots = cache.groupSlots0;
    cache.groupShape0 = shape;
    cache.groupSlots0 = cache.groupSlots1;
    cache.groupShape1 = prevShape;
    cache.groupSlots1 = prevSlots;
    return object;
  }
  const packed = computeShapeGroupSlots(
    object,
    cache.groupKeys,
    cache.groupWrittenMask,
  );
  if (packed < 0) {
    cache.groupMisses++;
    return undefined;
  }
  if (cache.groupShape0 !== shape) {
    cache.groupShape1 = cache.groupShape0;
    cache.groupSlots1 = cache.groupSlots0;
    cache.groupShape0 = shape;
    cache.groupSlots0 = packed;
    if (cache.groupShape1 !== undefined) cache.groupMisses++;
  } else {
    cache.groupSlots0 = packed;
  }
  return object;
}

/** Probe a 4-entry epoch-guarded `MethodDispatchSite`. Returns the matched
 * candidate index (`dispatchTarget0..3`) on hit or `-1` on miss. Native code
 * binds this to IR `method-dispatch`. */
export function probeMethodDispatch(
  receiver: unknown,
  site: MethodDispatchSite,
): number {
  if (site.dispatchEpoch !== site.dispatchEpochRef.propertyEpochTick) return -1;
  const object = viewObjectValue(receiver);
  if (object === undefined) return -1;
  const shape = object.internalShape;
  if (shape === undefined) return -1;
  if (shape === site.dispatchShape0)
    return site.dispatchTarget0 / Number.MIN_VALUE;
  if (shape === site.dispatchShape1)
    return site.dispatchTarget1 / Number.MIN_VALUE;
  if (shape === site.dispatchShape2)
    return site.dispatchTarget2 / Number.MIN_VALUE;
  if (shape === site.dispatchShape3)
    return site.dispatchTarget3 / Number.MIN_VALUE;
  return -1;
}

/** Warm a `MethodDispatchSite` entry mapping `receiver`'s shape to candidate
 * `targetIndex` when `prop` (and any `extraProps` / `extraCallees` for direct
 * nested `this.m()` calls) are verified inherited data properties. Returns true
 * when every check succeeded and the shape is safe for direct dispatch. */
export function warmMethodDispatch(
  receiver: unknown,
  prop: string,
  callee: unknown,
  targetIndex: number,
  site: MethodDispatchSite,
  extraProps?: readonly string[] | undefined,
  extraCallees?: readonly unknown[] | undefined,
  exactKeys?: readonly string[] | undefined,
  writtenMask?: number | undefined,
): boolean {
  const object = viewObjectValue(receiver);
  if (object === undefined) {
    site.dispatchMisses++;
    return false;
  }
  const shape = verifyInheritedMethodShape(object, prop, callee);
  if (shape === undefined) {
    site.dispatchMisses++;
    return false;
  }
  if (
    exactKeys !== undefined &&
    computeShapeGroupSlots(object, exactKeys, (writtenMask ?? 0) | 0x100) < 0
  ) {
    site.dispatchMisses++;
    return false;
  }
  if (extraProps !== undefined && extraCallees !== undefined) {
    for (let i = 0; i < extraProps.length; i++) {
      const ep = extraProps[i];
      if (
        ep === undefined ||
        verifyInheritedMethodShape(object, ep, extraCallees[i]) === undefined
      ) {
        site.dispatchMisses++;
        return false;
      }
    }
  }
  const targetBits = inlineSlotBits(targetIndex);
  const epoch = propertyEpoch.propertyEpochTick;
  if (site.dispatchEpoch !== epoch) {
    site.dispatchShape0 = shape;
    site.dispatchTarget0 = targetBits;
    site.dispatchShape1 = undefined;
    site.dispatchTarget1 = 0;
    site.dispatchShape2 = undefined;
    site.dispatchTarget2 = 0;
    site.dispatchShape3 = undefined;
    site.dispatchTarget3 = 0;
    site.dispatchEpoch = epoch;
    return true;
  }
  if (site.dispatchShape0 === shape) {
    site.dispatchTarget0 = targetBits;
    return true;
  }
  if (site.dispatchShape1 === shape) {
    site.dispatchTarget1 = targetBits;
    return true;
  }
  if (site.dispatchShape2 === shape) {
    site.dispatchTarget2 = targetBits;
    return true;
  }
  if (site.dispatchShape3 === shape) {
    site.dispatchTarget3 = targetBits;
    return true;
  }
  if (site.dispatchShape0 === undefined) {
    site.dispatchShape0 = shape;
    site.dispatchTarget0 = targetBits;
  } else if (site.dispatchShape1 === undefined) {
    site.dispatchShape1 = shape;
    site.dispatchTarget1 = targetBits;
  } else if (site.dispatchShape2 === undefined) {
    site.dispatchShape2 = shape;
    site.dispatchTarget2 = targetBits;
  } else if (site.dispatchShape3 === undefined) {
    site.dispatchShape3 = shape;
    site.dispatchTarget3 = targetBits;
  } else {
    site.dispatchMisses++;
  }
  return true;
}

/** Probe a 4-entry epoch-guarded `CallDispatchSite`. Returns entry index `0..3`
 * on hit or `-1` on miss. Native code binds this to IR `call-dispatch`. */
export function probeCallDispatch(
  receiver: unknown,
  site: CallDispatchSite,
): number {
  if (site.dispatchEpoch !== site.dispatchEpochRef.propertyEpochTick) return -1;
  const object = viewObjectValue(receiver);
  if (object === undefined) return -1;
  const shape = object.internalShape;
  if (shape === undefined) return -1;
  if (shape === site.dispatchShape0) return 0;
  if (shape === site.dispatchShape1) return 1;
  if (shape === site.dispatchShape2) return 2;
  if (shape === site.dispatchShape3) return 3;
  return -1;
}

/** Read cached callee slot `index` (`0..3`) from a `CallDispatchSite`.
 * Native code binds this to IR `record-slot-read`. */
export function readCallCallee(
  site: CallDispatchSite,
  index: number,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  switch (index) {
    case 0:
      return site.callCallee0;
    case 1:
      return site.callCallee1;
    case 2:
      return site.callCallee2;
    case 3:
      return site.callCallee3;
    default:
      throw "CALL_DISPATCH_INDEX_INVARIANT";
  }
}

/** Read cached script call entry slot `index` (`0..3`) from a
 * `CallDispatchSite`. Native code binds this to IR `record-slot-read`. */
export function readCallEntry(
  site: CallDispatchSite,
  index: number,
): ObjectScriptCall<unknown> | undefined {
  switch (index) {
    case 0:
      return site.callEntry0;
    case 1:
      return site.callEntry1;
    case 2:
      return site.callEntry2;
    case 3:
      return site.callEntry3;
    default:
      throw "CALL_DISPATCH_INDEX_INVARIANT";
  }
}

/** Read cached builtin register-call slot `index` (`0..3`) from a
 * `CallDispatchSite`. Native code binds this to IR `record-slot-read`. */
export function readCallInvoke(
  site: CallDispatchSite,
  index: number,
): ObjectRegisterCall<unknown> | undefined {
  switch (index) {
    case 0:
      return site.callInvoke0;
    case 1:
      return site.callInvoke1;
    case 2:
      return site.callInvoke2;
    case 3:
      return site.callInvoke3;
    default:
      throw "CALL_DISPATCH_INDEX_INVARIANT";
  }
}

/** Read cached builtin wide register-call slot `index` (`0..3`) from a
 * `CallDispatchSite`. Native code binds this to IR `record-slot-read`. */
export function readCallWideInvoke(
  site: CallDispatchSite,
  index: number,
): ObjectWideRegisterCall<unknown> | undefined {
  switch (index) {
    case 0:
      return site.callWideInvoke0;
    case 1:
      return site.callWideInvoke1;
    case 2:
      return site.callWideInvoke2;
    case 3:
      return site.callWideInvoke3;
    default:
      throw "CALL_DISPATCH_INDEX_INVARIANT";
  }
}

/** Resolve `callee`'s script call entry and warm `site` when `receiver`
 * inherits `callee` as an ordinary non-accessor data property on `prop`. */
export function warmCallDispatch(
  receiver: unknown,
  prop: string,
  callee: unknown,
  realm: ErrorRealm,
  site: CallDispatchSite,
): ObjectScriptCall<unknown> | undefined {
  const entry = resolveScriptCallEntry(callee, realm);
  const calleeObj = viewObjectValue(callee);
  const recvObj = viewObjectValue(receiver);
  if (calleeObj === undefined || recvObj === undefined) {
    site.dispatchMisses++;
    return entry;
  }
  const rawReg =
    entry === undefined
      ? calleeObj.internalRareSlots?.internalRegisterCall
      : undefined;
  const active = realm.agent.activeContext;
  const cold =
    rawReg !== undefined &&
    (calleeObj.internalRareSlots?.internalExecutionContext === undefined ||
      (active !== undefined &&
        active.realm === rawReg.context.realm &&
        rawReg.cold.keepsCallerScript))
      ? rawReg.cold
      : undefined;
  const regInvoke = cold === undefined ? undefined : cold.invoke;
  const regWide = cold === undefined ? undefined : cold.invokeWide;
  if (entry === undefined && regInvoke === undefined && regWide === undefined) {
    site.dispatchMisses++;
    return undefined;
  }
  const shape = verifyInheritedMethodShape(recvObj, prop, callee);
  if (shape === undefined) {
    site.dispatchMisses++;
    return entry;
  }
  const epoch = propertyEpoch.propertyEpochTick;
  if (site.dispatchEpoch !== epoch) {
    site.dispatchShape0 = shape;
    site.callCallee0 = calleeObj;
    site.callEntry0 = entry;
    site.callInvoke0 = regInvoke;
    site.callWideInvoke0 = regWide;
    site.dispatchShape1 = undefined;
    site.callCallee1 = undefined;
    site.callEntry1 = undefined;
    site.callInvoke1 = undefined;
    site.callWideInvoke1 = undefined;
    site.dispatchShape2 = undefined;
    site.callCallee2 = undefined;
    site.callEntry2 = undefined;
    site.callInvoke2 = undefined;
    site.callWideInvoke2 = undefined;
    site.dispatchShape3 = undefined;
    site.callCallee3 = undefined;
    site.callEntry3 = undefined;
    site.callInvoke3 = undefined;
    site.callWideInvoke3 = undefined;
    site.dispatchEpoch = epoch;
    return entry;
  }
  if (site.dispatchShape0 === shape) {
    site.callCallee0 = calleeObj;
    site.callEntry0 = entry;
    site.callInvoke0 = regInvoke;
    site.callWideInvoke0 = regWide;
    return entry;
  }
  if (site.dispatchShape1 === shape) {
    site.callCallee1 = calleeObj;
    site.callEntry1 = entry;
    site.callInvoke1 = regInvoke;
    site.callWideInvoke1 = regWide;
    return entry;
  }
  if (site.dispatchShape2 === shape) {
    site.callCallee2 = calleeObj;
    site.callEntry2 = entry;
    site.callInvoke2 = regInvoke;
    site.callWideInvoke2 = regWide;
    return entry;
  }
  if (site.dispatchShape3 === shape) {
    site.callCallee3 = calleeObj;
    site.callEntry3 = entry;
    site.callInvoke3 = regInvoke;
    site.callWideInvoke3 = regWide;
    return entry;
  }
  if (site.dispatchShape0 === undefined) {
    site.dispatchShape0 = shape;
    site.callCallee0 = calleeObj;
    site.callEntry0 = entry;
    site.callInvoke0 = regInvoke;
    site.callWideInvoke0 = regWide;
  } else if (site.dispatchShape1 === undefined) {
    site.dispatchShape1 = shape;
    site.callCallee1 = calleeObj;
    site.callEntry1 = entry;
    site.callInvoke1 = regInvoke;
    site.callWideInvoke1 = regWide;
  } else if (site.dispatchShape2 === undefined) {
    site.dispatchShape2 = shape;
    site.callCallee2 = calleeObj;
    site.callEntry2 = entry;
    site.callInvoke2 = regInvoke;
    site.callWideInvoke2 = regWide;
  } else if (site.dispatchShape3 === undefined) {
    site.dispatchShape3 = shape;
    site.callCallee3 = calleeObj;
    site.callEntry3 = entry;
    site.callInvoke3 = regInvoke;
    site.callWideInvoke3 = regWide;
  } else {
    site.dispatchMisses++;
  }
  return entry;
}

/** True when `value` is an OrdinaryObject (ECMAScript Object/Function/Proxy).
 * Native code binds this to IR general-record-is (`operation: "test"`). */
export function isOrdinaryObject(
  value: unknown,
  witness?: OrdinaryObject<ScriptPropertyKey, unknown>,
): boolean {
  return viewObjectValue(value, witness) !== undefined;
}

/** Resolve a callee's native script entry closure for a direct call in
 * `realm`'s active execution context, or undefined when the call must take the
 * general path. Native code binds this to IR script-entry. */
export function resolveScriptCallEntry(
  callee: unknown,
  realm: ErrorRealm,
): ObjectScriptCall<unknown> | undefined {
  const object = viewTypeofObject(callee);
  const slot =
    object === undefined
      ? undefined
      : object.internalRareSlots?.internalRegisterCall;
  if (slot === undefined) return undefined;
  const entry = slot.scriptInvoke;
  if (entry === undefined) return undefined;
  const context = slot.context;
  const active = realm.agent.activeContext;
  if (
    context !== active &&
    (active === undefined ||
      context.realm !== active.realm ||
      context.scriptOrModule !== active.scriptOrModule)
  )
    return undefined;
  return entry;
}

/** The native script entry of a source function of `realm` that belongs to
 * another Script or module than the caller. Its caller brackets the call with
 * enterScriptCallContext and leaveScriptCallContext; the entry's activation
 * record already names the callee for traces and caller reflection. */
export function resolveCrossContextEntry(
  callee: unknown,
  realm: ErrorRealm,
): ObjectScriptCall<unknown> | undefined {
  const slot =
    viewTypeofObject(callee)?.internalRareSlots?.internalRegisterCall;
  return slot !== undefined && slot.context.realm === realm
    ? slot.scriptInvoke
    : undefined;
}
/** Make the execution context of `callee`, whose entry
 * resolveCrossContextEntry returned, active. Returns the caller's context. */
export function enterScriptCallContext(
  callee: unknown,
  realm: ErrorRealm,
): ScriptExecutionContext | undefined {
  const slot =
    viewTypeofObject(callee)?.internalRareSlots?.internalRegisterCall;
  if (slot === undefined) throw "SCRIPT_CALL_CONTEXT_INVARIANT";
  const agent = realm.agent,
    previous = agent.activeContext;
  agent.executionContextDepth = agent.executionContextDepth + 1;
  agent.activeContext = slot.context;
  return previous;
}
export function leaveScriptCallContext(
  realm: ErrorRealm,
  previous: ScriptExecutionContext | undefined,
): void {
  const agent = realm.agent;
  agent.executionContextDepth = agent.executionContextDepth - 1;
  agent.activeContext = previous;
}

/** As resolveScriptCallEntry, requiring an ordinary constructor. */
export function resolveScriptConstructEntry(
  callee: unknown,
  realm: ErrorRealm,
): ObjectScriptCall<unknown> | undefined {
  const object = viewTypeofObject(callee);
  const slot =
    object === undefined
      ? undefined
      : object.internalRareSlots?.internalRegisterCall;
  if (slot === undefined || !slot.constructible) return undefined;
  const entry = slot.scriptInvoke;
  if (entry === undefined) return undefined;
  const context = slot.context;
  const active = realm.agent.activeContext;
  if (
    context !== active &&
    (active === undefined ||
      context.realm !== active.realm ||
      context.scriptOrModule !== active.scriptOrModule)
  )
    return undefined;
  return entry;
}

/** In-place (`0..7`) or spilled (`>= 8`) value `index` of a fast-mode Script
 * object, as the portable bodies of the generated caches' functions read it. */
export function readPropertyValueSlot(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  index: number,
): unknown {
  const capacity = 8 - ((object.internalFlags >>> 9) & 15);
  if (index >= capacity) {
    const offset = index - capacity;
    let chunkIndex = offset >>> 4;
    const rare = object.internalRareSlots;
    let chunk: PropertySpill<unknown> | undefined =
      rare === undefined ? undefined : rare.internalValues;
    while (chunkIndex > 0 && chunk !== undefined) {
      chunk = chunk.next;
      chunkIndex--;
    }
    if (chunk === undefined) return undefined;
    switch (offset & 15) {
      case 0:
        return chunk.v0;
      case 1:
        return chunk.v1;
      case 2:
        return chunk.v2;
      case 3:
        return chunk.v3;
      case 4:
        return chunk.v4;
      case 5:
        return chunk.v5;
      case 6:
        return chunk.v6;
      case 7:
        return chunk.v7;
      case 8:
        return chunk.v8;
      case 9:
        return chunk.v9;
      case 10:
        return chunk.v10;
      case 11:
        return chunk.v11;
      case 12:
        return chunk.v12;
      case 13:
        return chunk.v13;
      case 14:
        return chunk.v14;
      case 15:
        return chunk.v15;
    }
    throw "PROPERTY_SLOT_INVARIANT";
  }
  switch (index) {
    case 0:
      return object.internalValue0;
    case 1:
      return object.internalValue1;
    case 2:
      return object.internalValue2;
    case 3:
      return object.internalValue3;
    case 4:
      return object.internalValue4;
    case 5:
      return object.internalValue5;
    case 6:
      return object.internalValue6;
    case 7:
      return object.internalValue7;
  }
  throw "PROPERTY_SLOT_INVARIANT";
}
/** Store in-place value `index` of a fast-mode Script object. */
export function writePropertyValueSlot(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  index: number,
  value: unknown,
): void {
  switch (index) {
    case 0:
      object.internalValue0 = value;
      return;
    case 1:
      object.internalValue1 = value;
      return;
    case 2:
      object.internalValue2 = value;
      return;
    case 3:
      object.internalValue3 = value;
      return;
    case 4:
      object.internalValue4 = value;
      return;
    case 5:
      object.internalValue5 = value;
      return;
    case 6:
      object.internalValue6 = value;
      return;
    case 7:
      object.internalValue7 = value;
      return;
  }
  throw "PROPERTY_SLOT_INVARIANT";
}

/** The word index of internalValue0 in an ordinary object record. Native
 * code binds this to the layout's constant (field-word); unbound, value
 * words start at 2 so slot 0 stays reserved for directly cached inherited
 * values. */
export function propertySlotWord(
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): number {
  return 2;
}

/** The value of `value`'s own data property cached at `site`: its shape is
 * one of the site's own entry shapes, which proves the property and its
 * slot. Otherwise the site itself, which absentPropertyValue recognizes and
 * no property holds. Native code binds this to IR property-load, whose miss
 * is a dedicated non-value. */
export function cachedOwnPropertyValue(
  value: unknown,
  site: ScriptPropertyCache,
): unknown {
  const object = viewTypeofObject(value);
  if (object === undefined) return site;
  // The entries in order, as generated code tests them (a retained
  // declaration reads the site's fields directly).
  const shape = object.internalShape;
  let slot = 0;
  if (shape === site.ownShape) slot = site.ownSlot;
  else if (shape === site.ownShape1) slot = site.ownSlot1;
  else if (shape === site.ownShape2) slot = site.ownSlot2;
  else if (shape === site.ownShape3) slot = site.ownSlot3;
  else return site;
  if (slot < 0) {
    const raw = -slot / Number.MIN_VALUE;
    return readPropertyValueSlot(
      object,
      8 -
        ((object.internalFlags >>> 9) & 15) +
        ((raw >>> 16) << 4) +
        (((raw & 0xffff) - 2) >>> 1),
    );
  }
  return readPropertyValueSlot(object, (slot / Number.MIN_VALUE - 2) / 2);
}

/** As cachedOwnPropertyValue, for a method site: a directly cached inherited
 * value (slot === 0, valid across any prototype depth, spilled slots,
 * dictionary-mode prototypes, and String primitives while the epoch holds),
 * or a data property of the receiver itself when slot !== 0. */
export function cachedInheritedPropertyValue(
  value: unknown,
  site: ScriptPropertyCache,
): unknown {
  const object = viewTypeofObject(value);
  const shape =
    object !== undefined
      ? object.internalShape
      : typeof value === "string"
        ? site.stringShape
        : undefined;
  if (
    shape === undefined ||
    site.inheritedEpochs.propertyEpochTick !== site.inheritedEpoch
  )
    return site;
  let slot = 0,
    direct: unknown = undefined;
  if (shape === site.inheritedShape) {
    slot = site.inheritedSlot;
    direct = site.inheritedValue;
  } else if (shape === site.inheritedShape1) {
    slot = site.inheritedSlot1;
    direct = site.inheritedValue1;
  } else if (shape === site.inheritedShape2) {
    slot = site.inheritedSlot2;
    direct = site.inheritedValue2;
  } else if (shape === site.inheritedShape3) {
    slot = site.inheritedSlot3;
    direct = site.inheritedValue3;
  } else if (shape === site.inheritedShape4) {
    slot = site.inheritedSlot4;
    direct = site.inheritedValue4;
  } else if (shape === site.inheritedShape5) {
    slot = site.inheritedSlot5;
    direct = site.inheritedValue5;
  } else if (shape === site.inheritedShape6) {
    slot = site.inheritedSlot6;
    direct = site.inheritedValue6;
  } else if (shape === site.inheritedShape7) {
    slot = site.inheritedSlot7;
    direct = site.inheritedValue7;
  } else return site;
  if (slot === 0) return direct;
  if (object === undefined) return site;
  if (slot < 0) {
    const raw = -slot / Number.MIN_VALUE;
    return readPropertyValueSlot(
      object,
      8 -
        ((object.internalFlags >>> 9) & 15) +
        ((raw >>> 16) << 4) +
        (((raw & 0xffff) - 2) >>> 1),
    );
  }
  return readPropertyValueSlot(object, (slot / Number.MIN_VALUE - 2) / 2);
}

/** Whether a cached read missed. Native code binds it to the miss test of
 * IR property-load. */
export function absentPropertyValue(
  value: unknown,
  site: ScriptPropertyCache,
): boolean {
  return value === site;
}

/** Store `value` through the site's store cache: to the cached writable own
 * data property, or by the cached transition that adds one (valid while no
 * prototype changed shape since: see propertyEpoch). False when the cache
 * does not apply. Native code binds this to IR property-store. */
export function cachedPropertyStore(
  target: unknown,
  value: unknown,
  site: ScriptPropertyCache,
): boolean {
  const object = viewTypeofObject(target);
  if (object === undefined) return false;
  const shape = object.internalShape;
  let slot = 0;
  let transition = site.storeTransition;
  let epoch = 0;
  if (shape === site.storeShape) {
    slot = site.storeSlot;
    transition = site.storeTransition;
    epoch = site.storeEpoch;
  } else if (shape === site.storeShape1) {
    slot = site.storeSlot1;
    transition = site.storeTransition1;
    epoch = site.storeEpoch1;
  } else if (shape === site.storeShape2) {
    slot = site.storeSlot2;
    transition = site.storeTransition2;
    epoch = site.storeEpoch2;
  } else if (shape === site.storeShape3) {
    slot = site.storeSlot3;
    transition = site.storeTransition3;
    epoch = site.storeEpoch3;
  } else return false;
  if (transition !== undefined) {
    if (site.epoch.propertyEpochTick !== epoch) return false;
    object.internalShape = transition;
  }
  writePropertyValueSlot(object, (slot / Number.MIN_VALUE - 2) / 2, value);
  return true;
}

/** Concrete host-authorized object view for weak-directory lookup. Unlike the
 * generic embedding API it needs no witness value, which could accidentally
 * retain an otherwise unreachable registry's realm through that directory.
 * Delegates to the descriptor-only typeof object view when a program does not
 * bind `viewWeakRegistryOwner` separately. */
export function viewWeakRegistryOwner(
  value: unknown,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  return viewTypeofObject(value);
}

/** IsArray follows proxy targets without invoking handler traps. */
export function isArrayValue(value: unknown, realm: ErrorRealm): boolean {
  let object = viewObjectValue(value, realm.objectPrototype);
  while (object !== undefined) {
    if ((object.internalFlags & objectFlagContractView) !== 0) {
      object = unwrapContractView<ScriptPropertyKey, unknown>(object);
    }
    const exotic = object.internalRareSlots?.internalExoticSlots;
    const proxy = exotic === undefined ? undefined : exotic.internalProxyData;
    if (proxy === undefined)
      return (object.internalFlags & objectFlagArrayData) !== 0;
    if (proxy.target === undefined)
      throw createRuntimeError(
        realm,
        "type",
        "Cannot perform 'IsArray' on a proxy that has been revoked",
      );
    object = proxy.target;
  }
  return false;
}

/** The classifier needs only a descriptor, even before a realm is created. */
export function viewTypeofObject(
  value: unknown,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  throw "UNBOUND_TYPEOF_OBJECT_VIEW";
}

export function objectTypeof(
  value: unknown,
  object: OrdinaryObject<ScriptPropertyKey, unknown> | undefined,
): string {
  if (viewSymbolValue(value) !== undefined) return "symbol";
  if (viewBigIntValue(value) !== undefined) return "bigint";
  // Retained typeof helpers reach this classifier, and retained code may
  // not call into other modules, so it reads the exotic slot directly
  // instead of through exoticSlots.
  const exotic =
    object === undefined
      ? undefined
      : object.internalRareSlots?.internalExoticSlots;
  if (exotic !== undefined && exotic.internalIsHTMLDDA) return "undefined";
  if (
    object !== undefined &&
    object.internalRareSlots?.internalCall !== undefined
  )
    return "function";
  // Runtime internals use raw typeof. In particular this fallback recognizes
  // primitives and native closures without recursing through this classifier.
  return typeof value;
}

export function objectValueTypeof(
  value: unknown,
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): string {
  return objectTypeof(value, viewObjectValue(value, witness));
}

export function generalValueTypeof(value: unknown): string {
  return objectTypeof(value, viewTypeofObject(value));
}

export function scriptIsHTMLDDA(
  value: unknown,
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): boolean {
  const object = viewObjectValue(value, witness);
  const exotic =
    object === undefined
      ? undefined
      : object.internalRareSlots?.internalExoticSlots;
  return exotic !== undefined && exotic.internalIsHTMLDDA;
}

/** Annex B.3.6 [[IsHTMLDDA]] objects are host-defined. Code lowered for a
 * host that creates none omits their checks and excludes them when its
 * module initializes; a host marks each object through
 * markHTMLDDAObject. Either step after the other is an image configuration
 * error, never a silent change of `==` semantics. */
let htmlDDAObjects: "unknown" | "present" | "excluded" = "unknown";

export function markHTMLDDAObject(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
): void {
  if (htmlDDAObjects === "excluded")
    throw "IsHTMLDDA objects were excluded by code lowered without them";
  htmlDDAObjects = "present";
  ensureExoticSlots(object).internalIsHTMLDDA = true;
}

export function excludeHTMLDDAObjects(): void {
  if (htmlDDAObjects === "present")
    throw "code lowered without IsHTMLDDA objects runs beside one";
  htmlDDAObjects = "excluded";
}

export function scriptBoolean(
  value: unknown,
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): boolean {
  const object = viewObjectValue(value, witness);
  const exotic =
    object === undefined
      ? undefined
      : object.internalRareSlots?.internalExoticSlots;
  if (exotic !== undefined && exotic.internalIsHTMLDDA) return false;
  const bigint = viewBigIntValue(value);
  return bigint === undefined ? !!value : bigIntToBoolean(bigint);
}
function isNonBigIntPrimitive(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "undefined" ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  );
}
export function scriptStrictEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (isNonBigIntPrimitive(left) || isNonBigIntPrimitive(right)) return false;
  if (typeof left === "object" && typeof right === "object") {
    const lo = viewObjectValue(left);
    if (lo !== undefined) {
      const ro = viewObjectValue(right);
      if (ro !== undefined) {
        return (
          ((lo.internalFlags | ro.internalFlags) & objectFlagContractView) !==
            0 &&
          unwrapContractView<ScriptPropertyKey, unknown>(lo) ===
            unwrapContractView<ScriptPropertyKey, unknown>(ro)
        );
      }
      return false;
    }
  }
  const a = viewBigIntValue(left),
    b = viewBigIntValue(right);
  return a !== undefined && b !== undefined && compareBigIntValues(a, b) === 0;
}
export function scriptSameValue(left: unknown, right: unknown): boolean {
  if (sameValue(left, right)) return true;
  if (isNonBigIntPrimitive(left) || isNonBigIntPrimitive(right)) return false;
  if (typeof left === "object" && typeof right === "object") {
    const lo = viewObjectValue(left);
    if (lo !== undefined) {
      const ro = viewObjectValue(right);
      if (ro !== undefined) {
        return (
          ((lo.internalFlags | ro.internalFlags) & objectFlagContractView) !==
            0 &&
          unwrapContractView<ScriptPropertyKey, unknown>(lo) ===
            unwrapContractView<ScriptPropertyKey, unknown>(ro)
        );
      }
      return false;
    }
  }
  const a = viewBigIntValue(left),
    b = viewBigIntValue(right);
  return a !== undefined && b !== undefined && compareBigIntValues(a, b) === 0;
}

export function callObjectValue(
  value: unknown,
  receiver: unknown,
  arguments_: readonly unknown[],
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): { readonly error: "none" | "type"; readonly value: unknown } {
  const object = viewObjectValue(value, witness);
  if (object === undefined) {
    setPendingErrorMessage(describeRuntimeValue(value) + " is not a function");
    return { error: "type", value: undefined };
  }
  return callObject<ScriptPropertyKey, unknown>(
    object,
    receiver,
    arguments_,
    undefined,
  );
}

/** Positional call sites have evaluated every operand before dispatch. The
 * generic path handles foreign realms, proxies, bound functions and hosts. */
export function callRegisterObjectValue(
  realm: ErrorRealm,
  count: number,
  value: unknown,
  receiver: unknown,
  first: unknown,
  second: unknown,
): unknown {
  const object = viewObjectValue(value, realm.objectPrototype);
  if (object === undefined)
    throw createRuntimeError(
      realm,
      "type",
      describeRuntimeValue(value) + " is not a function",
    );
  const entry = object.internalRareSlots?.internalRegisterCall;
  const cold = entry?.cold;
  const invoke = cold?.invoke;
  const active = realm.agent.activeContext;
  if (entry !== undefined && cold !== undefined && invoke !== undefined) {
    if (
      (active !== undefined &&
        (entry.context === active ||
          (active.realm === entry.context.realm &&
            (cold.keepsCallerScript ||
              active.scriptOrModule === entry.context.scriptOrModule)))) ||
      object.internalRareSlots?.internalExecutionContext === undefined
    )
      return invoke(value, receiver, undefined, count, first, second);
    if (!cold.keepsCallerScript) {
      const agent = entry.context.realm.agent;
      const previous = agent.activeContext;
      const depth = agent.executionContextDepth;
      agent.executionContextDepth = depth + 1;
      agent.activeContext = entry.context;
      try {
        return invoke(value, receiver, undefined, count, first, second);
      } finally {
        agent.executionContextDepth = depth;
        agent.activeContext = previous;
      }
    }
  }
  const scriptInvoke = entry?.scriptInvoke;
  if (entry !== undefined && scriptInvoke !== undefined) {
    const callerAgent = realm.agent;
    const runScript = callerAgent.invokeScriptEntry;
    if (runScript !== undefined) {
      if (
        (active !== undefined &&
          (entry.context === active ||
            (active.realm === entry.context.realm &&
              active.scriptOrModule === entry.context.scriptOrModule))) ||
        object.internalRareSlots?.internalExecutionContext === undefined
      ) {
        if (count === 1) {
          const run1 = callerAgent.invokeScriptEntry1;
          if (run1 !== undefined)
            return run1(scriptInvoke, value, receiver, first);
        } else if (count === 2) {
          const run2 = callerAgent.invokeScriptEntry2;
          if (run2 !== undefined)
            return run2(scriptInvoke, value, receiver, first, second);
        }
        return runScript(scriptInvoke, value, receiver, count, first, second);
      }
      const agent = entry.context.realm.agent;
      const previous = agent.activeContext;
      const depth = agent.executionContextDepth;
      agent.executionContextDepth = depth + 1;
      agent.activeContext = entry.context;
      try {
        return runScript(scriptInvoke, value, receiver, count, first, second);
      } finally {
        agent.executionContextDepth = depth;
        agent.activeContext = previous;
      }
    }
  }
  const args: readonly unknown[] =
    count === 0 ? [] : count === 1 ? [first] : [first, second];
  const result = callObject<ScriptPropertyKey, unknown>(
    object,
    receiver,
    args,
    undefined,
  );
  if (result.error !== "none")
    throw createRuntimeError(
      realm,
      "type",
      describeRuntimeValue(value) + " is not a function",
    );
  return result.value;
}

/** Positional `new` sites (0–2 arguments) dispatch directly to a builtin
 * constructor's register construct entry without allocating an argument array,
 * receiver box, or `{ error, value }` result. */
export function constructRegisterObjectValue(
  realm: ErrorRealm,
  count: number,
  value: unknown,
  first: unknown,
  second: unknown,
): unknown {
  const object = viewObjectValue(value, realm.objectPrototype);
  const entry = object?.internalRareSlots?.internalRegisterCall;
  const constructInvoke = entry?.cold.constructInvoke;
  if (
    object !== undefined &&
    entry !== undefined &&
    constructInvoke !== undefined
  )
    return constructInvoke(value, value, count, first, second);
  const args: readonly unknown[] =
    count === 0 ? [] : count === 1 ? [first] : [first, second];
  const result = constructObjectCore<ScriptPropertyKey, unknown>(
    object,
    args,
    { value, object },
    undefined,
  );
  if (result.error !== "none")
    throw createRuntimeError(
      realm,
      "type",
      describeRuntimeValue(value) + " is not a constructor",
    );
  return result.value;
}

/** Same-Script calls to wide positional bodies keep all actual operands
 * outside the managed heap. Other callees receive exactly the supplied list. */
export function callWideRegisterObjectValue(
  realm: ErrorRealm,
  count: number,
  value: unknown,
  receiver: unknown,
  first: unknown,
  second: unknown,
  third: unknown,
  fourth: unknown,
  fifth: unknown,
  sixth: unknown,
): unknown {
  const object = viewObjectValue(value, realm.objectPrototype);
  if (object === undefined)
    throw createRuntimeError(
      realm,
      "type",
      describeRuntimeValue(value) + " is not a function",
    );
  const entry = object.internalRareSlots?.internalRegisterCall;
  const cold = entry?.cold;
  const invoke = cold?.invokeWide;
  const active = realm.agent.activeContext;
  if (entry !== undefined && cold !== undefined && invoke !== undefined) {
    if (
      entry.context === active ||
      (active !== undefined &&
        active.realm === entry.context.realm &&
        (cold.keepsCallerScript ||
          active.scriptOrModule === entry.context.scriptOrModule)) ||
      object.internalRareSlots?.internalExecutionContext === undefined
    ) {
      return invoke(
        value,
        receiver,
        undefined,
        count,
        first,
        second,
        third,
        fourth,
        fifth,
        sixth,
      );
    }
    if (!cold.keepsCallerScript) {
      const agent = entry.context.realm.agent;
      const previous = agent.activeContext;
      const depth = agent.executionContextDepth;
      agent.executionContextDepth = depth + 1;
      agent.activeContext = entry.context;
      try {
        return invoke(
          value,
          receiver,
          undefined,
          count,
          first,
          second,
          third,
          fourth,
          fifth,
          sixth,
        );
      } finally {
        agent.executionContextDepth = depth;
        agent.activeContext = previous;
      }
    }
  }
  const scriptInvoke = entry?.scriptInvoke;
  if (entry !== undefined && scriptInvoke !== undefined) {
    const runScript = realm.agent.invokeWideScriptEntry;
    if (runScript !== undefined) {
      if (
        entry.context === active ||
        (active !== undefined &&
          active.realm === entry.context.realm &&
          active.scriptOrModule === entry.context.scriptOrModule) ||
        object.internalRareSlots?.internalExecutionContext === undefined
      ) {
        return runScript(
          scriptInvoke,
          value,
          receiver,
          count,
          first,
          second,
          third,
          fourth,
          fifth,
          sixth,
        );
      }
      const agent = entry.context.realm.agent;
      const previous = agent.activeContext;
      const depth = agent.executionContextDepth;
      agent.executionContextDepth = depth + 1;
      agent.activeContext = entry.context;
      try {
        return runScript(
          scriptInvoke,
          value,
          receiver,
          count,
          first,
          second,
          third,
          fourth,
          fifth,
          sixth,
        );
      } finally {
        agent.executionContextDepth = depth;
        agent.activeContext = previous;
      }
    }
  }
  const args: readonly unknown[] =
    count === 3
      ? [first, second, third]
      : count === 4
        ? [first, second, third, fourth]
        : count === 5
          ? [first, second, third, fourth, fifth]
          : [first, second, third, fourth, fifth, sixth];
  const result = callObject<ScriptPropertyKey, unknown>(
    object,
    receiver,
    args,
    undefined,
  );
  if (result.error !== "none")
    throw createRuntimeError(
      realm,
      "type",
      describeRuntimeValue(value) + " is not a function",
    );
  return result.value;
}

/** Calls from typed source already carry a receiver and an evaluated list. */
export function callGeneralValue(
  value: unknown,
  receiver: unknown,
  arguments_: readonly unknown[],
): unknown {
  const object = viewTypeofObject(value);
  if (object === undefined)
    throw new TypeError("Called value is not a function");
  // Retained typed-mode helpers must stay stateless and must not touch
  // module-instance pending error slots.
  const result = callObjectCore<ScriptPropertyKey, unknown>(
    object,
    receiver,
    arguments_,
    undefined,
  );
  if (result.error !== "none")
    throw new TypeError("Called value is not a function");
  return result.value;
}

export function constructGeneralValue(
  value: unknown,
  arguments_: readonly unknown[],
): unknown {
  const object = viewTypeofObject(value);
  if (object === undefined)
    throw new TypeError("Called value is not a constructor");
  const result = constructObjectCore<ScriptPropertyKey, unknown>(
    object,
    arguments_,
    { value, object },
    undefined,
  );
  if (result.error !== "none")
    throw new TypeError("Called value is not a constructor");
  return result.value;
}

/** Box the lookup base, preserving the original receiver for accessors. */
export function getObjectValueProperty(
  value: unknown,
  key: ScriptPropertyKey,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): {
  readonly error: "none" | "type" | "unsupported";
  readonly value: unknown;
} {
  return getObjectValuePropertyWithReceiver(value, key, value, hooks, realm);
}

/** Lookup base and accessor receiver are distinct for super references. */
export function getObjectValuePropertyWithReceiver(
  base: unknown,
  key: ScriptPropertyKey,
  receiver: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): {
  readonly error: "none" | "type" | "unsupported";
  readonly value: unknown;
} {
  if (base === null || base === undefined)
    return { error: "type", value: undefined };
  return {
    error: "none",
    value: propertyValueOf(base, key, receiver, hooks, realm),
  };
}

/** [[Get]] on ToObject(base) for a non-nullish base. */
export function propertyValueOf(
  base: unknown,
  key: ScriptPropertyKey,
  receiver: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): unknown {
  // An object base is its own ToObject result: read it before the primitive
  // checks, which object bases would all fail.
  const object = viewObjectValue(base, realm.objectPrototype);
  if (object !== undefined)
    return getProperty<ScriptPropertyKey, unknown>(
      object,
      key,
      receiver,
      hooks,
    );
  const prototype = primitivePrototype(base, realm);
  if (prototype !== undefined) {
    // A wrapper's only own properties are a String's length and in-range
    // canonical indices, so reading through the prototype is [[Get]] on
    // ToObject(base) without allocating the wrapper.
    if (typeof base === "string" && typeof key === "string") {
      if (key === "length") return base.length;
      const index = scriptPropertyKeyOrder(key);
      if (index >= 0 && index < base.length)
        return base.slice(index, index + 1);
    }
    return getProperty<ScriptPropertyKey, unknown>(
      prototype,
      key,
      receiver,
      hooks,
    );
  }
  return getProperty<ScriptPropertyKey, unknown>(
    toObjectValue(base, realm, hooks),
    key,
    receiver,
    hooks,
  );
}

/** GetValue of a property reference without a result record: the base's
 * RequireObjectCoercible TypeError is thrown in the realm, as a lowered result
 * check would; the receiver is the original base value. */
export function readObjectValueProperty(
  base: unknown,
  key: ScriptPropertyKey,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): unknown {
  if (base === null || base === undefined)
    throw createRuntimeError(
      realm,
      "type",
      "Cannot read properties of " +
        (base === null ? "null" : "undefined") +
        " (reading '" +
        propertyKeyText(key) +
        "')",
    );
  return propertyValueOf(base, key, base, hooks, realm);
}

/** Fast dynamic property read for typed-to-realm accesses where `key` is a
 * numeric index or string, bypassing stringification on in-bounds packed array
 * reads and descriptor wrappers on own ordinary data properties. */
export function readDynamicObjectProperty(
  base: unknown,
  key: string | number,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): unknown {
  if (base === null || base === undefined)
    throw createRuntimeError(
      realm,
      "type",
      "Cannot read properties of " +
        (base === null ? "null" : "undefined") +
        " (reading '" +
        String(key) +
        "')",
    );
  if (typeof key === "number") {
    const object = viewObjectValue(base, realm.objectPrototype);
    const elements =
      object === undefined
        ? undefined
        : (object.internalArrayElements ??
          object.internalRareSlots?.internalColdSlots
            ?.internalContractedElements);
    if (
      elements !== undefined &&
      key >= 0 &&
      (key | 0) === key &&
      key < arrayElementCount<ScriptPropertyKey, unknown>(elements)
    )
      return readArrayElement<ScriptPropertyKey, unknown>(elements, key);
    return propertyValueOf(base, String(key), base, hooks, realm);
  }
  const object = viewObjectValue(base, realm.objectPrototype);
  if (object !== undefined) {
    const elements =
      object.internalArrayElements ??
      object.internalRareSlots?.internalColdSlots?.internalContractedElements;
    if (elements !== undefined && key === "length") return elements.length;
    if (
      object.internalRareSlots?.internalMethods === undefined &&
      elements === undefined &&
      object.internalRareSlots?.internalColdSlots?.internalDataAliases ===
        undefined
    ) {
      if ((object.internalFlags & objectFlagDictionary) === 0) {
        const shape = object.internalShape;
        if (shape !== undefined) {
          const pos = shapeKeyIndex<ScriptPropertyKey, unknown>(shape, key);
          if (pos >= 0 && ((shape.kinds[pos] ?? 0) & propertyAccessor) === 0) {
            const raw = storedValue<ScriptPropertyKey, unknown>(object, pos);
            return raw === undefined ? shape.undefinedValue : raw;
          }
        }
      } else {
        const desc = object.internalRareSlots?.properties?.get(key);
        if (desc !== undefined && !desc.accessor) return desc.value;
      }
    }
  }
  return propertyValueOf(base, key, base, hooks, realm);
}

export function readCachedObjectValueProperty(
  base: unknown,
  key: string,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
  cache: ScriptPropertyCache,
): unknown {
  const object = viewObjectValue(base, realm.objectPrototype);
  if (
    object === undefined &&
    typeof base === "string" &&
    cache.method &&
    key !== "length" &&
    scriptPropertyKeyOrder(key) < 0 &&
    lookupCachedStringPrimitiveProperty(realm.stringPrototype, key, cache)
  )
    return cache.foundValue;
  // A String's own properties are its length and indices, and Number and
  // Boolean wrappers have none, so other keys of those primitives are the
  // keys of their prototype, which the site caches like a receiver's own.
  const receiver =
    object !== undefined
      ? object
      : typeof base === "string" &&
          (key === "length" || scriptPropertyKeyOrder(key) >= 0)
        ? undefined
        : primitivePrototype(base, realm);
  if (receiver !== undefined) {
    const holder = lookupCachedScriptProperty(
      receiver,
      key,
      cache,
      false,
      realm.agent.propertyStubCache,
      propertySlotWord(realm.objectPrototype),
    );
    if (holder !== undefined) return cachedScriptPropertyValue(holder, cache);
  }
  return readObjectValueProperty(base, key, hooks, realm);
}

export function writeCachedObjectValueProperty(
  base: unknown,
  key: string,
  value: unknown,
  strict: boolean,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
  cache: ScriptPropertyCache,
): void {
  const object = viewObjectValue(base, realm.objectPrototype);
  if (
    object !== undefined &&
    storeCachedScriptProperty(
      object,
      key,
      value,
      cache,
      propertySlotWord(realm.objectPrototype),
    )
  )
    return;
  throwIfRuntimeError(
    realm,
    setObjectValueProperty(base, key, value, strict, hooks, realm),
  );
}

/** The realm prototype ToObject would give a String, Number or Boolean
 * primitive, or undefined for every other value. Number and Boolean wrappers
 * have no own properties. Symbol and BigInt reads stay on the boxing path so
 * object reads pay only these typeof checks. */
function primitivePrototype(
  value: unknown,
  realm: ErrorRealm,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  if (typeof value === "string") return realm.stringPrototype;
  if (typeof value === "number") return realm.numberPrototype;
  if (typeof value === "boolean") return realm.booleanPrototype;
  return undefined;
}

/** PutValue after RHS evaluation; failed writes throw only for strict references. */
export function setObjectValueProperty(
  base: unknown,
  key: ScriptPropertyKey,
  value: unknown,
  strict: boolean,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): "none" | "type" | "unsupported" {
  return setObjectValuePropertyWithReceiver(
    base,
    key,
    value,
    base,
    strict,
    hooks,
    realm,
  );
}

/** Data writes target the receiver, while inherited setter lookup starts at base. */
export function setObjectValuePropertyWithReceiver(
  base: unknown,
  key: ScriptPropertyKey,
  value: unknown,
  receiver: unknown,
  strict: boolean,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): "none" | "type" | "unsupported" {
  if (base === null || base === undefined) return "type";
  const receiverObject = viewObjectValue(receiver, realm.objectPrototype);
  const object = toObjectValue(base, realm, hooks);
  return setProperty<ScriptPropertyKey, unknown>(
    object,
    key,
    value,
    // A primitive receiver permits inherited setters but cannot receive data
    // properties on the temporary wrapper, even when that wrapper is extensible.
    { value: receiver, object: receiverObject },
    hooks,
  )
    ? "none"
    : strict
      ? "type"
      : "none";
}

/** OrdinaryCallBindThis uses the callee realm's global and wrapper prototypes. */
export function sloppyCallReceiver(
  value: unknown,
  globalThis: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): { readonly error: "none" | "unsupported"; readonly value: unknown } {
  if (value === null || value === undefined)
    return { error: "none", value: globalThis };
  return { error: "none", value: toObjectValue(value, realm, hooks) };
}

/** Delete never reads the property or invokes a getter. Primitive wrappers cannot
 * escape this operation, so their own-property checks need no allocation. */
export function deleteObjectValueProperty(
  base: unknown,
  key: ScriptPropertyKey,
  strict: boolean,
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
): {
  readonly error: "none" | "type" | "unsupported";
  readonly value: boolean;
} {
  if (base === null || base === undefined)
    return { error: "type", value: false };
  if (typeof base === "object" && viewSymbolValue(base) !== undefined)
    return { error: "none", value: true };
  let accepted = true;
  if (typeof base === "string") {
    if (typeof key !== "string") return { error: "none", value: true };
    const index = Number(key);
    accepted = !(
      key === "length" ||
      (index >= 0 &&
        index < base.length &&
        Math.floor(index) === index &&
        String(index) === key)
    );
  } else if (typeof base !== "number" && typeof base !== "boolean") {
    const object = viewObjectValue(base, witness);
    if (object === undefined) return { error: "unsupported", value: false };
    accepted = deleteProperty<ScriptPropertyKey, unknown>(object, key);
  }
  return { error: !accepted && strict ? "type" : "none", value: accepted };
}
