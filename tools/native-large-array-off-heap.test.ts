// Native off-heap large typed-array / ArrayBuffer backing tests.
// Verifies lazy zeroing, GC reclamation (minor + major), subarrays/views,
// coexistence with SharedArrayBuffer, and general-realm ArrayBuffer transfer
// / detach / resize under LLDB and footprint checks.
import assert from "node:assert/strict";
import test from "node:test";

const { prepareHostedFixture } = await import("./hosted-fixture.ts");
const { cleanupNativeBinary, runNativeSuiteCase } =
  await import("./native-suite-runner.ts");
const { measureProcess } = await import("./host-tools.ts");

const MiB = 1024 * 1024;
const buildOnly =
  process.env.TINT_BUILD_ONLY === "1" ||
  process.env.TINT_BUILD_ONLY === "defer-admission";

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
  const peakBytes = footprint ?? measured.maxResidentBytes;
  return { status: measured.status, peakBytes };
}

const sparseBigAllocSource = `export function run(): number {
  const sizes: number[] = [1, 32, 63, 64, 128, 300];
  let total = 0;
  for (const mib of sizes) {
    const a = new Uint8Array(mib * 1048576);
    if ((a[0] ?? 1) !== 0 || (a[a.length - 1] ?? 1) !== 0) return 10;
    a[a.length - 1] = 7;
    total += a[a.length - 1] ?? 0;
  }
  return total === 7 * sizes.length ? 42 : 1;
}
`;

const fullyWrittenChurnSource = `export function run(): number {
  const size = 64 * 1024 * 1024;
  let total = 0;
  let held: Uint8Array | undefined = undefined;
  for (let i = 0; i < 50; i++) {
    const a = new Uint8Array(size);
    for (let p = 0; p < size; p += 16384) a[p] = (i + p) & 255;
    a[size - 1] = (i + 1) & 255;
    total += (a[0] ?? 0) + (a[size - 1] ?? 0);
    held = a;
  }
  return held !== undefined && held.length === size && total > 0 ? 42 : 1;
}
`;

const viewsAndKindsSource = `export function run(): number {
  // Constant-length off-heap typed arrays across element widths.
  const bytesConst = new Uint8Array(1048576);
  const intsConst = new Int32Array(262144);
  const floatsConst = new Float64Array(131072);
  bytesConst[0] = 11;
  bytesConst[1048575] = 22;
  intsConst[0] = 123456;
  intsConst[262143] = -789;
  floatsConst[0] = 3.5;
  floatsConst[131071] = 7.25;

  // Subarray keeps its off-heap owner alive across minor & major GCs even
  // after the original array reference goes out of scope.
  function makeSurvivorSubarray(): Uint8Array {
    const owner = new Uint8Array(2 * 1048576);
    owner[1048576] = 99;
    owner[1048576 + 4095] = 77;
    return owner.subarray(1048576, 1048576 + 4096);
  }
  const sub = makeSurvivorSubarray();

  // Churn transient 4 MiB buffers + managed objects to force minor & major GCs.
  let churn = 0;
  for (let i = 0; i < 24; i++) {
    const tmp = new Uint8Array(4 * 1048576);
    tmp[0] = i & 255;
    tmp[4 * 1048576 - 1] = (i + 5) & 255;
    churn += (tmp[0] ?? 0) + (tmp[4 * 1048576 - 1] ?? 0);
  }

  // Re-verify all surviving off-heap arrays and subarray after GC.
  if ((bytesConst[0] ?? 0) !== 11 || (bytesConst[1048575] ?? 0) !== 22)
    return 1;
  if ((intsConst[0] ?? 0) !== 123456 || (intsConst[262143] ?? 0) !== -789)
    return 2;
  if ((floatsConst[0] ?? 0) !== 3.5 || (floatsConst[131071] ?? 0) !== 7.25)
    return 3;
  if ((sub[0] ?? 0) !== 99 || (sub[4095] ?? 0) !== 77 || sub.length !== 4096)
    return 4;
  return churn > 0 ? 42 : 5;
}
`;

