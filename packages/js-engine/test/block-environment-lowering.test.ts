import assert from "node:assert/strict";
import { test } from "node:test";
import { createSourceTextView } from "@tint/source/text";
import {
  parseModule,
  parseScript,
  rewriteModule,
  type Expression,
} from "@tint/typescript/syntax";
import { lowerScript, lowerSourceTextModule } from "../src/lowering/index.ts";
import { createLoweredRealm } from "./lowered-node-host.ts";

function countExpressions(
  text: string,
  accept: (expression: Expression) => boolean,
): number {
  const parsed = parseScript(createSourceTextView(text));
  assert.ok(parsed.ok);
  const lowered = lowerScript(parsed.value, text);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let count = 0;
  rewriteModule(lowered.value, {
    expression: (mapped) => {
      if (accept(mapped)) count++;
      return mapped;
    },
  });
  return count;
}

function runtimeCalls(text: string, name: string): number {
  return countExpressions(
    text,
    (node) =>
      node.kind === "call" &&
      node.callee.kind === "identifier" &&
      node.callee.name === name,
  );
}

function environments(text: string): number {
  return runtimeCalls(text, "createDeclarativeEnvironment");
}

test("literal nullish equality bypasses general equality completions", () => {
  const source =
    "function f(x) { return x == null || null != x || x == void 0; }";
  assert.equal(runtimeCalls(source, "looselyEqual"), 0);
  assert.equal(
    countExpressions(
      source,
      (node) => node.kind === "unary" && node.generalTag === true,
    ),
    3,
  );
});

test("hosts without IsHTMLDDA objects lower null equality to a tag test", () => {
  const source = "function f(x) { return x == null || void 0 != x; }";
  function lowered(htmlDDAObjects: boolean) {
    const parsed = parseScript(createSourceTextView(source));
    assert.ok(parsed.ok);
    const result = lowerScript(parsed.value, source, { htmlDDAObjects });
    assert.ok(result.ok, JSON.stringify(result));
    const imported = new Set(
      result.value.imports.flatMap((declaration) =>
        declaration.bindings.map((binding) => binding.imported),
      ),
    );
    let checks = 0,
      exclusions = 0;
    rewriteModule(result.value, {
      expression: (mapped) => {
        if (mapped.kind === "call" && mapped.callee.kind === "identifier") {
          if (mapped.callee.name === "scriptIsHTMLDDA") checks++;
          if (mapped.callee.name === "excludeHTMLDDAObjects") exclusions++;
        }
        return mapped;
      },
    });
    return { imported, checks, exclusions };
  }
  const hosted = lowered(true);
  assert.equal(hosted.checks, 2);
  assert.equal(hosted.exclusions, 0);
  assert.ok(!hosted.imported.has("excludeHTMLDDAObjects"));
  const plain = lowered(false);
  assert.equal(plain.checks, 0);
  assert.equal(plain.exclusions, 1);
  assert.ok(plain.imported.has("excludeHTMLDDAObjects"));
  assert.ok(!plain.imported.has("scriptIsHTMLDDA"));
});

test("null equality without IsHTMLDDA objects keeps operand order and identity", () => {
  const realm = createLoweredRealm((script, text) =>
    lowerScript(script, text, { htmlDDAObjects: false }),
  );
  assert.equal(
    realm.run(`
      const order = [];
      function at(name, value) { order.push(name); return value; }
      print(String(at("a", null) == at("b", void 0)));
      print(String(at("c", {}) == null) + " " + String(null != at("d", function () {})));
      print(String(0 == null) + " " + String("" == void 0) + " " + String(0n != null));
      with ({ undefined: 1 }) print(String(undefined == null));
      print(order.join(""));
    `),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "true",
    "false true",
    "false false true",
    "false",
    "abcd",
  ]);
});

test("numeric loose equality guards a scalar comparison", () => {
  const source = "function f(x, y) { if (x == y) return 1; return 0; }";
  assert.equal(runtimeCalls(source, "looselyEqual"), 0);
  assert.equal(runtimeCalls(source, "looselyEqualOrThrow"), 1);
});

test("primitive typeof predicates bypass the object classifier", () => {
  for (const category of ["number", "boolean", "string"])
    assert.equal(
      runtimeCalls(
        'function f(x) { return typeof x === "' + category + '"; }',
        "objectValueTypeof",
      ),
      0,
    );
});

