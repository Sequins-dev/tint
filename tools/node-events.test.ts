import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  m1p3EventsSource,
  m1p3TypedEventsHelper,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

test("events fixture matches Node", async () => {
  const helper =
    "data:text/javascript," +
    encodeURIComponent(stripTypeScriptTypes(m1p3TypedEventsHelper));
  const js = stripTypeScriptTypes(
    m1p3EventsSource.replace("./typed.ts", helper),
  );
  const fixture = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as {
    run(): Promise<number>;
  };
  assert.equal(await fixture.run(), 42);
});

test("node:events and Web event globals share a native realm", () => {
  runNodeCoreSuiteCase("m1p3-events");
});
