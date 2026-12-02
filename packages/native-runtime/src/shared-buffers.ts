import {
  sharedBlockAddressOffset,
  sharedBlockDescriptorBytes,
  sharedBlockLengthOffset,
  sharedBlockPublished,
  sharedBlockStateOffset,
  sharedRegistryHeaderBytes,
  sharedRegistryNextSegmentOffset,
  sharedRegistryPageSizeOffset,
  sharedRegistryPublishedCountOffset,
  sharedRegistrySegmentCapacityOffset,
  sharedSegmentHeaderBytes,
  sharedSegmentNextOffset,
} from "@tint/abi/shared-block";
import { externalAddress } from "./ffi/primitives.ts";
import { monotonicMilliseconds } from "./intrinsics/clock.ts";
import { collectGarbage, currentContextDomain } from "./intrinsics/memory.ts";
import {
  attachNativeSharedBlockService,
  createNativeSharedBlockService,
  nativeSharedAtomicMemoryHost,
  nativeSharedMemoryHost,
  type NativeSharedBlockService,
} from "./shared-blocks.ts";
import {
  readNumber,
  writeNumber,
  type NativeSharedBlockRegistry,
  type NativeSharedMemoryHost,
} from "./shared-memory-host.ts";
import {
  attachNativeWaitRegistry,
  createNativeWaitRegistry,
  nativeWaiterParkingHost,
  type NativeWaitRegistry,
} from "./shared-waiters.ts";

// Identity-page and worker-record byte offsets matching @tint/abi/host
// (literal constants so single-module runtimes without module init stay pure).
const nativeIdentityWaitRegistryBaseOffset = 40;
const nativeIdentityWaitRegistryLengthOffset = 48;
const nativeIdentityWaitRegistryEngineOffset = 56;
const nativeIdentityWorkerRecordOffset = 64;
const nativeIdentitySharedBlockHoldTableOffset = 72;
const nativeWorkerStopStateOffset = 72;
const nativeWorkerWaitTicketOffset = 104;

// Typed SharedArrayBuffer hold table layout matching external-memory.ts.
const holdTableMagic = 0x54534248;
const holdTableHeaderBytes = 64;
const holdTableEntryBytes = 40;
const holdTableInitialCapacity = 2048;
const holdTableInitialCollectBytes = 16777216;
const holdTableInitialSweepCount = 512;
const holdTableMagicOffset = 0;
const holdTableCapacityOffset = 8;
const holdTableCountOffset = 16;
const holdTableBytesOffset = 24;
const holdTableCollectAtOffset = 32;
const holdTableSweepAtOffset = 40;
const holdTablePendingOffset = 48;
const holdTableMappingBytesOffset = 56;
const holdEntryAddressOffset = 0;
const holdEntryHandleOffset = 8;
const holdEntryReservationOffset = 16;
const holdEntryStateOffset = 24;
const holdEntryMarkedOffset = 32;

