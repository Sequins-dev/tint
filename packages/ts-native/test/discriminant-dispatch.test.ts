import assert from "node:assert/strict";
import test from "node:test";
import { createSourceTextView } from "@tint/source/text";
import { parseModule } from "@tint/typescript/syntax";
import { checkClosureModule } from "@tint/typescript/checker";
import { verify } from "@tint/ir/scalar";
import { optimizeModule } from "@tint/ir/optimization";
import { lowerModuleEntries } from "../src/closure/lowering/index.ts";

const target = {
  pointerSize: 8,
  wordSize: 8,
  allocationAlignment: 16,
  frameAlignment: 16,
  maxAlignment: 16,
} as const;

function lowerAndOptimize(text: string, entries = [0]) {
  const parsed = parseModule(createSourceTextView(text));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const checked = checkClosureModule(parsed.value);
  assert.ok(checked.ok, JSON.stringify(checked));
  const output = lowerModuleEntries(checked.value, entries, target, 4096);
  assert.ok(output.ok, JSON.stringify(output));
  assert.deepEqual(verify(output.value.module), { ok: true });
  const opt = optimizeModule(output.value.module);
  assert.deepEqual(verify(opt.module), { ok: true });
  return {
    raw: output.value.module.functions[0]!,
    opt: opt.module.functions[0]!,
  };
}

test("distinct-layout discriminated union switch emits descriptor checks and proven arm reads", () => {
  const { raw, opt } = lowerAndOptimize(`
    type Shape =
      | { kind: "circle"; r: number }
      | { kind: "rect"; w: number; h: number }
      | { kind: "tri"; b: number; h: number };
    function area(s: Shape): number {
      switch (s.kind) {
        case "circle": return 3 * s.r * s.r;
        case "rect": return s.w * s.h;
        case "tri": return 0.5 * s.b * s.h;
      }
    }
  `);
  const rawOps = raw.blocks.flatMap((b) => b.instructions);
  assert.equal(
    rawOps.filter((op) => op.kind === "string-literal").length,
    0,
    "switch should not emit string-literal",
  );
  assert.equal(
    rawOps.filter((op) => op.kind === "string-length").length,
    0,
    "switch should not emit string-length",
  );
  assert.equal(
    rawOps.filter((op) => op.kind === "record-has").length,
    3,
    "switch should emit one record-has per distinct-layout case",
  );
  const optOps = opt.blocks.flatMap((b) => b.instructions);
  assert.equal(optOps.filter((op) => op.kind === "string-literal").length, 0);
  assert.equal(optOps.filter((op) => op.kind === "string-length").length, 0);
  assert.ok(
    optOps.filter((op) => op.kind === "record-read").length >= 5,
    "arm field reads (r, w, h, b, h) should become proven unchecked record-read ops",
  );
  assert.equal(
    opt.blocks.filter((b) => b.terminator.kind === "record").length,
    0,
    "all arm field reads should have no fallback record terminators",
  );
});

test("distinct-layout discriminated union === and !== chains emit descriptor checks and proven arm reads", () => {
  const { raw, opt } = lowerAndOptimize(`
    type Shape =
      | { kind: "circle"; r: number }
      | { kind: "rect"; w: number; h: number }
      | { kind: "tri"; b: number; h: number };
    function score(s: Shape): number {
      if (s.kind === "circle") return s.r;
      if ("rect" !== s.kind) return 0;
      return s.w + s.h;
    }
  `);
  const rawOps = raw.blocks.flatMap((b) => b.instructions);
  assert.equal(rawOps.filter((op) => op.kind === "string-literal").length, 0);
  assert.equal(rawOps.filter((op) => op.kind === "string-length").length, 0);
  assert.equal(rawOps.filter((op) => op.kind === "record-has").length, 2);
  const optOps = opt.blocks.flatMap((b) => b.instructions);
  assert.ok(
    optOps.filter((op) => op.kind === "record-read").length >= 3,
    "both === consequent and !== alternate arms should get proven record-read ops",
  );
});

test("mixed union with multi-literal discriminant member keeps the string path", () => {
  const { raw } = lowerAndOptimize(`
    type Mixed =
      | { kind: "a" | "b"; x: number }
      | { kind: "c"; x: number };
    function handle(m: Mixed): number {
      switch (m.kind) {
        case "a": return m.x;
        case "b": return m.x + 1;
        case "c": return m.x + 2;
        default: return 0;
      }
    }
  `);
  const rawOps = raw.blocks.flatMap((b) => b.instructions);
  assert.equal(
    rawOps.filter((op) => op.kind === "record-has").length,
    0,
    "mixed union must not use descriptor dispatch",
  );
  assert.equal(
    rawOps.filter((op) => op.kind === "string-literal").length,
    3,
    "mixed union must keep string literal comparisons",
  );
});

test("open string property without literal contract keeps the string path", () => {
  const { raw } = lowerAndOptimize(`
    function check(x: { kind: string; r: number }): number {
      if (x.kind === "circle") return x.r;
      return 0;
    }
  `);
  const rawOps = raw.blocks.flatMap((b) => b.instructions);
  assert.equal(rawOps.filter((op) => op.kind === "record-has").length, 0);
  assert.equal(rawOps.filter((op) => op.kind === "string-literal").length, 1);
});

test("switch with non-literal case label keeps the string path", () => {
  const { raw } = lowerAndOptimize(`
    type Shape =
      | { kind: "circle"; r: number }
      | { kind: "rect"; w: number; h: number };
    function check(s: Shape, dyn: string): number {
      switch (s.kind) {
        case "circle": return s.r;
        case dyn: return 1;
        default: return 0;
      }
    }
  `);
  const rawOps = raw.blocks.flatMap((b) => b.instructions);
  assert.equal(rawOps.filter((op) => op.kind === "record-has").length, 0);
  assert.ok(rawOps.filter((op) => op.kind === "string-literal").length >= 1);
});
