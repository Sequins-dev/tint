// Shared argv-dispatched native suites for typed classes (C1, C2, and C3):
//   - `typed-classes-suite` (14 typed normal-heap cases, `requireTyped: true`)
//   - `typed-classes-gc-suite` (3 typed small-heap GC cases, `requireTyped: true`)
//   - `typed-classes-fallback-suite` (5 general-fallback cases, asserting every
//     case module falls back to the general partition individually)
//
// Each case runs in its own isolated LLDB process while sharing one compiled
// binary per resource/partition profile across `native-typed-classes.test.ts`
// and `native-typed-classes-c3.test.ts` (co-located on the same CI shard).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import {
  nodeProcessModule,
  parseFixtureModule,
  runNativeSuiteCase,
  typedCaseDispatcher,
} from "./native-suite-runner.ts";

const semantics = `let log = "";
function note(text: string): number {
  log += text + ";";
  return log.length;
}
function early(): string {
  try {
    return new Late().name;
  } catch (e) {
    return e instanceof Error ? "threw" : "other";
  }
}
const before = 0;
class Late {
  name: string = "late";
}
class Counter {
  static created: number = note("static created");
  static label: string = "counter";
  static last: Counter | undefined;
  first: number = note("first");
  count: number;
  readonly label: string = "c" + String(note("label"));
  last: number | undefined;
  constructor(start: number) {
    note("body " + String(start));
    this.count = start;
    Counter.created += 1;
    Counter.last = this;
  }
  step(by: number): number {
    this.count += by;
    return this.count;
  }
  describe(): string {
    return this.label + ":" + String(this.count);
  }
  static summary(): string {
    return Counter.label + "/" + String(Counter.created);
  }
}
const after = note("after class " + early());
class Account {
  balance: number;
  readonly owner: string;
  constructor(owner: string, balance: number) {
    this.owner = owner;
    this.balance = balance;
  }
  deposit(amount: number): number {
    this.balance += amount;
    return this.balance;
  }
}
interface Plain {
  readonly count: number;
}
function check(value: unknown): string {
  return String(value instanceof Counter) + "/" + String(value instanceof Account);
}
export function trace(): string {
  const a = new Counter(1);
  const b = new Counter(10);
  note(String(a.step(2)) + "," + String(b.step(3)));
  note(a.describe());
  note(String(a.step === b.step));
  note(Counter.summary());
  note(String(Counter.last === b));
  const before = a.last;
  note(before === undefined ? "undefined" : "set");
  a.last = 5;
  const later = a.last;
  note(later === undefined ? "undefined" : String(later));
  note(String(a instanceof Counter) + "," + check(a) + "," + check(b));
  const account = new Account("ada", 10);
  account.deposit(5);
  note(String(account.deposit(27)) + account.owner + check(account));
  const plain: Plain = { count: 1 };
  note(check(plain) + check(3) + check(undefined) + check(Counter));
  a.step = (by: number): number => by * 100;
  note(String(a.step(2)) + "," + String(b.step(1)));
  Counter.prototype.describe = function (this: Counter): string {
    return "changed " + String(this.count);
  };
  note(a.describe() + "," + b.describe());
  Counter.label = "renamed";
  note(Counter.summary());
  note(typeof Counter + "," + typeof a.describe);
  return log;
}
`;

const failuresAndCollection = `let log = "";
function note(text: string): number {
  log += text + ";";
  return log.length;
}
function boom(text: string): number {
  throw new Error(text);
}
class Fragile {
  a: number = note("a");
  b: number;
  c: number = note("c");
  constructor(fail: number) {
    if (fail === 1) boom("body");
    this.b = fail + 1;
  }
}
class FailsInField {
  a: number = note("x");
  b: number = boom("field");
  c: number = note("never");
}
class Link {
  value: number;
  next: Link | undefined;
  constructor(value: number, next: Link | undefined) {
    this.value = value;
    this.next = next;
  }
  total(): number {
    let sum = 0;
    let node: Link | undefined = this;
    while (node !== undefined) {
      sum = (sum + node.value) % 1000003;
      node = node.next;
    }
    return sum;
  }
}
class Churn {
  x: number;
  y: number;
  constructor(x: number) {
    this.x = x;
    this.y = x * 2;
  }
  mix(): number {
    return this.x + this.y;
  }
}
export function trace(): string {
  try {
    new Fragile(1);
    note("no throw");
  } catch (e) {
    note(e instanceof Error ? e.message : "?");
  }
  try {
    new FailsInField();
    note("no throw");
  } catch (e) {
    note(e instanceof Error ? e.message : "?");
  }
  const fragile = new Fragile(4);
  note(String(fragile.b) + "," + String(fragile.a) + "," + String(fragile.c));
  let head: Link | undefined = undefined;
  let churn = 0;
  for (let i = 0; i < 4000; i++) {
    head = new Link(i, head);
    for (let j = 0; j < 8; j++) churn = (churn + new Churn(i + j).mix()) % 1000003;
  }
  note(String(head === undefined ? -1 : head.total()) + "," + String(churn));
  note(String(head instanceof Link) + "," + String(head !== undefined && head.next instanceof Link));
  return log;
}
`;

// TypeScript lets an object literal be typed as a class instance: such
// values are plain objects, and accesses through the class type dispatch on
// both layouts.
const classTypedLiteral = `class Box {
  value: number = 1;
  read(): number {
    return this.value;
  }
}
function make(literal: boolean): Box {
  if (literal)
    return {
      value: 2,
      read(): number {
        return 20;
      },
    };
  return new Box();
}
function total(boxes: Box[]): number {
  let sum = 0;
  for (const box of boxes) sum += box.read() + box.value;
  return sum;
}
export function trace(): string {
  const a = make(false),
    b = make(true);
  return (
    String(a.read()) + "," + String(b.read()) + "," +
    String(a instanceof Box) + "," + String(b instanceof Box) + "," +
    String(total([a, b, a]))
  );
}
`;

// Required fields read before their first assignment: through a method the
// constructor calls, through `this` escaping to another function, and by a
// numeric update. The reads give `undefined` exactly; such fields are
// stored `undefined`-capable and their reads are speculative general values.
const unprovenFields = `class Early {
  x: number;
  label: string;
  flag: boolean;
  seen: string;
  constructor() {
    this.seen = this.describe();
    this.x = 1;
    this.label = "l";
    this.flag = true;
  }
  describe(): string {
    return (
      String(this.x) + "," + String(this.label) + "," + String(this.flag) + "," +
      String(this.x === undefined) + "," + String(this.x + 1) + "," +
      typeof this.label + "," + (this.flag ? "yes" : "no") + "," + \`\${this.label}\`
    );
  }
}
function capture(note: Note): string {
  return String(note.count) + ":" + note.title;
}
class Note {
  title: string;
  count: number;
  observed: string;
  constructor(title: string) {
    this.title = title;
    this.observed = capture(this);
    this.count = 2;
  }
}
class Tally {
  total: number;
  log: string;
  constructor() {
    this.bump();
    this.log = this.show();
    this.total = 3;
    this.bump();
  }
  bump(): void {
    this.total += 1;
  }
  show(): string {
    return String(this.total);
  }
}
export function trace(): string {
  const early = new Early(),
    note = new Note("n"),
    tally = new Tally();
  return [
    early.seen,
    early.describe(),
    note.observed,
    String(note.count),
    tally.log,
    String(tally.total),
    String("count" in note),
  ].join("|");
}
`;

// An `undefined` read reaching a written `number` result is outside the
// result's contract: a TypeError (docs/unified-pipeline.md, contracts), where
// untyped JavaScript would return `undefined`.
const unprovenContract = `class Early {
  x: number;
  seen: string;
  constructor() {
    this.seen = this.probe();
    this.x = 1;
  }
  probe(): string {
    try {
      return String(this.read());
    } catch (error) {
      return error instanceof TypeError ? "TypeError" : "other";
    }
  }
  read(): number {
    return this.x;
  }
}
export function trace(): string {
  const early = new Early();
  return early.seen + "," + early.probe();
}
`;

