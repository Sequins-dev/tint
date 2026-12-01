import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m1p5UtilAssertCodecsSource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

test("util, assert and codecs match Node", async () => {
  const fixture = (await import(
    "data:text/javascript," +
      encodeURIComponent(stripTypeScriptTypes(m1p5UtilAssertCodecsSource))
  )) as {
    run(): Promise<number>;
  };
  assert.equal(await fixture.run(), 42);
});

test("util, assert and codecs share native ESM identities", () => {
  runNodeCoreSuiteCase("m1p5-util-assert-codecs");
});