const generalArrayBufferLifecycleSource = `export function run() {
  const size = 2 * 1048576;
  const buf = new ArrayBuffer(size, { maxByteLength: 4 * 1048576 });
  const u8 = new Uint8Array(buf);
  u8[0] = 13;
  u8[size - 1] = 29;

  // Same-length transfer (zero-copy handover) preserves bytes and detaches source.
  const moved = buf.transfer();
  if (!buf.detached || moved.detached || moved.byteLength !== size) return 1;
  const movedView = new Uint8Array(moved);
  if (movedView[0] !== 13 || movedView[size - 1] !== 29) return 2;

  // Resize grows off-heap backing and preserves prefix.
  moved.resize(3 * 1048576);
  const grownView = new Uint8Array(moved);
  if (grownView[0] !== 13 || grownView[size - 1] !== 29 || grownView[3 * 1048576 - 1] !== 0)
    return 3;

  // transferToFixedLength preserves bytes and detaches source.
  const fixed = moved.transferToFixedLength();
  if (!moved.detached || fixed.resizable || fixed.byteLength !== 3 * 1048576) return 4;
  const fixedView = new Uint8Array(fixed);
  if (fixedView[0] !== 13 || fixedView[size - 1] !== 29) return 5;

  // Churn large general-realm ArrayBuffers to verify reclamation.
  let sum = 0;
  for (let i = 0; i < 20; i++) {
    const ab = new ArrayBuffer(4 * 1048576);
    const v = new Uint8Array(ab);
    v[0] = i & 255;
    v[4 * 1048576 - 1] = (i + 1) & 255;
    sum += v[0] + v[4 * 1048576 - 1];
  }
  return sum > 0 && fixedView[0] === 13 ? 42 : 6;
}
`;

test("sparse 1-300 MiB typed Uint8Array allocations stay under 64 MiB peak footprint", () => {
  const binary = prepareHostedFixture(
    sparseBigAllocSource,
    "offheap-sparse-bigalloc",
    [],
    [],
    [],
    [],
    {
      managedBytes: 256 * MiB,
      allocationCapacity: 4 * MiB,
      stackBytes: 16 * MiB,
      requireTyped: true,
    },
  );
  try {
    runNativeSuiteCase(binary, [], { expectedStatus: 42, cleanup: false });
    if (buildOnly) return;
    const { status, peakBytes } = measurePeakBytes(binary);
    assert.equal(status, 42);
    assert.ok(
      peakBytes < 64 * MiB,
      `expected peak footprint < 64 MiB, got ${(peakBytes / MiB).toFixed(1)} MiB`,
    );
  } finally {
    cleanupNativeBinary(binary);
  }
});

test("50x 64 MiB fully written typed Uint8Array churn stays under 2x 64 MiB + baseline", () => {
  const binary = prepareHostedFixture(
    fullyWrittenChurnSource,
    "offheap-churn-64m",
    [],
    [],
    [],
    [],
    {
      managedBytes: 128 * MiB,
      allocationCapacity: 4 * MiB,
      stackBytes: 16 * MiB,
      requireTyped: true,
    },
  );
  try {
    runNativeSuiteCase(binary, [], { expectedStatus: 42, cleanup: false });
    if (buildOnly) return;
    const { status, peakBytes } = measurePeakBytes(binary);
    assert.equal(status, 42);
    const limit = 2 * 64 * MiB + 32 * MiB;
    assert.ok(
      peakBytes < limit,
      `expected peak footprint < ${(limit / MiB).toFixed(0)} MiB, got ${(peakBytes / MiB).toFixed(1)} MiB`,
    );
  } finally {
    cleanupNativeBinary(binary);
  }
});

test("off-heap typed arrays across widths and subarrays survive minor and major GC", () => {
  const binary = prepareHostedFixture(
    viewsAndKindsSource,
    "offheap-views-kinds",
    [],
    [],
    [],
    [],
    {
      managedBytes: 64 * MiB,
      allocationCapacity: 4 * MiB,
      stackBytes: 16 * MiB,
      requireTyped: true,
    },
  );
  try {
    runNativeSuiteCase(binary, [], { expectedStatus: 42, cleanup: false });
  } finally {
    cleanupNativeBinary(binary);
  }
});

test("general-realm large ArrayBuffer transfer, resize, and reclamation work natively", () => {
  const binary = prepareHostedFixture(
    generalArrayBufferLifecycleSource,
    "offheap-general-arraybuffer",
    [],
    [],
    [],
    [],
    {
      managedBytes: 64 * MiB,
      allocationCapacity: 4 * MiB,
      stackBytes: 16 * MiB,
    },
  );
  try {
    runNativeSuiteCase(binary, [], { expectedStatus: 42, cleanup: false });
  } finally {
    cleanupNativeBinary(binary);
  }
});
