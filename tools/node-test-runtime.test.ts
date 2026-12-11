import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { after, test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import {
  cleanupNativeBinary,
  generalImportDispatcher,
  nodeProcessModule,
  parseFixtureModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";
import {
  m2p1NodeTestParentFinishedSource,
  m2p1NodeTestSource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

const runtime = "packages/native-runtime/src/node/";

function runNodeScript(source: string) {
  const node = process.env.NODE26 ?? process.execPath;
  return spawnSync(
    node,
    [
      "--input-type=module",
      "--test-reporter=tap",
      "-e",
      stripTypeScriptTypes(source) + "\nconsole.log('fixture=' + await run());",
    ],
    {
      encoding: "utf8",
      timeout: 10000,
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    },
  );
}

test("runner lifecycle and mock behavior match Node", () => {
  const result = runNodeScript(m2p1NodeTestSource);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /fixture=42/);
  assert.match(result.stdout, /marked todo.*expected failure/);
  assert.match(result.stdout, /marked skip.*irrelevant/);
  assert.match(
    result.stdout,
    /# Subtest: async-suite\n\s+# Subtest: late-it\n\s+ok 1 - late-it\b/,
  );
  assert.match(
    result.stdout,
    /# Subtest: outer-helper\n\s+# Subtest: nested-via-top-level\n\s+ok 1 - nested-via-top-level\b[\s\S]*?# Subtest: second-via-top-level\n\s+ok 2 - second-via-top-level\b/,
  );
  assert.match(
    result.stdout,
    /# Subtest: unawaited-top-level-outer\n\s+# Subtest: unawaited-top-level-child\n\s+ok 1 - unawaited-top-level-child\b/,
  );
  const major = Number(process.versions.node.split(".")[0]);
  if (major >= 26 && process.env.NODE26 === undefined)
    assert.match(result.stdout, /hasGetTestContext=true/);
});

test("registering after parent finished fails in Node", () => {
  const result = runNodeScript(m2p1NodeTestParentFinishedSource);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /fixture=42/);
  assert.match(result.stdout, /not ok \d+ - after-test-finished/);
  assert.match(result.stdout, /not ok \d+ - after-ctx-finished/);
  assert.match(result.stdout, /not ok \d+ - after-suite-finished/);
  assert.match(result.stdout, /parentAlreadyFinished/);
});

test("native tests share ESM identities and the isolate scheduler", () => {
  const [result] = runNodeCoreSuiteCase("m2p1-node-test");
  assert.ok(result !== undefined);
  assert.match(result.stdout, /^TAP version 13\n/);
  assert.match(result.stdout, /hasGetTestContext=true/);
  assert.match(
    result.stdout,
    /# Subtest: async-suite\n\s+# Subtest: late-it\n\s+ok 1 - late-it\b[\s\S]*?\n\s+1\.\.1\nok \d+ - async-suite/,
  );
  assert.match(
    result.stdout,
    /# Subtest: outer-helper\n\s+# Subtest: nested-via-top-level\n\s+ok 1 - nested-via-top-level\b[\s\S]*?# Subtest: second-via-top-level\n\s+ok 2 - second-via-top-level\b[\s\S]*?\n\s+1\.\.2\nok \d+ - outer-helper/,
  );
  assert.match(
    result.stdout,
    /# Subtest: unawaited-top-level-outer\n\s+# Subtest: unawaited-top-level-child\n\s+ok 1 - unawaited-top-level-child\b[\s\S]*?\n\s+1\.\.1\nok \d+ - unawaited-top-level-outer/,
  );
});

test("native tests report parentAlreadyFinished instead of re-rooting", () => {
  const [result] = runNodeCoreSuiteCase("m2p1-node-test-parent-finished");
  assert.ok(result !== undefined);
  assert.match(result.stdout, /^TAP version 13\n/);
  assert.match(result.stdout, /not ok \d+ - after-test-finished/);
  assert.match(result.stdout, /not ok \d+ - after-ctx-finished/);
  assert.match(result.stdout, /not ok \d+ - after-suite-finished/);
  assert.match(result.stdout, /failureType: 'parentAlreadyFinished'/);
  assert.match(
    result.stdout,
    /test could not be started because its parent finished/,
  );
});

interface TapTestPoint {
  readonly ok: boolean;
  readonly index: number;
  readonly name: string;
  readonly directive: string | undefined;
  readonly yaml: Record<string, string>;
  readonly children: readonly TapTestPoint[];
}

interface TapDocument {
  readonly tests: readonly TapTestPoint[];
  readonly plan: number;
  readonly summary: Record<string, number>;
  readonly comments: readonly string[];
}

function unquoteYamlScalar(raw: string): string {
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    return JSON.parse(raw) as string;
  }
  return raw;
}

