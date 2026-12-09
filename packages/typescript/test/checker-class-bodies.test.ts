import { test } from "node:test";
import assert from "node:assert/strict";
import { createSourceText } from "@tint/source/text";
import { parseModule } from "@tint/typescript/syntax";
import { checkClosureModule } from "../src/checker/index.ts";

function check(text: string) {
  const bytes = new TextEncoder().encode(text);
  const source = createSourceText(bytes, bytes.length);
  assert.ok(source.ok);
  const parsed = parseModule(source.value);
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return checkClosureModule(parsed.value);
}
test("typed auto-accessors require explicit storage and accessor lowering", () => {
  const result = check("class C{accessor x:number=1;}");
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.code, "UNSUPPORTED");
    assert.match(result.error.message, /auto-accessor/);
  }
});
test("annotated base class bodies check instance/static receivers and construction", () => {
  for (const source of [
    "class C{x:number=42;getValue():number{return this.x;}}function run():number{return new C().getValue();}",
    "class C{x:number;constructor(x:number){this.x=x;}getValue():number{return this.x;}}function run():number{return new C(42).getValue();}",
    "class C{static x:number=42;static getValue():number{return this.x;}}function run():number{return C.getValue();}",
    "class C{x:number=41;y:number=this.x+1;getValue():number{return this.y;}}",
    "class C{x:number;constructor(flag:boolean){if(flag){this.x=1;}else{this.x=2;}}}",
    "class C{x:number;constructor(flag:boolean){if(flag)throw 1;this.x=42;}}",
    "class C{x:number=42;static create():C{return new C();}self():C{return this;}}",
    "class C{x:number=42;m():number{return this.x;}}function run(c:C):number{const m=c.m;return m.call(c);}",
  ]) {
    const result = check(source);
    assert.ok(result.ok, JSON.stringify({ source, result }));
    assert.ok(result.value.bodies.size > 0);
  }
});
test("class body checking rejects incorrect assignments and return types", () => {
  for (const source of [
    "class C{x:number='bad';}",
    "class C{x:number;constructor(){this.x='bad';}}",
    "class C{x:number=1;m():number{return 'bad';}}",
    "class C{static x:number=1;m():number{return this.x;}}",
    "class C{x:number=1;m():number{return this.x;}}function run(c:C):number{const m=c.m;return m();}",
  ]) {
    const result = check(source);
    assert.ok(!result.ok, source);
    assert.match(result.error.message, /type|property|call/, source);
  }
});
test("required instance fields must be initialized on every returning path", () => {
  for (const source of [
    "class C{x:number;}",
    "class C{x:number;constructor(flag:boolean){if(flag)this.x=1;}}",
    "class C{x:number;constructor(){return;}}",
  ]) {
    const result = check(source);
    assert.ok(!result.ok, source);
    assert.match(result.error.message, /initializ/, source);
  }
});

test("defaults, short circuits and later field definitions cannot fake definite initialization", () => {
  for (const source of [
    "class C{x:number;constructor(value:number=(this.x=1)){}}",
    "class C{x:number;constructor(flag:boolean){flag&&(this.x=1);}}",
    "class C{x:number;constructor(flag:boolean){flag||(this.x=1);}}",
    "class C{y:number=(this.x=1);x:number;}",
    "class C{static x:number=C.y;static y:number=1;}",
  ]) {
    const result = check(source);
    assert.ok(!result.ok, source);
    assert.match(result.error.message, /initializ/, source);
  }
  for (const source of [
    "class C{x:number;constructor(flag:boolean){this.x=flag?1:2;}}",
    "class C{x:number;constructor(){throw 1;}}",
    "class C{x:number|undefined;m():number|undefined{return this.x;}}",
    "class C{f:()=>number=()=>42;}",
    "class C{static x:number=1;static y:number=C.x+1;}",
  ])
    assert.ok(check(source).ok, source);
});

