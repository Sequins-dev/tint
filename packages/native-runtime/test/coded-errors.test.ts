import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import test from "node:test";
import {
  describeReceived,
  determineSpecificType,
  invalidArgument,
  invalidProperty,
  outOfRange,
} from "../src/node/coded-errors.ts";

class CustomClass {}

test("determineSpecificType formats all primitive, function, instance, and null-prototype edge cases", () => {
  const cases: readonly [string, unknown, string][] = [
    ["null", null, "null"],
    ["undefined", undefined, "undefined"],
    ["empty string", "", "type string ('')"],
    ["short string", "abc", "type string ('abc')"],
    [
      "28-char string (no truncation)",
      "a".repeat(28),
      "type string ('" + "a".repeat(28) + "')",
    ],
    [
      "29-char string (truncated)",
      "a".repeat(29),
      "type string ('" + "a".repeat(25) + "...')",
    ],
    ["string with single quote", "a'b", 'type string ("a\'b")'],
    ["string with double quote", 'a"b', "type string ('a\"b')"],
    ["string with both quotes", "a'\"b", 'type string ("a\'\\"b")'],
    [
      "string with single quote and backslash",
      "a'\\b",
      'type string ("a\'\\\\b")',
    ],
    [
      "string with single quote and newline",
      "a'\nb",
      'type string ("a\'\\nb")',
    ],
    ["string with newline only", "a\nb", "type string ('a\nb')"],
    [
      "long string with single quote",
      "'" + "a".repeat(30),
      "type string (\"'" + "a".repeat(24) + '...")',
    ],
    ["zero", 0, "type number (0)"],
    ["negative zero", -0, "type number (-0)"],
    ["integer", 42, "type number (42)"],
    ["float", 1.5, "type number (1.5)"],
    ["NaN", NaN, "type number (NaN)"],
    ["Infinity", Infinity, "type number (Infinity)"],
    ["-Infinity", -Infinity, "type number (-Infinity)"],
    ["true", true, "type boolean (true)"],
    ["false", false, "type boolean (false)"],
    ["bigint zero", 0n, "type bigint (0n)"],
    ["bigint positive", 123n, "type bigint (123n)"],
    ["bigint negative", -99n, "type bigint (-99n)"],
    ["symbol with description", Symbol("foo"), "type symbol (Symbol(foo))"],
    ["symbol without description", Symbol(), "type symbol (Symbol())"],
    [
      "well-known symbol",
      Symbol.iterator,
      "type symbol (Symbol(Symbol.iterator))",
    ],
    ["anonymous arrow", () => {}, "function "],
    ["anonymous function", function () {}, "function "],
    ["named function", function myFn() {}, "function myFn"],
    ["async function", async function af() {}, "function af"],
    ["generator function", function* gf() {}, "function gf"],
    ["class constructor", CustomClass, "function CustomClass"],
    ["bound function", function foo() {}.bind(null), "function bound foo"],
    [
      "function with non-string name",
      Object.defineProperty(function () {}, "name", { value: 42 }),
      "function 42",
    ],
    ["plain object", {}, "an instance of Object"],
    ["array", [1, 2], "an instance of Array"],
    ["ArrayBuffer", new ArrayBuffer(4), "an instance of ArrayBuffer"],
    [
      "SharedArrayBuffer",
      new SharedArrayBuffer(4),
      "an instance of SharedArrayBuffer",
    ],
    ["Uint8Array", new Uint8Array(2), "an instance of Uint8Array"],
    ["Buffer", Buffer.from("a"), "an instance of Buffer"],
    ["DataView", new DataView(new ArrayBuffer(4)), "an instance of DataView"],
    ["Date", new Date(0), "an instance of Date"],
    ["RegExp", /abc/, "an instance of RegExp"],
    ["Map", new Map(), "an instance of Map"],
    ["Set", new Set(), "an instance of Set"],
    ["Error", new Error("x"), "an instance of Error"],
    ["Promise", Promise.resolve(), "an instance of Promise"],
    ["custom class instance", new CustomClass(), "an instance of CustomClass"],
    [
      "object with own constructor",
      { constructor: { name: "FakeCtor" } },
      "an instance of FakeCtor",
    ],
    [
      "null-prototype empty object",
      Object.create(null),
      "[Object: null prototype] {}",
    ],
    [
      "null-prototype object with enumerable key",
      Object.assign(Object.create(null), { a: 1 }),
      "[Object: null prototype]",
    ],
    [
      "null-prototype object with enumerable symbol key",
      Object.assign(Object.create(null), { [Symbol("k")]: 1 }),
      "[Object: null prototype]",
    ],
    [
      "null-prototype object with non-enumerable key only",
      Object.defineProperty(Object.create(null), "k", {
        value: 1,
        enumerable: false,
      }),
      "[Object: null prototype] {}",
    ],
    [
      "null-prototype object with enumerable Symbol.toStringTag",
      Object.assign(Object.create(null), { [Symbol.toStringTag]: "Custom" }),
      "[Custom: null prototype]",
    ],
    [
      "null-prototype object with non-enumerable Symbol.toStringTag",
      Object.defineProperty(Object.create(null), Symbol.toStringTag, {
        value: "Tag",
        enumerable: false,
      }),
      "[Object: null prototype] [Tag] {}",
    ],
    [
      "non-null prototype with null constructor (empty)",
      Object.create({ constructor: null }),
      "{}",
    ],
    [
      "non-null prototype with null constructor (with key)",
      Object.assign(Object.create({ constructor: null }), { x: 1 }),
      "[Object]",
    ],
    [
      "non-null prototype with null constructor and toStringTag (empty)",
      Object.create({ constructor: null, [Symbol.toStringTag]: "Bar" }),
      "Object [Bar] {}",
    ],
    [
      "non-null prototype with null constructor and toStringTag (with key)",
      Object.assign(
        Object.create({ constructor: null, [Symbol.toStringTag]: "Bar" }),
        { a: 1 },
      ),
      "[Object [Bar]]",
    ],
  ];

  for (const [label, value, expected] of cases) {
    assert.equal(determineSpecificType(value), expected, label);
    assert.equal(describeReceived(value), expected, label + " (alias)");
  }

  const argErr = invalidArgument(
    "input",
    "of type string",
    Object.create(null),
  );
  assert.ok(argErr instanceof TypeError);
  assert.equal(argErr.code, "ERR_INVALID_ARG_TYPE");
  assert.equal(
    argErr.message,
    'The "input" argument must be of type string. Received [Object: null prototype] {}',
  );

  const propErr = invalidProperty(
    "options.flag",
    "of type boolean",
    function check() {},
  );
  assert.ok(propErr instanceof TypeError);
  assert.equal(propErr.code, "ERR_INVALID_ARG_TYPE");
  assert.equal(
    propErr.message,
    'The "options.flag" property must be of type boolean. Received function check',
  );

  const rangeErr = outOfRange("size", ">= 0", -1);
  assert.ok(rangeErr instanceof RangeError);
  assert.equal(rangeErr.code, "ERR_OUT_OF_RANGE");
  assert.equal(
    rangeErr.message,
    'The value of "size" is out of range. It must be >= 0. Received -1',
  );
});

