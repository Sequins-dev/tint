import {
  acceptsPropertyContract,
  attachPropertyContract,
  contractObservationEpoch,
  createCallableObject,
  createContractViewObject,
  createDataProperty,
  defineOwnProperty,
  deleteProperty,
  ensureColdSlots,
  ensureRareSlots,
  exoticSlots,
  getOwnProperty,
  getProperty,
  getPrototype,
  hasProperty,
  hasPrototype,
  objectPrototype,
  isExtensible,
  observeObjectForContractCache,
  ordinaryHasOwnProperty,
  ownKeys,
  preventExtensions,
  setProperty,
  setPrototype,
  shapeKeyIndex,
  storedValue,
  unwrapContractView,
  type ObjectCall,
  type ObjectConstruct,
  type ObjectHooks,
  type ObjectInternalMethods,
  type OrdinaryObject,
  type PropertyDefinitionResult,
  type PropertyWriteContract,
  type ProxyState,
  type Receiver,
  objectFlagArrayData,
  objectFlagContractObserved,
  objectFlagContractObservedChild,
  objectFlagContractView,
  objectFlagDictionary,
  propertyAccessor,
} from "./operations.ts";
import { arrayElementCount, readArrayElement } from "./array-elements.ts";
import { callObject, constructObject, isCallableObject } from "./call.ts";
import { syncScriptMapNumbers } from "./collection-data.ts";
import {
  getField,
  setField,
  valueField,
  type Descriptor,
  type DescriptorUpdate,
} from "../descriptors/index.ts";
import { createRuntimeError, type ErrorRealm } from "./errors.ts";
import {
  acceptsPrimitiveContract,
  callObjectValue,
  checkPrimitiveContract,
  checkPrimitiveRestArguments,
  isArrayValue,
  viewObjectValue,
} from "./values.ts";
import { viewBigIntValue } from "./bigints.ts";
import {
  scriptPropertyKeyOrder,
  viewSymbolValue,
  type ScriptPropertyKey,
} from "./symbols.ts";

export interface ContractField {
  readonly name: string;
  readonly value: number;
  readonly required: boolean;
  readonly readonly: boolean;
}
export interface IndexedObjectRule {
  readonly kind: "object";
  readonly stringIndex: number;
  readonly readonlyIndex: boolean;
  readonly fields: readonly ContractField[];
  readonly numberIndex?: number | undefined;
  readonly readonlyNumberIndex?: boolean | undefined;
  readonly callable?: boolean | undefined;
  readonly callResult?: number | undefined;
  readonly constructible?: boolean | undefined;
  readonly implicitIndex?: boolean | undefined;
}
export type PropertyValueRule =
  | IndexedObjectRule
  | {
      readonly kind: "class-field";
      readonly name: ScriptPropertyKey;
      readonly allowed: number;
      readonly valueRule?: number | undefined;
      readonly optional?: boolean | undefined;
      readonly readonly?: boolean | undefined;
    }
  | {
      readonly kind: "class-method";
      readonly name: ScriptPropertyKey;
      readonly call: ClassMethodContract;
    }
  | {
      readonly kind: "array-elements";
      readonly element: number;
      readonly readonly: boolean;
    }
  | {
      readonly kind: "tuple";
      readonly elements: readonly number[];
      readonly readonly: boolean;
    }
  | {
      readonly kind: "map";
      readonly key: number;
      readonly value: number;
      readonly readonly: boolean;
    }
  | {
      readonly kind: "set";
      readonly element: number;
      readonly readonly: boolean;
    }
  | {
      readonly kind: "instance";
      readonly target: () => unknown;
    }
  | {
      readonly kind: "builtin-instance";
      readonly name: string;
    }
  | { readonly kind: "union"; readonly members: readonly number[] }
  | { readonly kind: "literal"; readonly value: string | number | boolean }
  | {
      readonly kind: "function";
      readonly result?: number | undefined;
    }
  | {
      readonly kind:
        | "array"
        | "non-primitive"
        | "number"
        | "string"
        | "boolean"
        | "null"
        | "undefined"
        | "bigint"
        | "symbol"
        | "unknown"
        | "never";
    };
export interface ObjectShapeContract {
  readonly types: readonly PropertyValueRule[];
  readonly root: number;
  subSchemas?: ObjectShapeContract[] | undefined;
  canonicalId?: number | undefined;
  mutableVariant?: ObjectShapeContract | undefined;
  unionMask?: number | undefined;
  unionHasLiterals?: boolean | undefined;
  unionPrimitiveOnly?: boolean | undefined;
  unionObjectMember?: ObjectShapeContract | undefined;
  cachedRealm?: ErrorRealm | undefined;
  hasResultCheckedFields?: boolean | undefined;
  needsContractView?: boolean | undefined;
  assignableLastTargetId?: number | undefined;
  assignableLastResult?: boolean | undefined;
  cachedContract?:
    PropertyWriteContract<ScriptPropertyKey, unknown> | undefined;
  cachedInitContract?:
    PropertyWriteContract<ScriptPropertyKey, unknown> | undefined;
  classFieldPrevContract?:
    PropertyWriteContract<ScriptPropertyKey, unknown> | undefined;
  classFieldNextContract?:
    PropertyWriteContract<ScriptPropertyKey, unknown> | undefined;
  classFieldRealm?: ErrorRealm | undefined;
}
type ClassFieldRule = {
  readonly kind: "class-field";
  readonly name: ScriptPropertyKey;
  readonly allowed: number;
  readonly valueRule?: number | undefined;
  readonly optional?: boolean | undefined;
  readonly readonly?: boolean | undefined;
};
export interface ClassMethodContract {
  readonly parameters: readonly number[];
  readonly rest: number;
  readonly result: number;
}
type ObjectRecord = OrdinaryObject<ScriptPropertyKey, unknown>;
interface PendingList {
  readonly objects: ObjectRecord[];
  readonly schemas: ObjectShapeContract[];
  seen: Map<ObjectRecord, number[]> | undefined;
  ignoreReadonly: boolean;
  useObservedCache: boolean;
  uncacheable: boolean;
  rootReferencedAsChild: boolean;
  readonly observedProtos: ObjectRecord[];
  readonly workValues: unknown[];
  readonly workParents: ObjectShapeContract[];
  readonly workIndices: number[];
}
const scratchPending: PendingList = {
  objects: [],
  schemas: [],
  seen: undefined,
  ignoreReadonly: false,
  useObservedCache: false,
  uncacheable: false,
  rootReferencedAsChild: false,
  observedProtos: [],
  workValues: [],
  workParents: [],
  workIndices: [],
};
let scratchInUse = false;
let deferredClassFieldActive = false;
let deferredClassFieldKey: ScriptPropertyKey | undefined = undefined;

interface UnionDiscriminant {
  readonly fieldName: string;
  readonly byLiteral: Map<string | number | boolean, number[]>;
  readonly fallback: number[];
}
let unionDiscriminants:
  Map<ObjectShapeContract, UnionDiscriminant> | undefined = undefined;
const emptyDiscriminant: UnionDiscriminant = {
  fieldName: "",
  byLiteral: new Map<string | number | boolean, number[]>(),
  fallback: [],
};
let mutableSchemas: Map<ObjectShapeContract, ObjectShapeContract> | undefined =
  undefined;

/** Define an uninitialized derived class field's `undefined` placeholder over
 * an inherited class-field contract; the constructor body will assign the
 * value and `verifyClassFieldContracts` re-validates it after construction. */
export function defineDeferredClassFieldPlaceholder(
  object: ObjectRecord,
  name: ScriptPropertyKey,
  hooks: ObjectHooks<unknown>,
): boolean {
  const prevActive = deferredClassFieldActive;
  const prevKey = deferredClassFieldKey;
  deferredClassFieldActive = true;
  deferredClassFieldKey = name;
  try {
    return createDataProperty<ScriptPropertyKey, unknown>(
      object,
      name,
      hooks.undefinedValue,
      hooks,
    );
  } finally {
    deferredClassFieldActive = prevActive;
    deferredClassFieldKey = prevKey;
  }
}

export function verifyClassFieldContracts(
  object: ObjectRecord,
  name: ScriptPropertyKey,
  realm: ErrorRealm,
): void {
  const rare = object.internalRareSlots;
  const contract =
    rare === undefined
      ? undefined
      : rare.internalColdSlots?.internalPropertyContract;
  if (contract === undefined) return;
  const desc = getOwnProperty<ScriptPropertyKey, unknown>(object, name);
  if (desc === undefined) return;
  const pending = acquirePending();
  try {
    const schemas = contract.schemas;
    for (let i = 0; i < schemas.length; i++) {
      const schema = schemas[i];
      if (schema === undefined) continue;
      const rule = schema.types[schema.root];
      if (rule?.kind !== "class-field" || rule.name !== name) continue;
      if (!validateDescriptor(name, desc, schema, pending, realm, true))
        rejectDescriptorWrite(realm, name, desc, schema);
    }
    if (pending.objects.length > 0) commit(pending, realm);
  } finally {
    releasePending(pending);
  }
}

function acquirePending(
  ignoreReadonly: boolean = false,
  useObservedCache: boolean = false,
): PendingList {
  if (!scratchInUse) {
    scratchInUse = true;
    scratchPending.objects.length = 0;
    scratchPending.schemas.length = 0;
    const seen = scratchPending.seen;
    if (seen !== undefined) seen.clear();
    scratchPending.ignoreReadonly = ignoreReadonly;
    scratchPending.useObservedCache = useObservedCache;
    scratchPending.uncacheable = false;
    scratchPending.rootReferencedAsChild = false;
    scratchPending.observedProtos.length = 0;
    scratchPending.workValues.length = 0;
    scratchPending.workParents.length = 0;
    scratchPending.workIndices.length = 0;
    return scratchPending;
  }
  return {
    objects: [],
    schemas: [],
    seen: undefined,
    ignoreReadonly,
    useObservedCache,
    uncacheable: false,
    rootReferencedAsChild: false,
    observedProtos: [],
    workValues: [],
    workParents: [],
    workIndices: [],
  };
}

function releasePending(list: PendingList): void {
  if (list === scratchPending) {
    scratchPending.objects.length = 0;
    scratchPending.schemas.length = 0;
    const seen = scratchPending.seen;
    if (seen !== undefined) seen.clear();
    scratchPending.observedProtos.length = 0;
    scratchPending.workValues.length = 0;
    scratchPending.workParents.length = 0;
    scratchPending.workIndices.length = 0;
    scratchInUse = false;
  }
}

function isPending(
  pending: PendingList,
  object: ObjectRecord,
  schema: ObjectShapeContract,
): boolean {
  const seen = pending.seen;
  if (seen !== undefined) {
    const ids = seen.get(object);
    if (ids === undefined) return false;
    const id = ensureSchemaId(schema);
    for (let i = 0; i < ids.length; i++) {
      if (ids[i] === id) {
        if (pending.objects[0] === object) pending.rootReferencedAsChild = true;
        return true;
      }
    }
    return false;
  }
  const pendingObjects = pending.objects,
    pendingSchemas = pending.schemas;
  for (let i = 0; i < pendingObjects.length; i++) {
    if (pendingObjects[i] === object) {
      const seenSchema = pendingSchemas[i];
      if (seenSchema !== undefined && sameSchema(seenSchema, schema)) {
        if (i === 0) pending.rootReferencedAsChild = true;
        return true;
      }
    }
  }
  return false;
}

function recordPending(
  pending: PendingList,
  object: ObjectRecord,
  schema: ObjectShapeContract,
): void {
  pending.objects.push(object);
  pending.schemas.push(schema);
  let seen = pending.seen;
  if (seen === undefined) {
    if (pending.objects.length <= 16) return;
    seen = new Map<ObjectRecord, number[]>();
    pending.seen = seen;
    for (let i = 0; i < pending.objects.length; i++) {
      const obj = pending.objects[i];
      const sch = pending.schemas[i];
      if (obj === undefined || sch === undefined) continue;
      const id = ensureSchemaId(sch);
      let list = seen.get(obj);
      if (list === undefined) {
        list = [id];
        seen.set(obj, list);
      } else {
        list.push(id);
      }
    }
    return;
  }
  const id = ensureSchemaId(schema);
  let list = seen.get(object);
  if (list === undefined) {
    list = [id];
    seen.set(object, list);
  } else {
    list.push(id);
  }
}

function rollbackPending(pending: PendingList, before: number): void {
  const objects = pending.objects;
  if (objects.length <= before) return;
  const seen = pending.seen;
  if (seen !== undefined) {
    for (let i = objects.length - 1; i >= before; i--) {
      const obj = objects[i];
      if (obj === undefined) continue;
      const list = seen.get(obj);
      if (list !== undefined) {
        list.pop();
        if (list.length === 0) seen.delete(obj);
      }
    }
  }
  objects.length = before;
  pending.schemas.length = before;
}

function mutableSchema(schema: ObjectShapeContract): ObjectShapeContract {
  const inlineCached = schema.mutableVariant;
  if (inlineCached !== undefined) return inlineCached;
  const existingMap = mutableSchemas;
  if (existingMap !== undefined) {
    const cached = existingMap.get(schema);
    if (cached !== undefined) {
      schema.mutableVariant = cached;
      return cached;
    }
  }
  let hasReadonly = false;
  for (let i = 0; i < schema.types.length && !hasReadonly; i++) {
    const rule = schema.types[i];
    if (rule === undefined) continue;
    if (rule.kind === "object") {
      if (rule.readonlyIndex || rule.readonlyNumberIndex === true) {
        hasReadonly = true;
        break;
      }
      for (let j = 0; j < rule.fields.length; j++) {
        if (rule.fields[j]?.readonly === true) {
          hasReadonly = true;
          break;
        }
      }
    } else if (
      rule.kind === "array-elements" ||
      rule.kind === "tuple" ||
      rule.kind === "map" ||
      rule.kind === "set"
    ) {
      if (rule.readonly) hasReadonly = true;
    }
  }
  let result: ObjectShapeContract = schema;
  if (hasReadonly) {
    const stripped: PropertyValueRule[] = [];
    for (let i = 0; i < schema.types.length; i++) {
      const rule = schema.types[i];
      if (rule === undefined) throw "PROPERTY_CONTRACT_VALUE_INVARIANT";
      if (rule.kind === "object") {
        const fields: ContractField[] = [];
        for (let j = 0; j < rule.fields.length; j++) {
          const f = rule.fields[j];
          if (f === undefined) throw "PROPERTY_CONTRACT_FIELD_INVARIANT";
          fields.push(
            f.readonly
              ? {
                  name: f.name,
                  value: f.value,
                  required: f.required,
                  readonly: false,
                }
              : f,
          );
        }
        stripped.push({
          kind: "object",
          stringIndex: rule.stringIndex,
          readonlyIndex: false,
          fields,
          ...(rule.numberIndex === undefined
            ? {}
            : { numberIndex: rule.numberIndex, readonlyNumberIndex: false }),
          ...(rule.callable === undefined ? {} : { callable: rule.callable }),
          ...(rule.callResult === undefined
            ? {}
            : { callResult: rule.callResult }),
          ...(rule.constructible === undefined
            ? {}
            : { constructible: rule.constructible }),
          ...(rule.implicitIndex === undefined
            ? {}
            : { implicitIndex: rule.implicitIndex }),
        });
      } else if (rule.kind === "array-elements" && rule.readonly) {
        stripped.push({
          kind: "array-elements",
          element: rule.element,
          readonly: false,
        });
      } else if (rule.kind === "tuple" && rule.readonly) {
        stripped.push({
          kind: "tuple",
          elements: rule.elements,
          readonly: false,
        });
      } else if (rule.kind === "map" && rule.readonly) {
        stripped.push({
          kind: "map",
          key: rule.key,
          value: rule.value,
          readonly: false,
        });
      } else if (rule.kind === "set" && rule.readonly) {
        stripped.push({
          kind: "set",
          element: rule.element,
          readonly: false,
        });
      } else {
        stripped.push(rule);
      }
    }
    result = { types: stripped, root: schema.root };
  }
  schema.mutableVariant = result;
  result.mutableVariant = result;
  let map = mutableSchemas;
  if (map === undefined) {
    map = new Map<ObjectShapeContract, ObjectShapeContract>();
    mutableSchemas = map;
  }
  map.set(schema, result);
  return result;
}

function flattenUnionMembers(
  types: readonly PropertyValueRule[],
  members: readonly number[],
): readonly number[] {
  let hasNested = false;
  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    if (m !== undefined && types[m]?.kind === "union") {
      hasNested = true;
      break;
    }
  }
  if (!hasNested) return members;
  const out: number[] = [];
  const visited = new Set<number>();
  function visit(list: readonly number[]): void {
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (m === undefined || visited.has(m)) continue;
      visited.add(m);
      const r = types[m];
      if (r?.kind === "union") visit(r.members);
      else out.push(m);
    }
  }
  visit(members);
  return out;
}

function unionDiscriminantFor(
  parent: ObjectShapeContract,
  unionIndex: number,
  members: readonly number[],
): UnionDiscriminant {
  const unionSchema = subSchema(parent, unionIndex);
  const existingMap = unionDiscriminants;
  if (existingMap !== undefined) {
    const cached = existingMap.get(unionSchema);
    if (cached !== undefined) return cached;
  }
  const flatMembers = flattenUnionMembers(parent.types, members);
  let bestField = "";
  let bestCount = 0;
  if (flatMembers.length >= 2) {
    const counts = new Map<string, number>();
    for (let i = 0; i < flatMembers.length; i++) {
      const m = flatMembers[i];
      if (m === undefined) continue;
      const rule = parent.types[m];
      if (rule?.kind !== "object") continue;
      for (let j = 0; j < rule.fields.length; j++) {
        const f = rule.fields[j];
        if (f === undefined || !f.required) continue;
        const valRule = parent.types[f.value];
        if (valRule?.kind !== "literal") continue;
        const next = (counts.get(f.name) ?? 0) + 1;
        counts.set(f.name, next);
        if (next > bestCount) {
          bestCount = next;
          bestField = f.name;
        }
      }
    }
  }
  let result: UnionDiscriminant = emptyDiscriminant;
  if (bestCount >= 2 && bestField !== "") {
    const byLiteral = new Map<string | number | boolean, number[]>();
    const fallback: number[] = [];
    for (let i = 0; i < flatMembers.length; i++) {
      const m = flatMembers[i];
      if (m === undefined) continue;
      const rule = parent.types[m];
      let matched = false;
      if (rule?.kind === "object") {
        for (let j = 0; j < rule.fields.length; j++) {
          const f = rule.fields[j];
          if (f !== undefined && f.required && f.name === bestField) {
            const valRule = parent.types[f.value];
            if (valRule?.kind === "literal") {
              let bucket = byLiteral.get(valRule.value);
              if (bucket === undefined) {
                bucket = [m];
                byLiteral.set(valRule.value, bucket);
              } else {
                bucket.push(m);
              }
              matched = true;
            }
            break;
          }
        }
      }
      if (!matched) fallback.push(m);
    }
    result = { fieldName: bestField, byLiteral, fallback };
  }
  let dmap = unionDiscriminants;
  if (dmap === undefined) {
    dmap = new Map<ObjectShapeContract, UnionDiscriminant>();
    unionDiscriminants = dmap;
  }
  dmap.set(unionSchema, result);
  return result;
}

