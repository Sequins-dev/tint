import assert from "node:assert/strict";
import ts from "typescript";
import { createSourceModuleLoader } from "@tint/typescript/modules";
import { verifyHostedFixture } from "./hosted-fixture.ts";
import { createHostedSourceValidator } from "./source-validation.ts";

const untypedSource = `export function write(target, key, value) { target[key] = value; }
export function read(target, key) { return key === undefined ? target.read() : target[key]; }
export function push(list, value) { list.push(value); }
export function mapSet(map, key, value) { map.set(key, value); }
export function remove(target, key) { return delete target[key]; }
export function freeze(obj) { return Object.freeze(obj); }
export function makeProxy(obj) { return new Proxy(obj, {}); }
export function anyValue(v) { return v; }
export function invoke(fn, arg) { return fn(arg); }
export function forward(x) { const local = x; return local; }
`;

const fixtureSource = `import {
  write,
  read,
  push,
  mapSet,
  remove,
  freeze,
  makeProxy,
  anyValue,
  invoke,
  forward,
} from "./untyped.ts";

interface Point { x: number }
type PointLit = { x: number };
interface Len { length: number }
interface Plain { count: number }
interface Counter { count: number; inc(): void }
interface Labeled { (n: number): number; label: string }
interface NumIndexed { [k: number]: string; name: string }
interface Outer { n: number; inner: Counter }
type Ctor = { new (): object; tag: string };
interface OptP { a?: number; b: string }
interface Base { name: string }
interface Derived extends Base { id: number }
interface Generic<T> { value: T }
type Rec = Record<string, number>;

class Options { verbose: boolean = false; level: number = 0; }
class Point2 { x = 0; y = 0; }
class WithMethod { n: number = 1; double(): number { return this.n * 2; } }
class Secret { #hidden = 1; v: number = 0; }
class WithPrivate { private secret: number = 1; v: number = 0; }
class SubPrivate extends WithPrivate {}
class Producer { read(): number { return 1; } }
class C { x: number = 1; }
class D { x: number = 2; y: number = 3; }
class MyMap extends Map<string, number> {}
class WithGetter { get x(): number { return 7; } }
class Animal { name: string = "a"; }
class Dog extends Animal { bark(): string { return "woof"; } }

function takesOptions(o: Options): number { return o.level; }
function makeOptions(): Options { return { verbose: true, level: 3 }; }
function bump(c: Counter): unknown { write(c, "count", "s"); return c.count; }
function acceptIndex(v: { [key: string]: number }): number { return v["x"]!; }
function acceptXY(v: { x: number; y: number }): number { return v.x + v.y; }

function expectOk(name: string, expected: string, action: () => unknown): void {
  const actual = String(action());
  if (actual !== expected) {
    throw new Error(name + ": expected " + expected + " got " + actual);
  }
}

function expectTypeError(name: string, action: () => unknown): void {
  let caught: unknown = undefined;
  let threw = false;
  try {
    action();
  } catch (error) {
    threw = true;
    caught = error;
  }
  if (!threw) throw new Error(name + ": expected TypeError, did not throw");
  if (!(caught instanceof TypeError)) {
    throw new Error(name + ": expected TypeError, got " + String(caught));
  }
}

export function run(): number {
  // --- A1: Structural classes and Error shapes ---
  expectOk("class-annotation-from-literal", "2", () => {
    const o: Options = { verbose: true, level: 2 };
    return o.level;
  });
  expectOk("class-inferred-fields-from-literal", "3", () => {
    const p: Point2 = { x: 1, y: 2 };
    return p.x + p.y;
  });
  expectOk("class-with-method-from-literal", "8", () => {
    const w: WithMethod = { n: 4, double(): number { return 8; } };
    return w.double();
  });
  expectOk("class-param-from-literal", "5", () =>
    takesOptions({ verbose: false, level: 5 }),
  );
  expectOk("class-return-from-literal", "3", () => makeOptions().level);
  expectOk("class-array-from-literals", "2", () => {
    const list: Options[] = [{ verbose: true, level: 1 }];
    list.push({ verbose: false, level: 2 });
    return list.length;
  });
  expectOk("class-field-write-literal", "7", () => {
    const o: Options = { verbose: true, level: 2 };
    write(o, "level", 7);
    return o.level;
  });
  expectOk("error-from-literal", "AbortError", () => {
    const e: Error = { name: "AbortError", message: "aborted" };
    return e.name;
  });
  expectOk("typeerror-from-literal", "m", () => {
    const e: TypeError = { name: "TypeError", message: "m" };
    return e.message;
  });
  expectOk("error-param-from-literal", "msg", () => {
    const f = (e: Error): string => e.message;
    return f({ name: "N", message: "msg" });
  });
  expectOk("error-subclass", "x", () => {
    class MyErr extends Error {}
    const e: Error = new MyErr("x");
    return e.message;
  });
  expectOk("aggregate-error-with-errors", "1", () => {
    const e: AggregateError = { name: "AggregateError", message: "m", errors: [1] };
    return e.errors.length;
  });
  expectTypeError("aggregate-error-missing-errors", () => {
    const e: AggregateError = anyValue({ name: "AggregateError", message: "missing" }) as AggregateError;
    return e.message;
  });
  expectOk("promise-subclass", "function", () => {
    class P2<T> extends Promise<T> {}
    const p: Promise<number> = P2.resolve(1);
    return typeof p.then;
  });
  expectOk("arraybuffer-from-view", "4", () => {
    const ab: ArrayBuffer = new Uint8Array(4).buffer;
    return ab.byteLength;
  });
  expectOk("uint8-from-subarray", "6", () => {
    const u: Uint8Array = new Uint8Array(8).subarray(2);
    return u.length;
  });
  expectOk("date-object", "0", () => {
    const d: Date = new Date(0);
    return d.getTime();
  });
  expectTypeError("violation-class-field", () => {
    const o: Options = new Options();
    write(o, "level", "s");
  });
  expectTypeError("violation-class-annotation-any", () => {
    const o: Options = anyValue(5) as Options;
    return o;
  });
  expectTypeError("violation-error-any", () => {
    const e: Error = anyValue(5) as Error;
    return e;
  });
  expectOk("secret-class-instance", "3", () => {
    const s: Secret = new Secret();
    write(s, "v", 3);
    return s.v;
  });
  expectTypeError("secret-class-rejects-literal", () => {
    const s: Secret = anyValue({ v: 0 }) as Secret;
    return s.v;
  });
  expectTypeError("private-class-rejects-literal", () => {
    const p: WithPrivate = anyValue({ v: 0 }) as WithPrivate;
    return p.v;
  });
  expectTypeError("sub-private-class-rejects-literal", () => {
    const p: SubPrivate = anyValue({ v: 0 }) as SubPrivate;
    return p.v;
  });

  // --- A2: Unenrollable values (primitives, functions, arrays, typed arrays) ---
  expectOk("structural-class", "5", () => {
    let c: C = new D();
    c = new C();
    c.x = 4;
    write(c, "x", 5);
    return c.x;
  });
  expectOk("subclass-map", "0", () => {
    let m: Map<string, number> = new MyMap();
    m.set("a", 1);
    mapSet(m, "b", 2);
    m = new Map();
    return m.size;
  });
  expectOk("subclass-instance", "rex", () => {
    let a: Animal = new Dog();
    write(a, "name", "rex");
    return a.name;
  });
  expectOk("string-as-Len", "3", () => {
    const s: Len = "abc";
    return s.length;
  });
  expectOk("function-as-Len", "2", () => {
    const f: Len = (a: number, b: number): number => a + b;
    return f.length;
  });
  expectOk("array-as-Len", "3", () => {
    const a: Len = [1, 2];
    push(a, 3);
    return a.length;
  });
  expectOk("typed-array-as-Len", "4", () => {
    const t: Len = new Uint8Array(4);
    return t.length;
  });
  expectOk("number-as-object", "1.5", () => {
    const o: { toFixed(d: number): string } = 1.5;
    return o.toFixed(1);
  });

  // --- B: Interfaces with methods, call/construct signatures, number index ---
  expectTypeError("control-plain-field", () => {
    const p: Plain = { count: 0 };
    write(p, "count", "s");
  });
  expectOk("counter-valid-write", "5", () => {
    const c: Counter = { count: 0, inc() { this.count++; } };
    c.inc();
    write(c, "count", 5);
    return c.count;
  });
  expectTypeError("method-iface-field", () => {
    const c: Counter = { count: 0, inc() {} };
    write(c, "count", "s");
  });
  expectTypeError("method-iface-param", () => bump({ count: 0, inc() {} }));
  expectTypeError("method-iface-method-slot", () => {
    const c: Counter = { count: 0, inc() {} };
    write(c, "inc", 5);
  });
  expectTypeError("call-sig-field", () => {
    const f = ((n: number): number => n) as Labeled;
    f.label = "l";
    const l: Labeled = f;
    write(l, "label", 5);
  });
  expectTypeError("num-index-field", () => {
    const x: NumIndexed = { name: "a" };
    write(x, "name", 5);
  });
  expectTypeError("nested-method-iface", () => {
    const o: Outer = { n: 1, inner: { count: 0, inc() {} } };
    write(o, "n", "s");
  });
  expectTypeError("construct-sig-field", () => {
    class K { static tag = "k"; }
    const k: Ctor = K;
    write(k, "tag", 5);
  });

  // --- Call-boundary return-type checks through contract-typed views ---
  const methodCandidate = anyValue({ read() { return "wrong"; } });
  expectTypeError("producer-method-return-check", () => {
    const p: Producer = methodCandidate;
    return read(p, undefined);
  });
  expectTypeError("function-field-return-check", () => {
    const p: { read: () => number } = methodCandidate;
    return read(p, undefined);
  });

  // --- Option 3: Hidden per-reference declared type ID & identity ---
  const record = { x: 1 };
  const alias: Point = record;
  const litAlias: PointLit = record;
  expectOk("strict-equal-identity", "true", () => record === alias);
  expectOk("object-is-identity", "true", () => Object.is(record, alias));
  expectOk("map-key-identity", "7", () => {
    const m = new Map<unknown, number>();
    m.set(alias, 7);
    return m.get(record);
  });
  expectOk("set-key-identity", "true", () => {
    const s = new Set<unknown>();
    s.add(alias);
    return s.has(record);
  });
  expectOk("weakmap-key-identity", "9", () => {
    const wm = new WeakMap<object, number>();
    wm.set(alias, 9);
    return wm.get(record);
  });
  expectOk("inferred-open-passes-index", "1", () => invoke(acceptIndex, record));
  expectTypeError("interface-alias-rejected-by-index", () => invoke(acceptIndex, alias));
  expectTypeError("forwarded-alias-preserves-provenance", () => {
    const forwarded = alias;
    return invoke(acceptIndex, forwarded);
  });
  expectTypeError("untyped-helper-forwarded-preserves-provenance", () =>
    invoke(acceptIndex, forward(alias)),
  );
  expectTypeError("dynamic-storage-preserves-provenance", () => {
    const box = { p: alias };
    return invoke(acceptIndex, box.p);
  });
  expectOk("type-literal-alias-has-implicit-index", "1", () =>
    invoke(acceptIndex, litAlias),
  );
  const wide = { x: 1, y: 2 };
  const narrowAlias: Point = wide;
  expectOk("inferred-wide-passes-xy", "3", () => invoke(acceptXY, wide));
  expectTypeError("narrow-alias-rejected-by-xy", () => invoke(acceptXY, narrowAlias));

  // --- Exotic object operations & deliberate Tint contract TypeErrors ---
  expectOk("frozen-point", "1", () => {
    const p: Point = freeze({ x: 1 }) as Point;
    return p.x;
  });
  expectOk("sealed-point", "2", () => {
    const p: Point = Object.seal({ x: 1 });
    p.x = 2;
    return p.x;
  });
  expectOk("nonext-point", "4", () => {
    const p: Point = Object.preventExtensions({ x: 1 });
    p.x = 3;
    write(p, "x", 4);
    return p.x;
  });
  expectOk("proxy-point", "3", () => {
    const p: Point = makeProxy({ x: 1 }) as Point;
    p.x = 2;
    write(p, "x", 3);
    return p.x;
  });
  expectOk("getter-point", "7", () => {
    const p: { readonly x: number } = new WithGetter();
    return p.x;
  });
  expectOk("accessor-literal", "9", () => {
    let store = 1;
    const p: Point = { get x() { return store; }, set x(v: number) { store = v; } };
    write(p, "x", 9);
    return store;
  });
  expectOk("alias-same-object-twice", "2m", () => {
    const o = { x: 1, name: "n" };
    const a: Point = o;
    const b: Base = o;
    write(b, "name", "m");
    write(a, "x", 2);
    return o.x + o.name;
  });
  expectOk("optional-delete", "false", () => {
    const o: OptP = { a: 1, b: "s" };
    delete o.a;
    remove(o, "a");
    return "a" in o;
  });
  expectOk("generic-extends-record", "bm2", () => {
    const g: Generic<string> = { value: "a" };
    write(g, "value", "b");
    const d: Derived = { name: "n", id: 1 };
    write(d, "name", "m");
    write(d, "id", 2);
    const r: Rec = {};
    r["k"] = 1;
    write(r, "k2", 2);
    return g.value + d.name + d.id;
  });
  expectOk("json-and-spread-contracted", '{"x":1}xs', () => {
    const p: Point = { x: 1 };
    const q = { ...p, x: "s" };
    return JSON.stringify(p) + Object.keys(p).join("") + String(q.x);
  });
  expectTypeError("deliberate-readonly-array-mutation", () => {
    const r: readonly number[] = [1, 2];
    const m = r as number[];
    m.push(3);
  });
  expectTypeError("deliberate-accessor-redefinition", () => {
    const p: Point = { x: 1 };
    Object.defineProperty(p, "x", { get: () => 5, configurable: true });
  });
  expectTypeError("violation-proxy-write", () => {
    const p: Point = makeProxy({ x: 1 }) as Point;
    write(p, "x", "s");
  });

  return 42;
}
`;

