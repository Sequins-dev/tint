import { createByteStorage } from "../bytes/index.ts";
import {
  getIteratorFromMethod,
  iteratorStepValue,
} from "../iterators/index.ts";
import { createScriptIteratorHooks } from "./iteration.ts";
import { constructTypedArrayResult } from "./typed-array-result.ts";
import { toObjectValue } from "./boxing.ts";
import { lengthOfArrayLike } from "./array-like.ts";
import { storeTypedArrayElement } from "./typed-array-construction.ts";
import { copyTypedArrayElements } from "./typed-array-storage.ts";
import {
  readTypedArrayElement,
  typedArrayElementWidth,
  typedArrayWindow,
  writeTypedArrayNumber,
  type TypedArrayData,
  type TypedArrayElementKind,
} from "./typed-array-data.ts";
import type { BufferStorageWindow } from "./buffer-storage.ts";
import { viewObjectValue, getObjectValueProperty } from "./values.ts";
import {
  exoticSlots,
  getOwnProperty,
  getProperty,
  type OrdinaryObject,
  type ObjectHooks,
} from "./operations.ts";
import { wellKnownSymbol, type ScriptPropertyKey } from "./symbols.ts";
import { builtinFunction, builtinProperty } from "./intrinsics.ts";
import {
  createRuntimeError,
  rejectUnsupportedExecution,
  type ErrorRealm,
} from "./errors.ts";
function requireConstructor(
  value: unknown,
  realm: ErrorRealm,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const object = viewObjectValue(value, realm.objectPrototype);
  if (
    object === undefined ||
    object.internalRareSlots?.internalConstruct === undefined
  )
    throw createRuntimeError(realm, "type");
  return object;
}
function isBigIntKind(kind: TypedArrayElementKind): boolean {
  return kind === "BigInt64" || kind === "BigUint64";
}
function isIntrinsicTypedArrayConstructor(
  constructor: OrdinaryObject<ScriptPropertyKey, unknown>,
  intrinsicConstructors: readonly OrdinaryObject<ScriptPropertyKey, unknown>[],
): boolean {
  for (let i = 0; i < intrinsicConstructors.length; i++)
    if (intrinsicConstructors[i] === constructor) return true;
  return false;
}
function unmodifiedTypedArrayIterator(
  method: unknown,
  realm: ErrorRealm,
): boolean {
  if (
    realm.typedArrayValues === undefined ||
    realm.arrayIteratorNext === undefined ||
    method !== realm.typedArrayValues
  )
    return false;
  const next = getOwnProperty<ScriptPropertyKey, unknown>(
    realm.arrayIteratorPrototype,
    "next",
  );
  return (
    next !== undefined &&
    next.get === undefined &&
    next.set === undefined &&
    next.value === realm.arrayIteratorNext
  );
}
function snapshotTypedArrayData(
  sourceData: TypedArrayData,
  length: number,
  realm: ErrorRealm,
): TypedArrayData {
  const width = typedArrayElementWidth(sourceData.kind);
  const byteLength = length * width;
  const allocated = createByteStorage(
    byteLength,
    byteLength,
    false,
    realm.bufferMaxBytes,
    realm.bufferAllocator,
  );
  if (!allocated.ok) throw createRuntimeError(realm, "range");
  const snapshot: TypedArrayData = {
    buffer: sourceData.buffer,
    storage: allocated.value,
    byteOffset: 0,
    length,
    kind: sourceData.kind,
    endian: sourceData.endian,
  };
  copyTypedArrayElements(sourceData, snapshot, 0, 0, length, true);
  return snapshot;
}
function copyFromTypedArrayData(
  sourceData: TypedArrayData,
  sourceWindow: BufferStorageWindow,
  targetData: TypedArrayData,
  length: number,
  realm: ErrorRealm,
): void {
  if (length === 0) return;
  const sourceBigInt = isBigIntKind(sourceData.kind),
    targetBigInt = isBigIntKind(targetData.kind);
  if (
    targetData.kind === sourceData.kind ||
    (sourceBigInt && targetBigInt && sourceData.endian === targetData.endian)
  ) {
    copyTypedArrayElements(sourceData, targetData, 0, 0, length, true);
    return;
  }
  if (sourceBigInt !== targetBigInt) throw createRuntimeError(realm, "type");
  const targetWindow = typedArrayWindow(targetData, "write");
  if (targetWindow === undefined || targetWindow.length < length)
    throw "TYPED_ARRAY_COPY_WINDOW_INVARIANT";
  for (let i = 0; i < length; i++) {
    const value = readTypedArrayElement(sourceData, i, sourceWindow);
    if (typeof value !== "number") throw "TYPED_ARRAY_NUMERIC_READ_INVARIANT";
    writeTypedArrayNumber(targetData, i, value, targetWindow);
  }
}
export function installTypedArrayStatic(
  constructor: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  intrinsicConstructors: readonly OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >[] = [],
): void {
  builtinProperty(
    constructor,
    "of",
    builtinFunction(
      realm.functionPrototype,
      "of",
      0,
      (receiver, args): unknown => {
        const target = constructTypedArrayResult(
          requireConstructor(receiver, realm),
          [args.length],
          realm,
          "write",
        );
        for (let i = 0; i < args.length; i++)
          storeTypedArrayElement(target, i, args[i], hooks);
        return target;
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(
    constructor,
    "from",
    builtinFunction(
      realm.functionPrototype,
      "from",
      1,
      (receiver, args): unknown => {
        const selected = requireConstructor(receiver, realm),
          source = args[0],
          mapper = args[1];
        if (mapper !== undefined) {
          const callable = viewObjectValue(mapper, realm.objectPrototype);
          if (
            callable === undefined ||
            callable.internalRareSlots?.internalCall === undefined
          )
            throw createRuntimeError(realm, "type");
        }
        const lookup = getObjectValueProperty(
          source,
          wellKnownSymbol(realm.symbolRegistry, "iterator"),
          hooks,
          realm,
        );
        if (lookup.error === "unsupported")
          return rejectUnsupportedExecution(realm);
        if (lookup.error !== "none") throw createRuntimeError(realm, "type");
        const method = lookup.value;
        if (method !== undefined && method !== null) {
          const sourceObject = viewObjectValue(source, realm.objectPrototype);
          const sourceData =
            sourceObject === undefined
              ? undefined
              : exoticSlots(sourceObject).internalTypedArrayData;
          if (
            sourceData !== undefined &&
            unmodifiedTypedArrayIterator(method, realm)
          ) {
            const sourceWindow = typedArrayWindow(sourceData);
            if (sourceWindow === undefined)
              throw createRuntimeError(realm, "type");
            const len = sourceWindow.length;
            if (
              mapper === undefined &&
              isIntrinsicTypedArrayConstructor(selected, intrinsicConstructors)
            ) {
              const target = constructTypedArrayResult(
                selected,
                [len],
                realm,
                "write",
              );
              const targetData = exoticSlots(target).internalTypedArrayData;
              if (targetData === undefined)
                throw "TYPED_ARRAY_INITIALIZE_INVARIANT";
              copyFromTypedArrayData(
                sourceData,
                sourceWindow,
                targetData,
                len,
                realm,
              );
              return target;
            }
            const snapshot =
              len === 0
                ? undefined
                : snapshotTypedArrayData(sourceData, len, realm);
            const target = constructTypedArrayResult(
              selected,
              [len],
              realm,
              "write",
            );
            if (snapshot === undefined) return target;
            const snapWindow = typedArrayWindow(snapshot);
            if (snapWindow === undefined)
              throw "TYPED_ARRAY_SNAPSHOT_INVARIANT";
            if (mapper === undefined) {
              const targetData = exoticSlots(target).internalTypedArrayData;
              if (targetData === undefined)
                throw "TYPED_ARRAY_INITIALIZE_INVARIANT";
              copyFromTypedArrayData(
                snapshot,
                snapWindow,
                targetData,
                len,
                realm,
              );
              return target;
            }
            for (let i = 0; i < len; i++) {
              const value = hooks.call(mapper, args[2], [
                readTypedArrayElement(snapshot, i, snapWindow),
                i,
              ]);
              storeTypedArrayElement(target, i, value, hooks);
            }
            return target;
          }
          const iteratorHooks = createScriptIteratorHooks(realm, hooks);
          const iterator = getIteratorFromMethod<unknown>(
              source,
              method,
              iteratorHooks,
            ),
            values: unknown[] = [];
          while (true) {
            const step = iteratorStepValue<unknown>(iterator, iteratorHooks);
            if (step.done) break;
            values.push(step.value);
          }
          const target = constructTypedArrayResult(
            selected,
            [values.length],
            realm,
            "write",
          );
          for (let i = 0; i < values.length; i++) {
            const value =
              mapper === undefined
                ? values[i]
                : hooks.call(mapper, args[2], [values[i], i]);
            storeTypedArrayElement(target, i, value, hooks);
          }
          return target;
        }
        const object = toObjectValue(source, realm, hooks),
          length = lengthOfArrayLike(object, realm, hooks),
          target = constructTypedArrayResult(
            selected,
            [length],
            realm,
            "write",
          );
        for (let i = 0; i < length; i++) {
          const value = getProperty<ScriptPropertyKey, unknown>(
            object,
            String(i),
            object,
            hooks,
          );
          storeTypedArrayElement(
            target,
            i,
            mapper === undefined
              ? value
              : hooks.call(mapper, args[2], [value, i]),
            hooks,
          );
        }
        return target;
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
}
