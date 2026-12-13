/** Pure, allocation-free sizing and trigger heuristics for the generational
 * collector (dynamic nursery growth/shrink, adaptive old-space major threshold,
 * and idle memory reduction). Kept separate from host intrinsics so unit tests
 * exercise every transition directly while native builds compile it unchanged. */

/** Default starting active nursery for dynamic application heaps (4 MiB). */
export const dynamicDefaultMinYoungBytes = 4194304;
/** Default ceiling on active nursery growth for small/low-old-space dynamic
 * application heaps (16 MiB, matching V8's default 64-bit semi-space cap). */
export const dynamicDefaultMaxYoungBytes = 16777216;
/** Upper ceiling on active nursery growth for dynamic heaps with a large live
 * old space (128 MiB), amortizing object-granularity remembered-set scans and
 * single-generation promotions without inflating small-app footprints. */
export const dynamicLargeHeapMaxYoungBytes = 134217728;
/** Maximum large-object threshold for small nurseries (<= 16 MiB) under
 * dynamic sizing (512 KiB) so large arrays go straight to old space instead of
 * copying through a small nursery. */
export const dynamicMaxLargeObjectBytes = 524288;
/** Maximum large-object threshold once a dynamic nursery has scaled above
 * 16 MiB for a large live heap (4 MiB), keeping medium growing arrays out of
 * old-space remembered-set scans. */
export const dynamicLargeHeapMaxLargeObjectBytes = 4194304;
/** Minimum soft old-space major threshold after a major collection measures
 * the live set under dynamic policy (32 MiB). */
export const dynamicMinOldBytes = 33554432;
/** Initial soft old-space major threshold before the first major under dynamic
 * policy (128 MiB), avoiding premature ramp-up majors while an app constructs
 * its initial working set while still bounding footprint well below fixed heaps. */
export const dynamicInitialOldBytes = 134217728;
/** Compiler-oriented initial major threshold under fixed nursery policy (512 MiB). */
export const fixedInitialMajorBytes = 536870912;

/** Minor interval below which rapid allocation justifies doubling the nursery
 * (up to effectiveMaxYoung) to amortize minor scans and avoid premature
 * promotion of medium-sized temporary object graphs. */
export const nurseryGrowIntervalMs = 100;
/** Minor GC time fraction above which the nursery grows even if mutator time
 * between minors exceeded `nurseryGrowIntervalMs`, preventing a small nursery
 * from getting trapped in remembered-set scan thrashing. */
export const nurseryGrowGcFraction = 0.08;
/** Minor survival ratio above which a nursery already at/above 8 MiB avoids
 * growing further on purely long-lived data. */
export const nurseryGrowSurvivalMax = 0.85;
/** Nursery fill fraction required before considering a minor-driven growth. */
export const nurseryGrowFillMin = 0.75;
/** Minor survival ratio above which slow churn shrinks the nursery. */
export const nurseryShrinkSurvivalMin = 0.75;
/** Minor interval at or above which low churn shrinks the nursery and releases pages. */
export const nurseryShrinkIntervalMs = 500;
/** Major reclaim fraction below which the nursery shrinks after a quiet major. */
export const majorShrinkReclaimMax = 0.25;
/** Major-cycle GC time fraction above which a low-reclaim major does not shrink
 * the nursery (active working-set growth under GC pressure). */
export const majorShrinkMaxGcFraction = 0.05;

/** Adaptive old-space growth factor bounds (V8 MemoryController style). */
export const adaptiveMinGrowthFactor = 1.5;
export const adaptiveMaxGrowthFactor = 4.0;
export const adaptiveLowGcFraction = 0.02;
export const adaptiveHighGcFraction = 0.12;

/** Cooldown between idle reductions when the previous idle major found little garbage. */
export const idleBackoffMs = 2000;
/** Minimum cooldown between consecutive productive idle reductions. */
export const idleProductiveCooldownMs = 100;

export function alignDown512(bytes: number): number {
  return Math.floor(bytes / 512) * 512;
}

/** Maximum active nursery allowed under dynamic policy. A positive
 * `workerCapBytes` overrides the default 16 MiB cap (still bounded by the
 * workspace's `maxYoungCapacity`). */
export function dynamicMaxYoungCapacity(
  maxYoungCapacity: number,
  workerCapBytes: number,
): number {
  const cap =
    workerCapBytes > 0
      ? Math.max(512, alignDown512(workerCapBytes))
      : dynamicDefaultMaxYoungBytes;
  return Math.max(512, Math.min(maxYoungCapacity, cap));
}

