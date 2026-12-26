import assert from "node:assert/strict";
import test from "node:test";
import { createSourceTextView } from "@tint/source/text";
import { bindJavaScriptModule } from "@tint/typescript/binding";
import { parseModule, visitModule } from "@tint/typescript/syntax";
import { lowerSourceTextModule } from "../src/lowering/index.ts";
import { inlineLocalClosures } from "../src/lowering/local-closures.ts";
import { createLoweredRealm } from "./lowered-node-host.ts";

/** How many rounds of inlining change `body`. */
function rounds(body: string): number {
  const parsed = parseModule(createSourceTextView(body));
  assert.ok(parsed.ok);
  let module = parsed.value;
  for (let round = 0; ; round++) {
    const bound = bindJavaScriptModule(module);
    assert.ok(bound.ok, JSON.stringify(bound));
    const next = inlineLocalClosures(module, bound.value, "$lc" + round + "_");
    if (next === undefined) return round;
    module = next;
  }
}

/** Checks `body` against Node, and whether its local function was inlined. */
function check(body: string, inlined: boolean): void {
  const realm = createLoweredRealm();
  assert.equal(realm.runModule(body), "none");
  const expected: string[] = [];
  new Function("print", "'use strict';" + body)((value: unknown) =>
    expected.push(String(value)),
  );
  assert.deepEqual(realm.printed, expected, body);
  assert.equal(rounds(body) > 0, inlined, body);
}
/** Wraps statements in a function with a parameter, and runs it. */
const inside = (statements: string): string =>
  `function run(n) { ${statements} } print(run(5));`;

test("a local function that is only called disappears", () => {
  check(
    inside(
      `let c = 0; const inc = (d) => { c = (c + d) | 0; };
       for (let i = 0; i < n; i++) inc(i); return c;`,
    ),
    true,
  );
  check(inside(`const sq = (x) => x * x; return sq(n) + sq(n + 1);`), true);
  check(inside(`const f = function (x) { return x + 1; }; return f(n);`), true);
  check(
    inside(
      `const f = (x) => { const y = x * 2, z = y + 1; return y * z; };
       return f(n) + "," + f(3);`,
    ),
    true,
  );
});

test("functions exposed by inlining others follow", () => {
  const body = inside(
    `let s = 0; const add = (x) => { s += x; };
     const twice = (y) => { add(y); add(y + 1); }; twice(n); return s;`,
  );
  check(body, true);
  assert.equal(rounds(body), 2);
});

test("arguments keep their order and missing ones are undefined", () => {
  check(
    inside(
      `const log = []; const at = (v) => (log.push(v), v);
       const f = (a, b, c) => a + ":" + b + ":" + c;
       const r = f(n, n = 7); return r + log.length;`,
    ),
    true,
  );
  check(
    inside(
      `const f = (a, b) => { b = b === undefined ? 9 : b; return a + b; };
       return [f(1, 2), f(1), f(2)].join();`,
    ),
    true,
  );
});

test("shadowed names keep their meaning", () => {
  check(
    inside(
      `let c = 1; const inc = (d) => { c += d; };
       { let c = 100; inc(c); } return c;`,
    ),
    false,
  );
  check(
    inside(`let d = 3; const f = (d) => d * 2; return f(d + 1) + d;`),
    true,
  );
});

test("this and arguments of the enclosing function survive", () => {
  check(
    `class A { constructor() { this.v = 4; }
      m() { const get = (k) => this.v + k; return get(1) + get(2); } }
     print(new A().m());`,
    true,
  );
  check(
    inside(`const f = function (x) { return typeof this + x; }; return f(n);`),
    false,
  );
});

test("functions with other uses stay", () => {
  for (const statements of [
    // Passed on, compared, renamed, or called through a member.
    `const f = (x) => x + 1; return [1, 2].map(f).join() + f(n);`,
    `const f = (x) => x + 1; return f(n) + typeof f;`,
    `const f = (x) => x + 1; return f.call(null, n);`,
    // Called from another function or by itself.
    `const f = (x) => x + 1; return [n].map((y) => f(y)).join();`,
    `const f = (x) => (x < 1 ? 0 : x + f(x - 1)); return f(n);`,
    // An argument that calls it would overwrite its parameters.
    `const f = (x, y) => x - y; return f(n, f(1, 2));`,
    // Extra and spread arguments, and unusual parameters.
    `const f = (x) => x; return f(n, 1);`,
    `const f = (x) => x; return f(...[n]);`,
    `const f = (x = 2) => x; return f() + n;`,
    `const f = (...x) => x.length; return f(n);`,
    `const f = ({ x }) => x; return f({ x: n });`,
    // Control flow in the body.
    `const f = (x) => { if (x > 2) return 1; return 2; }; return f(n);`,
    // A body whose object must be new at each of several sites.
    `const f = (x) => ({ x }); return f(n) === f(n);`,
  ])
    check(inside(statements), false);
});

test("calls before the declaration and constant writes still throw", () => {
  for (const statements of [
    `const f = (x) => x; f(n);`,
    `g(n); const g = (x) => x;`,
    `switch (n) { case 0: const h = (x) => x; case 5: h(n); }`,
    `const f = (x) => { const y = x; y = 2; return y; }; f(n);`,
    `const f = (x) => { const y = z + x, z = 1; return y; }; f(n);`,
    `const f = (x) => later + x; f(n); let later = 1;`,
  ])
    check(
      inside(
        `try { ${statements} return "none"; }
         catch (error) { return error.name; }`,
      ),
      statements.startsWith("const f = (x) => x;"),
    );
});

test("an argument function keeps its name", () => {
  check(inside(`const f = (g) => g.name + n; return "<" + f(() => 1);`), false);
});

test("each iteration starts with fresh variables", () => {
  check(
    inside(
      `const out = [];
       for (let i = 0; i < 3; i++) {
         const f = (a, b) => { out.push(b); b = a; return b; };
         f(i);
       }
       return out.join("|") + out.length;`,
    ),
    true,
  );
});

test("a generator or async function can hold the call", () => {
  check(
    `function* g() { const f = (a, b) => a + b; yield f(1, yield 5); }
     const it = g(); print(it.next().value); print(it.next(4).value);`,
    true,
  );
});

test("source that reads stacks keeps its calls", () => {
  const functions = (property: string): number => {
    const body = inside(
        `const f = () => new Error("m").${property}; return typeof f();`,
      ),
      parsed = parseModule(createSourceTextView(body));
    assert.ok(parsed.ok);
    const result = lowerSourceTextModule(
      parsed.value,
      body,
      undefined,
      false,
      false,
      undefined,
      true,
    );
    assert.ok(result.ok);
    let count = 0;
    visitModule(result.value, {
      expression: (node) => {
        if (node.kind === "arrow" && node.scriptEntry === true) count++;
      },
    });
    return count;
  };
  assert.equal(functions("message"), functions("stack") - 1);
});
