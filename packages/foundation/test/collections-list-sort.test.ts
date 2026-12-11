import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sortNumberList,
  sortNumberListDefault,
  sortList,
  sortStringListDefault,
  sortBooleanListDefault,
} from "@tint/foundation/collections/list-sort";
import {
  createNumberList,
  writeNumberList,
  readNumberList,
  hasNumberList,
  resizeNumberList,
} from "@tint/foundation/collections/number-list";
import {
  createList,
  writeList,
  readList,
  hasList,
  resizeList,
} from "@tint/foundation/collections/sparse-list";
test("numeric adapter returns original storage and preserves undefined and holes", () => {
  const list = createNumberList(5);
  writeNumberList(list, 0, 3);
  writeNumberList(list, 2, undefined);
  writeNumberList(list, 4, 1);
  resizeNumberList(list, 6);
  assert.equal(
    sortNumberList(list, (a, b) => a - b),
    list,
  );
  assert.deepEqual(
    Array.from({ length: 6 }, (_, i) => [
      hasNumberList(list, i),
      readNumberList(list, i),
    ]),
    [
      [true, 1],
      [true, 3],
      [true, undefined],
      [false, undefined],
      [false, undefined],
      [false, undefined],
    ],
  );
});
test("reference adapter retains identity and stability", () => {
  const list = createList<{ key: number; id: number } | undefined>(4),
    a = { key: 1, id: 0 },
    b = { key: 0, id: 1 },
    c = { key: 1, id: 2 };
  writeList(list, 0, a);
  writeList(list, 2, b);
  writeList(list, 3, c);
  writeList(list, 4, undefined);
  resizeList(list, 6);
  assert.equal(
    sortList(list, (a, b) => a.key - b.key),
    list,
  );
  assert.equal(readList(list, 0), b);
  assert.equal(readList(list, 1), a);
  assert.equal(readList(list, 2), c);
  assert.equal(readList(list, 3), undefined);
  assert.equal(hasList(list, 3), true);
  assert.equal(hasList(list, 4), false);
});
test("default sort uses UTF-16 ToString order and keeps undefined and holes last", () => {
  const nums = createNumberList(11);
  const input = [10, 2, 1, -1, 20, NaN, Infinity, -Infinity, 0];
  for (let i = 0; i < input.length; i++) writeNumberList(nums, i, input[i]!);
  writeNumberList(nums, 9, undefined);
  resizeNumberList(nums, 11);
  assert.equal(sortNumberListDefault(nums), nums);
  const expected = [-1, -Infinity, 0, 1, 10, 2, 20, Infinity, NaN];
  for (let i = 0; i < expected.length; i++) {
    assert.equal(hasNumberList(nums, i), true);
    assert.ok(Object.is(readNumberList(nums, i), expected[i]));
  }
  assert.equal(hasNumberList(nums, 9), true);
  assert.equal(readNumberList(nums, 9), undefined);
  assert.equal(hasNumberList(nums, 10), false);

  const strs = createList<string | undefined>(6);
  writeList(strs, 0, "b");
  writeList(strs, 1, undefined);
  writeList(strs, 2, "10");
  writeList(strs, 3, "2");
  writeList(strs, 4, "B");
  resizeList(strs, 6);
  assert.equal(sortStringListDefault(strs), strs);
  assert.deepEqual(
    Array.from({ length: 6 }, (_, i) => [hasList(strs, i), readList(strs, i)]),
    [
      [true, "10"],
      [true, "2"],
      [true, "B"],
      [true, "b"],
      [true, undefined],
      [false, undefined],
    ],
  );

  const bools = createList<boolean | undefined>(4);
  writeList(bools, 0, true);
  writeList(bools, 1, undefined);
  writeList(bools, 2, false);
  resizeList(bools, 4);
  assert.equal(sortBooleanListDefault(bools), bools);
  assert.deepEqual(
    Array.from({ length: 4 }, (_, i) => [
      hasList(bools, i),
      readList(bools, i),
    ]),
    [
      [true, false],
      [true, true],
      [true, undefined],
      [false, undefined],
    ],
  );
});