test("class prototypes do not masquerade as initialized instances", () => {
  for (const source of [
    "class C{x:number=1;m():number{return this.x;}}function run():number{return C.prototype.x;}",
    "class C{x:number=1;m():number{return this.x;}}function run():number{return C.prototype.m();}",
  ])
    assert.equal(check(source).ok, false, source);
  const result = check(
    "class C{x:number=1;m():number{return this.x;}}function run(c:C):number{return C.prototype.m.call(c);}",
  );
  assert.ok(result.ok, JSON.stringify(result));
});
test("classes declared directly in a non-generic module-level function resolve there", () => {
  // Module instances evaluate module classes in their initializer function.
  const local = check(
    "function init():number{class C{x:number=1;m():number{return this.x;}}return new C().m();}",
  );
  assert.ok(local.ok, JSON.stringify(local));
  assert.equal(local.value.classes.length, 1);
  for (const [source, message] of [
    // A generic function's type parameters are not in module scope.
    [
      "function init<T>(value:T):number{class C{x:number=1;}return new C().x;}",
      /generic functions require specialization/,
    ],
    // Nested classes need scoped contract resolution, and a body class may
    // not shadow another declaration.
    [
      "function init():number{if(true){class C{x:number=1;}return new C().x;}return 0;}",
      /local classes require scoped contract resolution/,
    ],
    [
      "function init():number{const f=():number=>{class C{x:number=1;}return new C().x;};return f();}",
      /local classes require scoped contract resolution/,
    ],
    [
      "class C{x:number=2;}function init():number{class C{x:number=1;}return new C().x;}",
      /local classes require scoped contract resolution/,
    ],
  ] as const) {
    const result = check(source);
    assert.ok(!result.ok, source);
    assert.equal(result.error.code, "UNSUPPORTED", source);
    assert.match(result.error.message, message, source);
  }
});
test("delete follows TypeScript's strict checks (TS2704, TS2790) and fails the build", () => {
  const prefix =
    "class P{readonly a:number=1;readonly b?:number;c:number=1;d:unknown=1;e!:number;f?:number;constructor(){this.e=1;}}" +
    "interface R{g:number;h?:number;}export function run(r:R):boolean{const p=new P();return ";
  for (const [operand, code] of [
    ["p.a", "TS2704"],
    ["p.b", "TS2704"],
    ['p["c"]', "TS2790"],
    ["p.e", "TS2790"],
    ["r.g", "TS2790"],
  ] as const) {
    const text = prefix + "delete " + operand + ";}";
    const result = check(text);
    assert.ok(!result.ok, operand);
    assert.equal(result.error.code, code, operand);
    assert.equal(text.slice(result.error.start, result.error.end), operand);
    assert.equal(result.error.preventsFallback, true, operand);
  }
  // Operands that admit undefined (optional, `unknown`) are valid TypeScript
  // and are deleted on the typed path.
  for (const operand of ["p.d", "p.f", "r.h"]) {
    const result = check(prefix + "delete " + operand + ";}");
    assert.ok(result.ok, JSON.stringify({ operand, result }));
  }
});
test("optional class fields admit undefined and need no constructor assignment", () => {
  const result = check(
    "class P{x?:number;y:number=1;}export function run():number{const p=new P();const x=p.x;return x===undefined?p.y:x;}",
  );
  assert.ok(result.ok, JSON.stringify(result));
});
test("own methods called during construction are analyzed in place", () => {
  for (const source of [
    "class C{x:number=1;y:number=this.read();read():number{return this.x;}}",
    "class C{x:number;y:number;constructor(){this.x=1;this.init();}init():void{this.y=this.x*2;}}",
    "class C{x:number;y:number;constructor(){this.x=1;this.init();}init():void{if(this.x>0){this.y=1;}else{this.y=2;}}}",
    "class C{x:number;items:number[];constructor(n:number){this.x=n;this.items=[];this.fill(n);}fill(n:number):void{for(let i=0;i<n;i++)this.items.push(i*this.x);}}",
    "class C{x:number;constructor(){this.a();this.x=1;}a():void{this.b();}b():void{}}",
  ]) {
    const result = check(source);
    assert.ok(result.ok, JSON.stringify({ source, result }));
  }
  // An early return or a loop does not definitely assign: the field is
  // unassigned when construction completes.
  for (const source of [
    "class C{x:number;y:number;constructor(){this.x=1;this.init();}init():void{if(this.x>0)return;this.y=2;}}",
    "class C{x:number;y:number;constructor(){this.x=1;this.init();}init():void{for(let i=0;i<3;i++){this.y=i;}}}",
  ]) {
    const result = check(source);
    assert.ok(!result.ok, source);
    assert.equal(result.error.code, "UNINITIALIZED", source);
  }
});
/** Field names the checker records as possibly read before assignment. */
function unproven(source: string): string[] {
  const result = check(source);
  assert.ok(result.ok, JSON.stringify({ source, result }));
  const names: string[] = [];
  for (const contract of result.value.classes)
    for (const member of contract.members) {
      const element = member.node;
      if (
        element.kind === "field" &&
        element.key.kind === "string" &&
        result.value.uninitializedFields?.get(element) === true
      )
        names.push(element.key.value);
      else if (
        element.kind === "method" &&
        !element.static &&
        element.key.kind === "string" &&
        element.key.value === "constructor"
      ) {
        for (const param of element.parameters)
          if (
            param !== undefined &&
            param.kind !== "pattern-parameter" &&
            param.parameterProperty !== undefined &&
            result.value.uninitializedFields?.get(param) === true
          )
            names.push(param.parameterProperty);
      }
    }
  return names;
}
test("fields code may read before assignment stay typed and are recorded", () => {
  for (const [source, names] of [
    // A method reads the field before its assignment.
    [
      "class C{x:number;constructor(){this.x=this.twice();}twice():number{return this.x*2;}}",
      ["x"],
    ],
    [
      "class C{x:number;constructor(){this.m();this.x=1;}m():number{return this.x;}}",
      ["x"],
    ],

    // Recursion, an own override, a written prototype and an escape of
    // `this` are not followed: unassigned fields may be observed.
    [
      "class C{x:number;constructor(){this.a();this.x=1;}a():void{this.a();}}",
      ["x"],
    ],
    [
      "class C{x:number;m():number{return 1;}constructor(){this.m=():number=>2;this.m();this.x=1;}}",
      ["x"],
    ],
    [
      "class C{x:number;constructor(){this.m();this.x=1;}m():void{}}function patch():void{C.prototype.m=function(this:C):void{};}",
      ["x"],
    ],
    [
      'function see(c:C):number{return c.y;}class C{x:number;y:number;s:string;constructor(){this.x=1;see(this);this.y=2;this.s="";}}',
      ["y", "s"],
    ],
    // Assigned before every observation: nothing is recorded.
    [
      "function see(c:C):number{return c.y;}class C{y:number;constructor(){this.y=2;see(this);}}",
      [],
    ],
  ] as const)
    assert.deepEqual(unproven(source), names, source);
  // Speculative reads are typed for one primitive category; other storage,
  // static fields and non-numeric updates are not lowered yet.
  for (const [source, code] of [
    [
      "class D{}class C{d:D;constructor(){this.read();this.d=new D();}read():D{return this.d;}}",
      "UNINITIALIZED",
    ],
    // A direct static early read is TypeScript's TS2729.
    ["class C{static a:number=C.b;static b:number=1;}", "TS2729"],
    [
      "class C{b:boolean;constructor(){this.add();this.b=false;}add():void{this.b||=true;}}",
      "UNSUPPORTED",
    ],
    [
      "class C{n:number;constructor(){this.add();this.n=1;}add():void{this.n??=2;}}",
      "UNSUPPORTED",
    ],
  ] as const) {
    const result = check(source);
    assert.ok(!result.ok, source);
    assert.equal(result.error.code, code, source);
  }
});
test("implements clauses are checked; type-only members are not typed yet", () => {
  for (const source of [
    "interface R{x:number}class P implements R{x:number=1;}function run():number{const r:R=new P();return r.x;}",
    'interface R{x:number}interface S{}class P implements R,S{x:number=1;y:string="";}',
  ]) {
    const result = check(source);
    assert.ok(result.ok, JSON.stringify({ source, result }));
  }
  // Interfaces with methods: member calls pass the object as receiver.
  for (const source of [
    "interface R{m():number}class P implements R{m():number{return 1;}}",
    'interface R{x:number;m():number}class P{x:number=1;y:string="";m():number{return this.x;}}function run():number{const r:R=new P();return r.m();}',
    "interface R{m(n:number):number}function run():number{let r:R={m:(n:number):number=>n+1};r.m=(n:number):number=>n*2;return r.m(3);}",
  ]) {
    const result = check(source);
    assert.ok(result.ok, JSON.stringify({ source, result }));
  }
  // A missing member: the class takes the general path (Tint's relation is
  // stricter than TypeScript's for method parameters, so a mismatch is not
  // reported as TS2420).
  for (const source of [
    "interface R{x:number;y:number}class P implements R{x:number=1;}",
  ]) {
    const result = check(source);
    assert.ok(!result.ok, source);
    assert.equal(result.error.code, "UNSUPPORTED", source);
    assert.notEqual(result.error.preventsFallback, true, source);
  }
  for (const source of [
    "class P{[key:string]:unknown;}",
    "class P{m(x:number):number;m(x:unknown):unknown{return x;}}",
    "class P{constructor(x:number);constructor(x:unknown){}}",
    "class P{m?():void;}",
  ]) {
    const result = check(source);
    assert.ok(!result.ok, source);
    assert.equal(result.error.code, "UNSUPPORTED", source);
    assert.match(result.error.message, /overload|index|optional/, source);
  }
});
test("class accessors are one property backed by prototype closures", () => {
  for (const source of [
    "class P{x:number=1;get double():number{return this.x*2;}set double(v:number){this.x=v/2;}}function run():number{const p=new P();p.double=10;p.double+=2;return p.double;}",
    "class P{static n:number=1;static get twice():number{return P.n*2;}}function run():number{return P.twice;}",
  ]) {
    const result = check(source);
    assert.ok(result.ok, JSON.stringify({ source, result }));
  }
  // A getter-only accessor is read-only.
  const readonly = check(
    "class P{get v():number{return 1;}}function run():void{new P().v=2;}",
  );
  assert.ok(!readonly.ok);
  assert.equal(readonly.error.code, "IMMUTABLE");
  for (const source of [
    "class P{set v(x:number){}}",
    "class P{get v():number{return 1;}set v(x:string){}}",
    "class P{get v(){return 1;}}",
  ]) {
    const result = check(source);
    assert.ok(!result.ok, source);
    assert.equal(result.error.code, "UNSUPPORTED", source);
  }
  // A getter called during construction may read the fields not assigned
  // yet (`s` is assigned only after it returns).
  assert.deepEqual(
    unproven(
      "class P{x:number;s:string;constructor(){this.s=this.show;this.x=1;}get show():string{return String(this.x);}}",
    ),
    ["x", "s"],
  );
});
test("class values reaching general code take the general path", () => {
  // Erased to `unknown` but only read by typed code (a typed class's native
  // `instanceof`, typed lists): stays typed, also when the program uses
  // dynamic objects for other values.
  for (const source of [
    "class P{x:number=1;}function f(u:unknown):boolean{return u instanceof P;}export function run():boolean{return f(new P());}",
    "class P{x:number=1;}function f(u:unknown):boolean{return u instanceof P;}export function run():number{const u:unknown=new P();f(u);const bag:Record<string,unknown>={};bag.k=1;return 1;}",
    "class P{x:number=1;}export function run():number{const xs:P[]=[];xs.push(new P());return xs.length;}",
  ]) {
    const result = check(source);
    assert.ok(result.ok, JSON.stringify({ source, result }));
  }
  // Thrown, stored in a dynamic object (also through an `unknown` result),
  // tested by the realm, or returned from an exported `unknown` function:
  // an explicit fallback, never a build error.
  for (const source of [
    "class P{x:number=1;}export function run():void{throw new P();}",
    "class P{x:number=1;}export function run():void{const bag:Record<string,unknown>={};bag.p=new P();}",
    "class P{x:number=1;}function keep(u:unknown):unknown{return u;}export function run():void{const bag:Record<string,unknown>={};bag.p=keep(new P());}",
    "class P{x:number=1;}export function run():unknown{const u:unknown=new P();return u;}",
    "class P{x:number=1;}function f(u:unknown):boolean{return u instanceof RangeError;}export function run():boolean{return f(new P());}",
    // An interface a class instance was converted to holds class values.
    "interface R{x:number}class P{x:number=1;m():number{return 1;}}function wrap(p:P):R{return p;}export function run():unknown{const r:R=wrap(new P());return r;}",
  ]) {
    const result = check(source);
    assert.ok(!result.ok, source);
    assert.equal(result.error.code, "UNSUPPORTED", source);
    assert.equal(result.error.fallback?.capability, "class-erasure", source);
    assert.notEqual(result.error.preventsFallback, true, source);
  }
});
test("derived class inheritance checks super, new.target, instanceof narrowing and fallbacks", () => {
  for (const source of [
    "class B{x:number;constructor(x:number){this.x=x;}m():number{return this.x;}}class D extends B{y:number;constructor(x:number,y:number){super(x);this.y=y;}override m():number{return super.m()+this.y;}}function run():number{const b:B=new D(2,3);return b instanceof D?b.y+b.m():b.m();}",
    "class B{x:number;constructor(x:number){this.x=x;}}class D extends B{y:number=10;}function run():number{const d=new D(5);return d.x+d.y;}",
    "class B{tag:boolean;constructor(){this.tag=new.target===B;}}class D extends B{inField:boolean=new.target===undefined;constructor(){super();}}function run():boolean{return new D().inField&&!new D().tag;}",
    "class A{k:number=1;m():number{return this.k;}}class B extends A{extra:number=2;}class C extends A{other:string='c';}function run(x:B|C):number{if(x instanceof B)return x.extra;return x.other.length;}",
  ]) {
    const result = check(source);
    assert.ok(result.ok, JSON.stringify({ source, result }));
  }
  // Derived constructor must still initialize own required fields after super().
  const missingOwn = check(
    "class B{x:number=1;}class D extends B{y:number;constructor(){super();}}",
  );
  assert.ok(!missingOwn.ok);
  assert.equal(missingOwn.error.code, "UNINITIALIZED");
  // Unsupported heritage / constructor return forms fall back explicitly.
  for (const source of [
    "class B{x:number=1;}class D extends B{constructor(){super();return new D();}}",
    "class B<T>{x:T;constructor(x:T){this.x=x;}}class D extends B<number>{constructor(){super(1);}}",
    "class B{x:number=1;}function base():unknown{return B;}class D extends base(){}",
    "class B{constructor(){const f=():unknown=>new.target;f();}}",
  ]) {
    const result = check(source);
    assert.ok(!result.ok, source);
    assert.equal(result.error.code, "UNSUPPORTED", source);
    assert.notEqual(result.error.preventsFallback, true, source);
  }
});
test("private fields track definite initialization separately from unproven early reads", () => {
  // Base-class private field assigned in constructor before any read or `this`
  // escape (or where own method called before assignment does not read `#x`)
  // is proven initialized.
  assert.deepEqual(
    unproven("class P{#x:number;constructor(n:number){this.#x=n;}}"),
    [],
  );
  assert.deepEqual(
    unproven(
      "class P{#x:number;constructor(n:number){this.probe();this.#x=n;}probe():number{return 0;}}",
    ),
    [],
  );
  // Private field read before assignment or while `this` escapes to an external
  // function is recorded as unproven so lowering preserves its pre-init check.
  assert.deepEqual(
    unproven(
      "class P{#x:number;constructor(n:number){this.probe();this.#x=n;}probe():number{return this.#x;}}",
    ),
    ["#x"],
  );
  assert.deepEqual(
    unproven(
      "function leak(p:P):number{return 0;}class P{#x:number;constructor(n:number){leak(this);this.#x=n;}}",
    ),
    ["#x"],
  );
});