test("nullish comparisons and typeof predicates preserve evaluation boundaries", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
      let reads = 0;
      let x = {
        get value() { reads++; return undefined; },
        valueOf() { throw "nullish equality must not coerce"; }
      };
      print(String(x.value == null) + " " + String(null == x) + " " + String(reads));
      print(String(false != null) + " " + String(0 == void 0) + " " + String(null == void 0));
      print(String(1n == null) + " " + String(Symbol() != null));
      print(String(typeof missing === "number"));
      print(String(typeof -0 === "number") + " " + String("number" !== typeof NaN));
      try { typeof notInitialized === "boolean"; } catch (error) { print(error.name); }
      let notInitialized = true;
      with ({undefined: 3}) print(String(3 == undefined));
      print(String(NaN == NaN) + " " + String(-0 == 0));
      print(String(5 == { valueOf() { print("coerce"); return "5"; } }));
      try {
        null == { get bad() { throw "getter"; } }.bad;
      } catch (error) { print(error); }
    `),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "true false 1",
    "true false true",
    "false true",
    "false",
    "true false",
    "ReferenceError",
    "true",
    "false true",
    "coerce",
    "true",
    "getter",
  ]);
});

test("blocks without lexically scoped declarations create no environment", () => {
  const base = environments("0;");
  assert.equal(environments("{}{}{ {f();} }"), base);
  for (const declaration of ["let a=1;", "const b=1;"])
    assert.equal(environments("{" + declaration + "}{}"), base, declaration);
  assert.equal(environments("{class C{}}"), environments("class C{}"));
  assert.equal(environments("{let a=1;eval('a');}"), base + 1);
  assert.equal(environments("{var v=1;}"), environments("var v=1;"));
  assert.equal(
    environments("{function g(){}}"),
    environments("function g(){}"),
  );
});

function loweredStatements(text: string): number {
  const parsed = parseScript(createSourceTextView(text));
  assert.ok(parsed.ok);
  const lowered = lowerScript(parsed.value, text);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let count = 0;
  rewriteModule(lowered.value, {
    statement: (mapped) => {
      count++;
      return mapped;
    },
  });
  return count;
}

test("blocks that lower to nothing leave no statement behind", () => {
  // regress-610026 evaluates 2^21 sequential empty blocks: each must cost no
  // lowered statement, or the embedded compiler checks millions of no-ops.
  const base = loweredStatements("0;");
  assert.equal(loweredStatements("0;{}{}{}"), base);
  assert.equal(loweredStatements("0;{{}{{}}}"), base);
  assert.equal(loweredStatements("0;" + "{}".repeat(64)), base);
});

test("eliding empty block environments is unobservable", () => {
  for (const [source, printed] of [
    // Direct eval inside a declaration-free block sees the same bindings.
    ['let x=1;{ print(String(eval("x"))); }', ["1"]],
    [
      '{ eval("let y=2; print(String(y))"); } print(typeof y);',
      ["2", "undefined"],
    ],
    [
      'let z=3;{ try { eval("var z=4"); } catch (e) { print(e.name); } }',
      ["SyntaxError"],
    ],
    ['var w=5;{ eval("var w=6"); } print(String(w));', ["6"]],
    // Closures and nested declarations keep their own environments.
    [
      "let f;{ let k=7; f=function(){return k;}; } { print(String(f())); }",
      ["7"],
    ],
    ["{ { function h(){return 8;} print(String(h())); } }", ["8"]],
    // TDZ still applies inside a declaring block nested in an empty one.
    [
      "{ { try { q; } catch (e) { print(e.name); } let q=1; } }",
      ["ReferenceError"],
    ],
    // Labels, breaks and completion values are unaffected.
    ['a: { print("in"); break a; print("no"); } print("out");', ["in", "out"]],
    ['print(String(eval("{ 9; } {}")));', ["9"]],
    // Blocks that lower to nothing keep labels, branches, loops and
    // completion values intact.
    ['print(String(eval("{}")));', ["undefined"]],
    ['print(String(eval("1; {} {{}}")));', ["1"]],
    ['print(String(eval("2; l: {} ")));', ["2"]],
    [
      'l: {} if (true) {} else {} while (false) {} do {} while (false); print("ok");',
      ["ok"],
    ],
    ['print(String(eval("3; if (true) {} else {}")));', ["undefined"]],
    ['print(String(eval("4; do {} while (false);")));', ["undefined"]],
  ] as const) {
    const realm = createLoweredRealm();
    assert.equal(realm.run(source), "none", source);
    assert.deepEqual(realm.printed, printed, source);
  }
});

test("a for-let loop without an escaping binding needs no lexical record", () => {
  const base = environments("function count() {}");
  assert.equal(
    environments("function count() { for (let i = 0; i < 5; i++) print(i); }"),
    base,
  );
});

test("nested block bindings use the same captured slots after the block exits", () => {
  const source = `
    function outer(value) {
      let read;
      { let captured = value; read = () => ++captured; }
      return read;
    }
  `;
  assert.equal(runtimeCalls(source, "getIdentifierValue"), 0);
  assert.equal(runtimeCalls(source, "resolveBinding"), 0);
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        "const next = outer(40); print(String(next())); print(String(next()));",
    ),
    "none",
  );
  assert.deepEqual(realm.printed, ["41", "42"]);
});

test("an initialized for-let counter uses a native slot for reads and writes", () => {
  const source = "function count() { for (let i = 0; i < 5; i++) i; }";
  assert.equal(runtimeCalls(source, "getIdentifierValue"), 0);
  assert.equal(runtimeCalls(source, "putBindingReference"), 0);
});

test("initialized uncaptured body locals use native slots", () => {
  const source =
    "function sum() { const step = 1; let total = 0; total += step; return total; }";
  assert.equal(runtimeCalls(source, "getIdentifierValue"), 0);
  assert.equal(runtimeCalls(source, "putBindingReference"), 0);
});

test("general arithmetic in a slot-backed loop emits a guarded numeric operation", () => {
  const source =
    "function sum(x) { let total = 0; for (let i = 0; i < 5; i++) total += x; return total; }";
  assert.ok(
    countExpressions(
      source,
      (node) => node.kind === "binary" && node.operator === "+",
    ) > 0,
  );
  assert.equal(runtimeCalls(source, "binaryObjectValueOperation"), 0);
  assert.equal(runtimeCalls(source, "binaryObjectValueOperationOrThrow"), 2);
});

test("for-let captures keep distinct initialization and iteration environments", () => {
  const realm = createLoweredRealm();
  const source = `
    function run() {
      let first, second, third;
      for (let i = 0, initial = () => i; i < 2; i++) {
        if (i === 0) {
          first = initial;
          second = () => i;
          continue;
        }
        third = () => i;
      }
      print(String(first()));
      print(String(second()));
      print(String(third()));
    }
    run();
  `;
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, ["0", "0", "1"]);
  assert.equal(runtimeCalls(source, "getBindingValue"), 0);
});

test("a direct eval closure keeps its own for-let iteration environment", () => {
  const realm = createLoweredRealm();
  const source = `
    function run() {
      let first, second;
      for (let i = 0; i < 2; i++) {
        if (i === 0) first = eval("() => i");
        else second = eval("() => i");
      }
      print(String(first()));
      print(String(second()));
    }
    run();
  `;
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, ["0", "1"]);
});

test("a local numeric leaf emits a direct typed closure and retains its general call", () => {
  const source =
    "function run(x) { let f = value => value + 1; return 0 + f(x); }";
  assert.equal(
    countExpressions(
      source,
      (node) =>
        node.kind === "arrow" &&
        node.returnType?.kind === "named" &&
        node.returnType.name === "number",
    ),
    1,
  );
  assert.equal(runtimeCalls(source, "callObjectValue"), 1);
});

test("numeric leaf call guards preserve the evaluated callee and the general operands", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
      function run() {
        let f = value => value + 1;
        print(String(f(41)));
        print(String(f("4")));
        function replace() { return 11; }
        f = replace;
        print(String(f(2)));
        let g = value => value + 1;
        print(String(g((g = replace, 2))));
        print(String(g(1)));
      }
      run();
    `),
    "none",
  );
  assert.deepEqual(realm.printed, ["42", "41", "11", "3", "11"]);
});

test("numeric loops specialize whole functions behind an argument guard", () => {
  const source = `
    function sum(bound) {
      const next = value => value + 1;
      let result = 0;
      for (let i = 0; i < bound; i++) result += next(i);
      return result;
    }
  `;
  let numericLoops = 0;
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok);
  const lowered = lowerScript(parsed.value, source);
  assert.ok(lowered.ok);
  rewriteModule(lowered.value, {
    expression: (node) => {
      if (
        node.kind === "arrow" &&
        node.returnType?.kind === "named" &&
        node.returnType.name === "number" &&
        node.body.kind === "block" &&
        node.parameters[0]?.kind !== "pattern-parameter" &&
        node.parameters[0]?.name === "bound"
      )
        numericLoops++;
      return node;
    },
  });
  assert.equal(numericLoops, 1);

  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        `
      print(String(sum(3)));
      print(String(sum("3")));
      print(String(sum(NaN)));
      let reads = 0;
      print(String(sum({ valueOf() { reads++; return 2; } })));
      print(String(reads));
    `,
    ),
    "none",
  );
  assert.deepEqual(realm.printed, ["6", "6", "0", "3", "3"]);
});

test("Uint8Array numeric loops specialize behind bounds and type guards", () => {
  const source = `
    function sieveCount(limit, flags) {
      let count = 0;
      for (let p = 2; p <= limit; p++) {
        if (flags[p] === 0) {
          count++;
          for (let m = p * p; m <= limit; m += p) {
            flags[m] = 1;
          }
        }
      }
      return count;
    }
  `;
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok);
  const lowered = lowerScript(parsed.value, source);
  assert.ok(lowered.ok);
  const u8Helpers = lowered.value.statements.filter(
    (s) => s?.kind === "function" && s.name.startsWith("__tint_spec_u8_"),
  );
  assert.equal(u8Helpers.length, 1);

  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        `
      print(String(sieveCount(30, new Uint8Array(31))));
      print(String(sieveCount(10, new Uint8Array(11))));
      // Non-Uint8Array fallback (plain array)
      const arr = new Array(11).fill(0);
      print(String(sieveCount(10, arr)));
      // Out-of-bounds limit fallback (Uint8Array shorter than limit)
      const short = new Uint8Array(5);
      print(String(sieveCount(6, short)));
    `,
    ),
    "none",
  );
  assert.deepEqual(realm.printed, ["10", "4", "4", "2"]);
});

test("pure-numeric recursive functions specialize behind identity and argument guards", () => {
  const source = `
    function fib(n) {
      return n < 2 ? n : fib(n - 1) + fib(n - 2);
    }
    export { fib };
  `;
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
  const recHelpers = lowered.value.statements.filter(
    (s) => s?.kind === "function" && s.name.startsWith("__tint_spec_rec_"),
  );
  assert.equal(recHelpers.length, 1);
});