// Typed SharedArrayBuffers (docs/design-worker-runtime.md, "Typed
// buffers"): each is the payload of a fixed-length block of its isolate's
// shared block service, viewed as a nonmoving borrowed byte array. The
// isolate's hold table (identity page word 9) records live typed blocks so
// generational collections sweep unreachable blocks and decrement their
// shared descriptor reference counts.
//
// Typed code reaches the service without module state, which its runtime
// helpers cannot hold: the isolate's registry is recorded in its hosted
// context's identity page (nativeContextDomainOffset), a zeroed page
// mapped for each context and otherwise used only for its address. Word 0
// holds the registry's address and word 1 its byte length, both zero until
// the isolate first has a service. Words 5-7 hold the wait registry
// (base, byteLength, engineId), word 8 holds the worker lifecycle record
// address (0 in the main isolate), and word 9 holds the typed block hold
// table address (0 until first use). They are accessed outside any managed
// heap through the shared memory host, which the generational mutator's
// closed-world proof admits (raw memory-word writes it does not).
function identityPage(): NativeSharedBlockRegistry {
  const page = currentContextDomain();
  if (page <= 0) throw "SHARED_BLOCKS_CONTEXT";
  return { base: page, byteLength: 80, engineId: page };
}
function holdSlot(address: number, mask: number): number {
  const page = Math.floor(address / 4096);
  return ((page >>> 2) ^ page ^ (page >>> 11)) & mask;
}
function roundHoldTableBytes(bytes: number): number {
  return Math.ceil(bytes / 16384) * 16384;
}
function readHoldTable(
  memory: NativeSharedMemoryHost,
  page: NativeSharedBlockRegistry,
  scratch: Uint32Array,
): NativeSharedBlockRegistry | undefined {
  const base = readNumber(
    memory,
    page,
    nativeIdentitySharedBlockHoldTableOffset,
    scratch,
  );
  if (base <= 0) return undefined;
  const header: NativeSharedBlockRegistry = {
    base,
    byteLength: holdTableHeaderBytes,
    engineId: base,
  };
  const byteLength = readNumber(
    memory,
    header,
    holdTableMappingBytesOffset,
    scratch,
  );
  if (byteLength < holdTableHeaderBytes) throw "SHARED_BLOCK_HOLD_TABLE";
  return { base, byteLength, engineId: base };
}
function ensureHoldTable(
  memory: NativeSharedMemoryHost,
  page: NativeSharedBlockRegistry,
  scratch: Uint32Array,
): NativeSharedBlockRegistry {
  const existing = readHoldTable(memory, page, scratch);
  if (existing !== undefined) return existing;
  const byteLength = roundHoldTableBytes(
    holdTableHeaderBytes + holdTableInitialCapacity * holdTableEntryBytes,
  );
  const base = memory.mapMemory(byteLength);
  if (base <= 0) throw new RangeError("Array buffer allocation failed");
  const table: NativeSharedBlockRegistry = {
    base,
    byteLength,
    engineId: base,
  };
  writeNumber(memory, table, holdTableMagicOffset, holdTableMagic);
  writeNumber(memory, table, holdTableCapacityOffset, holdTableInitialCapacity);
  writeNumber(memory, table, holdTableCountOffset, 0);
  writeNumber(memory, table, holdTableBytesOffset, 0);
  writeNumber(
    memory,
    table,
    holdTableCollectAtOffset,
    holdTableInitialCollectBytes,
  );
  writeNumber(
    memory,
    table,
    holdTableSweepAtOffset,
    holdTableInitialSweepCount,
  );
  writeNumber(memory, table, holdTablePendingOffset, 0);
  writeNumber(memory, table, holdTableMappingBytesOffset, byteLength);
  writeNumber(memory, page, nativeIdentitySharedBlockHoldTableOffset, base);
  return table;
}
function growHoldTable(
  memory: NativeSharedMemoryHost,
  page: NativeSharedBlockRegistry,
  table: NativeSharedBlockRegistry,
  scratch: Uint32Array,
): NativeSharedBlockRegistry | undefined {
  const oldCapacity = readNumber(
    memory,
    table,
    holdTableCapacityOffset,
    scratch,
  );
  const nextCapacity = oldCapacity * 2;
  const nextBytes = roundHoldTableBytes(
    holdTableHeaderBytes + nextCapacity * holdTableEntryBytes,
  );
  const nextBase = memory.mapMemory(nextBytes);
  if (nextBase <= 0) return undefined;
  const nextTable: NativeSharedBlockRegistry = {
    base: nextBase,
    byteLength: nextBytes,
    engineId: nextBase,
  };
  const count = readNumber(memory, table, holdTableCountOffset, scratch);
  const heldBytes = readNumber(memory, table, holdTableBytesOffset, scratch);
  const collectAt = readNumber(
    memory,
    table,
    holdTableCollectAtOffset,
    scratch,
  );
  const sweepAt = readNumber(memory, table, holdTableSweepAtOffset, scratch);
  writeNumber(memory, nextTable, holdTableMagicOffset, holdTableMagic);
  writeNumber(memory, nextTable, holdTableCapacityOffset, nextCapacity);
  writeNumber(memory, nextTable, holdTableCountOffset, count);
  writeNumber(memory, nextTable, holdTableBytesOffset, heldBytes);
  writeNumber(memory, nextTable, holdTableCollectAtOffset, collectAt);
  writeNumber(memory, nextTable, holdTableSweepAtOffset, sweepAt);
  writeNumber(memory, nextTable, holdTablePendingOffset, 0);
  writeNumber(memory, nextTable, holdTableMappingBytesOffset, nextBytes);
  const nextMask = nextCapacity - 1;
  for (let slot = 0; slot < oldCapacity; slot++) {
    const src = holdTableHeaderBytes + slot * holdTableEntryBytes;
    const address = readNumber(
      memory,
      table,
      src + holdEntryAddressOffset,
      scratch,
    );
    if (address === 0) continue;
    let dstSlot = holdSlot(address, nextMask);
    for (;;) {
      const dst = holdTableHeaderBytes + dstSlot * holdTableEntryBytes;
      if (
        readNumber(memory, nextTable, dst + holdEntryAddressOffset, scratch) ===
        0
      ) {
        writeNumber(memory, nextTable, dst + holdEntryAddressOffset, address);
        writeNumber(
          memory,
          nextTable,
          dst + holdEntryHandleOffset,
          readNumber(memory, table, src + holdEntryHandleOffset, scratch),
        );
        writeNumber(
          memory,
          nextTable,
          dst + holdEntryReservationOffset,
          readNumber(memory, table, src + holdEntryReservationOffset, scratch),
        );
        writeNumber(
          memory,
          nextTable,
          dst + holdEntryStateOffset,
          readNumber(memory, table, src + holdEntryStateOffset, scratch),
        );
        writeNumber(memory, nextTable, dst + holdEntryMarkedOffset, 0);
        break;
      }
      dstSlot = (dstSlot + 1) & nextMask;
    }
  }
  writeNumber(memory, page, nativeIdentitySharedBlockHoldTableOffset, nextBase);
  memory.unmapMemory(table.base, table.byteLength);
  return nextTable;
}
function recordHeldBlock(
  memory: NativeSharedMemoryHost,
  page: NativeSharedBlockRegistry,
  table: NativeSharedBlockRegistry,
  address: number,
  handle: number,
  reservation: number,
  scratch: Uint32Array,
): boolean {
  let active = table;
  let capacity = readNumber(memory, active, holdTableCapacityOffset, scratch);
  const count = readNumber(memory, active, holdTableCountOffset, scratch);
  if ((count + 1) * 2 > capacity) {
    const grown = growHoldTable(memory, page, active, scratch);
    if (grown === undefined) return false;
    active = grown;
    capacity = readNumber(memory, active, holdTableCapacityOffset, scratch);
  }
  const mask = capacity - 1;
  let slot = holdSlot(address, mask);
  for (;;) {
    const entry = holdTableHeaderBytes + slot * holdTableEntryBytes;
    const existing = readNumber(
      memory,
      active,
      entry + holdEntryAddressOffset,
      scratch,
    );
    if (existing === 0) {
      writeNumber(memory, active, entry + holdEntryAddressOffset, address);
      writeNumber(memory, active, entry + holdEntryHandleOffset, handle);
      writeNumber(
        memory,
        active,
        entry + holdEntryReservationOffset,
        reservation,
      );
      writeNumber(memory, active, entry + holdEntryStateOffset, 1);
      writeNumber(memory, active, entry + holdEntryMarkedOffset, 0);
      break;
    }
    slot = (slot + 1) & mask;
  }
  const heldBytes = readNumber(memory, active, holdTableBytesOffset, scratch);
  writeNumber(memory, active, holdTableCountOffset, count + 1);
  writeNumber(memory, active, holdTableBytesOffset, heldBytes + reservation);
  writeNumber(memory, active, holdTablePendingOffset, handle);
  return true;
}
/** Record `service` as the isolate's shared block service: the Worker
 * host's, created or attached before any of the isolate's code runs. */
