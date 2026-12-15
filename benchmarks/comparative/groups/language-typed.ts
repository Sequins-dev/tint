import { hashMix, runSyncBenchmarkGroup } from "../harness-sync.ts";

/** Strictly public-API, explicitly typed TypeScript compute kernels.
 * Executed identically in Node.js and Tint (typed AOT path) with exact
 * checksum equivalence checks. */

function fib(n: number): number {
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
}

function sieveCount(limit: number): number {
  const flags = new Uint8Array(limit + 1);
  let count = 0;
  for (let p = 2; p <= limit; p++) {
    if (flags[p] === 0) {
      count++;
      for (let m = p * p; m <= limit; m += p) {
        flags[m] = 1;
      }
    }
  }
  return count;
}

class Point3D {
  x: number;
  y: number;
  z: number;
  constructor(x: number, y: number, z: number) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  dot(other: Point3D): number {
    return this.x * other.x + this.y * other.y + this.z * other.z;
  }
}

function numericLoopKernel(iterations: number): number {
  let acc = 1;
  for (let i = 1; i <= iterations; i++) {
    acc = (acc + ((i * 7) ^ (i >>> 2))) | 0;
  }
  return acc >>> 0;
}

function denseArrayKernel(size: number, repeats: number): number {
  const arr: { value: number }[] = [];
  for (let i = 0; i < size; i++) arr.push({ value: (i * 13 + 7) & 0xffff });
  let sum = 0;
  for (let r = 0; r < repeats; r++) {
    for (let i = 0; i < arr.length; i++) {
      const item = arr[i];
      if (item !== undefined) sum = (sum + item.value) | 0;
    }
  }
  return sum >>> 0;
}

function classAllocAndMethodKernel(count: number): number {
  let acc = 0;
  const origin = new Point3D(1, 2, 3);
  for (let i = 0; i < count; i++) {
    const p = new Point3D(i & 63, (i >> 2) & 63, (i >> 4) & 63);
    acc = (acc + p.dot(origin)) | 0;
  }
  return acc >>> 0;
}

function typedArrayConvolutionKernel(size: number, passes: number): number {
  const src = new Float64Array(size);
  const dst = new Float64Array(size);
  for (let i = 0; i < size; i++) src[i] = (i % 97) * 0.25;
  for (let p = 0; p < passes; p++) {
    for (let i = 1; i < size - 1; i++) {
      const a = src[i - 1] ?? 0;
      const b = src[i] ?? 0;
      const c = src[i + 1] ?? 0;
      dst[i] = a * 0.25 + b * 0.5 + c * 0.25;
    }
    for (let i = 1; i < size - 1; i++) src[i] = dst[i] ?? 0;
  }
  let sum = 0;
  for (let i = 0; i < size; i++) sum += src[i] ?? 0;
  return Math.round(sum * 1000);
}

function mapSetKernel(size: number): number {
  const map = new Map<number, number>();
  const set = new Set<number>();
  for (let i = 0; i < size; i++) {
    const k = (i * 2654435761) >>> 0;
    map.set(k & 0x3fff, i);
    set.add(k & 0x1fff);
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < size; i++) {
    const v = map.get(i & 0x3fff);
    if (v !== undefined) h = hashMix(h, v);
    if (set.has(i & 0x1fff)) h = hashMix(h, i);
  }
  return (h ^ map.size ^ set.size) >>> 0;
}

function sieveRepeat(limit: number, repeats: number): number {
  let acc = 0;
  for (let r = 0; r < repeats; r++) {
    acc = (acc + sieveCount(limit)) | 0;
  }
  return acc >>> 0;
}

function mapSetRepeat(size: number, repeats: number): number {
  let acc = 0;
  for (let r = 0; r < repeats; r++) {
    acc = hashMix(acc, mapSetKernel(size));
  }
  return acc >>> 0;
}

runSyncBenchmarkGroup("language", "typed", [
  {
    name: "recursion-fib-32",
    operations: 1,
    warmup: 2,
    samples: 7,
    run: (): number => fib(32),
  },
  {
    name: "numeric-loop-20m",
    operations: 20_000_000,
    warmup: 2,
    samples: 7,
    run: (): number => numericLoopKernel(20_000_000),
  },
  {
    name: "prime-sieve-100k-x40",
    operations: 4_000_000,
    warmup: 2,
    samples: 7,
    run: (): number => sieveRepeat(100_000, 40),
  },
  {
    name: "dense-object-array-read",
    operations: 4096 * 256,
    warmup: 2,
    samples: 7,
    run: (): number => denseArrayKernel(4096, 256),
  },
  {
    name: "class-alloc-and-dot-2m",
    operations: 2_000_000,
    warmup: 2,
    samples: 7,
    run: (): number => classAllocAndMethodKernel(2_000_000),
  },
  {
    name: "typed-array-convolution",
    operations: 4096 * 500,
    warmup: 2,
    samples: 7,
    run: (): number => typedArrayConvolutionKernel(4096, 500),
  },
  {
    name: "map-set-ops-20k-x15",
    operations: 300_000,
    warmup: 2,
    samples: 7,
    run: (): number => mapSetRepeat(20_000, 15),
  },
]);
