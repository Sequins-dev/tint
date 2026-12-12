// Native LLDB + footprint verification for dynamic nursery sizing/page release,
// adaptive old-space major triggers, fixed compiler opt-out, and event-loop
// idle memory reduction across 4 GiB virtual reservations.
import assert from "node:assert/strict";
import test from "node:test";
import { nativeFixtureTarget } from "./native-host-target.ts";
import { measureProcess } from "./host-tools.ts";
import {
  cleanupNativeBinary,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";

const { prepareHostedFixture } = await import("./hosted-fixture.ts");

const MiB = 1024 * 1024;
const GiB = 1024 * 1024 * 1024;
const fourGiB = 4 * GiB;
// Covers 4 GiB managedBytes (2 GiB active space -> 29,360,128 dirty-card bytes).
const fourGiBAllocationCapacity = 33554432;

const hostTarget = nativeFixtureTarget();
const hostArch = process.arch === "arm64" ? "aarch64" : "x86_64";
const canMeasureHostFootprint =
  hostTarget.os === process.platform && hostTarget.arch === hostArch;

function parsePeakFootprintBytes(stderr: string): number | undefined {
  const match = /^\s*(\d+)\s+peak memory footprint\s*$/m.exec(stderr);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

function measurePeakBytes(binary: string): {
  readonly status: number | null;
  readonly peakBytes: number;
} {
  const measured = measureProcess(binary, []);
  const footprint =
    process.platform === "darwin"
      ? parsePeakFootprintBytes(measured.stderr)
      : undefined;
  return {
    status: measured.status,
    peakBytes: footprint ?? measured.maxResidentBytes,
  };
}

// Allocates ~1 GiB of short-lived typed objects (32 B each -> ~34M objects)
// through a tiny 16-slot ring buffer so escape analysis cannot elide them,
// while keeping virtually nothing live.
const oneGbShortLivedGarbage = `interface Node {
  readonly a: number;
  readonly b: number;
  readonly c: number;
}
export function run(): number {
  const ring: (Node | undefined)[] = [
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ];
  let checksum = 0;
  // 34,000,000 * 32 B ~= 1.088 GB of short-lived nursery allocations.
  for (let i = 0; i < 34000000; i++) {
    const slot = i & 15;
    const prev = ring[slot];
    if (prev !== undefined)
      checksum = (checksum + prev.a + prev.b + prev.c) % 1000003;
    ring[slot] = { a: i, b: i * 3 + 1, c: i * 7 + 2 };
  }
  return checksum > 0 ? 42 : 1;
}
`;

// Exercises dynamic nursery growth (fast low-survival churn), then shrink +
// releaseMemory (high-survival retention across minors), then re-allocation into
// fresh zeroed nursery pages, checking every live object and write barrier.
const growShrinkReleaseSource = `interface Box {
  readonly id: number;
  next: Box | undefined;
  readonly payload: number[];
}
function makePayload(seed: number, len: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < len; i++) out.push((seed * 13 + i) % 997);
  return out;
}
export function run(): number {
  let total = 0;
  // Phase 1: fast low-survival churn (~200 MiB) to trigger nursery growth.
  for (let i = 0; i < 6000000; i++) {
    const tmp: Box = { id: i, next: undefined, payload: [] };
    total = (total + tmp.id) % 1000003;
  }
  // Phase 2: high-survival retention across multiple minors to trigger shrink
  // and releaseMemory on excess nursery pages.
  let retained: Box[] = [];
  for (let i = 0; i < 120000; i++) {
    const prev = i > 0 ? retained[i - 1] : undefined;
    const box: Box = {
      id: i,
      next: i % 8 === 0 ? prev : undefined,
      payload: i % 16 === 0 ? makePayload(i, 12) : [],
    };
    retained.push(box);
  }
  // Verify surviving graph integrity (write barriers & stack maps).
  for (let i = 0; i < retained.length; i++) {
    const box = retained[i];
    if (box === undefined || box.id !== i) return 2;
    if (i > 0 && i % 8 === 0) {
      const next = box.next;
      if (next === undefined || next.id !== i - 1) return 3;
    }
    if (i % 16 === 0) {
      if (box.payload.length !== 12) return 4;
      total = (total + (box.payload[5] ?? 0)) % 1000003;
    }
  }
  // Phase 3: drop retained data and churn again into shrunk/released pages.
  retained = [];
  for (let i = 0; i < 4000000; i++) {
    const tmp: Box = { id: i, next: undefined, payload: [] };
    total = (total + tmp.id) % 1000003;
  }
  return total > 0 ? 42 : 5;
}
`;

// Allocates ~600 MiB across multiple phases on a 4 GiB virtual reservation while
// keeping only a small ~8 MiB live set, verifying adaptive old-space majors
// reclaim dead phases instead of holding them until 1.75 GiB fills.
const adaptiveOldSpaceSource = `function makeChunk(seed: number, len: number): number[] {
  const values: number[] = [];
  for (let i = 0; i < len; i++) values.push((seed + i * 17) % 10007);
  return values;
}
export function run(): number {
  const kept: number[][] = [];
  let total = 0;
  // 750 rounds * ~800 KiB = ~600 MiB allocated in old space; keep only 10 (~8 MiB).
  for (let round = 0; round < 750; round++) {
    const chunk = makeChunk(round, 100000);
    if (round % 75 === 0) kept.push(chunk);
    total = (total * 3 + (chunk[round % 100] ?? 0) + chunk.length) % 1000003;
  }
  if (kept.length !== 10) return 2;
  for (let i = 0; i < kept.length; i++) {
    const held = kept[i];
    if (held === undefined || held.length !== 100000) return 3;
    total = (total * 7 + (held[i * 11] ?? 0)) % 1000003;
  }
  return total > 0 ? 42 : 4;
}
`;

// Event-loop app on a 4 GiB virtual reservation: builds ~100 MiB of collections,
// drops them, blocks on a 60ms setTimeout (triggering the idle memory reducer),
// then builds another ~100 MiB phase and exits.
const idleReducerEventLoopSource = `export async function run() {
  let phase1 = new Map();
  for (let i = 0; i < 200000; i++) {
    phase1.set(i, "entry-value-payload-" + String(i));
  }
  let digest = phase1.size;
  // Drop all phase 1 data before going idle.
  phase1.clear();
  phase1 = null;

  await new Promise((resolve) => setTimeout(resolve, 60));

  const phase2 = new Map();
  for (let i = 0; i < 200000; i++) {
    phase2.set(i, "second-phase-payload-" + String(i));
  }
  digest += phase2.size;
  return digest === 400000 ? 42 : 1;
}
`;

test("dynamic nursery keeps 1 GB short-lived garbage under 64 MiB on a 4 GiB virtual heap", () => {
  const binary = prepareHostedFixture(
    oneGbShortLivedGarbage,
    "gc-dynamic-1gb-churn",
    [],
    [],
    [],
    [],
    {
      requireTyped: true,
      runtimeEntry: "initializeGenerationalRuntime",
      managedBytes: fourGiB,
      allocationCapacity: fourGiBAllocationCapacity,
      rootCapacity: 65536,
    },
  );
  try {
    runNativeSuiteCase(binary, [], { cleanup: false });
    if (canMeasureHostFootprint) {
      const measured = measurePeakBytes(binary);
      assert.equal(measured.status, 42);
      assert.ok(
        measured.peakBytes < 64 * MiB,
        `expected peak footprint < 64 MiB for 1 GB short-lived churn, got ${(measured.peakBytes / MiB).toFixed(1)} MiB`,
      );
    }
  } finally {
    cleanupNativeBinary(binary);
  }
});

test("dynamic nursery grow, shrink, releaseMemory, and stack-map roots stay intact", () => {
  const binary = prepareHostedFixture(
    growShrinkReleaseSource,
    "gc-dynamic-grow-shrink",
    [],
    [],
    [],
    [],
    {
      requireTyped: true,
      runtimeEntry: "initializeGenerationalRuntime",
      managedBytes: fourGiB,
      allocationCapacity: fourGiBAllocationCapacity,
      rootCapacity: 65536,
    },
  );
  try {
    runNativeSuiteCase(binary, [], { cleanup: false });
  } finally {
    cleanupNativeBinary(binary);
  }
});

test("adaptive old-space major trigger keeps 600 MiB phased churn bounded on a 4 GiB reservation", () => {
  const binary = prepareHostedFixture(
    adaptiveOldSpaceSource,
    "gc-adaptive-old-4g",
    [],
    [],
    [],
    [],
    {
      requireTyped: true,
      runtimeEntry: "initializeGenerationalRuntime",
      managedBytes: fourGiB,
      allocationCapacity: fourGiBAllocationCapacity,
      rootCapacity: 65536,
    },
  );
  try {
    runNativeSuiteCase(binary, [], { cleanup: false });
    if (canMeasureHostFootprint) {
      const measured = measurePeakBytes(binary);
      assert.equal(measured.status, 42);
      assert.ok(
        measured.peakBytes < 240 * MiB,
        `expected peak footprint < 240 MiB for adaptive old-space churn, got ${(measured.peakBytes / MiB).toFixed(1)} MiB`,
      );
    }
  } finally {
    cleanupNativeBinary(binary);
  }
});

test("event-loop idle memory reducer runs cleanly and bounds footprint across phases", () => {
  const binary = prepareHostedFixture(
    idleReducerEventLoopSource,
    "gc-idle-reducer-loop",
    [],
    [],
    [],
    [],
    {
      runtimeEntry: "initializeGenerationalRuntime",
      nodeEventLoop: true,
      managedBytes: fourGiB,
      allocationCapacity: fourGiBAllocationCapacity,
      rootCapacity: 65536,
    },
  );
  try {
    runNativeSuiteCase(binary, [], { cleanup: false });
    if (canMeasureHostFootprint) {
      const measured = measurePeakBytes(binary);
      assert.equal(measured.status, 42);
      assert.ok(
        measured.peakBytes < 260 * MiB,
        `expected peak footprint < 260 MiB with idle reducer across two Map phases, got ${(measured.peakBytes / MiB).toFixed(1)} MiB`,
      );
    }
  } finally {
    cleanupNativeBinary(binary);
  }
});

test("fixed nursery policy opt-out compiles and runs on a 4 GiB reservation", () => {
  const binary = prepareHostedFixture(
    growShrinkReleaseSource,
    "gc-fixed-policy-opt-out",
    [],
    [],
    [],
    [],
    {
      requireTyped: true,
      runtimeEntry: "initializeGenerationalRuntime",
      nurseryPolicy: "fixed",
      managedBytes: fourGiB,
      allocationCapacity: fourGiBAllocationCapacity,
      rootCapacity: 65536,
    },
  );
  try {
    runNativeSuiteCase(binary, [], { cleanup: false });
  } finally {
    cleanupNativeBinary(binary);
  }
});

// Exercises setManagedSoftLimit on a 4 GiB heap: caps phased old-space churn
// well below oldCapacity, then retains live data past the soft ceiling to prove
// the runtime raises the effective threshold up to oldCapacity without OOM, and
// finally clears the soft limit with 0.
const softLimitNativeSource = `import { setManagedSoftLimit } from "memory";
function makeChunk(seed: number, len: number): number[] {
  const values: number[] = [];
  for (let i = 0; i < len; i++) values.push((seed + i * 17) % 10007);
  return values;
}
export function run(): number {
  setManagedSoftLimit(64 * 1024 * 1024);
  const kept: number[][] = [];
  let total = 0;
  // Phase 1: ~320 MiB churn with ~4 MiB live -> soft limit triggers majors.
  for (let round = 0; round < 400; round++) {
    const chunk = makeChunk(round, 100000);
    if (round % 80 === 0) kept.push(chunk);
    total = (total * 3 + (chunk[round % 100] ?? 0) + chunk.length) % 1000003;
  }
  // Phase 2: retain ~96 MiB (above the 64 MiB soft ceiling) -> must not OOM.
  const largeLive: number[][] = [];
  for (let i = 0; i < 120; i++) {
    largeLive.push(makeChunk(1000 + i, 100000));
  }
  if (largeLive.length !== 120) return 2;
  for (let i = 0; i < largeLive.length; i++) {
    const arr = largeLive[i];
    if (arr === undefined || arr.length !== 100000) return 3;
    total = (total + (arr[0] ?? 0)) % 1000003;
  }
  // Phase 3: clear soft limit and verify kept data is intact.
  setManagedSoftLimit(0);
  if (kept.length !== 5) return 4;
  return total > 0 ? 42 : 5;
}
`;

test("setManagedSoftLimit bounds phased churn and never OOMs when survivors exceed soft ceiling", () => {
  const memory = "packages/native-runtime/src/intrinsics/memory.ts";
  const binary = prepareHostedFixture(
    softLimitNativeSource,
    "gc-soft-old-limit",
    [["memory", memory]],
    [],
    [],
    [
      {
        module: memory,
        namespace: "native-memory",
        retainedExports: ["setManagedSoftLimit"],
      },
    ],
    {
      requireTyped: true,
      runtimeEntry: "initializeGenerationalRuntime",
      managedBytes: fourGiB,
      allocationCapacity: fourGiBAllocationCapacity,
      rootCapacity: 65536,
      hostBindings: [
        {
          module: memory,
          name: "setManagedSoftLimit",
          operation: "set-managed-soft-limit",
        },
      ],
    },
  );
  try {
    runNativeSuiteCase(binary, [], { cleanup: false });
    if (canMeasureHostFootprint) {
      const measured = measurePeakBytes(binary);
      assert.equal(measured.status, 42);
      assert.ok(
        measured.peakBytes < 320 * MiB,
        `expected peak footprint < 320 MiB with 64 MiB soft ceiling + 96 MiB live phase, got ${(measured.peakBytes / MiB).toFixed(1)} MiB`,
      );
    }
  } finally {
    cleanupNativeBinary(binary);
  }
});