const discriminantMissing: unknown = {};
const discriminantAccessor: unknown = {};

function unwrapProxyTarget(object: ObjectRecord): ObjectRecord | undefined {
  let cursor: ObjectRecord | undefined = object;
  while (cursor !== undefined) {
    if ((cursor.internalFlags & objectFlagContractView) !== 0) {
      cursor = unwrapContractView<ScriptPropertyKey, unknown>(cursor);
      continue;
    }
    if (cursor.internalRareSlots?.internalMethods === undefined) return cursor;
    const proxy: ProxyState<ScriptPropertyKey, unknown> | undefined =
      exoticSlots(cursor).internalProxyData;
    if (proxy === undefined) return cursor;
    if (proxy.handler === undefined || proxy.target === undefined)
      return undefined;
    cursor = proxy.target;
  }
  return undefined;
}

function builtinInstancePrototype(
  realm: ErrorRealm,
  name: string,
): ObjectRecord | undefined {
  switch (name) {
    case "Uint8Array":
      return realm.typedArrayPrototypes.get("Uint8");
    case "Int8Array":
      return realm.typedArrayPrototypes.get("Int8");
    case "Uint8ClampedArray":
      return realm.typedArrayPrototypes.get("Uint8Clamped");
    case "Int16Array":
      return realm.typedArrayPrototypes.get("Int16");
    case "Uint16Array":
      return realm.typedArrayPrototypes.get("Uint16");
    case "Int32Array":
      return realm.typedArrayPrototypes.get("Int32");
    case "Uint32Array":
      return realm.typedArrayPrototypes.get("Uint32");
    case "Float16Array":
      return realm.typedArrayPrototypes.get("Float16");
    case "Float32Array":
      return realm.typedArrayPrototypes.get("Float32");
    case "Float64Array":
      return realm.typedArrayPrototypes.get("Float64");
    case "BigInt64Array":
      return realm.typedArrayPrototypes.get("BigInt64");
    case "BigUint64Array":
      return realm.typedArrayPrototypes.get("BigUint64");
    case "ArrayBuffer":
      return realm.arrayBufferPrototype;
    case "SharedArrayBuffer":
      return realm.sharedArrayBufferPrototype;
    case "DataView":
      return realm.dataViewPrototype;
    case "Date":
      return realm.datePrototype;
    case "RegExp":
      return realm.regexpPrototype;
    case "Promise":
      return realm.promisePrototype;
    case "WeakMap":
      return realm.weakMapPrototype;
    case "WeakSet":
      return realm.weakSetPrototype;
    case "WeakRef":
      return realm.weakRefPrototype;
    case "FinalizationRegistry":
      return realm.finalizationRegistryPrototype;
    case "Error":
      return realm.prototypes.get("error");
    case "TypeError":
      return realm.prototypes.get("type");
    case "RangeError":
      return realm.prototypes.get("range");
    case "ReferenceError":
      return realm.prototypes.get("reference");
    case "SyntaxError":
      return realm.prototypes.get("syntax");
    case "URIError":
      return realm.prototypes.get("uri");
    case "EvalError":
      return realm.prototypes.get("eval");
    case "AggregateError":
      return realm.prototypes.get("aggregate");
    default:
      return undefined;
  }
}

function matchesBuiltinInstance(
  object: ObjectRecord,
  name: string,
  realm: ErrorRealm,
): boolean {
  const target = unwrapProxyTarget(object);
  if (target === undefined) return false;
  const expected = builtinInstancePrototype(realm, name);
  if (expected === undefined) return false;
  return (
    objectPrototype<ScriptPropertyKey, unknown>(target) === expected ||
    hasPrototype<ScriptPropertyKey, unknown>(target, expected)
  );
}

function matchesInstanceTarget(
  object: ObjectRecord,
  getTarget: () => unknown,
  realm: ErrorRealm,
): boolean {
  const target = unwrapProxyTarget(object);
  if (target === undefined) return false;
  const ctor = viewObjectValue(getTarget(), realm.objectPrototype);
  if (ctor === undefined) return false;
  const protoDesc = getOwnProperty<ScriptPropertyKey, unknown>(
    ctor,
    "prototype",
  );
  const expected =
    protoDesc === undefined || protoDesc.accessor
      ? undefined
      : viewObjectValue(protoDesc.value, realm.objectPrototype);
  return (
    expected !== undefined &&
    (objectPrototype<ScriptPropertyKey, unknown>(target) === expected ||
      hasPrototype<ScriptPropertyKey, unknown>(target, expected))
  );
}

function isObservedValid(
  object: ObjectRecord,
  schema: ObjectShapeContract,
  requireChildFlag: boolean,
): boolean {
  const flags = object.internalFlags;
  if ((flags & objectFlagContractObserved) === 0) return false;
  if (requireChildFlag && (flags & objectFlagContractObservedChild) === 0)
    return false;
  const cold = object.internalRareSlots?.internalColdSlots;
  if (
    cold === undefined ||
    cold.internalValidatedEpoch !== contractObservationEpoch.value
  )
    return false;
  const sid = schema.canonicalId ?? ensureSchemaId(schema);
  return (
    cold.internalValidatedSchema0 === sid ||
    cold.internalValidatedSchema1 === sid
  );
}

function commitObserved(pending: PendingList): void {
  if (pending.uncacheable) return;
  const epoch = contractObservationEpoch.value;
  const protos = pending.observedProtos;
  for (let i = 0; i < protos.length; i++) {
    const proto = protos[i];
    if (proto !== undefined) observeObjectForContractCache(proto, true);
  }
  const objects = pending.objects;
  const schemas = pending.schemas;
  const rootAsChild = pending.rootReferencedAsChild;
  for (let i = 0; i < objects.length; i++) {
    const obj = objects[i];
    const sch = schemas[i];
    if (obj === undefined || sch === undefined) continue;
    observeObjectForContractCache(obj, i > 0 || rootAsChild);
    const cold = ensureColdSlots<ScriptPropertyKey, unknown>(obj);
    const sid = ensureSchemaId(sch);
    if (cold.internalValidatedEpoch !== epoch) {
      cold.internalValidatedEpoch = epoch;
      cold.internalValidatedSchema0 = sid;
      cold.internalValidatedSchema1 = 0;
    } else if (
      cold.internalValidatedSchema0 !== sid &&
      cold.internalValidatedSchema1 !== sid
    ) {
      if (cold.internalValidatedSchema1 === 0)
        cold.internalValidatedSchema1 = sid;
      else {
        cold.internalValidatedSchema0 = cold.internalValidatedSchema1;
        cold.internalValidatedSchema1 = sid;
      }
    }
  }
}

function readOwnDiscriminant(object: ObjectRecord, fieldName: string): unknown {
  const target = unwrapProxyTarget(object);
  if (target === undefined) return discriminantAccessor;
  if (
    target.internalRareSlots?.internalMethods === undefined &&
    (target.internalFlags & objectFlagDictionary) === 0
  ) {
    const shape = target.internalShape;
    if (shape === undefined) return discriminantMissing;
    const pos = shapeKeyIndex<ScriptPropertyKey, unknown>(shape, fieldName);
    if (pos < 0) return discriminantMissing;
    if (((shape.kinds[pos] ?? 0) & propertyAccessor) !== 0)
      return discriminantAccessor;
    const raw = storedValue<ScriptPropertyKey, unknown>(target, pos);
    return raw === undefined ? shape.undefinedValue : raw;
  }
  const desc = getOwnProperty<ScriptPropertyKey, unknown>(target, fieldName);
  if (desc === undefined) return discriminantMissing;
  if (desc.accessor) return discriminantAccessor;
  return desc.value;
}

function lookupPropertyOnPrototype(
  object: ObjectRecord,
  name: string,
  pending?: PendingList,
): Descriptor<unknown> | undefined {
  let cursor = objectPrototype<ScriptPropertyKey, unknown>(object);
  while (cursor !== undefined) {
    const desc = getOwnProperty<ScriptPropertyKey, unknown>(cursor, name);
    if (desc !== undefined) {
      if (pending !== undefined && pending.useObservedCache)
        pending.observedProtos.push(cursor);
      return desc;
    }
    cursor = objectPrototype<ScriptPropertyKey, unknown>(cursor);
  }
  return undefined;
}

function subSchema(
  schema: ObjectShapeContract,
  index: number,
): ObjectShapeContract {
  let table = schema.subSchemas;
  if (table === undefined) {
    table = [];
    for (let i = 0; i < schema.types.length; i++) {
      table.push(
        i === schema.root
          ? schema
          : { types: schema.types, root: i, subSchemas: table },
      );
    }
    schema.subSchemas = table;
  }
  const existing = table[index];
  if (existing === undefined) throw "PROPERTY_CONTRACT_SUBSCHEMA_INVARIANT";
  return existing;
}

function describeContractKey(key: ScriptPropertyKey): string {
  return typeof key === "string" ? key : "Symbol(...)";
}
function describeContractValueType(value: unknown): string {
  return value === null ? "null" : typeof value;
}
function describeLiteralValue(value: string | number | boolean): string {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}
function describeContractRule(
  schema: ObjectShapeContract,
  index: number,
  depth: number = 0,
): string {
  const rule = schema.types[index];
  if (rule === undefined) return "unknown";
  if (rule.kind === "literal") return describeLiteralValue(rule.value);
  if (rule.kind === "builtin-instance") return rule.name;
  if (rule.kind === "instance") return "instance";
  if (rule.kind === "array-elements") {
    if (depth >= 2) return "array";
    return describeContractRule(schema, rule.element, depth + 1) + "[]";
  }
  if (rule.kind === "tuple") return "tuple";
  if (rule.kind === "map") return "Map";
  if (rule.kind === "set") return "Set";
  if (rule.kind === "union") {
    if (depth >= 2) return "union";
    let text = "";
    const limit = rule.members.length < 4 ? rule.members.length : 4;
    for (let i = 0; i < limit; i++) {
      const member = rule.members[i];
      if (member === undefined) continue;
      if (text !== "") text += " | ";
      text += describeContractRule(schema, member, depth + 1);
    }
    if (rule.members.length > limit) text += " | ...";
    return text === "" ? "never" : text;
  }
  if (rule.kind === "class-field") {
    if (rule.valueRule !== undefined)
      return describeContractRule(schema, rule.valueRule, depth + 1);
    return "contracted field";
  }
  if (rule.kind === "class-method") return "method";
  return rule.kind;
}
function reject(realm: ErrorRealm, message?: string): never {
  const context = realm.agent.activeContext;
  throw createRuntimeError(
    context === undefined ? realm : context.realm,
    "type",
    message,
  );
}
function rejectFieldWrite(
  realm: ErrorRealm,
  key: ScriptPropertyKey,
  value: unknown,
  expected: string,
): never {
  return reject(
    realm,
    "Cannot assign " +
      describeContractValueType(value) +
      " to '" +
      describeContractKey(key) +
      "' (" +
      expected +
      ") of contracted object",
  );
}
function rejectReadonlyProperty(
  realm: ErrorRealm,
  key: ScriptPropertyKey,
): never {
  return reject(
    realm,
    "Cannot assign to readonly property '" +
      describeContractKey(key) +
      "' of contracted object",
  );
}
function rejectArrayElement(
  realm: ErrorRealm,
  value: unknown,
  schema: ObjectShapeContract,
  elemIndex: number,
): never {
  return reject(
    realm,
    "Cannot assign " +
      describeContractValueType(value) +
      " to element (" +
      describeContractRule(schema, elemIndex) +
      ") of contracted array",
  );
}
function rejectDescriptorWrite(
  realm: ErrorRealm,
  key: ScriptPropertyKey,
  descriptor: Descriptor<unknown>,
  schema: ObjectShapeContract,
): never {
  const rule = schema.types[schema.root];
  if (rule?.kind === "object" && typeof key === "string") {
    const field = fieldFor(rule, key);
    if (rule.readonlyIndex || field?.readonly === true)
      return rejectReadonlyProperty(realm, key);
    if (field !== undefined)
      return rejectFieldWrite(
        realm,
        key,
        descriptor.accessor ? undefined : descriptor.value,
        describeContractRule(schema, field.value),
      );
    if (rule.stringIndex >= 0)
      return rejectFieldWrite(
        realm,
        key,
        descriptor.accessor ? undefined : descriptor.value,
        describeContractRule(schema, rule.stringIndex),
      );
  }
  if (rule?.kind === "class-field") {
    if (rule.readonly === true) return rejectReadonlyProperty(realm, key);
    return rejectFieldWrite(
      realm,
      key,
      descriptor.accessor ? undefined : descriptor.value,
      describeContractRule(schema, schema.root),
    );
  }
  if (rule?.kind === "array-elements") {
    if (rule.readonly) return rejectReadonlyProperty(realm, key);
    return rejectArrayElement(
      realm,
      descriptor.accessor ? undefined : descriptor.value,
      schema,
      rule.element,
    );
  }
  if (rule?.kind === "tuple") {
    if (rule.readonly) return rejectReadonlyProperty(realm, key);
    return rejectFieldWrite(
      realm,
      key,
      descriptor.accessor ? undefined : descriptor.value,
      "tuple element",
    );
  }
  return rejectFieldWrite(
    realm,
    key,
    descriptor.accessor ? undefined : descriptor.value,
    describeContractRule(schema, schema.root),
  );
}
function rejectValueContract(
  realm: ErrorRealm,
  value: unknown,
  schema: ObjectShapeContract,
): never {
  return reject(
    realm,
    "Value of type " +
      describeContractValueType(value) +
      " does not satisfy contract (" +
      describeContractRule(schema, schema.root) +
      ")",
  );
}
function fieldFor(
  rule: IndexedObjectRule,
  key: string,
): ContractField | undefined {
  for (const field of rule.fields) {
    if (field === undefined) throw "PROPERTY_CONTRACT_FIELD_INVARIANT";
    if (field.name === key) return field;
  }
  return undefined;
}
let schemaIds: Map<string, number> | undefined = undefined;
let declaredAssignabilityCache: Map<string, number> | undefined = undefined;
let nextSchemaId = 1;

function sortStrings(items: string[]): void {
  for (let i = 1; i < items.length; i++) {
    const current = items[i];
    if (current === undefined) continue;
    let j = i - 1;
    while (j >= 0) {
      const prev = items[j];
      if (prev === undefined || prev <= current) break;
      items[j + 1] = prev;
      j--;
    }
    items[j + 1] = current;
  }
}

function canonicalSchemaKey(
  types: readonly PropertyValueRule[],
  root: number,
): string | undefined {
  const visited: number[] = [];
  for (let i = 0; i < types.length; i++) visited.push(-1);
  let nextVisit = 0;
  let uncanonical = false;
  function encode(index: number): string {
    if (index < 0) return "-";
    const seen = visited[index];
    if (seen !== undefined && seen >= 0) return "@" + String(seen);
    const rule = types[index];
    if (rule === undefined) throw "PROPERTY_CONTRACT_VALUE_INVARIANT";
    if (
      rule.kind === "class-field" ||
      rule.kind === "class-method" ||
      rule.kind === "instance"
    ) {
      uncanonical = true;
      return "";
    }
    const visit = nextVisit++;
    visited[index] = visit;
    switch (rule.kind) {
      case "object": {
        const numIdx = rule.numberIndex;
        const callRes = rule.callResult;
        let out =
          "O(" +
          encode(rule.stringIndex) +
          "," +
          (rule.readonlyIndex ? "1" : "0") +
          "," +
          (numIdx !== undefined ? encode(numIdx) : "-") +
          "," +
          (rule.readonlyNumberIndex === true ? "1" : "0") +
          "," +
          (rule.callable === true ? "1" : "0") +
          "," +
          (callRes !== undefined ? encode(callRes) : "-") +
          "," +
          (rule.constructible === true ? "1" : "0") +
          "," +
          (rule.implicitIndex === true ? "1" : "0") +
          ",";
        const fields = rule.fields;
        if (fields.length > 0) {
          const encodedFields: string[] = [];
          for (let i = 0; i < fields.length; i++) {
            const f = fields[i];
            if (f === undefined) throw "PROPERTY_CONTRACT_FIELD_INVARIANT";
            encodedFields.push(
              String(f.name.length) +
                ":" +
                f.name +
                ":" +
                (f.required ? "1" : "0") +
                (f.readonly ? "1" : "0") +
                ":" +
                encode(f.value),
            );
          }
          if (encodedFields.length > 1) sortStrings(encodedFields);
          out += encodedFields.join(";");
        }
        return out + ")";
      }
      case "function": {
        const fnRes = rule.result;
        return "F(" + (fnRes !== undefined ? encode(fnRes) : "-") + ")";
      }
      case "array-elements":
        return (
          "A(" + (rule.readonly ? "1" : "0") + "," + encode(rule.element) + ")"
        );
      case "tuple": {
        const elems: string[] = [];
        for (let i = 0; i < rule.elements.length; i++) {
          const e = rule.elements[i];
          if (e === undefined) throw "PROPERTY_CONTRACT_MEMBER_INVARIANT";
          elems.push(encode(e));
        }
        return "T(" + (rule.readonly ? "1" : "0") + "," + elems.join(",") + ")";
      }
      case "map":
        return (
          "M(" +
          (rule.readonly ? "1" : "0") +
          "," +
          encode(rule.key) +
          "," +
          encode(rule.value) +
          ")"
        );
      case "set":
        return (
          "S(" + (rule.readonly ? "1" : "0") + "," + encode(rule.element) + ")"
        );
      case "union": {
        const members: string[] = [];
        for (let i = 0; i < rule.members.length; i++) {
          const m = rule.members[i];
          if (m === undefined) throw "PROPERTY_CONTRACT_MEMBER_INVARIANT";
          members.push(encode(m));
        }
        if (members.length > 1) sortStrings(members);
        return "U(" + members.join(",") + ")";
      }
      case "literal": {
        const v = rule.value;
        return typeof v === "string"
          ? "L(s:" + v + ")"
          : typeof v === "number"
            ? "L(n:" + String(v) + ")"
            : v
              ? "L(b:1)"
              : "L(b:0)";
      }
      case "builtin-instance":
        return "BI(" + rule.name + ")";
      default:
        return "P(" + rule.kind + ")";
    }
  }
  const key = encode(root);
  return uncanonical ? undefined : key;
}

