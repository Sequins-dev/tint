import {
  gcEpoch,
  hashString,
  referenceHash,
  usesAddressHash,
  type KeyEquivalence,
} from "./key-index.ts";
export { gcEpoch, referenceHash, usesAddressHash } from "./key-index.ts";

// Flat insertion-ordered hash map (V8 OrderedHashMap layout): keys and values
// live in dense parallel insertion-order lists (`entryKeys`, `entryValues`),
// `chains` links bucket collisions (`0` end of chain, `entry + 1` next entry,
// `removedChain` tombstone), and `buckets` maps power-of-two bucket indices
// (half the entry capacity, load <= 2) to bucket head `entry + 1` (`0` empty).
// Zero per-entry heap records, tombstone compaction on rebuild, bucket
// shrinking below 1/4 capacity, and zero-allocation in-place rehashing when
// `gcEpoch()` advances.
interface StoredUndefined<T> {
  readonly value: T;
}

export interface LinkedMap<K, V> {
  readonly keys: KeyEquivalence<K> | undefined;
  /** Dense insertion-order keys; allocated lazily on first insertion. */
  entryKeys: (K | undefined)[] | undefined;
  /** Parallel insertion-order values; length always equals `length`. */
  entryValues: (V | undefined)[] | undefined;
  /** Per-entry bucket chain link: 0 end of chain, entry + 1 next entry,
   * `removedChain` (0xffffffff) deleted tombstone. */
  chains: Uint32Array | undefined;
  /** Power-of-two bucket heads: 0 empty, entry + 1 head entry. */
  buckets: Uint32Array | undefined;
  /** Allocated lazily only when compaction shifts indices after deletions. */
  orders: Float64Array | undefined;
  /** Captured only when K admits undefined and undefined has been stored. */
  undefinedKey: StoredUndefined<K> | undefined;
  /** Captured only when V admits undefined and undefined has been stored. */
  undefinedValue: StoredUndefined<V> | undefined;
  /** Entries written since the last compaction or clear. */
  length: number;
  /** Live entries. */
  size: number;
  /** Order offset when `orders` is undefined: entry `i` has order `baseOrder + i + 1`. */
  baseOrder: number;
  /** Monotonic insertion counter; never resets on clear. */
  order: number;
  /** Incremented on compaction or clear so live cursors resync by order. */
  compactions: number;
  /** GC epoch at which address-hashed buckets were last built. */
  hashEpoch: number;
}

const initialCapacity = 8;
const removedChain = 0xffffffff;
const maximumCapacity = 0x20000000;
const maxSafeOrder = 9007199254740991;

function keyHash<K, V>(map: LinkedMap<K, V>, key: K): number {
  const keys = map.keys;
  if (keys !== undefined) {
    const value = keys.hash(key);
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
      throw "INVALID_KEY_HASH";
    return value;
  }
  return primitiveHash<K>(key);
}

/** String and number keys reach the type tests through unknown. */
function primitiveFallbackHash(key: unknown): number {
  if (typeof key === "string") return hashString(key);
  if (typeof key === "number") return key >>> 0;
  return 0;
}

/** Hash a key by value (bigint, string, number) or epoch-scoped address
 * (managed references). Specialized callers keep `key` unboxed so native
 * lowering dispatches `referenceHash(key)` directly without general boxing. */
function primitiveHash<K>(key: K): number {
  const hash = referenceHash(key);
  if (hash !== 0) return hash;
  return primitiveFallbackHash(key);
}

/** Murmur3's finalizer spreads sequential and patterned hashes across
 * power-of-two buckets. */
function bucketOf(hash: number, mask: number): number {
  let mixed = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35);
  return ((mixed ^ (mixed >>> 16)) >>> 0) & mask;
}

function readKeyAt<K>(
  keys: (K | undefined)[],
  index: number,
  undefinedKey: StoredUndefined<K> | undefined,
): K {
  const key = keys[index];
  if (key !== undefined) return key;
  if (undefinedKey !== undefined) return undefinedKey.value;
  throw "MAP_KEY_INVARIANT";
}

function readValueAt<V>(
  values: (V | undefined)[],
  index: number,
  undefinedValue: StoredUndefined<V> | undefined,
): V {
  const value = values[index];
  if (value !== undefined) return value;
  if (undefinedValue !== undefined) return undefinedValue.value;
  throw "MAP_VALUE_INVARIANT";
}

function sameKeySlow<K>(
  keys: (K | undefined)[],
  entry: number,
  key: K,
  undefKey: StoredUndefined<K> | undefined,
): boolean {
  const existing = readKeyAt<K>(keys, entry, undefKey);
  return existing === key || (existing !== existing && key !== key);
}

