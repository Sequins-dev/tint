// Native LLDB semantic & edge-case tests for:
// 1. Multi-list NumberList loop versioning (dense dot/tri-sum, aliasing,
//    shorter/empty/holey/sparse secondary lists, c.push(a[i]+b[i]), NaN/-0,
//    mid-loop throws, nested loops, and in-loop mutation).
// 2. Multi-typed-array loop versioning (Float64Array dot/saxpy, Int32Array
//    pairwise ops, shorter secondary arrays, i+1 offsets, NaN/-0, empty).
// 3. Closure-argument specialization (foldBig with 3+ distinct env-free
//    lambdas, env-carrying closures with immutable & mutable captured state,
//    throwing callbacks, callback identity comparisons & storage, invariant
//    self-recursive helpers, and mixed known + unknown callers).
// Every case runs in Node for the reference result and natively under LLDB.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

process.env.TINT_GENERAL_FALLBACK = "0";
const { verifyHostedFixture } = await import("./hosted-fixture.ts");

const source = `function describeNum(v: number): string {
  if (v !== v) return "NaN";
  if (v === 0 && 1 / v < 0) return "-0";
  return String(v);
}

// --- Part 1: Multi-list number[] loops ---
function dotNum(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return s;
}

function triNum(a: number[], b: number[], c: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += (a[i] ?? 0) + (b[i] ?? 0) * 3 - (c[i] ?? 0) * 2;
  }
  return s;
}

function pushPairwise(a: number[], b: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < a.length; i++) {
    out.push((a[i] ?? 0) + (b[i] ?? 0));
  }
  return out;
}

function dotWithThrow(a: number[], b: number[], limit: number): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    if (i === limit) throw new Error("stop@" + String(i));
    s += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return s;
}

function nestedPairwise(a: number[], b: number[]): number {
  let s = 0;
  for (let r = 0; r < 3; r++) {
    for (let i = 0; i < a.length; i++) {
      s += (a[i] ?? 0) * (r + 1) + (b[i] ?? 0);
    }
  }
  return s;
}

function mutateSecondInLoop(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += (a[i] ?? 0) + (b[i] ?? 0);
    if (i < 4) b.push(i * 10);
  }
  return s;
}

function testMultiNumberLists(): string {
  const a: number[] = [1, 2, 3, 4, 5, 6, 7, 8];
  const b: number[] = [10, 20, 30, 40, 50, 60, 70, 80];
  const c: number[] = [2, 1, 2, 1, 2, 1, 2, 1];
  const shortB: number[] = [5, 6, 7];
  const empty: number[] = [];
  const holey: number[] = [];
  holey[0] = 3;
  holey[4] = 9;
  holey[7] = 11;
  const sparse: number[] = [];
  sparse[2] = 13;
  sparse[1000] = 17;

  const rDense = dotNum(a, b);
  const rTri = triNum(a, b, c);
  const rAlias = dotNum(a, a);
  const rShort = dotNum(a, shortB);
  const rEmptyA = dotNum(empty, b);
  const rEmptyB = dotNum(a, empty);
  const rHoley = dotNum(a, holey);
  const rSparse = dotNum(a, sparse);
  const pushed = pushPairwise(a, shortB);
  let pushedSum = 0;
  for (let i = 0; i < pushed.length; i++) pushedSum += (pushed[i] ?? 0) * (i + 1);

  // NaN and -0 edge cases.
  const nzA: number[] = [-0, 0, -0];
  const nzB: number[] = [0, -0, 1];
  let nzProd = -0;
  for (let i = 0; i < nzA.length; i++) {
    nzProd = (nzA[i] ?? 0) * (nzB[i] ?? 0);
  }
  const nanRes = dotNum([1, NaN, 3], [4, 5, 6]);

  // Mid-loop throw.
  let thrown = "none";
  try {
    dotWithThrow(a, b, 3);
  } catch (e) {
    thrown = e instanceof Error ? e.message : "other";
  }

  const rNested = nestedPairwise(a, shortB);
  const bMut: number[] = [1, 2];
  const rMut = mutateSecondInLoop(a, bMut);

  return [
    String(rDense),
    String(rTri),
    String(rAlias),
    String(rShort),
    String(rEmptyA),
    String(rEmptyB),
    String(rHoley),
    String(rSparse),
    String(pushedSum),
    describeNum(nzProd),
    describeNum(nanRes),
    thrown,
    String(rNested),
    String(rMut),
    String(bMut.length),
  ].join("|");
}

// --- Part 2: Multi-typed-array loops ---
function dotF64(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return s;
}

function saxpyF64(alpha: number, x: Float64Array, y: Float64Array): number {
  for (let i = 0; i < x.length; i++) {
    y[i] = alpha * (x[i] ?? 0) + (y[i] ?? 0);
  }
  let s = 0;
  for (let i = 0; i < y.length; i++) s += y[i] ?? 0;
  return s;
}

function offsetReadF64(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += (a[i] ?? 0) + (b[i + 1] ?? 100);
  }
  return s;
}

function pairI32(a: Int32Array, b: Int32Array, out: Int32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const v = ((a[i] ?? 0) * 3 + (b[i] ?? 0)) | 0;
    out[i] = v;
    s = (s + v) | 0;
  }
  return s;
}

function testMultiTypedArrays(): string {
  const a = new Float64Array(8);
  const b = new Float64Array(8);
  const shortB = new Float64Array(3);
  const longB = new Float64Array(9);
  for (let i = 0; i < 8; i++) {
    a[i] = i + 1;
    b[i] = (i + 1) * 0.5;
    longB[i] = i * 2;
  }
  longB[8] = 16;
  shortB[0] = 10;
  shortB[1] = 20;
  shortB[2] = 30;

  const rDot = dotF64(a, b);
  const rDotShort = dotF64(a, shortB);
  const rDotEmpty = dotF64(new Float64Array(0), b);
  const rDotEmptyB = dotF64(a, new Float64Array(0));

  const yFull = new Float64Array(8);
  for (let i = 0; i < 8; i++) yFull[i] = i;
  const rSaxpyFull = saxpyF64(2.5, a, yFull);

  const yShort = new Float64Array(3);
  yShort[0] = 1;
  yShort[1] = 2;
  yShort[2] = 3;
  const rSaxpyShort = saxpyF64(2.0, a, yShort);

  const rOffOk = offsetReadF64(a, longB);
  const rOffShort = offsetReadF64(a, b);

  // NaN and -0 in Float64Array
  const nz1 = new Float64Array(2);
  const nz2 = new Float64Array(2);
  nz1[0] = -0;
  nz1[1] = 0;
  nz2[0] = 1;
  nz2[1] = -0;
  let lastProd = 0;
  for (let i = 0; i < nz1.length; i++) lastProd = (nz1[i] ?? 0) * (nz2[i] ?? 0);
  const nanArr = new Float64Array(3);
  nanArr[0] = 1;
  nanArr[1] = NaN;
  nanArr[2] = 3;
  const rNan = dotF64(nanArr, shortB);

  const i1 = new Int32Array(6);
  const i2 = new Int32Array(6);
  const iOut = new Int32Array(6);
  const iOutShort = new Int32Array(2);
  for (let i = 0; i < 6; i++) {
    i1[i] = i - 2;
    i2[i] = i * 4;
  }
  const rI32Full = pairI32(i1, i2, iOut);
  const rI32Short = pairI32(i1, i2, iOutShort);

  return [
    String(rDot),
    String(rDotShort),
    String(rDotEmpty),
    String(rDotEmptyB),
    String(rSaxpyFull),
    String(rSaxpyShort),
    String(yShort[2] ?? -1),
    String(rOffOk),
    String(rOffShort),
    describeNum(lastProd),
    describeNum(rNan),
    String(rI32Full),
    String(rI32Short),
    String(iOutShort[1] ?? -1),
  ].join("|");
}

// --- Part 3: Closure-argument specialization ---
type Reducer = (acc: number, x: number) => number;
let storedCallback: Reducer | undefined = undefined;

// Intentionally too large to inline into callers so closure specialization triggers.
function foldBig(xs: number[], f: Reducer, init: number, ref: Reducer): number {
  let acc = init;
  let bonus = 0;
  if (f === ref) bonus += 7;
  storedCallback = f;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i] ?? 0;
    if (x < -1000000) acc -= 1;
    else if (x > 1000000) acc += 1;
    acc = f(acc, x);
    if ((i & 3) === 0) bonus += 1;
    else if ((i & 3) === 1) bonus += 2;
    else if ((i & 3) === 2) bonus += 3;
    else bonus += 4;
    if (acc > 1e12) acc = acc - 1e6;
    if (acc < -1e12) acc = acc + 1e6;
  }
  return acc + bonus;
}

// Self-recursive higher-order helper passing callback unchanged.
function foldRec(n: number, f: Reducer, acc: number): number {
  if (n <= 0) return acc;
  const next = f(acc, n);
  return foldRec(n - 1, f, next);
}

function testClosureSpecialization(): string {
  const xs: number[] = [];
  for (let i = 0; i < 32; i++) xs.push((i * 7 - 50) % 29);

  const addCb: Reducer = (a: number, x: number): number => a + x;
  const dblCb: Reducer = (a: number, x: number): number => a + x * 2;
  const maxCb: Reducer = (a: number, x: number): number => (a > x ? a : x);
  const subCb: Reducer = (a: number, x: number): number => a - x;

  // 4 distinct env-free lambdas + identity checks.
  const r1 = foldBig(xs, addCb, 0, addCb);
  const id1 = storedCallback === addCb ? "T" : "F";
  const r2 = foldBig(xs, dblCb, 1, addCb);
  const id2 = storedCallback === dblCb ? "T" : "F";
  const r3 = foldBig(xs, maxCb, -100, maxCb);
  const r4 = foldBig(xs, subCb, 10, addCb);

  // Environment-carrying closures with immutable & mutable captured state.
  let calls = 0;
  const scale = 3;
  const env1 = foldBig(
    xs,
    (a: number, x: number): number => {
      calls += 1;
      return a + x * scale + calls;
    },
    0,
    addCb,
  );
  let bias = 5;
  const env2 = foldBig(
    xs,
    (a: number, x: number): number => {
      bias = (bias + 2) & 31;
      return a + x - bias;
    },
    0,
    addCb,
  );

  // Abrupt completion (throw inside specialized callback).
  let caught = "none";
  try {
    foldBig(
      xs,
      (a: number, x: number): number => {
        if (x === -15) throw new Error("boom:" + String(a));
        return a + x;
      },
      0,
      addCb,
    );
  } catch (e) {
    caught = e instanceof Error ? e.message : "other";
  }

  // Self-recursive higher-order helper with distinct lambdas.
  const rec1 = foldRec(10, (a: number, x: number): number => a + x, 0);
  const rec2 = foldRec(10, (a: number, x: number): number => a + x * x, 0);
  let recCount = 0;
  const rec3 = foldRec(
    8,
    (a: number, x: number): number => {
      recCount += 1;
      return a + x + recCount;
    },
    1,
  );

  // Unknown/dynamic callback at a call site must keep generic callee working.
  const dynCb: Reducer = xs.length > 10 ? dblCb : addCb;
  const rDyn = foldBig(xs, dynCb, 2, dblCb);

  return [
    String(r1),
    id1,
    String(r2),
    id2,
    String(r3),
    String(r4),
    String(env1),
    String(calls),
    String(env2),
    String(bias),
    caught,
    String(rec1),
    String(rec2),
    String(rec3),
    String(recCount),
    String(rDyn),
  ].join("|");
}

export function trace(): string {
  return (
    testMultiNumberLists() +
    "##" +
    testMultiTypedArrays() +
    "##" +
    testClosureSpecialization()
  );
}
`;

async function expectedTrace(text: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "tint-5a-native-"));
  try {
    const file = join(dir, "fixture.ts");
    writeFileSync(file, text);
    const mod = (await import(pathToFileURL(file).href)) as {
      trace(): string;
    };
    return mod.trace();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("multi-list loop versioning and closure-argument specialization match Node natively under LLDB", async () => {
  const expected = await expectedTrace(source);
  verifyHostedFixture(
    source +
      `export function run(): number { return trace() === ${JSON.stringify(expected)} ? 42 : 1; }\n`,
    "loop-versioning-and-closure-spec",
    [],
    [],
    [],
    [],
    { requireTyped: true, managedBytes: 67108864, allocationCapacity: 1048576 },
  );
});
