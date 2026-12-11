import {
  createExternalMemoryRegistry,
  type ExternalMemoryRegistry,
} from "./tracing/external-memory.ts";
import {
  sharedBlockHoldSlot,
  type SharedBlockSpace,
  type SharedStringSpace,
} from "./tracing/cheney.ts";
import {
  nativeIdentityHoldTableOffset,
  nativeIdentitySharedBlockHoldTableOffset,
} from "@tint/abi/host";
import {
  sharedBlockAddressOffset,
  sharedBlockDescriptorBytes,
  sharedBlockFree,
  sharedBlockGenerationOffset,
  sharedBlockNextFreeOffset,
  sharedBlockPublished,
  sharedBlockRefsOffset,
  sharedBlockReservationOffset,
  sharedBlockStateOffset,
  sharedRegistryFreeHeadOffset,
  sharedRegistryHeaderBytes,
  sharedRegistryLiveCountOffset,
  sharedRegistryLockOffset,
  sharedRegistryNextSegmentOffset,
  sharedRegistryPublishedCountOffset,
  sharedRegistryReservedBytesOffset,
  sharedRegistrySegmentCapacityOffset,
  sharedSegmentHeaderBytes,
  sharedSegmentNextOffset,
} from "@tint/abi/shared-block";
import {
  compareExchangeMemoryWord,
  configureExternalMemory,
  currentContextDomain,
  loadAcquireMemoryWord,
  mapMemory,
  permanentArrayAddress,
  readMemoryWord,
  releaseMemory,
  spinPause,
  storeReleaseMemoryWord,
  unmapMemory,
  writeMemoryWord,
} from "./intrinsics/memory.ts";

// Memory outside the managed heap that collector runtimes account for:
// registered external windows, and the isolate's holds on the process's
// shared string bodies.

/** Called on the permanent control allocator before managed allocation starts.
 * Collector reads and the application registrar share this one policy object. */
export function initializeExternalMemory(
  managedBase: number,
  managedLength: number,
  controlBase: number,
  controlLength: number,
  imageBase: number,
  imageLength: number,
  stackBase: number,
  stackLength: number,
): ExternalMemoryRegistry {
  const storage = new Float64Array(129),
    reserved = new Float64Array(8);
  reserved[0] = managedBase;
  reserved[1] = managedLength;
  reserved[2] = controlBase;
  reserved[3] = controlLength;
  reserved[4] = imageBase;
  reserved[5] = imageLength;
  reserved[6] = stackBase;
  reserved[7] = stackLength;
  const registry = createExternalMemoryRegistry(storage, reserved);
  if (registry === undefined) throw "INVALID_EXTERNAL_MEMORY_WINDOWS";
  if (configureExternalMemory(registry.register) !== 0)
    throw "INVALID_EXTERNAL_MEMORY_PUBLICATION";
  return registry;
}

// --- Shared string bodies (docs/design-worker-runtime.md) -------------------
//
// The process's shared string arena: every isolate may reference a body's
// string object directly, as it does an image literal (strings are flat,
// immutable and identity-free, so sharing one is unobservable).
// - A control page records the arena: a spin lock, the reservation's base
//   and granule size, a soft cap, statistics and two granule maps (allocated,
//   and free but still resident).
// - The reservation is one private anonymous mapping, made by the first
//   isolate that needs it and kept for the process's lifetime, so collectors
//   recognise a body reference with one range check (SharedStringSpace).
// - A body is whole granules: a reference count, its granule count, then a
//   flat string object copied verbatim, so a reference names the body's
//   first granule.
// Mutators allocate bodies (shared-string-arena.ts) and collector runtimes
// free them; both access every word atomically as an exact integer (map
// words use only their low 32 bits).

/** Atomic access to the control page and bodies, with the readMemoryWord
 * window contract: (address, byteLength, offset) of a live mapping. */
export interface SharedStringMemory {
  load(address: number, byteLength: number, offset: number): number;
  store(
    address: number,
    byteLength: number,
    offset: number,
    value: number,
  ): void;
  /** The word observed; replacement is stored only when it equals
   * `expected`. */
  exchange(
    address: number,
    byteLength: number,
    offset: number,
    expected: number,
    replacement: number,
  ): number;
}
/** Returns a granule-aligned range of the reservation to the OS (it reads as
 * zero afterwards): true when it did. Only collector runtimes can, inside the
 * releasable window the mutator recorded in the isolate's identity page when
 * it attached to the arena (memory-release refuses any other range outside
 * the managed mapping). A refused release is counted and leaves the body
 * resident; it is never the normal path. */
export type SharedStringRelease = (
  address: number,
  byteLength: number,
) => boolean;

