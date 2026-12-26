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