function ensureSchemaId(schema: ObjectShapeContract): number {
  const existing = schema.canonicalId;
  if (existing !== undefined) return existing;
  const key = canonicalSchemaKey(schema.types, schema.root);
  if (key === undefined) {
    const unique = nextSchemaId++;
    schema.canonicalId = unique;
    return unique;
  }
  let table = schemaIds;
  if (table === undefined) {
    table = new Map<string, number>();
    schemaIds = table;
  }
  const known = table.get(key);
  if (known !== undefined) {
    schema.canonicalId = known;
    return known;
  }
  const created = nextSchemaId++;
  table.set(key, created);
  schema.canonicalId = created;
  return created;
}

function sameSchema(
  left: ObjectShapeContract,
  right: ObjectShapeContract,
): boolean {
  if (left === right) return true;
  if (left.types === right.types && left.root === right.root) return true;
  return ensureSchemaId(left) === ensureSchemaId(right);
}
function attached(
  object: ObjectRecord,
  schema: ObjectShapeContract,
  ignoreReadonly: boolean = false,
): boolean {
  const rare = object.internalRareSlots;
  const contract =
    rare === undefined
      ? undefined
      : rare.internalColdSlots?.internalPropertyContract;
  if (contract === undefined) return false;
  const schemas = contract.schemas;
  let targetId = schema.canonicalId;
  for (let i = 0; i < schemas.length; i++) {
    const existing = schemas[i];
    if (existing === undefined) continue;
    if (existing === schema) return true;
    if (ignoreReadonly && existing.mutableVariant === schema) return true;
    if (existing.types === schema.types && existing.root === schema.root)
      return true;
    if (targetId === undefined) targetId = ensureSchemaId(schema);
    if ((existing.canonicalId ?? ensureSchemaId(existing)) === targetId)
      return true;
    if (ignoreReadonly) {
      const existingMut = existing.mutableVariant ?? mutableSchema(existing);
      if (
        existingMut === schema ||
        (existingMut.canonicalId ?? ensureSchemaId(existingMut)) === targetId
      )
        return true;
    }
  }
  return false;
}
function isOptionalFieldRuleAssignableTo(
  sourceSchema: ObjectShapeContract,
  sourceIndex: number,
  targetSchema: ObjectShapeContract,
  targetIndex: number,
  depth: number,
): boolean {
  const sRule = sourceSchema.types[sourceIndex];
  if (sRule === undefined) return false;
  if (sRule.kind === "undefined") return true;
  if (sRule.kind === "union") {
    for (let i = 0; i < sRule.members.length; i++) {
      const m = sRule.members[i];
      if (
        m === undefined ||
        !isOptionalFieldRuleAssignableTo(
          sourceSchema,
          m,
          targetSchema,
          targetIndex,
          depth + 1,
        )
      )
        return false;
    }
    return true;
  }
  return isDeclaredRuleAssignableTo(
    sourceSchema,
    sourceIndex,
    targetSchema,
    targetIndex,
    depth,
    false,
  );
}

function isDeclaredRuleAssignableTo(
  sourceSchema: ObjectShapeContract,
  sourceIndex: number,
  targetSchema: ObjectShapeContract,
  targetIndex: number,
  depth: number,
  allowTopUnionNarrowing: boolean,
): boolean {
  if (depth > 16) return true;
  if (sourceSchema === targetSchema && sourceIndex === targetIndex) return true;
  const sRule = sourceSchema.types[sourceIndex];
  const tRule = targetSchema.types[targetIndex];
  if (sRule === undefined || tRule === undefined) return false;
  if (tRule.kind === "unknown") return true;
  if (sRule.kind === "never") return true;
  if (tRule.kind === "never") return false;
  if (sRule.kind === "union") {
    if (allowTopUnionNarrowing) {
      // A ContractView holds the source binding's declared union type, which
      // TypeScript control-flow narrowing (e.g. `if (x !== undefined)`,
      // `switch (op.kind)`) can narrow to a member before passing it on;
      // runtime structural validation still verifies the actual value.
      for (let i = 0; i < sRule.members.length; i++) {
        const m = sRule.members[i];
        if (
          m !== undefined &&
          isDeclaredRuleAssignableTo(
            sourceSchema,
            m,
            targetSchema,
            targetIndex,
            depth + 1,
            true,
          )
        )
          return true;
      }
      return false;
    }
    for (let i = 0; i < sRule.members.length; i++) {
      const m = sRule.members[i];
      if (
        m === undefined ||
        !isDeclaredRuleAssignableTo(
          sourceSchema,
          m,
          targetSchema,
          targetIndex,
          depth + 1,
          false,
        )
      )
        return false;
    }
    return true;
  }
  if (tRule.kind === "union") {
    for (let i = 0; i < tRule.members.length; i++) {
      const m = tRule.members[i];
      if (
        m !== undefined &&
        isDeclaredRuleAssignableTo(
          sourceSchema,
          sourceIndex,
          targetSchema,
          m,
          depth + 1,
          false,
        )
      )
        return true;
    }
    return false;
  }
  if (sRule.kind === "unknown") return true;
  if (tRule.kind === "non-primitive") {
    return (
      sRule.kind === "object" ||
      sRule.kind === "function" ||
      sRule.kind === "array-elements" ||
      sRule.kind === "tuple" ||
      sRule.kind === "map" ||
      sRule.kind === "set" ||
      sRule.kind === "instance" ||
      sRule.kind === "builtin-instance" ||
      sRule.kind === "non-primitive" ||
      sRule.kind === "array"
    );
  }
  if (
    tRule.kind === "object" &&
    tRule.stringIndex < 0 &&
    (tRule.numberIndex === undefined || tRule.numberIndex < 0) &&
    tRule.fields.length === 0 &&
    tRule.callable !== true &&
    tRule.constructible !== true
  ) {
    return sRule.kind !== "null" && sRule.kind !== "undefined";
  }
  if (sRule.kind === "literal") {
    if (tRule.kind === "literal") return sRule.value === tRule.value;
    return typeof sRule.value === tRule.kind;
  }
  if (
    sRule.kind === "number" ||
    sRule.kind === "string" ||
    sRule.kind === "boolean" ||
    sRule.kind === "null" ||
    sRule.kind === "undefined" ||
    sRule.kind === "bigint" ||
    sRule.kind === "symbol"
  ) {
    return tRule.kind === sRule.kind;
  }
  if (sRule.kind === "object" && tRule.kind === "object") {
    if (
      sameSchema(
        subSchema(sourceSchema, sourceIndex),
        subSchema(targetSchema, targetIndex),
      )
    )
      return true;
    if (tRule.stringIndex >= 0) {
      if (sRule.stringIndex >= 0) {
        if (
          !isDeclaredRuleAssignableTo(
            sourceSchema,
            sRule.stringIndex,
            targetSchema,
            tRule.stringIndex,
            depth + 1,
            false,
          )
        )
          return false;
      } else if (sRule.implicitIndex === true) {
        for (let i = 0; i < sRule.fields.length; i++) {
          const sf = sRule.fields[i];
          if (sf === undefined) continue;
          if (
            !isDeclaredRuleAssignableTo(
              sourceSchema,
              sf.value,
              targetSchema,
              tRule.stringIndex,
              depth + 1,
              false,
            )
          )
            return false;
        }
      } else {
        // Interfaces and classes do not have implicit string index signatures (TS2345).
        return false;
      }
    }
    const tNumIdx = tRule.numberIndex;
    if (tNumIdx !== undefined && tNumIdx >= 0) {
      const sNumIdx = sRule.numberIndex;
      if (sNumIdx !== undefined && sNumIdx >= 0) {
        if (
          !isDeclaredRuleAssignableTo(
            sourceSchema,
            sNumIdx,
            targetSchema,
            tNumIdx,
            depth + 1,
            false,
          )
        )
          return false;
      } else if (sRule.stringIndex >= 0) {
        if (
          !isDeclaredRuleAssignableTo(
            sourceSchema,
            sRule.stringIndex,
            targetSchema,
            tNumIdx,
            depth + 1,
            false,
          )
        )
          return false;
      } else if (sRule.implicitIndex !== true) {
        return false;
      }
    }
    if (tRule.callable === true) {
      if (sRule.callable !== true) return false;
      const tCallRes = tRule.callResult;
      if (tCallRes !== undefined && tCallRes >= 0) {
        const tRes = targetSchema.types[tCallRes];
        if (tRes !== undefined && tRes.kind !== "unknown") {
          const sCallRes = sRule.callResult;
          if (
            sCallRes !== undefined &&
            sCallRes >= 0 &&
            !isDeclaredRuleAssignableTo(
              sourceSchema,
              sCallRes,
              targetSchema,
              tCallRes,
              depth + 1,
              false,
            )
          )
            return false;
        }
      }
    }
    if (tRule.constructible === true && sRule.constructible !== true)
      return false;
    for (let i = 0; i < tRule.fields.length; i++) {
      const tf = tRule.fields[i];
      if (tf === undefined) continue;
      const sf = fieldFor(sRule, tf.name);
      if (sf !== undefined) {
        if (tf.required && !sf.required) return false;
        const fieldOk = tf.required
          ? isDeclaredRuleAssignableTo(
              sourceSchema,
              sf.value,
              targetSchema,
              tf.value,
              depth + 1,
              false,
            )
          : isOptionalFieldRuleAssignableTo(
              sourceSchema,
              sf.value,
              targetSchema,
              tf.value,
              depth + 1,
            );
        if (!fieldOk) return false;
      } else if (sRule.stringIndex >= 0) {
        if (
          !isDeclaredRuleAssignableTo(
            sourceSchema,
            sRule.stringIndex,
            targetSchema,
            tf.value,
            depth + 1,
            false,
          )
        )
          return false;
      } else if (tf.required) {
        return false;
      }
    }
    return true;
  }
  if (sRule.kind === "function" && tRule.kind === "function") {
    const tResIdx = tRule.result;
    if (tResIdx !== undefined && tResIdx >= 0) {
      const tRes = targetSchema.types[tResIdx];
      if (tRes !== undefined && tRes.kind !== "unknown") {
        const sResIdx = sRule.result;
        if (sResIdx !== undefined && sResIdx >= 0)
          return isDeclaredRuleAssignableTo(
            sourceSchema,
            sResIdx,
            targetSchema,
            tResIdx,
            depth + 1,
            false,
          );
      }
    }
    return true;
  }
  if (
    sRule.kind === "function" &&
    tRule.kind === "object" &&
    tRule.stringIndex < 0 &&
    (tRule.numberIndex === undefined || tRule.numberIndex < 0) &&
    tRule.constructible !== true &&
    tRule.fields.length === 0
  ) {
    if (tRule.callable === true) {
      const tCallRes = tRule.callResult;
      if (tCallRes !== undefined && tCallRes >= 0) {
        const tRes = targetSchema.types[tCallRes];
        if (tRes !== undefined && tRes.kind !== "unknown") {
          const sResIdx = sRule.result;
          if (sResIdx !== undefined && sResIdx >= 0)
            return isDeclaredRuleAssignableTo(
              sourceSchema,
              sResIdx,
              targetSchema,
              tCallRes,
              depth + 1,
              false,
            );
        }
      }
    }
    return true;
  }
  if (
    sRule.kind === "object" &&
    sRule.callable === true &&
    tRule.kind === "function"
  ) {
    const tResIdx = tRule.result;
    if (tResIdx !== undefined && tResIdx >= 0) {
      const tRes = targetSchema.types[tResIdx];
      if (tRes !== undefined && tRes.kind !== "unknown") {
        const sCallRes = sRule.callResult;
        if (sCallRes !== undefined && sCallRes >= 0)
          return isDeclaredRuleAssignableTo(
            sourceSchema,
            sCallRes,
            targetSchema,
            tResIdx,
            depth + 1,
            false,
          );
      }
    }
    return true;
  }
  if (sRule.kind === "array-elements") {
    if (tRule.kind === "array") return true;
    if (tRule.kind === "array-elements") {
      return isDeclaredRuleAssignableTo(
        sourceSchema,
        sRule.element,
        targetSchema,
        tRule.element,
        depth + 1,
        false,
      );
    }
    if (
      tRule.kind === "object" &&
      tRule.stringIndex < 0 &&
      tRule.callable !== true &&
      tRule.constructible !== true
    ) {
      const tNumIdx = tRule.numberIndex;
      if (
        tNumIdx !== undefined &&
        tNumIdx >= 0 &&
        !isDeclaredRuleAssignableTo(
          sourceSchema,
          sRule.element,
          targetSchema,
          tNumIdx,
          depth + 1,
          false,
        )
      )
        return false;
      for (let i = 0; i < tRule.fields.length; i++) {
        const tf = tRule.fields[i];
        if (tf === undefined || !tf.required) continue;
        if (tf.name === "length") {
          const tLen = targetSchema.types[tf.value];
          if (
            tLen === undefined ||
            (tLen.kind !== "number" && tLen.kind !== "unknown")
          )
            return false;
        } else if (scriptPropertyKeyOrder(tf.name) >= 0) {
          if (
            !isDeclaredRuleAssignableTo(
              sourceSchema,
              sRule.element,
              targetSchema,
              tf.value,
              depth + 1,
              false,
            )
          )
            return false;
        } else {
          return false;
        }
      }
      return true;
    }
  }
  if (sRule.kind === "tuple") {
    if (tRule.kind === "array") return true;
    if (tRule.kind === "array-elements") {
      for (let i = 0; i < sRule.elements.length; i++) {
        const se = sRule.elements[i];
        if (
          se === undefined ||
          !isDeclaredRuleAssignableTo(
            sourceSchema,
            se,
            targetSchema,
            tRule.element,
            depth + 1,
            false,
          )
        )
          return false;
      }
      return true;
    }
    if (tRule.kind === "tuple") {
      if (sRule.elements.length !== tRule.elements.length) return false;
      for (let i = 0; i < sRule.elements.length; i++) {
        const se = sRule.elements[i];
        const te = tRule.elements[i];
        if (
          se === undefined ||
          te === undefined ||
          !isDeclaredRuleAssignableTo(
            sourceSchema,
            se,
            targetSchema,
            te,
            depth + 1,
            false,
          )
        )
          return false;
      }
      return true;
    }
  }
  if (sRule.kind === "map" && tRule.kind === "map") {
    return (
      isDeclaredRuleAssignableTo(
        sourceSchema,
        sRule.key,
        targetSchema,
        tRule.key,
        depth + 1,
        false,
      ) &&
      isDeclaredRuleAssignableTo(
        sourceSchema,
        sRule.value,
        targetSchema,
        tRule.value,
        depth + 1,
        false,
      )
    );
  }
  if (sRule.kind === "set" && tRule.kind === "set") {
    return isDeclaredRuleAssignableTo(
      sourceSchema,
      sRule.element,
      targetSchema,
      tRule.element,
      depth + 1,
      false,
    );
  }
  if (sRule.kind === "builtin-instance" && tRule.kind === "builtin-instance")
    return sRule.name === tRule.name;
  if (sRule.kind === "instance" && tRule.kind === "instance") return true;
  return false;
}

function isDeclaredSchemaAssignableTo(
  sourceSchema: ObjectShapeContract,
  targetSchema: ObjectShapeContract,
): boolean {
  if (sameSchema(sourceSchema, targetSchema)) return true;
  const targetId = targetSchema.canonicalId ?? ensureSchemaId(targetSchema);
  if (sourceSchema.assignableLastTargetId === targetId)
    return sourceSchema.assignableLastResult === true;
  const sourceId = sourceSchema.canonicalId ?? ensureSchemaId(sourceSchema);
  const pairKey = String(sourceId) + ":" + String(targetId);
  let cache = declaredAssignabilityCache;
  if (cache !== undefined) {
    const cached = cache.get(pairKey);
    if (cached !== undefined) {
      const ok = cached === 1;
      sourceSchema.assignableLastTargetId = targetId;
      sourceSchema.assignableLastResult = ok;
      return ok;
    }
  }
  const result = isDeclaredRuleAssignableTo(
    sourceSchema,
    sourceSchema.root,
    targetSchema,
    targetSchema.root,
    0,
    true,
  );
  if (cache === undefined) {
    cache = new Map<string, number>();
    declaredAssignabilityCache = cache;
  }
  cache.set(pairKey, result ? 1 : 0);
  sourceSchema.assignableLastTargetId = targetId;
  sourceSchema.assignableLastResult = result;
  return result;
}

function validatePrimitiveAgainstObjectRule(
  value: unknown,
  schema: ObjectShapeContract,
  rule: IndexedObjectRule,
  pending: PendingList,
  realm: ErrorRealm,
): boolean {
  if (value === null || value === undefined) return false;
  if (rule.callable === true || rule.constructible === true) return false;
  let proto: ObjectRecord | undefined = undefined;
  let stringText: string | undefined = undefined;
  if (typeof value === "string") {
    proto = realm.stringPrototype;
    stringText = value;
  } else if (typeof value === "number") {
    proto = realm.numberPrototype;
  } else if (typeof value === "boolean") {
    proto = realm.booleanPrototype;
  } else if (viewBigIntValue(value) !== undefined) {
    proto = realm.bigIntPrototype;
  } else if (viewSymbolValue(value) !== undefined) {
    proto = realm.symbolPrototype;
  } else {
    return false;
  }
  if (rule.stringIndex >= 0) {
    if (stringText !== undefined) {
      if (
        !enqueueValidation(stringText.length, schema, rule.stringIndex, pending)
      )
        return false;
      if (
        stringText.length > 0 &&
        !enqueueValidation(
          stringText.charAt(0),
          schema,
          rule.stringIndex,
          pending,
        )
      )
        return false;
    }
  }
  const ruleNumIdx = rule.numberIndex;
  if (ruleNumIdx !== undefined && ruleNumIdx >= 0) {
    if (
      stringText !== undefined &&
      stringText.length > 0 &&
      !enqueueValidation(stringText.charAt(0), schema, ruleNumIdx, pending)
    )
      return false;
  }
  for (let i = 0; i < rule.fields.length; i++) {
    const field = rule.fields[i];
    if (field === undefined) throw "PROPERTY_CONTRACT_FIELD_INVARIANT";
    if (stringText !== undefined) {
      if (field.name === "length") {
        if (!enqueueValidation(stringText.length, schema, field.value, pending))
          return false;
        continue;
      }
      const idx = scriptPropertyKeyOrder(field.name);
      if (idx >= 0 && idx < stringText.length) {
        if (
          !enqueueValidation(
            stringText.charAt(idx),
            schema,
            field.value,
            pending,
          )
        )
          return false;
        continue;
      }
    }
    const desc =
      getOwnProperty<ScriptPropertyKey, unknown>(proto, field.name) ??
      lookupPropertyOnPrototype(proto, field.name, pending);
    if (desc === undefined) {
      if (field.required) return false;
      continue;
    }
    if (desc.accessor) {
      if (desc.get === undefined) return false;
      pending.uncacheable = true;
    } else if (
      (field.required || desc.value !== undefined) &&
      !enqueueValidation(desc.value, schema, field.value, pending)
    ) {
      return false;
    }
  }
  return true;
}