test("simple parameter reads and writes use their bound slots", () => {
  const source = "function update(value) { value = 'js'; return value; }";
  assert.equal(runtimeCalls(source, "getIdentifierValue"), 0);
  assert.equal(runtimeCalls(source, "putBindingReference"), 0);
  assert.equal(runtimeCalls(source, "createMutableBinding"), 0);
});

test("known captures read the parameter slot and share subsequent writes", () => {
  const source = "function outer(value) { return () => ++value; }";
  assert.equal(runtimeCalls(source, "resolveBinding"), 0);
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        "const next = outer(40); print(String(next())); print(String(next()));",
    ),
    "none",
  );
  assert.deepEqual(realm.printed, ["41", "42"]);
});

test("strict direct eval can capture enclosing parameters after return", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
      function outer(value) {
        "use strict";
        function inner() {
          const step = 1;
          return eval("() => value += step");
        }
        return inner();
      }
      const next = outer(40);
      print(String(next()));
      print(String(next()));
    `),
    "none",
  );
  assert.deepEqual(realm.printed, ["41", "42"]);
});

test("escaped sloppy arguments and closures alias the same parameter", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
      let escaped, read;
      function remember(value) {
        escaped = arguments;
        read = () => value;
      }
      remember(1);
      escaped[0] = 42;
      print(String(read()));
    `),
    "none",
  );
  assert.deepEqual(realm.printed, ["42"]);
});

test("parameter aliases and deletion retain Script binding semantics", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
      function duplicate(value, value) { return value; }
      function redeclared(value) { var value = 42; return value; }
      function removable(value) { return delete value; }
      print(String(duplicate(0, 42)));
      print(String(redeclared(0)));
      print(String(removable(0)));
    `),
    "none",
  );
  assert.deepEqual(realm.printed, ["42", "42", "false"]);
});

test("locals and parameters carry mutations across await in a loop", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
      async function sum(step) {
        let total = 0;
        for (let i = 0; i < 3; i++) {
          step += i;
          await step;
          total += ++step;
        }
        print(String(total));
      }
      sum(1);
    `),
    "none",
  );
  realm.drain();
  assert.deepEqual(realm.printed, ["13"]);
});

test("Annex B updates the outer var at block evaluation", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
      function run(take) {
        print(typeof inner);
        if (take) {
          print(String(inner()));
          function inner() { return 42; }
        }
        print(typeof inner);
      }
      run(false);
      run(true);
    `),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "undefined",
    "undefined",
    "undefined",
    "42",
    "function",
  ]);
});

test("function-body lexical references resolve to initialized or TDZ slots", () => {
  const source = `
    function outer() {
      const early = () => later;
      let caught = false;
      try { early(); } catch (error) { caught = error instanceof ReferenceError; }
      let later = 40;
      const late = () => ++later;
      return caught && early() === 40 && late() === 41 && early() === 41;
    }
  `;
  assert.equal(runtimeCalls(source, "getBindingValue"), 0);
  const realm = createLoweredRealm();
  assert.equal(realm.run(source + "print(String(outer()));"), "none");
  assert.deepEqual(realm.printed, ["true"]);
});

test("function vars and hoisted functions use slots shared with closures", () => {
  const source = `function f(n) {
    var sum;
    if (sum !== undefined) return 1;
    sum = 0;
    for (var i = 0; i < n; i++) add(i);
    return () => sum;
    function add(x) { sum += x; }
  }`;
  assert.equal(runtimeCalls(source, "instantiateFunctionBody"), 0);
  // `undefined` is a constant, not a global lookup.
  assert.equal(runtimeCalls(source, "getIdentifierValue"), 0);
  const realm = createLoweredRealm();
  assert.equal(realm.run(source + "print(String(f(4)()));"), "none");
  assert.deepEqual(realm.printed, ["6"]);
});

test("class and named-function self references use lexical slots", () => {
  const source = `
    const fn = function self() { self = 1; return self; };
    class C { static read() { return C; } }
    const classRead = C.read;
  `;
  // The synthetic constructor retains its environment.
  assert.equal(environments(source), 1);
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(source + "print(String(fn() === fn && classRead() === C))"),
    "none",
  );
  assert.deepEqual(realm.printed, ["true"]);
});

test("class name slots preserve the heritage TDZ and lexical arrow receivers", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
      try { const Invalid = class Inner extends Inner {}; }
      catch (error) { print(error.name); }
      class Base { value() { return 40; } }
      class Derived extends Base {
        #extra = 2;
        value() { return (() => super.value() + this.#extra)(); }
      }
      function Constructor() { this.target = () => new.target; }
      print(String(new Derived().value()));
      print(String(new Constructor().target() === Constructor));
    `),
    "none",
  );
  assert.deepEqual(realm.printed, ["ReferenceError", "42", "true"]);
});

test("Annex B copies the initialized block slot into the function var slot", () => {
  const source = `function f() {
    const before = typeof inner;
    if (true) { function inner() { return 42; } }
    return before + " " + inner();
  }`;
  assert.equal(runtimeCalls(source, "getBindingValue"), 0);
  assert.equal(environments(source), 0);
  const realm = createLoweredRealm();
  assert.equal(realm.run(source + " print(f());"), "none");
  assert.deepEqual(realm.printed, ["undefined 42"]);
});

test("direct eval in a sibling function leaves unrelated locals in slots", () => {
  const source = `
    function read(value) { const local = value; return local; }
    function dynamic() { const text = "ignored"; return eval("text"); }
  `;
  assert.equal(runtimeCalls(source, "getIdentifierValue"), 1);
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(source + "print(String(read(42)));print(dynamic());"),
    "none",
  );
  assert.deepEqual(realm.printed, ["42", "ignored"]);
});

test("with lookup preserves the receiver and unrelated functions keep slots", () => {
  const source = `
    function safe(input) { const step = () => input + 1; return step(); }
    function dynamic(target) { with (target) { return step(); } }
  `;
  assert.equal(runtimeCalls(source, "getIdentifierValue"), 1);
  assert.equal(runtimeCalls(source, "getBindingThisValue"), 1);
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        "print(String(safe(41)));print(String(dynamic({value: 42, step() { return this.value; }})));",
    ),
    "none",
  );
  assert.deepEqual(realm.printed, ["42", "42"]);
});

test("destructured lexicals use fixed slots and retain TDZ in defaults", () => {
  const source = `
    function read() {
      let {a, b = a} = {a: 42};
      return () => b;
    }
  `;
  assert.equal(runtimeCalls(source, "getIdentifierValue"), 0);
  assert.equal(environments(source), 0);
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        "print(String(read()())); try { let [x = y, y] = []; } catch (error) { print(error.name); }",
    ),
    "none",
  );
  assert.deepEqual(realm.printed, ["42", "ReferenceError"]);
});

test("a Script-level for let counter with no capture stays in a slot", () => {
  const source = "for (let i = 0; i < 2; i++) { i; }";
  assert.equal(environments(source), 0);
  assert.equal(runtimeCalls(source, "getIdentifierValue"), 0);
});

test("for-of bindings use fresh slots after evaluating the iterable", () => {
  const source = `
    function read() {
      const readers = [];
      for (let value of [40, 42]) readers.push(() => value);
      return readers;
    }
  `;
  assert.equal(runtimeCalls(source, "getIdentifierValue"), 0);
  assert.equal(environments(source), 0);
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        "let [first, second] = read(); print(String(first())); print(String(second())); try { for (let value of value) {} } catch (error) { print(error.name); }",
    ),
    "none",
  );
  assert.deepEqual(realm.printed, ["40", "42", "ReferenceError"]);
});

