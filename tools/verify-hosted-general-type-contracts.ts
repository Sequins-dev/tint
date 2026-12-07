import { createSourceModuleLoader } from "@tint/typescript/modules";
import { verifyHostedFixture } from "./hosted-fixture.ts";
import { createHostedSourceValidator } from "./source-validation.ts";

const untypedSource = `export function write(target, key, value) { target[key] = value; }
export function call(fn, value) { return fn(value); }
export function push(list, value) { list.push(value); }
export function remove(target, key) { return delete target[key]; }
export function mapSet(map, key, value) { map.set(key, value); }
export function mapDelete(map, key) { return map.delete(key); }
export function setAdd(set, value) { set.add(value); }
export function reflectSet(target, key, value) { return Reflect.set(target, key, value); }
export function assignProp(target, key, value) { return Object.assign(target, { [key]: value }); }
export function defineProp(target, key, descriptor) { return Object.defineProperty(target, key, descriptor); }
export function constructBrokenOverride(Base) {
  class Broken extends Base {
    mode;
    constructor() { super(1); }
  }
  return new Broken();
}
`;

const fixtureSource = `import {
  write,
  call,
  push,
  remove,
  mapSet,
  mapDelete,
  setAdd,
  reflectSet,
  assignProp,
  defineProp,
  constructBrokenOverride,
} from "./untyped.ts";

type Kind = "a" | "b";
interface Point { x: number }
interface Named { name: string }
interface Labeled extends Named { label: string }
type Box<T> = { value: T };
interface ChainNode { value: number; next: ChainNode | null }

class Tag {
  id: number = 1;
}
class SubTag extends Tag {
  extra: string = "sub";
}
class SelfRef {
  next: SelfRef | null = null;
}
class Holder {
  count: number = 0;
  label?: string;
  items: number[] = [1];
  kind: Kind = "a";
  origin: Point = { x: 0 };
  callback: (n: number) => number = (n: number): number => n + 1;
  tag: Tag = new Tag();
  scores: Map<string, number> = new Map();
  readonly fixed: number;
  #privKind: Kind = "a";
  #privItems: number[] = [1];
  accessor score: number = 10;
  static total: number = 0;
  static tags: string[] = ["init"];
  constructor(fixed: number) {
    this.fixed = fixed;
  }
  setPrivKind(v: unknown): void {
    this.#privKind = v as Kind;
  }
  getPrivKind(): Kind {
    return this.#privKind;
  }
  setPrivItems(v: unknown): void {
    this.#privItems = v as number[];
  }
  getPrivItems(): number[] {
    return this.#privItems;
  }
}

class ParamProps {
  constructor(
    public w: number,
    public items: number[],
    public opt?: string,
    public readonly ro: number = 5,
  ) {}
}

class BadInit {
  bad: number = ("nope" as unknown as number);
}

interface HookOptions {
  readonly hook?: () => number;
  readonly req: () => number;
}
class WithHook {
  readonly #hook: HookOptions["hook"];
  constructor(options: { readonly hook?: () => number } = {}) {
    this.#hook = options.hook;
  }
  run(): number {
    return this.#hook === undefined ? 0 : this.#hook();
  }
}

class BaseStream {
  readonly isTTY: true | undefined = undefined;
  constructor(readonly mode: number | bigint) {}
}
class DerivedStream<T extends number | bigint> extends BaseStream {
  override readonly isTTY = true;
  override readonly mode: T;
  constructor(mode: T) {
    super(mode);
    this.mode = mode;
  }
}

function readArgAt(argv: readonly string[], index: number): string | undefined {
  return argv[index];
}

function readOnlyViews(
  items: readonly string[],
  lookup: ReadonlyMap<string, number>,
  seen: ReadonlySet<number>,
  point: { readonly x: number; readonly opt?: number },
): readonly string[] {
  void lookup;
  void seen;
  void point;
  return items;
}

interface Meter {
  readonly size: number;
  label(): string;
}

let meterGetterCalls = 0;
class LiveMeter implements Meter {
  get size(): number {
    meterGetterCalls++;
    return 7;
  }
  label(): string {
    return "meter";
  }
}

function acceptMeter(m: Meter): string {
  return m.label();
}

function acceptU32(view: Uint32Array): number {
  return view[0] ?? 0;
}

function expectTypeError(fn: () => void): boolean {
  try {
    fn();
    return false;
  } catch (e) {
    return e instanceof TypeError;
  }
}

function takePoint(p: Point): Point {
  return p;
}

function takeKind(k: Kind): Kind {
  return k;
}

function takePattern({ a }: { a: number }): number {
  let rejected = 0;
  if (expectTypeError(() => { call((v: unknown): void => { a = v as number; }, "bad"); }))
    rejected++;
  return a + rejected;
}

export function run(): number {
  // 1. Basic point, class, binding, Reflect/Object.assign/defineProperty
  const p: Point = { x: 1 };
  if (!expectTypeError(() => write(p, "x", "s"))) return 1;
  if (!expectTypeError(() => reflectSet(p, "x", "s"))) return 2;
  if (!expectTypeError(() => assignProp(p, "x", "s"))) return 3;
  if (!expectTypeError(() => defineProp(p, "x", { value: "s" }))) return 4;
  if (p.x !== 1) return 5;

  let n: number = 1;
  if (!expectTypeError(() => call((v: unknown): void => { n = v as number; }, "s"))) return 6;
  if (n !== 1) return 7;

  // Open any/unknown bindings remain open.
  let openAny: any = 1;
  openAny = "ok";
  let openUnknown: unknown = 1;
  openUnknown = "ok";
  if (openAny !== "ok" || openUnknown !== "ok") return 8;

  // 2. Literal unions, arrays, readonly arrays, tuples, functions
  let kind: Kind = "a";
  if (!expectTypeError(() => call((v: unknown): void => { kind = v as Kind; }, "zzz"))) return 9;
  if (kind !== "a") return 10;
  kind = "b";

  let list: number[] = [1];
  if (!expectTypeError(() => push(list, "s"))) return 11;
  if (!expectTypeError(() => call((v: unknown): void => { list = v as number[]; }, "s"))) return 12;
  list = [2, 3];
  if (!expectTypeError(() => push(list, "bad"))) return 13;
  list.push(4);
  if (list.length !== 3) return 14;

  const roList: readonly number[] = [1, 2];
  if (!expectTypeError(() => write(roList, "0", 9))) return 15;
  if (!expectTypeError(() => push(roList, 3))) return 16;

  let pair: [number, string] = [1, "ok"];
  if (!expectTypeError(() => write(pair, "0", "bad"))) return 17;
  if (!expectTypeError(() => write(pair, "2", 99))) return 18;
  if (!expectTypeError(() => remove(pair, "0"))) return 19;
  if (!expectTypeError(() => call((v: unknown): void => { pair = v as [number, string]; }, [1]))) return 20;

  let fn: (x: number) => number = (x: number): number => x * 2;
  if (!expectTypeError(() => call((v: unknown): void => { fn = v as (x: number) => number; }, "s"))) return 21;
  if (fn(3) !== 6) return 22;

  // 3. Interface extends, generic alias, recursive interface
  const labeled: Labeled = { name: "n", label: "l" };
  if (!expectTypeError(() => write(labeled, "name", 5))) return 23;
  if (!expectTypeError(() => write(labeled, "label", 5))) return 24;

  const boxed: Box<number> = { value: 10 };
  if (!expectTypeError(() => write(boxed, "value", "bad"))) return 25;

  const node: ChainNode = { value: 1, next: { value: 2, next: null } };
  if (!expectTypeError(() => write(node.next, "value", "bad"))) return 26;
  if (!expectTypeError(() => write(node, "next", "bad"))) return 27;

  // 4. Map, ReadonlyMap, Set
  const map: Map<string, number> = new Map();
  if (!expectTypeError(() => mapSet(map, "k", "s"))) return 28;
  if (!expectTypeError(() => mapSet(map, 1, 2))) return 29;
  map.set("ok", 7);
  if (map.get("ok") !== 7) return 30;

  const roMap: ReadonlyMap<string, number> = new Map([["a", 1]]);
  if (!expectTypeError(() => mapSet(roMap, "b", 2))) return 31;
  if (!expectTypeError(() => mapDelete(roMap, "a"))) return 32;

  const set: Set<number> = new Set();
  if (!expectTypeError(() => setAdd(set, "s"))) return 33;
  set.add(5);
  if (!set.has(5)) return 34;

  // 5. Class instance bindings & builtin class
  let tag: Tag = new Tag();
  tag = new SubTag();
  if (!expectTypeError(() => call((v: unknown): void => { tag = v as Tag; }, {}))) return 35;
  let d: Date = new Date(0);
  if (!expectTypeError(() => call((v: unknown): void => { d = v as Date; }, "not-a-date"))) return 36;
  if (d.getTime() !== 0) return 37;

  // 6. Destructured declarations & pattern parameters & non-primitive parameters
  let { a }: { a: number } = { a: 10 };
  let [x]: [number] = [20];
  if (!expectTypeError(() => call((v: unknown): void => { a = v as number; }, "s"))) return 38;
  if (!expectTypeError(() => call((v: unknown): void => { x = v as number; }, "s"))) return 39;
  if (a !== 10 || x !== 20) return 40;
  if (takePattern({ a: 5 }) !== 6) return 41;
  if (!expectTypeError(() => call(takePoint, "bad"))) return 43;
  if (!expectTypeError(() => call(takeKind, "bad"))) return 44;

  // 7. Class fields (non-primitive, optional delete, readonly, private, auto-accessor, static, self-ref, param props, bad init)
  const h = new Holder(99);
  if (!expectTypeError(() => write(h, "count", "s"))) return 45;
  if (!expectTypeError(() => remove(h, "count"))) return 46;
  if (!expectTypeError(() => push(h.items, "s"))) return 47;
  if (!expectTypeError(() => write(h, "items", "notarray"))) return 48;
  h.items = [5, 6];
  if (!expectTypeError(() => push(h.items, "s"))) return 49;
  if (!expectTypeError(() => write(h, "kind", "zzz"))) return 50;
  if (!expectTypeError(() => write(h, "origin", "notapoint"))) return 51;
  if (!expectTypeError(() => write(h.origin, "x", "bad"))) return 52;
  if (!expectTypeError(() => write(h, "callback", "notafunction"))) return 53;
  if (!expectTypeError(() => write(h, "tag", {}))) return 54;
  h.tag = new SubTag();
  if (!expectTypeError(() => mapSet(h.scores, "k", "bad"))) return 55;
  if (!expectTypeError(() => write(h, "fixed", 100))) return 56;
  if (!expectTypeError(() => remove(h, "fixed"))) return 57;
  if (!expectTypeError(() => defineProp(h, "count", { get() { return 1; } }))) return 58;

  // Optional class field MUST be deletable and remain contracted afterwards!
  h.label = "q";
  if (remove(h, "label") !== true) return 59;
  if ("label" in h) return 60;
  if (!expectTypeError(() => write(h, "label", 123))) return 61;
  h.label = "ok";
  if (h.label !== "ok") return 62;

  // Private fields & auto-accessors & static fields & self-ref
  if (!expectTypeError(() => h.setPrivKind("zzz"))) return 63;
  if (h.getPrivKind() !== "a") return 64;
  if (!expectTypeError(() => h.setPrivItems("bad"))) return 65;
  if (!expectTypeError(() => push(h.getPrivItems(), "bad"))) return 66;
  if (!expectTypeError(() => write(h, "score", "bad"))) return 67;
  if (!expectTypeError(() => write(Holder, "total", "bad"))) return 68;
  if (!expectTypeError(() => push(Holder.tags, 123))) return 69;

  const selfRef = new SelfRef();
  selfRef.next = new SelfRef();
  if (!expectTypeError(() => write(selfRef, "next", {}))) return 70;

  // Parameter properties (required, optional, array, readonly)
  const pp = new ParamProps(10, [1], "hi", 7);
  if (!expectTypeError(() => write(pp, "w", "bad"))) return 71;
  if (!expectTypeError(() => remove(pp, "w"))) return 72;
  if (!expectTypeError(() => push(pp.items, "bad"))) return 73;
  if (remove(pp, "opt") !== true) return 74;
  if (!expectTypeError(() => write(pp, "opt", 999))) return 75;
  if (!expectTypeError(() => write(pp, "ro", 8))) return 76;

  // Bad field initializer throws TypeError at construction
  if (!expectTypeError(() => { new BadInit(); })) return 77;

  // Optional indexed-access private field accepts undefined and functions
  const wh0 = new WithHook();
  if (wh0.run() !== 0) return 78;
  const wh1 = new WithHook({ hook: () => 9 });
  if (wh1.run() !== 9) return 79;
  const reqFn: HookOptions["req"] = () => 1;
  if (reqFn() !== 1) return 80;
  if (!expectTypeError(() => {
    const _badReq: HookOptions["req"] = undefined as unknown as HookOptions["req"];
    void _badReq;
  })) return 81;

  // Derived override readonly & deferred generic override fields
  const ds = new DerivedStream<number>(0o644);
  if (ds.isTTY !== true || ds.mode !== 0o644) return 82;
  if (!expectTypeError(() => write(ds, "isTTY", undefined))) return 83;
  if (!expectTypeError(() => write(ds, "mode", 123))) return 84;
  if (!expectTypeError(() => { constructBrokenOverride(BaseStream); })) return 85;

  // Contracted packed array numeric indexed reads return elements (not undefined)
  const flags = ["--a", "--b"];
  if (readArgAt(flags, 0) !== "--a" || readArgAt(flags, 1) !== "--b") return 86;

  // Readonly parameter/return views validate without freezing caller-owned mutable collections
  const mutList = ["x", "y"];
  const mutMap = new Map<string, number>([["k", 1]]);
  const mutSet = new Set<number>([10]);
  const mutPoint: { x: number; opt?: number } = { x: 1 };
  const optUndef: { readonly x: number; readonly opt?: number } = {
    x: 1,
    opt: undefined,
  } as unknown as { readonly x: number; readonly opt?: number };
  void optUndef;
  const retList = readOnlyViews(mutList, mutMap, mutSet, mutPoint) as string[];
  retList.push("z");
  mutList.pop();
  mutMap.set("k2", 2);
  mutSet.add(20);
  mutPoint.x = 2;
  if (mutList.length !== 2 || mutMap.get("k2") !== 2 || !mutSet.has(20) || mutPoint.x !== 2)
    return 87;

  // Prototype getters and methods satisfy interface contracts without invoking getters at check time
  const meter = new LiveMeter();
  if (acceptMeter(meter) !== "meter") return 88;
  if (meterGetterCalls !== 0) return 89;

  // Proxy wrapping a builtin instance satisfies instanceof/prototype checks
  const proxiedU32 = new Proxy(new Uint32Array([42]), {});
  if (acceptU32(proxiedU32) !== 42) return 90;

  // Deep recursive graph validates iteratively without stack overflow
  let deep: ChainNode | null = null;
  for (let i = 0; i < 250; i++) deep = { value: i, next: deep };
  const deepCheck: ChainNode | null = deep;
  if (deepCheck === null || deepCheck.value !== 249) return 91;

  // Proxy wrapping an array validates cleanly against readonly T[] without firing get traps
  let proxyReads = 0;
  const rawNames: string[] = ["alpha", "beta"];
  const countedNames = new Proxy(rawNames, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\\d+$/.test(key)) proxyReads++;
      return Reflect.get(target, key, receiver);
    },
  });
  if (readArgAt(countedNames, 1) !== "beta") return 92;
  if (proxyReads !== 1) return 93;

  // Observed parameter validation caches unmutated objects and invalidates when mutated (root & nested child)
  const untypedPoint = { x: 10 };
  if (takePoint(untypedPoint).x !== 10) return 94;
  if (takePoint(untypedPoint).x !== 10) return 95;
  write(untypedPoint, "x", "bad");
  if (!expectTypeError(() => takePoint(untypedPoint as unknown as Point))) return 96;

  // Nested child mutation invalidates cached parent validation
  const takeWrapper = (w: { readonly inner: Point }): number => w.inner.x;
  const childPt = { x: 7 };
  const parentWrap = { inner: childPt };
  if (takeWrapper(parentWrap) !== 7) return 97;
  if (takeWrapper(parentWrap) !== 7) return 98;
  write(childPt, "x", "bad");
  if (!expectTypeError(() => takeWrapper(parentWrap as unknown as { readonly inner: Point }))) return 99;

  // Discriminated union (>=4 variants) accepts own getter on discriminant without invoking it
  type Tagged4 =
    | { readonly kind: "a"; readonly v: number }
    | { readonly kind: "b"; readonly v: string }
    | { readonly kind: "c"; readonly v: boolean }
    | { readonly kind: "d"; readonly v: null };
  const acceptTagged = (t: Tagged4): number => (t.kind === "a" ? t.v : 0);
  let getterHits = 0;
  const taggedGetter = { v: 33 };
  Object.defineProperty(taggedGetter, "kind", {
    configurable: true,
    get() {
      getterHits++;
      return "a";
    },
  });
  if (acceptTagged(taggedGetter as unknown as Tagged4) !== 33) return 100;
  if (getterHits !== 1) return 101;

  // Aliased mutable sub-objects inside an annotated literal remain mutable for valid writes
  const sharedFields = [{ name: "v", count: 1 }];
  const typedHolders: { readonly fields: readonly { readonly name: string; readonly count: number }[] }[] = [
    { fields: sharedFields },
  ];
  void typedHolders;
  sharedFields[0]!.count = 2;
  if (sharedFields[0]!.count !== 2) return 102;
  if (!expectTypeError(() => write(sharedFields[0], "count", "bad"))) return 103;

  return 42;
}
`;

const helpers = createSourceModuleLoader([
  { id: "helper:untyped.ts", text: untypedSource, dependencies: new Map() },
]).load();

// 1. Default hosted build (WITHOUT validateSource / TINT_SOURCE_VALIDATION)
verifyHostedFixture(
  fixtureSource,
  "general-type-contracts-unvalidated",
  [["./untyped.ts", "helper:untyped.ts"]],
  helpers,
  [],
  [],
  {
    managedBytes: 67108864,
    allocationCapacity: 1048576,
  },
);

// 2. Validated hosted build (WITH createHostedSourceValidator)
const validateSource = createHostedSourceValidator([
  {
    id: "fixture",
    text: fixtureSource,
    dependencies: new Map([["./untyped.ts", "helper:untyped.ts"]]),
  },
  {
    id: "helper:untyped.ts",
    text: untypedSource,
    dependencies: new Map(),
    unchecked: true,
  },
]);
verifyHostedFixture(
  fixtureSource,
  "general-type-contracts-validated",
  [["./untyped.ts", "helper:untyped.ts"]],
  helpers,
  [],
  [],
  {
    managedBytes: 67108864,
    allocationCapacity: 1048576,
    validateSource,
  },
);
