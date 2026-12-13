import assert from "node:assert/strict";
import test from "node:test";
import {
  adaptiveGrowthFactor,
  adaptiveMaxGrowthFactor,
  adaptiveMinGrowthFactor,
  computeDynamicInitialSoftOldLimit,
  computeDynamicSoftOldLimit,
  computeFixedSoftOldLimit,
  dynamicDefaultMaxYoungBytes,
  dynamicDefaultMinYoungBytes,
  dynamicEffectiveMaxYoungCapacity,
  dynamicInitialOldBytes,
  dynamicLargeHeapMaxLargeObjectBytes,
  dynamicLargeHeapMaxYoungBytes,
  dynamicLargeObjectThreshold,
  dynamicMaxLargeObjectBytes,
  dynamicMaxYoungCapacity,
  dynamicMinOldBytes,
  dynamicMinYoungCapacity,
  dynamicOldHeadroomYoungCap,
  nextDynamicNurseryAfterMajor,
  nextDynamicNurseryAfterMinor,
  shouldRunIdleReduction,
} from "../src/gc-policy.ts";

const KiB = 1024;
const MiB = 1024 * 1024;
const GiB = 1024 * 1024 * 1024;

test("dynamic nursery sizing starts modest and respects heap and worker bounds", () => {
  // 4 GiB managed -> 2 GiB active space -> 256 MiB maxYoung reservation
  const max256 = 256 * MiB;
  assert.equal(dynamicMaxYoungCapacity(max256, 0), dynamicDefaultMaxYoungBytes);
  assert.equal(
    dynamicMinYoungCapacity(2 * GiB, dynamicDefaultMaxYoungBytes),
    dynamicDefaultMinYoungBytes,
  );

  // Explicit worker cap below default 16 MiB (e.g. 2 MiB)
  const worker2 = dynamicMaxYoungCapacity(max256, 2 * MiB);
  assert.equal(worker2, 2 * MiB);
  assert.equal(dynamicMinYoungCapacity(2 * GiB, worker2), 2 * MiB);

  // Explicit worker cap above default 16 MiB (e.g. 64 MiB), still bounded by maxYoung
  assert.equal(dynamicMaxYoungCapacity(max256, 64 * MiB), 64 * MiB);
  assert.equal(dynamicMaxYoungCapacity(16 * MiB, 64 * MiB), 16 * MiB);

  // Small heaps use capacity / 32 floored to 512 bytes (minimum 512)
  assert.equal(dynamicMinYoungCapacity(8 * MiB, 2 * MiB), 256 * KiB);
  assert.equal(dynamicMinYoungCapacity(8 * KiB, 2 * KiB), 512);

  // Effective nursery ceiling stays 16 MiB for small live old spaces, scales
  // with oldTop / 2 up to 128 MiB for large live heaps, and always respects
  // explicit worker caps.
  assert.equal(
    dynamicEffectiveMaxYoungCapacity(max256, 0, 8 * MiB),
    dynamicDefaultMaxYoungBytes,
  );
  assert.equal(
    dynamicEffectiveMaxYoungCapacity(max256, 0, 128 * MiB),
    64 * MiB,
  );
  assert.equal(
    dynamicEffectiveMaxYoungCapacity(max256, 0, 512 * MiB),
    dynamicLargeHeapMaxYoungBytes,
  );
  assert.equal(
    dynamicEffectiveMaxYoungCapacity(64 * MiB, 0, 512 * MiB),
    64 * MiB,
  );
  assert.equal(
    dynamicEffectiveMaxYoungCapacity(max256, 8 * MiB, 512 * MiB),
    8 * MiB,
  );
});

