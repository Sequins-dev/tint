import {
  nativeAllocatorIdleRequest,
  nativeAllocatorShutdownRequest,
  nativeArrayBorrowedByteLength,
  nativeArrayDataOffset,
  nativeArrayLengthOffset,
  nativeExhaustionHeapBytes,
  nativeGcEpochWord,
  nativeGenerationalCapacityLimit,
  nativeGenerationalOldCapacityOffset,
  nativeGenerationalOldTopOffset,
  nativeGenerationalStateWords,
  nativeGenerationalYoungBaseOffset,
  nativeHeaderFlagUnit,
  nativeIdentityExhaustionReasonOffset,
  nativeIdentityGcObserverActiveOffset,
  nativeIdentityGcRecordBytes,
  nativeIdentityGcRingOffset,
  nativeIdentityGcRingSlots,
  nativeIdentityGcWindowBytes,
  nativeIdentityGcWriteSeqOffset,
  nativeIdentitySoftOldLimitOffset,
  nativeIdentityWorkerRecordOffset,
  nativeNumberStringCacheWord,
  nativeStringSplitCacheWord,
  nativeWorkerFailureCodeOffset,
  nativeWorkerFailureOutOfMemory,
  nativeWorkerYoungBytesOffset,
} from "@tint/abi/host";
import {
  createExternalArrayHolds,
  createSharedBlockHolds,
  createSharedStringHolds,
  externalArrayInitialCollectBytes,
  externalArrayOffHeapBytes,
  initializeExternalMemory,
} from "./external-memory.ts";
import {
  adaptiveGrowthFactor,
  adaptiveMinGrowthFactor,
  computeDynamicInitialSoftOldLimit,
  computeDynamicSoftOldLimit,
  computeFixedSoftOldLimit,
  dynamicEffectiveMaxYoungCapacity,
  dynamicLargeObjectThreshold,
  dynamicMaxYoungCapacity,
  dynamicMinYoungCapacity,
  fixedInitialMajorBytes,
  nextDynamicNurseryAfterMajor,
  nextDynamicNurseryAfterMinor,
  shouldRunIdleReduction,
} from "./gc-policy.ts";
import {
  clearBytes,
  createCheneyCollector,
  createCompactor,
  noSharedStrings,
  recordObjectStarts,
} from "./tracing/cheney.ts";
import { createParallelEvacuator } from "./tracing/parallel.ts";
import { cgroupProcessorLimit } from "./processors.ts";
import {
  currentContextDomain,
  currentRootHead,
  configureGenerationalAllocation,
  engineRangeError,
  loadAcquireMemoryWord,
  mapMemory,
  memoryPageBytes,
  monotonicTime,
  processorCount,
  releaseMemory,
  storeReleaseMemoryWord,
  unmapMemory,
  writeMemoryWord,
} from "./intrinsics/memory.ts";
/** Stop-the-world nursery promotion into a packed old prefix; majors compact
 * the whole space in place (mark-compact). Collections run only when the
 * heap's single mutator requests one, and never while it executes (parallel
 * workers only inside the stop-the-world pause): C leaf FFI calls rely on
 * it (docs/memory-and-lifetimes.md). Collector workspaces
 * and remembered metadata are permanent; application stores use emitted barriers.
 * Weak cells: every collector path defers weak slots, runs the ephemeron
 * fixpoint and clears dead keys of the slots it copies or marks (serially or
 * on the pool); remembered old slots are scanned strongly in minors, their
 * keys being old. Ephemeron value stores use the ordinary barrier.
 * Requires compiler-verified immutable object/root descriptors and an emitted
 * managed mutator with no raw-memory writes or external header mutation. The
 * generational emitter gate enforces the mutator side of this contract. */
/** Thrown when the managed heap stays full after collection. A runtime
 * closure is a value no JavaScript program can produce (Script functions are
 * ordinary objects), so catch boundaries recognise this engine abort by kind
 * and a Script throwing any string or object is unaffected. Created when the
 * module initializes, so throwing it never allocates. */
const managedHeapExhausted: () => void = (): void => {};
function recordHeapExhaustion(reason: number): void {
  const domain = currentContextDomain();
  if (domain > 0) {
    storeReleaseMemoryWord(
      domain,
      nativeIdentityExhaustionReasonOffset + 8,
      nativeIdentityExhaustionReasonOffset,
      reason,
    );
    if (reason !== 0) {
      const workerRecord = loadAcquireMemoryWord(
        domain,
        nativeIdentityWorkerRecordOffset + 8,
        nativeIdentityWorkerRecordOffset,
      );
      if (workerRecord > 0)
        storeReleaseMemoryWord(
          workerRecord,
          nativeWorkerFailureCodeOffset + 8,
          nativeWorkerFailureCodeOffset,
          nativeWorkerFailureOutOfMemory,
        );
    }
  }
}
function throwHeapExhausted(): never {
  recordHeapExhaustion(nativeExhaustionHeapBytes);
  throw managedHeapExhausted;
}
/** Most collector threads, including the mutator's own (tuned on six
 * performance cores; 8 or 9 measured no faster on a 9-CPU Linux VM, see
 * docs/native-performance-analysis.md); fewer when the process may use fewer
 * CPUs. */