export const sharedStringControlBytes = 16384;
/** The reservation's size: the most body bytes the process can share. */
export const sharedStringReservationBytes = 268435456;
/** Body layout: the reference count, the granule count, then the string. */
export const sharedStringObjectOffset = 16;
export const sharedStringBodyRefs = 0;
export const sharedStringBodyGranules = 8;
// Control page words.
export const sharedStringArenaMagicValue = 0x54535431;
export const sharedStringArenaMagic = 0;
const arenaLock = 8;
export const sharedStringArenaBaseWord = 16;
export const sharedStringArenaShiftWord = 24;
export const sharedStringArenaGranules = 32;
export const sharedStringArenaCap = 40;
export const sharedStringArenaLiveGranules = 48;
export const sharedStringArenaLiveBodies = 56;
export const sharedStringArenaFallbacks = 64;
export const sharedStringArenaCreated = 72;
export const sharedStringArenaResident = 80;
export const sharedStringArenaHint = 88;
/** Releases a collector runtime asked for and the host refused. */
export const sharedStringArenaRefused = 96;
export const sharedStringAllocatedMap = 128;
export function sharedStringResidentMap(granules: number): number {
  return sharedStringAllocatedMap + Math.ceil(granules / 32) * 8;
}
/** log2 of the granule size for a kernel page size: at least 16 KiB, and a
 * whole page, so bodies release by pages. */
export function sharedStringShift(pageBytes: number): number {
  let shift = 14;
  while (1 << shift < pageBytes) shift++;
  return shift;
}
/** Granules in the reservation for granule shift `shift`. */
export function sharedStringGranules(shift: number): number {
  return Math.floor(sharedStringReservationBytes / (1 << shift));
}

export function lockSharedStringArena(
  memory: SharedStringMemory,
  control: number,
): void {
  while (
    memory.exchange(control, sharedStringControlBytes, arenaLock, 0, 1) !== 0
  );
}
export function unlockSharedStringArena(
  memory: SharedStringMemory,
  control: number,
): void {
  memory.store(control, sharedStringControlBytes, arenaLock, 0);
}
/** Adds `delta` to a control word; the caller holds the lock. */
export function addSharedStringCount(
  memory: SharedStringMemory,
  control: number,
  offset: number,
  delta: number,
): void {
  memory.store(
    control,
    sharedStringControlBytes,
    offset,
    memory.load(control, sharedStringControlBytes, offset) + delta,
  );
}
/** Sets (or clears) the bits of granules [start, start + count) in the map at
 * `map` and returns how many were set before; the caller holds the lock. */
export function updateSharedStringRun(
  memory: SharedStringMemory,
  control: number,
  map: number,
  start: number,
  count: number,
  set: boolean,
): number {
  let previous = 0,
    granule = start;
  const end = start + count;
  while (granule < end) {
    const low = granule & 31,
      high = Math.min(32, low + end - granule),
      mask =
        high === 32
          ? (0xffffffff << low) >>> 0
          : (((1 << high) >>> 0) - ((1 << low) >>> 0)) >>> 0,
      offset = map + (granule >>> 5) * 8,
      word = memory.load(control, sharedStringControlBytes, offset);
    let bits = (word & mask) >>> 0;
    while (bits !== 0) {
      bits = (bits & (bits - 1)) >>> 0;
      previous++;
    }
    memory.store(
      control,
      sharedStringControlBytes,
      offset,
      set ? (word | mask) >>> 0 : (word & ~mask) >>> 0,
    );
    granule += high - low;
  }
  return previous;
}
/** Drops one reference and frees the body with its last, returning its pages
 * through `release` when given (they stay resident otherwise). True when the
 * body was freed. */
export function releaseSharedStringBody(
  memory: SharedStringMemory,
  control: number,
  base: number,
  body: number,
  release: SharedStringRelease | undefined,
): boolean {
  let refs = memory.load(body, sharedStringObjectOffset, sharedStringBodyRefs);
  for (;;) {
    if (refs <= 0) throw "SHARED_STRING_RELEASE";
    const seen = memory.exchange(
      body,
      sharedStringObjectOffset,
      sharedStringBodyRefs,
      refs,
      refs - 1,
    );
    if (seen === refs) break;
    refs = seen;
  }
  if (refs > 1) return false;
  const shift = memory.load(
      control,
      sharedStringControlBytes,
      sharedStringArenaShiftWord,
    ),
    count = memory.load(
      body,
      sharedStringObjectOffset,
      sharedStringBodyGranules,
    ),
    start = (body - base) / (1 << shift);
  const released = release !== undefined && release(body, count * (1 << shift));
  lockSharedStringArena(memory, control);
  const granules = memory.load(
    control,
    sharedStringControlBytes,
    sharedStringArenaGranules,
  );
  updateSharedStringRun(
    memory,
    control,
    sharedStringAllocatedMap,
    start,
    count,
    false,
  );
  if (release !== undefined && !released)
    addSharedStringCount(memory, control, sharedStringArenaRefused, 1);
  if (!released) {
    updateSharedStringRun(
      memory,
      control,
      sharedStringResidentMap(granules),
      start,
      count,
      true,
    );
    addSharedStringCount(memory, control, sharedStringArenaResident, count);
  }
  if (
    start <
    memory.load(control, sharedStringControlBytes, sharedStringArenaHint)
  )
    memory.store(
      control,
      sharedStringControlBytes,
      sharedStringArenaHint,
      start,
    );
  addSharedStringCount(memory, control, sharedStringArenaLiveGranules, -count);
  addSharedStringCount(memory, control, sharedStringArenaLiveBodies, -1);
  unlockSharedStringArena(memory, control);
  return true;
}
/** Returns the pages of free bodies that mutators left resident. */
function releaseResidentSharedStrings(
  memory: SharedStringMemory,
  control: number,
  base: number,
  release: SharedStringRelease,
): void {
  if (
    memory.load(
      control,
      sharedStringControlBytes,
      sharedStringArenaResident,
    ) === 0
  )
    return;
  lockSharedStringArena(memory, control);
  const granules = memory.load(
      control,
      sharedStringControlBytes,
      sharedStringArenaGranules,
    ),
    shift = memory.load(
      control,
      sharedStringControlBytes,
      sharedStringArenaShiftWord,
    ),
    map = sharedStringResidentMap(granules);
  let start = -1;
  for (let granule = 0; granule <= granules; granule++) {
    const resident =
      granule < granules &&
      ((memory.load(
        control,
        sharedStringControlBytes,
        map + (granule >>> 5) * 8,
      ) >>>
        (granule & 31)) &
        1) !==
        0;
    if (resident && start < 0) start = granule;
    else if (!resident && start >= 0) {
      if (
        !release(base + start * (1 << shift), (granule - start) * (1 << shift))
      ) {
        addSharedStringCount(memory, control, sharedStringArenaRefused, 1);
        break;
      }
      addSharedStringCount(
        memory,
        control,
        sharedStringArenaResident,
        start - granule,
      );
      updateSharedStringRun(
        memory,
        control,
        map,
        start,
        granule - start,
        false,
      );
      start = -1;
    }
  }
  unlockSharedStringArena(memory, control);
}