/** Maximum active nursery that fits comfortably in the free old space left
 * after a major collection (`oldCapacity - liveOldBytes`), reserving ~1/3 of
 * remaining old-space headroom for minor promotions and parallel LAB slack so
 * the collector never falls into major-on-every-nursery-fill thrashing when
 * live occupancy sits close to `oldCapacity`. */
export function dynamicOldHeadroomYoungCap(
  oldCapacity: number,
  liveOldBytes: number,
): number {
  if (liveOldBytes <= 0 || oldCapacity <= 512) return oldCapacity;
  const freeOld = Math.max(0, oldCapacity - liveOldBytes);
  if (freeOld <= 512) return 512;
  return Math.max(512, alignDown512(Math.floor((freeOld * 2) / 3)));
}

/** Maximum active nursery allowed under dynamic policy for the current old
 * space size `oldTop`. An explicit positive `workerCapBytes` always takes
 * precedence over the default 16 MiB..128 MiB scaling; when a prior major has
 * measured the live old-space set (`lastMajorLiveOldBytes > 0`) inside
 * `oldCapacity`, the ceiling is also bounded by `dynamicOldHeadroomYoungCap` so
 * minor collections can continue to evacuate into free old space instead of
 * forcing a full major compaction on every nursery fill. */
export function dynamicEffectiveMaxYoungCapacity(
  maxYoungCapacity: number,
  workerCapBytes: number,
  oldTop: number,
  oldCapacity: number = 0,
  lastMajorLiveOldBytes: number = 0,
): number {
  let limit: number;
  if (workerCapBytes > 0) {
    limit = dynamicMaxYoungCapacity(maxYoungCapacity, workerCapBytes);
  } else {
    const scaled = oldTop > 0 ? alignDown512(oldTop / 2) : 0;
    const cap = Math.min(
      dynamicLargeHeapMaxYoungBytes,
      Math.max(dynamicDefaultMaxYoungBytes, scaled),
    );
    limit = Math.max(512, Math.min(maxYoungCapacity, cap));
  }
  if (oldCapacity > 0 && lastMajorLiveOldBytes > 0) {
    limit = Math.min(
      limit,
      dynamicOldHeadroomYoungCap(oldCapacity, lastMajorLiveOldBytes),
    );
  }
  return Math.max(512, limit);
}

/** Starting active nursery under dynamic policy: min(4 MiB, capacity / 32),
 * clamped to [512, effectiveMaxYoung] and 512-byte aligned. */
export function dynamicMinYoungCapacity(
  capacity: number,
  effectiveMaxYoung: number,
): number {
  const fraction = alignDown512(capacity / 32);
  const desired = Math.max(
    512,
    Math.min(dynamicDefaultMinYoungBytes, fraction),
  );
  return Math.max(512, Math.min(effectiveMaxYoung, desired));
}

/** Large-object threshold for a given active nursery under dynamic policy.
 * Always satisfies `128 <= result <= activeYoungCapacity / 4`, guaranteeing
 * every non-large request fits into an empty nursery after collection. */
export function dynamicLargeObjectThreshold(
  activeYoungCapacity: number,
): number {
  if (activeYoungCapacity <= dynamicDefaultMaxYoungBytes) {
    const quarter = Math.max(128, Math.floor(activeYoungCapacity / 4));
    return Math.min(dynamicMaxLargeObjectBytes, quarter);
  }
  const sixteenth = Math.max(
    dynamicMaxLargeObjectBytes,
    Math.floor(activeYoungCapacity / 16),
  );
  return Math.min(dynamicLargeHeapMaxLargeObjectBytes, sixteenth);
}

/** Next active nursery limit after a minor collection under dynamic policy.
 * `intervalMs` is mutator wall time since the previous minor ended (or -1 on
 * the first minor), and `minorDurationMs` is this minor pause's duration. */
export function nextDynamicNurseryAfterMinor(
  activeYoungCapacity: number,
  minYoungCapacity: number,
  effectiveMaxYoung: number,
  youngTop: number,
  promoted: number,
  intervalMs: number,
  minorDurationMs: number = 0,
): number {
  const survival = youngTop > 0 ? promoted / youngTop : 0;
  const totalWindowMs =
    intervalMs >= 0 ? intervalMs + Math.max(0, minorDurationMs) : 0;
  const highGcOverhead =
    intervalMs >= 0 &&
    minorDurationMs > 0 &&
    totalWindowMs > 0 &&
    minorDurationMs / totalWindowMs >= nurseryGrowGcFraction;
  if (
    activeYoungCapacity < effectiveMaxYoung &&
    youngTop >= activeYoungCapacity * nurseryGrowFillMin &&
    (highGcOverhead ||
      (intervalMs >= 0 &&
        intervalMs < nurseryGrowIntervalMs &&
        survival < nurseryGrowSurvivalMax))
  ) {
    const grown = alignDown512(activeYoungCapacity * 2);
    return Math.min(effectiveMaxYoung, Math.max(minYoungCapacity, grown));
  }
  if (
    !highGcOverhead &&
    activeYoungCapacity > minYoungCapacity &&
    (intervalMs >= nurseryShrinkIntervalMs ||
      (survival > nurseryShrinkSurvivalMin &&
        intervalMs >= nurseryGrowIntervalMs))
  ) {
    const shrunk = alignDown512(activeYoungCapacity / 2);
    return Math.max(minYoungCapacity, shrunk);
  }
  return activeYoungCapacity;
}

