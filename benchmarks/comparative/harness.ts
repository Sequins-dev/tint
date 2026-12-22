/** Portable, zero-dependency, 100% public-API comparative benchmark harness.
 * Runs identically in Node.js (v22+/v24+ native TS stripping) and Tint native
 * binaries using only standard ECMAScript + `performance.now()` + `console.log`. */

export interface BenchCase {
  readonly name: string;
  readonly operations: number;
  readonly warmup?: number;
  readonly samples?: number;
  readonly run: () => string | number | Promise<string | number>;
}

export interface BenchSampleRecord {
  readonly group: string;
  readonly variant: string;
  readonly name: string;
  readonly operations: number;
  readonly checksum: string;
  readonly samplesMs: readonly number[];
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

export async function runBenchmarkGroup(
  group: string,
  variant: string,
  cases: readonly BenchCase[],
): Promise<void> {
  for (let i = 0; i < cases.length; i++) {
    const item = cases[i]!;
    const warmup = item.warmup ?? 2;
    const sampleCount = item.samples ?? 7;

    let expectedChecksum = "";
    for (let w = 0; w < warmup; w++) {
      const result = await item.run();
      const cs = String(result);
      if (w === 0) {
        expectedChecksum = cs;
      } else if (cs !== expectedChecksum) {
        throw new Error(
          `Non-deterministic checksum in ${group}/${item.name}: ${cs} !== ${expectedChecksum}`,
        );
      }
    }

    const samplesMs: number[] = [];
    for (let s = 0; s < sampleCount; s++) {
      const t0 = performance.now();
      const result = await item.run();
      const elapsed = performance.now() - t0;
      const cs = String(result);
      if (expectedChecksum.length === 0) {
        expectedChecksum = cs;
      } else if (cs !== expectedChecksum) {
        throw new Error(
          `Checksum drift in ${group}/${item.name} sample ${s}: ${cs} !== ${expectedChecksum}`,
        );
      }
      samplesMs.push(elapsed);
    }

    console.log(
      `BENCH_RESULT:{"group":${JSON.stringify(group)},"variant":${JSON.stringify(variant)},"name":${JSON.stringify(item.name)},"operations":${item.operations},"checksum":${JSON.stringify(expectedChecksum)},"samplesMs":[${samplesMs.join(",")}]}`,
    );
  }
}