test("dynamic large-object threshold caps at 512 KiB for small nurseries and scales up to 4 MiB for large nurseries", () => {
  assert.equal(dynamicLargeObjectThreshold(512), 128);
  assert.equal(dynamicLargeObjectThreshold(128 * KiB), 32 * KiB);
  assert.equal(dynamicLargeObjectThreshold(1 * MiB), 256 * KiB);
  assert.equal(
    dynamicLargeObjectThreshold(4 * MiB),
    dynamicMaxLargeObjectBytes,
  );
  assert.equal(
    dynamicLargeObjectThreshold(16 * MiB),
    dynamicMaxLargeObjectBytes,
  );
  assert.equal(dynamicLargeObjectThreshold(32 * MiB), 2 * MiB);
  assert.equal(
    dynamicLargeObjectThreshold(64 * MiB),
    dynamicLargeHeapMaxLargeObjectBytes,
  );
  assert.equal(
    dynamicLargeObjectThreshold(128 * MiB),
    dynamicLargeHeapMaxLargeObjectBytes,
  );
  for (const active of [
    512,
    4096,
    65536,
    512 * KiB,
    4 * MiB,
    16 * MiB,
    32 * MiB,
    64 * MiB,
    128 * MiB,
  ]) {
    const threshold = dynamicLargeObjectThreshold(active);
    assert.ok(threshold >= 128);
    assert.ok(threshold <= Math.floor(active / 4));
  }
});

test("dynamic nursery doubles on fast low-survival minors and shrinks on high survival or slow churn", () => {
  const minY = 4 * MiB;
  const maxY = 16 * MiB;

  // Fast (< 100ms), low survival (< 15%), nursery >= 75% full -> doubles 4 -> 8 -> 16 -> 16
  assert.equal(
    nextDynamicNurseryAfterMinor(4 * MiB, minY, maxY, 4 * MiB, 100 * KiB, 25),
    8 * MiB,
  );
  assert.equal(
    nextDynamicNurseryAfterMinor(8 * MiB, minY, maxY, 8 * MiB, 500 * KiB, 40),
    16 * MiB,
  );
  assert.equal(
    nextDynamicNurseryAfterMinor(16 * MiB, minY, maxY, 16 * MiB, 100 * KiB, 20),
    16 * MiB,
  );

  // First minor (intervalMs < 0) or slow minor (>= 100ms) does not grow
  assert.equal(
    nextDynamicNurseryAfterMinor(4 * MiB, minY, maxY, 4 * MiB, 0, -1),
    4 * MiB,
  );
  assert.equal(
    nextDynamicNurseryAfterMinor(4 * MiB, minY, maxY, 4 * MiB, 0, 150),
    4 * MiB,
  );

  // High survival (> 75%) on non-rapid minor shrinks by half down to minYoungCapacity
  assert.equal(
    nextDynamicNurseryAfterMinor(16 * MiB, minY, maxY, 16 * MiB, 14 * MiB, 150),
    8 * MiB,
  );
  assert.equal(
    nextDynamicNurseryAfterMinor(8 * MiB, minY, maxY, 8 * MiB, 7 * MiB, 150),
    4 * MiB,
  );
  assert.equal(
    nextDynamicNurseryAfterMinor(4 * MiB, minY, maxY, 4 * MiB, 3 * MiB, 150),
    4 * MiB,
  );

  // Slow churn (>= 500ms since last minor) with low GC overhead shrinks by half
  assert.equal(
    nextDynamicNurseryAfterMinor(16 * MiB, minY, maxY, 16 * MiB, 0, 600, 1),
    8 * MiB,
  );

  // High minor GC time fraction (>= 8%) grows the nursery instead of stalling
  // or shrinking, breaking remembered-set scan thrashing even when mutator
  // interval exceeds 100ms or 500ms.
  assert.equal(
    nextDynamicNurseryAfterMinor(
      4 * MiB,
      minY,
      64 * MiB,
      4 * MiB,
      200 * KiB,
      200,
      40,
    ),
    8 * MiB,
  );
  assert.equal(
    nextDynamicNurseryAfterMinor(
      16 * MiB,
      minY,
      64 * MiB,
      16 * MiB,
      14 * MiB,
      600,
      100,
    ),
    32 * MiB,
  );
});