// A base constructor dispatching to a subclass override reads the subclass
// field before its initializer runs (C2): the general path observes
// `undefined` exactly.
const uninitializedReads = `class Base {
  seen: string;
  constructor() {
    this.seen = this.describe();
  }
  describe(): string {
    return "base";
  }
}
class Derived extends Base {
  label: string = "derived";
  describe(): string {
    return String(this.label);
  }
}
export function trace(): string {
  const derived = new Derived();
  return derived.seen + "," + derived.label;
}
`;

// Constructors calling the class's own methods, which read assigned fields
// and assign others: the checker analyzes the calls in place, so these
// classes stay typed.
const constructorMethodCalls = `class Grid {
  width: number;
  height: number;
  cells: number[];
  total: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.cells = [];
    this.fill();
    this.total = this.sum();
  }
  fill(): void {
    for (let i = 0; i < this.width * this.height; i++) this.cells.push(i % 7);
  }
  sum(): number {
    let total = 0;
    for (const cell of this.cells) total += cell;
    return total;
  }
}
class Account {
  owner: string;
  balance: number;
  label: string = "account";
  history: string[];
  constructor(owner: string) {
    this.owner = owner;
    this.balance = 0;
    this.history = [];
    this.record("open " + this.describe());
  }
  describe(): string {
    return this.label + ":" + this.owner;
  }
  record(entry: string): void {
    this.history.push(entry);
  }
}
export function trace(): string {
  const grid = new Grid(5, 4);
  const account = new Account("ada");
  return String(grid.total) + "," + account.history.join("|");
}
`;

// `delete` of fields that admit undefined (optional, `| undefined`,
// `unknown`) and of an optional interface property: the property becomes
// absent (`in` is false, reads give undefined) until written again.
const optionalDeletes = `class Note {
  title: string;
  body?: string;
  count: number | undefined;
  extra: unknown = "x";
  constructor(title: string) {
    this.title = title;
    this.body = "text";
    this.count = 3;
  }
}
interface Options {
  name: string;
  limit?: number;
}
function presence(note: Note): string {
  return [
    "body" in note,
    "count" in note,
    "extra" in note,
    note.body === undefined,
    note.count === undefined,
    note.extra === undefined,
  ].join(",");
}
export function trace(): string {
  const note = new Note("a");
  const before = presence(note);
  const removed = [delete note.body, delete note.count, delete note.extra, delete note.body].join(",");
  const after = presence(note);
  note.body = "again";
  note.extra = 1;
  const restored = presence(note) + "," + (note.body ?? "none");
  const options: Options = { name: "x", limit: 5 };
  const removedOption = String(delete options.limit);
  const optionAfter = String("limit" in options) + "," + String(options.limit === undefined);
  options.limit = 7;
  const optionRestored = String("limit" in options) + "," + String(options.limit ?? -1);
  return [before, removed, after, restored, removedOption, optionAfter, optionRestored, note.title].join("|");
}
`;

// TypeScript-only class syntax: heritage type arguments, `implements`, index
// signatures, overload signatures and optional methods. Erasure drops the
// types; the typed checker does not lower these classes yet, so the module
// takes the general path.
const typeScriptClassSyntax = `interface Shape {
  area(): number;
}
interface Named {
  name: string;
}
class Base<T> {
  value: T;
  constructor(value: T) {
    this.value = value;
  }
}
class Square extends Base<number> implements Shape, Named {
  name: string = "square";
  [key: string]: unknown;
  constructor(side: number);
  constructor(side: number, label: string);
  constructor(side: number, label?: string) {
    super(side);
    if (label !== undefined) this.name = label;
  }
  area(): number {
    return this.value * this.value;
  }
  scale(by: number): number;
  scale(by: string): number;
  scale(by: number | string): number {
    return typeof by === "number" ? this.value * by : -1;
  }
  describe?(): string {
    return this.name + ":" + String(this.area());
  }
  later?(): void;
}
export function trace(): string {
  const square = new Square(3, "box");
  const shape: Shape = square;
  return [
    String(shape.area()), square.describe?.() ?? "none", String(square.scale(2)),
    String(square.scale("x")), String(square.later === undefined), String("later" in square),
  ].join("|");
}
`;

// Accessors: getter and setter closures live in hidden prototype (or
// constructor state) slots and are called with the receiver, including
// compound assignment, a throwing getter, a getter called during
// construction, `in`, and reads through a data-only interface.
const accessors = `let log = "";
class Temperature {
  celsius: number;
  seen: string;
  constructor(celsius: number) {
    this.seen = this.label;
    this.celsius = celsius;
  }
  get fahrenheit(): number {
    log += "get;";
    return this.celsius * 9 / 5 + 32;
  }
  set fahrenheit(value: number) {
    log += "set " + String(value) + ";";
    this.celsius = (value - 32) * 5 / 9;
  }
  get label(): string {
    return String(this.celsius) + "C";
  }
  get broken(): number {
    throw new RangeError("no reading");
  }
  static scale: string = "metric";
  static get describe(): string {
    return "scale:" + Temperature.scale;
  }
  static set describe(value: string) {
    Temperature.scale = value;
  }
}
interface Labeled {
  readonly label: string;
}
function read(value: Temperature): string {
  return value.label;
}
export function trace(): string {
  const t = new Temperature(100);
  const before = t.fahrenheit;
  t.fahrenheit = 32;
  t.fahrenheit += 18;
  let caught = "none";
  try {
    caught = String(t.broken);
  } catch (error) {
    caught = error instanceof RangeError ? error.message : "other";
  }
  Temperature.describe = "imperial";
  const labeled: Labeled = t;
  return [
    String(before), String(t.celsius), t.label, t.seen, Temperature.describe,
    caught, String("label" in t), labeled.label, read(t), log,
  ].join("|");
}
`;

// Class values reaching general code (a dynamic object, a thrown value, an
// exported `unknown` result) need record views (step 4); until then the
// module takes the general path and runs with JavaScript semantics, never
// as a raw record and never as a build error.
const classEscape = `class Point {
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
  sum(): number {
    return this.x + this.y;
  }
}
export function exposed(): unknown {
  return new Point(1, 2);
}
function roundTrip(value: unknown): number {
  return value instanceof Point ? value.sum() : -1;
}
export function trace(): string {
  const point = new Point(3, 4);
  const bag: Record<string, unknown> = {};
  bag.point = point;
  const stored = bag.point;
  let keys = "none";
  if (typeof stored === "object" && stored !== null) keys = Object.keys(stored).join(",");
  let thrown = "none";
  try {
    throw point;
  } catch (error) {
    thrown = String(roundTrip(error));
  }
  return [keys, String(roundTrip(stored)), String(roundTrip(exposed())), thrown, JSON.stringify(point)].join("|");
}
`;

// Class instances and object literals behind one interface with methods:
// member calls through a method signature pass the object as the receiver,
// so class methods and arrow functions both implement it.
const interfaceMethods = `interface Shape {
  readonly name: string;
  area(): number;
  scaled(by: number): number;
}
class Square implements Shape {
  name: string = "square";
  side: number;
  constructor(side: number) {
    this.side = side;
  }
  area(): number {
    return this.side * this.side;
  }
  scaled(by: number): number {
    return this.area() * by;
  }
}
class Circle {
  name: string = "circle";
  r: number;
  constructor(r: number) {
    this.r = r;
  }
  area(): number {
    return 3 * this.r * this.r;
  }
  scaled(by: number): number {
    return this.area() * by * 2;
  }
}
function total(shapes: Shape[]): number {
  let sum = 0;
  for (const shape of shapes) sum += shape.area() + shape.scaled(2);
  return sum;
}
export function trace(): string {
  const literal: Shape = {
    name: "literal",
    area: (): number => 7,
    scaled: (by: number): number => by * 10,
  };
  const shapes: Shape[] = [new Square(2), new Circle(1), literal];
  const names = shapes.map((shape: Shape): string => shape.name).join(",");
  return names + "|" + String(total(shapes)) + "|" + String(shapes[0]?.area() ?? -1);
}
`;