function requiredFieldsPresent(
  object: ObjectRecord,
  rule: IndexedObjectRule,
): boolean {
  for (const field of rule.fields) {
    if (field === undefined) throw "PROPERTY_CONTRACT_FIELD_INVARIANT";
    if (!field.required) continue;
    const descriptor =
      getOwnProperty<ScriptPropertyKey, unknown>(object, field.name) ??
      lookupPropertyOnPrototype(object, field.name);
    if (
      descriptor === undefined ||
      (descriptor.accessor && descriptor.get === undefined)
    )
      return false;
  }
  return true;
}

function enqueueValidation(
  value: unknown,
  parent: ObjectShapeContract,
  index: number,
  pending: PendingList,
): boolean {
  const rule = parent.types[index];
  if (rule === undefined) throw "PROPERTY_CONTRACT_VALUE_INVARIANT";
  switch (rule.kind) {
    case "number":
    case "string":
    case "boolean":
      return typeof value === rule.kind;
    case "null":
      return value === null;
    case "undefined":
      return value === undefined;
    case "literal":
      return value === rule.value;
    case "never":
      return false;
    case "union": {
      const unionSchema = subSchema(parent, index);
      const mask = ensureUnionMetadata(unionSchema, rule.members);
      if (value === undefined) {
        if ((mask & 16) !== 0) return true;
        if (unionSchema.unionPrimitiveOnly) return false;
      } else if (
        typeof value === "number" ||
        typeof value === "string" ||
        typeof value === "boolean"
      ) {
        if (
          (typeof value === "number" && (mask & 1) !== 0) ||
          (typeof value === "string" && (mask & 2) !== 0) ||
          (typeof value === "boolean" && (mask & 4) !== 0)
        )
          return true;
        if (unionSchema.unionHasLiterals) {
          const members = rule.members;
          const types = unionSchema.types;
          for (let i = 0; i < members.length; i++) {
            const memberIndex = members[i];
            if (memberIndex === undefined) continue;
            const m = types[memberIndex];
            if (m?.kind === "literal" && m.value === value) return true;
          }
        }
        if (unionSchema.unionPrimitiveOnly) return false;
      } else if (value === null) {
        if ((mask & 8) !== 0) return true;
        if (unionSchema.unionPrimitiveOnly) return false;
      } else if (unionSchema.unionPrimitiveOnly) {
        return false;
      }
      pending.workValues.push(value);
      pending.workParents.push(parent);
      pending.workIndices.push(index);
      return true;
    }
    default:
      pending.workValues.push(value);
      pending.workParents.push(parent);
      pending.workIndices.push(index);
      return true;
  }
}

function validateObjectStep(
  rawObject: ObjectRecord,
  schema: ObjectShapeContract,
  pending: PendingList,
  realm: ErrorRealm,
): boolean {
  const object = unwrapProxyTarget(rawObject);
  if (object === undefined) return false;
  if (object.internalRareSlots?.internalMethods?.typedView !== undefined)
    pending.uncacheable = true;
  const rule = schema.types[schema.root];
  if (rule?.kind !== "object") {
    if (!acceptsPropertyContract<ScriptPropertyKey, unknown>(object))
      return false;
  }
  if (attached(object, schema, pending.ignoreReadonly)) return true;
  if (
    pending.useObservedCache &&
    isObservedValid(object, schema, pending.objects.length > 0)
  )
    return true;
  if (isPending(pending, object, schema)) return true;
  if (rule?.kind === "object") {
    if (
      rule.callable === true &&
      !isCallableObject<ScriptPropertyKey, unknown>(object)
    )
      return false;
    if (
      rule.constructible === true &&
      object.internalRareSlots?.internalConstruct === undefined
    )
      return false;
    const canEnroll =
      acceptsPropertyContract<ScriptPropertyKey, unknown>(object, true) &&
      (object.internalFlags & objectFlagArrayData) === 0;
    if (!canEnroll) pending.uncacheable = true;
    const numIdx = rule.numberIndex ?? -1;
    const hasNumberIndex = numIdx >= 0;
    if (
      canEnroll &&
      !hasNumberIndex &&
      object.internalRareSlots?.internalMethods === undefined &&
      object.internalArrayElements === undefined &&
      object.internalRareSlots?.internalColdSlots
        ?.internalContractedElements === undefined
    ) {
      if ((object.internalFlags & objectFlagDictionary) === 0) {
        const shape = object.internalShape;
        const fields = rule.fields;
        if (shape === undefined) {
          recordPending(pending, object, schema);
          for (let i = 0; i < fields.length; i++) {
            const field = fields[i];
            if (field === undefined) throw "PROPERTY_CONTRACT_FIELD_INVARIANT";
            if (!field.required) continue;
            const protoDesc = lookupPropertyOnPrototype(
              object,
              field.name,
              pending,
            );
            if (protoDesc === undefined) return false;
            if (protoDesc.accessor) {
              if (protoDesc.get === undefined) return false;
              pending.uncacheable = true;
            } else if (
              !enqueueValidation(protoDesc.value, schema, field.value, pending)
            ) {
              return false;
            }
          }
          return true;
        }
        const kinds = shape.kinds;
        const keys = shape.keys;
        if (rule.stringIndex < 0) {
          recordPending(pending, object, schema);
          for (let i = 0; i < fields.length; i++) {
            const field = fields[i];
            if (field === undefined) throw "PROPERTY_CONTRACT_FIELD_INVARIANT";
            const pos =
              keys[i] === field.name
                ? i
                : shapeKeyIndex<ScriptPropertyKey, unknown>(shape, field.name);
            if (pos < 0) {
              if (!field.required) continue;
              const protoDesc = lookupPropertyOnPrototype(
                object,
                field.name,
                pending,
              );
              if (protoDesc === undefined) return false;
              if (protoDesc.accessor) {
                if (protoDesc.get === undefined) return false;
                pending.uncacheable = true;
              } else if (
                !enqueueValidation(
                  protoDesc.value,
                  schema,
                  field.value,
                  pending,
                )
              ) {
                return false;
              }
              continue;
            }
            if (((kinds[pos] ?? 0) & propertyAccessor) !== 0) {
              const ownDesc = getOwnProperty<ScriptPropertyKey, unknown>(
                object,
                field.name,
              );
              if (ownDesc === undefined || ownDesc.get === undefined)
                return false;
              pending.uncacheable = true;
              continue;
            }
            const raw = storedValue<ScriptPropertyKey, unknown>(object, pos);
            const value = raw === undefined ? shape.undefinedValue : raw;
            if (
              (field.required || value !== undefined) &&
              !enqueueValidation(value, schema, field.value, pending)
            )
              return false;
          }
          return true;
        }
        for (let i = 0; i < fields.length; i++) {
          const field = fields[i];
          if (field === undefined) throw "PROPERTY_CONTRACT_FIELD_INVARIANT";
          if (!field.required) continue;
          const pos =
            keys[i] === field.name
              ? i
              : shapeKeyIndex<ScriptPropertyKey, unknown>(shape, field.name);
          if (pos < 0) {
            const protoDesc = lookupPropertyOnPrototype(
              object,
              field.name,
              pending,
            );
            if (
              protoDesc === undefined ||
              (protoDesc.accessor && protoDesc.get === undefined)
            )
              return false;
            if (protoDesc.accessor) pending.uncacheable = true;
          } else if (((kinds[pos] ?? 0) & propertyAccessor) !== 0) {
            const ownDesc = getOwnProperty<ScriptPropertyKey, unknown>(
              object,
              field.name,
            );
            if (ownDesc === undefined || ownDesc.get === undefined)
              return false;
            pending.uncacheable = true;
          }
        }
        recordPending(pending, object, schema);
        for (let i = 0; i < keys.length; i++) {
          const key = keys[i];
          if (typeof key !== "string") continue;
          const field = fieldFor(rule, key);
          if (rule.stringIndex < 0 && field === undefined) continue;
          if (((kinds[i] ?? 0) & propertyAccessor) !== 0) {
            const ownDesc = getOwnProperty<ScriptPropertyKey, unknown>(
              object,
              key,
            );
            if (ownDesc === undefined || ownDesc.get === undefined)
              return false;
            pending.uncacheable = true;
            continue;
          }
          const raw = storedValue<ScriptPropertyKey, unknown>(object, i);
          const value = raw === undefined ? shape.undefinedValue : raw;
          if (
            rule.stringIndex >= 0 &&
            !enqueueValidation(value, schema, rule.stringIndex, pending)
          )
            return false;
          if (
            field !== undefined &&
            (field.required || value !== undefined) &&
            !enqueueValidation(value, schema, field.value, pending)
          )
            return false;
        }
        return true;
      }
      const props = object.internalRareSlots?.properties;
      const fields = rule.fields;
      for (let i = 0; i < fields.length; i++) {
        const field = fields[i];
        if (field === undefined) throw "PROPERTY_CONTRACT_FIELD_INVARIANT";
        if (!field.required) continue;
        const desc =
          (props === undefined ? undefined : props.get(field.name)) ??
          lookupPropertyOnPrototype(object, field.name, pending);
        if (desc === undefined || (desc.accessor && desc.get === undefined))
          return false;
        if (desc.accessor) pending.uncacheable = true;
      }
      recordPending(pending, object, schema);
      if (props !== undefined) {
        for (const [key, desc] of props) {
          if (typeof key !== "string") continue;
          const field = fieldFor(rule, key);
          if (rule.stringIndex < 0 && field === undefined) continue;
          if (desc.accessor) {
            if (desc.get === undefined) return false;
            pending.uncacheable = true;
            continue;
          }
          if (
            rule.stringIndex >= 0 &&
            !enqueueValidation(desc.value, schema, rule.stringIndex, pending)
          )
            return false;
          if (
            field !== undefined &&
            (field.required || desc.value !== undefined) &&
            !enqueueValidation(desc.value, schema, field.value, pending)
          )
            return false;
        }
      }
      return true;
    }
    const fields = rule.fields;
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i];
      if (field === undefined) throw "PROPERTY_CONTRACT_FIELD_INVARIANT";
      const desc =
        getOwnProperty<ScriptPropertyKey, unknown>(object, field.name) ??
        lookupPropertyOnPrototype(object, field.name, pending);
      if (desc === undefined) {
        if (field.required) return false;
        continue;
      }
      if (desc.accessor) {
        if (desc.get === undefined) return false;
        pending.uncacheable = true;
      } else if (
        (field.required || desc.value !== undefined) &&
        !enqueueValidation(desc.value, schema, field.value, pending)
      ) {
        return false;
      }
    }
    if (canEnroll) recordPending(pending, object, schema);
    if (rule.stringIndex >= 0 || hasNumberIndex) {
      for (const key of ownKeys<ScriptPropertyKey, unknown>(
        object,
        scriptPropertyKeyOrder,
      )) {
        if (typeof key !== "string") continue;
        const desc = getOwnProperty<ScriptPropertyKey, unknown>(object, key);
        if (desc === undefined) continue;
        if (desc.accessor) {
          if (desc.get === undefined) return false;
          pending.uncacheable = true;
          continue;
        }
        if (
          rule.stringIndex >= 0 &&
          !enqueueValidation(desc.value, schema, rule.stringIndex, pending)
        )
          return false;
        if (
          hasNumberIndex &&
          scriptPropertyKeyOrder(key) >= 0 &&
          !enqueueValidation(desc.value, schema, numIdx, pending)
        )
          return false;
      }
    }
    return true;
  } else if (rule?.kind === "array-elements") {
    if ((object.internalFlags & objectFlagArrayData) === 0) return false;
    const packed =
      object.internalArrayElements ??
      object.internalRareSlots?.internalColdSlots?.internalContractedElements;
    if (packed !== undefined) {
      recordPending(pending, object, schema);
      const count = arrayElementCount<ScriptPropertyKey, unknown>(packed);
      if (count > 0) {
        if (packed.generalCount === 0 && packed.queueMode === 0) {
          const elemRule = schema.types[rule.element];
          if (elemRule === undefined) throw "PROPERTY_CONTRACT_VALUE_INVARIANT";
          if (elemRule.kind !== "number" && elemRule.kind !== "unknown") {
            const numbers = packed.numbers;
            for (let i = 0; i < count; i++) {
              if (!enqueueValidation(numbers[i], schema, rule.element, pending))
                return false;
            }
          }
        } else {
          for (let i = 0; i < count; i++) {
            const elem = readArrayElement<ScriptPropertyKey, unknown>(
              packed,
              i,
            );
            if (!enqueueValidation(elem, schema, rule.element, pending))
              return false;
          }
        }
      }
      const props = object.internalRareSlots?.properties;
      if (props !== undefined) {
        for (const [key, desc] of props) {
          if (!validateDescriptor(key, desc, schema, pending, realm, false))
            return false;
        }
      }
      return true;
    }
    const props = object.internalRareSlots?.properties;
    if (props !== undefined) {
      recordPending(pending, object, schema);
      for (const [key, desc] of props) {
        if (!validateDescriptor(key, desc, schema, pending, realm, false))
          return false;
      }
      return true;
    }
  } else if (rule?.kind === "tuple") {
    if ((object.internalFlags & objectFlagArrayData) === 0) return false;
    const expectedLength = rule.elements.length;
    const packed =
      object.internalArrayElements ??
      object.internalRareSlots?.internalColdSlots?.internalContractedElements;
    if (packed !== undefined) {
      const count = arrayElementCount<ScriptPropertyKey, unknown>(packed);
      if (count !== expectedLength) return false;
      recordPending(pending, object, schema);
      for (let i = 0; i < count; i++) {
        const elemRule = rule.elements[i];
        if (elemRule === undefined) throw "PROPERTY_CONTRACT_MEMBER_INVARIANT";
        const elem = readArrayElement<ScriptPropertyKey, unknown>(packed, i);
        if (!enqueueValidation(elem, schema, elemRule, pending)) return false;
      }
      const props = object.internalRareSlots?.properties;
      if (props !== undefined) {
        for (const [key, desc] of props) {
          if (!validateDescriptor(key, desc, schema, pending, realm, false))
            return false;
        }
      }
      return true;
    }
    const lengthDesc = getOwnProperty<ScriptPropertyKey, unknown>(
      object,
      "length",
    );
    if (
      lengthDesc === undefined ||
      lengthDesc.accessor ||
      lengthDesc.value !== expectedLength
    )
      return false;
    recordPending(pending, object, schema);
    for (let i = 0; i < expectedLength; i++) {
      const elemRule = rule.elements[i];
      if (elemRule === undefined) throw "PROPERTY_CONTRACT_MEMBER_INVARIANT";
      const desc = getOwnProperty<ScriptPropertyKey, unknown>(
        object,
        String(i),
      );
      if (desc === undefined || desc.accessor) return false;
      if (!enqueueValidation(desc.value, schema, elemRule, pending))
        return false;
    }
    return true;
  } else if (rule?.kind === "map") {
    const mapData = exoticSlots(object).internalMapData;
    if (mapData === undefined) return false;
    recordPending(pending, object, schema);
    if (mapData.numDirty) syncScriptMapNumbers(mapData);
    let entry = mapData.head;
    while (entry !== undefined) {
      if (
        !enqueueValidation(entry.key, schema, rule.key, pending) ||
        !enqueueValidation(entry.value, schema, rule.value, pending)
      )
        return false;
      entry = entry.next;
    }
    return true;
  } else if (rule?.kind === "set") {
    const setData = exoticSlots(object).internalSetData;
    if (setData === undefined) return false;
    recordPending(pending, object, schema);
    if (setData.numDirty) syncScriptMapNumbers(setData);
    const elemRule = schema.types[rule.element];
    let entry = setData.head;
    if (
      elemRule !== undefined &&
      (elemRule.kind === "string" ||
        elemRule.kind === "number" ||
        elemRule.kind === "boolean")
    ) {
      const expected = elemRule.kind;
      while (entry !== undefined) {
        if (typeof entry.key !== expected) return false;
        entry = entry.next;
      }
      return true;
    }
    while (entry !== undefined) {
      if (!enqueueValidation(entry.key, schema, rule.element, pending))
        return false;
      entry = entry.next;
    }
    return true;
  } else return false;
  recordPending(pending, object, schema);
  for (const key of ownKeys<ScriptPropertyKey, unknown>(
    object,
    scriptPropertyKeyOrder,
  )) {
    if (key === undefined) throw "contract key invariant";
    const descriptor = getOwnProperty<ScriptPropertyKey, unknown>(object, key);
    if (descriptor === undefined) throw "contract descriptor invariant";
    if (!validateDescriptor(key, descriptor, schema, pending, realm, false))
      return false;
  }
  return true;
}