const maximumParallelWorkers = 6;
/** Source bytes below which a collection stays serial. */
const parallelMinimum = 4194304;
/** Collector threads for `processors` CPUs the process may run on and a
 * CPU bandwidth limit of `limit` CPUs (0: unknown or none for either). One
 * CPU keeps collections serial. */
export function collectorWorkerCount(
  processors: number,
  limit: number,
): number {
  let workers: number = maximumParallelWorkers;
  if (processors > 0 && processors < workers) workers = processors;
  if (limit > 0 && limit < workers) workers = limit;
  return workers;
}
const oldTopWord = nativeGenerationalOldTopOffset / 4;
const oldCapacityWord = nativeGenerationalOldCapacityOffset / 4;
const youngBaseWord = nativeGenerationalYoungBaseOffset / 4;

function readState64(state: Uint32Array, word: number): number {
  return (state[word] ?? 0) + (state[word + 1] ?? 0) * 4294967296;
}
function writeState64(state: Uint32Array, word: number, value: number): void {
  state[word] = value % 4294967296;
  state[word + 1] = Math.floor(value / 4294967296);
}

function createGenerationalRuntime(
  managedBase: number,
  managedLength: number,
  controlBase: number,
  controlLength: number,
  imageBase: number,
  imageLength: number,
  stackBase: number,
  stackLength: number,
  metadata: Uint32Array,
  offsets: Uint32Array,
  sizes: Uint32Array,
  starts: Float64Array,
  marks: Uint8Array,
  pending: Uint32Array,
  roots: Float64Array,
  fixedNursery: boolean,
): (bytes: number) => number | undefined {
  const capacity = Math.floor(managedLength / 1024) * 512,
    maxYoungCapacity = Math.min(
      // A larger nursery amortizes root/remembered-set scans and lets more
      // objects die young, but every byte of it is taken from the old prefix
      // (measured when majors were whole-space copies). With parallel collection, frozen v2
      // cycles: 64 MiB 226.7G, 128 MiB 225.8G, 256 MiB 219.7G, 512 MiB
      // 227.6G (peak RSS 4.25, 4.08, 3.87, 3.37 GB). With evacuated halves
      // released, frozen v3 at 512 MiB: +7.5% cycles for 3.08 -> 2.67 GB
      // peak RSS; 128 MiB is slower and larger. Small heaps keep a quarter
      // of a semispace.
      268435456,
      Math.max(512, Math.floor(capacity / 2048) * 512),
    ),
    oldCapacity = capacity - maxYoungCapacity,
    // One start bit per 8-byte allocation granule.
    units = capacity / 8,
    words = Math.ceil(units / 32),
    fixupCapacity = Math.floor(starts.length / 2);
  if (
    !Number.isSafeInteger(managedBase) ||
    managedBase <= 0 ||
    managedBase % 16 !== 0 ||
    !Number.isSafeInteger(managedBase + managedLength) ||
    capacity > nativeGenerationalCapacityLimit ||
    oldCapacity < 512 ||
    // Start bits, then the compactor's live bits and chunk offsets.
    metadata.length < 3 * words ||
    marks.length < Math.ceil(oldCapacity / 64) ||
    roots.length < 1 ||
    fixupCapacity < 1
  )
    throw "INVALID_GENERATIONAL_WORKSPACE";
  const bits = metadata.subarray(0, words),
    live = metadata.subarray(words, 2 * words),
    chunkOffsets = metadata.subarray(2 * words, 3 * words),
    youngBits = bits.subarray(oldCapacity / 256),
    // One dirty bit per granule, eight per 64-byte card byte.
    dirty = marks.subarray(0, Math.ceil(oldCapacity / 64));
  let effectiveMaxYoung = fixedNursery
      ? maxYoungCapacity
      : dynamicMaxYoungCapacity(maxYoungCapacity, 0),
    minYoungCapacity = fixedNursery
      ? maxYoungCapacity
      : dynamicMinYoungCapacity(capacity, effectiveMaxYoung),
    activeYoungCapacity = minYoungCapacity,
    publishedYoungLimit = activeYoungCapacity,
    // Requests of at least this size go directly to old space.
    largeObjectBytes = fixedNursery
      ? Math.max(128, Math.floor(maxYoungCapacity / 4))
      : dynamicLargeObjectThreshold(activeYoungCapacity);
  const initialMajorThreshold = fixedNursery
      ? Math.min(
          oldCapacity,
          Math.max(maxYoungCapacity * 2, fixedInitialMajorBytes),
        )
      : computeDynamicInitialSoftOldLimit(activeYoungCapacity, oldCapacity),
    // The allocation/barrier block, then the nursery's absolute address
    // (words 16/17), large-object threshold (word 18), and 64-bit old-space
    // top/capacity/young-base (words 22..27).
    allocation = new Uint32Array(nativeGenerationalStateWords);
  allocation[1] = activeYoungCapacity;
  writeState64(allocation, oldCapacityWord, oldCapacity);
  writeState64(allocation, youngBaseWord, oldCapacity);
  const nursery = managedBase + oldCapacity;
  allocation[16] = nursery % 4294967296;
  allocation[17] = Math.floor(nursery / 4294967296);
  allocation[18] = largeObjectBytes;
  let collecting = false;
  let majorThreshold = initialMajorThreshold;
  let softOldCeiling = oldCapacity;
  let lastSoftCeilingWord = 0;
  let lastMajorOldBytes = 0;
  let lastMajorSurvivors = 0;
  let oldHighWater = 0;
  let nurseryHighWater = 0;
  let workerYoungCapApplied = false;
  let workerYoungCapBytes = 0;
  let lastMinorEndMs = -1;
  let lastMajorEndMs = fixedNursery ? 0 : monotonicTime();
  let gcTimeSinceMajorMs = 0;
  let lastIdleOldTop = -1;
  let lastIdleGcEpoch = -1;
  let lastIdleMs = -1;
  let lastIdleReclaimedRatio = 1;
  /** The space's base: majors compact in place, so the second half of the
   * managed region (a former copy reserve) stays untouched. */
  function activeBase(): number {
    return managedBase;
  }
  initializeExternalMemory(
    managedBase,
    managedLength,
    controlBase,
    controlLength,
    imageBase,
    imageLength,
    stackBase,
    stackLength,
  );
  function oldStart(address: number): boolean {
    const offset = address - activeBase();
    if (
      offset < 0 ||
      offset % 8 !== 0 ||
      offset >= readState64(allocation, oldTopWord)
    )
      return false;
    const unit = offset / 8;
    return ((bits[unit >>> 5] ?? 0) & (1 << (unit & 31))) !== 0;
  }
  function remember(offset: number): void {
    const byte = Math.floor(offset / 64),
      bit = 1 << ((offset / 8) & 7),
      current = dirty[byte] ?? 0;
    if ((current & bit) !== 0) return;
    dirty[byte] = current | bit;
    const count = allocation[12] ?? 0;
    if (count >= roots.length) allocation[14] = 1;
    else {
      roots[count] = offset;
      allocation[12] = count + 1;
    }
  }
  function clearRemembered(): void {
    if ((allocation[14] ?? 0) !== 0) {
      const currentOldTop = readState64(allocation, oldTopWord);
      if (currentOldTop > oldHighWater) oldHighWater = currentOldTop;
      const dirtyEnd = Math.min(dirty.length, Math.ceil(oldHighWater / 64));
      if (dirtyEnd > 0) clearBytes(dirty, 0, dirtyEnd);
    } else
      for (let i = 0; i < (allocation[12] ?? 0); i++) {
        const offset = roots[i];
        if (offset !== undefined) dirty[Math.floor(offset / 64)] = 0;
      }
    allocation[12] = 0;
    allocation[14] = 0;
  }
  // Release granularity: the kernel's page size (4, 16 or 64 KiB).
  const releasePage = memoryPageBytes();
  if (
    !Number.isInteger(releasePage) ||
    releasePage < 4096 ||
    (releasePage & (releasePage - 1)) !== 0
  )
    throw "GENERATIONAL_PAGE_SIZE";
  /** Publish a new active nursery limit unless a debugger has armed allocation
   * sampling by lowering `allocation[1]` below `publishedYoungLimit`. */
  function setActiveYoungCapacity(next: number): void {
    if ((allocation[1] ?? 0) !== publishedYoungLimit) return;
    if (next === activeYoungCapacity) return;
    activeYoungCapacity = next;
    publishedYoungLimit = next;
    allocation[1] = next;
    if (!fixedNursery) {
      largeObjectBytes = dynamicLargeObjectThreshold(next);
      allocation[18] = largeObjectBytes;
    }
  }
  /** Return touched nursery pages beyond `activeYoungCapacity` to the OS. */
  function releaseExcessNursery(): void {
    if (nurseryHighWater <= activeYoungCapacity) return;
    const releaseStart =
        Math.ceil((nursery + activeYoungCapacity) / releasePage) * releasePage,
      releaseEnd =
        Math.floor((nursery + nurseryHighWater) / releasePage) * releasePage;
    if (releaseEnd > releaseStart) {
      if (releaseMemory(releaseStart, releaseEnd - releaseStart) !== 0)
        throw "GENERATIONAL_RELEASE";
      const remaining = releaseStart - nursery;
      if (remaining < nurseryHighWater) nurseryHighWater = remaining;
    }
  }
  /** Adopt an explicit Worker `maxYoungGenerationSizeMb` cap once published on
   * the isolate's identity page. */
  function applyWorkerYoungCap(): void {
    if (fixedNursery || workerYoungCapApplied) return;
    const domain = currentContextDomain();
    if (domain <= 0) return;
    const workerRecord = loadAcquireMemoryWord(
      domain,
      nativeIdentityWorkerRecordOffset + 8,
      nativeIdentityWorkerRecordOffset,
    );
    if (workerRecord <= 0) return;
    workerYoungCapApplied = true;
    const cap = loadAcquireMemoryWord(
      workerRecord,
      nativeWorkerYoungBytesOffset + 8,
      nativeWorkerYoungBytesOffset,
    );
    if (cap > 0) {
      workerYoungCapBytes = cap;
      effectiveMaxYoung = dynamicEffectiveMaxYoungCapacity(
        maxYoungCapacity,
        cap,
        readState64(allocation, oldTopWord),
        oldCapacity,
        lastMajorOldBytes,
      );
      if (minYoungCapacity > effectiveMaxYoung)
        minYoungCapacity = effectiveMaxYoung;
    }
  }
  /** Adopt an explicit soft old-space ceiling written to the isolate's
   * identity page via `setManagedSoftLimit(bytes)` (0 restores `oldCapacity`). */
  function syncSoftOldCeiling(): void {
    const domain = currentContextDomain();
    if (domain <= 0) return;
    const raw = loadAcquireMemoryWord(
      domain,
      nativeIdentitySoftOldLimitOffset + 8,
      nativeIdentitySoftOldLimitOffset,
    );
    if (raw === lastSoftCeilingWord) return;
    lastSoftCeilingWord = raw;
    softOldCeiling = raw > 0 ? Math.min(oldCapacity, raw) : oldCapacity;
    if (softOldCeiling < majorThreshold) {
      majorThreshold = fixedNursery
        ? computeFixedSoftOldLimit(
            lastMajorSurvivors,
            maxYoungCapacity,
            oldCapacity,
            initialMajorThreshold,
            softOldCeiling,
          )
        : computeDynamicSoftOldLimit(
            lastMajorSurvivors,
            activeYoungCapacity,
            oldCapacity,
            adaptiveMinGrowthFactor,
            softOldCeiling,
          );
    }
  }
  // Holds on the process's shared string bodies, in workspaces this runtime
  // does not otherwise use: the collecting runtime's `sizes` (the mutator's
  // table) and `offsets`, and `marks` past the dirty cards.
  const holds = createSharedStringHolds(
    sizes,
    offsets,
    marks.subarray(dirty.length),
    releasePage,
  );
  const sharedStrings = holds !== undefined ? holds.space : noSharedStrings();
  const blockHolds = createSharedBlockHolds();
  const externalArrays = createExternalArrayHolds(releasePage);
  const heap = createCheneyCollector(
    managedBase,
    managedLength,
    sharedStrings,
    blockHolds.space,
    externalArrays.space,
  );
  // Pool evacuation for collections large enough to repay waking workers;
  // smaller ones, and any the pool cannot fit with LAB waste, stay serial.
  // Workspaces and threads are created lazily on the first parallel collection
  // so short-lived Workers pay no mmap/munmap or thread-join cost.
  const processors = processorCount();
  const parallel = createParallelEvacuator(
    managedBase,
    managedLength,
    collectorWorkerCount(
      processors,
      processors === 1 ? 0 : cgroupProcessorLimit(),
    ),
    bits,
    roots,
    dirty,
    sharedStrings,
    blockHolds.space,
    externalArrays.space,
  );
  // Majors mark and forward on the same pool (inside the pause) when the
  // space is large enough to repay waking it.
  const compactor = createCompactor(
    managedBase,
    managedLength,
    parallel,
    parallelMinimum,
    sharedStrings,
    blockHolds.space,
    externalArrays.space,
  );
  // Survivors of a major collection that no longer fit the old prefix would
  // overlap the nursery: the heap is then exhausted for good, and the young
  // window is published full so inline allocation reaches the abort too.
  let exhausted = false;
  let exhaustionRecorded = false;
  function failExhausted(): never {
    exhaustionRecorded = true;
    throwHeapExhausted();
  }
  // A value created once at setup: a collection must not allocate.
  const rememberedObjects = (scan: (address: number) => void): void => {
    if ((allocation[14] ?? 0) !== 0) {
      const end = Math.ceil(readState64(allocation, oldTopWord) / 64);
      for (let byte = 0; byte < end; byte++) {
        const flags = dirty[byte] ?? 0;
        if (flags !== 0)
          for (let bit = 0; bit < 8; bit++)
            if ((flags & (1 << bit)) !== 0) {
              const address = activeBase() + byte * 64 + bit * 8;
              if (oldStart(address)) scan(address);
            }
      }
    } else
      for (let i = 0; i < (allocation[12] ?? 0); i++) {
        const offset = roots[i];
        if (offset === undefined) throw "GENERATIONAL_REMEMBERED";
        const address = activeBase() + offset;
        if (!oldStart(address)) throw "GENERATIONAL_REMEMBERED";
        scan(address);
      }
  };
  if (
    configureGenerationalAllocation(allocation, youngBits, dirty, roots) !== 0
  )
    throw "INVALID_GENERATIONAL_STATE";
  /** A minor collection: the nursery is evacuated into the old prefix, which
   * has room for all of it; remembered old objects are the only old-to-young
   * edges. */
  function evacuateNursery(youngTop: number, oldTop: number): void {
    const base = activeBase();
    const rememberedOverflow = (allocation[14] ?? 0) !== 0;
    const rememberedCount = allocation[12] ?? 0;
    const top =
      parallel !== undefined &&
      (youngTop >= parallelMinimum ||
        rememberedOverflow ||
        rememberedCount >= 256)
        ? parallel.collect(
            base + oldCapacity,
            youngTop,
            base,
            oldTop,
            oldCapacity,
            youngTop,
            currentRootHead(),
            base,
            true,
            rememberedOverflow ? -1 : rememberedCount,
            oldTop,
          )
        : -1;
    const bytes =
      top >= 0
        ? top - oldTop
        : heap.collect(
            base + oldCapacity,
            youngTop,
            base,
            oldTop,
            oldCapacity,
            currentRootHead(),
            bits,
            base,
            rememberedObjects,
          );
    writeState64(allocation, oldTopWord, oldTop + bytes);
    allocation[0] = 0;
    clearRemembered();
  }
  function isGcObserverActive(): boolean {
    const domain = currentContextDomain();
    if (domain <= 0) return false;
    return (
      loadAcquireMemoryWord(
        domain,
        nativeIdentityGcWindowBytes,
        nativeIdentityGcObserverActiveOffset,
      ) > 0
    );
  }
  function recordGcCycle(
    startMs: number,
    endMs: number,
    kind: number,
    flags: number,
  ): void {
    const domain = currentContextDomain();
    if (domain <= 0) return;
    const seq = loadAcquireMemoryWord(
      domain,
      nativeIdentityGcWindowBytes,
      nativeIdentityGcWriteSeqOffset,
    );
    if (seq < 0) return;
    const slotOffset =
      nativeIdentityGcRingOffset +
      (seq % nativeIdentityGcRingSlots) * nativeIdentityGcRecordBytes;
    const startUs = Math.max(0, Math.round(startMs * 1000));
    const durationUs = Math.max(
      0,
      Math.round(Math.max(0, endMs - startMs) * 1000),
    );
    writeMemoryWord(domain, nativeIdentityGcWindowBytes, slotOffset, startUs);
    writeMemoryWord(
      domain,
      nativeIdentityGcWindowBytes,
      slotOffset + 8,
      durationUs,
    );
    writeMemoryWord(domain, nativeIdentityGcWindowBytes, slotOffset + 16, kind);
    writeMemoryWord(
      domain,
      nativeIdentityGcWindowBytes,
      slotOffset + 24,
      flags,
    );
    storeReleaseMemoryWord(
      domain,
      nativeIdentityGcWindowBytes,
      nativeIdentityGcWriteSeqOffset,
      seq + 1,
    );
  }
  function collect(forceMajor: boolean, gcFlags: number = 0): boolean {
    if (exhausted) return false;
    applyWorkerYoungCap();
    syncSoftOldCeiling();
    const gcObserved = isGcObserverActive();
    const startMs = !fixedNursery || gcObserved ? monotonicTime() : 0;
    // The number-string and string-split caches are never traced: drop them.
    writeState64(allocation, nativeNumberStringCacheWord, 0);
    writeState64(allocation, nativeStringSplitCacheWord, 0);
    allocation[nativeGcEpochWord] =
      ((allocation[nativeGcEpochWord] ?? 0) + 1) >>> 0;
    const youngTop = allocation[0] ?? 0,
      oldTop = readState64(allocation, oldTopWord);
    if (oldTop > oldHighWater) oldHighWater = oldTop;
    if (youngTop > nurseryHighWater) nurseryHighWater = youngTop;
    collecting = true;
    holds?.begin();
    blockHolds.begin();
    externalArrays.begin();
    if (youngTop > 0 && youngTop <= oldCapacity - oldTop) {
      evacuateNursery(youngTop, oldTop);
      const promotedTop = readState64(allocation, oldTopWord);
      if (promotedTop > oldHighWater) oldHighWater = promotedTop;
      if (fixedNursery) {
        if (
          !forceMajor &&
          promotedTop + externalArrays.oldBytes() < majorThreshold
        ) {
          holds?.finish(true);
          blockHolds.finish(true);
          externalArrays.finish(true);
          collecting = false;
          if (gcObserved) recordGcCycle(startMs, monotonicTime(), 1, gcFlags);
          return true;
        }
      } else {
        const promoted = promotedTop - oldTop,
          minorEndMs = monotonicTime(),
          minorDurationMs = Math.max(0, minorEndMs - startMs),
          mutatorIntervalMs =
            lastMinorEndMs >= 0 ? Math.max(0, startMs - lastMinorEndMs) : -1;
        gcTimeSinceMajorMs += minorDurationMs;
        lastMinorEndMs = minorEndMs;
        effectiveMaxYoung = dynamicEffectiveMaxYoungCapacity(
          maxYoungCapacity,
          workerYoungCapBytes,
          promotedTop,
          oldCapacity,
          lastMajorOldBytes,
        );
        const nextActive = Math.min(
          effectiveMaxYoung,
          nextDynamicNurseryAfterMinor(
            activeYoungCapacity,
            minYoungCapacity,
            effectiveMaxYoung,
            youngTop,
            promoted,
            mutatorIntervalMs,
            minorDurationMs,
          ),
        );
        if (
          !forceMajor &&
          promotedTop + externalArrays.oldBytes() < majorThreshold
        ) {
          setActiveYoungCapacity(nextActive);
          releaseExcessNursery();
          holds?.finish(true);
          blockHolds.finish(true);
          externalArrays.finish(true);
          collecting = false;
          if (gcObserved) recordGcCycle(startMs, minorEndMs, 1, gcFlags);
          return true;
        }
        // Apply any worker cap before the major computes its post-major floor.
        if (activeYoungCapacity > effectiveMaxYoung)
          setActiveYoungCapacity(effectiveMaxYoung);
      }
      // A major collection then compacts only the packed old prefix, not
      // the whole capacity up to the nursery's top.
    }
    // The whole occupied space compacts in place: live old and young
    // objects slide down into a packed old prefix (survivors that no longer
    // fit exhaust the heap for good), so no second space is touched and peak
    // residency is the space's fill plus metadata.
    const base = activeBase(),
      young = allocation[0] ?? 0,
      beforeMajorOldTop = readState64(allocation, oldTopWord),
      used = young > 0 ? oldCapacity + young : beforeMajorOldTop;
    // The nursery keeps no start bits (it is bump-allocated without gaps); a
    // compaction that covers it, because its survivors could not fit the old
    // prefix, records them by walking it. Compaction clears every start bit
    // it passes, so the nursery's are zero again afterwards.
    if (young > 0)
      recordObjectStarts(
        bits,
        base,
        base + oldCapacity,
        base + oldCapacity + young,
      );
    const bytes = compactor.collect(
      base,
      used,
      currentRootHead(),
      bits,
      live,
      chunkOffsets,
      pending,
    );
    writeState64(allocation, oldTopWord, bytes);
    if (bytes > oldCapacity) exhausted = true;
    // Nothing above the packed prefix is live: return only the ranges that
    // actually held pages (dead old tail and touched nursery high water) so
    // large virtual reservations never madvise/remap across untouched gaps.
    const oldStartRelease =
        Math.ceil((base + bytes) / releasePage) * releasePage,
      touchedNursery = nurseryHighWater;
    if (touchedNursery > 0 && oldHighWater + releasePage >= oldCapacity) {
      const end =
        Math.floor((base + oldCapacity + touchedNursery) / releasePage) *
        releasePage;
      if (
        end > oldStartRelease &&
        releaseMemory(oldStartRelease, end - oldStartRelease) !== 0
      )
        throw "GENERATIONAL_RELEASE";
    } else {
      const oldEndRelease =
        Math.floor((base + oldHighWater) / releasePage) * releasePage;
      if (
        oldEndRelease > oldStartRelease &&
        releaseMemory(oldStartRelease, oldEndRelease - oldStartRelease) !== 0
      )
        throw "GENERATIONAL_RELEASE";
      if (touchedNursery > 0) {
        const nurseryStart = Math.max(
            oldStartRelease,
            Math.ceil((base + oldCapacity) / releasePage) * releasePage,
          ),
          nurseryEnd =
            Math.floor((base + oldCapacity + touchedNursery) / releasePage) *
            releasePage;
        if (
          nurseryEnd > nurseryStart &&
          releaseMemory(nurseryStart, nurseryEnd - nurseryStart) !== 0
        )
          throw "GENERATIONAL_RELEASE";
      }
    }
    oldHighWater = bytes;
    nurseryHighWater = 0;
    // Compaction marked every live arena reference: finish holds before
    // computing the next major threshold so surviving external bytes count
    // toward live working set instead of shrinking headroom.
    holds?.finish(false);
    blockHolds.finish(false);
    externalArrays.finish(false);
    const externalLiveBytes = externalArrays.liveBytes();
    const totalLiveBytes = bytes + externalLiveBytes;
    lastMajorOldBytes = bytes;
    lastMajorSurvivors = totalLiveBytes;
    let majorEndTime = 0;
    if (fixedNursery) {
      majorThreshold = computeFixedSoftOldLimit(
        totalLiveBytes,
        maxYoungCapacity,
        oldCapacity,
        initialMajorThreshold,
        softOldCeiling,
      );
      if (gcObserved) majorEndTime = monotonicTime();
    } else {
      const majorEndMs = monotonicTime(),
        totalGcMs = gcTimeSinceMajorMs + Math.max(0, majorEndMs - startMs),
        majorIntervalMs = majorEndMs - lastMajorEndMs,
        majorGcFraction =
          majorIntervalMs > 0
            ? Math.max(0, Math.min(1, totalGcMs / majorIntervalMs))
            : 0,
        factor = adaptiveGrowthFactor(
          totalGcMs,
          majorIntervalMs,
          beforeMajorOldTop + young,
          bytes,
        );
      majorEndTime = majorEndMs;
      lastMajorEndMs = majorEndMs;
      gcTimeSinceMajorMs = 0;
      effectiveMaxYoung = dynamicEffectiveMaxYoungCapacity(
        maxYoungCapacity,
        workerYoungCapBytes,
        bytes,
        oldCapacity,
        lastMajorOldBytes,
      );
      const nextActive = Math.min(
        effectiveMaxYoung,
        nextDynamicNurseryAfterMajor(
          activeYoungCapacity,
          minYoungCapacity,
          beforeMajorOldTop + young,
          bytes,
          majorGcFraction,
        ),
      );
      setActiveYoungCapacity(nextActive);
      majorThreshold = computeDynamicSoftOldLimit(
        totalLiveBytes,
        activeYoungCapacity,
        oldCapacity,
        factor,
        softOldCeiling,
        externalLiveBytes,
      );
    }
    allocation[0] = exhausted
      ? Math.max(activeYoungCapacity, allocation[1] ?? 0)
      : 0;
    clearRemembered();
    collecting = false;
    if (gcObserved) recordGcCycle(startMs, majorEndTime, 4, gcFlags);
    return !exhausted;
  }
  function allocateLarge(size: number): number {
    syncSoftOldCeiling();
    const currentOldTop = readState64(allocation, oldTopWord);
    if (
      (size > oldCapacity - currentOldTop ||
        (currentOldTop > 0 && currentOldTop + size >= majorThreshold)) &&
      !collect(true)
    )
      failExhausted();
    const top = readState64(allocation, oldTopWord);
    if (size > oldCapacity - top) failExhausted();
    const unit = top / 8,
      word = unit >>> 5;
    bits[word] = (bits[word] ?? 0) | (1 << (unit & 31));
    const nextOldTop = top + size;
    writeState64(allocation, oldTopWord, nextOldTop);
    if (nextOldTop > oldHighWater) oldHighWater = nextOldTop;
    if (nextOldTop >= majorThreshold)
      majorThreshold = fixedNursery
        ? computeFixedSoftOldLimit(
            nextOldTop,
            maxYoungCapacity,
            oldCapacity,
            initialMajorThreshold,
            softOldCeiling,
          )
        : computeDynamicSoftOldLimit(
            nextOldTop,
            activeYoungCapacity,
            oldCapacity,
            adaptiveMinGrowthFactor,
            softOldCeiling,
          );
    // Constructor stores need no separate barrier: every directly old allocation
    // is remembered before initialization, which has no intervening safepoint.
    remember(top);
    if (exhaustionRecorded) {
      exhaustionRecorded = false;
      recordHeapExhaustion(0);
    }
    return top;
  }
  function allocateOffHeapArray(dataBytes: number): number {
    syncSoftOldCeiling();
    const mappedBytes = Math.ceil(dataBytes / releasePage) * releasePage;
    if (!Number.isSafeInteger(mappedBytes) || mappedBytes <= 0)
      throw engineRangeError();
    const youngExternalLimit = fixedNursery
      ? activeYoungCapacity
      : Math.max(externalArrayInitialCollectBytes, activeYoungCapacity);
    if (
      externalArrays.youngBytes() > 0 &&
      (externalArrays.youngBytes() + mappedBytes >= youngExternalLimit ||
        externalArrays.liveCount() >= externalArrays.sweepAt())
    ) {
      if (!collect(false)) failExhausted();
    }
    const majorExternalLimit = fixedNursery
      ? Math.max(majorThreshold, externalArrays.collectAt())
      : externalArrays.collectAt();
    if (
      externalArrays.oldBytes() > 0 &&
      (externalArrays.oldBytes() + mappedBytes >= majorExternalLimit ||
        readState64(allocation, oldTopWord) +
          externalArrays.oldBytes() +
          mappedBytes >=
          majorThreshold)
    ) {
      if (!collect(true)) failExhausted();
    }
    let address = mapMemory(mappedBytes);
    if (address <= 0) {
      if (!collect(true)) failExhausted();
      address = mapMemory(mappedBytes);
      if (address <= 0) throw engineRangeError();
    }
    const size = nativeArrayBorrowedByteLength;
    if (size > activeYoungCapacity - (allocation[0] ?? 0) && !collect(false)) {
      unmapMemory(address, mappedBytes);
      failExhausted();
    }
    const top = allocation[0] ?? 0;
    if (size > activeYoungCapacity - top) {
      unmapMemory(address, mappedBytes);
      failExhausted();
    }
    const nextYoungTop = top + size;
    allocation[0] = nextYoungTop;
    if (nextYoungTop > nurseryHighWater) nurseryHighWater = nextYoungTop;
    const offset = oldCapacity + top;
    writeMemoryWord(
      managedBase,
      managedLength,
      offset,
      2 + nativeHeaderFlagUnit,
    );
    writeMemoryWord(
      managedBase,
      managedLength,
      offset + nativeArrayLengthOffset,
      0,
    );
    writeMemoryWord(
      managedBase,
      managedLength,
      offset + nativeArrayDataOffset,
      0,
    );
    if (!externalArrays.register(address, mappedBytes)) {
      unmapMemory(address, mappedBytes);
      throw engineRangeError();
    }
    writeMemoryWord(
      managedBase,
      managedLength,
      offset + nativeArrayDataOffset,
      address,
    );
    if (exhaustionRecorded) {
      exhaustionRecorded = false;
      recordHeapExhaustion(0);
    }
    return offset;
  }
  // Exhaustion throws, so compiled callers unwind through their exceptional
  // edges (an embedded compilation fails instead of trapping). Reentrant or
  // malformed requests remain invariant failures (undefined traps).
  // Request size 0 is reserved for a forced full collection (the Test262
  // host's $262.gc); nativeAllocatorIdleRequest (-2) is an advisory idle
  // memory reduction; both return +0 and allocate nothing. Negative requests
  // <= -externalArrayOffHeapBytes allocate a 24-byte borrowed wrapper backed
  // by an off-heap anonymous mapping.
  return (bytes) => {
    if (bytes === nativeAllocatorShutdownRequest && !collecting) {
      holds?.shutdown();
      blockHolds.shutdown();
      externalArrays.shutdown();
      if (parallel !== undefined) parallel.dispose();
      return 0;
    }
    if (bytes === nativeAllocatorIdleRequest && !collecting) {
      if (exhausted || fixedNursery) return 0;
      applyWorkerYoungCap();
      const youngTop = allocation[0] ?? 0;
      if (youngTop > nurseryHighWater) nurseryHighWater = youngTop;
      const oldTop = readState64(allocation, oldTopWord),
        nowMs = monotonicTime(),
        msSinceLastIdle = lastIdleMs >= 0 ? nowMs - lastIdleMs : -1,
        currentEpoch = allocation[nativeGcEpochWord] ?? 0;
      if (
        !shouldRunIdleReduction(
          oldTop,
          youngTop,
          nurseryHighWater,
          activeYoungCapacity,
          minYoungCapacity,
          lastIdleOldTop,
          lastIdleGcEpoch,
          currentEpoch,
          msSinceLastIdle,
          lastIdleReclaimedRatio,
        )
      )
        return 0;
      if (!collect(true, 64)) failExhausted();
      if (exhaustionRecorded) {
        exhaustionRecorded = false;
        recordHeapExhaustion(0);
      }
      setActiveYoungCapacity(Math.min(minYoungCapacity, effectiveMaxYoung));
      const afterOldTop = readState64(allocation, oldTopWord);
      lastIdleOldTop = afterOldTop;
      lastIdleGcEpoch = allocation[nativeGcEpochWord] ?? 0;
      lastIdleMs = monotonicTime();
      lastIdleReclaimedRatio =
        oldTop > 0 ? Math.max(0, oldTop - afterOldTop) / oldTop : 1;
      return 0;
    }
    if (bytes === 0 && !collecting) {
      if (!collect(true, 4)) failExhausted();
      if (exhaustionRecorded) {
        exhaustionRecorded = false;
        recordHeapExhaustion(0);
      }
      return 0;
    }
    if (
      bytes <= -externalArrayOffHeapBytes &&
      !collecting &&
      Number.isInteger(bytes) &&
      -bytes <= 4294967295
    )
      return allocateOffHeapArray(-bytes);
    if (collecting || !Number.isInteger(bytes) || bytes <= 0) return undefined;
    // No collection can make room for this request (an impossible string
    // length lands here too): a catchable RangeError, not an engine abort.
    // Every heap is below 2^31 bytes; requests of 2^31 or more are rejected
    // outright, which keeps tops and sizes within the 32 bits the inline
    // fast path's limit check adds without wrapping.
    if (bytes >= 2147483648 || bytes > oldCapacity) throw engineRangeError();
    const size = Math.ceil(bytes / 8) * 8;
    if (size >= largeObjectBytes) return allocateLarge(size);
    if (size > activeYoungCapacity - (allocation[0] ?? 0) && !collect(false))
      failExhausted();
    // If a worker young-cap shrink lowered activeYoungCapacity during collect,
    // promote requests that now exceed the active large-object threshold directly.
    if (size >= largeObjectBytes) return allocateLarge(size);
    const top = allocation[0] ?? 0;
    if (size > activeYoungCapacity - top) failExhausted();
    // Nursery objects keep no start bits (see recordObjectStarts).
    const nextYoungTop = top + size;
    allocation[0] = nextYoungTop;
    if (nextYoungTop > nurseryHighWater) nurseryHighWater = nextYoungTop;
    if (exhaustionRecorded) {
      exhaustionRecorded = false;
      recordHeapExhaustion(0);
    }
    return oldCapacity + top;
  };
}

