import { syntaxShapeJSON } from "./syntax-shape.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createSourceTextView } from "@tint/source/text";
import {
  parseScript,
  rewriteModule,
  bindingIdentifiers,
} from "@tint/typescript/syntax";
import * as lowering from "../src/lowering/index.ts";
const corpus = [
  {
    // A `with` body keeps reference-based identifier callees (base object).
    source: "var o={m(){return this}};with(o){m();}",
    sha256: "88c70b65e0de3cb6372f6dccc00f954d57be071c826039a96bf5114359ef2604",
  },
  {
    source:
      "var a=1;let b={x:a,get y(){return 1},[a]:2};for(var k in b){} delete b.x;delete missing;typeof zz;",
    sha256: "7ebd0b2a0979303b1cf42c126f3f8cea3a8342e420a84030337d457b62862f0d",
  },
  {
    source:
      "class A{#p=1;static m(){return 1}get g(){return this.#p}}class B extends A{constructor(){super();this.q=super.g}}",
    sha256: "fe6b245324880c1317f857d887bb2a0ebe44e813623d690a08228148c44fcac7",
  },
  {
    source:
      "function* g(){yield 1;yield* [2]}async function f(){await 1;for await(const x of [2]){}}async function* h(){yield await 2}var arr=[...g()];",
    sha256: "35566730a4b038135d85241309b29165826f6abe55f7f810ed353e23099357bc",
  },
  {
    source:
      "with({}){x}try{throw 1}catch(e){}label:for(const x of [1]){break label}",
    sha256: "0a9118ddaae88ab4a00ad46e32d90f9525a90ca280ec3682216ad23eac469d88",
  },
  {
    source:
      "function p(a,b=1,...c){return arguments.length}(()=>this)();new p();`a${1}`;tag`x`;",
    sha256: "b8a27d21d8840059c8b87067dcf27964a02c24a83617bf073338ed6a4152bd75",
  },
  {
    source:
      "{using resource=null;}async function f(){await using resource=null;}",
    sha256: "26a0f83cb197bca9d00b1af24e6e018e28495fdf133423d0d882bf472a9089b2",
  },
  {
    source:
      "if(true)function globalFn(){}function outer(){if(true)function inner(){};{function local(){}}for(let i=0;i<2;i++){(()=>i)();}}",
    sha256: "d7a9e195ab5aac1acfa50ed3308cd491e94fadf4443ddc4e1c7410e496d59c84",
  },
  {
    source: "const pattern=/(?<name>x)/u;const number=1n;number+2n;",
    sha256: "9fa68da4a4e87c8e682b1537dab7f54b367efe5ad70b0d11f79097e8f7f2f702",
  },
];
test("managed Script surface declares fixed instantiations and preserves lowered output", () => {
  const surface = lowering.scriptRuntimeSurface();
  assert.equal(surface.length, 267);
  const names = new Map(surface.map((entry) => [entry.name, entry]));
  assert.equal(names.size, 267);
  assert.equal(
    surface.filter((entry) => entry.typeArguments.length > 0).length,
    46,
  );
  assert.deepEqual(names.get("getIdentifierValue")?.typeArguments, [
    "ScriptPropertyKey",
    "unknown",
  ]);
  assert.deepEqual(names.get("throwIfRuntimeError")?.typeArguments, []);
  assert.deepEqual(names.get("runScriptContext")?.typeArguments, [
    "ScriptCompletionRecord",
  ]);
  assert.deepEqual(names.get("deleteBindingReference")?.typeArguments, [
    "ScriptPropertyKey",
    "unknown",
  ]);
  assert.deepEqual(names.get("setGlobalBinding")?.typeArguments, [
    "ScriptPropertyKey",
    "unknown",
  ]);
  assert.deepEqual(names.get("setMutableBinding")?.typeArguments, ["unknown"]);
  assert.deepEqual(names.get("getBindingValue")?.typeArguments, ["unknown"]);
  const seen = new Set<string>();
  for (const item of corpus) {
    const parsed = parseScript(createSourceTextView(item.source));
    assert.ok(parsed.ok, JSON.stringify(parsed));
    const result = lowering.lowerScript(parsed.value, item.source);
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(
      createHash("sha256").update(syntaxShapeJSON(result.value)).digest("hex"),
      item.sha256,
      item.source,
    );
    rewriteModule(result.value, {
      type(type) {
        if (type.kind !== "named") return type;
        const entry = names.get(type.name);
        if (entry === undefined) return type;
        const arguments_ = (type.arguments ?? []).map((argument) => {
          assert.ok(argument.kind === "named");
          return argument.name;
        });
        assert.deepEqual(arguments_, entry.typeArguments, type.name);
        return type;
      },
      expression(expression) {
        if (
          expression.kind !== "call" ||
          expression.callee.kind !== "identifier"
        )
          return expression;
        const name = expression.callee.name,
          entry = names.get(name);
        if (entry === undefined) return expression;
        const arguments_ = (expression.typeArguments ?? []).map((type) => {
          assert.ok(type.kind === "named");
          return type.name;
        });
        assert.deepEqual(arguments_, entry.typeArguments, name);
        if (entry.typeArguments.length > 0) seen.add(name);
        return expression;
      },
    });
  }
  assert.equal(seen.size, 27, [...seen].sort().join(","));
});