export function createMap<K, V>(): LinkedMap<K, V> {
  return createMapStorage<K, V>(undefined);
}

export function createMapWithKeys<K, V>(
  keys: KeyEquivalence<K>,
): LinkedMap<K, V> {
  return createMapStorage<K, V>(keys);
}

function createMapStorage<K, V>(
  keys: KeyEquivalence<K> | undefined,
): LinkedMap<K, V> {
  return {
    keys,
    entryKeys: undefined,
    entryValues: undefined,
    chains: undefined,
    buckets: undefined,
    orders: undefined,
    undefinedKey: undefined,
    undefinedValue: undefined,
    length: 0,
    size: 0,
    baseOrder: 0,
    order: 0,
    compactions: 0,
    hashEpoch: gcEpoch(),
  };
}

function findMap<K, V>(map: LinkedMap<K, V>, key: K, hash: number): number {
  // Custom key equivalence is decided once per lookup, not per probed entry;
  // the common case compares by SameValueZero inline.
  const buckets = map.buckets,
    chains = map.chains,
    entryKeys = map.entryKeys;
  if (buckets === undefined || chains === undefined || entryKeys === undefined)
    return -1;
  const keys = map.keys;
  if (keys !== undefined)
    return findMapWithKeys<K, V>(
      map,
      keys,
      entryKeys,
      buckets,
      chains,
      key,
      hash,
    );
  const bucketCount = buckets.length;
  if (bucketCount < 1) return -1;
  const undefKey = map.undefinedKey;
  let probe = buckets[bucketOf(hash, bucketCount - 1)] ?? 0;
  while (probe !== 0) {
    const entry = probe - 1;
    const existing = entryKeys[entry];
    if (
      (existing !== undefined
        ? existing === key
        : undefKey !== undefined && key === undefined) ||
      (key !== key && sameKeySlow<K>(entryKeys, entry, key, undefKey))
    )
      return entry;
    probe = chains[entry] ?? 0;
  }
  return -1;
}

function findMapWithKeys<K, V>(
  map: LinkedMap<K, V>,
  keys: KeyEquivalence<K>,
  entryKeys: (K | undefined)[],
  buckets: Uint32Array,
  chains: Uint32Array,
  key: K,
  hash: number,
): number {
  const bucketCount = buckets.length;
  if (bucketCount < 1) return -1;
  const undefKey = map.undefinedKey;
  let probe = buckets[bucketOf(hash, bucketCount - 1)] ?? 0;
  while (probe !== 0) {
    const entry = probe - 1;
    if (keys.equals(readKeyAt<K>(entryKeys, entry, undefKey), key))
      return entry;
    probe = chains[entry] ?? 0;
  }
  return -1;
}

/** Recompute address-based buckets and chains in place (zero allocations)
 * after a moving GC cycle. */
function rehashInPlace<K, V>(map: LinkedMap<K, V>): void {
  const buckets = map.buckets,
    chains = map.chains,
    entryKeys = map.entryKeys,
    length = map.length;
  const epoch = gcEpoch();
  if (
    buckets === undefined ||
    chains === undefined ||
    entryKeys === undefined ||
    length === 0
  ) {
    map.hashEpoch = epoch;
    return;
  }
  const bucketCount = buckets.length;
  if (bucketCount < 1) throw "map rehash invariant";
  buckets.fill(0);
  const mask = bucketCount - 1,
    undefKey = map.undefinedKey;
  for (let entry = 0; entry < length; entry++) {
    if (chains[entry] === removedChain) continue;
    const hash = primitiveHash<K>(readKeyAt<K>(entryKeys, entry, undefKey));
    const bucket = bucketOf(hash, mask);
    chains[entry] = buckets[bucket] ?? 0;
    buckets[bucket] = entry + 1;
  }
  map.hashEpoch = epoch;
}

/** Rebuild the table for `entryCapacity` entries (power of two >= 8, buckets
 * half as many). Without deletions, keys and values stay in place and only
 * `chains` and `buckets` grow. With deletions, tombstones are compacted. */
