// Exercises descriptor-based discriminated union dispatch in native code
// (TINT_GENERAL_FALLBACK=0, LLDB, compared with Node):
// - distinct-layout switches (small 3-case chain and 6-case jump table)
// - fallthrough, default (end and middle), duplicate case labels
// - if/else chains on === and !== (both operand orders + boolean values)
// - class instance members in a discriminated union
// - discriminated union values crossing to untyped code (views) and back
// - invalid kind write through a JS record view throwing TypeError
// - mixed and shared-layout unions retaining string dispatch semantics
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

process.env.TINT_GENERAL_FALLBACK = "0";
const { verifyHostedFixture } = await import("./hosted-fixture.ts");

const source = `type Shape3 =
  | { kind: "circle"; r: number }
  | { kind: "rect"; w: number; h: number }
  | { kind: "tri"; b: number; h: number };

type Shape6 =
  | { kind: "k0"; a: number }
  | { kind: "k1"; a: number; b: number }
  | { kind: "k2"; a: number; b: number; c: number }
  | { kind: "k3"; x: number; label: string }
  | { kind: "k4"; flag: boolean; n: number }
  | { kind: "k5"; p: number; q: number; r: number; s: number };

class ClassCircle {
  readonly kind: "cc" = "cc";
  r: number;
  constructor(r: number) {
    this.r = r;
  }
}

class ClassRect {
  readonly kind: "cr" = "cr";
  w: number;
  h: number;
  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
  }
}

type ClassShape = ClassCircle | ClassRect;

type MixedUnion =
  | { kind: "a" | "b"; x: number }
  | { kind: "c"; x: number };

type SharedLayout =
  | { kind: "left"; v: number }
  | { kind: "right"; v: number };

function area3(s: Shape3): number {
  switch (s.kind) {
    case "circle":
      return 3 * s.r * s.r;
    case "rect":
      return s.w * s.h;
    case "tri":
      return 0.5 * s.b * s.h;
  }
}

function eval6(s: Shape6): number {
  switch (s.kind) {
    case "k0":
      return s.a * 2;
    case "k1":
      return s.a + s.b * 3;
    case "k2":
      return s.a + s.b + s.c;
    case "k3":
      return s.x + s.label.length * 7;
    case "k4":
      return s.flag ? s.n + 100 : s.n;
    case "k5":
      return s.p + s.q + s.r + s.s;
  }
}

function fallthroughAndDuplicate(s: Shape3): number {
  let acc = 0;
  switch (s.kind) {
    case "circle":
      acc += s.r;
    case "rect":
      acc += 10;
      break;
    default:
      acc += 100;
      break;
    case "circle":
      acc += 9999;
      break;
  }
  return acc;
}

function middleDefault(s: Shape6): number {
  let acc = 0;
  switch (s.kind) {
    case "k0":
      return s.a + 1;
    default:
      acc += 50;
    case "k2":
      acc += 5;
      break;
    case "k1":
      return s.b + 2;
  }
  return acc;
}

function ifElseChain(s: Shape3): number {
  const isCircle = s.kind === "circle";
  if (isCircle) return s.kind === "circle" ? s.r * 11 : -1;
  if ("rect" !== s.kind) {
    return s.kind === "tri" ? s.b + s.h : -2;
  }
  return s.w * 13 + s.h;
}

function classArea(c: ClassShape): number {
  switch (c.kind) {
    case "cc":
      return c.r * c.r;
    case "cr":
      return c.w * c.h;
  }
}

function handleMixed(m: MixedUnion): number {
  switch (m.kind) {
    case "a":
      return m.x + 1;
    case "b":
      return m.x + 2;
    case "c":
      return m.x + 3;
    default:
      return 0;
  }
}

function handleShared(u: SharedLayout): number {
  switch (u.kind) {
    case "left":
      return u.v * 2;
    case "right":
      return u.v * 3;
  }
}

function untypedRoundTrip(x: unknown): unknown {
  return x;
}

function mutateViewKind(x: unknown): boolean {
  try {
    (x as { kind: string }).kind = "rect";
    return false;
  } catch (e) {
    return e instanceof TypeError;
  }
}

export function checksum(): number {
  let total = 0;
  const shapes3: Shape3[] = [
    { kind: "circle", r: 4 },
    { kind: "rect", w: 3, h: 5 },
    { kind: "tri", b: 6, h: 4 },
  ];
  for (let i = 0; i < shapes3.length; i++) {
    const s = shapes3[i];
    if (s !== undefined) {
      total += area3(s);
      total += fallthroughAndDuplicate(s);
      total += ifElseChain(s);
    }
  }

  const shapes6: Shape6[] = [
    { kind: "k0", a: 5 },
    { kind: "k1", a: 2, b: 3 },
    { kind: "k2", a: 1, b: 2, c: 3 },
    { kind: "k3", x: 4, label: "hello" },
    { kind: "k4", flag: true, n: 7 },
    { kind: "k5", p: 1, q: 2, r: 3, s: 4 },
  ];
  for (let i = 0; i < shapes6.length; i++) {
    const s = shapes6[i];
    if (s !== undefined) {
      total += eval6(s);
      total += middleDefault(s);
    }
  }

  const classes: ClassShape[] = [new ClassCircle(5), new ClassRect(4, 6)];
  for (let i = 0; i < classes.length; i++) {
    const c = classes[i];
    if (c !== undefined) total += classArea(c);
  }

  const mixed: MixedUnion[] = [
    { kind: "a", x: 10 },
    { kind: "b", x: 20 },
    { kind: "c", x: 30 },
  ];
  for (let i = 0; i < mixed.length; i++) {
    const m = mixed[i];
    if (m !== undefined) total += handleMixed(m);
  }

  const shared: SharedLayout[] = [
    { kind: "left", v: 7 },
    { kind: "right", v: 9 },
  ];
  for (let i = 0; i < shared.length; i++) {
    const u = shared[i];
    if (u !== undefined) total += handleShared(u);
  }

  // Round-trip through untyped code.
  const circle: Shape3 = { kind: "circle", r: 9 };
  const bounced = untypedRoundTrip(circle) as Shape3;
  total += area3(bounced);
  return total;
}
`;

