import { test } from "node:test";
import assert from "node:assert/strict";
import { createSourceText } from "@tint/source/text";
import { parseModule, type Statement } from "@tint/typescript/syntax";
import type { SourceModule } from "@tint/typescript/modules/model";
import { linkModules } from "@tint/ts-native/modules";
import {
  pruneUnusedModules,
  reachableModules,
} from "../src/native/module-pruning.ts";

function source(
  id: string,
  text: string,
  dependencies: Record<string, string> = {},
): SourceModule {
  const bytes = new TextEncoder().encode(text),
    decoded = createSourceText(bytes, bytes.length);
  assert.ok(decoded.ok);
  const parsed = parseModule(decoded.value);
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return {
    id,
    module: parsed.value,
    dependencies: new Map(Object.entries(dependencies)),
  };
}

/** Modules the linker reaches from the entry (through every import). */
function reachable(modules: readonly SourceModule[], entry: string): string[] {
  const byId = new Map(modules.map((module) => [module.id, module]));
  const seen = [entry];
  for (let i = 0; i < seen.length; i++) {
    const module = byId.get(seen[i] ?? "");
    if (module === undefined) continue;
    for (const declaration of module.module.imports) {
      const target = module.dependencies.get(declaration.specifier);
      if (target !== undefined && !seen.includes(target)) seen.push(target);
    }
  }
  return seen.sort();
}

function statementsOf(
  modules: readonly SourceModule[],
  id: string,
): readonly Statement[] {
  const module = modules.find((item) => item.id === id);
  assert.ok(module !== undefined, id);
  return module.module.statements;
}

const barrel = {
  "./used.ts": "used",
  "./pure.ts": "pure",
  "./effect.ts": "effect",
  "./types.ts": "types",
};
function program(entryText: string, extra: SourceModule[] = []) {
  return [
    source("entry", entryText, { barrel: "barrel" }),
    source(
      "barrel",
      'export { used } from "./used.ts";\n' +
        'export { pure } from "./pure.ts";\n' +
        'export { effect } from "./effect.ts";\n' +
        'export { type Shape, helper } from "./types.ts";',
      barrel,
    ),
    source("used", "export function used(): number { return 1; }"),
    source(
      "pure",
      'const table = [1, 2, 3], scale = 1 << 4;\nexport const label = "p" + scale;\nexport function pure(): number { return table.length; }',
    ),
    source(
      "effect",
      'export const log: string[] = [];\nlog.push("effect");\nexport function effect(): number { return log.length; }',
    ),
    source(
      "types",
      "export interface Shape { readonly size: number }\nexport function helper(shape: Shape): number { return shape.size; }",
    ),
    ...extra,
  ];
}

test("unused pure re-exports are not instantiated; used ones are kept", () => {
  const modules = program(
    'import { used } from "barrel";\nexport function run(): number { return used(); }',
  );
  const pruned = pruneUnusedModules(modules, "entry");
  assert.deepEqual(reachable(pruned, "entry"), [
    "barrel",
    "effect",
    "entry",
    "types",
    "used",
  ]);
});

test("a skipped re-export still evaluates observable modules it would reach", () => {
  // `wrapper` has a pure body but imports `effect`, whose body pushes to a
  // log: skipping `wrapper` must still evaluate `effect`, in place.
  const pruned = pruneUnusedModules(
    [
      ...program(
        'import { used } from "barrel";\nexport function run(): number { return used(); }',
      ).filter((module) => module.id !== "barrel"),
      source(
        "barrel",
        'export { used } from "./used.ts";\n' +
          'export { wrapped } from "./wrapper.ts";\n' +
          'export { pure } from "./pure.ts";\n' +
          'export { effect } from "./effect.ts";',
        { ...barrel, "./wrapper.ts": "wrapper" },
      ),
      source(
        "wrapper",
        'import { effect } from "./effect.ts";\nexport function wrapped(): number { return effect(); }',
        { "./effect.ts": "effect" },
      ),
    ],
    "entry",
  );
  const statements = statementsOf(pruned, "barrel");
  assert.deepEqual(
    statements.map((statement) =>
      statement.kind === "import"
        ? "import " + JSON.stringify(statement.declaration.bindings)
        : statement.kind === "export"
          ? (statement.declaration.typeOnly ? "export type " : "export ") +
            (statement.declaration.bindings ?? [])
              .map((binding) => binding.exported)
              .join(",")
          : statement.kind,
    ),
    // `wrapped` becomes a side-effect import of `effect`; `pure` goes;
    // `effect` itself is observable, so its re-export stays.
    ["export used", "import []", "export effect"],
  );
  const barrelModule = pruned.find((module) => module.id === "barrel");
  const effectImport = statements[1];
  assert.ok(effectImport?.kind === "import");
  assert.equal(
    barrelModule?.dependencies.get(effectImport.declaration.specifier),
    "effect",
  );
  assert.ok(!reachable(pruned, "entry").includes("wrapper"));
  // The linker evaluates in `imports` order, which must follow statements.
  assert.deepEqual(
    barrelModule?.module.imports.map((declaration) =>
      barrelModule.dependencies.get(declaration.specifier),
    ),
    ["used", "effect", "effect"],
  );
});