export function initializeGenerationalRuntime(
  managedBase: number,
  managedLength: number,
  controlBase: number,
  controlLength: number,
  imageBase: number,
  imageLength: number,
  stackBase: number,
  stackLength: number,
  metadata: Uint32Array,
  offsets: Uint32Array,
  sizes: Uint32Array,
  starts: Float64Array,
  marks: Uint8Array,
  pending: Uint32Array,
  roots: Float64Array,
): (bytes: number) => number | undefined {
  return createGenerationalRuntime(
    managedBase,
    managedLength,
    controlBase,
    controlLength,
    imageBase,
    imageLength,
    stackBase,
    stackLength,
    metadata,
    offsets,
    sizes,
    starts,
    marks,
    pending,
    roots,
    false,
  );
}

/** Fixed-nursery generational runtime entry for throughput-oriented workloads
 * (such as the self-hosted compiler) that pin the full 256 MiB active nursery
 * and 512 MiB initial major threshold. */
export function initializeFixedGenerationalRuntime(
  managedBase: number,
  managedLength: number,
  controlBase: number,
  controlLength: number,
  imageBase: number,
  imageLength: number,
  stackBase: number,
  stackLength: number,
  metadata: Uint32Array,
  offsets: Uint32Array,
  sizes: Uint32Array,
  starts: Float64Array,
  marks: Uint8Array,
  pending: Uint32Array,
  roots: Float64Array,
): (bytes: number) => number | undefined {
  return createGenerationalRuntime(
    managedBase,
    managedLength,
    controlBase,
    controlLength,
    imageBase,
    imageLength,
    stackBase,
    stackLength,
    metadata,
    offsets,
    sizes,
    starts,
    marks,
    pending,
    roots,
    true,
  );
}
