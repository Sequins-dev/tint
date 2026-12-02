// Native semantic tests for branchless fcsel/csel select diamonds (including
// NaN, -0, +0, infinities, and 1-arm updates), narrowed non-null reference
// reads, scalar-replaced closure environments with promoted mutable cells,
// inlined number-list pushes, and loop-invariant reference-list length caching
// (including verifying mutation inside a loop is still observed).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

process.env.TINT_GENERAL_FALLBACK = "0";
const { verifyHostedFixture } = await import("./hosted-fixture.ts");

const source = `interface Point {
  readonly x: number;
  readonly y: number;
}
function clamp(value: number, low: number, high: number): number {
  if (value < low) return low;
  if (value > high) return high;
  return value;
}
function clampHighOnly(value: number): number {
  let out = value;
  if (out > 64) out = 64;
  return out;
}
function clampLowOnly(value: number): number {
  let out = value;
  if (out < -64) out = -64;
  return out;
}
function describeNumber(v: number): string {
  if (v !== v) return "NaN";
  if (v === 0 && 1 / v < 0) return "-0";
  return String(v);
}
function testSelectEdges(): string {
  const inputs: number[] = [
    -Infinity,
    -100,
    -64,
    -0.5,
    -0,
    0,
    0.5,
    64,
    100,
    Infinity,
    NaN,
  ];
  let out = "";
  for (let i = 0; i < inputs.length; i++) {
    const v = inputs[i] ?? 0;
    const c = clamp(v, -64, 64);
    const ch = clampHighOnly(v);
    const cl = clampLowOnly(v);
    const negZeroSelect = v === 0 ? -0 : 0;
    const flag = v > 0 ? true : false;
    out +=
      describeNumber(c) +
      "," +
      describeNumber(ch) +
      "," +
      describeNumber(cl) +
      "," +
      describeNumber(negZeroSelect) +
      "," +
      (flag ? "T" : "F") +
      ";";
  }
  return out;
}
function makeCounter(step: number): () => number {
  let count = 0;
  return (): number => {
    count += step;
    return count;
  };
}
function testClosuresAndPipelines(): string {
  let sum = 0;
  const seed: number[] = [];
  for (let i = 0; i < 20; i++) seed.push(i - 5);
  for (let r = 0; r < 12; r++) {
    const step = (r & 7) + 1;
    const next = makeCounter(step);
    for (let i = 0; i < 16; i++) sum = (sum + next()) | 0;
    const factor = (r % 5) + 1;
    const mapped = seed
      .map((n: number): number => n * factor + 1)
      .filter((n: number): boolean => (n & 1) === 0);
    for (let i = 0; i < mapped.length; i++) sum = (sum + (mapped[i] ?? 0)) | 0;
  }
  return String(sum);
}
function testListLengthAndNullChecks(): string {
  const points: Point[] = [];
  for (let i = 0; i < 16; i++) points.push({ x: i * 2 - 5, y: i % 5 });
  // Read-only loop: length and root vector stay invariant.
  let roSum = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    if (a === undefined || b === undefined) throw "missing";
    roSum += a.x * b.x + a.y * b.y + (b.x * 3 - b.y);
  }
  // Mutating loop: pushing inside the loop must update length on every iteration!
  let rwSum = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p === undefined) throw "missing";
    rwSum += p.x + p.y;
    if (i < 4) points.push({ x: i + 100, y: 1 });
  }
  // Throw path when an element really is undefined.
  let caught = "none";
  try {
    const a = points[999];
    if (a === undefined) throw "caught-undef";
    caught = String(a.x);
  } catch (e) {
    caught = typeof e === "string" ? e : "other";
  }
  return String(roSum) + ":" + String(rwSum) + ":" + String(points.length) + ":" + caught;
}
function testOptionalStringSelect(): string {
  const literals = new Map<number, string>();
  literals.set(1, "");
  literals.set(2, "complete");
  literals.set(3, "left");
  const leftKeys: number[] = [99, 99, 3, 3, 99];
  const rightKeys: number[] = [1, 2, 99, 2, 98];
  let out = "";
  for (let i = 0; i < leftKeys.length; i++) {
    const left = literals.get(leftKeys[i] ?? 0),
      right = literals.get(rightKeys[i] ?? 0),
      chosen = right ?? left;
    out += (chosen === undefined ? "<none>" : "[" + chosen + "]") + ";";
  }
  return out;
}
interface NonNullPoint {
  readonly x: number;
}
interface NonNullLeaf {
  readonly c: number;
}
interface NonNullMid {
  readonly b: NonNullLeaf | undefined;
}
interface NonNullRoot {
  readonly a: NonNullMid | null;
}
type NonNullShape =
  | { readonly kind: "sq"; readonly s: number }
  | { readonly kind: "rc"; readonly w: number; readonly h: number };
function readNonNullPoint(p: NonNullPoint): number {
  return p.x * 2;
}
function testNonNullAssertions(): string {
  const ps: NonNullPoint[] = [{ x: 3 }, { x: 7 }];
  let sum = 0;
  for (let i = 0; i < ps.length; i++) sum += readNonNullPoint(ps[i]!);
  const annotated: NonNullPoint = ps[1]!;
  const openPresent = ps[0]!;
  const openAbsent = ps[9]!;
  const openAbsentFlag =
    String(openAbsent === undefined) + ":" + typeof openAbsent;
  let fieldMiss = "no";
  try {
    sum += openAbsent.x;
  } catch (e) {
    fieldMiss = e instanceof TypeError ? "TypeError" : "other";
  }
  const ta = new Int32Array(3);
  ta[0] = 5;
  ta[1] = 11;
  ta[2] = 13;
  let h = 1;
  for (let i = 0; i < ta.length; i++) h = (Math.imul(h, 31) + ta[i]!) | 0;
  const taOpenAbsent = ta[9]!;
  const taAbsentFlag = String(taOpenAbsent === undefined);
  const root: NonNullRoot | undefined = { a: { b: { c: 19 } } };
  const nested = root!.a!.b!.c;
  const maybeNull: NonNullPoint | null = ps[0]!;
  const nullVal: NonNullPoint | null = null;
  const openNull = nullVal!;
  const openNullFlag = String(openNull === null);
  const shapes: NonNullShape[] = [
    { kind: "sq", s: 4 },
    { kind: "rc", w: 3, h: 5 },
  ];
  let shapeSum = 0;
  for (let i = 0; i < shapes.length; i++) {
    const sh = shapes[i]!;
    shapeSum += sh.kind === "sq" ? sh.s * sh.s : sh.w * sh.h;
  }
  const cb: ((v: number) => number) | undefined = (v: number): number => v + 1;
  const str: string | undefined = "abcd";
  return (
    String(sum) +
    "," +
    String(annotated.x) +
    "," +
    String(openPresent.x) +
    "," +
    openAbsentFlag +
    "," +
    fieldMiss +
    "," +
    String(h) +
    "," +
    taAbsentFlag +
    "," +
    String(nested) +
    "," +
    String(maybeNull!.x) +
    "," +
    openNullFlag +
    "," +
    String(shapeSum) +
    "," +
    String(cb!(41)) +
    "," +
    String(str!.length)
  );
}
export function trace(): string {
  return (
    testSelectEdges() +
    "|" +
    testClosuresAndPipelines() +
    "|" +
    testListLengthAndNullChecks() +
    "|" +
    testOptionalStringSelect() +
    "|" +
    testNonNullAssertions()
  );
}
`;