// An isolate's hold table: 32-bit words its collector runtime owns and
// publishes, as an address, at this byte offset of the isolate's identity page
// (after the shared block registry's two words). The mutator records the
// arena's control address and base once, queues a hold for each body it
// starts referencing and reads the per-granule states; the runtime takes the
// queue at each collection. Both run on the isolate's own thread, never at
// once.
export const sharedStringTableIdentityOffset = nativeIdentityHoldTableOffset;
export const sharedStringTableMagicValue = 0x54535448;
export const sharedStringTableMagic = 0;
export const sharedStringTableShift = 1;
export const sharedStringTableGranules = 2;
export const sharedStringTableQueueCapacity = 3;
export const sharedStringTableQueueCount = 4;
/** Two words each: low then high 32 bits. */
export const sharedStringTableControl = 6;
export const sharedStringTableBase = 8;
/** The queue's granule indices, then one state word per granule. */
export const sharedStringTableQueue = 16;
export function sharedStringTableWords(
  granules: number,
  queueCapacity: number,
): number {
  return sharedStringTableQueue + queueCapacity + granules;
}
/** Granule states: no hold; queued by the mutator; held since the latest
 * collection (young); held across one (old). */
export const sharedStringNotHeld = 0;
export const sharedStringQueued = 1;
export const sharedStringHeld = 2;
export const sharedStringHeldOld = 3;
/** Shared string bodies an isolate may start referencing between two
 * collections; beyond them, received strings are copied. */
export const sharedStringQueueCapacity = 1024;

/** An isolate's holds on shared string bodies. The mutator queues a hold for
 * each body it starts referencing (a received string, or one it copied in to
 * send); collections keep a hold while the body is reachable:
 * - a minor collection frees the unmarked holds queued since the previous
 *   collection and makes the marked ones old (it scans no old object, but
 *   every old object referring to a young hold was written since, so it is
 *   remembered);
 * - a major (or copying) collection frees every unmarked hold.
 * A freed hold drops its reference; the last one frees the body and returns
 * its pages. Shutdown drops every hold. */
export interface SharedStringHolds {
  readonly space: SharedStringSpace;
  /** Before marking: takes the queued holds and sets the space's bounds. */
  begin(): void;
  /** After marking: frees and ages holds as above and clears the marks. */
  finish(minor: boolean): void;
  shutdown(): void;
}

/** The isolate's hold table in zeroed workspace storage the runtime does not
 * otherwise use: `table` (the mutator's half: queue and states), `list` (the
 * held granules) and `marks`, one per arena granule. Publishes the table in
 * the isolate's identity page. Undefined when the storage is too small: the
 * isolate then copies every string. */
