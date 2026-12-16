/** Strictly typed, synchronous comparative benchmark harness.
 * Stays 100% inside Tint's typed AOT pipeline (no async functions, no dynamic
 * JSON serialization) while running identically in Node.js. */

export interface SyncBenchCase {
  readonly name: string;
  readonly operations: number;
  readonly warmup: number;
  readonly samples: number;
  readonly run: () => number;
}

export function hashMix(h: number, v: number): number {
  let x = (h ^ (v | 0)) >>> 0;
  x = Math.imul(x, 0x01000193) >>> 0;
  return x;
}

export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h = hashMix(h, s.charCodeAt(i));
  }
  return h >>> 0;
}

function formatNumberArray(values: readonly number[]): string {
  let out = "[";
  for (let i = 0; i < values.length; i++) {
    if (i > 0) out += ",";
    const v = values[i];
    out += v === undefined ? "0" : String(v);
  }
  return out + "]";
}

export function runSyncBenchmarkGroup(
  group: string,
  variant: string,
  cases: readonly SyncBenchCase[],
): void {
  for (let i = 0; i < cases.length; i++) {
    const item = cases[i];
    if (item === undefined) continue;
    let expected = 0;
    let hasExpected = false;
    for (let w = 0; w < item.warmup; w++) {
      const value = item.run();
      if (!hasExpected) {
        expected = value;
        hasExpected = true;
      } else if (value !== expected) {
        throw new Error("Non-deterministic checksum in " + item.name);
      }
    }
    const samplesMs: number[] = [];
    for (let s = 0; s < item.samples; s++) {
      const t0 = Date.now();
      const value = item.run();
      const elapsed = Date.now() - t0;
      if (!hasExpected) {
        expected = value;
        hasExpected = true;
      } else if (value !== expected) {
        throw new Error("Checksum drift in " + item.name);
      }
      samplesMs.push(elapsed);
    }
    console.log(
      'BENCH_RESULT:{"group":"' +
        group +
        '","variant":"' +
        variant +
        '","name":"' +
        item.name +
        '","operations":' +
        String(item.operations) +
        ',"checksum":"' +
        String(expected) +
        '","samplesMs":' +
        formatNumberArray(samplesMs) +
        "}",
    );
  }
}