test("catch slots preserve Annex B's redirected var initializer", () => {
  const source = `
    function read() {
      let closure;
      try { throw 40; }
      catch (value) {
        var value = 42;
        closure = () => value;
      }
      return typeof value + " " + closure();
    }
  `;
  assert.equal(runtimeCalls(source, "getIdentifierValue"), 0);
  assert.equal(environments(source), 0);
  const realm = createLoweredRealm();
  assert.equal(realm.run(source + "print(read());"), "none");
  assert.deepEqual(realm.printed, ["undefined 42"]);
});

test("Script lexical cells are located once for all resolved references", () => {
  const source =
    "let total = 40; function next() { total += 2; return total; }";
  assert.equal(runtimeCalls(source, "getIdentifierValue"), 0);
  assert.equal(runtimeCalls(source, "resolveBinding"), 0);
  assert.equal(runtimeCalls(source, "findBinding"), 1);
  const realm = createLoweredRealm();
  assert.equal(realm.run(source + "print(String(next()));"), "none");
  assert.equal(realm.run("print(String(next()));"), "none");
  assert.deepEqual(realm.printed, ["42", "44"]);
});

test("defaults, destructuring and rest share initialized parameter slots", () => {
  const source = `
    function read(make = () => later, {value: later} = {value: 41}, ...rest) {
      return make() + rest[0];
    }
  `;
  assert.equal(runtimeCalls(source, "getIdentifierValue"), 0);
  assert.equal(environments(source), 0);
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        "print(String(read(undefined, undefined, 1))); function early(a = b, b = 0) {} try { early(); } catch (error) { print(error.name); }",
    ),
    "none",
  );
  assert.deepEqual(realm.printed, ["42", "ReferenceError"]);
});

test("ordinary functions and arrows resolve the nearest arguments binding", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
      function outer(arguments) {
        function inner(ignored) {
          return (() => arguments[0])();
        }
        return inner(42);
      }
      print(outer(7));
      function explicit(arguments) { return (() => arguments)(); }
      print(explicit(7));
      { let arguments = 9; print((() => arguments)()); }
    `),
    "none",
  );
  assert.deepEqual(realm.printed, ["42", "7", "9"]);
});

test("general numeric updates and arithmetic emit native arithmetic", () => {
  const source = "function calculate(x, y) { x++; return x * y; }";
  for (const operator of ["+", "*"])
    assert.ok(
      countExpressions(
        source,
        (node) => node.kind === "binary" && node.operator === operator,
      ) > 0,
      operator,
    );
  assert.equal(runtimeCalls(source, "updateObjectValue"), 1);
});

test("general primitive operations preserve ordering and numeric boundaries", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
      let order = "";
      const target = {
        get value() { order += "g"; return { valueOf() { order += "v"; return 4; } }; },
        set value(x) { order += "s" + x; },
      };
      const old = target.value++;
      print(order + " " + old);
      let zero = -0;
      const before = zero++;
      print(String(1 / before));
      let big = 1n;
      const was = big++;
      print(String(was === 1n && big === 2n));
      function calculate(a, b) { return (a * b) + (a << b); }
      print(String(calculate(true, 2)));
      function abrupt() {
        let value = { valueOf() { throw 7; } };
        try { value++; } catch (error) { return error; }
      }
      print(String(abrupt()));
    `),
    "none",
  );
  assert.deepEqual(realm.printed, ["gvs5 4", "-Infinity", "true", "6", "7"]);
});

test("general truthiness and equality preserve primitive and slow cases", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
      function truth(value) { return value ? "T" : "F"; }
      function equal(a, b) { return a === b; }
      const values = [true, false, undefined, null, 0, -0, NaN, Infinity, "", "x", 0n, 1n, {}];
      let output = "";
      for (let i = 0; i < values.length; i++) output += truth(values[i]);
      print(output);
      const same = {};
      print(String(equal(NaN, NaN) || equal(false, 0) || equal(undefined, null) ||
        !equal(0, -0) || !equal(true, true) || !equal(same, same) || equal({}, {})));
    `),
    "none",
  );
  assert.deepEqual(realm.printed, ["TFFFFFFTFTFTT", "false"]);
});

test("known ordinary signatures use a positional entry with an exotic fallback", () => {
  const source = "function add(x, y) { return x + y; } add(1, 2);";
  assert.equal(runtimeCalls(source, "createRegisterSourceFunction"), 1);
  assert.equal(runtimeCalls(source, "callRegisterObjectValue"), 1);
});

test("positional source calls preserve receiver, legacy arguments and unwinding", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
    let order = "";
    function observed(a, b) {
      order += "f";
      const args = observed.arguments;
      if (a === "throw") throw "boom";
      return [this.label, a, b, args.length, args[2]].join("/");
    }
    const obj = {
      label: "receiver",
      get method() { order += "g"; return observed; },
    };
    function argument() { order += "a"; return 7; }
    print(obj.method(argument()));
    print(String(order));
    print(obj.method(1, 2, 3));
    print(String(observed.arguments));
    try { obj.method("throw"); } catch (error) { print(error); }
    print(String(observed.arguments));
    const proxy = new Proxy(observed, {
      apply(target, receiver, args) {
        order += "p";
        return Reflect.apply(target, receiver, args);
      }
    });
    obj.callProxy = proxy;
    print(obj.callProxy(4, 5));
    print(String(order));
    function Constructor(a) { this.result = (new.target === Constructor) ? a : 0; }
    print(String(new Constructor(42).result));
  `),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "receiver/7//1/",
    "gaf",
    "receiver/1/2/3/3",
    "null",
    "boom",
    "null",
    "receiver/4/5/2/",
    "gafgfgfpf",
    "42",
  ]);
});

test("constant-name reads and writes get their own property cache", () => {
  const source =
    "function read(o) { return o.x; } function write(o, value) { o.x = value; }";
  assert.equal(runtimeCalls(source, "createScriptPropertyCache"), 2);
  assert.equal(runtimeCalls(source, "readCachedObjectValueProperty"), 1);
  assert.equal(runtimeCalls(source, "writeCachedObjectValueProperty"), 1);
});

test("an inline property store checks the shape after evaluating its RHS", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
      const receiver = { field: 0 };
      let changes = "";
      function store(value) { receiver.field = value(); }
      function plain() { return 1; }
      store(plain);
      store(plain);
      store(function replace() {
        Object.defineProperty(receiver, "field", {
          configurable: true,
          set(value) { changes += value; }
        });
        return 42;
      });
      print(changes);
      print(String(receiver.field));
    `),
    "none",
  );
  assert.deepEqual(realm.printed, ["42", "undefined"]);
});

test("computed writes use the indexed path after evaluating the value", () => {
  const source = "function store(o, key, value) { o[key] = value(); }";
  assert.equal(runtimeCalls(source, "writeObjectValuePropertyKey"), 1);
  assert.equal(runtimeCalls(source, "storePackedNumberElement"), 1);
  assert.equal(runtimeCalls(source, "objectPropertyKey"), 0);
});

test("calls named like inline builtins keep the register call when the guard misses", () => {
  // o.add and o.get may be Set.prototype.add and Map.prototype.get; when
  // they are not, the evaluated operands go to the ordinary register call.
  const source = "function f(o){return o.add(1) + o.get(2) + Math.floor(o)}";
  assert.equal(runtimeCalls(source, "callRegisterObjectValue"), 3);
  assert.equal(runtimeCalls(source, "callObjectValue"), 0);
  assert.equal(runtimeCalls(source, "scriptStrictEqual"), 0);
});

test("fixed-arity calls construct one argument list after evaluating operands", () => {
  const count = countExpressions(
    "unknownTarget(first(), 2, 3, 4, 5, 6, last());",
    (node) => node.kind === "array" && node.elements.length === 7,
  );
  assert.equal(count, 1);
});

test("wide strict entries use positional dispatch and keep an exotic fallback", () => {
  const source = `"use strict";
    function select(a, b, c, d, e, f) { return f === undefined ? a : f; }
    select(1, 2, 3, 4, 5, 6);
  `;
  assert.equal(runtimeCalls(source, "createWideRegisterSourceFunction"), 1);
  assert.equal(runtimeCalls(source, "callWideRegisterObjectValue"), 1);
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
    "use strict";
    let order = "";
    const receiver = {name: "target", call(a,b,c,d,e,f) {
      if (f === "throw") throw "abrupt";
      return this.name + "/" + a + "/" + f;
    }};
    function value(n) { order += n; return n; }
    print(receiver.call(value(1), value(2), value(3), value(4), value(5), value(6)));
    print(receiver.call(7));
    const bound = receiver.call.bind(receiver, 8);
    print(bound(2, 3, 4, 5, "bound"));
    try { receiver.call(1, 2, 3, 4, 5, "throw"); } catch (error) { print(error); }
    print(receiver.call(9, 10, 11));
    print(order);
  `),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "target/1/6",
    "target/7/undefined",
    "target/8/bound",
    "abrupt",
    "target/9/undefined",
    "123456",
  ]);
});

