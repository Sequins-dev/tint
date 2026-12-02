import assert from "node:assert/strict";
import test from "node:test";
import { deepCompare } from "../src/node/value-comparison.ts";

test("deepCompare compares large Maps and Sets in linear time", () => {
  const leftMap = new Map<number, number>();
  const rightMap = new Map<number, number>();
  const leftSet = new Set<string>();
  const rightSet = new Set<string>();
  const count = 50000;
  for (let i = 0; i < count; i++) {
    leftMap.set(i, i * 2);
    rightMap.set(count - 1 - i, (count - 1 - i) * 2);
    leftSet.add("k" + i);
    rightSet.add("k" + (count - 1 - i));
  }
  assert.equal(deepCompare(leftMap, rightMap, "strict"), true);
  assert.equal(deepCompare(leftSet, rightSet, "strict"), true);
  rightMap.set(count - 1, -1);
  assert.equal(deepCompare(leftMap, rightMap, "strict"), false);
  rightSet.delete("k0");
  rightSet.add("missing");
  assert.equal(deepCompare(leftSet, rightSet, "strict"), false);
});

test("deepCompare preserves strict, loose, partial, cycle and edge-case semantics", () => {
  // Strict edge cases matching Node's isDeepStrictEqual.
  assert.equal(
    deepCompare(new Float64Array([-0]), new Float64Array([0]), "strict"),
    false,
  );
  assert.equal(
    deepCompare(new Float64Array([NaN]), new Float64Array([NaN]), "strict"),
    true,
  );
  assert.equal(
    deepCompare(new Map([[{ a: 1 }, 10]]), new Map([[{ a: 1 }, 10]]), "strict"),
    true,
  );
  assert.equal(
    deepCompare(
      new Set([{ a: 1 }, { b: 2 }]),
      new Set([{ b: 2 }, { a: 1 }]),
      "strict",
    ),
    true,
  );
  const sym = Symbol("k");
  assert.equal(deepCompare({ [sym]: 1 }, { [sym]: 2 }, "strict"), false);
  assert.equal(deepCompare(Object.create(null), {}, "strict"), false);
  assert.equal(deepCompare(new Error("a"), new Error("b"), "strict"), false);
  assert.equal(deepCompare(new Array(1), [undefined], "strict"), false);
  assert.equal(deepCompare(NaN, NaN, "strict"), true);
  assert.equal(deepCompare(new Number(1), 1, "strict"), false);
  assert.equal(deepCompare(new Date(1000), new Date(1000), "strict"), true);
  assert.equal(deepCompare(/a/g, /a/i, "strict"), false);

  // Undefined values vs missing keys in Maps.
  assert.equal(
    deepCompare(
      new Map<number, number | undefined>([[1, undefined]]),
      new Map<number, number | undefined>([[1, undefined]]),
      "strict",
    ),
    true,
  );
  assert.equal(
    deepCompare(
      new Map<number, number | undefined>([[2, 1]]),
      new Map<number, number | undefined>([[1, undefined]]),
      "strict",
    ),
    false,
  );

  // Duplicate-equal object keys with different values.
  assert.equal(
    deepCompare(
      new Map([
        [{ k: 1 }, 1],
        [{ k: 1 }, 2],
      ]),
      new Map([
        [{ k: 1 }, 2],
        [{ k: 1 }, 1],
      ]),
      "strict",
    ),
    true,
  );

  // Loose primitive coercion in Maps and Sets, including swapped equal keys.
  assert.equal(
    deepCompare(
      new Set<unknown>([1, "2"]),
      new Set<unknown>(["1", 2]),
      "loose",
    ),
    true,
  );
  assert.equal(
    deepCompare(
      new Map<unknown, unknown>([
        [1, "a"],
        ["1", "b"],
      ]),
      new Map<unknown, unknown>([
        [1, "b"],
        ["1", "a"],
      ]),
      "loose",
    ),
    true,
  );
  assert.equal(
    deepCompare(
      new Map<unknown, unknown>([
        [1, "a"],
        [2, "b"],
      ]),
      new Map<unknown, unknown>([
        [1, "a"],
        ["1", "b"],
      ]),
      "loose",
    ),
    false,
  );

  // Partial matching on Maps and Sets (primitive and object entries).
  assert.equal(
    deepCompare(
      new Map<unknown, unknown>([
        ["a", { x: 1, y: 2 }],
        [
          { k: 1, extra: true },
          { v: 10, extra: 20 },
        ],
        ["unused", 99],
      ]),
      new Map<unknown, unknown>([
        ["a", { x: 1 }],
        [{ k: 1 }, { v: 10 }],
      ]),
      "partial",
    ),
    true,
  );
  assert.equal(
    deepCompare(
      new Set<unknown>(["a", "b", { x: 1, y: 2 }]),
      new Set<unknown>(["b", { x: 1 }]),
      "partial",
    ),
    true,
  );

  // Cycles in nested objects and self-referential Maps/Sets.
  const a: { self?: unknown } = {};
  const b: { self?: unknown } = {};
  const c: { self?: unknown } = {};
  a.self = a;
  b.self = b;
  c.self = a;
  assert.equal(deepCompare(a, b, "strict"), true);
  assert.equal(deepCompare(a, c, "strict"), true);
  const x1: { v: number; next?: unknown } = { v: 1 };
  const x2: { v: number; next?: unknown } = { v: 1 };
  const y1: { v: number; next?: unknown } = { v: 1 };
  x1.next = x2;
  x2.next = x1;
  y1.next = y1;
  assert.equal(deepCompare(x1, y1, "strict"), false);

  const m1 = new Map<unknown, unknown>();
  const m2 = new Map<unknown, unknown>();
  m1.set(m1, m1);
  m2.set(m2, m2);
  assert.equal(deepCompare(m1, m2, "strict"), true);
});
