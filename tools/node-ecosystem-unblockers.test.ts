import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import { runNativeSuiteCase } from "./native-suite-runner.ts";

const runtime = "packages/native-runtime/src/node/";

const ecosystemUnblockersSource = `
import punycode, {
  encode,
  decode,
  toASCII,
  toUnicode,
  ucs2,
  version as punycodeVersion,
} from "node:punycode";
import reporters, { tap, spec, dot, junit, lcov } from "node:test/reporters";
import testMod, { run as runTests, snapshot } from "node:test";
import childProcess, { fork } from "node:child_process";
import cluster, {
  Worker,
  SCHED_NONE,
  SCHED_RR,
  isPrimary,
  isMaster,
  isWorker,
  setupPrimary,
  setupMaster,
  disconnect as clusterDisconnect,
} from "node:cluster";

function eq(actual: unknown, expected: unknown, label?: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(
      (label ? label + ": " : "") +
        "expected " +
        String(expected) +
        ", got " +
        String(actual),
    );
  }
}

function ok(value: unknown, label?: string): void {
  if (!value) {
    throw new Error("expected truthy" + (label ? ": " + label : ""));
  }
}

function arrayEq(actual: readonly number[], expected: readonly number[]): void {
  eq(actual.length, expected.length, "array length");
  for (let i = 0; i < expected.length; i += 1) {
    eq(actual[i], expected[i], "array[" + String(i) + "]");
  }
}

async function collect(gen: AsyncIterable<string>): Promise<string> {
  let out = "";
  for await (const chunk of gen) {
    out += chunk;
  }
  return out;
}

async function* sampleEvents() {
  yield { type: "test:start", data: { name: "math", nesting: 0 } };
  yield {
    type: "test:pass",
    data: { name: "math", nesting: 0, testNumber: 1, details: { duration_ms: 1.5 } },
  };
  yield { type: "test:start", data: { name: "oops", nesting: 0 } };
  yield {
    type: "test:fail",
    data: { name: "oops", nesting: 0, testNumber: 2, details: { duration_ms: 0.5 } },
  };
}

export async function run(): Promise<number> {
  // 1. node:punycode (RFC 3492)
  eq(typeof punycodeVersion, "string");
  eq(punycode.encode, encode);
  eq(decode("maana-pta"), "ma\\u00f1ana");
  eq(encode("ma\\u00f1ana"), "maana-pta");
  eq(decode("--dqo34k"), "\\u2603-\\u2318");
  eq(encode("\\u2603-\\u2318"), "--dqo34k");
  eq(toASCII("ma\\u00f1ana.com"), "xn--maana-pta.com");
  eq(toUnicode("xn--maana-pta.com"), "ma\\u00f1ana.com");
  eq(toASCII("user@ma\\u00f1ana.com"), "user@xn--maana-pta.com");
  eq(toUnicode("user@xn--maana-pta.com"), "user@ma\\u00f1ana.com");
  arrayEq(ucs2.decode("abc"), [0x61, 0x62, 0x63]);
  eq(ucs2.encode([0x61, 0x62, 0x63]), "abc");
  arrayEq(ucs2.decode("\\uD834\\uDF06"), [0x1d306]);
  eq(ucs2.encode([0x1d306]), "\\uD834\\uDF06");

  // 2. node:test/reporters
  eq(reporters.tap, tap);
  eq(reporters.spec, spec);
  eq(reporters.dot, dot);
  eq(reporters.junit, junit);
  eq(reporters.lcov, lcov);

  const tapOut = await collect(tap(sampleEvents()));
  ok(tapOut.includes("TAP version 13"));
  ok(tapOut.includes("ok 1 - math"));
  ok(tapOut.includes("not ok 2 - oops"));

  const dotOut = await collect(dot(sampleEvents()));
  ok(dotOut.startsWith(".X\\n"));

  const junitOut = await collect(junit(sampleEvents()));
  ok(junitOut.includes("<testsuites>"));
  ok(junitOut.includes('name="math"'));
  ok(junitOut.includes('name="oops"'));

  // 3. node:test run() and snapshot
  eq(typeof runTests, "function");
  eq(testMod.run, runTests);
  eq(typeof snapshot.setDefaultSnapshotSerializers, "function");
  eq(typeof snapshot.setResolveSnapshotPath, "function");
  snapshot.setDefaultSnapshotSerializers([(v) => String(v)]);
  snapshot.setResolveSnapshotPath((p) => (p ?? "test") + ".snap");
  const stream = runTests({ files: [] });
  const events: string[] = [];
  for await (const ev of stream) {
    if (ev && typeof ev === "object" && "type" in ev) {
      events.push(String(Reflect.get(ev, "type")));
    }
  }
  ok(events.includes("test:summary"));

  // 4. child_process.fork()
  eq(typeof fork, "function");
  eq(childProcess.fork, fork);
  const child = fork("exit 0", [], {
    execPath: "/bin/sh",
    execArgv: ["-c"],
    silent: true,
  });
  const exitCode = await new Promise<number | null>((resolve) => {
    child.once("exit", (code) => resolve(code));
  });
  eq(exitCode, 0);

  // 5. node:cluster
  eq(SCHED_NONE, 1);
  eq(SCHED_RR, 2);
  eq(isPrimary, true);
  eq(isMaster, true);
  eq(isWorker, false);
  eq(typeof Worker, "function");
  eq(cluster.Worker, Worker);
  const setupSeen = new Promise<boolean>((resolve) => {
    cluster.once("setup", () => {
      resolve(true);
    });
  });
  setupPrimary({ exec: "/bin/sh", args: ["-c", "exit 0"], silent: true });
  eq(await setupSeen, true);
  eq(typeof setupMaster, "function");
  await new Promise<void>((resolve) => clusterDisconnect(resolve));

  return 42;
}
`;

test("node ecosystem unblockers match Node.js", async () => {
  const js = stripTypeScriptTypes(ecosystemUnblockersSource);
  const mod = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): Promise<number> };
  assert.equal(await mod.run(), 42);
});

test("node ecosystem unblockers run natively under LLDB", () => {
  const binary = sharedFixtureImage(
    "node-ecosystem-unblockers",
    [ecosystemUnblockersSource],
    () =>
      prepareHostedFixture(
        ecosystemUnblockersSource,
        "node-ecosystem-unblockers",
        [
          ["node:punycode", runtime + "punycode.ts"],
          ["node:test/reporters", runtime + "test-reporters.ts"],
          ["node:test", runtime + "test.ts"],
          ["node:child_process", runtime + "child-process.ts"],
          ["node:cluster", runtime + "cluster.ts"],
        ],
        [],
        [],
        [],
        {
          nodeEventLoop: true,
          optimization: "none",
          managedBytes: 134217728,
          allocationCapacity: 1048576,
        },
      ),
  );
  runNativeSuiteCase(binary, [], {
    cleanup: false,
    expectedStatus: 42,
  });
});
