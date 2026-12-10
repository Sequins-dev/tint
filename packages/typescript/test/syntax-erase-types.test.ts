import { test } from "node:test";
import assert from "node:assert/strict";
import { createSourceTextView } from "@tint/source/text";
import {
  eraseTypeSyntax,
  parseModule,
  typeOnlyDeclarations,
  type Module,
} from "@tint/typescript/syntax";
import { bindJavaScriptModule } from "../src/binding/index.ts";

function parse(text: string): Module {
  const parsed = parseModule(createSourceTextView(text));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.value;
}
function freeGlobalsAfterErasure(text: string): string[] {
  const erased = eraseTypeSyntax(parse(text));
  const bound = bindJavaScriptModule(erased);
  assert.ok(bound.ok, JSON.stringify(bound));
  const names = new Set<string>();
  for (const ref of bound.value.references) {
    if (ref.binding === undefined && ref.global !== undefined)
      names.add(ref.global);
  }
  return [...names].sort();
}
function kinds(module: Module): string[] {
  return module.statements.map((statement) => statement.kind);
}

test("type declarations and satisfies erase to their runtime meaning", () => {
  const erased = eraseTypeSyntax(
    parse(
      "interface P { x: number }\ntype Q = P;\nexport const a = { x: 1 } satisfies P;",
    ),
  );
  assert.deepEqual(kinds(erased), ["empty", "empty", "variable"]);
  const statement = erased.statements[2];
  assert.ok(statement?.kind === "variable");
  const declaration = statement.declarations[0];
  assert.ok(
    declaration?.kind !== "object-binding" &&
      declaration?.kind !== "array-binding",
  );
  assert.equal(declaration?.initializer?.kind, "object");
});

test("imports follow verbatim module syntax and keep unused value imports", () => {
  const erased = eraseTypeSyntax(
    parse(
      [
        'import type { T } from "./t";',
        'import type * as TNs from "./tns";',
        'import type TD from "./td";',
        'import { type InlineT } from "./inline-t";',
        'import { type U, v } from "./u";',
        'import { unused } from "./unused";',
        'import * as ns from "./ns";',
        'import def, { type DT, kept } from "./def";',
        'import "./effects";',
        "let x: U = v;",
      ].join("\n"),
    ),
  );
  const imports = erased.imports.map((declaration) => [
    declaration.specifier,
    declaration.bindings.map((binding) => binding.local),
  ]);
  assert.deepEqual(imports, [
    ["./inline-t", []],
    ["./u", ["v"]],
    ["./unused", ["unused"]],
    ["./ns", ["ns"]],
    ["./def", ["def", "kept"]],
    ["./effects", []],
  ]);
});

test("cross-module type exports are dropped from bindings while keeping module requests", () => {
  const erased = eraseTypeSyntax(
    parse(
      [
        'import { Shape, area } from "./shapes";',
        'import { OnlyType } from "./only-type";',
        "export { Shape, area };",
        "export { OnlyType };",
        'export { Kind } from "./shapes";',
        'export { type InlineReExport } from "./inline-reexport";',
        'export type { DroppedReExport } from "./dropped-reexport";',
        "const s: Shape = area;",
      ].join("\n"),
    ),
    {
      typeExport: (specifier, name) =>
        (specifier === "./shapes" && (name === "Shape" || name === "Kind")) ||
        (specifier === "./only-type" && name === "OnlyType"),
    },
  );
  const exported = erased.statements
    .filter((statement) => statement.kind === "export")
    .map((statement) =>
      statement.kind === "export"
        ? [
            statement.declaration.source?.specifier ?? null,
            (statement.declaration.bindings ?? []).map(
              (binding) => binding.exported,
            ),
          ]
        : [],
    );
  assert.deepEqual(exported, [
    [null, ["area"]],
    ["./shapes", []],
    ["./inline-reexport", []],
  ]);
  assert.deepEqual(
    erased.imports.map((declaration) => [
      declaration.specifier,
      declaration.bindings.map((binding) => binding.local),
    ]),
    [
      ["./shapes", ["area"]],
      ["./only-type", []],
      ["./shapes", []],
      ["./inline-reexport", []],
    ],
  );
});

