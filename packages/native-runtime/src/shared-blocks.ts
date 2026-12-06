import type {
  SharedBlockDescriptor,
  SharedBlockAtomics,
  SharedBlockService,
  SharedBlockWaiting,
  SharedBlockNotifications,
  SharedOrder,
  SharedResult,
  SharedStatus,
  SharedUnsignedWidth,
  SharedUpdate,
} from "@tint/js-runtime/bytes/shared";
import { sharedUpdateValue } from "@tint/js-runtime/bytes/shared";
import { adoptExternal } from "./ffi/primitives.ts";
import {
  sharedRegistryMagic,
  sharedRegistryHeaderBytes,
  sharedRegistryMagicOffset,
  sharedRegistryEngineOffset,
  sharedRegistryBlockLimitOffset,
  sharedRegistryReservationLimitOffset,
  sharedRegistryPageSizeOffset,
  sharedRegistryPublishedCountOffset,
  sharedRegistryReservedBytesOffset,
  sharedRegistryLockOffset,
  sharedRegistryFreeHeadOffset,
  sharedRegistryLiveCountOffset,
  sharedRegistrySegmentCapacityOffset,
  sharedRegistryNextSegmentOffset,
  sharedSegmentHeaderBytes,
  sharedSegmentNextOffset,
  sharedBlockDescriptorBytes,
  sharedBlockStateOffset,
  sharedBlockAddressOffset,
  sharedBlockReservationOffset,
  sharedBlockMaximumOffset,
  sharedBlockLengthOffset,
  sharedBlockGrowableOffset,
  sharedBlockRefsOffset,
  sharedBlockNextFreeOffset,
  sharedBlockGenerationOffset,
  sharedBlockFree,
  sharedBlockPublished,
} from "@tint/abi/shared-block";
import {
  integer,
  readNumber,
  writeNumber,
  compareNumber,
  type NativeSharedMemoryHost,
  type NativeSharedAtomicMemoryHost,
  type NativeSharedBlockRegistry,
} from "./shared-memory-host.ts";
export {
  nativeSharedMemoryHost,
  nativeSharedAtomicMemoryHost,
  type NativeSharedMemoryHost,
  type NativeSharedAtomicMemoryHost,
  type NativeSharedBlockRegistry,
} from "./shared-memory-host.ts";
import {
  createNativeWaitRegistry,
  attachNativeWaitRegistry,
  type NativeWaitRegistry,
  type NativeWaitLocation,
  type NativeWaiterParkingHost,
} from "./shared-waiters.ts";
export interface NativeSharedWaitHost {
  readonly parking: NativeWaiterParkingHost;
  readonly now: () => number;
  readonly maxWaiters: number;
}
export interface NativeSharedWaitAttachment {
  readonly parking: NativeWaiterParkingHost;
  readonly now: () => number;
  readonly registry: NativeSharedBlockRegistry;
  readonly wrapWaiting?: (waiting: SharedBlockWaiting) => SharedBlockWaiting;
}
export interface NativeSharedBlockPolicy {
  /** Reservation granule: block reservations are rounded up to it. */
  readonly pageSize: number;
  readonly maxBlocks: number;
  /** Payload reservation budget, including page rounding and zero-length pages.
   * The separately bounded registry mapping is not charged to this budget. */
  readonly maxReservedBytes: number;
}
export interface NativeSharedBlockReclamation {
  createWeakSlot(key: unknown, value: unknown, ephemeron: boolean): unknown;
  weakSlotKey(cell: unknown): unknown;
  readonly collectGarbage?: (() => void) | undefined;
}
/** Trusted embedding capability for an already owned live mapping. Never accept
 * invented addresses or expose this capability as a Script object property. */
interface BlockLocation {
  readonly segment: NativeSharedBlockRegistry;
  readonly offset: number;
  readonly base: number;
  readonly reservation: number;
  readonly maximum: number;
  readonly growable: boolean;
  readonly generation: number;
}
interface DescriptorSlot {
  readonly segment: NativeSharedBlockRegistry;
  readonly offset: number;
}
interface LocalBlockHold {
  readonly cell: unknown;
  readonly handle: number;
  readonly reservation: number;
}
const defaultSegmentCapacity = 4096;
const initialCollectBytes = 16777216;
const initialSweepHolds = 512;
function orderCode(order: SharedOrder): number {
  return order === "unordered" ? 0 : order === "seq-cst" ? 1 : -1;
}
function roundReservation(length: number, page: number): number {
  return Math.ceil(Math.max(1, length) / page) * page;
}
/** Kernels align mappings to their page, at least 4 KiB on every supported
 * target, which may be smaller than the policy's reservation granule. */