test("type-only uses keep type names resolvable without evaluation", () => {
  const pruned = pruneUnusedModules(
    program(
      'import type { Shape } from "barrel";\nexport function run(shape: Shape): number { return shape.size; }',
    ),
    "entry",
  );
  const exports = statementsOf(pruned, "barrel").filter(
    (statement) => statement.kind === "export",
  );
  const shape = exports.find(
    (statement) =>
      statement.kind === "export" &&
      statement.declaration.bindings?.some(
        (binding) => binding.exported === "Shape",
      ),
  );
  assert.ok(shape?.kind === "export");
  assert.equal(shape.declaration.typeOnly, true);
  assert.equal(shape.declaration.source?.typeOnly, true);
});

test("value uses through a re-export keep the original statement", () => {
  const modules = program(
    'import { helper, pure, used } from "barrel";\nexport function run(): number { return used() + pure() + helper({ size: 1 }); }',
  );
  const pruned = pruneUnusedModules(modules, "entry");
  assert.deepEqual(
    statementsOf(pruned, "barrel"),
    statementsOf(modules, "barrel"),
  );
});

test("star re-exports forward used names and type names", () => {
  const modules = [
    source(
      "entry",
      'import { used, type Shape } from "barrel";\nexport function run(): number { return used(); }',
      { barrel: "barrel" },
    ),
    source(
      "barrel",
      'export * from "./used.ts";\nexport * from "./types.ts";\nexport * from "./pure.ts";',
      { "./used.ts": "used", "./types.ts": "types", "./pure.ts": "pure" },
    ),
    source("used", "export function used(): number { return 1; }"),
    source(
      "types",
      "export interface Shape { readonly size: number }\nexport function helper(shape: Shape): number { return shape.size; }",
    ),
    source("pure", "export function pure(): number { return 2; }"),
  ];
  const pruned = pruneUnusedModules(modules, "entry");
  assert.deepEqual(reachable(pruned, "entry"), [
    "barrel",
    "entry",
    "types",
    "used",
  ]);
  const types = statementsOf(pruned, "barrel").find(
    (statement) =>
      statement.kind === "export" && statement.declaration.typeOnly,
  );
  assert.ok(types?.kind === "export");
  assert.deepEqual(
    types.declaration.bindings?.map((binding) => binding.exported),
    ["Shape"],
  );
});

test("modules declaring classes stay evaluated", () => {
  const modules = [
    source(
      "entry",
      'import { used } from "barrel";\nexport function run(): number { return used(); }',
      { barrel: "barrel" },
    ),
    source(
      "barrel",
      'export { used } from "./used.ts";\nexport { Box } from "./box.ts";',
      { "./used.ts": "used", "./box.ts": "box" },
    ),
    source("used", "export function used(): number { return 1; }"),
    source("box", "export class Box { value = 1; }"),
  ];
  const pruned = pruneUnusedModules(modules, "entry");
  assert.ok(reachable(pruned, "entry").includes("box"));
});

test("observable initializers keep a module evaluated", () => {
  // Calls, member reads of non-constant objects, constructors other than
  // empty collections and typed arrays, and reads of imported bindings in
  // the importer's own cycle are observable.
  const cases = [
    "export const a = compute();\nfunction compute(): number { return 1; }",
    "export const a = Math.PI;",
    "export const a = new Date();",
    'export const a = "x".split("");',
    "export const a = [...[1]];",
    "export const a = { ...{ b: 1 } };",
    "for (;;) break;",
  ];
  for (const text of cases) {
    const modules = [
      source(
        "entry",
        'import { used } from "barrel";\nexport function run(): number { return used(); }',
        { barrel: "barrel" },
      ),
      source(
        "barrel",
        'export { used } from "./used.ts";\nexport { a } from "./candidate.ts";',
        { "./used.ts": "used", "./candidate.ts": "candidate" },
      ),
      source("used", "export function used(): number { return 1; }"),
      source("candidate", text),
    ];
    const pruned = pruneUnusedModules(modules, "entry");
    assert.ok(reachable(pruned, "entry").includes("candidate"), text);
  }
});

