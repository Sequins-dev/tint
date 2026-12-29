import {
  allocGeneralRefs,
  arrayElementCount,
  clearGeneralRef,
  compactArrayElements,
  copyGeneralRefs,
  ensureGeneralNumbers,
  firstCapacity,
  maximumCapacity,
  noGeneralRefs,
  noGeneralTags,
  noNumbers,
  readGeneralSlot,
  reserveGeneral,
  reserveNumbers,
  truncateArrayElements,
  writeArrayElement,
  writeGeneralSlot,
  type ArrayElements,
} from "./array-elements.ts";
import {
  allocOrdinaryObject0,
  getOwnProperty,
  noteObservedObjectMutation,
  objectFlagContractObserved,
  objectPrototype,
  objectFlagDictionary,
  objectFlagExtensible,
  objectFlagsPackedArray0,
  objectFlagUsedAsPrototype,
  propertyEpoch,
  restoreObservedPackedArray,
  type OrdinaryObject,
  type PropertyWriteContract,
} from "./operations.ts";
import { wellKnownSymbol, type ScriptPropertyKey } from "./symbols.ts";
import type { ErrorRealm } from "./errors.ts";
import { viewTypeofObject } from "./values.ts";

// Indices above this are not array indices or would push length past 2^32 - 1.
const lastAppendIndex = 4294967294;
// Largest Float64Array / ReferenceVector extent below the native allocator's aligned uint32 bound.
const maxNumberCapacity = maximumCapacity;
// First grown capacity when pushing into an empty array (`[]`).
const firstPushCapacity = 8;
// Small arrays stay in zero-offset mode on shift so inline indexed reads and
// scriptArrayPushFast keep hitting; larger queues switch to O(1) head-offset mode.
const queueShiftThreshold = 16;

function hasCleanArrayPushPrototypes(realm: ErrorRealm): boolean {
  const epoch = propertyEpoch.propertyEpochTick;
  if (realm.cleanArrayPushEpoch === epoch) return true;
  const arrayPrototype = realm.arrayPrototype;
  const inherited = arrayPrototype.internalArrayElements;
  if (
    inherited === undefined ||
    inherited.generalCount !== 0 ||
    inherited.numberCount !== 0 ||
    inherited.queueCount !== 0
  )
    return false;
  const objProto = objectPrototype<ScriptPropertyKey, unknown>(arrayPrototype);
  if (
    objProto === undefined ||
    objProto !== realm.objectPrototype ||
    (objProto.internalFlags & objectFlagDictionary) !== 0
  )
    return false;
  realm.cleanArrayPushEpoch = epoch;
  return true;
}

function hasCleanArraySpecies(realm: ErrorRealm): boolean {
  const ctor = realm.arrayConstructor;
  const speciesGetter = realm.arraySpeciesGetter;
  if (ctor === undefined || speciesGetter === undefined) return false;
  const epoch = propertyEpoch.propertyEpochTick;
  const ctorRare = ctor.internalRareSlots;
  const ctorEpoch = ctorRare === undefined ? 0 : ctorRare.internalPropertyEpoch;
  if (
    realm.cleanArraySpeciesEpoch === epoch &&
    realm.cleanArraySpeciesCtorEpoch === ctorEpoch
  )
    return true;
  if ((realm.arrayPrototype.internalFlags & objectFlagUsedAsPrototype) === 0)
    return false;
  const ctorDesc = getOwnProperty<ScriptPropertyKey, unknown>(
    realm.arrayPrototype,
    "constructor",
  );
  if (ctorDesc === undefined || ctorDesc.accessor || ctorDesc.value !== ctor)
    return false;
  const speciesDesc = getOwnProperty<ScriptPropertyKey, unknown>(
    ctor,
    wellKnownSymbol(realm.symbolRegistry, "species"),
  );
  if (
    speciesDesc === undefined ||
    !speciesDesc.accessor ||
    speciesDesc.get !== speciesGetter
  )
    return false;
  realm.cleanArraySpeciesEpoch = epoch;
  realm.cleanArraySpeciesCtorEpoch = ctorEpoch;
  return true;
}

function createPackedArrayObject(
  realm: ErrorRealm,
  elements: ArrayElements<ScriptPropertyKey, unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  return allocOrdinaryObject0(
    realm.arrayChildShape,
    objectFlagsPackedArray0,
    elements,
    realm.arrayRareSlots,
  );
}

function resetElementsEmpty(
  elements: ArrayElements<ScriptPropertyKey, unknown>,
): void {
  elements.numberCount = 0;
  elements.generalCount = 0;
  elements.queueHead = 0;
  elements.queueCount = 0;
  elements.queueMode = 0;
  elements.generalTags = noGeneralTags;
  elements.generalRefs = noGeneralRefs;
  elements.numbers = noNumbers;
  elements.length = 0;
}

