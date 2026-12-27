import { integerHash } from "@tint/foundation/numeric/big-integer";
import {
  bigIntInteger,
  viewBigIntValue,
  compareBigIntValues,
  type BigIntValue,
} from "./bigints.ts";
import { objectFlagContractView, unwrapContractView } from "./operations.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import { viewObjectValue } from "./values.ts";

function hashMapString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++)
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  return hash;
}

function hashBigIntValue(value: BigIntValue): number {
  return integerHash(bigIntInteger(value));
}

function sameOtherKey(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (
    typeof left === "object" &&
    left !== null &&
    typeof right === "object" &&
    right !== null
  ) {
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
  const a = viewBigIntValue(left);
  if (a === undefined) return false;
  const b = viewBigIntValue(right);
  return b !== undefined && compareBigIntValues(a, b) === 0;
}

function findBigIntEntry(
  map: ScriptMap,
  bigint: BigIntValue,
  hash: number,
): ScriptMapEntry | undefined {
  const buckets = map.buckets;
  let entry =
    buckets === undefined ? map.head : buckets[bucketOf(hash, map.mask)];
  while (entry !== undefined) {
    if (entry.hash === hash) {
      const candidate = viewBigIntValue(entry.key);
      if (
        candidate !== undefined &&
        compareBigIntValues(candidate, bigint) === 0
      )
        return entry;
    }
    entry = buckets === undefined ? entry.next : entry.chain;
  }
  return undefined;
}

// Insertion-ordered hash table for Script Map and Set collections with inline
// SameValueZero hashing and key comparison (zero indirect hash/equals closure
// dispatch on the hot number and string paths, flat lookup/update paths, and
// cold insertion/rehash split out to keep hot frames compact).
export interface ScriptMapEntry {
  key: unknown;
  /** Non-NaN numeric key payload (with -0 normalized to +0), or NaN for
   * non-number / NaN keys so numeric lookups compare a typed double directly
   * (`entry.numberKey === key`) without reading the 16-byte general `key`. */
  numberKey: number;
  hash: number;
  value: unknown;
  next: ScriptMapEntry | undefined;
  previous: ScriptMapEntry | undefined;
  /** The next entry in the same bucket. */
  chain: ScriptMapEntry | undefined;
  order: number;
}

export interface ObservedValidationTarget {
  internalValidatedEpoch: number;
  internalValidatedSchema0: number;
  internalValidatedSchema1: number;
}

export interface ScriptMap {
  /** Bucket heads once the collection outgrows a linear walk; length is a
   * power of two. */
  buckets: (ScriptMapEntry | undefined)[] | undefined;
  /** Bitmask (`map.mask`) cached alongside `buckets`. */
  mask: number;
  /** Direct-mapped numeric fast cache aligned 1:1 with `buckets` when hashed.
   * For each slot `s`:
   * - `numKind[s] === 0`: bucket `s` is empty (`numKeys[s]` is NaN).
   * - `numKind[s] === 1`: bucket `s` holds one non-NaN numeric key `numKeys[s]`
   *   whose live value is the Number `numVals[s]` (flush to `buckets[s].value`
   *   via `syncScriptMapNumbers` when `numDirty` is true).
   * - `numKind[s] === 2`: bucket `s` holds one non-NaN numeric key `numKeys[s]`
   *   whose live value is stored in `buckets[s].value`.
   * - `numKind[s] === 3`: bucket `s` holds a collision chain or non-number key
   *   (`numKeys[s]` is NaN); every entry in bucket `s` has its live value in
   *   `entry.value`. */
  numKeys: Float64Array;
  numVals: Float64Array;
  numKind: Uint8Array;
  numDirty: boolean;
  /** Flat open-addressed numeric mode: active by default for collections that
   * only hold non-NaN number keys and number values without an active cursor,
   * avoiding per-entry heap object allocations and pointer-bucket tracing.
   * Materializes into `head`/`tail`/`buckets` on demand via
   * `materializeFlatNumericMap`. */
  flatMode: boolean;
  flatKeys: Float64Array;
  flatVals: Float64Array;
  flatTable: Uint32Array;
  flatMask: number;
  flatLen: number;
  flatUsed: number;
  head: ScriptMapEntry | undefined;
  tail: ScriptMapEntry | undefined;
  freeEntry: ScriptMapEntry | undefined;
  hasCursor: boolean;
  size: number;
  order: number;
  beforeSet: ((key: unknown, value: unknown) => void) | undefined;
  beforeMutate: (() => void) | undefined;
  observedTarget: ObservedValidationTarget | undefined;
  observedEpochCell: { value: number } | undefined;
}

const linearLimit = 2;
const flatTombstone = 0xffffffff;
const noNumKeys = new Float64Array(0);
const noNumVals = new Float64Array(0);
const noNumKind = new Uint8Array(0);
const noFlatTable = new Uint32Array(0);

function bucketOf(hash: number, mask: number): number {
  return (Math.imul(hash, 0x9e3779b1) >>> 0) & mask;
}

export function createScriptMap(): ScriptMap {
  return {
    buckets: undefined,
    mask: 0,
    numKeys: noNumKeys,
    numVals: noNumVals,
    numKind: noNumKind,
    numDirty: false,
    flatMode: true,
    flatKeys: noNumKeys,
    flatVals: noNumVals,
    flatTable: noFlatTable,
    flatMask: 0,
    flatLen: 0,
    flatUsed: 0,
    head: undefined,
    tail: undefined,
    freeEntry: undefined,
    hasCursor: false,
    size: 0,
    order: 0,
    beforeSet: undefined,
    beforeMutate: undefined,
    observedTarget: undefined,
    observedEpochCell: undefined,
  };
}

function growFlatNumericMap(map: ScriptMap): void {
  const oldKeys = map.flatKeys;
  const oldVals = map.flatVals;
  const oldLen = map.flatLen;
  const live = map.size;
  let denseCap = oldKeys.length < 8 ? 8 : oldKeys.length;
  if (live * 2 >= denseCap) denseCap = denseCap * 2;
  const nextKeys = new Float64Array(denseCap);
  const nextVals = new Float64Array(denseCap);
  let tableCap = 16;
  while (tableCap < denseCap * 2) tableCap = tableCap * 2;
  const nextTable = new Uint32Array(tableCap);
  const nextMask = tableCap - 1;
  let write = 0;
  for (let i = 0; i < oldLen; i++) {
    const k = oldKeys[i] ?? Number.NaN;
    if (k !== k) continue;
    nextKeys[write] = k;
    nextVals[write] = oldVals[i] ?? 0;
    let slot = (Math.imul(k >>> 0, 0x9e3779b1) >>> 0) & nextMask;
    while ((nextTable[slot] ?? 0) !== 0) slot = (slot + 1) & nextMask;
    nextTable[slot] = write + 1;
    write++;
  }
  map.flatKeys = nextKeys;
  map.flatVals = nextVals;
  map.flatTable = nextTable;
  map.flatMask = nextMask;
  map.flatLen = write;
  map.flatUsed = write;
}

function materializeFlatNumericMap(map: ScriptMap): void {
  if (!map.flatMode) return;
  const keys = map.flatKeys;
  const vals = map.flatVals;
  const len = map.flatLen;
  map.flatMode = false;
  map.flatKeys = noNumKeys;
  map.flatVals = noNumVals;
  map.flatTable = noFlatTable;
  map.flatMask = 0;
  map.flatLen = 0;
  map.flatUsed = 0;
  map.size = 0;
  map.numDirty = false;
  let head: ScriptMapEntry | undefined = undefined;
  let tail: ScriptMapEntry | undefined = undefined;
  let order = map.order;
  let count = 0;
  for (let i = 0; i < len; i++) {
    const k = keys[i] ?? Number.NaN;
    if (k !== k) continue;
    order++;
    const entry: ScriptMapEntry = {
      key: k,
      numberKey: k,
      hash: k >>> 0,
      value: vals[i] ?? 0,
      next: undefined,
      previous: tail,
      chain: undefined,
      order,
    };
    if (tail === undefined) head = entry;
    else tail.next = entry;
    tail = entry;
    count++;
  }
  map.head = head;
  map.tail = tail;
  map.order = order;
  map.size = count;
  if (count > linearLimit) rebuild(map, count);
}

function setFlatNumericMap(
  map: ScriptMap,
  key: number,
  value: number,
): boolean {
  if (
    map.flatMask === 0 ||
    (map.flatUsed + 1) * 2 > map.flatMask + 1 ||
    map.flatLen >= map.flatKeys.length
  ) {
    growFlatNumericMap(map);
  }
  const table = map.flatTable;
  const keys = map.flatKeys;
  const vals = map.flatVals;
  const mask = map.flatMask;
  let slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & mask;
  let firstTombstone = -1;
  while (true) {
    const entry = table[slot] ?? 0;
    if (entry === 0) {
      const targetSlot = firstTombstone >= 0 ? firstTombstone : slot;
      const idx = map.flatLen;
      keys[idx] = key === 0 ? 0 : key;
      vals[idx] = value;
      table[targetSlot] = idx + 1;
      map.flatLen = idx + 1;
      if (firstTombstone < 0) map.flatUsed = map.flatUsed + 1;
      map.size = map.size + 1;
      map.numDirty = true;
      return true;
    }
    if (entry === flatTombstone) {
      if (firstTombstone < 0) firstTombstone = slot;
    } else {
      const idx = entry - 1;
      if (keys[idx] === key) {
        vals[idx] = value;
        return false;
      }
    }
    slot = (slot + 1) & mask;
  }
}

function addFlatNumericSet(map: ScriptMap, value: number): void {
  if (
    map.flatMask === 0 ||
    (map.flatUsed + 1) * 2 > map.flatMask + 1 ||
    map.flatLen >= map.flatKeys.length
  ) {
    growFlatNumericMap(map);
  }
  const table = map.flatTable;
  const keys = map.flatKeys;
  const vals = map.flatVals;
  const mask = map.flatMask;
  let slot = (Math.imul(value >>> 0, 0x9e3779b1) >>> 0) & mask;
  let firstTombstone = -1;
  while (true) {
    const entry = table[slot] ?? 0;
    if (entry === 0) {
      const targetSlot = firstTombstone >= 0 ? firstTombstone : slot;
      const idx = map.flatLen;
      const normalized = value === 0 ? 0 : value;
      keys[idx] = normalized;
      vals[idx] = normalized;
      table[targetSlot] = idx + 1;
      map.flatLen = idx + 1;
      if (firstTombstone < 0) map.flatUsed = map.flatUsed + 1;
      map.size = map.size + 1;
      map.numDirty = true;
      return;
    }
    if (entry === flatTombstone) {
      if (firstTombstone < 0) firstTombstone = slot;
    } else if (keys[entry - 1] === value) {
      return;
    }
    slot = (slot + 1) & mask;
  }
}

function invalidateObservedCollection(map: ScriptMap): void {
  const target = map.observedTarget;
  if (target === undefined) return;
  map.observedTarget = undefined;
  target.internalValidatedEpoch = 0;
  target.internalValidatedSchema0 = 0;
  target.internalValidatedSchema1 = 0;
  const cell = map.observedEpochCell;
  if (cell !== undefined) {
    map.observedEpochCell = undefined;
    cell.value++;
  }
}

export function syncScriptMapNumbers(map: ScriptMap): void {
  if (map.flatMode) {
    materializeFlatNumericMap(map);
    return;
  }
  if (!map.numDirty) return;
  const buckets = map.buckets;
  if (buckets !== undefined && map.mask > 0) {
    const numKind = map.numKind;
    const numVals = map.numVals;
    for (let i = 0; i < numKind.length; i++) {
      if (numKind[i] === 1) {
        const entry = buckets[i];
        const value = numVals[i];
        if (entry !== undefined && value !== undefined) entry.value = value;
      }
    }
  }
  map.numDirty = false;
}

function findOtherEntry(
  map: ScriptMap,
  key: unknown,
): ScriptMapEntry | undefined {
  const buckets = map.buckets;
  let entry = buckets === undefined ? map.head : buckets[bucketOf(0, map.mask)];
  while (entry !== undefined) {
    if (entry.hash === 0 && sameOtherKey(entry.key, key)) return entry;
    entry = buckets === undefined ? entry.next : entry.chain;
  }
  return undefined;
}

function findNaNEntry(map: ScriptMap): ScriptMapEntry | undefined {
  const buckets = map.buckets;
  let entry = buckets === undefined ? map.head : buckets[bucketOf(0, map.mask)];
  while (entry !== undefined) {
    if (
      entry.hash === 0 &&
      typeof entry.key === "number" &&
      entry.key !== entry.key
    )
      return entry;
    entry = buckets === undefined ? entry.next : entry.chain;
  }
  return undefined;
}

function rebuild(map: ScriptMap, size: number): void {
  if (map.numDirty) syncScriptMapNumbers(map);
  let capacity = 8;
  while (capacity < size * 2) capacity *= 2;
  const buckets: (ScriptMapEntry | undefined)[] = [];
  const mask = capacity - 1;
  for (let i = 0; i < capacity; i++) buckets.push(undefined);
  let entry = map.head;
  while (entry !== undefined) {
    if (entry.hash === 0) {
      const entryKey = entry.key;
      if (typeof entryKey === "string") entry.hash = hashMapString(entryKey);
    }
    const bucket = bucketOf(entry.hash, mask);
    entry.chain = buckets[bucket];
    buckets[bucket] = entry;
    entry = entry.next;
  }
  const numKeys = new Float64Array(capacity);
  const numVals = new Float64Array(capacity);
  const numKind = new Uint8Array(capacity);
  for (let i = 0; i < capacity; i++) {
    const head = buckets[i];
    if (head === undefined) {
      numKeys[i] = Number.NaN;
    } else if (head.chain === undefined && head.numberKey === head.numberKey) {
      numKeys[i] = head.numberKey;
      const val = head.value;
      if (typeof val === "number") {
        numVals[i] = val;
        numKind[i] = 1;
      } else {
        numKind[i] = 2;
      }
    } else {
      numKeys[i] = Number.NaN;
      numKind[i] = 3;
    }
  }
  map.buckets = buckets;
  map.mask = mask;
  map.numKeys = numKeys;
  map.numVals = numVals;
  map.numKind = numKind;
  map.numDirty = false;
}

function insertScriptMapEntry(
  map: ScriptMap,
  key: unknown,
  numberKey: number,
  hash: number,
  value: unknown,
): boolean {
  if (map.order >= 9007199254740991) throw "MAP_ORDER_LIMIT";
  const order = map.order + 1;
  const tail = map.tail;
  const recycled = map.freeEntry;
  let entry: ScriptMapEntry;
  if (recycled !== undefined) {
    map.freeEntry = undefined;
    recycled.key = key;
    recycled.numberKey = numberKey;
    recycled.hash = hash;
    recycled.value = value;
    recycled.next = undefined;
    recycled.previous = tail;
    recycled.chain = undefined;
    recycled.order = order;
    entry = recycled;
  } else {
    entry = {
      key,
      numberKey,
      hash,
      value,
      next: undefined,
      previous: tail,
      chain: undefined,
      order,
    };
  }
  if (tail === undefined) map.head = entry;
  else tail.next = entry;
  map.order = order;
  map.tail = entry;
  map.size = map.size + 1;
  const buckets = map.buckets;
  if (buckets !== undefined) {
    if (map.size * 2 > buckets.length) rebuild(map, map.size);
    else {
      const bucket = bucketOf(hash, map.mask);
      const existing = buckets[bucket];
      entry.chain = existing;
      buckets[bucket] = entry;
      const numKeys = map.numKeys;
      const numVals = map.numVals;
      const numKind = map.numKind;
      if (map.mask > 0) {
        if (existing === undefined && numberKey === numberKey) {
          numKeys[bucket] = numberKey;
          if (typeof value === "number") {
            numVals[bucket] = value;
            numKind[bucket] = 1;
          } else {
            numKind[bucket] = 2;
          }
        } else {
          if (numKind[bucket] === 1 && existing !== undefined) {
            const cached = numVals[bucket];
            if (cached !== undefined) existing.value = cached;
          }
          numKeys[bucket] = Number.NaN;
          numKind[bucket] = 3;
        }
      }
    }
  } else if (map.size > linearLimit) rebuild(map, map.size);
  return true;
}

function hasScriptMapSlow(map: ScriptMap, key: unknown): boolean {
  if (map.size === 0) return false;
  const buckets = map.buckets;
  if (typeof key === "number") {
    if (key === key) {
      if (buckets !== undefined) {
        let entry =
          buckets[(Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & map.mask];
        while (entry !== undefined) {
          if (entry.numberKey === key) return true;
          entry = entry.chain;
        }
        return false;
      }
      let entry = map.head;
      while (entry !== undefined) {
        if (entry.numberKey === key) return true;
        entry = entry.next;
      }
      return false;
    }
    return findNaNEntry(map) !== undefined;
  }
  if (typeof key === "string") {
    if (buckets !== undefined) {
      const hash = hashMapString(key);
      let entry = buckets[(Math.imul(hash, 0x9e3779b1) >>> 0) & map.mask];
      while (entry !== undefined) {
        if (
          entry.hash === hash &&
          typeof entry.key === "string" &&
          entry.key === key
        )
          return true;
        entry = entry.chain;
      }
      return false;
    }
    let entry = map.head;
    while (entry !== undefined) {
      if (typeof entry.key === "string" && entry.key === key) return true;
      entry = entry.next;
    }
    return false;
  }
  const bigint = viewBigIntValue(key);
  if (bigint !== undefined)
    return findBigIntEntry(map, bigint, hashBigIntValue(bigint)) !== undefined;
  return findOtherEntry(map, key) !== undefined;
}

export function hasScriptMap(map: ScriptMap, key: unknown): boolean {
  if (map.flatMode) {
    const mask = map.flatMask;
    if (mask === 0 || typeof key !== "number" || key !== key) return false;
    const table = map.flatTable;
    const keys = map.flatKeys;
    let slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & mask;
    while (true) {
      const entry = table[slot] ?? 0;
      if (entry === 0) return false;
      if (entry !== flatTombstone && keys[entry - 1] === key) return true;
      slot = (slot + 1) & mask;
    }
  }
  const mask = map.mask;
  if (mask > 0 && typeof key === "number" && key === key) {
    const slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & mask;
    if (map.numKeys[slot] === key) return true;
    if (map.numKind[slot] !== 3) return false;
  }
  return hasScriptMapSlow(map, key);
}

function getScriptMapSlow(map: ScriptMap, key: unknown): unknown {
  if (map.size === 0) return undefined;
  const buckets = map.buckets;
  if (typeof key === "number") {
    if (key === key) {
      if (buckets !== undefined) {
        let entry =
          buckets[(Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & map.mask];
        while (entry !== undefined) {
          if (entry.numberKey === key) return entry.value;
          entry = entry.chain;
        }
        return undefined;
      }
      let entry = map.head;
      while (entry !== undefined) {
        if (entry.numberKey === key) return entry.value;
        entry = entry.next;
      }
      return undefined;
    }
    const found = findNaNEntry(map);
    return found === undefined ? undefined : found.value;
  }
  if (typeof key === "string") {
    if (buckets !== undefined) {
      const hash = hashMapString(key);
      let entry = buckets[(Math.imul(hash, 0x9e3779b1) >>> 0) & map.mask];
      while (entry !== undefined) {
        if (
          entry.hash === hash &&
          typeof entry.key === "string" &&
          entry.key === key
        )
          return entry.value;
        entry = entry.chain;
      }
      return undefined;
    }
    let entry = map.head;
    while (entry !== undefined) {
      if (typeof entry.key === "string" && entry.key === key)
        return entry.value;
      entry = entry.next;
    }
    return undefined;
  }
  const bigint = viewBigIntValue(key);
  if (bigint !== undefined) {
    const found = findBigIntEntry(map, bigint, hashBigIntValue(bigint));
    return found === undefined ? undefined : found.value;
  }
  const found = findOtherEntry(map, key);
  return found === undefined ? undefined : found.value;
}

export function getScriptMap(map: ScriptMap, key: unknown): unknown {
  if (map.flatMode) {
    const mask = map.flatMask;
    if (mask === 0 || typeof key !== "number" || key !== key) return undefined;
    const table = map.flatTable;
    const keys = map.flatKeys;
    let slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & mask;
    while (true) {
      const entry = table[slot] ?? 0;
      if (entry === 0) return undefined;
      if (entry !== flatTombstone && keys[entry - 1] === key)
        return map.flatVals[entry - 1];
      slot = (slot + 1) & mask;
    }
  }
  const mask = map.mask;
  if (mask > 0 && typeof key === "number" && key === key) {
    const slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & mask;
    const kind = map.numKind[slot];
    if (map.numKeys[slot] === key) {
      if (kind === 1) return map.numVals[slot];
    } else if (kind !== 3) {
      return undefined;
    }
  }
  return getScriptMapSlow(map, key);
}

function setScriptMapSlow(
  map: ScriptMap,
  key: unknown,
  value: unknown,
): boolean {
  const buckets = map.buckets;
  if (typeof key === "number") {
    if (key === key) {
      if (buckets !== undefined) {
        const slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & map.mask;
        let entry = buckets[slot];
        while (entry !== undefined) {
          if (entry.numberKey === key) {
            entry.value = value;
            const numKind = map.numKind;
            const numVals = map.numVals;
            if (map.mask > 0) {
              const kind = numKind[slot];
              if (kind === 1 || kind === 2) {
                if (typeof value === "number") {
                  numVals[slot] = value;
                  numKind[slot] = 1;
                } else {
                  numKind[slot] = 2;
                }
              }
            }
            return false;
          }
          entry = entry.chain;
        }
        const normalized = key === 0 ? 0 : key;
        return insertScriptMapEntry(
          map,
          normalized,
          normalized,
          normalized >>> 0,
          value,
        );
      }
      const normalized = key === 0 ? 0 : key;
      let entry = map.head;
      while (entry !== undefined) {
        if (entry.numberKey === normalized) {
          entry.value = value;
          return false;
        }
        entry = entry.next;
      }
      return insertScriptMapEntry(
        map,
        normalized,
        normalized,
        normalized >>> 0,
        value,
      );
    }
    const existing = findNaNEntry(map);
    if (existing !== undefined) {
      existing.value = value;
      return false;
    }
    return insertScriptMapEntry(map, key, Number.NaN, 0, value);
  }
  if (typeof key === "string") {
    if (buckets !== undefined) {
      const hash = hashMapString(key);
      let entry = buckets[(Math.imul(hash, 0x9e3779b1) >>> 0) & map.mask];
      while (entry !== undefined) {
        if (
          entry.hash === hash &&
          typeof entry.key === "string" &&
          entry.key === key
        ) {
          entry.value = value;
          return false;
        }
        entry = entry.chain;
      }
      return insertScriptMapEntry(map, key, Number.NaN, hash, value);
    }
    let entry = map.head;
    while (entry !== undefined) {
      if (typeof entry.key === "string" && entry.key === key) {
        entry.value = value;
        return false;
      }
      entry = entry.next;
    }
    return insertScriptMapEntry(map, key, Number.NaN, 0, value);
  }
  const bigint = viewBigIntValue(key);
  if (bigint !== undefined) {
    const hash = hashBigIntValue(bigint);
    const existing = findBigIntEntry(map, bigint, hash);
    if (existing !== undefined) {
      existing.value = value;
      return false;
    }
    return insertScriptMapEntry(map, key, Number.NaN, hash, value);
  }
  const existing = findOtherEntry(map, key);
  if (existing !== undefined) {
    existing.value = value;
    return false;
  }
  return insertScriptMapEntry(map, key, Number.NaN, 0, value);
}

export function scriptMapSetStringIfAbsent(
  map: ScriptMap,
  key: string,
  value: unknown,
): boolean {
  const beforeSet = map.beforeSet;
  if (beforeSet !== undefined) beforeSet(key, value);
  if (map.observedTarget !== undefined) invalidateObservedCollection(map);
  if (map.flatMode) materializeFlatNumericMap(map);
  const buckets = map.buckets;
  if (buckets !== undefined) {
    const hash = hashMapString(key);
    let entry = buckets[(Math.imul(hash, 0x9e3779b1) >>> 0) & map.mask];
    while (entry !== undefined) {
      if (
        entry.hash === hash &&
        typeof entry.key === "string" &&
        entry.key === key
      )
        return false;
      entry = entry.chain;
    }
    insertScriptMapEntry(map, key, Number.NaN, hash, value);
    return true;
  }
  let entry = map.head;
  while (entry !== undefined) {
    if (typeof entry.key === "string" && entry.key === key) return false;
    entry = entry.next;
  }
  const free = map.freeEntry;
  if (free !== undefined && !map.hasCursor && map.size < linearLimit) {
    map.freeEntry = undefined;
    const order = map.order + 1;
    map.order = order;
    const tail = map.tail;
    free.key = key;
    free.numberKey = Number.NaN;
    free.hash = 0;
    free.value = value;
    free.next = undefined;
    free.previous = tail;
    free.chain = undefined;
    free.order = order;
    if (tail === undefined) map.head = free;
    else tail.next = free;
    map.tail = free;
    map.size = map.size + 1;
    return true;
  }
  insertScriptMapEntry(map, key, Number.NaN, 0, value);
  return true;
}

export function setScriptMap(
  map: ScriptMap,
  key: unknown,
  value: unknown,
): boolean {
  const beforeSet = map.beforeSet;
  if (beforeSet !== undefined) beforeSet(key, value);
  if (map.observedTarget !== undefined) invalidateObservedCollection(map);
  if (map.flatMode) {
    if (typeof key === "number" && key === key && typeof value === "number") {
      return setFlatNumericMap(map, key, value);
    }
    materializeFlatNumericMap(map);
  }
  const mask = map.mask;
  if (
    mask > 0 &&
    typeof key === "number" &&
    key === key &&
    typeof value === "number"
  ) {
    const slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & mask;
    if (map.numKind[slot] === 1 && map.numKeys[slot] === key) {
      map.numVals[slot] = value;
      map.numDirty = true;
      return false;
    }
  }
  return setScriptMapSlow(map, key, value);
}

function addScriptSetSlow(map: ScriptMap, value: unknown): void {
  const buckets = map.buckets;
  if (typeof value === "number") {
    if (value === value) {
      if (buckets !== undefined) {
        let entry =
          buckets[(Math.imul(value >>> 0, 0x9e3779b1) >>> 0) & map.mask];
        while (entry !== undefined) {
          if (entry.numberKey === value) return;
          entry = entry.chain;
        }
        const normalized = value === 0 ? 0 : value;
        insertScriptMapEntry(
          map,
          normalized,
          normalized,
          normalized >>> 0,
          normalized,
        );
        return;
      }
      const normalized = value === 0 ? 0 : value;
      let entry = map.head;
      while (entry !== undefined) {
        if (entry.numberKey === normalized) return;
        entry = entry.next;
      }
      insertScriptMapEntry(
        map,
        normalized,
        normalized,
        normalized >>> 0,
        normalized,
      );
      return;
    }
    if (findNaNEntry(map) !== undefined) return;
    insertScriptMapEntry(map, value, Number.NaN, 0, value);
    return;
  }
  if (typeof value === "string") {
    if (buckets !== undefined) {
      const hash = hashMapString(value);
      let entry = buckets[(Math.imul(hash, 0x9e3779b1) >>> 0) & map.mask];
      while (entry !== undefined) {
        if (
          entry.hash === hash &&
          typeof entry.key === "string" &&
          entry.key === value
        )
          return;
        entry = entry.chain;
      }
      insertScriptMapEntry(map, value, Number.NaN, hash, value);
      return;
    }
    let entry = map.head;
    while (entry !== undefined) {
      if (typeof entry.key === "string" && entry.key === value) return;
      entry = entry.next;
    }
    insertScriptMapEntry(map, value, Number.NaN, 0, value);
    return;
  }
  const bigint = viewBigIntValue(value);
  if (bigint !== undefined) {
    const hash = hashBigIntValue(bigint);
    if (findBigIntEntry(map, bigint, hash) !== undefined) return;
    insertScriptMapEntry(map, value, Number.NaN, hash, value);
    return;
  }
  if (findOtherEntry(map, value) !== undefined) return;
  insertScriptMapEntry(map, value, Number.NaN, 0, value);
}

export function addScriptSet(map: ScriptMap, value: unknown): void {
  const beforeSet = map.beforeSet;
  if (beforeSet !== undefined) beforeSet(value, value);
  if (map.observedTarget !== undefined) invalidateObservedCollection(map);
  if (map.flatMode) {
    if (typeof value === "number" && value === value) {
      addFlatNumericSet(map, value);
      return;
    }
    materializeFlatNumericMap(map);
  }
  const mask = map.mask;
  if (mask > 0 && typeof value === "number" && value === value) {
    const slot = (Math.imul(value >>> 0, 0x9e3779b1) >>> 0) & mask;
    if (map.numKeys[slot] === value) return;
  }
  addScriptSetSlow(map, value);
}

export function deleteScriptMap(map: ScriptMap, key: unknown): boolean {
  const beforeMutate = map.beforeMutate;
  if (beforeMutate !== undefined) beforeMutate();
  if (map.observedTarget !== undefined) invalidateObservedCollection(map);
  if (map.size === 0) return false;
  if (map.flatMode) {
    const mask = map.flatMask;
    if (mask === 0 || typeof key !== "number" || key !== key) return false;
    const table = map.flatTable;
    const keys = map.flatKeys;
    let slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & mask;
    while (true) {
      const entry = table[slot] ?? 0;
      if (entry === 0) return false;
      if (entry !== flatTombstone) {
        const idx = entry - 1;
        if (keys[idx] === key) {
          table[slot] = flatTombstone;
          keys[idx] = Number.NaN;
          map.size = map.size - 1;
          return true;
        }
      }
      slot = (slot + 1) & mask;
    }
  }
  if (map.numDirty) syncScriptMapNumbers(map);
  const buckets = map.buckets;
  let entry: ScriptMapEntry | undefined;
  if (typeof key === "number") {
    if (key === key) {
      entry =
        buckets === undefined
          ? map.head
          : buckets[bucketOf(key >>> 0, map.mask)];
      while (entry !== undefined) {
        if (entry.numberKey === key) break;
        entry = buckets === undefined ? entry.next : entry.chain;
      }
    } else {
      entry = findNaNEntry(map);
    }
  } else if (typeof key === "string") {
    if (buckets !== undefined) {
      const hash = hashMapString(key);
      entry = buckets[bucketOf(hash, map.mask)];
      while (entry !== undefined) {
        if (
          entry.hash === hash &&
          typeof entry.key === "string" &&
          entry.key === key
        )
          break;
        entry = entry.chain;
      }
    } else {
      entry = map.head;
      while (entry !== undefined) {
        if (typeof entry.key === "string" && entry.key === key) break;
        entry = entry.next;
      }
    }
  } else {
    const bigint = viewBigIntValue(key);
    entry =
      bigint !== undefined
        ? findBigIntEntry(map, bigint, hashBigIntValue(bigint))
        : findOtherEntry(map, key);
  }
  if (entry === undefined) return false;
  const target = entry;
  if (buckets !== undefined) {
    const bucket = bucketOf(target.hash, map.mask);
    let current = buckets[bucket];
    if (current === target) buckets[bucket] = target.chain;
    else
      while (current !== undefined) {
        if (current.chain === target) {
          current.chain = target.chain;
          break;
        }
        current = current.chain;
      }
    target.chain = undefined;
    const numKeys = map.numKeys;
    const numVals = map.numVals;
    const numKind = map.numKind;
    if (map.mask > 0) {
      const head = buckets[bucket];
      if (head === undefined) {
        numKeys[bucket] = Number.NaN;
        numKind[bucket] = 0;
      } else if (
        head.chain === undefined &&
        head.numberKey === head.numberKey
      ) {
        numKeys[bucket] = head.numberKey;
        const val = head.value;
        if (typeof val === "number") {
          numVals[bucket] = val;
          numKind[bucket] = 1;
        } else {
          numKind[bucket] = 2;
        }
      } else {
        numKeys[bucket] = Number.NaN;
        numKind[bucket] = 3;
      }
    }
  }
  const previous = target.previous;
  const next = target.next;
  if (previous === undefined) map.head = next;
  else previous.next = next;
  if (next === undefined) map.tail = previous;
  else next.previous = previous;
  map.size = map.size - 1;
  if (!map.hasCursor && map.freeEntry === undefined) {
    target.key = undefined;
    target.value = undefined;
    target.next = undefined;
    target.previous = undefined;
    target.chain = undefined;
    map.freeEntry = target;
  }
  return true;
}

/** Delete a known-string key without generic `typeof` / `flatMode` dispatch. */
export function deleteScriptMapString(map: ScriptMap, key: string): boolean {
  const beforeMutate = map.beforeMutate;
  if (beforeMutate !== undefined) beforeMutate();
  if (map.observedTarget !== undefined) invalidateObservedCollection(map);
  if (map.size === 0 || map.flatMode) return false;
  if (map.numDirty) syncScriptMapNumbers(map);
  const buckets = map.buckets;
  let entry: ScriptMapEntry | undefined;
  if (buckets !== undefined) {
    const hash = hashMapString(key);
    entry = buckets[bucketOf(hash, map.mask)];
    while (entry !== undefined) {
      if (
        entry.hash === hash &&
        typeof entry.key === "string" &&
        entry.key === key
      )
        break;
      entry = entry.chain;
    }
  } else {
    const tail = map.tail;
    if (
      tail !== undefined &&
      typeof tail.key === "string" &&
      tail.key === key
    ) {
      const prev = tail.previous;
      if (prev === undefined) map.head = undefined;
      else prev.next = undefined;
      map.tail = prev;
      map.size = map.size - 1;
      if (!map.hasCursor && map.freeEntry === undefined) {
        tail.key = undefined;
        tail.value = undefined;
        tail.previous = undefined;
        map.freeEntry = tail;
      }
      return true;
    }
    entry = map.head;
    while (entry !== undefined) {
      if (typeof entry.key === "string" && entry.key === key) break;
      entry = entry.next;
    }
  }
  if (entry === undefined) return false;
  const target = entry;
  if (buckets !== undefined) {
    const bucket = bucketOf(target.hash, map.mask);
    let current = buckets[bucket];
    if (current === target) buckets[bucket] = target.chain;
    else
      while (current !== undefined) {
        if (current.chain === target) {
          current.chain = target.chain;
          break;
        }
        current = current.chain;
      }
    target.chain = undefined;
    const numKeys = map.numKeys;
    const numVals = map.numVals;
    const numKind = map.numKind;
    if (map.mask > 0) {
      const head = buckets[bucket];
      if (head === undefined) {
        numKeys[bucket] = Number.NaN;
        numKind[bucket] = 0;
      } else if (
        head.chain === undefined &&
        head.numberKey === head.numberKey
      ) {
        numKeys[bucket] = head.numberKey;
        const val = head.value;
        if (typeof val === "number") {
          numVals[bucket] = val;
          numKind[bucket] = 1;
        } else {
          numKind[bucket] = 2;
        }
      } else {
        numKeys[bucket] = Number.NaN;
        numKind[bucket] = 3;
      }
    }
  }
  const previous = target.previous;
  const next = target.next;
  if (previous === undefined) map.head = next;
  else previous.next = next;
  if (next === undefined) map.tail = previous;
  else next.previous = previous;
  map.size = map.size - 1;
  if (!map.hasCursor && map.freeEntry === undefined) {
    target.key = undefined;
    target.value = undefined;
    target.next = undefined;
    target.previous = undefined;
    target.chain = undefined;
    map.freeEntry = target;
  }
  return true;
}

export function clearScriptMap(map: ScriptMap): void {
  const beforeMutate = map.beforeMutate;
  if (beforeMutate !== undefined) beforeMutate();
  if (map.observedTarget !== undefined) invalidateObservedCollection(map);
  map.buckets = undefined;
  map.mask = 0;
  map.numKeys = noNumKeys;
  map.numVals = noNumVals;
  map.numKind = noNumKind;
  map.numDirty = false;
  map.flatMode = true;
  map.flatKeys = noNumKeys;
  map.flatVals = noNumVals;
  map.flatTable = noFlatTable;
  map.flatMask = 0;
  map.flatLen = 0;
  map.flatUsed = 0;
  map.head = undefined;
  map.tail = undefined;
  map.freeEntry = undefined;
  map.size = 0;
}

/** Live insertion-order cursor. Exhaustion releases the collection permanently. */
export interface ScriptMapCursor {
  map: ScriptMap | undefined;
  after: number;
  current: ScriptMapEntry | undefined;
  next: ScriptMapEntry | undefined;
  tail: ScriptMapEntry | undefined;
  size: number;
}

export function createScriptMapCursor(map: ScriptMap): ScriptMapCursor {
  map.hasCursor = true;
  map.freeEntry = undefined;
  if (map.flatMode || map.numDirty) syncScriptMapNumbers(map);
  return {
    map,
    after: 0,
    current: undefined,
    next: map.head,
    tail: map.tail,
    size: map.size,
  };
}

export function advanceScriptMapCursor(cursor: ScriptMapCursor): boolean {
  const map = cursor.map;
  cursor.current = undefined;
  if (map === undefined) return false;
  if (map.flatMode) materializeFlatNumericMap(map);
  let selected = cursor.next;
  if (cursor.tail !== map.tail || cursor.size !== map.size) {
    selected = map.head;
    while (selected !== undefined && selected.order <= cursor.after)
      selected = selected.next;
  }
  if (selected === undefined) {
    cursor.map = undefined;
    cursor.next = undefined;
    cursor.tail = undefined;
    return false;
  }
  cursor.next = selected.next;
  cursor.tail = map.tail;
  cursor.size = map.size;
  cursor.current = selected;
  cursor.after = selected.order;
  return true;
}

export function readScriptMapCursorKey(cursor: ScriptMapCursor): unknown {
  const entry = cursor.current;
  if (entry === undefined) throw "MAP_CURSOR_NOT_POSITIONED";
  return entry.key;
}

export function readScriptMapCursorValue(cursor: ScriptMapCursor): unknown {
  const entry = cursor.current;
  if (entry === undefined) throw "MAP_CURSOR_NOT_POSITIONED";
  const map = cursor.map;
  if (map !== undefined && map.numDirty) syncScriptMapNumbers(map);
  return entry.value;
}

/** Zero-capture inlineable fast paths for hot loop collection calls.
 * Each helper takes typed numbers and uses only non-optional typed arrays and
 * builtin intrinsics so the IR inliner expands them directly into untyped
 * script loops. */
export function scriptMapHasFast(map: ScriptMap, key: number): number {
  if (map.flatMode) {
    const mask = map.flatMask;
    if (mask > 0 && key === key) {
      const table = map.flatTable;
      const keys = map.flatKeys;
      let slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & mask;
      while (true) {
        const entry = table[slot] ?? 0;
        if (entry === 0) return 0;
        if (entry !== flatTombstone && keys[entry - 1] === key) return 1;
        slot = (slot + 1) & mask;
      }
    }
    return map.size === 0 ? 0 : -1;
  }
  const mask = map.mask;
  if (mask > 0 && key === key) {
    const slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & mask;
    if (map.numKeys[slot] === key) return 1;
    if (map.numKind[slot] !== 3) return 0;
  }
  return -1;
}

export function scriptMapGetFast(
  map: ScriptMap,
  key: number,
): number | undefined {
  if (map.flatMode) {
    const mask = map.flatMask;
    if (mask > 0 && key === key) {
      const table = map.flatTable;
      const keys = map.flatKeys;
      let slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & mask;
      while (true) {
        const entry = table[slot] ?? 0;
        if (entry === 0) return undefined;
        if (entry !== flatTombstone && keys[entry - 1] === key)
          return map.flatVals[entry - 1];
        slot = (slot + 1) & mask;
      }
    }
    return undefined;
  }
  const mask = map.mask;
  if (mask > 0 && key === key) {
    const slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & mask;
    if (map.numKeys[slot] === key && map.numKind[slot] === 1)
      return map.numVals[slot];
  }
  return undefined;
}

export function scriptMapSetFast(
  map: ScriptMap,
  key: number,
  value: number,
): boolean {
  if (map.beforeSet !== undefined || map.observedTarget !== undefined)
    return false;
  if (map.flatMode) {
    const mask = map.flatMask;
    if (mask > 0 && key === key) {
      const table = map.flatTable;
      const keys = map.flatKeys;
      const vals = map.flatVals;
      let slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & mask;
      while (true) {
        const entry = table[slot] ?? 0;
        if (entry === 0) {
          const len = map.flatLen;
          if ((map.flatUsed + 1) * 2 <= mask + 1 && len < keys.length) {
            keys[len] = key === 0 ? 0 : key;
            vals[len] = value;
            table[slot] = len + 1;
            map.flatLen = len + 1;
            map.flatUsed = map.flatUsed + 1;
            map.size = map.size + 1;
            map.numDirty = true;
            return true;
          }
          return false;
        }
        if (entry === flatTombstone) return false;
        const idx = entry - 1;
        if (keys[idx] === key) {
          vals[idx] = value;
          return true;
        }
        slot = (slot + 1) & mask;
      }
    }
    return false;
  }
  const mask = map.mask;
  if (mask > 0 && key === key) {
    const slot = (Math.imul(key >>> 0, 0x9e3779b1) >>> 0) & mask;
    if (map.numKind[slot] === 1 && map.numKeys[slot] === key) {
      map.numVals[slot] = value;
      map.numDirty = true;
      return true;
    }
  }
  return false;
}

export function scriptSetAddFast(map: ScriptMap, value: number): boolean {
  if (map.beforeSet !== undefined || map.observedTarget !== undefined)
    return false;
  if (map.flatMode) {
    const mask = map.flatMask;
    if (mask > 0 && value === value) {
      const table = map.flatTable;
      const keys = map.flatKeys;
      let slot = (Math.imul(value >>> 0, 0x9e3779b1) >>> 0) & mask;
      while (true) {
        const entry = table[slot] ?? 0;
        if (entry === 0) {
          const len = map.flatLen;
          if ((map.flatUsed + 1) * 2 <= mask + 1 && len < keys.length) {
            const normalized = value === 0 ? 0 : value;
            keys[len] = normalized;
            map.flatVals[len] = normalized;
            table[slot] = len + 1;
            map.flatLen = len + 1;
            map.flatUsed = map.flatUsed + 1;
            map.size = map.size + 1;
            map.numDirty = true;
            return true;
          }
          return false;
        }
        if (entry === flatTombstone) return false;
        if (keys[entry - 1] === value) return true;
        slot = (slot + 1) & mask;
      }
    }
    return false;
  }
  const mask = map.mask;
  if (mask > 0 && value === value) {
    const slot = (Math.imul(value >>> 0, 0x9e3779b1) >>> 0) & mask;
    if (map.numKeys[slot] === value) return true;
  }
  return false;
}

export {
  getScriptMap as scriptMapGet,
  hasScriptMap as scriptMapHas,
  setScriptMap as scriptMapSet,
  addScriptSet as scriptSetAdd,
};