const viewContractSource = `type Shape3 =
  | { kind: "circle"; r: number }
  | { kind: "rect"; w: number; h: number }
  | { kind: "tri"; b: number; h: number };

function area3(s: Shape3): number {
  switch (s.kind) {
    case "circle":
      return 3 * s.r * s.r;
    case "rect":
      return s.w * s.h;
    case "tri":
      return 0.5 * s.b * s.h;
  }
}

function mutateViewKind(x: unknown): boolean {
  try {
    (x as { kind: string }).kind = "rect";
    return false;
  } catch (e) {
    return e instanceof TypeError;
  }
}

export function checksum(): number {
  const circle: Shape3 = { kind: "circle", r: 9 };
  const threw = mutateViewKind(circle);
  return (threw ? 1000 : 0) + area3(circle);
}
`;

async function nodeExpected(): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), "tint-discriminant-node-"));
  try {
    const file = join(dir, "fixture.ts");
    writeFileSync(file, source, "utf8");
    const mod = (await import(pathToFileURL(file).href)) as {
      checksum: () => number;
    };
    return mod.checksum();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const runtimeOptions = {
  runtimeEntry: "initializeGenerationalRuntime" as const,
  managedBytes: 16777216,
  allocationCapacity: 262144,
  rootCapacity: 65536,
};

test("discriminated union descriptor dispatch matches Node natively under LLDB", async () => {
  const expected = await nodeExpected();
  assert.ok(expected > 0, "expected positive checksum from Node");
  verifyHostedFixture(
    source +
      `export function run(): number { return checksum() === ${expected} ? 42 : 1; }\n`,
    "discriminant-dispatch",
    [],
    [],
    [],
    [],
    runtimeOptions,
  );
});

test("writing invalid kind through a JS record view throws TypeError and preserves discriminant", () => {
  const expected = 1000 + 3 * 9 * 9;
  verifyHostedFixture(
    viewContractSource +
      `export function run(): number { return checksum() === ${expected} ? 42 : 1; }\n`,
    "discriminant-view-contract",
    [],
    [],
    [],
    [],
    runtimeOptions,
  );
});
