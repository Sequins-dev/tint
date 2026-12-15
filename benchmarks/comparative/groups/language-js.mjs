import { hashMix, runSyncBenchmarkGroup } from "../harness-sync.ts";

/** Untyped JavaScript twin of `language-typed.ts` so the weekly scorecard
 * compares Node.js vs. Tint (untyped JS) vs. Tint (typed TS) on identical
 * kernels with exact checksum equivalence. */

function fib(n) {
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
}

function sieveCount(limit) {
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
  constructor(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  dot(other) {
    return this.x * other.x + this.y * other.y + this.z * other.z;
  }
}

function numericLoopKernel(iterations) {
  let acc = 1;
  for (let i = 1; i <= iterations; i++) {
    acc = (acc + ((i * 7) ^ (i >>> 2))) | 0;
  }
  return acc >>> 0;
}

function denseArrayKernel(size, repeats) {
  const arr = [];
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

function classAllocAndMethodKernel(count) {
  let acc = 0;
  const origin = new Point3D(1, 2, 3);
  for (let i = 0; i < count; i++) {
    const p = new Point3D(i & 63, (i >> 2) & 63, (i >> 4) & 63);
    acc = (acc + p.dot(origin)) | 0;
  }
  return acc >>> 0;
}

function typedArrayConvolutionKernel(size, passes) {
  const src = new Float64Array(size);
  const dst = new Float64Array(size);
  for (let i = 0; i < size; i++) src[i] = (i % 97) * 0.25;
  for (let p = 0; p < passes; p++) {
    for (let i = 1; i < size - 1; i++) {
      dst[i] = src[i - 1] * 0.25 + src[i] * 0.5 + src[i + 1] * 0.25;
    }
    for (let i = 1; i < size - 1; i++) src[i] = dst[i];
  }
  let sum = 0;
  for (let i = 0; i < size; i++) sum += src[i];
  return Math.round(sum * 1000);
}

function mapSetKernel(size) {
  const map = new Map();
  const set = new Set();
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

function sieveRepeat(limit, repeats) {
  let acc = 0;
  for (let r = 0; r < repeats; r++) {
    acc = (acc + sieveCount(limit)) | 0;
  }
  return acc >>> 0;
}

function mapSetRepeat(size, repeats) {
  let acc = 0;
  for (let r = 0; r < repeats; r++) {
    acc = hashMix(acc, mapSetKernel(size));
  }
  return acc >>> 0;
}

runSyncBenchmarkGroup("language", "untyped", [
  {
    name: "recursion-fib-32",
    operations: 1,
    warmup: 2,
    samples: 7,
    run: () => fib(32),
  },
  {
    name: "numeric-loop-20m",
    operations: 20_000_000,
    warmup: 2,
    samples: 7,
    run: () => numericLoopKernel(20_000_000),
  },
  {
    name: "prime-sieve-100k-x40",
    operations: 4_000_000,
    warmup: 2,
    samples: 7,
    run: () => sieveRepeat(100_000, 40),
  },
  {
    name: "dense-object-array-read",
    operations: 4096 * 256,
    warmup: 2,
    samples: 7,
    run: () => denseArrayKernel(4096, 256),
  },
  {
    name: "class-alloc-and-dot-2m",
    operations: 2_000_000,
    warmup: 2,
    samples: 7,
    run: () => classAllocAndMethodKernel(2_000_000),
  },
  {
    name: "typed-array-convolution",
    operations: 4096 * 500,
    warmup: 2,
    samples: 7,
    run: () => typedArrayConvolutionKernel(4096, 500),
  },
  {
    name: "map-set-ops-20k-x15",
    operations: 300_000,
    warmup: 2,
    samples: 7,
    run: () => mapSetRepeat(20_000, 15),
  },
]);