test("parameter properties enforce TS2729 in field initializers and track early escapes", () => {
  for (const source of [
    "class Foo { y: string = this.x; constructor(public x: string) {} }",
    "class Foo { y: string | undefined = this.x; constructor(public x?: string) {} }",
    'class Foo { y: string = this.x; constructor(public x: string = "a") {} }',
  ]) {
    const result = check(source);
    assert.equal(result.ok, false, source);
    if (!result.ok) {
      assert.equal(result.error.code, "TS2729", source);
      assert.equal(result.error.preventsFallback, true, source);
    }
  }
  const arrowOk = check(
    "class Foo { y: (() => string) | undefined = (): string => this.x; constructor(public x: string) {} }",
  );
  assert.ok(arrowOk.ok, JSON.stringify(arrowOk));
  assert.deepEqual(
    unproven(
      "function leak(f:Foo):number{return 0;}class Foo{a:number=leak(this);constructor(public x:number){}}",
    ),
    ["a", "x"],
  );
});

test("abstract classes support template-method hierarchies and enforce TS2511 / TS2515", () => {
  // Template-method pattern, abstract fields, abstract getters/setters, and
  // multi-level abstract inheritance all check cleanly on the typed path.
  for (const source of [
    `abstract class Shape {
      abstract area(): number;
      scaled(k: number): number { return this.area() * k; }
    }
    class Circle extends Shape {
      constructor(readonly r: number) { super(); }
      area(): number { return 3 * this.r * this.r; }
    }
    function run(s: Shape): number { return s.scaled(2) + new Circle(4).area(); }`,
    `abstract class Base {
      abstract readonly x: number;
      abstract get label(): string;
      read(): number { return this.x + this.label.length; }
    }
    abstract class Mid extends Base {
      get label(): string { return "mid"; }
    }
    class Leaf extends Mid {
      constructor(readonly x: number) { super(); }
    }
    function run(): number { return new Leaf(5).read(); }`,
  ]) {
    const result = check(source);
    assert.ok(result.ok, JSON.stringify({ source, result }));
  }

  // TS2511: cannot instantiate an abstract class directly or through an alias.
  for (const source of [
    "abstract class A { abstract m(): number; } const a = new A();",
    "abstract class A {} const C = A; const a = new C();",
  ]) {
    const result = check(source);
    assert.equal(result.ok, false, source);
    if (!result.ok) {
      assert.equal(result.error.code, "TS2511", source);
      assert.equal(result.error.preventsFallback, true, source);
    }
  }

  // TS2515: concrete subclass missing an inherited abstract member.
  for (const source of [
    "abstract class A { abstract m(): number; } class B extends A {}",
    "abstract class A { abstract x: number; } class B extends A {}",
    "abstract class A { abstract get g(): number; } class B extends A {}",
    "abstract class A { abstract m(): number; } abstract class B extends A {} class C extends B {}",
  ]) {
    const result = check(source);
    assert.equal(result.ok, false, source);
    if (!result.ok) {
      assert.equal(result.error.preventsFallback, true, source);
      assert.match(
        result.error.message,
        /does not implement inherited abstract member/,
      );
    }
  }

  // Abstract members in a non-abstract class are rejected as type errors.
  const badAbstract = check("class C { abstract m(): number; }");
  assert.equal(badAbstract.ok, false);
  if (!badAbstract.ok) {
    assert.equal(badAbstract.error.preventsFallback, true);
    assert.match(badAbstract.error.message, /Abstract members can only appear/);
  }
});

test("declare fields contribute typed contracts and initialization analysis without runtime initializers", () => {
  for (const source of [
    "class Box { declare x: number; constructor(v: number) { this.x = v; } get(): number { return this.x; } }",
    "class Opt { declare tag?: string; set(t: string): void { this.tag = t; } }",
    "class Base { x: number = 10; } class Sub extends Base { declare x: number; read(): number { return this.x; } }",
  ]) {
    const result = check(source);
    assert.ok(result.ok, JSON.stringify({ source, result }));
  }
  const badWrite = check(
    "class Box { declare x: number; constructor() { this.x = 'bad'; } }",
  );
  assert.equal(badWrite.ok, false);
});