const nonNullContractCheck = `
function acceptPointWithOrder(p: NonNullPoint, side: number): number {
  return side;
}
function acceptNumber(n: number): number {
  return n;
}
function checkNonNullContracts(): boolean {
  const ps: NonNullPoint[] = [{ x: 1 }];
  let order = "";
  let caughtParam = false;
  try {
    acceptPointWithOrder(ps[5]!, (order += "arg2", 1));
  } catch (e) {
    caughtParam = e instanceof TypeError;
  }
  const ta = new Int32Array(1);
  ta[0] = 10;
  let caughtNum = false;
  try {
    acceptNumber(ta[5]!);
  } catch (e) {
    caughtNum = e instanceof TypeError;
  }
  const nullPoint: NonNullPoint | null = null;
  let caughtNull = false;
  try {
    const strict: NonNullPoint = nullPoint!;
    if (strict.x === -1) return false;
  } catch (e) {
    caughtNull = e instanceof TypeError;
  }
  return order === "arg2" && caughtParam && caughtNum && caughtNull;
}
`;

async function expectedTrace(text: string): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), "tint-select-closures-"));
  try {
    const file = join(directory, "fixture.ts");
    writeFileSync(file, text);
    const module = (await import(pathToFileURL(file).href)) as {
      trace(): string;
    };
    return module.trace();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("select diamonds, narrowed non-null reads, promoted closure cells and list lengths match ECMAScript", async () => {
  const expected = await expectedTrace(source);
  verifyHostedFixture(
    source +
      nonNullContractCheck +
      `export function run(): number { return trace() === ${JSON.stringify(expected)} && checkNonNullContracts() ? 42 : 1; }\n`,
    "select-and-closures",
    [],
    [],
    [],
    [],
    { requireTyped: true, managedBytes: 67108864, allocationCapacity: 1048576 },
  );
});