test("wide calls preserve receiver, operand order, and abrupt completion", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
    let order = "";
    const object = {
      name: "receiver",
      get call() {
        order += "g";
        return function (a, b, c, d, e, f) {
          order += "f";
          return this.name + "/" + arguments.length + "/" + [a,b,c,d,e,f].join(",");
        };
      }
    };
    function arg(value) {
      order += value;
      if (value === "x") throw value;
      return value;
    }
    print(object.call(arg(1), arg(2), arg(3), arg(4), arg(5), arg(6)));
    try { object.call(arg(7), arg(8), arg("x"), arg(9)); }
    catch (error) { print(error); }
    print(object.call(arg(0), ...[1, 2], arg(3), 4, 5));
    print(order);
  `),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "receiver/6/1,2,3,4,5,6",
    "x",
    "receiver/6/0,1,2,3,4,5",
    "g123456fg78xg03f",
  ]);
});

test("numeric array reads preserve holes, accessors, proxies, and key coercion", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
    let order = "";
    function read(array, key) { return array[key]; }
    const values = [42, undefined];
    const prototype = Object.create(Array.prototype);
    Object.defineProperty(prototype, "1", {get() { order += "h"; return 7; }});
    Object.setPrototypeOf(values, prototype);
    print(String(read(values, -0)));
    print(String(read(values, 1)));
    delete values[1];
    print(String(read(values, 1)));
    values["0.5"] = 11;
    values.NaN = 12;
    print(String(read(values, 0.5)));
    print(String(read(values, NaN)));
    Object.defineProperty(values, "0", {get() {
      order += this === values ? "g" : "G";
      throw "getter";
    }});
    try { read(values, 0); } catch (error) { print(error); }
    const proxy = new Proxy([1], {get(target, key) { order += typeof key; return 8; }});
    print(String(read(proxy, 0)));
    print(String(read(proxy, {[Symbol.toPrimitive]() { order += "k"; return 0; }})));
    print(order);
  `),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "42",
    "undefined",
    "7",
    "11",
    "12",
    "getter",
    "8",
    "8",
    "hgstringkstring",
  ]);
});

test("primitive concatenation preserves coercion order and UTF-16 length", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
    function concat(left, right) { return left + right; }
    let order = "";
    function value(label, result) {
      return {[Symbol.toPrimitive](hint) { order += label + hint; return result; }};
    }
    print(concat("a", "🦉"));
    print(String(concat("a", "🦉").length));
    print(concat(value("l", "left"), value("r", "right")));
    print(String(concat(1, 2)));
    try { concat("a", Symbol()); } catch (error) { print(error.name); }
    try { concat({valueOf() { throw "left"; }}, value("x", "right")); }
    catch (error) { print(error); }
    print(order);
  `),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "a🦉",
    "3",
    "leftright",
    "3",
    "TypeError",
    "left",
    "ldefaultrdefault",
  ]);
});

test("literal data properties keep their flags and skip inherited setters", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
    let order = "";
    const proto = { set x(value) { throw "setter"; } };
    const object = { __proto__: proto, x: 1, get y() { throw "getter"; },
      [((order += "k"), "y")]: ((order += "v"), 2),
      ...new Proxy({z: 3}, {
        get(target, key) { order += key; return Reflect.get(target, key); }
      })
    };
    const descriptor = Object.getOwnPropertyDescriptor(object, "x");
    print(String(object.x + object.y + object.z));
    print(String(descriptor.writable && descriptor.enumerable && descriptor.configurable));
    print(order);
  `),
    "none",
  );
  assert.deepEqual(realm.printed, ["6", "true", "kvz"]);
});

test("cached property and method sites follow shadowing, replacement and proxies", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
    const first = {method() { return this.value + 1; }};
    const second = {method() { return this.value + 2; }};
    const base = Object.create(first);
    base.value = 40;
    function call(o) { return o.method(); }
    function read(o) { return o.value; }
    function write(o, value) { o.value = value; }
    print(String(call(base)));
    Object.setPrototypeOf(base, second);
    print(String(call(base)));
    base.method = () => 7;
    print(String(call(base)));
    delete base.method;
    print(String(call(base)));
    print(String(read(base)));
    write(base, 41);
    print(String(read(base)));
    let order = "";
    Object.defineProperty(base, "value", {
      configurable: true,
      get() { order += "g"; return 8; },
      set(value) { order += "s" + value; }
    });
    write(base, 9);
    print(String(read(base)));
    const proxy = new Proxy(base, {
      get(target, key, receiver) { order += "p"; return Reflect.get(target, key, receiver); },
    });
    print(String(read(proxy)));
    print(order);
    Object.defineProperty(base, "value", { get() { throw "boom"; } });
    try { read(base); } catch (error) { print(error); }
  `),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "41",
    "42",
    "7",
    "42",
    "40",
    "41",
    "8",
    "8",
    "s9gpg",
    "boom",
  ]);
});

test("polymorphic sites keep receivers and follow a replaced prototype", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
    const prototypes = Array.from([1,2,3,4,5,6], n => ({call() { return this.value + n; }}));
    const receivers = prototypes.map((prototype, index) => {
      const object = Object.create(prototype);
      object["own" + index] = true;
      object.value = 10;
      return object;
    });
    function invoke(object) { return object.call(); }
    for (let round = 0; round < 2; round++)
      for (const object of receivers) print(String(invoke(object)));
    Object.setPrototypeOf(receivers[0], prototypes[5]);
    print(String(invoke(receivers[0])));
    prototypes[5].call = function () { return this.value; };
    print(String(invoke(receivers[5])));
    Object.defineProperty(prototypes[5], "call", { get() { throw "changed"; } });
    try { invoke(receivers[0]); } catch (error) { print(error); }
  `),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "11",
    "12",
    "13",
    "14",
    "15",
    "16",
    "11",
    "12",
    "13",
    "14",
    "15",
    "16",
    "16",
    "10",
    "changed",
  ]);
});