function parseTap13(output: string): TapDocument {
  const lines = output.replace(/\r\n/g, "\n").split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  assert.equal(lines[0], "TAP version 13", "missing TAP version 13 header");

  let cursor = 1;
  const rootComments: string[] = [];

  function parseYamlBlock(yamlIndent: string): Record<string, string> {
    assert.equal(
      lines[cursor],
      yamlIndent + "---",
      `expected YAML start at line ${cursor + 1}: ${JSON.stringify(lines[cursor])}`,
    );
    cursor++;
    const map: Record<string, string> = {};
    while (cursor < lines.length) {
      const line = lines[cursor] ?? "";
      if (line === yamlIndent + "...") {
        cursor++;
        return map;
      }
      assert.ok(
        line.startsWith(yamlIndent),
        `YAML line ${cursor + 1} lost indentation: ${JSON.stringify(line)}`,
      );
      const body = line.slice(yamlIndent.length);
      const colon = body.indexOf(": ");
      assert.ok(
        colon > 0,
        `malformed YAML entry at line ${cursor + 1}: ${JSON.stringify(line)}`,
      );
      const key = body.slice(0, colon);
      const rest = body.slice(colon + 2);
      cursor++;
      if (rest === "|-" || rest === "|2-" || rest === "|") {
        const blockIndent = yamlIndent + "  ";
        const blockLines: string[] = [];
        while (cursor < lines.length) {
          const next = lines[cursor] ?? "";
          if (next === yamlIndent + "...") break;
          if (
            next.startsWith(yamlIndent) &&
            !next.startsWith(blockIndent) &&
            /^[A-Za-z_][A-Za-z0-9_]*: /.test(next.slice(yamlIndent.length))
          ) {
            break;
          }
          assert.ok(
            next.startsWith(blockIndent),
            `YAML block scalar line ${cursor + 1} escaped indentation: ${JSON.stringify(next)}`,
          );
          blockLines.push(next.slice(blockIndent.length));
          cursor++;
        }
        map[key] = blockLines.join("\n");
      } else {
        map[key] = unquoteYamlScalar(rest);
      }
    }
    assert.fail("unterminated YAML block");
  }

  function parseBlock(depth: number): {
    tests: TapTestPoint[];
    plan: number;
  } {
    const indent = "    ".repeat(depth);
    const childIndent = "    ".repeat(depth + 1);
    const tests: TapTestPoint[] = [];
    let plan: number | undefined;

    while (cursor < lines.length) {
      const line = lines[cursor] ?? "";
      if (depth > 0 && !line.startsWith(indent)) {
        break;
      }
      assert.ok(
        line.startsWith(indent),
        `unexpected indentation at line ${cursor + 1}: ${JSON.stringify(line)}`,
      );
      const content = line.slice(indent.length);

      const planMatch = /^1\.\.(\d+)$/.exec(content);
      if (planMatch !== null) {
        assert.equal(
          plan,
          undefined,
          `duplicate plan at depth ${depth}, line ${cursor + 1}`,
        );
        plan = Number(planMatch[1]);
        cursor++;
        if (depth > 0) break;
        continue;
      }

      if (content.startsWith("# Subtest: ")) {
        cursor++;
        let children: TapTestPoint[] = [];
        if (
          cursor < lines.length &&
          (lines[cursor] ?? "").startsWith(childIndent)
        ) {
          const nested = parseBlock(depth + 1);
          assert.equal(
            nested.tests.length,
            nested.plan,
            `nested plan mismatch at depth ${depth + 1}`,
          );
          children = nested.tests;
        }
        const pointLine = lines[cursor] ?? "";
        assert.ok(
          pointLine.startsWith(indent),
          `expected test point at depth ${depth}, line ${cursor + 1}: ${JSON.stringify(pointLine)}`,
        );
        const pointMatch =
          /^(not ok|ok) (\d+) - (.*?)(?: # (SKIP|TODO)(?: (.*))?)?$/.exec(
            pointLine.slice(indent.length),
          );
        assert.ok(
          pointMatch !== null,
          `expected test point after # Subtest at line ${cursor + 1}: ${JSON.stringify(pointLine)}`,
        );
        const index = Number(pointMatch[2]);
        assert.equal(
          index,
          tests.length + 1,
          `out-of-order test point ${index} at depth ${depth}, line ${cursor + 1}`,
        );
        cursor++;
        const yaml = parseYamlBlock(indent + "  ");
        tests.push({
          ok: pointMatch[1] === "ok",
          index,
          name: pointMatch[3] ?? "",
          directive: pointMatch[4],
          yaml,
          children,
        });
        continue;
      }

      if (content.startsWith("# ")) {
        if (depth === 0) rootComments.push(content.slice(2));
        cursor++;
        continue;
      }

      assert.fail(
        `unexpected non-TAP line at depth ${depth}, line ${cursor + 1}: ${JSON.stringify(line)}`,
      );
    }

    assert.ok(plan !== undefined, `missing 1..N plan at depth ${depth}`);
    assert.equal(
      tests.length,
      plan,
      `plan 1..${plan} did not match ${tests.length} emitted test points at depth ${depth}`,
    );
    return { tests, plan };
  }

  const rootBlock = parseBlock(0);
  const summary: Record<string, number> = {};
  for (const comment of rootComments) {
    const match =
      /^(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) (\d+(?:\.\d+)?)$/.exec(
        comment,
      );
    if (match !== null) {
      summary[match[1]!] = Number(match[2]);
    }
  }
  return {
    tests: rootBlock.tests,
    plan: rootBlock.plan,
    summary,
    comments: rootComments,
  };
}

