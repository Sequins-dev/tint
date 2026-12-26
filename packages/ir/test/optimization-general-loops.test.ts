import assert from "node:assert/strict";
import test from "node:test";
import {
  naturalLoops,
  verify,
  type FunctionIR,
  type Instruction,
  type ModuleIR,
} from "@tint/ir/scalar";
import { specializeGeneralLoops } from "../src/optimization/general-loops.ts";
import {
  Builder,
  probe,
  repeat,
  run,
  s,
  slowAdd,
} from "./general-functions.ts";

function specialized(fn: FunctionIR): { fn: FunctionIR; count: number } {
  const module = (body: FunctionIR): ModuleIR => ({
    functions: [body, slowAdd, probe],
  });
  const before = verify(module(fn));
  assert.ok(before.ok, JSON.stringify(before));
  const result = specializeGeneralLoops(fn, 10_000_000);
  assert.ok(result !== undefined);
  const after = verify(module(result.fn));
  assert.ok(after.ok, JSON.stringify(after));
  return { fn: result.fn, count: result.specialized };
}

/** Loops of `fn` that make no calls. */
function callFreeLoops(fn: FunctionIR): number {
  const forest = naturalLoops(fn, 1_000_000);
  assert.ok(forest !== undefined);
  return forest.loops.filter((loop) =>
    [...loop!.body].every((id) =>
      fn.blocks[id]!.instructions.every((op) => op.kind !== "call"),
    ),
  ).length;
}

test("a numeric accumulator runs without number tests", () => {
  const b = new Builder(),
    x = b.slot(),
    sum = b.slot();
  b.literal(sum, 0);
  repeat(b, 100, () => b.add(sum, sum, x));
  const result = b.load(sum);
  b.blocks[b.at]!.term = { kind: "return", value: result, ...s };
  const fn = b.finish([x]),
    fast = specialized(fn);
  assert.equal(fast.count, 1);
  assert.equal(run(fn, [2]).tests, 200);
  const numeric = run(fast.fn, [2]);
  assert.equal(numeric.result, 200);
  assert.ok(numeric.tests <= 2, "only the guard tests: " + numeric.tests);
  // A string never enters the copy, and keeps its exact slow calls.
  assert.deepEqual(run(fast.fn, ["a"]).calls, run(fn, ["a"]).calls);
});

test("an iteration that leaves the copy returns to it", () => {
  const b = new Builder(),
    x = b.slot(),
    sum = b.slot(),
    last = b.slot();
  b.literal(sum, 0);
  // `last` starts absent: the first iteration adds it on the slow path.
  b.literal(last, undefined);
  repeat(b, 100, () => {
    b.add(sum, x, x);
    b.add(b.slot(), last, x);
    b.literal(last, 1);
  });
  const result = b.load(sum);
  b.blocks[b.at]!.term = { kind: "return", value: result, ...s };
  const fn = b.finish([x]),
    fast = specialized(fn),
    before = run(fn, [3]),
    after = run(fast.fn, [3]);
  assert.equal(after.result, before.result);
  assert.deepEqual(after.calls, before.calls);
  assert.equal(before.calls.length, 1);
  assert.ok(after.tests < 12, "tests: " + after.tests);
});

test("slots a loop only writes integers to enter the copy as integers", () => {
  const b = new Builder(),
    x = b.slot(),
    hash = b.slot(),
    sum = b.slot();
  b.store(hash, b.load(x));
  repeat(b, 10, () => {
    b.add(sum, hash, x);
    b.convert(hash, sum, ">>>");
  });
  const result = b.load(hash);
  b.blocks[b.at]!.term = { kind: "return", value: result, ...s };
  const fn = b.finish([x]),
    fast = specialized(fn).fn;
  // Every store to an unboxed copy of `hash` is an integer conversion.
  let stores = 0;
  for (const block of fast.blocks)
    for (const op of block.instructions) {
      if (op.kind !== "store" || op.slot < fn.slots.length) continue;
      if (fast.slots[op.slot] !== "number") continue;
      const value = block.instructions.find(
        (other) => "id" in other && other.id === op.value,
      );
      if (value?.kind === "binary" && value.operator === ">>>") stores++;
    }
  assert.equal(stores, 2);
  // Fractions, -0 and int32-only values still give the same results.
  for (const input of [7, 4294967295, -1, 0.5, -0, NaN, Infinity]) {
    const before = run(fn, [input]),
      after = run(fast, [input]);
    assert.ok(Object.is(after.result, before.result), String(input));
    assert.deepEqual(after.calls, before.calls);
  }
});