export function installIsolateSharedBlocks(
  service: NativeSharedBlockService,
  workerRecordBase: number = 0,
): void {
  const memory = nativeSharedMemoryHost(),
    page = identityPage(),
    registry = service.registry,
    scratch = new Uint32Array(2),
    current = readNumber(memory, page, 0, scratch);
  if (current !== 0 && current !== registry.base) throw "ISOLATE_SHARED_BLOCKS";
  writeNumber(memory, page, 8, registry.byteLength);
  writeNumber(memory, page, 0, registry.base);
  const waitRegistry = service.waitRegistry;
  if (waitRegistry !== undefined) {
    writeNumber(
      memory,
      page,
      nativeIdentityWaitRegistryLengthOffset,
      waitRegistry.byteLength,
    );
    writeNumber(
      memory,
      page,
      nativeIdentityWaitRegistryEngineOffset,
      waitRegistry.engineId,
    );
    writeNumber(
      memory,
      page,
      nativeIdentityWaitRegistryBaseOffset,
      waitRegistry.base,
    );
  }
  if (workerRecordBase > 0)
    writeNumber(
      memory,
      page,
      nativeIdentityWorkerRecordOffset,
      workerRecordBase,
    );
}
/** The isolate's shared block service. An isolate without a Worker host
 * creates one on first use, which no other agent can reach. */
