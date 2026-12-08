import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { nativeFixtureBuildOnlyMode } from "./gate/native-fixture.ts";
import { verifyHostedFixture } from "./hosted-fixture.ts";
import { runCapturingStandardError } from "./verify-hosted-stack-traces.ts";

const buildOnly = process.env.TINT_BUILD_ONLY === "1";
process.env.TINT_BUILD_ONLY = nativeFixtureBuildOnlyMode();

const directEvalCatchFixture = `export function run() {
  try {
    eval("1");
    console.log("AFTER_EVAL");
  } catch (e) {
    console.log("CAUGHT:" + typeof e);
  } finally {
    console.log("FINALLY");
  }
  return 42;
}
`;

const eventLoopFunctionFixture = `export async function run() {
  Promise.allSettled([
    Promise.resolve().then(() => {
      try {
        new Function("return 1");
      } catch (e) {
        console.log("CAUGHT");
      }
    }),
  ]).then(() => console.log("ALL_SETTLED_RAN"));
  return 42;
}
`;

test("native hosted program reports unsupported eval instead of letting catch swallow undefined", () => {
  const image = verifyHostedFixture(
    directEvalCatchFixture,
    "unsupported-eval-catch-test",
    [],
    [],
    [],
    [],
    { managedBytes: 67108864, allocationCapacity: 1048576 },
  );
  try {
    if (buildOnly) return;
    const run = runCapturingStandardError(image);
    assert.equal(run.status, 70, run.session + "\nstderr=" + run.stderr);
    assert.match(
      run.stderr,
      /Unsupported execution: dynamic code evaluation \(direct eval\)/,
    );
    assert.doesNotMatch(run.session, /CAUGHT:/);
    assert.match(run.session, /FINALLY/);
  } finally {
    rmSync(dirname(image), { recursive: true, force: true });
  }
});

test("native event-loop program reports unsupported Function constructor with dedicated exit status", () => {
  const image = verifyHostedFixture(
    eventLoopFunctionFixture,
    "unsupported-function-catch-test",
    [],
    [],
    [],
    [],
    {
      nodeEventLoop: true,
      managedBytes: 67108864,
      allocationCapacity: 1048576,
    },
  );
  try {
    if (buildOnly) return;
    const run = runCapturingStandardError(image);
    assert.equal(run.status, 70, run.session + "\nstderr=" + run.stderr);
    assert.match(
      run.stderr,
      /Unsupported execution: dynamic code evaluation \(Function\)/,
    );
    assert.doesNotMatch(run.session, /CAUGHT/);
    assert.doesNotMatch(run.session, /ALL_SETTLED_RAN/);
  } finally {
    rmSync(dirname(image), { recursive: true, force: true });
  }
});