// Object-literal methods reading `this` under an interface with method
// signatures: `this` is the interface (TypeScript's noImplicitThis), and
// calls through the signature pass the object, as for class instances.
const literalMethods = `interface Counter {
  count: number;
  bump(by: number): number;
  label(): string;
}
class Tally implements Counter {
  count: number = 10;
  bump(by: number): number {
    this.count += by;
    return this.count;
  }
  label(): string {
    return "tally:" + String(this.count);
  }
}
function drive(counter: Counter, times: number): string {
  for (let i = 0; i < times; i++) counter.bump(i);
  return counter.label();
}
export function trace(): string {
  const literal: Counter = {
    count: 0,
    bump(by: number): number {
      this.count += by * 2;
      return this.count;
    },
    label() {
      return "literal:" + String(this.count);
    },
  };
  return [drive(literal, 4), drive(new Tally(), 3), String(literal.bump(1))].join("|");
}
`;

const inheritanceSemantics = `let log = "";
function note(text: string): number {
  log += text + ";";
  return log.length;
}
function targetName(t: unknown): string {
  if (t === undefined) return "undefined";
  if (t === Base) return "Base";
  if (t === Child) return "Child";
  if (t === GrandChild) return "GrandChild";
  if (t === AutoChild) return "AutoChild";
  return "other";
}
class Base {
  bField: number = note("B.field:" + targetName(new.target));
  x: number;
  constructor(x: number) {
    note("B.ctor:" + String(x) + ":" + targetName(new.target));
    this.x = x;
  }
  baseOnly(): string {
    return "baseOnly:" + String(this.x);
  }
  describe(): string {
    return "B(" + String(this.x) + ")";
  }
  add(delta: number): number {
    return this.x + delta;
  }
}
class Child extends Base {
  cField: number = note("C.field:" + targetName(new.target));
  y: number;
  constructor(x: number, y: number) {
    note("C.pre:" + targetName(new.target));
    super(x);
    note("C.post:" + String(this.x) + ":" + String(this.cField > 0));
    this.y = y;
    note("C.superInCtor:" + super.describe());
  }
  override describe(): string {
    return "C(" + super.describe() + "," + String(this.y) + ")";
  }
  override add(delta: number): number {
    return super.add(delta) + this.y;
  }
}
class GrandChild extends Child {
  gField: number = note("G.field:" + targetName(new.target));
  z: number;
  constructor(x: number, y: number, z: number) {
    note("G.pre:" + targetName(new.target));
    super(x, y);
    this.z = z;
  }
  override describe(): string {
    return "G(" + super.describe() + "," + String(this.z) + ")";
  }
  methodNewTarget(): string {
    return targetName(new.target);
  }
}
class AutoChild extends Base {
  tag: string = "auto:" + String(note("A.field:" + targetName(new.target)));
  override describe(): string {
    return "A(" + super.describe() + "," + this.tag + ")";
  }
}
class Circle {
  readonly kind: "circle" = "circle";
  r: number;
  constructor(r: number) {
    this.r = r;
  }
  measure(): number {
    return this.r * this.r;
  }
}
class Square {
  readonly kind: "square" = "square";
  s: number;
  constructor(s: number) {
    this.s = s;
  }
  measure(): number {
    return this.s * 4;
  }
}
function checkFamily(v: unknown): string {
  return (
    String(v instanceof Base) +
    "/" +
    String(v instanceof Child) +
    "/" +
    String(v instanceof GrandChild) +
    "/" +
    String(v instanceof AutoChild) +
    "/" +
    String(v instanceof Circle)
  );
}
function narrowBase(b: Base): string {
  if (b instanceof GrandChild) return "GC:" + String(b.z);
  if (b instanceof Child) return "C:" + String(b.y);
  return "B:" + String(b.x);
}
function narrowUnion(u: Circle | Square): number {
  const byDisc = u.kind === "circle" ? u.r : u.s;
  const byInst = u instanceof Circle ? u.r * 10 : u.s * 100;
  return u.measure() + byDisc + byInst;
}
export function trace(): string {
  const b = new Base(1);
  const c = new Child(2, 3);
  const g = new GrandChild(4, 5, 6);
  const a = new AutoChild(7);
  note("desc:" + b.describe() + "|" + c.describe() + "|" + g.describe() + "|" + a.describe());
  note("inh:" + g.baseOnly() + "|" + a.baseOnly() + "|" + g.methodNewTarget());
  note("inst:" + checkFamily(b) + "," + checkFamily(c) + "," + checkFamily(g) + "," + checkFamily(a) + "," + checkFamily(42));
  const items: Base[] = [b, c, g, a];
  let sum = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item === undefined) throw "item";
    note("poly:" + item.describe() + ":" + narrowBase(item));
    sum += item.add(10);
  }
  note("sum:" + String(sum));
  // Argument side-effect mutating receiver's own method AFTER method read:
  // JS reads callee first, then evaluates arguments, then invokes original callee.
  const argOrder = new Child(10, 20);
  const r1 = argOrder.add(
    ((): number => {
      argOrder.add = (d: number): number => d * 1000;
      return 5;
    })(),
  );
  const r2 = argOrder.add(5);
  note("argOrder:" + String(r1) + "," + String(r2));
  // Own override and prototype mutation across hierarchy.
  g.describe = (): string => "ownG";
  note("own:" + g.describe() + "|" + c.describe());
  Base.prototype.baseOnly = function (this: Base): string {
    return "mutBase:" + String(this.x);
  };
  note("protoMut:" + b.baseOnly() + "|" + c.baseOnly() + "|" + g.baseOnly());
  // Union of distinct classes.
  note("union:" + String(narrowUnion(new Circle(3))) + "," + String(narrowUnion(new Square(5))));
  return log;
}
`;

const inheritanceErrorsAndGC = `let log = "";
function note(text: string): number {
  log += text + ";";
  return log.length;
}
class Root {
  v: number;
  constructor(v: number, explode: boolean) {
    note("Root:" + String(v));
    if (explode) throw new Error("root-boom");
    this.v = v;
  }
  id(): number {
    return this.v;
  }
}
class BadThisBeforeSuper extends Root {
  extra: number = note("badThis.field");
  constructor() {
    note("before:" + String(this.v));
    super(1, false);
  }
}
class BadSuperArgUsesThis extends Root {
  constructor() {
    super(this.v, false);
  }
}
class BadDoubleSuper extends Root {
  f: number = note("double.field");
  constructor() {
    super(1, false);
    super(2, false);
  }
}
class BadEarlyReturn extends Root {
  constructor(skip: boolean) {
    if (skip) return;
    super(3, false);
  }
}
class BadFallthrough extends Root {
  constructor(call: boolean) {
    if (call) super(4, false);
  }
}
class FinallySuper extends Root {
  f: number = note("finally.field");
  constructor() {
    try {
      return;
    } finally {
      super(5, false);
    }
  }
}
class FieldThrows extends Root {
  bad: number = ((): number => {
    note("fieldThrows");
    throw new Error("field-boom");
  })();
  constructor(rootExplode: boolean) {
    super(6, rootExplode);
    note("never");
  }
}
class GcBase {
  a: number;
  constructor(a: number) {
    this.a = a;
  }
  score(): number {
    return this.a;
  }
}
class GcMid extends GcBase {
  b: number;
  constructor(a: number, b: number) {
    super(a);
    this.b = b;
  }
  override score(): number {
    return super.score() + this.b;
  }
}
class GcLeaf extends GcMid {
  c: number;
  constructor(a: number, b: number, c: number) {
    super(a, b);
    this.c = c;
  }
  override score(): number {
    return super.score() + this.c;
  }
}
function catchKind(fn: () => void): string {
  try {
    fn();
    return "ok";
  } catch (e) {
    if (e instanceof Error) return e.name + ":" + e.message;
    return "non-error";
  }
}
export function trace(): string {
  note("t1:" + (catchKind(() => { new BadThisBeforeSuper(); }).startsWith("ReferenceError") ? "RefErr" : "other"));
  note("t2:" + (catchKind(() => { new BadSuperArgUsesThis(); }).startsWith("ReferenceError") ? "RefErr" : "other"));
  note("t3:" + (catchKind(() => { new BadDoubleSuper(); }).startsWith("ReferenceError") ? "RefErr" : "other"));
  note("t4:" + (catchKind(() => { new BadEarlyReturn(true); }).startsWith("ReferenceError") ? "RefErr" : "other"));
  note("t5:" + catchKind(() => { new BadEarlyReturn(false); }));
  note("t6:" + (catchKind(() => { new BadFallthrough(false); }).startsWith("ReferenceError") ? "RefErr" : "other"));
  note("t7:" + catchKind(() => { new BadFallthrough(true); }));
  const fs = new FinallySuper();
  note("t8:" + String(fs.id()) + ":" + String(fs.f > 0));
  note("t9:" + catchKind(() => { new FieldThrows(true); }));
  note("t10:" + catchKind(() => { new FieldThrows(false); }));
  // GC stress across 3-level hierarchy under small generational heap.
  const kept: GcBase[] = [];
  for (let i = 0; i < 4000; i++) {
    const inst: GcBase =
      i % 3 === 0
        ? new GcBase(i)
        : i % 3 === 1
          ? new GcMid(i, 10)
          : new GcLeaf(i, 10, 100);
    if (i % 100 === 0) kept.push(inst);
  }
  let total = 0;
  let leaves = 0;
  for (let i = 0; i < kept.length; i++) {
    const k = kept[i];
    if (k === undefined) throw "kept";
    total += k.score();
    if (k instanceof GcLeaf) leaves++;
  }
  note("gc:" + String(total) + ":" + String(leaves));
  return log;
}
`;

