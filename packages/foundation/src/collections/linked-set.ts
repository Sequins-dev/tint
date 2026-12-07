import {
  gcEpoch,
  hashString,
  referenceHash,
  usesAddressHash,
} from "./key-index.ts";
export { gcEpoch, referenceHash, usesAddressHash } from "./key-index.ts";

// Flat insertion-ordered hash set (V8 OrderedHashSet layout): members live in
// a dense insertion-order list (`members`), `chains` links bucket collisions
// (`0` end of chain, `entry + 1` next entry, `removedChain` tombstone), and
// `buckets` maps power-of-two bucket indices (half the entry capacity,
// load <= 2) to bucket head `entry + 1` (`0` empty). Zero per-entry heap
// records, tombstone compaction on rebuild, bucket shrinking below 1/4
// capacity, and zero-allocation in-place rehashing when `gcEpoch()` advances.
interface StoredUndefined<T> {
  readonly value: T;
}

/** Insertion-ordered members. String, number and BigInt members hash by value;
 * managed references hash by epoch-scoped address and rehash in place on GC. */
export interface LinkedSet<T> {
  /** Dense insertion-order members; allocated lazily on first insertion. */
  members: (T | undefined)[] | undefined;
  /** Per-entry bucket chain link: 0 end of chain, entry + 1 next entry,
   * `removedChain` (0xffffffff) deleted tombstone. */
  chains: Uint32Array | undefined;
  /** Power-of-two bucket heads: 0 empty, entry + 1 head entry. */
  buckets: Uint32Array | undefined;
  /** Allocated lazily only when compaction shifts indices after deletions. */
  orders: Float64Array | undefined;
  /** Captured only when T admits undefined and undefined has been stored. */
  undefinedMember: StoredUndefined<T> | undefined;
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

function valueFallbackHash(value: unknown): number {
  if (typeof value === "string") return hashString(value);
  return typeof value === "number" ? value >>> 0 : 0;
}

function valueHash<T>(value: T): number {
  const hash = referenceHash(value);
  if (hash !== 0) return hash;
  return valueFallbackHash(value);
}

/** Murmur3's finalizer spreads sequential and patterned hashes across
 * power-of-two buckets. */
function bucketOf(hash: number, mask: number): number {
  let mixed = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35);
  return ((mixed ^ (mixed >>> 16)) >>> 0) & mask;
}

function readMemberAt<T>(
  members: (T | undefined)[],
  index: number,
  undefinedMember: StoredUndefined<T> | undefined,
): T {
  const value = members[index];
  if (value !== undefined) return value;
  if (undefinedMember !== undefined) return undefinedMember.value;
  throw "SET_MEMBER_INVARIANT";
}

function sameValueSlow<T>(
  members: (T | undefined)[],
  entry: number,
  value: T,
  undefMember: StoredUndefined<T> | undefined,
): boolean {
  const existing = readMemberAt<T>(members, entry, undefMember);
  return existing === value || (existing !== existing && value !== value);
}

export function createSet<T>(): LinkedSet<T> {
  return {
    members: undefined,
    chains: undefined,
    buckets: undefined,
    orders: undefined,
    undefinedMember: undefined,
    length: 0,
    size: 0,
    baseOrder: 0,
    order: 0,
    compactions: 0,
    hashEpoch: gcEpoch(),
  };
}

function findSet<T>(set: LinkedSet<T>, value: T, hash: number): number {
  const buckets = set.buckets,
    chains = set.chains,
    members = set.members;
  if (buckets === undefined || chains === undefined || members === undefined)
    return -1;
  const bucketCount = buckets.length;
  if (bucketCount < 1) return -1;
  const undefMember = set.undefinedMember;
  let probe = buckets[bucketOf(hash, bucketCount - 1)] ?? 0;
  while (probe !== 0) {
    const entry = probe - 1;
    const existing = members[entry];
    if (
      (existing !== undefined
        ? existing === value
        : undefMember !== undefined && value === undefined) ||
      (value !== value && sameValueSlow<T>(members, entry, value, undefMember))
    )
      return entry;
    probe = chains[entry] ?? 0;
  }
  return -1;
}

/** Recompute address-based buckets and chains in place (zero allocations)
 * after a moving GC cycle. */
