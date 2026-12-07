import assert from "node:assert/strict";
import { test } from "node:test";
import * as runtime from "../src/collections/linked-set.ts";

test("set cursors follow live insertion order and remain exhausted", () => {
  assert.ok("createSetCursor" in runtime, "missing set cursor");
  assert.ok("advanceSetCursor" in runtime);
  assert.ok("readSetCursor" in runtime);
  const create = runtime.createSetCursor,
    advance = runtime.advanceSetCursor,
    read = runtime.readSetCursor;
  if (
    typeof create !== "function" ||
    typeof advance !== "function" ||
    typeof read !== "function"
  )
    throw new Error("missing cursor functions");
  const set = runtime.createSet<number>();
  for (const value of [1, 2, 3]) runtime.addSet(set, value);
  const cursor = create(set);
  assert.throws(() => read(cursor));
  assert.equal(advance(cursor), true);
  assert.equal(read(cursor), 1);
  runtime.deleteSet(set, 2);
  runtime.deleteSet(set, 1);
  runtime.addSet(set, 1);
  assert.equal(advance(cursor), true);
  assert.equal(read(cursor), 3);
  assert.equal(advance(cursor), true);
  assert.equal(read(cursor), 1);
  runtime.clearSet(set);
  runtime.addSet(set, 4);
  assert.equal(advance(cursor), true);
  assert.equal(read(cursor), 4);
  assert.equal(advance(cursor), false);
  assert.throws(() => read(cursor));
  runtime.addSet(set, 5);
  assert.equal(advance(cursor), false);
});

test("independent set cursors match JavaScript under deterministic mutations", () => {
  assert.ok("createSetCursor" in runtime, "missing set cursor");
  assert.ok("advanceSetCursor" in runtime);
  assert.ok("readSetCursor" in runtime);
  const create = runtime.createSetCursor,
    advance = runtime.advanceSetCursor,
    read = runtime.readSetCursor;
  if (
    typeof create !== "function" ||
    typeof advance !== "function" ||
    typeof read !== "function"
  )
    throw new Error("missing cursor functions");
  const actual = runtime.createSet<number>(),
    expected = new Set<number>();
  let a = create(actual),
    b = create(actual),
    x = expected.values(),
    y = expected.values(),
    seed = 1234;
  for (let i = 0; i < 1000; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const value = (seed >>> 8) % 13,
      operation = (seed >>> 24) % 8;
    switch (operation) {
      case 0:
      case 1:
        runtime.addSet(actual, value);
        expected.add(value);
        break;
      case 2:
        runtime.deleteSet(actual, value);
        expected.delete(value);
        break;
      case 3:
        runtime.clearSet(actual);
        expected.clear();
        break;
      case 4:
        a = create(actual);
        x = expected.values();
        break;
      case 5:
        b = create(actual);
        y = expected.values();
        break;
      default: {
        const first = operation === 6,
          cursor = first ? a : b,
          want = (first ? x : y).next();
        const has = advance(cursor);
        assert.equal(has, !want.done);
        if (has) assert.equal(read(cursor), want.value);
      }
    }
  }
});

test("cursor state distinguishes stored undefined and bounds sequence exhaustion", () => {
  const set = runtime.createSet<undefined>();
  runtime.addSet(set, undefined);
  const cursor = runtime.createSetCursor(set);
  assert.equal(runtime.advanceSetCursor(cursor), true);
  assert.equal(runtime.readSetCursor(cursor), undefined);
  assert.equal(runtime.advanceSetCursor(cursor), false);
  assert.equal(cursor.set, undefined);
  assert.equal(cursor.hasCurrent, false);
  // Seed the internal counter to exercise the otherwise impractical resource boundary.
  set.order = Number.MAX_SAFE_INTEGER;
  assert.equal(runtime.addSet(set, undefined), false);
  runtime.clearSet(set);
  assert.throws(
    () => runtime.addSet(set, undefined),
    (error) => error === "SET_ORDER_LIMIT",
  );
  assert.equal(set.size, 0);
  assert.equal(set.members, undefined);
});

test("unchanged insertion-order traversal performs linear entry work without orders array", () => {
  const count = 512,
    set = runtime.createSet<number>();
  for (let i = 0; i < count; i++) runtime.addSet(set, i);
  assert.equal(set.orders, undefined);
  assert.equal(set.compactions, 0);
  const cursor = runtime.createSetCursor(set);
  for (let i = 0; i < count; i++) {
    assert.ok(runtime.advanceSetCursor(cursor));
    assert.equal(runtime.readSetCursor(cursor), i);
    assert.equal(cursor.index, i + 1);
  }
  assert.equal(runtime.advanceSetCursor(cursor), false);
});

test("set deletions shrink buckets below quarter load and preserve live cursors", () => {
  const set = runtime.createSet<number>();
  const expected = new Set<number>();
  for (let i = 0; i < 1024; i++) {
    runtime.addSet(set, i);
    expected.add(i);
  }
  const peakBuckets = set.buckets?.length ?? 0;
  const peakChains = set.chains?.length ?? 0;
  assert.ok(peakBuckets >= 512);
  assert.ok(peakChains >= 1024);
  const cursor = runtime.createSetCursor(set);
  const iter = expected.values();
  for (let i = 0; i < 10; i++) {
    assert.equal(runtime.advanceSetCursor(cursor), true);
    const want = iter.next();
    assert.equal(want.done, false);
    assert.equal(runtime.readSetCursor(cursor), want.value);
  }
  for (let i = 20; i < 940; i++) {
    assert.equal(runtime.deleteSet(set, i), true);
    expected.delete(i);
  }
  assert.ok((set.buckets?.length ?? 0) < peakBuckets);
  assert.ok((set.chains?.length ?? 0) < peakChains);
  runtime.addSet(set, 50);
  expected.add(50);
  while (true) {
    const want = iter.next();
    const ok = runtime.advanceSetCursor(cursor);
    assert.equal(ok, !want.done);
    if (!ok) break;
    assert.equal(runtime.readSetCursor(cursor), want.value);
  }
  for (const v of [...expected]) assert.equal(runtime.deleteSet(set, v), true);
  assert.equal(runtime.sizeSet(set), 0);
  assert.equal(set.buckets, undefined);
  assert.equal(set.chains, undefined);
  assert.equal(set.members, undefined);
});
