import assert from "node:assert/strict";
import test from "node:test";
import { createSourceTextView } from "@tint/source/text";
import { parseModule } from "@tint/typescript/syntax";
import { lowerSourceTextModule } from "../src/lowering/index.ts";
import { createLoweredRealm, printStatement } from "./lowered-node-host.ts";

const point = `class Point {
  constructor(x, y) { this.x = x; this.y = y; }
  dot(o) { return this.x * o.x + this.y * o.y; }
  self() { return this; }
  sum() { return this.x + this.y; }
}
`;

/** Run a module in the lowered host and against Node's own semantics. */
function assertSame(body: string): string[] {
  const realm = createLoweredRealm();
  assert.equal(realm.runModule(point + body), "none");
  const expected: string[] = [];
  new Function("print", "'use strict';" + point + body)((value: unknown) =>
    expected.push(String(value)),
  );
  assert.deepEqual(realm.printed, expected);
  return realm.printed;
}

test("an object materialized by a cold call stays readable by inlined calls", () => {
  const source =
    point +
    `function run(n) {
  let acc = 0;
  const origin = new Point(1, 2);
  for (let i = 0; i < n; i++) {
    const p = new Point(i, 1);
    acc = (acc + p.dot(origin)) | 0;
  }
  return acc;
}`;
  const parsed = parseModule(createSourceTextView(source));
  assert.ok(parsed.ok);
  const lowered = lowerSourceTextModule(
    parsed.value,
    source,
    undefined,
    false,
    false,
    undefined,
    true,
  );
  assert.ok(lowered.ok);
  const text = lowered.value.statements.map(printStatement).join("\n");
  // Both operands refill private fields from the materialized object.
  assert.equal(
    text.match(/=matchObjectShape\([^;]*constructShape\)/g)?.length,
    2,
  );
  assert.doesNotMatch(text, /if\(\(! \$\w+\)\)break \$inl/);
});

test("materialized operands match JavaScript semantics", () => {
  assertSame(`
function run(n) {
  let acc = 0;
  const origin = new Point(1, 2);
  for (let i = 0; i < n; i++) {
    const p = new Point(i, 1);
    acc = (acc + p.dot(origin)) | 0;
  }
  return acc;
}
for (let j = 0; j < 3; j++) print(run(50));
`);
});

test("inlined reads observe changes made through an escaped alias", () => {
  assertSame(`
const kept = [];
function keep(o) { kept.push(o); }
function run(n, change) {
  let acc = 0;
  const origin = new Point(1, 2);
  for (let i = 0; i < n; i++) {
    const p = new Point(i, 1);
    acc += p.dot(origin);
    if (i === 3) keep(origin);
    if (i > 3) change(kept[kept.length - 1], i);
  }
  return acc;
}
print(run(12, (o, i) => { o.x = i; }));
print(run(12, (o, i) => { o.x = i + 0.5; o.extra = i; }));
print(run(12, (o, i) => { if (i === 6) delete o.y; }));
print(run(12, (o, i) => { if (i === 6) o.x = "7"; }));
print(run(12, (o, i) => {
  if (i === 6) Object.defineProperty(o, "x", { get() { return 100; } });
}));
print(run(12, (o, i) => { if (i === 6) Object.freeze(o); }));
print(run(12, (o, i) => {
  if (i === 6) Object.setPrototypeOf(o, { y: 9 });
}));
`);
});

test("a returned materialized object keeps its identity", () => {
  assertSame(`
const kept = [];
function keep(o) { kept.push(o); }
function run(n) {
  let same = 0;
  const origin = new Point(1, 2);
  for (let i = 0; i < n; i++) {
    if (i === 2) keep(origin);
    const again = origin.self();
    if (i > 2 && again === kept[0]) same++;
    if (i > 2) again.x = i;
    if (i > 2 && kept[0].x === i) same++;
  }
  return same + ":" + origin.sum();
}
print(run(9));
`);
});

test("stores through one operand are visible in a materialized other", () => {
  assertSame(`
class Cell {
  constructor(v) { this.v = v; }
  add(o) { this.v = this.v + o.v; return this.v + o.v; }
}
const kept = [];
function keep(o) { kept.push(o); }
function run(n) {
  let acc = 0;
  const a = new Cell(1);
  for (let i = 0; i < n; i++) {
    if (i === 2) keep(a);
    if (i > 2) acc += kept[0].add(a);
    acc += a.add(a) % 1000;
    acc = acc % 100000;
  }
  return acc;
}
print(run(9)); print(run(9));
`);
});