function rebuild<K, V>(map: LinkedMap<K, V>, entryCapacity: number): void {
  if (entryCapacity > maximumCapacity) throw "MAP_CAPACITY_LIMIT";
  const oldKeys = map.entryKeys,
    oldValues = map.entryValues,
    oldChains = map.chains,
    oldOrders = map.orders,
    length = map.length,
    bucketCount = entryCapacity >>> 1,
    nextChains = new Uint32Array(entryCapacity),
    nextBuckets = new Uint32Array(bucketCount),
    mask = bucketCount - 1,
    undefKey = map.undefinedKey,
    undefVal = map.undefinedValue;
  if (
    oldKeys === undefined ||
    oldValues === undefined ||
    oldChains === undefined ||
    length === 0
  ) {
    map.entryKeys = [];
    map.entryValues = [];
    map.chains = nextChains;
    map.buckets = nextBuckets;
    map.orders = undefined;
    map.length = 0;
    map.hashEpoch = gcEpoch();
    return;
  }
  let rehash = false;
  if (map.keys === undefined) {
    for (let entry = 0; entry < length; entry++) {
      if (oldChains[entry] !== removedChain) {
        rehash = usesAddressHash(readKeyAt<K>(oldKeys, entry, undefKey));
        break;
      }
    }
  }
  if (map.size === length && length <= entryCapacity) {
    const epoch = rehash ? gcEpoch() : map.hashEpoch;
    for (let entry = 0; entry < length; entry++) {
      const k = readKeyAt<K>(oldKeys, entry, undefKey);
      const bucket = bucketOf(keyHash<K, V>(map, k), mask);
      nextChains[entry] = nextBuckets[bucket] ?? 0;
      nextBuckets[bucket] = entry + 1;
    }
    if (oldOrders !== undefined) {
      const nextOrders = new Float64Array(entryCapacity);
      for (let entry = 0; entry < length; entry++)
        nextOrders[entry] = oldOrders[entry] ?? 0;
      map.orders = nextOrders;
    }
    map.chains = nextChains;
    map.buckets = nextBuckets;
    map.hashEpoch = epoch;
    if (rehash && map.hashEpoch !== gcEpoch()) rehashInPlace<K, V>(map);
    return;
  }
  const nextKeys: (K | undefined)[] = [],
    nextValues: (V | undefined)[] = [],
    nextOrders = new Float64Array(entryCapacity),
    baseOrder = map.baseOrder;
  const epoch = rehash ? gcEpoch() : map.hashEpoch;
  let write = 0;
  for (let entry = 0; entry < length; entry++) {
    if (oldChains[entry] === removedChain) continue;
    const k = readKeyAt<K>(oldKeys, entry, undefKey),
      v = readValueAt<V>(oldValues, entry, undefVal),
      ord =
        oldOrders === undefined
          ? baseOrder + entry + 1
          : (oldOrders[entry] ?? 0);
    const bucket = bucketOf(keyHash<K, V>(map, k), mask);
    nextKeys.push(k);
    nextValues.push(v);
    nextOrders[write] = ord;
    nextChains[write] = nextBuckets[bucket] ?? 0;
    write++;
    nextBuckets[bucket] = write;
  }
  map.entryKeys = nextKeys;
  map.entryValues = nextValues;
  map.chains = nextChains;
  map.buckets = nextBuckets;
  map.orders = nextOrders;
  map.length = write;
  map.compactions = map.compactions + 1;
  map.hashEpoch = epoch;
  if (rehash && map.hashEpoch !== gcEpoch()) rehashInPlace<K, V>(map);
}

export function hasMap<K, V>(map: LinkedMap<K, V>, key: K): boolean {
  if (
    map.keys === undefined &&
    usesAddressHash(key) &&
    map.hashEpoch !== gcEpoch()
  )
    rehashInPlace<K, V>(map);
  return hasMapHashed<K, V>(map, key, keyHash<K, V>(map, key));
}

export function getMap<K, V>(map: LinkedMap<K, V>, key: K): V | undefined {
  if (
    map.keys === undefined &&
    usesAddressHash(key) &&
    map.hashEpoch !== gcEpoch()
  )
    rehashInPlace<K, V>(map);
  return getMapHashed<K, V>(map, key, keyHash<K, V>(map, key));
}

/** Return true for insertion; updating an existing value does not allocate. */
export function setMap<K, V>(map: LinkedMap<K, V>, key: K, value: V): boolean {
  if (
    map.keys === undefined &&
    usesAddressHash(key) &&
    map.hashEpoch !== gcEpoch()
  )
    rehashInPlace<K, V>(map);
  const inserted = setMapHashed<K, V>(map, key, value, keyHash<K, V>(map, key));
  if (
    inserted &&
    map.keys === undefined &&
    usesAddressHash(key) &&
    map.hashEpoch !== gcEpoch()
  )
    rehashInPlace<K, V>(map);
  return inserted;
}

export function deleteMap<K, V>(map: LinkedMap<K, V>, key: K): boolean {
  if (
    map.keys === undefined &&
    usesAddressHash(key) &&
    map.hashEpoch !== gcEpoch()
  )
    rehashInPlace<K, V>(map);
  return deleteMapHashed<K, V>(map, key, keyHash<K, V>(map, key));
}