test("dynamic nursery shrinks after a quiet major that reclaimed little garbage, but not under GC pressure", () => {
  const minY = 4 * MiB;
  // Reclaimed 10% (< 25%) with low GC fraction -> shrink 16 -> 8
  assert.equal(
    nextDynamicNurseryAfterMajor(16 * MiB, minY, 100 * MiB, 90 * MiB, 0.01),
    8 * MiB,
  );
  // Reclaimed 10% (< 25%) under active GC pressure (>= 5%) -> stay at 16
  assert.equal(
    nextDynamicNurseryAfterMajor(16 * MiB, minY, 100 * MiB, 90 * MiB, 0.15),
    16 * MiB,
  );
  // Reclaimed 60% (>= 25%) -> stay at 16
  assert.equal(
    nextDynamicNurseryAfterMajor(16 * MiB, minY, 100 * MiB, 40 * MiB),
    16 * MiB,
  );
  // Already at minimum -> stay at 4
  assert.equal(
    nextDynamicNurseryAfterMajor(4 * MiB, minY, 100 * MiB, 95 * MiB),
    4 * MiB,
  );
});

test("adaptive growth factor and soft old-space limit follow GC time fraction and live set", () => {
  assert.equal(adaptiveGrowthFactor(1, 1000), adaptiveMinGrowthFactor);
  assert.equal(adaptiveGrowthFactor(200, 1000), adaptiveMaxGrowthFactor);
  const mid = adaptiveGrowthFactor(70, 1000);
  assert.ok(mid > adaptiveMinGrowthFactor && mid < adaptiveMaxGrowthFactor);
  // Growing live set (>70% survival) boosts F to at least 3.0 to avoid ramp-up majors.
  assert.ok(adaptiveGrowthFactor(1, 1000, 100 * MiB, 85 * MiB) >= 3.0);

  const oldCap = 1792 * MiB;
  // Initial soft limit avoids premature ramp-up majors on large heaps while clamping on small ones
  assert.equal(
    computeDynamicInitialSoftOldLimit(4 * MiB, oldCap),
    dynamicInitialOldBytes,
  );
  assert.equal(computeDynamicInitialSoftOldLimit(4 * MiB, 64 * MiB), 64 * MiB);
  // Tiny live set uses dynamicMinOldBytes (32 MiB)
  assert.equal(
    computeDynamicSoftOldLimit(2 * MiB, 4 * MiB, oldCap, 1.5),
    dynamicMinOldBytes,
  );
  // Moderate live set scales with survivors * F
  assert.equal(
    computeDynamicSoftOldLimit(100 * MiB, 4 * MiB, oldCap, 2.0),
    200 * MiB,
  );
  // Always leaves at least 2 active nurseries of headroom
  assert.equal(
    computeDynamicSoftOldLimit(20 * MiB, 16 * MiB, oldCap, 1.5),
    52 * MiB,
  );
  // Never exceeds oldCapacity
  assert.equal(
    computeDynamicSoftOldLimit(1700 * MiB, 16 * MiB, oldCap, 2.0),
    oldCap,
  );
  // Small heap caps minOld to oldCapacity
  assert.equal(
    computeDynamicSoftOldLimit(1 * MiB, 128 * KiB, 6 * MiB, 2.0),
    6 * MiB,
  );

  // Explicit softOldCeiling caps growth below oldCapacity while survivors +
  // 2 * nursery fits below it, and backs off proportionally above the knee so
  // large live sets never fall into O(N^2) additive-floor major GC thrashing.
  const largeOld = 32 * GiB;
  assert.equal(
    computeDynamicSoftOldLimit(800 * MiB, 128 * MiB, largeOld, 3.0, 1536 * MiB),
    1536 * MiB,
  );
  // 0 restores default oldCapacity ceiling (non-compiler parity).
  assert.equal(
    computeDynamicSoftOldLimit(800 * MiB, 128 * MiB, largeOld, 3.0, 0),
    2400 * MiB,
  );
  // Survivors within ceiling + 2 * nursery stay bounded by max(ceiling, survivors + 2 * nursery),
  // and survivors past that band ramp smoothly back to the uncapped limit.
  assert.equal(
    computeDynamicSoftOldLimit(
      1450 * MiB,
      128 * MiB,
      largeOld,
      2.0,
      1536 * MiB,
    ),
    1706 * MiB,
  );
  assert.equal(
    computeDynamicSoftOldLimit(
      1792 * MiB,
      128 * MiB,
      largeOld,
      2.0,
      1536 * MiB,
    ),
    2048 * MiB,
  );
  assert.equal(
    computeDynamicSoftOldLimit(
      2000 * MiB,
      128 * MiB,
      largeOld,
      2.0,
      1536 * MiB,
    ),
    2880 * MiB,
  );
  assert.equal(
    computeDynamicSoftOldLimit(
      2560 * MiB,
      128 * MiB,
      largeOld,
      2.0,
      1536 * MiB,
    ),
    5120 * MiB,
  );
  // Fixed-nursery soft ceiling keeps survivors <= ceiling + 2 * nursery bounded by
  // max(ceiling, survivors + nursery), and ramps rapidly back to 2x above that band.
  assert.equal(
    computeFixedSoftOldLimit(
      900 * MiB,
      256 * MiB,
      largeOld,
      512 * MiB,
      1280 * MiB,
    ),
    1280 * MiB,
  );
  assert.equal(
    computeFixedSoftOldLimit(
      1024 * MiB,
      256 * MiB,
      largeOld,
      512 * MiB,
      1280 * MiB,
    ),
    1280 * MiB,
  );
  assert.equal(
    computeFixedSoftOldLimit(
      1792 * MiB,
      256 * MiB,
      largeOld,
      512 * MiB,
      1280 * MiB,
    ),
    2048 * MiB,
  );
  assert.equal(
    computeFixedSoftOldLimit(
      2048 * MiB,
      256 * MiB,
      largeOld,
      512 * MiB,
      1280 * MiB,
    ),
    3072 * MiB,
  );
  assert.equal(
    computeFixedSoftOldLimit(
      2600 * MiB,
      256 * MiB,
      largeOld,
      512 * MiB,
      1280 * MiB,
    ),
    5200 * MiB,
  );
  assert.equal(
    computeFixedSoftOldLimit(
      3072 * MiB,
      256 * MiB,
      largeOld,
      512 * MiB,
      1280 * MiB,
    ),
    6144 * MiB,
  );
  // Over-ceiling backoff stays monotonic and never exceeds the uncapped 2x limit.
  let prevFixed = 0;
  for (let mb = 0; mb <= 4096; mb += 64) {
    const s = mb * MiB;
    const capped = computeFixedSoftOldLimit(
      s,
      256 * MiB,
      largeOld,
      512 * MiB,
      1280 * MiB,
    );
    const uncapped = computeFixedSoftOldLimit(
      s,
      256 * MiB,
      largeOld,
      512 * MiB,
      0,
    );
    assert.ok(capped >= prevFixed, `non-monotonic at ${mb} MiB`);
    assert.ok(capped <= uncapped, `exceeded uncapped at ${mb} MiB`);
    assert.ok(capped >= s + 256 * MiB, `below 1-nursery floor at ${mb} MiB`);
    prevFixed = capped;
  }
  assert.equal(
    computeFixedSoftOldLimit(900 * MiB, 256 * MiB, largeOld, 512 * MiB, 0),
    1800 * MiB,
  );
});

