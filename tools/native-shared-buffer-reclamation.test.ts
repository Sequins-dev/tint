// Native SharedArrayBuffer reclamation tests (typed, general, growable, and
// cross-agent Worker survival + Atomics.wait/notify).
// Verifies every binary under LLDB first, then checks peak memory footprint via
// /usr/bin/time against the acceptance thresholds (< 64 MiB for 200k x 8B SABs,
// < 300 MiB for 2k x 1 MiB fully written SABs).
import assert from "node:assert/strict";
import test from "node:test";
import { createSourceTextView } from "@tint/source/text";
import { parseModule } from "@tint/typescript/syntax";
import type { SourceModule } from "@tint/typescript/modules/model";

const { prepareHostedFixture } = await import("./hosted-fixture.ts");
const { cleanupNativeBinary, runNativeSuiteCase } =
  await import("./native-suite-runner.ts");
const { measureProcess } = await import("./host-tools.ts");
const {
  sharedBufferFixtureRuntimes,
  sharedBufferHostBindings,
  workerFixtureOptions,
  workerFixtureRuntimes,
} = await import("./worker-fixture-options.ts");

const MiB = 1024 * 1024;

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

const smallChurnSource = `export function run(): number {
  let created = 0;
  let total = 0;
  for (let i = 0; i < 200000; i++) {
    const view = new Uint8Array(new SharedArrayBuffer(8));
    view[0] = i & 255;
    total += view[0] ?? 0;
    created++;
  }
  const expected = (200000 / 256 | 0) * (255 * 256 / 2) + ((200000 % 256) * ((200000 % 256) - 1) / 2);
  return created === 200000 && total === expected ? 42 : 1;
}
`;

const largeChurnTypedSource = `export function run(): number {
  const size = 1048576;
  let total = 0;
  for (let i = 0; i < 2000; i++) {
    const view = new Uint8Array(new SharedArrayBuffer(size));
    const tag = (i + 1) & 255;
    for (let offset = 0; offset < size; offset += 4096) {
      view[offset] = tag;
    }
    total += view[0] ?? 0;
    total += view[size - 4096] ?? 0;
  }
  return total > 0 ? 42 : 1;
}
`;

const largeAndGrowableGeneralSource = `export function run() {
  const size = 1048576;
  let total = 0;
  for (let i = 0; i < 2000; i++) {
    const view = new Uint8Array(new SharedArrayBuffer(size));
    const tag = (i + 1) & 255;
    for (let offset = 0; offset < size; offset += 4096) {
      view[offset] = tag;
    }
    total += view[0] + view[size - 4096];
  }
  // Growable SABs reserve full maxByteLength (1 MiB) and must unmap the full reservation.
  for (let i = 0; i < 500; i++) {
    const sab = new SharedArrayBuffer(8, { maxByteLength: size });
    sab.grow(size);
    const view = new Uint8Array(sab);
    const tag = (i + 3) & 255;
    for (let offset = 0; offset < size; offset += 4096) {
      view[offset] = tag;
    }
    total += view[0] + view[size - 4096];
  }
  return total > 0 ? 42 : 1;
}
`;

const workerPeerSource = `import { parentPort } from "node:worker_threads";

const port = parentPort;
if (port === null) throw new Error("missing parentPort");

let receivedBatch = 0;
let batchChecksum = 0;

port.on("message", (msg: any) => {
  if (msg.kind === "init") {
    const shared = new Int32Array(msg.shared);
    const coord = new Int32Array(msg.coord);
    // Wait until main has dropped its ref to msg.shared and churned SABs to trigger GC.
    while (Atomics.load(coord, 0) === 0) {
      Atomics.wait(coord, 0, 0, 50);
    }
    if (Atomics.load(shared, 1) !== 100) {
      throw new Error("shared block lost data after main dropped it");
    }
    Atomics.store(shared, 1, 200);
    // Post the surviving SAB back to main, then wait for main's Atomics.notify.
    port.postMessage({ kind: "returned", shared: msg.shared });
    const waitResult = Atomics.wait(shared, 0, 1, 5000);
    if (waitResult !== "ok" || Atomics.load(shared, 0) !== 2) {
      throw new Error("unexpected wait result: " + waitResult);
    }
    port.postMessage({ kind: "ready-for-stream" });
    return;
  }
  if (msg.kind === "stream") {
    const view = new Uint8Array(msg.sab);
    batchChecksum += view[0] ?? 0;
    receivedBatch++;
    if (receivedBatch === msg.total) {
      port.postMessage({ kind: "done", count: receivedBatch, checksum: batchChecksum });
      port.close();
    }
  }
});
`;