const inheritanceAccessorsStaticsAndDiscriminants = `let log = "";
function note(text: string): number {
  log += text + ";";
  return log.length;
}
class Base {
  static count: number = 2;
  static tag: string = "base";
  static get scaled(): number {
    return this.count * 10;
  }
  static set scaled(v: number) {
    this.count = v / 10;
  }
  static get banner(): string {
    return "banner:" + this.tag;
  }
  static describeClass(prefix: string): string {
    return prefix + ":" + this.tag + ":" + String(this.count);
  }
  static readViaThis(): number {
    return this.scaled;
  }
  rawScore: number;
  constructor(
    public name: string,
    readonly id: number,
    private secret: number,
  ) {
    this.rawScore = secret;
  }
  get score(): number {
    return this.rawScore;
  }
  set score(v: number) {
    this.rawScore = v;
  }
  get label(): string {
    return this.name + "#" + String(this.id) + ":" + String(this.secret);
  }
  reveal(): number {
    return this.secret + this.rawScore;
  }
}
class InheritedOnly extends Base {
  constructor(name: string, id: number, secret: number, public bonus: number) {
    super(name, id, secret);
  }
  get total(): number {
    return super.score + this.bonus;
  }
}
class FullOverride extends Base {
  static override get scaled(): number {
    return super.scaled + 5;
  }
  static override set scaled(v: number) {
    this.count = (v - 5) / 10;
  }
  static override get banner(): string {
    return super.banner + "+fo";
  }
  static override describeClass(prefix: string): string {
    return super.describeClass(prefix) + "+fo";
  }
  override get score(): number {
    return super.score * 2;
  }
  override set score(v: number) {
    this.rawScore = v + 1;
  }
  override get label(): string {
    return super.label + "!";
  }
}
class GrandChild extends FullOverride {
  static extra(): string {
    return super.describeClass("gc") + ":" + String(super.scaled) + ":" + super.banner;
  }
  override get score(): number {
    return super.score + 1;
  }
  override set score(v: number) {
    this.rawScore = v + 2;
  }
}
function readScore(item: Base): number {
  return item.score;
}
function readLabel(item: Base): string {
  return item.label;
}
interface ScaledClass {
  readonly scaled: number;
}
function readScaled(cls: ScaledClass): number {
  return cls.scaled;
}
type Shape =
  | { kind: "square"; size: number }
  | { kind: "rect"; w: number; h: number }
  | { kind: "unit"; flag: true; weight: number }
  | { kind: "unit"; flag: false };
function shapeValue(s: Shape): number {
  switch (s.kind) {
    case "square":
      return s.size * s.size;
    case "rect":
      return s.w * s.h;
    case "unit":
      return s.flag ? s.weight : 0;
  }
}
export function trace(): string {
  const b = new Base("b", 1, 10);
  const inh = new InheritedOnly("i", 2, 20, 7);
  const fo = new FullOverride("f", 3, 30);
  const gc = new GrandChild("gc", 5, 50);

  note("param:" + b.label + "|" + inh.label + ":" + String(inh.bonus) + "|" + fo.label + "|" + String(b.reveal()));
  note("get:" + String(b.score) + "," + String(inh.score) + "," + String(inh.total) + "," + String(fo.score) + "," + String(gc.score));

  // Inherited setter on InheritedOnly, full overrides on FullOverride & GrandChild.
  inh.score = 25;
  fo.score = 35;
  gc.score = 55;
  note("set:" + String(inh.score) + "," + String(inh.total) + "," + String(fo.score) + "," + String(gc.score));

  // Polymorphic Base[] accessor dispatch (getter + readonly getter).
  const all: Base[] = [b, inh, fo, gc];
  let polySum = 0;
  let polyLabels = "";
  for (let i = 0; i < all.length; i++) {
    const item = all[i];
    if (item === undefined) throw "item";
    polySum += readScore(item);
    polyLabels += readLabel(item) + "/";
  }
  note("poly:" + String(polySum) + "|" + polyLabels);

  // Static field live inheritance, shadowing on derived write, static methods with dynamic this,
  // and static accessors (inherited, overridden, readonly getter override, and super).
  note("st0:" + String(Base.count) + "," + String(InheritedOnly.count) + "," + String(FullOverride.count) + "," + String(GrandChild.count));
  Base.count = 4;
  note("st1:" + String(Base.count) + "," + String(InheritedOnly.count) + "," + String(FullOverride.count) + "," + String(GrandChild.count));
  InheritedOnly.count = 9;
  InheritedOnly.tag = "inh";
  note("st2:" + String(Base.count) + "," + String(InheritedOnly.count) + "," + String(FullOverride.count) + "," + Base.describeClass("B") + "," + InheritedOnly.describeClass("I"));
  note("stAcc0:" + String(Base.scaled) + "," + String(InheritedOnly.scaled) + "," + String(FullOverride.scaled) + "," + String(GrandChild.scaled) + "|" + Base.banner + "|" + InheritedOnly.banner + "|" + FullOverride.banner);
  InheritedOnly.scaled = 70;
  FullOverride.scaled = 65;
  note("stAcc1:" + String(Base.count) + "," + String(InheritedOnly.count) + "," + String(FullOverride.count) + "," + String(GrandChild.count));
  note("stAcc2:" + String(readScaled({ scaled: 99 })) + "," + String(readScaled(Base)) + "," + String(readScaled(InheritedOnly)) + "," + String(readScaled(FullOverride)) + "," + String(readScaled(GrandChild)) + "|" + String(Base.readViaThis()) + "," + String(InheritedOnly.readViaThis()) + "," + String(FullOverride.readViaThis()) + "," + String(GrandChild.readViaThis()));
  note("stSuper:" + FullOverride.describeClass("F") + "|" + GrandChild.extra());

  // Non-readonly single-literal discriminant narrowing.
  const shapes: Shape[] = [
    { kind: "square", size: 6 },
    { kind: "rect", w: 4, h: 5 },
    { kind: "unit", flag: true, weight: 13 },
    { kind: "unit", flag: false },
  ];
  let areaSum = 0;
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i];
    if (s === undefined) throw "shape";
    areaSum += shapeValue(s);
  }
  note("disc:" + String(areaSum));
  return log;
}
`;