test("a cold method lookup keeps the object in private fields", () => {
  const source =
    point +
    `function run(n) {
  const p = new Point(1, 2);
  let acc = 0;
  for (let i = 0; i < n; i++) acc = (acc + p.sum()) | 0;
  return acc;
}`;
  const parsed = parseModule(createSourceTextView(source));
  assert.ok(parsed.ok);
  const lowered = lowerSourceTextModule(
    parsed.value,
    source,
    undefined,
    false,
    false,
    undefined,
    true,
  );
  assert.ok(lowered.ok);
  const text = lowered.value.statements.map(printStatement).join("\n");
  assert.match(
    text,
    /\.inheritedSlot === \(0\)\)*\) \|\| warmConstructedMethod\([^,]+,"sum",\$errors,/,
  );
});

test("cold lookups of changing methods match JavaScript semantics", () => {
  assertSame(`
class Counter {
  constructor() { this.n = 0; }
  add(k) { this.n = (this.n + k) | 0; }
}
function count(n, change) {
  const c = new Counter();
  for (let i = 0; i < n; i++) {
    if (i === change) Counter.prototype.add = function (k) { this.n -= k; };
    c.add(i & 3);
  }
  return c.n;
}
print(count(10, -1));
print(count(10, 5));
print(count(10, -1));
delete Counter.prototype.add;
try { count(3, -1); print("missing"); } catch (e) { print(e instanceof TypeError); }
let reads = 0;
Object.defineProperty(Counter.prototype, "add", {
  configurable: true,
  get() { reads++; return function (k) { this.n += k * 2; }; },
});
print(count(4, -1));
print(reads);
`);
});

test("a method site shared by two shapes matches JavaScript semantics", () => {
  assertSame(`
class Base { constructor() { this.n = 1; } get() { return this.n; } }
function read(o) { return o.get(); }
function run(k) {
  const b = new Base();
  let acc = 0;
  for (let i = 0; i < k; i++) {
    acc += b.get();
    if (i === 3) b.extra = 5;
    acc += read(b);
  }
  return acc + (b.extra ?? 0);
}
for (let j = 0; j < 3; j++) print(run(6));
`);
});

const counters = `class Counter {
  constructor() { this.n = 0; }
  add(k) { if (k === 2) return this; this.n = (this.n + k) | 0; return this; }
}
class Log {
  constructor() { this.last = 0; }
  add(k) { this.last = k; kept.push(this); return this.last; }
}
const kept = [];
`;

test("an unused `return this` leaves the object in private fields", () => {
  const source =
    counters +
    `function run(n) {
  const c = new Counter();
  for (let i = 0; i < n; c.add(1), i++) c.add(i & 3);
  return c.n;
}
new Log().add(1);`;
  const parsed = parseModule(createSourceTextView(source));
  assert.ok(parsed.ok);
  const lowered = lowerSourceTextModule(
    parsed.value,
    source,
    undefined,
    false,
    false,
    undefined,
    true,
  );
  assert.ok(lowered.ok);
  const text = lowered.value.statements.map(printStatement).join("\n");
  assert.equal(text.match(/warmConstructedMethod\([^,]+,"add"/g)?.length, 2);
});

test("used and unused `return this` match JavaScript semantics", () => {
  assertSame(`${counters}
function unused(n) {
  const c = new Counter();
  for (let i = 0; i < n; c.add(1), i++) c.add(i & 3);
  return c.n;
}
function used(n) {
  const c = new Counter();
  let same = 0;
  for (let i = 0; i < n; i++) {
    c.add(1);
    if (c.add(i & 3) === c) same++;
    c.add(1).add(3);
  }
  return same + ":" + c.n;
}
function swapped(n) {
  const c = new Counter();
  for (let i = 0; i < n; i++) {
    if (i === 2) Counter.prototype.add = Log.prototype.add;
    c.add(i);
  }
  return c.n + ":" + c.last + ":" + (kept[kept.length - 1] === c);
}
for (let j = 0; j < 3; j++) { print(unused(9)); print(used(9)); }
print(swapped(5));
print(kept.length);
`);
});
