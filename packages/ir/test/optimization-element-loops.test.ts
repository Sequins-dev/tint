import assert from "node:assert/strict";
import test from "node:test";
import {
  naturalLoops,
  verify,
  type FunctionIR,
  type Instruction,
  type ModuleIR,
} from "@tint/ir/scalar";
import { versionElementLoops } from "../src/optimization/element-loops.ts";
import { unswitchLoops } from "../src/optimization/loop-unswitching.ts";
import { hoistInvariantTypes } from "../src/optimization/loop-invariant-types.ts";
import {
  Builder,
  elementArray,
  elementRecords,
  probe,
  run,
  s,
  slowAdd,
  type Value,
} from "./general-functions.ts";

const place = { record: 0, field: 0, elementsRecord: 1 };

function checked(fn: FunctionIR): FunctionIR {
  const module: ModuleIR = {
    records: elementRecords,
    functions: [fn, slowAdd, probe],
  };
  const verified = verify(module);
  assert.ok(verified.ok, JSON.stringify(verified));
  return fn;
}

function versioned(fn: FunctionIR): {
  readonly fn: FunctionIR;
  readonly count: number;
} {
  checked(fn);
  const result = versionElementLoops(fn, 1_000_000);
  assert.ok(result !== undefined);
  return { fn: checked(result.fn), count: result.versioned };
}

/** Adds up `list[i]`, for `i` from `first` to `last` in steps of `step`, the
 * way untyped code reads elements: as numbers alone, then as any values, else
 * -1000. Elements that are no numbers count as 100. */
function sum(options: {
  readonly first?: number;
  readonly last: number;
  readonly step?: number;
  readonly writes?: boolean;
  readonly calls?: boolean;
  readonly keeps?: boolean;
}): FunctionIR {
  const b = new Builder(),
    list = b.slot(),
    index = b.slot("number"),
    total = b.slot("number"),
    item = b.slot(),
    constant = (value: number) =>
      b.op({ kind: "constant", id: b.next, value, ...s }),
    binary = (operator: string, left: number, right: number) =>
      b.op({
        kind: "binary",
        id: b.next,
        operator,
        left,
        right,
        ...s,
      } as Instruction),
    add = (slot: number, value: number) => {
      const left = b.load(slot);
      b.store(slot, binary("+", left, value));
    },
    missing = (value: number) =>
      b.op({ kind: "general-is", id: b.next, value, type: "absent", ...s });
  const header = b.block(),
    numbers = b.block(),
    values = b.block(),
    none = b.block(),
    found = b.block(),
    number = b.block(),
    other = b.block(),
    latch = b.block(),
    done = b.block();
  b.literal(item, 0);
  b.store(index, constant(options.first ?? 0));
  b.store(total, constant(0));
  b.jump(header);
  b.at = header;
  const at = b.load(index);
  b.branch(binary("<", at, constant(options.last)), numbers, done);
  b.at = numbers;
  const object = b.load(list),
    position = b.load(index),
    direct = b.op({
      kind: "element-load",
      id: b.next,
      object,
      index: position,
      ...place,
      countField: 0,
      storageField: 1,
      ...s,
    });
  b.store(item, direct);
  b.branch(missing(direct), values, found);
  b.at = values;
  if (options.keeps === true) b.load(item);
  const again = b.load(list),
    where = b.load(index),
    any = b.op({
      kind: "general-element-load",
      id: b.next,
      object: again,
      index: where,
      ...place,
      countField: 2,
      tagsField: 3,
      refsField: 4,
      numbersField: 1,
      ...s,
    });
  b.store(item, any);
  b.branch(missing(any), none, found);
  b.at = none;
  add(total, constant(-1000));
  b.jump(latch);
  b.at = found;
  b.number(item, number, other);
  b.at = number;
  add(total, b.unwrap(item));
  b.jump(latch);
  b.at = other;
  add(total, constant(100));
  b.jump(latch);
  b.at = latch;
  if (options.writes === true) b.store(list, b.load(list));
  if (options.calls === true) b.call(slowAdd, [list, list]);
  add(index, constant(options.step ?? 1));
  b.jump(header);
  b.at = done;
  const value = b.load(total),
    result = b.op({ kind: "general-wrap", id: b.next, value, ...s });
  b.blocks[b.at]!.term = { kind: "return", value: result, ...s };
  return b.finish([list]);
}

const mixed = elementArray([1, "text", 5, null, true, undefined, 7]);