const inheritanceUnsupportedFallback = `class Base {
  x: number;
  constructor(x: number) {
    this.x = x;
  }
}
class ReturningObject extends Base {
  constructor(x: number) {
    super(x);
    return new Base(x * 10);
  }
}
export function trace(): string {
  const r = new ReturningObject(7);
  return String(r.x) + ":" + String(r instanceof Base) + ":" + String(r instanceof ReturningObject);
}
`;

const privateElementsAndBrandChecks = `let log = "";
function note(text: string): number {
  log += text + ";";
  return log.length;
}
function catchErr(fn: () => void): string {
  try {
    fn();
    return "ok";
  } catch (e) {
    if (e instanceof TypeError) return "TypeError";
    if (e instanceof Error) return e.name;
    return "other";
  }
}

class Base {
  #x: number = 10;
  readonly #tag: string;
  #opt: number | undefined;
  #earlyCheck: string = this.probeEarly();
  #later: number = 99;
  static #count: number = 0;
  static #prefix: string = "B";

  constructor(tag: string) {
    this.#tag = tag;
    Base.#count += 1;
    this.duringSuper();
  }
  duringSuper(): void {}
  probeEarly(): string {
    const hasLater = #later in this;
    const readErr = catchErr(() => {
      const v = this.#later;
      note("bad:" + String(v));
    });
    const writeErr = catchErr(() => {
      this.#later = 1;
    });
    return String(hasLater) + "/" + readErr + "/" + writeErr;
  }
  #double(): number {
    return this.#x * 2;
  }
  get #scaled(): number {
    return this.#x * 10;
  }
  set #scaled(v: number) {
    this.#x = v / 10;
  }
  get #onlyGet(): string {
    return this.#tag + ":" + String(this.#x);
  }
  set #onlySet(v: string) {
    note("onlySet:" + v);
  }
  static #format(n: number): string {
    return Base.#prefix + "#" + String(n);
  }
  static get #summary(): string {
    return Base.#format(Base.#count);
  }
  static set #summary(p: string) {
    Base.#prefix = p;
  }
  baseInfo(): string {
    this.#opt ??= 7;
    this.#scaled += 50;
    this.#onlySet = "hi";
    return [
      String(this.#x),
      String(this.#double()),
      this.#onlyGet,
      String(this.#opt ?? -1),
      String(this.#later),
      this.#earlyCheck,
    ].join(",");
  }
  addOther(other: Base): number {
    return this.#x + other.#x;
  }
  inspectUnknown(v: unknown): string {
    if (#x in v) {
      return "base:" + String(v.#x) + ":" + String(#double in v) + ":" + String(#scaled in v);
    }
    return "no-base";
  }
  checkStaticBrand(v: unknown): string {
    return String(#count in v) + "/" + String(#format in v) + "/" + String(#summary in v);
  }
  readStaticOn(useDerived: boolean): string {
    const ctor = useDerived ? Derived : Base;
    return String(ctor.#count) + ":" + ctor.#format(ctor.#count) + ":" + ctor.#summary;
  }
  callStaticMethodOn(useDerived: boolean): string {
    const ctor = useDerived ? Derived : Base;
    return ctor.#format(7);
  }
  setPrefixOn(useDerived: boolean, p: string): void {
    const ctor = useDerived ? Derived : Base;
    ctor.#summary = p;
  }
}

class StaticVault {
  static #secret: number = 42;
  static #label: string = "V";
  static #fmt(n: number): string {
    return this.#label + "=" + String(n);
  }
  static get #info(): string {
    return this.#fmt(this.#secret);
  }
  static set #info(v: string) {
    this.#label = v;
  }
  static read(): string {
    return this.#info;
  }
  static rename(v: string): void {
    this.#info = v;
  }
}

class Derived extends Base {
  #x: string = "derived";
  #n: number;
  constructor(tag: string, n: number = 0) {
    super(tag);
    this.#n = n;
  }
  duringSuper(): void {
    note("superHas:" + String(#x in this) + "," + String(#m in this));
    note("superRead:" + catchErr(() => { note(this.#x); }));
    note("superWrite:" + catchErr(() => { this.#x = "oops"; }));
    note("superMethod:" + catchErr(() => { this.#m(); }));
  }
  #m(): string {
    return this.#x + ":" + String(this.#n);
  }
  derivedInfo(): string {
    this.#x += "!";
    this.#n++;
    return this.#m();
  }
  static inspectDerived(v: unknown): string {
    if (#x in v) {
      return "derived:" + v.#x + ":" + String(#m in v);
    }
    return "no-derived";
  }
}

class Sibling {
  #x: number = 555;
  val(): number {
    return this.#x;
  }
}

interface PublicOnly {
  baseInfo(): string;
}

export function trace(): string {
  const b = new Base("b1");
  const d = new Derived("d1", 4);
  const s = new Sibling();
  const plain: PublicOnly = b;
  note("b:" + plain.baseInfo());
  note("d:" + d.baseInfo() + "|" + d.derivedInfo());
  note("cross:" + String(b.addOther(d)));
  // Mutating Base.prototype.baseInfo does not break private methods or accessors.
  Base.prototype.baseInfo = function (this: Base): string {
    return "mutated";
  };
  note("afterProto:" + d.derivedInfo() + "|" + b.inspectUnknown(d));
  note("brands:" + [
    b.inspectUnknown(b),
    b.inspectUnknown(s),
    b.inspectUnknown({ x: 1 }),
    Derived.inspectDerived(d),
    Derived.inspectDerived(b),
    Derived.inspectDerived(s),
  ].join("|"));
  note("primIn:" + [
    catchErr(() => { b.inspectUnknown(42); }),
    catchErr(() => { b.inspectUnknown("str"); }),
    catchErr(() => { b.inspectUnknown(null); }),
    catchErr(() => { b.inspectUnknown(undefined); }),
    catchErr(() => { b.inspectUnknown(true); }),
  ].join(","));
  note("static:" + b.readStaticOn(false) + "|" + StaticVault.read());
  b.setPrefixOn(false, "Z");
  StaticVault.rename("W");
  note("static2:" + b.readStaticOn(false) + "|" + StaticVault.read());
  // Subclass constructor accessing Base's static private members throws TypeError!
  note("subStaticErr:" + [
    catchErr(() => { b.readStaticOn(true); }),
    catchErr(() => { b.callStaticMethodOn(true); }),
    catchErr(() => { b.setPrefixOn(true, "X"); }),
  ].join(","));
  note("staticBrands:" + [
    b.checkStaticBrand(Base),
    b.checkStaticBrand(Derived),
    b.checkStaticBrand(b),
    b.checkStaticBrand(Sibling),
    catchErr(() => { b.checkStaticBrand(123); }),
  ].join("|"));
  note("sib:" + String(s.val()));
  return log;
}
`;