test("integer counters compare with rounded bounds", () => {
  for (const operator of ["<", "<=", ">", ">="])
    for (const swapped of [false, true]) {
      // for (i = x; i <op> n; i += step) total += 1
      const rises = (operator === "<" || operator === "<=") !== swapped,
        step = rises ? 1 : -1;
      const b = new Builder(),
        x = b.slot(),
        n = b.slot(),
        i = b.slot(),
        total = b.slot(),
        one = b.slot(),
        delta = b.slot("number"),
        header = b.block(),
        tested = b.block(),
        compare = b.block(),
        body = b.block(),
        after = b.block();
      b.store(i, b.load(x));
      b.literal(total, 0);
      b.literal(one, 1);
      b.store(delta, b.op({ kind: "constant", id: b.next, value: 0, ...s }));
      b.jump(header);
      b.at = header;
      b.number(i, tested, after);
      b.at = tested;
      b.number(n, compare, after);
      b.at = compare;
      const left = b.unwrap(swapped ? n : i),
        right = b.unwrap(swapped ? i : n);
      b.branch(
        b.op({ kind: "binary", id: b.next, operator, left, right, ...s }),
        body,
        after,
      );
      b.at = body;
      b.add(total, total, one);
      const before = b.unwrap(i),
        by = b.op({ kind: "constant", id: b.next, value: step, ...s }),
        next = b.op({
          kind: "binary",
          id: b.next,
          operator: "+",
          left: before,
          right: by,
          ...s,
        });
      b.store(i, b.op({ kind: "general-wrap", id: b.next, value: next, ...s }));
      b.jump(header);
      b.at = after;
      b.blocks[b.at]!.term = { kind: "return", value: b.load(total), ...s };
      const fn = b.finish([x, n]),
        fast = specialized(fn).fn;
      assert.ok(
        fast.blocks.some((block) =>
          block.instructions.some(
            (op) => op.kind === "unary" && op.operator === "ceil",
          ),
        ),
      );
      for (const start of [0, -3, 2.5, -0])
        for (const distance of [0, 1, 4, 4.5, -2, 0.25, NaN]) {
          const inputs = [start, start + step * distance];
          assert.deepEqual(
            run(fast, inputs).result,
            run(fn, inputs).result,
            operator + " " + inputs.join(),
          );
        }
    }
});

test("comparisons keep fractional values from before the loop", () => {
  // What the bound is compared with: another invariant slot, a written slot
  // that receives one, or a slot written only after the comparison.
  for (const shape of ["invariant", "copied", "late"])
    for (const operator of ["<", "<=", ">", ">="])
      for (const swapped of [false, true]) {
        const b = new Builder(),
          x = b.slot(),
          n = b.slot(),
          held = b.slot(),
          total = b.slot(),
          one = b.slot();
        b.literal(total, 0);
        b.literal(one, 1);
        b.store(held, b.load(x));
        repeat(b, 3, () => {
          if (shape === "copied") b.store(held, b.load(x));
          const value = shape === "invariant" ? x : held;
          b.compare(operator, swapped ? n : value, swapped ? value : n, () =>
            b.add(total, total, one),
          );
          if (shape === "late") b.convert(held, one, "|");
        });
        const result = b.load(total);
        b.blocks[b.at]!.term = { kind: "return", value: result, ...s };
        const fn = b.finish([x, n]),
          fast = specialized(fn);
        assert.equal(fast.count, 1);
        for (const inputs of [
          [0.5, 0.2],
          [0.2, 0.5],
          [0.5, 0.5],
          [-0.2, -0.5],
          [-0.5, -0.2],
          [1, 0.5],
          [0.5, 1],
          [2, 2],
        ])
          assert.equal(
            run(fast.fn, inputs).result,
            run(fn, inputs).result,
            [shape, operator, swapped, ...inputs].join(" "),
          );
      }
});