test("a loop over any values reads their storage directly", () => {
  const fn = sum({ last: 7 }),
    fast = versioned(fn);
  assert.equal(fast.count, 1);
  assert.equal(naturalLoops(fast.fn, 1_000_000)?.loops.length, 2);
  const before = run(fn, [mixed]),
    after = run(fast.fn, [mixed]);
  assert.equal(before.result, 413);
  assert.equal(before.reads, 14);
  assert.equal(after.result, 413);
  assert.equal(after.reads, 0);
});

test("other values and arrays of numbers alone keep the loop", () => {
  const fn = sum({ last: 3 }),
    fast = versioned(fn).fn;
  const inputs: Value[] = [
    elementArray([1, 2, 3]),
    elementArray([1, 2]),
    "text",
    null,
    undefined,
    12,
  ];
  for (const input of inputs)
    assert.deepEqual(run(fast, [input]), run(fn, [input]));
  assert.equal(run(fast, [elementArray([1, 2, 3])]).result, 6);
  // An empty array holds no numbers alone either.
  assert.equal(run(fast, [elementArray([])]).result, -3000);
});

test("indexes outside the storage read the way the loop does", () => {
  for (const [options, reads] of [
    [{ last: 9 }, 2],
    [{ first: -2, last: 3 }, 2],
    [{ last: 2, step: 0.5 }, 2],
  ] as const) {
    const fn = sum(options),
      after = run(versioned(fn).fn, [mixed]);
    assert.equal(after.result, run(fn, [mixed]).result);
    assert.equal(after.reads, reads);
  }
});

test("the read as numbers alone stays where its result is used", () => {
  const fn = sum({ last: 7, keeps: true }),
    after = run(versioned(fn).fn, [mixed]);
  assert.equal(after.result, 413);
  assert.equal(after.reads, 7);
});

test("loops that replace the array or run other code are left alone", () => {
  for (const options of [
    { last: 3, writes: true },
    { last: 3, calls: true },
  ]) {
    const fn = sum(options),
      result = versioned(fn);
    assert.equal(result.count, 0);
    assert.equal(result.fn, fn);
  }
});

/** Adds a parameter to a total six times, telling its type into a flag that a
 * later block branches on. */
function bounded(options: {
  readonly writes?: boolean;
  readonly early?: boolean;
}): FunctionIR {
  const b = new Builder(),
    bound = b.slot(),
    copy = b.slot(),
    index = b.slot("number"),
    total = b.slot("number"),
    flag = b.slot("boolean"),
    payload = b.slot("number"),
    constant = (value: number) =>
      b.op({ kind: "constant", id: b.next, value, ...s }),
    add = (slot: number, right: number) => {
      const left = b.load(slot);
      b.store(
        slot,
        b.op({ kind: "binary", id: b.next, operator: "+", left, right, ...s }),
      );
    };
  const header = b.block(),
    body = b.block(),
    number = b.block(),
    other = b.block(),
    latch = b.block(),
    done = b.block();
  b.store(index, constant(0));
  b.store(total, constant(0));
  b.store(payload, constant(1000));
  b.flag(flag, false);
  b.jump(header);
  b.at = header;
  if (options.early === true) add(total, b.load(payload));
  const at = b.load(index),
    limit = constant(6);
  b.branch(
    b.op({
      kind: "binary",
      id: b.next,
      operator: "<",
      left: at,
      right: limit,
      ...s,
    }),
    body,
    done,
  );
  b.at = body;
  const value = b.load(bound);
  b.store(copy, value);
  b.store(
    flag,
    b.op({ kind: "general-is", id: b.next, value, type: "number", ...s }),
  );
  const source = b.load(copy);
  b.store(
    payload,
    b.op({
      kind: "general-value",
      id: b.next,
      value: source,
      type: "number",
      unchecked: true,
      ...s,
    }),
  );
  const second = b.block();
  b.jump(second);
  b.at = second;
  b.branch(b.load(flag), number, other);
  b.at = number;
  add(total, b.load(payload));
  b.jump(latch);
  b.at = other;
  add(total, constant(-1));
  b.jump(latch);
  b.at = latch;
  if (options.writes === true) b.literal(bound, "text");
  add(index, constant(1));
  b.jump(header);
  b.at = done;
  const sum = b.load(total),
    result = b.op({ kind: "general-wrap", id: b.next, value: sum, ...s });
  b.blocks[b.at]!.term = { kind: "return", value: result, ...s };
  return b.finish([bound]);
}