const minimumMappingAlignment = 4096;
function ownedWindow(base: number, length: number, page: number): boolean {
  return (
    integer(base) &&
    base > 0 &&
    base % Math.min(page, minimumMappingAlignment) === 0 &&
    integer(base + length)
  );
}
function rollback(
  host: NativeSharedMemoryHost,
  base: number,
  length: number,
): void {
  if (host.unmapMemory(base, length) !== 0)
    throw "NATIVE_SHARED_ROLLBACK_FAILED";
}
export function createNativeSharedBlockService(
  host: NativeSharedMemoryHost,
  policy: NativeSharedBlockPolicy,
  atomicHost?: NativeSharedAtomicMemoryHost,
  waitHost?: NativeSharedWaitHost,
  reclamation?: NativeSharedBlockReclamation,
): SharedResult<NativeSharedBlockService> {
  const page = policy.pageSize,
    count = policy.maxBlocks,
    limit = policy.maxReservedBytes;
  if (
    !integer(page) ||
    page < 8 ||
    page > 0x40000000 ||
    (page & (page - 1)) !== 0 ||
    !integer(count) ||
    count < 1 ||
    !integer(limit)
  )
    return { ok: false, error: "invalid-length" };
  const segmentCapacity = Math.min(count, defaultSegmentCapacity);
  const extent = roundReservation(
    sharedRegistryHeaderBytes + segmentCapacity * sharedBlockDescriptorBytes,
    page,
  );
  if (!integer(extent)) return { ok: false, error: "invalid-length" };
  const base = host.mapMemory(extent);
  if (base <= 0) return { ok: false, error: "allocation-limit" };
  if (!ownedWindow(base, extent, page)) {
    rollback(host, base, extent);
    return { ok: false, error: "allocation-limit" };
  }
  const registry = { base, byteLength: extent, engineId: base };
  writeNumber(host, registry, sharedRegistryEngineOffset, base);
  writeNumber(host, registry, sharedRegistryBlockLimitOffset, count);
  writeNumber(host, registry, sharedRegistryReservationLimitOffset, limit);
  writeNumber(host, registry, sharedRegistryPageSizeOffset, page);
  writeNumber(
    host,
    registry,
    sharedRegistrySegmentCapacityOffset,
    segmentCapacity,
  );
  // Zeroed mapping already holds count/quota/lock/freeHead/live/next = 0.
  // Publish the header last.
  writeNumber(host, registry, sharedRegistryMagicOffset, sharedRegistryMagic);
  let waiters: NativeWaitRegistry | undefined;
  if (waitHost !== undefined) {
    const created = createNativeWaitRegistry(
      host,
      waitHost.parking,
      registry.engineId,
      waitHost.maxWaiters,
    );
    if (!created.ok) {
      rollback(host, base, extent);
      return created;
    }
    waiters = created.value;
  }
  return {
    ok: true,
    value: sharedFacade(
      host,
      registry,
      atomicHost,
      waiters,
      waitHost?.now,
      undefined,
      reclamation,
    ),
  };
}
export function attachNativeSharedBlockService(
  host: NativeSharedMemoryHost,
  registry: NativeSharedBlockRegistry,
  atomicHost?: NativeSharedAtomicMemoryHost,
  waitHost?: NativeSharedWaitAttachment,
  reclamation?: NativeSharedBlockReclamation,
): SharedResult<NativeSharedBlockService> {
  // The caller proves this capability came from an owned live registry mapping.
  if (
    !integer(registry.base) ||
    registry.base <= 0 ||
    registry.base % 8 !== 0 ||
    !integer(registry.byteLength) ||
    registry.byteLength < sharedRegistryHeaderBytes
  )
    return { ok: false, error: "invalid-handle" };
  const scratch = new Uint32Array(2);
  if (
    readNumber(host, registry, sharedRegistryMagicOffset, scratch) !==
      sharedRegistryMagic ||
    readNumber(host, registry, sharedRegistryEngineOffset, scratch) !==
      registry.engineId ||
    registry.engineId !== registry.base
  )
    return { ok: false, error: "invalid-handle" };
  let waiters: NativeWaitRegistry | undefined;
  if (waitHost !== undefined) {
    if (waitHost.registry.engineId !== registry.engineId)
      return { ok: false, error: "invalid-handle" };
    const attached = attachNativeWaitRegistry(
      host,
      waitHost.parking,
      waitHost.registry,
    );
    if (!attached.ok) return attached;
    waiters = attached.value;
  }
  return {
    ok: true,
    value: sharedFacade(
      host,
      registry,
      atomicHost,
      waiters,
      waitHost?.now,
      waitHost?.wrapWaiting,
      reclamation,
    ),
  };
}
/** Moving managed facade; all mutable authority is scalar native registry data.
 * Blocks are reference-counted across agents and reclaimed when their last
 * wrapper, message grant, and waiter release them. */