function grownCapacity(current: number, required: number): number {
  let capacity = current < firstCapacity ? firstCapacity : current;
  while (capacity < required)
    capacity = capacity > maximumCapacity / 2 ? maximumCapacity : capacity * 2;
  return capacity;
}

function allArgsAreNumbers(
  args: readonly unknown[],
  start: number,
  count: number,
): boolean {
  for (let i = 0; i < count; i++) {
    if (typeof args[start + i] !== "number") return false;
  }
  return true;
}

function writeGeneralChecked(
  elements: ArrayElements<ScriptPropertyKey, unknown>,
  index: number,
  value: unknown,
): void {
  if (
    !writeGeneralSlot(
      elements.generalTags,
      elements.generalRefs,
      elements.numbers,
      index,
      value,
    )
  ) {
    ensureGeneralNumbers<ScriptPropertyKey, unknown>(elements);
    if (
      !writeGeneralSlot(
        elements.generalTags,
        elements.generalRefs,
        elements.numbers,
        index,
        value,
      )
    )
      throw "ARRAY_ELEMENTS_INVARIANT";
  }
}

function slicePackedElements(
  elements: ArrayElements<ScriptPropertyKey, unknown>,
  start: number,
  sliceLen: number,
  realm: ErrorRealm,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  if (sliceLen === 0)
    return createPackedArrayObject(realm, {
      keys: realm.arrayHooks,
      undefinedValue: undefined,
      numberCount: 0,
      numbers: noNumbers,
      generalCount: 0,
      generalTags: noGeneralTags,
      generalRefs: noGeneralRefs,
      length: 0,
      lengthWritable: true,
      queueHead: 0,
      queueCount: 0,
      queueMode: 0,
    });
  const capacity = sliceLen < firstCapacity ? firstCapacity : sliceLen;
  const base = elements.queueHead + start;
  if (elements.generalCount === 0 && elements.queueMode !== 2) {
    const outNums = new Float64Array(capacity);
    outNums.set(elements.numbers.subarray(base, base + sliceLen), 0);
    return createPackedArrayObject(realm, {
      keys: realm.arrayHooks,
      undefinedValue: undefined,
      numberCount: sliceLen,
      numbers: outNums,
      generalCount: 0,
      generalTags: noGeneralTags,
      generalRefs: noGeneralRefs,
      length: sliceLen,
      lengthWritable: true,
      queueHead: 0,
      queueCount: 0,
      queueMode: 0,
    });
  }
  const outTags = new Uint8Array(capacity);
  const outRefs = allocGeneralRefs(capacity);
  const srcTags = elements.generalTags;
  const srcRefs = elements.generalRefs;
  const srcNums = elements.numbers;
  let outNums = noNumbers;
  if (base === 0) {
    outTags.set(srcTags.subarray(0, sliceLen), 0);
    copyGeneralRefs(srcRefs, outRefs, sliceLen);
    if (srcNums.length > 0) {
      outNums = new Float64Array(capacity);
      outNums.set(srcNums.subarray(0, sliceLen), 0);
    }
  } else {
    if (srcNums.length > 0) outNums = new Float64Array(capacity);
    for (let i = 0; i < sliceLen; i++) {
      if (
        !writeGeneralSlot(
          outTags,
          outRefs,
          outNums,
          i,
          readGeneralSlot(srcTags, srcRefs, srcNums, base + i),
        )
      )
        throw "ARRAY_ELEMENTS_INVARIANT";
    }
  }
  return createPackedArrayObject(realm, {
    keys: realm.arrayHooks,
    undefinedValue: undefined,
    numberCount: 0,
    numbers: outNums,
    generalCount: sliceLen,
    generalTags: outTags,
    generalRefs: outRefs,
    length: sliceLen,
    lengthWritable: true,
    queueHead: 0,
    queueCount: 0,
    queueMode: 0,
  });
}

/** Append `value` as element `count` of a packed array when [[Set]] there can
 * only create that element: the array is extensible, its prototype is the
 * realm's Array.prototype with no elements, and that prototype's is the
 * realm's Object.prototype in fast mode (an index key moves an ordinary object
 * to dictionary mode), so no object on the chain has the index or intercepts
 * it. When `allowPreallocated` is false (Array.prototype.push), `length` must
 * equal `count` and be writable, and grows by 1; when true (indexed assignment
 * `a[count] = value`), `count < length` is also accepted and leaves `length`
 * unchanged. Otherwise nothing changes and the caller takes the ordinary path. */