/** Type tests and payload reads inside the loops of `fn`. */
function typeReads(fn: FunctionIR): number {
  const forest = naturalLoops(fn, 1_000_000);
  assert.ok(forest !== undefined);
  let reads = 0;
  for (const loop of forest.loops)
    for (const id of loop!.body)
      for (const op of fn.blocks[id]!.instructions)
        if (op.kind === "general-is" || op.kind === "general-value") reads++;
  return reads;
}

test("types of values no iteration changes are told ahead of the loop", () => {
  const fn = checked(bounded({})),
    result = hoistInvariantTypes(fn, 1_000_000);
  assert.ok(result !== undefined);
  checked(result.fn);
  assert.equal(typeReads(fn), 2);
  assert.equal(typeReads(result.fn), 0);
  assert.equal(result.hoisted, 2);
  for (const input of [7, 0.5, "text", null, undefined])
    assert.equal(run(result.fn, [input]).result, run(fn, [input]).result);
  assert.equal(run(result.fn, [7]).result, 42);
});

test("types of values the loop replaces are told each time", () => {
  const fn = checked(bounded({ writes: true })),
    result = hoistInvariantTypes(fn, 1_000_000);
  assert.ok(result !== undefined);
  assert.equal(result.fn, fn);
  assert.equal(run(result.fn, [7]).result, 2);
});

test("a slot read before the loop sets it keeps its earlier value", () => {
  const fn = checked(bounded({ early: true })),
    result = hoistInvariantTypes(fn, 1_000_000);
  assert.ok(result !== undefined);
  checked(result.fn);
  // 1000 once, then the parameter from the iteration before.
  assert.equal(run(fn, [7]).result, 1000 + 6 * 7 + 6 * 7);
  assert.equal(run(result.fn, [7]).result, 1000 + 6 * 7 + 6 * 7);
});

/** Two loops over a parameter's type, the first of which exits straight into
 * the second. A loop left when a test holds comes after the one it leaves for
 * in the order of `naturalLoops`. */
function adjacent(leaves: boolean): FunctionIR {
  const b = new Builder(),
    list = b.slot(),
    index = b.slot("number"),
    total = b.slot("number"),
    text = b.slot("boolean"),
    item = b.slot(),
    constant = (value: number) =>
      b.op({ kind: "constant", id: b.next, value, ...s }),
    add = (slot: number, right: number) => {
      const left = b.load(slot);
      b.store(
        slot,
        b.op({ kind: "binary", id: b.next, operator: "+", left, right, ...s }),
      );
    },
    is = (value: number, type: "absent" | "string") =>
      b.op({ kind: "general-is", id: b.next, value, type, ...s });
  const blocks = () => ({
    header: b.block(),
    body: b.block(),
    text: b.block(),
    values: b.block(),
    missing: b.block(),
    latch: b.block(),
  });
  const first = blocks(),
    second = blocks(),
    done = b.block();
  b.store(index, constant(0));
  b.store(total, constant(0));
  b.literal(item, 0);
  b.jump(first.header);
  for (const [loop, end, exit] of [
    [first, 3, second.header],
    [second, 6, done],
  ] as const) {
    b.at = loop.header;
    // The block that leaves tells the type, too.
    b.store(text, is(b.load(list), "string"));
    const left = b.load(index),
      right = constant(end);
    b.branch(
      b.op({
        kind: "binary",
        id: b.next,
        operator: leaves ? ">=" : "<",
        left,
        right,
        ...s,
      }),
      leaves ? exit : loop.body,
      leaves ? loop.body : exit,
    );
    b.at = loop.body;
    b.branch(is(b.load(list), "string"), loop.text, loop.values);
    b.at = loop.text;
    add(total, constant(1));
    b.jump(loop.latch);
    b.at = loop.values;
    const array = b.load(list),
      at = b.load(index);
    b.op({
      kind: "element-load",
      id: b.next,
      object: array,
      index: at,
      ...place,
      countField: 0,
      storageField: 1,
      ...s,
    });
    const value = b.op({
      kind: "general-element-load",
      id: b.next,
      object: array,
      index: at,
      ...place,
      countField: 2,
      tagsField: 3,
      refsField: 4,
      numbersField: 1,
      ...s,
    });
    b.store(item, value);
    b.branch(is(value, "absent"), loop.missing, loop.latch);
    b.at = loop.missing;
    add(total, constant(10));
    b.jump(loop.latch);
    b.at = loop.latch;
    add(index, constant(1));
    b.jump(loop.header);
  }
  b.at = done;
  const sum = b.load(total),
    result = b.op({ kind: "general-wrap", id: b.next, value: sum, ...s });
  b.blocks[b.at]!.term = { kind: "return", value: result, ...s };
  return b.finish([list]);
}

