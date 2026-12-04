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
    sha256: "449a8f7827a7b390e52a06b3b870c3ed43c0105bd1c3dbb7cc94d14b705bcb2e",
  },
  {
    source:
      "var a=1;let b={x:a,get y(){return 1},[a]:2};for(var k in b){} delete b.x;delete missing;typeof zz;",
    sha256: "81b268f0a51d052b2f40e54e19dc005643cd60e037792eced26f61238090b313",
  },
  {
    source:
      "class A{#p=1;static m(){return 1}get g(){return this.#p}}class B extends A{constructor(){super();this.q=super.g}}",
    sha256: "74a37103f0f14a251e39dc392f2139849b34b19eac78a45da0954e5c6ac0148f",
  },
  {
    source:
      "function* g(){yield 1;yield* [2]}async function f(){await 1;for await(const x of [2]){}}async function* h(){yield await 2}var arr=[...g()];",
    sha256: "25c4cdbd9191f0747a737dbb313adf027b5ce8c3f03af94766b924fd3fb1ccd6",
  },
  {
    source:
      "with({}){x}try{throw 1}catch(e){}label:for(const x of [1]){break label}",
    sha256: "3c06f69780d3a6d9ebdc15974405c594554728167748238ffb74f66c525026e6",
  },
  {
    source:
      "function p(a,b=1,...c){return arguments.length}(()=>this)();new p();`a${1}`;tag`x`;",
    sha256: "d6b8af253de050ce4732bf07a9466384ba90c5fdc58236a3ad6acb8168eb447c",
  },
  {
    source:
      "{using resource=null;}async function f(){await using resource=null;}",
    sha256: "2007698d5bf62e0188eb7b4b9c9bc4f513431c9efd33991909b87dbd4bd8411a",
  },
  {
    source:
      "if(true)function globalFn(){}function outer(){if(true)function inner(){};{function local(){}}for(let i=0;i<2;i++){(()=>i)();}}",
    sha256: "dfb5a0f29cf0799032b105f1e526b4da747442f5ad58b784c92de017b1bf6401",
  },
  {
    source: "const pattern=/(?<name>x)/u;const number=1n;number+2n;",
    sha256: "ed8b2693e7889eace8552a1fd5c4cb8e66ecd9038ac8861e0ba53876ac3c53dc",
  },
];
test("managed Script surface declares fixed instantiations and preserves lowered output", () => {
  const surface = lowering.scriptRuntimeSurface();
  assert.equal(surface.length, 260);
  const names = new Map(surface.map((entry) => [entry.name, entry]));
  assert.equal(names.size, 260);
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
    "62e1d280d68e80e534f389822a3714ee558438c777f80c92f805685484178402",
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