function drainValidationWorklist(
  pending: PendingList,
  workBase: number,
  realm: ErrorRealm,
): boolean {
  const workValues = pending.workValues;
  const workParents = pending.workParents;
  const workIndices = pending.workIndices;
  while (workValues.length > workBase) {
    const value = workValues.pop();
    const parent = workParents.pop();
    const index = workIndices.pop();
    if (parent === undefined || index === undefined)
      throw "PROPERTY_CONTRACT_WORKLIST_INVARIANT";
    const rule = parent.types[index];
    if (rule === undefined) throw "PROPERTY_CONTRACT_VALUE_INVARIANT";
    let currentValue: unknown = value;
    if (typeof currentValue === "object" && currentValue !== null) {
      const maybeView = viewObjectValue(currentValue, realm.objectPrototype);
      if (
        maybeView !== undefined &&
        (maybeView.internalFlags & objectFlagContractView) !== 0
      ) {
        const srcSchema =
          maybeView.internalRareSlots?.internalColdSlots?.internalContractView
            ?.schema;
        if (
          srcSchema !== undefined &&
          !isDeclaredSchemaAssignableTo(srcSchema, subSchema(parent, index))
        ) {
          workValues.length = workBase;
          workParents.length = workBase;
          workIndices.length = workBase;
          return false;
        }
        currentValue = unwrapContractView<ScriptPropertyKey, unknown>(
          maybeView,
        );
      }
    }
    let ok = true;
    switch (rule.kind) {
      case "array":
        ok = isArrayValue(currentValue, realm);
        break;
      case "function": {
        const object = viewObjectValue(currentValue, realm.objectPrototype);
        ok =
          object !== undefined &&
          isCallableObject<ScriptPropertyKey, unknown>(object);
        break;
      }
      case "non-primitive":
        ok = viewObjectValue(currentValue, realm.objectPrototype) !== undefined;
        break;
      case "unknown":
        ok =
          currentValue === null ||
          typeof currentValue !== "object" ||
          viewObjectValue(currentValue, realm.objectPrototype) !== undefined ||
          viewBigIntValue(currentValue) !== undefined ||
          viewSymbolValue(currentValue) !== undefined;
        break;
      case "never":
        ok = false;
        break;
      case "null":
        ok = currentValue === null;
        break;
      case "undefined":
        ok = currentValue === undefined;
        break;
      case "literal":
        ok = currentValue === rule.value;
        break;
      case "number":
      case "string":
      case "boolean":
        ok = typeof currentValue === rule.kind;
        break;
      case "bigint":
        ok = viewBigIntValue(currentValue) !== undefined;
        break;
      case "symbol":
        ok = viewSymbolValue(currentValue) !== undefined;
        break;
      case "instance": {
        const object = viewObjectValue(currentValue, realm.objectPrototype);
        ok =
          object !== undefined &&
          matchesInstanceTarget(object, rule.target, realm);
        break;
      }
      case "builtin-instance": {
        const object = viewObjectValue(currentValue, realm.objectPrototype);
        ok =
          object !== undefined &&
          matchesBuiltinInstance(object, rule.name, realm);
        break;
      }
      case "array-elements":
      case "tuple":
      case "map":
      case "set": {
        const object = viewObjectValue(currentValue, realm.objectPrototype);
        ok =
          object !== undefined &&
          validateObjectStep(object, subSchema(parent, index), pending, realm);
        break;
      }
      case "object": {
        const object = viewObjectValue(currentValue, realm.objectPrototype);
        const targetSub = subSchema(parent, index);
        if (object !== undefined) {
          ok = validateObjectStep(object, targetSub, pending, realm);
        } else {
          ok = validatePrimitiveAgainstObjectRule(
            currentValue,
            targetSub,
            rule,
            pending,
            realm,
          );
        }
        break;
      }
      case "union": {
        let handled = false;
        if (rule.members.length >= 2) {
          const obj = viewObjectValue(currentValue, realm.objectPrototype);
          const disc = unionDiscriminantFor(parent, index, rule.members);
          if (disc.fieldName !== "") {
            if (obj === undefined) {
              handled = true;
              ok = false;
              const before = pending.objects.length;
              for (const member of disc.fallback) {
                if (member === undefined)
                  throw "PROPERTY_CONTRACT_MEMBER_INVARIANT";
                if (
                  validateValue(currentValue, parent, member, pending, realm)
                ) {
                  ok = true;
                  break;
                }
                rollbackPending(pending, before);
              }
            } else {
              const tagVal = readOwnDiscriminant(obj, disc.fieldName);
              if (
                typeof tagVal === "string" ||
                typeof tagVal === "number" ||
                typeof tagVal === "boolean"
              ) {
                const bucket = disc.byLiteral.get(tagVal);
                if (
                  bucket !== undefined &&
                  bucket.length === 1 &&
                  disc.fallback.length === 0
                ) {
                  const only = bucket[0];
                  if (only === undefined)
                    throw "PROPERTY_CONTRACT_MEMBER_INVARIANT";
                  handled = true;
                  ok = enqueueValidation(currentValue, parent, only, pending);
                } else {
                  handled = true;
                  ok = false;
                  const before = pending.objects.length;
                  if (bucket !== undefined) {
                    for (const member of bucket) {
                      if (member === undefined)
                        throw "PROPERTY_CONTRACT_MEMBER_INVARIANT";
                      if (
                        validateValue(
                          currentValue,
                          parent,
                          member,
                          pending,
                          realm,
                        )
                      ) {
                        ok = true;
                        break;
                      }
                      rollbackPending(pending, before);
                    }
                  }
                  if (!ok) {
                    for (const member of disc.fallback) {
                      if (member === undefined)
                        throw "PROPERTY_CONTRACT_MEMBER_INVARIANT";
                      if (
                        validateValue(
                          currentValue,
                          parent,
                          member,
                          pending,
                          realm,
                        )
                      ) {
                        ok = true;
                        break;
                      }
                      rollbackPending(pending, before);
                    }
                  }
                }
              } else if (
                tagVal === discriminantMissing &&
                lookupPropertyOnPrototype(obj, disc.fieldName) === undefined
              ) {
                handled = true;
                ok = false;
                const before = pending.objects.length;
                for (const member of disc.fallback) {
                  if (member === undefined)
                    throw "PROPERTY_CONTRACT_MEMBER_INVARIANT";
                  if (
                    validateValue(currentValue, parent, member, pending, realm)
                  ) {
                    ok = true;
                    break;
                  }
                  rollbackPending(pending, before);
                }
              }
            }
          }
        }
        if (!handled) {
          ok = false;
          const before = pending.objects.length;
          for (const member of rule.members) {
            if (member === undefined)
              throw "PROPERTY_CONTRACT_MEMBER_INVARIANT";
            if (validateValue(currentValue, parent, member, pending, realm)) {
              ok = true;
              break;
            }
            rollbackPending(pending, before);
          }
        }
        break;
      }
      default:
        throw "PROPERTY_CONTRACT_KIND_INVARIANT";
    }
    if (!ok) {
      workValues.length = workBase;
      workParents.length = workBase;
      workIndices.length = workBase;
      return false;
    }
  }
  return true;
}

function validateObject(
  object: ObjectRecord,
  schema: ObjectShapeContract,
  pending: PendingList,
  realm: ErrorRealm,
): boolean {
  const workBase = pending.workValues.length;
  if (!validateObjectStep(object, schema, pending, realm)) {
    pending.workValues.length = workBase;
    pending.workParents.length = workBase;
    pending.workIndices.length = workBase;
    return false;
  }
  return drainValidationWorklist(pending, workBase, realm);
}

function validateValue(
  value: unknown,
  parent: ObjectShapeContract,
  index: number,
  pending: PendingList,
  realm: ErrorRealm,
): boolean {
  const workBase = pending.workValues.length;
  if (!enqueueValidation(value, parent, index, pending)) return false;
  if (pending.workValues.length === workBase) return true;
  return drainValidationWorklist(pending, workBase, realm);
}
function validateDescriptor(
  key: ScriptPropertyKey,
  descriptor: Descriptor<unknown>,
  schema: ObjectShapeContract,
  pending: PendingList,
  realm: ErrorRealm,
  modifyingValue: boolean,
): boolean {
  const rule = schema.types[schema.root];
  if (rule?.kind === "class-method") return true;
  if (rule?.kind === "class-field") {
    if (key !== rule.name) return true;
    if (descriptor.accessor) return false;
    if (!modifyingValue) return true;
    if (rule.readonly === true) return false;
    if (
      deferredClassFieldActive &&
      key === deferredClassFieldKey &&
      descriptor.value === undefined
    )
      return true;
    if (rule.optional === true && descriptor.value === undefined) return true;
    if (rule.valueRule !== undefined)
      return validateValue(
        descriptor.value,
        schema,
        rule.valueRule,
        pending,
        realm,
      );
    if (rule.allowed === 0) return true;
    return acceptsPrimitiveContract(descriptor.value, rule.allowed);
  }
  if (rule?.kind === "map" || rule?.kind === "set") return true;
  if (typeof key !== "string") return true;
  if (rule?.kind === "array-elements") {
    if (scriptPropertyKeyOrder(key) < 0)
      return key !== "length" || !rule.readonly || !modifyingValue;
    return (
      !descriptor.accessor &&
      (!modifyingValue || !rule.readonly) &&
      validateValue(descriptor.value, schema, rule.element, pending, realm)
    );
  }
  if (rule?.kind === "tuple") {
    if (key === "length") {
      if (!modifyingValue) return true;
      return (
        !rule.readonly &&
        !descriptor.accessor &&
        descriptor.value === rule.elements.length
      );
    }
    const idx = scriptPropertyKeyOrder(key);
    if (idx < 0) return true;
    if (idx >= rule.elements.length) return false;
    const elemRule = rule.elements[idx];
    if (elemRule === undefined) return false;
    return (
      !descriptor.accessor &&
      (!modifyingValue || !rule.readonly) &&
      validateValue(descriptor.value, schema, elemRule, pending, realm)
    );
  }
  if (rule?.kind !== "object") throw "PROPERTY_CONTRACT_ROOT_INVARIANT";
  const field = fieldFor(rule, key);
  const numIdx = rule.numberIndex ?? -1;
  const hasNumIdx = numIdx >= 0 && scriptPropertyKeyOrder(key) >= 0;
  if (rule.stringIndex < 0 && !hasNumIdx && field === undefined) return true;
  if (
    descriptor.accessor ||
    (modifyingValue &&
      (rule.readonlyIndex ||
        (hasNumIdx && rule.readonlyNumberIndex === true) ||
        field?.readonly === true))
  )
    return false;
  return (
    (rule.stringIndex < 0 ||
      validateValue(
        descriptor.value,
        schema,
        rule.stringIndex,
        pending,
        realm,
      )) &&
    (!hasNumIdx ||
      validateValue(descriptor.value, schema, numIdx, pending, realm)) &&
    (field === undefined ||
      (!field.required && descriptor.value === undefined) ||
      validateValue(descriptor.value, schema, field.value, pending, realm))
  );
}
function ensureUnionMetadata(
  activeSchema: ObjectShapeContract,
  members: readonly number[],
): number {
  const cached = activeSchema.unionMask;
  if (cached !== undefined) return cached;
  const flatMembers = flattenUnionMembers(activeSchema.types, members);
  let computed = 0;
  let objectMember: ObjectShapeContract | undefined = undefined;
  let objectCount = 0;
  let hasLiterals = false;
  let primitiveOnly = true;
  for (let i = 0; i < flatMembers.length; i++) {
    const memberIndex = flatMembers[i];
    if (memberIndex === undefined) continue;
    const m = activeSchema.types[memberIndex];
    if (m === undefined) continue;
    if (m.kind === "number") computed |= 1;
    else if (m.kind === "string") computed |= 2;
    else if (m.kind === "boolean") computed |= 4;
    else if (m.kind === "null") computed |= 8;
    else if (m.kind === "undefined") computed |= 16;
    else if (m.kind === "literal") {
      hasLiterals = true;
    } else {
      primitiveOnly = false;
      if (
        m.kind === "object" ||
        m.kind === "array-elements" ||
        m.kind === "tuple" ||
        m.kind === "map" ||
        m.kind === "set"
      ) {
        objectCount++;
        if (objectCount === 1)
          objectMember = subSchema(activeSchema, memberIndex);
        else objectMember = undefined;
      }
    }
  }
  activeSchema.unionMask = computed;
  activeSchema.unionHasLiterals = hasLiterals;
  activeSchema.unionPrimitiveOnly =
    primitiveOnly && (flatMembers === members || !hasLiterals);
  activeSchema.unionObjectMember = objectMember;
  return computed;
}

function validateArrayElementWrite(
  value: unknown,
  schema: ObjectShapeContract,
  elemIndex: number,
  elemSchema: ObjectShapeContract,
  elemRule: PropertyValueRule | undefined,
  realm: ErrorRealm,
): void {
  if (elemRule !== undefined) {
    if (elemRule.kind === "unknown") return;
    if (elemRule.kind === "null") {
      if (value !== null) rejectArrayElement(realm, value, schema, elemIndex);
      return;
    }
    if (elemRule.kind === "undefined") {
      if (value !== undefined)
        rejectArrayElement(realm, value, schema, elemIndex);
      return;
    }
    if (elemRule.kind === "literal") {
      if (value !== elemRule.value)
        rejectArrayElement(realm, value, schema, elemIndex);
      return;
    }
    if (
      elemRule.kind === "object" ||
      elemRule.kind === "array-elements" ||
      elemRule.kind === "tuple" ||
      elemRule.kind === "map" ||
      elemRule.kind === "set"
    ) {
      const rawObj = viewObjectValue(value, realm.objectPrototype);
      if (rawObj !== undefined) {
        const obj = unwrapProxyTarget(rawObj);
        if (obj === undefined)
          rejectArrayElement(realm, value, schema, elemIndex);
        if (attached(obj, elemSchema, false)) return;
      }
    } else if (elemRule.kind === "union") {
      const mask = ensureUnionMetadata(elemSchema, elemRule.members);
      if (value === undefined) {
        if ((mask & 16) !== 0) return;
        if (elemSchema.unionPrimitiveOnly)
          rejectArrayElement(realm, value, schema, elemIndex);
      } else if (
        typeof value === "number" ||
        typeof value === "string" ||
        typeof value === "boolean"
      ) {
        if (
          (typeof value === "number" && (mask & 1) !== 0) ||
          (typeof value === "string" && (mask & 2) !== 0) ||
          (typeof value === "boolean" && (mask & 4) !== 0)
        )
          return;
        if (elemSchema.unionHasLiterals) {
          const members = elemRule.members;
          const types = elemSchema.types;
          for (let i = 0; i < members.length; i++) {
            const memberIndex = members[i];
            if (memberIndex === undefined) continue;
            const m = types[memberIndex];
            if (m?.kind === "literal" && m.value === value) return;
          }
        }
        if (elemSchema.unionPrimitiveOnly)
          rejectArrayElement(realm, value, schema, elemIndex);
      } else if (value === null) {
        if ((mask & 8) !== 0) return;
        if (elemSchema.unionPrimitiveOnly)
          rejectArrayElement(realm, value, schema, elemIndex);
      } else {
        if (elemSchema.unionPrimitiveOnly)
          rejectArrayElement(realm, value, schema, elemIndex);
        const objMember = elemSchema.unionObjectMember;
        if (objMember !== undefined) {
          const rawObj = viewObjectValue(value, realm.objectPrototype);
          if (rawObj !== undefined) {
            const obj = unwrapProxyTarget(rawObj);
            if (obj !== undefined && attached(obj, objMember, false)) return;
          }
        }
      }
    }
  }
  const pending = acquirePending();
  try {
    if (!validateValue(value, schema, elemIndex, pending, realm))
      rejectArrayElement(realm, value, schema, elemIndex);
    if (pending.objects.length > 0) commit(pending, realm);
  } finally {
    releasePending(pending);
  }
}

