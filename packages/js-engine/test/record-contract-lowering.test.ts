// Annotated record bindings get run-time property contracts on the general
// path (explicit annotations are contracts from any path). A literal field
// type, such as a union member's discriminant, admits exactly its value; it
// used to have no contract rule, which dropped the whole record's contract,
// so writes outside the declared field types went unchecked.
import assert from "node:assert/strict";
import test from "node:test";
import { createSourceTextView } from "@tint/source/text";
import {
  eraseTypeSyntax,
  parseModule,
  rewriteModule,
  type Module,
} from "@tint/typescript/syntax";
import * as lowering from "../src/lowering/index.ts";
import { createGeneralLowering } from "../src/program/index.ts";

/** Lowers a source-validated module and returns, for each
 * projectPropertyContract call, its schema's rule kinds (a literal rule with
 * its value). */
function contractRules(source: string): string[][] {
  const parsed = parseModule(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowering.lowerSourceTextModule(
    eraseTypeSyntax(parsed.value, { typeExport: () => false }),
    undefined,
    undefined,
    true,
    false,
    parsed.value,
  );
  assert.ok(lowered.ok, JSON.stringify(lowered));
  const hoistedSchemas = new Map<string, SchemaNode>();
  let sharedRules: readonly SchemaNode[] = [];
  rewriteModule(lowered.value as Module, {
    statement(node) {
      if (node.kind === "variable") {
        for (const decl of node.declarations) {
          if (
            "name" in decl &&
            typeof decl.name === "string" &&
            decl.initializer !== undefined
          ) {
            if (decl.name === "$ct") {
              sharedRules =
                (decl.initializer as unknown as SchemaNode).elements ?? [];
            } else if (decl.name.startsWith("$cs")) {
              hoistedSchemas.set(
                decl.name,
                decl.initializer as unknown as SchemaNode,
              );
            }
          }
        }
      }
      return node;
    },
  });
  const contracts: string[][] = [];
  rewriteModule(lowered.value as Module, {
    expression(node) {
      if (
        node.kind === "call" &&
        node.callee.kind === "identifier" &&
        node.callee.name === "projectPropertyContract"
      ) {
        const arg = node.arguments[1] as unknown as SchemaNode;
        const schema =
          arg?.kind === "identifier" && arg.name !== undefined
            ? hoistedSchemas.get(arg.name)
            : arg;
        const typesNode = field(schema, "types");
        const rules =
          typesNode?.kind === "identifier" && typesNode.name === "$ct"
            ? sharedRules
            : (typesNode?.elements ?? []);
        const root = field(schema, "root")?.value;
        const reachable: SchemaNode[] = [];
        if (typeof root === "number") {
          const seen = new Set<number>();
          const queue = [root];
          while (queue.length > 0) {
            const idx = queue.shift()!;
            if (idx < 0 || seen.has(idx)) continue;
            const rule = rules[idx];
            if (rule === undefined) continue;
            seen.add(idx);
            reachable.push(rule);
            const pushNum = (n: SchemaNode | undefined): void => {
              if (typeof n?.value === "number" && n.value >= 0)
                queue.push(n.value);
            };
            pushNum(field(rule, "stringIndex"));
            pushNum(field(rule, "numberIndex"));
            pushNum(field(rule, "callResult"));
            pushNum(field(rule, "result"));
            pushNum(field(rule, "element"));
            pushNum(field(rule, "key"));
            if (field(rule, "kind")?.value === "map")
              pushNum(field(rule, "value"));
            for (const el of field(rule, "elements")?.elements ?? [])
              pushNum(el);
            for (const m of field(rule, "members")?.elements ?? []) pushNum(m);
            for (const f of field(rule, "fields")?.elements ?? [])
              pushNum(field(f, "value"));
          }
        } else {
          reachable.push(...rules);
        }
        contracts.push(
          reachable.map((rule) => {
            const kind = field(rule, "kind")?.value;
            const value = field(rule, "value")?.value;
            return kind === "literal"
              ? "literal:" + String(value)
              : String(kind);
          }),
        );
      }
      return node;
    },
  });
  return contracts;
}
interface SchemaNode {
  readonly kind: string;
  readonly name?: string;
  readonly value?: string | number | boolean;
  readonly elements?: readonly SchemaNode[];
  readonly properties?: readonly {
    readonly name: string;
    readonly value: SchemaNode;
  }[];
}
function field(
  node: SchemaNode | undefined,
  name: string,
): SchemaNode | undefined {
  return node?.properties?.find((property) => property.name === name)?.value;
}

test("literal field types keep the record contract and admit exactly their value", () => {
  const [tagged] = contractRules(
    'interface Tagged { readonly kind: "tagged"; x: string; level: 1 | 2; on: true } const t: Tagged = { kind: "tagged", x: "a", level: 1, on: true }; export function f(): string { return t.x; }',
  );
  assert.ok(tagged !== undefined, "the record has a contract");
  for (const rule of [
    "literal:tagged",
    "string",
    "literal:1",
    "literal:2",
    "literal:true",
  ])
    assert.ok(tagged.includes(rule), rule + " in " + JSON.stringify(tagged));
  assert.ok(tagged.includes("union"));
});

test("records without literal fields keep their contracts", () => {
  const [plain] = contractRules(
    'interface Plain { x: string; n: number | undefined } const p: Plain = { x: "a", n: 1 }; export function f(): string { return p.x; }',
  );
  assert.ok(plain !== undefined);
  assert.ok(plain.includes("string") && plain.includes("number"));
});

test("literal unions, arrays, tuples, functions, extends, generics, collections and classes emit contracts", () => {
  const rules = contractRules(`
    type Kind = "a" | "b";
    interface Named { name: string }
    interface Labeled extends Named { label: string }
    type Box<T> = { value: T };
    class Counter { count: number = 0; }
    class Secret { #hidden: number = 1; v: number = 0; }
    let kind: Kind = "a";
    let list: number[] = [1];
    let pair: [number, string] = [1, "x"];
    let fn: (x: number) => number = (x: number): number => x;
    const named: Labeled = { name: "n", label: "l" };
    const boxed: Box<number> = { value: 1 };
    const m: Map<string, number> = new Map();
    const s: Set<number> = new Set();
    let c: Counter = new Counter();
    let sec: Secret = new Secret();
    export function f(): number { return boxed.value + c.count + sec.v + list.length + pair.length + fn(1) + m.size + s.size + kind.length + named.name.length; }
  `);
  const flat = rules.flat();
  for (const expected of [
    "literal:a",
    "literal:b",
    "array-elements",
    "tuple",
    "function",
    "object",
    "map",
    "set",
    "instance",
  ])
    assert.ok(
      flat.includes(expected),
      expected + " missing from " + JSON.stringify(rules),
    );
});

test("destructured annotated declarations emit per-binding contracts on writes", () => {
  const parsed = parseModule(
    createSourceTextView(
      "export function f(): number { let { a }: { a: number } = { a: 1 }; let [x]: [number] = [2]; a = 3; x = 4; return a + x; }",
    ),
  );
  assert.ok(parsed.ok);
  const lowered = lowering.lowerSourceTextModule(
    eraseTypeSyntax(parsed.value, { typeExport: () => false }),
    undefined,
    undefined,
    true,
    false,
    parsed.value,
  );
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let checkCalls = 0;
  rewriteModule(lowered.value as Module, {
    expression(node) {
      if (
        node.kind === "call" &&
        node.callee.kind === "identifier" &&
        node.callee.name === "checkPrimitiveContract"
      )
        checkCalls++;
      return node;
    },
  });
  // 2 initializations (a, x) + 2 reassignments (a = 3, x = 4) + return contract
  assert.ok(checkCalls >= 4, "expected >=4 contract checks, got " + checkCalls);
});

test("createGeneralLowering enforces contracts without sourceValidated for annotated modules while leaving untyped eval untouched", () => {
  const runtime = {
    objects: "objects",
    modules: "modules",
    globalEnvironment: "global",
    environmentRecords: "records",
  };
  const annotatedParsed = parseModule(
    createSourceTextView(
      "interface Point { x: number } export function run(): number { const p: Point = { x: 1 }; return p.x; }",
    ),
  );
  assert.ok(annotatedParsed.ok);
  const untypedEvalParsed = parseModule(
    createSourceTextView(
      'export function run() { let x = 1; eval("x = 2"); return x; }',
    ),
  );
  assert.ok(untypedEvalParsed.ok);
  const gen = createGeneralLowering({ runtime });

  // Annotated module with sourceValidated: false MUST still emit contracts.
  const annotatedRes = gen.lower({
    modules: [
      { id: "main", module: annotatedParsed.value, dependencies: new Map() },
    ],
    available: [
      { id: "main", module: annotatedParsed.value, dependencies: new Map() },
    ],
    entry: "main",
    start: "run",
    boundaries: [],
    sourceValidated: false,
  });
  assert.ok(annotatedRes.ok, JSON.stringify(annotatedRes));
  const generalMod = annotatedRes.value.modules.find(
    ({ id }) => id === "$general:main",
  );
  const imports = generalMod?.module.imports.flatMap(({ bindings }) =>
    bindings.map(({ imported }) => imported),
  );
  assert.ok(imports?.includes("projectPropertyContract"));

  // Pure untyped module with direct eval MUST still lower cleanly.
  const untypedRes = gen.lower({
    modules: [
      { id: "main", module: untypedEvalParsed.value, dependencies: new Map() },
    ],
    available: [
      { id: "main", module: untypedEvalParsed.value, dependencies: new Map() },
    ],
    entry: "main",
    start: "run",
    boundaries: [],
    sourceValidated: false,
  });
  assert.ok(untypedRes.ok, JSON.stringify(untypedRes));
});

test("indexed-access on optional properties includes undefined while required properties do not", () => {
  const optRules = contractRules(`
    interface Opts {
      readonly hook?: () => void;
      readonly req: () => void;
    }
    let h: Opts["hook"] = undefined;
    let p: Partial<Opts>["req"] = undefined;
    export function f(): unknown { return h ?? p; }
  `);
  assert.equal(optRules.length, 2);
  for (const ruleList of optRules) {
    assert.ok(
      ruleList.includes("function") && ruleList.includes("undefined"),
      "optional indexed-access must admit undefined: " +
        JSON.stringify(ruleList),
    );
  }
  const reqRules = contractRules(`
    interface Opts {
      readonly req: () => void;
    }
    let r: Opts["req"] = () => {};
    export function f(): unknown { return r; }
  `);
  assert.equal(reqRules.length, 1);
  assert.ok(
    reqRules[0]?.includes("function") && !reqRules[0]?.includes("undefined"),
    "required indexed-access must not admit undefined: " +
      JSON.stringify(reqRules),
  );
});

test("uninitialized generic override class fields still emit deferred: true", () => {
  const parsed = parseModule(
    createSourceTextView(`
      class Base {
        constructor(readonly mode: number | bigint) {}
      }
      class Sub<T extends number | bigint> extends Base {
        override readonly mode: T;
        constructor(m: T) {
          super(m);
          this.mode = m;
        }
      }
      export function run(): number { return new Sub<number>(1).mode; }
    `),
  );
  assert.ok(parsed.ok);
  const lowered = lowering.lowerSourceTextModule(
    eraseTypeSyntax(parsed.value, { typeExport: () => false }),
    undefined,
    undefined,
    true,
    false,
    parsed.value,
  );
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let sawDeferredModeField = false;
  rewriteModule(lowered.value as Module, {
    expression(node) {
      if (node.kind === "object") {
        let hasModeName = false;
        let hasDeferredTrue = false;
        for (const prop of node.properties) {
          if (prop === undefined || prop.kind === "spread") continue;
          if (
            prop.name === "deferred" &&
            prop.value.kind === "boolean" &&
            prop.value.value === true
          )
            hasDeferredTrue = true;
          if (prop.name === "readonly") hasModeName = true;
        }
        if (hasModeName && hasDeferredTrue) sawDeferredModeField = true;
      }
      return node;
    },
  });
  assert.ok(
    sawDeferredModeField,
    "expected uninitialized generic override readonly field to emit deferred: true",
  );
});

test("union contract schemas flatten nested union aliases like (A | B) | undefined", () => {
  const parsed = parseModule(
    createSourceTextView(`
      interface Leaf { readonly leaf: true; value: number; }
      interface Branch { readonly leaf: false; child: Node | undefined; }
      type Node = Leaf | Branch;
      export function read(node: Node | undefined): number {
        return node === undefined ? 0 : node.leaf ? node.value : 1;
      }
    `),
  );
  assert.ok(parsed.ok);
  const lowered = lowering.lowerSourceTextModule(
    eraseTypeSyntax(parsed.value, { typeExport: () => false }),
    undefined,
    undefined,
    true,
    false,
    parsed.value,
  );
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let sawFlatOptionalUnion = false;
  rewriteModule(lowered.value as Module, {
    expression(node) {
      if (node.kind === "object") {
        let isUnion = false;
        let memberCount = 0;
        for (const prop of node.properties) {
          if (prop === undefined || prop.kind === "spread") continue;
          if (
            prop.name === "kind" &&
            prop.value.kind === "string" &&
            prop.value.value === "union"
          )
            isUnion = true;
          if (prop.name === "members" && prop.value.kind === "array")
            memberCount = prop.value.elements.length;
        }
        if (isUnion && memberCount === 3) sawFlatOptionalUnion = true;
      }
      return node;
    },
  });
  assert.ok(
    sawFlatOptionalUnion,
    "expected Node | undefined to flatten to a 3-member union [Leaf, Branch, undefined]",
  );
});

test("parameter properties lower as deferred ClassFields before declared fields", () => {
  const parsed = parseModule(
    createSourceTextView(`
      class Stamp {
        created = 1;
        constructor(public name: string, readonly id = 2, private raw) {}
      }
      export function make() { return new Stamp("n", 3, 4); }
    `),
  );
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowering.lowerSourceTextModule(
    eraseTypeSyntax(parsed.value, { typeExport: () => false }),
    undefined,
    undefined,
    true,
    false,
    parsed.value,
  );
  assert.ok(lowered.ok, JSON.stringify(lowered));
  const pushedFields: {
    name: string;
    deferred: boolean;
    contractOnly: boolean;
    hasContract: boolean;
    readonly: boolean;
  }[] = [];
  rewriteModule(lowered.value as Module, {
    expression(node) {
      if (
        node.kind === "call" &&
        node.callee.kind === "member" &&
        node.callee.property === "push" &&
        node.arguments.length === 1 &&
        node.arguments[0]?.kind === "object"
      ) {
        const props = node.arguments[0].properties;
        let name: string | undefined;
        let deferred = false;
        let contractOnly = false;
        let hasContract = false;
        let readonly = false;
        for (const prop of props) {
          if (prop === undefined || prop.kind === "spread") continue;
          if (prop.name === "name" && prop.value.kind === "string")
            name = prop.value.value;
          else if (
            prop.name === "deferred" &&
            prop.value.kind === "boolean" &&
            prop.value.value
          )
            deferred = true;
          else if (
            prop.name === "contractOnly" &&
            prop.value.kind === "boolean" &&
            prop.value.value
          )
            contractOnly = true;
          else if (prop.name === "contract" || prop.name === "schema")
            hasContract = true;
          else if (
            prop.name === "readonly" &&
            prop.value.kind === "boolean" &&
            prop.value.value
          )
            readonly = true;
        }
        if (name !== undefined)
          pushedFields.push({
            name,
            deferred,
            contractOnly,
            hasContract,
            readonly,
          });
      }
      return node;
    },
  });
  assert.deepEqual(
    pushedFields.map((f) => f.name),
    ["name", "id", "raw"],
  );
  for (const field of pushedFields) {
    assert.equal(field.deferred, true, field.name);
    assert.equal(field.contractOnly, false, field.name);
  }
  assert.equal(pushedFields[0]?.hasContract, true);
  assert.equal(pushedFields[1]?.readonly, true);
  assert.equal(pushedFields[2]?.hasContract, false);
});

test("interfaces with methods, call/construct signatures, number/symbol index signatures, and computed keys keep object contracts", () => {
  const rules = contractRules(`
    interface Counter { count: number; inc(): void; read(): number }
    interface Labeled { (n: number): number; label: string }
    interface NumIndexed { [k: number]: string; name: string }
    interface SymIndexed { [k: symbol]: unknown; tag: string }
    type Ctor = { new (): object; tag: string };
    const c: Counter = { count: 0, inc() {}, read() { return 1; } };
    const l: Labeled = Object.assign((n: number): number => n, { label: "x" });
    const ni: NumIndexed = { name: "a" };
    const si: SymIndexed = { tag: "t" };
    class K { static tag = "k"; }
    const ct: Ctor = K;
    export function f(): number { return c.count + l(1) + ni.name.length + si.tag.length + ct.tag.length; }
  `);
  assert.equal(rules.length, 5, "all five annotations must emit contracts");
  assert.ok(rules[0]?.includes("object") && rules[0]?.includes("function"));
  assert.ok(rules[1]?.includes("object") && rules[1]?.includes("string"));
  assert.ok(rules[2]?.includes("object") && rules[2]?.includes("string"));
  assert.ok(rules[3]?.includes("object") && rules[3]?.includes("string"));
  assert.ok(rules[4]?.includes("object") && rules[4]?.includes("string"));
});

test("structural vs nominal user classes and structural Error vs builtin-instance", () => {
  const rules = contractRules(`
    class PublicOnly { x: number = 1; read(): number { return this.x; } }
    class WithPrivate { private secret: number = 1; x: number = 2; }
    class WithProtected { protected p: number = 1; }
    class SubProtected extends WithProtected { y: number = 2; }
    class WithHash { #h: number = 1; }
    class ParamPrivate { constructor(private a: number) {} }
    class ParamPublic { constructor(public a: number) {} }
    const a: PublicOnly = { x: 1, read: () => 1 };
    const b: WithPrivate = new WithPrivate();
    const c: SubProtected = new SubProtected();
    const d: WithHash = new WithHash();
    const e: ParamPrivate = new ParamPrivate(1);
    const f: ParamPublic = { a: 2 };
    const err: Error = { name: "E", message: "m" };
    const agg: AggregateError = { name: "A", message: "m", errors: [] };
    const dt: Date = new Date(0);
    export function run(): number { return a.x + b.x + c.y + f.a + err.name.length + agg.errors.length + dt.getTime(); }
  `);
  assert.equal(rules.length, 9);
  assert.ok(rules[0]?.includes("object"), "PublicOnly is structural");
  assert.ok(rules[1]?.includes("instance"), "WithPrivate is nominal");
  assert.ok(
    rules[2]?.includes("instance"),
    "SubProtected inherits protected -> nominal",
  );
  assert.ok(rules[3]?.includes("instance"), "WithHash is nominal");
  assert.ok(rules[4]?.includes("instance"), "ParamPrivate is nominal");
  assert.ok(rules[5]?.includes("object"), "ParamPublic is structural");
  assert.ok(rules[6]?.includes("object"), "Error is structural");
  assert.ok(
    rules[7]?.includes("object") && rules[7]?.includes("array-elements"),
    "AggregateError is structural with required errors array",
  );
  assert.ok(
    rules[8]?.includes("builtin-instance"),
    "Date stays builtin-instance",
  );
});

test("program-level contract pool shares imported interface rules without colliding same-named local types", () => {
  const parse = (src: string): Module => {
    const p = parseModule(createSourceTextView(src));
    assert.ok(p.ok, JSON.stringify(p));
    return p.value;
  };
  const sharedMod = parse(
    "export interface Shared { readonly id: number; name: string } export function mk(x: Shared): Shared { return x; }",
  );
  const modA = parse(
    'import { type Shared, mk } from "./shared.ts"; interface Local { a: number } export function runA(s: Shared, l: Local): number { return mk(s).id + l.a; }',
  );
  const modB = parse(
    'import { type Shared as S } from "./shared.ts"; interface Local { b: string } export function runB(s: S, l: Local): number { return s.id + l.b.length; }',
  );
  const entryMod = parse(
    'import { runA } from "./a.ts"; import { runB } from "./b.ts"; export const out: number = runA({ id: 1, name: "x" }, { a: 2 }) + runB({ id: 3, name: "y" }, { b: "z" });',
  );
  const modules = [
    {
      id: "entry.ts",
      module: entryMod,
      dependencies: new Map([
        ["./a.ts", "a.ts"],
        ["./b.ts", "b.ts"],
      ]),
    },
    {
      id: "a.ts",
      module: modA,
      dependencies: new Map([["./shared.ts", "shared.ts"]]),
    },
    {
      id: "b.ts",
      module: modB,
      dependencies: new Map([["./shared.ts", "shared.ts"]]),
    },
    {
      id: "shared.ts",
      module: sharedMod,
      dependencies: new Map<string, string>(),
    },
  ];
  const loweringProgram = createGeneralLowering({
    runtime: {
      objects: "objects",
      modules: "modules",
      globalEnvironment: "global",
      environmentRecords: "records",
    },
  });
  const lowered = loweringProgram.lower({
    entry: "entry.ts",
    modules,
    available: modules,
    boundaries: [],
  });
  assert.ok(lowered.ok, JSON.stringify(lowered));
  const poolMod = lowered.value.modules.find((m) =>
    m.id.startsWith("$general-contracts:"),
  );
  assert.ok(
    poolMod !== undefined,
    "emits one shared $general-contracts module",
  );
  const rootByMod = new Map<string, number[]>();
  for (const m of lowered.value.modules) {
    if (!m.id.startsWith("$general:")) continue;
    const roots: number[] = [];
    rewriteModule(m.module as Module, {
      statement(node) {
        if (node.kind === "variable") {
          for (const d of node.declarations) {
            if (
              "name" in d &&
              typeof d.name === "string" &&
              d.name.startsWith("$cs")
            ) {
              const root = field(
                d.initializer as unknown as SchemaNode,
                "root",
              )?.value;
              if (typeof root === "number") roots.push(root);
            }
          }
        }
        return node;
      },
    });
    rootByMod.set(m.id, roots);
  }
  const sharedRoots = rootByMod.get("$general:shared.ts") ?? [];
  const aRoots = rootByMod.get("$general:a.ts") ?? [];
  const bRoots = rootByMod.get("$general:b.ts") ?? [];
  assert.ok(sharedRoots.length >= 1, "shared.ts has Shared contract root");
  const sharedRoot = sharedRoots[0]!;
  assert.ok(
    aRoots.includes(sharedRoot) && bRoots.includes(sharedRoot),
    `both a.ts (${JSON.stringify(aRoots)}) and b.ts (${JSON.stringify(bRoots)}) reuse Shared root ${sharedRoot}`,
  );
  const localA = aRoots.find((r) => r !== sharedRoot);
  const localB = bRoots.find((r) => r !== sharedRoot);
  assert.ok(
    localA !== undefined && localB !== undefined && localA !== localB,
    `same-named local interfaces must get distinct rule roots: a=${localA}, b=${localB}`,
  );
});

/** The runtime calls that a module's lowered functions make. */
function runtimeCalls(source: string): string[] {
  const parsed = parseModule(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowering.lowerSourceTextModule(
    eraseTypeSyntax(parsed.value, { typeExport: () => false }),
    undefined,
    undefined,
    true,
    false,
    parsed.value,
  );
  assert.ok(lowered.ok, JSON.stringify(lowered));
  const calls: string[] = [];
  rewriteModule(lowered.value as Module, {
    expression(node) {
      if (node.kind === "call" && node.callee.kind === "identifier")
        calls.push(node.callee.name);
      return node;
    },
  });
  return calls;
}

test("annotated parameters and locals use slots, not environment records", () => {
  const typed = runtimeCalls(
    "interface P { x: number } export function f(p: P, n: number, q?: P): number { const a: P = p; let b: number = n; b = a.x; n = b; return b + (q === undefined ? 0 : q.x); }",
  );
  const untyped = runtimeCalls(
    "export function f(p, n, q) { const a = p; let b = n; b = a.x; n = b; return b + (q === undefined ? 0 : q.x); }",
  );
  const bindings = (calls: string[]): string[] =>
    calls.filter((name) => /Binding|Environment/.test(name));
  assert.deepEqual(bindings(typed), bindings(untyped));
  const count = (name: string): number =>
    typed.filter((call) => call === name).length;
  // n and b twice each (first value and write), and both ways to return.
  assert.equal(count("checkPrimitiveContract"), 6);
  // p, q and a.
  assert.equal(count("projectPropertyContract"), 3);
});

test("every way to write a function checks its declared result in place", () => {
  for (const source of [
    "export function f(o): number { return o.x; }",
    "export const f = (o): number => o.x;",
    "export const f = function (o): number { return o.x; };",
    "export const f = { m(o): number { return o.x; } };",
    "export const f = { get m(): number { return globalThis.x; } };",
    "export class F { m(o): number { return o.x; } }",
    "export class F { static m(o): number { return o.x; } }",
    "export class F { get m(): number { return this.x; } }",
    "export class F { #m(o): number { return o.x; } }",
  ])
    assert.ok(runtimeCalls(source).includes("checkPrimitiveContract"), source);
  for (const source of [
    "interface P { x: number } export function f(o): P { return o; }",
    "interface P { x: number } export const f = { m(o): P { return o; } };",
    "interface P { x: number } export class F { m(o): P { return o; } }",
  ])
    assert.ok(runtimeCalls(source).includes("projectPropertyContract"), source);
});

test("class methods use slots, not environment records", () => {
  const calls = runtimeCalls(
    "export class C { m(a, b) { const c = a + b; let d = c; d = d + 1; return d; } get v() { const w = 1; return w; } #p(x) { let y = x; return y; } static s(z) { return z; } }",
  );
  // The only one publishes the exported class.
  assert.deepEqual(
    calls.filter((name) => /Binding|Environment/.test(name)),
    ["initializeBinding"],
  );
});