export function createSharedStringHolds(
  table: Uint32Array,
  list: Uint32Array,
  marks: Uint8Array,
  pageBytes: number,
): SharedStringHolds | undefined {
  const shift = sharedStringShift(pageBytes),
    granules = sharedStringGranules(shift),
    queueCapacity = sharedStringQueueCapacity,
    words = sharedStringTableWords(granules, queueCapacity);
  if (table.length < words || list.length < granules || marks.length < granules)
    return undefined;
  const page = currentContextDomain();
  if (page <= 0) return undefined;
  table[sharedStringTableShift] = shift;
  table[sharedStringTableGranules] = granules;
  table[sharedStringTableQueueCapacity] = queueCapacity;
  table[sharedStringTableMagic] = sharedStringTableMagicValue;
  const address = permanentArrayAddress(table);
  if (
    !Number.isSafeInteger(address) ||
    address <= 0 ||
    writeMemoryWord(
      page,
      sharedStringTableIdentityOffset + 8,
      sharedStringTableIdentityOffset,
      address,
    ) !== 0
  )
    return undefined;
  const memory: SharedStringMemory = {
    load: (at, byteLength, offset): number =>
      loadAcquireMemoryWord(at, byteLength, offset),
    store: (at, byteLength, offset, value): void => {
      if (storeReleaseMemoryWord(at, byteLength, offset, value) < 0)
        throw "SHARED_STRING_WORD";
    },
    exchange: (at, byteLength, offset, expected, replacement): number =>
      compareExchangeMemoryWord(at, byteLength, offset, expected, replacement),
  };
  const release: SharedStringRelease = (at, byteLength): boolean =>
    releaseMemory(at, byteLength) === 0;
  const states = sharedStringTableQueue + queueCapacity,
    space: SharedStringSpace = { base: 0, end: 0, shift, marks };
  let held = 0,
    control = 0;
  /** Drops the hold's reference to the body at granule `granule`. */
  function drop(granule: number): void {
    table[states + granule] = sharedStringNotHeld;
    releaseSharedStringBody(
      memory,
      control,
      space.base,
      space.base + granule * (1 << shift),
      release,
    );
  }
  function attach(): boolean {
    if (control !== 0) return true;
    control =
      (table[sharedStringTableControl] ?? 0) +
      (table[sharedStringTableControl + 1] ?? 0) * 4294967296;
    if (control === 0) return false;
    space.base =
      (table[sharedStringTableBase] ?? 0) +
      (table[sharedStringTableBase + 1] ?? 0) * 4294967296;
    space.end = space.base + granules * (1 << shift);
    return true;
  }
  /** Takes the queue: each entry is a body the mutator started referencing,
   * whose reference a young hold now owns (or, at shutdown, is dropped). */
  function takeQueue(keep: boolean): void {
    const count = table[sharedStringTableQueueCount] ?? 0;
    for (let index = 0; index < count; index++) {
      const granule = table[sharedStringTableQueue + index] ?? 0;
      if ((table[states + granule] ?? 0) !== sharedStringQueued)
        throw "SHARED_STRING_QUEUE";
      if (keep) {
        table[states + granule] = sharedStringHeld;
        list[held] = granule;
        held++;
      } else drop(granule);
    }
    table[sharedStringTableQueueCount] = 0;
  }
  return {
    space,
    begin(): void {
      if (attach()) takeQueue(true);
    },
    finish(minor: boolean): void {
      if (control === 0) return;
      let kept = 0;
      for (let index = 0; index < held; index++) {
        const granule = list[index] ?? 0;
        if (
          (marks[granule] ?? 0) !== 0 ||
          (minor && (table[states + granule] ?? 0) === sharedStringHeldOld)
        ) {
          marks[granule] = 0;
          table[states + granule] = sharedStringHeldOld;
          list[kept] = granule;
          kept++;
        } else drop(granule);
      }
      held = kept;
      if (!minor)
        releaseResidentSharedStrings(memory, control, space.base, release);
    },
    shutdown(): void {
      if (!attach()) return;
      takeQueue(false);
      for (let index = 0; index < held; index++) drop(list[index] ?? 0);
      held = 0;
    },
  };
}

// --- Typed SharedArrayBuffer holds ------------------------------------------
//
// Typed `new SharedArrayBuffer(length)` allocates a block in the isolate's
// shared block registry and adopts its payload as a non-moving borrowed
// Uint8Array (flags === 1). The mutator lazily maps an open-addressed hold
// table and publishes its address in identity page word 9
// (`nativeIdentitySharedBlockHoldTableOffset`). Collectors mark live borrowed
// arrays into the table during stop-the-world pauses (`markSharedBlock`), and
// `finish(minor)` / `shutdown()` sweep dead entries with zero managed
// allocations, decrementing descriptor refcounts and unmapping blocks whose
// last reference drops.

export const sharedBlockHoldMagicValue = 0x54534248;
export const sharedBlockHoldHeaderBytes = 64;
export const sharedBlockHoldEntryBytes = 40;
export const sharedBlockHoldMagicOffset = 0;
export const sharedBlockHoldCapacityOffset = 8;
export const sharedBlockHoldCountOffset = 16;
export const sharedBlockHoldBytesOffset = 24;
export const sharedBlockHoldCollectAtOffset = 32;
export const sharedBlockHoldSweepAtOffset = 40;
export const sharedBlockHoldPendingOffset = 48;
export const sharedBlockHoldMappingBytesOffset = 56;
export const sharedBlockHoldEntryAddressOffset = 0;
export const sharedBlockHoldEntryHandleOffset = 8;
export const sharedBlockHoldEntryReservationOffset = 16;
export const sharedBlockHoldEntryStateOffset = 24;
export const sharedBlockHoldEntryMarkedOffset = 32;
export const sharedBlockHoldInitialCollectBytes = 16777216;
export const sharedBlockHoldInitialSweepCount = 512;