test("a named load reads the receiver's value, a method call its inherited entries, and a named store uses the store cache", () => {
  const read = "function read(object) { return object.value; }",
    call = "function call(object) { return object.method(1); }",
    write = "function write(object) { object.value = 1; }";
  // A named load probes own slots first and checks inherited entries on an own
  // miss before falling back to the helper.
  assert.equal(runtimeCalls(read, "cachedOwnPropertyValue"), 1);
  assert.equal(runtimeCalls(read, "cachedInheritedPropertyValue"), 1);
  assert.equal(runtimeCalls(read, "absentPropertyValue"), 2);
  // A method site keeps the receiver's own methods among its inherited
  // entries, so it has one inline read.
  assert.equal(runtimeCalls(call, "cachedInheritedPropertyValue"), 1);
  assert.equal(runtimeCalls(call, "cachedOwnPropertyValue"), 0);
  assert.equal(runtimeCalls(call, "absentPropertyValue"), 1);
  assert.equal(runtimeCalls(write, "cachedPropertyStore"), 1);
  assert.equal(runtimeCalls(write, "writeCachedObjectValueProperty"), 1);
  // Optional chains read callees as methods too (1 inherited probe for `.a`
  // miss + 1 direct inherited read for `.method`).
  assert.equal(
    runtimeCalls(
      "function call(object) { return object?.a.method(); }",
      "cachedInheritedPropertyValue",
    ),
    2,
  );
});

test("cached stores add properties through transitions and respect prototype changes", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
    function Point(x, y) { this.x = x; this.y = y; }
    function make(i) { return new Point(i, i + 1); }
    const points = [];
    for (let i = 0; i < 4; i++) points.push(make(i));
    print(String(points[3].x + points[3].y));
    print(Object.keys(points[2]).join());
    // A setter on the prototype chain takes the ordinary path.
    let seen = 0;
    Object.defineProperty(Point.prototype, "y", { set(v) { seen = v; }, configurable: true });
    const p = make(10);
    print(String(p.y) + " " + String(seen) + " " + String(Object.keys(p).join()));
    // A read-only inherited property rejects the store.
    delete Point.prototype.y;
    Object.defineProperty(Point.prototype, "x", { value: 0, writable: false, configurable: true });
    const q = make(20);
    print(String(q.x) + " " + Object.keys(q).join());
    // Frozen objects reject writes; non-extensible ones reject additions.
    delete Point.prototype.x;
    const r = make(30);
    Object.freeze(r);
    function set(o) { o.x = 99; o.z = 1; }
    set(r);
    print(String(r.x) + " " + String(r.z));
    const s = make(40);
    set(s); set(s);
    print(String(s.x) + " " + String(s.z) + " " + Object.keys(s).join());
  `),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "7",
    "x,y",
    "undefined 11 x",
    "0 y",
    "30 undefined",
    "99 1 x,y,z",
  ]);
});

test("cached transitions add own properties over inherited writable data", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
    function Color(r) { this.red = r; }
    Color.prototype = { red: 0, mix() { return this.red; } };
    const a = new Color(1), b = new Color(2);
    print(String(a.red + b.red) + " " + Object.keys(b).join());
    Object.defineProperty(Color.prototype, "red", { value: 9, writable: false, configurable: true });
    const c = new Color(3);
    print(String(c.red) + " " + Object.keys(c).join());
    Object.defineProperty(Color.prototype, "red", { get() { return "g"; }, set(v) { this.seen = v; }, configurable: true });
    const d = new Color(4);
    print(String(d.red) + " " + String(d.seen) + " " + Object.keys(d).join());
  `),
    "none",
  );
  assert.deepEqual(realm.printed, ["3 red", "9 ", "g 4 seen"]);
});

test("cached reads of primitive receivers follow their prototypes", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
    function at(s) { return s.charAt(1); }
    function len(s) { return s.length; }
    function fixed(n) { return n.toFixed(1); }
    function flag(b) { return b.toString(); }
    print(at("abc")); print(at("xyz")); print(String(len("abcd")));
    print(fixed(2.5)); print(flag(true));
    const original = String.prototype.charAt;
    String.prototype.charAt = function () { return "patched " + this; };
    print(at("abc"));
    Object.defineProperty(String.prototype, "charAt", { get() { return () => "getter"; }, configurable: true });
    print(at("abc"));
    Object.defineProperty(String.prototype, "charAt", { value: original, writable: true, configurable: true });
    print(at("qrs"));
    Number.prototype.toFixed = function () { return "nf " + typeof this; };
    print(fixed(3));
    print(String(len("")));
  `),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "b",
    "y",
    "4",
    "2.5",
    "true",
    "patched abc",
    "getter",
    "r",
    "nf object",
    "0",
  ]);
});

test("multi-level cached prototype reads follow intermediate changes", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
    const holder = {value: 1};
    const ancestor = Object.create(holder);
    const parent = Object.create(ancestor);
    const receiver = Object.create(parent);
    function read() { return receiver.value; }
    print(String(read()));
    print(String(read()));
    ancestor.value = 2;
    print(String(read()));
    delete ancestor.value;
    print(String(read()));
    Object.defineProperty(parent, "value", { get() { throw 3; } });
    try { read(); } catch (value) { print(String(value)); }
    Object.setPrototypeOf(receiver, {value: 4});
    print(String(read()));
  `),
    "none",
  );
  assert.deepEqual(realm.printed, ["1", "1", "2", "1", "3", "4"]);
});

test("closed numeric loops lower nested recursive functions to direct entries", () => {
  const source = `
    function sum(n) {
      function fib(x) {
        if (x < 2) return x;
        return fib(x - 1) + fib(x - 2);
      }
      let total = 0;
      for (let i = 0; i < n; i++) total += fib(5 + (i & 1));
      return total;
    }
  `;
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok);
  const lowered = lowerScript(parsed.value, source);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let direct = 0;
  rewriteModule(lowered.value, {
    statement(node) {
      if (
        node.kind === "function" &&
        node.name === "fib" &&
        node.returnType?.kind === "named" &&
        node.returnType.name === "number"
      )
        direct++;
      return node;
    },
  });
  assert.equal(direct, 1);
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        `
    print(String(sum(3)));
    let checks = 0;
    print(String(sum({valueOf() { checks++; return 3; }})));
    print(String(checks));
    try {
      sum({ valueOf() { throw "boom"; } });
    } catch (error) { print(error); }
  `,
    ),
    "none",
  );
  assert.deepEqual(realm.printed, ["18", "18", "4", "boom"]);
});

test("guarded word loop keeps the sequential result at every unroll boundary", () => {
  const source = `
    function count(n) {
      let total = 0;
      for (let i = 0; i < n; i++) total += i * 3 + 1;
      return total;
    }
  `;
  assert.ok(
    countExpressions(
      source,
      (node) => node.kind === "binary" && node.operator === ">>>",
    ) > 0,
  );
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        `
    let output = [];
    for (const n of [-Infinity, -3, -0, 0, 0.25, 1, 2, 3, 4, 5, 6, 7, 8, 9, NaN]) output.push(count(n));
    print(output.join(","));
    let calls = 0;
    print(String(count({valueOf() { calls++; return 4; }})));
    print(String(calls));
  `,
    ),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "0,0,0,0,1,1,5,12,22,35,51,70,92,117,0",
    "22",
    "5",
  ]);
});

test("a closed numeric call reads present rest elements and length from argument slots", () => {
  const source = `
    function total(n) {
      function add(...values) { return (values[0] ?? 0) + (values[1] ?? 0) + values.length; }
      let result = 0;
      for (let i = 0; i < n; i++) result += add(19, 21);
      return result;
    }
  `;
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok);
  const lowered = lowerScript(parsed.value, source);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let positional = 0;
  rewriteModule(lowered.value, {
    statement(node) {
      if (
        node.kind === "function" &&
        node.name === "add" &&
        node.parameters.length === 2 &&
        node.parameters.every((parameter) => !parameter.rest)
      )
        positional++;
      return node;
    },
  });
  assert.equal(positional, 1);
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        `
    print(String(total(3)));
    Array.prototype[1] = 39;
    function inherited(n) {
      function add(...values) { return values[0] + values[1]; }
      let result = 0;
      for (let i = 0; i < n; i++) result += add(3);
      return result;
    }
    print(String(inherited(1)));
  `,
    ),
    "none",
  );
  assert.deepEqual(realm.printed, ["126", "42"]);
});

