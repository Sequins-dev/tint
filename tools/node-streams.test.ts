import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m1p8StreamsReadableSource,
  m1p8StreamsSource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

test("stream lifecycle and Web identity match Node", async () => {
  const fixture = (await import(
    "data:text/javascript," +
      encodeURIComponent(stripTypeScriptTypes(m1p8StreamsSource))
  )) as { run(): Promise<number> };
  assert.equal(await fixture.run(), 42);
});

test("Readable framing, readable mode, once routing, and Duplex/Writable identity match Node", async () => {
  const fixture = (await import(
    "data:text/javascript," +
      encodeURIComponent(stripTypeScriptTypes(m1p8StreamsReadableSource))
  )) as { run(): Promise<number> };
  assert.equal(await fixture.run(), 42);
});

test("typed and untyped stream consumers share the native scheduler", () => {
  runNodeCoreSuiteCase("m1p8-streams");
});

test("Readable core semantics and Duplex/Writable identity run natively", () => {
  runNodeCoreSuiteCase("m1p8-streams-readable");
});