function buildSingleSchemaContract(
  schema: ObjectShapeContract,
  realm: ErrorRealm,
  initializing: boolean,
): PropertyWriteContract<ScriptPropertyKey, unknown> {
  const schemas: readonly ObjectShapeContract[] = [schema];
  const rule = schema.types[schema.root];
  if (
    rule?.kind === "object" &&
    rule.fields.length === 0 &&
    rule.stringIndex >= 0 &&
    !rule.readonlyIndex
  ) {
    const indexRule = schema.types[rule.stringIndex];
    if (
      indexRule !== undefined &&
      (indexRule.kind === "number" ||
        indexRule.kind === "string" ||
        indexRule.kind === "boolean")
    ) {
      const expected = indexRule.kind;
      return {
        schemas,
        beforeDefine: (key, descriptor, _writesValue): void => {
          if (typeof key !== "string") return;
          if (descriptor.accessor || typeof descriptor.value !== expected)
            rejectFieldWrite(
              realm,
              key,
              descriptor.accessor ? undefined : descriptor.value,
              expected,
            );
        },
        beforeSetValue: (key, value): void => {
          if (typeof key !== "string") return;
          if (typeof value !== expected)
            rejectFieldWrite(realm, key, value, expected);
        },
        canDelete: (_key): boolean => true,
      };
    }
  }
  if (rule?.kind === "array-elements" && !rule.readonly && !initializing) {
    const elemIndex = rule.element;
    const elemRule = schema.types[elemIndex];
    if (
      elemRule !== undefined &&
      (elemRule.kind === "number" ||
        elemRule.kind === "string" ||
        elemRule.kind === "boolean")
    ) {
      const expected = elemRule.kind;
      return {
        schemas,
        beforeDefine: (key, descriptor, _writesValue): void => {
          if (typeof key !== "string" || scriptPropertyKeyOrder(key) < 0)
            return;
          if (descriptor.accessor || typeof descriptor.value !== expected)
            rejectArrayElement(
              realm,
              descriptor.accessor ? undefined : descriptor.value,
              schema,
              elemIndex,
            );
        },
        beforeElementWrite: (value): void => {
          if (typeof value !== expected)
            rejectArrayElement(realm, value, schema, elemIndex);
        },
        canDelete: (_key): boolean => true,
      };
    }
    const elemSchema = subSchema(schema, elemIndex);
    return {
      schemas,
      beforeDefine: (key, descriptor, writesValue): void => {
        if (
          typeof key === "string" &&
          scriptPropertyKeyOrder(key) >= 0 &&
          !descriptor.accessor &&
          writesValue
        ) {
          validateArrayElementWrite(
            descriptor.value,
            schema,
            elemIndex,
            elemSchema,
            elemRule,
            realm,
          );
          return;
        }
        const pending = acquirePending();
        try {
          if (
            !validateDescriptor(
              key,
              descriptor,
              schema,
              pending,
              realm,
              writesValue,
            )
          )
            rejectDescriptorWrite(realm, key, descriptor, schema);
          if (pending.objects.length > 0) commit(pending, realm);
        } finally {
          releasePending(pending);
        }
      },
      beforeElementWrite: (value): void => {
        validateArrayElementWrite(
          value,
          schema,
          elemIndex,
          elemSchema,
          elemRule,
          realm,
        );
      },
      canDelete: (_key): boolean => true,
    };
  }
  const objectRule =
    rule?.kind === "object" && !initializing ? rule : undefined;
  const classFieldRule =
    rule?.kind === "class-field" && !initializing ? rule : undefined;
  return {
    schemas,
    beforeDefine: (key, descriptor, writesValue): void => {
      if (classFieldRule !== undefined) {
        if (key !== classFieldRule.name) return;
        if (descriptor.accessor)
          rejectDescriptorWrite(realm, key, descriptor, schema);
        if (!writesValue) return;
        validateClassFieldSetValue(
          key,
          descriptor.value,
          schema,
          classFieldRule,
          realm,
        );
        return;
      }
      const pending = acquirePending();
      try {
        if (
          !validateDescriptor(
            key,
            descriptor,
            schema,
            pending,
            realm,
            !initializing && writesValue,
          )
        )
          rejectDescriptorWrite(realm, key, descriptor, schema);
        if (pending.objects.length > 0) commit(pending, realm);
      } finally {
        releasePending(pending);
      }
    },
    ...(classFieldRule !== undefined
      ? {
          beforeSetValue: (key: ScriptPropertyKey, value: unknown): void => {
            if (key !== classFieldRule.name) return;
            validateClassFieldSetValue(
              key,
              value,
              schema,
              classFieldRule,
              realm,
            );
          },
        }
      : objectRule !== undefined
        ? {
            beforeSetValue: (key: ScriptPropertyKey, value: unknown): void => {
              if (typeof key !== "string") return;
              const field = fieldFor(objectRule, key);
              if (objectRule.stringIndex < 0 && field === undefined) return;
              if (objectRule.readonlyIndex || field?.readonly === true)
                rejectReadonlyProperty(realm, key);
              if (objectRule.stringIndex < 0 && field !== undefined) {
                if (!field.required && value === undefined) return;
                const frule = schema.types[field.value];
                if (frule !== undefined) {
                  if (
                    frule.kind === "number" ||
                    frule.kind === "string" ||
                    frule.kind === "boolean"
                  ) {
                    if (typeof value !== frule.kind)
                      rejectFieldWrite(realm, key, value, frule.kind);
                    return;
                  }
                  if (frule.kind === "null") {
                    if (value !== null)
                      rejectFieldWrite(realm, key, value, "null");
                    return;
                  }
                  if (frule.kind === "undefined") {
                    if (value !== undefined)
                      rejectFieldWrite(realm, key, value, "undefined");
                    return;
                  }
                  if (frule.kind === "literal") {
                    if (value !== frule.value)
                      rejectFieldWrite(
                        realm,
                        key,
                        value,
                        describeLiteralValue(frule.value),
                      );
                    return;
                  }
                  if (frule.kind === "union") {
                    const unionSchema = subSchema(schema, field.value);
                    const mask = ensureUnionMetadata(
                      unionSchema,
                      frule.members,
                    );
                    if (value === undefined) {
                      if ((mask & 16) !== 0) return;
                      if (unionSchema.unionPrimitiveOnly)
                        rejectFieldWrite(
                          realm,
                          key,
                          value,
                          describeContractRule(schema, field.value),
                        );
                    } else if (
                      typeof value === "number" ||
                      typeof value === "string" ||
                      typeof value === "boolean"
                    ) {
                      if (
                        (typeof value === "number" && (mask & 1) !== 0) ||
                        (typeof value === "string" && (mask & 2) !== 0) ||
                        (typeof value === "boolean" && (mask & 4) !== 0)
                      )
                        return;
                      if (unionSchema.unionHasLiterals) {
                        const members = frule.members;
                        const types = unionSchema.types;
                        for (let i = 0; i < members.length; i++) {
                          const memberIndex = members[i];
                          if (memberIndex === undefined) continue;
                          const m = types[memberIndex];
                          if (m?.kind === "literal" && m.value === value)
                            return;
                        }
                      }
                      if (unionSchema.unionPrimitiveOnly)
                        rejectFieldWrite(
                          realm,
                          key,
                          value,
                          describeContractRule(schema, field.value),
                        );
                    } else if (value === null) {
                      if ((mask & 8) !== 0) return;
                      if (unionSchema.unionPrimitiveOnly)
                        rejectFieldWrite(
                          realm,
                          key,
                          value,
                          describeContractRule(schema, field.value),
                        );
                    } else if (unionSchema.unionPrimitiveOnly) {
                      rejectFieldWrite(
                        realm,
                        key,
                        value,
                        describeContractRule(schema, field.value),
                      );
                    }
                  }
                }
              }
              const pending = acquirePending();
              try {
                if (
                  objectRule.stringIndex >= 0 &&
                  !validateValue(
                    value,
                    schema,
                    objectRule.stringIndex,
                    pending,
                    realm,
                  )
                )
                  rejectFieldWrite(
                    realm,
                    key,
                    value,
                    describeContractRule(schema, objectRule.stringIndex),
                  );
                if (
                  field !== undefined &&
                  (field.required || value !== undefined) &&
                  !validateValue(value, schema, field.value, pending, realm)
                )
                  rejectFieldWrite(
                    realm,
                    key,
                    value,
                    describeContractRule(schema, field.value),
                  );
                if (pending.objects.length > 0) commit(pending, realm);
              } finally {
                releasePending(pending);
              }
            },
          }
        : {}),
    canDelete: (key): boolean => {
      if (rule?.kind === "class-method") return true;
      if (rule?.kind === "class-field")
        return (
          key !== rule.name ||
          (rule.optional === true && rule.readonly !== true)
        );
      if (rule?.kind === "map" || rule?.kind === "set") return true;
      if (typeof key !== "string") return true;
      if (rule?.kind === "array-elements")
        return !(rule.readonly && scriptPropertyKeyOrder(key) >= 0);
      if (rule?.kind === "tuple") return scriptPropertyKeyOrder(key) < 0;
      if (rule?.kind !== "object") throw "PROPERTY_CONTRACT_ROOT_INVARIANT";
      const field = fieldFor(rule, key);
      return !(
        rule.readonlyIndex ||
        field?.required === true ||
        field?.readonly === true
      );
    },
  };
}
function singleSchemaContract(
  schema: ObjectShapeContract,
  realm: ErrorRealm,
  initializing: boolean,
): PropertyWriteContract<ScriptPropertyKey, unknown> {
  if (schema.cachedRealm === realm) {
    const existing = initializing
      ? schema.cachedInitContract
      : schema.cachedContract;
    if (existing !== undefined) return existing;
  } else {
    schema.cachedRealm = realm;
    schema.cachedContract = undefined;
    schema.cachedInitContract = undefined;
  }
  const created = buildSingleSchemaContract(schema, realm, initializing);
  if (initializing) schema.cachedInitContract = created;
  else schema.cachedContract = created;
  return created;
}
function installCollectionContract(
  object: ObjectRecord,
  schemas: readonly ObjectShapeContract[],
  realm: ErrorRealm,
): void {
  let hasMap = false;
  let hasSet = false;
  let mapReadonly = false;
  let setReadonly = false;
  for (let i = 0; i < schemas.length; i++) {
    const schema = schemas[i];
    if (schema === undefined) continue;
    const rule = schema.types[schema.root];
    if (rule?.kind === "map") {
      hasMap = true;
      if (rule.readonly) mapReadonly = true;
    } else if (rule?.kind === "set") {
      hasSet = true;
      if (rule.readonly) setReadonly = true;
    }
  }
  if (hasMap) {
    const mapData = exoticSlots(object).internalMapData;
    if (mapData !== undefined) {
      mapData.beforeSet = (key: unknown, value: unknown): void => {
        if (mapReadonly) reject(realm, "Cannot mutate readonly contracted Map");
        const pending = acquirePending();
        try {
          for (let i = 0; i < schemas.length; i++) {
            const schema = schemas[i];
            if (schema === undefined) continue;
            const rule = schema.types[schema.root];
            if (rule?.kind !== "map") continue;
            if (!validateValue(key, schema, rule.key, pending, realm))
              reject(
                realm,
                "Cannot assign key of type " +
                  describeContractValueType(key) +
                  " (" +
                  describeContractRule(schema, rule.key) +
                  ") to contracted Map",
              );
            if (!validateValue(value, schema, rule.value, pending, realm))
              reject(
                realm,
                "Cannot assign value of type " +
                  describeContractValueType(value) +
                  " (" +
                  describeContractRule(schema, rule.value) +
                  ") to contracted Map",
              );
          }
          if (pending.objects.length > 0) commit(pending, realm);
        } finally {
          releasePending(pending);
        }
      };
      if (mapReadonly) {
        mapData.beforeMutate = (): void => {
          reject(realm, "Cannot mutate readonly contracted Map");
        };
      }
    }
  }
  if (hasSet) {
    const setData = exoticSlots(object).internalSetData;
    if (setData !== undefined) {
      setData.beforeSet = (value: unknown, _unused: unknown): void => {
        if (setReadonly) reject(realm, "Cannot mutate readonly contracted Set");
        const pending = acquirePending();
        try {
          for (let i = 0; i < schemas.length; i++) {
            const schema = schemas[i];
            if (schema === undefined) continue;
            const rule = schema.types[schema.root];
            if (rule?.kind !== "set") continue;
            if (!validateValue(value, schema, rule.element, pending, realm))
              reject(
                realm,
                "Cannot add value of type " +
                  describeContractValueType(value) +
                  " (" +
                  describeContractRule(schema, rule.element) +
                  ") to contracted Set",
              );
          }
          if (pending.objects.length > 0) commit(pending, realm);
        } finally {
          releasePending(pending);
        }
      };
      if (setReadonly) {
        setData.beforeMutate = (): void => {
          reject(realm, "Cannot mutate readonly contracted Set");
        };
      }
    }
  }
}
function publishSingle(
  object: ObjectRecord,
  schema: ObjectShapeContract,
  realm: ErrorRealm,
  initializing: boolean,
): void {
  const kind = schema.types[schema.root]?.kind;
  const allowCallable =
    kind === "class-field" || kind === "class-method" || kind === "object";
  attachPropertyContract<ScriptPropertyKey, unknown>(
    object,
    singleSchemaContract(schema, realm, initializing),
    allowCallable,
  );
  if (kind === "map" || kind === "set")
    installCollectionContract(object, [schema], realm);
}
function validateClassFieldSetValue(
  key: ScriptPropertyKey,
  value: unknown,
  schema: ObjectShapeContract,
  rule: ClassFieldRule,
  realm: ErrorRealm,
): void {
  if (rule.readonly === true) rejectReadonlyProperty(realm, key);
  if (
    deferredClassFieldActive &&
    key === deferredClassFieldKey &&
    value === undefined
  )
    return;
  if (rule.optional === true && value === undefined) return;
  const valueRule = rule.valueRule;
  if (valueRule === undefined) {
    if (rule.allowed === 0) return;
    if (!acceptsPrimitiveContract(value, rule.allowed))
      rejectFieldWrite(
        realm,
        key,
        value,
        describeContractRule(schema, schema.root),
      );
    return;
  }
  const frule = schema.types[valueRule];
  if (frule !== undefined) {
    if (
      frule.kind === "number" ||
      frule.kind === "string" ||
      frule.kind === "boolean"
    ) {
      if (typeof value !== frule.kind)
        rejectFieldWrite(
          realm,
          key,
          value,
          describeContractRule(schema, schema.root),
        );
      return;
    }
    if (frule.kind === "null") {
      if (value !== null)
        rejectFieldWrite(
          realm,
          key,
          value,
          describeContractRule(schema, schema.root),
        );
      return;
    }
    if (frule.kind === "undefined") {
      if (value !== undefined)
        rejectFieldWrite(
          realm,
          key,
          value,
          describeContractRule(schema, schema.root),
        );
      return;
    }
    if (frule.kind === "union") {
      const unionSchema = subSchema(schema, valueRule);
      const mask = ensureUnionMetadata(unionSchema, frule.members);
      if (value === undefined && (mask & 16) !== 0) return;
      if (value === null && (mask & 8) !== 0) return;
      if (
        (typeof value === "number" && (mask & 1) !== 0) ||
        (typeof value === "string" && (mask & 2) !== 0) ||
        (typeof value === "boolean" && (mask & 4) !== 0)
      )
        return;
    }
  }
  const pending = acquirePending();
  try {
    if (!validateValue(value, schema, valueRule, pending, realm))
      rejectFieldWrite(
        realm,
        key,
        value,
        describeContractRule(schema, schema.root),
      );
    if (pending.objects.length > 0) commit(pending, realm);
  } finally {
    releasePending(pending);
  }
}
function buildClassFieldBundleContract(
  schemas: readonly ObjectShapeContract[],
  realm: ErrorRealm,
): PropertyWriteContract<ScriptPropertyKey, unknown> {
  const byString = new Map<string, ObjectShapeContract[]>();
  let symbolSchemas: ObjectShapeContract[] | undefined = undefined;
  for (let i = 0; i < schemas.length; i++) {
    const schema = schemas[i];
    if (schema === undefined) continue;
    const rule = schema.types[schema.root];
    if (rule?.kind !== "class-field") continue;
    const name = rule.name;
    if (typeof name === "string") {
      let bucket = byString.get(name);
      if (bucket === undefined) {
        bucket = [schema];
        byString.set(name, bucket);
      } else {
        bucket.push(schema);
      }
    } else {
      if (symbolSchemas === undefined) symbolSchemas = [schema];
      else symbolSchemas.push(schema);
    }
  }
  const activeSymbols = symbolSchemas;
  function checkSetValue(key: ScriptPropertyKey, value: unknown): void {
    if (typeof key === "string") {
      const bucket = byString.get(key);
      if (bucket === undefined) return;
      for (let i = 0; i < bucket.length; i++) {
        const entry = bucket[i];
        if (entry === undefined) throw "PROPERTY_CONTRACT_SCHEMA_INVARIANT";
        const rule = entry.types[entry.root];
        if (rule?.kind !== "class-field") continue;
        validateClassFieldSetValue(key, value, entry, rule, realm);
      }
      return;
    }
    if (activeSymbols === undefined) return;
    for (let i = 0; i < activeSymbols.length; i++) {
      const entry = activeSymbols[i];
      if (entry === undefined) throw "PROPERTY_CONTRACT_SCHEMA_INVARIANT";
      const rule = entry.types[entry.root];
      if (rule?.kind !== "class-field" || rule.name !== key) continue;
      validateClassFieldSetValue(key, value, entry, rule, realm);
    }
  }
  return {
    schemas,
    beforeSetValue: checkSetValue,
    beforeDefine: (key, descriptor, writesValue): void => {
      if (typeof key === "string") {
        const bucket = byString.get(key);
        if (bucket === undefined) return;
        if (descriptor.accessor) {
          const first = bucket[0];
          if (first === undefined) throw "PROPERTY_CONTRACT_SCHEMA_INVARIANT";
          rejectDescriptorWrite(realm, key, descriptor, first);
        }
        if (!writesValue) return;
        for (let i = 0; i < bucket.length; i++) {
          const entry = bucket[i];
          if (entry === undefined) throw "PROPERTY_CONTRACT_SCHEMA_INVARIANT";
          const rule = entry.types[entry.root];
          if (rule?.kind !== "class-field") continue;
          validateClassFieldSetValue(key, descriptor.value, entry, rule, realm);
        }
        return;
      }
      if (activeSymbols === undefined) return;
      for (let i = 0; i < activeSymbols.length; i++) {
        const entry = activeSymbols[i];
        if (entry === undefined) throw "PROPERTY_CONTRACT_SCHEMA_INVARIANT";
        const rule = entry.types[entry.root];
        if (rule?.kind !== "class-field" || rule.name !== key) continue;
        if (descriptor.accessor)
          rejectDescriptorWrite(realm, key, descriptor, entry);
        if (!writesValue) continue;
        validateClassFieldSetValue(key, descriptor.value, entry, rule, realm);
      }
    },
    canDelete: (key): boolean => {
      if (typeof key === "string") {
        const bucket = byString.get(key);
        if (bucket === undefined) return true;
        for (let i = 0; i < bucket.length; i++) {
          const entry = bucket[i];
          if (entry === undefined) throw "PROPERTY_CONTRACT_SCHEMA_INVARIANT";
          const rule = entry.types[entry.root];
          if (
            rule?.kind === "class-field" &&
            (rule.optional !== true || rule.readonly === true)
          )
            return false;
        }
        return true;
      }
      if (activeSymbols === undefined) return true;
      for (let i = 0; i < activeSymbols.length; i++) {
        const entry = activeSymbols[i];
        if (entry === undefined) throw "PROPERTY_CONTRACT_SCHEMA_INVARIANT";
        const rule = entry.types[entry.root];
        if (
          rule?.kind === "class-field" &&
          rule.name === key &&
          (rule.optional !== true || rule.readonly === true)
        )
          return false;
      }
      return true;
    },
  };
}
function publish(
  object: ObjectRecord,
  schemas: readonly ObjectShapeContract[],
  realm: ErrorRealm,
  initializing: boolean,
): PropertyWriteContract<ScriptPropertyKey, unknown> | undefined {
  if (schemas.length === 1) {
    const only = schemas[0];
    if (only !== undefined) {
      publishSingle(object, only, realm, initializing);
      return singleSchemaContract(only, realm, initializing);
    }
  }
  let allowCallable = false;
  let allClassContracts = !initializing;
  for (let i = 0; i < schemas.length; i++) {
    const schema = schemas[i];
    if (schema === undefined) continue;
    const kind = schema.types[schema.root]?.kind;
    if (kind === "class-field" || kind === "class-method") {
      allowCallable = true;
    } else if (kind === "object") {
      allowCallable = true;
      allClassContracts = false;
    } else {
      allClassContracts = false;
    }
  }
  if (allClassContracts) {
    const bundle = buildClassFieldBundleContract(schemas, realm);
    attachPropertyContract<ScriptPropertyKey, unknown>(object, bundle, true);
    return bundle;
  }
  attachPropertyContract<ScriptPropertyKey, unknown>(
    object,
    {
      schemas,
      beforeDefine: (key, descriptor, writesValue): void => {
        const pending = acquirePending();
        try {
          for (const schema of schemas) {
            if (schema === undefined)
              throw "PROPERTY_CONTRACT_SCHEMA_INVARIANT";
            if (
              !validateDescriptor(
                key,
                descriptor,
                schema,
                pending,
                realm,
                !initializing && writesValue,
              )
            )
              rejectDescriptorWrite(realm, key, descriptor, schema);
          }
          if (pending.objects.length > 0) commit(pending, realm);
        } finally {
          releasePending(pending);
        }
      },
      canDelete: (key): boolean => {
        for (const schema of schemas) {
          if (schema === undefined) throw "PROPERTY_CONTRACT_SCHEMA_INVARIANT";
          const rule = schema.types[schema.root];
          if (rule?.kind === "class-method") continue;
          if (rule?.kind === "class-field") {
            if (
              key === rule.name &&
              (rule.optional !== true || rule.readonly === true)
            )
              return false;
            continue;
          }
          if (rule?.kind === "map" || rule?.kind === "set") continue;
          if (typeof key !== "string") continue;
          if (rule?.kind === "array-elements") {
            if (rule.readonly && scriptPropertyKeyOrder(key) >= 0) return false;
            continue;
          }
          if (rule?.kind === "tuple") {
            if (scriptPropertyKeyOrder(key) >= 0) return false;
            continue;
          }
          if (rule?.kind !== "object") throw "PROPERTY_CONTRACT_ROOT_INVARIANT";
          const field = fieldFor(rule, key);
          if (
            rule.readonlyIndex ||
            field?.required === true ||
            field?.readonly === true
          )
            return false;
        }
        return true;
      },
    },
    allowCallable,
  );
  installCollectionContract(object, schemas, realm);
  return undefined;
}