function rehashInPlace<T>(set: LinkedSet<T>): void {
  const buckets = set.buckets,
    chains = set.chains,
    members = set.members,
    length = set.length;
  const epoch = gcEpoch();
  if (
    buckets === undefined ||
    chains === undefined ||
    members === undefined ||
    length === 0
  ) {
    set.hashEpoch = epoch;
    return;
  }
  const bucketCount = buckets.length;
  if (bucketCount < 1) throw "set rehash invariant";
  buckets.fill(0);
  const mask = bucketCount - 1,
    undefMember = set.undefinedMember;
  for (let entry = 0; entry < length; entry++) {
    if (chains[entry] === removedChain) continue;
    const hash = valueHash<T>(readMemberAt<T>(members, entry, undefMember));
    const bucket = bucketOf(hash, mask);
    chains[entry] = buckets[bucket] ?? 0;
    buckets[bucket] = entry + 1;
  }
  set.hashEpoch = epoch;
}

/** Rebuild the table for `entryCapacity` entries (power of two >= 8, buckets
 * half as many). Without deletions, members stay in place and only `chains`
 * and `buckets` grow. With deletions, tombstones are compacted. */
function rebuild<T>(set: LinkedSet<T>, entryCapacity: number): void {
  if (entryCapacity > maximumCapacity) throw "SET_CAPACITY_LIMIT";
  const oldMembers = set.members,
    oldChains = set.chains,
    oldOrders = set.orders,
    length = set.length,
    bucketCount = entryCapacity >>> 1,
    nextChains = new Uint32Array(entryCapacity),
    nextBuckets = new Uint32Array(bucketCount),
    mask = bucketCount - 1,
    undefMember = set.undefinedMember;
  if (oldMembers === undefined || oldChains === undefined || length === 0) {
    set.members = [];
    set.chains = nextChains;
    set.buckets = nextBuckets;
    set.orders = undefined;
    set.length = 0;
    set.hashEpoch = gcEpoch();
    return;
  }
  let rehash = false;
  for (let entry = 0; entry < length; entry++) {
    if (oldChains[entry] !== removedChain) {
      rehash = usesAddressHash(readMemberAt<T>(oldMembers, entry, undefMember));
      break;
    }
  }
  if (set.size === length && length <= entryCapacity) {
    const epoch = rehash ? gcEpoch() : set.hashEpoch;
    for (let entry = 0; entry < length; entry++) {
      const v = readMemberAt<T>(oldMembers, entry, undefMember);
      const bucket = bucketOf(valueHash<T>(v), mask);
      nextChains[entry] = nextBuckets[bucket] ?? 0;
      nextBuckets[bucket] = entry + 1;
    }
    if (oldOrders !== undefined) {
      const nextOrders = new Float64Array(entryCapacity);
      for (let entry = 0; entry < length; entry++)
        nextOrders[entry] = oldOrders[entry] ?? 0;
      set.orders = nextOrders;
    }
    set.chains = nextChains;
    set.buckets = nextBuckets;
    set.hashEpoch = epoch;
    if (rehash && set.hashEpoch !== gcEpoch()) rehashInPlace<T>(set);
    return;
  }
  const nextMembers: (T | undefined)[] = [],
    nextOrders = new Float64Array(entryCapacity),
    baseOrder = set.baseOrder;
  const epoch = rehash ? gcEpoch() : set.hashEpoch;
  let write = 0;
  for (let entry = 0; entry < length; entry++) {
    if (oldChains[entry] === removedChain) continue;
    const v = readMemberAt<T>(oldMembers, entry, undefMember),
      ord =
        oldOrders === undefined
          ? baseOrder + entry + 1
          : (oldOrders[entry] ?? 0);
    const bucket = bucketOf(valueHash<T>(v), mask);
    nextMembers.push(v);
    nextOrders[write] = ord;
    nextChains[write] = nextBuckets[bucket] ?? 0;
    write++;
    nextBuckets[bucket] = write;
  }
  set.members = nextMembers;
  set.chains = nextChains;
  set.buckets = nextBuckets;
  set.orders = nextOrders;
  set.length = write;
  set.compactions = set.compactions + 1;
  set.hashEpoch = epoch;
  if (rehash && set.hashEpoch !== gcEpoch()) rehashInPlace<T>(set);
}

export function hasSet<T>(set: LinkedSet<T>, value: T): boolean {
  if (usesAddressHash(value) && set.hashEpoch !== gcEpoch())
    rehashInPlace<T>(set);
  return findSet<T>(set, value, valueHash<T>(value)) >= 0;
}