const staticBlocksAndClassExpressions = `let log = "";
function note(text: string): number {
  log += text + ";";
  return log.length;
}
function catchErr(fn: () => void): string {
  try {
    fn();
    return "ok";
  } catch (e) {
    if (e instanceof TypeError) return "TypeError";
    if (e instanceof RangeError) return "RangeError";
    if (e instanceof Error) return e.name + ":" + e.message;
    return "other";
  }
}

// 1. Interleaved static fields and static blocks, including private statics
// and uninitialized static fields assigned inside a static block.
class Ordered {
  static a: number = note("field-a");
  static uninit: number;
  static #secret: number;
  static {
    note("block-1:a=" + String(this.a) + ",hasLate=" + String(#late in this));
    Ordered.uninit = this.a * 10;
    Ordered.#secret = 77;
    let earlyLate = "ok";
    try {
      const x = this.#late;
      note(String(x));
    } catch (e) {
      earlyLate = e instanceof TypeError ? "TypeError" : "other";
    }
    note("block-1:earlyLate=" + earlyLate);
  }
  static b: number = note("field-b:" + String(Ordered.uninit));
  static #late: number = note("field-late");
  static {
    note("block-2:b=" + String(Ordered.b) + ",hasLate=" + String(#late in this) + ",late=" + String(this.#late));
    this.#secret += this.#late;
  }
  static report(): string {
    return String(Ordered.a) + "," + String(Ordered.uninit) + "," + String(Ordered.b) + "," + String(Ordered.#secret);
  }
}

// 2. Static block throw prevents partial publication (inside a function scope).
function failingStaticBlock(): string {
  let reached = false;
  const err = catchErr(() => {
    const Bad = class {
      static x: number = note("bad-x");
      static {
        note("bad-block");
        throw new RangeError("static-boom");
      }
      static y: number = note("bad-y-never");
    };
    reached = typeof Bad === "function";
  });
  return err + ":" + String(reached);
}

// 3. Named and anonymous class expressions, heritage, inner binding identity.
const Named = class Inner {
  #value: number;
  static #tag: string = "inner";
  static {
    note("named-static:" + String(this === Inner) + ":" + Inner.#tag);
  }
  constructor(v: number) {
    this.#value = v;
  }
  #bump(by: number): number {
    this.#value += by;
    return this.#value;
  }
  describe(): string {
    return Inner.#tag + ":" + String(this.#bump(1)) + ":" + String(this instanceof Inner);
  }
  static make(v: number): Inner {
    return new Inner(v);
  }
  static isInner(x: unknown): boolean {
    return #value in x;
  }
};

const AnonBase = class {
  #base: number;
  constructor(n: number) {
    this.#base = n;
  }
  #double(): number {
    return this.#base * 2;
  }
  getBase(): number {
    return this.#double();
  }
  hasBase(x: unknown): boolean {
    return #base in x;
  }
};

const AnonSub = class extends AnonBase {
  #extra: string;
  constructor(n: number, extra: string) {
    super(n);
    this.#extra = extra;
  }
  full(): string {
    return this.#extra + "=" + String(this.getBase());
  }
  static hasExtra(x: unknown): boolean {
    return #extra in x;
  }
};

function makeAdder(delta: number): string {
  const Adder = class LocalAdder {
    #base: number;
    static {
      note("local-static:" + String(delta));
    }
    constructor(start: number) {
      this.#base = start;
    }
    run(): number {
      return this.#base + delta;
    }
  };
  return String(new Adder(10).run()) + "/" + String(new Adder(25).run());
}

export function trace(): string {
  note("ordered:" + Ordered.report());
  note("fail:" + failingStaticBlock());
  const n = Named.make(5);
  note("named:" + n.describe() + ":" + String(Named.isInner(n)) + ":" + String(Named.isInner({})));
  const a = new AnonBase(3);
  const sub = new AnonSub(7, "sub");
  note("anon:" + String(a.getBase()) + "|" + sub.full() + "|" +
    String(a.hasBase(sub)) + "," + String(AnonSub.hasExtra(sub)) + "," + String(AnonSub.hasExtra(a)));
  note("factory:" + makeAdder(4) + "|" + makeAdder(100));
  return log;
}
`;

const privateElementsGC = `class Box {
  #id: number;
  #label: string;
  #next: Box | undefined;
  constructor(id: number, label: string, next: Box | undefined) {
    this.#id = id;
    this.#label = label;
    this.#next = next;
  }
  #score(): number {
    return this.#id + this.#label.length;
  }
  get #summary(): number {
    return this.#score();
  }
  total(): number {
    let sum = 0;
    let cur: Box | undefined = this;
    while (cur !== undefined) {
      sum = (sum + cur.#summary) % 1000003;
      cur = cur.#next;
    }
    return sum;
  }
  static check(x: unknown): boolean {
    return #id in x && #score in x;
  }
}

export function trace(): string {
  let chain: Box | undefined = undefined;
  for (let i = 1; i <= 60; i++) {
    chain = new Box(i, "item-" + String(i), chain);
  }
  for (let i = 0; i < 3000; i++) {
    const tmp = new Box(i, "tmp-" + String(i), undefined);
    if (!Box.check(tmp)) throw new Error("lost brand");
  }
  if (chain === undefined) throw new Error("empty");
  return String(chain.total()) + ":" + String(Box.check(chain)) + ":" + String(Box.check({}));
}
`;

const dynamicHeritageFallback = `class A {
  x: number = 1;
}
function pick(): { new (): A } {
  return A;
}
const Dyn = class extends pick() {
  y: number = 2;
};
export function trace(): string {
  const d = new Dyn();
  return String(d.x + d.y) + ":" + String(d instanceof A);
}
`;

const privateBrandAndSpreadEdgeCases = `class BaseVault {
  #bal: number;
  static #ops: number = 0;
  constructor(initial: number) {
    this.#bal = initial;
  }
  #bump(delta: number): number {
    this.#bal = (this.#bal + delta) | 0;
    return this.#bal;
  }
  get #val(): number {
    return this.#bal * 2;
  }
  set #val(v: number) {
    this.#bal = v | 0;
  }
  step(delta: number): number {
    const a = this.#bump(delta);
    const b = this.#val;
    this.#val = a + b;
    BaseVault.#ops = (BaseVault.#ops + 1) | 0;
    return this.#bal + BaseVault.#ops;
  }
  static hasAll(x: unknown): boolean {
    return #bal in x && #bump in x && #val in x;
  }
  static readOps(): number {
    return BaseVault.#ops;
  }
}

class BrandBase {
  #tag: number;
  constructor(tag: number) {
    this.#tag = tag;
  }
  #double(): number {
    return this.#tag * 2;
  }
  hasBrand(x: unknown): boolean {
    return #tag in x && #double in x;
  }
  readDouble(): number {
    return this.#double();
  }
}

class BrandSub extends BrandBase {
  #extra: number;
  constructor(tag: number, extra: number) {
    super(tag);
    this.#extra = extra;
  }
  total(): number {
    return this.readDouble() + this.#extra;
  }
}

class OtherVault {
  #bal: number = 9;
  val(): number {
    return this.#bal;
  }
}

class TdzBase {
  constructor() {
    this.probe();
  }
  probe(): void {}
}

class TdzDerived extends TdzBase {
  #secret(): number {
    return 99;
  }
  override probe(): void {
    this.#secret();
  }
}

function sumRest(seed: number, ...items: number[]): number {
  let acc = seed;
  for (let i = 0; i < items.length; i++) {
    acc = (acc + (items[i] ?? 0)) | 0;
  }
  return acc;
}

export function trace(): string {
  const parts: string[] = [];
  const v = new BaseVault(5);
  const sub = new BrandSub(5, 11);
  const other = new OtherVault();
  parts.push("step:" + String(v.step(3)) + ":" + String(sub.total()) + ":" + String(BaseVault.readOps()));
  parts.push(
    "brand:" +
      String(BaseVault.hasAll(v)) +
      "," +
      String(BaseVault.hasAll(other)) +
      "," +
      String(BaseVault.hasAll({})) +
      "," +
      String(sub.hasBrand(sub)) +
      "," +
      String(sub.hasBrand(other)),
  );
  let primErr = "none";
  try {
    BaseVault.hasAll(123);
  } catch (e) {
    primErr = e instanceof TypeError ? "TypeError" : "other";
  }
  parts.push("prim:" + primErr + ":" + String(other.val()));
  let tdzErr = "none";
  try {
    new TdzDerived();
  } catch (e) {
    tdzErr = e instanceof TypeError ? "TypeError" : "other";
  }
  parts.push("tdz:" + tdzErr);

  // Dense spread + call rest spread
  const left: number[] = [1, 2, 3];
  const right: number[] = [4, 5];
  const combined: number[] = [...left, 10, ...right];
  parts.push("dense:" + String(combined.length) + ":" + String(sumRest(7, ...combined, ...right)));

  // Side-effecting spread order must remain strictly left-to-right
  const mut = [1, 2];
  const ordered = [...mut, (mut.push(9), 5), ...mut];
  parts.push("order:" + ordered.join(","));

  // Sparse array spread into array literal preserves length/holes (exercises !isDense fallback)
  const sparse: (number | undefined)[] = [1, 2];
  sparse.length = 4;
  sparse[3] = 8;
  const copiedSparse = [...sparse, 9];
  const fmtOpt = (v: number | undefined): string =>
    v === undefined ? "undefined" : String(v);
  parts.push(
    "sparse:" +
      String(copiedSparse.length) +
      ":" +
      fmtOpt(copiedSparse[0]) +
      ":" +
      fmtOpt(copiedSparse[2]) +
      ":" +
      fmtOpt(copiedSparse[3]) +
      ":" +
      fmtOpt(copiedSparse[4]),
  );

  return parts.join("|");
}
`;

