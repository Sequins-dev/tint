import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createSourceTextView } from "@tint/source/text";
import {
  decodeModule,
  encodeModule,
  parseModule,
  syntaxKey,
} from "../src/syntax/index.ts";

function stripUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripUndefined);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = stripUndefined(v);
    }
    return out;
  }
  return value;
}

describe("syntax binary codec", () => {
  it("round-trips rich TypeScript and JavaScript modules losslessly", () => {
    const sample = `
import defaultVal, * as ns from "./dep.js";
import type { Foo as Bar } from "./types.js";
export { defaultVal as exportedVal } from "./dep.js";

export interface Box<T extends number = 1> {
  readonly value?: T;
  [k: string]: unknown;
  [i: number]: string;
  (x: number): boolean;
  new (x: string): Box<number>;
}

export type MultiIndex = {
  [k: string]: unknown;
  [i: number]: string;
};

export type Alias<A, B> = readonly [A, B] | (A & B) | A["k"];

export abstract class Shape {
  declare id: number;
  abstract readonly name: string;
  abstract area(): number;
  abstract get label(): string;
  abstract set label(value: string);
}

export class Widget<T> extends Base<T> {
  static {
    const s = "\\uD800\\uDC00\\uD800-surrogate-\\u{1F600}";
    void s;
  }
  #priv: number = -0;
  readonly field?: T;
  async *gen([a, , ...rest]: number[], { x: y = 1, ...objRest } = {}): AsyncGenerator<number> {
    try {
      for await (const item of rest) {
        if (item > 0) yield* [item, , 1n, /abc/gi, \`hi \${item}\`];
      }
    } catch (err) {
      throw err as Error;
    } finally {
      debugger;
    }
  }
}

export default (x: number, ...ys: readonly number[]): number =>
  x > 0 ? ys[0]! : (x satisfies number);
`;
    const parsed = parseModule(createSourceTextView(sample));
    assert.equal(parsed.ok, true);
    const bytes = encodeModule(parsed.value);
    const decoded = decodeModule(bytes);
    assert.deepEqual(stripUndefined(decoded), stripUndefined(parsed.value));
    assert.equal(syntaxKey(decoded), syntaxKey(parsed.value));
  });

  it("round-trips real compiler and runtime source files losslessly", () => {
    const files = [
      "packages/typescript/src/syntax/codec.ts",
      "packages/typescript/src/syntax/parser.ts",
      "packages/js-engine/src/program/index.ts",
    ];
    for (const file of files) {
      const text = fs.readFileSync(file, "utf8");
      const parsed = parseModule(createSourceTextView(text));
      assert.equal(parsed.ok, true, `parse ${file}`);
      const bytes = encodeModule(parsed.value);
      const decoded = decodeModule(bytes);
      assert.deepEqual(
        stripUndefined(decoded),
        stripUndefined(parsed.value),
        `deepEqual ${file}`,
      );
      assert.equal(syntaxKey(decoded), syntaxKey(parsed.value), `key ${file}`);
    }
  });
});
