import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import * as hostOs from "node:os";
import { test } from "node:test";
import { m1p5AssertConsoleTextOsParitySource } from "./node-assert-console-text-os-parity-fixture.ts";
import { runNodeCoreSuiteCase } from "./node-core-suite.ts";

test("assert, console, TextEncoder/TextDecoder and os parity matches Node", async () => {
  const mod = (await import(
    "data:text/javascript," +
      encodeURIComponent(
        stripTypeScriptTypes(m1p5AssertConsoleTextOsParitySource),
      )
  )) as {
    run(hostname: string, totalmem: number, release: string): Promise<number>;
  };
  assert.equal(
    await mod.run(hostOs.hostname(), hostOs.totalmem(), hostOs.release()),
    42,
  );
});

test("assert, console, TextEncoder/TextDecoder and os parity runs natively under LLDB", () => {
  const results = runNodeCoreSuiteCase(
    "m1p5-assert-console-text-os-parity",
    [
      hostOs.hostname(),
      String(hostOs.totalmem()),
      hostOs.release(),
      "/tmp/tint-4b5-x",
    ],
    {
      expectedStatus: 42,
      runs: 1,
      env: { TMPDIR: "/tmp/tint-4b5-x/" },
    },
  );
  if (results.length === 0) return;
  const result = results[0];
  assert.ok(result !== undefined && result.kind === "exited");
  const stderr = result.stderr ?? "";
  assert.ok(
    stderr.includes("Warning: Label 'dup' already exists for console.time()"),
    stderr,
  );
  assert.ok(
    stderr.includes(
      "Warning: No such label 'never-started' for console.timeLog()",
    ),
    stderr,
  );
  assert.ok(
    stderr.includes(
      "Warning: No such label 'never-started' for console.timeEnd()",
    ),
    stderr,
  );
  assert.ok(
    stderr.includes("Warning: Count for 'missing-count' does not exist"),
    stderr,
  );
});