test("closed numeric analysis respects a nested function's arguments binding", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
    function outer(arguments) {
      function nested(x) { return arguments + x; }
      let result = 0;
      for (let i = 0; i < 1; i++) result += nested(0);
      return result;
    }
    print(outer(7));
  `),
    "none",
  );
  assert.deepEqual(realm.printed, ["0[object Arguments]0"]);
});

test("closed loops use typed dense arrays and nonescaping numeric records", () => {
  const source = `
    function kernel(n) {
      const values = [11, 13];
      const object = { offset: 7, add(value) { return this.offset + value; } };
      let total = 0;
      for (let i = 0; i < n; i++) {
        object.offset = i;
        total += object.add(values[i & 1] ?? 0);
      }
      return total;
    }
  `;
  assert.equal(
    countExpressions(
      source,
      (node) =>
        node.kind === "function-expression" && node.receiver?.kind === "object",
    ),
    1,
  );
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        `
    print(String(kernel(3)));
    Array.prototype[2] = 42;
    function inherited(n) {
      const values = [0, 1];
      let total = 0;
      for (let i = 0; i < n; i++) total += values[2];
      return total;
    }
    print(String(inherited(1)));
    function accessors(n) {
      let observed = 0;
      const object = { get value() { return ++observed; } };
      let total = 0;
      for (let i = 0; i < n; i++) total += object.value;
      return total;
    }
    print(String(accessors(3)));
  `,
    ),
    "none",
  );
  assert.deepEqual(realm.printed, ["38", "42", "6"]);
});

test("closed loops specialize numeric closure factories and strict string tests", () => {
  const source = `
    function kernel(n) {
      function makeAdder(offset) { return (value) => value + offset; }
      const add = makeAdder(7);
      let total = 0;
      for (let i = 0; i < n; i++) {
        const text = (i & 1) === 0 ? "even" : "odd";
        if (text === "even") total += add(i);
      }
      return total;
    }
  `;
  assert.ok(
    countExpressions(
      source,
      (node) =>
        node.kind === "arrow" &&
        node.returnType?.kind === "named" &&
        node.returnType.name === "number",
    ) > 0,
  );
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        `
    print(String(kernel(5)));
    let accessed = 0;
    print(String(kernel({valueOf() { accessed++; return 5; }})));
    print(String(accessed));
  `,
    ),
    "none",
  );
  assert.deepEqual(realm.printed, ["27", "27", "6"]);
});

test("closed numeric specialization keeps strict tail calls in the source ABI", () => {
  const source = `
    "use strict";
    function kernel(n) {
      function step(x) {
        if (x === 0) return 0;
        return step(x - 1);
      }
      let total = 0;
      for (let i = 0; i < n; i++) total += step(5000);
      return total;
    }
  `;
  assert.equal(
    countExpressions(
      source,
      (node) =>
        node.kind === "arrow" &&
        node.returnType?.kind === "named" &&
        node.returnType.name === "number",
    ),
    0,
  );
  const realm = createLoweredRealm();
  assert.equal(realm.run(source + "print(String(kernel(1)));"), "none");
  assert.deepEqual(realm.printed, ["0"]);
});

test("integer reductions guard the accumulator's range and retain exact doubles outside it", () => {
  const source = `
    function sum(n) {
      const next = () => 500000000;
      let result = 0;
      for (let i = 0; i < n; i++) result += next();
      return result;
    }
  `;
  assert.ok(
    countExpressions(
      source,
      (node) =>
        node.kind === "binary" &&
        node.operator === "|" &&
        node.right.kind === "number" &&
        node.right.value === 0,
    ) > 0,
  );
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(
      source +
        `
    print(String(sum(0)));
    print(String(sum(3.5)));
    print(String(sum(4)));
    print(String(sum(5)));
    function signedZero(n) { let result = -0; for (let i = 0; i < n; i++) result += 1; return result; }
    print(String(1 / signedZero(0)));
  `,
    ),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "0",
    "2000000000",
    "2000000000",
    "2500000000",
    "-Infinity",
  ]);
});

test("sloppy receivers keep objects and convert nullish and primitive values", () => {
  const realm = createLoweredRealm();
  assert.equal(
    realm.run(`
      function who() { return this; }
      function kind() { return typeof this; }
      const o = { who };
      print(String(o.who() === o) + " " + String(who.call(null) === globalThis) + " " + String(who.call(undefined) === globalThis));
      print(kind.call(1) + " " + kind.call("s") + " " + kind.call(true) + " " + kind.call(Symbol()) + " " + kind.call(1n) + " " + kind.call(o));
      print(String(who.call(5) instanceof Number) + " " + String(who.call(5) !== who.call(5)));
    `),
    "none",
  );
  assert.deepEqual(realm.printed, [
    "true true true",
    "object object object object object object",
    "true true",
  ]);
});

test("non-literal loose equality emits runtime nullish fast paths and respects htmlDDAObjects", () => {
  function inspect(
    source: string,
    htmlDDAObjects: boolean,
    nativeScriptCalls = false,
  ) {
    const parsed = parseScript(createSourceTextView(source));
    assert.ok(parsed.ok);
    const result = lowerScript(parsed.value, source, {
      htmlDDAObjects,
      nativeScriptCalls,
    });
    assert.ok(result.ok, JSON.stringify(result));
    const imported = new Set(
      result.value.imports.flatMap((declaration) =>
        declaration.bindings.map((binding) => binding.imported),
      ),
    );
    let checks = 0,
      exclusions = 0,
      inlinedSites = 0;
    const doneVars = new Set<string>();
    rewriteModule(result.value, {
      expression: (mapped) => {
        if (mapped.kind === "call" && mapped.callee.kind === "identifier") {
          if (mapped.callee.name === "scriptIsHTMLDDA") checks++;
          if (mapped.callee.name === "excludeHTMLDDAObjects") exclusions++;
        }
        if (
          mapped.kind === "identifier" &&
          (mapped.name.startsWith("$inlDone") ||
            mapped.name.startsWith("$inlNewDone"))
        ) {
          doneVars.add(mapped.name);
        }
        return mapped;
      },
    });
    inlinedSites = doneVars.size;
    return { imported, checks, exclusions, inlinedSites };
  }

  const nonLiteral = "function f(x, y) { return (x == y) || (x != y); }";
  const hosted = inspect(nonLiteral, true);
  assert.equal(hosted.checks, 4);
  assert.equal(hosted.exclusions, 0);
  assert.ok(!hosted.imported.has("excludeHTMLDDAObjects"));
  const plain = inspect(nonLiteral, false);
  assert.equal(plain.checks, 0);
  assert.equal(plain.exclusions, 1);
  assert.ok(plain.imported.has("excludeHTMLDDAObjects"));
  assert.ok(!plain.imported.has("scriptIsHTMLDDA"));

  // Inlined method with only a non-literal `!=` (and no caller `==`) must
  // inline and still emit `excludeHTMLDDAObjects` when htmlDDAObjects is false.
  const inlinedNonLiteral = `
    function Box(v) { this.v = v; }
    Box.prototype = {
      diff(other) { return this.v != other; },
    };
    function run(b, x) { return b.diff(x); }
  `;
  const inlinedPlain = inspect(inlinedNonLiteral, false, true);
  assert.ok(inlinedPlain.inlinedSites >= 1);
  assert.equal(inlinedPlain.checks, 0);
  assert.equal(inlinedPlain.exclusions, 1);
  assert.ok(inlinedPlain.imported.has("excludeHTMLDDAObjects"));
  assert.ok(!inlinedPlain.imported.has("scriptIsHTMLDDA"));

  const inlinedHosted = inspect(inlinedNonLiteral, true, true);
  assert.ok(inlinedHosted.inlinedSites >= 1);
  assert.equal(inlinedHosted.exclusions, 0);
  assert.ok(!inlinedHosted.imported.has("excludeHTMLDDAObjects"));
});

test("non-literal loose equality preserves nullish semantics, order, and inline-method bailouts", () => {
  const script = `
    function eq(a, b) { return a == b; }
    function neq(a, b) { return a != b; }
    const o1 = { valueOf() { throw "must not coerce o1"; } };
    const o2 = { valueOf() { throw "must not coerce o2"; } };
    const pairs = [
      [null, null],
      [null, undefined],
      [undefined, null],
      [undefined, undefined],
      [null, o1],
      [o1, null],
      [undefined, o1],
      [o1, undefined],
      [o1, o1],
      [o1, o2],
      [null, 0],
      [0, null],
      [null, ""],
      ["", undefined],
      [null, false],
      [false, undefined],
      [NaN, NaN],
      [-0, 0],
      ["5", 5],
      [5, "5"],
      [true, 1],
    ];
    print(pairs.map((p) => (eq(p[0], p[1]) ? "1" : "0") + (neq(p[0], p[1]) ? "1" : "0")).join(","));

    const order = [];
    function tag(name, val) { order.push(name); return val; }
    print(String(tag("L1", null) == tag("R1", o1)) + " " + String(tag("L2", o1) != tag("R2", undefined)));
    try {
      tag("L3", (() => { throw "Lerr"; })()) == tag("R3", null);
    } catch (e) { order.push(e); }
    try {
      tag("L4", null) == tag("R4", (() => { throw "Rerr"; })());
    } catch (e) { order.push(e); }
    print(order.join(","));

    function Cmp(v) { this.v = v; }
    Cmp.prototype = {
      same(x) { return this.v == x; },
      diff(x) { return this.v != x; },
    };
    const cNull = new Cmp(null);
    const cObj = new Cmp(o1);
    const cNum = new Cmp(5);
    const results = [];
    for (let i = 0; i < 4; i++) {
      results.push(
        cNull.same(undefined),
        cNull.diff(o1),
        cObj.same(null),
        cObj.diff(undefined),
        cObj.same(o1),
        cObj.diff(o2),
        cNum.same(5),
        cNum.same("5"),
        cNum.diff(null),
      );
    }
    print(results.slice(0, 9).map((b) => (b ? "1" : "0")).join(""));
  `;
  const expected = [
    "10,10,10,10,01,01,01,01,10,01,01,01,01,01,01,01,01,10,10,10,10",
    "false true",
    "L1,R1,L2,R2,Lerr,L4,Rerr",
    "110111111",
  ];
  for (const htmlDDAObjects of [true, false]) {
    const realm = createLoweredRealm((parsed, text) =>
      lowerScript(parsed, text, { htmlDDAObjects }),
    );
    assert.equal(realm.run(script), "none");
    assert.deepEqual(realm.printed, expected);
  }
});

test("scalar-replaced object chains stay inlined past the general inline node budget", () => {
  const source = `
    function Vec(x, y, z) { this.x = x; this.y = y; this.z = z; }
    Vec.prototype = {
      add(a, b) { return new Vec(a.x + b.x, a.y + b.y, a.z + b.z); },
      sub(a, b) { return new Vec(a.x - b.x, a.y - b.y, a.z - b.z); },
      scale(s) { return new Vec(this.x * s, this.y * s, this.z * s); },
      dot(o) { return this.x * o.x + this.y * o.y + this.z * o.z; },
    };
    function chain(n) {
      const a = new Vec(n, n + 1, n + 2);
      const b = new Vec(1, 2, 3);
      let acc = 0;
      for (let i = 0; i < 4; i++) {
        const p = new Vec(i, i + 1, i + 2);
        const s1 = Vec.prototype.sub(p, b);
        const s2 = Vec.prototype.add(s1, a);
        const s3 = s2.scale(0.5);
        const s4 = Vec.prototype.sub(s3, s1);
        const s5 = Vec.prototype.add(s4, b);
        const s6 = s5.scale(1.5);
        const s7 = Vec.prototype.sub(s6, s2);
        const s8 = Vec.prototype.add(s7, s3);
        const s9 = s8.scale(0.25);
        const s10 = Vec.prototype.add(s9, s4);
        const s11 = Vec.prototype.sub(s10, s5);
        const s12 = Vec.prototype.add(s11, s6);
        acc += s12.dot(b);
      }
      return acc;
    }
  `;
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok);
  const lowered = lowerScript(parsed.value, source, {
    htmlDDAObjects: false,
    nativeScriptCalls: true,
  });
  assert.ok(lowered.ok, JSON.stringify(lowered));
  const inlinedDone = new Set<string>();
  rewriteModule(lowered.value, {
    expression: (mapped) => {
      if (
        mapped.kind === "identifier" &&
        (mapped.name.startsWith("$inlDone") ||
          mapped.name.startsWith("$inlNewDone"))
      ) {
        inlinedDone.add(mapped.name);
      }
      return mapped;
    },
  });
  // Without the dedicated scalar inline budget (10800/12000), the general
  // 3600/4400 ceiling stops inlining midway through the chain (< 12 sites).
  assert.ok(
    inlinedDone.size >= 15,
    "expected scalar chain to inline >= 15 sites, got " + inlinedDone.size,
  );
  const realm = createLoweredRealm((s, t) =>
    lowerScript(s, t, { htmlDDAObjects: false }),
  );
  assert.equal(realm.run(source + "print(chain(4).toFixed(6));"), "none");
  const expected = (() => {
    class Vec {
      x: number;
      y: number;
      z: number;
      constructor(x: number, y: number, z: number) {
        this.x = x;
        this.y = y;
        this.z = z;
      }
      add(a: Vec, b: Vec) {
        return new Vec(a.x + b.x, a.y + b.y, a.z + b.z);
      }
      sub(a: Vec, b: Vec) {
        return new Vec(a.x - b.x, a.y - b.y, a.z - b.z);
      }
      scale(s: number) {
        return new Vec(this.x * s, this.y * s, this.z * s);
      }
      dot(o: Vec) {
        return this.x * o.x + this.y * o.y + this.z * o.z;
      }
    }
    const a = new Vec(4, 5, 6);
    const b = new Vec(1, 2, 3);
    let acc = 0;
    for (let i = 0; i < 4; i++) {
      const p = new Vec(i, i + 1, i + 2);
      const s1 = Vec.prototype.sub(p, b);
      const s2 = Vec.prototype.add(s1, a);
      const s3 = s2.scale(0.5);
      const s4 = Vec.prototype.sub(s3, s1);
      const s5 = Vec.prototype.add(s4, b);
      const s6 = s5.scale(1.5);
      const s7 = Vec.prototype.sub(s6, s2);
      const s8 = Vec.prototype.add(s7, s3);
      const s9 = s8.scale(0.25);
      const s10 = Vec.prototype.add(s9, s4);
      const s11 = Vec.prototype.sub(s10, s5);
      const s12 = Vec.prototype.add(s11, s6);
      acc += s12.dot(b);
    }
    return acc.toFixed(6);
  })();
  assert.deepEqual(realm.printed, [expected]);
});