export function buildClassFieldSchema(
  name: ScriptPropertyKey,
  allowed: number,
  valueSchema?: ObjectShapeContract,
  optional?: boolean,
  readonly?: boolean,
): ObjectShapeContract {
  if (valueSchema !== undefined) {
    const types: PropertyValueRule[] = valueSchema.types.slice();
    const fieldIndex = types.length;
    types.push({
      kind: "class-field",
      name,
      allowed: 0,
      valueRule: valueSchema.root,
      ...(optional === true ? { optional: true } : {}),
      ...(readonly === true ? { readonly: true } : {}),
    });
    return { types, root: fieldIndex };
  }
  return {
    types: [
      {
        kind: "class-field",
        name,
        allowed,
        ...(optional === true ? { optional: true } : {}),
        ...(readonly === true ? { readonly: true } : {}),
      },
    ],
    root: 0,
  };
}

export function attachCachedClassFieldSchema(
  object: ObjectRecord,
  schema: ObjectShapeContract,
  realm: ErrorRealm,
): void {
  const rule = schema.types[schema.root];
  if (!acceptsPropertyContract<ScriptPropertyKey, unknown>(object, true))
    reject(
      realm,
      "Cannot attach contract to class field '" +
        describeContractKey(rule?.kind === "class-field" ? rule.name : "") +
        "'",
    );
  const rare = object.internalRareSlots;
  const existing =
    rare === undefined
      ? undefined
      : rare.internalColdSlots?.internalPropertyContract;
  if (existing === undefined) {
    publishSingle(object, schema, realm, false);
    return;
  }
  const cachedNext = schema.classFieldNextContract;
  if (
    schema.classFieldRealm === realm &&
    schema.classFieldPrevContract === existing &&
    cachedNext !== undefined
  ) {
    attachPropertyContract<ScriptPropertyKey, unknown>(
      object,
      cachedNext,
      true,
    );
    return;
  }
  if (attached(object, schema)) return;
  const schemas: ObjectShapeContract[] = existing.schemas.slice();
  schemas.push(schema);
  const nextContract = publish(object, schemas, realm, false);
  if (nextContract !== undefined) {
    schema.classFieldRealm = realm;
    schema.classFieldPrevContract = existing;
    schema.classFieldNextContract = nextContract;
  }
}

/** A class field already owns its initialized descriptor. A declaration
 * without an initializer may hold undefined until the constructor writes. */
export function attachClassFieldContract(
  object: ObjectRecord,
  name: ScriptPropertyKey,
  allowed: number,
  realm: ErrorRealm,
  valueSchema?: ObjectShapeContract,
  optional?: boolean,
  readonly?: boolean,
): void {
  attachCachedClassFieldSchema(
    object,
    buildClassFieldSchema(name, allowed, valueSchema, optional, readonly),
    realm,
  );
}

export function attachClassMethodContract(
  object: ObjectRecord,
  name: ScriptPropertyKey,
  call: ClassMethodContract,
  realm: ErrorRealm,
): void {
  if (!acceptsPropertyContract<ScriptPropertyKey, unknown>(object, true))
    reject(
      realm,
      "Cannot attach contract to class method '" +
        describeContractKey(name) +
        "'",
    );
  const schema: ObjectShapeContract = {
    types: [{ kind: "class-method", name, call }],
    root: 0,
  };
  commitOne(object, schema, realm);
}

/** Lookup on ordinary storage mirrors the completed member reference. The
 * method object itself is left unchanged so aliases and decorators retain it. */
export function findClassMethodContract(
  base: unknown,
  key: ScriptPropertyKey,
  realm: ErrorRealm,
): ClassMethodContract | undefined {
  let cursor = viewObjectValue(base, realm.objectPrototype);
  while (
    cursor !== undefined &&
    cursor.internalRareSlots?.internalMethods === undefined
  ) {
    if (ordinaryHasOwnProperty<ScriptPropertyKey, unknown>(cursor, key)) {
      const rare = cursor.internalRareSlots;
      const contract =
        rare === undefined
          ? undefined
          : rare.internalColdSlots?.internalPropertyContract;
      const schemas = contract === undefined ? undefined : contract.schemas;
      for (const schema of schemas ?? []) {
        if (schema === undefined) throw "PROPERTY_CONTRACT_SCHEMA_INVARIANT";
        const rule = schema.types[schema.root];
        if (rule?.kind === "class-method" && rule.name === key)
          return rule.call;
      }
      return undefined;
    }
    cursor = objectPrototype<ScriptPropertyKey, unknown>(cursor);
  }
  return undefined;
}

export function callWithClassMethodContract(
  method: unknown,
  receiver: unknown,
  args: readonly unknown[],
  contract: ClassMethodContract | undefined,
  realm: ErrorRealm,
): { readonly error: "none" | "type"; readonly value: unknown } {
  if (contract !== undefined) {
    const parameters = contract.parameters;
    const rest = contract.rest;
    for (let i = 0; i < parameters.length; i++) {
      const allowed = parameters[i] ?? 0;
      if (allowed !== 0) checkPrimitiveContract(realm, args[i], allowed);
    }
    if (rest !== 0)
      checkPrimitiveRestArguments(realm, args, parameters.length, rest);
  }
  const completed = callObjectValue(
    method,
    receiver,
    args,
    realm.objectPrototype,
  );
  if (
    completed.error === "none" &&
    contract !== undefined &&
    contract.result !== 0
  )
    checkPrimitiveContract(realm, completed.value, contract.result);
  return completed;
}
function commitOne(
  object: ObjectRecord,
  schema: ObjectShapeContract,
  realm: ErrorRealm,
): void {
  if (attached(object, schema)) return;
  const rare = object.internalRareSlots;
  const existing =
    rare === undefined
      ? undefined
      : rare.internalColdSlots?.internalPropertyContract;
  if (existing === undefined) {
    publishSingle(object, schema, realm, false);
    return;
  }
  const schemas: ObjectShapeContract[] = existing.schemas.slice();
  schemas.push(schema);
  publish(object, schemas, realm, false);
}
function commit(pending: PendingList, realm: ErrorRealm): void {
  const objects = pending.objects,
    schemas = pending.schemas;
  for (let i = 0; i < objects.length; i++) {
    const object = objects[i],
      schema = schemas[i];
    if (object === undefined || schema === undefined)
      throw "PROPERTY_CONTRACT_ENROLLMENT_INVARIANT";
    commitOne(object, schema, realm);
  }
}
/** Side-effect-free admission until every reachable own descriptor has passed. */
export function enrollObjectPropertyContract(
  object: ObjectRecord,
  schema: ObjectShapeContract,
  realm: ErrorRealm,
): void {
  const pending = acquirePending();
  try {
    if (!validateObject(object, schema, pending, realm))
      rejectValueContract(realm, object, schema);
    if (pending.objects.length > 0) commit(pending, realm);
  } finally {
    releasePending(pending);
  }
}
/** The literal is fresh and unpublished. It may initialize readonly keys. */
export function beginObjectPropertyContract(
  object: ObjectRecord,
  schema: ObjectShapeContract,
  realm: ErrorRealm,
): void {
  publishSingle(object, schema, realm, true);
}
export function finishObjectPropertyContract(
  object: ObjectRecord,
  schema: ObjectShapeContract,
  realm: ErrorRealm,
): void {
  const rule = schema.types[schema.root];
  if (rule?.kind === "object" && !requiredFieldsPresent(object, rule))
    reject(realm, "Object is missing required contracted properties");
  publishSingle(object, schema, realm, false);
}
function matchesUnionMemberFast(
  activeSchema: ObjectShapeContract,
  member: number,
  obj: ObjectRecord,
  contract: PropertyWriteContract<ScriptPropertyKey, unknown> | undefined,
  singleExisting: ObjectShapeContract | undefined,
  singleId: number,
  singleMut: ObjectShapeContract | undefined,
  singleMutId: number,
  ignoreReadonly: boolean,
  obsValid: boolean,
  obs0: number,
  obs1: number,
): boolean {
  const mRule = activeSchema.types[member];
  if (mRule === undefined) return false;
  if (mRule.kind === "union") {
    const inner = mRule.members;
    if (inner.length <= 4) {
      for (let j = 0; j < inner.length; j++) {
        const sub = inner[j];
        if (
          sub !== undefined &&
          matchesUnionMemberFast(
            activeSchema,
            sub,
            obj,
            contract,
            singleExisting,
            singleId,
            singleMut,
            singleMutId,
            ignoreReadonly,
            obsValid,
            obs0,
            obs1,
          )
        )
          return true;
      }
    } else {
      const disc = unionDiscriminantFor(activeSchema, member, inner);
      if (disc.fieldName !== "") {
        const tagVal = readOwnDiscriminant(obj, disc.fieldName);
        if (
          typeof tagVal === "string" ||
          typeof tagVal === "number" ||
          typeof tagVal === "boolean"
        ) {
          const bucket = disc.byLiteral.get(tagVal);
          if (bucket !== undefined) {
            for (let j = 0; j < bucket.length; j++) {
              const sub = bucket[j];
              if (
                sub !== undefined &&
                matchesUnionMemberFast(
                  activeSchema,
                  sub,
                  obj,
                  contract,
                  singleExisting,
                  singleId,
                  singleMut,
                  singleMutId,
                  ignoreReadonly,
                  obsValid,
                  obs0,
                  obs1,
                )
              )
                return true;
            }
          }
        }
      }
    }
    return false;
  }
  if (
    mRule.kind !== "object" &&
    mRule.kind !== "array-elements" &&
    mRule.kind !== "tuple" &&
    mRule.kind !== "map" &&
    mRule.kind !== "set"
  )
    return false;
  const memberSchema = subSchema(activeSchema, member);
  if (singleExisting !== undefined) {
    if (singleExisting === memberSchema || singleMut === memberSchema)
      return true;
    const mId = memberSchema.canonicalId ?? ensureSchemaId(memberSchema);
    if (singleId === mId || (ignoreReadonly && singleMutId === mId))
      return true;
  } else if (
    contract !== undefined &&
    attached(obj, memberSchema, ignoreReadonly)
  )
    return true;
  if (obsValid) {
    const mId = memberSchema.canonicalId ?? ensureSchemaId(memberSchema);
    if (obs0 === mId || obs1 === mId) return true;
  }
  return false;
}

function createContractedMethodWrapper(
  fn: ObjectRecord,
  resultSchema: ObjectShapeContract,
  realm: ErrorRealm,
): ObjectRecord {
  const call: ObjectCall<unknown> = (
    receiver: unknown,
    arguments_: readonly unknown[],
  ): unknown => {
    const completed = callObject<ScriptPropertyKey, unknown>(
      fn,
      receiver,
      arguments_,
      undefined,
    );
    if (completed.error !== "none") reject(realm, "Value is not a function");
    return projectPropertyContract(completed.value, resultSchema, realm, false);
  };
  return createCallableObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    call,
  );
}

function validateContractViewWrite(
  schema: ObjectShapeContract,
  key: ScriptPropertyKey,
  value: unknown,
  realm: ErrorRealm,
): void {
  if (typeof key !== "string") return;
  const rule = schema.types[schema.root];
  if (rule?.kind !== "object") return;
  const field = fieldFor(rule, key);
  const numIdx = rule.numberIndex ?? -1;
  const hasNumIdx = numIdx >= 0 && scriptPropertyKeyOrder(key) >= 0;
  if (rule.stringIndex < 0 && !hasNumIdx && field === undefined) return;
  if (
    rule.readonlyIndex ||
    (hasNumIdx && rule.readonlyNumberIndex === true) ||
    field?.readonly === true
  )
    rejectReadonlyProperty(realm, key);
  const pending = acquirePending();
  try {
    if (
      rule.stringIndex >= 0 &&
      !validateValue(value, schema, rule.stringIndex, pending, realm)
    )
      rejectFieldWrite(
        realm,
        key,
        value,
        describeContractRule(schema, rule.stringIndex),
      );
    if (hasNumIdx && !validateValue(value, schema, numIdx, pending, realm))
      rejectFieldWrite(realm, key, value, describeContractRule(schema, numIdx));
    if (
      field !== undefined &&
      (field.required || value !== undefined) &&
      !validateValue(value, schema, field.value, pending, realm)
    )
      rejectFieldWrite(
        realm,
        key,
        value,
        describeContractRule(schema, field.value),
      );
    if (pending.objects.length > 0) commit(pending, realm);
  } finally {
    releasePending(pending);
  }
}

function validateContractViewDefine(
  schema: ObjectShapeContract,
  key: ScriptPropertyKey,
  update: DescriptorUpdate<unknown>,
  realm: ErrorRealm,
): void {
  if (typeof key !== "string") return;
  const rule = schema.types[schema.root];
  if (rule?.kind !== "object") return;
  const field = fieldFor(rule, key);
  const hasNumIdx =
    rule.numberIndex !== undefined &&
    rule.numberIndex >= 0 &&
    scriptPropertyKeyOrder(key) >= 0;
  if (rule.stringIndex < 0 && !hasNumIdx && field === undefined) return;
  if ((update.fields & (getField | setField)) !== 0) {
    reject(
      realm,
      "Cannot redefine contracted property '" +
        describeContractKey(key) +
        "' as an accessor",
    );
  }
  if ((update.fields & valueField) !== 0) {
    validateContractViewWrite(schema, key, update.value, realm);
  }
}

function validateContractViewDelete(
  schema: ObjectShapeContract,
  key: ScriptPropertyKey,
  realm: ErrorRealm,
): void {
  if (typeof key !== "string") return;
  const rule = schema.types[schema.root];
  if (rule?.kind !== "object") return;
  const field = fieldFor(rule, key);
  const hasNumIdx =
    rule.numberIndex !== undefined &&
    rule.numberIndex >= 0 &&
    scriptPropertyKeyOrder(key) >= 0;
  if (
    rule.readonlyIndex ||
    (hasNumIdx && rule.readonlyNumberIndex === true) ||
    field?.required === true ||
    field?.readonly === true
  )
    reject(
      realm,
      "Cannot delete contracted property '" + describeContractKey(key) + "'",
    );
}

function contractViewGetOwnProperty(
  view: ObjectRecord,
  key: ScriptPropertyKey,
): Descriptor<unknown> | undefined {
  const data = view.internalRareSlots?.internalColdSlots?.internalContractView;
  if (data === undefined) return undefined;
  return getOwnProperty<ScriptPropertyKey, unknown>(data.target, key);
}

function contractViewDefineOwnProperty(
  view: ObjectRecord,
  key: ScriptPropertyKey,
  update: DescriptorUpdate<unknown>,
  hooks: ObjectHooks<unknown>,
): PropertyDefinitionResult {
  const data = view.internalRareSlots?.internalColdSlots?.internalContractView;
  if (data === undefined) return "rejected";
  const realm = data.schema.cachedRealm;
  if (realm !== undefined)
    validateContractViewDefine(data.schema, key, update, realm);
  return defineOwnProperty<ScriptPropertyKey, unknown>(
    data.target,
    key,
    update,
    hooks,
  );
}

function contractViewDeleteProperty(
  view: ObjectRecord,
  key: ScriptPropertyKey,
): boolean {
  const data = view.internalRareSlots?.internalColdSlots?.internalContractView;
  if (data === undefined) return false;
  const realm = data.schema.cachedRealm;
  if (realm !== undefined) validateContractViewDelete(data.schema, key, realm);
  return deleteProperty<ScriptPropertyKey, unknown>(data.target, key);
}

function contractViewHasProperty(
  view: ObjectRecord,
  key: ScriptPropertyKey,
): boolean {
  const data = view.internalRareSlots?.internalColdSlots?.internalContractView;
  if (data === undefined) return false;
  return hasProperty<ScriptPropertyKey, unknown>(data.target, key);
}

function schemaHasResultCheckedFields(schema: ObjectShapeContract): boolean {
  const cached = schema.hasResultCheckedFields;
  if (cached !== undefined) return cached;
  let found = false;
  const rule = schema.types[schema.root];
  if (rule?.kind === "object") {
    for (let i = 0; i < rule.fields.length; i++) {
      const field = rule.fields[i];
      if (field === undefined) continue;
      const fieldRule = schema.types[field.value];
      if (
        fieldRule?.kind === "function" &&
        fieldRule.result !== undefined &&
        fieldRule.result >= 0
      ) {
        found = true;
        break;
      }
    }
  }
  schema.hasResultCheckedFields = found;
  return found;
}

function contractViewGet(
  view: ObjectRecord,
  key: ScriptPropertyKey,
  receiver: unknown,
  hooks: ObjectHooks<unknown>,
): unknown {
  const data = view.internalRareSlots?.internalColdSlots?.internalContractView;
  if (data === undefined) return hooks.undefinedValue;
  const targetReceiver = receiver === view ? data.target : receiver;
  const value = getProperty<ScriptPropertyKey, unknown>(
    data.target,
    key,
    targetReceiver,
    hooks,
  );
  if (data.schema.hasResultCheckedFields !== true) return value;
  const realm = data.schema.cachedRealm;
  if (typeof key === "string" && realm !== undefined) {
    const rule = data.schema.types[data.schema.root];
    if (rule?.kind === "object") {
      const field = fieldFor(rule, key);
      if (field !== undefined) {
        const fieldRule = data.schema.types[field.value];
        const fieldResIdx =
          fieldRule?.kind === "function" ? fieldRule.result : undefined;
        if (fieldResIdx !== undefined && fieldResIdx >= 0) {
          const fnObj = viewObjectValue(value, realm.objectPrototype);
          if (
            fnObj !== undefined &&
            isCallableObject<ScriptPropertyKey, unknown>(fnObj)
          ) {
            return createContractedMethodWrapper(
              fnObj,
              subSchema(data.schema, fieldResIdx),
              realm,
            );
          }
        }
      }
    }
  }
  return value;
}