test("type-only declarations exclude names that also declare values", () => {
  const names = typeOnlyDeclarations(
    parse(
      'import type { D } from "./d";\ninterface A {}\ntype B = number;\ninterface C {}\nconst C = 1;\ninterface D {}',
    ),
  );
  assert.deepEqual([...names].sort(), ["A", "B", "D"]);
});

test("merged namespaces rewrite cross-block unqualified references for every exported member kind", () => {
  const cases: readonly [string, string][] = [
    [
      "const/let/var read, write, update, typeof, destructuring, lazy",
      `
      namespace N {
        export const c = 1;
        export let v = 2;
        export var w = 3;
        export const { dx, dy } = { dx: 4, dy: 5 };
      }
      namespace N {
        export const eager = c + v + w + dx + dy;
        export function mutate(): number {
          v = 10;
          w += 2;
          v++;
          [v, w] = [w, v];
          ({ v } = { v: 20 });
          const snap = { v, w };
          return snap.v + snap.w + (typeof c === "number" ? c : 0);
        }
      }
      `,
    ],
    [
      "exported function",
      `
      namespace N { export function f(x: number): number { return x + 1; } }
      namespace N { export const r = f(2); }
      `,
    ],
    [
      "exported class",
      `
      namespace N { export class K { readonly v: number; constructor(v: number) { this.v = v; } } }
      namespace N { export const k = new K(7); }
      `,
    ],
    [
      "exported enum and merged exported enum",
      `
      enum E { Outer = 99 }
      namespace N { export enum E { A = 1 } }
      namespace N { export const a = E.A; }
      namespace N { export enum E { B = 2 } export const sum = E.A + E.B; }
      `,
    ],
    [
      "exported nested namespace and import-equals",
      `
      namespace N { export namespace I { export const z = 5; } }
      namespace N {
        export import Alias = I.z;
        export const direct = I.z;
      }
      namespace N { export const viaAlias = Alias; }
      `,
    ],
    [
      "forward reference to later merged block",
      `
      namespace N { export function early(): number { return later; } }
      namespace N { export const later = 42; }
      `,
    ],
    [
      "dotted and explicit nested namespace A.B.C merges",
      `
      namespace A { export const top = 10; }
      namespace A.B.C { export const x = 1; export function fn(): number { return x; } }
      namespace A.B {
        export namespace C {
          export const y = x + fn() + top;
        }
      }
      namespace A {
        export namespace B.C {
          export const z = y;
        }
      }
      `,
    ],
  ];
  for (const [label, source] of cases) {
    assert.deepEqual(
      freeGlobalsAfterErasure(source),
      [],
      `unexpected free globals for: ${label}`,
    );
  }
});

test("merged namespaces preserve local shadowing and keep non-exported members private", () => {
  const shadowed = `
    namespace N {
      export const v = 1;
      export function f(): number { return 2; }
    }
    namespace N {
      const v = 10;
      function f(): number { return 20; }
      export const out = v + f();
      export function inner(v: number): number { return v; }
    }
    namespace A { export const x = 1; }
    namespace A.B {
      export const x = 2;
      export const y = x;
    }
  `;
  assert.deepEqual(freeGlobalsAfterErasure(shadowed), []);

  // Non-exported members must remain private to their own block, leaving
  // unqualified references in another merged block as free identifiers.
  assert.deepEqual(
    freeGlobalsAfterErasure(`
      namespace N {
        const privVar = 1;
        function privFn(): number { return 2; }
        class PrivClass {}
        enum PrivEnum { A = 1 }
        namespace PrivNs { export const z = 3; }
      }
      namespace N {
        export function probe(): string[] {
          return [
            typeof privVar,
            typeof privFn,
            typeof PrivClass,
            typeof PrivEnum,
            typeof PrivNs,
          ];
        }
      }
    `),
    ["PrivClass", "PrivEnum", "PrivNs", "privFn", "privVar"],
  );
});
