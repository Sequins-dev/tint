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

const eventLoopEvalFixture = `export async function run() {
  Promise.allSettled([
    Promise.resolve().then(() => {
      try {
        eval("1");
      } catch (e) {
        console.log("CAUGHT");
      }
    }),
  ]).then(() => console.log("ALL_SETTLED_RAN"));
  return 42;
}
`;

const disallowedFunctionFixture = `export function run() {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const GeneratorFunction = Object.getPrototypeOf(function* () {}).constructor;
  const AsyncGeneratorFunction = Object.getPrototypeOf(
    async function* () {},
  ).constructor;
  let caughtCount = 0;
  for (const Ctor of [
    Function,
    AsyncFunction,
    GeneratorFunction,
    AsyncGeneratorFunction,
  ]) {
    try {
      new Ctor("return 1");
      console.log("NO_THROW");
      return 1;
    } catch (e) {
      if (
        !(e instanceof EvalError) ||
        e.message !== "Code generation from strings disallowed for this context"
      ) {
        console.log("BAD_ERROR:" + String(e));
        return 2;
      }
      caughtCount++;
    }
  }
  console.log("CAUGHT:" + caughtCount);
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
    {
      nodeEventLoop: false,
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
      /Unsupported execution: dynamic code evaluation \(direct eval\)/,
    );
    assert.doesNotMatch(run.session, /CAUGHT:/);
    assert.match(run.session, /FINALLY/);
  } finally {
    rmSync(dirname(image), { recursive: true, force: true });
  }
});

test("native event-loop program reports unsupported eval with dedicated exit status", () => {
  const image = verifyHostedFixture(
    eventLoopEvalFixture,
    "unsupported-eventloop-eval-catch-test",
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
      /Unsupported execution: dynamic code evaluation \(direct eval\)/,
    );
    assert.doesNotMatch(run.session, /CAUGHT/);
    assert.doesNotMatch(run.session, /ALL_SETTLED_RAN/);
  } finally {
    rmSync(dirname(image), { recursive: true, force: true });
  }
});

test("native program without dynamic compilation throws catchable EvalError for Function constructors", () => {
  const image = verifyHostedFixture(
    disallowedFunctionFixture,
    "disallowed-function-eval-error-test",
    [],
    [],
    [],
    [],
    {
      nodeEventLoop: false,
      managedBytes: 67108864,
      allocationCapacity: 1048576,
    },
  );
  try {
    if (buildOnly) return;
    const run = runCapturingStandardError(image);
    assert.equal(run.status, 42, run.session + "\nstderr=" + run.stderr);
    assert.match(run.session, /CAUGHT:4/);
  } finally {
    rmSync(dirname(image), { recursive: true, force: true });
  }
});
