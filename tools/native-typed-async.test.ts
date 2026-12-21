// Typed async function, await, and for-await lowering on the typed path
// (requireTyped: true — zero general fallback).
// Verified against Node.js for exact semantic parity and executed natively under LLDB.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { verifyHostedFixture } from "./hosted-fixture.ts";

async function runInNode(source: string): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), "tint-typed-async-node-"));
  try {
    const file = join(dir, "fixture.ts");
    writeFileSync(file, source, "utf8");
    const mod = (await import(pathToFileURL(file).href)) as {
      runAsync: () => Promise<number>;
    };
    return await mod.runAsync();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const typedAsyncCoreSource = `
async function zeroAwaitAdd(a: number, b: number): Promise<number> {
  return a + b;
}

async function zeroAwaitThrow(): Promise<number> {
  throw new Error("boom-sync");
}

async function delayValue(v: number): Promise<number> {
  const x = await Promise.resolve(v);
  return x * 2;
}

async function multiAwaitLocals(n: number): Promise<number> {
  let sum: number = 0;
  for (let i = 0; i < n; i++) {
    sum += i;
  }
  const a = await delayValue(sum);
  const b = await Promise.resolve(a + 7);
  const c = await 3;
  return a + b + c;
}

async function controlFlowAsync(flag: boolean): Promise<number> {
  let total: number = 0;
  if (flag) {
    total += await Promise.resolve(10);
  } else {
    total += await Promise.resolve(100);
  }
  let i: number = 0;
  while (i < 4) {
    total += await Promise.resolve(i);
    i++;
  }
  for (let j = 1; j <= 3; j++) {
    if (j === 2) continue;
    total += await Promise.resolve(j * 10);
  }
  let k: number = 0;
  do {
    total += await Promise.resolve(1);
    k++;
  } while (k < 2);
  switch (await Promise.resolve(2)) {
    case 1:
      total += await Promise.resolve(1000);
      break;
    case 2:
      total += await Promise.resolve(5);
      break;
    default:
      total += 9999;
  }
  return total;
}

async function subExpressionsAsync(): Promise<number> {
  const add = (x: number, y: number): number => x + y;
  const s1 = (await Promise.resolve(10)) + (await Promise.resolve(20));
  const s2 = add(await Promise.resolve(3), await Promise.resolve(4));
  const s3 = (await Promise.resolve(true))
    ? await Promise.resolve(5)
    : await Promise.resolve(99);
  const s4 = (await Promise.resolve(false))
    ? await Promise.resolve(99)
    : await Promise.resolve(6);
  const s5 = (await Promise.resolve(true)) && (await Promise.resolve(7));
  const s6 = (await Promise.resolve(false)) || (await Promise.resolve(8));
  return (
    s1 +
    s2 +
    s3 +
    s4 +
    (typeof s5 === "number" ? s5 : 0) +
    (typeof s6 === "number" ? s6 : 0)
  );
}

async function tryCatchFinallyAsync(): Promise<number> {
  let log: number = 0;
  try {
    await Promise.resolve(1);
    log += 1;
    await Promise.reject(new Error("rejected-await"));
    log += 1000;
  } catch (e) {
    log += 10;
    await Promise.resolve(2);
    log += 20;
  } finally {
    await Promise.resolve(3);
    log += 100;
  }

  // Catch synchronous throw from zero-await async function
  let caughtSync = false;
  try {
    await zeroAwaitThrow();
  } catch (e) {
    caughtSync = true;
  }
  if (!caughtSync) return -1;

  // Return inside try with async finally
  const inner = async (): Promise<number> => {
    try {
      const v = await Promise.resolve(7);
      return v;
    } finally {
      await Promise.resolve(0);
      log += 200;
    }
  };
  const r = await inner();
  return log + r;
}

async function arrowsAndFnExprs(): Promise<number> {
  const arrowExpr = async (x: number): Promise<number> =>
    (await Promise.resolve(x)) + 1;
  const arrowBlock = async (x: number): Promise<number> => {
    const doubled = await Promise.resolve(x * 2);
    return doubled + 3;
  };
  const fnExpr = async function (x: number): Promise<number> {
    return (await Promise.resolve(x)) * 3;
  };
  const a = await arrowExpr(5);
  const b = await arrowBlock(4);
  const c = await fnExpr(2);
  return a + b + c;
}

async function forAwaitBasic(): Promise<number> {
  const items: Promise<number>[] = [
    Promise.resolve(10),
    Promise.resolve(20),
    Promise.resolve(30),
  ];
  let total: number = 0;
  for await (const x of items) {
    total += x;
  }
  return total;
}

export async function runAsync(): Promise<number> {
  if ((await zeroAwaitAdd(19, 23)) !== 42) return 1;
  // multiAwaitLocals(5): sum = 0+1+2+3+4 = 10, a = 20, b = 27, c = 3 -> 50
  if ((await multiAwaitLocals(5)) !== 50) return 2;
  // controlFlowAsync(true): 10 + (0+1+2+3=6) + (10+30=40) + 2 + 5 = 63
  if ((await controlFlowAsync(true)) !== 63) return 3;
  // subExpressionsAsync: 30 + 7 + 5 + 6 + 7 + 8 = 63
  if ((await subExpressionsAsync()) !== 63) return 4;
  // tryCatchFinallyAsync: 1 + 10 + 20 + 100 + 200 + 7 = 338
  if ((await tryCatchFinallyAsync()) !== 338) return 5;
  // arrowsAndFnExprs: 6 + 11 + 6 = 23
  if ((await arrowsAndFnExprs()) !== 23) return 6;
  // forAwaitBasic: 10 + 20 + 30 = 60
  if ((await forAwaitBasic()) !== 60) return 7;
  return 42;
}

export function run(): number {
  runAsync().then(
    (v: unknown): void => {
      if ((v as number) !== 42) throw new Error("BAD_CODE:" + String(v));
    },
    (): void => {
      throw new Error("UNEXPECTED_REJECTION");
    },
  );
  queueMicrotask((): void => {});
  return 42;
}
`;

export const typedAsyncClassSource = `
class AsyncCounter {
  base: number;
  constructor(base: number) {
    this.base = base;
  }
  async syncAdd(delta: number): Promise<number> {
    return this.base + delta;
  }
  async suspendAdd(delta: number): Promise<number> {
    const x = await Promise.resolve(this.base);
    const y = await Promise.resolve(delta);
    return x + y + this.base;
  }
}

export async function runAsync(): Promise<number> {
  const counter = new AsyncCounter(10);
  const a = await counter.syncAdd(5);
  const b = await counter.suspendAdd(7);
  return a + b;
}

export function run(): number {
  const counter = new AsyncCounter(10);
  const p1 = counter.syncAdd(5);
  const p2 = counter.suspendAdd(7);
  if (typeof p1 !== "object" || typeof p2 !== "object") return 1;
  return 42;
}
`;

test("typed async functions, await, try/catch/finally, arrows, and for-await match Node natively", async () => {
  assert.equal(await runInNode(typedAsyncCoreSource), 42);
  verifyHostedFixture(
    typedAsyncCoreSource,
    "typed-async-core",
    [],
    [],
    [],
    [],
    {
      requireTyped: true,
      nodeEventLoop: true,
      managedBytes: 67108864,
      allocationCapacity: 1048576,
    },
  );
});

test("typed async class methods (zero-await and suspending with this) compile and run natively", async () => {
  assert.equal(await runInNode(typedAsyncClassSource), 42);
  verifyHostedFixture(
    typedAsyncClassSource,
    "typed-async-class",
    [],
    [],
    [],
    [],
    {
      requireTyped: true,
      managedBytes: 16777216,
      allocationCapacity: 262144,
    },
  );
});
