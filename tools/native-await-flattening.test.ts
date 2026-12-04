import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { runNativeSuiteCase } from "./native-suite-runner.ts";

function build200AwaitFixture(): string {
  const lines: string[] = [];
  for (let i = 0; i < 100; i++) {
    lines.push(
      i % 25 === 0
        ? `      sum += await wait(${i});`
        : `      sum += await tick(${i});`,
    );
  }
  lines.push(`      try {`);
  lines.push(`        await fail("mid-" + sum);`);
  lines.push(`        log.push("unreachable");`);
  lines.push(`      } catch (err) {`);
  lines.push(`        log.push("caught:" + err.message);`);
  lines.push(`      } finally {`);
  lines.push(`        log.push("inner-finally:" + (await tick(7)));`);
  lines.push(`      }`);
  for (let i = 100; i < 200; i++) {
    lines.push(
      i % 25 === 0
        ? `      sum += await wait(${i});`
        : `      sum += await tick(${i});`,
    );
  }
  return `
function tick(v) { return Promise.resolve(v); }
function wait(v) { return new Promise((resolve) => setTimeout(() => resolve(v), 1)); }
async function fail(msg) { await tick(0); throw new Error(msg); }

export async function run() {
  const log = [];
  let sum = 0;
  try {
${lines.join("\n")}
    // Per-iteration let closure capture across sequential awaits in a loop.
    const fns = [];
    for (let i = 0; i < 4; i++) {
      const a = await tick(i * 10);
      const b = await tick(a + 1);
      fns.push(() => b);
    }
    log.push("closures:" + fns.map((fn) => fn()).join(","));
    // Value-captured const initialized by await immediately before a suspending try/finally.
    const handle = await tick("h1");
    try {
      log.push("handle-try:" + (await tick(handle)));
    } finally {
      log.push("handle-finally:" + (await tick(handle)));
    }
  } finally {
    log.push("outer-finally:" + (await wait(99)));
  }
  log.push("sum:" + sum);
  console.log(log.join("|"));
  return sum === 19900 ? 42 : 1;
}
`;
}

const awaits15 = "await ".repeat(15) + "1";
const nestedLoopFormsSource = `
export async function run() {
  var value;
  let total = 0;
  for await (value of [${awaits15}]) { total += ${awaits15}; break; }
  for await (var value of [${awaits15}]) { total += ${awaits15}; break; }
  for await (let value of [${awaits15}]) { total += ${awaits15}; break; }
  for (value in [${awaits15}]) { total += ${awaits15}; break; }
  for (var value of [${awaits15}]) { total += ${awaits15}; break; }
  for (let value of [${awaits15}]) { total += ${awaits15}; break; }
  for (value of [${awaits15}]) { total += ${awaits15}; break; }
  for (var value in [${awaits15}]) { total += ${awaits15}; break; }
  for (let value in [${awaits15}]) { total += ${awaits15}; break; }
  console.log("nested-loops=" + total);
  return total === 9 ? 42 : total;
}
`;

test("200 sequential awaits with setTimeout, try/finally, and rejection match Node natively", () => {
  const source = build200AwaitFixture();
  const nodeRun = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      source + '\nconst code = await run(); console.log("exit=" + code);',
    ],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.equal(nodeRun.status, 0, nodeRun.stderr);
  const expectedLine = nodeRun.stdout.trim().split("\n")[0];
  assert.ok(expectedLine !== undefined && expectedLine.includes("sum:19900"));

  const binary = prepareHostedFixture(
    source,
    "native-await-200",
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
  const results = runNativeSuiteCase(binary, [], { cleanup: true });
  for (const result of results) {
    assert.equal(result.kind, "exited");
    if (result.kind === "exited")
      assert.ok(result.stdout.includes(expectedLine), result.stdout);
  }
});

test("nested await expressions in for-await/for-in/for-of loops execute natively", () => {
  const binary = prepareHostedFixture(
    nestedLoopFormsSource,
    "native-await-nested-loops",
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
  const results = runNativeSuiteCase(binary, [], { cleanup: true });
  for (const result of results) {
    assert.equal(result.kind, "exited");
    if (result.kind === "exited")
      assert.ok(result.stdout.includes("nested-loops=9"), result.stdout);
  }
});