export function appendPackedElement(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  value: unknown,
  realm: ErrorRealm,
  allowPreallocated: boolean = false,
): boolean {
  if ((object.internalFlags & objectFlagExtensible) === 0) return false;
  let elements = object.internalArrayElements;
  let contract: PropertyWriteContract<ScriptPropertyKey, unknown> | undefined =
    undefined;
  let observedOnly = false;
  if (elements === undefined) {
    const rare = object.internalRareSlots;
    const contracted =
      rare === undefined
        ? undefined
        : rare.internalColdSlots?.internalContractedElements;
    if (contracted === undefined) return false;
    contract =
      rare === undefined
        ? undefined
        : rare.internalColdSlots?.internalPropertyContract;
    if (contract !== undefined && contract.beforeElementWrite === undefined)
      return false;
    observedOnly = contract === undefined;
    elements = contracted;
  }
  const count = arrayElementCount<ScriptPropertyKey, unknown>(elements);
  const growing = elements.length === count;
  if (growing) {
    if (!elements.lengthWritable || count > lastAppendIndex) return false;
  } else if (!allowPreallocated || count >= elements.length) {
    return false;
  }
  const arrayPrototype = objectPrototype<ScriptPropertyKey, unknown>(object);
  if (arrayPrototype === undefined || arrayPrototype !== realm.arrayPrototype)
    return false;
  if (!hasCleanArrayPushPrototypes(realm)) return false;
  if (contract !== undefined) {
    const check = contract.beforeElementWrite;
    if (check === undefined) return false;
    check(value);
  }
  writeArrayElement<ScriptPropertyKey, unknown>(elements, count, value);
  if (growing) elements.length = count + 1;
  if (observedOnly) {
    restoreObservedPackedArray<ScriptPropertyKey, unknown>(object);
  } else if ((object.internalFlags & objectFlagContractObserved) !== 0) {
    noteObservedObjectMutation<ScriptPropertyKey, unknown>(object);
  }
  if ((object.internalFlags & objectFlagUsedAsPrototype) !== 0)
    propertyEpoch.propertyEpochTick++;
  return true;
}

/** Pop the last element of a dense packed array (writable `length === count`)
 * without property-key conversion or prototype traversal. Returns
 * `realm.arrayPopMiss` when the fast path does not apply, leaving the object
 * unchanged. */
export function popPackedElement(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
): unknown {
  const elements = object.internalArrayElements;
  if (elements === undefined || !elements.lengthWritable)
    return realm.arrayPopMiss;
  const mode = elements.queueMode;
  if (mode !== 0) {
    const qCount = elements.queueCount;
    if (elements.length !== qCount) return realm.arrayPopMiss;
    const last = elements.queueHead + qCount - 1;
    let result: unknown;
    if (mode === 1) {
      result = elements.numbers[last];
      if (result === undefined) throw "ARRAY_ELEMENTS_INVARIANT";
    } else {
      result = readGeneralSlot(
        elements.generalTags,
        elements.generalRefs,
        elements.numbers,
        last,
      );
      clearGeneralRef(elements.generalRefs, last);
    }
    const nextCount = qCount - 1;
    if (nextCount === 0) resetElementsEmpty(elements);
    else {
      elements.queueCount = nextCount;
      elements.length = nextCount;
    }
    return result;
  }
  const general = elements.generalCount;
  if (general === 0) {
    const count = elements.numberCount;
    if (elements.length !== count) return realm.arrayPopMiss;
    if (count === 0) return undefined;
    const last = count - 1;
    const result = elements.numbers[last];
    if (result === undefined) throw "ARRAY_ELEMENTS_INVARIANT";
    elements.numberCount = last;
    elements.length = last;
    return result;
  }
  if (elements.length !== general) return realm.arrayPopMiss;
  const last = general - 1;
  const result = readGeneralSlot(
    elements.generalTags,
    elements.generalRefs,
    elements.numbers,
    last,
  );
  truncateArrayElements<ScriptPropertyKey, unknown>(elements, last);
  elements.length = last;
  return result;
}

/** Shift the first element of a dense packed array (writable `length === count`)
 * without property-key conversion or prototype traversal. Small arrays shift
 * in place so zero-offset inline reads stay hot; larger arrays transition to
 * O(1) head-offset queue mode. Returns `realm.arrayPopMiss` when the fast path
 * does not apply, leaving the object unchanged. */