/** Return whether a new member was added. Duplicate insertion does not allocate. */
export function addSet<T>(set: LinkedSet<T>, value: T): boolean {
  if (usesAddressHash(value) && set.hashEpoch !== gcEpoch())
    rehashInPlace<T>(set);
  const hash = valueHash<T>(value);
  if (findSet<T>(set, value, hash) >= 0) return false;
  appendSet<T>(set, value, hash);
  if (usesAddressHash(value) && set.hashEpoch !== gcEpoch())
    rehashInPlace<T>(set);
  return true;
}

function appendSet<T>(set: LinkedSet<T>, value: T, hash: number): void {
  if (set.order >= maxSafeOrder) throw "SET_ORDER_LIMIT";
  let insertHash = hash;
  const existingChains = set.chains,
    existingBuckets = set.buckets,
    existingMembers = set.members;
  if (
    existingChains === undefined ||
    existingBuckets === undefined ||
    existingMembers === undefined
  ) {
    set.members = [];
    set.chains = new Uint32Array(initialCapacity);
    set.buckets = new Uint32Array(initialCapacity >>> 1);
    if (usesAddressHash(value)) {
      const epoch = gcEpoch();
      if (set.hashEpoch !== epoch) {
        set.hashEpoch = epoch;
        insertHash = valueHash<T>(value);
      }
    }
  } else if (set.length >= existingChains.length) {
    let nextCapacity = existingChains.length;
    if (set.size * 2 >= existingChains.length)
      nextCapacity = existingChains.length * 2;
    else if (
      set.size * 4 < existingChains.length &&
      existingChains.length > initialCapacity
    ) {
      nextCapacity = initialCapacity;
      while (nextCapacity < set.size * 2) nextCapacity *= 2;
    }
    rebuild<T>(set, nextCapacity);
    if (usesAddressHash(value)) insertHash = valueHash<T>(value);
  }
  const chains = set.chains,
    buckets = set.buckets,
    members = set.members;
  if (chains === undefined || buckets === undefined || members === undefined)
    throw "set storage invariant";
  if (value === undefined && set.undefinedMember === undefined)
    set.undefinedMember = { value };
  const order = set.order + 1,
    entry = set.length;
  members.push(value);
  const orders = set.orders;
  if (orders !== undefined) orders[entry] = order;
  const bucket = bucketOf(insertHash, buckets.length - 1);
  chains[entry] = buckets[bucket] ?? 0;
  buckets[bucket] = entry + 1;
  set.length = entry + 1;
  set.size = set.size + 1;
  set.order = order;
}

/** Copy the live insertion sequence in linear time. Storage and order counters
 * are independent; member values retain their identity. The source is not mutated. */
export function cloneSet<T>(source: LinkedSet<T>): LinkedSet<T> {
  const result = createSet<T>();
  const srcMembers = source.members,
    srcChains = source.chains,
    srcLength = source.length,
    srcSize = source.size;
  if (
    srcMembers === undefined ||
    srcChains === undefined ||
    srcSize === 0 ||
    srcLength === 0
  )
    return result;
  let entryCapacity = initialCapacity;
  while (entryCapacity < srcSize) entryCapacity *= 2;
  if (entryCapacity > maximumCapacity) throw "SET_CAPACITY_LIMIT";
  const bucketCount = entryCapacity >>> 1,
    nextMembers: (T | undefined)[] = [],
    nextChains = new Uint32Array(entryCapacity),
    nextBuckets = new Uint32Array(bucketCount),
    mask = bucketCount - 1,
    undefMember = source.undefinedMember;
  let rehash = false;
  for (let i = 0; i < srcLength; i++) {
    if (srcChains[i] !== removedChain) {
      rehash = usesAddressHash(readMemberAt<T>(srcMembers, i, undefMember));
      break;
    }
  }
  const epoch = rehash ? gcEpoch() : result.hashEpoch;
  let write = 0;
  for (let i = 0; i < srcLength; i++) {
    if (srcChains[i] === removedChain) continue;
    const v = readMemberAt<T>(srcMembers, i, undefMember);
    const bucket = bucketOf(valueHash<T>(v), mask);
    nextMembers.push(v);
    nextChains[write] = nextBuckets[bucket] ?? 0;
    write++;
    nextBuckets[bucket] = write;
  }
  result.members = nextMembers;
  result.chains = nextChains;
  result.buckets = nextBuckets;
  result.undefinedMember = undefMember;
  result.length = write;
  result.size = write;
  result.order = write;
  result.hashEpoch = epoch;
  if (rehash && result.hashEpoch !== gcEpoch()) rehashInPlace<T>(result);
  return result;
}