function parseSummaryCounts(stdout: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const line of stdout.replace(/\r\n/g, "\n").split("\n")) {
    const match =
      /^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line);
    if (match !== null) {
      counts[match[1]!] = Number(match[2]);
    }
  }
  return counts;
}

const cancellationAndTapSource = `
import assert from "node:assert/strict";
import { test, describe, it, before } from "node:test";
import { setTimeout } from "node:timers";

test("pass-with-diag", (t) => {
  t.diagnostic("single line");
  t.diagnostic("line1\\nline2");
});

test("skip-with-reason", { skip: "not needed" }, () => {});

test("todo-failing", { todo: "known issue" }, () => {
  throw new Error("todo failure");
});

test("multiline-assert", () => {
  assert.strictEqual("a\\nb", "a\\nc");
});

test("multiline-error", () => {
  throw new Error("boom\\nnot ok 99 - fake\\n1..1\\nBail out! nope");
});

test("timeout-case", { timeout: 20 }, async () => {
  await new Promise((resolve) => setTimeout(resolve, 200));
});

const controller = new AbortController();
test("abort-case", { signal: controller.signal }, async () => {
  setTimeout(() => controller.abort(), 10);
  await new Promise((resolve) => setTimeout(resolve, 200));
});

describe("before-fails", () => {
  before(() => {
    throw new Error("before boom");
  });
  it("a", () => {});
  describe("nested", () => {
    it("b", () => {});
  });
});

describe("describe-throws", () => {
  it("first", () => {});
  throw new Error("describe body boom");
});
`;