export function shiftPackedElement(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
): unknown {
  const elements = object.internalArrayElements;
  if (elements === undefined || !elements.lengthWritable)
    return realm.arrayPopMiss;
  const mode = elements.queueMode;
  if (mode !== 0) {
    const qCount = elements.queueCount;
    if (elements.length !== qCount) return realm.arrayPopMiss;
    const head = elements.queueHead;
    let result: unknown;
    if (mode === 1) {
      result = elements.numbers[head];
      if (result === undefined) throw "ARRAY_ELEMENTS_INVARIANT";
    } else {
      result = readGeneralSlot(
        elements.generalTags,
        elements.generalRefs,
        elements.numbers,
        head,
      );
      clearGeneralRef(elements.generalRefs, head);
    }
    const nextCount = qCount - 1;
    if (nextCount === 0) resetElementsEmpty(elements);
    else {
      elements.queueHead = head + 1;
      elements.queueCount = nextCount;
      elements.length = nextCount;
    }
    return result;
  }
  const general = elements.generalCount;
  if (general === 0) {
    const count = elements.numberCount;
    if (elements.length !== count) return realm.arrayPopMiss;
    if (count === 0) return undefined;
    const numbers = elements.numbers;
    const result = numbers[0];
    if (result === undefined) throw "ARRAY_ELEMENTS_INVARIANT";
    const nextCount = count - 1;
    elements.length = nextCount;
    if (nextCount === 0) {
      elements.numberCount = 0;
      return result;
    }
    if (nextCount <= queueShiftThreshold) {
      for (let i = 0; i < nextCount; i++) numbers[i] = numbers[i + 1] ?? 0;
      elements.numberCount = nextCount;
      return result;
    }
    elements.numberCount = 0;
    elements.queueHead = 1;
    elements.queueCount = nextCount;
    elements.queueMode = 1;
    return result;
  }
  if (elements.length !== general) return realm.arrayPopMiss;
  const tags = elements.generalTags;
  const refs = elements.generalRefs;
  const numbers = elements.numbers;
  const result = readGeneralSlot(tags, refs, numbers, 0);
  const nextCount = general - 1;
  if (nextCount === 0) {
    resetElementsEmpty(elements);
    return result;
  }
  elements.length = nextCount;
  if (nextCount <= queueShiftThreshold) {
    for (let i = 0; i < nextCount; i++) {
      if (
        !writeGeneralSlot(
          tags,
          refs,
          numbers,
          i,
          readGeneralSlot(tags, refs, numbers, i + 1),
        )
      )
        throw "ARRAY_ELEMENTS_INVARIANT";
    }
    clearGeneralRef(refs, nextCount);
    elements.generalCount = nextCount;
    return result;
  }
  clearGeneralRef(refs, 0);
  elements.generalCount = 0;
  elements.queueHead = 1;
  elements.queueCount = nextCount;
  elements.queueMode = 2;
  return result;
}

/** Slice `[start, end)` of a dense packed array with default `Array[@@species]`
 * directly into freshly allocated packed storage. Returns `undefined` when the
 * fast path does not apply, leaving the object unchanged. */
export function slicePackedArray(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  start: number,
  end: number,
  realm: ErrorRealm,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  const elements = object.internalArrayElements;
  if (
    elements === undefined ||
    object.internalShape !== realm.arrayChildShape ||
    !hasCleanArraySpecies(realm)
  )
    return undefined;
  const count = arrayElementCount<ScriptPropertyKey, unknown>(elements);
  if (elements.length !== count) return undefined;
  const sliceLen = end > start ? end - start : 0;
  if (sliceLen > maximumCapacity) return undefined;
  return slicePackedElements(elements, start, sliceLen, realm);
}

/** Prepend `args` to a dense packed array when nothing on the prototype chain
 * can observe the growth. Returns the new length, or `-1` with nothing changed. */