test("determineSpecificType matches Node oracle ERR_INVALID_ARG_TYPE output", () => {
  const probeScript = `
    const crypto = require("node:crypto");
    class CustomClass {}
    const values = [
      ["null", null],
      ["undefined", undefined],
      ["empty string", ""],
      ["short string", "abc"],
      ["28-char", "a".repeat(28)],
      ["29-char", "a".repeat(29)],
      ["single quote", "a'b"],
      ["double quote", 'a"b'],
      ["both quotes", "a'\\"b"],
      ["quote + backslash", "a'\\\\b"],
      ["quote + newline", "a'\\nb"],
      ["newline", "a\\nb"],
      ["zero", 0],
      ["neg zero", -0],
      ["NaN", NaN],
      ["Infinity", Infinity],
      ["true", true],
      ["false", false],
      ["bigint", 123n],
      ["symbol", Symbol("foo")],
      ["symbol empty", Symbol()],
      ["anon arrow", () => {}],
      ["named fn", function myFn() {}],
      ["class", CustomClass],
      ["plain obj", {}],
      ["array", [1]],
      ["ArrayBuffer", new ArrayBuffer(2)],
      ["Uint8Array", new Uint8Array(2)],
      ["Buffer", Buffer.from("x")],
      ["DataView", new DataView(new ArrayBuffer(2))],
      ["Date", new Date(0)],
      ["RegExp", /a/],
      ["Map", new Map()],
      ["Set", new Set()],
      ["Error", new Error("e")],
      ["custom inst", new CustomClass()],
      ["null proto empty", Object.create(null)],
      ["null proto key", Object.assign(Object.create(null), { a: 1 })],
      ["null proto tag", Object.assign(Object.create(null), { [Symbol.toStringTag]: "Custom" })],
      ["null proto non-enum tag", Object.defineProperty(Object.create(null), Symbol.toStringTag, { value: "Tag", enumerable: false })],
      ["no ctor empty", Object.create({ constructor: null })],
      ["no ctor key", Object.assign(Object.create({ constructor: null }), { x: 1 })],
      ["no ctor tag empty", Object.create({ constructor: null, [Symbol.toStringTag]: "Bar" })],
      ["no ctor tag key", Object.assign(Object.create({ constructor: null, [Symbol.toStringTag]: "Bar" }), { a: 1 })],
    ];
    const out = {};
    for (const [label, val] of values) {
      const fn = typeof val === "number" ? crypto.createHash : crypto.randomBytes;
      try {
        fn(val);
      } catch (e) {
        const marker = "Received ";
        const idx = e.message.indexOf(marker);
        if (idx < 0) throw new Error("Missing Received in " + label + ": " + e.message);
        out[label] = e.message.slice(idx + marker.length);
      }
    }
    console.log(JSON.stringify(out));
  `;

  const localValues: readonly [string, unknown][] = [
    ["null", null],
    ["undefined", undefined],
    ["empty string", ""],
    ["short string", "abc"],
    ["28-char", "a".repeat(28)],
    ["29-char", "a".repeat(29)],
    ["single quote", "a'b"],
    ["double quote", 'a"b'],
    ["both quotes", "a'\"b"],
    ["quote + backslash", "a'\\b"],
    ["quote + newline", "a'\nb"],
    ["newline", "a\nb"],
    ["zero", 0],
    ["neg zero", -0],
    ["NaN", NaN],
    ["Infinity", Infinity],
    ["true", true],
    ["false", false],
    ["bigint", 123n],
    ["symbol", Symbol("foo")],
    ["symbol empty", Symbol()],
    ["anon arrow", () => {}],
    ["named fn", function myFn() {}],
    ["class", CustomClass],
    ["plain obj", {}],
    ["array", [1]],
    ["ArrayBuffer", new ArrayBuffer(2)],
    ["Uint8Array", new Uint8Array(2)],
    ["Buffer", Buffer.from("x")],
    ["DataView", new DataView(new ArrayBuffer(2))],
    ["Date", new Date(0)],
    ["RegExp", /a/],
    ["Map", new Map()],
    ["Set", new Set()],
    ["Error", new Error("e")],
    ["custom inst", new CustomClass()],
    ["null proto empty", Object.create(null)],
    ["null proto key", Object.assign(Object.create(null), { a: 1 })],
    [
      "null proto tag",
      Object.assign(Object.create(null), { [Symbol.toStringTag]: "Custom" }),
    ],
    [
      "null proto non-enum tag",
      Object.defineProperty(Object.create(null), Symbol.toStringTag, {
        value: "Tag",
        enumerable: false,
      }),
    ],
    ["no ctor empty", Object.create({ constructor: null })],
    [
      "no ctor key",
      Object.assign(Object.create({ constructor: null }), { x: 1 }),
    ],
    [
      "no ctor tag empty",
      Object.create({ constructor: null, [Symbol.toStringTag]: "Bar" }),
    ],
    [
      "no ctor tag key",
      Object.assign(
        Object.create({ constructor: null, [Symbol.toStringTag]: "Bar" }),
        { a: 1 },
      ),
    ],
  ];

  const candidates = new Set<string>([process.execPath]);
  const node26 = process.env.NODE26 ?? "/opt/homebrew/opt/node@26/bin/node";
  if (existsSync(node26)) candidates.add(node26);

  for (const nodeBin of candidates) {
    const result = spawnSync(nodeBin, ["-e", probeScript], {
      encoding: "utf8",
      timeout: 15000,
    });
    assert.equal(result.status, 0, `${nodeBin}: ${result.stderr}`);
    const oracle = JSON.parse(result.stdout) as Record<string, string>;
    for (const [label, value] of localValues) {
      assert.equal(
        determineSpecificType(value),
        oracle[label],
        `${nodeBin} mismatch for ${label}`,
      );
    }
  }
});
