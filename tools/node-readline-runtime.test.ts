import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { m3p3ReadlineSource, runNodeCoreSuiteCase } from "./node-core-suite.ts";

test("readline matches Node line splitting and questions", () => {
  const js = m3p3ReadlineSource.replace("run(): Promise<number>", "run()");
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    ["--input-type=module", "-e", js + "\nconsole.log(await run());"],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^42\s*$/);
});

test("native readline shares line parsing and promise questions", () => {
  runNodeCoreSuiteCase("m3p3-readline");
});