export function deleteSet<T>(set: LinkedSet<T>, value: T): boolean {
  if (usesAddressHash(value) && set.hashEpoch !== gcEpoch())
    rehashInPlace<T>(set);
  const buckets = set.buckets,
    chains = set.chains,
    members = set.members;
  if (buckets === undefined || chains === undefined || members === undefined)
    return false;
  const bucketCount = buckets.length;
  if (bucketCount < 1) return false;
  const bucket = bucketOf(valueHash<T>(value), bucketCount - 1),
    undefMember = set.undefinedMember;
  let prev = -1,
    probe = buckets[bucket] ?? 0;
  while (probe !== 0) {
    const entry = probe - 1;
    const existing = members[entry];
    if (
      (existing !== undefined
        ? existing === value
        : undefMember !== undefined && value === undefined) ||
      (value !== value && sameValueSlow<T>(members, entry, value, undefMember))
    ) {
      const nextLink = chains[entry] ?? 0;
      if (prev < 0) buckets[bucket] = nextLink;
      else chains[prev] = nextLink;
      chains[entry] = removedChain;
      if (typeof value !== "number") members[entry] = undefined;
      set.size = set.size - 1;
      if (set.size === 0) {
        clearSet<T>(set);
      } else if (
        set.size * 4 < chains.length &&
        chains.length > initialCapacity
      ) {
        let nextCapacity = initialCapacity;
        while (nextCapacity < set.size * 2) nextCapacity *= 2;
        rebuild<T>(set, nextCapacity);
      }
      return true;
    }
    prev = entry;
    probe = chains[entry] ?? 0;
  }
  return false;
}

export function clearSet<T>(set: LinkedSet<T>): void {
  set.members = undefined;
  set.chains = undefined;
  set.buckets = undefined;
  set.orders = undefined;
  set.length = 0;
  set.size = 0;
  set.baseOrder = set.order;
  set.compactions = set.compactions + 1;
  set.hashEpoch = gcEpoch();
}

export function sizeSet<T>(set: LinkedSet<T>): number {
  return set.size;
}

/** Cursor state is private to these operations; exhaustion releases the set. */
export interface SetCursor<T> {
  set: LinkedSet<T> | undefined;
  index: number;
  after: number;
  compactions: number;
  hasCurrent: boolean;
  currentValue: T | undefined;
  undefinedMember: StoredUndefined<T> | undefined;
}

export function createSetCursor<T>(set: LinkedSet<T>): SetCursor<T> {
  return {
    set,
    index: 0,
    after: 0,
    compactions: set.compactions,
    hasCurrent: false,
    currentValue: undefined,
    undefinedMember: undefined,
  };
}

export function advanceSetCursor<T>(cursor: SetCursor<T>): boolean {
  const set = cursor.set;
  cursor.hasCurrent = false;
  cursor.currentValue = undefined;
  cursor.undefinedMember = undefined;
  if (set === undefined) return false;
  const length = set.length,
    members = set.members,
    chains = set.chains;
  if (members === undefined || chains === undefined || length === 0) {
    cursor.set = undefined;
    return false;
  }
  const orders = set.orders,
    baseOrder = set.baseOrder;
  let index = cursor.index;
  if (cursor.compactions !== set.compactions) {
    index = 0;
    while (index < length) {
      if (chains[index] !== removedChain) {
        const ord =
          orders === undefined ? baseOrder + index + 1 : (orders[index] ?? 0);
        if (ord > cursor.after) break;
      }
      index++;
    }
    cursor.compactions = set.compactions;
  } else {
    while (index < length && chains[index] === removedChain) index++;
  }
  if (index >= length) {
    cursor.set = undefined;
    return false;
  }
  cursor.currentValue = members[index];
  cursor.undefinedMember = set.undefinedMember;
  cursor.hasCurrent = true;
  cursor.after =
    orders === undefined ? baseOrder + index + 1 : (orders[index] ?? 0);
  cursor.index = index + 1;
  return true;
}

export function readSetCursor<T>(cursor: SetCursor<T>): T {
  if (!cursor.hasCurrent) throw "SET_CURSOR_NOT_POSITIONED";
  const value = cursor.currentValue;
  if (value !== undefined) return value;
  const undef = cursor.undefinedMember;
  if (undef !== undefined) return undef.value;
  throw "SET_CURSOR_VALUE_INVARIANT";
}