// Differential check against pinned TypeScript 6.0.3 for static assignability rows.
function verifyTscDifferentialTable(): void {
  assert.equal(ts.version, "6.0.3", "pinned TypeScript version");
  const cases: readonly {
    readonly name: string;
    readonly provenance: "inferred-open" | "declared";
    readonly snippet: string;
    readonly expectError: number | undefined;
  }[] = [
    {
      name: "open-record-to-string-index",
      provenance: "inferred-open",
      snippet: `const r = { x: 1 }; const f = (v: { [k: string]: number }) => v["x"]; f(r);`,
      expectError: undefined,
    },
    {
      name: "interface-alias-to-string-index",
      provenance: "declared",
      snippet: `interface Point { x: number } const r = { x: 1 }; const a: Point = r; const f = (v: { [k: string]: number }) => v["x"]; f(a);`,
      expectError: 2345,
    },
    {
      name: "type-literal-alias-to-string-index",
      provenance: "declared",
      snippet: `type PointLit = { x: number }; const r = { x: 1 }; const a: PointLit = r; const f = (v: { [k: string]: number }) => v["x"]; f(a);`,
      expectError: undefined,
    },
    {
      name: "structural-class-to-string-index",
      provenance: "declared",
      snippet: `class C { x: number = 1; } const a: C = { x: 1 }; const f = (v: { [k: string]: number }) => v["x"]; f(a);`,
      expectError: 2345,
    },
    {
      name: "literal-to-structural-class",
      provenance: "inferred-open",
      snippet: `class Options { verbose: boolean = false; level: number = 0; } const o: Options = { verbose: true, level: 2 };`,
      expectError: undefined,
    },
    {
      name: "literal-to-private-class",
      provenance: "inferred-open",
      snippet: `class WithPrivate { private p: number = 1; v: number = 0; } const o: WithPrivate = { v: 0 };`,
      expectError: 2741,
    },
    {
      name: "literal-to-error",
      provenance: "inferred-open",
      snippet: `const e: Error = { name: "AbortError", message: "aborted" };`,
      expectError: undefined,
    },
    {
      name: "literal-missing-errors-to-aggregate-error",
      provenance: "inferred-open",
      snippet: `const e: AggregateError = { name: "AggregateError", message: "m" };`,
      expectError: 2741,
    },
    {
      name: "literal-with-errors-to-aggregate-error",
      provenance: "inferred-open",
      snippet: `const e: AggregateError = { name: "AggregateError", message: "m", errors: [] };`,
      expectError: undefined,
    },
    {
      name: "string-to-len-interface",
      provenance: "inferred-open",
      snippet: `interface Len { length: number } const s: Len = "abc";`,
      expectError: undefined,
    },
  ];
  for (const row of cases) {
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      strict: true,
      noEmit: true,
    };
    const host = ts.createCompilerHost(options);
    const origGet = host.getSourceFile.bind(host);
    host.getSourceFile = (fileName, languageVersion) =>
      fileName === "case.ts"
        ? ts.createSourceFile(fileName, row.snippet, languageVersion)
        : origGet(fileName, languageVersion);
    const program = ts.createProgram(["case.ts"], options, host);
    const diags = ts.getPreEmitDiagnostics(program);
    if (row.expectError === undefined) {
      assert.equal(
        diags.length,
        0,
        row.name +
          " unexpected tsc diagnostics: " +
          diags.map((d) => d.code).join(","),
      );
    } else {
      assert.ok(
        diags.some((d) => d.code === row.expectError),
        row.name +
          " expected TS" +
          String(row.expectError) +
          ", got: " +
          diags.map((d) => d.code).join(","),
      );
    }
  }
}

verifyTscDifferentialTable();

const helpers = createSourceModuleLoader([
  { id: "helper:untyped.ts", text: untypedSource, dependencies: new Map() },
]).load();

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
  "structural-type-contracts-validated",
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
console.log("verify-hosted-structural-type-contracts: ok");