test("effect-free initializers allow skipping", () => {
  const cases = [
    "export const a = 1, b = -a * 2, c = `t`, d = null, e = undefined;",
    "export const a = new Map<string, number>(), b = new Uint8Array([1, 2]);",
    "export const a = { f(): number { return 1; }, g: () => 2, h: [1, , 3] };",
    "export class A { static b = 1; }",
    'export const a = 1 > 0 ? "y" : "n";',
  ];
  for (const text of cases) {
    const modules = [
      source(
        "entry",
        'import { used } from "barrel";\nexport function run(): number { return used(); }',
        { barrel: "barrel" },
      ),
      source(
        "barrel",
        'export { used } from "./used.ts";\nexport { a } from "./candidate.ts";',
        { "./used.ts": "used", "./candidate.ts": "candidate" },
      ),
      source("used", "export function used(): number { return 1; }"),
      source("candidate", text),
    ];
    const pruned = pruneUnusedModules(modules, "entry");
    // Classes are linked only when evaluated, so a class module stays.
    assert.equal(
      reachable(pruned, "entry").includes("candidate"),
      text.includes("class"),
      text,
    );
  }
});

test("imported primitive constants are effect-free outside import cycles", () => {
  const constants = source(
    "constants",
    "export const one = 1, two = one << 1;",
  );
  const make = (cyclic: boolean) => [
    source(
      "entry",
      'import { used } from "barrel";\nexport function run(): number { return used(); }',
      { barrel: "barrel" },
    ),
    source(
      "barrel",
      'export { used } from "./used.ts";\nexport { mask } from "./mask.ts";',
      { "./used.ts": "used", "./mask.ts": "mask" },
    ),
    source("used", "export function used(): number { return 1; }"),
    source(
      "mask",
      'import { one, two } from "./constants.ts";\nexport const mask = one | two;',
      { "./constants.ts": "constants" },
    ),
    cyclic
      ? source(
          "constants",
          'import { mask } from "./mask.ts";\nexport const one = 1, two = one << 1;\nexport function m(): number { return mask; }',
          { "./mask.ts": "mask" },
        )
      : constants,
  ];
  assert.ok(
    !reachable(pruneUnusedModules(make(false), "entry"), "entry").includes(
      "mask",
    ),
  );
  // In a cycle the importer may run first and read a binding in its TDZ.
  assert.ok(
    reachable(pruneUnusedModules(make(true), "entry"), "entry").includes(
      "mask",
    ),
  );
});

test("roots with retained exports use only those exports", () => {
  const modules = [
    source("entry", 'import "runtime";\nimport "app";', {
      runtime: "barrel",
      app: "app",
    }),
    source("app", "export function run(): number { return 1; }"),
    source(
      "barrel",
      'export { used } from "./used.ts";\nexport { pure } from "./pure.ts";',
      { "./used.ts": "used", "./pure.ts": "pure" },
    ),
    source("used", "export function used(): number { return 1; }"),
    source("pure", "export function pure(): number { return 2; }"),
  ];
  const whole = pruneUnusedModules(modules, "entry");
  assert.ok(reachable(whole, "entry").includes("pure"));
  const selected = pruneUnusedModules(
    modules,
    "entry",
    new Map([["barrel", ["used"]]]),
  );
  assert.deepEqual(reachable(selected, "entry"), [
    "app",
    "barrel",
    "entry",
    "used",
  ]);
});

test("modules linked through created type-only re-exports keep their imports resolvable", () => {
  // `types` is reached only through the type-only re-export the rewrite
  // creates; the linker still links it, so its value import of `inner`
  // through `barrel2` must keep resolving, while `other` goes.
  const modules = [
    source(
      "entry",
      'import { used } from "barrel";\nexport function run(): number { return used(); }',
      { barrel: "barrel" },
    ),
    source(
      "barrel",
      'export { used } from "./used.ts";\nexport { helper, type Shape } from "./types.ts";',
      { "./used.ts": "used", "./types.ts": "types" },
    ),
    source("used", "export function used(): number { return 1; }"),
    source(
      "types",
      'import { inner } from "./barrel2.ts";\nexport interface Shape { readonly size: number }\nexport function helper(shape: Shape): number { return inner(shape.size); }',
      { "./barrel2.ts": "barrel2" },
    ),
    source(
      "barrel2",
      'export { inner } from "./inner.ts";\nexport { other } from "./other.ts";',
      { "./inner.ts": "inner", "./other.ts": "other" },
    ),
    source("inner", "export function inner(n: number): number { return n; }"),
    source("other", "export function other(): number { return 2; }"),
  ];
  const pruned = pruneUnusedModules(modules, "entry");
  const reached = reachable(pruned, "entry");
  assert.ok(reached.includes("types"));
  assert.ok(reached.includes("inner"));
  assert.ok(!reached.includes("other"));
});

