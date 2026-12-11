import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { m3p3ChildProcessParitySource } from "./node-child-process-parity-fixture.ts";
import { runNodeCoreSuiteCase } from "./node-core-suite.ts";

function nodeOracleBinary(): string {
  if (process.env.NODE26 !== undefined) return process.env.NODE26;
  if (existsSync("/opt/homebrew/bin/node")) return "/opt/homebrew/bin/node";
  return process.execPath;
}

function runNodeOracleMode(mode: string): {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
} {
  const js =
    stripTypeScriptTypes(m3p3ChildProcessParitySource) +
    `\nprocess.exitCode = await run(${JSON.stringify(mode)});\n`;
  const result = spawnSync(
    nodeOracleBinary(),
    ["--input-type=module", "-e", js],
    {
      encoding: "utf8",
      timeout: 20000,
    },
  );
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

test("node:child_process parity fixture matches Node 26 oracle", () => {
  const main = runNodeOracleMode("main");
  assert.equal(main.status, 42, main.stderr);

  const alias = runNodeOracleMode("stdio-alias");
  assert.equal(alias.status, 42, alias.stderr);
  assert.equal(alias.stdout, "ERR_TO_STDOUT");

  const fwd = runNodeOracleMode("execsync-stderr");
  assert.equal(fwd.status, 42, fwd.stderr);
  assert.equal(fwd.stderr, "SYNC_ERR_FWD");

  const piped = runNodeOracleMode("execsync-pipe");
  assert.equal(piped.status, 42, piped.stderr);
  assert.equal(piped.stderr, "");

  const failFwd = runNodeOracleMode("execsync-fail-stderr");
  assert.equal(failFwd.status, 42, failFwd.stderr);
  assert.equal(failFwd.stderr, "FAIL_ERR_FWD");
});

test("node:child_process parity fixture runs natively under LLDB", () => {
  runNodeCoreSuiteCase("m3p3-child-process-parity", ["main"], {
    expectedStatus: 42,
    runs: 1,
  });

  const aliasRes = runNodeCoreSuiteCase(
    "m3p3-child-process-parity",
    ["stdio-alias"],
    { expectedStatus: 42, runs: 1 },
  );
  if (aliasRes[0] !== undefined && aliasRes[0].kind === "exited") {
    assert.equal(aliasRes[0].stdout, "ERR_TO_STDOUT");
  }

  const fwdRes = runNodeCoreSuiteCase(
    "m3p3-child-process-parity",
    ["execsync-stderr"],
    { expectedStatus: 42, runs: 1 },
  );
  if (fwdRes[0] !== undefined && fwdRes[0].kind === "exited") {
    assert.equal(fwdRes[0].stderr, "SYNC_ERR_FWD");
  }

  const pipeRes = runNodeCoreSuiteCase(
    "m3p3-child-process-parity",
    ["execsync-pipe"],
    { expectedStatus: 42, runs: 1 },
  );
  if (pipeRes[0] !== undefined && pipeRes[0].kind === "exited") {
    assert.equal(pipeRes[0].stderr, "");
  }

  const failFwdRes = runNodeCoreSuiteCase(
    "m3p3-child-process-parity",
    ["execsync-fail-stderr"],
    { expectedStatus: 42, runs: 1 },
  );
  if (failFwdRes[0] !== undefined && failFwdRes[0].kind === "exited") {
    assert.equal(failFwdRes[0].stderr, "FAIL_ERR_FWD");
  }

  runNodeCoreSuiteCase("m3p3-child-process-parity", ["tint-only"], {
    expectedStatus: 42,
    runs: 1,
  });
});