const rootAfterFailsSource = `
import { test, after } from "node:test";

test("ok-before-root-after", () => {});

after(() => {
  throw new Error("root after boom\\nnot ok 99 - fake");
});
`;

function runNodeTapScript(source: string) {
  const node = process.env.NODE26 ?? process.execPath;
  return spawnSync(
    node,
    [
      "--input-type=module",
      "--test-reporter=tap",
      "-e",
      stripTypeScriptTypes(source),
    ],
    {
      encoding: "utf8",
      timeout: 10000,
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    },
  );
}

let tapFixtureBinary: string | undefined;

function getTapFixtureBinary(): string {
  if (tapFixtureBinary !== undefined) return tapFixtureBinary;
  const cases = [
    {
      name: "cancellation-and-tap",
      specifier: "./cancellation-and-tap.ts",
      id: "fixture:cancellation-and-tap",
      text: cancellationAndTapSource,
    },
    {
      name: "root-after-fails",
      specifier: "./root-after-fails.ts",
      id: "fixture:root-after-fails",
      text: rootAfterFailsSource,
    },
  ];
  const caseModules = cases.map(({ id, text }) =>
    parseFixtureModule(id, text, [
      ["node:test", runtime + "test.ts"],
      ["node:assert/strict", runtime + "assert-strict.ts"],
      ["node:timers", runtime + "timers.ts"],
    ]),
  );
  tapFixtureBinary = prepareHostedFixture(
    generalImportDispatcher(cases),
    "node-test-tap-reporting",
    [
      ["node:process", nodeProcessModule],
      ...cases.map(({ specifier, id }): [string, string] => [specifier, id]),
    ],
    caseModules,
    [],
    [],
    {
      nodeEventLoop: true,
      runtimeEntry: "initializeGenerationalRuntime",
      managedBytes: 2147483648,
      allocationCapacity: 16777216,
    },
  );
  return tapFixtureBinary;
}

after(() => {
  cleanupNativeBinary(tapFixtureBinary);
});