test("Script entry receives host identity and derives its realm from that record", () => {
  const parsed = parseScript(createSourceTextView("var x=42;x;"));
  assert.ok(parsed.ok);
  const lowered = lowering.lowerScript(parsed.value, "var x=42;x;");
  assert.ok(lowered.ok);
  const entry = lowered.value.statements.find(
    (statement) =>
      statement.kind === "function" && statement.name === "execute",
  );
  assert.ok(entry?.kind === "function");
  const parameter = entry.parameters[1];
  assert.ok(parameter !== undefined && parameter.kind !== "pattern-parameter");
  assert.equal(parameter.name, "$script");
  const type = parameter.type;
  assert.ok(type?.kind === "named");
  assert.equal(type.name, "ScriptRecord");
  assert.ok(entry.body.kind === "block");
  const realm = entry.body.statements[0];
  assert.ok(realm?.kind === "variable");
  const pattern = realm.declarations[0];
  assert.ok(pattern);
  const identifiers = bindingIdentifiers(pattern),
    declaration = identifiers[0];
  assert.equal(identifiers.length, 1);
  assert.ok(declaration);
  assert.equal(declaration.name, "$errors");
  const initializer = declaration.initializer;
  assert.ok(initializer?.kind === "member");
  assert.equal(initializer.property, "realm");
  assert.ok(
    initializer.object.kind === "identifier" &&
      initializer.object.name === "$script",
  );
  let selfReferences = 0,
    recordReferences = 0;
  rewriteModule(lowered.value, {
    expression(expression) {
      if (expression.kind === "identifier" && expression.name === "execute")
        selfReferences++;
      if (expression.kind === "identifier" && expression.name === "$script")
        recordReferences++;
      return expression;
    },
  });
  assert.equal(selfReferences, 0);
  assert.ok(recordReferences >= 2);
  const imported = lowered.value.imports
    .flatMap((declaration) => declaration.bindings)
    .find((binding) => binding.imported === "ScriptRecord");
  assert.ok(imported?.typeOnly);
});

test("direct-eval sites keep a stable typed lowering contract", () => {
  const source =
    "function f(a){try{throw 1}catch(e){with({}){eval(a)}}}class D extends Object{constructor(){eval(7);super()}}";
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok);
  const result = lowering.lowerScript(parsed.value, source);
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(
    createHash("sha256").update(syntaxShapeJSON(result.value)).digest("hex"),
    "41cc3bf71c979d765a249f32fb3343913a0cfa31545119365dee09430402f822",
  );
});

test("outer computed reads probe packedGeneralElement first for object-array patterns while keeping packedNumberElement first for numeric loops", () => {
  const probeOrder = (source: string) => {
    const parsed = parseScript(createSourceTextView(source));
    assert.ok(parsed.ok, JSON.stringify(parsed));
    const lowered = lowering.lowerScript(parsed.value, source, {
      nativeScriptCalls: true,
    });
    assert.ok(lowered.ok, JSON.stringify(lowered));
    const order: string[] = [];
    rewriteModule(lowered.value, {
      expression(expression) {
        if (expression.kind === "call") {
          const name =
            expression.callee.kind === "identifier"
              ? expression.callee.name
              : expression.callee.kind === "member"
                ? expression.callee.property
                : undefined;
          if (
            name === "packedNumberElement" ||
            name === "packedGeneralElement" ||
            name === "packedAnyElement"
          )
            order.push(name);
        }
        return expression;
      },
    });
    return order;
  };
  assert.deepEqual(probeOrder("function f(items, i) { return items[i].x; }"), [
    "packedGeneralElement",
    "packedNumberElement",
  ]);
  assert.deepEqual(
    probeOrder("function f(list, i) { return list[i & 1].add(i); }"),
    ["packedGeneralElement", "packedNumberElement"],
  );
  assert.deepEqual(
    probeOrder("function f(scene, i) { return scene.shapes[i]; }"),
    ["packedNumberElement", "packedGeneralElement"],
  );
  assert.deepEqual(probeOrder("function f(values, i) { return values[i]; }"), [
    "packedNumberElement",
    "packedGeneralElement",
  ]);
});