export function unshiftPackedElements(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  args: readonly unknown[],
  realm: ErrorRealm,
): number {
  const elements = object.internalArrayElements;
  if (elements === undefined || !elements.lengthWritable) return -1;
  const count = arrayElementCount<ScriptPropertyKey, unknown>(elements);
  if (elements.length !== count) return -1;
  const add = args.length;
  if (add === 0) return count;
  if ((object.internalFlags & objectFlagExtensible) === 0) return -1;
  const newLength = count + add;
  if (newLength > maximumCapacity) return -1;
  if (
    objectPrototype<ScriptPropertyKey, unknown>(object) !==
      realm.arrayPrototype ||
    !hasCleanArrayPushPrototypes(realm)
  )
    return -1;
  const mode = elements.queueMode;
  const isNumberMode = elements.generalCount === 0 && mode !== 2;
  if (isNumberMode && allArgsAreNumbers(args, 0, add)) {
    if (mode === 1 && elements.queueHead >= add) {
      const nextHead = elements.queueHead - add;
      const numbers = elements.numbers;
      for (let i = 0; i < add; i++) {
        const value = args[i];
        if (typeof value !== "number") throw "ARRAY_ELEMENTS_INVARIANT";
        numbers[nextHead + i] = value;
      }
      elements.queueHead = nextHead;
      elements.queueCount = newLength;
      elements.length = newLength;
      return newLength;
    }
    const oldNums = elements.numbers;
    const head = elements.queueHead;
    let targetNums: Float64Array;
    if (newLength <= oldNums.length) {
      targetNums = oldNums;
      if (count > 0) targetNums.set(oldNums.subarray(head, head + count), add);
    } else {
      targetNums = new Float64Array(grownCapacity(oldNums.length, newLength));
      if (count > 0) targetNums.set(oldNums.subarray(head, head + count), add);
      elements.numbers = targetNums;
    }
    for (let i = 0; i < add; i++) {
      const value = args[i];
      if (typeof value !== "number") throw "ARRAY_ELEMENTS_INVARIANT";
      targetNums[i] = value;
    }
    elements.queueHead = 0;
    elements.queueCount = 0;
    elements.queueMode = 0;
    elements.numberCount = newLength;
    elements.length = newLength;
    return newLength;
  }
  if (mode === 2 && elements.queueHead >= add) {
    const nextHead = elements.queueHead - add;
    for (let i = 0; i < add; i++)
      writeGeneralChecked(elements, nextHead + i, args[i]);
    elements.queueHead = nextHead;
    elements.queueCount = newLength;
    elements.length = newLength;
    return newLength;
  }
  if (isNumberMode) {
    const capacity = grownCapacity(elements.numbers.length, newLength);
    const tags = new Uint8Array(capacity);
    const refs = allocGeneralRefs(capacity);
    let numbers = count > 0 ? new Float64Array(capacity) : noNumbers;
    if (count > 0) {
      const head = elements.queueHead;
      numbers.set(elements.numbers.subarray(head, head + count), add);
      tags.fill(1, add, add + count);
    }
    for (let i = 0; i < add; i++) {
      if (!writeGeneralSlot(tags, refs, numbers, i, args[i])) {
        numbers = new Float64Array(capacity);
        if (!writeGeneralSlot(tags, refs, numbers, i, args[i]))
          throw "ARRAY_ELEMENTS_INVARIANT";
      }
    }
    elements.numberCount = 0;
    elements.queueHead = 0;
    elements.queueCount = 0;
    elements.queueMode = 0;
    elements.generalTags = tags;
    elements.generalRefs = refs;
    elements.numbers = numbers;
    elements.generalCount = newLength;
    elements.length = newLength;
    return newLength;
  }
  const oldTags = elements.generalTags;
  const oldRefs = elements.generalRefs;
  const oldNums = elements.numbers;
  if (mode === 0 && newLength <= oldTags.length) {
    for (let i = count - 1; i >= 0; i--) {
      if (
        !writeGeneralSlot(
          oldTags,
          oldRefs,
          oldNums,
          add + i,
          readGeneralSlot(oldTags, oldRefs, oldNums, i),
        )
      )
        throw "ARRAY_ELEMENTS_INVARIANT";
    }
    for (let i = 0; i < add; i++) writeGeneralChecked(elements, i, args[i]);
    elements.generalCount = newLength;
    elements.length = newLength;
    return newLength;
  }
  const capacity = grownCapacity(oldTags.length, newLength);
  const tags = new Uint8Array(capacity);
  const refs = allocGeneralRefs(capacity);
  let numbers = oldNums.length > 0 ? new Float64Array(capacity) : noNumbers;
  const head = elements.queueHead;
  for (let i = 0; i < count; i++) {
    if (
      !writeGeneralSlot(
        tags,
        refs,
        numbers,
        add + i,
        readGeneralSlot(oldTags, oldRefs, oldNums, head + i),
      )
    )
      throw "ARRAY_ELEMENTS_INVARIANT";
  }
  for (let i = 0; i < add; i++) {
    if (!writeGeneralSlot(tags, refs, numbers, i, args[i])) {
      numbers = new Float64Array(capacity);
      if (!writeGeneralSlot(tags, refs, numbers, i, args[i]))
        throw "ARRAY_ELEMENTS_INVARIANT";
    }
  }
  elements.queueHead = 0;
  elements.queueCount = 0;
  elements.queueMode = 0;
  elements.generalTags = tags;
  elements.generalRefs = refs;
  elements.numbers = numbers;
  elements.generalCount = newLength;
  elements.length = newLength;
  return newLength;
}

/** Splice a dense packed array with default `Array[@@species]`. The caller has
 * already coerced `start` and `deleted` and verified `elements.length` still
 * matches the pre-coercion `length`. Returns the deleted-elements array, or
 * `undefined` with nothing changed. */
