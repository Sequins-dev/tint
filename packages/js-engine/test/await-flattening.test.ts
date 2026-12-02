import assert from "node:assert/strict";
import test from "node:test";
import { createSourceTextView } from "@tint/source/text";
import { parseModule } from "@tint/typescript/syntax";
import { lowerSourceTextModule } from "../src/lowering/index.ts";

function astDepth(value: unknown, depth: number = 0): number {
  if (value === null || typeof value !== "object") return depth;
  if (Array.isArray(value)) {
    let best = depth;
    for (const item of value) best = Math.max(best, astDepth(item, depth));
    return best;
  }
  let best = depth;
  for (const child of Object.values(value))
    best = Math.max(best, astDepth(child, depth + 1));
  return best;
}

function lower(source: string) {
  const parsed = parseModule(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowerSourceTextModule(parsed.value, source);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  return lowered.value;
}

function sequentialAwaits(count: number): string {
  let body = "";
  for (let i = 0; i < count; i++) body += `  const v${i} = await f(${i});\n`;
  return body;
}

test("sequential awaits lower with constant AST depth up to 500 across forms", () => {
  const forms: readonly [string, (n: number) => string][] = [
    [
      "plain async function",
      (n) =>
        `async function f(x){return x}\nexport async function run(){\n${sequentialAwaits(n)}  return v${n - 1};\n}\n`,
    ],
    [
      "try/catch/finally",
      (n) =>
        `async function f(x){return x}\nexport async function run(){\n  try {\n${sequentialAwaits(n)}  } catch (e) {\n    await f(e);\n  } finally {\n    await f(0);\n  }\n  return 42;\n}\n`,
    ],
    [
      "for loop",
      (n) =>
        `async function f(x){return x}\nexport async function run(){\n  for (let i = 0; i < 2; i++) {\n${sequentialAwaits(n)}  }\n  return 42;\n}\n`,
    ],
    [
      "async arrow",
      (n) =>
        `async function f(x){return x}\nexport const run = async () => {\n${sequentialAwaits(n)}  return v${n - 1};\n};\n`,
    ],
    [
      "sync generator",
      (n) => {
        let body = "";
        for (let i = 0; i < n; i++) body += `  const v${i} = yield ${i};\n`;
        return `export function* gen(){\n${body}  return v${n - 1};\n}\n`;
      },
    ],
    [
      "async generator",
      (n) => {
        let body = "";
        for (let i = 0; i < n; i++)
          body += `  const v${i} = yield await f(${i});\n`;
        return `async function f(x){return x}\nexport async function* gen(){\n${body}  return v${n - 1};\n}\n`;
      },
    ],
  ];

  for (const [label, build] of forms) {
    const depth10 = astDepth(lower(build(10)));
    const depth100 = astDepth(lower(build(100)));
    const depth500 = astDepth(lower(build(500)));
    assert.equal(depth100, depth10, `${label}: depth grew at N=100`);
    assert.equal(depth500, depth10, `${label}: depth grew at N=500`);
  }
});