test("a cache miss leaves the copy with its flags intact", () => {
  const b = new Builder(),
    x = b.slot(),
    sum = b.slot(),
    count = b.slot(),
    value = b.slot();
  b.literal(sum, 0);
  b.literal(count, 0);
  repeat(b, 90, () => {
    b.cached(value, x, count);
    b.add(sum, sum, value);
  });
  const result = b.slot();
  b.add(result, sum, count);
  const loaded = b.load(result);
  b.blocks[b.at]!.term = { kind: "return", value: loaded, ...s };
  const fn = b.finish([x]),
    fast = specialized(fn),
    before = run(fn, [1]),
    after = run(fast.fn, [1]);
  assert.equal(fast.count, 1);
  // 30 misses yield 2 and count 1; 60 hits yield 1.
  assert.equal(before.result, 150);
  assert.equal(after.result, 150);
  assert.deepEqual(after.calls, before.calls);
  assert.deepEqual(run(fast.fn, ["a"]), {
    ...run(fn, ["a"]),
    tests: run(fast.fn, ["a"]).tests,
  });
});

test("a completion flag set on one path does not make a guard's hit side cold", () => {
  const b = new Builder(),
    x = b.slot(),
    sum = b.slot(),
    ignored = b.slot(),
    epoch = b.slot("number"),
    seen = b.slot("number"),
    done = b.slot("boolean");
  b.literal(sum, 0);
  for (const slot of [epoch, seen])
    b.store(slot, b.op({ kind: "constant", id: b.next, value: 1, ...s }));
  const flag = (value: boolean) =>
    b.store(done, b.op({ kind: "constant", id: b.next, value, ...s }));
  const call = (target: number) => {
    const operands = [b.load(sum), b.load(x)];
    b.store(
      target,
      b.op({
        kind: "call",
        id: b.next,
        target: 1,
        arguments: operands,
        ...s,
      } as Instruction),
    );
  };
  repeat(b, 50, () => {
    const valid = b.block(),
      stale = b.block(),
      fast = b.block(),
      test = b.block(),
      slow = b.block(),
      join = b.block();
    // A valid site skips the warming call; both then try the inline body.
    const left = b.load(epoch),
      right = b.load(seen);
    b.branch(
      b.op({
        kind: "binary",
        id: b.next,
        operator: "===",
        left,
        right,
        ...s,
      }),
      valid,
      stale,
    );
    b.at = stale;
    call(ignored);
    b.jump(valid);
    b.at = valid;
    flag(false);
    b.number(x, fast, test);
    b.at = fast;
    b.add(sum, sum, x);
    flag(true);
    b.jump(test);
    b.at = test;
    b.branch(b.load(done), join, slow);
    b.at = slow;
    call(sum);
    b.jump(join);
    b.at = join;
  });
  const result = b.load(sum);
  b.blocks[b.at]!.term = { kind: "return", value: result, ...s };
  const fn = b.finish([x]),
    fast = specialized(fn),
    after = run(fast.fn, [2]);
  assert.equal(after.result, 100);
  assert.ok(after.tests <= 4, "only the guard tests: " + after.tests);
  assert.deepEqual(run(fast.fn, ["a"]).calls, run(fn, ["a"]).calls);
});

test("a guard stored and joined before it is tested leaves on its miss", () => {
  const b = new Builder(),
    x = b.slot(),
    held = b.slot(),
    sum = b.slot(),
    valid = b.slot("boolean"),
    done = b.slot("boolean"),
    is = (type: "null" | "undefined") => {
      const value = b.load(held);
      return b.op({ kind: "general-is", id: b.next, value, type, ...s });
    };
  b.literal(sum, 0);
  repeat(b, 50, () => {
    const absent = b.block(),
      present = b.block(),
      guard = b.block(),
      hit = b.block(),
      miss = b.block(),
      test = b.block(),
      slow = b.block(),
      join = b.block();
    // valid = held !== null && held !== undefined
    b.branch(is("null"), absent, present);
    b.at = absent;
    b.flag(valid, false);
    b.jump(guard);
    b.at = present;
    const operand = is("undefined");
    b.store(
      valid,
      b.op({ kind: "unary", id: b.next, operator: "!", operand, ...s }),
    );
    b.jump(guard);
    b.at = guard;
    b.branch(b.load(valid), hit, miss);
    // The miss joins the hit only where the completion flag says it is done.
    b.at = miss;
    b.flag(done, false);
    b.jump(test);
    b.at = hit;
    b.add(sum, sum, x);
    b.flag(done, true);
    b.jump(test);
    b.at = test;
    b.branch(b.load(done), join, slow);
    b.at = slow;
    b.store(sum, b.call(slowAdd, [sum, x]));
    b.jump(join);
    b.at = join;
  });
  const result = b.load(sum);
  b.blocks[b.at]!.term = { kind: "return", value: result, ...s };
  const fn = b.finish([x, held]),
    fast = specialized(fn);
  assert.equal(callFreeLoops(fast.fn), 1);
  assert.equal(run(fast.fn, [2, 1]).result, 100);
  for (const value of [2, "a"])
    for (const held of [1, null, undefined]) {
      const before = run(fn, [value, held]),
        after = run(fast.fn, [value, held]);
      assert.deepEqual(after.result, before.result);
      assert.deepEqual(after.calls, before.calls);
    }
});