export interface NativeSharedBlockService extends SharedBlockService {
  readonly registry: NativeSharedBlockRegistry;
  readonly waitRegistry: NativeSharedBlockRegistry | undefined;
  readonly waitEvents: NativeWaitRegistry | undefined;
  /** Trusted: the payload address of block `handle` (0 for an invalid
   * handle), for a nonmoving byte view of it (shared-buffers.ts). */
  address(handle: number): number;
  /** Trusted: the block whose payload starts at `address`, or 0. */
  handleAt(address: number): number;
  /** Increment the reference count of a published block. */
  retain(handle: number): boolean;
  /** Decrement the reference count of a published block; unmaps and recycles
   * its descriptor slot when the count reaches zero. */
  release(handle: number): void;
  /** Track a managed holder weakly so this service releases one reference to
   * `handle` after the holder is collected or when this isolate closes. */
  track(handle: number, holder: unknown): void;
  /** Sweep dead weak holds (optionally forcing a collection first). */
  sweep(force?: boolean): void;
  /** Release all remaining holds owned by this isolate (call on worker exit). */
  close(): void;
}
function sharedFacade(
  host: NativeSharedMemoryHost,
  registry: NativeSharedBlockRegistry,
  atomicHost: NativeSharedAtomicMemoryHost | undefined,
  waiters: NativeWaitRegistry | undefined,
  clock: (() => number) | undefined,
  wrapWaiting?: (waiting: SharedBlockWaiting) => SharedBlockWaiting,
  reclamation?: NativeSharedBlockReclamation,
): NativeSharedBlockService {
  const initScratch = new Uint32Array(2);
  const pageSize = readNumber(
    host,
    registry,
    sharedRegistryPageSizeOffset,
    initScratch,
  );
  const segmentCapacity = readNumber(
    host,
    registry,
    sharedRegistrySegmentCapacityOffset,
    initScratch,
  );
  const overflowSegmentBytes = roundReservation(
    sharedSegmentHeaderBytes + segmentCapacity * sharedBlockDescriptorBytes,
    pageSize,
  );
  const segments: NativeSharedBlockRegistry[] = [registry];
  // Reused under the registry lock so locked critical sections perform zero
  // managed allocations (preventing GC from reentering the registry lock on
  // the same thread).
  const lockedSegment = {
    base: registry.base,
    byteLength: registry.byteLength,
    engineId: registry.engineId,
  };
  let lockedOffset = 0;
  const locations: (BlockLocation | undefined)[] = [];
  // Reused across non-reentrant read/write/atomic/waiter operations on this
  // isolate's facade (create, retain, release, grow keep per-operation scratch).
  const facadeScratch = new Uint32Array(2);
  const holds: LocalBlockHold[] = [];
  let heldBytes = 0;
  let collectAt: number = initialCollectBytes;
  let sweepAt: number = initialSweepHolds;
  let closed = false;
  function lockRegistry(scratch: Uint32Array): void {
    while (
      compareNumber(host, registry, sharedRegistryLockOffset, 0, 1, scratch) !==
      0
    ) {}
  }
  function unlockRegistry(): void {
    writeNumber(host, registry, sharedRegistryLockOffset, 0);
  }
  function resolveLockedSlot(
    handle: number,
    allocateOverflow: boolean,
    scratch: Uint32Array,
  ): boolean {
    if (!integer(handle) || handle < 1) return false;
    const index = handle - 1;
    const segIndex = Math.floor(index / segmentCapacity);
    const slotIndex = index - segIndex * segmentCapacity;
    if (segIndex === 0) {
      lockedSegment.base = registry.base;
      lockedSegment.byteLength = registry.byteLength;
      lockedOffset =
        sharedRegistryHeaderBytes + slotIndex * sharedBlockDescriptorBytes;
      return true;
    }
    let nextBase = readNumber(
      host,
      registry,
      sharedRegistryNextSegmentOffset,
      scratch,
    );
    if (nextBase <= 0) {
      if (!allocateOverflow) return false;
      const mapped = host.mapMemory(overflowSegmentBytes);
      if (mapped <= 0) return false;
      if (!ownedWindow(mapped, overflowSegmentBytes, pageSize)) {
        rollback(host, mapped, overflowSegmentBytes);
        return false;
      }
      writeNumber(host, registry, sharedRegistryNextSegmentOffset, mapped);
      nextBase = mapped;
    }
    lockedSegment.base = nextBase;
    lockedSegment.byteLength = overflowSegmentBytes;
    for (let current = 1; current < segIndex; current++) {
      let stepBase = readNumber(
        host,
        lockedSegment,
        sharedSegmentNextOffset,
        scratch,
      );
      if (stepBase <= 0) {
        if (!allocateOverflow) return false;
        const mapped = host.mapMemory(overflowSegmentBytes);
        if (mapped <= 0) return false;
        if (!ownedWindow(mapped, overflowSegmentBytes, pageSize)) {
          rollback(host, mapped, overflowSegmentBytes);
          return false;
        }
        writeNumber(host, lockedSegment, sharedSegmentNextOffset, mapped);
        stepBase = mapped;
      }
      lockedSegment.base = stepBase;
    }
    lockedOffset =
      sharedSegmentHeaderBytes + slotIndex * sharedBlockDescriptorBytes;
    return true;
  }
  function segmentForIndex(
    segIndex: number,
    scratch: Uint32Array,
  ): NativeSharedBlockRegistry | undefined {
    while (segments.length <= segIndex) {
      const last = segments[segments.length - 1];
      if (last === undefined) return undefined;
      const nextOffset =
        segments.length === 1
          ? sharedRegistryNextSegmentOffset
          : sharedSegmentNextOffset;
      const nextBase = readNumber(host, last, nextOffset, scratch);
      if (nextBase <= 0) return undefined;
      segments.push({
        base: nextBase,
        byteLength: overflowSegmentBytes,
        engineId: registry.engineId,
      });
    }
    return segments[segIndex];
  }
  function slotForHandle(
    handle: number,
    scratch: Uint32Array,
  ): DescriptorSlot | undefined {
    if (!integer(handle) || handle < 1) return undefined;
    const index = handle - 1;
    const segIndex = Math.floor(index / segmentCapacity);
    const slotIndex = index - segIndex * segmentCapacity;
    const segment = segmentForIndex(segIndex, scratch);
    if (segment === undefined) return undefined;
    const header =
      segIndex === 0 ? sharedRegistryHeaderBytes : sharedSegmentHeaderBytes;
    return {
      segment,
      offset: header + slotIndex * sharedBlockDescriptorBytes,
    };
  }
  function blockLength(
    block: BlockLocation,
    order: number,
    scratch: Uint32Array,
  ): number {
    return block.growable
      ? readNumber(
          host,
          block.segment,
          block.offset + sharedBlockLengthOffset,
          scratch,
          order,
        )
      : block.maximum;
  }
  function location(
    handle: number,
    scratch: Uint32Array,
  ): BlockLocation | undefined {
    if (!integer(handle) || handle === 0) return undefined;
    if (handle < locations.length) {
      const known = locations[handle];
      if (known !== undefined) return known;
    }
    const block = publishedLocation(handle, scratch);
    if (block !== undefined) {
      while (locations.length <= handle) locations.push(undefined);
      locations[handle] = block;
    }
    return block;
  }
  function publishedLocation(
    handle: number,
    scratch: Uint32Array,
  ): BlockLocation | undefined {
    const count = readNumber(
      host,
      registry,
      sharedRegistryPublishedCountOffset,
      scratch,
    );
    if (handle > count) return undefined;
    const slot = slotForHandle(handle, scratch);
    if (slot === undefined) return undefined;
    const { segment, offset } = slot;
    if (
      readNumber(host, segment, offset + sharedBlockStateOffset, scratch) !==
      sharedBlockPublished
    )
      return undefined;
    return {
      segment,
      offset,
      base: readNumber(
        host,
        segment,
        offset + sharedBlockAddressOffset,
        scratch,
      ),
      reservation: readNumber(
        host,
        segment,
        offset + sharedBlockReservationOffset,
        scratch,
      ),
      maximum: readNumber(
        host,
        segment,
        offset + sharedBlockMaximumOffset,
        scratch,
      ),
      growable:
        readNumber(
          host,
          segment,
          offset + sharedBlockGrowableOffset,
          scratch,
        ) === 1,
      generation: readNumber(
        host,
        segment,
        offset + sharedBlockGenerationOffset,
        scratch,
      ),
    };
  }
  function retain(handle: number): boolean {
    if (!integer(handle) || handle < 1) return false;
    const scratch = new Uint32Array(2);
    lockRegistry(scratch);
    const count = readNumber(
      host,
      registry,
      sharedRegistryPublishedCountOffset,
      scratch,
    );
    if (handle > count || !resolveLockedSlot(handle, false, scratch)) {
      unlockRegistry();
      return false;
    }
    const offset = lockedOffset;
    if (
      readNumber(
        host,
        lockedSegment,
        offset + sharedBlockStateOffset,
        scratch,
      ) !== sharedBlockPublished
    ) {
      unlockRegistry();
      return false;
    }
    const refs = readNumber(
      host,
      lockedSegment,
      offset + sharedBlockRefsOffset,
      scratch,
    );
    if (refs <= 0) {
      unlockRegistry();
      return false;
    }
    writeNumber(host, lockedSegment, offset + sharedBlockRefsOffset, refs + 1);
    unlockRegistry();
    return true;
  }
  function release(handle: number): void {
    if (!integer(handle) || handle < 1) return;
    if (handle < locations.length) locations[handle] = undefined;
    const scratch = new Uint32Array(2);
    let unmapBase = 0;
    let unmapBytes = 0;
    lockRegistry(scratch);
    const count = readNumber(
      host,
      registry,
      sharedRegistryPublishedCountOffset,
      scratch,
    );
    if (handle <= count && resolveLockedSlot(handle, false, scratch)) {
      const offset = lockedOffset;
      if (
        readNumber(
          host,
          lockedSegment,
          offset + sharedBlockStateOffset,
          scratch,
        ) === sharedBlockPublished
      ) {
        const refs = readNumber(
          host,
          lockedSegment,
          offset + sharedBlockRefsOffset,
          scratch,
        );
        if (refs <= 0) {
          unlockRegistry();
          throw "NATIVE_SHARED_REFCOUNT_UNDERFLOW";
        }
        if (refs > 1) {
          writeNumber(
            host,
            lockedSegment,
            offset + sharedBlockRefsOffset,
            refs - 1,
          );
        } else {
          unmapBase = readNumber(
            host,
            lockedSegment,
            offset + sharedBlockAddressOffset,
            scratch,
          );
          unmapBytes = readNumber(
            host,
            lockedSegment,
            offset + sharedBlockReservationOffset,
            scratch,
          );
          const generation = readNumber(
            host,
            lockedSegment,
            offset + sharedBlockGenerationOffset,
            scratch,
          );
          const freeHead = readNumber(
            host,
            registry,
            sharedRegistryFreeHeadOffset,
            scratch,
          );
          const reserved = readNumber(
            host,
            registry,
            sharedRegistryReservedBytesOffset,
            scratch,
          );
          const live = readNumber(
            host,
            registry,
            sharedRegistryLiveCountOffset,
            scratch,
          );
          writeNumber(
            host,
            lockedSegment,
            offset + sharedBlockStateOffset,
            sharedBlockFree,
          );
          writeNumber(host, lockedSegment, offset + sharedBlockRefsOffset, 0);
          writeNumber(
            host,
            lockedSegment,
            offset + sharedBlockAddressOffset,
            0,
          );
          writeNumber(
            host,
            lockedSegment,
            offset + sharedBlockNextFreeOffset,
            freeHead,
          );
          writeNumber(
            host,
            lockedSegment,
            offset + sharedBlockGenerationOffset,
            generation + 1,
          );
          writeNumber(host, registry, sharedRegistryFreeHeadOffset, handle);
          writeNumber(
            host,
            registry,
            sharedRegistryReservedBytesOffset,
            reserved - unmapBytes,
          );
          writeNumber(host, registry, sharedRegistryLiveCountOffset, live - 1);
        }
      }
    }
    unlockRegistry();
    if (unmapBase > 0 && unmapBytes > 0) {
      if (host.unmapMemory(unmapBase, unmapBytes) !== 0)
        throw "NATIVE_SHARED_UNMAP_FAILED";
    }
  }
  function sweep(force: boolean = false): void {
    const active = reclamation;
    if (active === undefined) return;
    if (force) {
      const collect = active.collectGarbage;
      if (collect !== undefined) collect();
    }
    const dead: number[] = [];
    let kept = 0;
    for (let index = 0; index < holds.length; index++) {
      const entry = holds[index];
      if (entry === undefined) continue;
      if (active.weakSlotKey(entry.cell) === undefined) {
        heldBytes -= entry.reservation;
        dead.push(entry.handle);
      } else {
        holds[kept] = entry;
        kept++;
      }
    }
    holds.length = kept;
    for (let index = 0; index < dead.length; index++) {
      const handle = dead[index];
      if (handle !== undefined) release(handle);
    }
    sweepAt = Math.max(initialSweepHolds, holds.length * 2);
    if (force) collectAt = Math.max(initialCollectBytes, heldBytes * 2);
  }
  function track(handle: number, holder: unknown): void {
    const active = reclamation;
    if (active === undefined || closed) return;
    const block = location(handle, facadeScratch);
    const reservation =
      block !== undefined ? block.reservation : roundReservation(1, pageSize);
    if (
      holds.length > 0 &&
      (heldBytes + reservation > collectAt || holds.length >= sweepAt)
    ) {
      sweep(false);
      if (
        holds.length > 0 &&
        (heldBytes + reservation > collectAt || holds.length >= sweepAt)
      )
        sweep(true);
    }
    holds.push({
      cell: active.createWeakSlot(holder, undefined, false),
      handle,
      reservation,
    });
    heldBytes += reservation;
  }
  function createOnce(
    initial: number,
    maximum: number,
    growable: boolean,
  ): SharedResult<SharedBlockDescriptor> {
    const scratch = new Uint32Array(2);
    // No managed allocation or callbacks while holding the publication lock.
    // Native CAS owns quota/publication authority, never a managed Map/counter.
    lockRegistry(scratch);
    const count = readNumber(
        host,
        registry,
        sharedRegistryPublishedCountOffset,
        scratch,
      ),
      live = readNumber(host, registry, sharedRegistryLiveCountOffset, scratch),
      freeHead = readNumber(
        host,
        registry,
        sharedRegistryFreeHeadOffset,
        scratch,
      ),
      reserved = readNumber(
        host,
        registry,
        sharedRegistryReservedBytesOffset,
        scratch,
      ),
      limit = readNumber(
        host,
        registry,
        sharedRegistryReservationLimitOffset,
        scratch,
      ),
      blocks = readNumber(
        host,
        registry,
        sharedRegistryBlockLimitOffset,
        scratch,
      ),
      page = readNumber(host, registry, sharedRegistryPageSizeOffset, scratch),
      reservation = roundReservation(maximum, page);
    if (
      live >= blocks ||
      !integer(reservation) ||
      reservation > limit - reserved
    ) {
      unlockRegistry();
      return { ok: false, error: "allocation-limit" };
    }
    const handle = freeHead > 0 ? freeHead : count + 1;
    if (!resolveLockedSlot(handle, true, scratch)) {
      unlockRegistry();
      return { ok: false, error: "allocation-limit" };
    }
    const base = host.mapMemory(reservation);
    if (base <= 0) {
      unlockRegistry();
      return { ok: false, error: "allocation-limit" };
    }
    if (!ownedWindow(base, reservation, page)) {
      rollback(host, base, reservation);
      unlockRegistry();
      return { ok: false, error: "allocation-limit" };
    }
    const offset = lockedOffset;
    const nextFree =
      freeHead > 0
        ? readNumber(
            host,
            lockedSegment,
            offset + sharedBlockNextFreeOffset,
            scratch,
          )
        : 0;
    writeNumber(host, lockedSegment, offset + sharedBlockAddressOffset, base);
    writeNumber(
      host,
      lockedSegment,
      offset + sharedBlockReservationOffset,
      reservation,
    );
    writeNumber(
      host,
      lockedSegment,
      offset + sharedBlockMaximumOffset,
      maximum,
    );
    writeNumber(host, lockedSegment, offset + sharedBlockLengthOffset, initial);
    writeNumber(
      host,
      lockedSegment,
      offset + sharedBlockGrowableOffset,
      growable ? 1 : 0,
    );
    writeNumber(host, lockedSegment, offset + sharedBlockRefsOffset, 1);
    writeNumber(host, lockedSegment, offset + sharedBlockNextFreeOffset, 0);
    writeNumber(
      host,
      lockedSegment,
      offset + sharedBlockStateOffset,
      sharedBlockPublished,
    );
    writeNumber(
      host,
      registry,
      sharedRegistryReservedBytesOffset,
      reserved + reservation,
    );
    writeNumber(host, registry, sharedRegistryLiveCountOffset, live + 1);
    if (freeHead > 0)
      writeNumber(host, registry, sharedRegistryFreeHeadOffset, nextFree);
    else
      writeNumber(
        host,
        registry,
        sharedRegistryPublishedCountOffset,
        count + 1,
      );
    unlockRegistry();
    if (handle < locations.length) locations[handle] = undefined;
    return {
      ok: true,
      value: {
        handle,
        blockId: handle,
        maxByteLength: maximum,
        growable,
      },
    };
  }
  function create(
    initial: number,
    maximum: number,
    growable: boolean,
  ): SharedResult<SharedBlockDescriptor> {
    if (
      !integer(initial) ||
      !integer(maximum) ||
      initial > maximum ||
      (!growable && initial !== maximum)
    )
      return { ok: false, error: "invalid-length" };
    if (reclamation !== undefined && holds.length > 0) {
      const reservation = roundReservation(maximum, pageSize);
      if (heldBytes + reservation > collectAt || holds.length >= sweepAt) {
        sweep(false);
        if (
          holds.length > 0 &&
          (heldBytes + reservation > collectAt || holds.length >= sweepAt)
        )
          sweep(true);
      }
    }
    const created = createOnce(initial, maximum, growable);
    if (
      !created.ok &&
      created.error === "allocation-limit" &&
      reclamation !== undefined
    ) {
      sweep(true);
      return createOnce(initial, maximum, growable);
    }
    return created;
  }
  function describe(handle: number): SharedResult<SharedBlockDescriptor> {
    const block = location(handle, facadeScratch);
    return block === undefined
      ? { ok: false, error: "invalid-handle" }
      : {
          ok: true,
          value: {
            handle,
            blockId: handle,
            maxByteLength: block.maximum,
            growable: block.growable,
          },
        };
  }
  function length(handle: number, order: SharedOrder): SharedResult<number> {
    const block = location(handle, facadeScratch);
    if (block === undefined) return { ok: false, error: "invalid-handle" };
    const code = orderCode(order);
    if (code < 0) return { ok: false, error: "invalid-order" };
    return {
      ok: true,
      value: blockLength(block, code, facadeScratch),
    };
  }
  function foreignAddress(
    handle: number,
    offset: number,
    extent: number,
  ): SharedResult<number> {
    const scratch = new Uint32Array(2);
    const block = location(handle, scratch);
    if (block === undefined) return { ok: false, error: "invalid-handle" };
    const length = readNumber(
      host,
      block.segment,
      block.offset + sharedBlockLengthOffset,
      scratch,
      orderCode("seq-cst"),
    );
    if (
      !integer(offset) ||
      !integer(extent) ||
      offset > length ||
      extent > length - offset
    )
      return { ok: false, error: "invalid-range" };
    return { ok: true, value: block.base + offset };
  }

  function grow(handle: number, target: number): SharedStatus {
    const scratch = new Uint32Array(2),
      block = location(handle, scratch);
    if (block === undefined) return "invalid-handle";
    if (!block.growable) return "fixed-length";
    if (!integer(target) || target > block.maximum) return "invalid-length";
    let current = readNumber(
      host,
      block.segment,
      block.offset + sharedBlockLengthOffset,
      scratch,
    );
    for (;;) {
      if (target < current) return "invalid-length";
      const observed = compareNumber(
        host,
        block.segment,
        block.offset + sharedBlockLengthOffset,
        current,
        target,
        scratch,
      );
      if (observed === current) return "none";
      current = observed;
    }
  }
  function readUnsigned(
    handle: number,
    offset: number,
    width: SharedUnsignedWidth,
    order: SharedOrder,
  ): SharedResult<number> {
    const block = location(handle, facadeScratch);
    if (block === undefined) return { ok: false, error: "invalid-handle" };
    const status = access(offset, width, order, false);
    if (status !== "none") return { ok: false, error: status };
    const code = orderCode(order);
    const length = blockLength(block, code, facadeScratch);
    const value = host.readSharedUnsigned(
      block.base,
      length,
      offset,
      width,
      code,
    );
    return value < 0
      ? { ok: false, error: "invalid-range" }
      : { ok: true, value };
  }
  function writeUnsigned(
    handle: number,
    offset: number,
    width: SharedUnsignedWidth,
    value: number,
    order: SharedOrder,
  ): SharedStatus {
    const block = location(handle, facadeScratch);
    if (block === undefined) return "invalid-handle";
    const status = access(offset, width, order, false);
    if (status !== "none") return status;
    if (
      !integer(value) ||
      value > (width === 1 ? 255 : width === 2 ? 65535 : 4294967295)
    )
      return "invalid-value";
    const code = orderCode(order);
    const length = blockLength(block, code, facadeScratch);
    return host.writeSharedUnsigned(
      block.base,
      length,
      offset,
      width,
      value,
      code,
    ) === 0
      ? "none"
      : "invalid-range";
  }
  function readWord64(
    handle: number,
    offset: number,
    order: SharedOrder,
    output: Uint32Array,
  ): SharedStatus {
    const block = location(handle, facadeScratch);
    if (block === undefined) return "invalid-handle";
    const status = access(offset, 8, order, true);
    if (status !== "none") return status;
    if (output.length < 2) return "invalid-value";
    const code = orderCode(order);
    const length = blockLength(block, code, facadeScratch);
    return host.readSharedWord64(block.base, length, offset, code, output) === 0
      ? "none"
      : "invalid-range";
  }
  function writeWord64(
    handle: number,
    offset: number,
    order: SharedOrder,
    lo: number,
    hi: number,
  ): SharedStatus {
    const block = location(handle, facadeScratch);
    if (block === undefined) return "invalid-handle";
    const status = access(offset, 8, order, true);
    if (status !== "none") return status;
    if (!integer(lo) || !integer(hi) || lo > 0xffffffff || hi > 0xffffffff)
      return "invalid-value";
    const code = orderCode(order);
    const length = blockLength(block, code, facadeScratch);
    return host.writeSharedWord64(block.base, length, offset, code, lo, hi) ===
      0
      ? "none"
      : "invalid-range";
  }
  function compareExchangeUnsigned(
    handle: number,
    offset: number,
    width: SharedUnsignedWidth,
    expected: number,
    replacement: number,
  ): SharedResult<number> {
    const block = location(handle, facadeScratch);
    if (block === undefined) return { ok: false, error: "invalid-handle" };
    const status = access(offset, width, "seq-cst", false);
    if (status !== "none") return { ok: false, error: status };
    const maximum = width === 1 ? 255 : width === 2 ? 65535 : 4294967295;
    if (
      !integer(expected) ||
      expected > maximum ||
      !integer(replacement) ||
      replacement > maximum
    )
      return { ok: false, error: "invalid-value" };
    const length = blockLength(block, 1, facadeScratch);
    const atomic = atomicHost;
    if (atomic === undefined) throw "NATIVE_SHARED_ATOMIC_AUTHORITY";
    const value = atomic.compareExchangeSharedUnsigned(
      block.base,
      length,
      offset,
      width,
      expected,
      replacement,
    );
    return value < 0
      ? { ok: false, error: "invalid-range" }
      : { ok: true, value };
  }
  /** The compare-exchange loop of one read-modify-write, under a single
   * block lookup and length read. */
  function updateUnsigned(
    handle: number,
    offset: number,
    width: SharedUnsignedWidth,
    operation: SharedUpdate,
    operand: number,
  ): SharedResult<number> {
    const block = location(handle, facadeScratch);
    if (block === undefined) return { ok: false, error: "invalid-handle" };
    const status = access(offset, width, "seq-cst", false);
    if (status !== "none") return { ok: false, error: status };
    const maximum = width === 1 ? 255 : width === 2 ? 65535 : 4294967295;
    if (!integer(operand) || operand > maximum)
      return { ok: false, error: "invalid-value" };
    const length = blockLength(block, 1, facadeScratch);
    const atomic = atomicHost;
    if (atomic === undefined) throw "NATIVE_SHARED_ATOMIC_AUTHORITY";
    let previous = host.readSharedUnsigned(
      block.base,
      length,
      offset,
      width,
      1,
    );
    for (;;) {
      if (previous < 0) return { ok: false, error: "invalid-range" };
      const observed = atomic.compareExchangeSharedUnsigned(
        block.base,
        length,
        offset,
        width,
        previous,
        sharedUpdateValue(operation, previous, operand, width),
      );
      if (observed === previous) return { ok: true, value: previous };
      previous = observed;
    }
  }
  function compareExchangeWord64(
    handle: number,
    offset: number,
    expectedLo: number,
    expectedHi: number,
    replacementLo: number,
    replacementHi: number,
    output: Uint32Array,
  ): SharedStatus {
    const block = location(handle, facadeScratch);
    if (block === undefined) return "invalid-handle";
    const status = access(offset, 8, "seq-cst", true);
    if (status !== "none") return status;
    if (
      output.length < 2 ||
      !integer(expectedLo) ||
      expectedLo > 0xffffffff ||
      !integer(expectedHi) ||
      expectedHi > 0xffffffff ||
      !integer(replacementLo) ||
      replacementLo > 0xffffffff ||
      !integer(replacementHi) ||
      replacementHi > 0xffffffff
    )
      return "invalid-value";
    const length = blockLength(block, 1, facadeScratch);
    return host.compareExchangeSharedWord64(
      block.base,
      length,
      offset,
      expectedLo,
      expectedHi,
      replacementLo,
      replacementHi,
      output,
    ) === 0
      ? "none"
      : "invalid-range";
  }
  const atomics: SharedBlockAtomics | undefined =
    atomicHost === undefined
      ? undefined
      : {
          compareExchangeUnsigned: (
            handle,
            offset,
            width,
            expected,
            replacement,
          ): SharedResult<number> =>
            compareExchangeUnsigned(
              handle,
              offset,
              width,
              expected,
              replacement,
            ),
          compareExchangeWord64: (
            handle,
            offset,
            expectedLo,
            expectedHi,
            replacementLo,
            replacementHi,
            output,
          ): SharedStatus =>
            compareExchangeWord64(
              handle,
              offset,
              expectedLo,
              expectedHi,
              replacementLo,
              replacementHi,
              output,
            ),
          updateUnsigned: (
            handle,
            offset,
            width,
            operation,
            operand,
          ): SharedResult<number> =>
            updateUnsigned(handle, offset, width, operation, operand),
        };
  function waiterLocation(
    handle: number,
    offset: number,
    width: 4 | 8,
  ): SharedResult<NativeWaitLocation> {
    if (width !== 4 && width !== 8)
      return { ok: false, error: "invalid-width" };
    const block = location(handle, facadeScratch);
    if (block === undefined) return { ok: false, error: "invalid-handle" };
    const status = access(offset, width, "seq-cst", width === 8);
    if (status !== "none") return { ok: false, error: status };
    const length = blockLength(block, 1, facadeScratch);
    if (offset > length || width > length - offset)
      return { ok: false, error: "invalid-range" };
    return {
      ok: true,
      value: {
        engineId: registry.engineId,
        blockId: handle,
        address: block.base,
        byteLength: length,
        byteOffset: offset,
        width,
      },
    };
  }
  function configureWaiting(
    active: NativeWaitRegistry,
    now: () => number,
  ): SharedBlockWaiting {
    const waitTickets: number[] = [];
    const waitHandles: number[] = [];
    return {
      registryId: active.registry.base,
      register: (handle, offset, width, lo, hi, zeroTimeout) => {
        if (!retain(handle)) return { ok: false, error: "invalid-handle" };
        const grant = waiterLocation(handle, offset, width);
        if (!grant.ok) {
          release(handle);
          return grant;
        }
        const registered = active.register(grant.value, lo, hi, zeroTimeout);
        if (!registered.ok || registered.value.state !== "waiting") {
          release(handle);
          return registered;
        }
        waitTickets.push(registered.value.ticket);
        waitHandles.push(handle);
        return registered;
      },
      poll: (ticket) => active.poll(ticket),
      order: (ticket) => active.order(ticket),
      expire: (ticket) => active.expire(ticket),
      take: (ticket) => {
        const result = active.take(ticket);
        if (result.ok) {
          for (let index = 0; index < waitTickets.length; index++) {
            if (waitTickets[index] === ticket) {
              const handle = waitHandles[index];
              const last = waitTickets.length - 1;
              if (index !== last) {
                waitTickets[index] = waitTickets[last] ?? 0;
                waitHandles[index] = waitHandles[last] ?? 0;
              }
              waitTickets.pop();
              waitHandles.pop();
              if (handle !== undefined) release(handle);
              break;
            }
          }
        }
        return result;
      },
      park: (ticket, timeout) => active.park(ticket, timeout),
      now,
    };
  }
  function configureNotifications(
    active: NativeWaitRegistry,
  ): SharedBlockNotifications {
    return {
      notifyOrdered: (handle, offset, width, count) => {
        const grant = waiterLocation(handle, offset, width);
        return grant.ok
          ? active.notifyOrdered(grant.value.blockId, offset, width, count)
          : grant;
      },
      notify: (handle, offset, width, count) => {
        const grant = waiterLocation(handle, offset, width);
        return grant.ok
          ? active.notify(grant.value.blockId, offset, width, count)
          : grant;
      },
    };
  }
  const nativeWaiting =
    waiters === undefined || clock === undefined
      ? undefined
      : configureWaiting(waiters, clock);
  const waiting =
    nativeWaiting === undefined || wrapWaiting === undefined
      ? nativeWaiting
      : wrapWaiting(nativeWaiting);
  const notifications =
    waiters === undefined ? undefined : configureNotifications(waiters);
  return {
    engineId: registry.engineId,
    registry,
    waitRegistry: waiters?.registry,
    waitEvents: waiters,
    waiting,
    notifications,
    atomics,
    create: (initial, maximum, growable): SharedResult<SharedBlockDescriptor> =>
      create(initial, maximum, growable),
    describe: (handle): SharedResult<SharedBlockDescriptor> => describe(handle),
    address: (handle): number => {
      const block = location(handle, facadeScratch);
      return block === undefined ? 0 : block.base;
    },
    bytes: (handle): Uint8Array | undefined => {
      const block = location(handle, facadeScratch);
      if (block === undefined) return undefined;
      if (reclamation !== undefined) {
        if (!retain(handle)) return undefined;
        const view = adoptExternal(
          new Uint8Array(0),
          block.base,
          block.maximum,
        );
        track(handle, view);
        return view;
      }
      return adoptExternal(new Uint8Array(0), block.base, block.maximum);
    },
    retain: (handle): boolean => retain(handle),
    release: (handle): void => release(handle),
    track: (handle, holder): void => track(handle, holder),
    sweep: (force): void => sweep(force),
    close: (): void => {
      if (closed) return;
      closed = true;
      for (let index = 0; index < holds.length; index++) {
        const entry = holds[index];
        if (entry !== undefined) release(entry.handle);
      }
      holds.length = 0;
      heldBytes = 0;
    },
    handleAt: (address): number => {
      if (!integer(address) || address === 0) return 0;
      const count = readNumber(
        host,
        registry,
        sharedRegistryPublishedCountOffset,
        facadeScratch,
      );
      for (let handle = 1; handle <= count; handle++) {
        const block = location(handle, facadeScratch);
        if (block !== undefined && block.base === address) return handle;
      }
      return 0;
    },
    length: (handle, order): SharedResult<number> => length(handle, order),
    foreignAddress: (handle, offset, extent): SharedResult<number> =>
      foreignAddress(handle, offset, extent),
    grow: (handle, target): SharedStatus => grow(handle, target),
    readUnsigned: (handle, offset, width, order): SharedResult<number> =>
      readUnsigned(handle, offset, width, order),
    writeUnsigned: (handle, offset, width, value, order): SharedStatus =>
      writeUnsigned(handle, offset, width, value, order),
    readWord64: (handle, offset, order, output): SharedStatus =>
      readWord64(handle, offset, order, output),
    writeWord64: (handle, offset, order, lo, hi): SharedStatus =>
      writeWord64(handle, offset, order, lo, hi),
  };
}
function access(
  offset: number,
  width: number,
  order: SharedOrder,
  word: boolean,
): SharedStatus {
  if (orderCode(order) < 0) return "invalid-order";
  if (word ? width !== 8 : width !== 1 && width !== 2 && width !== 4)
    return "invalid-width";
  if (!integer(offset)) return "invalid-range";
  return offset % width === 0 ? "none" : "unaligned";
}

export {
  createNativeWaitRegistry,
  attachNativeWaitRegistry,
  nativeWaiterParkingHost,
  type NativeWaitRegistry,
  type NativeWaitLocation,
  type NativeWaitState,
  type NativeWaitRegistration,
  type NativeWaiterParkingHost,
} from "./shared-waiters.ts";