// Operations on a precomputed key hash.
export function hasMapHashed<K, V>(
  map: LinkedMap<K, V>,
  key: K,
  hash: number,
): boolean {
  return findMap<K, V>(map, key, hash) >= 0;
}

export function getMapHashed<K, V>(
  map: LinkedMap<K, V>,
  key: K,
  hash: number,
): V | undefined {
  const entry = findMap<K, V>(map, key, hash);
  if (entry < 0) return undefined;
  const values = map.entryValues;
  if (values === undefined) return undefined;
  return readValueAt<V>(values, entry, map.undefinedValue);
}

export function setMapHashed<K, V>(
  map: LinkedMap<K, V>,
  key: K,
  value: V,
  hash: number,
): boolean {
  const existing = findMap<K, V>(map, key, hash);
  if (existing >= 0) {
    const values = map.entryValues;
    if (values === undefined) throw "map storage invariant";
    if (value === undefined && map.undefinedValue === undefined)
      map.undefinedValue = { value };
    values[existing] = value;
    return false;
  }
  if (map.order >= maxSafeOrder) throw "MAP_ORDER_LIMIT";
  let insertHash = hash;
  const existingChains = map.chains,
    existingBuckets = map.buckets,
    existingKeys = map.entryKeys,
    existingValues = map.entryValues;
  if (
    existingChains === undefined ||
    existingBuckets === undefined ||
    existingKeys === undefined ||
    existingValues === undefined
  ) {
    map.entryKeys = [];
    map.entryValues = [];
    map.chains = new Uint32Array(initialCapacity);
    map.buckets = new Uint32Array(initialCapacity >>> 1);
    if (map.keys === undefined && usesAddressHash(key)) {
      const epoch = gcEpoch();
      if (map.hashEpoch !== epoch) {
        map.hashEpoch = epoch;
        insertHash = primitiveHash<K>(key);
      }
    }
  } else if (map.length >= existingChains.length) {
    let nextCapacity = existingChains.length;
    if (map.size * 2 >= existingChains.length)
      nextCapacity = existingChains.length * 2;
    else if (
      map.size * 4 < existingChains.length &&
      existingChains.length > initialCapacity
    ) {
      nextCapacity = initialCapacity;
      while (nextCapacity < map.size * 2) nextCapacity *= 2;
    }
    rebuild<K, V>(map, nextCapacity);
    if (map.keys === undefined && usesAddressHash(key))
      insertHash = primitiveHash<K>(key);
  }
  const chains = map.chains,
    buckets = map.buckets,
    entryKeys = map.entryKeys,
    entryValues = map.entryValues;
  if (
    chains === undefined ||
    buckets === undefined ||
    entryKeys === undefined ||
    entryValues === undefined
  )
    throw "map storage invariant";
  if (key === undefined && map.undefinedKey === undefined)
    map.undefinedKey = { value: key };
  if (value === undefined && map.undefinedValue === undefined)
    map.undefinedValue = { value };
  const order = map.order + 1,
    entry = map.length;
  entryKeys.push(key);
  entryValues.push(value);
  const orders = map.orders;
  if (orders !== undefined) orders[entry] = order;
  const bucket = bucketOf(insertHash, buckets.length - 1);
  chains[entry] = buckets[bucket] ?? 0;
  buckets[bucket] = entry + 1;
  map.length = entry + 1;
  map.size = map.size + 1;
  map.order = order;
  return true;
}

export function deleteMapHashed<K, V>(
  map: LinkedMap<K, V>,
  key: K,
  hash: number,
): boolean {
  const buckets = map.buckets,
    chains = map.chains,
    entryKeys = map.entryKeys,
    entryValues = map.entryValues;
  if (
    buckets === undefined ||
    chains === undefined ||
    entryKeys === undefined ||
    entryValues === undefined
  )
    return false;
  const bucketCount = buckets.length;
  if (bucketCount < 1) return false;
  const bucket = bucketOf(hash, bucketCount - 1),
    keys = map.keys,
    undefKey = map.undefinedKey;
  let prev = -1,
    probe = buckets[bucket] ?? 0;
  while (probe !== 0) {
    const entry = probe - 1;
    let matched = false;
    if (keys !== undefined) {
      matched = keys.equals(readKeyAt<K>(entryKeys, entry, undefKey), key);
    } else {
      const existing = entryKeys[entry];
      matched =
        (existing !== undefined
          ? existing === key
          : undefKey !== undefined && key === undefined) ||
        (key !== key && sameKeySlow<K>(entryKeys, entry, key, undefKey));
    }
    if (matched) {
      const nextLink = chains[entry] ?? 0;
      if (prev < 0) buckets[bucket] = nextLink;
      else chains[prev] = nextLink;
      chains[entry] = removedChain;
      if (typeof key !== "number") entryKeys[entry] = undefined;
      const existingValue = entryValues[entry];
      if (typeof existingValue !== "number") entryValues[entry] = undefined;
      map.size = map.size - 1;
      if (map.size === 0) {
        clearMap<K, V>(map);
      } else if (
        map.size * 4 < chains.length &&
        chains.length > initialCapacity
      ) {
        let nextCapacity = initialCapacity;
        while (nextCapacity < map.size * 2) nextCapacity *= 2;
        rebuild<K, V>(map, nextCapacity);
      }
      return true;
    }
    prev = entry;
    probe = chains[entry] ?? 0;
  }
  return false;
}

