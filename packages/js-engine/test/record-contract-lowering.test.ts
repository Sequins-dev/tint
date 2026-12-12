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
  rewriteModule(lowered.value as Module, {
    statement(node) {
      if (node.kind === "variable") {
        for (const decl of node.declarations) {
          if (
            "name" in decl &&
            typeof decl.name === "string" &&
            decl.name.startsWith("$cs") &&
            decl.initializer !== undefined
          ) {
            hoistedSchemas.set(
              decl.name,
              decl.initializer as unknown as SchemaNode,
            );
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
        const arg = node.arguments[1] as unknown as SchemaNode & {
          readonly name?: string;
        };
        const schema =
          arg?.kind === "identifier" && arg.name !== undefined
            ? hoistedSchemas.get(arg.name)
            : arg;
        const types = field(schema, "types");
        contracts.push(
          (types?.elements ?? []).map((rule) => {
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
  assert.ok(imports?.includes("createCheckedSourceFunction"));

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
