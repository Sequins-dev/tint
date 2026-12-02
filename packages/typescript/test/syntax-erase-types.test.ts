import { test } from "node:test";
import assert from "node:assert/strict";
import { createSourceTextView } from "@tint/source/text";
import {
  eraseTypeSyntax,
  parseModule,
  typeOnlyDeclarations,
  type Module,
} from "@tint/typescript/syntax";

function parse(text: string): Module {
  const parsed = parseModule(createSourceTextView(text));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.value;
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
