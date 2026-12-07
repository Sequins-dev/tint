/** Pure, allocation-free sizing and trigger heuristics for the generational
 * collector (dynamic nursery growth/shrink, adaptive old-space major threshold,
 * and idle memory reduction). Kept separate from host intrinsics so unit tests
 * exercise every transition directly while native builds compile it unchanged. */

/** Default starting active nursery for dynamic application heaps (4 MiB). */
export const dynamicDefaultMinYoungBytes = 4194304;
/** Default ceiling on active nursery growth for dynamic application heaps
 * (16 MiB, matching V8's default 64-bit semi-space cap). */
export const dynamicDefaultMaxYoungBytes = 16777216;
/** Maximum large-object threshold under dynamic nursery sizing (512 KiB) so
 * large arrays go straight to old space instead of copying through the nursery. */
export const dynamicMaxLargeObjectBytes = 524288;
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
/** Minor survival ratio above which a nursery already at/above 8 MiB avoids
 * growing further on purely long-lived data. */
export const nurseryGrowSurvivalMax = 0.85;
/** Nursery fill fraction required before considering a minor-driven growth. */
export const nurseryGrowFillMin = 0.75;
/** Minor survival ratio above which slow churn shrinks the nursery. */
export const nurseryShrinkSurvivalMin = 0.75;
/** Minor interval at or above which low churn shrinks the nursery and releases pages. */
export const nurseryShrinkIntervalMs = 500;
/** Major reclaim fraction below which the nursery shrinks after a major. */
export const majorShrinkReclaimMax = 0.25;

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
  const quarter = Math.max(128, Math.floor(activeYoungCapacity / 4));
  return Math.min(dynamicMaxLargeObjectBytes, quarter);
}

/** Next active nursery limit after a minor collection under dynamic policy. */
export function nextDynamicNurseryAfterMinor(
  activeYoungCapacity: number,
  minYoungCapacity: number,
  effectiveMaxYoung: number,
  youngTop: number,
  promoted: number,
  intervalMs: number,
): number {
  const survival = youngTop > 0 ? promoted / youngTop : 0;
  if (
    activeYoungCapacity < effectiveMaxYoung &&
    youngTop >= activeYoungCapacity * nurseryGrowFillMin &&
    intervalMs >= 0 &&
    intervalMs < nurseryGrowIntervalMs &&
    survival < nurseryGrowSurvivalMax
  ) {
    const grown = alignDown512(activeYoungCapacity * 2);
    return Math.min(effectiveMaxYoung, Math.max(minYoungCapacity, grown));
  }
  if (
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
 * shrinks when the major reclaimed little garbage. */
export function nextDynamicNurseryAfterMajor(
  activeYoungCapacity: number,
  minYoungCapacity: number,
  beforeOldTop: number,
  afterOldTop: number,
): number {
  if (activeYoungCapacity <= minYoungCapacity || beforeOldTop <= 0)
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
 * `clamp(max(minOld, survivors * F), survivors + 2 * activeNursery, oldCapacity)`. */
export function computeDynamicSoftOldLimit(
  survivors: number,
  activeYoungCapacity: number,
  oldCapacity: number,
  growthFactor: number,
): number {
  const minOld = Math.min(oldCapacity, dynamicMinOldBytes);
  const target = Math.max(minOld, Math.floor(survivors * growthFactor));
  const floor = survivors + activeYoungCapacity * 2;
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
  // First idle reduction whenever the heap has meaningful touched memory.
  if (lastIdleOldTop < 0) {
    return (
      nurseryOversized ||
      oldTop + youngTop >= Math.min(minYoungCapacity, 1048576)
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