function contractViewSet(
  view: ObjectRecord,
  key: ScriptPropertyKey,
  value: unknown,
  receiver: Receiver<ScriptPropertyKey, unknown>,
  hooks: ObjectHooks<unknown>,
): boolean {
  const data = view.internalRareSlots?.internalColdSlots?.internalContractView;
  if (data === undefined) return false;
  const realm = data.schema.cachedRealm;
  if (realm !== undefined)
    validateContractViewWrite(data.schema, key, value, realm);
  const targetReceiver: Receiver<ScriptPropertyKey, unknown> =
    receiver.value === view
      ? { object: data.target, value: data.target }
      : receiver;
  return setProperty<ScriptPropertyKey, unknown>(
    data.target,
    key,
    value,
    targetReceiver,
    hooks,
  );
}

function contractViewOwnKeys(view: ObjectRecord): ScriptPropertyKey[] {
  const data = view.internalRareSlots?.internalColdSlots?.internalContractView;
  if (data === undefined) return [];
  return ownKeys<ScriptPropertyKey, unknown>(
    data.target,
    scriptPropertyKeyOrder,
  );
}

function contractViewGetPrototype(
  view: ObjectRecord,
): ObjectRecord | undefined {
  const data = view.internalRareSlots?.internalColdSlots?.internalContractView;
  if (data === undefined) return undefined;
  return getPrototype<ScriptPropertyKey, unknown>(data.target);
}

function contractViewSetPrototype(
  view: ObjectRecord,
  prototype: ObjectRecord | undefined,
): boolean {
  const data = view.internalRareSlots?.internalColdSlots?.internalContractView;
  if (data === undefined) return false;
  return setPrototype<ScriptPropertyKey, unknown>(data.target, prototype);
}

function contractViewIsExtensible(view: ObjectRecord): boolean {
  const data = view.internalRareSlots?.internalColdSlots?.internalContractView;
  if (data === undefined) return false;
  return isExtensible<ScriptPropertyKey, unknown>(data.target);
}

function contractViewPreventExtensions(view: ObjectRecord): boolean {
  const data = view.internalRareSlots?.internalColdSlots?.internalContractView;
  if (data === undefined) return false;
  return preventExtensions<ScriptPropertyKey, unknown>(data.target);
}

let cachedContractViewMethods:
  ObjectInternalMethods<ScriptPropertyKey, unknown> | undefined = undefined;

function getContractViewMethods(): ObjectInternalMethods<
  ScriptPropertyKey,
  unknown
> {
  if (cachedContractViewMethods !== undefined) return cachedContractViewMethods;
  const methods: ObjectInternalMethods<ScriptPropertyKey, unknown> = {
    getOwnProperty: (view, key) => contractViewGetOwnProperty(view, key),
    defineOwnProperty: (view, key, update, hooks) =>
      contractViewDefineOwnProperty(view, key, update, hooks),
    deleteProperty: (view, key) => contractViewDeleteProperty(view, key),
    hasProperty: (view, key) => contractViewHasProperty(view, key),
    get: (view, key, receiver, hooks) =>
      contractViewGet(view, key, receiver, hooks),
    set: (view, key, value, receiver, hooks) =>
      contractViewSet(view, key, value, receiver, hooks),
    ownKeys: (view) => contractViewOwnKeys(view),
    getPrototype: (view) => contractViewGetPrototype(view),
    setPrototype: (view, prototype) =>
      contractViewSetPrototype(view, prototype),
    isExtensible: (view) => contractViewIsExtensible(view),
    preventExtensions: (view) => contractViewPreventExtensions(view),
  };
  cachedContractViewMethods = methods;
  return methods;
}

function createContractView(
  rawObject: ObjectRecord,
  schema: ObjectShapeContract,
  realm: ErrorRealm,
): ObjectRecord {
  const target = unwrapContractView<ScriptPropertyKey, unknown>(rawObject);
  if (schema.cachedRealm === undefined) schema.cachedRealm = realm;
  if (schema.hasResultCheckedFields === undefined)
    schemaHasResultCheckedFields(schema);
  const root = schema.types[schema.root];
  let resultRuleIdx = -1;
  if (
    root?.kind === "object" &&
    root.callResult !== undefined &&
    root.callResult >= 0
  )
    resultRuleIdx = root.callResult;
  else if (
    root?.kind === "function" &&
    root.result !== undefined &&
    root.result >= 0
  )
    resultRuleIdx = root.result;
  let internalCall: ObjectCall<unknown> | undefined = undefined;
  if (isCallableObject<ScriptPropertyKey, unknown>(target)) {
    const resIdx = resultRuleIdx;
    internalCall = (
      receiver: unknown,
      arguments_: readonly unknown[],
    ): unknown => {
      const completed = callObject<ScriptPropertyKey, unknown>(
        target,
        receiver,
        arguments_,
        undefined,
      );
      if (completed.error !== "none") reject(realm, "Value is not a function");
      if (resIdx >= 0) {
        return projectPropertyContract(
          completed.value,
          subSchema(schema, resIdx),
          realm,
          false,
        );
      }
      return completed.value;
    };
  }
  let internalConstruct: ObjectConstruct<unknown> | undefined = undefined;
  if (target.internalRareSlots?.internalConstruct !== undefined) {
    internalConstruct = (
      arguments_: readonly unknown[],
      newTarget: unknown,
    ): unknown => {
      const ntObj = viewObjectValue(newTarget, realm.objectPrototype);
      const unwrappedObj =
        ntObj === undefined
          ? undefined
          : unwrapContractView<ScriptPropertyKey, unknown>(ntObj);
      const unwrappedVal =
        unwrappedObj === undefined ? newTarget : unwrappedObj;
      const completed = constructObject<ScriptPropertyKey, unknown>(
        target,
        arguments_,
        { object: unwrappedObj, value: unwrappedVal },
        undefined,
      );
      if (completed.error !== "none")
        reject(realm, "Value is not a constructor");
      return completed.value;
    };
  }
  const view = createContractViewObject<ScriptPropertyKey, unknown>(
    target,
    schema,
    getContractViewMethods(),
    internalCall,
    internalConstruct,
  );
  return view;
}

function schemaNeedsContractView(schema: ObjectShapeContract): boolean {
  const cached = schema.needsContractView;
  if (cached !== undefined) return cached;
  let needed = false;
  const root = schema.types[schema.root];
  if (root !== undefined) {
    if (root.kind === "object") needed = true;
    else if (
      root.kind === "function" &&
      root.result !== undefined &&
      root.result >= 0
    )
      needed = true;
    else if (root.kind === "union") {
      const members = root.members;
      for (let i = 0; i < members.length; i++) {
        const m = members[i];
        if (m === undefined) continue;
        const mRule = schema.types[m];
        if (
          mRule?.kind === "object" ||
          (mRule?.kind === "function" &&
            mRule.result !== undefined &&
            mRule.result >= 0)
        ) {
          needed = true;
          break;
        }
      }
    }
  }
  schema.needsContractView = needed;
  return needed;
}

function wrapIfContractViewNeeded(
  value: unknown,
  declaredSchema: ObjectShapeContract,
  realm: ErrorRealm,
): unknown {
  if (!schemaNeedsContractView(declaredSchema)) return value;
  const rawObj = viewObjectValue(value, realm.objectPrototype);
  if (rawObj === undefined) return value;
  if ((rawObj.internalFlags & objectFlagContractView) !== 0) {
    const existing =
      rawObj.internalRareSlots?.internalColdSlots?.internalContractView?.schema;
    if (
      existing !== undefined &&
      (existing === declaredSchema || sameSchema(existing, declaredSchema))
    )
      return value;
  }
  return createContractView(rawObj, declaredSchema, realm);
}

/** Validate the live result of a property read without enrolling its receiver. */
export function projectPropertyContract(
  value: unknown,
  schema: ObjectShapeContract,
  realm: ErrorRealm,
  enroll: boolean = false,
  enrollReadonly: boolean = true,
): unknown {
  const ignoreReadonly = !enroll || !enrollReadonly;
  const activeSchema = ignoreReadonly
    ? (schema.mutableVariant ?? mutableSchema(schema))
    : schema;
  if (typeof value === "object" && value !== null) {
    const maybeView = viewObjectValue(value, realm.objectPrototype);
    if (
      maybeView !== undefined &&
      (maybeView.internalFlags & objectFlagContractView) !== 0
    ) {
      const srcSchema =
        maybeView.internalRareSlots?.internalColdSlots?.internalContractView
          ?.schema;
      if (
        srcSchema !== undefined &&
        !isDeclaredSchemaAssignableTo(srcSchema, activeSchema)
      ) {
        rejectValueContract(realm, value, activeSchema);
      }
    }
  }
  const root = activeSchema.types[activeSchema.root];
  if (root !== undefined) {
    if (root.kind === "unknown") return value;
    if (root.kind === "boolean") {
      if (typeof value !== "boolean")
        rejectValueContract(realm, value, activeSchema);
      return value;
    }
    if (root.kind === "number") {
      if (typeof value !== "number")
        rejectValueContract(realm, value, activeSchema);
      return value;
    }
    if (root.kind === "string") {
      if (typeof value !== "string")
        rejectValueContract(realm, value, activeSchema);
      return value;
    }
    if (root.kind === "null") {
      if (value !== null) rejectValueContract(realm, value, activeSchema);
      return value;
    }
    if (root.kind === "undefined") {
      if (value !== undefined) rejectValueContract(realm, value, activeSchema);
      return value;
    }
    if (root.kind === "literal") {
      if (value !== root.value) rejectValueContract(realm, value, activeSchema);
      return value;
    }
    if (root.kind === "function") {
      const obj = viewObjectValue(value, realm.objectPrototype);
      if (
        obj === undefined ||
        !isCallableObject<ScriptPropertyKey, unknown>(obj)
      )
        rejectValueContract(realm, value, activeSchema);
      return wrapIfContractViewNeeded(value, schema, realm);
    }
    if (root.kind === "builtin-instance") {
      const obj = viewObjectValue(value, realm.objectPrototype);
      if (obj === undefined || !matchesBuiltinInstance(obj, root.name, realm))
        rejectValueContract(realm, value, activeSchema);
      return value;
    }
    if (root.kind === "instance") {
      const obj = viewObjectValue(value, realm.objectPrototype);
      if (obj === undefined || !matchesInstanceTarget(obj, root.target, realm))
        rejectValueContract(realm, value, activeSchema);
      return value;
    }
    if (
      root.kind === "object" ||
      root.kind === "array-elements" ||
      root.kind === "tuple" ||
      root.kind === "map" ||
      root.kind === "set"
    ) {
      const rawObj = viewObjectValue(value, realm.objectPrototype);
      if (rawObj !== undefined) {
        const obj = unwrapProxyTarget(rawObj);
        if (obj === undefined) rejectValueContract(realm, value, activeSchema);
        if (attached(obj, activeSchema, ignoreReadonly))
          return wrapIfContractViewNeeded(value, schema, realm);
        if (!enroll) {
          if (isObservedValid(obj, activeSchema, false))
            return wrapIfContractViewNeeded(value, schema, realm);
          if (root.kind === "set") {
            const setData = exoticSlots(obj).internalSetData;
            if (setData !== undefined && setData.size <= 32) {
              const elemRule = activeSchema.types[root.element];
              if (
                elemRule !== undefined &&
                (elemRule.kind === "string" ||
                  elemRule.kind === "number" ||
                  elemRule.kind === "boolean")
              ) {
                if (setData.numDirty) syncScriptMapNumbers(setData);
                const expected = elemRule.kind;
                let entry = setData.head;
                while (entry !== undefined) {
                  if (typeof entry.key !== expected)
                    rejectValueContract(realm, entry.key, activeSchema);
                  entry = entry.next;
                }
                return value;
              }
            }
          }
        }
      }
    }
    if (root.kind === "union") {
      const mask = ensureUnionMetadata(activeSchema, root.members);
      if (value === undefined) {
        if ((mask & 16) !== 0) return value;
        if (activeSchema.unionPrimitiveOnly)
          rejectValueContract(realm, value, activeSchema);
      } else if (
        typeof value === "number" ||
        typeof value === "string" ||
        typeof value === "boolean"
      ) {
        if (
          (typeof value === "number" && (mask & 1) !== 0) ||
          (typeof value === "string" && (mask & 2) !== 0) ||
          (typeof value === "boolean" && (mask & 4) !== 0)
        )
          return value;
        if (activeSchema.unionHasLiterals) {
          const members = root.members;
          const types = activeSchema.types;
          for (let i = 0; i < members.length; i++) {
            const memberIndex = members[i];
            if (memberIndex === undefined) continue;
            const m = types[memberIndex];
            if (m?.kind === "literal" && m.value === value) return value;
          }
        }
        if (activeSchema.unionPrimitiveOnly)
          rejectValueContract(realm, value, activeSchema);
      } else if (value === null) {
        if ((mask & 8) !== 0) return value;
        if (activeSchema.unionPrimitiveOnly)
          rejectValueContract(realm, value, activeSchema);
      } else {
        if (activeSchema.unionPrimitiveOnly)
          rejectValueContract(realm, value, activeSchema);
        const objMember = activeSchema.unionObjectMember;
        if (objMember !== undefined) {
          const rawObj = viewObjectValue(value, realm.objectPrototype);
          if (rawObj !== undefined) {
            const obj = unwrapProxyTarget(rawObj);
            if (obj !== undefined) {
              if (attached(obj, objMember, ignoreReadonly))
                return wrapIfContractViewNeeded(value, schema, realm);
              if (!enroll && isObservedValid(obj, objMember, false))
                return wrapIfContractViewNeeded(value, schema, realm);
            }
          }
        } else if (root.members.length >= 2) {
          const rawObj = viewObjectValue(value, realm.objectPrototype);
          if (rawObj !== undefined) {
            const obj = unwrapProxyTarget(rawObj);
            if (
              obj !== undefined &&
              (obj.internalRareSlots?.internalColdSlots
                ?.internalPropertyContract !== undefined ||
                (!enroll &&
                  (obj.internalFlags & objectFlagContractObserved) !== 0))
            ) {
              if (root.members.length <= 4) {
                const cold = obj.internalRareSlots?.internalColdSlots;
                const contract =
                  cold === undefined
                    ? undefined
                    : cold.internalPropertyContract;
                const singleExisting =
                  contract !== undefined && contract.schemas.length === 1
                    ? contract.schemas[0]
                    : undefined;
                const singleId =
                  singleExisting === undefined
                    ? 0
                    : (singleExisting.canonicalId ??
                      ensureSchemaId(singleExisting));
                const singleMut =
                  singleExisting !== undefined && ignoreReadonly
                    ? (singleExisting.mutableVariant ??
                      mutableSchema(singleExisting))
                    : undefined;
                const singleMutId =
                  singleMut === undefined
                    ? 0
                    : (singleMut.canonicalId ?? ensureSchemaId(singleMut));
                const obsValid =
                  !enroll &&
                  (obj.internalFlags & objectFlagContractObserved) !== 0 &&
                  cold !== undefined &&
                  cold.internalValidatedEpoch ===
                    contractObservationEpoch.value;
                const obs0 =
                  obsValid && cold !== undefined
                    ? cold.internalValidatedSchema0
                    : 0;
                const obs1 =
                  obsValid && cold !== undefined
                    ? cold.internalValidatedSchema1
                    : 0;
                const members = root.members;
                const types = activeSchema.types;
                for (let i = 0; i < members.length; i++) {
                  const member = members[i];
                  if (member === undefined) continue;
                  const mRule = types[member];
                  if (mRule === undefined) continue;
                  if (mRule.kind === "union") {
                    if (
                      matchesUnionMemberFast(
                        activeSchema,
                        member,
                        obj,
                        contract,
                        singleExisting,
                        singleId,
                        singleMut,
                        singleMutId,
                        ignoreReadonly,
                        obsValid,
                        obs0,
                        obs1,
                      )
                    )
                      return wrapIfContractViewNeeded(value, schema, realm);
                    continue;
                  }
                  if (
                    mRule.kind !== "object" &&
                    mRule.kind !== "array-elements" &&
                    mRule.kind !== "tuple" &&
                    mRule.kind !== "map" &&
                    mRule.kind !== "set"
                  )
                    continue;
                  const memberSchema = subSchema(activeSchema, member);
                  if (singleExisting !== undefined) {
                    if (
                      singleExisting === memberSchema ||
                      singleMut === memberSchema
                    )
                      return wrapIfContractViewNeeded(value, schema, realm);
                    const mId =
                      memberSchema.canonicalId ?? ensureSchemaId(memberSchema);
                    if (
                      singleId === mId ||
                      (ignoreReadonly && singleMutId === mId)
                    )
                      return wrapIfContractViewNeeded(value, schema, realm);
                  } else if (
                    contract !== undefined &&
                    attached(obj, memberSchema, ignoreReadonly)
                  )
                    return wrapIfContractViewNeeded(value, schema, realm);
                  if (obsValid) {
                    const mId =
                      memberSchema.canonicalId ?? ensureSchemaId(memberSchema);
                    if (obs0 === mId || obs1 === mId)
                      return wrapIfContractViewNeeded(value, schema, realm);
                  }
                }
              } else {
                const disc = unionDiscriminantFor(
                  activeSchema,
                  activeSchema.root,
                  root.members,
                );
                if (disc.fieldName !== "") {
                  const tagVal = readOwnDiscriminant(obj, disc.fieldName);
                  if (
                    typeof tagVal === "string" ||
                    typeof tagVal === "number" ||
                    typeof tagVal === "boolean"
                  ) {
                    const bucket = disc.byLiteral.get(tagVal);
                    if (bucket !== undefined) {
                      for (let i = 0; i < bucket.length; i++) {
                        const member = bucket[i];
                        if (member !== undefined) {
                          const memberSchema = subSchema(activeSchema, member);
                          if (
                            attached(obj, memberSchema, ignoreReadonly) ||
                            (!enroll &&
                              isObservedValid(obj, memberSchema, false))
                          )
                            return wrapIfContractViewNeeded(
                              value,
                              schema,
                              realm,
                            );
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  const pending = acquirePending(ignoreReadonly, !enroll);
  try {
    if (!validateValue(value, activeSchema, activeSchema.root, pending, realm))
      rejectValueContract(realm, value, activeSchema);
    if (pending.objects.length > 0) {
      if (enroll) commit(pending, realm);
      else commitObserved(pending);
    }
  } finally {
    releasePending(pending);
  }
  return wrapIfContractViewNeeded(value, schema, realm);
}

export function acceptsPropertyContractValue(
  value: unknown,
  schema: ObjectShapeContract,
  realm: ErrorRealm,
  enroll: boolean = false,
): boolean {
  const pending = acquirePending();
  try {
    if (!validateValue(value, schema, schema.root, pending, realm))
      return false;
    if (enroll && pending.objects.length > 0) commit(pending, realm);
    return true;
  } finally {
    releasePending(pending);
  }
}