test("idle memory reducer skips quiet heaps, runs on growth/oversized nursery, and backs off", () => {
  const minY = 4 * MiB;
  // Empty heap: no-op
  assert.equal(
    shouldRunIdleReduction(0, 0, 0, minY, minY, -1, -1, 0, -1, 1),
    false,
  );
  // Small < 16 MiB heap with baseline nursery: skips first-idle major GC
  assert.equal(
    shouldRunIdleReduction(
      4 * MiB,
      2 * MiB,
      2 * MiB,
      minY,
      minY,
      -1,
      -1,
      2,
      -1,
      1,
    ),
    false,
  );
  // First idle with 100 MiB in old space: runs
  assert.equal(
    shouldRunIdleReduction(100 * MiB, 0, 0, minY, minY, -1, -1, 5, -1, 1),
    true,
  );
  // Already reduced, nothing changed: no-op
  assert.equal(
    shouldRunIdleReduction(20 * MiB, 0, 0, minY, minY, 20 * MiB, 6, 6, 5000, 0),
    false,
  );
  // Oversized nursery after cooldown: runs to shrink/release nursery
  assert.equal(
    shouldRunIdleReduction(
      20 * MiB,
      0,
      16 * MiB,
      16 * MiB,
      minY,
      20 * MiB,
      6,
      7,
      200,
      0,
    ),
    true,
  );
  // Previous idle reclaimed almost nothing (< 10%): backs off within 2000ms for minor churn
  assert.equal(
    shouldRunIdleReduction(
      20 * MiB,
      100 * KiB,
      100 * KiB,
      minY,
      minY,
      20 * MiB,
      6,
      6,
      500,
      0.02,
    ),
    false,
  );
  // After backoff expires with new allocations: runs again
  assert.equal(
    shouldRunIdleReduction(
      20 * MiB,
      2 * MiB,
      2 * MiB,
      minY,
      minY,
      20 * MiB,
      6,
      6,
      2500,
      0.02,
    ),
    true,
  );
});