export async function expectedTrace(text: string): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), "tint-typed-classes-"));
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

export async function expectedTranspiledTrace(text: string): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), "tint-typed-classes-"));
  try {
    const file = join(directory, "fixture.mjs");
    const output = ts.transpileModule(text, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        useDefineForClassFields: true,
      },
    });
    writeFileSync(file, output.outputText);
    const module = (await import(pathToFileURL(file).href)) as {
      trace(): string;
    };
    return module.trace();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const hierarchyDispatch = `class Shape {
  area(): number {
    return 0;
  }
  scaled(k: number): number {
    return this.area() * k;
  }
}
class Circle extends Shape {
  readonly r: number;
  constructor(r: number) {
    super();
    this.r = r;
  }
  override area(): number {
    return 3 * this.r * this.r;
  }
}
class Rect extends Shape {
  readonly w: number;
  readonly h: number;
  constructor(w: number, h: number) {
    super();
    this.w = w;
    this.h = h;
  }
  override area(): number {
    return this.w * this.h;
  }
}
class Tri extends Shape {
  readonly b: number;
  readonly h: number;
  constructor(b: number, h: number) {
    super();
    this.b = b;
    this.h = h;
  }
  override area(): number {
    return 0.5 * this.b * this.h;
  }
}
class PaddedRect extends Rect {
  readonly pad: number;
  constructor(w: number, h: number, pad: number) {
    super(w, h);
    this.pad = pad;
  }
  override area(): number {
    return super.area() + this.pad;
  }
}
class MutableBase {
  measure(): number {
    return 1;
  }
  doubled(factor: number): number {
    return this.measure() * factor;
  }
}
class MutableSub extends MutableBase {
  readonly v: number;
  constructor(v: number) {
    super();
    this.v = v;
  }
  override measure(): number {
    return this.v;
  }
}
function sumScaled(list: Shape[], factor: number): number {
  let total = 0;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s !== undefined) total += s.scaled(factor);
  }
  return total;
}
function sumDoubled(list: MutableBase[]): number {
  let total = 0;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item !== undefined) total += item.doubled(2);
  }
  return total;
}
export function trace(): string {
  const base = new Shape();
  const circle = new Circle(2);
  const rect = new Rect(3, 4);
  const tri = new Tri(5, 6);
  const padded = new PaddedRect(3, 4, 5);
  const shapes: Shape[] = [base, circle, rect, tri, padded];
  let constSum = 0;
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i];
    if (s !== undefined) constSum += s.scaled(2);
  }
  const varSum = sumScaled(shapes, 3);
  const extracted = base.scaled;
  const extractedCall = extracted.call(rect, 4) + extracted.call(padded, 2);

  const m1 = new MutableSub(5);
  const m2 = new MutableSub(7);
  const mBase = new MutableBase();
  const ms: MutableBase[] = [mBase, m1, m2];
  const beforeMut = sumDoubled(ms);
  MutableSub.prototype.measure = function (this: MutableSub): number {
    return this.v * 10;
  };
  const afterProtoMut = sumDoubled(ms);
  m1.measure = (): number => 100;
  const afterOwnMut = sumDoubled(ms);
  return (
    String(constSum) +
    "|" +
    String(varSum) +
    "|" +
    String(extractedCall) +
    "|" +
    String(beforeMut) +
    "|" +
    String(afterProtoMut) +
    "|" +
    String(afterOwnMut)
  );
}
`;

export const typedClassSources = {
  semantics,
  failuresAndCollection,
  classTypedLiteral,
  unprovenFields,
  unprovenContract,
  uninitializedReads,
  constructorMethodCalls,
  optionalDeletes,
  typeScriptClassSyntax,
  accessors,
  classEscape,
  interfaceMethods,
  literalMethods,
  inheritanceSemantics,
  inheritanceErrorsAndGC,
  inheritanceAccessorsStaticsAndDiscriminants,
  inheritanceUnsupportedFallback,
  privateElementsAndBrandChecks,
  staticBlocksAndClassExpressions,
  privateElementsGC,
  dynamicHeritageFallback,
  privateBrandAndSpreadEdgeCases,
  hierarchyDispatch,
} as const;

export type TypedClassSuiteKind = "typed" | "gc" | "fallback";

export type TypedClassCaseName =
  | "semantics"
  | "collection"
  | "literal"
  | "unproven"
  | "unproven-contract"
  | "uninitialized"
  | "constructor-methods"
  | "delete"
  | "typescript-syntax"
  | "accessors"
  | "escape"
  | "interface-methods"
  | "literal-methods"
  | "inheritance"
  | "inheritance-accessors-statics"
  | "inheritance-errors-gc"
  | "inheritance-fallback"
  | "hierarchy-dispatch"
  | "c3-private"
  | "c3-static-expr"
  | "c3-gc"
  | "c3-fallback"
  | "c3-brand-spread-edges"
  | "parameter-properties";

const parameterPropertiesSemantics = `const log: string[] = [];
class AccessorBase {
  set x(v: number) { log.push("base-setter:" + String(v)); }
  get x(): number { return -1; }
}
class DerivedOverride extends AccessorBase {
  constructor(public override x: number) { super(); }
}
class Stamp {
  created = 1;
  constructor(public name: string, public b = "bee") {}
}
class FrozenBase {}
Object.defineProperty(FrozenBase.prototype, "x", {
  value: 1,
  writable: false,
  configurable: false,
});
Object.freeze(FrozenBase.prototype);
class FrozenDerived extends FrozenBase {
  constructor(public x: number) { super(); }
}
class ReadonlyBox {
  tail = 2;
  constructor(public readonly value: number) {}
}
class ReturnBase {
  base = 1;
}
class ReturnDerived extends ReturnBase {
  constructor(public x: number) {
    super();
    return { other: x + 10 } as unknown as ReturnDerived;
  }
}
export function trace(): string {
  const d = new DerivedOverride(5);
  const s = new Stamp("n");
  const f = new FrozenDerived(9);
  const r = new ReadonlyBox(7);
  const ret = new ReturnDerived(3) as unknown as { other: number; x?: number };
  return [
    "own=" + String(Object.prototype.hasOwnProperty.call(d, "x")),
    "value=" + String(d.x),
    "log=" + log.join(","),
    "stamp=" + JSON.stringify(s),
    "frozenOwn=" + String(Object.prototype.hasOwnProperty.call(f, "x")),
    "frozenVal=" + String(f.x),
    "ro=" + JSON.stringify(r),
    "ret=" + String(ret.other) + ":" + String("x" in ret),
  ].join("|");
}
`;

interface CaseSpec {
  readonly name: TypedClassCaseName;
  readonly kind: TypedClassSuiteKind;
  readonly source: string;
  readonly expected: () => Promise<string>;
}