function lockSharedRegistry(registryBase: number, registryBytes: number): void {
  while (
    compareExchangeMemoryWord(
      registryBase,
      registryBytes,
      sharedRegistryLockOffset,
      0,
      1,
    ) !== 0
  )
    spinPause();
}
function unlockSharedRegistry(
  registryBase: number,
  registryBytes: number,
): void {
  storeReleaseMemoryWord(
    registryBase,
    registryBytes,
    sharedRegistryLockOffset,
    0,
  );
}
function releaseCollectorSharedBlock(
  registryBase: number,
  registryBytes: number,
  handle: number,
): void {
  if (
    registryBase <= 0 ||
    registryBytes < sharedRegistryHeaderBytes ||
    handle < 1
  )
    return;
  let unmapBase = 0;
  let unmapBytes = 0;
  lockSharedRegistry(registryBase, registryBytes);
  const count = loadAcquireMemoryWord(
    registryBase,
    registryBytes,
    sharedRegistryPublishedCountOffset,
  );
  if (handle <= count) {
    const segmentCapacity = loadAcquireMemoryWord(
      registryBase,
      registryBytes,
      sharedRegistrySegmentCapacityOffset,
    );
    if (segmentCapacity > 0) {
      const zeroIndex = handle - 1;
      const segmentIndex = Math.floor(zeroIndex / segmentCapacity);
      const localIndex = zeroIndex - segmentIndex * segmentCapacity;
      let descriptor = 0;
      if (segmentIndex === 0) {
        descriptor =
          registryBase +
          sharedRegistryHeaderBytes +
          localIndex * sharedBlockDescriptorBytes;
      } else {
        let seg = loadAcquireMemoryWord(
          registryBase,
          registryBytes,
          sharedRegistryNextSegmentOffset,
        );
        for (let i = 1; i < segmentIndex && seg > 0; i++)
          seg = loadAcquireMemoryWord(seg + sharedSegmentNextOffset, 8, 0);
        if (seg > 0)
          descriptor =
            seg +
            sharedSegmentHeaderBytes +
            localIndex * sharedBlockDescriptorBytes;
      }
      if (
        descriptor > 0 &&
        loadAcquireMemoryWord(descriptor + sharedBlockStateOffset, 8, 0) ===
          sharedBlockPublished
      ) {
        const refs = loadAcquireMemoryWord(
          descriptor + sharedBlockRefsOffset,
          8,
          0,
        );
        if (refs <= 0) {
          unlockSharedRegistry(registryBase, registryBytes);
          throw "NATIVE_SHARED_REFCOUNT_UNDERFLOW";
        }
        if (refs > 1) {
          storeReleaseMemoryWord(
            descriptor + sharedBlockRefsOffset,
            8,
            0,
            refs - 1,
          );
        } else {
          unmapBase = loadAcquireMemoryWord(
            descriptor + sharedBlockAddressOffset,
            8,
            0,
          );
          unmapBytes = loadAcquireMemoryWord(
            descriptor + sharedBlockReservationOffset,
            8,
            0,
          );
          const generation = loadAcquireMemoryWord(
            descriptor + sharedBlockGenerationOffset,
            8,
            0,
          );
          const freeHead = loadAcquireMemoryWord(
            registryBase,
            registryBytes,
            sharedRegistryFreeHeadOffset,
          );
          const reserved = loadAcquireMemoryWord(
            registryBase,
            registryBytes,
            sharedRegistryReservedBytesOffset,
          );
          const live = loadAcquireMemoryWord(
            registryBase,
            registryBytes,
            sharedRegistryLiveCountOffset,
          );
          storeReleaseMemoryWord(
            descriptor + sharedBlockStateOffset,
            8,
            0,
            sharedBlockFree,
          );
          storeReleaseMemoryWord(descriptor + sharedBlockRefsOffset, 8, 0, 0);
          storeReleaseMemoryWord(
            descriptor + sharedBlockAddressOffset,
            8,
            0,
            0,
          );
          storeReleaseMemoryWord(
            descriptor + sharedBlockNextFreeOffset,
            8,
            0,
            freeHead,
          );
          storeReleaseMemoryWord(
            descriptor + sharedBlockGenerationOffset,
            8,
            0,
            generation + 1,
          );
          storeReleaseMemoryWord(
            registryBase,
            registryBytes,
            sharedRegistryFreeHeadOffset,
            handle,
          );
          storeReleaseMemoryWord(
            registryBase,
            registryBytes,
            sharedRegistryReservedBytesOffset,
            reserved - unmapBytes,
          );
          storeReleaseMemoryWord(
            registryBase,
            registryBytes,
            sharedRegistryLiveCountOffset,
            live - 1,
          );
        }
      }
    }
  }
  unlockSharedRegistry(registryBase, registryBytes);
  if (unmapBase > 0 && unmapBytes > 0) {
    if (unmapMemory(unmapBase, unmapBytes) !== 0)
      throw "NATIVE_SHARED_UNMAP_FAILED";
  }
}

export interface SharedBlockHolds {
  readonly space: SharedBlockSpace;
  begin(): void;
  finish(minor: boolean): void;
  shutdown(): void;
}

