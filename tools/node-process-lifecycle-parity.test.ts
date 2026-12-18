import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runNodeCoreSuiteCase } from "./node-core-suite.ts";
import { m1p8ProcessLifecycleParitySource } from "./node-process-lifecycle-parity-fixture.ts";

test("process lifecycle and stdio parity matches Node.js oracle", async () => {
  const js = stripTypeScriptTypes(m1p8ProcessLifecycleParitySource);
  const mod = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): Promise<number> };
  assert.equal(await mod.run(), 42);
});

test("process lifecycle and stdio parity runs natively under LLDB", () => {
  const [result] = runNodeCoreSuiteCase("m1p8-process-lifecycle-parity", [], {
    expectedStatus: 42,
    runs: 1,
  });
  if (result === undefined) {
    assert.equal(process.env.TINT_BUILD_ONLY, "1", "expected native result");
    return;
  }
  assert.ok(
    result.stdout.includes("LIFECYCLE_STDOUT_OK"),
    `expected stdout marker, got: ${result.stdout}`,
  );
  assert.ok(
    result.stderr.includes("LIFECYCLE_STDERR_OK"),
    `expected stderr marker, got: ${result.stderr}`,
  );
});