export function splicePackedArray(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  start: number,
  deleted: number,
  args: readonly unknown[],
  itemCount: number,
  realm: ErrorRealm,
): OrdinaryObject<ScriptPropertyKey, unknown> | undefined {
  const elements = object.internalArrayElements;
  if (
    elements === undefined ||
    !elements.lengthWritable ||
    object.internalShape !== realm.arrayChildShape ||
    !hasCleanArraySpecies(realm)
  )
    return undefined;
  const count = arrayElementCount<ScriptPropertyKey, unknown>(elements);
  if (elements.length !== count) return undefined;
  const newLength = count - deleted + itemCount;
  if (deleted > maximumCapacity || newLength > maximumCapacity)
    return undefined;
  if (itemCount > deleted) {
    if (
      (object.internalFlags & objectFlagExtensible) === 0 ||
      !hasCleanArrayPushPrototypes(realm)
    )
      return undefined;
  }
  const result = slicePackedElements(elements, start, deleted, realm);
  if (deleted === 0 && itemCount === 0) return result;
  if (newLength === 0) {
    resetElementsEmpty(elements);
    return result;
  }
  // O(1) front drain when removing a prefix from a large packed array.
  if (start === 0 && itemCount === 0 && count > queueShiftThreshold) {
    const mode = elements.queueMode;
    if (mode === 0) {
      if (elements.generalCount === 0) {
        elements.numberCount = 0;
        elements.queueHead = deleted;
        elements.queueCount = newLength;
        elements.queueMode = 1;
        elements.length = newLength;
        return result;
      }
      const refs = elements.generalRefs;
      for (let i = 0; i < deleted; i++) clearGeneralRef(refs, i);
      elements.generalCount = 0;
      elements.queueHead = deleted;
      elements.queueCount = newLength;
      elements.queueMode = 2;
      elements.length = newLength;
      return result;
    }
    const head = elements.queueHead;
    if (mode === 2) {
      const refs = elements.generalRefs;
      for (let i = 0; i < deleted; i++) clearGeneralRef(refs, head + i);
    }
    elements.queueHead = head + deleted;
    elements.queueCount = newLength;
    elements.length = newLength;
    return result;
  }
  const isNumberMode = elements.generalCount === 0 && elements.queueMode !== 2;
  if (isNumberMode && allArgsAreNumbers(args, 2, itemCount)) {
    if (elements.queueMode === 1)
      compactArrayElements<ScriptPropertyKey, unknown>(elements);
    const nums = reserveNumbers<ScriptPropertyKey, unknown>(
      elements,
      newLength,
    );
    const tailCount = count - start - deleted;
    if (tailCount > 0 && itemCount !== deleted)
      nums.set(nums.subarray(start + deleted, count), start + itemCount);
    for (let i = 0; i < itemCount; i++) {
      const value = args[2 + i];
      if (typeof value !== "number") throw "ARRAY_ELEMENTS_INVARIANT";
      nums[start + i] = value;
    }
    elements.numberCount = newLength;
    elements.length = newLength;
    return result;
  }
  if (isNumberMode) {
    if (elements.queueMode === 1)
      compactArrayElements<ScriptPropertyKey, unknown>(elements);
    const required = newLength > count ? newLength : count;
    const capacity = grownCapacity(elements.numbers.length, required);
    const tags = new Uint8Array(capacity);
    const refs = allocGeneralRefs(capacity);
    let numbers = elements.numbers;
    if (count > 0) {
      if (numbers.length < capacity) {
        const grown = new Float64Array(capacity);
        grown.set(numbers.subarray(0, count), 0);
        numbers = grown;
      }
      tags.fill(1, 0, count);
    } else {
      numbers = noNumbers;
    }
    elements.numberCount = 0;
    elements.generalCount = count;
    elements.generalTags = tags;
    elements.generalRefs = refs;
    elements.numbers = numbers;
  } else {
    if (elements.queueMode === 2)
      compactArrayElements<ScriptPropertyKey, unknown>(elements);
    reserveGeneral<ScriptPropertyKey, unknown>(elements, newLength);
  }
  const tags = elements.generalTags;
  const refs = elements.generalRefs;
  const nums = elements.numbers;
  const tailCount = count - start - deleted;
  if (tailCount > 0) {
    if (itemCount < deleted) {
      for (let i = 0; i < tailCount; i++) {
        if (
          !writeGeneralSlot(
            tags,
            refs,
            nums,
            start + itemCount + i,
            readGeneralSlot(tags, refs, nums, start + deleted + i),
          )
        )
          throw "ARRAY_ELEMENTS_INVARIANT";
      }
    } else if (itemCount > deleted) {
      for (let i = tailCount - 1; i >= 0; i--) {
        if (
          !writeGeneralSlot(
            tags,
            refs,
            nums,
            start + itemCount + i,
            readGeneralSlot(tags, refs, nums, start + deleted + i),
          )
        )
          throw "ARRAY_ELEMENTS_INVARIANT";
      }
    }
  }
  if (newLength < count) {
    for (let i = newLength; i < count; i++) clearGeneralRef(refs, i);
  }
  for (let i = 0; i < itemCount; i++)
    writeGeneralChecked(elements, start + i, args[2 + i]);
  elements.generalCount = newLength;
  elements.length = newLength;
  return result;
}

/** Array.prototype.push's result for one item when it is a packed append
 * (see appendPackedElement), else -1 with nothing changed. Generated calls
 * of the realm's push use it before the ordinary call. */