function readHoldWord(table: number, offset: number): number {
  return readMemoryWord(table + offset, 8, 0);
}
function writeHoldWord(table: number, offset: number, value: number): void {
  writeMemoryWord(table + offset, 8, 0, value);
}
function compactHoldTableDeadSlots(table: number, capacity: number): void {
  const mask = capacity - 1;
  for (let slot = 0; slot < capacity; slot++) {
    const slotOffset =
      sharedBlockHoldHeaderBytes + slot * sharedBlockHoldEntryBytes;
    while (
      readHoldWord(table, slotOffset + sharedBlockHoldEntryAddressOffset) !==
        0 &&
      readHoldWord(table, slotOffset + sharedBlockHoldEntryStateOffset) === 0
    ) {
      let hole = slot;
      let probe = (hole + 1) & mask;
      for (;;) {
        const probeOffset =
          sharedBlockHoldHeaderBytes + probe * sharedBlockHoldEntryBytes;
        const probeAddress = readHoldWord(
          table,
          probeOffset + sharedBlockHoldEntryAddressOffset,
        );
        if (probeAddress === 0) break;
        const ideal = sharedBlockHoldSlot(probeAddress, mask);
        if (((hole - ideal) & mask) < ((probe - ideal) & mask)) {
          const holeOffset =
            sharedBlockHoldHeaderBytes + hole * sharedBlockHoldEntryBytes;
          writeHoldWord(
            table,
            holeOffset + sharedBlockHoldEntryAddressOffset,
            probeAddress,
          );
          writeHoldWord(
            table,
            holeOffset + sharedBlockHoldEntryHandleOffset,
            readHoldWord(table, probeOffset + sharedBlockHoldEntryHandleOffset),
          );
          writeHoldWord(
            table,
            holeOffset + sharedBlockHoldEntryReservationOffset,
            readHoldWord(
              table,
              probeOffset + sharedBlockHoldEntryReservationOffset,
            ),
          );
          writeHoldWord(
            table,
            holeOffset + sharedBlockHoldEntryStateOffset,
            readHoldWord(table, probeOffset + sharedBlockHoldEntryStateOffset),
          );
          writeHoldWord(
            table,
            holeOffset + sharedBlockHoldEntryMarkedOffset,
            readHoldWord(table, probeOffset + sharedBlockHoldEntryMarkedOffset),
          );
          hole = probe;
        }
        probe = (probe + 1) & mask;
      }
      const clearOffset =
        sharedBlockHoldHeaderBytes + hole * sharedBlockHoldEntryBytes;
      writeHoldWord(table, clearOffset + sharedBlockHoldEntryAddressOffset, 0);
      writeHoldWord(table, clearOffset + sharedBlockHoldEntryHandleOffset, 0);
      writeHoldWord(
        table,
        clearOffset + sharedBlockHoldEntryReservationOffset,
        0,
      );
      writeHoldWord(table, clearOffset + sharedBlockHoldEntryStateOffset, 0);
      writeHoldWord(table, clearOffset + sharedBlockHoldEntryMarkedOffset, 0);
    }
  }
}

export function createSharedBlockHolds(): SharedBlockHolds {
  const space: SharedBlockSpace = { table: 0, mask: 0 };
  let activeTable = 0;
  let activeCapacity = 0;
  function currentTable(): number {
    const page = currentContextDomain();
    if (page <= 0) return 0;
    const table = loadAcquireMemoryWord(
      page,
      nativeIdentitySharedBlockHoldTableOffset + 8,
      nativeIdentitySharedBlockHoldTableOffset,
    );
    if (table <= 0) return 0;
    if (
      readHoldWord(table, sharedBlockHoldMagicOffset) !==
      sharedBlockHoldMagicValue
    )
      throw "SHARED_BLOCK_HOLD_MAGIC";
    return table;
  }
  return {
    space,
    begin(): void {
      const table = currentTable();
      if (table === 0) {
        activeTable = 0;
        activeCapacity = 0;
        space.table = 0;
        space.mask = 0;
        return;
      }
      const capacity = readHoldWord(table, sharedBlockHoldCapacityOffset);
      if (capacity <= 0 || (capacity & (capacity - 1)) !== 0)
        throw "SHARED_BLOCK_HOLD_CAPACITY";
      activeTable = table;
      activeCapacity = capacity;
      space.table = table;
      space.mask = capacity - 1;
    },
    finish(minor: boolean): void {
      const table = activeTable;
      if (table === 0) return;
      const page = currentContextDomain();
      const registryBase = page > 0 ? loadAcquireMemoryWord(page, 16, 0) : 0;
      const registryBytes = page > 0 ? loadAcquireMemoryWord(page, 16, 8) : 0;
      const pendingHandle = readHoldWord(table, sharedBlockHoldPendingOffset);
      let count = readHoldWord(table, sharedBlockHoldCountOffset);
      let heldBytes = readHoldWord(table, sharedBlockHoldBytesOffset);
      let freed = 0;
      for (let slot = 0; slot < activeCapacity; slot++) {
        const entryOffset =
          sharedBlockHoldHeaderBytes + slot * sharedBlockHoldEntryBytes;
        const address = readHoldWord(
          table,
          entryOffset + sharedBlockHoldEntryAddressOffset,
        );
        if (address === 0) continue;
        const handle = readHoldWord(
          table,
          entryOffset + sharedBlockHoldEntryHandleOffset,
        );
        const reservation = readHoldWord(
          table,
          entryOffset + sharedBlockHoldEntryReservationOffset,
        );
        const state = readHoldWord(
          table,
          entryOffset + sharedBlockHoldEntryStateOffset,
        );
        const marked = readHoldWord(
          table,
          entryOffset + sharedBlockHoldEntryMarkedOffset,
        );
        writeHoldWord(table, entryOffset + sharedBlockHoldEntryMarkedOffset, 0);
        if (marked !== 0) {
          writeHoldWord(
            table,
            entryOffset + sharedBlockHoldEntryStateOffset,
            2,
          );
          continue;
        }
        if (pendingHandle !== 0 && handle === pendingHandle) {
          // A collection during `new SharedArrayBuffer`'s empty-array allocation
          // precedes `adopt`: keep it young so the next GC can still collect it.
          continue;
        }
        if (minor && state === 2) continue;
        writeHoldWord(table, entryOffset + sharedBlockHoldEntryStateOffset, 0);
        count -= 1;
        heldBytes -= reservation;
        freed += 1;
        releaseCollectorSharedBlock(registryBase, registryBytes, handle);
      }
      if (pendingHandle !== 0)
        writeHoldWord(table, sharedBlockHoldPendingOffset, 0);
      if (freed > 0) {
        compactHoldTableDeadSlots(table, activeCapacity);
        writeHoldWord(table, sharedBlockHoldCountOffset, count);
        writeHoldWord(table, sharedBlockHoldBytesOffset, heldBytes);
      }
      if (!minor) {
        const nextCollect = Math.max(
          sharedBlockHoldInitialCollectBytes,
          heldBytes * 2,
        );
        const nextSweep = Math.max(sharedBlockHoldInitialSweepCount, count * 2);
        writeHoldWord(table, sharedBlockHoldCollectAtOffset, nextCollect);
        writeHoldWord(table, sharedBlockHoldSweepAtOffset, nextSweep);
      }
    },
    shutdown(): void {
      const table = currentTable();
      if (table === 0) return;
      const page = currentContextDomain();
      const registryBase = page > 0 ? loadAcquireMemoryWord(page, 16, 0) : 0;
      const registryBytes = page > 0 ? loadAcquireMemoryWord(page, 16, 8) : 0;
      const capacity = readHoldWord(table, sharedBlockHoldCapacityOffset);
      const mappingBytes = readHoldWord(
        table,
        sharedBlockHoldMappingBytesOffset,
      );
      for (let slot = 0; slot < capacity; slot++) {
        const entryOffset =
          sharedBlockHoldHeaderBytes + slot * sharedBlockHoldEntryBytes;
        const address = readHoldWord(
          table,
          entryOffset + sharedBlockHoldEntryAddressOffset,
        );
        if (address === 0) continue;
        const handle = readHoldWord(
          table,
          entryOffset + sharedBlockHoldEntryHandleOffset,
        );
        releaseCollectorSharedBlock(registryBase, registryBytes, handle);
      }
      if (page > 0)
        storeReleaseMemoryWord(
          page,
          nativeIdentitySharedBlockHoldTableOffset + 8,
          nativeIdentitySharedBlockHoldTableOffset,
          0,
        );
      if (mappingBytes > 0) unmapMemory(table, mappingBytes);
      activeTable = 0;
      activeCapacity = 0;
      space.table = 0;
      space.mask = 0;
    },
  };
}