test("native node:test emits strict TAP 13 and matches Node cancellation/summary counts", () => {
  const nodeResult = runNodeTapScript(cancellationAndTapSource);
  assert.equal(nodeResult.status, 1, nodeResult.stdout + nodeResult.stderr);
  const expectedCounts = parseSummaryCounts(nodeResult.stdout);

  const [nativeResult] = runNativeSuiteCase(
    getTapFixtureBinary(),
    ["cancellation-and-tap"],
    { runs: 1, expectedStatus: 1 },
  );
  assert.ok(nativeResult !== undefined);

  const parsed = parseTap13(nativeResult.stdout);
  assert.equal(parsed.plan, 9);
  assert.ok(
    typeof parsed.summary.duration_ms === "number" &&
      parsed.summary.duration_ms >= 0,
    "expected # duration_ms summary line",
  );
  for (const key of [
    "tests",
    "suites",
    "pass",
    "fail",
    "cancelled",
    "skipped",
    "todo",
  ] as const) {
    assert.equal(
      parsed.summary[key],
      expectedCounts[key],
      `summary count mismatch for ${key}: native=${parsed.summary[key]} node=${expectedCounts[key]}\n--- native ---\n${nativeResult.stdout}\n--- node ---\n${nodeResult.stdout}`,
    );
  }

  const byName = new Map(parsed.tests.map((point) => [point.name, point]));

  const multilineAssert = byName.get("multiline-assert");
  assert.ok(multilineAssert !== undefined);
  assert.equal(multilineAssert.ok, false);
  assert.equal(multilineAssert.yaml.failureType, "testCodeFailure");
  assert.equal(multilineAssert.yaml.code, "ERR_ASSERTION");
  assert.equal(multilineAssert.yaml.name, "AssertionError");
  assert.equal(multilineAssert.yaml.operator, "strictEqual");
  assert.equal(multilineAssert.yaml.actual, "a\nb");
  assert.equal(multilineAssert.yaml.expected, "a\nc");

  const multilineError = byName.get("multiline-error");
  assert.ok(multilineError !== undefined);
  assert.equal(multilineError.ok, false);
  assert.equal(
    multilineError.yaml.error,
    "boom\nnot ok 99 - fake\n1..1\nBail out! nope",
  );

  const timeoutCase = byName.get("timeout-case");
  assert.ok(timeoutCase !== undefined);
  assert.equal(timeoutCase.ok, false);
  assert.equal(timeoutCase.yaml.failureType, "testTimeoutFailure");
  assert.equal(timeoutCase.yaml.error, "test timed out after 20ms");

  const abortCase = byName.get("abort-case");
  assert.ok(abortCase !== undefined);
  assert.equal(abortCase.ok, false);
  assert.equal(abortCase.yaml.failureType, "testAborted");

  const beforeFails = byName.get("before-fails");
  assert.ok(beforeFails !== undefined);
  assert.equal(beforeFails.ok, false);
  assert.equal(beforeFails.yaml.type, "suite");
  assert.equal(beforeFails.yaml.failureType, "hookFailed");
  assert.equal(beforeFails.yaml.error, "before boom");
  assert.equal(beforeFails.children.length, 2);
  assert.equal(beforeFails.children[0]?.name, "a");
  assert.equal(beforeFails.children[0]?.yaml.failureType, "cancelledByParent");
  assert.equal(
    beforeFails.children[0]?.yaml.error,
    "test did not finish before its parent and was cancelled",
  );
  assert.equal(beforeFails.children[1]?.name, "nested");
  assert.equal(beforeFails.children[1]?.yaml.type, "suite");
  assert.equal(beforeFails.children[1]?.yaml.failureType, "cancelledByParent");
  assert.equal(beforeFails.children[1]?.children.length, 1);
  assert.equal(beforeFails.children[1]?.children[0]?.name, "b");
  assert.equal(
    beforeFails.children[1]?.children[0]?.yaml.failureType,
    "cancelledByParent",
  );

  const describeThrows = byName.get("describe-throws");
  assert.ok(describeThrows !== undefined);
  assert.equal(describeThrows.ok, false);
  assert.equal(describeThrows.yaml.type, "suite");
  assert.equal(describeThrows.yaml.failureType, "testCodeFailure");
  assert.equal(describeThrows.yaml.error, "describe body boom");
  assert.equal(describeThrows.children.length, 1);
  assert.equal(describeThrows.children[0]?.name, "first");
  assert.equal(
    describeThrows.children[0]?.yaml.failureType,
    "cancelledByParent",
  );
  assert.equal(
    describeThrows.children[0]?.yaml.error,
    "test did not finish before its parent and was cancelled",
  );
});

test("native failing root after hook reports error and still prints TAP plan and summary", () => {
  const nodeResult = runNodeTapScript(rootAfterFailsSource);
  assert.match(nodeResult.stdout, /root after boom/, nodeResult.stderr);
  const expectedCounts = parseSummaryCounts(nodeResult.stdout);

  const [nativeResult] = runNativeSuiteCase(
    getTapFixtureBinary(),
    ["root-after-fails"],
    { runs: 1, expectedStatus: 1 },
  );
  assert.ok(nativeResult !== undefined);

  const parsed = parseTap13(nativeResult.stdout);
  assert.equal(parsed.plan, 1);
  assert.ok(
    parsed.comments.some((comment) => comment.includes("root after boom")),
    `expected root after error in comments: ${JSON.stringify(parsed.comments)}`,
  );
  assert.ok(
    typeof parsed.summary.duration_ms === "number" &&
      parsed.summary.duration_ms >= 0,
    "expected # duration_ms summary line",
  );
  for (const key of [
    "tests",
    "suites",
    "pass",
    "fail",
    "cancelled",
    "skipped",
    "todo",
  ] as const) {
    assert.equal(
      parsed.summary[key],
      expectedCounts[key],
      `summary count mismatch for ${key}: native=${parsed.summary[key]} node=${expectedCounts[key]}`,
    );
  }
});