export function scriptArrayPush(
  value: unknown,
  item: unknown,
  realm: ErrorRealm,
): number {
  const object = viewTypeofObject(value);
  if (object === undefined) return -1;
  const elements = object.internalArrayElements;
  if (elements === undefined) {
    if (appendPackedElement(object, item, realm)) {
      const next =
        object.internalArrayElements ??
        object.internalRareSlots?.internalColdSlots?.internalContractedElements;
      if (next !== undefined) return next.length;
    }
    return -1;
  }
  if (
    (object.internalFlags & objectFlagExtensible) === 0 ||
    !elements.lengthWritable
  )
    return -1;
  const arrayPrototype = objectPrototype<ScriptPropertyKey, unknown>(object);
  if (arrayPrototype === undefined || arrayPrototype !== realm.arrayPrototype)
    return -1;
  if (
    propertyEpoch.propertyEpochTick !== realm.cleanArrayPushEpoch &&
    !hasCleanArrayPushPrototypes(realm)
  )
    return -1;
  // Fast steady-state path: append a Number directly into existing or freshly
  // grown capacity without helper or hook closure dispatch.
  const general = elements.generalCount;
  if (general === 0 && typeof item === "number") {
    const count = elements.numberCount;
    if (elements.length === count) {
      let numbers = elements.numbers;
      if (count < numbers.length) {
        numbers[count] = item;
        const next = count + 1;
        elements.numberCount = next;
        elements.length = next;
        return next;
      }
      if (count < maxNumberCapacity) {
        const capacity =
          numbers.length < firstPushCapacity
            ? firstPushCapacity
            : numbers.length > maxNumberCapacity / 2
              ? maxNumberCapacity
              : numbers.length * 2;
        const grown = new Float64Array(capacity);
        grown.set(numbers);
        grown[count] = item;
        elements.numbers = grown;
        const next = count + 1;
        elements.numberCount = next;
        elements.length = next;
        return next;
      }
    }
  } else if (general > 0) {
    // Fast steady-state path: append any value directly into flat general storage.
    if (elements.length === general && general < maxNumberCapacity) {
      if (general >= elements.generalTags.length)
        reserveGeneral<ScriptPropertyKey, unknown>(elements, general + 1);
      if (
        !writeGeneralSlot(
          elements.generalTags,
          elements.generalRefs,
          elements.numbers,
          general,
          item,
        )
      ) {
        ensureGeneralNumbers<ScriptPropertyKey, unknown>(elements);
        if (
          !writeGeneralSlot(
            elements.generalTags,
            elements.generalRefs,
            elements.numbers,
            general,
            item,
          )
        )
          throw "ARRAY_ELEMENTS_INVARIANT";
      }
      const next = general + 1;
      elements.generalCount = next;
      elements.length = next;
      return next;
    }
  } else if (elements.numberCount === 0 && elements.length === 0) {
    // Empty freshly-created array receiving its first non-number element.
    const generalTags = new Uint8Array(firstPushCapacity);
    const generalRefs = allocGeneralRefs(firstPushCapacity);
    writeGeneralSlot(generalTags, generalRefs, noNumbers, 0, item);
    elements.generalTags = generalTags;
    elements.generalRefs = generalRefs;
    elements.generalCount = 1;
    elements.length = 1;
    return 1;
  }
  if (!appendPackedElement(object, item, realm)) return -1;
  return elements.length;
}

/** Out-of-line steady-state flat general array append called from
 * `scriptArrayPushFast`, keeping the numeric steady-state path small enough
 * for IR inlining into hot loops. */
function scriptArrayPushGeneralFast(
  elements: ArrayElements<ScriptPropertyKey, unknown>,
  item: unknown,
): number {
  const general = elements.generalCount;
  const tags = elements.generalTags;
  if (elements.length === general && general < tags.length) {
    if (
      writeGeneralSlot(
        tags,
        elements.generalRefs,
        elements.numbers,
        general,
        item,
      )
    ) {
      const next = general + 1;
      elements.generalCount = next;
      elements.length = next;
      return next;
    }
  }
  return -1;
}

/** Zero-capture inlineable fast path for steady-state packed Array.prototype.push.
 * Appends `item` into existing binary64 capacity inline (or delegates flat
 * general capacity to `scriptArrayPushGeneralFast`) when the receiver is an
 * extensible packed array inheriting from the realm's clean Array.prototype,
 * returning the new length, or -1 to fall back to `scriptArrayPush`. */
export function scriptArrayPushFast(
  object: OrdinaryObject<ScriptPropertyKey, unknown> | undefined,
  item: unknown,
  realm: ErrorRealm,
): number {
  if (
    object !== undefined &&
    object.internalShape === realm.arrayChildShape &&
    realm.propertyEpoch.propertyEpochTick === realm.cleanArrayPushEpoch
  ) {
    const elements = object.internalArrayElements;
    if (elements !== undefined && elements.lengthWritable) {
      if (elements.generalCount === 0) {
        if (typeof item === "number") {
          const count = elements.numberCount;
          const numbers = elements.numbers;
          if (elements.length === count && count < numbers.length) {
            numbers[count] = item;
            const next = count + 1;
            elements.numberCount = next;
            elements.length = next;
            return next;
          }
        }
      } else {
        return scriptArrayPushGeneralFast(elements, item);
      }
    }
  }
  return -1;
}