const caseSpecs: readonly CaseSpec[] = [
  {
    name: "semantics",
    kind: "typed",
    source: semantics,
    expected: () => expectedTrace(semantics),
  },
  {
    name: "literal",
    kind: "typed",
    source: classTypedLiteral,
    expected: () => expectedTrace(classTypedLiteral),
  },
  // Kept in the GC suite (which has no structural `{ label/count }` reads) so
  // these intentionally-unproven class fields do not collide with typed
  // structural interface accesses in the main typed suite.
  {
    name: "unproven",
    kind: "gc",
    source: unprovenFields,
    expected: () => expectedTrace(unprovenFields),
  },
  {
    name: "unproven-contract",
    kind: "gc",
    source: unprovenContract,
    expected: async () => "TypeError,1",
  },
  {
    name: "constructor-methods",
    kind: "typed",
    source: constructorMethodCalls,
    expected: () => expectedTrace(constructorMethodCalls),
  },
  {
    name: "delete",
    kind: "typed",
    source: optionalDeletes,
    expected: () => expectedTrace(optionalDeletes),
  },
  {
    name: "accessors",
    kind: "typed",
    source: accessors,
    expected: () => expectedTrace(accessors),
  },
  {
    name: "interface-methods",
    kind: "typed",
    source: interfaceMethods,
    expected: () => expectedTrace(interfaceMethods),
  },
  {
    name: "literal-methods",
    kind: "typed",
    source: literalMethods,
    expected: () => expectedTrace(literalMethods),
  },
  {
    name: "inheritance",
    kind: "typed",
    source: inheritanceSemantics,
    expected: () => expectedTrace(inheritanceSemantics),
  },
  {
    name: "inheritance-accessors-statics",
    kind: "typed",
    source: inheritanceAccessorsStaticsAndDiscriminants,
    expected: () =>
      expectedTranspiledTrace(inheritanceAccessorsStaticsAndDiscriminants),
  },
  {
    name: "hierarchy-dispatch",
    kind: "typed",
    source: hierarchyDispatch,
    expected: () => expectedTrace(hierarchyDispatch),
  },
  {
    name: "c3-private",
    kind: "typed",
    source: privateElementsAndBrandChecks,
    expected: () => expectedTrace(privateElementsAndBrandChecks),
  },
  {
    name: "c3-static-expr",
    kind: "typed",
    source: staticBlocksAndClassExpressions,
    expected: () => expectedTrace(staticBlocksAndClassExpressions),
  },
  {
    name: "c3-brand-spread-edges",
    kind: "typed",
    source: privateBrandAndSpreadEdgeCases,
    expected: () => expectedTrace(privateBrandAndSpreadEdgeCases),
  },

  {
    name: "collection",
    kind: "gc",
    source: failuresAndCollection,
    expected: () => expectedTrace(failuresAndCollection),
  },
  {
    name: "inheritance-errors-gc",
    kind: "gc",
    source: inheritanceErrorsAndGC,
    expected: () => expectedTrace(inheritanceErrorsAndGC),
  },
  {
    name: "c3-gc",
    kind: "gc",
    source: privateElementsGC,
    expected: () => expectedTrace(privateElementsGC),
  },

  {
    name: "uninitialized",
    kind: "fallback",
    source: uninitializedReads,
    expected: () => expectedTrace(uninitializedReads),
  },
  {
    name: "typescript-syntax",
    kind: "fallback",
    source: typeScriptClassSyntax,
    expected: () => expectedTrace(typeScriptClassSyntax),
  },
  {
    name: "escape",
    kind: "fallback",
    source: classEscape,
    expected: () => expectedTrace(classEscape),
  },
  {
    name: "inheritance-fallback",
    kind: "fallback",
    source: inheritanceUnsupportedFallback,
    expected: () => expectedTrace(inheritanceUnsupportedFallback),
  },
  {
    name: "c3-fallback",
    kind: "fallback",
    source: dynamicHeritageFallback,
    expected: () => expectedTrace(dynamicHeritageFallback),
  },
  {
    name: "parameter-properties",
    kind: "fallback",
    source: parameterPropertiesSemantics,
    expected: () => expectedTranspiledTrace(parameterPropertiesSemantics),
  },
];

const cachedExpected = new Map<TypedClassCaseName, Promise<string>>();

export function expectedForTypedClassCase(
  name: TypedClassCaseName,
): Promise<string> {
  let pending = cachedExpected.get(name);
  if (pending === undefined) {
    const spec = caseSpecs.find((entry) => entry.name === name);
    if (spec === undefined) throw Error("unknown typed-class case: " + name);
    pending = spec.expected();
    cachedExpected.set(name, pending);
  }
  return pending;
}

function withComparison(text: string, expected: string): string {
  return (
    text +
    `export function run(): number { return trace() === ${JSON.stringify(expected)} ? 42 : 1; }\n`
  );
}

function generalRunDispatcher(
  cases: readonly { readonly name: string; readonly specifier: string }[],
): string {
  const branches = cases
    .map(
      ({ name, specifier }) =>
        `  case ${JSON.stringify(name)}:\n    process.exitCode = (await import(${JSON.stringify(specifier)})).run();\n    break;`,
    )
    .join("\n");
  return `import process, { argv } from "node:process";
switch (argv[1]) {
${branches}
  default:
    process.exitCode = 99;
    break;
}
`;
}

async function prepareSuiteCases(kind: TypedClassSuiteKind) {
  const matching = caseSpecs.filter((spec) => spec.kind === kind);
  return Promise.all(
    matching.map(async (spec) => ({
      name: spec.name,
      specifier: "./" + spec.name + ".ts",
      id: "fixture:typed-classes-" + spec.name,
      text: withComparison(
        spec.source,
        await expectedForTypedClassCase(spec.name),
      ),
    })),
  );
}

async function buildTypedClassSuite(
  kind: TypedClassSuiteKind,
): Promise<string> {
  const cases = await prepareSuiteCases(kind);
  if (kind === "fallback") {
    const dispatcher = generalRunDispatcher(cases);
    return sharedFixtureImage(
      "typed-classes-fallback-suite",
      [dispatcher, ...cases.map((entry) => entry.text)],
      () => {
        const previousFallback = process.env.TINT_GENERAL_FALLBACK;
        delete process.env.TINT_GENERAL_FALLBACK;
        let partition: readonly string[] | undefined;
        try {
          const built = prepareHostedFixture(
            dispatcher,
            "typed-classes-fallback-suite",
            [
              ["node:process", nodeProcessModule],
              ...cases.map(({ specifier, id }): [string, string] => [
                specifier,
                id,
              ]),
            ],
            cases.map(({ id, text }) => parseFixtureModule(id, text)),
            [],
            [],
            {
              managedBytes: 67108864,
              allocationCapacity: 1048576,
              onGeneralFallback(modules) {
                partition = modules;
              },
            },
          );
          assert.ok(
            partition !== undefined,
            "expected general fallback partition",
          );
          for (const entry of cases)
            assert.ok(
              partition.includes(entry.id),
              `expected ${entry.id} in general fallback partition: ${JSON.stringify(partition)}`,
            );
          return built;
        } finally {
          if (previousFallback !== undefined)
            process.env.TINT_GENERAL_FALLBACK = previousFallback;
        }
      },
    );
  }
  const suiteName =
    kind === "gc" ? "typed-classes-gc-suite" : "typed-classes-suite";
  const dispatcher = typedCaseDispatcher(cases);
  const options =
    kind === "gc"
      ? ({
          requireTyped: true,
          runtimeEntry: "initializeGenerationalRuntime",
          managedBytes: 4194304,
          allocationCapacity: 262144,
          rootCapacity: 65536,
        } as const)
      : ({
          requireTyped: true,
          managedBytes: 67108864,
          allocationCapacity: 1048576,
        } as const);
  return sharedFixtureImage(
    suiteName,
    [dispatcher, ...cases.map((entry) => entry.text)],
    () =>
      prepareHostedFixture(
        dispatcher,
        suiteName,
        [
          ["node:process", nodeProcessModule],
          ...cases.map(({ specifier, id }): [string, string] => [
            specifier,
            id,
          ]),
        ],
        cases.map(({ id, text }) => parseFixtureModule(id, text)),
        [],
        [],
        options,
      ),
  );
}

/** Run one typed-classes case natively in its own isolated LLDB process using
 * its shared cached suite binary. */
export async function runTypedClassSuiteCase(
  name: TypedClassCaseName,
): Promise<void> {
  const spec = caseSpecs.find((entry) => entry.name === name);
  if (spec === undefined) throw Error("unknown typed-class case: " + name);
  const binary = await buildTypedClassSuite(spec.kind);
  runNativeSuiteCase(binary, [name], { cleanup: true });
}
