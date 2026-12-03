// Fast (<15s) stage1 fixpoint verifier: compiles a multi-module typed fixture
// via Node (using prepareProgramSpecBuildRequest) and via native stage1
// (--spec, executed directly with no LLDB), asserts exact byte-for-byte
// identity (NODE_EQ_STAGE1), and runs the resulting binary directly to verify
// exit status 42 and deterministic stdout.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildMacOSProgram } from "@tint/compiler/build";
import { prepareProgramSpecBuildRequest } from "@tint/compiler/cli";
import { nativeTargetNamed } from "@tint/platform/target";
import { run as runFixtureInNode } from "./fixtures/fixpoint/entry.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";
import { createNodeFileHost, writeNodeExecutable } from "./node-file-host.ts";

function usage(): never {
  throw Error(
    "Usage: node tools/verify-stage1-fixpoint.ts [stage1-path] [--target TARGET]",
  );
}

const args = process.argv.slice(2);
let stage1Path = process.env.TINT_NATIVE_COMPILER;
let targetName: string | undefined;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--target") {
    targetName = args[++i];
    if (!targetName) usage();
  } else if (arg?.startsWith("--")) {
    usage();
  } else if (stage1Path === undefined || i === 0) {
    stage1Path = arg;
  } else {
    usage();
  }
}
if (!stage1Path) usage();
const resolvedStage1 = resolve(stage1Path);
const target =
  targetName !== undefined
    ? nativeTargetNamed(targetName)
    : nativeFixtureTarget();
if (target === undefined) throw Error("unknown target: " + String(targetName));

const repoRoot = resolve(".");
const fixtureDir = resolve("tools/fixtures/fixpoint");
const scratch = mkdtempSync(join(tmpdir(), "tint-stage1-fixpoint-"));

try {
  const specPath = join(scratch, "fixpoint.spec.json");
  const nodeImagePath = join(scratch, "node-fixture");
  const stage1ImagePath = join(scratch, "stage1-fixture");

  const spec = {
    preset: "program",
    runtimeRoot: repoRoot,
    target: target.name,
    entry: "fixpoint/entry.ts",
    start: "run",
    identifier: "tint-fixpoint-fixture",
    requireTyped: true,
    general: null,
    managedBytes: 16777216,
    allocationCapacity: 262144,
    extraModules: [
      {
        id: "fixpoint/records.ts",
        file: join(fixtureDir, "records.ts"),
        dependencies: [],
      },
      {
        id: "fixpoint/graph.ts",
        file: join(fixtureDir, "graph.ts"),
        dependencies: [
          { specifier: "./records.ts", target: "fixpoint/records.ts" },
        ],
      },
      {
        id: "fixpoint/text.ts",
        file: join(fixtureDir, "text.ts"),
        dependencies: [],
      },
      {
        id: "fixpoint/entry.ts",
        file: join(fixtureDir, "entry.ts"),
        dependencies: [
          { specifier: "./graph.ts", target: "fixpoint/graph.ts" },
          { specifier: "./records.ts", target: "fixpoint/records.ts" },
          { specifier: "./text.ts", target: "fixpoint/text.ts" },
        ],
      },
    ],
  };
  writeFileSync(specPath, JSON.stringify(spec, null, 2) + "\n");

  // 1. Capture deterministic reference output directly in Node.
  const expectedLines: string[] = [];
  const originalLog = console.log;
  let nodeOracleStatus: number;
  console.log = (...values: unknown[]) => {
    expectedLines.push(values.map(String).join(" "));
  };
  try {
    nodeOracleStatus = runFixtureInNode();
  } finally {
    console.log = originalLog;
  }
  assert.equal(nodeOracleStatus, 42, "Node reference fixture must return 42");
  const expectedStdout = expectedLines.join("\n") + "\n";

  // 2. Build via Node using the exact shared prepareProgramSpecBuildRequest.
  const nodeStarted = performance.now();
  const nodeErrors: string[] = [];
  const buildRequest = prepareProgramSpecBuildRequest({
    specPath,
    target,
    host: createNodeFileHost(),
    report: (message) => nodeErrors.push(message),
  });
  if (buildRequest === undefined) {
    throw Error(
      "prepareProgramSpecBuildRequest failed:\n" + nodeErrors.join("\n"),
    );
  }
  const built = buildMacOSProgram(buildRequest);
  if (!built.ok) {
    throw Error(
      `Node buildMacOSProgram failed (${built.error.stage} in ${built.error.module ?? "<none>"}): ${built.error.message}`,
    );
  }
  writeNodeExecutable(nodeImagePath, built.value);
  const nodeMs = Math.round(performance.now() - nodeStarted);

  // 3. Build the exact same spec via native stage1 directly (no LLDB).
  const stage1Started = performance.now();
  const stage1Compile = spawnSync(
    resolvedStage1,
    ["--spec", specPath, stage1ImagePath, "--target", target.name],
    {
      env: { ...process.env, TZ: "UTC" },
      encoding: "utf8",
      timeout: 120000,
      killSignal: "SIGKILL",
    },
  );
  const stage1Ms = Math.round(performance.now() - stage1Started);
  assert.equal(
    stage1Compile.error,
    undefined,
    `stage1 launch failed: ${stage1Compile.error?.message}`,
  );
  assert.equal(
    stage1Compile.status,
    0,
    `stage1 compile failed (status=${String(stage1Compile.status)} signal=${String(stage1Compile.signal)}):\n${stage1Compile.stdout}${stage1Compile.stderr}`,
  );

  // 4. Assert exact byte-for-byte identity.
  const nodeBytes = readFileSync(nodeImagePath);
  const stage1Bytes = readFileSync(stage1ImagePath);
  const nodeSha = createHash("sha256").update(nodeBytes).digest("hex");
  const stage1Sha = createHash("sha256").update(stage1Bytes).digest("hex");
  assert.equal(
    nodeBytes.length,
    stage1Bytes.length,
    `byte length mismatch: node=${nodeBytes.length} (${nodeSha}) stage1=${stage1Bytes.length} (${stage1Sha})`,
  );
  assert.ok(
    nodeBytes.equals(stage1Bytes),
    `byte mismatch: node=${nodeSha} stage1=${stage1Sha}`,
  );
  console.log(
    `NODE_EQ_STAGE1 sha256=${stage1Sha} bytes=${stage1Bytes.length} nodeMs=${nodeMs} stage1Ms=${stage1Ms}`,
  );

  // 5. Execute stage1-fixture directly (no LLDB) and verify exit 42 + stdout.
  const runStarted = performance.now();
  const run = spawnSync(stage1ImagePath, [], {
    env: { ...process.env, TZ: "UTC" },
    encoding: "utf8",
    timeout: 60000,
    killSignal: "SIGKILL",
  });
  const runMs = Math.round(performance.now() - runStarted);
  assert.equal(
    run.error,
    undefined,
    `fixture launch failed: ${run.error?.message}`,
  );
  assert.equal(
    run.status,
    42,
    `fixture exited ${String(run.status)} signal=${String(run.signal)}:\n${run.stdout}${run.stderr}`,
  );
  assert.equal(run.stdout, expectedStdout, "fixture stdout mismatch");
  console.log(
    `FIXPOINT_EXEC_OK status=42 runMs=${runMs} stdout=${JSON.stringify(run.stdout.trim())}`,
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