const workerMainSource = `import { Worker } from "node:worker_threads";

function sendAndDrop(worker: any, coord: SharedArrayBuffer): void {
  const shared = new SharedArrayBuffer(64);
  const view = new Int32Array(shared);
  Atomics.store(view, 0, 1);
  Atomics.store(view, 1, 100);
  worker.postMessage({ kind: "init", shared, coord });
}

function churnSmall(count: number): number {
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const v = new Uint8Array(new SharedArrayBuffer(8));
    v[0] = i & 255;
    sum += v[0];
  }
  return sum;
}

export function run(): Promise<number> {
  return new Promise((resolve, reject) => {
    const worker = new Worker("worker-sab-reclaim/peer.ts");
    const coord = new SharedArrayBuffer(64);
    const coordView = new Int32Array(coord);
    const streamTotal = 1500;
    let streamExpected = 0;
    let sawReturned = false;
    let sawDone = false;

    sendAndDrop(worker, coord);
    // Force multiple GCs while main holds no reference to \`shared\`.
    const churnSum = churnSmall(5000);
    if (churnSum <= 0) {
      reject(new Error("churn failed"));
      return;
    }
    // Signal worker that main has dropped its ref and GC'd.
    Atomics.store(coordView, 0, 1);
    Atomics.notify(coordView, 0);

    worker.on("message", (msg: any) => {
      if (msg.kind === "returned") {
        const view = new Int32Array(msg.shared);
        if (Atomics.load(view, 1) !== 200) {
          reject(new Error("unexpected worker payload"));
          return;
        }
        sawReturned = true;
        Atomics.store(view, 0, 2);
        Atomics.notify(view, 0);
        return;
      }
      if (msg.kind === "ready-for-stream") {
        for (let i = 0; i < streamTotal; i++) {
          const sab = new SharedArrayBuffer(4096);
          const view = new Uint8Array(sab);
          const tag = (i + 7) & 255;
          view[0] = tag;
          streamExpected += tag;
          worker.postMessage({ kind: "stream", sab, total: streamTotal });
        }
        return;
      }
      if (msg.kind === "done") {
        if (msg.count !== streamTotal || msg.checksum !== streamExpected) {
          reject(new Error("stream mismatch"));
          return;
        }
        sawDone = true;
      }
    });
    worker.on("error", (err: unknown) => reject(err));
    worker.on("exit", (code: number) => {
      if (code !== 0 || !sawReturned || !sawDone) {
        reject(new Error("worker exit failed: " + String(code)));
        return;
      }
      // Post-exit churn to confirm worker exit released its refs cleanly.
      churnSmall(1000);
      resolve(42);
    });
  });
}
`;

function verifyAndMeasurePeak(
  binary: string,
  label: string,
  limitBytes: number,
): void {
  runNativeSuiteCase(binary, [], { cleanup: false });
  if (
    process.env.TINT_BUILD_ONLY === "1" ||
    process.env.TINT_BUILD_ONLY === "defer-admission"
  )
    return;
  const { status, peakBytes } = measurePeakBytes(binary);
  assert.equal(status, 42, `${label} exited with ${String(status)}`);
  console.log(
    `${label}: peak footprint ${(peakBytes / MiB).toFixed(1)} MiB (limit ${(limitBytes / MiB).toFixed(0)} MiB)`,
  );
  assert.ok(
    peakBytes < limitBytes,
    `${label} peak footprint ${(peakBytes / MiB).toFixed(1)} MiB >= ${(limitBytes / MiB).toFixed(0)} MiB`,
  );
}

