import { makeAccumulator, type Point } from "./records.ts";

interface NodeBox {
  readonly label: string;
  readonly weight: number;
  readonly next: NodeBox | undefined;
}

function checkedStep(value: number): number {
  if (value % 5 === 0) throw "skip-multiple";
  return value * 3 + 1;
}

export function runGraphCheck(): number {
  const weights = new Map<string, number>();
  const seen = new Set<string>();
  const labels: string[] = ["alpha", "beta", "gamma", "delta", "epsilon"];
  for (let i = 0; i < labels.length; i++) {
    const name = labels[i];
    if (name === undefined) continue;
    weights.set(name, (i + 1) * 17);
    seen.add(name);
  }
  let mapTotal = 0;
  for (const name of seen) {
    const w = weights.get(name);
    if (w !== undefined) mapTotal += w;
  }

  const counters = new Uint32Array(16);
  const metrics = new Float64Array(16);
  for (let i = 0; i < counters.length; i++) {
    counters[i] = (i * 13 + 7) & 0xff;
    metrics[i] = (counters[i] ?? 0) * 1.5;
  }
  let typedTotal = 0;
  for (let i = 0; i < metrics.length; i++) {
    typedTotal += Math.floor(metrics[i] ?? 0);
  }

  let cleanupCount = 0;
  let caughtCount = 0;
  let stepSum = 0;
  for (let i = 1; i <= 15; i++) {
    try {
      stepSum += checkedStep(i);
    } catch (_error) {
      caughtCount++;
    } finally {
      cleanupCount++;
    }
  }
  if (cleanupCount !== 15 || caughtCount !== 3) return -1;

  // Deterministic GC churn with surviving linked boxes.
  let survivors: NodeBox | undefined = undefined;
  let churnSum = 0;
  for (let round = 0; round < 60; round++) {
    const scratch: Point[] = [];
    for (let j = 0; j < 64; j++) {
      scratch.push({ x: round + j, y: j * 2 });
    }
    const last = scratch[scratch.length - 1];
    if (last !== undefined) churnSum += last.x + last.y;
    if (round % 10 === 0) {
      survivors = {
        label: "s-" + String(round),
        weight: round + 1,
        next: survivors,
      };
    }
  }
  let survivorWeight = 0;
  let cursor = survivors;
  while (cursor !== undefined) {
    survivorWeight += cursor.weight + cursor.label.length;
    cursor = cursor.next;
  }

  const acc = makeAccumulator(mapTotal);
  acc(typedTotal);
  acc(stepSum);
  acc(churnSum);
  return acc(survivorWeight);
}