test("dynamic nursery headroom cap prevents major-on-every-nursery-fill thrashing under high live occupancy", () => {
  // 128 MiB managed heap -> 64 MiB active space -> 16 MiB maxYoung, 48 MiB oldCapacity
  const maxYoung = 16 * MiB;
  const minYoung = 2 * MiB;
  const oldCap = 48 * MiB;

  // Before a major has measured live bytes (0), no headroom cap applies.
  assert.equal(dynamicOldHeadroomYoungCap(oldCap, 0), oldCap);
  assert.equal(
    dynamicEffectiveMaxYoungCapacity(maxYoung, 0, 20 * MiB, oldCap, 0),
    maxYoung,
  );

  // Low/moderate live occupancy (20 MiB live, 28 MiB free -> 2/3 * 28 MiB = 18.6 MiB >= 16 MiB):
  // full 16 MiB nursery ceiling is preserved.
  assert.equal(
    dynamicEffectiveMaxYoungCapacity(maxYoung, 0, 20 * MiB, oldCap, 20 * MiB),
    maxYoung,
  );

  // High live occupancy (36 MiB live, 12 MiB free < 16 MiB maxYoung):
  // capping to 2/3 * 12 MiB = 8 MiB leaves 4 MiB of old-space promotion slack
  // so subsequent minors can evacuate instead of forcing a full major on every fill.
  const eff36 = dynamicEffectiveMaxYoungCapacity(
    maxYoung,
    0,
    36 * MiB,
    oldCap,
    36 * MiB,
  );
  assert.equal(eff36, 8 * MiB);
  assert.ok(eff36 < oldCap - 36 * MiB);

  // Rapid low-survival churn after that major must not grow the nursery back
  // above free old space (oldCap - 36 MiB = 12 MiB).
  const grown = Math.min(
    eff36,
    nextDynamicNurseryAfterMinor(
      eff36,
      minYoung,
      eff36,
      eff36,
      64 * KiB,
      10,
      1,
    ),
  );
  assert.equal(grown, 8 * MiB);

  // Very tight occupancy (45 MiB live, 3 MiB free): shrinks cleanly to 2 MiB.
  assert.equal(
    dynamicEffectiveMaxYoungCapacity(maxYoung, 0, 45 * MiB, oldCap, 45 * MiB),
    2 * MiB,
  );

  // Nearly full (47.5 MiB live, 512 KiB free): stays 512-byte aligned and fits in freeOld.
  const effTight = dynamicEffectiveMaxYoungCapacity(
    maxYoung,
    0,
    47 * MiB + 512 * KiB,
    oldCap,
    47 * MiB + 512 * KiB,
  );
  assert.ok(effTight >= 512 && effTight <= 512 * KiB && effTight % 512 === 0);

  // Large heaps with ample free old space remain unaffected.
  assert.equal(
    dynamicEffectiveMaxYoungCapacity(
      256 * MiB,
      0,
      512 * MiB,
      1792 * MiB,
      512 * MiB,
    ),
    dynamicLargeHeapMaxYoungBytes,
  );

  // Off-heap external array bytes do not consume oldCapacity: when liveInHeap +
  // externalLiveBytes >= oldCapacity, soft old limit still leaves headroom so
  // minors do not immediately re-trigger back-to-back majors at the same occupancy.
  const limitWithExternal = computeDynamicSoftOldLimit(
    56 * MiB,
    8 * MiB,
    oldCap,
    2.0,
    oldCap,
    20 * MiB,
  );
  assert.equal(limitWithExternal, 64 * MiB);
  assert.ok(limitWithExternal > 56 * MiB);
});