test("a loop that exits straight into another keeps what enters it", () => {
  for (const leaves of [false, true]) {
    const fn = checked(adjacent(leaves)),
      hoisted = hoistInvariantTypes(fn, 1_000_000),
      split = unswitchLoops(fn, 1_000_000),
      direct = versioned(fn);
    assert.ok(hoisted !== undefined && split !== undefined);
    assert.equal(hoisted.hoisted, 2);
    assert.equal(split.unswitched, 2);
    assert.equal(direct.count, 2);
    for (const fast of [hoisted.fn, split.fn, direct.fn]) {
      checked(fast);
      assert.equal(run(fast, ["text"]).result, 6);
      assert.equal(run(fast, [elementArray(["a", null, 3, true])]).result, 20);
      assert.equal(run(fast, [null]).result, 60);
    }
  }
});

test("versioned element loops fold absent checks on general-slot-load and mark count uint32", () => {
  const fn = checked(adjacent(false)),
    direct = versioned(fn);
  checked(direct.fn);
  let slotLoads = 0,
    uint32Counts = 0;
  for (const block of direct.fn.blocks) {
    let slotLoadId = -1;
    for (const op of block.instructions) {
      if (op.kind === "general-slot-load") {
        slotLoads++;
        slotLoadId = op.id;
      } else if (op.kind === "unary" && op.operator === "uint32") {
        uint32Counts++;
      } else if (
        op.kind === "general-is" &&
        op.type === "absent" &&
        op.value === slotLoadId
      ) {
        assert.fail("general-slot-load should fold its absent test to false");
      }
    }
  }
  assert.ok(slotLoads >= 2);
  assert.ok(uint32Counts >= 2);
});

test("unswitchLoops splits script loops on loop-invariant boolean slots", () => {
  const b = new Builder();
  const flag = b.slot("boolean"),
    input = b.slot("general"),
    index = b.slot("number"),
    total = b.slot("number");
  const entry = b.at,
    header = b.block(),
    body = b.block(),
    yes = b.block(),
    no = b.block(),
    latch = b.block(),
    done = b.block();
  const constant = (value: number): number =>
    b.op({ kind: "constant", id: b.next, value, ...s });
  b.at = entry;
  b.store(index, constant(0));
  b.store(total, constant(0));
  const inputVal = b.load(input),
    zero = constant(0);
  b.op({
    kind: "element-load",
    id: b.next,
    object: inputVal,
    index: zero,
    ...place,
    countField: 0,
    storageField: 1,
    ...s,
  });
  b.store(
    flag,
    b.op({
      kind: "general-is",
      id: b.next,
      value: inputVal,
      type: "number",
      ...s,
    }),
  );
  b.jump(header);
  b.at = header;
  const idxVal = b.load(index),
    limitVal = constant(5);
  b.branch(
    b.op({
      kind: "binary",
      id: b.next,
      operator: "<",
      left: idxVal,
      right: limitVal,
      ...s,
    }),
    body,
    done,
  );
  b.at = body;
  b.branch(b.load(flag), yes, no);
  b.at = yes;
  const tYes = b.load(total),
    c3 = constant(3);
  b.store(
    total,
    b.op({
      kind: "binary",
      id: b.next,
      operator: "+",
      left: tYes,
      right: c3,
      ...s,
    }),
  );
  b.jump(latch);
  b.at = no;
  const tNo = b.load(total),
    c1 = constant(1);
  b.store(
    total,
    b.op({
      kind: "binary",
      id: b.next,
      operator: "+",
      left: tNo,
      right: c1,
      ...s,
    }),
  );
  b.jump(latch);
  b.at = latch;
  const iVal = b.load(index),
    one = constant(1);
  b.store(
    index,
    b.op({
      kind: "binary",
      id: b.next,
      operator: "+",
      left: iVal,
      right: one,
      ...s,
    }),
  );
  b.jump(header);
  b.at = done;
  const finalTotal = b.load(total);
  b.blocks[b.at]!.term = {
    kind: "return",
    value: b.op({
      kind: "general-wrap",
      id: b.next,
      value: finalTotal,
      ...s,
    }),
    ...s,
  };
  const fn = checked(b.finish([input]));
  const split = unswitchLoops(fn, 1_000_000);
  assert.ok(split !== undefined);
  assert.equal(split.unswitched, 1);
  checked(split.fn);
  assert.equal(run(split.fn, [42]).result, 15);
  assert.equal(run(split.fn, ["text"]).result, 5);
});