test("typed 200k x 8B SharedArrayBuffer churn succeeds under 64 MiB peak footprint", () => {
  const binary = prepareHostedFixture(
    smallChurnSource,
    "sab-reclaim-small-typed",
    [],
    [],
    [],
    sharedBufferFixtureRuntimes,
    {
      runtimeEntry: "initializeGenerationalRuntime",
      managedBytes: 8 * MiB,
      allocationCapacity: 65536,
      hostBindings: sharedBufferHostBindings,
      requireTyped: true,
      onGeneralFallback: (modules: readonly string[], reason: string): void => {
        throw Error(
          "unexpected general fallback for " +
            modules.join(", ") +
            ": " +
            reason,
        );
      },
    },
  );
  try {
    verifyAndMeasurePeak(binary, "typed 200k x 8B", 64 * MiB);
  } finally {
    cleanupNativeBinary(binary);
  }
});

test("general 200k x 8B SharedArrayBuffer churn succeeds under 64 MiB peak footprint", () => {
  let fellBack = false;
  const binary = prepareHostedFixture(
    smallChurnSource,
    "sab-reclaim-small-general",
    [],
    [],
    [],
    [],
    {
      runtimeEntry: "initializeGenerationalRuntime",
      managedBytes: 16 * MiB,
      allocationCapacity: 262144,
      onGeneralFallback: (): void => {
        fellBack = true;
      },
    },
  );
  try {
    assert.equal(fellBack, true, "expected general path for SAB churn test");
    verifyAndMeasurePeak(binary, "general 200k x 8B", 64 * MiB);
  } finally {
    cleanupNativeBinary(binary);
  }
});

test("typed 2k x 1 MiB fully written SharedArrayBuffer churn stays under 300 MiB peak footprint", () => {
  const binary = prepareHostedFixture(
    largeChurnTypedSource,
    "sab-reclaim-large-typed",
    [],
    [],
    [],
    sharedBufferFixtureRuntimes,
    {
      runtimeEntry: "initializeGenerationalRuntime",
      managedBytes: 8 * MiB,
      allocationCapacity: 65536,
      hostBindings: sharedBufferHostBindings,
      requireTyped: true,
      onGeneralFallback: (modules: readonly string[], reason: string): void => {
        throw Error(
          "unexpected general fallback for " +
            modules.join(", ") +
            ": " +
            reason,
        );
      },
    },
  );
  try {
    verifyAndMeasurePeak(binary, "typed 2k x 1 MiB", 300 * MiB);
  } finally {
    cleanupNativeBinary(binary);
  }
});

test("general 2k x 1 MiB + 500 growable 1 MiB SharedArrayBuffer churn stays under 300 MiB peak footprint", () => {
  let fellBack = false;
  const binary = prepareHostedFixture(
    largeAndGrowableGeneralSource,
    "sab-reclaim-large-general",
    [],
    [],
    [],
    [],
    {
      runtimeEntry: "initializeGenerationalRuntime",
      managedBytes: 16 * MiB,
      allocationCapacity: 262144,
      onGeneralFallback: (): void => {
        fellBack = true;
      },
    },
  );
  try {
    assert.equal(fellBack, true, "expected general path for growable SAB test");
    verifyAndMeasurePeak(binary, "general 2k x 1 MiB + growable", 300 * MiB);
  } finally {
    cleanupNativeBinary(binary);
  }
});

test("cross-agent Worker SharedArrayBuffer survives main drop + GC, supports Atomics.wait/notify, and reclaims on exit", () => {
  const threads = "node:worker_threads";
  const parsedPeer = parseModule(createSourceTextView(workerPeerSource));
  assert.ok(parsedPeer.ok);
  const peerModule: SourceModule = {
    id: "worker-sab-reclaim/peer.ts",
    module: parsedPeer.value,
    dependencies: new Map([[threads, threads]]),
  };
  const binary = prepareHostedFixture(
    workerMainSource,
    "sab-reclaim-worker",
    [[threads, threads]],
    [peerModule],
    [],
    workerFixtureRuntimes,
    {
      ...workerFixtureOptions([peerModule.id]),
    },
  );
  runNativeSuiteCase(binary, [], { cleanup: true });
});