/** Array.prototype.pop's result for a dense packed array (see
 * popPackedElement), else `realm.arrayPopMiss` with nothing changed. */
export function scriptArrayPop(value: unknown, realm: ErrorRealm): unknown {
  const object = viewTypeofObject(value);
  if (object === undefined) return realm.arrayPopMiss;
  return popPackedElement(object, realm);
}

/** Packed fast path for Array.prototype.fill(value, start, end) when `object`
 * is a clean extensible packed array, `start <= count` (so no leading holes
 * are introduced), and `end <= maximumCapacity`. Allocates exact storage once
 * for large fills to avoid repeated doubling and per-index string keys. */
export function fillPackedArray(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  value: unknown,
  start: number,
  end: number,
  realm: ErrorRealm,
): boolean {
  if (start >= end) return true;
  if (
    (object.internalFlags &
      (objectFlagExtensible |
        objectFlagContractObserved |
        objectFlagUsedAsPrototype)) !==
    objectFlagExtensible
  )
    return false;
  const elements = object.internalArrayElements;
  if (
    elements === undefined ||
    objectPrototype<ScriptPropertyKey, unknown>(object) !==
      realm.arrayPrototype ||
    end > maximumCapacity ||
    end > elements.length ||
    !hasCleanArrayPushPrototypes(realm)
  )
    return false;
  if (elements.queueMode !== 0)
    compactArrayElements<ScriptPropertyKey, unknown>(elements);
  const count = arrayElementCount<ScriptPropertyKey, unknown>(elements);
  if (start > count) return false;
  const targetCapacity = (current: number): number =>
    current >= end ? current : end >= 65536 ? end : grownCapacity(current, end);
  if (typeof value === "number" && elements.generalCount === 0) {
    let numbers = elements.numbers;
    if (numbers.length < end) {
      const next = new Float64Array(targetCapacity(numbers.length));
      if (start > 0 && elements.numberCount > 0)
        next.set(numbers.subarray(0, Math.min(start, elements.numberCount)), 0);
      if (elements.numberCount > end)
        next.set(numbers.subarray(end, elements.numberCount), end);
      elements.numbers = next;
      numbers = next;
    }
    for (let i = start; i < end; i++) numbers[i] = value;
    if (end > elements.numberCount) elements.numberCount = end;
    return true;
  }
  if (elements.numberCount > 0) {
    const oldCount = elements.numberCount;
    const oldNumbers = elements.numbers;
    const cap = targetCapacity(oldCount);
    const tags = new Uint8Array(cap);
    const refs = allocGeneralRefs(cap);
    const keepOldNumbers =
      start > 0 || end < oldCount || typeof value === "number";
    const numbers = keepOldNumbers ? new Float64Array(cap) : noNumbers;
    if (start > 0) {
      const prefix = Math.min(start, oldCount);
      for (let i = 0; i < prefix; i++) {
        tags[i] = 1;
        numbers[i] = oldNumbers[i] ?? 0;
      }
    }
    if (oldCount > end) {
      for (let i = end; i < oldCount; i++) {
        tags[i] = 1;
        numbers[i] = oldNumbers[i] ?? 0;
      }
    }
    elements.numberCount = 0;
    elements.numbers = numbers;
    elements.generalTags = tags;
    elements.generalRefs = refs;
    elements.generalCount = oldCount;
  } else if (elements.generalTags.length < end) {
    const cap = targetCapacity(elements.generalTags.length);
    const oldCount = elements.generalCount;
    const tags = new Uint8Array(cap);
    if (oldCount > 0) tags.set(elements.generalTags.subarray(0, oldCount), 0);
    const refs = allocGeneralRefs(cap);
    if (oldCount > 0) copyGeneralRefs(elements.generalRefs, refs, oldCount);
    const oldNumbers = elements.numbers;
    const numbers =
      oldNumbers.length > 0 || typeof value === "number"
        ? new Float64Array(cap)
        : noNumbers;
    if (oldNumbers.length > 0 && oldCount > 0)
      numbers.set(oldNumbers.subarray(0, oldCount), 0);
    elements.generalTags = tags;
    elements.generalRefs = refs;
    elements.numbers = numbers;
  }
  if (typeof value === "number" && elements.numbers.length < end)
    ensureGeneralNumbers<ScriptPropertyKey, unknown>(elements);
  const tags = elements.generalTags;
  const refs = elements.generalRefs;
  const numbers = elements.numbers;
  for (let i = start; i < end; i++) {
    if (!writeGeneralSlot(tags, refs, numbers, i, value))
      throw "ARRAY_ELEMENTS_INVARIANT";
  }
  if (end > elements.generalCount) elements.generalCount = end;
  return true;
}
