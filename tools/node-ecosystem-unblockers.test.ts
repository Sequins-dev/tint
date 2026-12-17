import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { runNativeSuiteCase } from "./native-suite-runner.ts";

const runtime = "packages/native-runtime/src/node/";

const ecosystemUnblockersSource = `
import assert from "node:assert/strict";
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
  assert.equal(typeof punycodeVersion, "string");
  assert.equal(punycode.encode, encode);
  assert.equal(decode("maana-pta"), "ma\\u00f1ana");
  assert.equal(encode("ma\\u00f1ana"), "maana-pta");
  assert.equal(decode("--dqo34k"), "\\u2603-\\u2318");
  assert.equal(encode("\\u2603-\\u2318"), "--dqo34k");
  assert.equal(toASCII("ma\\u00f1ana.com"), "xn--maana-pta.com");
  assert.equal(toUnicode("xn--maana-pta.com"), "ma\\u00f1ana.com");
  assert.equal(toASCII("user@ma\\u00f1ana.com"), "user@xn--maana-pta.com");
  assert.equal(toUnicode("user@xn--maana-pta.com"), "user@ma\\u00f1ana.com");
  assert.deepEqual(ucs2.decode("abc"), [0x61, 0x62, 0x63]);
  assert.equal(ucs2.encode([0x61, 0x62, 0x63]), "abc");
  assert.deepEqual(ucs2.decode("\\uD834\\uDF06"), [0x1d306]);
  assert.equal(ucs2.encode([0x1d306]), "\\uD834\\uDF06");

  // 2. node:test/reporters
  assert.equal(reporters.tap, tap);
  assert.equal(reporters.spec, spec);
  assert.equal(reporters.dot, dot);
  assert.equal(reporters.junit, junit);
  assert.equal(reporters.lcov, lcov);

  const tapOut = await collect(tap(sampleEvents()));
  assert.ok(tapOut.includes("TAP version 13"));
  assert.ok(tapOut.includes("ok 1 - math"));
  assert.ok(tapOut.includes("not ok 2 - oops"));

  const dotOut = await collect(dot(sampleEvents()));
  assert.ok(dotOut.startsWith(".X\\n"));

  const junitOut = await collect(junit(sampleEvents()));
  assert.ok(junitOut.includes("<testsuites>"));
  assert.ok(junitOut.includes('name="math"'));
  assert.ok(junitOut.includes('name="oops"'));

  // 3. node:test run() and snapshot
  assert.equal(typeof runTests, "function");
  assert.equal(testMod.run, runTests);
  assert.equal(typeof snapshot.setDefaultSnapshotSerializers, "function");
  assert.equal(typeof snapshot.setResolveSnapshotPath, "function");
  snapshot.setDefaultSnapshotSerializers([(v) => String(v)]);
  snapshot.setResolveSnapshotPath((p) => (p ?? "test") + ".snap");
  const stream = runTests({ files: [] });
  const events: string[] = [];
  for await (const ev of stream) {
    if (ev && typeof ev === "object" && "type" in ev) {
      events.push(String(Reflect.get(ev, "type")));
    }
  }
  assert.ok(events.includes("test:summary"));

  // 4. child_process.fork()
  assert.equal(typeof fork, "function");
  assert.equal(childProcess.fork, fork);
  const child = fork("exit 0", [], {
    execPath: "/bin/sh",
    execArgv: ["-c"],
    silent: true,
  });
  const exitCode = await new Promise<number | null>((resolve) => {
    child.once("exit", (code) => resolve(code));
  });
  assert.equal(exitCode, 0);

  // 5. node:cluster
  assert.equal(SCHED_NONE, 1);
  assert.equal(SCHED_RR, 2);
  assert.equal(isPrimary, true);
  assert.equal(isMaster, true);
  assert.equal(isWorker, false);
  assert.equal(typeof Worker, "function");
  assert.equal(cluster.Worker, Worker);
  const setupSeen = new Promise<boolean>((resolve) => {
    cluster.once("setup", () => {
      resolve(true);
    });
  });
  setupPrimary({ exec: "/bin/sh", args: ["-c", "exit 0"], silent: true });
  assert.equal(await setupSeen, true);
  assert.equal(typeof setupMaster, "function");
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
  const binary = prepareHostedFixture(
    ecosystemUnblockersSource,
    "node-ecosystem-unblockers",
    [
      ["node:assert/strict", runtime + "assert-strict.ts"],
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
  );
  runNativeSuiteCase(binary, [], {
    cleanup: true,
    expectedStatus: 42,
  });
});