export function clearMap<K, V>(map: LinkedMap<K, V>): void {
  map.entryKeys = undefined;
  map.entryValues = undefined;
  map.chains = undefined;
  map.buckets = undefined;
  map.orders = undefined;
  map.length = 0;
  map.size = 0;
  map.baseOrder = map.order;
  map.compactions = map.compactions + 1;
  map.hashEpoch = gcEpoch();
}

export function sizeMap<K, V>(map: LinkedMap<K, V>): number {
  return map.size;
}

/** Live insertion-order cursor. Exhaustion releases the collection permanently. */
export interface MapCursor<K, V> {
  map: LinkedMap<K, V> | undefined;
  index: number;
  after: number;
  compactions: number;
  hasCurrent: boolean;
  currentKey: K | undefined;
  currentValue: V | undefined;
  undefinedKey: StoredUndefined<K> | undefined;
  undefinedValue: StoredUndefined<V> | undefined;
}

export function createMapCursor<K, V>(map: LinkedMap<K, V>): MapCursor<K, V> {
  return {
    map,
    index: 0,
    after: 0,
    compactions: map.compactions,
    hasCurrent: false,
    currentKey: undefined,
    currentValue: undefined,
    undefinedKey: undefined,
    undefinedValue: undefined,
  };
}

export function advanceMapCursor<K, V>(cursor: MapCursor<K, V>): boolean {
  const map = cursor.map;
  cursor.hasCurrent = false;
  cursor.currentKey = undefined;
  cursor.currentValue = undefined;
  cursor.undefinedKey = undefined;
  cursor.undefinedValue = undefined;
  if (map === undefined) return false;
  const length = map.length,
    entryKeys = map.entryKeys,
    entryValues = map.entryValues,
    chains = map.chains;
  if (
    entryKeys === undefined ||
    entryValues === undefined ||
    chains === undefined ||
    length === 0
  ) {
    cursor.map = undefined;
    return false;
  }
  const orders = map.orders,
    baseOrder = map.baseOrder;
  let index = cursor.index;
  if (cursor.compactions !== map.compactions) {
    index = 0;
    while (index < length) {
      if (chains[index] !== removedChain) {
        const ord =
          orders === undefined ? baseOrder + index + 1 : (orders[index] ?? 0);
        if (ord > cursor.after) break;
      }
      index++;
    }
    cursor.compactions = map.compactions;
  } else {
    while (index < length && chains[index] === removedChain) index++;
  }
  if (index >= length) {
    cursor.map = undefined;
    return false;
  }
  cursor.currentKey = entryKeys[index];
  cursor.currentValue = entryValues[index];
  cursor.undefinedKey = map.undefinedKey;
  cursor.undefinedValue = map.undefinedValue;
  cursor.hasCurrent = true;
  cursor.after =
    orders === undefined ? baseOrder + index + 1 : (orders[index] ?? 0);
  cursor.index = index + 1;
  return true;
}

export function readMapCursorKey<K, V>(cursor: MapCursor<K, V>): K {
  if (!cursor.hasCurrent) throw "MAP_CURSOR_NOT_POSITIONED";
  const key = cursor.currentKey;
  if (key !== undefined) return key;
  const undef = cursor.undefinedKey;
  if (undef !== undefined) return undef.value;
  throw "MAP_CURSOR_KEY_INVARIANT";
}

export function readMapCursorValue<K, V>(cursor: MapCursor<K, V>): V {
  if (!cursor.hasCurrent) throw "MAP_CURSOR_NOT_POSITIONED";
  const value = cursor.currentValue;
  if (value !== undefined) return value;
  const undef = cursor.undefinedValue;
  if (undef !== undefined) return undef.value;
  throw "MAP_CURSOR_VALUE_INVARIANT";
}