// --- Off-heap large typed-array / ArrayBuffer backing holds -----------------
//
// Large numeric typed arrays (>= 1 MiB) are backed by private anonymous
// mappings (`mapMemory`) instead of inline managed heap payloads, leaving a
// 24-byte `flags === 1` wrapper in the nursery. This collector-owned hold
// table tracks those mappings completely separately from SharedArrayBuffer's
// shared block service: minor collections unmap dead nursery wrappers and
// promote survivors to old; major collections unmap dead old wrappers;
// shutdown unmaps any remaining mappings and the table itself.

export const externalArrayOffHeapBytes = 1048576;
export const externalArrayInitialCapacity = 256;
export const externalArrayInitialCollectBytes = 33554432;
export const externalArrayInitialSweepCount = 256;

export interface ExternalArrayHolds {
  readonly space: SharedBlockSpace;
  register(address: number, mappedBytes: number): boolean;
  begin(): void;
  finish(minor: boolean): void;
  shutdown(): void;
  liveBytes(): number;
  youngBytes(): number;
  oldBytes(): number;
  liveCount(): number;
  collectAt(): number;
  sweepAt(): number;
}

export function createExternalArrayHolds(
  pageBytes: number,
): ExternalArrayHolds {
  const space: SharedBlockSpace = { table: 0, mask: 0 };
  let table = 0;
  let capacity = 0;
  let mappingBytes = 0;
  let count = 0;
  let liveBytes = 0;
  let youngBytes = 0;
  let collectAt: number = externalArrayInitialCollectBytes;
  let sweepAt: number = externalArrayInitialSweepCount;

  function roundTableBytes(entries: number): number {
    const raw =
      sharedBlockHoldHeaderBytes + entries * sharedBlockHoldEntryBytes;
    return Math.ceil(raw / pageBytes) * pageBytes;
  }

  function insertEntry(
    target: number,
    targetCapacity: number,
    address: number,
    mappedBytes: number,
    state: number,
  ): void {
    const mask = targetCapacity - 1;
    let slot = sharedBlockHoldSlot(address, mask);
    for (;;) {
      const offset =
        sharedBlockHoldHeaderBytes + slot * sharedBlockHoldEntryBytes;
      if (
        readHoldWord(target, offset + sharedBlockHoldEntryAddressOffset) === 0
      ) {
        writeHoldWord(
          target,
          offset + sharedBlockHoldEntryAddressOffset,
          address,
        );
        writeHoldWord(target, offset + sharedBlockHoldEntryHandleOffset, 0);
        writeHoldWord(
          target,
          offset + sharedBlockHoldEntryReservationOffset,
          mappedBytes,
        );
        writeHoldWord(target, offset + sharedBlockHoldEntryStateOffset, state);
        writeHoldWord(target, offset + sharedBlockHoldEntryMarkedOffset, 0);
        return;
      }
      slot = (slot + 1) & mask;
    }
  }

  function ensureCapacity(): boolean {
    if (table === 0) {
      const nextCapacity = externalArrayInitialCapacity;
      const nextBytes = roundTableBytes(nextCapacity);
      const nextTable = mapMemory(nextBytes);
      if (nextTable <= 0) return false;
      table = nextTable;
      capacity = nextCapacity;
      mappingBytes = nextBytes;
      return true;
    }
    if ((count + 1) * 2 <= capacity) return true;
    const nextCapacity = capacity * 2;
    const nextBytes = roundTableBytes(nextCapacity);
    const nextTable = mapMemory(nextBytes);
    if (nextTable <= 0) return false;
    for (let slot = 0; slot < capacity; slot++) {
      const offset =
        sharedBlockHoldHeaderBytes + slot * sharedBlockHoldEntryBytes;
      const address = readHoldWord(
        table,
        offset + sharedBlockHoldEntryAddressOffset,
      );
      if (address === 0) continue;
      const mappedBytes = readHoldWord(
        table,
        offset + sharedBlockHoldEntryReservationOffset,
      );
      const state = readHoldWord(
        table,
        offset + sharedBlockHoldEntryStateOffset,
      );
      insertEntry(nextTable, nextCapacity, address, mappedBytes, state);
    }
    unmapMemory(table, mappingBytes);
    table = nextTable;
    capacity = nextCapacity;
    mappingBytes = nextBytes;
    return true;
  }

  return {
    space,
    register(address: number, mappedBytes: number): boolean {
      if (address <= 0 || mappedBytes <= 0) return false;
      if (!ensureCapacity()) return false;
      insertEntry(table, capacity, address, mappedBytes, 1);
      count += 1;
      liveBytes += mappedBytes;
      youngBytes += mappedBytes;
      return true;
    },
    begin(): void {
      if (table === 0 || count === 0) {
        space.table = 0;
        space.mask = 0;
      } else {
        space.table = table;
        space.mask = capacity - 1;
      }
    },
    finish(minor: boolean): void {
      if (table === 0 || count === 0) return;
      let freed = 0;
      for (let slot = 0; slot < capacity; slot++) {
        const entryOffset =
          sharedBlockHoldHeaderBytes + slot * sharedBlockHoldEntryBytes;
        const address = readHoldWord(
          table,
          entryOffset + sharedBlockHoldEntryAddressOffset,
        );
        if (address === 0) continue;
        const mappedBytes = readHoldWord(
          table,
          entryOffset + sharedBlockHoldEntryReservationOffset,
        );
        const state = readHoldWord(
          table,
          entryOffset + sharedBlockHoldEntryStateOffset,
        );
        const marked = readHoldWord(
          table,
          entryOffset + sharedBlockHoldEntryMarkedOffset,
        );
        writeHoldWord(table, entryOffset + sharedBlockHoldEntryMarkedOffset, 0);
        if (marked !== 0) {
          if (state === 1) {
            writeHoldWord(
              table,
              entryOffset + sharedBlockHoldEntryStateOffset,
              2,
            );
            youngBytes -= mappedBytes;
          }
          continue;
        }
        if (minor && state === 2) continue;
        writeHoldWord(table, entryOffset + sharedBlockHoldEntryStateOffset, 0);
        count -= 1;
        liveBytes -= mappedBytes;
        if (state === 1) youngBytes -= mappedBytes;
        freed += 1;
        if (unmapMemory(address, mappedBytes) !== 0)
          throw "EXTERNAL_ARRAY_UNMAP_FAILED";
      }
      if (freed > 0) compactHoldTableDeadSlots(table, capacity);
      if (!minor) {
        collectAt = Math.max(externalArrayInitialCollectBytes, liveBytes * 2);
        sweepAt = Math.max(externalArrayInitialSweepCount, count * 2);
      }
    },
    shutdown(): void {
      if (table === 0) return;
      for (let slot = 0; slot < capacity; slot++) {
        const entryOffset =
          sharedBlockHoldHeaderBytes + slot * sharedBlockHoldEntryBytes;
        const address = readHoldWord(
          table,
          entryOffset + sharedBlockHoldEntryAddressOffset,
        );
        if (address === 0) continue;
        const mappedBytes = readHoldWord(
          table,
          entryOffset + sharedBlockHoldEntryReservationOffset,
        );
        if (mappedBytes > 0) unmapMemory(address, mappedBytes);
      }
      if (mappingBytes > 0) unmapMemory(table, mappingBytes);
      table = 0;
      capacity = 0;
      mappingBytes = 0;
      count = 0;
      liveBytes = 0;
      youngBytes = 0;
      space.table = 0;
      space.mask = 0;
    },
    liveBytes(): number {
      return liveBytes;
    },
    youngBytes(): number {
      return youngBytes;
    },
    oldBytes(): number {
      return liveBytes - youngBytes;
    },
    liveCount(): number {
      return count;
    },
    collectAt(): number {
      return collectAt;
    },
    sweepAt(): number {
      return sweepAt;
    },
  };
}