export function isolateSharedBlocks(): NativeSharedBlockService {
  const memory = nativeSharedMemoryHost(),
    atomic = nativeSharedAtomicMemoryHost(),
    page = identityPage(),
    scratch = new Uint32Array(2),
    base = readNumber(memory, page, 0, scratch);
  if (base > 0) {
    const attached = attachNativeSharedBlockService(
      memory,
      {
        base,
        byteLength: readNumber(memory, page, 8, scratch),
        engineId: base,
      },
      atomic,
    );
    if (!attached.ok) throw "ISOLATE_SHARED_BLOCKS";
    return attached.value;
  }
  const created = createNativeSharedBlockService(
    memory,
    {
      pageSize: 16384,
      maxBlocks: Number.MAX_SAFE_INTEGER,
      maxReservedBytes: Number.MAX_SAFE_INTEGER,
    },
    atomic,
  );
  if (!created.ok) throw new RangeError("Array buffer allocation failed");
  installIsolateSharedBlocks(created.value);
  return created.value;
}
/** A typed `new SharedArrayBuffer(length)`, `length` already a valid
 * index: a new fixed-length block's payload address. */
export function newSharedBlock(length: number): number {
  const memory = nativeSharedMemoryHost(),
    page = identityPage(),
    scratch = new Uint32Array(2);
  const shared = isolateSharedBlocks();
  const pageSize = readNumber(
    memory,
    shared.registry,
    sharedRegistryPageSizeOffset,
    scratch,
  );
  const reservation = Math.ceil(Math.max(1, length) / pageSize) * pageSize;
  let table = ensureHoldTable(memory, page, scratch);
  writeNumber(memory, table, holdTablePendingOffset, 0);
  const heldBytes = readNumber(memory, table, holdTableBytesOffset, scratch);
  const heldCount = readNumber(memory, table, holdTableCountOffset, scratch);
  const collectAt = readNumber(
    memory,
    table,
    holdTableCollectAtOffset,
    scratch,
  );
  const sweepAt = readNumber(memory, table, holdTableSweepAtOffset, scratch);
  if (
    (heldBytes > 0 && heldBytes + reservation > collectAt) ||
    heldCount >= sweepAt
  )
    collectGarbage();
  let created = shared.create(length, length, false);
  if (!created.ok && created.error === "allocation-limit") {
    collectGarbage();
    created = shared.create(length, length, false);
  }
  if (!created.ok) throw new RangeError("Array buffer allocation failed");
  const handle = created.value.handle;
  const address = shared.address(handle);
  table = ensureHoldTable(memory, page, scratch);
  if (
    !recordHeldBlock(memory, page, table, address, handle, reservation, scratch)
  ) {
    const release = shared.release;
    if (release !== undefined) release(handle);
    throw new RangeError("Array buffer allocation failed");
  }
  return address;
}
interface SharedBlockEntry {
  readonly handle: number;
  readonly base: number;
  readonly byteLength: number;
}
function lookupRegistryBlock(
  memory: NativeSharedMemoryHost,
  registry: NativeSharedBlockRegistry,
  handle: number,
  address: number,
  scratch: Uint32Array,
): SharedBlockEntry | undefined {
  const count = readNumber(
    memory,
    registry,
    sharedRegistryPublishedCountOffset,
    scratch,
  );
  if (handle < 1 || handle > count) return undefined;
  const segmentCapacity = readNumber(
    memory,
    registry,
    sharedRegistrySegmentCapacityOffset,
    scratch,
  );
  if (segmentCapacity <= 0) return undefined;
  const pageSize = readNumber(
    memory,
    registry,
    sharedRegistryPageSizeOffset,
    scratch,
  );
  const overflowBytes =
    Math.ceil(
      (sharedSegmentHeaderBytes +
        segmentCapacity * sharedBlockDescriptorBytes) /
        pageSize,
    ) * pageSize;
  const zeroIndex = handle - 1;
  const segmentIndex = Math.floor(zeroIndex / segmentCapacity);
  const localIndex = zeroIndex - segmentIndex * segmentCapacity;
  let segment = registry;
  let offset: number;
  if (segmentIndex === 0) {
    offset =
      sharedRegistryHeaderBytes + localIndex * sharedBlockDescriptorBytes;
  } else {
    let segBase = readNumber(
      memory,
      registry,
      sharedRegistryNextSegmentOffset,
      scratch,
    );
    for (let i = 1; i < segmentIndex && segBase > 0; i++) {
      segBase = readNumber(
        memory,
        { base: segBase, byteLength: overflowBytes, engineId: segBase },
        sharedSegmentNextOffset,
        scratch,
      );
    }
    if (segBase <= 0) return undefined;
    segment = { base: segBase, byteLength: overflowBytes, engineId: segBase };
    offset = sharedSegmentHeaderBytes + localIndex * sharedBlockDescriptorBytes;
  }
  if (
    readNumber(memory, segment, offset + sharedBlockStateOffset, scratch) !==
      sharedBlockPublished ||
    readNumber(memory, segment, offset + sharedBlockAddressOffset, scratch) !==
      address
  )
    return undefined;
  return {
    handle,
    base: address,
    byteLength: readNumber(
      memory,
      segment,
      offset + sharedBlockLengthOffset,
      scratch,
    ),
  };
}
function findSharedBlock(
  memory: NativeSharedMemoryHost,
  page: NativeSharedBlockRegistry,
  address: number,
  scratch: Uint32Array,
): SharedBlockEntry | undefined {
  if (address <= 0) return undefined;
  const base = readNumber(memory, page, 0, scratch);
  if (base <= 0) return undefined;
  const registry: NativeSharedBlockRegistry = {
    base,
    byteLength: readNumber(memory, page, 8, scratch),
    engineId: base,
  };
  const table = readHoldTable(memory, page, scratch);
  if (table !== undefined) {
    const capacity = readNumber(
      memory,
      table,
      holdTableCapacityOffset,
      scratch,
    );
    const mask = capacity - 1;
    let slot = holdSlot(address, mask);
    for (;;) {
      const entry = holdTableHeaderBytes + slot * holdTableEntryBytes;
      const existing = readNumber(
        memory,
        table,
        entry + holdEntryAddressOffset,
        scratch,
      );
      if (existing === 0) break;
      if (existing === address) {
        const handle = readNumber(
          memory,
          table,
          entry + holdEntryHandleOffset,
          scratch,
        );
        const found = lookupRegistryBlock(
          memory,
          registry,
          handle,
          address,
          scratch,
        );
        if (found !== undefined) return found;
        break;
      }
      slot = (slot + 1) & mask;
    }
  }
  const count = readNumber(
    memory,
    registry,
    sharedRegistryPublishedCountOffset,
    scratch,
  );
  const segmentCapacity = readNumber(
    memory,
    registry,
    sharedRegistrySegmentCapacityOffset,
    scratch,
  );
  if (segmentCapacity <= 0) return undefined;
  const pageSize = readNumber(
    memory,
    registry,
    sharedRegistryPageSizeOffset,
    scratch,
  );
  const overflowBytes =
    Math.ceil(
      (sharedSegmentHeaderBytes +
        segmentCapacity * sharedBlockDescriptorBytes) /
        pageSize,
    ) * pageSize;
  let remaining = count;
  let handleBase = 1;
  let segment = registry;
  let headerBytes = sharedRegistryHeaderBytes;
  let nextSegBase = readNumber(
    memory,
    registry,
    sharedRegistryNextSegmentOffset,
    scratch,
  );
  while (remaining > 0) {
    const limit = Math.min(remaining, segmentCapacity);
    for (let i = 0; i < limit; i++) {
      const offset = headerBytes + i * sharedBlockDescriptorBytes;
      if (
        readNumber(
          memory,
          segment,
          offset + sharedBlockStateOffset,
          scratch,
        ) === sharedBlockPublished &&
        readNumber(
          memory,
          segment,
          offset + sharedBlockAddressOffset,
          scratch,
        ) === address
      )
        return {
          handle: handleBase + i,
          base: address,
          byteLength: readNumber(
            memory,
            segment,
            offset + sharedBlockLengthOffset,
            scratch,
          ),
        };
    }
    remaining -= limit;
    handleBase += limit;
    if (remaining <= 0) break;
    if (nextSegBase <= 0) break;
    segment = {
      base: nextSegBase,
      byteLength: overflowBytes,
      engineId: nextSegBase,
    };
    headerBytes = sharedSegmentHeaderBytes;
    nextSegBase = readNumber(memory, segment, sharedSegmentNextOffset, scratch);
  }
  return undefined;
}
function attachIsolateWaitRegistry(
  memory: NativeSharedMemoryHost,
  page: NativeSharedBlockRegistry,
  scratch: Uint32Array,
  createIfMissing: boolean,
): NativeWaitRegistry | undefined {
  const base = readNumber(
    memory,
    page,
    nativeIdentityWaitRegistryBaseOffset,
    scratch,
  );
  const parking = nativeWaiterParkingHost();
  if (base > 0) {
    const attached = attachNativeWaitRegistry(memory, parking, {
      base,
      byteLength: readNumber(
        memory,
        page,
        nativeIdentityWaitRegistryLengthOffset,
        scratch,
      ),
      engineId: readNumber(
        memory,
        page,
        nativeIdentityWaitRegistryEngineOffset,
        scratch,
      ),
    });
    if (!attached.ok) throw "ISOLATE_WAIT_REGISTRY";
    return attached.value;
  }
  if (!createIfMissing) return undefined;
  const created = createNativeWaitRegistry(memory, parking, page.base, 65536);
  if (!created.ok) throw new RangeError("Wait registry allocation failed");
  const registry = created.value.registry;
  writeNumber(
    memory,
    page,
    nativeIdentityWaitRegistryLengthOffset,
    registry.byteLength,
  );
  writeNumber(
    memory,
    page,
    nativeIdentityWaitRegistryEngineOffset,
    registry.engineId,
  );
  writeNumber(
    memory,
    page,
    nativeIdentityWaitRegistryBaseOffset,
    registry.base,
  );
  return created.value;
}
/** True when `array` is a typed SharedArrayBuffer (a borrowed byte array
 * viewing a published block of this isolate's shared block service). Never
 * creates a service on an isolate that does not already have one. */