test("reachable modules follow value and type-only imports from the roots", () => {
  const modules = [
    source("app", 'import { r } from "./r"; export const a = r;', {
      "./r": "rt",
    }),
    source("rt", 'import type { T } from "./t"; export const r: T = 1;', {
      "./t": "types",
    }),
    source("types", "export type T = number;"),
    source("other", "export const o = 2;"),
  ];
  assert.deepEqual(
    reachableModules(modules, ["rt"]).map((module) => module.id),
    ["rt", "types"],
  );
  assert.deepEqual(
    reachableModules(modules, ["app", "other", "app"]).map(
      (module) => module.id,
    ),
    ["app", "other", "rt", "types"],
  );
  assert.deepEqual(reachableModules(modules, ["missing"]), []);
});

test("a link without origins produces the same program and records none", () => {
  const modules = [
    source("main", 'import { f } from "./lib"; export const x = f(2);', {
      "./lib": "lib",
    }),
    source("lib", "export function f(v: number): number { return v + 1; }"),
  ];
  const recorded = linkModules(modules, "main", [], { evaluation: "instance" }),
    unrecorded = linkModules(modules, "main", [], {
      evaluation: "instance",
      origins: false,
    });
  assert.ok(recorded.ok && unrecorded.ok);
  assert.deepEqual(unrecorded.value.module, recorded.value.module);
  assert.deepEqual(unrecorded.value.exports, recorded.value.exports);
  assert.deepEqual(unrecorded.value.ranges, recorded.value.ranges);
  let count = 0;
  recorded.value.origins.forEach(() => count++);
  assert.ok(count > 0);
  unrecorded.value.origins.forEach(() => assert.fail("origin recorded"));
});

test("linked-only modules do not promote value imports into evaluated modules", () => {
  // `entry` only imports a type from `typeOnlyMod`, which imports a value
  // from `heavyBarrel`. `heavyBarrel` also re-exports a side-effectful
  // module `effect`. Because `typeOnlyMod` is never evaluated, `heavyBarrel`
  // must stay linked-only (not retained) so `effect` is NOT pulled in.
  const modules = [
    source(
      "entry",
      'import type { T } from "./type-only.ts";\nexport function run(x: T): number { return x.n; }',
      { "./type-only.ts": "type-only" },
    ),
    source(
      "type-only",
      'import { helper } from "./heavy-barrel.ts";\nexport interface T { readonly n: number }\nexport function unused(x: T): number { return helper(x.n); }',
      { "./heavy-barrel.ts": "heavy-barrel" },
    ),
    source(
      "heavy-barrel",
      'export { helper } from "./helper.ts";\nexport { effect } from "./effect.ts";',
      { "./helper.ts": "helper", "./effect.ts": "effect" },
    ),
    source("helper", "export function helper(n: number): number { return n; }"),
    source(
      "effect",
      'export const log: string[] = [];\nlog.push("side-effect");\nexport function effect(): number { return log.length; }',
    ),
  ];
  const pruned = pruneUnusedModules(modules, "entry");
  const reached = reachable(pruned, "entry");
  assert.ok(reached.includes("type-only"));
  assert.ok(reached.includes("helper"));
  assert.ok(!reached.includes("effect"));
  // And the linker links the pruned graph without missing exports.
  const linked = linkModules(pruned, "entry", [], { evaluation: "instance" });
  assert.ok(linked.ok, JSON.stringify(linked));
});

test("retained barrel also keeps exports needed by linked-only importers", () => {
  // `sharedBarrel` is retained for `used`, while `typeOnlyMod` (linked only
  // via `import type`) imports `extra` from `sharedBarrel`. The linker must
  // still resolve `extra` while dropping `unused`.
  const modules = [
    source(
      "entry",
      'import { used } from "./shared-barrel.ts";\nimport type { T } from "./type-only.ts";\nexport function run(x: T): number { return used() + x.n; }',
      {
        "./shared-barrel.ts": "shared-barrel",
        "./type-only.ts": "type-only",
      },
    ),
    source(
      "type-only",
      'import { extra } from "./shared-barrel.ts";\nexport interface T { readonly n: number }\nexport function unused(x: T): number { return extra(x.n); }',
      { "./shared-barrel.ts": "shared-barrel" },
    ),
    source(
      "shared-barrel",
      'export { used } from "./used.ts";\nexport { extra } from "./extra.ts";\nexport { unused } from "./unused.ts";',
      {
        "./used.ts": "used",
        "./extra.ts": "extra",
        "./unused.ts": "unused",
      },
    ),
    source("used", "export function used(): number { return 1; }"),
    source("extra", "export function extra(n: number): number { return n; }"),
    source("unused", "export function unused(): number { return 2; }"),
  ];
  const pruned = pruneUnusedModules(modules, "entry");
  const reached = reachable(pruned, "entry");
  assert.ok(reached.includes("used"));
  assert.ok(reached.includes("extra"));
  assert.ok(!reached.includes("unused"));
  const linked = linkModules(pruned, "entry", [], { evaluation: "instance" });
  assert.ok(linked.ok, JSON.stringify(linked));
});