/** A loop adding `x` to a sum inline while `kept` is set and through a call
 * after iteration `clearAt`, which calls and clears the flag. */
function keptLoop(clearAt: number): FunctionIR {
  const b = new Builder(),
    x = b.slot(),
    start = b.slot(),
    sum = b.slot(),
    kept = b.slot("boolean"),
    step = b.slot("number"),
    constant = (value: number) =>
      b.op({ kind: "constant", id: b.next, value, ...s }),
    binary = (operator: string, left: number, right: number) =>
      b.op({ kind: "binary", id: b.next, operator, left, right, ...s });
  b.literal(sum, 0);
  b.store(step, constant(0));
  const set = b.block(),
    unset = b.block(),
    entry = b.block();
  b.number(start, set, unset);
  b.at = set;
  b.flag(kept, true);
  b.jump(entry);
  b.at = unset;
  b.flag(kept, false);
  b.jump(entry);
  b.at = entry;
  repeat(b, 40, () => {
    const clear = b.block(),
      test = b.block(),
      inline = b.block(),
      called = b.block(),
      join = b.block();
    b.branch(binary("===", b.load(step), constant(clearAt)), clear, test);
    b.at = clear;
    b.call(slowAdd, [sum, x]);
    b.flag(kept, false);
    b.jump(test);
    b.at = test;
    b.branch(b.load(kept), inline, called);
    b.at = inline;
    b.add(sum, sum, x);
    b.jump(join);
    b.at = called;
    b.store(sum, b.call(slowAdd, [sum, x]));
    b.jump(join);
    b.at = join;
    b.store(step, binary("+", b.load(step), constant(1)));
  });
  const result = b.load(sum);
  b.blocks[b.at]!.term = { kind: "return", value: result, ...s };
  return b.finish([x, start]);
}

test("a flag set around a loop gives it a copy without the calls of its clear side", () => {
  const fn = keptLoop(-1),
    fast = specialized(fn);
  assert.equal(fast.count, 2);
  assert.equal(callFreeLoops(fast.fn), 1);
  assert.equal(run(fast.fn, [2, 1]).result, 80);
});

test("a flag cleared in the loop, or clear before it, keeps its calls", () => {
  for (const clearAt of [-1, 0, 7, 39]) {
    const fn = keptLoop(clearAt),
      fast = specialized(fn).fn;
    for (const x of [2, 0.5, "a", undefined])
      for (const start of [1, "clear"]) {
        const before = run(fn, [x, start]),
          after = run(fast, [x, start]);
        assert.deepEqual(after.result, before.result);
        assert.deepEqual(after.calls, before.calls);
      }
  }
});

test("nesting adds one copy per level, and inner copies stay reachable", () => {
  const sizes: number[] = [];
  for (let depth = 1; depth <= 4; depth++) {
    const b = new Builder(),
      x = b.slot(),
      sum = b.slot();
    b.literal(sum, 0);
    const nest = (level: number): void => {
      if (level === 0) b.add(sum, sum, x);
      else repeat(b, 3, () => nest(level - 1));
    };
    nest(depth);
    const result = b.load(sum);
    b.blocks[b.at]!.term = { kind: "return", value: result, ...s };
    const fn = b.finish([x]),
      fast = specialized(fn);
    assert.equal(fast.count, depth);
    assert.equal(run(fast.fn, [1]).result, 3 ** depth);
    assert.ok(run(fast.fn, [1]).tests <= 2 * depth);
    sizes.push(fast.fn.blocks.length / fn.blocks.length);
    const loops = naturalLoops(fast.fn, 1_000_000);
    assert.ok(loops !== undefined);
  }
  assert.ok(sizes[3]! < 8, "growth " + sizes.join(" "));
});