export function isNativeSharedArrayBuffer(array: Uint8Array): boolean {
  const address = externalAddress(array);
  if (address < 0) return false;
  const memory = nativeSharedMemoryHost(),
    page = identityPage(),
    scratch = new Uint32Array(2);
  return findSharedBlock(memory, page, address, scratch) !== undefined;
}
/** Typed `Atomics.wait(typedArray, index, value, timeout?)` after view/index
 * validation and operand conversion. Returns "ok", "not-equal", "timed-out",
 * or "" when interrupted by a worker termination stop request. */
export function nativeAtomicsWait(
  bufferAddress: number,
  byteOffset: number,
  width: number,
  expectedLo: number,
  expectedHi: number,
  timeout: number,
): string {
  const elementWidth: 4 | 8 = width === 8 ? 8 : 4;
  const memory = nativeSharedMemoryHost(),
    page = identityPage(),
    scratch = new Uint32Array(2);
  const block = findSharedBlock(memory, page, bufferAddress, scratch);
  if (block === undefined)
    throw new TypeError("Atomics.wait cannot be called in this context");
  const shared = isolateSharedBlocks();
  const retain = shared.retain;
  if (retain !== undefined && !retain(block.handle))
    throw new TypeError("Atomics.wait cannot be called in this context");
  let retained = true;
  try {
    const waiters = attachIsolateWaitRegistry(memory, page, scratch, true);
    if (waiters === undefined) throw "ISOLATE_WAIT_REGISTRY";
    const duration = timeout !== timeout ? Infinity : timeout < 0 ? 0 : timeout;
    const registered = waiters.register(
      {
        engineId: waiters.registry.engineId,
        blockId: block.handle,
        address: block.base,
        byteLength: block.byteLength,
        byteOffset,
        width: elementWidth,
      },
      expectedLo >>> 0,
      elementWidth === 8 ? expectedHi >>> 0 : 0,
      duration === 0,
    );
    if (!registered.ok) throw new RangeError("Too many waiting threads");
    const registration = registered.value;
    if (registration.state !== "waiting") return registration.state;
    const ticket = registration.ticket;
    const workerBase = readNumber(
      memory,
      page,
      nativeIdentityWorkerRecordOffset,
      scratch,
    );
    const workerRecord: NativeSharedBlockRegistry | undefined =
      workerBase > 0
        ? { base: workerBase, byteLength: 16384, engineId: workerBase }
        : undefined;
    function stopRequested(): boolean {
      if (workerRecord === undefined) return false;
      return (
        readNumber(
          memory,
          workerRecord,
          nativeWorkerStopStateOffset,
          scratch,
        ) !== 0
      );
    }
    let live = true;
    try {
      const started = monotonicMilliseconds();
      const deadline = started + duration;
      for (;;) {
        if (stopRequested()) return "";
        const observed = waiters.poll(ticket);
        if (!observed.ok) throw "ATOMIC_WAIT_POLL_INVARIANT";
        if (observed.value !== "waiting") {
          const completed = waiters.take(ticket);
          if (!completed.ok || completed.value === "waiting")
            throw "ATOMIC_WAIT_COMPLETION_INVARIANT";
          live = false;
          if (stopRequested()) return "";
          return completed.value === "notified" ? "ok" : "timed-out";
        }
        const now = monotonicMilliseconds();
        if (now >= deadline) {
          const expired = waiters.expire(ticket);
          if (!expired.ok) throw "ATOMIC_WAIT_TIMEOUT_INVARIANT";
          continue;
        }
        const nanoseconds =
          deadline === Infinity
            ? 0
            : Math.min(
                Number.MAX_SAFE_INTEGER,
                Math.max(1, Math.ceil((deadline - now) * 1000000)),
              );
        if (workerRecord !== undefined)
          writeNumber(
            memory,
            workerRecord,
            nativeWorkerWaitTicketOffset,
            ticket,
          );
        try {
          if (stopRequested()) return "";
          const parked = waiters.park(ticket, nanoseconds);
          if (!parked.ok) throw "ATOMIC_WAIT_PARK_INVARIANT";
          if (stopRequested()) return "";
        } finally {
          if (workerRecord !== undefined)
            writeNumber(memory, workerRecord, nativeWorkerWaitTicketOffset, 0);
        }
      }
    } finally {
      if (live) {
        waiters.expire(ticket);
        waiters.take(ticket);
      }
    }
  } finally {
    if (retained) {
      retained = false;
      const release = shared.release;
      if (release !== undefined) release(block.handle);
    }
  }
}
/** Typed `Atomics.notify(typedArray, index, count?)` after view/index
 * validation. Ordinary ArrayBuffers return 0; shared buffers wake up to
 * `count` FIFO waiters at `(block, byteOffset)`. */
export function nativeAtomicsNotify(
  bufferAddress: number,
  byteOffset: number,
  width: number,
  count: number,
): number {
  const elementWidth: 4 | 8 = width === 8 ? 8 : 4;
  // ToIntegerOrInfinity(count), clamped to [0, Infinity].
  let limit: number;
  if (count !== count || count <= 0) limit = 0;
  else if (count === Infinity || count > Number.MAX_SAFE_INTEGER)
    limit = Infinity;
  else limit = Math.trunc(count);
  const memory = nativeSharedMemoryHost(),
    page = identityPage(),
    scratch = new Uint32Array(2);
  const block = findSharedBlock(memory, page, bufferAddress, scratch);
  if (block === undefined) return 0;
  const waiters = attachIsolateWaitRegistry(memory, page, scratch, false);
  if (waiters === undefined) return 0;
  const notified = waiters.notify(
    block.handle,
    byteOffset,
    elementWidth,
    limit,
  );
  if (!notified.ok) throw "ATOMIC_NOTIFY_INVARIANT";
  return notified.value;
}