/** Next active nursery limit after a major collection under dynamic policy:
 * shrinks when the major reclaimed little garbage and GC pressure is low. */
export function nextDynamicNurseryAfterMajor(
  activeYoungCapacity: number,
  minYoungCapacity: number,
  beforeOldTop: number,
  afterOldTop: number,
  gcFraction: number = 0,
): number {
  if (
    activeYoungCapacity <= minYoungCapacity ||
    beforeOldTop <= 0 ||
    gcFraction >= majorShrinkMaxGcFraction
  )
    return activeYoungCapacity;
  const reclaimed = Math.max(0, beforeOldTop - afterOldTop) / beforeOldTop;
  if (reclaimed < majorShrinkReclaimMax) {
    const shrunk = alignDown512(activeYoungCapacity / 2);
    return Math.max(minYoungCapacity, shrunk);
  }
  return activeYoungCapacity;
}

/** Adaptive old-space growth factor F in [1.5, 4.0] from measured GC time
 * fraction over the interval since the previous major collection, boosted when
 * a major found mostly live data (actively growing working set). */
export function adaptiveGrowthFactor(
  gcDurationMs: number,
  intervalMs: number,
  beforeOldTop: number = 0,
  afterOldTop: number = 0,
): number {
  let factor: number;
  if (intervalMs <= 0) factor = 2.0;
  else {
    const fraction = Math.max(0, Math.min(1, gcDurationMs / intervalMs));
    if (fraction <= adaptiveLowGcFraction) factor = adaptiveMinGrowthFactor;
    else if (fraction >= adaptiveHighGcFraction)
      factor = adaptiveMaxGrowthFactor;
    else {
      const t =
        (fraction - adaptiveLowGcFraction) /
        (adaptiveHighGcFraction - adaptiveLowGcFraction);
      factor =
        adaptiveMinGrowthFactor +
        t * (adaptiveMaxGrowthFactor - adaptiveMinGrowthFactor);
    }
  }
  // If >70% of old space survived the major, the live working set is growing:
  // give enough headroom to avoid back-to-back majors while ramping up.
  if (beforeOldTop > 0 && afterOldTop / beforeOldTop > 0.7) {
    if (factor < 3.0) factor = 3.0;
  }
  return factor;
}

/** Initial soft old-space limit before any major collection has measured the
 * live set under dynamic policy. */
export function computeDynamicInitialSoftOldLimit(
  activeYoungCapacity: number,
  oldCapacity: number,
): number {
  const initial = Math.min(oldCapacity, dynamicInitialOldBytes);
  return Math.min(oldCapacity, Math.max(initial, activeYoungCapacity * 2));
}

/** Soft old-space limit after a major collection under dynamic policy:
 * caps growth at `softOldCeiling` while `survivors <= softOldCeiling + 2 * activeNursery`,
 * and ramps headroom back up to the uncapped `survivors * growthFactor` target
 * once the live set itself exceeds that band so large workloads never fall into
 * O(N^2) additive-floor major GC thrashing. When `softOldCeiling` is unset (0
 * or >= `oldCapacity`), non-compiler programs keep exact default behavior. */
export function computeDynamicSoftOldLimit(
  survivors: number,
  activeYoungCapacity: number,
  oldCapacity: number,
  growthFactor: number,
  softOldCeiling: number = oldCapacity,
  externalLiveBytes: number = 0,
): number {
  const ceiling =
    softOldCeiling > 0 ? Math.min(oldCapacity, softOldCeiling) : oldCapacity;
  const minOld = Math.min(ceiling, dynamicMinOldBytes);
  const minFloor = survivors + activeYoungCapacity * 2;
  const uncapped = Math.max(
    minOld,
    Math.floor(survivors * growthFactor),
    minFloor,
  );
  const target = Math.min(ceiling, uncapped);
  const backoffStart = ceiling + activeYoungCapacity * 2;
  const excess = survivors > backoffStart ? survivors - backoffStart : 0;
  const overCeilingHeadroom = Math.floor(
    excess * Math.max(1, growthFactor * 2 - 1),
  );
  const floor = Math.min(uncapped, minFloor + overCeilingHeadroom);
  const inHeapCapped = Math.min(oldCapacity, Math.max(target, floor));
  // Off-heap external array bytes do not occupy `oldCapacity`. When surviving
  // in-heap + off-heap bytes already meet or exceed `inHeapCapped`, leave at
  // least one active nursery of headroom (bounded by free in-heap space) so
  // subsequent minors do not immediately re-trigger back-to-back majors at the
  // same occupancy.
  if (externalLiveBytes > 0 && survivors >= inHeapCapped) {
    const liveInHeap = Math.max(0, survivors - externalLiveBytes);
    const freeInHeap = Math.max(0, oldCapacity - liveInHeap);
    const headroom = Math.min(freeInHeap, activeYoungCapacity);
    return Math.max(inHeapCapped, survivors + headroom);
  }
  return inHeapCapped;
}

/** Soft old-space limit after a major collection under fixed-nursery policy.
 * Fixed nurseries are already 256 MiB, so one full nursery of headroom avoids
 * back-to-back majors while `survivors` stays within two nurseries of
 * `softOldCeiling` (keeping both serial w0 and parallel w4 self-compiles under
 * the 2,000 MiB RSS/footprint target). Once the live set itself exceeds
 * `ceiling + 2 * maxYoungCapacity`, headroom ramps rapidly back to the
 * uncapped 2x limit (`minFloor + 3 * excess`, clamped to `uncapped`) so large
 * builds and `--batch` compilations recover full geometric growth instead of
 * thrashing O(N^2) majors. */
export function computeFixedSoftOldLimit(
  survivors: number,
  maxYoungCapacity: number,
  oldCapacity: number,
  initialMajorThreshold: number,
  softOldCeiling: number = oldCapacity,
): number {
  const ceiling =
    softOldCeiling > 0 ? Math.min(oldCapacity, softOldCeiling) : oldCapacity;
  const minFloor = survivors + maxYoungCapacity;
  const uncapped = Math.max(initialMajorThreshold, survivors * 2, minFloor);
  const target = Math.min(ceiling, uncapped);
  const backoffStart = ceiling + maxYoungCapacity * 2;
  const excess = survivors > backoffStart ? survivors - backoffStart : 0;
  const floor = Math.min(uncapped, minFloor + excess * 3);
  return Math.min(oldCapacity, Math.max(target, floor));
}

/** Whether an advisory idle memory reduction should run a major collection and
 * release pages, vs returning immediately as a no-op. */
export function shouldRunIdleReduction(
  oldTop: number,
  youngTop: number,
  nurseryHighWater: number,
  activeYoungCapacity: number,
  minYoungCapacity: number,
  lastIdleOldTop: number,
  lastIdleGcEpoch: number,
  currentGcEpoch: number,
  msSinceLastIdle: number,
  lastIdleReclaimedRatio: number,
): boolean {
  const nurseryOversized =
    nurseryHighWater > minYoungCapacity ||
    activeYoungCapacity > minYoungCapacity;
  // Never run if there is nothing live/dirty in old space, young space, or excess nursery.
  if (oldTop === 0 && youngTop === 0 && !nurseryOversized) return false;
  // First idle reduction only once the heap has enough touched memory to repay
  // a major compaction (>= 16 MiB on standard 4 MiB+ nurseries) or an
  // oversized nursery that can be shrunk and released.
  if (lastIdleOldTop < 0) {
    return (
      nurseryOversized ||
      oldTop + youngTop >= Math.min(minYoungCapacity * 4, 16777216)
    );
  }
  const sameState =
    oldTop === lastIdleOldTop &&
    youngTop === 0 &&
    currentGcEpoch === lastIdleGcEpoch &&
    !nurseryOversized;
  if (sameState) return false;
  const grewBytes = oldTop - lastIdleOldTop;
  const significantGrowth =
    grewBytes >= Math.max(minYoungCapacity, Math.floor(lastIdleOldTop * 0.25));
  if (significantGrowth || nurseryOversized) {
    return msSinceLastIdle < 0 || msSinceLastIdle >= idleProductiveCooldownMs;
  }
  const cooldown =
    lastIdleReclaimedRatio >= 0.1 ? idleProductiveCooldownMs : idleBackoffMs;
  if (msSinceLastIdle >= 0 && msSinceLastIdle < cooldown) return false;
  return (
    currentGcEpoch !== lastIdleGcEpoch ||
    youngTop >= Math.max(65536, Math.floor(minYoungCapacity / 4)) ||
    grewBytes > 0
  );
}
